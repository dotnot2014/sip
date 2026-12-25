//! [INPUT]: 本地生词卡、播放进度、未读文章、收藏时间、读者偏好和原句反馈。
//! [OUTPUT]: 按候选编号限量取正文。仅用可定位的兴趣原句补充排序。没有其他建议时尝试一篇有完整原句的本地笔记。保留初次导读的依据。把条目和可核验的解释交给 Ranking。
//! [POS]: 按内容类型生成证据。候选构造不写入展示历史。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::super::{passages, profile::Focus};
use super::{AssistantNextStep, Ranking, days_elapsed, recency, web_url};
use crate::{
    ambient_brain::strip_markup_and_urls, reading_preferences::normalize_ts_ms, rss_db::RssArticle,
    state::SipState,
};
use std::collections::{HashMap, HashSet};

pub(super) fn add_vocab(state: &SipState, rank: &mut Ranking<'_>) {
    let Ok(book) = subcast_core::vocab::load_book(&state.subcast) else {
        return;
    };
    let due = subcast_core::vocab::review_queue(&book, 0, rank.now);
    let due_count = due.len();
    let queue = if due.is_empty() {
        subcast_core::vocab::review_queue(&book, 5, rank.now)
    } else {
        due
    };
    for word in queue.iter().take(80) {
        let meaning = word.meaning.trim();
        if meaning.is_empty() {
            continue;
        }
        let at = normalize_ts_ms(word.added);
        let mut step =
            AssistantNextStep::new("due_vocab", "vocab", &word.id, &word.word, at, rank.now);
        step.reason_count = due_count as i64;
        if due_count == 0 {
            step.reason_code = "new_vocab".into();
        }
        step.source_name = word
            .show_title
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| word.episode_title.clone());
        if !word.episode_id.trim().is_empty()
            && let Some(episode) =
                subcast_core::db::get_episode_resolved(&state.subcast.db.lock(), &word.episode_id)
                    .ok()
                    .flatten()
        {
            step.revisit_kind = Some("media".into());
            step.revisit_id = Some(episode.id);
            step.revisit_timestamp_sec =
                (word.start.is_finite() && word.start > 0.0).then_some(word.start);
        }
        step.recall_prompt = non_empty(&word.sentence);
        step.recall_answer = Some(meaning.to_string());
        step.recall_answer_zh = word.sentence_zh.as_deref().and_then(non_empty);
        let score = if due_count == 0 {
            73.0
        } else {
            93.0 + (days_elapsed(rank.now, word.card.due) as f64).min(6.0)
        };
        rank.add(step, score, "");
    }
}

