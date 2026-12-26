/**
 * [INPUT]: browser/chrome storage.local 与 QuickPromptItem 类型定义。
 * [OUTPUT]: 与 Sip 桌面端一致的默认快捷提示词、清洗/分类/斜杠模糊检索/展开/离线合并与本地存储订阅工具。
 * [POS]: 侧栏伴读 `/` 菜单、设置页「快捷提示词」与后台同步路由共用的数据源与纯逻辑层。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { QuickPromptItem, QuickPromptScope } from "./types.ts";

export const QUICK_PROMPTS_STORAGE_KEY = "sip_ext_quick_prompts_v1";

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

const LEGACY_INTERNAL_CATEGORIES = new Set(["understand", "critical", "action", "visual"]);
const MAX_QUICK_PROMPTS = 60;

export interface LocalQuickPromptsStore {
  items: QuickPromptItem[];
  dirty: boolean;
  hasStored: boolean;
  updatedAt: number;
}

export function sanitizeQuickPrompt(raw: unknown): QuickPromptItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim().slice(0, 96) : "";
  const title = typeof r.title === "string" ? r.title.trim().slice(0, 120) : "";
  const body = (
    typeof r.body === "string"
      ? r.body
      : typeof r.prompt === "string"
        ? r.prompt
        : ""
  )
    .trim()
    .slice(0, 8000);
  if (!id || !title || !body) return null;
  const rawCat = typeof r.category === "string" ? r.category.trim().slice(0, 40) : "";
  const category = rawCat && !LEGACY_INTERNAL_CATEGORIES.has(rawCat) ? rawCat : undefined;
  const sc = r.scope;
  const scope: QuickPromptScope =
    sc === "all" || sc === "article" || sc === "media" || sc === "book" ? sc : "all";
  const slashClean =
    typeof r.slash === "string"
      ? r.slash.trim().replace(/^\/+/, "").toLowerCase().slice(0, 40)
      : "";
  const slash = slashClean || undefined;
  const item: QuickPromptItem = {
    id,
    title,
    ...(slash ? { slash } : {}),
    ...(category ? { category } : {}),
    scope,
    body,
    builtin: Boolean(r.builtin),
  };
  return item;
}

export function sanitizeQuickPrompts(raw: unknown): QuickPromptItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: QuickPromptItem[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_QUICK_PROMPTS) break;
    const item = sanitizeQuickPrompt(entry);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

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
  opts: { scope?: QuickPromptScope; category?: string; query?: string } = {},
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

export function parseSlashQuery(raw: string): string | null {
  if (!raw.startsWith("/")) return null;
  const m = raw.match(/^\/([^\s]*)$/);
  return m ? (m[1] ?? "") : null;
}

function isFuzzySubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi += 1) {
    if (haystack[hi] === needle[ni]) ni += 1;
  }
  return ni === needle.length;
}

export function scoreSlashPrompt(query: string, item: QuickPromptItem): number {
  const q = query.trim().toLowerCase();
  if (!q) return 10;
  const sl = (item.slash ?? "").toLowerCase();
  const ti = item.title.toLowerCase();
  const ex = `${item.category ?? ""} ${item.body}`.toLowerCase();
  if (sl === q) return 100;
  if (sl.startsWith(q)) return 90;
  if (ti.startsWith(q)) return 85;
  if (sl.includes(q)) return 75;
  if (ti.includes(q)) return 70;
  if (ex.includes(q)) return 55;
  if (isFuzzySubsequence(q, sl) || isFuzzySubsequence(q, ti)) return 40;
  return 0;
}

export function filterSlashQuickPrompts(
  items: readonly QuickPromptItem[],
  query: string,
  opts: { scope?: QuickPromptScope; category?: string } = {},
): QuickPromptItem[] {
  const base = filterQuickPrompts(items, { scope: opts.scope, category: opts.category });
  const q = query.trim().toLowerCase();
  if (!q) return base;
  return base
    .map((item, idx) => ({ item, idx, score: scoreSlashPrompt(q, item) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map((x) => x.item);
}

export function expandSlashQuickPrompt(
  raw: string,
  items: readonly QuickPromptItem[],
): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return null;
  const m = trimmed.match(/^\/([a-zA-Z0-9_\u4e00-\u9fff-]+)(?:\s+([\s\S]+))?$/);
  if (!m) return null;
  const cmd = (m[1] ?? "").toLowerCase();
  if (["画图", "生图", "配图", "图解", "draw", "image", "img"].includes(cmd)) return null;
  const extra = (m[2] ?? "").trim();
  const hit = items.find(
    (p) => p.slash?.toLowerCase() === cmd || p.title.toLowerCase() === cmd,
  );
  if (!hit) return null;
  return extra ? `${hit.body}\n\n补充要求：${extra}` : hit.body;
}

export function upsertQuickPromptInList(
  items: readonly QuickPromptItem[],
  draft: Omit<QuickPromptItem, "id"> & { id?: string },
): QuickPromptItem[] {
  const id = draft.id?.trim() || `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const nextItem = sanitizeQuickPrompt({ ...draft, id });
  if (!nextItem) return sanitizeQuickPrompts(items);
  const exists = items.some((x) => x.id === id);
  const next = exists ? items.map((x) => (x.id === id ? nextItem : x)) : [nextItem, ...items];
  return sanitizeQuickPrompts(next);
}

export function deleteQuickPromptFromList(
  items: readonly QuickPromptItem[],
  id: string,
): QuickPromptItem[] {
  return items.filter((x) => x.id !== id);
}

export function moveQuickPromptInList(
  items: readonly QuickPromptItem[],
  id: string,
  delta: -1 | 1,
): QuickPromptItem[] {
  const cur = [...items];
  const idx = cur.findIndex((x) => x.id === id);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= cur.length) return cur;
  const [item] = cur.splice(idx, 1);
  cur.splice(target, 0, item);
  return cur;
}

/**
 * Merge offline local edits/additions back onto remote prompts from Sip.
 * Local items override matching IDs in remote; new local IDs are prepended;
 * untouched remote items remain intact.
 */
