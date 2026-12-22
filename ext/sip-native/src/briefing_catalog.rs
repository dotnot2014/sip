/**
 * [INPUT]: briefing_feedback 提供本机主题和来源降权。往期简报提供连续略过的来源。
 * [OUTPUT]: 按中英双语标签选择九个匹配来源和三个轮换来源。仅使用 HTTPS 订阅地址。
 * [POS]: 今日细品在抓取前调用。不发请求。来源降权同样适用于轮换位。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::feedback::BriefingFeedback;
use crate::recommend_terms::tokenize;
use std::collections::HashMap;

pub(super) struct PublicSource {
    pub(super) id: &'static str,
    pub(super) name: &'static str,
    pub(super) url: &'static str,
    tags: &'static str,
}

#[rustfmt::skip]
pub(super) const PUBLIC_NEWSLETTERS: &[PublicSource] = &[
    // == 人工智能与科技 ==
    PublicSource { id: "nl:ainews", name: "AINews (smol.ai)", url: "https://news.smol.ai/rss.xml", tags: "ai llm model agent benchmark research paper 大模型 研究 评测 智能体" },
    PublicSource { id: "nl:ahead-of-ai", name: "Ahead of AI", url: "https://magazine.sebastianraschka.com/feed", tags: "ai llm architecture training deep learning python 深度学习 模型训练 架构" },
    PublicSource { id: "nl:interconnects", name: "Interconnects", url: "https://www.interconnects.ai/feed", tags: "ai llm rlhf post-training open weights openai anthropic 大模型 训练 开放权重 对齐" },
    PublicSource { id: "nl:latent-space", name: "Latent Space", url: "https://www.latent.space/feed", tags: "ai engineer agent coding llm devtools 人工智能 工程 编程 智能体 开发工具" },
    PublicSource { id: "nl:one-useful-thing", name: "One Useful Thing", url: "https://www.oneusefulthing.org/feed", tags: "ai productivity work education strategy human 人工智能 效率 工作 教育" },
    PublicSource { id: "nl:import-ai", name: "Import AI", url: "https://importai.substack.com/feed", tags: "ai policy safety compute research 政策 安全 算力 研究" },
    PublicSource { id: "nl:mit-review", name: "MIT Technology Review", url: "https://www.technologyreview.com/feed/", tags: "technology science ai computing research industry 科技 科学 人工智能 计算 研究 产业" },
    PublicSource { id: "nl:lilian-weng", name: "Lil'Log", url: "https://lilianweng.github.io/index.xml", tags: "ai llm agent diffusion math research deep dive 大模型 扩散模型 智能体 数学 研究" },
    // == 商业与产品 ==
    PublicSource { id: "nl:lenny", name: "Lenny's Newsletter", url: "https://www.lennysnewsletter.com/feed", tags: "product growth startup pm design strategy 产品 设计 增长 创业 策略" },
    PublicSource { id: "nl:stratechery", name: "Stratechery", url: "https://stratechery.com/feed/", tags: "strategy business tech platform apple google meta 战略 商业 科技 平台 苹果 谷歌" },
    PublicSource { id: "nl:every-context", name: "Every · Context Window", url: "https://every.to/context-window/feed", tags: "ai news products industry 人工智能 行业 产品" },
    PublicSource { id: "nl:not-boring", name: "Not Boring", url: "https://www.notboring.co/feed", tags: "startup venture business tech strategy optimism 创业 风投 科技 商业 策略" },
    PublicSource { id: "nl:ben-evans", name: "Benedict Evans", url: "https://www.ben-evans.com/benedictevans?format=rss", tags: "tech macro mobile ai strategy 科技 宏观 移动 战略" },
    PublicSource { id: "nl:collab-fund", name: "Collaborative Fund", url: "https://feeds.feedburner.com/collabfund", tags: "wealth psychology investing human behavior money history morgan housel 投资 心理 行为 财富 历史" },
    PublicSource { id: "nl:a16z", name: "a16z News", url: "https://www.a16z.news/feed", tags: "venture startup ai consumer enterprise future 风投 创业 消费 企业 人工智能" },
    // == 软件工程 ==
    PublicSource { id: "nl:pragmatic", name: "The Pragmatic Engineer", url: "https://newsletter.pragmaticengineer.com/feed", tags: "engineering software architecture career team 软件 工程 架构 职业 团队" },
    PublicSource { id: "nl:bytebytego", name: "ByteByteGo", url: "https://blog.bytebytego.com/feed", tags: "system design architecture distributed engineering 系统设计 架构 分布式 工程" },
    PublicSource { id: "nl:martin-fowler", name: "Martin Fowler", url: "https://martinfowler.com/feed.atom", tags: "architecture refactoring software engineering 软件工程 架构 重构" },
    PublicSource { id: "nl:overreacted", name: "Overreacted", url: "https://overreacted.io/rss.xml", tags: "frontend react javascript web craft 前端 编程 网页开发" },
    PublicSource { id: "nl:jvns", name: "Julia Evans", url: "https://jvns.ca/atom.xml", tags: "systems linux networking debugging coding 系统 网络 调试 编程" },
    PublicSource { id: "nl:mitchellh", name: "Mitchell Hashimoto", url: "https://mitchellh.com/feed.xml", tags: "systems rust zig ghostty craft indie developer 系统 编程 独立开发 终端" },
    PublicSource { id: "nl:antirez", name: "antirez", url: "https://antirez.com/rss", tags: "systems c redis programming craft essay 系统 编程 数据库 随笔" },
    // == 设计与视觉 ==
    PublicSource { id: "nl:itsnicethat", name: "It's Nice That", url: "https://feeds2.feedburner.com/itsnicethat/SlXC", tags: "design art photography illustration visual aesthetics creative 设计 艺术 摄影 插画 视觉 创意" },
    PublicSource { id: "nl:colossal", name: "Colossal", url: "https://www.thisiscolossal.com/feed/", tags: "art photography craft visual wonder design nature 艺术 摄影 手工 视觉 设计 自然" },
    PublicSource { id: "nl:ux-collective", name: "UX Collective", url: "https://uxdesign.cc/feed", tags: "ux ui product design typography interface craft 产品 设计 排版 交互 界面" },
    PublicSource { id: "nl:smashing", name: "Smashing Magazine", url: "https://www.smashingmagazine.com/feed/", tags: "design css frontend typography web ux 前端 网页 设计 排版 交互" },
    PublicSource { id: "nl:abduzeedo", name: "Abduzeedo", url: "https://abduzeedo.com/rss.xml", tags: "design branding visual typography editorial art 设计 品牌 视觉 排版 艺术" },
    // == 人文与心理 ==
    PublicSource { id: "nl:fs-blog", name: "Farnam Street", url: "https://fs.blog/feed/", tags: "thinking mental models decision philosophy reading wisdom 思维 心智模型 决策 哲学 读书" },
    PublicSource { id: "nl:works-in-progress", name: "Works in Progress", url: "https://worksinprogress.co/rss.xml", tags: "science history progress economics technology society 科学 历史 经济 技术 社会" },
    PublicSource { id: "nl:exp-history", name: "Experimental History", url: "https://www.experimental-history.com/feed", tags: "psychology science culture human nature essay wit 心理 科学 文化 人性 随笔" },
    PublicSource { id: "nl:construction-physics", name: "Construction Physics", url: "https://www.construction-physics.com/feed", tags: "engineering hardware manufacturing industry science 工程 硬件 制造 工业 科学" },
    PublicSource { id: "nl:aeon", name: "Aeon Essays", url: "https://aeon.co/feed.rss", tags: "philosophy culture psychology science human story essay 哲学 文化 心理 科学 人文 故事" },
    PublicSource { id: "nl:marginalian", name: "The Marginalian", url: "https://www.themarginalian.org/feed/", tags: "literature art philosophy science beauty human emotion books 文学 艺术 哲学 科学 美学 情感 图书" },
    PublicSource { id: "nl:waitbutwhy", name: "Wait But Why", url: "https://waitbutwhy.com/feed", tags: "essay curiosity humanity future humor storytelling 随笔 人文 未来 幽默 故事" },
    // == 科学与探索 ==
    PublicSource { id: "nl:smithsonian", name: "Smithsonian Magazine", url: "https://www.smithsonianmag.com/rss/latest_articles/", tags: "history archaeology art science nature travel 历史 考古 艺术 科学 自然 旅行" },
    PublicSource { id: "nl:quanta", name: "Quanta Magazine", url: "https://api.quantamagazine.org/feed/", tags: "science physics math biology cs discovery wonder 科学 天文 物理 数学 生物 计算机 发现" },
    PublicSource { id: "nl:nautilus", name: "Nautilus", url: "https://nautil.us/feed/", tags: "science culture philosophy storytelling human wonder 科学 文化 哲学 人文 故事" },
    PublicSource { id: "nl:acx", name: "Astral Codex Ten", url: "https://www.astralcodexten.com/feed", tags: "rationality science medicine society book review essay 理性 科学 医学 社会 书评 随笔" },
    PublicSource { id: "nl:arstechnica", name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index", tags: "tech science space hardware gaming culture 科技 科学 太空 硬件 游戏 文化" },
    // == 文化与生活 ==
    PublicSource { id: "nl:kottke", name: "Kottke.org", url: "https://feeds.kottke.org/main", tags: "culture film music design science curiosity human surprise 文化 电影 音乐 设计 科学 好奇心" },
    PublicSource { id: "nl:eater", name: "Eater", url: "https://www.eater.com/rss/index.xml", tags: "food restaurant cooking culture travel lifestyle 美食 餐厅 烹饪 旅行 生活方式" },
    PublicSource { id: "nl:pitchfork", name: "Pitchfork", url: "https://pitchfork.com/feed/feed-news/rss", tags: "music rock indie album review culture 音乐 摇滚 独立音乐 专辑 乐评" },
    PublicSource { id: "nl:rogerebert", name: "Roger Ebert", url: "https://www.rogerebert.com/feed", tags: "film cinema movie review storytelling culture 电影 影评 叙事 文化" },
    // == 中文刊物 ==
    PublicSource { id: "nl:ruanyifeng", name: "阮一峰的网络日志", url: "https://www.ruanyifeng.com/blog/atom.xml", tags: "编程 前端 开源 技术 独立开发 科技 software programming web open source developer" },
    PublicSource { id: "nl:sspai", name: "少数派", url: "https://sspai.com/feed", tags: "效率 工具 产品 设计 macos app 生活方式 审美 productivity tools product design lifestyle" },
    PublicSource { id: "nl:baoyu", name: "宝玉的分享", url: "https://baoyu.io/feed.xml", tags: "ai 大模型 翻译 工程 产品 prompt translation engineering product" },
    PublicSource { id: "nl:yystv", name: "游研社", url: "https://www.yystv.cn/rss/feed", tags: "游戏 格斗 电影 流行文化 故事 怀旧 动漫 gaming film culture animation stories" },
    PublicSource { id: "nl:ifanr", name: "爱范儿", url: "https://www.ifanr.com/feed", tags: "科技 产品 消费 设计 硬件 technology product design hardware" },
];

pub(super) fn select_profile_public_sources(
    profile: &BriefingFeedback,
    ignored_sources: &HashMap<String, usize>,
    today: &str,
) -> Vec<&'static PublicSource> {
    let day = today
        .bytes()
        .fold(0usize, |s, b| s.wrapping_mul(31).wrapping_add(b as usize));
    let mut scored: Vec<_> = PUBLIC_NEWSLETTERS
        .iter()
        .enumerate()
        .filter(|(_, src)| !profile.muted.contains(src.id))
        .map(|(i, src)| {
            let terms = tokenize(&format!("{} {}", src.name, src.tags));
            let ignored = ignored_sources.get(src.name).copied().unwrap_or(0);
            let penalty = if ignored >= 2 {
                (ignored as f64 * 0.08).min(0.28)
            } else {
                0.
            };
            let rotation = (day.wrapping_add(i * 11) % 13) as f64 * 0.003;
            (profile.affinity(&terms) - penalty + rotation, src)
        })
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));

    let (core, rest) = scored.split_at(scored.len().min(9));
    let mut selected: Vec<_> = core.iter().map(|(_, src)| *src).collect();
    // 每日换一个起点。回避的主题和反复略过的来源不占探索位。
    let pool: Vec<_> = rest
        .iter()
        .filter(|(score, _)| *score >= 0.)
        .map(|(_, src)| *src)
        .collect();
    if !pool.is_empty() {
        selected.extend(
            pool.iter()
                .copied()
                .cycle()
                .skip(day % pool.len())
                .take(pool.len().min(3)),
        );
    }
    selected
}
