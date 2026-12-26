/**
 * [INPUT]: depends on sipApi and getSettingsWriteEpoch from "../api/client", unifiedSettings from "../store/appStore", ImageAspectRatio from "./imageArtifacts"
 * [OUTPUT]: exports QuickPromptScope, QuickPromptItem, QUICK_PROMPT_SCOPES, DEFAULT_QUICK_PROMPTS, SlashMenuItem, parseSlashMenuQuery, filterSlashMenuItems, readQuickPrompts, refreshQuickPromptsFromBackend, listQuickPromptCategories, filterQuickPrompts, expandSlashQuickPrompt, saveQuickPrompts, upsertQuickPrompt, deleteQuickPrompt, moveQuickPrompt, resetQuickPrompts
 * [POS]: Centralized Quick Prompts store with user-defined freeform categories (no forced presets), persisted inside subcast.quickPrompts and shared by QuickPromptsPopover, AiUnifiedComposer slash menu, and SettingsQuickPrompts
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { getSettingsWriteEpoch, sipApi } from "../api/client";
import { unifiedSettings } from "../store/appStore";
import type { ImageAspectRatio } from "./imageArtifacts";

export type QuickPromptScope = "all" | "article" | "media" | "book";

export interface QuickPromptItem {
  id: string;
  title: string;
  slash?: string;
  /** Optional user-defined category name (empty = uncategorized). */
  category?: string;
  scope: QuickPromptScope;
  body: string;
  builtin?: boolean;
}

export const QUICK_PROMPT_SCOPES: ReadonlyArray<{
  id: QuickPromptScope;
  label: string;
}> = [
  { id: "all", label: "全部场景" },
  { id: "article", label: "仅文章" },
  { id: "media", label: "仅音视频" },
  { id: "book", label: "仅电子书" },
];

