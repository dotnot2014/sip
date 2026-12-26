/**
 * [INPUT]: depends on assets/bestblogs-social.json, crate::social::{SocialSearchPerson, get_secret, KEY_REDDIT_COOKIE}, crate::http_client, crate::bilibili, crate::youtube, crate::wechat_mp, crate::state::SipState
 * [OUTPUT]: provides curated_social_picks (full multi-platform popular accounts), list_starter_packs (cross-platform one-click bundles), live account searchers (GitHub/Reddit/Bilibili/YouTube), and unified platform content search (search_platform_content)
 * [POS]: Discovery & multi-platform search engine module called by social.rs and router.rs
 * [PROTOCOL]: Update this header on change, then check GEMINI.md
 */
use anyhow::Result;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Duration;

use crate::http_client;
use crate::social::{get_secret, SocialSearchPerson, KEY_REDDIT_COOKIE};
use crate::state::SipState;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StarterPack {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub tag: String,
    #[serde(default)]
    pub required_platforms: Vec<String>,
    pub items: Vec<SocialSearchPerson>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SocialContentItem {
    pub id: String,
    pub platform: String,
    pub title: String,
    pub snippet: String,
    pub url: String,
    pub author: String,
    pub author_url: Option<String>,
    pub published_text: Option<String>,
    pub metrics_text: Option<String>,
    pub cover: Option<String>,
    pub media_kind: String, // "article" | "video" | "repo" | "post"
}

fn make_pick(
    platform: &str,
    name: &str,
    handle: &str,
    url: &str,
    bio: &str,
    cat: &str,
    followers: Option<&str>,
) -> SocialSearchPerson {
    SocialSearchPerson {
        id: format!("pick:{platform}:{handle}"),
        platform: platform.to_string(),
        name: name.to_string(),
        handle: handle.to_string(),
        bio: bio.to_string(),
        avatar: None,
        followers: followers.map(|s| s.to_string()),
        input_url: url.to_string(),
        category: cat.to_string(),
        curated: true,
        subscribed: false,
    }
}

#[derive(Deserialize)]
struct BestBlogsSocialRow {
    platform: String,
    name: String,
    handle: String,
    url: String,
    #[serde(default)]
    bio: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    followers: Option<String>,
}

static BESTBLOGS_SOCIAL_PICKS: Lazy<Vec<SocialSearchPerson>> = Lazy::new(|| {
    let raw = include_str!("../assets/bestblogs-social.json");
    let rows: Vec<BestBlogsSocialRow> = serde_json::from_str(raw).unwrap_or_default();
    rows.into_iter()
        .map(|r| {
            make_pick(
                &r.platform,
                &r.name,
                &r.handle,
                &r.url,
                &r.bio,
                &r.category,
                r.followers.as_deref(),
            )
        })
        .collect()
});

/// 全平台高质量热门账号精选目录（保证每个平台都有开箱即用的丰富推荐）
pub fn curated_social_picks() -> Vec<SocialSearchPerson> {
    let rows: &[(&str, &str, &str, &str, &str, &str, Option<&str>)] = &[
        // ── X (Twitter) ───────────────────────────────────────────────────────
        ("x", "向阳乔木", "@vista8", "https://x.com/vista8", "AI 产品深度实测、独立开发与创作方法论。", "AI 与产品", Some("精选")),
        ("x", "Andrej Karpathy", "@karpathy", "https://x.com/karpathy", "Eureka Labs 创始人，前 Tesla/OpenAI 核心研究者，大模型科普与第一性原理思考。", "AI 研究", Some("1M+")),
        ("x", "Sam Altman", "@sama", "https://x.com/sama", "OpenAI CEO，AI 行业趋势与前沿发布。", "AI 前沿", Some("3M+")),
        ("x", "Ethan Mollick", "@emollick", "https://x.com/emollick", "沃顿商学院教授，《Co-Intelligence》作者，持续评测模型在真实工作中的能力。", "AI 应用", Some("300K+")),
        ("x", "Simon Willison", "@simonw", "https://x.com/simonw", "Datasette 与 LLM CLI 作者，高密度 AI 工程工具实测。", "独立开发", Some("120K+")),
        ("x", "Paul Graham", "@paulg", "https://x.com/paulg", "Y Combinator 联合创始人，创业与写作随笔。", "创业与写作", Some("2M+")),
        ("x", "Guillermo Rauch", "@rauchg", "https://x.com/rauchg", "Vercel CEO，前端工程与 AI Native Web 产品趋势。", "产品与工程", Some("250K+")),
        ("x", "宝玉", "@dotey", "https://x.com/dotey", "高质量中文 AI 译介、论文与工具洞察。", "AI 与产品", Some("200K+")),
        ("x", "歸藏 (Guizang)", "@op7418", "https://x.com/op7418", "AI 设计工具、视觉生成与前沿产品体验分享。", "AI 与设计", Some("150K+")),
        ("x", "Pieter Levels", "@levelsio", "https://x.com/levelsio", "独立开发者代表，公开分享产品收入与快速实验。", "独立开发", Some("600K+")),
        ("x", "swyx", "@swyx", "https://x.com/swyx", "Latent Space 联合主播，AI Engineer 社区发起人。", "AI 工程", Some("120K+")),
        ("x", "Anthropic", "@AnthropicAI", "https://x.com/AnthropicAI", "Claude 官方发布、对齐研究与开发者更新。", "AI 前沿", Some("800K+")),
        ("x", "Google DeepMind", "@GoogleDeepMind", "https://x.com/GoogleDeepMind", "Gemini 与前沿科学 AI 研究进展。", "AI 前沿", Some("1M+")),
        ("x", "OpenAI", "@OpenAI", "https://x.com/OpenAI", "模型发布与官方研究动态。", "AI 前沿", Some("3M+")),
        ("x", "Greg Brockman", "@gdb", "https://x.com/gdb", "OpenAI 联合创始人兼总裁，工程架构与模型演进动态。", "AI 前沿", Some("500K+")),
        ("x", "Shreyas Doshi", "@shreyas", "https://x.com/shreyas", "前 Stripe/Twitter 产品负责人，硅谷经典产品思维框架。", "产品思维", Some("400K+")),

        // ── 微博 ──────────────────────────────────────────────────────────────
        ("weibo", "雷军", "uid:1749127163", "https://weibo.com/u/1749127163", "小米创办人，产品思考、智能硬件与汽车动态。", "科技与商业", Some("2500万+")),
        ("weibo", "阮一峰", "uid:1400854834", "https://weibo.com/u/1400854834", "科技爱好者周刊作者，软件工程与开源生态观察。", "技术与阅读", Some("60万+")),
        ("weibo", "冯大辉", "uid:1557721227", "https://weibo.com/u/1557721227", "无码科技创始人，互联网产品与行业锐评。", "科技与商业", Some("150万+")),
        ("weibo", "和菜头", "uid:1195242865", "https://weibo.com/u/1195242865", "槽边往事作者，随笔、生活观察与写作。", "人文与写作", Some("300万+")),
        ("weibo", "少数派sspai", "uid:1763864245", "https://weibo.com/u/1763864245", "高效数字生活、工具测评与工作流分享。", "效率与工具", Some("100万+")),
        ("weibo", "机器之心", "uid:5703921756", "https://weibo.com/u/5703921756", "人工智能论文速递、模型评测与产业新闻。", "AI 前沿", Some("120万+")),
        ("weibo", "量子位", "uid:6105753431", "https://weibo.com/u/6105753431", "AI 行业动态、开源项目与科技热点。", "AI 前沿", Some("100万+")),
        ("weibo", "宝玉xp", "uid:1727858283", "https://weibo.com/u/1727858283", "AI 资讯翻译、Prompt 与工程实践分享。", "AI 与产品", Some("30万+")),
        ("weibo", "何同学", "uid:5629584323", "https://weibo.com/u/5629584323", "科技数码与创意硬件视频创作者。", "科技创意", Some("400万+")),
        ("weibo", "阑夕", "uid:1560906700", "https://weibo.com/u/1560906700", "科技行业评论人，AI、平台生态与互联网趋势分析。", "科技观察", Some("200万+")),

        // ── 知乎 ──────────────────────────────────────────────────────────────
        ("zhihu", "张佳玮", "zhihu:zhang-jia-wei", "https://www.zhihu.com/people/zhang-jia-wei", "随笔、文化、历史与体育长文写作者。", "人文与长文", Some("360万+")),
        ("zhihu", "李开复", "zhihu:kaifulee", "https://www.zhihu.com/people/kaifulee", "AI 产业、技术趋势与创业思考。", "AI 与科技", Some("250万+")),
        ("zhihu", "张俊林", "zhihu:zhang-jun-lin-97", "https://www.zhihu.com/people/zhang-jun-lin-97", "大模型架构与 NLP 深度技术专栏作者。", "AI 研究", Some("20万+")),
        ("zhihu", "苏剑林", "zhihu:spaces-ac-cn", "https://www.zhihu.com/people/spaces-ac-cn", "科学空间作者，大模型数学原理与 RoPE 发明者。", "AI 数学", Some("15万+")),
        ("zhihu", "木遥", "zhihu:mu-yao", "https://www.zhihu.com/people/mu-yao", "数学、AI 时代观察与高质量中文非虚构写作。", "人文与科技", Some("40万+")),
        ("zhihu", "机器之心", "zhihu:ji-qi-zhi-xin-65", "https://www.zhihu.com/people/ji-qi-zhi-xin-65", "前沿论文精读、开源模型解读与行业动态。", "AI 前沿", Some("100万+")),
        ("zhihu", "极客公园", "zhihu:geekpark", "https://www.zhihu.com/people/geekpark", "科技创业、AI 产品深度访谈与商业报道。", "科技商业", Some("80万+")),
        ("zhihu", "梁边妖", "zhihu:liang-bian-yao", "https://www.zhihu.com/people/liang-bian-yao", "产品体验、社会观察与幽默深度长文。", "产品与随笔", Some("90万+")),
        ("zhihu", "陈经", "zhihu:chen-jing-96", "https://www.zhihu.com/people/chen-jing-96", "数据驱动的科技产业与宏观经济分析。", "科技宏观", Some("60万+")),
        ("zhihu", "少数派", "zhihu:sspai", "https://www.zhihu.com/people/sspai", "软件工具评测、跨平台效率方法论。", "效率与工具", Some("70万+")),

        // ── 即刻 ──────────────────────────────────────────────────────────────
        ("jike", "瓦恁", "jike:82D23B32", "https://web.okjike.com/u/82D23B32-CF36-4C59-AD6F-D05E3552CBF3", "即刻 CEO，产品设计、创业复盘与 AI 工具观察。", "产品与思考", Some("精选")),
        ("jike", "歸藏", "jike:0ae2afa7", "https://web.okjike.com/u/0ae2afa7-9b10-4b3a-ab7e-15fbf847038d", "AI、大模型、独立开发与产品设计一线观察。", "AI 前沿", Some("精选")),
        ("jike", "李继刚", "jike:752D3103", "https://web.okjike.com/u/752D3103-1107-43A0-BA49-20EC29D09E36", "提示词架构师、深度思考与知识工具写作。", "思维与创作", Some("精选")),
        ("jike", "AI 探索站", "jike:topic:ai", "https://web.okjike.com/topic/63579abb6724cc583b9bba9a", "即刻高活跃 AI 工具、模型与落地经验交流圈子。", "AI 圈子", Some("12万+ 圈友")),
        ("jike", "JitHub 程序员", "jike:topic:jithub", "https://web.okjike.com/topic/55e02198dcef9f0e00d7b3c3", "开发者与独立开发者项目展示、开源分享与技术交流圈。", "开发与技术", Some("39万+ 圈友")),
        ("jike", "产品经理的日常", "jike:topic:pm", "https://web.okjike.com/topic/563a2995306dab1300a32227", "在这里聊聊产品，读懂产品经理、交互设计与增长实战。", "产品圈子", Some("20万+ 圈友")),
        ("jike", "优质长文分享会", "jike:topic:read", "https://web.okjike.com/topic/56d2fabe7cb3331100467e2b", "高质量深度好文、长篇报道与博客精选推荐与观点碰撞。", "深度阅读", Some("100万+ 圈友")),
        ("jike", "出海人的日常", "jike:topic:global", "https://web.okjike.com/topic/61e120ee29850b0010e0bf08", "独立产品出海、增长变现、支付与全球化实战经验交流圈。", "独立出海", Some("2.6万+ 圈友")),
        ("jike", "一个想法不一定对", "jike:topic:ideas", "https://web.okjike.com/topic/5aa21c7ae54af10017dc93f8", "抛出脑洞与产品灵感，听听即友们不同角度的观点碰撞。", "灵感与观点", Some("12万+ 圈友")),

        // ── B 站 ──────────────────────────────────────────────────────────────
        ("bilibili", "影视飓风", "bili:946974", "https://space.bilibili.com/946974", "顶级影像制作、AI 影视工作流与硬核器材评测。", "科技影像", Some("1000万+")),
        ("bilibili", "极客湾Geekerwan", "bili:25876945", "https://space.bilibili.com/25876945", "芯片架构、算力硬件与大模型本地推理硬核评测。", "硬核科技", Some("450万+")),
        ("bilibili", "跟李沐学AI", "bili:1567748478", "https://space.bilibili.com/1567748478", "前亚马逊首席科学家，经典 AI 论文逐段精读与实战。", "AI 教程", Some("120万+")),
        ("bilibili", "稚晖君", "bili:20259914", "https://space.bilibili.com/20259914", "具身智能、机器人与硬核开源硬件极客。", "机器人极客", Some("260万+")),
        ("bilibili", "小Lin说", "bili:520819684", "https://space.bilibili.com/520819684", "通俗易懂的全球金融、宏观经济与商业案例拆解。", "商业财经", Some("600万+")),
        ("bilibili", "毕导", "bili:254463269", "https://space.bilibili.com/254463269", "把硬核科学、数学与日常脑洞讲得极有意思的科普创作者。", "硬核科普", Some("650万+")),
        ("bilibili", "老师好我叫何同学", "bili:163637592", "https://space.bilibili.com/163637592", "创意硬件改造、人文视角科技体验视频。", "科技创意", Some("1200万+")),
        ("bilibili", "罗翔说刑法", "bili:517327498", "https://space.bilibili.com/517327498", "法学、哲学思考与经典案例的深度人文讲解。", "人文法学", Some("3000万+")),
        ("bilibili", "技术爬爬虾", "bili:316183842", "https://space.bilibili.com/316183842", "开源自部署工具、AI 工作流与全栈效率实践。", "开源工具", Some("100万+")),
        ("bilibili", "3Blue1Brown", "bili:88461692", "https://space.bilibili.com/88461692", "世界顶级数学与神经网络可视化讲解（官方中文号）。", "数学与 AI", Some("200万+")),

        // ── Reddit ────────────────────────────────────────────────────────────
        ("reddit", "r/LocalLLaMA", "r/LocalLLaMA", "https://www.reddit.com/r/LocalLLaMA", "开源大模型、本地推理与量化实战核心社区。", "AI 开源", Some("500K+")),
        ("reddit", "r/ClaudeAI", "r/ClaudeAI", "https://www.reddit.com/r/ClaudeAI", "Claude Code、工作流与工程提示词实践交流。", "AI 工程", Some("250K+")),
        ("reddit", "r/SideProject", "r/SideProject", "https://www.reddit.com/r/SideProject", "全球独立开发者产品冷启动与收入复盘。", "独立开发", Some("350K+")),
        ("reddit", "r/MachineLearning", "r/MachineLearning", "https://www.reddit.com/r/MachineLearning", "机器学习顶会论文讨论与前沿研究动态。", "AI 研究", Some("2.9M+")),
        ("reddit", "r/programming", "r/programming", "https://www.reddit.com/r/programming", "高质量软件工程文章、架构设计与语言演进讨论。", "软件工程", Some("6M+")),
        ("reddit", "r/selfhosted", "r/selfhosted", "https://www.reddit.com/r/selfhosted", "开源自托管服务、个人隐私工具与家庭服务器。", "开源自建", Some("500K+")),
        ("reddit", "r/Entrepreneur", "r/Entrepreneur", "https://www.reddit.com/r/Entrepreneur", "真实创业经验、商业模式拆解与增长策略。", "创业商业", Some("3.5M+")),
        ("reddit", "r/singularity", "r/singularity", "https://www.reddit.com/r/singularity", "AGI 进展、机器人与前沿科技趋势高频讨论。", "前沿科技", Some("3M+")),
        ("reddit", "r/Design", "r/Design", "https://www.reddit.com/r/Design", "交互设计、平面排版与产品美学案例交流。", "设计美学", Some("4M+")),
        ("reddit", "r/books", "r/books", "https://www.reddit.com/r/books", "全球读者书评、好书推荐与长文阅读讨论。", "阅读与书", Some("24M+")),

        // ── GitHub ────────────────────────────────────────────────────────────
        ("github", "GitHub Trending 今日", "trending/daily", "https://github.com/trending", "每日全球 GitHub 爆款新开源项目榜单，发现最新 AI 工具与工程框架（免登录）。", "开源风向", Some("每日热榜")),
        ("github", "GitHub Trending 每周", "trending/weekly", "https://github.com/trending?since=weekly", "每周 GitHub 增长最快的开源项目精选，过滤日内噪音（免登录）。", "开源风向", Some("每周热榜")),
        ("github", "Claude Code Releases", "anthropics/claude-code", "https://github.com/anthropics/claude-code", "Anthropic 官方终端 AI 编码助手发版更新（免登录 Atom）。", "开源发版", Some("热门")),
        ("github", "DeepSeek V3", "deepseek-ai/DeepSeek-V3", "https://github.com/deepseek-ai/DeepSeek-V3", "DeepSeek 模型开源仓库动态与版本发布。", "AI 开源", Some("95k ★")),
        ("github", "simonw/llm", "simonw/llm", "https://github.com/simonw/llm", "Simon Willison 维护的命令行大模型工具箱更新。", "开源工具", Some("8k ★")),
        ("github", "ollama/ollama", "ollama/ollama", "https://github.com/ollama/ollama", "最流行的本地大模型运行引擎与模型支持更新。", "本地推理", Some("130k ★")),
        ("github", "ggml-org/llama.cpp", "ggml-org/llama.cpp", "https://github.com/ggml-org/llama.cpp", "C/C++ 端侧大模型推理底层基础设施发版。", "推理引擎", Some("75k ★")),
        ("github", "vercel/ai", "vercel/ai", "https://github.com/vercel/ai", "TypeScript 全栈 AI SDK 与 Agent 开发框架更新。", "AI SDK", Some("15k ★")),
        ("github", "astral-sh/uv", "astral-sh/uv", "https://github.com/astral-sh/uv", "极速 Rust 编写的 Python 包与项目管理器发版。", "开发工具", Some("50k ★")),
        ("github", "openai/codex", "openai/codex", "https://github.com/openai/codex", "OpenAI 开源终端编码 Agent CLI 发版与动态。", "AI 编程", Some("热门")),
        ("github", "tauri-apps/tauri", "tauri-apps/tauri", "https://github.com/tauri-apps/tauri", "Rust 跨平台轻量桌面与移动应用框架发版。", "客户端框架", Some("90k ★")),
        ("github", "shadcn-ui/ui", "shadcn-ui/ui", "https://github.com/shadcn-ui/ui", "现代 Web 设计系统与可复制组件库更新。", "前端设计", Some("85k ★")),

        // ── Hacker News ───────────────────────────────────────────────────────
        ("hn", "Hacker News 热门", "HN Front Page", "https://news.ycombinator.com/", "中文速读 × 精选评论 × 原文精读双核阅读（免登录）。", "科技资讯", Some("每日必读")),
        ("hn", "Show HN 创造者", "Show HN", "https://news.ycombinator.com/show", "每日独立开发者亲手发布的最新作品与开源项目。", "独立开发", Some("产品雷达")),
        ("hn", "Ask HN 深度讨论", "Ask HN", "https://news.ycombinator.com/ask", "全球工程师关于技术选型、职业与创业的坦诚讨论。", "技术问答", Some("高密度")),
        ("hn", "HN 经典精选", "HN Best", "https://news.ycombinator.com/best", "近期社区投票最高、经得起沉淀的深度文章。", "精华沉淀", Some("精选")),

        // ── Bluesky ───────────────────────────────────────────────────────────
        ("bluesky", "Simon Willison", "@simonwillison.net", "https://bsky.app/profile/simonwillison.net", "Bluesky 同步更新的 AI 工程日志（免登录免费直连）。", "独立开发", Some("免费直连")),
        ("bluesky", "Ethan Mollick", "@emollick.bsky.social", "https://bsky.app/profile/emollick.bsky.social", "AI 研究与教学一线实测（Bluesky 免费直连）。", "AI 应用", Some("免费直连")),
        ("bluesky", "Paul Graham (Archive)", "@paulg.bsky.social", "https://bsky.app/profile/paulg.bsky.social", "创业与写作精华分享。", "创业与写作", Some("免费直连")),
        ("bluesky", "Dan Abramov", "@danabra.mov", "https://bsky.app/profile/danabra.mov", "React 核心思想与 Bluesky 协议工程深度思考。", "前端架构", Some("免费直连")),
        ("bluesky", "Jay Graber", "@jay.bsky.team", "https://bsky.app/profile/jay.bsky.team", "Bluesky CEO，开放社交协议与产品演进观察。", "产品趋势", Some("免费直连")),
        ("bluesky", "MIT Tech Review", "@techreview.com", "https://bsky.app/profile/techreview.com", "麻省理工科技评论前沿报道。", "科技媒体", Some("免费直连")),

        // ── Pinterest ─────────────────────────────────────────────────────────
        ("pinterest", "500px", "@500px", "https://www.pinterest.com/500px/feed.rss", "全球摄影师精选作品与视觉构图灵感。", "摄影美学", Some("免登录直连")),
        ("pinterest", "My Modern Met", "@mymodernmet", "https://www.pinterest.com/mymodernmet/feed.rss", "当代艺术、插画与创意文化精选图库。", "艺术创意", Some("免登录直连")),
        ("pinterest", "designboom", "@designboom", "https://www.pinterest.com/designboom/feed.rss", "工业设计、建筑美学与前沿创意项目。", "设计与建筑", Some("免登录直连")),
        ("pinterest", "Contemporist · Architecture", "@contemporist/architecture", "https://www.pinterest.com/contemporist/architecture.rss", "当代极简住宅、室内与空间建筑摄影。", "建筑空间", Some("免登录直连")),
        ("pinterest", "Food52", "@food52", "https://www.pinterest.com/food52/feed.rss", "食谱摄影、餐桌美学与烘焙灵感。", "美食生活", Some("免登录直连")),
        ("pinterest", "Etsy", "@etsy", "https://www.pinterest.com/etsy/feed.rss", "手工器物、家居装饰与独立设计师好物。", "手作器物", Some("免登录直连")),
    ];

    let mut out: Vec<SocialSearchPerson> = rows
        .iter()
        .map(|(platform, name, handle, url, bio, cat, followers)| {
            make_pick(platform, name, handle, url, bio, cat, *followers)
        })
        .collect();
    let mut seen: HashSet<(String, String)> = out
        .iter()
        .map(|p| (p.platform.clone(), p.input_url.to_ascii_lowercase()))
        .collect();
    for extra in BESTBLOGS_SOCIAL_PICKS.iter() {
        let key = (extra.platform.clone(), extra.input_url.to_ascii_lowercase());
        if seen.insert(key) {
            out.push(extra.clone());
        }
    }
    out
}

/// 跨平台主题一键订阅包（Starter Packs）
pub fn list_starter_packs(state: &SipState) -> Value {
    let subscribed_urls: HashSet<String> = state
        .rss_db
        .lock()
        .list_personal_feeds()
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.url.trim().trim_end_matches('/').to_ascii_lowercase())
        .collect();

    let media_urls: HashSet<String> = subcast_core::db::list_shows(&state.subcast.db.lock())
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.feed_url.trim().trim_end_matches('/').to_ascii_lowercase())
        .collect();

    let all_picks = curated_social_picks();
    let is_subscribed = |url: &str| -> bool {
        let norm = url.trim().trim_end_matches('/').to_ascii_lowercase();
        subscribed_urls.contains(&norm) || media_urls.contains(&norm)
    };
    let find_pick = |platform: &str, handle: &str| -> Option<SocialSearchPerson> {
        let mut p = all_picks
            .iter()
            .find(|x| x.platform == platform && x.handle == handle)?
            .clone();
        p.subscribed = is_subscribed(&p.input_url);
        Some(p)
    };
    let custom_pick = |platform: &str, name: &str, handle: &str, url: &str, bio: &str, cat: &str| -> SocialSearchPerson {
        let mut p = make_pick(platform, name, handle, url, bio, cat, None);
        p.subscribed = is_subscribed(url);
        p
    };

    // 4 × 100% 免登录全模态主题包 + 2 × 带登录态检测的社交专享包（2×3 整齐网格）
    let packs: Vec<StarterPack> = vec![
        StarterPack {
            id: "ai-frontier".to_string(),
            title: "AI 一线前沿".to_string(),
            subtitle: "播客、视频、工程日志与热门社区，零登录门槛追踪大模型前沿".to_string(),
            tag: "免登录 · AI".to_string(),
            required_platforms: vec![],
            items: [
                Some(custom_pick(
                    "podcast",
                    "Next Token｜词元之外",
                    "nexttoken",
                    "https://rss.qiaomu.ai/sources/nexttoken",
                    "AI 圈一线从业者的中文长对谈播客。",
                    "AI 播客",
                )),
                Some(custom_pick(
                    "youtube",
                    "Dwarkesh Podcast",
                    "@DwarkeshPatel",
                    "https://www.youtube.com/@DwarkeshPatel",
                    "深度访谈 AI 实验室负责人与顶尖研究者，硬核又好懂。",
                    "AI 访谈",
                )),
                Some(custom_pick(
                    "podcast",
                    "Latent Space",
                    "latentspace",
                    "https://rss.qiaomu.ai/sources/latentspace",
                    "写给 AI 工程师的一线实践与工具访谈。",
                    "AI 工程",
                )),
                find_pick("bilibili", "bili:1567748478"),
                find_pick("reddit", "r/LocalLLaMA"),
                find_pick("bluesky", "@simonwillison.net"),
            ]
            .into_iter()
            .flatten()
            .collect(),
        },
        StarterPack {
            id: "open-source-radar".to_string(),
            title: "开源热点与工程风向".to_string(),
            subtitle: "GitHub Trending 每日/每周爆款项目、Hacker News 与一线工程讨论".to_string(),
            tag: "免登录 · 开源".to_string(),
            required_platforms: vec![],
            items: [
                find_pick("github", "trending/daily"),
                find_pick("github", "trending/weekly"),
                find_pick("hn", "HN Front Page"),
                find_pick("hn", "Show HN"),
                find_pick("reddit", "r/ClaudeAI"),
                find_pick("bluesky", "@danabra.mov"),
            ]
            .into_iter()
            .flatten()
            .collect(),
        },
        StarterPack {
            id: "cn-deep-reading".to_string(),
            title: "中文深度阅读与周刊".to_string(),
            subtitle: "高质量中文独立博客与科技周刊，免登录直读全文".to_string(),
            tag: "免登录 · 中文".to_string(),
            required_platforms: vec![],
            items: vec![
                custom_pick(
                    "blogs",
                    "向阳乔木博客",
                    "blog.qiaomu.ai",
                    "https://blog.qiaomu.ai/feed.xml",
                    "AI 工具与独立产品深度实测、方法论与创作思考。",
                    "AI 与产品",
                ),
                custom_pick(
                    "blogs",
                    "阮一峰的网络日志",
                    "ruanyifeng.com",
                    "https://www.ruanyifeng.com/blog/atom.xml",
                    "科技爱好者周刊、开发教程与长期技术观察。",
                    "技术周刊",
                ),
                custom_pick(
                    "blogs",
                    "潮流周刊 · Tw93",
                    "weekly.tw93.fun",
                    "https://weekly.tw93.fun/rss.xml",
                    "每周分享科技、产品、开源项目与生活灵感。",
                    "产品与工具",
                ),
                custom_pick(
                    "blogs",
                    "槽边往事 · 和菜头",
                    "hecaitou.com",
                    "https://www.hecaitou.com/feeds/posts/default?alt=rss",
                    "日常见闻、文化观察与个人经验写作。",
                    "人文观察",
                ),
                custom_pick(
                    "blogs",
                    "云风的 BLOG",
                    "blog.codingnow.com",
                    "https://blog.codingnow.com/atom.xml",
                    "游戏开发、系统设计与工程实践的一手记录。",
                    "系统工程",
                ),
                custom_pick(
                    "blogs",
                    "Reorx’s Forge",
                    "reorx.com",
                    "https://reorx.com/feed.xml",
                    "软件开发、生产力工具与数字生活的独立思考。",
                    "独立开发",
                ),
            ],
        },
        StarterPack {
            id: "hardcore-video".to_string(),
            title: "硬核科技与视听精选".to_string(),
            subtitle: "B 站高口碑硬核科普、芯片算力、具身智能与数学可视化".to_string(),
            tag: "免登录 · 视听".to_string(),
            required_platforms: vec![],
            items: [
                find_pick("bilibili", "bili:946974"),
                find_pick("bilibili", "bili:25876945"),
                find_pick("bilibili", "bili:20259914"),
                find_pick("bilibili", "bili:88461692"),
                find_pick("bilibili", "bili:520819684"),
                find_pick("bilibili", "bili:254463269"),
            ]
            .into_iter()
            .flatten()
            .collect(),
        },
        StarterPack {
            id: "x-ai-builders".to_string(),
            title: "X 平台 AI 与独立开发圈".to_string(),
            subtitle: "连接 X 账号后实时追踪大模型研究者、AI 实验室与独立开发者一手动态".to_string(),
            tag: "需连接 X".to_string(),
            required_platforms: vec!["x".to_string()],
            items: [
                find_pick("x", "@karpathy"),
                find_pick("x", "@AnthropicAI"),
                find_pick("x", "@simonw"),
                find_pick("x", "@dotey"),
                find_pick("x", "@levelsio"),
                find_pick("x", "@vista8"),
            ]
            .into_iter()
            .flatten()
            .collect(),
        },
        StarterPack {
            id: "cn-social-thinkers".to_string(),
            title: "中文社交圈深度观察".to_string(),
            subtitle: "连接微博、即刻或知乎后，同步订阅高密度中文科技观察与长文作者".to_string(),
            tag: "需连接社交".to_string(),
            required_platforms: vec!["weibo".to_string(), "jike".to_string(), "zhihu".to_string()],
            items: [
                find_pick("weibo", "uid:1400854834"),
                find_pick("weibo", "uid:1557721227"),
                find_pick("weibo", "uid:1195242865"),
                find_pick("jike", "jike:82D23B32"),
                find_pick("jike", "jike:752D3103"),
                find_pick("zhihu", "zhihu:zhang-jia-wei"),
            ]
            .into_iter()
            .flatten()
            .collect(),
        },
    ];

    json!({ "packs": packs })
}

