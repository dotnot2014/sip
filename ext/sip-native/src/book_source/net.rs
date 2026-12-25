use super::transport;
pub(crate) use super::transport::validate_safe_url;
/**
 * [INPUT]: transport 校验网络地址。db 提供独立书源的 Cookie。schema 解析请求配置。
 * [OUTPUT]: 按书源限速。逐跳读取章节与订阅。编码查询并解码正文。
 * [POS]: 书源规则与网络之间的入口。只向书源原站发送凭据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_source::db;
use crate::book_source::schema::{UrlOption, parse_headers_json};
use crate::state::SipState;
use anyhow::{Result, anyhow};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use reqwest::header::{CONTENT_TYPE, COOKIE, HeaderMap, HeaderName, HeaderValue, SET_COOKIE, USER_AGENT};
use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

const DEFAULT_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";
const MAX_RESPONSE_BYTES: usize = 6 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExecutionIntent {
    InteractiveUser,
    BackgroundPrefetch,
    SilentSync,
}

#[derive(Clone, Debug)]
pub enum SourceError {
    NeedsVerification(String),
    RateLimited(u64),
    Network(String),
    BlockedUrl(String),
}

impl std::fmt::Display for SourceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SourceError::NeedsVerification(m) => write!(f, "需要站点验证：{m}"),
            SourceError::RateLimited(s) => write!(f, "站点限流冷却中（{s}s）"),
            SourceError::Network(m) => write!(f, "{m}"),
            SourceError::BlockedUrl(m) => write!(f, "已拦截不安全地址：{m}"),
        }
    }
}
impl std::error::Error for SourceError {}

pub fn resolve_url(base: &str, raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        return String::new();
    }
    if t.starts_with("http://") || t.starts_with("https://") {
        return t.to_string();
    }
    if t.starts_with("//") {
        let scheme = reqwest::Url::parse(base)
            .map(|u| u.scheme().to_string())
            .unwrap_or_else(|_| "https".to_string());
        return format!("{scheme}:{t}");
    }
    if let Ok(b) = reqwest::Url::parse(base) {
        if let Ok(j) = b.join(t) {
            return j.to_string();
        }
    }
    t.to_string()
}

/// Encodes a search keyword using UTF-8 or GB18030/GBK percent-encoding.
pub fn encode_query_with_charset(text: &str, charset: Option<&str>) -> String {
    let is_gbk = charset
        .map(|c| {
            let l = c.to_ascii_lowercase();
            l.contains("gbk") || l.contains("gb2312") || l.contains("gb18030")
        })
        .unwrap_or(false);
    let bytes: Vec<u8> = if is_gbk {
        let (cow, _, _) = encoding_rs::GB18030.encode(text);
        cow.into_owned()
    } else {
        text.as_bytes().to_vec()
    };
    let mut out = String::with_capacity(bytes.len() * 3);
    for b in bytes {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Decodes response bytes prioritizing explicit option charset > Content-Type > HTML meta > UTF-8 fallback GB18030.
pub fn decode_response_bytes(bytes: &[u8], option_charset: Option<&str>, content_type: Option<&str>) -> String {
    let pick_encoding = |label: &str| -> Option<&'static encoding_rs::Encoding> {
        let clean = label.trim().trim_matches(['"', '\'']).to_ascii_lowercase();
        if clean.is_empty() {
            return None;
        }
        encoding_rs::Encoding::for_label(clean.as_bytes())
    };
    if let Some(opt_c) = option_charset {
        if let Some(enc) = pick_encoding(opt_c) {
            let (cow, _, _) = enc.decode(bytes);
            return cow.into_owned();
        }
    }
    if let Some(ct) = content_type {
        if let Some(pos) = ct.to_ascii_lowercase().find("charset=") {
            let raw = ct[pos + 8..].split(';').next().unwrap_or("");
            if let Some(enc) = pick_encoding(raw) {
                let (cow, _, _) = enc.decode(bytes);
                return cow.into_owned();
            }
        }
    }
    // Peek HTML meta charset in first 2048 bytes
    let head_len = bytes.len().min(2048);
    let head = String::from_utf8_lossy(&bytes[..head_len]).to_ascii_lowercase();
    if head.contains("charset=gbk")
        || head.contains("charset=\"gbk\"")
        || head.contains("charset=gb2312")
        || head.contains("charset=\"gb2312\"")
        || head.contains("charset=gb18030")
    {
        let (cow, _, _) = encoding_rs::GB18030.decode(bytes);
        return cow.into_owned();
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => {
            let (cow, _, _) = encoding_rs::GB18030.decode(bytes);
            cow.into_owned()
        }
    }
}

// ── Per-Source Rate Limiter ─────────────────────────────────────────────────

struct SourceRateState {
    timestamps: VecDeque<Instant>,
    cooldown_until: Option<Instant>,
}

static RATE_LIMITER: Lazy<Mutex<HashMap<String, SourceRateState>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// Parses Legado `concurrentRate`: either `"1500"` (min interval ms) or `"2/3000"` (2 req / 3000ms).
fn parse_concurrent_rate(raw: &str, intent: ExecutionIntent) -> (usize, Duration) {
    let t = raw.trim();
    if let Some((cnt_s, win_s)) = t.split_once('/') {
        if let (Ok(c), Ok(w)) = (cnt_s.trim().parse::<usize>(), win_s.trim().parse::<u64>()) {
            return (c.clamp(1, 64), Duration::from_millis(w.clamp(150, 60000)));
        }
    }
    if let Ok(ms) = t.parse::<u64>() {
        if ms > 0 {
            return (1, Duration::from_millis(ms.clamp(150, 60000)));
        }
    }
    match intent {
        ExecutionIntent::InteractiveUser => (1, Duration::from_millis(350)),
        ExecutionIntent::BackgroundPrefetch | ExecutionIntent::SilentSync => (1, Duration::from_millis(800)),
    }
}

pub async fn wait_source_rate_limit(
    source_origin: &str,
    concurrent_rate: &str,
    intent: ExecutionIntent,
) -> std::result::Result<(), SourceError> {
    let (max_req, window) = parse_concurrent_rate(concurrent_rate, intent);
    loop {
        let sleep_dur = {
            let mut map = RATE_LIMITER.lock();
            let st = map.entry(source_origin.to_string()).or_insert_with(|| SourceRateState {
                timestamps: VecDeque::new(),
                cooldown_until: None,
            });
            let now = Instant::now();
            if let Some(cd) = st.cooldown_until {
                if cd > now {
                    let rem = cd.duration_since(now);
                    if intent != ExecutionIntent::InteractiveUser && rem > Duration::from_secs(6) {
                        return Err(SourceError::RateLimited(rem.as_secs().max(1)));
                    }
                    Some(rem.min(Duration::from_secs(5)))
                } else {
                    st.cooldown_until = None;
                    None
                }
            } else {
                while let Some(front) = st.timestamps.front() {
                    if now.duration_since(*front) >= window {
                        st.timestamps.pop_front();
                    } else {
                        break;
                    }
                }
                if st.timestamps.len() >= max_req {
                    let wait = window.saturating_sub(now.duration_since(*st.timestamps.front().unwrap()));
                    Some(wait.max(Duration::from_millis(30)))
                } else {
                    st.timestamps.push_back(now);
                    None
                }
            }
        };
        if let Some(d) = sleep_dur {
            tokio::time::sleep(d).await;
        } else {
            return Ok(());
        }
    }
}

pub fn record_rate_limit_cooldown(source_origin: &str, secs: u64) {
    let mut map = RATE_LIMITER.lock();
    let st = map.entry(source_origin.to_string()).or_insert_with(|| SourceRateState {
        timestamps: VecDeque::new(),
        cooldown_until: None,
    });
    st.cooldown_until = Some(Instant::now() + Duration::from_secs(secs.clamp(2, 60)));
}

fn looks_like_waf_challenge(status: u16, headers: &HeaderMap, body: &str) -> bool {
    if headers.contains_key("cf-mitigated") {
        return true;
    }
    let head = body.chars().take(2400).collect::<String>().to_ascii_lowercase();
    if status == 403 || status == 503 {
        if head.contains("just a moment")
            || head.contains("cf-challenge")
            || head.contains("challenge-platform")
            || head.contains("turnstile")
            || head.contains("attention required")
            || head.contains("captcha")
            || head.contains("人机验证")
            || head.contains("安全验证")
        {
            return true;
        }
    }
    // Some sites return 200 with tiny JS challenge page
    if body.len() < 4000 && (head.contains("__cf_chl_") || head.contains("checking your browser")) {
        return true;
    }
    false
}

pub async fn fetch_legado_url(
    state: &SipState,
    source_origin: &str,
    concurrent_rate: &str,
    source_headers_json: Option<&str>,
    raw_url: &str,
    opt: &UrlOption,
    intent: ExecutionIntent,
) -> std::result::Result<(String, String, i64), SourceError> {
    wait_source_rate_limit(source_origin, concurrent_rate, intent).await?;

    let started = Instant::now();
    let mut current_url = raw_url.trim().to_string();
    let mut method = if opt.method.is_empty() {
        "GET".to_string()
    } else {
        opt.method.to_ascii_uppercase()
    };

    let mut base_headers = HeaderMap::new();
    base_headers.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_UA));
    if let Some(hj) = source_headers_json {
        for (k, v) in parse_headers_json(hj) {
            if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(&v)) {
                base_headers.insert(hn, hv);
            }
        }
    }
    for (k, v) in &opt.headers {
        if let (Ok(hn), Ok(hv)) = (HeaderName::from_bytes(k.as_bytes()), HeaderValue::from_str(v)) {
            base_headers.insert(hn, hv);
        }
    }

    for hop in 0..=5 {
        let parsed = validate_safe_url(&current_url).map_err(|e| SourceError::BlockedUrl(e.to_string()))?;
        let host = parsed.host_str().unwrap_or("").to_string();

        let client = transport::client_for(&parsed)
            .await
            .map_err(|e| SourceError::BlockedUrl(e.to_string()))?;
        let mut req_headers = transport::source_headers(&base_headers, source_origin, &parsed);
        let same_origin = transport::same_origin(source_origin, &parsed);
        if same_origin && !req_headers.contains_key(COOKIE) {
            let stored = db::get_cookie_header(&state.book_db.lock(), source_origin, &parsed);
            if !stored.is_empty() {
                if let Ok(hv) = HeaderValue::from_str(&stored) {
                    req_headers.insert(COOKIE, hv);
                }
            }
        }

        let mut req = if method == "POST" && hop == 0 {
            client.post(parsed.clone())
        } else {
            client.get(parsed.clone())
        };
        req = req.headers(req_headers);

        if method == "POST" && hop == 0 {
            if let Some(body) = opt.body.as_deref() {
                let ct = opt
                    .headers
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case("content-type"))
                    .map(|(_, v)| v.as_str())
                    .unwrap_or("application/x-www-form-urlencoded");
                let is_json = body.trim_start().starts_with('{') || ct.contains("json");
                let bytes = if is_json {
                    body.as_bytes().to_vec()
                } else {
                    let is_gbk = opt
                        .charset
                        .as_deref()
                        .map(|c| c.to_ascii_lowercase().contains("gb"))
                        .unwrap_or(false);
                    if is_gbk {
                        let (cow, _, _) = encoding_rs::GB18030.encode(body);
                        cow.into_owned()
                    } else {
                        body.as_bytes().to_vec()
                    }
                };
                if let Ok(hv) = HeaderValue::from_str(if is_json { "application/json; charset=utf-8" } else { ct })
                {
                    req = req.header(CONTENT_TYPE, hv);
                }
                req = req.body(bytes);
            }
        }

        let resp = req
            .send()
            .await
            .map_err(|e| SourceError::Network(format!("请求失败：{}", e.without_url())))?;

        // 跨站响应不能改写书源的登录状态。
        let set_cookies: Vec<String> = resp
            .headers()
            .get_all(SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok().map(String::from))
            .collect();
        if same_origin && !set_cookies.is_empty() {
            let db_g = state.book_db.lock();
            for sc in set_cookies {
                let pair = sc.split(';').next().unwrap_or("").trim();
                if let Some((name, val)) = pair.split_once('=') {
                    let _ = db::save_cookie_pair(&db_g, source_origin, &host, "/", name.trim(), val.trim(), 0);
                }
            }
        }

        let status = resp.status();
        if status.is_redirection() {
            if let Some(loc) = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
            {
                current_url = resolve_url(parsed.as_str(), loc);
                if matches!(status.as_u16(), 301 | 302 | 303) {
                    method = "GET".to_string();
                }
                continue;
            }
        }

        if status.as_u16() == 429 {
            record_rate_limit_cooldown(source_origin, 6);
            return Err(SourceError::RateLimited(6));
        }

        let ct = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(String::from);
        let resp_headers = resp.headers().clone();
        let bytes = transport::read_limited(resp, MAX_RESPONSE_BYTES)
            .await
            .map_err(|e| SourceError::Network(format!("读取响应失败：{e}")))?;
        let body = decode_response_bytes(&bytes, opt.charset.as_deref(), ct.as_deref());
        if looks_like_waf_challenge(status.as_u16(), &resp_headers, &body) {
            return Err(SourceError::NeedsVerification("检测到人机验证或登录拦截".to_string()));
        }
        if !status.is_success() {
            if status.as_u16() == 503 {
                record_rate_limit_cooldown(source_origin, 4);
            }
            return Err(SourceError::Network(format!("HTTP {}", status.as_u16())));
        }
        let elapsed = started.elapsed().as_millis() as i64;
        return Ok((body, current_url, elapsed));
    }
    Err(SourceError::Network("重定向次数过多".to_string()))
}

const KNOWN_SOURCE_MANIFEST_PATHS: &[&str] = &[
    "shuyuan",
    "bundle/rules/main.json",
    "rules/main.json",
    "rules.json",
    "bookSource.json",
    "sources.json",
];

/// 将 GitHub 仓库和文件地址转换成原始文件地址。书源规则只从指定站点获取。
pub fn expand_subscription_candidates(raw_url: &str) -> Vec<String> {
    let trimmed = raw_url.trim().trim_end_matches('/');
    let mut out = Vec::new();
    let mut push_unique = |u: String| {
        if !u.is_empty() && !out.contains(&u) {
            out.push(u);
        }
    };

    if let Ok(parsed) = reqwest::Url::parse(trimmed) {
        if parsed
            .host_str()
            .map(|h| h.eq_ignore_ascii_case("github.com"))
            .unwrap_or(false)
        {
            let segs: Vec<&str> = parsed
                .path_segments()
                .map(|it| it.filter(|s| !s.is_empty()).collect())
                .unwrap_or_default();
            if segs.len() >= 4 && segs[2] == "blob" {
                let owner = segs[0];
                let repo = segs[1];
                let branch = segs[3];
                let rest = segs[4..].join("/");
                if !rest.is_empty() {
                    let raw = format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{rest}");
                    push_unique(raw);
                    return out;
                }
            } else if segs.len() == 2 || (segs.len() >= 4 && segs[2] == "tree") {
                let owner = segs[0];
                let repo = segs[1].strip_suffix(".git").unwrap_or(segs[1]);
                let branches: Vec<&str> = if segs.len() >= 4 && segs[2] == "tree" {
                    vec![segs[3]]
                } else {
                    vec!["main", "master"]
                };
                for path in KNOWN_SOURCE_MANIFEST_PATHS {
                    for branch in &branches {
                        let raw = format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{path}");
                        push_unique(raw);
                    }
                }
                return out;
            }
        }
    }

    push_unique(trimmed.to_string());
    out
}

pub async fn fetch_subscription_text(raw_url: &str) -> Result<String> {
    let trimmed = raw_url.trim();
    validate_safe_url(trimmed)?;
    let is_github_repo_root = reqwest::Url::parse(trimmed)
        .ok()
        .map(|u| {
            u.host_str()
                .map(|h| h.eq_ignore_ascii_case("github.com"))
                .unwrap_or(false)
                && !trimmed.contains("/blob/")
        })
        .unwrap_or(false);
    let candidates = expand_subscription_candidates(trimmed);
    let mut last_err = String::new();
    for url in candidates {
        let parsed = validate_safe_url(&url)?;
        let client = transport::client_for(&parsed).await?;
        let fut = client.get(parsed).header(USER_AGENT, DEFAULT_UA).send();
        match tokio::time::timeout(Duration::from_secs(8), fut).await {
            Ok(Ok(resp)) if resp.status().is_success() => {
                let bytes = match transport::read_limited(resp, 16 * 1024 * 1024).await {
                    Ok(b) => b,
                    Err(e) => {
                        last_err = e.to_string();
                        continue;
                    }
                };
                let text = decode_response_bytes(&bytes, Some("utf-8"), None);
                let ok_payload = if is_github_repo_root {
                    crate::book_source::schema::sniff_is_legado_source_json(&text)
                } else {
                    let t = text.trim().trim_start_matches('\u{feff}');
                    t.starts_with('[') || t.starts_with('{')
                };
                if ok_payload {
                    return Ok(text);
                }
                last_err = "返回内容不是有效的书源 JSON".to_string();
            }
            Ok(Ok(resp)) => last_err = format!("HTTP {}", resp.status().as_u16()),
            Ok(Err(e)) => last_err = e.without_url().to_string(),
            Err(_) => last_err = "连接超时".to_string(),
        }
    }
    Err(anyhow!("拉取书源订阅失败：{last_err}"))
}
