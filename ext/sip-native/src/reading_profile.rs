/**
 * [INPUT]: reading_preferences 归并用户操作。recommend_terms 提供中英分词。三个本机库提供阅读记录。
 * [OUTPUT]: 仅打开文章不增加兴趣权重。ReadingProfile 计算内容偏好、临时来源降权、主题匹配和理由依据。
 * [POS]: 订阅流和跨媒体推荐共享同一份偏好解释。每个入口独立决定候选、时效与多样性。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_db::BookItem;
use crate::reading_preferences::{
    effective_events, is_source_mute, memory_sections, SOURCE_MUTE_MS,
};
use crate::recommend_terms::{cosine_sim, tokenize, tokenize_with_concepts};
use crate::state::SipState;
use std::collections::{HashMap, HashSet};

type Terms = HashMap<String, f64>;

#[derive(Default)]
pub(crate) struct ReadingProfile {
    pub user_profile: Terms,
    pub memory_pos_vec: Terms,
    pub memory_neg_vec: Terms,
    pub source_pos: Terms,
    pub source_has_hl: HashSet<String>,
    pub muted_sources: HashSet<String>,
    pub reading_book_titles: Vec<(String, Terms)>,
    pub kind_counts: Terms,
    pub signal_count: usize,
    pub top_topics: Vec<String>,
    excluded: HashMap<String, HashSet<String>>,
    liked: Vec<Example>,
    avoided: Vec<Example>,
    saved: Vec<Example>,
}

struct Example {
    id: String,
    title: String,
    tokens: Terms,
    weight: f64,
}

pub(crate) struct TopicMatch<'a> {
    pub factor: f64,
    pub memory: f64,
    pub liked: bool,
    pub saved_title: Option<&'a str>,
}

fn event_strength(action: &str, value: f64) -> f64 {
    match action {
        "highlight" => 3.0,
        "more_like" => 2.4,
        "complete" => 2.0,
        "later" => 1.3,
        "tts" => 1.2,
        "dwell" if value >= 15.0 => ((value.min(1200.0) / 30.0).ln_1p() * 0.85).min(2.2),
        // 文章收藏以当前收藏夹为准，取消收藏后不再给旧事件加分。
        _ => 0.0,
    }
}

fn add_terms(into: &mut Terms, terms: &Terms, weight: f64) {
    for (term, tf) in terms {
        *into.entry(term.clone()).or_default() += tf * weight;
    }
}

pub(crate) fn parse_memory_vectors(markdown: &str) -> (Terms, Terms) {
    let (positive, negative) = memory_sections(markdown);
    (
        tokenize_with_concepts(&positive),
        tokenize_with_concepts(&negative),
    )
}

impl ReadingProfile {
    pub fn load(state: &SipState, books: &[BookItem], now: i64) -> Self {
        // 先取得有界快照。分词与排序期间释放数据库锁。
        let (highlights, events, memory, bookmarks, context) = {
            let db = state.rss_read();
            let highlights = db.list_highlights_limit(300).unwrap_or_default();
            let events = db.list_recent_behavior_events(90, 1000).unwrap_or_default();
            let memory = db.get_sip_settings().ai_memory_markdown;
            let bookmarks = db
                .list_articles(None, None, None, None, true, false, None, 80)
                .unwrap_or_default();
            let ids: Vec<_> = highlights
                .iter()
                .filter(|h| h.source_kind == "article")
                .map(|h| h.source_id.as_str())
                .chain(
                    events
                        .iter()
                        .filter(|e| e.item_kind == "article")
                        .map(|e| e.item_id.as_str()),
                )
                .collect();
            let context = db.recommendation_articles(&ids).unwrap_or_default();
            (highlights, events, memory, bookmarks, context)
        };
        let mut profile = Self {
            kind_counts: HashMap::from([
                ("article".into(), 2.0),
                ("media".into(), 1.2),
                ("book".into(), 1.2),
            ]),
            ..Self::default()
        };
        let days = |at| now.saturating_sub(at).max(0) as f64 / 86_400_000.;
        for ev in effective_events(&events) {
            let article = (ev.item_kind == "article")
                .then(|| context.get(&ev.item_id))
                .flatten();
            let source = article.map(|a| &a.0).unwrap_or(&ev.source_id);
            if is_source_mute(ev) {
                if now.saturating_sub(ev.created_at) < SOURCE_MUTE_MS {
                    profile.muted_sources.insert(source.clone());
                }
                continue;
            }
            let text = if ev.meta_text.trim().is_empty() {
                article.map_or("", |a| a.1.as_str())
            } else {
                ev.meta_text.as_str()
            };
            let decay = (-0.025 * days(ev.created_at)).exp();
            if ev.event_type == "not_interested" || ev.event_type == "more_like" {
                let avoid = ev.event_type == "not_interested";
                let examples = if avoid {
                    &mut profile.avoided
                } else {
                    &mut profile.liked
                };
                // 只按实际用词匹配示例。相邻概念（如市场和加密货币）不等同。
                if examples.len() < 32 && !text.is_empty() {
                    examples.push(Example {
                        id: ev.item_id.clone(),
                        title: String::new(),
                        tokens: tokenize(text),
                        weight: decay,
                    });
                }
                if avoid {
                    profile
                        .excluded
                        .entry(ev.item_kind.clone())
                        .or_default()
                        .insert(ev.item_id.clone());
                    continue;
                }
            }
            let w = event_strength(&ev.event_type, ev.value) * decay;
            if w <= 0. {
                continue;
            }
            add_terms(&mut profile.user_profile, &tokenize_with_concepts(text), w);
            if !source.is_empty() && ev.event_type != "more_like" {
                *profile.source_pos.entry(source.clone()).or_default() += w;
            }
            if let Some(count) = profile.kind_counts.get_mut(&ev.item_kind) {
                *count += w * 0.6;
            }
            profile.signal_count += 1;
        }

        for hl in &highlights {
            if profile.excludes(&hl.source_kind, &hl.source_id) {
                continue;
            }
            let weight = 3. * (-0.015 * days(hl.created_at)).exp();
            let text = format!("{} {} {}", hl.source_title, hl.quote_orig, hl.note);
            add_terms(
                &mut profile.user_profile,
                &tokenize_with_concepts(&text),
                weight,
            );
            if hl.source_kind == "article" {
                if let Some((source, _)) =
                    context.get(&hl.source_id).filter(|(id, _)| !id.is_empty())
                {
                    profile.source_has_hl.insert(source.clone());
                    *profile.source_pos.entry(source.clone()).or_default() += weight;
                }
            }
            if let Some(count) = profile.kind_counts.get_mut(&hl.source_kind) {
                *count += weight / 2.;
            }
            profile.signal_count += 1;
        }
        for a in bookmarks {
            if profile.excludes("article", &a.id) {
                continue;
            }
            let summary = a.summary.chars().take(120).collect::<String>();
            let text = format!(
                "{} {} {}",
                a.title,
                a.title_zh.as_deref().unwrap_or(""),
                summary
            );
            add_terms(
                &mut profile.user_profile,
                &tokenize_with_concepts(&text),
                2.2,
            );
            *profile.source_pos.entry(a.source_id).or_default() += 1.4;
            if profile.saved.len() < 24 && !a.title.is_empty() {
                profile.saved.push(Example {
                    id: a.id,
                    tokens: tokenize(&a.title),
                    title: a.title,
                    weight: 1.,
                });
            }
            profile.signal_count += 1;
        }
        for bk in books
            .iter()
            .filter(|b| b.status == "reading" || b.reading_seconds > 120)
            .take(60)
        {
            if profile.excludes("book", &bk.id) {
                continue;
            }
            let terms = tokenize_with_concepts(&format!(
                "{} {} {}",
                bk.title, bk.author, bk.current_chapter
            ));
            add_terms(&mut profile.user_profile, &terms, 1.5);
            if bk.status != "finished" {
                profile.reading_book_titles.push((bk.title.clone(), terms));
            }
            profile.signal_count += 1;
        }

        (profile.memory_pos_vec, profile.memory_neg_vec) = parse_memory_vectors(&memory);
        if !profile.memory_pos_vec.is_empty() {
            add_terms(&mut profile.user_profile, &profile.memory_pos_vec, 3.6);
            profile.signal_count += 10;
        }
        let mut pairs: Vec<_> = profile.user_profile.into_iter().collect();
        pairs.sort_unstable_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        pairs.truncate(160);
        profile.top_topics = pairs
            .iter()
            .filter(|(k, _)| !k.starts_with("concept:"))
            .take(8)
            .map(|(k, _)| k.clone())
            .collect();
        profile.user_profile = pairs.into_iter().collect();
        profile
    }

    pub fn excludes(&self, kind: &str, id: &str) -> bool {
        self.excluded
            .get(kind)
            .is_some_and(|items| items.contains(id))
    }

    /// 多条偏好分别匹配，避免另一话题的选择稀释已有信号。只引用可定位的收藏标题。
    pub fn match_topic(&self, id: &str, tokens: &Terms) -> TopicMatch<'_> {
        let nearest = |examples: &[Example]| {
            examples
                .iter()
                .enumerate()
                .filter(|(_, e)| e.id != id)
                .map(|(i, e)| (i, cosine_sim(tokens, &e.tokens) * e.weight))
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .unwrap_or((0, 0.))
        };
        let (_, like) = nearest(&self.liked);
        let (_, avoid) = nearest(&self.avoided);
        let (index, saved) = nearest(&self.saved);
        let memory = cosine_sim(tokens, &self.memory_pos_vec);
        let negative = cosine_sim(tokens, &self.memory_neg_vec);
        let affinity = (memory * 0.55).max(like * 0.65).max(saved * 0.35).min(0.5);
        let downrank = (negative * 1.1)
            .max((avoid - 0.06).max(0.) * 1.25)
            .min(0.87);
        TopicMatch {
            factor: (1. + affinity) * (1. - downrank),
            memory,
            liked: like >= 0.18 && like > avoid,
            saved_title: (saved >= 0.22 && saved > avoid).then(|| self.saved[index].title.as_str()),
        }
    }
}

#[cfg(test)]
mod memory_tests {
    use super::*;

    #[test]
    fn parse_memory_vectors_splits_positive_negative_and_ignores_style_sections() {
        let md = r#"
# 我的阅读记忆
## 关注领域
- AI Agent 工程实践、Rust 原生开发
## 不想看 / 降权方向
- 标题党情绪宣泄、低密度软文
## 伴读与回答风格
- 先给结论再给证据
"#;
        let (pos, neg) = parse_memory_vectors(md);
        assert!(pos.contains_key("agent"));
        assert!(pos.contains_key("rust"));
        assert!(!pos.contains_key("结论"));
        assert!(neg.contains_key("软文") || neg.contains_key("宣泄"));
        assert!(!neg.contains_key("rust"));
    }
}