// ── Live Account Searchers for GitHub / Reddit / Bilibili ────────────────────

fn format_compact_count(n: u64) -> String {
    if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}k", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

/// 免登录搜索 GitHub 热门仓库（用于订阅 Releases / 动态）
pub async fn search_github_live(query: &str, max_items: usize) -> Vec<SocialSearchPerson> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let client = http_client::client();
    let url = format!(
        "https://api.github.com/search/repositories?q={}&sort=stars&order=desc&per_page={}",
        urlencoding::encode(q),
        max_items.clamp(1, 20)
    );
    let resp = match client
        .get(&url)
        .timeout(Duration::from_secs(4))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "SipReader/1.0")
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };
    let body: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(items) = body.get("items").and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .take(max_items)
        .filter_map(|it| {
            let full_name = it.get("full_name").and_then(Value::as_str)?;
            let html_url = it.get("html_url").and_then(Value::as_str)?;
            let desc = it
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("GitHub 开源仓库发版与动态");
            let stars = it.get("stargazers_count").and_then(Value::as_u64).unwrap_or(0);
            let lang = it.get("language").and_then(Value::as_str).unwrap_or("开源仓库");
            let avatar = it
                .get("owner")
                .and_then(|o| o.get("avatar_url"))
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            Some(SocialSearchPerson {
                id: format!("gh:repo:{full_name}"),
                platform: "github".to_string(),
                name: full_name.to_string(),
                handle: full_name.to_string(),
                bio: desc.to_string(),
                avatar,
                followers: Some(format!("{} ★", format_compact_count(stars))),
                input_url: html_url.to_string(),
                category: lang.to_string(),
                curated: false,
                subscribed: false,
            })
        })
        .collect()
}

