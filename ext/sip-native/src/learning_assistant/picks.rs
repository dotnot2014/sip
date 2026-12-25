//! [INPUT]: recommender 返回按阅读价值排序的候选。书库提供正文和播放进度。profile 提供关注主题和有效反馈。passages 提供正文原句。
//! [OUTPUT]: 限时选读先核对剩余用时。能读完时按可定位原句核对关注和少看主题。保留续读和收藏。长文提供试读切入段。
//! [POS]: 多篇选读补足不同来源。导读出处和观点对照不占推荐名额。换兴趣后用未展示的原句区分同名文章。没有主题和原句反馈时保留原候选顺序。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AssistantMessage, AssistantPickCard, SipState, best_markdown_link};
use super::{feedback_topics::FeedbackTopics, profile::Focus};
use crate::{
    ambient_brain::strip_markup_and_urls, query_dsl::estimate_reading_minutes, rss_db::RssArticle,
};
use serde_json::Value;
use std::collections::HashSet;

pub(super) fn time_budget(question: &str) -> Option<i32> {
    static DURATION: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?i)([0-9]+|一|两|兩|二|三|五|十|十五|二十|三十|five|ten)\s*(?:分钟|分鐘|分間|分だけ|mins?\b|minutes?\b)").unwrap()
    });
    let lower = question.to_lowercase();
    let amount = DURATION.captures(&lower)?.get(1)?.as_str();
    let n = match amount {
        "一" => 1,
        "两" | "兩" | "二" => 2,
        "三" => 3,
        "五" | "five" => 5,
        "十" | "ten" => 10,
        "十五" => 15,
        "二十" => 20,
        "三十" => 30,
        _ => amount.parse().ok()?,
    };
    (1..=180).contains(&n).then_some(n)
}

fn active_minutes(card: &AssistantPickCard, article_text: Option<&str>) -> Option<i32> {
    if card.is_external {
        return None;
    }
    match card.kind.as_str() {
        "media" => {
            let duration = card.duration_sec.filter(|&s| s > 0)? as f64;
            // 先还原已播放秒数，避免 55/60 的剩余比例乘回时超过 300 秒。
            let seconds = duration - duration * card.progress.clamp(0.0, 1.0);
            (seconds > 0.0).then_some((seconds / 60.0).ceil() as i32)
        }
        "article" => {
            // 摘要长度不代表阅读耗时，只用已取得的正文。
            let text = article_text?;
            // 与 articleFulltext.ts 的补抓标准一致。RSS 缺正文时会把摘要放进正文列。
            static EXCERPT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
                regex::Regex::new(r"(?i)(?:\.{3}|…|\[\.{3}\]|\[…\]|\bread\s+more\b|\bcontinue\s+reading\b|\bfull\s+story\b|\bview\s+full\s+article\b|阅读原文|查看全文|展开全文|继续阅读)\s*[→»›>]*\s*$").unwrap()
            });
            let local = card.id.starts_with("obsdoc:")
                || card.id.starts_with("social:")
                || card.id.starts_with("x:");
            let web = card.id.starts_with("local:")
                || card.url.as_deref().is_some_and(|url| {
                    url.split_once("://").is_some_and(|(scheme, _)| {
                        scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")
                    })
                });
            let len = text.chars().count();
            if len <= 40 || (!local && web && (len < 240 || (len < 560 && EXCERPT.is_match(text))))
            {
                return None;
            }
            Some(estimate_reading_minutes(text))
        }
        _ => None,
    }
}

fn to_card(item: &Value) -> Option<AssistantPickCard> {
    let mut card: AssistantPickCard = serde_json::from_value(item.clone()).ok()?;
    card.title_zh = card.title_zh.filter(|s| !s.trim().is_empty());
    if card.id.trim().is_empty() || (card.title.trim().is_empty() && card.title_zh.is_none()) {
        return None;
    }
    card.url = card
        .url
        .filter(|s| !s.trim().is_empty())
        .or_else(|| card.action_url.clone());
    if card.is_external
        && card.action_kind.as_deref() != Some("discover_book")
        && !card
            .url
            .as_deref()
            .is_some_and(|u| u.starts_with("http://") || u.starts_with("https://"))
    {
        return None;
    }
    card.summary = strip_markup_and_urls(&card.summary, 220);
    Some(card)
}

