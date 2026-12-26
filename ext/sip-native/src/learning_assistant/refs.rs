//! [INPUT]: 主动短聊按本机编号取资料。接收本轮知识库命中、工具回执、候选卡及最终回复 Markdown，复用本机音视频/书籍数据库与只读外部抓取。
//! [OUTPUT]: 旧消息兼容缺少记忆来源的格式。保存短聊片段和播放起点。产出 AssistantResourceRef（磁盘只存规范非回环地址）、RefLedger 本轮证据账本、hydrate_message(s)_for_client 读时动态水合，以及 enrich_external_refs 只读元数据补全（含持久化正负缓存）。
//! [POS]: 学习助理回复的媒体与书籍引用管线，零额外 Prompt 开销、零幻觉封面、重启后自动签发有效代理地址。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    AssistantMessage, AssistantPickCard, SipState, assistant_dir, atomic_write,
    links::{is_media_url, sip_open_link, sip_preview_link},
};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
    time::Duration,
};
use subcast_core::db;

const MAX_REFS_PER_MESSAGE: usize = 8;
const MAX_ENRICH_URLS_PER_CALL: usize = 4;
const MAX_CACHE_ENTRIES: usize = 300;
const POSITIVE_CACHE_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS: i64 = 60 * 60 * 1000;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantResourceRef {
    pub key: String,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub sip_link: String,
    pub platform: String,
    pub aspect: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_zh: Option<String>,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<i64>,
    #[serde(default)]
    pub progress: f64,
    #[serde(default)]
    pub is_external: bool,
    #[serde(default)]
    pub in_library: bool,
    #[serde(default)]
    pub playable_audio: bool,
    #[serde(default)]
    pub needs_enrich: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_excerpt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_start_sec: Option<u64>,
}

#[derive(Clone, Debug, Default)]
struct LedgerEntry {
    title: Option<String>,
    title_zh: Option<String>,
    subtitle: Option<String>,
    cover: Option<String>,
    duration_sec: Option<i64>,
}

impl LedgerEntry {
    fn merge_from(&mut self, other: LedgerEntry) {
        if self.title.is_none() {
            self.title = other.title;
        }
        if self.title_zh.is_none() {
            self.title_zh = other.title_zh;
        }
        if self.subtitle.is_none() {
            self.subtitle = other.subtitle;
        }
        if self.cover.is_none() {
            self.cover = other.cover;
        }
        if self.duration_sec.is_none() {
            self.duration_sec = other.duration_sec;
        }
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct RefLedger {
    entries: HashMap<String, LedgerEntry>,
}

fn non_empty(s: &str) -> Option<String> {
    let t = s.trim();
    if t.is_empty() {
        None
    } else {
        Some(t.to_string())
    }
}

fn is_loopback_url(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    matches!(
        host.to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "[::1]" | "::1" | "0.0.0.0"
    )
}

pub(super) fn original_url(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let parsed = reqwest::Url::parse(raw).ok()?;
    (matches!(parsed.scheme(), "http" | "https")
        && parsed.username().is_empty() && parsed.password().is_none()
        && !is_loopback_url(raw)).then(|| raw.to_owned())
}

/// Only allow remote non-loopback HTTP(S) cover URLs to be stored in ledger/cache/disk.
fn sanitize_storable_cover(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if !(s.starts_with("http://") || s.starts_with("https://")) {
        return None;
    }
    if is_loopback_url(s) {
        return None;
    }
    Some(s.to_string())
}

fn normalize_url_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Ok(mut parsed) = reqwest::Url::parse(trimmed) {
        parsed.set_fragment(None);
        let scheme = parsed.scheme().to_ascii_lowercase();
        let host = parsed
            .host_str()
            .unwrap_or("")
            .to_ascii_lowercase()
            .strip_prefix("www.")
            .unwrap_or(parsed.host_str().unwrap_or(""))
            .to_ascii_lowercase();
        let path = parsed.path().trim_end_matches('/');
        if let Some(q) = parsed.query() {
            return format!("{scheme}://{host}{path}?{q}");
        }
        return format!("{scheme}://{host}{path}");
    }
    trimmed.trim_end_matches('/').to_ascii_lowercase()
}

fn extract_str(map: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|k| map.get(*k).and_then(Value::as_str).and_then(non_empty))
}

fn extract_duration_sec(map: &serde_json::Map<String, Value>) -> Option<i64> {
    for k in ["durationSec", "duration_sec", "duration"] {
        if let Some(v) = map.get(k) {
            if let Some(n) = v.as_f64() {
                if n.is_finite() && n > 0.0 {
                    return Some(n.round() as i64);
                }
            } else if let Some(n) = v.as_i64() {
                if n > 0 {
                    return Some(n);
                }
            }
        }
    }
    None
}

impl RefLedger {
    fn insert(&mut self, key: String, entry: LedgerEntry) {
        self.entries
            .entry(key)
            .and_modify(|existing| existing.merge_from(entry.clone()))
            .or_insert(entry);
    }

    pub(super) fn record_brain_hits(&mut self, hits: &[Value]) {
        for h in hits {
            self.record_value(h, 0);
        }
    }

    pub(super) fn record_tool_output(&mut self, val: &Value) {
        self.record_value(val, 0);
    }

    pub(super) fn record_picks(&mut self, picks: &[AssistantPickCard]) {
        for p in picks {
            let entry = LedgerEntry {
                title: non_empty(&p.title),
                title_zh: p.title_zh.as_deref().and_then(non_empty),
                subtitle: non_empty(&p.source_name),
                cover: sanitize_storable_cover(p.cover.as_deref()),
                duration_sec: p.duration_sec.filter(|&d| d > 0),
            };
            if !p.is_external && !p.id.trim().is_empty() {
                let norm_kind = if p.kind == "episode" { "media" } else { p.kind.as_str() };
                if matches!(norm_kind, "media" | "book") {
                    self.insert(format!("{norm_kind}:{}", p.id.trim()), entry.clone());
                }
            }
            for u in [p.url.as_deref(), p.action_url.as_deref()] {
                if let Some(url) = u.map(str::trim).filter(|s| s.starts_with("http://") || s.starts_with("https://")) {
                    self.insert(format!("ext:{}", normalize_url_key(url)), entry.clone());
                }
            }
        }
    }

