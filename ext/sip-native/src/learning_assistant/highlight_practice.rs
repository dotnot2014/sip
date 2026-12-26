//! [INPUT]: 本地划线、原文索引、阅读画像与下一步反馈。
//! [OUTPUT]: 按编号练习与抽题共用原句、提示和批注。历史消息按划线编号重查回跳目标。
//! [POS]: 指定划线跳过抽题排序。编号无效时返回空题。不改变日常建议和复习日期。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    AssistantNextStep, NEXT_STEP_STATE, Ranking, days_elapsed, load_next_step_state, non_empty,
    recency, web_url,
};
use crate::{
    book_db::BookItem, reading_preferences::normalize_ts_ms, reading_profile::ReadingProfile,
    rss_db::HighlightItem, state::SipState,
};
use anyhow::Result;
use serde_json::{Value, json};
use std::collections::HashMap;

const MIN_QUOTE_CHARS: usize = 16;
const BATCH: i64 = 120;

pub(super) enum Review<'a> {
    Daily(&'a [BookItem]),
    Practice,
}

fn highlight_target(
    highlight: &HighlightItem,
    has_article: bool,
    book_exists: bool,
    episode_id: Option<String>,
) -> (String, String) {
    if has_article
        && matches!(
            highlight.source_kind.as_str(),
            "article" | "obsidian" | "web_clip"
        )
    {
        return ("article".into(), highlight.source_id.clone());
    }
    if let Some(id) = episode_id {
        return ("media".into(), id);
    }
    if book_exists {
        return ("book".into(), highlight.source_id.clone());
    }
    if let Some(url) = web_url(&highlight.source_url) {
        return ("web".into(), url);
    }
    ("highlight".into(), highlight.id.clone())
}

fn resolve_target(
    state: &SipState,
    h: &HighlightItem,
    article: Option<&(String, String)>,
    review: &Review<'_>,
    step: &mut AssistantNextStep,
) {
    let episode = if h.source_kind == "media" {
        subcast_core::db::get_episode_resolved(&state.subcast.db.lock(), &h.source_id)
            .ok()
            .flatten()
    } else {
        None
    };
    let book = matches!(h.source_kind.as_str(), "book" | "weread")
        && match review {
            Review::Daily(books) => books.iter().any(|b| b.id == h.source_id),
            Review::Practice => state
                .book_db
                .lock()
                .get_book(&h.source_id)
                .ok()
                .flatten()
                .is_some(),
        };
    let (kind, id) = highlight_target(
        h,
        article.is_some(),
        book,
        episode.as_ref().map(|ep| ep.id.clone()),
    );
    if kind == "media" {
        step.revisit_timestamp_sec = h.timestamp_sec.filter(|v| v.is_finite() && *v >= 0.0);
    }
    step.source_id = match kind.as_str() {
        "article" => article.map(|(id, _)| id.clone()).unwrap_or_default(),
        "media" => episode
            .as_ref()
            .map(|ep| ep.show_id.clone())
            .unwrap_or_default(),
        "book" => format!("book:{id}"),
        _ => String::new(),
    };
    step.revisit_kind = Some(kind);
    step.revisit_id = Some(id);
    step.source_name = h.source_author.trim().to_string();
    step.url = if book && h.source_url.starts_with("sip://book/") {
        Some(h.source_url.clone())
    } else {
        web_url(&h.source_url)
    };
}

fn new_step(item: &HighlightItem, now: i64) -> AssistantNextStep {
    AssistantNextStep::new(
        "highlight_review",
        "highlight",
        &item.id,
        item.source_title.trim(),
        normalize_ts_ms(item.created_at),
        now,
    )
}

// 旧对话和指定练习都要重查书库。剪藏可能晚于划线，也可能已被移除。
fn load_step(state: &SipState, id: &str) -> Result<Option<(AssistantNextStep, HighlightItem)>> {
    if id.trim().is_empty() {
        return Ok(None);
    }
    let (item, articles) = {
        let db = state.rss_read();
        let Some(h) = db.get_highlight(id)? else {
            return Ok(None);
        };
        let sources = db.recommendation_articles(&[&h.source_id])?;
        (h, sources)
    };
    let mut step = new_step(&item, chrono::Utc::now().timestamp_millis());
    resolve_target(
        state,
        &item,
        articles.get(&item.source_id),
        &Review::Practice,
        &mut step,
    );
    Ok(Some((step, item)))
}

pub fn highlight_source(state: &SipState, payload: &Value) -> Result<Value> {
    let id = payload["id"].as_str().unwrap_or_default();
    let Some((mut step, item)) = load_step(state, id)? else {
        return Ok(json!({"source":null}));
    };
    step.recall_answer = Some(item.quote_orig);
    Ok(json!({"source":step, "anchorJson":item.anchor_json, "sourceKind":item.source_kind}))
}

fn prepare_recall(step: &mut AssistantNextStep, h: &HighlightItem) {
    let quote = h.quote_orig.trim();
    let note = h.note.trim();
    let translated = h.quote_zh.trim();
    step.reason_count = i64::from(!note.is_empty());
    step.recall_prompt = (!note.is_empty()
        && !note.contains(quote)
        && (translated.is_empty() || !note.contains(translated)))
    .then(|| note.to_string());
    step.recall_answer = Some(quote.to_string());
    step.recall_answer_zh = (translated != quote)
        .then(|| non_empty(translated))
        .flatten();
    step.recall_note = non_empty(note);
}

