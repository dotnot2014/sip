/**
 * [INPUT]: 用户的阅读记忆 Markdown、引导表单与候选文本。
 * [OUTPUT]: 生成伴读提示与记忆模板。表单回读和主题评分共用分段。compileMemoryScorer 复用一份记忆的词表。
 * [POS]: 供设置、伴读和随机漫步共用。分段规则与原生 reading_preferences 保持一致。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface AiMemoryPresetOption {
  id: string;
  label: string;
  rule: string;
  keywords: string[];
}

export interface GuidedAiMemoryDraft {
  topics: string[];
  avoidTopics: string[];
  replyStyleIds: string[];
  languagePrefIds: string[];
  extraNote: string;
}

export const AI_MEMORY_TOPIC_PRESETS: readonly string[] = [
  "AI 产品与工程",
  "独立开发与出海",
  "软件架构与系统设计",
  "商业本质与战略",
  "认知心理学与决策",
  "产品设计与审美",
  "开源生态与工具",
  "科技史与人物传记",
  "投资与宏观经济",
  "英语精读与写作",
  "科学前沿",
  "人文社科与哲学",
];

export const AI_MEMORY_AVOID_PRESETS: readonly string[] = [
  "标题党与情绪宣泄",
  "纯营销软文",
  "低信息密度水文",
  "过度金融投机与喊单",
  "无依据的焦虑贩卖",
];

export const AI_MEMORY_STYLE_PRESETS: readonly AiMemoryPresetOption[] = [
  {
    id: "conclusion-first",
    label: "先给结论 + 反例",
    rule: "直接讲结论，先给核心洞察，再展开依据与反例",
    keywords: ["先给结论", "直接讲结论", "核心洞察", "反例"],
  },
  {
    id: "source-grounded",
    label: "结合原文溯源",
    rule: "少用空洞套话，尽量结合原文具体段落或时间戳说明",
    keywords: ["原文", "时间戳", "段落", "溯源", "空洞套话"],
  },
  {
    id: "plain-analogy",
    label: "通俗类比拆解",
    rule: "遇到复杂概念用生活类比讲透，不堆砌黑话",
    keywords: ["类比", "通俗", "讲透", "黑话"],
  },
  {
    id: "socratic",
    label: "苏格拉底式追问",
    rule: "回答结尾给 1–2 个能启发独立思考的延伸追问",
    keywords: ["苏格拉底", "追问", "延伸思考"],
  },
  {
    id: "concise-bullets",
    label: "极简要点速览",
    rule: "结构化分点表达，控制篇幅，不重复铺垫",
    keywords: ["分点", "极简", "控制篇幅", "精炼"],
  },
  {
    id: "critical-lens",
    label: "批判性审视",
    rule: "主动指出作者的隐含前提、盲区或可能的反驳视角",
    keywords: ["批判", "隐含前提", "盲区", "反驳"],
  },
];

export const AI_MEMORY_LANGUAGE_PRESETS: readonly AiMemoryPresetOption[] = [
  {
    id: "keep-tech-terms",
    label: "保留英文技术原词",
    rule: "保留常见技术术语英文原词（如 Agent、RAG、Eval、Latency）",
    keywords: ["保留", "英文原词", "技术术语", "Agent"],
  },
  {
    id: "idiomatic-zh",
    label: "长难句附地道意译",
    rule: "解释英文长难句时附带自然中文意译与地道用法",
    keywords: ["长难句", "地道", "意译"],
  },
  {
    id: "bilingual-compare",
    label: "重要观点双语对照",
    rule: "关键论断与金句优先保留英文原句并附精炼中文对照",
    keywords: ["双语对照", "英文原句", "对照"],
  },
  {
    id: "vocab-examples",
    label: "生词附语境例句",
    rule: "解释生词时补充 1 句贴合当下语境的地道例句与常见搭配",
    keywords: ["生词", "例句", "搭配"],
  },
];

export const DEFAULT_AI_MEMORY_TEMPLATE = `# 我的阅读与伴读记忆（MEMORY.md）
<!-- 同时驱动「为你推荐」「随机漫步」偏好加权，以及 AI 伴读追问风格 -->

## 关注领域
- AI 产品与工程实践、独立开发、认知与商业本质

## 不想看 / 降权方向
- 标题党情绪宣泄、纯营销软文、低信息密度水文

## 伴读与回答风格
- 直接讲结论，先给核心洞察，再展开依据与反例
- 少用空洞套话，尽量结合原文具体段落或时间戳说明

## 翻译与生词偏好
- 保留常见技术术语英文原词（如 Agent、RAG、Eval、Latency）
- 解释英文长难句时附带自然中文意译与地道用法
`;

/**
 * Formats non-empty user Markdown memory into a concise context block for AI companion prompts.
 */
