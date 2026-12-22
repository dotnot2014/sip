/**
 * [INPUT]: wechat_mp 直连接口与合成本机回环响应。
 * [OUTPUT]: 验证频控阻断排队请求、登录态诊断、非频控备用请求与错误脱敏。
 * [POS]: wechat_mp 专用离线回归。每个测试持有独立冷却状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;
use std::{collections::VecDeque, sync::Arc};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

struct Reply {
    code: u16,
    body: String,
    delay: Duration,
}

impl Reply {
    fn new(code: u16, body: impl Into<String>) -> Self {
        Self {
            code,
            body: body.into(),
            delay: Duration::ZERO,
        }
    }
}

struct MockMp {
    base: String,
    client: reqwest::Client,
    circuit: WechatCircuit,
    paths: Arc<Mutex<Vec<String>>>,
}

impl MockMp {
    async fn new(replies: Vec<Reply>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let paths = Arc::new(Mutex::new(Vec::new()));
        let request_paths = paths.clone();
        tokio::spawn(async move {
            let mut replies = VecDeque::from(replies);
            while let Ok((stream, _)) = listener.accept().await {
                let mut stream = BufReader::new(stream);
                let mut line = String::new();
                stream.read_line(&mut line).await.unwrap();
                let target = line.split_whitespace().nth(1).unwrap_or("/");
                request_paths
                    .lock()
                    .push(target.split('?').next().unwrap().to_owned());
                loop {
                    line.clear();
                    if stream.read_line(&mut line).await.unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                }
                let reply = replies.pop_front().unwrap_or_else(|| Reply::new(500, ""));
                tokio::time::sleep(reply.delay).await;
                let frame = format!(
                    "HTTP/1.1 {} Reply\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    reply.code,
                    reply.body.len(),
                    reply.body,
                );
                stream.write_all(frame.as_bytes()).await.unwrap();
            }
        });
        Self {
            base,
            client: reqwest::Client::builder().no_proxy().build().unwrap(),
            circuit: WechatCircuit::default(),
            paths,
        }
    }

    fn session(&self) -> WechatMpSession<'_> {
        WechatMpSession {
            client: &self.client,
            base: &self.base,
            circuit: &self.circuit,
            cookie: "synthetic_cookie=fixture",
            token: "synthetic-token",
        }
    }

    async fn fetch(&self) -> Result<Vec<RssArticle>> {
        fetch_mp_articles(&self.session(), "feed:test", "离线测试", "fake-biz", 5).await
    }

    fn assert_paths(&self, paths: &[&str]) {
        assert_eq!(*self.paths.lock(), paths);
    }
}

#[tokio::test]
async fn frequency_response_blocks_fallback_queued_search_and_login_check() {
    let mut reply = Reply::new(200, r#"{"base_resp":{"ret":"200013"}}"#);
    // 让结果晚于请求间隔，验证排队调用等待前一条响应，而非只等待节流。
    reply.delay = Duration::from_millis(MIN_REQUEST_INTERVAL_MS + 50);
    let mp = MockMp::new(vec![reply]).await;
    let session = mp.session();
    let (first, queued) = tokio::join!(mp.fetch(), async {
        tokio::time::sleep(Duration::from_millis(15)).await;
        search_wechat_accounts_mp(&session, "合成账号", 5).await
    });

    assert!(first.unwrap_err().is::<WechatRateLimit>());
    assert!(queued.unwrap_err().is::<WechatRateLimit>());
    let (ok, message) = check_wechat_mp_login(&session).await;
    assert!(!ok && message.contains("频控"));
    assert!(mp.circuit.cooldown().is_some());
    mp.assert_paths(&["/cgi-bin/appmsg"]);
}

#[tokio::test]
async fn detects_frequency_markers_on_non_success_status_and_http_429() {
    for (status, body) in [
        (503, r#"{"ret":0,"err_msg":"频率限制"}"#),
        (429, "synthetic-token"),
    ] {
        let mp = MockMp::new(vec![Reply::new(status, body)]).await;
        let err = mp.fetch().await.unwrap_err();
        assert!(err.is::<WechatRateLimit>());
        assert!(!err.to_string().contains("synthetic-token"));
        mp.assert_paths(&["/cgi-bin/appmsg"]);
    }
}

#[tokio::test]
async fn non_frequency_failure_retains_fallback_and_fallback_respects_limits() {
    let preview = json!({"appmsgex": [{"title":"合成文章","link":"https://example.invalid/post"}]});
    let page = json!({"publish_list": [{"publish_info": preview.to_string()}]});
    let publish = json!({"base_resp": {"ret": 0}, "publish_page": page.to_string()});
    let mp = MockMp::new(vec![
        Reply::new(502, ""),
        Reply::new(200, publish.to_string()),
    ])
    .await;
    assert_eq!(mp.fetch().await.unwrap()[0].title, "合成文章");
    mp.assert_paths(&["/cgi-bin/appmsg", "/cgi-bin/appmsgpublish"]);

    let mp = MockMp::new(vec![
        Reply::new(200, r#"{"base_resp":{"ret":0}}"#),
        Reply::new(200, r#"{"base_resp":{"ret":200013}}"#),
    ])
    .await;
    assert!(mp.fetch().await.unwrap_err().is::<WechatRateLimit>());
    mp.assert_paths(&["/cgi-bin/appmsg", "/cgi-bin/appmsgpublish"]);
}

#[tokio::test]
async fn login_check_reports_session_validity_and_expiry_separately() {
    let mp = MockMp::new(vec![Reply::new(200, "weui-desktop")]).await;
    let (ok, message) = check_wechat_mp_login(&mp.session()).await;
    assert!(ok && message.contains("不保证订阅成功"));
    mp.assert_paths(&["/cgi-bin/home"]);

    let mp = MockMp::new(vec![Reply::new(200, r#"{"base_resp":{"ret":200003}}"#)]).await;
    let (ok, message) = check_wechat_mp_login(&mp.session()).await;
    assert!(!ok && message.contains("登录已过期"));
    assert!(mp.circuit.cooldown().is_none());
    mp.assert_paths(&["/cgi-bin/home"]);
}

#[tokio::test]
async fn remote_errors_do_not_expose_query_tokens() {
    let mp = MockMp::new(vec![Reply::new(
        200,
        r#"{"base_resp":{"ret":7,"err_msg":"remote diagnostic ?token=synthetic-token"}}"#,
    )])
    .await;
    let (ok, message) = check_wechat_mp_login(&mp.session()).await;
    assert!(!ok);
    assert_eq!(message, "微信公众平台返回错误（ret=7）");
}