/// 搜索 Reddit Subreddits（支持免登录公开搜索，若有登录 Cookie 自动携带）
pub async fn search_reddit_live(
    state: &SipState,
    query: &str,
    max_items: usize,
) -> Vec<SocialSearchPerson> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let client = http_client::client();
    let url = format!(
        "https://www.reddit.com/subreddits/search.json?q={}&limit={}&include_over_18=false",
        urlencoding::encode(q),
        max_items.clamp(1, 20)
    );
    let mut req = client
        .get(&url)
        .timeout(Duration::from_secs(4))
        .header(
            "User-Agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) SipReader/1.0",
        )
        .header("Accept", "application/json");
    if let Some(cookie) = get_secret(state, KEY_REDDIT_COOKIE) {
        if !cookie.trim().is_empty() {
            req = req.header("Cookie", cookie);
        }
    }
    let resp = match req.send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };
    let body: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(children) = body
        .get("data")
        .and_then(|d| d.get("children"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };
    children
        .iter()
        .take(max_items)
        .filter_map(|child| {
            let d = child.get("data")?;
            if d.get("over18").and_then(Value::as_bool).unwrap_or(false) {
                return None;
            }
            let sub = d.get("display_name").and_then(Value::as_str)?;
            let prefixed = d
                .get("display_name_prefixed")
                .and_then(Value::as_str)
                .unwrap_or(sub);
            let title = d.get("title").and_then(Value::as_str).unwrap_or(prefixed);
            let desc = d
                .get("public_description")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(title);
            let subs = d.get("subscribers").and_then(Value::as_u64).unwrap_or(0);
            let icon = d
                .get("community_icon")
                .and_then(Value::as_str)
                .or_else(|| d.get("icon_img").and_then(Value::as_str))
                .map(|s| s.replace("&amp;", "&"))
                .filter(|s| s.starts_with("http"));
            Some(SocialSearchPerson {
                id: format!("reddit:sub:{sub}"),
                platform: "reddit".to_string(),
                name: prefixed.to_string(),
                handle: prefixed.to_string(),
                bio: desc.trim().to_string(),
                avatar: icon,
                followers: if subs > 0 {
                    Some(format!("{} 成员", format_compact_count(subs)))
                } else {
                    None
                },
                input_url: format!("https://www.reddit.com/r/{sub}"),
                category: "社区".to_string(),
                curated: false,
                subscribed: false,
            })
        })
        .collect()
}

