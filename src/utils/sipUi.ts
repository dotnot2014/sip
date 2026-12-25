/**
 * [INPUT]: pure TypeScript with zero external dependencies (uses simple FNV-1a hash and deterministic parsers)
 * [OUTPUT]: exports SipUi types, normalizeSipUiKind, parseSipUiBlock (LORS primary + NDJSON/JSON fallback + Anti-Over-Carding), parseSipUiAnchors (with anti-hallucination validation), sipUiToMarkdown, sipUiToSpeechText (spoiler-safe for unrevealed recall), projectMarkdownWithSipUi, compactSipUiSummary, and FNV-1a contentHash
 * [POS]: Core protocol engine for Sip's 5 native Learning UI primitives ("细品五器"): digest, compare, sequence, recall, lexicon
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type SipUiKind = "digest" | "compare" | "sequence" | "recall" | "lexicon";

export type SipUiAnchorKind =
  | "book_source"
  | "timestamp"
  | "sip_link"
  | "url"
  | "plain";

export interface SipUiAnchor {
  raw: string;
  label: string;
  kind: SipUiAnchorKind;
  sourceIndex?: number;
  seconds?: number;
  url?: string;
  verified: boolean;
}

export interface SipUiAnchorValidator {
  maxSourceIndex?: number;
  mediaDurationSec?: number;
  allowedSipIds?: ReadonlySet<string>;
}

export interface SipUiDigestItem {
  id: string;
  claim: string;
  evidence?: string;
  caveat?: string;
  anchors: SipUiAnchor[];
}

export interface SipUiCompareRow {
  id: string;
  aspect: string;
  cells: string[];
  cellAnchors: SipUiAnchor[][];
  note?: string;
  anchors: SipUiAnchor[];
}

export interface SipUiCompareData {
  columns: string[];
  columnAnchors: SipUiAnchor[][];
  rows: SipUiCompareRow[];
}

export type SipUiSequenceVariant = "time" | "step" | "chapter";

export interface SipUiSequenceItem {
  id: string;
  badge: string;
  head: string;
  detail?: string;
  timeSec?: number;
  anchors: SipUiAnchor[];
}

export interface SipUiSequenceData {
  variant: SipUiSequenceVariant;
  checkable: boolean;
  items: SipUiSequenceItem[];
}

export type SipUiRecallMode = "choice" | "flip" | "cloze";

export interface SipUiRecallItem {
  id: string;
  q: string;
  options: string[];
  /** 0-based index for choice mode, or expected text for flip/cloze */
  answerIndex?: number;
  answerText: string;
  hints: string[];
  explain?: string;
  term?: string;
  anchors: SipUiAnchor[];
}

export interface SipUiRecallData {
  mode: SipUiRecallMode;
  items: SipUiRecallItem[];
}

export interface SipUiLexiconItem {
  id: string;
  term: string;
  pron?: string;
  meaning: string;
  quote?: string;
  nuance?: string;
  anchors: SipUiAnchor[];
}

export interface SipUiCard {
  id: string;
  kind: SipUiKind;
  title: string;
  contentHash: string;
  streaming: boolean;
  rawCode: string;
  degraded: boolean;
  fallbackMarkdown: string;
  digestItems?: SipUiDigestItem[];
  compareData?: SipUiCompareData;
  sequenceData?: SipUiSequenceData;
  recallData?: SipUiRecallData;
  lexiconItems?: SipUiLexiconItem[];
  /** Count of parsed semantic items (for monotonic streaming diagnostics & tests) */
  itemCount: number;
  /** Which wire channel decoded this block */
  wireFormat: "lors" | "json";
}

export interface SipUiRecallAttempt {
  selectedIndex?: number;
  typedAnswer?: string;
  revealed?: boolean;
  correct?: boolean;
  hintsUsed?: number;
  flipped?: boolean;
  mastery?: "known" | "review";
}

export interface SipUiRevision {
  version: number;
  code: string;
  directive?: string;
  createdAt: number;
}

export interface SipUiUserState {
  recall?: Record<string, SipUiRecallAttempt>;
  checked?: Record<string, boolean>;
  savedNotes?: Record<string, boolean>;
  savedVocab?: Record<string, boolean>;
  quizOverlay?: boolean;
  quizRevealed?: Record<string, boolean>;
  activeVersion?: number;
  revisions?: SipUiRevision[];
  updatedAt?: number;
}