pub(super) fn add_highlights(
    state: &SipState,
    rank: &mut Ranking<'_>,
    highlights: &[HighlightItem],
    titles: &HashMap<String, (String, String)>,
    review: Review<'_>,
) {
    let now = rank.now;
    for h in highlights {
        let quote = h.quote_orig.trim();
        if quote.chars().nth(MIN_QUOTE_CHARS - 1).is_none() {
            continue;
        }
        let mut step = new_step(h, now);
        let at = step.timestamp;
        // 已排期和已拒绝的题不需要再查书库或单集。
        if rank.preferences.suppresses(&step.key)
            || rank.profile.excludes("highlight", &step.target_id)
        {
            continue;
        }
        resolve_target(state, h, titles.get(&h.source_id), &review, &mut step);
        let kind = step.revisit_kind.as_deref().unwrap_or_default();
        let id = step.revisit_id.as_deref().unwrap_or_default();
        if matches!(kind, "article" | "media" | "book") && rank.profile.excludes(kind, id) {
            continue;
        }
        prepare_recall(&mut step, h);
        let note = h.note.trim();
        // 日常推荐保留间隔复习。主动练习优先近期笔记和带独立译文的网页划线。
        let bonus = match review {
            Review::Daily(_) if (2..=45).contains(&days_elapsed(now, at)) => 4.0,
            Review::Practice
                if h.external_id.starts_with("ext-hl:") && step.recall_answer_zh.is_some() =>
            {
                4.0
            }
            _ => 0.0,
        };
        let score =
            75.0 + recency(now, at) * 0.75 + bonus + if note.is_empty() { 0.0 } else { 4.0 };
        // 用中文填写的偏好也能匹配已保存的外文划线，无需再次翻译。
        let mut evidence = format!("{} {} {}", h.source_title, quote, note);
        if let Review::Practice = review
            && let Some(zh) = &step.recall_answer_zh
        {
            evidence.push(' ');
            evidence.push_str(zh);
        }
        rank.add(step, score, &evidence);
    }
}

// 近期整批不可用时才查旧划线。用首批编号排除同毫秒的重复项，先在库里筛掉短语。
fn older_highlights(state: &SipState, first_ids: &str, offset: i64) -> Result<Vec<HighlightItem>> {
    let db = state.rss_read();
    let mut stmt = db.conn().prepare_cached(
        "SELECT id FROM highlights WHERE deleted_at IS NULL
         AND length(trim(quote_orig)) >= ?1 AND id NOT IN (SELECT value FROM json_each(?2))
         ORDER BY created_at DESC, id DESC LIMIT ?3 OFFSET ?4",
    )?;
    let mut items = Vec::new();
    let args = rusqlite::params![MIN_QUOTE_CHARS, first_ids, BATCH, offset];
    for id in stmt.query_map(args, |row| row.get::<_, String>(0))? {
        if let Some(item) = db.get_highlight(&id?)? {
            items.push(item);
        }
    }
    Ok(items)
}

#[cfg(test)]
pub(super) fn select_practice(
    state: &SipState,
    exclude: &str,
    now: i64,
) -> Result<Option<AssistantNextStep>> {
    let preferences = load_next_step_state(&state.data_dir, now);
    let mut batch = state.rss_read().list_highlights_limit(BATCH)?;
    if batch.is_empty() {
        return Ok(None);
    }
    let mut rank = Ranking {
        now,
        preferences: &preferences,
        profile: ReadingProfile::load(state, &[], now),
        recent: Default::default(),
        pushed: Default::default(),
        ranked: Vec::new(),
    };
    let mut first_ids = String::new();
    let mut offset = 0;
    loop {
        let ids = batch
            .iter()
            .map(|h| h.source_id.as_str())
            .collect::<Vec<_>>();
        let titles = state.rss_read().recommendation_articles(&ids)?;
        let count = batch.len() as i64;
        add_highlights(state, &mut rank, &batch, &titles, Review::Practice);
        if count < BATCH || rank.ranked.iter().any(|(_, step)| step.key != exclude) {
            break;
        }
        if first_ids.is_empty() {
            first_ids = serde_json::to_string(&batch.iter().map(|h| &h.id).collect::<Vec<_>>())?;
        }
        batch = older_highlights(state, &first_ids, offset)?;
        offset += BATCH;
    }
    Ok(rank
        .ranked
        .into_iter()
        .max_by(|(a, left), (b, right)| {
            (left.key != exclude)
                .cmp(&(right.key != exclude))
                .then_with(|| a.total_cmp(b))
                .then_with(|| left.timestamp.cmp(&right.timestamp))
                .then_with(|| right.key.cmp(&left.key))
        })
        .map(|(_, step)| step))
}

#[cfg(test)]
pub fn highlight_practice(state: &SipState, payload: &Value) -> Result<Value> {
    // 即使原句很短或已经排期，也只取读者指定的这一条。仅省略编号时抽题。
    if let Some(id) = payload.get("highlightId") {
        let step = load_step(state, id.as_str().unwrap_or_default())?
            .filter(|(_, h)| !h.quote_orig.trim().is_empty())
            .map(|(mut step, h)| {
                prepare_recall(&mut step, &h);
                step
            });
        return Ok(json!({"nextStep":step}));
    }
    let _guard = NEXT_STEP_STATE.lock();
    let now = chrono::Utc::now().timestamp_millis();
    let exclude = payload["excludeKey"].as_str().unwrap_or_default().trim();
    Ok(json!({ "nextStep": select_practice(state, exclude, now)? }))
}
