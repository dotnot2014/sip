/**
 * [INPUT]: html_escape 解码去标签后的文本。pinterest 将公开主页和画板映射到社交 RSS。depends on state::SipState, rss_db::{PersonalFeed, RssArticle}, rss_api::{parse_feed_xml, sha256_short}, hn, social_filter, weibo, x_client, xiaohongshu, reqwest, regex, serde_json, chrono
 * [OUTPUT]: Reddit 凭据更新要求登录仍有效。后台查询在退出后丢弃旧结果。社交登录和通用重置保持公众号冷却。exports X / Weibo (users + SuperTopics + live search + following import + resilient longtext hydration + truncation metadata + single-post clip) / Bluesky / Jike (users + topics + live search + following import) / Xiaohongshu (delegated WKWebView search, profile notes & lazy note hydration) social target resolver, live person & topic search, platform connector registry, Bluesky 4-embed extractor, direct/Cookie fetchers, credential & circuit-breaker management, connection test, and unified social AI material builder
 * [POS]: 社交预览与订阅共用文章编号。预览只替换来源编号。预览和单篇直读通过 rss_bookmarks 回填本机收藏，供客户端与 MCP 共用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_api::{parse_feed_xml, sha256_short};
use crate::rss_db::{PersonalFeed, RssArticle};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const KEY_WEIBO_COOKIE: &str = "social_weibo_cookie";
pub const KEY_TWITTERAPI_KEY: &str = "social_twitterapi_key";
pub const KEY_X_COOKIE: &str = "social_x_cookie";
pub const KEY_LAB_BYPASS_BLUESKY_FILTER: &str = "lab_bluesky_bypass_filter";

pub fn bluesky_filter_bypassed(state: &SipState) -> bool {
    state
        .rss_db
        .lock()
        .get_kv(KEY_LAB_BYPASS_BLUESKY_FILTER)
        .as_deref()
        == Some("1")
}

pub fn set_bluesky_filter_bypassed(state: &SipState, enabled: bool) -> Result<()> {
    state
        .rss_db
        .lock()
        .set_kv(KEY_LAB_BYPASS_BLUESKY_FILTER, if enabled { "1" } else { "0" })
}

pub(crate) fn bluesky_filter_reasons(
    labels: Option<&Value>,
    query: &str,
    name: &str,
    handle: &str,
    bio: &str,
) -> Vec<&'static str> {
    let mut reasons = Vec::new();
    if crate::social_filter::has_bluesky_nsfw_label(labels) {
        reasons.push("官方NSFW标签");
    }
    if crate::social_filter::is_nsfw_profile(name, handle, bio) {
        reasons.push("本地NSFW规则");
    }
    if !bluesky_actor_matches_query(query, name, handle, bio) {
        reasons.push("中文子串未命中");
    }
    reasons
}
pub const KEY_JIKE_COOKIE: &str = "social_jike_cookie";
pub const KEY_ZHIHU_COOKIE: &str = "social_zhihu_cookie";
pub const KEY_XHS_COOKIE: &str = "social_xhs_cookie";
pub const KEY_REDDIT_COOKIE: &str = "social_reddit_cookie";

pub(crate) const MOBILE_UA: &str = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
pub(crate) const DESKTOP_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";

pub(crate) fn extract_xsrf_from_cookie(cookie: &str) -> Option<String> {
    for part in cookie.split(';') {
        if let Some((k, v)) = part.trim().split_once('=') {
            if k.trim().eq_ignore_ascii_case("XSRF-TOKEN") {
                let val = v.trim();
                if !val.is_empty() {
                    return Some(val.to_string());
                }
            }
        }
    }
    None
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialVideoMeta {
    pub url: String,
    pub poster: Option<String>,
    pub duration_ms: Option<i64>,
    #[serde(default)]
    pub is_gif: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialQuotedPost {
    pub author: String,
    pub handle: String,
    pub text: String,
    pub url: Option<String>,
    #[serde(default)]
    pub images: Vec<String>,
    #[serde(default)]
    pub video: Option<SocialVideoMeta>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub truncated: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialLinkCard {
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    pub thumb: Option<String>,
    #[serde(default)]
    pub domain: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialPlatformSpec {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub auth_kind: String,
    pub login_url: Option<String>,
    pub placeholder: String,
    pub connected: bool,
    pub account_mask: String,
    pub supports_search: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialPostMeta {
    pub platform: String, // "x" | "weibo" | "bluesky" | "jike" | "mastodon" | "web"
    pub author: String,
    pub handle: String,
    pub avatar: Option<String>,
    #[serde(default)]
    pub images: Vec<String>,
    #[serde(default)]
    pub video: Option<SocialVideoMeta>,
    pub quoted: Option<SocialQuotedPost>,
    #[serde(default)]
    pub link_card: Option<SocialLinkCard>,
    #[serde(default)]
    pub links: Vec<SocialLinkCard>,
    #[serde(default)]
    pub repost_by: Option<String>,
    #[serde(default)]
    pub likes: i64,
    #[serde(default)]
    pub reposts: i64,
    #[serde(default)]
    pub replies: i64,
    #[serde(default)]
    pub is_repost: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub longtext_checked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hn: Option<crate::hn::HnMeta>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialSearchPerson {
    pub id: String,
    pub platform: String, // "x" | "weibo" | "bluesky" | "web"
    pub name: String,
    pub handle: String,
    pub bio: String,
    pub avatar: Option<String>,
    pub followers: Option<String>,
    pub input_url: String,
    pub category: String,
    pub curated: bool,
    pub subscribed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SocialTarget {
    X { handle: String },
    WeiboUid { uid: String },
    WeiboName { name: String },
    WeiboSuperTopic { container_id: String },
    Bluesky { handle: String },
    Jike { id: String },
    JikeTopic { id: String },
    ZhihuPeople { token: String },
    ZhihuColumn { id: String },
    RedditSub { sub: String },
    RedditUser { user: String },
    GitHubRepo { owner: String, repo: String },
    GitHubUser { user: String },
    GitHubTrending { language: Option<String>, since: String },
    HackerNews { kind: String },
    V2ex { target: String },
    Substack { host: String },
    XiaohongshuUser { id: String },
    ThreadsUser { handle: String },
    TelegramChannel { username: String },
    MediumUser { username: String },
    GoogleNewsTopic { keyword: String },
    BilibiliUser { uid: String },
    DirectFeed { url: String, platform: String, handle: String },
}

impl SocialTarget {
    pub(crate) fn feed_identity(&self) -> (String, String) {
        let canonical = self.canonical_url();
        let feed_id = format!("social:{}", sha256_short(&canonical.to_lowercase()));
        (canonical, feed_id)
    }

    pub fn canonical_url(&self) -> String {
        match self {
            SocialTarget::X { handle } => format!("https://x.com/{handle}"),
            SocialTarget::WeiboUid { uid } => format!("https://weibo.com/u/{uid}"),
            SocialTarget::WeiboName { name } => format!("https://weibo.com/n/{name}"),
            SocialTarget::WeiboSuperTopic { container_id } => {
                format!("https://weibo.com/p/{container_id}")
            }
            SocialTarget::Bluesky { handle } => format!("https://bsky.app/profile/{handle}"),
            SocialTarget::Jike { id } => format!("https://web.okjike.com/u/{id}"),
            SocialTarget::JikeTopic { id } => format!("https://web.okjike.com/topic/{id}"),
            SocialTarget::ZhihuPeople { token } => format!("https://www.zhihu.com/people/{token}"),
            SocialTarget::ZhihuColumn { id } => format!("https://zhuanlan.zhihu.com/{id}"),
            SocialTarget::RedditSub { sub } => format!("https://www.reddit.com/r/{sub}"),
            SocialTarget::RedditUser { user } => format!("https://www.reddit.com/user/{user}"),
            SocialTarget::GitHubRepo { owner, repo } => format!("https://github.com/{owner}/{repo}"),
            SocialTarget::GitHubUser { user } => format!("https://github.com/{user}"),
            SocialTarget::GitHubTrending { language, since } => {
                let base = match language {
                    Some(lang) if !lang.trim().is_empty() => {
                        format!("https://github.com/trending/{}", urlencoding::encode(lang.trim()))
                    }
                    _ => "https://github.com/trending".to_string(),
                };
                if since == "weekly" || since == "monthly" {
                    format!("{base}?since={since}")
                } else {
                    base
                }
            }
            SocialTarget::HackerNews { kind } => match kind.as_str() {
                "show" => "https://news.ycombinator.com/show".to_string(),
                "ask" => "https://news.ycombinator.com/ask".to_string(),
                "best" => "https://news.ycombinator.com/best".to_string(),
                "launches" => "https://news.ycombinator.com/launches".to_string(),
                "active" => "https://news.ycombinator.com/active".to_string(),
                _ => "https://news.ycombinator.com/".to_string(),
            },
            SocialTarget::V2ex { target } => {
                if let Some(u) = target.strip_prefix("member:") {
                    format!("https://www.v2ex.com/member/{u}")
                } else if target == "hot" || target == "index" {
                    "https://www.v2ex.com/".to_string()
                } else {
                    format!("https://www.v2ex.com/go/{target}")
                }
            }
            SocialTarget::Substack { host } => format!("https://{host}"),
            SocialTarget::XiaohongshuUser { id } => {
                format!("https://www.xiaohongshu.com/user/profile/{id}")
            }
            SocialTarget::ThreadsUser { handle } => {
                format!("https://www.threads.net/@{}", handle.trim_start_matches('@'))
            }
            SocialTarget::TelegramChannel { username } => {
                format!("https://t.me/{}", username.trim_start_matches('@'))
            }
            SocialTarget::MediumUser { username } => {
                format!("https://medium.com/@{}", username.trim_start_matches('@'))
            }
            SocialTarget::GoogleNewsTopic { keyword } => {
                format!("gnews://{}", urlencoding::encode(keyword.trim()))
            }
            SocialTarget::BilibiliUser { uid } => format!("https://space.bilibili.com/{uid}"),
            SocialTarget::DirectFeed { url, .. } => url.clone(),
        }
    }

    pub fn platform(&self) -> &'static str {
        match self {
            SocialTarget::X { .. } => "x",
            SocialTarget::WeiboUid { .. }
            | SocialTarget::WeiboName { .. }
            | SocialTarget::WeiboSuperTopic { .. } => "weibo",
            SocialTarget::Bluesky { .. } => "bluesky",
            SocialTarget::Jike { .. } | SocialTarget::JikeTopic { .. } => "jike",
            SocialTarget::ZhihuPeople { .. } | SocialTarget::ZhihuColumn { .. } => "zhihu",
            SocialTarget::RedditSub { .. } | SocialTarget::RedditUser { .. } => "reddit",
            SocialTarget::GitHubRepo { .. }
            | SocialTarget::GitHubUser { .. }
            | SocialTarget::GitHubTrending { .. } => "github",
            SocialTarget::HackerNews { .. } => "hn",
            SocialTarget::V2ex { .. } => "v2ex",
            SocialTarget::Substack { .. } => "substack",
            SocialTarget::XiaohongshuUser { .. } => "xiaohongshu",
            SocialTarget::ThreadsUser { .. } => "threads",
            SocialTarget::TelegramChannel { .. } => "telegram",
            SocialTarget::MediumUser { .. } => "medium",
            SocialTarget::GoogleNewsTopic { .. } => "google_news",
            SocialTarget::BilibiliUser { .. } => "bilibili",
            SocialTarget::DirectFeed { platform, .. } => match platform.as_str() {
                "mastodon" => "mastodon",
                "x" => "x",
                "weibo" => "weibo",
                "pinterest" => "pinterest",
                "bluesky" => "bluesky",
                "jike" => "jike",
                "zhihu" => "zhihu",
                "reddit" => "reddit",
                "github" => "github",
                "hn" => "hn",
                "v2ex" => "v2ex",
                "substack" => "substack",
                "xiaohongshu" => "xiaohongshu",
                "threads" => "threads",
                "telegram" => "telegram",
                "medium" => "medium",
                "google_news" => "google_news",
                "bilibili" => "bilibili",
                _ => "web",
            },
        }
    }

    pub fn handle_label(&self) -> String {
        match self {
            SocialTarget::X { handle } => format!("@{handle}"),
            SocialTarget::WeiboUid { uid } => format!("uid:{uid}"),
            SocialTarget::WeiboName { name } => name.clone(),
            SocialTarget::WeiboSuperTopic { container_id } => {
                let short: String = container_id.chars().take(12).collect();
                format!("超话:{short}")
            }
            SocialTarget::Bluesky { handle } => format!("@{handle}"),
            SocialTarget::Jike { id } => {
                let short: String = id.chars().take(12).collect();
                format!("jike:{short}")
            }
            SocialTarget::JikeTopic { id } => {
                let short: String = id.chars().take(10).collect();
                format!("圈子:{short}")
            }
            SocialTarget::ZhihuPeople { token } => format!("zhihu:{token}"),
            SocialTarget::ZhihuColumn { id } => format!("专栏:{id}"),
            SocialTarget::RedditSub { sub } => format!("r/{sub}"),
            SocialTarget::RedditUser { user } => format!("u/{user}"),
            SocialTarget::GitHubRepo { owner, repo } => format!("{owner}/{repo}"),
            SocialTarget::GitHubUser { user } => format!("@{user}"),
            SocialTarget::GitHubTrending { language, since } => {
                let period = match since.as_str() {
                    "weekly" => "每周热门",
                    "monthly" => "每月热门",
                    _ => "今日热门",
                };
                match language {
                    Some(lang) if !lang.trim().is_empty() => {
                        format!("GitHub Trending · {} ({})", lang.trim(), period)
                    }
                    _ => format!("GitHub Trending · {period}"),
                }
            }
            SocialTarget::HackerNews { kind } => match kind.as_str() {
                "show" => "Show HN".to_string(),
                "ask" => "Ask HN".to_string(),
                "best" => "HN Best".to_string(),
                "rising" => "HN 升温榜".to_string(),
                "productRadar" | "productradar" => "HN 产品雷达".to_string(),
                "launches" => "Launch HN".to_string(),
                "active" => "HN 热议".to_string(),
                "claude" => "HN Claude".to_string(),
                "gpt" => "HN GPT".to_string(),
                "skill" => "HN Skill".to_string(),
                _ => "HN Front Page".to_string(),
            },
            SocialTarget::V2ex { target } => {
                if target == "hot" || target == "index" {
                    "V2EX 热门".to_string()
                } else if let Some(u) = target.strip_prefix("member:") {
                    format!("@{u}")
                } else {
                    format!("v2ex/{target}")
                }
            }
            SocialTarget::Substack { host } => host.clone(),
            SocialTarget::XiaohongshuUser { id } => {
                let short: String = id.chars().take(10).collect();
                format!("xhs:{short}")
            }
            SocialTarget::ThreadsUser { handle } => format!("@{}", handle.trim_start_matches('@')),
            SocialTarget::TelegramChannel { username } => {
                format!("@{}", username.trim_start_matches('@'))
            }
            SocialTarget::MediumUser { username } => {
                format!("@{}", username.trim_start_matches('@'))
            }
            SocialTarget::GoogleNewsTopic { keyword } => {
                let clean = keyword.trim();
                if clean.is_empty() || clean.eq_ignore_ascii_case("top") || clean.eq_ignore_ascii_case("headlines") {
                    "Google News 头条".to_string()
                } else {
                    format!("新闻:{clean}")
                }
            }
            SocialTarget::BilibiliUser { uid } => format!("B站:{uid}"),
            SocialTarget::DirectFeed { handle, .. } => handle.clone(),
        }
    }
}

pub fn resolve_social_target(raw: &str) -> Option<SocialTarget> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let low = trimmed.to_ascii_lowercase();

    // Explicit platform prefixes: x:@handle / x:handle / weibo:123456 / bsky:handle
    if let Some(rest) = low.strip_prefix("x:").or_else(|| low.strip_prefix("twitter:")) {
        let h = rest.trim().trim_start_matches('@').trim_matches('/');
        if !h.is_empty() && h.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Some(SocialTarget::X {
                handle: trimmed[trimmed.len() - h.len()..].to_string(),
            });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("weibo:").or_else(|| trimmed.strip_prefix("wb:")) {
        if let Some(cid) = crate::weibo::extract_weibo_supertopic_id(trimmed) {
            return Some(SocialTarget::WeiboSuperTopic { container_id: cid });
        }
        let v = rest.trim().trim_start_matches('@');
        if !v.is_empty() && v.chars().all(|c| c.is_ascii_digit()) {
            return Some(SocialTarget::WeiboUid { uid: v.to_string() });
        } else if !v.is_empty() {
            return Some(SocialTarget::WeiboName { name: v.to_string() });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("bsky:").or_else(|| trimmed.strip_prefix("bluesky:")) {
        let h = rest.trim().trim_start_matches('@');
        if !h.is_empty() {
            return Some(SocialTarget::Bluesky { handle: h.to_string() });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("jike://").or_else(|| trimmed.strip_prefix("jike:")) {
        let id = rest.trim().trim_matches('/');
        if let Some(topic_id) = id
            .strip_prefix("topic:")
            .or_else(|| id.strip_prefix("topic/"))
            .or_else(|| id.strip_prefix("topics/"))
        {
            let clean_tid = topic_id.trim().trim_matches('/');
            if !clean_tid.is_empty() {
                return Some(SocialTarget::JikeTopic { id: clean_tid.to_string() });
            }
        }
        if !id.is_empty() {
            return Some(SocialTarget::Jike { id: id.to_string() });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("zhihu:") {
        let token = rest.trim().trim_matches('/');
        if let Some(col_id) = token
            .strip_prefix("column:")
            .or_else(|| token.strip_prefix("zhuanlan:"))
        {
            let clean = col_id.trim().trim_matches('/');
            if !clean.is_empty() {
                return Some(SocialTarget::ZhihuColumn {
                    id: clean.to_string(),
                });
            }
        }
        if !token.is_empty() {
            return Some(SocialTarget::ZhihuPeople { token: token.to_string() });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("reddit:").or_else(|| trimmed.strip_prefix("r/")) {
        let clean = rest.trim().trim_start_matches("r/").trim_matches('/');
        if !clean.is_empty() {
            return Some(SocialTarget::RedditSub { sub: clean.to_string() });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("github:") {
        let clean = rest.trim().trim_matches('/');
        let low = clean.to_ascii_lowercase();
        if low == "trending" || low == "trending/daily" {
            return Some(SocialTarget::GitHubTrending {
                language: None,
                since: "daily".to_string(),
            });
        }
        if low == "trending/weekly" {
            return Some(SocialTarget::GitHubTrending {
                language: None,
                since: "weekly".to_string(),
            });
        }
        if low == "trending/monthly" {
            return Some(SocialTarget::GitHubTrending {
                language: None,
                since: "monthly".to_string(),
            });
        }
        if let Some((owner, repo)) = clean.split_once('/') {
            if !owner.is_empty() && !repo.is_empty() {
                return Some(SocialTarget::GitHubRepo {
                    owner: owner.to_string(),
                    repo: repo.trim_end_matches(".git").to_string(),
                });
            }
        } else if !clean.is_empty() {
            return Some(SocialTarget::GitHubUser { user: clean.to_string() });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("hn:") {
        let raw_kind = rest.trim();
        if !raw_kind.is_empty() {
            let kind = if raw_kind.eq_ignore_ascii_case("productradar") {
                "productRadar".to_string()
            } else {
                raw_kind.to_ascii_lowercase()
            };
            return Some(SocialTarget::HackerNews { kind });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("v2ex:") {
        let target = rest.trim().trim_matches('/');
        if !target.is_empty() {
            return Some(SocialTarget::V2ex { target: target.to_string() });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("xhs:") {
        let id = rest.trim().trim_matches('/');
        if !id.is_empty() {
            return Some(SocialTarget::XiaohongshuUser { id: id.to_string() });
        }
    }
    if let Some(rest) = trimmed.strip_prefix("threads:") {
        let h = rest.trim().trim_start_matches('@').trim_matches('/');
        if !h.is_empty() {
            return Some(SocialTarget::ThreadsUser { handle: h.to_string() });
        }
    }
    if let Some(rest) = low.strip_prefix("tg:").or_else(|| low.strip_prefix("telegram:")) {
        let len = rest.len();
        let raw_rest = &trimmed[trimmed.len() - len..];
        let u = raw_rest.trim().trim_start_matches('@').trim_matches('/');
        if !u.is_empty() {
            return Some(SocialTarget::TelegramChannel { username: u.to_string() });
        }
    }
    if let Some(rest) = low.strip_prefix("medium:") {
        let raw_rest = &trimmed[trimmed.len() - rest.len()..];
        let u = raw_rest.trim().trim_start_matches('@').trim_matches('/');
        if !u.is_empty() {
            return Some(SocialTarget::MediumUser { username: u.to_string() });
        }
    }
    if let Some(rest) = low
        .strip_prefix("gnews://")
        .or_else(|| low.strip_prefix("gnews:"))
        .or_else(|| low.strip_prefix("googlenews:"))
    {
        let raw_rest = &trimmed[trimmed.len() - rest.len()..];
        let decoded = urlencoding::decode(raw_rest.trim().trim_matches('/'))
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| raw_rest.trim().trim_matches('/').to_string());
        let kw = if decoded.is_empty() { "top".to_string() } else { decoded };
        return Some(SocialTarget::GoogleNewsTopic { keyword: kw });
    }
    if let Some(rest) = trimmed.strip_prefix("bili:") {
        let uid = rest.trim().trim_matches('/');
        if !uid.is_empty() {
            return Some(SocialTarget::BilibiliUser { uid: uid.to_string() });
        }
    }
    // Mastodon @user@instance.social shorthand
    if let Some(rest) = trimmed.strip_prefix('@') {
        if let Some((user, host)) = rest.split_once('@') {
            if !user.is_empty() && host.contains('.') && !host.contains('/') {
                return Some(SocialTarget::DirectFeed {
                    url: format!("https://{host}/@{user}.rss"),
                    platform: "mastodon".to_string(),
                    handle: format!("@{user}@{host}"),
                });
            }
        }
    }

    // URL forms
    let with_scheme = if low.starts_with("http://") || low.starts_with("https://") {
        trimmed.to_string()
    } else if low.starts_with("x.com/")
        || low.starts_with("twitter.com/")
        || low.starts_with("weibo.com/")
        || low.starts_with("m.weibo.cn/")
        || low.starts_with("pinterest.com/")
        || low.starts_with("www.pinterest.com/")
        || low.starts_with("bsky.app/")
        || low.starts_with("web.okjike.com/")
        || low.starts_with("m.okjike.com/")
        || low.starts_with("okjike.com/")
        || low.starts_with("www.zhihu.com/")
        || low.starts_with("zhihu.com/")
        || low.starts_with("zhuanlan.zhihu.com/")
        || low.starts_with("www.reddit.com/")
        || low.starts_with("reddit.com/")
        || low.starts_with("old.reddit.com/")
        || low.starts_with("github.com/")
        || low.starts_with("news.ycombinator.com")
        || low.starts_with("hn.qiaomu.ai")
        || low.starts_with("v2ex.com")
        || low.starts_with("www.v2ex.com")
        || low.starts_with("www.xiaohongshu.com/")
        || low.starts_with("xiaohongshu.com/")
        || low.starts_with("www.threads.net/")
        || low.starts_with("threads.net/")
        || low.starts_with("www.threads.com/")
        || low.starts_with("threads.com/")
        || low.starts_with("t.me/")
        || low.starts_with("telegram.me/")
        || low.starts_with("medium.com/")
        || low.starts_with("www.medium.com/")
        || low.starts_with("space.bilibili.com/")
    {
        format!("https://{trimmed}")
    } else {
        String::new()
    };

    if !with_scheme.is_empty() {
        if let Ok(url) = reqwest::Url::parse(&with_scheme) {
            let host = url.host_str().unwrap_or("").to_ascii_lowercase();
            let segs: Vec<&str> = url
                .path_segments()
                .map(|it| it.filter(|s| !s.is_empty()).collect())
                .unwrap_or_default();

            if matches!(host.as_str(), "pinterest.com" | "www.pinterest.com") {
                return crate::pinterest::target(&segs);
            }
            if host == "x.com"
                || host == "www.x.com"
                || host == "twitter.com"
                || host == "www.twitter.com"
                || host == "mobile.twitter.com"
            {
                if let Some(first) = segs.first() {
                    let h = first.trim_start_matches('@');
                    let reserved = ["home", "explore", "search", "i", "notifications", "messages", "settings"];
                    if !h.is_empty()
                        && !reserved.contains(&h.to_ascii_lowercase().as_str())
                        && h.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                    {
                        return Some(SocialTarget::X {
                            handle: h.to_string(),
                        });
                    }
                }
            }

            if host == "weibo.com"
                || host == "www.weibo.com"
                || host == "m.weibo.cn"
                || host == "weibo.cn"
            {
                if let Some(cid) = crate::weibo::extract_weibo_supertopic_id(&with_scheme) {
                    return Some(SocialTarget::WeiboSuperTopic { container_id: cid });
                }
                if segs.len() >= 2 && (segs[0] == "u" || segs[0] == "profile") {
                    if segs[1].chars().all(|c| c.is_ascii_digit()) {
                        return Some(SocialTarget::WeiboUid {
                            uid: segs[1].to_string(),
                        });
                    }
                }
                if segs.len() >= 2 && segs[0] == "n" {
                    let name = urlencoding::decode(segs[1]).unwrap_or_default().into_owned();
                    if !name.is_empty() {
                        return Some(SocialTarget::WeiboName { name });
                    }
                }
                if let Some(first) = segs.first() {
                    if first.chars().all(|c| c.is_ascii_digit())
                        && first.len() >= 5
                        && (segs.len() == 1
                            || matches!(
                                segs.get(1).copied(),
                                Some("profile" | "home" | "fans" | "follow")
                            ))
                    {
                        return Some(SocialTarget::WeiboUid {
                            uid: (*first).to_string(),
                        });
                    }
                }
            }

            if host == "bsky.app" || host == "www.bsky.app" {
                if segs.len() >= 2 && segs[0] == "profile" {
                    return Some(SocialTarget::Bluesky {
                        handle: segs[1].to_string(),
                    });
                }
            }

            if host == "web.okjike.com"
                || host == "m.okjike.com"
                || host == "okjike.com"
                || host == "www.okjike.com"
            {
                if segs.len() >= 2 && (segs[0] == "u" || segs[0] == "users") {
                    let uid = segs[1].trim();
                    if !uid.is_empty() {
                        return Some(SocialTarget::Jike {
                            id: uid.to_string(),
                        });
                    }
                }
                if segs.len() >= 2 && (segs[0] == "topic" || segs[0] == "topics") {
                    let tid = segs[1].trim();
                    if !tid.is_empty() {
                        return Some(SocialTarget::JikeTopic {
                            id: tid.to_string(),
                        });
                    }
                }
            }

            if host == "www.zhihu.com" || host == "zhihu.com" {
                if segs.len() >= 2 && (segs[0] == "people" || segs[0] == "org") {
                    return Some(SocialTarget::ZhihuPeople {
                        token: segs[1].to_string(),
                    });
                }
                if segs.len() >= 2 && segs[0] == "column" {
                    return Some(SocialTarget::ZhihuColumn {
                        id: segs[1].to_string(),
                    });
                }
            }
            if host == "zhuanlan.zhihu.com" && !segs.is_empty() && segs[0] != "p" {
                return Some(SocialTarget::ZhihuColumn {
                    id: segs[0].to_string(),
                });
            }

            if host == "www.reddit.com" || host == "reddit.com" || host == "old.reddit.com" {
                if segs.len() >= 2 && segs[0] == "r" {
                    return Some(SocialTarget::RedditSub {
                        sub: segs[1].to_string(),
                    });
                }
                if segs.len() >= 2 && (segs[0] == "user" || segs[0] == "u") {
                    return Some(SocialTarget::RedditUser {
                        user: segs[1].to_string(),
                    });
                }
            }

            if host == "github.com" || host == "www.github.com" {
                if segs.first().map(|s| s.eq_ignore_ascii_case("trending")).unwrap_or(false) {
                    let language = segs
                        .get(1)
                        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("developers"))
                        .map(|s| s.to_string());
                    let since = url
                        .query_pairs()
                        .find(|(k, _)| k == "since")
                        .map(|(_, v)| match v.to_ascii_lowercase().as_str() {
                            "weekly" => "weekly".to_string(),
                            "monthly" => "monthly".to_string(),
                            _ => "daily".to_string(),
                        })
                        .unwrap_or_else(|| "daily".to_string());
                    return Some(SocialTarget::GitHubTrending { language, since });
                }
                let reserved = ["features", "explore", "topics", "trending", "sponsors", "login", "settings", "orgs", "marketplace", "pulls", "issues"];
                if segs.len() >= 2 && !reserved.contains(&segs[0].to_ascii_lowercase().as_str()) {
                    return Some(SocialTarget::GitHubRepo {
                        owner: segs[0].to_string(),
                        repo: segs[1].trim_end_matches(".git").to_string(),
                    });
                }
                if segs.len() == 1 && !reserved.contains(&segs[0].to_ascii_lowercase().as_str()) {
                    return Some(SocialTarget::GitHubUser {
                        user: segs[0].to_string(),
                    });
                }
            }

            if host == "news.ycombinator.com" || host == "hn.qiaomu.ai" {
                let kind = match segs.first().copied().unwrap_or("") {
                    "show" | "shownew" => "show",
                    "ask" => "ask",
                    "best" => "best",
                    "launches" => "launches",
                    "active" => "active",
                    _ => "frontpage",
                };
                return Some(SocialTarget::HackerNews {
                    kind: kind.to_string(),
                });
            }

            if host == "v2ex.com" || host == "www.v2ex.com" {
                if segs.len() >= 2 && segs[0] == "go" {
                    return Some(SocialTarget::V2ex {
                        target: segs[1].to_string(),
                    });
                }
                if segs.len() >= 2 && segs[0] == "member" {
                    return Some(SocialTarget::V2ex {
                        target: format!("member:{}", segs[1]),
                    });
                }
                if segs.is_empty() {
                    return Some(SocialTarget::V2ex {
                        target: "hot".to_string(),
                    });
                }
            }

            if host.ends_with(".substack.com") && host != "substack.com" {
                return Some(SocialTarget::Substack { host });
            }

            if host == "www.xiaohongshu.com" || host == "xiaohongshu.com" {
                if segs.len() >= 3 && segs[0] == "user" && segs[1] == "profile" {
                    crate::xiaohongshu::extract_and_remember_xhs_profile_xsec(&with_scheme);
                    return Some(SocialTarget::XiaohongshuUser {
                        id: segs[2].to_string(),
                    });
                }
            }

            if host == "www.threads.net"
                || host == "threads.net"
                || host == "www.threads.com"
                || host == "threads.com"
            {
                if let Some(first) = segs.first() {
                    let h = first.trim_start_matches('@');
                    if !h.is_empty() {
                        return Some(SocialTarget::ThreadsUser {
                            handle: h.to_string(),
                        });
                    }
                }
            }

            if host == "t.me" || host == "www.t.me" || host == "telegram.me" || host == "www.telegram.me" {
                let candidate = if segs.first() == Some(&"s") {
                    segs.get(1).copied()
                } else if segs.len() == 1 {
                    segs.first().copied()
                } else {
                    None
                };
                if let Some(ch) = candidate {
                    let low_ch = ch.to_ascii_lowercase();
                    let reserved = ["joinchat", "addstickers", "addemoji", "proxy", "share", "iv", "s"];
                    if !ch.is_empty() && !ch.starts_with('+') && !reserved.contains(&low_ch.as_str()) {
                        return Some(SocialTarget::TelegramChannel {
                            username: ch.trim_start_matches('@').to_string(),
                        });
                    }
                }
            }

            if host == "medium.com" || host == "www.medium.com" {
                if let Some(first) = segs.first() {
                    if let Some(u) = first.strip_prefix('@') {
                        if !u.is_empty() && segs.len() == 1 {
                            return Some(SocialTarget::MediumUser {
                                username: u.to_string(),
                            });
                        }
                    }
                }
            }

            if host == "space.bilibili.com" {
                if let Some(first) = segs.first() {
                    if first.chars().all(|c| c.is_ascii_digit()) && !first.is_empty() {
                        return Some(SocialTarget::BilibiliUser {
                            uid: (*first).to_string(),
                        });
                    }
                }
            }

            // Mastodon profile URL: https://mastodon.social/@user
            if segs.len() == 1 && segs[0].starts_with('@') {
                let rss_url = if with_scheme.ends_with(".rss") {
                    with_scheme
                } else {
                    format!("{}.rss", with_scheme.trim_end_matches('/'))
                };
                return Some(SocialTarget::DirectFeed {
                    url: rss_url,
                    platform: "mastodon".to_string(),
                    handle: segs[0].to_string(),
                });
            }
        }
    }

    None
}

pub(crate) fn get_secret(state: &SipState, slot: &str) -> Option<String> {
    state
        .local_keys
        .lock()
        .get(slot)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn mask_secret(raw: Option<String>) -> (bool, String) {
    let Some(v) = raw else {
        return (false, String::new());
    };
    let chars: Vec<char> = v.chars().collect();
    if chars.len() <= 8 {
        return (true, "*".repeat(chars.len()));
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    (true, format!("{head}••••{tail}"))
}

pub fn list_platform_specs(state: &SipState) -> Vec<SocialPlatformSpec> {
    let (has_wb, wb_mask) = mask_secret(get_secret(state, KEY_WEIBO_COOKIE));
    let (has_tw, tw_mask) = mask_secret(get_secret(state, KEY_TWITTERAPI_KEY));
    let (has_x, x_mask) = mask_secret(get_secret(state, KEY_X_COOKIE));
    let (has_jk, jk_mask) = mask_secret(get_secret(state, KEY_JIKE_COOKIE));
    let (has_zh, zh_mask) = mask_secret(get_secret(state, KEY_ZHIHU_COOKIE));
    let (has_xhs, xhs_mask) = mask_secret(get_secret(state, KEY_XHS_COOKIE));
    let (has_reddit, reddit_mask) = mask_secret(get_secret(state, KEY_REDDIT_COOKIE));
    vec![
        SocialPlatformSpec {
            id: "x".to_string(),
            name: "X (Twitter)".to_string(),
            short_label: "X".to_string(),
            auth_kind: "webkit_login".to_string(),
            login_url: Some("https://x.com/i/flow/login".to_string()),
            placeholder: "https://x.com/vista8 或 @handle".to_string(),
            connected: has_x || has_tw,
            account_mask: if !x_mask.is_empty() { x_mask } else { tw_mask },
            supports_search: true,
        },
        SocialPlatformSpec {
            id: "weibo".to_string(),
            name: "微博".to_string(),
            short_label: "微博".to_string(),
            auth_kind: "webkit_login".to_string(),
            login_url: Some("https://passport.weibo.com/sso/signin?entry=miniblog&source=miniblog&url=https%3A%2F%2Fweibo.com%2F".to_string()),
            placeholder: "https://weibo.com/u/1749127163".to_string(),
            connected: has_wb,
            account_mask: wb_mask,
            supports_search: true,
        },
        SocialPlatformSpec {
            id: "pinterest".to_string(),
            name: "Pinterest".to_string(),
            short_label: "Pinterest".to_string(),
            auth_kind: "public".to_string(),
            login_url: None,
            placeholder: "https://www.pinterest.com/contemporist/architecture/".to_string(),
            connected: true,
            account_mask: "公开画板".to_string(),
            supports_search: true,
        },
        SocialPlatformSpec {
            id: "bluesky".to_string(),
            name: "Bluesky".to_string(),
            short_label: "Bluesky".to_string(),
            auth_kind: "public".to_string(),
            login_url: None,
            placeholder: "https://bsky.app/profile/simonwillison.net".to_string(),
            connected: true,
            account_mask: "免登录直连".to_string(),
            supports_search: true,
        },
        SocialPlatformSpec {
            id: "jike".to_string(),
            name: "即刻".to_string(),
            short_label: "即刻".to_string(),
            auth_kind: "webkit_login".to_string(),
            login_url: Some("https://web.okjike.com".to_string()),
            placeholder: "https://web.okjike.com/u/用户ID 或 /topic/圈子ID".to_string(),
            connected: has_jk,
            account_mask: jk_mask,
            supports_search: true,
        },
        SocialPlatformSpec {
            id: "zhihu".to_string(),
            name: "知乎".to_string(),
            short_label: "知乎".to_string(),
            auth_kind: "webkit_login".to_string(),
            login_url: Some("https://www.zhihu.com/signin".to_string()),
            placeholder: "https://www.zhihu.com/people/用户 或 /column/专栏ID".to_string(),
            connected: has_zh,
            account_mask: zh_mask,
            supports_search: true,
        },
        SocialPlatformSpec {
            id: "xiaohongshu".to_string(),
            name: "小红书".to_string(),
            short_label: "小红书".to_string(),
            auth_kind: "webkit_login".to_string(),
            login_url: Some("https://www.xiaohongshu.com/explore".to_string()),
            placeholder: "https://www.xiaohongshu.com/explore/... 或主页链接".to_string(),
            connected: has_xhs,
            account_mask: xhs_mask,
            supports_search: true,
        },
        SocialPlatformSpec {
            id: "reddit".to_string(),
            name: "Reddit".to_string(),
            short_label: "Reddit".to_string(),
            auth_kind: "webkit_login".to_string(),
            login_url: Some("https://www.reddit.com/login/".to_string()),
            placeholder: "https://reddit.com/r/LocalLLaMA".to_string(),
            connected: has_reddit,
            account_mask: reddit_mask,
            supports_search: false,
        },
        SocialPlatformSpec {
            id: "github".to_string(),
            name: "GitHub".to_string(),
            short_label: "GitHub".to_string(),
            auth_kind: "public".to_string(),
            login_url: None,
            placeholder: "https://github.com/anthropics/claude-code".to_string(),
            connected: true,
            account_mask: "免登录直连".to_string(),
            supports_search: false,
        },
        SocialPlatformSpec {
            id: "hn".to_string(),
            name: "Hacker News".to_string(),
            short_label: "HN".to_string(),
            auth_kind: "public".to_string(),
            login_url: None,
            placeholder: "hn:frontpage 或 https://news.ycombinator.com".to_string(),
            connected: true,
            account_mask: "免登录直连".to_string(),
            supports_search: false,
        },
    ]
}

pub fn get_social_config(state: &SipState) -> Value {
    let settings = state.rss_db.lock().get_sip_settings();
    let (has_wb, wb_mask) = mask_secret(get_secret(state, KEY_WEIBO_COOKIE));
    let (has_tw, tw_mask) = mask_secret(get_secret(state, KEY_TWITTERAPI_KEY));
    let (has_x, x_mask) = mask_secret(get_secret(state, KEY_X_COOKIE));
    let (has_jk, jk_mask) = mask_secret(get_secret(state, KEY_JIKE_COOKIE));
    let (has_zh, zh_mask) = mask_secret(get_secret(state, KEY_ZHIHU_COOKIE));
    let (has_xhs, xhs_mask) = mask_secret(get_secret(state, KEY_XHS_COOKIE));
    let (has_reddit, reddit_mask) = mask_secret(get_secret(state, KEY_REDDIT_COOKIE));
    let (has_wx_cookie, wx_mask) =
        mask_secret(get_secret(state, crate::wechat_mp::KEY_WECHAT_MP_COOKIE));
    let (has_wx_token, _) = mask_secret(get_secret(state, crate::wechat_mp::KEY_WECHAT_MP_TOKEN));
    let (has_dajiala, dajiala_mask) =
        mask_secret(get_secret(state, crate::wechat_mp::KEY_WECHAT_DAJIALA_KEY));
    let (has_dajiala_vc, _) = mask_secret(get_secret(
        state,
        crate::wechat_mp::KEY_WECHAT_DAJIALA_VERIFYCODE,
    ));
    let (has_ei, ei_mask) = mask_secret(get_secret(state, crate::everyinfra::KEY_EVERYINFRA_KEY));
    let (wx_circuit_rem, wx_circuit_reason) = crate::wechat_mp::wechat_circuit_status();
    let (x_circuit_open, x_circuit_rem, x_circuit_reason) = crate::x_client::circuit_status();
    let xhs_circuit = crate::xiaohongshu::is_xhs_circuit_open();
    let x_sync = crate::x_bookmarks::load_x_sync_settings(state);
    let x_official_connected = crate::x_sync_sources::is_official_x_api_connected(state);
    let platforms = list_platform_specs(state);
    json!({
        "showSocial": settings.show_social,
        "weiboCookieConfigured": has_wb,
        "weiboCookieMask": wb_mask,
        "twitterApiConfigured": has_tw,
        "twitterApiMask": tw_mask,
        "xCookieConfigured": has_x,
        "xCookieMask": x_mask,
        "xOfficialApiConnected": x_official_connected,
        "xOfficialApiUsername": x_sync.api_username,
        "xTimelinePreferOfficialApi": x_sync.timeline_prefer_official_api,
        "jikeCookieConfigured": has_jk,
        "jikeCookieMask": jk_mask,
        "zhihuCookieConfigured": has_zh,
        "zhihuCookieMask": zh_mask,
        "xhsCookieConfigured": has_xhs,
        "xhsCookieMask": xhs_mask,
        "redditCookieConfigured": has_reddit,
        "redditCookieMask": reddit_mask,
        "xhsCircuitOpen": xhs_circuit.is_some(),
        "xhsCircuitReason": xhs_circuit,
        "wechatMpCookieConfigured": has_wx_cookie,
        "wechatMpTokenConfigured": has_wx_token,
        "wechatMpConfigured": has_wx_cookie && has_wx_token,
        "wechatMpCookieMask": wx_mask,
        "wechatDajialaConfigured": has_dajiala,
        "wechatDajialaMask": dajiala_mask,
        "wechatDajialaVerifycodeConfigured": has_dajiala_vc,
        "everyinfraConfigured": has_ei,
        "everyinfraMask": ei_mask,
        "wechatBridgeBaseUrl": crate::wechat_mp::clean_wechat_bridge_base(&settings.wechat_bridge_base_url),
        "wechatCircuitOpen": wx_circuit_rem > 0,
        "wechatCircuitRemainingSecs": wx_circuit_rem,
        "wechatCircuitReason": wx_circuit_reason,
        "xCircuitOpen": x_circuit_open,
        "xCircuitRemainingSecs": x_circuit_rem,
        "xCircuitReason": x_circuit_reason,
        "platforms": platforms,
    })
}

pub fn reset_x_circuit(state: &SipState) -> Value {
    crate::x_client::reset_circuit_breaker();
    crate::xiaohongshu::reset_xhs_circuit();
    get_social_config(state)
}

pub fn capture_webview_cookie(
    state: &SipState,
    platform: &str,
    extra_token: Option<&str>,
    manual: bool,
    native_session: Option<u64>,
) -> Result<Value> {
    let not_captured = || {
        Ok(json!({
            "captured": false,
            "supported": crate::wk_cookies::supports_native_cookie_capture(),
            "nativeWindowOpen": crate::wk_cookies::is_native_login_window_open(),
            "nativeError": crate::wk_cookies::native_login_last_error(),
            "config": get_social_config(state),
        }))
    };
    let reddit_revision = if platform == "reddit" {
        let Some(session) = native_session else { return not_captured() };
        let active = crate::wk_cookies::with_native_login_session(session, || {
            manual || crate::wk_cookies::native_login_current_url().as_deref()
                .is_some_and(|url| !crate::wk_cookies::is_reddit_login_or_auth_url(url))
        });
        if active != Some(true) {
            return not_captured();
        }
        Some(REDDIT_CREDENTIAL_REVISION.lock().0)
    } else {
        None
    };
    let cookies = crate::wk_cookies::read_all_wk_cookies();
    let Some(extracted) = crate::wk_cookies::extract_platform_cookie(platform, &cookies) else {
        return not_captured();
    };
    if platform == "reddit" && !manual {
        let has_authed_token_v2 = extract_reddit_cookie_value(&extracted, "token_v2")
            .as_deref()
            .is_some_and(crate::wk_cookies::reddit_token_v2_is_authenticated);
        if !has_authed_token_v2 {
            return not_captured();
        }
    }
    let persist = || {
        match platform {
            "x" => {
                state.set_local_api_key(KEY_X_COOKIE, &extracted)?;
                crate::x_client::reset_circuit_breaker();
            }
            "weibo" => {
                state.set_local_api_key(KEY_WEIBO_COOKIE, &extracted)?;
                crate::weibo::invalidate_weibo_following_cache();
            }
            "jike" => {
                state.set_local_api_key(KEY_JIKE_COOKIE, &extracted)?;
            }
            "zhihu" => {
                state.set_local_api_key(KEY_ZHIHU_COOKIE, &extracted)?;
                crate::zhihu::invalidate_zhihu_following_cache();
            }
            "xiaohongshu" => {
                state.set_local_api_key(KEY_XHS_COOKIE, &extracted)?;
                crate::xiaohongshu::reset_xhs_circuit();
            }
            "reddit" => {
                let Some(revision) = reddit_revision else { return not_captured() };
                if !replace_reddit_credential(state, &extracted, Some(revision))? {
                    return not_captured();
                }
            }
            "wechat" => {
                let tok_owned = extra_token
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .or_else(|| {
                        crate::wk_cookies::native_login_current_url()
                            .and_then(|u| crate::wk_cookies::extract_wechat_token_from_url(&u))
                    })
                    .unwrap_or_default();
                if tok_owned.is_empty() {
                    return Ok(json!({
                        "captured": false,
                        "supported": crate::wk_cookies::supports_native_cookie_capture(),
                        "nativeWindowOpen": crate::wk_cookies::is_native_login_window_open(),
                        "nativeError": crate::wk_cookies::native_login_last_error(),
                        "config": get_social_config(state),
                    }));
                }
                state.set_local_api_key(crate::wechat_mp::KEY_WECHAT_MP_COOKIE, &extracted)?;
                state.set_local_api_key(crate::wechat_mp::KEY_WECHAT_MP_TOKEN, &tok_owned)?;
            }
            _ => return Err(anyhow!("不支持一键登录捕获的平台：{platform}")),
        }
        Ok(json!({
            "captured": true,
            "config": get_social_config(state),
        }))
    };
    if let Some(session) = native_session {
        return crate::wk_cookies::with_native_login_session(session, persist)
            .unwrap_or_else(not_captured);
    }
    persist()
}

pub fn logout_platform_cookie(state: &SipState, platform: &str) -> Result<Value> {
    match platform {
        "x" => {
            state.set_local_api_key(KEY_X_COOKIE, "")?;
            crate::x_client::reset_circuit_breaker();
        }
        "weibo" => {
            state.set_local_api_key(KEY_WEIBO_COOKIE, "")?;
            crate::weibo::invalidate_weibo_following_cache();
        }
        "jike" => {
            state.set_local_api_key(KEY_JIKE_COOKIE, "")?;
            invalidate_jike_following_cache();
        }
        "zhihu" => {
            state.set_local_api_key(KEY_ZHIHU_COOKIE, "")?;
            crate::zhihu::invalidate_zhihu_following_cache();
        }
        "xiaohongshu" => {
            state.set_local_api_key(KEY_XHS_COOKIE, "")?;
            crate::xiaohongshu::reset_xhs_circuit();
        }
        "reddit" => {
            replace_reddit_credential(state, "", None)?;
        }
        "wechat" => {
            state.set_local_api_key(crate::wechat_mp::KEY_WECHAT_MP_COOKIE, "")?;
            state.set_local_api_key(crate::wechat_mp::KEY_WECHAT_MP_TOKEN, "")?;
        }
        _ => return Err(anyhow!("未知平台：{platform}")),
    }
    let cleared = crate::wk_cookies::clear_platform_wk_cookies(platform);
    Ok(json!({
        "ok": true,
        "clearedCookies": cleared,
        "config": get_social_config(state),
    }))
}

pub fn save_social_config(state: &SipState, payload: &Value) -> Result<Value> {
    if let Some(base) = payload.get("wechatBridgeBaseUrl").and_then(Value::as_str) {
        let mut settings = state.rss_db.lock().get_sip_settings();
        settings.wechat_bridge_base_url = crate::wechat_mp::clean_wechat_bridge_base(base);
        state.rss_db.lock().save_sip_settings(&settings)?;
    }
    if let Some(show) = payload.get("showSocial").and_then(Value::as_bool) {
        let mut settings = state.rss_db.lock().get_sip_settings();
        settings.show_social = show;
        state.rss_db.lock().save_sip_settings(&settings)?;
    }
    if let Some(prefer) = payload
        .get("xTimelinePreferOfficialApi")
        .and_then(Value::as_bool)
    {
        crate::x_bookmarks::save_x_sync_settings(
            state,
            &json!({ "timelinePreferOfficialApi": prefer }),
        )?;
    }
    for (field, slot) in [
        ("weiboCookie", KEY_WEIBO_COOKIE),
        ("twitterApiKey", KEY_TWITTERAPI_KEY),
        ("xCookie", KEY_X_COOKIE),
        ("jikeCookie", KEY_JIKE_COOKIE),
        ("zhihuCookie", KEY_ZHIHU_COOKIE),
        ("xhsCookie", KEY_XHS_COOKIE),
        ("redditCookie", KEY_REDDIT_COOKIE),
        ("wechatMpCookie", crate::wechat_mp::KEY_WECHAT_MP_COOKIE),
        ("wechatMpToken", crate::wechat_mp::KEY_WECHAT_MP_TOKEN),
        ("wechatDajialaKey", crate::wechat_mp::KEY_WECHAT_DAJIALA_KEY),
        ("wechatDajialaVerifycode", crate::wechat_mp::KEY_WECHAT_DAJIALA_VERIFYCODE),
        ("everyinfraApiKey", crate::everyinfra::KEY_EVERYINFRA_KEY),
    ] {
        if let Some(v) = payload.get(field).and_then(Value::as_str) {
            let clean = v.trim();
            if slot == crate::everyinfra::KEY_EVERYINFRA_KEY && !clean.is_empty() {
                crate::everyinfra::validate_key_format(clean)?;
            }
            if slot == KEY_TWITTERAPI_KEY && !clean.is_empty() {
                let lower = clean.to_ascii_lowercase();
                if clean.starts_with('/')
                    || clean.starts_with('~')
                    || clean.chars().any(char::is_whitespace)
                    || [".png", ".jpg", ".jpeg", ".webp", ".gif", ".pdf"]
                        .iter()
                        .any(|ext| lower.ends_with(ext))
                {
                    return Err(anyhow!(
                        "请输入有效的 TwitterAPI.io Key（不要粘贴本地文件路径或包含空格的文本）"
                    ));
                }
            }
            if slot == KEY_X_COOKIE && !clean.is_empty() && crate::x_client::parse_x_cookie(clean).is_none() {
                return Err(anyhow!(
                    "未识别到有效的 X 登录凭证，请粘贴 auth_token 值或包含 auth_token= 的完整 Cookie"
                ));
            }
            if slot == KEY_REDDIT_COOKIE {
                replace_reddit_credential(state, clean, None)?;
            } else {
                state.set_local_api_key(slot, clean)?;
            }
            if slot == KEY_X_COOKIE {
                crate::x_client::reset_circuit_breaker();
                if clean.is_empty() {
                    crate::wk_cookies::clear_platform_wk_cookies("x");
                }
            } else if slot == KEY_WEIBO_COOKIE {
                crate::weibo::invalidate_weibo_following_cache();
                if clean.is_empty() {
                    crate::wk_cookies::clear_platform_wk_cookies("weibo");
                }
            } else if slot == KEY_JIKE_COOKIE {
                invalidate_jike_following_cache();
                if clean.is_empty() {
                    crate::wk_cookies::clear_platform_wk_cookies("jike");
                }
            } else if slot == KEY_ZHIHU_COOKIE {
                crate::zhihu::invalidate_zhihu_following_cache();
                if clean.is_empty() {
                    crate::wk_cookies::clear_platform_wk_cookies("zhihu");
                }
            } else if slot == KEY_XHS_COOKIE {
                crate::xiaohongshu::reset_xhs_circuit();
                if clean.is_empty() {
                    crate::wk_cookies::clear_platform_wk_cookies("xiaohongshu");
                }
            } else if slot == KEY_REDDIT_COOKIE {
                if clean.is_empty() {
                    crate::wk_cookies::clear_platform_wk_cookies("reddit");
                }
            } else if slot == crate::wechat_mp::KEY_WECHAT_MP_COOKIE {
                if clean.is_empty() {
                    crate::wk_cookies::clear_platform_wk_cookies("wechat");
                }
            }
        }
    }
    Ok(get_social_config(state))
}

/// Normalizes remote media/avatar URLs for durable SQLite storage (no ephemeral loopback ports/tokens).
pub fn normalize_social_media_url(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return s;
    }
    if s.starts_with("//") {
        s = format!("https:{s}");
    }
    if s.starts_with("http://127.0.0.1:") && (s.contains("/img-proxy?") || s.contains("/media-proxy?")) {
        if let Ok(parsed) = reqwest::Url::parse(&s) {
            if let Some((_, val)) = parsed.query_pairs().find(|(k, _)| k == "url") {
                s = val.into_owned();
            }
        }
    }
    if let Some(rest) = s.strip_prefix("http://") {
        let low = rest.to_ascii_lowercase();
        if low.contains("sinaimg.cn")
            || low.contains("weibocdn.com")
            || low.contains("twimg.com")
            || low.contains("ruguoapp.com")
            || low.contains("jellow.site")
            || low.contains("zhimg.com")
        {
            s = format!("https://{rest}");
        }
    }
    s
}

pub(crate) fn proxy_if_needed(_state: &SipState, url: &str) -> String {
    normalize_social_media_url(url)
}

/// Extracts domain from a URL (without `www.`).
pub fn domain_from_url(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_string()))
        .unwrap_or_default()
}

/// Strips trailing bare t.co shortlinks when structured media/quote cards are already attached.
pub fn clean_social_text(raw: &str, has_attachment: bool) -> String {
    static TRAILING_TCO_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)(?:\s+https?://t\.co/[A-Za-z0-9]+)+\s*$").unwrap());
    let s = raw.trim();
    if has_attachment {
        let stripped = TRAILING_TCO_RE.replace(s, "").trim().to_string();
        if !stripped.is_empty() {
            return stripped;
        }
    }
    s.to_string()
}

/// Escapes HTML text while converting `https?://...` URLs into clickable `<a>` links inside `<p>` blocks.
fn linkify_escaped_segment(line: &str) -> String {
    static URL_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"https?://[^\s<>"'`]+"#).unwrap());
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };
    let mut out = String::new();
    let mut last = 0usize;
    for m in URL_RE.find_iter(line) {
        out.push_str(&esc(&line[last..m.start()]));
        let mut raw_url = m.as_str();
        let mut trailing = "";
        while let Some(ch) = raw_url.chars().last() {
            if matches!(ch, '.' | ',' | ';' | ')' | ']' | '!' | '。' | '，' | '）') {
                let split_at = raw_url.len() - ch.len_utf8();
                trailing = &m.as_str()[split_at..];
                raw_url = &raw_url[..split_at];
            } else {
                break;
            }
        }
        let clean_disp = raw_url
            .trim_start_matches("https://")
            .trim_start_matches("http://")
            .trim_start_matches("www.");
        let display: String = if clean_disp.chars().count() > 44 {
            let clipped: String = clean_disp.chars().take(43).collect();
            format!("{clipped}…")
        } else {
            clean_disp.to_string()
        };
        out.push_str(&format!(
            r#"<a href="{}">{}</a>{}"#,
            esc(raw_url),
            esc(&display),
            esc(trailing)
        ));
        last = m.end();
    }
    out.push_str(&esc(&line[last..]));
    out
}

/// Converts clean multi-paragraph plain social prose into semantic `<p>` HTML with clickable URLs.
pub fn plain_social_text_to_html(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let normalized = trimmed.replace("\r\n", "\n").replace('\r', "\n");
    let mut blocks: Vec<String> = Vec::new();
    for para in normalized.split("\n\n") {
        let p = para.trim();
        if p.is_empty() {
            continue;
        }
        let lines: Vec<String> = p
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .map(linkify_escaped_segment)
            .collect();
        if !lines.is_empty() {
            blocks.push(format!("<p>{}</p>", lines.join("<br/>")));
        }
    }
    if blocks.is_empty() {
        format!("<p>{}</p>", linkify_escaped_segment(trimmed))
    } else {
        blocks.join("\n")
    }
}

pub(crate) fn recover_weibo_html_links(html: &str) -> String {
    static WEIBO_A_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?is)<a[^>]+href=["'](https?://[^"']+)["'][^>]*>\s*(?:<span[^>]*>.*?</span>)?\s*(网页链接|查看图片|秒拍视频)\s*</a>"#).unwrap()
    });
    WEIBO_A_RE
        .replace_all(html, |caps: &regex::Captures| {
            let label = caps.get(2).map(|m| m.as_str()).unwrap_or("");
            let href = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            if label == "网页链接" && !href.contains("sinaimg.cn") {
                format!(" {href} ")
            } else {
                String::new()
            }
        })
        .into_owned()
}

pub(crate) fn strip_tags_keep_breaks(html: &str) -> String {
    static BR_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)<br\s*/?>|</p>|</div>").unwrap());
    static TAG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"<[^>]+>").unwrap());
    let with_nl = BR_RE.replace_all(html, "\n");
    let plain = TAG_RE.replace_all(&with_nl, "");
    let decoded = html_escape::decode_html_entities(&plain).replace('\u{a0}', " ");
    let mut lines: Vec<&str> = Vec::new();
    for line in decoded.lines() {
        let t = line.trim();
        if !t.is_empty() || !lines.last().is_some_and(|l| l.is_empty()) {
            lines.push(t);
        }
    }
    lines.join("\n").trim().to_string()
}

pub(crate) fn social_platform_label(platform: &str) -> &str {
    match platform.trim().to_ascii_lowercase().as_str() {
        "x" | "twitter" => "X",
        "weibo" => "微博",
        "pinterest" => "Pinterest",
        "bluesky" => "Bluesky",
        "jike" => "即刻",
        "zhihu" => "知乎",
        "reddit" => "Reddit",
        "github" => "GitHub",
        "hn" => "Hacker News",
        "mastodon" => "Mastodon",
        "substack" => "Substack",
        "v2ex" => "V2EX",
        "xiaohongshu" => "小红书",
        "threads" => "Threads",
        "bilibili" => "B 站",
        _ if !platform.trim().is_empty() => platform.trim(),
        _ => "社交动态",
    }
}

/// Formats any article's正文 + structured social metadata (quoted post, link cards, media hints) for AI Q&A and card generation.
pub fn format_article_content_with_social(article: &RssArticle) -> String {
    let pick_non_empty = |opt: Option<&str>| -> Option<String> {
        opt.map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    };
    let html_plain = article
        .content_html
        .as_deref()
        .map(strip_tags_keep_breaks)
        .filter(|s| !s.trim().is_empty());

    let mut body = pick_non_empty(article.rewrite_body.as_deref())
        .or_else(|| pick_non_empty(article.translation_md.as_deref()))
        .or(html_plain)
        .unwrap_or_else(|| article.summary.trim().to_string());

    if body.is_empty() {
        body = pick_non_empty(article.title_zh.as_deref())
            .unwrap_or_else(|| article.title.trim().to_string());
    }

    let Some(meta) = article
        .social_meta_json
        .as_deref()
        .and_then(|raw| serde_json::from_str::<SocialPostMeta>(raw).ok())
    else {
        return body;
    };

    let mut sections: Vec<String> = Vec::new();
    if article.origin == "social" {
        let plat = social_platform_label(&meta.platform);
        let author = if meta.author.trim().is_empty() {
            article.source_name.trim()
        } else {
            meta.author.trim()
        };
        let mut header = format!("【来源平台：{plat} · 作者：{author}");
        if !meta.handle.trim().is_empty() {
            header.push_str(&format!(" ({})", meta.handle.trim()));
        }
        header.push('】');
        if meta.is_repost {
            if let Some(ref rb) = meta.repost_by.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                header.push_str(&format!("（转发自：{rb}）"));
            }
        }
        sections.push(header);
    }

    if !body.is_empty() {
        sections.push(body.clone());
    }

    if let Some(ref q) = meta.quoted {
        let q_text = q.text.trim();
        if !q_text.is_empty() {
            let prefix: String = q_text.chars().take(40).collect();
            if prefix.is_empty() || !body.contains(&prefix) {
                let mut q_head = format!("【引用原帖 · {}", q.author.trim());
                if !q.handle.trim().is_empty() {
                    q_head.push_str(&format!(" ({})", q.handle.trim()));
                }
                q_head.push('】');
                let mut q_block = format!("{q_head}\n{q_text}");
                if let Some(ref u) = q.url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    q_block.push_str(&format!("\n链接：{u}"));
                }
                sections.push(q_block);
            }
        }
    }

    let mut seen_urls: Vec<String> = Vec::new();
    let mut card_blocks: Vec<String> = Vec::new();
    for card in meta.link_card.iter().chain(meta.links.iter()) {
        let u = card.url.trim();
        let t = card.title.trim();
        let d = card.description.trim();
        if u.is_empty() || (t.is_empty() && d.is_empty()) {
            continue;
        }
        if !article.link.trim().is_empty() && u.eq_ignore_ascii_case(article.link.trim()) {
            continue;
        }
        if seen_urls.iter().any(|s| s.eq_ignore_ascii_case(u)) {
            continue;
        }
        seen_urls.push(u.to_string());
        let dom = if card.domain.trim().is_empty() {
            domain_from_url(u)
        } else {
            card.domain.trim().to_string()
        };
        let mut blk = if t.is_empty() {
            format!("【附带链接】（{dom}）")
        } else if dom.is_empty() {
            format!("【附带链接】{t}")
        } else {
            format!("【附带链接】{t}（{dom}）")
        };
        if !d.is_empty() {
            blk.push_str(&format!("\n{d}"));
        }
        blk.push_str(&format!("\n{u}"));
        card_blocks.push(blk);
        if card_blocks.len() >= 3 {
            break;
        }
    }
    sections.extend(card_blocks);

    let img_count = meta.images.len() + meta.quoted.as_ref().map(|q| q.images.len()).unwrap_or(0);
    if img_count > 0 && body.chars().count() < 120 {
        sections.push(format!("（附带 {img_count} 张配图）"));
    }

    sections.join("\n\n")
}

/// Builds bounded AI prompt material combining正文, structured social metadata, and any cached HN discussion.
pub fn build_article_ai_material(state: &SipState, article: &RssArticle, max_chars: usize) -> String {
    let mut full = format_article_content_with_social(article);
    let hn_ctx = crate::hn_discussion::format_hn_context_for_ai(state, article);
    if !hn_ctx.is_empty() {
        full.push_str(&hn_ctx);
    }
    full.chars().take(max_chars).collect()
}

pub(crate) fn extract_all_images(html: &str) -> Vec<String> {
    static IMG_TAG_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?is)<img\b(?:[^>"']|"[^"]*"|'[^']*')*>"#).unwrap());
    static SRC_ATTR_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?is)\bsrc=(?:"([^"]*)"|'([^']*)')"#).unwrap());
    let mut out = Vec::new();
    for tag in IMG_TAG_RE.find_iter(html) {
        if let Some(cap) = SRC_ATTR_RE.captures(tag.as_str()) {
            if let Some(m) = cap.get(1).or_else(|| cap.get(2)) {
                let u = m.as_str().trim();
                if u.starts_with("http://") || u.starts_with("https://") {
                    if !out.iter().any(|x| x == u) {
                        out.push(u.to_string());
                    }
                }
            }
        }
        if out.len() >= 9 {
            break;
        }
    }
    out
}

pub(crate) fn make_post_title(text: &str, author: &str) -> String {
    let first_line = text
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let clipped: String = first_line.chars().take(72).collect();
    if clipped.is_empty() {
        format!("{author} 发布了动态")
    } else if first_line.chars().count() > 72 {
        format!("{clipped}…")
    } else {
        clipped
    }
}

pub(crate) fn clean_weibo_text(raw: &str) -> String {
    let s = raw
        .replace('\u{200b}', "")
        .trim()
        .to_string();
    let s = s
        .strip_suffix("...展开")
        .or_else(|| s.strip_suffix("…展开"))
        .or_else(|| s.strip_suffix("...全文"))
        .or_else(|| s.strip_suffix("…全文"))
        .unwrap_or(&s);
    s.trim().to_string()
}

fn parse_weibo_time_ms(raw: &str) -> i64 {
    let s = raw.trim();
    if s.is_empty() {
        return 0;
    }
    if let Ok(dt) = chrono::DateTime::parse_from_str(s, "%a %b %d %H:%M:%S %z %Y") {
        return dt.timestamp_millis();
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(s) {
        return dt.timestamp_millis();
    }
    let now_utc = chrono::Utc::now();
    let now = now_utc.timestamp_millis();
    if s.contains("刚刚") {
        return now;
    }
    if let Some(sec) = s.strip_suffix("秒前").and_then(|n| n.trim().parse::<i64>().ok()) {
        return now - sec * 1_000;
    }
    if let Some(m) = s.strip_suffix("分钟前").and_then(|n| n.trim().parse::<i64>().ok()) {
        return now - m * 60_000;
    }
    if let Some(h) = s.strip_suffix("小时前").and_then(|n| n.trim().parse::<i64>().ok()) {
        return now - h * 3_600_000;
    }
    let tz8 = chrono::FixedOffset::east_opt(8 * 3600).unwrap();
    if let Some(rest) = s.strip_prefix("昨天").map(str::trim) {
        if let Ok(t) = chrono::NaiveTime::parse_from_str(rest, "%H:%M") {
            let local_today = now_utc.with_timezone(&tz8).date_naive();
            if let Some(yday) = local_today.pred_opt() {
                if let Some(dt) = yday.and_time(t).and_local_timezone(tz8).single() {
                    return dt.timestamp_millis();
                }
            }
        }
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        if let Some(dt) = d.and_hms_opt(12, 0, 0).and_then(|ndt| ndt.and_local_timezone(tz8).single()) {
            return dt.timestamp_millis();
        }
    }
    if let Some((mm, dd)) = s.split_once('-').and_then(|(m, d)| {
        let mn = m.trim().parse::<u32>().ok()?;
        let dn = d.trim().parse::<u32>().ok()?;
        Some((mn, dn))
    }) {
        let cur_year = chrono::Datelike::year(&now_utc.with_timezone(&tz8));
        if let Some(d) = chrono::NaiveDate::from_ymd_opt(cur_year, mm, dd) {
            if let Some(dt) = d.and_hms_opt(12, 0, 0).and_then(|ndt| ndt.and_local_timezone(tz8).single()) {
                return dt.timestamp_millis();
            }
        }
    }
    now
}

fn extract_weibo_playback_url(mi: &Value) -> Option<String> {
    if let Some(url) = mi
        .get("mp4_720p_mp4")
        .or_else(|| mi.get("mp4_hd_url"))
        .or_else(|| mi.get("stream_url_hd"))
        .or_else(|| mi.get("mp4_sd_url"))
        .or_else(|| mi.get("stream_url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with("http"))
    {
        return Some(normalize_social_media_url(url));
    }
    if let Some(arr) = mi.get("playback_list").and_then(Value::as_array) {
        for item in arr {
            if let Some(u) = item
                .pointer("/play_info/url")
                .or_else(|| item.get("url"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| s.starts_with("http"))
            {
                return Some(normalize_social_media_url(u));
            }
        }
    }
    None
}

fn extract_weibo_video_and_links(
    proxy_fn: &dyn Fn(&str) -> String,
    mblog: &Value,
    plain: &mut String,
) -> (Option<SocialVideoMeta>, Vec<SocialLinkCard>) {
    let mut video: Option<SocialVideoMeta> = None;
    let mut links: Vec<SocialLinkCard> = Vec::new();
    let mut seen_urls: std::collections::HashSet<String> = std::collections::HashSet::new();

    if let Some(pi) = mblog.get("page_info") {
        let obj_type = pi
            .get("object_type")
            .or_else(|| pi.get("type"))
            .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_i64().map(|n| n.to_string())))
            .unwrap_or_default()
            .to_ascii_lowercase();
        let poster = pi
            .pointer("/page_pic/url")
            .or_else(|| pi.get("page_pic").filter(|v| v.is_string()))
            .or_else(|| pi.pointer("/pic_info/pic_big/url"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(&proxy_fn);
        if let Some(mi) = pi.get("media_info") {
            if let Some(url) = extract_weibo_playback_url(mi) {
                let dur = mi.get("duration").and_then(Value::as_i64).map(|d| d * 1000);
                video = Some(SocialVideoMeta {
                    url,
                    poster: poster.clone(),
                    duration_ms: dur,
                    is_gif: obj_type == "gif",
                });
            }
        }
        if video.is_none() && obj_type != "video" {
            if let Some(page_url) = pi
                .get("page_url")
                .or_else(|| pi.get("short_url"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| s.starts_with("http") && !s.contains("weibo.com/p/photo"))
            {
                let low = page_url.to_ascii_lowercase();
                if seen_urls.insert(low) {
                    let title = pi
                        .get("page_title")
                        .or_else(|| pi.get("content1"))
                        .and_then(Value::as_str)
                        .unwrap_or(page_url)
                        .trim()
                        .to_string();
                    let description = pi
                        .get("content2")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    links.push(SocialLinkCard {
                        url: page_url.to_string(),
                        title,
                        description,
                        thumb: poster,
                        domain: domain_from_url(page_url),
                    });
                }
            }
        }
    }

    if video.is_none() {
        if let Some(items) = mblog.pointer("/mix_media_info/items").and_then(Value::as_array) {
            for item in items {
                if item.get("type").and_then(Value::as_str) == Some("video") {
                    let data = item.get("data").unwrap_or(&Value::Null);
                    let mi = data.get("media_info").unwrap_or(data);
                    if let Some(url) = extract_weibo_playback_url(mi) {
                        let poster = data
                            .pointer("/page_pic/url")
                            .or_else(|| data.get("page_pic").filter(|v| v.is_string()))
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(&proxy_fn);
                        let dur = mi.get("duration").and_then(Value::as_i64).map(|d| d * 1000);
                        video = Some(SocialVideoMeta {
                            url,
                            poster,
                            duration_ms: dur,
                            is_gif: false,
                        });
                        break;
                    }
                }
            }
        }
    }

    if let Some(urls) = mblog.get("url_struct").and_then(Value::as_array) {
        for u in urls {
            let ori = u
                .get("ori_url")
                .or_else(|| u.get("long_url"))
                .or_else(|| u.get("short_url"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if ori.is_empty() || !ori.starts_with("http") {
                continue;
            }
            let low = ori.to_ascii_lowercase();
            if low.contains("sinaimg.cn") || low.contains("photo.weibo") || (low.contains("video.weibo") && video.is_some()) {
                continue;
            }
            if let Some(short) = u.get("short_url").and_then(Value::as_str) {
                if !short.is_empty() && plain.contains(short) && ori != short {
                    *plain = plain.replace(short, ori);
                }
            }
            if seen_urls.insert(low) {
                let title = u
                    .get("url_title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != "网页链接")
                    .unwrap_or(ori)
                    .to_string();
                links.push(SocialLinkCard {
                    url: ori.to_string(),
                    title,
                    description: String::new(),
                    thumb: None,
                    domain: domain_from_url(ori),
                });
            }
        }
    }

    (video, links)
}

pub(crate) fn parse_weibo_cards_json(
    state: &SipState,
    feed_id: &str,
    uid: &str,
    user_name: &str,
    avatar: Option<String>,
    cards: &[Value],
) -> Vec<RssArticle> {
    let mut out = Vec::new();
    for card in cards {
        if let Some(ct) = card.get("card_type").and_then(Value::as_i64) {
            if ct != 9 {
                continue;
            }
        }
        let Some(mblog) = card.get("mblog") else {
            continue;
        };
        let mid = mblog
            .get("id")
            .or_else(|| mblog.get("mid"))
            .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_i64().map(|n| n.to_string())))
            .unwrap_or_default();
        if mid.is_empty() {
            continue;
        }
        let is_truncated = crate::weibo::weibo_obj_needs_longtext(mblog);
        let mut plain = if let Some(embedded) = crate::weibo::extract_embedded_weibo_longtext(mblog) {
            embedded
        } else {
            let raw_html = mblog
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("");
            clean_weibo_text(&strip_tags_keep_breaks(&recover_weibo_html_links(raw_html)))
        };
        let created_at = mblog
            .get("created_at")
            .and_then(Value::as_str)
            .unwrap_or("");
        let ts = parse_weibo_time_ms(created_at);
        let link = format!("https://m.weibo.cn/detail/{mid}");

        let mut images = Vec::new();
        if let Some(pics) = mblog.get("pics").and_then(Value::as_array) {
            for p in pics.iter().take(9) {
                if let Some(u) = p
                    .get("large")
                    .and_then(|l| l.get("url"))
                    .and_then(Value::as_str)
                    .or_else(|| p.get("url").and_then(Value::as_str))
                {
                    images.push(proxy_if_needed(state, u));
                }
            }
        }
        let (video, links) = extract_weibo_video_and_links(&|u| proxy_if_needed(state, u), mblog, &mut plain);

        let quoted = mblog.get("retweeted_status").and_then(|rt| {
            let rt_truncated = crate::weibo::weibo_obj_needs_longtext(rt);
            let mut rt_text = if let Some(embedded_rt) = crate::weibo::extract_embedded_weibo_longtext(rt) {
                embedded_rt
            } else {
                clean_weibo_text(&strip_tags_keep_breaks(&recover_weibo_html_links(
                    rt.get("text").and_then(Value::as_str).unwrap_or(""),
                )))
            };
            let (rt_video, _) = extract_weibo_video_and_links(&|u| proxy_if_needed(state, u), rt, &mut rt_text);
            let mut rt_imgs = Vec::new();
            if let Some(pics) = rt.get("pics").and_then(Value::as_array) {
                for p in pics.iter().take(4) {
                    if let Some(u) = p
                        .get("large")
                        .and_then(|l| l.get("url"))
                        .and_then(Value::as_str)
                        .or_else(|| p.get("url").and_then(Value::as_str))
                    {
                        rt_imgs.push(proxy_if_needed(state, u));
                    }
                }
            }
            if rt_text.is_empty() && rt_video.is_none() && rt_imgs.is_empty() {
                return None;
            }
            let rt_user = rt
                .get("user")
                .and_then(|u| u.get("screen_name"))
                .and_then(Value::as_str)
                .unwrap_or("原博主")
                .to_string();
            let rt_id = rt
                .get("id")
                .or_else(|| rt.get("mid"))
                .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_i64().map(|n| n.to_string())))
                .unwrap_or_default();
            Some(SocialQuotedPost {
                author: rt_user.clone(),
                handle: format!("@{rt_user}"),
                text: rt_text,
                url: if rt_id.is_empty() {
                    None
                } else {
                    Some(format!("https://m.weibo.cn/detail/{rt_id}"))
                },
                images: rt_imgs,
                video: rt_video,
                truncated: rt_truncated,
            })
        });

        let post_user = mblog.get("user").unwrap_or(&Value::Null);
        let author = post_user
            .get("screen_name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(user_name)
            .to_string();
        let author_uid = post_user
            .get("idstr")
            .or_else(|| post_user.get("id"))
            .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_i64().map(|n| n.to_string())))
            .unwrap_or_default();
        let post_avatar = post_user
            .get("avatar_hd")
            .or_else(|| post_user.get("profile_image_url"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(|u| proxy_if_needed(state, u))
            .or_else(|| avatar.clone());
        let handle = if !uid.is_empty() {
            format!("uid:{uid}")
        } else if !author_uid.is_empty() {
            format!("uid:{author_uid}")
        } else {
            author.clone()
        };

        let meta = SocialPostMeta {
            platform: "weibo".to_string(),
            author: author.clone(),
            handle,
            avatar: post_avatar,
            images: images.clone(),
            video: video.clone(),
            quoted: quoted.clone(),
            link_card: links.first().cloned(),
            links: links.clone(),
            repost_by: if quoted.is_some() { Some(author.clone()) } else { None },
            likes: mblog.get("attitudes_count").and_then(Value::as_i64).unwrap_or(0),
            reposts: mblog.get("reposts_count").and_then(Value::as_i64).unwrap_or(0),
            replies: mblog.get("comments_count").and_then(Value::as_i64).unwrap_or(0),
            is_repost: quoted.is_some(),
            truncated: is_truncated,
            longtext_checked: !is_truncated,
            ..Default::default()
        };

        let clean_plain = if plain.is_empty() && quoted.is_some() {
            "转发微博".to_string()
        } else {
            plain.clone()
        };
        let summary_text = if !plain.is_empty() {
            plain.chars().take(280).collect()
        } else if let Some(ref q) = quoted {
            format!("转发 @{}：{}", q.author, q.text.chars().take(180).collect::<String>())
        } else {
            String::new()
        };
        let cover_img = images
            .first()
            .cloned()
            .or_else(|| video.as_ref().and_then(|v| v.poster.clone()))
            .or_else(|| links.first().and_then(|c| c.thumb.clone()))
            .or_else(|| quoted.as_ref().and_then(|q| q.images.first().cloned()))
            .or_else(|| quoted.as_ref().and_then(|q| q.video.as_ref().and_then(|v| v.poster.clone())));

        out.push(RssArticle {
            id: format!("social:wb:{mid}"),
            source_id: feed_id.to_string(),
            source_name: author.clone(),
            origin: "social".to_string(),
            title: make_post_title(&clean_plain, &author),
            title_zh: None,
            summary: summary_text,
            link,
            image: cover_img,
            audio_url: None,
            video_url: video.as_ref().map(|v| v.url.clone()),
            published: Some(created_at.to_string()),
            published_ts: ts,
            content_html: Some(plain_social_text_to_html(&clean_plain)),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec!["微博".to_string()],
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: ((clean_plain.chars().count() / 350).max(1)) as i32,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        });
    }
    out
}

fn extract_weibo_desktop_pics(
    proxy_fn: &dyn Fn(&str) -> String,
    item: &Value,
    max_pics: usize,
) -> Vec<String> {
    let mut images = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(pic_infos) = item.get("pic_infos").and_then(Value::as_object) {
        let ordered_ids: Vec<String> = item
            .get("pic_ids")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(String::from)
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| pic_infos.keys().cloned().collect());

        for pid in ordered_ids.into_iter().take(max_pics) {
            if let Some(info) = pic_infos.get(&pid) {
                if let Some(u) = info
                    .pointer("/largest/url")
                    .or_else(|| info.pointer("/original/url"))
                    .or_else(|| info.pointer("/large/url"))
                    .or_else(|| info.pointer("/bmiddle/url"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    let pu = proxy_fn(u);
                    if seen.insert(pu.clone()) {
                        images.push(pu);
                    }
                }
            }
        }
    }
    if images.len() < max_pics {
        if let Some(items) = item.pointer("/mix_media_info/items").and_then(Value::as_array) {
            for mi in items {
                if mi.get("type").and_then(Value::as_str) != Some("pic") {
                    continue;
                }
                let data = mi.get("data").unwrap_or(&Value::Null);
                if let Some(u) = data
                    .pointer("/largest/url")
                    .or_else(|| data.pointer("/original/url"))
                    .or_else(|| data.pointer("/large/url"))
                    .or_else(|| data.get("url"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    let pu = proxy_fn(u);
                    if seen.insert(pu.clone()) {
                        images.push(pu);
                        if images.len() >= max_pics {
                            break;
                        }
                    }
                }
            }
        }
    }
    images
}

pub(crate) fn parse_weibo_desktop_ajax_list(
    proxy_fn: impl Fn(&str) -> String,
    feed_id: &str,
    uid: &str,
    fallback_name: &str,
    fallback_avatar: Option<String>,
    list: &[Value],
) -> (String, Option<String>, Vec<RssArticle>) {
    let mut display_name = fallback_name.to_string();
    let mut avatar = fallback_avatar;
    let mut out = Vec::new();

    for mblog in list.iter().take(25) {
        let mid = mblog
            .get("idstr")
            .or_else(|| mblog.get("id"))
            .or_else(|| mblog.get("mid"))
            .and_then(|v| {
                v.as_str()
                    .map(String::from)
                    .or_else(|| v.as_i64().map(|n| n.to_string()))
            })
            .unwrap_or_default();
        if mid.is_empty() {
            continue;
        }
        let mblogid = mblog
            .get("mblogid")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());

        let is_truncated = crate::weibo::weibo_obj_needs_longtext(mblog);
        let mut raw_text = if let Some(embedded) = crate::weibo::extract_embedded_weibo_longtext(mblog) {
            embedded
        } else {
            clean_weibo_text(
                &mblog
                    .get("text_raw")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.trim().to_string())
                    .unwrap_or_else(|| {
                        strip_tags_keep_breaks(&recover_weibo_html_links(
                            mblog.get("text").and_then(Value::as_str).unwrap_or(""),
                        ))
                    }),
            )
        };
        let created_at = mblog.get("created_at").and_then(Value::as_str).unwrap_or("");
        let ts = parse_weibo_time_ms(created_at);

        let user = mblog.get("user").unwrap_or(&Value::Null);
        let author_uid = user
            .get("idstr")
            .or_else(|| user.get("id"))
            .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_i64().map(|n| n.to_string())))
            .unwrap_or_default();
        let link_uid = if !uid.is_empty() { uid } else { author_uid.as_str() };
        let link = match (mblogid, link_uid.is_empty()) {
            (Some(bid), false) => format!("https://weibo.com/{link_uid}/{bid}"),
            _ => format!("https://m.weibo.cn/detail/{mid}"),
        };
        let author = user
            .get("screen_name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(&display_name)
            .to_string();
        if !uid.is_empty() && display_name == uid && !author.is_empty() {
            display_name = author.clone();
        }
        let post_avatar = user
            .get("avatar_hd")
            .or_else(|| user.get("avatar_large"))
            .or_else(|| user.get("profile_image_url"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(|u| proxy_fn(u));
        if avatar.is_none() && post_avatar.is_some() {
            avatar = post_avatar.clone();
        }

        let images = extract_weibo_desktop_pics(&proxy_fn, mblog, 9);
        let (video, links) = extract_weibo_video_and_links(&proxy_fn, mblog, &mut raw_text);
        let quoted = mblog.get("retweeted_status").and_then(|rt| {
            let rt_truncated = crate::weibo::weibo_obj_needs_longtext(rt);
            let mut rt_text = if let Some(embedded_rt) = crate::weibo::extract_embedded_weibo_longtext(rt) {
                embedded_rt
            } else {
                clean_weibo_text(
                    &rt.get("text_raw")
                        .and_then(Value::as_str)
                        .filter(|s| !s.trim().is_empty())
                        .map(|s| s.trim().to_string())
                        .unwrap_or_else(|| {
                            strip_tags_keep_breaks(&recover_weibo_html_links(
                                rt.get("text").and_then(Value::as_str).unwrap_or(""),
                            ))
                        }),
                )
            };
            let (rt_video, _) = extract_weibo_video_and_links(&proxy_fn, rt, &mut rt_text);
            let rt_imgs = extract_weibo_desktop_pics(&proxy_fn, rt, 4);
            if rt_text.is_empty() && rt_video.is_none() && rt_imgs.is_empty() {
                return None;
            }
            let rt_user = rt
                .pointer("/user/screen_name")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("原博主")
                .to_string();
            let rt_id = rt
                .get("idstr")
                .or_else(|| rt.get("id"))
                .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_i64().map(|n| n.to_string())))
                .unwrap_or_default();
            Some(SocialQuotedPost {
                author: rt_user.clone(),
                handle: format!("@{rt_user}"),
                text: rt_text,
                url: if rt_id.is_empty() {
                    None
                } else {
                    Some(format!("https://m.weibo.cn/detail/{rt_id}"))
                },
                images: rt_imgs,
                video: rt_video,
                truncated: rt_truncated,
            })
        });

        let handle = if !uid.is_empty() {
            format!("uid:{uid}")
        } else if !author_uid.is_empty() {
            format!("uid:{author_uid}")
        } else {
            author.clone()
        };

        let meta = SocialPostMeta {
            platform: "weibo".to_string(),
            author: author.clone(),
            handle,
            avatar: post_avatar.or_else(|| avatar.clone()),
            images: images.clone(),
            video: video.clone(),
            quoted: quoted.clone(),
            link_card: links.first().cloned(),
            links: links.clone(),
            repost_by: if quoted.is_some() { Some(author.clone()) } else { None },
            likes: mblog.get("attitudes_count").and_then(Value::as_i64).unwrap_or(0),
            reposts: mblog.get("reposts_count").and_then(Value::as_i64).unwrap_or(0),
            replies: mblog.get("comments_count").and_then(Value::as_i64).unwrap_or(0),
            is_repost: quoted.is_some(),
            truncated: is_truncated,
            longtext_checked: !is_truncated,
            ..Default::default()
        };

        let clean_raw = if raw_text.is_empty() && quoted.is_some() {
            "转发微博".to_string()
        } else {
            raw_text.clone()
        };
        let summary_text = if !raw_text.is_empty() {
            raw_text.chars().take(280).collect()
        } else if let Some(ref q) = quoted {
            format!("转发 @{}：{}", q.author, q.text.chars().take(180).collect::<String>())
        } else {
            String::new()
        };
        let cover_img = images
            .first()
            .cloned()
            .or_else(|| video.as_ref().and_then(|v| v.poster.clone()))
            .or_else(|| links.first().and_then(|c| c.thumb.clone()))
            .or_else(|| quoted.as_ref().and_then(|q| q.images.first().cloned()))
            .or_else(|| quoted.as_ref().and_then(|q| q.video.as_ref().and_then(|v| v.poster.clone())));

        out.push(RssArticle {
            id: format!("social:wb:{mid}"),
            source_id: feed_id.to_string(),
            source_name: author.clone(),
            origin: "social".to_string(),
            title: make_post_title(&clean_raw, &author),
            title_zh: None,
            summary: summary_text,
            link,
            image: cover_img,
            audio_url: None,
            video_url: video.as_ref().map(|v| v.url.clone()),
            published: Some(created_at.to_string()),
            published_ts: ts,
            content_html: Some(plain_social_text_to_html(&clean_raw)),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec!["微博".to_string()],
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: ((clean_raw.chars().count() / 350).max(1)) as i32,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        });
    }

    out.sort_by(|a, b| b.published_ts.cmp(&a.published_ts));
    (display_name, avatar, out)
}

async fn fetch_weibo_desktop_ajax(
    state: &SipState,
    feed_id: &str,
    uid: &str,
    cookie: &str,
) -> Result<(String, Option<String>, Vec<RssArticle>)> {
    let url = format!("https://weibo.com/ajax/statuses/mymblog?uid={uid}&page=1&feature=0");
    let mut req = state
        .http()
        .get(&url)
        .header("User-Agent", DESKTOP_UA)
        .header("Referer", format!("https://weibo.com/u/{uid}"))
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*")
        .header("Cookie", cookie);
    if let Some(xsrf) = extract_xsrf_from_cookie(cookie) {
        req = req.header("X-XSRF-TOKEN", xsrf);
    }
    let resp = req.send().await?;
    let status = resp.status().as_u16();
    if status != 200 {
        return Err(anyhow!("weibo.com 返回 HTTP {status}"));
    }
    let body = resp.text().await?;
    let v: Value = serde_json::from_str(&body)
        .map_err(|_| anyhow!("weibo.com 未返回 JSON（登录态可能已过期，请重新登录微博）"))?;
    if v.get("ok").and_then(Value::as_i64) != Some(1) {
        return Err(anyhow!("weibo.com 登录态失效或风控拦截，请重新登录微博"));
    }
    let mut list = v
        .pointer("/data/list")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    crate::weibo::hydrate_weibo_desktop_longtext(state, cookie, &mut list).await;
    let (name, avatar, articles) = parse_weibo_desktop_ajax_list(
        |u| proxy_if_needed(state, u),
        feed_id,
        uid,
        uid,
        None,
        &list,
    );
    Ok((name, avatar, articles))
}

async fn fetch_weibo_user(
    state: &SipState,
    feed_id: &str,
    uid: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>)> {
    let cookie = get_secret(state, KEY_WEIBO_COOKIE);
    let mut errs: Vec<String> = Vec::new();

    // Strategy 1: Desktop weibo.com Ajax API when logged in with Weibo Cookie (most reliable, no m.weibo.cn 432)
    if let Some(ref c) = cookie {
        match fetch_weibo_desktop_ajax(state, feed_id, uid, c).await {
            Ok((name, avatar, articles)) if !articles.is_empty() => {
                return Ok((name, avatar, format!("https://weibo.com/u/{uid}"), articles));
            }
            Ok(_) => errs.push("weibo.com 未返回动态".to_string()),
            Err(e) => errs.push(e.to_string()),
        }
    }

    // Strategy 2: Mobile m.weibo.cn API (with MWeibo-Pwa & optional Cookie/XSRF)
    let profile_url = format!("https://m.weibo.cn/api/container/getIndex?type=uid&value={uid}");
    let mut req = state
        .http()
        .get(&profile_url)
        .header("User-Agent", MOBILE_UA)
        .header("Referer", format!("https://m.weibo.cn/u/{uid}"))
        .header("MWeibo-Pwa", "1")
        .header("X-Requested-With", "XMLHttpRequest")
        .header("Accept", "application/json, text/plain, */*");
    if let Some(ref c) = cookie {
        req = req.header("Cookie", c);
        if let Some(xsrf) = extract_xsrf_from_cookie(c) {
            req = req.header("X-XSRF-TOKEN", xsrf);
        }
    }

    let direct_res: Result<(String, Option<String>, Vec<RssArticle>)> = async {
        let resp = req.send().await?;
        if !resp.status().is_success() {
            return Err(anyhow!("m.weibo.cn 返回 HTTP {}", resp.status().as_u16()));
        }
        let v: Value = resp.json().await?;
        if v.get("ok").and_then(Value::as_i64) != Some(1) {
            return Err(anyhow!("m.weibo.cn 未返回用户数据"));
        }
        let user_info = v.pointer("/data/userInfo").unwrap_or(&Value::Null);
        let screen_name = user_info
            .get("screen_name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(uid)
            .to_string();
        let avatar = user_info
            .get("avatar_hd")
            .or_else(|| user_info.get("profile_image_url"))
            .and_then(Value::as_str)
            .map(|u| proxy_if_needed(state, u));

        let container_id = v
            .pointer("/data/tabsInfo/tabs")
            .and_then(Value::as_array)
            .and_then(|tabs| {
                tabs.iter()
                    .find(|t| t.get("tab_type").and_then(Value::as_str) == Some("weibo"))
                    .and_then(|t| t.get("containerid").and_then(Value::as_str))
            })
            .map(String::from)
            .unwrap_or_else(|| format!("107603{uid}"));

        let timeline_url = format!(
            "https://m.weibo.cn/api/container/getIndex?type=uid&value={uid}&containerid={container_id}"
        );
        let mut t_req = state
            .http()
            .get(&timeline_url)
            .header("User-Agent", MOBILE_UA)
            .header("Referer", format!("https://m.weibo.cn/u/{uid}"))
            .header("MWeibo-Pwa", "1")
            .header("X-Requested-With", "XMLHttpRequest")
            .header("Accept", "application/json, text/plain, */*");
        if let Some(ref c) = cookie {
            t_req = t_req.header("Cookie", c);
            if let Some(xsrf) = extract_xsrf_from_cookie(c) {
                t_req = t_req.header("X-XSRF-TOKEN", xsrf);
            }
        }
        let t_resp = t_req.send().await?;
        if !t_resp.status().is_success() {
            return Err(anyhow!("m.weibo.cn 动态流返回 HTTP {}", t_resp.status().as_u16()));
        }
        let tv: Value = t_resp.json().await?;
        let mut cards = tv
            .pointer("/data/cards")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        crate::weibo::hydrate_weibo_mobile_longtext(state, cookie.as_deref(), &mut cards).await;
        let articles = parse_weibo_cards_json(state, feed_id, uid, &screen_name, avatar.clone(), &cards);
        Ok((screen_name, avatar, articles))
    }
    .await;

    match direct_res {
        Ok((name, avatar, articles)) if !articles.is_empty() => {
            Ok((name, avatar, format!("https://weibo.com/u/{uid}"), articles))
        }
        direct_err => {
            match direct_err {
                Ok((name, avatar, empty)) => return Ok((name, avatar, format!("https://weibo.com/u/{uid}"), empty)),
                Err(e) => errs.push(e.to_string()),
            }
            if crate::everyinfra::is_configured(state) {
                match crate::everyinfra::fetch_weibo_user_posts(state, feed_id, uid).await {
                    Ok((name, av, site, arts)) if !arts.is_empty() => {
                        return Ok((name, av, site.unwrap_or_else(|| format!("https://weibo.com/u/{uid}")), arts));
                    }
                    Ok(_) => errs.push("EveryInfra 未返回微博动态".to_string()),
                    Err(e) => errs.push(e.to_string()),
                }
            }
            Err(anyhow!(
                "无法读取该微博动态（{}）。请在「设置 → 社交平台 → 微博」点击「重新登录微博」，或配置 EveryInfra API Key。",
                errs.join("；")
            ))
        }
    }
}

fn parse_twitterapi_tweets(
    state: &SipState,
    feed_id: &str,
    handle: &str,
    payload: &Value,
) -> (String, Option<String>, Vec<RssArticle>) {
    let tweets = payload
        .pointer("/data/tweets")
        .or_else(|| payload.get("tweets"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut display_name = format!("@{handle}");
    let mut avatar: Option<String> = None;
    let mut out = Vec::new();

    for tw in &tweets {
        let tid = tw.get("id").and_then(Value::as_str).unwrap_or("");
        if tid.is_empty() {
            continue;
        }
        let author_obj = tw.get("author").unwrap_or(&Value::Null);
        if crate::social_filter::is_x_tweet_sensitive(tw, tw)
            || crate::social_filter::is_x_user_sensitive(author_obj)
        {
            continue;
        }
        let name = author_obj
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(handle)
            .to_string();
        let uname = author_obj
            .get("userName")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(handle)
            .to_string();
        if display_name.starts_with('@') {
            display_name = name.clone();
        }
        if avatar.is_none() {
            avatar = author_obj
                .get("profilePicture")
                .and_then(Value::as_str)
                .map(|u| proxy_if_needed(state, &u.replace("_normal", "_400x400")));
        }
        let created = tw.get("createdAt").and_then(Value::as_str).unwrap_or("");
        let ts = parse_weibo_time_ms(created);
        let link = tw
            .get("url")
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or_else(|| format!("https://x.com/{uname}/status/{tid}"));

        let (images, video, _) = crate::x_client::extract_x_media(tw, &normalize_social_media_url);

        let quoted = tw.get("quoted_tweet").and_then(|qt| {
            let (q_imgs, q_vid, _) = crate::x_client::extract_x_media(qt, &normalize_social_media_url);
            let (qt_text, _) = crate::x_client::expand_x_urls_and_cards(
                qt,
                qt.get("text").and_then(Value::as_str).unwrap_or("").trim(),
                None,
            );
            if qt_text.is_empty() && q_imgs.is_empty() && q_vid.is_none() {
                return None;
            }
            let q_author = qt
                .pointer("/author/name")
                .and_then(Value::as_str)
                .unwrap_or("Quoted")
                .to_string();
            let q_handle = qt
                .pointer("/author/userName")
                .and_then(Value::as_str)
                .map(|s| format!("@{s}"))
                .unwrap_or_default();
            Some(SocialQuotedPost {
                author: q_author,
                handle: q_handle,
                text: qt_text,
                url: qt.get("url").and_then(Value::as_str).map(String::from),
                images: q_imgs,
                video: q_vid,
                ..Default::default()
            })
        });

        let raw_tw_text = tw.get("text").and_then(Value::as_str).unwrap_or("");
        let (expanded_tw_text, links) = crate::x_client::expand_x_urls_and_cards(
            tw,
            raw_tw_text,
            quoted.as_ref().and_then(|q| q.url.as_deref()),
        );
        let text = clean_social_text(
            &expanded_tw_text,
            !images.is_empty() || video.is_some() || quoted.is_some(),
        );
        let link_urls: Vec<String> = links.iter().map(|l| l.url.clone()).collect();
        if crate::social_filter::is_nsfw_post_text(&text, &link_urls) {
            continue;
        }
        let meta = SocialPostMeta {
            platform: "x".to_string(),
            author: name.clone(),
            handle: format!("@{uname}"),
            avatar: avatar.clone(),
            images: images.clone(),
            video: video.clone(),
            quoted: quoted.clone(),
            link_card: links.first().cloned(),
            links: links.clone(),
            repost_by: None,
            likes: tw.get("likeCount").and_then(Value::as_i64).unwrap_or(0),
            reposts: tw.get("retweetCount").and_then(Value::as_i64).unwrap_or(0),
            replies: tw.get("replyCount").and_then(Value::as_i64).unwrap_or(0),
            is_repost: tw.get("retweeted_tweet").is_some_and(|v| !v.is_null()),
            ..Default::default()
        };

        let summary_text = if !text.is_empty() {
            text.chars().take(280).collect()
        } else if let Some(ref q) = quoted {
            format!("引用 {}：{}", q.author, q.text.chars().take(180).collect::<String>())
        } else {
            String::new()
        };
        let cover_img = images
            .first()
            .cloned()
            .or_else(|| video.as_ref().and_then(|v| v.poster.clone()))
            .or_else(|| links.first().and_then(|c| c.thumb.clone()));

        out.push(RssArticle {
            id: format!("social:x:{tid}"),
            source_id: feed_id.to_string(),
            source_name: name.clone(),
            origin: "social".to_string(),
            title: make_post_title(&text, &name),
            title_zh: None,
            summary: summary_text,
            link,
            image: cover_img,
            audio_url: None,
            video_url: video.as_ref().map(|v| v.url.clone()),
            published: Some(created.to_string()),
            published_ts: ts,
            content_html: Some(plain_social_text_to_html(&text)),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec!["X".to_string()],
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        });
    }
    (display_name, avatar, out)
}

pub(crate) struct SocialFetchOutcome {
    pub(crate) title: String,
    pub(crate) avatar: Option<String>,
    pub(crate) site_url: Option<String>,
    pub(crate) articles: Vec<RssArticle>,
    pub(crate) fetch_mode: &'static str,
    pub(crate) notice: Option<String>,
}

async fn fetch_x_user(
    state: &SipState,
    feed_id: &str,
    handle: &str,
    bypass_cooldown: bool,
) -> Result<SocialFetchOutcome> {
    let clean = handle.trim().trim_start_matches('@');
    let site_url = format!("https://x.com/{clean}");
    let mut errs: Vec<String> = Vec::new();
    let mut x_cookie_err: Option<String> = None;

    let x_official_connected = crate::x_sync_sources::is_official_x_api_connected(state);
    let prefer_official = crate::x_bookmarks::load_x_sync_settings(state).timeline_prefer_official_api;

    // Strategy 1 (default when authorized): Official X API v2
    if x_official_connected && prefer_official {
        match crate::x_sync_sources::fetch_x_user_via_official_api(state, feed_id, clean).await {
            Ok((name, avatar, arts)) if !arts.is_empty() => {
                return Ok(SocialFetchOutcome {
                    title: name,
                    avatar,
                    site_url: Some(site_url),
                    articles: arts,
                    fetch_mode: "x_official_api",
                    notice: None,
                });
            }
            Ok(_) => errs.push("官方 X API 未返回推文".to_string()),
            Err(e) => errs.push(e.to_string()),
        }
    }

    let x_cookie_configured = get_secret(state, KEY_X_COOKIE).is_some();

    // Strategy 2: Local X Account Cookie direct GraphQL (chronological latest + 4 safety guardrails)
    if x_cookie_configured {
        match crate::x_client::fetch_x_user_via_cookie(state, feed_id, clean, bypass_cooldown).await
        {
            Ok((name, avatar, arts)) if !arts.is_empty() => {
                return Ok(SocialFetchOutcome {
                    title: name,
                    avatar,
                    site_url: Some(site_url),
                    articles: arts,
                    fetch_mode: "x_cookie",
                    notice: None,
                });
            }
            Ok(_) => {
                let msg = "未返回推文".to_string();
                errs.push(format!("X Cookie {msg}"));
                x_cookie_err = Some(msg);
            }
            Err(e) => {
                let msg = e.to_string();
                if msg.contains("账号本身不可用") {
                    return Err(anyhow::anyhow!(msg));
                }
                errs.push(format!("X Cookie {msg}"));
                x_cookie_err = Some(msg);
            }
        }
    }

    // Strategy 3: Official X API v2 fallback when user toggled cookie-first
    if x_official_connected && !prefer_official {
        match crate::x_sync_sources::fetch_x_user_via_official_api(state, feed_id, clean).await {
            Ok((name, avatar, arts)) if !arts.is_empty() => {
                return Ok(SocialFetchOutcome {
                    title: name,
                    avatar,
                    site_url: Some(site_url),
                    articles: arts,
                    fetch_mode: "x_official_api",
                    notice: None,
                });
            }
            Ok(_) => errs.push("官方 X API 未返回推文".to_string()),
            Err(e) => errs.push(e.to_string()),
        }
    }

    // Strategy 4: TwitterAPI.io (legacy/compat BYOK; skip obviously corrupt path values)
    if let Some(api_key) = get_secret(state, KEY_TWITTERAPI_KEY).filter(|k| {
        let t = k.trim();
        !t.starts_with('/') && !t.starts_with('~') && !t.chars().any(char::is_whitespace)
    }) {
        let url = format!(
            "https://api.twitterapi.io/twitter/user/last_tweets?userName={}",
            urlencoding::encode(clean)
        );
        match state
            .http()
            .get(&url)
            .header("X-API-Key", api_key)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(v) = resp.json::<Value>().await {
                    let (name, avatar, mut arts) =
                        parse_twitterapi_tweets(state, feed_id, clean, &v);
                    arts.sort_by(|a, b| b.published_ts.cmp(&a.published_ts));
                    if !arts.is_empty() {
                        return Ok(SocialFetchOutcome {
                            title: name,
                            avatar,
                            site_url: Some(site_url),
                            articles: arts,
                            fetch_mode: "twitterapi",
                            notice: None,
                        });
                    }
                }
            }
            Ok(resp) => errs.push(format!("TwitterAPI.io HTTP {}", resp.status().as_u16())),
            Err(e) => errs.push(format!("TwitterAPI.io {e}")),
        }
    }

    // Strategy 4b: EveryInfra fallback (twitter/user_posts) before historical syndication snapshot
    if crate::everyinfra::is_configured(state) {
        match crate::everyinfra::fetch_x_user_posts(state, feed_id, clean).await {
            Ok((name, avatar, site, arts)) if !arts.is_empty() => {
                return Ok(SocialFetchOutcome {
                    title: name,
                    avatar,
                    site_url: site.or(Some(site_url)),
                    articles: arts,
                    fetch_mode: "everyinfra",
                    notice: None,
                });
            }
            Ok(_) => errs.push("EveryInfra 未返回推文".to_string()),
            Err(e) => errs.push(e.to_string()),
        }
    }

    // Strategy 3: X Public Syndication (__NEXT_DATA__ timeline embed — no login, popular historical snapshot sorted newest-first)
    let syn_url = format!(
        "https://syndication.twitter.com/srv/timeline-profile/screen-name/{}",
        urlencoding::encode(clean)
    );
    if let Ok(resp) = state
        .http()
        .get(&syn_url)
        .header("Accept", "text/html,application/xhtml+xml")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(html) = resp.text().await {
                if let Some((name, avatar, arts)) =
                    parse_x_syndication_html(state, feed_id, clean, &html)
                {
                    if !arts.is_empty() {
                        let notice = match x_cookie_err {
                            Some(ref reason) => format!(
                                "X 小号暂不可用（{reason}），已临时切换为免登录热门快照。"
                            ),
                            None => "当前为免登录热门快照（不含最近新推文）。登录 X 小号或配置 TwitterAPI.io Key 即可看实时最新内容。".to_string(),
                        };
                        return Ok(SocialFetchOutcome {
                            title: name,
                            avatar,
                            site_url: Some(site_url),
                            articles: arts,
                            fetch_mode: "syndication_popular",
                            notice: Some(notice),
                        });
                    }
                }
            }
        }
    }

    let detail = if errs.is_empty() {
        "公开接口受限".to_string()
    } else {
        errs.join("；")
    };
    let explicit_session_expired = x_cookie_err.as_deref().is_some_and(|e| {
        e.contains("登录态失效") || e.contains("重新登录") || e.contains("过期") || e.contains("401")
    });
    if x_cookie_configured && !explicit_session_expired {
        Err(anyhow!(
            "暂未能拉取 @{clean} 的 X 动态（{detail}）。该账号可能已改名、设为私密、暂无公开推文，或接口临时受限。"
        ))
    } else {
        Err(anyhow!(
            "暂未能拉取 @{clean} 的 X 动态（{detail}）。请在「设置 → 社交平台 → X」登录 X 账号、授权官方 X API 或配置 TwitterAPI.io Key。"
        ))
    }
}

fn parse_x_syndication_html(
    state: &SipState,
    feed_id: &str,
    handle: &str,
    html: &str,
) -> Option<(String, Option<String>, Vec<RssArticle>)> {
    static NEXT_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?is)<script[^>]*id=["']__NEXT_DATA__["'][^>]*>(.*?)</script>"#).unwrap()
    });
    let json_str = NEXT_RE.captures(html)?.get(1)?.as_str();
    let v: Value = serde_json::from_str(json_str).ok()?;
    let entries = v.pointer("/props/pageProps/timeline/entries")?.as_array()?;
    let mut display_name = format!("@{handle}");
    let mut avatar: Option<String> = None;
    let mut out = Vec::new();

    for entry in entries.iter().take(25) {
        let Some(tw) = entry.pointer("/content/tweet") else {
            continue;
        };
        let tid = tw
            .get("id_str")
            .and_then(Value::as_str)
            .unwrap_or("");
        if tid.is_empty() {
            continue;
        }
        let user = tw.get("user").unwrap_or(&Value::Null);
        if crate::social_filter::is_x_tweet_sensitive(tw, tw)
            || crate::social_filter::is_x_user_sensitive(user)
        {
            continue;
        }
        let name = user
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(handle)
            .to_string();
        let uname = user
            .get("screen_name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(handle)
            .to_string();
        if display_name.starts_with('@') {
            display_name = name.clone();
        }
        if avatar.is_none() {
            avatar = user
                .get("profile_image_url_https")
                .and_then(Value::as_str)
                .map(|u| proxy_if_needed(state, &u.replace("_normal", "_400x400")));
        }
        let raw_text = tw
            .get("full_text")
            .or_else(|| tw.get("text"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let created = tw.get("created_at").and_then(Value::as_str).unwrap_or("");
        let ts = parse_weibo_time_ms(created);
        let link = format!("https://x.com/{uname}/status/{tid}");
        let (images, video, _) = crate::x_client::extract_x_media(tw, &normalize_social_media_url);
        let (expanded_syn, links) = crate::x_client::expand_x_urls_and_cards(tw, &raw_text, None);
        let clean_syn = clean_social_text(&expanded_syn, !images.is_empty() || video.is_some());
        let link_urls: Vec<String> = links.iter().map(|l| l.url.clone()).collect();
        if crate::social_filter::is_nsfw_post_text(&clean_syn, &link_urls) {
            continue;
        }
        let meta = SocialPostMeta {
            platform: "x".to_string(),
            author: name.clone(),
            handle: format!("@{uname}"),
            avatar: avatar.clone(),
            images: images.clone(),
            video: video.clone(),
            quoted: None,
            link_card: links.first().cloned(),
            links: links.clone(),
            repost_by: None,
            likes: tw.get("favorite_count").and_then(Value::as_i64).unwrap_or(0),
            reposts: tw.get("retweet_count").and_then(Value::as_i64).unwrap_or(0),
            replies: tw.get("reply_count").and_then(Value::as_i64).unwrap_or(0),
            is_repost: false,
            ..Default::default()
        };
        let cover_img = images
            .first()
            .cloned()
            .or_else(|| video.as_ref().and_then(|v| v.poster.clone()))
            .or_else(|| links.first().and_then(|c| c.thumb.clone()));
        out.push(RssArticle {
            id: format!("social:x:{tid}"),
            source_id: feed_id.to_string(),
            source_name: name.clone(),
            origin: "social".to_string(),
            title: make_post_title(&clean_syn, &name),
            title_zh: None,
            summary: clean_syn.chars().take(280).collect(),
            link,
            image: cover_img,
            audio_url: None,
            video_url: video.as_ref().map(|v| v.url.clone()),
            published: Some(created.to_string()),
            published_ts: ts,
            content_html: Some(plain_social_text_to_html(&clean_syn)),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec!["X".to_string()],
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        });
    }
    out.sort_by(|a, b| b.published_ts.cmp(&a.published_ts));
    Some((display_name, avatar, out))
}

/// Appends `@jpeg` on cdn.bsky.app image URLs that omit an explicit encoding suffix so WKWebView always renders them reliably.
pub fn normalize_bsky_img(url: &str) -> String {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains("cdn.bsky.app/img/") {
        let last_seg = trimmed.rsplit('/').next().unwrap_or("");
        if !last_seg.is_empty() && !last_seg.contains('@') && !last_seg.contains('.') {
            return format!("{trimmed}@jpeg");
        }
    }
    trimmed.to_string()
}

fn at_uri_to_bsky_url(uri: &str, handle: &str) -> Option<String> {
    let rkey = uri.rsplit('/').next().filter(|s| !s.is_empty())?;
    if handle.is_empty() {
        return None;
    }
    Some(format!("https://bsky.app/profile/{handle}/post/{rkey}"))
}

pub fn extract_bsky_embed(
    embed: &Value,
    depth: usize,
) -> (Vec<String>, Option<SocialVideoMeta>, Option<SocialLinkCard>, Option<SocialQuotedPost>) {
    if embed.is_null() {
        return (Vec::new(), None, None, None);
    }
    let mut images = Vec::new();
    for arr_ptr in ["/images", "/media/images"] {
        if let Some(imgs) = embed.pointer(arr_ptr).and_then(Value::as_array) {
            for im in imgs.iter().take(4) {
                if let Some(u) = im
                    .get("fullsize")
                    .or_else(|| im.get("thumb"))
                    .and_then(Value::as_str)
                {
                    let norm = normalize_bsky_img(u);
                    if !norm.is_empty() {
                        images.push(norm);
                    }
                }
            }
        }
    }

    let mut link_card: Option<SocialLinkCard> = None;
    for ext_ptr in ["/external", "/media/external"] {
        if let Some(ext) = embed.pointer(ext_ptr) {
            if let Some(uri) = ext.get("uri").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                let thumb = ext
                    .get("thumb")
                    .and_then(Value::as_str)
                    .map(normalize_bsky_img)
                    .filter(|s| !s.is_empty());
                let domain = domain_from_url(uri);
                link_card = Some(SocialLinkCard {
                    url: uri.to_string(),
                    title: ext
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or(uri)
                        .trim()
                        .to_string(),
                    description: ext
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string(),
                    thumb,
                    domain,
                });
                break;
            }
        }
    }

    let mut video: Option<SocialVideoMeta> = None;
    for vid_node in [Some(embed), embed.pointer("/media")] {
        let Some(vn) = vid_node else { continue };
        let playlist = vn
            .get("playlist")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| s.starts_with("http"))
            .map(String::from);
        let poster = vn
            .get("thumbnail")
            .and_then(Value::as_str)
            .map(normalize_bsky_img)
            .filter(|s| !s.is_empty());
        if let Some(pl) = playlist {
            video = Some(SocialVideoMeta {
                url: pl,
                poster,
                duration_ms: None,
                is_gif: false,
            });
            break;
        } else if images.is_empty() {
            if let Some(p) = poster {
                images.push(p);
                break;
            }
        }
    }

    let quoted = if depth == 0 {
        let rec_node = embed
            .pointer("/record/record")
            .or_else(|| embed.pointer("/record"))
            .unwrap_or(&Value::Null);
        let rec_type = rec_node.get("$type").and_then(Value::as_str).unwrap_or("");
        if rec_type.starts_with("app.bsky.embed.record#viewRecord") {
            let q_author_obj = rec_node.get("author").unwrap_or(&Value::Null);
            let q_handle = q_author_obj
                .get("handle")
                .and_then(Value::as_str)
                .unwrap_or("");
            let q_author = q_author_obj
                .get("displayName")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(q_handle)
                .to_string();
            let q_text = rec_node
                .pointer("/value/text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let q_uri = rec_node.get("uri").and_then(Value::as_str).unwrap_or("");
            let (q_imgs, q_vid, _, _) = rec_node
                .pointer("/embeds/0")
                .map(|em| extract_bsky_embed(em, 1))
                .unwrap_or_default();
            if q_text.is_empty() && q_imgs.is_empty() && q_vid.is_none() {
                None
            } else {
                Some(SocialQuotedPost {
                    author: q_author,
                    handle: if q_handle.is_empty() {
                        String::new()
                    } else {
                        format!("@{q_handle}")
                    },
                    text: q_text,
                    url: at_uri_to_bsky_url(q_uri, q_handle),
                    images: q_imgs,
                    video: q_vid,
                    ..Default::default()
                })
            }
        } else {
            None
        }
    } else {
        None
    };

    (images, video, link_card, quoted)
}

async fn fetch_bluesky_user(
    state: &SipState,
    feed_id: &str,
    handle: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>)> {
    let clean = handle.trim().trim_start_matches('@');
    let site_url = format!("https://bsky.app/profile/{clean}");
    let url = format!(
        "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor={}&limit=25",
        urlencoding::encode(clean)
    );
    let resp = state.http().get(&url).send().await?.error_for_status()?;
    let v: Value = resp.json().await?;
    let feed = v
        .get("feed")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut display_name = format!("@{clean}");
    let mut avatar: Option<String> = None;
    let mut out = Vec::new();
    let bypass_filter = bluesky_filter_bypassed(state);

    for item in &feed {
        let Some(post) = item.get("post") else {
            continue;
        };
        let uri = post.get("uri").and_then(Value::as_str).unwrap_or("");
        let rkey = uri.rsplit('/').next().unwrap_or("");
        if rkey.is_empty() {
            continue;
        }
        let author = post.get("author").unwrap_or(&Value::Null);
        if !bypass_filter
            && (crate::social_filter::has_bluesky_nsfw_label(post.get("labels"))
                || crate::social_filter::has_bluesky_nsfw_label(author.get("labels"))
                || crate::social_filter::has_bluesky_nsfw_label(post.pointer("/record/labels/values"))
                || crate::social_filter::has_bluesky_nsfw_label(post.pointer("/embed/record/labels"))
                || crate::social_filter::has_bluesky_nsfw_label(post.pointer("/embed/record/record/labels")))
        {
            continue;
        }
        let a_handle = author.get("handle").and_then(Value::as_str).unwrap_or(clean);
        let a_name = author
            .get("displayName")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(a_handle)
            .to_string();
        if display_name.starts_with('@') && a_handle.eq_ignore_ascii_case(clean) {
            display_name = a_name.clone();
        }
        let a_avatar = author
            .get("avatar")
            .and_then(Value::as_str)
            .map(normalize_bsky_img)
            .filter(|s| !s.is_empty());
        if avatar.is_none() && a_handle.eq_ignore_ascii_case(clean) {
            avatar = a_avatar.clone();
        }
        let record = post.get("record").unwrap_or(&Value::Null);
        let mut text = record.get("text").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let created = record.get("createdAt").and_then(Value::as_str).unwrap_or("");
        let ts = chrono::DateTime::parse_from_rfc3339(created)
            .map(|d| d.timestamp_millis())
            .unwrap_or(0);
        let link = format!("https://bsky.app/profile/{a_handle}/post/{rkey}");

        let (images, video, link_card, quoted) = extract_bsky_embed(post.get("embed").unwrap_or(&Value::Null), 0);
        let mut links: Vec<SocialLinkCard> = link_card.iter().cloned().collect();
        if let Some(facets) = record.get("facets").and_then(Value::as_array) {
            for f in facets {
                if let Some(features) = f.get("features").and_then(Value::as_array) {
                    for feat in features {
                        if feat.get("$type").and_then(Value::as_str) == Some("app.bsky.richtext.facet#link") {
                            if let Some(f_uri) = feat.get("uri").and_then(Value::as_str).filter(|s| s.starts_with("http")) {
                                if !text.contains(f_uri) {
                                    text.push_str(&format!("\n{f_uri}"));
                                }
                                if !links.iter().any(|l| l.url.eq_ignore_ascii_case(f_uri)) {
                                    let dom = domain_from_url(f_uri);
                                    links.push(SocialLinkCard {
                                        url: f_uri.to_string(),
                                        title: if dom.is_empty() { f_uri.to_string() } else { dom.clone() },
                                        description: String::new(),
                                        thumb: None,
                                        domain: dom,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
        let link_urls: Vec<String> = links.iter().map(|l| l.url.clone()).collect();
        if !bypass_filter && crate::social_filter::is_nsfw_post_text(&text, &link_urls) {
            continue;
        }
        let cover_image = images
            .first()
            .cloned()
            .or_else(|| video.as_ref().and_then(|v| v.poster.clone()))
            .or_else(|| links.first().and_then(|c| c.thumb.clone()));

        let is_repost = item.get("reason").is_some_and(|r| !r.is_null());
        let repost_by = item
            .pointer("/reason/by/displayName")
            .or_else(|| item.pointer("/reason/by/handle"))
            .and_then(Value::as_str)
            .map(String::from);

        let meta = SocialPostMeta {
            platform: "bluesky".to_string(),
            author: a_name.clone(),
            handle: format!("@{a_handle}"),
            avatar: a_avatar,
            images,
            video: video.clone(),
            quoted,
            link_card: links.first().cloned(),
            links: links.clone(),
            repost_by,
            likes: post.get("likeCount").and_then(Value::as_i64).unwrap_or(0),
            reposts: post.get("repostCount").and_then(Value::as_i64).unwrap_or(0),
            replies: post.get("replyCount").and_then(Value::as_i64).unwrap_or(0),
            is_repost,
            hn: None,
            ..Default::default()
        };

        let summary_text = if !text.is_empty() {
            text.chars().take(280).collect()
        } else if let Some(c) = links.first() {
            c.title.clone()
        } else {
            String::new()
        };

        out.push(RssArticle {
            id: format!("social:bsky:{}", sha256_short(uri)),
            source_id: feed_id.to_string(),
            source_name: a_name.clone(),
            origin: "social".to_string(),
            title: make_post_title(if text.is_empty() { &summary_text } else { &text }, &a_name),
            title_zh: None,
            summary: summary_text,
            link,
            image: cover_image,
            audio_url: None,
            video_url: video.as_ref().map(|v| v.url.clone()),
            published: Some(created.to_string()),
            published_ts: ts,
            content_html: Some(plain_social_text_to_html(&text)),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec!["Bluesky".to_string()],
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        });
    }
    Ok((display_name, avatar, site_url, out))
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct JikeAuth {
    access_token: Option<String>,
    refresh_token: Option<String>,
    device_id: Option<String>,
    raw_cookie: String,
}

fn parse_jike_auth(raw: &str) -> JikeAuth {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return JikeAuth::default();
    }
    let mut access_token: Option<String> = None;
    let mut refresh_token: Option<String> = None;
    let mut device_id: Option<String> = None;

    for part in trimmed.split(';') {
        if let Some((k, v)) = part.trim().split_once('=') {
            let key = k.trim();
            let val = v.trim();
            if val.is_empty() {
                continue;
            }
            if key.eq_ignore_ascii_case("x-jike-access-token") {
                access_token = Some(val.to_string());
            } else if key.eq_ignore_ascii_case("x-jike-refresh-token") {
                refresh_token = Some(val.to_string());
            } else if key.eq_ignore_ascii_case("x-jike-device-id") {
                device_id = Some(val.to_string());
            }
        }
    }

    if access_token.is_none() && !trimmed.contains('=') && trimmed.len() >= 12 {
        return JikeAuth {
            access_token: Some(trimmed.to_string()),
            refresh_token: None,
            device_id: None,
            raw_cookie: format!("x-jike-access-token={trimmed}"),
        };
    }

    JikeAuth {
        access_token,
        refresh_token,
        device_id,
        raw_cookie: trimmed.to_string(),
    }
}

fn format_jike_auth(access_token: &str, refresh_token: Option<&str>, device_id: Option<&str>) -> String {
    let mut parts = vec![format!("x-jike-access-token={}", access_token.trim())];
    if let Some(rt) = refresh_token.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("x-jike-refresh-token={rt}"));
    }
    if let Some(did) = device_id.map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(format!("x-jike-device-id={did}"));
    }
    parts.join("; ")
}

fn apply_jike_api_headers(
    req: reqwest::RequestBuilder,
    access_token: &str,
    device_id: Option<&str>,
) -> reqwest::RequestBuilder {
    let mut req = req
        .header("User-Agent", DESKTOP_UA)
        .header("x-jike-access-token", access_token)
        .header("platform", "web")
        .header("Origin", "https://web.okjike.com")
        .header("Referer", "https://web.okjike.com/");
    if let Some(did) = device_id.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.header("x-jike-device-id", did);
    }
    req
}

static JIKE_REFRESH_LOCK: Lazy<tokio::sync::Mutex<()>> =
    Lazy::new(|| tokio::sync::Mutex::new(()));

async fn refresh_jike_token(
    state: &SipState,
    refresh_token: &str,
    device_id: Option<&str>,
) -> Option<(String, Option<String>)> {
    let _guard = JIKE_REFRESH_LOCK.lock().await;
    // Re-read latest persisted Jike auth after locking: if another task/process already
    // rotated the refresh token, reuse its fresh access token directly.
    if let Some(raw_disk) = state.reload_local_api_key(KEY_JIKE_COOKIE) {
        let latest = parse_jike_auth(&raw_disk);
        if let (Some(fresh_access), Some(latest_rt)) =
            (latest.access_token.as_deref(), latest.refresh_token.as_deref())
        {
            if fresh_access.len() >= 12 && latest_rt != refresh_token {
                return Some((fresh_access.to_string(), Some(latest_rt.to_string())));
            }
        }
    }

    let mut resp = None;
    for attempt in 0..2u8 {
        if attempt > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        }
        let mut req = state
            .http()
            .post("https://api.ruguoapp.com/app_auth_tokens.refresh")
            .timeout(std::time::Duration::from_secs(20))
            .header("User-Agent", DESKTOP_UA)
            .header("x-jike-refresh-token", refresh_token)
            .header("platform", "web")
            .header("Origin", "https://web.okjike.com")
            .header("Referer", "https://web.okjike.com/")
            .json(&json!({}));
        if let Some(did) = device_id.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.header("x-jike-device-id", did);
        }
        match req.send().await {
            Ok(r) => {
                let st = r.status();
                if attempt == 0 && (st.as_u16() == 429 || st.is_server_error()) {
                    continue;
                }
                resp = Some(r);
                break;
            }
            Err(e) => {
                if attempt == 0 && (e.is_connect() || e.is_timeout()) {
                    continue;
                }
                return None;
            }
        }
    }
    let resp = resp?;
    if !resp.status().is_success() {
        return None;
    }
    let v: Value = resp.json().await.ok()?;
    let new_access = v
        .get("x-jike-access-token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.len() >= 12)?
        .to_string();
    let new_refresh = v
        .get("x-jike-refresh-token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| Some(refresh_token.to_string()));
    let formatted = format_jike_auth(&new_access, new_refresh.as_deref(), device_id);
    if let Err(err) = state.set_local_api_key(KEY_JIKE_COOKIE, &formatted) {
        eprintln!("jike: failed to persist rotated auth token: {err}");
    }
    Some((new_access, new_refresh))
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum JikeApiError {
    MissingAuth,
    Unauthorized,
    RateLimited,
    Other(String),
}

impl JikeApiError {
    fn is_unauthorized(&self) -> bool {
        matches!(self, JikeApiError::Unauthorized)
    }

    fn message(&self) -> String {
        match self {
            JikeApiError::MissingAuth => "缺少即刻访问令牌".to_string(),
            JikeApiError::Unauthorized => "即刻登录态已失效（HTTP 401）".to_string(),
            JikeApiError::RateLimited => "即刻请求过于频繁（HTTP 429）".to_string(),
            JikeApiError::Other(msg) => msg.clone(),
        }
    }
}

async fn jike_api_send_json(
    state: &SipState,
    method: reqwest::Method,
    url: &str,
    query_pairs: Option<&[(&str, &str)]>,
    json_body: Option<&Value>,
) -> std::result::Result<Value, JikeApiError> {
    let mut auth = get_secret(state, KEY_JIKE_COOKIE)
        .map(|c| parse_jike_auth(&c))
        .unwrap_or_default();
    let Some(mut access_token) = auth.access_token.clone().filter(|s| !s.is_empty()) else {
        return Err(JikeApiError::MissingAuth);
    };

    for attempt in 0..2 {
        let mut req = apply_jike_api_headers(
            state.http().request(method.clone(), url),
            &access_token,
            auth.device_id.as_deref(),
        );
        if let Some(qp) = query_pairs {
            req = req.query(qp);
        }
        if let Some(body) = json_body {
            req = req.json(body);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| JikeApiError::Other(format!("api.ruguoapp.com 请求失败：{e}")))?;
        let status = resp.status();
        let status_code = status.as_u16();
        let text = resp.text().await.unwrap_or_default();
        let parsed: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
        let e101 = parsed.get("code").and_then(Value::as_str) == Some("E101");

        if status_code == 401 || e101 {
            if attempt == 0 {
                if let Some(rt) = auth.refresh_token.as_deref() {
                    if let Some((new_tok, new_rt)) =
                        refresh_jike_token(state, rt, auth.device_id.as_deref()).await
                    {
                        access_token = new_tok.clone();
                        auth.access_token = Some(new_tok);
                        auth.refresh_token = new_rt;
                        continue;
                    }
                }
            }
            return Err(JikeApiError::Unauthorized);
        }
        if status_code == 429 {
            return Err(JikeApiError::RateLimited);
        }
        if !status.is_success() {
            return Err(JikeApiError::Other(format!(
                "api.ruguoapp.com 返回 HTTP {status_code}"
            )));
        }
        if parsed.is_null() {
            return Err(JikeApiError::Other(
                "api.ruguoapp.com 返回格式异常".to_string(),
            ));
        }
        return Ok(parsed);
    }

    Err(JikeApiError::Unauthorized)
}

async fn fetch_jike_api_profile(
    state: &SipState,
    auth: &JikeAuth,
    username: Option<&str>,
) -> std::result::Result<Value, u16> {
    let Some(tok) = auth.access_token.as_deref().filter(|s| !s.is_empty()) else {
        return Err(401);
    };
    let mut req = apply_jike_api_headers(
        state.http().get("https://api.ruguoapp.com/1.0/users/profile"),
        tok,
        auth.device_id.as_deref(),
    );
    if let Some(u) = username.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.query(&[("username", u)]);
    }
    let resp = req.send().await.map_err(|_| 0u16)?;
    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        return Err(status);
    }
    let v: Value = resp.json().await.map_err(|_| 500u16)?;
    if v.get("code").and_then(Value::as_str) == Some("E101") {
        return Err(401);
    }
    v.get("user").cloned().ok_or(500u16)
}

async fn resolve_jike_video_url(
    state: &SipState,
    post_id: &str,
    post_type: &str,
) -> Option<String> {
    let pid = post_id.trim();
    if pid.is_empty() {
        return None;
    }
    let ptype = if post_type.trim().is_empty() {
        "ORIGINAL_POST"
    } else {
        post_type.trim()
    };
    let v = jike_api_send_json(
        state,
        reqwest::Method::POST,
        "https://api.ruguoapp.com/1.0/mediaMeta/interactive",
        Some(&[("id", pid), ("type", ptype)]),
        Some(&json!({})),
    )
    .await
    .ok()?;
    v.get("url")
        .or_else(|| v.pointer("/data/url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with("http"))
        .map(str::to_string)
}

fn jike_video_needs_resolve(v: &Value) -> bool {
    if !v.is_object() {
        return false;
    }
    let has_direct = v
        .get("url")
        .or_else(|| v.get("hlsUrl"))
        .or_else(|| v.get("playUrl"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with("http"))
        .is_some();
    !has_direct
}

async fn hydrate_jike_posts_videos(state: &SipState, posts: &mut [Value]) {
    let mut resolved_count = 0usize;
    for p in posts.iter_mut() {
        if resolved_count >= 8 {
            break;
        }
        let pid = p.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let ptype = p
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("ORIGINAL_POST")
            .to_string();
        if !pid.is_empty() && p.get("video").is_some_and(jike_video_needs_resolve) {
            if let Some(url) = resolve_jike_video_url(state, &pid, &ptype).await {
                if let Some(obj) = p.get_mut("video").and_then(Value::as_object_mut) {
                    obj.insert("url".to_string(), Value::String(url));
                }
            }
            resolved_count += 1;
        }
        if resolved_count >= 8 {
            break;
        }
        let tid = p.pointer("/target/id").and_then(Value::as_str).unwrap_or("").to_string();
        let ttype = p
            .pointer("/target/type")
            .and_then(Value::as_str)
            .unwrap_or("ORIGINAL_POST")
            .to_string();
        if !tid.is_empty() && p.pointer("/target/video").is_some_and(jike_video_needs_resolve) {
            if let Some(url) = resolve_jike_video_url(state, &tid, &ttype).await {
                if let Some(obj) = p.pointer_mut("/target/video").and_then(Value::as_object_mut) {
                    obj.insert("url".to_string(), Value::String(url));
                }
            }
            resolved_count += 1;
        }
    }
}

pub async fn resolve_jike_video_for_post(
    state: &SipState,
    input: &str,
    post_type: Option<&str>,
) -> Result<Value> {
    let trimmed = input.trim();
    let (pid, ptype) = if let Some(rest) = trimmed.strip_prefix("jike-video://") {
        let mut parts = rest.splitn(2, '/');
        let a = parts.next().unwrap_or("").trim();
        let b = parts.next().unwrap_or("").trim();
        if !a.is_empty() && !b.is_empty() {
            (b.to_string(), a.to_string())
        } else {
            (a.to_string(), post_type.unwrap_or("ORIGINAL_POST").to_string())
        }
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        let parsed = reqwest::Url::parse(trimmed).map_err(|_| anyhow!("无效的即刻动态链接"))?;
        let mut id_found = String::new();
        let segs: Vec<&str> = parsed
            .path_segments()
            .map(|s| s.filter(|p| !p.is_empty()).collect())
            .unwrap_or_default();
        if let Some(pos) = segs
            .iter()
            .position(|s| s.eq_ignore_ascii_case("originalPosts") || s.eq_ignore_ascii_case("originalPost") || s.eq_ignore_ascii_case("repost") || s.eq_ignore_ascii_case("reposts"))
        {
            if let Some(id_seg) = segs.get(pos + 1) {
                id_found = (*id_seg).to_string();
            }
        }
        if id_found.is_empty() {
            id_found = segs.last().copied().unwrap_or("").to_string();
        }
        let default_type = if trimmed.to_ascii_lowercase().contains("/repost") {
            "REPOST"
        } else {
            "ORIGINAL_POST"
        };
        (id_found, post_type.unwrap_or(default_type).to_string())
    } else {
        (trimmed.to_string(), post_type.unwrap_or("ORIGINAL_POST").to_string())
    };

    if pid.is_empty() {
        return Err(anyhow!("缺少即刻动态 ID"));
    }
    let raw_url = resolve_jike_video_url(state, &pid, &ptype)
        .await
        .ok_or_else(|| anyhow!("未能解析该即刻视频地址，请确认已登录即刻且动态未删除"))?;
    Ok(json!({
        "url": proxy_if_needed(state, &raw_url),
        "rawUrl": raw_url,
    }))
}

fn extract_jike_video(
    proxy_fn: &impl Fn(&str) -> String,
    video_val: Option<&Value>,
    extra_direct_url: Option<&str>,
    fallback_post_id: &str,
    fallback_post_type: &str,
) -> (Option<SocialVideoMeta>, Option<String>) {
    let Some(v) = video_val.filter(|x| !x.is_null()) else {
        if let Some(u) = extra_direct_url.map(str::trim).filter(|s| s.starts_with("http")) {
            let proxied = proxy_fn(u);
            return (
                Some(SocialVideoMeta {
                    url: proxied,
                    poster: None,
                    duration_ms: None,
                    is_gif: false,
                }),
                None,
            );
        }
        return (None, None);
    };

    let poster = v
        .get("thumbnailUrl")
        .or_else(|| v.get("picUrl"))
        .or_else(|| v.pointer("/image/picUrl"))
        .or_else(|| v.pointer("/image/thumbnailUrl"))
        .or_else(|| v.pointer("/image/middlePicUrl"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(proxy_fn);

    let direct_url = v
        .get("url")
        .or_else(|| v.get("hlsUrl"))
        .or_else(|| v.get("playUrl"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with("http"))
        .or_else(|| extra_direct_url.map(str::trim).filter(|s| s.starts_with("http")));

    let url = if let Some(u) = direct_url {
        proxy_fn(u)
    } else if !fallback_post_id.is_empty() && v.is_object() {
        let pt = if fallback_post_type.trim().is_empty() {
            "ORIGINAL_POST"
        } else {
            fallback_post_type.trim()
        };
        format!("jike-video://{pt}/{fallback_post_id}")
    } else {
        return (None, poster);
    };

    let duration_ms = v.get("duration").and_then(Value::as_i64).map(|d| {
        if d > 10_000 {
            d
        } else {
            d * 1000
        }
    });

    (
        Some(SocialVideoMeta {
            url,
            poster: poster.clone(),
            duration_ms,
            is_gif: false,
        }),
        poster,
    )
}

fn parse_jike_post_item(
    proxy_fn: &impl Fn(&str) -> String,
    feed_id: &str,
    source_name: &str,
    default_author: &str,
    default_handle: &str,
    default_avatar: Option<&String>,
    labels: &[String],
    p: &Value,
    use_post_user: bool,
) -> Option<RssArticle> {
    let pid = p.get("id").and_then(Value::as_str).unwrap_or("");
    if pid.is_empty() {
        return None;
    }
    let text = p.get("content").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let created = p.get("createdAt").and_then(Value::as_str).unwrap_or("");
    let ts = chrono::DateTime::parse_from_rfc3339(created)
        .map(|d| d.timestamp_millis())
        .unwrap_or(0);
    let p_type = p.get("type").and_then(Value::as_str).unwrap_or("ORIGINAL_POST");
    let link = format!("https://m.okjike.com/originalPosts/{pid}");

    let post_user = if use_post_user { p.get("user") } else { None };
    let author = post_user
        .and_then(|u| u.get("screenName").or_else(|| u.get("nickname")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_author)
        .to_string();
    let handle = post_user
        .and_then(|u| u.get("username"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|u| format!("jike:{}", u.chars().take(12).collect::<String>()))
        .unwrap_or_else(|| default_handle.to_string());
    let avatar = post_user
        .and_then(|u| {
            u.pointer("/avatarImage/picUrl")
                .or_else(|| u.pointer("/avatarImage/thumbnailUrl"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(proxy_fn)
        .or_else(|| default_avatar.cloned());

    let mut images = Vec::new();
    if let Some(pics) = p.get("pictures").and_then(Value::as_array) {
        for pic in pics.iter().take(9) {
            if let Some(u) = pic
                .get("picUrl")
                .or_else(|| pic.get("middlePicUrl"))
                .or_else(|| pic.get("thumbnailUrl"))
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                images.push(proxy_fn(u));
            }
        }
    }
    let extra_vid_url = p
        .pointer("/originalVideo/url")
        .and_then(Value::as_str);
    let (jike_video, jike_vid_poster) =
        extract_jike_video(proxy_fn, p.get("video"), extra_vid_url, pid, p_type);
    if images.is_empty() && jike_video.is_none() {
        if let Some(u) = jike_vid_poster {
            images.push(u);
        }
    }

    let link_card = p.get("linkInfo").and_then(|li| {
        let url = li.get("linkUrl").and_then(Value::as_str)?.trim().to_string();
        if url.is_empty() {
            return None;
        }
        let thumb = li
            .get("pictureUrl")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(proxy_fn);
        let domain = reqwest::Url::parse(&url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_string()))
            .unwrap_or_default();
        Some(SocialLinkCard {
            title: li.get("title").and_then(Value::as_str).unwrap_or(&url).trim().to_string(),
            description: li.get("abstract").and_then(Value::as_str).unwrap_or("").trim().to_string(),
            thumb,
            domain,
            url,
        })
    });

    let quoted = p.get("target").and_then(|t| {
        let qt = t.get("content").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let q_id = t.get("id").and_then(Value::as_str).unwrap_or("");
        let q_type = t.get("type").and_then(Value::as_str).unwrap_or("ORIGINAL_POST");
        let mut q_images = Vec::new();
        if let Some(pics) = t.get("pictures").and_then(Value::as_array) {
            for pic in pics.iter().take(9) {
                if let Some(u) = pic
                    .get("picUrl")
                    .or_else(|| pic.get("middlePicUrl"))
                    .or_else(|| pic.get("thumbnailUrl"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    q_images.push(proxy_fn(u));
                }
            }
        }
        let (q_video, q_vid_poster) = extract_jike_video(
            proxy_fn,
            t.get("video"),
            t.pointer("/originalVideo/url").and_then(Value::as_str),
            q_id,
            q_type,
        );
        if q_images.is_empty() && q_video.is_none() {
            if let Some(u) = q_vid_poster {
                q_images.push(u);
            }
        }
        if qt.is_empty() && q_images.is_empty() && q_video.is_none() {
            return None;
        }
        let q_user = t
            .pointer("/user/screenName")
            .and_then(Value::as_str)
            .unwrap_or("即友")
            .to_string();
        let q_uid = t.pointer("/user/username").and_then(Value::as_str).unwrap_or("");
        Some(SocialQuotedPost {
            author: q_user.clone(),
            handle: if q_uid.is_empty() { String::new() } else { format!("@{q_user}") },
            text: qt,
            url: if q_id.is_empty() {
                None
            } else {
                Some(format!("https://m.okjike.com/originalPosts/{q_id}"))
            },
            images: q_images,
            video: q_video,
            ..Default::default()
        })
    });

    let cover_image = images
        .first()
        .cloned()
        .or_else(|| jike_video.as_ref().and_then(|v| v.poster.clone()))
        .or_else(|| link_card.as_ref().and_then(|c| c.thumb.clone()))
        .or_else(|| quoted.as_ref().and_then(|q| q.images.first().cloned()))
        .or_else(|| quoted.as_ref().and_then(|q| q.video.as_ref().and_then(|v| v.poster.clone())));
    let links: Vec<SocialLinkCard> = link_card.iter().cloned().collect();

    let meta = SocialPostMeta {
        platform: "jike".to_string(),
        author: author.clone(),
        handle,
        avatar,
        images,
        video: jike_video.clone(),
        quoted,
        link_card: link_card.clone(),
        links,
        repost_by: None,
        likes: p.get("likeCount").and_then(Value::as_i64).unwrap_or(0),
        reposts: p.get("repostCount").and_then(Value::as_i64).unwrap_or(0),
        replies: p.get("commentCount").and_then(Value::as_i64).unwrap_or(0),
        is_repost: p_type.eq_ignore_ascii_case("REPOST"),
        ..Default::default()
    };

    let clean_text = if text.is_empty() {
        link_card.as_ref().map(|c| c.title.clone()).unwrap_or_default()
    } else {
        text.clone()
    };

    Some(RssArticle {
        id: format!("social:jike:{pid}"),
        source_id: feed_id.to_string(),
        source_name: source_name.to_string(),
        origin: "social".to_string(),
        title: make_post_title(&clean_text, &author),
        title_zh: None,
        summary: clean_text.chars().take(280).collect(),
        link,
        image: cover_image,
        audio_url: None,
        video_url: jike_video.as_ref().map(|v| v.url.clone()),
        published: Some(created.to_string()),
        published_ts: ts,
        content_html: Some(plain_social_text_to_html(&clean_text)),
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: labels.to_vec(),
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: 1,
        highlight_count: 0,
        social_meta_json: serde_json::to_string(&meta).ok(),
    })
}

fn parse_jike_posts(
    proxy_fn: impl Fn(&str) -> String,
    feed_id: &str,
    user_id: &str,
    user: &Value,
    posts: &[Value],
) -> (String, Option<String>, Vec<RssArticle>) {
    let display_name = user
        .get("screenName")
        .or_else(|| user.get("nickname"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(user_id)
        .to_string();
    let avatar = user
        .pointer("/avatarImage/picUrl")
        .or_else(|| user.pointer("/avatarImage/thumbnailUrl"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(&proxy_fn);
    let default_handle = format!("jike:{}", user_id.chars().take(12).collect::<String>());
    let labels = vec!["即刻".to_string()];

    let mut out = Vec::new();
    for p in posts.iter().take(25) {
        if let Some(art) = parse_jike_post_item(
            &proxy_fn,
            feed_id,
            &display_name,
            &display_name,
            &default_handle,
            avatar.as_ref(),
            &labels,
            p,
            false,
        ) {
            out.push(art);
        }
    }
    (display_name, avatar, out)
}

pub(crate) fn parse_jike_topic_posts(
    proxy_fn: impl Fn(&str) -> String,
    feed_id: &str,
    topic_id: &str,
    topic: &Value,
    posts: &[Value],
) -> (String, Option<String>, Vec<RssArticle>) {
    let topic_title = topic
        .get("content")
        .or_else(|| topic.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("即刻圈子 {topic_id}"));
    let topic_avatar = topic
        .pointer("/squarePicture/picUrl")
        .or_else(|| topic.pointer("/squarePicture/smallPicUrl"))
        .or_else(|| topic.pointer("/squarePicture/thumbnailUrl"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(&proxy_fn);
    let default_handle = format!("圈子:{}", topic_id.chars().take(10).collect::<String>());
    let labels = vec!["即刻".to_string(), "即刻圈子".to_string()];

    let mut out = Vec::new();
    for p in posts.iter().take(25) {
        if let Some(art) = parse_jike_post_item(
            &proxy_fn,
            feed_id,
            &topic_title,
            &topic_title,
            &default_handle,
            topic_avatar.as_ref(),
            &labels,
            p,
            true,
        ) {
            out.push(art);
        }
    }
    (topic_title, topic_avatar, out)
}

fn parse_jike_next_data(
    proxy_fn: impl Fn(&str) -> String,
    feed_id: &str,
    user_id: &str,
    html: &str,
) -> Option<(String, Option<String>, Vec<RssArticle>)> {
    static NEXT_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?is)<script[^>]*id=["']__NEXT_DATA__["'][^>]*>(.*?)</script>"#).unwrap()
    });
    let json_str = NEXT_RE.captures(html)?.get(1)?.as_str();
    let v: Value = serde_json::from_str(json_str).ok()?;
    let page_props = v.pointer("/props/pageProps")?;
    let posts = page_props.get("posts").and_then(Value::as_array)?;
    let user = page_props.get("user").unwrap_or(&Value::Null);
    Some(parse_jike_posts(proxy_fn, feed_id, user_id, user, posts))
}

async fn fetch_jike_user_via_api(
    state: &SipState,
    feed_id: &str,
    clean: &str,
    initial_auth: &JikeAuth,
) -> std::result::Result<(String, Option<String>, Vec<RssArticle>), String> {
    let Some(mut access_token) = initial_auth.access_token.clone() else {
        return Err("缺少即刻访问令牌".to_string());
    };
    let mut active_auth = initial_auth.clone();
    let body = json!({ "username": clean, "limit": 20 });

    let mut resp = apply_jike_api_headers(
        state.http().post("https://api.ruguoapp.com/1.0/personalUpdate/single"),
        &access_token,
        active_auth.device_id.as_deref(),
    )
    .json(&body)
    .send()
    .await
    .map_err(|e| format!("api.ruguoapp.com 请求失败：{e}"))?;

    let mut status = resp.status();
    let mut v: Value = resp
        .json()
        .await
        .map_err(|_| format!("api.ruguoapp.com 返回 HTTP {}", status.as_u16()))?;

    let needs_refresh = status.as_u16() == 401 || v.get("code").and_then(Value::as_str) == Some("E101");
    if needs_refresh {
        if let Some(rt) = active_auth.refresh_token.as_deref() {
            if let Some((new_tok, new_rt)) =
                refresh_jike_token(state, rt, active_auth.device_id.as_deref()).await
            {
                access_token = new_tok.clone();
                active_auth.access_token = Some(new_tok);
                active_auth.refresh_token = new_rt;
                resp = apply_jike_api_headers(
                    state.http().post("https://api.ruguoapp.com/1.0/personalUpdate/single"),
                    &access_token,
                    active_auth.device_id.as_deref(),
                )
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("api.ruguoapp.com 重试失败：{e}"))?;
                status = resp.status();
                v = resp
                    .json()
                    .await
                    .map_err(|_| format!("api.ruguoapp.com 返回 HTTP {}", status.as_u16()))?;
            }
        }
    }

    if !status.is_success() || v.get("code").and_then(Value::as_str) == Some("E101") {
        return Err(format!("api.ruguoapp.com 返回 HTTP {}", status.as_u16()));
    }

    let mut posts = v
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .ok_or_else(|| "api.ruguoapp.com 未返回动态列表".to_string())?;
    hydrate_jike_posts_videos(state, &mut posts).await;
    let user_val = fetch_jike_api_profile(state, &active_auth, Some(clean))
        .await
        .ok()
        .or_else(|| posts.first().and_then(|p| p.get("user")).cloned())
        .unwrap_or(Value::Null);
    Ok(parse_jike_posts(
        |u| proxy_if_needed(state, u),
        feed_id,
        clean,
        &user_val,
        &posts,
    ))
}

async fn fetch_jike_user(
    state: &SipState,
    feed_id: &str,
    user_id: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>)> {
    let clean = user_id.trim();
    let site_url = format!("https://web.okjike.com/u/{clean}");
    let mobile_url = format!("https://m.okjike.com/users/{clean}");
    let mut errs: Vec<String> = Vec::new();
    let jike_auth = get_secret(state, KEY_JIKE_COOKIE).map(|c| parse_jike_auth(&c));

    if let Some(auth) = jike_auth.as_ref().filter(|a| a.access_token.is_some()) {
        match fetch_jike_user_via_api(state, feed_id, clean, auth).await {
            Ok((name, avatar, arts)) if !arts.is_empty() => {
                return Ok((name, avatar, site_url, arts));
            }
            Ok(_) => errs.push("api.ruguoapp.com 未返回动态".to_string()),
            Err(e) => errs.push(e),
        }
    }

    let mut req = state
        .http()
        .get(&mobile_url)
        .header("User-Agent", MOBILE_UA)
        .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .header("Referer", "https://m.okjike.com/");
    if let Some(auth) = jike_auth.as_ref() {
        if !auth.raw_cookie.is_empty() {
            req = req.header("Cookie", &auth.raw_cookie);
        }
        if let Some(tok) = auth.access_token.as_deref() {
            req = req.header("x-jike-access-token", tok);
        }
    }

    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            if let Ok(html) = resp.text().await {
                if let Some((name, avatar, arts)) =
                    parse_jike_next_data(|u| proxy_if_needed(state, u), feed_id, clean, &html)
                {
                    if !arts.is_empty() {
                        return Ok((name, avatar, site_url, arts));
                    }
                }
            }
        } else {
            errs.push(format!("m.okjike.com 返回 HTTP {}", resp.status().as_u16()));
        }
    } else {
        errs.push("m.okjike.com 请求失败".to_string());
    }

    Err(anyhow!(
        "无法读取该即刻主页（{}）。可在「设置 → 社交平台 → 即刻」一键登录后重试。",
        if errs.is_empty() { "未返回公开动态".to_string() } else { errs.join("；") }
    ))
}

fn parse_jike_topic_next_data(
    proxy_fn: impl Fn(&str) -> String,
    feed_id: &str,
    topic_id: &str,
    html: &str,
) -> Option<(String, Option<String>, Vec<RssArticle>)> {
    static NEXT_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r#"(?is)<script[^>]*id=["']__NEXT_DATA__["'][^>]*>(.*?)</script>"#).unwrap()
    });
    let json_str = NEXT_RE.captures(html)?.get(1)?.as_str();
    let v: Value = serde_json::from_str(json_str).ok()?;
    let page_props = v.pointer("/props/pageProps")?;
    let posts = page_props.get("posts").and_then(Value::as_array)?;
    let topic = page_props.get("topic").unwrap_or(&Value::Null);
    Some(parse_jike_topic_posts(proxy_fn, feed_id, topic_id, topic, posts))
}

async fn fetch_jike_topic_via_api(
    state: &SipState,
    feed_id: &str,
    clean: &str,
) -> std::result::Result<(String, Option<String>, Vec<RssArticle>), String> {
    let detail_resp = jike_api_send_json(
        state,
        reqwest::Method::GET,
        "https://api.ruguoapp.com/1.0/topics/getDetail",
        Some(&[("id", clean)]),
        None,
    )
    .await
    .map_err(|e| e.message())?;
    let topic_val = detail_resp.get("data").cloned().unwrap_or(Value::Null);

    let mut candidates: Vec<(String, String)> = Vec::new();
    let mut seen_cand: std::collections::HashSet<(String, String)> = std::collections::HashSet::new();
    let mut push_cand = |tab: &str, tid: &str| {
        let t = tab.trim().to_string();
        let id = tid.trim().to_string();
        if !t.is_empty() && !id.is_empty() && seen_cand.insert((t.clone(), id.clone())) {
            candidates.push((t, id));
        }
    };

    if let Some(tabs) = topic_val.get("tabs").and_then(Value::as_array) {
        for preferred in ["square", "selected"] {
            if tabs.iter().any(|t| t.get("type").and_then(Value::as_str) == Some(preferred)) {
                push_cand(preferred, clean);
            }
        }
        for t in tabs {
            if t.get("type").and_then(Value::as_str) == Some("hybrid") {
                if let Some(url_str) = t.get("url").and_then(Value::as_str) {
                    if let Ok(parsed) = reqwest::Url::parse(url_str) {
                        if let Some((_, hybrid_tid)) = parsed.query_pairs().find(|(k, _)| k == "topic") {
                            push_cand("selected", &hybrid_tid);
                        }
                    }
                }
            }
        }
    }
    push_cand("selected", clean);
    push_cand("square", clean);

    let mut last_err = String::new();
    for (tab, tid) in candidates {
        let url = format!("https://api.ruguoapp.com/1.0/topics/tabs/{tab}/feed");
        let body = json!({ "topicId": tid, "limit": 20 });
        match jike_api_send_json(state, reqwest::Method::POST, &url, None, Some(&body)).await {
            Ok(v) => {
                if let Some(mut posts) = v.get("data").and_then(Value::as_array).cloned() {
                    if !posts.is_empty() {
                        hydrate_jike_posts_videos(state, &mut posts).await;
                        return Ok(parse_jike_topic_posts(
                            |u| proxy_if_needed(state, u),
                            feed_id,
                            clean,
                            &topic_val,
                            &posts,
                        ));
                    }
                }
            }
            Err(e) => {
                last_err = e.message();
                if e.is_unauthorized() {
                    return Err(last_err);
                }
            }
        }
    }

    if last_err.is_empty() {
        Err("api.ruguoapp.com 未返回圈子动态".to_string())
    } else {
        Err(last_err)
    }
}

async fn fetch_jike_topic(
    state: &SipState,
    feed_id: &str,
    topic_id: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>)> {
    let clean = topic_id.trim();
    let site_url = format!("https://web.okjike.com/topic/{clean}");
    let mobile_url = format!("https://m.okjike.com/topics/{clean}");
    let mut errs: Vec<String> = Vec::new();
    let jike_auth = get_secret(state, KEY_JIKE_COOKIE).map(|c| parse_jike_auth(&c));

    if jike_auth.as_ref().and_then(|a| a.access_token.as_ref()).is_some() {
        match fetch_jike_topic_via_api(state, feed_id, clean).await {
            Ok((name, avatar, arts)) if !arts.is_empty() => {
                return Ok((name, avatar, site_url, arts));
            }
            Ok(_) => errs.push("api.ruguoapp.com 未返回圈子动态".to_string()),
            Err(e) => errs.push(e),
        }
    }

    let mut req = state
        .http()
        .get(&mobile_url)
        .header("User-Agent", MOBILE_UA)
        .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .header("Referer", "https://m.okjike.com/");
    if let Some(auth) = jike_auth.as_ref() {
        if !auth.raw_cookie.is_empty() {
            req = req.header("Cookie", &auth.raw_cookie);
        }
        if let Some(tok) = auth.access_token.as_deref() {
            req = req.header("x-jike-access-token", tok);
        }
    }
    if let Ok(resp) = req.send().await {
        if resp.status().is_success() {
            if let Ok(html) = resp.text().await {
                if let Some((name, avatar, arts)) =
                    parse_jike_topic_next_data(|u| proxy_if_needed(state, u), feed_id, clean, &html)
                {
                    if !arts.is_empty() {
                        return Ok((name, avatar, site_url, arts));
                    }
                }
            }
        } else {
            errs.push(format!("m.okjike.com 返回 HTTP {}", resp.status().as_u16()));
        }
    } else {
        errs.push("m.okjike.com 请求失败".to_string());
    }

    let logged_in = jike_auth.as_ref().and_then(|a| a.access_token.as_ref()).is_some();
    let detail = if errs.is_empty() {
        "未返回公开动态".to_string()
    } else {
        errs.join("；")
    };
    if logged_in && errs.iter().any(|e| e.contains("HTTP 404")) {
        return Err(anyhow!("该即刻圈子不存在或链接 ID 无效（{detail}）。"));
    }
    Err(anyhow!(
        "无法读取该即刻圈子（{detail}）。{}",
        if logged_in {
            "请确认该圈子链接有效，或稍后重试。"
        } else {
            "可在发现页或「设置 → 社交平台 → 即刻」一键登录后重试。"
        }
    ))
}

const RSS_FETCH_UA: &str = "SipReader/0.3 (+https://sip.qiaomu.ai)";

fn friendly_social_http_error(url: &str, code: u16) -> anyhow::Error {
    if code == 404 {
        anyhow!(
            "未找到该订阅源（HTTP 404），请确认地址或用户名拼写是否正确，或该平台已调整订阅接口（{url}）。"
        )
    } else if code == 429 {
        anyhow!("目标站点请求过于频繁（HTTP 429），请稍后再试。")
    } else {
        anyhow!("目标站点拒绝访问或暂不可用（HTTP {code}）。")
    }
}

pub(crate) async fn fetch_social_rss_xml(
    state: &SipState,
    feed_id: &str,
    url: &str,
    platform: &str,
    handle: &str,
    avatar: Option<String>,
) -> Result<(String, Option<String>, Vec<RssArticle>)> {
    let resp = state
        .http()
        .get(url)
        .header("User-Agent", RSS_FETCH_UA)
        .header("Accept", "application/rss+xml, application/atom+xml, application/xml, text/xml")
        .send()
        .await?;
    let status = resp.status();
    if !status.is_success() {
        return Err(friendly_social_http_error(url, status.as_u16()));
    }
    let xml = resp.text().await?;
    let (title, site_url, mut articles) = parse_feed_xml(feed_id, url, handle, &xml)?;
    if platform == "pinterest" && !xml.trim_start_matches('\u{feff}').trim_start().contains("<rss") {
        return Err(anyhow!("Pinterest 未返回公开订阅源"));
    }
    let label = social_platform_label(platform);
    for art in &mut articles {
        art.origin = "social".to_string();
        let html = art.content_html.as_deref().unwrap_or(&art.summary);
        let plain = match art.content_html.as_deref() {
            Some(body) => strip_tags_keep_breaks(body),
            None => art.summary.clone(),
        };
        let imgs: Vec<String> = extract_all_images(html)
            .into_iter()
            .map(|u| if platform == "pinterest" {
                crate::pinterest::large_image(&u)
            } else {
                proxy_if_needed(state, &u)
            })
            .collect();
        static VID_RE: Lazy<Regex> = Lazy::new(|| {
            Regex::new(r#"(?i)<(?:video|source)[^>]+src=["'](https?://[^"']+)["']"#).unwrap()
        });
        static A_LINK_RE: Lazy<Regex> = Lazy::new(|| {
            Regex::new(r#"(?is)<a[^>]+href=["'](https?://[^"']+)["'][^>]*>([^<]*)</a>"#).unwrap()
        });
        let vid_url = art
            .video_url
            .clone()
            .filter(|s| s.starts_with("http"))
            .or_else(|| {
                VID_RE
                    .captures(html)
                    .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
            })
            .map(|u| normalize_social_media_url(&u));
        let rss_video = vid_url.clone().map(|url| SocialVideoMeta {
            url,
            poster: imgs.first().cloned().or_else(|| art.image.clone()),
            duration_ms: None,
            is_gif: false,
        });
        let mut links: Vec<SocialLinkCard> = Vec::new();
        for cap in A_LINK_RE.captures_iter(html) {
            let href = cap.get(1).map(|m| m.as_str().trim()).unwrap_or("");
            let anchor_txt = cap.get(2).map(|m| m.as_str().trim()).unwrap_or("");
            let dom = domain_from_url(href);
            if href.is_empty()
                || href == art.link
                || links.iter().any(|l| l.url.eq_ignore_ascii_case(href))
            {
                continue;
            }
            links.push(SocialLinkCard {
                url: href.to_string(),
                title: if !anchor_txt.is_empty() && anchor_txt.chars().count() >= 4 {
                    html_escape::decode_html_entities(anchor_txt).into_owned()
                } else {
                    dom.clone()
                },
                description: String::new(),
                thumb: None,
                domain: dom,
            });
            if links.len() >= 4 {
                break;
            }
        }
        if art.image.is_none() {
            art.image = imgs.first().cloned();
        } else if let Some(ref im) = art.image {
            art.image = Some(proxy_if_needed(state, im));
        }
        art.video_url = vid_url;
        let meta = SocialPostMeta {
            platform: platform.to_string(),
            author: title.clone(),
            handle: handle.to_string(),
            avatar: avatar.clone(),
            images: imgs,
            video: rss_video,
            quoted: None,
            link_card: links.first().cloned(),
            links,
            repost_by: None,
            likes: 0,
            reposts: 0,
            replies: 0,
            is_repost: false,
            ..Default::default()
        };
        if !plain.is_empty() {
            art.summary = plain.chars().take(280).collect();
            art.content_html = Some(plain_social_text_to_html(&plain));
        }
        art.labels = vec![label.to_string()];
        art.social_meta_json = serde_json::to_string(&meta).ok();
    }
    Ok((title, site_url, articles))
}

async fn fetch_mastodon_user(
    state: &SipState,
    feed_id: &str,
    host: &str,
    user: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>)> {
    let clean_user = user.trim().trim_start_matches('@');
    let handle = format!("@{clean_user}@{host}");
    let lookup_url = format!(
        "https://{host}/api/v1/accounts/lookup?acct={}",
        urlencoding::encode(clean_user)
    );
    if let Ok(resp) = state
        .http()
        .get(&lookup_url)
        .header("User-Agent", RSS_FETCH_UA)
        .header("Accept", "application/json")
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(acc) = resp.json::<Value>().await {
                if let Some(acc_id) = acc.get("id").and_then(Value::as_str) {
                    let display_name = acc
                        .get("display_name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .or_else(|| acc.get("username").and_then(Value::as_str))
                        .unwrap_or(clean_user)
                        .to_string();
                    let avatar = acc
                        .get("avatar")
                        .and_then(Value::as_str)
                        .filter(|s| s.starts_with("http"))
                        .map(|u| proxy_if_needed(state, u));
                    let profile_url = acc
                        .get("url")
                        .and_then(Value::as_str)
                        .filter(|s| s.starts_with("http"))
                        .map(String::from)
                        .unwrap_or_else(|| format!("https://{host}/@{clean_user}"));
                    let st_url = format!(
                        "https://{host}/api/v1/accounts/{acc_id}/statuses?limit=20&exclude_replies=true"
                    );
                    if let Ok(st_resp) = state
                        .http()
                        .get(&st_url)
                        .header("User-Agent", RSS_FETCH_UA)
                        .header("Accept", "application/json")
                        .send()
                        .await
                    {
                        if st_resp.status().is_success() {
                            if let Ok(Value::Array(items)) = st_resp.json::<Value>().await {
                                let mut articles = Vec::new();
                                for item in items {
                                    let is_reblog = item.get("reblog").is_some_and(|v| v.is_object());
                                    let target = if is_reblog {
                                        item.get("reblog").unwrap_or(&item)
                                    } else {
                                        &item
                                    };
                                    let id = item
                                        .get("id")
                                        .and_then(Value::as_str)
                                        .unwrap_or_default();
                                    if id.is_empty() {
                                        continue;
                                    }
                                    let raw_html = target
                                        .get("content")
                                        .and_then(Value::as_str)
                                        .unwrap_or("");
                                    let plain = strip_tags_keep_breaks(raw_html);
                                    let link = target
                                        .get("url")
                                        .and_then(Value::as_str)
                                        .unwrap_or(&profile_url)
                                        .to_string();
                                    let created_at = item
                                        .get("created_at")
                                        .and_then(Value::as_str)
                                        .map(String::from);
                                    let published_ts = created_at
                                        .as_deref()
                                        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                                        .map(|d| d.timestamp_millis())
                                        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
                                    let mut imgs: Vec<String> = Vec::new();
                                    if let Some(atts) =
                                        target.get("media_attachments").and_then(Value::as_array)
                                    {
                                        for att in atts {
                                            if att.get("type").and_then(Value::as_str) == Some("image") {
                                                if let Some(u) = att.get("url").and_then(Value::as_str) {
                                                    imgs.push(proxy_if_needed(state, u));
                                                }
                                            }
                                        }
                                    }
                                    let likes = target
                                        .get("favourites_count")
                                        .and_then(Value::as_i64)
                                        .unwrap_or(0);
                                    let reposts = target
                                        .get("reblogs_count")
                                        .and_then(Value::as_i64)
                                        .unwrap_or(0);
                                    let replies = target
                                        .get("replies_count")
                                        .and_then(Value::as_i64)
                                        .unwrap_or(0);
                                    let title: String = plain
                                        .lines()
                                        .next()
                                        .unwrap_or("")
                                        .chars()
                                        .take(90)
                                        .collect();
                                    let title = if title.is_empty() {
                                        format!("{display_name} 的动态")
                                    } else {
                                        title
                                    };
                                    let content_html = if !raw_html.trim().is_empty() {
                                        raw_html.to_string()
                                    } else {
                                        plain_social_text_to_html(&plain)
                                    };
                                    let meta = SocialPostMeta {
                                        platform: "mastodon".to_string(),
                                        author: display_name.clone(),
                                        handle: handle.clone(),
                                        avatar: avatar.clone(),
                                        images: imgs.clone(),
                                        video: None,
                                        quoted: None,
                                        link_card: None,
                                        links: Vec::new(),
                                        repost_by: if is_reblog {
                                            Some(display_name.clone())
                                        } else {
                                            None
                                        },
                                        likes,
                                        reposts,
                                        replies,
                                        is_repost: is_reblog,
                                        ..Default::default()
                                    };
                                    articles.push(RssArticle {
                                        id: format!("{feed_id}:masto:{id}"),
                                        source_id: feed_id.to_string(),
                                        source_name: display_name.clone(),
                                        origin: "social".to_string(),
                                        title,
                                        title_zh: None,
                                        summary: plain.chars().take(280).collect(),
                                        link,
                                        image: imgs.first().cloned(),
                                        audio_url: None,
                                        video_url: None,
                                        published: created_at,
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
                                        labels: vec!["Mastodon".to_string()],
                                        doc_note: None,
                                        triage_status: String::new(),
                                        reading_minutes: ((plain.chars().count() / 350).max(1)) as i32,
                                        highlight_count: 0,
                                        social_meta_json: serde_json::to_string(&meta).ok(),
                                    });
                                }
                                if !articles.is_empty() {
                                    return Ok((display_name, avatar, profile_url, articles));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let rss_url = format!("https://{host}/@{clean_user}.rss");
    let (title, site, arts) =
        fetch_social_rss_xml(state, feed_id, &rss_url, "mastodon", &handle, None).await?;
    Ok((title, None, site.unwrap_or_else(|| format!("https://{host}/@{clean_user}")), arts))
}

fn reddit_escape_html(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn reddit_is_image_url(url: &str) -> bool {
    let clean = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    clean.ends_with(".jpg")
        || clean.ends_with(".jpeg")
        || clean.ends_with(".png")
        || clean.ends_with(".webp")
        || clean.ends_with(".gif")
        || clean.contains("://i.redd.it/")
        || clean.contains("://preview.redd.it/")
}

fn parse_reddit_listing_json(
    feed_id: &str,
    handle: &str,
    listing: &Value,
) -> Vec<RssArticle> {
    let Some(children) = listing
        .pointer("/data/children")
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(children.len());
    for child in children {
        let Some(post) = child.get("data") else {
            continue;
        };
        if post.get("promoted").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let id = post
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("");
        let title = post
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("");
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let permalink = post
            .get("permalink")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let link = if permalink.starts_with("http://") || permalink.starts_with("https://") {
            permalink.to_string()
        } else if permalink.starts_with('/') {
            format!("https://www.reddit.com{permalink}")
        } else {
            format!("https://www.reddit.com/comments/{id}")
        };

        let author_raw = post
            .get("author")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "[deleted]")
            .unwrap_or("reddit");
        let subreddit = post
            .get("subreddit_name_prefixed")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(handle);

        let created_ts = post
            .get("created_utc")
            .and_then(Value::as_f64)
            .map(|v| v as i64)
            .unwrap_or_else(|| chrono::Utc::now().timestamp());
        let published = chrono::DateTime::<chrono::Utc>::from_timestamp(created_ts, 0)
            .map(|dt| dt.to_rfc3339())
            .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());

        let is_self = post.get("is_self").and_then(Value::as_bool).unwrap_or(false);
        let selftext_html = post
            .get("selftext_html")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let selftext = post
            .get("selftext")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        // Collect images from direct image URL, gallery_data/media_metadata, or preview.
        let mut images: Vec<String> = Vec::new();
        let push_img = |imgs: &mut Vec<String>, raw: &str| {
            let clean = raw.trim().replace("&amp;", "&");
            if (clean.starts_with("http://") || clean.starts_with("https://"))
                && !imgs.contains(&clean)
            {
                imgs.push(clean);
            }
        };
        let ext_url = post
            .get("url_overridden_by_dest")
            .or_else(|| post.get("url"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !ext_url.is_empty() && reddit_is_image_url(ext_url) {
            push_img(&mut images, ext_url);
        }
        if let (Some(gallery_items), Some(media_meta)) = (
            post.pointer("/gallery_data/items").and_then(Value::as_array),
            post.get("media_metadata").and_then(Value::as_object),
        ) {
            for item in gallery_items {
                if let Some(mid) = item.get("media_id").and_then(Value::as_str) {
                    if let Some(u) = media_meta
                        .get(mid)
                        .and_then(|m| m.pointer("/s/u").or_else(|| m.pointer("/s/gif")))
                        .and_then(Value::as_str)
                    {
                        push_img(&mut images, u);
                    }
                }
            }
        }
        if images.is_empty() {
            if let Some(preview_url) = post
                .pointer("/preview/images/0/source/url")
                .and_then(Value::as_str)
            {
                push_img(&mut images, preview_url);
            }
        }

        // Video metadata if hosted on v.redd.it
        let video = post
            .pointer("/secure_media/reddit_video")
            .or_else(|| post.pointer("/media/reddit_video"))
            .and_then(|rv| {
                let url = rv
                    .get("hls_url")
                    .or_else(|| rv.get("fallback_url"))
                    .and_then(Value::as_str)
                    .map(|s| s.trim().replace("&amp;", "&"))
                    .filter(|s| !s.is_empty())?;
                let duration_ms = rv.get("duration").and_then(Value::as_i64).map(|d| d * 1000);
                let is_gif = rv.get("is_gif").and_then(Value::as_bool).unwrap_or(false);
                Some(SocialVideoMeta {
                    url,
                    poster: images.first().cloned(),
                    duration_ms,
                    is_gif,
                })
            });

        // External link card when post links to an external article/repo
        let mut link_card: Option<SocialLinkCard> = None;
        if !is_self
            && !ext_url.is_empty()
            && !reddit_is_image_url(ext_url)
            && !ext_url.contains("reddit.com/gallery/")
            && !ext_url.contains("v.redd.it/")
            && ext_url != link
        {
            let domain = post
                .get("domain")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| domain_from_url(ext_url));
            link_card = Some(SocialLinkCard {
                url: ext_url.to_string(),
                title: title.to_string(),
                description: String::new(),
                thumb: images.first().cloned(),
                domain,
            });
        }

        let mut content_html = if let Some(html) = selftext_html {
            html.to_string()
        } else if let Some(md) = selftext {
            md.split("\n\n")
                .map(|p| format!("<p>{}</p>", reddit_escape_html(p).replace('\n', "<br/>")))
                .collect::<Vec<_>>()
                .join("\n")
        } else if let Some(ref card) = link_card {
            format!(
                "<p><a href=\"{}\">{}</a></p>",
                reddit_escape_html(&card.url),
                reddit_escape_html(&card.url)
            )
        } else {
            format!("<p>{}</p>", reddit_escape_html(title))
        };

        if let Some(flair) = post
            .get("link_flair_text")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            content_html = format!(
                "<p><strong>[{}]</strong></p>\n{}",
                reddit_escape_html(flair),
                content_html
            );
        }

        let plain = strip_tags_keep_breaks(&content_html);
        let summary_src = if plain.trim().is_empty() { title } else { plain.trim() };
        let likes = post
            .get("score")
            .or_else(|| post.get("ups"))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let replies = post
            .get("num_comments")
            .and_then(Value::as_i64)
            .unwrap_or(0);

        let meta = SocialPostMeta {
            platform: "reddit".to_string(),
            author: format!("u/{author_raw}"),
            handle: subreddit.to_string(),
            avatar: None,
            images: images.clone(),
            video: video.clone(),
            quoted: None,
            link_card: link_card.clone(),
            links: link_card.into_iter().collect(),
            repost_by: None,
            likes,
            reposts: 0,
            replies,
            is_repost: false,
            ..Default::default()
        };

        out.push(RssArticle {
            id: format!("{feed_id}:reddit:{id}"),
            source_id: feed_id.to_string(),
            source_name: handle.to_string(),
            origin: "social".to_string(),
            title: title.to_string(),
            title_zh: None,
            summary: summary_src.chars().take(280).collect(),
            link,
            image: images.first().cloned(),
            audio_url: None,
            video_url: video.map(|v| v.url),
            published: Some(published),
            published_ts: created_ts,
            content_html: Some(content_html),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec!["Reddit".to_string()],
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: ((summary_src.chars().count() / 350).max(1)) as i32,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        });
    }
    out
}

async fn fetch_reddit_json_via_wkwebview(
    json_url: &str,
    require_children: bool,
) -> Option<Value> {
    let target = json_url.to_string();
    let check_children = if require_children { "true" } else { "false" };
    let js_expr = format!(
        r#"(function(){{
        try {{
            var raw = (document.body && (document.body.innerText || document.body.textContent) || '').trim();
            var low = raw.toLowerCase();
            if (raw.startsWith('{{') && (!{check_children} || raw.indexOf('"children"') !== -1)) {{
                return JSON.stringify({{ ready: true, data: JSON.parse(raw) }});
            }}
            if (low.indexOf('blocked by network security') !== -1 || low.indexOf('whoa there') !== -1 || low.indexOf('prove your humanity') !== -1) {{
                return JSON.stringify({{ blocked: true, reason: 'blocked' }});
            }}
            return JSON.stringify({{ ready: false }});
        }} catch (e) {{
            return JSON.stringify({{ ready: false, err: String(e) }});
        }}
    }})()"#
    );
    let val = tokio::task::spawn_blocking(move || {
        crate::wk_cookies::fetch_page_via_wkwebview(&target, &js_expr, 12000)
    })
    .await
    .ok()
    .flatten()?;
    if val.get("ready").and_then(Value::as_bool) == Some(true) {
        val.get("data").cloned()
    } else {
        None
    }
}

async fn fetch_reddit_listing_via_wkwebview(json_url: &str) -> Option<Value> {
    fetch_reddit_json_via_wkwebview(json_url, true).await
}

#[cfg(target_os = "macos")]
const REDDIT_OAUTH_UA: &str = "macos:ai.qiaomu.sip:v1.0 (by /u/sip_reader)";
#[cfg(target_os = "windows")]
const REDDIT_OAUTH_UA: &str = "windows:ai.qiaomu.sip:v1.0 (by /u/sip_reader)";
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
const REDDIT_OAUTH_UA: &str = "linux:ai.qiaomu.sip:v1.0 (by /u/sip_reader)";

#[derive(Clone, Debug)]
struct RedditFollowingCacheEntry {
    account_name: Option<String>,
    account_avatar: Option<String>,
    users: Vec<SocialSearchPerson>,
    topics: Vec<SocialSearchPerson>,
    has_more_users: bool,
    has_more_topics: bool,
}

#[derive(Default)]
struct RedditCredentialRevision(u64);

impl RedditCredentialRevision {
    fn permits(&self, expected: Option<u64>) -> bool {
        expected.is_none_or(|revision| revision == self.0)
    }

    fn changed(&mut self) {
        self.0 += 1;
    }
}

static REDDIT_CREDENTIAL_REVISION: parking_lot::Mutex<RedditCredentialRevision> =
    parking_lot::const_mutex(RedditCredentialRevision(0));

fn reddit_credential(state: &SipState) -> Option<(u64, String)> {
    let revision = REDDIT_CREDENTIAL_REVISION.lock();
    Some((revision.0, get_secret(state, KEY_REDDIT_COOKIE)?))
}

fn replace_reddit_credential(state: &SipState, cookie: &str, expected: Option<u64>) -> Result<bool> {
    let mut revision = REDDIT_CREDENTIAL_REVISION.lock();
    if !revision.permits(expected) {
        return Ok(false);
    }
    state.set_local_api_key(KEY_REDDIT_COOKIE, cookie)?;
    revision.changed();
    invalidate_reddit_following_cache();
    Ok(true)
}

fn update_reddit_credential(state: &SipState, expected: u64, old: &str, new: &str) -> bool {
    let revision = REDDIT_CREDENTIAL_REVISION.lock();
    revision.permits(Some(expected))
        && get_secret(state, KEY_REDDIT_COOKIE).as_deref() == Some(old)
        && state.set_local_api_key(KEY_REDDIT_COOKIE, new).is_ok()
}

static REDDIT_FOLLOWING_CACHE: Lazy<
    std::sync::Mutex<Option<(std::time::Instant, RedditFollowingCacheEntry)>>,
> = Lazy::new(|| std::sync::Mutex::new(None));

pub(crate) fn invalidate_reddit_following_cache() {
    if let Ok(mut guard) = REDDIT_FOLLOWING_CACHE.lock() {
        *guard = None;
    }
}

fn extract_reddit_cookie_value(cookie: &str, name: &str) -> Option<String> {
    cookie.split(';').find_map(|part| {
        let (k, v) = part.trim().split_once('=')?;
        if k.trim().eq_ignore_ascii_case(name) {
            let val = v.trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
        None
    })
}

async fn refresh_reddit_cookie_via_wk(
    state: &SipState,
    revision: u64,
    previous: &str,
    old_token: Option<&str>,
) -> Option<String> {
    if !REDDIT_CREDENTIAL_REVISION.lock().permits(Some(revision)) {
        return None;
    }
    // 1. First check if the shared WKWebsiteDataStore already holds a fresher token_v2.
    let direct = crate::wk_cookies::extract_platform_cookie(
        "reddit",
        &crate::wk_cookies::read_all_wk_cookies(),
    );
    if let Some(ref fresh) = direct {
        let new_tok = extract_reddit_cookie_value(fresh, "token_v2");
        if new_tok.is_some() && new_tok.as_deref() != old_token {
            return update_reddit_credential(state, revision, previous, fresh).then(|| fresh.clone());
        }
    }

    if !REDDIT_CREDENTIAL_REVISION.lock().permits(Some(revision)) {
        return None;
    }
    // 2. Otherwise trigger an offscreen WKWebView visit to www.reddit.com so reddit_session mints a new token_v2.
    let js_expr = r#"(function(){
        return JSON.stringify({ ready: document.readyState === 'complete' || document.readyState === 'interactive' });
    })()"#
        .to_string();
    let _ = tokio::task::spawn_blocking(move || {
        crate::wk_cookies::fetch_page_via_wkwebview("https://www.reddit.com/", &js_expr, 9000)
    })
    .await;

    if !REDDIT_CREDENTIAL_REVISION.lock().permits(Some(revision)) {
        return None;
    }
    let refreshed = crate::wk_cookies::extract_platform_cookie(
        "reddit",
        &crate::wk_cookies::read_all_wk_cookies(),
    )?;
    update_reddit_credential(state, revision, previous, &refreshed).then_some(refreshed)
}

fn sanitize_reddit_error_body(status: u16, body: &str) -> String {
    let trimmed = body.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("<!doctype") || lower.starts_with("<html") || lower.starts_with("<body") {
        if status == 403 {
            return "Reddit 网络安全风控拦截了该请求，请稍后重试或检查代理节点".to_string();
        }
        return format!("Reddit 返回了非 JSON 页面（HTTP {status}）");
    }
    if trimmed.is_empty() {
        return format!("HTTP {status}");
    }
    trimmed.chars().take(180).collect()
}

/// Performs an authenticated GET against `oauth.reddit.com` via the OS system `curl` binary
/// (Apple LibreSSL / Windows Schannel TLS stack), avoiding Fastly's JA3/JA4 block on `rustls`.
/// Sensitive headers (`Authorization`) are passed via stdin (`-K -`) so they never appear in argv.
async fn reddit_curl_get_raw(url: &str, bearer_token: &str) -> Result<(u16, String), String> {
    let url_owned = url.to_string();
    let tok_owned = bearer_token.to_string();
    let proxy = subcast_core::net::effective_proxy();
    tokio::task::spawn_blocking(move || {
        use std::io::Write;
        use std::process::{Command, Stdio};

        let curl_bin = if cfg!(target_os = "macos") {
            "/usr/bin/curl"
        } else if cfg!(target_os = "windows") {
            "curl.exe"
        } else {
            "curl"
        };

        let mut cmd = Command::new(curl_bin);
        cmd.args([
            "-sS",
            "--compressed",
            "--connect-timeout",
            "10",
            "--max-time",
            "20",
            "-w",
            "\n__SIP_HTTP_STATUS__:%{http_code}",
            "-K",
            "-",
            &url_owned,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }

        let mut child = cmd.spawn().map_err(|e| format!("启动 curl 失败：{e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"").replace(['\r', '\n'], "");
            let mut cfg = format!(
                "header = \"User-Agent: {}\"\nheader = \"Authorization: Bearer {}\"\nheader = \"Accept: application/json\"\n",
                esc(REDDIT_OAUTH_UA),
                esc(&tok_owned),
            );
            let clean_proxy = proxy.trim();
            if !clean_proxy.is_empty() {
                let prox = crate::http_client::for_reqwest_proxy(clean_proxy);
                cfg.push_str(&format!("proxy = \"{}\"\n", esc(&prox)));
            }
            let _ = stdin.write_all(cfg.as_bytes());
        }
        let output = child
            .wait_with_output()
            .map_err(|e| format!("等待 curl 返回失败：{e}"))?;
        if !output.status.success() && output.stdout.is_empty() {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if err.is_empty() {
                format!("curl 退出码 {:?}", output.status.code())
            } else {
                err
            });
        }
        let raw = String::from_utf8_lossy(&output.stdout).into_owned();
        let marker = "\n__SIP_HTTP_STATUS__:";
        let Some(pos) = raw.rfind(marker) else {
            return Err("无法解析 curl HTTP 状态码".to_string());
        };
        let body = raw[..pos].to_string();
        let status = raw[pos + marker.len()..]
            .trim()
            .parse::<u16>()
            .unwrap_or(0);
        if status == 0 {
            let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if err.is_empty() {
                "网络请求未收到有效 HTTP 响应".to_string()
            } else {
                err
            });
        }
        Ok((status, body))
    })
    .await
    .map_err(|e| format!("后台请求异常：{e}"))?
}

async fn reddit_oauth_get_json(state: &SipState, url: &str) -> Result<Value, (u16, String)> {
    let (revision, mut cookie) = reddit_credential(state)
        .ok_or_else(|| (401, "未登录 Reddit".to_string()))?;
    let mut token = extract_reddit_cookie_value(&cookie, "token_v2");
    if token.is_none() {
        if let Some(refreshed) = refresh_reddit_cookie_via_wk(state, revision, &cookie, None).await {
            cookie = refreshed;
            token = extract_reddit_cookie_value(&cookie, "token_v2");
        }
    }
    let mut tok = token.ok_or_else(|| (401, "缺少 Reddit OAuth token_v2".to_string()))?;

    for attempt in 0..2 {
        if !REDDIT_CREDENTIAL_REVISION.lock().permits(Some(revision)) {
            return Err((401, "Reddit 登录态已更新".to_string()));
        }
        let (status, body) = match reddit_curl_get_raw(url, &tok).await {
            Ok(pair) => pair,
            Err(_) => {
                // Fallback to reqwest if system curl is unavailable
                let resp = state
                    .http()
                    .get(url)
                    .header("User-Agent", REDDIT_OAUTH_UA)
                    .header("Authorization", format!("Bearer {tok}"))
                    .header("Accept", "application/json")
                    .send()
                    .await
                    .map_err(|e| (0, e.to_string()))?;
                let st = resp.status().as_u16();
                let txt = resp.text().await.unwrap_or_default();
                (st, txt)
            }
        };
        if !REDDIT_CREDENTIAL_REVISION.lock().permits(Some(revision)) {
            return Err((401, "Reddit 登录态已更新".to_string()));
        }
        if status == 401 && attempt == 0 {
            if let Some(refreshed) = refresh_reddit_cookie_via_wk(state, revision, &cookie, Some(&tok)).await {
                if let Some(next_tok) = extract_reddit_cookie_value(&refreshed, "token_v2") {
                    if next_tok != tok {
                        tok = next_tok;
                        cookie = refreshed;
                        continue;
                    }
                }
            }
            return Err((401, "Reddit 登录态已过期".to_string()));
        }
        if !(200..300).contains(&status) {
            return Err((status, sanitize_reddit_error_body(status, &body)));
        }
        return serde_json::from_str::<Value>(&body)
            .map_err(|e| (status, format!("Reddit JSON 解析失败：{e}")));
    }
    Err((401, "Reddit 登录态已过期".to_string()))
}

fn parse_reddit_user_profile(
    proxy_fn: impl Fn(&str) -> String,
    v: &Value,
) -> Option<(String, Option<String>)> {
    let obj = v.get("data").filter(|d| d.is_object()).unwrap_or(v);
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let avatar = obj
        .get("snoovatar_img")
        .or_else(|| obj.get("icon_img"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with("http"))
        .map(|u| proxy_fn(&u.replace("&amp;", "&")));
    Some((format!("u/{name}"), avatar))
}

async fn fetch_reddit_current_user(state: &SipState) -> Result<(String, Option<String>), (u16, String)> {
    let (revision, _) = reddit_credential(state).ok_or_else(|| (401, "未登录 Reddit".to_string()))?;
    let result = reddit_oauth_get_json(state, "https://oauth.reddit.com/api/v1/me").await;
    if !REDDIT_CREDENTIAL_REVISION.lock().permits(Some(revision)) {
        return Err((401, "Reddit 登录态已更新".to_string()));
    }
    let profile = match result {
        Ok(v) => parse_reddit_user_profile(|u| proxy_if_needed(state, u), &v),
        Err(error) => {
            let Some(v) = fetch_reddit_json_via_wkwebview("https://www.reddit.com/api/me.json", false).await else {
                return Err(error);
            };
            parse_reddit_user_profile(|u| proxy_if_needed(state, u), &v)
        }
    };
    if !REDDIT_CREDENTIAL_REVISION.lock().permits(Some(revision)) {
        return Err((401, "Reddit 登录态已更新".to_string()));
    }
    profile.ok_or_else(|| (401, "Reddit 登录态已失效".to_string()))
}

fn parse_reddit_subscribed_listing(
    proxy_fn: impl Fn(&str) -> String,
    listing: &Value,
) -> (Vec<SocialSearchPerson>, Vec<SocialSearchPerson>, Option<String>) {
    let mut users = Vec::new();
    let mut topics = Vec::new();
    let after = listing
        .pointer("/data/after")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let Some(children) = listing.pointer("/data/children").and_then(Value::as_array) else {
        return (users, topics, after);
    };

    for child in children {
        let Some(d) = child.get("data") else {
            continue;
        };
        let display_name = d
            .get("display_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let Some(raw_name) = display_name else {
            continue;
        };
        let sub_type = d
            .get("subreddit_type")
            .and_then(Value::as_str)
            .unwrap_or("public");
        let is_user_profile = sub_type == "user" || raw_name.starts_with("u_");
        let subscribers = d
            .get("subscribers")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let title_str = d
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let public_desc = d
            .get("public_description")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let bio = if !public_desc.is_empty() {
            public_desc.chars().take(120).collect::<String>()
        } else {
            title_str.chars().take(120).collect::<String>()
        };
        let raw_avatar = d
            .get("community_icon")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| s.starts_with("http"))
            .or_else(|| {
                d.get("icon_img")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| s.starts_with("http"))
            });
        let avatar = raw_avatar.map(|u| proxy_fn(&u.replace("&amp;", "&")));

        if is_user_profile {
            let username = raw_name.trim_start_matches("u_");
            if username.is_empty() {
                continue;
            }
            let input_url = format!("https://www.reddit.com/user/{username}");
            users.push(SocialSearchPerson {
                id: format!("reddit:user:{}", username.to_ascii_lowercase()),
                platform: "reddit".to_string(),
                name: if title_str.is_empty() {
                    format!("u/{username}")
                } else {
                    title_str.to_string()
                },
                handle: format!("u/{username}"),
                bio,
                avatar,
                followers: if subscribers > 0 {
                    Some(format_jike_followers(subscribers))
                } else {
                    None
                },
                input_url,
                category: "用户".to_string(),
                curated: false,
                subscribed: false,
            });
        } else {
            let prefixed = d
                .get("display_name_prefixed")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("r/{raw_name}"));
            let input_url = format!("https://www.reddit.com/r/{raw_name}");
            topics.push(SocialSearchPerson {
                id: format!("reddit:sub:{}", raw_name.to_ascii_lowercase()),
                platform: "reddit".to_string(),
                name: prefixed.clone(),
                handle: if !title_str.is_empty() && !title_str.eq_ignore_ascii_case(raw_name) && !title_str.eq_ignore_ascii_case(&prefixed) {
                    title_str.chars().take(48).collect()
                } else {
                    prefixed
                },
                bio,
                avatar,
                followers: if subscribers > 0 {
                    Some(format!("{} 成员", format_jike_followers(subscribers)))
                } else {
                    None
                },
                input_url,
                category: "社区".to_string(),
                curated: false,
                subscribed: false,
            });
        }
    }

    (users, topics, after)
}

pub async fn list_reddit_following(
    state: &SipState,
    query: &str,
    refresh: bool,
) -> Result<Value> {
    let Some((revision, _)) = reddit_credential(state) else {
        return Ok(json!({
            "loggedIn": false,
            "authExpired": false,
            "accountName": null,
            "accountAvatar": null,
            "users": [],
            "topics": [],
            "totalUsers": 0,
            "totalTopics": 0,
            "hasMoreUsers": false,
            "hasMoreTopics": false,
        }));
    };

    let cached_valid = if !refresh {
        REDDIT_FOLLOWING_CACHE
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|(ts, _)| ts.elapsed().as_secs() < 300)
            .map(|(_, e)| e)
    } else {
        None
    };

    let entry = if let Some(hit) = cached_valid {
        hit
    } else {
        let (account_name, account_avatar) = match fetch_reddit_current_user(state).await {
            Ok(info) => info,
            Err((401, _)) => {
                return Ok(json!({
                    "loggedIn": false,
                    "authExpired": true,
                    "accountName": null,
                    "accountAvatar": null,
                    "users": [],
                    "topics": [],
                    "totalUsers": 0,
                    "totalTopics": 0,
                    "hasMoreUsers": false,
                    "hasMoreTopics": false,
                }));
            }
            Err((code, msg)) => {
                return Err(anyhow!("读取 Reddit 账号信息失败（HTTP {code}）：{msg}"));
            }
        };

        let mut users = Vec::new();
        let mut topics = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut after: Option<String> = None;
        let mut has_more = false;

        for _ in 0..5usize {
            let mut url =
                "https://oauth.reddit.com/subreddits/mine/subscriber.json?limit=100&raw_json=1"
                    .to_string();
            if let Some(ref token) = after {
                url.push_str("&after=");
                url.push_str(&urlencoding::encode(token));
            }
            let listing_res = match reddit_oauth_get_json(state, &url).await {
                Ok(v) => Ok(v),
                Err((401, msg)) => Err((401, msg)),
                Err(oauth_err) => {
                    let www_url =
                        url.replacen("https://oauth.reddit.com/", "https://www.reddit.com/", 1);
                    if let Some(v) = fetch_reddit_listing_via_wkwebview(&www_url).await {
                        Ok(v)
                    } else {
                        Err(oauth_err)
                    }
                }
            };
            match listing_res {
                Ok(v) => {
                    let (u_chunk, t_chunk, next_after) =
                        parse_reddit_subscribed_listing(|u| proxy_if_needed(state, u), &v);
                    for p in u_chunk {
                        if seen.insert(p.id.clone()) {
                            users.push(p);
                        }
                    }
                    for p in t_chunk {
                        if seen.insert(p.id.clone()) {
                            topics.push(p);
                        }
                    }
                    after = next_after;
                    has_more = after.is_some();
                    if after.is_none() {
                        break;
                    }
                }
                Err((401, _)) => {
                    return Ok(json!({
                        "loggedIn": false,
                        "authExpired": true,
                        "accountName": null,
                        "accountAvatar": null,
                        "users": [],
                        "topics": [],
                        "totalUsers": 0,
                        "totalTopics": 0,
                        "hasMoreUsers": false,
                        "hasMoreTopics": false,
                    }));
                }
                Err(_) => break,
            }
        }

        topics.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        users.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

        let built = RedditFollowingCacheEntry {
            account_name: Some(account_name),
            account_avatar,
            users,
            topics,
            has_more_users: false,
            has_more_topics: has_more,
        };
        let current = REDDIT_CREDENTIAL_REVISION.lock();
        if !current.permits(Some(revision)) {
            return Err(anyhow!("Reddit 登录态已更新，请重新打开关注列表"));
        }
        if let Ok(mut guard) = REDDIT_FOLLOWING_CACHE.lock() {
            *guard = Some((std::time::Instant::now(), built.clone()));
        }
        built
    };

    let mut subscribed_urls: std::collections::HashSet<String> = state
        .rss_db
        .lock()
        .list_personal_feeds()
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.url.trim().trim_end_matches('/').to_ascii_lowercase())
        .collect();
    for show in subcast_core::db::list_shows(&state.subcast.db.lock()).unwrap_or_default() {
        subscribed_urls.insert(show.feed_url.trim().trim_end_matches('/').to_ascii_lowercase());
    }
    let terms: Vec<String> = query
        .split_whitespace()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let filter_fn = |items: &[SocialSearchPerson]| -> Vec<SocialSearchPerson> {
        items
            .iter()
            .filter(|p| {
                terms.is_empty() || {
                    let hay = format!("{} {} {}", p.name, p.handle, p.bio).to_lowercase();
                    terms.iter().all(|t| hay.contains(t))
                }
            })
            .cloned()
            .map(|mut p| {
                let norm = p.input_url.trim().trim_end_matches('/').to_ascii_lowercase();
                p.subscribed = subscribed_urls.contains(&norm);
                p
            })
            .collect()
    };

    Ok(json!({
        "loggedIn": true,
        "authExpired": false,
        "accountName": entry.account_name,
        "accountAvatar": entry.account_avatar,
        "users": filter_fn(&entry.users),
        "topics": filter_fn(&entry.topics),
        "totalUsers": entry.users.len(),
        "totalTopics": entry.topics.len(),
        "hasMoreUsers": entry.has_more_users,
        "hasMoreTopics": entry.has_more_topics,
    }))
}

fn clean_github_trending_text(raw: &str) -> String {
    static TAG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<[^>]+>").unwrap());
    let no_tags = TAG_RE.replace_all(raw, " ");
    let decoded = no_tags
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ");
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(crate) fn parse_github_trending_html(
    html: &str,
    feed_id: &str,
    source_name: &str,
    since: &str,
) -> Vec<RssArticle> {
    static ARTICLE_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?s)<article[^>]*class="[^"]*Box-row[^"]*"[^>]*>(.*?)</article>"#).unwrap());
    static REPO_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?s)<h2[^>]*>.*?<a[^>]*href="/([^/"?#]+/[^/"?#]+)"[^>]*>"#).unwrap());
    static DESC_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?s)<p[^>]*class="[^"]*col-9[^"]*"[^>]*>(.*?)</p>"#).unwrap());
    static LANG_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?s)itemprop="programmingLanguage"[^>]*>(.*?)<"#).unwrap());
    static STARS_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?s)href="/[^"]+/stargazers"[^>]*>(.*?)</a>"#).unwrap());
    static PERIOD_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?i)([\d,]+)\s+stars\s+(today|this week|this month)"#).unwrap());

    let now_ts = chrono::Utc::now().timestamp();
    let now_rfc = chrono::Utc::now().to_rfc3339();
    let period_cn = match since {
        "weekly" => "本周",
        "monthly" => "本月",
        _ => "今日",
    };

    let mut out = Vec::new();
    for (idx, cap) in ARTICLE_RE.captures_iter(html).take(25).enumerate() {
        let block = &cap[1];
        let Some(repo_cap) = REPO_RE.captures(block) else {
            continue;
        };
        let repo_path = repo_cap[1].trim().to_string();
        let owner = repo_path.split('/').next().unwrap_or("github").to_string();
        let desc = DESC_RE
            .captures(block)
            .map(|c| clean_github_trending_text(&c[1]))
            .unwrap_or_default();
        let lang = LANG_RE
            .captures(block)
            .map(|c| clean_github_trending_text(&c[1]))
            .filter(|s| !s.is_empty());
        let total_stars = STARS_RE
            .captures(block)
            .map(|c| clean_github_trending_text(&c[1]))
            .filter(|s| !s.is_empty());
        let period_stars = PERIOD_RE
            .captures(block)
            .map(|c| format!("+{} ★ {}", &c[1], period_cn));

        let repo_url = format!("https://github.com/{repo_path}");
        let mut meta_parts: Vec<String> = Vec::new();
        if let Some(ref l) = lang {
            meta_parts.push(l.clone());
        }
        if let Some(ref s) = total_stars {
            meta_parts.push(format!("★ {s}"));
        }
        if let Some(ref p) = period_stars {
            meta_parts.push(p.clone());
        }
        let meta_line = meta_parts.join(" · ");
        let title = if let Some(ref p) = period_stars {
            format!("#{} {} ({})", idx + 1, repo_path, p)
        } else {
            format!("#{} {}", idx + 1, repo_path)
        };
        let summary = match (desc.is_empty(), meta_line.is_empty()) {
            (false, false) => format!("{desc} · {meta_line}"),
            (false, true) => desc.clone(),
            (true, false) => meta_line.clone(),
            (true, true) => format!("GitHub Trending 热门开源项目：{repo_path}"),
        };
        let esc_desc = crate::zhihu::html_escape(&desc);
        let esc_meta = crate::zhihu::html_escape(&meta_line);
        let esc_repo = crate::zhihu::html_escape(&repo_path);
        let content_html = format!(
            "<p><strong><a href=\"{repo_url}\">{esc_repo}</a></strong></p>{}{}<p><a href=\"{repo_url}\">在 GitHub 查看仓库 →</a></p>",
            if esc_desc.is_empty() {
                String::new()
            } else {
                format!("<p>{esc_desc}</p>")
            },
            if esc_meta.is_empty() {
                String::new()
            } else {
                format!("<p>{esc_meta}</p>")
            }
        );

        let mut labels = vec!["GitHub Trending".to_string()];
        if let Some(ref l) = lang {
            labels.push(l.clone());
        }
        let meta = SocialPostMeta {
            platform: "github".to_string(),
            author: owner.clone(),
            handle: repo_path.clone(),
            avatar: Some(format!("https://github.com/{owner}.png")),
            images: Vec::new(),
            video: None,
            quoted: None,
            link_card: Some(SocialLinkCard {
                url: repo_url.clone(),
                title: repo_path.clone(),
                description: desc.clone(),
                domain: "github.com".to_string(),
                thumb: None,
            }),
            links: Vec::new(),
            repost_by: None,
            likes: 0,
            reposts: 0,
            replies: 0,
            is_repost: false,
            truncated: false,
            longtext_checked: false,
            hn: None,
        };

        out.push(RssArticle {
            id: format!("social:gh-trend:{}:{}", sha256_short(feed_id), sha256_short(&repo_path)),
            source_id: feed_id.to_string(),
            source_name: source_name.to_string(),
            origin: "social".to_string(),
            title,
            title_zh: None,
            summary,
            link: repo_url,
            image: None,
            audio_url: None,
            video_url: None,
            published: Some(now_rfc.clone()),
            published_ts: now_ts - (idx as i64 * 60),
            content_html: Some(content_html),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels,
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        });
    }
    out
}

async fn fetch_github_trending(
    state: &SipState,
    feed_id: &str,
    language: Option<&str>,
    since: &str,
) -> Result<SocialFetchOutcome> {
    let target = SocialTarget::GitHubTrending {
        language: language.map(|s| s.to_string()),
        since: since.to_string(),
    };
    let site_url = target.canonical_url();
    let title = target.handle_label();
    let resp = state
        .http()
        .get(&site_url)
        .header(
            "User-Agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15",
        )
        .header("Accept", "text/html,application/xhtml+xml")
        .send()
        .await
        .map_err(|e| anyhow!("拉取 GitHub Trending 失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!(
            "拉取 GitHub Trending 失败：HTTP {}",
            resp.status().as_u16()
        ));
    }
    let html = resp
        .text()
        .await
        .map_err(|e| anyhow!("读取 GitHub Trending 页面失败：{e}"))?;
    let articles = parse_github_trending_html(&html, feed_id, &title, since);
    if articles.is_empty() {
        return Err(anyhow!("未解析到 GitHub Trending 热门项目，请稍后重试"));
    }
    Ok(SocialFetchOutcome {
        title,
        avatar: Some("https://github.githubassets.com/favicons/favicon.png".to_string()),
        site_url: Some(site_url),
        articles,
        fetch_mode: "github_trending",
        notice: None,
    })
}

async fn fetch_reddit_feed(
    state: &SipState,
    feed_id: &str,
    kind: &str,
    name: &str,
) -> Result<SocialFetchOutcome> {
    let (handle, site_url, oauth_url, json_url, direct_rss) = if kind == "user" {
        (
            format!("u/{name}"),
            format!("https://www.reddit.com/user/{name}"),
            format!("https://oauth.reddit.com/user/{name}/submitted.json?limit=25&raw_json=1"),
            format!("https://www.reddit.com/user/{name}/submitted.json?limit=25&raw_json=1"),
            format!("https://www.reddit.com/user/{name}/.rss?limit=25"),
        )
    } else {
        (
            format!("r/{name}"),
            format!("https://www.reddit.com/r/{name}"),
            format!("https://oauth.reddit.com/r/{name}/hot.json?limit=25&raw_json=1"),
            format!("https://www.reddit.com/r/{name}/hot.json?limit=25&raw_json=1"),
            format!("https://www.reddit.com/r/{name}/.rss?limit=25"),
        )
    };

    let cookie = get_secret(state, KEY_REDDIT_COOKIE);
    let mut last_status: u16 = 0;

    // Track 1 (Primary): Authenticated Bearer token_v2 against official oauth.reddit.com JSON API
    if cookie.is_some() {
        match reddit_oauth_get_json(state, &oauth_url).await {
            Ok(listing) => {
                let arts = parse_reddit_listing_json(feed_id, &handle, &listing);
                if !arts.is_empty() {
                    return Ok(SocialFetchOutcome {
                        title: handle.clone(),
                        avatar: None,
                        site_url: Some(site_url),
                        articles: arts,
                        fetch_mode: "reddit_oauth",
                        notice: None,
                    });
                }
            }
            Err((code, _)) if code > 0 => {
                last_status = code;
            }
            Err(_) => {}
        }
    }

    // Track 2: Authenticated Cookie direct Reddit JSON API
    if let Some(ref c) = cookie {
        if let Ok(resp) = state
            .http()
            .get(&json_url)
            .header("User-Agent", DESKTOP_UA)
            .header("Accept", "application/json, text/plain, */*")
            .header("Referer", "https://www.reddit.com/")
            .header("Cookie", c.as_str())
            .send()
            .await
        {
            if last_status == 0 {
                last_status = resp.status().as_u16();
            }
            if resp.status().is_success() {
                if let Ok(listing) = resp.json::<Value>().await {
                    let arts = parse_reddit_listing_json(feed_id, &handle, &listing);
                    if !arts.is_empty() {
                        return Ok(SocialFetchOutcome {
                            title: handle.clone(),
                            avatar: None,
                            site_url: Some(site_url),
                            articles: arts,
                            fetch_mode: "reddit_json",
                            notice: None,
                        });
                    }
                }
            }
        }

        // Track 3: Offscreen WKWebView same-origin JSON fallback (bypasses TLS fingerprint blocks on macOS)
        if let Some(listing) = fetch_reddit_listing_via_wkwebview(&json_url).await {
            let arts = parse_reddit_listing_json(feed_id, &handle, &listing);
            if !arts.is_empty() {
                return Ok(SocialFetchOutcome {
                    title: handle.clone(),
                    avatar: None,
                    site_url: Some(site_url),
                    articles: arts,
                    fetch_mode: "reddit_wk",
                    notice: None,
                });
            }
        }
    }

    // Track 4: Fallback to .rss (with Cookie if available)
    let mut req = state
        .http()
        .get(&direct_rss)
        .header("User-Agent", DESKTOP_UA)
        .header("Accept", "application/rss+xml, application/atom+xml, application/xml, text/xml");
    if let Some(ref c) = cookie {
        req = req.header("Cookie", c.as_str());
    }
    if let Ok(resp) = req.send().await {
        let status = resp.status();
        if last_status == 0 {
            last_status = status.as_u16();
        }
        if status.is_success() {
            if let Ok(xml) = resp.text().await {
                if let Ok((title, site, arts)) = parse_feed_xml(feed_id, &direct_rss, &handle, &xml)
                {
                    if !arts.is_empty() && title != "Not Found" {
                        return Ok(SocialFetchOutcome {
                            title,
                            avatar: None,
                            site_url: site.or(Some(site_url)),
                            articles: arts,
                            fetch_mode: "reddit_rss",
                            notice: None,
                        });
                    }
                }
            }
        }
    }

    if crate::everyinfra::is_configured(state) {
        match crate::everyinfra::fetch_reddit_posts_feed(state, feed_id, kind, name).await {
            Ok((title, av, site, arts)) if !arts.is_empty() => {
                return Ok(SocialFetchOutcome {
                    title,
                    avatar: av,
                    site_url: site.or(Some(site_url)),
                    articles: arts,
                    fetch_mode: "everyinfra",
                    notice: None,
                });
            }
            Ok(_) => {}
            Err(e) => {
                return Err(anyhow!(
                    "Reddit 直连受限（HTTP {last_status}），EveryInfra 兜底也失败：{e}"
                ));
            }
        }
    }

    if cookie.is_some() {
        Err(anyhow!(
            "Reddit 登录态可能已过期或访问受限（HTTP {}）。请重新点击「登录 Reddit」刷新登录状态后重试，或配置 EveryInfra API Key。",
            last_status
        ))
    } else {
        Err(anyhow!(
            "Reddit 已停用公开免登录接口（HTTP {}）。请点击「登录 Reddit」一键登录后直连，或配置 EveryInfra API Key。",
            last_status
        ))
    }
}

async fn fetch_hackernews(
    state: &SipState,
    feed_id: &str,
    kind: &str,
) -> Result<(String, Option<String>, String, Vec<RssArticle>, String)> {
    crate::hn::fetch_hn_topic_stories(state, feed_id, kind).await
}

async fn fetch_by_target(
    state: &SipState,
    feed_id: &str,
    target: &SocialTarget,
    bypass_cooldown: bool,
) -> Result<SocialFetchOutcome> {
    match target {
        SocialTarget::WeiboUid { uid } => {
            let (name, av, site, arts) = fetch_weibo_user(state, feed_id, uid).await?;
            Ok(SocialFetchOutcome {
                title: name,
                avatar: av,
                site_url: Some(site),
                articles: arts,
                fetch_mode: "weibo_direct",
                notice: None,
            })
        }
        SocialTarget::WeiboName { name } => {
            let uid = crate::weibo::resolve_weibo_name_to_uid(state, name).await?;
            let (uname, av, site, arts) = fetch_weibo_user(state, feed_id, &uid).await?;
            Ok(SocialFetchOutcome {
                title: uname,
                avatar: av,
                site_url: Some(site),
                articles: arts,
                fetch_mode: "weibo_direct",
                notice: None,
            })
        }
        SocialTarget::WeiboSuperTopic { container_id } => {
            let (title, av, site, arts) =
                crate::weibo::fetch_weibo_supertopic(state, feed_id, container_id).await?;
            Ok(SocialFetchOutcome {
                title,
                avatar: av,
                site_url: Some(site),
                articles: arts,
                fetch_mode: "weibo_supertopic",
                notice: None,
            })
        }
        SocialTarget::X { handle } => {
            fetch_x_user(state, feed_id, handle, bypass_cooldown).await
        }
        SocialTarget::Bluesky { handle } => {
            let (name, av, site, arts) = fetch_bluesky_user(state, feed_id, handle).await?;
            Ok(SocialFetchOutcome {
                title: name,
                avatar: av,
                site_url: Some(site),
                articles: arts,
                fetch_mode: "bluesky_public",
                notice: None,
            })
        }
        SocialTarget::Jike { id } => {
            let (name, av, site, arts) = fetch_jike_user(state, feed_id, id).await?;
            Ok(SocialFetchOutcome {
                title: name,
                avatar: av,
                site_url: Some(site),
                articles: arts,
                fetch_mode: "jike_direct",
                notice: None,
            })
        }
        SocialTarget::JikeTopic { id } => {
            let (name, av, site, arts) = fetch_jike_topic(state, feed_id, id).await?;
            Ok(SocialFetchOutcome {
                title: name,
                avatar: av,
                site_url: Some(site),
                articles: arts,
                fetch_mode: "jike_topic",
                notice: None,
            })
        }
        SocialTarget::ZhihuPeople { token } => {
            match crate::zhihu::fetch_zhihu_person(state, feed_id, token).await {
                Ok((name, av, site, arts)) => Ok(SocialFetchOutcome {
                    title: name,
                    avatar: av,
                    site_url: Some(site),
                    articles: arts,
                    fetch_mode: "zhihu_direct",
                    notice: None,
                }),
                Err(e) if crate::everyinfra::is_configured(state) => {
                    let (name, av, site, arts) =
                        crate::everyinfra::fetch_zhihu_user_posts(state, feed_id, token).await?;
                    Ok(SocialFetchOutcome {
                        title: name,
                        avatar: av,
                        site_url: site,
                        articles: arts,
                        fetch_mode: "everyinfra",
                        notice: Some(format!("知乎直连受限（{e}），已通过 EveryInfra 拉取。")),
                    })
                }
                Err(e) => Err(e),
            }
        }
        SocialTarget::ZhihuColumn { id } => {
            match crate::zhihu::fetch_zhihu_column(state, feed_id, id).await {
                Ok((name, av, site, arts)) => Ok(SocialFetchOutcome {
                    title: name,
                    avatar: av,
                    site_url: Some(site),
                    articles: arts,
                    fetch_mode: "zhihu_direct",
                    notice: None,
                }),
                Err(e) if crate::everyinfra::is_configured(state) => {
                    let (name, av, site, arts) =
                        crate::everyinfra::fetch_zhihu_column_posts(state, feed_id, id).await?;
                    Ok(SocialFetchOutcome {
                        title: name,
                        avatar: av,
                        site_url: site,
                        articles: arts,
                        fetch_mode: "everyinfra",
                        notice: Some(format!("知乎专栏直连受限（{e}），已通过 EveryInfra 拉取。")),
                    })
                }
                Err(e) => Err(e),
            }
        }
        SocialTarget::RedditSub { sub } => fetch_reddit_feed(state, feed_id, "sub", sub).await,
        SocialTarget::RedditUser { user } => fetch_reddit_feed(state, feed_id, "user", user).await,
        SocialTarget::GitHubRepo { owner, repo } => {
            let rel_url = format!("https://github.com/{owner}/{repo}/releases.atom");
            let commit_url = format!("https://github.com/{owner}/{repo}/commits.atom");
            let (title, site, arts) = match fetch_social_rss_xml(
                state,
                feed_id,
                &rel_url,
                "github",
                &format!("{owner}/{repo}"),
                None,
            )
            .await
            {
                Ok((_, site, arts)) if !arts.is_empty() => (format!("{owner}/{repo}"), site, arts),
                _ => {
                    let (_, site, arts) = fetch_social_rss_xml(
                        state,
                        feed_id,
                        &commit_url,
                        "github",
                        &format!("{owner}/{repo}"),
                        None,
                    )
                    .await?;
                    (format!("{owner}/{repo}"), site, arts)
                }
            };
            Ok(SocialFetchOutcome {
                title,
                avatar: Some(format!("https://github.com/{owner}.png")),
                site_url: site.or_else(|| Some(format!("https://github.com/{owner}/{repo}"))),
                articles: arts,
                fetch_mode: "github_atom",
                notice: None,
            })
        }
        SocialTarget::GitHubUser { user } => {
            let url = format!("https://github.com/{user}.atom");
            let (_, site, arts) = fetch_social_rss_xml(
                state,
                feed_id,
                &url,
                "github",
                &format!("@{user}"),
                Some(format!("https://github.com/{user}.png")),
            )
            .await?;
            Ok(SocialFetchOutcome {
                title: user.clone(),
                avatar: Some(format!("https://github.com/{user}.png")),
                site_url: site.or_else(|| Some(format!("https://github.com/{user}"))),
                articles: arts,
                fetch_mode: "github_atom",
                notice: None,
            })
        }
        SocialTarget::GitHubTrending { language, since } => {
            fetch_github_trending(state, feed_id, language.as_deref(), since).await
        }
        SocialTarget::HackerNews { kind } => {
            let (title, av, site, arts, source_mode) = fetch_hackernews(state, feed_id, kind).await?;
            Ok(SocialFetchOutcome {
                title,
                avatar: av,
                site_url: Some(site),
                articles: arts,
                fetch_mode: if source_mode == "cloud" { "hn_qiaomu_cloud" } else { "hn_local" },
                notice: None,
            })
        }
        SocialTarget::V2ex { target: t } => {
            let url = if t == "hot" || t == "index" {
                "https://www.v2ex.com/index.xml".to_string()
            } else if let Some(u) = t.strip_prefix("member:") {
                format!("https://www.v2ex.com/feed/member/{u}.xml")
            } else {
                format!("https://www.v2ex.com/feed/{t}.xml")
            };
            let (title, site, arts) =
                fetch_social_rss_xml(state, feed_id, &url, "v2ex", &target.handle_label(), None)
                    .await?;
            Ok(SocialFetchOutcome {
                title,
                avatar: None,
                site_url: site,
                articles: arts,
                fetch_mode: "v2ex_rss",
                notice: None,
            })
        }
        SocialTarget::Substack { host } => {
            let url = format!("https://{host}/feed");
            let (title, site, arts) =
                fetch_social_rss_xml(state, feed_id, &url, "substack", host, None).await?;
            Ok(SocialFetchOutcome {
                title,
                avatar: None,
                site_url: site.or_else(|| Some(format!("https://{host}"))),
                articles: arts,
                fetch_mode: "substack_rss",
                notice: None,
            })
        }
        SocialTarget::XiaohongshuUser { id } => {
            if get_secret(state, KEY_XHS_COOKIE).is_none() && crate::everyinfra::is_configured(state) {
                let (name, av, site, arts) =
                    crate::everyinfra::fetch_xiaohongshu_user_posts(state, feed_id, id).await?;
                return Ok(SocialFetchOutcome {
                    title: name,
                    avatar: av,
                    site_url: site,
                    articles: arts,
                    fetch_mode: "everyinfra",
                    notice: None,
                });
            }
            match crate::xiaohongshu::fetch_xiaohongshu_user(state, feed_id, id).await {
                Ok(out) => Ok(out),
                Err(e) if crate::everyinfra::is_configured(state) => {
                    let (name, av, site, arts) =
                        crate::everyinfra::fetch_xiaohongshu_user_posts(state, feed_id, id).await?;
                    Ok(SocialFetchOutcome {
                        title: name,
                        avatar: av,
                        site_url: site,
                        articles: arts,
                        fetch_mode: "everyinfra",
                        notice: Some(format!("小红书直连受限（{e}），已通过 EveryInfra 拉取。")),
                    })
                }
                Err(e) => Err(e),
            }
        }
        SocialTarget::ThreadsUser { handle } => {
            let h = handle.trim_start_matches('@');
            if crate::everyinfra::is_configured(state) {
                let (name, av, site, arts) =
                    crate::everyinfra::fetch_threads_user(state, feed_id, h).await?;
                Ok(SocialFetchOutcome {
                    title: name,
                    avatar: av,
                    site_url: site,
                    articles: arts,
                    fetch_mode: "everyinfra",
                    notice: None,
                })
            } else {
                Err(anyhow!(
                    "Threads 主页（@{h}）暂不支持免登录直连拉取，请在「设置 › 社交平台 › EveryInfra」配置 API Key 后订阅。"
                ))
            }
        }
        SocialTarget::TelegramChannel { username } => {
            let u = username.trim_start_matches('@');
            if crate::everyinfra::is_configured(state) {
                let (name, av, site, arts) =
                    crate::everyinfra::fetch_telegram_channel(state, feed_id, u).await?;
                Ok(SocialFetchOutcome {
                    title: name,
                    avatar: av,
                    site_url: site,
                    articles: arts,
                    fetch_mode: "everyinfra",
                    notice: None,
                })
            } else {
                Err(anyhow!(
                    "订阅 Telegram 频道（@{u}）请在「设置 › 社交平台 › EveryInfra」配置 API Key。"
                ))
            }
        }
        SocialTarget::MediumUser { username } => {
            let u = username.trim_start_matches('@');
            let rss_url = format!("https://medium.com/feed/@{u}");
            match fetch_social_rss_xml(state, feed_id, &rss_url, "medium", &format!("@{u}"), None).await {
                Ok((title, site, arts)) if !arts.is_empty() => Ok(SocialFetchOutcome {
                    title,
                    avatar: None,
                    site_url: site.or_else(|| Some(format!("https://medium.com/@{u}"))),
                    articles: arts,
                    fetch_mode: "medium_rss",
                    notice: None,
                }),
                _ if crate::everyinfra::is_configured(state) => {
                    let (name, av, site, arts) =
                        crate::everyinfra::fetch_medium_user(state, feed_id, u).await?;
                    Ok(SocialFetchOutcome {
                        title: name,
                        avatar: av,
                        site_url: site,
                        articles: arts,
                        fetch_mode: "everyinfra",
                        notice: None,
                    })
                }
                Ok((title, site, arts)) => Ok(SocialFetchOutcome {
                    title,
                    avatar: None,
                    site_url: site.or_else(|| Some(format!("https://medium.com/@{u}"))),
                    articles: arts,
                    fetch_mode: "medium_rss",
                    notice: None,
                }),
                Err(e) => Err(anyhow!(
                    "Medium RSS 拉取失败（{e}），也可在「设置 › 社交平台 › EveryInfra」配置 API Key 后重试。"
                )),
            }
        }
        SocialTarget::GoogleNewsTopic { keyword } => {
            if crate::everyinfra::is_configured(state) {
                let (name, av, site, arts) =
                    crate::everyinfra::fetch_google_news_topic(state, feed_id, keyword).await?;
                Ok(SocialFetchOutcome {
                    title: name,
                    avatar: av,
                    site_url: site,
                    articles: arts,
                    fetch_mode: "everyinfra",
                    notice: None,
                })
            } else {
                Err(anyhow!(
                    "订阅 Google News 主题请在「设置 › 社交平台 › EveryInfra」配置 API Key。"
                ))
            }
        }
        SocialTarget::BilibiliUser { uid } => {
            Err(anyhow!(
                "B 站 UP 主（UID {uid}）请直接通过「音视频」频道原生直连订阅视频更新，无需 RSSHub。"
            ))
        }
        SocialTarget::DirectFeed {
            url,
            platform,
            handle,
        } => {
            if platform == "mastodon" {
                if let Ok(parsed) = reqwest::Url::parse(url) {
                    if let Some(host) = parsed.host_str() {
                        let first_seg = parsed
                            .path_segments()
                            .and_then(|mut s| s.next())
                            .unwrap_or("");
                        if let Some(u) = first_seg.strip_prefix('@') {
                            let clean_u = u.trim_end_matches(".rss");
                            if !clean_u.is_empty() {
                                let (title, av, site, arts) =
                                    fetch_mastodon_user(state, feed_id, host, clean_u).await?;
                                return Ok(SocialFetchOutcome {
                                    title,
                                    avatar: av,
                                    site_url: Some(site),
                                    articles: arts,
                                    fetch_mode: "mastodon_api",
                                    notice: None,
                                });
                            }
                        }
                    }
                }
            }
            let (title, site, arts) =
                fetch_social_rss_xml(state, feed_id, url, platform, handle, None).await?;
            Ok(SocialFetchOutcome {
                title,
                avatar: None,
                site_url: site,
                articles: arts,
                fetch_mode: "direct_feed",
                notice: None,
            })
        }
    }
}

pub async fn preview_social(state: &SipState, input: &str, custom_title: Option<&str>) -> Result<Value> {
    let clean_in = normalize_pasted_url(input);
    let Some(target) = resolve_social_target(&clean_in) else {
        if is_single_post_url(&clean_in) {
            let clipped = clip_single_url(state, &clean_in).await?;
            let article_val = clipped.get("article").cloned().unwrap_or(Value::Null);
            let platform = clipped.get("platform").and_then(Value::as_str).unwrap_or("web");
            let author_name = clipped
                .get("authorName")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| article_val.get("sourceName").and_then(Value::as_str))
                .unwrap_or("单篇精读")
                .to_string();
            let feed_url = clipped
                .get("authorFeedUrl")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&clean_in)
                .to_string();
            let avatar = article_val
                .get("socialMetaJson")
                .and_then(Value::as_str)
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .and_then(|m| m.get("avatar").and_then(Value::as_str).map(String::from));
            let title = custom_title
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .unwrap_or(author_name);
            return Ok(json!({
                "feedUrl": feed_url,
                "title": title,
                "platform": platform,
                "handle": article_val
                    .get("socialMetaJson")
                    .and_then(Value::as_str)
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .and_then(|m| m.get("handle").and_then(Value::as_str).map(String::from))
                    .unwrap_or_else(|| domain_from_url(&clean_in)),
                "avatar": avatar,
                "siteUrl": clean_in,
                "fetchMode": "single_post",
                "notice": Value::Null,
                "articles": [article_val],
            }));
        }
        if clean_in.starts_with("http://") || clean_in.starts_with("https://") {
            if let Ok((feed_url, title, site_url, mut arts)) =
                crate::rss_api::preview_rss_feed(state, &clean_in, custom_title).await
            {
                arts.truncate(25);
                return Ok(json!({
                    "feedUrl": feed_url,
                    "title": title,
                    "platform": "web",
                    "handle": domain_from_url(&clean_in),
                    "avatar": Value::Null,
                    "siteUrl": site_url,
                    "fetchMode": "rss_autodiscover",
                    "notice": Value::Null,
                    "articles": arts,
                }));
            }
        }
        return Err(anyhow!("无法识别的动态链接或路由：{input}"));
    };
    // 部分平台用订阅源编号生成文章编号。解析后再隔离预览，收藏才会跟随同篇文章进入订阅。
    let (canonical, feed_id) = target.feed_identity();
    let mut outcome = fetch_by_target(state, &feed_id, &target, false).await?;
    outcome.articles.truncate(25);
    state.rss_read().prepare_social_preview(&feed_id, &mut outcome.articles)?;
    state.cache_preview_articles(&outcome.articles);
    let final_title = custom_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or(outcome.title);
    Ok(json!({
        "feedUrl": canonical,
        "title": final_title,
        "platform": target.platform(),
        "handle": target.handle_label(),
        "avatar": outcome.avatar,
        "siteUrl": outcome.site_url,
        "fetchMode": outcome.fetch_mode,
        "notice": outcome.notice,
        "articles": outcome.articles,
    }))
}

pub async fn subscribe_social(
    state: &SipState,
    input: &str,
    custom_title: Option<&str>,
    group_name: Option<&str>,
) -> Result<(PersonalFeed, usize)> {
    let clean_in = normalize_pasted_url(input);
    let Some(target) = resolve_social_target(&clean_in) else {
        if clean_in.starts_with("http://")
            || clean_in.starts_with("https://")
            || crate::wechat_mp::is_wechat_mp_feed_url(&clean_in)
            || clean_in.to_ascii_lowercase().starts_with("wechat-name://")
        {
            return crate::rss_api::subscribe_personal_feed(
                state,
                &clean_in,
                custom_title,
                group_name,
            )
            .await;
        }
        return Err(anyhow!("请输入 X / 微博 / Bluesky / 即刻 / 知乎 / Reddit 主页链接或标准 RSS 地址"));
    };
    let (canonical, feed_id) = target.feed_identity();
    let outcome = fetch_by_target(state, &feed_id, &target, false).await?;
    let final_title = custom_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or(outcome.title);
    let now = chrono::Utc::now().timestamp_millis();
    let feed = PersonalFeed {
        id: feed_id,
        title: final_title,
        url: canonical,
        group_name: group_name.unwrap_or("").trim().to_string(),
        site_url: outcome.site_url,
        updated_at: now,
        last_error: None,
        unread_count: outcome.articles.len() as i64,
        feed_kind: "social".to_string(),
        platform: target.platform().to_string(),
        handle: target.handle_label(),
        avatar_url: outcome.avatar,
        created_at: now,
        article_count: outcome.articles.len() as i64,
        latest_published_ts: outcome.articles.iter().map(|a| a.published_ts).max().unwrap_or(0),
    };
    let count = outcome.articles.len();
    {
        let mut db = state.rss_db.lock();
        db.upsert_personal_feed(&feed)?;
        db.upsert_articles(&outcome.articles)?;
    }
    Ok((feed, count))
}

pub async fn refresh_social_feed(state: &SipState, feed: &PersonalFeed) -> Result<(usize, usize)> {
    if crate::wechat_mp::is_wechat_mp_feed_url(&feed.url) {
        return crate::wechat_mp::refresh_wechat_feed(state, feed).await;
    }
    let target = resolve_social_target(&feed.url)
        .ok_or_else(|| anyhow!("无法解析动态订阅地址：{}", feed.url))?;
    match fetch_by_target(state, &feed.id, &target, false).await {
        Ok(outcome) => {
            let count = outcome.articles.len();
            let mut updated = feed.clone();
            if updated.title.trim().is_empty()
                || (updated.title.trim().starts_with('@') && !outcome.title.trim().starts_with('@'))
            {
                updated.title = outcome.title;
            }
            if outcome.avatar.is_some() {
                updated.avatar_url = outcome.avatar;
            }
            if outcome.site_url.is_some() {
                updated.site_url = outcome.site_url;
            }
            updated.updated_at = chrono::Utc::now().timestamp_millis();
            updated.last_error = None;
            let mut db = state.rss_db.lock();
            db.upsert_personal_feed(&updated)?;
            let added = db.upsert_articles(&outcome.articles)?;
            Ok((count, added))
        }
        Err(e) => {
            let msg = e.to_string();
            let _ = state.rss_db.lock().set_personal_feed_error(&feed.id, Some(&msg));
            Err(e)
        }
    }
}

pub async fn refresh_all_social_feeds(state: &SipState) -> Result<(usize, usize, usize)> {
    let feeds: Vec<PersonalFeed> = state
        .rss_db
        .lock()
        .list_personal_feeds()?
        .into_iter()
        .filter(|f| f.feed_kind == "social")
        .collect();
    let mut ok = 0usize;
    let mut total = 0usize;
    let mut total_added = 0usize;
    let now_ms = chrono::Utc::now().timestamp_millis();
    for feed in feeds {
        if feed.platform == "xiaohongshu"
            && ((!crate::everyinfra::is_configured(state)
                && crate::xiaohongshu::is_xhs_circuit_open().is_some())
                || now_ms - feed.updated_at < 30 * 60 * 1000)
        {
            continue;
        }
        if let Ok((n, added)) = refresh_social_feed(state, &feed).await {
            ok += 1;
            total += n;
            total_added += added;
        }
    }
    Ok((ok, total, total_added))
}

pub fn social_picks() -> Vec<SocialSearchPerson> {
    crate::social_discover::curated_social_picks()
}

fn known_readwise_x_profile(handle_low: &str) -> Option<(&'static str, &'static str)> {
    Some(match handle_low {
        "sahilbloom" => ("Sahil Bloom", "Curiosity Chronicle 主理人，商业洞察、心智模型与长期复利方法论。"),
        "dickiebush" => ("Dickie Bush", "Ship 30 for 30 联合创始人，数字写作与个人成长长推。"),
        "justinsaas" | "thejustinwelsh" => ("Justin Welsh", "Solo 创业者导师，一人公司架构与内容变现体系。"),
        "shaneaparrish" | "farnamstreet" => ("Shane Parrish (Farnam Street)", "清晰思考、心智模型与长期决策阅读札记。"),
        "iammarkmanson" | "markmanson" => ("Mark Manson", "《The Subtle Art of Not Giving a F*ck》作者，反直觉自我成长观察。"),
        "_alexbrogan" | "alexbrogan" => ("Alex Brogan", "Faster Than Normal 作者，心理偏误、决策模型与人物传记笔记。"),
        "david_perell" => ("David Perell", "Write of Passage 创始人，写作思考、阅读札记与文化观察。"),
        "dotey" => ("宝玉", "高质量中文 AI 译介、大模型论文与工程实践长推。"),
        "alexandbooks_" => ("Alex & Books", "书评与精读博主，经典非虚构书籍核心笔记整理。"),
        "matt_gray_" => ("Matt Gray", "Founder OS 创始人，创始人系统化运营与增长手册。"),
        "shreyas" => ("Shreyas Doshi", "前 Stripe/Twitter 产品负责人，硅谷经典产品思维框架与组织洞察。"),
        "aliabdaal" => ("Ali Abdaal", "《Feel-Good Productivity》作者，高效学习、生产力与创作体系。"),
        "gregisenberg" => ("Greg Isenberg", "AI 时代社区驱动型 SaaS 与独立创业点子拆解。"),
        "systemsunday" => ("Ben Meer", "System Sunday 作者，生活操作系统与习惯养成清单。"),
        "nicolascole77" => ("Nicolas Cole", "《The Art and Business of Online Writing》作者，数字写作框架。"),
        "codie_sanchez" => ("Codie Sanchez", "逆向思维商业并购与现金流生意观察。"),
        "brianferoldi" => ("Brian Feroldi", "公司基本面、护城河与长期投资可视化拆解。"),
        "fortelabs" => ("Tiago Forte", "《打造第二大脑》作者，PARA 笔记法与个人知识管理。"),
        "culturaltutor" => ("The Cultural Tutor", "历史、建筑、艺术与古典文化深度图文长推。"),
        "george__mack" => ("George Mack", "高密度认知框架、高执行力（High Agency）与商业启发。"),
        "svpino" => ("Santiago", "一线机器学习工程师，实用 AI / ML 工程教程与避坑。"),
        "emollick" => ("Ethan Mollick", "沃顿教授，《Co-Intelligence》作者，真实场景 AI 评测。"),
        "op7418" => ("歸藏 (Guizang)", "AI 设计工具、视觉生成与前沿产品实测长推。"),
        "trungtphan" => ("Trung Phan", "商业史、科技巨擘趣闻与跨行业深度长推。"),
        "naval" => ("Naval Ravikant", "AngelList 联合创始人，财富杠杆、判断力与理性思考。"),
        "julian" => ("Julian Shapiro", "创业写作与消费级增长手册作者。"),
        "visakanv" => ("Visakan Veerasamy", "互联网沉思者，社交连接、自我剖析与长期写作笔记。"),
        "thedankoe" => ("Dan Koe", "一人企业、深度聚焦与当代创作者经济思考。"),
        "rowancheung" => ("Rowan Cheung", "The Rundown AI 创始人，每日全球 AI 动态汇总。"),
        "balajis" => ("Balaji Srinivasan", "《网络国家》作者，科技演化、密码学与地缘趋势。"),
        "wes_kao" => ("Wes Kao", "Maven 联合创始人，高质量表达、管理沟通与课程设计。"),
        "paulg" => ("Paul Graham", "Y Combinator 联合创始人，创业与独立思考随笔。"),
        "jamesclear" => ("James Clear", "《原子习惯》作者，习惯养成与微习惯行为设计。"),
        "alexhormozi" => ("Alex Hormozi", "《$100M Offers》作者，商业定价与增长实战。"),
        "ryanholiday" => ("Ryan Holiday", "当代斯多葛哲学作家，日常反思与历史人物笔记。"),
        "tferriss" => ("Tim Ferriss", "《每周工作4小时》作者，世界级跨界人物访谈精选。"),
        "levelsio" => ("Pieter Levels", "独立开发者代表，公开透明分享 AI 产品与营收增长。"),
        "karpathy" => ("Andrej Karpathy", "Eureka Labs 创始人，大模型第一性原理科普与代码实践。"),
        "adammgrant" => ("Adam Grant", "沃顿组织心理学教授，《Think Again》作者。"),
        "founderspodcast" => ("Founders Podcast", "David Senra 精读数百本创业家与历史巨擘传记摘要。"),
        "robertgreene" => ("Robert Greene", "《权力的48条法则》等畅销书作者，人性与战略洞察。"),
        "vista8" => ("向阳乔木", "AI 产品深度实测、独立开发与创作方法论。"),
        _ => return None,
    })
}

fn normalize_readwise_x_handle(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('@');
    let low = trimmed.to_ascii_lowercase();
    match low.as_str() {
        "" | "orangebook_" | "raaveee1" => None,
        "shaneaparrish" => Some("farnamstreet".to_string()),
        "iammarkmanson" => Some("MarkManson".to_string()),
        "_alexbrogan" => Some("alexbrogan".to_string()),
        "justinsaas" => Some("thejustinwelsh".to_string()),
        _ => Some(trimmed.to_string()),
    }
}

fn format_readwise_saves(saves: u64) -> String {
    if saves >= 10_000 {
        format!("{:.1}万 次 Readwise 收藏", saves as f64 / 10_000.0)
    } else {
        format!("{saves} 次 Readwise 收藏")
    }
}

pub(crate) fn parse_readwise_leaderboard_html(html: &str, mode: &str) -> Vec<SocialSearchPerson> {
    static ENTRY_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
            r#"(?is)<li[^>]*>\s*<a[^>]+href=["']https?://(?:twitter|x)\.com/@?([A-Za-z0-9_]{1,25})["'][^>]*>[^<]*</a>\s*\((\d+)\s*saves?\)"#,
        )
        .unwrap()
    });
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let kind_label = if mode == "tweets" { "单推榜" } else { "长推榜" };
    for cap in ENTRY_RE.captures_iter(html) {
        let Some(handle_m) = cap.get(1) else { continue };
        let Some(saves_m) = cap.get(2) else { continue };
        let Some(handle) = normalize_readwise_x_handle(handle_m.as_str()) else {
            continue;
        };
        let low = handle.to_ascii_lowercase();
        if !seen.insert(low.clone()) {
            continue;
        }
        let saves: u64 = saves_m.as_str().parse().unwrap_or(0);
        let rank = out.len() + 1;
        let known = known_readwise_x_profile(&low);
        let name = known.map(|(n, _)| n.to_string()).unwrap_or_else(|| format!("@{handle}"));
        let bio = known
            .map(|(_, b)| b.to_string())
            .unwrap_or_else(|| format!("Readwise 全球高被引 X {kind_label} 第 {rank} 位"));
        out.push(SocialSearchPerson {
            id: format!("readwise:{mode}:{handle}"),
            platform: "x".to_string(),
            name,
            handle: format!("@{handle}"),
            bio,
            avatar: None,
            followers: Some(format_readwise_saves(saves)),
            input_url: format!("https://x.com/{handle}"),
            category: format!("Readwise #{rank} · {kind_label}"),
            curated: true,
            subscribed: false,
        });
        if out.len() >= 250 {
            break;
        }
    }
    out
}

fn bundled_readwise_leaderboard(mode: &str) -> Vec<SocialSearchPerson> {
    let entries: &[(&str, u64)] = if mode == "tweets" {
        &[
            ("navalismhq", 16556), ("sahilbloom", 15904), ("dickiebush", 14456),
            ("naval", 13740), ("alexhormozi", 13376), ("jamesclear", 11892), ("david_perell", 11729),
            ("fortelabs", 11500), ("farnamstreet", 10866), ("elonmusk", 10293),
            ("paulg", 9749), ("kapilguptamd", 9568), ("ryanholiday", 9196), ("dotey", 8613),
            ("thedankoe", 8552), ("drgurner", 8407), ("gregisenberg", 7929), ("rainmaker1973", 7800),
            ("thejustinwelsh", 7438), ("MarkManson", 7089), ("emollick", 6802), ("shreyas", 6786),
            ("tferriss", 6476), ("adammgrant", 5703), ("levelsio", 5203), ("karpathy", 5018),
            ("balajis", 4910), ("founderspodcast", 4877), ("robertgreene", 4841),
        ]
    } else {
        &[
            ("sahilbloom", 23449), ("dickiebush", 14722), ("thejustinwelsh", 8686), ("david_perell", 7843),
            ("dotey", 7134), ("alexandbooks_", 6906), ("matt_gray_", 6629), ("shreyas", 6506),
            ("aliabdaal", 6466), ("alexbrogan", 6065), ("gregisenberg", 6013), ("systemsunday", 5718),
            ("theholisticpsyc", 5642), ("nicolascole77", 5571), ("blakeaburge", 5527), ("codie_sanchez", 5352),
            ("brianferoldi", 5241), ("fortelabs", 4814), ("heyeaslo", 4778), ("culturaltutor", 4691),
            ("fitfounder", 4645), ("prathkum", 4594), ("george__mack", 4519), ("sweatystartup", 4469),
            ("svpino", 4269), ("emollick", 4252), ("op7418", 4167), ("alexgarcia_atx", 4139),
            ("aaditsh", 4026), ("makadiaharsh", 4003), ("trungtphan", 3724), ("naval", 3591),
            ("julian", 3547), ("visakanv", 3390), ("thedankoe", 3300), ("rowancheung", 3200),
            ("balajis", 3100), ("wes_kao", 3000),
        ]
    };
    let kind_label = if mode == "tweets" { "单推榜" } else { "长推榜" };
    let mut out = Vec::new();
    for (raw_handle, saves) in entries {
        let Some(handle) = normalize_readwise_x_handle(raw_handle) else {
            continue;
        };
        let rank = out.len() + 1;
        let known = known_readwise_x_profile(&handle.to_ascii_lowercase());
        let name = known.map(|(n, _)| n.to_string()).unwrap_or_else(|| format!("@{handle}"));
        let bio = known
            .map(|(_, b)| b.to_string())
            .unwrap_or_else(|| format!("Readwise 全球高被引 X {kind_label} 第 {rank} 位"));
        out.push(SocialSearchPerson {
            id: format!("readwise:{mode}:{handle}"),
            platform: "x".to_string(),
            name,
            handle: format!("@{handle}"),
            bio,
            avatar: None,
            followers: Some(format_readwise_saves(*saves)),
            input_url: format!("https://x.com/{handle}"),
            category: format!("Readwise #{rank} · {kind_label}"),
            curated: true,
            subscribed: false,
        });
    }
    out
}

pub async fn list_readwise_leaderboard(
    state: &SipState,
    mode: &str,
    query: &str,
    limit: usize,
    refresh: bool,
) -> Result<Value> {
    static CACHE: Lazy<std::sync::Mutex<std::collections::HashMap<String, (std::time::Instant, Vec<SocialSearchPerson>)>>> =
        Lazy::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

    let norm_mode = if mode.eq_ignore_ascii_case("tweets") { "tweets" } else { "threads" };
    let source_url = if norm_mode == "tweets" {
        "https://readwise.io/twitter_leaderboard"
    } else {
        "https://readwise.io/twitter_leaderboard?threads"
    };

    let cached_valid = if !refresh {
        CACHE
            .lock()
            .ok()
            .and_then(|map| map.get(norm_mode).cloned())
            .filter(|(ts, list)| !list.is_empty() && ts.elapsed().as_secs() < 6 * 3600)
            .map(|(_, list)| list)
    } else {
        None
    };

    let mut catalog = if let Some(hit) = cached_valid {
        hit
    } else {
        let fetched = match state
            .http()
            .get(source_url)
            .header("User-Agent", DESKTOP_UA)
            .timeout(std::time::Duration::from_secs(7))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                let html = resp.text().await.unwrap_or_default();
                parse_readwise_leaderboard_html(&html, norm_mode)
            }
            _ => Vec::new(),
        };
        let resolved = if fetched.is_empty() {
            bundled_readwise_leaderboard(norm_mode)
        } else {
            fetched
        };
        if let Ok(mut map) = CACHE.lock() {
            map.insert(norm_mode.to_string(), (std::time::Instant::now(), resolved.clone()));
        }
        resolved
    };

    let mut subscribed_urls: std::collections::HashSet<String> = state
        .rss_db
        .lock()
        .list_personal_feeds()
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.url.trim().trim_end_matches('/').to_ascii_lowercase())
        .collect();
    for show in subcast_core::db::list_shows(&state.subcast.db.lock()).unwrap_or_default() {
        subscribed_urls.insert(show.feed_url.trim().trim_end_matches('/').to_ascii_lowercase());
    }

    for p in &mut catalog {
        p.subscribed = subscribed_urls.contains(&p.input_url.to_ascii_lowercase());
    }

    let catalog_total = catalog.len();
    let q_low = query.trim().to_lowercase();
    if !q_low.is_empty() {
        let terms: Vec<&str> = q_low.split_whitespace().collect();
        catalog.retain(|p| {
            let hay = format!("{} {} {} {}", p.name, p.handle, p.bio, p.category).to_lowercase();
            terms.iter().all(|t| hay.contains(t))
        });
    }

    let total = catalog.len();
    catalog.truncate(limit.clamp(1, 250));
    Ok(json!({
        "items": catalog,
        "total": total,
        "catalogTotal": catalog_total,
        "mode": norm_mode,
        "sourceUrl": source_url,
    }))
}

async fn search_x_live(state: &SipState, query: &str, max_items: usize) -> (Vec<SocialSearchPerson>, bool) {
    let cap = max_items.clamp(6, 25);
    let mut out: Vec<SocialSearchPerson> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let has_cookie = crate::x_client::has_x_cookie_configured(state);
    let api_key = get_secret(state, KEY_TWITTERAPI_KEY);
    let available = has_cookie || api_key.is_some();

    if has_cookie {
        if let Ok(users) = crate::x_client::search_x_users_via_cookie(state, query).await {
            for u in users {
                if u.possibly_sensitive
                    || crate::social_filter::is_nsfw_profile(&u.name, &u.screen_name, &u.bio)
                    || crate::social_filter::is_x_spam_burner_handle(
                        &u.screen_name,
                        u.verified,
                        u.has_real_bio,
                        u.followers,
                        query,
                    )
                {
                    continue;
                }
                let low = u.screen_name.to_ascii_lowercase();
                if !seen.insert(low) {
                    continue;
                }
                let followers = u.followers.map(|n| {
                    if n >= 10_000 {
                        format!("{:.1}万 关注", n as f64 / 10_000.0)
                    } else {
                        format!("{n} 关注")
                    }
                });
                out.push(SocialSearchPerson {
                    id: format!("x:{}", u.screen_name),
                    platform: "x".to_string(),
                    name: u.name,
                    handle: format!("@{}", u.screen_name),
                    bio: u.bio,
                    avatar: u.avatar.map(|s| proxy_if_needed(state, &s)),
                    followers,
                    input_url: format!("https://x.com/{}", u.screen_name),
                    category: if u.verified {
                        "X 认证".to_string()
                    } else {
                        "X 搜索".to_string()
                    },
                    curated: false,
                    subscribed: false,
                });
            }
        }
    }

    if out.len() < cap.min(8) {
        if let Some(key) = api_key {
            let url = format!(
                "https://api.twitterapi.io/twitter/user/search?query={}",
                urlencoding::encode(query)
            );
            if let Ok(resp) = state.http().get(&url).header("X-API-Key", key).send().await {
                if resp.status().is_success() {
                    if let Ok(v) = resp.json::<Value>().await {
                        let users = v
                            .get("users")
                            .or_else(|| v.pointer("/data/users"))
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        for u in users.into_iter().take((cap * 2).min(30)) {
                            let Some(uname) = u.get("userName").or_else(|| u.get("screen_name")).and_then(Value::as_str) else {
                                continue;
                            };
                            let name = u.get("name").and_then(Value::as_str).unwrap_or(uname);
                            let bio = u.get("description").and_then(Value::as_str).unwrap_or("").to_string();
                            let verified = u
                                .get("isBlueVerified")
                                .and_then(Value::as_bool)
                                .or_else(|| u.get("verified").and_then(Value::as_bool))
                                .unwrap_or(false);
                            let followers_num = u.get("followers").and_then(Value::as_i64);
                            if crate::social_filter::is_x_user_sensitive(&u)
                                || crate::social_filter::is_nsfw_profile(name, uname, &bio)
                                || crate::social_filter::is_x_spam_burner_handle(
                                    uname,
                                    verified,
                                    !bio.trim().is_empty(),
                                    followers_num,
                                    query,
                                )
                            {
                                continue;
                            }
                            if !seen.insert(uname.to_ascii_lowercase()) {
                                continue;
                            }
                            let avatar = u
                                .get("profilePicture")
                                .or_else(|| u.get("profile_image_url_https"))
                                .and_then(Value::as_str)
                                .map(|s| proxy_if_needed(state, s));
                            let followers = followers_num.map(|n| {
                                if n >= 10_000 {
                                    format!("{:.1}万 关注", n as f64 / 10_000.0)
                                } else {
                                    format!("{n} 关注")
                                }
                            });
                            out.push(SocialSearchPerson {
                                id: format!("x:{uname}"),
                                platform: "x".to_string(),
                                name: name.to_string(),
                                handle: format!("@{uname}"),
                                bio,
                                avatar,
                                followers,
                                input_url: format!("https://x.com/{uname}"),
                                category: if verified {
                                    "X 认证".to_string()
                                } else {
                                    "X 搜索".to_string()
                                },
                                curated: false,
                                subscribed: false,
                            });
                            if out.len() >= cap {
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    (out, available)
}

pub(crate) fn bluesky_actor_matches_query(query: &str, name: &str, handle: &str, bio: &str) -> bool {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return true;
    }
    let has_cjk = trimmed.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c));
    if !has_cjk || trimmed.chars().count() < 2 {
        return true;
    }
    let hay = format!("{name} {handle} {bio}").to_lowercase();
    let q_low = trimmed.to_lowercase();
    let terms: Vec<&str> = q_low.split_whitespace().collect();
    if terms.len() > 1 {
        terms.iter().all(|t| hay.contains(t))
    } else {
        hay.contains(&q_low)
    }
}

async fn search_bluesky_live(state: &SipState, query: &str, max_items: usize) -> Vec<SocialSearchPerson> {
    let cap = max_items.clamp(6, 25);
    let fetch_limit = (cap * 2).clamp(20, 40);
    let url = format!(
        "https://public.api.bsky.app/xrpc/app.bsky.actor.searchActors?q={}&limit={}",
        urlencoding::encode(query),
        fetch_limit
    );
    let Ok(resp) = state.http().get(&url).send().await else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(v) = resp.json::<Value>().await else {
        return Vec::new();
    };
    let actors = v.get("actors").and_then(Value::as_array).cloned().unwrap_or_default();
    let bypass_filter = bluesky_filter_bypassed(state);
    actors
        .into_iter()
        .filter_map(|a| {
            let handle = a.get("handle").and_then(Value::as_str)?;
            let name = a
                .get("displayName")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(handle);
            let bio = a.get("description").and_then(Value::as_str).unwrap_or("").to_string();
            let reasons = bluesky_filter_reasons(a.get("labels"), query, name, handle, &bio);
            if !bypass_filter && !reasons.is_empty() {
                return None;
            }
            let category = if bypass_filter && !reasons.is_empty() {
                format!("Bluesky · [原过滤: {}]", reasons.join(" / "))
            } else {
                "Bluesky 搜索".to_string()
            };
            let avatar = a.get("avatar").and_then(Value::as_str).map(String::from);
            Some(SocialSearchPerson {
                id: format!("bsky:{handle}"),
                platform: "bluesky".to_string(),
                name: name.to_string(),
                handle: format!("@{handle}"),
                bio,
                avatar,
                followers: None,
                input_url: format!("https://bsky.app/profile/{handle}"),
                category,
                curated: false,
                subscribed: false,
            })
        })
        .take(cap)
        .collect()
}

pub(crate) fn format_jike_followers(n: i64) -> String {
    if n >= 10_000 {
        format!("{:.1}万 关注", n as f64 / 10_000.0)
    } else {
        format!("{n} 关注")
    }
}

fn jike_user_to_person(proxy_fn: &impl Fn(&str) -> String, u: &Value, category: &str) -> Option<SocialSearchPerson> {
    let username = u.get("username").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
    let name = u
        .get("screenName")
        .or_else(|| u.get("nickname"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(username)
        .to_string();
    let bio = u.get("briefIntro").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let avatar = u
        .pointer("/avatarImage/thumbnailUrl")
        .or_else(|| u.pointer("/avatarImage/picUrl"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(proxy_fn);
    let followers = u
        .pointer("/statsCount/followedCount")
        .and_then(Value::as_i64)
        .filter(|n| *n > 0)
        .map(format_jike_followers);
    let short: String = username.chars().take(12).collect();
    Some(SocialSearchPerson {
        id: format!("jike:user:{username}"),
        platform: "jike".to_string(),
        name,
        handle: format!("jike:{short}"),
        bio,
        avatar,
        followers,
        input_url: format!("https://web.okjike.com/u/{username}"),
        category: category.to_string(),
        curated: false,
        subscribed: false,
    })
}

fn jike_topic_to_person(proxy_fn: &impl Fn(&str) -> String, t: &Value, category: &str) -> Option<SocialSearchPerson> {
    let id = t.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
    let name = t
        .get("content")
        .or_else(|| t.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let bio = t
        .get("briefIntro")
        .or_else(|| t.get("description"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let avatar = t
        .pointer("/squarePicture/smallPicUrl")
        .or_else(|| t.pointer("/squarePicture/picUrl"))
        .or_else(|| t.pointer("/squarePicture/thumbnailUrl"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(proxy_fn);
    let followers = t
        .get("subscribersDescription")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            t.get("subscribersCount")
                .and_then(Value::as_i64)
                .filter(|n| *n > 0)
                .map(|n| {
                    if n >= 10_000 {
                        format!("{:.1}万 位即友", n as f64 / 10_000.0)
                    } else {
                        format!("{n} 位即友")
                    }
                })
        });
    Some(SocialSearchPerson {
        id: format!("jike:topic:{id}"),
        platform: "jike".to_string(),
        name,
        handle: "即刻圈子".to_string(),
        bio,
        avatar,
        followers,
        input_url: format!("https://web.okjike.com/topic/{id}"),
        category: category.to_string(),
        curated: false,
        subscribed: false,
    })
}

pub(crate) fn parse_jike_integrate_search(
    proxy_fn: impl Fn(&str) -> String,
    v: &Value,
) -> Vec<SocialSearchPerson> {
    let mut users = Vec::new();
    let mut topics = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let items = v.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
    for item in items {
        let typ = item.get("type").and_then(Value::as_str).unwrap_or("");
        match typ {
            "USER_SECTION" => {
                if let Some(arr) = item.get("items").and_then(Value::as_array) {
                    for u in arr {
                        if let Some(p) = jike_user_to_person(&proxy_fn, u, "即刻用户") {
                            if seen.insert(p.input_url.to_ascii_lowercase()) {
                                users.push(p);
                            }
                        }
                    }
                }
            }
            "TOPIC" => {
                if let Some(p) = jike_topic_to_person(&proxy_fn, &item, "即刻圈子") {
                    if seen.insert(p.input_url.to_ascii_lowercase()) {
                        topics.push(p);
                    }
                }
            }
            _ => {}
        }
    }
    users.extend(topics);
    users
}

pub(crate) fn parse_jike_topics_search(
    proxy_fn: impl Fn(&str) -> String,
    v: &Value,
) -> Vec<SocialSearchPerson> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let items = v.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
    for t in items {
        if let Some(p) = jike_topic_to_person(&proxy_fn, &t, "即刻圈子") {
            if seen.insert(p.input_url.to_ascii_lowercase()) {
                out.push(p);
            }
        }
    }
    out
}

async fn search_jike_live(state: &SipState, query: &str, max_items: usize) -> (Vec<SocialSearchPerson>, bool, bool) {
    let cap = max_items.clamp(10, 25);
    let has_token = get_secret(state, KEY_JIKE_COOKIE)
        .and_then(|c| parse_jike_auth(&c).access_token)
        .is_some();
    if !has_token {
        return (Vec::new(), false, false);
    }

    let integrate_body = json!({ "keywords": query, "limit": cap });
    let topics_body = json!({
        "keywords": query,
        "limit": 12,
        "onlyUserPostEnabled": false,
        "type": "ALL"
    });
    let (integrate_res, topics_res) = tokio::join!(
        jike_api_send_json(
            state,
            reqwest::Method::POST,
            "https://api.ruguoapp.com/1.0/search/integrate",
            None,
            Some(&integrate_body),
        ),
        jike_api_send_json(
            state,
            reqwest::Method::POST,
            "https://api.ruguoapp.com/1.0/users/topics/search",
            None,
            Some(&topics_body),
        )
    );

    let int_unauth = matches!(&integrate_res, Err(e) if e.is_unauthorized());
    let top_unauth = matches!(&topics_res, Err(e) if e.is_unauthorized());
    if (int_unauth && top_unauth) || (int_unauth && topics_res.is_err()) || (top_unauth && integrate_res.is_err()) {
        return (Vec::new(), false, true);
    }

    let proxy = |u: &str| proxy_if_needed(state, u);
    let mut users: Vec<SocialSearchPerson> = Vec::new();
    let mut topics: Vec<SocialSearchPerson> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    if let Ok(v) = &integrate_res {
        for p in parse_jike_integrate_search(&proxy, v) {
            if seen.insert(p.input_url.to_ascii_lowercase()) {
                if p.id.starts_with("jike:topic:") {
                    topics.push(p);
                } else {
                    users.push(p);
                }
            }
        }
    }

    if users.is_empty() {
        let mention_body = json!({ "keywords": query });
        if let Ok(mv) = jike_api_send_json(
            state,
            reqwest::Method::POST,
            "https://api.ruguoapp.com/1.0/mentions/searchUser",
            None,
            Some(&mention_body),
        )
        .await
        {
            if let Some(arr) = mv.get("data").and_then(Value::as_array) {
                for u in arr {
                    if let Some(p) = jike_user_to_person(&proxy, u, "即刻用户") {
                        if seen.insert(p.input_url.to_ascii_lowercase()) {
                            users.push(p);
                        }
                    }
                }
            }
        }
    }

    if let Ok(tv) = &topics_res {
        for p in parse_jike_topics_search(&proxy, tv) {
            if seen.insert(p.input_url.to_ascii_lowercase()) {
                topics.push(p);
            }
        }
    }

    let mut combined = users;
    combined.extend(topics);
    combined.truncate(cap);
    (combined, true, false)
}

#[derive(Clone, Debug)]
struct JikeFollowingCacheEntry {
    account_name: Option<String>,
    account_avatar: Option<String>,
    users: Vec<SocialSearchPerson>,
    topics: Vec<SocialSearchPerson>,
    has_more_users: bool,
    has_more_topics: bool,
}

static JIKE_FOLLOWING_CACHE: Lazy<
    std::sync::Mutex<Option<(std::time::Instant, JikeFollowingCacheEntry)>>,
> = Lazy::new(|| std::sync::Mutex::new(None));

fn invalidate_jike_following_cache() {
    if let Ok(mut guard) = JIKE_FOLLOWING_CACHE.lock() {
        *guard = None;
    }
}

pub(crate) fn parse_jike_following_users(
    proxy_fn: impl Fn(&str) -> String,
    items: &[Value],
) -> Vec<SocialSearchPerson> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for u in items {
        if let Some(p) = jike_user_to_person(&proxy_fn, u, "已关注即友") {
            if seen.insert(p.input_url.to_ascii_lowercase()) {
                out.push(p);
            }
        }
    }
    out
}

pub(crate) fn parse_jike_subscribed_topics(
    proxy_fn: impl Fn(&str) -> String,
    items: &[Value],
) -> Vec<SocialSearchPerson> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for t in items {
        if let Some(p) = jike_topic_to_person(&proxy_fn, t, "已加入圈子") {
            if seen.insert(p.input_url.to_ascii_lowercase()) {
                out.push(p);
            }
        }
    }
    out
}

pub async fn list_jike_following(
    state: &SipState,
    query: &str,
    refresh: bool,
) -> Result<Value> {
    let has_token = get_secret(state, KEY_JIKE_COOKIE)
        .and_then(|c| parse_jike_auth(&c).access_token)
        .is_some();
    if !has_token {
        return Ok(json!({
            "loggedIn": false,
            "authExpired": false,
            "accountName": null,
            "accountAvatar": null,
            "users": [],
            "topics": [],
            "totalUsers": 0,
            "totalTopics": 0,
            "hasMoreUsers": false,
            "hasMoreTopics": false,
        }));
    }

    let cached_valid = if !refresh {
        JIKE_FOLLOWING_CACHE
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
            .filter(|(ts, _)| ts.elapsed().as_secs() < 300)
            .map(|(_, entry)| entry)
    } else {
        None
    };

    let entry = if let Some(hit) = cached_valid {
        hit
    } else {
        let profile_res = jike_api_send_json(
            state,
            reqwest::Method::GET,
            "https://api.ruguoapp.com/1.0/users/profile",
            None,
            None,
        )
        .await;
        let profile_val = match profile_res {
            Ok(v) => v,
            Err(e) if e.is_unauthorized() || matches!(e, JikeApiError::MissingAuth) => {
                return Ok(json!({
                    "loggedIn": false,
                    "authExpired": e.is_unauthorized(),
                    "accountName": null,
                    "accountAvatar": null,
                    "users": [],
                    "topics": [],
                    "totalUsers": 0,
                    "totalTopics": 0,
                    "hasMoreUsers": false,
                    "hasMoreTopics": false,
                }));
            }
            Err(e) => return Err(anyhow!(e.message())),
        };
        let my_user = profile_val.get("user").unwrap_or(&Value::Null);
        let my_username = my_user
            .get("username")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("未能获取当前即刻账号 username"))?
            .to_string();
        let account_name = my_user
            .get("screenName")
            .or_else(|| my_user.get("nickname"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let account_avatar = my_user
            .pointer("/avatarImage/thumbnailUrl")
            .or_else(|| my_user.pointer("/avatarImage/picUrl"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|u| proxy_if_needed(state, u));

        let (users_res, shortcuts_res, topics_res) = tokio::join!(
            async {
                let mut raw_users: Vec<Value> = Vec::new();
                let mut load_more: Option<Value> = None;
                let mut has_more = false;
                for _page in 0..5 {
                    let mut body = json!({ "username": &my_username, "limit": 20 });
                    if let Some(lm) = &load_more {
                        body["loadMoreKey"] = lm.clone();
                    }
                    let v = jike_api_send_json(
                        state,
                        reqwest::Method::POST,
                        "https://api.ruguoapp.com/1.0/userRelation/getFollowingList",
                        None,
                        Some(&body),
                    )
                    .await?;
                    if let Some(arr) = v.get("data").and_then(Value::as_array) {
                        raw_users.extend(arr.iter().cloned());
                    }
                    match v.get("loadMoreKey") {
                        Some(lm) if !lm.is_null() => {
                            load_more = Some(lm.clone());
                            has_more = true;
                        }
                        _ => {
                            has_more = false;
                            break;
                        }
                    }
                }
                Ok::<(Vec<Value>, bool), JikeApiError>((raw_users, has_more))
            },
            async {
                jike_api_send_json(
                    state,
                    reqwest::Method::GET,
                    "https://api.ruguoapp.com/1.0/shortcuts/listTopping",
                    None,
                    None,
                )
                .await
                .ok()
            },
            async {
                let mut raw_topics: Vec<Value> = Vec::new();
                let mut load_more: Option<Value> = None;
                let mut has_more = false;
                for _page in 0..5 {
                    let mut body = json!({
                        "username": &my_username,
                        "sortBy": "DEFAULT",
                        "limit": 20,
                        "filterShortcuts": "false",
                    });
                    if let Some(lm) = &load_more {
                        body["loadMoreKey"] = lm.clone();
                    }
                    let v = jike_api_send_json(
                        state,
                        reqwest::Method::POST,
                        "https://api.ruguoapp.com/1.0/topics/listSubscribed",
                        None,
                        Some(&body),
                    )
                    .await?;
                    if let Some(arr) = v.get("data").and_then(Value::as_array) {
                        raw_topics.extend(arr.iter().cloned());
                    }
                    match v.get("loadMoreKey") {
                        Some(lm) if !lm.is_null() => {
                            load_more = Some(lm.clone());
                            has_more = true;
                        }
                        _ => {
                            has_more = false;
                            break;
                        }
                    }
                }
                Ok::<(Vec<Value>, bool), JikeApiError>((raw_topics, has_more))
            }
        );

        let (raw_users, has_more_users) = match users_res {
            Ok(res) => res,
            Err(e) if e.is_unauthorized() => {
                return Ok(json!({
                    "loggedIn": false,
                    "authExpired": true,
                    "accountName": null,
                    "accountAvatar": null,
                    "users": [],
                    "topics": [],
                    "totalUsers": 0,
                    "totalTopics": 0,
                    "hasMoreUsers": false,
                    "hasMoreTopics": false,
                }));
            }
            Err(e) => return Err(anyhow!(e.message())),
        };
        let (raw_topics, has_more_topics) = match topics_res {
            Ok(res) => res,
            Err(e) if e.is_unauthorized() => {
                return Ok(json!({
                    "loggedIn": false,
                    "authExpired": true,
                    "accountName": null,
                    "accountAvatar": null,
                    "users": [],
                    "topics": [],
                    "totalUsers": 0,
                    "totalTopics": 0,
                    "hasMoreUsers": false,
                    "hasMoreTopics": false,
                }));
            }
            Err(e) => return Err(anyhow!(e.message())),
        };

        let mut merged_topics = Vec::new();
        if let Some(sv) = shortcuts_res {
            if let Some(arr) = sv.pointer("/data/shortcuts").and_then(Value::as_array) {
                merged_topics.extend(arr.iter().cloned());
            }
        }
        merged_topics.extend(raw_topics);

        let proxy = |u: &str| proxy_if_needed(state, u);
        let built = JikeFollowingCacheEntry {
            account_name,
            account_avatar,
            users: parse_jike_following_users(&proxy, &raw_users),
            topics: parse_jike_subscribed_topics(&proxy, &merged_topics),
            has_more_users,
            has_more_topics,
        };
        if let Ok(mut guard) = JIKE_FOLLOWING_CACHE.lock() {
            *guard = Some((std::time::Instant::now(), built.clone()));
        }
        built
    };

    let mut subscribed_urls: std::collections::HashSet<String> = state
        .rss_db
        .lock()
        .list_personal_feeds()
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.url.trim().trim_end_matches('/').to_ascii_lowercase())
        .collect();
    for show in subcast_core::db::list_shows(&state.subcast.db.lock()).unwrap_or_default() {
        subscribed_urls.insert(show.feed_url.trim().trim_end_matches('/').to_ascii_lowercase());
    }

    let total_users = entry.users.len();
    let total_topics = entry.topics.len();
    let q_low = query.trim().to_lowercase();
    let terms: Vec<&str> = q_low.split_whitespace().collect();
    let filter_list = |mut list: Vec<SocialSearchPerson>| -> Vec<SocialSearchPerson> {
        for p in &mut list {
            p.subscribed = subscribed_urls.contains(&p.input_url.trim_end_matches('/').to_ascii_lowercase());
        }
        if !terms.is_empty() {
            list.retain(|p| {
                let hay = format!("{} {} {} {}", p.name, p.handle, p.bio, p.category).to_lowercase();
                terms.iter().all(|t| hay.contains(t))
            });
        }
        list
    };

    let users = filter_list(entry.users);
    let topics = filter_list(entry.topics);

    Ok(json!({
        "loggedIn": true,
        "authExpired": false,
        "accountName": entry.account_name,
        "accountAvatar": entry.account_avatar,
        "users": users,
        "topics": topics,
        "totalUsers": total_users,
        "totalTopics": total_topics,
        "hasMoreUsers": entry.has_more_users,
        "hasMoreTopics": entry.has_more_topics,
    }))
}

pub async fn search_people(
    state: &SipState,
    query: &str,
    platform_filter: Option<&str>,
    limit: Option<usize>,
) -> Result<Value> {
    let q = query.trim();
    let mut subscribed_urls: std::collections::HashSet<String> = state
        .rss_db
        .lock()
        .list_personal_feeds()
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.url.trim().trim_end_matches('/').to_ascii_lowercase())
        .collect();
    for show in subcast_core::db::list_shows(&state.subcast.db.lock()).unwrap_or_default() {
        subscribed_urls.insert(show.feed_url.trim().trim_end_matches('/').to_ascii_lowercase());
    }

    let pf = platform_filter.unwrap_or("all").trim().to_ascii_lowercase();
    let match_pf = |p: &str| pf.is_empty() || pf == "all" || pf == p;
    let has_jike_auth = get_secret(state, KEY_JIKE_COOKIE)
        .and_then(|c| parse_jike_auth(&c).access_token)
        .is_some();
    let has_weibo_auth = get_secret(state, KEY_WEIBO_COOKIE).is_some();
    let has_zhihu_auth = get_secret(state, KEY_ZHIHU_COOKIE).is_some();
    let has_xhs_auth = get_secret(state, KEY_XHS_COOKIE).is_some();
    let xhs_circuit_open = crate::xiaohongshu::is_xhs_circuit_open().is_some();
    let has_x_live =
        crate::x_client::has_x_cookie_configured(state) || get_secret(state, KEY_TWITTERAPI_KEY).is_some();

    if q.is_empty() {
        let mut picks: Vec<SocialSearchPerson> = social_picks()
            .into_iter()
            .filter(|p| match_pf(&p.platform))
            .collect();
        for p in &mut picks {
            p.subscribed = subscribed_urls.contains(&p.input_url.to_ascii_lowercase());
        }
        return Ok(json!({
            "results": picks,
            "curatedOnly": true,
            "xLiveAvailable": has_x_live,
            "jikeLiveAvailable": has_jike_auth,
            "jikeAuthExpired": false,
            "weiboLiveAvailable": has_weibo_auth,
            "weiboAuthExpired": false,
            "zhihuLiveAvailable": has_zhihu_auth,
            "zhihuAuthExpired": false,
            "xhsLiveAvailable": has_xhs_auth || crate::everyinfra::is_configured(state),
            "xhsAuthExpired": false,
            "xhsCircuitOpen": xhs_circuit_open,
        }));
    }

    let q_low = q.to_lowercase();
    let terms: Vec<&str> = q_low.split_whitespace().collect();
    let mut results: Vec<SocialSearchPerson> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    // 1. Curated directory hits (instant)
    for mut p in social_picks() {
        if !match_pf(&p.platform) {
            continue;
        }
        let hay = format!("{} {} {} {}", p.name, p.handle, p.bio, p.category).to_lowercase();
        if terms.iter().all(|t| hay.contains(t)) {
            let key = p.input_url.to_ascii_lowercase();
            if seen.insert(key.clone()) {
                p.subscribed = subscribed_urls.contains(&key);
                results.push(p);
            }
        }
    }

    let max_total = limit.unwrap_or(36).clamp(10, 60);
    let per_platform_limit = if !pf.is_empty() && pf != "all" {
        max_total.min(25)
    } else if max_total > 36 {
        18
    } else {
        12
    };

    // 2. Concurrent live search across X, Weibo, Bluesky, Jike, Zhihu, GitHub, Reddit, Bilibili (and Xiaohongshu only when explicitly filtered)
    let (
        (mut wb_hits, mut weibo_live_available, weibo_auth_expired),
        (mut x_hits, mut x_live_available),
        bsky_hits,
        (jike_hits, jike_live_available, jike_auth_expired),
        (mut zhihu_hits, mut zhihu_live_available, zhihu_auth_expired),
        (mut xhs_hits, mut xhs_live_available, xhs_auth_expired, xhs_circuit_open),
        gh_hits,
        reddit_hits,
        bili_hits,
        pinterest_hits,
    ) = tokio::join!(
        async {
            if match_pf("weibo") {
                crate::weibo::search_weibo_live(state, q, per_platform_limit).await
            } else {
                (Vec::new(), has_weibo_auth, false)
            }
        },
        async {
            if match_pf("x") {
                search_x_live(state, q, per_platform_limit).await
            } else {
                (Vec::new(), has_x_live)
            }
        },
        async {
            if match_pf("bluesky") {
                search_bluesky_live(state, q, per_platform_limit).await
            } else {
                Vec::new()
            }
        },
        async {
            if match_pf("jike") {
                search_jike_live(state, q, per_platform_limit).await
            } else {
                (Vec::new(), has_jike_auth, false)
            }
        },
        async {
            if match_pf("zhihu") {
                let (mut hits, avail, exp) = crate::zhihu::search_zhihu_live(state, q).await;
                hits.truncate(per_platform_limit);
                (hits, avail, exp)
            } else {
                (Vec::new(), has_zhihu_auth, false)
            }
        },
        async {
            if pf == "xiaohongshu" {
                crate::xiaohongshu::search_xiaohongshu_live(state, q, per_platform_limit).await
            } else {
                (Vec::new(), has_xhs_auth, false, xhs_circuit_open)
            }
        },
        async {
            if match_pf("github") {
                let lim = if pf == "github" { per_platform_limit } else { 6 };
                crate::social_discover::search_github_live(q, lim).await
            } else {
                Vec::new()
            }
        },
        async {
            if match_pf("reddit") {
                let lim = if pf == "reddit" { per_platform_limit } else { 6 };
                crate::social_discover::search_reddit_live(state, q, lim).await
            } else {
                Vec::new()
            }
        },
        async {
            if pf == "bilibili" {
                crate::social_discover::search_bilibili_live(state, q, per_platform_limit).await
            } else {
                Vec::new()
            }
        },
        async {
            if match_pf("pinterest") {
                let lim = if pf == "pinterest" { per_platform_limit } else { 4 };
                crate::pinterest::search_people_live(state, q, lim).await
            } else {
                Vec::new()
            }
        }
    );

    // 2b. STRICT billing guardrail: only invoke EveryInfra when user explicitly scopes to a single platform
    let mut ei_hits: Vec<SocialSearchPerson> = Vec::new();
    if crate::everyinfra::is_configured(state) {
        match pf.as_str() {
            "x" if x_hits.is_empty() => {
                x_hits = crate::everyinfra::search_x_users(state, q, per_platform_limit).await;
                x_live_available = true;
            }
            "weibo" if wb_hits.is_empty() => {
                wb_hits = crate::everyinfra::search_weibo_users(state, q, per_platform_limit).await;
                weibo_live_available = true;
            }
            "zhihu" if zhihu_hits.is_empty() => {
                zhihu_hits = crate::everyinfra::search_zhihu_users(state, q, per_platform_limit).await;
                zhihu_live_available = true;
            }
            "xiaohongshu" if xhs_hits.is_empty() => {
                xhs_hits = crate::everyinfra::search_xiaohongshu_users(state, q, per_platform_limit).await;
                xhs_live_available = true;
            }
            "telegram" => {
                ei_hits = crate::everyinfra::search_telegram_channels(state, q, per_platform_limit).await;
            }
            "substack" => {
                ei_hits = crate::everyinfra::search_substack_publications(state, q, per_platform_limit).await;
            }
            _ => {}
        }
    }

    let bypass_bsky = bluesky_filter_bypassed(state);
    for mut p in x_hits
        .into_iter()
        .chain(jike_hits)
        .chain(wb_hits)
        .chain(zhihu_hits)
        .chain(xhs_hits)
        .chain(ei_hits)
        .chain(gh_hits)
        .chain(reddit_hits)
        .chain(bili_hits)
        .chain(pinterest_hits)
        .chain(bsky_hits)
    {
        if !(bypass_bsky && p.platform == "bluesky")
            && crate::social_filter::is_nsfw_profile(&p.name, &p.handle, &p.bio)
        {
            continue;
        }
        let key = p.input_url.to_ascii_lowercase();
        if seen.insert(key.clone()) {
            p.subscribed = subscribed_urls.contains(&key);
            results.push(p);
        }
    }

    // 3. Direct handle shortcut if query looks like an X handle (e.g. "karpathy" or "@karpathy")
    let stripped = q.trim_start_matches('@');
    if match_pf("x")
        && !stripped.is_empty()
        && stripped.len() <= 24
        && stripped.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        let direct_url = format!("https://x.com/{stripped}");
        let key = direct_url.to_ascii_lowercase();
        if seen.insert(key.clone()) {
            results.push(SocialSearchPerson {
                id: format!("direct:x:{stripped}"),
                platform: "x".to_string(),
                name: format!("@{stripped}"),
                handle: format!("@{stripped}"),
                bio: "直接预览或订阅该 X (Twitter) 账号的时间线".to_string(),
                avatar: None,
                followers: None,
                input_url: direct_url,
                category: "直达账号".to_string(),
                curated: false,
                subscribed: subscribed_urls.contains(&key),
            });
        }
    }

    // 4. Direct numeric UID shortcut for Weibo
    if match_pf("weibo") && stripped.len() >= 6 && stripped.chars().all(|c| c.is_ascii_digit()) {
        let direct_url = format!("https://weibo.com/u/{stripped}");
        let key = direct_url.to_ascii_lowercase();
        if seen.insert(key.clone()) {
            results.push(SocialSearchPerson {
                id: format!("direct:wb:{stripped}"),
                platform: "weibo".to_string(),
                name: format!("微博用户 {stripped}"),
                handle: format!("uid:{stripped}"),
                bio: "直接按 UID 预览或订阅该微博博主".to_string(),
                avatar: None,
                followers: None,
                input_url: direct_url,
                category: "直达账号".to_string(),
                curated: false,
                subscribed: subscribed_urls.contains(&key),
            });
        }
    }

    // 5. Direct handle shortcuts for Telegram / Threads / Medium when explicitly scoped
    let ascii_handle = !stripped.is_empty()
        && stripped.len() >= 3
        && stripped.len() <= 32
        && stripped.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.');
    if ascii_handle && pf == "telegram" {
        let direct_url = format!("https://t.me/{stripped}");
        let key = direct_url.to_ascii_lowercase();
        if seen.insert(key.clone()) {
            results.push(SocialSearchPerson {
                id: format!("direct:tg:{stripped}"),
                platform: "telegram".to_string(),
                name: format!("@{stripped}"),
                handle: format!("@{stripped}"),
                bio: "直接预览或订阅该 Telegram 公开频道".to_string(),
                avatar: None,
                followers: None,
                input_url: direct_url,
                category: "直达频道".to_string(),
                curated: false,
                subscribed: subscribed_urls.contains(&key),
            });
        }
    }
    if ascii_handle && pf == "threads" {
        let direct_url = format!("https://www.threads.net/@{stripped}");
        let key = direct_url.to_ascii_lowercase();
        if seen.insert(key.clone()) {
            results.push(SocialSearchPerson {
                id: format!("direct:threads:{stripped}"),
                platform: "threads".to_string(),
                name: format!("@{stripped}"),
                handle: format!("@{stripped}"),
                bio: "直接预览或订阅该 Threads 账号".to_string(),
                avatar: None,
                followers: None,
                input_url: direct_url,
                category: "直达账号".to_string(),
                curated: false,
                subscribed: subscribed_urls.contains(&key),
            });
        }
    }
    if ascii_handle && pf == "medium" {
        let direct_url = format!("https://medium.com/@{stripped}");
        let key = direct_url.to_ascii_lowercase();
        if seen.insert(key.clone()) {
            results.push(SocialSearchPerson {
                id: format!("direct:medium:{stripped}"),
                platform: "medium".to_string(),
                name: format!("@{stripped}"),
                handle: format!("@{stripped}"),
                bio: "直接预览或订阅该 Medium 作者".to_string(),
                avatar: None,
                followers: None,
                input_url: direct_url,
                category: "直达作者".to_string(),
                curated: false,
                subscribed: subscribed_urls.contains(&key),
            });
        }
    }

    for p in &mut results {
        if !p.curated
            && !p.category.contains("认证")
            && !p.category.contains("[原过滤:")
            && p.category != "直达账号"
            && crate::social_filter::is_fan_or_mirror_account(&p.name, &p.handle, &p.bio)
        {
            p.category = "搬运/粉丝".to_string();
        }
    }

    let mut results = crate::social_filter::rank_social_people(
        results,
        |p| {
            crate::social_filter::score_social_person(
                q,
                &p.name,
                &p.handle,
                &p.bio,
                &p.category,
                p.followers.as_deref(),
                p.curated,
                p.subscribed,
            )
        },
        |p| p.platform.as_str(),
    );
    results.truncate(max_total);
    let total = results.len();
    Ok(json!({
        "results": results,
        "total": total,
        "curatedOnly": false,
        "xLiveAvailable": x_live_available,
        "jikeLiveAvailable": jike_live_available,
        "jikeAuthExpired": jike_auth_expired,
        "weiboLiveAvailable": weibo_live_available,
        "weiboAuthExpired": weibo_auth_expired,
        "zhihuLiveAvailable": zhihu_live_available,
        "zhihuAuthExpired": zhihu_auth_expired,
        "xhsLiveAvailable": xhs_live_available,
        "xhsAuthExpired": xhs_auth_expired,
        "xhsCircuitOpen": xhs_circuit_open,
    }))
}

pub async fn test_social_connection(state: &SipState, platform: &str) -> Result<Value> {
    let started = std::time::Instant::now();
    match platform {
        "wechat" => return crate::wechat_mp::test_wechat_mp_connection(state).await,
        "wechat_dajiala" => return crate::wechat_mp::test_dajiala_connection(state).await,
        "everyinfra" => return crate::everyinfra::test_connection(state).await,
        "weibo" => {
            if let Some(cookie) = get_secret(state, KEY_WEIBO_COOKIE) {
                match crate::weibo::fetch_weibo_current_user(state, &cookie).await? {
                    Some(acct) => {
                        let (name, _, _, arts) =
                            fetch_weibo_user(state, "test:wb", "1749127163").await?;
                        return Ok(json!({
                            "ok": true,
                            "ms": started.elapsed().as_millis() as i64,
                            "message": format!(
                                "微博登录态有效（{}），已读取「{name}」最新 {} 条",
                                acct.screen_name,
                                arts.len()
                            ),
                        }));
                    }
                    None => {
                        return Err(anyhow!(
                            "微博登录态已失效，请点击「重新登录」扫码刷新凭证"
                        ));
                    }
                }
            }
            let (name, _, _, arts) = fetch_weibo_user(state, "test:wb", "1749127163").await?;
            Ok(json!({
                "ok": true,
                "ms": started.elapsed().as_millis() as i64,
                "message": format!("微博公开接口直连成功（已读取「{name}」最新 {} 条）", arts.len()),
            }))
        }
        "x" => {
            let outcome = fetch_x_user(state, "test:x", "OpenAI", true).await?;
            let msg = match outcome.fetch_mode {
                "x_official_api" => format!(
                    "官方 X API v2 连接正常（已读取「{}」最新 {} 条推文）",
                    outcome.title,
                    outcome.articles.len()
                ),
                "twitterapi" => format!(
                    "TwitterAPI.io 实时通道成功（已读取「{}」最新 {} 条）",
                    outcome.title,
                    outcome.articles.len()
                ),
                "x_cookie" => format!(
                    "X 账号直连成功（实时最新时间线 · 已读取「{}」最新 {} 条）",
                    outcome.title,
                    outcome.articles.len()
                ),
                _ => format!(
                    "免登录公开快照可达（仅历史热门 · 已读取「{}」{} 条；如需实时最新请登录 X 账号或授权官方 X API）",
                    outcome.title,
                    outcome.articles.len()
                ),
            };
            Ok(json!({
                "ok": true,
                "ms": started.elapsed().as_millis() as i64,
                "fetchMode": outcome.fetch_mode,
                "notice": outcome.notice,
                "message": msg,
            }))
        }
        "bluesky" => {
            let (name, _, _, arts) = fetch_bluesky_user(state, "test:bsky", "simonwillison.net").await?;
            Ok(json!({
                "ok": true,
                "ms": started.elapsed().as_millis() as i64,
                "message": format!("Bluesky 免登录直连成功（已读取「{name}」最新 {} 条）", arts.len()),
            }))
        }
        "jike" => {
            if let Some(raw) = get_secret(state, KEY_JIKE_COOKIE) {
                let mut auth = parse_jike_auth(&raw);
                if auth.access_token.is_some() {
                    let mut profile_res = fetch_jike_api_profile(state, &auth, None).await;
                    if profile_res == Err(401) {
                        if let Some(rt) = auth.refresh_token.as_deref() {
                            if let Some((new_tok, new_rt)) =
                                refresh_jike_token(state, rt, auth.device_id.as_deref()).await
                            {
                                auth.access_token = Some(new_tok);
                                auth.refresh_token = new_rt;
                                profile_res = fetch_jike_api_profile(state, &auth, None).await;
                            }
                        }
                    }
                    match profile_res {
                        Ok(my_user) => {
                            let my_name = my_user
                                .get("screenName")
                                .or_else(|| my_user.get("nickname"))
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty())
                                .unwrap_or("已登录");
                            let (name, _, _, arts) = fetch_jike_user(
                                state,
                                "test:jike",
                                "82D23B32-CF36-4C59-AD6F-D05E3552CBF3",
                            )
                            .await?;
                            return Ok(json!({
                                "ok": true,
                                "ms": started.elapsed().as_millis() as i64,
                                "message": format!("即刻登录态有效（{my_name}），已读取「{name}」最新 {} 条", arts.len()),
                            }));
                        }
                        Err(401) => {
                            return Err(anyhow!("即刻登录态已失效，请点击「重新登录」扫码刷新凭证"));
                        }
                        Err(code) => {
                            return Err(anyhow!("即刻登录校验失败（HTTP {code}），请稍后重试或重新登录"));
                        }
                    }
                }
            }
            let (name, _, _, arts) = fetch_jike_user(state, "test:jike", "82D23B32-CF36-4C59-AD6F-D05E3552CBF3").await?;
            Ok(json!({
                "ok": true,
                "ms": started.elapsed().as_millis() as i64,
                "message": format!("即刻公开主页直连成功（已读取「{name}」最新 {} 条）", arts.len()),
            }))
        }
        "zhihu" => {
            let mut account_label: Option<String> = None;
            if let Some(cookie) = get_secret(state, KEY_ZHIHU_COOKIE) {
                match crate::zhihu::fetch_zhihu_current_user(state, &cookie).await {
                    Ok(info) => {
                        account_label = Some(info.name);
                    }
                    Err((true, msg)) => {
                        return Ok(json!({
                            "ok": false,
                            "ms": started.elapsed().as_millis() as i64,
                            "message": msg,
                        }));
                    }
                    Err((false, _)) => {}
                }
            }
            let (name, _, _, arts) =
                crate::zhihu::fetch_zhihu_person(state, "test:zhihu", "zhang-jia-wei").await?;
            let prefix = match account_label {
                Some(my_name) => format!("知乎登录态有效（{my_name}）"),
                None => "知乎直连成功（未登录访客态）".to_string(),
            };
            Ok(json!({
                "ok": true,
                "ms": started.elapsed().as_millis() as i64,
                "message": format!("{prefix}，已读取「{name}」最新 {} 条回答与专栏", arts.len()),
            }))
        }
        "xiaohongshu" => {
            return crate::xiaohongshu::test_xiaohongshu_connection(state, started).await;
        }
        "reddit" => {
            let account_label = if get_secret(state, KEY_REDDIT_COOKIE).is_some() {
                fetch_reddit_current_user(state).await.ok().map(|(n, _)| n)
            } else {
                None
            };
            let outcome = fetch_reddit_feed(state, "test:reddit", "sub", "LocalLLaMA").await?;
            let mode_label = match outcome.fetch_mode {
                "reddit_oauth" => "OAuth 直连",
                "reddit_json" => "Cookie 直连",
                "reddit_wk" => "WebKit 会话直连",
                _ => "RSS",
            };
            let detail = match account_label {
                Some(acct) => format!("{acct}，r/LocalLLaMA {} 条", outcome.articles.len()),
                None => format!("r/LocalLLaMA {} 条", outcome.articles.len()),
            };
            Ok(json!({
                "ok": true,
                "ms": started.elapsed().as_millis() as i64,
                "message": format!("Reddit {mode_label}成功（{detail}）"),
            }))
        }
        "github" => {
            let (_, _, arts) = fetch_social_rss_xml(
                state,
                "test:github",
                "https://github.com/anthropics/claude-code/releases.atom",
                "github",
                "anthropics/claude-code",
                None,
            )
            .await?;
            Ok(json!({
                "ok": true,
                "ms": started.elapsed().as_millis() as i64,
                "message": format!("GitHub Atom 直连成功（{} 条发布记录）", arts.len()),
            }))
        }
        "hn" => {
            let (name, _, _, arts, mode) = fetch_hackernews(state, "test:hn", "frontpage").await?;
            let mode_label = if mode == "cloud" { "云端快照" } else { "本机直连" };
            Ok(json!({
                "ok": true,
                "ms": started.elapsed().as_millis() as i64,
                "message": format!("Hacker News {mode_label}成功（{name} {} 条）", arts.len()),
            }))
        }
        "v2ex" => {
            let (title, _, arts) = fetch_social_rss_xml(
                state,
                "test:v2ex",
                "https://www.v2ex.com/feed/create.xml",
                "v2ex",
                "v2ex/create",
                None,
            )
            .await?;
            Ok(json!({
                "ok": true,
                "ms": started.elapsed().as_millis() as i64,
                "message": format!("V2EX 免登录直连成功（{title} {} 条）", arts.len()),
            }))
        }
        _ => Err(anyhow!("未知测试平台：{platform}")),
    }
}

pub(crate) fn normalize_pasted_url(raw: &str) -> String {
    static SHARE_URL_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"https?://[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%\u{FF1F}\u{FF06}]+").unwrap()
    });
    let s = raw.trim();
    // 纯链接保留未编码的中文画板名，分享文本仍从原有规则提取。
    if !s.contains(char::is_whitespace) && (s.starts_with("https://www.pinterest.com/") || s.starts_with("https://pinterest.com/")) {
        return s.to_string();
    }
    let extracted = SHARE_URL_RE
        .find(s)
        .map(|m| m.as_str())
        .unwrap_or(s)
        .trim_end_matches(|c: char| matches!(c, '，' | '。' | '！' | ',' | '.' | ')' | ']' | '》'));
    extracted.replace('？', "?").replace('＆', "&")
}

fn is_single_post_url(url: &str) -> bool {
    let low = url.to_ascii_lowercase();
    low.contains("xiaohongshu.com/explore/")
        || low.contains("xiaohongshu.com/discovery/item/")
        || low.contains("xhslink.com/")
        || (low.contains("zhihu.com/question/") && low.contains("/answer/"))
        || low.contains("zhuanlan.zhihu.com/p/")
        || ((low.contains("x.com/") || low.contains("twitter.com/")) && low.contains("/status/"))
        || (low.contains("reddit.com/r/") && low.contains("/comments/"))
        || low.contains("news.ycombinator.com/item?id=")
        || low.contains("v2ex.com/t/")
        || (low.contains("bsky.app/profile/") && low.contains("/post/"))
        || low.contains("okjike.com/originalpost")
        || low.contains("t.me/")
        || ((low.contains("threads.net/@") || low.contains("threads.com/@")) && low.contains("/post/"))
        || low.contains("medium.com/")
        || crate::weibo::extract_weibo_post_id_from_url(url).is_some()
        || crate::zhihu::extract_zhihu_single_target(url).is_some()
}

pub async fn clip_single_url(state: &SipState, raw_url: &str) -> Result<Value> {
    let clip = fetch_single_url(state, raw_url).await?;
    state.rss_read().hydrate_clip_bookmark(clip)
}

async fn fetch_single_url(state: &SipState, raw_url: &str) -> Result<Value> {
    let url = normalize_pasted_url(raw_url);
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(anyhow!("仅支持 http/https 链接"));
    }
    let parsed = reqwest::Url::parse(&url).map_err(|e| anyhow!("无效链接：{e}"))?;
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();

    if host.contains("news.ycombinator.com") {
        if let Some(hn_id) = crate::hn::extract_hn_id_from_url(&url) {
            return crate::hn_discussion::clip_hn_item(state, &hn_id).await;
        }
    }

    let (platform, label) = if host.contains("zhihu.com") {
        ("zhihu", "知乎")
    } else if host.contains("xiaohongshu.com") || host.contains("xhslink.com") {
        ("xiaohongshu", "小红书")
    } else if host.contains("reddit.com") {
        ("reddit", "Reddit")
    } else if host.contains("news.ycombinator.com") {
        ("hn", "Hacker News")
    } else if host.contains("github.com") {
        ("github", "GitHub")
    } else if host.contains("v2ex.com") {
        ("v2ex", "V2EX")
    } else if host.contains("x.com") || host.contains("twitter.com") {
        ("x", "X")
    } else if host.contains("weibo.") {
        ("weibo", "微博")
    } else if host.contains("okjike.com") {
        ("jike", "即刻")
    } else if host.contains("bsky.app") {
        ("bluesky", "Bluesky")
    } else if host.contains("mp.weixin.qq.com") {
        ("wechat", "公众号")
    } else if host == "t.me" || host == "www.t.me" || host == "telegram.me" {
        ("telegram", "Telegram")
    } else if host.contains("threads.net") || host.contains("threads.com") {
        ("threads", "Threads")
    } else if host.contains("medium.com") {
        ("medium", "Medium")
    } else {
        ("web", "网页")
    };

    if platform == "weibo" {
        if let Some(post_id) = crate::weibo::extract_weibo_post_id_from_url(&url) {
            match crate::weibo::clip_weibo_single_post(state, &url, &post_id).await {
                Ok(res) => return Ok(res),
                Err(e) if crate::everyinfra::is_configured(state) => {
                    if let Ok(ei) = crate::everyinfra::clip_url(state, "weibo", &url).await {
                        return Ok(ei);
                    }
                    return Err(e);
                }
                Err(e) => return Err(e),
            }
        }
    }

    if platform == "zhihu" {
        if let Some(target) = crate::zhihu::extract_zhihu_single_target(&url) {
            match crate::zhihu::clip_zhihu_single_post(state, &url, &target).await {
                Ok(res) => return Ok(res),
                Err(e) if crate::everyinfra::is_configured(state) => {
                    if let Ok(ei) = crate::everyinfra::clip_url(state, "zhihu", &url).await {
                        return Ok(ei);
                    }
                    return Err(e);
                }
                Err(e) => return Err(e),
            }
        }
    }

    if platform == "xiaohongshu" {
        if get_secret(state, KEY_XHS_COOKIE).is_none() && crate::everyinfra::is_configured(state) {
            return crate::everyinfra::clip_url(state, "xiaohongshu", &url).await;
        }
        match crate::xiaohongshu::clip_xiaohongshu_note(state, &url).await {
            Ok(res) => return Ok(res),
            Err(e) if crate::everyinfra::is_configured(state) => {
                if let Ok(ei) = crate::everyinfra::clip_url(state, "xiaohongshu", &url).await {
                    return Ok(ei);
                }
                return Err(e);
            }
            Err(e) => return Err(e),
        }
    }

    if platform == "x" {
        if let Ok(res) = crate::x_client::clip_x_single_post(state, &url).await {
            return Ok(res);
        }
        if crate::everyinfra::is_configured(state) {
            if let Ok(ei) = crate::everyinfra::clip_url(state, "x", &url).await {
                return Ok(ei);
            }
        }
    }

    if (platform == "threads" || platform == "telegram") && crate::everyinfra::is_configured(state) {
        if let Ok(ei) = crate::everyinfra::clip_url(state, platform, &url).await {
            return Ok(ei);
        }
    }

    let mut req = state
        .http()
        .get(&url)
        .header("User-Agent", DESKTOP_UA)
        .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
    if host.contains("zhihu.com") {
        if let Some(c) = get_secret(state, KEY_ZHIHU_COOKIE) {
            req = req.header("Cookie", c);
        }
        req = req.header("Referer", "https://www.zhihu.com/");
    } else if host.contains("weibo.") {
        if let Some(c) = get_secret(state, KEY_WEIBO_COOKIE) {
            req = req.header("Cookie", c);
        }
    } else if host.contains("okjike.com") {
        if let Some(c) = get_secret(state, KEY_JIKE_COOKIE) {
            let auth = parse_jike_auth(&c);
            if !auth.raw_cookie.is_empty() {
                req = req.header("Cookie", auth.raw_cookie);
            }
            if let Some(tok) = auth.access_token {
                req = req.header("x-jike-access-token", tok);
            }
        }
    }

    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            if crate::everyinfra::is_configured(state) {
                if let Ok(ei) = crate::everyinfra::clip_url(state, platform, &url).await {
                    return Ok(ei);
                }
            }
            return Err(anyhow!("抓取页面失败：{e}"));
        }
    };
    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    if status == 401 || status == 403 {
        if crate::everyinfra::is_configured(state) {
            if let Ok(ei) = crate::everyinfra::clip_url(state, platform, &final_url).await {
                return Ok(ei);
            }
        }
        if platform == "zhihu" {
            return Err(anyhow!("无法读取该知乎页面（HTTP {status}），请扫码登录知乎后重试。"));
        }
        return Err(anyhow!("{label} 返回 HTTP {status}，可在浏览器打开查看"));
    }
    let html = resp.text().await.unwrap_or_default();

    let extracted = match crate::readability::extract_from_html(&html, &final_url) {
        Ok(art) if art.text_content.chars().count() >= 120 => Ok(art),
        other => crate::readability::fetch_and_extract_article(state, &final_url, true)
            .await
            .or(other),
    };

    let (title, desc, og_img, author_name, body_text, content_html) = match extracted {
        Ok(art) => {
            let t = if !art.title.trim().is_empty() {
                art.title.trim().to_string()
            } else {
                final_url.clone()
            };
            let d = art.excerpt.unwrap_or_default();
            let img = art.lead_image.map(|u| proxy_if_needed(state, &u));
            let author = art
                .byline
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| domain_from_url(&final_url));
            (t, d, img, author, art.text_content, art.content_html)
        }
        Err(_) => {
            let fallback_title = final_url.clone();
            let fallback_html = plain_social_text_to_html(&fallback_title);
            (
                fallback_title.clone(),
                String::new(),
                None,
                domain_from_url(&final_url),
                fallback_title,
                fallback_html,
            )
        }
    };

    let mut imgs: Vec<String> = extract_all_images(&content_html)
        .into_iter()
        .take(6)
        .map(|u| proxy_if_needed(state, &u))
        .collect();
    if let Some(ref og) = og_img {
        if !og.is_empty() && !imgs.contains(og) {
            imgs.insert(0, og.clone());
        }
    }
    let now_ms = chrono::Utc::now().timestamp_millis();

    let author_name = if platform == "wechat"
        && (author_name.is_empty() || author_name.eq_ignore_ascii_case("mp.weixin.qq.com"))
    {
        crate::wechat_mp::extract_wechat_account_meta(&html, &final_url)
            .map(|m| m.nickname)
            .filter(|n| !n.trim().is_empty())
            .unwrap_or(author_name)
    } else {
        author_name
    };

    let is_longform_article = platform == "wechat" || platform == "web";
    let author_feed_url: Option<String> = if is_longform_article {
        None
    } else {
        resolve_social_target(&final_url).map(|t| t.canonical_url())
    };

    let social_meta_json = if is_longform_article {
        None
    } else {
        let meta = SocialPostMeta {
            platform: platform.to_string(),
            author: author_name.clone(),
            handle: domain_from_url(&final_url),
            avatar: None,
            images: imgs.clone(),
            video: None,
            quoted: None,
            link_card: None,
            links: vec![SocialLinkCard {
                url: final_url.clone(),
                title: title.clone(),
                description: desc.chars().take(140).collect(),
                thumb: og_img.clone(),
                domain: domain_from_url(&final_url),
            }],
            repost_by: None,
            likes: 0,
            reposts: 0,
            replies: 0,
            is_repost: false,
            hn: None,
            ..Default::default()
        };
        serde_json::to_string(&meta).ok()
    };

    let article = RssArticle {
        id: format!("clip:{}", sha256_short(&final_url)),
        source_id: format!("preview-clip:{}", sha256_short(&final_url)),
        source_name: if platform == "wechat" {
            author_name.clone()
        } else {
            format!("{label} · {author_name}")
        },
        origin: if is_longform_article {
            "personal".to_string()
        } else {
            "social".to_string()
        },
        title,
        title_zh: None,
        summary: if !desc.is_empty() {
            desc.chars().take(240).collect()
        } else {
            body_text.chars().take(240).collect()
        },
        link: final_url,
        image: og_img.or_else(|| imgs.first().cloned()),
        audio_url: None,
        video_url: None,
        published: Some(chrono::Utc::now().to_rfc3339()),
        published_ts: now_ms,
        content_html: Some(content_html),
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: vec![label.to_string()],
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: ((body_text.chars().count() / 350).max(1)) as i32,
        highlight_count: 0,
        social_meta_json,
    };

    state.cache_preview_article(article.clone());
    Ok(json!({
        "article": article,
        "authorFeedUrl": author_feed_url,
        "authorName": author_name,
        "platform": platform,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn substack_entities_keep_breaks_and_escape_literal_markup() {
        let raw = "<p>&#26366;&#32463;&#x62CD;&#20986;&#36807;&ldquo;中文&rdquo;</p>\
                   <p>RSS&nbsp;&amp; &#x1F4DA;<br>&lt;b&gt; &amp;#65; &#xD800;</p>";
        let plain = strip_tags_keep_breaks(raw);
        assert_eq!(plain, "曾经拍出过“中文”\nRSS & 📚\n<b> &#65; &#xD800;");
        let html = plain_social_text_to_html(&plain);
        assert!(html.contains("&lt;b&gt; &amp;#65;"));
        assert!(!html.contains("<b>"));
    }

    #[test]
    fn resolves_x_weibo_bluesky_and_social_targets() {
        assert_eq!(
            resolve_social_target("https://x.com/vista8"),
            Some(SocialTarget::X { handle: "vista8".into() })
        );
        assert_eq!(
            resolve_social_target("twitter.com/karpathy/status/123"),
            Some(SocialTarget::X { handle: "karpathy".into() })
        );
        assert_eq!(
            resolve_social_target("https://weibo.com/u/1749127163"),
            Some(SocialTarget::WeiboUid { uid: "1749127163".into() })
        );
        assert_eq!(
            resolve_social_target("https://m.weibo.cn/u/1400854834"),
            Some(SocialTarget::WeiboUid { uid: "1400854834".into() })
        );
        assert_eq!(
            resolve_social_target("https://bsky.app/profile/simonwillison.net"),
            Some(SocialTarget::Bluesky { handle: "simonwillison.net".into() })
        );
        assert_eq!(
            resolve_social_target("https://web.okjike.com/u/82D23B32-CF36-4C59-AD6F-D05E3552CBF3"),
            Some(SocialTarget::Jike { id: "82D23B32-CF36-4C59-AD6F-D05E3552CBF3".into() })
        );
        assert_eq!(
            resolve_social_target("https://m.okjike.com/users/5582722be4b0cd5b6292a58e").unwrap().platform(),
            "jike"
        );
        assert_eq!(
            resolve_social_target("https://www.zhihu.com/people/zhang-jia-wei"),
            Some(SocialTarget::ZhihuPeople { token: "zhang-jia-wei".into() })
        );
        assert_eq!(
            resolve_social_target("https://zhuanlan.zhihu.com/c_123456"),
            Some(SocialTarget::ZhihuColumn { id: "c_123456".into() })
        );
        assert_eq!(
            resolve_social_target("https://www.reddit.com/r/LocalLLaMA"),
            Some(SocialTarget::RedditSub { sub: "LocalLLaMA".into() })
        );
        assert_eq!(
            resolve_social_target("https://github.com/anthropics/claude-code"),
            Some(SocialTarget::GitHubRepo { owner: "anthropics".into(), repo: "claude-code".into() })
        );
        assert_eq!(
            resolve_social_target("https://github.com/trending"),
            Some(SocialTarget::GitHubTrending { language: None, since: "daily".into() })
        );
        assert_eq!(
            resolve_social_target("https://github.com/trending/python?since=weekly"),
            Some(SocialTarget::GitHubTrending { language: Some("python".into()), since: "weekly".into() })
        );
        let trend_html = r#"
          <article class="Box-row">
            <h2 class="h3 lh-condensed"><a href="/openai/codex">openai / codex</a></h2>
            <p class="col-9 color-fg-muted my-1 pr-4">Lightweight coding agent &amp; CLI</p>
            <div>
              <span itemprop="programmingLanguage">Rust</span>
              <a href="/openai/codex/stargazers"> 12,345 </a>
              <span>1,234 stars today</span>
            </div>
          </article>
        "#;
        let parsed_trends = parse_github_trending_html(trend_html, "feed-gh", "GitHub Trending · 今日热门", "daily");
        assert_eq!(parsed_trends.len(), 1);
        assert_eq!(parsed_trends[0].link, "https://github.com/openai/codex");
        assert!(parsed_trends[0].title.contains("openai/codex"));
        assert!(parsed_trends[0].summary.contains("Lightweight coding agent & CLI"));
        assert!(parsed_trends[0].summary.contains("Rust"));
        assert_eq!(
            resolve_social_target("https://news.ycombinator.com/show"),
            Some(SocialTarget::HackerNews { kind: "show".into() })
        );
        assert_eq!(
            resolve_social_target("https://www.v2ex.com/go/create"),
            Some(SocialTarget::V2ex { target: "create".into() })
        );
        assert_eq!(
            resolve_social_target("https://oneusefulthing.substack.com"),
            Some(SocialTarget::Substack { host: "oneusefulthing.substack.com".into() })
        );
        assert_eq!(
            resolve_social_target("https://www.xiaohongshu.com/user/profile/5f1234"),
            Some(SocialTarget::XiaohongshuUser { id: "5f1234".into() })
        );
        assert_eq!(
            resolve_social_target("https://www.threads.net/@zuck"),
            Some(SocialTarget::ThreadsUser { handle: "zuck".into() })
        );
        assert_eq!(
            resolve_social_target("https://space.bilibili.com/946974"),
            Some(SocialTarget::BilibiliUser { uid: "946974".into() })
        );
        assert_eq!(
            resolve_social_target("@simon@fedi.simonwillison.net").unwrap().platform(),
            "mastodon"
        );
    }

    #[test]
    fn curated_social_picks_cover_x_weibo_bluesky_and_jike() {
        let picks = social_picks();
        assert!(picks.iter().any(|p| p.platform == "x" && p.handle == "@vista8"));
        assert!(picks.iter().any(|p| p.platform == "weibo" && p.name == "雷军"));
        assert!(picks.iter().any(|p| p.platform == "bluesky"));
        assert!(picks.iter().any(|p| p.platform == "jike"));
        let jike_topics: Vec<_> = picks
            .iter()
            .filter(|p| p.platform == "jike" && p.handle.starts_with("jike:topic:"))
            .collect();
        assert!(jike_topics.len() >= 5);
        for t in jike_topics {
            let tid = t
                .input_url
                .strip_prefix("https://web.okjike.com/topic/")
                .expect("jike topic pick must use web.okjike.com/topic/<id>");
            assert_eq!(tid.len(), 24, "invalid jike topic id length: {tid}");
            assert!(tid.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(resolve_social_target(&t.input_url).is_some());
        }
        assert!(picks.iter().any(|p| p.platform == "zhihu"));
        assert!(picks.iter().any(|p| p.platform == "reddit"));
        assert!(picks.iter().any(|p| p.platform == "github"));
        assert!(picks.iter().any(|p| p.platform == "hn"));
        assert!(!picks.iter().any(|p| p.handle == "xhs:search"));
        assert!(
            !picks
                .iter()
                .any(|p| p.input_url == "https://www.xiaohongshu.com/explore")
        );
        for p in picks.iter().filter(|p| p.platform == "xiaohongshu") {
            assert!(
                resolve_social_target(&p.input_url).is_some(),
                "xiaohongshu pick must resolve to a subscribable target: {}",
                p.input_url
            );
        }
    }

    #[test]
    fn bluesky_normalizes_cdn_images_and_extracts_all_four_embed_variants() {
        assert_eq!(
            normalize_bsky_img("https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/bafkreixyz"),
            "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/bafkreixyz@jpeg"
        );
        assert_eq!(
            normalize_bsky_img("https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/bafkreixyz@png"),
            "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/bafkreixyz@png"
        );

        // 1. images#view
        let (imgs, vid1, card, q) = extract_bsky_embed(&json!({
            "$type": "app.bsky.embed.images#view",
            "images": [{ "fullsize": "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:1/bafkrei111" }]
        }), 0);
        assert_eq!(imgs, vec!["https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:1/bafkrei111@jpeg"]);
        assert!(vid1.is_none());
        assert!(card.is_none());
        assert!(q.is_none());

        // 2. recordWithMedia#view (media images + quoted record)
        let (imgs2, _, _, q2) = extract_bsky_embed(&json!({
            "$type": "app.bsky.embed.recordWithMedia#view",
            "media": {
                "$type": "app.bsky.embed.images#view",
                "images": [{ "fullsize": "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:2/bafkrei222" }]
            },
            "record": {
                "record": {
                    "$type": "app.bsky.embed.record#viewRecord",
                    "uri": "at://did:plc:orig/app.bsky.feed.post/3abc",
                    "author": { "handle": "orig.bsky.social", "displayName": "Original Author" },
                    "value": { "text": "Quoted Bluesky body" },
                    "embeds": []
                }
            }
        }), 0);
        assert_eq!(imgs2, vec!["https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:2/bafkrei222@jpeg"]);
        let quoted = q2.unwrap();
        assert_eq!(quoted.author, "Original Author");
        assert_eq!(quoted.url.as_deref(), Some("https://bsky.app/profile/orig.bsky.social/post/3abc"));

        // 3. external#view
        let (_, _, card3, _) = extract_bsky_embed(&json!({
            "$type": "app.bsky.embed.external#view",
            "external": {
                "uri": "https://simonwillison.net/2026/12/test/",
                "title": "Link Title",
                "description": "Summary here",
                "thumb": "https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:3/bafkrei333"
            }
        }), 0);
        let c3 = card3.unwrap();
        assert_eq!(c3.domain, "simonwillison.net");
        assert_eq!(c3.thumb.as_deref(), Some("https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:3/bafkrei333@jpeg"));

        // 4. video#view (thumbnail fallback + HLS playlist video)
        let (imgs4, vid4, _, _) = extract_bsky_embed(&json!({
            "$type": "app.bsky.embed.video#view",
            "thumbnail": "https://video.cdn.bsky.app/hls/did:plc:4/thumb.jpg"
        }), 0);
        assert!(vid4.is_none());
        assert_eq!(imgs4, vec!["https://video.cdn.bsky.app/hls/did:plc:4/thumb.jpg"]);

        let (imgs5, vid5, _, _) = extract_bsky_embed(&json!({
            "$type": "app.bsky.embed.video#view",
            "playlist": "https://video.bsky.app/watch/did:plc:4/playlist.m3u8",
            "thumbnail": "https://video.cdn.bsky.app/hls/did:plc:4/thumb.jpg"
        }), 0);
        assert!(imgs5.is_empty());
        let v5 = vid5.unwrap();
        assert_eq!(v5.url, "https://video.bsky.app/watch/did:plc:4/playlist.m3u8");
        assert_eq!(v5.poster.as_deref(), Some("https://video.cdn.bsky.app/hls/did:plc:4/thumb.jpg"));
    }

    #[test]
    fn parses_jike_next_data_and_keeps_quote_out_of_content_html() {
        let html = r#"<html><head></head><body><script id="__NEXT_DATA__" type="application/json">{
            "props": {
                "pageProps": {
                    "user": { "screenName": "瓦恁", "avatarImage": { "picUrl": "https://cdnv2.ruguoapp.com/av.jpg" } },
                    "posts": [{
                        "id": "post-j1",
                        "type": "REPOST",
                        "content": "很有启发的思考\n\n值得细读。",
                        "createdAt": "2026-12-13T10:00:00.000Z",
                        "pictures": [{ "picUrl": "https://cdnv2.ruguoapp.com/p1.jpg" }],
                        "target": { "id": "orig-1", "content": "Quoted Jike original body", "user": { "screenName": "原作者", "username": "orig" } },
                        "likeCount": 88
                    }]
                }
            }
        }</script></body></html>"#;
        let (name, av, arts) = parse_jike_next_data(|u| format!("/p?u={u}"), "social:jk", "u1", html).unwrap();
        assert_eq!(name, "瓦恁");
        assert_eq!(av.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/av.jpg"));
        assert_eq!(arts.len(), 1);
        let body_html = arts[0].content_html.as_deref().unwrap();
        assert!(body_html.contains("<p>很有启发的思考</p>"));
        assert!(!body_html.contains("Quoted Jike original body"));
        assert_eq!(arts[0].image.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/p1.jpg"));
        let meta: SocialPostMeta = serde_json::from_str(arts[0].social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(meta.platform, "jike");
        assert_eq!(meta.quoted.unwrap().text, "Quoted Jike original body");
    }

    #[test]
    fn parses_weibo_desktop_ajax_mymblog_items() {
        let list = vec![
            json!({
                "idstr": "5001",
                "mblogid": "AbCd1",
                "created_at": "Sat Dec 12 08:00:00 +0800 2026",
                "text_raw": "旧一条微博动态",
                "user": { "screen_name": "雷军", "avatar_hd": "https://tvax1.sinaimg.cn/a.jpg" },
                "retweeted_status": { "idstr": "4999", "text_raw": "被转发的长原博正文不应该污染主正文", "user": { "screen_name": "原博主" } },
                "url_struct": [{ "short_url": "http://t.cn/A6x", "ori_url": "https://mi.com/su7", "url_title": "小米 SU7 介绍" }],
                "attitudes_count": 100
            }),
            json!({
                "idstr": "5002",
                "mblogid": "AbCd2",
                "created_at": "Sun Dec 13 18:00:00 +0800 2026",
                "text_raw": "最新一条微博动态 https://mi.com/video",
                "user": { "screen_name": "雷军", "avatar_hd": "https://tvax1.sinaimg.cn/a.jpg" },
                "pic_ids": ["p1"],
                "pic_infos": {
                    "p1": { "largest": { "url": "https://wx1.sinaimg.cn/large/p1.jpg" } }
                },
                "page_info": {
                    "object_type": "video",
                    "page_pic": { "url": "https://wx1.sinaimg.cn/large/vp.jpg" },
                    "media_info": { "mp4_720p_mp4": "https://f.video.weibocdn.com/test.mp4", "duration": 22 }
                },
                "attitudes_count": 500
            }),
        ];
        let (name, av, arts) =
            parse_weibo_desktop_ajax_list(|u| format!("/p?u={u}"), "social:wb", "1749127163", "1749127163", None, &list);
        assert_eq!(name, "雷军");
        assert!(av.is_some());
        assert_eq!(arts.len(), 2);
        assert_eq!(arts[0].id, "social:wb:5002");
        assert_eq!(arts[0].image.as_deref(), Some("/p?u=https://wx1.sinaimg.cn/large/p1.jpg"));
        assert_eq!(arts[0].video_url.as_deref(), Some("https://f.video.weibocdn.com/test.mp4"));
        assert!(arts[0].content_html.as_deref().unwrap().contains("<a href=\"https://mi.com/video\">"));
        assert_eq!(arts[1].id, "social:wb:5001");
        assert!(!arts[1].content_html.as_deref().unwrap().contains("被转发的长原博正文"));
        let meta1: SocialPostMeta = serde_json::from_str(arts[1].social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(meta1.links[0].title, "小米 SU7 介绍");
    }

    #[test]
    fn parses_jike_auth_from_cookie_pairs_and_bare_token() {
        let full = parse_jike_auth(
            "x-jike-access-token=eyJhbGciOiJIUzI1NiJ9.abc; x-jike-refresh-token=rt_1234567890; x-jike-device-id=dev-42",
        );
        assert_eq!(full.access_token.as_deref(), Some("eyJhbGciOiJIUzI1NiJ9.abc"));
        assert_eq!(full.refresh_token.as_deref(), Some("rt_1234567890"));
        assert_eq!(full.device_id.as_deref(), Some("dev-42"));

        let bare = parse_jike_auth("eyJhbGciOiJIUzI1NiJ9.baretoken");
        assert_eq!(bare.access_token.as_deref(), Some("eyJhbGciOiJIUzI1NiJ9.baretoken"));
        assert_eq!(bare.raw_cookie, "x-jike-access-token=eyJhbGciOiJIUzI1NiJ9.baretoken");

        let empty = parse_jike_auth("   ");
        assert_eq!(empty.access_token, None);
        assert!(empty.raw_cookie.is_empty());
    }

    #[test]
    fn parses_jike_posts_from_api_payload() {
        let user = json!({
            "screenName": "瓦恁",
            "avatarImage": { "picUrl": "https://cdnv2.ruguoapp.com/av.jpg" }
        });
        let posts = vec![json!({
            "id": "api-post-1",
            "type": "ORIGINAL_POST",
            "content": "API 返回的即刻动态",
            "createdAt": "2026-12-14T08:00:00.000Z",
            "pictures": [{ "picUrl": "https://cdnv2.ruguoapp.com/pic1.jpg" }],
            "likeCount": 12,
            "repostCount": 3,
            "commentCount": 4
        })];
        let (name, av, arts) = parse_jike_posts(|u| format!("/p?u={u}"), "social:jk", "u1", &user, &posts);
        assert_eq!(name, "瓦恁");
        assert_eq!(av.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/av.jpg"));
        assert_eq!(arts.len(), 1);
        assert_eq!(arts[0].id, "social:jike:api-post-1");
        assert_eq!(arts[0].image.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/pic1.jpg"));
        let meta: SocialPostMeta = serde_json::from_str(arts[0].social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(meta.likes, 12);
        assert_eq!(meta.reposts, 3);
        assert_eq!(meta.replies, 4);
    }

    #[test]
    fn bluesky_cjk_filter_rejects_partial_kanji_noise() {
        assert!(!bluesky_actor_matches_query("玉伯", "玉之けだま", "tama.bsky.social", "ゲーム"));
        assert!(!bluesky_actor_matches_query("玉伯", "咚伯木", "dong.bsky.social", "人生好可怕"));
        assert!(bluesky_actor_matches_query("玉伯", "玉伯", "yubo.bsky.social", ""));
        assert!(bluesky_actor_matches_query("玉伯", "Lifesinger", "yubo.bsky.social", "这里是玉伯"));
        assert!(bluesky_actor_matches_query("karpathy", "Andrej Karpathy", "karpathy.bsky.social", ""));
    }

    #[test]
    fn bluesky_filter_reasons_reports_all_matched_rules() {
        let reasons = bluesky_filter_reasons(
            Some(&json!([{"val": "porn"}])),
            "玉伯",
            "Bella女王",
            "bellabdsm.bsky.social",
            "#BDSM #戀足",
        );
        assert_eq!(reasons, vec!["官方NSFW标签", "本地NSFW规则", "中文子串未命中"]);

        let clean = bluesky_filter_reasons(
            Some(&json!([])),
            "玉伯",
            "玉伯",
            "yubo.bsky.social",
            "技术博客",
        );
        assert!(clean.is_empty());
    }

    #[test]
    fn parses_readwise_leaderboard_html_entries() {
        let html = r#"
            <ol>
                <li><a href="https://twitter.com/@orangebook_">@orangebook_</a> (19077 saves)</li>
                <li><a href="https://twitter.com/@sahilbloom">@sahilbloom</a> (23449 saves)</li>
                <li><a href="https://twitter.com/@justinsaas">@justinsaas</a> (8686 saves)</li>
                <li><a href="https://twitter.com/@shaneaparrish">@shaneaparrish</a> (10866 saves)</li>
                <li><a href="https://x.com/dotey">@dotey</a> (7134 saves)</li>
                <li><a href="https://twitter.com/@somehandle">@somehandle</a> (1200 saves)</li>
            </ol>
        "#;
        let items = parse_readwise_leaderboard_html(html, "threads");
        assert_eq!(items.len(), 5);
        assert_eq!(items[0].handle, "@sahilbloom");
        assert_eq!(items[0].name, "Sahil Bloom");
        assert_eq!(items[0].input_url, "https://x.com/sahilbloom");
        assert_eq!(items[0].followers.as_deref(), Some("2.3万 次 Readwise 收藏"));
        assert_eq!(items[0].category, "Readwise #1 · 长推榜");
        assert_eq!(items[1].handle, "@thejustinwelsh");
        assert_eq!(items[1].name, "Justin Welsh");
        assert_eq!(items[1].input_url, "https://x.com/thejustinwelsh");
        assert_eq!(items[2].handle, "@farnamstreet");
        assert!(items[2].name.contains("Farnam Street"));
        assert_eq!(items[3].name, "宝玉");
        assert_eq!(items[3].followers.as_deref(), Some("7134 次 Readwise 收藏"));
        assert_eq!(items[4].name, "@somehandle");
    }

    #[test]
    fn normalizes_pasted_xhs_share_text_and_protocol_relative_media() {
        let dirty = "76 复制打开小红书：https://www.xiaohongshu.com/explore/6b1fa1a5000000000d0396d5？xsec_token=ABUJI&xsec_source=pc_feed，快来看";
        assert_eq!(
            normalize_pasted_url(dirty),
            "https://www.xiaohongshu.com/explore/6b1fa1a5000000000d0396d5?xsec_token=ABUJI&xsec_source=pc_feed"
        );
        assert_eq!(
            normalize_social_media_url("//picasso-static.xiaohongshu.com/fe-platform/demo.png"),
            "https://picasso-static.xiaohongshu.com/fe-platform/demo.png"
        );
    }

    #[test]
    fn resolves_jike_topic_urls_and_prefixes() {
        let t1 = resolve_social_target("https://web.okjike.com/topic/5be41ae2a666f100171b2429");
        assert_eq!(
            t1,
            Some(SocialTarget::JikeTopic {
                id: "5be41ae2a666f100171b2429".into()
            })
        );
        let t2 = resolve_social_target("https://web.okjike.com/topic/5be41ae2a666f100171b2429/selected").unwrap();
        assert_eq!(t2.platform(), "jike");
        assert_eq!(
            t2.canonical_url(),
            "https://web.okjike.com/topic/5be41ae2a666f100171b2429"
        );
        assert!(t2.handle_label().starts_with("圈子:"));

        let t3 = resolve_social_target("https://m.okjike.com/topics/abc123").unwrap();
        assert_eq!(
            t3,
            SocialTarget::JikeTopic {
                id: "abc123".into()
            }
        );
        let t4 = resolve_social_target("jike:topic:xyz789").unwrap();
        assert_eq!(
            t4,
            SocialTarget::JikeTopic {
                id: "xyz789".into()
            }
        );
    }

    #[test]
    fn parses_jike_integrate_search_users_and_topics() {
        let payload = json!({
            "data": [
                { "type": "SECTION_HEADER", "title": "用户" },
                {
                    "type": "USER_SECTION",
                    "items": [
                        {
                            "username": "82D23B32-CF36-4C59-AD6F-D05E3552CBF3",
                            "screenName": "瓦恁",
                            "briefIntro": "即刻 CEO",
                            "avatarImage": { "thumbnailUrl": "https://cdnv2.ruguoapp.com/u1.jpg" },
                            "statsCount": { "followedCount": 125000 }
                        }
                    ]
                },
                {
                    "type": "ORIGINAL_POST",
                    "id": "post-skip-1",
                    "content": "帖子不应出现在人选卡片中"
                },
                {
                    "type": "TOPIC",
                    "id": "5be41ae2a666f100171b2429",
                    "content": "AI 探索者",
                    "briefIntro": "讨论大模型与独立产品",
                    "subscribersDescription": "3.2万 位即友",
                    "squarePicture": { "smallPicUrl": "https://cdnv2.ruguoapp.com/t1.jpg" }
                },
                {
                    "type": "TOPIC",
                    "id": "5be41ae2a666f100171b2429",
                    "content": "AI 探索者（重复去重）"
                }
            ]
        });
        let items = parse_jike_integrate_search(|u| format!("/p?u={u}"), &payload);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].platform, "jike");
        assert_eq!(items[0].name, "瓦恁");
        assert_eq!(items[0].category, "即刻用户");
        assert_eq!(items[0].followers.as_deref(), Some("12.5万 关注"));
        assert_eq!(
            items[0].input_url,
            "https://web.okjike.com/u/82D23B32-CF36-4C59-AD6F-D05E3552CBF3"
        );
        assert_eq!(items[1].name, "AI 探索者");
        assert_eq!(items[1].category, "即刻圈子");
        assert_eq!(items[1].handle, "即刻圈子");
        assert_eq!(items[1].followers.as_deref(), Some("3.2万 位即友"));
        assert_eq!(
            items[1].input_url,
            "https://web.okjike.com/topic/5be41ae2a666f100171b2429"
        );
    }

    #[test]
    fn parses_jike_topics_search_results() {
        let payload = json!({
            "data": [
                {
                    "id": "topic-1",
                    "content": "独立开发者",
                    "briefIntro": "做自己的小产品",
                    "subscribersCount": 8900,
                    "squarePicture": { "picUrl": "https://cdnv2.ruguoapp.com/tp1.jpg" }
                }
            ]
        });
        let items = parse_jike_topics_search(|u| format!("/p?u={u}"), &payload);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "jike:topic:topic-1");
        assert_eq!(items[0].followers.as_deref(), Some("8900 位即友"));
        assert_eq!(items[0].avatar.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/tp1.jpg"));
    }

    #[test]
    fn parses_jike_topic_posts_with_per_post_authors() {
        let topic = json!({
            "id": "topic-ai",
            "content": "AI 产品观察",
            "squarePicture": { "picUrl": "https://cdnv2.ruguoapp.com/topic.jpg" }
        });
        let posts = vec![
            json!({
                "id": "tp-1",
                "type": "ORIGINAL_POST",
                "content": "第一条圈子动态",
                "createdAt": "2026-12-14T08:00:00.000Z",
                "user": {
                    "username": "user-a-uuid",
                    "screenName": "即友甲",
                    "avatarImage": { "picUrl": "https://cdnv2.ruguoapp.com/a.jpg" }
                }
            }),
            json!({
                "id": "tp-2",
                "type": "ORIGINAL_POST",
                "content": "第二条圈子动态",
                "createdAt": "2026-12-14T09:00:00.000Z",
                "user": {
                    "username": "user-b-uuid",
                    "screenName": "即友乙",
                    "avatarImage": { "picUrl": "https://cdnv2.ruguoapp.com/b.jpg" }
                }
            }),
        ];
        let (title, av, arts) = parse_jike_topic_posts(
            |u| format!("/p?u={u}"),
            "social:topic",
            "topic-ai",
            &topic,
            &posts,
        );
        assert_eq!(title, "AI 产品观察");
        assert_eq!(av.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/topic.jpg"));
        assert_eq!(arts.len(), 2);
        assert_eq!(arts[0].source_name, "AI 产品观察");
        let meta0: SocialPostMeta = serde_json::from_str(arts[0].social_meta_json.as_deref().unwrap()).unwrap();
        let meta1: SocialPostMeta = serde_json::from_str(arts[1].social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(meta0.author, "即友甲");
        assert_eq!(meta0.avatar.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/a.jpg"));
        assert_eq!(meta1.author, "即友乙");
        assert_eq!(meta1.avatar.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/b.jpg"));
    }

    #[test]
    fn parses_jike_following_users_and_subscribed_topics() {
        let raw_users = vec![
            json!({
                "username": "u-uuid-1",
                "screenName": "歸藏",
                "briefIntro": "AI 与设计",
                "statsCount": { "followedCount": 42000 }
            }),
            json!({
                "username": "u-uuid-1",
                "screenName": "歸藏重复"
            }),
        ];
        let raw_topics = vec![json!({
            "id": "top-1",
            "content": "产品沉思录",
            "subscribersDescription": "5.6万 位即友"
        })];
        let users = parse_jike_following_users(|u| u.to_string(), &raw_users);
        let topics = parse_jike_subscribed_topics(|u| u.to_string(), &raw_topics);
        assert_eq!(users.len(), 1);
        assert_eq!(users[0].category, "已关注即友");
        assert_eq!(users[0].followers.as_deref(), Some("4.2万 关注"));
        assert_eq!(topics.len(), 1);
        assert_eq!(topics[0].category, "已加入圈子");
        assert_eq!(topics[0].input_url, "https://web.okjike.com/topic/top-1");
    }

    #[test]
    fn parses_jike_video_placeholder_and_resolved_video_urls() {
        let user = json!({
            "screenName": "即友视频测试",
            "avatarImage": { "picUrl": "https://cdnv2.ruguoapp.com/av.jpg" }
        });
        let posts = vec![
            json!({
                "id": "vid-pending-1",
                "type": "ORIGINAL_POST",
                "content": "只带 video 元数据但暂未返回播放 URL 的视频动态",
                "createdAt": "2026-12-14T10:00:00.000Z",
                "video": {
                    "type": "video",
                    "duration": 42,
                    "thumbnailUrl": "https://cdnv2.ruguoapp.com/thumb1.jpg"
                }
            }),
            json!({
                "id": "vid-ready-2",
                "type": "ORIGINAL_POST",
                "content": "已填充直链的视频动态",
                "createdAt": "2026-12-14T11:00:00.000Z",
                "video": {
                    "url": "https://cdnv2.ruguoapp.com/stream2.mp4",
                    "picUrl": "https://cdnv2.ruguoapp.com/thumb2.jpg",
                    "duration": 15000
                }
            }),
        ];
        let (_, _, arts) = parse_jike_posts(|u| format!("/p?u={u}"), "social:jk", "u1", &user, &posts);
        assert_eq!(arts.len(), 2);

        assert_eq!(arts[0].video_url.as_deref(), Some("jike-video://ORIGINAL_POST/vid-pending-1"));
        assert_eq!(arts[0].image.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/thumb1.jpg"));
        let meta0: SocialPostMeta = serde_json::from_str(arts[0].social_meta_json.as_deref().unwrap()).unwrap();
        let v0 = meta0.video.unwrap();
        assert_eq!(v0.url, "jike-video://ORIGINAL_POST/vid-pending-1");
        assert_eq!(v0.poster.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/thumb1.jpg"));
        assert_eq!(v0.duration_ms, Some(42_000));

        assert_eq!(arts[1].video_url.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/stream2.mp4"));
        let meta1: SocialPostMeta = serde_json::from_str(arts[1].social_meta_json.as_deref().unwrap()).unwrap();
        let v1 = meta1.video.unwrap();
        assert_eq!(v1.duration_ms, Some(15_000));
        assert_eq!(v1.poster.as_deref(), Some("/p?u=https://cdnv2.ruguoapp.com/thumb2.jpg"));
    }

    #[test]
    fn parses_jike_repost_target_images_and_video_even_with_empty_quote_text() {
        let user = json!({ "screenName": "转发测试" });
        let posts = vec![json!({
            "id": "repost-1",
            "type": "REPOST",
            "content": "转发看看",
            "createdAt": "2026-12-14T12:00:00.000Z",
            "target": {
                "id": "orig-media-1",
                "type": "ORIGINAL_POST",
                "content": "",
                "user": { "screenName": "原视频作者", "username": "orig-uuid" },
                "pictures": [{ "picUrl": "https://cdn.jellow.site/q1.jpg" }],
                "video": {
                    "url": "https://cdnv2.ruguoapp.com/qvid.mp4",
                    "thumbnailUrl": "https://cdn.jellow.site/qthumb.jpg",
                    "duration": 18
                }
            }
        })];
        let (_, _, arts) = parse_jike_posts(|u| format!("/p?u={u}"), "social:jk", "u1", &user, &posts);
        assert_eq!(arts.len(), 1);
        assert_eq!(arts[0].image.as_deref(), Some("/p?u=https://cdn.jellow.site/q1.jpg"));
        let meta: SocialPostMeta = serde_json::from_str(arts[0].social_meta_json.as_deref().unwrap()).unwrap();
        let q = meta.quoted.expect("quoted media repost should be preserved");
        assert_eq!(q.images, vec!["/p?u=https://cdn.jellow.site/q1.jpg"]);
        let qv = q.video.expect("quoted video should be extracted");
        assert_eq!(qv.url, "/p?u=https://cdnv2.ruguoapp.com/qvid.mp4");
        assert_eq!(qv.poster.as_deref(), Some("/p?u=https://cdn.jellow.site/qthumb.jpg"));
        assert_eq!(qv.duration_ms, Some(18_000));
    }

    #[test]
    fn resolves_substack_mastodon_and_reddit_targets() {
        assert!(matches!(
            resolve_social_target("https://oneusefulthing.substack.com"),
            Some(SocialTarget::Substack { ref host }) if host == "oneusefulthing.substack.com"
        ));
        assert!(matches!(
            resolve_social_target("https://fedi.simonwillison.net/@simon"),
            Some(SocialTarget::DirectFeed { ref platform, ref url, .. })
                if platform == "mastodon" && url == "https://fedi.simonwillison.net/@simon.rss"
        ));
        assert!(matches!(
            resolve_social_target("r/ClaudeAI"),
            Some(SocialTarget::RedditSub { ref sub }) if sub == "ClaudeAI"
        ));
    }

    fn base_social_article(id: &str, body_html: &str, meta: SocialPostMeta) -> RssArticle {
        RssArticle {
            id: id.to_string(),
            source_id: "preview-social:test".to_string(),
            source_name: meta.author.clone(),
            origin: "social".to_string(),
            title: "Test Post".to_string(),
            title_zh: None,
            summary: String::new(),
            link: "https://example.com/post/1".to_string(),
            image: None,
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: 1_700_000_000_000,
            content_html: Some(body_html.to_string()),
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
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        }
    }

    #[test]
    fn formats_x_quoted_and_link_card_without_duplicating_already_embedded_quote() {
        let meta = SocialPostMeta {
            platform: "x".to_string(),
            author: "Alex".to_string(),
            handle: "@alexbooks".to_string(),
            quoted: Some(SocialQuotedPost {
                author: "Paul".to_string(),
                handle: "@paulg".to_string(),
                text: "Write essays to test ideas before turning them into books.".to_string(),
                url: Some("https://x.com/paulg/status/999".to_string()),
                images: vec![],
                video: None,
                ..Default::default()
            }),
            link_card: Some(SocialLinkCard {
                url: "https://paulgraham.com/useful.html".to_string(),
                title: "How to Write Usefully".to_string(),
                description: "An essay on writing clearly.".to_string(),
                thumb: None,
                domain: "paulgraham.com".to_string(),
            }),
            ..Default::default()
        };
        let art = base_social_article(
            "social:x:123",
            "<p>Great point on testing book ideas early.</p>",
            meta.clone(),
        );
        let out = format_article_content_with_social(&art);
        assert!(out.contains("【来源平台：X · 作者：Alex (@alexbooks)】"));
        assert!(out.contains("Great point on testing book ideas early."));
        assert!(out.contains("【引用原帖 · Paul (@paulg)】"));
        assert!(out.contains("Write essays to test ideas before turning them into books."));
        assert!(out.contains("【附带链接】How to Write Usefully（paulgraham.com）"));

        // When body already contains quoted text prefix, do not duplicate
        let dup_art = base_social_article(
            "social:x:124",
            "<p>Write essays to test ideas before turning them into books. Agreed!</p>",
            meta,
        );
        let dup_out = format_article_content_with_social(&dup_art);
        assert!(!dup_out.contains("【引用原帖"));
    }

    #[test]
    fn formats_jike_repost_with_empty_body_xiaohongshu_images_and_reddit_link() {
        let jike_meta = SocialPostMeta {
            platform: "jike".to_string(),
            author: "即友".to_string(),
            handle: "jike:u1".to_string(),
            is_repost: true,
            repost_by: Some("即友".to_string()),
            quoted: Some(SocialQuotedPost {
                author: "原作者".to_string(),
                handle: "jike:orig".to_string(),
                text: "好的产品把复杂留给自己，把确定性留给用户。".to_string(),
                url: Some("https://m.okjike.com/originalPosts/1".to_string()),
                images: vec![],
                video: None,
                ..Default::default()
            }),
            ..Default::default()
        };
        let jike_art = base_social_article("social:jike:1", "<p></p>", jike_meta);
        let jike_out = format_article_content_with_social(&jike_art);
        assert!(jike_out.contains("【来源平台：即刻 · 作者：即友 (jike:u1)】（转发自：即友）"));
        assert!(jike_out.contains("【引用原帖 · 原作者 (jike:orig)】"));
        assert!(jike_out.contains("好的产品把复杂留给自己"));

        let xhs_meta = SocialPostMeta {
            platform: "xiaohongshu".to_string(),
            author: "乔木".to_string(),
            handle: "xhs:123".to_string(),
            images: vec![
                "https://sns-img-bd.xhscdn.com/a.jpg".to_string(),
                "https://sns-img-bd.xhscdn.com/b.jpg".to_string(),
            ],
            ..Default::default()
        };
        let xhs_art = base_social_article("clip:xhs1", "<p>周末读书笔记</p>", xhs_meta);
        let xhs_out = format_article_content_with_social(&xhs_art);
        assert!(xhs_out.contains("【来源平台：小红书 · 作者：乔木 (xhs:123)】"));
        assert!(xhs_out.contains("（附带 2 张配图）"));

        let reddit_meta = SocialPostMeta {
            platform: "reddit".to_string(),
            author: "r/LocalLLaMA".to_string(),
            handle: "r/LocalLLaMA".to_string(),
            links: vec![SocialLinkCard {
                url: "https://arxiv.org/abs/2501.00001".to_string(),
                title: "Fast Local Quantization".to_string(),
                description: "4-bit inference benchmarks.".to_string(),
                thumb: None,
                domain: "arxiv.org".to_string(),
            }],
            ..Default::default()
        };
        let reddit_art = base_social_article(
            "social:reddit:1",
            "<p>Benchmarks on M4 Max look very promising.</p>",
            reddit_meta,
        );
        let reddit_out = format_article_content_with_social(&reddit_art);
        assert!(reddit_out.contains("【来源平台：Reddit · 作者：r/LocalLLaMA (r/LocalLLaMA)】"));
        assert!(reddit_out.contains("【附带链接】Fast Local Quantization（arxiv.org）"));
    }

    #[test]
    fn weibo_desktop_post_url_does_not_resolve_as_profile_and_supertopic_resolves() {
        assert_eq!(
            resolve_social_target("https://weibo.com/1749127163/PcAbCdEfG"),
            None
        );
        assert_eq!(
            resolve_social_target("https://weibo.com/1749127163"),
            Some(SocialTarget::WeiboUid { uid: "1749127163".into() })
        );
        assert_eq!(
            resolve_social_target("https://weibo.com/p/100808abc123456"),
            Some(SocialTarget::WeiboSuperTopic { container_id: "100808abc123456".into() })
        );
    }

    #[test]
    fn parses_weibo_mix_media_pure_image_repost_and_chinese_dates() {
        let list = vec![json!({
            "idstr": "6001",
            "mblogid": "PcMix01",
            "text_raw": "图文混排转发...展开",
            "created_at": "昨天 14:30",
            "user": { "idstr": "1749127163", "screen_name": "博主A" },
            "mix_media_info": {
                "items": [
                    { "type": "pic", "data": { "largest": { "url": "https://wx1.sinaimg.cn/large/m1.jpg" } } },
                    { "type": "video", "data": {
                        "page_pic": { "url": "https://wx1.sinaimg.cn/large/vp.jpg" },
                        "media_info": { "playback_list": [{ "play_info": { "url": "https://f.video.weibocdn.com/mix.mp4" } }] }
                    }}
                ]
            },
            "retweeted_status": {
                "idstr": "5999",
                "text_raw": "",
                "user": { "screen_name": "原图博主" },
                "pic_ids": ["p1"],
                "pic_infos": { "p1": { "largest": { "url": "https://wx2.sinaimg.cn/large/rt1.jpg" } } }
            }
        })];
        let (_, _, arts) = parse_weibo_desktop_ajax_list(
            |u| u.to_string(),
            "social:wb",
            "1749127163",
            "博主A",
            None,
            &list,
        );
        assert_eq!(arts.len(), 1);
        assert_eq!(arts[0].title, "图文混排转发");
        assert_eq!(arts[0].video_url.as_deref(), Some("https://f.video.weibocdn.com/mix.mp4"));
        let meta: SocialPostMeta = serde_json::from_str(arts[0].social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(meta.images, vec!["https://wx1.sinaimg.cn/large/m1.jpg"]);
        let q = meta.quoted.expect("pure-image retweeted_status must be preserved");
        assert_eq!(q.images, vec!["https://wx2.sinaimg.cn/large/rt1.jpg"]);

        assert!(parse_weibo_time_ms("30秒前") > 0);
        assert!(parse_weibo_time_ms("昨天 14:30") > 0);
        assert!(parse_weibo_time_ms("2026-12-01") > 0);
    }

    #[test]
    fn zhihu_column_prefix_and_single_post_detection_work() {
        assert_eq!(
            resolve_social_target("zhihu:column:c_123456"),
            Some(SocialTarget::ZhihuColumn { id: "c_123456".into() })
        );
        assert!(is_single_post_url("https://www.zhihu.com/pin/11223344"));
        assert!(is_single_post_url("https://www.zhihu.com/p/998877"));
        assert!(is_single_post_url("https://zhuanlan.zhihu.com/p/998877"));
        assert!(!is_single_post_url("https://www.zhihu.com/people/zhang-jia-wei"));
    }

    #[test]
    fn weibo_parsers_prefer_embedded_longtext_and_record_truncation_flags() {
        let list = vec![
            json!({
                "idstr": "7001",
                "mblogid": "PcFull01",
                "isLongText": true,
                "text_raw": "截断内容...",
                "longText": { "longTextContent": "这是内嵌的完整长文第一段。<br/>这是第二段内容。" },
                "created_at": "2026-12-01",
                "user": { "idstr": "1001", "screen_name": "博主甲" }
            }),
            json!({
                "idstr": "7002",
                "mblogid": "PcCut02",
                "isLongText": true,
                "text_raw": "未能展开的截断正文...展开",
                "created_at": "2026-12-01",
                "user": { "idstr": "1001", "screen_name": "博主甲" },
                "retweeted_status": {
                    "idstr": "6990",
                    "isLongText": true,
                    "text_raw": "被截断的引用正文...全文",
                    "user": { "screen_name": "原博主" }
                }
            }),
        ];
        let (_, _, arts) = parse_weibo_desktop_ajax_list(
            |u| u.to_string(),
            "social:wb",
            "1001",
            "博主甲",
            None,
            &list,
        );
        let full = arts.iter().find(|a| a.id == "social:wb:7001").unwrap();
        assert!(full.content_html.as_deref().unwrap().contains("这是内嵌的完整长文第一段"));
        assert!(full.content_html.as_deref().unwrap().contains("这是第二段内容"));
        let full_meta: SocialPostMeta = serde_json::from_str(full.social_meta_json.as_deref().unwrap()).unwrap();
        assert!(!full_meta.truncated);
        assert!(full_meta.longtext_checked);

        let cut = arts.iter().find(|a| a.id == "social:wb:7002").unwrap();
        let cut_meta: SocialPostMeta = serde_json::from_str(cut.social_meta_json.as_deref().unwrap()).unwrap();
        assert!(cut_meta.truncated);
        assert!(!cut_meta.longtext_checked);
        assert!(cut_meta.quoted.as_ref().unwrap().truncated);
    }

    #[test]
    fn parses_reddit_listing_json_with_self_post_and_external_link() {
        let listing = serde_json::json!({
            "kind": "Listing",
            "data": {
                "children": [
                    {
                        "kind": "t3",
                        "data": {
                            "id": "abc123",
                            "title": "New 8B quantization benchmark",
                            "author": "llama_fan",
                            "subreddit_name_prefixed": "r/LocalLLaMA",
                            "permalink": "/r/LocalLLaMA/comments/abc123/new_8b_quantization_benchmark/",
                            "created_utc": 1797600000.0,
                            "is_self": true,
                            "selftext": "Line 1\n\nLine 2",
                            "score": 412,
                            "num_comments": 88,
                            "link_flair_text": "Benchmark"
                        }
                    },
                    {
                        "kind": "t3",
                        "data": {
                            "id": "def456",
                            "title": "Open-source inference engine v2",
                            "author": "builder",
                            "subreddit_name_prefixed": "r/LocalLLaMA",
                            "permalink": "/r/LocalLLaMA/comments/def456/open_source_inference/",
                            "url_overridden_by_dest": "https://github.com/example/infer",
                            "domain": "github.com",
                            "created_utc": 1797601000.0,
                            "is_self": false,
                            "score": 95,
                            "num_comments": 14,
                            "preview": {
                                "images": [{ "source": { "url": "https://preview.redd.it/demo.png?width=640&amp;auto=webp" } }]
                            }
                        }
                    },
                    {
                        "kind": "t3",
                        "data": {
                            "id": "promo1",
                            "title": "Promoted ad",
                            "promoted": true
                        }
                    }
                ]
            }
        });
        let arts = parse_reddit_listing_json("social:rd", "r/LocalLLaMA", &listing);
        assert_eq!(arts.len(), 2);
        assert_eq!(arts[0].id, "social:rd:reddit:abc123");
        assert_eq!(
            arts[0].link,
            "https://www.reddit.com/r/LocalLLaMA/comments/abc123/new_8b_quantization_benchmark/"
        );
        assert!(arts[0].content_html.as_deref().unwrap().contains("[Benchmark]"));
        let m0: SocialPostMeta = serde_json::from_str(arts[0].social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(m0.platform, "reddit");
        assert_eq!(m0.author, "u/llama_fan");
        assert_eq!(m0.likes, 412);
        assert_eq!(m0.replies, 88);

        let m1: SocialPostMeta = serde_json::from_str(arts[1].social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(m1.link_card.as_ref().unwrap().domain, "github.com");
        assert_eq!(m1.images, vec!["https://preview.redd.it/demo.png?width=640&auto=webp"]);
    }

    #[test]
    fn parses_reddit_subscribed_subreddits_and_user_profiles() {
        assert_eq!(
            extract_reddit_cookie_value("csv=2; token_v2=abc.def.ghi; loid=123", "token_v2").as_deref(),
            Some("abc.def.ghi")
        );
        let listing = json!({
            "kind": "Listing",
            "data": {
                "after": "t5_next99",
                "children": [
                    {
                        "kind": "t5",
                        "data": {
                            "display_name": "ObsidianMD",
                            "display_name_prefixed": "r/ObsidianMD",
                            "subreddit_type": "public",
                            "title": "Obsidian",
                            "public_description": "Official Obsidian subreddit",
                            "subscribers": 385060,
                            "community_icon": "https://styles.redditmedia.com/icon.png?a=1&amp;b=2"
                        }
                    },
                    {
                        "kind": "t5",
                        "data": {
                            "display_name": "u_karpathy",
                            "display_name_prefixed": "u/karpathy",
                            "subreddit_type": "user",
                            "title": "Andrej Karpathy",
                            "public_description": "AI researcher",
                            "subscribers": 12000,
                            "icon_img": "https://styles.redditmedia.com/u.png"
                        }
                    }
                ]
            }
        });
        let (users, topics, after) = parse_reddit_subscribed_listing(|u| u.to_string(), &listing);
        assert_eq!(after.as_deref(), Some("t5_next99"));
        assert_eq!(topics.len(), 1);
        assert_eq!(topics[0].id, "reddit:sub:obsidianmd");
        assert_eq!(topics[0].name, "r/ObsidianMD");
        assert_eq!(topics[0].input_url, "https://www.reddit.com/r/ObsidianMD");
        assert_eq!(
            topics[0].avatar.as_deref(),
            Some("https://styles.redditmedia.com/icon.png?a=1&b=2")
        );
        assert_eq!(users.len(), 1);
        assert_eq!(users[0].id, "reddit:user:karpathy");
        assert_eq!(users[0].handle, "u/karpathy");
        assert_eq!(users[0].input_url, "https://www.reddit.com/user/karpathy");
    }

    #[test]
    fn reddit_logout_rejects_receipts_from_the_previous_revision() {
        let mut revision = RedditCredentialRevision::default();
        let request = revision.0;
        assert!(revision.permits(Some(request)));
        revision.changed();
        assert!(!revision.permits(Some(request)));
        revision.changed();
        assert!(!revision.permits(Some(request)));
        assert!(revision.permits(None));
    }

    #[test]
    fn parses_reddit_user_profile_from_oauth_and_www_me_json() {
        let oauth_me = json!({
            "name": "spez",
            "snoovatar_img": "https://styles.redditmedia.com/av.png?a=1&amp;b=2"
        });
        assert_eq!(
            parse_reddit_user_profile(|u| u.to_string(), &oauth_me),
            Some((
                "u/spez".to_string(),
                Some("https://styles.redditmedia.com/av.png?a=1&b=2".to_string())
            ))
        );

        let www_me = json!({
            "kind": "t2",
            "data": {
                "name": "sip_reader",
                "icon_img": "https://styles.redditmedia.com/icon.png"
            }
        });
        assert_eq!(
            parse_reddit_user_profile(|u| u.to_string(), &www_me),
            Some((
                "u/sip_reader".to_string(),
                Some("https://styles.redditmedia.com/icon.png".to_string())
            ))
        );

        assert_eq!(parse_reddit_user_profile(|u| u.to_string(), &json!({})), None);
        assert_eq!(
            parse_reddit_user_profile(|u| u.to_string(), &json!({ "data": {} })),
            None
        );
    }
}
