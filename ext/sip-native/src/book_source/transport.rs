//! [INPUT]: reqwest、Tokio DNS 和 subcast-core 的公网主机校验。
//! [OUTPUT]: 校验书源目标，固定本次连接的解析地址，限制响应和请求头。
//! [POS]: 章节、封面、订阅和规则脚本共用此处的出口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Result, anyhow, ensure};
use reqwest::{Client, Response, Url, header::HeaderMap};
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;
use subcast_core::hlsproxy::is_safe_public_host;

pub(crate) fn validate_safe_url(raw: &str) -> Result<Url> {
    let url = Url::parse(raw.trim()).map_err(|_| anyhow!("书源地址格式无效"))?;
    ensure!(matches!(url.scheme(), "http" | "https"), "仅允许 http/https 协议");
    ensure!(
        url.username().is_empty() && url.password().is_none(),
        "地址中不能含有登录信息"
    );
    let host = url.host_str().ok_or_else(|| anyhow!("URL 缺少主机名"))?;
    ensure!(is_safe_public_host(host), "禁止访问本机或内网域名");
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        ensure!(allowed(ip), "禁止访问内网或回环地址");
    }
    Ok(url)
}

fn allowed(ip: IpAddr) -> bool {
    let ip = ip.to_canonical();
    if let IpAddr::V4(v4) = ip {
        if v4.octets()[0] == 0 || v4.octets()[0] >= 240 {
            return false;
        }
    }
    is_safe_public_host(&ip.to_string())
}

fn checked_addrs(addrs: Vec<SocketAddr>) -> Result<Vec<SocketAddr>> {
    ensure!(
        !addrs.is_empty() && addrs.iter().all(|a| allowed(a.ip())),
        "书源未解析到可用的公网地址"
    );
    Ok(addrs)
}

// -- 每一跳单独解析。直连已校验的地址，保留域名用于 TLS。 --
pub(crate) async fn client_for(url: &Url) -> Result<Client> {
    validate_safe_url(url.as_str())?;
    let host = url.host_str().ok_or_else(|| anyhow!("URL 缺少主机名"))?;
    let port = url.port_or_known_default().ok_or_else(|| anyhow!("URL 缺少端口"))?;
    let addrs = match host.trim_matches(['[', ']']).parse::<IpAddr>() {
        Ok(ip) => vec![SocketAddr::new(ip, port)],
        Err(_) => tokio::time::timeout(Duration::from_secs(5), tokio::net::lookup_host((host, port)))
            .await
            .map_err(|_| anyhow!("解析书源地址超时"))??
            .collect(),
    };
    let addrs = checked_addrs(addrs)?;
    Ok(Client::builder()
        .no_proxy()
        .resolve_to_addrs(host, &addrs)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(8))
        .build()?)
}

pub(crate) fn same_origin(origin: &str, url: &Url) -> bool {
    Url::parse(origin).is_ok_and(|source| source.origin() == url.origin())
}

pub(super) fn source_headers(headers: &HeaderMap, origin: &str, url: &Url) -> HeaderMap {
    let same = same_origin(origin, url);
    let mut result = HeaderMap::new();
    for (key, value) in headers {
        match key.as_str() {
            "host" | "proxy-authorization" | "connection" | "content-length" | "transfer-encoding" => continue,
            "user-agent" | "accept" | "accept-language" => {}
            _ if !same => continue,
            _ => {}
        }
        result.append(key, value.clone());
    }
    result
}

// -- 流式读取同时覆盖未知长度和自动解压后的响应。 --
pub(crate) async fn read_limited(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    ensure!(
        response.content_length().is_none_or(|n| n <= limit as u64),
        "书源响应过大"
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.without_url())? {
        ensure!(chunk.len() <= limit - bytes.len(), "书源响应过大");
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_targets_and_complete_dns_answers() {
        let public: SocketAddr = "93.184.216.34:443".parse().unwrap();
        assert!(checked_addrs(vec![public]).is_ok());
        assert!(checked_addrs(vec![]).is_err());
        assert!(checked_addrs(vec![public, "127.0.0.1:443".parse().unwrap()]).is_err());
        for raw in [
            "http://localhost./",
            "http://[::ffff:127.0.0.1]/",
            "http://a.local./",
            "http://0.1.2.3",
            "file:///tmp",
            "https://name@example.org/",
        ] {
            assert!(validate_safe_url(raw).is_err(), "{raw}");
        }
        assert!(validate_safe_url("https://books.example.org/a").is_ok());
    }

    #[test]
    fn redirect_does_not_forward_source_credentials() {
        let mut headers = HeaderMap::new();
        for key in ["cookie", "authorization", "x-custom", "host", "user-agent"] {
            headers.insert(key, "test".parse().unwrap());
        }
        let source = "https://books.example.org";
        let local = source_headers(&headers, source, &Url::parse("https://books.example.org/a").unwrap());
        assert!(local.contains_key("cookie") && !local.contains_key("host"));
        for target in [
            "https://images.example.org",
            "http://books.example.org",
            "https://books.example.org:444",
        ] {
            let external = source_headers(&headers, source, &Url::parse(target).unwrap());
            assert_eq!(external.len(), 1);
            assert!(external.contains_key("user-agent"));
        }
    }

    #[tokio::test]
    async fn responses_stop_at_the_byte_limit() {
        let full = Response::from(hyper::Response::new("abc"));
        assert_eq!(read_limited(full, 3).await.unwrap(), b"abc");
        // 分块响应省略长度。验证流式上限不依赖预报长度。
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buf = [0; 2048];
            socket.read(&mut buf).await.unwrap();
            socket.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n2\r\nab\r\n2\r\ncd\r\n0\r\n\r\n").await.unwrap();
        });
        let response = Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(format!("http://{addr}/"))
            .send()
            .await
            .unwrap();
        task.await.unwrap();
        assert_eq!(response.content_length(), None);
        assert!(read_limited(response, 3).await.is_err());
    }
}
