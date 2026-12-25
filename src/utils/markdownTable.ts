/**
 * [INPUT]: pure Markdown string with zero external dependencies
 * [OUTPUT]: exports MarkdownTableAlign, ParsedMarkdownTable, MarkdownTableSegment, splitMarkdownTables, normalizeTableCellMarkdown, and stripInlineMarkdownForLabel
 * [POS]: Shared GFM Markdown table splitter consumed by AiArtifactMessage and ChatMarkdownTable to eliminate horizontal scrollbars in AI chat panels
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type MarkdownTableAlign = "left" | "center" | "right";

export interface ParsedMarkdownTable {
  headers: string[];
  alignments: MarkdownTableAlign[];
  rows: string[][];
  raw: string;
}

export type MarkdownTableSegment =
  | { kind: "text"; content: string }
  | { kind: "table"; table: ParsedMarkdownTable };

const FENCE_LINE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const ATX_HEADING_RE = /^\s{0,3}#{1,6}(?:\s|$)/;
const THEMATIC_BREAK_RE =
  /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const DELIM_CELL_RE = /^:?-{1,}:?$/;
const BR_TAG_RE = /<br\s*\/?>/gi;

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) backslashes++;
  return backslashes % 2 === 1;
}

/** Finds whether a line contains at least one unescaped pipe outside inline code spans. */
function hasUnescapedPipe(line: string): boolean {
  let inCode = false;
  let openTicks = 0;
  for (let i = 0; i < line.length; ) {
    const ch = line[i]!;
    if (ch === "`" && !isEscaped(line, i)) {
      let end = i;
      while (end < line.length && line[end] === "`") end++;
      const len = end - i;
      if (!inCode) {
        inCode = true;
        openTicks = len;
      } else if (len === openTicks) {
        inCode = false;
        openTicks = 0;
      }
      i = end;
      continue;
    }
    if (!inCode && ch === "|" && !isEscaped(line, i)) return true;
    i++;
  }
  return false;
}

/** Splits a GFM table row on unescaped pipes outside inline code spans. */
function splitTableRowCells(line: string): string[] {
  const trimmed = line.trim();
  let start = 0;
  let end = trimmed.length;
  if (trimmed.startsWith("|")) start = 1;
  if (
    end > start &&
    trimmed[end - 1] === "|" &&
    !isEscaped(trimmed, end - 1)
  ) {
    end -= 1;
  }
  const body = trimmed.slice(start, end);
  const cells: string[] = [];
  let cellStart = 0;
  let inCode = false;
  let openTicks = 0;

  for (let i = 0; i < body.length; ) {
    const ch = body[i]!;
    if (ch === "`" && !isEscaped(body, i)) {
      let tickEnd = i;
      while (tickEnd < body.length && body[tickEnd] === "`") tickEnd++;
      const len = tickEnd - i;
      if (!inCode) {
        inCode = true;
        openTicks = len;
      } else if (len === openTicks) {
        inCode = false;
        openTicks = 0;
      }
      i = tickEnd;
      continue;
    }
    if (!inCode && ch === "|" && !isEscaped(body, i)) {
      cells.push(body.slice(cellStart, i).trim());
      cellStart = i + 1;
    }
    i++;
  }
  cells.push(body.slice(cellStart).trim());
  return cells;
}

function parseDelimiterRow(
  line: string,
  expectedCols: number,
): MarkdownTableAlign[] | null {
  if (!hasUnescapedPipe(line)) return null;
  const rawCells = splitTableRowCells(line);
  if (rawCells.length !== expectedCols) return null;
  let hasMultiDash = false;
  const alignments: MarkdownTableAlign[] = [];
  for (const cell of rawCells) {
    const c = cell.trim();
    if (!DELIM_CELL_RE.test(c)) return null;
    if (/--+/.test(c)) hasMultiDash = true;
    const left = c.startsWith(":");
    const right = c.endsWith(":");
    if (left && right) alignments.push("center");
    else if (right) alignments.push("right");
    else alignments.push("left");
  }
  return hasMultiDash ? alignments : null;
}

