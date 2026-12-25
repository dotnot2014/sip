/**
 * [INPUT]: 按版本读取不可变正文。depends on TextViewDocument, TextViewBlock, TextViewInline from "nsh/base", HighlightItem from "../types", and highlightAnchor helpers
 * [OUTPUT]: 弱引用复用正文索引。按顺序跳过无交集的已排范围。exports HIGHLIGHT_PALETTE, HIGHLIGHT_STYLES, encodeHighlightColor, parseHighlightStyle, parseHighlightColor, stripHighlightColorTag, extractDocumentPlainText, applyHighlightsWithReport, and applyHighlightsToDocument
 * [POS]: Pure AST utility building a normalized DocumentTextIndex over TextViewDocument and injecting 4-level anchored user highlights as native TextView `{ type: "highlight", color }` spans without flattening inline formatting
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { TextViewBlock, TextViewDocument, TextViewInline } from "nsh/base";
import type { HighlightItem } from "../types";
import {
  createDocumentMatcher,
  contentVersionDigest,
  type AnchorResult,
} from "./highlightAnchor";

export interface HighlightColorDef {
  id: "amber" | "rose" | "violet" | "sky" | "emerald";
  label: string;
  dot: string;
  bg: string;
  darkBg: string;
  cardClass: string;
}

/**
 * Sip's canonical 5-color highlight palette — aligned 1:1 with WeRead's 5 colors
 * (5/0 黄 -> amber, 1 红 -> rose, 2 紫 -> violet, 3 蓝 -> sky, 4 绿 -> emerald).
 */
export const HIGHLIGHT_PALETTE: readonly HighlightColorDef[] = [
  {
    id: "amber",
    label: "暖黄",
    dot: "#F59E0B",
    bg: "#FEF08A",
    darkBg: "#4A3B12",
    cardClass: "bg-[#FFFBEB] dark:bg-[#272113] border border-[#F5E3A8] dark:border-[#463A1D]",
  },
  {
    id: "rose",
    label: "柔红",
    dot: "#EF4444",
    bg: "#FECDD3",
    darkBg: "#4C1D24",
    cardClass: "bg-[#FFF5F5] dark:bg-[#2A191B] border border-[#FAD2D5] dark:border-[#4D282C]",
  },
  {
    id: "violet",
    label: "淡紫",
    dot: "#8B5CF6",
    bg: "#DDD6FE",
    darkBg: "#352554",
    cardClass: "bg-[#F9F6FF] dark:bg-[#231C32] border border-[#E2D8FA] dark:border-[#3E305C]",
  },
  {
    id: "sky",
    label: "晴蓝",
    dot: "#3B82F6",
    bg: "#BFDBFE",
    darkBg: "#1E3A5F",
    cardClass: "bg-[#F4F9FF] dark:bg-[#172334] border border-[#CFE3FA] dark:border-[#293E5C]",
  },
  {
    id: "emerald",
    label: "浅翠",
    dot: "#10B981",
    bg: "#A7F3D0",
    darkBg: "#164434",
    cardClass: "bg-[#F2FBF7] dark:bg-[#152820] border border-[#C6EEDF] dark:border-[#25493A]",
  },
] as const;

const COLOR_BY_ID: Record<HighlightColorDef["id"], HighlightColorDef> = {
  amber: HIGHLIGHT_PALETTE[0],
  rose: HIGHLIGHT_PALETTE[1],
  violet: HIGHLIGHT_PALETTE[2],
  sky: HIGHLIGHT_PALETTE[3],
  emerald: HIGHLIGHT_PALETTE[4],
};

export type HighlightStyle = "marker" | "underline" | "wavy";

export interface HighlightStyleDef {
  id: HighlightStyle;
  label: string;
}

export const HIGHLIGHT_STYLES: readonly HighlightStyleDef[] = [
  { id: "marker", label: "荧光" },
  { id: "underline", label: "直线" },
  { id: "wavy", label: "波浪" },
] as const;

export function encodeHighlightColor(
  colorId: HighlightColorDef["id"],
  style: HighlightStyle = "marker"
): string {
  return style === "marker" ? colorId : `${colorId}:${style}`;
}

export function parseHighlightStyle(raw?: string | null): HighlightStyle {
  const token = (raw ?? "").trim().toLowerCase();
  const idx = token.indexOf(":");
  if (idx < 0) return "marker";
  const suffix = token.slice(idx + 1).trim();
  if (suffix === "underline" || suffix === "wavy") return suffix;
  return "marker";
}

