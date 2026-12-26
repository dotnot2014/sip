//! [INPUT]: 临时目录与合成 RssDb/BookDb 数据集（支持 SIP_PERF_SCALE 调整规模）。
//! [OUTPUT]: sqlite_explain_query_plan_guards 核验关键索引与 FTS 键映射查询计划；perf_baseline_report 输出可复现 p50/p95 Markdown 基线表。
//! [POS]: 仅在测试构建中加载的性能与查询计划护栏（借鉴 Alma docs/perf baseline）。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::book_db::{BookDb, BookItem};
use crate::rss_db::{HighlightItem, RssArticle, RssDb};
use anyhow::Result;
use rusqlite::Connection;
use std::time::Instant;

fn explain_plan(conn: &Connection, sql: &str) -> Result<String> {
    let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(3))?;
    let mut lines = Vec::new();
    for line in rows {
        lines.push(line?);
    }
    Ok(lines.join(" | "))
}

fn seed_articles(db: &mut RssDb, count: usize) -> Result<()> {
    let mut batch = Vec::with_capacity(count);
    for i in 0..count {
        let is_hit = i % 100 == 17;
        let is_mixed = i % 100 == 42;
        batch.push(RssArticle {
            id: format!("perf-art-{i}"),
            source_id: format!("src-{}", i % 20),
            source_name: if i % 2 == 0 {
                "技术专栏".into()
            } else {
                "Engineering Notes".into()
            },
            origin: if i % 3 == 0 {
                "qiaomu".into()
            } else {
                "personal".into()
            },
            title: if is_hit {
                format!("Deep dive into SQLite 中文检索 indexing #{i}")
            } else if is_mixed {
                format!("Modern Agent 架构 patterns for local tools #{i}")
            } else {
                format!("General reading note #{i}")
            },
            title_zh: None,
            summary: if is_hit {
                "通过三元组分词加速中英文混合子串检索".into()
            } else if is_mixed {
                "本地优先客户端的 Agent 架构 与状态管理实践".into()
            } else {
                "Synthetic benchmark article body excerpt for reproducible measurement.".into()
            },
            link: format!("https://example.invalid/perf/{i}"),
            image: None,
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: 1_700_000_000 + i as i64,
            content_html: None,
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: i % 4 == 0,
            is_bookmarked: i % 20 == 0,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec![],
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 5,
            highlight_count: 0,
            social_meta_json: None,
        });
    }
    db.upsert_articles(&batch)?;
    Ok(())
}

fn seed_highlights(db: &RssDb, count: usize) -> Result<()> {
    for i in 0..count {
        db.insert_highlight(&HighlightItem {
            id: format!("perf-hl-{i}"),
            source_kind: if i % 3 == 0 { "book".into() } else { "article".into() },
            source_id: format!("perf-art-{}", i % 50),
            source_title: format!("Source #{i}"),
            source_author: "Benchmark".into(),
            source_url: format!("https://example.invalid/hl/{i}"),
            quote_orig: format!("Synthetic highlight quote #{i} on SQLite indexing."),
            quote_zh: if i % 5 == 0 {
                "合成中文金句，用于基准回归测试。".into()
            } else {
                String::new()
            },
            note: String::new(),
            time_label: String::new(),
            timestamp_sec: None,
            created_at: 1_700_000_000 + i as i64,
            color: "amber".into(),
            tags: vec!["perf".into()],
            anchor_json: "{}".into(),
            position_order: i as f64,
            external_id: String::new(),
            color_updated_at: 0,
        })?;
    }
    Ok(())
}

fn seed_books(db: &BookDb, count: usize) -> Result<()> {
    for i in 0..count {
        db.upsert_book(&BookItem {
            id: format!("perf-book-{i}"),
            file_path: format!("/tmp/perf-book-{i}.epub"),
            file_name: format!("book-{i}.epub"),
            format: "epub".into(),
            file_size: 1024 * (i as i64 + 1),
            file_hash: format!("hash-{i:08x}"),
            title: format!("Synthetic Book #{i}"),
            author: "Test Author".into(),
            language: "zh-CN".into(),
            cover_path: None,
            status: "reading".into(),
            progress_fraction: (i % 100) as f64 / 100.0,
            last_cfi: String::new(),
            last_page: i as i64 + 1,
            total_pages: 300,
            current_chapter: "Chapter 1".into(),
            reading_seconds: i as i64 * 10,
            is_starter: false,
            starter_id: None,
            linked_only: false,
            source_tag: "local".into(),
            added_at: 1_700_000_000 + i as i64,
            last_read_at: 1_700_010_000 + i as i64,
            highlight_count: 0,
            description: String::new(),
            tags: String::new(),
            publisher: String::new(),
            isbn: String::new(),
            rating: 0.0,
            audio_path: String::new(),
            sync_status: String::new(),
            remote_path: String::new(),
            meta_updated_at: 1_700_010_000 + i as i64,
            serial_meta: None,
        })?;
    }
    Ok(())
}

fn percentile_ms(samples: &mut [f64], p: f64) -> f64 {
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let idx = ((samples.len().saturating_sub(1)) as f64 * p).round() as usize;
    samples[idx.min(samples.len() - 1)]
}

