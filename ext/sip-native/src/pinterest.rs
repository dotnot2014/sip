//! [INPUT]: wk_cookies 读取本机会话与 CSRF 并提供画板页回退。state.http() 复用代理请求 Pinterest 资源接口。social/social_discover 复用搜索与订阅。
//! [OUTPUT]: search_pinterest 提供原生图片/作者/画板检索；search_people_live/search_pins_content 接入统一搜索；my_subscriptions 拉取关注作者与公开画板。
//! [POS]: Pinterest 原生数据层。搜索走匿名或登录态资源接口，订阅日常刷新继续走公开 RSS。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    social::{SocialSearchPerson, SocialTarget},
    social_discover::SocialContentItem,
    state::SipState,
    wk_cookies,
};
use anyhow::{Result, anyhow, bail};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::time::{Duration, Instant};

const DESKTOP_SAFARI_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const ANON_TTL: Duration = Duration::from_secs(15 * 60);

struct AnonSession {
    cookie_header: String,
    csrf_token: String,
    fetched_at: Instant,
}

static ANON_SESSION: Lazy<Mutex<Option<AnonSession>>> = Lazy::new(|| Mutex::new(None));

pub(crate) fn target(parts: &[&str]) -> Option<SocialTarget> {
    let user = parts.first()?.to_ascii_lowercase();
    if user.is_empty()
        || !user.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        || matches!(
            user.as_str(),
            "pin"
                | "ideas"
                | "search"
                | "today"
                | "explore"
                | "settings"
                | "login"
                | "business"
                | "categories"
                | "shopping"
                | "videos"
                | "home"
                | "signup"
                | "boards"
                | "topics"
                | "discover"
        )
    {
        return None;
    }
    let (path, handle) = match parts {
        [_] | [_, "feed.rss"] => ("feed".to_string(), format!("@{user}")),
        [_, slug] => {
            let raw = slug.strip_suffix(".rss").unwrap_or(slug);
            let board = urlencoding::decode(raw).ok()?.to_lowercase();
            if board.is_empty()
                || board.starts_with('_')
                || board == "feed"
                || !board
                    .chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
            {
                return None;
            }
            (
                urlencoding::encode(&board).into_owned(),
                format!("@{user}/{board}"),
            )
        }
        _ => return None,
    };
    Some(SocialTarget::DirectFeed {
        url: format!("https://www.pinterest.com/{user}/{path}.rss"),
        platform: "pinterest".into(),
        handle,
    })
}

pub(crate) fn large_image(url: &str) -> String {
    url.strip_prefix("https://i.pinimg.com/236x/")
        .map(|path| format!("https://i.pinimg.com/736x/{path}"))
        .unwrap_or_else(|| url.to_owned())
}

fn format_count(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}K", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

fn truncate_chars(s: &str, max: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        trimmed.chars().take(max).collect()
    }
}

fn extract_bookmark(resp: &Value) -> Option<String> {
    let candidates = [
        resp.pointer("/resource_response/bookmark"),
        resp.pointer("/resource_response/data/bookmark"),
        resp.pointer("/resource/options/bookmarks/0"),
    ];
    for c in candidates {
        if let Some(bm) = c.and_then(Value::as_str).map(str::trim) {
            if !bm.is_empty() && bm != "-end-" {
                return Some(bm.to_string());
            }
        }
    }
    None
}

async fn bootstrap_anon_session(state: &SipState) -> Result<(String, String)> {
    let resp = state
        .http()
        .get("https://www.pinterest.com/")
        .header("User-Agent", DESKTOP_SAFARI_UA)
        .header("Accept-Language", "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7")
        .send()
        .await?;
    let mut jar: BTreeMap<String, String> = BTreeMap::new();
    for val in resp.headers().get_all(reqwest::header::SET_COOKIE) {
        if let Ok(s) = val.to_str() {
            let pair = s.split(';').next().unwrap_or("").trim();
            if let Some((k, v)) = pair.split_once('=') {
                let k = k.trim();
                let v = v.trim();
                if !k.is_empty() && !v.is_empty() {
                    jar.insert(k.to_string(), v.to_string());
                }
            }
        }
    }
    let csrf = jar
        .get("csrftoken")
        .cloned()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("无法初始化 Pinterest 匿名会话"))?;
    let cookie_header = jar
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ");
    *ANON_SESSION.lock() = Some(AnonSession {
        cookie_header: cookie_header.clone(),
        csrf_token: csrf.clone(),
        fetched_at: Instant::now(),
    });
    Ok((cookie_header, csrf))
}

async fn session_headers(state: &SipState, require_auth: bool) -> Result<(String, String, bool)> {
    if let Some((cookie, csrf)) = wk_cookies::extract_pinterest_session_headers() {
        return Ok((cookie, csrf, true));
    }
    if require_auth {
        bail!("Pinterest 登录已失效");
    }
    if let Some(cached) = ANON_SESSION
        .lock()
        .as_ref()
        .filter(|s| s.fetched_at.elapsed() < ANON_TTL)
        .map(|s| (s.cookie_header.clone(), s.csrf_token.clone()))
    {
        return Ok((cached.0, cached.1, false));
    }
    let (cookie, csrf) = bootstrap_anon_session(state).await?;
    Ok((cookie, csrf, false))
}