export const DEFAULT_QUICK_PROMPTS: readonly QuickPromptItem[] = [
  {
    id: "builtin-feynman",
    title: "费曼大白话讲透",
    slash: "feynman",
    scope: "all",
    builtin: true,
    body: "请用费曼学习法，把当前内容最核心的原理用通俗大白话讲透：1）给出一个日常生活中的精准类比；2）用 3 步讲清底层机制，尽量不用术语；3）指出初学者最容易误解的 1 个关键点。",
  },
  {
    id: "builtin-outline",
    title: "一页纸核心骨架",
    slash: "outline",
    scope: "all",
    builtin: true,
    body: "请提炼当前内容的「一页纸核心骨架」：1）一句话核心主旨；2）3~5 条关键论证与支撑证据；3）明确区分哪些是「原文客观事实/数据」，哪些是「作者观点或推断」。",
  },
  {
    id: "builtin-redteam",
    title: "红队反方挑战",
    slash: "redteam",
    scope: "all",
    builtin: true,
    body: "请扮演最挑剔的领域专家（红队），用编号列表对当前内容的核心论点提出 3 个最有力的反方观点、现实反例或潜在逻辑漏洞，并评估作者是否给出了足够回应（不要用表格）。",
  },
  {
    id: "builtin-assumptions",
    title: "隐含前提与边界条件",
    slash: "assumptions",
    scope: "all",
    builtin: true,
    body: "请帮我挖出当前内容里「作者默认成立、但没有明说」的 3 个隐含前提或幸存者偏差，并说明：在什么边界条件或场景变化下，这套结论会失效？",
  },
  {
    id: "builtin-action",
    title: "3 条可落地行动",
    slash: "action",
    scope: "all",
    builtin: true,
    body: "请把当前内容转化为 3 条明天就能执行的微行动清单。每条按「触发场景 → 具体动作 → 预期反馈」写出，拒绝空泛口号。",
  },
  {
    id: "builtin-socratic",
    title: "苏格拉底深度追问",
    slash: "socratic",
    scope: "all",
    builtin: true,
    body: "不要直接给我答案。请扮演苏格拉底，基于当前内容向我提出 3 个层层递进、最能检验深度理解的启发式问题，并说明每个问题背后想帮我看清的盲点。",
  },
  {
    id: "builtin-quotes",
    title: "金句摘录与跨界类比",
    slash: "quote",
    scope: "all",
    builtin: true,
    body: "请挑选 3 句最值得长期收藏的核心原句或洞见，并为每句配一句精准的跨领域类比，帮助我把这条认知挂钩到已有知识网络中。",
  },
  {
    id: "builtin-sip-compare",
    title: "结构化对照辨析",
    slash: "compare",
    scope: "all",
    builtin: true,
    body: "请用 ```sip-ui compare 代码块（key: value 行式语法，记录间用 --- 分隔）把当前内容的核心观点、方案或正反面做多维对比：首段写 title 与 columns（管道分隔），每条写 aspect、cells（管道分隔）与 note。",
  },
  {
    id: "builtin-sip-recall",
    title: "出 3 道主动回忆自测",
    slash: "quiz",
    scope: "all",
    builtin: true,
    body: "请基于当前内容出 3 道检验深度理解的自测题，严格使用 ```sip-ui recall 代码块（mode: choice，记录间用 --- 分隔），每题包含 q、options（4 项用 | 分隔）、answer（0~3 索引）、hint（渐进提示）和 explain。",
  },
  {
    id: "builtin-sip-lexicon",
    title: "核心概念与术语卡片",
    slash: "lexicon",
    scope: "all",
    builtin: true,
    body: "请提炼当前内容最关键的 3~5 个概念或专业术语，严格使用 ```sip-ui lexicon 代码块（记录间用 --- 分隔），每项包含 term、pron（可选音标或领域）、meaning、quote（原文例句）和 nuance（易混辨析）。",
  },
  {
    id: "builtin-pele-diagram",
    title: "Pele 思维导图 / 流程图",
    slash: "diagram",
    scope: "all",
    builtin: true,
    body: "请使用标准 ```mermaid 代码块（Sip 内置 obsidianmd/pele 渲染引擎）把当前内容画成清晰的思维导图（mindmap + root((中心主题)) 缩进语法）或流程图（flowchart TD），严禁用 ASCII 字符树替代。",
  },
  {
    id: "builtin-diagram",
    title: "画成核心逻辑信息图",
    slash: "diagram",
    scope: "all",
    builtin: true,
    body: "/画图 请将当前内容的核心逻辑、关键数据与反直觉结论提炼成一张高审美中文信息图（Infographic），突出视觉层级、数据锚点与留白构图，避免大段文字堆砌。",
  },
  {
    id: "builtin-infographic-svg",
    title: "生成矢量信息图",
    slash: "infographic",
    scope: "all",
    builtin: true,
    body: "请将当前内容的核心结构提炼为一张高信息密度的 AntV Infographic 矢量信息图，直接输出一个 ```infographic 代码块（不加多余解释）。规则：第一行从 `infographic list-row-simple-horizontal-arrow`、`infographic sequence-timeline-simple`、`infographic compare-binary-horizontal-simple-fold`、`infographic list-grid-badge-card` 中按内容结构择一；紧跟 `data`、`title`（≤10字）、`desc`（≤20字）及 `items`（3~5 项，每项包含简短 `label` ≤8字 和 `desc` ≤18字）。",
  },
  {
    id: "builtin-quiz",
    title: "3 题核心自测",
    slash: "quiz",
    scope: "all",
    builtin: true,
    body: "请基于当前内容的核心概念，出 3 道检验真正理解的选择或简答自测题（由浅入深，避免死记硬背的细节题）。先只列出题目与选项，把参考答案和简短解析折叠或放在最底部「参考答案」区，方便我先自己思考。",
  },
  {
    id: "builtin-share-post",
    title: "提炼为分享短文",
    slash: "post",
    scope: "all",
    builtin: true,
    body: "请把当前内容最有启发的一个洞见，改写成一篇适合发 X / 即刻 / 朋友圈的 250~350 字高密度分享短文：用反直觉或具象场景开头，中段讲透核心逻辑，结尾留一个值得讨论的启发句。",
  },
];

// Legacy hardcoded category IDs from earlier builds are ignored unless user explicitly creates Chinese/custom labels
const LEGACY_INTERNAL_CATEGORIES = new Set(["understand", "critical", "action", "visual"]);