fn bench(name: &str, iters: usize, mut f: impl FnMut()) -> (String, f64, f64) {
    // Warm up once
    f();
    let mut times = Vec::with_capacity(iters);
    for _ in 0..iters {
        let t0 = Instant::now();
        f();
        times.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    let p50 = percentile_ms(&mut times, 0.50);
    let p95 = percentile_ms(&mut times, 0.95);
    (name.to_string(), p50, p95)
}

#[test]
fn sqlite_explain_query_plan_guards() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut rss = RssDb::open(&dir.path().join("rss.db"))?;
    let books = BookDb::open(&dir.path().join("books.db"), dir.path())?;
    seed_articles(&mut rss, 500)?;
    seed_highlights(&rss, 150)?;
    seed_books(&books, 60)?;

    let plans = [
        (
            "articles_by_origin_ts",
            explain_plan(
                rss.conn(),
                "SELECT id FROM articles WHERE origin = 'personal' ORDER BY published_ts DESC LIMIT 50",
            )?,
            "idx_articles_origin_ts",
        ),
        (
            "articles_by_source_ts",
            explain_plan(
                rss.conn(),
                "SELECT id FROM articles WHERE source_id = 'src-3' ORDER BY published_ts DESC LIMIT 50",
            )?,
            "idx_articles_source_ts",
        ),
        (
            "active_highlights_by_kind_source",
            explain_plan(
                rss.conn(),
                "SELECT id FROM highlights WHERE deleted_at IS NULL AND source_kind = 'article' AND source_id = 'perf-art-1'",
            )?,
            "idx_highlights_active_kind_source",
        ),
        (
            "books_by_last_read",
            explain_plan(
                &books.conn(),
                "SELECT id FROM books ORDER BY last_read_at DESC, added_at DESC LIMIT 30",
            )?,
            "idx_books_last_read",
        ),
        (
            "articles_fts_match",
            explain_plan(
                rss.conn(),
                "SELECT article_id FROM articles_fts WHERE articles_fts MATCH '\"SQLite\"'",
            )?,
            "VIRTUAL TABLE INDEX",
        ),
        (
            "article_search_keys_lookup",
            explain_plan(
                rss.conn(),
                "SELECT docid FROM article_search_keys WHERE item_id = 'perf-art-1'",
            )?,
            "COVERING INDEX",
        ),
    ];

    for (label, plan, expected) in plans {
        assert!(
            plan.contains(expected),
            "EXPLAIN QUERY PLAN guard failed for '{label}': expected '{expected}' in '{plan}'"
        );
    }
    Ok(())
}

#[test]
fn perf_baseline_report() -> Result<()> {
    let scale = std::env::var("SIP_PERF_SCALE")
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(1)
        .max(1);
    let article_count = 2000 * scale;
    let highlight_count = 300 * scale;
    let book_count = 80 * scale;

    let dir = tempfile::tempdir()?;
    let mut rss = RssDb::open(&dir.path().join("rss.db"))?;
    let books = BookDb::open(&dir.path().join("books.db"), dir.path())?;
    seed_articles(&mut rss, article_count)?;
    seed_highlights(&rss, highlight_count)?;
    seed_books(&books, book_count)?;

    let single_art = vec![RssArticle {
        id: "perf-single-upsert".into(),
        source_id: "src-0".into(),
        source_name: "技术专栏".into(),
        origin: "personal".into(),
        title: "Single upsert probe".into(),
        title_zh: None,
        summary: "Bench summary".into(),
        link: "https://example.invalid/single".into(),
        image: None,
        audio_url: None,
        video_url: None,
        published: None,
        published_ts: 1_800_000_000,
        content_html: None,
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: vec![],
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: 3,
        highlight_count: 0,
        social_meta_json: None,
    }];
    let batch_art: Vec<RssArticle> = (0..50)
        .map(|i| {
            let mut a = single_art[0].clone();
            a.id = format!("perf-batch-{i}");
            a.link = format!("https://example.invalid/batch/{i}");
            a
        })
        .collect();

    let rows = vec![
        bench("list_articles_paged (limit 50)", 15, || {
            let _ = rss
                .list_articles_paged(None, None, None, None, false, false, None, 50, 0)
                .unwrap();
        }),
        bench("FTS5 trigram search (\"SQLite 中文检索\")", 15, || {
            let _ = rss
                .list_articles_paged(
                    None,
                    None,
                    None,
                    None,
                    false,
                    false,
                    Some("SQLite 中文检索"),
                    50,
                    0,
                )
                .unwrap();
        }),
        bench("Mixed CJK+ASCII search (\"Agent 架构\")", 15, || {
            let _ = rss
                .list_articles_paged(
                    None,
                    None,
                    None,
                    None,
                    false,
                    false,
                    Some("Agent 架构"),
                    50,
                    0,
                )
                .unwrap();
        }),
        bench("list_highlights (unfiltered)", 15, || {
            let _ = rss.list_highlights(None, None).unwrap();
        }),
        bench("list_highlights (kind=article)", 15, || {
            let _ = rss.list_highlights(Some("article"), None).unwrap();
        }),
        bench("upsert_articles (single row)", 15, || {
            let _ = rss.upsert_articles(&single_art).unwrap();
        }),
        bench("upsert_articles (batch 50 rows)", 10, || {
            let _ = rss.upsert_articles(&batch_art).unwrap();
        }),
        bench("BookDb::list_books", 15, || {
            let _ = books.list_books().unwrap();
        }),
    ];

    println!("BEGIN_SIP_PERF_BASELINE");
    println!(
        "合成规模：`{article_count}` 篇文章 · `{highlight_count}` 条金句 · `{book_count}` 本书\n"
    );
    println!("| 操作 | p50 (ms) | p95 (ms) |");
    println!("| --- | ---: | ---: |");
    for (name, p50, p95) in rows {
        println!("| {name} | {p50:.3} | {p95:.3} |");
    }
    println!("\nEND_SIP_PERF_BASELINE");
    Ok(())
}
