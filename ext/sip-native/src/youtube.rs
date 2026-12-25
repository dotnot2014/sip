/**
 * [INPUT]: depends on crate::http_client, crate::wk_cookies, crate::state::SipState, subcast_core::{asr, db, ops}, and serde_json
 * [OUTPUT]: exports YouTube authenticated search (channels & single videos), signed-in subscription channel list import (list_subscriptions), and the channel-page preview fallback used when the RSS feed is unavailable (preview_channel_fallback); browse parsing covers both legacy video renderers and the newer lockupViewModel cards
 * [POS]: Native YouTube discovery & account-import module in ext/sip-native, complementing subcast-core playback/transcription; also the non-RSS channel listing that keeps unsubscribed previews working during YouTube feed outages
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::http_client::client as shared_http_client;
use crate::state::SipState;
use crate::wk_cookies;
use anyhow::{Context, Result, anyhow};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use subcast_core::{asr, db, model::Episode, model::Show};

const YT_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

static RE_YT_INITIAL_DATA: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?s)\b(?:var\s+ytInitialData|window\[.ytInitialData.\])\s*=\s*(\{.*?\});\s*</script>")
        .expect("valid ytInitialData regex")
});

fn is_youtube_channel_id(id: &str) -> bool {
    id.starts_with("UC") && id.len() == 24
}

fn channel_feed_url(channel_id: &str) -> String {
    format!("https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}")
}

fn normalize_https(url: &str) -> String {
    let u = url.trim();
    if u.starts_with("//") {
        format!("https:{u}")
    } else {
        u.to_string()
    }
}

fn read_text(v: &Value) -> String {
    if let Some(s) = v["simpleText"].as_str() {
        return s.trim().to_string();
    }
    if let Some(runs) = v["runs"].as_array() {
        return runs
            .iter()
            .filter_map(|r| r["text"].as_str())
            .collect::<Vec<_>>()
            .join("")
            .trim()
            .to_string();
    }
    String::new()
}

fn parse_duration_text(raw: &str) -> Option<i64> {
    let parts: Vec<i64> = raw
        .trim()
        .split(':')
        .filter_map(|p| p.trim().parse::<i64>().ok())
        .collect();
    match parts.as_slice() {
        [m, s] => Some(m * 60 + s),
        [h, m, s] => Some(h * 3600 + m * 60 + s),
        [s] => Some(*s),
        _ => None,
    }
}

fn subscribed_yt_channel_ids(state: &SipState) -> HashSet<String> {
    let mut set = HashSet::new();
    for s in db::list_shows(&state.subcast.db.lock()).unwrap_or_default() {
        let u = s.feed_url.trim();
        if let Some(idx) = u.find("channel_id=") {
            let cid: String = u[idx + 11..]
                .chars()
                .take_while(|c| *c != '&' && *c != '#')
                .collect();
            if is_youtube_channel_id(&cid) {
                set.insert(cid);
            }
        }
        if let Some(idx) = u.find("playlist_id=UULF") {
            let tail: String = u[idx + 16..]
                .chars()
                .take_while(|c| *c != '&' && *c != '#')
                .collect();
            if tail.len() == 22 {
                set.insert(format!("UC{tail}"));
            }
        }
    }
    set
}

async fn fetch_yt_initial_data(url: &str, require_auth: bool) -> Result<Value> {
    let headless = crate::state::is_headless_cli_mode();
    let cookie = if headless {
        None
    } else {
        wk_cookies::extract_youtube_cookie_header()
    };
    if require_auth && cookie.is_none() {
        return Err(anyhow!("请先登录 YouTube 账号"));
    }

    let client = shared_http_client();
    let mut req = client
        .get(url)
        .header("User-Agent", YT_UA)
        .header("Accept-Language", "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7")
        .timeout(Duration::from_secs(15));
    if let Some(c) = cookie.as_deref() {
        req = req.header("Cookie", c);
    }

    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            let html = resp.text().await.unwrap_or_default();
            if let Some(cap) = RE_YT_INITIAL_DATA.captures(&html) {
                if let Ok(val) = serde_json::from_str::<Value>(&cap[1]) {
                    return Ok(val);
                }
            }
        }
    }

    if headless {
        return Err(anyhow!("YouTube 页面请求未返回 ytInitialData"));
    }

    // Fallback to offscreen WKWebView on macOS (reuses exact WebKit login session)
    if let Some(val) = wk_cookies::fetch_page_via_wkwebview(
        url,
        "window.ytInitialData ? JSON.stringify(window.ytInitialData) : ''",
        12_000,
    ) {
        if val.is_object() {
            return Ok(val);
        }
    }

    Err(anyhow!("未能读取 YouTube 页面数据，请确认代理连通或重新登录 YouTube"))
}

fn collect_channels(
    v: &Value,
    subscribed: &HashSet<String>,
    seen: &mut HashSet<String>,
    out: &mut Vec<Value>,
    max: usize,
) {
    if out.len() >= max {
        return;
    }
    match v {
        Value::Object(m) => {
            if let Some(c) = m.get("channelRenderer") {
                let cid = c["channelId"].as_str().unwrap_or("").trim();
                let title = read_text(&c["title"]);
                if is_youtube_channel_id(cid) && !title.is_empty() && seen.insert(cid.to_string()) {
                    let cover = c["thumbnail"]["thumbnails"]
                        .as_array()
                        .and_then(|arr| arr.last())
                        .and_then(|t| t["url"].as_str())
                        .map(normalize_https);
                    let handle = read_text(&c["subscriberCountText"]);
                    let sub_count = read_text(&c["videoCountText"]);
                    let desc = read_text(&c["descriptionSnippet"]);
                    let author = if !handle.is_empty() && !sub_count.is_empty() && handle != sub_count {
                        format!("{handle} · {sub_count}")
                    } else if !handle.is_empty() {
                        handle
                    } else if !sub_count.is_empty() {
                        sub_count
                    } else {
                        "YouTube".to_string()
                    };
                    out.push(json!({
                        "kind": "channel",
                        "id": cid,
                        "title": title,
                        "author": author,
                        "intro": desc,
                        "cover": cover,
                        "feedUrl": channel_feed_url(cid),
                        "source": "youtube",
                        "isVideo": true,
                        "subscribed": subscribed.contains(cid),
                    }));
                }
                return;
            }
            for child in m.values() {
                collect_channels(child, subscribed, seen, out, max);
            }
        }
        Value::Array(arr) => {
            for child in arr {
                collect_channels(child, subscribed, seen, out, max);
            }
        }
        _ => {}
    }
}

fn collect_videos(v: &Value, seen: &mut HashSet<String>, out: &mut Vec<Value>, max: usize) {
    if out.len() >= max {
        return;
    }
    match v {
        Value::Object(m) => {
            if let Some(vr) = m.get("videoRenderer") {
                let vid = vr["videoId"].as_str().unwrap_or("").trim();
                let title = read_text(&vr["title"]);
                if vid.len() == 11 && !title.is_empty() && seen.insert(vid.to_string()) {
                    let author = read_text(&vr["ownerText"]);
                    let author_cid = vr["ownerText"]["runs"][0]["navigationEndpoint"]["browseEndpoint"]["browseId"]
                        .as_str()
                        .filter(|id| is_youtube_channel_id(id));
                    let author_url = author_cid.map(channel_feed_url);
                    let len_text = read_text(&vr["lengthText"]);
                    let dur_sec = parse_duration_text(&len_text);
                    let views_text = read_text(&vr["shortViewCountText"]);
                    let pub_text = read_text(&vr["publishedTimeText"]);
                    let snippet = read_text(&vr["detailedMetadataSnippets"][0]["snippetText"]);
                    let cover = vr["thumbnail"]["thumbnails"]
                        .as_array()
                        .and_then(|arr| arr.last())
                        .and_then(|t| t["url"].as_str())
                        .map(normalize_https)
                        .or_else(|| Some(format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg")));
                    let meta_parts: Vec<&str> = [views_text.as_str(), pub_text.as_str()]
                        .into_iter()
                        .filter(|s| !s.is_empty())
                        .collect();
                    let intro = if !snippet.is_empty() {
                        snippet
                    } else {
                        meta_parts.join(" · ")
                    };
                    out.push(json!({
                        "kind": "video",
                        "videoId": vid,
                        "title": title,
                        "author": if author.is_empty() { "YouTube".to_string() } else { author },
                        "authorUrl": author_url,
                        "intro": intro,
                        "cover": cover,
                        "feedUrl": format!("https://www.youtube.com/watch?v={vid}"),
                        "duration": dur_sec,
                        "viewsText": views_text,
                        "publishedText": pub_text,
                        "source": "youtube",
                        "isVideo": true,
                        "subscribed": false,
                    }));
                }
                return;
            }
            for child in m.values() {
                collect_videos(child, seen, out, max);
            }
        }
        Value::Array(arr) => {
            for child in arr {
                collect_videos(child, seen, out, max);
            }
        }
        _ => {}
    }
}

pub async fn search(state: &SipState, query: &str, mode: &str, limit: usize) -> Result<Value> {
    let q = query.trim();
    let signed_in = if crate::state::is_headless_cli_mode() {
        false
    } else {
        wk_cookies::youtube_signed_in()
    };
    if q.is_empty() {
        return Ok(json!({ "results": [], "signedIn": signed_in }));
    }
    let max_items = limit.clamp(1, 24);
    let sp = if mode == "video" {
        "EgIQAQ%253D%253D"
    } else {
        "EgIQAg%253D%253D"
    };
    let url = format!(
        "https://www.youtube.com/results?search_query={}&sp={sp}",
        urlencoding::encode(q)
    );
    let data = fetch_yt_initial_data(&url, false).await?;
    let mut results = Vec::new();
    let mut seen = HashSet::new();
    if mode == "video" {
        collect_videos(&data, &mut seen, &mut results, max_items);
    } else {
        let subscribed = subscribed_yt_channel_ids(state);
        collect_channels(&data, &subscribed, &mut seen, &mut results, max_items);
    }
    Ok(json!({
        "results": results,
        "signedIn": signed_in,
    }))
}

pub async fn list_subscriptions(state: &SipState) -> Result<Value> {
    if !wk_cookies::youtube_signed_in() {
        return Err(anyhow!("请先登录 YouTube 账号后再导入订阅频道"));
    }
    let data = fetch_yt_initial_data("https://www.youtube.com/feed/channels", true)
        .await
        .context("拉取 YouTube 订阅列表失败")?;
    let subscribed = subscribed_yt_channel_ids(state);
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    collect_channels(&data, &subscribed, &mut seen, &mut items, 200);
    Ok(json!({
        "items": items,
        "total": items.len(),
    }))
}

// ---- Dual-Track YouTube Channel History Loader ------------------------------------------------

const YT_HISTORY_BLOB_KIND: &str = "yt-history-state";
const YT_HISTORY_MAX_TOTAL: usize = 5000;

static RE_INNERTUBE_API_KEY: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#""INNERTUBE_API_KEY"\s*:\s*"([^"]+)""#).expect("valid api key regex"));
static RE_INNERTUBE_CLIENT_VER: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#""INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)""#).expect("valid client ver regex")
});
static RE_REL_EN: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?i)(\d+)\s*(second|minute|hour|day|week|month|year)s?\s*ago")
        .expect("valid en rel regex")
});
static RE_REL_ZH: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(\d+)\s*(秒|分钟|小时|天|日|周|星期|个月|月|年)前").expect("valid zh rel regex")
});

static HISTORY_CANCEL_TOKENS: Lazy<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static HISTORY_SHOW_LOCKS: Lazy<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

fn show_history_lock(show_id: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut map = HISTORY_SHOW_LOCKS.lock();
    map.retain(|_, l| Arc::strong_count(l) > 1);
    map.entry(show_id.to_string()).or_default().clone()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum YtHistoryTarget {
    Channel {
        channel_id: String,
        videos_url: String,
        fallback_playlist_url: Option<String>,
    },
    Playlist {
        playlist_id: String,
        url: String,
    },
}

impl YtHistoryTarget {
    fn primary_url(&self) -> &str {
        match self {
            Self::Channel { videos_url, .. } => videos_url,
            Self::Playlist { url, .. } => url,
        }
    }

    fn ytdlp_targets(&self) -> Vec<String> {
        match self {
            Self::Channel {
                videos_url,
                fallback_playlist_url,
                ..
            } => {
                let mut out = Vec::new();
                if let Some(pl) = fallback_playlist_url {
                    out.push(pl.clone());
                }
                out.push(videos_url.clone());
                out
            }
            Self::Playlist { url, .. } => vec![url.clone()],
        }
    }
}

pub fn extract_youtube_target(feed_url: &str) -> Option<YtHistoryTarget> {
    let trimmed = feed_url.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(parsed) = reqwest::Url::parse(trimmed) {
        let host = parsed.host_str().unwrap_or("");
        if host != "youtube.com" && !host.ends_with(".youtube.com") {
            return None;
        }
        let mut playlist_id: Option<String> = None;
        let mut channel_id: Option<String> = None;
        for (k, v) in parsed.query_pairs() {
            let val = v.trim();
            if val.is_empty() {
                continue;
            }
            if k == "playlist_id" || k == "list" {
                playlist_id = Some(val.to_string());
            } else if k == "channel_id" {
                channel_id = Some(val.to_string());
            }
        }
        if let Some(pid) = playlist_id {
            if let Some(rest) = pid.strip_prefix("UULF") {
                if rest.len() == 22 {
                    let cid = format!("UC{rest}");
                    return Some(YtHistoryTarget::Channel {
                        videos_url: format!("https://www.youtube.com/channel/{cid}/videos"),
                        fallback_playlist_url: Some(format!(
                            "https://www.youtube.com/playlist?list={pid}"
                        )),
                        channel_id: cid,
                    });
                }
            }
            if let Some(rest) = pid.strip_prefix("UU") {
                if rest.len() == 22 {
                    let cid = format!("UC{rest}");
                    return Some(YtHistoryTarget::Channel {
                        videos_url: format!("https://www.youtube.com/channel/{cid}/videos"),
                        fallback_playlist_url: Some(format!(
                            "https://www.youtube.com/playlist?list={pid}"
                        )),
                        channel_id: cid,
                    });
                }
            }
            return Some(YtHistoryTarget::Playlist {
                url: format!("https://www.youtube.com/playlist?list={pid}"),
                playlist_id: pid,
            });
        }
        if let Some(cid) = channel_id {
            if is_youtube_channel_id(&cid) {
                let fallback_pl = cid
                    .strip_prefix("UC")
                    .map(|r| format!("https://www.youtube.com/playlist?list=UULF{r}"));
                return Some(YtHistoryTarget::Channel {
                    videos_url: format!("https://www.youtube.com/channel/{cid}/videos"),
                    fallback_playlist_url: fallback_pl,
                    channel_id: cid,
                });
            }
        }
        if let Some(rest) = parsed.path().strip_prefix("/channel/") {
            let cid = rest.split('/').next().unwrap_or("").trim();
            if is_youtube_channel_id(cid) {
                let fallback_pl = cid
                    .strip_prefix("UC")
                    .map(|r| format!("https://www.youtube.com/playlist?list=UULF{r}"));
                return Some(YtHistoryTarget::Channel {
                    videos_url: format!("https://www.youtube.com/channel/{cid}/videos"),
                    fallback_playlist_url: fallback_pl,
                    channel_id: cid.to_string(),
                });
            }
        }
    }
    None
}

pub fn is_youtube_history_show(show: &Show) -> bool {
    show.kind == "youtube" && extract_youtube_target(&show.feed_url).is_some()
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct YtHistoryState {
    continuation: Option<String>,
    api_key: Option<String>,
    client_version: Option<String>,
    innertube_started: bool,
    flat_offset: usize,
    exhausted: bool,
    oldest_anchor_ms: Option<i64>,
}

fn load_history_state(state: &SipState, show_id: &str) -> YtHistoryState {
    let raw = db::get_blob(&state.subcast.db.lock(), show_id, YT_HISTORY_BLOB_KIND)
        .ok()
        .flatten();
    raw.and_then(|s| serde_json::from_str::<YtHistoryState>(&s).ok())
        .unwrap_or_default()
}

fn save_history_state(state: &SipState, show_id: &str, hs: &YtHistoryState) {
    if let Ok(raw) = serde_json::to_string(hs) {
        let _ = db::set_blob(&state.subcast.db.lock(), show_id, YT_HISTORY_BLOB_KIND, &raw);
    }
}

/// Returns `(can_load_remote_history, remote_history_exhausted, total_episodes)` for a show.
pub fn show_history_status(state: &SipState, show_id: &str) -> (bool, bool, i64) {
    let conn = state.subcast.db.lock();
    let show = db::get_show(&conn, show_id).ok().flatten();
    let total: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM episodes WHERE show_id=?1",
            [show_id],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let can_load = show.as_ref().is_some_and(is_youtube_history_show);
    let exhausted = if can_load {
        db::get_blob(&conn, show_id, YT_HISTORY_BLOB_KIND)
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<YtHistoryState>(&s).ok())
            .is_some_and(|hs| hs.exhausted)
    } else {
        false
    };
    (can_load, exhausted, total)
}

#[derive(Clone, Debug)]
struct YtHistoryVideo {
    video_id: String,
    title: String,
    published_ms: Option<i64>,
    duration: Option<f64>,
    cover: Option<String>,
}

/// 频道页 `metadata.channelMetadataRenderer` 里能直接取到的频道信息。
#[derive(Clone, Debug, Default)]
struct YtChannelMeta {
    title: String,
    avatar: Option<String>,
}

#[derive(Clone, Debug)]
struct YtBrowsePage {
    videos: Vec<YtHistoryVideo>,
    continuation: Option<String>,
    api_key: Option<String>,
    client_version: Option<String>,
    channel: Option<YtChannelMeta>,
}

fn parse_relative_published_ms(text: &str, now_ms: i64) -> Option<i64> {
    let clean = text.trim();
    if clean.is_empty() {
        return None;
    }
    let day_ms: i64 = 86_400_000;
    if let Some(c) = RE_REL_EN.captures(clean) {
        let n: i64 = c[1].parse().ok()?;
        let unit = c[2].to_ascii_lowercase();
        let delta = match unit.as_str() {
            "second" => n * 1000,
            "minute" => n * 60_000,
            "hour" => n * 3_600_000,
            "day" => n * day_ms,
            "week" => n * 7 * day_ms,
            "month" => n * 30 * day_ms,
            "year" => n * 365 * day_ms,
            _ => return None,
        };
        return Some(now_ms.saturating_sub(delta));
    }
    if let Some(c) = RE_REL_ZH.captures(clean) {
        let n: i64 = c[1].parse().ok()?;
        let unit = &c[2];
        let delta = match unit {
            "秒" => n * 1000,
            "分钟" => n * 60_000,
            "小时" => n * 3_600_000,
            "天" | "日" => n * day_ms,
            "周" | "星期" => n * 7 * day_ms,
            "个月" | "月" => n * 30 * day_ms,
            "年" => n * 365 * day_ms,
            _ => return None,
        };
        return Some(now_ms.saturating_sub(delta));
    }
    None
}

fn is_upcoming_video_renderer(vr: &Value) -> bool {
    if vr.get("upcomingEventData").is_some() {
        return true;
    }
    if let Some(arr) = vr["thumbnailOverlays"].as_array() {
        for ov in arr {
            let style = ov["thumbnailOverlayTimeStatusRenderer"]["style"]
                .as_str()
                .unwrap_or("");
            if style == "UPCOMING" || style == "LIVE" {
                return true;
            }
        }
    }
    let pub_low = read_text(&vr["publishedTimeText"]).to_ascii_lowercase();
    pub_low.contains("premieres") || pub_low.contains("scheduled for")
}

fn extract_renderer_video(vr: &Value, now_ms: i64) -> Option<YtHistoryVideo> {
    let vid = vr["videoId"].as_str().unwrap_or("").trim();
    if vid.len() != 11 {
        return None;
    }
    if is_upcoming_video_renderer(vr) {
        return None;
    }
    let nav_url = vr["navigationEndpoint"]["commandMetadata"]["webCommandMetadata"]["url"]
        .as_str()
        .unwrap_or("");
    if nav_url.contains("/shorts/") {
        return None;
    }
    let title = read_text(&vr["title"]);
    if title.is_empty() || title == "[Deleted video]" || title == "[Private video]" {
        return None;
    }
    let duration = vr["lengthSeconds"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|d| *d > 0.0)
        .or_else(|| {
            let lt = read_text(&vr["lengthText"]);
            parse_duration_text(&lt).map(|s| s as f64)
        })
        .or_else(|| {
            vr["thumbnailOverlays"].as_array().and_then(|arr| {
                arr.iter().find_map(|ov| {
                    let lt = read_text(&ov["thumbnailOverlayTimeStatusRenderer"]["text"]);
                    parse_duration_text(&lt).map(|s| s as f64)
                })
            })
        });
    let pub_text = read_text(&vr["publishedTimeText"]);
    let published_ms = parse_relative_published_ms(&pub_text, now_ms);
    let cover = vr["thumbnail"]["thumbnails"]
        .as_array()
        .and_then(|arr| arr.last())
        .and_then(|t| t["url"].as_str())
        .map(normalize_https)
        .or_else(|| Some(format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg")));
    Some(YtHistoryVideo {
        video_id: vid.to_string(),
        title,
        published_ms,
        duration,
        cover,
    })
}

/// 新版频道页、播放列表页和续页把视频渲染成 `lockupViewModel`，字段与 `videoRenderer` 不同。
fn extract_lockup_video(lv: &Value, now_ms: i64) -> Option<YtHistoryVideo> {
    if lv["contentType"].as_str() != Some("LOCKUP_CONTENT_TYPE_VIDEO") {
        return None;
    }
    let vid = lv["contentId"].as_str().unwrap_or("").trim();
    if vid.len() != 11 {
        return None;
    }
    let meta = &lv["metadata"]["lockupMetadataViewModel"];
    let title = meta["title"]["content"].as_str().unwrap_or("").trim().to_string();
    if title.is_empty() || title == "[Deleted video]" || title == "[Private video]" {
        return None;
    }

    // 标题下方每段文本可能是观看数或发布时间（"5h ago" / "5 hours ago"），取第一段能解析的。
    let mut published_ms = None;
    let mut scheduled = false;
    for part in meta["metadata"]["contentMetadataViewModel"]["metadataRows"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|row| row["metadataParts"].as_array().into_iter().flatten())
    {
        for text in [
            part["text"]["content"].as_str(),
            part["accessibilityLabel"].as_str(),
        ]
        .into_iter()
        .flatten()
        {
            let low = text.to_ascii_lowercase();
            if low.contains("premiere") || low.contains("scheduled") {
                scheduled = true;
            }
            if published_ms.is_none() {
                published_ms = parse_relative_published_ms(text, now_ms);
            }
        }
    }

    // 时长徽标；直播和预告没有时长，直接跳过。
    let mut duration = None;
    let mut live_or_upcoming = scheduled;
    for badge in lv["contentImage"]["thumbnailViewModel"]["overlays"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|ov| {
            ov["thumbnailBottomOverlayViewModel"]["badges"]
                .as_array()
                .into_iter()
                .flatten()
        })
        .filter_map(|b| b["thumbnailBadgeViewModel"].as_object())
    {
        let text = badge.get("text").and_then(Value::as_str).unwrap_or("");
        let style = badge.get("badgeStyle").and_then(Value::as_str).unwrap_or("");
        let low = format!("{text} {style}").to_ascii_lowercase();
        if low.contains("live") || low.contains("upcoming") || low.contains("premiere") {
            live_or_upcoming = true;
        }
        if duration.is_none() {
            duration = parse_duration_text(text)
                .map(|s| s as f64)
                .filter(|d| *d > 0.0);
        }
    }
    if live_or_upcoming {
        return None;
    }

    let cover = lv["contentImage"]["thumbnailViewModel"]["image"]["sources"]
        .as_array()
        .and_then(|arr| {
            arr.iter()
                .max_by_key(|s| s["width"].as_u64().unwrap_or(0))
                .or_else(|| arr.last())
        })
        .and_then(|s| s["url"].as_str())
        .map(normalize_https)
        .or_else(|| Some(format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg")));

    Some(YtHistoryVideo {
        video_id: vid.to_string(),
        title,
        published_ms,
        duration,
        cover,
    })
}

fn collect_browse_items(
    v: &Value,
    now_ms: i64,
    seen: &mut HashSet<String>,
    out_videos: &mut Vec<YtHistoryVideo>,
    out_continuation: &mut Option<String>,
) {
    match v {
        Value::Object(m) => {
            if let Some(ci) = m.get("continuationItemRenderer") {
                if out_continuation.is_none() {
                    let tok = ci["continuationEndpoint"]["continuationCommand"]["token"]
                        .as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    if let Some(t) = tok {
                        *out_continuation = Some(t.to_string());
                    }
                }
                return;
            }
            for key in ["videoRenderer", "gridVideoRenderer", "playlistVideoRenderer"] {
                if let Some(vr) = m.get(key) {
                    if let Some(item) = extract_renderer_video(vr, now_ms) {
                        if seen.insert(item.video_id.clone()) {
                            out_videos.push(item);
                        }
                    }
                    return;
                }
            }
            if let Some(lv) = m.get("lockupViewModel") {
                if let Some(item) = extract_lockup_video(lv, now_ms) {
                    if seen.insert(item.video_id.clone()) {
                        out_videos.push(item);
                    }
                }
                return;
            }
            for child in m.values() {
                collect_browse_items(child, now_ms, seen, out_videos, out_continuation);
            }
        }
        Value::Array(arr) => {
            for child in arr {
                collect_browse_items(child, now_ms, seen, out_videos, out_continuation);
            }
        }
        _ => {}
    }
}

fn parse_browse_videos_and_continuation(data: &Value, now_ms: i64) -> (Vec<YtHistoryVideo>, Option<String>) {
    let mut videos = Vec::new();
    let mut seen = HashSet::new();
    let mut continuation = None;

    // On initial channel pages, prefer the active "Videos" tab content when available so we don't pick up Shorts/Community tabs.
    let root = data["contents"]["twoColumnBrowseResultsRenderer"]["tabs"]
        .as_array()
        .and_then(|tabs| {
            tabs.iter().find(|t| {
                t["tabRenderer"]["selected"].as_bool() == Some(true)
            })
        })
        .map(|t| &t["tabRenderer"]["content"])
        .filter(|c| !c.is_null())
        .unwrap_or(data);

    // On continuation responses, walk onResponseReceivedActions first.
    if let Some(actions) = data["onResponseReceivedActions"].as_array() {
        for act in actions {
            collect_browse_items(act, now_ms, &mut seen, &mut videos, &mut continuation);
        }
    } else {
        collect_browse_items(root, now_ms, &mut seen, &mut videos, &mut continuation);
    }

    (videos, continuation)
}

fn parse_channel_metadata(data: &Value) -> Option<YtChannelMeta> {
    let meta = &data["metadata"]["channelMetadataRenderer"];
    let title = meta["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let avatar = meta["avatar"]["thumbnails"]
        .as_array()
        .and_then(|arr| arr.last())
        .and_then(|t| t["url"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_https);
    Some(YtChannelMeta { title, avatar })
}

/// Assigns strictly non-increasing millisecond timestamps to newly fetched older videos
/// so missing/coarse dates never invert above newer items in `ORDER BY published DESC, rowid DESC`.
fn assign_monotonic_timestamps_ms(
    videos: &[YtHistoryVideo],
    initial_anchor_ms: i64,
) -> (Vec<(YtHistoryVideo, i64)>, i64) {
    let mut anchor = initial_anchor_ms;
    let mut out = Vec::with_capacity(videos.len());
    for v in videos {
        let ts = match v.published_ms {
            Some(cand) if cand <= anchor => cand,
            _ => anchor,
        };
        out.push((v.clone(), ts));
        anchor = ts.saturating_sub(60_000);
    }
    (out, anchor)
}

async fn fetch_channel_videos_initial(target: &YtHistoryTarget) -> Result<YtBrowsePage> {
    let url = target.primary_url();
    let cookie = wk_cookies::extract_youtube_cookie_header();
    let client = shared_http_client();
    let mut req = client
        .get(url)
        .header("User-Agent", YT_UA)
        .header("Accept-Language", "en-US,en;q=0.9")
        .timeout(Duration::from_secs(18));
    if let Some(c) = cookie.as_deref() {
        req = req.header("Cookie", c);
    }
    let resp = req.send().await.context("无法连接 YouTube 频道页面")?;
    if !resp.status().is_success() {
        return Err(anyhow!("YouTube 页面返回 HTTP {}", resp.status().as_u16()));
    }
    let html = resp.text().await.context("读取 YouTube 页面内容失败")?;
    let cap = RE_YT_INITIAL_DATA
        .captures(&html)
        .ok_or_else(|| anyhow!("未能解析 YouTube 页面 ytInitialData"))?;
    let data: Value = serde_json::from_str(&cap[1]).context("ytInitialData JSON 无效")?;
    let api_key = RE_INNERTUBE_API_KEY
        .captures(&html)
        .map(|c| c[1].to_string());
    let client_version = RE_INNERTUBE_CLIENT_VER
        .captures(&html)
        .map(|c| c[1].to_string());
    let now_ms = chrono::Utc::now().timestamp_millis();
    let (videos, continuation) = parse_browse_videos_and_continuation(&data, now_ms);
    Ok(YtBrowsePage {
        videos,
        continuation,
        api_key,
        client_version,
        channel: parse_channel_metadata(&data),
    })
}

async fn fetch_channel_videos_continuation(
    api_key: &str,
    client_version: &str,
    token: &str,
) -> Result<(Vec<YtHistoryVideo>, Option<String>)> {
    let url = format!("https://www.youtube.com/youtubei/v1/browse?key={api_key}&prettyPrint=false");
    let body = json!({
        "context": {
            "client": {
                "clientName": "WEB",
                "clientVersion": client_version,
                "hl": "en",
                "gl": "US"
            }
        },
        "continuation": token
    });
    let cookie = wk_cookies::extract_youtube_cookie_header();
    let client = shared_http_client();
    let mut req = client
        .post(&url)
        .header("User-Agent", YT_UA)
        .header("Content-Type", "application/json")
        .header("Origin", "https://www.youtube.com")
        .timeout(Duration::from_secs(18));
    if let Some(c) = cookie.as_deref() {
        req = req.header("Cookie", c);
    }
    let resp = req.json(&body).send().await.context("请求 YouTube 分页接口失败")?;
    if !resp.status().is_success() {
        return Err(anyhow!("YouTube 分页接口返回 HTTP {}", resp.status().as_u16()));
    }
    let data: Value = resp.json().await.context("解析 YouTube 分页响应失败")?;
    let now_ms = chrono::Utc::now().timestamp_millis();
    Ok(parse_browse_videos_and_continuation(&data, now_ms))
}

/// 预览兜底只认频道：播放列表和单集链接保持原有报错，避免把 RSS 解析失败误当成频道页可用。
fn channel_target(input: &str) -> Option<YtHistoryTarget> {
    match extract_youtube_target(input) {
        Some(target @ YtHistoryTarget::Channel { .. }) => Some(target),
        _ => None,
    }
}

/// 把频道页解析出的视频转成预览用的 Show / Episode。编号口径与 `feeds::parse_feed_limit`
/// （`show_id = short_hash(feed_url, 16)`、`episode.id = short_hash("{show_id}:{guid}", 20)`）和
/// `load_more_show_history` 对齐，RSS 恢复后同一视频不会产生重复单集。
fn build_channel_preview(
    input: &str,
    channel_id: &str,
    meta: &YtChannelMeta,
    videos: &[YtHistoryVideo],
    now_ms: i64,
) -> (Show, Vec<Episode>) {
    // 与 ops::cached_show 的查找口径一致，否则预览缓存命不中。
    let show_id = subcast_core::ops::known_show_id(input)
        .unwrap_or_else(|| subcast_core::model::short_hash(input.trim(), 16));
    let (anchored, _) = assign_monotonic_timestamps_ms(videos, now_ms);
    let episodes: Vec<Episode> = anchored
        .into_iter()
        .map(|(v, pub_ms)| {
            let guid = v.video_id.clone();
            Episode {
                id: subcast_core::model::short_hash(&format!("{show_id}:{guid}"), 20),
                show_id: show_id.clone(),
                guid,
                title: v.title,
                published: Some(pub_ms),
                duration: v.duration,
                video_id: Some(v.video_id.clone()),
                link: Some(format!("https://www.youtube.com/watch?v={}", v.video_id)),
                cover: v.cover,
                platform: Some("youtube".to_string()),
                ..Default::default()
            }
        })
        .collect();
    let show = Show {
        id: show_id,
        kind: "youtube".into(),
        title: meta.title.clone(),
        author: Some(meta.title.clone()),
        cover: meta
            .avatar
            .clone()
            .or_else(|| episodes.first().and_then(|e| e.cover.clone())),
        feed_url: input.trim().to_string(),
        link: Some(format!("https://www.youtube.com/channel/{channel_id}")),
        description: None,
        updated_at: now_ms,
        unplayed: 0,
        ..Default::default()
    };
    (show, episodes)
}

/// 未订阅频道的预览兜底：RSS 不可用（间歇性 5xx/429、连接失败等）时改走频道页 / InnerTube，
/// 只落预览缓存、不订阅。取不到频道信息或视频时返回 `Ok(None)`，由调用方继续抛原始错误。
pub(crate) async fn preview_channel_fallback(
    state: &SipState,
    input: &str,
) -> Result<Option<subcast_core::ops::Preview>> {
    let Some(target) = channel_target(input) else {
        return Ok(None);
    };
    let channel_id = match &target {
        YtHistoryTarget::Channel { channel_id, .. } => channel_id.clone(),
        YtHistoryTarget::Playlist { .. } => return Ok(None),
    };
    let page = fetch_channel_videos_initial(&target).await?;
    let Some(meta) = page.channel.as_ref() else {
        return Ok(None);
    };
    if page.videos.is_empty() {
        return Ok(None);
    }
    let now_ms = chrono::Utc::now().timestamp_millis();
    let (show, episodes) = build_channel_preview(input, &channel_id, meta, &page.videos, now_ms);
    Ok(Some(subcast_core::ops::keep_preview(
        &state.subcast,
        show,
        episodes,
    )?))
}

fn load_known_videos_and_min_pub(state: &SipState, show_id: &str) -> (HashSet<String>, Option<i64>, usize) {
    let conn = state.subcast.db.lock();
    let mut known = HashSet::new();
    let mut min_pub: Option<i64> = None;
    let mut total: usize = 0;
    if let Ok(mut stmt) = conn.prepare("SELECT video_id, published FROM episodes WHERE show_id=?1") {
        if let Ok(rows) = stmt.query_map([show_id], |r| {
            Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<i64>>(1)?))
        }) {
            for row in rows.flatten() {
                total += 1;
                if let Some(vid) = row.0.filter(|s| !s.trim().is_empty()) {
                    known.insert(vid);
                }
                if let Some(pub_ms) = row.1 {
                    if pub_ms > 0 {
                        min_pub = Some(match min_pub {
                            Some(cur) => cur.min(pub_ms),
                            None => pub_ms,
                        });
                    }
                }
            }
        }
    }
    (known, min_pub, total)
}

/// Fetches the next batch of older videos for a YouTube channel or playlist subscription.
/// Track 1: fast InnerTube Browse HTML + continuation API (~1s/page).
/// Track 2: repaired `yt-dlp --flat-playlist` fallback advancing by `raw_count`.
pub async fn load_more_show_history(state: &SipState, show_id: &str, count: usize) -> Result<Value> {
    let lock = show_history_lock(show_id);
    let _guard = lock.lock().await;

    let show = db::get_show(&state.subcast.db.lock(), show_id)?
        .ok_or_else(|| anyhow!("节目不存在"))?;
    let target = extract_youtube_target(&show.feed_url)
        .ok_or_else(|| anyhow!("仅支持为 YouTube 频道或播放列表加载历史视频"))?;
    let step = count.clamp(15, 120);

    let (mut known, min_pub, existing_total) = load_known_videos_and_min_pub(state, show_id);
    let mut hs = load_history_state(state, show_id);

    if hs.exhausted {
        return Ok(json!({
            "added": 0,
            "total": existing_total,
            "hasMore": false,
            "exhausted": true,
            "engine": "cached",
        }));
    }

    let mut fresh_videos: Vec<YtHistoryVideo> = Vec::new();
    let mut engine = "innertube";
    let mut used_innertube = false;
    let mut innertube_failed = false;

    let can_try_innertube = !hs.innertube_started
        || (hs.continuation.is_some() && hs.api_key.is_some());

    if can_try_innertube {
        if !hs.innertube_started {
            match fetch_channel_videos_initial(&target).await {
                Ok(page) if !page.videos.is_empty() => {
                    used_innertube = true;
                    hs.innertube_started = true;
                    hs.api_key = page.api_key;
                    hs.client_version = page
                        .client_version
                        .or_else(|| Some("2.20250101.00.00".to_string()));
                    hs.continuation = page.continuation;
                    for v in page.videos {
                        if known.insert(v.video_id.clone()) {
                            fresh_videos.push(v);
                        }
                    }
                    if hs.continuation.is_none() {
                        hs.exhausted = true;
                    }
                }
                Ok(_) | Err(_) => {
                    innertube_failed = true;
                }
            }
        }

        if !innertube_failed && used_innertube || (hs.innertube_started && hs.continuation.is_some()) {
            let mut hops = 0usize;
            while fresh_videos.len() < step && hops < 3 {
                let (Some(tok), Some(key)) = (hs.continuation.clone(), hs.api_key.clone()) else {
                    break;
                };
                let ver = hs
                    .client_version
                    .clone()
                    .unwrap_or_else(|| "2.20250101.00.00".to_string());
                match fetch_channel_videos_continuation(&key, &ver, &tok).await {
                    Ok((page_vids, next_tok)) => {
                        used_innertube = true;
                        hops += 1;
                        let page_len = page_vids.len();
                        for v in page_vids {
                            if known.insert(v.video_id.clone()) {
                                fresh_videos.push(v);
                            }
                        }
                        if next_tok.as_deref() == Some(tok.as_str()) || next_tok.is_none() || page_len == 0 {
                            hs.continuation = None;
                            hs.exhausted = true;
                            break;
                        }
                        hs.continuation = next_tok;
                    }
                    Err(_) => {
                        if !used_innertube {
                            innertube_failed = true;
                        }
                        break;
                    }
                }
            }
        }
    }

    // Track 2 fallback: yt-dlp --flat-playlist when InnerTube cannot fetch anything.
    if fresh_videos.is_empty() && !hs.exhausted && (innertube_failed || !used_innertube) {
        engine = "yt-dlp";
        let ytdlp = asr::ytdlp(&state.subcast.data).await?;
        let start = if hs.flat_offset > 0 {
            hs.flat_offset
        } else {
            existing_total.saturating_sub(5).max(1)
        };
        let window = step.max(40);
        let end = start + window - 1;
        let mut last_err: Option<anyhow::Error> = None;
        let mut flat_page: Option<asr::FlatPage> = None;
        for url in target.ytdlp_targets() {
            match asr::youtube_channel_episodes(&ytdlp, &url, start, end).await {
                Ok(p) if !p.items.is_empty() || !p.has_more => {
                    flat_page = Some(p);
                    break;
                }
                Ok(p) => {
                    flat_page = Some(p);
                }
                Err(e) => {
                    last_err = Some(e);
                }
            }
        }
        let page = match flat_page {
            Some(p) => p,
            None => {
                return Err(last_err.unwrap_or_else(|| anyhow!("无法获取更早的 YouTube 历史视频")));
            }
        };
        let advance = page.raw_count.max(1);
        hs.flat_offset = start + advance;
        if !page.has_more {
            hs.exhausted = true;
        }
        for fv in page.items {
            if known.insert(fv.video_id.clone()) {
                fresh_videos.push(YtHistoryVideo {
                    video_id: fv.video_id,
                    title: fv.title,
                    published_ms: fv.published,
                    duration: fv.duration,
                    cover: fv.cover,
                });
            }
        }
    }

    let now_ms = chrono::Utc::now().timestamp_millis();
    let base_anchor = match (min_pub, hs.oldest_anchor_ms) {
        (Some(a), Some(b)) => a.min(b),
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => now_ms,
    }
    .saturating_sub(1000);

    let (anchored, next_anchor) = assign_monotonic_timestamps_ms(&fresh_videos, base_anchor);
    if !anchored.is_empty() {
        hs.oldest_anchor_ms = Some(next_anchor);
        let new_eps: Vec<Episode> = anchored
            .into_iter()
            .map(|(v, pub_ms)| {
                let guid = v.video_id.clone();
                Episode {
                    id: subcast_core::model::short_hash(&format!("{show_id}:{guid}"), 20),
                    show_id: show_id.to_string(),
                    guid,
                    title: v.title,
                    published: Some(pub_ms),
                    duration: v.duration,
                    video_id: Some(v.video_id.clone()),
                    link: Some(format!("https://www.youtube.com/watch?v={}", v.video_id)),
                    cover: v.cover,
                    platform: Some("youtube".to_string()),
                    ..Default::default()
                }
            })
            .collect();
        db::upsert_episodes(&mut state.subcast.db.lock(), &new_eps)?;
    }

    let added = fresh_videos.len();
    save_history_state(state, show_id, &hs);

    Ok(json!({
        "added": added,
        "total": existing_total + added,
        "hasMore": !hs.exhausted,
        "exhausted": hs.exhausted,
        "engine": engine,
    }))
}

pub fn cancel_show_history(show_id: &str) -> bool {
    if let Some(flag) = HISTORY_CANCEL_TOKENS.lock().get(show_id) {
        flag.store(true, Ordering::SeqCst);
        return true;
    }
    false
}

/// Starts a cancellable background task that fetches all remaining history for a YouTube show.
pub fn start_load_all_show_history(state: Arc<SipState>, show_id: String) -> Result<Value> {
    let show = db::get_show(&state.subcast.db.lock(), &show_id)?
        .ok_or_else(|| anyhow!("节目不存在"))?;
    if !is_youtube_history_show(&show) {
        return Err(anyhow!("仅支持为 YouTube 频道或播放列表拉取全部历史"));
    }
    let task_id = format!("yt-history:{show_id}");
    {
        let mut map = HISTORY_CANCEL_TOKENS.lock();
        if map.contains_key(&show_id) {
            return Ok(json!({ "started": false, "taskId": task_id, "alreadyRunning": true }));
        }
        map.insert(show_id.clone(), Arc::new(AtomicBool::new(false)));
    }
    let cancel = HISTORY_CANCEL_TOKENS
        .lock()
        .get(&show_id)
        .cloned()
        .unwrap_or_else(|| Arc::new(AtomicBool::new(false)));
    let show_title = show.title.clone();
    state.update_task(
        &task_id,
        "youtube-history",
        "fetching",
        0.05,
        format!("正在拉取「{show_title}」历史视频…"),
        false,
        None,
    );

    let state_clone = Arc::clone(&state);
    let task_id_return = task_id.clone();
    state.rt.spawn(async move {
        let mut total_added = 0usize;
        let mut last_total = 0usize;
        let mut err_msg: Option<String> = None;
        let mut empty_batches = 0usize;

        loop {
            if cancel.load(Ordering::SeqCst) {
                break;
            }
            match load_more_show_history(&state_clone, &show_id, 60).await {
                Ok(res) => {
                    let added = res["added"].as_u64().unwrap_or(0) as usize;
                    let total = res["total"].as_u64().unwrap_or(0) as usize;
                    let exhausted = res["exhausted"].as_bool().unwrap_or(false);
                    total_added += added;
                    last_total = total;
                    if added == 0 {
                        empty_batches += 1;
                    } else {
                        empty_batches = 0;
                    }
                    let progress = ((total as f64) / (YT_HISTORY_MAX_TOTAL as f64)).clamp(0.1, 0.95);
                    state_clone.update_task(
                        &task_id,
                        "youtube-history",
                        "fetching",
                        progress,
                        format!("已拉取「{show_title}」{total} 条历史视频（本次新增 {total_added} 条）"),
                        false,
                        None,
                    );
                    if exhausted || total >= YT_HISTORY_MAX_TOTAL || empty_batches >= 2 {
                        break;
                    }
                }
                Err(e) => {
                    err_msg = Some(e.to_string());
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }

        let cancelled = cancel.load(Ordering::SeqCst);
        HISTORY_CANCEL_TOKENS.lock().remove(&show_id);

        if let Some(err) = err_msg {
            state_clone.update_task(
                &task_id,
                "youtube-history",
                "error",
                1.0,
                format!("「{show_title}」历史拉取中断：{err}"),
                true,
                Some(err),
            );
        } else if cancelled {
            state_clone.update_task(
                &task_id,
                "youtube-history",
                "cancelled",
                1.0,
                format!("已停止拉取「{show_title}」（当前共 {last_total} 条，新增 {total_added} 条）"),
                true,
                None,
            );
        } else {
            state_clone.update_task(
                &task_id,
                "youtube-history",
                "done",
                1.0,
                format!("已完成「{show_title}」历史拉取（共 {last_total} 条，新增 {total_added} 条）"),
                true,
                None,
            );
        }
    });

    Ok(json!({ "started": true, "taskId": task_id_return }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_channel_and_video_renderers() {
        let sample = json!({
            "contents": [{
                "channelRenderer": {
                    "channelId": "UCXuqSBlHAE6Xw-yeJA0Tunw",
                    "title": { "simpleText": "Linus Tech Tips" },
                    "subscriberCountText": { "simpleText": "@LinusTechTips" },
                    "videoCountText": { "simpleText": "16M subscribers" },
                    "thumbnail": { "thumbnails": [{ "url": "//yt3.ggpht.com/a.jpg" }] }
                }
            }, {
                "videoRenderer": {
                    "videoId": "dQw4w9WgXcQ",
                    "title": { "runs": [{ "text": "Demo Video" }] },
                    "ownerText": { "runs": [{ "text": "Demo Channel" }] },
                    "lengthText": { "simpleText": "10:25" },
                    "shortViewCountText": { "simpleText": "1.2M views" },
                    "publishedTimeText": { "simpleText": "2 days ago" }
                }
            }]
        });
        let sub = HashSet::new();
        let mut ch_seen = HashSet::new();
        let mut chs = Vec::new();
        collect_channels(&sample, &sub, &mut ch_seen, &mut chs, 10);
        assert_eq!(chs.len(), 1);
        assert_eq!(chs[0]["title"], "Linus Tech Tips");
        assert_eq!(
            chs[0]["feedUrl"],
            "https://www.youtube.com/feeds/videos.xml?channel_id=UCXuqSBlHAE6Xw-yeJA0Tunw"
        );

        let mut v_seen = HashSet::new();
        let mut vids = Vec::new();
        collect_videos(&sample, &mut v_seen, &mut vids, 10);
        assert_eq!(vids.len(), 1);
        assert_eq!(vids[0]["videoId"], "dQw4w9WgXcQ");
        assert_eq!(vids[0]["duration"], 625);
    }

    #[test]
    fn extracts_youtube_history_targets() {
        assert_eq!(
            extract_youtube_target(
                "https://www.youtube.com/feeds/videos.xml?playlist_id=UULFzQUP1qoWDoEbmsQxvdjxgQ"
            ),
            Some(YtHistoryTarget::Channel {
                channel_id: "UCzQUP1qoWDoEbmsQxvdjxgQ".to_string(),
                videos_url: "https://www.youtube.com/channel/UCzQUP1qoWDoEbmsQxvdjxgQ/videos"
                    .to_string(),
                fallback_playlist_url: Some(
                    "https://www.youtube.com/playlist?list=UULFzQUP1qoWDoEbmsQxvdjxgQ".to_string()
                ),
            })
        );
        assert_eq!(
            extract_youtube_target(
                "https://www.youtube.com/feeds/videos.xml?channel_id=UCXuqSBlHAE6Xw-yeJA0Tunw"
            ),
            Some(YtHistoryTarget::Channel {
                channel_id: "UCXuqSBlHAE6Xw-yeJA0Tunw".to_string(),
                videos_url: "https://www.youtube.com/channel/UCXuqSBlHAE6Xw-yeJA0Tunw/videos"
                    .to_string(),
                fallback_playlist_url: Some(
                    "https://www.youtube.com/playlist?list=UULFXuqSBlHAE6Xw-yeJA0Tunw".to_string()
                ),
            })
        );
        assert_eq!(
            extract_youtube_target("https://www.youtube.com/feeds/videos.xml?playlist_id=PL12345"),
            Some(YtHistoryTarget::Playlist {
                playlist_id: "PL12345".to_string(),
                url: "https://www.youtube.com/playlist?list=PL12345".to_string(),
            })
        );
        assert_eq!(extract_youtube_target("https://example.com/feed.xml"), None);
    }

    #[test]
    fn parses_browse_rich_items_and_continuation() {
        let now_ms = 1_760_000_000_000_i64;
        let initial = json!({
            "contents": {
                "twoColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "selected": true,
                            "content": {
                                "richGridRenderer": {
                                    "contents": [
                                        {
                                            "richItemRenderer": {
                                                "content": {
                                                    "videoRenderer": {
                                                        "videoId": "abcdefghijk",
                                                        "title": { "runs": [{ "text": "History Episode #1" }] },
                                                        "publishedTimeText": { "simpleText": "2 months ago" },
                                                        "lengthText": { "simpleText": "1:02:03" },
                                                        "thumbnail": { "thumbnails": [{ "url": "//i.ytimg.com/vi/abcdefghijk/hqdefault.jpg" }] }
                                                    }
                                                }
                                            }
                                        },
                                        {
                                            "richItemRenderer": {
                                                "content": {
                                                    "videoRenderer": {
                                                        "videoId": "short123456",
                                                        "title": { "simpleText": "Skip Short" },
                                                        "navigationEndpoint": { "commandMetadata": { "webCommandMetadata": { "url": "/shorts/short123456" } } }
                                                    }
                                                }
                                            }
                                        },
                                        {
                                            "continuationItemRenderer": {
                                                "continuationEndpoint": {
                                                    "continuationCommand": { "token": "NEXT_TOKEN_1" }
                                                }
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    }]
                }
            }
        });
        let (vids, cont) = parse_browse_videos_and_continuation(&initial, now_ms);
        assert_eq!(vids.len(), 1);
        assert_eq!(vids[0].video_id, "abcdefghijk");
        assert_eq!(vids[0].duration, Some(3723.0));
        assert!(vids[0].published_ms.is_some());
        assert_eq!(cont.as_deref(), Some("NEXT_TOKEN_1"));

        let cont_resp = json!({
            "onResponseReceivedActions": [{
                "appendContinuationItemsAction": {
                    "continuationItems": [{
                        "richItemRenderer": {
                            "content": {
                                "videoRenderer": {
                                    "videoId": "zyxwvutsrqp",
                                    "title": { "simpleText": "Older Episode #2" },
                                    "publishedTimeText": { "simpleText": "1年前" }
                                }
                            }
                        }
                    }]
                }
            }]
        });
        let (more, next_cont) = parse_browse_videos_and_continuation(&cont_resp, now_ms);
        assert_eq!(more.len(), 1);
        assert_eq!(more[0].video_id, "zyxwvutsrqp");
        assert!(more[0].published_ms.unwrap() < vids[0].published_ms.unwrap());
        assert_eq!(next_cont, None);
    }

    #[test]
    fn parses_lockup_view_model_videos() {
        let now_ms = 1_760_000_000_000_i64;
        let page = json!({
            "contents": {
                "twoColumnBrowseResultsRenderer": {
                    "tabs": [{
                        "tabRenderer": {
                            "selected": true,
                            "content": {
                                "richGridRenderer": {
                                    "contents": [
                                        { "richItemRenderer": { "content": { "lockupViewModel": {
                                            "contentId": "dncBJGR_Yi8",
                                            "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                                            "contentImage": { "thumbnailViewModel": {
                                                "image": { "sources": [
                                                    { "url": "https://i.ytimg.com/vi/dncBJGR_Yi8/hq720.jpg", "width": 360, "height": 202 },
                                                    { "url": "https://i.ytimg.com/vi/dncBJGR_Yi8/hq720.jpg?w=720", "width": 720, "height": 404 }
                                                ] },
                                                "overlays": [{ "thumbnailBottomOverlayViewModel": { "badges": [
                                                    { "thumbnailBadgeViewModel": {
                                                        "text": "5:10",
                                                        "badgeStyle": "THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT"
                                                    } }
                                                ] } }]
                                            } },
                                            "metadata": { "lockupMetadataViewModel": {
                                                "title": { "content": "TFT Set 19.2B" },
                                                "metadata": { "contentMetadataViewModel": { "metadataRows": [
                                                    { "metadataParts": [
                                                        { "text": { "content": "8.7K" }, "accessibilityLabel": "8.7 thousand views" },
                                                        { "text": { "content": "5h ago" }, "accessibilityLabel": "5 hours ago" }
                                                    ] }
                                                ] } }
                                            } }
                                        } } } },
                                        { "richItemRenderer": { "content": { "lockupViewModel": {
                                            "contentId": "PL123456789",
                                            "contentType": "LOCKUP_CONTENT_TYPE_PLAYLIST",
                                            "metadata": { "lockupMetadataViewModel": {
                                                "title": { "content": "A playlist" }
                                            } }
                                        } } } },
                                        { "richItemRenderer": { "content": { "lockupViewModel": {
                                            "contentId": "live1234567",
                                            "contentType": "LOCKUP_CONTENT_TYPE_VIDEO",
                                            "contentImage": { "thumbnailViewModel": { "overlays": [{ "thumbnailBottomOverlayViewModel": { "badges": [
                                                { "thumbnailBadgeViewModel": {
                                                    "text": "LIVE",
                                                    "badgeStyle": "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE"
                                                } }
                                            ] } }] } },
                                            "metadata": { "lockupMetadataViewModel": {
                                                "title": { "content": "Live show" }
                                            } }
                                        } } } }
                                    ]
                                }
                            }
                        }
                    }]
                }
            }
        });
        let (vids, _) = parse_browse_videos_and_continuation(&page, now_ms);
        assert_eq!(vids.len(), 1);
        assert_eq!(vids[0].video_id, "dncBJGR_Yi8");
        assert_eq!(vids[0].title, "TFT Set 19.2B");
        assert_eq!(vids[0].duration, Some(310.0));
        assert_eq!(vids[0].published_ms, Some(now_ms - 5 * 3_600_000));
        assert_eq!(
            vids[0].cover.as_deref(),
            Some("https://i.ytimg.com/vi/dncBJGR_Yi8/hq720.jpg?w=720")
        );
    }

    #[test]
    fn monotonic_timestamps_prevent_inversion() {
        let v1 = YtHistoryVideo {
            video_id: "11111111111".to_string(),
            title: "Newer".to_string(),
            published_ms: Some(1_700_000_000_000),
            duration: None,
            cover: None,
        };
        let v2 = YtHistoryVideo {
            video_id: "22222222222".to_string(),
            title: "Missing date".to_string(),
            published_ms: None,
            duration: None,
            cover: None,
        };
        let v3 = YtHistoryVideo {
            video_id: "33333333333".to_string(),
            title: "Slightly newer coarse date".to_string(),
            published_ms: Some(1_700_500_000_000),
            duration: None,
            cover: None,
        };
        let (rows, _) = assign_monotonic_timestamps_ms(&[v1, v2, v3], 1_700_000_000_000);
        assert!(rows[0].1 > rows[1].1);
        assert!(rows[1].1 > rows[2].1);
    }

    #[test]
    fn parses_channel_metadata_from_browse_page() {
        let page = json!({
            "metadata": {
                "channelMetadataRenderer": {
                    "title": "手刃猫咪TFT",
                    "description": "每周更新",
                    "externalId": "UC_vYbRAMispn8MfMWW0kIWA",
                    "avatar": { "thumbnails": [
                        { "url": "https://yt3.googleusercontent.com/a=s48" },
                        { "url": "//yt3.googleusercontent.com/a=s176" }
                    ] }
                }
            }
        });
        let meta = parse_channel_metadata(&page).expect("channel metadata");
        assert_eq!(meta.title, "手刃猫咪TFT");
        assert_eq!(
            meta.avatar.as_deref(),
            Some("https://yt3.googleusercontent.com/a=s176")
        );
        assert!(parse_channel_metadata(&json!({ "metadata": {} })).is_none());
        assert!(
            parse_channel_metadata(&json!({
                "metadata": { "channelMetadataRenderer": { "title": "  " } }
            }))
            .is_none()
        );
    }

    #[test]
    fn channel_preview_ids_match_rss_parse() {
        let input = "https://www.youtube.com/feeds/videos.xml?channel_id=UC_vYbRAMispn8MfMWW0kIWA";
        let meta = YtChannelMeta {
            title: "手刃猫咪TFT".to_string(),
            avatar: Some("https://yt3.googleusercontent.com/avatar".to_string()),
        };
        let videos = vec![
            YtHistoryVideo {
                video_id: "abcdefghijk".to_string(),
                title: "Newest".to_string(),
                published_ms: Some(1_700_000_000_000),
                duration: Some(600.0),
                cover: Some("https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg".to_string()),
            },
            YtHistoryVideo {
                video_id: "zyxwvutsrqp".to_string(),
                title: "Older".to_string(),
                published_ms: None,
                duration: None,
                cover: None,
            },
        ];
        let (show, eps) = build_channel_preview(input, "UC_vYbRAMispn8MfMWW0kIWA", &meta, &videos, 1_760_000_000_000);
        assert_eq!(Some(show.id.clone()), subcast_core::ops::known_show_id(input));
        assert_eq!(show.id, subcast_core::model::short_hash(input, 16));
        assert_eq!(show.kind, "youtube");
        assert_eq!(show.feed_url, input);
        assert_eq!(show.author.as_deref(), Some("手刃猫咪TFT"));
        assert_eq!(show.cover.as_deref(), Some("https://yt3.googleusercontent.com/avatar"));
        assert_eq!(
            show.link.as_deref(),
            Some("https://www.youtube.com/channel/UC_vYbRAMispn8MfMWW0kIWA")
        );
        assert!(is_youtube_history_show(&show));
        assert_eq!(eps.len(), 2);
        assert_eq!(eps[0].guid, "abcdefghijk");
        assert_eq!(eps[0].video_id.as_deref(), Some("abcdefghijk"));
        assert_eq!(eps[0].link.as_deref(), Some("https://www.youtube.com/watch?v=abcdefghijk"));
        assert_eq!(eps[0].platform.as_deref(), Some("youtube"));
        assert_eq!(eps[0].duration, Some(600.0));
        assert!(eps[0].published.unwrap() > eps[1].published.unwrap());

        // 与 RSS 解析同一频道时，节目与单集编号必须一致，feed 恢复后不会产生重复单集。
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>手刃猫咪TFT</title>
  <link rel="alternate" href="https://www.youtube.com/channel/UC_vYbRAMispn8MfMWW0kIWA"/>
  <author><name>手刃猫咪TFT</name></author>
  <entry>
    <yt:videoId>abcdefghijk</yt:videoId>
    <id>yt:video:abcdefghijk</id>
    <title>Newest</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abcdefghijk"/>
    <published>2026-12-20T08:00:00+00:00</published>
  </entry>
</feed>"#;
        let (rss_show, rss_eps) = subcast_core::feeds::parse_feed(xml, input).expect("rss parse");
        assert_eq!(rss_show.id, show.id);
        assert_eq!(rss_show.kind, show.kind);
        assert_eq!(rss_show.title, show.title);
        assert_eq!(rss_show.author, show.author);
        assert_eq!(rss_eps.len(), 1);
        assert_eq!(rss_eps[0].id, eps[0].id);
        assert_eq!(rss_eps[0].guid, eps[0].guid);
        assert_eq!(rss_eps[0].video_id, eps[0].video_id);
        assert_eq!(rss_eps[0].link, eps[0].link);
    }

    #[test]
    fn fallback_only_accepts_channel_targets() {
        assert!(
            channel_target("https://www.youtube.com/feeds/videos.xml?channel_id=UC_vYbRAMispn8MfMWW0kIWA")
                .is_some()
        );
        assert!(
            channel_target("https://www.youtube.com/feeds/videos.xml?playlist_id=UULF_vYbRAMispn8MfMWW0kIWA")
                .is_some()
        );
        assert!(channel_target("https://www.youtube.com/feeds/videos.xml?playlist_id=PL12345").is_none());
        assert!(channel_target("https://www.youtube.com/watch?v=dQw4w9WgXcQ").is_none());
        assert!(channel_target("https://example.com/feed.xml").is_none());
    }
}
