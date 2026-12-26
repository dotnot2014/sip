/**
 * [INPUT]: 页面文字节点、Sip 生词索引和真实选区。
 * [OUTPUT]: 标注生词，按命中位置返回语境和短语候选。
 * [POS]: 词卡、高亮和视频学习共用的定位入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readSelectionAnchor, extractSentenceAround } from "./selectionAnchor.ts";
export { extractSentenceAround } from "./selectionAnchor.ts";
import type { VocabHighlightStyle, VocabIndexItem } from "./types.ts";

const HIGHLIGHT_STYLE_ID = "sip-ext-vocab-highlight-style";
const HL_NEW = "sip-vocab-new";
const HL_LEARNING = "sip-vocab-learning";
const HL_DUE = "sip-vocab-due";
const WORD_TOKEN_RE = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;

const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "CODE",
  "PRE",
  "KBD",
  "SAMP",
  "TEXTAREA",
  "INPUT",
  "SELECT",
  "OPTION",
  "SVG",
  "MATH",
]);

export interface TextVocabHit {
  start: number;
  end: number;
  surface: string;
  item: VocabIndexItem;
}

export function buildVocabLookupMap(items: VocabIndexItem[]): Map<string, VocabIndexItem> {
  const map = new Map<string, VocabIndexItem>();
  for (const item of items) {
    if (item.mastered) continue;
    const base = item.word.trim().toLowerCase();
    if (base && base.length >= 2) {
      map.set(base, item);
    }
    for (const form of item.forms ?? []) {
      const f = form.trim().toLowerCase();
      if (f && f.length >= 2 && !map.has(f)) {
        map.set(f, item);
      }
    }
  }
  return map;
}

export function scanTextForVocabHits(
  text: string,
  lookupMap: Map<string, VocabIndexItem>,
): TextVocabHit[] {
  if (!text || lookupMap.size === 0) return [];
  const hits: TextVocabHit[] = [];
  WORD_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = WORD_TOKEN_RE.exec(text)) !== null) {
    const surface = m[0];
    const item = lookupMap.get(surface.toLowerCase());
    if (item) {
      hits.push({
        start: m.index,
        end: m.index + surface.length,
        surface,
        item,
      });
    }
  }
  return hits;
}

export function buildVocabHighlightCss(style: VocabHighlightStyle): string {
  if (style === "tint") {
    return `
      ::highlight(${HL_NEW}) {
        background-color: rgba(245, 158, 11, 0.2);
        color: inherit;
        text-decoration: none;
      }
      ::highlight(${HL_LEARNING}) {
        background-color: rgba(59, 130, 246, 0.14);
        color: inherit;
        text-decoration: none;
      }
      ::highlight(${HL_DUE}) {
        background-color: rgba(233, 111, 26, 0.22);
        color: inherit;
        text-decoration: none;
      }
    `;
  }
  if (style === "wavy") {
    return `
      ::highlight(${HL_NEW}) {
        background-color: rgba(245, 158, 11, 0.24);
        color: inherit;
        text-decoration: underline;
        text-decoration-color: rgba(217, 119, 6, 0.65);
        text-decoration-thickness: 1.5px;
      }
      ::highlight(${HL_LEARNING}) {
        background-color: rgba(59, 130, 246, 0.16);
        color: inherit;
        text-decoration: underline;
        text-decoration-style: dotted;
        text-decoration-color: rgba(59, 130, 246, 0.55);
      }
      ::highlight(${HL_DUE}) {
        background-color: rgba(233, 111, 26, 0.24);
        color: inherit;
        text-decoration: underline;
        text-decoration-style: wavy;
        text-decoration-color: rgba(233, 111, 26, 0.85);
        text-decoration-thickness: 1.5px;
      }
    `;
  }
  return `
    ::highlight(${HL_NEW}) {
      background-color: transparent;
      color: inherit;
      text-decoration: underline;
      text-decoration-color: rgba(217, 119, 6, 0.58);
      text-decoration-thickness: 1.5px;
    }
    ::highlight(${HL_LEARNING}) {
      background-color: transparent;
      color: inherit;
      text-decoration: underline;
      text-decoration-style: dotted;
      text-decoration-color: rgba(59, 130, 246, 0.52);
      text-decoration-thickness: 1.5px;
    }
    ::highlight(${HL_DUE}) {
      background-color: transparent;
      color: inherit;
      text-decoration: underline;
      text-decoration-color: rgba(233, 111, 26, 0.78);
      text-decoration-thickness: 1.5px;
    }
  `;
}

function ensureHighlightStyles(style: VocabHighlightStyle = "underline"): void {
  const css = buildVocabHighlightCss(style);
  const existing = document.getElementById(HIGHLIGHT_STYLE_ID);
  if (existing) {
    existing.textContent = css;
    return;
  }
  const el = document.createElement("style");
  el.id = HIGHLIGHT_STYLE_ID;
  el.textContent = css;
  (document.head ?? document.documentElement).appendChild(el);
}

type HighlightRegistry = {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
};

function getHighlightRegistry(): HighlightRegistry | null {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  return css?.highlights ?? null;
}

function getHighlightConstructor(): (new (...ranges: Range[]) => unknown) | null {
  const ctor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  return typeof ctor === "function" ? ctor : null;
}

function shouldSkipNode(node: Node): boolean {
  let el = node.parentElement;
  while (el) {
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.classList?.contains("sip-ext-root") || el.classList?.contains("sip-ext-tr")) return true;
    if (el.getAttribute?.("contenteditable") === "true") return true;
    el = el.parentElement;
  }
  return false;
}

export class VocabHighlighter {
  private enabled = true;
  private style: VocabHighlightStyle = "underline";
  private lookupMap = new Map<string, VocabIndexItem>();
  private mutationObserver: MutationObserver | null = null;
  private debounceTimer: number | null = null;
  private lastHitCount = 0;

  setStyle(style: VocabHighlightStyle): void {
    this.style = style;
    ensureHighlightStyles(this.style);
  }

  setItems(items: VocabIndexItem[]): void {
    this.lookupMap = buildVocabLookupMap(items);
    if (this.enabled) {
      this.apply();
    }
  }

  getLookupMap(): Map<string, VocabIndexItem> {
    return this.lookupMap;
  }

  getLastHitCount(): number {
    return this.lastHitCount;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.apply();
      this.observe();
    } else {
      this.clear();
      this.disconnect();
    }
  }

  clear(): void {
    const reg = getHighlightRegistry();
    reg?.delete(HL_NEW);
    reg?.delete(HL_LEARNING);
    reg?.delete(HL_DUE);
    this.lastHitCount = 0;
  }

  apply(): number {
    if (!this.enabled || !document.body) {
      this.clear();
      return 0;
    }
    const reg = getHighlightRegistry();
    const HighlightCtor = getHighlightConstructor();
    if (!reg || !HighlightCtor) return 0;
    ensureHighlightStyles(this.style);

    const newRanges: Range[] = [];
    const learningRanges: Range[] = [];
    const dueRanges: Range[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const MAX_RANGES = 800;
    let totalHits = 0;

    let node: Node | null;
    while ((node = walker.nextNode()) !== null && totalHits < MAX_RANGES) {
      if (shouldSkipNode(node)) continue;
      const text = node.nodeValue ?? "";
      if (text.length < 3 || !/[A-Za-z]/.test(text)) continue;
      const hits = scanTextForVocabHits(text, this.lookupMap);
      for (const hit of hits) {
        if (totalHits >= MAX_RANGES) break;
        const range = document.createRange();
        try {
          range.setStart(node, hit.start);
          range.setEnd(node, hit.end);
          if (hit.item.due) {
            dueRanges.push(range);
          } else if (hit.item.mastery <= 2) {
            newRanges.push(range);
          } else {
            learningRanges.push(range);
          }
          totalHits += 1;
        } catch {
          // Ignore invalid DOM ranges on mutating nodes
        }
      }
    }

    if (newRanges.length > 0) {
      reg.set(HL_NEW, new HighlightCtor(...newRanges));
    } else {
      reg.delete(HL_NEW);
    }
    if (learningRanges.length > 0) {
      reg.set(HL_LEARNING, new HighlightCtor(...learningRanges));
    } else {
      reg.delete(HL_LEARNING);
    }
    if (dueRanges.length > 0) {
      reg.set(HL_DUE, new HighlightCtor(...dueRanges));
    } else {
      reg.delete(HL_DUE);
    }

    this.lastHitCount = totalHits;
    return totalHits;
  }

  findVocabAtPoint(
    x: number,
    y: number,
  ): { surface: string; sentence: string; rect: DOMRect; item: VocabIndexItem } | null {
    if (this.lookupMap.size === 0) return null;
    const hit = wordAtPoint(x, y);
    if (!hit) return null;
    const item = this.lookupMap.get(hit.word.toLowerCase());
    if (!item) return null;
    return { surface: hit.word, sentence: hit.sentence, rect: hit.rect, item };
  }

  private observe(): void {
    if (this.mutationObserver || !document.body) return;
    this.mutationObserver = new MutationObserver(() => {
      if (!this.enabled) return;
      if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
      this.debounceTimer = window.setTimeout(() => {
        this.debounceTimer = null;
        this.apply();
      }, 450);
    });
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  private disconnect(): void {
    this.mutationObserver?.disconnect();
    this.mutationObserver = null;
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }
}

/**
 * Extracts 2-word and 3-word surrounding phrase candidates around `targetWord`
 * to detect phrasal verbs / idioms such as "break down", "come up with", "in light of".
 */