function sanitizeItem(raw: unknown): QuickPromptItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim() : "";
  const title = typeof r.title === "string" ? r.title.trim() : "";
  const body =
    typeof r.body === "string"
      ? r.body.trim()
      : typeof r.prompt === "string"
        ? r.prompt.trim()
        : "";
  if (!id || !title || !body) return null;
  const rawCat = typeof r.category === "string" ? r.category.trim() : "";
  const category = rawCat && !LEGACY_INTERNAL_CATEGORIES.has(rawCat) ? rawCat : undefined;
  const sc = r.scope;
  const scope: QuickPromptScope =
    sc === "all" || sc === "article" || sc === "media" || sc === "book" ? sc : "all";
  const slash =
    typeof r.slash === "string" && r.slash.trim()
      ? r.slash.trim().replace(/^\/+/, "").toLowerCase()
      : undefined;
  return {
    id,
    title,
    slash,
    category,
    scope,
    body,
    builtin: Boolean(r.builtin),
  };
}

/** Read current quick prompts from unified settings (falls back to curated defaults). */
export function readQuickPrompts(): QuickPromptItem[] {
  const sub = (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>;
  const raw = sub.quickPrompts;
  if (Array.isArray(raw)) {
    return raw.map(sanitizeItem).filter((x): x is QuickPromptItem => x !== null);
  }
  return DEFAULT_QUICK_PROMPTS.map((x) => ({ ...x }));
}

/** Pull latest quick prompts from backend so edits made in Chrome extension appear immediately. */
export async function refreshQuickPromptsFromBackend(): Promise<void> {
  const epoch = getSettingsWriteEpoch();
  try {
    const fresh = await sipApi.getSettings();
    if (epoch !== getSettingsWriteEpoch()) return;
    const remoteRaw = (fresh.subcast as Record<string, unknown> | undefined)?.quickPrompts ?? null;
    const cur = unifiedSettings();
    if (!cur) return;
    const curRaw = (cur.subcast as Record<string, unknown> | undefined)?.quickPrompts ?? null;
    if (JSON.stringify(remoteRaw) === JSON.stringify(curRaw)) return;
    const nextSubcast = { ...(cur.subcast ?? {}) } as Record<string, unknown>;
    if (Array.isArray(remoteRaw)) {
      nextSubcast.quickPrompts = remoteRaw;
    } else {
      delete nextSubcast.quickPrompts;
    }
    unifiedSettings.set({ ...cur, subcast: nextSubcast });
  } catch {
    // Ignore transient refresh failures silently
  }
}

/** Collect unique user-defined categories actually used in the current list. */
export function listQuickPromptCategories(items: readonly QuickPromptItem[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const it of items) {
    const c = it.category?.trim();
    if (c && !seen.has(c)) {
      seen.add(c);
      out.push(c);
    }
  }
  return out;
}

export function filterQuickPrompts(
  items: readonly QuickPromptItem[],
  opts: { scope?: QuickPromptScope; category?: string; query?: string }
): QuickPromptItem[] {
  const scope = opts.scope ?? "all";
  const cat = (opts.category ?? "").trim();
  const q = (opts.query ?? "").trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  return items.filter((item) => {
    if (scope !== "all" && item.scope !== "all" && item.scope !== scope) return false;
    if (cat && cat !== "all" && (item.category ?? "") !== cat) return false;
    if (tokens.length === 0) return true;
    const hay = `${item.title} ${item.slash ?? ""} ${item.category ?? ""} ${item.body}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

/**
 * If user typed `/slash` or `/slash extra note`, expand it into the matching quick prompt body.
 * Leaves built-in `/画图` `/draw` commands untouched.
 */
export function expandSlashQuickPrompt(raw: string, scope: QuickPromptScope = "all"): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return null;
  const m = trimmed.match(/^\/([a-zA-Z0-9_\u4e00-\u9fff-]+)(?:\s+([\s\S]+))?$/);
  if (!m) return null;
  const cmd = (m[1] ?? "").toLowerCase();
  if (["画图", "生图", "配图", "图解", "draw", "image", "img"].includes(cmd)) return null;
  const extra = (m[2] ?? "").trim();
  const list = filterQuickPrompts(readQuickPrompts(), { scope });
  const hit = list.find(
    (p) => p.slash?.toLowerCase() === cmd || p.title.toLowerCase() === cmd
  );
  if (!hit) return null;
  return extra ? `${hit.body}\n\n补充要求：${extra}` : hit.body;
}

export async function saveQuickPrompts(items: QuickPromptItem[]): Promise<QuickPromptItem[]> {
  const u = unifiedSettings();
  if (!u) return items;
  const clean = items.map(sanitizeItem).filter((x): x is QuickPromptItem => x !== null).slice(0, 60);
  const saved = await sipApi.saveSettings({
    subcast: {
      ...u.subcast,
      quickPrompts: clean,
    },
  });
  unifiedSettings.set(saved);
  return clean;
}

export async function upsertQuickPrompt(
  draft: Omit<QuickPromptItem, "id"> & { id?: string }
): Promise<QuickPromptItem[]> {
  const cur = readQuickPrompts();
  const id = draft.id?.trim() || `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const nextItem: QuickPromptItem = {
    id,
    title: draft.title.trim(),
    slash: draft.slash?.trim().replace(/^\/+/, "").toLowerCase() || undefined,
    category: draft.category?.trim() || undefined,
    scope: draft.scope,
    body: draft.body.trim(),
    builtin: Boolean(draft.builtin),
  };
  const exists = cur.some((x) => x.id === id);
  const next = exists ? cur.map((x) => (x.id === id ? nextItem : x)) : [nextItem, ...cur];
  return saveQuickPrompts(next);
}

export async function deleteQuickPrompt(id: string): Promise<QuickPromptItem[]> {
  const next = readQuickPrompts().filter((x) => x.id !== id);
  return saveQuickPrompts(next);
}

export async function moveQuickPrompt(id: string, delta: -1 | 1): Promise<QuickPromptItem[]> {
  const cur = [...readQuickPrompts()];
  const idx = cur.findIndex((x) => x.id === id);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= cur.length) return cur;
  const [item] = cur.splice(idx, 1);
  cur.splice(target, 0, item!);
  return saveQuickPrompts(cur);
}

export async function resetQuickPrompts(): Promise<QuickPromptItem[]> {
  return saveQuickPrompts(DEFAULT_QUICK_PROMPTS.map((x) => ({ ...x })));
}

// ── Inline `/` Slash Command Menu (Notion / Cursor / Linear style) ───────────

export type SlashMenuItem =
  | {
      kind: "mode";
      id: string;
      slash: string;
      title: string;
      description: string;
      mode: "draw" | "video";
      ratio?: ImageAspectRatio;
      keywords: string;
    }
  | {
      kind: "action";
      id: string;
      slash: string;
      title: string;
      description: string;
      action: "multi_select_notes" | "find_in_chat";
      keywords: string;
    }
  | {
      kind: "prompt";
      id: string;
      slash?: string;
      title: string;
      description: string;
      category?: string;
      body: string;
    };

/**
 * Trigger slash menu ONLY when the input starts at index 0 with `/` and has no whitespace yet.
 * Returns the filter query (empty string right after typing `/`), or `null` when menu should stay closed.
 */
export function parseSlashMenuQuery(raw: string): string | null {
  if (!raw.startsWith("/")) return null;
  const m = raw.match(/^\/([^\s]*)$/);
  return m ? (m[1] ?? "") : null;
}

function isFuzzySubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) ni++;
  }
  return ni === needle.length;
}