export function formatAiMemoryPrefix(rawMemory?: string | null): string {
  const clean = (rawMemory ?? "").trim();
  if (!clean) return "";
  return `[用户阅读记忆 MEMORY.md]\n${clean}\n[以上为长期偏好，回答时自然遵循，无需复述]\n\n`;
}

type MemorySection = "pos" | "neg" | "style" | "lang";

function sectionFor(heading: string, parent: MemorySection): MemorySection {
  const title = heading.replace(/^#+|#+$/g, "").trim().toLowerCase();
  if (/阅读与伴读记忆|閱讀與伴讀記憶/.test(title)) return "pos";
  if (/不想看|不感兴趣|不感興趣|少看|降权|降權|排除|屏蔽|避开|避開|不关注|不關注|avoid|exclude|mute|not interested|show less|see less|read less|less of|見たくない|興味なし|興味がない|読みたくない|減らしたい|少なく表示/.test(title)) return "neg";
  if (/翻译|翻譯|生词|生詞|语言偏好|語言偏好|术语偏好|術語偏好|vocab|translat|翻訳|語彙/.test(title)) return "lang";
  if (/^(风格|風格)$|回答风格|回答風格|写作风格|寫作風格|回复风格|回覆風格|伴读|伴讀|口吻|\b(style|tone)\b|回答形式|スタイル|口調/.test(title)) return "style";
  if (/关注领域|關注領域|多看|感兴趣|感興趣|兴趣领域|興趣領域|interest|show more|see more|read more|more of|興味のある|興味がある|もっと見たい|もっと読みたい/.test(title)) return "pos";
  return parent;
}

function memorySections(markdown: string) {
  const sections: Record<MemorySection, string[]> = { pos: [], neg: [], style: [], lang: [] };
  const path: MemorySection[] = ["pos"];
  const body = markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, comment => comment.includes("\n") ? "\n" : " ");
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line || line === "- 暂未限定细分领域，优先高质量深度内容") continue;
    const level = /^#+/.exec(line)?.[0].length ?? 0;
    if (level && level <= 6) {
      // 同级标题回到父级，跳级标题继承最近祖先。
      while (path.length < level) path.push(path[path.length - 1]);
      path.length = level;
      path.push(sectionFor(line, path[level - 1]));
    } else {
      sections[path[path.length - 1]].push(line);
    }
  }
  return sections;
}

function extractMemoryTokens(text: string) {
  const out = new Set(text.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []);
  for (const run of text.match(/[\u3040-\u30ff\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  return out;
}

// 记忆只分词一次。每个候选仅遍历自己的词，英文按整词匹配。
export function compileMemoryScorer(rawMemory?: string | null) {
  if (!rawMemory?.trim()) return;
  const { pos, neg } = memorySections(rawMemory);
  const interests = extractMemoryTokens(pos.join(" "));
  const avoided = extractMemoryTokens(neg.join(" "));
  if (!interests.size && !avoided.size) return;
  return (text: string) => {
    let score = 0;
    for (const token of extractMemoryTokens(text)) {
      if (interests.has(token)) score++;
      if (avoided.has(token)) score -= 2;
    }
    return score;
  };
}

export function scoreTextByMemory(text: string, rawMemory?: string | null): number {
  return compileMemoryScorer(rawMemory)?.(text) ?? 0;
}

function splitListTokens(lines: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of lines) {
    const stripped = raw.replace(/^[-*•\d.)\s]+/, "").trim();
    if (!stripped) continue;
    const parts = stripped
      .split(/[、,，/；;|]+/)
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && p.length <= 28);
    for (const part of parts) {
      const key = part.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(part);
      }
    }
  }
  return out;
}

