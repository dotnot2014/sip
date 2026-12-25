/**
 * [INPUT]: 纯函数 findOverlappingHighlight、isEditableHighlight、hasHighlightThought 与构造的合成 Passage/HighlightItem。
 * [OUTPUT]: 验证文章锚点区间交集（含 50% 阈值、包含、多条择优、同文异位不误判）、双语回退、播客字幕、伴读与电子书重叠识别。
 * [POS]: 零 IO 纯单元测试，保障 SelectionBar 命中已有划线时不重复叠划。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { describe, expect, test } from "nsh/test";
import type { HighlightItem } from "../src/types";
import type { Passage } from "../src/store/selection";
import type { AnchorResult } from "../src/utils/highlightAnchor";
import {
  findOverlappingHighlight,
  hasHighlightThought,
  isEditableHighlight,
} from "../src/utils/highlightOverlap";

function makeHl(overrides: Partial<HighlightItem>): HighlightItem {
  return {
    id: "hl-1",
    sourceKind: "article",
    sourceId: "art-1",
    sourceTitle: "Title",
    sourceAuthor: "Author",
    sourceUrl: "https://example.invalid/a",
    quoteOrig: "hello world",
    quoteZh: "",
    note: "",
    timeLabel: "",
    createdAt: 1000,
    color: "amber",
    ...overrides,
  };
}

function makePassage(overrides: Partial<Passage["quote"]>): Passage {
  return {
    sentence: overrides.quoteOrig ?? "hello world",
    quote: {
      sourceKind: "article",
      sourceId: "art-1",
      sourceTitle: "Title",
      sourceAuthor: "Author",
      sourceUrl: "https://example.invalid/a",
      quoteOrig: "hello world",
      positionOrder: 0,
      ...overrides,
    },
  };
}

describe("highlightOverlap", () => {
  test("excludes docnote and read-only weread highlights", () => {
    const docNote = makeHl({ id: "docnote:art-1", quoteOrig: "hello world" });
    const weread = makeHl({ id: "hl-wr", sourceKind: "weread", sourceId: "book-1", quoteOrig: "hello world" });
    expect(isEditableHighlight(docNote)).toBe(false);
    expect(isEditableHighlight(weread)).toBe(false);
    expect(isEditableHighlight(makeHl({ id: "hl-ok" }))).toBe(true);

    expect(findOverlappingHighlight(makePassage({}), [docNote])).toBeNull();
    expect(
      findOverlappingHighlight(
        makePassage({ sourceKind: "weread" as any, sourceId: "book-1" }),
        [weread]
      )
    ).toBeNull();
  });

  test("hasHighlightThought strips legacy color tag prefixes", () => {
    expect(hasHighlightThought({ note: "" })).toBe(false);
    expect(hasHighlightThought({ note: "   " })).toBe(false);
    expect(hasHighlightThought({ note: "[color:sky]" })).toBe(false);
    expect(hasHighlightThought({ note: "[暖黄]   " })).toBe(false);
    expect(hasHighlightThought({ note: "[color:rose] Great point" })).toBe(true);
    expect(hasHighlightThought({ note: "My thought" })).toBe(true);
  });

  test("article anchor range matches contained, containing, and >=50% overlap; ignores <50% grazing", () => {
    const hl = makeHl({ id: "hl-a", quoteOrig: "0123456789" });
    const anchorResults = new Map<string, AnchorResult>([
      ["hl-a", { orphaned: false, start: 10, end: 20, method: "position" }],
    ]);

    // Selection strictly inside highlight: [12, 16)
    expect(
      findOverlappingHighlight(makePassage({ quoteOrig: "2345" }), [hl], {
        anchorResults,
        selectionRange: { start: 12, end: 16 },
      })?.id
    ).toBe("hl-a");

    // Highlight strictly inside selection: [5, 25)
    expect(
      findOverlappingHighlight(makePassage({ quoteOrig: "long selection" }), [hl], {
        anchorResults,
        selectionRange: { start: 5, end: 25 },
      })?.id
    ).toBe("hl-a");

    // Partial overlap = 5 / 10 = 0.5 -> matches
    expect(
      findOverlappingHighlight(makePassage({ quoteOrig: "56789abcde" }), [hl], {
        anchorResults,
        selectionRange: { start: 15, end: 25 },
      })?.id
    ).toBe("hl-a");

    // Grazing overlap = 2 / 10 = 0.2 < 0.5 -> does NOT match (allows new highlight)
    expect(
      findOverlappingHighlight(makePassage({ quoteOrig: "89abcdefgh" }), [hl], {
        anchorResults,
        selectionRange: { start: 18, end: 28 },
      })
    ).toBeNull();

    // Same quote text at a different range [100, 110) -> does NOT falsely match [10, 20)
    expect(
      findOverlappingHighlight(makePassage({ quoteOrig: "0123456789" }), [hl], {
        anchorResults,
        selectionRange: { start: 100, end: 110 },
      })
    ).toBeNull();
  });

  test("multiple overlapping article highlights pick highest overlap ratio then closest range", () => {
    const hl1 = makeHl({ id: "hl-1", quoteOrig: "abcdefghij" });
    const hl2 = makeHl({ id: "hl-2", quoteOrig: "efghijklmn" });
    const anchorResults = new Map<string, AnchorResult>([
      ["hl-1", { orphaned: false, start: 0, end: 10, method: "position" }],
      ["hl-2", { orphaned: false, start: 4, end: 14, method: "position" }],
    ]);

    // Selection [5, 13) overlaps hl-1 by 5/8 (0.625) and hl-2 by 8/8 (1.0) -> picks hl-2
    expect(
      findOverlappingHighlight(makePassage({ quoteOrig: "fghijklm" }), [hl1, hl2], {
        anchorResults,
        selectionRange: { start: 5, end: 13 },
      })?.id
    ).toBe("hl-2");
  });

  test("media transcript matches by segment index or timestamp + text overlap", () => {
    const seg0 = makeHl({
      id: "hl-m0",
      sourceKind: "media",
      sourceId: "ep-1",
      quoteOrig: "Listen to the river.",
      timestampSec: 18,
      anchorJson: JSON.stringify({ index: 0, start: 18, end: 21 }),
    });
    const seg1 = makeHl({
      id: "hl-m1",
      sourceKind: "media",
      sourceId: "ep-1",
      quoteOrig: "Listen to the river.",
      timestampSec: 40,
      anchorJson: JSON.stringify({ index: 1, start: 40, end: 43 }),
    });

    const p0 = makePassage({
      sourceKind: "media",
      sourceId: "ep-1",
      quoteOrig: "river",
      timestampSec: 18,
      anchorJson: JSON.stringify({ index: 0, start: 18, end: 21 }),
    });
    expect(findOverlappingHighlight(p0, [seg0, seg1])?.id).toBe("hl-m0");

    const p2 = makePassage({
      sourceKind: "media",
      sourceId: "ep-1",
      quoteOrig: "river",
      timestampSec: 80,
      anchorJson: JSON.stringify({ index: 2, start: 80, end: 83 }),
    });
    expect(findOverlappingHighlight(p2, [seg0, seg1])).toBeNull();
  });

  test("book drag-selection matches same CFI or overlapping text on same/adjacent page", () => {
    const hlBook = makeHl({
      id: "hl-b1",
      sourceKind: "book",
      sourceId: "book-1",
      sourceUrl: "sip://book/book-1?cfi=epubcfi(%2F6%2F4)&page=8",
      quoteOrig: "Listen to the river.",
      positionOrder: 8,
    });

    // Exact CFI match
    const sameCfi = makePassage({
      sourceKind: "book",
      sourceId: "book-1",
      sourceUrl: "sip://book/book-1?cfi=epubcfi(%2F6%2F4)&page=8",
      quoteOrig: "river",
      positionOrder: 8,
    });
    expect(findOverlappingHighlight(sameCfi, [hlBook])?.id).toBe("hl-b1");

    // Different CFI, same page, text overlap
    const samePage = makePassage({
      sourceKind: "book",
      sourceId: "book-1",
      sourceUrl: "sip://book/book-1?cfi=epubcfi(%2F6%2F4%2F2)&page=8",
      quoteOrig: "the river",
      positionOrder: 8,
    });
    expect(findOverlappingHighlight(samePage, [hlBook])?.id).toBe("hl-b1");

    // Distant page -> does not falsely match
    const farPage = makePassage({
      sourceKind: "book",
      sourceId: "book-1",
      sourceUrl: "sip://book/book-1?cfi=epubcfi(%2F6%2F99)&page=50",
      quoteOrig: "Listen to the river.",
      positionOrder: 50,
    });
    expect(findOverlappingHighlight(farPage, [hlBook])).toBeNull();
  });

  test("PDF page-level CFI scopes page only: unrelated same-page text does NOT match; overlapping same-page text matches", () => {
    const pdfHl = makeHl({
      id: "hl-pdf-p5",
      sourceKind: "book",
      sourceId: "pdf-1",
      sourceUrl: "sip://book/pdf-1?cfi=pdf-page%3A5&page=5",
      quoteOrig: "First paragraph highlighted sentence.",
      positionOrder: 5,
    });

    // Unrelated text on the exact same PDF page (pdf-page:5) -> MUST NOT match
    const unrelatedSamePage = makePassage({
      sourceKind: "book",
      sourceId: "pdf-1",
      sourceUrl: "sip://book/pdf-1?cfi=pdf-page%3A5&page=5",
      quoteOrig: "Completely different second paragraph text.",
      positionOrder: 5,
    });
    expect(findOverlappingHighlight(unrelatedSamePage, [pdfHl])).toBeNull();

    // Overlapping text on the same PDF page -> MUST match
    const overlappingSamePage = makePassage({
      sourceKind: "book",
      sourceId: "pdf-1",
      sourceUrl: "sip://book/pdf-1?cfi=pdf-page%3A5&page=5",
      quoteOrig: "highlighted sentence",
      positionOrder: 5,
    });
    expect(findOverlappingHighlight(overlappingSamePage, [pdfHl])?.id).toBe("hl-pdf-p5");

    // Same text on a different PDF page (pdf-page:6) -> MUST NOT match
    const otherPage = makePassage({
      sourceKind: "book",
      sourceId: "pdf-1",
      sourceUrl: "sip://book/pdf-1?cfi=pdf-page%3A6&page=6",
      quoteOrig: "First paragraph highlighted sentence.",
      positionOrder: 6,
    });
    expect(findOverlappingHighlight(otherPage, [pdfHl])).toBeNull();
  });

  test("companion same-section repeated phrase checks intra-section range overlap (offset 0 vs 61)", () => {
    const firstOccurrence = makeHl({
      id: "hl-comp-0",
      sourceKind: "media",
      sourceId: "ep-1",
      quoteOrig: "key insight",
      timeLabel: "summary",
      anchorJson: JSON.stringify({ section: "summary", offset: 0 }),
      positionOrder: 0,
    });

    // Second occurrence of identical phrase later in the same section (offset 61) -> MUST NOT match
    const secondOccurrence = makePassage({
      sourceKind: "media",
      sourceId: "ep-1",
      quoteOrig: "key insight",
      timeLabel: "summary",
      anchorJson: JSON.stringify({ section: "summary", offset: 61 }),
      positionOrder: 61,
    });
    expect(findOverlappingHighlight(secondOccurrence, [firstOccurrence])).toBeNull();

    // Overlapping selection at offset 4 inside [0, 11) -> MUST match
    const overlappingOccurrence = makePassage({
      sourceKind: "media",
      sourceId: "ep-1",
      quoteOrig: "insight",
      timeLabel: "summary",
      anchorJson: JSON.stringify({ section: "summary", offset: 4 }),
      positionOrder: 4,
    });
    expect(findOverlappingHighlight(overlappingOccurrence, [firstOccurrence])?.id).toBe("hl-comp-0");
  });

  test("EPUB disjoint CFIs and weak Walk passages do not falsely match anchored highlights", () => {
    const epubPara1 = makeHl({
      id: "hl-epub-p1",
      sourceKind: "book",
      sourceId: "book-1",
      sourceUrl: "sip://book/book-1?cfi=epubcfi(%2F6%2F4!%2F4%2F2%2F1%3A0%2C%2F1%3A11)&page=3",
      quoteOrig: "same phrase",
      positionOrder: 3,
    });
    // Different paragraph on same page -> disjoint CFI -> MUST NOT match
    const epubPara2 = makePassage({
      sourceKind: "book",
      sourceId: "book-1",
      sourceUrl: "sip://book/book-1?cfi=epubcfi(%2F6%2F4!%2F4%2F8%2F1%3A0%2C%2F1%3A11)&page=3",
      quoteOrig: "same phrase",
      positionOrder: 3,
    });
    expect(findOverlappingHighlight(epubPara2, [epubPara1])).toBeNull();

    // Same text node, disjoint character offset [50, 61) vs [0, 11) -> MUST NOT match
    const epubLaterOffset = makePassage({
      sourceKind: "book",
      sourceId: "book-1",
      sourceUrl: "sip://book/book-1?cfi=epubcfi(%2F6%2F4!%2F4%2F2%2F1%3A50%2C%2F1%3A61)&page=3",
      quoteOrig: "same phrase",
      positionOrder: 3,
    });
    expect(findOverlappingHighlight(epubLaterOffset, [epubPara1])).toBeNull();

    // Weak Walk article passage (no anchorJson, positionOrder 0) must not match anchored article highlight
    const anchoredArtHl = makeHl({
      id: "hl-art-500",
      sourceKind: "article",
      sourceId: "art-1",
      quoteOrig: "same phrase",
      anchorJson: JSON.stringify({ position: { start: 500, end: 511 }, quote: { exact: "same phrase" } }),
      positionOrder: 500,
    });
    const weakWalkPassage = makePassage({
      sourceKind: "article",
      sourceId: "art-1",
      quoteOrig: "same phrase",
      positionOrder: 0,
    });
    expect(findOverlappingHighlight(weakWalkPassage, [anchoredArtHl])).toBeNull();
  });
});