function resolveColorToken(raw: string): HighlightColorDef | null {
  const head = raw.split(":", 1)[0] ?? "";
  const token = head.trim().toLowerCase();
  if (!token) return null;
  if (["rose", "red", "pink", "coral", "crimson", "柔红", "柔粉", "红色", "红"].includes(token)) {
    return COLOR_BY_ID.rose;
  }
  if (["violet", "purple", "lavender", "plum", "淡紫", "紫色", "紫"].includes(token)) {
    return COLOR_BY_ID.violet;
  }
  if (["sky", "blue", "cyan", "indigo", "晴蓝", "蓝色", "蓝"].includes(token)) {
    return COLOR_BY_ID.sky;
  }
  if (["emerald", "green", "olive", "sage", "mint", "浅翠", "绿色", "绿"].includes(token)) {
    return COLOR_BY_ID.emerald;
  }
  if (["amber", "yellow", "orange", "gold", "暖黄", "黄色", "黄"].includes(token)) {
    return COLOR_BY_ID.amber;
  }
  return null;
}

function extractColorFromNotePrefix(note: string): HighlightColorDef | null {
  const trimmed = note.trimStart();
  const m = trimmed.match(/^\[(?:color:)?([^\]]+)\]/i);
  if (!m) return null;
  return resolveColorToken(m[1]);
}

/**
 * Resolves a highlight's visual color from its structured `color` field and/or legacy `note` prefix.
 * Accepts either `(note)` (legacy single-arg) or `(color, note)` (preferred structured form).
 */
export function parseHighlightColor(
  colorOrNote?: string | null,
  legacyNote?: string | null
): HighlightColorDef {
  const first = (colorOrNote ?? "").trim();
  const second = (legacyNote ?? "").trim();

  if (legacyNote !== undefined) {
    const fromNote = extractColorFromNotePrefix(second);
    const fromField = resolveColorToken(first);
    if (fromField && !(fromField.id === "amber" && fromNote)) {
      return fromField;
    }
    if (fromNote) return fromNote;
    if (fromField) return fromField;
    return COLOR_BY_ID.amber;
  }

  return resolveColorToken(first) ?? extractColorFromNotePrefix(first) ?? COLOR_BY_ID.amber;
}

export function stripHighlightColorTag(note: string): string {
  let rest = (note || "").trim();
  while (rest.startsWith("[")) {
    const m = rest.match(/^\[(?:color:)?([^\]]+)\]\s*/i);
    if (!m || !resolveColorToken(m[1])) break;
    rest = rest.slice(m[0].length).trimStart();
  }
  return rest.trim();
}

interface TextSpanEntry {
  nodeId: number;
  /** Inclusive start offset in the raw text string */
  rawStart: number;
  /** Exclusive end offset in the raw text string */
  rawEnd: number;
  /** Inclusive start offset in normalizedText */
  normStart: number;
  /** Exclusive end offset in normalizedText */
  normEnd: number;
}

interface DocumentTextIndex {
  normalizedText: string;
  contentVersion: string;
  /** Maps text node ordinal -> list of char-range mappings from norm offset to raw offset */
  spansByNode: Map<number, TextSpanEntry[]>;
  match: ReturnType<typeof createDocumentMatcher>;
}

function isWsCode(code: number): boolean {
  return code === 32 || code === 10 || code === 13 || code === 9 || code === 160 || code === 12 || code === 11;
}

class IndexBuilder {
  private chunks: string[] = [];
  private totalLen = 0;
  private spansByNode = new Map<number, TextSpanEntry[]>();
  private nextId = 1;
  private pendingSpace = false;

  appendBoundary() {
    if (this.totalLen > 0) {
      this.pendingSpace = true;
    }
  }

  visitInlines(inlines: TextViewInline[]) {
    for (const node of inlines) {
      if (node.type === "text") {
        const id = this.nextId++;
        this.recordText(id, node.text);
      } else if (node.type === "code") {
        const id = this.nextId++;
        this.recordText(id, node.code);
      } else if (node.type === "keyboard") {
        const id = this.nextId++;
        this.recordText(id, node.text);
      } else if (node.type === "break") {
        this.appendBoundary();
      } else if (
        node.type === "strong" ||
        node.type === "emphasis" ||
        node.type === "strikethrough" ||
        node.type === "underline" ||
        node.type === "superscript" ||
        node.type === "subscript" ||
        node.type === "small" ||
        node.type === "textStyle" ||
        node.type === "link" ||
        node.type === "highlight"
      ) {
        this.visitInlines(node.content);
      }
    }
  }

