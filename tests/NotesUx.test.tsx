/**
 * [INPUT]: tagSuggestions.ts helpers, AmbientRecallCards modality classifiers, AmbientRecall.tsx UI harness, and appStore return stack helpers
 * [OUTPUT]: verifies lazy tag picker prioritization/dedup, docnote projection helper, WeRead vs audio modality classification, full-card click & dismiss isolation, and multi-hop reader return stack lifecycle
 * [POS]: Regression tests for Readwise/Matter-aligned Notes UX & Ambient Recall fixes
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test, expect, open } from "nsh/test";
import {
  filterExistingTags,
  hasExactTagMatch,
  isDocNoteHighlight,
  suggestArticleTags,
} from "../src/utils/tagSuggestions";
import {
  ambientModalityLabel,
  ambientSourceActionLabel,
  isAmbientAudioSource,
} from "../src/components/AmbientRecallCards";
import {
  clearReaderReturnStack,
  pendingArticleScrollRestore,
  pushReaderReturn,
  readerReturnStack,
  returnToPreviousArticle,
} from "../src/store/appStore";
import type { AmbientConnection } from "../src/types";

function makeConn(partial: Partial<AmbientConnection>): AmbientConnection {
  return {
    highlightId: "hl:1",
    sourceKind: "article",
    sourceId: "src:1",
    sourceTitle: "Test",
    sourceAuthor: "",
    sourceUrl: "",
    quoteOrig: "quote",
    quoteZh: "",
    note: "",
    timeLabel: "",
    score: 12,
    matchedTerms: [],
    createdAt: Date.now(),
    ...partial,
  };
}

test("suggestArticleTags prefers frequency-sorted existing tags and caps at 3", () => {
  const existing = ["大模型", "芯片", "产品", "随笔"];
  const picked = suggestArticleTags(
    {
      title: "OpenAI 把 Kimi-K3 算子优化到理论上限的 97%",
      summary: "大模型芯片 roofline kernel 优化与产品思考",
      labels: ["芯片"],
    },
    existing,
    3
  );
  expect(picked).not.toContain("芯片");
  expect(picked[0]).toBe("大模型");
  expect(picked[1]).toBe("产品");
  expect(picked.length).toBeLessThanOrEqual(3);

  expect(filterExistingTags(existing, ["芯片"], "")).toEqual(["大模型", "产品", "随笔"]);
  expect(filterExistingTags(existing, ["芯片"], "芯")).toEqual(["芯片"]);
  expect(hasExactTagMatch(existing, [], "大模型")).toBe(true);
  expect(hasExactTagMatch(existing, [], "全新标签")).toBe(false);
});

test("isDocNoteHighlight detects projected doc notes cleanly", () => {
  expect(isDocNoteHighlight({ id: "docnote:art-1" })).toBe(true);
  expect(isDocNoteHighlight({ id: "hl:1", anchorJson: '{"kind":"doc_note"}' })).toBe(true);
  expect(isDocNoteHighlight({ id: "hl:2", anchorJson: "{}" })).toBe(false);
});

test("AmbientRecallCards never mislabels WeRead/book/docnote as podcast audio", () => {
  const weread = makeConn({
    sourceKind: "weread",
    timeLabel: "微信读书 · Feedback over Feelings",
    sourceTitle: "The Book of Elon",
  });
  expect(isAmbientAudioSource(weread)).toBe(false);
  expect(ambientModalityLabel(weread)).toBe("微信读书 · Feedback over Feelings");
  expect(ambientSourceActionLabel(weread)).toBe("回看原书");

  const docNote = makeConn({
    highlightId: "docnote:art-9",
    sourceKind: "article",
    quoteOrig: "",
    note: "核心结论",
  });
  expect(isAmbientAudioSource(docNote)).toBe(false);
  expect(ambientModalityLabel(docNote)).toBe("整篇笔记");
  expect(ambientSourceActionLabel(docNote)).toBe("打开原笔记");

  const podcast = makeConn({
    sourceKind: "media",
    timeLabel: "14:22",
    sourceTitle: "Next Token",
  });
  expect(isAmbientAudioSource(podcast)).toBe(true);
  expect(ambientModalityLabel(podcast)).toBe("播客原声 14:22");
  expect(ambientSourceActionLabel(podcast)).toBe("听原声 14:22");
});

test("AmbientRecallCards distinguishes clip, bookmark, read_article and extension_article", () => {
  const clip = makeConn({
    highlightId: "",
    sourceKind: "obsidian",
    memoryKind: "clip",
    memoryTier: "memory",
  });
  expect(ambientModalityLabel(clip)).toBe("曾剪藏");
  expect(ambientSourceActionLabel(clip)).toBe("打开剪藏");

  const bm = makeConn({
    highlightId: "",
    sourceKind: "article",
    memoryKind: "bookmark",
    memoryTier: "memory",
  });
  expect(ambientModalityLabel(bm)).toBe("已收藏");
  expect(ambientSourceActionLabel(bm)).toBe("打开原文");

  const read = makeConn({
    highlightId: "",
    sourceKind: "article",
    memoryKind: "read_article",
    memoryTier: "memory",
  });
  expect(ambientModalityLabel(read)).toBe("读过");
  expect(ambientSourceActionLabel(read)).toBe("回看旧文");

  const ext = makeConn({
    highlightId: "",
    sourceKind: "article",
    memoryKind: "extension_article",
    memoryTier: "extension",
  });
  expect(ambientModalityLabel(ext)).toBe("相关延伸");
  expect(ambientSourceActionLabel(ext)).toBe("阅读延伸");
});

test("AmbientRecallEndSection makes card body and action clickable while dismiss stays isolated", async () => {
  using app = await open("./AmbientRecall.tsx", { locale: "zh-CN" });
  await app.setViewport(900, 720);
  await app.waitFor("id:ambient-card-open-end");

  // Click card body (reason / snippet region)
  await app.press("id:ambient-card-open-end");
  await app.waitFor('text:OPENED:["obsdoc:demo-clip-1"]');
  // Opening spinner state should update action label
  await app.waitFor("text:打开中…");

  // Return button stays compact with a fixed label even for very long titles
  const texts = app.texts();
  expect(texts).toContain("返回");
  expect(texts.some((s) => s.includes("How Y Combinator Reinvented Itself for AI"))).toBe(false);
  const returnBounds = app.layout("id:reader-return-btn");
  expect(returnBounds).not.toBeNull();
  expect(returnBounds!.width).toBeLessThanOrEqual(120);

  // Return button fires cleanly
  await app.press("id:reader-return-btn");
  await app.waitFor("text:RETURNED:1");

  // Dismiss button should NOT trigger onOpenSource
  await app.press("id:ambient-card-dismiss-end");
  await app.waitFor('text:DISMISSED:["art:obsdoc:demo-clip-1"]');
  expect(app.texts()).toContain('OPENED:["obsdoc:demo-clip-1"]');
});

test("readerReturnStack deduplicates consecutive entries, pops multi-hop history, and restores scroll", async () => {
  clearReaderReturnStack();
  expect(readerReturnStack().length).toBe(0);

  pushReaderReturn({
    articleId: "art-a",
    title: "Article A",
    channel: { mode: "qiaomu", label: "精选栏目" },
    scrollY: 320,
  });
  // Pushing same articleId updates top entry instead of duplicating
  pushReaderReturn({
    articleId: "art-a",
    title: "Article A Updated",
    channel: { mode: "qiaomu", label: "精选栏目" },
    scrollY: 540,
  });
  expect(readerReturnStack().length).toBe(1);
  expect(readerReturnStack()[0].title).toBe("Article A Updated");
  expect(readerReturnStack()[0].scrollY).toBe(540);

  pushReaderReturn({
    articleId: "art-b",
    title: "Article B",
    channel: { mode: "social", label: "全部动态" },
    scrollY: 180,
  });
  expect(readerReturnStack().length).toBe(2);

  // Pop B -> schedules scroll restore for B
  const poppedB = await returnToPreviousArticle();
  expect(poppedB).toBe(true);
  expect(readerReturnStack().length).toBe(1);
  expect(pendingArticleScrollRestore()).toEqual({ articleId: "art-b", y: 180 });

  // Clear wipes both stack and pending scroll restore
  clearReaderReturnStack();
  expect(readerReturnStack().length).toBe(0);
  expect(pendingArticleScrollRestore()).toBeNull();
});
