/**
 * [INPUT]: briefing_translation 提供标题与摘要。rss_briefing 读取当前收藏和近期行为。reading_preferences 分离明确选择和来源降权。
 * [OUTPUT]: 主标题和摘要分别归一化。简报与换篇共用短期、长期和回避主题。逐篇生成有本机依据的推荐理由。
 * [POS]: daily_briefing 的本地选文层。已读标记只控制曝光。模型只接收排序后的候选内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{best_snippet, cosine, display_title, tokenize};
use crate::reading_preferences::{
    effective_events, is_source_mute, memory_sections, normalize_ts_ms, SOURCE_MUTE_MS,
};
use crate::recommend_terms::report_headline;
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
    let display = display_title(article);
    let original = report_headline(&article.title);
    let headline = report_headline(&display);
    let title = if original == headline {
        tokenize(headline)
    } else {
        tokenize(&format!("{original} {headline}"))
    };
    let snippet = tokenize(&best_snippet(article, 200));
    if title.is_empty() {
        return snippet;
    }
    // 摘要含共同署名和订阅提示。分开归一化，避免文本长度压过标题。
    // 两个无关标题即使共用整段摘要，摘要本身也不足以触发合并。
    let mut topics = Topics::new();
    add_topics(&mut topics, &title, 1.0);
    add_topics(&mut topics, &snippet, 0.4);
    topics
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daily_briefing::{load_briefing, DailyBriefingPayload};

    fn article(id: &str, title: &str, summary: &str) -> RssArticle {
        RssArticle {
            id: id.into(),
            source_id: format!("feed-{id}"),
            source_name: format!("刊物 {id}"),
            origin: "personal".into(),
            title: title.into(),
            summary: summary.into(),
            published_ts: chrono::Utc::now().timestamp(),
            ..RssArticle::default()
        }
    }

    #[test]
    fn shared_footers_do_not_hide_unrelated_stories_or_split_syndicated_reports() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        let footer = "本文为《每周观察》原创稿件，未经许可请勿转载。点击阅读全文可查看完整图表和往期内容，欢迎订阅我们的免费电子通讯。";
        let articles = [
            ("birds", "河口候鸟为什么换了越冬地", "沿岸观察站用盐度和滩涂面积解释黑脸琵鹭的路线变化。"),
            ("bach", "巴赫乐谱里的两行手写批注", "早期抄本的连线改变了大提琴家对换弓位置的判断。"),
            ("train", "周末火车何时增开自行车车厢", "通勤者希望把自行车推上列车。"),
            ("router", "为什么家庭路由器在夜间耗电", "实验室根据待机设备数量比较两种无线芯片的负载策略。"),
            ("art", "铜版画颜色为什么会慢慢褪去", "美术馆将五组颜料置于不同光照中，控制库房湿度有助于保存纸张。"),
            ("photo", "深空望远镜的第一张星云照片", "天文学家从红外信号里找到恒星诞生的尘埃区域。"),
            ("copy", "深空望远镜发布首张星云照片", "天文学家从红外信号里找到恒星诞生的尘埃区域。"),
        ].map(|(id, title, snippet)| article(id, &format!("每周观察｜{title}"), &format!("{snippet}{footer}")));
        state.rss_db.lock().upsert_articles(&articles)?;
        let value = state.rt.block_on(load_briefing(&state, true, false, None, false))?;
        let issue: DailyBriefingPayload = serde_json::from_value(value)?;
        let mut groups: Vec<_> = issue.briefs.into_iter().map(|mut b| {
            b.article_ids.sort();
            b.article_ids.join(",")
        }).collect();
        groups.sort();
        assert_eq!(groups, ["art", "bach", "birds", "copy,photo", "router", "train"]);
        Ok(())
    }

    #[test]
    fn shared_footer_is_not_a_reading_preference() {
        let footer = "Get exclusive stories and insights from our editorial team. Subscribe for complete access to the entire archive and support independent journalism. ";
        let mut saved = article("saved", "Migrating shorebirds return to the delta", &footer.repeat(2));
        saved.is_bookmarked = true;
        let other = article("other", "Inside a chamber orchestra rehearsal", &footer.repeat(2));
        let profile = BriefingFeedback::from_local(&[], &[saved], "", chrono::Utc::now().timestamp_millis());
        assert!(profile.reason(&other, &article_topics(&other), &[]).is_empty());
    }
}
