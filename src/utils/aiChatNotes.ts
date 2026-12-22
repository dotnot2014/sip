/**
 * [INPUT]: depends on signal from "nsh", splitThinkingAndBody from "../components/AiChatPrimitives", summarizeBuiltInPrompt from "../components/AiUserMessageBubble"
 * [OUTPUT]: exports AiSelectableTurn, AiNoteSaveMode, AI_NOTE_TAG, isAiCompanionNoteHighlight, cleanAiTurnContent, extractFirstTimestampSec, deriveNoteTitle, formatSingleTurnPayload, formatMergedChatNote, formatIndividualNotePayloads, createChatNoteSelectionState
 * [POS]: 跨文章、电子书与音视频校验勾选消息身份。保存回执绑定发起的内容和会话。逐条保存后保留失败项
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal } from "nsh";
import { splitThinkingAndBody } from "../components/AiChatPrimitives";
import { summarizeBuiltInPrompt } from "../components/AiUserMessageBubble";

export interface AiSelectableTurn {
  index: number;
  role: "user" | "assistant";
  content: string;
  model?: string | null;
  sourceQuote?: string | null;
  sourceCfi?: string | null;
  sourcePage?: number | null;
}

export type AiNoteSaveMode = "merge" | "refine" | "each" | "append";

export const AI_NOTE_TAG = "AI 伴读";

/** True when a highlight record came from AI companion saving rather than a body text selection. */
export function isAiCompanionNoteHighlight(h: {
  timeLabel?: string | null;
  note?: string | null;
}): boolean {
  return (h.timeLabel ?? "").includes(AI_NOTE_TAG);
}

/**
 * Strip `<think>` reasoning traces from assistant replies and compress verbose built-in
 * quick prompts into their crisp short title so saved notes stay readable.
 */
export function cleanAiTurnContent(turn: Pick<AiSelectableTurn, "role" | "content">): string {
  const raw = (turn.content ?? "").trim();
  if (!raw) return "";
  if (turn.role === "assistant") {
    const split = splitThinkingAndBody(raw);
    return split.body.trim();
  }
  const preset = summarizeBuiltInPrompt(raw);
  if (preset) return preset.label.trim();
  return raw;
}

/** Extract the first `[mm:ss]` or `[h:mm:ss]` timestamp citation inside an assistant reply. */
export function extractFirstTimestampSec(text: string): { seconds: number; label: string } | null {
  const m = /\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/.exec(text || "");
  if (!m) return null;
  if (m[3] !== undefined) {
    const h = Number(m[1]);
    const min = Number(m[2]);
    const sec = Number(m[3]);
    if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
    const total = h * 3600 + min * 60 + sec;
    const pad = (n: number) => String(n).padStart(2, "0");
    return { seconds: total, label: `${h}:${pad(min)}:${pad(sec)}` };
  }
  const min = Number(m[1]);
  const sec = Number(m[2]);
  if (!Number.isFinite(min) || !Number.isFinite(sec)) return null;
  const total = min * 60 + sec;
  return { seconds: total, label: `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}` };
}

function clampTitle(raw: string, fallback: string, maxLen = 42): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/^[\s#>*\-•·\d.、]+/, "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen).trimEnd()}…` : cleaned;
}

function firstMeaningfulLine(markdown: string): string {
  for (const line of markdown.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t === "---" || t.startsWith("```")) continue;
    return t;
  }
  return "";
}

/** Derive a concise note title from the first selected user question or assistant answer. */
export function deriveNoteTitle(
  turns: readonly AiSelectableTurn[],
  fallbackTitle: string
): string {
  const fallback = fallbackTitle.trim()
    ? `《${fallbackTitle.trim().slice(0, 22)}》AI 伴读笔记`
    : "AI 伴读笔记";
  const sorted = [...turns].sort((a, b) => a.index - b.index);
  const firstUser = sorted.find((t) => t.role === "user" && cleanAiTurnContent(t));
  if (firstUser) {
    return clampTitle(firstMeaningfulLine(cleanAiTurnContent(firstUser)), fallback);
  }
  const firstAssistant = sorted.find((t) => t.role === "assistant" && cleanAiTurnContent(t));
  if (firstAssistant) {
    return clampTitle(firstMeaningfulLine(cleanAiTurnContent(firstAssistant)), fallback);
  }
  return fallback;
}

function formatQuestionHeading(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > 90 ? `${single.slice(0, 90).trimEnd()}…` : single;
}

