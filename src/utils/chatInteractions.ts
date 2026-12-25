/**
 * [INPUT]: depends on signal and Storage from "nsh" for reactive queue and cross-restart recovery state; pure helpers have zero external dependencies
 * [OUTPUT]: exports QueuedChatPrompt, createChatQueueState, formatQuotedFollowUp, clampQuotePreview, ChatFindMatch, findChatMatches, createChatDraftStore, buildInterruptedReplyMarkdown, CONTINUE_GENERATION_PROMPT, isInterruptedReply, stripHiddenPromptCharacters, formatCleanCopyText, LONG_PASTE_CHAR_THRESHOLD, LONG_PASTE_LINE_THRESHOLD, PastedTextBlock, shouldFoldPastedText, createPastedTextBlock, composeFinalPrompt, ChatContextUsage, estimateTokens, resolveModelContextLimit, estimateChatContextUsage, buildMultiSelectPosterDraft, createPromptHistoryNav, markChatInFlight, clearChatInFlight, getInterruptedRecovery, dismissInterruptedRecovery
 * [POS]: Shared conversational UX state & pure helpers reused across ArticleReader, MediaCompanionPanel, and BookReaderInspector
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Storage } from "nsh";

export interface QueuedChatPrompt {
  id: string;
  text: string;
  quote?: string;
  createdAt: number;
}

export interface ChatQueueController {
  items: () => QueuedChatPrompt[];
  paused: () => boolean;
  enqueue: (text: string, quote?: string) => QueuedChatPrompt | null;
  dequeueNext: () => QueuedChatPrompt | null;
  remove: (id: string) => void;
  moveUp: (id: string) => void;
  pullForEdit: (id: string) => QueuedChatPrompt | null;
  pause: () => void;
  resume: () => void;
  clear: () => void;
}

let queueSeq = 0;

/** Reactive prompt queue used while an AI reply is streaming (Cindy-style Queue + Pause on Stop). */
export function createChatQueueState(): ChatQueueController {
  const listSig = signal<QueuedChatPrompt[]>([]);
  const pausedSig = signal(false);

  return {
    items: () => listSig(),
    paused: () => pausedSig(),
    enqueue(text, quote) {
      const clean = text.trim();
      if (!clean) return null;
      const cleanQuote = quote?.trim() || undefined;
      const entry: QueuedChatPrompt = {
        id: `q-${Date.now()}-${++queueSeq}`,
        text: clean,
        ...(cleanQuote ? { quote: cleanQuote } : {}),
        createdAt: Date.now(),
      };
      listSig.update((prev) => [...prev, entry]);
      return entry;
    },
    dequeueNext() {
      const prev = listSig();
      if (pausedSig() || prev.length === 0) return null;
      const [head, ...rest] = prev;
      listSig.set(rest);
      return head ?? null;
    },
    remove(id) {
      listSig.update((prev) => prev.filter((item) => item.id !== id));
      if (listSig().length === 0) pausedSig.set(false);
    },
    moveUp(id) {
      listSig.update((prev) => {
        const idx = prev.findIndex((item) => item.id === id);
        if (idx <= 0) return prev;
        const next = prev.slice();
        const tmp = next[idx - 1]!;
        next[idx - 1] = next[idx]!;
        next[idx] = tmp;
        return next;
      });
    },
    pullForEdit(id) {
      const prev = listSig();
      const target = prev.find((item) => item.id === id) ?? null;
      if (!target) return null;
      listSig.set(prev.filter((item) => item.id !== id));
      if (listSig().length === 0) pausedSig.set(false);
      return target;
    },
    pause() {
      if (listSig().length > 0) pausedSig.set(true);
    },
    resume() {
      pausedSig.set(false);
    },
    clear() {
      listSig.set([]);
      pausedSig.set(false);
    },
  };
}

