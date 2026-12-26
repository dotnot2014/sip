/**
 * [INPUT]: BilingualDisplayMode 与 BilingualSourceFormat 定义显示方式与源格式。调用方提供翻译接口和任务有效性检查。
 * [OUTPUT]: exports BilingualBlockKind, BilingualSourceFormat, TranslatableBlock, isNonChineseText, isPredominantlyForeignArticle, extractTranslatableBlocks, translateArticleBatches, and composeBilingualHtml
 * [POS]: 阅读器和动态流共用 HTML/Markdown 段落切分。剪藏图片与链接按字符或括号组匹配地址。按原生接口上限串行翻译，每批只交付当前任务的有效译文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal } from "nsh";
import type { BilingualDisplayMode } from "../types";

export const bilingualToggleTick = signal(0);

export type BilingualMode = BilingualDisplayMode;
export type BilingualSourceFormat = "html" | "markdown";
export type BilingualBlockKind = "heading" | "paragraph" | "list" | "quote" | "code";

export interface TranslatableBlock {
  kind: BilingualBlockKind;
  rawHtml: string;
  plainText: string;
  isBlockTag: boolean;
  translatable: boolean;
}

const TAG_RE = /<[^>]+>/g;
const BLOCK_SPLIT_RE =
  /(<(?:p|h[1-6]|li|blockquote|pre|div)\b[^>]*>[\s\S]*?<\/(?:p|h[1-6]|li|blockquote|pre|div)>)/gi;

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'");
}

function stripTagsToPlain(html: string): string {
  return decodeBasicEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(TAG_RE, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function detectBlockKind(part: string): BilingualBlockKind {
  const lower = part.trim().slice(0, 18).toLowerCase();
  if (/^<(?:pre|code)\b/.test(lower)) return "code";
  if (/^<h[1-6]\b/.test(lower)) return "heading";
  if (/^<li\b/.test(lower)) return "list";
  if (/^<blockquote\b/.test(lower)) return "quote";
  return "paragraph";
}

const URL_LIKE_RE =
  /(^|[\s(\["'<>])(?:https?:\/\/\S+|www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+\S*|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,15}\/\S*)/gi;

const BARE_DOMAIN_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|org|net|edu|gov|mil|int|io|ai|dev|app|co|me|tv|gg|cn|uk|jp|de|fr|ca|au|eu|in|kr|tw|hk|sg|ch|nl|se|no|es|it|br|ru|pl|xyz|info|biz|tech|cloud|page|site|news|blog|sh|so|to|ly|gl|be|cc|us|fm|vc|ac|pro|pub|run|top|fun|ink|art|bio|fyi|how|new|now|one|vip|win|wtf)\.?$/i;

function stripUrls(text: string): string {
  return text.replace(URL_LIKE_RE, "$1");
}

function isPureNoiseLine(plain: string): boolean {
  const t = plain.trim();
  if (!t) return true;
  if (BARE_DOMAIN_RE.test(t)) return true;
  // CSS declarations (e.g. "display:inline-block;", "border-radius:999px;") or raw HTML attribute fragments (e.g. 'target="_blank"')
  if (/^[a-z\-]+\s*:\s*[^;]{1,80};?$/i.test(t)) return true;
  if (/^(?:[a-z\-:]+=(?:"[^"]*"|'[^']*')\s*)+>?$/i.test(t)) return true;
  // Pure URLs, pure @handles, hashtags, or numeric/symbol strings need no translation
  const withoutRefs = stripUrls(t)
    .replace(/@[A-Za-z0-9_.\-]+/g, "")
    .replace(/#[A-Za-z0-9_.\-]+/g, "")
    .replace(/[\d.,:%$/+\-–—…()[\]{}•·;="'<>_\\\s]+/g, "")
    .trim();
  return withoutRefs.length < 4;
}

/**
 * 判断文本是否以非中文内容为主。
 * 规则：排除 URL/@handle/数字与代码块后，若存在足够外文字符且汉字占比低于 15%，则判定为需翻译的非中文段落。
 */
