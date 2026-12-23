/**
 * [INPUT]: reading_profile 合并本机阅读偏好。episode_query 返回未播完单集。recommend_pool 提供可预览的外部内容。
 * [OUTPUT]: recommend_for_you 对同轮已展示和本批文章核对主标题、连载期号、导语原文和发布时间。短摘要要求主标题和导语均匹配。record_event 写入成功后刷新画像。
 * [POS]: 为你推荐与 MCP 共用的本机排序。保留订阅与书架入口。发现内容补足空位。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::episode_query;
use crate::reading_preferences::normalize_ts_ms;
use crate::reading_profile::ReadingProfile;
use crate::recommend_pool::{collect_external_candidates, stable_hash};
use crate::recommend_terms::{cosine_sim, report_headline, tokenize, tokenize_with_concepts};
use crate::state::SipState;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecommendedItem {
    pub id: String,
    /// "article" | "media" | "book"
    pub kind: String,
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    pub title_zh: Option<String>,
    pub summary: String,
    pub cover: Option<String>,
    pub published_ts: i64,
    pub duration_sec: Option<i64>,
    pub progress: f64,
    pub has_rewrite: bool,
    pub has_translation: bool,
    pub is_bookmarked: bool,
    pub score: f64,
    pub reason_tag: String,
    pub reason_detail: String,
    pub serendipity: bool,
    pub is_external: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action_url: Option<String>,
}

struct Candidate {
    item: RecommendedItem,
    tokens: HashMap<String, f64>,
    length_chars: usize,
    is_qiaomu_curated: bool,
    base_score: f64,
    seen_in_session: bool,
    ext_prior: f64,
    link: Option<String>,
    has_transcript: bool,
    article_text: Option<ArticleText>,
}

struct ArticleText {
    published_ts: i64,
    headline: String,
    title: HashMap<String, f64>,
    installment: Option<String>,
    lead: String,
    summary_terms: OnceCell<HashMap<String, f64>>,
}

impl ArticleText {
    fn new(title: &str, summary: &str, published_ts: i64) -> Option<Self> {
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
struct ShownArticles {
    titles: HashSet<String>,
    links: HashSet<String>,
    reports: Vec<ArticleText>,
}

impl ShownArticles {
    fn load(state: &SipState, ids: &HashSet<String>) -> Result<Self> {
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

pub fn record_event(
    state: &SipState,
    item_id: &str,
    item_kind: &str,
    source_id: &str,
    event_type: &str,
    value: f64,
    meta_text: &str,
) -> Result<Value> {
    if item_id.trim().is_empty() || event_type.trim().is_empty() {
        return Ok(json!({ "ok": false }));
    }
    state.rss_db.lock().record_behavior_event(
        item_id.trim(),
        item_kind.trim(),
        source_id.trim(),
        event_type.trim(),
        value,
        meta_text.trim(),
    )?;
    state.invalidate_stream_profile_cache();
    Ok(json!({ "ok": true }))
}

pub fn recommend_for_you(
    state: &SipState,
    limit: usize,
    kind_filter: Option<&str>,
    exclude_ids: &HashSet<String>,
    seed: u64,
) -> Result<Value> {
    let t0 = Instant::now();
    let now_ms = chrono::Utc::now().timestamp_millis();
    let limit = limit.clamp(6, 40);
    let mut candidates: Vec<Candidate> = Vec::new();
    let allow_article =
        kind_filter.is_none() || kind_filter == Some("all") || kind_filter == Some("article");
    let allow_media =
        kind_filter.is_none() || kind_filter == Some("all") || kind_filter == Some("media");
    let allow_book =
        kind_filter.is_none() || kind_filter == Some("all") || kind_filter == Some("book");

    // Track 7-day source posting volume to gently dampen ultra-noisy feeds
    let articles = if allow_article {
        state
            .rss_read()
            .list_articles(Some("all"), None, None, None, false, true, None, 500)?
    } else {
        Vec::new()
    };
    let books = state.book_db.lock().list_books().unwrap_or_default();
    let profile = ReadingProfile::load(state, &books, now_ms);
    let signal_count = profile.signal_count;
    let cold_start = signal_count < 18;
    let total_kind = profile.kind_counts.values().sum::<f64>().max(1.0);
    let top_topics = &profile.top_topics;
    let user_profile = &profile.user_profile;
    let week_ago_ms = now_ms - 7_i64 * 86_400_000;
    let mut source_week_freq: HashMap<String, usize> = HashMap::new();
    for a in &articles {
        if normalize_ts_ms(a.published_ts) >= week_ago_ms {
            *source_week_freq.entry(a.source_id.clone()).or_insert(0) += 1;
        }
    }

    if allow_article {
        for a in &articles {
            if profile.excludes("article", &a.id) {
                continue;
            }
            let text = format!(
                "{} {} {} {}",
                a.rewrite_title.as_deref().unwrap_or(""),
                a.title_zh.as_deref().unwrap_or(""),
                a.title,
                a.summary
            );
            let len_chars = a.summary.chars().count()
                + a.content_html.as_deref().map(|s| s.len() / 3).unwrap_or(0);
            let pub_ms = normalize_ts_ms(a.published_ts);
            candidates.push(Candidate {
                link: Some(a.link.clone()),
                item: RecommendedItem {
                    id: a.id.clone(),
                    kind: "article".into(),
                    source_id: a.source_id.clone(),
                    source_name: a.source_name.clone(),
                    title: a.rewrite_title.clone().unwrap_or_else(|| a.title.clone()),
                    title_zh: a.title_zh.clone(),
                    summary: a.summary.clone(),
                    cover: a.image.clone(),
                    published_ts: pub_ms,
                    duration_sec: None,
                    progress: if a.is_read { 1.0 } else { 0.0 },
                    has_rewrite: a.has_rewrite,
                    has_translation: a.has_translation,
                    is_bookmarked: a.is_bookmarked,
                    score: 0.0,
                    reason_tag: String::new(),
                    reason_detail: String::new(),
                    serendipity: false,
                    is_external: false,
                    action_kind: None,
                    action_url: None,
                },
                has_transcript: false,
                article_text: ArticleText::new(&a.title, &a.summary, pub_ms),
                tokens: tokenize_with_concepts(&text),
                length_chars: len_chars,
                is_qiaomu_curated: a.origin == "qiaomu",
                base_score: 0.0,
                seen_in_session: exclude_ids.contains(&a.id),
                ext_prior: 0.0,
            });
        }
    }

    if allow_media {
        for (ep, favorite) in episode_query::unread_recommendations(state)? {
            if profile.excludes("media", &ep.id) {
                continue;
            }
            let summary = ep
                .notes
                .as_deref()
                .unwrap_or("")
                .replace('\n', " ")
                .chars()
                .take(180)
                .collect::<String>();
            let text = format!(
                "{} {} {}",
                ep.title,
                ep.show_title.as_deref().unwrap_or(""),
                summary
            );
            let pub_ms = ep.published.map(normalize_ts_ms).unwrap_or(0);
            let progress = match (ep.duration, ep.progress) {
                (Some(d), p) if d > 0.0 => (p as f64 / d).clamp(0.0, 1.0),
                _ => 0.0,
            };
            candidates.push(Candidate {
                link: ep.link.clone(),
                item: RecommendedItem {
                    id: ep.id.clone(),
                    kind: "media".into(),
                    source_id: ep.show_id.clone(),
                    source_name: ep.show_title.clone().unwrap_or_else(|| "视频与播客".into()),
                    title: ep.title.clone(),
                    title_zh: None,
                    summary,
                    cover: ep.cover.clone(),
                    published_ts: pub_ms,
                    duration_sec: ep.duration.map(|d| d.round() as i64),
                    progress,
                    has_rewrite: ep.deep,
                    has_translation: false,
                    is_bookmarked: favorite,
                    score: 0.0,
                    reason_tag: String::new(),
                    reason_detail: String::new(),
                    serendipity: false,
                    is_external: false,
                    action_kind: None,
                    action_url: None,
                },
                has_transcript: ep.has_transcript,
                article_text: None,
                tokens: tokenize_with_concepts(&text),
                length_chars: 1800,
                is_qiaomu_curated: false,
                base_score: 0.0,
                seen_in_session: exclude_ids.contains(&ep.id),
                ext_prior: 0.0,
            });
        }
    }

    if allow_book {
        for bk in &books {
            if profile.excludes("book", &bk.id) || bk.status == "finished" {
                continue;
            }
            let summary = if !bk.current_chapter.is_empty() {
                format!(
                    "上次读到：{} · {}%",
                    bk.current_chapter,
                    (bk.progress_fraction * 100.0).round() as i64
                )
            } else {
                format!(
                    "{} · {} 格式电子书，随时沉浸精读",
                    if bk.author.is_empty() {
                        "书架藏书"
                    } else {
                        &bk.author
                    },
                    bk.format.to_uppercase()
                )
            };
            let text = format!("{} {} {}", bk.title, bk.author, bk.current_chapter);
            candidates.push(Candidate {
                link: None,
                item: RecommendedItem {
                    id: bk.id.clone(),
                    kind: "book".into(),
                    source_id: format!("book:{}", bk.id),
                    source_name: if bk.author.is_empty() {
                        "书架".into()
                    } else {
                        bk.author.clone()
                    },
                    title: bk.title.clone(),
                    title_zh: None,
                    summary,
                    cover: bk.cover_path.clone(),
                    published_ts: normalize_ts_ms(bk.last_read_at.max(bk.added_at)),
                    duration_sec: None,
                    progress: bk.progress_fraction,
                    has_rewrite: false,
                    has_translation: false,
                    is_bookmarked: bk.highlight_count > 0,
                    score: 0.0,
                    reason_tag: String::new(),
                    reason_detail: String::new(),
                    serendipity: false,
                    is_external: false,
                    action_kind: None,
                    action_url: None,
                },
                has_transcript: false,
                article_text: None,
                tokens: tokenize_with_concepts(&text),
                length_chars: 3000,
                is_qiaomu_curated: false,
                base_score: 0.0,
                seen_in_session: exclude_ids.contains(&bk.id),
                ext_prior: 0.0,
            });
        }
    }

    // 3d. Enrich with External Discovery Pool (unsubscribed blogs/WeChat, 184 SubCast picks, embedded Hacker Books)
    let external_cands = collect_external_candidates(
        state,
        allow_article,
        allow_media,
        allow_book,
        seed,
        exclude_ids,
    );
    for ext in external_cands {
        if profile.excludes(&ext.kind, &ext.id) {
            continue;
        }
        let seen_flag = exclude_ids.contains(&ext.id);
        candidates.push(Candidate {
            link: Some(ext.action_url.clone()),
            item: RecommendedItem {
                id: ext.id,
                kind: ext.kind,
                source_id: ext.source_id,
                source_name: ext.source_name,
                title: ext.title,
                title_zh: ext.title_zh,
                summary: ext.summary,
                cover: ext.cover,
                published_ts: 0,
                duration_sec: None,
                progress: 0.0,
                has_rewrite: false,
                has_translation: false,
                is_bookmarked: false,
                score: 0.0,
                reason_tag: ext.reason_tag,
                reason_detail: ext.reason_detail,
                serendipity: true,
                is_external: true,
                action_kind: Some(ext.action_kind),
                action_url: Some(ext.action_url),
            },
            tokens: tokenize_with_concepts(&ext.corpus_text),
            has_transcript: false,
            article_text: None,
            length_chars: 1400,
            is_qiaomu_curated: false,
            base_score: 0.0,
            seen_in_session: seen_flag,
            ext_prior: ext.quality_prior,
        });
    }

    let pool_size = candidates.len();
    if candidates.is_empty() {
        return Ok(json!({
            "items": [],
            "coldStart": cold_start,
            "signalCount": signal_count,
            "topTopics": top_topics,
            "computedMs": t0.elapsed().as_millis() as u64,
            "poolSize": 0,
            "cycled": false,
        }));
    }

    // 4. Compute IDF across candidate corpus and apply IDF weights
    let doc_count = candidates.len() as f64;
    let mut df: HashMap<String, f64> = HashMap::new();
    for c in &candidates {
        for k in c.tokens.keys() {
            *df.entry(k.clone()).or_insert(0.0) += 1.0;
        }
    }
    for c in &mut candidates {
        for (k, v) in c.tokens.iter_mut() {
            let idf = ((doc_count + 1.0) / (df.get(k).copied().unwrap_or(1.0) + 1.0)).ln() + 1.0;
            *v *= idf;
        }
    }

    // 5. Score every candidate
    for c in &mut candidates {
        let pos = profile
            .source_pos
            .get(&c.item.source_id)
            .copied()
            .unwrap_or(0.0);
        let prior = if c.is_qiaomu_curated { 0.62 } else { 0.55 };
        // Bayesian smoothed source affinity
        let w_source = ((prior * 3.0 + pos) / (3.0 + pos)).clamp(0.08, 1.0);

        let sim_topic = if cold_start && user_profile.is_empty() {
            0.45
        } else {
            // Boost cosine slightly so meaningful overlap (0.15-0.45) maps cleanly to [0.35, 1.0]
            (cosine_sim(&c.tokens, user_profile) * 2.4).clamp(0.0, 1.0)
        };

        // Preferred length score (sweet spot: 400..4000 chars)
        let w_length = if c.length_chars >= 260 && c.length_chars <= 5000 {
            1.0
        } else if c.length_chars > 5000 {
            0.82
        } else {
            0.68
        };

        // Media kind preference
        let w_kind = (profile
            .kind_counts
            .get(c.item.kind.as_str())
            .copied()
            .unwrap_or(1.0)
            / total_kind
            * 1.8)
            .clamp(0.45, 1.0);

        // Frequency dampening for hyper-active sources
        let week_n = source_week_freq
            .get(&c.item.source_id)
            .copied()
            .unwrap_or(1) as f64;
        let w_novelty = (1.0 / (1.0 + (week_n - 5.0).max(0.0) * 0.08)).clamp(0.58, 1.0);

        let age_hours = ((now_ms - c.item.published_ts).max(0) as f64) / 3_600_000.0;
        let decay = match c.item.kind.as_str() {
            "article" => (-0.029 * age_hours.min(240.0)).exp().max(0.18),
            "media" => (-0.014 * age_hours.min(360.0)).exp().max(0.25),
            "book" => {
                if c.item.progress > 0.01 {
                    0.96
                } else {
                    0.84
                }
            }
            _ => 0.7,
        };

        let penalty = if profile.muted_sources.contains(&c.item.source_id) {
            0.15
        } else {
            1.
        };
        let quality_bonus = if c.item.has_rewrite || c.item.has_translation {
            1.08
        } else {
            1.0
        };
        let topic = profile.match_topic(&c.item.id, &c.tokens);
        let raw = if c.item.is_external {
            let ext_base = 0.52 * c.ext_prior + 0.34 * sim_topic + 0.14 * w_kind;
            ext_base * 0.88
        } else if cold_start {
            (0.45 * w_source + 0.20 * sim_topic + 0.20 * w_novelty + 0.15 * w_kind)
                * (0.45 + 0.55 * decay)
        } else {
            (0.32 * w_source
                + 0.33 * sim_topic
                + 0.15 * w_length
                + 0.10 * w_kind
                + 0.10 * w_novelty)
                * (0.35 + 0.65 * decay)
        };

        // Deterministic per-batch exploration jitter when user clicks "换一批"
        let seed_boost = if seed > 0 {
            ((stable_hash(&c.item.id, seed) % 1000) as f64 / 1000.0) * 0.18
        } else {
            0.0
        };

        c.base_score = (raw * quality_bonus + seed_boost) * penalty * topic.factor;
        c.item.score = (c.base_score * 100.0).round() / 100.0;

        if topic.liked {
            c.item.reason_tag = "你想多看的主题".into();
            c.item.reason_detail = "与你选过「多看这类」的内容主题相近".into();
        } else if let Some(title) = topic.saved_title {
            c.item.reason_tag = "延伸阅读".into();
            c.item.reason_detail = format!(
                "与你收藏的《{}》主题相近",
                title.chars().take(52).collect::<String>()
            );
        } else if topic.memory >= 0.14 {
            c.item.reason_tag = "关注领域".into();
            c.item.reason_detail = "与阅读记忆中列出的关注领域相符".into();
        } else if c.item.is_external {
            // 保留发现目录提供的来源、试读或试听说明。
            continue;
        } else if c.item.kind == "book" && c.item.progress > 0.01 {
            c.item.reason_tag = "继续阅读".into();
            c.item.reason_detail = format!("上次读到 {:.0}%，可从原处继续", c.item.progress * 100.);
        } else if c.item.kind == "book" {
            c.item.reason_tag = "来自书架".into();
            c.item.reason_detail = "从书架中尚未读完的书里选出".into();
        } else if let Some((title, _)) = profile
            .reading_book_titles
            .iter()
            .find(|(_, terms)| cosine_sim(&c.tokens, terms) >= 0.16)
        {
            c.item.reason_tag = "在读延伸".into();
            c.item.reason_detail = format!("与你在读的《{title}》主题相近");
        } else if profile.source_has_hl.contains(&c.item.source_id) {
            c.item.reason_tag = "曾有划线".into();
            c.item.reason_detail = format!("你曾在「{}」的文章中划线", c.item.source_name);
        } else if sim_topic >= 0.42 && !user_profile.is_empty() {
            c.item.reason_tag = "话题相近".into();
            c.item.reason_detail = "与近期阅读记录中的主题相近".into();
        } else if c.has_transcript {
            c.item.reason_tag = "已有字幕".into();
            c.item.reason_detail = "播放时可对照字幕阅读".into();
        } else if c.item.has_rewrite {
            c.item.reason_tag = "附有精读".into();
            c.item.reason_detail = "可打开精读查看要点".into();
        } else if c.item.kind == "media" {
            c.item.reason_tag = if c.item.progress > 0. {
                "继续播放"
            } else {
                "尚未播放"
            }
            .into();
            c.item.reason_detail = c.item.source_name.clone();
        } else {
            c.item.reason_tag = if age_hours <= 24. {
                "最近更新"
            } else {
                "未读文章"
            }
            .into();
            c.item.reason_detail = format!("来自「{}」的未读文章", c.item.source_name);
        }
    }

    let shown = if allow_article {
        ShownArticles::load(state, exclude_ids)?
    } else {
        ShownArticles::default()
    };
    let (items, cycled) = select_batch(candidates, limit, !exclude_ids.is_empty(), &shown);
    Ok(json!({
        "items": items,
        "coldStart": cold_start,
        "signalCount": signal_count,
        "topTopics": top_topics,
        "computedMs": t0.elapsed().as_millis() as u64,
        "poolSize": pool_size,
        "cycled": cycled,
    }))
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

fn select_batch(
    mut candidates: Vec<Candidate>,
    limit: usize,
    has_history: bool,
    shown: &ShownArticles,
) -> (Vec<RecommendedItem>, bool) {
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
            if !c.seen_in_session
                && c.item.kind == "article"
                && !c.item.is_external
                && (url.is_some_and(|link| shown.links.contains(link))
                    || title.is_some_and(|key| {
                        shown.titles.contains(key)
                            || (c.article_text.is_none() && titles_with_summary.contains(key))
                    })
                    || c.article_text.as_ref().is_some_and(|report| {
                        shown
                            .reports
                            .iter()
                            .any(|previous| report.same_report(previous))
                    }))
            {
                return None;
            }
            if url.is_some_and(|link| !urls.insert(link)) {
                return None;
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
                if chosen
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