    fn record_value(&mut self, val: &Value, depth: usize) {
        if depth > 8 {
            return;
        }
        match val {
            Value::Array(items) => {
                for item in items {
                    self.record_value(item, depth + 1);
                }
            }
            Value::Object(map) => {
                for v in map.values() {
                    self.record_value(v, depth + 1);
                }
                let entry = LedgerEntry {
                    title: extract_str(map, &["title", "name"]),
                    title_zh: extract_str(map, &["titleZh"]),
                    subtitle: extract_str(map, &["showTitle", "sourceName", "author", "channel", "subtitle"]),
                    cover: sanitize_storable_cover(
                        extract_str(map, &["cover", "thumbnail", "image", "artwork", "coverUrl"])
                            .as_deref(),
                    ),
                    duration_sec: extract_duration_sec(map),
                };
                if entry.title.is_none() && entry.cover.is_none() && entry.duration_sec.is_none() {
                    return;
                }
                let kind = map
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                if matches!(kind.as_str(), "media" | "episode" | "book") {
                    if let Some(id) = extract_str(map, &["id"]) {
                        let norm_kind = if kind == "episode" { "media" } else { kind.as_str() };
                        self.insert(format!("{norm_kind}:{id}"), entry.clone());
                    }
                }
                for key in ["actionUrl", "url", "inputUrl", "link", "feedUrl"] {
                    if let Some(u) = map
                        .get(key)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                    {
                        self.insert(format!("ext:{}", normalize_url_key(u)), entry.clone());
                    }
                }
            }
            _ => {}
        }
    }