function scoreSlashMatch(q: string, slash: string, title: string, extra: string): number {
  if (!q) return 10;
  const sl = slash.toLowerCase();
  const ti = title.toLowerCase();
  const ex = extra.toLowerCase();
  if (sl === q) return 100;
  if (sl.startsWith(q)) return 90;
  if (ti.startsWith(q)) return 85;
  if (sl.includes(q)) return 75;
  if (ti.includes(q)) return 70;
  if (ex.includes(q)) return 55;
  if (isFuzzySubsequence(q, sl) || isFuzzySubsequence(q, ti)) return 40;
  return 0;
}

const BUILTIN_MODE_SLASH_ITEMS: readonly Extract<SlashMenuItem, { kind: "mode" }>[] = [
  {
    kind: "mode",
    id: "mode-draw",
    slash: "画图",
    title: "画图模式",
    description: "切入生图模式，自由选择 5 档宽高比与视觉风格",
    mode: "draw",
    keywords: "draw image img 生图 配图 图解 画一张",
  },
  {
    kind: "mode",
    id: "mode-draw-34",
    slash: "小红书",
    title: "画图 · 3:4 小红书",
    description: "切入画图模式并锁定 3:4 竖版图文流比例",
    mode: "draw",
    ratio: "3:4",
    keywords: "xhs 3:4 竖图 竖卡 小红书",
  },
  {
    kind: "mode",
    id: "mode-draw-169",
    slash: "横图",
    title: "画图 · 16:9 横屏",
    description: "切入画图模式并锁定 16:9 公众号封面 / B站宽屏比例",
    mode: "draw",
    ratio: "16:9",
    keywords: "16:9 横屏 宽屏 封面 公众号 youtube bilibili landscape",
  },
  {
    kind: "mode",
    id: "mode-draw-916",
    slash: "竖屏",
    title: "画图 · 9:16 竖屏",
    description: "切入画图模式并锁定 9:16 抖音 / 视频号 / 手机壁纸比例",
    mode: "draw",
    ratio: "9:16",
    keywords: "9:16 抖音 视频号 竖屏 壁纸 portrait reels",
  },
  {
    kind: "mode",
    id: "mode-video",
    slash: "视频",
    title: "讲解视频模式 (MP4)",
    description: "打开画幅、时长与双语字幕配置，生成知识讲解短视频",
    mode: "video",
    keywords: "video mp4 短视频 讲解视频 制片",
  },
];

