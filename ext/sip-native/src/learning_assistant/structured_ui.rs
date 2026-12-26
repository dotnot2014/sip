//! [INPUT]: user question text, executed tool names, and historical assistant message content
//! [OUTPUT]: 旧划线出题口令不触发复习卡。图片回执仅保留占位，排除路径与生图参数。detect_structured_ui_intent (0..=2 primitives, zero prompt tokens for casual chat), build_structured_ui_prompt (compact LORS specs), and compact_sip_ui_for_context (prevents schema bleed in history)
//! [POS]: Intent-gated structured UI prompt router for Sip Learning Assistant (never injected into guided::StudyTurn paths)
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

/// Detects up to 2 relevant Sip Learning UI primitives (`digest`, `compare`, `sequence`, `recall`, `lexicon`).
/// Returns an empty slice for casual chat, greetings, feelings, or simple single-sentence factual questions
/// so zero extra prompt tokens are spent and Anti-Over-Carding stays strictly enforced.
pub fn detect_structured_ui_intent(question: &str, tool_names: &[&str]) -> Vec<&'static str> {
    let q = question.trim().to_lowercase();
    if q.is_empty() || matches!(q.trim_end_matches(['!', '！', '.', '。', '?', '？']), "quiz me" | "test me") {
        return Vec::new();
    }

    // Explicit short/casual exclusions (anti-over-carding guard)
    let is_casual = q.chars().count() <= 14
        && ["你好", "谢谢", "早安", "晚安", "哈哈", "在吗", "hi", "hello", "thanks", "ok"]
            .iter()
            .any(|g| q == *g || q.starts_with(g));
    if is_casual {
        return Vec::new();
    }

    let mut kinds: Vec<&'static str> = Vec::new();
    let mut push_unique = |k: &'static str| {
        if !kinds.contains(&k) && kinds.len() < 2 {
            kinds.push(k);
        }
    };

    if [
        "思维导图", "脑图", "心智图", "流程图", "架构图", "时序图", "序列图", "状态图",
        "类图", "er图", "甘特图", "桑基图", "四象限", "象限图", "看板图", "鱼骨图",
        "韦恩图", "雷达图", "树状图", "关系图", "拓扑图", "饼图", "折线图", "柱状图",
        "mermaid", "mindmap", "flowchart", "sequence diagram", "gantt", "diagram",
    ]
    .iter()
    .any(|kw| q.contains(kw))
    {
        push_unique("mermaid");
    }

    // 1. Recall: quizzes, flashcards, active testing
    if [
        "出题", "自测", "测验", "闪卡", "抽认卡", "复习题", "练习题", "检验理解",
        "quiz", "flashcard", "test me", "check my understanding",
    ]
    .iter()
    .any(|kw| q.contains(kw))
    {
        push_unique("recall");
    }

    // 2. Compare: contrast, pros/cons, trade-offs, multi-source synthesis
    if [
        "对比", "比较", "区别", "异同", "哪个好", "优缺点", "利弊", "权衡", "冲突", "分歧",
        "差异", "对照", "compare", "contrast", "pros and cons", "trade-off", "tradeoff", " vs ",
    ]
    .iter()
    .any(|kw| q.contains(kw))
    {
        push_unique("compare");
    }

    // 3. Lexicon: terminology, definitions, etymology, vocabulary
    if [
        "术语", "概念拆解", "名词解释", "词源", "生词", "词汇表", "专业词", "易混概念",
        "glossary", "key terms", "vocabulary", "define these",
    ]
    .iter()
    .any(|kw| q.contains(kw))
    {
        push_unique("lexicon");
    }

    // 4. Sequence: timeline, steps, roadmap, episode chapters, study plan
    if [
        "时间线", "时间轴", "演进", "发展历程", "分步", "步骤", "学习计划", "路线图",
        "章节脉络", "分段导览", "行动清单", "checklist", "timeline", "roadmap", "step-by-step",
        "step by step", "study plan",
    ]
    .iter()
    .any(|kw| q.contains(kw))
    {
        push_unique("sequence");
    }

    // 5. Digest: structured takeaways, evidence summary, deep research synthesis
    if [
        "核心观点", "关键论据", "要点总结", "结构化总结", "一页纸", "深度梳理", "梳理一下",
        "总结要点", "核心洞见", "主要结论", "key takeaways", "structured summary", "main arguments",
    ]
    .iter()
    .any(|kw| q.contains(kw))
    {
        push_unique("digest");
    }

    // Tool-aware escalation only when the user actually asked to organize/synthesize research
    if !kinds.contains(&"digest")
        && kinds.len() < 2
        && kinds.is_empty()
        && tool_names
            .iter()
            .any(|t| matches!(*t, "sip_research" | "sip_search_knowledge"))
        && ["整理", "梳理", "综合", "汇总", "盘点", "synthesize", "summarize"]
            .iter()
            .any(|kw| q.contains(kw))
    {
        kinds.push("digest");
    }

    kinds
}

