/**
 * [INPUT]: depends on state::SipState, social::{get_secret, domain_from_url, plain_social_text_to_html, proxy_if_needed, SocialPostMeta, SocialSearchPerson, SocialVideoMeta}, rss_api::sha256_short, rss_db::RssArticle, social_discover::SocialContentItem, wechat_mp::{WechatSearchAccount, WechatSearchArticle}, chrono, once_cell, parking_lot, reqwest, serde_json
 * [OUTPUT]: exports EveryInfra API client (KEY_EVERYINFRA_KEY, is_configured, validate_key_format, test_connection, call_social, call_search), subscription timeline fetchers (Telegram, Threads, Medium, Google News, X, Weibo, Zhihu, Reddit, Xiaohongshu, WeChat OA), account/publication searchers, web/news/scholar/forum/semantic + social content searchers, fetch_wechat_article_extracted (cloud WeChat article fulltext fallback), and single-URL clip fallback
 * [POS]: Unified EveryInfra data & search adapter inside ext/sip-native with dedicated 45s HTTP client, fresh-socket retry, direct fallback, 10-min memory TTL cache and clear Chinese error reporting
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_api::sha256_short;
use crate::rss_db::RssArticle;
use crate::social::{
    domain_from_url, get_secret, plain_social_text_to_html, proxy_if_needed, SocialPostMeta,
    SocialSearchPerson, SocialVideoMeta,
};
use crate::social_discover::SocialContentItem;
use crate::state::SipState;
use crate::wechat_mp::{WechatSearchAccount, WechatSearchArticle};
use anyhow::{anyhow, Result};
use chrono::{DateTime, NaiveDate, NaiveDateTime, Utc};
use once_cell::sync::Lazy;
use parking_lot::{Mutex, RwLock};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

pub const KEY_EVERYINFRA_KEY: &str = "social_everyinfra_key";
const DEFAULT_BASE_URL: &str = "https://api.everyinfra.com";
const CACHE_TTL_SECS: u64 = 600;
const CACHE_MAX_ENTRIES: usize = 128;
const REQUEST_TIMEOUT_SECS: u64 = 45;
const ACCOUNT_TIMEOUT_SECS: u64 = 15;
const CONNECT_TIMEOUT_SECS: u64 = 12;
const CLIENT_CACHE_TTL_SECS: u64 = 5;
const EVERYINFRA_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Sip/0.1 Chrome/131.0.0.0 Safari/537.36";

static EVERYINFRA_CACHE: Lazy<Mutex<HashMap<String, (Instant, Value)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

static EVERYINFRA_CLIENT: Lazy<RwLock<Option<(String, Instant, reqwest::Client)>>> =
    Lazy::new(|| RwLock::new(None));

static EVERYINFRA_DIRECT_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    everyinfra_client_builder()
        .no_proxy()
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
});

fn everyinfra_client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .user_agent(EVERYINFRA_UA)
        .connect_timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS))
        .read_timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS))
        .pool_idle_timeout(Duration::from_secs(15))
        .tcp_keepalive(Duration::from_secs(30))
        .gzip(true)
        .brotli(true)
}

fn everyinfra_client() -> (reqwest::Client, String) {
    {
        let st = EVERYINFRA_CLIENT.read();
        if let Some((ref proxy_key, at, ref client)) = *st {
            if at.elapsed() < Duration::from_secs(CLIENT_CACHE_TTL_SECS) {
                return (client.clone(), proxy_key.clone());
            }
        }
    }
    let proxy_url = subcast_core::net::effective_proxy();
    let built = crate::http_client::apply_proxy(everyinfra_client_builder(), &proxy_url)
        .build()
        .unwrap_or_else(|_| EVERYINFRA_DIRECT_CLIENT.clone());
    *EVERYINFRA_CLIENT.write() = Some((proxy_url.clone(), Instant::now(), built.clone()));
    (built, proxy_url)
}

fn build_fresh_everyinfra_client() -> (reqwest::Client, String) {
    crate::http_client::invalidate();
    *EVERYINFRA_CLIENT.write() = None;
    let proxy_url = subcast_core::net::effective_proxy();
    let built = crate::http_client::apply_proxy(everyinfra_client_builder(), &proxy_url)
        .build()
        .unwrap_or_else(|_| EVERYINFRA_DIRECT_CLIENT.clone());
    *EVERYINFRA_CLIENT.write() = Some((proxy_url.clone(), Instant::now(), built.clone()));
    (built, proxy_url)
}

fn is_loopback_url(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| matches!(h, "localhost" | "127.0.0.1" | "::1" | "[::1]")))
        .unwrap_or(false)
}

fn innermost_error_text(e: &reqwest::Error) -> String {
    let mut cause: &dyn std::error::Error = e;
    while let Some(next) = cause.source() {
        cause = next;
    }
    cause.to_string()
}

fn is_connection_refused(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    m.contains("refused")
        || m.contains("os error 61")
        || m.contains("os error 111")
        || m.contains("os error 10061")
        || m.contains("连接被拒绝")
}

fn is_connection_reset_or_eof(msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    m.contains("connection reset")
        || m.contains("broken pipe")
        || m.contains("unexpected eof")
        || m.contains("incomplete message")
        || m.contains("closed before message completed")
        || m.contains("connection closed")
        || m.contains("http2")
}

fn format_transport_error(action_label: &str, e: &reqwest::Error, timeout_secs: u64) -> anyhow::Error {
    let why = innermost_error_text(e);
    let why_low = why.to_ascii_lowercase();
    if e.is_timeout() || why_low.contains("timed out") {
        anyhow!("EveryInfra {action_label}超时（等待超过 {timeout_secs} 秒），上游平台响应较慢或网络拥堵，请稍后重试")
    } else if is_connection_refused(&why) {
        anyhow!("EveryInfra {action_label}失败：本地代理连接被拒绝，请确认代理软件正常运行或在「设置 › 通用」检查代理配置")
    } else if is_connection_reset_or_eof(&why) {
        anyhow!("EveryInfra {action_label}连接中断（{why}），请检查网络或代理稳定性后重试")
    } else if why != e.to_string() {
        anyhow!("EveryInfra {action_label}失败：{why}（请检查网络或代理设置后重试）")
    } else {
        anyhow!("EveryInfra {action_label}失败：网络请求异常，请检查网络或代理设置后重试")
    }
}

async fn send_once(
    client: &reqwest::Client,
    method: &reqwest::Method,
    url: &str,
    key: &str,
    body: Option<&Value>,
    req_timeout: u64,
) -> std::result::Result<reqwest::Response, reqwest::Error> {
    let mut builder = client
        .request(method.clone(), url)
        .bearer_auth(key)
        .timeout(Duration::from_secs(req_timeout));
    if let Some(b) = body {
        builder = builder.json(b);
    }
    builder.send().await
}

async fn send_everyinfra_request(
    method: reqwest::Method,
    url: &str,
    key: &str,
    body: Option<&Value>,
    timeout_secs: u64,
    action_label: &str,
) -> Result<reqwest::Response> {
    let (client, proxy_url) = everyinfra_client();
    match send_once(&client, &method, url, key, body, timeout_secs).await {
        Ok(resp) => Ok(resp),
        Err(first_err) => {
            let mut last_err = first_err;
            let mut effective_proxy = proxy_url;
            if !last_err.is_timeout() && (last_err.is_connect() || last_err.is_request()) {
                tokio::time::sleep(Duration::from_millis(200)).await;
                let (fresh_client, fresh_proxy) = build_fresh_everyinfra_client();
                effective_proxy = fresh_proxy;
                match send_once(&fresh_client, &method, url, key, body, timeout_secs).await {
                    Ok(resp) => return Ok(resp),
                    Err(e2) => last_err = e2,
                }
            }
            if subcast_core::net::proxy().trim().is_empty()
                && !effective_proxy.trim().is_empty()
                && !is_loopback_url(url)
            {
                let direct_timeout = if last_err.is_timeout() {
                    timeout_secs.min(25)
                } else {
                    timeout_secs
                };
                if let Ok(resp) = send_once(
                    &EVERYINFRA_DIRECT_CLIENT,
                    &method,
                    url,
                    key,
                    body,
                    direct_timeout,
                )
                .await
                {
                    return Ok(resp);
                }
            }
            Err(format_transport_error(action_label, &last_err, timeout_secs))
        }
    }
}

pub fn get_api_key(state: &SipState) -> Option<String> {
    get_secret(state, KEY_EVERYINFRA_KEY)
}

pub fn is_configured(state: &SipState) -> bool {
    get_api_key(state).is_some()
}

pub fn validate_key_format(raw: &str) -> Result<()> {
    let clean = raw.trim();
    if clean.is_empty() {
        return Ok(());
    }
    let lower = clean.to_ascii_lowercase();
    if clean.len() < 8
        || clean.starts_with('/')
        || clean.starts_with('~')
        || clean.chars().any(char::is_whitespace)
        || [".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf", ".json", ".txt"]
            .iter()
            .any(|ext| lower.ends_with(ext))
    {
        return Err(anyhow!(
            "请输入有效的 EveryInfra API Key（不要粘贴本地文件路径或包含空格的文本）"
        ));
    }
    Ok(())
}

fn api_base_url() -> String {
    if let Ok(custom) = std::env::var("EVERYINFRA_BASE_URL") {
        let trimmed = custom.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    DEFAULT_BASE_URL.to_string()
}

fn parse_error(status: u16, body: &str) -> anyhow::Error {
    let parsed: Option<Value> = serde_json::from_str(body).ok();
    let code = parsed
        .as_ref()
        .and_then(|v| v.pointer("/error/code"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let msg = parsed
        .as_ref()
        .and_then(|v| v.pointer("/error/message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("请求失败");
    let msg_low = msg.to_ascii_lowercase();

    if status == 401 || status == 403 {
        return anyhow!(
            "EveryInfra API Key 无效或无权限，请在「设置 › 社交平台 › EveryInfra」检查密钥"
        );
    }
    if status == 402
        || code.contains("insufficient")
        || code.contains("balance")
        || msg_low.contains("insufficient")
        || msg_low.contains("balance")
    {
        return anyhow!("EveryInfra 余额不足，请前往 everyinfra.com/app 充值后重试");
    }
    if status == 429 {
        return anyhow!("EveryInfra 请求触发限流，请稍后再试");
    }
    anyhow!("EveryInfra 调用失败（HTTP {status}）：{msg}")
}

fn cache_get(key: &str) -> Option<Value> {
    let cache = EVERYINFRA_CACHE.lock();
    let (ts, val) = cache.get(key)?;
    if ts.elapsed() < Duration::from_secs(CACHE_TTL_SECS) {
        Some(val.clone())
    } else {
        None
    }
}

fn cache_set(key: String, val: Value) {
    let mut cache = EVERYINFRA_CACHE.lock();
    if cache.len() >= CACHE_MAX_ENTRIES {
        cache.retain(|_, (ts, _)| ts.elapsed() < Duration::from_secs(CACHE_TTL_SECS));
        if cache.len() >= CACHE_MAX_ENTRIES {
            let remove_keys: Vec<String> = cache.keys().take(CACHE_MAX_ENTRIES / 2).cloned().collect();
            for k in remove_keys {
                cache.remove(&k);
            }
        }
    }
    cache.insert(key, (Instant::now(), val));
}

#[cfg(test)]
pub(crate) fn clear_cache_for_test() {
    EVERYINFRA_CACHE.lock().clear();
}

pub async fn test_connection(state: &SipState) -> Result<Value> {
    let base = api_base_url();
    test_connection_with_base(state, &base).await
}

async fn test_connection_with_base(state: &SipState, base: &str) -> Result<Value> {
    let Some(key) = get_api_key(state) else {
        return Err(anyhow!(
            "尚未配置 EveryInfra API Key，请在「设置 › 社交平台 › EveryInfra」粘贴密钥"
        ));
    };
    let started = Instant::now();
    let url = format!("{}/api/v1/account", base.trim_end_matches('/'));
    let resp = send_everyinfra_request(
        reqwest::Method::GET,
        &url,
        &key,
        None,
        ACCOUNT_TIMEOUT_SECS,
        "网络连接",
    )
    .await?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(parse_error(status, &text));
    }
    let val: Value =
        serde_json::from_str(&text).map_err(|_| anyhow!("EveryInfra 账户接口返回非 JSON 响应"))?;
    let total_usd = val
        .pointer("/balance/total_usd")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let rpm = val
        .pointer("/rate_limit/requests_per_minute")
        .and_then(Value::as_u64)
        .unwrap_or(60);
    let prefix = val
        .pointer("/key/prefix")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let spent_24h = val
        .pointer("/usage_24h/spent_usd")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let message = if total_usd > 0.0 {
        format!("EveryInfra 已连通 · 余额 ${total_usd:.2} · 限速 {rpm} 次/分")
    } else {
        format!(
            "API Key 有效（当前余额 $0.00，前往 everyinfra.com/app 充值后即可调用数据与检索接口 · 限速 {rpm} 次/分）"
        )
    };
    Ok(json!({
        "ok": true,
        "ms": started.elapsed().as_millis() as i64,
        "balanceUsd": total_usd,
        "rateLimitRpm": rpm,
        "keyPrefix": prefix,
        "spent24hUsd": spent_24h,
        "message": message,
    }))
}

pub async fn call_social(
    state: &SipState,
    platform: &str,
    action: &str,
    params: Value,
) -> Result<Value> {
    let base = api_base_url();
    call_social_with_base(state, &base, platform, action, params).await
}

async fn call_social_with_base(
    state: &SipState,
    base: &str,
    platform: &str,
    action: &str,
    params: Value,
) -> Result<Value> {
    let Some(key) = get_api_key(state) else {
        return Err(anyhow!(
            "尚未配置 EveryInfra API Key，请在「设置 › 社交平台 › EveryInfra」配置后再试"
        ));
    };
    let params_json = serde_json::to_string(&params).unwrap_or_else(|_| "{}".to_string());
    let cache_key = format!("social:{base}:{platform}:{action}:{params_json}");
    if let Some(hit) = cache_get(&cache_key) {
        return Ok(hit);
    }
    let url = format!("{}/api/v1/social", base.trim_end_matches('/'));
    let body = json!({
        "platform": platform,
        "action": action,
        "params": params,
    });
    let resp = send_everyinfra_request(
        reqwest::Method::POST,
        &url,
        &key,
        Some(&body),
        REQUEST_TIMEOUT_SECS,
        "请求",
    )
    .await?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(parse_error(status, &text));
    }
    let val: Value =
        serde_json::from_str(&text).map_err(|_| anyhow!("EveryInfra 数据接口返回非 JSON 响应"))?;
    cache_set(cache_key, val.clone());
    Ok(val)
}

pub async fn call_search(state: &SipState, tool: &str, params: Value) -> Result<Value> {
    let base = api_base_url();
    call_search_with_base(state, &base, tool, params).await
}

async fn call_search_with_base(
    state: &SipState,
    base: &str,
    tool: &str,
    mut params: Value,
) -> Result<Value> {
    let Some(key) = get_api_key(state) else {
        return Err(anyhow!(
            "尚未配置 EveryInfra API Key，请在「设置 › 社交平台 › EveryInfra」配置后再试"
        ));
    };
    let params_json = serde_json::to_string(&params).unwrap_or_else(|_| "{}".to_string());
    let cache_key = format!("search:{base}:{tool}:{params_json}");
    if let Some(hit) = cache_get(&cache_key) {
        return Ok(hit);
    }
    if let Some(obj) = params.as_object_mut() {
        obj.insert("tool".to_string(), Value::String(tool.to_string()));
    } else {
        params = json!({ "tool": tool });
    }
    let url = format!("{}/api/v1/search", base.trim_end_matches('/'));
    let resp = send_everyinfra_request(
        reqwest::Method::POST,
        &url,
        &key,
        Some(&params),
        REQUEST_TIMEOUT_SECS,
        "检索请求",
    )
    .await?;
    let status = resp.status().as_u16();
    let text = resp.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(parse_error(status, &text));
    }
    let val: Value =
        serde_json::from_str(&text).map_err(|_| anyhow!("EveryInfra 检索接口返回非 JSON 响应"))?;
    cache_set(cache_key, val.clone());
    Ok(val)
}

// ── Shared Extraction Helpers ────────────────────────────────────────────────

fn extract_rows(val: &Value) -> Vec<&Value> {
    for ptr in ["/results", "/data"] {
        if let Some(node) = val.pointer(ptr) {
            if let Some(arr) = node.as_array() {
                return arr.iter().collect();
            }
            if node.is_object() {
                return vec![node];
            }
        }
    }
    Vec::new()
}

fn str_field<'a>(row: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = row.get(*k).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn i64_field(row: &Value, keys: &[&str]) -> i64 {
    for k in keys {
        if let Some(n) = row.get(*k) {
            if let Some(v) = n.as_i64() {
                return v;
            }
            if let Some(v) = n.as_u64() {
                return v as i64;
            }
            if let Some(s) = n.as_str() {
                if let Ok(v) = s.trim().parse::<i64>() {
                    return v;
                }
            }
        }
    }
    0
}

fn parse_timestamp_ms(val: Option<&Value>) -> i64 {
    let now = Utc::now().timestamp_millis();
    let Some(v) = val else {
        return now;
    };
    if let Some(n) = v.as_i64() {
        if n <= 0 {
            return now;
        }
        return if n > 10_000_000_000 { n } else { n * 1000 };
    }
    if let Some(f) = v.as_f64() {
        if f <= 0.0 {
            return now;
        }
        let n = f as i64;
        return if n > 10_000_000_000 { n } else { n * 1000 };
    }
    let Some(raw) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) else {
        return now;
    };
    if let Ok(n) = raw.parse::<i64>() {
        if n > 0 {
            return if n > 10_000_000_000 { n } else { n * 1000 };
        }
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(raw) {
        return dt.timestamp_millis();
    }
    if let Ok(dt) = DateTime::parse_from_rfc2822(raw) {
        return dt.timestamp_millis();
    }
    for fmt in [
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S",
        "%Y/%m/%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(raw, fmt) {
            return ndt.and_utc().timestamp_millis();
        }
    }
    if let Ok(nd) = NaiveDate::parse_from_str(&raw.chars().take(10).collect::<String>(), "%Y-%m-%d")
    {
        if let Some(ndt) = nd.and_hms_opt(0, 0, 0) {
            return ndt.and_utc().timestamp_millis();
        }
    }
    now
}

fn format_ts_date(ts_ms: i64) -> Option<String> {
    if ts_ms <= 0 {
        return None;
    }
    DateTime::from_timestamp_millis(ts_ms).map(|dt| dt.format("%Y-%m-%d %H:%M").to_string())
}

fn format_date_only(val: Option<&Value>) -> Option<String> {
    let raw = val.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
    let ts = parse_timestamp_ms(val);
    if raw.len() >= 10 && raw.chars().nth(4) == Some('-') {
        return Some(raw.chars().take(10).collect());
    }
    DateTime::from_timestamp_millis(ts).map(|dt| dt.format("%Y-%m-%d").to_string())
}

fn extract_images(state: &SipState, row: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let mut push = |raw: &str| {
        let s = raw.trim();
        if s.starts_with("http://") || s.starts_with("https://") {
            let proxied = proxy_if_needed(state, s);
            if !out.contains(&proxied) {
                out.push(proxied);
            }
        }
    };
    for key in ["image_urls", "images"] {
        if let Some(arr) = row.get(key).and_then(Value::as_array) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    push(s);
                } else if let Some(s) = item.get("url").and_then(Value::as_str) {
                    push(s);
                }
            }
        }
    }
    if let Some(media) = row.get("media").and_then(Value::as_array) {
        for item in media {
            let typ = item
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            if typ != "video" {
                if let Some(s) = str_field(item, &["url", "thumbnail_url", "media_url", "preview_url"]) {
                    push(s);
                }
            }
        }
    }
    for key in ["cover_image_url", "cover_image", "cover_url", "image_url", "thumbnail_url"] {
        if let Some(s) = row.get(key).and_then(Value::as_str) {
            push(s);
        }
    }
    out
}

fn extract_video(state: &SipState, row: &Value) -> Option<SocialVideoMeta> {
    let direct_url = str_field(row, &["video_url"])
        .or_else(|| {
            row.get("video_urls")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(Value::as_str)
        })
        .or_else(|| {
            row.get("media")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter().find_map(|m| {
                        let t = m.get("type").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
                        if t == "video" {
                            str_field(m, &["url", "video_url", "media_url"])
                        } else {
                            None
                        }
                    })
                })
        });
    let url = direct_url?.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return None;
    }
    let poster = str_field(row, &["cover_image_url", "cover_image", "cover_url", "thumbnail_url"])
        .map(|u| proxy_if_needed(state, u));
    let dur_sec = row
        .get("duration_sec")
        .or_else(|| row.get("duration_seconds"))
        .and_then(Value::as_f64);
    Some(SocialVideoMeta {
        url: proxy_if_needed(state, url),
        poster,
        duration_ms: dur_sec.map(|s| (s * 1000.0) as i64),
        is_gif: false,
    })
}

fn format_compact_count(n: i64) -> String {
    if n >= 10_000 {
        format!("{:.1}万", n as f64 / 10_000.0)
    } else if n >= 1_000 {
        format!("{:.1}K", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

fn make_summary(title: &str, text: &str) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        title.to_string()
    } else {
        clean.chars().take(240).collect()
    }
}

fn make_title(explicit: Option<&str>, text: &str, fallback: &str) -> String {
    if let Some(t) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
        return t.chars().take(120).collect();
    }
    let first_line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or(fallback);
    first_line.chars().take(90).collect()
}

fn build_social_article(
    state: &SipState,
    platform: &str,
    feed_id: &str,
    source_name: &str,
    fallback_handle: &str,
    row: &Value,
) -> Option<RssArticle> {
    let url = str_field(row, &["url", "article_url", "link"])
        .map(str::to_string)
        .unwrap_or_default();
    let explicit_id = str_field(row, &["id", "post_id", "tweet_id"]).unwrap_or("");
    let item_key = if !explicit_id.is_empty() {
        format!("{platform}:{explicit_id}")
    } else if !url.is_empty() {
        format!("{platform}:{url}")
    } else {
        return None;
    };

    let text = str_field(row, &["content_text", "text", "summary", "excerpt", "subtitle", "digest", "description"])
        .unwrap_or("");
    let explicit_title = str_field(row, &["title", "name"]);
    let title = make_title(explicit_title, text, source_name);
    if title.is_empty() && text.is_empty() {
        return None;
    }

    let author = str_field(
        row,
        &[
            "author_name",
            "author",
            "channel_title",
            "account_name",
            "community",
            "source",
            "author_username",
        ],
    )
    .unwrap_or(source_name);
    let handle = str_field(
        row,
        &[
            "author_username",
            "channel_username",
            "account_ghid",
            "author_id",
            "source_domain",
        ],
    )
    .map(|h| {
        if platform == "x" || platform == "threads" || platform == "telegram" || platform == "medium" {
            if h.starts_with('@') {
                h.to_string()
            } else {
                format!("@{h}")
            }
        } else {
            h.to_string()
        }
    })
    .unwrap_or_else(|| fallback_handle.to_string());

    let avatar = str_field(row, &["author_avatar_url", "avatar_url"])
        .map(|u| proxy_if_needed(state, u));
    let images = extract_images(state, row);
    let video = extract_video(state, row);
    let image = images
        .first()
        .cloned()
        .or_else(|| video.as_ref().and_then(|v| v.poster.clone()));

    let likes = i64_field(row, &["like_count", "vote_count", "upvote_count"]);
    let reposts = i64_field(row, &["retweet_count", "repost_count", "share_count", "view_count"]);
    let replies = i64_field(row, &["reply_count", "comment_count"]);
    let is_repost = row.get("is_repost").and_then(Value::as_bool).unwrap_or(false);

    let published_ts = parse_timestamp_ms(
        row.get("posted_at")
            .or_else(|| row.get("published_at"))
            .or_else(|| row.get("created_at"))
            .or_else(|| row.get("updated_at")),
    );
    let published = format_ts_date(published_ts);

    let content_html = if let Some(raw_html) = str_field(row, &["content_html"]) {
        raw_html.to_string()
    } else if !text.is_empty() {
        plain_social_text_to_html(text)
    } else {
        plain_social_text_to_html(&title)
    };

    let meta = SocialPostMeta {
        platform: platform.to_string(),
        author: author.to_string(),
        handle,
        avatar,
        images,
        video: video.clone(),
        quoted: None,
        link_card: None,
        links: Vec::new(),
        repost_by: None,
        likes,
        reposts,
        replies,
        is_repost,
        truncated: row.get("is_truncated").and_then(Value::as_bool).unwrap_or(false),
        longtext_checked: true,
        hn: None,
    };

    let origin = if matches!(platform, "wechat" | "web") {
        "personal"
    } else {
        "social"
    };
    Some(RssArticle {
        id: format!("ei:{platform}:{}", sha256_short(&item_key)),
        source_id: feed_id.to_string(),
        source_name: source_name.to_string(),
        origin: origin.to_string(),
        title: title.clone(),
        title_zh: None,
        summary: make_summary(&title, text),
        link: url,
        image,
        audio_url: str_field(row, &["podcast_url"]).map(str::to_string),
        video_url: video.map(|v| v.url),
        published,
        published_ts,
        content_html: Some(content_html),
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: Vec::new(),
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: 0,
        highlight_count: 0,
        social_meta_json: serde_json::to_string(&meta).ok(),
    })
}

fn build_timeline(
    state: &SipState,
    platform: &str,
    feed_id: &str,
    default_name: &str,
    default_handle: &str,
    site_url: Option<String>,
    val: &Value,
) -> (String, Option<String>, Option<String>, Vec<RssArticle>) {
    let rows = extract_rows(val);
    let mut name = default_name.to_string();
    let mut avatar: Option<String> = None;
    let mut articles = Vec::new();
    for row in rows {
        if name == default_name {
            if let Some(n) = str_field(row, &["channel_title", "author_name", "account_name", "publication_name"]) {
                name = n.to_string();
            }
        }
        if avatar.is_none() {
            avatar = str_field(row, &["author_avatar_url", "avatar_url"])
                .map(|u| proxy_if_needed(state, u));
        }
        if let Some(art) = build_social_article(state, platform, feed_id, &name, default_handle, row) {
            articles.push(art);
        }
    }
    articles.sort_by(|a, b| b.published_ts.cmp(&a.published_ts));
    (name, avatar, site_url, articles)
}

// ── Subscription Timeline Fetchers ───────────────────────────────────────────

pub async fn fetch_telegram_channel(
    state: &SipState,
    feed_id: &str,
    username: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = username.trim().trim_start_matches('@');
    let val = call_social(state, "telegram", "channel_posts", json!({ "username": clean })).await?;
    let (mut name, mut avatar, site, arts) = build_timeline(
        state,
        "telegram",
        feed_id,
        &format!("@{clean}"),
        &format!("@{clean}"),
        Some(format!("https://t.me/{clean}")),
        &val,
    );
    if avatar.is_none() || name == format!("@{clean}") {
        if let Ok(prof) = call_social(state, "telegram", "profile", json!({ "username": clean })).await {
            if let Some(row) = extract_rows(&prof).first() {
                if let Some(n) = str_field(row, &["name", "title"]) {
                    name = n.to_string();
                }
                if avatar.is_none() {
                    avatar = str_field(row, &["avatar_url"]).map(|u| proxy_if_needed(state, u));
                }
            }
        }
    }
    Ok((name, avatar, site, arts))
}

pub async fn fetch_threads_user(
    state: &SipState,
    feed_id: &str,
    handle: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = handle.trim().trim_start_matches('@');
    let val = call_social(state, "threads", "user_posts", json!({ "username": clean })).await?;
    Ok(build_timeline(
        state,
        "threads",
        feed_id,
        &format!("@{clean}"),
        &format!("@{clean}"),
        Some(format!("https://www.threads.net/@{clean}")),
        &val,
    ))
}

pub async fn fetch_medium_user(
    state: &SipState,
    feed_id: &str,
    username: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = username.trim().trim_start_matches('@');
    let val = call_social(state, "medium", "user_posts", json!({ "username": clean })).await?;
    Ok(build_timeline(
        state,
        "medium",
        feed_id,
        &format!("@{clean}"),
        &format!("@{clean}"),
        Some(format!("https://medium.com/@{clean}")),
        &val,
    ))
}

pub async fn fetch_google_news_topic(
    state: &SipState,
    feed_id: &str,
    keyword: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = keyword.trim();
    let is_headlines = clean.is_empty()
        || clean.eq_ignore_ascii_case("top")
        || clean.eq_ignore_ascii_case("headlines");
    let (action, params, label, handle, site) = if is_headlines {
        (
            "top_headlines",
            json!({}),
            "Google News 头条".to_string(),
            "Google News".to_string(),
            "https://news.google.com/".to_string(),
        )
    } else {
        (
            "search",
            json!({ "keyword": clean }),
            format!("Google News · {clean}"),
            format!("新闻:{clean}"),
            format!("https://news.google.com/search?q={}", urlencoding::encode(clean)),
        )
    };
    let val = call_social(state, "google_news", action, params).await?;
    let (_, avatar, site_url, arts) = build_timeline(
        state,
        "google_news",
        feed_id,
        &label,
        &handle,
        Some(site),
        &val,
    );
    Ok((label, avatar, site_url, arts))
}

pub async fn fetch_x_user_posts(
    state: &SipState,
    feed_id: &str,
    handle: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = handle.trim().trim_start_matches('@');
    let val = call_social(state, "twitter", "user_posts", json!({ "username": clean })).await?;
    Ok(build_timeline(
        state,
        "x",
        feed_id,
        &format!("@{clean}"),
        &format!("@{clean}"),
        Some(format!("https://x.com/{clean}")),
        &val,
    ))
}

pub async fn fetch_weibo_user_posts(
    state: &SipState,
    feed_id: &str,
    uid: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = uid.trim();
    let val = call_social(state, "weibo", "user_posts", json!({ "user_id": clean })).await?;
    Ok(build_timeline(
        state,
        "weibo",
        feed_id,
        clean,
        &format!("uid:{clean}"),
        Some(format!("https://weibo.com/u/{clean}")),
        &val,
    ))
}

pub async fn fetch_zhihu_user_posts(
    state: &SipState,
    feed_id: &str,
    token: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = token.trim().trim_matches('/');
    let profile_url = format!("https://www.zhihu.com/people/{clean}");
    let val = call_social(state, "zhihu", "user_answers", json!({ "url": profile_url })).await?;
    let (name, av, site, mut arts) = build_timeline(
        state,
        "zhihu",
        feed_id,
        clean,
        &format!("zhihu:{clean}"),
        Some(profile_url.clone()),
        &val,
    );
    if arts.is_empty() {
        if let Ok(art_val) =
            call_social(state, "zhihu", "user_articles", json!({ "url": profile_url })).await
        {
            let (n2, av2, s2, a2) = build_timeline(
                state,
                "zhihu",
                feed_id,
                &name,
                &format!("zhihu:{clean}"),
                site.or(s2_opt(Some(profile_url))),
                &art_val,
            );
            arts = a2;
            return Ok((n2, av.or(av2), s2, arts));
        }
    }
    Ok((name, av, site, arts))
}

fn s2_opt(v: Option<String>) -> Option<String> {
    v
}

pub async fn fetch_zhihu_column_posts(
    state: &SipState,
    feed_id: &str,
    col_id: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = col_id.trim().trim_matches('/');
    let col_url = format!("https://zhuanlan.zhihu.com/{clean}");
    let val = call_social(state, "zhihu", "column_articles", json!({ "url": col_url })).await?;
    Ok(build_timeline(
        state,
        "zhihu",
        feed_id,
        clean,
        &format!("专栏:{clean}"),
        Some(col_url),
        &val,
    ))
}

pub async fn fetch_reddit_posts_feed(
    state: &SipState,
    feed_id: &str,
    kind: &str,
    name: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = name
        .trim()
        .trim_start_matches("r/")
        .trim_start_matches("u/")
        .trim_matches('/');
    let (action, params, label, handle, site) = if kind == "sub" {
        (
            "subreddit_posts",
            json!({ "subreddit": clean, "include_post_text": true }),
            format!("r/{clean}"),
            format!("r/{clean}"),
            format!("https://www.reddit.com/r/{clean}"),
        )
    } else {
        (
            "user_posts",
            json!({ "username": clean, "include_post_text": true }),
            format!("u/{clean}"),
            format!("u/{clean}"),
            format!("https://www.reddit.com/user/{clean}"),
        )
    };
    let val = call_social(state, "reddit", action, params).await?;
    let (_, av, site_url, arts) = build_timeline(
        state,
        "reddit",
        feed_id,
        &label,
        &handle,
        Some(site),
        &val,
    );
    Ok((label, av, site_url, arts))
}

pub async fn fetch_xiaohongshu_user_posts(
    state: &SipState,
    feed_id: &str,
    user_id: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = user_id.trim();
    let val = call_social(state, "xiaohongshu", "user_posts", json!({ "user_id": clean })).await?;
    Ok(build_timeline(
        state,
        "xiaohongshu",
        feed_id,
        clean,
        &format!("xhs:{clean}"),
        Some(format!("https://www.xiaohongshu.com/user/profile/{clean}")),
        &val,
    ))
}

pub async fn fetch_wechat_account_articles(
    state: &SipState,
    feed_id: &str,
    account: &str,
) -> Result<(String, Option<String>, Option<String>, Vec<RssArticle>)> {
    let clean = account.trim();
    let val = call_social(state, "wechat_oa", "account_articles", json!({ "account": clean })).await?;
    Ok(build_timeline(
        state,
        "wechat",
        feed_id,
        clean,
        clean,
        None,
        &val,
    ))
}

// ── Account & Publication Searchers ──────────────────────────────────────────

pub async fn search_x_users(state: &SipState, query: &str, limit: usize) -> Vec<SocialSearchPerson> {
    let Ok(val) = call_social(state, "twitter", "search_users", json!({ "keyword": query })).await else {
        return Vec::new();
    };
    extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let username = str_field(row, &["username", "author_username"])?.trim_start_matches('@');
            let name = str_field(row, &["name", "display_name"]).unwrap_or(username);
            let bio = str_field(row, &["text", "bio"]).unwrap_or("");
            let followers = i64_field(row, &["follower_count"]);
            Some(SocialSearchPerson {
                id: format!("ei:x:{username}"),
                platform: "x".to_string(),
                name: name.to_string(),
                handle: format!("@{username}"),
                bio: bio.to_string(),
                avatar: str_field(row, &["avatar_url"]).map(|u| proxy_if_needed(state, u)),
                followers: if followers > 0 {
                    Some(format!("{} 关注", format_compact_count(followers)))
                } else {
                    None
                },
                input_url: format!("https://x.com/{username}"),
                category: if row.get("is_verified").and_then(Value::as_bool).unwrap_or(false) {
                    "X 认证".to_string()
                } else {
                    "EveryInfra".to_string()
                },
                curated: false,
                subscribed: false,
            })
        })
        .take(limit)
        .collect()
}

pub async fn search_weibo_users(state: &SipState, query: &str, limit: usize) -> Vec<SocialSearchPerson> {
    let Ok(val) = call_social(state, "weibo", "user_search", json!({ "keyword": query })).await else {
        return Vec::new();
    };
    extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let uid = str_field(row, &["user_id", "id"])?;
            let name = str_field(row, &["display_name", "name"]).unwrap_or(uid);
            let bio = str_field(row, &["bio", "verified_reason"]).unwrap_or("");
            let followers = i64_field(row, &["follower_count"]);
            Some(SocialSearchPerson {
                id: format!("ei:wb:{uid}"),
                platform: "weibo".to_string(),
                name: name.to_string(),
                handle: format!("uid:{uid}"),
                bio: bio.to_string(),
                avatar: str_field(row, &["avatar_url"]).map(|u| proxy_if_needed(state, u)),
                followers: if followers > 0 {
                    Some(format!("{} 粉丝", format_compact_count(followers)))
                } else {
                    None
                },
                input_url: format!("https://weibo.com/u/{uid}"),
                category: if row.get("is_verified").and_then(Value::as_bool).unwrap_or(false) {
                    "微博认证".to_string()
                } else {
                    "EveryInfra".to_string()
                },
                curated: false,
                subscribed: false,
            })
        })
        .take(limit)
        .collect()
}

pub async fn search_zhihu_users(state: &SipState, query: &str, limit: usize) -> Vec<SocialSearchPerson> {
    let Ok(val) = call_social(state, "zhihu", "user_search", json!({ "keyword": query })).await else {
        return Vec::new();
    };
    extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let url = str_field(row, &["url"])?;
            let token = str_field(row, &["username", "user_id"])
                .or_else(|| url.rsplit('/').next())
                .unwrap_or("user");
            let name = str_field(row, &["display_name", "name"]).unwrap_or(token);
            let bio = str_field(row, &["bio", "verification_label"]).unwrap_or("");
            let followers = i64_field(row, &["follower_count"]);
            Some(SocialSearchPerson {
                id: format!("ei:zhihu:{token}"),
                platform: "zhihu".to_string(),
                name: name.to_string(),
                handle: format!("zhihu:{token}"),
                bio: bio.to_string(),
                avatar: str_field(row, &["avatar_url"]).map(|u| proxy_if_needed(state, u)),
                followers: if followers > 0 {
                    Some(format!("{} 关注", format_compact_count(followers)))
                } else {
                    None
                },
                input_url: url.to_string(),
                category: "EveryInfra".to_string(),
                curated: false,
                subscribed: false,
            })
        })
        .take(limit)
        .collect()
}

pub async fn search_xiaohongshu_users(
    state: &SipState,
    query: &str,
    limit: usize,
) -> Vec<SocialSearchPerson> {
    let Ok(val) = call_social(state, "xiaohongshu", "search_users", json!({ "keyword": query })).await else {
        return Vec::new();
    };
    extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let uid = str_field(row, &["user_id", "id"])?;
            let name = str_field(row, &["nickname", "name"]).unwrap_or(uid);
            let bio = str_field(row, &["verification_text", "bio"]).unwrap_or("");
            let followers = i64_field(row, &["follower_count"]);
            let url = str_field(row, &["url"])
                .map(str::to_string)
                .unwrap_or_else(|| format!("https://www.xiaohongshu.com/user/profile/{uid}"));
            Some(SocialSearchPerson {
                id: format!("ei:xhs:{uid}"),
                platform: "xiaohongshu".to_string(),
                name: name.to_string(),
                handle: format!("xhs:{uid}"),
                bio: bio.to_string(),
                avatar: str_field(row, &["avatar_url"]).map(|u| proxy_if_needed(state, u)),
                followers: if followers > 0 {
                    Some(format!("{} 粉丝", format_compact_count(followers)))
                } else {
                    None
                },
                input_url: url,
                category: "EveryInfra".to_string(),
                curated: false,
                subscribed: false,
            })
        })
        .take(limit)
        .collect()
}

pub async fn search_substack_publications(
    state: &SipState,
    query: &str,
    limit: usize,
) -> Vec<SocialSearchPerson> {
    let Ok(val) = call_social(state, "substack", "search", json!({ "keyword": query })).await else {
        return Vec::new();
    };
    extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let raw_url = str_field(row, &["url", "custom_domain"])?;
            let url = if raw_url.starts_with("http") {
                raw_url.to_string()
            } else {
                format!("https://{raw_url}")
            };
            let handle = str_field(row, &["handle", "author_username"]).unwrap_or("substack");
            let name = str_field(row, &["name", "author_name"]).unwrap_or(handle);
            let bio = str_field(row, &["bio"]).unwrap_or("");
            let subs = i64_field(row, &["subscriber_count"]);
            Some(SocialSearchPerson {
                id: format!("ei:substack:{handle}"),
                platform: "substack".to_string(),
                name: name.to_string(),
                handle: handle.to_string(),
                bio: bio.to_string(),
                avatar: str_field(row, &["avatar_url"]).map(|u| proxy_if_needed(state, u)),
                followers: if subs > 0 {
                    Some(format!("{} 订阅", format_compact_count(subs)))
                } else {
                    None
                },
                input_url: url,
                category: "Substack".to_string(),
                curated: false,
                subscribed: false,
            })
        })
        .take(limit)
        .collect()
}

pub async fn search_telegram_channels(
    state: &SipState,
    query: &str,
    limit: usize,
) -> Vec<SocialSearchPerson> {
    let Ok(val) = call_social(state, "telegram", "search", json!({ "keyword": query })).await else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let username = str_field(row, &["channel_username"])?.trim_start_matches('@');
            if !seen.insert(username.to_ascii_lowercase()) {
                return None;
            }
            let title = str_field(row, &["channel_title"]).unwrap_or(username);
            let bio = str_field(row, &["channel_description", "text"]).unwrap_or("");
            let subs = i64_field(row, &["channel_subscriber_count"]);
            Some(SocialSearchPerson {
                id: format!("ei:tg:{username}"),
                platform: "telegram".to_string(),
                name: title.to_string(),
                handle: format!("@{username}"),
                bio: bio.chars().take(160).collect(),
                avatar: None,
                followers: if subs > 0 {
                    Some(format!("{} 订阅", format_compact_count(subs)))
                } else {
                    None
                },
                input_url: format!("https://t.me/{username}"),
                category: "Telegram 频道".to_string(),
                curated: false,
                subscribed: false,
            })
        })
        .take(limit)
        .collect()
}

pub async fn search_wechat_accounts(
    state: &SipState,
    query: &str,
    limit: usize,
) -> Result<Vec<WechatSearchAccount>> {
    let val = call_social(state, "wechat_oa", "account_search", json!({ "keyword": query })).await?;
    Ok(extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let name = str_field(row, &["name"])?;
            let biz = str_field(row, &["biz"]).unwrap_or("");
            let ghid = str_field(row, &["ghid"]).unwrap_or("");
            let wxid = str_field(row, &["alias", "account_id"]).unwrap_or("");
            Some(WechatSearchAccount {
                name: name.to_string(),
                biz: biz.to_string(),
                ghid: ghid.to_string(),
                wxid: wxid.to_string(),
                owner_name: String::new(),
                intro: str_field(row, &["description"]).unwrap_or("").to_string(),
                avatar: str_field(row, &["avatar_url"]).map(|u| proxy_if_needed(state, u)),
                week_articles: 0,
                fans: 0,
                source: "everyinfra".to_string(),
            })
        })
        .take(limit)
        .collect())
}

pub async fn search_wechat_articles(
    state: &SipState,
    query: &str,
) -> Result<Vec<WechatSearchArticle>> {
    let val = call_social(state, "wechat_oa", "article_search", json!({ "keyword": query })).await?;
    Ok(extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let title = str_field(row, &["title"])?;
            let url = str_field(row, &["url"])?;
            let ts_ms = parse_timestamp_ms(row.get("posted_at"));
            Some(WechatSearchArticle {
                title: title.to_string(),
                url: url.to_string(),
                summary: str_field(row, &["summary", "digest"]).unwrap_or("").to_string(),
                cover: str_field(row, &["cover_image_url"]).map(|u| proxy_if_needed(state, u)),
                wx_name: str_field(row, &["account_name"]).unwrap_or("微信公众号").to_string(),
                ghid: str_field(row, &["account_ghid"]).unwrap_or("").to_string(),
                published_ts: ts_ms,
                read_count: 0,
                praise_count: 0,
            })
        })
        .collect())
}

// ── Content / Web / News / Scholar Searchers ─────────────────────────────────

pub async fn search_web_tool(
    state: &SipState,
    tool: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<SocialContentItem>> {
    let t = tool.trim().to_ascii_lowercase();
    let val = call_search(
        state,
        &t,
        json!({
            "q": query.trim(),
            "num": limit.clamp(1, 20),
        }),
    )
    .await?;
    let items = extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let url = str_field(row, &["url"])?;
            let title = str_field(row, &["title"]).unwrap_or(url);
            let snippet = str_field(row, &["snippet", "content"]).unwrap_or("");
            let domain = domain_from_url(url);
            Some(SocialContentItem {
                id: format!("ei:{t}:{}", sha256_short(url)),
                platform: t.clone(),
                title: title.to_string(),
                snippet: snippet.chars().take(200).collect(),
                url: url.to_string(),
                author: domain,
                author_url: None,
                published_text: format_date_only(row.get("published").or_else(|| row.get("posted_at"))),
                metrics_text: None,
                cover: str_field(row, &["thumbnail_url", "image_url"]).map(|u| proxy_if_needed(state, u)),
                media_kind: "article".to_string(),
            })
        })
        .collect();
    Ok(items)
}

pub async fn search_platform_posts(
    state: &SipState,
    platform: &str,
    query: &str,
    sort: &str,
    limit: usize,
) -> Result<Vec<SocialContentItem>> {
    let q = query.trim();
    let plat = platform.trim().to_ascii_lowercase();
    let (ei_plat, action, params) = match plat.as_str() {
        "x" | "twitter" => (
            "twitter",
            "search",
            json!({
                "keyword": q,
                "sort": if sort == "latest" || sort == "new" { "latest" } else { "top" },
            }),
        ),
        "weibo" => ("weibo", "search", json!({ "keyword": q })),
        "zhihu" => ("zhihu", "search", json!({ "keyword": q })),
        "xiaohongshu" | "xhs" => ("xiaohongshu", "search", json!({ "keyword": q })),
        "reddit" => (
            "reddit",
            "search",
            json!({ "keyword": q, "include_post_text": true }),
        ),
        "threads" => ("threads", "search", json!({ "keyword": q })),
        "telegram" => ("telegram", "search", json!({ "keyword": q })),
        "substack" => ("substack", "post_search", json!({ "keyword": q })),
        "medium" => ("medium", "search", json!({ "keyword": q })),
        "douyin" => ("douyin", "search", json!({ "keyword": q })),
        "sspai" => ("sspai", "search", json!({ "keyword": q })),
        "arxiv" => ("arxiv", "paper_search", json!({ "keyword": q })),
        "google_news" => ("google_news", "search", json!({ "keyword": q })),
        other => return Err(anyhow!("EveryInfra 暂未映射平台：{other}")),
    };

    let val = call_social(state, ei_plat, action, params).await?;
    let out_plat = match plat.as_str() {
        "twitter" => "x".to_string(),
        "xhs" => "xiaohongshu".to_string(),
        other => other.to_string(),
    };

    let items = extract_rows(&val)
        .into_iter()
        .filter_map(|row| {
            let url = str_field(row, &["url", "pdf_url"])?;
            let text = str_field(row, &["text", "summary", "excerpt", "subtitle", "description"]).unwrap_or("");
            let title = make_title(str_field(row, &["title"]), text, &out_plat);
            let id_raw = str_field(row, &["id"]).unwrap_or(url);
            let author = str_field(
                row,
                &[
                    "author_name",
                    "channel_title",
                    "publication_name",
                    "source",
                    "community",
                    "author_username",
                    "channel_username",
                ],
            )
            .unwrap_or(&out_plat);

            let author_url = str_field(row, &["author_url", "publication_url"]).map(str::to_string).or_else(|| {
                match out_plat.as_str() {
                    "telegram" => str_field(row, &["channel_username"])
                        .map(|u| format!("https://t.me/{}", u.trim_start_matches('@'))),
                    "medium" => str_field(row, &["author_username"])
                        .map(|u| format!("https://medium.com/@{}", u.trim_start_matches('@'))),
                    "x" => str_field(row, &["author_username"])
                        .map(|u| format!("https://x.com/{}", u.trim_start_matches('@'))),
                    "threads" => str_field(row, &["author_username"])
                        .map(|u| format!("https://www.threads.net/@{}", u.trim_start_matches('@'))),
                    "reddit" => str_field(row, &["community"])
                        .map(|c| format!("https://www.reddit.com/r/{}", c.trim_start_matches("r/"))),
                    "xiaohongshu" => str_field(row, &["author_id", "user_id"])
                        .map(|uid| format!("https://www.xiaohongshu.com/user/profile/{uid}")),
                    _ => None,
                }
            });

            let likes = i64_field(row, &["like_count", "vote_count"]);
            let comments = i64_field(row, &["comment_count", "reply_count"]);
            let views = i64_field(row, &["view_count"]);
            let metrics_text = if likes > 0 || comments > 0 {
                Some(format!("{} 赞 · {} 评论", format_compact_count(likes), format_compact_count(comments)))
            } else if views > 0 {
                Some(format!("{} 浏览", format_compact_count(views)))
            } else {
                None
            };

            let media_kind = match out_plat.as_str() {
                "douyin" => "video",
                "substack" | "medium" | "sspai" | "arxiv" | "google_news" => "article",
                _ => "post",
            };

            Some(SocialContentItem {
                id: format!("ei:{out_plat}:{}", sha256_short(id_raw)),
                platform: out_plat.clone(),
                title,
                snippet: text.chars().take(180).collect(),
                url: url.to_string(),
                author: author.to_string(),
                author_url,
                published_text: format_date_only(
                    row.get("posted_at")
                        .or_else(|| row.get("published_at"))
                        .or_else(|| row.get("created_at")),
                ),
                metrics_text,
                cover: str_field(row, &["cover_image_url", "cover_image", "image_url", "thumbnail_url"])
                    .map(|u| proxy_if_needed(state, u)),
                media_kind: media_kind.to_string(),
            })
        })
        .take(limit)
        .collect();
    Ok(items)
}

// ── Single-URL Clipper Fallback ──────────────────────────────────────────────

fn extract_x_status_id(url: &str) -> Option<String> {
    let idx = url.find("/status/")?;
    let rest = &url[idx + "/status/".len()..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.len() >= 5 { Some(digits) } else { None }
}

pub async fn fetch_wechat_article_extracted(
    state: &SipState,
    url: &str,
) -> Result<crate::readability::ExtractedArticle> {
    let base = api_base_url();
    fetch_wechat_article_extracted_with_base(state, &base, url).await
}

async fn fetch_wechat_article_extracted_with_base(
    state: &SipState,
    base: &str,
    url: &str,
) -> Result<crate::readability::ExtractedArticle> {
    let clean = url.trim();
    let val = call_social_with_base(state, base, "wechat_oa", "article_detail", json!({ "url": clean })).await?;
    let row = extract_rows(&val)
        .into_iter()
        .next()
        .ok_or_else(|| anyhow!("EveryInfra 未返回该公众号文章内容"))?;

    let parsed_base = reqwest::Url::parse(clean).ok();
    let (mut content_html, mut text_content) = match str_field(row, &["content_html", "html"]) {
        Some(raw_html) => crate::readability::clean_html_fragment(raw_html, parsed_base.as_ref()),
        None => (String::new(), String::new()),
    };
    if text_content.chars().count() < 40 {
        if let Some(text) = str_field(
            row,
            &["content_text", "text", "content", "content_markdown", "markdown"],
        ) {
            let fallback_html = plain_social_text_to_html(text);
            let (cleaned, plain) =
                crate::readability::clean_html_fragment(&fallback_html, parsed_base.as_ref());
            if plain.chars().count() > text_content.chars().count() {
                content_html = cleaned;
                text_content = plain;
            }
        }
    }

    if text_content.chars().count() < 40
        || crate::readability::is_wechat_verification_page(&content_html, clean)
        || (text_content.chars().count() < 120 && text_content.contains("环境异常"))
    {
        return Err(anyhow!("EveryInfra 未返回有效公众号正文"));
    }

    let title = str_field(row, &["title", "name"])
        .unwrap_or(clean)
        .to_string();
    let byline = str_field(row, &["author_name", "author", "account_name"]).map(ToString::to_string);
    let lead_image = extract_images(state, row)
        .into_iter()
        .next()
        .or_else(|| {
            str_field(row, &["cover_image_url", "cover_image", "cover_url", "thumbnail_url"])
                .map(|u| proxy_if_needed(state, u))
        });
    let video_url = extract_video(state, row).map(|v| v.url);
    let published_time = str_field(row, &["published_at", "posted_at", "created_at"])
        .map(ToString::to_string);
    let excerpt = str_field(row, &["summary", "digest", "excerpt", "description"])
        .map(ToString::to_string);
    let content_markdown = crate::readability::html_to_markdown(&content_html);

    Ok(crate::readability::ExtractedArticle {
        url: clean.to_string(),
        title,
        byline,
        site_name: Some("微信公众号".to_string()),
        excerpt,
        published_time,
        lead_image,
        video_url,
        content_html,
        content_markdown,
        text_content,
        engine: "everyinfra-wechat".to_string(),
    })
}

pub async fn clip_url(state: &SipState, platform: &str, url: &str) -> Result<Value> {
    let clean = url.trim();
    let val = match platform {
        "x" => {
            if let Some(id) = extract_x_status_id(clean) {
                call_social(state, "twitter", "post", json!({ "id": id })).await?
            } else {
                call_search(state, "read", json!({ "url": clean })).await?
            }
        }
        "threads" => call_social(state, "threads", "post_detail", json!({ "url": clean })).await?,
        "telegram" => call_social(state, "telegram", "post_detail", json!({ "url": clean })).await?,
        "xiaohongshu" => call_social(state, "xiaohongshu", "note", json!({ "url": clean })).await?,
        "medium" => call_social(state, "medium", "article_detail", json!({ "url": clean })).await?,
        "wechat" => call_social(state, "wechat_oa", "article_detail", json!({ "url": clean })).await?,
        "zhihu" => call_social(state, "zhihu", "content_detail", json!({ "url": clean })).await?,
        "weibo" => call_social(state, "weibo", "post_detail", json!({ "url": clean })).await?,
        "reddit" => call_social(state, "reddit", "post_detail", json!({ "url": clean })).await?,
        _ => call_search(state, "read", json!({ "url": clean })).await?,
    };

    let row = extract_rows(&val)
        .into_iter()
        .next()
        .ok_or_else(|| anyhow!("EveryInfra 未返回该链接内容"))?;
    let mut normalized = row.clone();
    if let Some(obj) = normalized.as_object_mut() {
        obj.entry("url".to_string())
            .or_insert_with(|| Value::String(clean.to_string()));
    }
    let fallback_author = domain_from_url(clean);
    let article = build_social_article(
        state,
        platform,
        &format!("clip:{platform}"),
        &fallback_author,
        &fallback_author,
        &normalized,
    )
    .ok_or_else(|| anyhow!("EveryInfra 返回内容无法解析为文章"))?;

    let author_name = str_field(&normalized, &["author_name", "channel_title", "account_name"])
        .unwrap_or(&fallback_author)
        .to_string();
    let author_feed_url = str_field(&normalized, &["author_url", "publication_url"])
        .map(str::to_string)
        .or_else(|| {
            if platform == "xiaohongshu" {
                str_field(&normalized, &["author_id", "user_id"])
                    .map(|uid| format!("https://www.xiaohongshu.com/user/profile/{uid}"))
            } else {
                None
            }
        })
        .unwrap_or_else(|| clean.to_string());

    Ok(json!({
        "platform": platform,
        "authorName": author_name,
        "authorFeedUrl": author_feed_url,
        "article": article,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn spawn_mock_server(
        handler: impl Fn(String, String, String) -> (u16, String) + Send + Sync + 'static,
    ) -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        let count_clone = Arc::clone(&count);
        let handler = Arc::new(handler);
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let c = Arc::clone(&count_clone);
                let h = Arc::clone(&handler);
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 65536];
                    let mut total = 0usize;
                    let mut header_end = None;
                    let mut content_len = 0usize;
                    loop {
                        let Ok(n) = sock.read(&mut buf[total..]).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        total += n;
                        if header_end.is_none() {
                            if let Some(pos) = buf[..total].windows(4).position(|w| w == b"\r\n\r\n")
                            {
                                header_end = Some(pos + 4);
                                let hdr_str = String::from_utf8_lossy(&buf[..pos]);
                                for line in hdr_str.lines() {
                                    if let Some((k, v)) = line.split_once(':') {
                                        if k.trim().eq_ignore_ascii_case("content-length") {
                                            content_len = v.trim().parse().unwrap_or(0);
                                        }
                                    }
                                }
                            }
                        }
                        if let Some(he) = header_end {
                            if total >= he + content_len {
                                break;
                            }
                        }
                    }
                    let req = String::from_utf8_lossy(&buf[..total]).to_string();
                    let first_line = req.lines().next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("").to_string();
                    let path = parts.next().unwrap_or("").to_string();
                    let body = req.split("\r\n\r\n").nth(1).unwrap_or("").to_string();
                    c.fetch_add(1, Ordering::SeqCst);
                    let (status, resp_body) = h(method, path, body);
                    let reason = match status {
                        200 => "OK",
                        401 => "Unauthorized",
                        402 => "Payment Required",
                        429 => "Too Many Requests",
                        _ => "Error",
                    };
                    let raw = format!(
                        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = sock.write_all(raw.as_bytes()).await;
                });
            }
        });
        (format!("http://{addr}"), count)
    }

    fn make_state(api_key: &str) -> (SipState, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "sip-ei-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = std::fs::create_dir_all(&dir);
        let state = crate::test_state::make_test_state(&dir);
        state.set_local_api_key(KEY_EVERYINFRA_KEY, api_key).unwrap();
        (state, dir)
    }

    #[test]
    fn key_validation_rejects_bad_inputs() {
        assert!(validate_key_format("").is_ok());
        assert!(validate_key_format("ei_valid_key_12345").is_ok());
        assert!(validate_key_format("/Users/me/key.png").is_err());
        assert!(validate_key_format("ei_key with space").is_err());
        assert!(validate_key_format("short").is_err());
    }

    #[test]
    fn social_target_resolves_new_everyinfra_platforms() {
        assert_eq!(
            crate::social::resolve_social_target("https://t.me/openai"),
            Some(crate::social::SocialTarget::TelegramChannel { username: "openai".into() })
        );
        assert_eq!(
            crate::social::resolve_social_target("https://t.me/s/durov"),
            Some(crate::social::SocialTarget::TelegramChannel { username: "durov".into() })
        );
        assert_eq!(
            crate::social::resolve_social_target("tg:openai"),
            Some(crate::social::SocialTarget::TelegramChannel { username: "openai".into() })
        );
        assert_eq!(
            crate::social::resolve_social_target("https://www.threads.net/@zuck"),
            Some(crate::social::SocialTarget::ThreadsUser { handle: "zuck".into() })
        );
        assert_eq!(
            crate::social::resolve_social_target("https://medium.com/@karpathy"),
            Some(crate::social::SocialTarget::MediumUser { username: "karpathy".into() })
        );
        assert_eq!(
            crate::social::resolve_social_target("gnews:AI"),
            Some(crate::social::SocialTarget::GoogleNewsTopic { keyword: "AI".into() })
        );
    }

    #[test]
    fn account_check_parses_funded_zero_and_401() {
        clear_cache_for_test();
        let (state, _dir) = make_state("ei_mock_key_123456");
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let (base, _) = spawn_mock_server(|_m, path, _body| {
                if path == "/api/v1/account" {
                    (
                        200,
                        json!({
                            "balance": { "total_usd": 12.5 },
                            "rate_limit": { "requests_per_minute": 180 },
                            "key": { "prefix": "ei_mock…1234" },
                            "usage_24h": { "spent_usd": 0.25 }
                        })
                        .to_string(),
                    )
                } else {
                    (404, "{}".into())
                }
            })
            .await;
            let res = test_connection_with_base(&state, &base).await.unwrap();
            assert_eq!(res["ok"], true);
            assert_eq!(res["balanceUsd"], 12.5);
            assert_eq!(res["rateLimitRpm"], 180);
            assert!(res["message"].as_str().unwrap().contains("$12.50"));

            let (base_zero, _) = spawn_mock_server(|_m, _p, _b| {
                (
                    200,
                    json!({
                        "balance": { "total_usd": 0.0 },
                        "rate_limit": { "requests_per_minute": 60 },
                        "key": { "prefix": "ei_zero…1234" },
                        "usage_24h": { "spent_usd": 0.0 }
                    })
                    .to_string(),
                )
            })
            .await;
            let res_zero = test_connection_with_base(&state, &base_zero).await.unwrap();
            assert!(res_zero["message"].as_str().unwrap().contains("余额 $0.00"));

            let (base_401, _) = spawn_mock_server(|_m, _p, _b| {
                (
                    401,
                    json!({ "error": { "code": "invalid_api_key", "message": "Invalid API key" } }).to_string(),
                )
            })
            .await;
            let err = test_connection_with_base(&state, &base_401).await.unwrap_err().to_string();
            assert!(err.contains("API Key 无效或无权限"));
        });
    }

    #[test]
    fn social_and_search_cache_hits_and_402_error() {
        clear_cache_for_test();
        let (state, _dir) = make_state("ei_mock_key_cache_test");
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let (base, count) = spawn_mock_server(|_m, path, body| {
                let v: Value = serde_json::from_str(&body).unwrap_or_default();
                if path == "/api/v1/social" {
                    let plat = v["platform"].as_str().unwrap_or("");
                    let act = v["action"].as_str().unwrap_or("");
                    match (plat, act) {
                        ("twitter", "user_posts") => (
                            200,
                            json!({
                                "results": [{
                                    "id": "t1",
                                    "url": "https://x.com/openai/status/123456",
                                    "text": "Hello from EveryInfra X",
                                    "author_name": "OpenAI",
                                    "author_username": "openai",
                                    "like_count": 42,
                                    "retweet_count": 7,
                                    "reply_count": 3,
                                    "posted_at": "2026-12-01T10:00:00Z"
                                }]
                            })
                            .to_string(),
                        ),
                        ("telegram", "channel_posts") => (
                            200,
                            json!({
                                "results": [{
                                    "id": "tg1",
                                    "url": "https://t.me/openai/1",
                                    "channel_username": "openai",
                                    "channel_title": "OpenAI Channel",
                                    "text": "Telegram channel post",
                                    "view_count": 1500,
                                    "posted_at": "2026-12-02T12:00:00Z"
                                }]
                            })
                            .to_string(),
                        ),
                        ("wechat_oa", "account_search") => (
                            200,
                            json!({
                                "results": [{
                                    "name": "向阳乔木",
                                    "biz": "MzI=",
                                    "ghid": "gh_test",
                                    "alias": "qiaomu",
                                    "description": "AI 产品实测"
                                }]
                            })
                            .to_string(),
                        ),
                        ("reddit", "subreddit_posts") => (
                            402,
                            json!({ "error": { "code": "insufficient_balance", "message": "Balance exhausted" } })
                                .to_string(),
                        ),
                        _ => (200, json!({ "results": [] }).to_string()),
                    }
                } else if path == "/api/v1/search" {
                    (
                        200,
                        json!({
                            "results": [{
                                "title": "Sip Reader Docs",
                                "url": "https://example.com/sip",
                                "snippet": "All-in-one native reader",
                                "published": "2026-12-10"
                            }]
                        })
                        .to_string(),
                    )
                } else {
                    (404, "{}".into())
                }
            })
            .await;

            let v1 = call_social_with_base(&state, &base, "twitter", "user_posts", json!({ "username": "openai" }))
                .await
                .unwrap();
            let v2 = call_social_with_base(&state, &base, "twitter", "user_posts", json!({ "username": "openai" }))
                .await
                .unwrap();
            assert_eq!(count.load(Ordering::SeqCst), 1, "second identical call must hit cache");
            assert_eq!(v1, v2);
            let (name, _, _, arts) = build_timeline(&state, "x", "f1", "@openai", "@openai", None, &v1);
            assert_eq!(name, "OpenAI");
            assert_eq!(arts.len(), 1);
            assert_eq!(arts[0].id, format!("ei:x:{}", sha256_short("x:t1")));

            let tg = call_social_with_base(&state, &base, "telegram", "channel_posts", json!({ "username": "openai" }))
                .await
                .unwrap();
            let (tg_name, _, _, tg_arts) = build_timeline(&state, "telegram", "f2", "@openai", "@openai", None, &tg);
            assert_eq!(tg_name, "OpenAI Channel");
            assert_eq!(tg_arts.len(), 1);

            let err_402 = call_social_with_base(&state, &base, "reddit", "subreddit_posts", json!({ "subreddit": "rust" }))
                .await
                .unwrap_err()
                .to_string();
            assert!(err_402.contains("余额不足"));

            let s1 = call_search_with_base(&state, &base, "web", json!({ "q": "sip", "num": 5 }))
                .await
                .unwrap();
            let s2 = call_search_with_base(&state, &base, "web", json!({ "q": "sip", "num": 5 }))
                .await
                .unwrap();
            assert_eq!(extract_rows(&s1).len(), 1);
            assert_eq!(s1, s2);
            // 1 twitter + 1 telegram + 1 reddit(402 not cached) + 1 web search = 4 requests total
            assert_eq!(count.load(Ordering::SeqCst), 4);
        });
    }

    #[test]
    fn xiaohongshu_article_origin_is_social_and_synthesizes_profile_url() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_state::make_test_state(dir.path());
        let row = json!({
            "id": "note-1",
            "title": "咖啡手冲笔记",
            "text": "水温 92 度。",
            "url": "https://www.xiaohongshu.com/explore/note-1",
            "author_name": "L.",
            "author_id": "5f3f534a0000000001007a1a"
        });
        let art = build_social_article(&state, "xiaohongshu", "clip:xiaohongshu", "L.", "xhs:L", &row)
            .expect("xiaohongshu row should build article");
        assert_eq!(art.origin, "social");
        assert!(art.social_meta_json.is_some());

        let wechat_art = build_social_article(&state, "wechat", "clip:wechat", "公众号", "wx", &row)
            .expect("wechat row should build article");
        assert_eq!(wechat_art.origin, "personal");

        let author_feed_url = str_field(&row, &["author_url", "publication_url"])
            .map(str::to_string)
            .or_else(|| {
                str_field(&row, &["author_id", "user_id"])
                    .map(|uid| format!("https://www.xiaohongshu.com/user/profile/{uid}"))
            })
            .unwrap();
        assert_eq!(
            author_feed_url,
            "https://www.xiaohongshu.com/user/profile/5f3f534a0000000001007a1a"
        );
    }

    #[test]
    fn fetch_wechat_article_extracted_hydrates_html_from_article_detail() {
        clear_cache_for_test();
        let (state, _dir) = make_state("ei_mock_key_wechat_detail");
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let captured = Arc::new(Mutex::new(None::<Value>));
            let captured_ref = Arc::clone(&captured);
            let (base, count) = spawn_mock_server(move |_m, path, body| {
                let v: Value = serde_json::from_str(&body).unwrap_or_default();
                if path == "/api/v1/social" {
                    *captured_ref.lock() = Some(v);
                    (
                        200,
                        json!({
                            "data": {
                                "title": "我电脑里装了十多个 Agent",
                                "author_name": "甲木未来派",
                                "summary": "有点东西~",
                                "published_at": "2026-12-24T10:00:00Z",
                                "cover_url": "https://mmbiz.qpic.cn/cover.jpg",
                                "content_html": "<div><p>这是通过云端备用通道获取到的完整公众号正文内容，包含多个自然段以及懒加载图片，确保正文长度远远超过四十个字符阈值。</p><img data-src=\"https://mmbiz.qpic.cn/body.png\" src=\"data:image/gif;base64,R0lGODlhAQABAAAAACw=\" /><script>alert(1)</script><p>第二段补充详细的使用教程与实测结论。</p></div>"
                            }
                        })
                        .to_string(),
                    )
                } else {
                    (404, "{}".into())
                }
            })
            .await;

            let target = "https://mp.weixin.qq.com/s?__biz=MzkxNjY0MzM1MA==&mid=2247499385&idx=1&sn=demo";
            let art = fetch_wechat_article_extracted_with_base(&state, &base, target)
                .await
                .expect("should extract wechat article via EveryInfra");
            assert_eq!(count.load(Ordering::SeqCst), 1);
            let req = captured.lock().clone().unwrap();
            assert_eq!(req["platform"], "wechat_oa");
            assert_eq!(req["action"], "article_detail");
            assert_eq!(req["params"]["url"], target);
            assert_eq!(art.engine, "everyinfra-wechat");
            assert_eq!(art.title, "我电脑里装了十多个 Agent");
            assert_eq!(art.byline.as_deref(), Some("甲木未来派"));
            assert_eq!(art.site_name.as_deref(), Some("微信公众号"));
            assert!(art.content_html.contains(r#"src="https://mmbiz.qpic.cn/body.png""#));
            assert!(!art.content_html.contains("<script"));
            assert!(art.text_content.contains("完整公众号正文内容"));
        });
    }

    #[test]
    fn social_retries_after_abrupt_connection_drop() {
        clear_cache_for_test();
        let (state, _dir) = make_state("ei_mock_key_retry_drop");
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let accepted = Arc::new(AtomicUsize::new(0));
            let accepted_ref = Arc::clone(&accepted);
            tokio::spawn(async move {
                loop {
                    let Ok((mut sock, _)) = listener.accept().await else {
                        break;
                    };
                    let n = accepted_ref.fetch_add(1, Ordering::SeqCst) + 1;
                    if n == 1 {
                        drop(sock);
                        continue;
                    }
                    let mut buf = vec![0u8; 8192];
                    let _ = sock.read(&mut buf).await;
                    let body = json!({ "results": [{ "id": "ok-after-retry" }] }).to_string();
                    let raw = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = sock.write_all(raw.as_bytes()).await;
                    break;
                }
            });

            let base = format!("http://{addr}");
            let val = call_social_with_base(
                &state,
                &base,
                "xiaohongshu",
                "user_posts",
                json!({ "user_id": "retry-test" }),
            )
            .await
            .expect("should succeed on second attempt after abrupt drop");
            assert_eq!(accepted.load(Ordering::SeqCst), 2);
            assert_eq!(val["results"][0]["id"], "ok-after-retry");
        });
    }

    #[test]
    fn transport_error_formatting_hides_raw_reqwest_boilerplate() {
        clear_cache_for_test();
        let (state, _dir) = make_state("ei_mock_key_transport_err");
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            drop(listener);

            let base = format!("http://{addr}");
            let err = call_social_with_base(
                &state,
                &base,
                "xiaohongshu",
                "user_posts",
                json!({ "user_id": "closed-port" }),
            )
            .await
            .unwrap_err()
            .to_string();
            assert!(err.contains("EveryInfra"), "unexpected error: {err}");
            assert!(
                !err.contains("error sending request for url"),
                "raw reqwest boilerplate leaked: {err}"
            );
        });
    }
}
