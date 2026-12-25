//! [INPUT]: 最近的划线、实际停留的已读文章、主题偏好和上次比较记录。passages 提取已读文章的原句。
//! [OUTPUT]: 返回同一话题的两段原文和核对问题。证据不足时不编造分歧。
//! [POS]: 只为用户主动发起的对读选材。与限时选读共用原句定位和会话协议。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AssistantMessage, AssistantPickCard, SipState, profile};
use crate::{
    knowledge::normalize_match_url,
    reading_preferences::effective_events,
    reading_profile::ReadingProfile,
    recommend_terms::{cosine_sim, tokenize},
};
use anyhow::Result;
use std::collections::{HashMap, HashSet};

struct Passage {
    card: AssistantPickCard,
    document: String,
    url: String,
    terms: HashMap<String, f64>,
    direction: i8,
    relevance: f64,
}

// 方向词只影响排序和提问，不能证明两段话谈的是同一指标。
fn direction(quote: &str) -> i8 {
    let text = quote.to_lowercase();
    let up = [
        "增加",
        "提高",
        "上升",
        "提升",
        "改善",
        "有助于",
        "有效",
        "促进",
        "向上",
        "増加",
        "改善する",
        "increase",
        "improve",
        "higher",
        "benefit",
        "boost",
    ]
    .iter()
    .any(|term| text.contains(term));
    let down = [
        "减少", "降低", "下降", "削弱", "无效", "無效", "损害", "減少", "低下", "decrease",
        "lower", "reduce", "decline", "worse", "harm",
    ]
    .iter()
    .any(|term| text.contains(term));
    let negated = [
        "并不",
        "并未",
        "並未",
        "没有",
        "沒有",
        "不能",
        "不会",
        "不會",
        "しない",
        "ない",
        " not ",
        "n't ",
        " no ",
    ]
    .iter()
    .any(|term| text.contains(term));
    if negated && up && !down {
        -1
    } else if negated {
        0
    } else {
        up as i8 - down as i8
    }
}

impl Passage {
    fn new(
        mut card: AssistantPickCard,
        document: String,
        url: &str,
        profile: &ReadingProfile,
    ) -> Option<Self> {
        let quote = card.start_quote.as_deref()?.trim();
        if !(16..=280).contains(&quote.chars().count()) || card.title.trim().is_empty() {
            return None;
        }
        let terms = tokenize(quote);
        if terms.len() < 3
            || profile.excludes(&card.kind, &card.id)
            || profile.muted_sources.contains(&card.source_id)
        {
            return None;
        }
        let relevance = profile.match_topic(&card.id, &terms).factor;
        if relevance < 0.65 {
            return None;
        }
        let direction = direction(quote);
        card.action_kind = Some("compare_source".into());
        Some(Self {
            card,
            document,
            url: normalize_match_url(url),
            terms,
            direction,
            relevance,
        })
    }

    fn score(&self, other: &Self) -> Option<(f64, bool)> {
        if (!self.document.is_empty() && self.document == other.document)
            || (!self.url.is_empty() && self.url == other.url)
            || self
                .card
                .title
                .trim()
                .eq_ignore_ascii_case(other.card.title.trim())
            || self.card.start_quote == other.card.start_quote
        {
            return None;
        }
        let shared = self
            .terms
            .keys()
            .filter(|t| other.terms.contains_key(*t))
            .take(3)
            .count();
        let similarity = cosine_sim(&self.terms, &other.terms);
        if shared < 3 || similarity < 0.15 || similarity > 0.96 {
            return None;
        }
        let contrast = self.direction * other.direction < 0;
        let interest = (self.relevance * other.relevance).sqrt();
        Some((
            similarity * interest + if contrast { 0.35 } else { 0.0 },
            contrast,
        ))
    }
}