const KIND_ALIAS: Record<string, SipUiKind> = {
  digest: "digest",
  takeaway: "digest",
  takeaways: "digest",
  summary: "digest",
  points: "digest",
  key_points: "digest",
  claims: "digest",
  metrics: "digest",
  compare: "compare",
  comparison: "compare",
  matrix: "compare",
  pros_cons: "compare",
  proscons: "compare",
  contrast: "compare",
  vs: "compare",
  sequence: "sequence",
  timeline: "sequence",
  steps: "sequence",
  step: "sequence",
  checklist: "sequence",
  plan: "sequence",
  chapters: "sequence",
  roadmap: "sequence",
  recall: "recall",
  quiz: "recall",
  flashcard: "recall",
  flashcards: "recall",
  practice: "recall",
  test: "recall",
  cloze: "recall",
  lexicon: "lexicon",
  concept: "lexicon",
  concepts: "lexicon",
  vocab: "lexicon",
  term: "lexicon",
  terms: "lexicon",
  glossary: "lexicon",
};

const FIELD_ALIAS: Record<string, string> = {
  title: "title",
  heading: "title",
  topic: "title",
  mode: "mode",
  variant: "variant",
  type: "type",
  kind: "kind",
  checkable: "checkable",
  checklist: "checkable",
  columns: "columns",
  cols: "columns",
  headers: "columns",
  // digest
  claim: "claim",
  point: "claim",
  head: "claim",
  label: "head",
  summary: "claim",
  evidence: "evidence",
  detail: "evidence",
  details: "evidence",
  body: "evidence",
  desc: "evidence",
  description: "evidence",
  caveat: "caveat",
  limit: "caveat",
  boundary: "caveat",
  counter: "caveat",
  // compare
  aspect: "aspect",
  dim: "aspect",
  dimension: "aspect",
  row: "aspect",
  criterion: "aspect",
  cells: "cells",
  values: "cells",
  items: "cells",
  note: "note",
  verdict: "note",
  insight: "note",
  // sequence
  badge: "badge",
  time: "badge",
  timestamp: "badge",
  step: "badge",
  chapter: "badge",
  date: "badge",
  // recall
  q: "q",
  question: "q",
  prompt: "q",
  front: "q",
  options: "options",
  choices: "options",
  opts: "options",
  answer: "answer",
  ans: "answer",
  correct: "answer",
  back: "answer",
  explain: "explain",
  explanation: "explain",
  reason: "explain",
  hint: "hints",
  hints: "hints",
  clue: "hints",
  // lexicon
  term: "term",
  word: "term",
  concept: "term",
  pron: "pron",
  ipa: "pron",
  domain: "pron",
  phonetic: "pron",
  meaning: "meaning",
  def: "meaning",
  definition: "meaning",
  gloss: "meaning",
  quote: "quote",
  example: "quote",
  context: "quote",
  nuance: "nuance",
  diff: "nuance",
  tip: "nuance",
  pitfall: "nuance",
  // anchors
  anchor: "anchor",
  anchors: "anchor",
  ref: "anchor",
  refs: "anchor",
  source: "anchor",
  sources: "anchor",
};

export function normalizeSipUiKind(raw?: string | null): SipUiKind | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^sip[-_:]+/, "")
    .replace(/^ui[-_:]+/, "")
    .replace(/\s+.*$/, "");
  return KIND_ALIAS[cleaned] ?? null;
}

/** Stable 32-bit FNV-1a hex hash for card content revision gating. */
export function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function parseTimeSec(label: string): number | undefined {
  const parts = label.trim().split(":").map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return undefined;
  if (parts.length === 2) {
    if (parts[1]! >= 60) return undefined;
    return parts[0]! * 60 + parts[1]!;
  }
  if (parts.length === 3) {
    if (parts[1]! >= 60 || parts[2]! >= 60) return undefined;
    return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  }
  return undefined;
}

const ANCHOR_TOKEN_RE =
  /\[([^\]]+)\]\((sip:\/\/[^)\s]+|https?:\/\/[^)\s]+)\)|\[(S\d{1,3})\]|\[(\d{1,2}:\d{2}(?::\d{2})?)\]|(sip:\/\/[^\s,;|]+)|(https?:\/\/[^\s,;|，。；]+)/gi;

