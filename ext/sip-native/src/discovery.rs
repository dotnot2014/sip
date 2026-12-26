/**
 * [INPUT]: depends on assets/independent-blogs.json.gz, assets/bestblogs-wechat.json, assets/qiaomu-source-descriptions.json, subcast_core::picks, serde
 * [OUTPUT]: 统一检索精选源、公众号、独立博客和节目。返回当前页和匹配总数。
 * [POS]: 桌面端按匹配偏移翻页。命令行与 MCP 复用首屏入口。新公众号只接受主动订阅。旧地址迁移保持原范围。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use subcast_core::picks;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryItem {
    pub id: String,
    pub name: String,
    pub subtitle: String,
    pub description: String,
    /// "featured" | "wechat" | "blogs" | "media"
    pub collection: String,
    /// "rss" | "media"
    pub kind: String,
    pub url: String,
    pub site: Option<String>,
    pub tags: Vec<String>,
    pub cover: Option<String>,
    pub is_video: bool,
    pub has_deep: bool,
}

#[derive(Deserialize)]
struct BlogCatalogFile {
    items: Vec<BlogRaw>,
}

#[derive(Deserialize)]
struct BlogRaw {
    id: String,
    name: String,
    url: String,
    #[serde(default)]
    site: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    description: String,
}

const BLOGS_JSON_GZ: &[u8] = include_bytes!("../assets/independent-blogs.json.gz");

static INDEPENDENT_BLOGS: Lazy<Vec<DiscoveryItem>> = Lazy::new(|| {
    let parsed: BlogCatalogFile =
        serde_json::from_reader(flate2::read::GzDecoder::new(BLOGS_JSON_GZ)).unwrap_or(
            BlogCatalogFile {
                items: Vec::new(),
            },
        );
    parsed
        .items
        .into_iter()
        .filter(|b| b.url != "https://blog.qiaomu.ai/feed.xml")
        .map(|b| {
            let desc = b.description.trim();
            let description = if !desc.is_empty() {
                desc.to_string()
            } else if b.tags.is_empty() {
                "独立博客 RSS 订阅".to_string()
            } else {
                b.tags.join(" · ")
            };
            DiscoveryItem {
                id: b.id,
                name: b.name,
                subtitle: "独立博客".to_string(),
                description,
                collection: "blogs".to_string(),
                kind: "rss".to_string(),
                url: b.url,
                site: b.site,
                tags: b.tags,
                cover: None,
                is_video: false,
                has_deep: false,
            }
        })
        .collect()
});

pub fn independent_blogs() -> &'static [DiscoveryItem] {
    &INDEPENDENT_BLOGS
}

pub fn featured_rss() -> Vec<DiscoveryItem> {
    let rows = [
        ("qiaomu-blog", "向阳乔木博客", "AI 工具与独立产品深度实测、方法论与创作思考。", "https://blog.qiaomu.ai/feed.xml", "https://blog.qiaomu.ai/", "AI 与产品"),
        ("trend-weekly", "潮流周刊 · Tw93", "每周分享科技、产品、开源项目与生活灵感。", "https://weekly.tw93.fun/rss.xml", "https://weekly.tw93.fun/", "产品与工具"),
        ("ruanyifeng", "阮一峰的网络日志", "科技爱好者周刊、开发教程与长期技术观察。", "https://www.ruanyifeng.com/blog/atom.xml", "https://www.ruanyifeng.com/blog/", "AI 与技术"),
        ("codingnow", "云风的 BLOG", "游戏开发、系统设计与工程实践的一手记录。", "https://blog.codingnow.com/atom.xml", "https://blog.codingnow.com/", "AI 与技术"),
        ("hecaitou", "槽边往事 · 和菜头", "日常见闻、文化观察与个人经验写作。", "https://www.hecaitou.com/feeds/posts/default?alt=rss", "https://www.hecaitou.com/", "人文与生活"),
        ("zhangxinxu", "张鑫旭的技术作品", "持续更新的 Web 前端技术研究、实验与写作。", "https://www.zhangxinxu.com/wordpress/feed/", "https://www.zhangxinxu.com/", "AI 与技术"),
        ("appinn", "小众软件", "发现实用、有趣、值得长期使用的软件与工具。", "https://www.appinn.com/feed/", "https://www.appinn.com/", "产品与工具"),
        ("williamlong", "月光博客", "互联网产品、网站技术与数字生活的长期记录。", "https://www.williamlong.info/rss.xml", "https://www.williamlong.info/", "AI 与技术"),
        ("reorx", "Reorx’s Forge", "软件开发、生产力工具与数字生活的独立思考。", "https://reorx.com/feed.xml", "https://reorx.com/", "产品与工具"),
        ("pseudoyu", "pseudoyu", "技术实践、个人成长与生活周报，完整记录思考过程。", "https://www.pseudoyu.com/zh/index.xml", "https://www.pseudoyu.com/zh/", "人文与生活"),
    ];
    rows.into_iter()
        .map(|(id, name, desc, url, site, cat)| DiscoveryItem {
            id: id.to_string(),
            name: name.to_string(),
            subtitle: cat.to_string(),
            description: desc.to_string(),
            collection: "featured".to_string(),
            kind: "rss".to_string(),
            url: url.to_string(),
            site: Some(site.to_string()),
            tags: vec![cat.to_string()],
            cover: None,
            is_video: false,
            has_deep: false,
        })
        .collect()
}

static BESTBLOGS_WECHAT: Lazy<Vec<BestBlogsWechatRow>> = Lazy::new(|| {
    let raw = include_str!("../assets/bestblogs-wechat.json");
    serde_json::from_str::<Vec<BestBlogsWechatRow>>(raw).unwrap_or_default()
});

static QIAOMU_SOURCE_DESCRIPTIONS: Lazy<std::collections::HashMap<String, String>> = Lazy::new(|| {
    let raw = include_str!("../assets/qiaomu-source-descriptions.json");
    serde_json::from_str::<std::collections::HashMap<String, String>>(raw).unwrap_or_default()
});

#[derive(Clone, Debug, Deserialize)]
struct BestBlogsWechatRow {
    name: String,
    url: String,
    #[serde(default, rename = "skipLegacyMigration")]
    skip_legacy_migration: bool,
    #[serde(default)]
    description: String,
}

pub fn lookup_qiaomu_source_description(id: &str, name: &str) -> String {
    if let Some(desc) = QIAOMU_SOURCE_DESCRIPTIONS.get(id) {
        let trimmed = desc.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let target = norm_wechat_name(name);
    if !target.is_empty() {
        if let Some(row) = BESTBLOGS_WECHAT
            .iter()
            .find(|r| norm_wechat_name(&r.name) == target)
        {
            let trimmed = row.description.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

fn norm_wechat_name(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn wechat_by_name(name: &str) -> Option<&'static BestBlogsWechatRow> {
    let target = norm_wechat_name(name);
    if target.is_empty() {
        return None;
    }
    BESTBLOGS_WECHAT
        .iter()
        .find(|row| norm_wechat_name(&row.name) == target)
}

pub fn lookup_bestblogs_wechat_by_name(name: &str) -> Option<(String, String)> {
    wechat_by_name(name).map(|row| (row.name.clone(), row.url.clone()))
}

const LEGACY_T5T6_WECHAT_NAMES: &[(&str, &str)] = &[
    ("3008229483", "向阳乔木推荐看"),
    ("3903697567", "AGENT橘"),
    ("3934419561", "赛博禅心"),
    ("3223096120", "数字生命卡兹克"),
    ("3572959446", "晚点LatePost"),
    ("3271041950", "新智元"),
];

pub fn lookup_bestblogs_wechat_for_legacy_t5t6(url: &str, title: &str) -> Option<(String, String)> {
    let lower = url.to_ascii_lowercase();
    if let Some((_, rest)) = lower.split_once("mp_wxs_") {
        let num: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Some((_, canonical)) = LEGACY_T5T6_WECHAT_NAMES.iter().find(|(id, _)| *id == num) {
            if let Some(hit) = lookup_bestblogs_wechat_by_name(canonical) {
                return Some(hit);
            }
        }
    }
    // 旧订阅的自定义标题可能与新增公众号同名，不能据此更换地址。
    wechat_by_name(title)
        .filter(|row| !row.skip_legacy_migration)
        .map(|row| (row.name.clone(), row.url.clone()))
}

pub fn wechat_rss() -> Vec<DiscoveryItem> {
    let featured_rows = [
        ("qiaomu", "向阳乔木推荐看", "AI 产品与工具实测，也聊模型进展和使用体验。"),
        ("agentju", "AGENT橘", "关注 AI Agent、新模型，以及技术如何改变日常工作。"),
        ("cyberzen", "赛博禅心", "追踪 AI 产品、机器人与技术落地现场。"),
        ("kazike", "数字生命卡兹克", "实测 AI 工具和模型，分享具体用法与体验。"),
        ("latepost", "晚点LatePost", "报道科技与商业公司，观察产品和产业变化。"),
        ("xinzhiyuan", "新智元", "追踪人工智能研究、模型动态与产业新闻。"),
        ("guizang", "歸藏的AI工具箱", "聚焦 AI 工具、设计工作流与生成式产品实践。"),
        ("lijigang", "李继刚", "提示词工程、思维模型与人机协作深度笔记。"),
    ];
    let mut seen = std::collections::HashSet::new();
    let mut items: Vec<DiscoveryItem> = featured_rows
        .into_iter()
        .filter_map(|(id, name, desc)| {
            let (matched_name, url) = lookup_bestblogs_wechat_by_name(name)?;
            seen.insert(norm_wechat_name(&matched_name));
            Some(DiscoveryItem {
                id: format!("wechat-{id}"),
                name: matched_name,
                subtitle: "精选公众号 · BestBlogs".to_string(),
                description: desc.to_string(),
                collection: "wechat".to_string(),
                kind: "rss".to_string(),
                url,
                site: None,
                tags: vec!["微信公众号".to_string(), "BestBlogs".to_string()],
                cover: None,
                is_video: false,
                has_deep: false,
            })
        })
        .collect();

    for (idx, row) in BESTBLOGS_WECHAT.iter().enumerate() {
        let key = norm_wechat_name(&row.name);
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        let desc = row.description.trim();
        let description = if !desc.is_empty() {
            desc.to_string()
        } else {
            "BestBlogs 公开维护的免费微信公众号 RSS 源，免登录直订。".to_string()
        };
        items.push(DiscoveryItem {
            id: format!("wechat-bb-{idx}"),
            name: row.name.clone(),
            subtitle: "BestBlogs 精选公众号".to_string(),
            description,
            collection: "wechat".to_string(),
            kind: "rss".to_string(),
            url: row.url.clone(),
            site: None,
            tags: vec!["微信公众号".to_string(), "BestBlogs".to_string()],
            cover: None,
            is_video: false,
            has_deep: false,
        });
    }
    items
}

pub fn media_picks() -> Vec<DiscoveryItem> {
    picks::all()
        .into_iter()
        .map(|p| DiscoveryItem {
            id: p.id,
            name: if !p.zh.is_empty() && p.zh != p.title {
                format!("{} · {}", p.zh, p.title)
            } else {
                p.title
            },
            subtitle: p.by,
            description: p.intro,
            collection: "media".to_string(),
            kind: "media".to_string(),
            url: p.input,
            site: None,
            tags: p.topics,
            cover: if p.cover.is_empty() { None } else { Some(p.cover) },
            is_video: p.video,
            has_deep: p.deep,
        })
        .collect()
}

pub fn query_discovery(collection: &str, query: &str, limit: usize) -> (Vec<DiscoveryItem>, usize) {
    query_discovery_page(collection, query, 0, limit)
}

pub fn query_discovery_page(
    collection: &str,
    query: &str,
    offset: usize,
    limit: usize,
) -> (Vec<DiscoveryItem>, usize) {
    let q = query.trim().to_lowercase();
    let owned;
    let pool: &[DiscoveryItem] = match collection {
        "blogs" => independent_blogs(),
        _ => {
            owned = match collection {
                "featured" => featured_rss(),
                "wechat" => wechat_rss(),
                "media" => media_picks(),
                _ => {
                    let mut all = featured_rss();
                    all.extend(wechat_rss());
                    all.extend(media_picks());
                    all
                }
            };
            &owned
        }
    };
    let page_size = limit.clamp(1, 5_000);
    if q.is_empty() {
        let from = offset.min(pool.len());
        let end = (from + page_size).min(pool.len());
        return (pool[from..end].to_vec(), pool.len());
    }

    // 只复制命中的一页。全站检索借用博客目录，避免每次输入都复制数千条记录。
    let terms: Vec<_> = q.split_whitespace().collect();
    let extra = match collection {
        "blogs" | "wechat" | "media" | "featured" => &[][..],
        _ => independent_blogs(),
    };
    let mut items = Vec::new();
    let mut total = 0;
    for item in pool.iter().chain(extra) {
        let hay = format!("{} {} {} {} {}", item.name, item.subtitle,
            item.description, item.tags.join(" "), item.url).to_lowercase();
        if terms.iter().all(|term| hay.contains(term)) {
            if total >= offset && items.len() < page_size {
                items.push(item.clone());
            }
            total += 1;
        }
    }
    (items, total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blog_pages_cover_the_catalog_and_all_filtered_matches() {
        for query in ["", "技术"] {
            let (all, total) = query_discovery("blogs", query, independent_blogs().len());
            if query.is_empty() {
                assert_eq!(total, independent_blogs().len());
            }
            assert!(total > 200);
            let mut ids = Vec::new();
            for offset in (0..total).step_by(80) {
                let (page, count) = query_discovery_page("blogs", query, offset, 80);
                assert_eq!(count, total);
                assert_eq!(page.len(), (total - offset).min(80));
                ids.extend(page.into_iter().map(|item| item.id));
            }
            assert_eq!(ids, all.into_iter().map(|it| it.id).collect::<Vec<_>>());
            let (empty, count) = query_discovery_page("blogs", query, usize::MAX, 80);
            assert!(empty.is_empty());
            assert_eq!(count, total);
        }
    }

    #[test]
    fn wechat_rss_uses_bestblogs_and_no_legacy_t5t6() {
        let items = wechat_rss();
        assert!(!items.is_empty());
        assert!(
            items.iter().all(|it| !it.url.contains("rss.t5t6.com")),
            "wechat_rss must not expose stale rss.t5t6.com URLs"
        );
        for expected in [
            "向阳乔木推荐看",
            "AGENT橘",
            "赛博禅心",
            "数字生命卡兹克",
            "晚点LatePost",
            "新智元",
            "歸藏的AI工具箱",
            "李继刚",
        ] {
            let found = items.iter().find(|it| it.name == expected);
            assert!(found.is_some(), "missing featured WeChat feed: {expected}");
            assert!(
                found.unwrap().url.starts_with("https://wechat2rss.bestblogs.dev/feed/"),
                "featured WeChat feed {expected} should point to BestBlogs"
            );
        }
    }

    #[test]
    fn legacy_t5t6_lookup_resolves_by_id_and_title() {
        let (_, url_by_id) = lookup_bestblogs_wechat_for_legacy_t5t6(
            "https://rss.t5t6.com/weread/MP_WXS_3903697567.xml",
            "我重命名过的橘子",
        )
        .expect("should match AGENT橘 by MP_WXS id");
        assert!(url_by_id.starts_with("https://wechat2rss.bestblogs.dev/feed/"));

        let (_, url_by_title) = lookup_bestblogs_wechat_for_legacy_t5t6(
            "https://rss.t5t6.com/weread/MP_WXS_9999999999.xml",
            "笔记侠",
        )
        .expect("should match 笔记侠 by title");
        assert!(url_by_title.starts_with("https://wechat2rss.bestblogs.dev/feed/"));
    }

    #[test]
    fn new_wechat_sources_are_opt_in_even_for_matching_legacy_titles() {
        let legacy = "https://rss.t5t6.com/weread/MP_WXS_9999999999.xml";
        for name in ["京东零售技术", "深焦DeepFocus", "Android 开发者"] {
            assert!(lookup_bestblogs_wechat_by_name(name).is_some());
            assert!(lookup_bestblogs_wechat_for_legacy_t5t6(legacy, name).is_none());
        }
    }

    #[test]
    fn optional_sources_are_searchable_in_their_own_collections() {
        for (group, query, kind) in [
            ("blogs", "BestBlogs AI 早报", "rss"),
            ("blogs", "Obsidian Blog", "rss"),
            ("wechat", "京东零售技术", "rss"),
            ("media", "Fresh Air", "media"),
            ("media", "GitHub", "media"),
        ] {
            let (items, _) = query_discovery(group, query, 80);
            assert!(items.iter().any(|item| item.name == query
                && item.url.starts_with("https://") && item.kind == kind), "{query}");
        }
    }

    #[test]
    fn catalogs_have_curated_descriptions() {
        assert!(
            QIAOMU_SOURCE_DESCRIPTIONS.len() >= 200,
            "expected >= 200 curated Qiaomu source descriptions, got {}",
            QIAOMU_SOURCE_DESCRIPTIONS.len()
        );
        assert!(
            !lookup_qiaomu_source_description("lex-zh", "Lex Fridman · 中文精读").is_empty()
        );
        assert!(
            !lookup_qiaomu_source_description("paulgraham", "Paul Graham Essays").is_empty()
        );
        let wechat = wechat_rss();
        assert!(
            wechat.iter().all(|it| !it.description.trim().is_empty()
                && !it.description.contains("BestBlogs 公开维护的免费微信公众号")),
            "every WeChat feed should have a curated non-boilerplate description"
        );
        let blogs = independent_blogs();
        assert!(
            blogs.len() >= 2000,
            "expected >= 2000 curated independent blogs/newsletters, got {}",
            blogs.len()
        );
        let ids: std::collections::HashSet<&str> = blogs.iter().map(|it| it.id.as_str()).collect();
        assert_eq!(ids.len(), blogs.len(), "independent blog IDs must be unique");
        assert!(
            blogs.iter().all(|it| !it.description.trim().is_empty()
                && it.description != "中文独立博客 RSS 订阅"
                && it.description != "独立博客 RSS 订阅"),
            "every independent blog should have a curated description"
        );
        assert!(
            blogs.iter().any(|it| it.name == "Paul Graham - Essays"),
            "expected newly merged Paul Graham - Essays blog"
        );
        assert!(
            blogs.iter().any(|it| it.name == "SemiAnalysis"),
            "expected newly merged SemiAnalysis newsletter"
        );
        assert!(
            blogs.iter().any(|it| it.name == "The Pragmatic Engineer"),
            "expected newly merged The Pragmatic Engineer newsletter"
        );
        let picks = media_picks();
        assert!(
            picks.len() >= 180,
            "expected >= 180 media picks, got {}",
            picks.len()
        );
        let pick_ids: std::collections::HashSet<&str> = picks.iter().map(|it| it.id.as_str()).collect();
        assert_eq!(pick_ids.len(), picks.len(), "media pick IDs must be unique");
        assert!(
            picks.iter().all(|it| it.url.starts_with("http")
                && !it.description.trim().is_empty()
                && it.cover.as_deref().is_some_and(|c| c.starts_with("http"))),
            "every media pick should have valid url, description, and cover"
        );
        assert!(
            picks.iter().any(|it| it.name.contains("Founders")),
            "expected newly merged Founders podcast"
        );
        assert!(
            picks.iter().any(|it| it.name.contains("Darknet Diaries")),
            "expected newly merged Darknet Diaries podcast"
        );
        assert!(
            picks.iter().any(|it| it.name.contains("3Blue1Brown")),
            "expected newly merged 3Blue1Brown channel"
        );
    }
}