fn quote_topic<'a>(card: &AssistantPickCard, topics: &'a str) -> Option<&'a str> {
    super::profile::matching_topic(topics, "", None, card.start_quote.as_deref()?)
}

// 限时只选一条。不要先按标题排重，同名的短文仍有机会入选。
fn timed_pick(
    mut pool: Vec<AssistantPickCard>,
    budget: i32,
    load: impl Fn(&str) -> Option<RssArticle>,
    focus: Focus<'_>,
) -> AssistantPickCard {
    let has_interest = focus.active(false);
    let has_avoidance = focus.active(true);
    let mut fitting = None;
    let mut preferred = None;
    let mut sample = None;
    let mut other_sample = None;
    for (index, card) in pool.iter_mut().enumerate() {
        if card.is_external {
            continue;
        }
        let article = if card.kind == "article" {
            load(&card.id)
        } else {
            None
        };
        let text = article
            .as_ref()
            .and_then(|a| a.content_html.as_deref())
            .filter(|body| body.len() <= super::passages::MAX_ARTICLE_BYTES)
            .map(|body| strip_markup_and_urls(body, body.len()));
        card.estimated_minutes = active_minutes(card, text.as_deref());
        let fits = card.estimated_minutes.is_some_and(|m| m <= budget);
        let resume = card.progress > 0.0 && card.progress < 1.0;
        if fits {
            if !has_interest && !has_avoidance {
                card.start_quote = article
                    .as_ref()
                    .and_then(|article| super::passages::starting_quote(article, ""));
                return pool.remove(index);
            }
            let saved = article
                .as_ref()
                .is_some_and(|article| article.is_bookmarked);
            // 在已有候选至少同样好的情况下，只测用时，不再解析下一篇正文。
            let upper_bound = (
                true,
                resume,
                saved,
                u8::from(has_interest) + u8::from(!focus.more.is_empty()),
            );
            if fitting
                .as_ref()
                .is_some_and(|(rank, _, _)| *rank >= upper_bound)
            {
                continue;
            }
            let avoided = has_avoidance
                && article
                    .as_ref()
                    .is_some_and(|a| super::passages::topical_quote(a, focus, true).is_some());
            let quote = article
                .as_ref()
                .filter(|_| has_interest && !avoided)
                .and_then(|a| super::passages::topical_quote(a, focus, false));
            let strength = quote.as_deref().map_or(0, |q| {
                1 + u8::from(super::profile::matching_topic(focus.more, "", None, q).is_some())
            });
            let rank = (!avoided, resume, saved, strength);
            if fitting.as_ref().is_none_or(|(best, _, _)| rank > *best) {
                card.start_quote = quote;
                fitting = Some((rank, index, article));
            }
            continue;
        }
        if fitting.is_some() || preferred.is_some() {
            continue;
        }
        // 书架自动生成的格式说明不能证明这本书适合试读。
        let reason = card.reason_code.as_deref();
        let personal = matches!(reason, Some("liked" | "related_saved"))
            || (!has_interest && reason == Some("interest"));
        let mut relevant_passage = false;
        if let Some(article) = article {
            if has_avoidance && super::passages::topical_quote(&article, focus, true).is_some() {
                continue;
            }
            if has_interest {
                card.start_quote = super::passages::topical_quote(&article, focus, false);
                relevant_passage = card.start_quote.is_some();
            }
            if card.start_quote.is_none() && (sample.is_none() || personal) {
                card.start_quote = super::passages::starting_quote(&article, "");
            }
        }
        if !card.summary.is_empty() {
            other_sample.get_or_insert(index);
        }
        if resume || personal || relevant_passage {
            preferred = Some(index);
        } else if card.start_quote.is_some() {
            sample.get_or_insert(index);
        }
    }
    if let Some((_, index, article)) = fitting {
        let mut card = pool.remove(index);
        if card.start_quote.is_none() {
            card.start_quote = article
                .as_ref()
                .and_then(|article| super::passages::starting_quote(article, ""));
        }
        return card;
    }
    let index = preferred
        .or(sample)
        .or(other_sample)
        .or_else(|| {
            pool.iter()
                .position(|c| !c.is_external && !c.summary.is_empty())
        })
        .unwrap_or(0);
    let mut card = pool.remove(index);
    card.sample_only = true;
    card
}