/**
 * Best-effort reverse parser: seeds guided-mode chips from an existing MEMORY.md
 * so users who already edited Markdown see their preferences reflected immediately.
 */
export function parseMemoryToGuidedDraft(rawMemory?: string | null): GuidedAiMemoryDraft {
  const md = (rawMemory ?? "").trim();
  if (!md) {
    return {
      topics: [],
      avoidTopics: [],
      replyStyleIds: ["conclusion-first", "source-grounded"],
      languagePrefIds: ["keep-tech-terms"],
      extraNote: "",
    };
  }

  const { pos: posLines, neg: negLines, style: styleLines, lang: langLines } = memorySections(md);
  const styleBlob = styleLines.join(" ").toLowerCase();
  const langBlob = langLines.join(" ").toLowerCase();

  const replyStyleIds = AI_MEMORY_STYLE_PRESETS.filter((opt) =>
    opt.keywords.some((kw) => styleBlob.includes(kw.toLowerCase())),
  ).map((opt) => opt.id);

  const languagePrefIds = AI_MEMORY_LANGUAGE_PRESETS.filter((opt) =>
    opt.keywords.some((kw) => langBlob.includes(kw.toLowerCase())),
  ).map((opt) => opt.id);

  return {
    topics: splitListTokens(posLines).slice(0, 12),
    avoidTopics: splitListTokens(negLines).slice(0, 8),
    replyStyleIds,
    languagePrefIds,
    extraNote: "",
  };
}

export function resolveGuidedStyleRules(ids: string[]): string[] {
  return AI_MEMORY_STYLE_PRESETS.filter((o) => ids.includes(o.id)).map((o) => o.rule);
}

export function resolveGuidedLanguageRules(ids: string[]): string[] {
  return AI_MEMORY_LANGUAGE_PRESETS.filter((o) => ids.includes(o.id)).map((o) => o.rule);
}

/**
 * Deterministic local builder producing a clean, recommender-compatible MEMORY.md
 * from guided selections (used for instant save or keyless fallback).
 */
export function buildLocalMemoryMarkdown(draft: GuidedAiMemoryDraft): string {
  const topics = draft.topics.map((s) => s.trim()).filter(Boolean);
  const avoid = draft.avoidTopics.map((s) => s.trim()).filter(Boolean);
  const styles = resolveGuidedStyleRules(draft.replyStyleIds);
  const langs = resolveGuidedLanguageRules(draft.languagePrefIds);
  const extra = draft.extraNote.trim();

  if (
    topics.length === 0 &&
    avoid.length === 0 &&
    styles.length === 0 &&
    langs.length === 0 &&
    !extra
  ) {
    return "";
  }

  const lines: string[] = [
    "# 我的阅读与伴读记忆（MEMORY.md）",
    "<!-- 同时驱动「为你推荐」「随机漫步」偏好加权，以及 AI 伴读追问风格 -->",
    "",
  ];

  lines.push("## 关注领域");
  if (topics.length > 0) {
    lines.push(`- ${topics.join("、")}`);
  } else {
    lines.push("- 暂未限定细分领域，优先高质量深度内容");
  }
  lines.push("");

  if (avoid.length > 0) {
    lines.push("## 不想看 / 降权方向");
    lines.push(`- ${avoid.join("、")}`);
    lines.push("");
  }

  lines.push("## 伴读与回答风格");
  if (styles.length > 0) {
    for (const r of styles) lines.push(`- ${r}`);
  } else {
    lines.push("- 直接讲结论，先给核心洞察，再展开依据与反例");
  }
  if (extra) {
    lines.push(`- 补充要求：${extra}`);
  }
  lines.push("");

  if (langs.length > 0) {
    lines.push("## 翻译与生词偏好");
    for (const r of langs) lines.push(`- ${r}`);
    lines.push("");
  }

  return `${lines.join("\n").trim()}\n`;
}