/** Format a single turn (optionally paired with its preceding user prompt) into a highlight payload. */
export function formatSingleTurnPayload(
  assistantTurn: AiSelectableTurn,
  prevUserTurn: AiSelectableTurn | null | undefined,
  fallbackTitle: string,
  mode: "pair" | "answer_only"
): { title: string; quoteOrig: string; noteMarkdown: string; timestamp: { seconds: number; label: string } | null } {
  const body = cleanAiTurnContent(assistantTurn);
  const quote = prevUserTurn?.sourceQuote?.trim() || "";
  const timestamp = extractFirstTimestampSec(body);

  if (mode === "answer_only") {
    const title = deriveNoteTitle([assistantTurn], fallbackTitle);
    return {
      title,
      quoteOrig: quote || title,
      noteMarkdown: body,
      timestamp,
    };
  }

  const question = prevUserTurn ? cleanAiTurnContent(prevUserTurn) : "";
  const title = deriveNoteTitle(
    prevUserTurn ? [prevUserTurn, assistantTurn] : [assistantTurn],
    fallbackTitle
  );
  const quoteOrig = quote || (question ? formatQuestionHeading(question) : title);
  const noteParts: string[] = [];
  if (question && quoteOrig !== formatQuestionHeading(question)) {
    noteParts.push(`### ${formatQuestionHeading(question)}`);
  }
  if (body) noteParts.push(body);
  return {
    title,
    quoteOrig,
    noteMarkdown: noteParts.join("\n\n") || body,
    timestamp,
  };
}

/**
 * Format any arbitrary selection of user prompts and assistant replies into one cohesive
 * Markdown note, preserving order without fabricating empty question headers.
 */
export function formatMergedChatNote(
  turns: readonly AiSelectableTurn[],
  fallbackTitle: string
): {
  title: string;
  quoteOrig: string;
  noteMarkdown: string;
  countLabel: string;
  timestamp: { seconds: number; label: string } | null;
} {
  const sorted = [...turns].sort((a, b) => a.index - b.index);
  const segments: string[] = [];
  let firstQuote = "";
  let timestamp: { seconds: number; label: string } | null = null;

  let i = 0;
  while (i < sorted.length) {
    const cur = sorted[i]!;
    const clean = cleanAiTurnContent(cur);
    const quote = cur.sourceQuote?.trim() || "";
    if (!firstQuote && quote) firstQuote = quote;

    if (cur.role === "user") {
      const next = sorted[i + 1];
      const parts: string[] = [];
      if (clean) parts.push(`### ${formatQuestionHeading(clean)}`);
      if (quote) parts.push(`> ${quote.replace(/\s+/g, " ")}`);

      if (next && next.index === cur.index + 1 && next.role === "assistant") {
        const ansClean = cleanAiTurnContent(next);
        if (!timestamp) timestamp = extractFirstTimestampSec(ansClean);
        if (ansClean) parts.push(ansClean);
        i += 2;
      } else {
        i += 1;
      }
      if (parts.length > 0) segments.push(parts.join("\n\n"));
      continue;
    }

    // Standalone assistant reply
    if (!timestamp) timestamp = extractFirstTimestampSec(clean);
    if (clean) segments.push(clean);
    i += 1;
  }

  const title = deriveNoteTitle(sorted, fallbackTitle);
  const quoteOrig = firstQuote || title;
  const noteMarkdown = segments.join("\n\n---\n\n");
  const countLabel =
    sorted.length > 1 ? `${AI_NOTE_TAG} · ${sorted.length} 条合并` : AI_NOTE_TAG;

  return { title, quoteOrig, noteMarkdown, countLabel, timestamp };
}

