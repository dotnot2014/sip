/**
 * [INPUT]: rss_briefing 读取当前收藏和近期行为。reading_preferences 分离明确选择和来源降权。
 * [OUTPUT]: 简报与换篇共用短期、长期和回避主题。逐篇生成有本机依据的推荐理由。
 * [POS]: daily_briefing 的本地选文层。已读标记只控制曝光。模型只接收排序后的候选内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{best_snippet, cosine, display_title, tokenize};
use crate::reading_preferences::{
    effective_events, is_source_mute, memory_sections, normalize_ts_ms, SOURCE_MUTE_MS,
};
use crate::rss_db::{BehaviorEvent, RssArticle};
use crate::state::SipState;
use anyhow::Result;
use std::collections::{HashMap, HashSet};

pub(super) fn briefing_behavior_strength(event_type: &str, value: f64) -> f64 {
    match event_type {
        "highlight" => 4.5,
        "more_like" => 5.0,
        "bookmark" => 4.0,
        "complete" => 3.0,
        "dwell" => {
            let secs = value.clamp(0.0, 1200.0);
            if secs < 15.0 {
                0.0
            } else {
                ((secs / 25.0).ln_1p() * 1.15).min(3.4)
            }
        }
        "later" => 1.8,
        "tts" => 1.6,
        // 仅打开或一划而过都不推断喜好。
        "not_interested" => -4.2,
        _ => 0.0,
    }
}

pub(super) const DAY_MS: i64 = 86_400_000;
pub(super) const SAME_TOPIC: f64 = 0.56;
pub(super) type Topics = HashMap<String, f64>;

pub(super) fn source_key(article: &RssArticle) -> &str {
    if article.source_id.is_empty() {
        &article.source_name
    } else {
        &article.source_id
    }
}

pub(super) fn article_copy_key(article: &RssArticle) -> Option<(&str, &str)> {
    let title = article.title.trim();
    let excerpt = article.summary.trim();
    (!title.is_empty() && excerpt.chars().take(24).count() == 24).then_some((title, excerpt))
}

pub(super) fn article_topics(article: &RssArticle) -> Topics {
    tokenize(&format!(
        "{} {} {}",
        article.title,
        display_title(article),
        best_snippet(article, 200)
    ))
}

pub(super) fn add_topics(target: &mut Topics, items: &Topics, weight: f64) {
    let scale = weight
        / items
            .values()
            .map(|count| count * count)
            .sum::<f64>()
            .sqrt()
            .max(1.0);
    for (topic, count) in items {
        *target.entry(topic.clone()).or_default() += count * scale;
    }
}

#[derive(Clone, Copy)]
enum Selection {
    MoreLike,
    Saved,
}

#[derive(Default)]
pub(super) struct BriefingFeedback {
    pub(super) long: Topics,
    pub(super) short: Topics,
    pub(super) negative: Topics,
    explicit: Vec<(Topics, f64, Selection)>,
    source_pos: HashMap<String, f64>,
    pub(super) hidden: HashSet<String>,
    pub(super) muted: HashSet<String>,
}

pub(super) fn hidden_articles(events: &[&BehaviorEvent]) -> HashSet<String> {
    events
        .iter()
        .filter(|ev| {
            ev.item_kind == "article" && ev.event_type == "not_interested" && !is_source_mute(ev)
        })
        .map(|ev| ev.item_id.clone())
        .collect()
}

impl BriefingFeedback {
    pub(super) fn from_local(
        events: &[BehaviorEvent],
        articles: &[RssArticle],
        memory: &str,
        now_ms: i64,
    ) -> Self {
        let events = effective_events(events);
        let hidden = hidden_articles(&events);
        let mut profile = Self {
            hidden,
            ..Self::default()
        };
        let (interest, avoid) = memory_sections(memory);
        let interest = tokenize(&interest);
        add_topics(&mut profile.long, &interest, 2.8);
        add_topics(&mut profile.short, &interest, 1.2);
        add_topics(&mut profile.negative, &tokenize(&avoid), 2.8);
        let by_id: HashMap<&str, &RssArticle> =
            articles.iter().map(|a| (a.id.as_str(), a)).collect();
        let bookmarked: HashSet<&str> = events
            .iter()
            .filter(|ev| ev.item_kind == "article" && ev.event_type == "bookmark")
            .map(|ev| ev.item_id.as_str())
            .collect();

        // 批量标为已读与阅读完成共享同一标记。只使用实际的阅读行为和仍生效的收藏。
        for article in articles
            .iter()
            .filter(|a| {
                a.is_bookmarked
                    && !profile.hidden.contains(&a.id)
                    && !bookmarked.contains(a.id.as_str())
            })
            .take(25)
        {
            let topics = article_topics(article);
            add_topics(&mut profile.long, &topics, 2.0);
            profile.explicit.push((topics, 0.50, Selection::Saved));
        }
        let mut seen_bookmarks = HashSet::new();
        for ev in events {
            if ev.event_type == "bookmark" && !seen_bookmarks.insert((&ev.item_kind, &ev.item_id)) {
                continue;
            }
            let elapsed = now_ms.saturating_sub(normalize_ts_ms(ev.created_at)).max(0);
            let age_days = elapsed as f64 / DAY_MS as f64;
            if is_source_mute(ev) {
                if elapsed < SOURCE_MUTE_MS && !ev.source_id.is_empty() {
                    profile.muted.insert(ev.source_id.clone());
                }
                continue;
            }
            let strength = briefing_behavior_strength(&ev.event_type, ev.value);
            if strength == 0.0 {
                continue;
            }
            let mut topics = tokenize(&ev.meta_text);
            if ev.item_kind == "article" && topics.is_empty() {
                if let Some(article) = by_id.get(ev.item_id.as_str()) {
                    topics = article_topics(article);
                }
            }
            if strength < 0.0 {
                add_topics(
                    &mut profile.negative,
                    &topics,
                    strength.abs() * (-age_days / 10.0).exp().max(0.2),
                );
                continue;
            }
            let short_decay = (-age_days / 4.0).exp();
            add_topics(&mut profile.short, &topics, strength * short_decay);
            add_topics(
                &mut profile.long,
                &topics,
                strength * 0.5 * (-age_days / 45.0).exp().max(0.2),
            );

            if matches!(ev.event_type.as_str(), "more_like" | "bookmark") && !topics.is_empty() {
                let kind = if ev.event_type == "bookmark" {
                    Selection::Saved
                } else {
                    Selection::MoreLike
                };
                profile
                    .explicit
                    .push((topics, (-age_days / 21.0).exp(), kind));
            }
            if ev.item_kind == "article"
                && ev.event_type != "more_like"
                && !ev.source_id.is_empty()
                && strength >= 2.0
            {
                *profile.source_pos.entry(ev.source_id.clone()).or_default() +=
                    strength * short_decay;
            }
        }
        profile
    }

    pub(super) fn affinity(&self, topics: &Topics) -> f64 {
        (cosine(topics, &self.short) * 0.55 + cosine(topics, &self.long) * 0.45
            - cosine(topics, &self.negative) * 0.68)
            .max(-0.55)
    }

    fn best_match(&self, topics: &Topics) -> Option<(f64, Selection)> {
        self.explicit
            .iter()
            .map(|(liked, weight, action)| (cosine(topics, liked) * weight, *action))
            .max_by(|a, b| a.0.total_cmp(&b.0))
    }

    pub(super) fn reason(&self, article: &RssArticle, topics: &Topics, peers: &[String]) -> String {
        if !self.muted.contains(source_key(article)) && self.affinity(topics) > 0.0 {
            if let Some((score, action)) = self.best_match(topics) {
                if score >= 0.20 && score > cosine(topics, &self.negative) {
                    return match action {
                        Selection::MoreLike => "与你选过「多看这类」的内容主题相近。".into(),
                        Selection::Saved => "与你收藏的内容主题相近。".into(),
                    };
                }
            }
        }
        let names: Vec<_> = peers
            .iter()
            .filter(|n| !n.trim().is_empty() && **n != article.source_name)
            .take(2)
            .cloned()
            .collect();
        if !names.is_empty() {
            return format!("「{}」也在关注这个话题。", names.join("」、「"));
        }
        String::new()
    }

    pub(super) fn preference_score(&self, article: &RssArticle, topics: &Topics) -> f64 {
        let explicit = self.best_match(topics).map_or(0., |(score, _)| score);
        let source = self
            .source_pos
            .get(source_key(article))
            .copied()
            .unwrap_or(0.0);
        let source_mute = if self.muted.contains(source_key(article)) {
            0.65
        } else {
            0.0
        };
        self.affinity(topics) * 0.66 + explicit * 0.34 + (source / 18.0).min(0.22) - source_mute
    }
}

pub(super) fn briefing_events(state: &SipState, now_ms: i64) -> Result<Vec<BehaviorEvent>> {
    let mut events = state.rss_read().briefing_events(now_ms)?;
    for ev in events.iter_mut().filter(|ev| {
        ev.item_kind == "article" && (ev.source_id.is_empty() || ev.meta_text.trim().is_empty())
    }) {
        if let Some(article) = state.get_preview_article(&ev.item_id) {
            if ev.meta_text.trim().is_empty() {
                ev.meta_text = display_title(&article);
            }
            if ev.source_id.is_empty() {
                ev.source_id = article.source_id;
            }
        }
    }
    Ok(events)
}
