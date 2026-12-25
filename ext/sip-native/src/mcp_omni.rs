/**
 * [INPUT]: 调研优先使用 topic，兼容旧助理的 query。显式空来源不回退联网。depends on state::SipState, ambient_brain, bilibili, discovery, hn, hn_discussion, media, mcp_handlers, readability, social, social_discover, ted, wechat_mp, youtube, subcast_core::{ai, ctx::NoopSink, db, llm, ops, settings}
 * [OUTPUT]: 播客先剔除视频再截取。exports smart_excerpt, query_platform_fanout, handle_fetch_content, handle_research, handle_translate, handle_generate_cards, handle_run_pipeline
 * [POS]: CLI-converged omnichannel acquisition, parallel fan-out, two-phase intelligence research, translation, card generation, and multi-stage pipeline engine shared by HTTP and stdio MCP
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::diagnostics::SipErrorCode;
use crate::mcp_handlers;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use subcast_core::{ai, ctx::NoopSink, db as subcast_db, llm, ops, settings};
use tokio::task::JoinSet;

const PLATFORM_TIMEOUT: Duration = Duration::from_secs(10);
const ENRICH_TIMEOUT: Duration = Duration::from_secs(5);

fn invalid_params(msg: impl Into<String>) -> anyhow::Error {
    anyhow!("[{}] {}", SipErrorCode::InvalidParams.as_str(), msg.into())
}

fn non_empty_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn parse_string_list(args: &Value, array_key: &str, csv_key: Option<&str>) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = args.get(array_key).and_then(Value::as_array) {
        for v in arr {
            if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                out.push(s.to_string());
            }
        }
    }
    if out.is_empty() {
        if let Some(ck) = csv_key {
            if let Some(raw) = args.get(ck).and_then(Value::as_str) {
                for part in raw.split(',') {
                    let s = part.trim();
                    if !s.is_empty() {
                        out.push(s.to_string());
                    }
                }
            }
        }
    }
    out
}

/// Preserves head (45%), middle (20%), and tail (35%) cleanly on Unicode char boundaries.
pub fn smart_excerpt(text: &str, max_chars: usize) -> String {
    let clean = text.trim();
    if max_chars == 0 || clean.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = clean.chars().collect();
    if chars.len() <= max_chars {
        return clean.to_string();
    }
    let marker_budget = 64usize;
    if max_chars <= marker_budget * 2 {
        return chars.into_iter().take(max_chars).collect();
    }
    let usable = max_chars - marker_budget;
    let head_len = (usable * 45) / 100;
    let mid_len = (usable * 20) / 100;
    let tail_len = usable.saturating_sub(head_len + mid_len);

    let head: String = chars[..head_len].iter().collect();
    let mid_start = chars.len().saturating_sub(mid_len) / 2;
    let mid_end = (mid_start + mid_len).min(chars.len());
    let mid: String = chars[mid_start..mid_end].iter().collect();
    let tail_start = chars.len().saturating_sub(tail_len);
    let tail: String = chars[tail_start..].iter().collect();

    format!("{head}\n\n[... middle excerpt ...]\n\n{mid}\n\n[... tail excerpt ...]\n\n{tail}")
}

fn format_text_slice(
    text: &str,
    excerpt_mode: &str,
    offset: usize,
    max_chars: usize,
) -> (String, usize, Option<usize>, bool) {
    let total = text.chars().count();
    if excerpt_mode.eq_ignore_ascii_case("smart") && offset == 0 && total > max_chars {
        let excerpt = smart_excerpt(text, max_chars);
        return (excerpt, total, None, true);
    }
    mcp_handlers::slice_chars(text, offset, max_chars)
}

fn expand_platforms(raw: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut push = |p: &str| {
        if !out.iter().any(|x: &String| x == p) {
            out.push(p.to_string());
        }
    };
    for item in raw {
        let low = item.trim().to_ascii_lowercase();
        let norm = match low.as_str() {
            "yt" => "youtube",
            "bili" => "bilibili",
            "gh" => "github",
            "bsky" => "bluesky",
            "wx" => "wechat",
            "xiaohongshu" => "xhs",
            "twitter" => "x",
            "hackernews" => "hn",
            "podcasts" => "podcast",
            "blog" => "blogs",
            "pack" => "packs",
            "tg" => "telegram",
            "gnews" | "googlenews" => "google_news",
            other => other,
        };
        match norm {
            "radar" => {
                for p in ["reddit", "hn", "youtube", "github", "bluesky"] {
                    push(p);
                }
            }
            "all" => {
                for p in ["local", "reddit", "hn", "youtube", "podcast"] {
                    push(p);
                }
            }
            "" => {}
            single => push(single),
        }
    }
    if out.is_empty() {
        out.push("local".to_string());
    }
    out
}

fn strip_html_quick(raw: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_chars + 64));
    let mut in_tag = false;
    for ch in raw.chars() {
        if ch == '<' {
            in_tag = true;
            continue;
        }
        if ch == '>' {
            in_tag = false;
            out.push(' ');
            continue;
        }
        if !in_tag {
            out.push(ch);
            if out.chars().count() >= max_chars * 2 {
                break;
            }
        }
    }
    out.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect()
}

fn is_media_url(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    if !(low.starts_with("http://") || low.starts_with("https://")) {
        return false;
    }
    for pat in [
        "youtube.com/watch",
        "youtu.be/",
        "youtube.com/shorts/",
        "youtube.com/live/",
        "bilibili.com/video/",
        "b23.tv/",
        "xiaoyuzhoufm.com/episode/",
        "podcasts.apple.com/",
        "ted.com/talks/",
        "lex.qiaomu.ai/ep/",
    ] {
        if low.contains(pat) {
            return true;
        }
    }
    false
}

fn is_reddit_thread_url(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    (low.contains("reddit.com/r/") || low.contains("old.reddit.com/r/")) && low.contains("/comments/")
}

fn is_social_post_url(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    if !(low.starts_with("http://") || low.starts_with("https://")) {
        return false;
    }
    for pat in [
        "x.com/",
        "twitter.com/",
        "weibo.com/",
        "m.weibo.cn/",
        "zhihu.com/",
        "okjike.com/",
        "xiaohongshu.com/",
        "xhslink.com/",
        "bsky.app/",
        "threads.net/",
    ] {
        if low.contains(pat) {
            return true;
        }
    }
    false
}

fn resolve_episode_by_show_selector(state: &SipState, show_q: &str, selector: &str) -> Option<String> {
    let sq = show_q.trim().to_lowercase();
    let sel = selector.trim().to_lowercase();
    if sq.is_empty() || sel.is_empty() {
        return None;
    }
    let shows_val = crate::media::list_shows(state).ok()?;
    let shows = shows_val.get("shows")?.as_array()?;
    let matched_show = shows.iter().find(|s| {
        let title = s.get("title").and_then(Value::as_str).unwrap_or("").to_lowercase();
        let author = s.get("author").and_then(Value::as_str).unwrap_or("").to_lowercase();
        let id = s.get("id").and_then(Value::as_str).unwrap_or("").to_lowercase();
        id == sq || title.contains(&sq) || author.contains(&sq)
    })?;
    let show_id = matched_show.get("id")?.as_str()?;
    let eps_val = crate::media::list_episodes(state, Some(show_id), None, None, 50, 0).ok()?;
    let eps = eps_val.get("episodes")?.as_array()?;
    if eps.is_empty() {
        return None;
    }
    if sel == "latest" || sel == "new" || sel == "newest" || sel == "最新" || sel == "1" {
        return eps[0].get("id").and_then(Value::as_str).map(str::to_string);
    }
    if let Ok(idx1) = sel.parse::<usize>() {
        if idx1 >= 1 && idx1 <= eps.len() {
            return eps[idx1 - 1].get("id").and_then(Value::as_str).map(str::to_string);
        }
    }
    eps.iter()
        .find(|e| {
            let t = e.get("title").and_then(Value::as_str).unwrap_or("").to_lowercase();
            let id = e.get("id").and_then(Value::as_str).unwrap_or("").to_lowercase();
            id == sel || t.contains(&sel)
        })
        .and_then(|e| e.get("id").and_then(Value::as_str))
        .map(str::to_string)
}

fn find_local_episode_by_url(state: &SipState, url: &str) -> Option<String> {
    let trimmed = url.trim().trim_end_matches('/');
    let conn = state.subcast.db.lock();
    conn.query_row(
        "SELECT id FROM episodes WHERE link = ?1 OR link = ?2 LIMIT 1",
        [trimmed, &format!("{trimmed}/")],
        |r| r.get::<_, String>(0),
    )
    .ok()
}

fn resolve_ai_provider(state: &SipState, key_p: &str, key_m: &str) -> Result<settings::ResolvedProvider> {
    let resolved = crate::media::resolve_scenario_provider(&state.subcast, key_p, key_m, None, None)
        .or_else(|_| settings::resolve_chat_provider(&state.subcast, None, None))?;
    if !settings::provider_ready(&resolved) {
        return Err(anyhow!(
            "[{}] AI model is not ready. Configure an API key or enable a local CLI agent in Sip Settings.",
            SipErrorCode::AiProviderNotReady.as_str()
        ));
    }
    Ok(resolved)
}

// ── 1. Universal One-Shot Target Resolver & Fast Content Waterfall ───────────

pub fn handle_fetch_content(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let t0 = Instant::now();
    let target = non_empty_arg(args, "target").ok_or_else(|| {
        invalid_params(
            "Missing 'target'. Supports 'Show:latest', 'Show:#506', ep:/art:/book: IDs, Reddit/HN/YouTube/Bilibili/Social/Web URLs, local file paths, or fuzzy search.",
        )
    })?;
    let no_enrich = args.get("no_enrich").and_then(Value::as_bool).unwrap_or(false);
    let include_zh = args.get("include_zh").and_then(Value::as_bool).unwrap_or(true);
    let excerpt_mode = args
        .get("excerpt_mode")
        .and_then(Value::as_str)
        .unwrap_or("paginate");
    let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let max_chars = args
        .get("max_chars")
        .and_then(Value::as_u64)
        .unwrap_or(mcp_handlers::DEFAULT_DOC_MAX_CHARS as u64)
        .clamp(
            mcp_handlers::MIN_DOC_MAX_CHARS as u64,
            mcp_handlers::MAX_DOC_MAX_CHARS as u64,
        ) as usize;

    // 1. Explicit modality prefixes
    if let Some(id) = target.strip_prefix("ep:") {
        let mut bundle = mcp_handlers::resolve_episode_content_bundle(
            state, id, !no_enrich, true, include_zh, 0,
            mcp_handlers::MAX_DOC_MAX_CHARS.saturating_mul(20),
        )?;
        return finalize_episode_fetch(&mut bundle, excerpt_mode, offset, max_chars, t0);
    }
    if let Some(id) = target.strip_prefix("art:") {
        let mut doc = mcp_handlers::handle_get_document(
            state,
            &json!({ "id": id, "hydrate": !no_enrich, "offset": offset, "max_chars": max_chars }),
        )?;
        attach_elapsed(&mut doc, t0);
        return Ok(doc);
    }
    if let Some(id) = target.strip_prefix("book:") {
        let mut book = mcp_handlers::handle_get_book(
            state,
            &json!({ "id": id, "offset": offset, "max_chars": max_chars }),
        )?;
        attach_elapsed(&mut book, t0);
        return Ok(book);
    }

    // 2. Live URLs (HN, Reddit thread, Media, Social, General Web)
    if target.starts_with("http://") || target.starts_with("https://") {
        if let Some(hn_id) = crate::hn::extract_hn_id_from_url(target) {
            let disc = state.rt.block_on(crate::hn_discussion::get_hn_discussion(
                state, &hn_id, None, false,
            ))?;
            let val = serde_json::to_value(disc)?;
            let title = val["title"].as_str().unwrap_or("").to_string();
            let summary = val["summary"].as_str().unwrap_or("").to_string();
            let comments: Vec<String> = val["comments"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .take(20)
                        .filter_map(|c| {
                            let a = c["author"].as_str().unwrap_or("anon");
                            let t = strip_html_quick(c["text"].as_str().unwrap_or(""), 600);
                            if t.is_empty() { None } else { Some(format!("@{a}: {t}")) }
                        })
                        .collect()
                })
                .unwrap_or_default();
            let primary_raw = if !comments.is_empty() {
                format!("{summary}\n\n## Top Comments\n{}", comments.join("\n\n"))
            } else {
                summary.clone()
            };
            let (chunk, total, next_off, has_more) =
                format_text_slice(&primary_raw, excerpt_mode, offset, max_chars);
            return Ok(json!({
                "kind": "hn",
                "id": format!("hn:{hn_id}"),
                "title": title,
                "url": target,
                "primaryText": chunk,
                "guide": if summary.is_empty() { Value::Null } else { json!(summary) },
                "deepArticle": Value::Null,
                "notes": "",
                "comments": comments,
                "highlights": [],
                "offset": offset.min(total),
                "nextOffset": next_off,
                "totalChars": total,
                "hasMore": has_more,
                "elapsedMs": t0.elapsed().as_millis() as u64,
            }));
        }
        if is_reddit_thread_url(target) {
            let thread = state
                .rt
                .block_on(crate::social_discover::fetch_reddit_thread(state, target, 20))?;
            let title = thread["title"].as_str().unwrap_or("").to_string();
            let selftext = thread["selftext"].as_str().unwrap_or("").trim().to_string();
            let comments: Vec<String> = thread["comments"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let combined = if !comments.is_empty() {
                format!("{selftext}\n\n## Top Comments\n{}", comments.join("\n\n"))
            } else {
                selftext
            };
            let (chunk, total, next_off, has_more) =
                format_text_slice(&combined, excerpt_mode, offset, max_chars);
            return Ok(json!({
                "kind": "reddit",
                "id": target,
                "title": title,
                "author": thread["author"],
                "subreddit": thread["subreddit"],
                "url": target,
                "primaryText": chunk,
                "guide": Value::Null,
                "deepArticle": Value::Null,
                "notes": "",
                "comments": comments,
                "highlights": [],
                "offset": offset.min(total),
                "nextOffset": next_off,
                "totalChars": total,
                "hasMore": has_more,
                "elapsedMs": t0.elapsed().as_millis() as u64,
            }));
        }
        if is_media_url(target) {
            if let Some(eid) = find_local_episode_by_url(state, target) {
                let mut bundle = mcp_handlers::resolve_episode_content_bundle(
                    state, &eid, !no_enrich, true, include_zh, 0,
                    mcp_handlers::MAX_DOC_MAX_CHARS.saturating_mul(20),
                )?;
                return finalize_episode_fetch(&mut bundle, excerpt_mode, offset, max_chars, t0);
            }
            let preview = state
                .rt
                .block_on(crate::media::preview_media(state, target, false))?;
            let notes = preview["episode"]["notes"]
                .as_str()
                .or_else(|| preview["description"].as_str())
                .unwrap_or("")
                .to_string();
            let (chunk, total, next_off, has_more) =
                format_text_slice(&notes, excerpt_mode, offset, max_chars);
            return Ok(json!({
                "kind": "media_preview",
                "id": preview["episode"]["id"].as_str().unwrap_or(target),
                "title": preview["episode"]["title"].as_str().or_else(|| preview["title"].as_str()).unwrap_or(target),
                "url": target,
                "primaryText": chunk,
                "preview": preview,
                "guide": Value::Null,
                "deepArticle": Value::Null,
                "notes": notes,
                "comments": [],
                "highlights": [],
                "offset": offset.min(total),
                "nextOffset": next_off,
                "totalChars": total,
                "hasMore": has_more,
                "elapsedMs": t0.elapsed().as_millis() as u64,
            }));
        }
        if is_social_post_url(target) {
            let preview = state
                .rt
                .block_on(crate::social::preview_social(state, target, None))?;
            let body = preview["article"]["contentHtml"]
                .as_str()
                .map(|s| strip_html_quick(s, max_chars * 2))
                .or_else(|| preview["article"]["summary"].as_str().map(str::to_string))
                .unwrap_or_default();
            let (chunk, total, next_off, has_more) =
                format_text_slice(&body, excerpt_mode, offset, max_chars);
            return Ok(json!({
                "kind": "social",
                "id": preview["article"]["id"].as_str().unwrap_or(target),
                "title": preview["article"]["title"].as_str().unwrap_or(target),
                "url": target,
                "primaryText": chunk,
                "preview": preview,
                "guide": Value::Null,
                "deepArticle": Value::Null,
                "notes": "",
                "comments": [],
                "highlights": [],
                "offset": offset.min(total),
                "nextOffset": next_off,
                "totalChars": total,
                "hasMore": has_more,
                "elapsedMs": t0.elapsed().as_millis() as u64,
            }));
        }
        // General Web URL via Sip's 3-layer readability extractor
        let extracted = state
            .rt
            .block_on(crate::readability::fetch_and_extract_article(state, target, true))?;
        let (chunk, total, next_off, has_more) =
            format_text_slice(&extracted.content_markdown, excerpt_mode, offset, max_chars);
        return Ok(json!({
            "kind": "web",
            "id": target,
            "title": extracted.title,
            "author": extracted.byline,
            "siteName": extracted.site_name,
            "engine": extracted.engine,
            "url": extracted.url,
            "primaryText": chunk,
            "guide": Value::Null,
            "deepArticle": Value::Null,
            "notes": extracted.excerpt,
            "comments": [],
            "highlights": [],
            "offset": offset.min(total),
            "nextOffset": next_off,
            "totalChars": total,
            "hasMore": has_more,
            "elapsedMs": t0.elapsed().as_millis() as u64,
        }));
    }

    // 3. `Show:selector` (e.g. `Lex Fridman:latest`, `Lex Fridman:#506`)
    if let Some((show_q, sel)) = target.split_once(':') {
        if !Path::new(target).is_file() && !show_q.contains('/') && !show_q.contains('\\') {
            if let Some(eid) = resolve_episode_by_show_selector(state, show_q, sel) {
                let mut bundle = mcp_handlers::resolve_episode_content_bundle(
                    state, &eid, !no_enrich, true, include_zh, 0,
                    mcp_handlers::MAX_DOC_MAX_CHARS.saturating_mul(20),
                )?;
                return finalize_episode_fetch(&mut bundle, excerpt_mode, offset, max_chars, t0);
            }
        }
    }

    // 4. Local file path
    let p = Path::new(target);
    if p.is_file() {
        let raw = std::fs::read(p)?;
        let cap = raw.len().min(512 * 1024);
        let text = String::from_utf8_lossy(&raw[..cap]).into_owned();
        let title = p
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("local-file")
            .to_string();
        let (chunk, total, next_off, has_more) =
            format_text_slice(&text, excerpt_mode, offset, max_chars);
        return Ok(json!({
            "kind": "local_file",
            "id": target,
            "title": title,
            "url": target,
            "primaryText": chunk,
            "guide": Value::Null,
            "deepArticle": Value::Null,
            "notes": "",
            "comments": [],
            "highlights": [],
            "offset": offset.min(total),
            "nextOffset": next_off,
            "totalChars": total,
            "hasMore": has_more,
            "elapsedMs": t0.elapsed().as_millis() as u64,
        }));
    }

    // 5. Bare local ID (article -> episode -> book)
    if state.rss_read().get_article(target)?.is_some() {
        let mut doc = mcp_handlers::handle_get_document(
            state,
            &json!({ "id": target, "hydrate": !no_enrich, "offset": offset, "max_chars": max_chars }),
        )?;
        attach_elapsed(&mut doc, t0);
        return Ok(doc);
    }
    if subcast_db::get_episode_resolved(&state.subcast.db.lock(), target)
        .ok()
        .flatten()
        .is_some()
    {
        let mut bundle = mcp_handlers::resolve_episode_content_bundle(
            state, target, !no_enrich, true, include_zh, 0,
            mcp_handlers::MAX_DOC_MAX_CHARS.saturating_mul(20),
        )?;
        return finalize_episode_fetch(&mut bundle, excerpt_mode, offset, max_chars, t0);
    }
    if state.book_db.lock().get_book(target)?.is_some() {
        let mut book = mcp_handlers::handle_get_book(
            state,
            &json!({ "id": target, "offset": offset, "max_chars": max_chars }),
        )?;
        attach_elapsed(&mut book, t0);
        return Ok(book);
    }

    // 6. Fuzzy fallback across entire library
    let search = crate::ambient_brain::hybrid_search_knowledge_sorted(
        state, target, None, 3, "relevance",
    )?;
    if let Some(first_hit) = search["hits"].as_array().and_then(|a| a.first()) {
        if let Some(hit_id) = first_hit["id"].as_str().filter(|s| !s.is_empty()) {
            let mut doc = mcp_handlers::handle_get_document(
                state,
                &json!({ "id": hit_id, "hydrate": !no_enrich, "offset": offset, "max_chars": max_chars }),
            )?;
            if let Some(obj) = doc.as_object_mut() {
                obj.insert("matchedByFuzzy".to_string(), json!(target));
                obj.insert("elapsedMs".to_string(), json!(t0.elapsed().as_millis() as u64));
            }
            return Ok(doc);
        }
    }

    Err(invalid_params(format!(
        "Could not resolve target '{target}'. Pass 'Show:latest', an ID (ep:/art:/book:), a URL, or a local file path."
    )))
}

fn finalize_episode_fetch(
    bundle: &mut Value,
    excerpt_mode: &str,
    offset: usize,
    max_chars: usize,
    t0: Instant,
) -> Result<Value> {
    let full_tr = bundle
        .get("transcriptChunk")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let (chunk, total, next_off, has_more) =
        format_text_slice(&full_tr, excerpt_mode, offset, max_chars);
    let ep_id = bundle["episode"]["id"].as_str().unwrap_or("").to_string();
    let title = bundle["episode"]["title"].as_str().unwrap_or("").to_string();
    let url = bundle["episode"]["link"].as_str().unwrap_or("").to_string();
    Ok(json!({
        "kind": "episode",
        "id": ep_id,
        "title": title,
        "url": url,
        "episode": bundle["episode"],
        "show": bundle["show"],
        "isFavorite": bundle["isFavorite"],
        "guide": bundle["guide"],
        "deepArticle": bundle["deepArticle"],
        "notes": bundle["notes"],
        "transcriptMeta": bundle["transcriptMeta"],
        "primaryText": chunk,
        "comments": [],
        "highlights": bundle["highlights"],
        "offset": offset.min(total),
        "nextOffset": next_off,
        "totalChars": total,
        "hasMore": has_more,
        "elapsedMs": t0.elapsed().as_millis() as u64,
    }))
}

fn attach_elapsed(val: &mut Value, t0: Instant) {
    if let Some(obj) = val.as_object_mut() {
        obj.insert("elapsedMs".to_string(), json!(t0.elapsed().as_millis() as u64));
    }
}

// ── 2. Parallel Multi-Platform Fan-Out & Two-Phase Research Engine ──────────

#[derive(Clone, Debug)]
struct ResearchHit {
    platform: String,
    kind: String,
    title: String,
    author: String,
    snippet: String,
    url: String,
    published: String,
    metrics: String,
}

async fn query_one_platform_normalized(
    state: Arc<SipState>,
    platform: String,
    query: String,
    target: String,
    sort: String,
    subreddit: Option<String>,
    limit: usize,
) -> (String, Vec<ResearchHit>, Option<String>) {
    let want_content = matches!(target.as_str(), "auto" | "all" | "content" | "posts" | "videos");
    let want_creators = matches!(target.as_str(), "auto" | "all" | "creators" | "channels" | "people");

    let fut = async {
        let mut hits = Vec::new();
        let mut notice: Option<String> = None;

        match platform.as_str() {
            "local" | "article" | "media" | "book" | "highlight" | "obsidian" | "weread" => {
                let types = if platform == "local" {
                    None
                } else {
                    Some(vec![platform.clone()])
                };
                if let Ok(val) = crate::ambient_brain::hybrid_search_knowledge_sorted(
                    &state, &query, types.as_deref(), limit, &sort,
                ) {
                    if let Some(arr) = val["hits"].as_array() {
                        for h in arr {
                            hits.push(ResearchHit {
                                platform: format!("local:{}", h["sourceKind"].as_str().unwrap_or("local")),
                                kind: h["kind"].as_str().unwrap_or("local").to_string(),
                                title: h["title"].as_str().unwrap_or("").to_string(),
                                author: h["subtitle"].as_str().unwrap_or("").to_string(),
                                snippet: h["snippet"].as_str().unwrap_or("").to_string(),
                                url: h["url"].as_str().unwrap_or("").to_string(),
                                published: h["publishedAt"]
                                    .as_i64()
                                    .and_then(mcp_handlers::epoch_to_iso)
                                    .unwrap_or_default(),
                                metrics: String::new(),
                            });
                        }
                    }
                }
            }
            "reddit" => {
                if want_content {
                    let (items, n) = crate::social_discover::search_reddit_posts_with_notice(
                        &state,
                        &query,
                        &sort,
                        subreddit.as_deref(),
                        limit,
                    )
                    .await;
                    notice = n;
                    for p in items {
                        hits.push(ResearchHit {
                            platform: "reddit".into(),
                            kind: "post".into(),
                            title: p.title,
                            author: p.author,
                            snippet: p.snippet,
                            url: p.url,
                            published: p.published_text.unwrap_or_default(),
                            metrics: p.metrics_text.unwrap_or_default(),
                        });
                    }
                }
                if want_creators && subreddit.is_none() {
                    let subs = crate::social_discover::search_reddit_live(&state, &query, limit.min(6)).await;
                    for s in subs {
                        hits.push(ResearchHit {
                            platform: "reddit".into(),
                            kind: "subreddit".into(),
                            title: s.name,
                            author: s.handle,
                            snippet: s.bio,
                            url: s.input_url,
                            published: String::new(),
                            metrics: s.followers.unwrap_or_default(),
                        });
                    }
                }
            }
            "hn" => {
                if query.trim().is_empty() {
                    if let Ok((_lbl, _av, _site, arts, _mode)) =
                        crate::hn::fetch_hn_topic_stories(&state, "hn-topic:frontpage", "frontpage").await
                    {
                        for a in arts.into_iter().take(limit) {
                            hits.push(ResearchHit {
                                platform: "hn".into(),
                                kind: "post".into(),
                                title: a.title,
                                author: a.source_name,
                                snippet: a.summary,
                                url: a.link,
                                published: mcp_handlers::epoch_to_iso(a.published_ts).unwrap_or_default(),
                                metrics: String::new(),
                            });
                        }
                    }
                } else {
                    for p in crate::social_discover::search_hn_posts(&query, &sort, limit).await {
                        hits.push(ResearchHit {
                            platform: "hn".into(),
                            kind: "post".into(),
                            title: p.title,
                            author: p.author,
                            snippet: p.snippet,
                            url: p.url,
                            published: p.published_text.unwrap_or_default(),
                            metrics: p.metrics_text.unwrap_or_default(),
                        });
                    }
                }
            }
            "youtube" => {
                if want_content {
                    if let Ok(v) = crate::youtube::search(&state, &query, "video", limit).await {
                        if let Some(arr) = v["results"].as_array() {
                            for it in arr.iter().take(limit) {
                                hits.push(ResearchHit {
                                    platform: "youtube".into(),
                                    kind: "video".into(),
                                    title: it["title"].as_str().unwrap_or("").to_string(),
                                    author: it["author"].as_str().unwrap_or("").to_string(),
                                    snippet: it["intro"].as_str().unwrap_or("").to_string(),
                                    url: it["feedUrl"].as_str().or_else(|| it["url"].as_str()).unwrap_or("").to_string(),
                                    published: String::new(),
                                    metrics: String::new(),
                                });
                            }
                        }
                    }
                }
                if want_creators {
                    if let Ok(v) = crate::youtube::search(&state, &query, "channel", limit.min(6)).await {
                        if let Some(arr) = v["results"].as_array() {
                            for it in arr.iter().take(limit.min(6)) {
                                hits.push(ResearchHit {
                                    platform: "youtube".into(),
                                    kind: "channel".into(),
                                    title: it["title"].as_str().unwrap_or("").to_string(),
                                    author: it["author"].as_str().unwrap_or("").to_string(),
                                    snippet: it["intro"].as_str().unwrap_or("").to_string(),
                                    url: it["feedUrl"].as_str().or_else(|| it["url"].as_str()).unwrap_or("").to_string(),
                                    published: String::new(),
                                    metrics: String::new(),
                                });
                            }
                        }
                    }
                }
            }
            "bilibili" => {
                if want_content {
                    if let Ok(v) = crate::bilibili::search(&state, &query, "video", limit).await {
                        if let Some(arr) = v["results"].as_array() {
                            for it in arr.iter().take(limit) {
                                hits.push(ResearchHit {
                                    platform: "bilibili".into(),
                                    kind: "video".into(),
                                    title: it["title"].as_str().unwrap_or("").to_string(),
                                    author: it["author"].as_str().unwrap_or("").to_string(),
                                    snippet: it["intro"].as_str().unwrap_or("").to_string(),
                                    url: it["feedUrl"].as_str().or_else(|| it["url"].as_str()).unwrap_or("").to_string(),
                                    published: String::new(),
                                    metrics: String::new(),
                                });
                            }
                        }
                    }
                }
            }
            "podcast" => {
                if let Ok(v) = crate::media::search_media(&state, &query, None).await {
                    if let Some(arr) = v["results"].as_array() {
                        for it in arr.iter().filter(|it| it["isVideo"] != true).take(limit) {
                            hits.push(ResearchHit {
                                platform: "podcast".into(),
                                kind: "podcast".into(),
                                title: it["title"].as_str().unwrap_or("").to_string(),
                                author: it["author"].as_str().unwrap_or("").to_string(),
                                snippet: it["intro"].as_str().or_else(|| it["description"].as_str()).unwrap_or("").to_string(),
                                url: it["feedUrl"].as_str().or_else(|| it["url"].as_str()).unwrap_or("").to_string(),
                                published: String::new(),
                                metrics: String::new(),
                            });
                        }
                    }
                }
            }
            "ted" => {
                let res = if query.trim().is_empty() {
                    crate::ted::browse(&state, "newest", limit).await
                } else {
                    crate::ted::search(&state, &query, limit).await
                };
                if let Ok(v) = res {
                    if let Some(arr) = v["results"].as_array() {
                        for it in arr.iter().take(limit) {
                            hits.push(ResearchHit {
                                platform: "ted".into(),
                                kind: "video".into(),
                                title: it["title"].as_str().unwrap_or("").to_string(),
                                author: it["author"].as_str().unwrap_or("TED").to_string(),
                                snippet: it["intro"].as_str().unwrap_or("").to_string(),
                                url: it["feedUrl"].as_str().or_else(|| it["url"].as_str()).unwrap_or("").to_string(),
                                published: String::new(),
                                metrics: String::new(),
                            });
                        }
                    }
                }
            }
            "github" | "bluesky" => {
                if let Ok(v) = crate::social_discover::search_platform_content(&state, &platform, &query, limit).await {
                    if let Some(arr) = v["items"].as_array() {
                        for it in arr.iter().take(limit) {
                            hits.push(ResearchHit {
                                platform: platform.clone(),
                                kind: it["mediaKind"].as_str().unwrap_or("post").to_string(),
                                title: it["title"].as_str().unwrap_or("").to_string(),
                                author: it["author"].as_str().unwrap_or("").to_string(),
                                snippet: it["snippet"].as_str().unwrap_or("").to_string(),
                                url: it["url"].as_str().unwrap_or("").to_string(),
                                published: it["publishedText"].as_str().unwrap_or("").to_string(),
                                metrics: it["metricsText"].as_str().unwrap_or("").to_string(),
                            });
                        }
                    }
                }
            }
            "web" | "news" | "scholar" | "forum" | "semantic" | "threads" | "medium"
            | "douyin" | "sspai" | "arxiv" | "google_news" => {
                if let Ok(v) = crate::social_discover::search_platform_content(&state, &platform, &query, limit).await {
                    if let Some(n) = v["notice"].as_str() {
                        notice = Some(n.to_string());
                    }
                    if let Some(arr) = v["items"].as_array() {
                        for it in arr.iter().take(limit) {
                            hits.push(ResearchHit {
                                platform: platform.clone(),
                                kind: it["mediaKind"].as_str().unwrap_or("article").to_string(),
                                title: it["title"].as_str().unwrap_or("").to_string(),
                                author: it["author"].as_str().unwrap_or("").to_string(),
                                snippet: it["snippet"].as_str().unwrap_or("").to_string(),
                                url: it["url"].as_str().unwrap_or("").to_string(),
                                published: it["publishedText"].as_str().unwrap_or("").to_string(),
                                metrics: it["metricsText"].as_str().unwrap_or("").to_string(),
                            });
                        }
                    }
                }
            }
            "telegram" | "substack" => {
                if want_content {
                    if let Ok(v) = crate::social_discover::search_platform_content(&state, &platform, &query, limit).await {
                        if let Some(n) = v["notice"].as_str() {
                            notice = Some(n.to_string());
                        }
                        if let Some(arr) = v["items"].as_array() {
                            for it in arr.iter().take(limit) {
                                hits.push(ResearchHit {
                                    platform: platform.clone(),
                                    kind: it["mediaKind"].as_str().unwrap_or("post").to_string(),
                                    title: it["title"].as_str().unwrap_or("").to_string(),
                                    author: it["author"].as_str().unwrap_or("").to_string(),
                                    snippet: it["snippet"].as_str().unwrap_or("").to_string(),
                                    url: it["url"].as_str().unwrap_or("").to_string(),
                                    published: it["publishedText"].as_str().unwrap_or("").to_string(),
                                    metrics: it["metricsText"].as_str().unwrap_or("").to_string(),
                                });
                            }
                        }
                    }
                }
                if want_creators {
                    if let Ok(v) = crate::social::search_people(&state, &query, Some(&platform), Some(limit.min(8))).await {
                        if let Some(arr) = v["results"].as_array().or_else(|| v["people"].as_array()) {
                            for p in arr.iter().take(limit.min(8)) {
                                hits.push(ResearchHit {
                                    platform: platform.clone(),
                                    kind: "channel".into(),
                                    title: p["name"].as_str().unwrap_or("").to_string(),
                                    author: p["handle"].as_str().unwrap_or("").to_string(),
                                    snippet: p["bio"].as_str().unwrap_or("").to_string(),
                                    url: p["inputUrl"].as_str().unwrap_or("").to_string(),
                                    published: String::new(),
                                    metrics: p["followers"].as_str().unwrap_or("").to_string(),
                                });
                            }
                        }
                    }
                }
            }
            "blogs" | "wechat_catalog" => {
                let col = if platform == "blogs" { "blogs" } else { "wechat" };
                let (items, _total) = crate::discovery::query_discovery(col, &query, limit);
                for it in items {
                    hits.push(ResearchHit {
                        platform: platform.clone(),
                        kind: "feed".into(),
                        title: it.name,
                        author: it.subtitle,
                        snippet: it.description,
                        url: it.url,
                        published: String::new(),
                        metrics: String::new(),
                    });
                }
            }
            "packs" => {
                let val = crate::social_discover::list_starter_packs(&state);
                if let Some(arr) = val["packs"].as_array() {
                    let ql = query.to_lowercase();
                    for pack in arr {
                        let title = pack["title"].as_str().unwrap_or("");
                        let sub = pack["subtitle"].as_str().unwrap_or("");
                        if ql.is_empty() || title.to_lowercase().contains(&ql) || sub.to_lowercase().contains(&ql) {
                            hits.push(ResearchHit {
                                platform: "packs".into(),
                                kind: "pack".into(),
                                title: title.to_string(),
                                author: pack["id"].as_str().unwrap_or("").to_string(),
                                snippet: sub.to_string(),
                                url: String::new(),
                                published: String::new(),
                                metrics: format!("{} items", pack["items"].as_array().map(|a| a.len()).unwrap_or(0)),
                            });
                        }
                    }
                }
            }
            "wechat" => {
                if want_content {
                    if let Ok((arts, _, _)) = crate::wechat_mp::search_wechat_articles(&state, &query).await {
                        for a in arts.into_iter().take(limit) {
                            hits.push(ResearchHit {
                                platform: "wechat".into(),
                                kind: "article".into(),
                                title: a.title,
                                author: a.wx_name,
                                snippet: a.summary,
                                url: a.url,
                                published: mcp_handlers::epoch_to_iso(a.published_ts).unwrap_or_default(),
                                metrics: if a.read_count > 0 { format!("{} reads", a.read_count) } else { String::new() },
                            });
                        }
                    }
                }
            }
            other => {
                if want_content
                    && matches!(other, "x" | "weibo" | "zhihu" | "xhs" | "xiaohongshu")
                    && crate::everyinfra::is_configured(&state)
                {
                    let norm_p = if other == "xhs" { "xiaohongshu" } else { other };
                    if let Ok(v) = crate::social_discover::search_platform_content(&state, norm_p, &query, limit).await {
                        if let Some(arr) = v["items"].as_array() {
                            for it in arr.iter().take(limit) {
                                hits.push(ResearchHit {
                                    platform: norm_p.to_string(),
                                    kind: it["mediaKind"].as_str().unwrap_or("post").to_string(),
                                    title: it["title"].as_str().unwrap_or("").to_string(),
                                    author: it["author"].as_str().unwrap_or("").to_string(),
                                    snippet: it["snippet"].as_str().unwrap_or("").to_string(),
                                    url: it["url"].as_str().unwrap_or("").to_string(),
                                    published: it["publishedText"].as_str().unwrap_or("").to_string(),
                                    metrics: it["metricsText"].as_str().unwrap_or("").to_string(),
                                });
                            }
                        }
                    }
                }
                if want_creators {
                    if let Ok(v) = crate::social::search_people(&state, &query, Some(other), Some(limit)).await {
                        if let Some(arr) = v["people"].as_array().or_else(|| v["results"].as_array()).or_else(|| v["items"].as_array()) {
                            for p in arr.iter().take(limit) {
                                hits.push(ResearchHit {
                                    platform: other.to_string(),
                                    kind: "person".into(),
                                    title: p["name"].as_str().unwrap_or("").to_string(),
                                    author: p["handle"].as_str().unwrap_or("").to_string(),
                                    snippet: p["bio"].as_str().unwrap_or("").to_string(),
                                    url: p["inputUrl"].as_str().unwrap_or("").to_string(),
                                    published: String::new(),
                                    metrics: p["followers"].as_str().unwrap_or("").to_string(),
                                });
                            }
                        }
                    }
                }
            }
        }
        (hits, notice)
    };

    match tokio::time::timeout(PLATFORM_TIMEOUT, fut).await {
        Ok((hits, notice)) => (platform, hits, notice),
        Err(_) => (platform, Vec::new(), Some("Timed out after 10s".to_string())),
    }
}

pub fn query_platform_fanout(
    state: &Arc<SipState>,
    raw_platforms: &[String],
    query: &str,
    target: &str,
    sort: &str,
    subreddit: Option<&str>,
    limit: usize,
) -> Value {
    let t0 = Instant::now();
    let platforms = expand_platforms(raw_platforms);
    let sub_owned = subreddit.map(str::to_string);

    let (results_by_platform, notices) = state.rt.block_on(async {
        let mut set = JoinSet::new();
        for p in platforms.clone() {
            let st = Arc::clone(state);
            let q = query.to_string();
            let tgt = target.to_string();
            let srt = sort.to_string();
            let sub = sub_owned.clone();
            set.spawn(async move {
                query_one_platform_normalized(st, p, q, tgt, srt, sub, limit).await
            });
        }
        let mut by_plat: HashMap<String, Vec<Value>> = HashMap::new();
        let mut notes: HashMap<String, String> = HashMap::new();
        while let Some(res) = set.join_next().await {
            if let Ok((p, hits, note)) = res {
                let vals: Vec<Value> = hits
                    .into_iter()
                    .map(|h| {
                        json!({
                            "platform": h.platform,
                            "kind": h.kind,
                            "title": h.title,
                            "author": h.author,
                            "snippet": h.snippet,
                            "url": h.url,
                            "published": h.published,
                            "metrics": h.metrics,
                        })
                    })
                    .collect();
                by_plat.insert(p.clone(), vals);
                if let Some(n) = note {
                    notes.insert(p, n);
                }
            }
        }
        (by_plat, notes)
    });

    let mut flat_items = Vec::new();
    for p in &platforms {
        if let Some(arr) = results_by_platform.get(p) {
            flat_items.extend(arr.iter().cloned());
        }
    }

    json!({
        "query": query,
        "platforms": platforms,
        "sort": sort,
        "total": flat_items.len(),
        "items": flat_items,
        "byPlatform": results_by_platform,
        "notices": notices,
        "elapsedMs": t0.elapsed().as_millis() as u64,
    })
}

pub fn handle_research(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let t0 = Instant::now();
    let topic = non_empty_arg(args, "topic")
        .or_else(|| non_empty_arg(args, "query"))
        .ok_or_else(|| invalid_params("Missing 'topic' to research across platforms."))?;
    let mut raw_sources = parse_string_list(args, "sources", Some("on"));
    if raw_sources.is_empty() {
        if args.get("sources").is_some() || args.get("on").is_some() || args.get("platforms").is_some() {
            return Err(invalid_params("请用 sources 数组指定有效的调研来源"));
        }
        raw_sources = vec![
            "local".into(),
            "reddit".into(),
            "hn".into(),
            "youtube".into(),
            "github".into(),
        ];
    }
    let sources = expand_platforms(&raw_sources);
    let sort = args.get("sort").and_then(Value::as_str).unwrap_or("latest");
    let subreddit = non_empty_arg(args, "subreddit");
    let per_source = args
        .get("limit_per_source")
        .and_then(Value::as_u64)
        .unwrap_or(4)
        .clamp(1, 8) as usize;
    let enrich_threads = args
        .get("enrich_threads")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let synthesize = args
        .get("synthesize")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    // Phase 1: Parallel fan-out
    let fanout = query_platform_fanout(
        state,
        &sources,
        topic,
        "content",
        sort,
        subreddit,
        per_source,
    );
    let hits: Vec<Value> = fanout["items"].as_array().cloned().unwrap_or_default();
    let notices = fanout["notices"].clone();

    // Phase 2: Parallel 5s-capped enrichment on top Reddit & HN discussion threads
    let enriched_map: HashMap<usize, String> = if enrich_threads && !hits.is_empty() {
        state.rt.block_on(async {
            let mut set = JoinSet::new();
            for (idx, h) in hits.iter().enumerate() {
                let plat = h["platform"].as_str().unwrap_or("");
                let url = h["url"].as_str().unwrap_or("").to_string();
                let snippet = h["snippet"].as_str().unwrap_or("").to_string();
                if plat == "reddit" && url.contains("/comments/") {
                    let st = Arc::clone(state);
                    set.spawn(async move {
                        let res = tokio::time::timeout(
                            ENRICH_TIMEOUT,
                            crate::social_discover::fetch_reddit_thread(&st, &url, 6),
                        )
                        .await
                        .ok()
                        .and_then(Result::ok)?;
                        let mut extra = res["selftext"].as_str().unwrap_or("").trim().to_string();
                        if let Some(cs) = res["comments"].as_array() {
                            let top_cs: Vec<&str> =
                                cs.iter().take(4).filter_map(Value::as_str).collect();
                            if !top_cs.is_empty() {
                                extra.push_str("\nTop comments:\n");
                                extra.push_str(&top_cs.join("\n"));
                            }
                        }
                        Some((idx, extra))
                    });
                } else if plat == "hn" {
                    let maybe_id = crate::hn::extract_hn_id_from_url(&snippet)
                        .or_else(|| crate::hn::extract_hn_id_from_url(&url));
                    if let Some(hn_id) = maybe_id {
                        let st = Arc::clone(state);
                        set.spawn(async move {
                            let disc = tokio::time::timeout(
                                ENRICH_TIMEOUT,
                                crate::hn_discussion::get_hn_discussion(&st, &hn_id, None, false),
                            )
                            .await
                            .ok()
                            .and_then(Result::ok)?;
                            let val = serde_json::to_value(&disc).ok()?;
                            let top_cs: Vec<String> = val["comments"]
                                .as_array()
                                .map(|arr| {
                                    arr.iter()
                                        .take(4)
                                        .filter_map(|c| {
                                            let a = c["author"].as_str().unwrap_or("anon");
                                            let t = strip_html_quick(c["text"].as_str().unwrap_or(""), 280);
                                            if t.is_empty() { None } else { Some(format!("@{a}: {t}")) }
                                        })
                                        .collect()
                                })
                                .unwrap_or_default();
                            if top_cs.is_empty() {
                                None
                            } else {
                                Some((idx, format!("HN comments:\n{}", top_cs.join("\n"))))
                            }
                        });
                    }
                }
            }
            let mut out = HashMap::new();
            while let Some(res) = set.join_next().await {
                if let Ok(Some((idx, txt))) = res {
                    out.insert(idx, txt);
                }
            }
            out
        })
    } else {
        HashMap::new()
    };

    let fetch_ms = t0.elapsed().as_millis() as u64;
    let mut context_pack = String::new();
    let mut refs = Vec::new();
    for (i, h) in hits.iter().enumerate() {
        let sn = i + 1;
        let plat = h["platform"].as_str().unwrap_or("");
        let title = h["title"].as_str().unwrap_or("");
        let author = h["author"].as_str().unwrap_or("");
        let url = h["url"].as_str().unwrap_or("");
        let snippet = h["snippet"].as_str().unwrap_or("");
        let extra = enriched_map.get(&i).map(String::as_str).unwrap_or("");
        let body = if !extra.is_empty() {
            smart_excerpt(&format!("{snippet}\n{extra}"), 1600)
        } else {
            smart_excerpt(snippet, 400)
        };
        context_pack.push_str(&format!(
            "[S{sn}] ({plat}) {title} | {author}\nURL: {url}\n{body}\n\n"
        ));
        refs.push(json!({
            "ref": format!("S{sn}"),
            "platform": plat,
            "title": title,
            "url": url,
        }));
    }

    let synthesis: Option<Value> = if synthesize && !hits.is_empty() {
        let ai_cfg = resolve_ai_provider(state, "chatProvider", "chatModel")?;
        let system = "你是 Sip（细品）跨平台情报研究员。请严格基于以下 `[S1]`、`[S2]`... 素材用简体中文输出结构化简报（一句话结论、核心共识与动态、真实分歧与槽点、推荐深挖清单、参考来源 URL），关键论断必须标注 `[S#]`。";
        let brief = state.rt.block_on(ops::llm_chat(
            &state.subcast,
            &format!("mcp-research-{}", chrono::Utc::now().timestamp_millis()),
            &ai_cfg.provider,
            system,
            &[llm::Message {
                role: "user".into(),
                content: format!("主题：{topic}\n\n{context_pack}"),
            }],
            Some(4096),
            None,
            None,
            &NoopSink,
        ))?;
        Some(json!({ "model": ai_cfg.provider.model, "brief": brief }))
    } else {
        None
    };

    Ok(json!({
        "topic": topic,
        "sources": sources,
        "hits": hits,
        "refs": refs,
        "contextPack": context_pack,
        "notices": notices,
        "synthesis": synthesis,
        "fetchMs": fetch_ms,
        "elapsedMs": t0.elapsed().as_millis() as u64,
    }))
}

// ── 3. Translate, Generate Cards & Multi-Stage Pipeline ─────────────────────

pub fn handle_translate(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let t0 = Instant::now();
    let target = non_empty_arg(args, "target")
        .ok_or_else(|| invalid_params("Missing 'target'."))?;
    let target_lang = args
        .get("target_lang")
        .and_then(Value::as_str)
        .unwrap_or("zh-CN");
    let force = args.get("force").and_then(Value::as_bool).unwrap_or(false);

    let ep_id_opt = target
        .strip_prefix("ep:")
        .map(str::to_string)
        .filter(|id| {
            subcast_db::get_episode_resolved(&state.subcast.db.lock(), id)
                .ok()
                .flatten()
                .is_some()
        })
        .or_else(|| {
            subcast_db::get_episode_resolved(&state.subcast.db.lock(), target)
                .ok()
                .flatten()
                .map(|e| e.id)
        })
        .or_else(|| {
            target
                .split_once(':')
                .and_then(|(s, sel)| resolve_episode_by_show_selector(state, s, sel))
        });

    if let Some(eid) = ep_id_opt {
        let res = state.rt.block_on(ai::translate_episode(
            &state.subcast,
            &eid,
            "auto",
            None,
            None,
            None,
            target_lang,
            force,
            true,
            &NoopSink,
        ))?;
        return Ok(json!({
            "ok": true,
            "kind": "episode",
            "episodeId": eid,
            "targetLang": target_lang,
            "result": res,
            "elapsedMs": t0.elapsed().as_millis() as u64,
        }));
    }

    let bundle = handle_fetch_content(
        state,
        &json!({ "target": target, "excerpt_mode": "smart", "max_chars": 45000 }),
    )?;
    let primary = bundle["primaryText"]
        .as_str()
        .or_else(|| bundle["contentChunk"].as_str())
        .unwrap_or("");
    let ai_cfg = resolve_ai_provider(state, "chatProvider", "chatModel")?;
    let translated = state.rt.block_on(ops::llm_chat(
        &state.subcast,
        &format!("mcp-translate-{}", chrono::Utc::now().timestamp_millis()),
        &ai_cfg.provider,
        &format!(
            "你是专业译者，请将下文忠实流畅地翻译为 {target_lang}，保留原有 Markdown 结构、专有名词与数字，不要额外解释。"
        ),
        &[llm::Message {
            role: "user".into(),
            content: smart_excerpt(primary, 45_000),
        }],
        Some(8192),
        None,
        None,
        &NoopSink,
    ))?;
    Ok(json!({
        "ok": true,
        "kind": bundle["kind"],
        "id": bundle["id"],
        "title": bundle["title"],
        "targetLang": target_lang,
        "model": ai_cfg.provider.model,
        "translation": translated,
        "elapsedMs": t0.elapsed().as_millis() as u64,
    }))
}

pub fn handle_generate_cards(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let t0 = Instant::now();
    let target = non_empty_arg(args, "target")
        .ok_or_else(|| invalid_params("Missing 'target'."))?;
    let count = args
        .get("count")
        .and_then(Value::as_u64)
        .unwrap_or(6)
        .clamp(3, 12) as usize;
    let ratio = args.get("ratio").and_then(Value::as_str).unwrap_or("3:4");

    let bundle = handle_fetch_content(
        state,
        &json!({ "target": target, "excerpt_mode": "smart", "max_chars": 40000 }),
    )?;
    let title = bundle["title"].as_str().unwrap_or("").to_string();
    let primary = bundle["primaryText"]
        .as_str()
        .or_else(|| bundle["contentChunk"].as_str())
        .unwrap_or("");
    let deep = bundle["deepArticle"].as_str().unwrap_or("");
    let ai_cfg = resolve_ai_provider(state, "xhsProvider", "xhsModel")?;
    let system = format!(
        "你是视觉知识卡片策划编辑。请将内容提炼为 {count} 张适合 {ratio} 比例分享的中文知识卡片，严格输出 JSON：{{\"title\":\"\",\"slides\":[{{\"index\":1,\"heading\":\"\",\"body\":\"\",\"quote\":\"\"}}]}}。"
    );
    let raw = state.rt.block_on(ops::llm_chat(
        &state.subcast,
        &format!("mcp-cards-{}", chrono::Utc::now().timestamp_millis()),
        &ai_cfg.provider,
        &system,
        &[llm::Message {
            role: "user".into(),
            content: format!(
                "标题：{title}\n\n{}\n\n{}",
                smart_excerpt(primary, 36_000),
                smart_excerpt(deep, 6_000)
            ),
        }],
        Some(4096),
        Some(true),
        None,
        &NoopSink,
    ))?;
    let deck: Value = serde_json::from_str(
        raw.trim()
            .trim_start_matches("```json")
            .trim_start_matches("```")
            .trim_end_matches("```")
            .trim(),
    )
    .unwrap_or_else(|_| json!({ "raw": raw }));

    Ok(json!({
        "ok": true,
        "id": bundle["id"],
        "title": title,
        "ratio": ratio,
        "model": ai_cfg.provider.model,
        "deck": deck,
        "elapsedMs": t0.elapsed().as_millis() as u64,
    }))
}

pub fn handle_run_pipeline(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let t0 = Instant::now();
    let target = non_empty_arg(args, "target")
        .ok_or_else(|| invalid_params("Missing 'target'."))?;
    let mut stages = parse_string_list(args, "stages", Some("stages_csv"));
    if stages.is_empty() {
        stages = vec!["fetch".into(), "summarize".into()];
    }
    let style = args.get("style").and_then(Value::as_str).unwrap_or("concise");
    let custom_title = args.get("title").and_then(Value::as_str);
    let output_dir = args.get("output_dir").and_then(Value::as_str);
    let add_to_bookshelf = args
        .get("add_to_bookshelf")
        .and_then(Value::as_bool)
        .unwrap_or(true);

    // Fetch ONCE
    let bundle = handle_fetch_content(
        state,
        &json!({ "target": target, "excerpt_mode": "smart", "max_chars": 50000 }),
    )?;
    let id = bundle["id"].as_str().unwrap_or(target).to_string();
    let kind = bundle["kind"].as_str().unwrap_or("").to_string();
    let title = custom_title
        .filter(|s| !s.trim().is_empty())
        .or_else(|| bundle["title"].as_str())
        .unwrap_or(target)
        .to_string();
    let primary = bundle["primaryText"]
        .as_str()
        .or_else(|| bundle["contentChunk"].as_str())
        .unwrap_or("")
        .to_string();

    let mut stage_out = serde_json::Map::new();
    for raw_stage in &stages {
        let st = raw_stage.trim().to_ascii_lowercase();
        match st.as_str() {
            "fetch" => {
                stage_out.insert(
                    "fetch".into(),
                    json!({
                        "id": id,
                        "kind": kind,
                        "title": title,
                        "totalChars": bundle["totalChars"],
                        "elapsedMs": bundle["elapsedMs"],
                    }),
                );
            }
            "translate" => {
                let res = handle_translate(state, &json!({ "target": target }))?;
                stage_out.insert("translate".into(), res);
            }
            "summarize" => {
                let ai_cfg = resolve_ai_provider(state, "chatProvider", "chatModel")?;
                let sys = match style {
                    "deep" => "请用简体中文写一篇高信息密度的深度精读摘要（背景、核心论点、证据/细节、启发）。",
                    "bullets" => "请用简体中文输出 5–10 条极简高信息密度要点列表。",
                    "timeline" => "请用简体中文按时间轴/章节顺序整理核心内容与关键原话。",
                    _ => "请用简体中文输出精炼总结（一句话结论 + 3–5 个核心要点 + 值得记住的洞察）。",
                };
                let summary = state.rt.block_on(ops::llm_chat(
                    &state.subcast,
                    &format!("mcp-pipe-sum-{}", chrono::Utc::now().timestamp_millis()),
                    &ai_cfg.provider,
                    sys,
                    &[llm::Message {
                        role: "user".into(),
                        content: format!("标题：{title}\n\n{primary}"),
                    }],
                    Some(4096),
                    None,
                    None,
                    &NoopSink,
                ))?;
                stage_out.insert(
                    "summarize".into(),
                    json!({ "style": style, "model": ai_cfg.provider.model, "summary": summary }),
                );
            }
            "cards" => {
                let res = handle_generate_cards(state, &json!({ "target": target }))?;
                stage_out.insert("cards".into(), res);
            }
            "epub" | "kindle" => {
                let is_url = target.starts_with("http://") || target.starts_with("https://");
                let mut payload = json!({
                    "title": title,
                    "include_transcript": kind == "episode",
                    "include_highlights": true,
                    "add_to_bookshelf": add_to_bookshelf,
                    "send_to_kindle": st == "kindle",
                });
                if let Some(d) = output_dir {
                    payload["output_dir"] = json!(d);
                }
                if is_url {
                    payload["urls"] = json!([target]);
                } else {
                    let item_kind = if kind == "episode" { "episode" } else { "article" };
                    payload["items"] = json!([{ "id": id, "kind": item_kind }]);
                }
                let res = mcp_handlers::handle_export_epub(state, &payload)?;
                stage_out.insert(st, res);
            }
            "obsidian" => {
                let res = mcp_handlers::handle_export_knowledge(
                    state,
                    &json!({ "target": "obsidian", "target_dir": output_dir }),
                )?;
                stage_out.insert("obsidian".into(), res);
            }
            other => {
                stage_out.insert(other.into(), json!({ "skipped": true, "reason": "unknown stage" }));
            }
        }
    }

    Ok(json!({
        "ok": true,
        "target": target,
        "id": id,
        "kind": kind,
        "title": title,
        "stages": stage_out,
        "elapsedMs": t0.elapsed().as_millis() as u64,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capabilities::execute_capability;
    use crate::mcp_server::handle_mcp_jsonrpc_with_scope;
    use crate::rss_db::RssArticle;
    use crate::test_state::make_test_state;

    #[test]
    fn smart_excerpt_preserves_head_mid_tail_on_unicode() {
        let short = "短文本不需要截断";
        assert_eq!(smart_excerpt(short, 100), short);

        let long: String = (0..500).map(|i| format!("段{i}内容")).collect::<Vec<_>>().join(" ");
        let ex = smart_excerpt(&long, 300);
        assert!(ex.starts_with("段0内容"));
        assert!(ex.contains("middle excerpt"));
        assert!(ex.contains("tail excerpt"));
        assert!(ex.ends_with("段499内容"));
    }

    #[test]
    fn omni_fetch_research_fanout_resources_and_prompts() {
        let tmp = tempfile::tempdir().unwrap();
        let state = Arc::new(make_test_state(tmp.path()));
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_sec = chrono::Utc::now().timestamp();

        // Seed article, show + episode, local markdown file
        {
            let mut db = state.rss_db.lock();
            db.upsert_articles(&[RssArticle {
                id: "art-omni".into(),
                source_id: "src-1".into(),
                source_name: "Tech Blog".into(),
                origin: "personal".into(),
                title: "Rust Async Fan-Out".into(),
                summary: "JoinSet fan-out patterns for low latency.".into(),
                content_html: Some("<p>Use tokio::task::JoinSet with per-source timeouts.</p>".into()),
                link: "https://example.com/rust-fanout".into(),
                published_ts: now_ms,
                ..Default::default()
            }])
            .unwrap();
        }
        {
            let conn = state.subcast.db.lock();
            crate::transcript_history::install(&conn).unwrap();
            conn.execute(
                "INSERT INTO shows(id, kind, title, author, feed_url, updated_at)
                 VALUES ('show-lex', 'podcast', 'Lex Fridman Podcast', 'Lex Fridman', 'https://lex.example/feed', ?1)",
                [now_ms],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO episodes(id, show_id, guid, title, published, duration, link, notes)
                 VALUES ('ep-506', 'show-lex', 'g506', '#506 Superintelligence', ?1, 13680, 'https://lex.example/506', 'Notes 506')",
                [now_sec],
            )
            .unwrap();
            let tr = subcast_core::model::Transcript {
                episode_id: "ep-506".into(),
                source: "youtube".into(),
                language: "en".into(),
                segments: vec![subcast_core::model::Segment {
                    start: 10.0,
                    end: 15.0,
                    text: "Superintelligence safety timeline.".into(),
                    words: None,
                    speaker: None,
                }],
            };
            subcast_db::save_transcript(&conn, &tr).unwrap();
            subcast_db::set_blob(&conn, "ep-506", "summary", "Guide for ep 506").unwrap();
        }
        let local_md = tmp.path().join("note.md");
        std::fs::write(&local_md, "# Local Note\n\nContent from disk.").unwrap();

        // 1. One-shot sip_fetch_content with Show:latest, Show:#506, art:, local file
        let f_latest = execute_capability(
            &state,
            "sip_fetch_content",
            &json!({ "target": "Lex Fridman:latest", "no_enrich": true }),
            false,
        )
        .unwrap();
        assert_eq!(f_latest["kind"], "episode");
        assert_eq!(f_latest["id"], "ep-506");
        assert!(f_latest["elapsedMs"].is_u64());
        assert!(f_latest["primaryText"].as_str().unwrap().contains("Superintelligence safety"));

        let f_art = execute_capability(
            &state,
            "sip_fetch_content",
            &json!({ "target": "art:art-omni", "no_enrich": true }),
            false,
        )
        .unwrap();
        assert_eq!(f_art["kind"], "article");

        let f_file = execute_capability(
            &state,
            "sip_fetch_content",
            &json!({ "target": local_md.to_string_lossy() }),
            false,
        )
        .unwrap();
        assert_eq!(f_file["kind"], "local_file");
        assert!(f_file["primaryText"].as_str().unwrap().contains("Content from disk"));

        // 2. sip_discover_web multi-platform fan-out (blogs + packs)
        let fan = execute_capability(
            &state,
            "sip_discover_web",
            &json!({ "platforms": ["blogs", "packs"], "query": "", "limit": 3 }),
            false,
        )
        .unwrap();
        assert!(fan["elapsedMs"].is_u64());
        assert!(fan["items"].as_array().unwrap().len() >= 1);

        // 3. sip_research (local only, synthesize=false)
        let res = execute_capability(
            &state,
            "sip_research",
            &json!({ "topic": "Rust Async", "sources": ["local"], "synthesize": false }),
            false,
        )
        .unwrap();
        assert!(res["fetchMs"].is_u64());
        assert!(res["elapsedMs"].is_u64());
        assert!(res["synthesis"].is_null());
        assert!(res["contextPack"].as_str().unwrap().contains("[S1]"));

        // 4. MCP Resources & Prompts
        let r_list = handle_mcp_jsonrpc_with_scope(
            &state,
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "resources/list" }),
            false,
        );
        assert_eq!(r_list["result"]["resources"].as_array().unwrap().len(), 5);

        let r_read = handle_mcp_jsonrpc_with_scope(
            &state,
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "resources/read", "params": { "uri": "sip://subscriptions" } }),
            false,
        );
        assert!(r_read["result"]["contents"][0]["text"].is_string());

        let p_list = handle_mcp_jsonrpc_with_scope(
            &state,
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "prompts/list" }),
            false,
        );
        assert_eq!(p_list["result"]["prompts"].as_array().unwrap().len(), 4);

        let p_get = handle_mcp_jsonrpc_with_scope(
            &state,
            &json!({ "jsonrpc": "2.0", "id": 4, "method": "prompts/get", "params": { "name": "podcast_digest", "arguments": { "show": "Lex Fridman" } } }),
            false,
        );
        assert!(p_get["result"]["messages"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .contains("Lex Fridman:latest"));
    }
}