function extractSipId(url: string): string | null {
  const m = url.match(/^sip:\/\/open\/[^/]+\/([^?#]+)/i);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

/**
 * Extracts and validates inline evidence anchors (`[S1]`, `[12:34]`, `sip://`, `https://`).
 * Hallucinated/out-of-range anchors are downgraded to `kind: "plain", verified: false`
 * so the UI never renders dead clickable buttons.
 */
export function parseSipUiAnchors(
  raw: string | undefined | null,
  validator?: SipUiAnchorValidator
): SipUiAnchor[] {
  if (!raw || !raw.trim()) return [];
  const out: SipUiAnchor[] = [];
  const seen = new Set<string>();
  ANCHOR_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ANCHOR_TOKEN_RE.exec(raw)) !== null) {
    const token = m[0];
    if (seen.has(token)) continue;
    seen.add(token);

    if (m[1] && m[2]) {
      const label = m[1].trim();
      const url = m[2].trim();
      if (url.toLowerCase().startsWith("sip://")) {
        const sid = extractSipId(url);
        const ok = !validator?.allowedSipIds || !sid || validator.allowedSipIds.has(sid);
        out.push({
          raw: token,
          label,
          kind: ok ? "sip_link" : "plain",
          url: ok ? url : undefined,
          verified: ok,
        });
      } else {
        out.push({ raw: token, label, kind: "url", url, verified: true });
      }
      continue;
    }

    if (m[3]) {
      const idx = Number.parseInt(m[3].slice(1), 10);
      const ok =
        Number.isFinite(idx) &&
        idx >= 1 &&
        (validator?.maxSourceIndex === undefined || idx <= validator.maxSourceIndex);
      out.push({
        raw: token,
        label: m[3].toUpperCase(),
        kind: ok ? "book_source" : "plain",
        sourceIndex: ok ? idx : undefined,
        verified: ok,
      });
      continue;
    }

    if (m[4]) {
      const sec = parseTimeSec(m[4]);
      const ok =
        typeof sec === "number" &&
        (validator?.mediaDurationSec === undefined ||
          validator.mediaDurationSec <= 0 ||
          sec <= validator.mediaDurationSec + 5);
      out.push({
        raw: token,
        label: m[4],
        kind: ok ? "timestamp" : "plain",
        seconds: ok ? sec : undefined,
        verified: ok,
      });
      continue;
    }

    if (m[5]) {
      const url = m[5].trim();
      const sid = extractSipId(url);
      const ok = !validator?.allowedSipIds || !sid || validator.allowedSipIds.has(sid);
      out.push({
        raw: token,
        label: "原文",
        kind: ok ? "sip_link" : "plain",
        url: ok ? url : undefined,
        verified: ok,
      });
      continue;
    }

    if (m[6]) {
      const url = m[6].trim();
      out.push({ raw: token, label: "链接", kind: "url", url, verified: true });
    }
  }
  return out;
}

/** Strip verified/unverified anchor bracket tokens like `[S1]` `[12:34]` from display text cleanly. */
export function stripAnchorTokens(text: string): string {
  return text
    .replace(/\[S\d{1,3}\]/gi, "")
    .replace(/\[\d{1,2}:\d{2}(?::\d{2})?\]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function splitPipeList(raw: string): string[] {
  return raw
    .split(/\s*\|\s*|\s*｜\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

type RawRecord = Record<string, string | string[]>;

function pushRecordField(rec: RawRecord, key: string, val: string) {
  const existing = rec[key];
  if (Array.isArray(existing)) {
    existing.push(val);
  } else if (typeof existing === "string" && existing.length > 0) {
    rec[key] = val.length > 0 ? `${existing}\n${val}` : existing;
  } else {
    rec[key] = val;
  }
}

function getStr(rec: RawRecord, key: string): string {
  const v = rec[key];
  if (Array.isArray(v)) return v.join(" | ").trim();
  return (v ?? "").trim();
}

function getList(rec: RawRecord, key: string): string[] {
  const v = rec[key];
  if (Array.isArray(v)) {
    return v
      .flatMap((entry) => (entry.includes("|") || entry.includes("｜") ? splitPipeList(entry) : [entry.trim()]))
      .filter(Boolean);
  }
  if (!v || !v.trim()) return [];
  if (v.includes("\n")) {
    return v
      .split("\n")
      .map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim())
      .filter(Boolean);
  }
  return splitPipeList(v);
}

function parseLorsRecords(rawCode: string): {
  header: RawRecord;
  records: RawRecord[];
} {
  const lines = rawCode.replace(/\r\n/g, "\n").split("\n");
  const sections: RawRecord[] = [];
  let current: RawRecord = {};
  let activeKey: string | null = null;
  let activeIsList = false;

  const flush = () => {
    if (Object.keys(current).length > 0) {
      sections.push(current);
      current = {};
    }
    activeKey = null;
    activeIsList = false;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^-{3,}\s*$/.test(trimmed)) {
      flush();
      continue;
    }

    // Bullet item belonging to the active empty/list field
    const bullet = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.+)$/);
    if (bullet && activeKey) {
      const itemVal = bullet[1]!.trim();
      const prev = current[activeKey];
      if (Array.isArray(prev)) {
        prev.push(itemVal);
      } else if (!prev || prev === "") {
        current[activeKey] = [itemVal];
      } else {
        current[activeKey] = [prev, itemVal];
      }
      activeIsList = true;
      continue;
    }

    // Key-value pair accepting both ASCII `:` and full-width `：`
    const kv = trimmed.match(/^([a-zA-Z_][a-zA-Z0-9_-]{0,23})\s*[:：]\s*(.*)$/);
    if (kv) {
      const rawKey = kv[1]!.toLowerCase();
      const canonical = FIELD_ALIAS[rawKey];
      if (canonical) {
        const val = kv[2]!.trim();
        // If `hint:` appears multiple times in one record, accumulate into array
        if (canonical === "hints" && current[canonical]) {
          const prev = current[canonical];
          current[canonical] = Array.isArray(prev) ? [...prev, val] : [prev, val];
        } else {
          current[canonical] = val;
        }
        activeKey = canonical;
        activeIsList = val === "";
        continue;
      }
    }

    // Continuation line for active field (zero-escape multi-line prose)
    if (activeKey) {
      if (activeIsList && Array.isArray(current[activeKey])) {
        const arr = current[activeKey] as string[];
        if (arr.length > 0) arr[arr.length - 1] = `${arr[arr.length - 1]}\n${trimmed}`;
        else arr.push(trimmed);
      } else {
        pushRecordField(current, activeKey, trimmed);
      }
    }
  }
  flush();

  if (sections.length === 0) return { header: {}, records: [] };

  // Distinguish header section from first item section.
  // If section 0 only carries meta keys (title/mode/variant/columns/checkable/type/kind), treat as header.
  const metaKeys = new Set(["title", "mode", "variant", "columns", "checkable", "type", "kind"]);
  const firstKeys = Object.keys(sections[0]!);
  const firstIsPureHeader = firstKeys.every((k) => metaKeys.has(k));
  if (firstIsPureHeader) {
    return { header: sections[0]!, records: sections.slice(1) };
  }
  // Mixed header+first item (model forgot `---` after title)
  const header: RawRecord = {};
  const firstItem: RawRecord = {};
  for (const k of firstKeys) {
    if (metaKeys.has(k)) header[k] = sections[0]![k]!;
    else firstItem[k] = sections[0]![k]!;
  }
  return {
    header,
    records: Object.keys(firstItem).length > 0 ? [firstItem, ...sections.slice(1)] : sections.slice(1),
  };
}

function repairJsonLine(line: string): string {
  // Remove trailing commas before } or ]
  return line.replace(/,\s*([}\]])/g, "$1").trim();
}

