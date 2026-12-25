/**
 * [INPUT]: pure string transformations with zero external dependencies
 * [OUTPUT]: exports repairStreamingMarkdown and repairCjkBareUrls to heal incomplete Markdown syntax (fences, tables, inline code, bold, italic, strikethrough, trailing broken links/images, display math) and prevent bare URLs from swallowing trailing CJK text/punctuation
 * [POS]: Shared streaming Markdown stabilizer consumed by AiArtifactMessage across Article, Media, and Book AI Q&A panels
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

interface FenceScan {
  open: boolean;
  outside: string;
  fenceMarker: string;
}

function scanFences(md: string): FenceScan {
  let open = false;
  let fenceMarker = "";
  const outside: string[] = [];
  for (const line of md.split(/\r?\n/)) {
    const m = FENCE_LINE.exec(line);
    if (m) {
      const marker = m[1]![0]!;
      if (!open) {
        open = true;
        fenceMarker = m[1]!;
        continue;
      }
      if (
        marker === fenceMarker[0] &&
        m[1]!.length >= fenceMarker.length &&
        /^[ \t]*$/.test(m[2] ?? "")
      ) {
        open = false;
        fenceMarker = "";
        continue;
      }
      continue;
    }
    if (!open) outside.push(line);
  }
  return { open, outside: outside.join("\n"), fenceMarker };
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) backslashes++;
  return backslashes % 2 === 1;
}

function isBulletMarker(text: string, index: number): boolean {
  const next = text[index + 1];
  if (next !== " " && next !== "\t") return false;
  for (let i = index - 1; i >= 0; i--) {
    const c = text[i];
    if (c === "\n") return true;
    if (c !== " " && c !== "\t") return false;
  }
  return true;
}

function balanceInlineCode(line: string): string {
  if (!line.includes("`")) return line;
  let inCode = false;
  let openTicks = 0;
  for (let i = 0; i < line.length; ) {
    if (line[i] !== "`" || isEscaped(line, i)) {
      i++;
      continue;
    }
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
  }
  if (!inCode || openTicks <= 0) return line;
  return line + "`".repeat(openTicks);
}

function scanStarDelim(
  text: string,
  delim: "**" | "*",
): { count: number; last: number; mixed: boolean } {
  let count = 0;
  let last = -1;
  let mixed = false;
  let inCode = false;
  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    if (ch === "`" && !isEscaped(text, i)) {
      inCode = !inCode;
      i++;
      continue;
    }
    if (inCode || ch !== "*" || isEscaped(text, i)) {
      i++;
      continue;
    }
    let runEnd = i;
    while (runEnd < text.length && text[runEnd] === "*") runEnd++;
    const runLen = runEnd - i;
    if (runLen >= 3) {
      mixed = true;
    } else if (delim === "**" && runLen === 2) {
      count += 1;
      last = i;
    } else if (delim === "*" && runLen === 1 && !isBulletMarker(text, i)) {
      count += 1;
      last = i;
    }
    i = runEnd;
  }
  return { count, last, mixed };
}

function balanceEmphasis(line: string, delim: "**" | "*"): string {
  if (!line.includes(delim)) return line;
  const { count, last, mixed } = scanStarDelim(line, delim);
  if (mixed || count % 2 === 0 || last < 0) return line;
  const rest = line.slice(last + delim.length);
  if (!rest.trim() || rest.includes("`") || /^\s/.test(rest)) return line;
  return line + delim;
}

function balanceStrike(line: string): string {
  if (!line.includes("~~")) return line;
  let count = 0;
  let last = -1;
  let inCode = false;
  for (let i = 0; i < line.length; ) {
    if (line[i] === "`" && !isEscaped(line, i)) {
      inCode = !inCode;
      i++;
      continue;
    }
    if (!inCode && line[i] === "~" && line[i + 1] === "~" && !isEscaped(line, i)) {
      count += 1;
      last = i;
      i += 2;
      continue;
    }
    i++;
  }
  if (count % 2 === 0 || last < 0) return line;
  const rest = line.slice(last + 2);
  if (!rest.trim() || rest.includes("`") || /^\s/.test(rest)) return line;
  return line + "~~";
}

/** Hide half-streamed trailing `![alt](url...` or `[label](url...` fragments so raw brackets do not flash. */
function repairTrailingLinkOrImage(line: string): string {
  // Incomplete trailing image `![alt](partial...` or `![alt`
  const incompleteImg = /!\[[^\]\n]*(?:\]\([^)\n]*)?$/;
  if (incompleteImg.test(line)) {
    return line.replace(incompleteImg, "");
  }
  // Incomplete trailing link `[label](partial...` -> render visible label text cleanly
  const incompleteLink = /\[([^\]\n]+)\]\([^)\n]*$/;
  const m = incompleteLink.exec(line);
  if (m && m[1]) {
    return line.slice(0, m.index) + m[1];
  }
  return line;
}

function countTableCells(line: string): number {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) return 0;
  let body = trimmed.slice(1);
  if (body.endsWith("|") && !isEscaped(body, body.length - 1)) {
    body = body.slice(0, -1);
  }
  let cells = 1;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "|" && !isEscaped(body, i)) cells++;
  }
  return cells;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) return false;
  return /^\|(?:\s*:?-{2,}:?\s*\|?)+\s*$/.test(trimmed);
}

