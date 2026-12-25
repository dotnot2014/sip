//! [INPUT]: 已保存的文章反馈、卡片原句、未读候选和本机学习记录。
//! [OUTPUT]: 确认读者仍喜欢这句话。按共有短语选一篇新文章。与对读共用原句判重。跳过同一链接、转载、已读或推迟的内容。
//! [POS]: 助理的主动建议和限时卡共用此入口。只返回能直达的原句。查询不改写展示历史或复习日期。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::super::{AssistantPickCard, feedback_topics::FeedbackTopics, passages, profile};
use super::{
    ReadingProfile, SipState, candidates, collect_recently_pushed_ids, load_messages,
    load_next_step_state, normalize_ts_ms, recency, web_url,
};
use crate::knowledge::normalize_match_url;
use anyhow::Result;
use serde_json::{Value, json};

pub fn related_passage(state: &SipState, payload: &Value) -> Result<Value> {
    let id = payload["id"].as_str().unwrap_or("").trim();
    let quote = payload["startQuote"].as_str().unwrap_or("").trim();
    let pick =
        if id.is_empty() || !(18..=passages::MAX_QUOTE_CHARS).contains(&quote.chars().count()) {
            None
        } else {
            choose(state, id, quote)?
        };
    Ok(json!({ "pick": pick }))
}

fn choose(state: &SipState, id: &str, quote: &str) -> Result<Option<AssistantPickCard>> {
    let (events, titles, original) = {
        let db = state.rss_read();
        let Some(original) = db.get_article(id)? else {
            return Ok(None);
        };
        let events = db.list_recent_behavior_events(30, 250)?;
        let ids = events
            .iter()
            .filter(|e| e.item_kind == "article" && e.event_type == "not_interested")
            .map(|e| e.item_id.as_str())
            .collect::<Vec<_>>();
        let titles = db.recommendation_articles(&ids)?;
        (events, titles, original)
    };
    let Some(feedback) = FeedbackTopics::for_passage(&events, &titles, id, quote) else {
        return Ok(None);
    };
    let now = chrono::Utc::now().timestamp_millis();
    let preferences = load_next_step_state(&state.data_dir, now);
    let reader = ReadingProfile::load(state, &[], now);
    let (_, avoid) = profile::reading_topics(state);
    let focus = profile::Focus {
        more: "",
        less: &avoid,
        feedback: Some(&feedback),
    };
    let mut seen = collect_recently_pushed_ids(&load_messages(&state.data_dir));
    seen.insert(id.to_owned());
    for shown in &preferences.shown {
        if let Some(other) = shown.key.strip_prefix("article:") {
            seen.insert(other.to_owned());
        }
    }
    let link = normalize_match_url(&original.link);
    let sources = candidates::article_sources(&state.rss_read(), true);
    let mut articles: Vec<_> = sources
        .into_iter()
        .flatten()
        .filter(|a| {
            !a.is_read
                && seen.insert(a.id.clone())
                && !preferences.suppresses(&format!("article:{}", a.id))
                && !reader.excludes("article", &a.id)
                && !reader.muted_sources.contains(&a.source_id)
                && (link.is_empty() || normalize_match_url(&a.link) != link)
        })
        .collect();
    if articles.is_empty() {
        return Ok(None);
    }
    candidates::candidate_bodies(state, &mut articles, Some(focus))?;
    let original_key = passages::quote_key(quote);
    let best = articles
        .into_iter()
        .filter_map(|a| {
            let sentence = passages::unseen_quote(&a, focus, false, &[quote])?;
            if passages::quote_key(&sentence) == original_key
                || passages::topical_quote(&a, focus, true).is_some()
            {
                return None;
            }
            let phrase = feedback.matches(&a.id, &sentence, false)?;
            let at = normalize_ts_ms(a.published_ts);
            // 优先较完整的共同短语。接近时兼顾收藏、不同来源和新鲜度。
            let score = phrase.chars().count().min(15) as f64
                + recency(now, at) * 0.25
                + f64::from(a.is_bookmarked)
                + f64::from(a.source_id != original.source_id);
            let card = AssistantPickCard {
                id: a.id,
                kind: "article".into(),
                source_id: a.source_id,
                source_name: a.source_name,
                title: a.rewrite_title.unwrap_or(a.title),
                title_zh: a.title_zh,
                reason_code: Some("liked".into()),
                reason_subject: Some(phrase.to_owned()),
                start_quote: Some(sentence),
                published_ts: at,
                url: web_url(&a.link),
                ..Default::default()
            };
            Some((score, card))
        })
        .max_by(|a, b| a.0.total_cmp(&b.0).then_with(|| b.1.id.cmp(&a.1.id)));
    Ok(best.map(|(_, card)| card))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{rss_db::RssArticle, test_state::make_test_state};

    #[test]
    fn related_is_grounded_in_one_saved_sentence_and_leaves_the_daily_card_in_place() -> Result<()>
    {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let old = "候鸟迁徙时，需要沿海湿地提供食物与过夜的栖息地。";
        let new = "沿海湿地的消失会影响候鸟迁徙时的停留时间。";
        let now = chrono::Utc::now().timestamp_millis();
        let rows = [
            ("daily", old),
            ("copy", old),
            ("alias", "沿海湿地夏季的水位会影响周围的生态环境。"),
            ("coding", "    沿海湿地的边界可以在下方地图中找到。"),
            ("field", new),
        ]
        .map(|(id, text)| RssArticle {
            id: id.into(),
            title: "观察笔记".into(),
            source_id: "field".into(),
            origin: "obsidian".into(),
            published_ts: now - if id == "daily" { 0 } else { 86_400_000 },
            link: if id == "alias" {
                "https://EXAMPLE.org/daily/#ref".into()
            } else {
                format!("https://example.org/{id}")
            },
            content_html: Some(text.into()),
            ..Default::default()
        });
        state.rss_db.lock().upsert_articles(&rows)?;
        let first = super::super::get_next_step(&state)?;
        assert_eq!(first["nextStep"]["targetId"], "daily");
        let request = json!({"id":"daily","startQuote":old});
        assert!(related_passage(&state, &request)?["pick"].is_null());
        let act = |action: &str| {
            super::super::record_next_step_action(
                &state,
                &json!({
                    "key":"article:daily","action":action,"title":"觀察日記","sourceId":"field","startQuote":old
                }),
            )
        };
        act("more_like")?;
        let read = || std::fs::read(super::super::next_step_state_path(&state.data_dir));
        let before = read()?;
        let reply = related_passage(&state, &request)?;
        assert_eq!(reply["pick"]["id"], "field");
        assert_eq!(reply["pick"]["reasonSubject"], "沿海湿地");
        assert_eq!(reply["pick"]["startQuote"], new);
        assert_eq!(before, read()?);
        assert_eq!(first, super::super::get_next_step(&state)?);
        assert!(
            related_passage(&state, &json!({"id":"daily","startQuote":new}))?["pick"].is_null()
        );
        state.rss_db.lock().set_read("field", true)?;
        assert!(related_passage(&state, &request)?["pick"].is_null());
        state.rss_db.lock().set_read("field", false)?;
        act("not_interested")?;
        assert!(related_passage(&state, &request)?["pick"].is_null());
        Ok(())
    }
}