  private recordText(nodeId: number, raw: string) {
    const rawLen = raw.length;
    if (rawLen === 0) return;
    // 普通段落中的单个半角空格无需折叠。整段只保存一个偏移区间。
    if (!/(?:^ | $|  |[\t-\r\u00a0])/.test(raw)) {
      if (this.pendingSpace && this.totalLen > 0) {
        this.chunks.push(" ");
        this.totalLen++;
        this.pendingSpace = false;
      }
      const normStart = this.totalLen;
      this.totalLen += rawLen;
      this.chunks.push(raw);
      this.spansByNode.set(nodeId, [{nodeId, rawStart:0, rawEnd:rawLen, normStart, normEnd:this.totalLen}]);
      return;
    }
    const entries: TextSpanEntry[] = [];
    let i = 0;
    while (i < rawLen) {
      if (isWsCode(raw.charCodeAt(i))) {
        if (this.totalLen > 0) this.pendingSpace = true;
        i++;
        continue;
      }
      // Consume contiguous non-whitespace run as a single span entry (vastly faster on long articles)
      let j = i + 1;
      while (j < rawLen && !isWsCode(raw.charCodeAt(j))) j++;
      if (this.pendingSpace && this.totalLen > 0) {
        this.chunks.push(" ");
        this.totalLen += 1;
        this.pendingSpace = false;
      }
      const runLen = j - i;
      const normStart = this.totalLen;
      const normEnd = normStart + runLen;
      // Attach any single leading whitespace right before this run so cross-inline highlight joins keep spacing
      const leadRawStart = i > 0 && isWsCode(raw.charCodeAt(i - 1)) && normStart > 0 ? i - 1 : i;
      const leadNormStart = leadRawStart < i ? normStart - 1 : normStart;
      this.chunks.push(i === 0 && j === rawLen ? raw : raw.slice(i, j));
      this.totalLen = normEnd;
      entries.push({
        nodeId,
        rawStart: leadRawStart,
        rawEnd: j,
        normStart: leadNormStart,
        normEnd,
      });
      i = j;
    }
    if (entries.length > 0) {
      this.spansByNode.set(nodeId, entries);
    }
  }

  visitBlocks(blocks: TextViewBlock[]) {
    for (const block of blocks) {
      switch (block.type) {
        case "paragraph":
        case "heading":
          this.visitInlines(block.content);
          this.appendBoundary();
          break;
        case "blockquote":
          this.visitBlocks(block.children);
          this.appendBoundary();
          break;
        case "list":
          for (const item of block.items) {
            this.visitBlocks(item.children);
            this.appendBoundary();
          }
          break;
        case "details":
          this.visitInlines(block.summary);
          this.appendBoundary();
          this.visitBlocks(block.children);
          this.appendBoundary();
          break;
        case "table":
          for (const cell of block.head) {
            this.visitInlines(cell.content);
            this.appendBoundary();
          }
          if (block.rows) {
            for (const row of block.rows) {
              for (const cell of row) {
                this.visitInlines(cell.content);
                this.appendBoundary();
              }
            }
          }
          break;
        default:
          break;
      }
    }
  }

  finish(): DocumentTextIndex {
    const normalizedText = this.chunks.join("");
    const contentVersion = contentVersionDigest(normalizedText);
    return {
      normalizedText, contentVersion,
      spansByNode: this.spansByNode,
      match: createDocumentMatcher(normalizedText, contentVersion),
    };
  }
}

// TextView 每次解析返回新文档。索引随原文回收，不保存选色或划线结果。
const indexes = new WeakMap<TextViewDocument, { blocks: TextViewBlock[]; index: DocumentTextIndex }>();

function buildDocumentIndex(doc: TextViewDocument): DocumentTextIndex {
  const cached = indexes.get(doc);
  if (cached && cached.blocks === doc.blocks) return cached.index;
  const b = new IndexBuilder();
  b.visitBlocks(doc.blocks);
  const index = b.finish();
  indexes.set(doc, { blocks: doc.blocks, index });
  return index;
}

export function extractDocumentPlainText(doc: TextViewDocument): string {
  return buildDocumentIndex(doc).normalizedText;
}

interface PaintedRange {
  start: number;
  end: number;
  bg: string;
}