export function mergeOfflineQuickPrompts(
  localItems: readonly QuickPromptItem[],
  remoteItems: readonly QuickPromptItem[],
): QuickPromptItem[] {
  const cleanLocal = sanitizeQuickPrompts(localItems);
  const cleanRemote = sanitizeQuickPrompts(remoteItems);
  const localById = new Map(cleanLocal.map((item) => [item.id, item]));
  const remoteIds = new Set(cleanRemote.map((item) => item.id));
  const addedLocal = cleanLocal.filter((item) => !remoteIds.has(item.id));
  const mergedRemote = cleanRemote.map((item) => localById.get(item.id) ?? item);
  return sanitizeQuickPrompts([...addedLocal, ...mergedRemote]);
}

type BrowserStorageArea = {
  get: (keys: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

function getStorageArea(): BrowserStorageArea | null {
  const g = globalThis as {
    browser?: { storage?: { local?: BrowserStorageArea } };
    chrome?: { storage?: { local?: BrowserStorageArea } };
  };
  return g.browser?.storage?.local ?? g.chrome?.storage?.local ?? null;
}

export async function loadLocalQuickPromptsStore(): Promise<LocalQuickPromptsStore> {
  const area = getStorageArea();
  if (!area) {
    return {
      items: DEFAULT_QUICK_PROMPTS.map((x) => ({ ...x })),
      dirty: false,
      hasStored: false,
      updatedAt: 0,
    };
  }
  try {
    const raw = await area.get(QUICK_PROMPTS_STORAGE_KEY);
    const saved = raw?.[QUICK_PROMPTS_STORAGE_KEY] as Record<string, unknown> | undefined;
    if (!saved || typeof saved !== "object" || !Array.isArray(saved.items)) {
      return {
        items: DEFAULT_QUICK_PROMPTS.map((x) => ({ ...x })),
        dirty: false,
        hasStored: false,
        updatedAt: 0,
      };
    }
    return {
      items: sanitizeQuickPrompts(saved.items),
      dirty: saved.dirty === true,
      hasStored: true,
      updatedAt: typeof saved.updatedAt === "number" ? saved.updatedAt : 0,
    };
  } catch {
    return {
      items: DEFAULT_QUICK_PROMPTS.map((x) => ({ ...x })),
      dirty: false,
      hasStored: false,
      updatedAt: 0,
    };
  }
}

export async function saveLocalQuickPromptsStore(
  items: readonly QuickPromptItem[],
  dirty: boolean,
): Promise<QuickPromptItem[]> {
  const clean = sanitizeQuickPrompts(items);
  const area = getStorageArea();
  if (!area) return clean;
  try {
    await area.set({
      [QUICK_PROMPTS_STORAGE_KEY]: {
        items: clean,
        dirty,
        updatedAt: Date.now(),
      },
    });
  } catch {
    // Ignore storage write failures in restricted contexts
  }
  return clean;
}

export function watchQuickPrompts(accept: (items: QuickPromptItem[]) => void): () => void {
  type Changes = Record<string, { newValue?: { items?: unknown } }>;
  const listener = (changes: Changes, area: string) => {
    if (area !== "local" || !changes[QUICK_PROMPTS_STORAGE_KEY]) return;
    const rawItems = changes[QUICK_PROMPTS_STORAGE_KEY].newValue?.items;
    if (Array.isArray(rawItems)) {
      accept(sanitizeQuickPrompts(rawItems));
    }
  };
  type Api = {
    storage?: {
      onChanged?: {
        addListener: (fn: typeof listener) => void;
        removeListener: (fn: typeof listener) => void;
      };
    };
  };
  const g = globalThis as { browser?: Api; chrome?: Api };
  const event = g.browser?.storage?.onChanged ?? g.chrome?.storage?.onChanged;
  event?.addListener(listener);
  return () => event?.removeListener(listener);
}
