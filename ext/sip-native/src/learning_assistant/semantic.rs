//! [INPUT]: continuity 去除虚词。recommend_terms 对齐中英文。macOS 提供本机句向量。
//! [OUTPUT]: 对问答按短语、主题覆盖和余弦相似度排序。自动引用要求更强证据。
//! [POS]: 不访问文件或模型服务。向量缓存只保留限量指纹和浮点数。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::continuity;
use std::collections::HashSet;

#[cfg(target_os = "macos")]
fn vector(text: &str) -> Vec<f32> {
    use std::{
        collections::{HashMap, hash_map::DefaultHasher},
        hash::{Hash, Hasher},
        sync::LazyLock,
    };
    unsafe extern "C" {
        fn sip_sentence_vector(
            bytes: *const u8,
            count: usize,
            out: *mut f32,
            capacity: usize,
        ) -> usize;
    }
    static CACHE: LazyLock<parking_lot::Mutex<HashMap<u64, Vec<f32>>>> =
        LazyLock::new(Default::default);
    let mut hash = DefaultHasher::new();
    text.hash(&mut hash);
    let key = hash.finish();
    if let Some(v) = CACHE.lock().get(&key) {
        return v.clone();
    }
    let mut v = vec![0f32; 1024];
    // 文本和缓冲区在同步调用期间有效。原生端先校验维数。
    let n = unsafe { sip_sentence_vector(text.as_ptr(), text.len(), v.as_mut_ptr(), v.len()) };
    v.truncate(n);
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0. {
        for x in &mut v {
            *x /= norm;
        }
    } else {
        v.clear();
    }
    let mut cache = CACHE.lock();
    if cache.len() >= 2048 {
        cache.clear()
    }
    cache.insert(key, v.clone());
    v
}
#[cfg(not(target_os = "macos"))]
fn vector(_: &str) -> Vec<f32> {
    Vec::new()
}

fn concepts(text: &str) -> HashSet<String> {
    let mut result: HashSet<_> = crate::recommend_terms::tokenize_with_concepts(text)
        .into_keys()
        .filter(|w| w.starts_with("concept:"))
        .collect();
    // 复用全库概念，另补学习时常用的不同说法。
    for aliases in [
        &[
            "spaced repetition",
            "间隔重复",
            "间隔复习",
            "間隔複習",
            "间隔记忆",
            "艾宾浩斯",
            "エビングハウス",
            "遗忘曲线",
            "遺忘曲線",
        ][..],
        &[
            "shadowing",
            "シャドーイング",
            "跟读",
            "跟讀",
            "影子练习",
            "影子練習",
        ],
        &[
            "听力",
            "聽力",
            "リスニング",
            "listening comprehension",
            "听懂英语",
            "听懂英文",
        ],
        &[
            "offline reading",
            "read later",
            "稍后读",
            "稍後讀",
            "离线阅读",
            "離線閱讀",
            "あとで読む",
            "网页剪藏",
            "網頁剪藏",
        ],
        &[
            "睡眠",
            "失眠",
            "睡不着",
            "睡不著",
            "眠れない",
            "insomnia",
            "sleep quality",
        ],
        &[
            "专注力",
            "注意力",
            "集中力",
            "attention span",
            "stay focused",
        ],
        &[
            "filter bubble",
            "echo chamber",
            "信息茧房",
            "同温层",
            "同溫層",
            "回音室",
            "エコーチェンバー",
        ],
    ] {
        if aliases.iter().any(|s| text.contains(s)) {
            result.insert(aliases[0].to_owned());
        }
    }
    result
}

pub(super) struct Query {
    text: String,
    terms: HashSet<String>,
    concepts: HashSet<String>,
    vector: Vec<f32>,
}

impl Query {
    pub fn new(text: &str) -> Self {
        let text = text.trim().to_lowercase();
        let mut terms = continuity::terms(&text);
        terms.retain(|s| {
            !matches!(
                s.as_str(),
                "之前"
                    | "以前"
                    | "上次"
                    | "聊过"
                    | "我们"
                    | "怎么"
                    | "继续"
                    | "如何"
                    | "remember"
                    | "previous"
                    | "conversation"
            )
        });
        Self {
            terms,
            concepts: concepts(&text),
            vector: vector(&text),
            text,
        }
    }
    pub fn score(&self, raw: &str, dense: bool, auto: bool) -> f32 {
        let text = raw.to_lowercase();
        let exact = text.contains(&self.text);
        let shared = self
            .terms
            .iter()
            .filter(|s| text.contains(s.as_str()))
            .count();
        let overlap = shared as f32 / self.terms.len().max(1) as f32;
        let mut crossed = 0;
        let mut specific = false;
        if !self.concepts.is_empty() {
            for key in self.concepts.intersection(&concepts(&text)) {
                crossed += 1;
                specific |= !key.starts_with("concept:");
            }
        }
        let sim = if dense && !self.vector.is_empty() {
            let other = vector(&super::truncate_chars(raw, 128));
            if other.len() == self.vector.len() {
                // 系统句向量共享较大的公共分量。还原归一化欧氏距离，避免把无关中文句子的高余弦当作相关。
                let dot = self
                    .vector
                    .iter()
                    .zip(other)
                    .map(|(a, b)| a * b)
                    .sum::<f32>();
                1.0 - (2.0 - 2.0 * dot.clamp(-1., 1.)).sqrt()
            } else {
                0.
            }
        } else {
            0.
        };
        let strong = exact
            || shared >= 2 && overlap >= 0.22
            || shared > 0 && overlap >= 0.6
            || specific
            || crossed > 0 && (shared > 0 || sim > 0.77)
            || sim > 0.81;
        if auto && !strong || !auto && !exact && shared == 0 && crossed == 0 && sim < 0.73 {
            return 0.;
        }
        0.1 + if exact { 2. } else { 0. }
            + overlap
            + 0.35 * crossed.min(3) as f32
            + 3. * (sim - 0.59).max(0.)
    }
}