function tryParseJsonRelaxed(raw: string): unknown | undefined {
  const cleaned = repairJsonLine(raw);
  if (!cleaned) return undefined;
  try {
    return JSON.parse(cleaned);
  } catch {
    // Fallback: quote unescaped ASCII/CJK inner quotes in simple `"key": "... "..."` values
    try {
      const fixed = cleaned.replace(
        /("[\w-]+"\s*:\s*")((?:[^"\\]|\\.)*)"(\s*[,}\]])/g,
        (_m, p1, body, p3) => `${p1}${body}${p3}`
      );
      return JSON.parse(fixed);
    } catch {
      return undefined;
    }
  }
}

function objectToRecord(obj: Record<string, unknown>): RawRecord {
  const rec: RawRecord = {};
  for (const [k, v] of Object.entries(obj)) {
    const canonical = FIELD_ALIAS[k.toLowerCase()];
    if (!canonical || v === null || v === undefined) continue;
    if (Array.isArray(v)) {
      rec[canonical] = v.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).filter(Boolean);
    } else if (typeof v === "boolean") {
      rec[canonical] = v ? "true" : "false";
    } else {
      rec[canonical] = String(v);
    }
  }
  return rec;
}

function parseJsonFallback(rawCode: string, streaming: boolean): {
  header: RawRecord;
  records: RawRecord[];
} {
  const trimmed = rawCode.trim();
  const header: RawRecord = {};
  const records: RawRecord[] = [];

  // Full JSON object or array
  const whole = tryParseJsonRelaxed(trimmed);
  if (Array.isArray(whole)) {
    for (const item of whole) {
      if (item && typeof item === "object") records.push(objectToRecord(item as Record<string, unknown>));
    }
  } else if (whole && typeof whole === "object") {
    const obj = whole as Record<string, unknown>;
    const listVal =
      obj.items ?? obj.rows ?? obj.records ?? obj.questions ?? obj.cards ?? obj.entries ?? obj.steps;
    if (Array.isArray(listVal)) {
      Object.assign(header, objectToRecord(obj));
      for (const item of listVal) {
        if (item && typeof item === "object") records.push(objectToRecord(item as Record<string, unknown>));
      }
      return { header, records };
    }
  }

  if (records.length > 0) return { header, records };

  // NDJSON line-by-line
  const lines = trimmed.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line || !line.startsWith("{")) continue;
    // During streaming, skip unclosed last line silently
    if (streaming && i === lines.length - 1 && !line.endsWith("}")) continue;
    const parsed = tryParseJsonRelaxed(line);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const rec = objectToRecord(parsed as Record<string, unknown>);
    const isMeta =
      !rec.claim &&
      !rec.aspect &&
      !rec.head &&
      !rec.q &&
      !rec.term &&
      (rec.title || rec.columns || rec.mode || rec.variant || rec.type || rec.kind);
    if (isMeta && Object.keys(header).length === 0) {
      Object.assign(header, rec);
    } else {
      records.push(rec);
    }
  }
  return { header, records };
}

