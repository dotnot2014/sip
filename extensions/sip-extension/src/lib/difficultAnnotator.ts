/**
 * [INPUT]: 页面原文、词汇难度设置和 Sip 生词扫描结果。
 * [OUTPUT]: 为命中词添加行内释义或高亮，点击后提供命中语境。
 * [POS]: 让内容脚本按用户设置叠加词汇提示。查词仍由选区卡完成。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import type { DifficultMode, EnglishLevel, ScannedWordItem } from "./types.ts";
import { extractSentenceAround, wordAtPoint } from "./vocabHighlighter.ts";

const DIFF_STYLE_ID = "sip-ext-difficult-style";
const GLOSS_CLASS = "sip-ext-gloss";
const HL_DIFFICULT = "sip-difficult-word";
const WORD_RE = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;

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
  "NAV",
  "HEADER",
  "FOOTER",
  "BUTTON",
]);

function conciseGloss(meaning: string): string {
  const first = (meaning || "")
    .replace(/^[a-z]{1,4}\.\s*/i, "")
    .split(/[,，;；/\n]/)[0]
    .trim();
  return first.length > 10 ? first.slice(0, 10) : first;
}

function shouldSkipNode(node: Node): boolean {
  let el = node.parentElement;
  while (el) {
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (
      el.classList?.contains("sip-ext-root") ||
      el.classList?.contains("sip-ext-tr") ||
      el.classList?.contains(GLOSS_CLASS)
    ) {
      return true;
    }
    if (el.getAttribute?.("contenteditable") === "true") return true;
    el = el.parentElement;
  }
  return false;
}