export function isNonChineseText(raw: string): boolean {
  const plain = stripUrls(stripTagsToPlain(raw)).trim();
  if (plain.length < 8 || isPureNoiseLine(plain)) return false;
  const cjkMatches = plain.match(/[\u4E00-\u9FFF]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const kanaMatches = plain.match(/[\u3040-\u30FF]/g);
  if ((kanaMatches?.length ?? 0) >= 3) return true;
  const nonSpaceLen = plain.replace(/\s+/g, "").length;
  if (nonSpaceLen === 0) return false;
  const foreignLetters = plain.match(/[A-Za-z\uAC00-\uD7AF\u0400-\u04FF]/g)?.length ?? 0;
  if (foreignLetters < 6) return false;
  return cjkCount / nonSpaceLen < 0.15;
}

export function stripMarkdownToPlain(md: string): string {
  // 地址每轮只消费单个普通字符或一个括号组。整行图片判断也遵循此规则，避免相邻图片触发指数回溯。
  const withoutImages = (md || "").replace(/!\[[^\]]*\]\((?:[^()]|\([^)]*\))*\)/g, " ");
  const unwrappedLinks = withoutImages.replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, "$1");
  const stripped = unwrappedLinks
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*(?:>\s?)+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/(\*\*|__|~~|`)(.*?)\1/g, "$2")
    .replace(/(^|[\s(])(\*|_)([^\s*_](?:.*?[^\s*_])?)\2(?=[\s).,!?;:]|$)/g, "$1$3")
    .replace(/[`*_~]+/g, "");
  return stripTagsToPlain(stripped);
}

/**
 * 判断整篇文章或动态正文在整体上是否为外文（非中文）内容。
 * 避免中文长文（如科技周刊、中文博客）仅因夹杂 1–2 句英文引用、仓库名或图片说明而误触发全文双语翻译与错误提示。
 */
export function isPredominantlyForeignArticle(
  htmlOrText: string,
  title = "",
  format: BilingualSourceFormat = "html",
): boolean {
  const plainRaw = format === "markdown"
    ? stripMarkdownToPlain(htmlOrText)
    : stripTagsToPlain(htmlOrText);
  const plain = stripUrls(plainRaw).trim();
  if (!plain) return isNonChineseText(title);
  const cjkCount = plain.match(/[\u4E00-\u9FFF]/g)?.length ?? 0;
  const kanaCount = plain.match(/[\u3040-\u30FF]/g)?.length ?? 0;
  if (kanaCount >= 6 && kanaCount * 4 >= cjkCount) return true;
  const nonSpaceLen = plain.replace(/\s+/g, "").length;
  if (nonSpaceLen === 0) return false;
  // 明显以中文撰写的文章：汉字达一定规模且占比显著，直接判定为中文正文
  if (cjkCount >= 40 && cjkCount / nonSpaceLen >= 0.16) return false;
  if (cjkCount >= 12 && cjkCount / nonSpaceLen >= 0.25) return false;
  const { translatableTexts } = extractTranslatableBlocks(htmlOrText, format);
  return translatableTexts.length > 0;
}

function splitOutsideHtmlTags(html: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < html.length; i++) {
    const ch = html[i]!;
    if (quote) {
      if (ch === quote && html[i - 1] !== "\\") quote = null;
      continue;
    }
    if (depth > 0 && (ch === '"' || ch === "'")) {
      quote = ch;
      continue;
    }
    if (ch === "<") {
      depth++;
      continue;
    }
    if (ch === ">" && depth > 0) {
      depth--;
      continue;
    }
    if (depth === 0 && ch === "\n") {
      const seg = html.slice(start, i).trim();
      if (seg) out.push(seg);
      start = i + 1;
    }
  }
  const tail = html.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function hasBalancedAngleBrackets(fragment: string): boolean {
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < fragment.length; i++) {
    const ch = fragment[i]!;
    if (quote) {
      if (ch === quote && fragment[i - 1] !== "\\") quote = null;
      continue;
    }
    if (depth > 0 && (ch === '"' || ch === "'")) {
      quote = ch;
      continue;
    }
    if (ch === "<") depth++;
    else if (ch === ">") {
      if (depth === 0) return false;
      depth--;
    }
  }
  return depth === 0;
}

function splitParagraphInnerLines(part: string): string[] {
  const trimmed = part.trim();
  const pMatch = trimmed.match(/^<p\b[^>]*>([\s\S]*)<\/p>$/i);
  const inner = pMatch ? pMatch[1] : (!/^</.test(trimmed) ? trimmed : null);
  if (!inner) return [trimmed];

  // Double `<br>` breaks (outside tag attributes) split into separate aligned blocks
  const byDoubleBr = inner
    .split(/(?:<br\s*\/?>\s*){2,}/gi)
    .map((s) => s.trim())
    .filter(Boolean);
  if (byDoubleBr.length > 1 && byDoubleBr.every(hasBalancedAngleBrackets)) {
    return byDoubleBr.map((seg) => `<p>${seg}</p>`);
  }

  // Single line breaks (`<br>` or `\n` strictly outside HTML `<...>` tags!) split social threads line-by-line
  const normalizedBr = inner.replace(/<br\s*\/?>/gi, "\n");
  const bySingle = splitOutsideHtmlTags(normalizedBr);
  if (
    bySingle.length > 1 &&
    bySingle.length <= 16 &&
    bySingle.every(hasBalancedAngleBrackets) &&
    bySingle.some((seg) => stripTagsToPlain(seg).length >= 18)
  ) {
    return bySingle.map((seg) => `<p>${seg}</p>`);
  }

  return [pMatch ? trimmed : `<p>${trimmed}</p>`];
}

