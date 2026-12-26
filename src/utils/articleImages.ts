/**
 * [INPUT]: TextView 提供正文图片和链接。articleInk 校验字色。socialMeta 处理图片代理。wechatLinks 解包原文跳转。
 * [OUTPUT]: 压平过深的引用，保留正文顺序。正文和灯箱共用原图。原图按栏宽显示，保留加载中的点击区域。保留普通链接、装饰图片和缩图到原图的映射。
 * [POS]: RSS、剪藏、双语正文和助理 Markdown 共用的图片归一化与灯箱入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  TextView,
  type TextViewBlock,
  type TextViewDocument,
  type TextViewImage,
  type TextViewInline,
} from "nsh/base";
import { articleInk, type ReadingColors } from "./articleInk";
import { openImageLightbox } from "../store/appStore";
import { resolveSocialMediaUrl } from "./socialMeta";
import {
  WECHAT_OPEN_IN_BROWSER_LABEL,
  isWechatMobileOpenText,
  unwrapWechatLinkProxyUrl,
} from "./wechatLinks";

export interface ArticleImageItem {
  src: string;
  caption?: string | null;
  thumbnailSources?: string[];
}

export interface PreparedDocumentImages {
  doc: TextViewDocument;
  images: ArticleImageItem[];
}

const SKIP_GALLERY_SRC_RE =
  /(?:spacer|pixel|tracking|1x1|favicon|twemoji|emoji\/|shields\.io|badgen\.net|\.svg(?:$|\?))/i;

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i;
const AD_IMAGE_LINK_RE = /(?:^|[./_-])(?:ads?|beacons?|trackers?|doubleclick|googlesyndication|adservice)(?:[./_-]|$)/i;

const GENERIC_CAPTION_RE =
  /^(?:image|img|photo|picture|pic|配图|X\s*配图|图片|cover|banner|avatar|\d+)$/i;

const BARE_FILENAME_RE = /^[\w.-]+\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/** Normalizes relative, protocol-relative, and anti-hotlink social/WeChat image URLs. */
export function normalizeArticleImageUrl(raw: string, baseUrl?: string | null): string {
  const trimmed = (raw ?? "").trim().replace(/&amp;/gi, "&");
  if (!trimmed) return "";

  const lower = trimmed.toLowerCase();
  if (lower.startsWith("data:") || lower.startsWith("file:") || lower.startsWith("blob:")) {
    return trimmed;
  }

  let resolved = trimmed;
  if (resolved.startsWith("//")) {
    resolved = `https:${resolved}`;
  } else if (!/^https?:\/\//i.test(resolved)) {
    const base = (baseUrl ?? "").trim();
    if (/^https?:\/\//i.test(base)) {
      try {
        resolved = new URL(resolved, base).href;
      } catch {
        // Keep original string if URL resolution fails
      }
    }
  }

  if (/^https?:\/\//i.test(resolved)) {
    return resolveSocialMediaUrl(resolved, "image");
  }
  return resolved;
}

/** Skips tracking pixels, tiny decorative icons/badges, and SVGs from the Lightbox gallery. */
export function isSkippableGalleryImage(img: TextViewImage): boolean {
  const src = (img.src ?? "").trim();
  if (!src) return true;
  if (/^data:image\/svg/i.test(src)) return true;
  if (SKIP_GALLERY_SRC_RE.test(src)) return true;
  if (typeof img.width === "number" && img.width > 0 && img.width <= 32) return true;
  if (typeof img.height === "number" && img.height > 0 && img.height <= 32) return true;
  return false;
}

// 只提升路径有明确图像扩展名的 HTTP(S) 链接。查询参数里的文件名不代表图像。
function linkedImageSource(raw: string, baseUrl?: string | null): string {
  const link = raw.trim().replace(/&amp;/gi, "&");
  if (!link || link.startsWith("#") || link.startsWith("?")) return "";
  try {
    const base = baseUrl && /^https?:\/\//i.test(baseUrl) ? baseUrl : undefined;
    const url = new URL(link.startsWith("//") && !base ? `https:${link}` : link, base);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password ||
        !IMAGE_EXT_RE.test(url.pathname) || AD_IMAGE_LINK_RE.test(url.hostname + url.pathname) ||
        isSkippableGalleryImage({ src: url.href })) return "";
    return normalizeArticleImageUrl(url.href);
  } catch {
    return "";
  }
}

