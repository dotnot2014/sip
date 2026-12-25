/**
 * [INPUT]: Passage 选文、HighlightItem 列表与可选的 AnchorResult 映射。依赖 highlightAnchor 与 textHighlights。
 * [OUTPUT]: 纯函数 isEditableHighlight、hasHighlightThought、extractBookCfi 与 findOverlappingHighlight，用于跨文章、字幕、电子书、伴读与漫步识别重叠已有划线。
 * [POS]: 为 SelectionBar 及各阅读器提供零副作用的重叠判定，避免重复叠划并切入取消划线/原地改色管理态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { HighlightItem } from "../types";
import type { Passage } from "../store/selection";
import { normalizeText, parseHighlightAnchor, type AnchorResult } from "./highlightAnchor";
import { stripHighlightColorTag } from "./textHighlights";

export interface OverlapMatchOptions {
  anchorResults?: ReadonlyMap<string, AnchorResult>;
  selectionRange?: { start: number; end: number } | null;
}

export function isEditableHighlight(h: Pick<HighlightItem, "id" | "sourceKind">): boolean {
  return !h.id.startsWith("docnote:") && h.sourceKind !== "weread";
}

export function hasHighlightThought(h: Pick<HighlightItem, "note">): boolean {
  return stripHighlightColorTag(h.note || "").length > 0;
}

export function extractBookCfi(sourceUrl?: string | null): string {
  const url = (sourceUrl || "").trim();
  if (!url.startsWith("sip://book/")) return "";
  const qs = url.split("?")[1] || "";
  return new URLSearchParams(qs).get("cfi")?.trim() || "";
}

export function isPageLevelBookCfi(cfi?: string | null): boolean {
  return /^pdf-page:/i.test((cfi || "").trim());
}

function extractBookPage(sourceUrl?: string | null, positionOrder?: number): number {
  const url = (sourceUrl || "").trim();
  if (url.startsWith("sip://book/")) {
    const qs = url.split("?")[1] || "";
    const params = new URLSearchParams(qs);
    const p = Number(params.get("page") || 0);
    if (Number.isFinite(p) && p > 0) return p;
    const cfi = params.get("cfi")?.trim() || "";
    const pdfMatch = /^pdf-page:(\d+)/i.exec(cfi);
    if (pdfMatch) {
      const parsed = Number(pdfMatch[1]);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return typeof positionOrder === "number" && Number.isFinite(positionOrder) && positionOrder > 0
    ? positionOrder
    : 0;
}

interface ParsedEpubCfi {
  spine: string;
  startNode: string;
  startOffset: number | null;
  endNode: string;
  endOffset: number | null;
  hasBang: boolean;
  rawInner: string;
}

function splitCfiNodeOffset(stepPath: string): { node: string; offset: number | null } {
  const colonIdx = stepPath.lastIndexOf(":");
  if (colonIdx === -1) return { node: stepPath, offset: null };
  const num = Number(stepPath.slice(colonIdx + 1));
  if (!Number.isFinite(num)) return { node: stepPath, offset: null };
  return { node: stepPath.slice(0, colonIdx), offset: num };
}

function parseEpubCfi(cfi: string): ParsedEpubCfi | null {
  const trimmed = cfi.trim();
  if (!trimmed.startsWith("epubcfi(") || !trimmed.endsWith(")")) return null;
  const inner = trimmed.slice("epubcfi(".length, -1).trim();
  if (!inner) return null;
  const bangIdx = inner.indexOf("!");
  if (bangIdx === -1) {
    return {
      spine: inner,
      startNode: "",
      startOffset: null,
      endNode: "",
      endOffset: null,
      hasBang: false,
      rawInner: inner,
    };
  }
  const spine = inner.slice(0, bangIdx);
  const local = inner.slice(bangIdx + 1);
  const parts = local.split(",");
  if (parts.length === 3) {
    const base = parts[0];
    const s = splitCfiNodeOffset(base + parts[1]);
    const e = splitCfiNodeOffset(base + parts[2]);
    return {
      spine,
      startNode: s.node,
      startOffset: s.offset,
      endNode: e.node,
      endOffset: e.offset,
      hasBang: true,
      rawInner: inner,
    };
  }
  const single = splitCfiNodeOffset(local);
  return {
    spine,
    startNode: single.node,
    startOffset: single.offset,
    endNode: single.node,
    endOffset: single.offset,
    hasBang: true,
    rawInner: inner,
  };
}

function isCfiStepPrefix(a: string, b: string): boolean {
  const sa = a.split("/").filter(Boolean);
  const sb = b.split("/").filter(Boolean);
  const minLen = Math.min(sa.length, sb.length);
  if (minLen === 0) return false;
  for (let i = 0; i < minLen; i++) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

function epubCfiCompatibility(a: string, b: string): "exact" | "compatible" | "disjoint" {
  if (a === b) return "exact";
  const pa = parseEpubCfi(a);
  const pb = parseEpubCfi(b);
  if (!pa || !pb) return "compatible";

  if (pa.hasBang && pb.hasBang) {
    if (pa.spine !== pb.spine) return "disjoint";
    // Both are single-node ranges: check node path & character offset overlap
    if (
      pa.startNode &&
      pa.startNode === pa.endNode &&
      pb.startNode &&
      pb.startNode === pb.endNode
    ) {
      if (pa.startNode !== pb.startNode) return "disjoint";
      if (
        pa.startOffset !== null &&
        pa.endOffset !== null &&
        pb.startOffset !== null &&
        pb.endOffset !== null &&
        pa.endOffset > pa.startOffset &&
        pb.endOffset > pb.startOffset
      ) {
        const ov = rangeOverlap(pa.startOffset, pa.endOffset, pb.startOffset, pb.endOffset);
        return ov.matched ? "compatible" : "disjoint";
      }
    }
    return "compatible";
  }

  if (!pa.hasBang && !pb.hasBang) {
    return isCfiStepPrefix(pa.rawInner, pb.rawInner) ? "compatible" : "disjoint";
  }

  // One has '!' (detailed) and one does not (spine-level): check spine prefix
  return isCfiStepPrefix(pa.spine, pb.spine) ? "compatible" : "disjoint";
}

function rangeOverlap(
  selStart: number,
  selEnd: number,
  hlStart: number,
  hlEnd: number
): { matched: boolean; ratio: number; distance: number } {
  const selLen = selEnd - selStart;
  const hlLen = hlEnd - hlStart;
  if (selLen <= 0 || hlLen <= 0) {
    return { matched: false, ratio: 0, distance: Infinity };
  }
  const overlap = Math.min(selEnd, hlEnd) - Math.max(selStart, hlStart);
  if (overlap <= 0) {
    return { matched: false, ratio: 0, distance: Infinity };
  }
  const selInsideHl = selStart >= hlStart && selEnd <= hlEnd;
  const hlInsideSel = hlStart >= selStart && hlEnd <= selEnd;
  const ratio = overlap / Math.min(selLen, hlLen);
  const matched = selInsideHl || hlInsideSel || ratio >= 0.5;
  const distance = Math.abs(selStart - hlStart) + Math.abs(selEnd - hlEnd);
  return { matched, ratio, distance };
}

function textOverlap(selNorm: string, hlNorm: string): { matched: boolean; ratio: number } {
  if (!selNorm || !hlNorm) return { matched: false, ratio: 0 };
  if (selNorm === hlNorm) return { matched: true, ratio: 1 };
  if (hlNorm.includes(selNorm) || selNorm.includes(hlNorm)) {
    return { matched: true, ratio: 1 };
  }
  const minLen = Math.min(selNorm.length, hlNorm.length);
  const threshold = Math.ceil(minLen * 0.5);
  for (let len = minLen; len >= threshold; len--) {
    if (
      selNorm.endsWith(hlNorm.slice(0, len)) ||
      hlNorm.endsWith(selNorm.slice(0, len))
    ) {
      return { matched: true, ratio: len / minLen };
    }
  }
  return { matched: false, ratio: 0 };
}

interface ScoredCandidate {
  item: HighlightItem;
  exactBonus: number;
  ratio: number;
  distance: number;
}

function pickBest(candidates: ScoredCandidate[]): HighlightItem | null {
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    if (b.exactBonus !== a.exactBonus) return b.exactBonus - a.exactBonus;
    if (Math.abs(b.ratio - a.ratio) > 1e-6) return b.ratio - a.ratio;
    if (a.distance !== b.distance) return a.distance - b.distance;
    return (b.item.createdAt ?? 0) - (a.item.createdAt ?? 0);
  });
  return candidates[0].item;
}

function sameSource(passage: Passage, h: HighlightItem): boolean {
  const q = passage.quote;
  if (h.sourceKind !== q.sourceKind) return false;
  if (q.sourceId) return h.sourceId === q.sourceId;
  if (q.sourceUrl && h.sourceUrl) return h.sourceUrl === q.sourceUrl;
  return false;
}

export function findOverlappingHighlight(
  passage: Passage | null | undefined,
  allHighlights: readonly HighlightItem[],
  options?: OverlapMatchOptions
): HighlightItem | null {
  if (!passage || !allHighlights.length) return null;
  const q = passage.quote;
  const selNorm = normalizeText(q.quoteOrig || "");
  if (!selNorm) return null;

  const editable = allHighlights.filter((h) => isEditableHighlight(h) && sameSource(passage, h));
  if (!editable.length) return null;

  const parsedPassageAnchor = parseHighlightAnchor(q.anchorJson);

  // 1. Article / Obsidian: prefer exact [start, end) anchor range overlap when available
  if (q.sourceKind === "article" || q.sourceKind === "obsidian") {
    const selRange =
      options?.selectionRange ??
      (parsedPassageAnchor.position &&
      parsedPassageAnchor.position.end > parsedPassageAnchor.position.start
        ? parsedPassageAnchor.position
        : null);

    if (options?.anchorResults && options.anchorResults.size > 0 && selRange) {
      const rangeMatches: ScoredCandidate[] = [];
      for (const h of editable) {
        const res = options.anchorResults.get(h.id);
        if (!res || res.orphaned) continue;
        const score = rangeOverlap(selRange.start, selRange.end, res.start, res.end);
        if (score.matched) {
          rangeMatches.push({
            item: h,
            exactBonus: res.start === selRange.start && res.end === selRange.end ? 1 : 0,
            ratio: score.ratio,
            distance: score.distance,
          });
        }
      }
      return pickBest(rangeMatches);
    }

    // Fallback for bilingual / HN / unanchored views:
    // If both sides have positional range/offset evidence, require real range overlap first.
    const hasPassageAnchor = Boolean(q.anchorJson && q.anchorJson.trim());
    const pStartFallback =
      typeof parsedPassageAnchor.raw.start === "number"
        ? parsedPassageAnchor.raw.start
        : typeof q.positionOrder === "number" && hasPassageAnchor
          ? q.positionOrder
          : null;
    const pos = typeof q.positionOrder === "number" ? q.positionOrder : 0;
    const textMatches: ScoredCandidate[] = [];
    for (const h of editable) {
      const hAnchor = parseHighlightAnchor(h.anchorJson);
      const hRange =
        hAnchor.position && hAnchor.position.end > hAnchor.position.start
          ? hAnchor.position
          : null;

      if (selRange && hRange) {
        const rScore = rangeOverlap(selRange.start, selRange.end, hRange.start, hRange.end);
        if (!rScore.matched) continue;
        textMatches.push({
          item: h,
          exactBonus: selRange.start === hRange.start && selRange.end === hRange.end ? 1 : 0,
          ratio: rScore.ratio,
          distance: rScore.distance,
        });
        continue;
      }

      // Weak-location passage (e.g. Walk card without anchorJson) must not delete an anchored
      // highlight at a specific position in the full article without positional evidence.
      if (!hasPassageAnchor && !selRange && (hRange || (h.positionOrder ?? 0) > 0)) {
        continue;
      }

      const hlNorm = normalizeText(h.quoteOrig || "");
      const hStartFallback =
        hRange?.start ??
        (typeof hAnchor.raw.start === "number"
          ? hAnchor.raw.start
          : typeof h.positionOrder === "number" && (h.positionOrder > 0 || Boolean(h.anchorJson))
            ? h.positionOrder
            : null);
      if (pStartFallback !== null && hStartFallback !== null) {
        const rScore = rangeOverlap(
          pStartFallback,
          pStartFallback + selNorm.length,
          hStartFallback,
          hStartFallback + hlNorm.length
        );
        if (!rScore.matched) continue;
        textMatches.push({
          item: h,
          exactBonus: selNorm === hlNorm && pStartFallback === hStartFallback ? 1 : 0,
          ratio: rScore.ratio,
          distance: rScore.distance,
        });
        continue;
      }

      const score = textOverlap(selNorm, hlNorm);
      if (score.matched) {
        textMatches.push({
          item: h,
          exactBonus: selNorm === hlNorm ? 1 : 0,
          ratio: score.ratio,
          distance: Math.abs((h.positionOrder ?? 0) - pos),
        });
      }
    }
    return pickBest(textMatches);
  }

  // 2. Media transcript / companion
  if (q.sourceKind === "media") {
    const pRaw = parsedPassageAnchor.raw;
    const pIdx = typeof pRaw.index === "number" ? pRaw.index : null;
    const pSection = typeof pRaw.section === "string" ? pRaw.section : null;
    const pOffset = typeof pRaw.offset === "number" && Number.isFinite(pRaw.offset) ? pRaw.offset : null;
    const pTs = typeof q.timestampSec === "number" ? q.timestampSec : null;
    const pPos = typeof q.positionOrder === "number" ? q.positionOrder : 0;

    const matches: ScoredCandidate[] = [];
    for (const h of editable) {
      const hRaw = parseHighlightAnchor(h.anchorJson).raw;
      const hIdx = typeof hRaw.index === "number" ? hRaw.index : null;
      const hSection = typeof hRaw.section === "string" ? hRaw.section : null;
      const hOffset =
        typeof hRaw.offset === "number" && Number.isFinite(hRaw.offset)
          ? hRaw.offset
          : hSection !== null && typeof h.positionOrder === "number" && Number.isFinite(h.positionOrder)
            ? h.positionOrder
            : null;

      if (pIdx !== null) {
        const sameSeg =
          hIdx !== null
            ? hIdx === pIdx
            : pTs !== null &&
              typeof h.timestampSec === "number" &&
              Math.abs(h.timestampSec - pTs) < 1.5;
        if (!sameSeg) continue;
      } else if (pSection !== null) {
        const sameSec = hSection !== null ? hSection === pSection : h.timeLabel === q.timeLabel;
        if (!sameSec) continue;
        // When both companion selection and candidate have intra-section offsets, require real range overlap
        if (pOffset !== null && hOffset !== null) {
          const selLen = Math.max(1, (q.quoteOrig || "").trim().length);
          const hlLen = Math.max(1, (h.quoteOrig || "").trim().length);
          const rScore = rangeOverlap(pOffset, pOffset + selLen, hOffset, hOffset + hlLen);
          if (!rScore.matched) continue;
          const hlNorm = normalizeText(h.quoteOrig || "");
          matches.push({
            item: h,
            exactBonus: selNorm === hlNorm && pOffset === hOffset ? 1 : 0,
            ratio: rScore.ratio,
            distance: rScore.distance,
          });
          continue;
        }
      } else {
        // Weak media passage without segment index or section (e.g. Walk card):
        // do not match anchored transcript/companion highlights.
        if (hIdx !== null || hSection !== null) continue;
      }

      const hlNorm = normalizeText(h.quoteOrig || "");
      const score = textOverlap(selNorm, hlNorm);
      if (score.matched) {
        matches.push({
          item: h,
          exactBonus: selNorm === hlNorm ? 1 : 0,
          ratio: score.ratio,
          distance: Math.abs((h.positionOrder ?? 0) - pPos),
        });
      }
    }
    return pickBest(matches);
  }

  // 3. Book drag-selection fallback (range CFI match, page-level PDF scope + text overlap, or compatible EPUB CFI)
  if (q.sourceKind === "book") {
    const pCfi = extractBookCfi(q.sourceUrl);
    const pPage = extractBookPage(q.sourceUrl, q.positionOrder);
    const pIsPageCfi = isPageLevelBookCfi(pCfi);
    const matches: ScoredCandidate[] = [];
    for (const h of editable) {
      const hCfi = extractBookCfi(h.sourceUrl);
      const hPage = extractBookPage(h.sourceUrl, h.positionOrder);
      const hIsPageCfi = isPageLevelBookCfi(hCfi);
      const hlNorm = normalizeText(h.quoteOrig || "");

      if (pCfi && hCfi) {
        if (pIsPageCfi || hIsPageCfi) {
          // Page-level locator (e.g. pdf-page:5) only scopes candidate page; NEVER skips text overlap
          if (pIsPageCfi && hIsPageCfi && pCfi !== hCfi) continue;
        } else {
          const compat = epubCfiCompatibility(pCfi, hCfi);
          if (compat === "exact") {
            matches.push({
              item: h,
              exactBonus: 2,
              ratio: 1,
              distance: 0,
            });
            continue;
          }
          if (compat === "disjoint") continue;
        }
      } else if (!pCfi && hCfi && !hIsPageCfi) {
        // Weak passage with no CFI (e.g. Walk) must not loosely match a range-anchored EPUB highlight
        if (pPage === 0 || hPage === 0 || pPage !== hPage || selNorm !== hlNorm) continue;
      }

      if (pPage > 0 && hPage > 0 && Math.abs(pPage - hPage) > 1) continue;
      const score = textOverlap(selNorm, hlNorm);
      if (score.matched) {
        matches.push({
          item: h,
          exactBonus: selNorm === hlNorm ? 1 : 0,
          ratio: score.ratio,
          distance: Math.abs(hPage - pPage),
        });
      }
    }
    return pickBest(matches);
  }

  // 4. Generic fallback (walk, web_clip, etc.)
  const pPos = typeof q.positionOrder === "number" ? q.positionOrder : 0;
  const matches: ScoredCandidate[] = [];
  for (const h of editable) {
    const hlNorm = normalizeText(h.quoteOrig || "");
    const score = textOverlap(selNorm, hlNorm);
    if (score.matched) {
      matches.push({
        item: h,
        exactBonus: selNorm === hlNorm ? 1 : 0,
        ratio: score.ratio,
        distance: Math.abs((h.positionOrder ?? 0) - pPos),
      });
    }
  }
  return pickBest(matches);
}