/** Clamps a quoted answer excerpt into a compact single-line preview for composer chips. */
export function clampQuotePreview(quote: string, maxChars = 120): string {
  const clean = quote.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** Formats a quoted AI-answer excerpt together with the user's follow-up question. */
export function formatQuotedFollowUp(quote: string, question: string): string {
  const cleanQuote = quote.trim();
  const cleanQuestion = question.trim();
  if (!cleanQuote) return cleanQuestion;
  const bounded = cleanQuote.length > 800 ? `${cleanQuote.slice(0, 800).trimEnd()}…` : cleanQuote;
  if (!cleanQuestion) return `请进一步展开解释以下内容：\n「${bounded}」`;
  return `关于前面提到的内容：\n「${bounded}」\n\n${cleanQuestion}`;
}

export interface ChatFindMatch {
  turnIndex: number;
  role: string;
  snippet: string;
}

/** Case-insensitive in-chat search returning one preview snippet per matching turn. */
export function findChatMatches(
  turns: ReadonlyArray<{ role: string; content: string }>,
  query: string
): ChatFindMatch[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: ChatFindMatch[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i]!;
    const raw = turn.content || "";
    const hit = raw.toLowerCase().indexOf(q);
    if (hit < 0) continue;
    const start = Math.max(0, hit - 18);
    const end = Math.min(raw.length, hit + q.length + 28);
    const snippet = raw.slice(start, end).replace(/\s+/g, " ").trim();
    out.push({
      turnIndex: i,
      role: turn.role,
      snippet: `${start > 0 ? "…" : ""}${snippet}${end < raw.length ? "…" : ""}`,
    });
  }
  return out;
}

/** Bounded in-memory draft store preserving unsent composer text across articles/episodes/sessions. */
export function createChatDraftStore(maxEntries = 80) {
  const map = new Map<string, string>();
  return {
    get(scopeKey: string): string {
      if (!scopeKey) return "";
      const val = map.get(scopeKey);
      if (val === undefined) return "";
      // Touch for simple LRU ordering
      map.delete(scopeKey);
      map.set(scopeKey, val);
      return val;
    },
    set(scopeKey: string, value: string): void {
      if (!scopeKey) return;
      if (!value) {
        map.delete(scopeKey);
        return;
      }
      if (map.has(scopeKey)) map.delete(scopeKey);
      map.set(scopeKey, value);
      while (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
    },
    clear(scopeKey: string): void {
      if (!scopeKey) return;
      map.delete(scopeKey);
    },
  };
}

export const INTERRUPTED_REPLY_SUFFIX = "\n\n---\n*已手动停止生成*";

export const CONTINUE_GENERATION_PROMPT =
  "请紧接上文未完成的部分继续输出，不要重复已经写出的内容。";

/** Appends a calm, non-blockquote italic footer to a manually stopped streaming reply. */
export function buildInterruptedReplyMarkdown(partial: string): string {
  const clean = partial.trimEnd();
  if (!clean) return "";
  return `${clean}${INTERRUPTED_REPLY_SUFFIX}`;
}

/** True if an assistant message appears to have been stopped or interrupted mid-stream. */
export function isInterruptedReply(content: string): boolean {
  if (!content) return false;
  return (
    content.includes("*已手动停止生成*") ||
    content.includes("（已停止生成）") ||
    content.trimEnd().endsWith("---\n*已停止*")
  );
}

// ── Hidden Control Char Sanitizer & Clean Copy (Orca-style) ──────────────────

const HIDDEN_CONTROL_CHAR_RE = /[\u200B-\u200D\u2060\uFEFF\u00AD\u202A-\u202E\u2066-\u2069]/g;

/** Removes zero-width and bidi spoofing control characters from pasted user text. */
export function stripHiddenPromptCharacters(raw: string): {
  text: string;
  removedCount: number;
} {
  if (!raw) return { text: "", removedCount: 0 };
  let removedCount = 0;
  const text = raw.replace(HIDDEN_CONTROL_CHAR_RE, () => {
    removedCount += 1;
    return "";
  });
  return { text, removedCount };
}

/** Formats an AI message cleanly for clipboard copy (strips <think>, stop markers, and internal artifact fences). */
export function formatCleanCopyText(raw: string): string {
  if (!raw) return "";
  let out = raw;
  out = out.replace(/<think>[\s\S]*?<\/think>/gi, "");
  out = out.replace(/<think>[\s\S]*$/gi, "");
  out = out.replace(/```(?:sip-image|sip-video)[^\n]*\n[\s\S]*?```/gi, "");
  out = out.replace(/\n*\s*---\s*\n\*已手动停止生成\*\s*$/g, "");
  out = out.replace(/\n*\s*---\s*\n\*已停止\*\s*$/g, "");
  out = out.replace(/（已停止生成）/g, "");
  out = out.replace(/\n{3,}/g, "\n\n").trim();
  return out;
}

// ── Long Paste Folding (Orca-style) ───────────────────────────────────────────

export const LONG_PASTE_CHAR_THRESHOLD = 360;
export const LONG_PASTE_LINE_THRESHOLD = 8;

export interface PastedTextBlock {
  id: string;
  text: string;
  charCount: number;
  lineCount: number;
  preview: string;
}

let pasteSeq = 0;

export function shouldFoldPastedText(text: string): boolean {
  const clean = text.replace(/\r\n/g, "\n");
  if (!clean.trim()) return false;
  if (clean.length >= LONG_PASTE_CHAR_THRESHOLD) return true;
  const lines = clean.split("\n").length;
  return lines >= LONG_PASTE_LINE_THRESHOLD;
}

export function createPastedTextBlock(text: string): PastedTextBlock {
  const normalized = text.replace(/\r\n/g, "\n");
  const lineCount = normalized.split("\n").length;
  const preview = clampQuotePreview(normalized, 90);
  return {
    id: `paste-${Date.now()}-${++pasteSeq}`,
    text: normalized,
    charCount: normalized.length,
    lineCount,
    preview,
  };
}

/** Combines an attached quote, user draft, and folded pasted blocks into the outgoing prompt. */
export function composeFinalPrompt(opts: {
  draft: string;
  attachedQuote?: string | null;
  pastedBlocks?: readonly PastedTextBlock[];
}): string {
  const parts: string[] = [];
  const draft = opts.draft.trim();
  const blocks = opts.pastedBlocks ?? [];
  if (draft) {
    parts.push(draft);
  }
  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i]!;
    const label = blocks.length > 1 ? `附带粘贴内容 #${i + 1}` : "附带粘贴内容";
    parts.push(`${label}：\n\`\`\`\n${blk.text.trimEnd()}\n\`\`\``);
  }
  const body = parts.join("\n\n");
  return opts.attachedQuote ? formatQuotedFollowUp(opts.attachedQuote, body) : body;
}