    fn get(&self, key: &str) -> Option<&LedgerEntry> {
        self.entries.get(key)
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedRefMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cover: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    duration_sec: Option<i64>,
    #[serde(default)]
    platform: String,
    #[serde(default)]
    aspect: String,
    #[serde(default)]
    ok: bool,
    #[serde(default)]
    fetched_at: i64,
}

fn cache_path(data_dir: &Path) -> std::path::PathBuf {
    assistant_dir(data_dir).join("ref_meta_cache.json")
}

fn load_cache(data_dir: &Path) -> HashMap<String, CachedRefMeta> {
    let Ok(raw) = fs::read_to_string(cache_path(data_dir)) else {
        return HashMap::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_cache(data_dir: &Path, mut map: HashMap<String, CachedRefMeta>) {
    if map.len() > MAX_CACHE_ENTRIES {
        let mut entries: Vec<(String, i64)> = map
            .iter()
            .map(|(k, v)| (k.clone(), v.fetched_at))
            .collect();
        entries.sort_by_key(|(_, ts)| *ts);
        let remove_count = map.len() - MAX_CACHE_ENTRIES;
        for (k, _) in entries.into_iter().take(remove_count) {
            map.remove(&k);
        }
    }
    if let Ok(body) = serde_json::to_string(&map) {
        let _ = atomic_write(&cache_path(data_dir), &body);
    }
}

fn cache_is_fresh(entry: &CachedRefMeta, now_ms: i64) -> bool {
    let ttl = if entry.ok {
        POSITIVE_CACHE_TTL_MS
    } else {
        NEGATIVE_CACHE_TTL_MS
    };
    now_ms.saturating_sub(entry.fetched_at) < ttl
}

pub(super) fn extract_youtube_video_id(raw_url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(raw_url.trim()).ok()?;
    let host = parsed
        .host_str()?
        .to_ascii_lowercase()
        .strip_prefix("www.")
        .unwrap_or(parsed.host_str()?.to_ascii_lowercase().as_str())
        .to_string();
    let is_valid_id = |id: &str| {
        let len = id.len();
        len == 11
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    if host == "youtu.be" {
        let seg = parsed.path().trim_matches('/').split('/').next()?;
        return is_valid_id(seg).then(|| seg.to_string());
    }
    if matches!(
        host.as_str(),
        "youtube.com" | "m.youtube.com" | "music.youtube.com" | "youtube-nocookie.com"
    ) {
        if let Some((_, v)) = parsed.query_pairs().find(|(k, _)| k == "v") {
            let id = v.trim();
            if is_valid_id(id) {
                return Some(id.to_string());
            }
        }
        let segs: Vec<&str> = parsed.path().split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() >= 2 && matches!(segs[0], "shorts" | "live" | "embed" | "v") {
            let id = segs[1];
            if is_valid_id(id) {
                return Some(id.to_string());
            }
        }
    }
    None
}

fn detect_platform_from_url(url: &str) -> (&'static str, &'static str) {
    let lower = url.to_ascii_lowercase();
    if lower.contains("xiaoyuzhoufm.com") || lower.contains("xyzcdn.net") {
        ("xiaoyuzhou", "square")
    } else if lower.contains("youtube.com") || lower.contains("youtu.be") {
        ("youtube", "video")
    } else if lower.contains("bilibili.com") || lower.contains("b23.tv") {
        ("bilibili", "video")
    } else if lower.contains("ted.com") {
        ("ted", "video")
    } else if lower.contains("podcasts.apple.com") {
        ("apple", "square")
    } else if lower.contains("open.spotify.com") {
        ("spotify", "square")
    } else {
        ("podcast", "square")
    }
}

fn detect_platform_for_episode(
    show_kind: &str,
    link: Option<&str>,
    feed_url: Option<&str>,
    has_video_id: bool,
) -> (&'static str, &'static str) {
    let kind_lower = show_kind.trim().to_ascii_lowercase();
    let link_lower = link.unwrap_or("").to_ascii_lowercase();
    let feed_lower = feed_url.unwrap_or("").to_ascii_lowercase();
    let platform = if kind_lower == "xiaoyuzhou"
        || link_lower.contains("xiaoyuzhoufm.com")
        || feed_lower.contains("xiaoyuzhoufm.com")
    {
        "xiaoyuzhou"
    } else if kind_lower == "youtube"
        || link_lower.contains("youtube.com")
        || link_lower.contains("youtu.be")
        || feed_lower.contains("youtube.com")
    {
        "youtube"
    } else if kind_lower == "bilibili"
        || link_lower.contains("bilibili.com")
        || feed_lower.contains("bilibili.com")
    {
        "bilibili"
    } else if kind_lower == "ted" || link_lower.contains("ted.com") || feed_lower.contains("ted.com")
    {
        "ted"
    } else if link_lower.contains("podcasts.apple.com") || feed_lower.contains("apple.com") {
        "apple"
    } else if link_lower.contains("open.spotify.com") {
        "spotify"
    } else {
        "podcast"
    };
    let aspect = if has_video_id || matches!(platform, "youtube" | "bilibili" | "ted") {
        "video"
    } else {
        "square"
    };
    (platform, aspect)
}

fn normalized_episode_progress(progress_sec: f64, duration_sec: Option<f64>) -> f64 {
    match duration_sec {
        Some(dur) if dur.is_finite() && dur > 0.0 => (progress_sec / dur).clamp(0.0, 1.0),
        _ => 0.0,
    }
}

fn clean_label(label: &str) -> String {
    let mut s = label.trim();
    loop {
        let next = if let Some(inner) = s.strip_prefix("**").and_then(|v| v.strip_suffix("**")) {
            inner.trim()
        } else if let Some(inner) = s.strip_prefix('*').and_then(|v| v.strip_suffix('*')) {
            inner.trim()
        } else if let Some(inner) = s.strip_prefix('`').and_then(|v| v.strip_suffix('`')) {
            inner.trim()
        } else {
            break;
        };
        s = next;
    }
    s.to_string()
}

/// Extract ordered `(href, label)` candidates from markdown, ignoring fenced code blocks and inline code.
fn collect_markdown_links(markdown: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut in_fence = false;
    let mut fence_char = '\0';
    let mut fence_len = 0usize;

    for line in markdown.lines() {
        let trimmed = line.trim_start();
        let fence_prefix = if trimmed.starts_with("```") {
            Some(('`', trimmed.bytes().take_while(|&b| b == b'`').count()))
        } else if trimmed.starts_with("~~~") {
            Some(('~', trimmed.bytes().take_while(|&b| b == b'~').count()))
        } else {
            None
        };
        if let Some((ch, len)) = fence_prefix {
            if !in_fence {
                in_fence = true;
                fence_char = ch;
                fence_len = len;
            } else if ch == fence_char && len >= fence_len && trimmed[len..].trim().is_empty() {
                in_fence = false;
                fence_char = '\0';
                fence_len = 0;
            }
            continue;
        }
        if in_fence {
            continue;
        }

        let bytes = line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            // Skip inline code spans
            if bytes[i] == b'`' && (i == 0 || bytes[i - 1] != b'\\') {
                let tick_start = i;
                while i < bytes.len() && bytes[i] == b'`' {
                    i += 1;
                }
                let tick_len = i - tick_start;
                let mut end = i;
                let mut closed = false;
                while end < bytes.len() {
                    if bytes[end] == b'`' {
                        let run_start = end;
                        while end < bytes.len() && bytes[end] == b'`' {
                            end += 1;
                        }
                        if end - run_start == tick_len {
                            i = end;
                            closed = true;
                            break;
                        }
                    } else {
                        end += 1;
                    }
                }
                if !closed {
                    break;
                }
                continue;
            }

            // Markdown link [label](dest)
            if bytes[i] == b'[' && (i == 0 || (bytes[i - 1] != b'\\' && bytes[i - 1] != b'!')) {
                let label_start = i + 1;
                let mut depth = 1usize;
                let mut j = label_start;
                while j < bytes.len() && depth > 0 {
                    if bytes[j] == b'\\' && j + 1 < bytes.len() {
                        j += 2;
                        continue;
                    }
                    if bytes[j] == b'[' {
                        depth += 1;
                    } else if bytes[j] == b']' {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                    j += 1;
                }
                if depth == 0 && j + 1 < bytes.len() && bytes[j + 1] == b'(' {
                    let label_end = j;
                    let dest_start = j + 2;
                    let mut paren_depth = 1usize;
                    let mut k = dest_start;
                    while k < bytes.len() && paren_depth > 0 {
                        if bytes[k] == b'\\' && k + 1 < bytes.len() {
                            k += 2;
                            continue;
                        }
                        if bytes[k] == b'(' {
                            paren_depth += 1;
                        } else if bytes[k] == b')' {
                            paren_depth -= 1;
                            if paren_depth == 0 {
                                break;
                            }
                        }
                        k += 1;
                    }
                    if paren_depth == 0 {
                        let label = clean_label(&line[label_start..label_end]);
                        let raw_dest = line[dest_start..k].trim();
                        let url_part = if let Some(after_lt) = raw_dest.strip_prefix('<') {
                            after_lt.find('>').map(|gt| &after_lt[..gt]).unwrap_or(raw_dest)
                        } else {
                            raw_dest
                                .find(char::is_whitespace)
                                .map(|ws| &raw_dest[..ws])
                                .unwrap_or(raw_dest)
                        };
                        let url = url_part.trim();
                        if !url.is_empty() {
                            out.push((url.to_string(), label));
                        }
                        i = k + 1;
                        continue;
                    }
                }
            }

            // Bare sip:// token
            if line[i..].starts_with("sip://") {
                let start = i;
                let rest = &line[start..];
                let end_rel = rest
                    .find(|c: char| {
                        c.is_whitespace()
                            || matches!(
                                c,
                                '<' | '>' | '"' | '\'' | '(' | ')' | '[' | ']' | '，' | '。' | '；' | '：' | '！' | '？' | '、' | '）' | '】' | '」' | '』' | '》'
                            )
                    })
                    .unwrap_or(rest.len());
                let token = rest[..end_rel].trim();
                if !token.is_empty() {
                    out.push((token.to_string(), String::new()));
                }
                i = start + end_rel.max(1);
                continue;
            }

            let ch = line[i..].chars().next().unwrap();
            i += ch.len_utf8();
        }
    }

    out
}

enum LinkTarget {
    LocalMedia { id: String, label: String },
    LocalBook { id: String, label: String },
    ExternalMedia { url: String, title: String },
}

fn parse_link_target(raw_href: &str, label: &str) -> Option<LinkTarget> {
    let href = raw_href.trim();
    if let Some(rest) = href.strip_prefix("sip://open/") {
        let (kind_raw, id_raw) = rest.split_once('/')?;
        let id = urlencoding::decode(id_raw).ok()?.trim().to_string();
        if id.is_empty() {
            return None;
        }
        return match kind_raw.to_ascii_lowercase().as_str() {
            "media" | "episode" => Some(LinkTarget::LocalMedia {
                id,
                label: label.trim().to_string(),
            }),
            "book" => Some(LinkTarget::LocalBook {
                id,
                label: label.trim().to_string(),
            }),
            _ => None,
        };
    }
    if let Some(rest) = href.strip_prefix("sip://preview/media?") {
        let fake = format!("http://sip.local/?{rest}");
        let parsed = reqwest::Url::parse(&fake).ok()?;
        let mut target_url = String::new();
        let mut target_title = label.trim().to_string();
        for (k, v) in parsed.query_pairs() {
            if k == "url" {
                target_url = v.trim().to_string();
            } else if k == "title" && !v.trim().is_empty() {
                target_title = v.trim().to_string();
            }
        }
        if target_url.starts_with("http://") || target_url.starts_with("https://") {
            return Some(LinkTarget::ExternalMedia {
                url: target_url,
                title: target_title,
            });
        }
        return None;
    }
    if (href.starts_with("http://") || href.starts_with("https://")) && is_media_url(href) {
        return Some(LinkTarget::ExternalMedia {
            url: href.to_string(),
            title: label.trim().to_string(),
        });
    }
    None
}

fn pick_dedup_sets(picks: &[AssistantPickCard]) -> (HashSet<String>, HashSet<String>) {
    let mut local_keys = HashSet::new();
    let mut ext_urls = HashSet::new();
    for p in picks {
        if !p.is_external && !p.id.trim().is_empty() {
            let norm_kind = if p.kind == "episode" { "media" } else { p.kind.as_str() };
            local_keys.insert(format!("{norm_kind}:{}", p.id.trim()));
        }
        for u in [p.url.as_deref(), p.action_url.as_deref()] {
            if let Some(url) = u.map(str::trim).filter(|s| s.starts_with("http://") || s.starts_with("https://")) {
                ext_urls.insert(normalize_url_key(url));
            }
        }
    }
    (local_keys, ext_urls)
}

pub(super) fn build_local_media_ref(
    state: &SipState,
    id: &str,
    label: &str,
    ledger: Option<&RefLedger>,
) -> Option<AssistantResourceRef> {
    let key = format!("media:{id}");
    let conn = state.subcast.db.lock();
    let ep_opt = db::get_episode_resolved(&conn, id).ok().flatten();
    if let Some(ep) = ep_opt {
        let show = db::get_show(&conn, &ep.show_id).ok().flatten();
        let show_kind = show.as_ref().map(|s| s.kind.as_str()).unwrap_or("");
        let feed_url = show.as_ref().map(|s| s.feed_url.as_str());
        let (platform, aspect) =
            detect_platform_for_episode(show_kind, ep.link.as_deref(), feed_url, ep.video_id.is_some());
        let cover = ep
            .cover
            .as_deref()
            .and_then(|c| sanitize_storable_cover(Some(c)))
            .or_else(|| {
                show.as_ref()
                    .and_then(|s| s.cover.as_deref())
                    .and_then(|c| sanitize_storable_cover(Some(c)))
            })
            .or_else(|| ledger.and_then(|l| l.get(&key)).and_then(|e| e.cover.clone()));
        let subtitle = show
            .as_ref()
            .map(|s| s.title.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| ep.show_title.as_deref().and_then(non_empty))
            .or_else(|| ledger.and_then(|l| l.get(&key)).and_then(|e| e.subtitle.clone()))
            .unwrap_or_default();
        let title = non_empty(&ep.title)
            .or_else(|| non_empty(label))
            .or_else(|| ledger.and_then(|l| l.get(&key)).and_then(|e| e.title.clone()))
            .unwrap_or_else(|| id.to_string());
        let title_zh = ledger.and_then(|l| l.get(&key)).and_then(|e| e.title_zh.clone());
        let duration_sec = ep.duration.filter(|&d| d.is_finite() && d > 0.0).map(|d| d.round() as i64);
        let progress = normalized_episode_progress(ep.progress, ep.duration);
        let playable_audio =
            ep.video_id.is_none() && ep.audio_url.as_deref().is_some_and(|s| !s.trim().is_empty());
        return Some(AssistantResourceRef {
            key,
            kind: "media".to_string(),
            id: Some(ep.id.clone()),
            url: ep.link.as_deref().and_then(original_url),
            sip_link: sip_open_link("media", &ep.id),
            platform: platform.to_string(),
            aspect: aspect.to_string(),
            title,
            title_zh,
            subtitle,
            cover,
            duration_sec,
            progress,
            is_external: false,
            in_library: true,
            playable_audio,
            needs_enrich: false,
            ..Default::default()
        });
    }
    drop(conn);
    // Fallback if missing from SQLite but recorded in this turn's ledger
    let entry = ledger.and_then(|l| l.get(&key))?;
    let title = entry.title.clone().or_else(|| non_empty(label))?;
    Some(AssistantResourceRef {
        key,
        kind: "media".to_string(),
        id: Some(id.to_string()),
        url: None,
        sip_link: sip_open_link("media", id),
        platform: "podcast".to_string(),
        aspect: "square".to_string(),
        title,
        title_zh: entry.title_zh.clone(),
        subtitle: entry.subtitle.clone().unwrap_or_default(),
        cover: entry.cover.clone(),
        duration_sec: entry.duration_sec,
        progress: 0.0,
        is_external: false,
        in_library: false,
        playable_audio: false,
        needs_enrich: false,
        ..Default::default()
    })
}

pub(super) fn build_local_book_ref(
    state: &SipState,
    id: &str,
    label: &str,
    ledger: Option<&RefLedger>,
) -> Option<AssistantResourceRef> {
    let key = format!("book:{id}");
    let book_opt = state.book_db.lock().get_book(id).ok().flatten();
    if let Some(book) = book_opt {
        let title = non_empty(&book.title)
            .or_else(|| non_empty(label))
            .unwrap_or_else(|| id.to_string());
        return Some(AssistantResourceRef {
            key: key.clone(),
            kind: "book".to_string(),
            id: Some(book.id.clone()),
            url: None,
            sip_link: sip_open_link("book", &book.id),
            platform: "book".to_string(),
            aspect: "book".to_string(),
            title,
            title_zh: ledger.and_then(|l| l.get(&key)).and_then(|e| e.title_zh.clone()),
            subtitle: book.author.trim().to_string(),
            // Never persist loopback /cover/ URL on disk; hydrate_message_for_client attaches it live.
            cover: None,
            duration_sec: None,
            progress: book.progress_fraction.clamp(0.0, 1.0),
            is_external: false,
            in_library: true,
            playable_audio: false,
            needs_enrich: false,
            ..Default::default()
        });
    }
    None
}

fn build_external_media_ref(
    url: &str,
    title_hint: &str,
    ledger: Option<&RefLedger>,
    cache: &HashMap<String, CachedRefMeta>,
    now_ms: i64,
) -> AssistantResourceRef {
    let norm = normalize_url_key(url);
    let key = format!("ext:{norm}");
    let (mut platform, mut aspect) = detect_platform_from_url(url);
    let ledger_entry = ledger.and_then(|l| l.get(&key));
    let cached = cache.get(&norm).filter(|c| cache_is_fresh(c, now_ms));

    let yt_cover = extract_youtube_video_id(url).map(|vid| {
        platform = "youtube";
        aspect = "video";
        format!("https://i.ytimg.com/vi/{vid}/mqdefault.jpg")
    });

    let cover = ledger_entry
        .and_then(|e| e.cover.clone())
        .or_else(|| cached.and_then(|c| sanitize_storable_cover(c.cover.as_deref())))
        .or(yt_cover);
    let title = non_empty(title_hint)
        .or_else(|| ledger_entry.and_then(|e| e.title.clone()))
        .or_else(|| cached.and_then(|c| c.title.clone()))
        .unwrap_or_else(|| url.to_string());
    let title_zh = ledger_entry.and_then(|e| e.title_zh.clone());
    let subtitle = ledger_entry
        .and_then(|e| e.subtitle.clone())
        .or_else(|| cached.and_then(|c| c.subtitle.clone()))
        .unwrap_or_default();
    let duration_sec = ledger_entry
        .and_then(|e| e.duration_sec)
        .or_else(|| cached.and_then(|c| c.duration_sec));
    let needs_enrich = cover.is_none() && cached.is_none_or(|c| c.ok && c.cover.is_none());

    AssistantResourceRef {
        key,
        kind: "media".to_string(),
        id: None,
        url: Some(url.to_string()),
        sip_link: sip_preview_link("media", url, &title),
        platform: platform.to_string(),
        aspect: aspect.to_string(),
        title,
        title_zh,
        subtitle,
        cover,
        duration_sec,
        progress: 0.0,
        is_external: true,
        in_library: false,
        playable_audio: false,
        needs_enrich,
        ..Default::default()
    }
}

pub(super) fn extract_refs_from_markdown(
    state: &SipState,
    markdown: &str,
    picks: &[AssistantPickCard],
    ledger: Option<&RefLedger>,
) -> Vec<AssistantResourceRef> {
    if !markdown.contains("sip://") && !markdown.contains("http://") && !markdown.contains("https://") {
        return Vec::new();
    }
    let (pick_locals, pick_urls) = pick_dedup_sets(picks);
    let cache = load_cache(&state.data_dir);
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for (raw_href, label) in collect_markdown_links(markdown) {
        if out.len() >= MAX_REFS_PER_MESSAGE {
            break;
        }
        let Some(target) = parse_link_target(&raw_href, &label) else {
            continue;
        };
        let item = match target {
            LinkTarget::LocalMedia { id, label } => {
                let k = format!("media:{id}");
                if pick_locals.contains(&k) || !seen.insert(k) {
                    continue;
                }
                build_local_media_ref(state, &id, &label, ledger)
            }
            LinkTarget::LocalBook { id, label } => {
                let k = format!("book:{id}");
                if pick_locals.contains(&k) || !seen.insert(k) {
                    continue;
                }
                build_local_book_ref(state, &id, &label, ledger)
            }
            LinkTarget::ExternalMedia { url, title } => {
                let norm = normalize_url_key(&url);
                let k = format!("ext:{norm}");
                if pick_urls.contains(&norm) || !seen.insert(k) {
                    continue;
                }
                Some(build_external_media_ref(&url, &title, ledger, &cache, now_ms))
            }
        };
        if let Some(r) = item {
            // Secondary dedup when a local episode also carries an external URL present in picks
            if let Some(u) = r.url.as_deref()
                && !r.is_external
                && pick_urls.contains(&normalize_url_key(u))
            {
                continue;
            }
            out.push(r);
        }
    }
    out
}

fn live_cover_url(state: &SipState, raw: &str) -> String {
    if (raw.starts_with("http://") || raw.starts_with("https://"))
        && !is_loopback_url(raw)
        && crate::book_server::allowed_proxy_referer(raw).is_some()
    {
        state.book_server.proxy_image_url(raw)
    } else {
        raw.to_string()
    }
}

fn hydrate_single_ref(state: &SipState, r: &mut AssistantResourceRef) {
    if r.kind == "media" && !r.is_external {
        if let Some(id) = r.id.as_deref() {
            let conn = state.subcast.db.lock();
            if let Ok(Some(ep)) = db::get_episode_resolved(&conn, id) {
                let show = db::get_show(&conn, &ep.show_id).ok().flatten();
                let show_kind = show.as_ref().map(|s| s.kind.as_str()).unwrap_or("");
                let feed_url = show.as_ref().map(|s| s.feed_url.as_str());
                let (platform, aspect) = detect_platform_for_episode(
                    show_kind,
                    ep.link.as_deref(),
                    feed_url,
                    ep.video_id.is_some(),
                );
                r.platform = platform.to_string();
                r.aspect = aspect.to_string();
                if let Some(t) = non_empty(&ep.title) {
                    r.title = t;
                }
                if let Some(st) = show
                    .as_ref()
                    .map(|s| s.title.trim())
                    .filter(|s| !s.is_empty())
                    .or_else(|| ep.show_title.as_deref().map(str::trim).filter(|s| !s.is_empty()))
                {
                    r.subtitle = st.to_string();
                }
                r.duration_sec = ep
                    .duration
                    .filter(|&d| d.is_finite() && d > 0.0)
                    .map(|d| d.round() as i64);
                r.progress = normalized_episode_progress(ep.progress, ep.duration);
                r.in_library = true;
                r.playable_audio = ep.video_id.is_none()
                    && ep
                        .audio_url
                        .as_deref()
                        .is_some_and(|s| !s.trim().is_empty());
                if r.url.is_none() {
                    r.url = ep.link.as_deref().and_then(original_url);
                }
                let raw_cover = ep
                    .cover
                    .as_deref()
                    .and_then(|c| sanitize_storable_cover(Some(c)))
                    .or_else(|| {
                        show.as_ref()
                            .and_then(|s| s.cover.as_deref())
                            .and_then(|c| sanitize_storable_cover(Some(c)))
                    })
                    .or_else(|| sanitize_storable_cover(r.cover.as_deref()));
                r.cover = raw_cover.map(|c| live_cover_url(state, &c));
                r.needs_enrich = false;
                return;
            }
            r.in_library = false;
            r.playable_audio = false;
        }
    } else if r.kind == "book" && !r.is_external {
        if let Some(id) = r.id.as_deref() {
            if let Ok(Some(book)) = state.book_db.lock().get_book(id) {
                if let Some(t) = non_empty(&book.title) {
                    r.title = t;
                }
                r.subtitle = book.author.trim().to_string();
                r.progress = book.progress_fraction.clamp(0.0, 1.0);
                r.in_library = true;
                r.cover = book
                    .cover_path
                    .as_deref()
                    .filter(|p| !p.trim().is_empty())
                    .map(|_| state.book_server.cover_url(&book.id));
                r.needs_enrich = false;
                return;
            }
            r.in_library = false;
            r.cover = None;
        }
    } else if matches!(r.kind.as_str(), "article" | "highlight") {
        let query = if r.kind == "article" {
            "SELECT 1 FROM articles WHERE id=?1"
        } else {
            "SELECT 1 FROM highlights WHERE id=?1 AND deleted_at IS NULL"
        };
        r.in_library = r.id.as_ref().is_some_and(|id| {
            state.rss_read().conn().query_row(query, [id], |_| Ok(())).is_ok()
        });
    } else if r.is_external {
        if let Some(u) = r.url.as_deref() {
            if r.cover.is_none()
                && let Some(vid) = extract_youtube_video_id(u)
            {
                r.platform = "youtube".to_string();
                r.aspect = "video".to_string();
                r.cover = Some(format!("https://i.ytimg.com/vi/{vid}/mqdefault.jpg"));
                r.needs_enrich = false;
            }
        }
    }

    if let Some(raw) = r.cover.clone() {
        if is_loopback_url(&raw) {
            r.cover = None;
        } else {
            r.cover = Some(live_cover_url(state, &raw));
        }
    }
}

fn hydrate_single_pick_cover(state: &SipState, p: &mut AssistantPickCard) {
    if !p.is_external && p.kind == "book" && !p.id.trim().is_empty() {
        if let Ok(Some(book)) = state.book_db.lock().get_book(&p.id) {
            p.cover = book
                .cover_path
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|_| state.book_server.cover_url(&book.id));
        }
        return;
    }
    if !p.is_external && (p.kind == "media" || p.kind == "episode") && !p.id.trim().is_empty() {
        if sanitize_storable_cover(p.cover.as_deref()).is_none() {
            let conn = state.subcast.db.lock();
            if let Ok(Some(ep)) = db::get_episode_resolved(&conn, &p.id) {
                let show = db::get_show(&conn, &ep.show_id).ok().flatten();
                p.cover = ep
                    .cover
                    .as_deref()
                    .and_then(|c| sanitize_storable_cover(Some(c)))
                    .or_else(|| {
                        show.as_ref()
                            .and_then(|s| s.cover.as_deref())
                            .and_then(|c| sanitize_storable_cover(Some(c)))
                    });
            }
        }
    }
    if let Some(raw) = p.cover.clone() {
        if is_loopback_url(&raw) {
            p.cover = None;
        } else {
            p.cover = Some(live_cover_url(state, &raw));
        }
    }
}

pub(super) fn hydrate_message_for_client(state: &SipState, msg: &AssistantMessage) -> AssistantMessage {
    let mut out = msg.clone();
    if out.role == "assistant" {
        if out.refs.is_empty()
            && (out.content.contains("sip://open/media/")
                || out.content.contains("sip://open/episode/")
                || out.content.contains("sip://open/book/")
                || out.content.contains("sip://preview/media?"))
        {
            out.refs = extract_refs_from_markdown(state, &out.content, &out.picks, None);
        }
        for r in &mut out.refs {
            hydrate_single_ref(state, r);
        }
        for p in &mut out.picks {
            hydrate_single_pick_cover(state, p);
        }
    }
    out
}

pub(super) fn hydrate_messages_for_client(
    state: &SipState,
    messages: &[AssistantMessage],
) -> Vec<AssistantMessage> {
    messages
        .iter()
        .map(|m| hydrate_message_for_client(state, m))
        .collect()
}

fn html_unescape(raw: &str) -> String {
    raw.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .trim()
        .to_string()
}

fn extract_meta_content(html: &str, attr_key: &str, attr_val: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let needle = format!("{attr_key}=\"{}\"", attr_val.to_ascii_lowercase());
    let needle_sq = format!("{attr_key}='{}'", attr_val.to_ascii_lowercase());
    let mut search_from = 0;
    while let Some(pos) = lower[search_from..].find("<meta") {
        let start = search_from + pos;
        let Some(end_rel) = lower[start..].find('>') else {
            break;
        };
        let end = start + end_rel;
        let tag_lower = &lower[start..=end];
        if tag_lower.contains(&needle) || tag_lower.contains(&needle_sq) {
            let tag_orig = &html[start..=end];
            if let Some(c_pos) = tag_lower.find("content=") {
                let after = &tag_orig[c_pos + "content=".len()..];
                let quote = after.chars().next()?;
                if quote == '"' || quote == '\'' {
                    let rest = &after[1..];
                    let val_end = rest.find(quote)?;
                    let decoded = html_unescape(&rest[..val_end]);
                    if !decoded.is_empty() {
                        return Some(decoded);
                    }
                }
            }
        }
        search_from = end + 1;
    }
    None
}

fn extract_html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open_end = start + lower[start..].find('>')? + 1;
    let close_start = open_end + lower[open_end..].find("</title>")?;
    let text = html_unescape(&html[open_end..close_start]);
    non_empty(&text)
}

async fn fetch_external_meta_readonly(state: &SipState, url: &str, now_ms: i64) -> CachedRefMeta {
    let (platform, aspect) = detect_platform_from_url(url);
    let mut meta = CachedRefMeta {
        platform: platform.to_string(),
        aspect: aspect.to_string(),
        fetched_at: now_ms,
        ..Default::default()
    };

    if platform == "youtube" {
        if let Some(vid) = extract_youtube_video_id(url) {
            meta.cover = Some(format!("https://i.ytimg.com/vi/{vid}/mqdefault.jpg"));
            meta.ok = true;
        }
        let oembed_url = format!(
            "https://www.youtube.com/oembed?url={}&format=json",
            urlencoding::encode(url)
        );
        if let Ok(Ok(resp)) = tokio::time::timeout(
            Duration::from_secs(4),
            state.http().get(&oembed_url).send(),
        )
        .await
            && resp.status().is_success()
            && let Ok(val) = resp.json::<Value>().await
        {
            meta.title = val.get("title").and_then(Value::as_str).and_then(non_empty);
            meta.subtitle = val
                .get("author_name")
                .and_then(Value::as_str)
                .and_then(non_empty);
            if let Some(thumb) = val.get("thumbnail_url").and_then(Value::as_str) {
                if let Some(clean) = sanitize_storable_cover(Some(thumb)) {
                    meta.cover = Some(clean);
                }
            }
            meta.ok = true;
        }
        return meta;
    }

    if platform == "bilibili" {
        if let Ok(Ok(val)) = tokio::time::timeout(
            Duration::from_secs(4),
            crate::bilibili::preview_media_input(state, url),
        )
        .await
        {
            let ep = val
                .get("episodes")
                .and_then(Value::as_array)
                .and_then(|a| a.first());
            let show = val.get("show");
            meta.title = ep
                .and_then(|e| e.get("title"))
                .or_else(|| show.and_then(|s| s.get("title")))
                .and_then(Value::as_str)
                .and_then(non_empty);
            meta.subtitle = show
                .and_then(|s| s.get("title"))
                .and_then(Value::as_str)
                .and_then(non_empty);
            meta.cover = sanitize_storable_cover(
                ep.and_then(|e| e.get("cover"))
                    .or_else(|| show.and_then(|s| s.get("cover")))
                    .and_then(Value::as_str),
            );
            meta.duration_sec = ep
                .and_then(|e| e.get("duration"))
                .and_then(Value::as_f64)
                .filter(|&d| d > 0.0)
                .map(|d| d.round() as i64);
            meta.ok = meta.cover.is_some() || meta.title.is_some();
            return meta;
        }
        return meta;
    }

    if platform == "ted" {
        if let Ok(Ok(val)) = tokio::time::timeout(
            Duration::from_secs(4),
            crate::ted::preview_media_input(state, url),
        )
        .await
        {
            let ep = val
                .get("episodes")
                .and_then(Value::as_array)
                .and_then(|a| a.first());
            let show = val.get("show");
            meta.title = ep
                .and_then(|e| e.get("title"))
                .or_else(|| show.and_then(|s| s.get("title")))
                .and_then(Value::as_str)
                .and_then(non_empty);
            meta.subtitle = show
                .and_then(|s| s.get("title"))
                .and_then(Value::as_str)
                .and_then(non_empty);
            meta.cover = sanitize_storable_cover(
                ep.and_then(|e| e.get("cover"))
                    .or_else(|| show.and_then(|s| s.get("cover")))
                    .and_then(Value::as_str),
            );
            meta.duration_sec = ep
                .and_then(|e| e.get("duration"))
                .and_then(Value::as_f64)
                .filter(|&d| d > 0.0)
                .map(|d| d.round() as i64);
            meta.ok = meta.cover.is_some() || meta.title.is_some();
            return meta;
        }
        return meta;
    }

    // Xiaoyuzhou / Apple Podcasts / Spotify / generic media page: strictly read-only HTML OG parse.
    let res = tokio::time::timeout(
        Duration::from_secs(4),
        state
            .http()
            .get(url)
            .header(
                "User-Agent",
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
            )
            .send(),
    )
    .await;
    let Ok(Ok(mut resp)) = res else {
        return meta;
    };
    if !resp.status().is_success() {
        return meta;
    }
    let mut buf = Vec::with_capacity(64 * 1024);
    let max_bytes = 256 * 1024;
    while buf.len() < max_bytes {
        match tokio::time::timeout(Duration::from_secs(3), resp.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                let remaining = max_bytes - buf.len();
                buf.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            }
            _ => break,
        }
    }
    let html = String::from_utf8_lossy(&buf);
    meta.cover = sanitize_storable_cover(
        extract_meta_content(&html, "property", "og:image")
            .or_else(|| extract_meta_content(&html, "name", "twitter:image"))
            .as_deref(),
    );
    meta.title = extract_meta_content(&html, "property", "og:title")
        .or_else(|| extract_html_title(&html));
    meta.subtitle = extract_meta_content(&html, "property", "og:site_name");
    meta.ok = meta.cover.is_some() || meta.title.is_some();
    meta
}

pub async fn enrich_external_refs(state: &SipState, payload: &Value) -> Result<Value> {
    let raw_urls: Vec<String> = payload
        .get("urls")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|u| (u.starts_with("http://") || u.starts_with("https://")) && is_media_url(u))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let mut seen = HashSet::new();
    let mut urls = Vec::new();
    for u in raw_urls {
        let norm = normalize_url_key(&u);
        if seen.insert(norm) {
            urls.push(u);
            if urls.len() >= MAX_ENRICH_URLS_PER_CALL {
                break;
            }
        }
    }

    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut cache = load_cache(&state.data_dir);
    let mut cache_dirty = false;
    let mut items = serde_json::Map::new();