/** Build individual note payloads for each selected turn ("逐条保存"). */
export function formatIndividualNotePayloads(
  turns: readonly AiSelectableTurn[],
  fallbackTitle: string
): Array<{
  title: string;
  quoteOrig: string;
  noteMarkdown: string;
  turn: AiSelectableTurn;
  timestamp: { seconds: number; label: string } | null;
}> {
  const sorted = [...turns].sort((a, b) => a.index - b.index);
  return sorted
    .map((turn) => {
      const clean = cleanAiTurnContent(turn);
      if (!clean && !turn.sourceQuote?.trim()) return null;
      const title = deriveNoteTitle([turn], fallbackTitle);
      const quoteOrig =
        turn.role === "user"
          ? turn.sourceQuote?.trim() || formatQuestionHeading(clean) || title
          : turn.sourceQuote?.trim() || title;
      return {
        title,
        quoteOrig,
        noteMarkdown: clean,
        turn,
        timestamp: turn.role === "assistant" ? extractFirstTimestampSec(clean) : null,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}

function turnIdentity(turn: AiSelectableTurn): string {
  return JSON.stringify([
    turn.role,
    turn.content,
    turn.model ?? null,
    turn.sourceQuote ?? null,
    turn.sourceCfi ?? null,
    turn.sourcePage ?? null,
  ]);
}

export function createChatNoteSelectionState(
  readScope: () => string,
  readTurns: () => readonly AiSelectableTurn[]
) {
  const active = signal(false);
  const selectedIndices = signal<number[]>([]);
  const savingMode = signal<AiNoteSaveMode | null>(null);
  const receipts = signal<Record<string, string>>({});
  let lastClickedIndex: number | null = null;
  let selectionScope = "";
  let selectionTurns: ReadonlyArray<string> = [];
  let savingOperation: symbol | null = null;

  function sortUnique(list: number[]): number[] {
    return Array.from(new Set(list)).sort((a, b) => a - b);
  }

  function exit() {
    savingOperation = null;
    active.set(false);
    selectedIndices.set([]);
    savingMode.set(null);
    lastClickedIndex = null;
  }

  function validate() {
    if (!active()) return;
    const turns = readTurns();
    // 新回答可以追加在末尾。已有消息移位或替换时，原下标作废。
    if (readScope() !== selectionScope ||
        selectionTurns.some((identity, index) => !turns[index] || turnIdentity(turns[index]!) !== identity)) {
      exit();
    } else if (turns.length > selectionTurns.length) {
      selectionTurns = turns.map(turnIdentity);
    }
  }

  function markSaved(scope: string, turns: readonly AiSelectableTurn[]) {
    if (turns.length === 0) return;
    receipts.update((prev) => {
      const next = { ...prev };
      for (const turn of turns) next[JSON.stringify([scope, turn.index])] = turnIdentity(turn);
      return next;
    });
  }

  async function save(
    mode: AiNoteSaveMode,
    write: (turns: readonly AiSelectableTurn[]) => Promise<readonly AiSelectableTurn[]>,
    overrideTurns?: readonly AiSelectableTurn[]
  ) {
    if (savingMode()) return;
    validate();
    const scope = readScope();
    const picked = new Set(selectedIndices());
    const selected = overrideTurns ?? readTurns().filter((turn) => picked.has(turn.index));
    if (selected.length === 0) return;
    const operation = Symbol();
    savingOperation = operation;
    savingMode.set(mode);
    try {
      const saved = await write(selected);
      markSaved(scope, saved);
      validate();
      if (savingOperation !== operation || readScope() !== scope || overrideTurns) return;
      if (saved.length === selected.length) {
        exit();
      } else if (saved.length > 0) {
        const savedIndices = new Set(saved.map((turn) => turn.index));
        selectedIndices.update((indices) => indices.filter((index) => !savedIndices.has(index)));
      }
    } finally {
      if (savingOperation === operation) {
        savingOperation = null;
        savingMode.set(null);
      }
    }
  }

  return {
    active,
    selectedIndices,
    savingMode,
    exit,
    validate,
    save,
    markSaved,
    wasSaved(turn: AiSelectableTurn) {
      const saved = receipts()[JSON.stringify([readScope(), turn.index])];
      return saved !== undefined && saved === turnIdentity(turn);
    },
    enter(initialIndices: number[] = []) {
      if (savingMode()) return;
      selectionScope = readScope();
      selectionTurns = readTurns().map(turnIdentity);
      const next = sortUnique(initialIndices);
      selectedIndices.set(next);
      lastClickedIndex = next.length > 0 ? next[next.length - 1]! : null;
      active.set(true);
    },
    isSelected(index: number) {
      return selectedIndices().includes(index);
    },
    toggle(index: number, shift = false, availableIndices?: number[]) {
      if (savingMode()) return;
      if (shift && lastClickedIndex !== null && lastClickedIndex !== index) {
        const lo = Math.min(lastClickedIndex, index);
        const hi = Math.max(lastClickedIndex, index);
        const range = availableIndices
          ? availableIndices.filter((i) => i >= lo && i <= hi)
          : Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
        selectedIndices.update((cur) => sortUnique([...cur, ...range]));
        lastClickedIndex = index;
        return;
      }
      selectedIndices.update((cur) =>
        cur.includes(index) ? cur.filter((x) => x !== index) : sortUnique([...cur, index])
      );
      lastClickedIndex = index;
    },
    selectAll(turns: readonly Pick<AiSelectableTurn, "index">[]) {
      if (savingMode()) return;
      const all = sortUnique(turns.map((t) => t.index));
      selectedIndices.set(all);
      lastClickedIndex = all.length > 0 ? all[all.length - 1]! : null;
    },
    selectAnswersOnly(turns: readonly Pick<AiSelectableTurn, "index" | "role">[]) {
      if (savingMode()) return;
      const ans = sortUnique(turns.filter((t) => t.role === "assistant").map((t) => t.index));
      selectedIndices.set(ans);
      lastClickedIndex = ans.length > 0 ? ans[ans.length - 1]! : null;
    },
    clear() {
      if (savingMode()) return;
      selectedIndices.set([]);
      lastClickedIndex = null;
    },
    counts(turns: readonly Pick<AiSelectableTurn, "index" | "role">[]) {
      const picked = new Set(selectedIndices());
      let user = 0;
      let assistant = 0;
      for (const t of turns) {
        if (!picked.has(t.index)) continue;
        if (t.role === "user") user += 1;
        else assistant += 1;
      }
      return { total: user + assistant, user, assistant };
    },
  };
}