/** Stabilizes trailing live-streamed Markdown tables so raw pipes do not flicker before row close. */
function repairTrailingTable(md: string): string {
  const lines = md.split(/\r?\n/);
  let end = lines.length - 1;
  while (end >= 0 && lines[end]!.trim() === "") end--;
  if (end < 0) return md;
  let start = end;
  while (start >= 0 && lines[start]!.trim().startsWith("|")) start--;
  start += 1;
  const count = end - start + 1;
  if (count <= 0) return md;

  const header = lines[start]!;
  const headerTrimmed = header.trim();
  const headerClosed = headerTrimmed.endsWith("|") && headerTrimmed.length > 1;
  const headerCols = countTableCells(header);
  if (headerCols < 2) return md;

  if (count === 1) {
    if (!headerClosed) return md;
    const sep = `| ${Array.from({ length: headerCols }, () => "---").join(" | ")} |`;
    const next = lines.slice();
    next.splice(start + 1, 0, sep);
    return next.join("\n");
  }

  const sepLine = lines[start + 1]!;
  if (!isTableSeparatorLine(sepLine)) return md;

  const next = lines.slice();
  if (!sepLine.trim().endsWith("|")) {
    next[start + 1] = `${sepLine.trimEnd()} |`;
  }
  if (count >= 3) {
    const lastIdx = end;
    const lastLine = next[lastIdx]!;
    const lastTrim = lastLine.trim();
    const hasTrailingPipe = lastTrim.endsWith("|") && !isEscaped(lastTrim, lastTrim.length - 1);
    const bodyCols = countTableCells(lastLine);
    if (!hasTrailingPipe || bodyCols < headerCols) {
      let patched = lastLine.trimEnd();
      if (!hasTrailingPipe) patched += " |";
      const missing = Math.max(0, headerCols - bodyCols);
      for (let c = 0; c < missing; c++) {
        patched += "   |";
      }
      next[lastIdx] = patched;
    }
  }
  return next.join("\n");
}

const CJK_OR_FULLWIDTH_RE = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF，。；：！？、）】」』》]/;

/**
 * Separates bare `https?://...` URLs from immediately following CJK characters or full-width
 * punctuation (inspired by Cindy's remarkTruncateCjkUrls) so auto-linkers never swallow Chinese
 * prose into the URL path. Leaves fenced code blocks, inline code, and `[label](url)` untouched.
 */
export function repairCjkBareUrls(markdown: string): string {
  if (!markdown || !/https?:\/\//.test(markdown)) return markdown;
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  let fenceMarker = "";
  const out = lines.map((line) => {
    const fm = FENCE_LINE.exec(line);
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
      return line;
    }
    if (inFence) return line;
    // Skip splitting inside backtick inline code spans
    const parts = line.split(/(`[^`]*`)/g);
    return parts
      .map((part, i) => {
        if (i % 2 === 1) return part;
        return part.replace(
          /(\]\([^)\n]*\))|(https?:\/\/[^\s<>`"'()[\]\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF，。；：！？、）】」』》]+)([\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF，。；：！？、）】」』》])/g,
          (match, mdLink: string | undefined, url: string | undefined, trailing: string | undefined) => {
            if (mdLink) return mdLink;
            if (!url || !trailing || !CJK_OR_FULLWIDTH_RE.test(trailing)) return match;
            return `${url} ${trailing}`;
          }
        );
      })
      .join("");
  });
  return out.join("\n");
}

function repairTrailingDisplayMath(md: string): string {
  let count = 0;
  for (let i = 0; i < md.length - 1; i++) {
    if (md[i] === "$" && md[i + 1] === "$" && !isEscaped(md, i)) {
      count += 1;
      i += 1;
    }
  }
  if (count % 2 === 1) {
    return md.endsWith("\n") ? `${md}$$` : `${md}\n$$`;
  }
  return md;
}

/**
 * Heals incomplete Markdown constructs at the tail of a live streaming chunk
 * without mutating already-complete blocks. Safe to call on every token frame.
 */
export function repairStreamingMarkdown(markdown: string): string {
  if (!markdown) return "";

  const fence = scanFences(markdown);
  if (fence.open) {
    // Close an open fenced code block cleanly so TextView renders a proper code block
    const suffix = markdown.endsWith("\n") ? fence.fenceMarker : `\n${fence.fenceMarker}`;
    return markdown + suffix;
  }

  // Only heal inline syntax on the last non-empty line to avoid touching earlier paragraphs
  const lastNl = markdown.lastIndexOf("\n");
  const head = lastNl >= 0 ? markdown.slice(0, lastNl + 1) : "";
  let tail = lastNl >= 0 ? markdown.slice(lastNl + 1) : markdown;

  if (!FENCE_LINE.test(tail)) {
    tail = repairTrailingLinkOrImage(tail);
    tail = balanceInlineCode(tail);
    tail = balanceEmphasis(tail, "**");
    tail = balanceEmphasis(tail, "*");
    tail = balanceStrike(tail);
  }

  return repairCjkBareUrls(repairTrailingDisplayMath(repairTrailingTable(head + tail)));
}
