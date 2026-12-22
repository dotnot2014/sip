/**
 * [INPUT]: briefing_pool 按时间过滤公共来源。briefing_feedback 从有效行为选文并生成推荐理由。rss_briefing 按统一时间返回候选与反馈。briefing_translation 先查本地中文，再按缺失字段补译。 depends on state::SipState, rss_db::RssArticle, rss_api::parse_feed_xml, http_client::client, book_server::allowed_proxy_referer, subcast_core::{llm, ops, settings}, chrono, regex, serde, serde_json, tokio
 * [OUTPUT]: 用实时已读状态核对往期曝光。只把已排序的候选交给模型。保留本机推荐依据。只在当期展示时隐藏已拒绝的卡片。首屏支持 deferTranslation。missingTranslations 只统计未补齐的字段。 提供每日简报、往期、换篇与批量已读。按本期 ID 补齐已读记录。换篇沿用同一批文章的补译版本。
 * [POS]: Backend engine for the "今日细品" (Daily Briefing) magazine experience inside ForYouView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::reading_preferences::{effective_events, normalize_ts_ms};
#[cfg(test)]
use crate::reading_preferences::SOURCE_MUTE_MS;
use crate::rss_db::RssArticle;
#[cfg(test)]
use crate::rss_db::BehaviorEvent;
use crate::state::SipState;
use anyhow::Result;
use chrono::Local;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use subcast_core::{llm, ops, settings};

use crate::recommend_terms::{cosine_sim as cosine, tokenize};

#[path = "briefing_catalog.rs"]
mod catalog;
#[cfg(test)]
use catalog::{PUBLIC_NEWSLETTERS,select_profile_public_sources};

#[path = "briefing_pool.rs"]
mod pool;
use pool::load_public_newsletter_pool;

#[path = "briefing_feedback.rs"]
mod feedback;
use feedback::{BriefingFeedback, DAY_MS, SAME_TOPIC, Topics, add_topics, article_copy_key, article_topics, briefing_events, hidden_articles, source_key};
#[cfg(test)]
use feedback::briefing_behavior_strength;

#[path = "briefing_translation.rs"]
mod translation;
use translation::{best_snippet, display_title};

/// Single-flight guard preventing duplicate concurrent AI briefing runs for the same day
/// (e.g. startup prewarm colliding with user opening "今日细品").
static INFLIGHT_AI: OnceLock<tokio::sync::Mutex<HashMap<String, Arc<tokio::sync::Notify>>>> =
    OnceLock::new();

struct InflightGuard {
    key: String,
    notify: Arc<tokio::sync::Notify>,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        let key = self.key.clone();
        let notify = self.notify.clone();
        if let Ok(mut map) = INFLIGHT_AI.get_or_init(Default::default).try_lock() {
            map.remove(&key);
            notify.notify_waiters();
        } else {
            tokio::spawn(async move {
                let mut map = INFLIGHT_AI.get_or_init(Default::default).lock().await;
                map.remove(&key);
                notify.notify_waiters();
            });
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefingDeepItem {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_orig: Option<String>,
    pub source_id: String,
    pub source_name: String,
    pub tag: String,
    pub slot_note: String,
    pub minutes: i64,
    pub hook: String,
    pub why: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    pub is_read: bool,
    #[serde(default)]
    pub is_external: bool,
    pub published_ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefingQuickItem {
    pub id: String,
    pub article_ids: Vec<String>,
    pub group: String,
    pub headline: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headline_orig: Option<String>,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    pub sources: Vec<String>,
    pub merged_count: usize,
    pub is_read: bool,
    #[serde(default)]
    pub is_external: bool,
    pub published_ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BriefingHotItem {
    pub id: String,
    pub headline: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headline_orig: Option<String>,
    pub source_name: String,
    pub published_ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyBriefingPayload {
    pub date: String,
    pub weekday: String,
    pub issue_number: i64,
    pub headline: String,
    pub subhead: String,
    pub scanned_count: usize,
    pub newsletter_count: usize,
    pub generated_by_ai: bool,
    pub model_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_error: Option<String>,
    pub profile_summary: String,
    pub deep_reads: Vec<BriefingDeepItem>,
    pub briefs: Vec<BriefingQuickItem>,
    #[serde(default)]
    pub hot_news: Vec<BriefingHotItem>,
    #[serde(default)]
    pub available_dates: Vec<String>,
}

fn has_cjk(s: &str) -> bool {
    s.chars().any(|ch| ('\u{4e00}'..='\u{9fff}').contains(&ch))
}

fn strip_html_compact(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(max_chars.min(raw.len()));
    let mut in_tag = false;
    let mut written = 0;
    let mut last_space = true;
    for ch in raw.chars() {
        if ch == '<' {
            in_tag = true;
            continue;
        }
        if ch == '>' {
            in_tag = false;
            if !last_space {
                out.push(' ');
                written += 1;
                last_space = true;
            }
            continue;
        }
        if in_tag {
            continue;
        }
        if ch.is_whitespace() {
            if !last_space {
                out.push(' ');
                written += 1;
                last_space = true;
            }
        } else {
            out.push(ch);
            last_space = false;
            written += 1;
            if written >= max_chars {
                break;
            }
        }
    }
    out.trim().to_string()
}

/// Returns the non-Chinese original title if the article's original title is English/foreign.
fn original_foreign_title(a: &RssArticle) -> Option<String> {
    let raw = a.title.trim().replace('\n', " ");
    if !raw.is_empty() && !has_cjk(&raw) {
        Some(raw)
    } else {
        None
    }
}

fn effective_body_len(a: &RssArticle) -> usize {
    let rw = a.rewrite_body.as_deref().map(|s| s.chars().count()).unwrap_or(0);
    let tr = a.translation_md.as_deref().map(|s| s.chars().count()).unwrap_or(0);
    let html = a
        .content_html
        .as_deref()
        .map(|s| strip_html_compact(s, 6000).chars().count())
        .unwrap_or(0);
    let sum = a.summary.chars().count();
    rw.max(tr).max(html).max(sum)
}

fn estimate_minutes(a: &RssArticle) -> i64 {
    let len = effective_body_len(a);
    let mins = ((len as f64) / 380.0).ceil() as i64;
    mins.clamp(4, 18)
}

/// Hard-block noisy release notes, raw arXiv dumps, and one-liner tweets.
fn is_blocked_noise(a: &RssArticle) -> bool {
    let title = display_title(a);
    let title_lower = title.to_lowercase();
    let src_lower = a.source_name.to_lowercase();

    if title.chars().count() < 4
        || title_lower.starts_with("release:")
        || title_lower.starts_with("ask hn:")
        || title_lower.contains("0.1a")
        || title_lower.contains("1.0a")
        || title_lower.contains("0.3a")
        || src_lower.contains("short linkblog")
        || src_lower.contains("product hunt")
        || src_lower.contains("hugging face papers")
        || src_lower.contains("github trending")
    {
        return true;
    }

    // Drop short social posts / one-liner tweets
    if a.id.starts_with("social:") || a.source_id.starts_with("social:") {
        if effective_body_len(a) < 100 {
            return true;
        }
    }

    // Simon Willison's Weblog is mostly short linkblog/release notes; drop unless substantial essay
    if src_lower.contains("simon willison") && effective_body_len(a) < 1800 && !a.has_rewrite {
        return true;
    }

    false
}

fn is_hn_firehose(a: &RssArticle) -> bool {
    let s = a.source_name.to_lowercase();
    s.contains("首页精选") || s.contains("热议讨论") || s.contains("产品作品")
}

/// Recognizes curated Newsletter sources (both public pool & Sip's built-in Qiaomu newsletter sources).
fn is_newsletter_source(a: &RssArticle) -> bool {
    if a.source_id.starts_with("nl:") {
        return true;
    }
    let s = a.source_name.to_lowercase();
    const NEWSLETTER_KEYWORDS: &[&str] = &[
        "tldr",
        "ben's bites",
        "superhuman",
        "import ai",
        "nlp newsletter",
        "interconnects",
        "latent space",
        "one useful thing",
        "construction physics",
        "dwarkesh",
        "tyler folkman",
        "james clear",
        "readwise",
        "brain food",
        "dan koe",
        "ai breakfast",
        "chinai",
        "ainews",
        "ahead of ai",
        "every",
        "lenny",
        "pragmatic engineer",
        "stratechery",
        "the batch",
        "experimental history",
        "paul graham",
        "wait but why",
        "geoffrey litt",
    ];
    NEWSLETTER_KEYWORDS.iter().any(|k| s.contains(k))
}

fn is_digest_newsletter(a: &RssArticle) -> bool {
    let s = a.source_name.to_lowercase();
    s.contains("tldr")
        || s.contains("ainews")
        || s.contains("ben's bites")
        || s.contains("superhuman")
        || s.contains("ai breakfast")
        || s.contains("the batch")
        || s.contains("nlp newsletter")
        || s.contains("readwise wise")
}

fn is_deep_read_eligible(a: &RssArticle) -> bool {
    if is_blocked_noise(a) || is_digest_newsletter(a) || is_hn_firehose(a) {
        return false;
    }
    if a.id.starts_with("social:") || a.source_id.starts_with("social:") {
        return false;
    }
    let body_len = effective_body_len(a);
    a.has_rewrite || a.has_translation || is_newsletter_source(a) || body_len >= 260
}

fn weekday_zh(dt: &chrono::DateTime<Local>) -> String {
    use chrono::Datelike;
    match dt.weekday() {
        chrono::Weekday::Mon => "周一",
        chrono::Weekday::Tue => "周二",
        chrono::Weekday::Wed => "周三",
        chrono::Weekday::Thu => "周四",
        chrono::Weekday::Fri => "周五",
        chrono::Weekday::Sat => "周六",
        chrono::Weekday::Sun => "周日",
    }
    .to_string()
}

fn next_issue_number(state: &SipState, today: &str) -> i64 {
    let db = state.rss_db.lock();
    let raw = db
        .get_kv("daily_briefing_issues_v1")
        .unwrap_or_else(|| "{}".to_string());
    let mut map: HashMap<String, i64> = serde_json::from_str(&raw).unwrap_or_default();
    if let Some(&num) = map.get(today) {
        return num;
    }
    let next = map.values().copied().max().unwrap_or(0) + 1;
    map.insert(today.to_string(), next);
    if let Ok(serialized) = serde_json::to_string(&map) {
        let _ = db.set_kv("daily_briefing_issues_v1", &serialized);
    }
    next
}

fn resolve_briefing_provider(state: &SipState) -> Option<settings::ResolvedProvider> {
    crate::media::resolve_scenario_provider(
        &state.subcast,
        "briefingProvider",
        "briefingModel",
        None,
        None,
    )
    .ok()
    .filter(settings::provider_ready)
    .or_else(|| {
        settings::resolve_chat_provider(&state.subcast, None, None)
            .ok()
            .filter(settings::provider_ready)
    })
    .or_else(|| {
        settings::resolve_guide_provider(&state.subcast, None, None)
            .ok()
            .filter(settings::provider_ready)
    })
}

/// Collects article IDs, title vectors, and ignored-impression counts per source from past 7 issues
/// so consecutive issues never repeat stories and repeatedly-ignored sources naturally decay.
fn collect_recently_published(
    state: &SipState,
    today: &str,
) -> (HashSet<String>, Vec<HashMap<String, f64>>, HashMap<String, usize>) {
    let mut seen_ids: HashSet<String> = HashSet::new();
    let mut seen_titles: Vec<HashMap<String, f64>> = Vec::new();
    let mut ignored_sources: HashMap<String, usize> = HashMap::new();

    let mut past_dates: Vec<String> = collect_available_briefing_dates(state, today)
        .into_iter()
        .filter(|d| d != today)
        .collect();
    if past_dates.len() > 7 {
        past_dates = past_dates.split_off(past_dates.len() - 7);
    }

    let db = state.rss_read();
    for date in past_dates {
        let mut found: Option<DailyBriefingPayload> = None;
        for prefix in ["daily_briefing_v5:", "daily_briefing_v4:", "daily_briefing_v3:"] {
            if let Some(raw) = db.get_kv(&format!("{prefix}{date}")) {
                if let Ok(p) = serde_json::from_str::<DailyBriefingPayload>(&raw) {
                    found = Some(p);
                    break;
                }
            }
        }
        if let Some(p) = found {
            // 简报发布后阅读进度会变化。按当前记录判断，同一期同来源至多计一次。
            let ids: Vec<_> = p.deep_reads.iter().map(|d| d.id.as_str())
                .chain(p.briefs.iter().map(|b| b.id.as_str()))
                .chain(p.briefs.iter().flat_map(|b| b.article_ids.iter().map(String::as_str)))
                .collect();
            if let Ok(read) = db.briefing_read_ids(&ids) {
                let mut opened = HashSet::new();
                let mut shown = HashSet::new();
                for d in &p.deep_reads {
                    shown.insert(d.source_name.as_str());
                    if read.contains(&d.id) { opened.insert(d.source_name.as_str()); }
                }
                for b in &p.briefs {
                    let Some(src) = b.sources.first() else { continue };
                    shown.insert(src.as_str());
                    if read.contains(&b.id) || b.article_ids.iter().any(|id| read.contains(id)) {
                        opened.insert(src.as_str());
                    }
                }
                for src in shown.difference(&opened).filter(|s| !s.is_empty()) {
                    *ignored_sources.entry((*src).to_owned()).or_default() += 1;
                }
            }
            for d in p.deep_reads {
                seen_ids.insert(d.id);
                let tv = tokenize(&format!("{} {}", d.title, d.title_orig.unwrap_or_default()));
                if !tv.is_empty() {
                    seen_titles.push(tv);
                }
            }
            for b in p.briefs {
                seen_ids.insert(b.id);
                for aid in b.article_ids {
                    seen_ids.insert(aid);
                }
                let tv = tokenize(&format!("{} {}", b.headline, b.headline_orig.unwrap_or_default()));
                if !tv.is_empty() {
                    seen_titles.push(tv);
                }
            }
            for h in p.hot_news {
                seen_ids.insert(h.id);
                let tv = tokenize(&format!("{} {}", h.headline, h.headline_orig.unwrap_or_default()));
                if !tv.is_empty() {
                    seen_titles.push(tv);
                }
            }
        }
    }
    (seen_ids, seen_titles, ignored_sources)
}

fn decode_basic_html_url(raw: &str) -> String {
    raw.trim()
        .replace("&amp;", "&")
        .replace("&#38;", "&")
        .replace("&#x26;", "&")
}

/// Filters out tracking pixels, avatars, favicons, badges, and vector icons
/// so only genuine editorial imagery enters the magazine layout.
fn is_valid_editorial_image_url(raw: &str) -> bool {
    let url = raw.trim();
    if url.len() < 12 || url.len() > 2048 {
        return false;
    }
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return false;
    }
    let lower = url.to_lowercase();
    let path_only = lower.split('?').next().unwrap_or(&lower);
    if path_only.ends_with(".svg")
        || path_only.ends_with(".ico")
        || path_only.ends_with(".cur")
    {
        return false;
    }
    const NOISE_PATTERNS: &[&str] = &[
        "1x1",
        "/pixel",
        "pixel.gif",
        "pixel.png",
        "spacer.gif",
        "blank.gif",
        "transparent.gif",
        "doubleclick.net",
        "feedburner.com",
        "google-analytics.com",
        "analytics.",
        "gravatar.com/avatar",
        "/favicon",
        "favicon.",
        "twemoji",
        "/emoji/",
        "shields.io",
        "img.shields.io",
        "badgen.net",
        "list-manage.com/track",
        "/track/open",
        "/beacon",
        "subscribe-button",
        "substackcdn.com/image/fetch/w_32,",
        "substackcdn.com/image/fetch/w_48,",
        "substackcdn.com/image/fetch/w_64,",
        "substackcdn.com/image/fetch/h_32,",
        "substackcdn.com/image/fetch/h_48,",
    ];
    if NOISE_PATTERNS.iter().any(|p| lower.contains(p)) {
        return false;
    }
    true
}

fn is_tiny_img_tag(tag_lower: &str) -> bool {
    for attr in ["width=\"1\"", "width='1'", "height=\"1\"", "height='1'", "width=\"0\"", "height=\"0\""] {
        if tag_lower.contains(attr) {
            return true;
        }
    }
    static CLASS_NOISE_RE: OnceLock<Regex> = OnceLock::new();
    let re = CLASS_NOISE_RE.get_or_init(|| {
        Regex::new(r#"\bclass\s*=\s*["'][^"']*\b(?:[a-z0-9_-]*(?:avatar|emoji|favicon|tracking|pixel|badge)|icon)\b[^"']*["']"#).unwrap()
    });
    re.is_match(tag_lower)
}

fn extract_best_image_from_html(html: &str) -> Option<String> {
    static IMG_TAG_RE: OnceLock<Regex> = OnceLock::new();
    static SRC_ATTR_RE: OnceLock<Regex> = OnceLock::new();
    let tag_re = IMG_TAG_RE.get_or_init(|| Regex::new(r#"(?is)<img\b[^>]*>"#).unwrap());
    let src_re = SRC_ATTR_RE
        .get_or_init(|| Regex::new(r#"(?i)\b(?:data-src|src)\s*=\s*["'](https?://[^"'\s>]+)["']"#).unwrap());

    for m in tag_re.find_iter(html).take(24) {
        let tag = m.as_str();
        let tag_lower = tag.to_lowercase();
        if is_tiny_img_tag(&tag_lower) {
            continue;
        }
        for cap in src_re.captures_iter(tag) {
            if let Some(raw) = cap.get(1) {
                let candidate = decode_basic_html_url(raw.as_str());
                if is_valid_editorial_image_url(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn extract_best_image_from_markdown(md: &str) -> Option<String> {
    static MD_IMG_RE: OnceLock<Regex> = OnceLock::new();
    let re = MD_IMG_RE.get_or_init(|| Regex::new(r#"!\[[^\]]*\]\((https?://[^)\s]+)\)"#).unwrap());
    for cap in re.captures_iter(md).take(12) {
        if let Some(raw) = cap.get(1) {
            let candidate = decode_basic_html_url(raw.as_str());
            if is_valid_editorial_image_url(&candidate) {
                return Some(candidate);
            }
        }
    }
    extract_best_image_from_html(md)
}

fn extract_editorial_image(a: &RssArticle) -> Option<String> {
    if let Some(img) = a.image.as_deref() {
        let clean = decode_basic_html_url(img);
        if is_valid_editorial_image_url(&clean) {
            return Some(clean);
        }
    }
    if let Some(html) = a.content_html.as_deref() {
        if let Some(img) = extract_best_image_from_html(html) {
            return Some(img);
        }
    }
    if let Some(rw) = a.rewrite_body.as_deref() {
        if let Some(img) = extract_best_image_from_markdown(rw) {
            return Some(img);
        }
    }
    if let Some(tr) = a.translation_md.as_deref() {
        if let Some(img) = extract_best_image_from_markdown(tr) {
            return Some(img);
        }
    }
    if !a.summary.is_empty() {
        if let Some(img) = extract_best_image_from_html(&a.summary) {
            return Some(img);
        }
    }
    if let Some(meta_raw) = a.social_meta_json.as_deref() {
        if let Ok(v) = serde_json::from_str::<Value>(meta_raw) {
            if let Some(arr) = v.get("images").and_then(Value::as_array) {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        let clean = decode_basic_html_url(s);
                        if is_valid_editorial_image_url(&clean) {
                            return Some(clean);
                        }
                    }
                }
            }
        }
    }
    None
}

fn resolve_relative_url(base_url: &str, candidate: &str) -> String {
    let trimmed = decode_basic_html_url(candidate);
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed;
    }
    if trimmed.starts_with("//") {
        return format!("https:{trimmed}");
    }
    if trimmed.starts_with('/') {
        if let Some(scheme_end) = base_url.find("://") {
            let rest = &base_url[scheme_end + 3..];
            let host_end = rest.find('/').unwrap_or(rest.len());
            let origin = &base_url[..scheme_end + 3 + host_end];
            return format!("{origin}{trimmed}");
        }
    }
    trimmed
}

fn parse_og_image_from_html(head_html: &str, page_url: &str) -> Option<String> {
    static META_TAG_RE: OnceLock<Regex> = OnceLock::new();
    static CONTENT_ATTR_RE: OnceLock<Regex> = OnceLock::new();
    let meta_re = META_TAG_RE.get_or_init(|| Regex::new(r#"(?is)<meta\b[^>]*>"#).unwrap());
    let content_re = CONTENT_ATTR_RE
        .get_or_init(|| Regex::new(r#"(?i)\bcontent\s*=\s*["']([^"']+)["']"#).unwrap());

    for m in meta_re.find_iter(head_html) {
        let tag = m.as_str();
        let lower = tag.to_lowercase();
        let is_og = lower.contains("og:image")
            || lower.contains("twitter:image")
            || lower.contains("twitter:image:src");
        if !is_og || lower.contains("og:image:width") || lower.contains("og:image:height") || lower.contains("og:image:alt") {
            continue;
        }
        if let Some(cap) = content_re.captures(tag).and_then(|c| c.get(1)) {
            let resolved = resolve_relative_url(page_url, cap.as_str());
            if is_valid_editorial_image_url(&resolved) {
                return Some(resolved);
            }
        }
    }
    None
}

/// Lightweight, strictly-bounded (<2.2s, <=64KB) OpenGraph / Twitter Card image lookup
/// for selected editorial items that did not carry an inline image in their RSS feed.
async fn fetch_og_image(client: &reqwest::Client, page_url: &str) -> Option<String> {
    if !(page_url.starts_with("https://") || page_url.starts_with("http://")) {
        return None;
    }
    let mut resp = tokio::time::timeout(
        std::time::Duration::from_millis(1600),
        client
            .get(page_url)
            .header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
            .header("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8")
            .send(),
    )
    .await
    .ok()?
    .ok()?;

    if !resp.status().is_success() {
        return None;
    }
    let mut buf: Vec<u8> = Vec::with_capacity(16_384);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(1000);
    while buf.len() < 65_536 {
        let remain = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remain.is_zero() {
            break;
        }
        match tokio::time::timeout(remain, resp.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                let take = (65_536 - buf.len()).min(chunk.len());
                buf.extend_from_slice(&chunk[..take]);
                if buf.windows(7).any(|w| w.eq_ignore_ascii_case(b"</head>")) {
                    break;
                }
            }
            _ => break,
        }
    }
    let html = String::from_utf8_lossy(&buf);
    parse_og_image_from_html(&html, page_url)
}

fn proxy_editorial_image(state: &SipState, raw: Option<String>) -> Option<String> {
    let url = raw?;
    if url.starts_with("http://127.0.0.1:") {
        return Some(url);
    }
    if crate::book_server::allowed_proxy_referer(&url).is_some() {
        Some(state.book_server.proxy_image_url(&url))
    } else {
        Some(url)
    }
}

/// Fills missing editorial thumbnails from full local article HTML and prefetched OG map first,
/// then concurrently fetches any remaining missing OpenGraph covers when network is allowed.
async fn enrich_payload_images(
    state: &SipState,
    payload: &mut DailyBriefingPayload,
    link_map: &HashMap<String, String>,
    prefetched_og: &HashMap<String, String>,
    allow_network: bool,
) {
    // 1. Apply prefetched OG images & hydrate from local DB full article content
    {
        let db = state.rss_read();
        for d in &mut payload.deep_reads {
            if d.image.is_none() {
                if let Some(img) = prefetched_og.get(&d.id) {
                    d.image = Some(img.clone());
                } else if let Ok(Some(full)) = db.get_article(&d.id) {
                    d.image = extract_editorial_image(&full);
                }
            }
        }
        for b in &mut payload.briefs {
            if b.image.is_none() {
                if let Some(img) = b
                    .article_ids
                    .iter()
                    .find_map(|aid| prefetched_og.get(aid))
                    .or_else(|| prefetched_og.get(&b.id))
                {
                    b.image = Some(img.clone());
                } else {
                    for aid in &b.article_ids {
                        if let Ok(Some(full)) = db.get_article(aid) {
                            if let Some(img) = extract_editorial_image(&full) {
                                b.image = Some(img);
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    if !allow_network {
        return;
    }

    // 2. Concurrent lightweight OG-image fetch for missing deep reads (all 3) + up to 4 missing briefs
    let http = crate::http_client::client();
    let mut deep_jobs: Vec<(usize, tokio::task::JoinHandle<Option<String>>)> = Vec::new();
    for (idx, d) in payload.deep_reads.iter().enumerate() {
        if d.image.is_none() {
            if let Some(link) = link_map.get(&d.id).cloned() {
                let c = http.clone();
                deep_jobs.push((idx, tokio::spawn(async move { fetch_og_image(&c, &link).await })));
            }
        }
    }

    let mut brief_jobs: Vec<(usize, tokio::task::JoinHandle<Option<String>>)> = Vec::new();
    for (idx, b) in payload.briefs.iter().enumerate() {
        if b.image.is_none() && brief_jobs.len() < 4 {
            let link = b
                .article_ids
                .iter()
                .find_map(|aid| link_map.get(aid))
                .or_else(|| link_map.get(&b.id))
                .cloned();
            if let Some(url) = link {
                let c = http.clone();
                brief_jobs.push((idx, tokio::spawn(async move { fetch_og_image(&c, &url).await })));
            }
        }
    }

    for (idx, handle) in deep_jobs {
        if let Ok(Some(img)) = handle.await {
            payload.deep_reads[idx].image = Some(img);
        }
    }
    for (idx, handle) in brief_jobs {
        if let Ok(Some(img)) = handle.await {
            payload.briefs[idx].image = Some(img);
        }
    }
}

fn collect_available_briefing_dates(state: &SipState, today: &str) -> Vec<String> {
    let db = state.rss_read();
    let mut set: HashSet<String> = HashSet::new();
    set.insert(today.to_string());
    for prefix in ["daily_briefing_v5:", "daily_briefing_v4:", "daily_briefing_v3:"] {
        for key in db.list_kv_keys_with_prefix(prefix) {
            if let Some(date) = key.strip_prefix(prefix) {
                if date.len() == 10 && date.chars().nth(4) == Some('-') && date.chars().nth(7) == Some('-') {
                    set.insert(date.to_string());
                }
            }
        }
    }
    let mut list: Vec<String> = set.into_iter().collect();
    list.sort();
    list
}

// == 版面与进度 ==
fn edition_title<'a>(tags: impl Iterator<Item = &'a str>, has_deep: bool) -> String {
    let mut seen = HashSet::new();
    let topics: Vec<_> = tags.map(str::trim)
        .filter(|tag| !matches!(*tag, "" | "深度精读" | "精读" | "必精读"))
        .filter(|tag| seen.insert(tag.to_lowercase()))
        .take(3)
        .collect();
    match topics.len() {
        0 if !has_deep => "本期速览".to_string(),
        0 => "本期精选".to_string(),
        1 => format!("本期关注 · {}", topics[0]),
        _ => topics.join(" · "),
    }
}

fn edition_intro(sources: usize, deep: usize, quick: usize) -> String {
    let mut facts = Vec::new();
    if sources > 0 { facts.push(format!("{sources} 个来源")); }
    if deep > 0 { facts.push(format!("{deep} 篇精读")); }
    if quick > 0 { facts.push(format!("{quick} 条速览")); }
    facts.join("  ·  ")
}

fn overlay_live_read_state(state: &SipState, mut payload: DailyBriefingPayload) -> Result<DailyBriefingPayload> {
    let today = Local::now().format("%Y-%m-%d").to_string();
    payload.available_dates = collect_available_briefing_dates(state, &today);
    // 修复历史缓存的模板标题。保留编辑写的标题与导语。
    if !payload.generated_by_ai || payload.headline.starts_with("多源通讯交叉聚焦：")
        || payload.headline == "今日海外通讯与深度脉络" {
        payload.headline = edition_title(payload.deep_reads.iter().map(|d| d.tag.as_str()), !payload.deep_reads.is_empty());
    }
    if payload.subhead.starts_with("交叉汇总 ") {
        payload.subhead = edition_intro(payload.newsletter_count, payload.deep_reads.len(), payload.briefs.len());
    }
    let mut ids: Vec<_> = payload.deep_reads.iter().map(|d| d.id.as_str()).collect();
    for brief in &payload.briefs {
        if brief.article_ids.is_empty() {
            ids.push(brief.id.as_str());
        } else {
            ids.extend(brief.article_ids.iter().map(String::as_str));
        }
    }
    let read_ids = state.rss_read().briefing_read_ids(&ids)?;

    for d in &mut payload.deep_reads {
        d.is_read = read_ids.contains(&d.id);
        d.image = proxy_editorial_image(state, d.image.take());
    }
    for b in &mut payload.briefs {
        if b.article_ids.is_empty() {
            b.is_read = read_ids.contains(&b.id);
        } else {
            b.is_read = b.article_ids.iter().all(|id| read_ids.contains(id));
        }
        b.image = proxy_editorial_image(state, b.image.take());
    }
    Ok(payload)
}

struct ScoredCandidate<'a> {
    article: &'a RssArticle,
    tokens: HashMap<String, f64>,
    score: f64,
    affinity: f64,
    is_newsletter: bool,
    is_external: bool,
    deep_eligible: bool,
    consensus_peers: Vec<String>,
}

fn classify_group(a: &RssArticle) -> &'static str {
    let text = format!("{} {} {}", display_title(a), a.source_name, best_snippet(a, 180)).to_lowercase();
    let contains = |words: &[&str]| words.iter().any(|word| text.contains(word));
    if contains(&["生态", "生物", "气候", "物理", "考古", "天文", "自然科学", "climate", "biology", "astronomy"]) {
        "科学与自然"
    } else if contains(&["文学", "书评", "影评", "摄影", "诗歌", "小说", "音乐", "电影", "绘画", "photography", "cinema", "literature"]) {
        "人文与艺术"
    } else if text.contains("github")
        || text.contains("rust")
        || text.contains("webgpu")
        || text.contains("开源")
        || text.contains("论文")
        || text.contains("paper")
        || text.contains("copilot")
        || text.contains("sdk")
        || text.contains("agent")
        || text.contains("eval")
        || text.contains("bench")
    {
        "工程与评测"
    } else if text.contains("gpt")
        || text.contains("deepseek")
        || text.contains("gemini")
        || text.contains("claude")
        || text.contains("kimi")
        || text.contains("openai")
        || text.contains("anthropic")
        || text.contains("算力")
        || text.contains("token")
        || text.contains("模型")
    {
        "模型与算力"
    } else if contains(&["创业", "产品", "商业", "思考", "product", "strategy", "startup"]) {
        "产品与思考"
    } else {
        "今日动态"
    }
}

fn infer_tag(a: &RssArticle) -> String {
    let text = format!("{} {}", display_title(a), best_snippet(a, 160)).to_lowercase();
    if text.contains("bench") || text.contains("评测") || text.contains("eval") {
        "评测".to_string()
    } else if text.contains("算力") || text.contains("本地") || text.contains("gpu") || text.contains("硬件") {
        "硬件与算力".to_string()
    } else if text.contains("agent") || text.contains("coding") || text.contains("工程") {
        "开发与工程".to_string()
    } else if text.contains("产品") || text.contains("创业") || text.contains("growth") || text.contains("strategy") {
        "产品战略".to_string()
    } else if text.contains("写作") || text.contains("复盘") || text.contains("思考") {
        "思维方式".to_string()
    } else {
        "深度精读".to_string()
    }
}

fn strip_json_fence(raw: &str) -> &str {
    let s = raw.trim();
    if let Some(rest) = s.strip_prefix("```json") {
        return rest.trim().trim_end_matches("```").trim();
    }
    if let Some(rest) = s.strip_prefix("```") {
        return rest.trim().trim_end_matches("```").trim();
    }
    if let (Some(start), Some(end)) = (s.find('{'), s.rfind('}')) {
        if end > start {
            return &s[start..=end];
        }
    }
    s
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmDeepPick {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    tag: String,
    #[serde(default)]
    slot_note: String,
    #[serde(default)]
    hook: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmBriefPick {
    #[serde(default)]
    article_ids: Vec<String>,
    #[serde(default)]
    group: String,
    #[serde(default)]
    headline: String,
    #[serde(default)]
    summary: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmDeepResponse {
    #[serde(default)]
    headline: String,
    #[serde(default)]
    subhead: String,
    #[serde(default)]
    deep_reads: Vec<LlmDeepPick>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LlmBriefsResponse {
    #[serde(default)]
    briefs: Vec<LlmBriefPick>,
}

fn build_offline_briefing(
    date: String,
    weekday: String,
    issue_number: i64,
    scanned_count: usize,
    newsletter_count: usize,
    profile_summary: String,
    scored: &[ScoredCandidate<'_>],
    profile: &BriefingFeedback,
) -> DailyBriefingPayload {
    let mut deep_reads: Vec<BriefingDeepItem> = Vec::new();
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut used_sources: HashSet<&str> = HashSet::new();
    let mut deep_topics: Vec<&Topics> = Vec::new();

    let deep_pool: Vec<&ScoredCandidate<'_>> =
        scored.iter().filter(|c| c.deep_eligible).collect();

    for c in &deep_pool {
        if deep_reads.len() >= 2 {
            break;
        }
        if used_sources.contains(source_key(c.article))
            || deep_topics.iter().any(|topic| cosine(&c.tokens, topic) >= SAME_TOPIC)
        {
            continue;
        }
        let slot_note = if deep_reads.is_empty() { "今日头条" } else { "核心深度" };
        let snippet = best_snippet(c.article, 150);
        let hook = if snippet.is_empty() {
            format!("来自 {} 的深度长文，建议留出 {} 分钟细品。", c.article.source_name, estimate_minutes(c.article))
        } else {
            snippet
        };
        let why = profile.reason(c.article, &c.tokens, &c.consensus_peers);
        let primary_title = display_title(c.article);
        let title_orig = original_foreign_title(c.article).filter(|o| o != &primary_title);
        deep_reads.push(BriefingDeepItem {
            id: c.article.id.clone(),
            title: primary_title,
            title_orig,
            source_id: c.article.source_id.clone(),
            source_name: c.article.source_name.clone(),
            tag: infer_tag(c.article),
            slot_note: slot_note.to_string(),
            minutes: estimate_minutes(c.article),
            hook,
            why,
            image: extract_editorial_image(c.article),
            is_read: c.article.is_read,
            is_external: c.is_external,
            published_ts: c.article.published_ts,
        });
        used_ids.insert(c.article.id.clone());
        used_sources.insert(source_key(c.article));
        deep_topics.push(&c.tokens);
    }

    if deep_reads.len() < 3 {
        let serendipity = deep_pool.iter().filter(|c| {
            !used_ids.contains(&c.article.id)
                && !deep_topics.iter().any(|topic| cosine(&c.tokens, topic) >= SAME_TOPIC)
        }).max_by(|a, b| {
            let score = |c: &ScoredCandidate<'_>| {
                let new_source = if used_sources.contains(source_key(c.article)) { 0.0 } else { 0.18 };
                c.score + new_source + (1.0 - c.affinity.clamp(0.0, 1.0)) * 0.12
            };
            score(a).total_cmp(&score(b))
        });

        if let Some(c) = serendipity {
            let snippet = best_snippet(c.article, 150);
            let primary_title = display_title(c.article);
            let title_orig = original_foreign_title(c.article).filter(|o| o != &primary_title);
            deep_reads.push(BriefingDeepItem {
                id: c.article.id.clone(),
                title: primary_title,
                title_orig,
                source_id: c.article.source_id.clone(),
                source_name: c.article.source_name.clone(),
                tag: infer_tag(c.article),
                slot_note: "跨界惊喜".to_string(),
                minutes: estimate_minutes(c.article),
                hook: if snippet.is_empty() {
                    format!("来自 {} 的跨界长文，适合换个视角阅读。", c.article.source_name)
                } else {
                    snippet
                },
                why: profile.reason(c.article, &c.tokens, &c.consensus_peers),
                image: extract_editorial_image(c.article),
                is_read: c.article.is_read,
                is_external: c.is_external,
                published_ts: c.article.published_ts,
            });
            used_ids.insert(c.article.id.clone());
            deep_topics.push(&c.tokens);
        }
    }

    let mut briefs: Vec<BriefingQuickItem> = Vec::new();
    let mut brief_vecs: Vec<HashMap<String, f64>> = Vec::new();

    for c in scored {
        if used_ids.contains(&c.article.id)
            || deep_topics.iter().any(|topic| cosine(&c.tokens, topic) >= SAME_TOPIC)
        {
            continue;
        }
        let mut merged_idx: Option<usize> = None;
        for (idx, bvec) in brief_vecs.iter().enumerate() {
            if cosine(&c.tokens, bvec) >= 0.36 {
                merged_idx = Some(idx);
                break;
            }
        }
        if let Some(idx) = merged_idx {
            let b = &mut briefs[idx];
            if !b.article_ids.contains(&c.article.id) {
                b.article_ids.push(c.article.id.clone());
                b.merged_count = b.article_ids.len();
                if b.image.is_none() {
                    b.image = extract_editorial_image(c.article);
                }
                if !b.sources.contains(&c.article.source_name) {
                    b.sources.push(c.article.source_name.clone());
                }
            }
            used_ids.insert(c.article.id.clone());
            continue;
        }

        if briefs.len() >= 10 {
            continue;
        }
        let primary_title = display_title(c.article);
        let headline_orig = original_foreign_title(c.article).filter(|o| o != &primary_title);
        let snippet = best_snippet(c.article, 180);
        let summary = if snippet.is_empty() {
            format!("来自 {} 的最新动态，点击展开可查看原文。", c.article.source_name)
        } else {
            snippet
        };
        briefs.push(BriefingQuickItem {
            id: c.article.id.clone(),
            article_ids: vec![c.article.id.clone()],
            group: classify_group(c.article).to_string(),
            headline: primary_title,
            headline_orig,
            summary,
            image: extract_editorial_image(c.article),
            sources: vec![c.article.source_name.clone()],
            merged_count: 1,
            is_read: c.article.is_read,
            is_external: c.is_external,
            published_ts: c.article.published_ts,
        });
        brief_vecs.push(c.tokens.clone());
        used_ids.insert(c.article.id.clone());
    }

    let headline = edition_title(deep_reads.iter().map(|d| d.tag.as_str()), !deep_reads.is_empty());
    DailyBriefingPayload {
        date,
        weekday,
        issue_number,
        headline,
        subhead: edition_intro(newsletter_count, deep_reads.len(), briefs.len()),
        scanned_count,
        newsletter_count,
        generated_by_ai: false,
        model_name: None,
        ai_error: None,
        profile_summary,
        deep_reads,
        briefs,
        hot_news: Vec::new(),
        available_dates: Vec::new(),
    }
}

fn current_hidden_articles(state: &SipState) -> Result<HashSet<String>> {
    let events = state.rss_read().briefing_events(chrono::Utc::now().timestamp_millis())?;
    Ok(hidden_articles(&effective_events(&events)))
}

fn hide_rejected_items(state: &SipState, payload: &mut DailyBriefingPayload) -> Result<bool> {
    let hidden = current_hidden_articles(state)?;
    if hidden.is_empty() {
        return Ok(false);
    }

    let mut changed = false;
    payload.deep_reads.retain(|item| {
        let keep = !hidden.contains(&item.id);
        changed |= !keep;
        keep
    });
    payload.briefs.retain_mut(|item| {
        let old_len = item.article_ids.len();
        item.article_ids.retain(|id| !hidden.contains(id));
        if old_len != item.article_ids.len() {
            changed = true;
            item.merged_count = item.article_ids.len();
        }
        if !hidden.contains(&item.id) {
            return true;
        }
        changed = true;
        let survivors: Vec<_> = item.article_ids.iter().filter_map(|id| {
            state.rss_read().get_article(id).ok().flatten().or_else(|| state.get_preview_article(id))
        }).collect();
        let Some(article) = survivors.first() else { return false };
        item.id.clone_from(&article.id);
        item.article_ids.sort_by_key(|id| id != &article.id);
        item.headline = display_title(&article);
        item.headline_orig = original_foreign_title(&article).filter(|original| original != &item.headline);
        item.summary = best_snippet(&article, 180);
        item.image = extract_editorial_image(&article);
        let mut seen = HashSet::new();
        item.sources = survivors.iter().filter(|a| seen.insert(a.source_name.as_str()))
            .map(|a| a.source_name.clone()).collect();
        item.is_external = article.origin == "newsletter_pool";
        item.published_ts = article.published_ts;
        true
    });
    payload.hot_news.retain(|item| {
        let keep = !hidden.contains(&item.id);
        changed |= !keep;
        keep
    });
    Ok(changed)
}

async fn cached_current_issue(
    state: &SipState,
    key: &str,
    raw: &str,
    mut payload: DailyBriefingPayload,
    translate: bool,
) -> Result<Value> {
    if !hide_rejected_items(state, &mut payload)? {
        return translation::cached(state, key, raw, payload, translate).await;
    }
    // 拒绝只影响当期展示。原稿、往期和 read_state 仍可回读。
    translation::fill(state, &mut payload, translate).await;
    translation::response(state, payload)
}

pub async fn get_daily_briefing(
    state: &SipState,
    force: bool,
    use_ai: bool,
    target_date: Option<&str>,
) -> Result<Value> {
    load_briefing(state, force, use_ai, target_date, true).await
}

// 首屏先返回本机已有的中文。后台精编、单独补译和命令行等到翻译完成。
pub(crate) async fn load_briefing(
    state: &SipState,
    force: bool,
    use_ai: bool,
    target_date: Option<&str>,
    translate: bool,
) -> Result<Value> {
    let now_local = Local::now();
    let today = now_local.format("%Y-%m-%d").to_string();
    let weekday = weekday_zh(&now_local);

    // Past-issue archive fast path: read directly from SQLite KV (supports v5/v4/v3 caches)
    if let Some(req_date) = target_date.filter(|d| !d.is_empty() && *d != today) {
        for prefix in ["daily_briefing_v5:", "daily_briefing_v4:", "daily_briefing_v3:"] {
            let key = format!("{prefix}{req_date}");
            // 解锁后再读取日期和已读记录。单连接模式不能重入同一把锁。
            let raw = state.rss_read().get_kv(&key);
            if let Some(raw) = raw {
                if let Ok(cached) = serde_json::from_str::<DailyBriefingPayload>(&raw) {
                    return translation::cached(state, &key, &raw, cached, translate).await;
                }
            }
        }
        return Err(anyhow::anyhow!("未找到 {req_date} 的往期简报"));
    }

    let cache_key = format!("daily_briefing_v5:{today}");

    let initial_issue = state.rss_read().get_kv(&cache_key);

    let cached_issue = |raw: Option<&str>, require_ai: bool| {
        serde_json::from_str::<DailyBriefingPayload>(raw?).ok()
            .filter(|issue| !issue.deep_reads.is_empty() || !issue.briefs.is_empty())
            .filter(|issue| !require_ai || issue.generated_by_ai)
    };
    if !force {
        if let Some(cached) = cached_issue(initial_issue.as_deref(), use_ai) {
            let has_external = cached.deep_reads.iter().any(|d| d.is_external)
                || cached.briefs.iter().any(|b| b.is_external);
            if has_external {
                let _ = load_public_newsletter_pool(state, false, None, None, &today).await;
            }
            return cached_current_issue(
                state, &cache_key, initial_issue.as_deref().unwrap_or_default(), cached, translate,
            ).await;
        }
    }

    // Single-flight deduplication for AI runs: if another task is already generating today's AI briefing,
    // wait for it to finish and reuse its cached output instead of running duplicate LLM calls.
    let _inflight_guard = if use_ai && !force {
        let existing_notify = {
            let mut map = INFLIGHT_AI.get_or_init(Default::default).lock().await;
            if let Some(n) = map.get(&cache_key) {
                Some(n.clone())
            } else {
                let n = Arc::new(tokio::sync::Notify::new());
                map.insert(cache_key.clone(), n.clone());
                None
            }
        };
        if let Some(notify) = existing_notify {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(36), notify.notified()).await;
            let updated = state.rss_read().get_kv(&cache_key);
            if let Some(cached) = cached_issue(updated.as_deref(), true) {
                return cached_current_issue(
                    state, &cache_key, updated.as_deref().unwrap_or_default(), cached, translate,
                ).await;
            }
            // Re-acquire slot if the prior run failed to produce AI output
            let mut map = INFLIGHT_AI.get_or_init(Default::default).lock().await;
            let n = Arc::new(tokio::sync::Notify::new());
            map.insert(cache_key.clone(), n.clone());
            Some(InflightGuard {
                key: cache_key.clone(),
                notify: n,
            })
        } else {
            let map = INFLIGHT_AI.get_or_init(Default::default).lock().await;
            map.get(&cache_key).cloned().map(|n| InflightGuard {
                key: cache_key.clone(),
                notify: n,
            })
        }
    } else {
        None
    };

    let issue_number = next_issue_number(state, &today);
    let now_ms = chrono::Utc::now().timestamp_millis();

    // 1. Gather local data via read-only pool + public overseas Newsletter consensus pool
    let _ = load_public_newsletter_pool(state, false, None, None, &today).await;
    let events = briefing_events(state, now_ms)?;
    let (mut local_articles, highlights, feed_count, memory_md) = {
        let db = state.rss_read();
        let arts = db.briefing_articles(450)?;
        let hls = db.list_highlights_limit(150).unwrap_or_default();
        let feeds = db.list_personal_feeds().map(|v| v.len()).unwrap_or(0);
        let mem = db.get_sip_settings().ai_memory_markdown;
        (arts, hls, feeds, mem)
    };

    // Hydrate body length for top local unread non-noise candidates
    {
        let db = state.rss_read();
        let mut hydrated = 0usize;
        for a in &mut local_articles {
            if hydrated >= 24 {
                break;
            }
            if !a.is_read && !is_blocked_noise(a) {
                if let Ok(Some(full)) = db.get_article(&a.id) {
                    a.content_html = full.content_html;
                    a.rewrite_body = full.rewrite_body;
                    a.translation_md = full.translation_md;
                    hydrated += 1;
                }
            }
        }
    }

    let mut profile = BriefingFeedback::from_local(&events, &local_articles, &memory_md, now_ms);
    let mut hl_count = 0;
    if let Ok(shelf_books) = state.book_db.lock().list_books() {
        for book in shelf_books.iter().filter(|book| {
            book.reading_seconds >= 30 || book.progress_fraction > 0.05
        }).take(40) {
            let topics = tokenize(&format!("{} {} {}", book.title, book.author, book.tags));
            add_topics(&mut profile.long, &topics, if book.progress_fraction > 0.05 { 1.8 } else { 0.9 });
        }
    }
    for hl in &highlights {
        if hl.source_kind == "article" && profile.hidden.contains(&hl.source_id) {
            continue;
        }
        hl_count += 1;
        let age_days = now_ms.saturating_sub(normalize_ts_ms(hl.created_at)).max(0) as f64 / DAY_MS as f64;
        let topics = tokenize(&format!("{} {} {}", hl.source_title, hl.quote_orig, hl.note));
        add_topics(&mut profile.long, &topics, 2.6 * (-age_days / 45.0).exp().max(0.25));
        if age_days <= 14.0 {
            add_topics(&mut profile.short, &topics, 3.0 * (-age_days / 4.0).exp());
        }
    }

    let (past_ids, past_title_vecs, ignored_sources) = collect_recently_published(state, &today);
    let mut public_nl_articles = load_public_newsletter_pool(
        state, use_ai, Some(&profile), Some(&ignored_sources), &today,
    ).await;
    let public_ids: Vec<_> = public_nl_articles.iter().map(|a| a.id.as_str()).collect();
    let public_read = state.rss_read().briefing_read_ids(&public_ids)?;
    public_nl_articles.retain(|a| !public_read.contains(&a.id));

    // 3. Merge high-signal local unread + profile-routed public sources, strictly deduplicating
    // against articles already published in the last 7 past issues so every issue feels genuinely new.
    let is_already_published = |a: &RssArticle| -> bool {
        if past_ids.contains(&a.id) {
            return true;
        }
        if !past_title_vecs.is_empty() {
            let tv = tokenize(&format!("{} {}", display_title(a), a.title));
            if past_title_vecs.iter().any(|pv| cosine(&tv, pv) >= 0.62) {
                return true;
            }
        }
        false
    };

    let mut combined: Vec<(RssArticle, bool)> = Vec::new();
    let mut deferred_repeats: Vec<(RssArticle, bool)> = Vec::new();
    let mut seen_links: HashSet<String> = HashSet::new();

    let past_articles = local_articles.iter().chain(&public_nl_articles)
        .filter(|a| a.is_read || profile.hidden.contains(&a.id));
    let hidden_links: HashSet<_> = past_articles.clone().filter_map(|a| {
        (!a.link.is_empty()).then_some(a.link.as_str())
    }).collect();
    let rejected_copies: HashSet<_> = past_articles.filter(|a| profile.hidden.contains(&a.id))
        .filter_map(article_copy_key).collect();
    let cutoff_7d = now_ms - 7 * DAY_MS;
    let local = local_articles.iter().map(|article| (article, false));
    let public = public_nl_articles.iter().map(|article| (article, true));
    // 同一链接优先保留本机订阅中的文章 ID 与阅读状态。
    for (a, is_external) in local.chain(public) {
        if a.is_read || profile.hidden.contains(&a.id)
            || article_copy_key(a).is_some_and(|key| rejected_copies.contains(&key))
            || is_blocked_noise(a)
        {
            continue;
        }
        if !is_external && normalize_ts_ms(a.published_ts) < cutoff_7d && combined.len() >= 25 {
            continue;
        }
        if !a.link.is_empty() && (hidden_links.contains(a.link.as_str()) || !seen_links.insert(a.link.clone())) {
            continue;
        }
        if is_already_published(a) {
            deferred_repeats.push((a.clone(), is_external));
        } else {
            combined.push((a.clone(), is_external));
        }
    }

    // Graceful floor: only backfill from deferred past items if fresh pool has < 10 articles
    if combined.len() < 10 {
        for item in deferred_repeats {
            if combined.len() >= 14 {
                break;
            }
            combined.push(item);
        }
    }

    let scanned_count = combined.len();
    let newsletter_sources: HashSet<String> = combined
        .iter()
        .filter(|(a, is_ext)| *is_ext || is_newsletter_source(a))
        .map(|(a, _)| a.source_name.clone())
        .collect();
    let newsletter_count = newsletter_sources.len();

    let profile_summary = format!(
        "{} 个通讯来源 · {} 个个人订阅 · {} 条近期划线",
        newsletter_count, feed_count, hl_count
    );

    // 4. Tokenize & compute cross-source consensus peers + final score
    let raw_tokens: Vec<HashMap<String, f64>> = combined
        .iter()
        .map(|(a, _)| article_topics(a))
        .collect();

    let mut scored: Vec<ScoredCandidate<'_>> = combined
        .iter()
        .enumerate()
        .map(|(idx, (a, is_ext))| {
            let tokens = raw_tokens[idx].clone();
            let mut consensus_peers: Vec<String> = Vec::new();
            for (j, (other, _)) in combined.iter().enumerate() {
                if j == idx || source_key(other) == source_key(a) {
                    continue;
                }
                if cosine(&tokens, &raw_tokens[j]) >= 0.34 {
                    if !consensus_peers.contains(&other.source_name) {
                        consensus_peers.push(other.source_name.clone());
                    }
                }
            }

            let is_nl = *is_ext || is_newsletter_source(a);
            let is_hn = is_hn_firehose(a);
            let affinity = profile.affinity(&tokens);
            let nl_boost = if is_nl { 0.32 } else if is_hn { -0.22 } else { 0.08 };
            let consensus_boost = (consensus_peers.len() as f64 * 0.13).min(0.39);
            let age_days = now_ms.saturating_sub(normalize_ts_ms(a.published_ts)).max(0) as f64 / DAY_MS as f64;
            let freshness = (-0.18 * age_days).exp();
            let deep_eligible = is_deep_read_eligible(a);
            let ignored_cnt = ignored_sources.get(&a.source_name).copied().unwrap_or(0);
            let impression_penalty = if ignored_cnt >= 2 {
                -((ignored_cnt as f64) * 0.12).min(0.42)
            } else {
                0.0
            };
            let score = nl_boost
                + consensus_boost
                + profile.preference_score(a, &tokens)
                + freshness * 0.18
                + impression_penalty;

            ScoredCandidate {
                article: a,
                tokens,
                score,
                affinity,
                is_newsletter: is_nl,
                is_external: *is_ext,
                deep_eligible,
                consensus_peers,
            }
        })
        .collect();

    scored.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));

    let mut offline_payload = build_offline_briefing(
        today.clone(),
        weekday.clone(),
        issue_number,
        scanned_count,
        newsletter_count,
        profile_summary.clone(),
        &scored,
        &profile,
    );

    // 5. AI Cross-Newsletter Editorial Synthesis + Bilingual Chinese Translation
    // Uses dedicated `briefingProvider`/`briefingModel` scenario config (falls back to chat/guide provider)
    let resolved_provider = if use_ai {
        resolve_briefing_provider(state)
    } else {
        None
    };

    let mut prefetched_og: HashMap<String, String> = HashMap::new();

    let final_payload = if let (Some(resolved), true) = (resolved_provider, !scored.is_empty()) {
        // Keep prompts ultra-compact and split into 2 parallel LLM lanes (Deep 3 + Briefs 10)
        // plus concurrent OG-image prefetching (Lane C) so total latency drops by ~2-3x.
        let mut deep_cands: Vec<&ScoredCandidate<'_>> = Vec::new();
        for candidate in scored.iter().filter(|c| c.deep_eligible) {
            if deep_cands.len() >= 10 {
                break;
            }
            if !deep_cands.iter().any(|existing| cosine(&candidate.tokens, &existing.tokens) >= SAME_TOPIC) {
                deep_cands.push(candidate);
            }
        }
        let deep_cand_ids: HashSet<&str> = deep_cands.iter().map(|c| c.article.id.as_str()).collect();
        let brief_cands: Vec<&ScoredCandidate<'_>> = scored
            .iter()
            .filter(|c| !deep_cand_ids.contains(c.article.id.as_str()))
            .take(20)
            .collect();

        let deep_list_str: String = deep_cands
            .iter()
            .map(|c| {
                let peers = if c.consensus_peers.is_empty() {
                    String::new()
                } else {
                    format!(" | 同主题来源:{}", c.consensus_peers.join(","))
                };
                format!(
                    "- id:{} | src:{} | nl:{} | mins:{}{} | title:{} | snip:{}",
                    c.article.id,
                    c.article.source_name,
                    if c.is_newsletter { "1" } else { "0" },
                    estimate_minutes(c.article),
                    peers,
                    display_title(c.article),
                    best_snippet(c.article, 120)
                )
            })
            .collect::<Vec<_>>()
            .join("\n");

        let brief_list_str: String = brief_cands
            .iter()
            .map(|c| {
                let peers = if c.consensus_peers.is_empty() {
                    String::new()
                } else {
                    format!(" | 同主题来源:{}", c.consensus_peers.join(","))
                };
                format!(
                    "- id:{} | src:{}{} | title:{} | snip:{}",
                    c.article.id,
                    c.article.source_name,
                    peers,
                    display_title(c.article),
                    best_snippet(c.article, 100)
                )
            })
            .collect::<Vec<_>>()
            .join("\n");

        let deep_system = "你是 Sip（细品）私人晨报主编——你懂技术与产品，更懂人性、审美与好故事。请从【必精读候选池】挑 3 篇不同源、真正让读者忍不住点开细读的深度长文，并拟定头版主题。\n\
编辑品味与要求：\n\
1. 只能用给定 id，绝不编造；title 必须精编为有画面感、自然克制的中文好标题（拒绝翻译腔与公关稿味，英文原题系统自动保留）。\n\
2. 遵循「熟悉 + 意外 = 惊喜」：候选已在本机按相关性排序，前 2 篇优先从靠前的不同主题中选择（slotNote 用「今日头条」「核心深度」或「一手实测」），优先挑有真实人物、反常识洞察或硬核实测的好文；第 3 篇为「跨界惊喜」位，打破信息茧房，带来耳目一新的视野或审美愉悦。\n\
3. 每篇含 2-4 字 tag、2 句内概括具体事实与阅读价值的中文 hook。不得推断用户特征或暗示多方证实。\n\
4. headline 为 14-22 字杂志感头版主题，subhead 为 1 句有温度的编辑导语。\n\
5. 只输出合法 JSON：{\"headline\":\"\",\"subhead\":\"\",\"deepReads\":[{\"id\":\"\",\"title\":\"\",\"tag\":\"\",\"slotNote\":\"\",\"hook\":\"\"}]}";

        let deep_prompt = format!("【必精读候选池】\n{}", deep_list_str);

        let briefs_system = "你是 Sip（细品）私人晨报编辑。从【速览候选池】挑最多 10 条有事实和新意的内容并合并同类事件。\n\
要求：\n\
1. 只能用给定 id，绝不编造；同一事件合并为 1 条并将所有相关 id 放入 articleIds。\n\
2. group 根据内容归纳为 2 至 6 个汉字的主题名。相同主题沿用同一组名。\n\
3. headline 为一句直给核心事实的中文标题，summary 为 2 句高密度中文摘要。\n\
4. 只输出合法 JSON：{\"briefs\":[{\"articleIds\":[\"\"],\"group\":\"\",\"headline\":\"\",\"summary\":\"\"}]}";

        let briefs_prompt = format!("【速览候选池】\n{}", brief_list_str);

        // Lane C candidates: prefetch OG covers concurrently with the 2 LLM lanes
        let og_targets: Vec<(String, String)> = deep_cands
            .iter()
            .filter(|c| extract_editorial_image(c.article).is_none() && !c.article.link.trim().is_empty())
            .take(5)
            .map(|c| (c.article.id.clone(), c.article.link.clone()))
            .collect();

        let sink_a = state.stream_sink(None);
        let sink_b = state.stream_sink(None);
        let now_ts = chrono::Utc::now().timestamp_millis();
        let req_a = format!("daily-briefing-deep:{now_ts}");
        let req_b = format!("daily-briefing-quick:{now_ts}");

        let lane_a = async {
            match tokio::time::timeout(
                std::time::Duration::from_secs(32),
                ops::llm_chat(
                    &state.subcast,
                    &req_a,
                    &resolved.provider,
                    deep_system,
                    &[llm::Message {
                        role: "user".to_string(),
                        content: deep_prompt,
                    }],
                    Some(1100),
                    None,
                    None,
                    &sink_a,
                ),
            )
            .await
            {
                Ok(inner) => inner,
                Err(_) => Err(anyhow::anyhow!("精读编排超时")),
            }
        };

        let lane_b = async {
            match tokio::time::timeout(
                std::time::Duration::from_secs(32),
                ops::llm_chat(
                    &state.subcast,
                    &req_b,
                    &resolved.provider,
                    briefs_system,
                    &[llm::Message {
                        role: "user".to_string(),
                        content: briefs_prompt,
                    }],
                    Some(1400),
                    None,
                    None,
                    &sink_b,
                ),
            )
            .await
            {
                Ok(inner) => inner,
                Err(_) => Err(anyhow::anyhow!("速览编排超时")),
            }
        };

        let lane_c = async {
            let http = crate::http_client::client();
            let mut handles = Vec::with_capacity(og_targets.len());
            for (id, url) in og_targets {
                let c = http.clone();
                handles.push(tokio::spawn(async move {
                    let img = fetch_og_image(&c, &url).await;
                    (id, img)
                }));
            }
            let mut map = HashMap::new();
            for h in handles {
                if let Ok((id, Some(img))) = h.await {
                    map.insert(id, img);
                }
            }
            map
        };

        let (res_a, res_b, og_map) = tokio::join!(lane_a, lane_b, lane_c);
        prefetched_og = og_map;

        let parsed_deep = res_a
            .as_ref()
            .ok()
            .and_then(|raw| serde_json::from_str::<LlmDeepResponse>(strip_json_fence(raw)).ok());
        let parsed_briefs = res_b
            .as_ref()
            .ok()
            .and_then(|raw| serde_json::from_str::<LlmBriefsResponse>(strip_json_fence(raw)).ok());

        if parsed_deep.is_some() || parsed_briefs.is_some() {
            let cand_map: HashMap<&str, &ScoredCandidate<'_>> = scored
                .iter()
                .map(|c| (c.article.id.as_str(), c))
                .collect();
            let brief_cand_ids: HashSet<&str> = brief_cands.iter().map(|c| c.article.id.as_str()).collect();

            let mut deep_reads: Vec<BriefingDeepItem> = Vec::new();
            let mut used_ids: HashSet<String> = HashSet::new();
            let mut used_sources = HashSet::new();
            let mut used_topics: Vec<&Topics> = Vec::new();

            let mut headline = offline_payload.headline.clone();
            let mut subhead = offline_payload.subhead.clone();

            if let Some(pd) = parsed_deep {
                if !pd.headline.trim().is_empty() {
                    headline = pd.headline.trim().to_string();
                }
                if !pd.subhead.trim().is_empty() {
                    subhead = pd.subhead.trim().to_string();
                }
                for pick in pd.deep_reads {
                    if deep_reads.len() >= 3 || used_ids.contains(&pick.id) {
                        continue;
                    }
                    if !deep_cand_ids.contains(pick.id.as_str()) {
                        continue;
                    }
                    if let Some(candidate) = cand_map.get(pick.id.as_str()) {
                        let a = candidate.article;
                        if used_topics.iter().any(|topic| cosine(&candidate.tokens, topic) >= SAME_TOPIC)
                            || !used_sources.insert(source_key(a))
                        {
                            continue;
                        }
                        let zh_title = if pick.title.trim().is_empty() {
                            display_title(a)
                        } else {
                            pick.title.trim().to_string()
                        };
                        let title_orig = original_foreign_title(a).filter(|o| o != &zh_title);
                        deep_reads.push(BriefingDeepItem {
                            id: a.id.clone(),
                            title: zh_title,
                            title_orig,
                            source_id: a.source_id.clone(),
                            source_name: a.source_name.clone(),
                            tag: if pick.tag.trim().is_empty() {
                                infer_tag(a)
                            } else {
                                pick.tag.trim().to_string()
                            },
                            slot_note: if pick.slot_note.trim().is_empty() {
                                if deep_reads.is_empty() { "今日头条".to_string() } else { "核心深度".to_string() }
                            } else {
                                pick.slot_note.trim().to_string()
                            },
                            minutes: estimate_minutes(a),
                            hook: if pick.hook.trim().is_empty() {
                                best_snippet(a, 150)
                            } else {
                                pick.hook.trim().to_string()
                            },
                            why: profile.reason(a, &candidate.tokens, &candidate.consensus_peers),
                            image: extract_editorial_image(a),
                            is_read: a.is_read,
                            is_external: candidate.is_external,
                            published_ts: a.published_ts,
                        });
                        used_ids.insert(a.id.clone());
                        used_topics.push(&candidate.tokens);
                    }
                }
            }

            let has_ai_deep = !deep_reads.is_empty();
            for fb in &offline_payload.deep_reads {
                if deep_reads.len() >= 3 {
                    break;
                }
                if !used_ids.contains(&fb.id) {
                    if let Some(candidate) = cand_map.get(fb.id.as_str()) {
                        if used_topics.iter().any(|topic| cosine(&candidate.tokens, topic) >= SAME_TOPIC) {
                            continue;
                        }
                        used_topics.push(&candidate.tokens);
                        deep_reads.push(fb.clone());
                        used_ids.insert(fb.id.clone());
                    }
                }
            }

            let mut briefs: Vec<BriefingQuickItem> = Vec::new();
            if let Some(pb) = parsed_briefs {
                for pick in pb.briefs {
                    if briefs.len() >= 10 {
                        break;
                    }
                    let mut valid_ids: Vec<String> = Vec::new();
                    let mut sources: Vec<String> = Vec::new();
                    let mut primary: Option<&ScoredCandidate<'_>> = None;
                    let mut cluster_image: Option<String> = None;

                    for aid in pick.article_ids {
                        if used_ids.contains(&aid) || !brief_cand_ids.contains(aid.as_str()) {
                            continue;
                        }
                        if let Some(&candidate) = cand_map.get(aid.as_str()) {
                            if used_topics.iter().any(|topic| cosine(&candidate.tokens, topic) >= SAME_TOPIC) {
                                continue;
                            }
                            let a = candidate.article;
                            if primary.is_none() {
                                primary = Some(candidate);
                            }
                            if cluster_image.is_none() {
                                cluster_image = extract_editorial_image(a);
                            }
                            valid_ids.push(a.id.clone());
                            if !sources.contains(&a.source_name) {
                                sources.push(a.source_name.clone());
                            }
                            used_ids.insert(a.id.clone());
                        }
                    }
                    if let Some(candidate) = primary {
                        let a = candidate.article;
                        used_topics.push(&candidate.tokens);
                        let merged_count = valid_ids.len();
                        let zh_headline = if pick.headline.trim().is_empty() {
                            display_title(a)
                        } else {
                            pick.headline.trim().to_string()
                        };
                        let headline_orig =
                            original_foreign_title(a).filter(|o| o != &zh_headline);
                        briefs.push(BriefingQuickItem {
                            id: a.id.clone(),
                            article_ids: valid_ids,
                            group: if !(2..=6).contains(&pick.group.trim().chars().count()) || pick.group.trim().contains(char::is_control) {
                                classify_group(a).to_string()
                            } else {
                                pick.group.trim().to_string()
                            },
                            headline: zh_headline,
                            headline_orig,
                            summary: if pick.summary.trim().is_empty() {
                                best_snippet(a, 180)
                            } else {
                                pick.summary.trim().to_string()
                            },
                            image: cluster_image,
                            sources,
                            merged_count,
                            is_read: a.is_read,
                            is_external: candidate.is_external,
                            published_ts: a.published_ts,
                        });
                    }
                }
            }

            let has_ai_items = has_ai_deep || !briefs.is_empty();
            for fb in &offline_payload.briefs {
                if briefs.len() >= 10 {
                    break;
                }
                if fb.article_ids.iter().any(|id| used_ids.contains(id)) {
                    continue;
                }
                if let Some(candidate) = cand_map.get(fb.id.as_str()) {
                    if used_topics.iter().any(|topic| cosine(&candidate.tokens, topic) >= SAME_TOPIC) {
                        continue;
                    }
                    used_topics.push(&candidate.tokens);
                    used_ids.extend(fb.article_ids.iter().cloned());
                    briefs.push(fb.clone());
                }
            }

            DailyBriefingPayload {
                date: today.clone(),
                weekday: weekday.clone(),
                issue_number,
                headline,
                subhead,
                scanned_count,
                newsletter_count,
                generated_by_ai: has_ai_items,
                model_name: has_ai_items.then(|| resolved.provider.model.clone()),
                ai_error: (!has_ai_items).then(|| "精编没有返回可用文章，已保留本地编排".into()),
                profile_summary: profile_summary.clone(),
                deep_reads,
                briefs,
                hot_news: Vec::new(),
                available_dates: Vec::new(),
            }
        } else {
            let err_msg = res_a
                .err()
                .or_else(|| res_b.err())
                .map(|e| format!("AI 精编暂不可用：{}", e))
                .unwrap_or_else(|| "AI 返回格式解析失败，已保留本地编排".to_string());
            offline_payload.ai_error = Some(err_msg);
            offline_payload
        }
    } else {
        offline_payload
    };

    let mut final_payload = final_payload;
    // Populate Section 03 "24 小时热点": up to 8 freshest unused items from the last 48h
    {
        let mut occupied: HashSet<String> = HashSet::new();
        for d in &final_payload.deep_reads {
            occupied.insert(d.id.clone());
        }
        for b in &final_payload.briefs {
            occupied.insert(b.id.clone());
            for aid in &b.article_ids {
                occupied.insert(aid.clone());
            }
        }
        let mut hot_cands: Vec<&ScoredCandidate<'_>> = scored
            .iter()
            .filter(|c| !occupied.contains(&c.article.id)
                && normalize_ts_ms(c.article.published_ts) >= now_ms - 2 * DAY_MS)
            .collect();
        // Sort by freshness (published_ts desc), breaking ties by consensus/score
        hot_cands.sort_by(|a, b| {
            normalize_ts_ms(b.article.published_ts)
                .cmp(&normalize_ts_ms(a.article.published_ts))
                .then_with(|| b.score.total_cmp(&a.score))
        });
        let mut hot_news: Vec<BriefingHotItem> = Vec::new();
        let mut hot_vecs: Vec<&Topics> = scored.iter()
            .filter(|c| occupied.contains(&c.article.id)).map(|c| &c.tokens).collect();
        for c in hot_cands {
            if hot_news.len() >= 8 {
                break;
            }
            if hot_vecs.iter().any(|v| cosine(&c.tokens, v) >= 0.45) {
                continue;
            }
            let primary_title = display_title(c.article);
            let headline_orig = original_foreign_title(c.article).filter(|o| o != &primary_title);
            hot_news.push(BriefingHotItem {
                id: c.article.id.clone(),
                headline: primary_title,
                headline_orig,
                source_name: c.article.source_name.clone(),
                published_ts: c.article.published_ts,
            });
            hot_vecs.push(&c.tokens);
        }
        final_payload.hot_news = hot_news;
    }

    // 模型不可用时保留读者正在看的同一期，避免登录过期导致每次进入都换一批文章。
    if use_ai && !force && !final_payload.generated_by_ai {
        if let Some(mut existing) = cached_issue(initial_issue.as_deref(), false) {
            existing.ai_error = final_payload.ai_error;
            final_payload = existing;
        }
    }
    translation::fill(state, &mut final_payload, translate).await;
    let link_map: HashMap<String, String> = combined
        .iter()
        .filter(|(a, _)| !a.link.trim().is_empty())
        .map(|(a, _)| (a.id.clone(), a.link.clone()))
        .collect();
    enrich_payload_images(state, &mut final_payload, &link_map, &prefetched_og, use_ai).await;

    {
        // 后台精编不能覆盖等待期间用户主动换过的文章。
        let db = state.rss_db.lock();
        let current = db.get_kv(&cache_key);
        let fresh = cached_issue(current.as_deref(), false)
            .filter(|entry| current != initial_issue && (initial_issue.is_some() || entry.generated_by_ai || !use_ai));
        if let Some(fresh) = fresh {
            final_payload = fresh;
        } else if !final_payload.deep_reads.is_empty() || !final_payload.briefs.is_empty() {
            db.set_kv(&cache_key, &serde_json::to_string(&final_payload)?)?;
        } else if let Some(saved) = cached_issue(db.get_kv(&cache_key).as_deref(), false) {
            final_payload = saved;
        }
    }
    hide_rejected_items(state, &mut final_payload)?;
    translation::response(state, final_payload)
}

pub fn mark_briefing_items_read(state: &SipState, ids: &[String], read: bool) -> Result<Value> {
    let count = state.rss_db.lock().mark_briefing_ids(ids, read)?;
    Ok(json!({ "ok": true, "count": count, "read": read }))
}

/// 只替换用户正在看的当期精读。往期、过期页面和候选不足不改变原版。
pub async fn replace_briefing_deep_item(
    state: &SipState,
    dismissed_id: &str,
    exclude_ids: &[String],
    issue_date: Option<&str>,
) -> Result<Value> {
    replace_briefing_deep_item_with_polish(state, dismissed_id, exclude_ids, issue_date, true).await
}

async fn replace_briefing_deep_item_with_polish(
    state: &SipState,
    dismissed_id: &str,
    exclude_ids: &[String],
    issue_date: Option<&str>,
    online: bool,
) -> Result<Value> {
    let today = Local::now().format("%Y-%m-%d").to_string();
    anyhow::ensure!(issue_date.is_none_or(|date| date == today), "往期简报保留原文，请先回到今天");
    let cache_key = format!("daily_briefing_v5:{today}");
    let cached_raw = state.rss_read().get_kv(&cache_key)
        .ok_or_else(|| anyhow::anyhow!("本期简报已更新，请重新打开"))?;
    let mut payload: DailyBriefingPayload = serde_json::from_str(&cached_raw)?;
    let slot = payload.deep_reads.iter().position(|d| d.id == dismissed_id)
        .ok_or_else(|| anyhow::anyhow!("本期内容已更新，请重新打开简报"))?;
    let old = payload.deep_reads[slot].clone();

    let mut blocked: HashSet<String> = exclude_ids.iter().cloned().collect();
    blocked.insert(dismissed_id.to_string());
    for d in &payload.deep_reads {
        blocked.insert(d.id.clone());
    }
    for b in &payload.briefs {
        blocked.insert(b.id.clone());
        for aid in &b.article_ids {
            blocked.insert(aid.clone());
        }
    }

    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut public_nl = load_public_newsletter_pool(state, false, None, None, &today).await;
    let public_ids: Vec<_> = public_nl.iter().map(|a| a.id.as_str()).collect();
    let public_read = state.rss_read().briefing_read_ids(&public_ids)?;
    public_nl.retain(|a| !public_read.contains(&a.id));
    let events = briefing_events(state, now_ms)?;
    let (local_articles, memory) = {
        let db = state.rss_read();
        (db.briefing_articles(350)?, db.get_sip_settings().ai_memory_markdown)
    };
    let mut profile = BriefingFeedback::from_local(&events, &local_articles, &memory, now_ms);
    let old_topics = tokenize(&format!("{} {} {}", old.title, old.title_orig.as_deref().unwrap_or(""), old.hook));
    add_topics(&mut profile.negative, &old_topics, 4.2);
    blocked.extend(profile.hidden.iter().cloned());
    blocked.extend(payload.hot_news.iter().map(|item| item.id.clone()));

    let mut active_topics: Vec<Topics> = payload.deep_reads.iter().map(|item| {
        tokenize(&format!("{} {} {}", item.title, item.title_orig.as_deref().unwrap_or(""), item.hook))
    }).collect();
    active_topics.extend(payload.briefs.iter().map(|item| {
        tokenize(&format!("{} {} {}", item.headline, item.headline_orig.as_deref().unwrap_or(""), item.summary))
    }));
    let active_sources: HashSet<_> = payload.deep_reads.iter().filter(|item| item.id != dismissed_id)
        .map(|item| if item.source_id.is_empty() { item.source_name.as_str() } else { item.source_id.as_str() })
        .collect();

    let mut candidates = Vec::new();
    {
        let db = state.rss_read();
        let excluded_articles = local_articles.iter().chain(&public_nl).filter(|a| blocked.contains(&a.id));
        let excluded_links: HashSet<_> = excluded_articles.clone().filter_map(|a| {
            (!a.link.is_empty()).then_some(a.link.as_str())
        }).collect();
        let excluded_copies: HashSet<_> = excluded_articles.filter_map(article_copy_key).collect();
        let mut hydrated = 0;
        for (article, is_external) in local_articles.iter().map(|a| (a, false))
            .chain(public_nl.iter().map(|a| (a, true)))
        {
            if article.is_read || blocked.contains(&article.id) || is_blocked_noise(article)
                || excluded_links.contains(article.link.as_str())
                || article_copy_key(article).is_some_and(|key| excluded_copies.contains(&key))
            {
                continue;
            }
            let mut candidate = article.clone();
            if !is_external && hydrated < 24 && !is_deep_read_eligible(&candidate) {
                hydrated += 1;
                if let Ok(Some(full)) = db.get_article(&article.id) {
                    candidate.content_html = full.content_html;
                    candidate.rewrite_body = full.rewrite_body;
                    candidate.translation_md = full.translation_md;
                }
            }
            if !is_deep_read_eligible(&candidate) {
                continue;
            }
            let topics = article_topics(&candidate);
            if active_topics.iter().any(|existing| cosine(&topics, existing) >= SAME_TOPIC) {
                continue;
            }
            let age_days = now_ms.saturating_sub(normalize_ts_ms(candidate.published_ts)).max(0) as f64 / DAY_MS as f64;
            let source_penalty = if active_sources.contains(source_key(&candidate)) { 0.24 } else { 0.0 };
            let score = profile.preference_score(&candidate, &topics)
                + (-0.18 * age_days).exp() * 0.18 - source_penalty;
            candidates.push((candidate, is_external, score));
        }
    }
    let picked = candidates.iter().max_by(|a, b| a.2.total_cmp(&b.2));

    let replacement = if let Some((art, is_ext, _)) = picked {
        let mut new_title = display_title(art);
        let title_orig = original_foreign_title(art);
        let mut new_tag = infer_tag(art);
        let mut new_hook = best_snippet(art, 150);
        let new_why = profile.reason(art, &article_topics(art), &[]);

        // Fast single-article AI polish & Chinese title translation using briefing scenario provider (12s cap)
        let resolved_provider = online.then(|| resolve_briefing_provider(state)).flatten();

        if let Some(resolved) = resolved_provider {
            let system = "你是 Sip（细品）晨报编辑。请把这篇候选长文精编为中文推荐卡，严格输出 JSON：{\"title\":\"自然精炼的中文标题\",\"tag\":\"2-4字标签\",\"hook\":\"2句以内中文读前钩子\"}，不要输出其他内容。";
            let prompt = format!(
                "来源：{}\n原标题：{}\n摘要：{}",
                art.source_name,
                display_title(art),
                best_snippet(art, 260)
            );
            let sink = state.stream_sink(None);
            let req_id = format!("briefing-replace:{}", chrono::Utc::now().timestamp_millis());
            if let Ok(Ok(raw)) = tokio::time::timeout(
                std::time::Duration::from_secs(12),
                ops::llm_chat(
                    &state.subcast,
                    &req_id,
                    &resolved.provider,
                    system,
                    &[llm::Message {
                        role: "user".to_string(),
                        content: prompt,
                    }],
                    Some(400),
                    None,
                    None,
                    &sink,
                ),
            )
            .await
            {
                if let Ok(v) = serde_json::from_str::<Value>(strip_json_fence(&raw)) {
                    if let Some(t) = v.get("title").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                        new_title = t.trim().to_string();
                    }
                    if let Some(t) = v.get("tag").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                        new_tag = t.trim().to_string();
                    }
                    if let Some(h) = v.get("hook").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                        new_hook = h.trim().to_string();
                    }
                }
            }
        }

        let slot_note = payload
            .deep_reads
            .iter()
            .find(|d| d.id == dismissed_id)
            .map(|d| d.slot_note.clone())
            .unwrap_or_else(|| "为你换入".to_string());

        let mut replacement_image = extract_editorial_image(art);
        if online && replacement_image.is_none() && !art.link.trim().is_empty() {
            let http = crate::http_client::client();
            replacement_image = fetch_og_image(&http, &art.link).await;
        }

        BriefingDeepItem {
            id: art.id.clone(),
            title: new_title.clone(),
            title_orig: title_orig.filter(|o| o != &new_title),
            source_id: art.source_id.clone(),
            source_name: art.source_name.clone(),
            tag: new_tag,
            slot_note,
            minutes: estimate_minutes(art),
            hook: if new_hook.is_empty() {
                format!("来自 {} 的深度长文。", art.source_name)
            } else {
                new_hook
            },
            why: new_why,
            image: replacement_image,
            is_read: art.is_read,
            is_external: *is_ext,
            published_ts: art.published_ts,
        }
    } else {
        anyhow::bail!("暂时没有其他合适的精读，已保留原文");
    };

    {
        let db = state.rss_db.lock();
        let raw = db.get_kv(&cache_key)
            .ok_or_else(|| anyhow::anyhow!("本期简报已更新，请重新打开"))?;
        if raw != cached_raw {
            let latest = serde_json::from_str(&raw)?;
            anyhow::ensure!(translation::same_selection(&payload, &latest), "本期内容已更新，请重新打开简报");
            payload = latest;
        }
        let latest_events = db.briefing_events(chrono::Utc::now().timestamp_millis())?;
        anyhow::ensure!(
            !hidden_articles(&effective_events(&latest_events)).contains(&replacement.id),
            "候选文章的偏好已更新，请重新换一篇",
        );
        payload.deep_reads[slot] = replacement;
        db.replace_briefing_issue(
            &cache_key, &raw, &serde_json::to_string(&payload)?, &old.id, &old.source_id,
            &format!("{} {}", old.title, old.title_orig.as_deref().unwrap_or("")),
        )?;
    }
    hide_rejected_items(state, &mut payload)?;
    translation::fill(state, &mut payload, false).await;
    translation::response(state, payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_article(id: &str, source: &str, title: &str, time: i64) -> RssArticle {
        RssArticle {
            id: id.into(), source_id: source.into(), source_name: format!("订阅 {source}"),
            origin: "personal".into(), title: title.into(), summary: title.repeat(35),
            published_ts: time, ..RssArticle::default()
        }
    }

    fn feedback(id: i64, article: &RssArticle, event_type: &str, value: f64, time: i64) -> BehaviorEvent {
        BehaviorEvent {
            id, item_id: article.id.clone(), item_kind: "article".into(),
            source_id: article.source_id.clone(), event_type: event_type.into(),
            meta_text: article.title.clone(), value, created_at: time,
        }
    }

    #[test]
    fn selection_reason_needs_an_actual_match_and_never_claims_verification() {
        let now = 1_800_000_000_000;
        let story = sample_article("request", "first", "深海珊瑚生态修复", now);
        let related = sample_article("related", "second", "深海珊瑚生态修复", now);
        let unrelated = sample_article("unrelated", "first", "陶瓷工艺与瓷窑考古", now);
        for (action, label) in [("more_like", "多看这类"), ("bookmark", "收藏")] {
            let events = [feedback(1, &story, action, 1., now)];
            let profile = BriefingFeedback::from_local(&events, &[], "", now);
            assert!(profile.reason(&related, &article_topics(&related), &[]).contains(label));
            let other = article_topics(&unrelated);
            assert!(profile.reason(&unrelated, &other, &[]).is_empty());
            assert_eq!(profile.reason(&unrelated, &other, &["艺术周刊".into()]), "「艺术周刊」也在关注这个话题。");
            if action == "more_like" {
                assert_eq!(profile.preference_score(&unrelated, &other), 0.);
            }
        }
    }

    #[test]
    fn a_read_flag_or_a_glance_alone_is_not_an_interest() {
        let now = 1_800_000_000_000;
        let mut story = sample_article("item", "same", "深海珊瑚生态修复", now);
        let sibling = sample_article("related", "same", "深海珊瑚生态修复", now);
        let topics = article_topics(&sibling);
        story.is_read = true;
        for events in [vec![], vec![
            feedback(1, &story, "open", 1., now),
            feedback(2, &story, "skip", 1., now),
        ]] {
            let profile = BriefingFeedback::from_local(&events, std::slice::from_ref(&story), "", now);
            assert_eq!(profile.preference_score(&sibling, &topics), 0.);
        }
        let events = [feedback(3, &story, "dwell", 90., now)];
        let profile = BriefingFeedback::from_local(&events, &[story], "", now);
        assert!(profile.preference_score(&sibling, &topics) > 0.25);
    }

    #[test]
    fn explicit_topic_and_temporary_source_choices_change_different_candidates() {
        let now = 1_800_000_000_000;
        let reject = sample_article("reject", "same", "深海潜水珊瑚", now);
        let related = sample_article("related", "other", "深海潜水珊瑚", now);
        let sibling = sample_article("sibling", "same", "相机镜头光学", now);
        let style = sample_article("style", "third", "俏皮口吻词卡", now);
        let memory = "## 关注领域
气候海平面
## 不想看
深海潜水珊瑚
## 伴读风格
俏皮口吻词卡";
        let base = BriefingFeedback::from_local(&[], &[], memory, now);
        let score = |profile: &BriefingFeedback, a: &RssArticle| profile.preference_score(a, &article_topics(a));
        assert!(score(&base, &related) < 0.0);
        assert_eq!(score(&base, &style), 0.0);

        let ignored = [feedback(1, &reject, "open", 1.0, now), feedback(2, &reject, "skip", 1.0, now)];
        let profile = BriefingFeedback::from_local(&ignored, &[], "", now);
        assert_eq!(score(&profile, &sibling), 0.0);

        let rejected = [feedback(1, &reject, "not_interested", 1.0, now)];
        let profile = BriefingFeedback::from_local(&rejected, &[], "", now);
        assert!(profile.hidden.contains(&reject.id));
        assert!(score(&profile, &related) < 0.0);
        assert_eq!(score(&profile, &sibling), 0.0);

        let muted = [feedback(1, &reject, "not_interested", 2.0, now)];
        let profile = BriefingFeedback::from_local(&muted, &[], "", now);
        assert!(!profile.hidden.contains(&reject.id));
        assert_eq!(score(&profile, &related), 0.0);
        assert!(score(&profile, &sibling) < 0.0);
        let expired = BriefingFeedback::from_local(&muted, &[], "", now + SOURCE_MUTE_MS);
        assert_eq!(score(&expired, &sibling), 0.0);

        for action in ["bookmark", "more_like"] {
            let liked = [feedback(1, &reject, "not_interested", 1.0, now),
                         feedback(2, &sibling, action, 1.0, now)];
            let profile = BriefingFeedback::from_local(&liked, &[], "", now);
            let adjacent = sample_article("light", "fourth", "相机镜头光学", now);
            assert!(score(&profile, &adjacent) > 0.25);
        }
        let toggled = [feedback(1, &reject, "not_interested", 1.0, now),
                       feedback(2, &reject, "more_like", 1.0, now)];
        assert!(!BriefingFeedback::from_local(&toggled, &[], "", now).hidden.contains(&reject.id));
    }

    #[test]
    fn cached_issue_reopen_hides_rejected_story_without_rewriting_issue_or_read_state() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        let now = chrono::Utc::now().timestamp_millis();
        let today = Local::now().format("%Y-%m-%d").to_string();
        let key = format!("daily_briefing_v5:{today}");
        let issue: DailyBriefingPayload = serde_json::from_value(json!({
            "date":today, "weekday":"周三", "issueNumber":8, "headline":"合成的中文标题", "subhead":"",
            "scannedCount":5, "newsletterCount":0, "generatedByAi":true, "profileSummary":"",
            "deepReads":[{"id":"kept","title":"古代陶瓷技术","sourceName":"中文期刊","sourceId":"feed",
                          "tag":"精读","slotNote":"头条","minutes":3,"hook":"陶瓷来历","why":"本周推荐",
                          "isRead":false,"publishedTs":now}],
            "briefs":[{"id":"hide","articleIds":["hide","sibling"],"group":"速览",
                       "headline":"原来一条新闻","summary":"原文摘要",
                       "sources":["另一订阅"],"mergedCount":2,"isRead":false,"publishedTs":now}],
            "hotNews":[{"id":"hide","headline":"原来一条新闻","sourceName":"中文期刊","publishedTs":now}]
        }))?;
        let raw = serde_json::to_string(&issue)?;
        {
            let mut db = state.rss_db.lock();
            db.upsert_articles(&[sample_article("sibling", "feed2", "珊瑚栖息地", now)])?;
            db.set_kv(&key, &raw)?;
            db.mark_briefing_ids(&["kept".into(), "hide".into()], true)?;
            db.record_behavior_event("hide", "article", "", "not_interested", 1.0, "原来一条新闻")?;
            db.record_behavior_event("kept", "article", "feed", "not_interested", 2.0, "来源")?;
        }
        let visible = state.rt.block_on(load_briefing(&state, false, false, None, false))?;
        assert_eq!(visible["deepReads"][0]["id"], "kept");
        assert_eq!(visible["deepReads"][0]["isRead"], true);
        assert_eq!(visible["briefs"][0]["articleIds"], json!(["sibling"]));
        assert_eq!(visible["briefs"][0]["headline"], "珊瑚栖息地");
        assert_eq!(visible["hotNews"], json!([]));
        let db = state.rss_read();
        assert_eq!(db.get_kv(&key).as_deref(), Some(raw.as_str()));
        assert!(db.briefing_read_ids(&["hide"])?.contains("hide"));
        Ok(())
    }

    #[test]
    fn later_reads_prevent_an_entire_source_being_penalized_by_a_cached_issue() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        let issue = json!({
            "date":"2026-12-18", "weekday":"周五","issueNumber":2, "headline":"本周", "subhead":"",
            "scannedCount":3, "newsletterCount":1, "generatedByAi":false, "profileSummary":"",
            "deepReads":[], "briefs":(["a","b"].map(|id|json!({
                "id":id, "articleIds":[id,format!("{id}-other")],"headline":"冬季观鸟","summary":"冬季","group":"自然",
                "sources":["鸟类观察"], "mergedCount":2,"isRead":false,"publishedTs":1
            })))
        });
        state.rss_db.lock().set_kv("daily_briefing_v5:2026-12-18", &issue.to_string())?;
        let ignored = || collect_recently_published(&state, "2026-12-19").2;
        assert_eq!(ignored().get("鸟类观察"), Some(&1));
        state.rss_db.lock().set_read("b-other", true)?;
        assert!(ignored().is_empty());
        Ok(())
    }

    #[test]
    fn offline_issue_does_not_fill_deep_and_quick_slots_with_one_story() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        let now = chrono::Utc::now().timestamp_millis();
        let articles = [
            sample_article("copy1", "a", "古代陶瓷烧制技术", now),
            sample_article("copy2", "b", "古代陶瓷烧制技术", now / 1000),
            sample_article("copy3", "c", "古代陶瓷烧制技术", now),
            sample_article("forest", "d", "热带雨林群落观测", now),
            sample_article("light", "a", "艺术摄影镜头光学", now / 1000),
            sample_article("reject", "a", "乐团演出场地预算", now),
        ];
        {
            let mut db = state.rss_db.lock();
            db.upsert_articles(&articles)?;
            db.record_behavior_event("reject", "article", "", "not_interested", 1.0, "乐团演出场地预算")?;
        }
        let result = state.rt.block_on(load_briefing(&state, true, false, None, false))?;
        let edition: DailyBriefingPayload = serde_json::from_value(result)?;
        let ids: Vec<_> = edition.deep_reads.iter().map(|d| d.id.as_str())
            .chain(edition.briefs.iter().flat_map(|b| b.article_ids.iter().map(String::as_str)))
            .chain(edition.hot_news.iter().map(|h| h.id.as_str())).collect();
        assert_eq!(ids.iter().filter(|id| id.starts_with("copy")).count(), 1);
        assert!(ids.contains(&"forest") && ids.contains(&"light"));
        assert!(!ids.contains(&"reject"));
        Ok(())
    }

    #[test]
    fn offline_replacements_reuse_preferences_and_keep_the_other_slot_and_read_progress() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        let now = chrono::Utc::now().timestamp_millis();
        let today = Local::now().format("%Y-%m-%d").to_string();
        let key = format!("daily_briefing_v5:{today}");
        let original = sample_article("old", "subscribed", "沿海气象卫星天气", now);
        let keep = sample_article("keep", "subscribed", "法庭档案研究公开", now);
        let rejected = sample_article("reject", "news", "铁路桥梁加固项目", now);
        let related_to_old = sample_article("twin", "news", "沿海气象卫星天气", now);
        let alternate = sample_article("alternate", "subscribed", "历史漆器保存工艺", now - 1000);
        let third = sample_article("third", "other", "山地植被复原计划", now - DAY_MS);
        let issue: DailyBriefingPayload = serde_json::from_value(json!({
            "date":today, "weekday":"周三", "issueNumber":8, "headline":"合成的中文标题", "subhead":"",
            "scannedCount":6,"newsletterCount":0,"generatedByAi":false,"profileSummary":"",
            "deepReads":[
                {"id":"old","title":original.title,"sourceName":original.source_name,"sourceId":original.source_id,
                 "tag":"精读","slotNote":"头条","minutes":3,"hook":original.summary,"why":"本周推荐",
                 "isRead":false,"publishedTs":now},
                {"id":"keep","title":keep.title,"sourceName":keep.source_name,"sourceId":keep.source_id,
                 "tag":"精读","slotNote":"核心","minutes":3,"hook":keep.summary,"why":"本周推荐",
                 "isRead":false,"publishedTs":now}
            ],
            "briefs":[]
        }))?;
        {
            let mut db = state.rss_db.lock();
            db.upsert_articles(&[original, keep, rejected, related_to_old, alternate, third])?;
            db.set_kv(&key, &serde_json::to_string(&issue)?)?;
            db.mark_briefing_ids(&["keep".into()], true)?;
            db.record_behavior_event("reject", "article", "", "not_interested", 1.0, "铁路建筑")?;
            db.record_behavior_event("alternate", "article", "", "more_like", 1.0, "历史漆器保存工艺")?;
        }
        let replaced = state.rt.block_on(replace_briefing_deep_item_with_polish(
            &state, "old", &[], Some(&today), false,
        ))?;
        assert_eq!(replaced["deepReads"][0]["id"], "alternate");
        assert_eq!(replaced["deepReads"][1]["id"], "keep");
        assert_eq!(replaced["deepReads"][1]["isRead"], true);
        let again = state.rt.block_on(replace_briefing_deep_item_with_polish(
            &state, "alternate", &[], Some(&today), false,
        ))?;
        assert_eq!(again["deepReads"][0]["id"], "third");
        let reopened = state.rt.block_on(load_briefing(&state, false, false, None, false))?;
        assert_eq!(reopened["deepReads"][0]["id"], "third");
        assert_eq!(reopened["deepReads"][1]["isRead"], true);
        Ok(())
    }

    #[test]
    fn masthead_uses_only_distinct_topics_and_actual_counts() {
        assert_eq!(edition_title(["深度精读"; 3].into_iter(), true), "本期精选");
        assert_eq!(edition_title(["GPU", "gpu ", " 开发 "].into_iter(), true), "GPU · 开发");
        assert_eq!(edition_title([].into_iter(), false), "本期速览");
        assert_eq!(edition_intro(0, 0, 7), "7 条速览");
    }

    #[test]
    fn editorial_image_filter_rejects_pixels_and_icons() {
        assert!(!is_valid_editorial_image_url("https://example.com/pixel.gif"));
        assert!(!is_valid_editorial_image_url("https://example.com/logo.svg"));
        assert!(!is_valid_editorial_image_url("https://www.gravatar.com/avatar/abc?s=48"));
        assert!(!is_valid_editorial_image_url("https://example.com/1x1.png"));
        assert!(is_valid_editorial_image_url(
            "https://substackcdn.com/image/fetch/w_1456,c_limit,f_auto/https%3A%2F%2Fsubstack-post-media.s3.amazonaws.com%2Fpublic%2Fimages%2Fhero.png"
        ));
    }

    #[test]
    fn html_extractor_skips_tiny_tracker_and_picks_hero() {
        let html = r#"
            <img src="https://track.example.com/open" width="1" height="1" />
            <img class="author-avatar" src="https://cdn.example.com/u/1.jpg" />
            <figure><img src="https://cdn.example.com/articles/hero.jpg?w=1200&amp;q=80" alt="Hero" /></figure>
        "#;
        assert_eq!(
            extract_best_image_from_html(html).as_deref(),
            Some("https://cdn.example.com/articles/hero.jpg?w=1200&q=80")
        );
    }

    #[test]
    fn markdown_and_og_image_extraction_work() {
        let md = "Intro text\n\n![cover](https://images.example.com/cover.webp)\n";
        assert_eq!(
            extract_best_image_from_markdown(md).as_deref(),
            Some("https://images.example.com/cover.webp")
        );

        let head = r#"
            <html><head>
            <meta property="og:image:width" content="1200" />
            <meta property="og:image" content="/assets/lead-photo.jpg" />
            </head></html>
        "#;
        assert_eq!(
            parse_og_image_from_html(head, "https://magazine.example.com/posts/ai-agents").as_deref(),
            Some("https://magazine.example.com/assets/lead-photo.jpg")
        );
    }

    #[test]
    fn offline_sections_follow_the_subject_of_the_article() {
        let section = |title| classify_group(&sample_article("item", "read", title, 0));
        assert_eq!(section("深海珊瑚生态修复"), "科学与自然");
        assert_eq!(section("摄影与电影中的留白"), "人文与艺术");
        assert_eq!(section("编写 Rust 命令行工具"), "工程与评测");
        assert_eq!(section("城市漫步地图"), "今日动态");
    }

    #[test]
    fn chinese_interests_select_english_sources_and_exploration_skips_muted_sources() {
        let mut profile = BriefingFeedback::from_local(&[], &[], "## 关注领域\n电影影评 摄影插画 天文物理", 0);
        for date in ["2026-12-18", "2026-12-19", "2026-12-20"] {
            let picked = select_profile_public_sources(&profile, &HashMap::new(), date);
            for desired in ["nl:rogerebert", "nl:itsnicethat", "nl:quanta"] {
                assert!(picked.iter().take(9).any(|s| s.id == desired), "{date}: {desired}");
            }
        }
        profile.muted.insert("nl:rogerebert".into());
        for day in 1..=31 {
            let date = format!("2026-12-{day:02}");
            let picked = select_profile_public_sources(&profile, &HashMap::new(), &date);
            assert_eq!(picked.len(), 12);
            assert!(picked.iter().all(|s| s.id != "nl:rogerebert"));
        }
    }

    #[test]
    fn profile_router_picks_12_unique_sources_and_respects_behavior_strength() {
        assert!(PUBLIC_NEWSLETTERS.len() >= 48);
        assert!(briefing_behavior_strength("highlight", 1.0) > briefing_behavior_strength("open", 1.0));
        assert!(briefing_behavior_strength("dwell", 300.0) > briefing_behavior_strength("dwell", 20.0));
        assert_eq!(briefing_behavior_strength("skip", 1.0), 0.0);

        let mut profile = BriefingFeedback::default();
        profile.short = tokenize("design typography photography cinema music culture");
        profile.long = tokenize("ai product indie startup psychology wealth");
        let picked = select_profile_public_sources(&profile, &HashMap::new(), "2026-12-17");
        assert_eq!(picked.len(), 12);
        let unique: HashSet<&str> = picked.iter().map(|s| s.id).collect();
        assert_eq!(unique.len(), 12);
    }
}
