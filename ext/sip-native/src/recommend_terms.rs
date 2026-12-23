/**
 * [INPUT]: 文章、节目、书籍和分段后的阅读偏好文本。
 * [OUTPUT]: 报道主标题、中英文词频、跨语言概念和余弦相似度。反馈匹配可单独使用原词。
 * [POS]: 两种本机推荐和关联检索共用分词。分词不读取画像或个人数据库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
const STOP_EN: &[&str] = &[
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has",
    "had", "not", "but", "you", "your", "our", "out", "about", "into", "more", "will", "can",
    "how", "why", "what", "when", "where", "who", "all", "new", "one", "two", "use", "using",
    "via", "its", "they", "their", "them", "been", "being", "also", "just", "than", "then", "over",
    "some", "most", "very", "here", "there", "http", "https", "www", "com", "org",
];

const STOP_ZH: &[&str] = &[
    "我们",
    "你们",
    "他们",
    "这个",
    "那个",
    "这些",
    "那些",
    "一个",
    "一种",
    "可以",
    "可能",
    "如何",
    "为什么",
    "什么",
    "怎么",
    "就是",
    "不是",
    "已经",
    "没有",
    "进行",
    "通过",
    "关于",
    "以及",
    "或者",
    "因为",
    "所以",
    "如果",
    "但是",
    "还是",
    "需要",
    "开始",
    "使用",
    "非常",
    "文章",
    "内容",
    "今天",
    "分享",
    "阅读",
    "精选",
    "更新",
    "更多",
    "查看",
    "全文",
    "原文",
];

fn is_cjk(c: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&c)
}

/// 标题两端常夹有刊名或栏目。简报和推荐都用较长的一段核对报道。
pub(crate) fn report_headline(title: &str) -> &str {
    title
        .split(['|', '｜'])
        .map(str::trim)
        .max_by_key(|part| part.chars().count())
        .unwrap_or(title)
}

/// Fast bilingual tokenizer: lowercase ASCII words + CJK character bigrams.
pub(crate) fn tokenize(text: &str) -> HashMap<String, f64> {
    let mut counts: HashMap<String, f64> = HashMap::new();
    static EN: LazyLock<HashSet<&str>> = LazyLock::new(|| STOP_EN.iter().copied().collect());
    static ZH: LazyLock<HashSet<&str>> = LazyLock::new(|| STOP_ZH.iter().copied().collect());

    let mut ascii_buf = String::new();
    let mut cjk_run: Vec<char> = Vec::new();

    let flush_ascii = |buf: &mut String, map: &mut HashMap<String, f64>| {
        if buf.len() >= 2 && !buf.chars().all(|c| c.is_ascii_digit()) && !EN.contains(buf.as_str())
        {
            *map.entry(buf.clone()).or_insert(0.0) += 1.0;
        }
        buf.clear();
    };

    let flush_cjk = |run: &mut Vec<char>, map: &mut HashMap<String, f64>| {
        if run.len() >= 2 {
            for w in run.windows(2) {
                let gram: String = w.iter().collect();
                if !ZH.contains(gram.as_str()) {
                    *map.entry(gram).or_insert(0.0) += 1.0;
                }
            }
        }
        run.clear();
    };

    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut counts);
            }
            ascii_buf.push(ch.to_ascii_lowercase());
        } else if is_cjk(ch) {
            if !ascii_buf.is_empty() {
                flush_ascii(&mut ascii_buf, &mut counts);
            }
            cjk_run.push(ch);
        } else {
            if !ascii_buf.is_empty() {
                flush_ascii(&mut ascii_buf, &mut counts);
            }
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut counts);
            }
        }
    }
    if !ascii_buf.is_empty() {
        flush_ascii(&mut ascii_buf, &mut counts);
    }
    if !cjk_run.is_empty() {
        flush_cjk(&mut cjk_run, &mut counts);
    }

    // Sublinear TF scaling
    for v in counts.values_mut() {
        *v = 1.0 + v.ln();
    }
    counts
}

pub(crate) fn cosine_sim(a: &HashMap<String, f64>, b: &HashMap<String, f64>) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let (small, large) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let mut dot = 0.0;
    for (k, v) in small {
        if let Some(bv) = large.get(k) {
            dot += v * bv;
        }
    }
    if dot <= 0.0 {
        return 0.0;
    }
    let norm_a = a.values().map(|v| v * v).sum::<f64>().sqrt();
    let norm_b = b.values().map(|v| v * v).sum::<f64>().sqrt();
    if norm_a <= 1e-9 || norm_b <= 1e-9 {
        0.0
    } else {
        (dot / (norm_a * norm_b)).clamp(0.0, 1.0)
    }
}

/// Compact zero-latency bilingual concept bridge aligning Chinese reading memory/highlights
/// with English feeds (and vice versa) without requiring an external embedding API.
const BILINGUAL_CONCEPTS: &[(&str, &[&str])] = &[
    (
        "concept:agent",
        &[
            "agent",
            "agentic",
            "agents",
            "multiagent",
            "智能体",
            "代理",
            "工作流",
            "workflow",
            "mcp",
            "tooluse",
        ],
    ),
    (
        "concept:llm",
        &[
            "llm",
            "llms",
            "gpt",
            "claude",
            "gemini",
            "deepseek",
            "qwen",
            "llama",
            "transformer",
            "大模型",
            "语言模型",
            "模型",
        ],
    ),
    (
        "concept:inference",
        &[
            "inference",
            "quantization",
            "vllm",
            "mlx",
            "tensorrt",
            "latency",
            "throughput",
            "推理",
            "量化",
            "加速",
            "蒸馏",
        ],
    ),
    (
        "concept:rag",
        &[
            "rag",
            "retrieval",
            "embedding",
            "embeddings",
            "vector",
            "rerank",
            "检索",
            "向量",
            "召回",
            "知识库",
        ],
    ),
    (
        "concept:coding",
        &[
            "coding",
            "codegen",
            "copilot",
            "cursor",
            "claude code",
            "ide",
            "programming",
            "编程",
            "代码",
            "开发",
            "研发",
        ],
    ),
    (
        "concept:rust",
        &[
            "rust",
            "cargo",
            "tokio",
            "wasm",
            "native",
            "原生",
            "内存安全",
        ],
    ),
    (
        "concept:systems",
        &[
            "architecture",
            "distributed",
            "database",
            "sqlite",
            "postgres",
            "compiler",
            "kernel",
            "架构",
            "分布式",
            "数据库",
            "系统",
            "内核",
        ],
    ),
    (
        "concept:product",
        &[
            "product",
            "pm",
            "growth",
            "retention",
            "onboarding",
            "saas",
            "indie",
            "产品",
            "增长",
            "留存",
            "独立开发",
            "独立产品",
        ],
    ),
    (
        "concept:design",
        &[
            "design",
            "ui",
            "ux",
            "typography",
            "interface",
            "figma",
            "layout",
            "设计",
            "界面",
            "交互",
            "排版",
            "审美",
        ],
    ),
    (
        "concept:startup",
        &[
            "startup",
            "founder",
            "vc",
            "fundraising",
            "bootstrapped",
            "business",
            "创业",
            "创始人",
            "融资",
            "商业",
            "变现",
        ],
    ),
    (
        "concept:chip",
        &[
            "gpu",
            "cuda",
            "nvidia",
            "apple silicon",
            "npu",
            "semiconductor",
            "chip",
            "芯片",
            "算力",
            "显卡",
            "硬件",
        ],
    ),
    (
        "concept:eval",
        &[
            "benchmark",
            "eval",
            "evals",
            "evaluation",
            "rlhf",
            "alignment",
            "评测",
            "基准",
            "对齐",
            "微调",
            "finetune",
        ],
    ),
    (
        "concept:open_source",
        &[
            "opensource",
            "github",
            "oss",
            "apache",
            "mit",
            "开源",
            "社区",
        ],
    ),
    (
        "concept:media",
        &[
            "podcast", "video", "audio", "tts", "asr", "whisper", "subtitle", "播客", "视频",
            "音频", "语音", "字幕", "转写",
        ],
    ),
    (
        "concept:writing",
        &[
            "writing",
            "essay",
            "newsletter",
            "blog",
            "content",
            "creator",
            "写作",
            "专栏",
            "博客",
            "创作",
            "选题",
        ],
    ),
    (
        "concept:learning",
        &[
            "learning", "reading", "book", "books", "memory", "notes", "obsidian", "学习", "阅读",
            "读书", "笔记", "知识",
        ],
    ),
    (
        "concept:finance",
        &[
            "investing",
            "investment",
            "market",
            "economy",
            "macro",
            "stock",
            "crypto",
            "投资",
            "市场",
            "经济",
            "宏观",
            "金融",
        ],
    ),
    (
        "concept:security",
        &[
            "security",
            "privacy",
            "encryption",
            "auth",
            "local-first",
            "offline",
            "安全",
            "隐私",
            "本地优先",
            "离线",
        ],
    ),
    (
        "concept:web",
        &[
            "frontend",
            "react",
            "typescript",
            "javascript",
            "css",
            "browser",
            "cloudflare",
            "前端",
            "浏览器",
            "网页",
        ],
    ),
    (
        "concept:science",
        &[
            "science",
            "physics",
            "biology",
            "neuroscience",
            "psychology",
            "math",
            "科学",
            "物理",
            "生物",
            "心理",
            "数学",
        ],
    ),
];

/// Tokenizes text with bilingual tokenizer and enriches with canonical cross-lingual concept tokens.
pub(crate) fn tokenize_with_concepts(text: &str) -> HashMap<String, f64> {
    let mut tokens = tokenize(text);
    if text.is_empty() {
        return tokens;
    }
    let lower = text.to_lowercase();
    for &(concept_id, triggers) in BILINGUAL_CONCEPTS {
        let mut hits = 0usize;
        for &kw in triggers {
            if kw.is_ascii() {
                if tokens.contains_key(kw) || (kw.contains(' ') && lower.contains(kw)) {
                    hits += 1;
                }
            } else if text.contains(kw) {
                hits += 1;
            }
        }
        if hits > 0 {
            let weight = (0.75 + (hits.min(4) as f64 - 1.0) * 0.25).min(1.5);
            *tokens.entry(concept_id.to_string()).or_insert(0.0) += weight;
        }
    }
    tokens
}