function parseAnswerIndex(raw: string, optionCount: number): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  // Letter A/B/C/D
  const letter = s.match(/^([A-Fa-f])(?:[.)、:\s]|$)/);
  if (letter) {
    const idx = letter[1]!.toUpperCase().charCodeAt(0) - 65;
    if (idx >= 0 && idx < optionCount) return idx;
  }
  // Digit 0-based or 1-based heuristic
  const num = s.match(/^(\d+)(?:[.)、:\s]|$)/);
  if (num) {
    const n = Number.parseInt(num[1]!, 10);
    if (n >= 0 && n < optionCount) return n;
    if (n >= 1 && n <= optionCount) return n - 1;
  }
  return undefined;
}

const DEFAULT_TITLES: Record<SipUiKind, string> = {
  digest: "论据提要",
  compare: "对照辨析",
  sequence: "脉络演进",
  recall: "主动自测",
  lexicon: "概念词源",
};

/**
 * Dual-mode streaming parser for ```` ```sip-ui <kind> ```` blocks.
 * Uses LORS (zero-escape `key: value` records separated by `---`) as primary wire format
 * and falls back seamlessly to relaxed NDJSON / JSON.
 */
export function parseSipUiBlock(
  kindHint: string | undefined,
  rawCode: string,
  streaming: boolean,
  index = 0,
  validator?: SipUiAnchorValidator
): SipUiCard {
  const trimmed = rawCode.trim();
  const isJsonWire = trimmed.startsWith("{") || trimmed.startsWith("[");
  const { header, records } = isJsonWire
    ? parseJsonFallback(rawCode, streaming)
    : parseLorsRecords(rawCode);

  const kind: SipUiKind =
    normalizeSipUiKind(kindHint) ??
    normalizeSipUiKind(getStr(header, "type")) ??
    normalizeSipUiKind(getStr(header, "kind")) ??
    inferKindFromRecords(records) ??
    "digest";

  const title = getStr(header, "title") || DEFAULT_TITLES[kind];
  const contentHash = fnv1aHash(`${kind}|${trimmed}`);
  const id = `sip-ui-${kind}-${index}-${contentHash}`;

  const card: SipUiCard = {
    id,
    kind,
    title,
    contentHash,
    streaming,
    rawCode: trimmed,
    degraded: false,
    fallbackMarkdown: "",
    itemCount: 0,
    wireFormat: isJsonWire ? "json" : "lors",
  };

  if (kind === "digest") {
    const items: SipUiDigestItem[] = [];
    records.forEach((rec, i) => {
      const claim = getStr(rec, "claim") || getStr(rec, "head");
      const evidence = getStr(rec, "evidence");
      const caveat = getStr(rec, "caveat");
      const anchorRaw = [getStr(rec, "anchor"), claim, evidence, caveat].filter(Boolean).join(" ");
      if (!claim && !evidence) return;
      items.push({
        id: `d${i}`,
        claim: stripAnchorTokens(claim || evidence),
        evidence: evidence && claim ? stripAnchorTokens(evidence) : undefined,
        caveat: caveat ? stripAnchorTokens(caveat) : undefined,
        anchors: parseSipUiAnchors(anchorRaw, validator),
      });
    });
    card.digestItems = items;
    card.itemCount = items.length;
    // Anti-Over-Carding: single bare claim with no evidence/caveat/anchor degrades to plain Markdown
    if (
      !streaming &&
      (items.length === 0 ||
        (items.length < 2 && !items[0]!.evidence && !items[0]!.caveat && items[0]!.anchors.length === 0))
    ) {
      card.degraded = true;
    }
  } else if (kind === "compare") {
    let columns = getList(header, "columns");
    const rows: SipUiCompareRow[] = [];
    records.forEach((rec, i) => {
      const aspect = getStr(rec, "aspect") || getStr(rec, "claim") || getStr(rec, "head");
      const cells = getList(rec, "cells");
      const note = getStr(rec, "note") || getStr(rec, "evidence");
      const anchorRaw = [getStr(rec, "anchor"), aspect, note].filter(Boolean).join(" ");
      if (!aspect && cells.length === 0) return;
      const cellAnchors = cells.map((c) => parseSipUiAnchors(c, validator));
      rows.push({
        id: `c${i}`,
        aspect: stripAnchorTokens(aspect || `维度 ${i + 1}`),
        cells: cells.map((c) => stripAnchorTokens(c)),
        cellAnchors,
        note: note ? stripAnchorTokens(note) : undefined,
        anchors: parseSipUiAnchors(anchorRaw, validator),
      });
    });
    if (columns.length === 0) {
      const maxCols = rows.reduce((m, r) => Math.max(m, r.cells.length), 0);
      columns = Array.from({ length: Math.max(2, maxCols) }, (_, idx) => `对象 ${idx + 1}`);
    }
    const columnAnchors = columns.map((col) => parseSipUiAnchors(col, validator));
    card.compareData = {
      columns: columns.map((col) => stripAnchorTokens(col) || col),
      columnAnchors,
      rows,
    };
    card.itemCount = rows.length;
    if (!streaming && rows.length === 0) card.degraded = true;
  } else if (kind === "sequence") {
    const rawVariant = getStr(header, "variant").toLowerCase() || getStr(header, "mode").toLowerCase();
    const variant: SipUiSequenceVariant =
      rawVariant === "time" || rawVariant === "timeline"
        ? "time"
        : rawVariant === "chapter" || rawVariant === "chapters"
          ? "chapter"
          : "step";
    const checkableRaw = getStr(header, "checkable").toLowerCase();
    const checkable =
      checkableRaw === "true" ||
      checkableRaw === "1" ||
      checkableRaw === "yes" ||
      normalizeSipUiKind(kindHint) === "sequence" && rawVariant === "checklist";

    const items: SipUiSequenceItem[] = [];
    records.forEach((rec, i) => {
      const badge = getStr(rec, "badge") || `${i + 1}`;
      const head = getStr(rec, "head") || getStr(rec, "claim");
      const detail = getStr(rec, "evidence") || getStr(rec, "note");
      const anchorRaw = [getStr(rec, "anchor"), badge, head, detail].filter(Boolean).join(" ");
      const anchors = parseSipUiAnchors(anchorRaw, validator);
      const badgeTime = badge.match(/(\d{1,2}:\d{2}(?::\d{2})?)/);
      let timeSec = badgeTime ? parseTimeSec(badgeTime[1]!) : undefined;
      if (
        typeof timeSec === "number" &&
        validator?.mediaDurationSec &&
        validator.mediaDurationSec > 0 &&
        timeSec > validator.mediaDurationSec + 5
      ) {
        timeSec = undefined;
      }
      if (!head && !detail) return;
      items.push({
        id: `s${i}`,
        badge: badge.replace(/^\[|\]$/g, ""),
        head: stripAnchorTokens(head || detail),
        detail: detail && head ? stripAnchorTokens(detail) : undefined,
        timeSec,
        anchors,
      });
    });
    card.sequenceData = { variant, checkable, items };
    card.itemCount = items.length;
    if (!streaming && items.length === 0) card.degraded = true;
  } else if (kind === "recall") {
    const rawMode = getStr(header, "mode").toLowerCase();
    const items: SipUiRecallItem[] = [];
    records.forEach((rec, i) => {
      const q = getStr(rec, "q") || getStr(rec, "claim") || getStr(rec, "head");
      const options = getList(rec, "options");
      const ansRaw = getStr(rec, "answer");
      const explain = getStr(rec, "explain") || getStr(rec, "evidence");
      const term = getStr(rec, "term");
      const hints = getList(rec, "hints");
      const anchorRaw = [getStr(rec, "anchor"), q, explain].filter(Boolean).join(" ");
      if (!q) return;
      const answerIndex = options.length > 0 ? parseAnswerIndex(ansRaw, options.length) : undefined;
      const answerText =
        typeof answerIndex === "number" && options[answerIndex]
          ? options[answerIndex]!
          : ansRaw || explain;
      items.push({
        id: `r${i}`,
        q: stripAnchorTokens(q),
        options: options.map((o) => stripAnchorTokens(o)),
        answerIndex,
        answerText: stripAnchorTokens(answerText),
        hints: hints.map((h) => stripAnchorTokens(h)),
        explain: explain ? stripAnchorTokens(explain) : undefined,
        term: term || undefined,
        anchors: parseSipUiAnchors(anchorRaw, validator),
      });
    });
    const mode: SipUiRecallMode =
      rawMode === "flip" || rawMode === "flashcard" || rawMode === "flashcards"
        ? "flip"
        : rawMode === "cloze"
          ? "cloze"
          : rawMode === "choice" || items.some((it) => it.options.length >= 2)
            ? "choice"
            : "flip";
    card.recallData = { mode, items };
    card.itemCount = items.length;
    if (!streaming && items.length === 0) card.degraded = true;
  } else if (kind === "lexicon") {
    const items: SipUiLexiconItem[] = [];
    records.forEach((rec, i) => {
      const term = getStr(rec, "term") || getStr(rec, "head") || getStr(rec, "claim");
      const pron = getStr(rec, "pron");
      const meaning = getStr(rec, "meaning") || getStr(rec, "evidence");
      const quote = getStr(rec, "quote");
      const nuance = getStr(rec, "nuance") || getStr(rec, "caveat");
      const anchorRaw = [getStr(rec, "anchor"), quote, meaning].filter(Boolean).join(" ");
      if (!term && !meaning) return;
      items.push({
        id: `l${i}`,
        term: stripAnchorTokens(term || "术语"),
        pron: pron || undefined,
        meaning: stripAnchorTokens(meaning),
        quote: quote ? stripAnchorTokens(quote) : undefined,
        nuance: nuance ? stripAnchorTokens(nuance) : undefined,
        anchors: parseSipUiAnchors(anchorRaw, validator),
      });
    });
    card.lexiconItems = items;
    card.itemCount = items.length;
    if (!streaming && items.length === 0) card.degraded = true;
  }

  card.fallbackMarkdown = sipUiToMarkdown(card);
  return card;
}