fn template_for(kind: &str) -> &'static str {
    match kind {
        "mermaid" => {
            "```mermaid\nmindmap\n  root((中心主题))\n    分支一\n      要点 A\n      要点 B\n    分支二\n      要点 C\n```\n（Sip 内置 obsidianmd/pele 矢量渲染引擎：思维导图用 `mindmap` 缩进语法、流程图用 `flowchart TD/LR`、时序图用 `sequenceDiagram`、时间线用 `timeline`、四象限用 `quadrantChart`、饼图用 `pie`、甘特图用 `gantt` 等。严禁用 `├──` / `└──` 等 ASCII 字符画替代 ```mermaid 代码块。）"
        }
        "digest" => {
            "```sip-ui digest\ntitle: 简短标题\n---\nclaim: 核心论断\nevidence: 支撑依据或数据（含分母/样本）\ncaveat: 适用边界或反例（可选）\nanchor: 真实来源链接或 [S1]/[12:34]（可选）\n```"
        }
        "compare" => {
            "```sip-ui compare\ntitle: 对比标题\ncolumns: 对象A | 对象B\n---\naspect: 对比维度\ncells: 对象A观点 | 对象B观点\nnote: 一句话洞察（可选）\n```"
        }
        "sequence" => {
            "```sip-ui sequence\ntitle: 脉络或计划标题\nvariant: step（可选 time / step / chapter）\ncheckable: false（清单可设 true）\n---\nbadge: 序号/时间如 01 或 12:34\nhead: 节点标题\ndetail: 简要说明\n```"
        }
        "recall" => {
            "```sip-ui recall\ntitle: 自测标题\nmode: choice（可选 choice / flip / cloze）\n---\nq: 题目\noptions: 选项A | 选项B | 选项C | 选项D\nanswer: 0\nhint: 渐进提示（可多行）\nexplain: 简短解析\n```"
        }
        "lexicon" => {
            "```sip-ui lexicon\ntitle: 核心概念\n---\nterm: 术语或单词\npron: 音标或领域（可选）\nmeaning: 语境释义\nquote: 原文例句（可选）\nnuance: 易混辨析（可选）\n```"
        }
        _ => "",
    }
}

/// Builds a compact (~150-token) LORS instruction block for only the 1..=2 matched primitives.
pub fn build_structured_ui_prompt(kinds: &[&str]) -> String {
    if kinds.is_empty() {
        return String::new();
    }
    let examples = kinds
        .iter()
        .map(|k| template_for(k))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    format!(
        "【可选结构化学习卡片（按需使用，严禁过度包装）】\n当确实能提升清晰度时，可在自然正文中嵌入以下 `sip-ui` 行式代码块（记录间用 `---` 分隔，无需 JSON 转义；普通简短回答仍直接写正文，禁止整篇包在 JSON 中，也禁止编造不存在的 `[S1]`/`[12:34]`/`sip://` 引用）：\n\n{examples}"
    )
}