fn passages(state: &SipState) -> Result<Vec<Passage>> {
    let now = chrono::Utc::now().timestamp_millis();
    let books = state.book_db.lock().list_books()?;
    let reader = ReadingProfile::load(state, &books, now);
    let topics = profile::preferred_topics(state);
    let mut result = Vec::new();
    let (highlights, sources, events) = {
        let db = state.rss_read();
        let highlights = db.list_highlights_limit(60)?;
        let ids = highlights
            .iter()
            .map(|h| h.source_id.as_str())
            .collect::<Vec<_>>();
        let sources = db.recommendation_articles(&ids)?;
        (
            highlights,
            sources,
            db.list_recent_behavior_events(30, 250)?,
        )
    };
    for h in highlights {
        if reader.excludes(&h.source_kind, &h.source_id) || reader.excludes("article", &h.source_id)
        {
            continue;
        }
        let source_id = sources
            .get(&h.source_id)
            .map(|s| s.0.clone())
            .unwrap_or_else(|| h.source_id.clone());
        let card = AssistantPickCard {
            id: h.id,
            kind: "highlight".into(),
            title: h.source_title,
            source_name: h.source_author,
            source_id,
            start_quote: Some(h.quote_orig),
            ..Default::default()
        };
        result.extend(Passage::new(card, h.source_id, &h.source_url, &reader));
    }
    let mut seen = HashSet::new();
    for e in effective_events(&events)
        .into_iter()
        .filter(|e| {
            e.item_kind == "article"
                && (e.event_type == "complete" || (e.event_type == "dwell" && e.value >= 30.0))
                && seen.insert(e.item_id.as_str())
        })
        .take(12)
    {
        let Some(article) = state.rss_read().get_article(&e.item_id)? else {
            continue;
        };
        if !article.is_read || reader.excludes("article", &article.id) {
            continue;
        }
        let Some(quote) = super::passages::starting_quote(&article, &topics) else {
            continue;
        };
        let card = AssistantPickCard {
            id: article.id.clone(),
            kind: "article".into(),
            source_id: article.source_id,
            title: article.title,
            title_zh: article.title_zh.filter(|s| !s.trim().is_empty()),
            source_name: article.source_name,
            start_quote: Some(quote),
            ..Default::default()
        };
        result.extend(Passage::new(card, article.id, &article.link, &reader));
    }
    Ok(result)
}

fn prompt(language: &str, contrast: Option<bool>) -> &'static str {
    let messages = match language {
        "en" => [
            "I couldn’t find two passages on the same question. Highlight a claim in each of two sources and try again.",
            "These passages overlap, but I can’t establish a disagreement. What evidence does each author use?",
            "Are these results really at odds? Check who was studied, for how long, and what each author measured.",
        ],
        "ja" => [
            "同じ問題を扱う二つの原文がまだ見つかりません。別々の資料で気になる主張に線を引いてみてください。",
            "話題は共通していますが、意見が対立するとは限りません。それぞれの根拠は何でしょうか。",
            "結果は本当に逆でしょうか。対象、期間、何を測ったかを比べてみましょう。",
        ],
        "zh-TW" => [
            "還沒找到討論同一問題的兩段原文。讀到另一種說法時，把兩篇材料裡的關鍵句都畫下來。",
            "這兩處談到相近的問題，目前還看不出分歧。兩位作者各自用了什麼證據？",
            "這兩個結果真的矛盾嗎？對照一下研究對象、時間範圍和衡量的指標。",
        ],
        _ => [
            "还没找到讨论同一问题的两段原文。读到另一种说法时，把两篇材料里的关键句都划下来。",
            "这两处谈到相近的问题，目前还看不出分歧。两位作者各自用了什么证据？",
            "这两个结果真的矛盾吗？对照一下研究对象、时间范围和衡量的指标。",
        ],
    };
    messages[match contrast {
        None => 0,
        Some(false) => 1,
        Some(true) => 2,
    }]
}