/// 搜索 B 站 UP 主（委托现有 bilibili::search）
pub async fn search_bilibili_live(
    state: &SipState,
    query: &str,
    max_items: usize,
) -> Vec<SocialSearchPerson> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let res = match crate::bilibili::search(state, q, "channel", max_items.clamp(1, 20)).await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(arr) = res.get("results").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .take(max_items)
        .filter_map(|it| {
            let title = it.get("title").and_then(Value::as_str)?;
            let feed_url = it.get("feedUrl").and_then(Value::as_str)?;
            let id = it
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or(title);
            let intro = it
                .get("intro")
                .and_then(Value::as_str)
                .unwrap_or("B 站 UP 主投稿频道");
            let cover = it
                .get("cover")
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            let fans = it.get("fans").and_then(Value::as_u64).unwrap_or(0);
            let subscribed = it.get("subscribed").and_then(Value::as_bool).unwrap_or(false);
            Some(SocialSearchPerson {
                id: format!("bili:up:{id}"),
                platform: "bilibili".to_string(),
                name: title.to_string(),
                handle: format!("bili:{id}"),
                bio: intro.to_string(),
                avatar: cover,
                followers: if fans > 0 {
                    Some(format!("{} 粉丝", format_compact_count(fans)))
                } else {
                    None
                },
                input_url: feed_url.to_string(),
                category: "B 站 UP 主".to_string(),
                curated: false,
                subscribed,
            })
        })
        .collect()
}