async fn call_resource(
    state: &SipState,
    resource: &str,
    source_url: &str,
    pws_handler: &str,
    options: Value,
    require_auth: bool,
) -> Result<Value> {
    let data = json!({ "options": options, "context": {} }).to_string();
    let url = format!(
        "https://www.pinterest.com/resource/{resource}/get/?source_url={}&data={}",
        urlencoding::encode(source_url),
        urlencoding::encode(&data)
    );
    let mut retried_anon = false;
    loop {
        let (cookie_header, csrf, used_user_auth) = session_headers(state, require_auth).await?;
        let resp = state
            .http()
            .get(&url)
            .header("User-Agent", DESKTOP_SAFARI_UA)
            .header("Accept", "application/json, text/javascript, */*, q=0.01")
            .header("Accept-Language", "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7")
            .header("X-Requested-With", "XMLHttpRequest")
            .header("X-Pinterest-AppState", "active")
            .header("X-Pinterest-Source-Url", source_url)
            .header("X-Pinterest-PWS-Handler", pws_handler)
            .header("X-CSRFToken", csrf)
            .header("Cookie", cookie_header)
            .header("Referer", "https://www.pinterest.com/")
            .send()
            .await?;
        let status = resp.status();
        if status.as_u16() == 429 {
            bail!("Pinterest 限制访问频率 (HTTP 429)");
        }
        if (status.as_u16() == 401 || status.as_u16() == 403)
            && !require_auth
            && !used_user_auth
            && !retried_anon
        {
            *ANON_SESSION.lock() = None;
            retried_anon = true;
            let _ = bootstrap_anon_session(state).await?;
            continue;
        }
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            bail!(
                "Pinterest 请求失败 (HTTP {}): {}",
                status.as_u16(),
                truncate_chars(&body, 160)
            );
        }
        let val: Value = resp.json().await?;
        return Ok(val);
    }
}

fn pin_image_info(images: &Value) -> Option<(String, Option<u64>, Option<u64>)> {
    for key in ["736x", "474x", "orig", "236x"] {
        if let Some(obj) = images.get(key) {
            if let Some(url) = obj.get("url").and_then(Value::as_str).map(str::trim) {
                if url.starts_with("https://i.pinimg.com/") {
                    let w = obj.get("width").and_then(Value::as_u64);
                    let h = obj.get("height").and_then(Value::as_u64);
                    return Some((url.to_string(), w, h));
                }
            }
        }
    }
    None
}

fn board_target_from_url_path(path: &str) -> Option<SocialTarget> {
    let clean = path.split(['?', '#']).next().unwrap_or("");
    let parts: Vec<&str> = clean.trim_matches('/').split('/').collect();
    if parts.len() != 2 {
        return None;
    }
    target(&parts)
}

fn pick_previews(item: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(arr) = item
        .pointer("/recent_pin_images/192x")
        .and_then(Value::as_array)
    {
        for entry in arr {
            if let Some(u) = entry.get("url").and_then(Value::as_str) {
                if u.starts_with("https://i.pinimg.com/") && seen.insert(u.to_string()) {
                    out.push(u.to_string());
                    if out.len() >= 3 {
                        return out;
                    }
                }
            }
        }
    }
    if let Some(arr) = item.get("pin_thumbnail_urls").and_then(Value::as_array) {
        for entry in arr {
            if let Some(u) = entry.as_str() {
                if u.starts_with("https://i.pinimg.com/") && seen.insert(u.to_string()) {
                    out.push(u.to_string());
                    if out.len() >= 3 {
                        return out;
                    }
                }
            }
        }
    }
    out
}

pub(crate) fn parse_pin_results(results: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    let mut seen_ids = HashSet::new();
    let mut seen_imgs = HashSet::new();
    for item in results {
        if item.get("type").and_then(Value::as_str) != Some("pin") {
            continue;
        }
        if item.get("is_promoted").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let Some(id) = item
            .get("id")
            .and_then(|v| {
                v.as_str()
                    .map(str::to_string)
                    .or_else(|| v.as_u64().map(|n| n.to_string()))
            })
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(images) = item.get("images") else {
            continue;
        };
        let Some((img, width, height)) = pin_image_info(images) else {
            continue;
        };
        if !seen_ids.insert(id.clone()) || !seen_imgs.insert(img.clone()) {
            continue;
        }
        let raw_title = [
            item.get("grid_title").and_then(Value::as_str),
            item.get("title").and_then(Value::as_str),
            item.get("description").and_then(Value::as_str),
            item.get("seo_alt_text").and_then(Value::as_str),
        ]
        .into_iter()
        .flatten()
        .map(str::trim)
        .find(|s| !s.is_empty())
        .unwrap_or("Pinterest");
        let title = truncate_chars(raw_title, 160);
        let link = format!("https://www.pinterest.com/pin/{id}/");

        let pinner = item
            .get("pinner")
            .or_else(|| item.get("native_creator"))
            .filter(|v| v.is_object());
        let (author_name, author_handle, author_url, author_avatar) = if let Some(p) = pinner {
            let username = p
                .get("username")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if let Some(t) = target(&[username]) {
                let full = p
                    .get("full_name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(username);
                let avatar = p
                    .get("image_large_url")
                    .or_else(|| p.get("image_medium_url"))
                    .and_then(Value::as_str)
                    .filter(|s| s.starts_with("https://"))
                    .map(str::to_string);
                (
                    Some(truncate_chars(full, 80)),
                    Some(format!("@{}", username.to_ascii_lowercase())),
                    Some(t.canonical_url()),
                    avatar,
                )
            } else {
                (None, None, None, None)
            }
        } else {
            (None, None, None, None)
        };

        let (board_title, board_url) = if let Some(b) = item.get("board").filter(|v| v.is_object()) {
            let path = b.get("url").and_then(Value::as_str).unwrap_or("");
            if let Some(t) = board_target_from_url_path(path) {
                let name = b
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| truncate_chars(s, 120));
                (name, Some(t.canonical_url()))
            } else {
                (None, None)
            }
        } else {
            (None, None)
        };

        out.push(json!({
            "id": id,
            "title": title,
            "image": img,
            "width": width,
            "height": height,
            "link": link,
            "authorName": author_name,
            "authorHandle": author_handle,
            "authorUrl": author_url,
            "authorAvatar": author_avatar,
            "boardTitle": board_title,
            "boardUrl": board_url,
        }));
    }
    out
}

