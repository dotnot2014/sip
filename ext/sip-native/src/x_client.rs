/**
 * [INPUT]: depends on state::SipState, rss_db::RssArticle, social::{clean_social_text, domain_from_url, normalize_social_media_url, plain_social_text_to_html, KEY_X_COOKIE, SocialLinkCard, SocialPostMeta, SocialQuotedPost, SocialVideoMeta}, social_filter::{is_nsfw_post_text, is_x_tweet_sensitive, is_x_user_sensitive}, x_bookmarks::{XBookmarkInput, XExternalUrl, XMediaItem, XMetrics, XQuotedTweet}, reqwest, regex, serde_json, chrono, tokio
 * [OUTPUT]: exports X Cookie direct GraphQL client (UserByScreenName, UserTweets, Bookmarks, DeleteBookmark, TweetResultByRestId, native typeahead user search), unified X Article DraftJS-to-HTML extractor (`extract_x_article`) & on-demand hydrator (`needs_x_article_hydration`/`hydrate_x_article`), single-tweet structured clipper (FxTwitter -> Syndication -> GraphQL with MP4 video/media/quote/card extraction), self-healing queryId discovery, and 4-layer account safety guardrails (per-handle cooldown, serial jitter pacing, 429/401/403 circuit breaker)
 * [POS]: Dedicated X authenticated timeline & bookmarks engine in ext/sip-native isolating GraphQL protocol and anti-rate-limit protections
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::RssArticle;
use crate::social::{
    clean_social_text, domain_from_url, normalize_social_media_url, plain_social_text_to_html,
    SocialLinkCard, SocialPostMeta, SocialQuotedPost, SocialVideoMeta, KEY_X_COOKIE,
};
use crate::state::SipState;
use crate::x_bookmarks::{XBookmarkInput, XExternalUrl, XMediaItem, XMetrics, XQuotedTweet};
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// X's public static web client bearer token (embedded in x.com main JS bundle, not a user secret).
const X_WEB_BEARER: &str = "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

const TWITTER_OPENAPI_PLACEHOLDER_URL: &str =
    "https://raw.githubusercontent.com/fa0311/twitter-openapi/refs/heads/main/src/config/placeholder.json";

const DEFAULT_USER_BY_SCREEN_NAME_QID: &str = "AMIBMjtxEEATh4z8V9GtRg";
const DEFAULT_USER_TWEETS_QID: &str = "7_KBXBpG0zBPRN6UCIV0-w";
const FALLBACK_USER_BY_SCREEN_NAME_QIDS: &[&str] = &[
    "AMIBMjtxEEATh4z8V9GtRg",
    "xmU6X_CKVnQ5lSrCbAmJsg",
    "G3KGOASz96M-Qu0nwmGXNg",
    "NimuplG1OB7Fd2btCLdBOw",
];
const FALLBACK_USER_TWEETS_QIDS: &[&str] = &[
    "7_KBXBpG0zBPRN6UCIV0-w",
    "QWF3SzpHmykQHsQMixG0cg",
    "V1ze5q3ijDS1VeLwFR0m7g",
];
const FALLBACK_BOOKMARKS_QIDS: &[&str] = &[
    "fjf5b5Lu82lYMSBRhppK2g",
    "tmd4ifV8RHltL8ygqrZTvw",
    "qToeLeMs43Q8cr7tVTAmaQ",
    "xLjCVdfNFzrPYl2OCLinKZ",
];
const FALLBACK_DELETE_BOOKMARK_QIDS: &[&str] = &["Wlmlj2-xzyS1GN3a6cj-mQ"];
const FALLBACK_TWEET_RESULT_QIDS: &[&str] = &[
    "zAz976NF5LPeVutVeUaaig",
    "0hWvDhmW8YQ-S_ib3azIrw",
    "aFvUsJm2c-oDkJV75blV6g",
];

const HANDLE_COOLDOWN_SECS: u64 = 15 * 60; // Guardrail 1: 15-min per-handle cooldown
const SERIAL_PACE_MS: u64 = 2200; // Guardrail 2: >= 2.2s serial spacing between requests
const CIRCUIT_BREAK_SECS: i64 = 60 * 60; // Guardrail 3: 60-min circuit breaker on 429/401/403

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedXCookie {
    pub auth_token: String,
    pub ct0: Option<String>,
    pub raw_cookie: String,
}

#[derive(Default)]
struct XGuardState {
    /// Handle (lowercase) -> last successful fetch instant
    handle_last_fetch: HashMap<String, Instant>,
    /// Handle (lowercase) -> cached numeric rest_id (avoids repeating UserByScreenName)
    rest_id_cache: HashMap<String, String>,
    /// Dynamic queryId & features cache discovered from twitter-openapi / x.com bundles
    qid_user_by_screen_name: Option<String>,
    qid_user_tweets: Option<String>,
    qid_bookmarks: Option<String>,
    qid_delete_bookmark: Option<String>,
    qid_tweet_result: Option<String>,
    op_features: HashMap<String, String>,
    qid_fetched_at: Option<Instant>,
    /// Circuit breaker (epoch secs) when X returns 429 / 401 / 403
    circuit_open_until_epoch: i64,
    circuit_reason: String,
}

static GUARD: Lazy<Mutex<XGuardState>> = Lazy::new(|| Mutex::new(XGuardState::default()));
static SERIAL_PACE_LOCK: Lazy<tokio::sync::Mutex<Option<Instant>>> =
    Lazy::new(|| tokio::sync::Mutex::new(None));

/// Parses either a full browser Cookie string (`auth_token=...; ct0=...`),
/// `auth_token=...` lines, or a raw 40-char hex `auth_token`.
pub fn parse_x_cookie(raw: &str) -> Option<ParsedXCookie> {
    let mut trimmed = raw.trim();
    if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("cookie:") {
        trimmed = trimmed[7..].trim();
    }
    if trimmed.is_empty() {
        return None;
    }
    let mut auth_token = String::new();
    let mut ct0: Option<String> = None;

    if trimmed.contains('=') {
        for part in trimmed.split(|c| c == ';' || c == '\n') {
            let p = part.trim();
            if let Some((k, v)) = p.split_once('=') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim().trim_matches('"').trim_matches('\'').to_string();
                if val.is_empty() {
                    continue;
                }
                if key == "auth_token" {
                    auth_token = val;
                } else if key == "ct0" {
                    ct0 = Some(val);
                }
            }
        }
    } else if trimmed.len() >= 20 && trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        auth_token = trimmed.to_string();
    }

    if auth_token.is_empty() {
        return None;
    }

    let raw_cookie = match &ct0 {
        Some(c) => format!("auth_token={auth_token}; ct0={c}"),
        None => format!("auth_token={auth_token}"),
    };

    Some(ParsedXCookie {
        auth_token,
        ct0,
        raw_cookie,
    })
}

pub fn circuit_status() -> (bool, i64, String) {
    let now = chrono::Utc::now().timestamp();
    let g = GUARD.lock();
    if g.circuit_open_until_epoch > now {
        (true, g.circuit_open_until_epoch - now, g.circuit_reason.clone())
    } else {
        (false, 0, String::new())
    }
}

pub fn reset_circuit_breaker() {
    let mut g = GUARD.lock();
    g.circuit_open_until_epoch = 0;
    g.circuit_reason.clear();
}

pub fn handle_cooldown_remaining_secs(handle: &str) -> u64 {
    let key = handle.trim().trim_start_matches('@').to_ascii_lowercase();
    let g = GUARD.lock();
    if let Some(last) = g.handle_last_fetch.get(&key) {
        let elapsed = last.elapsed().as_secs();
        if elapsed < HANDLE_COOLDOWN_SECS {
            return HANDLE_COOLDOWN_SECS - elapsed;
        }
    }
    0
}

fn trip_circuit(reason: &str) {
    let until = chrono::Utc::now().timestamp() + CIRCUIT_BREAK_SECS;
    let mut g = GUARD.lock();
    g.circuit_open_until_epoch = until;
    g.circuit_reason = reason.to_string();
}

async fn wait_serial_pace() {
    let mut last_guard = SERIAL_PACE_LOCK.lock().await;
    if let Some(prev) = *last_guard {
        // Deterministic pseudo-jitter (2.2s - 3.0s) without pulling rand crate
        let nanos = chrono::Utc::now().timestamp_subsec_nanos() as u64;
        let jitter_ms = nanos % 800;
        let min_gap = Duration::from_millis(SERIAL_PACE_MS + jitter_ms);
        let elapsed = prev.elapsed();
        if elapsed < min_gap {
            tokio::time::sleep(min_gap - elapsed).await;
        }
    }
    *last_guard = Some(Instant::now());
}

fn user_features_json() -> String {
    if let Some(live) = GUARD.lock().op_features.get("UserByScreenName").cloned() {
        return live;
    }
    json!({
        "hidden_profile_subscriptions_enabled": true,
        "profile_label_improvements_pcf_label_in_post_enabled": true,
        "responsive_web_profile_redirect_enabled": true,
        "rweb_tipjar_consumption_enabled": false,
        "verified_phone_label_enabled": false,
        "subscriptions_verification_info_is_identity_verified_enabled": true,
        "subscriptions_verification_info_verified_since_enabled": true,
        "highlights_tweets_tab_ui_enabled": true,
        "responsive_web_twitter_article_notes_tab_enabled": true,
        "subscriptions_feature_can_gift_premium": false,
        "creator_subscriptions_tweet_preview_api_enabled": true,
        "responsive_web_graphql_timeline_navigation_enabled": true
    })
    .to_string()
}

fn tweets_features_json_for(op: &str) -> String {
    if let Some(live) = GUARD.lock().op_features.get(op).cloned() {
        return live;
    }
    const FLAGS: &[(&str, bool)] = &[
        ("rweb_video_screen_enabled", false),
        ("rweb_cashtags_enabled", true),
        ("profile_label_improvements_pcf_label_in_post_enabled", true),
        ("responsive_web_profile_redirect_enabled", true),
        ("rweb_tipjar_consumption_enabled", false),
        ("verified_phone_label_enabled", false),
        ("creator_subscriptions_tweet_preview_api_enabled", true),
        ("responsive_web_graphql_timeline_navigation_enabled", true),
        ("responsive_web_graphql_exclude_directive_enabled", true),
        ("responsive_web_graphql_skip_user_profile_image_extensions_enabled", false),
        ("premium_content_api_read_enabled", false),
        ("communities_web_enable_tweet_community_results_fetch", true),
        ("c9s_tweet_anatomy_moderator_badge_enabled", true),
        ("responsive_web_grok_analyze_button_fetch_trends_enabled", false),
        ("responsive_web_grok_analyze_post_followups_enabled", true),
        ("rweb_cashtags_composer_attachment_enabled", true),
        ("responsive_web_jetfuel_frame", true),
        ("rweb_sports_post_context_enabled", true),
        ("x_elections_post_context_enabled", true),
        ("responsive_web_grok_share_attachment_enabled", true),
        ("responsive_web_grok_annotations_enabled", true),
        ("articles_preview_enabled", true),
        ("responsive_web_edit_tweet_api_enabled", true),
        ("rweb_conversational_replies_downvote_enabled", false),
        ("graphql_is_translatable_rweb_tweet_is_translatable_enabled", true),
        ("view_counts_everywhere_api_enabled", true),
        ("longform_notetweets_consumption_enabled", true),
        ("responsive_web_twitter_article_tweet_consumption_enabled", true),
        ("content_disclosure_indicator_enabled", true),
        ("content_disclosure_ai_generated_indicator_enabled", true),
        ("responsive_web_grok_show_grok_translated_post", true),
        ("responsive_web_grok_analysis_button_from_backend", true),
        ("post_ctas_fetch_enabled", true),
        ("freedom_of_speech_not_reach_fetch_enabled", true),
        ("standardized_nudges_misinfo", true),
        ("tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled", true),
        ("longform_notetweets_rich_text_read_enabled", true),
        ("longform_notetweets_inline_media_enabled", false),
        ("responsive_web_nested_quote_preview_enabled", true),
        ("responsive_web_grok_image_annotation_enabled", true),
        ("responsive_web_grok_imagine_annotation_enabled", true),
        ("responsive_web_made_on_x_label_enabled", false),
        ("responsive_web_grok_community_note_auto_translation_is_enabled", true),
        ("responsive_web_enhance_cards_enabled", false),
        ("tweetypie_unmention_optimization_enabled", true),
        ("rweb_video_timestamps_enabled", true),
        ("responsive_web_media_download_video_enabled", true),
    ];
    let mut map = serde_json::Map::with_capacity(FLAGS.len());
    for &(k, v) in FLAGS {
        map.insert(k.to_string(), Value::Bool(v));
    }
    Value::Object(map).to_string()
}

fn tweets_features_json() -> String {
    tweets_features_json_for("UserTweets")
}

async fn ensure_ct0(state: &SipState, parsed: &ParsedXCookie) -> Result<(String, String)> {
    if let Some(ref ct0) = parsed.ct0 {
        return Ok((ct0.clone(), parsed.raw_cookie.clone()));
    }
    // Bootstrap ct0 automatically from a single lightweight request with auth_token
    let resp = state
        .http()
        .get("https://x.com/i/api/1.1/account/settings.json")
        .header("Authorization", format!("Bearer {X_WEB_BEARER}"))
        .header("Cookie", &parsed.raw_cookie)
        .header("Referer", "https://x.com/")
        .send()
        .await?;
    for hdr in resp.headers().get_all(reqwest::header::SET_COOKIE) {
        if let Ok(s) = hdr.to_str() {
            if let Some(rest) = s.strip_prefix("ct0=") {
                if let Some(val) = rest.split(';').next().filter(|v| !v.is_empty()) {
                    let cookie = format!("auth_token={}; ct0={val}", parsed.auth_token);
                    return Ok((val.to_string(), cookie));
                }
            }
        }
    }
    Err(anyhow!("未能自动获取 ct0，请在设置里同时填入 auth_token 和 ct0"))
}

/// Self-healing discovery of live X Web GraphQL queryIds & feature maps
/// (1. community twitter-openapi placeholder.json, 2. x.com JS bundles, cached 12h).
async fn discover_live_query_ids(state: &SipState, force: bool) -> (Vec<String>, Vec<String>) {
    {
        let g = GUARD.lock();
        if !force {
            if let (Some(u), Some(t), Some(at)) = (
                &g.qid_user_by_screen_name,
                &g.qid_user_tweets,
                g.qid_fetched_at,
            ) {
                if at.elapsed() < Duration::from_secs(12 * 3600) {
                    return (vec![u.clone()], vec![t.clone()]);
                }
            }
        }
    }

    let mut found_u: Option<String> = None;
    let mut found_t: Option<String> = None;
    let mut found_bm: Option<String> = None;
    let mut found_del_bm: Option<String> = None;
    let mut found_tweet_res: Option<String> = None;
    let mut found_features: HashMap<String, String> = HashMap::new();

    // Stage 1: Community-maintained twitter-openapi placeholder.json (complete queryId + exact feature flags)
    if let Ok(resp) = state
        .http()
        .get(TWITTER_OPENAPI_PLACEHOLDER_URL)
        .timeout(Duration::from_secs(8))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<Value>().await {
                for op in [
                    "UserByScreenName",
                    "UserTweets",
                    "Bookmarks",
                    "DeleteBookmark",
                    "TweetResultByRestId",
                ] {
                    if let Some(entry) = v.get(op) {
                        if let Some(qid) = entry
                            .get("queryId")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                        {
                            match op {
                                "UserByScreenName" => found_u = Some(qid.to_string()),
                                "UserTweets" => found_t = Some(qid.to_string()),
                                "Bookmarks" => found_bm = Some(qid.to_string()),
                                "DeleteBookmark" => found_del_bm = Some(qid.to_string()),
                                "TweetResultByRestId" => found_tweet_res = Some(qid.to_string()),
                                _ => {}
                            }
                        }
                        if let Some(feats) = entry.get("features").filter(|f| f.is_object()) {
                            if !feats.as_object().is_some_and(|m| m.is_empty()) {
                                found_features.insert(op.to_string(), feats.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    // Stage 2: Direct x.com JS bundle fallback (supports both /i/jf/ client-web and x-web Vite bundles)
    if found_bm.is_none() || found_t.is_none() {
        static SCRIPT_RE: Lazy<Regex> = Lazy::new(|| {
            Regex::new(r#"https://abs\.twimg\.com/(?:responsive-web/client-web|x-web/x-web)[^"'\s<>]+\.js"#).unwrap()
        });
        static QID_RE: Lazy<Regex> = Lazy::new(|| {
            Regex::new(r#"queryId:\s*"([A-Za-z0-9_-]+)"[^}]{0,200}operationName:\s*"(UserByScreenName|UserTweets|Bookmarks|DeleteBookmark|TweetResultByRestId)""#).unwrap()
        });
        for page_url in ["https://x.com/i/jf/", "https://x.com/"] {
            let Ok(resp) = state.http().get(page_url).timeout(Duration::from_secs(8)).send().await else {
                continue;
            };
            let Ok(html) = resp.text().await else {
                continue;
            };
            let scripts: Vec<String> = SCRIPT_RE
                .find_iter(&html)
                .map(|m| m.as_str().to_string())
                .take(4)
                .collect();
            for s_url in scripts {
                if let Ok(js_resp) = state.http().get(&s_url).timeout(Duration::from_secs(10)).send().await {
                    if let Ok(js) = js_resp.text().await {
                        for cap in QID_RE.captures_iter(&js) {
                            let qid = cap.get(1).map(|c| c.as_str().to_string()).unwrap_or_default();
                            let op = cap.get(2).map(|c| c.as_str()).unwrap_or("");
                            if qid.is_empty() {
                                continue;
                            }
                            match op {
                                "UserByScreenName" if found_u.is_none() => found_u = Some(qid),
                                "UserTweets" if found_t.is_none() => found_t = Some(qid),
                                "Bookmarks" if found_bm.is_none() => found_bm = Some(qid),
                                "DeleteBookmark" if found_del_bm.is_none() => found_del_bm = Some(qid),
                                "TweetResultByRestId" if found_tweet_res.is_none() => {
                                    found_tweet_res = Some(qid)
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
            if found_bm.is_some() && found_t.is_some() {
                break;
            }
        }
    }

    {
        let mut g = GUARD.lock();
        if let Some(ref u) = found_u {
            g.qid_user_by_screen_name = Some(u.clone());
        }
        if let Some(ref t) = found_t {
            g.qid_user_tweets = Some(t.clone());
        }
        if let Some(ref b) = found_bm {
            g.qid_bookmarks = Some(b.clone());
        }
        if let Some(ref d) = found_del_bm {
            g.qid_delete_bookmark = Some(d.clone());
        }
        if let Some(ref tr) = found_tweet_res {
            g.qid_tweet_result = Some(tr.clone());
        }
        for (k, v) in found_features {
            g.op_features.insert(k, v);
        }
        if found_u.is_some()
            || found_t.is_some()
            || found_bm.is_some()
            || found_del_bm.is_some()
            || found_tweet_res.is_some()
        {
            g.qid_fetched_at = Some(Instant::now());
        }
    }

    let mut u_list = Vec::new();
    if let Some(u) = found_u {
        u_list.push(u);
    }
    for &f in FALLBACK_USER_BY_SCREEN_NAME_QIDS {
        if !u_list.iter().any(|x| x == f) {
            u_list.push(f.to_string());
        }
    }
    if u_list.is_empty() {
        u_list.push(DEFAULT_USER_BY_SCREEN_NAME_QID.to_string());
    }

    let mut t_list = Vec::new();
    if let Some(t) = found_t {
        t_list.push(t);
    }
    for &f in FALLBACK_USER_TWEETS_QIDS {
        if !t_list.iter().any(|x| x == f) {
            t_list.push(f.to_string());
        }
    }
    if t_list.is_empty() {
        t_list.push(DEFAULT_USER_TWEETS_QID.to_string());
    }

    (u_list, t_list)
}

async fn x_gql_get(
    state: &SipState,
    url: &str,
    cookie_hdr: &str,
    ct0: &str,
) -> Result<(u16, Value)> {
    wait_serial_pace().await;
    let resp = state
        .http()
        .get(url)
        .header("Authorization", format!("Bearer {X_WEB_BEARER}"))
        .header("Cookie", cookie_hdr)
        .header("x-csrf-token", ct0)
        .header("x-twitter-auth-type", "OAuth2Session")
        .header("x-twitter-active-user", "yes")
        .header("x-twitter-client-language", "zh-cn")
        .header("Origin", "https://x.com")
        .header("Referer", "https://x.com/")
        .header("Accept", "*/*")
        .header("Sec-Fetch-Dest", "empty")
        .header("Sec-Fetch-Mode", "cors")
        .header("Sec-Fetch-Site", "same-origin")
        .send()
        .await?;
    let status = resp.status().as_u16();
    if status == 429 {
        trip_circuit("X 返回 429 限流，已自动熔断暂停 60 分钟以保护账号安全");
        return Err(anyhow!("X 触发频率限制（429），已自动暂停直连 60 分钟以保护账号"));
    }
    if status == 401 || status == 403 {
        trip_circuit("X 返回未授权或风控校验（401/403），已自动熔断暂停 60 分钟；请检查登录状态或重新登录");
        return Err(anyhow!(
            "X 登录态失效或触发风控校验（HTTP {status}），请重新登录 X 后重试"
        ));
    }
    let body = resp.text().await.unwrap_or_default();
    let v = serde_json::from_str::<Value>(&body).unwrap_or(Value::Null);
    Ok((status, v))
}