export function extractPhraseCandidates(sentence: string, targetWord: string): string[] {
  const cleanWord = (targetWord ?? "").trim().toLowerCase();
  if (!cleanWord || cleanWord.includes(" ")) return [];
  const words = (sentence ?? "")
    .split(/\s+/)
    .map((w) => w.replace(/^[^A-Za-z'-]+|[^A-Za-z'-]+$/g, "").toLowerCase())
    .filter(Boolean);
  const idx = words.findIndex((w) => w === cleanWord);
  if (idx < 0) return [];
  const out: string[] = [];
  const push = (s: string) => {
    if (s.includes(" ") && !out.includes(s)) out.push(s);
  };
  if (idx + 2 < words.length) push(`${words[idx]} ${words[idx + 1]} ${words[idx + 2]}`);
  if (idx + 1 < words.length) push(`${words[idx]} ${words[idx + 1]}`);
  if (idx >= 1 && idx + 1 < words.length) push(`${words[idx - 1]} ${words[idx]} ${words[idx + 1]}`);
  if (idx >= 1) push(`${words[idx - 1]} ${words[idx]}`);
  if (idx >= 2) push(`${words[idx - 2]} ${words[idx - 1]} ${words[idx]}`);
  return out.slice(0, 6);
}

export function wordAtPoint(
  x: number,
  y: number,
): { word: string; sentence: string; prefix: string; suffix: string; rect: DOMRect } | null {
  let textNode: Node | null = null;
  let offset = 0;

  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof doc.caretRangeFromPoint === "function") {
    const r = doc.caretRangeFromPoint(x, y);
    if (r) {
      textNode = r.startContainer;
      offset = r.startOffset;
    }
  } else if (typeof doc.caretPositionFromPoint === "function") {
    const pos = doc.caretPositionFromPoint(x, y);
    if (pos) {
      textNode = pos.offsetNode;
      offset = pos.offset;
    }
  }

  if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return null;
  if (shouldSkipNode(textNode)) return null;
  const text = textNode.nodeValue ?? "";
  if (!text) return null;

  let start = offset;
  let end = offset;
  const isWordChar = (c: string) => /[A-Za-z'’-]/.test(c);
  while (start > 0 && isWordChar(text[start - 1])) start -= 1;
  while (end < text.length && isWordChar(text[end])) end += 1;
  const raw = text.slice(start, end).replace(/^['’-]+|['’-]+$/g, "");
  if (raw.length < 2 || raw.length > 40 || !/^[A-Za-z]+(?:['’-][A-Za-z]+)*$/.test(raw)) {
    return null;
  }

  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  const rect = range.getBoundingClientRect();
  if (
    x < rect.left - 4 ||
    x > rect.right + 4 ||
    y < rect.top - 4 ||
    y > rect.bottom + 4
  ) {
    return null;
  }
  const anchor = readSelectionAnchor(range);
  return anchor ? { word: raw, sentence: anchor.sentence, prefix: anchor.prefix, suffix: anchor.suffix, rect } : null;
}
