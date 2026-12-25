/**
 * [INPUT]: media_titles 按需查译名。knowledge_search 读取候选、证据并融合排序。依赖 serde, serde_json, state::SipState, rss_db::{HighlightItem, RssArticle, AmbientArticleCandidate}, stream_ranker::tokenize_with_concepts, media::resolve_scenario_provider, subcast_core::{ctx::NoopSink, db, llm, model::{Segment, short_hash}, ops, settings}
 * [OUTPUT]: 浏览器扩展按文本直接关联本地内容，不访问 AI 凭据。strip_markup_and_urls 同时为简报去除脚本、图片和链接地址。 关联检索只读取候选节目的译名、导读和识别状态。exports cross-modal bilingual hybrid search across highlights, full-history articles, books, Obsidian notes, and ALL SubCast media episodes (including `tr_cache`/`title-zh` translated Chinese titles and transcript/guide/deep-read content, with exact + multi-token + CJK/EN bigram IDF cosine + RRF fusion) and multi-source precision-gated Ambient Recall ("记忆闪电") recommender (L1 highlights/doc_notes/clippings/bookmarks + L2 genuinely read articles/episodes/books + L3 extension fallback, persistent cache & dismiss, async Chat-LLM bilingual concept expansion & strict editor reranker with one-sentence connection reasons)
 * [POS]: Local privacy-first personal knowledge brain powering Ambient Recall ("记忆闪电") while reading, Cmd+K Spotlight, and sip-mcp retrieval
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::Result;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use subcast_core::ctx::NoopSink;
use subcast_core::llm;
use subcast_core::model::short_hash;

const AMBIENT_CACHE_TTL_MS: i64 = 7 * 24 * 3_600_000;
const ALLOWED_RELATIONS: &[&str] = &["呼应", "补充", "反差", "演进", "背景", "延伸"];

static AMBIENT_INFLIGHT: Lazy<Mutex<HashSet<String>>> = Lazy::new(|| Mutex::new(HashSet::new()));

struct AmbientInflightGuard(String);
impl Drop for AmbientInflightGuard {
    fn drop(&mut self) {
        AMBIENT_INFLIGHT.lock().remove(&self.0);
    }
}

fn default_memory_tier() -> String {
    "memory".to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmbientConnection {
    pub highlight_id: String,
    pub source_kind: String,
    pub source_id: String,
    pub source_title: String,
    pub source_author: String,
    pub source_url: String,
    pub quote_orig: String,
    pub quote_zh: String,
    pub note: String,
    pub time_label: String,
    pub score: f64,
    pub matched_terms: Vec<String>,
    pub created_at: i64,
    #[serde(default = "default_memory_tier")]
    pub memory_tier: String,
    #[serde(default)]
    pub memory_kind: String,
    #[serde(default)]
    pub connection_reason: String,
    #[serde(default)]
    pub relation_type: String,
    #[serde(default)]
    pub target_key: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrainSearchHit {
    pub kind: String, // "highlight" | "article" | "book" | "obsidian" | "episode"
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub snippet: String,
    pub url: String,
    pub source_kind: String,
    pub score: f64,
    pub matched_terms: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published_at: Option<i64>,
}

fn normalize_epoch_ms(ts: i64) -> Option<i64> {
    if ts <= 0 {
        None
    } else if ts < 10_000_000_000 {
        Some(ts.saturating_mul(1000))
    } else {
        Some(ts)
    }
}

const STOPWORDS: &[&str] = &[
    "to", "of", "in", "it", "is", "on", "at", "as", "by", "be", "or", "an", "am", "do", "no",
    "so", "up", "if", "my", "me", "we", "he", "us", "go", "oh", "ok", "re", "vs",
    "the", "and", "for", "that", "this", "with", "from", "have", "are", "was", "were", "not",
    "but", "you", "your", "our", "their", "about", "into", "more", "can", "will", "just", "what",
    "when", "how", "why", "all", "one", "out", "use", "using", "http", "https", "www", "com",
    "has", "had", "did", "her", "him", "his", "she", "its", "who", "any", "may", "now", "too",
    "yet", "off", "own", "two", "get", "got", "let", "put", "say", "see", "way", "new", "day",
    "also", "been", "being", "both", "came", "come", "could", "does", "done", "each", "even",
    "here", "know", "like", "make", "many", "most", "much", "must", "only", "other", "over",
    "said", "same", "should", "some", "such", "take", "than", "them", "then", "there", "these",
    "they", "those", "very", "want", "well", "where", "which", "while", "would", "don", "doesn",
    "didn", "won", "isn", "aren", "wasn", "weren", "ve", "ll",
    "我们", "你们", "他们", "这个", "那个", "一个", "可以", "不是", "没有", "已经", "就是", "进行",
    "通过", "以及", "因为", "所以", "如果", "但是", "还是", "什么", "如何", "怎么", "自己", "时候",
    "需要", "非常", "可能", "应该", "文章", "内容", "阅读", "笔记",
];

const MEANINGFUL_2CHAR: &[&str] = &[
    "ai", "ml", "dl", "rl", "ui", "ux", "os", "db", "io", "ip", "go", "js", "ts", "py", "rs",
    "vr", "ar", "xr", "3d", "4k", "5g", "kv", "qa", "pm", "vc", "pe", "hn", "k3", "v3", "o1",
    "o3", "r1", "llm",
];

static STOPWORD_SET: Lazy<HashSet<&'static str>> = Lazy::new(|| STOPWORDS.iter().copied().collect());
static MEANINGFUL_2CHAR_SET: Lazy<HashSet<&'static str>> =
    Lazy::new(|| MEANINGFUL_2CHAR.iter().copied().collect());

fn is_cjk(c: char) -> bool {
    matches!(c as u32, 0x4E00..=0x9FFF | 0x3400..=0x4DBF)
}

/// Extracts bilingual semantic terms: English/ASCII words (>=2 chars) + CJK bigrams & trigrams.
pub fn extract_terms(text: &str) -> Vec<String> {
    let stop = &*STOPWORD_SET;
    let mut terms: Vec<String> = Vec::new();
    let mut ascii_buf = String::new();
    let mut cjk_run: Vec<char> = Vec::new();

    let flush_ascii = |buf: &mut String, out: &mut Vec<String>| {
        if buf.len() >= 2 {
            let low = buf.to_ascii_lowercase();
            let all_digits = low.chars().all(|c| c.is_ascii_digit());
            let keep = if low.len() >= 3 {
                !stop.contains(low.as_str()) && !all_digits
            } else {
                !stop.contains(low.as_str())
                    && (MEANINGFUL_2CHAR_SET.contains(low.as_str())
                        || (low.chars().any(|c| c.is_ascii_alphabetic())
                            && low.chars().any(|c| c.is_ascii_digit())))
            };
            if keep {
                out.push(low);
            }
        }
        buf.clear();
    };
    let flush_cjk = |run: &mut Vec<char>, out: &mut Vec<String>| {
        if run.len() >= 2 {
            for w in run.windows(2) {
                let s: String = w.iter().collect();
                if !stop.contains(s.as_str()) {
                    out.push(s);
                }
            }
        }
        run.clear();
    };

    for ch in text.chars().take(12_000) {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut terms);
            }
            if ch != '-' && ch != '_' {
                ascii_buf.push(ch);
            } else {
                flush_ascii(&mut ascii_buf, &mut terms);
            }
        } else if is_cjk(ch) {
            if !ascii_buf.is_empty() {
                flush_ascii(&mut ascii_buf, &mut terms);
            }
            cjk_run.push(ch);
        } else {
            if !ascii_buf.is_empty() {
                flush_ascii(&mut ascii_buf, &mut terms);
            }
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut terms);
            }
        }
    }
    flush_ascii(&mut ascii_buf, &mut terms);
    flush_cjk(&mut cjk_run, &mut terms);
    terms
}

fn term_freq(terms: &[String]) -> HashMap<String, f64> {
    let mut tf: HashMap<String, f64> = HashMap::new();
    for t in terms {
        *tf.entry(t.clone()).or_insert(0.0_f64) += 1.0_f64;
    }
    for v in tf.values_mut() {
        *v = 1.0_f64 + (*v).ln();
    }
    tf
}

fn score_tf_idf_cosine(
    q_tf: &HashMap<String, f64>,
    d_tf: &HashMap<String, f64>,
    idf: &HashMap<String, f64>,
) -> (f64, Vec<String>) {
    let mut dot = 0.0;
    let mut q_norm = 0.0;
    let mut d_norm = 0.0;
    let mut matched: Vec<(String, f64)> = Vec::new();

    for (t, &qw) in q_tf {
        let w = *idf.get(t).unwrap_or(&1.5);
        let qv = qw * w;
        q_norm += qv * qv;
        if let Some(&dw) = d_tf.get(t) {
            let dv = dw * w;
            dot += qv * dv;
            matched.push((t.clone(), qv * dv));
        }
    }
    for (t, &dw) in d_tf {
        let w = *idf.get(t).unwrap_or(&1.5);
        let dv = dw * w;
        d_norm += dv * dv;
    }
    if dot <= 0.0 || q_norm <= 0.0 || d_norm <= 0.0 {
        return (0.0, Vec::new());
    }
    matched.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let top_terms: Vec<String> = matched
        .into_iter()
        .map(|(t, _)| t)
        .take(4)
        .collect();
    (dot / (q_norm.sqrt() * d_norm.sqrt()), top_terms)
}

const HTML_WEB_STOPWORDS: &[&str] = &[
    "html", "htm", "head", "body", "meta", "title", "href", "src", "img", "div", "span", "class",
    "style", "width", "height", "font", "color", "rgba", "rgb", "px", "rem", "em", "alt", "target",
    "blank", "rel", "noopener", "noreferrer", "blockquote", "strong", "figcaption", "figure",
    "header", "footer", "section", "aside", "nav", "table", "thead", "tbody", "button", "script",
    "iframe", "webp", "jpeg", "jpg", "png", "svg", "gif", "mp4", "mp3", "m3u8", "cdn", "utm",
    "nbsp", "quot", "amp", "apos", "http", "https", "www", "com", "org", "net", "true", "false",
    "null", "undefined", "auto", "none", "block", "inline", "flex", "grid", "center", "left",
    "right", "border", "margin", "padding", "display", "position", "overflow", "pointer",
];

const AMBIENT_GENERIC_EN: &[&str] = &[
    "time", "times", "year", "years", "month", "months", "week", "weeks", "day", "days", "today",
    "yesterday", "tomorrow", "thing", "things", "people", "person", "world", "part", "parts",
    "case", "cases", "point", "points", "fact", "facts", "work", "works", "good", "great", "best",
    "better", "first", "last", "next", "long", "short", "high", "low", "real", "true", "news",
    "media", "article", "articles", "post", "posts", "read", "reading", "page", "pages", "link",
    "links", "company", "companies", "industry", "report", "reports", "story", "stories", "update",
    "updates", "share", "video", "videos", "image", "images", "photo", "photos", "still", "even",
    "back", "down", "over", "around", "through", "between", "under", "after", "before", "during",
    "since", "until", "without", "within", "never", "always", "often", "sometimes", "actually",
    "really", "almost", "already", "though", "however", "because", "whether", "either", "neither",
    "every", "another", "something", "anything", "nothing", "everything", "someone", "anyone",
    "everyone", "going", "doing", "making", "getting", "taking", "looking", "saying", "called",
    "means", "mean", "need", "needs", "used", "uses", "give", "gives", "given", "show", "shows",
    "shown", "find", "found", "keep", "kept", "help", "helps", "turn", "turns", "move", "moves",
    "start", "started", "based", "built", "build", "using", "across", "among", "against", "toward",
    "towards", "might", "shall", "ought", "able", "like", "just", "also", "much", "many",
];

const AMBIENT_GENERIC_ZH: &[&str] = &[
    "媒体", "世界", "全球", "中国", "美国", "国内", "国外", "海外", "公司", "企业", "行业", "领域",
    "市场", "时代", "历史", "未来", "社会", "人类", "生活", "人生", "工作", "时间", "问题", "方法",
    "方式", "方案", "过程", "结果", "效果", "原因", "理由", "影响", "意义", "价值", "目标", "方向",
    "趋势", "变化", "发展", "提高", "提升", "增加", "减少", "降低", "出现", "产生", "形成", "实现",
    "完成", "解决", "处理", "提供", "支持", "包含", "包括", "涉及", "相关", "重要", "关键", "核心",
    "主要", "基本", "简单", "复杂", "不同", "相同", "类似", "特别", "特殊", "具体", "实际", "真实",
    "正常", "普通", "一般", "常见", "典型", "传统", "现代", "全新", "最新", "最大", "最小", "最好",
    "更好", "更多", "更少", "过去", "以前", "之后", "第一", "第二", "第三", "方面", "部分", "情况",
    "状态", "条件", "环境", "背景", "基础", "前提", "原则", "规则", "标准", "水平", "程度", "范围",
    "规模", "数量", "比例", "机会", "挑战", "特点", "特征", "表现", "能力", "经验", "内容", "文章",
    "报道", "消息", "新闻", "观点", "想法", "理解", "感觉", "感受", "体验", "故事", "案例", "例子",
    "现象", "本质", "关系", "联系", "区别", "差异", "对比", "选择", "决定", "行动", "行为", "大家",
    "朋友", "作者", "研究", "报告", "分析", "总结", "介绍", "说明", "讨论", "分享", "推荐", "记录",
    "笔记", "合集", "动态", "系列", "专题", "章节", "目录", "正文", "标题", "封面", "来源", "原文",
    "译文", "翻译", "改写", "解读", "评论", "回复", "转发", "点赞", "收藏", "订阅", "关注", "发布",
    "更新", "下载", "安装", "打开", "点击", "查看", "使用", "利用", "应用", "巨头", "今年", "去年",
    "最近", "如今", "当下", "小时", "分钟", "今天", "昨天", "明天", "开始", "继续", "正在", "曾经",
    "现在", "目前", "其实", "当然", "必须", "应该", "需要", "能够", "无法", "不能", "不会", "不要",
    "不仅", "只要", "只有", "无论", "不管", "即使", "尽管", "所有", "每个", "任何", "其他", "别的",
    "真正", "确实", "大概", "几乎", "认为", "觉得", "发现", "表示", "指出", "提到", "知道", "看到",
    "听到", "想要", "希望", "成为", "作为", "关于", "对于", "由于", "按照", "根据", "同时", "另外",
    "此外", "因此", "于是", "这样", "那样", "这么", "那么", "这里", "那里", "其中", "之间", "而且",
    "并且", "或者", "甚至", "虽然", "然而", "不过", "已经", "一直", "依然", "仍然", "往往", "通常",
    "有时", "经常", "总是", "突然", "逐渐", "渐渐", "直接", "间接", "完全", "彻底", "足够", "至少",
    "最多", "左右", "以上", "以下", "之内", "之外", "之前", "之后", "以来", "以后", "以前", "整个",
    "全部", "部分", "多数", "少数", "大量", "少量", "许多", "一些", "一点", "一种", "东西",
    "事情", "地方", "时候", "目的", "作用", "功能", "性质", "角度", "层面", "维度",
    "流媒体", "全世界", "互联网", "高质量", "进一步", "换句话", "事实上", "实际上", "大多数",
    "越来越", "不一样", "有没有", "为什么", "怎么样", "是不是", "可以说", "也就是", "尤其是",
];

static HTML_WEB_STOPWORD_SET: Lazy<HashSet<&'static str>> =
    Lazy::new(|| HTML_WEB_STOPWORDS.iter().copied().collect());
static AMBIENT_GENERIC_EN_SET: Lazy<HashSet<&'static str>> =
    Lazy::new(|| AMBIENT_GENERIC_EN.iter().copied().collect());
static AMBIENT_GENERIC_ZH_SET: Lazy<HashSet<&'static str>> =
    Lazy::new(|| AMBIENT_GENERIC_ZH.iter().copied().collect());

static RE_SCRIPT_STYLE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?is)<(?:script|style)[^>]*>.*?</(?:script|style)>").expect("valid script regex")
});
static RE_HTML_COMMENT: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?s)<!--.*?-->").expect("valid comment regex"));
static RE_HTML_TAG: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?s)<[^>]+>").expect("valid html tag regex"));
static RE_MD_IMAGE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"!\[[^\]]*\]\([^)]*\)").expect("valid md image regex"));
static RE_MD_LINK: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"\[([^\]]+)\]\([^)]*\)").expect("valid md link regex"));
static RE_URL: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)(?:https?://|www\.)\S+").expect("valid url regex"));

fn is_cjk_particle(c: char) -> bool {
    matches!(
        c,
        '的' | '了' | '着' | '吗' | '呢' | '吧' | '啊' | '呀' | '哦' | '嘛' | '啦' | '哇'
            | '么' | '们' | '这' | '那' | '哪' | '啥' | '就' | '都' | '也' | '很' | '太'
            | '把' | '被' | '给' | '让' | '却' | '嗯' | '呗' | '哟'
    )
}

/// Strips HTML/scripts/styles/comments, Markdown images/links, and bare URLs, decoding common entities.
pub(crate) fn strip_markup_and_urls(raw: &str, max_chars: usize) -> String {
    if raw.is_empty() || max_chars == 0 {
        return String::new();
    }
    let no_scripts = RE_SCRIPT_STYLE.replace_all(raw, " ");
    let no_comments = RE_HTML_COMMENT.replace_all(&no_scripts, " ");
    let no_tags = RE_HTML_TAG.replace_all(&no_comments, " ");
    let decoded = no_tags
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'");
    let no_md_img = RE_MD_IMAGE.replace_all(&decoded, " ");
    let unwrapped_links = RE_MD_LINK.replace_all(&no_md_img, "$1");
    let no_urls = RE_URL.replace_all(&unwrapped_links, " ");

    let mut out = String::with_capacity(no_urls.len().min(max_chars * 3));
    let mut chars_written = 0usize;
    let mut prev_ws = true;
    for ch in no_urls.chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                if chars_written >= max_chars {
                    break;
                }
                out.push(' ');
                chars_written += 1;
                prev_ws = true;
            }
        } else {
            if chars_written >= max_chars {
                break;
            }
            out.push(ch);
            chars_written += 1;
            prev_ws = false;
        }
    }
    out.trim().to_string()
}

fn keep_ambient_ascii_token(low: &str) -> bool {
    if low.len() < 2 {
        return false;
    }
    if low.chars().all(|c| c.is_ascii_digit() || c == '-') {
        return false;
    }
    let stop = &*STOPWORD_SET;
    let html_stop = &*HTML_WEB_STOPWORD_SET;
    let gen_en = &*AMBIENT_GENERIC_EN_SET;
    if stop.contains(low) || html_stop.contains(low) || gen_en.contains(low) {
        return false;
    }
    if low.contains('-') {
        return low.len() >= 3
            && low.chars().any(|c| c.is_ascii_alphabetic())
            && low.split('-').all(|p| !p.is_empty());
    }
    if low.len() >= 3 {
        true
    } else {
        MEANINGFUL_2CHAR_SET.contains(low)
            || (low.chars().any(|c| c.is_ascii_alphabetic())
                && low.chars().any(|c| c.is_ascii_digit()))
    }
}

/// Extracts high-signal ambient recall terms:
/// - ASCII words & hyphenated entity/model compounds (e.g. `kimi-k3` + `kimi` + `k3`)
/// - CJK bigrams AND trigrams with particle/generic/stopword filtering
fn extract_ambient_terms(text: &str) -> Vec<String> {
    let stop = &*STOPWORD_SET;
    let gen_zh = &*AMBIENT_GENERIC_ZH_SET;
    let mut terms: Vec<String> = Vec::new();
    let mut ascii_buf = String::new();
    let mut cjk_run: Vec<char> = Vec::new();

    let flush_ascii = |buf: &mut String, out: &mut Vec<String>| {
        let trimmed = buf.trim_matches('-');
        if !trimmed.is_empty() {
            let low = trimmed.to_ascii_lowercase();
            if low.contains('-') {
                let parts: Vec<&str> = low.split('-').filter(|p| !p.is_empty()).collect();
                if parts.len() >= 2 && keep_ambient_ascii_token(&low) {
                    out.push(low.clone());
                }
                for part in parts {
                    if keep_ambient_ascii_token(part) {
                        out.push(part.to_string());
                    }
                }
            } else if keep_ambient_ascii_token(&low) {
                out.push(low);
            }
        }
        buf.clear();
    };

    let flush_cjk = |run: &mut Vec<char>, out: &mut Vec<String>| {
        if run.len() >= 2 {
            for w in run.windows(2) {
                if w.iter().any(|&c| is_cjk_particle(c)) {
                    continue;
                }
                let s: String = w.iter().collect();
                if !stop.contains(s.as_str()) && !gen_zh.contains(s.as_str()) {
                    out.push(s);
                }
            }
        }
        if run.len() >= 3 {
            for w in run.windows(3) {
                if w.iter().any(|&c| is_cjk_particle(c)) {
                    continue;
                }
                let s: String = w.iter().collect();
                if !stop.contains(s.as_str()) && !gen_zh.contains(s.as_str()) {
                    out.push(s);
                }
            }
        }
        run.clear();
    };

    for ch in text.chars().take(12_000) {
        if ch.is_ascii_alphanumeric() {
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut terms);
            }
            ascii_buf.push(ch);
        } else if ch == '-' {
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut terms);
            }
            if !ascii_buf.is_empty() && !ascii_buf.ends_with('-') {
                ascii_buf.push('-');
            }
        } else if is_cjk(ch) {
            if !ascii_buf.is_empty() {
                flush_ascii(&mut ascii_buf, &mut terms);
            }
            cjk_run.push(ch);
        } else {
            if !ascii_buf.is_empty() {
                flush_ascii(&mut ascii_buf, &mut terms);
            }
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut terms);
            }
        }
    }
    flush_ascii(&mut ascii_buf, &mut terms);
    flush_cjk(&mut cjk_run, &mut terms);
    terms
}

fn is_all_cjk(s: &str) -> bool {
    !s.is_empty() && s.chars().all(is_cjk)
}

fn is_specific_ambient_term(term: &str) -> bool {
    if term.starts_with("concept:") {
        return false;
    }
    if is_all_cjk(term) {
        term.chars().count() >= 3
    } else if term.is_ascii() {
        let low = term.to_ascii_lowercase();
        if AMBIENT_GENERIC_EN_SET.contains(low.as_str())
            || HTML_WEB_STOPWORD_SET.contains(low.as_str())
            || STOPWORD_SET.contains(low.as_str())
        {
            return false;
        }
        low.len() >= 3
            || (low.chars().any(|c| c.is_ascii_alphabetic())
                && low.chars().any(|c| c.is_ascii_digit()))
    } else {
        term.chars().count() >= 3
    }
}

fn score_tf_idf_cosine_with_details(
    q_tf: &HashMap<String, f64>,
    d_tf: &HashMap<String, f64>,
    idf: &HashMap<String, f64>,
) -> (f64, Vec<(String, f64)>, f64) {
    let mut dot = 0.0;
    let mut q_norm_sq = 0.0;
    let mut d_norm_sq = 0.0;
    let mut matched_d_sq = 0.0;
    let mut matched: Vec<(String, f64)> = Vec::new();

    for (t, &qw) in q_tf {
        let w = *idf.get(t).unwrap_or(&1.5);
        let qv = qw * w;
        q_norm_sq += qv * qv;
        if let Some(&dw) = d_tf.get(t) {
            let dv = dw * w;
            dot += qv * dv;
            matched_d_sq += dv * dv;
            matched.push((t.clone(), qv * dv));
        }
    }
    for (t, &dw) in d_tf {
        let w = *idf.get(t).unwrap_or(&1.5);
        let dv = dw * w;
        d_norm_sq += dv * dv;
    }
    if dot <= 0.0 || q_norm_sq <= 0.0 || d_norm_sq <= 0.0 {
        return (0.0, Vec::new(), 0.0);
    }
    matched.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let sim = dot / (q_norm_sq.sqrt() * d_norm_sq.sqrt());
    let matched_d_ratio = (matched_d_sq / d_norm_sq).clamp(0.0, 1.0);
    (sim, matched, matched_d_ratio)
}

#[derive(Clone, Debug)]
struct CollapsedMatch {
    term: String,
    score: f64,
    is_core: bool,
    is_title: bool,
    is_specific: bool,
}

fn cjk_overlap_len(a: &str, b: &str) -> usize {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let max_k = ac.len().min(bc.len());
    for k in (1..=max_k).rev() {
        if ac[ac.len() - k..] == bc[..k] {
            return k;
        }
    }
    0
}

fn has_non_merging_cjk_overlap(a: &str, b: &str) -> bool {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    // Exact overlap suffix/prefix >= 1 char (when already checked not mergeable)
    cjk_overlap_len(a, b) > 0
        || cjk_overlap_len(b, a) > 0
        || (ac.len() >= 2 && bc.len() >= 2 && ac[0] == bc[0] && ac[1] == bc[1])
}

/// Deduplicates substring-contained tokens (e.g. `kimi` inside `kimi-k3`), merges overlapping
/// CJK n-grams whose contiguous span appears in BOTH query and highlight text (e.g. `强化` +
/// `化学` + `学习` -> `强化学习`), and suppresses unmerged overlapping n-grams so they never
/// inflate distinct match counts.
fn collapse_overlapping_matches(
    raw_matched: &[(String, f64)],
    query_text_low: &str,
    doc_text_low: &str,
    core_terms: &HashSet<String>,
    title_terms: &HashSet<String>,
) -> Vec<CollapsedMatch> {
    if raw_matched.is_empty() {
        return Vec::new();
    }
    let mut items: Vec<CollapsedMatch> = raw_matched
        .iter()
        .map(|(t, sc)| CollapsedMatch {
            term: t.clone(),
            score: *sc,
            is_core: core_terms.contains(t),
            is_title: title_terms.contains(t),
            is_specific: is_specific_ambient_term(t),
        })
        .collect();

    // Sort longest first (ties by score desc) so container terms drop nested substrings cleanly.
    items.sort_by(|a, b| {
        b.term
            .chars()
            .count()
            .cmp(&a.term.chars().count())
            .then_with(|| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal))
    });

    // Step A: Drop terms strictly contained inside a longer already-kept term.
    let mut deduped: Vec<CollapsedMatch> = Vec::new();
    for item in items {
        let low = item.term.to_lowercase();
        let mut absorbed = false;
        for kept in &mut deduped {
            let kept_low = kept.term.to_lowercase();
            if kept_low != low && kept_low.contains(&low) {
                kept.is_core |= item.is_core;
                kept.is_title |= item.is_title;
                kept.is_specific |= item.is_specific;
                if item.score > kept.score {
                    kept.score = item.score;
                }
                absorbed = true;
                break;
            }
        }
        if !absorbed {
            deduped.push(item);
        }
    }

    // Step B: Iteratively merge overlapping CJK spans when the merged phrase exists in BOTH texts.
    let mut merged_any = true;
    while merged_any {
        merged_any = false;
        'outer: for i in 0..deduped.len() {
            if !is_all_cjk(&deduped[i].term) {
                continue;
            }
            for j in 0..deduped.len() {
                if i == j || !is_all_cjk(&deduped[j].term) {
                    continue;
                }
                let ov = cjk_overlap_len(&deduped[i].term, &deduped[j].term);
                if ov == 0 || ov >= deduped[j].term.chars().count() {
                    continue;
                }
                let tail: String = deduped[j].term.chars().skip(ov).collect();
                let candidate = format!("{}{}", deduped[i].term, tail);
                if candidate.chars().count() <= 10
                    && query_text_low.contains(&candidate)
                    && doc_text_low.contains(&candidate)
                {
                    let second = deduped.remove(j);
                    let target_idx = if j < i { i - 1 } else { i };
                    deduped[target_idx].term = candidate;
                    deduped[target_idx].score = deduped[target_idx].score.max(second.score)
                        + second.score * 0.25;
                    deduped[target_idx].is_core |= second.is_core;
                    deduped[target_idx].is_title |= second.is_title;
                    deduped[target_idx].is_specific = true;
                    merged_any = true;
                    break 'outer;
                }
            }
        }
    }

    // Step C: Drop any remaining substring-contained terms created after merging.
    deduped.sort_by(|a, b| {
        b.term
            .chars()
            .count()
            .cmp(&a.term.chars().count())
            .then_with(|| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal))
    });
    let mut sub_clean: Vec<CollapsedMatch> = Vec::new();
    for item in deduped {
        let low = item.term.to_lowercase();
        let mut absorbed = false;
        for kept in &mut sub_clean {
            let kept_low = kept.term.to_lowercase();
            if kept_low != low && kept_low.contains(&low) {
                kept.is_core |= item.is_core;
                kept.is_title |= item.is_title;
                kept.is_specific |= item.is_specific;
                absorbed = true;
                break;
            }
        }
        if !absorbed {
            sub_clean.push(item);
        }
    }

    // Step D: For remaining CJK spans that overlap without forming a shared contiguous phrase,
    // keep only the higher-scoring one so overlap never inflates distinct_matches.
    sub_clean.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.term.chars().count().cmp(&a.term.chars().count()))
    });
    let mut final_matches: Vec<CollapsedMatch> = Vec::new();
    for item in sub_clean {
        let overlaps_kept = is_all_cjk(&item.term)
            && final_matches.iter().any(|kept| {
                is_all_cjk(&kept.term) && has_non_merging_cjk_overlap(&item.term, &kept.term)
            });
        if !overlaps_kept {
            final_matches.push(item);
        }
    }
    final_matches
}

fn normalize_url_key(raw: &str) -> String {
    let trimmed = raw.trim().to_lowercase();
    if trimmed.is_empty() {
        return String::new();
    }
    let no_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(&trimmed);
    let no_www = no_scheme.strip_prefix("www.").unwrap_or(no_scheme);
    let no_frag = no_www.split('#').next().unwrap_or(no_www);
    let no_query = no_frag.split('?').next().unwrap_or(no_frag);
    no_query.trim_end_matches('/').to_string()
}

fn normalize_title_key(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_alphanumeric() || is_cjk(*c))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn extract_concept_tokens(text: &str) -> Vec<String> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    crate::stream_ranker::tokenize_with_concepts(text)
        .into_keys()
        .filter(|k| k.starts_with("concept:"))
        .collect()
}

fn snippet_from_text(raw: &str, max_chars: usize) -> String {
    let clean = strip_markup_and_urls(raw, max_chars + 120);
    if clean.is_empty() {
        return String::new();
    }
    let count = clean.chars().count();
    if count <= max_chars {
        clean
    } else {
        let mut s: String = clean.chars().take(max_chars).collect();
        s.push('…');
        s
    }
}

fn resolve_ambient_provider(state: &SipState) -> Option<subcast_core::settings::ResolvedProvider> {
    let mut resolved = crate::media::resolve_scenario_provider(
        &state.subcast,
        "chatProvider",
        "chatModel",
        None,
        None,
    )
    .ok()?;
    if !subcast_core::settings::provider_ready(&resolved) {
        return None;
    }
    if resolved.provider.effort.is_some() {
        resolved.provider.effort = Some("low".to_string());
    }
    Some(resolved)
}

fn is_extension_kind(memory_kind: &str) -> bool {
    memory_kind == "extension_article" || memory_kind == "extension_episode"
}

fn enforce_extension_fallback(
    items: Vec<AmbientConnection>,
    limit: usize,
) -> Vec<AmbientConnection> {
    let cap = limit.clamp(1, 20);
    let mut mem: Vec<AmbientConnection> = Vec::new();
    let mut ext: Vec<AmbientConnection> = Vec::new();
    for item in items {
        if item.memory_tier == "extension" || is_extension_kind(&item.memory_kind) {
            ext.push(item);
        } else {
            mem.push(item);
        }
    }
    let mut out: Vec<AmbientConnection> = mem.into_iter().take(cap).collect();
    if out.len() < 2 {
        let target_total = cap.min(3);
        let needed = target_total.saturating_sub(out.len()).min(2);
        out.extend(ext.into_iter().take(needed));
    }
    out
}

fn format_episode_time_label(duration_sec: f64, show_name: &str) -> String {
    let mins = duration_sec.floor() as i64 / 60;
    let dur = if mins >= 60 {
        format!("{}h{}m", mins / 60, mins % 60)
    } else if mins >= 1 {
        format!("{}m", mins)
    } else {
        String::new()
    };
    match (!show_name.is_empty(), !dur.is_empty()) {
        (true, true) => format!("{show_name} · {dur}"),
        (true, false) => show_name.to_string(),
        (false, true) => dur,
        (false, false) => String::new(),
    }
}

struct QueryContext {
    article_title: String,
    article_summary: String,
    article_body_snippet: String,
    query_full_low: String,
    exclude_source_id: Option<String>,
    exclude_url_key: String,
    exclude_title_keys: HashSet<String>,
    hydrated: bool,
    is_short_explicit_query: bool,
    raw_clean_query: String,
    q_tf: HashMap<String, f64>,
    q_core_tf: HashMap<String, f64>,
    core_terms: HashSet<String>,
    title_terms: HashSet<String>,
    seed_fts_terms: Vec<String>,
    seed_short_terms: Vec<String>,
}

fn build_query_context(
    state: &SipState,
    article_id: Option<&str>,
    query_text: Option<&str>,
    extra_terms: &[String],
) -> Result<Option<QueryContext>> {
    let mut title_text = String::new();
    let mut display_title = String::new();
    let mut summary_text = String::new();
    let mut body_text = String::new();
    let mut exclude_source_id: Option<String> = None;
    let mut exclude_url_key = String::new();
    let mut exclude_title_keys: HashSet<String> = HashSet::new();
    let mut hydrated = false;
    let mut is_short_explicit_query = false;
    let mut raw_clean_query = String::new();

    if let Some(aid) = article_id.filter(|s| !s.is_empty()) {
        let art = state.resolve_article(aid)?;
        match art {
            Some(a) => {
                exclude_source_id = Some(a.id.clone());
                exclude_url_key = normalize_url_key(&a.link);
                hydrated = a.rewrite_body.as_deref().is_some_and(|s| !s.trim().is_empty())
                    || a.translation_md.as_deref().is_some_and(|s| !s.trim().is_empty())
                    || a.content_html.as_deref().is_some_and(|s| s.len() > 120);
                display_title = a
                    .rewrite_title
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| a.title_zh.as_deref().filter(|s| !s.trim().is_empty()))
                    .unwrap_or(&a.title)
                    .to_string();
                let mut title_parts: Vec<String> = Vec::new();
                for cand in [
                    Some(a.title.as_str()),
                    a.title_zh.as_deref(),
                    a.rewrite_title.as_deref(),
                ]
                .into_iter()
                .flatten()
                {
                    let cleaned = strip_markup_and_urls(cand, 300);
                    if !cleaned.is_empty() {
                        let tk = normalize_title_key(&cleaned);
                        if tk.chars().count() >= 6 {
                            exclude_title_keys.insert(tk);
                        }
                        if !title_parts.iter().any(|p| p == &cleaned) {
                            title_parts.push(cleaned);
                        }
                    }
                }
                if !a.labels.is_empty() {
                    let labels_clean = strip_markup_and_urls(&a.labels.join(" "), 200);
                    if !labels_clean.is_empty() {
                        title_parts.push(labels_clean);
                    }
                }
                title_text = title_parts.join(" ");
                summary_text = strip_markup_and_urls(&a.summary, 600);

                let mut body_parts: Vec<String> = Vec::new();
                if let Some(rb) = a.rewrite_body.as_deref() {
                    let cleaned = strip_markup_and_urls(rb, 3500);
                    if !cleaned.is_empty() {
                        body_parts.push(cleaned);
                    }
                }
                if let Some(tr) = a.translation_md.as_deref() {
                    let cleaned = strip_markup_and_urls(tr, 2500);
                    if !cleaned.is_empty() && !body_parts.iter().any(|p| p == &cleaned) {
                        body_parts.push(cleaned);
                    }
                }
                if let Some(ch) = a.content_html.as_deref() {
                    let cleaned = strip_markup_and_urls(ch, 3500);
                    if !cleaned.is_empty() && !body_parts.iter().any(|p| p == &cleaned) {
                        body_parts.push(cleaned);
                    }
                }
                body_text = body_parts.join(" ");
            }
            None => {
                exclude_source_id = Some(aid.to_string());
                let cleaned = strip_markup_and_urls(query_text.unwrap_or(""), 4000);
                body_text = cleaned;
            }
        }
    } else {
        let cleaned = strip_markup_and_urls(query_text.unwrap_or(""), 4000);
        raw_clean_query = cleaned.clone();
        is_short_explicit_query = cleaned.chars().count() <= 40;
        if is_short_explicit_query {
            title_text = cleaned;
        } else {
            body_text = cleaned;
        }
    }

    let query_full_low = format!("{title_text} {summary_text} {body_text}").to_lowercase();
    let title_terms_vec = extract_ambient_terms(&title_text);
    let summary_terms_vec = extract_ambient_terms(&summary_text);
    let body_terms_vec = extract_ambient_terms(&body_text);

    let mut extra_clean_terms: Vec<String> = Vec::new();
    for raw in extra_terms {
        let cleaned = strip_markup_and_urls(raw, 80);
        if cleaned.is_empty() {
            continue;
        }
        let low = cleaned.to_lowercase();
        if low.chars().count() >= 2 && !extra_clean_terms.contains(&low) {
            extra_clean_terms.push(low.clone());
        }
        for t in extract_ambient_terms(&cleaned) {
            if !extra_clean_terms.contains(&t) {
                extra_clean_terms.push(t);
            }
        }
    }

    if title_terms_vec.is_empty()
        && summary_terms_vec.is_empty()
        && body_terms_vec.is_empty()
        && extra_clean_terms.is_empty()
    {
        return Ok(None);
    }

    let mut weighted_counts: HashMap<String, f64> = HashMap::new();
    let mut title_terms: HashSet<String> = HashSet::new();
    let mut sb_raw_counts: HashMap<String, usize> = HashMap::new();

    for t in &title_terms_vec {
        *weighted_counts.entry(t.clone()).or_insert(0.0) += 4.0;
        title_terms.insert(t.clone());
    }
    for t in &summary_terms_vec {
        *weighted_counts.entry(t.clone()).or_insert(0.0) += 1.5;
        *sb_raw_counts.entry(t.clone()).or_insert(0) += 1;
    }
    for t in &body_terms_vec {
        *weighted_counts.entry(t.clone()).or_insert(0.0) += 1.0;
        *sb_raw_counts.entry(t.clone()).or_insert(0) += 1;
    }
    for t in &extra_clean_terms {
        *weighted_counts.entry(t.clone()).or_insert(0.0) += 2.6;
    }

    // Light cross-lingual concept bridge (never admitted alone because is_specific = false)
    let concepts = extract_concept_tokens(&format!(
        "{title_text} {summary_text} {}",
        body_text.chars().take(1200).collect::<String>()
    ));
    for c in concepts {
        *weighted_counts.entry(c).or_insert(0.0) += 0.7;
    }

    let q_tf: HashMap<String, f64> = weighted_counts
        .into_iter()
        .map(|(k, w)| (k, 1.0 + w.ln().max(0.0)))
        .collect();

    let mut core_terms: HashSet<String> = HashSet::new();
    if is_short_explicit_query {
        for k in q_tf.keys() {
            if !k.starts_with("concept:") {
                title_terms.insert(k.clone());
                core_terms.insert(k.clone());
            }
        }
    } else if exclude_source_id.is_none() && title_terms.is_empty() {
        let mut ranked_q: Vec<(&String, &f64)> = q_tf
            .iter()
            .filter(|(k, _)| !k.starts_with("concept:"))
            .collect();
        ranked_q.sort_by(|a, b| {
            b.1.partial_cmp(a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.0.chars().count().cmp(&a.0.chars().count()))
        });
        for (idx, (t, _)) in ranked_q.into_iter().take(20).enumerate() {
            core_terms.insert(t.clone());
            if idx < 8 {
                title_terms.insert(t.clone());
            }
        }
    } else {
        for t in &title_terms {
            core_terms.insert(t.clone());
        }
        for t in &extra_clean_terms {
            core_terms.insert(t.clone());
        }
        let mut body_candidates: Vec<(&String, &f64)> = q_tf
            .iter()
            .filter(|(t, _)| {
                !t.starts_with("concept:")
                    && !title_terms.contains(*t)
                    && *sb_raw_counts.get(*t).unwrap_or(&0) >= 2
            })
            .collect();
        body_candidates.sort_by(|a, b| {
            b.1.partial_cmp(a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.0.chars().count().cmp(&a.0.chars().count()))
        });
        for (t, _) in body_candidates.into_iter().take(15) {
            core_terms.insert(t.clone());
        }
    }

    let q_core_tf: HashMap<String, f64> = q_tf
        .iter()
        .filter(|(k, _)| core_terms.contains(*k))
        .map(|(k, &v)| (k.clone(), v))
        .collect();

    let extra_set: HashSet<&str> = extra_clean_terms.iter().map(String::as_str).collect();
    let mut ranked_seed_terms: Vec<(&String, &f64)> = q_tf
        .iter()
        .filter(|(k, _)| !k.starts_with("concept:"))
        .collect();
    ranked_seed_terms.sort_by(|a, b| {
        let prio = |s: &String| -> u8 {
            if extra_set.contains(s.as_str()) {
                3
            } else if title_terms.contains(s) {
                2
            } else if core_terms.contains(s) {
                1
            } else {
                0
            }
        };
        prio(b.0)
            .cmp(&prio(a.0))
            .then_with(|| b.1.partial_cmp(a.1).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| b.0.chars().count().cmp(&a.0.chars().count()))
    });

    let mut seed_fts_terms: Vec<String> = Vec::new();
    let mut seed_short_terms: Vec<String> = Vec::new();
    for (t, _) in ranked_seed_terms {
        let len = t.chars().count();
        if len >= 3 {
            if seed_fts_terms.len() < 16 {
                seed_fts_terms.push(t.clone());
            }
        } else if len == 2
            && (title_terms.contains(t) || core_terms.contains(t))
            && seed_short_terms.len() < 8
        {
            seed_short_terms.push(t.clone());
        }
        if seed_fts_terms.len() >= 16 && seed_short_terms.len() >= 8 {
            break;
        }
    }

    Ok(Some(QueryContext {
        article_title: display_title,
        article_summary: summary_text,
        article_body_snippet: body_text.chars().take(1500).collect(),
        query_full_low,
        exclude_source_id,
        exclude_url_key,
        exclude_title_keys,
        hydrated,
        is_short_explicit_query,
        raw_clean_query,
        q_tf,
        q_core_tf,
        core_terms,
        title_terms,
        seed_fts_terms,
        seed_short_terms,
    }))
}

struct CandidateDoc {
    conn: AmbientConnection,
    tf: HashMap<String, f64>,
    primary_low: String,
    exact_short_hit: bool,
    source_title_terms: Vec<String>,
    is_book_item: bool,
}

struct AmbientEpisode {
    id: String,
    title: String,
    show: String,
    snippet: String,
    link: String,
    duration: f64,
    published: i64,
    video: bool,
    remembered: bool,
}

fn recall_ambient_episode_docs(
    state: &SipState,
    seed_fts_terms: &[String],
    seed_short_terms: &[String],
) -> Result<Vec<AmbientEpisode>> {
    let needles: Vec<String> = seed_fts_terms
        .iter()
        .chain(seed_short_terms.iter())
        .map(|s| s.to_lowercase())
        .filter(|s| s.chars().count() >= 2)
        .take(12)
        .collect();
    if needles.is_empty() {
        return Ok(Vec::new());
    }

    let custom_show_names = state.rss_read().get_media_show_names();
    let conn = state.subcast.db.lock();
    let mut translated = crate::media_titles::TitleLookup::new(&conn)?;
    // 排序时只搬运行号和排序键。按原规则优先取听过的节目，最多查 500 集。
    let mut statement = conn.prepare_cached(
        "WITH recent AS MATERIALIZED (
            SELECT rowid AS rid, COALESCE(progress,0)>0.01 AS played, published
            FROM episodes ORDER BY played DESC, published DESC, rowid ASC LIMIT 500
         )
         SELECT e.id, e.show_id, COALESCE(NULLIF(e.user_title,''), e.title),
                CASE WHEN e.show_id='single' OR s.kind='single' THEN COALESCE(
                  (SELECT data FROM blobs WHERE episode_id=e.id AND kind='single-author'), s.title, '')
                  ELSE COALESCE(s.title,'') END,
                COALESCE(e.duration,0.0), COALESCE(e.video_id,'')!='', COALESCE(e.link,''),
                COALESCE(e.notes,''), COALESCE(e.published,0),
                (r.played OR COALESCE(e.watched_override,'') IN ('done','watched')
                 OR EXISTS(SELECT 1 FROM transcripts t WHERE t.episode_id=e.id)),
                (SELECT data FROM blobs WHERE episode_id=e.id AND kind='title-zh'),
                (SELECT SUBSTR(data,1,2000) FROM blobs WHERE episode_id=e.id AND kind='guide'),
                (SELECT SUBSTR(data,1,2000) FROM blobs WHERE episode_id=e.id AND kind='article')
         FROM recent r JOIN episodes e ON e.rowid=r.rid LEFT JOIN shows s ON s.id=e.show_id
         ORDER BY r.played DESC,r.published DESC,r.rid ASC",
    )?;
    let mut out = Vec::new();
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let title: String = row.get(2)?;
        let zh = translated.get(&title, row.get(10)?)?;
        let guide: Option<String> = row.get(11)?;
        let article: Option<String> = row.get(12)?;
        let remembered = guide.is_some() || article.is_some() || row.get::<_, bool>(9)?;
        let notes = row.get_ref(7)?.as_str()?;
        let snippet = guide
            .as_deref()
            .into_iter()
            .chain(article.as_deref())
            .map(|text| strip_markup_and_urls(text, 600))
            .find(|text| !text.is_empty())
            .unwrap_or_else(|| strip_markup_and_urls(notes, 400));
        let hay = format!("{title} {} {snippet}", zh.as_deref().unwrap_or("")).to_lowercase();
        if !needles.iter().any(|n| hay.contains(n)) {
            continue;
        }
        let show_id: String = row.get(1)?;
        let show = custom_show_names
            .get(&show_id)
            .filter(|s| !s.trim().is_empty())
            .cloned()
            .unwrap_or(row.get(3)?);
        out.push(AmbientEpisode {
            id: row.get(0)?,
            title: zh.unwrap_or(title),
            show,
            snippet,
            link: row.get(6)?,
            duration: row.get(4)?,
            published: row.get(8)?,
            video: row.get(5)?,
            remembered,
        });
        if out.len() >= 48 {
            break;
        }
    }
    Ok(out)
}

fn collect_and_score_ambient_candidates(
    state: &SipState,
    ctx: &QueryContext,
    limit: usize,
    relaxed_for_ai: bool,
    dismissed: &HashSet<String>,
) -> Result<Vec<AmbientConnection>> {
    let clean_query_low = ctx.raw_clean_query.trim().to_lowercase();
    let mut docs: Vec<CandidateDoc> = Vec::new();
    let mut df: HashMap<String, usize> = HashMap::new();

    // 1. L1 Highlights & Doc Notes
    let (highlights, total_hl_count) = {
        let db = state.rss_read();
        let total = db.count_highlights().unwrap_or(0);
        let mut recalled = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        if total <= 600 {
            for h in db.list_highlights_limit(600).unwrap_or_default() {
                if seen.insert(h.id.clone()) {
                    recalled.push(h);
                }
            }
        } else {
            if !ctx.seed_fts_terms.is_empty() {
                for h in db
                    .fts_recall_highlights_by_terms(&ctx.seed_fts_terms, 300)
                    .unwrap_or_default()
                {
                    if seen.insert(h.id.clone()) {
                        recalled.push(h);
                    }
                }
            }
            if !ctx.seed_short_terms.is_empty() {
                for h in db
                    .recall_highlights_by_short_terms(&ctx.seed_short_terms, 150)
                    .unwrap_or_default()
                {
                    if seen.insert(h.id.clone()) {
                        recalled.push(h);
                    }
                }
            }
        }
        for dn in db
            .list_article_doc_notes_as_highlights(None, None, 200)
            .unwrap_or_default()
        {
            if seen.insert(dn.id.clone()) {
                recalled.push(dn);
            }
        }
        (recalled, total)
    };

    for h in highlights {
        if ctx.exclude_source_id.as_deref() == Some(h.source_id.as_str()) {
            continue;
        }
        let target_key = format!("hl:{}", h.id);
        if dismissed.contains(&target_key) {
            continue;
        }
        // Score STRICTLY against primary highlight content — exclude `h.source_title` so book
        // titles cannot hijack ambient recall onto unrelated quotes.
        let primary_raw = format!(
            "{} {} {} {}",
            h.quote_orig,
            h.quote_zh,
            h.note,
            h.tags.join(" ")
        );
        let primary_clean = strip_markup_and_urls(&primary_raw, 4000);
        let non_ws_len = primary_clean.chars().filter(|c| !c.is_whitespace()).count();
        let primary_low = primary_clean.to_lowercase();
        let exact_short_hit = ctx.is_short_explicit_query
            && !clean_query_low.is_empty()
            && primary_low.contains(&clean_query_low);

        if non_ws_len < 6 && !exact_short_hit {
            continue;
        }
        let mut terms = extract_ambient_terms(&primary_clean);
        for c in extract_concept_tokens(&primary_clean) {
            terms.push(c);
        }
        if terms.is_empty() && !exact_short_hit {
            continue;
        }
        let tf = term_freq(&terms);
        for k in tf.keys() {
            *df.entry(k.clone()).or_insert(0) += 1;
        }
        let memory_kind = if h.id.starts_with("docnote:") {
            "doc_note".to_string()
        } else {
            "highlight".to_string()
        };
        let source_title_terms = extract_ambient_terms(&h.source_title);
        docs.push(CandidateDoc {
            conn: AmbientConnection {
                highlight_id: h.id,
                source_kind: h.source_kind,
                source_id: h.source_id,
                source_title: h.source_title,
                source_author: h.source_author,
                source_url: h.source_url,
                quote_orig: h.quote_orig,
                quote_zh: h.quote_zh,
                note: h.note,
                time_label: h.time_label,
                score: 0.0,
                matched_terms: Vec::new(),
                created_at: h.created_at,
                memory_tier: "memory".to_string(),
                memory_kind,
                connection_reason: String::new(),
                relation_type: String::new(),
                target_key,
            },
            tf,
            primary_low,
            exact_short_hit,
            source_title_terms,
            is_book_item: false,
        });
    }

    // 2. Multi-pool Articles (L1 clip/bookmark, L2 genuinely read, L3 extension)
    let art_candidates = state
        .rss_read()
        .recall_ambient_article_candidates(
            ctx.exclude_source_id.as_deref(),
            &ctx.seed_fts_terms,
            &ctx.seed_short_terms,
        )
        .unwrap_or_default();

    for cand in art_candidates {
        let a = cand.article;
        let target_key = format!("art:{}", a.id);
        if dismissed.contains(&target_key) {
            continue;
        }
        let ukey = normalize_url_key(&a.link);
        if !ctx.exclude_url_key.is_empty() && !ukey.is_empty() && ukey == ctx.exclude_url_key {
            continue;
        }
        let display_title = a
            .rewrite_title
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| a.title_zh.as_deref().filter(|s| !s.trim().is_empty()))
            .unwrap_or(&a.title)
            .to_string();
        let tkey = normalize_title_key(&display_title);
        let raw_tkey = normalize_title_key(&a.title);
        if (tkey.chars().count() >= 6 && ctx.exclude_title_keys.contains(&tkey))
            || (raw_tkey.chars().count() >= 6 && ctx.exclude_title_keys.contains(&raw_tkey))
        {
            continue;
        }

        let body_piece = a
            .rewrite_body
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| a.translation_md.as_deref().filter(|s| !s.trim().is_empty()))
            .or(a.content_html.as_deref())
            .unwrap_or("");
        let primary_raw = format!(
            "{} {} {} {} {} {} {}",
            a.title,
            a.title_zh.as_deref().unwrap_or(""),
            a.rewrite_title.as_deref().unwrap_or(""),
            a.labels.join(" "),
            a.summary,
            a.doc_note.as_deref().unwrap_or(""),
            snippet_from_text(body_piece, 1200)
        );
        let primary_clean = strip_markup_and_urls(&primary_raw, 3000);
        let primary_low = primary_clean.to_lowercase();
        let exact_short_hit = ctx.is_short_explicit_query
            && !clean_query_low.is_empty()
            && primary_low.contains(&clean_query_low);
        if primary_clean.chars().filter(|c| !c.is_whitespace()).count() < 12 && !exact_short_hit {
            continue;
        }
        let mut terms = extract_ambient_terms(&primary_clean);
        for c in extract_concept_tokens(&primary_clean) {
            terms.push(c);
        }
        if terms.is_empty() && !exact_short_hit {
            continue;
        }
        let tf = term_freq(&terms);
        for k in tf.keys() {
            *df.entry(k.clone()).or_insert(0) += 1;
        }
        let quote_snippet = {
            let sum_clean = snippet_from_text(&a.summary, 240);
            if sum_clean.chars().count() >= 24 {
                sum_clean
            } else {
                snippet_from_text(body_piece, 240)
            }
        };
        let source_kind = match a.origin.as_str() {
            "obsidian" => "obsidian".to_string(),
            "social" => "social".to_string(),
            _ => "article".to_string(),
        };
        let tier = if is_extension_kind(&cand.memory_kind) {
            "extension".to_string()
        } else {
            "memory".to_string()
        };
        let source_title_terms = extract_ambient_terms(&display_title);
        docs.push(CandidateDoc {
            conn: AmbientConnection {
                highlight_id: String::new(),
                source_kind,
                source_id: a.id,
                source_title: display_title,
                source_author: a.source_name,
                source_url: a.link,
                quote_orig: quote_snippet,
                quote_zh: String::new(),
                note: a.doc_note.unwrap_or_default(),
                time_label: String::new(),
                score: 0.0,
                matched_terms: Vec::new(),
                created_at: cand.activity_ts,
                memory_tier: tier,
                memory_kind: cand.memory_kind,
                connection_reason: String::new(),
                relation_type: String::new(),
                target_key,
            },
            tf,
            primary_low,
            exact_short_hit,
            source_title_terms,
            is_book_item: false,
        });
    }

    // 3. SubCast Media Episodes (L2 listened/transcribed/guided vs L3 extension)
    if !ctx.is_short_explicit_query || relaxed_for_ai {
        for episode in recall_ambient_episode_docs(state, &ctx.seed_fts_terms, &ctx.seed_short_terms)
            .unwrap_or_default()
        {
            let AmbientEpisode {
                id: ep_id, title: display_title, show: show_name, snippet, link,
                duration: dur, published: pub_ts, video: is_video, remembered: is_memory,
            } = episode;
            if ctx.exclude_source_id.as_deref() == Some(ep_id.as_str()) {
                continue;
            }
            let target_key = format!("ep:{ep_id}");
            if dismissed.contains(&target_key) {
                continue;
            }
            let primary_clean = strip_markup_and_urls(&format!("{display_title} {snippet}"), 2000);
            if primary_clean.chars().filter(|c| !c.is_whitespace()).count() < 8 {
                continue;
            }
            let primary_low = primary_clean.to_lowercase();
            let mut terms = extract_ambient_terms(&primary_clean);
            for c in extract_concept_tokens(&primary_clean) {
                terms.push(c);
            }
            if terms.is_empty() {
                continue;
            }
            let tf = term_freq(&terms);
            for k in tf.keys() {
                *df.entry(k.clone()).or_insert(0) += 1;
            }
            let memory_kind = if is_memory {
                "episode".to_string()
            } else {
                "extension_episode".to_string()
            };
            let tier = if is_memory {
                "memory".to_string()
            } else {
                "extension".to_string()
            };
            let source_title_terms = extract_ambient_terms(&display_title);
            docs.push(CandidateDoc {
                conn: AmbientConnection {
                    highlight_id: String::new(),
                    source_kind: if is_video {
                        "video".to_string()
                    } else {
                        "podcast".to_string()
                    },
                    source_id: ep_id,
                    source_title: display_title,
                    source_author: show_name.clone(),
                    source_url: link,
                    quote_orig: snippet_from_text(&snippet, 220),
                    quote_zh: String::new(),
                    note: String::new(),
                    time_label: format_episode_time_label(dur, &show_name),
                    score: 0.0,
                    matched_terms: Vec::new(),
                    created_at: pub_ts,
                    memory_tier: tier,
                    memory_kind,
                    connection_reason: String::new(),
                    relation_type: String::new(),
                    target_key,
                },
                tf,
                primary_low,
                exact_short_hit: false,
                source_title_terms,
                is_book_item: false,
            });
        }

        // 4. L2 Books already started / read on shelf
        let books = state.book_db.lock().list_books().unwrap_or_default();
        for b in books {
            if b.last_read_at <= 0 && b.progress_fraction <= 0.01 {
                continue;
            }
            let target_key = format!("book:{}", b.id);
            if dismissed.contains(&target_key) {
                continue;
            }
            let primary_clean = strip_markup_and_urls(
                &format!("{} {} {} {}", b.title, b.author, b.description, b.tags),
                1500,
            );
            if primary_clean.chars().filter(|c| !c.is_whitespace()).count() < 10 {
                continue;
            }
            let primary_low = primary_clean.to_lowercase();
            let mut terms = extract_ambient_terms(&primary_clean);
            for c in extract_concept_tokens(&primary_clean) {
                terms.push(c);
            }
            if terms.is_empty() {
                continue;
            }
            let tf = term_freq(&terms);
            for k in tf.keys() {
                *df.entry(k.clone()).or_insert(0) += 1;
            }
            let quote_snippet = snippet_from_text(&b.description, 220);
            let source_title_terms = extract_ambient_terms(&b.title);
            docs.push(CandidateDoc {
                conn: AmbientConnection {
                    highlight_id: String::new(),
                    source_kind: "book".to_string(),
                    source_id: b.id.clone(),
                    source_title: b.title,
                    source_author: b.author,
                    source_url: format!("sip://book/{}", b.id),
                    quote_orig: quote_snippet,
                    quote_zh: String::new(),
                    note: String::new(),
                    time_label: if b.progress_fraction > 0.01 {
                        format!("已读 {}%", (b.progress_fraction * 100.0).round() as i64)
                    } else {
                        String::new()
                    },
                    score: 0.0,
                    matched_terms: Vec::new(),
                    created_at: b.last_read_at.max(b.added_at),
                    memory_tier: "memory".to_string(),
                    memory_kind: "book".to_string(),
                    connection_reason: String::new(),
                    relation_type: String::new(),
                    target_key,
                },
                tf,
                primary_low,
                exact_short_hit: false,
                source_title_terms,
                is_book_item: true,
            });
        }
    }

    if docs.is_empty() {
        return Ok(Vec::new());
    }

    let n_docs = (total_hl_count.max(docs.len() as i64).max(1)) as f64;
    let idf: HashMap<String, f64> = df
        .into_iter()
        .map(|(k, c)| (k, ((n_docs + 1.0) / (c as f64 + 1.5)).ln() + 1.0))
        .collect();

    let mut scored: Vec<AmbientConnection> = Vec::new();
    for doc in docs {
        let (sim, raw_matched, matched_d_ratio) =
            score_tf_idf_cosine_with_details(&ctx.q_tf, &doc.tf, &idf);
        let (core_sim, _, _) = if ctx.q_core_tf.is_empty() {
            (0.0, Vec::new(), 0.0)
        } else {
            score_tf_idf_cosine_with_details(&ctx.q_core_tf, &doc.tf, &idf)
        };

        let non_concept_matched: Vec<(String, f64)> = raw_matched
            .into_iter()
            .filter(|(t, _)| !t.starts_with("concept:"))
            .collect();

        let collapsed = collapse_overlapping_matches(
            &non_concept_matched,
            &ctx.query_full_low,
            &doc.primary_low,
            &ctx.core_terms,
            &ctx.title_terms,
        );
        let distinct_matches = collapsed.len();
        let core_matches = collapsed.iter().filter(|m| m.is_core).count();
        let has_specific_title = collapsed.iter().any(|m| m.is_title && m.is_specific);
        let has_specific_core = collapsed.iter().any(|m| m.is_core && m.is_specific);
        let is_ext = is_extension_kind(&doc.conn.memory_kind);

        let admitted = if ctx.is_short_explicit_query {
            doc.exact_short_hit
                || (distinct_matches >= 1
                    && (has_specific_core || distinct_matches >= 2)
                    && sim >= 0.14)
        } else if relaxed_for_ai {
            (distinct_matches >= 1 && (has_specific_core || sim >= 0.08 || core_sim >= 0.09))
                || (distinct_matches >= 2 && sim >= 0.06)
        } else if core_matches == 0 || distinct_matches == 0 {
            false
        } else if doc.is_book_item {
            (distinct_matches >= 2 && core_matches >= 1 && sim >= 0.14)
                || (has_specific_title && sim >= 0.17 && matched_d_ratio >= 0.06)
        } else if is_ext {
            (distinct_matches >= 2 && core_matches >= 1 && (sim >= 0.14 || core_sim >= 0.16))
                || (has_specific_title && (sim >= 0.17 || core_sim >= 0.19) && matched_d_ratio >= 0.06)
        } else {
            (distinct_matches >= 2 && core_matches >= 1 && (sim >= 0.13 || core_sim >= 0.15))
                || (has_specific_title
                    && (sim >= 0.16 || core_sim >= 0.18)
                    && matched_d_ratio >= 0.08)
                || (has_specific_core && distinct_matches >= 2 && sim >= 0.11)
        };

        if !admitted {
            continue;
        }

        let mut base_sim = sim * 0.65 + core_sim * 0.35;
        if doc.exact_short_hit {
            base_sim = base_sim.max(0.35);
        }

        let title_boost = if doc
            .source_title_terms
            .iter()
            .any(|t| ctx.core_terms.contains(t))
        {
            1.08
        } else {
            1.0
        };
        let tier_boost = match doc.conn.memory_kind.as_str() {
            "highlight" | "doc_note" => match doc.conn.source_kind.as_str() {
                "weread" | "book" | "media" | "obsidian" => 1.12,
                _ => 1.09,
            },
            "clip" | "bookmark" => 1.08,
            "read_article" | "episode" | "book" => 1.04,
            "extension_article" | "extension_episode" => 0.96,
            _ => 1.0,
        };
        let final_score =
            ((base_sim * title_boost * tier_boost * 100.0).min(99.0) * 10.0).round() / 10.0;

        let mut display_terms = collapsed;
        display_terms.sort_by(|a, b| {
            b.is_core
                .cmp(&a.is_core)
                .then_with(|| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal))
                .then_with(|| b.term.chars().count().cmp(&a.term.chars().count()))
        });
        let mut matched_terms: Vec<String> = display_terms
            .into_iter()
            .map(|m| m.term)
            .take(3)
            .collect();
        if matched_terms.is_empty() && doc.exact_short_hit && !ctx.raw_clean_query.trim().is_empty() {
            matched_terms.push(ctx.raw_clean_query.trim().to_string());
        }

        let mut item = doc.conn;
        item.score = final_score;
        item.matched_terms = matched_terms;
        scored.push(item);
    }

    scored.sort_by(|a, b| {
        let tier_cmp = if !relaxed_for_ai {
            let a_m = a.memory_tier == "memory";
            let b_m = b.memory_tier == "memory";
            b_m.cmp(&a_m)
        } else {
            std::cmp::Ordering::Equal
        };
        tier_cmp
            .then_with(|| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| b.created_at.cmp(&a.created_at))
    });

    let mut per_source: HashMap<String, usize> = HashMap::new();
    let mut seen_target: HashSet<String> = HashSet::new();
    let mut seen_non_hl_source: HashSet<String> = HashSet::new();
    let mut deduped: Vec<AmbientConnection> = Vec::new();
    for item in scored {
        if !seen_target.insert(item.target_key.clone()) {
            continue;
        }
        let is_hl = item.memory_kind == "highlight" || item.memory_kind == "doc_note";
        if is_hl {
            let cnt = per_source.entry(item.source_id.clone()).or_insert(0);
            if *cnt >= 2 {
                continue;
            }
            *cnt += 1;
        } else {
            if !seen_non_hl_source.insert(item.source_id.clone()) {
                continue;
            }
            if *per_source.get(&item.source_id).unwrap_or(&0) > 0 {
                continue;
            }
            per_source.insert(item.source_id.clone(), 1);
        }
        deduped.push(item);
    }

    if !relaxed_for_ai {
        Ok(enforce_extension_fallback(deduped, limit))
    } else {
        let mut p_hl = Vec::new();
        let mut p_l1 = Vec::new();
        let mut p_l2 = Vec::new();
        let mut p_l3 = Vec::new();
        let mut rest = Vec::new();
        for item in deduped {
            match item.memory_kind.as_str() {
                "highlight" | "doc_note" if p_hl.len() < 6 => p_hl.push(item),
                "clip" | "bookmark" if p_l1.len() < 6 => p_l1.push(item),
                "read_article" | "episode" | "book" if p_l2.len() < 5 => p_l2.push(item),
                "extension_article" | "extension_episode" if p_l3.len() < 4 => p_l3.push(item),
                _ => rest.push(item),
            }
        }
        let mut pool = Vec::new();
        pool.extend(p_hl);
        pool.extend(p_l1);
        pool.extend(p_l2);
        pool.extend(p_l3);
        for item in rest {
            if pool.len() >= 20 {
                break;
            }
            pool.push(item);
        }
        pool.truncate(20);
        Ok(pool)
    }
}

fn strip_json_code_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest
            .split_once('\n')
            .map(|(_, body)| body)
            .unwrap_or(rest);
        if let Some(inner) = after_lang.strip_suffix("```") {
            return inner.trim();
        }
        return after_lang.trim();
    }
    trimmed
}

fn parse_expansion_json(raw: &str) -> Option<(String, Vec<String>, Vec<String>)> {
    let stripped = strip_json_code_fence(raw);
    let start = stripped.find('{')?;
    let end = stripped.rfind('}')?;
    let val: Value = serde_json::from_str(&stripped[start..=end]).ok()?;
    let thesis = val
        .get("thesis")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let collect_arr = |key: &str| -> Vec<String> {
        val.get(key)
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| s.chars().count() >= 2 && s.chars().count() <= 32)
                    .take(8)
                    .collect()
            })
            .unwrap_or_default()
    };
    Some((thesis, collect_arr("zhTerms"), collect_arr("enTerms")))
}

#[derive(Clone, Debug)]
struct JudgePick {
    idx: usize,
    relation: String,
    reason: String,
}

fn parse_judge_json(raw: &str, max_idx: usize) -> Result<Vec<JudgePick>> {
    let stripped = strip_json_code_fence(raw);
    let start = stripped
        .find('[')
        .ok_or_else(|| anyhow::anyhow!("未找到 JSON 数组"))?;
    let end = stripped
        .rfind(']')
        .ok_or_else(|| anyhow::anyhow!("未找到 JSON 数组结尾"))?;
    let arr: Vec<Value> = serde_json::from_str(&stripped[start..=end])?;
    let mut seen_idx = HashSet::new();
    let mut out = Vec::new();
    for item in arr {
        let Some(idx_u64) = item.get("idx").and_then(Value::as_u64) else {
            continue;
        };
        let idx = idx_u64 as usize;
        if idx >= max_idx || !seen_idx.insert(idx) {
            continue;
        }
        let raw_rel = item
            .get("relation")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let relation = if ALLOWED_RELATIONS.contains(&raw_rel) {
            raw_rel.to_string()
        } else {
            "呼应".to_string()
        };
        let reason = item
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .chars()
            .take(60)
            .collect::<String>();
        if reason.chars().count() < 6 {
            continue;
        }
        out.push(JudgePick {
            idx,
            relation,
            reason,
        });
    }
    Ok(out)
}

fn memory_kind_zh_label(kind: &str) -> &'static str {
    match kind {
        "highlight" => "划过线",
        "doc_note" => "整篇笔记",
        "clip" => "曾剪藏",
        "bookmark" => "已收藏",
        "read_article" => "读过",
        "episode" => "听过/已转写播客",
        "book" => "读过的书",
        "extension_article" => "库内未读延伸",
        "extension_episode" => "库内未听播客延伸",
        _ => "历史记录",
    }
}

/// 扩展只展示本地关联。跳过仅供文章阅读器显示 AI 精排入口的服务商检查。
pub(crate) fn find_local_text_connections(
    state: &SipState,
    query: &str,
    limit: usize,
) -> Result<Vec<AmbientConnection>> {
    let Some(ctx) = build_query_context(state, None, Some(query), &[])? else {
        return Ok(Vec::new());
    };
    collect_and_score_ambient_candidates(state, &ctx, limit, false, &HashSet::new())
}

/// Surfaces semantically related past memories (and high-signal library extensions when personal
/// memories < 2) while reading an article/note. Reads cached AI refinements immediately when fresh;
/// otherwise runs the fast local multi-source hybrid pipeline without network latency.
pub fn find_ambient_connections(
    state: &SipState,
    article_id: Option<&str>,
    query_text: Option<&str>,
    limit: usize,
) -> Result<Value> {
    let ai_ready = resolve_ambient_provider(state).is_some();
    let aid_clean = article_id.map(str::trim).filter(|s| !s.is_empty());
    let dismissed = if let Some(aid) = aid_clean {
        state
            .rss_read()
            .list_dismissed_ambient_keys(aid)
            .unwrap_or_default()
    } else {
        HashSet::new()
    };

    let Some(ctx) = build_query_context(state, aid_clean, query_text, &[])? else {
        return Ok(json!({
            "connections": [],
            "engine": "local",
            "cached": false,
            "aiReady": ai_ready
        }));
    };

    if let Some(aid) = aid_clean {
        if query_text.is_none_or(|s| s.trim().is_empty()) {
            let now = chrono::Utc::now().timestamp_millis();
            if let Ok(Some((cached_hydrated, _eng, payload_json, updated_at))) =
                state.rss_read().get_ambient_cache(aid)
            {
                if cached_hydrated == ctx.hydrated
                    && now.saturating_sub(updated_at) <= AMBIENT_CACHE_TTL_MS
                {
                    if let Ok(cached_items) =
                        serde_json::from_str::<Vec<AmbientConnection>>(&payload_json)
                    {
                        let filtered: Vec<AmbientConnection> = cached_items
                            .into_iter()
                            .filter(|c| !dismissed.contains(&c.target_key))
                            .collect();
                        let final_items = enforce_extension_fallback(filtered, limit);
                        return Ok(json!({
                            "connections": final_items,
                            "engine": "cache",
                            "cached": true,
                            "aiReady": ai_ready
                        }));
                    }
                }
            }
        }
    }

    let diverse = collect_and_score_ambient_candidates(state, &ctx, limit, false, &dismissed)?;
    Ok(json!({
        "connections": diverse,
        "engine": "local",
        "cached": false,
        "aiReady": ai_ready
    }))
}

/// Async Chat-LLM refinement stage:
/// 1) Optionally expands bilingual concepts/synonyms for cross-lingual recall;
/// 2) Re-runs multi-source recall across highlights, clippings, bookmarks, genuine reads, episodes, books & extensions;
/// 3) Uses a strict editor LLM to drop topical false positives and craft one-sentence Chinese connection reasons;
/// 4) Persists result into `ambient_recall_cache` for 7 days.
pub async fn refine_ambient_connections_ai(
    state: &SipState,
    article_id: &str,
    limit: usize,
    force: bool,
) -> Result<Value> {
    let aid = article_id.trim();
    if aid.is_empty() {
        return Ok(json!({ "connections": [], "engine": "local", "cached": false }));
    }
    let dismissed = state
        .rss_read()
        .list_dismissed_ambient_keys(aid)
        .unwrap_or_default();
    let Some(base_ctx) = build_query_context(state, Some(aid), None, &[])? else {
        return Ok(json!({ "connections": [], "engine": "local", "cached": false }));
    };

    if !force {
        let now = chrono::Utc::now().timestamp_millis();
        if let Ok(Some((cached_hydrated, _eng, payload_json, updated_at))) =
            state.rss_read().get_ambient_cache(aid)
        {
            if cached_hydrated == base_ctx.hydrated
                && now.saturating_sub(updated_at) <= AMBIENT_CACHE_TTL_MS
            {
                if let Ok(cached_items) =
                    serde_json::from_str::<Vec<AmbientConnection>>(&payload_json)
                {
                    let filtered: Vec<AmbientConnection> = cached_items
                        .into_iter()
                        .filter(|c| !dismissed.contains(&c.target_key))
                        .collect();
                    let final_items = enforce_extension_fallback(filtered, limit);
                    return Ok(json!({
                        "connections": final_items,
                        "engine": "cache",
                        "cached": true
                    }));
                }
            }
        }
    }

    let Some(resolved) = resolve_ambient_provider(state) else {
        let local =
            collect_and_score_ambient_candidates(state, &base_ctx, limit, false, &dismissed)?;
        return Ok(json!({ "connections": local, "engine": "local", "cached": false }));
    };

    {
        let mut inflight = AMBIENT_INFLIGHT.lock();
        if !inflight.insert(aid.to_string()) {
            let local =
                collect_and_score_ambient_candidates(state, &base_ctx, limit, false, &dismissed)?;
            return Ok(json!({ "connections": local, "engine": "local", "cached": false }));
        }
    }
    let _guard = AmbientInflightGuard(aid.to_string());

    let local_relaxed =
        collect_and_score_ambient_candidates(state, &base_ctx, limit, true, &dismissed)?;
    let is_cli = resolved.provider.protocol == "cli";
    let should_expand = !is_cli || local_relaxed.len() < 8;

    let mut thesis = String::new();
    let mut expanded_terms: Vec<String> = Vec::new();
    if should_expand {
        let expand_prompt = format!(
            "请阅读下面这篇文章的核心信息，提取用于检索个人知识库（中英文剪藏、笔记、播客、旧文）的高价值概念词。\n\
只输出紧凑 JSON：{{\"thesis\":\"一句话概括核心论点（不超过35字）\",\"zhTerms\":[\"3-6个中文核心概念/实体词\"],\"enTerms\":[\"3-6个英文核心术语/实体词\"]}}\n\
标题：{}\n摘要：{}\n正文节选：{}",
            base_ctx.article_title,
            base_ctx.article_summary,
            base_ctx.article_body_snippet
        );
        let req_id = format!("ambient-exp-{}", short_hash(aid, 10));
        let exp_msgs = [llm::Message {
            role: "user".to_string(),
            content: expand_prompt,
        }];
        if let Ok(raw) = subcast_core::ops::llm_chat(
            &state.subcast,
            &req_id,
            &resolved.provider,
            "你是精准的双语知识检索词提取器，只输出合法 JSON。",
            &exp_msgs,
            Some(280),
            Some(true),
            Some(true),
            &NoopSink,
        )
        .await
        {
            if let Some((th, zh, en)) = parse_expansion_json(&raw) {
                thesis = th;
                expanded_terms.extend(zh);
                expanded_terms.extend(en);
            }
        }
    }

    let pool = if !expanded_terms.is_empty() {
        if let Ok(Some(exp_ctx)) = build_query_context(state, Some(aid), None, &expanded_terms) {
            collect_and_score_ambient_candidates(state, &exp_ctx, limit, true, &dismissed)
                .unwrap_or(local_relaxed)
        } else {
            local_relaxed
        }
    } else {
        local_relaxed
    };

    if pool.is_empty() {
        let _ = state
            .rss_db
            .lock()
            .put_ambient_cache(aid, base_ctx.hydrated, "ai", "[]");
        return Ok(json!({ "connections": [], "engine": "ai", "cached": false }));
    }

    let mut cand_lines = Vec::new();
    for (i, c) in pool.iter().enumerate() {
        let snippet = snippet_from_text(
            if !c.quote_orig.trim().is_empty() {
                &c.quote_orig
            } else {
                &c.note
            },
            150,
        );
        let note_hint = if !c.quote_orig.trim().is_empty() && !c.note.trim().is_empty() {
            format!(" | 当时想法：{}", snippet_from_text(&c.note, 80))
        } else {
            String::new()
        };
        cand_lines.push(format!(
            "[{}] ({}) 《{}》：{}{}",
            i,
            memory_kind_zh_label(&c.memory_kind),
            snippet_from_text(&c.source_title, 48),
            snippet,
            note_hint
        ));
    }

    let thesis_line = if thesis.is_empty() {
        String::new()
    } else {
        format!("\n核心论点：{thesis}")
    };
    let judge_prompt = format!(
        "当前正在阅读的文章：\n标题：{}\n摘要：{}\n正文节选：{}{}\n\n\
以下是用户个人知识库与订阅库召回的候选条目：\n{}\n\n\
请作为极其克制的知识编辑，判断哪些候选与当前文章有**实质性观点/技术/问题/脉络关联**。\n\
严格规则：\n\
1. **宁缺毋滥**：淘汰仅因大行业相同（如都在讲 AI）或字面碰瓷的泛相关条目；若无真正有启发的关联，直接返回空数组 `[]`。\n\
2. **个人记忆优先**：优先选择“划过线/整篇笔记/曾剪藏/已收藏/读过/听过/读过的书”；仅当个人记忆选中不足 2 条时，才允许选最多 2 条“库内未读延伸/库内未听播客延伸”补位。\n\
3. 最多选 {} 条，按启发价值降序排列。\n\
4. 为每条输出具体的一句话中文连接点 `reason`（16-38字，直接说清两者呼应/补充/反差/演进在哪，不要空话套话）。\n\
只输出 JSON 数组，每项格式：{{\"idx\":0,\"relation\":\"呼应|补充|反差|演进|背景|延伸\",\"reason\":\"一句话连接点\"}}",
        base_ctx.article_title,
        base_ctx.article_summary,
        base_ctx.article_body_snippet.chars().take(900).collect::<String>(),
        thesis_line,
        cand_lines.join("\n"),
        limit.clamp(1, 4)
    );

    let req_id = format!("ambient-judge-{}", short_hash(aid, 10));
    let judge_msgs = [llm::Message {
        role: "user".to_string(),
        content: judge_prompt,
    }];
    match subcast_core::ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        "你是极其克制的跨模态知识连接编辑，只输出合法 JSON 数组。",
        &judge_msgs,
        Some(720),
        Some(true),
        Some(true),
        &NoopSink,
    )
    .await
    {
        Ok(raw) => match parse_judge_json(&raw, pool.len()) {
            Ok(picks) => {
                let mut curated: Vec<AmbientConnection> = Vec::new();
                for p in picks {
                    let mut item = pool[p.idx].clone();
                    if dismissed.contains(&item.target_key) {
                        continue;
                    }
                    item.relation_type = p.relation;
                    item.connection_reason = p.reason;
                    curated.push(item);
                }
                let final_items = enforce_extension_fallback(curated, limit);
                if let Ok(serialized) = serde_json::to_string(&final_items) {
                    let _ = state
                        .rss_db
                        .lock()
                        .put_ambient_cache(aid, base_ctx.hydrated, "ai", &serialized);
                }
                Ok(json!({
                    "connections": final_items,
                    "engine": "ai",
                    "cached": false
                }))
            }
            Err(_) => {
                let fallback = collect_and_score_ambient_candidates(
                    state, &base_ctx, limit, false, &dismissed,
                )?;
                Ok(json!({ "connections": fallback, "engine": "local", "cached": false }))
            }
        },
        Err(_) => {
            let fallback =
                collect_and_score_ambient_candidates(state, &base_ctx, limit, false, &dismissed)?;
            Ok(json!({ "connections": fallback, "engine": "local", "cached": false }))
        }
    }
}

pub fn dismiss_ambient_connection(
    state: &SipState,
    article_id: &str,
    target_key: &str,
) -> Result<Value> {
    state
        .rss_db
        .lock()
        .dismiss_ambient_target(article_id, target_key)?;
    Ok(json!({ "ok": true }))
}

#[path = "knowledge_search.rs"]
mod knowledge_search;
pub use knowledge_search::{hybrid_search_knowledge, hybrid_search_knowledge_sorted};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ambient_episodes_resolve_titles_aliases_and_memory_evidence() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        crate::knowledge_search_tests::seed_media(&state, 4)?;
        state.rss_db.lock().set_media_show_name("pod", "自然观察")?;
        {
            let conn = state.subcast.db.lock();
            conn.execute_batch(
                "DELETE FROM transcripts WHERE episode_id!='audio-3';
                 UPDATE episodes SET progress=2, notes='河岸正常水位' WHERE id='audio-0';
                 UPDATE episodes SET watched_override='done' WHERE id='audio-1';
                 UPDATE episodes SET user_title='自定的河岸札记', show_id='single' WHERE id='audio-2';
                 INSERT INTO blobs(episode_id,kind,data) VALUES
                 ('audio-0','guide','<p>河岸测量记录</p>'),
                 ('audio-0','article','不优先的正文'),
                 ('audio-0','title-zh','旧标题'),
                 ('audio-2','single-author','野外录音师'),
                 ('audio-3','article','<p>河岸植被分布</p>');",
            )?;
            let key = short_hash("bilingual-ai-v2|zh-CN|Field recording number 0", 24);
            subcast_core::db::tr_put(&conn, &key, "河岸记录新译名")?;
        }
        let rows =
            recall_ambient_episode_docs(&state, &["河岸".to_owned(), "湿地考察".to_owned()], &[])?;
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0].id, "audio-0");
        assert_eq!(rows[0].title, "河岸记录新译名");
        assert_eq!(rows[0].show, "自然观察");
        assert!(rows[0].snippet.contains("河岸测量记录"));
        assert!(rows[1].snippet.contains("河岸植被分布"));
        assert!(rows[1].remembered);
        assert_eq!(rows[2].title, "自定的河岸札记");
        assert_eq!(rows[2].show, "野外录音师");
        assert!(!rows[2].remembered);
        assert_eq!(rows[3].title, "湿地考察笔记 1");
        assert!(rows[3].remembered);
        Ok(())
    }

    #[test]
    #[ignore = "手动运行 Release 合成大库关联检索"]
    fn ambient_library_scale() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        crate::knowledge_search_tests::seed_media(&state, 10_000)?;
        state.subcast.db.lock().execute_batch(
            "WITH RECURSIVE n(v) AS (VALUES(0) UNION ALL SELECT v+1 FROM n WHERE v<49999)
             INSERT INTO tr_cache(key,value)
             SELECT 'line-'||v,'潮位变化影响沿岸植物的生态分布。阳光退去后，植物的影子也消失了。' FROM n;
             WITH RECURSIVE n(v) AS (VALUES(0) UNION ALL SELECT v+1 FROM n WHERE v<999)
             INSERT INTO blobs(episode_id,kind,data)
             SELECT 'audio-'||v,'guide','这是一段其他节目生成的导读。' FROM n;",
        )?;
        for round in 0..6 {
            let start = std::time::Instant::now();
            let hits = recall_ambient_episode_docs(&state, &["湿地考察".to_owned()], &[])?;
            let elapsed = start.elapsed();
            assert_eq!(hits.len(), 48);
            assert_eq!(hits[0].id, "audio-9999");
            println!(
                "SIP_AMBIENT round={round} hits={} ms={:.3}",
                hits.len(),
                elapsed.as_secs_f64() * 1000.0
            );
        }
        Ok(())
    }

    #[test]
    fn extracts_bilingual_cjk_and_english_terms() {
        let terms = extract_terms("Agent Memory 架构与强化学习 Memory System");
        assert!(terms.iter().any(|t| t == "agent"));
        assert!(terms.iter().any(|t| t == "memory"));
        assert!(terms.iter().any(|t| t == "架构"));
        assert!(terms.iter().any(|t| t == "强化"));
    }

    #[test]
    fn recalls_episodes_beyond_400_cap_and_matches_tr_cache_zh_titles_and_transcripts() -> Result<()> {
        let state = SipState::global()?;
        {
            let conn = state.subcast.db.lock();
            conn.execute(
                "INSERT OR REPLACE INTO shows(id, kind, title, feed_url, updated_at)
                 VALUES('show-deep-500', 'podcast', 'Modern Wisdom', 'https://example.com/mw.xml', 1)",
                [],
            )?;
            let tx = conn.unchecked_transaction()?;
            // Insert 460 newer filler episodes so older episodes sit well past the old 400-episode hard limit
            for i in 0..460 {
                tx.execute(
                    "INSERT OR REPLACE INTO episodes(id, show_id, guid, title, published, duration)
                     VALUES(?1, 'show-deep-500', ?1, ?2, ?3, 1800.0)",
                    rusqlite::params![
                        format!("ep-filler-{i}"),
                        format!("Daily Filler Episode Number {i}"),
                        1_700_500_000_i64 - i as i64
                    ],
                )?;
            }
            // Episode #480: English title only in `episodes`, Chinese translation in `tr_cache`
            let deep_en_title = "How To Get Rich Without Getting Lucky";
            tx.execute(
                "INSERT OR REPLACE INTO episodes(id, show_id, guid, title, published, duration)
                 VALUES('ep-deep-naval-480', 'show-deep-500', 'g-480', ?1, 1600000000, 3900.0)",
                rusqlite::params![deep_en_title],
            )?;
            let tr_key = short_hash(&format!("zh-CN|{deep_en_title}"), 24);
            subcast_core::db::tr_put(&tx, &tr_key, "纳瓦尔：如何不靠运气致富")?;

            // Episode #481: Keyword exists ONLY inside its saved transcript!
            tx.execute(
                "INSERT OR REPLACE INTO episodes(id, show_id, guid, title, published, duration)
                 VALUES('ep-deep-transcript-481', 'show-deep-500', 'g-481', 'Episode 12: Quiet Focus', 1590000000, 2400.0)",
                [],
            )?;
            tx.execute(
                "INSERT OR REPLACE INTO transcripts(episode_id, source, language, segments, created_at)
                 VALUES('ep-deep-transcript-481', 'local', 'zh', '[{\"start\":12.0,\"end\":18.0,\"text\":\"注意力是你唯一真正拥有的稀缺货币\"}]', 1)",
                [],
            )?;
            tx.commit()?;
        }

        let res_zh = hybrid_search_knowledge(&state, "纳瓦尔", Some(&["episode".to_string()]), 20)?;
        let hits_zh = res_zh["hits"].as_array().expect("hits array");
        assert!(
            hits_zh.iter().any(|h| {
                h["id"].as_str() == Some("ep-deep-naval-480")
                    && h["title"].as_str() == Some("纳瓦尔：如何不靠运气致富")
            }),
            "expected episode beyond 400 cap to match tr_cache Chinese title, got: {hits_zh:?}"
        );

        let res_tr = hybrid_search_knowledge(&state, "稀缺货币", Some(&["episode".to_string()]), 20)?;
        let hits_tr = res_tr["hits"].as_array().expect("hits array");
        assert!(
            hits_tr.iter().any(|h| {
                h["id"].as_str() == Some("ep-deep-transcript-481")
                    && h["snippet"].as_str().unwrap_or("").contains("稀缺货币")
            }),
            "expected episode beyond 400 cap to match saved transcript segment, got: {hits_tr:?}"
        );
        Ok(())
    }

    #[test]
    fn extract_terms_filters_short_english_stopwords_and_keeps_tech_tokens() {
        let terms = extract_terms("I think it is a real weakness to want to be liked of in Kimi-K3 AI");
        for stop in ["to", "it", "of", "in", "is"] {
            assert!(
                !terms.iter().any(|t| t == stop),
                "did not expect stopword '{stop}' in {terms:?}"
            );
        }
        for keep in ["kimi", "k3", "ai", "weakness", "liked"] {
            assert!(
                terms.iter().any(|t| t == keep),
                "expected meaningful token '{keep}' in {terms:?}"
            );
        }
    }

    struct HighlightCleanup<'a> {
        state: &'a SipState,
        ids: Vec<String>,
    }

    impl Drop for HighlightCleanup<'_> {
        fn drop(&mut self) {
            let db = self.state.rss_db.lock();
            for id in &self.ids {
                let _ = db.delete_highlight_raw(id);
            }
        }
    }

    fn make_test_highlight(
        id: &str,
        source_kind: &str,
        source_id: &str,
        source_title: &str,
        quote_orig: &str,
        created_at: i64,
    ) -> crate::rss_db::HighlightItem {
        crate::rss_db::HighlightItem {
            id: id.to_string(),
            source_kind: source_kind.to_string(),
            source_id: source_id.to_string(),
            source_title: source_title.to_string(),
            source_author: String::new(),
            source_url: String::new(),
            quote_orig: quote_orig.to_string(),
            quote_zh: String::new(),
            note: String::new(),
            time_label: String::new(),
            timestamp_sec: None,
            created_at,
            color: "amber".to_string(),
            tags: Vec::new(),
            anchor_json: "{}".to_string(),
            position_order: 0.0,
            external_id: String::new(),
            color_updated_at: 0,
        }
    }

    fn make_test_article(
        id: &str,
        title: &str,
        summary: &str,
        rewrite_body: Option<&str>,
        content_html: Option<&str>,
    ) -> crate::rss_db::RssArticle {
        crate::rss_db::RssArticle {
            id: id.to_string(),
            source_id: "src-ambient-test".to_string(),
            source_name: "X News".to_string(),
            origin: "qiaomu".to_string(),
            title: title.to_string(),
            title_zh: None,
            summary: summary.to_string(),
            link: "https://example.com/article".to_string(),
            image: None,
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: 1_797_647_000,
            content_html: content_html.map(str::to_string),
            rewrite_title: None,
            rewrite_body: rewrite_body.map(str::to_string),
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: rewrite_body.is_some(),
            has_translation: false,
            local_path: None,
            labels: Vec::new(),
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 5,
            highlight_count: 0,
            social_meta_json: None,
        }
    }

    #[test]
    fn strip_markup_and_urls_removes_html_and_urls() {
        let raw = r#"<style>.media{color:red}</style><script>alert(1)</script>
        <!-- comment -->
        <div class="media-card"><img src="https://cdn.example.com/media/1.png" alt="pic"/>
        OpenAI&nbsp;芯片 &amp; [算子优化](https://example.com/kernel) 详见 www.example.com/docs
        ![cover](https://cdn.example.com/cover.jpg)</div>"#;
        let cleaned = strip_markup_and_urls(raw, 500);
        assert!(!cleaned.contains('<'), "should strip tags: {cleaned}");
        assert!(!cleaned.contains("https://"), "should strip https URLs: {cleaned}");
        assert!(!cleaned.contains("www."), "should strip www URLs: {cleaned}");
        assert!(!cleaned.contains("color:red"), "should strip style block: {cleaned}");
        assert!(!cleaned.contains("alert(1)"), "should strip script block: {cleaned}");
        assert!(!cleaned.contains("media-card"), "should strip HTML class attrs: {cleaned}");
        assert!(!cleaned.contains("&nbsp;"), "should decode entities: {cleaned}");
        assert!(cleaned.contains("OpenAI 芯片 & 算子优化"), "should keep readable text: {cleaned}");
    }

    #[test]
    fn extract_ambient_terms_emits_cjk_trigrams_and_filters_particles() {
        let terms = extract_ambient_terms("这是Kimi-K3的强化学习推理算子优化，据媒体报道世界巨头");
        assert!(terms.iter().any(|t| t == "kimi-k3"), "expected compound token: {terms:?}");
        assert!(terms.iter().any(|t| t == "kimi"), "expected sub-token kimi: {terms:?}");
        assert!(terms.iter().any(|t| t == "k3"), "expected sub-token k3: {terms:?}");
        assert!(terms.iter().any(|t| t == "强化学"), "expected CJK trigram: {terms:?}");
        assert!(terms.iter().any(|t| t == "算子优"), "expected CJK trigram: {terms:?}");
        for blocked in ["媒体", "世界", "巨头", "的是", "这是", "报道", "学习的"] {
            assert!(
                !terms.iter().any(|t| t == blocked),
                "did not expect filtered term '{blocked}' in {terms:?}"
            );
        }
    }

    #[test]
    fn screenshot_regression_rejects_unrelated_weread_pornhub_and_html_noise() -> Result<()> {
        let state = SipState::global()?;
        let test_ids = vec![
            "hl-amb-reg-pornhub".to_string(),
            "hl-amb-reg-novel".to_string(),
            "hl-amb-reg-title-trap".to_string(),
            "hl-amb-reg-cuda".to_string(),
            "hl-amb-reg-openai-kernel".to_string(),
        ];
        let _cleanup = HighlightCleanup {
            state: &state,
            ids: test_ids.clone(),
        };

        let samples = [
            make_test_highlight(
                "hl-amb-reg-pornhub",
                "weread",
                "book-wangxing-fanfou",
                "88万字，王兴饭否动态合集，2007年-2020年12月",
                "Pornhub隶属于世界流媒体巨头MindGeek",
                1_755_820_800,
            ),
            make_test_highlight(
                "hl-amb-reg-novel",
                "book",
                "book-mystery-writing",
                "推理小说创作指南",
                "一部精彩的推理小说需要严密伏笔",
                1_755_820_900,
            ),
            make_test_highlight(
                "hl-amb-reg-title-trap",
                "book",
                "book-openai-title-trap",
                "OpenAI芯片算子优化实战",
                "每天早起散步半小时能保持精力充沛",
                1_755_821_000,
            ),
            make_test_highlight(
                "hl-amb-reg-cuda",
                "weread",
                "book-gpu-architecture",
                "GPU系统与编译器",
                "CUDA 的护城河本质是底层算子优化与硬件编译器架构",
                1_755_821_100,
            ),
            make_test_highlight(
                "hl-amb-reg-openai-kernel",
                "media",
                "ep-chip-kernels",
                "定制芯片与大模型推理",
                "OpenAI 正在用模型自动生成自定义芯片的底层推理算子内核",
                1_755_821_200,
            ),
        ];
        {
            let db = state.rss_db.lock();
            for h in &samples {
                db.insert_highlight(h)?;
            }
        }

        let art_id = "art-amb-reg-etched-k3";
        let article = make_test_article(
            art_id,
            "训练集里根本没有这块芯片，OpenAI模型28小时把Kimi-K3算子优化到理论上限的97%",
            "据媒体报道，OpenAI 与 Etched 合作优化定制芯片上的大模型推理算子。",
            Some(
                "给一块全新的AI芯片写底层推理算子，过去是最耗人力的工作。2026年12月18日，OpenAI 公布了与定制芯片公司 Etched 的合作结果：在 Etched 的芯片架构和编程环境完全没有出现在训练数据里的前提下，OpenAI 模型在 28 小时内把 Kimi-K3 算子优化到理论上限的 97%。据媒体报道，这对底层硬件编译器与算子内核生态意义重大。",
            ),
            Some(
                r#"<div class="media-card"><img src="https://cdn.example.com/media/1.png"/><p>OpenAI chip kernel optimization for Etched hardware.</p></div>"#,
            ),
        );
        state.cache_preview_article(article);

        let res = find_ambient_connections(&state, Some(art_id), None, 5)?;
        let conns = res["connections"].as_array().expect("connections array");
        let ids: Vec<&str> = conns
            .iter()
            .filter_map(|c| c["highlightId"].as_str())
            .collect();

        assert!(
            !ids.contains(&"hl-amb-reg-pornhub"),
            "must reject unrelated Pornhub/WeRead highlight: {conns:?}"
        );
        assert!(
            !ids.contains(&"hl-amb-reg-novel"),
            "must reject single ambiguous bigram '推理': {conns:?}"
        );
        assert!(
            !ids.contains(&"hl-amb-reg-title-trap"),
            "must reject title-only hijack highlight: {conns:?}"
        );
        assert!(
            ids.contains(&"hl-amb-reg-cuda"),
            "must recall related CUDA/算子优化 highlight: {conns:?}"
        );
        assert!(
            ids.contains(&"hl-amb-reg-openai-kernel"),
            "must recall related OpenAI/芯片/算子 highlight: {conns:?}"
        );
        for c in conns {
            if let Some(terms) = c["matchedTerms"].as_array() {
                for t in terms {
                    let s = t.as_str().unwrap_or("");
                    assert_ne!(s, "媒体", "matchedTerms must not include generic '媒体': {conns:?}");
                    assert!(!s.contains('<') && !s.contains("http"), "no markup in matchedTerms: {conns:?}");
                }
            }
        }
        Ok(())
    }

    #[test]
    fn returns_empty_when_no_relevant_highlights_match() -> Result<()> {
        let state = SipState::global()?;
        let test_ids = vec!["hl-amb-empty-unrelated".to_string()];
        let _cleanup = HighlightCleanup {
            state: &state,
            ids: test_ids,
        };
        {
            let db = state.rss_db.lock();
            db.insert_highlight(&make_test_highlight(
                "hl-amb-empty-unrelated",
                "weread",
                "book-garden",
                "阳台种菜指南",
                "夏季给番茄浇水要避开正午阳光并保持土壤透气",
                1_755_821_300,
            ))?;
        }
        let art_id = "art-amb-empty-quantum-error-code";
        state.cache_preview_article(make_test_article(
            art_id,
            "量子计算超导比特纠错码表面格点阈值突破",
            "超导量子比特低温稀释制冷与拓扑表面码逻辑门纠错率最新实验。",
            Some("超导量子比特表面码纠错实验在极低温稀释制冷机中展示了逻辑量子比特寿命延长。"),
            None,
        ));

        let res = find_ambient_connections(&state, Some(art_id), None, 5)?;
        let conns = res["connections"].as_array().expect("connections array");
        assert!(
            conns.is_empty(),
            "expected empty ambient connections for unrelated quantum article, got: {conns:?}"
        );
        Ok(())
    }

    #[test]
    fn short_explicit_query_text_recalls_matching_highlight() -> Result<()> {
        let state = SipState::global()?;
        let test_ids = vec!["hl-amb-short-focus".to_string()];
        let _cleanup = HighlightCleanup {
            state: &state,
            ids: test_ids,
        };
        {
            let db = state.rss_db.lock();
            db.insert_highlight(&make_test_highlight(
                "hl-amb-short-focus",
                "weread",
                "book-deep-work",
                "深度工作",
                "保护深度专注力需要主动切断碎片化通知与无意义切换",
                1_755_821_400,
            ))?;
        }

        let res = find_ambient_connections(&state, None, Some("专注力"), 5)?;
        let conns = res["connections"].as_array().expect("connections array");
        assert!(
            conns.iter().any(|c| c["highlightId"].as_str() == Some("hl-amb-short-focus")),
            "expected short explicit query '专注力' to recall matching highlight, got: {conns:?}"
        );
        Ok(())
    }

    #[test]
    fn parses_expansion_and_judge_json_defensively() -> Result<()> {
        let exp_raw = "```json\n{\"thesis\":\"讨论长上下文压缩策略\",\"zhTerms\":[\"上下文压缩\",\"智能体记忆\"],\"enTerms\":[\"context compression\",\"agent memory\"]}\n```";
        let (thesis, zh, en) = parse_expansion_json(exp_raw).expect("valid expansion json");
        assert!(thesis.contains("上下文"));
        assert!(zh.contains(&"上下文压缩".to_string()));
        assert!(en.contains(&"context compression".to_string()));

        let judge_empty = parse_judge_json("```json\n[]\n```", 5)?;
        assert!(judge_empty.is_empty());

        let judge_raw = "说明文字：\n[{\"idx\":1,\"relation\":\"反差\",\"reason\":\"两篇都谈上下文压缩，但本文主张结构化摘要而非滑动窗口\"},{\"idx\":99,\"relation\":\"呼应\",\"reason\":\"越界下标应被忽略\"},{\"idx\":0,\"relation\":\"未知类型\",\"reason\":\"这条给出足够长的合理中文连接原因说明\"}]";
        let picks = parse_judge_json(judge_raw, 3)?;
        assert_eq!(picks.len(), 2);
        assert_eq!(picks[0].idx, 1);
        assert_eq!(picks[0].relation, "反差");
        assert_eq!(picks[1].idx, 0);
        assert_eq!(picks[1].relation, "呼应");
        Ok(())
    }

    #[test]
    fn multi_source_recall_excludes_bulk_mark_all_read_and_applies_extension_fallback() -> Result<()> {
        struct MultiCleanup<'a> {
            state: &'a SipState,
            art_ids: Vec<String>,
            cache_ids: Vec<String>,
        }
        impl Drop for MultiCleanup<'_> {
            fn drop(&mut self) {
                let db = self.state.rss_db.lock();
                let conn = db.conn();
                for id in &self.art_ids {
                    let _ = conn.execute("DELETE FROM study_pulse WHERE item_id = ?1", [id]);
                    let _ = conn.execute("DELETE FROM behavior_events WHERE item_id = ?1", [id]);
                    let _ = conn.execute("DELETE FROM bookmarks WHERE article_id = ?1", [id]);
                    let _ = conn.execute("DELETE FROM read_state WHERE article_id = ?1", [id]);
                    let _ = conn.execute("DELETE FROM articles WHERE id = ?1", [id]);
                }
                for cid in &self.cache_ids {
                    let _ = conn.execute("DELETE FROM ambient_recall_cache WHERE article_id = ?1", [cid]);
                    let _ = conn.execute("DELETE FROM ambient_dismissed WHERE article_id = ?1", [cid]);
                }
            }
        }

        let state = SipState::global()?;
        let cur_id = "art-amb-ms-current";
        let clip_id = "art-amb-ms-clip";
        let bm_id = "art-amb-ms-bookmark";
        let genuine_read_id = "art-amb-ms-genuine-read";
        let bulk_ids: Vec<String> = (0..4).map(|i| format!("art-amb-ms-bulk-{i}")).collect();
        let ext_id = "art-amb-ms-extension";

        let mut all_ids = vec![
            clip_id.to_string(),
            bm_id.to_string(),
            genuine_read_id.to_string(),
            ext_id.to_string(),
        ];
        all_ids.extend(bulk_ids.clone());
        let _cleanup = MultiCleanup {
            state: &state,
            art_ids: all_ids,
            cache_ids: vec![cur_id.to_string()],
        };

        let bulk_ts = 1_760_111_222_i64;
        {
            let db = state.rss_db.lock();
            let conn = db.conn();
            let insert_art = |id: &str, origin: &str, title: &str, summary: &str, ts: i64| -> Result<()> {
                conn.execute(
                    "INSERT OR REPLACE INTO articles(id, source_id, source_name, origin, title, summary, link, content_html, published_ts, fetched_at)
                     VALUES(?1, 'src-amb-ms', 'Tech', ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
                    rusqlite::params![
                        id,
                        origin,
                        title,
                        summary,
                        format!("https://example.com/{id}"),
                        format!("<p>{summary}</p>"),
                        ts
                    ],
                )?;
                Ok(())
            };

            insert_art(
                clip_id,
                "obsidian",
                "超长上下文压缩与稀疏注意力缓存实践",
                "我们在长任务智能体中实测了稀疏注意力键值缓存压缩与结构化记忆摘要方案。",
                1_760_000_100,
            )?;
            insert_art(
                bm_id,
                "personal",
                "稀疏注意力键值缓存裁剪指南",
                "通过动态淘汰低权重令牌实现上下文压缩并显著降低智能体长对话延迟。",
                1_760_000_200,
            )?;
            conn.execute(
                "INSERT OR REPLACE INTO bookmarks(article_id, saved_at) VALUES(?1, ?2)",
                rusqlite::params![bm_id, 1_760_000_250_i64],
            )?;

            insert_art(
                genuine_read_id,
                "qiaomu",
                "智能体长对话键值缓存复用实验",
                "针对多轮智能体工具调用场景优化稀疏注意力键值缓存命中率。",
                1_760_000_300,
            )?;
            conn.execute(
                "INSERT OR REPLACE INTO read_state(article_id, read_at) VALUES(?1, ?2)",
                rusqlite::params![genuine_read_id, 1_760_000_350_i64],
            )?;
            conn.execute(
                "INSERT OR REPLACE INTO study_pulse(day, hour, modality, item_id, source_id, source_title, item_title, seconds, foreign_flag, translated_flag)
                 VALUES('2026-12-18', 10, 'article', ?1, 'src-amb-ms', 'Tech', 'KV', 45.0, 0, 0)",
                rusqlite::params![genuine_read_id],
            )?;

            for bid in &bulk_ids {
                insert_art(
                    bid,
                    "qiaomu",
                    "稀疏注意力键值缓存批量已读干扰",
                    "批量标已读不应进入记忆闪电的稀疏注意力键值缓存上下文压缩结果。",
                    1_760_000_400,
                )?;
                conn.execute(
                    "INSERT OR REPLACE INTO read_state(article_id, read_at) VALUES(?1, ?2)",
                    rusqlite::params![bid, bulk_ts],
                )?;
            }

            insert_art(
                ext_id,
                "qiaomu",
                "未读延伸：稀疏注意力键值缓存论文速递",
                "最新论文探讨了超长上下文压缩中的稀疏注意力键值缓存量化方法。",
                1_760_000_500,
            )?;
        }

        state.cache_preview_article(make_test_article(
            cur_id,
            "稀疏注意力与超长上下文压缩新突破",
            "智能体长对话中的键值缓存压缩与稀疏注意力淘汰策略。",
            Some("针对智能体超长上下文压缩任务，稀疏注意力键值缓存裁剪能显著降低延迟并保持推理精度。"),
            None,
        ));

        let res = find_ambient_connections(&state, Some(cur_id), None, 4)?;
        let conns = res["connections"].as_array().expect("connections array");
        let ids: Vec<&str> = conns.iter().filter_map(|c| c["sourceId"].as_str()).collect();
        assert!(ids.contains(&clip_id), "must recall obsidian clip: {conns:?}");
        assert!(ids.contains(&bm_id), "must recall bookmarked article: {conns:?}");
        assert!(ids.contains(&genuine_read_id), "must recall genuinely read article: {conns:?}");
        for bid in &bulk_ids {
            assert!(!ids.contains(&bid.as_str()), "must exclude bulk mark_all_read item {bid}: {conns:?}");
        }
        // Personal memory >= 2 -> must NOT mix in extension_article
        assert!(!ids.contains(&ext_id), "must not mix L3 extension when memory >= 2: {conns:?}");

        let clip_item = conns.iter().find(|c| c["sourceId"].as_str() == Some(clip_id)).unwrap();
        assert_eq!(clip_item["memoryKind"].as_str(), Some("clip"));
        assert_eq!(clip_item["memoryTier"].as_str(), Some("memory"));

        // Verify enforce_extension_fallback when memory < 2
        let one_mem = vec![
            AmbientConnection {
                highlight_id: String::new(),
                source_kind: "obsidian".into(),
                source_id: "m1".into(),
                source_title: "M1".into(),
                source_author: String::new(),
                source_url: String::new(),
                quote_orig: "q".into(),
                quote_zh: String::new(),
                note: String::new(),
                time_label: String::new(),
                score: 50.0,
                matched_terms: vec![],
                created_at: 1,
                memory_tier: "memory".into(),
                memory_kind: "clip".into(),
                connection_reason: String::new(),
                relation_type: String::new(),
                target_key: "art:m1".into(),
            },
            AmbientConnection {
                highlight_id: String::new(),
                source_kind: "article".into(),
                source_id: "e1".into(),
                source_title: "E1".into(),
                source_author: String::new(),
                source_url: String::new(),
                quote_orig: "q".into(),
                quote_zh: String::new(),
                note: String::new(),
                time_label: String::new(),
                score: 48.0,
                matched_terms: vec![],
                created_at: 1,
                memory_tier: "extension".into(),
                memory_kind: "extension_article".into(),
                connection_reason: String::new(),
                relation_type: String::new(),
                target_key: "art:e1".into(),
            },
        ];
        let filled = enforce_extension_fallback(one_mem, 4);
        assert_eq!(filled.len(), 2);
        assert_eq!(filled[1].memory_tier, "extension");

        // Verify cache hit and permanent dismiss filtering
        let cached_payload = serde_json::to_string(conns)?;
        state
            .rss_db
            .lock()
            .put_ambient_cache(cur_id, true, "ai", &cached_payload)?;
        let cache_res = find_ambient_connections(&state, Some(cur_id), None, 4)?;
        assert_eq!(cache_res["cached"].as_bool(), Some(true));
        assert_eq!(cache_res["engine"].as_str(), Some("cache"));

        dismiss_ambient_connection(&state, cur_id, &format!("art:{clip_id}"))?;
        let after_dismiss = find_ambient_connections(&state, Some(cur_id), None, 4)?;
        let after_ids: Vec<&str> = after_dismiss["connections"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|c| c["sourceId"].as_str())
            .collect();
        assert!(!after_ids.contains(&clip_id), "dismissed target must stay hidden: {after_ids:?}");
        Ok(())
    }
}