pub(super) fn non_empty(text: &str) -> Option<String> {
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

pub(super) fn add_media(state: &SipState, rank: &mut Ranking<'_>) {
    let Ok(episodes) = crate::episode_query::unread_recommendations(state) else {
        return;
    };
    let eligible = episodes
        .into_iter()
        .filter_map(|(episode, saved)| {
            let duration = episode.duration.filter(|d| *d > 0.0)?;
            let progress = episode.progress / duration;
            (0.04..0.92)
                .contains(&progress)
                .then_some((episode, saved, progress))
        })
        .collect::<Vec<_>>();
    let db = state.subcast.db.lock();
    let mut activity = db
        .prepare_cached("SELECT updated_at FROM sync_episodes WHERE episode_id=?1")
        .ok();
    for (episode, saved, progress) in eligible {
        let touched: i64 = activity
            .as_mut()
            .and_then(|query| query.query_row([&episode.id], |row| row.get(0)).ok())
            .unwrap_or_default();
        let at = normalize_ts_ms(touched);
        let mut step = AssistantNextStep::new(
            "unfinished_media",
            "media",
            &episode.id,
            &episode.title,
            at,
            rank.now,
        );
        step.source_id = episode.show_id;
        step.source_name = episode.show_title.unwrap_or_default();
        step.url = episode.link.as_deref().and_then(web_url);
        step.progress = progress;
        step.reason_count = (progress * 100.0).round() as i64;
        let evidence = format!("{} {}", step.title, step.source_name);
        rank.add(
            step,
            76.0 + recency(rank.now, at) + if saved { 4.0 } else { 0.0 },
            &evidence,
        );
    }
}

// 正文没有建全文索引。按候选顺序取有效正文，避免对整个书库运行 LIKE。
// 批量读取有上限。大文章跳过，找不到证据的文章仍按标题、收藏和阅读行为排序。
const BODY_BUDGET: usize = 2 * passages::MAX_ARTICLE_BYTES;
const SCAN_BUDGET: usize = 2 * BODY_BUDGET;

pub(super) fn article_sources(
    db: &crate::rss_db::RssDb,
    include_unread: bool,
) -> [Vec<RssArticle>; 3] {
    let clips = db
        .list_articles(Some("obsidian"), None, None, None, false, true, None, 50)
        .unwrap_or_default();
    let bookmarks = db
        .list_articles(None, None, None, None, true, true, None, 40)
        .unwrap_or_default();
    let unread = if include_unread {
        db.list_articles(Some("all"), None, None, None, false, true, None, 70)
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    [clips, bookmarks, unread]
}

pub(super) fn candidate_bodies(
    state: &SipState,
    articles: &mut [RssArticle],
    focus: Option<Focus<'_>>,
) -> anyhow::Result<()> {
    let ids: Vec<_> = articles.iter().map(|a| a.id.as_str()).collect();
    let keys = serde_json::to_string(&ids)?;
    let db = state.rss_read();
    let mut query = db.conn().prepare_cached(
        "SELECT idx.key, a.content_html
         FROM json_each(?1) AS idx CROSS JOIN articles a ON a.id = idx.value
         WHERE octet_length(a.content_html) BETWEEN 1 AND ?2",
    )?;
    let mut rows = query.query(rusqlite::params![keys, passages::MAX_ARTICLE_BYTES])?;
    let mut remaining = BODY_BUDGET;
    let mut scanned = 0;
    while let Some(row) = rows.next()? {
        let index: usize = row.get(0)?;
        let source = row.get_ref(1)?.as_str()?;
        scanned += source.len();
        if scanned > SCAN_BUDGET {
            break;
        }
        if source.len() > remaining
            || focus.is_some_and(|f| !f.might_match(source, false) && !f.might_match(source, true))
        {
            continue;
        }
        remaining -= source.len();
        articles[index].content_html = Some(source.to_owned());
    }
    Ok(())
}

pub(super) fn add_articles(
    state: &SipState,
    rank: &mut Ranking<'_>,
    articles: impl Iterator<Item = RssArticle>,
    clip_times: &HashMap<String, i64>,
    save_times: &HashMap<String, i64>,
    focus: Focus<'_>,
) {
    let mut seen = HashSet::new();
    let mut pool: Vec<_> = articles
        .filter(|a| {
            !a.is_read
                && seen.insert(a.id.clone())
                && !rank.suppressed("article", &a.id, &a.source_id, &format!("article:{}", a.id))
        })
        .collect();
    if !pool.is_empty() && (focus.active(false) || focus.active(true)) {
        // 释放读连接后再解析正文。数据库暂不可用时沿用原有的摘要排序。
        let _ = candidate_bodies(state, &mut pool, Some(focus));
    }
    for article in &pool {
        add_article(rank, article, clip_times, save_times, focus);
    }
    // 新书库只导入本地笔记时，也能从一句原文开始。优先保留已有的学习安排。
    if rank.ranked.is_empty() {
        pool.retain(|a| a.origin == "obsidian" && web_url(&a.link).is_none());
        pool.truncate(8);
        if pool.is_empty() || candidate_bodies(state, &mut pool, None).is_err() {
            return;
        }
        for a in pool {
            if passages::topical_quote(&a, focus, true).is_some() {
                continue;
            }
            let Some(quote) = passages::starting_quote(&a, "") else {
                continue;
            };
            let at = normalize_ts_ms(a.published_ts);
            let mut step = AssistantNextStep::new(
                "unread_note",
                "article",
                &a.id,
                a.rewrite_title.as_deref().unwrap_or(&a.title),
                at,
                rank.now,
            );
            step.source_id = a.source_id;
            step.source_name = a.source_name;
            step.title_zh = a.title_zh;
            step.start_quote = Some(quote);
            rank.add(step, recency(rank.now, at), "");
            break;
        }
    }
}

fn add_article(
    rank: &mut Ranking<'_>,
    article: &RssArticle,
    clip_times: &HashMap<String, i64>,
    save_times: &HashMap<String, i64>,
    focus: Focus<'_>,
) {
    let at = normalize_ts_ms(
        clip_times
            .get(&article.id)
            .or_else(|| save_times.get(&article.id))
            .copied()
            .unwrap_or(article.published_ts),
    );
    let original_url = web_url(&article.link);
    let (signal, base) = if article.origin == "obsidian" && original_url.is_some() {
        ("recent_clipping", 76.0)
    } else if article.is_bookmarked {
        ("saved_unread", 75.0)
    } else {
        ("recent_highlight_match", 64.0)
    };
    let mut step = AssistantNextStep::new(
        signal,
        "article",
        &article.id,
        article.rewrite_title.as_deref().unwrap_or(&article.title),
        at,
        rank.now,
    );
    let mut score = base + recency(rank.now, at);
    // 一句可核对的原文足以区分同名专栏。保留原有的复习、稍后和已读优先级。
    if passages::topical_quote(article, focus, true).is_some() {
        score *= 0.6;
    } else if let Some(quote) = passages::topical_quote(article, focus, false) {
        score += if super::super::profile::matching_topic(focus.more, "", None, &quote).is_some() {
            5.0
        } else {
            4.0
        };
        step.reason_code = "recent_learning_topic".into();
        step.start_quote = Some(quote);
    }
    step.source_id = article.source_id.clone();
    step.source_name = article.source_name.clone();
    step.title_zh = article.title_zh.clone();
    step.url = original_url;
    let excerpt = strip_markup_and_urls(&article.summary, 180);
    let evidence = format!(
        "{} {} {excerpt}",
        article.title,
        step.title_zh.as_deref().unwrap_or("")
    );
    step.source_excerpt = non_empty(&excerpt);
    // 直接推荐的原卡刚被喜欢时，标题会命中它自己。保留原理由，另有正文证据时仍按新主题选句。
    if step.start_quote.is_none()
        && let Some(shown) = rank.preferences.held(rank.now)
        && shown.direct_article
        && shown.key == step.key
        && (shown.signal == signal
            || (shown.signal == "unread_note"
                && signal == "recent_highlight_match"
                && article.origin == "obsidian"))
    {
        step.signal_kind.clone_from(&shown.signal);
        step.reason_code.clone_from(&shown.signal);
        rank.add(step, score, "");
        return;
    }
    rank.add(step, score, &evidence);
}