function inferKindFromRecords(records: RawRecord[]): SipUiKind | null {
  for (const r of records) {
    if (r.q || r.options) return "recall";
    if (r.aspect || r.cells) return "compare";
    if (r.term || r.meaning) return "lexicon";
    if (r.badge) return "sequence";
    if (r.claim) return "digest";
  }
  return null;
}

function formatAnchorsPlain(anchors: SipUiAnchor[]): string {
  if (anchors.length === 0) return "";
  return " " + anchors.map((a) => (a.url ? `[${a.label}](${a.url})` : `[${a.label}]`)).join(" ");
}

/** Deterministic Markdown projection (zero left vertical bars) for copy, notes, and Obsidian export. */
export function sipUiToMarkdown(card: SipUiCard, state?: SipUiUserState): string {
  const lines: string[] = [`### ${card.title}`];
  if (card.kind === "digest" && card.digestItems) {
    card.digestItems.forEach((it, i) => {
      lines.push(`${i + 1}. **${it.claim}**${formatAnchorsPlain(it.anchors)}`);
      if (it.evidence) lines.push(`   ${it.evidence}`);
      if (it.caveat) lines.push(`   边界：${it.caveat}`);
    });
  } else if (card.kind === "compare" && card.compareData) {
    const cols = card.compareData.columns;
    lines.push(`| 维度 | ${cols.join(" | ")} |`);
    lines.push(`| --- | ${cols.map(() => "---").join(" | ")} |`);
    for (const row of card.compareData.rows) {
      const padded = cols.map((_, idx) => row.cells[idx] ?? "—");
      lines.push(`| ${row.aspect} | ${padded.join(" | ")} |`);
    }
  } else if (card.kind === "sequence" && card.sequenceData) {
    for (const it of card.sequenceData.items) {
      const box = card.sequenceData.checkable ? (state?.checked?.[it.id] ? "[x] " : "[ ] ") : "";
      lines.push(`- ${box}**${it.badge}** ${it.head}${formatAnchorsPlain(it.anchors)}`);
      if (it.detail) lines.push(`  ${it.detail}`);
    }
  } else if (card.kind === "recall" && card.recallData) {
    card.recallData.items.forEach((it, i) => {
      const attempt = state?.recall?.[it.id];
      lines.push(`${i + 1}. **${it.q}**`);
      if (it.options.length > 0) {
        it.options.forEach((opt, oi) => {
          const mark = attempt?.selectedIndex === oi ? "（已选）" : "";
          lines.push(`   - ${String.fromCharCode(65 + oi)}. ${opt}${mark}`);
        });
      }
      if (attempt?.revealed) {
        lines.push(`   参考答案：${it.answerText}`);
        if (it.explain) lines.push(`   解析：${it.explain}`);
      }
    });
  } else if (card.kind === "lexicon" && card.lexiconItems) {
    for (const it of card.lexiconItems) {
      const pron = it.pron ? `（${it.pron}）` : "";
      lines.push(`- **${it.term}**${pron}：${it.meaning}${formatAnchorsPlain(it.anchors)}`);
      if (it.quote) lines.push(`  例句：${it.quote}`);
      if (it.nuance) lines.push(`  辨析：${it.nuance}`);
    }
  }
  if (lines.length === 1 && card.rawCode) {
    return card.rawCode;
  }
  return lines.join("\n");
}