fn select<'a>(
    items: &[Value],
    limit: usize,
    budget: Option<i32>,
    excluded: &HashSet<String>,
    load: impl Fn(&str) -> Option<RssArticle>,
    topics: impl Into<Focus<'a>>,
) -> Vec<AssistantPickCard> {
    let mut ids = HashSet::new();
    let mut titles = HashSet::new();
    let mut urls = HashSet::new();
    let mut pool: Vec<_> = items
        .iter()
        .filter_map(to_card)
        .filter(|card| {
            if excluded.contains(&card.id) {
                return false;
            }
            if budget.is_some() {
                return true;
            }
            let title = card
                .title_zh
                .as_ref()
                .unwrap_or(&card.title)
                .trim()
                .to_lowercase();
            let url = card
                .url
                .as_deref()
                .unwrap_or("")
                .split('#')
                .next()
                .unwrap_or("")
                .trim_end_matches('/');
            if ids.contains(&card.id)
                || titles.contains(&title)
                || (!url.is_empty() && urls.contains(url))
            {
                return false;
            }
            ids.insert(card.id.clone());
            titles.insert(title);
            if !url.is_empty() {
                urls.insert(url.to_owned());
            }
            true
        })
        .collect();
    if limit == 0 || pool.is_empty() {
        return Vec::new();
    }
    if let Some(budget) = budget {
        return vec![timed_pick(pool, budget, load, topics.into())];
    }
    let mut selected = vec![pool.remove(0)];
    while !pool.is_empty() && selected.len() < limit {
        let new_source = |item: &AssistantPickCard| {
            selected
                .iter()
                .all(|c| c.source_id != item.source_id || c.source_name != item.source_name)
        };
        let new_kind = |item: &AssistantPickCard| selected.iter().all(|c| c.kind != item.kind);
        // 只比较前三个备选。外部发现与已订阅内容同等参与。
        let index = pool
            .iter()
            .take(3)
            .position(|c| new_source(c) && new_kind(c))
            .or_else(|| pool.iter().take(3).position(new_source))
            .unwrap_or(0);
        selected.push(pool.remove(index));
    }
    selected
}

pub(super) fn collect_recently_pushed_ids(messages: &[AssistantMessage]) -> HashSet<String> {
    messages
        .iter()
        .rev()
        .take(24)
        .flat_map(|m| &m.picks)
        .filter(|p| {
            !matches!(
                p.action_kind.as_deref(),
                Some("compare_source" | super::guided::SOURCE)
            )
        })
        .map(|p| p.id.clone())
        .collect()
}