pub(super) fn compare(
    state: &SipState,
    messages: &[AssistantMessage],
    language: &str,
) -> Result<(Vec<AssistantPickCard>, &'static str)> {
    let candidates = passages(state)?;
    let previous = messages.iter().rev().find(|m| {
        m.picks
            .iter()
            .any(|p| p.action_kind.as_deref() == Some("compare_source"))
    });
    let used = |c: &Passage| {
        previous.is_some_and(|m| {
            m.picks
                .iter()
                .any(|p| p.id == c.card.id && p.kind == c.card.kind)
        })
    };
    let mut best = None;
    for (i, a) in candidates.iter().enumerate() {
        for b in &candidates[i + 1..] {
            let Some((mut score, contrast)) = a.score(b) else {
                continue;
            };
            if used(a) && used(b) {
                score *= 0.2;
            }
            if best.is_none_or(|(s, _, _, _)| score > s) {
                best = Some((score, a, b, contrast));
            }
        }
    }
    Ok(if let Some((_, a, b, contrast)) = best {
        (
            vec![a.card.clone(), b.card.clone()],
            prompt(language, Some(contrast)),
        )
    } else {
        (vec![], prompt(language, None))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{knowledge::add_highlight, rss_db::RssArticle, test_state::make_test_state};
    use serde_json::json;
    use std::sync::Arc;

    const A: &str = "经过八周观察，记录阅读问题的学生提高了延迟回忆的准确率。";
    const B: &str = "一周后的测试发现，记录阅读问题反而降低了学生延迟回忆的准确率。";
    fn note(state: &SipState, title: &str, link: &str, quote: &str) -> Result<()> {
        add_highlight(
            state,
            &json!({
                "sourceKind":"article", "sourceTitle":title, "sourceUrl":link, "quoteOrig":quote,
                "sourceAuthor":"阅读实验室", "externalId":format!("ext-hl:{title}"),
            }),
        )?;
        Ok(())
    }

    #[test]
    fn comparison_keeps_two_originals_without_pushing_or_promising_a_disagreement() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = Arc::new(make_test_state(dir.path()));
        let input =
            json!({"question":"找个不同观点", "compareRead":true, "providerId":"unconfigured"});
        let first = state
            .rt
            .block_on(super::super::ask_assistant(&state, &input))?;
        assert!(first["answer"].as_str().unwrap().contains("还没找到"));
        note(&state, "八周实验", "https://example.org/one#p", A)?;
        note(&state, "异站重复原句", "https://example.org/copy", A)?;
        note(
            &state,
            "河流观察",
            "https://example.org/river",
            "河岸的水鸟种类增加了，野外观察人员记录了迁徙时间。",
        )?;
        assert!(compare(&state, &[], "en")?.0.is_empty());
        note(&state, "一周实验", "https://example.org/two", B)?;
        let result = state
            .rt
            .block_on(super::super::ask_assistant(&state, &input))?;
        assert!(result["answer"].as_str().unwrap().contains("真的矛盾吗"));
        let cards = result["message"]["picks"].as_array().unwrap();
        assert_eq!(cards.len(), 2);
        assert!(
            cards
                .iter()
                .all(|p| p["kind"] == "highlight" && p["actionKind"] == "compare_source")
        );
        assert!(cards.iter().any(|p| p["startQuote"] == A));
        assert!(cards.iter().any(|p| p["startQuote"] == B));
        assert!(
            super::super::picks::collect_recently_pushed_ids(&super::super::load_messages(
                &state.data_dir
            ))
            .is_empty()
        );
        Ok(())
    }

    #[test]
    fn article_requires_read_state_and_actual_dwell_and_an_independent_source() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        note(&state, "八周实验", "https://example.org/one#p", A)?;
        note(&state, "第二段", "https://example.org/one#q", B)?;
        assert!(compare(&state, &[], "zh-CN")?.0.is_empty());
        let sentence = "这项观察关注记录阅读问题对学生延迟回忆准确率的影响。";
        state.rss_db.lock().upsert_articles(&[RssArticle {
            id: "experiment".into(),
            source_id: "lab".into(),
            source_name: "实验笔记".into(),
            title: "学生如何记录阅读问题".into(),
            link: "https://example.org/independent".into(),
            content_html: Some(format!("<p>{sentence}</p>")),
            ..Default::default()
        }])?;
        state.rss_db.lock().set_read("experiment", true)?;
        assert!(compare(&state, &[], "zh-CN")?.0.is_empty());
        state.rss_db.lock().record_behavior_event(
            "experiment",
            "article",
            "lab",
            "dwell",
            42.0,
            "",
        )?;
        let (cards, question) = compare(&state, &[], "zh-CN")?;
        assert!(question.contains("看不出分歧"));
        assert!(
            cards
                .iter()
                .any(|p| p.kind == "article" && p.start_quote.as_deref() == Some(sentence))
        );
        state.rss_db.lock().set_read("experiment", false)?;
        assert!(compare(&state, &[], "zh-CN")?.0.is_empty());
        Ok(())
    }
}