// /article/bilingual-translate 每次只接收前 48 段，限制应作用于单次请求。
const ARTICLE_BATCH_SIZE = 48;

export async function translateArticleBatches(
  texts: string[],
  request: (batch: string[]) => Promise<{ translations: (string | null)[] }>,
  isCurrent: () => boolean,
  apply: (translations: Record<string, string>) => void,
): Promise<number> {
  let count = 0;
  for (let start = 0; start < texts.length; start += ARTICLE_BATCH_SIZE) {
    if (!isCurrent()) break;
    const batch = texts.slice(start, start + ARTICLE_BATCH_SIZE);
    const result = await request(batch);
    // 等待期间可能已经切换文章，旧请求不能写入新文章或继续发起下一批。
    if (!isCurrent()) break;
    const translated: Record<string, string> = Object.create(null);
    batch.forEach((text, index) => {
      const zh = result?.translations?.[index]?.trim();
      if (zh) {
        translated[text] = zh;
        count++;
      }
    });
    if (Object.keys(translated).length) apply(translated);
  }
  return count;
}

const MD_FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const MD_RULE_RE = /^ {0,3}(?:-\s*){3,}$|^ {0,3}(?:\*\s*){3,}$|^ {0,3}(?:_\s*){3,}$/;
const MD_IMAGE_ONLY_RE = /^\s*!\[[^\]]*\]\((?:[^()]|\([^)]*\))*\)\s*$/;
const MD_HEADING_RE = /^ {0,3}#{1,6}\s+/;
const MD_QUOTE_RE = /^ {0,3}>/;
const MD_LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)])\s+/;
const MD_TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;

function isMarkdownTableStart(lines: string[], idx: number): boolean {
  const cur = lines[idx] ?? "";
  const next = lines[idx + 1] ?? "";
  return cur.includes("|") && MD_TABLE_SEP_RE.test(next);
}

function isMarkdownBlockStarter(lines: string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  if (!line.trim()) return true;
  if (MD_FENCE_RE.test(line)) return true;
  if (MD_RULE_RE.test(line)) return true;
  if (MD_IMAGE_ONLY_RE.test(line)) return true;
  if (MD_HEADING_RE.test(line)) return true;
  if (MD_QUOTE_RE.test(line)) return true;
  if (MD_LIST_ITEM_RE.test(line)) return true;
  if (isMarkdownTableStart(lines, idx)) return true;
  return false;
}

function extractMarkdownBlocks(md: string): {
  blocks: TranslatableBlock[];
  translatableTexts: string[];
  blockToTextIdx: (number | null)[];
} {
  const normalized = (md || "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const blocks: TranslatableBlock[] = [];
  const translatableTexts: string[] = [];
  const blockToTextIdx: (number | null)[] = [];

  const pushBlock = (kind: BilingualBlockKind, raw: string, forceNonTranslatable = false) => {
    const chunk = raw.trimEnd();
    if (!chunk.trim()) return;
    const plain = forceNonTranslatable ? "" : stripMarkdownToPlain(chunk);
    const canTranslate =
      !forceNonTranslatable &&
      kind !== "code" &&
      plain.length >= 4 &&
      isNonChineseText(plain);

    blocks.push({
      kind,
      rawHtml: chunk,
      plainText: plain,
      isBlockTag: true,
      translatable: canTranslate,
    });
    if (canTranslate) {
      blockToTextIdx.push(translatableTexts.length);
      translatableTexts.push(plain);
    } else {
      blockToTextIdx.push(null);
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    const fenceMatch = line.match(MD_FENCE_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const closeChar = marker[0]!;
      const buf: string[] = [line];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        buf.push(cur);
        i++;
        const trimmedCur = cur.trim();
        if (
          trimmedCur.length >= marker.length &&
          new RegExp(`^${closeChar}{${marker.length},}$`).test(trimmedCur)
        ) {
          break;
        }
      }
      pushBlock("code", buf.join("\n"), true);
      continue;
    }

    if (isMarkdownTableStart(lines, i)) {
      const buf: string[] = [line, lines[i + 1]!];
      i += 2;
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) {
        buf.push(lines[i]!);
        i++;
      }
      pushBlock("paragraph", buf.join("\n"), true);
      continue;
    }

    if (MD_RULE_RE.test(line) || MD_IMAGE_ONLY_RE.test(line)) {
      pushBlock("paragraph", line.trim(), true);
      i++;
      continue;
    }

    if (MD_HEADING_RE.test(line)) {
      pushBlock("heading", line.trim());
      i++;
      continue;
    }

    if (MD_QUOTE_RE.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && MD_QUOTE_RE.test(lines[i]!)) {
        buf.push(lines[i]!);
        i++;
      }
      pushBlock("quote", buf.join("\n"));
      continue;
    }

    if (MD_LIST_ITEM_RE.test(line)) {
      const buf: string[] = [line];
      i++;
      while (i < lines.length) {
        const cur = lines[i]!;
        if (!cur.trim()) break;
        if (
          MD_LIST_ITEM_RE.test(cur) ||
          MD_HEADING_RE.test(cur) ||
          MD_FENCE_RE.test(cur) ||
          MD_RULE_RE.test(cur) ||
          MD_QUOTE_RE.test(cur) ||
          MD_IMAGE_ONLY_RE.test(cur) ||
          isMarkdownTableStart(lines, i)
        ) {
          break;
        }
        buf.push(cur);
        i++;
      }
      pushBlock("list", buf.join("\n"));
      continue;
    }

    const buf: string[] = [line];
    i++;
    while (i < lines.length && !isMarkdownBlockStarter(lines, i)) {
      buf.push(lines[i]!);
      i++;
    }
    pushBlock("paragraph", buf.join("\n"));
  }

  return { blocks, translatableTexts, blockToTextIdx };
}

