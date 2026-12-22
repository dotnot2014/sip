/**
 * [INPUT]: mcp_server 提供本机监听器、鉴权规则和 JSON-RPC 分派。Hyper 负责 HTTP/1 消息边界。
 * [OUTPUT]: 视频链接剪藏跳过网页正文抽取，交给音视频库。Activity 只累计外部请求次数。probe 发出初始化、通知和分块工具请求。Endpoint 在同一连接逐次消费完整请求。支持 Content-Length、分块正文与持续连接。
 * [POS]: MCP、剪藏和书签共享本机 HTTP 服务。解析与读写鉴权按请求执行。连接结束时先关闭发送端。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{
    McpAuthScope, PREFERRED_MCP_PORT, PersistedMcpTokens, allowed_cors_origin, get_mcp_info,
    handle_mcp_jsonrpc_with_scope, is_official_clipper_autopair, query_param, resolve_auth_scope,
};
use crate::{diagnostics::SipErrorCode, state::SipState};
use http_body_util::{BodyExt, Full, LengthLimitError, Limited};
use hyper::{
    Request, Response, StatusCode,
    body::{Body, Bytes, Incoming},
    header,
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::{Value, json};
use std::{
    convert::Infallible,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering::Relaxed},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};

const MAX_BODY: usize = 8 * 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(30);
type Reply = Response<Full<Bytes>>;

fn empty(status: StatusCode) -> Reply {
    let mut reply = Response::new(Full::new(Bytes::new()));
    *reply.status_mut() = status;
    reply
}

fn json_reply(status: StatusCode, payload: Value) -> Reply {
    let mut reply = Response::new(Full::new(Bytes::from(payload.to_string())));
    *reply.status_mut() = status;
    reply.headers_mut().insert(
        header::CONTENT_TYPE,
        header::HeaderValue::from_static("application/json; charset=utf-8"),
    );
    reply
}

fn cors(reply: &mut Reply, origin: &str) {
    let headers = reply.headers_mut();
    if let Ok(value) = header::HeaderValue::from_str(allowed_cors_origin(origin)) {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
    }
    headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, header::HeaderValue::from_static(
        "Content-Type, Authorization, X-Qiaomu-Clipper, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID",
    ));
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        header::HeaderValue::from_static("POST, GET, OPTIONS"),
    );
    headers.insert(header::VARY, header::HeaderValue::from_static("Origin"));
}

// 上限针对解码后的正文，也适用于没有声明长度的分块请求。读取失败绝不分派半截消息。
async fn read_body(body: Incoming) -> Result<Bytes, StatusCode> {
    if body.size_hint().lower() > MAX_BODY as u64 {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    match timeout(READ_TIMEOUT, Limited::new(body, MAX_BODY).collect()).await {
        Ok(Ok(data)) => Ok(data.to_bytes()),
        Ok(Err(e)) if e.is::<LengthLimitError>() => Err(StatusCode::PAYLOAD_TOO_LARGE),
        Ok(Err(_)) => Err(StatusCode::BAD_REQUEST),
        Err(_) => Err(StatusCode::REQUEST_TIMEOUT),
    }
}

const PROBE_AGENT: &str = "Sip-MCP-Self-Test/1";

// 只在本次监听期间累计。计数器不接收客户端地址、令牌、请求正文或错误文本。
#[derive(Default, Debug)]
pub(super) struct Activity {
    posts: AtomicUsize,
    unauthorized: AtomicUsize,
    incomplete: AtomicUsize,
    invalid_json: AtomicUsize,
    initialize: AtomicUsize,
    tools_list: AtomicUsize,
}

impl Activity {
    pub(super) fn summary(&self) -> String {
        format!(
            "本次启动收到外部请求 {} 次，初始化 {} 次，工具查询 {} 次。鉴权失败 {} 次，正文读取失败 {} 次，JSON 解析失败 {} 次。",
            self.posts.load(Relaxed),
            self.initialize.load(Relaxed),
            self.tools_list.load(Relaxed),
            self.unauthorized.load(Relaxed),
            self.incomplete.load(Relaxed),
            self.invalid_json.load(Relaxed),
        )
    }
}

fn field<'a>(headers: &'a hyper::HeaderMap, name: &str) -> &'a str {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
}

pub(super) struct Endpoint {
    pub(super) activity: Arc<Activity>,
    pub(super) state: Arc<SipState>,
    pub(super) tokens: PersistedMcpTokens,
    pub(super) legacy_token: String,
}

impl Endpoint {
    pub(super) async fn serve(self: Arc<Self>, mut socket: TcpStream) {
        let service = service_fn(move |request| {
            let endpoint = Arc::clone(&self);
            async move { Ok::<_, Infallible>(endpoint.respond(request).await) }
        });
        let _ = http1::Builder::new()
            .timer(TokioTimer::new())
            .header_read_timeout(READ_TIMEOUT)
            .max_buf_size(64 * 1024)
            .keep_alive(true)
            .half_close(true)
            .serve_connection(TokioIo::new(&mut socket), service)
            .await;

        // Windows 上，丢弃仍有接收数据的套接字会使已写出的响应被重置。
        // 先发送 FIN，再短暂等待对端结束。限制等待时间和剩余读取量。
        let _ = socket.shutdown().await;
        let _ = timeout(Duration::from_millis(500), async {
            tokio::io::copy(&mut socket.take(64 * 1024), &mut tokio::io::sink()).await
        })
        .await;
    }

    async fn respond(&self, request: Request<Incoming>) -> Reply {
        let (parts, body) = request.into_parts();
        // 自检走相同的鉴权和分派路径，排除在外部调用计数之外。
        let activity = (parts.method == hyper::Method::POST
            && parts.uri.path() == "/mcp"
            && field(&parts.headers, "user-agent") != PROBE_AGENT)
            .then_some(self.activity.as_ref());
        if let Some(stats) = activity {
            stats.posts.fetch_add(1, Relaxed);
        }
        let mut reply = match read_body(body).await {
            Ok(bytes) => self.route(&parts, &bytes, activity).await,
            Err(status) => {
                if let Some(stats) = activity {
                    stats.incomplete.fetch_add(1, Relaxed);
                }
                let mut reply = empty(status);
                reply.headers_mut().insert(
                    header::CONNECTION,
                    header::HeaderValue::from_static("close"),
                );
                reply
            }
        };
        if reply.status() == StatusCode::UNAUTHORIZED
            && let Some(stats) = activity
        {
            stats.unauthorized.fetch_add(1, Relaxed);
        }
        cors(&mut reply, field(&parts.headers, "origin"));
        reply
    }

    async fn route(
        &self,
        parts: &hyper::http::request::Parts,
        body: &[u8],
        activity: Option<&Activity>,
    ) -> Reply {
        let method = parts.method.as_str();
        let target = parts
            .uri
            .path_and_query()
            .map(|q| q.as_str())
            .unwrap_or("/");
        let path = parts.uri.path();
        let origin = field(&parts.headers, "origin");
        let authorization = field(&parts.headers, "authorization");
        let clipper_header = field(&parts.headers, "x-qiaomu-clipper");
        if method == "OPTIONS" {
            let mut reply = empty(StatusCode::NO_CONTENT);
            reply.headers_mut().insert(
                header::ACCESS_CONTROL_MAX_AGE,
                header::HeaderValue::from_static("600"),
            );
            return reply;
        }
        if path == "/health" {
            return json_reply(StatusCode::OK, json!({ "ok": true, "server": "sip-mcp" }));
        }
        if method == "POST" && path == "/api/clip/auto-pair" {
            if !is_official_clipper_autopair(origin, clipper_header) {
                return json_reply(
                    StatusCode::FORBIDDEN,
                    json!({
                        "ok": false, "error": "Forbidden: auto-pair is restricted to official Qiaomu Clipper"
                    }),
                );
            }
            let (_, clip_name) = crate::web_clipper::clip_folder_display_name(&self.state);
            let port = get_mcp_info().map(|i| i.port).unwrap_or(PREFERRED_MCP_PORT);
            return json_reply(
                StatusCode::OK,
                json!({
                    "ok": true, "app": "Sip", "url": format!("http://127.0.0.1:{port}"),
                    "token": self.tokens.write_token, "protocolVersion": 1,
                    "supportsClip": true, "clipFolderName": clip_name,
                }),
            );
        }

        // 长连接只复用套接字。同一连接的下一条消息不能继承本次的权限。
        let query_token = query_param(target, "token").unwrap_or_default();
        let Some(scope) = resolve_auth_scope(
            authorization,
            &query_token,
            &self.tokens.write_token,
            &self.tokens.read_token,
            &self.legacy_token,
        ) else {
            return json_reply(
                StatusCode::UNAUTHORIZED,
                json!({
                    "code": SipErrorCode::McpUnauthorized.as_str(),
                    "error": "Unauthorized: missing or invalid Bearer token"
                }),
            );
        };
        let allow_write = scope == McpAuthScope::ReadWrite;
        if path == "/mcp" {
            if method == "POST" {
                return rpc(&self.state, body, allow_write, activity).await;
            }
            let mut reply = empty(StatusCode::METHOD_NOT_ALLOWED);
            reply.headers_mut().insert(
                header::ALLOW,
                header::HeaderValue::from_static("POST, OPTIONS"),
            );
            return reply;
        }
        if requires_write(path) && !allow_write {
            return json_reply(
                StatusCode::FORBIDDEN,
                json!({
                    "code": SipErrorCode::McpWriteForbidden.as_str(),
                    "error": "Forbidden: write-enabled MCP token required"
                }),
            );
        }
        clipper(&self.state, method, path, target, body).await
    }
}

pub(super) fn requires_write(path: &str) -> bool {
    path.starts_with("/api/x-bookmarks/") || path.starts_with("/api/clip/")
}

async fn rpc(
    state: &Arc<SipState>,
    body: &[u8],
    allow_write: bool,
    activity: Option<&Activity>,
) -> Reply {
    let request = match serde_json::from_slice::<Value>(body) {
        Ok(request) => request,
        Err(e) => {
            if let Some(stats) = activity {
                stats.invalid_json.fetch_add(1, Relaxed);
            }
            return json_reply(
                StatusCode::OK,
                json!({
                    "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": format!("Parse error: {e}") }
                }),
            );
        }
    };
    let method = request.get("method").and_then(Value::as_str);
    if let Some(stats) = activity {
        match method {
            Some("initialize") => {
                stats.initialize.fetch_add(1, Relaxed);
            }
            Some("tools/list") => {
                stats.tools_list.fetch_add(1, Relaxed);
            }
            _ => {}
        }
    }
    if method.is_some_and(|m| m.starts_with("notifications/"))
        && request.get("id").is_none_or(Value::is_null)
    {
        return empty(StatusCode::ACCEPTED);
    }
    let st = Arc::clone(state);
    let reply = tokio::task::spawn_blocking(move || handle_mcp_jsonrpc_with_scope(&st, &request, allow_write))
        .await.unwrap_or_else(|e| json!({
            "jsonrpc": "2.0", "id": null, "error": { "code": -32603, "message": format!("Internal error: {e}") }
        }));
    json_reply(StatusCode::OK, reply)
}

async fn clipper(
    state: &Arc<SipState>,
    method: &str,
    path_only: &str,
    target: &str,
    body_bytes: &[u8],
) -> Reply {
    // --- 网页剪藏 ---
    if method == "GET" && path_only == "/api/clip/handshake" {
        let (clip_dir, clip_name) = crate::web_clipper::clip_folder_display_name(state);
        return json_reply(
            StatusCode::OK,
            json!({
                "ok": true,
                "app": "Sip",
                "protocolVersion": 1,
                "supportsClip": true,
                "clipFolderName": clip_name,
                "clipFolderPath": clip_dir.to_string_lossy(),
            }),
        );
    }

    if method == "POST" && (path_only == "/api/clip/ingest" || path_only == "/api/clip/html") {
        let (status, reply) = match serde_json::from_slice::<Value>(body_bytes) {
            Ok(mut v) => {
                // 仅有 HTML 时复用正文抽取器。
                let has_md = v
                    .get("markdown")
                    .and_then(Value::as_str)
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false);
                let raw_html = v
                    .get("html")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_default();
                let url_str = v
                    .get("url")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_default();
                if !has_md
                    && !raw_html.trim().is_empty()
                    && !url_str.trim().is_empty()
                    && !crate::web_clipper::is_clip_media_url(&url_str)
                {
                    match crate::readability::extract_from_html(&raw_html, &url_str) {
                        Ok(ext) => {
                            if let Some(obj) = v.as_object_mut() {
                                obj.entry("title".to_string())
                                    .or_insert_with(|| json!(ext.title));
                                obj.insert("markdown".to_string(), json!(ext.content_markdown));
                                obj.entry("author".to_string())
                                    .or_insert_with(|| json!(ext.byline));
                                obj.entry("siteName".to_string())
                                    .or_insert_with(|| json!(ext.site_name));
                                obj.entry("excerpt".to_string())
                                    .or_insert_with(|| json!(ext.excerpt));
                            }
                        }
                        Err(e) => {
                            return json_reply(
                                StatusCode::BAD_REQUEST,
                                json!({ "ok": false, "error": e.to_string() }),
                            );
                        }
                    }
                }
                match crate::web_clipper::ingest_clipped_document(state, &v).await {
                    Ok(res) => (StatusCode::OK, res),
                    Err(e) => (
                        StatusCode::BAD_REQUEST,
                        json!({ "ok": false, "error": e.to_string() }),
                    ),
                }
            }
            Err(e) => (
                StatusCode::BAD_REQUEST,
                json!({ "ok": false, "error": format!("JSON 解析失败：{e}") }),
            ),
        };
        return json_reply(status, reply);
    }

    // --- 书签同步 ---
    if method == "GET" && path_only == "/api/x-bookmarks/handshake" {
        let (_clip_dir, clip_name) = crate::web_clipper::clip_folder_display_name(state);
        let reply = match crate::x_bookmarks::get_extension_sync_state(state, None) {
            Ok(st) => json!({
                "ok": true,
                "app": "Sip",
                "protocolVersion": 1,
                "supportsClip": true,
                "clipFolderName": clip_name,
                "total": st["total"],
                "pendingUnbookmarksCount": st["pendingUnbookmarks"].as_array().map(|a| a.len()).unwrap_or(0),
                "allowRemoteUnbookmark": st["allowRemoteUnbookmark"],
            }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        };
        return json_reply(StatusCode::OK, reply);
    }

    if method == "GET" && path_only == "/api/x-bookmarks/state" {
        let account = query_param(target, "account");
        let reply = match crate::x_bookmarks::get_extension_sync_state(state, account.as_deref()) {
            Ok(v) => v,
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        };
        return json_reply(StatusCode::OK, reply);
    }

    if method == "POST" && path_only == "/api/x-bookmarks/ingest" {
        let parsed = serde_json::from_slice::<Value>(body_bytes);
        let reply = match parsed {
            Ok(v) => {
                let source = v.get("source").and_then(Value::as_str).unwrap_or("clipper");
                let account = v
                    .get("account")
                    .or_else(|| v.get("accountHandle"))
                    .and_then(Value::as_str);
                let items = crate::x_bookmarks::parse_bookmarks_json(&v, source);
                let auto_archive =
                    crate::x_bookmarks::load_x_sync_settings(state).auto_archive_links;
                let new_ids: Vec<String> = if auto_archive {
                    items
                        .iter()
                        .take(5)
                        .map(|it| crate::x_bookmarks::article_id_for_tweet(&it.tweet_id))
                        .collect()
                } else {
                    Vec::new()
                };
                match crate::x_bookmarks::ingest_bookmarks(state, &items, source, account) {
                    Ok(res) => {
                        if auto_archive && !new_ids.is_empty() {
                            let st_bg = Arc::clone(state);
                            tokio::spawn(async move {
                                for aid in new_ids {
                                    let _ = crate::x_sync_sources::enrich_x_bookmark_external_link(
                                        &st_bg, &aid,
                                    )
                                    .await;
                                }
                            });
                        }
                        res
                    }
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            Err(e) => json!({ "ok": false, "error": format!("JSON 解析失败：{e}") }),
        };
        return json_reply(StatusCode::OK, reply);
    }

    if method == "POST" && path_only == "/api/x-bookmarks/unbookmark-ack" {
        let reply = match serde_json::from_slice::<Value>(body_bytes) {
            Ok(v) => {
                let results = v
                    .get("results")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                match crate::x_bookmarks::ack_pending_unbookmarks(state, &results) {
                    Ok(r) => r,
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                }
            }
            Err(e) => json!({ "ok": false, "error": format!("JSON 解析失败：{e}") }),
        };
        return json_reply(StatusCode::OK, reply);
    }

    empty(StatusCode::NOT_FOUND)
}

/// 直接连正在监听的回环地址，不使用系统代理，也不跟随重定向。
pub(super) async fn probe(port: u16, token: &str) -> anyhow::Result<usize> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .user_agent(PROBE_AGENT)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()?;
    let url = format!("http://127.0.0.1:{port}/mcp");
    let post = || {
        client
            .post(&url)
            .bearer_auth(token)
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("MCP-Protocol-Version", "2025-03-26")
    };
    let init = post().json(&json!({
        "jsonrpc":"2.0","id":1,"method":"initialize",
        "params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"Sip","version":"1"}}
    })).send().await?.error_for_status()?.json::<Value>().await?;
    anyhow::ensure!(
        init["id"] == 1
            && init["result"]["serverInfo"]["name"] == "sip-mcp"
            && init["result"]["serverInfo"]["version"] == crate::APP_VERSION,
        "MCP 初始化未返回本机服务信息"
    );
    let initialized = post()
        .json(&json!({
            "jsonrpc":"2.0","method":"notifications/initialized"
        }))
        .send()
        .await?;
    anyhow::ensure!(
        initialized.status() == StatusCode::ACCEPTED && initialized.bytes().await?.is_empty(),
        "MCP 初始化通知未被接受"
    );

    // 客户端可以分块发送 JSON。自检覆盖带长度的初始化和不预告正文长度的工具查询。
    let data = Full::new(Bytes::from_static(
        br#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
    ));
    let list = post()
        .header(header::CONTENT_TYPE, "application/json")
        .body(reqwest::Body::wrap_stream(data.into_data_stream()))
        .send()
        .await?
        .error_for_status()?
        .json::<Value>()
        .await?;
    let count = list["result"]["tools"].as_array().map_or(0, Vec::len);
    anyhow::ensure!(list["id"] == 2 && count > 0, "MCP 服务未返回工具列表");
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::net::TcpListener;

    #[test]
    fn mcp_keeps_http_connections_but_not_the_previous_requests_permissions() -> anyhow::Result<()>
    {
        let state = SipState::global()?;
        let activity = Arc::new(Activity::default());
        let endpoint = Arc::new(Endpoint {
            activity: Arc::clone(&activity),
            state: state.clone(),
            tokens: PersistedMcpTokens {
                write_token: "write".into(),
                read_token: "read".into(),
            },
            legacy_token: String::new(),
        });
        state.rt.block_on(async move {
            let listener = TcpListener::bind("127.0.0.1:0").await?;
            let port = listener.local_addr()?.port();
            let accepted = Arc::new(AtomicUsize::new(0));
            let counter = Arc::clone(&accepted);
            let listener_task = tokio::spawn(async move {
                while let Ok((socket, _)) = listener.accept().await {
                    counter.fetch_add(1, Ordering::Relaxed);
                    tokio::spawn(Arc::clone(&endpoint).serve(socket));
                }
            });
            let result = timeout(Duration::from_secs(15), run_checks(port, &accepted)).await;
            listener_task.abort();
            result??;
            assert_eq!(activity.posts.load(Relaxed), 7);
            assert_eq!(activity.initialize.load(Relaxed), 1);
            assert_eq!(activity.tools_list.load(Relaxed), 1);
            assert_eq!(activity.unauthorized.load(Relaxed), 1);
            assert_eq!(activity.incomplete.load(Relaxed), 1);
            assert_eq!(activity.invalid_json.load(Relaxed), 1);
            assert!(!activity.summary().contains("DEMO_PRIVATE"));
            Ok(())
        })
    }

    async fn run_checks(port: u16, accepted: &AtomicUsize) -> anyhow::Result<()> {
        assert!(probe(port, "read").await? > 0);
        assert!(probe(port, "write").await? > 0);
        let base = format!("http://127.0.0.1:{port}");
        let client = reqwest::Client::builder().no_proxy().build()?;
        let request = || {
            client
                .post(format!("{base}/mcp"))
                .json(&json!({"id":3,"jsonrpc":"2.0","method":"ping"}))
        };
        let ok = request().bearer_auth("write").send().await?;
        let connection = accepted.load(Ordering::Relaxed);
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.json::<Value>().await?["id"], 3);
        let unauthed = request().send().await?;
        assert_eq!(unauthed.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(connection, accepted.load(Ordering::Relaxed));
        assert!(unauthed.json::<Value>().await?["error"].is_string());
        let clip = client
            .get(format!("{base}/api/clip/handshake"))
            .bearer_auth("read")
            .send()
            .await?;
        assert_eq!(clip.status(), StatusCode::FORBIDDEN);
        let options = client
            .request(reqwest::Method::OPTIONS, format!("{base}/mcp"))
            .send()
            .await?;
        assert_eq!(options.status(), StatusCode::NO_CONTENT);
        assert!(
            options.headers()[header::ACCESS_CONTROL_ALLOW_HEADERS]
                .to_str()?
                .contains("MCP-Protocol-Version")
        );
        let get = client.get(format!("{base}/mcp?token=read")).send().await?;
        assert_eq!(get.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(get.headers()[header::ALLOW], "POST, OPTIONS");
        let too_large = client
            .post(format!("{base}/mcp"))
            .bearer_auth("write")
            .body(reqwest::Body::wrap_stream(
                Full::new(Bytes::from(vec![b' '; MAX_BODY + 1])).into_data_stream(),
            ))
            .send()
            .await?;
        assert_eq!(too_large.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let invalid = client
            .post(format!("{base}/mcp"))
            .bearer_auth("read")
            .body("DEMO_PRIVATE")
            .send()
            .await?
            .json::<Value>()
            .await?;
        assert_eq!(invalid["error"]["code"], -32700);
        for method in ["initialize", "tools/list"] {
            let response = client
                .post(format!("{base}/mcp"))
                .bearer_auth("read")
                .json(&json!({"id":4,"jsonrpc":"2.0","method":method}))
                .send()
                .await?;
            assert_eq!(response.status(), StatusCode::OK);
        }
        assert_eq!(
            request().bearer_auth("read").send().await?.status(),
            StatusCode::OK
        );
        Ok(())
    }
}