    for url in urls {
        let norm = normalize_url_key(&url);
        let entry = if let Some(cached) = cache.get(&norm).filter(|c| cache_is_fresh(c, now_ms)) {
            cached.clone()
        } else {
            let fetched = fetch_external_meta_readonly(state, &url, now_ms).await;
            cache.insert(norm, fetched.clone());
            cache_dirty = true;
            fetched
        };

        let hydrated_cover = entry.cover.as_deref().map(|c| live_cover_url(state, c));
        items.insert(
            url,
            json!({
                "title": entry.title,
                "subtitle": entry.subtitle,
                "cover": hydrated_cover,
                "durationSec": entry.duration_sec,
                "platform": entry.platform,
                "aspect": entry.aspect,
            }),
        );
    }

    if cache_dirty {
        save_cache(&state.data_dir, cache);
    }

    Ok(json!({ "items": items }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_state::make_test_state;
    use subcast_core::model::{Episode, Show};

    #[test]
    fn ledger_records_tool_outputs_and_strips_loopback_covers() {
        let mut ledger = RefLedger::default();
        ledger.record_tool_output(&json!({
            "items": [
                {
                    "kind": "media",
                    "id": "ep-1",
                    "title": "Sample Ep",
                    "showTitle": "Sample Show",
                    "cover": "http://127.0.0.1:41234/img-proxy?url=foo",
                    "durationSec": 1800
                },
                {
                    "kind": "media",
                    "url": "https://www.xiaoyuzhoufm.com/episode/abc123/",
                    "title": "XYZ Ep",
                    "cover": "https://image.xyzcdn.net/cover.jpg",
                    "duration": 2400
                }
            ]
        }));
        let local = ledger.get("media:ep-1").unwrap();
        assert_eq!(local.title.as_deref(), Some("Sample Ep"));
        assert_eq!(local.cover, None);
        assert_eq!(local.duration_sec, Some(1800));

        let ext = ledger
            .get(&format!(
                "ext:{}",
                normalize_url_key("https://www.xiaoyuzhoufm.com/episode/abc123")
            ))
            .unwrap();
        assert_eq!(ext.cover.as_deref(), Some("https://image.xyzcdn.net/cover.jpg"));
        assert_eq!(ext.duration_sec, Some(2400));
    }

    #[test]
    fn youtube_url_derives_deterministic_thumbnail_and_video_aspect() {
        let url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s";
        let r = build_external_media_ref(url, "Test Video", None, &HashMap::new(), 1000);
        assert_eq!(r.platform, "youtube");
        assert_eq!(r.aspect, "video");
        assert_eq!(
            r.cover.as_deref(),
            Some("https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg")
        );
        assert!(!r.needs_enrich);
        assert!(!r.playable_audio);
    }

    #[test]
    fn local_episode_inherits_show_cover_and_normalizes_seconds_progress() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        {
            let mut conn = state.subcast.db.lock();
            db::upsert_show(
                &conn,
                &Show {
                    id: "show-xyz".into(),
                    kind: "xiaoyuzhou".into(),
                    title: "无人知晓".into(),
                    author: Some("孟岩".into()),
                    cover: Some("https://image.xyzcdn.net/show-cover.jpg".into()),
                    feed_url: "https://www.xiaoyuzhoufm.com/podcast/123".into(),
                    link: Some("https://www.xiaoyuzhoufm.com/podcast/123".into()),
                    description: None,
                    updated_at: 0,
                    unplayed: 1,
                    new_count: 1,
                },
            )?;
            db::upsert_episodes(
                &mut conn,
                &[Episode {
                    id: "ep-27".into(),
                    show_id: "show-xyz".into(),
                    guid: "g-27".into(),
                    title: "E27 厚望对话孟岩".into(),
                    duration: Some(3600.0),
                    audio_url: Some("https://media.xyzcdn.net/ep27.m4a".into()),
                    cover: None,
                    ..Default::default()
                }],
            )?;
            db::set_progress(&conn, "ep-27", 900.0)?;
        }

        let refs = extract_refs_from_markdown(
            &state,
            "推荐你听这期：\n- [E27 厚望对话孟岩](sip://open/media/ep-27)\n- `sip://open/media/ignored-in-code`",
            &[],
            None,
        );
        assert_eq!(refs.len(), 1);
        let r = &refs[0];
        assert_eq!(r.platform, "xiaoyuzhou");
        assert_eq!(r.aspect, "square");
        assert_eq!(r.subtitle, "无人知晓");
        assert_eq!(r.cover.as_deref(), Some("https://image.xyzcdn.net/show-cover.jpg"));
        assert!((r.progress - 0.25).abs() < 1e-6);
        assert_eq!(r.duration_sec, Some(3600));
        assert!(r.playable_audio);
        assert!(r.in_library);

        // Hydrated client message rewrites Xiaoyuzhou cover through live loopback proxy
        let msg = AssistantMessage {
            id: "a-1".into(),
            role: "assistant".into(),
            content: "推荐 [E27 厚望对话孟岩](sip://open/media/ep-27)".into(),
            created_at: 1,
            model: None,
            persona_id: None,
            persona_name: None,
            persona_avatar: None,
            kind: None,
            picks: Vec::new(),
            refs: Vec::new(),
            tool_calls: Vec::new(),
            memory_diff: None,
        memory_sources: None,
            unread: false,
        };
        let hydrated = hydrate_message_for_client(&state, &msg);
        assert_eq!(hydrated.refs.len(), 1);
        let cov = hydrated.refs[0].cover.as_deref().unwrap();
        assert!(cov.contains("/img-proxy?"), "expected proxied cover, got {cov}");
        Ok(())
    }

    #[test]
    fn dedup_excludes_items_already_in_picks() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let pick = AssistantPickCard {
            id: "ep-9".into(),
            kind: "media".into(),
            title: "Already Picked".into(),
            ..Default::default()
        };
        let refs = extract_refs_from_markdown(
            &state,
            "看 [Already Picked](sip://open/media/ep-9) 和 [YT](sip://preview/media?url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ&title=YT)",
            &[pick],
            None,
        );
        assert_eq!(refs.len(), 1);
        assert_eq!(refs[0].platform, "youtube");
        Ok(())
    }
}