pub(super) fn recommend(
    state: &SipState,
    messages: &[AssistantMessage],
    filter: &str,
    count: usize,
    budget: Option<i32>,
    seed: u64,
) -> Vec<AssistantPickCard> {
    let excluded = collect_recently_pushed_ids(messages);
    let size = if budget.is_some() { 18 } else { 12 };
    let (topics, avoid_topics) = super::profile::reading_topics(state);
    let events = std::cell::LazyCell::new(|| {
        state
            .rss_read()
            .list_recent_behavior_events(30, 250)
            .unwrap_or_default()
    });
    let feedback = budget.map(|_| {
        let ids = events
            .iter()
            .filter(|e| {
                e.item_kind == "article"
                    && matches!(e.event_type.as_str(), "more_like" | "not_interested")
            })
            .map(|e| e.item_id.as_str())
            .collect::<Vec<_>>();
        let titles = state
            .rss_read()
            .recommendation_articles(&ids)
            .unwrap_or_default();
        FeedbackTopics::from_events(&events, &titles)
    });
    let focus = Focus {
        more: &topics,
        less: &avoid_topics,
        feedback: feedback.as_ref().filter(|f| !f.is_empty()),
    };
    let contextual = budget.is_some() && (focus.active(false) || focus.active(true));
    let load = |id: &str| state.rss_read().get_article(id).ok().flatten();
    let result = if budget.is_some() {
        let previous: Vec<_> = messages
            .iter()
            .rev()
            .take(24)
            .flat_map(|m| &m.picks)
            .filter(|p| p.kind == "article" && excluded.contains(&p.id))
            .filter_map(|p| p.start_quote.as_deref().filter(|s| !s.trim().is_empty()))
            .collect();
        // 只有历史去重会挡住同名新文时才查正文，复核篇数不超过本批规模。
        let mut remaining = size;
        let mut fresh = |id: &str| {
            if remaining == 0 || previous.is_empty() || !focus.active(false) {
                return false;
            }
            remaining -= 1;
            load(id).is_some_and(|a| {
                super::passages::unseen_quote(&a, focus, false, &previous).is_some()
            })
        };
        crate::recommender::timed_candidates(state, size, Some(filter), &excluded, seed, &mut fresh)
    } else {
        crate::recommender::recommend_for_you(state, size, Some(filter), &excluded, seed)
    };
    let Ok(value) = result else { return vec![] };
    let Some(items) = value["items"].as_array() else {
        return vec![];
    };
    let mut cards = select(items, count, budget, &excluded, load, focus);
    for card in &mut cards {
        if budget.is_none() && !card.is_external && card.kind == "article" {
            card.start_quote =
                load(&card.id).and_then(|a| super::passages::starting_quote(&a, &topics));
        }
        // 长文的兴趣词常在正文深处，标题和摘要不含这个词。
        if card.kind == "article"
            && matches!(
                card.reason_code.as_deref(),
                Some("fresh" | "unread" | "recent_topic" | "liked" | "interest")
            )
        {
            if quote_topic(card, &topics).is_some() {
                card.reason_code = Some("interest".into());
                card.reason_tag = "关注领域".into();
            } else if let Some(phrase) = card
                .start_quote
                .as_deref()
                .and_then(|q| focus.feedback?.matches(&card.id, q, false))
            {
                card.reason_code = Some("liked".into());
                card.reason_tag = "你想多看".into();
                card.reason_subject = Some(phrase.to_owned());
                card.reason_detail = format!("你想多看「{phrase}」，这段也谈到了它");
                continue;
            }
        }
        if card.reason_code.as_deref() == Some("interest") {
            let topic = if contextual {
                quote_topic(card, &topics)
            } else {
                super::profile::matching_topic(
                    &topics,
                    &card.title,
                    card.title_zh.as_deref(),
                    &format!(
                        "{}\n{}",
                        card.start_quote.as_deref().unwrap_or(""),
                        card.summary
                    ),
                )
            };
            if let Some(topic) = topic {
                card.reason_subject = Some(topic.to_string());
                card.reason_detail = format!("与你在关注领域中写下的「{topic}」相符");
            }
        } else if card.reason_code.as_deref() == Some("liked")
            && let Some(quote) = &card.start_quote
            && let Some(topic) = super::passages::liked_topic(quote, &card.id, &events)
        {
            card.reason_subject = Some(topic.to_string());
            card.reason_detail = format!("你想多看「{topic}」，这段也谈到了它");
        }
    }
    cards
}

pub(super) fn evidence(card: &AssistantPickCard) -> String {
    let mut facts = vec![card.reason_detail.clone()];
    if let Some(minutes) = card.estimated_minutes {
        facts.push(format!("预计剩余 {minutes} 分钟"));
    }
    if card.sample_only {
        facts.push("仅安排试读，不能保证在给定时间内看完".into());
    }
    if let Some(quote) = &card.start_quote {
        facts.push(format!("可点击定位的原句「{quote}」"));
    }
    if !card.summary.is_empty() {
        facts.push(format!("摘要摘录「{}」", card.summary));
    }
    facts
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" · ")
}

pub(super) fn fallback(picks: &[AssistantPickCard]) -> String {
    picks
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let title = p.title_zh.as_deref().unwrap_or(&p.title);
            let link = best_markdown_link(
                &p.kind,
                &p.id,
                p.url.as_deref(),
                p.is_external,
                p.action_kind.as_deref(),
                title,
            );
            let prompt = match p.action_kind.as_deref() {
                Some("preview_rss") => "看看这个订阅源",
                Some("preview_media") => "听听这个节目",
                Some("discover_book") => "翻翻这本书",
                _ if i > 0 => "换个角度",
                _ if p.kind == "media" => "先听这期",
                _ => "先看这篇",
            };
            let label = title.replace('[', "［").replace(']', "］");
            let why = if !p.reason_detail.is_empty() {
                &p.reason_detail
            } else {
                &p.summary
            };
            if why.is_empty() {
                format!("{prompt} [{label}]({link})")
            } else {
                format!("{prompt} [{label}]({link})。{why}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
#[path = "picks_tests.rs"]
mod tests;
