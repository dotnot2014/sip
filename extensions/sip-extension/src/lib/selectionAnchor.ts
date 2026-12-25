/**
 * [INPUT]: 浏览器真实 Range，原文文字节点和前后文。
 * [OUTPUT]: 采集准确选区与相邻原文。译文选区回查同一整段原文。
 * [POS]: 划词、悬停、右键与重访共用同一套原文坐标。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readRenderedTranslation, revealTranslationOriginal } from "./translationLine.ts";

const ignore = ".sip-ext-root,.sip-ext-tr,.sip-ext-gloss,script,style,noscript,textarea,input,select";
const block = "p,li,blockquote,dd,dt,td,th,figcaption,h1,h2,h3,h4,h5,h6,article,section,div,main,body";

export function extractSentenceAround(text: string, start: number, end: number): string {
  const left = text.slice(Math.max(0, start - 160), start).split(/[?!。！？\n]|\.\s+/).pop() ?? "";
  const right = text.slice(end, end + 160).match(/^[^.!?。！？\n]*[.!?。！？]?/)?.[0] ?? "";
  return (left + text.slice(start, end) + right).replace(/\s+/g, " ").trim();
}

function elementOf(node: Node): Element | null {
  return node instanceof Element ? node : node.parentElement;
}

// 只在选区两端各取相邻原文。即使选中长文尾部，也不用复制整篇文档。
function around(node: Node, offset: number, before: boolean, scope?: Element): string {
  const parent = elementOf(node);
  const host = scope ?? parent?.closest(block) ?? parent;
  if (!host) return "";
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  walker.currentNode = node;
  const step = () => before ? walker.previousNode() : walker.nextNode();
  let value = "";
  if (node.nodeType === Node.TEXT_NODE) {
    const raw = node.nodeValue ?? "";
    value = before ? raw.slice(Math.max(0, offset - 240), offset) : raw.slice(offset, offset + 240);
  } else {
    const boundary = node.childNodes[before ? offset - 1 : offset];
    if (boundary) {
      walker.currentNode = boundary;
      if (before && boundary.hasChildNodes()) {
        while (walker.lastChild()) { /* 移到上一兄弟节点的末尾 */ }
      } else if (boundary.nodeType !== Node.TEXT_NODE) {
        walker.firstChild();
      }
      if (walker.currentNode.nodeType === Node.TEXT_NODE && !elementOf(walker.currentNode)?.closest(ignore)) {
        value = walker.currentNode.nodeValue ?? "";
      }
    } else if (!before) {
      return "";
    }
  }
  for (let i = 0; i < 40 && value.length < 200; i++) {
    const n = step();
    if (!n) break;
    if (n.parentElement?.closest(ignore)) continue;
    const raw = n.nodeValue ?? "";
    value = before ? raw.slice(-240) + value : value + raw.slice(0, 240);
  }
  return value.replace(/\s+/g, " ");
}

export function readSelectionAnchor(range: Range) {
  if (range.collapsed || elementOf(range.startContainer)?.closest(ignore) ||
      elementOf(range.endContainer)?.closest(ignore)) return null;
  const fragment = range.cloneContents();
  fragment.querySelectorAll(ignore).forEach((el) => el.remove());
  const raw = (fragment.textContent ?? "").replace(/\s+/g, " ");
  const text = raw.trim();
  if (!text || text.length > 600) return null;
  const left = (around(range.startContainer, range.startOffset, true) + (raw.startsWith(" ") ? " " : "")).replace(/\s+$/, " ");
  const right = ((raw.endsWith(" ") ? " " : "") + around(range.endContainer, range.endOffset, false)).replace(/^\s+/, " ");
  return {
    text, prefix: left.slice(-56), suffix: right.slice(0, 56),
    sentence: extractSentenceAround(left + text + right, left.length, left.length + text.length),
  };
}

const MAX_ANCHORED_QUOTE = 8192;