pub(crate) fn parse_user_results(results: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in results {
        if item.get("is_ads_only_profile").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let Some(username) = item
            .get("username")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let Some(t) = target(&[username]) else {
            continue;
        };
        let feed_url = t.canonical_url();
        if !seen.insert(feed_url.clone()) {
            continue;
        }
        let handle = format!("@{}", username.to_ascii_lowercase());
        let full_name = item
            .get("full_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&handle);
        if crate::social_filter::is_nsfw_profile(full_name, &handle, "") {
            continue;
        }
        let avatar = item
            .get("image_xlarge_url")
            .or_else(|| item.get("image_large_url"))
            .or_else(|| item.get("image_medium_url"))
            .and_then(Value::as_str)
            .filter(|s| s.starts_with("https://"))
            .map(str::to_string);
        let follower_count = item.get("follower_count").and_then(Value::as_u64);
        let pin_count = item.get("pin_count").and_then(Value::as_u64);
        let board_count = item.get("board_count").and_then(Value::as_u64);
        let previews = pick_previews(item);
        out.push(json!({
            "username": username.to_ascii_lowercase(),
            "fullName": truncate_chars(full_name, 100),
            "handle": handle,
            "feedUrl": feed_url,
            "avatar": avatar,
            "followers": follower_count.map(format_count),
            "followerCount": follower_count,
            "pinCount": pin_count,
            "boardCount": board_count,
            "previews": previews,
        }));
    }
    out
}

pub(crate) fn parse_board_results(results: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in results {
        if let Some(privacy) = item.get("privacy").and_then(Value::as_str) {
            if !privacy.eq_ignore_ascii_case("public") {
                continue;
            }
        }
        let Some(path) = item.get("url").and_then(Value::as_str) else {
            continue;
        };
        let Some(t) = board_target_from_url_path(path) else {
            continue;
        };
        let feed_url = t.canonical_url();
        if !seen.insert(feed_url.clone()) {
            continue;
        }
        let title = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Pinterest Board");
        let description = item
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, 180));
        if crate::social_filter::is_nsfw_profile(
            title,
            &feed_url,
            description.as_deref().unwrap_or(""),
        ) {
            continue;
        }
        let cover = item
            .get("image_cover_hd_url")
            .or_else(|| item.pointer("/cover_images/400x300/url"))
            .or_else(|| item.get("image_cover_url"))
            .or_else(|| item.get("image_thumbnail_url"))
            .and_then(Value::as_str)
            .filter(|s| s.starts_with("https://"))
            .map(str::to_string);
        let owner = item.get("owner").filter(|v| v.is_object());
        let owner_name = owner
            .and_then(|o| o.get("full_name").or_else(|| o.get("username")))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, 80));
        let owner_handle = owner
            .and_then(|o| o.get("username"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("@{}", s.to_ascii_lowercase()));
        let owner_avatar = owner
            .and_then(|o| o.get("image_large_url").or_else(|| o.get("image_medium_url")))
            .and_then(Value::as_str)
            .filter(|s| s.starts_with("https://"))
            .map(str::to_string);
        let pin_count = item.get("pin_count").and_then(Value::as_u64);
        let previews = pick_previews(item);
        out.push(json!({
            "title": truncate_chars(title, 140),
            "description": description,
            "feedUrl": feed_url,
            "pinCount": pin_count,
            "cover": cover,
            "ownerName": owner_name,
            "ownerHandle": owner_handle,
            "ownerAvatar": owner_avatar,
            "previews": previews,
        }));
    }
    out
}

