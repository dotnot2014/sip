/**
 * [INPUT]: 内嵌压缩 SQLite 英文词典 (en.sqlite.gz)。depends on subcast_core::{vocab, settings, ops, llm, ctx::NoopSink}, state::SipState, rss_db::HighlightItem, flate2, rusqlite
 * [OUTPUT]: 按扩展划线标识复用保存回执。按网址筛选后返回本页最近 80 条。exports unified Highlights CRUD, and SubCast Vocab lookup/SRS review/Anki export handlers
 * [POS]: Knowledge studio backend unifying RSS article highlights, SubCast media quotes, and spaced-repetition vocabulary
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::HighlightItem;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use flate2::read::GzDecoder;
use parking_lot::Mutex;
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{json, Value};
use std::io::Read;
use std::path::Path;
use std::sync::OnceLock;
use subcast_core::{ctx::NoopSink, llm, ops, settings, vocab};

pub fn list_highlights(
    state: &SipState,
    kind: Option<&str>,
    query: Option<&str>,
) -> Result<Value> {
    let db = state.rss_read();
    let mut items = if kind == Some("doc_note") {
        Vec::new()
    } else {
        db.list_highlights(kind, query)?
    };
    let mut doc_notes = db.list_article_doc_notes_as_highlights(kind, query, 200)?;
    items.append(&mut doc_notes);
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(json!({ "highlights": items }))
}

pub fn add_highlight(state: &SipState, payload: &Value) -> Result<Value> {
    let quote_orig = payload
        .get("quoteOrig")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let quote_zh = payload
        .get("quoteZh")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if quote_orig.is_empty() && quote_zh.is_empty() {
        return Err(anyhow!("请输入或选择要摘录的金句内容"));
    }
    let now = chrono::Utc::now().timestamp_millis();
    let id = format!(
        "hl:{}:{}",
        now,
        crate::rss_api::sha256_short(&format!("{quote_orig}|{quote_zh}|{now}|{}", payload.get("externalId").and_then(Value::as_str).unwrap_or("")))
    );
    let raw_color = payload
        .get("color")
        .and_then(Value::as_str)
        .unwrap_or("");
    let raw_note = payload
        .get("note")
        .and_then(Value::as_str)
        .unwrap_or("");
    let (norm_color, clean_note) = crate::rss_db::clean_highlight_color_and_note(raw_color, raw_note);
    let color = norm_color.to_string();
    let tags: Vec<String> = payload
        .get("tags")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().trim_start_matches('#').to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let anchor_json = payload
        .get("anchorJson")
        .and_then(Value::as_str)
        .unwrap_or("{}")
        .to_string();
    let position_order = payload
        .get("positionOrder")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let external_id = payload
        .get("externalId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let mut item = HighlightItem {
        id,
        source_kind: payload
            .get("sourceKind")
            .and_then(Value::as_str)
            .unwrap_or("article")
            .to_string(),
        source_id: payload
            .get("sourceId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        source_title: payload
            .get("sourceTitle")
            .and_then(Value::as_str)
            .unwrap_or("未命名来源")
            .to_string(),
        source_author: payload
            .get("sourceAuthor")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        source_url: payload
            .get("sourceUrl")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        quote_orig,
        quote_zh,
        note: clean_note,
        time_label: payload
            .get("timeLabel")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        timestamp_sec: payload.get("timestampSec").and_then(Value::as_f64),
        created_at: now,
        color,
        tags,
        anchor_json,
        position_order,
        external_id,
        color_updated_at: 0,
    };
    {
        let db = state.rss_db.lock();
        if let Some(saved) = crate::browser_reading::link_and_find_duplicate(&db, &mut item)? {
            return Ok(json!({ "highlight": saved, "deduplicated": true }));
        }
        db.insert_highlight(&item)?;
    }
    if item.source_kind == "book" {
        let db = state.book_db.lock();
        let _ = db.clear_tombstone("highlight", &item.id);
        db.mark_sync_dirty();
    }
    if !item.source_id.is_empty() {
        let _ = crate::obsidian_source::writeback_article_to_obsidian(state, &item.source_id);
    }
    Ok(json!({ "highlight": item }))
}

pub fn update_highlight_note(state: &SipState, id: &str, note: &str) -> Result<Value> {
    let trimmed = note.trim();
    if let Some(article_id) = id.strip_prefix("docnote:") {
        state.rss_db.lock().upsert_article_meta(
            article_id,
            None,
            None,
            Some(trimmed),
            None,
            None,
            None,
        )?;
        state.update_preview_article_meta(article_id, None, Some(trimmed), None);
        if !article_id.is_empty() {
            let _ = crate::obsidian_source::writeback_article_to_obsidian(state, article_id);
        }
        return Ok(json!({ "ok": true }));
    }
    let existing = state.rss_db.lock().get_highlight(id)?;
    if existing.as_ref().is_some_and(|h| h.source_kind == "weread") {
        return Err(anyhow!("微信读书同步划线为只读，不支持编辑想法"));
    }
    let source_id = existing.as_ref().map(|h| h.source_id.clone()).unwrap_or_default();
    state.rss_db.lock().update_highlight_note(id, trimmed)?;
    if existing.as_ref().is_some_and(|h| h.source_kind == "book") {
        state.book_db.lock().mark_sync_dirty();
    }
    if !source_id.is_empty() {
        let _ = crate::obsidian_source::writeback_article_to_obsidian(state, &source_id);
    }
    Ok(json!({ "ok": true }))
}

pub fn update_highlight_color(state: &SipState, id: &str, color: &str) -> Result<Value> {
    if id.starts_with("docnote:") {
        return Err(anyhow!("整篇笔记不支持更改划线颜色"));
    }
    let existing = state
        .rss_db
        .lock()
        .get_highlight(id)?
        .ok_or_else(|| anyhow!("未找到划线: {id}"))?;
    if existing.source_kind == "weread" {
        return Err(anyhow!("微信读书同步划线为只读，不支持更改颜色"));
    }
    let norm_color = state.rss_db.lock().update_highlight_color(id, color)?;
    if existing.source_kind == "book" {
        state.book_db.lock().mark_sync_dirty();
    }
    if !existing.source_id.is_empty() {
        let _ = crate::obsidian_source::writeback_article_to_obsidian(state, &existing.source_id);
    }
    Ok(json!({ "ok": true, "color": norm_color }))
}

pub fn list_highlights_by_url(state: &SipState, raw_url: &str) -> Result<Vec<HighlightItem>> {
    // 知识本按全库时间分页。网页先核对来源，再取该页最新的划线。
    let db = state.rss_read();
    let ids = crate::browser_reading::page_highlight_ids(&db, raw_url, 80)?;
    let mut items = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(item) = db.get_highlight(&id)? {
            items.push(item);
        }
    }
    Ok(items)
}

pub(crate) fn normalize_match_url(raw: &str) -> String {
    let without_hash = raw.trim().split('#').next().unwrap_or("").trim();
    if without_hash.is_empty() {
        return String::new();
    }
    let lower = if let Some(rest_idx) = without_hash.find("://") {
        let scheme = without_hash[..rest_idx].to_ascii_lowercase();
        let after = &without_hash[rest_idx + 3..];
        let (host, path_q) = match after.find(['/', '?']) {
            Some(i) => (&after[..i], &after[i..]),
            None => (after, ""),
        };
        format!("{scheme}://{}{path_q}", host.to_ascii_lowercase())
    } else {
        without_hash.to_string()
    };
    let (base, query) = match lower.find('?') {
        Some(i) => (&lower[..i], &lower[i..]),
        None => (lower.as_str(), ""),
    };
    let trimmed_base = if base.ends_with('/') && base.matches('/').count() > 2 {
        base.trim_end_matches('/')
    } else {
        base
    };
    format!("{trimmed_base}{query}")
}

pub fn delete_highlight(state: &SipState, id: &str) -> Result<Value> {
    if let Some(article_id) = id.strip_prefix("docnote:") {
        state.rss_db.lock().upsert_article_meta(
            article_id,
            None,
            None,
            Some(""),
            None,
            None,
            None,
        )?;
        state.update_preview_article_meta(article_id, None, Some(""), None);
        if !article_id.is_empty() {
            let _ = crate::obsidian_source::writeback_article_to_obsidian(state, article_id);
        }
        return Ok(json!({ "ok": true }));
    }
    let existing = state.rss_db.lock().get_highlight(id)?;
    if existing.as_ref().is_some_and(|h| h.source_kind == "weread") {
        return Err(anyhow!("微信读书同步划线为只读，不支持删除"));
    }
    let source_id = existing.as_ref().map(|h| h.source_id.clone()).unwrap_or_default();
    state.rss_db.lock().delete_highlight(id)?;
    if let Some(ref hl) = existing {
        if hl.source_kind == "book" {
            let db = state.book_db.lock();
            let book_hash = db
                .get_book(&hl.source_id)
                .ok()
                .flatten()
                .map(|b| b.file_hash)
                .unwrap_or_default();
            if !book_hash.is_empty() {
                let _ = db.record_tombstone(
                    "highlight",
                    id,
                    &book_hash,
                    chrono::Utc::now().timestamp_millis(),
                );
            }
            db.mark_sync_dirty();
        }
    }
    if !source_id.is_empty() {
        let _ = crate::obsidian_source::writeback_article_to_obsidian(state, &source_id);
    }
    Ok(json!({ "ok": true }))
}

pub fn export_highlights_markdown(state: &SipState) -> Result<Value> {
    let (mut items, mut doc_notes) = {
        let db = state.rss_db.lock();
        (
            db.list_highlights(None, None)?,
            db.list_article_doc_notes_as_highlights(None, None, 500)?,
        )
    };
    items.append(&mut doc_notes);
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let mut md = String::from("# Sip · 细品笔记库\n\n");
    for h in items {
        let is_doc_note = h.id.starts_with("docnote:");
        md.push_str(&format!("## {}\n", h.source_title));
        if !h.source_author.is_empty() {
            md.push_str(&format!("- 来源：{}\n", h.source_author));
        }
        if !h.tags.is_empty() {
            let tag_line = h
                .tags
                .iter()
                .map(|t| format!("#{t}"))
                .collect::<Vec<_>>()
                .join(" ");
            md.push_str(&format!("- 标签：{tag_line}\n"));
        }
        if !h.time_label.is_empty() {
            md.push_str(&format!("- 时间点：`{}`\n", h.time_label));
        }
        if !h.source_url.is_empty() {
            md.push_str(&format!("- 链接：{}\n", h.source_url));
        }
        md.push('\n');
        if is_doc_note && h.quote_orig.is_empty() {
            md.push_str("### 整篇笔记\n\n");
            if !h.note.trim().is_empty() {
                md.push_str(&format!("{}\n", h.note.trim()));
            }
        } else {
            if !h.quote_orig.is_empty() {
                md.push_str(&format!("> {}\n", h.quote_orig.replace('\n', "\n> ")));
            }
            if !h.quote_zh.is_empty() {
                md.push_str(&format!(">\n> {}\n", h.quote_zh.replace('\n', "\n> ")));
            }
            let (_, clean_note) = crate::rss_db::clean_highlight_color_and_note(&h.color, &h.note);
            if !clean_note.is_empty() {
                md.push_str(&format!("\n**思考笔记**：{}\n", clean_note));
            }
        }
        md.push_str("\n---\n\n");
    }
    Ok(json!({ "markdown": md }))
}

// ── SubCast Vocab & Spaced Repetition Flashcards ─────────────────────────────

pub fn get_vocab_book(state: &SipState) -> Result<Value> {
    let book = vocab::load_book(&state.subcast)?;
    let now = chrono::Utc::now().timestamp_millis();
    let due = vocab::review_queue(&book, 20, now);
    let mut words: Vec<vocab::Word> = book.words.values().cloned().collect();
    words.sort_by(|a, b| b.added.cmp(&a.added));
    let mastered = words.iter().filter(|w| vocab::is_mastered(w)).count();
    let today = vocab::today_str();
    let today_reviewed = book.log.get(&today).map(|l| l.r).unwrap_or(0);

    Ok(json!({
        "words": words,
        "due": due,
        "stats": {
            "total": words.len(),
            "dueCount": due.len(),
            "masteredCount": mastered,
            "todayReviewed": today_reviewed,
        }
    }))
}

const DICT_SQLITE_GZ: &[u8] = include_bytes!("../assets/dict/en.sqlite.gz");
const DICT_SQLITE_NAME: &str = "sip-english-dict-v1.sqlite";

fn open_sqlite_dict_at(data_dir: &Path) -> Option<Mutex<Connection>> {
    let path = data_dir.join(DICT_SQLITE_NAME);
    if !path.is_file() || path.metadata().is_ok_and(|m| m.len() < 100_000) {
        let mut dec = GzDecoder::new(DICT_SQLITE_GZ);
        let mut raw = Vec::with_capacity(4_100_000);
        dec.read_to_end(&mut raw).ok()?;
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        std::fs::write(&tmp, &raw).ok()?;
        std::fs::rename(&tmp, &path).ok()?;
    }
    let conn = Connection::open_with_flags(
        &path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.pragma_update(None, "mmap_size", 16_777_216_i64);
    let _ = conn.pragma_update(None, "query_only", "ON");
    Some(Mutex::new(conn))
}

pub(crate) fn sqlite_dict(data_dir: &Path) -> Option<&'static Mutex<Connection>> {
    static SQLITE_DICT: OnceLock<Mutex<Connection>> = OnceLock::new();
    if let Some(conn) = SQLITE_DICT.get() {
        return Some(conn);
    }
    let conn = open_sqlite_dict_at(data_dir)?;
    Some(SQLITE_DICT.get_or_init(|| conn))
}

fn normalize_lookup_token(token: &str) -> String {
    let mut w = token
        .to_lowercase()
        .replace(['’', '‘'], "'")
        .trim_matches('\'')
        .to_string();
    if let Some(base) = w.strip_suffix("'s") {
        w = base.to_string();
    }
    w
}

pub(crate) fn lookup_sqlite_conn(conn: &Connection, token: &str) -> Option<vocab::DictEntry> {
    let w = normalize_lookup_token(token);
    if w.is_empty() {
        return None;
    }
    let query_word = |lemma: &str| -> Option<vocab::DictEntry> {
        let mut stmt = conn
            .prepare_cached("SELECT ipa, m, t, r FROM words WHERE w = ?1 LIMIT 1")
            .ok()?;
        stmt.query_row(params![lemma], |row| {
            let tags: u32 = row.get(2)?;
            Ok(vocab::DictEntry {
                lemma: lemma.to_string(),
                ipa: row.get(0)?,
                meaning: row.get(1)?,
                tags,
                tag_label: vocab::tag_label(tags).to_string(),
                rank: row.get(3)?,
            })
        })
        .ok()
    };
    if let Some(entry) = query_word(&w) {
        return Some(entry);
    }
    let base: String = conn
        .prepare_cached("SELECT w FROM forms WHERE f = ?1 LIMIT 1")
        .ok()?
        .query_row(params![w], |row| row.get(0))
        .ok()?;
    query_word(&base)
}

pub(crate) fn lookup_local_dict(state: &SipState, token: &str) -> Option<vocab::DictEntry> {
    static CUSTOM_DICT: OnceLock<Option<vocab::Dict>> = OnceLock::new();
    let custom = CUSTOM_DICT.get_or_init(|| {
        vocab::Dict::find_path(&state.subcast.data, None)
            .and_then(|path| vocab::Dict::load(&path).ok())
    });
    if let Some(dict) = custom {
        return dict.lookup(token);
    }
    let conn = sqlite_dict(&state.data_dir)?;
    let guard = conn.lock();
    lookup_sqlite_conn(&guard, token)
}

pub async fn lookup_vocab_word(
    state: &SipState,
    token: &str,
    context: Option<&str>,
) -> Result<Value> {
    let clean = token.trim();
    if clean.is_empty() {
        return Err(anyhow!("请输入要查询的英文单词或短语"));
    }
    if let Some(entry) = lookup_local_dict(state, clean) {
        return Ok(json!({
            "word": entry.lemma,
            "ipa": entry.ipa,
            "meaning": entry.meaning,
            "tag": entry.tag_label,
            "source": "dict",
        }));
    }
    // Fallback to configured LLM for contextual Chinese definition
    let resolved = settings::resolve_chat_provider(&state.subcast, None, None)?;
    if !settings::provider_ready(&resolved) {
        return Ok(json!({
            "word": clean,
            "ipa": "",
            "meaning": "本地词典未收录；配置 AI 模型后可自动生成语境释义，也可手动填写释义加入生词本。",
            "tag": "",
            "source": "manual",
        }));
    }
    let ctx_str = context.unwrap_or("").trim();
    let prompt = format!(
        "请用简洁中文解释英文词/短语「{clean}」。{}\n只返回 JSON：{{\"ipa\":\"音标\",\"meaning\":\"简洁中文释义\",\"tag\":\"分类标签\"}}",
        if ctx_str.is_empty() {
            String::new()
        } else {
            format!("语境句子：{ctx_str}")
        }
    );
    let sink = NoopSink;
    let req_id = format!("vocab-lookup:{}", chrono::Utc::now().timestamp_millis());
    let answer = ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        "你是专业双语词典助手，只输出紧凑 JSON。",
        &[llm::Message {
            role: "user".to_string(),
            content: prompt,
        }],
        Some(256),
        Some(true),
        Some(true),
        &sink,
    )
    .await?;

    let parsed: Value = serde_json::from_str(answer.trim()).unwrap_or_else(|_| {
        json!({ "ipa": "", "meaning": answer.trim(), "tag": "AI" })
    });
    Ok(json!({
        "word": clean,
        "ipa": parsed.get("ipa").and_then(Value::as_str).unwrap_or(""),
        "meaning": parsed.get("meaning").and_then(Value::as_str).unwrap_or(answer.trim()),
        "tag": parsed.get("tag").and_then(Value::as_str).unwrap_or(""),
        "source": "ai",
    }))
}

pub fn add_vocab_word(state: &SipState, payload: &Value) -> Result<Value> {
    let raw_word = payload
        .get("word")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if raw_word.is_empty() {
        return Err(anyhow!("单词不能为空"));
    }
    let preserve_surface = payload
        .get("preserveSurface")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let surface_param = payload
        .get("surface")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let dict_hit = if !preserve_surface && !raw_word.contains(char::is_whitespace) {
        lookup_local_dict(state, &raw_word)
    } else {
        None
    };
    let canonical_word = dict_hit
        .as_ref()
        .map(|d| d.lemma.clone())
        .filter(|l| !l.trim().is_empty())
        .unwrap_or_else(|| raw_word.clone());

    let ipa = payload
        .get("ipa")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| dict_hit.as_ref().map(|d| d.ipa.clone()).filter(|s| !s.is_empty()))
        .unwrap_or_default();
    let meaning = payload
        .get("meaning")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| dict_hit.as_ref().map(|d| d.meaning.clone()).filter(|s| !s.is_empty()))
        .unwrap_or_default();
    let tag = payload
        .get("tag")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| dict_hit.as_ref().map(|d| d.tag_label.clone()).filter(|s| !s.is_empty()))
        .unwrap_or_default();

    let sentence = payload
        .get("sentence")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let sentence_zh = payload
        .get("sentenceZh")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let episode_id = payload
        .get("episodeId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let episode_title = payload
        .get("episodeTitle")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let show_title = payload
        .get("showTitle")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let source_url = payload
        .get("sourceUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let start = payload.get("start").and_then(Value::as_f64).unwrap_or(0.0);
    let end = payload.get("end").and_then(Value::as_f64).unwrap_or(0.0);
    let explicit_familiarity = payload
        .get("familiarity")
        .and_then(Value::as_u64)
        .map(|n| n.clamp(1, 5) as u8);
    let source_kind = payload
        .get("sourceKind")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            vocab::infer_source_kind(&episode_id, show_title.as_deref(), source_url.as_deref())
        });

    let thumbnail = payload
        .get("thumbnail")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| s.starts_with("data:image/") && s.len() <= 65_536)
        .map(String::from);

    let now = chrono::Utc::now().timestamp_millis();
    let id = format!(
        "w:{}",
        crate::rss_api::sha256_short(&format!("{}|{now}", canonical_word.to_lowercase()))
    );
    let ctx_entry = (!sentence.is_empty()).then(|| vocab::WordContext {
        sentence: sentence.clone(),
        sentence_zh: sentence_zh.clone(),
        source_kind: source_kind.clone(),
        episode_id: episode_id.clone(),
        episode_title: episode_title.clone(),
        show_title: show_title.clone(),
        source_url: source_url.clone(),
        start,
        end,
        added: now,
        thumbnail,
    });

    let mut new_word = vocab::Word {
        id: id.clone(),
        word: canonical_word.clone(),
        ipa: ipa.clone(),
        meaning: meaning.clone(),
        ctx: payload
            .get("ctx")
            .and_then(Value::as_str)
            .map(String::from),
        tag: tag.clone(),
        sentence: sentence.clone(),
        sentence_zh: sentence_zh.clone(),
        episode_id: episode_id.clone(),
        episode_title: episode_title.clone(),
        show_title: show_title.clone(),
        start,
        end,
        added: now,
        card: vocab::create_empty_card(now),
        contexts: ctx_entry.clone().into_iter().collect(),
        source_url: source_url.clone(),
        forms: Vec::new(),
        familiarity: explicit_familiarity.unwrap_or(0),
    };
    vocab::record_form(&mut new_word, &raw_word);
    if let Some(ref s) = surface_param {
        vocab::record_form(&mut new_word, s);
    }

    let mut saved_id = new_word.id.clone();
    let canonical_lower = canonical_word.trim().to_ascii_lowercase();
    let raw_lower = raw_word.trim().to_ascii_lowercase();
    vocab::mutate_book(&state.subcast, |book| {
        if let Some((_, existing)) = book.words.iter_mut().find(|(_, w)| {
            w.word.eq_ignore_ascii_case(&canonical_word)
                || w.word.eq_ignore_ascii_case(&raw_word)
                || w.forms.iter().any(|f| f.eq_ignore_ascii_case(&canonical_word) || f.eq_ignore_ascii_case(&raw_word))
        }) {
            saved_id = existing.id.clone();
            if existing.ipa.trim().is_empty() && !ipa.is_empty() {
                existing.ipa = ipa.clone();
            }
            if !meaning.is_empty() && (existing.meaning.trim().is_empty() || existing.meaning == "待补充释义") {
                existing.meaning = meaning.clone();
            } else if !meaning.is_empty() && payload.get("overwriteMeaning").and_then(Value::as_bool) == Some(true) {
                existing.meaning = meaning.clone();
            }
            if existing.tag.trim().is_empty() && !tag.is_empty() {
                existing.tag = tag.clone();
            }
            if let Some(c) = ctx_entry.clone() {
                vocab::append_context(existing, c);
            } else if existing.source_url.is_none() && source_url.is_some() {
                existing.source_url = source_url.clone();
            }
            vocab::record_form(existing, &raw_word);
            if let Some(ref s) = surface_param {
                vocab::record_form(existing, s);
            }
            if let Some(level) = explicit_familiarity {
                existing.familiarity = level;
            }
        } else {
            book.words.insert(new_word.id.clone(), new_word.clone());
        }
        Ok(())
    })?;
    {
        let rss = state.rss_db.lock();
        let _ = rss.clear_sync_tombstone("vocab", &saved_id);
        let _ = rss.clear_sync_tombstone("vocab", &canonical_lower);
        let _ = rss.clear_sync_tombstone("vocab", &raw_lower);
    }

    get_vocab_book(state)
}

pub fn update_vocab_familiarity(state: &SipState, id: &str, level: u8) -> Result<Value> {
    let clamped = level.clamp(1, 5);
    let needle = id.trim();
    if needle.is_empty() {
        return Err(anyhow!("缺少单词 id"));
    }
    let updated = vocab::mutate_book(&state.subcast, |book| {
        let w = book
            .words
            .values_mut()
            .find(|w| w.id == needle || w.word.eq_ignore_ascii_case(needle))
            .ok_or_else(|| anyhow!("生词本里没有：{needle}"))?;
        w.familiarity = clamped;
        Ok(w.clone())
    })?;
    let book = get_vocab_book(state)?;
    Ok(json!({
        "updated": updated,
        "book": book,
    }))
}

pub fn get_vocab_highlight_index(state: &SipState, include_mastered: bool) -> Result<Value> {
    let book = vocab::load_book(&state.subcast)?;
    let now = chrono::Utc::now().timestamp_millis();
    let known_words = state.rss_read().list_known_words().unwrap_or_default();
    let mut all_words: Vec<vocab::Word> = book.words.values().cloned().collect();
    all_words.sort_by(|a, b| a.word.to_ascii_lowercase().cmp(&b.word.to_ascii_lowercase()));

    let mastered_count = all_words.iter().filter(|w| vocab::is_mastered(w)).count();
    let due_count = vocab::review_queue(&book, 20, now).len();
    let today = vocab::today_str();
    let today_reviewed = book.log.get(&today).map(|l| l.r).unwrap_or(0);

    let mut items = Vec::new();
    let mut sig_buf = String::new();
    for w in &all_words {
        let mastered = vocab::is_mastered(w);
        if mastered && !include_mastered {
            continue;
        }
        let mastery = vocab::mastery_level(w);
        let due = vocab::is_due(w, now);
        let contexts_count = if w.contexts.is_empty() {
            usize::from(!w.sentence.trim().is_empty())
        } else {
            w.contexts.len()
        };
        sig_buf.push_str(&format!(
            "{}|{}|{}|{}|{}\n",
            w.id,
            w.word,
            mastery,
            contexts_count,
            w.forms.join(",")
        ));
        items.push(json!({
            "id": w.id,
            "word": w.word,
            "forms": w.forms,
            "ipa": w.ipa,
            "meaning": w.meaning,
            "tag": w.tag,
            "mastery": mastery,
            "familiarity": w.familiarity,
            "mastered": mastered,
            "due": due,
            "contextsCount": contexts_count,
            "sentence": w.sentence,
            "sourceUrl": w.source_url,
        }));
    }
    let version = crate::rss_api::sha256_short(&format!("{sig_buf}|{}", known_words.len()));
    Ok(json!({
        "ok": true,
        "version": version,
        "items": items,
        "knownCount": known_words.len(),
        "stats": {
            "total": all_words.len(),
            "dueCount": due_count,
            "masteredCount": mastered_count,
            "todayReviewed": today_reviewed,
        }
    }))
}

pub fn rate_vocab_word(state: &SipState, id: &str, grade: u8) -> Result<Value> {
    let now = chrono::Utc::now().timestamp_millis();
    let updated = vocab::rate_word(&state.subcast, id, grade.clamp(1, 4), now)?;
    let book = get_vocab_book(state)?;
    Ok(json!({
        "updated": updated,
        "book": book,
    }))
}

pub fn delete_vocab_word(state: &SipState, id: &str) -> Result<Value> {
    let mut removed_keys: Vec<String> = vec![id.to_string()];
    vocab::mutate_book(&state.subcast, |book| {
        for (k, w) in book.words.iter() {
            if k == id || w.id == id {
                removed_keys.push(k.clone());
                removed_keys.push(w.id.clone());
                removed_keys.push(w.word.trim().to_ascii_lowercase());
            }
        }
        book.words.retain(|k, w| k != id && w.id != id);
        Ok(())
    })?;
    let now = chrono::Utc::now().timestamp_millis();
    {
        let rss = state.rss_db.lock();
        for k in removed_keys {
            let _ = rss.record_sync_tombstone("vocab", &k, now);
        }
    }
    get_vocab_book(state)
}

pub async fn export_vocab_anki(state: &SipState) -> Result<Value> {
    let dir = dirs::download_dir().unwrap_or_else(|| state.data_dir.clone());
    let path = dir.join("Sip-Vocab.apkg");
    let count = vocab::export_anki_from_book(&state.subcast, &path, "Sip · 细品生词本", "SipVocab", false).await?;
    Ok(json!({
        "count": count,
        "path": path.to_string_lossy(),
    }))
}

pub fn export_vocab_csv(state: &SipState) -> Result<Value> {
    let book = vocab::load_book(&state.subcast)?;
    let mut words: Vec<vocab::Word> = book.words.values().cloned().collect();
    words.sort_by(|a, b| b.added.cmp(&a.added));
    let csv = vocab::to_csv(&words);
    Ok(json!({ "csv": csv, "count": words.len() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_dict_lookup_and_forms_are_fast() {
        let tmp = tempfile::tempdir().unwrap();
        let mtx = open_sqlite_dict_at(tmp.path()).expect("sqlite dict should open");
        let conn = mtx.lock();
        let direct = lookup_sqlite_conn(&conn, "Serendipity").expect("serendipity");
        assert_eq!(direct.lemma, "serendipity");
        assert!(!direct.meaning.is_empty());

        let inflected = lookup_sqlite_conn(&conn, "running").expect("form lookup");
        assert!(!inflected.lemma.is_empty());

        let t0 = std::time::Instant::now();
        for _ in 0..1000 {
            let _ = lookup_sqlite_conn(&conn, "serendipity");
        }
        let elapsed = t0.elapsed();
        assert!(elapsed.as_millis() < 200, "1000 lookups took {:?}", elapsed);
    }

    #[test]
    fn update_highlight_color_enforces_guards_marks_book_dirty_and_writes_obsidian() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(&tmp.path().join("data"));

        assert!(update_highlight_color(&state, "docnote:art-1", "sky").is_err());

        let weread_hl = HighlightItem {
            id: "hl-wr-1".into(),
            source_kind: "weread".into(),
            source_id: "book-1".into(),
            source_title: "Book".into(),
            source_author: "Author".into(),
            source_url: String::new(),
            quote_orig: "WeRead quote".into(),
            quote_zh: String::new(),
            note: "WeRead note".into(),
            time_label: String::new(),
            timestamp_sec: None,
            created_at: 1000,
            color: "amber".into(),
            tags: Vec::new(),
            anchor_json: String::new(),
            position_order: 0.0,
            external_id: String::new(),
            color_updated_at: 0,
        };
        state.rss_db.lock().insert_highlight(&weread_hl)?;
        assert!(update_highlight_color(&state, &weread_hl.id, "rose").is_err());
        assert!(delete_highlight(&state, &weread_hl.id).is_err());
        assert!(state.rss_db.lock().get_highlight(&weread_hl.id)?.is_some());
        assert_eq!(
            state.rss_db.lock().get_highlight(&weread_hl.id)?.unwrap().color,
            "amber"
        );

        let book_hl = HighlightItem {
            id: "hl-book-1".into(),
            source_kind: "book".into(),
            source_id: "book-1".into(),
            source_title: "Book".into(),
            source_author: "Author".into(),
            source_url: String::new(),
            quote_orig: "Book quote".into(),
            quote_zh: String::new(),
            note: "Book thought".into(),
            time_label: String::new(),
            timestamp_sec: None,
            created_at: 1001,
            color: "amber".into(),
            tags: Vec::new(),
            anchor_json: String::new(),
            position_order: 0.0,
            external_id: String::new(),
            color_updated_at: 0,
        };
        state.rss_db.lock().insert_highlight(&book_hl)?;
        state.book_db.lock().clear_sync_dirty();
        assert_eq!(state.book_db.lock().sync_dirty_at(), 0);

        let res = update_highlight_color(&state, &book_hl.id, "blue")?;
        assert_eq!(res["ok"], true);
        assert_eq!(res["color"], "sky");
        assert!(state.book_db.lock().sync_dirty_at() > 0);
        let updated_book = state.rss_db.lock().get_highlight(&book_hl.id)?.unwrap();
        assert_eq!(updated_book.color, "sky");
        assert_eq!(updated_book.note, "Book thought");

        let vault = tmp.path().join("vault");
        std::fs::create_dir_all(&vault)?;
        let md_path = vault.join("note.md");
        std::fs::write(&md_path, "---\ntitle: Vault Note\n---\n\nHello Obsidian quote.\n")?;
        let folder = vault.to_str().unwrap();
        let src = state.rss_db.lock().upsert_obsidian_source(
            "Vault",
            folder,
            folder,
            false,
            "managed_block",
        )?;
        let art_id = crate::obsidian_source::index_single_markdown_file(&state, &src, &md_path)?
            .expect("indexed markdown");
        let added = add_highlight(
            &state,
            &json!({
                "sourceKind": "obsidian",
                "sourceId": art_id,
                "sourceTitle": "Vault Note",
                "quoteOrig": "Hello Obsidian quote.",
                "note": "Keep note",
                "color": "amber",
            }),
        )?;
        let obs_hl_id = added["highlight"]["id"].as_str().unwrap().to_string();
        let res2 = update_highlight_color(&state, &obs_hl_id, "emerald")?;
        assert_eq!(res2["color"], "emerald");
        let content = std::fs::read_to_string(&md_path)?;
        assert!(
            content.contains(&format!("sip-id:{obs_hl_id} color:emerald")),
            "expected emerald color in obsidian managed block, got:\n{content}"
        );

        // Local book highlight and docnote: remain deletable
        assert!(delete_highlight(&state, &book_hl.id).is_ok());
        assert!(state.rss_db.lock().get_highlight(&book_hl.id)?.is_none());
        assert!(delete_highlight(&state, &format!("docnote:{art_id}")).is_ok());
        Ok(())
    }
}
