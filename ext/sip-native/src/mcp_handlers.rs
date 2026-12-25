/**
 * [INPUT]: depends on state::SipState, ambient_brain, book_ai, book_discovery, book_tools, book_webdav, bilibili, daily_briefing, diagnostics, discovery, epub_digest, hackerbooks, hn, hn_discussion, knowledge, media, obsidian_source, recommender, rss_api, social, social_discover, stats, stream_ranker, ted, web_archive, web_clipper, wechat_mp, weread_sync, weibo, x_client, x_sync_sources, xiaohongshu, youtube, ai_memory, subcast_core
 * [OUTPUT]: 文章问答读取配图，禁止自动生图。导出分域 MCP 入口与 slice_chars。节目/单集/书架支持忽略空格标点的归一化匹配，未命中节目时返回 availableShows。文章收藏与阅读器共用 set_article_bookmark。单集沿用列表返回的收藏标记。
 * [POS]: Unified execution layer powering Sip's full-control omnimodal MCP server (read, cross-platform discovery, subscribe/unsubscribe, clipping, media deep-reads, ebooks, EPUB/Kindle/Obsidian/Anki export, vocab FSRS, briefing, stats, grounded AI Q&A)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::diagnostics::{self, SipErrorCode};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use subcast_core::{db as subcast_db, model::Transcript};

pub(crate) const DEFAULT_DOC_MAX_CHARS: usize = 40_000;
pub(crate) const MIN_DOC_MAX_CHARS: usize = 1_000;
pub(crate) const MAX_DOC_MAX_CHARS: usize = 80_000;

fn invalid_params(msg: impl Into<String>) -> anyhow::Error {
    anyhow!("[{}] {}", SipErrorCode::InvalidParams.as_str(), msg.into())
}

fn non_empty_arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn normalize_epoch_ms(ts: i64) -> Option<i64> {
    if ts <= 0 {
        None
    } else if ts < 10_000_000_000 {
        Some(ts.saturating_mul(1000))
    } else {
        Some(ts)
    }
}

pub(crate) fn epoch_to_iso(ts: i64) -> Option<String> {
    let ms = normalize_epoch_ms(ts)?;
    chrono::DateTime::from_timestamp_millis(ms).map(|dt| dt.to_rfc3339())
}

pub(crate) fn slice_chars(
    text: &str,
    offset: usize,
    max_chars: usize,
) -> (String, usize, Option<usize>, bool) {
    let total = text.chars().count();
    let safe_off = offset.min(total);
    let chunk: String = text.chars().skip(safe_off).take(max_chars).collect();
    let chunk_len = chunk.chars().count();
    let end = safe_off + chunk_len;
    let has_more = end < total;
    let next_offset = if has_more { Some(end) } else { None };
    (chunk, total, next_offset, has_more)
}

fn format_timestamp_mmss(sec: f64) -> String {
    let total = sec.max(0.0).floor() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("[{h}:{m:02}:{s:02}]")
    } else {
        format!("[{m:02}:{s:02}]")
    }
}

fn format_episode_transcript(
    transcript: &Transcript,
    zh_lines: Option<&[Option<String>]>,
    include_zh: bool,
) -> String {
    let mut out = String::new();
    for (idx, seg) in transcript.segments.iter().enumerate() {
        let ts = format_timestamp_mmss(seg.start);
        if let Some(speaker) = seg.speaker.as_deref().filter(|s| !s.trim().is_empty()) {
            out.push_str(&format!("{ts} {speaker}: {}\n", seg.text.trim()));
        } else {
            out.push_str(&format!("{ts} {}\n", seg.text.trim()));
        }
        if include_zh {
            if let Some(zh) = zh_lines
                .and_then(|arr| arr.get(idx))
                .and_then(|opt| opt.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                out.push_str(&format!("  ZH: {zh}\n"));
            }
        }
    }
    out
}

fn compact_article_json(a: &crate::rss_db::RssArticle) -> Value {
    let summary_short: String = a.summary.chars().take(360).collect();
    json!({
        "id": a.id,
        "sourceId": a.source_id,
        "sourceName": a.source_name,
        "origin": a.origin,
        "title": a.title,
        "titleZh": a.title_zh,
        "summary": summary_short,
        "link": a.link,
        "published": a.published,
        "publishedTs": a.published_ts,
        "publishedIso": epoch_to_iso(a.published_ts),
        "isRead": a.is_read,
        "isBookmarked": a.is_bookmarked,
        "hasRewrite": a.has_rewrite,
        "hasTranslation": a.has_translation,
        "labels": a.labels,
        "docNote": a.doc_note,
        "triageStatus": a.triage_status,
        "highlightCount": a.highlight_count,
        "readingMinutes": a.reading_minutes,
    })
}

fn looks_like_social_input(input: &str) -> bool {
    let low = input.trim().to_ascii_lowercase();
    if low.starts_with('@') || low.starts_with("r/") || low.starts_with("u/") {
        return true;
    }
    for host in [
        "x.com/",
        "twitter.com/",
        "reddit.com/",
        "weibo.com/",
        "m.weibo.cn/",
        "zhihu.com/",
        "xiaohongshu.com/",
        "xhslink.com/",
        "okjike.com/",
        "web.okjike.com/",
        "bsky.app/",
        "github.com/",
    ] {
        if low.contains(host) {
            return true;
        }
    }
    crate::social::resolve_social_target(input).is_some()
}

fn looks_like_media_url(input: &str) -> bool {
    let low = input.trim().to_ascii_lowercase();
    if crate::media::looks_like_media_input(input) {
        return true;
    }
    for host in [
        "youtube.com/",
        "youtu.be/",
        "bilibili.com/",
        "b23.tv/",
        "xiaoyuzhoufm.com/",
        "ted.com/",
        "podcasts.apple.com/",
        "spotify.com/show/",
        "spotify.com/episode/",
    ] {
        if low.contains(host) {
            return true;
        }
    }
    false
}

fn parse_string_array(args: &Value, key: &str) -> Vec<String> {
    args.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

// ── 1. Search, Universal Document Reading & Ambient Connections ─────────────

pub fn handle_search_knowledge(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let query = non_empty_arg(args, "query").ok_or_else(|| {
        invalid_params(
            "Missing 'query'. Provide a keyword or phrase in Chinese or English to search Sip's library.",
        )
    })?;
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(12) as usize;
    let sort = args
        .get("sort")
        .and_then(Value::as_str)
        .unwrap_or("relevance");
    let types: Option<Vec<String>> = args.get("source_types").and_then(Value::as_array).map(|a| {
        a.iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect()
    });
    crate::ambient_brain::hybrid_search_knowledge_sorted(
        state,
        query,
        types.as_deref(),
        limit,
        sort,
    )
}

pub fn resolve_episode_content_bundle(
    state: &SipState,
    episode_id: &str,
    hydrate: bool,
    include_transcript: bool,
    include_zh: bool,
    offset: usize,
    max_chars: usize,
) -> Result<Value> {
    let eid = crate::media::resolve_episode_id(state, episode_id)
        .map_err(|e| invalid_params(format!("Episode '{episode_id}' was not found: {e}")))?;

    if hydrate {
        let (needs_deep, needs_guide, needs_transcript) = {
            let conn = state.subcast.db.lock();
            let deep_missing = subcast_db::get_blob(&conn, &eid, "qiaomu-deep")
                .ok()
                .flatten()
                .or_else(|| subcast_db::get_blob(&conn, &eid, "article").ok().flatten())
                .is_none_or(|s| s.trim().is_empty());
            let guide_missing = subcast_db::get_blob(&conn, &eid, "summary")
                .ok()
                .flatten()
                .is_none_or(|s| s.trim().is_empty());
            let tr_missing = subcast_db::get_transcript(&conn, &eid)
                .ok()
                .flatten()
                .is_none();
            (deep_missing, guide_missing, tr_missing)
        };
        if needs_deep || needs_guide || (include_transcript && needs_transcript) {
            state.rt.block_on(async {
                // Fetch transcript FIRST because subcast_core::db::save_transcript clears
                // derived blobs (summary/qiaomu-deep/zh) when writing a new transcript.
                if include_transcript && needs_transcript {
                    let _ = crate::media::fetch_official_or_shared_transcript(state, &eid).await;
                }
                if needs_deep || needs_guide || (include_transcript && needs_transcript) {
                    let _ = crate::media::hydrate_qiaomu_deep_and_guide(state, &eid).await;
                }
            });
        }
    }

    let mut detail = crate::media::get_episode_detail(state, &eid)?;
    let highlights = state
        .rss_read()
        .list_highlights_for_source(&eid)
        .unwrap_or_default();

    let mut episode_val = detail.get("episode").cloned().unwrap_or(Value::Null);
    if let Some(obj) = episode_val.as_object_mut() {
        if let Some(pub_ts) = obj.get("published").and_then(Value::as_i64) {
            if let Some(iso) = epoch_to_iso(pub_ts) {
                obj.insert("publishedIso".to_string(), json!(iso));
            }
        }
    }
    let notes = episode_val
        .get("notes")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let show = detail.get("show").cloned().unwrap_or(Value::Null);
    let guide = detail.get("guide").cloned().unwrap_or(Value::Null);
    let deep_article = detail.get("deepArticle").cloned().unwrap_or(Value::Null);
    let is_favorite = detail
        .get("isFavorite")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let chat = detail.get("chat").cloned().unwrap_or_else(|| json!([]));

    let zh_lines: Option<Vec<Option<String>>> = detail
        .get_mut("zh")
        .and_then(|v| serde_json::from_value(v.take()).ok());
    let has_zh = zh_lines
        .as_ref()
        .is_some_and(|arr| arr.iter().any(|x| x.as_deref().is_some_and(|s| !s.trim().is_empty())));

    let transcript_opt: Option<Transcript> = detail
        .get_mut("transcript")
        .and_then(|v| serde_json::from_value(v.take()).ok());

    let (transcript_meta, full_tr_text) = match transcript_opt {
        Some(ref tr) => {
            let text = if include_transcript {
                format_episode_transcript(tr, zh_lines.as_deref(), include_zh)
            } else {
                String::new()
            };
            (
                json!({
                    "hasTranscript": true,
                    "source": tr.source,
                    "language": tr.language,
                    "segmentCount": tr.segments.len(),
                    "hasZh": has_zh,
                }),
                text,
            )
        }
        None => (
            json!({
                "hasTranscript": false,
                "source": Value::Null,
                "language": Value::Null,
                "segmentCount": 0,
                "hasZh": has_zh,
            }),
            String::new(),
        ),
    };

    let (chunk, total_chars, next_offset, has_more) = slice_chars(&full_tr_text, offset, max_chars);

    Ok(json!({
        "episode": episode_val,
        "show": show,
        "isFavorite": is_favorite,
        "highlights": highlights,
        "guide": guide,
        "deepArticle": deep_article,
        "notes": notes,
        "transcriptMeta": transcript_meta,
        "transcriptChunk": chunk,
        "offset": offset.min(total_chars),
        "nextOffset": next_offset,
        "totalChars": total_chars,
        "hasMore": has_more,
        "chat": chat,
    }))
}

pub fn handle_get_document(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let id = non_empty_arg(args, "id").ok_or_else(|| {
        invalid_params(
            "Missing 'id'. Call sip_search_knowledge, sip_list_articles, sip_list_episodes, or sip_list_books first to look up valid IDs.",
        )
    })?;
    let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let max_chars = args
        .get("max_chars")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_DOC_MAX_CHARS as u64)
        .clamp(MIN_DOC_MAX_CHARS as u64, MAX_DOC_MAX_CHARS as u64) as usize;
    let prefer = args
        .get("prefer")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let hydrate = args.get("hydrate").and_then(Value::as_bool).unwrap_or(true);
    let section = args
        .get("section")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();

    // Branch 1: RSS / Social / Clip / Obsidian article (or preview cache)
    let maybe_art = state
        .rss_read()
        .get_article(id)?
        .or_else(|| state.get_preview_article(id));
    if let Some(mut art) = maybe_art {
        if hydrate {
            if art.origin == "qiaomu"
                && (art.content_html.is_none() || (!art.has_rewrite && !art.has_translation))
            {
                if let Ok(fresh) = state
                    .rt
                    .block_on(crate::rss_api::fetch_qiaomu_article_detail(state, id))
                {
                    art = fresh;
                }
            } else if art.origin == "social"
                && art.content_html.is_none()
                && crate::xiaohongshu::is_xiaohongshu_note_url(&art.link)
                && crate::social::get_secret(state, crate::social::KEY_XHS_COOKIE).is_some()
            {
                if let Ok(h) = state
                    .rt
                    .block_on(crate::xiaohongshu::hydrate_xiaohongshu_article(state, &art))
                {
                    art = h;
                }
            } else if crate::weibo::needs_weibo_longtext_hydration(&art) {
                if let Ok((h, _)) = state
                    .rt
                    .block_on(crate::weibo::hydrate_weibo_article(state, &art, false))
                {
                    art = h;
                }
            } else if crate::x_client::needs_x_article_hydration(&art) {
                if let Ok(h) = state
                    .rt
                    .block_on(crate::x_client::hydrate_x_article(state, &art, true))
                {
                    art = h;
                }
            }
        }
        let hls = state
            .rss_read()
            .list_highlights_for_source(id)
            .unwrap_or_default();
        let full_body = match prefer.as_str() {
            "translation" => art
                .translation_md
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(art.content_html.as_deref())
                .unwrap_or(&art.summary),
            "rewrite" => art
                .rewrite_body
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(art.translation_md.as_deref())
                .or(art.content_html.as_deref())
                .unwrap_or(&art.summary),
            "original" => art
                .content_html
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&art.summary),
            _ => art
                .content_html
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or(art.translation_md.as_deref())
                .or(art.rewrite_body.as_deref())
                .unwrap_or(&art.summary),
        };
        let (chunk, total_chars, next_offset, has_more) = slice_chars(full_body, offset, max_chars);
        let kind = if art.origin == "obsidian" {
            "obsidian"
        } else {
            "article"
        };
        let mut doc_json = serde_json::to_value(&art)?;
        if has_more || offset > 0 {
            if let Some(obj) = doc_json.as_object_mut() {
                obj.insert("contentHtml".to_string(), Value::String(chunk.clone()));
            }
        }
        return Ok(json!({
            "kind": kind,
            "document": doc_json,
            "highlights": hls,
            "contentChunk": chunk,
            "offset": offset.min(total_chars),
            "nextOffset": next_offset,
            "totalChars": total_chars,
            "hasMore": has_more,
        }));
    }

    // Branch 2: Podcast / Video episode (subcast-core)
    let ep_exists = subcast_db::get_episode_resolved(&state.subcast.db.lock(), id)
        .ok()
        .flatten()
        .is_some();
    if ep_exists {
        let include_tr = matches!(section.as_str(), "auto" | "transcript");
        let bundle = resolve_episode_content_bundle(
            state,
            id,
            hydrate,
            include_tr,
            true,
            0,
            MAX_DOC_MAX_CHARS.saturating_mul(20),
        )?;
        let guide_str = bundle
            .get("guide")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let deep_str = bundle
            .get("deepArticle")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let notes_str = bundle
            .get("notes")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let tr_str = bundle
            .get("transcriptChunk")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();

        let composed = match section.as_str() {
            "guide" => guide_str.to_string(),
            "deep_article" | "deep" => deep_str.to_string(),
            "transcript" => tr_str.to_string(),
            "notes" => notes_str.to_string(),
            _ => {
                let mut parts = Vec::new();
                if !guide_str.is_empty() {
                    parts.push(format!("## AI Guide\n\n{guide_str}"));
                }
                if !deep_str.is_empty() {
                    parts.push(format!("## Deep Read\n\n{deep_str}"));
                }
                if !notes_str.is_empty() {
                    parts.push(format!("## Show Notes\n\n{notes_str}"));
                }
                if !tr_str.is_empty() {
                    parts.push(format!("## Transcript\n\n{tr_str}"));
                }
                parts.join("\n\n---\n\n")
            }
        };
        let (chunk, total_chars, next_offset, has_more) = slice_chars(&composed, offset, max_chars);
        let hls = bundle
            .get("highlights")
            .cloned()
            .unwrap_or_else(|| json!([]));
        return Ok(json!({
            "kind": "episode",
            "document": {
                "episode": bundle["episode"],
                "show": bundle["show"],
                "guide": bundle["guide"],
                "deepArticle": bundle["deepArticle"],
                "notes": bundle["notes"],
                "transcriptMeta": bundle["transcriptMeta"],
                "isFavorite": bundle["isFavorite"],
                "chat": bundle["chat"],
            },
            "highlights": hls,
            "contentChunk": chunk,
            "offset": offset.min(total_chars),
            "nextOffset": next_offset,
            "totalChars": total_chars,
            "hasMore": has_more,
        }));
    }

    // Branch 3: Local ebook (book_db)
    let book_opt = state.book_db.lock().get_book(id)?;
    if let Some(book) = book_opt {
        let bookmarks = state.book_db.lock().list_bookmarks(&book.id)?;
        let chats = state.book_db.lock().list_chats(&book.id)?;
        let draft = state.book_db.lock().get_draft(&book.id);
        let all_hls = state
            .rss_read()
            .list_highlights(Some("book"), None)
            .unwrap_or_default();
        let hls: Vec<_> = all_hls
            .into_iter()
            .filter(|h| h.source_id == book.id)
            .collect();
        let note_md = crate::book_ai::export_book_reading_note(state, &book.id)
            .ok()
            .and_then(|v| v.get("markdown").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_else(|| format!("# 《{}》\n\n{}", book.title, book.description));
        let (chunk, total_chars, next_offset, has_more) = slice_chars(&note_md, offset, max_chars);
        return Ok(json!({
            "kind": "book",
            "document": {
                "book": book,
                "bookmarks": bookmarks,
                "chats": chats,
                "draft": draft,
            },
            "highlights": hls,
            "contentChunk": chunk,
            "offset": offset.min(total_chars),
            "nextOffset": next_offset,
            "totalChars": total_chars,
            "hasMore": has_more,
        }));
    }

    Err(invalid_params(format!(
        "Document '{id}' was not found across articles, Obsidian notes, episodes, or books. Call sip_search_knowledge, sip_list_articles, sip_list_episodes, or sip_list_books first to look up valid IDs."
    )))
}

pub fn handle_get_ambient_connections(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let text = args.get("text").and_then(Value::as_str);
    let aid = args.get("article_id").and_then(Value::as_str);
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(8) as usize;
    crate::ambient_brain::find_ambient_connections(state, aid, text, limit)
}

// ── 2. Highlights & Margin Notes ────────────────────────────────────────────

pub fn handle_list_highlights(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let kind = non_empty_arg(args, "kind").filter(|k| *k != "all");
    let query = non_empty_arg(args, "query");
    let source_id = non_empty_arg(args, "source_id");
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(20)
        .clamp(1, 100) as usize;
    let format = args
        .get("format")
        .and_then(Value::as_str)
        .unwrap_or("json")
        .trim()
        .to_ascii_lowercase();

    let raw = crate::knowledge::list_highlights(state, kind, query)?;
    let mut items: Vec<crate::rss_db::HighlightItem> = raw
        .get("highlights")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    if let Some(sid) = source_id {
        items.retain(|h| h.source_id == sid);
    }
    items.truncate(limit);
    let count = items.len();

    if format == "markdown" {
        let md = if source_id.is_some() || kind.is_some() || query.is_some() {
            let mut out = String::from("# Sip · 细品划线摘录\n\n");
            for h in &items {
                out.push_str(&format!("## {}\n", h.source_title));
                if !h.quote_orig.is_empty() {
                    out.push_str(&format!("> {}\n", h.quote_orig.replace('\n', "\n> ")));
                }
                if !h.quote_zh.is_empty() {
                    out.push_str(&format!(">\n> {}\n", h.quote_zh.replace('\n', "\n> ")));
                }
                if !h.note.trim().is_empty() {
                    out.push_str(&format!("\n**思考笔记**：{}\n", h.note.trim()));
                }
                out.push_str("\n---\n\n");
            }
            out
        } else {
            crate::knowledge::export_highlights_markdown(state)?
                .get("markdown")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string()
        };
        return Ok(json!({
            "markdown": md,
            "highlights": items,
            "count": count,
        }));
    }

    Ok(json!({ "highlights": items, "count": count }))
}

pub fn handle_add_highlight(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let quote = non_empty_arg(args, "quote")
        .ok_or_else(|| invalid_params("Missing 'quote'. Pass the exact passage or insight text you want to save."))?;
    let note = args.get("note").and_then(Value::as_str).unwrap_or("");
    let title = args
        .get("source_title")
        .and_then(Value::as_str)
        .unwrap_or("AI Agent 摘录");
    let author = args
        .get("source_author")
        .and_then(Value::as_str)
        .unwrap_or("MCP Agent");
    let url = args.get("source_url").and_then(Value::as_str).unwrap_or("");
    let source_kind = args
        .get("source_kind")
        .and_then(Value::as_str)
        .unwrap_or("article");
    let source_id = args.get("source_id").and_then(Value::as_str).unwrap_or("");
    let quote_zh = args.get("quote_zh").and_then(Value::as_str).unwrap_or("");
    let time_label = args.get("time_label").and_then(Value::as_str).unwrap_or("");
    let timestamp_sec = args.get("timestamp_sec").and_then(Value::as_f64);
    let color = args.get("color").and_then(Value::as_str).unwrap_or("amber");
    let tags = args.get("tags").cloned().unwrap_or_else(|| json!(["MCP"]));
    let payload = json!({
        "sourceKind": source_kind,
        "sourceId": source_id,
        "sourceTitle": title,
        "sourceAuthor": author,
        "sourceUrl": url,
        "quoteOrig": quote,
        "quoteZh": quote_zh,
        "note": note,
        "timeLabel": time_label,
        "timestampSec": timestamp_sec,
        "color": color,
        "tags": tags,
    });
    crate::knowledge::add_highlight(state, &payload)
}

pub fn handle_manage_highlight(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("update_note")
        .trim()
        .to_ascii_lowercase();
    let id = non_empty_arg(args, "id")
        .ok_or_else(|| invalid_params("Missing 'id'. Call sip_list_highlights first to obtain highlight IDs."))?;
    match action.as_str() {
        "update_note" | "update" => {
            let note = args.get("note").and_then(Value::as_str).unwrap_or("");
            crate::knowledge::update_highlight_note(state, id, note)
        }
        "update_color" | "color" => {
            let color = non_empty_arg(args, "color")
                .ok_or_else(|| invalid_params("Missing 'color'. Use amber, rose, violet, sky, or emerald."))?;
            let norm = crate::rss_db::parse_strict_highlight_color(color).ok_or_else(|| {
                invalid_params(format!(
                    "Invalid color '{color}'. Use amber, rose, violet, sky, or emerald."
                ))
            })?;
            crate::knowledge::update_highlight_color(state, id, norm)
        }
        "delete" | "remove" => crate::knowledge::delete_highlight(state, id),
        _ => Err(invalid_params(format!(
            "Invalid action '{action}'. Use 'update_note', 'update_color', or 'delete'."
        ))),
    }
}

// ── 3. Live Cross-Platform Web Discovery & Preview ──────────────────────────

pub fn handle_discover_web(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let raw_platform = args
        .get("platform")
        .and_then(Value::as_str)
        .unwrap_or("all")
        .trim()
        .to_ascii_lowercase();
    let platform = match raw_platform.as_str() {
        "xhs" | "小红书" => "xiaohongshu",
        "全网" | "google" => "web",
        "新闻" => "news",
        "学术" | "论文" => "scholar",
        "tg" => "telegram",
        "tw" | "twitter" => "x",
        "微博" => "weibo",
        "知乎" => "zhihu",
        "b站" | "bili" => "bilibili",
        "公众号" | "wx" => "wechat",
        other => other,
    }
    .to_string();
    let target = args
        .get("target")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let q = args.get("query").and_then(Value::as_str).unwrap_or("").trim();
    let sort = args
        .get("sort")
        .and_then(Value::as_str)
        .unwrap_or("relevance")
        .trim()
        .to_ascii_lowercase();
    let subreddit = non_empty_arg(args, "subreddit");
    let lim = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(12)
        .clamp(1, 30) as usize;
    let book_source = args
        .get("book_source")
        .and_then(Value::as_str)
        .unwrap_or("hackerbooks")
        .trim()
        .to_ascii_lowercase();

    // Parallel multi-platform fan-out or CLI-originated discovery collections
    let multi_platforms = parse_string_array(args, "platforms");
    if !multi_platforms.is_empty() {
        return Ok(crate::mcp_omni::query_platform_fanout(
            state, &multi_platforms, q, &target, &sort, subreddit, lim,
        ));
    }
    if platform.contains(',')
        || matches!(
            platform.as_str(),
            "radar" | "blogs" | "wechat_catalog" | "packs"
        )
    {
        let list: Vec<String> = platform
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        return Ok(crate::mcp_omni::query_platform_fanout(
            state, &list, q, &target, &sort, subreddit, lim,
        ));
    }

    match platform.as_str() {
        "reddit" => state.rt.block_on(async {
            match target.as_str() {
                "content" => {
                    let (items, notice) = crate::social_discover::search_reddit_posts_with_notice(
                        state, q, &sort, subreddit, lim,
                    )
                    .await;
                    Ok(json!({ "platform": "reddit", "content": { "platform": "reddit", "items": items, "notice": notice, "supportsContentSearch": true }, "notice": notice }))
                }
                "creators" => {
                    let creators = crate::social::search_people(state, q, Some("reddit"), Some(lim)).await?;
                    Ok(json!({ "platform": "reddit", "creators": creators }))
                }
                _ => {
                    let ((items, notice), p_res) = tokio::join!(
                        crate::social_discover::search_reddit_posts_with_notice(state, q, &sort, subreddit, lim),
                        crate::social::search_people(state, q, Some("reddit"), Some(lim)),
                    );
                    Ok(json!({
                        "platform": "reddit",
                        "content": { "platform": "reddit", "items": items, "notice": notice, "supportsContentSearch": true },
                        "notice": notice,
                        "creators": p_res.ok(),
                    }))
                }
            }
        }),
        "youtube" => state.rt.block_on(async {
            match target.as_str() {
                "content" => {
                    let videos = crate::youtube::search(state, q, "video", lim).await?;
                    Ok(json!({ "platform": "youtube", "content": videos }))
                }
                "creators" => {
                    let channels = crate::youtube::search(state, q, "channel", lim).await?;
                    Ok(json!({ "platform": "youtube", "creators": channels }))
                }
                _ => {
                    let (v_res, c_res) = tokio::join!(
                        crate::youtube::search(state, q, "video", lim),
                        crate::youtube::search(state, q, "channel", lim),
                    );
                    Ok(json!({
                        "platform": "youtube",
                        "content": v_res.ok(),
                        "creators": c_res.ok(),
                    }))
                }
            }
        }),
        "bilibili" => state.rt.block_on(async {
            match target.as_str() {
                "content" => {
                    let videos = crate::bilibili::search(state, q, "video", lim).await?;
                    Ok(json!({ "platform": "bilibili", "content": videos }))
                }
                "creators" => {
                    let channels = crate::bilibili::search(state, q, "channel", lim).await?;
                    Ok(json!({ "platform": "bilibili", "creators": channels }))
                }
                _ => {
                    let (v_res, c_res) = tokio::join!(
                        crate::bilibili::search(state, q, "video", lim),
                        crate::bilibili::search(state, q, "channel", lim),
                    );
                    Ok(json!({
                        "platform": "bilibili",
                        "content": v_res.ok(),
                        "creators": c_res.ok(),
                    }))
                }
            }
        }),
        "podcast" => state.rt.block_on(async {
            let res = crate::media::search_media(state, q, None).await?;
            Ok(json!({ "platform": "podcast", "results": res }))
        }),
        "ted" => state.rt.block_on(async {
            let res = if q.is_empty() {
                crate::ted::browse(state, "newest", lim).await?
            } else {
                crate::ted::search(state, q, lim).await?
            };
            Ok(json!({ "platform": "ted", "results": res }))
        }),
        "hn" => state.rt.block_on(async {
            if q.is_empty() {
                let (label, _av, _site, arts, mode) =
                    crate::hn::fetch_hn_topic_stories(state, "hn-topic:frontpage", "frontpage").await?;
                let compact: Vec<Value> = arts.iter().take(lim).map(compact_article_json).collect();
                Ok(json!({
                    "platform": "hn",
                    "label": label,
                    "sourceMode": mode,
                    "items": compact,
                }))
            } else {
                let items = crate::social_discover::search_hn_posts(q, &sort, lim).await;
                Ok(json!({ "platform": "hn", "sort": sort, "content": { "platform": "hn", "items": items, "notice": null, "supportsContentSearch": true } }))
            }
        }),
        "wechat" => state.rt.block_on(async {
            match target.as_str() {
                "content" => {
                    let (articles, cached, remain) = crate::wechat_mp::search_wechat_articles(state, q).await?;
                    Ok(json!({
                        "platform": "wechat",
                        "content": articles,
                        "cached": cached,
                        "remainMoney": remain,
                    }))
                }
                "creators" => {
                    let (accounts, cached, remain, source) =
                        crate::wechat_mp::search_wechat_accounts(state, q, lim).await?;
                    Ok(json!({
                        "platform": "wechat",
                        "creators": accounts,
                        "cached": cached,
                        "remainMoney": remain,
                        "source": source,
                    }))
                }
                _ => {
                    let (a_res, p_res) = tokio::join!(
                        crate::wechat_mp::search_wechat_articles(state, q),
                        crate::wechat_mp::search_wechat_accounts(state, q, lim),
                    );
                    Ok(json!({
                        "platform": "wechat",
                        "content": a_res.ok().map(|t| json!({ "articles": t.0, "cached": t.1, "remainMoney": t.2 })),
                        "creators": p_res.ok().map(|t| json!({ "accounts": t.0, "cached": t.1, "remainMoney": t.2, "source": t.3 })),
                    }))
                }
            }
        }),
        "bluesky" | "github" => state.rt.block_on(async {
            match target.as_str() {
                "content" => {
                    let content = crate::social_discover::search_platform_content(state, &platform, q, lim).await?;
                    Ok(json!({ "platform": platform, "content": content }))
                }
                "creators" => {
                    let creators = crate::social::search_people(state, q, Some(&platform), Some(lim)).await?;
                    Ok(json!({ "platform": platform, "creators": creators }))
                }
                _ => {
                    let (c_res, p_res) = tokio::join!(
                        crate::social_discover::search_platform_content(state, &platform, q, lim),
                        crate::social::search_people(state, q, Some(&platform), Some(lim)),
                    );
                    Ok(json!({
                        "platform": platform,
                        "content": c_res.ok(),
                        "creators": p_res.ok(),
                    }))
                }
            }
        }),
        "web" | "news" | "scholar" | "forum" | "semantic" | "threads" | "medium"
        | "douyin" | "sspai" | "arxiv" | "google_news" => state.rt.block_on(async {
            let content = crate::social_discover::search_platform_content(state, &platform, q, lim).await?;
            Ok(json!({ "platform": platform, "content": content }))
        }),
        "telegram" | "substack" => state.rt.block_on(async {
            match target.as_str() {
                "content" => {
                    let content = crate::social_discover::search_platform_content(state, &platform, q, lim).await?;
                    Ok(json!({ "platform": platform, "content": content }))
                }
                "creators" => {
                    let creators = crate::social::search_people(state, q, Some(&platform), Some(lim)).await?;
                    Ok(json!({ "platform": platform, "creators": creators }))
                }
                _ => {
                    let (c_res, p_res) = tokio::join!(
                        crate::social_discover::search_platform_content(state, &platform, q, lim),
                        crate::social::search_people(state, q, Some(&platform), Some(lim)),
                    );
                    Ok(json!({
                        "platform": platform,
                        "content": c_res.ok(),
                        "creators": p_res.ok(),
                    }))
                }
            }
        }),
        "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" => state.rt.block_on(async {
            let has_ei = crate::everyinfra::is_configured(state);
            let want_content = target != "creators" && platform != "jike" && has_ei;
            let has_xhs_cookie =
                crate::social::get_secret(state, crate::social::KEY_XHS_COOKIE).is_some();
            let notice = if platform == "xiaohongshu"
                && !has_ei
                && (target == "content" || !has_xhs_cookie)
            {
                Some(
                    "当前未配置 EveryInfra 或小红书登录，暂无法直接检索小红书站内笔记；可在「设置 › 社交平台」登录或配置 EveryInfra 解锁，或改用 B 站 / YouTube / Reddit / HN 等免登录公开源。"
                        .to_string(),
                )
            } else {
                None
            };
            let (creators, content) = tokio::join!(
                crate::social::search_people(state, q, Some(&platform), Some(lim)),
                async {
                    if want_content {
                        crate::social_discover::search_platform_content(state, &platform, q, lim).await.ok()
                    } else {
                        None
                    }
                }
            );
            let creators = creators?;
            if platform == "x" && q.is_empty() {
                let leaderboard = crate::social::list_readwise_leaderboard(state, "threads", "", lim, false)
                    .await
                    .ok();
                Ok(json!({
                    "platform": "x",
                    "creators": creators,
                    "content": content,
                    "notice": notice,
                    "readwiseLeaderboard": leaderboard,
                }))
            } else {
                Ok(json!({
                    "platform": platform,
                    "creators": creators,
                    "content": content,
                    "notice": notice,
                }))
            }
        }),
        "books" => match book_source.as_str() {
            "gutenberg" => state.rt.block_on(crate::book_discovery::gutenberg_search(state, q)),
            "qiaomu" => state.rt.block_on(crate::book_discovery::qiaomu_ebook_search(state, q)),
            "calibre" => {
                let detected = crate::book_tools::calibre_detect(state, None);
                let lib_path = detected
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if lib_path.is_empty() {
                    Ok(json!({ "platform": "books", "bookSource": "calibre", "detected": detected, "books": [] }))
                } else {
                    crate::book_tools::calibre_search(state, &lib_path, q, q.is_empty(), lim as i64)
                }
            }
            _ => {
                let raw = crate::hackerbooks::fetch("books", None)?;
                let ql = q.to_lowercase();
                let list: Vec<Value> = raw
                    .as_array()
                    .or_else(|| raw.get("books").and_then(Value::as_array))
                    .map(|arr| {
                        arr.iter()
                            .filter(|item| {
                                ql.is_empty()
                                    || serde_json::to_string(item)
                                        .unwrap_or_default()
                                        .to_lowercase()
                                        .contains(&ql)
                            })
                            .take(lim)
                            .cloned()
                            .collect()
                    })
                    .unwrap_or_default();
                Ok(json!({
                    "platform": "books",
                    "bookSource": "hackerbooks",
                    "books": list,
                    "count": list.len(),
                }))
            }
        },
        _ => {
            let (featured_items, featured_total) =
                crate::discovery::query_discovery("featured", q, lim);
            let starter_packs = crate::social_discover::list_starter_packs(state);
            let (social_res, media_res) = state.rt.block_on(async {
                tokio::join!(
                    crate::social::search_people(state, q, None, Some(lim)),
                    crate::media::search_media(state, q, None),
                )
            });
            Ok(json!({
                "platform": "all",
                "creators": social_res.ok(),
                "media": media_res.ok(),
                "featured": { "items": featured_items, "total": featured_total },
                "starterPacks": starter_packs,
            }))
        }
    }
}

pub fn handle_preview_source(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let input = non_empty_arg(args, "input")
        .ok_or_else(|| invalid_params("Missing 'input'. Provide an RSS/Atom URL, YouTube/Bilibili/Podcast URL, or social profile/post URL."))?;
    let kind = args
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let title = args.get("title").and_then(Value::as_str);

    if kind == "media" || (kind == "auto" && looks_like_media_url(input)) {
        return state.rt.block_on(crate::media::preview_media(state, input, false));
    }
    if kind == "social" || (kind == "auto" && looks_like_social_input(input)) {
        return state.rt.block_on(crate::social::preview_social(state, input, title));
    }
    let (feed_url, resolved_title, site_url, articles) = state
        .rt
        .block_on(crate::rss_api::preview_rss_feed(state, input, title))?;
    let compact: Vec<Value> = articles.iter().take(20).map(compact_article_json).collect();
    Ok(json!({
        "kind": "rss",
        "feedUrl": feed_url,
        "title": resolved_title,
        "siteUrl": site_url,
        "articles": compact,
    }))
}

pub fn handle_get_hn(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("stories")
        .trim()
        .to_ascii_lowercase();
    match action.as_str() {
        "discussion" => {
            let hn_id = non_empty_arg(args, "hn_id")
                .ok_or_else(|| invalid_params("Missing 'hn_id' for action='discussion'."))?;
            let force_refresh = args
                .get("force_refresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let bundle = state.rt.block_on(crate::hn_discussion::get_hn_discussion(
                state,
                hn_id,
                None,
                force_refresh,
            ))?;
            Ok(serde_json::to_value(bundle)?)
        }
        _ => {
            let topic = args
                .get("topic")
                .and_then(Value::as_str)
                .unwrap_or("frontpage");
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(20)
                .clamp(1, 50) as usize;
            let feed_id = format!("hn-topic:{topic}");
            let (label, _av, _site, mut articles, source_mode) = state
                .rt
                .block_on(crate::hn::fetch_hn_topic_stories(state, &feed_id, topic))?;
            {
                let mut db = state.rss_db.lock();
                let _ = db.upsert_articles(&articles);
            }
            articles.truncate(limit);
            let compact: Vec<Value> = articles.iter().map(compact_article_json).collect();
            Ok(json!({
                "topic": topic,
                "label": label,
                "sourceMode": source_mode,
                "articles": compact,
                "count": compact.len(),
            }))
        }
    }
}

// ── 4. Subscriptions, Unsubscribe & Folder Management ───────────────────────

pub fn handle_list_subscriptions(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let kind = args
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("all")
        .trim()
        .to_ascii_lowercase();
    let q = args
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let match_q = |text: &str| q.is_empty() || text.to_lowercase().contains(&q);
    let include = |k: &str| kind.is_empty() || kind == "all" || kind == k;

    let (mut qiaomu_sources, mut personal_feeds, mut obsidian_sources, folders, labels, show_groups) = {
        let db = state.rss_read();
        (
            db.list_qiaomu_sources()?,
            db.list_personal_feeds()?,
            db.list_obsidian_sources().unwrap_or_default(),
            db.list_feed_folders(),
            db.list_all_labels(),
            db.get_media_show_groups(),
        )
    };

    if include("qiaomu") {
        qiaomu_sources.retain(|s| {
            match_q(&format!("{} {} {} {}", s.name, s.id, s.group_name, s.divider))
        });
    } else {
        qiaomu_sources.clear();
    }

    if include("rss") || include("social") {
        personal_feeds.retain(|f| {
            let ok_kind = kind == "all"
                || kind.is_empty()
                || (kind == "social" && f.feed_kind == "social")
                || (kind == "rss" && f.feed_kind != "social");
            ok_kind && match_q(&format!("{} {} {} {} {}", f.title, f.url, f.handle, f.platform, f.group_name))
        });
    } else {
        personal_feeds.clear();
    }

    if include("obsidian") {
        obsidian_sources.retain(|s| match_q(&format!("{} {} {}", s.name, s.folder_path, s.group_name)));
    } else {
        obsidian_sources.clear();
    }

    let shows_val = if include("media") {
        let raw = crate::media::list_shows(state)?;
        let mut arr: Vec<Value> = raw
            .get("shows")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        arr.retain(|s| {
            let t = s.get("title").and_then(Value::as_str).unwrap_or("");
            let a = s.get("author").and_then(Value::as_str).unwrap_or("");
            let id = s.get("id").and_then(Value::as_str).unwrap_or("");
            let g = show_groups.get(id).map(String::as_str).unwrap_or("");
            match_q(&format!("{t} {a} {id} {g}"))
        });
        arr
    } else {
        Vec::new()
    };

    Ok(json!({
        "qiaomuSources": qiaomu_sources,
        "personalFeeds": personal_feeds,
        "shows": shows_val,
        "obsidianSources": obsidian_sources,
        "folders": folders,
        "labels": labels,
        "counts": {
            "qiaomu": qiaomu_sources.len(),
            "personal": personal_feeds.len(),
            "shows": shows_val.len(),
            "obsidian": obsidian_sources.len(),
        }
    }))
}

pub fn handle_subscribe(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    // Batch subscribe support
    let batch_inputs = parse_string_array(args, "inputs");
    if !batch_inputs.is_empty() {
        let mut results = Vec::new();
        let mut errors = Vec::new();
        for inp in batch_inputs {
            let mut single = args.clone();
            if let Some(obj) = single.as_object_mut() {
                obj.remove("inputs");
                obj.insert("input".to_string(), json!(inp));
            }
            match handle_subscribe(state, &single) {
                Ok(v) => results.push(v),
                Err(e) => errors.push(json!({ "input": inp, "error": e.to_string() })),
            }
        }
        return Ok(json!({
            "ok": errors.is_empty() || !results.is_empty(),
            "subscribedCount": results.len(),
            "results": results,
            "errors": errors,
        }));
    }

    let input = non_empty_arg(args, "input")
        .ok_or_else(|| invalid_params("Missing 'input' (or 'inputs'). Provide a URL, handle, WeChat account name, Qiaomu source ID, Starter Pack ID, or local folder path."))?;
    let kind = args
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let title = non_empty_arg(args, "title");
    let group = non_empty_arg(args, "group");

    match kind.as_str() {
        "pack" => {
            let catalog = crate::social_discover::list_starter_packs(state);
            let pack = catalog["packs"]
                .as_array()
                .and_then(|arr| {
                    arr.iter().find(|p| {
                        p["id"].as_str().is_some_and(|id| id.eq_ignore_ascii_case(input))
                            || p["title"].as_str().is_some_and(|t| t.to_lowercase().contains(&input.to_lowercase()))
                    })
                })
                .ok_or_else(|| invalid_params(format!("Starter pack '{input}' not found. Call sip_discover_web(platform='packs') to list available packs.")))?;
            let pack_id = pack["id"].as_str().unwrap_or(input).to_string();
            let mut subscribed = Vec::new();
            let mut skipped = Vec::new();
            let mut errors = Vec::new();
            if let Some(items) = pack["items"].as_array() {
                for it in items {
                    if it["subscribed"].as_bool().unwrap_or(false) {
                        skipped.push(it["name"].as_str().unwrap_or("").to_string());
                        continue;
                    }
                    let url = it["inputUrl"].as_str().unwrap_or("");
                    let name = it["name"].as_str();
                    if url.is_empty() {
                        continue;
                    }
                    let sub_args = json!({
                        "input": url,
                        "title": name,
                        "group": group.unwrap_or_else(|| pack["title"].as_str().unwrap_or("")),
                    });
                    match handle_subscribe(state, &sub_args) {
                        Ok(r) => subscribed.push(r),
                        Err(e) => errors.push(json!({ "url": url, "error": e.to_string() })),
                    }
                }
            }
            Ok(json!({
                "ok": true,
                "kind": "pack",
                "packId": pack_id,
                "subscribed": subscribed,
                "skipped": skipped,
                "errors": errors,
            }))
        }
        "qiaomu" => {
            state
                .rss_db
                .lock()
                .update_qiaomu_source_meta(input, title, group, Some(true))?;
            Ok(json!({ "ok": true, "kind": "qiaomu", "id": input }))
        }
        "wechat" => {
            let biz = non_empty_arg(args, "biz");
            let ghid = non_empty_arg(args, "ghid");
            let avatar = non_empty_arg(args, "avatar");
            let (feed, count) = state.rt.block_on(crate::wechat_mp::subscribe_wechat_by_name(
                state, input, biz, ghid, avatar, group,
            ))?;
            Ok(json!({ "ok": true, "kind": "wechat", "feed": feed, "count": count }))
        }
        "obsidian" => {
            let pb = PathBuf::from(input.trim_end_matches('/'));
            if !pb.is_dir() {
                return Err(invalid_params(format!("Local folder does not exist: {input}")));
            }
            let canon_pb = std::fs::canonicalize(&pb).unwrap_or_else(|_| pb.clone());
            let canon = crate::obsidian_source::normalize_folder_path(&canon_pb);
            let name = title.unwrap_or_else(|| {
                pb.file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Obsidian Folder")
            });
            let vault_root =
                crate::obsidian_source::detect_vault_root(std::path::Path::new(&canon));
            let recursive = args
                .get("recursive")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let writeback_mode = args
                .get("writeback_mode")
                .and_then(Value::as_str)
                .unwrap_or("readonly");
            let source = state.rss_db.lock().upsert_obsidian_source(
                name,
                &canon,
                &vault_root,
                recursive,
                writeback_mode,
            )?;
            let scan = crate::obsidian_source::scan_obsidian_source(state, &source.id)?;
            crate::obsidian_source::start_or_refresh_watcher(Arc::clone(state));
            Ok(json!({ "ok": true, "kind": "obsidian", "source": source, "scan": scan }))
        }
        "media" => subscribe_media_helper(state, input, title, group),
        "social" => {
            let (feed, count) =
                state
                    .rt
                    .block_on(crate::social::subscribe_social(state, input, title, group))?;
            Ok(json!({ "ok": true, "kind": "social", "feed": feed, "count": count }))
        }
        "rss" => {
            let (feed, count) = state
                .rt
                .block_on(crate::rss_api::subscribe_personal_feed(state, input, title, group))?;
            Ok(json!({ "ok": true, "kind": "rss", "feed": feed, "count": count }))
        }
        _ => {
            // Auto-detect
            if looks_like_media_url(input) {
                subscribe_media_helper(state, input, title, group)
            } else if looks_like_social_input(input) {
                let (feed, count) =
                    state
                        .rt
                        .block_on(crate::social::subscribe_social(state, input, title, group))?;
                Ok(json!({ "ok": true, "kind": "social", "feed": feed, "count": count }))
            } else {
                let (feed, count) = state
                    .rt
                    .block_on(crate::rss_api::subscribe_personal_feed(state, input, title, group))?;
                Ok(json!({ "ok": true, "kind": "rss", "feed": feed, "count": count }))
            }
        }
    }
}

fn subscribe_media_helper(
    state: &SipState,
    input: &str,
    title: Option<&str>,
    group: Option<&str>,
) -> Result<Value> {
    let added = state.rt.block_on(crate::media::subscribe_media(state, input))?;
    if let Some(show_id) = added["show"]["id"].as_str().filter(|s| !s.is_empty()) {
        if let Some(g) = group {
            let _ = state.rss_db.lock().set_media_show_group(show_id, g);
        }
        if let Some(t) = title {
            let _ = state.rss_db.lock().set_media_show_name(show_id, t);
        }
    }
    Ok(json!({ "ok": true, "kind": "media", "added": added }))
}

pub fn handle_add_rss_subscription(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let url = non_empty_arg(args, "url")
        .ok_or_else(|| invalid_params("Missing 'url'. Provide a valid http:// or https:// RSS/Atom feed or site URL."))?;
    let title = args.get("title").and_then(Value::as_str);
    let group = args.get("group").and_then(Value::as_str);
    let (feed, count) = state
        .rt
        .block_on(crate::rss_api::subscribe_personal_feed(state, url, title, group))?;
    Ok(json!({ "ok": true, "feed": feed, "count": count }))
}

pub fn handle_unsubscribe(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let mut ids = parse_string_array(args, "ids");
    if let Some(single) = non_empty_arg(args, "id") {
        if !ids.iter().any(|x| x == single) {
            ids.push(single.to_string());
        }
    }
    if ids.is_empty() {
        return Err(invalid_params("Missing 'id' or 'ids'. Provide one or more subscription IDs from sip_list_subscriptions."));
    }
    let kind = args
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();

    let mut removed: Vec<Value> = Vec::new();
    let mut not_found: Vec<String> = Vec::new();

    for id in ids {
        match kind.as_str() {
            "rss" | "social" => {
                state.rss_db.lock().delete_personal_feed(&id)?;
                removed.push(json!({ "id": id, "kind": kind }));
            }
            "qiaomu" => {
                state
                    .rss_db
                    .lock()
                    .update_qiaomu_source_meta(&id, None, None, Some(false))?;
                removed.push(json!({ "id": id, "kind": "qiaomu" }));
            }
            "media" | "show" => {
                crate::youtube::cancel_show_history(&id);
                crate::media::delete_show(state, &id)?;
                removed.push(json!({ "id": id, "kind": "media" }));
            }
            "episode" => {
                crate::media::delete_episode(state, &id, false)?;
                removed.push(json!({ "id": id, "kind": "episode" }));
            }
            "obsidian" => {
                state.rss_db.lock().delete_obsidian_source(&id)?;
                crate::obsidian_source::start_or_refresh_watcher(Arc::clone(state));
                removed.push(json!({ "id": id, "kind": "obsidian" }));
            }
            _ => {
                // Auto-detect order: personal_feeds -> qiaomu_sources -> shows -> obsidian_sources -> episodes
                let is_personal = state.rss_read().get_personal_feed(&id).ok().flatten().is_some();
                if is_personal {
                    state.rss_db.lock().delete_personal_feed(&id)?;
                    removed.push(json!({ "id": id, "kind": "personal" }));
                    continue;
                }
                let is_qiaomu = state
                    .rss_read()
                    .list_qiaomu_sources()
                    .unwrap_or_default()
                    .iter()
                    .any(|s| s.id == id);
                if is_qiaomu {
                    state
                        .rss_db
                        .lock()
                        .update_qiaomu_source_meta(&id, None, None, Some(false))?;
                    removed.push(json!({ "id": id, "kind": "qiaomu" }));
                    continue;
                }
                let is_show = subcast_db::get_show(&state.subcast.db.lock(), &id)
                    .ok()
                    .flatten()
                    .is_some();
                if is_show {
                    crate::youtube::cancel_show_history(&id);
                    crate::media::delete_show(state, &id)?;
                    removed.push(json!({ "id": id, "kind": "media" }));
                    continue;
                }
                let is_obs = state
                    .rss_read()
                    .list_obsidian_sources()
                    .unwrap_or_default()
                    .iter()
                    .any(|s| s.id == id);
                if is_obs {
                    state.rss_db.lock().delete_obsidian_source(&id)?;
                    crate::obsidian_source::start_or_refresh_watcher(Arc::clone(state));
                    removed.push(json!({ "id": id, "kind": "obsidian" }));
                    continue;
                }
                let is_ep = subcast_db::get_episode_resolved(&state.subcast.db.lock(), &id)
                    .ok()
                    .flatten()
                    .is_some();
                if is_ep {
                    crate::media::delete_episode(state, &id, false)?;
                    removed.push(json!({ "id": id, "kind": "episode" }));
                    continue;
                }
                not_found.push(id);
            }
        }
    }

    Ok(json!({
        "ok": true,
        "removed": removed,
        "notFound": not_found,
    }))
}

pub fn handle_manage_subscription(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("update")
        .trim()
        .to_ascii_lowercase();
    match action.as_str() {
        "create_folder" => {
            let folder = non_empty_arg(args, "folder")
                .ok_or_else(|| invalid_params("Missing 'folder' name."))?;
            let folders = state.rss_db.lock().create_feed_folder(folder)?;
            Ok(json!({ "ok": true, "folders": folders }))
        }
        "rename_folder" => {
            let folder = non_empty_arg(args, "folder")
                .ok_or_else(|| invalid_params("Missing 'folder' (current folder name)."))?;
            let new_name = non_empty_arg(args, "new_name")
                .ok_or_else(|| invalid_params("Missing 'new_name'."))?;
            let folders = state.rss_db.lock().rename_feed_folder(folder, new_name)?;
            Ok(json!({ "ok": true, "folders": folders }))
        }
        "delete_folder" => {
            let folder = non_empty_arg(args, "folder")
                .ok_or_else(|| invalid_params("Missing 'folder' name."))?;
            let delete_feeds = args
                .get("delete_feeds")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let folders = state.rss_db.lock().delete_feed_folder(folder, delete_feeds)?;
            Ok(json!({ "ok": true, "folders": folders }))
        }
        _ => {
            let id = non_empty_arg(args, "id")
                .ok_or_else(|| invalid_params("Missing 'id' for action='update'."))?;
            let kind = args
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("rss")
                .trim()
                .to_ascii_lowercase();
            let title = args.get("title").and_then(Value::as_str);
            let group = args.get("group").and_then(Value::as_str);
            match kind.as_str() {
                "rss" | "social" => {
                    state
                        .rss_db
                        .lock()
                        .update_personal_feed_meta(id, title.unwrap_or(""), group.unwrap_or(""))?;
                }
                "qiaomu" => {
                    let sub = args.get("subscribed").and_then(Value::as_bool);
                    state
                        .rss_db
                        .lock()
                        .update_qiaomu_source_meta(id, title, group, sub)?;
                }
                "media" | "show" => {
                    let db = state.rss_db.lock();
                    if let Some(t) = title {
                        db.set_media_show_name(id, t)?;
                    }
                    if let Some(g) = group {
                        db.set_media_show_group(id, g)?;
                    }
                }
                "obsidian" => {
                    state
                        .rss_db
                        .lock()
                        .set_obsidian_source_group(id, group.unwrap_or(""))?;
                }
                _ => {
                    return Err(invalid_params(format!(
                        "Unsupported subscription kind '{kind}'."
                    )));
                }
            }
            Ok(json!({ "ok": true, "id": id, "kind": kind }))
        }
    }
}

pub fn handle_refresh_feeds(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let scope = args
        .get("scope")
        .and_then(Value::as_str)
        .unwrap_or("personal")
        .trim()
        .to_ascii_lowercase();
    let source_id = non_empty_arg(args, "source_id");
    let show_id = non_empty_arg(args, "show_id");
    let divider = non_empty_arg(args, "divider");
    let max_books = args
        .get("max_books")
        .and_then(Value::as_u64)
        .unwrap_or(20) as usize;
    let max_pages = args
        .get("max_pages")
        .and_then(Value::as_u64)
        .unwrap_or(2) as usize;

    match scope.as_str() {
        "qiaomu" => state.rt.block_on(async {
            if let Some(d) = divider.filter(|_| source_id.is_none()) {
                let page = crate::rss_api::sync_qiaomu_divider_entries(state, d, 10).await?;
                Ok(json!({ "ok": true, "scope": "qiaomu", "sync": page }))
            } else {
                let page = crate::rss_api::sync_qiaomu_entries(state, source_id, None, 80).await?;
                Ok(json!({ "ok": true, "scope": "qiaomu", "sync": page }))
            }
        }),
        "personal" => state.rt.block_on(async {
            if let Some(fid) = source_id {
                let (count, added) = crate::rss_api::refresh_personal_feed(state, fid).await?;
                Ok(json!({ "ok": true, "scope": "personal", "sourceId": fid, "count": count, "added": added }))
            } else {
                let (feeds, items, added) = crate::rss_api::refresh_all_personal_feeds(state).await?;
                Ok(json!({ "ok": true, "scope": "personal", "feeds": feeds, "items": items, "added": added }))
            }
        }),
        "social" => state.rt.block_on(async {
            if let Some(fid) = source_id {
                let feed = state
                    .rss_db
                    .lock()
                    .get_personal_feed(fid)?
                    .ok_or_else(|| invalid_params(format!("Social feed not found: {fid}")))?;
                let (count, added) = crate::social::refresh_social_feed(state, &feed).await?;
                Ok(json!({ "ok": true, "scope": "social", "sourceId": fid, "count": count, "added": added }))
            } else {
                let (feeds, items, added) = crate::social::refresh_all_social_feeds(state).await?;
                Ok(json!({ "ok": true, "scope": "social", "feeds": feeds, "items": items, "added": added }))
            }
        }),
        "media" => state.rt.block_on(async {
            if let Some(sid) = show_id.or(source_id) {
                let res = crate::media::refresh_show(state, sid).await?;
                Ok(json!({ "ok": true, "scope": "media", "result": res }))
            } else {
                let res = crate::media::refresh_all_shows(state).await?;
                Ok(json!({ "ok": true, "scope": "media", "result": res }))
            }
        }),
        "obsidian" => {
            if let Some(sid) = source_id {
                let res = crate::obsidian_source::scan_obsidian_source(state, sid)?;
                Ok(json!({ "ok": true, "scope": "obsidian", "scan": res }))
            } else {
                let total = crate::obsidian_source::scan_all_obsidian_sources(state)?;
                Ok(json!({ "ok": true, "scope": "obsidian", "indexed": total }))
            }
        }
        "weread" => {
            let res = state
                .rt
                .block_on(crate::weread_sync::sync_weread_all(state, max_books))?;
            Ok(json!({ "ok": true, "scope": "weread", "result": res }))
        }
        "x_bookmarks" => {
            let res = state
                .rt
                .block_on(crate::x_sync_sources::sync_via_native_x(state, max_pages))?;
            Ok(json!({ "ok": true, "scope": "x_bookmarks", "result": res }))
        }
        "all" => {
            let obs = crate::obsidian_source::scan_all_obsidian_sources(state).unwrap_or(0);
            let (p_res, s_res, m_res) = state.rt.block_on(async {
                tokio::join!(
                    crate::rss_api::refresh_all_personal_feeds(state),
                    crate::social::refresh_all_social_feeds(state),
                    crate::media::refresh_all_shows(state),
                )
            });
            Ok(json!({
                "ok": true,
                "scope": "all",
                "obsidianIndexed": obs,
                "personal": p_res.ok().map(|t| json!({ "feeds": t.0, "items": t.1, "added": t.2 })),
                "social": s_res.ok().map(|t| json!({ "feeds": t.0, "items": t.1, "added": t.2 })),
                "media": m_res.ok(),
            }))
        }
        _ => Err(invalid_params(format!("Unsupported refresh scope '{scope}'."))),
    }
}

// ── 5. Articles & Social Clipping ───────────────────────────────────────────

pub fn handle_list_articles(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let origin = non_empty_arg(args, "origin");
    let source_id = non_empty_arg(args, "source_id");
    let divider = non_empty_arg(args, "divider");
    let group_name = non_empty_arg(args, "group_name");
    let only_unread = args
        .get("only_unread")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let only_bookmarked = args
        .get("only_bookmarked")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let query = non_empty_arg(args, "query");
    let sort = args
        .get("sort")
        .and_then(Value::as_str)
        .unwrap_or("latest")
        .trim()
        .to_ascii_lowercase();
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(20)
        .clamp(1, 100);
    let offset = args.get("offset").and_then(Value::as_i64).unwrap_or(0).max(0);

    if sort == "recommended" {
        let ranked = crate::stream_ranker::rank_article_stream(
            state,
            origin,
            source_id,
            divider,
            group_name,
            only_bookmarked,
            only_unread,
            query,
            limit as usize,
            offset as usize,
            None,
            0,
        )?;
        let raw_arts: Vec<crate::rss_db::RssArticle> = ranked
            .get("articles")
            .cloned()
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default();
        let has_more = ranked
            .get("hasMore")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let compact: Vec<Value> = raw_arts.iter().map(compact_article_json).collect();
        return Ok(json!({
            "articles": compact,
            "count": compact.len(),
            "hasMore": has_more,
        }));
    }

    let mut articles = state.rss_read().list_articles_paged(
        origin,
        source_id,
        divider,
        group_name,
        only_bookmarked,
        only_unread,
        query,
        limit + 1,
        offset,
    )?;
    let has_more = articles.len() > limit as usize;
    if has_more {
        articles.truncate(limit as usize);
    }
    let compact: Vec<Value> = articles.iter().map(compact_article_json).collect();
    Ok(json!({
        "articles": compact,
        "count": compact.len(),
        "hasMore": has_more,
    }))
}

pub fn handle_update_article(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    if args
        .get("mark_all_read")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        let origin = non_empty_arg(args, "origin");
        let source_id = non_empty_arg(args, "source_id");
        let count = state.rss_db.lock().mark_all_read(origin, source_id)?;
        return Ok(json!({ "ok": true, "markedCount": count }));
    }

    let batch_ids = parse_string_array(args, "article_ids");
    if !batch_ids.is_empty() {
        let is_read = args.get("is_read").and_then(Value::as_bool).unwrap_or(true);
        let db = state.rss_db.lock();
        for aid in &batch_ids {
            db.set_read(aid, is_read)?;
        }
        return Ok(json!({ "ok": true, "updatedCount": batch_ids.len(), "isRead": is_read }));
    }

    let id = non_empty_arg(args, "id").ok_or_else(|| {
        invalid_params("Missing 'id' (or 'article_ids' / 'mark_all_read').")
    })?;
    let mut updated_fields: Vec<&str> = Vec::new();
    let mut should_writeback = false;

    if let Some(is_read) = args.get("is_read").and_then(Value::as_bool) {
        state.rss_db.lock().set_read(id, is_read)?;
        updated_fields.push("is_read");
        should_writeback = true;
    }
    if let Some(is_bookmarked) = args.get("is_bookmarked").and_then(Value::as_bool) {
        state.set_article_bookmark(id, is_bookmarked)?;
        updated_fields.push("is_bookmarked");
    }

    let labels: Option<Vec<String>> = args.get("labels").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect()
    });
    let doc_note = args.get("doc_note").and_then(Value::as_str);
    let triage_status = args.get("triage_status").and_then(Value::as_str);
    if labels.is_some() || doc_note.is_some() || triage_status.is_some() {
        state.rss_db.lock().upsert_article_meta(
            id,
            None,
            labels.as_deref(),
            doc_note,
            triage_status,
            None,
            None,
        )?;
        updated_fields.push("meta");
        should_writeback = true;
    }

    if should_writeback {
        let _ = crate::obsidian_source::writeback_article_to_obsidian(state, id);
    }

    let mut fetched_chars: Option<usize> = None;
    if args
        .get("fetch_fulltext")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        let link = state
            .rss_read()
            .get_article(id)?
            .map(|a| a.link)
            .unwrap_or_default();
        if link.starts_with("http://") || link.starts_with("https://") {
            let html = state
                .rt
                .block_on(crate::rss_api::fetch_readable_article_html(state, &link))?;
            fetched_chars = Some(html.chars().count());
            state
                .rss_db
                .lock()
                .update_article_versions(id, Some(&html), None, None, None)?;
            updated_fields.push("fulltext");
        }
    }

    let mut archived: Option<Value> = None;
    if args
        .get("archive_offline")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        let res = state
            .rt
            .block_on(crate::web_archive::archive_article_offline(state, id))?;
        archived = Some(res);
        updated_fields.push("archive_offline");
    }

    Ok(json!({
        "ok": true,
        "id": id,
        "updated": updated_fields,
        "fetchedChars": fetched_chars,
        "archive": archived,
    }))
}

pub fn handle_save_url(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let batch_urls = parse_string_array(args, "urls");
    let tags: Vec<&str> = args
        .get("tags")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let note = non_empty_arg(args, "note");
    let archive = args.get("archive").and_then(Value::as_bool).unwrap_or(false);

    if !batch_urls.is_empty() {
        let mut results = Vec::new();
        let mut errors = Vec::new();
        for u in batch_urls {
            if !u.starts_with("http://") && !u.starts_with("https://") {
                errors.push(json!({ "url": u, "error": "Invalid URL scheme" }));
                continue;
            }
            match save_one_url_with_extras(state, &u, &tags, note, archive) {
                Ok(v) => results.push(v),
                Err(e) => errors.push(json!({ "url": u, "error": e.to_string() })),
            }
        }
        return Ok(json!({
            "ok": !results.is_empty(),
            "savedCount": results.len(),
            "results": results,
            "errors": errors,
        }));
    }

    let url = args
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .ok_or_else(|| {
            invalid_params(
                "Invalid or missing 'url' (or 'urls'). Provide a full http:// or https:// web page URL to archive.",
            )
        })?;
    save_one_url_with_extras(state, url, &tags, note, archive)
}

fn save_one_url_with_extras(
    state: &Arc<SipState>,
    url: &str,
    tags: &[&str],
    note: Option<&str>,
    archive: bool,
) -> Result<Value> {
    let mut res = state
        .rt
        .block_on(crate::web_clipper::clip_url_for_mcp(state, url, tags))?;
    let article_id = res["articleId"].as_str().map(str::to_string);
    if let (Some(n), Some(aid)) = (note, article_id.as_deref()) {
        let hl_payload = json!({
            "sourceKind": "web_clip",
            "sourceId": aid,
            "sourceTitle": res["title"].as_str().unwrap_or(url),
            "sourceUrl": url,
            "quoteOrig": n,
            "note": n,
            "tags": tags,
        });
        let _ = crate::knowledge::add_highlight(state, &hl_payload);
        if let Some(obj) = res.as_object_mut() {
            obj.insert("noteSaved".to_string(), json!(true));
        }
    }
    if archive {
        if let Some(aid) = article_id.as_deref() {
            if let Ok(arch) = state
                .rt
                .block_on(crate::web_archive::archive_article_offline(state, aid))
            {
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("archive".to_string(), arch);
                }
            }
        }
    }
    Ok(res)
}

pub fn handle_clip_social(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let url = non_empty_arg(args, "url")
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .ok_or_else(|| {
            invalid_params("Invalid or missing 'url'. Provide an http:// or https:// social post / HN / X / Weibo / Zhihu / Xiaohongshu URL.")
        })?;
    state.rt.block_on(crate::social::clip_single_url(state, url))
}

// ── 6. Podcast & Video Engine ───────────────────────────────────────────────

fn normalized_lookup_key(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn fuzzy_matches(haystack: &str, needle: &str) -> bool {
    let trimmed = needle.trim();
    if trimmed.is_empty() {
        return true;
    }
    let hay_lower = haystack.to_lowercase();
    let needle_lower = trimmed.to_lowercase();
    if hay_lower.contains(&needle_lower) {
        return true;
    }
    let norm_needle = normalized_lookup_key(trimmed);
    !norm_needle.is_empty() && normalized_lookup_key(haystack).contains(&norm_needle)
}

pub fn handle_list_shows(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let q = args
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let kind_filter = non_empty_arg(args, "kind").map(str::to_ascii_lowercase);
    let raw = crate::media::list_shows(state)?;
    let collections = raw.get("collections").cloned().unwrap_or_else(|| json!({}));
    let mut shows: Vec<Value> = raw
        .get("shows")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    shows.retain(|s| {
        let title = s.get("title").and_then(Value::as_str).unwrap_or("");
        let author = s.get("author").and_then(Value::as_str).unwrap_or("");
        let id = s.get("id").and_then(Value::as_str).unwrap_or("");
        let kind = s
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        let ok_kind = kind_filter.as_deref().is_none_or(|k| k == "all" || kind == k);
        let ok_q = q.is_empty()
            || fuzzy_matches(title, q)
            || fuzzy_matches(author, q)
            || fuzzy_matches(id, q);
        ok_kind && ok_q
    });
    Ok(json!({
        "shows": shows,
        "count": shows.len(),
        "collections": collections,
    }))
}

pub fn handle_list_episodes(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let show_id_arg = non_empty_arg(args, "show_id");
    let show_query = non_empty_arg(args, "show_query");
    let collection = non_empty_arg(args, "collection");
    let platform = non_empty_arg(args, "platform");
    let only_unwatched = args
        .get("only_unwatched")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let only_with_transcript = args
        .get("only_with_transcript")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let limit = args
        .get("limit")
        .and_then(Value::as_i64)
        .unwrap_or(20)
        .clamp(1, 100);
    let offset = args.get("offset").and_then(Value::as_i64).unwrap_or(0).max(0);

    let mut matched_shows: Vec<Value> = Vec::new();
    let resolved_show_id: Option<String> = if let Some(sid) = show_id_arg {
        Some(sid.to_string())
    } else if let Some(sq) = show_query {
        let raw_shows = crate::media::list_shows(state)?;
        let list = raw_shows
            .get("shows")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for s in &list {
            let title = s.get("title").and_then(Value::as_str).unwrap_or("");
            let author = s.get("author").and_then(Value::as_str).unwrap_or("");
            let id = s.get("id").and_then(Value::as_str).unwrap_or("");
            if fuzzy_matches(title, sq) || fuzzy_matches(author, sq) || fuzzy_matches(id, sq) {
                matched_shows.push(s.clone());
            }
        }
        if matched_shows.is_empty() {
            let available_shows: Vec<Value> = list
                .iter()
                .take(20)
                .map(|s| {
                    json!({
                        "id": s.get("id").and_then(Value::as_str).unwrap_or(""),
                        "title": s.get("title").and_then(Value::as_str).unwrap_or(""),
                        "kind": s.get("kind").and_then(Value::as_str).unwrap_or(""),
                    })
                })
                .collect();
            return Ok(json!({
                "episodes": [],
                "count": 0,
                "hasMore": false,
                "matchedShows": [],
                "availableShows": available_shows,
            }));
        }
        matched_shows
            .first()
            .and_then(|s| s.get("id").and_then(Value::as_str))
            .map(str::to_string)
    } else {
        None
    };

    let fetch_lim = if only_unwatched || only_with_transcript {
        (limit + 40).clamp(1, 200)
    } else {
        limit + 1
    };
    let page = crate::media::list_episodes(
        state,
        resolved_show_id.as_deref(),
        collection,
        platform,
        fetch_lim,
        offset,
    )?;
    let mut eps: Vec<Value> = page
        .get("episodes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let (title_zh_blobs, has_guide_set, has_deep_set, tr_cache_map) = {
        let conn = state.subcast.db.lock();
        let mut tzh = HashMap::<String, String>::new();
        let mut guides = HashSet::<String>::new();
        let mut deeps = HashSet::<String>::new();
        let mut trc = HashMap::<String, String>::new();
        if let Ok(mut st) = conn.prepare(
            "SELECT episode_id, kind FROM blobs WHERE kind IN ('summary', 'qiaomu-deep', 'article')",
        ) {
            if let Ok(rows) =
                st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            {
                for (eid, k) in rows.flatten() {
                    if k == "summary" {
                        guides.insert(eid);
                    } else {
                        deeps.insert(eid);
                    }
                }
            }
        }
        if let Ok(mut st) =
            conn.prepare("SELECT episode_id, data FROM blobs WHERE kind = 'title-zh'")
        {
            if let Ok(rows) =
                st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            {
                for (eid, d) in rows.flatten() {
                    if !d.trim().is_empty() {
                        tzh.insert(eid, d);
                    }
                }
            }
        }
        if let Ok(mut st) = conn.prepare("SELECT key, value FROM tr_cache") {
            if let Ok(rows) =
                st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            {
                for (k, v) in rows.flatten() {
                    trc.insert(k, v);
                }
            }
        }
        (tzh, guides, deeps, trc)
    };

    if only_unwatched {
        eps.retain(|e| {
            let watched = e.get("watchedOverride").and_then(Value::as_str);
            let prog = e.get("progress").and_then(Value::as_f64).unwrap_or(0.0);
            let dur = e.get("duration").and_then(Value::as_f64).unwrap_or(0.0);
            if watched == Some("done") {
                return false;
            }
            if watched == Some("unseen") {
                return true;
            }
            !(dur > 0.0 && prog / dur >= 0.9)
        });
    }
    if only_with_transcript {
        eps.retain(|e| e.get("hasTranscript").and_then(Value::as_bool).unwrap_or(false));
    }

    let has_more = eps.len() > limit as usize;
    if has_more {
        eps.truncate(limit as usize);
    }

    for ep in &mut eps {
        if let Some(obj) = ep.as_object_mut() {
            let eid = obj
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let title = obj
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let ai_k = subcast_core::model::short_hash(&format!("bilingual-ai-v2|zh-CN|{title}"), 24);
            let tr_k = subcast_core::model::short_hash(&format!("zh-CN|{title}"), 24);
            let title_zh = tr_cache_map
                .get(&ai_k)
                .or_else(|| tr_cache_map.get(&tr_k))
                .or_else(|| title_zh_blobs.get(&eid))
                .cloned()
                .filter(|s| !s.trim().is_empty() && s.trim() != title.trim());
            let pub_iso = obj
                .get("published")
                .and_then(Value::as_i64)
                .and_then(epoch_to_iso);
            obj.insert("titleZh".to_string(), json!(title_zh));
            obj.insert("publishedIso".to_string(), json!(pub_iso));
            obj.insert("hasGuide".to_string(), json!(has_guide_set.contains(&eid)));
            obj.insert("hasDeepArticle".to_string(), json!(has_deep_set.contains(&eid)));
        }
    }

    Ok(json!({
        "episodes": eps,
        "count": eps.len(),
        "hasMore": has_more,
        "resolvedShowId": resolved_show_id,
        "matchedShows": matched_shows,
    }))
}

pub fn handle_get_episode(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let id = non_empty_arg(args, "id")
        .ok_or_else(|| invalid_params("Missing 'id'. Call sip_list_episodes or sip_search_knowledge first to obtain an episode ID."))?;
    let hydrate = args.get("hydrate").and_then(Value::as_bool).unwrap_or(true);
    let include_transcript = args
        .get("include_transcript")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let include_zh = args
        .get("include_zh")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let max_chars = args
        .get("max_chars")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_DOC_MAX_CHARS as u64)
        .clamp(MIN_DOC_MAX_CHARS as u64, MAX_DOC_MAX_CHARS as u64) as usize;
    resolve_episode_content_bundle(
        state,
        id,
        hydrate,
        include_transcript,
        include_zh,
        offset,
        max_chars,
    )
}

pub fn handle_update_episode(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let id = non_empty_arg(args, "id")
        .ok_or_else(|| invalid_params("Missing 'id'."))?;
    let mut updated = Vec::new();
    if let Some(fav) = args.get("is_favorite").and_then(Value::as_bool) {
        crate::media::toggle_episode_favorite(state, id, fav)?;
        updated.push("is_favorite");
    }
    if let Some(watched_val) = args.get("watched") {
        let opt = watched_val.as_str().filter(|s| !s.trim().is_empty());
        crate::media::set_episode_watched(state, id, opt)?;
        updated.push("watched");
    }
    if let Some(progress_sec) = args.get("progress_sec").and_then(Value::as_f64) {
        let completed = args
            .get("completed")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let duration = args.get("duration_sec").and_then(Value::as_f64);
        crate::media::set_episode_progress(state, id, progress_sec, completed, duration)?;
        updated.push("progress_sec");
    }
    if let Some(title) = non_empty_arg(args, "title") {
        crate::media::rename_episode(state, id, title)?;
        updated.push("title");
    }
    Ok(json!({ "ok": true, "id": id, "updated": updated }))
}

pub fn handle_episode_ai_action(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let action = non_empty_arg(args, "action")
        .unwrap_or("guide")
        .to_ascii_lowercase();
    let regenerate = args
        .get("regenerate")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    match action.as_str() {
        "youtube_summary" => {
            let url = non_empty_arg(args, "url")
                .ok_or_else(|| invalid_params("Missing 'url' for action='youtube_summary'."))?;
            let summary = state.rt.block_on(crate::hn_discussion::summarize_youtube_url(
                state,
                url,
                None,
                regenerate,
                false,
            ))?;
            Ok(json!({ "ok": true, "action": "youtube_summary", "summary": summary }))
        }
        "guide" => {
            let id = non_empty_arg(args, "id")
                .ok_or_else(|| invalid_params("Missing 'id' for action='guide'."))?;
            state.rt.block_on(crate::media::generate_episode_guide(
                state, id, regenerate, None, None, None,
            ))
        }
        "deep_article" => {
            let id = non_empty_arg(args, "id")
                .ok_or_else(|| invalid_params("Missing 'id' for action='deep_article'."))?;
            state.rt.block_on(crate::media::generate_episode_article(
                state, id, regenerate, None, None, None,
            ))
        }
        "fetch_transcript" => {
            let id = non_empty_arg(args, "id")
                .ok_or_else(|| invalid_params("Missing 'id' for action='fetch_transcript'."))?;
            state
                .rt
                .block_on(crate::media::fetch_official_or_shared_transcript(state, id))
        }
        "transcribe" => {
            let id = non_empty_arg(args, "id")
                .ok_or_else(|| invalid_params("Missing 'id' for action='transcribe'."))?
                .to_string();
            let engine = args
                .get("engine")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let model = args
                .get("model")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let language = args
                .get("language")
                .and_then(Value::as_str)
                .unwrap_or("auto")
                .to_string();
            let skip_shared = args
                .get("skip_shared")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            crate::media::start_transcribe_job(
                Arc::clone(state),
                id,
                engine,
                model,
                language,
                skip_shared,
                None,
                None,
            )
        }
        _ => Err(invalid_params(format!(
            "Invalid action '{action}'. Use one of: guide, deep_article, fetch_transcript, transcribe, youtube_summary."
        ))),
    }
}

// ── 7. Ebooks & WeRead ──────────────────────────────────────────────────────

pub fn handle_list_books(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let status_filter = non_empty_arg(args, "status").map(str::to_ascii_lowercase);
    let format_filter = non_empty_arg(args, "format").map(str::to_ascii_lowercase);
    let q = args
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(50)
        .clamp(1, 200) as usize;
    let include_weread = args
        .get("include_weread")
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let mut books = state.book_db.lock().list_books()?;
    let hl_counts = state
        .rss_read()
        .count_highlights_by_kind("book")
        .unwrap_or_default();
    for b in &mut books {
        b.highlight_count = hl_counts.get(&b.id).copied().unwrap_or(0);
    }
    books.retain(|b| {
        let ok_status = status_filter
            .as_deref()
            .is_none_or(|st| st == "all" || b.status.to_ascii_lowercase() == st);
        let ok_fmt = format_filter
            .as_deref()
            .is_none_or(|f| f == "all" || b.format.to_ascii_lowercase() == f);
        let ok_q = q.is_empty()
            || fuzzy_matches(&b.title, q)
            || fuzzy_matches(&b.author, q)
            || fuzzy_matches(&b.tags, q);
        ok_status && ok_fmt && ok_q
    });
    books.truncate(limit);

    let weread_books: Vec<Value> = if include_weread {
        crate::weread_sync::list_weread_books(state)
            .unwrap_or_default()
            .into_iter()
            .filter(|wb| {
                q.is_empty() || fuzzy_matches(&wb.title, q) || fuzzy_matches(&wb.author, q)
            })
            .take(limit)
            .filter_map(|wb| serde_json::to_value(wb).ok())
            .collect()
    } else {
        Vec::new()
    };

    Ok(json!({
        "books": books,
        "count": books.len(),
        "wereadBooks": weread_books,
    }))
}

pub fn handle_get_book(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let id = non_empty_arg(args, "id")
        .ok_or_else(|| invalid_params("Missing 'id'. Call sip_list_books first to obtain book IDs."))?;
    let offset = args.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
    let max_chars = args
        .get("max_chars")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_DOC_MAX_CHARS as u64)
        .clamp(MIN_DOC_MAX_CHARS as u64, MAX_DOC_MAX_CHARS as u64) as usize;

    let book = state
        .book_db
        .lock()
        .get_book(id)?
        .ok_or_else(|| invalid_params(format!("Book '{id}' was not found.")))?;
    let bookmarks = state.book_db.lock().list_bookmarks(&book.id)?;
    let chats = state.book_db.lock().list_chats(&book.id)?;
    let draft = state.book_db.lock().get_draft(&book.id);
    let all_hls = state
        .rss_read()
        .list_highlights(Some("book"), None)
        .unwrap_or_default();
    let hls: Vec<_> = all_hls
        .into_iter()
        .filter(|h| h.source_id == book.id)
        .collect();
    let note_md = crate::book_ai::export_book_reading_note(state, &book.id)
        .ok()
        .and_then(|v| v.get("markdown").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let (chunk, total_chars, next_offset, has_more) = slice_chars(&note_md, offset, max_chars);

    Ok(json!({
        "book": book,
        "bookmarks": bookmarks,
        "highlights": hls,
        "chats": chats,
        "draft": draft,
        "readingNoteChunk": chunk,
        "offset": offset.min(total_chars),
        "nextOffset": next_offset,
        "totalChars": total_chars,
        "hasMore": has_more,
    }))
}

pub fn handle_download_book(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let source = args
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("gutenberg")
        .trim()
        .to_ascii_lowercase();
    match source.as_str() {
        "gutenberg" => {
            let gid = non_empty_arg(args, "id")
                .ok_or_else(|| invalid_params("Missing 'id' (Gutenberg book ID)."))?;
            let title = args.get("title").and_then(Value::as_str).unwrap_or("Book");
            let author = args.get("author").and_then(Value::as_str).unwrap_or("");
            state
                .rt
                .block_on(crate::book_discovery::gutenberg_download(state, gid, title, author))
        }
        "qiaomu" => state
            .rt
            .block_on(crate::book_discovery::qiaomu_ebook_download(state, args)),
        "calibre" => crate::book_tools::calibre_import_book(state, args),
        "local" => {
            let path = non_empty_arg(args, "path")
                .ok_or_else(|| invalid_params("Missing 'path' for source='local'."))?;
            let link_only = args
                .get("link_only")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            crate::book_tools::import_book_from_path(state, path, link_only)
        }
        _ => Err(invalid_params(format!(
            "Invalid book source '{source}'. Use one of: gutenberg, qiaomu, calibre, local."
        ))),
    }
}

// ── 8. Publishing, EPUB Compilation & Sovereign Export ────────────────────────

pub fn handle_export_epub(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let mut items: Vec<Value> = args
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    for aid in parse_string_array(args, "article_ids") {
        items.push(json!({ "id": aid, "kind": "article" }));
    }

    let mut clipped_urls: Vec<Value> = Vec::new();
    for url in parse_string_array(args, "urls") {
        let clip_res = state
            .rt
            .block_on(crate::web_clipper::clip_url_for_mcp(state, &url, &["epub"]))?;
        if let Some(aid) = clip_res.get("articleId").and_then(Value::as_str) {
            if !aid.trim().is_empty() {
                items.push(json!({ "id": aid, "kind": "article" }));
            }
        }
        clipped_urls.push(clip_res);
    }

    if items.is_empty() {
        return Err(invalid_params(
            "Provide at least one item in 'items', 'article_ids', or 'urls' to compile into an EPUB.",
        ));
    }

    let payload = json!({
        "items": items,
        "title": args.get("title").and_then(Value::as_str).unwrap_or(""),
        "author": args.get("author").and_then(Value::as_str).unwrap_or(""),
        "coverTheme": args.get("cover_theme").and_then(Value::as_str).unwrap_or("paper"),
        "contentMode": args.get("content_mode").and_then(Value::as_str).unwrap_or("bilingual"),
        "bilingualOrder": args.get("bilingual_order").and_then(Value::as_str),
        "fetchFulltext": args.get("fetch_fulltext").and_then(Value::as_bool).unwrap_or(true),
        "includeHighlights": args.get("include_highlights").and_then(Value::as_bool).unwrap_or(true),
        "includeTranscript": args.get("include_transcript").and_then(Value::as_bool).unwrap_or(false),
        "addToBookshelf": args.get("add_to_bookshelf").and_then(Value::as_bool).unwrap_or(true),
        "outputDir": args.get("output_dir").and_then(Value::as_str),
    });

    let mut res = crate::epub_digest::export_articles_epub(state, &payload)?;

    if args
        .get("send_to_kindle")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        if let Some(epub_path) = res
            .get("path")
            .or_else(|| res.get("filePath"))
            .and_then(Value::as_str)
        {
            let k_payload = json!({
                "epubPath": epub_path,
                "title": res.get("title").and_then(Value::as_str).unwrap_or("Sip Digest"),
            });
            let kindle_res = crate::epub_digest::send_articles_epub_to_kindle(state, &k_payload)?;
            if let Some(obj) = res.as_object_mut() {
                obj.insert("kindle".to_string(), kindle_res);
            }
        }
    }

    if !clipped_urls.is_empty() {
        if let Some(obj) = res.as_object_mut() {
            obj.insert("clippedUrls".to_string(), json!(clipped_urls));
        }
    }
    Ok(res)
}

pub fn handle_export_knowledge(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let target = non_empty_arg(args, "target")
        .ok_or_else(|| invalid_params("Missing 'target'. Use one of: obsidian, kindle_book, anki, opml_export, opml_import, highlights_markdown, vocab_csv."))?
        .to_ascii_lowercase();
    match target.as_str() {
        "obsidian" => {
            let explicit_dir = non_empty_arg(args, "target_dir").map(str::to_string);
            let target_dir = explicit_dir.or_else(|| {
                state
                    .rss_read()
                    .list_obsidian_sources()
                    .ok()
                    .and_then(|list| {
                        list.into_iter()
                            .find(|s| s.enabled)
                            .map(|s| s.folder_path)
                    })
            });
            let Some(dir) = target_dir.filter(|s| !s.trim().is_empty()) else {
                return Err(invalid_params(
                    "Missing 'target_dir' and no enabled Obsidian source is configured.",
                ));
            };
            let query_dsl = args
                .get("query_dsl")
                .and_then(Value::as_str)
                .unwrap_or("has:highlights");
            let mode = args.get("mode").and_then(Value::as_str).unwrap_or("full");
            crate::obsidian_source::export_to_obsidian_vault(state, &dir, query_dsl, mode)
        }
        "kindle_book" => {
            let book_id = non_empty_arg(args, "book_id")
                .ok_or_else(|| invalid_params("Missing 'book_id' for target='kindle_book'."))?;
            crate::book_tools::kindle_send_book(state, book_id)
        }
        "anki" => {
            let payload = json!({
                "url": args.get("url").and_then(Value::as_str),
                "deck": args.get("deck").and_then(Value::as_str),
                "word": args.get("word").and_then(Value::as_str),
                "meaning": args.get("meaning").and_then(Value::as_str),
                "context": args.get("context").and_then(Value::as_str),
                "testOnly": args.get("test_only").and_then(Value::as_bool).unwrap_or(false),
            });
            state.rt.block_on(crate::book_ai::anki_sync(state, &payload))
        }
        "opml_export" => {
            let xml = crate::rss_api::export_opml_from_db(state)?;
            Ok(json!({ "ok": true, "xml": xml }))
        }
        "opml_import" => {
            let xml = non_empty_arg(args, "opml_xml")
                .ok_or_else(|| invalid_params("Missing 'opml_xml' for target='opml_import'."))?;
            let added = crate::rss_api::import_opml_into_db(state, xml)?;
            Ok(json!({ "ok": true, "added": added }))
        }
        "highlights_markdown" => crate::knowledge::export_highlights_markdown(state),
        "vocab_csv" => crate::knowledge::export_vocab_csv(state),
        _ => Err(invalid_params(format!(
            "Invalid target '{target}'. Use one of: obsidian, kindle_book, anki, opml_export, opml_import, highlights_markdown, vocab_csv."
        ))),
    }
}

// ── 9. Vocab, Daily Briefing, Recommendations, Stats & Unified AI Q&A ───────

pub fn handle_list_vocab(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let filter = args
        .get("filter")
        .and_then(Value::as_str)
        .unwrap_or("all")
        .trim()
        .to_ascii_lowercase();
    let q = args
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(50)
        .clamp(1, 200) as usize;

    let book = crate::knowledge::get_vocab_book(state)?;
    let stats = book.get("stats").cloned().unwrap_or_else(|| json!({}));
    let source_key = if filter == "due" { "due" } else { "words" };
    let mut words: Vec<Value> = book
        .get(source_key)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if filter == "mastered" {
        let now = chrono::Utc::now().timestamp_millis();
        words.retain(|w| {
            let interval = w.get("interval").and_then(Value::as_f64).unwrap_or(0.0);
            let due = w.get("due").and_then(Value::as_i64).unwrap_or(0);
            interval >= 21.0 || due > now + 21 * 86_400_000
        });
    }
    if !q.is_empty() {
        words.retain(|w| {
            let word = w.get("word").and_then(Value::as_str).unwrap_or("");
            let meaning = w.get("meaning").and_then(Value::as_str).unwrap_or("");
            word.to_lowercase().contains(&q) || meaning.to_lowercase().contains(&q)
        });
    }
    words.truncate(limit);
    Ok(json!({
        "words": words,
        "count": words.len(),
        "stats": stats,
    }))
}

pub fn handle_lookup_word(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let word = non_empty_arg(args, "word")
        .ok_or_else(|| invalid_params("Missing 'word'. Provide an English word or phrase to look up."))?;
    let context = args.get("context").and_then(Value::as_str);
    state
        .rt
        .block_on(crate::knowledge::lookup_vocab_word(state, word, context))
}

pub fn handle_add_vocab(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let word = non_empty_arg(args, "word")
        .ok_or_else(|| invalid_params("Missing 'word'. Provide an English word or phrase to save into Sip's FSRS notebook."))?;
    let payload = json!({
        "word": word,
        "meaning": args.get("meaning").and_then(Value::as_str).unwrap_or(""),
        "context": args.get("context").and_then(Value::as_str).unwrap_or(""),
        "sourceTitle": args.get("source_title").and_then(Value::as_str).unwrap_or("MCP Agent"),
    });
    crate::knowledge::add_vocab_word(state, &payload)
}

pub fn handle_rate_vocab(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("rate")
        .trim()
        .to_ascii_lowercase();
    let id = non_empty_arg(args, "id")
        .ok_or_else(|| invalid_params("Missing 'id'. Call sip_list_vocab first to obtain vocab word IDs."))?;
    match action.as_str() {
        "delete" | "remove" => crate::knowledge::delete_vocab_word(state, id),
        _ => {
            let grade = args
                .get("grade")
                .and_then(Value::as_u64)
                .unwrap_or(3)
                .clamp(1, 4) as u8;
            crate::knowledge::rate_vocab_word(state, id, grade)
        }
    }
}

pub fn handle_get_daily_briefing(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let date = non_empty_arg(args, "date");
    let force = args.get("force").and_then(Value::as_bool).unwrap_or(false);
    let use_ai = args.get("use_ai").and_then(Value::as_bool).unwrap_or(false);
    state
        .rt
        .block_on(crate::daily_briefing::get_daily_briefing(state, force, use_ai, date))
}

pub fn handle_get_recommendations(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let kind = non_empty_arg(args, "kind");
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(18)
        .clamp(1, 50) as usize;
    crate::recommender::recommend_for_you(state, limit, kind, &HashSet::new(), 0)
}

pub fn handle_get_learning_stats(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let range = args
        .get("range")
        .and_then(Value::as_str)
        .unwrap_or("month");
    crate::stats::get_stats_overview(state, range)
}

pub fn handle_ask_content(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let kind = non_empty_arg(args, "kind")
        .ok_or_else(|| invalid_params("Missing 'kind'. Use one of: library, article, episode, book, portrait, memory."))?
        .to_ascii_lowercase();
    match kind.as_str() {
        "library" => {
            let question = non_empty_arg(args, "question")
                .ok_or_else(|| invalid_params("Missing 'question' for kind='library'."))?;
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(10) as usize;
            let sr = crate::ambient_brain::hybrid_search_knowledge_sorted(
                state, question, None, limit, "relevance",
            )?;
            let hits = sr["hits"].as_array().cloned().unwrap_or_default();
            let mut ctx = String::new();
            let mut sources = Vec::new();
            for (idx, h) in hits.iter().enumerate() {
                let sn = idx + 1;
                let title = h["title"].as_str().unwrap_or("");
                let sk = h["sourceKind"].as_str().unwrap_or("");
                let url = h["url"].as_str().unwrap_or("");
                let snip = h["snippet"].as_str().unwrap_or("");
                ctx.push_str(&format!("[S{sn}] ({sk}) {title}\nURL: {url}\n{snip}\n\n"));
                sources.push(json!({
                    "ref": format!("S{sn}"),
                    "id": h["id"],
                    "kind": h["kind"],
                    "title": title,
                    "url": url,
                }));
            }
            let resolved = crate::media::resolve_scenario_provider(
                &state.subcast, "chatProvider", "chatModel", None, None,
            )
            .or_else(|_| subcast_core::settings::resolve_chat_provider(&state.subcast, None, None))?;
            if !subcast_core::settings::provider_ready(&resolved) {
                return Err(anyhow!(
                    "[{}] AI model is not ready. Configure an API key or local CLI agent in Sip Settings.",
                    SipErrorCode::AiProviderNotReady.as_str()
                ));
            }
            let answer = state.rt.block_on(subcast_core::ops::llm_chat(
                &state.subcast,
                &format!("mcp-ask-lib-{}", chrono::Utc::now().timestamp_millis()),
                &resolved.provider,
                "你是 Sip（细品）个人知识库问答助手。请严格基于以下 `[S1]`、`[S2]`... 资料用简体中文回答，并在关键论断后标注来源编号（如 `[S1]`）。禁止编造资料中没有的内容。",
                &[subcast_core::llm::Message {
                    role: "user".into(),
                    content: format!("<context>\n{ctx}\n</context>\n\n问题：{question}"),
                }],
                Some(4096),
                None,
                None,
                &subcast_core::ctx::NoopSink,
            ))?;
            Ok(json!({
                "kind": "library",
                "question": question,
                "model": resolved.provider.model,
                "answer": answer,
                "sources": sources,
            }))
        }
        "article" => {
            let id = non_empty_arg(args, "id")
                .ok_or_else(|| invalid_params("Missing 'id' for kind='article'."))?;
            let question = non_empty_arg(args, "question")
                .ok_or_else(|| invalid_params("Missing 'question' for kind='article'."))?;
            state.rt.block_on(crate::media::ask_article(
                state,
                id,
                question,
                vec![],
                None,
                None,
                None,
                None,
                false,
            ))
        }
        "episode" => {
            let id = non_empty_arg(args, "id")
                .ok_or_else(|| invalid_params("Missing 'id' for kind='episode'."))?;
            let question = non_empty_arg(args, "question")
                .ok_or_else(|| invalid_params("Missing 'question' for kind='episode'."))?;
            let reset = args.get("reset").and_then(Value::as_bool).unwrap_or(false);
            state.rt.block_on(crate::media::ask_episode(
                state, id, question, reset, None, None, None, true,
            ))
        }
        "book" => {
            let id = non_empty_arg(args, "id")
                .ok_or_else(|| invalid_params("Missing 'id' for kind='book'."))?;
            let question = non_empty_arg(args, "question")
                .ok_or_else(|| invalid_params("Missing 'question' for kind='book'."))?;
            let context = args
                .get("book_context")
                .and_then(Value::as_str)
                .unwrap_or("");
            state.rt.block_on(crate::book_ai::ask_book(
                state,
                &json!({
                    "bookId": id,
                    "question": question,
                    "context": context,
                }),
            ))
        }
        "portrait" => {
            let range = args
                .get("range")
                .and_then(Value::as_str)
                .unwrap_or("month");
            state
                .rt
                .block_on(crate::stats::generate_portrait(state, range, None))
        }
        "memory" => state
            .rt
            .block_on(crate::ai_memory::generate_ai_memory(state, &json!({}))),
        _ => Err(invalid_params(format!(
            "Invalid kind '{kind}'. Use one of: article, episode, book, portrait, memory."
        ))),
    }
}

pub fn handle_trigger_sync(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let force_scan = args
        .get("force_scan")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    state
        .rt
        .block_on(crate::book_webdav::webdav_sync_now(state, force_scan))
}

pub fn handle_run_diagnostics(state: &Arc<SipState>, _args: &Value) -> Result<Value> {
    Ok(serde_json::to_value(diagnostics::run_diagnostics(state))?)
}

pub fn handle_send_feedback(state: &Arc<SipState>, args: &Value) -> Result<Value> {
    let kind = args
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("other")
        .trim();
    let valid_kinds = [
        "missing_capability",
        "confusing",
        "unexpected_behavior",
        "other",
    ];
    if !valid_kinds.contains(&kind) {
        return Err(invalid_params(format!(
            "Invalid feedback kind '{kind}'. Use one of: missing_capability, confusing, unexpected_behavior, other."
        )));
    }
    let summary: String = args
        .get("summary")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .chars()
        .take(200)
        .collect();
    if summary.is_empty() {
        return Err(invalid_params(
            "Missing 'summary'. Provide a brief description (<= 200 chars) of the feedback.",
        ));
    }
    let details: String = args
        .get("details")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .chars()
        .take(4000)
        .collect();
    let tool = args.get("tool").and_then(Value::as_str).unwrap_or("").trim();
    let recorded_at = chrono::Utc::now().to_rfc3339();
    let entry = json!({
        "recordedAt": recorded_at,
        "kind": kind,
        "summary": summary,
        "details": details,
        "tool": tool,
    });
    let path = state.data_dir.join("mcp-feedback.jsonl");
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)?;
    writeln!(file, "{}", serde_json::to_string(&entry)?)?;
    Ok(json!({ "ok": true, "recordedAt": recorded_at }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book_db::{BookBookmark, BookItem};
    use crate::capabilities::execute_capability;
    use crate::rss_db::{PersonalFeed, QiaomuSource, RssArticle};
    use crate::test_state::make_test_state;

    fn seed_test_state(dir: &std::path::Path) -> Arc<SipState> {
        let state = Arc::new(make_test_state(dir));
        let now_ms = chrono::Utc::now().timestamp_millis();
        let now_sec = chrono::Utc::now().timestamp();

        // RSS feed + 2 articles
        {
            let mut db = state.rss_db.lock();
            db.upsert_personal_feed(&PersonalFeed {
                id: "feed-ai".into(),
                title: "AI Notes".into(),
                url: "https://example.com/feed.xml".into(),
                group_name: "AI".into(),
                ..Default::default()
            })
            .unwrap();
            db.upsert_qiaomu_sources(&[QiaomuSource {
                id: "qm-test".into(),
                name: "Qiaomu Featured".into(),
                original_name: "Qiaomu Featured".into(),
                custom_name: String::new(),
                group_name: String::new(),
                category: "tech".into(),
                description: "Test featured".into(),
                site_url: Some("https://blog.qiaomu.ai".into()),
                enabled: true,
                subscribed: true,
                divider: "博客与资讯".into(),
                unread_count: 0,
                latest_published_ts: now_ms,
            }])
            .unwrap();
            db.upsert_articles(&[
                RssArticle {
                    id: "art-1".into(),
                    source_id: "feed-ai".into(),
                    source_name: "AI Notes".into(),
                    origin: "personal".into(),
                    title: "Agent Swarms Analysis".into(),
                    summary: "Deep dive on agent swarm behavior.".into(),
                    content_html: Some("<p>Full body of Agent Swarms Analysis with key technical details.</p>".into()),
                    link: "https://example.com/agent-swarms".into(),
                    published_ts: now_ms - 60_000,
                    ..Default::default()
                },
                RssArticle {
                    id: "art-2".into(),
                    source_id: "feed-ai".into(),
                    source_name: "AI Notes".into(),
                    origin: "personal".into(),
                    title: "Rust Async Patterns".into(),
                    summary: "Tokio spawn_blocking best practices.".into(),
                    content_html: Some("<p>Always isolate blocking work from Tokio workers.</p>".into()),
                    link: "https://example.com/rust-async".into(),
                    published_ts: now_ms,
                    ..Default::default()
                },
            ])
            .unwrap();
            db.upsert_article_meta(
                "art-2",
                None,
                Some(&["rust".to_string()]),
                Some("Great note about spawn_blocking"),
                Some("later"),
                None,
                None,
            )
            .unwrap();
        }

        // Podcast show + 2 episodes (with guide, deep read, transcript, zh)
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
                 VALUES ('ep-505', 'show-lex', 'g505', '#505 Older Episode', ?1, 3600, 'https://lex.example/505', 'Old notes')",
                [now_sec - 86_400],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO episodes(id, show_id, guid, title, published, duration, link, notes)
                 VALUES ('ep-506', 'show-lex', 'g506', '#506 Superintelligence with Daniel Kokotajlo', ?1, 13680, 'https://lex.example/506', 'Show notes for 506')",
                [now_sec],
            )
            .unwrap();
            let tr = subcast_core::model::Transcript {
                episode_id: "ep-506".into(),
                source: "youtube".into(),
                language: "en".into(),
                segments: vec![
                    subcast_core::model::Segment {
                        start: 0.0,
                        end: 5.0,
                        text: "Welcome to the podcast about superintelligence.".into(),
                        words: None,
                        speaker: Some("Lex".into()),
                    },
                    subcast_core::model::Segment {
                        start: 162.0,
                        end: 170.0,
                        text: "Let us talk about the swarm attack details.".into(),
                        words: None,
                        speaker: Some("Daniel".into()),
                    },
                ],
            };
            subcast_db::save_transcript(&conn, &tr).unwrap();
            subcast_db::set_blob(
                &conn,
                "ep-506",
                "summary",
                "Key takeaways: AI swarm risk and 2028 inflection point.",
            )
            .unwrap();
            subcast_db::set_blob(
                &conn,
                "ep-506",
                "qiaomu-deep",
                "Detailed Qiaomu deep-read covering misalignment evidence.",
            )
            .unwrap();
            subcast_db::set_blob(
                &conn,
                "ep-506",
                "zh",
                &serde_json::to_string(&vec![
                    Some("欢迎收听关于超级智能的播客。"),
                    Some("我们来聊聊蜂群攻击的细节。"),
                ])
                .unwrap(),
            )
            .unwrap();
        }

        // Local book
        {
            let book_db = state.book_db.lock();
            let book = BookItem {
                id: "book-1".into(),
                file_path: dir.join("sample.epub").to_string_lossy().to_string(),
                file_name: "sample.epub".into(),
                format: "epub".into(),
                file_size: 1024,
                file_hash: "hash1".into(),
                title: "Deep Reading Guide".into(),
                author: "Joe".into(),
                language: "zh".into(),
                cover_path: None,
                status: "reading".into(),
                progress_fraction: 0.42,
                last_cfi: String::new(),
                last_page: 12,
                total_pages: 100,
                current_chapter: "Chapter 1".into(),
                reading_seconds: 600,
                is_starter: false,
                starter_id: None,
                linked_only: false,
                source_tag: "local".into(),
                added_at: now_ms - 10_000,
                last_read_at: now_ms,
                highlight_count: 0,
                description: "Notes on deep reading.".into(),
                tags: "reading".into(),
                publisher: String::new(),
                isbn: String::new(),
                rating: 0.0,
                audio_path: String::new(),
                sync_status: "local".into(),
                remote_path: String::new(),
                meta_updated_at: now_ms,
                serial_meta: None,
            };
            book_db.upsert_book(&book).unwrap();
            book_db
                .add_bookmark(&BookBookmark {
                    id: "bm-1".into(),
                    book_id: "book-1".into(),
                    label: "Opening insight".into(),
                    cfi: "epubcfi(/6/2)".into(),
                    page: 3,
                    fraction: 0.1,
                    chapter: "Chapter 1".into(),
                    created_at: now_ms,
                })
                .unwrap();
        }

        state
    }

    #[test]
    fn mcp_bookmarks_match_readers_and_reject_missing_articles() {
        let tmp = tempfile::tempdir().unwrap();
        let state = seed_test_state(tmp.path());
        assert!(handle_update_article(&state, &json!({"id": "unknown", "is_bookmarked": true})).is_err());
        for on in [true, false] {
            handle_update_article(&state, &json!({"id": "art-2", "is_bookmarked": on})).unwrap();
            assert_eq!(state.rss_read().bookmark_count().unwrap(), i64::from(on));
            handle_update_episode(&state, &json!({"id": "ep-506", "is_favorite": on})).unwrap();
            let page = handle_list_episodes(&state, &json!({"show_id": "show-lex"})).unwrap();
            assert_eq!(page["episodes"][0]["id"], "ep-506");
            assert_eq!(page["episodes"][0]["isFavorite"], on);
            assert_eq!(page["episodes"][1]["isFavorite"], false);
        }
    }

    #[test]
    fn mcp_omnimodal_read_write_and_epub_compilation() {
        let tmp = tempfile::tempdir().unwrap();
        let state = seed_test_state(tmp.path());

        // 1. search_knowledge: publishedAt + recent sort + blob match ('summary'/'qiaomu-deep')
        let sr = execute_capability(
            &state,
            "sip_search_knowledge",
            &json!({ "query": "Lex Fridman", "sort": "recent", "limit": 10 }),
            false,
        )
        .unwrap();
        let hits = sr["hits"].as_array().unwrap();
        assert!(!hits.is_empty());
        assert!(hits[0]["publishedAt"].as_i64().unwrap_or(0) > 0);

        let sr_blob = execute_capability(
            &state,
            "sip_search_knowledge",
            &json!({ "query": "misalignment evidence", "source_types": ["media"], "limit": 5 }),
            false,
        )
        .unwrap();
        assert!(
            sr_blob["hits"]
                .as_array()
                .unwrap()
                .iter()
                .any(|h| h["id"] == "ep-506"),
            "sr_blob was: {sr_blob}"
        );

        // 2. list_shows + list_episodes(show_query=...) + get_episode
        let shows = execute_capability(&state, "sip_list_shows", &json!({ "query": "lex" }), false).unwrap();
        assert_eq!(shows["count"].as_u64(), Some(1));

        let eps = execute_capability(
            &state,
            "sip_list_episodes",
            &json!({ "show_query": "Lex Fridman", "limit": 5 }),
            false,
        )
        .unwrap();
        let ep_arr = eps["episodes"].as_array().unwrap();
        assert_eq!(ep_arr.len(), 2);
        assert_eq!(ep_arr[0]["id"], "ep-506");
        assert_eq!(ep_arr[0]["hasGuide"], true);
        assert_eq!(ep_arr[0]["hasDeepArticle"], true);
        assert!(ep_arr[0]["publishedIso"].is_string());

        let ep_detail = execute_capability(
            &state,
            "sip_get_episode",
            &json!({ "id": "ep-506", "hydrate": false, "include_zh": true }),
            false,
        )
        .unwrap();
        assert!(ep_detail["guide"].as_str().unwrap().contains("2028 inflection"));
        assert!(ep_detail["transcriptChunk"].as_str().unwrap().contains("[02:42] Daniel:"));
        assert!(ep_detail["transcriptChunk"].as_str().unwrap().contains("ZH: 我们来聊聊蜂群攻击的细节。"));

        // 3. Universal sip_get_document across article, episode, and book
        let doc_art = execute_capability(&state, "sip_get_document", &json!({ "id": "art-1", "hydrate": false }), false).unwrap();
        assert_eq!(doc_art["kind"], "article");
        let doc_ep = execute_capability(&state, "sip_get_document", &json!({ "id": "ep-506", "hydrate": false }), false).unwrap();
        assert_eq!(doc_ep["kind"], "episode");
        assert!(doc_ep["contentChunk"].as_str().unwrap().contains("AI Guide"));
        let doc_bk = execute_capability(&state, "sip_get_document", &json!({ "id": "book-1", "hydrate": false }), false).unwrap();
        assert_eq!(doc_bk["kind"], "book");

        // 4. Highlights include doc_note + markdown export + add/update/delete
        let hls = execute_capability(&state, "sip_list_highlights", &json!({ "limit": 10 }), false).unwrap();
        assert!(hls["highlights"]
            .as_array()
            .unwrap()
            .iter()
            .any(|h| h["id"].as_str().unwrap_or("").starts_with("docnote:")));

        let hl_md = execute_capability(&state, "sip_list_highlights", &json!({ "format": "markdown" }), false).unwrap();
        assert!(hl_md["markdown"].as_str().unwrap().contains("spawn_blocking"));

        let added_hl = execute_capability(
            &state,
            "sip_add_highlight",
            &json!({ "quote": "Focus beats speed.", "source_id": "art-1", "source_title": "Agent Swarms Analysis" }),
            true,
        )
        .unwrap();
        let hl_id = added_hl["highlight"]["id"].as_str().unwrap().to_string();
        execute_capability(
            &state,
            "sip_manage_highlight",
            &json!({ "action": "update_note", "id": hl_id, "note": "Updated note" }),
            true,
        )
        .unwrap();
        execute_capability(
            &state,
            "sip_manage_highlight",
            &json!({ "action": "delete", "id": hl_id }),
            true,
        )
        .unwrap();

        // 5. Re-add highlight on art-1 so unsubscribe preserves art-1
        execute_capability(
            &state,
            "sip_add_highlight",
            &json!({ "quote": "Keep this article after unsubscribe.", "source_id": "art-1", "source_title": "Agent Swarms Analysis" }),
            true,
        )
        .unwrap();

        // 6. list_articles + update_article
        let arts = execute_capability(&state, "sip_list_articles", &json!({ "limit": 10 }), false).unwrap();
        assert_eq!(arts["count"].as_u64(), Some(2));
        execute_capability(
            &state,
            "sip_update_article",
            &json!({ "id": "art-2", "is_read": true, "is_bookmarked": true, "labels": ["rust", "mcp"] }),
            true,
        )
        .unwrap();

        // 7. EPUB compilation combining article + episode + add_to_bookshelf
        let epub_dir = tmp.path().join("epub-out");
        let epub_res = execute_capability(
            &state,
            "sip_export_epub",
            &json!({
                "items": [
                    { "id": "art-1", "kind": "article" },
                    { "id": "ep-506", "kind": "episode" }
                ],
                "title": "Sip MCP Digest",
                "fetch_fulltext": false,
                "include_transcript": true,
                "include_highlights": true,
                "add_to_bookshelf": true,
                "output_dir": epub_dir.to_string_lossy(),
            }),
            true,
        )
        .unwrap();
        let epub_path = std::path::PathBuf::from(
            epub_res["path"]
                .as_str()
                .or_else(|| epub_res["filePath"].as_str())
                .unwrap(),
        );
        let bytes = std::fs::read(&epub_path).unwrap();
        assert!(bytes.starts_with(b"PK\x03\x04"));
        let books_after = execute_capability(&state, "sip_list_books", &json!({ "include_weread": false }), false).unwrap();
        assert!(books_after["count"].as_u64().unwrap() >= 2);

        // 8. Export knowledge (highlights_markdown, opml_export, vocab_csv)
        let exp_hl = execute_capability(&state, "sip_export_knowledge", &json!({ "target": "highlights_markdown" }), true).unwrap();
        assert!(exp_hl["markdown"].as_str().unwrap().contains("Keep this article"));
        let exp_opml = execute_capability(&state, "sip_export_knowledge", &json!({ "target": "opml_export" }), true).unwrap();
        assert!(exp_opml["xml"].as_str().unwrap().contains("AI Notes"));

        // 9. Vocab lookup, add, list, rate
        let lk = execute_capability(&state, "sip_lookup_word", &json!({ "word": "serendipity" }), false).unwrap();
        assert!(lk["meaning"].is_string());
        let v_add = execute_capability(
            &state,
            "sip_add_vocab",
            &json!({ "word": "serendipity", "meaning": "机缘巧合" }),
            true,
        )
        .unwrap();
        let v_list = execute_capability(&state, "sip_list_vocab", &json!({ "limit": 20 }), false).unwrap();
        assert!(v_list["count"].as_u64().unwrap() >= 1);
        let vid = v_add["word"]["id"]
            .as_str()
            .or_else(|| v_list["words"][0]["id"].as_str())
            .unwrap()
            .to_string();
        execute_capability(&state, "sip_rate_vocab", &json!({ "id": vid, "grade": 4 }), true).unwrap();
        let exp_csv = execute_capability(&state, "sip_export_knowledge", &json!({ "target": "vocab_csv" }), true).unwrap();
        assert!(exp_csv["csv"].as_str().unwrap().contains("serendipity"));

        // 10. Subscription folders + unsubscribe preserves highlighted article
        execute_capability(&state, "sip_manage_subscription", &json!({ "action": "create_folder", "folder": "Research" }), true).unwrap();
        execute_capability(&state, "sip_manage_subscription", &json!({ "action": "rename_folder", "folder": "Research", "new_name": "DeepTech" }), true).unwrap();
        execute_capability(&state, "sip_unsubscribe", &json!({ "id": "feed-ai" }), true).unwrap();
        assert!(state.rss_read().get_article("art-1").unwrap().is_some());
        execute_capability(&state, "sip_manage_subscription", &json!({ "action": "delete_folder", "folder": "DeepTech" }), true).unwrap();

        // 11. Read-only token rejects write capability
        let ro_err = execute_capability(&state, "sip_export_epub", &json!({ "article_ids": ["art-1"] }), false)
            .unwrap_err()
            .to_string();
        assert!(ro_err.contains("MCP_WRITE_FORBIDDEN"));
    }

    #[test]
    fn spawn_blocking_prevents_nested_tokio_runtime_panic() {
        let tmp = tempfile::tempdir().unwrap();
        let state = Arc::new(make_test_state(tmp.path()));
        let st_clone = Arc::clone(&state);
        let res = state.rt.block_on(async move {
            tokio::task::spawn_blocking(move || {
                execute_capability(&st_clone, "sip_lookup_word", &json!({ "word": "serendipity" }), false)
            })
            .await
            .unwrap()
        });
        assert!(res.is_ok());
    }

    #[test]
    fn mcp_manage_highlight_exposes_update_color_schema_and_rejects_invalid_colors() {
        let tools = crate::capabilities::mcp_tools_schema(true);
        let manage = tools
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["name"] == "sip_manage_highlight")
            .expect("sip_manage_highlight in write schema");
        let actions = manage["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .unwrap();
        assert!(actions.iter().any(|v| v == "update_color"));
        assert!(manage["inputSchema"]["properties"]["color"].is_object());
        assert!(manage["description"].as_str().unwrap().contains("color"));

        let tmp = tempfile::tempdir().unwrap();
        let state = Arc::new(make_test_state(tmp.path()));
        let added = execute_capability(
            &state,
            "sip_add_highlight",
            &json!({ "quote": "Schema color test", "color": "sky" }),
            true,
        )
        .unwrap();
        let hl_id = added["highlight"]["id"].as_str().unwrap().to_string();

        // Missing, empty, non-string, and misspelled colors must all be rejected without coercing to amber
        for bad_args in [
            json!({ "action": "update_color", "id": hl_id }),
            json!({ "action": "update_color", "id": hl_id, "color": "" }),
            json!({ "action": "update_color", "id": hl_id, "color": 123 }),
            json!({ "action": "update_color", "id": hl_id, "color": "bleu" }),
        ] {
            assert!(
                execute_capability(&state, "sip_manage_highlight", &bad_args, true).is_err(),
                "expected error for {bad_args}"
            );
            assert_eq!(
                state.rss_db.lock().get_highlight(&hl_id).unwrap().unwrap().color,
                "sky"
            );
        }

        // Valid color & alias succeed
        let ok = execute_capability(
            &state,
            "sip_manage_highlight",
            &json!({ "action": "update_color", "id": hl_id, "color": "green" }),
            true,
        )
        .unwrap();
        assert_eq!(ok["color"], "emerald");
        assert_eq!(
            state.rss_db.lock().get_highlight(&hl_id).unwrap().unwrap().color,
            "emerald"
        );
    }
}
