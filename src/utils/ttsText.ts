/**
 * [INPUT]: depends on sipApi from ../api/client and unifiedSettings from ../store/appStore
 * [OUTPUT]: exports cleanMarkdownForSpeech, cleanHtmlForSpeech, splitSpeechSentences, extractArticleSpeechSentences, extractAnswerSpeechSentences, packSpeechSentences (cloud 160-char chunks), speechFingerprint, estimateWordMarks, markIndexAtTime, and persistent LRU ttsProgress helpers
 * [POS]: Shared speech text preparation, adaptive chunking (cloud 240 chars vs local 40-char clauses), fingerprint-verified progress resume, and word-timing estimation adapted from qiaomu-audio
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sipApi } from "../api/client";
import { unifiedSettings } from "../store/appStore";

const FENCE = /^\s*(`{3,}|~{3,})/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const FOOTNOTE_DEF = /^\s*\[\^[^\]]+\]:/;
const BLOCK_ID = /\s\^[A-Za-z0-9-]+\s*$/;
const WORD = /[\p{L}\p{N}]/u;

function wikiDisplay(target: string): string {
  const [path, ...rest] = target.split("#");
  const name = (path.split(/[\\/]/).pop() || "").replace(/\.md$/i, "");
  const sub = rest.filter((x) => x && !x.startsWith("^")).join(" ");
  return [name, sub].filter(Boolean).join(" ");
}

function stripInlineMarkdown(s: string, state: { comment: boolean; html: boolean }): string {
  let out = "";
  for (let i = 0; i < s.length; ) {
    const rest = s.slice(i);
    if (state.comment) {
      const end = s.indexOf("%%", i);
      if (end < 0) return out;
      state.comment = false;
      i = end + 2;
      continue;
    }
    if (state.html) {
      const end = s.indexOf("-->", i);
      if (end < 0) return out;
      state.html = false;
      i = end + 3;
      continue;
    }
    if (rest.startsWith("%%")) {
      state.comment = true;
      i += 2;
      continue;
    }
    if (rest.startsWith("<!--")) {
      state.html = true;
      i += 4;
      continue;
    }
    if (s[i] === "\\" && /[\\`*_{}[\]()#+\-.!|~=$<>]/.test(s[i + 1] || "")) {
      out += s[i + 1];
      i += 2;
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest))) {
      out += m[2];
      i += m[0].length;
      continue;
    }
    // Skip inline LaTeX math ($...$)
    if ((m = /^\$(?=\S)[^$\n]*?\S\$(?!\d)/.exec(rest))) {
      i += m[0].length;
      continue;
    }
    // Skip image / embed syntax
    if ((m = /^!\[\[[^\]\n]*\]\]/.exec(rest)) || (m = /^!\[[^\]\n]*\]\([^)\n]*\)/.exec(rest))) {
      i += m[0].length;
      continue;
    }
    // Wikilink: speak alias or clean note name
    if ((m = /^\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/.exec(rest))) {
      out += m[2] !== undefined ? stripInlineMarkdown(m[2], state) : wikiDisplay(m[1]);
      i += m[0].length;
      continue;
    }
    // Skip footnote ref
    if ((m = /^\[\^[^\]\n]+\]/.exec(rest))) {
      i += m[0].length;
      continue;
    }
    // Markdown link: speak display text only
    if ((m = /^\[([^\]\n]+)\](\([^)\n]*\)|\[[^\]\n]*\])/.exec(rest))) {
      out += stripInlineMarkdown(m[1], state);
      i += m[0].length;
      continue;
    }
    // Skip bare URLs
    if ((m = /^<https?:\/\/[^>\s]+>/.exec(rest)) || (m = /^https?:\/\/[^\s<>()]+/.exec(rest))) {
      i += m[0].length;
      continue;
    }
    // Skip inline HTML tags
    if ((m = /^<\/?[A-Za-z][^>\n]*>/.exec(rest))) {
      i += m[0].length;
      continue;
    }
    // Skip inline #tags
    if (
      s[i] === "#" &&
      (i === 0 || /\s/.test(s[i - 1])) &&
      (m = /^#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*/u.exec(rest))
    ) {
      i += m[0].length;
      continue;
    }
    if ((m = /^(\*\*|__|~~|==)/.exec(rest))) {
      i += 2;
      continue;
    }
    if (s[i] === "*") {
      i++;
      continue;
    }
    if (s[i] === "_" && (!WORD.test(s[i - 1] || "") || !WORD.test(s[i + 1] || ""))) {
      i++;
      continue;
    }
    out += s[i];
    i++;
  }
  return out;
}