// ── Context Window Estimator (Orca-style ring) ────────────────────────────────

export interface ChatContextUsage {
  sourceTokens: number;
  historyTokens: number;
  totalTokens: number;
  limitTokens: number;
  ratio: number;
  turnCount: number;
  level: "normal" | "warm" | "high";
  modelLabel: string;
}

/** CJK-aware lightweight token approximation. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 1.35 + other / 3.8);
}

export function resolveModelContextLimit(modelName?: string): number {
  const m = (modelName ?? "").toLowerCase();
  if (m.includes("gemini")) return 1_000_000;
  if (m.includes("claude")) return 200_000;
  if (
    m.includes("gpt-4.1") ||
    m.includes("gpt-5") ||
    m.includes("o3") ||
    m.includes("o4") ||
    m.includes("gpt-6")
  ) {
    return 200_000;
  }
  return 128_000;
}

export function estimateChatContextUsage(opts: {
  sourceChars: number;
  turns: readonly { content: string }[];
  modelName?: string;
}): ChatContextUsage {
  // Approximate source text as mostly mixed CJK/ASCII (~0.62 tokens/char), bounded by backend prompt cap
  const cappedSourceChars = Math.min(Math.max(0, opts.sourceChars), 24_000);
  const sourceTokens = Math.ceil(cappedSourceChars * 0.62);
  let historyTokens = 0;
  for (const t of opts.turns) {
    historyTokens += estimateTokens(t.content || "") + 6;
  }
  const totalTokens = sourceTokens + historyTokens;
  const limitTokens = resolveModelContextLimit(opts.modelName);
  const ratio = Math.max(0, Math.min(1, totalTokens / Math.max(1, limitTokens)));
  const level: ChatContextUsage["level"] =
    ratio >= 0.85 ? "high" : ratio >= 0.65 ? "warm" : "normal";
  return {
    sourceTokens,
    historyTokens,
    totalTokens,
    limitTokens,
    ratio,
    turnCount: opts.turns.length,
    level,
    modelLabel: (opts.modelName ?? "").trim() || "默认模型",
  };
}

// ── Multi-Select Q&A Poster Draft (Cindy ShareSelectionBar-style) ─────────────

export function buildMultiSelectPosterDraft(opts: {
  turns: readonly { role: string; content: string }[];
  sourceTitle: string;
  sourceAuthor?: string;
  shareUrl?: string;
}) {
  const cleaned = opts.turns
    .map((t) => ({
      role: t.role,
      text: (t.content || "")
        .replace(/```[\s\S]*?```/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim(),
    }))
    .filter((t) => t.text.length > 0);
  const formatted = cleaned.map((t) =>
    t.role === "user" ? `问：${t.text}` : `答：${t.text}`
  );
  const joined = formatted.join("\n\n");
  const quoteZh = joined.length > 900 ? `${joined.slice(0, 899).trimEnd()}…` : joined;
  return {
    quoteOrig: "",
    quoteZh,
    showTitle: (opts.sourceAuthor ?? "").trim() || "Sip AI 伴读",
    episodeTitle: (opts.sourceTitle ?? "").trim() || "问答摘录",
    timeLabel: `${cleaned.length} 条精选问答`,
    shareUrl: (opts.shareUrl ?? "").trim(),
  };
}

// ── Empty-Composer Prompt History Navigator (ArrowUp / ArrowDown) ─────────────

export function createPromptHistoryNav() {
  let cursor: number | null = null;
  let savedDraft = "";
  return {
    isBrowsing(): boolean {
      return cursor !== null;
    },
    stepUp(currentDraft: string, history: readonly string[]): string | null {
      const list = history.map((s) => s.trim()).filter(Boolean);
      if (list.length === 0) return null;
      if (cursor === null) {
        if (currentDraft.trim().length > 0) return null;
        savedDraft = currentDraft;
        cursor = list.length - 1;
      } else if (cursor > 0) {
        cursor -= 1;
      }
      return list[cursor] ?? null;
    },
    stepDown(history: readonly string[]): string | null {
      if (cursor === null) return null;
      const list = history.map((s) => s.trim()).filter(Boolean);
      if (cursor < list.length - 1) {
        cursor += 1;
        return list[cursor] ?? savedDraft;
      }
      cursor = null;
      const restored = savedDraft;
      savedDraft = "";
      return restored;
    },
    reset(): void {
      cursor = null;
      savedDraft = "";
    },
  };
}

// ── Cross-Restart Interrupted Generation Recovery (Orca-style) ────────────────

const INFLIGHT_STORAGE_KEY = "sip_chat_inflight_v1";

export interface InterruptedChatRecord {
  scopeKey: string;
  question: string;
  updatedAt: number;
}

const activeInFlight = new Map<string, InterruptedChatRecord>();
const recoverableSig = signal<Record<string, InterruptedChatRecord>>({});
let recoveryHydrated = false;

function persistInFlight(): void {
  try {
    const entries: Record<string, InterruptedChatRecord> = {};
    for (const [k, v] of activeInFlight) entries[k] = v;
    void Storage.setItem(INFLIGHT_STORAGE_KEY, JSON.stringify(entries)).catch(() => {});
  } catch {
    // ignore storage failures in headless/restricted hosts
  }
}

function hydrateRecoveryOnce(): void {
  if (recoveryHydrated) return;
  recoveryHydrated = true;
  try {
    void Storage.getItem(INFLIGHT_STORAGE_KEY)
      .then((raw) => {
        if (!raw) return;
        const parsed = JSON.parse(raw) as Record<string, InterruptedChatRecord>;
        if (!parsed || typeof parsed !== "object") return;
        const next: Record<string, InterruptedChatRecord> = {};
        for (const [key, rec] of Object.entries(parsed)) {
          if (rec && typeof rec.question === "string" && !activeInFlight.has(key)) {
            next[key] = {
              scopeKey: key,
              question: rec.question,
              updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : Date.now(),
            };
          }
        }
        if (Object.keys(next).length > 0) {
          recoverableSig.set(next);
        }
        // Clear stale persisted records now that they are surfaced as one-time recovery prompts
        persistInFlight();
      })
      .catch(() => {});
  } catch {
    // ignore in headless tests
  }
}

hydrateRecoveryOnce();

export function markChatInFlight(scopeKey: string, question: string): void {
  if (!scopeKey) return;
  activeInFlight.set(scopeKey, {
    scopeKey,
    question: question.trim(),
    updatedAt: Date.now(),
  });
  dismissInterruptedRecovery(scopeKey);
  persistInFlight();
}

export function clearChatInFlight(scopeKey: string): void {
  if (!scopeKey) return;
  if (activeInFlight.delete(scopeKey)) {
    persistInFlight();
  }
}

export function getInterruptedRecovery(scopeKey: string): InterruptedChatRecord | null {
  if (!scopeKey) return null;
  return recoverableSig()[scopeKey] ?? null;
}

export function dismissInterruptedRecovery(scopeKey: string): void {
  if (!scopeKey) return;
  const current = recoverableSig();
  if (!(scopeKey in current)) return;
  const next = { ...current };
  delete next[scopeKey];
  recoverableSig.set(next);
}