/**
 * 将 HTML、Markdown 或纯文本拆分为可独立逐行/逐段对照的翻译单元，跳过代码块、表格、图片、纯 URL 与数字行。
 */
export function extractTranslatableBlocks(
  htmlOrText: string,
  format: BilingualSourceFormat = "html",
): {
  blocks: TranslatableBlock[];
  translatableTexts: string[];
  blockToTextIdx: (number | null)[];
} {
  const trimmed = (htmlOrText || "").trim();
  if (!trimmed) return { blocks: [], translatableTexts: [], blockToTextIdx: [] };
  if (format === "markdown") return extractMarkdownBlocks(trimmed);

  const coarseParts = /<(?:p|h[1-6]|li|blockquote|pre|div)\b/i.test(trimmed)
    ? trimmed.split(BLOCK_SPLIT_RE).filter((part) => part.trim().length > 0)
    : trimmed.split(/\n{2,}/).filter((part) => part.trim().length > 0);

  const rawParts: string[] = [];
  for (const part of coarseParts) {
    const kind = detectBlockKind(part);
    if (kind === "paragraph") {
      rawParts.push(...splitParagraphInnerLines(part));
    } else {
      rawParts.push(part);
    }
  }

  const blocks: TranslatableBlock[] = [];
  const translatableTexts: string[] = [];
  const blockToTextIdx: (number | null)[] = [];

  for (const part of rawParts) {
    const kind = detectBlockKind(part);
    const isBlock = /^<(?:p|h[1-6]|li|blockquote|pre|div)\b/i.test(part.trim());
    const plain = stripTagsToPlain(part);
    const wrapped = isBlock ? part : `<p>${part.replace(/\n/g, "<br/>")}</p>`;
    const canTranslate =
      kind !== "code" &&
      plain.length >= 4 &&
      isNonChineseText(plain);

    blocks.push({
      kind,
      rawHtml: wrapped,
      plainText: plain,
      isBlockTag: isBlock,
      translatable: canTranslate,
    });

    if (canTranslate) {
      blockToTextIdx.push(translatableTexts.length);
      translatableTexts.push(plain);
    } else {
      blockToTextIdx.push(null);
    }
  }

  return { blocks, translatableTexts, blockToTextIdx };
}

/**
 * 为外链全文字段或纯 HTML 输出降级合成双语 HTML。
 */
export function composeBilingualHtml(
  htmlOrText: string,
  translations: Record<string, string>,
  mode: BilingualDisplayMode,
): string {
  if (mode === "orig") return htmlOrText;

  const { blocks } = extractTranslatableBlocks(htmlOrText);
  if (blocks.length === 0) return htmlOrText;

  const out: string[] = [];
  for (const blk of blocks) {
    const zh = translations[blk.plainText];
    if (mode === "zh") {
      if (zh) {
        out.push(`<p>${escapeHtml(zh)}</p>`);
      } else {
        out.push(blk.rawHtml);
      }
      continue;
    }

    out.push(blk.rawHtml);
    if (zh && zh.trim() !== blk.plainText) {
      out.push(`<blockquote data-sip-bilingual="1">${escapeHtml(zh)}</blockquote>`);
    }
  }

  return out.join("\n");
}
