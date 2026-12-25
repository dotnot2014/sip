//! [INPUT]: recommender 提供排好优先级的候选和已展示编号。限时入口按需核对新原句。
//! [OUTPUT]: 返回一批按来源与内容去重的推荐。限时单选保留同批同名文章，始终排除已展示链接的转载。
//! [POS]: 推荐层只核对标题、导语、期号和链接。是否有新原句由学习助理判断。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Candidate, RecommendedItem};
use crate::{
    reading_preferences::normalize_ts_ms,
    recommend_terms::{cosine_sim, report_headline, tokenize},
    state::SipState,
};
use anyhow::Result;
use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};

pub(super) struct ArticleText {
    published_ts: i64,
    headline: String,
    title: HashMap<String, f64>,
    installment: Option<String>,
    lead: String,
    summary_terms: OnceCell<HashMap<String, f64>>,
}

impl ArticleText {
    pub(super) fn new(title: &str, summary: &str, published_ts: i64) -> Option<Self> {
        if published_ts <= 0 || summary.trim().is_empty() {
            return None;
        }
        // 分词会丢弃纯数字。连载共用导语时，另行保留期号。
        static ISSUE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(
                r"(?i)第\s*([0-9零〇一二三四五六七八九十百千]+)\s*[期篇章节讲集回卷]|\b(?:part|chapter|episode|issue)\s*#?(\d+)\b",
            )
            .expect("连载期号表达式")
        });
        let installment = ISSUE
            .captures(title)
            .and_then(|m| m.get(1).or_else(|| m.get(2)).map(|n| n.as_str().to_owned()));
        let headline = report_headline(title);
        Some(Self {
            published_ts,
            headline: headline.to_owned(),
            title: tokenize(headline),
            installment,
            lead: summary.trim().chars().take(320).collect(),
            summary_terms: OnceCell::new(),
        })
    }

    fn same_report(&self, other: &Self) -> bool {
        const THREE_DAYS_MS: u64 = 3 * 86_400_000;
        if self.published_ts.abs_diff(other.published_ts) > THREE_DAYS_MS
            || matches!((&self.installment, &other.installment), (Some(a), Some(b)) if a != b)
        {
            return false;
        }
        // 一句导语常不足 14 个有效词。此时只接受完整主标题和导语的双重匹配。
        if self.headline == other.headline
            && self.lead == other.lead
            && title_key(&self.headline).is_some()
            && self.lead.chars().take(24).count() == 24
        {
            return true;
        }
        if cosine_sim(&self.title, &other.title) < 0.34 {
            return false;
        }
        let a = self.summary_terms.get_or_init(|| tokenize(&self.lead));
        let b = other.summary_terms.get_or_init(|| tokenize(&other.lead));
        a.len().min(b.len()) >= 14 && cosine_sim(a, b) >= 0.54
    }
}

#[derive(Default)]
pub(super) struct ShownArticles {
    titles: HashSet<String>,
    links: HashSet<String>,
    reports: Vec<ArticleText>,
}