export type TranslatedSelection =
  | { kind: "unavailable"; selected: string; message: string }
  | {
    kind: "paragraph";
    selected: string;
    original: string;
    translation: string;
    prefix: string;
    suffix: string;
    sourceLanguage?: string;
    isCurrent: () => boolean;
    revealOriginal: () => void;
  };

function originalParagraph(paragraph: HTMLElement) {
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
  let first: Text | undefined;
  let last: Text | undefined;
  let text = "";
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    if (elementOf(next)?.closest(ignore)) continue;
    const value = next.nodeValue ?? "";
    if (!value) continue;
    text += value;
    if (value.trim()) {
      first ??= next as Text;
      last = next as Text;
    }
  }
  return { text: text.replace(/\s+/g, " ").trim(), first, last };
}

export function readTranslatedSelection(range: Range): TranslatedSelection | null {
  if (range.collapsed) return null;
  const start = elementOf(range.startContainer)?.closest(".sip-ext-tr");
  const end = elementOf(range.endContainer)?.closest(".sip-ext-tr");
  if (!start && !end) return null;
  const selected = range.toString().trim();
  if (!selected) return null;
  if (!start || start !== end) {
    return { kind: "unavailable", selected, message: "请只选同一个段落的译文。可先复制所选文字。" };
  }
  const snapshot = readRenderedTranslation(start);
  if (!snapshot) {
    return { kind: "unavailable", selected, message: "这段译文尚未就绪，请稍后重新选择。" };
  }
  const { paragraph, original, translation } = snapshot;
  if (original.length > MAX_ANCHORED_QUOTE || translation.length > MAX_ANCHORED_QUOTE) {
    return {
      kind: "unavailable",
      selected,
      message: "这段过长，无法保存整段。可复制选中文字，或对照原文后选一小段保存。",
    };
  }
  const source = originalParagraph(paragraph);
  if (!source.first || !source.last || source.text !== original) {
    return { kind: "unavailable", selected, message: "原文刚刚更新，请等译文更新后重新选择。" };
  }

  // 整段边界之外也保留前后文，避免同一网页的两段相同原文合为一个位置。
  const scope = paragraph.closest("article,main,[role='main']") ?? document.body;
  const firstRaw = source.first.data;
  const lastRaw = source.last.data;
  return {
    kind: "paragraph",
    selected,
    original,
    translation,
    prefix: around(source.first, firstRaw.length - firstRaw.trimStart().length, true, scope).slice(-56),
    suffix: around(source.last, lastRaw.trimEnd().length, false, scope).slice(0, 56),
    sourceLanguage: paragraph.closest("[lang]")?.getAttribute("lang")?.trim() || undefined,
    isCurrent: () => readRenderedTranslation(start) === snapshot && originalParagraph(paragraph).text === original,
    revealOriginal: () => revealTranslationOriginal(start),
  };
}

// 正文重排会改变空格与换行。打分使用折叠后的字符，返回值仍是原 DOM 的偏移。
export function findQuoteRangeInText(haystack: string, quote: string, prefix = "", suffix = "") {
  const clean = quote.trim();
  if (!clean || !haystack || clean.length > MAX_ANCHORED_QUOTE) return null;
  const pattern = clean.split(/\s+/).map(s => s.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&")).join("\\s+");
  const re = new RegExp(pattern, "g");
  const before = prefix.replace(/\s+/g, " ").slice(-56);
  const after = suffix.replace(/\s+/g, " ").slice(0, 56);
  let best: { start: number; end: number } | null = null;
  let score = -1;
  for (let match = re.exec(haystack); match; match = re.exec(haystack)) {
    const start = match.index;
    const end = start + match[0].length;
    const left = haystack.slice(Math.max(0, start - 200), start).replace(/\s+/g, " ");
    const right = haystack.slice(end, end + 200).replace(/\s+/g, " ");
    let a = 0, b = 0;
    while (a < before.length && left.at(-1 - a) === before.at(-1 - a)) a++;
    while (b < after.length && right[b] === after[b]) b++;
    if (a + b > score) {
      best = { start, end };
      score = a + b;
      if (score === before.length + after.length) break;
    }
  }
  return best;
}