// ── Unified Platform Content Search (/social/search-content) ─────────────────

async fn search_hn_content(query: &str, limit: usize) -> Vec<SocialContentItem> {
    let client = http_client::client();
    let url = format!(
        "https://hn.algolia.com/api/v1/search?query={}&tags=story&hitsPerPage={}",
        urlencoding::encode(query),
        limit.clamp(1, 25)
    );
    let resp = match client.get(&url).timeout(Duration::from_secs(4)).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };
    let body: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(hits) = body.get("hits").and_then(Value::as_array) else {
        return Vec::new();
    };
    hits.iter()
        .filter_map(|h| {
            let obj_id = h.get("objectID").and_then(Value::as_str)?;
            let title = h.get("title").and_then(Value::as_str)?;
            let target_url = h
                .get("url")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("https://news.ycombinator.com/item?id={obj_id}"));
            let author = h.get("author").and_then(Value::as_str).unwrap_or("HN");
            let points = h.get("points").and_then(Value::as_u64).unwrap_or(0);
            let comments = h.get("num_comments").and_then(Value::as_u64).unwrap_or(0);
            let created = h
                .get("created_at")
                .and_then(Value::as_str)
                .map(|s| s.chars().take(10).collect::<String>());
            let domain = reqwest::Url::parse(&target_url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_string()))
                .unwrap_or_else(|| "news.ycombinator.com".to_string());
            Some(SocialContentItem {
                id: format!("hn:story:{obj_id}"),
                platform: "hn".to_string(),
                title: title.to_string(),
                snippet: format!("{domain} · HN 讨论 https://news.ycombinator.com/item?id={obj_id}"),
                url: target_url,
                author: author.to_string(),
                author_url: Some(format!("https://news.ycombinator.com/user?id={author}")),
                published_text: created,
                metrics_text: Some(format!("{points} 赞 · {comments} 评论")),
                cover: None,
                media_kind: "article".to_string(),
            })
        })
        .collect()
}