pub(crate) async fn search_pinterest(
    state: &SipState,
    query: &str,
    kind: &str,
    bookmark: Option<&str>,
    page_size: usize,
) -> Result<Value> {
    let scope = match kind.trim().to_ascii_lowercase().as_str() {
        "users" | "profiles" | "people" => "users",
        "boards" => "boards",
        _ => "pins",
    };
    let term = query.trim().trim_start_matches('@').trim();
    if term.is_empty() {
        return Ok(json!({
            "kind": scope,
            "query": "",
            "bookmark": Value::Null,
            "pins": [],
            "users": [],
            "boards": [],
        }));
    }
    let size = page_size.clamp(10, 40);
    let mut options = json!({
        "query": term,
        "scope": scope,
        "page_size": size,
    });
    if let Some(bm) = bookmark.map(str::trim).filter(|s| !s.is_empty()) {
        options["bookmarks"] = json!([bm]);
    }
    let source_url = format!("/search/{scope}/?q={}", urlencoding::encode(term));
    let resp = call_resource(
        state,
        "BaseSearchResource",
        &source_url,
        "www/search/[scope].js",
        options,
        false,
    )
    .await?;
    let next_bm = extract_bookmark(&resp);
    let raw_items = resp
        .pointer("/resource_response/data/results")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let (pins, users, boards) = match scope {
        "users" => (Vec::new(), parse_user_results(raw_items), Vec::new()),
        "boards" => (Vec::new(), Vec::new(), parse_board_results(raw_items)),
        _ => (parse_pin_results(raw_items), Vec::new(), Vec::new()),
    };
    Ok(json!({
        "kind": scope,
        "query": term,
        "bookmark": next_bm,
        "pins": pins,
        "users": users,
        "boards": boards,
    }))
}