/** Filters generic placeholder alt/title strings into clean optional Lightbox captions. */
export function sanitizeImageCaption(img: TextViewImage): string | null {
  const raw = (img.title || img.alt || "").trim();
  if (!raw || raw.length <= 1) return null;
  if (GENERIC_CAPTION_RE.test(raw)) return null;
  if (/^https?:\/\//i.test(raw)) return null;
  if (BARE_FILENAME_RE.test(raw)) return null;
  if (raw.length > 160) return `${raw.slice(0, 159)}…`;
  return raw;
}

function isWhitespaceText(node: TextViewInline): boolean {
  if (node.type === "break") return true;
  if (node.type !== "text") return false;
  return node.text.replace(/[\s\u00a0\u200b\u200c\u200d\ufeff]+/g, "") === "";
}

function extractSoleImageFromInlines(content: TextViewInline[]): (TextViewImage & { type: "image" }) | null {
  let found: (TextViewImage & { type: "image" }) | null = null;
  for (const child of content) {
    if (isWhitespaceText(child)) continue;
    if (child.type === "image" && !found) {
      found = child;
      continue;
    }
    if (
      !found &&
      (child.type === "textStyle" ||
        child.type === "strong" ||
        child.type === "emphasis" ||
        child.type === "underline" ||
        child.type === "small" ||
        child.type === "highlight")
    ) {
      const inner = extractSoleImageFromInlines(child.content);
      if (inner) {
        found = inner;
        continue;
      }
    }
    return null;
  }
  return found;
}

function stripBlockImageDimensions(
  img: TextViewImage & { type: "image" }
): TextViewImage & { type: "image" } {
  if (img.height === undefined && (img.width === undefined || img.width === "100%")) return img;
  // Preserve compact explicit dimensions (e.g. small diagrams/QR codes <= 360pt)
  // that fit comfortably inside any reading column without overflow or layout shift.
  const smallWidth = typeof img.width === "number" && img.width > 0 && img.width <= 360;
  const smallOrUnsetHeight =
    img.height === undefined ||
    (typeof img.height === "number" && img.height > 0 && img.height <= 360);
  if (smallWidth && smallOrUnsetHeight) return img;
  const { width: _w, height: _h, ...rest } = img;
  return rest;
}

function isFormattingWrapper(
  node: TextViewInline
): node is Extract<
  TextViewInline,
  {
    type:
      | "textStyle"
      | "strong"
      | "emphasis"
      | "strikethrough"
      | "underline"
      | "superscript"
      | "subscript"
      | "small"
      | "highlight";
  }
> {
  return (
    node.type === "textStyle" ||
    node.type === "strong" ||
    node.type === "emphasis" ||
    node.type === "strikethrough" ||
    node.type === "underline" ||
    node.type === "superscript" ||
    node.type === "subscript" ||
    node.type === "small" ||
    node.type === "highlight"
  );
}

/** Returns the image if this inline node represents a standalone non-skippable content image. */
function extractBlockContentImage(
  node: TextViewInline
): (TextViewImage & { type: "image" }) | null {
  if (node.type === "image") {
    return isSkippableGalleryImage(node) ? null : node;
  }
  if (isFormattingWrapper(node)) {
    const sole = extractSoleImageFromInlines(node.content);
    if (sole && !isSkippableGalleryImage(sole)) return sole;
  }
  return null;
}

function hasAnyBlockContentImage(inlines: TextViewInline[]): boolean {
  for (const node of inlines) {
    if (extractBlockContentImage(node)) return true;
    if (isFormattingWrapper(node) && hasAnyBlockContentImage(node.content)) {
      return true;
    }
  }
  return false;
}

function trimEdgeBreaks(inlines: TextViewInline[]): TextViewInline[] {
  let start = 0;
  let end = inlines.length;
  while (start < end && isWhitespaceText(inlines[start])) start++;
  while (end > start && isWhitespaceText(inlines[end - 1])) end--;
  if (start === 0 && end === inlines.length) return inlines;
  return inlines.slice(start, end);
}

type SplitInlineSegment =
  | { kind: "inlines"; content: TextViewInline[] }
  | { kind: "image"; image: TextViewImage & { type: "image" } };

/**
 * Splits a mixed paragraph's inline stream around non-skippable content images so each
 * content image becomes its own standalone paragraph (clamped to content box width with
 * natural aspect ratio) instead of an inline-in-text image that overflows or shrinks.
 */
function splitInlinesByBlockImages(inlines: TextViewInline[]): SplitInlineSegment[] {
  const segments: SplitInlineSegment[] = [];
  let current: TextViewInline[] = [];

  function flushCurrent() {
    const trimmed = trimEdgeBreaks(current);
    if (trimmed.length > 0) {
      segments.push({ kind: "inlines", content: trimmed });
    }
    current = [];
  }

  for (const node of inlines) {
    const blockImg = extractBlockContentImage(node);
    if (blockImg) {
      flushCurrent();
      segments.push({ kind: "image", image: stripBlockImageDimensions(blockImg) });
      continue;
    }
    if (isFormattingWrapper(node) && hasAnyBlockContentImage(node.content)) {
      const childSegs = splitInlinesByBlockImages(node.content);
      for (const seg of childSegs) {
        if (seg.kind === "image") {
          flushCurrent();
          segments.push(seg);
        } else {
          current.push({ ...node, content: seg.content });
        }
      }
      continue;
    }
    current.push(node);
  }

  flushCurrent();
  return segments;
}

function extractInlinePlainText(inlines: TextViewInline[]): string {
  let out = "";
  for (const node of inlines) {
    if (node.type === "text") {
      out += node.text;
    } else if (node.type === "code") {
      out += node.code;
    } else if (
      node.type === "link" ||
      node.type === "strong" ||
      node.type === "emphasis" ||
      node.type === "strikethrough" ||
      node.type === "underline" ||
      node.type === "superscript" ||
      node.type === "subscript" ||
      node.type === "small" ||
      node.type === "highlight" ||
      node.type === "textStyle"
    ) {
      out += extractInlinePlainText(node.content);
    }
  }
  return out;
}

/**
 * Rewrites image URLs across a TextViewDocument AST, replaces explicit image links with
 * their full-size image, retains other links,
 * promotes mixed-paragraph content images to standalone responsive blocks without fixed
 * pixel overflow, and collects clean gallery items in reading order.
 */
export function prepareDocumentImages(
  doc: TextViewDocument,
  opts?: { baseUrl?: string | null; colors?: ReadingColors }
): PreparedDocumentImages {
  let resolveInk: ReturnType<typeof articleInk> | undefined;
  const baseUrl = opts?.baseUrl ?? null;
  const images = new Map<string, ArticleImageItem>();

  function collectImage(img: TextViewImage, linkedSrc?: string): TextViewImage {
    const normalizedSrc = normalizeArticleImageUrl(img.src, baseUrl);
    let nextImg =
      normalizedSrc && normalizedSrc !== img.src ? { ...img, src: normalizedSrc } : img;
    const originalSrc = linkedSrc !== nextImg.src ? linkedSrc : undefined;
    if (originalSrc) {
      // 原图按栏宽显示。NSH 读取固有尺寸前仍需保留可点区域。
      const { width: _w, height: _h, ...rest } = nextImg;
      nextImg = { ...rest, src: originalSrc, width: "100%" };
    }
    if (!isSkippableGalleryImage(nextImg) && nextImg.src) {
      const entry: ArticleImageItem = images.get(nextImg.src) ?? {
        src: nextImg.src,
        caption: sanitizeImageCaption(nextImg),
      };
      if (originalSrc && normalizedSrc) {
        const thumbnailSources = entry.thumbnailSources ??= [];
        if (!thumbnailSources.includes(normalizedSrc)) thumbnailSources.push(normalizedSrc);
      }
      images.set(nextImg.src, entry);
    }
    return nextImg;
  }

  function mapInlines(inlines: TextViewInline[], inheritInk = false): TextViewInline[] {
    let changed = false;
    const out: TextViewInline[] = [];

    for (const node of inlines) {
      if (node.type === "image") {
        const nextImg = collectImage(node);
        if (nextImg !== node) {
          changed = true;
          out.push({ type: "image", ...nextImg });
        } else {
          out.push(node);
        }
        continue;
      }

      if (node.type === "link") {
        const soleImg = extractSoleImageFromInlines(node.content);
        if (soleImg) {
          const candidateSrc = normalizeArticleImageUrl(soleImg.src, baseUrl);
          const candidateCheck: TextViewImage = { ...soleImg, src: candidateSrc };
          const originalSrc = !isSkippableGalleryImage(soleImg) && !isSkippableGalleryImage(candidateCheck)
            && linkedImageSource(node.url, baseUrl);
          if (originalSrc) {
            const collected = collectImage(soleImg, originalSrc);
            changed = true;
            out.push({ type: "image", ...collected });
            continue;
          }
        }

        const nextContent = mapInlines(node.content, true);
        const unwrappedUrl = unwrapWechatLinkProxyUrl(node.url, baseUrl);
        if (unwrappedUrl) {
          const rewrittenContent = isWechatMobileOpenText(extractInlinePlainText(nextContent))
            ? [{ type: "text" as const, text: WECHAT_OPEN_IN_BROWSER_LABEL }]
            : nextContent;
          changed = true;
          out.push({ ...node, url: unwrappedUrl, content: rewrittenContent });
          continue;
        }
        if (nextContent !== node.content) {
          changed = true;
          out.push({ ...node, content: nextContent });
        } else {
          out.push(node);
        }
        continue;
      }

      if (
        node.type === "strong" ||
        node.type === "emphasis" ||
        node.type === "strikethrough" ||
        node.type === "underline" ||
        node.type === "superscript" ||
        node.type === "subscript" ||
        node.type === "small" ||
        node.type === "highlight" ||
        node.type === "textStyle"
      ) {
        // 链接和实色标记由 NSH 自行配色。只校验发布者的字色，保留粗体与文本位置。
        const nextContent = mapInlines(node.content, inheritInk || node.type === "highlight");
        if (node.type === "textStyle" && node.color && opts?.colors) {
          const color = inheritInk ? undefined : (resolveInk ??= articleInk(opts.colors))(node.color);
          if (color !== node.color) {
            changed = true;
            out.push({ ...node, content: nextContent, color });
            continue;
          }
        }
        if (nextContent !== node.content) {
          changed = true;
          out.push({ ...node, content: nextContent });
        } else {
          out.push(node);
        }
        continue;
      }

      out.push(node);
    }

    return changed ? out : inlines;
  }

  // NSH 的原生参数最多嵌套 64 层。引用块与 children 数组各占一层。
  // 给行内样式和划线留出空间，只在展示副本上展开过深的引用。
  const maxQuoteDepth = 16;
  function mapBlocks(blocks: TextViewBlock[], depth = 0): TextViewBlock[] {
    let changed = false;
    const nextBlocks: TextViewBlock[] = [];

    for (const block of blocks) {
      switch (block.type) {
        case "paragraph": {
          const nextContent = mapInlines(block.content);
          if (hasAnyBlockContentImage(nextContent)) {
            const segments = splitInlinesByBlockImages(nextContent);
            if (segments.length > 0) {
              const isUnchangedSingleImage =
                segments.length === 1 &&
                segments[0].kind === "image" &&
                block.content.length === 1 &&
                block.content[0] === segments[0].image;
              if (!isUnchangedSingleImage) {
                changed = true;
                for (const seg of segments) {
                  if (seg.kind === "image") {
                    nextBlocks.push({ type: "paragraph", content: [seg.image] });
                  } else {
                    nextBlocks.push({ type: "paragraph", content: seg.content });
                  }
                }
                break;
              }
            }
          }
          if (nextContent !== block.content) {
            changed = true;
            nextBlocks.push({ ...block, content: nextContent });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "heading": {
          const nextContent = mapInlines(block.content);
          if (nextContent !== block.content) {
            changed = true;
            nextBlocks.push({ ...block, content: nextContent });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "blockquote": {
          const nextChildren = mapBlocks(block.children, depth + 1);
          if (depth >= maxQuoteDepth) {
            changed = true;
            for (const child of nextChildren) nextBlocks.push(child);
          } else if (nextChildren !== block.children) {
            changed = true;
            nextBlocks.push({ ...block, children: nextChildren });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "list": {
          let listChanged = false;
          const nextItems = block.items.map((item) => {
            const nextChildren = mapBlocks(item.children, depth + 2);
            if (nextChildren !== item.children) {
              listChanged = true;
              return { ...item, children: nextChildren };
            }
            return item;
          });
          if (listChanged) {
            changed = true;
            nextBlocks.push({ ...block, items: nextItems });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "details": {
          const nextSummary = mapInlines(block.summary);
          const nextChildren = mapBlocks(block.children, depth + 1);
          if (nextSummary !== block.summary || nextChildren !== block.children) {
            changed = true;
            nextBlocks.push({ ...block, summary: nextSummary, children: nextChildren });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "table": {
          let tableChanged = false;
          const normalizeCellInlines = (cellContent: TextViewInline[]): TextViewInline[] => {
            const mapped = mapInlines(cellContent);
            const soleImg = extractSoleImageFromInlines(mapped);
            if (soleImg && !isSkippableGalleryImage(soleImg)) {
              const clean = stripBlockImageDimensions(soleImg);
              if (mapped.length !== 1 || mapped[0] !== clean) {
                return [clean];
              }
            }
            return mapped;
          };
          const nextHead = block.head.map((cell) => {
            const nextContent = normalizeCellInlines(cell.content);
            if (nextContent !== cell.content) {
              tableChanged = true;
              return { ...cell, content: nextContent };
            }
            return cell;
          });
          const nextRows = block.rows?.map((row) =>
            row.map((cell) => {
              const nextContent = normalizeCellInlines(cell.content);
              if (nextContent !== cell.content) {
                tableChanged = true;
                return { ...cell, content: nextContent };
              }
              return cell;
            })
          );
          if (tableChanged) {
            changed = true;
            nextBlocks.push({ ...block, head: nextHead, rows: nextRows });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        case "custom": {
          const nextChildren = block.children ? mapBlocks(block.children, depth + 1) : undefined;
          const nextContent = block.content ? mapInlines(block.content) : undefined;
          if (nextChildren !== block.children || nextContent !== block.content) {
            changed = true;
            nextBlocks.push({ ...block, children: nextChildren, content: nextContent });
          } else {
            nextBlocks.push(block);
          }
          break;
        }
        default:
          nextBlocks.push(block);
          break;
      }
    }

    return changed ? nextBlocks : blocks;
  }

  const nextBlocks = mapBlocks(doc.blocks);
  let footnotesChanged = false;
  const nextFootnotes = doc.footnotes?.map((fn) => {
    const nextChildren = mapBlocks(fn.children);
    if (nextChildren !== fn.children) {
      footnotesChanged = true;
      return { ...fn, children: nextChildren };
    }
    return fn;
  });

  const nextDoc: TextViewDocument =
    nextBlocks !== doc.blocks || footnotesChanged
      ? { ...doc, blocks: nextBlocks, footnotes: nextFootnotes }
      : doc;

  return { doc: nextDoc, images: [...images.values()] };
}

/** Opens the unified MediaLightbox at the clicked image within the prepared document gallery. */
export function openDocumentImageLightbox(
  images: ArticleImageItem[],
  clickedSrc: string,
  originUrl?: string | null
): void {
  const rawClicked = (clickedSrc ?? "").trim();
  const normalized = normalizeArticleImageUrl(rawClicked, originUrl);
  const matches = (src: string) => src === rawClicked || (normalized !== "" && src === normalized);
  const direct = images.findIndex((item) => matches(item.src));
  const idx = direct >= 0 ? direct : images.findIndex((item) => item.thumbnailSources?.some(matches));
  if (idx >= 0) {
    openImageLightbox(
      images.map((item) => item.src),
      idx,
      {
        originUrl: originUrl ?? null,
        captions: images.map((item) => item.caption ?? null),
      }
    );
    return;
  }

  const fallback = normalized || rawClicked;
  if (!fallback) return;
  openImageLightbox([fallback], 0, { originUrl: originUrl ?? null });
}

/** Lazy on-click helper for Markdown surfaces (e.g. AI Companion Deep Read / Guide / Chat). */
export function openMarkdownImageLightbox(
  markdown: string,
  clickedSrc: string,
  originUrl?: string | null
): void {
  const parsed = TextView.parse(markdown || "");
  const prepared = prepareDocumentImages(parsed, { baseUrl: originUrl });
  openDocumentImageLightbox(prepared.images, clickedSrc, originUrl);
}