/**
 * Cleans Markdown into speakable plain text: skips YAML frontmatter, code fences,
 * LaTeX blocks, comments, embeds, URLs, and table rules; speaks link labels only.
 */
export function cleanMarkdownForSpeech(source: string): string {
  const rawLines = String(source || "").split(/\r?\n/);
  const state = { comment: false, html: false };
  let fence: string | null = null;
  let math = false;
  let i = 0;
  let paragraph = false;
  let out = "";

  const breakBlock = () => {
    if (out && !out.endsWith("\n")) out += "\n";
  };

  if (/^---\s*$/.test(rawLines[0] || "")) {
    for (i = 1; i < rawLines.length && !/^(---|\.\.\.)\s*$/.test(rawLines[i]); i++);
    i++;
  }

  for (; i < rawLines.length; i++) {
    const text = rawLines[i];
    if (fence) {
      if (new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`).test(text)) fence = null;
      continue;
    }
    const f = FENCE.exec(text);
    if (f && !state.comment && !state.html) {
      fence = f[1];
      breakBlock();
      paragraph = false;
      continue;
    }
    if (math) {
      if (text.includes("$$")) math = false;
      continue;
    }
    if (/^\s*\$\$/.test(text) && !state.comment) {
      if (!/\$\$.*\$\$/.test(text.trim().slice(2)) && !/^\s*\$\$.+\$\$\s*$/.test(text)) {
        math = true;
      }
      breakBlock();
      paragraph = false;
      continue;
    }
    if (!text.trim() || HR.test(text) || TABLE_RULE.test(text) || FOOTNOTE_DEF.test(text)) {
      if (!state.comment && !state.html) {
        breakBlock();
        paragraph = false;
        continue;
      }
    }

    let line = text.replace(BLOCK_ID, "");
    let start = 0;
    let separate = false;
    const quote = /^(\s*>\s?)+/.exec(line);
    if (quote) start = quote[0].length;
    const callout = /^\[![^\]]+\][+-]?\s*/.exec(line.slice(start));
    if (callout) {
      start += callout[0].length;
      separate = true;
    }
    const heading = /^\s{0,3}#{1,6}\s+/.exec(line.slice(start));
    if (heading) {
      start += heading[0].length;
      separate = true;
      line = line.replace(/\s#+\s*$/, "");
    }
    const list = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[.\]\s+)?/.exec(line.slice(start));
    if (list) {
      start += list[0].length;
      separate = true;
    }
    const table = /^\s*\|/.test(line.slice(start));
    if (table) separate = true;

    if (separate || !paragraph) breakBlock();
    else if (out && !/\s$/.test(out)) out += " ";

    if (table) {
      const cells = line.slice(start).split(/(?<!\\)\|/);
      const spokenCells = cells
        .map((c) => stripInlineMarkdown(c, state).trim())
        .filter(Boolean);
      out += spokenCells.join("，");
    } else {
      out += stripInlineMarkdown(line.slice(start), state);
    }

    paragraph = !separate;
    if (separate) breakBlock();
  }
  return out;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    });
}

export function cleanHtmlForSpeech(html: string): string {
  if (!html) return "";
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|svg|math|nav|noscript|pre|figcaption|rt|rp)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|blockquote|tr|section|article|header|footer|dd|dt)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, "，")
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/[^\s<>()]+/g, "");
  return decodeHtmlEntities(stripped)
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

/** Max characters per synthesized chunk after packing; local models keep their short clauses. */
export function packLengthForEngine(engine: string): number {
  return engine === "local" ? 0 : 160;
}

/**
 * Packs consecutive short sentences into larger chunks so cloud TTS makes fewer requests
 * and the player crosses fewer segment boundaries (each clip carries its own lead/tail silence).
 */
export function packSpeechSentences(sentences: string[], maxLength: number): string[] {
  if (maxLength <= 0) return sentences;
  const out: string[] = [];
  let buf = "";
  for (const s of sentences) {
    if (!buf) {
      buf = s;
      continue;
    }
    // Headings and list items carry no terminal punctuation: add one so the voice still pauses.
    const cjk = /[\u3000-\u303f\uff00-\uffef\u4e00-\u9fff]$/.test(buf);
    const ended = /[。！？.!?；;：:，,、…」』"”'’）)]$/.test(buf);
    const sep = ended ? (cjk ? "" : " ") : cjk ? "。" : ". ";
    if (buf.length + sep.length + s.length <= maxLength) buf += sep + s;
    else {
      out.push(buf);
      buf = s;
    }
  }
  if (buf) out.push(buf);
  return out;
}

export function chunkingForEngine(engine: string): { maxLength: number; clauses: boolean } {
  return engine === "local"
    ? { maxLength: 40, clauses: true }
    : { maxLength: 240, clauses: false };
}

export function splitSpeechSentences(
  text: string,
  options: { maxLength?: number; clauses?: boolean } = {}
): string[] {
  const maxLength = options.maxLength ?? 240;
  const clauses = options.clauses ?? false;
  const result: string[] = [];
  const paragraphs = String(text || "").split(/\n+/);

  const segmenter =
    typeof Intl !== "undefined" && typeof (Intl as unknown as { Segmenter?: unknown }).Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "sentence" })
      : null;

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const pieces = segmenter
      ? Array.from(segmenter.segment(trimmed), (x) => x.segment)
      : trimmed.match(/[^。！？.!?\n]+[。！？.!?\n]*|[。！？.!?\n]+/gu) || [];
    const sentences = clauses
      ? pieces.flatMap((piece) => piece.match(/[^，,；;]+[，,；;]*|[，,；;]+/gu) || [])
      : pieces;

    for (const sentence of sentences) {
      let rest = sentence;
      while (rest.length > 0) {
        let len = Math.min(maxLength, rest.length);
        if (len < rest.length && /[\uD800-\uDBFF]/.test(rest[len - 1])) len--;
        const raw = rest.slice(0, len).replace(/\s+/g, " ").trim();
        if (raw && WORD.test(raw)) result.push(raw);
        rest = rest.slice(len);
      }
    }
  }
  return result;
}

export function extractArticleSpeechSentences(
  raw: string,
  opts: { isHtml?: boolean; title?: string; engine?: string } = {}
): string[] {
  const cleaned = opts.isHtml ? cleanHtmlForSpeech(raw) : cleanMarkdownForSpeech(raw);
  const { maxLength, clauses } = chunkingForEngine(opts.engine || "edge");
  const body = packSpeechSentences(
    splitSpeechSentences(cleaned, { maxLength, clauses }),
    packLengthForEngine(opts.engine || "edge")
  );
  const title = (opts.title || "").replace(/\s+/g, " ").trim();
  if (title && WORD.test(title)) {
    // Avoid duplicating title if the first sentence is identical
    if (!body[0] || !body[0].startsWith(title)) {
      return [title, ...body];
    }
  }
  return body;
}

/** Speakable sentences for an AI chat answer: drops artifact/code fences, keeps prose only. */
export function extractAnswerSpeechSentences(markdown: string, engine = "edge"): string[] {
  const { maxLength, clauses } = chunkingForEngine(engine);
  return packSpeechSentences(
    splitSpeechSentences(cleanMarkdownForSpeech(markdown), { maxLength, clauses }),
    packLengthForEngine(engine)
  );
}

// ── Fingerprint & Persistent Progress (LRU 500, no article text stored) ──────

export interface TtsProgressEntry {
  fingerprint: string;
  index: number;
  ended?: boolean;
  at: number;
}

const memoryProgress = new Map<string, TtsProgressEntry>();
let progressSaveTimer: ReturnType<typeof setTimeout> | null = null;

export function speechFingerprint(text: string): string {
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = Math.imul(b, 33) ^ c;
  }
  return `${text.length}-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

function readStoredProgressMap(): Record<string, TtsProgressEntry> {
  const sub = (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>;
  const raw = sub.ttsProgress;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as Record<string, TtsProgressEntry>;
}

export function getSavedTtsIndex(key: string, fingerprint: string, totalLines: number): number {
  const entry = memoryProgress.get(key) ?? readStoredProgressMap()[key];
  if (!entry || entry.fingerprint !== fingerprint || entry.ended) return 0;
  if (!Number.isSafeInteger(entry.index) || entry.index < 0 || entry.index >= totalLines) return 0;
  return entry.index;
}

export function rememberTtsProgress(
  key: string,
  fingerprint: string,
  index: number,
  ended = false,
  immediate = false
): void {
  const entry: TtsProgressEntry = {
    fingerprint,
    index: Math.max(0, Math.trunc(index)),
    ended,
    at: Date.now(),
  };
  memoryProgress.set(key, entry);
  if (memoryProgress.size > 500) {
    const first = memoryProgress.keys().next().value;
    if (first !== undefined) memoryProgress.delete(first);
  }

  const flush = () => {
    progressSaveTimer = null;
    const u = unifiedSettings();
    if (!u) return;
    const nextMap: Record<string, TtsProgressEntry> = { ...readStoredProgressMap() };
    for (const [k, v] of memoryProgress.entries()) {
      nextMap[k] = v;
    }
    const sortedKeys = Object.keys(nextMap).sort(
      (a, b) => (nextMap[b]?.at || 0) - (nextMap[a]?.at || 0)
    );
    for (const old of sortedKeys.slice(500)) {
      delete nextMap[old];
    }
    void sipApi
      .saveSettings({
        subcast: {
          ...u.subcast,
          ttsProgress: nextMap,
        },
      })
      .then((saved) => unifiedSettings.set(saved))
      .catch(() => {
        // Non-fatal: keep memory mirror intact
      });
  };

  if (progressSaveTimer) clearTimeout(progressSaveTimer);
  if (immediate) flush();
  else progressSaveTimer = setTimeout(flush, 900);
}

// ── Word-Level Timing Estimation (adapted from qiaomu-audio timing.js) ───────

export interface WordMark {
  s: number;
  e: number;
  from: number;
  to: number;
}

const PAUSE_RE = /[，、；;,:：]/u;
const STOP_RE = /[。！？.!?…\n]/u;
const CLOSE_RE = /["'”’）)」』】》]/u;

export function estimateWordMarks(text: string, duration: number, start = 0): WordMark[] {
  if (!(duration > 0) || !text) return [];
  const tokens: { s: number; e: number; weight: number }[] = [];
  const re = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]|[\p{L}\p{N}'’_-]+|[^\s]/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const value = m[0];
    const s = m.index;
    const e = s + value.length;
    const last = tokens[tokens.length - 1];
    if (/^[\p{P}\p{S}]$/u.test(value) && last) {
      last.e = e;
      last.weight += STOP_RE.test(value) ? 2.2 : PAUSE_RE.test(value) ? 1.2 : CLOSE_RE.test(value) ? 0 : 0.4;
      continue;
    }
    const cjk = /^[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]$/u.test(value);
    tokens.push({ s, e, weight: cjk ? 1 : 1.3 + 0.18 * value.length });
  }
  const total = tokens.reduce((sum, x) => sum + x.weight, 0);
  if (!total) return [];
  let at = start;
  return tokens.map((x) => {
    const from = at;
    at += (duration * x.weight) / total;
    return { s: x.s, e: x.e, from, to: at };
  });
}

export function markIndexAtTime(marks: WordMark[], t: number): number {
  let low = 0;
  let high = marks.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (marks[mid].from <= t) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}