function normalizeRowCells(cells: string[], colCount: number): string[] {
  if (cells.length === colCount) return cells;
  if (cells.length < colCount) {
    return [
      ...cells,
      ...Array.from({ length: colCount - cells.length }, () => ""),
    ];
  }
  const head = cells.slice(0, colCount - 1);
  const rest = cells.slice(colCount - 1);
  while (rest.length > 1 && rest[rest.length - 1] === "") rest.pop();
  head.push(rest.join(" | ").trim());
  return head;
}

function isBoundaryLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (FENCE_LINE_RE.test(line)) return true;
  if (ATX_HEADING_RE.test(line)) return true;
  if (THEMATIC_BREAK_RE.test(line)) return true;
  return false;
}

/**
 * Splits a Markdown string into alternating prose and parsed GFM table segments.
 * Ignores fenced code blocks and only emits a table when header, delimiter row,
 * and at least one body row are present.
 */
export function splitMarkdownTables(markdown: string): MarkdownTableSegment[] {
  if (!markdown || !markdown.includes("|")) {
    return markdown ? [{ kind: "text", content: markdown }] : [];
  }

  const lines = markdown.split(/\r?\n/);
  const out: MarkdownTableSegment[] = [];
  let textBuf: string[] = [];
  let inFence = false;
  let fenceMarker = "";

  const flushText = () => {
    if (textBuf.length === 0) return;
    const content = textBuf.join("\n").trim();
    textBuf = [];
    if (content) out.push({ kind: "text", content });
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fm = FENCE_LINE_RE.exec(line);
    if (fm) {
      const marker = fm[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceMarker = fm[1]!;
      } else if (
        marker === fenceMarker[0] &&
        fm[1]!.length >= fenceMarker.length &&
        /^[ \t]*$/.test(fm[2] ?? "")
      ) {
        inFence = false;
        fenceMarker = "";
      }
      textBuf.push(line);
      i++;
      continue;
    }

    if (!inFence && i + 1 < lines.length && hasUnescapedPipe(line)) {
      const headerCells = splitTableRowCells(line);
      const hasNonEmptyHeader = headerCells.some((c) => c.length > 0);
      if (headerCells.length >= 2 && hasNonEmptyHeader) {
        const alignments = parseDelimiterRow(lines[i + 1]!, headerCells.length);
        if (alignments) {
          const rows: string[][] = [];
          let j = i + 2;
          while (j < lines.length) {
            const bodyLine = lines[j]!;
            if (isBoundaryLine(bodyLine) || !hasUnescapedPipe(bodyLine)) break;
            rows.push(
              normalizeRowCells(splitTableRowCells(bodyLine), headerCells.length),
            );
            j++;
          }
          if (rows.length >= 1) {
            flushText();
            out.push({
              kind: "table",
              table: {
                headers: headerCells,
                alignments,
                rows,
                raw: lines.slice(i, j).join("\n"),
              },
            });
            i = j;
            continue;
          }
        }
      }
    }

    textBuf.push(line);
    i++;
  }

  flushText();
  return out.length > 0 ? out : [{ kind: "text", content: markdown }];
}

/** Normalizes table cell Markdown for NSH TextView (`<br>` to newline, unescape `\|`). */
export function normalizeTableCellMarkdown(cell: string): string {
  if (!cell) return "";
  return cell
    .replace(BR_TAG_RE, "\n")
    .replace(/\\\|/g, "|")
    .trim();
}

/** Strips outer inline Markdown emphasis/code delimiters for muted card/header labels. */
export function stripInlineMarkdownForLabel(header: string): string {
  if (!header) return "";
  return header
    .replace(BR_TAG_RE, " ")
    .replace(/\\\|/g, "|")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(^|[\s(（])\*([^*\n]+)\*(?=[\s)），。；：、]|$)/g, "$1$2")
    .trim();
}