async fn x_gql_post(
    state: &SipState,
    url: &str,
    cookie_hdr: &str,
    ct0: &str,
    payload: &Value,
) -> Result<(u16, Value)> {
    wait_serial_pace().await;
    let resp = state
        .http()
        .post(url)
        .header("Authorization", format!("Bearer {X_WEB_BEARER}"))
        .header("Cookie", cookie_hdr)
        .header("x-csrf-token", ct0)
        .header("x-twitter-auth-type", "OAuth2Session")
        .header("x-twitter-active-user", "yes")
        .header("x-twitter-client-language", "zh-cn")
        .header("Origin", "https://x.com")
        .header("Referer", "https://x.com/i/bookmarks")
        .header("Content-Type", "application/json")
        .header("Sec-Fetch-Dest", "empty")
        .header("Sec-Fetch-Mode", "cors")
        .header("Sec-Fetch-Site", "same-origin")
        .json(payload)
        .send()
        .await?;
    let status = resp.status().as_u16();
    if status == 429 {
        trip_circuit("X 返回 429 限流，已自动熔断暂停 60 分钟以保护账号安全");
        return Err(anyhow!("X 触发频率限制（429），已自动暂停直连 60 分钟以保护账号"));
    }
    if status == 401 || status == 403 {
        trip_circuit("X 返回未授权或风控校验（401/403），已自动熔断暂停 60 分钟；请检查登录状态");
        return Err(anyhow!("X 登录态失效或触发校验（HTTP {status}），请重新登录"));
    }
    let body = resp.text().await.unwrap_or_default();
    let v = serde_json::from_str::<Value>(&body).unwrap_or(Value::Null);
    Ok((status, v))
}

async fn bookmark_query_ids(state: &SipState, force: bool) -> (Vec<String>, Vec<String>) {
    let _ = discover_live_query_ids(state, force).await;
    let g = GUARD.lock();
    let mut bm = Vec::new();
    if let Some(ref q) = g.qid_bookmarks {
        bm.push(q.clone());
    }
    for &f in FALLBACK_BOOKMARKS_QIDS {
        if !bm.iter().any(|x| x == f) {
            bm.push(f.to_string());
        }
    }
    let mut del = Vec::new();
    if let Some(ref q) = g.qid_delete_bookmark {
        del.push(q.clone());
    }
    for &f in FALLBACK_DELETE_BOOKMARK_QIDS {
        if !del.iter().any(|x| x == f) {
            del.push(f.to_string());
        }
    }
    (bm, del)
}

fn summarize_gql_error(status: u16, v: &Value) -> String {
    if let Some(msg) = v
        .pointer("/errors/0/message")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        return format!("HTTP {status}: {}", msg.chars().take(140).collect::<String>());
    }
    format!("HTTP {status}")
}

fn parse_x_created_at_ms(raw: &str) -> i64 {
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
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(s) {
        return dt.timestamp_millis();
    }
    0
}

fn unwrap_tweet_result(node: &Value) -> Option<&Value> {
    if node.is_null() {
        return None;
    }
    if node.get("__typename").and_then(Value::as_str) == Some("TweetWithVisibilityResults") {
        return node.get("tweet");
    }
    if node.get("legacy").is_some() {
        return Some(node);
    }
    None
}

