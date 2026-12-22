/**
 * [INPUT]: briefing_catalog 选择来源。rss_api 限量读入并解析 RSS 或 Atom。SQLite 保留当日候选。
 * [OUTPUT]: 每个来源最多四篇近两周内的文章。过滤明显未来日期、缺少日期和无可读内容的条目。
 * [POS]: 当期选文和换篇共用。往期读者仍可访问原始缓存。临时断网保留当日有效候选。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{
    catalog::select_profile_public_sources,
    feedback::{BriefingFeedback, DAY_MS},
};
use crate::reading_preferences::normalize_ts_ms;
use crate::rss_db::RssArticle;
use crate::state::SipState;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

fn current_public(article: &RssArticle, now: i64) -> bool {
    let published = normalize_ts_ms(article.published_ts);
    published >= now - 14 * DAY_MS
        && published <= now + 3_600_000
        && !article.title.trim().is_empty()
        && (!article.link.trim().is_empty()
            || article
                .content_html
                .as_deref()
                .is_some_and(|v| !v.trim().is_empty()))
}

fn newest_public(items: &mut Vec<RssArticle>, now: i64) {
    items.retain(|a| current_public(a, now));
    items.sort_by_key(|a| std::cmp::Reverse(normalize_ts_ms(a.published_ts)));
    items.truncate(4);
}

#[derive(Serialize, Deserialize)]
struct CachedPublicPool {
    fetched_at_ms: i64,
    articles: Vec<RssArticle>,
}

async fn fetch_source(
    client: reqwest::Client,
    src: &super::catalog::PublicSource,
    now_ms: i64,
) -> anyhow::Result<Vec<RssArticle>> {
    let resp = client
        .get(src.url)
        .header("User-Agent", "SipReader/1.0 (+https://sip.qiaomu.ai)")
        .send()
        .await?
        .error_for_status()?;
    let xml = crate::rss_api::read_feed_response(resp).await?;
    let (_, _, mut items) = crate::rss_api::parse_feed_xml(src.id, src.url, src.name, &xml)?;
    anyhow::ensure!(!items.is_empty(), "订阅中没有可解析的文章");
    newest_public(&mut items, now_ms);
    for item in &mut items {
        item.source_id = src.id.to_string();
        item.source_name = src.name.to_string();
        item.origin = "newsletter_pool".to_string();
    }
    Ok(items)
}

/// Fetches the profile-routed public Newsletter RSS pool concurrently (2h SQLite KV cache; <= 3.5s per feed).
pub(super) async fn load_public_newsletter_pool(
    state: &SipState,
    allow_network: bool,
    profile: Option<&BriefingFeedback>,
    ignored_sources: Option<&HashMap<String, usize>>,
    today: &str,
) -> Vec<RssArticle> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let cache_key = format!("briefing_nl_pool_v3:{today}");

    let mut fallback = Vec::new();
    if let Some(mut pool) = state
        .rss_read()
        .get_kv(&cache_key)
        .and_then(|raw| serde_json::from_str::<CachedPublicPool>(&raw).ok())
    {
        // 曾经入选的文章须保留原文入口。新一期只从有可靠日期的候选中选。
        state.cache_preview_articles(&pool.articles);
        pool.articles.retain(|a| current_public(a, now_ms));
        if !allow_network
            || (!pool.articles.is_empty()
                && (0..2 * 3_600_000).contains(&(now_ms - pool.fetched_at_ms)))
        {
            return pool.articles;
        }
        fallback = pool.articles;
    }
    if !allow_network {
        return Vec::new();
    }

    let empty = BriefingFeedback::default();
    let empty_ign = HashMap::new();
    let selected = select_profile_public_sources(
        profile.unwrap_or(&empty),
        ignored_sources.unwrap_or(&empty_ign),
        today,
    );

    let http = crate::http_client::client();
    let mut handles = Vec::with_capacity(selected.len());

    for src in selected {
        let client = http.clone();
        handles.push(tokio::spawn(async move {
            // 共享整次请求预算。响应较慢时不再提前丢掉已经传回的首批条目。
            tokio::time::timeout(
                std::time::Duration::from_millis(3500),
                fetch_source(client, src, now_ms),
            )
            .await
            .ok()?
            .ok()
        }));
    }

    let mut collected: Vec<RssArticle> = Vec::new();
    for h in handles {
        if let Ok(Some(mut batch)) = h.await {
            collected.append(&mut batch);
        }
    }

    if collected.is_empty() {
        return fallback;
    }
    state.cache_preview_articles(&collected);
    let payload = CachedPublicPool {
        fetched_at_ms: now_ms,
        articles: collected.clone(),
    };
    if let Ok(serialized) = serde_json::to_string(&payload) {
        let _ = state.rss_db.lock().set_kv(&cache_key, &serialized);
    }

    collected
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subscription_addresses_are_unique_and_use_https() {
        use super::super::catalog::PUBLIC_NEWSLETTERS;
        let mut ids = std::collections::HashSet::new();
        let mut urls = std::collections::HashSet::new();
        for src in PUBLIC_NEWSLETTERS {
            assert!(ids.insert(src.id));
            assert!(urls.insert(src.url));
            assert!(src.url.starts_with("https://"));
        }
    }

    #[test]
    #[ignore = "手动核验公共来源。联网抓取各来源的公开 RSS，不读取用户订阅"]
    fn verify_public_feed_catalog() {
        use super::super::catalog::PUBLIC_NEWSLETTERS;
        use std::time::Duration;
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let client = crate::http_client::client();
            let now = chrono::Utc::now().timestamp_millis();
            let mut failed = Vec::new();
            let mut recent = 0;
            let mut articles = 0;
            for group in PUBLIC_NEWSLETTERS.chunks(5) {
                let tasks: Vec<_> = group
                    .iter()
                    .map(|src| {
                        let http = client.clone();
                        tokio::spawn(async move {
                            tokio::time::timeout(
                                Duration::from_secs(12),
                                fetch_source(http, src, now),
                            )
                            .await
                        })
                    })
                    .collect();
                for (src, task) in group.iter().zip(tasks) {
                    match task.await.unwrap() {
                        Ok(Ok(items)) => {
                            println!("{} recent={}", src.id, items.len());
                            recent += usize::from(!items.is_empty());
                            articles += items.len();
                            assert!(items.iter().all(|item| current_public(item, now)));
                        }
                        result => {
                            eprintln!("{} {result:?}", src.id);
                            failed.push(src.id);
                        }
                    }
                }
            }
            println!(
                "public={} recent={recent} articles={articles}",
                PUBLIC_NEWSLETTERS.len()
            );
            assert!(failed.is_empty(), "待核实来源 {failed:?}");
        });
    }

    #[test]
    fn public_articles_need_a_real_date_and_are_sorted_before_taking_four() {
        let now = 1_800_000_000_000;
        let mut articles: Vec<_> = [
            0,
            now - 30 * DAY_MS,
            now + DAY_MS,
            now - 10,
            now - 9,
            now - 8,
            now - 7,
            now / 1000,
        ]
        .into_iter()
        .map(|published_ts| RssArticle {
            published_ts,
            title: "观鸟".into(),
            link: "https://example.org/read".into(),
            ..RssArticle::default()
        })
        .collect();
        newest_public(&mut articles, now);
        assert_eq!(
            articles.iter().map(|a| a.published_ts).collect::<Vec<_>>(),
            [now / 1000, now - 7, now - 8, now - 9]
        );
    }

    #[test]
    fn reopening_a_cached_issue_keeps_older_originals_out_of_the_next_pool() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        let now = chrono::Utc::now().timestamp_millis();
        let pool = CachedPublicPool {
            fetched_at_ms: now,
            articles: [("old", 0), ("recent", now)]
                .map(|(id, published_ts)| RssArticle {
                    id: id.into(),
                    title: "森林与湖泊".into(),
                    link: format!("https://example.org/{id}"),
                    published_ts,
                    ..RssArticle::default()
                })
                .to_vec(),
        };
        state
            .rss_db
            .lock()
            .set_kv("briefing_nl_pool_v3:issue", &serde_json::to_string(&pool)?)?;
        let articles = state.rt.block_on(load_public_newsletter_pool(
            &state, false, None, None, "issue",
        ));
        assert_eq!(articles.len(), 1);
        assert_eq!(articles[0].id, "recent");
        assert!(state.get_preview_article("old").is_some());
        Ok(())
    }
}