/// Compacts historical ` ```sip-ui ... ``` ` blocks into concise natural-language markers
/// before sending past messages back to the LLM context, preventing token bloat and format drift.
pub fn compact_sip_ui_for_context(content: &str) -> String {
    if !content.contains("```sip-") && !content.contains("~~~sip-") {
        return content.to_string();
    }
    let mut out = String::with_capacity(content.len().min(1024));
    let mut in_sip_ui = false;
    let mut fence_char = '`';
    let mut fence_len = 0usize;
    let mut kind = String::new();
    let mut title = String::new();
    let mut items = 0usize;

    for line in content.lines() {
        let trimmed = line.trim_start();
        if !in_sip_ui {
            let marker = if trimmed.starts_with("```") {
                Some('`')
            } else if trimmed.starts_with("~~~") {
                Some('~')
            } else {
                None
            };
            if let Some(ch) = marker {
                let len = trimmed.chars().take_while(|c| *c == ch).count();
                let header = trimmed[len..].trim();
                let lower = header.to_ascii_lowercase();
                if lower == "sip-image"
                    || lower.starts_with("sip-ui")
                    || lower.starts_with("sip-digest")
                    || lower.starts_with("sip-compare")
                    || lower.starts_with("sip-sequence")
                    || lower.starts_with("sip-recall")
                    || lower.starts_with("sip-lexicon")
                {
                    in_sip_ui = true;
                    fence_char = ch;
                    fence_len = len;
                    kind = header.to_string();
                    title.clear();
                    items = 0;
                    continue;
                }
            }
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(line);
        } else {
            let closing_len = trimmed.chars().take_while(|c| *c == fence_char).count();
            if closing_len >= fence_len && trimmed[closing_len..].trim().is_empty() {
                let label = if title.is_empty() {
                    kind.clone()
                } else {
                    title.clone()
                };
                if !out.is_empty() {
                    out.push('\n');
                }
                if kind.eq_ignore_ascii_case("sip-image") {
                    out.push_str("（已生成图片）");
                    in_sip_ui = false;
                    continue;
                }
                out.push_str(&format!(
                    "（曾展示结构化卡片：{label}，共 {} 项）",
                    items.max(1)
                ));
                in_sip_ui = false;
                continue;
            }
            if trimmed == "---" {
                items += 1;
            } else if let Some(val) = trimmed
                .strip_prefix("title:")
                .or_else(|| trimmed.strip_prefix("title："))
            {
                title = val.trim().to_string();
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retired_commands_do_not_request_cards() {
        for text in ["考考我", "拿划线考考我", "Quiz me!", "Test me"] {
            assert!(detect_structured_ui_intent(text, &[]).is_empty());
        }
    }

    #[test]
    fn golden_eval_20_negative_samples_zero_false_positives() {
        let negatives = [
            "你好",
            "谢谢你",
            "早安",
            "晚安",
            "哈哈挺有意思",
            "今天心情不太好",
            "我刚读完第一章，感觉有点累",
            "这句话让我想到小时候在河边钓鱼",
            "你觉得我该先休息一下吗",
            "hi",
            "hello",
            "ok",
            "最近工作压力很大，书看不进去",
            "帮我推荐一篇 5 分钟能读完的文章",
            "把字体调大一点",
            "切换到深色模式",
            "我订阅了哪些播客",
            "帮我记一下我喜欢路亚钓鱼",
            "作者是谁？",
            "这本书是哪一年出版的？",
        ];
        for q in negatives {
            let got = detect_structured_ui_intent(q, &[]);
            assert!(
                got.is_empty(),
                "Negative sample should NOT trigger structured UI card: {q:?} -> {got:?}"
            );
        }
    }

    #[test]
    fn golden_eval_20_positive_samples_route_precisely() {
        let cases: &[(&str, &[&str], &str)] = &[
            ("根据这章的重点出题", &[], "recall"),
            ("出几道自测题检验理解", &[], "recall"),
            ("生成 3 张主动回忆闪卡", &[], "recall"),
            ("quiz me on this chapter", &[], "recall"),
            ("对比这两篇文章的观点差异", &[], "compare"),
            ("请比较主动回忆和重复阅读的优缺点", &[], "compare"),
            ("这两本书在深度工作上有什么冲突和分歧", &[], "compare"),
            ("FSRS vs SM-2 哪个更好，帮我做利弊权衡", &[], "compare"),
            ("梳理一下 Transformer 架构的发展时间线", &[], "sequence"),
            ("给我一份 7 天学习计划和行动清单", &[], "sequence"),
            ("把这期播客按章节脉络整理出来", &[], "sequence"),
            ("Give me a step-by-step roadmap to learn Rust", &[], "sequence"),
            ("帮我拆解这篇文章的 5 个核心术语", &[], "lexicon"),
            ("请做一份专业词词汇表与概念拆解", &[], "lexicon"),
            ("解释一下这些易混概念和词源", &[], "lexicon"),
            ("Provide a glossary of key terms in this paper", &[], "lexicon"),
            ("帮我做一份一页纸核心观点与论据总结", &[], "digest"),
            ("请结构化总结这篇报告的主要结论", &[], "digest"),
            ("Summarize the key takeaways with evidence", &[], "digest"),
            ("整理一下搜索到的这些资料", &["sip_research"], "digest"),
            ("画一个思维导图介绍恐龙", &[], "mermaid"),
            ("画一个 Transformer 架构流程图", &[], "mermaid"),
        ];
        for (q, tools, expected) in cases {
            let got = detect_structured_ui_intent(q, tools);
            assert!(
                got.contains(expected) && got.len() <= 2,
                "Positive sample {q:?} expected {expected:?} (max 2), got {got:?}"
            );
        }
    }

    #[test]
    fn compact_history_strips_sip_ui_source() {
        let msg = "先看结论。\n```sip-ui compare\ntitle: 两种阅读法\ncolumns: A | B\n---\naspect: 效率\ncells: 高 | 低\n---\naspect: 保持\ncells: 强 | 弱\n```\n你怎么看？";
        let compacted = compact_sip_ui_for_context(msg);
        assert!(compacted.contains("曾展示结构化卡片：两种阅读法"));
        assert!(!compacted.contains("cells: 高 | 低"));
        assert!(compacted.contains("先看结论。"));
        assert!(compacted.contains("你怎么看？"));
    }
}