/**
 * Deterministic TTS speech projection.
 * Spoiler-safe: for `recall` items that have NOT been revealed in `state`,
 * only the question and options are read aloud — answers and explanations are omitted.
 */
export function sipUiToSpeechText(card: SipUiCard, state?: SipUiUserState): string {
  const parts: string[] = [card.title];
  if (card.kind === "digest" && card.digestItems) {
    card.digestItems.forEach((it, i) => {
      parts.push(`第 ${i + 1} 点：${it.claim}`);
      if (it.evidence) parts.push(it.evidence);
      if (it.caveat) parts.push(`注意边界：${it.caveat}`);
    });
  } else if (card.kind === "compare" && card.compareData) {
    const cols = card.compareData.columns;
    for (const row of card.compareData.rows) {
      const desc = cols.map((c, idx) => `${c}是${row.cells[idx] ?? "未提及"}`).join("，");
      parts.push(`${row.aspect}：${desc}`);
      if (row.note) parts.push(row.note);
    }
  } else if (card.kind === "sequence" && card.sequenceData) {
    for (const it of card.sequenceData.items) {
      parts.push(`${it.badge}，${it.head}`);
      if (it.detail) parts.push(it.detail);
    }
  } else if (card.kind === "recall" && card.recallData) {
    card.recallData.items.forEach((it, i) => {
      parts.push(`第 ${i + 1} 题：${it.q}`);
      if (it.options.length > 0) {
        it.options.forEach((opt, oi) => {
          parts.push(`选项 ${String.fromCharCode(65 + oi)}：${opt}`);
        });
      }
      if (state?.recall?.[it.id]?.revealed) {
        parts.push(`参考答案：${it.answerText}`);
        if (it.explain) parts.push(it.explain);
      }
    });
  } else if (card.kind === "lexicon" && card.lexiconItems) {
    for (const it of card.lexiconItems) {
      parts.push(`${it.term}：${it.meaning}`);
      if (it.nuance) parts.push(`辨析：${it.nuance}`);
    }
  }
  return parts.filter(Boolean).join("。");
}

