/**
 * [INPUT]: sip_native::{ambient_brain, bilibili, discovery, media, social, social_discover, state::SipState, ted, wechat_mp, youtube}, subcast_core::db
 * [OUTPUT]: Unified SearchArgs/LsArgs/AmbientArgs with parallel multi-platform fan-out (`--on`), kind/sort/subreddit filters, and one-shot `--clip-top` / `--sub-top` / `--summarize-top` chaining
 * [POS]: Omnichannel search & discovery engine for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::cmd::fetch::{clip_single_target, subscribe_one_target, ClipOpts};
use crate::cmd::process::{run_summarize, SummarizeArgs};
use crate::exit::CliError;
use crate::output::{format_duration, format_timestamp_ms, truncate, Out};
use clap::Args;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sip_native::{
    ambient_brain, bilibili, discovery, media, social, social_discover, state::SipState, ted,
    wechat_mp, youtube,
};
use std::sync::Arc;
use std::time::{Duration, Instant};
use subcast_core::db;
use tokio::task::JoinSet;

const PLATFORM_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Args)]
pub struct SearchArgs {
    /// Search query in Chinese or English
    pub query: Vec<String>,
    /// Platform(s) to search (comma-separated for parallel fan-out):
    /// local | article | media | book | highlight | obsidian | weread |
    /// reddit | youtube(yt) | bilibili(bili) | podcast | hn | github(gh) | bluesky(bsky) |
    /// ted | wechat(wx) | x | weibo | zhihu | jike | xhs | blogs | books | radar | all
    #[arg(long = "on", alias = "scope", default_value = "local")]
    pub on: String,
    /// Result kind: all | posts | videos | channels | people | subreddits | repos
    #[arg(long, default_value = "all")]
    pub kind: String,
    /// Sort order (for reddit / hn): relevance | latest | top | hot
    #[arg(long, default_value = "relevance")]
    pub sort: String,
    /// Optional subreddit filter for Reddit (e.g. LocalLLaMA or rust)
    #[arg(long = "sub")]
    pub subreddit: Option<String>,
    /// Shorthand to also fan out online across reddit,hn,youtube,podcast
    #[arg(long)]
    pub online: bool,
    /// Maximum results per platform
    #[arg(long, default_value_t = 12)]
    pub limit: usize,
    /// One-shot action: clip the top N result URLs into Sip library in parallel
    #[arg(long)]
    pub clip_top: Option<usize>,
    /// One-shot action: subscribe to the top N channel/feed/subreddit results
    #[arg(long)]
    pub sub_top: Option<usize>,
    /// One-shot action: immediately summarize the top N result(s)
    #[arg(long)]
    pub summarize_top: Option<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedHit {
    pub platform: String,
    pub kind: String, // "post" | "video" | "channel" | "person" | "subreddit" | "repo" | "article" | "podcast" | "blog" | "book" | "local"
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub author: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub snippet: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub url: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub published: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub metrics: String,
    #[serde(default)]
    pub subscribable: bool,
}

#[derive(Args)]
pub struct LsArgs {
    /// What to list: shows | episodes | feeds | articles | books | highlights | vocab
    pub kind: String,
    /// Optional show/feed name or keyword filter
    pub filter: Option<String>,
    /// Only unread articles (for `ls articles`)
    #[arg(long)]
    pub unread: bool,
    /// Sort order (for `ls articles`): latest | recommended
    #[arg(long, default_value = "latest")]
    pub sort: String,
    /// Maximum number of items
    #[arg(long, default_value_t = 20)]
    pub limit: usize,
}

#[derive(Args)]
pub struct AmbientArgs {
    /// Topic, draft excerpt, or item ID
    pub text: Vec<String>,
    #[arg(long, default_value_t = 10)]
    pub limit: usize,
}

fn expand_platforms(on: &str, online: bool) -> Vec<String> {
    let mut out = Vec::new();
    let mut push = |s: &str| {
        let binding = s.trim().to_ascii_lowercase();
        let norm = match binding.as_str() {
            "yt" => "youtube",
            "bili" => "bilibili",
            "gh" => "github",
            "bsky" => "bluesky",
            "wx" => "wechat",
            "xiaohongshu" => "xhs",
            "twitter" => "x",
            "hackernews" => "hn",
            "podcasts" => "podcast",
            "blog" => "blogs",
            "tg" => "telegram",
            "gnews" | "googlenews" => "google_news",
            other => other,
        };
        if norm.is_empty() {
            return;
        }
        let expanded: &[&str] = match norm {
            "radar" => &["reddit", "hn", "youtube", "github", "bluesky"],
            "all" => &["local", "reddit", "hn", "youtube", "podcast"],
            single => {
                if !out.iter().any(|x: &String| x == single) {
                    out.push(single.to_string());
                }
                return;
            }
        };
        for p in expanded {
            if !out.iter().any(|x| x == *p) {
                out.push((*p).to_string());
            }
        }
    };
    for part in on.split(',') {
        push(part);
    }
    if online {
        for p in ["reddit", "hn", "youtube", "podcast"] {
            push(p);
        }
    }
    if out.is_empty() {
        out.push("local".to_string());
    }
    out
}

pub async fn query_single_platform(
    state: Arc<SipState>,
    platform: String,
    query: String,
    kind: String,
    sort: String,
    subreddit: Option<String>,
    limit: usize,
) -> (String, Vec<UnifiedHit>, Option<String>) {
    let want_posts = matches!(kind.as_str(), "all" | "posts" | "post" | "articles" | "videos" | "video" | "repos");
    let want_channels = matches!(kind.as_str(), "all" | "channels" | "channel" | "people" | "person" | "subreddits" | "subreddit");

    let fut = async {
        match platform.as_str() {
            "local" | "article" | "media" | "book" | "highlight" | "obsidian" | "weread" => {
                let types = if platform == "local" {
                    None
                } else {
                    Some(vec![platform.clone()])
                };
                let val = ambient_brain::hybrid_search_knowledge_sorted(&state, &query, types.as_deref(), limit, &sort)
                    .unwrap_or_else(|_| json!({ "hits": [] }));
                let hits = val["hits"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|h| {
                        let hk = h["kind"].as_str().unwrap_or("local");
                        let sk = h["sourceKind"].as_str().unwrap_or(hk);
                        let sid = h["id"].as_str().or_else(|| h["sourceId"].as_str()).unwrap_or("");
                        let prefix = match hk {
                            "episode" | "media" => "ep",
                            "book" => "book",
                            _ => "art",
                        };
                        UnifiedHit {
                            platform: format!("local:{sk}"),
                            kind: "local".into(),
                            id: format!("{prefix}:{sid}"),
                            title: h["title"].as_str().or_else(|| h["sourceTitle"].as_str()).unwrap_or("").to_string(),
                            author: h["subtitle"].as_str().or_else(|| h["sourceAuthor"].as_str()).unwrap_or("").to_string(),
                            snippet: h["snippet"].as_str().unwrap_or("").replace('\n', " "),
                            url: h["url"].as_str().or_else(|| h["sourceUrl"].as_str()).unwrap_or("").to_string(),
                            published: h["publishedAt"].as_i64().map(format_timestamp_ms).unwrap_or_default(),
                            metrics: String::new(),
                            subscribable: false,
                        }
                    })
                    .collect();
                (hits, None)
            }
            "reddit" => {
                let mut hits = Vec::new();
                let ((posts, reddit_note), subs) = tokio::join!(
                    async {
                        if want_posts {
                            social_discover::search_reddit_posts_with_notice(&state, &query, &sort, subreddit.as_deref(), limit).await
                        } else {
                            (Vec::new(), None)
                        }
                    },
                    async {
                        if want_channels && subreddit.is_none() {
                            social_discover::search_reddit_live(&state, &query, limit.min(8)).await
                        } else {
                            Vec::new()
                        }
                    }
                );
                for p in posts {
                    hits.push(UnifiedHit {
                        platform: "reddit".into(),
                        kind: "post".into(),
                        id: p.id,
                        title: p.title,
                        author: p.author,
                        snippet: p.snippet,
                        url: p.url,
                        published: p.published_text.unwrap_or_default(),
                        metrics: p.metrics_text.unwrap_or_default(),
                        subscribable: false,
                    });
                }
                for s in subs {
                    hits.push(UnifiedHit {
                        platform: "reddit".into(),
                        kind: "subreddit".into(),
                        id: s.id,
                        title: s.name,
                        author: s.handle,
                        snippet: s.bio,
                        url: s.input_url,
                        published: String::new(),
                        metrics: s.followers.unwrap_or_default(),
                        subscribable: true,
                    });
                }
                (hits, reddit_note)
            }
            "hn" => {
                let items = social_discover::search_hn_posts(&query, &sort, limit).await;
                let hits = items
                    .into_iter()
                    .map(|p| UnifiedHit {
                        platform: "hn".into(),
                        kind: "post".into(),
                        id: p.id,
                        title: p.title,
                        author: p.author,
                        snippet: p.snippet,
                        url: p.url,
                        published: p.published_text.unwrap_or_default(),
                        metrics: p.metrics_text.unwrap_or_default(),
                        subscribable: false,
                    })
                    .collect();
                (hits, None)
            }
            "youtube" => {
                let (vids, chans) = tokio::join!(
                    async {
                        if want_posts {
                            youtube::search(&state, &query, "video", limit).await.ok()
                        } else {
                            None
                        }
                    },
                    async {
                        if want_channels {
                            youtube::search(&state, &query, "channel", limit.min(8)).await.ok()
                        } else {
                            None
                        }
                    }
                );
                let mut hits = Vec::new();
                if let Some(v) = vids {
                    for it in v["results"].as_array().cloned().unwrap_or_default() {
                        let url = it["feedUrl"].as_str().unwrap_or("").to_string();
                        hits.push(UnifiedHit {
                            platform: "youtube".into(),
                            kind: "video".into(),
                            id: it["videoId"].as_str().or_else(|| it["id"].as_str()).unwrap_or("").to_string(),
                            title: it["title"].as_str().unwrap_or("").to_string(),
                            author: it["author"].as_str().unwrap_or("").to_string(),
                            snippet: String::new(),
                            url,
                            published: it["publishedText"].as_str().unwrap_or("").to_string(),
                            metrics: it["viewsText"].as_str().unwrap_or("").to_string(),
                            subscribable: false,
                        });
                    }
                }
                if let Some(c) = chans {
                    for it in c["results"].as_array().cloned().unwrap_or_default() {
                        let url = it["feedUrl"].as_str().unwrap_or("").to_string();
                        hits.push(UnifiedHit {
                            platform: "youtube".into(),
                            kind: "channel".into(),
                            id: it["id"].as_str().unwrap_or("").to_string(),
                            title: it["title"].as_str().unwrap_or("").to_string(),
                            author: it["handle"].as_str().unwrap_or("YouTube 频道").to_string(),
                            snippet: it["intro"].as_str().unwrap_or("").to_string(),
                            url,
                            published: String::new(),
                            metrics: it["subscribersText"].as_str().or_else(|| it["viewsText"].as_str()).unwrap_or("").to_string(),
                            subscribable: true,
                        });
                    }
                }
                (hits, None)
            }
            "bilibili" => {
                let (vids, chans) = tokio::join!(
                    async {
                        if want_posts {
                            bilibili::search(&state, &query, "video", limit).await.ok()
                        } else {
                            None
                        }
                    },
                    async {
                        if want_channels {
                            bilibili::search(&state, &query, "channel", limit.min(8)).await.ok()
                        } else {
                            None
                        }
                    }
                );
                let mut hits = Vec::new();
                if let Some(v) = vids {
                    for it in v["results"].as_array().cloned().unwrap_or_default() {
                        hits.push(UnifiedHit {
                            platform: "bilibili".into(),
                            kind: "video".into(),
                            id: it["videoId"].as_str().or_else(|| it["id"].as_str()).unwrap_or("").to_string(),
                            title: it["title"].as_str().unwrap_or("").to_string(),
                            author: it["author"].as_str().unwrap_or("").to_string(),
                            snippet: it["intro"].as_str().unwrap_or("").to_string(),
                            url: it["feedUrl"].as_str().unwrap_or("").to_string(),
                            published: it["publishedText"].as_str().unwrap_or("").to_string(),
                            metrics: it["views"].as_u64().map(|n| format!("{n} 播放")).unwrap_or_default(),
                            subscribable: false,
                        });
                    }
                }
                if let Some(c) = chans {
                    for it in c["results"].as_array().cloned().unwrap_or_default() {
                        hits.push(UnifiedHit {
                            platform: "bilibili".into(),
                            kind: "channel".into(),
                            id: it["id"].as_str().unwrap_or("").to_string(),
                            title: it["title"].as_str().unwrap_or("").to_string(),
                            author: "B 站 UP 主".into(),
                            snippet: it["intro"].as_str().unwrap_or("").to_string(),
                            url: it["feedUrl"].as_str().unwrap_or("").to_string(),
                            published: String::new(),
                            metrics: it["fans"].as_u64().map(|n| format!("{n} 粉丝")).unwrap_or_default(),
                            subscribable: true,
                        });
                    }
                }
                (hits, None)
            }
            "podcast" => {
                let val = media::search_media(&state, &query, None).await.unwrap_or(Value::Null);
                let hits = val["results"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .take(limit)
                    .map(|it| UnifiedHit {
                        platform: "podcast".into(),
                        kind: "podcast".into(),
                        id: it["id"].as_str().unwrap_or("").to_string(),
                        title: it["title"].as_str().unwrap_or("").to_string(),
                        author: it["author"].as_str().unwrap_or("").to_string(),
                        snippet: it["description"].as_str().unwrap_or("").to_string(),
                        url: it["feedUrl"].as_str().unwrap_or("").to_string(),
                        published: String::new(),
                        metrics: String::new(),
                        subscribable: true,
                    })
                    .collect();
                (hits, val["warning"].as_str().map(str::to_string))
            }
            "ted" => {
                let val = ted::search(&state, &query, limit).await.unwrap_or(Value::Null);
                let hits = val["results"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|it| UnifiedHit {
                        platform: "ted".into(),
                        kind: "video".into(),
                        id: it["id"].as_str().unwrap_or("").to_string(),
                        title: it["title"].as_str().unwrap_or("").to_string(),
                        author: it["author"].as_str().unwrap_or("TED").to_string(),
                        snippet: it["intro"].as_str().unwrap_or("").to_string(),
                        url: it["feedUrl"].as_str().unwrap_or("").to_string(),
                        published: it["publishedText"].as_str().unwrap_or("").to_string(),
                        metrics: "官方英中字幕".into(),
                        subscribable: false,
                    })
                    .collect();
                (hits, None)
            }
            "github" => {
                let items = social_discover::search_github_live(&query, limit).await;
                let hits = items
                    .into_iter()
                    .map(|p| UnifiedHit {
                        platform: "github".into(),
                        kind: "repo".into(),
                        id: p.id,
                        title: p.name,
                        author: p.handle,
                        snippet: p.bio,
                        url: p.input_url,
                        published: p.category,
                        metrics: p.followers.unwrap_or_default(),
                        subscribable: true,
                    })
                    .collect();
                (hits, None)
            }
            "bluesky" => {
                let mut hits = Vec::new();
                if want_posts {
                    if let Ok(v) = social_discover::search_platform_content(&state, "bluesky", &query, limit).await {
                        for it in v["items"].as_array().cloned().unwrap_or_default() {
                            hits.push(UnifiedHit {
                                platform: "bluesky".into(),
                                kind: "post".into(),
                                id: it["id"].as_str().unwrap_or("").to_string(),
                                title: it["title"].as_str().unwrap_or("").to_string(),
                                author: it["author"].as_str().unwrap_or("").to_string(),
                                snippet: it["snippet"].as_str().unwrap_or("").to_string(),
                                url: it["url"].as_str().unwrap_or("").to_string(),
                                published: it["publishedText"].as_str().unwrap_or("").to_string(),
                                metrics: it["metricsText"].as_str().unwrap_or("").to_string(),
                                subscribable: false,
                            });
                        }
                    }
                }
                if want_channels {
                    if let Ok(v) = social::search_people(&state, &query, Some("bluesky"), Some(limit.min(6))).await {
                        for p in v["people"].as_array().or_else(|| v["results"].as_array()).cloned().unwrap_or_default().into_iter().take(limit.min(6)) {
                            hits.push(UnifiedHit {
                                platform: "bluesky".into(),
                                kind: "person".into(),
                                id: p["id"].as_str().unwrap_or("").to_string(),
                                title: p["name"].as_str().unwrap_or("").to_string(),
                                author: p["handle"].as_str().unwrap_or("").to_string(),
                                snippet: p["bio"].as_str().unwrap_or("").to_string(),
                                url: p["inputUrl"].as_str().unwrap_or("").to_string(),
                                published: String::new(),
                                metrics: p["followers"].as_str().unwrap_or("").to_string(),
                                subscribable: true,
                            });
                        }
                    }
                }
                (hits, None)
            }
            "wechat" => {
                let mut hits = Vec::new();
                let mut notice = None;
                if want_channels {
                    let (items, _) = discovery::query_discovery("wechat", &query, limit);
                    for it in items {
                        hits.push(UnifiedHit {
                            platform: "wechat".into(),
                            kind: "channel".into(),
                            id: it.id,
                            title: it.name,
                            author: "免费公众号 RSS".into(),
                            snippet: it.description,
                            url: it.url,
                            published: String::new(),
                            metrics: it.subtitle,
                            subscribable: true,
                        });
                    }
                    if let Ok((accts, _, _, _)) = wechat_mp::search_wechat_accounts(&state, &query, limit.min(6)).await {
                        for a in accts {
                            hits.push(UnifiedHit {
                                platform: "wechat".into(),
                                kind: "channel".into(),
                                id: format!("wechat:{}", a.name),
                                title: a.name.clone(),
                                author: "微信公众号".into(),
                                snippet: a.intro,
                                url: format!("wechat:{}", a.name),
                                published: String::new(),
                                metrics: String::new(),
                                subscribable: true,
                            });
                        }
                    }
                }
                if want_posts {
                    match wechat_mp::search_wechat_articles(&state, &query).await {
                        Ok((arts, _, _)) => {
                            for a in arts.into_iter().take(limit) {
                                hits.push(UnifiedHit {
                                    platform: "wechat".into(),
                                    kind: "article".into(),
                                    id: a.url.clone(),
                                    title: a.title,
                                    author: a.wx_name,
                                    snippet: a.summary,
                                    url: a.url,
                                    published: String::new(),
                                    metrics: if a.read_count > 0 { format!("{} 阅读 · {} 赞", a.read_count, a.praise_count) } else { String::new() },
                                    subscribable: false,
                                });
                            }
                        }
                        Err(e) => {
                            if hits.is_empty() {
                                notice = Some(format!("公众号全文搜索需配置「极致了」Key：{e}"));
                            }
                        }
                    }
                }
                (hits, notice)
            }
            "web" | "news" | "scholar" | "forum" | "semantic" | "threads" | "medium"
            | "douyin" | "sspai" | "arxiv" | "google_news" => {
                let mut hits = Vec::new();
                let mut notice = None;
                if let Ok(v) = social_discover::search_platform_content(&state, &platform, &query, limit).await {
                    notice = v["notice"].as_str().map(str::to_string);
                    for it in v["items"].as_array().cloned().unwrap_or_default() {
                        hits.push(UnifiedHit {
                            platform: platform.clone(),
                            kind: it["mediaKind"].as_str().unwrap_or("article").to_string(),
                            id: it["id"].as_str().unwrap_or("").to_string(),
                            title: it["title"].as_str().unwrap_or("").to_string(),
                            author: it["author"].as_str().unwrap_or("").to_string(),
                            snippet: it["snippet"].as_str().unwrap_or("").to_string(),
                            url: it["url"].as_str().unwrap_or("").to_string(),
                            published: it["publishedText"].as_str().unwrap_or("").to_string(),
                            metrics: it["metricsText"].as_str().unwrap_or("").to_string(),
                            subscribable: false,
                        });
                    }
                }
                (hits, notice)
            }
            "telegram" | "substack" => {
                let mut hits = Vec::new();
                let mut notice = None;
                if want_posts {
                    if let Ok(v) = social_discover::search_platform_content(&state, &platform, &query, limit).await {
                        notice = v["notice"].as_str().map(str::to_string);
                        for it in v["items"].as_array().cloned().unwrap_or_default() {
                            hits.push(UnifiedHit {
                                platform: platform.clone(),
                                kind: it["mediaKind"].as_str().unwrap_or("post").to_string(),
                                id: it["id"].as_str().unwrap_or("").to_string(),
                                title: it["title"].as_str().unwrap_or("").to_string(),
                                author: it["author"].as_str().unwrap_or("").to_string(),
                                snippet: it["snippet"].as_str().unwrap_or("").to_string(),
                                url: it["url"].as_str().unwrap_or("").to_string(),
                                published: it["publishedText"].as_str().unwrap_or("").to_string(),
                                metrics: it["metricsText"].as_str().unwrap_or("").to_string(),
                                subscribable: false,
                            });
                        }
                    }
                }
                if want_channels {
                    if let Ok(v) = social::search_people(&state, &query, Some(&platform), Some(limit.min(8))).await {
                        let arr = v["results"].as_array().or_else(|| v["people"].as_array()).cloned().unwrap_or_default();
                        for p in arr.into_iter().take(limit.min(8)) {
                            hits.push(UnifiedHit {
                                platform: platform.clone(),
                                kind: "channel".into(),
                                id: p["id"].as_str().unwrap_or("").to_string(),
                                title: p["name"].as_str().unwrap_or("").to_string(),
                                author: p["handle"].as_str().unwrap_or("").to_string(),
                                snippet: p["bio"].as_str().unwrap_or("").to_string(),
                                url: p["inputUrl"].as_str().unwrap_or("").to_string(),
                                published: String::new(),
                                metrics: p["followers"].as_str().unwrap_or("").to_string(),
                                subscribable: true,
                            });
                        }
                    }
                }
                (hits, notice)
            }
            "x" | "weibo" | "zhihu" | "jike" | "xhs" => {
                let mut hits = Vec::new();
                if want_posts
                    && platform != "jike"
                    && sip_native::everyinfra::is_configured(&state)
                {
                    let norm_p = if platform == "xhs" { "xiaohongshu" } else { platform.as_str() };
                    if let Ok(v) = social_discover::search_platform_content(&state, norm_p, &query, limit).await {
                        for it in v["items"].as_array().cloned().unwrap_or_default() {
                            hits.push(UnifiedHit {
                                platform: norm_p.to_string(),
                                kind: it["mediaKind"].as_str().unwrap_or("post").to_string(),
                                id: it["id"].as_str().unwrap_or("").to_string(),
                                title: it["title"].as_str().unwrap_or("").to_string(),
                                author: it["author"].as_str().unwrap_or("").to_string(),
                                snippet: it["snippet"].as_str().unwrap_or("").to_string(),
                                url: it["url"].as_str().unwrap_or("").to_string(),
                                published: it["publishedText"].as_str().unwrap_or("").to_string(),
                                metrics: it["metricsText"].as_str().unwrap_or("").to_string(),
                                subscribable: false,
                            });
                        }
                    }
                }
                if want_channels {
                    if let Ok(v) = social::search_people(&state, &query, Some(&platform), Some(limit)).await {
                        let arr = v["people"].as_array().or_else(|| v["results"].as_array()).or_else(|| v["items"].as_array()).cloned().unwrap_or_default();
                        for p in arr.into_iter().take(limit) {
                            hits.push(UnifiedHit {
                                platform: platform.clone(),
                                kind: "person".into(),
                                id: p["id"].as_str().unwrap_or("").to_string(),
                                title: p["name"].as_str().unwrap_or("").to_string(),
                                author: p["handle"].as_str().unwrap_or("").to_string(),
                                snippet: p["bio"].as_str().unwrap_or("").to_string(),
                                url: p["inputUrl"].as_str().unwrap_or("").to_string(),
                                published: String::new(),
                                metrics: p["followers"].as_str().unwrap_or("").to_string(),
                                subscribable: true,
                            });
                        }
                    }
                }
                (hits, None)
            }
            "blogs" => {
                let (items, _) = discovery::query_discovery("blogs", &query, limit);
                let hits = items
                    .into_iter()
                    .map(|it| UnifiedHit {
                        platform: "blogs".into(),
                        kind: "blog".into(),
                        id: it.id,
                        title: it.name,
                        author: it.subtitle,
                        snippet: it.description,
                        url: it.url,
                        published: String::new(),
                        metrics: "独立博客 RSS".into(),
                        subscribable: true,
                    })
                    .collect();
                (hits, None)
            }
            "books" => {
                let mut hits = Vec::new();
                if let Ok(g) = sip_native::book_discovery::gutenberg_search(&state, &query).await {
                    for b in g["books"].as_array().or_else(|| g["results"].as_array()).cloned().unwrap_or_default().into_iter().take(limit) {
                        hits.push(UnifiedHit {
                            platform: "gutenberg".into(),
                            kind: "book".into(),
                            id: b["id"].as_str().or_else(|| b["id"].as_i64().map(|_| "")).unwrap_or("").to_string(),
                            title: b["title"].as_str().unwrap_or("").to_string(),
                            author: b["author"].as_str().unwrap_or("").to_string(),
                            snippet: String::new(),
                            url: b["downloadUrl"].as_str().unwrap_or("").to_string(),
                            published: String::new(),
                            metrics: "Project Gutenberg".into(),
                            subscribable: false,
                        });
                    }
                }
                (hits, None)
            }
            other => (Vec::new(), Some(format!("不支持的平台：{other}"))),
        }
    };

    match tokio::time::timeout(PLATFORM_TIMEOUT, fut).await {
        Ok((hits, note)) => (platform, hits, note),
        Err(_) => (platform, Vec::new(), Some("请求超时（7s）".to_string())),
    }
}

pub async fn run_search(
    state: &Arc<SipState>,
    args: SearchArgs,
    out: Out,
) -> Result<(), CliError> {
    let q = args.query.join(" ").trim().to_string();
    if q.is_empty() {
        return Err(CliError::usage(
            "请输入搜索关键词，例如：sip search \"Rust\" --on reddit --sort latest",
        ));
    }

    let t0 = Instant::now();
    let platforms = expand_platforms(&args.on, args.online);
    let kind = args.kind.trim().to_ascii_lowercase();
    let sort = args.sort.trim().to_ascii_lowercase();
    let limit = args.limit.clamp(1, 30);

    // Parallel fan-out across every requested platform
    let mut set = JoinSet::new();
    for p in platforms.clone() {
        let st = Arc::clone(state);
        let q2 = q.clone();
        let k2 = kind.clone();
        let s2 = sort.clone();
        let sub2 = args.subreddit.clone();
        set.spawn(async move {
            query_single_platform(st, p, q2, k2, s2, sub2, limit).await
        });
    }

    let mut all_hits: Vec<UnifiedHit> = Vec::new();
    let mut notices: Vec<String> = Vec::new();
    let mut by_platform: Vec<(String, Vec<UnifiedHit>)> = Vec::new();

    while let Some(res) = set.join_next().await {
        if let Ok((plat, hits, note)) = res {
            if let Some(n) = note {
                notices.push(format!("[{plat}] {n}"));
            }
            all_hits.extend(hits.clone());
            by_platform.push((plat, hits));
        }
    }
    // Keep deterministic order matching user's `--on` order
    by_platform.sort_by_key(|(p, _)| platforms.iter().position(|x| x == p).unwrap_or(99));
    all_hits.clear();
    for (_, hs) in &by_platform {
        all_hits.extend(hs.clone());
    }

    let elapsed_ms = t0.elapsed().as_millis() as u64;
    let payload = json!({
        "query": q,
        "platforms": platforms,
        "kind": kind,
        "sort": sort,
        "elapsedMs": elapsed_ms,
        "count": all_hits.len(),
        "hits": all_hits,
        "notices": notices,
    });

    out.ok(&payload, || {
        if all_hits.is_empty() {
            println!("未找到匹配「{q}」的结果。");
        } else {
            for (idx, h) in all_hits.iter().enumerate() {
                let mut meta = Vec::new();
                if !h.author.is_empty() {
                    meta.push(h.author.as_str());
                }
                if !h.metrics.is_empty() {
                    meta.push(h.metrics.as_str());
                }
                if !h.published.is_empty() {
                    meta.push(h.published.as_str());
                }
                let meta_str = if meta.is_empty() {
                    String::new()
                } else {
                    format!(" ({})", meta.join(" · "))
                };
                let sub_badge = if h.subscribable { " [可订阅]" } else { "" };
                println!(
                    "[{}] [{}] {}{}{}",
                    idx + 1,
                    h.platform,
                    h.title,
                    meta_str,
                    sub_badge
                );
                if !h.snippet.trim().is_empty() {
                    println!("    {}", truncate(&h.snippet.replace('\n', " "), 130));
                }
                let target_line = if !h.url.is_empty() { &h.url } else { &h.id };
                if !target_line.is_empty() {
                    println!("    {target_line}");
                }
            }
        }
        for n in &notices {
            eprintln!("note: {n}");
        }
        eprintln!(
            "── {} 条结果 · 平台：{} · 耗时 {}ms ──",
            all_hits.len(),
            platforms.join(","),
            elapsed_ms
        );
    });

    // Optional one-shot action chaining
    if let Some(n) = args.clip_top.filter(|&x| x > 0) {
        let urls: Vec<String> = all_hits
            .iter()
            .filter(|h| h.url.starts_with("http"))
            .take(n)
            .map(|h| h.url.clone())
            .collect();
        for u in urls {
            match clip_single_target(state, &u, &ClipOpts::default()).await {
                Ok(v) => out.info(&format!("✓ 已剪藏：{}", v["title"].as_str().unwrap_or(&u))),
                Err(e) => out.info(&format!("✗ 剪藏失败 {u}：{e}")),
            }
        }
    }
    if let Some(n) = args.sub_top.filter(|&x| x > 0) {
        let subs: Vec<String> = all_hits
            .iter()
            .filter(|h| h.subscribable && !h.url.is_empty())
            .take(n)
            .map(|h| h.url.clone())
            .collect();
        for u in subs {
            match subscribe_one_target(state, &u, None, None).await {
                Ok(_) => out.info(&format!("✓ 已订阅：{u}")),
                Err(e) => out.info(&format!("✗ 订阅失败 {u}：{e}")),
            }
        }
    }
    if let Some(n) = args.summarize_top.filter(|&x| x > 0) {
        for h in all_hits.iter().take(n) {
            let target = if !h.url.is_empty() && h.url.starts_with("http") {
                h.url.clone()
            } else {
                h.id.clone()
            };
            if target.is_empty() {
                continue;
            }
            let _ = run_summarize(
                state,
                SummarizeArgs {
                    target,
                    style: "concise".into(),
                    cached: false,
                    fresh: false,
                    no_enrich: false,
                    refresh: false,
                    transcribe: false,
                    save: false,
                    first: true,
                    provider: None,
                    model: None,
                    prompt: None,
                    output: None,
                },
                out,
            )
            .await;
        }
    }

    Ok(())
}

pub async fn run_ls(state: &Arc<SipState>, args: LsArgs, out: Out) -> Result<(), CliError> {
    let kind = args.kind.trim().to_ascii_lowercase();
    let filter_low = args.filter.as_deref().map(|s| s.trim().to_ascii_lowercase());
    let limit = args.limit.clamp(1, 500);

    match kind.as_str() {
        "shows" | "show" | "podcasts" => {
            let shows = db::list_shows(&state.subcast.db.lock()).map_err(CliError::from_anyhow)?;
            let filtered: Vec<_> = shows
                .into_iter()
                .filter(|s| {
                    filter_low
                        .as_deref()
                        .map(|f| {
                            s.title.to_ascii_lowercase().contains(f)
                                || s.author.as_deref().unwrap_or("").to_ascii_lowercase().contains(f)
                        })
                        .unwrap_or(true)
                })
                .take(limit)
                .collect();
            let j = json!(filtered
                .iter()
                .map(|s| json!({
                    "id": s.id,
                    "kind": s.kind,
                    "title": s.title,
                    "author": s.author,
                    "feedUrl": s.feed_url,
                    "unplayed": s.unplayed,
                }))
                .collect::<Vec<_>>());
            out.ok(&j, || {
                for s in &filtered {
                    println!(
                        "{}  [{}]  {}  ({})",
                        s.id,
                        s.kind,
                        s.title,
                        s.author.as_deref().unwrap_or("")
                    );
                }
            });
            Ok(())
        }
        "episodes" | "ep" | "eps" => {
            let conn = state.subcast.db.lock();
            let show_id = if let Some(ref f) = filter_low {
                db::list_shows(&conn).ok().and_then(|list| {
                    list.into_iter()
                        .find(|s| s.id.eq_ignore_ascii_case(f) || s.title.to_ascii_lowercase().contains(f))
                        .map(|s| s.id)
                })
            } else {
                None
            };
            let eps = db::list_episodes(&conn, show_id.as_deref(), limit as i64)
                .map_err(CliError::from_anyhow)?;
            let j = json!(eps
                .iter()
                .map(|e| json!({
                    "id": e.id,
                    "showId": e.show_id,
                    "showTitle": e.show_title,
                    "title": e.title,
                    "published": e.published,
                    "duration": e.duration,
                    "hasTranscript": e.has_transcript,
                    "deep": e.deep,
                    "link": e.link,
                }))
                .collect::<Vec<_>>());
            out.ok(&j, || {
                for e in &eps {
                    let dur = e.duration.map(format_duration).unwrap_or_else(|| "-".into());
                    let date = e.published.map(format_timestamp_ms).unwrap_or_default();
                    let tags = format!(
                        "{}{}",
                        if e.has_transcript { "字幕 " } else { "" },
                        if e.deep { "精读" } else { "" }
                    );
                    println!(
                        "ep:{}  {}  {}  {}  {}",
                        e.id,
                        date,
                        dur,
                        e.title,
                        if tags.trim().is_empty() {
                            String::new()
                        } else {
                            format!("[{}]", tags.trim())
                        }
                    );
                }
            });
            Ok(())
        }
        "feeds" | "feed" | "rss" => {
            let db = state.rss_read();
            let personal = db.list_personal_feeds().unwrap_or_default();
            let qiaomu = db.list_qiaomu_sources().unwrap_or_default();
            let j = json!({
                "personal": personal.iter().take(limit).map(|f| json!({
                    "id": f.id, "title": f.title, "url": f.url, "group": f.group_name, "unread": f.unread_count
                })).collect::<Vec<_>>(),
                "qiaomu": qiaomu.iter().filter(|q| q.subscribed).take(limit).map(|q| json!({
                    "id": q.id, "name": q.name, "divider": q.divider, "unread": q.unread_count
                })).collect::<Vec<_>>(),
            });
            out.ok(&j, || {
                println!("── 精选源（已订阅）──");
                for q in qiaomu.iter().filter(|q| q.subscribed).take(limit) {
                    println!("  {}  {}  (未读 {})", q.id, q.name, q.unread_count);
                }
                println!("\n── 个人订阅 ──");
                for f in personal.iter().take(limit) {
                    println!("  {}  {}  (未读 {})  {}", f.id, f.title, f.unread_count, f.url);
                }
            });
            Ok(())
        }
        "articles" | "art" => {
            if args.sort.eq_ignore_ascii_case("recommended") {
                let val = crate::cmd::ops::run_capability_off_rt(
                    state,
                    "sip_list_articles",
                    json!({
                        "sort": "recommended",
                        "only_unread": args.unread,
                        "query": args.filter,
                        "limit": limit,
                    }),
                    false,
                )
                .await?;
                let arts = val["articles"].as_array().cloned().unwrap_or_default();
                out.ok(&arts, || {
                    for a in &arts {
                        let id = a["id"].as_str().unwrap_or("");
                        let src = a["sourceName"].as_str().unwrap_or("");
                        let t = a["titleZh"].as_str().filter(|s| !s.is_empty()).or_else(|| a["title"].as_str()).unwrap_or("");
                        println!("art:{id}  [{src}]  {t}");
                    }
                });
                return Ok(());
            }
            let db = state.rss_read();
            let arts = db
                .list_articles_paged(None, None, None, None, false, args.unread, args.filter.as_deref(), limit as i64, 0)
                .map_err(CliError::from_anyhow)?;
            let j = json!(arts
                .iter()
                .map(|a| json!({
                    "id": a.id,
                    "source": a.source_name,
                    "title": a.title_zh.as_deref().unwrap_or(&a.title),
                    "link": a.link,
                    "published": a.published,
                    "isRead": a.is_read,
                    "hasRewrite": a.has_rewrite,
                }))
                .collect::<Vec<_>>());
            out.ok(&j, || {
                for a in &arts {
                    let t = a.title_zh.as_deref().unwrap_or(&a.title);
                    println!("art:{}  [{}]  {}", a.id, a.source_name, t);
                }
            });
            Ok(())
        }
        "books" | "book" => {
            let books = state.book_db.lock().list_books().map_err(CliError::from_anyhow)?;
            let filtered: Vec<_> = books
                .into_iter()
                .filter(|b| {
                    filter_low
                        .as_deref()
                        .map(|f| {
                            b.title.to_ascii_lowercase().contains(f)
                                || b.author.to_ascii_lowercase().contains(f)
                        })
                        .unwrap_or(true)
                })
                .take(limit)
                .collect();
            let j = json!(filtered);
            out.ok(&j, || {
                for b in &filtered {
                    println!(
                        "book:{}  [{}]  {} — {}  ({:.0}%)",
                        b.id,
                        b.format.to_uppercase(),
                        b.title,
                        b.author,
                        b.progress_fraction * 100.0
                    );
                }
            });
            Ok(())
        }
        "highlights" | "hl" => {
            let db = state.rss_read();
            let items = db.list_highlights(None, args.filter.as_deref()).map_err(CliError::from_anyhow)?;
            let slice: Vec<_> = items.into_iter().take(limit).collect();
            let j = json!(slice);
            out.ok(&j, || {
                for h in &slice {
                    let quote = if !h.quote_orig.trim().is_empty() { &h.quote_orig } else { &h.quote_zh };
                    println!("{}  [{}]  {}", h.id, h.source_title, truncate(&quote.replace('\n', " "), 100));
                }
            });
            Ok(())
        }
        "vocab" => {
            let val = sip_native::knowledge::get_vocab_book(state).map_err(CliError::from_anyhow)?;
            out.ok(&val, || {
                let words = val["words"].as_array().cloned().unwrap_or_default();
                for w in words.iter().take(limit) {
                    println!("- {}  {}", w["word"].as_str().unwrap_or(""), truncate(w["translation"].as_str().unwrap_or(""), 80));
                }
            });
            Ok(())
        }
        _ => Err(CliError::usage(format!(
            "未知列表类型：{kind}。支持：shows | episodes | feeds | articles | books | highlights | vocab"
        ))),
    }
}

pub async fn run_ambient(state: &Arc<SipState>, args: AmbientArgs, out: Out) -> Result<(), CliError> {
    let text = args.text.join(" ").trim().to_string();
    if text.is_empty() {
        return Err(CliError::usage("请输入主题文本或文档 ID"));
    }
    let val = ambient_brain::find_ambient_connections(state, None, Some(&text), args.limit)
        .map_err(CliError::from_anyhow)?;
    out.ok(&val, || {
        let items = val["connections"].as_array().cloned().unwrap_or_default();
        if items.is_empty() {
            println!("未找到相关联的历史划线。");
            return;
        }
        for c in items {
            let title = c["sourceTitle"].as_str().unwrap_or("");
            let quote = c["quote"].as_str().or_else(|| c["quoteOrig"].as_str()).unwrap_or("");
            println!("- [{title}] {}", truncate(&quote.replace('\n', " "), 140));
        }
    });
    Ok(())
}