pub(crate) async fn search_people_live(
    state: &SipState,
    query: &str,
    max_items: usize,
) -> Vec<SocialSearchPerson> {
    let user_limit = max_items.clamp(6, 20);
    let want_boards = max_items >= 10;
    let board_limit = (max_items / 2).clamp(4, 10);
    let (users_res, boards_res) = tokio::join!(
        search_pinterest(state, query, "users", None, user_limit),
        async {
            if want_boards {
                Some(search_pinterest(state, query, "boards", None, board_limit).await)
            } else {
                None
            }
        }
    );
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Ok(val) = users_res {
        if let Some(arr) = val.get("users").and_then(Value::as_array) {
            for u in arr {
                let Some(feed_url) = u.get("feedUrl").and_then(Value::as_str) else {
                    continue;
                };
                if !seen.insert(feed_url.to_ascii_lowercase()) {
                    continue;
                }
                let handle = u
                    .get("handle")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let name = u
                    .get("fullName")
                    .and_then(Value::as_str)
                    .unwrap_or(&handle)
                    .to_string();
                let mut stats_parts = Vec::new();
                if let Some(n) = u.get("pinCount").and_then(Value::as_u64) {
                    stats_parts.push(format!("{} Pins", format_count(n)));
                }
                if let Some(n) = u.get("boardCount").and_then(Value::as_u64) {
                    stats_parts.push(format!("{n} 个画板"));
                }
                let bio = if stats_parts.is_empty() {
                    "Pinterest 创作者公开图库".to_string()
                } else {
                    stats_parts.join(" · ")
                };
                out.push(SocialSearchPerson {
                    id: format!("pin:user:{handle}"),
                    platform: "pinterest".to_string(),
                    name,
                    handle,
                    bio,
                    avatar: u.get("avatar").and_then(Value::as_str).map(str::to_string),
                    followers: u
                        .get("followers")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    input_url: feed_url.to_string(),
                    category: "Pinterest 作者".to_string(),
                    curated: false,
                    subscribed: false,
                });
            }
        }
    }
    if let Some(Ok(val)) = boards_res {
        if let Some(arr) = val.get("boards").and_then(Value::as_array) {
            for b in arr {
                let Some(feed_url) = b.get("feedUrl").and_then(Value::as_str) else {
                    continue;
                };
                if !seen.insert(feed_url.to_ascii_lowercase()) {
                    continue;
                }
                let title = b
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Pinterest Board")
                    .to_string();
                let owner_handle = b
                    .get("ownerHandle")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let desc = b.get("description").and_then(Value::as_str).unwrap_or("");
                let pin_text = b
                    .get("pinCount")
                    .and_then(Value::as_u64)
                    .map(|n| format!("{} Pins", format_count(n)));
                let bio = if !desc.is_empty() {
                    desc.to_string()
                } else {
                    pin_text.unwrap_or_else(|| "Pinterest 公开画板".to_string())
                };
                out.push(SocialSearchPerson {
                    id: format!("pin:board:{feed_url}"),
                    platform: "pinterest".to_string(),
                    name: title,
                    handle: if owner_handle.is_empty() {
                        "公开画板".to_string()
                    } else {
                        owner_handle
                    },
                    bio,
                    avatar: b
                        .get("cover")
                        .or_else(|| b.get("ownerAvatar"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    followers: b
                        .get("pinCount")
                        .and_then(Value::as_u64)
                        .map(|n| format!("{} Pins", format_count(n))),
                    input_url: feed_url.to_string(),
                    category: "Pinterest 画板".to_string(),
                    curated: false,
                    subscribed: false,
                });
            }
        }
    }
    out.truncate(max_items);
    out
}

pub(crate) async fn search_pins_content(
    state: &SipState,
    query: &str,
    limit: usize,
) -> Vec<SocialContentItem> {
    let Ok(val) = search_pinterest(state, query, "pins", None, limit.clamp(8, 25)).await else {
        return Vec::new();
    };
    val.get("pins")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(limit)
        .filter_map(|p| {
            let id = p.get("id").and_then(Value::as_str)?;
            let url = p.get("link").and_then(Value::as_str)?;
            let title = p
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("Pinterest");
            let image = p.get("image").and_then(Value::as_str).map(str::to_string);
            let author = p
                .get("authorName")
                .or_else(|| p.get("authorHandle"))
                .and_then(Value::as_str)
                .unwrap_or("Pinterest")
                .to_string();
            let author_url = p
                .get("authorUrl")
                .or_else(|| p.get("boardUrl"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let snippet = p
                .get("boardTitle")
                .and_then(Value::as_str)
                .map(|b| format!("画板：{b}"))
                .unwrap_or_default();
            Some(SocialContentItem {
                id: format!("pin:{id}"),
                platform: "pinterest".to_string(),
                title: title.to_string(),
                snippet,
                url: url.to_string(),
                author,
                author_url,
                published_text: None,
                metrics_text: None,
                cover: image,
                media_kind: "post".to_string(),
            })
        })
        .collect()
}

// -- 仅桌面请求。网页会话不进入订阅客户端。 --
const PAGE: &str = include_str!("pinterest_boards.js");

fn scan(path: &str, owner: &str) -> Option<Value> {
    let script = PAGE.replace("BOARD_OWNER", &serde_json::to_string(owner).ok()?);
    let url = format!("https://www.pinterest.com/{path}");
    wk_cookies::fetch_page_via_wkwebview(&url, &script, 18_000)
}

fn account_from(page: &Value) -> Option<String> {
    let user = page["account"].as_str()?.to_ascii_lowercase();
    if user.len() > 80 || user == "me" || user.starts_with('_') {
        return None;
    }
    target(&[&user])?;
    Some(user)
}

fn board_list(account: &str, page: &Value) -> Result<Value> {
    if account_from(page).as_deref() != Some(account) || page["present"] != true {
        bail!("无法确认 Pinterest 画板列表");
    }
    let mut seen = HashSet::new();
    let mut boards = Vec::new();
    for item in page["boards"].as_array().into_iter().flatten() {
        let Some(path) = item["path"].as_str() else {
            continue;
        };
        let parts: Vec<_> = path.trim_matches('/').split('/').collect();
        let [owner, slug] = parts.as_slice() else {
            continue;
        };
        if !owner.eq_ignore_ascii_case(account) || slug.ends_with(".rss") {
            continue;
        }
        let Some(board) = target(&parts) else {
            continue;
        };
        let url = board.canonical_url();
        if seen.insert(url.clone()) {
            let title = item["title"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(slug);
            boards.push(json!({"title":title.chars().take(180).collect::<String>(), "url":url}));
        }
    }
    Ok(json!({
        "account": account, "boards": boards, "partial": page["ready"] != true,
        "hidden": page["hidden"] == true,
    }))
}

fn valid_account_name(raw: &str) -> Option<String> {
    let user = raw.trim().to_ascii_lowercase();
    if user.is_empty() || user.len() > 80 || user == "me" || user.starts_with('_') {
        return None;
    }
    target(&[&user])?;
    Some(user)
}

async fn resolve_signed_in_account(state: &SipState) -> Result<String> {
    if let Ok(resp) = call_resource(
        state,
        "UserSettingsResource",
        "/settings/",
        "www/settings.js",
        json!({}),
        true,
    )
    .await
    {
        if let Some(raw) = resp
            .pointer("/resource_response/data/username")
            .and_then(Value::as_str)
        {
            if let Some(user) = valid_account_name(raw) {
                return Ok(user);
            }
        }
    }
    let fallback = tokio::task::spawn_blocking(|| {
        ["me/", "", "settings/edit-profile/"]
            .into_iter()
            .find_map(|path| account_from(&scan(path, "")?))
    })
    .await
    .ok()
    .flatten();
    fallback.ok_or_else(|| anyhow!("无法识别 Pinterest 登录账号"))
}

async fn fetch_following_items(state: &SipState, account: &str) -> (Vec<Value>, bool) {
    let mut items = Vec::new();
    let mut seen = HashSet::new();
    let mut bookmark: Option<String> = None;
    let mut partial = false;
    let source_url = format!("/{account}/following/");
    for page in 0..4 {
        let mut options = json!({
            "username": account,
            "page_size": 50,
        });
        if let Some(ref bm) = bookmark {
            options["bookmarks"] = json!([bm]);
        }
        let resp = match call_resource(
            state,
            "UserFollowingResource",
            &source_url,
            "www/[username]/following.js",
            options,
            true,
        )
        .await
        {
            Ok(v) => v,
            Err(_) => {
                partial = true;
                break;
            }
        };
        let raw = resp
            .pointer("/resource_response/data")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        if raw.is_empty() {
            break;
        }
        for u in parse_user_results(raw) {
            let Some(url) = u.get("feedUrl").and_then(Value::as_str) else {
                continue;
            };
            if !seen.insert(url.to_ascii_lowercase()) {
                continue;
            }
            items.push(json!({
                "title": u.get("fullName").and_then(Value::as_str).unwrap_or(url),
                "handle": u.get("handle"),
                "url": url,
                "avatar": u.get("avatar"),
                "followers": u.get("followers"),
                "pinCount": u.get("pinCount"),
                "kind": "user",
            }));
        }
        bookmark = extract_bookmark(&resp);
        if bookmark.is_none() {
            break;
        }
        if page == 3 {
            partial = true;
        }
    }

    // Best-effort: include followed public boards in the same "following" list.
    if let Ok(resp) = call_resource(
        state,
        "BoardFollowingResource",
        &source_url,
        "www/[username]/following.js",
        json!({ "username": account, "page_size": 50 }),
        true,
    )
    .await
    {
        let raw = resp
            .pointer("/resource_response/data")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        for b in parse_board_results(raw) {
            let Some(url) = b.get("feedUrl").and_then(Value::as_str) else {
                continue;
            };
            if !seen.insert(url.to_ascii_lowercase()) {
                continue;
            }
            items.push(json!({
                "title": b.get("title").and_then(Value::as_str).unwrap_or(url),
                "handle": b.get("ownerHandle"),
                "url": url,
                "cover": b.get("cover"),
                "pinCount": b.get("pinCount"),
                "kind": "board",
            }));
        }
    }
    (items, partial)
}

async fn fetch_my_boards_api(state: &SipState, account: &str) -> Result<(Vec<Value>, bool, bool)> {
    let mut boards = Vec::new();
    let mut seen = HashSet::new();
    let mut bookmark: Option<String> = None;
    let mut hidden = false;
    let mut partial = false;
    let source_url = format!("/{account}/");
    for page in 0..4 {
        let mut options = json!({
            "username": account,
            "field_set_key": "profile_grid_item",
            "page_size": 50,
            "include_archived": false,
        });
        if let Some(ref bm) = bookmark {
            options["bookmarks"] = json!([bm]);
        }
        let resp = match call_resource(
            state,
            "BoardsResource",
            &source_url,
            "www/[username].js",
            options,
            true,
        )
        .await
        {
            Ok(v) => v,
            Err(e) => {
                if page == 0 {
                    return Err(e);
                }
                partial = true;
                break;
            }
        };
        let raw = resp
            .pointer("/resource_response/data")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        if raw.is_empty() {
            break;
        }
        for item in raw {
            if let Some(privacy) = item.get("privacy").and_then(Value::as_str) {
                if !privacy.eq_ignore_ascii_case("public") {
                    hidden = true;
                    continue;
                }
            }
            let Some(path) = item.get("url").and_then(Value::as_str) else {
                continue;
            };
            let Some(t) = board_target_from_url_path(path) else {
                continue;
            };
            let url = t.canonical_url();
            if !seen.insert(url.to_ascii_lowercase()) {
                continue;
            }
            let title = item
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Pinterest Board");
            let cover = item
                .get("image_cover_hd_url")
                .or_else(|| item.pointer("/cover_images/400x300/url"))
                .or_else(|| item.get("image_cover_url"))
                .or_else(|| item.get("image_thumbnail_url"))
                .and_then(Value::as_str)
                .filter(|s| s.starts_with("https://"))
                .map(str::to_string);
            let pin_count = item.get("pin_count").and_then(Value::as_u64);
            boards.push(json!({
                "title": truncate_chars(title, 180),
                "url": url,
                "cover": cover,
                "pinCount": pin_count,
                "kind": "board",
            }));
        }
        bookmark = extract_bookmark(&resp);
        if bookmark.is_none() {
            break;
        }
        if page == 3 {
            partial = true;
        }
    }
    Ok((boards, hidden, partial))
}

async fn fallback_boards_dom(account: String) -> Result<Value> {
    tokio::task::spawn_blocking(move || {
        for path in [format!("{account}/_saved/"), format!("{account}/")] {
            let Some(page) = scan(&path, &account) else {
                continue;
            };
            if page["blocked"] == true {
                bail!("请检查 Pinterest 登录状态");
            }
            if let Ok(mut result) = board_list(&account, &page) {
                if !path.ends_with("/_saved/") {
                    result["partial"] = json!(true);
                }
                return Ok(result);
            }
        }
        bail!("画板暂时无法读取")
    })
    .await?
}

pub(crate) async fn my_subscriptions(state: &SipState) -> Result<String> {
    let signed_in = || wk_cookies::has_pinterest_session(&wk_cookies::read_all_wk_cookies());
    if !signed_in() {
        bail!("Pinterest 登录已失效");
    }
    let account = resolve_signed_in_account(state).await?;
    let (following, following_partial) = fetch_following_items(state, &account).await;
    if !signed_in() {
        bail!("请检查 Pinterest 登录状态");
    }
    match fetch_my_boards_api(state, &account).await {
        Ok((boards, hidden, boards_partial)) => Ok(json!({
            "account": account,
            "following": following,
            "boards": boards,
            "partial": boards_partial || following_partial,
            "hidden": hidden,
        })
        .to_string()),
        Err(_) => {
            if let Ok(mut dom) = fallback_boards_dom(account.clone()).await {
                dom["following"] = json!(following);
                if following_partial {
                    dom["partial"] = json!(true);
                }
                Ok(dom.to_string())
            } else if !following.is_empty() {
                Ok(json!({
                    "account": account,
                    "following": following,
                    "boards": [],
                    "partial": true,
                    "hidden": false,
                })
                .to_string())
            } else {
                bail!("画板暂时无法读取")
            }
        }
    }
}

#[allow(dead_code)]
pub(crate) fn my_boards() -> Result<String> {
    let signed_in = || wk_cookies::has_pinterest_session(&wk_cookies::read_all_wk_cookies());
    if !signed_in() {
        bail!("Pinterest 登录已失效");
    }
    let account = ["me/", "", "settings/edit-profile/"]
        .into_iter()
        .find_map(|path| account_from(&scan(path, "")?))
        .ok_or_else(|| anyhow::anyhow!("无法识别 Pinterest 登录账号"))?;
    for path in [format!("{account}/_saved/"), format!("{account}/")] {
        let Some(page) = scan(&path, &account) else {
            continue;
        };
        if page["blocked"] == true || !signed_in() {
            bail!("请检查 Pinterest 登录状态");
        }
        if let Ok(mut result) = board_list(&account, &page) {
            if !path.ends_with("/_saved/") {
                result["partial"] = json!(true);
            }
            return Ok(result.to_string());
        }
    }
    bail!("画板暂时无法读取")
}

#[cfg(test)]
mod tests {
    use crate::social::{preview_social, resolve_social_target, subscribe_social};

    #[test]
    fn pinterest_boards_only_keep_distinct_owner_feeds() {
        let page = serde_json::json!({
            "account":"Joe", "present":true, "ready":false, "hidden":true, "boards":[
                {"title":"  色彩 ", "path":"/Joe/设计/"},
                {"title":"重复", "path":"/joe/%E8%AE%BE%E8%AE%A1/"},
                {"title":"另一个账号", "path":"/other/board/"},
                {"path":"/joe/_saved/"}, {"path":"/joe/feed.rss"}, {"path":"/joe/one/two/"},
                {"path":"/joe/test%2Fbad/"}, {"path":"https://example.org/joe/board/"},
                {"title":"Photography", "path":"/joe/winter/"}
            ]
        });
        let result = super::board_list("joe", &page).unwrap();
        assert_eq!(result["boards"].as_array().unwrap().len(), 2);
        assert_eq!(result["boards"][0]["title"], "色彩");
        assert_eq!(
            result["boards"][0]["url"],
            "https://www.pinterest.com/joe/%E8%AE%BE%E8%AE%A1.rss"
        );
        assert_eq!(result["partial"], true);
        assert_eq!(result["hidden"], true);
        assert!(super::board_list("other", &page).is_err());
        assert!(super::account_from(&serde_json::json!({"account":"me"})).is_none());
        assert!(super::account_from(&serde_json::json!({"account":"joe/blog"})).is_none());
    }

    #[test]
    fn pinterest_addresses_round_trip() {
        for (url, path) in [
            ("pinterest.com/Unsplash/?ref=home", "unsplash/feed.rss"),
            (
                "https://www.pinterest.com/Contemporist/Architecture/",
                "contemporist/architecture.rss",
            ),
            (
                "https://www.pinterest.com/joe/设计/",
                "joe/%E8%AE%BE%E8%AE%A1.rss",
            ),
        ] {
            let target = resolve_social_target(url).unwrap();
            assert_eq!(target.platform(), "pinterest");
            let canonical = format!("https://www.pinterest.com/{path}");
            assert_eq!(target.canonical_url(), canonical);
            assert_eq!(
                target.feed_identity(),
                resolve_social_target(&canonical).unwrap().feed_identity()
            );
        }
        for path in [
            "",
            "search/pins",
            "pin/12345",
            "ideas/art/123",
            "joe/_saved",
            "joe/a%2Fb",
        ] {
            assert!(resolve_social_target(&format!("https://pinterest.com/{path}")).is_none());
        }
        assert!(resolve_social_target("https://pinterest.com.example.org/user/").is_none());
        assert_eq!(
            super::large_image("https://i.pinimg.com/236x/a.jpg"),
            "https://i.pinimg.com/736x/a.jpg"
        );
    }

    #[test]
    fn parses_search_pins_users_and_boards() {
        let raw_pins = vec![
            serde_json::json!({ "id": "1", "type": "story", "title": { "text": "Featured" } }),
            serde_json::json!({
                "id": "2",
                "type": "pin",
                "is_promoted": true,
                "images": { "736x": { "url": "https://i.pinimg.com/736x/ad.jpg" } }
            }),
            serde_json::json!({
                "id": "pin_100",
                "type": "pin",
                "is_promoted": false,
                "grid_title": "Minimal Living Room",
                "title": { "text": "ignored" },
                "images": {
                    "236x": { "url": "https://i.pinimg.com/236x/a.jpg", "width": 236, "height": 354 },
                    "736x": { "url": "https://i.pinimg.com/736x/a.jpg", "width": 736, "height": 1104 }
                },
                "pinner": {
                    "username": "Contemporist",
                    "full_name": "Contemporist",
                    "image_large_url": "https://i.pinimg.com/140x140_RS/avatar.jpg"
                },
                "board": {
                    "name": "Architecture",
                    "url": "/Contemporist/Architecture/"
                }
            }),
            // Duplicate image URL should be skipped
            serde_json::json!({
                "id": "pin_101",
                "type": "pin",
                "images": { "736x": { "url": "https://i.pinimg.com/736x/a.jpg" } }
            }),
        ];
        let pins = super::parse_pin_results(&raw_pins);
        assert_eq!(pins.len(), 1);
        assert_eq!(pins[0]["id"], "pin_100");
        assert_eq!(pins[0]["title"], "Minimal Living Room");
        assert_eq!(pins[0]["image"], "https://i.pinimg.com/736x/a.jpg");
        assert_eq!(pins[0]["link"], "https://www.pinterest.com/pin/pin_100/");
        assert_eq!(
            pins[0]["authorUrl"],
            "https://www.pinterest.com/contemporist/feed.rss"
        );
        assert_eq!(
            pins[0]["boardUrl"],
            "https://www.pinterest.com/contemporist/architecture.rss"
        );

        let raw_users = vec![
            serde_json::json!({
                "username": "DesignBoom",
                "full_name": "designboom",
                "follower_count": 12500,
                "pin_count": 3200,
                "board_count": 18,
                "image_xlarge_url": "https://i.pinimg.com/280x280_RS/u.jpg",
                "recent_pin_images": {
                    "192x": [
                        { "url": "https://i.pinimg.com/192x/1.jpg" },
                        { "url": "https://i.pinimg.com/192x/2.jpg" }
                    ]
                }
            }),
            serde_json::json!({
                "username": "ad_profile",
                "is_ads_only_profile": true,
                "full_name": "Ad"
            }),
        ];
        let users = super::parse_user_results(&raw_users);
        assert_eq!(users.len(), 1);
        assert_eq!(users[0]["handle"], "@designboom");
        assert_eq!(users[0]["followers"], "12.5K");
        assert_eq!(
            users[0]["feedUrl"],
            "https://www.pinterest.com/designboom/feed.rss"
        );
        assert_eq!(users[0]["previews"].as_array().unwrap().len(), 2);

        let raw_boards = vec![
            serde_json::json!({
                "name": "Nordic Homes",
                "url": "/studio_a/nordic-homes/",
                "privacy": "public",
                "pin_count": 420,
                "image_cover_hd_url": "https://i.pinimg.com/474x/c.jpg",
                "owner": { "username": "studio_a", "full_name": "Studio A" }
            }),
            serde_json::json!({
                "name": "Secret Board",
                "url": "/studio_a/secret-board/",
                "privacy": "secret",
                "pin_count": 10
            }),
        ];
        let boards = super::parse_board_results(&raw_boards);
        assert_eq!(boards.len(), 1);
        assert_eq!(boards[0]["title"], "Nordic Homes");
        assert_eq!(
            boards[0]["feedUrl"],
            "https://www.pinterest.com/studio_a/nordic-homes.rss"
        );
        assert_eq!(boards[0]["ownerHandle"], "@studio_a");
        assert_eq!(super::extract_bookmark(&serde_json::json!({"resource_response": {"bookmark": "-end-"}})), None);
        assert_eq!(super::extract_bookmark(&serde_json::json!({"resource_response": {"bookmark": "abc"}})), Some("abc".into()));
    }

    #[test]
    #[ignore = "手动验收 Pinterest 搜索接口，需要联网"]
    fn pinterest_live_search() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_state::make_test_state(dir.path());
        state.rt.block_on(async {
            for kind in ["pins", "users", "boards"] {
                let res = super::search_pinterest(&state, "architecture", kind, None, 15)
                    .await
                    .unwrap();
                let count = res[kind].as_array().unwrap().len();
                println!("live search kind={kind} count={count}");
                assert!(count > 0, "expected non-empty results for {kind}");
            }
        });
    }

    #[test]
    #[ignore = "手动验收 Pinterest 公开源，需要联网"]
    fn pinterest_live_preview_and_subscription() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_state::make_test_state(dir.path());
        state.rt.block_on(async {
            let url = "https://www.pinterest.com/contemporist/architecture/";
            let preview = preview_social(&state, url, None).await.unwrap();
            assert_eq!(preview["platform"], "pinterest");
            let articles = preview["articles"].as_array().unwrap();
            assert!(!articles.is_empty());
            let first = &articles[0];
            assert!(
                first["link"]
                    .as_str()
                    .unwrap()
                    .starts_with("https://www.pinterest.com/pin/")
            );
            let meta: serde_json::Value =
                serde_json::from_str(first["socialMetaJson"].as_str().unwrap()).unwrap();
            let src = meta["images"][0].as_str().unwrap();
            assert!(src.starts_with("https://i.pinimg.com/736x/"));
            let image = state
                .http()
                .get(src)
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap();
            assert!(
                image.headers()["content-type"]
                    .to_str()
                    .unwrap()
                    .starts_with("image/")
            );
            let (feed, count) = subscribe_social(&state, url, None, None).await.unwrap();
            assert_eq!(feed.platform, "pinterest");
            assert_eq!(preview["feedUrl"], feed.url);
            assert!(count > 0);
            println!("Pinterest preview={} subscribed={count}", articles.len());
        });
    }
}