fn extract_tweet_text(tw: &Value) -> String {
    // Prefer long-form Note Tweet text when available
    if let Some(long_text) = tw
        .pointer("/note_tweet/note_tweet_results/result/text")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    {
        return long_text.trim().to_string();
    }
    tw.pointer("/legacy/full_text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

/// Structured result extracted from an X Article (长文) in either X GraphQL
/// (`article.article_results.result`) or FxTwitter (`tweet.article`) payloads.
#[derive(Debug, Clone)]
pub struct ExtractedXArticle {
    pub title: String,
    pub preview_text: String,
    pub cover_image: Option<String>,
    pub body_html: String,
    pub plain_text: String,
}

fn escape_x_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn is_bare_x_article_link(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    let low = trimmed.to_ascii_lowercase();
    (low.contains("x.com/i/article/") || low.contains("twitter.com/i/article/"))
        && !trimmed.contains('\n')
        && trimmed.split_whitespace().count() <= 2
}

/// Converts a DraftJS UTF-16 code-unit offset into a valid UTF-8 byte index in `s`.
fn utf16_offset_to_byte_idx(s: &str, utf16_off: usize) -> usize {
    let mut u16_pos = 0usize;
    for (byte_idx, ch) in s.char_indices() {
        if u16_pos >= utf16_off {
            return byte_idx;
        }
        u16_pos += ch.len_utf16();
    }
    s.len()
}

/// Renders a single DraftJS block's text with inline styles (`Bold`, `Italic`, `Code`, `Strikethrough`)
/// and `LINK` entity ranges into well-formed, non-overlapping HTML.
fn render_draftjs_inline_html(
    text: &str,
    inline_styles: &[Value],
    entity_ranges: &[Value],
    entity_map: &HashMap<String, &Value>,
) -> String {
    if text.is_empty() {
        return String::new();
    }
    let total_u16: usize = text.chars().map(char::len_utf16).sum();
    if total_u16 == 0 {
        return String::new();
    }

    let mut boundaries: Vec<usize> = vec![0, total_u16];
    let mut styles: Vec<(usize, usize, &str)> = Vec::new();
    for r in inline_styles {
        let off = r.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let len = r.get("length").and_then(Value::as_u64).unwrap_or(0) as usize;
        let style = r.get("style").and_then(Value::as_str).unwrap_or("");
        if len == 0 || style.is_empty() {
            continue;
        }
        let s = off.min(total_u16);
        let e = off.saturating_add(len).min(total_u16);
        if s < e {
            boundaries.push(s);
            boundaries.push(e);
            styles.push((s, e, style));
        }
    }

    let mut links: Vec<(usize, usize, String)> = Vec::new();
    for r in entity_ranges {
        let off = r.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let len = r.get("length").and_then(Value::as_u64).unwrap_or(0) as usize;
        let key = match r.get("key") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => continue,
        };
        if len == 0 {
            continue;
        }
        let Some(ent) = entity_map.get(&key) else {
            continue;
        };
        let etype = ent.get("type").and_then(Value::as_str).unwrap_or("");
        if !etype.eq_ignore_ascii_case("LINK") {
            continue;
        }
        let Some(url) = ent
            .pointer("/data/url")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        else {
            continue;
        };
        let s = off.min(total_u16);
        let e = off.saturating_add(len).min(total_u16);
        if s < e {
            boundaries.push(s);
            boundaries.push(e);
            links.push((s, e, url.to_string()));
        }
    }

    boundaries.sort_unstable();
    boundaries.dedup();

    let mut out = String::with_capacity(text.len() + 64);
    for win in boundaries.windows(2) {
        let (s, e) = (win[0], win[1]);
        if s >= e {
            continue;
        }
        let b_start = utf16_offset_to_byte_idx(text, s);
        let b_end = utf16_offset_to_byte_idx(text, e);
        let seg = &text[b_start..b_end];
        if seg.is_empty() {
            continue;
        }
        let mut bold = false;
        let mut italic = false;
        let mut code = false;
        let mut strike = false;
        for (ss, se, st) in &styles {
            if *ss <= s && *se >= e {
                match st.to_ascii_lowercase().as_str() {
                    "bold" => bold = true,
                    "italic" => italic = true,
                    "code" => code = true,
                    "strikethrough" => strike = true,
                    _ => {}
                }
            }
        }
        let link_url = links
            .iter()
            .find(|(ls, le, _)| *ls <= s && *le >= e)
            .map(|(_, _, u)| u.as_str());

        if let Some(u) = link_url {
            out.push_str(&format!(
                r#"<a href="{}" target="_blank" rel="noopener noreferrer">"#,
                escape_x_html(u)
            ));
        }
        if bold {
            out.push_str("<strong>");
        }
        if italic {
            out.push_str("<em>");
        }
        if strike {
            out.push_str("<s>");
        }
        if code {
            out.push_str("<code>");
        }
        out.push_str(&escape_x_html(seg));
        if code {
            out.push_str("</code>");
        }
        if strike {
            out.push_str("</s>");
        }
        if italic {
            out.push_str("</em>");
        }
        if bold {
            out.push_str("</strong>");
        }
        if link_url.is_some() {
            out.push_str("</a>");
        }
    }
    out
}

/// Extracts and renders an X Article (DraftJS `blocks` + `entityMap` + `media_entities` + `cover_media`)
/// from either X GraphQL (`article.article_results.result`) or FxTwitter (`tweet.article`).
pub fn extract_x_article(
    art: &Value,
    proxy_fn: &dyn Fn(&str) -> String,
) -> Option<ExtractedXArticle> {
    if !art.is_object() {
        return None;
    }
    let title = art
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let preview_text = art
        .get("preview_text")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let cover_raw = art
        .pointer("/cover_media/media_info/original_img_url")
        .or_else(|| art.pointer("/cover_media/media_info/preview_image/original_img_url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let cover_image = cover_raw.map(proxy_fn);

    // Build media_id -> (image_url, optional_video_url) lookup map
    let mut media_map: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
    let mut register_media = |m: &Value| {
        let Some(mid) = m
            .get("media_id")
            .and_then(|v| v.as_str().map(String::from).or_else(|| v.as_i64().map(|n| n.to_string())))
        else {
            return;
        };
        let info = m.get("media_info").unwrap_or(&Value::Null);
        let img = info
            .get("original_img_url")
            .or_else(|| info.pointer("/preview_image/original_img_url"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(proxy_fn);
        let vid = info
            .get("variants")
            .and_then(Value::as_array)
            .and_then(|arr| pick_best_mp4_from_variants(arr));
        if img.is_some() || vid.is_some() {
            media_map.insert(mid, (img, vid));
        }
    };
    if let Some(arr) = art.get("media_entities").and_then(Value::as_array) {
        for m in arr {
            register_media(m);
        }
    }
    if let Some(cm) = art.get("cover_media") {
        register_media(cm);
    }

    // Locate DraftJS state (`content_state` in X GraphQL, `content` in FxTwitter)
    let state_node = art
        .get("content_state")
        .or_else(|| art.get("content"))
        .filter(|v| v.is_object());

    let mut entity_map: HashMap<String, &Value> = HashMap::new();
    if let Some(em) = state_node.and_then(|s| s.get("entityMap")) {
        if let Some(arr) = em.as_array() {
            for entry in arr {
                let key = match entry.get("key") {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Number(n)) => n.to_string(),
                    _ => continue,
                };
                if let Some(val) = entry.get("value") {
                    entity_map.insert(key, val);
                }
            }
        } else if let Some(obj) = em.as_object() {
            for (k, v) in obj {
                let val = v.get("value").unwrap_or(v);
                entity_map.insert(k.clone(), val);
            }
        }
    }

    let blocks = state_node
        .and_then(|s| s.get("blocks"))
        .and_then(Value::as_array);

    let mut html_parts: Vec<String> = Vec::new();
    let mut plain_parts: Vec<String> = Vec::new();

    if let Some(ref cov) = cover_image {
        html_parts.push(format!(
            r#"<p><img src="{}" alt="{}" /></p>"#,
            escape_x_html(cov),
            escape_x_html(if title.is_empty() { "封面图" } else { &title })
        ));
    }

    if let Some(blocks) = blocks {
        let mut idx = 0usize;
        while idx < blocks.len() {
            let b = &blocks[idx];
            let btype = b.get("type").and_then(Value::as_str).unwrap_or("unstyled");

            if btype == "unordered-list-item" || btype == "ordered-list-item" {
                let tag = if btype == "ordered-list-item" { "ol" } else { "ul" };
                let mut items = Vec::new();
                while idx < blocks.len()
                    && blocks[idx].get("type").and_then(Value::as_str) == Some(btype)
                {
                    let tb = &blocks[idx];
                    let txt = tb.get("text").and_then(Value::as_str).unwrap_or("");
                    let trimmed = txt.trim();
                    if !trimmed.is_empty() {
                        plain_parts.push(trimmed.to_string());
                        let inl = tb.get("inlineStyleRanges").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
                        let ent = tb.get("entityRanges").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
                        items.push(format!(
                            "<li>{}</li>",
                            render_draftjs_inline_html(txt, inl, ent, &entity_map)
                        ));
                    }
                    idx += 1;
                }
                if !items.is_empty() {
                    html_parts.push(format!("<{tag}>\n{}\n</{tag}>", items.join("\n")));
                }
                continue;
            }

            if btype == "code-block" {
                let mut code_lines = Vec::new();
                while idx < blocks.len()
                    && blocks[idx].get("type").and_then(Value::as_str) == Some("code-block")
                {
                    let txt = blocks[idx].get("text").and_then(Value::as_str).unwrap_or("");
                    code_lines.push(txt);
                    idx += 1;
                }
                let joined = code_lines.join("\n");
                if !joined.trim().is_empty() {
                    plain_parts.push(joined.clone());
                    html_parts.push(format!("<pre><code>{}</code></pre>", escape_x_html(&joined)));
                }
                continue;
            }

            idx += 1;

            if btype == "atomic" {
                let ent_ranges = b.get("entityRanges").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
                for er in ent_ranges {
                    let key = match er.get("key") {
                        Some(Value::String(s)) => s.clone(),
                        Some(Value::Number(n)) => n.to_string(),
                        _ => continue,
                    };
                    let Some(ent) = entity_map.get(&key) else {
                        continue;
                    };
                    let etype = ent.get("type").and_then(Value::as_str).unwrap_or("");
                    let data = ent.get("data").unwrap_or(&Value::Null);
                    match etype.to_ascii_uppercase().as_str() {
                        "MEDIA" => {
                            let caption = data
                                .get("caption")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .unwrap_or("");
                            if let Some(items) = data.get("mediaItems").and_then(Value::as_array) {
                                for mi in items {
                                    let mid = match mi.get("mediaId").or_else(|| mi.get("media_id")) {
                                        Some(Value::String(s)) => s.clone(),
                                        Some(Value::Number(n)) => n.to_string(),
                                        _ => continue,
                                    };
                                    if let Some((img_opt, vid_opt)) = media_map.get(&mid) {
                                        if let Some(img) = img_opt {
                                            html_parts.push(format!(
                                                r#"<p><img src="{}" alt="{}" /></p>"#,
                                                escape_x_html(img),
                                                escape_x_html(if caption.is_empty() { "配图" } else { caption })
                                            ));
                                        }
                                        if let Some(vid) = vid_opt {
                                            html_parts.push(format!(
                                                r#"<p><a href="{}" target="_blank" rel="noopener noreferrer">打开内嵌视频（MP4）</a></p>"#,
                                                escape_x_html(vid)
                                            ));
                                        }
                                    }
                                }
                            }
                            if !caption.is_empty() {
                                plain_parts.push(caption.to_string());
                                html_parts.push(format!("<p><em>{}</em></p>", escape_x_html(caption)));
                            }
                        }
                        "MARKDOWN" => {
                            if let Some(md) = data.get("markdown").and_then(Value::as_str) {
                                let trimmed = md.trim();
                                if !trimmed.is_empty() {
                                    plain_parts.push(trimmed.to_string());
                                    // Unwrap triple-backtick fenced code blocks cleanly
                                    if let Some(rest) = trimmed.strip_prefix("```") {
                                        let inner = rest
                                            .find('\n')
                                            .map(|pos| &rest[pos + 1..])
                                            .unwrap_or(rest)
                                            .strip_suffix("```")
                                            .unwrap_or(rest)
                                            .trim_end();
                                        html_parts.push(format!(
                                            "<pre><code>{}</code></pre>",
                                            escape_x_html(inner)
                                        ));
                                    } else {
                                        html_parts.push(plain_social_text_to_html(trimmed));
                                    }
                                }
                            }
                        }
                        "DIVIDER" => {
                            html_parts.push("<hr />".to_string());
                        }
                        "TWEET" => {
                            if let Some(tid) = data
                                .get("tweetId")
                                .or_else(|| data.get("tweet_id"))
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty())
                            {
                                let u = format!("https://x.com/i/web/status/{tid}");
                                html_parts.push(format!(
                                    r#"<p><a href="{u}" target="_blank" rel="noopener noreferrer">引用推文：{u}</a></p>"#
                                ));
                            }
                        }
                        _ => {}
                    }
                }
                continue;
            }

            let txt = b.get("text").and_then(Value::as_str).unwrap_or("");
            let trimmed = txt.trim();
            if trimmed.is_empty() {
                continue;
            }
            plain_parts.push(trimmed.to_string());
            let inl = b.get("inlineStyleRanges").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
            let ent = b.get("entityRanges").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
            let rendered = render_draftjs_inline_html(txt, inl, ent, &entity_map);
            let tag_html = match btype {
                "header-one" => format!("<h1>{rendered}</h1>"),
                "header-two" => format!("<h2>{rendered}</h2>"),
                "header-three" => format!("<h3>{rendered}</h3>"),
                "blockquote" => format!("<blockquote><p>{rendered}</p></blockquote>"),
                _ => format!("<p>{rendered}</p>"),
            };
            html_parts.push(tag_html);
        }
    }

    // Fallback to GraphQL `plain_text` if DraftJS blocks were not returned
    if plain_parts.is_empty() {
        if let Some(pt) = art
            .get("plain_text")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            plain_parts.push(pt.to_string());
            html_parts.push(plain_social_text_to_html(pt));
        }
    }

    if plain_parts.is_empty() {
        return None;
    }

    let plain_text = plain_parts.join("\n\n");
    let body_html = format!("<div class=\"x-article-body\">\n{}\n</div>", html_parts.join("\n"));
    Some(ExtractedXArticle {
        title,
        preview_text,
        cover_image,
        body_html,
        plain_text,
    })
}

/// Extracts an X Article from a GraphQL Tweet node (`article.article_results.result`).
fn extract_x_article_from_graphql(
    tw: &Value,
    proxy_fn: &dyn Fn(&str) -> String,
) -> Option<ExtractedXArticle> {
    let art_node = tw
        .pointer("/article/article_results/result")
        .or_else(|| tw.get("article"))?;
    extract_x_article(art_node, proxy_fn)
}

fn make_post_title(text: &str, author: &str) -> String {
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

/// Extracts X display name, handle, and 400x400 avatar across both X 2026 (`core`/`avatar`) and legacy GraphQL schemas.
pub fn extract_x_user_profile(
    user_res: &Value,
    fallback_handle: &str,
    fallback_name: &str,
) -> (String, String, Option<String>) {
    let core = user_res.get("core").unwrap_or(&Value::Null);
    let legacy = user_res.get("legacy").unwrap_or(&Value::Null);
    let name = core
        .get("name")
        .or_else(|| legacy.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_name)
        .to_string();
    let uname = core
        .get("screen_name")
        .or_else(|| legacy.get("screen_name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_handle)
        .to_string();
    let avatar = user_res
        .pointer("/avatar/image_url")
        .or_else(|| legacy.get("profile_image_url_https"))
        .or_else(|| core.get("profile_image_url_https"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|u| normalize_social_media_url(&u.replace("_normal", "_400x400")));
    (name, uname, avatar)
}

/// Extracts photos + highest-bitrate MP4/HLS video from X GraphQL / REST / Syndication media arrays.
pub fn extract_x_media(
    legacy_or_tw: &Value,
    proxy_fn: &dyn Fn(&str) -> String,
) -> (Vec<String>, Option<SocialVideoMeta>, Vec<XMediaItem>) {
    let mut images = Vec::new();
    let mut video: Option<SocialVideoMeta> = None;
    let mut x_items = Vec::new();

    let media_arr = legacy_or_tw
        .pointer("/extended_entities/media")
        .or_else(|| legacy_or_tw.pointer("/entities/media"))
        .or_else(|| legacy_or_tw.pointer("/extendedEntities/media"))
        .and_then(Value::as_array);

    if let Some(arr) = media_arr {
        for m in arr.iter().take(6) {
            let kind = m.get("type").and_then(Value::as_str).unwrap_or("photo");
            let poster = m
                .get("media_url_https")
                .or_else(|| m.get("media_url"))
                .and_then(Value::as_str)
                .map(|u| proxy_fn(u))
                .filter(|s| !s.is_empty());
            let alt = m.get("ext_alt_text").and_then(Value::as_str).map(String::from);

            if kind == "video" || kind == "animated_gif" {
                let mut best_mp4: Option<(i64, String)> = None;
                let mut hls_fallback: Option<String> = None;
                if let Some(variants) = m.pointer("/video_info/variants").and_then(Value::as_array) {
                    for var in variants {
                        let ct = var.get("content_type").and_then(Value::as_str).unwrap_or("");
                        let url = var.get("url").and_then(Value::as_str).unwrap_or("");
                        if url.is_empty() {
                            continue;
                        }
                        if ct.contains("mp4") {
                            let br = var.get("bitrate").and_then(Value::as_i64).unwrap_or(0);
                            if best_mp4.as_ref().is_none_or(|(cur, _)| br >= *cur) {
                                best_mp4 = Some((br, url.to_string()));
                            }
                        } else if ct.contains("mpegURL") || url.contains(".m3u8") {
                            hls_fallback = Some(url.to_string());
                        }
                    }
                }
                if let Some(v_url) = best_mp4.map(|(_, u)| u).or(hls_fallback) {
                    let duration_ms = m.pointer("/video_info/duration_millis").and_then(Value::as_i64);
                    if video.is_none() {
                        video = Some(SocialVideoMeta {
                            url: v_url.clone(),
                            poster: poster.clone(),
                            duration_ms,
                            is_gif: kind == "animated_gif",
                        });
                    }
                    x_items.push(XMediaItem {
                        kind: kind.to_string(),
                        url: v_url,
                        preview_url: poster,
                        alt_text: alt,
                    });
                    continue;
                }
            }

            if let Some(p) = poster {
                if images.len() < 4 {
                    images.push(p.clone());
                }
                x_items.push(XMediaItem {
                    kind: kind.to_string(),
                    url: p.clone(),
                    preview_url: Some(p),
                    alt_text: alt,
                });
            }
        }
    }

    (images, video, x_items)
}

fn parse_x_card_binding(tw: &Value) -> Option<SocialLinkCard> {
    let card = tw.get("card")?;
    let mut kv: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut thumb: Option<String> = None;

    if let Some(arr) = card.pointer("/legacy/binding_values").and_then(Value::as_array) {
        for item in arr {
            let Some(k) = item.get("key").and_then(Value::as_str) else {
                continue;
            };
            if let Some(s) = item.pointer("/value/string_value").and_then(Value::as_str) {
                kv.insert(k.to_string(), s.to_string());
            }
            if thumb.is_none() && (k.contains("thumbnail_image") || k.contains("photo_image_full_size") || k.contains("summary_photo_image")) {
                if let Some(u) = item.pointer("/value/image_value/url").and_then(Value::as_str) {
                    thumb = Some(normalize_social_media_url(u));
                }
            }
        }
    } else if let Some(obj) = card.pointer("/legacy/binding_values").and_then(Value::as_object) {
        for (k, val) in obj {
            if let Some(s) = val.get("string_value").and_then(Value::as_str) {
                kv.insert(k.clone(), s.to_string());
            }
            if thumb.is_none() && k.contains("image") {
                if let Some(u) = val.pointer("/image_value/url").and_then(Value::as_str) {
                    thumb = Some(normalize_social_media_url(u));
                }
            }
        }
    }

    let url = kv
        .get("card_url")
        .or_else(|| kv.get("vanity_url"))
        .cloned()
        .or_else(|| card.pointer("/legacy/url").and_then(Value::as_str).map(String::from))
        .filter(|u| u.starts_with("http://") || u.starts_with("https://"))?;
    if url.contains("//t.co/") && !kv.contains_key("title") {
        return None;
    }
    let title = kv.get("title").cloned().unwrap_or_else(|| url.clone());
    let description = kv.get("description").cloned().unwrap_or_default();
    let domain = kv.get("domain").cloned().unwrap_or_else(|| domain_from_url(&url));
    Some(SocialLinkCard {
        url,
        title,
        description,
        thumb,
        domain,
    })
}

/// Expands `t.co` shortlinks inside tweet text (using Note Tweet & Legacy entities) and builds rich `SocialLinkCard` items.
pub fn expand_x_urls_and_cards(
    tw: &Value,
    raw_text: &str,
    quoted_url: Option<&str>,
) -> (String, Vec<SocialLinkCard>) {
    let mut url_entities: Vec<&Value> = Vec::new();
    if let Some(arr) = tw
        .pointer("/note_tweet/note_tweet_results/result/entity_set/urls")
        .and_then(Value::as_array)
    {
        url_entities.extend(arr.iter());
    }
    if let Some(arr) = tw.pointer("/legacy/entities/urls").and_then(Value::as_array) {
        url_entities.extend(arr.iter());
    }
    if let Some(arr) = tw.pointer("/entities/urls").and_then(Value::as_array) {
        url_entities.extend(arr.iter());
    }

    let card = parse_x_card_binding(tw);
    let mut text = raw_text.to_string();
    let mut cards: Vec<SocialLinkCard> = Vec::new();
    let mut seen_urls: std::collections::HashSet<String> = std::collections::HashSet::new();

    for u in url_entities {
        let short = u.get("url").and_then(Value::as_str).unwrap_or("").trim();
        let expanded = u
            .get("expanded_url")
            .or_else(|| u.get("expandedUrl"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let display = u
            .get("display_url")
            .or_else(|| u.get("displayUrl"))
            .and_then(Value::as_str)
            .unwrap_or(expanded)
            .trim();
        if expanded.is_empty() {
            continue;
        }
        let low = expanded.to_ascii_lowercase();
        let is_self_media = (low.contains("x.com/") || low.contains("twitter.com/"))
            && (low.contains("/photo/") || low.contains("/video/"));
        let is_quote_dup = quoted_url
            .map(|q| !q.is_empty() && expanded.eq_ignore_ascii_case(q))
            .unwrap_or(false);

        if is_self_media || is_quote_dup {
            if !short.is_empty() {
                text = text.replace(short, "");
            }
            continue;
        }
        if !short.is_empty() && text.contains(short) {
            text = text.replace(short, expanded);
        }
        if !low.contains("x.com/") && !low.contains("twitter.com/") && seen_urls.insert(low) {
            let domain = domain_from_url(expanded);
            let card_hit = card
                .as_ref()
                .filter(|c| c.url == expanded || (!c.domain.is_empty() && c.domain == domain));
            cards.push(SocialLinkCard {
                url: expanded.to_string(),
                title: card_hit
                    .map(|c| c.title.clone())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| if !display.is_empty() { display.to_string() } else { expanded.to_string() }),
                description: card_hit.map(|c| c.description.clone()).unwrap_or_default(),
                thumb: card_hit.and_then(|c| c.thumb.clone()),
                domain,
            });
        }
    }

    if let Some(c) = card {
        let low = c.url.to_ascii_lowercase();
        if !low.contains("x.com/")
            && !low.contains("twitter.com/")
            && !low.contains("//t.co/")
            && seen_urls.insert(low)
        {
            cards.insert(0, c);
        }
    }

    (text.trim().to_string(), cards)
}

pub fn parse_graphql_user_tweets(
    proxy_fn: impl Fn(&str) -> String,
    feed_id: &str,
    handle: &str,
    fallback_name: &str,
    fallback_avatar: Option<String>,
    payload: &Value,
) -> (String, Option<String>, Vec<RssArticle>) {
    let instructions = payload
        .pointer("/data/user/result/timeline_v2/timeline/instructions")
        .or_else(|| payload.pointer("/data/user/result/timeline/timeline/instructions"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut raw_entries: Vec<Value> = Vec::new();
    for inst in &instructions {
        if let Some(arr) = inst.get("entries").and_then(Value::as_array) {
            raw_entries.extend(arr.iter().cloned());
        }
        if let Some(entry) = inst.get("entry") {
            raw_entries.push(entry.clone());
        }
    }

    let mut display_name = fallback_name.to_string();
    let mut avatar = fallback_avatar;
    let mut out = Vec::new();
    let mut seen_ids: std::collections::HashSet<String> = std::collections::HashSet::new();

    for entry in &raw_entries {
        let Some(res_node) = entry.pointer("/content/itemContent/tweet_results/result") else {
            continue;
        };
        let Some(outer_tw) = unwrap_tweet_result(res_node) else {
            continue;
        };
        let outer_legacy = outer_tw.get("legacy").unwrap_or(&Value::Null);
        let rt_inner = outer_legacy
            .pointer("/retweeted_status_result/result")
            .and_then(unwrap_tweet_result);
        let is_repost = rt_inner.is_some();
        let tw = rt_inner.unwrap_or(outer_tw);
        let legacy = tw.get("legacy").unwrap_or(&Value::Null);

        let tid = tw
            .get("rest_id")
            .or_else(|| legacy.get("id_str"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if tid.is_empty() || !seen_ids.insert(tid.to_string()) {
            continue;
        }

        let user_res = tw.pointer("/core/user_results/result").unwrap_or(&Value::Null);
        if crate::social_filter::is_x_tweet_sensitive(tw, legacy)
            || crate::social_filter::is_x_user_sensitive(user_res)
        {
            continue;
        }
        let (name, uname, av) = extract_x_user_profile(user_res, handle, fallback_name);

        if !is_repost && uname.eq_ignore_ascii_case(handle) {
            if display_name.is_empty() || display_name.starts_with('@') {
                display_name = name.clone();
            }
            if avatar.is_none() {
                avatar = av.clone();
            }
        }

        let raw_text = extract_tweet_text(tw);
        let created_raw = outer_legacy
            .get("created_at")
            .or_else(|| legacy.get("created_at"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let ts = parse_x_created_at_ms(created_raw);
        let link = format!("https://x.com/{uname}/status/{tid}");

        let (images, video, _) = extract_x_media(legacy, &proxy_fn);

        let quoted = tw
            .pointer("/quoted_status_result/result")
            .and_then(unwrap_tweet_result)
            .and_then(|qt| {
                let qt_legacy = qt.get("legacy").unwrap_or(&Value::Null);
                let qt_raw = extract_tweet_text(qt);
                let (qt_imgs, qt_video, _) = extract_x_media(qt_legacy, &proxy_fn);
                let (qt_text, _) = expand_x_urls_and_cards(qt, &qt_raw, None);
                if qt_text.is_empty() && qt_imgs.is_empty() && qt_video.is_none() {
                    return None;
                }
                let q_user_res = qt.pointer("/core/user_results/result").unwrap_or(&Value::Null);
                let (q_name, q_uname, _) = extract_x_user_profile(q_user_res, "", "Quoted");
                let q_tid = qt
                    .get("rest_id")
                    .or_else(|| qt_legacy.get("id_str"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                Some(SocialQuotedPost {
                    author: q_name,
                    handle: if q_uname.is_empty() {
                        String::new()
                    } else {
                        format!("@{q_uname}")
                    },
                    text: qt_text,
                    url: if !q_uname.is_empty() && !q_tid.is_empty() {
                        Some(format!("https://x.com/{q_uname}/status/{q_tid}"))
                    } else {
                        None
                    },
                    images: qt_imgs,
                    video: qt_video,
                    ..Default::default()
                })
            });

        let x_article = extract_x_article_from_graphql(tw, &proxy_fn);
        let quoted_url = quoted.as_ref().and_then(|q| q.url.as_deref());
        let (expanded_text, links) = expand_x_urls_and_cards(tw, &raw_text, quoted_url);
        let clean_text = clean_social_text(
            &expanded_text,
            !images.is_empty() || video.is_some() || quoted.is_some() || x_article.is_some(),
        );
        let link_urls: Vec<String> = links.iter().map(|l| l.url.clone()).collect();
        if crate::social_filter::is_nsfw_post_text(&clean_text, &link_urls) {
            continue;
        }
        let meta = SocialPostMeta {
            platform: "x".to_string(),
            author: if is_repost {
                format!("{fallback_name} 转发 · {name}")
            } else {
                name.clone()
            },
            handle: format!("@{uname}"),
            avatar: av.or_else(|| avatar.clone()),
            images: images.clone(),
            video: video.clone(),
            quoted: quoted.clone(),
            link_card: links.first().cloned(),
            links: links.clone(),
            repost_by: if is_repost {
                Some(fallback_name.to_string())
            } else {
                None
            },
            likes: legacy.get("favorite_count").and_then(Value::as_i64).unwrap_or(0),
            reposts: legacy.get("retweet_count").and_then(Value::as_i64).unwrap_or(0),
            replies: legacy.get("reply_count").and_then(Value::as_i64).unwrap_or(0),
            is_repost,
            hn: None,
            ..Default::default()
        };

        let (article_title, summary_text, content_html, cover_img, reading_minutes, labels) =
            if let Some(xa) = x_article {
                let title = if !xa.title.is_empty() {
                    xa.title
                } else {
                    make_post_title(&xa.plain_text, &name)
                };
                let summary = if !xa.preview_text.is_empty() {
                    xa.preview_text.chars().take(280).collect()
                } else {
                    xa.plain_text.chars().take(280).collect()
                };
                let cover = xa
                    .cover_image
                    .or_else(|| images.first().cloned())
                    .or_else(|| video.as_ref().and_then(|v| v.poster.clone()))
                    .or_else(|| links.first().and_then(|c| c.thumb.clone()));
                let mins = ((xa.plain_text.chars().count() / 350).max(1)) as i32;
                (
                    title,
                    summary,
                    Some(xa.body_html),
                    cover,
                    mins,
                    vec!["X".to_string(), "X Article".to_string()],
                )
            } else {
                let summary_text = if !clean_text.is_empty() {
                    clean_text.chars().take(280).collect()
                } else if let Some(ref q) = quoted {
                    format!("引用 {}：{}", q.author, q.text.chars().take(180).collect::<String>())
                } else if let Some(c) = links.first() {
                    c.title.clone()
                } else {
                    String::new()
                };

                let cover_img = images
                    .first()
                    .cloned()
                    .or_else(|| video.as_ref().and_then(|v| v.poster.clone()))
                    .or_else(|| links.first().and_then(|c| c.thumb.clone()));
                (
                    make_post_title(&clean_text, &name),
                    summary_text,
                    Some(plain_social_text_to_html(&clean_text)),
                    cover_img,
                    ((clean_text.chars().count() / 350).max(1)) as i32,
                    vec!["X".to_string()],
                )
            };

        out.push(RssArticle {
            id: format!("social:x:{tid}"),
            source_id: feed_id.to_string(),
            source_name: display_name.clone(),
            origin: "social".to_string(),
            title: article_title,
            title_zh: None,
            summary: summary_text,
            link,
            image: cover_img,
            audio_url: None,
            video_url: video.as_ref().map(|v| v.url.clone()),
            published: Some(created_raw.to_string()),
            published_ts: ts,
            content_html,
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
            reading_minutes,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        });
    }

    // Strict chronological newest-first order
    out.sort_by(|a, b| b.published_ts.cmp(&a.published_ts));
    out.truncate(25);
    (display_name, avatar, out)
}

/// Fetches truly chronological latest X tweets via user's local sub-account Cookie with full safety guardrails.
pub async fn fetch_x_user_via_cookie(
    state: &SipState,
    feed_id: &str,
    handle: &str,
    bypass_cooldown: bool,
) -> Result<(String, Option<String>, Vec<RssArticle>)> {
    let raw_secret = state
        .local_keys
        .lock()
        .get(KEY_X_COOKIE)
        .cloned()
        .unwrap_or_default();
    let parsed = parse_x_cookie(&raw_secret)
        .ok_or_else(|| anyhow!("未配置 X 小号 Cookie"))?;

    // Guardrail 3: Circuit breaker check
    let (open, rem, reason) = circuit_status();
    if open {
        return Err(anyhow!(
            "X Cookie 安全熔断中（剩余约 {} 分钟）：{}",
            (rem + 59) / 60,
            reason
        ));
    }

    // Guardrail 1: Per-handle 15-min cooldown (skip hammering same profile)
    let clean = handle.trim().trim_start_matches('@');
    let key_low = clean.to_ascii_lowercase();
    if !bypass_cooldown {
        let rem_cd = handle_cooldown_remaining_secs(clean);
        if rem_cd > 0 {
            let db = state.rss_db.lock();
            let feed_has_avatar = db
                .list_personal_feeds()
                .ok()
                .and_then(|fs| fs.into_iter().find(|f| f.id == feed_id))
                .and_then(|f| f.avatar_url)
                .is_some();
            let cached = db
                .list_articles(Some("social"), Some(feed_id), None, None, false, false, None, 30)
                .unwrap_or_default();
            drop(db);
            let cache_has_avatar = cached.first().and_then(|a| a.social_meta_json.as_deref()).is_some_and(|j| !j.contains("\"avatar\":null"));
            if feed_has_avatar && cache_has_avatar && !cached.is_empty() {
                let name = cached[0].source_name.clone();
                return Ok((name, None, cached));
            }
        }
    }

    let (ct0, cookie_hdr) = ensure_ct0(state, &parsed).await?;
    let (u_qids, t_qids) = discover_live_query_ids(state, false).await;

    // Step 1: Resolve rest_id (cached per handle to halve GraphQL requests)
    let mut rest_id = GUARD.lock().rest_id_cache.get(&key_low).cloned();
    let mut resolved_name = format!("@{clean}");
    let mut resolved_avatar: Option<String> = None;

    let mut unavailable_msg: Option<String> = None;
    let mut user_protected = false;
    if rest_id.is_none() {
        let vars = json!({
            "screen_name": clean,
            "withGrokTranslatedBio": true
        })
        .to_string();
        let toggles = json!({
            "withPayments": false,
            "withAuxiliaryUserLabels": true
        })
        .to_string();
        let feats = user_features_json();
        for qid in &u_qids {
            let url = format!(
                "https://x.com/i/api/graphql/{qid}/UserByScreenName?variables={}&features={}&fieldToggles={}",
                urlencoding::encode(&vars),
                urlencoding::encode(&feats),
                urlencoding::encode(&toggles)
            );
            let (status, v) = x_gql_get(state, &url, &cookie_hdr, &ct0).await?;
            if matches!(status, 400 | 404 | 422) {
                continue;
            }
            if status == 200 {
                if let Some(user_res) = v.pointer("/data/user/result") {
                    if let Some(id) = user_res.get("rest_id").and_then(Value::as_str) {
                        rest_id = Some(id.to_string());
                        user_protected = user_res
                            .pointer("/legacy/protected")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let (n, _, av) = extract_x_user_profile(user_res, clean, &resolved_name);
                        if !n.is_empty() {
                            resolved_name = n;
                        }
                        if av.is_some() {
                            resolved_avatar = av;
                        }
                        GUARD.lock().rest_id_cache.insert(key_low.clone(), id.to_string());
                        break;
                    }
                    if user_res.get("__typename").and_then(Value::as_str) == Some("UserUnavailable") {
                        unavailable_msg = Some(format!(
                            "该 X 账号 @{clean} 已被封禁或注销（账号本身不可用）"
                        ));
                        break;
                    }
                    if user_res.is_null() || user_res.as_object().is_some_and(|o| o.is_empty()) {
                        unavailable_msg = Some(format!(
                            "该 X 账号 @{clean} 不存在或已改名（账号本身不可用）"
                        ));
                        break;
                    }
                } else if v.get("data").is_some_and(Value::is_object) {
                    unavailable_msg = Some(format!(
                        "该 X 账号 @{clean} 不存在或已改名（账号本身不可用）"
                    ));
                    break;
                }
            }
        }
    }

    let uid = rest_id.ok_or_else(|| {
        if let Some(msg) = unavailable_msg {
            anyhow!("{msg}")
        } else {
            anyhow!("未能解析 X 用户 @{clean} 的 ID（请检查用户名或登录状态）")
        }
    })?;

    // Step 2: Fetch chronological UserTweets
    let tweet_vars = json!({
        "userId": uid,
        "count": 20,
        "includePromotedContent": false,
        "withQuickPromoteEligibilityTweetFields": true,
        "withVoice": true,
        "withV2Timeline": true
    })
    .to_string();
    let tweet_toggles = json!({
        "withArticlePlainText": true,
        "withArticleRichContentState": true
    })
    .to_string();
    let tweet_feats = tweets_features_json();
    let mut last_err = String::new();
    let mut saw_clean_empty_200 = false;

    for qid in &t_qids {
        let url = format!(
            "https://x.com/i/api/graphql/{qid}/UserTweets?variables={}&features={}&fieldToggles={}",
            urlencoding::encode(&tweet_vars),
            urlencoding::encode(&tweet_feats),
            urlencoding::encode(&tweet_toggles)
        );
        let (status, v) = x_gql_get(state, &url, &cookie_hdr, &ct0).await?;
        if status == 200 {
            let (name, avatar, arts) = parse_graphql_user_tweets(
                normalize_social_media_url,
                feed_id,
                clean,
                &resolved_name,
                resolved_avatar.clone(),
                &v,
            );
            if !arts.is_empty() {
                GUARD.lock().handle_last_fetch.insert(key_low, Instant::now());
                return Ok((name, avatar, arts));
            }
            if v.get("errors").and_then(Value::as_array).is_none_or(|a| a.is_empty()) {
                saw_clean_empty_200 = true;
                break;
            }
        }
        last_err = summarize_gql_error(status, &v);
        if matches!(status, 400 | 404 | 422) {
            continue;
        }
    }

    if user_protected {
        return Err(anyhow!(
            "该 X 账号 @{clean} 已设为私密保护，无法读取公开推文（账号本身不可用）"
        ));
    }
    if saw_clean_empty_200 {
        return Err(anyhow!(
            "该 X 账号 @{clean} 暂无公开推文（可能已改名或停更，账号本身不可用）"
        ));
    }

    Err(anyhow!(
        "X GraphQL 未返回 @{clean} 的最新推文（{}）",
        if last_err.is_empty() {
            "返回为空".to_string()
        } else {
            last_err
        }
    ))
}

/// Parses X Web GraphQL `Bookmarks` response into Sip `XBookmarkInput` items + bottom pagination cursor.
pub fn parse_graphql_bookmarks(
    proxy_fn: impl Fn(&str) -> String,
    payload: &Value,
) -> (Vec<XBookmarkInput>, Option<String>) {
    let instructions = payload
        .pointer("/data/bookmark_timeline_v2/timeline/instructions")
        .or_else(|| payload.pointer("/data/bookmark_timeline/timeline/instructions"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut raw_entries: Vec<Value> = Vec::new();
    for inst in &instructions {
        if let Some(arr) = inst.get("entries").and_then(Value::as_array) {
            raw_entries.extend(arr.iter().cloned());
        }
        if let Some(entry) = inst.get("entry") {
            raw_entries.push(entry.clone());
        }
    }

    let mut next_cursor: Option<String> = None;
    let mut out = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let now_ms = chrono::Utc::now().timestamp_millis();

    for entry in &raw_entries {
        if let Some(eid) = entry.get("entryId").and_then(Value::as_str) {
            if eid.starts_with("cursor-bottom-") {
                if let Some(val) = entry
                    .pointer("/content/value")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                {
                    next_cursor = Some(val.to_string());
                }
                continue;
            }
        }
        let Some(res_node) = entry.pointer("/content/itemContent/tweet_results/result") else {
            continue;
        };
        let Some(tw) = unwrap_tweet_result(res_node) else {
            continue;
        };
        let legacy = tw.get("legacy").unwrap_or(&Value::Null);
        let tid = tw
            .get("rest_id")
            .or_else(|| legacy.get("id_str"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if tid.is_empty() || !seen.insert(tid.to_string()) {
            continue;
        }

        let user_res = tw.pointer("/core/user_results/result").unwrap_or(&Value::Null);
        let (author_name, author_handle, author_avatar) = extract_x_user_profile(user_res, "", "");

        let raw_text = extract_tweet_text(tw);
        let created_raw = legacy.get("created_at").and_then(Value::as_str).unwrap_or("");
        let published_ts = parse_x_created_at_ms(created_raw);
        let url = if author_handle.is_empty() {
            format!("https://x.com/i/web/status/{tid}")
        } else {
            format!("https://x.com/{author_handle}/status/{tid}")
        };

        let (_, _, media) = extract_x_media(legacy, &proxy_fn);

        let quoted = tw
            .pointer("/quoted_status_result/result")
            .and_then(unwrap_tweet_result)
            .map(|qtw| {
                let ql = qtw.get("legacy").unwrap_or(&Value::Null);
                let qu = qtw.pointer("/core/user_results/result").unwrap_or(&Value::Null);
                let q_tid = qtw
                    .get("rest_id")
                    .or_else(|| ql.get("id_str"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let (q_name, q_handle, _) = extract_x_user_profile(qu, "", "");
                let (_, _, q_media) = extract_x_media(ql, &proxy_fn);
                let (qt_text, _) = expand_x_urls_and_cards(qtw, &extract_tweet_text(qtw), None);
                XQuotedTweet {
                    tweet_id: q_tid.clone(),
                    author_name: q_name,
                    author_handle: q_handle.clone(),
                    text: qt_text,
                    url: if !q_tid.is_empty() && !q_handle.is_empty() {
                        format!("https://x.com/{q_handle}/status/{q_tid}")
                    } else {
                        String::new()
                    },
                    media: q_media,
                }
            });

        let (text, expanded_links) = expand_x_urls_and_cards(
            tw,
            &raw_text,
            quoted.as_ref().map(|q| q.url.as_str()),
        );
        let mut external_urls: Vec<XExternalUrl> = expanded_links
            .into_iter()
            .map(|c| XExternalUrl {
                url: c.url,
                display_url: Some(c.domain),
                title: Some(c.title),
                description: if c.description.is_empty() { None } else { Some(c.description) },
            })
            .collect();
        if external_urls.is_empty() {
            if let Some(urls) = legacy.pointer("/entities/urls").and_then(Value::as_array) {
                for u in urls {
                    let expanded = u
                        .get("expanded_url")
                        .or_else(|| u.get("url"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if expanded.is_empty() || expanded.contains("x.com/") || expanded.contains("twitter.com/") {
                        continue;
                    }
                    external_urls.push(XExternalUrl {
                        url: expanded.to_string(),
                        display_url: u.get("display_url").and_then(Value::as_str).map(String::from),
                        title: None,
                        description: None,
                    });
                }
            }
        }

        let views = tw
            .pointer("/views/count")
            .and_then(|v| v.as_i64().or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok())))
            .unwrap_or(0);
        let metrics = Some(XMetrics {
            likes: legacy.get("favorite_count").and_then(Value::as_i64).unwrap_or(0),
            retweets: legacy.get("retweet_count").and_then(Value::as_i64).unwrap_or(0),
            replies: legacy.get("reply_count").and_then(Value::as_i64).unwrap_or(0),
            views,
        });

        let x_article = extract_x_article_from_graphql(tw, &proxy_fn);
        let (article_title, article_html, final_text) = if let Some(xa) = x_article {
            let t = (!xa.title.is_empty()).then_some(xa.title);
            let txt = if is_bare_x_article_link(&text) {
                String::new()
            } else {
                text
            };
            (t, Some(xa.body_html), txt)
        } else {
            (None, None, text)
        };

        out.push(XBookmarkInput {
            tweet_id: tid.to_string(),
            account_handle: String::new(),
            author_name,
            author_handle,
            author_avatar,
            text: final_text,
            article_title,
            article_html,
            url,
            created_at: if created_raw.is_empty() {
                None
            } else {
                Some(created_raw.to_string())
            },
            published_ts,
            bookmarked_at: now_ms,
            folder_id: None,
            folder_name: None,
            media,
            quoted,
            external_urls,
            metrics,
            is_partial: false,
            source_channel: "x_native".to_string(),
        });
    }

    (out, next_cursor)
}

/// Fetches the logged-in user's X Bookmarks directly via X Web GraphQL (`Bookmarks`) using Sip's local Cookie.
pub async fn fetch_x_bookmarks_via_cookie(
    state: &SipState,
    max_pages: usize,
) -> Result<Vec<XBookmarkInput>> {
    let raw_secret = state
        .local_keys
        .lock()
        .get(KEY_X_COOKIE)
        .cloned()
        .unwrap_or_default();
    let parsed = parse_x_cookie(&raw_secret)
        .ok_or_else(|| anyhow!("请先点「登录 X 账号」完成登录后再同步书签"))?;

    let (open, rem, reason) = circuit_status();
    if open {
        return Err(anyhow!(
            "X 直连处于限流冷却中（剩余约 {} 分钟）：{}",
            (rem + 59) / 60,
            reason
        ));
    }

    let (ct0, cookie_hdr) = ensure_ct0(state, &parsed).await?;
    let (mut bm_qids, _) = bookmark_query_ids(state, false).await;
    let mut feats = tweets_features_json_for("Bookmarks");
    let pages = max_pages.clamp(1, 5);

    let mut working_qid: Option<String> = None;
    let mut cursor: Option<String> = None;
    let mut all_items: Vec<XBookmarkInput> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut last_err = String::new();

    for page in 0..pages {
        let mut vars = json!({
            "count": 40,
            "includePromotedContent": false
        });
        if let Some(ref c) = cursor {
            vars["cursor"] = json!(c);
        }
        let vars_str = vars.to_string();

        let mut page_ok = false;
        let mut page_items = Vec::new();
        let mut next_cur: Option<String> = None;

        for round in 0..2 {
            if round == 1 {
                if page > 0 || working_qid.is_some() {
                    break;
                }
                // Force refresh live queryIds & feature flags once on stale response
                let (fresh_bm, _) = bookmark_query_ids(state, true).await;
                bm_qids = fresh_bm;
                feats = tweets_features_json_for("Bookmarks");
            }
            let candidates: Vec<String> = match &working_qid {
                Some(q) => vec![q.clone()],
                None => bm_qids.clone(),
            };

            for qid in candidates {
                let url = format!(
                    "https://x.com/i/api/graphql/{qid}/Bookmarks?variables={}&features={}",
                    urlencoding::encode(&vars_str),
                    urlencoding::encode(&feats)
                );
                let (status, v) = x_gql_get(state, &url, &cookie_hdr, &ct0).await?;
                if status == 200
                    && (v.pointer("/data/bookmark_timeline_v2").is_some()
                        || v.pointer("/data/bookmark_timeline").is_some())
                {
                    let (items, cur) = parse_graphql_bookmarks(
                        |u| state.book_server.proxy_image_url(u),
                        &v,
                    );
                    working_qid = Some(qid);
                    page_items = items;
                    next_cur = cur;
                    page_ok = true;
                    break;
                }
                last_err = summarize_gql_error(status, &v);
                if matches!(status, 400 | 404 | 422) {
                    continue;
                }
            }
            if page_ok {
                break;
            }
        }

        if !page_ok {
            if page == 0 {
                let detail = if last_err.is_empty() {
                    "接口返回为空".to_string()
                } else {
                    last_err
                };
                return Err(anyhow!(
                    "未能从 X 拉取书签（{detail}）。若刚换过设备或密码，请点「退出」后重新登录 X。"
                ));
            }
            break;
        }

        let before = all_items.len();
        for it in page_items {
            if seen.insert(it.tweet_id.clone()) {
                all_items.push(it);
            }
        }
        cursor = next_cur;
        if all_items.len() == before || cursor.is_none() {
            break;
        }
    }

    Ok(all_items)
}

/// Removes a bookmark on X directly via X Web GraphQL (`DeleteBookmark`) using Sip's local Cookie.
pub async fn delete_bookmark_via_cookie(state: &SipState, tweet_id: &str) -> Result<()> {
    let raw_secret = state
        .local_keys
        .lock()
        .get(KEY_X_COOKIE)
        .cloned()
        .unwrap_or_default();
    let parsed = parse_x_cookie(&raw_secret)
        .ok_or_else(|| anyhow!("未登录 X 账号"))?;
    let (open, _, reason) = circuit_status();
    if open {
        return Err(anyhow!("X 直连冷却中：{reason}"));
    }

    let (ct0, cookie_hdr) = ensure_ct0(state, &parsed).await?;
    let (_, del_qids) = bookmark_query_ids(state, false).await;
    for qid in del_qids {
        let url = format!("https://x.com/i/api/graphql/{qid}/DeleteBookmark");
        let body = json!({
            "variables": { "tweet_id": tweet_id.trim() },
            "queryId": qid
        });
        let (status, v) = x_gql_post(state, &url, &cookie_hdr, &ct0, &body).await?;
        if matches!(status, 400 | 404 | 422) {
            continue;
        }
        if status == 200 && v.get("errors").is_none() {
            return Ok(());
        }
    }
    Err(anyhow!("通过 X 原生通道取消书签失败"))
}

#[derive(Clone, Debug)]
pub struct XSearchUser {
    pub screen_name: String,
    pub name: String,
    pub bio: String,
    pub avatar: Option<String>,
    pub followers: Option<i64>,
    pub verified: bool,
    pub has_real_bio: bool,
    pub possibly_sensitive: bool,
}

pub fn has_x_cookie_configured(state: &SipState) -> bool {
    let raw = state
        .local_keys
        .lock()
        .get(KEY_X_COOKIE)
        .cloned()
        .unwrap_or_default();
    parse_x_cookie(&raw).is_some() && !circuit_status().0
}

pub fn parse_x_typeahead_users(v: &Value) -> Vec<XSearchUser> {
    let Some(arr) = v.get("users").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .take(12)
        .filter_map(|u| {
            let screen_name = u
                .get("screen_name")
                .or_else(|| u.get("userName"))
                .and_then(Value::as_str)?
                .trim();
            if screen_name.is_empty() {
                return None;
            }
            let name = u
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(screen_name);
            let avatar = u
                .get("profile_image_url_https")
                .or_else(|| u.get("profile_image_url"))
                .or_else(|| u.get("profilePicture"))
                .and_then(Value::as_str)
                .map(|s| s.replace("_normal.", "_400x400."))
                .filter(|s| !s.is_empty());
            let verified = u
                .get("ext_is_blue_verified")
                .and_then(Value::as_bool)
                .or_else(|| u.get("verified").and_then(Value::as_bool))
                .unwrap_or(false);
            let raw_bio = u
                .get("description")
                .and_then(Value::as_str)
                .or_else(|| u.pointer("/result_context/display_string").and_then(Value::as_str))
                .or_else(|| u.pointer("/social_context/text").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let has_real_bio = raw_bio.is_some();
            let bio = raw_bio.unwrap_or_else(|| {
                if verified {
                    "X 蓝V认证账号".to_string()
                } else {
                    format!("X 用户 @{screen_name}")
                }
            });
            let followers = u
                .get("followers_count")
                .or_else(|| u.get("followers"))
                .and_then(Value::as_i64);
            let possibly_sensitive = crate::social_filter::is_x_user_sensitive(u);
            Some(XSearchUser {
                screen_name: screen_name.to_string(),
                name: name.to_string(),
                bio,
                avatar,
                followers,
                verified,
                has_real_bio,
                possibly_sensitive,
            })
        })
        .collect()
}

/// Searches X users (supports Chinese display names & handles) via logged-in X Cookie typeahead API.
pub async fn search_x_users_via_cookie(state: &SipState, query: &str) -> Result<Vec<XSearchUser>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let raw_secret = state
        .local_keys
        .lock()
        .get(KEY_X_COOKIE)
        .cloned()
        .unwrap_or_default();
    let parsed = parse_x_cookie(&raw_secret).ok_or_else(|| anyhow!("未登录 X 账号"))?;
    let (open, _, reason) = circuit_status();
    if open {
        return Err(anyhow!("X 直连冷却中：{reason}"));
    }

    let (ct0, cookie_hdr) = ensure_ct0(state, &parsed).await?;
    let url = format!(
        "https://x.com/i/api/1.1/search/typeahead.json?include_ext_is_blue_verified=1&include_ext_verified_type=1&include_ext_profile_image_shape=1&q={}&src=search_box&result_type=users",
        urlencoding::encode(q)
    );
    let (status, v) = x_gql_get(state, &url, &cookie_hdr, &ct0).await?;
    if status != 200 {
        return Err(anyhow!("X 搜索返回 HTTP {status}"));
    }
    Ok(parse_x_typeahead_users(&v))
}

fn tweet_result_qids() -> Vec<String> {
    let g = GUARD.lock();
    let mut out = Vec::new();
    if let Some(ref q) = g.qid_tweet_result {
        out.push(q.clone());
    }
    for &f in FALLBACK_TWEET_RESULT_QIDS {
        if !out.iter().any(|x| x == f) {
            out.push(f.to_string());
        }
    }
    out
}

/// Extracts `(optional_handle, tweet_id)` from an X/Twitter single-post URL.
pub(crate) fn extract_x_status_target(url: &str) -> Option<(Option<String>, String)> {
    let parsed = reqwest::Url::parse(url).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !(host == "x.com"
        || host.ends_with(".x.com")
        || host == "twitter.com"
        || host.ends_with(".twitter.com")
        || host == "fxtwitter.com"
        || host == "vxtwitter.com"
        || host == "fixupx.com")
    {
        return None;
    }
    let segs: Vec<&str> = parsed
        .path_segments()
        .map(|it| it.filter(|s| !s.is_empty()).collect())
        .unwrap_or_default();
    let status_idx = segs
        .iter()
        .position(|s| s.eq_ignore_ascii_case("status") || s.eq_ignore_ascii_case("statuses"))?;
    let tid = segs.get(status_idx + 1).copied()?;
    if tid.is_empty() || !tid.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let handle = if status_idx == 1 {
        let candidate = segs[0].trim_start_matches('@');
        if !candidate.is_empty()
            && !candidate.eq_ignore_ascii_case("i")
            && !candidate.eq_ignore_ascii_case("web")
        {
            Some(candidate.to_string())
        } else {
            None
        }
    } else {
        None
    };
    Some((handle, tid.to_string()))
}

fn pick_best_mp4_from_variants(variants: &[Value]) -> Option<String> {
    let mut best_mp4: Option<(i64, String)> = None;
    let mut hls_fallback: Option<String> = None;
    for var in variants {
        let url = var.get("url").and_then(Value::as_str).unwrap_or("");
        if url.is_empty() {
            continue;
        }
        let ct = var
            .get("content_type")
            .or_else(|| var.get("type"))
            .or_else(|| var.get("container"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if ct.contains("mp4") {
            let br = var.get("bitrate").and_then(Value::as_i64).unwrap_or(0);
            if best_mp4.as_ref().is_none_or(|(cur, _)| br >= *cur) {
                best_mp4 = Some((br, url.to_string()));
            }
        } else if ct.contains("mpegURL") || ct.contains("m3u8") || url.contains(".m3u8") {
            hls_fallback = Some(url.to_string());
        }
    }
    best_mp4.map(|(_, u)| u).or(hls_fallback)
}

fn extract_fxtwitter_media(
    media: &Value,
    proxy_fn: &dyn Fn(&str) -> String,
) -> (Vec<String>, Option<SocialVideoMeta>, Option<SocialLinkCard>) {
    let mut images = Vec::new();
    let mut video: Option<SocialVideoMeta> = None;

    let mut items: Vec<&Value> = Vec::new();
    if let Some(arr) = media.get("all").and_then(Value::as_array) {
        items.extend(arr.iter());
    } else {
        if let Some(arr) = media.get("videos").and_then(Value::as_array) {
            items.extend(arr.iter());
        }
        if let Some(arr) = media.get("photos").and_then(Value::as_array) {
            items.extend(arr.iter());
        }
    }

    for item in items.into_iter().take(6) {
        let kind = item.get("type").and_then(Value::as_str).unwrap_or("photo");
        if kind == "video" || kind == "gif" || kind == "animated_gif" {
            let best_url = item
                .get("formats")
                .and_then(Value::as_array)
                .and_then(|arr| pick_best_mp4_from_variants(arr))
                .or_else(|| {
                    item.get("url")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                });
            let poster = item
                .get("thumbnail_url")
                .and_then(Value::as_str)
                .map(|u| proxy_fn(u))
                .filter(|s| !s.is_empty());
            let duration_ms = item
                .get("duration")
                .and_then(Value::as_f64)
                .filter(|d| *d > 0.0)
                .map(|d| (d * 1000.0).round() as i64);
            if let Some(v_url) = best_url {
                if video.is_none() {
                    video = Some(SocialVideoMeta {
                        url: v_url,
                        poster,
                        duration_ms,
                        is_gif: kind == "gif" || kind == "animated_gif",
                    });
                }
                continue;
            }
        }
        if let Some(u) = item
            .get("url")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            if images.len() < 4 {
                images.push(proxy_fn(u));
            }
        }
    }

    let external_card = media.get("external").and_then(|ext| {
        let url = ext.get("url").and_then(Value::as_str).filter(|s| !s.is_empty())?;
        let domain = domain_from_url(url);
        Some(SocialLinkCard {
            url: url.to_string(),
            title: domain.clone(),
            description: String::new(),
            thumb: None,
            domain,
        })
    });

    (images, video, external_card)
}

fn build_clipped_x_article(
    tid: &str,
    author_name: String,
    uname: String,
    avatar: Option<String>,
    clean_text: String,
    title_override: Option<String>,
    content_html_override: Option<String>,
    cover_override: Option<String>,
    images: Vec<String>,
    video: Option<SocialVideoMeta>,
    quoted: Option<SocialQuotedPost>,
    links: Vec<SocialLinkCard>,
    likes: i64,
    reposts: i64,
    replies: i64,
    published_raw: Option<String>,
    published_ts: i64,
    fallback_url: &str,
) -> (String, Option<String>, RssArticle) {
    let link = if !uname.is_empty() && !tid.is_empty() {
        format!("https://x.com/{uname}/status/{tid}")
    } else {
        fallback_url.to_string()
    };
    let author_feed_url = (!uname.is_empty()).then(|| format!("https://x.com/{uname}"));
    let ts = if published_ts > 0 {
        published_ts
    } else {
        chrono::Utc::now().timestamp_millis()
    };
    let meta = SocialPostMeta {
        platform: "x".to_string(),
        author: author_name.clone(),
        handle: if uname.is_empty() {
            "x.com".to_string()
        } else {
            format!("@{uname}")
        },
        avatar,
        images: images.clone(),
        video: video.clone(),
        quoted: quoted.clone(),
        link_card: links.first().cloned(),
        links: links.clone(),
        repost_by: None,
        likes,
        reposts,
        replies,
        is_repost: false,
        hn: None,
        ..Default::default()
    };
    let summary_text = if !clean_text.is_empty() {
        clean_text.chars().take(280).collect()
    } else if let Some(ref q) = quoted {
        format!(
            "引用 {}：{}",
            q.author,
            q.text.chars().take(180).collect::<String>()
        )
    } else if let Some(c) = links.first() {
        c.title.clone()
    } else {
        String::new()
    };
    let cover_img = cover_override
        .or_else(|| images.first().cloned())
        .or_else(|| video.as_ref().and_then(|v| v.poster.clone()))
        .or_else(|| links.first().and_then(|c| c.thumb.clone()));
    let title = title_override
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| make_post_title(&clean_text, &author_name));
    let id_suffix = if !tid.is_empty() {
        tid.to_string()
    } else {
        crate::rss_api::sha256_short(&link)
    };
    let reading_minutes = ((clean_text.chars().count() / 350).max(1)) as i32;
    let is_x_article = content_html_override
        .as_deref()
        .is_some_and(|h| h.contains("x-article-body"));
    let labels = if is_x_article {
        vec!["X".to_string(), "X Article".to_string()]
    } else {
        vec!["X".to_string()]
    };
    let article = RssArticle {
        id: format!("clip:x:{id_suffix}"),
        source_id: format!("preview-clip:x:{id_suffix}"),
        source_name: format!("X · {author_name}"),
        origin: "social".to_string(),
        title,
        title_zh: None,
        summary: summary_text,
        link,
        image: cover_img,
        audio_url: None,
        video_url: video.as_ref().map(|v| v.url.clone()),
        published: published_raw.or_else(|| Some(chrono::Utc::now().to_rfc3339())),
        published_ts: ts,
        content_html: Some(content_html_override.unwrap_or_else(|| plain_social_text_to_html(&clean_text))),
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
        reading_minutes,
        highlight_count: 0,
        social_meta_json: serde_json::to_string(&meta).ok(),
    };
    (author_name, author_feed_url, article)
}

/// Parses an `api.fxtwitter.com` single-tweet payload into a structured `RssArticle` with MP4 video/media/quote support.
pub fn parse_fxtwitter_tweet(
    proxy_fn: impl Fn(&str) -> String,
    payload: &Value,
    fallback_url: &str,
) -> Option<(String, Option<String>, RssArticle)> {
    let tw = payload.get("tweet")?;
    let tid = tw.get("id").and_then(Value::as_str).unwrap_or("");
    let author = tw.get("author").unwrap_or(&Value::Null);
    let uname = author
        .get("screen_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let author_name = author
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            if uname.is_empty() {
                "X".to_string()
            } else {
                format!("@{uname}")
            }
        });
    let avatar = author
        .get("avatar_url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|u| proxy_fn(&u.replace("_normal", "_400x400")));

    let (images, video, ext_card) = tw
        .get("media")
        .map(|m| extract_fxtwitter_media(m, &proxy_fn))
        .unwrap_or_default();

    let quoted = tw.get("quote").and_then(|qt| {
        if !qt.is_object() {
            return None;
        }
        let q_author = qt.get("author").unwrap_or(&Value::Null);
        let q_uname = q_author
            .get("screen_name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let q_name = q_author
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(if q_uname.is_empty() { "Quoted" } else { q_uname });
        let (q_imgs, q_video, _) = qt
            .get("media")
            .map(|m| extract_fxtwitter_media(m, &proxy_fn))
            .unwrap_or_default();
        let q_text = clean_social_text(
            qt.get("text").and_then(Value::as_str).unwrap_or(""),
            !q_imgs.is_empty() || q_video.is_some(),
        );
        if q_text.is_empty() && q_imgs.is_empty() && q_video.is_none() {
            return None;
        }
        let q_url = qt
            .get("url")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .or_else(|| {
                let q_tid = qt.get("id").and_then(Value::as_str).unwrap_or("");
                if !q_uname.is_empty() && !q_tid.is_empty() {
                    Some(format!("https://x.com/{q_uname}/status/{q_tid}"))
                } else {
                    None
                }
            });
        Some(SocialQuotedPost {
            author: q_name.to_string(),
            handle: if q_uname.is_empty() {
                String::new()
            } else {
                format!("@{q_uname}")
            },
            text: q_text,
            url: q_url,
            images: q_imgs,
            video: q_video,
            ..Default::default()
        })
    });

    let mut title_override: Option<String> = None;
    let mut content_html_override: Option<String> = None;
    let mut cover_override: Option<String> = None;
    let mut raw_text = tw
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    // Support X Articles embedded in FxTwitter payload with full rich DraftJS HTML & inline images
    if let Some(art) = tw.get("article").filter(|v| v.is_object()) {
        if let Some(xa) = extract_x_article(art, &proxy_fn) {
            if !xa.title.is_empty() {
                title_override = Some(xa.title);
            }
            if !xa.plain_text.is_empty() {
                raw_text = xa.plain_text;
            }
            cover_override = xa.cover_image;
            content_html_override = Some(xa.body_html);
        }
    }

    let mut links: Vec<SocialLinkCard> = Vec::new();
    if let Some(card) = ext_card {
        links.push(card);
    }
    if let Some(facets) = tw.pointer("/raw_text/facets").and_then(Value::as_array) {
        let quoted_url = quoted.as_ref().and_then(|q| q.url.as_deref());
        for f in facets {
            if f.get("type").and_then(Value::as_str) != Some("url") {
                continue;
            }
            let Some(u) = f
                .get("replacement")
                .or_else(|| f.get("original"))
                .and_then(Value::as_str)
                .filter(|s| s.starts_with("http"))
            else {
                continue;
            };
            if quoted_url == Some(u) || links.iter().any(|l| l.url == u) {
                continue;
            }
            let domain = domain_from_url(u);
            let title = f
                .get("display")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(&domain)
                .to_string();
            links.push(SocialLinkCard {
                url: u.to_string(),
                title,
                description: String::new(),
                thumb: None,
                domain,
            });
        }
    }

    let clean_text = clean_social_text(
        &raw_text,
        !images.is_empty() || video.is_some() || quoted.is_some(),
    );
    if clean_text.is_empty() && images.is_empty() && video.is_none() && quoted.is_none() {
        return None;
    }

    let created_raw = tw
        .get("created_at")
        .and_then(Value::as_str)
        .map(String::from);
    let ts = tw
        .get("created_timestamp")
        .and_then(Value::as_i64)
        .filter(|t| *t > 0)
        .map(|t| t * 1000)
        .unwrap_or_else(|| {
            created_raw
                .as_deref()
                .map(parse_x_created_at_ms)
                .unwrap_or(0)
        });

    Some(build_clipped_x_article(
        tid,
        author_name,
        uname,
        avatar,
        clean_text,
        title_override,
        content_html_override,
        cover_override,
        images,
        video,
        quoted,
        links,
        tw.get("likes").and_then(Value::as_i64).unwrap_or(0),
        tw.get("retweets").and_then(Value::as_i64).unwrap_or(0),
        tw.get("replies").and_then(Value::as_i64).unwrap_or(0),
        created_raw,
        ts,
        fallback_url,
    ))
}

fn extract_syndication_media(
    tw: &Value,
    proxy_fn: &dyn Fn(&str) -> String,
) -> (Vec<String>, Option<SocialVideoMeta>) {
    let mut images = Vec::new();
    let mut video: Option<SocialVideoMeta> = None;

    if let Some(arr) = tw.get("mediaDetails").and_then(Value::as_array) {
        for m in arr.iter().take(6) {
            let kind = m.get("type").and_then(Value::as_str).unwrap_or("photo");
            let poster = m
                .get("media_url_https")
                .or_else(|| m.get("media_url"))
                .and_then(Value::as_str)
                .map(|u| proxy_fn(u))
                .filter(|s| !s.is_empty());
            if kind == "video" || kind == "animated_gif" {
                let best_url = m
                    .pointer("/video_info/variants")
                    .and_then(Value::as_array)
                    .and_then(|arr| pick_best_mp4_from_variants(arr));
                if let Some(v_url) = best_url {
                    let duration_ms = m.pointer("/video_info/duration_millis").and_then(Value::as_i64);
                    if video.is_none() {
                        video = Some(SocialVideoMeta {
                            url: v_url,
                            poster,
                            duration_ms,
                            is_gif: kind == "animated_gif",
                        });
                    }
                    continue;
                }
            }
            if let Some(p) = poster {
                if images.len() < 4 {
                    images.push(p);
                }
            }
        }
    }

    if video.is_none() {
        if let Some(v) = tw.get("video").filter(|v| v.is_object()) {
            let best_url = v
                .get("variants")
                .and_then(Value::as_array)
                .and_then(|arr| pick_best_mp4_from_variants(arr));
            if let Some(v_url) = best_url {
                let poster = v
                    .get("poster")
                    .and_then(Value::as_str)
                    .map(|u| proxy_fn(u))
                    .filter(|s| !s.is_empty());
                let duration_ms = v.get("durationMs").and_then(Value::as_i64);
                video = Some(SocialVideoMeta {
                    url: v_url,
                    poster,
                    duration_ms,
                    is_gif: false,
                });
            }
        }
    }

    if images.is_empty() {
        if let Some(photos) = tw.get("photos").and_then(Value::as_array) {
            for p in photos.iter().take(4) {
                if let Some(u) = p.get("url").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    images.push(proxy_fn(u));
                }
            }
        }
    }

    (images, video)
}

/// Parses an official `cdn.syndication.twimg.com/tweet-result` JSON payload into a structured `RssArticle`.
pub fn parse_syndication_tweet(
    proxy_fn: impl Fn(&str) -> String,
    payload: &Value,
    fallback_url: &str,
) -> Option<(String, Option<String>, RssArticle)> {
    let tid = payload.get("id_str").and_then(Value::as_str).unwrap_or("");
    let user = payload.get("user").unwrap_or(&Value::Null);
    let uname = user
        .get("screen_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let author_name = user
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            if uname.is_empty() {
                "X".to_string()
            } else {
                format!("@{uname}")
            }
        });
    let avatar = user
        .get("profile_image_url_https")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|u| proxy_fn(&u.replace("_normal", "_400x400")));

    let (images, video) = extract_syndication_media(payload, &proxy_fn);

    let quoted = payload.get("quoted_tweet").and_then(|qt| {
        if !qt.is_object() {
            return None;
        }
        let q_user = qt.get("user").unwrap_or(&Value::Null);
        let q_uname = q_user
            .get("screen_name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let q_name = q_user
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(if q_uname.is_empty() { "Quoted" } else { q_uname });
        let (q_imgs, q_video) = extract_syndication_media(qt, &proxy_fn);
        let q_text = clean_social_text(
            qt.get("text").and_then(Value::as_str).unwrap_or(""),
            !q_imgs.is_empty() || q_video.is_some(),
        );
        if q_text.is_empty() && q_imgs.is_empty() && q_video.is_none() {
            return None;
        }
        let q_tid = qt.get("id_str").and_then(Value::as_str).unwrap_or("");
        Some(SocialQuotedPost {
            author: q_name.to_string(),
            handle: if q_uname.is_empty() {
                String::new()
            } else {
                format!("@{q_uname}")
            },
            text: q_text,
            url: if !q_uname.is_empty() && !q_tid.is_empty() {
                Some(format!("https://x.com/{q_uname}/status/{q_tid}"))
            } else {
                None
            },
            images: q_imgs,
            video: q_video,
            ..Default::default()
        })
    });

    let mut raw_text = payload
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut links: Vec<SocialLinkCard> = Vec::new();
    let quoted_url = quoted.as_ref().and_then(|q| q.url.as_deref());
    if let Some(urls) = payload.pointer("/entities/urls").and_then(Value::as_array) {
        for u in urls {
            let short = u.get("url").and_then(Value::as_str).unwrap_or("");
            let expanded = u.get("expanded_url").and_then(Value::as_str).unwrap_or("");
            let display = u.get("display_url").and_then(Value::as_str).unwrap_or("");
            if !short.is_empty() && !expanded.is_empty() {
                if quoted_url == Some(expanded) {
                    raw_text = raw_text.replace(short, "");
                } else {
                    raw_text = raw_text.replace(short, expanded);
                    let domain = domain_from_url(expanded);
                    if !links.iter().any(|l| l.url == expanded) {
                        links.push(SocialLinkCard {
                            url: expanded.to_string(),
                            title: if display.is_empty() {
                                domain.clone()
                            } else {
                                display.to_string()
                            },
                            description: String::new(),
                            thumb: None,
                            domain,
                        });
                    }
                }
            }
        }
    }
    if let Some(media) = payload.pointer("/entities/media").and_then(Value::as_array) {
        for m in media {
            if let Some(short) = m.get("url").and_then(Value::as_str) {
                raw_text = raw_text.replace(short, "");
            }
        }
    }

    let clean_text = clean_social_text(
        &raw_text,
        !images.is_empty() || video.is_some() || quoted.is_some(),
    );
    if clean_text.is_empty() && images.is_empty() && video.is_none() && quoted.is_none() {
        return None;
    }

    let created_raw = payload
        .get("created_at")
        .and_then(Value::as_str)
        .map(String::from);
    let ts = created_raw
        .as_deref()
        .map(parse_x_created_at_ms)
        .unwrap_or(0);

    Some(build_clipped_x_article(
        tid,
        author_name,
        uname,
        avatar,
        clean_text,
        None,
        None,
        None,
        images,
        video,
        quoted,
        links,
        payload
            .get("favorite_count")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        0,
        payload
            .get("conversation_count")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        created_raw,
        ts,
        fallback_url,
    ))
}

/// Parses an X GraphQL `TweetResultByRestId` payload into a structured `RssArticle`.
pub fn parse_graphql_single_tweet(
    proxy_fn: impl Fn(&str) -> String,
    payload: &Value,
    fallback_url: &str,
) -> Option<(String, Option<String>, RssArticle)> {
    let res_node = payload.pointer("/data/tweetResult/result")?;
    let outer_tw = unwrap_tweet_result(res_node)?;
    let outer_legacy = outer_tw.get("legacy").unwrap_or(&Value::Null);
    let tw = outer_legacy
        .pointer("/retweeted_status_result/result")
        .and_then(unwrap_tweet_result)
        .unwrap_or(outer_tw);
    let legacy = tw.get("legacy").unwrap_or(&Value::Null);
    let tid = tw
        .get("rest_id")
        .or_else(|| legacy.get("id_str"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let user_res = tw.pointer("/core/user_results/result").unwrap_or(&Value::Null);
    let (author_name, uname, avatar) = extract_x_user_profile(user_res, "", "X");
    let raw_text = extract_tweet_text(tw);
    let (images, video, _) = extract_x_media(legacy, &proxy_fn);
    let quoted = tw
        .pointer("/quoted_status_result/result")
        .and_then(unwrap_tweet_result)
        .and_then(|qt| {
            let qt_legacy = qt.get("legacy").unwrap_or(&Value::Null);
            let qt_raw = extract_tweet_text(qt);
            let (qt_imgs, qt_video, _) = extract_x_media(qt_legacy, &proxy_fn);
            let (qt_text, _) = expand_x_urls_and_cards(qt, &qt_raw, None);
            if qt_text.is_empty() && qt_imgs.is_empty() && qt_video.is_none() {
                return None;
            }
            let q_user_res = qt.pointer("/core/user_results/result").unwrap_or(&Value::Null);
            let (q_name, q_uname, _) = extract_x_user_profile(q_user_res, "", "Quoted");
            let q_tid = qt
                .get("rest_id")
                .or_else(|| qt_legacy.get("id_str"))
                .and_then(Value::as_str)
                .unwrap_or("");
            Some(SocialQuotedPost {
                author: q_name,
                handle: if q_uname.is_empty() {
                    String::new()
                } else {
                    format!("@{q_uname}")
                },
                text: qt_text,
                url: if !q_uname.is_empty() && !q_tid.is_empty() {
                    Some(format!("https://x.com/{q_uname}/status/{q_tid}"))
                } else {
                    None
                },
                images: qt_imgs,
                video: qt_video,
                ..Default::default()
            })
        });
    let x_article = extract_x_article_from_graphql(tw, &proxy_fn);
    let quoted_url = quoted.as_ref().and_then(|q| q.url.as_deref());
    let (expanded_text, links) = expand_x_urls_and_cards(tw, &raw_text, quoted_url);
    let (clean_text, title_override, content_html_override, cover_override) =
        if let Some(xa) = x_article {
            (
                xa.plain_text,
                (!xa.title.is_empty()).then_some(xa.title),
                Some(xa.body_html),
                xa.cover_image,
            )
        } else {
            (
                clean_social_text(
                    &expanded_text,
                    !images.is_empty() || video.is_some() || quoted.is_some(),
                ),
                None,
                None,
                None,
            )
        };
    if clean_text.is_empty() && images.is_empty() && video.is_none() && quoted.is_none() {
        return None;
    }
    let created_raw = legacy.get("created_at").and_then(Value::as_str).map(String::from);
    let ts = created_raw
        .as_deref()
        .map(parse_x_created_at_ms)
        .unwrap_or(0);
    Some(build_clipped_x_article(
        tid,
        author_name,
        uname,
        avatar,
        clean_text,
        title_override,
        content_html_override,
        cover_override,
        images,
        video,
        quoted,
        links,
        legacy.get("favorite_count").and_then(Value::as_i64).unwrap_or(0),
        legacy.get("retweet_count").and_then(Value::as_i64).unwrap_or(0),
        legacy.get("reply_count").and_then(Value::as_i64).unwrap_or(0),
        created_raw,
        ts,
        fallback_url,
    ))
}

async fn fetch_x_single_via_cookie(
    state: &SipState,
    tweet_id: &str,
    fallback_url: &str,
) -> Result<(String, Option<String>, RssArticle)> {
    let raw_secret = state
        .local_keys
        .lock()
        .get(KEY_X_COOKIE)
        .cloned()
        .unwrap_or_default();
    let parsed = parse_x_cookie(&raw_secret).ok_or_else(|| anyhow!("未登录 X 账号"))?;
    let (open, _, reason) = circuit_status();
    if open {
        return Err(anyhow!("X 直连冷却中：{reason}"));
    }
    let (ct0, cookie_hdr) = ensure_ct0(state, &parsed).await?;
    let _ = discover_live_query_ids(state, false).await;
    let qids = tweet_result_qids();
    let vars = json!({
        "tweetId": tweet_id,
        "withCommunity": false,
        "includePromotedContent": false,
        "withVoice": false
    })
    .to_string();
    let feats = tweets_features_json_for("TweetResultByRestId");
    let field_toggles = json!({
        "withArticleRichContentState": true,
        "withArticlePlainText": true
    })
    .to_string();
    for qid in qids {
        let url = format!(
            "https://x.com/i/api/graphql/{qid}/TweetResultByRestId?variables={}&features={}&fieldToggles={}",
            urlencoding::encode(&vars),
            urlencoding::encode(&feats),
            urlencoding::encode(&field_toggles)
        );
        if let Ok((200, v)) = x_gql_get(state, &url, &cookie_hdr, &ct0).await {
            if let Some(parsed_art) =
                parse_graphql_single_tweet(normalize_social_media_url, &v, fallback_url)
            {
                return Ok(parsed_art);
            }
        }
    }
    Err(anyhow!("X GraphQL 未返回有效推文"))
}

/// Clips a single X status URL into a structured `RssArticle` (preserving MP4 video, photos, quote, avatar, and link cards).
/// Tier order: 0. Local cache (<1ms) -> 1+2. FxTwitter + Syndication hedged concurrent race -> 3. Logged-in X Cookie GraphQL.
pub(crate) async fn clip_x_single_post(state: &SipState, raw_url: &str) -> Result<Value> {
    let (handle_opt, tweet_id) =
        extract_x_status_target(raw_url).ok_or_else(|| anyhow!("非单条 X 推文链接"))?;
    let handle_seg = handle_opt.as_deref().unwrap_or("i");

    // Tier 0: Local memory preview cache or SQLite social article (zero network round-trip)
    let cached = state
        .get_preview_article(&format!("clip:x:{tweet_id}"))
        .or_else(|| state.rss_read().get_article(&format!("social:x:{tweet_id}")).ok().flatten());
    if let Some(article) = cached {
        if !needs_x_article_hydration(&article)
            && article.content_html.as_deref().is_some_and(|s| !s.trim().is_empty())
        {
            let meta = article
                .social_meta_json
                .as_deref()
                .and_then(|s| serde_json::from_str::<SocialPostMeta>(s).ok());
            let author_name = meta
                .as_ref()
                .map(|m| m.author.trim())
                .filter(|s| !s.is_empty())
                .unwrap_or(article.source_name.as_str())
                .to_string();
            let handle_for_feed = meta
                .as_ref()
                .map(|m| m.handle.trim().trim_start_matches('@').to_string())
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("x.com"))
                .or_else(|| handle_opt.clone());
            let author_feed_url = handle_for_feed.map(|h| format!("https://x.com/{h}"));
            return Ok(json!({
                "article": article,
                "authorFeedUrl": author_feed_url,
                "authorName": author_name,
                "platform": "x",
            }));
        }
    }

    // Tier 1 + 2: Hedged concurrent race (FxTwitter starts immediately; Syndication starts after 350ms)
    let fx_url = format!("https://api.fxtwitter.com/{handle_seg}/status/{tweet_id}");
    let syn_url = format!(
        "https://cdn.syndication.twimg.com/tweet-result?id={tweet_id}&lang=zh&token=a"
    );
    let fx_fut = async {
        let resp = state
            .http()
            .get(&fx_url)
            .header("User-Agent", "Sip/1.0")
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let v = resp.json::<Value>().await.ok()?;
        parse_fxtwitter_tweet(normalize_social_media_url, &v, raw_url)
    };
    let syn_fut = async {
        tokio::time::sleep(Duration::from_millis(350)).await;
        let resp = state
            .http()
            .get(&syn_url)
            .header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let v = resp.json::<Value>().await.ok()?;
        parse_syndication_tweet(normalize_social_media_url, &v, raw_url)
    };

    tokio::pin!(fx_fut);
    tokio::pin!(syn_fut);
    let raced = tokio::select! {
        res = &mut fx_fut => match res {
            Some(hit) => Some(hit),
            None => syn_fut.await,
        },
        res = &mut syn_fut => match res {
            Some(hit) => Some(hit),
            None => fx_fut.await,
        },
    };
    if let Some((author_name, author_feed_url, article)) = raced {
        state.cache_preview_article(article.clone());
        return Ok(json!({
            "article": article,
            "authorFeedUrl": author_feed_url,
            "authorName": author_name,
            "platform": "x",
        }));
    }

    // Tier 3: Logged-in X Cookie GraphQL TweetResultByRestId (handles protected/age-gated tweets)
    if let Ok((author_name, author_feed_url, article)) =
        fetch_x_single_via_cookie(state, &tweet_id, raw_url).await
    {
        state.cache_preview_article(article.clone());
        return Ok(json!({
            "article": article,
            "authorFeedUrl": author_feed_url,
            "authorName": author_name,
            "platform": "x",
        }));
    }

    Err(anyhow!("未能通过结构化接口提取该 X 推文"))
}

fn strip_html_tags_for_len(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

/// Returns `true` when an X post / X bookmark is still a bare `x.com/i/article/<id>` stub
/// that has not yet been hydrated with the full X Article body.
pub(crate) fn needs_x_article_hydration(article: &RssArticle) -> bool {
    let is_x = article.id.starts_with("social:x:")
        || article.id.starts_with("x:")
        || article.id.starts_with("clip:x:")
        || extract_x_status_target(&article.link).is_some();
    if !is_x {
        return false;
    }
    let html = article.content_html.as_deref().unwrap_or("");
    if html.contains("x-article-body") {
        return false;
    }
    let html_low = html.to_ascii_lowercase();
    let title_low = article.title.to_ascii_lowercase();
    let summary_low = article.summary.to_ascii_lowercase();
    let has_article_ref = html_low.contains("x.com/i/article/")
        || html_low.contains("twitter.com/i/article/")
        || title_low.contains("x.com/i/article/")
        || title_low.contains("twitter.com/i/article/")
        || summary_low.contains("x.com/i/article/")
        || summary_low.contains("twitter.com/i/article/");
    if !has_article_ref {
        return false;
    }
    strip_html_tags_for_len(html).trim().chars().count() < 600
}

/// Fetches the full X Article (`ExtractedXArticle`) for a tweet via FxTwitter first (zero Cookie risk),
/// falling back to logged-in X Cookie GraphQL `TweetResultByRestId`.
async fn fetch_x_article_payload(
    state: &SipState,
    handle_opt: Option<&str>,
    tweet_id: &str,
) -> Result<ExtractedXArticle> {
    let handle_seg = handle_opt.unwrap_or("i");
    let fx_url = format!("https://api.fxtwitter.com/{handle_seg}/status/{tweet_id}");
    if let Ok(resp) = state
        .http()
        .get(&fx_url)
        .header("User-Agent", "Sip/1.0")
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(v) = resp.json::<Value>().await {
                if let Some(art_node) = v.pointer("/tweet/article").filter(|n| n.is_object()) {
                    if let Some(extracted) = extract_x_article(art_node, &normalize_social_media_url) {
                        return Ok(extracted);
                    }
                }
            }
        }
    }

    // Fallback: logged-in X Cookie GraphQL TweetResultByRestId
    let raw_secret = state
        .local_keys
        .lock()
        .get(KEY_X_COOKIE)
        .cloned()
        .unwrap_or_default();
    if let Some(parsed) = parse_x_cookie(&raw_secret) {
        let (open, _, _) = circuit_status();
        if !open {
            if let Ok((ct0, cookie_hdr)) = ensure_ct0(state, &parsed).await {
                let _ = discover_live_query_ids(state, false).await;
                let qids = tweet_result_qids();
                let vars = json!({
                    "tweetId": tweet_id,
                    "withCommunity": false,
                    "includePromotedContent": false,
                    "withVoice": false
                })
                .to_string();
                let feats = tweets_features_json_for("TweetResultByRestId");
                let field_toggles = json!({
                    "withArticleRichContentState": true,
                    "withArticlePlainText": true
                })
                .to_string();
                for qid in qids {
                    let url = format!(
                        "https://x.com/i/api/graphql/{qid}/TweetResultByRestId?variables={}&features={}&fieldToggles={}",
                        urlencoding::encode(&vars),
                        urlencoding::encode(&feats),
                        urlencoding::encode(&field_toggles)
                    );
                    if let Ok((200, v)) = x_gql_get(state, &url, &cookie_hdr, &ct0).await {
                        if let Some(res_node) = v.pointer("/data/tweetResult/result") {
                            if let Some(outer_tw) = unwrap_tweet_result(res_node) {
                                let outer_legacy = outer_tw.get("legacy").unwrap_or(&Value::Null);
                                let tw = outer_legacy
                                    .pointer("/retweeted_status_result/result")
                                    .and_then(unwrap_tweet_result)
                                    .unwrap_or(outer_tw);
                                if let Some(extracted) =
                                    extract_x_article_from_graphql(tw, &normalize_social_media_url)
                                {
                                    return Ok(extracted);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Err(anyhow!("未能获取该 X 长文的完整正文"))
}

/// On-demand hydrator for X Article stub rows (`x.com/i/article/<id>`): fetches the full
/// rich DraftJS body + inline images + cover + title, persists to SQLite when `persist` is true,
/// and returns the hydrated `RssArticle`.
pub(crate) async fn hydrate_x_article(
    state: &SipState,
    existing: &RssArticle,
    persist: bool,
) -> Result<RssArticle> {
    let (handle_opt, tweet_id) = extract_x_status_target(&existing.link)
        .or_else(|| {
            let tid = existing
                .id
                .strip_prefix("social:x:")
                .or_else(|| existing.id.strip_prefix("x:"))
                .or_else(|| existing.id.strip_prefix("clip:x:"))?;
            if !tid.is_empty() && tid.chars().all(|c| c.is_ascii_digit()) {
                Some((None, tid.to_string()))
            } else {
                None
            }
        })
        .ok_or_else(|| anyhow!("无法从该 X 长文中解析推文 ID"))?;

    let extracted = fetch_x_article_payload(state, handle_opt.as_deref(), &tweet_id).await?;
    let mut updated = existing.clone();
    if !extracted.title.is_empty() {
        let old_title_low = existing.title.to_ascii_lowercase();
        if old_title_low.contains("x.com/i/article/") || old_title_low.contains("twitter.com/i/article/") {
            updated.title_zh = None;
        }
        updated.title = extracted.title.clone();
    }
    updated.summary = if !extracted.preview_text.is_empty() {
        extracted.preview_text.chars().take(280).collect()
    } else {
        extracted.plain_text.chars().take(280).collect()
    };
    updated.content_html = Some(extracted.body_html.clone());
    if let Some(cov) = extracted.cover_image {
        updated.image = Some(cov);
    }
    updated.reading_minutes = ((extracted.plain_text.chars().count() / 350).max(1)) as i32;
    if !updated.labels.iter().any(|l| l == "X Article") {
        updated.labels.push("X Article".to_string());
    }

    if persist {
        let _ = state.rss_db.lock().upsert_articles(&[updated.clone()]);
    }
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_full_cookie_and_bare_auth_token() {
        let full = parse_x_cookie("guest_id=v1; auth_token=abc12345678901234567890; ct0=csrf999; lang=zh").unwrap();
        assert_eq!(full.auth_token, "abc12345678901234567890");
        assert_eq!(full.ct0.as_deref(), Some("csrf999"));
        assert!(full.raw_cookie.contains("auth_token=abc12345678901234567890"));
        assert!(full.raw_cookie.contains("ct0=csrf999"));

        let bare = parse_x_cookie("abc12345678901234567890").unwrap();
        assert_eq!(bare.auth_token, "abc12345678901234567890");
        assert_eq!(bare.ct0, None);

        let header = parse_x_cookie("Cookie: guest_id=v1; auth_token=hdr12345678901234567890; ct0=csrf_hdr").unwrap();
        assert_eq!(header.auth_token, "hdr12345678901234567890");
        assert_eq!(header.ct0.as_deref(), Some("csrf_hdr"));

        let header_lower = parse_x_cookie("cookie: auth_token=low12345678901234567890").unwrap();
        assert_eq!(header_lower.auth_token, "low12345678901234567890");
        assert_eq!(header_lower.ct0, None);

        assert_eq!(parse_x_cookie(""), None);
        assert_eq!(parse_x_cookie("not a cookie"), None);
        assert_eq!(parse_x_cookie("guest_id=v1; lang=zh"), None);
    }

    #[test]
    fn parses_graphql_tweets_in_strict_newest_first_order_with_note_tweet() {
        let sample = json!({
            "data": {
                "user": {
                    "result": {
                        "timeline_v2": {
                            "timeline": {
                                "instructions": [{
                                    "entries": [
                                        {
                                            "content": {
                                                "itemContent": {
                                                    "tweet_results": {
                                                        "result": {
                                                            "rest_id": "1001",
                                                            "core": { "user_results": { "result": { "legacy": { "name": "向阳乔木", "screen_name": "vista8" } } } },
                                                            "legacy": {
                                                                "id_str": "1001",
                                                                "created_at": "Tue Apr 08 08:00:00 +0000 2025",
                                                                "full_text": "较早的一条推文",
                                                                "favorite_count": 50
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        },
                                        {
                                            "content": {
                                                "itemContent": {
                                                    "tweet_results": {
                                                        "result": {
                                                            "rest_id": "2002",
                                                            "core": { "user_results": { "result": { "legacy": { "name": "向阳乔木", "screen_name": "vista8" } } } },
                                                            "note_tweet": { "note_tweet_results": { "result": { "text": "最新发布的完整长推文内容，不会被截断。" } } },
                                                            "legacy": {
                                                                "id_str": "2002",
                                                                "created_at": "Sun Dec 13 10:00:00 +0000 2026",
                                                                "full_text": "最新发布的完整…",
                                                                "favorite_count": 12
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    ]
                                }]
                            }
                        }
                    }
                }
            }
        });
        let (name, _, arts) =
            parse_graphql_user_tweets(|u| u.to_string(), "social:vista8", "vista8", "@vista8", None, &sample);
        assert_eq!(name, "向阳乔木");
        assert_eq!(arts.len(), 2);
        assert_eq!(arts[0].id, "social:x:2002");
        assert_eq!(arts[0].content_html.as_deref(), Some("<p>最新发布的完整长推文内容，不会被截断。</p>"));
        assert_eq!(arts[1].id, "social:x:1001");
    }

    #[test]
    fn extracts_x_2026_core_avatar_mp4_video_and_tco_link_card() {
        let sample = json!({
            "data": {
                "user": {
                    "result": {
                        "timeline_v2": {
                            "timeline": {
                                "instructions": [{
                                    "entries": [{
                                        "content": {
                                            "itemContent": {
                                                "tweet_results": {
                                                    "result": {
                                                        "rest_id": "3003",
                                                        "core": {
                                                            "user_results": {
                                                                "result": {
                                                                    "core": { "name": "宝玉", "screen_name": "dotey" },
                                                                    "avatar": { "image_url": "https://pbs.twimg.com/profile_images/1/ava_normal.jpg" }
                                                                }
                                                            }
                                                        },
                                                        "card": {
                                                            "legacy": {
                                                                "binding_values": [
                                                                    { "key": "card_url", "value": { "string_value": "https://openai.com/index/gpt-5/" } },
                                                                    { "key": "title", "value": { "string_value": "Introducing GPT-5" } },
                                                                    { "key": "domain", "value": { "string_value": "openai.com" } }
                                                                ]
                                                            }
                                                        },
                                                        "legacy": {
                                                            "id_str": "3003",
                                                            "created_at": "Sun Dec 13 10:00:00 +0000 2026",
                                                            "full_text": "Check out this demo https://t.co/abc123",
                                                            "entities": {
                                                                "urls": [{
                                                                    "url": "https://t.co/abc123",
                                                                    "expanded_url": "https://openai.com/index/gpt-5/",
                                                                    "display_url": "openai.com/index/gpt-5"
                                                                }]
                                                            },
                                                            "extended_entities": {
                                                                "media": [{
                                                                    "type": "video",
                                                                    "media_url_https": "https://pbs.twimg.com/ext_tw_video_thumb/poster.jpg",
                                                                    "video_info": {
                                                                        "duration_millis": 15000,
                                                                        "variants": [
                                                                            { "content_type": "application/x-mpegURL", "url": "https://video.twimg.com/low.m3u8" },
                                                                            { "bitrate": 832000, "content_type": "video/mp4", "url": "https://video.twimg.com/mid.mp4" },
                                                                            { "bitrate": 2176000, "content_type": "video/mp4", "url": "https://video.twimg.com/hd.mp4" }
                                                                        ]
                                                                    }
                                                                }]
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }]
                                }]
                            }
                        }
                    }
                }
            }
        });
        let (name, av, arts) =
            parse_graphql_user_tweets(normalize_social_media_url, "social:dotey", "dotey", "@dotey", None, &sample);
        assert_eq!(name, "宝玉");
        assert_eq!(av.as_deref(), Some("https://pbs.twimg.com/profile_images/1/ava_400x400.jpg"));
        assert_eq!(arts.len(), 1);
        assert_eq!(arts[0].video_url.as_deref(), Some("https://video.twimg.com/hd.mp4"));
        let body = arts[0].content_html.as_deref().unwrap();
        assert!(body.contains("https://openai.com/index/gpt-5/"));
        let meta: SocialPostMeta = serde_json::from_str(arts[0].social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(meta.video.unwrap().duration_ms, Some(15000));
        assert_eq!(meta.links[0].title, "Introducing GPT-5");
    }

    #[test]
    fn circuit_breaker_opens_and_resets_cleanly() {
        reset_circuit_breaker();
        assert!(!circuit_status().0);
        trip_circuit("测试 429 熔断");
        let (open, rem, reason) = circuit_status();
        assert!(open);
        assert!(rem > 3500);
        assert!(reason.contains("429"));
        reset_circuit_breaker();
        assert!(!circuit_status().0);
    }

    #[test]
    fn parses_graphql_bookmarks_with_note_tweet_media_and_cursor() {
        let sample = json!({
            "data": {
                "bookmark_timeline_v2": {
                    "timeline": {
                        "instructions": [
                            {
                                "entries": [
                                    {
                                        "entryId": "tweet-55501",
                                        "content": {
                                            "itemContent": {
                                                "tweet_results": {
                                                    "result": {
                                                        "__typename": "Tweet",
                                                        "rest_id": "55501",
                                                        "views": { "count": "4200" },
                                                        "note_tweet": {
                                                            "note_tweet_results": {
                                                                "result": { "text": "完整长文书签内容，不截断。" }
                                                            }
                                                        },
                                                        "core": {
                                                            "user_results": {
                                                                "result": {
                                                                    "legacy": {
                                                                        "name": "向阳乔木",
                                                                        "screen_name": "vista8",
                                                                        "profile_image_url_https": "https://pbs.twimg.com/a_normal.jpg"
                                                                    }
                                                                }
                                                            }
                                                        },
                                                        "legacy": {
                                                            "id_str": "55501",
                                                            "created_at": "Sun Dec 13 10:00:00 +0000 2026",
                                                            "full_text": "截断版本…",
                                                            "favorite_count": 88,
                                                            "retweet_count": 12,
                                                            "reply_count": 5,
                                                            "entities": {
                                                                "urls": [
                                                                    {
                                                                        "expanded_url": "https://blog.qiaomu.ai/post",
                                                                        "display_url": "blog.qiaomu.ai/post"
                                                                    }
                                                                ]
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    },
                                    {
                                        "entryId": "cursor-bottom-99",
                                        "content": { "value": "NEXT_PAGE_CURSOR_1" }
                                    }
                                ]
                            }
                        ]
                    }
                }
            }
        });
        let (items, cursor) = parse_graphql_bookmarks(|u| format!("/proxy?u={u}"), &sample);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].tweet_id, "55501");
        assert_eq!(items[0].text, "完整长文书签内容，不截断。");
        assert_eq!(items[0].author_handle, "vista8");
        assert_eq!(items[0].external_urls.len(), 1);
        assert_eq!(items[0].metrics.as_ref().unwrap().views, 4200);
        assert_eq!(cursor.as_deref(), Some("NEXT_PAGE_CURSOR_1"));
    }

    #[test]
    fn parses_x_typeahead_users_with_chinese_names_and_hd_avatar() {
        let payload = json!({
            "users": [
                {
                    "screen_name": "lifesinger",
                    "name": "玉伯",
                    "profile_image_url_https": "https://pbs.twimg.com/profile_images/12345/abc_normal.jpg",
                    "ext_is_blue_verified": true,
                    "social_context": { "text": "语雀 / YouMind" },
                    "followers_count": 52000
                },
                {
                    "screen_name": "vista8",
                    "name": "向阳乔木",
                    "profile_image_url_https": "https://pbs.twimg.com/profile_images/999/xyz_normal.png",
                    "verified": false,
                    "possibly_sensitive": true
                }
            ]
        });
        let users = parse_x_typeahead_users(&payload);
        assert_eq!(users.len(), 2);
        assert_eq!(users[0].screen_name, "lifesinger");
        assert_eq!(users[0].name, "玉伯");
        assert_eq!(
            users[0].avatar.as_deref(),
            Some("https://pbs.twimg.com/profile_images/12345/abc_400x400.jpg")
        );
        assert!(users[0].verified);
        assert!(users[0].has_real_bio);
        assert!(!users[0].possibly_sensitive);
        assert_eq!(users[0].bio, "语雀 / YouMind");
        assert_eq!(users[0].followers, Some(52000));
        assert_eq!(users[1].bio, "X 用户 @vista8");
        assert!(!users[1].has_real_bio);
        assert!(users[1].possibly_sensitive);
    }

    #[test]
    fn filters_sensitive_tweets_in_graphql_user_tweets() {
        let sample = json!({
            "data": {
                "user": {
                    "result": {
                        "timeline_v2": {
                            "timeline": {
                                "instructions": [{
                                    "entries": [
                                        {
                                            "content": {
                                                "itemContent": {
                                                    "tweet_results": {
                                                        "result": {
                                                            "__typename": "Tweet",
                                                            "rest_id": "101",
                                                            "core": {
                                                                "user_results": {
                                                                    "result": {
                                                                        "legacy": {
                                                                            "name": "Demo",
                                                                            "screen_name": "demo"
                                                                        }
                                                                    }
                                                                }
                                                            },
                                                            "legacy": {
                                                                "id_str": "101",
                                                                "created_at": "Sun Dec 13 10:00:00 +0000 2026",
                                                                "full_text": "Adult sensitive tweet",
                                                                "possibly_sensitive": true
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        },
                                        {
                                            "content": {
                                                "itemContent": {
                                                    "tweet_results": {
                                                        "result": {
                                                            "__typename": "Tweet",
                                                            "rest_id": "102",
                                                            "core": {
                                                                "user_results": {
                                                                    "result": {
                                                                        "legacy": {
                                                                            "name": "Demo",
                                                                            "screen_name": "demo"
                                                                        }
                                                                    }
                                                                }
                                                            },
                                                            "legacy": {
                                                                "id_str": "102",
                                                                "created_at": "Sun Dec 13 11:00:00 +0000 2026",
                                                                "full_text": "Clean engineering update",
                                                                "possibly_sensitive_editable": true
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    ]
                                }]
                            }
                        }
                    }
                }
            }
        });
        let (_, _, arts) =
            parse_graphql_user_tweets(normalize_social_media_url, "social:demo", "demo", "@demo", None, &sample);
        assert_eq!(arts.len(), 1);
        assert_eq!(arts[0].id, "social:x:102");
    }

    #[test]
    fn extracts_x_status_targets_across_url_variants() {
        assert_eq!(
            extract_x_status_target("https://x.com/vista8/status/2133109274297663938"),
            Some((Some("vista8".into()), "2133109274297663938".into()))
        );
        assert_eq!(
            extract_x_status_target("https://twitter.com/vista8/status/2133109274297663938/video/1?s=20"),
            Some((Some("vista8".into()), "2133109274297663938".into()))
        );
        assert_eq!(
            extract_x_status_target("https://x.com/i/web/status/2133109274297663938"),
            Some((None, "2133109274297663938".into()))
        );
        assert_eq!(extract_x_status_target("https://x.com/vista8"), None);
    }

    #[test]
    fn parses_fxtwitter_video_tweet_with_highest_bitrate_mp4_and_poster() {
        let payload = json!({
            "code": 200,
            "tweet": {
                "id": "2133109274297663938",
                "url": "https://x.com/vista8/status/2133109274297663938",
                "text": "Seedance 2.6 效果演示片，全是回忆啊。",
                "created_at": "Wed Dec 16 07:57:36 +0000 2026",
                "created_timestamp": 1797407856,
                "likes": 10,
                "retweets": 2,
                "replies": 16,
                "author": {
                    "name": "向阳乔木",
                    "screen_name": "vista8",
                    "avatar_url": "https://pbs.twimg.com/profile_images/1/ava_normal.jpg"
                },
                "media": {
                    "all": [{
                        "type": "video",
                        "url": "https://video.twimg.com/amplify_video/1/vid/1920x1080/hd.mp4",
                        "thumbnail_url": "https://pbs.twimg.com/amplify_video_thumb/1/img/poster.jpg",
                        "duration": 171.933,
                        "formats": [
                            { "url": "https://video.twimg.com/amplify_video/1/pl/hls.m3u8", "container": "m3u8" },
                            { "url": "https://video.twimg.com/amplify_video/1/vid/480x270/sd.mp4", "bitrate": 256000, "container": "mp4" },
                            { "url": "https://video.twimg.com/amplify_video/1/vid/1920x1080/hd.mp4", "bitrate": 10368000, "container": "mp4" }
                        ]
                    }]
                }
            }
        });
        let (author_name, feed_url, art) = parse_fxtwitter_tweet(
            normalize_social_media_url,
            &payload,
            "https://x.com/vista8/status/2133109274297663938",
        )
        .expect("should parse fxtwitter video tweet");
        assert_eq!(author_name, "向阳乔木");
        assert_eq!(feed_url.as_deref(), Some("https://x.com/vista8"));
        assert_eq!(art.id, "clip:x:2133109274297663938");
        assert_eq!(
            art.video_url.as_deref(),
            Some("https://video.twimg.com/amplify_video/1/vid/1920x1080/hd.mp4")
        );
        let meta: SocialPostMeta =
            serde_json::from_str(art.social_meta_json.as_deref().unwrap()).unwrap();
        let vid = meta.video.expect("video meta should be present");
        assert_eq!(
            vid.url,
            "https://video.twimg.com/amplify_video/1/vid/1920x1080/hd.mp4"
        );
        assert_eq!(
            vid.poster.as_deref(),
            Some("https://pbs.twimg.com/amplify_video_thumb/1/img/poster.jpg")
        );
        assert_eq!(vid.duration_ms, Some(171933));
        assert!(!vid.is_gif);
        assert_eq!(
            meta.avatar.as_deref(),
            Some("https://pbs.twimg.com/profile_images/1/ava_400x400.jpg")
        );
    }

    #[test]
    fn parses_syndication_video_tweet_with_iso_timestamp_and_variants() {
        let payload = json!({
            "id_str": "2133109274297663938",
            "created_at": "2026-12-16T07:57:36.000Z",
            "favorite_count": 10,
            "conversation_count": 16,
            "text": "演示视频 https://t.co/HlyCZQbjrg",
            "entities": {
                "media": [{ "url": "https://t.co/HlyCZQbjrg" }]
            },
            "user": {
                "name": "向阳乔木",
                "screen_name": "vista8",
                "profile_image_url_https": "https://pbs.twimg.com/profile_images/1/ava_normal.jpg"
            },
            "mediaDetails": [{
                "type": "video",
                "media_url_https": "https://pbs.twimg.com/amplify_video_thumb/1/img/poster.jpg",
                "video_info": {
                    "duration_millis": 171933,
                    "variants": [
                        { "content_type": "application/x-mpegURL", "url": "https://video.twimg.com/1.m3u8" },
                        { "bitrate": 832000, "content_type": "video/mp4", "url": "https://video.twimg.com/mid.mp4" },
                        { "bitrate": 10368000, "content_type": "video/mp4", "url": "https://video.twimg.com/1080p.mp4" }
                    ]
                }
            }]
        });
        let (author_name, feed_url, art) = parse_syndication_tweet(
            normalize_social_media_url,
            &payload,
            "https://x.com/vista8/status/2133109274297663938",
        )
        .expect("should parse syndication video tweet");
        assert_eq!(author_name, "向阳乔木");
        assert_eq!(feed_url.as_deref(), Some("https://x.com/vista8"));
        assert_eq!(art.video_url.as_deref(), Some("https://video.twimg.com/1080p.mp4"));
        assert!(art.published_ts > 0);
        assert_eq!(art.content_html.as_deref(), Some("<p>演示视频</p>"));
        let meta: SocialPostMeta =
            serde_json::from_str(art.social_meta_json.as_deref().unwrap()).unwrap();
        assert_eq!(meta.video.unwrap().duration_ms, Some(171933));
    }

    #[test]
    fn extracts_x_article_rich_draftjs_blocks_links_and_inline_media() {
        let article_json = json!({
            "title": "TRAE Agent Team 深度实测",
            "preview_text": "这是一篇关于未来公司的长文预览。",
            "cover_media": {
                "media_id": "cov1",
                "media_info": {
                    "__typename": "ApiImage",
                    "original_img_url": "https://pbs.twimg.com/media/cover.jpg"
                }
            },
            "media_entities": [
                {
                    "media_id": "img1",
                    "media_info": {
                        "__typename": "ApiImage",
                        "original_img_url": "https://pbs.twimg.com/media/inline1.jpg"
                    }
                }
            ],
            "content": {
                "blocks": [
                    { "type": "header-two", "text": "核心观点", "inlineStyleRanges": [], "entityRanges": [] },
                    {
                        "type": "unstyled",
                        "text": "火箭🚀测试加粗和官网链接。",
                        "inlineStyleRanges": [{ "offset": 4, "length": 4, "style": "Bold" }],
                        "entityRanges": [{ "offset": 9, "length": 4, "key": 0 }]
                    },
                    {
                        "type": "atomic",
                        "text": " ",
                        "inlineStyleRanges": [],
                        "entityRanges": [{ "offset": 0, "length": 1, "key": 1 }]
                    },
                    { "type": "blockquote", "text": "熟悉 + 意外 = 惊喜", "inlineStyleRanges": [], "entityRanges": [] },
                    { "type": "unordered-list-item", "text": "要点一", "inlineStyleRanges": [], "entityRanges": [] },
                    { "type": "unordered-list-item", "text": "要点二", "inlineStyleRanges": [], "entityRanges": [] }
                ],
                "entityMap": [
                    { "key": "0", "value": { "type": "LINK", "data": { "url": "https://sip.qiaomu.ai/" } } },
                    { "key": "1", "value": { "type": "MEDIA", "data": { "mediaItems": [{ "mediaId": "img1" }] } } }
                ]
            }
        });

        let extracted = extract_x_article(&article_json, &|u| u.to_string()).expect("extract x article");
        assert_eq!(extracted.title, "TRAE Agent Team 深度实测");
        assert_eq!(extracted.cover_image.as_deref(), Some("https://pbs.twimg.com/media/cover.jpg"));
        assert!(extracted.body_html.contains("x-article-body"));
        assert!(extracted.body_html.contains("https://pbs.twimg.com/media/cover.jpg"));
        assert!(extracted.body_html.contains("<h2>核心观点</h2>"));
        assert!(extracted.body_html.contains("<strong>测试加粗</strong>"));
        assert!(extracted.body_html.contains(r#"<a href="https://sip.qiaomu.ai/" target="_blank" rel="noopener noreferrer">官网链接</a>"#));
        assert!(extracted.body_html.contains("https://pbs.twimg.com/media/inline1.jpg"));
        assert!(extracted.body_html.contains("<blockquote><p>熟悉 + 意外 = 惊喜</p></blockquote>"));
        assert!(extracted.body_html.contains("<ul>\n<li>要点一</li>\n<li>要点二</li>\n</ul>"));
    }

    #[test]
    fn detects_x_article_stubs_for_on_demand_hydration() {
        let mut stub = RssArticle {
            id: "social:x:2132689169956888861".into(),
            source_id: "social:1".into(),
            source_name: "Miller".into(),
            origin: "social".into(),
            title: "https://x.com/i/article/2133177420777746432".into(),
            title_zh: None,
            summary: "https://x.com/i/article/2133177420777746432".into(),
            link: "https://x.com/TuyetloanP81840/status/2132689169956888861".into(),
            image: None,
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: 0,
            content_html: Some(r#"<p><a href="https://x.com/i/article/2133177420777746432">x.com/i/article/2133177420777746432</a></p>"#.into()),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec!["X".into()],
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: None,
        };
        assert!(needs_x_article_hydration(&stub));

        stub.content_html = Some("<div class=\"x-article-body\"><p>完整长文</p></div>".into());
        assert!(!needs_x_article_hydration(&stub));
    }
}