impl ShownArticles {
    pub(super) fn load(state: &SipState, ids: &HashSet<String>) -> Result<Self> {
        let mut shown = Self::default();
        if ids.is_empty() {
            return Ok(shown);
        }
        // 已打开的文章退出未读候选池，仍按本轮展示的文章编号比对。
        let db = state.rss_read();
        let mut query = db.conn().prepare_cached(
            "SELECT title, rewrite_title, summary, published_ts, link FROM articles
             WHERE id IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = query.query([serde_json::to_string(ids)?])?;
        while let Some(row) = rows.next()? {
            let title: String = row.get(0)?;
            let rewrite: Option<String> = row.get(1)?;
            let summary: String = row.get(2)?;
            let time = normalize_ts_ms(row.get(3)?);
            shown
                .titles
                .extend(title_key(rewrite.as_deref().unwrap_or(&title)));
            shown.links.insert(row.get(4)?);
            shown
                .reports
                .extend(ArticleText::new(&title, &summary, time));
        }
        Ok(shown)
    }
}

// 同一长标题跨源转载只留一条。短标题（如「周报」）按实际链接区分。
fn title_key(title: &str) -> Option<String> {
    let text: String = title
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    (text.chars().count() >= 8).then_some(text)
}

fn http_link(candidate: &Candidate) -> Option<&str> {
    candidate
        .link
        .as_deref()
        .filter(|link| link.starts_with("https://") || link.starts_with("http://"))
}

pub(super) fn select_batch(
    mut candidates: Vec<Candidate>,
    limit: usize,
    has_history: bool,
    shown: &ShownArticles,
    mut fresh_passage: Option<&mut dyn FnMut(&str) -> bool>,
) -> (Vec<RecommendedItem>, bool) {
    let timed = fresh_passage.is_some();
    candidates.sort_by(|a, b| {
        a.seen_in_session
            .cmp(&b.seen_in_session)
            .then_with(|| a.item.is_external.cmp(&b.item.is_external))
            .then_with(|| b.base_score.total_cmp(&a.base_score))
            .then_with(|| a.item.id.cmp(&b.item.id))
    });
    let title_keys: Vec<_> = candidates
        .iter()
        .map(|c| title_key(&c.item.title))
        .collect();
    let titles_with_summary: HashSet<_> = candidates
        .iter()
        .zip(&title_keys)
        .filter(|(c, _)| c.article_text.is_some() && !c.seen_in_session)
        .filter_map(|(_, key)| key.as_deref())
        .collect();
    let mut titles = HashSet::new();
    let mut urls = HashSet::new();
    let mut remaining: Vec<_> = candidates
        .iter()
        .enumerate()
        .filter_map(|(i, c)| {
            let url = http_link(c);
            let title = title_keys[i].as_deref();
            let local_article = c.item.kind == "article" && !c.item.is_external;
            if !c.seen_in_session && local_article {
                if url.is_some_and(|link| shown.links.contains(link)) {
                    return None;
                }
                let similar = title.is_some_and(|key| shown.titles.contains(key))
                    || c.article_text.as_ref().is_some_and(|report| {
                        shown
                            .reports
                            .iter()
                            .any(|previous| report.same_report(previous))
                    });
                // 换了关注词后，同名文章还可能有值得看的新原句。只有限时入口能复核。
                if similar
                    && !fresh_passage
                        .as_mut()
                        .is_some_and(|verify| verify(&c.item.id))
                {
                    return None;
                }
                if !timed
                    && c.article_text.is_none()
                    && title.is_some_and(|key| titles_with_summary.contains(key))
                {
                    return None;
                }
            }
            if url.is_some_and(|link| !urls.insert(link)) {
                return None;
            }
            // 限时单选只展示一项。保留本批同名原文，交给助理比较可读时长与段落。
            if timed && local_article {
                return Some(i);
            }
            title
                .is_none_or(|key| titles.insert((c.item.kind.as_str(), key)))
                .then_some(i)
        })
        .collect();
    let mut cycled = false;
    let mut items = Vec::with_capacity(limit);
    let mut picked: HashMap<&str, usize> = HashMap::new();
    let mut outside = 0;
    let mut similarity = vec![0.0_f64; candidates.len()];

    // 每轮只增量比较刚入选的一篇。单一来源时允许补位，避免用目录挤掉未读订阅。
    while items.len() < limit && !remaining.is_empty() {
        let slot = items.len();
        let mut fresh = remaining
            .iter()
            .filter(|&&i| !candidates[i].seen_in_session);
        cycled |= has_history && fresh.clone().count() < limit - slot;
        let local = fresh.any(|&i| !candidates[i].item.is_external);
        let require_local = local && (slot == 0 || outside >= limit / 3);
        let explore = slot % 6 == 5;
        let mut best = None;
        let mut best_score = f64::NEG_INFINITY;
        for (pos, &i) in remaining.iter().enumerate() {
            let c = &candidates[i];
            if (require_local && c.item.is_external) || (c.seen_in_session && !cycled) {
                continue;
            }
            let count = picked
                .get(c.item.source_id.as_str())
                .copied()
                .unwrap_or_default();
            let diversity = if explore { 0.48 } else { 0.22 };
            let repeat = if c.seen_in_session { 1.5 } else { 0. };
            let score =
                c.base_score - diversity * similarity[i] - (count as f64 * 0.08).min(0.32) - repeat;
            if score > best_score {
                best_score = score;
                best = Some(pos);
            }
        }
        let Some(pos) = best else {
            break;
        };
        let i = remaining.swap_remove(pos);
        let chosen = &candidates[i];
        let mut item = chosen.item.clone();
        if item.is_external {
            outside += 1;
        }
        item.serendipity |= explore;
        *picked.entry(&chosen.item.source_id).or_default() += 1;
        items.push(item);
        if items.len() < limit {
            remaining.retain(|&j| {
                let next = &candidates[j];
                if !timed
                    && chosen
                        .article_text
                        .as_ref()
                        .zip(next.article_text.as_ref())
                        .is_some_and(|(a, b)| a.same_report(b))
                {
                    return false;
                }
                similarity[j] = similarity[j].max(cosine_sim(&chosen.tokens, &next.tokens));
                true
            });
        }
    }
    cycled |= has_history && items.len() < limit;
    (items, cycled)
}