function mapRawSlicesForNode(
  entries: TextSpanEntry[],
  rawText: string,
  painted: PaintedRange[],
  first: number,
): Array<{ start: number; end: number; bg: string }> {
  const rawRanges: Array<{ start: number; end: number; bg: string }> = [];
  const limit = entries[entries.length - 1].normEnd;
  for (let i = first; i < painted.length; i++) {
    const range = painted[i];
    if (range.start >= limit) break;
    if (range.end <= entries[0].normStart) continue;
    let minRaw = Infinity;
    let maxRaw = -1;
    for (const seg of entries) {
      if (seg.normStart >= range.end) break;
      if (seg.normEnd <= range.start) continue;
      const ovStart = Math.max(seg.normStart, range.start);
      const ovEnd = Math.min(seg.normEnd, range.end);
      if (ovEnd <= ovStart) continue;
      const rStart = seg.rawStart + (ovStart - seg.normStart);
      const rEnd = seg.rawStart + (ovEnd - seg.normStart);
      if (rStart < minRaw) minRaw = rStart;
      if (rEnd > maxRaw) maxRaw = rEnd;
    }
    if (maxRaw > minRaw && maxRaw <= rawText.length) {
      rawRanges.push({ start: minRaw, end: maxRaw, bg: range.bg });
    }
  }
  if (rawRanges.length <= 1) return rawRanges;
  // Sort by start, longer first on tie; merge overlapping preferring earlier/longer
  rawRanges.sort((a, b) => a.start - b.start || b.end - a.end);
  const nonOverlapping: Array<{ start: number; end: number; bg: string }> = [];
  let cursor = 0;
  for (const r of rawRanges) {
    const start = Math.max(cursor, r.start);
    if (r.end <= start) continue;
    nonOverlapping.push({ start, end: r.end, bg: r.bg });
    cursor = r.end;
  }
  return nonOverlapping;
}

function splitTextByRawRanges(
  text: string,
  ranges: Array<{ start: number; end: number; bg: string }>
): TextViewInline[] {
  const out: TextViewInline[] = [];
  let pos = 0;
  for (const r of ranges) {
    if (r.start > pos) {
      out.push({ type: "text", text: text.slice(pos, r.start) });
    }
    out.push({
      type: "highlight",
      color: r.bg,
      content: [{ type: "text", text: text.slice(r.start, r.end) }],
    });
    pos = r.end;
  }
  if (pos < text.length) {
    out.push({ type: "text", text: text.slice(pos) });
  }
  return out;
}

class AstPainter {
  private nextId = 1;
  constructor(
    private readonly index: DocumentTextIndex,
    private readonly painted: PaintedRange[]
  ) {}

  private first = 0;

  private slices(entries: TextSpanEntry[], text: string) {
    const start = entries[0].normStart;
    while (this.first < this.painted.length && this.painted[this.first].end <= start) this.first++;
    if (this.first === this.painted.length || this.painted[this.first].start >= entries[entries.length-1].normEnd) return null;
    return mapRawSlicesForNode(entries, text, this.painted, this.first);
  }

  paintInlines(inlines: TextViewInline[]): TextViewInline[] {
    if (this.first === this.painted.length) return inlines;
    let changed = false;
    const result: TextViewInline[] = [];

    for (const node of inlines) {
      if (node.type === "text") {
        const id = this.nextId++;
        const entries = this.index.spansByNode.get(id);
        if (entries && entries.length > 0) {
          const ranges = this.slices(entries, node.text);
          if (ranges && ranges.length > 0) {
            result.push(...splitTextByRawRanges(node.text, ranges));
            changed = true;
            continue;
          }
        }
        result.push(node);
      } else if (node.type === "code" || node.type === "keyboard") {
        // Advance node ordinal to stay synchronized with IndexBuilder
        const id = this.nextId++;
        const entries = this.index.spansByNode.get(id);
        const textVal = node.type === "code" ? node.code : node.text;
        if (entries && entries.length > 0) {
          const ranges = this.slices(entries, textVal);
          if (ranges && ranges.length > 0) {
            result.push({
              type: "highlight",
              color: ranges[0].bg,
              content: [node],
            });
            changed = true;
            continue;
          }
        }
        result.push(node);
      } else if (
        node.type === "strong" ||
        node.type === "emphasis" ||
        node.type === "strikethrough" ||
        node.type === "underline" ||
        node.type === "superscript" ||
        node.type === "subscript" ||
        node.type === "small" ||
        node.type === "textStyle" ||
        node.type === "link" ||
        node.type === "highlight"
      ) {
        const nextContent = this.paintInlines(node.content);
        if (nextContent !== node.content) {
          changed = true;
          result.push({ ...node, content: nextContent });
        } else {
          result.push(node);
        }
      } else {
        result.push(node);
      }
    }

    return changed ? result : inlines;
  }