async fn search_reddit_content(state: &SipState, query: &str, limit: usize) -> Vec<SocialContentItem> {
    search_reddit_posts(state, query, "relevance", None, limit).await
}

/// Fast sort-aware Reddit search with optional subreddit scope and ISO publication date.
pub async fn search_reddit_posts(
    state: &SipState,
    query: &str,
    sort: &str,
    subreddit: Option<&str>,
    limit: usize,
) -> Vec<SocialContentItem> {
    search_reddit_posts_with_notice(state, query, sort, subreddit, limit)
        .await
        .0
}

/// Same as `search_reddit_posts` but returns an actionable notice on HTTP 403/429/network failures.
pub async fn search_reddit_posts_with_notice(
    state: &SipState,
    query: &str,
    sort: &str,
    subreddit: Option<&str>,
    limit: usize,
) -> (Vec<SocialContentItem>, Option<String>) {
    let q = query.trim();
    if q.is_empty() {
        return (Vec::new(), None);
    }
    let reddit_sort = match sort.trim().to_ascii_lowercase().as_str() {
        "latest" | "new" => "new",
        "top" => "top",
        "hot" => "hot",
        _ => "relevance",
    };
    let clean_sub = subreddit
        .map(str::trim)
        .map(|s| s.trim_start_matches("r/").trim_start_matches("/r/").trim_end_matches('/'))
        .filter(|s| !s.is_empty());
    let cap = limit.clamp(1, 25);
    let url = if let Some(sub) = clean_sub {
        format!(
            "https://www.reddit.com/r/{}/search.json?q={}&restrict_sr=1&sort={reddit_sort}&limit={cap}&include_over_18=false",
            urlencoding::encode(sub),
            urlencoding::encode(q),
        )
    } else {
        format!(
            "https://www.reddit.com/search.json?q={}&sort={reddit_sort}&limit={cap}&include_over_18=false",
            urlencoding::encode(q),
        )
    };
    let client = http_client::client();
    let mut req = client
        .get(&url)
        .timeout(Duration::from_secs(5))
        .header(
            "User-Agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) SipReader/1.0",
        )
        .header("Accept", "application/json");
    if let Some(cookie) = get_secret(state, KEY_REDDIT_COOKIE) {
        if !cookie.trim().is_empty() {
            req = req.header("Cookie", cookie);
        }
    }
    let resp = match req.send().await {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            let code = r.status().as_u16();
            if (code == 403 || code == 429) && clean_sub.is_none() && crate::everyinfra::is_configured(state) {
                match crate::everyinfra::search_platform_posts(state, "reddit", q, sort, cap).await {
                    Ok(items) => return (items, None),
                    Err(ei_err) => {
                        return (
                            Vec::new(),
                            Some(format!("Reddit 返回 HTTP {code}，EveryInfra 兜底也失败：{ei_err}")),
                        );
                    }
                }
            }
            let note = if code == 403 || code == 429 {
                format!(
                    "Reddit 返回 HTTP {code}（限制匿名请求），请在 Sip「设置 → 社交平台 → Reddit」登录或填入 Cookie，或配置 EveryInfra API Key 后重试"
                )
            } else {
                format!("Reddit 请求失败：HTTP {code}")
            };
            return (Vec::new(), Some(note));
        }
        Err(e) => {
            if clean_sub.is_none() && crate::everyinfra::is_configured(state) {
                if let Ok(items) = crate::everyinfra::search_platform_posts(state, "reddit", q, sort, cap).await {
                    return (items, None);
                }
            }
            return (Vec::new(), Some(format!("Reddit 网络错误：{e}")));
        }
    };
    let body: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return (Vec::new(), Some("Reddit 返回内容不是有效 JSON".into())),
    };
    let Some(children) = body
        .get("data")
        .and_then(|d| d.get("children"))
        .and_then(Value::as_array)
    else {
        return (Vec::new(), None);
    };
    let items = children
        .iter()
        .filter_map(|c| {
            let d = c.get("data")?;
            if d.get("over_18").and_then(Value::as_bool).unwrap_or(false) {
                return None;
            }
            let id = d.get("id").and_then(Value::as_str)?;
            let title = d.get("title").and_then(Value::as_str)?;
            let sub = d.get("subreddit").and_then(Value::as_str).unwrap_or("reddit");
            let permalink = d.get("permalink").and_then(Value::as_str).unwrap_or("");
            let post_url = if permalink.starts_with('/') {
                format!("https://www.reddit.com{permalink}")
            } else {
                d.get("url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string()
            };
            let selftext = d
                .get("selftext")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let snippet = if selftext.is_empty() {
                format!("发布于 r/{sub}")
            } else {
                selftext.chars().take(180).collect()
            };
            let score = d.get("score").and_then(Value::as_i64).unwrap_or(0);
            let comments = d.get("num_comments").and_then(Value::as_u64).unwrap_or(0);
            let published_text = d
                .get("created_utc")
                .and_then(Value::as_f64)
                .and_then(|ts| chrono::DateTime::from_timestamp(ts as i64, 0))
                .map(|dt| dt.format("%Y-%m-%d").to_string());
            Some(SocialContentItem {
                id: format!("reddit:post:{id}"),
                platform: "reddit".to_string(),
                title: title.to_string(),
                snippet,
                url: post_url,
                author: format!("r/{sub}"),
                author_url: Some(format!("https://www.reddit.com/r/{sub}")),
                published_text,
                metrics_text: Some(format!("{score} 赞 · {comments} 评论")),
                cover: None,
                media_kind: "post".to_string(),
            })
        })
        .collect();
    (items, None)
}

/// Fast sort-aware Hacker News Algolia search (`latest`/`new` uses `search_by_date`).
pub async fn search_hn_posts(query: &str, sort: &str, limit: usize) -> Vec<SocialContentItem> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let endpoint = match sort.trim().to_ascii_lowercase().as_str() {
        "latest" | "new" => "search_by_date",
        _ => "search",
    };
    let client = http_client::client();
    let url = format!(
        "https://hn.algolia.com/api/v1/{endpoint}?query={}&tags=story&hitsPerPage={}",
        urlencoding::encode(q),
        limit.clamp(1, 25)
    );
    let resp = match client.get(&url).timeout(Duration::from_secs(5)).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };
    let body: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(hits) = body.get("hits").and_then(Value::as_array) else {
        return Vec::new();
    };
    hits.iter()
        .filter_map(|h| {
            let obj_id = h.get("objectID").and_then(Value::as_str)?;
            let title = h.get("title").and_then(Value::as_str)?;
            let target_url = h
                .get("url")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("https://news.ycombinator.com/item?id={obj_id}"));
            let author = h.get("author").and_then(Value::as_str).unwrap_or("HN");
            let points = h.get("points").and_then(Value::as_u64).unwrap_or(0);
            let comments = h.get("num_comments").and_then(Value::as_u64).unwrap_or(0);
            let created = h
                .get("created_at")
                .and_then(Value::as_str)
                .map(|s| s.chars().take(10).collect::<String>());
            let domain = reqwest::Url::parse(&target_url)
                .ok()
                .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").to_string()))
                .unwrap_or_else(|| "news.ycombinator.com".to_string());
            Some(SocialContentItem {
                id: format!("hn:story:{obj_id}"),
                platform: "hn".to_string(),
                title: title.to_string(),
                snippet: format!("{domain} · HN 讨论 https://news.ycombinator.com/item?id={obj_id}"),
                url: target_url,
                author: author.to_string(),
                author_url: Some(format!("https://news.ycombinator.com/user?id={author}")),
                published_text: created,
                metrics_text: Some(format!("{points} 赞 · {comments} 评论")),
                cover: None,
                media_kind: "article".to_string(),
            })
        })
        .collect()
}