function ensureDifficultStyles(): void {
  if (document.getElementById(DIFF_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = DIFF_STYLE_ID;
  style.textContent = `
    .${GLOSS_CLASS} {
      display: inline;
      margin-left: 3px;
      margin-right: 1px;
      padding: 0 5px;
      border-radius: 5px;
      font-size: 0.78em;
      font-weight: 500;
      line-height: 1.3;
      color: #1e40af;
      background: rgba(59, 130, 246, 0.1);
      cursor: pointer;
      vertical-align: baseline;
      user-select: none;
      -webkit-user-select: none;
      font-family: "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
      transition: background-color 0.12s ease;
    }
    .${GLOSS_CLASS}:hover {
      background: rgba(59, 130, 246, 0.2);
    }
    @media (prefers-color-scheme: dark) {
      .${GLOSS_CLASS} {
        color: #93c5fd;
        background: rgba(59, 130, 246, 0.2);
      }
      .${GLOSS_CLASS}:hover {
        background: rgba(59, 130, 246, 0.32);
      }
    }
    ::highlight(${HL_DIFFICULT}) {
      background-color: rgba(59, 130, 246, 0.12);
      text-decoration: underline;
      text-decoration-style: dotted;
      text-decoration-color: rgba(59, 130, 246, 0.55);
      text-underline-offset: 2px;
    }
  `;
  (document.head ?? document.documentElement).appendChild(style);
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

export class DifficultAnnotator {
  private level: EnglishLevel = "off";
  private mode: DifficultMode = "inline";
  private itemsMap = new Map<string, ScannedWordItem>();
  private lastHitCount = 0;
  private scanSeq = 0;
  private onWordClick: (opts: {
    word: string;
    sentence: string;
    rect: DOMRect;
  }) => void;

  constructor(onWordClick: DifficultAnnotator["onWordClick"]) {
    this.onWordClick = onWordClick;
  }

  getLastHitCount(): number {
    return this.lastHitCount;
  }

  setConfig(level: EnglishLevel, mode: DifficultMode): void {
    const changed = level !== this.level || mode !== this.mode;
    this.level = level;
    this.mode = mode;
    if (level === "off") {
      this.clear();
      return;
    }
    if (changed) {
      void this.refresh();
    }
  }

  removeLemma(lemma: string): void {
    const key = lemma.trim().toLowerCase();
    if (!key) return;
    this.itemsMap.delete(key);
    document.querySelectorAll<HTMLElement>(`.${GLOSS_CLASS}`).forEach((el) => {
      if ((el.dataset.sipLemma ?? "").toLowerCase() === key) {
        el.remove();
      }
    });
    if (this.mode === "highlight") {
      this.renderHighlightMode();
    }
  }

  clear(): void {
    this.scanSeq += 1;
    document.querySelectorAll(`.${GLOSS_CLASS}`).forEach((el) => el.remove());
    getHighlightRegistry()?.delete(HL_DIFFICULT);
    this.itemsMap.clear();
    this.lastHitCount = 0;
  }

  async refresh(): Promise<number> {
    this.clear();
    if (this.level === "off" || !document.body) return 0;
    const seq = ++this.scanSeq;
    const text = this.collectReadableText();
    if (text.length < 20) return 0;

    try {
      const res = await sendBgMessage<{
        ok?: boolean;
        words?: ScannedWordItem[];
      }>({
        type: "SIP_SCAN_DIFFICULT",
        text,
        level: this.level,
      });
      if (seq !== this.scanSeq || !res?.ok || !Array.isArray(res.words)) return 0;
      const map = new Map<string, ScannedWordItem>();
      for (const w of res.words) {
        if (w.kind !== "difficult" || !w.meaning.trim()) continue;
        map.set(w.surface.toLowerCase(), w);
        map.set(w.lemma.toLowerCase(), w);
      }
      this.itemsMap = map;
      if (map.size === 0) return 0;
      ensureDifficultStyles();
      if (this.mode === "inline") {
        this.lastHitCount = this.renderInlineMode();
      } else {
        this.lastHitCount = this.renderHighlightMode();
      }
      return this.lastHitCount;
    } catch {
      return 0;
    }
  }

  findDifficultAtPoint(
    x: number,
    y: number,
  ): { surface: string; sentence: string; rect: DOMRect; item: ScannedWordItem } | null {
    if (this.itemsMap.size === 0) return null;
    const hit = wordAtPoint(x, y);
    if (!hit) return null;
    const item = this.itemsMap.get(hit.word.toLowerCase());
    if (!item) return null;
    return { surface: hit.word, sentence: hit.sentence, rect: hit.rect, item };
  }

  private collectReadableText(): string {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    let totalLen = 0;
    const MAX_LEN = 38_000;
    let node: Node | null;
    while ((node = walker.nextNode()) !== null && totalLen < MAX_LEN) {
      if (shouldSkipNode(node)) continue;
      const v = (node.nodeValue ?? "").trim();
      if (v.length < 4 || !/[A-Za-z]/.test(v)) continue;
      parts.push(v);
      totalLen += v.length + 1;
    }
    return parts.join(" ");
  }

  private renderInlineMode(): number {
    const annotatedLemmas = new Set<string>();
    const insertions: Array<{ node: Text; end: number; item: ScannedWordItem; surface: string }> = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const MAX_GLOSSES = 80;

    let node: Node | null;
    while ((node = walker.nextNode()) !== null && annotatedLemmas.size < MAX_GLOSSES) {
      if (shouldSkipNode(node)) continue;
      const text = node.nodeValue ?? "";
      if (text.length < 4 || !/[A-Za-z]/.test(text)) continue;
      WORD_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = WORD_RE.exec(text)) !== null) {
        const surface = m[0];
        const item = this.itemsMap.get(surface.toLowerCase());
        if (!item) continue;
        const lemmaKey = item.lemma.toLowerCase();
        if (annotatedLemmas.has(lemmaKey)) continue;
        annotatedLemmas.add(lemmaKey);
        insertions.push({
          node: node as Text,
          end: m.index + surface.length,
          item,
          surface,
        });
        if (annotatedLemmas.size >= MAX_GLOSSES) break;
      }
    }

    // Apply in reverse document order so offsets within the same text node remain valid!
    for (let i = insertions.length - 1; i >= 0; i -= 1) {
      const { node: textNode, end, item, surface } = insertions[i];
      try {
        const parent = textNode.parentNode;
        if (!parent) continue;
        const after = textNode.splitText(end);
        const gloss = document.createElement("span");
        gloss.className = GLOSS_CLASS;
        gloss.dataset.sipLemma = item.lemma;
        gloss.textContent = conciseGloss(item.meaning);
        gloss.title = item.meaning;
        gloss.addEventListener("click", (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          const blockText = (parent.textContent ?? surface).replace(/\s+/g, " ");
          const idx = blockText.indexOf(surface);
          const sentence =
            idx >= 0 ? extractSentenceAround(blockText, idx, idx + surface.length) : surface;
          this.onWordClick({
            word: surface,
            sentence,
            rect: gloss.getBoundingClientRect(),
          });
        });
        parent.insertBefore(gloss, after);
      } catch {
        // Ignore mutating DOM nodes
      }
    }
    return insertions.length;
  }

  private renderHighlightMode(): number {
    const reg = getHighlightRegistry();
    const HighlightCtor = getHighlightConstructor();
    if (!reg || !HighlightCtor) return 0;
    const ranges: Range[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const MAX_RANGES = 400;
    let node: Node | null;
    while ((node = walker.nextNode()) !== null && ranges.length < MAX_RANGES) {
      if (shouldSkipNode(node)) continue;
      const text = node.nodeValue ?? "";
      if (text.length < 4 || !/[A-Za-z]/.test(text)) continue;
      WORD_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = WORD_RE.exec(text)) !== null && ranges.length < MAX_RANGES) {
        const item = this.itemsMap.get(m[0].toLowerCase());
        if (!item) continue;
        try {
          const r = document.createRange();
          r.setStart(node, m.index);
          r.setEnd(node, m.index + m[0].length);
          ranges.push(r);
        } catch {
          // Ignore invalid range
        }
      }
    }
    if (ranges.length > 0) {
      reg.set(HL_DIFFICULT, new HighlightCtor(...ranges));
    } else {
      reg.delete(HL_DIFFICULT);
    }
    return ranges.length;
  }
}