const BUILTIN_ACTION_SLASH_ITEMS: readonly Extract<SlashMenuItem, { kind: "action" }>[] = [
  {
    kind: "action",
    id: "action-save-notes",
    slash: "笔记",
    title: "多选对话存为笔记",
    description: "进入多选模式，自由勾选提问与回答合并或 AI 提炼存为笔记",
    action: "multi_select_notes",
    keywords: "note notes save 存笔记 整理笔记 合并 多选 转为笔记",
  },
  {
    kind: "action",
    id: "action-find-chat",
    slash: "搜索",
    title: "搜索当前对话",
    description: "在当前 AI 对话记录中快速查找并跳转关键词（⌘⇧F）",
    action: "find_in_chat",
    keywords: "find search grep 查找 搜索 定位 检索",
  },
];

export function filterSlashMenuItems(
  query: string,
  opts: {
    scope?: QuickPromptScope;
    hasVideoMode?: boolean;
    hideDrawModes?: boolean;
    hideVideoModes?: boolean;
    hasTurns?: boolean;
    itemsOverride?: readonly QuickPromptItem[];
  } = {}
): SlashMenuItem[] {
  const q = query.trim().toLowerCase();
  const modeCandidates = BUILTIN_MODE_SLASH_ITEMS.filter(
    (m) =>
      (m.mode !== "video" || (opts.hasVideoMode !== false && !opts.hideVideoModes)) &&
      (m.mode !== "draw" || !opts.hideDrawModes)
  );
  const actionCandidates = opts.hasTurns ? BUILTIN_ACTION_SLASH_ITEMS : [];

  const prompts = filterQuickPrompts(opts.itemsOverride ?? readQuickPrompts(), {
    scope: opts.scope ?? "all",
  });

  const scoredModes: Array<{ item: SlashMenuItem; score: number }> = [];
  for (const m of modeCandidates) {
    const score = scoreSlashMatch(q, m.slash, m.title, `${m.description} ${m.keywords}`);
    if (score > 0) scoredModes.push({ item: m, score });
  }

  const scoredActions: Array<{ item: SlashMenuItem; score: number }> = [];
  for (const a of actionCandidates) {
    const score = scoreSlashMatch(q, a.slash, a.title, `${a.description} ${a.keywords}`);
    if (score > 0) scoredActions.push({ item: a, score });
  }

  const scoredPrompts: Array<{ item: SlashMenuItem; score: number }> = [];
  for (const p of prompts) {
    const score = scoreSlashMatch(
      q,
      p.slash ?? "",
      p.title,
      `${p.category ?? ""} ${p.body}`
    );
    if (score > 0) {
      scoredPrompts.push({
        item: {
          kind: "prompt",
          id: p.id,
          slash: p.slash,
          title: p.title,
          description: p.body.replace(/\s+/g, " ").trim(),
          category: p.category,
          body: p.body,
        },
        score,
      });
    }
  }

  if (q) {
    scoredActions.sort((a, b) => b.score - a.score);
    scoredModes.sort((a, b) => b.score - a.score);
    scoredPrompts.sort((a, b) => b.score - a.score);
  }

  return [
    ...scoredActions.map((x) => x.item),
    ...scoredModes.map((x) => x.item),
    ...scoredPrompts.map((x) => x.item),
  ];
}