/** Compact single-block summary safe for injecting into LLM conversation history. */
export function compactSipUiSummary(card: SipUiCard): string {
  const count = card.itemCount;
  const label = DEFAULT_TITLES[card.kind];
  return `（已展示${label}卡片「${card.title}」，共 ${count} 项）`;
}

const SIP_UI_FENCE_RE =
  /^([ \t]{0,3})(`{3,}|~{3,})(sip-ui|sip-digest|sip-compare|sip-sequence|sip-recall|sip-lexicon)([^\n]*)\n([\s\S]*?)^\1\2[ \t]*$/gim;

/**
 * Replaces every ```` ```sip-ui ... ``` ```` block inside a Markdown string with its
 * clean Markdown or spoiler-safe TTS projection.
 */
export function projectMarkdownWithSipUi(
  raw: string,
  mode: "markdown" | "speech",
  getState?: (card: SipUiCard, cardIndex: number) => SipUiUserState | undefined
): string {
  if (!raw || !/sip-(?:ui|digest|compare|sequence|recall|lexicon)/i.test(raw)) {
    return raw;
  }
  let idx = 0;
  return raw.replace(SIP_UI_FENCE_RE, (_m, _indent, _fence, lang, meta, body) => {
    const kindHint =
      lang.toLowerCase() === "sip-ui" ? String(meta || "").trim() : String(lang);
    const card = parseSipUiBlock(kindHint, String(body || ""), false, idx);
    const st = getState?.(card, idx);
    idx += 1;
    return mode === "speech" ? sipUiToSpeechText(card, st) : sipUiToMarkdown(card, st);
  });
}
