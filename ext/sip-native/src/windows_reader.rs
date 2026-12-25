/**
 * [INPUT]: windows_webview 负责 STA。windows_cookies 提供 Sip 登录目录和代理参数。
 * [OUTPUT]: fetch 载入动态页面并返回已解析的站点 JSON 字符串。
 * [POS]: wk_cookies 的 Windows 读取端。Pinterest 画板与其他受信站点的专用脚本复用登录态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::{
    windows_cookies,
    windows_webview::{Config, on_sta, pump_until},
};
use anyhow::Result;
use reqwest::Url;
use serde_json::Value;
use std::time::{Duration, Instant};

fn web_url(input: &str) -> Option<Url> {
    let url = Url::parse(input).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.');
    if ["weixin.qq.com", "wechat.com", "weixin.com", "wechatapp.com"]
        .iter()
        .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
    {
        return None;
    }
    Some(url)
}

// 通用正文脚本不访问登录目录。站点专用脚本仅允许默认 HTTPS 端口和精确主机名。
fn use_session(url: &Url, bootstrap: &str) -> bool {
    bootstrap.is_empty()
        && url.scheme() == "https"
        && url.port().is_none()
        && matches!(
            url.host_str(),
            Some(
                "www.pinterest.com"
                    | "www.ted.com"
                    | "www.bilibili.com"
                    | "space.bilibili.com"
                    | "www.youtube.com"
                    | "www.zhihu.com"
                    | "zhuanlan.zhihu.com"
                    | "www.xiaohongshu.com"
                    | "www.reddit.com"
            )
        )
}

fn can_follow(source: &Url, next: &str, shared: bool) -> bool {
    let Some(url) = web_url(next) else {
        return false;
    };
    if !shared {
        return source.scheme() == "http" || url.scheme() == "https";
    }
    source.origin() == url.origin()
        || (source.host_str() == Some("www.ted.com")
            && url.scheme() == "https"
            && url.host_str() == Some("auth.ted.com")
            && url.port().is_none())
}

pub(crate) fn fetch(
    url: &str,
    bootstrap: &str,
    expression: &str,
    timeout_ms: i32,
) -> Option<String> {
    let start = web_url(url)?;
    let mut config = Config::isolated(1280, 900);
    config.allow_script = true;
    config.arguments = windows_cookies::current_proxy_arg();
    let shared = use_session(&start, bootstrap);
    if shared {
        config.profile = Some(windows_cookies::user_data_dir());
    }
    let end = Instant::now() + Duration::from_millis(timeout_ms.clamp(1000, 60_000) as u64);
    on_sta(config, end, |page| -> Result<Option<String>> {
        page.navigate(url, move |next| can_follow(&start, next, shared), end)?;
        if !bootstrap.is_empty() {
            page.eval(bootstrap, end)?;
        }
        let mut last = None;
        for attempt in 0..14 {
            if attempt > 0 {
                let resume = Instant::now() + Duration::from_millis(350);
                if resume >= end {
                    break;
                }
                pump_until(resume)?;
            }
            let value = match page.eval(expression, end)? {
                Value::String(raw) => serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null),
                json => json,
            };
            if !value.is_object() {
                continue;
            }
            last = Some(value.to_string());
            if value["ready"] == true || value["blocked"] == true {
                break;
            }
        }
        Ok(last)
    })
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_desktop_scopes_sessions_to_trusted_origins() {
        let boards = web_url("https://www.pinterest.com/me/").unwrap();
        assert!(use_session(&boards, ""));
        assert!(!use_session(&boards, "article"));
        assert!(!can_follow(&boards, "https://pinterest.com.example.org/", true));
        let ted = web_url("https://www.ted.com/dashboard/learning-hub").unwrap();
        assert!(use_session(&ted, ""));
        assert!(!use_session(&ted, "defuddle"));
        assert!(can_follow(&ted, "https://auth.ted.com/session/new", true));
        for bad in [
            "file:///C:/a.html",
            "https://example.com@www.ted.com",
            "javascript:alert(1)",
            "https://mp.weixin.qq.com./s/demo",
            "https://wechat.com/",
        ] {
            assert!(web_url(bad).is_none());
            assert!(!can_follow(&ted, bad, false));
        }
        for other in [
            "http://www.ted.com",
            "https://www.ted.com.example.org",
            "https://www.ted.com:9000",
        ] {
            assert!(!use_session(&web_url(other).unwrap(), ""));
            assert!(!can_follow(&ted, other, true));
        }
    }

    #[tokio::test]
    async fn windows_desktop_reads_dynamic_content_in_isolated_profile() {
        use tokio::{
            io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
            net::{TcpListener, TcpStream},
        };
        // WebView2 会预连接。空连接、重试和图标请求都不能耗掉正文的响应。
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = server.local_addr().unwrap();
        let server_task = tokio::spawn(async move {
            while let Ok((mut stream, _)) = server.accept().await {
                tokio::spawn(async move {
                    let mut lines = BufReader::new(&mut stream).lines();
                    let Ok(Some(line)) = lines.next_line().await else {
                        return;
                    };
                    while let Ok(Some(header)) = lines.next_line().await {
                        if header.is_empty() {
                            break;
                        }
                    }
                    let response = if line.starts_with("GET /article ") {
                        let doc = "<!DOCTYPE html><meta charset=utf-8><body><script>setTimeout(()=>document.title='测试片单',450)</script>";
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{doc}",
                            doc.len()
                        )
                    } else {
                        "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".to_owned()
                    };
                    let _ = stream.write_all(response.as_bytes()).await;
                });
            }
        });
        drop(TcpStream::connect(addr).await.unwrap());
        let _idle = TcpStream::connect(addr).await.unwrap();
        let json = tokio::task::spawn_blocking(move || {
            fetch(
                &format!("http://{addr}/article"),
                "window.readSip=()=>document.title",
                "JSON.stringify({ready:readSip()==='测试片单',title:readSip()})",
                20_000,
            )
        })
        .await
        .unwrap();
        server_task.abort();
        let json = json.expect("预连接关闭后仍能读取动态正文");
        let item: Value = serde_json::from_str(&json).unwrap();
        assert_eq!(item["ready"], true);
        assert_eq!(item["title"], "测试片单");
    }
}