/// Fetches a full Reddit thread JSON (post selftext, optional external link, and flattened top comments).
pub async fn fetch_reddit_thread(
    state: &SipState,
    url: &str,
    max_comments: usize,
) -> Result<Value> {
    let base = url
        .trim()
        .split('?')
        .next()
        .unwrap_or(url)
        .trim_end_matches('/')
        .trim_end_matches(".json");
    let json_url = format!("{base}.json?limit={}&depth=3&raw_json=1", max_comments.clamp(5, 50));
    let client = http_client::client();
    let mut req = client
        .get(&json_url)
        .timeout(Duration::from_secs(6))
        .header(
            "User-Agent",
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) SipReader/1.0",
        )
        .header("Accept", "application/json");
    if let Some(cookie) = get_secret(state, KEY_REDDIT_COOKIE) {
        if !cookie.trim().is_empty() {
            req = req.header("Cookie", cookie);
        }
    }
    let resp = req.send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("Reddit 线程请求失败：HTTP {}", resp.status());
    }
    let body: Value = resp.json().await?;
    let listings = body
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("Reddit 线程 JSON 格式异常"))?;
    let post = listings
        .first()
        .and_then(|v| v["data"]["children"].as_array())
        .and_then(|a| a.first())
        .map(|c| &c["data"])
        .ok_or_else(|| anyhow::anyhow!("未找到 Reddit 帖子内容"))?;

    let mut comments = Vec::new();
    if let Some(children) = listings.get(1).and_then(|v| v["data"]["children"].as_array()) {
        flatten_reddit_comments(children, max_comments, &mut comments, 0);
    }

    let created_utc = post["created_utc"].as_f64().map(|ts| ts as i64);
    let published = created_utc
        .and_then(|ts| chrono::DateTime::from_timestamp(ts, 0))
        .map(|dt| dt.format("%Y-%m-%d").to_string());
    let ext_url = post["url"]
        .as_str()
        .filter(|u| !u.contains("reddit.com/r/") && !u.trim().is_empty())
        .map(str::to_string);

    Ok(json!({
        "title": post["title"].as_str().unwrap_or(""),
        "subreddit": post["subreddit"].as_str().unwrap_or(""),
        "author": post["author"].as_str().unwrap_or(""),
        "selftext": post["selftext"].as_str().unwrap_or(""),
        "externalUrl": ext_url,
        "score": post["score"].as_i64().unwrap_or(0),
        "numComments": post["num_comments"].as_u64().unwrap_or(0),
        "createdUtc": created_utc,
        "published": published,
        "comments": comments,
    }))
}

fn flatten_reddit_comments(children: &[Value], max: usize, out: &mut Vec<String>, depth: usize) {
    if depth > 2 || out.len() >= max {
        return;
    }
    for c in children {
        if out.len() >= max {
            break;
        }
        if c["kind"].as_str() != Some("t1") {
            continue;
        }
        let d = &c["data"];
        let body = d["body"].as_str().unwrap_or("").trim();
        if body.is_empty() || body == "[deleted]" || body == "[removed]" {
            continue;
        }
        let author = d["author"].as_str().unwrap_or("anon");
        let score = d["score"].as_i64().unwrap_or(0);
        let indent = if depth > 0 { "  ".repeat(depth) } else { String::new() };
        let snippet: String = body.chars().take(500).collect();
        out.push(format!("{indent}@{author} ({score}↑): {snippet}"));
        if let Some(replies) = d["replies"]["data"]["children"].as_array() {
            flatten_reddit_comments(replies, max, out, depth + 1);
        }
    }
}

async fn search_bluesky_content(query: &str, limit: usize) -> Vec<SocialContentItem> {
    let client = http_client::client();
    let url = format!(
        "https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?q={}&limit={}",
        urlencoding::encode(query),
        limit.clamp(1, 25)
    );
    let resp = match client.get(&url).timeout(Duration::from_secs(4)).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => return Vec::new(),
    };
    let body: Value = match resp.json().await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(posts) = body.get("posts").and_then(Value::as_array) else {
        return Vec::new();
    };
    posts
        .iter()
        .filter_map(|p| {
            let uri = p.get("uri").and_then(Value::as_str)?;
            let rkey = uri.rsplit('/').next()?;
            let author = p.get("author")?;
            let handle = author.get("handle").and_then(Value::as_str)?;
            let display_name = author
                .get("displayName")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(handle);
            let text = p
                .get("record")
                .and_then(|r| r.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if text.is_empty() {
                return None;
            }
            let title: String = text.lines().next().unwrap_or(text).chars().take(80).collect();
            let likes = p.get("likeCount").and_then(Value::as_u64).unwrap_or(0);
            let reposts = p.get("repostCount").and_then(Value::as_u64).unwrap_or(0);
            let created = p
                .get("record")
                .and_then(|r| r.get("createdAt"))
                .and_then(Value::as_str)
                .map(|s| s.chars().take(10).collect::<String>());
            Some(SocialContentItem {
                id: format!("bsky:post:{handle}:{rkey}"),
                platform: "bluesky".to_string(),
                title,
                snippet: text.chars().take(180).collect(),
                url: format!("https://bsky.app/profile/{handle}/post/{rkey}"),
                author: format!("{display_name} (@{handle})"),
                author_url: Some(format!("https://bsky.app/profile/{handle}")),
                published_text: created,
                metrics_text: Some(format!("{likes} 赞 · {reposts} 转发")),
                cover: author.get("avatar").and_then(Value::as_str).map(|s| s.to_string()),
                media_kind: "post".to_string(),
            })
        })
        .collect()
}

async fn search_github_content(query: &str, limit: usize) -> Vec<SocialContentItem> {
    let people = search_github_live(query, limit).await;
    people
        .into_iter()
        .map(|p| SocialContentItem {
            id: p.id,
            platform: "github".to_string(),
            title: p.name.clone(),
            snippet: p.bio,
            url: p.input_url.clone(),
            author: p.handle,
            author_url: Some(p.input_url),
            published_text: Some(p.category),
            metrics_text: p.followers,
            cover: p.avatar,
            media_kind: "repo".to_string(),
        })
        .collect()
}

async fn search_bilibili_content(state: &SipState, query: &str, limit: usize) -> Vec<SocialContentItem> {
    let res = match crate::bilibili::search(state, query, "video", limit.clamp(1, 20)).await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(arr) = res.get("results").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|it| {
            let title = it.get("title").and_then(Value::as_str)?;
            let feed_url = it.get("feedUrl").and_then(Value::as_str)?;
            let vid = it
                .get("videoId")
                .or_else(|| it.get("id"))
                .and_then(Value::as_str)
                .unwrap_or(feed_url);
            let author = it.get("author").and_then(Value::as_str).unwrap_or("B 站 UP 主");
            let author_url = it.get("authorUrl").and_then(Value::as_str).map(|s| s.to_string());
            let intro = it.get("intro").and_then(Value::as_str).unwrap_or("");
            let cover = it.get("cover").and_then(Value::as_str).map(|s| s.to_string());
            let views = it.get("views").and_then(Value::as_u64).unwrap_or(0);
            let metrics = if views > 0 {
                Some(format!("{} 播放", format_compact_count(views)))
            } else {
                None
            };
            Some(SocialContentItem {
                id: format!("bili:vid:{vid}"),
                platform: "bilibili".to_string(),
                title: title.to_string(),
                snippet: intro.chars().take(160).collect(),
                url: feed_url.to_string(),
                author: author.to_string(),
                author_url,
                published_text: it
                    .get("publishedText")
                    .and_then(Value::as_str)
                    .map(|s| s.to_string()),
                metrics_text: metrics,
                cover,
                media_kind: "video".to_string(),
            })
        })
        .collect()
}

