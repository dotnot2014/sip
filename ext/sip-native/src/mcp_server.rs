/**
 * [INPUT]: mcp_http 用 Hyper 读取每条消息。SipState 提供本机数据。capabilities 声明工具与权限。book_db 提供摘要。
 * [OUTPUT]: 测试宿主使用动态端口。日用版优先使用浏览器约定的 41937。初始化返回应用版本。activity_summary 返回本次启动的外部请求计数。self_test 通过实际本机端口复验 MCP。exports embedded local MCP (Model Context Protocol 2025-03-26 JSON-RPC 2.0 Streamable HTTP) server on 127.0.0.1:41937 backed by the unified capability registry, persistent read/write token separation, plus Bearer-authenticated local X Bookmarks sync (`/api/x-bookmarks/`) and Web Clipper ingestion (`/api/clip/`) endpoints for Qiaomu Clipper
 * [POS]: Local AI Agent brain gateway and Clipper/CLI ingestion HTTP server turning Sip's SQLite library into a zero-latency hub
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_db::sha256_bytes;
use crate::capabilities;
use crate::state::SipState;
use anyhow::Result;
use once_cell::sync::OnceCell;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use tokio::net::TcpListener;

#[path = "mcp_http.rs"]
mod transport;

pub const PREFERRED_MCP_PORT: u16 = 41937;
const OFFICIAL_QIAOMU_CLIPPER_ORIGIN: &str = "chrome-extension://jniolfihillilkoajpnonlbkhfkiicoo";

fn is_official_clipper_autopair(origin: &str, clipper_hdr: &str) -> bool {
    origin.trim() == OFFICIAL_QIAOMU_CLIPPER_ORIGIN && clipper_hdr.trim() == "1"
}

fn is_sip_extension_autopair(origin: &str, ext_hdr: &str) -> bool {
    let clean = origin.trim();
    ext_hdr.trim() == "1"
        && (clean.starts_with("chrome-extension://")
            || clean.starts_with("safari-web-extension://")
            || clean.starts_with("moz-extension://"))
}

#[derive(Clone, Debug)]
pub struct McpServerInfo {
    pub port: u16,
    pub endpoint_url: String,
    pub token: String,
    pub read_only_token: String,
    pub running: bool,
    activity: Arc<transport::Activity>,
}

impl McpServerInfo {
    pub(crate) fn activity_summary(&self) -> String {
        self.activity.summary()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedMcpTokens {
    write_token: String,
    read_token: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum McpAuthScope {
    ReadOnly,
    ReadWrite,
}

static MCP_INFO: OnceCell<McpServerInfo> = OnceCell::new();

pub fn get_mcp_info() -> Option<McpServerInfo> {
    MCP_INFO.get().cloned()
}

fn generate_persistent_token(prefix: &str, salt: &str) -> String {
    let mut seed = Vec::with_capacity(96);
    seed.extend_from_slice(prefix.as_bytes());
    seed.extend_from_slice(salt.as_bytes());
    let nanos = chrono::Utc::now().timestamp_nanos_opt().unwrap_or(1);
    seed.extend_from_slice(&nanos.to_le_bytes());
    seed.extend_from_slice(&std::process::id().to_le_bytes());
    let stack_addr = (&seed as *const Vec<u8>) as usize;
    seed.extend_from_slice(&stack_addr.to_le_bytes());
    #[cfg(unix)]
    {
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            use std::io::Read;
            let mut rnd = [0u8; 24];
            if f.read_exact(&mut rnd).is_ok() {
                seed.extend_from_slice(&rnd);
            }
        }
    }
    let hex = sha256_bytes(&seed);
    format!("{prefix}_{}", &hex[..40])
}

fn load_or_create_mcp_tokens(data_dir: &Path) -> PersistedMcpTokens {
    let path = data_dir.join("mcp-tokens.json");
    if let Ok(raw) = std::fs::read_to_string(&path) {
        if let Ok(parsed) = serde_json::from_str::<PersistedMcpTokens>(&raw) {
            if !parsed.write_token.trim().is_empty() && !parsed.read_token.trim().is_empty() {
                return parsed;
            }
        }
    }
    let tokens = PersistedMcpTokens {
        write_token: generate_persistent_token("sip_rw", "write"),
        read_token: generate_persistent_token("sip_ro", "read"),
    };
    if let Ok(raw) = serde_json::to_string_pretty(&tokens) {
        let _ = std::fs::write(&path, raw);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        }
    }
    tokens
}

// NSH 把 sip-native 当作普通依赖编译，宿主跑测试时本 crate 的 cfg(test) 仍是 false。
fn browser_pairing_port(is_test: bool, executable: Option<&Path>) -> u16 {
    let nsh_test = executable
        .and_then(Path::file_stem)
        .and_then(|stem| stem.to_str())
        .is_some_and(|name| name.starts_with("nsh-app-") && name.ends_with("-test"));
    if is_test || nsh_test {
        0
    } else {
        PREFERRED_MCP_PORT
    }
}

pub fn start_mcp_server(state: Arc<SipState>) {
    if MCP_INFO.get().is_some() {
        return;
    }
    let tokens = load_or_create_mcp_tokens(&state.data_dir);
    let legacy_token = state.book_server.token.clone();
    let activity = Arc::new(transport::Activity::default());
    let endpoint = Arc::new(transport::Endpoint {
        activity: Arc::clone(&activity),
        state: Arc::clone(&state),
        tokens: tokens.clone(),
        legacy_token,
    });

    let port_res = state.rt.block_on(async move {
        let preferred = browser_pairing_port(
            cfg!(test)
                || (std::env::var_os("SIP_DATA_DIR").is_some()
                    && std::env::var_os("SUBCAST_TEST_AGENT_DIR").is_some()),
            std::env::current_exe().ok().as_deref(),
        );
        let listener = match TcpListener::bind(("127.0.0.1", preferred)).await {
            Ok(l) => l,
            Err(_) => TcpListener::bind("127.0.0.1:0").await?,
        };
        let port = listener.local_addr()?.port();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    continue;
                };
                tokio::spawn(Arc::clone(&endpoint).serve(stream));
            }
        });
        Ok::<u16, anyhow::Error>(port)
    });

    if let Ok(port) = port_res {
        let endpoint_url = format!("http://127.0.0.1:{port}/mcp");
        let info = McpServerInfo {
            port,
            endpoint_url: endpoint_url.clone(),
            token: tokens.write_token.clone(),
            read_only_token: tokens.read_token.clone(),
            running: true,
            activity,
        };
        let _ = MCP_INFO.set(info);

        // Write 0600 discovery file so local CLI scripts & Agents can discover active endpoint
        let cfg_path = state.data_dir.join("mcp-server.json");
        let cfg = json!({
            "name": "sip",
            "transport": "streamable-http",
            "url": endpoint_url,
            "authorization": format!("Bearer {}", tokens.write_token),
            "readOnlyAuthorization": format!("Bearer {}", tokens.read_token),
            "capabilitiesCount": capabilities::all_capabilities().len(),
            "protocolVersion": "2025-03-26",
        });
        if let Ok(raw) = serde_json::to_string_pretty(&cfg) {
            let _ = std::fs::write(&cfg_path, raw);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&cfg_path, std::fs::Permissions::from_mode(0o600));
            }
        }
    }
}

pub fn mcp_tools_schema() -> Value {
    capabilities::mcp_tools_schema(true)
}

pub fn handle_mcp_jsonrpc(state: &Arc<SipState>, req: &Value) -> Value {
    handle_mcp_jsonrpc_with_scope(state, req, true)
}

pub fn handle_mcp_jsonrpc_with_scope(
    state: &Arc<SipState>,
    req: &Value,
    allow_write: bool,
) -> Value {
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2025-03-26",
                "capabilities": {
                    "tools": { "listChanged": false },
                    "resources": { "subscribe": false, "listChanged": false },
                    "prompts": { "listChanged": false }
                },
                "serverInfo": { "name": "sip-mcp", "version": crate::APP_VERSION },
                "instructions": "Sip is an omnimodal personal knowledge hub (RSS, Social, Podcasts, YouTube, Bilibili, TED, HN, Obsidian, WeRead, Local Ebooks, Vocab). Fast workflows: (1) One-shot fetch: sip_fetch_content accepts 'Show:latest', 'Show:#506', ep:/art:/book: IDs, Reddit threads (+ top comments), HN discussions, YouTube/Bilibili/Social/Web URLs, and local files. (2) Cross-platform research: sip_research fans out in parallel across local, reddit, hn, youtube, github, bluesky, podcast, blogs, enriches top Reddit/HN threads, and returns a [S1]..[Sn] evidence pack (synthesize=false by default for zero extra LLM latency). (3) Multi-platform discovery: sip_discover_web supports platforms=[...], sort='latest|top|hot|relevance', subreddit filtering, plus 'radar', 'blogs', 'wechat_catalog', and 'packs'. (4) Publishing & pipelines: sip_export_epub compiles articles/episodes/URLs into EPUB 3 (+ Bookshelf/Kindle), sip_run_pipeline chains fetch->translate->summarize->cards->epub->obsidian->kindle in one call. (5) Resources & Prompts: read sip://briefing/today, sip://subscriptions, sip://stats/month, sip://highlights/recent, sip://vocab/due; use prompts research_topic, podcast_digest, compile_topic_epub, weekly_review."
            }
        }),
        "notifications/initialized" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "tools": capabilities::mcp_tools_schema(allow_write) }
        }),
        "resources/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "resources": mcp_resources_list() }
        }),
        "resources/read" => {
            let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
            match read_mcp_resource(state, uri) {
                Ok((mime, text)) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "contents": [{ "uri": uri, "mimeType": mime, "text": text }]
                    }
                }),
                Err(e) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32002, "message": format!("Resource error: {e}") }
                }),
            }
        }
        "prompts/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "prompts": mcp_prompts_list() }
        }),
        "prompts/get" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match get_mcp_prompt(name, &args) {
                Ok(res) => json!({ "jsonrpc": "2.0", "id": id, "result": res }),
                Err(e) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32602, "message": format!("{e}") }
                }),
            }
        }
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match capabilities::execute_capability(state, name, &args, allow_write) {
                Ok(data) => {
                    let text = serde_json::to_string_pretty(&data).unwrap_or_else(|_| "{}".into());
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": text }],
                            "structuredContent": data,
                            "isError": false
                        }
                    })
                }
                Err(e) => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{ "type": "text", "text": format!("Error: {e}") }],
                        "isError": true
                    }
                }),
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method not found: {method}") }
        }),
    }
}

pub fn mcp_resources_list() -> Value {
    json!([
        {
            "uri": "sip://briefing/today",
            "name": "Today's Daily Briefing",
            "description": "Sip curated cross-modal Daily Briefing for today",
            "mimeType": "application/json"
        },
        {
            "uri": "sip://subscriptions",
            "name": "All Subscriptions",
            "description": "Subscribed Qiaomu featured feeds, RSS/social feeds, podcast/video shows, and Obsidian folders",
            "mimeType": "application/json"
        },
        {
            "uri": "sip://stats/month",
            "name": "Monthly Learning Stats",
            "description": "Cross-modal reading, listening, watching, and highlighting overview for the past month",
            "mimeType": "application/json"
        },
        {
            "uri": "sip://highlights/recent",
            "name": "Recent Highlights (Markdown)",
            "description": "Latest 30 highlights and doc notes exported as Markdown",
            "mimeType": "text/markdown"
        },
        {
            "uri": "sip://vocab/due",
            "name": "Due Vocabulary Cards",
            "description": "FSRS vocabulary cards due for review today",
            "mimeType": "application/json"
        }
    ])
}

fn read_mcp_resource(state: &Arc<SipState>, uri: &str) -> Result<(&'static str, String)> {
    match uri.trim() {
        "sip://briefing/today" => {
            let v = crate::mcp_handlers::handle_get_daily_briefing(state, &json!({}))?;
            Ok(("application/json", serde_json::to_string_pretty(&v)?))
        }
        "sip://subscriptions" => {
            let v = crate::mcp_handlers::handle_list_subscriptions(state, &json!({ "kind": "all" }))?;
            Ok(("application/json", serde_json::to_string_pretty(&v)?))
        }
        "sip://stats/month" => {
            let v = crate::mcp_handlers::handle_get_learning_stats(state, &json!({ "range": "month" }))?;
            Ok(("application/json", serde_json::to_string_pretty(&v)?))
        }
        "sip://highlights/recent" => {
            let v = crate::mcp_handlers::handle_list_highlights(
                state,
                &json!({ "limit": 30, "format": "markdown" }),
            )?;
            let md = v["markdown"].as_str().unwrap_or("").to_string();
            Ok(("text/markdown", md))
        }
        "sip://vocab/due" => {
            let v = crate::mcp_handlers::handle_list_vocab(
                state,
                &json!({ "filter": "due", "limit": 30 }),
            )?;
            Ok(("application/json", serde_json::to_string_pretty(&v)?))
        }
        other => Err(anyhow::anyhow!("Unknown resource URI: {other}")),
    }
}

pub fn mcp_prompts_list() -> Value {
    json!([
        {
            "name": "research_topic",
            "description": "Run a cited cross-platform intelligence brief using Sip's local library + Reddit/HN/YouTube/GitHub",
            "arguments": [
                { "name": "topic", "description": "Topic or question to research", "required": true }
            ]
        },
        {
            "name": "podcast_digest",
            "description": "Fetch and summarize the latest episode of any subscribed podcast or YouTube show in one shot",
            "arguments": [
                { "name": "show", "description": "Show name (e.g. 'Lex Fridman')", "required": true }
            ]
        },
        {
            "name": "compile_topic_epub",
            "description": "Gather the best local articles/episodes on a topic and compile them into a styled EPUB 3 ebook",
            "arguments": [
                { "name": "topic", "description": "Topic for the EPUB anthology", "required": true },
                { "name": "title", "description": "Optional book title", "required": false }
            ]
        },
        {
            "name": "weekly_review",
            "description": "Synthesize weekly learning stats, recent highlights, and due vocabulary into a personal review",
            "arguments": []
        }
    ])
}

fn get_mcp_prompt(name: &str, args: &Value) -> Result<Value> {
    let text = match name.trim() {
        "research_topic" => {
            let topic = args["topic"].as_str().unwrap_or("AI agents");
            format!("请调用 sip_research(topic=\"{topic}\", sources=[\"local\",\"reddit\",\"hn\",\"youtube\",\"github\"], sort=\"latest\", enrich_threads=true, synthesize=false) 获取跨平台证据包 [S1]..[Sn]，然后为我输出一份中文情报简报：一句话结论、核心共识与最新进展（标注 [S#]）、社区分歧与踩坑、值得深挖的链接与推荐订阅源。")
        }
        "podcast_digest" => {
            let show = args["show"].as_str().unwrap_or("Lex Fridman");
            format!("请调用 sip_fetch_content(target=\"{show}:latest\", excerpt_mode=\"smart\", max_chars=40000) 一次性获取该节目最新一期的导读、精读与双语时间戳逐字稿，然后总结核心论点、最精彩的 3 个时间节点和值得保存的金句原话。")
        }
        "compile_topic_epub" => {
            let topic = args["topic"].as_str().unwrap_or("AI Engineering");
            let title = args["title"].as_str().unwrap_or(topic);
            format!("请先用 sip_search_knowledge(query=\"{topic}\", sort=\"recent\", limit=10) 挑选最有深度的 5–8 篇文章或播客单集，再调用 sip_export_epub(items=..., title=\"{title}\", cover_theme=\"paper\", include_highlights=true, add_to_bookshelf=true) 编译成 EPUB 3 电子书并告诉我导出路径与章节清单。")
        }
        "weekly_review" => {
            "请依次读取 sip://stats/month、sip://highlights/recent 和 sip://vocab/due 资源，为我生成一份本周学习复盘：投入分布与亮点、近期划线折射的核心主题、以及 3 个待复习生词的语境造句练习。".to_string()
        }
        other => return Err(anyhow::anyhow!("Unknown prompt: {other}")),
    };
    Ok(json!({
        "description": name,
        "messages": [{
            "role": "user",
            "content": { "type": "text", "text": text }
        }]
    }))
}

pub fn self_test(state: &SipState) -> Result<Value> {
    let info = get_mcp_info().ok_or_else(|| anyhow::anyhow!("本机 MCP 服务尚未启动"))?;
    let count = state.rt.block_on(transport::probe(info.port, &info.token))?;
    Ok(json!({
        "ok": true,
        "toolsCount": count,
        "status": get_mcp_status_payload(state),
    }))
}

pub fn get_mcp_status_payload(state: &SipState) -> Value {
    let info = get_mcp_info();
    let hl_count = state
        .rss_db
        .lock()
        .list_highlights(None, None)
        .map(|v| v.len())
        .unwrap_or(0);
    let art_count = state
        .rss_db
        .lock()
        .list_articles(None, None, None, None, false, false, None, 500)
        .map(|v| v.len())
        .unwrap_or(0);
    let book_count = state
        .book_db
        .lock()
        .list_books()
        .map(|v| v.len())
        .unwrap_or(0);
    let (running, port, url, token, read_only_token) = match info {
        Some(i) => (i.running, i.port, i.endpoint_url, i.token, i.read_only_token),
        None => (false, 0, String::new(), String::new(), String::new()),
    };

    json!({
        "running": running,
        "port": port,
        "endpointUrl": url,
        "token": token,
        "readOnlyToken": read_only_token,
        "configFile": state.data_dir.join("mcp-server.json").to_string_lossy(),
        "capabilitiesCount": capabilities::all_capabilities().len(),
        "tools": mcp_tools_schema(),
        "brainStats": {
            "highlights": hl_count,
            "articles": art_count,
            "books": book_count,
        }
    })
}

fn allowed_cors_origin(origin: &str) -> &str {
    let clean = origin.trim();
    if clean.starts_with("chrome-extension://")
        || clean.starts_with("moz-extension://")
        || clean.starts_with("safari-web-extension://")
        || clean.starts_with("http://127.0.0.1")
        || clean.starts_with("http://localhost")
    {
        clean
    } else {
        "http://127.0.0.1"
    }
}

fn query_param(target: &str, key: &str) -> Option<String> {
    let prefix = format!("{key}=");
    target
        .split_once('?')
        .and_then(|(_, q)| {
            q.split('&')
                .find_map(|p| p.strip_prefix(&prefix))
                .map(|v| {
                    urlencoding::decode(v)
                        .map(|s| s.into_owned())
                        .unwrap_or_else(|_| v.to_string())
                })
        })
}

fn resolve_auth_scope(
    auth_header: &str,
    query_tok: &str,
    write_token: &str,
    read_token: &str,
    legacy_token: &str,
) -> Option<McpAuthScope> {
    let bearer = auth_header.strip_prefix("Bearer ").map(str::trim).unwrap_or("");
    let candidate = if !bearer.is_empty() { bearer } else { query_tok };
    if candidate.is_empty() {
        return None;
    }
    if candidate == write_token || (!legacy_token.is_empty() && candidate == legacy_token) {
        Some(McpAuthScope::ReadWrite)
    } else if candidate == read_token {
        Some(McpAuthScope::ReadOnly)
    } else {
        None
    }
}

#[test]
fn browser_port_stays_free_during_parallel_layout_tests() {
    for host in [
        "target/debug/nsh-app-nsh-icon-13b2ea15-test",
        "nsh-app-nsh-icon-13b2ea15-test.exe",
    ] {
        assert_eq!(browser_pairing_port(false, Some(Path::new(host))), 0);
    }
    assert_eq!(browser_pairing_port(true, Some(Path::new("Sip"))), 0);
    for host in ["Sip", "Sip.exe", "nsh-app-13b2ea15-macos-app"] {
        assert_eq!(
            browser_pairing_port(false, Some(Path::new(host))),
            PREFERRED_MCP_PORT
        );
    }
    assert_eq!(browser_pairing_port(false, None), PREFERRED_MCP_PORT);
}

#[test]
fn published_tools_match_available_features() {
    let tools = mcp_tools_schema();
    let names: Vec<_> = tools.as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, [
        // 20 Read
        "sip_search_knowledge",
        "sip_list_highlights",
        "sip_get_document",
        "sip_get_ambient_connections",
        "sip_discover_web",
        "sip_preview_source",
        "sip_get_hn",
        "sip_list_subscriptions",
        "sip_list_articles",
        "sip_list_shows",
        "sip_list_episodes",
        "sip_get_episode",
        "sip_list_books",
        "sip_get_book",
        "sip_list_vocab",
        "sip_lookup_word",
        "sip_get_daily_briefing",
        "sip_get_recommendations",
        "sip_get_learning_stats",
        "sip_run_diagnostics",
        // 20 Write
        "sip_add_highlight",
        "sip_manage_highlight",
        "sip_subscribe",
        "sip_unsubscribe",
        "sip_manage_subscription",
        "sip_add_rss_subscription",
        "sip_refresh_feeds",
        "sip_update_article",
        "sip_save_url",
        "sip_clip_social",
        "sip_update_episode",
        "sip_episode_ai_action",
        "sip_download_book",
        "sip_export_epub",
        "sip_export_knowledge",
        "sip_add_vocab",
        "sip_rate_vocab",
        "sip_ask_content",
        "sip_trigger_sync",
        "sip_send_feedback",
        // 5 CLI-Converged Omnichannel Superpowers
        "sip_fetch_content",
        "sip_research",
        "sip_translate",
        "sip_generate_cards",
        "sip_run_pipeline",
    ]);
}

#[test]
fn auth_scope_separates_read_and_write_tokens() {
    assert_eq!(
        resolve_auth_scope("Bearer rw_tok", "", "rw_tok", "ro_tok", "leg_tok"),
        Some(McpAuthScope::ReadWrite)
    );
    assert_eq!(
        resolve_auth_scope("Bearer ro_tok", "", "rw_tok", "ro_tok", "leg_tok"),
        Some(McpAuthScope::ReadOnly)
    );
    assert_eq!(
        resolve_auth_scope("", "leg_tok", "rw_tok", "ro_tok", "leg_tok"),
        Some(McpAuthScope::ReadWrite)
    );
    assert_eq!(
        resolve_auth_scope("Bearer wrong", "", "rw_tok", "ro_tok", "leg_tok"),
        None
    );
}

#[test]
fn clip_endpoints_require_write_scope() {
    use transport::requires_write;
    assert!(requires_write("/api/clip/handshake"));
    assert!(requires_write("/api/clip/ingest"));
    assert!(requires_write("/api/x-bookmarks/ingest"));
    assert!(!requires_write("/health"));
}

#[test]
fn auto_pair_allows_only_official_clipper_origin() {
    assert!(is_official_clipper_autopair(
        "chrome-extension://jniolfihillilkoajpnonlbkhfkiicoo",
        "1"
    ));
    assert!(!is_official_clipper_autopair(
        "chrome-extension://jniolfihillilkoajpnonlbkhfkiicoo",
        ""
    ));
    assert!(!is_official_clipper_autopair(
        "https://evil.example.com",
        "1"
    ));
    assert!(!is_official_clipper_autopair(
        "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "1"
    ));
}

#[test]
fn sip_extension_autopair_accepts_extension_origins_only() {
    assert!(is_sip_extension_autopair(
        "safari-web-extension://1234-5678",
        "1"
    ));
    assert!(is_sip_extension_autopair(
        "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        "1"
    ));
    assert!(is_sip_extension_autopair(
        "moz-extension://uuid-value",
        "1"
    ));
    assert!(!is_sip_extension_autopair(
        "safari-web-extension://1234-5678",
        ""
    ));
    assert!(!is_sip_extension_autopair(
        "https://evil.example.com",
        "1"
    ));
    assert!(!is_sip_extension_autopair("", "1"));
}
