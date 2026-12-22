//! [INPUT]: 父模块的排序函数与合成文章，不加载数据库。
//! [OUTPUT]: 验证曝光、来源分散、跨源共识、双语召回及相关性。
//! [POS]: 订阅流评分的纯函数测试。跨入口流程由 recommendation_tests 验证。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

fn make_article(id: &str, source_id: &str, title: &str, ts_ms: i64, is_read: bool) -> RssArticle {
    RssArticle {
        id: id.into(),
        source_id: source_id.into(),
        source_name: format!("Source {source_id}"),
        origin: "qiaomu".into(),
        title: title.into(),
        summary: format!("深度解析 {title} 的工程实践与系统架构，内容详实。").repeat(8),
        published_ts: ts_ms,
        is_read,
        ..Default::default()
    }
}

fn empty_profile() -> StreamProfile {
    StreamProfile {
        reading: ReadingProfile::default(),
        item_impressions: HashMap::new(),
        source_impressions: HashMap::new(),
        cold_start: false,
    }
}

#[test]
fn impression_decay_sinks_repeatedly_seen_unclicked_articles() {
    let now = 1_750_000_000_000_i64;
    let mut profile = empty_profile();
    profile.item_impressions.insert("seen".into(), 4);

    let articles = vec![
        make_article(
            "seen",
            "s1",
            "Rust Async Architecture",
            now - 3_600_000,
            false,
        ),
        make_article(
            "fresh",
            "s2",
            "Rust Async Architecture",
            now - 3_600_000,
            false,
        ),
    ];
    let ranked = rank_candidates_with_profile(articles, &profile, now, 0);
    assert_eq!(ranked[0].0.id, "fresh");
    assert!(ranked[0].2 > ranked[1].2);
}

#[test]
fn sliding_window_scatters_same_source_articles() {
    let now = 1_750_000_000_000_i64;
    let mut profile = empty_profile();
    profile.reading.source_pos.insert("s1".into(), 25.0);

    let articles = vec![
        make_article(
            "a1",
            "s1",
            "Agentic Workflow Design",
            now - 1_000_000,
            false,
        ),
        make_article("a2", "s1", "Agentic Memory Systems", now - 1_100_000, false),
        make_article("a3", "s1", "Agentic Tool Calling", now - 1_200_000, false),
        make_article(
            "b1",
            "s2",
            "SQLite Performance Tuning",
            now - 1_300_000,
            false,
        ),
        make_article(
            "c1",
            "s3",
            "Compiler Optimization Guide",
            now - 1_400_000,
            false,
        ),
    ];
    let ranked = rank_candidates_with_profile(articles, &profile, now, 0);
    // s1 should not dominate slots 0, 1, 2 consecutively
    assert_eq!(ranked[0].0.source_id, "s1");
    assert_ne!(ranked[1].0.source_id, "s1");
}

#[test]
fn cross_source_consensus_boosts_multi_source_topics() {
    let now = 1_750_000_000_000_i64;
    let profile = empty_profile();
    let articles = vec![
        make_article(
            "c1",
            "s1",
            "DeepSeek R2 Inference Architecture",
            now - 2_000_000,
            false,
        ),
        make_article(
            "c2",
            "s2",
            "DeepSeek R2 Inference Benchmark",
            now - 2_100_000,
            false,
        ),
        make_article(
            "c3",
            "s3",
            "DeepSeek R2 Inference Cost Analysis",
            now - 2_200_000,
            false,
        ),
        make_article(
            "solo",
            "s4",
            "Unrelated Vintage Recipe Notes",
            now - 2_000_000,
            false,
        ),
    ];
    let ranked = rank_candidates_with_profile(articles, &profile, now, 0);
    assert_ne!(ranked[0].0.id, "solo");
    assert_eq!(ranked[0].1, "多源热议");
}

#[test]
fn bilingual_concept_bridge_matches_chinese_memory_to_english_articles() {
    let now = 1_750_000_000_000_i64;
    let mut profile = empty_profile();
    // User wrote Chinese interests only
    for (tok, tf) in tokenize_with_concepts("智能体 工作流 系统架构 独立产品") {
        *profile
            .reading
            .user_profile
            .entry(tok.clone())
            .or_insert(0.0) += tf * 3.0;
        *profile.reading.memory_pos_vec.entry(tok).or_insert(0.0) += tf;
    }
    let articles = vec![
        make_article(
            "en-match",
            "s1",
            "Building Production Agentic Workflows and Distributed Architecture",
            now - 3_600_000,
            false,
        ),
        make_article(
            "en-other",
            "s2",
            "Classic French Pastry Techniques for Beginners",
            now - 3_600_000,
            false,
        ),
    ];
    let ranked = rank_candidates_with_profile(articles, &profile, now, 0);
    assert_eq!(ranked[0].0.id, "en-match");
    assert!(ranked[0].2 > ranked[1].2);
}

#[test]
fn bm25_rrf_prevents_verbose_offtopic_summary_from_beating_crisp_match() {
    let now = 1_750_000_000_000_i64;
    let mut profile = empty_profile();
    for (tok, tf) in tokenize_with_concepts("rust sqlite compiler") {
        profile.reading.user_profile.insert(tok, tf * 4.0);
    }
    let crisp = make_article(
        "crisp",
        "s1",
        "Rust SQLite Compiler Internals",
        now - 3_600_000,
        false,
    );
    let mut bloated = make_article(
        "bloated",
        "s2",
        "Weekly Random Digest",
        now - 3_600_000,
        false,
    );
    bloated.summary = "Lifestyle travel cooking sports music cinema ".repeat(40) + "rust";
    let ranked = rank_candidates_with_profile(vec![bloated, crisp], &profile, now, 0);
    assert_eq!(ranked[0].0.id, "crisp");
}