  paintBlocks(blocks: TextViewBlock[]): TextViewBlock[] {
    return blocks.map((block) => {
      switch (block.type) {
        case "paragraph":
        case "heading": {
          const content = this.paintInlines(block.content);
          return content === block.content ? block : { ...block, content };
        }
        case "blockquote": {
          const children = this.paintBlocks(block.children);
          return { ...block, children };
        }
        case "list":
          return {
            ...block,
            items: block.items.map((item) => ({
              ...item,
              children: this.paintBlocks(item.children),
            })),
          };
        case "details": {
          const summary = this.paintInlines(block.summary);
          const children = this.paintBlocks(block.children);
          return { ...block, summary, children };
        }
        case "table":
          return {
            ...block,
            head: block.head.map((cell) => ({
              ...cell,
              content: this.paintInlines(cell.content),
            })),
            rows: block.rows?.map((row) =>
              row.map((cell) => ({
                ...cell,
                content: this.paintInlines(cell.content),
              }))
            ),
          };
        default:
          return block;
      }
    });
  }
}

export interface HighlightApplyReport {
  doc: TextViewDocument;
  results: Map<string, AnchorResult>;
  orphanedIds: Set<string>;
  normalizedText: string;
  contentVersion: string;
}

export function applyHighlightsWithReport(
  doc: TextViewDocument,
  items: HighlightItem[],
  scheme: "light" | "dark" = "light"
): HighlightApplyReport {
  const index = buildDocumentIndex(doc);
  const results = new Map<string, AnchorResult>();
  const orphanedIds = new Set<string>();

  if (!items || items.length === 0 || !index.normalizedText) {
    for (const h of items || []) {
      if ((h.quoteOrig || "").trim()) {
        results.set(h.id, { orphaned: true });
        orphanedIds.add(h.id);
      }
    }
    return {
      doc,
      results,
      orphanedIds,
      normalizedText: index.normalizedText,
      contentVersion: index.contentVersion,
    };
  }

  const isDark = scheme === "dark";
  const painted: PaintedRange[] = [];

  for (const h of items) {
    const raw = (h.quoteOrig || "").trim();
    if (!raw) continue;
    const color = parseHighlightColor(h.color, h.note || "");
    const bg = isDark ? color.darkBg : color.bg;

    const primary = index.match(h);
    if (!primary.orphaned) {
      results.set(h.id, primary);
      painted.push({ start: primary.start, end: primary.end, bg });
      continue;
    }

    // Multi-line fallback: if whole selection failed single-span anchor, try per-line anchoring
    const lines = raw
      .split(/\r?\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    if (lines.length > 1) {
      let firstLineRes: AnchorResult | null = null;
      for (const line of lines) {
        const lineRes = index.match({
          id: h.id,
          quoteOrig: line,
          anchorJson: undefined,
          positionOrder: h.positionOrder,
        });
        if (!lineRes.orphaned) {
          if (!firstLineRes) firstLineRes = lineRes;
          painted.push({ start: lineRes.start, end: lineRes.end, bg });
        }
      }
      if (firstLineRes) {
        results.set(h.id, firstLineRes);
        continue;
      }
    }

    results.set(h.id, { orphaned: true });
    orphanedIds.add(h.id);
  }

  if (painted.length === 0) {
    return {
      doc,
      results,
      orphanedIds,
      normalizedText: index.normalizedText,
      contentVersion: index.contentVersion,
    };
  }

  // Paint longer spans first so nested/overlapping highlights behave deterministically
  painted.sort((a, b) => a.start - b.start || b.end - a.end);
  const painter = new AstPainter(index, painted);
  return {
    doc: {
      ...doc,
      blocks: painter.paintBlocks(doc.blocks),
    },
    results,
    orphanedIds,
    normalizedText: index.normalizedText,
    contentVersion: index.contentVersion,
  };
}

export function applyHighlightsToDocument(
  doc: TextViewDocument,
  items: HighlightItem[],
  scheme: "light" | "dark" = "light"
): TextViewDocument {
  if (!items.length) return doc;
  return applyHighlightsWithReport(doc, items, scheme).doc;
}
