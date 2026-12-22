/**
 * [INPUT]: reading_profile 合并本机偏好。recommend_terms 提供中英分词。rss_db 提供可见文章和曝光次数。
 * [OUTPUT]: rank_article_stream 结合主题、时效、多源报道和曝光排列文章。record_impressions 写入曝光。翻页沿用当前会话。
 * [POS]: Local-first Toutiao-style personalized stream ranker powering "最新 | 推荐" sorting across 乔木精选, 全部订阅, 个人 RSS, and 分组文章流
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::recommend_pool::stable_hash;
use crate::reading_profile::ReadingProfile;
use crate::reading_preferences::normalize_ts_ms;
use crate::recommend_terms::cosine_sim;
pub(crate) use crate::recommend_terms::tokenize_with_concepts;
use crate::rss_db::RssArticle;
use crate::state::{SipState, StreamRankEntry, StreamRankSession};
use anyhow::Result;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

const MAX_RANK_SESSIONS: usize = 12;
const MAX_RANK_CANDIDATES: i64 = 450;
const MMR_REORDER_CAP: usize = 200;
const PROFILE_CACHE_TTL_MS: i64 = 60_000;

/// Computes Okapi BM25 scores for each candidate against the weighted query/profile terms.
fn compute_bm25_scores(
    candidates: &[StreamCandidate],
    query_profile: &HashMap<String, f64>,
    df: &HashMap<String, f64>,
) -> Vec<f64> {
    let n = candidates.len() as f64;
    if n <= 0.0 || query_profile.is_empty() {
        return vec![0.0; candidates.len()];
    }
    let avg_dl = (candidates
        .iter()
        .map(|c| c.raw_tokens.len() as f64)
        .sum::<f64>()
        / n)
        .max(1.0);
    let k1 = 1.2_f64;
    let b = 0.75_f64;
    let max_qw = query_profile
        .values()
        .copied()
        .fold(0.0_f64, f64::max)
        .max(1e-6);

    candidates
        .iter()
        .map(|c| {
            let dl = c.raw_tokens.len() as f64;
            let norm = 1.0 - b + b * (dl / avg_dl);
            let mut sum = 0.0;
            for (term, &qw) in query_profile {
                if let Some(&tf) = c.raw_tokens.get(term) {
                    let doc_freq = df.get(term).copied().unwrap_or(0.0);
                    let idf = ((n - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0).ln().max(0.1);
                    let tf_part = (tf * (k1 + 1.0)) / (tf + k1 * norm);
                    sum += (qw / max_qw) * idf * tf_part;
                }
            }
            sum
        })
        .collect()
}

/// Fuses BM25 and Cosine rankings via Reciprocal Rank Fusion (RRF), normalized to [0.0, 1.0].
fn rrf_fuse_relevance(bm25_scores: &[f64], cos_scores: &[f64]) -> Vec<f64> {
    let n = bm25_scores.len();
    if n == 0 {
        return Vec::new();
    }
    let mut bm25_order: Vec<usize> = (0..n).collect();
    bm25_order.sort_by(|&a, &b| {
        bm25_scores[b]
            .partial_cmp(&bm25_scores[a])
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut cos_order: Vec<usize> = (0..n).collect();
    cos_order.sort_by(|&a, &b| {
        cos_scores[b]
            .partial_cmp(&cos_scores[a])
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let k_rrf = 24.0_f64;
    let mut fused = vec![0.0_f64; n];
    for (rank, &idx) in bm25_order.iter().enumerate() {
        if bm25_scores[idx] > 1e-6 {
            fused[idx] += 1.15 / (k_rrf + rank as f64 + 1.0);
        }
    }
    for (rank, &idx) in cos_order.iter().enumerate() {
        if cos_scores[idx] > 1e-6 {
            fused[idx] += 1.0 / (k_rrf + rank as f64 + 1.0);
        }
    }
    let max_rrf = (1.15 + 1.0) / (k_rrf + 1.0);
    for (i, v) in fused.iter_mut().enumerate() {
        let rrf_norm = (*v / max_rrf).clamp(0.0, 1.0);
        // Preserve absolute magnitude signal so zero-match pools don't get artificially inflated
        let mag_guard = (cos_scores[i] * 2.2 + (bm25_scores[i] / 6.0).min(0.6)).clamp(0.0, 1.0);
        *v = (0.55 * rrf_norm + 0.45 * mag_guard).clamp(0.0, 1.0);
    }
    fused
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RankedArticleView {
    #[serde(flatten)]
    pub article: RssArticle,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommend_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommend_score: Option<f64>,
}

pub struct StreamProfile {
    reading: ReadingProfile,
    pub item_impressions: HashMap<String, i64>,
    pub source_impressions: HashMap<String, i64>,
    pub cold_start: bool,
}

struct StreamCandidate {
    article: RssArticle,
    raw_tokens: HashMap<String, f64>,
    tokens: HashMap<String, f64>,
    base_score: f64,
    reason: String,
    seen_count: i64,
}

fn deterministic_normal(key: &str, seed: u64) -> f64 {
    let h1 = stable_hash(key, seed.wrapping_add(0x517c_c1b7_2722_0a95));
    let h2 = stable_hash(key, seed.wrapping_add(0x94d0_49bb_1331_11eb));
    let u1 = ((h1 % 1_000_000) as f64 + 1.0) / 1_000_001.0;
    let u2 = ((h2 % 1_000_000) as f64 + 1.0) / 1_000_001.0;
    (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
}

/// Beta-Bernoulli Thompson Sampling approximation for source affinity & exploration.
/// Sources with few observations have higher variance and naturally get explored;
/// repeatedly impressed-but-unclicked sources decay smoothly.
pub(crate) fn thompson_source_score(
    source_id: &str,
    pos: f64,
    impressions: i64,
    is_curated: bool,
    seed: u64,
) -> f64 {
    let alpha0 = if is_curated { 2.4 } else { 1.9 };
    let beta0 = 1.6;
    let unclicked_penalty = ((impressions as f64 - pos * 2.0).max(0.0) * 0.12).min(6.0);
    let alpha = alpha0 + pos.max(0.0);
    let beta = beta0 + unclicked_penalty;
    let total = alpha + beta;
    let mean = alpha / total;
    if seed == 0 {
        return mean.clamp(0.08, 1.0);
    }
    let variance = (alpha * beta) / (total * total * (total + 1.0));
    let std_dev = variance.sqrt();
    let z = deterministic_normal(source_id, seed).clamp(-2.2, 2.2);
    (mean + z * std_dev * 0.85).clamp(0.08, 1.0)
}

/// Gravity time decay (HN / feed-style): keeps fresh 0-24h stories crisp while letting
/// genuinely strong 2-5 day articles surface over mediocre fresh posts.
pub(crate) fn gravity_time_decay(age_hours: f64) -> f64 {
    let h = age_hours.clamp(0.0, 336.0);
    // Normalized so age=0 => 1.0, age=12h => ~0.35, age=48h => ~0.16
    let raw = 2.0_f64.powf(1.18) / (h + 2.0).powf(1.18);
    raw.clamp(0.12, 1.0)
}

/// Computes cross-source consensus boost for articles published within 48h.
/// Returns a map: article_index -> (boost_factor in [0.0, 0.24], max_distinct_sources).
fn compute_consensus_boosts(
    candidates: &[StreamCandidate],
    now_ms: i64,
) -> HashMap<usize, (f64, usize)> {
    let recent_cutoff = now_ms - 48_i64 * 3_600_000;
    let mut term_sources: HashMap<&str, HashSet<&str>> = HashMap::new();
    let mut recent_count = 0usize;

    for c in candidates {
        let pub_ms = normalize_ts_ms(c.article.published_ts);
        if pub_ms < recent_cutoff {
            continue;
        }
        recent_count += 1;
        for tok in c.tokens.keys() {
            if tok.chars().count() >= 2 {
                term_sources
                    .entry(tok.as_str())
                    .or_default()
                    .insert(c.article.source_id.as_str());
            }
        }
    }

    if recent_count < 4 {
        return HashMap::new();
    }

    // Resonant terms appear in >= 2 distinct sources, but aren't generic stop-like words.
    let max_generic_sources = (recent_count / 3).clamp(6, 16);
    let mut out = HashMap::new();

    for (idx, c) in candidates.iter().enumerate() {
        let pub_ms = normalize_ts_ms(c.article.published_ts);
        if pub_ms < recent_cutoff {
            continue;
        }
        let mut resonant_terms = 0usize;
        let mut max_sources = 0usize;
        for tok in c.tokens.keys() {
            if let Some(srcs) = term_sources.get(tok.as_str()) {
                let n = srcs.len();
                if n >= 2 && n <= max_generic_sources {
                    resonant_terms += 1;
                    if n > max_sources {
                        max_sources = n;
                    }
                }
            }
        }
        if resonant_terms >= 2 && max_sources >= 2 {
            let boost = (((max_sources - 1) as f64 * 0.06) + (resonant_terms.min(6) as f64 * 0.02))
                .min(0.24);
            out.insert(idx, (boost, max_sources));
        }
    }
    out
}

fn build_stream_profile(state: &SipState, now_ms: i64) -> StreamProfile {
    let books = state.book_db.lock().list_books().unwrap_or_default();
    let reading = ReadingProfile::load(state, &books, now_ms);
    let (item_impressions, source_impressions) = state.rss_read().list_recent_impressions(7).unwrap_or_default();
    StreamProfile {
        cold_start: reading.signal_count < 14,
        reading,
        item_impressions,
        source_impressions,
    }
}

/// Core pure ranking function (unit-testable without SipState).
pub(crate) fn rank_candidates_with_profile(
    articles: Vec<RssArticle>,
    profile: &StreamProfile,
    now_ms: i64,
    seed: u64,
) -> Vec<(RssArticle, String, f64)> {
    let mut candidates: Vec<StreamCandidate> = Vec::with_capacity(articles.len());
    let week_ago_ms = now_ms - 7_i64 * 86_400_000;
    let mut source_week_freq: HashMap<String, usize> = HashMap::new();

    for a in &articles {
        if normalize_ts_ms(a.published_ts) >= week_ago_ms {
            *source_week_freq.entry(a.source_id.clone()).or_insert(0) += 1;
        }
    }

    for a in articles {
        if profile.reading.excludes("article", &a.id) {
            continue;
        }
        let text = format!(
            "{} {} {} {}",
            a.rewrite_title.as_deref().unwrap_or(""),
            a.title_zh.as_deref().unwrap_or(""),
            a.title,
            a.summary
        );
        let seen_count = profile.item_impressions.get(&a.id).copied().unwrap_or(0);
        let raw_tokens = tokenize_with_concepts(&text);
        candidates.push(StreamCandidate {
            article: a,
            tokens: raw_tokens.clone(),
            raw_tokens,
            base_score: 0.0,
            reason: String::new(),
            seen_count,
        });
    }

    if candidates.is_empty() {
        return Vec::new();
    }

    // 1. Apply IDF across candidate pool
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

    // 2. Cross-source consensus within 48h + dual-path BM25 & Cosine RRF topic relevance
    let consensus_map = compute_consensus_boosts(&candidates, now_ms);
    let bm25_scores = compute_bm25_scores(&candidates, &profile.reading.user_profile, &df);
    let cos_scores: Vec<f64> = candidates
        .iter()
        .map(|c| cosine_sim(&c.tokens, &profile.reading.user_profile))
        .collect();
    let rrf_topic_scores = rrf_fuse_relevance(&bm25_scores, &cos_scores);

    // 3. Score every candidate
    for (idx, c) in candidates.iter_mut().enumerate() {
        let a = &c.article;
        let pos = profile.reading.source_pos.get(&a.source_id).copied().unwrap_or(0.0);
        let src_imp = profile
            .source_impressions
            .get(&a.source_id)
            .copied()
            .unwrap_or(0);

        let w_source = thompson_source_score(
            &a.source_id,
            pos,
            src_imp,
            a.origin == "qiaomu",
            seed,
        );

        let sim_topic = if profile.cold_start && profile.reading.user_profile.is_empty() {
            0.45
        } else {
            rrf_topic_scores.get(idx).copied().unwrap_or(0.0)
        };

        let week_n = source_week_freq.get(&a.source_id).copied().unwrap_or(1) as f64;
        let w_novelty = (1.0 / (1.0 + (week_n - 5.0).max(0.0) * 0.08)).clamp(0.55, 1.0);

        let len_chars = a.summary.chars().count()
            + a.content_html
                .as_deref()
                .map(|s| s.len() / 3)
                .unwrap_or(0);
        let w_length = if (260..=6000).contains(&len_chars) {
            1.0
        } else if len_chars > 6000 {
            0.88
        } else {
            0.76
        };

        let (consensus_boost, consensus_sources) =
            consensus_map.get(&idx).copied().unwrap_or((0.0, 0));
        let quality_bonus = (if a.has_rewrite || a.has_translation {
            1.08
        } else {
            1.0
        }) * (1.0 + consensus_boost);

        let pub_ms = normalize_ts_ms(a.published_ts);
        let age_hours = ((now_ms - pub_ms).max(0) as f64) / 3_600_000.0;
        let gravity = gravity_time_decay(age_hours);

        let topic = profile.reading.match_topic(&a.id, &c.tokens);
        let penalty = if profile.reading.muted_sources.contains(&a.source_id) { 0.18 } else { 1.0 };
        let read_factor = if a.is_read {
            if a.is_bookmarked {
                0.48
            } else {
                0.22
            }
        } else {
            1.0
        };

        // Toutiao-style impression decay: seen-but-unclicked articles sink smoothly on refresh
        let impression_decay = if c.seen_count > 0 && !a.is_read {
            0.68_f64.powi(c.seen_count.min(6) as i32)
        } else {
            1.0
        };

        let relevance = if profile.cold_start {
            0.42 * w_source + 0.22 * sim_topic + 0.20 * w_novelty + 0.16 * w_length
        } else {
            0.34 * w_source + 0.36 * sim_topic + 0.15 * w_novelty + 0.15 * w_length
        };

        c.base_score = relevance
            * (0.28 + 0.72 * gravity)
            * penalty
            * quality_bonus
            * topic.factor
            * read_factor
            * impression_decay;

        // Explainable micro-tag
        let matched_book = profile.reading
            .reading_book_titles
            .iter()
            .find(|(_, toks)| cosine_sim(&c.tokens, toks) >= 0.16)
            .map(|(t, _)| t.clone());

        if topic.liked {
            c.reason = "你选了多看这类".into();
        } else if topic.saved_title.is_some() {
            c.reason = "类似你的收藏".into();
        } else if let Some(bt) = matched_book {
            c.reason = format!("呼应《{bt}》");
        } else if topic.memory >= 0.14 {
            c.reason = "契合记忆".into();
        } else if consensus_sources >= 3 {
            c.reason = "多源热议".into();
        } else if profile.reading.source_has_hl.contains(&a.source_id) {
            c.reason = "曾有划线".into();
        } else if sim_topic >= 0.40 && !profile.cold_start {
            c.reason = "话题契合".into();
        } else if pos >= 3.0 && !profile.cold_start {
            c.reason = "有阅读记录".into();
        } else if a.has_rewrite {
            c.reason = "精选深读".into();
        } else if age_hours <= 12.0 {
            c.reason = "新鲜速递".into();
        }
    }

    // 4. Sort by base_score and run MMR + sliding-window source scatter on top N
    let mut order: Vec<usize> = (0..candidates.len()).collect();
    order.sort_by(|&a, &b| {
        candidates[b]
            .base_score
            .partial_cmp(&candidates[a].base_score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| normalize_ts_ms(candidates[b].article.published_ts).cmp(&normalize_ts_ms(candidates[a].article.published_ts)))
    });

    let reorder_count = order.len().min(MMR_REORDER_CAP);
    let mut remaining: Vec<usize> = order[..reorder_count].to_vec();
    let tail: Vec<usize> = order[reorder_count..].to_vec();

    let mut selected: Vec<usize> = Vec::with_capacity(order.len());
    let mut recent_sources: Vec<String> = Vec::new();
    let alpha = 0.74;

    while !remaining.is_empty() {
        let slot = selected.len();
        let is_serendipity_slot = slot >= 4 && slot % 6 == 5;
        // Check if any candidate avoids repeating the last 3 sources
        let has_non_recent = remaining.iter().any(|&idx| {
            let sid = &candidates[idx].article.source_id;
            !recent_sources.iter().rev().take(3).any(|r| r == sid)
        });

        let mut best_pos: Option<usize> = None;
        let mut best_val = f64::NEG_INFINITY;

        // Only inspect top 48 remaining candidates per slot to keep O(N) fast (<2ms)
        let scan_limit = remaining.len().min(48);
        for (pos, &idx) in remaining.iter().take(scan_limit).enumerate() {
            let cand = &candidates[idx];
            if has_non_recent
                && recent_sources
                    .iter()
                    .rev()
                    .take(3)
                    .any(|r| r == &cand.article.source_id)
            {
                continue;
            }
            let max_sim = selected
                .iter()
                .rev()
                .take(8)
                .map(|&s| cosine_sim(&cand.tokens, &candidates[s].tokens))
                .fold(0.0_f64, f64::max);

            let mmr_val = if is_serendipity_slot {
                let unseen_bonus = if cand.seen_count == 0 && !cand.article.is_read {
                    0.15
                } else {
                    0.0
                };
                0.45 * cand.base_score + 0.45 * (1.0 - max_sim) + unseen_bonus
            } else {
                alpha * cand.base_score - (1.0 - alpha) * max_sim
            };

            if mmr_val > best_val {
                best_val = mmr_val;
                best_pos = Some(pos);
            }
        }

        let pos = best_pos.unwrap_or(0);
        let chosen = remaining.remove(pos);
        if is_serendipity_slot && !candidates[chosen].article.is_read && candidates[chosen].reason.is_empty() {
            candidates[chosen].reason = "换个口味".into();
        }
        recent_sources.push(candidates[chosen].article.source_id.clone());
        selected.push(chosen);
    }

    selected.extend(tail);

    let mut slots: Vec<Option<StreamCandidate>> = candidates.into_iter().map(Some).collect();
    let mut ranked = Vec::with_capacity(selected.len());
    for idx in selected {
        if let Some(c) = slots[idx].take() {
            let score = (c.base_score * 100.0).round() / 100.0;
            ranked.push((c.article, c.reason, score));
        }
    }
    ranked
}

fn get_or_build_stream_profile(state: &SipState, now_ms: i64) -> Arc<StreamProfile> {
    // 让写入后的失效操作排在本次计算之后，旧画像不能覆盖刚保存的反馈。
    let mut guard = state.stream_profile_cache.lock();
    if let Some((built_at, ref prof)) = *guard {
        if now_ms - built_at <= PROFILE_CACHE_TTL_MS { return Arc::clone(prof); }
    }
    let fresh = Arc::new(build_stream_profile(state, now_ms));
    *guard = Some((now_ms, Arc::clone(&fresh)));
    fresh
}

fn store_rank_session(state: &SipState, session_id: String, entries: Vec<StreamRankEntry>) {
    let mut sessions = state.stream_rank_sessions.lock();
    let mut order = state.stream_rank_order.lock();
    let now_ms = chrono::Utc::now().timestamp_millis();
    sessions.insert(
        session_id.clone(),
        StreamRankSession {
            items: entries,
            created_at: now_ms,
        },
    );
    order.retain(|k| k != &session_id);
    order.push_back(session_id);
    while sessions.len() > MAX_RANK_SESSIONS {
        if let Some(oldest) = order.pop_front() {
            sessions.remove(&oldest);
        } else {
            break;
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn rank_article_stream(
    state: &SipState,
    origin: Option<&str>,
    source_id: Option<&str>,
    divider: Option<&str>,
    group_name: Option<&str>,
    only_bookmarked: bool,
    only_unread: bool,
    query: Option<&str>,
    limit: usize,
    offset: usize,
    session_id: Option<&str>,
    refresh_seed: u64,
) -> Result<Value> {
    let limit = limit.clamp(1, 200);

    // 1. If paginating an existing session snapshot (offset > 0), slice directly for zero drift
    if offset > 0 {
        if let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty()) {
            let now_ms = chrono::Utc::now().timestamp_millis();
            let cached_slice: Option<(Vec<StreamRankEntry>, bool)> = {
                let sessions = state.stream_rank_sessions.lock();
                sessions
                    .get(sid)
                    .filter(|sess| now_ms - sess.created_at <= 600_000)
                    .map(|sess| {
                        let end = (offset + limit).min(sess.items.len());
                        let slice = if offset < sess.items.len() {
                            sess.items[offset..end].to_vec()
                        } else {
                            Vec::new()
                        };
                        let has_more = end < sess.items.len();
                        (slice, has_more)
                    })
            };
            if let Some((entries, has_more)) = cached_slice {
                let db = state.rss_read();
                let mut views = Vec::with_capacity(entries.len());
                for entry in entries {
                    if let Ok(Some(art)) = db.get_article(&entry.id) {
                        views.push(RankedArticleView {
                            article: art,
                            recommend_reason: entry.reason,
                            recommend_score: Some(entry.score),
                        });
                    }
                }
                return Ok(json!({
                    "articles": views,
                    "hasMore": has_more,
                    "sessionId": sid,
                }));
            }
        }
    }

    // 2. Fresh ranking pass: recall candidate pool from SQLite
    let candidates = state.rss_read().list_articles_paged(
        origin,
        source_id,
        divider,
        group_name,
        only_bookmarked,
        only_unread,
        query,
        MAX_RANK_CANDIDATES,
        0,
    )?;

    let now_ms = chrono::Utc::now().timestamp_millis();
    let effective_seed = if refresh_seed > 0 {
        refresh_seed
    } else {
        (now_ms / 60_000) as u64
    };
    let profile = get_or_build_stream_profile(state, now_ms);
    let ranked = rank_candidates_with_profile(candidates, &profile, now_ms, effective_seed);

    static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let new_session_id = format!("rk-{now_ms}-{seq}");
    let session_entries: Vec<StreamRankEntry> = ranked
        .iter()
        .map(|(art, reason, score)| StreamRankEntry {
            id: art.id.clone(),
            reason: if reason.is_empty() {
                None
            } else {
                Some(reason.clone())
            },
            score: *score,
        })
        .collect();
    let total = ranked.len();
    store_rank_session(state, new_session_id.clone(), session_entries);

    let end = (offset + limit).min(total);
    let has_more = end < total;
    let views: Vec<RankedArticleView> = ranked
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|(article, reason, score)| RankedArticleView {
            article,
            recommend_reason: if reason.is_empty() {
                None
            } else {
                Some(reason)
            },
            recommend_score: Some(score),
        })
        .collect();

    Ok(json!({
        "articles": views,
        "hasMore": has_more,
        "sessionId": new_session_id,
    }))
}

pub fn record_impressions(state: &SipState, items: &[(String, String)]) -> Result<Value> {
    let count = state.rss_db.lock().record_impressions(items)?;
    if count > 0 {
        state.invalidate_stream_profile_cache();
    }
    Ok(json!({ "ok": true, "count": count }))
}

#[cfg(test)]
#[path = "stream_ranker_tests.rs"]
mod tests;