async fn search_youtube_content(state: &SipState, query: &str, limit: usize) -> Vec<SocialContentItem> {
    let res = match crate::youtube::search(state, query, "video", limit.clamp(1, 20)).await {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(arr) = res.get("results").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|it| {
            let title = it.get("title").and_then(Value::as_str)?;
            let feed_url = it.get("feedUrl").and_then(Value::as_str)?;
            let vid = it
                .get("videoId")
                .or_else(|| it.get("id"))
                .and_then(Value::as_str)
                .unwrap_or(feed_url);
            let author = it.get("author").and_then(Value::as_str).unwrap_or("YouTube");
            let author_url = it.get("authorUrl").and_then(Value::as_str).map(|s| s.to_string());
            let views_text = it.get("viewsText").and_then(Value::as_str).map(|s| s.to_string());
            let published_text = it
                .get("publishedText")
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            let cover = it.get("cover").and_then(Value::as_str).map(|s| s.to_string());
            Some(SocialContentItem {
                id: format!("yt:vid:{vid}"),
                platform: "youtube".to_string(),
                title: title.to_string(),
                snippet: author.to_string(),
                url: feed_url.to_string(),
                author: author.to_string(),
                author_url,
                published_text,
                metrics_text: views_text,
                cover,
                media_kind: "video".to_string(),
            })
        })
        .collect()
}

async fn search_wechat_content(state: &SipState, query: &str) -> (Vec<SocialContentItem>, Option<String>) {
    match crate::wechat_mp::search_wechat_articles(state, query).await {
        Ok((articles, _, _)) => {
            let items: Vec<SocialContentItem> = articles
                .into_iter()
                .map(|a| {
                    let metrics = if a.read_count > 0 || a.praise_count > 0 {
                        Some(format!("{} 阅读 · {} 赞", a.read_count, a.praise_count))
                    } else {
                        None
                    };
                    SocialContentItem {
                        id: format!("wx:art:{}", a.url),
                        platform: "wechat".to_string(),
                        title: a.title,
                        snippet: a.summary.chars().take(160).collect(),
                        url: a.url,
                        author: if a.wx_name.trim().is_empty() {
                            "微信公众号".to_string()
                        } else {
                            a.wx_name
                        },
                        author_url: None,
                        published_text: None,
                        metrics_text: metrics,
                        cover: a.cover,
                        media_kind: "article".to_string(),
                    }
                })
                .collect();
            (items, None)
        }
        Err(e) => (
            Vec::new(),
            Some(format!(
                "公众号全网文章检索需配置「极致了」API Key（设置 → 社交平台 → 公众号）：{e}"
            )),
        ),
    }
}

async fn search_ted_content(state: &SipState, query: &str, limit: usize) -> Vec<SocialContentItem> {
    let Ok(val) = crate::ted::search(state, query, limit).await else {
        return Vec::new();
    };
    val["results"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| {
            let title = v["title"].as_str()?.trim().to_string();
            let url = v["feedUrl"].as_str()?.trim().to_string();
            if title.is_empty() || url.is_empty() {
                return None;
            }
            let author = v["author"].as_str().unwrap_or("TED").trim().to_string();
            let snippet = v["intro"].as_str().unwrap_or("").trim().to_string();
            let published_text = v["publishedText"]
                .as_str()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let duration_text = v["duration"].as_i64().filter(|d| *d > 0).map(|d| {
                let m = d / 60;
                let s = d % 60;
                format!("{m}:{s:02} · 官方英中字幕")
            });
            Some(SocialContentItem {
                id: format!("ted:{}", v["id"].as_str().unwrap_or(&url)),
                platform: "ted".to_string(),
                title,
                snippet,
                url,
                author,
                author_url: None,
                published_text,
                metrics_text: duration_text.or_else(|| Some("官方英中字幕".to_string())),
                cover: v["cover"].as_str().map(|s| s.to_string()),
                media_kind: "video".to_string(),
            })
        })
        .collect()
}

/// 统一平台内容/帖子实时检索入口（`/social/search-content`）
pub async fn search_platform_content(
    state: &SipState,
    platform: &str,
    query: &str,
    limit: usize,
) -> Result<Value> {
    let q = query.trim();
    let plat = platform.trim().to_ascii_lowercase();
    if q.is_empty() {
        return Ok(json!({
            "platform": plat,
            "items": [],
            "notice": null,
            "supportsContentSearch": true,
        }));
    }
    let lim = limit.clamp(4, 25);
    let (items, notice, supports) = match plat.as_str() {
        "hn" => (search_hn_content(q, lim).await, None, true),
        "pinterest" => (crate::pinterest::search_pins_content(state, q, lim).await, None, true),
        "reddit" => (search_reddit_content(state, q, lim).await, None, true),
        "bluesky" => (search_bluesky_content(q, lim).await, None, true),
        "github" => (search_github_content(q, lim).await, None, true),
        "bilibili" => (search_bilibili_content(state, q, lim).await, None, true),
        "youtube" => (search_youtube_content(state, q, lim).await, None, true),
        "ted" => (search_ted_content(state, q, lim).await, None, true),
        "wechat" => {
            let (its, n) = search_wechat_content(state, q).await;
            (its, n, true)
        }
        "web" | "news" | "scholar" | "forum" | "semantic" => {
            if crate::everyinfra::is_configured(state) {
                match crate::everyinfra::search_web_tool(state, &plat, q, lim).await {
                    Ok(its) => (its, None, true),
                    Err(e) => (Vec::new(), Some(e.to_string()), true),
                }
            } else {
                (
                    Vec::new(),
                    Some("该全网检索需先在「设置 › 社交平台 › EveryInfra」配置 API Key。".to_string()),
                    true,
                )
            }
        }
        "telegram" | "threads" | "substack" | "medium" | "douyin" | "sspai" | "arxiv"
        | "google_news" => {
            if crate::everyinfra::is_configured(state) {
                match crate::everyinfra::search_platform_posts(state, &plat, q, "relevance", lim).await {
                    Ok(its) => (its, None, true),
                    Err(e) => (Vec::new(), Some(e.to_string()), true),
                }
            } else {
                (
                    Vec::new(),
                    Some("该平台内容检索需先在「设置 › 社交平台 › EveryInfra」配置 API Key。".to_string()),
                    true,
                )
            }
        }
        "x" | "weibo" | "zhihu" | "xiaohongshu" => {
            if crate::everyinfra::is_configured(state) {
                match crate::everyinfra::search_platform_posts(state, &plat, q, "relevance", lim).await {
                    Ok(its) => (its, None, true),
                    Err(e) => (Vec::new(), Some(e.to_string()), true),
                }
            } else {
                (
                    Vec::new(),
                    Some("当前平台优先支持搜「账号与圈子」订阅；在「设置 › 社交平台 › EveryInfra」配置 API Key 后可直接检索实时帖子。".to_string()),
                    false,
                )
            }
        }
        "jike" => (
            Vec::new(),
            Some(
                "当前平台优先支持按昵称/关键词实时搜「账号与圈子」订阅；如需精读单篇内容，可直接将帖子链接粘贴到上方搜索框。"
                    .to_string(),
            ),
            false,
        ),
        _ => (
            Vec::new(),
            Some("请先选择具体平台（如 HN / Reddit / B 站 / YouTube / TED / GitHub / Bluesky / 公众号）以检索内容。".to_string()),
            false,
        ),
    };

    Ok(json!({
        "platform": plat,
        "items": items,
        "notice": notice,
        "supportsContentSearch": supports,
    }))
}
