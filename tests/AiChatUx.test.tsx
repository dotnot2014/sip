/**
 * [INPUT]: depends on expect, test from "nsh/test", effect/signal/cleanup from "nsh", scrollFollowIntent, chatInteractions, streamingMarkdown, streamingReveal, and createChatAutoScroll
 * [OUTPUT]: 验证可见短答不报未读，长答待布局后报未读。验证原生滚动中间帧不重显回底按钮。Verifies core scroll-to-top bug fix (effect isolation), scope reading-position restore across tab remounts, unread new-rows tracking, prev-question jump detection, Cindy oversized-question guard, prompt queue state machine, in-chat search, quote formatting, LRU drafts, interrupted reply helpers, smooth streaming reveal pacing, live Markdown table repair, long paste folding, context usage estimation, prompt history nav, and multi-select poster draft formatting
 * [POS]: Regression suite for Orca/Cindy-inspired AI chat UX upgrades across ArticleReader, MediaCompanionPanel, and BookReaderInspector
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import { createChatAutoScroll } from "../src/components/AiChatPrimitives";
import {
  buildInterruptedReplyMarkdown,
  buildMultiSelectPosterDraft,
  clampQuotePreview,
  composeFinalPrompt,
  CONTINUE_GENERATION_PROMPT,
  createChatDraftStore,
  createChatQueueState,
  createPastedTextBlock,
  createPromptHistoryNav,
  estimateChatContextUsage,
  findChatMatches,
  formatCleanCopyText,
  formatQuotedFollowUp,
  isInterruptedReply,
  shouldFoldPastedText,
  stripHiddenPromptCharacters,
} from "../src/utils/chatInteractions";
import { repairCjkBareUrls, repairStreamingMarkdown } from "../src/utils/streamingMarkdown";
import {
  advanceRevealLength,
  isComposerTypingRecently,
  markComposerTyping,
} from "../src/utils/streamingReveal";
import {
  computeActiveTurnIndex,
  computeAnchorSpacerHeight,
  MIN_VISIBLE_REPLY_OPENING_PX,
  resolveReadingRestoreTarget,
  TOP_ANCHOR_PADDING_PX,
} from "../src/utils/scrollFollowIntent";

const makeBounds = (y: number, h: number) => ({
  bounds: { origin: { x: 0, y }, size: { width: 340, height: h } },
});

test("createChatAutoScroll 放在真实 effect() 内调用 syncScope/resetToBottom，向上滚动超过 140px 到开头绝不回弹", () => {
  const calls: Array<{ y?: number; animated?: boolean }> = [];
  const fakeScroll = {
    scrollTo(opts: { y?: number; animated?: boolean }) {
      calls.push({ y: opts.y, animated: opts.animated });
    },
  } as any;

  let effectRuns = 0;
  const scope = signal("article:1");
  const ctrl = createChatAutoScroll({ isStreaming: () => false });
  ctrl.scrollRef(fakeScroll);
  ctrl.onViewportLayout(makeBounds(0, 600));
  ctrl.onBottomLayout(makeBounds(1600, 1));

  effect(() => {
    const id = scope();
    if (!id) return;
    effectRuns += 1;
    ctrl.syncScope(id);
  });

  expect(effectRuns).toBe(1);
  const initialCalls = calls.length;

  // Simulate scrolling upward past JUMP_PILL_SHOW_IDLE_PX (140px) all the way to y = 0.
  // Use wheel up first for 0ms programmatic guard detach.
  ctrl.onWheel({
    position: { x: 100, y: 200 },
    pagePosition: { x: 100, y: 200 },
    delta: { x: 0, y: -40 },
    deltaMode: "points",
    modifiers: {},
  } as any);

  ctrl.onScroll({
    offset: { x: 0, y: 700 },
    contentSize: { width: 340, height: 1600 },
    size: { width: 340, height: 600 },
  } as any);
  expect(ctrl.showJumpPill()).toBe(true);
  expect(effectRuns).toBe(1);

  ctrl.onScroll({
    offset: { x: 0, y: 0 },
    contentSize: { width: 340, height: 1600 },
    size: { width: 340, height: 600 },
  } as any);
  expect(effectRuns).toBe(1);
  expect(calls.length).toBe(initialCalls);
  expect(ctrl.showJumpPill()).toBe(true);

  // Explicit scope clear prevents timers from firing after test teardown.
  ctrl.dispose();
  scope.set("");
});

test("createChatAutoScroll 记住各会话阅读位置并在 Tab 重挂载与切换后恢复", () => {
  const calls: Array<{ y?: number; animated?: boolean }> = [];
  const fakeScroll = {
    scrollTo(opts: { y?: number; animated?: boolean }) {
      calls.push({ y: opts.y, animated: opts.animated });
    },
  } as any;

  const ctrl = createChatAutoScroll({ isStreaming: () => false });
  ctrl.scrollRef(fakeScroll);
  ctrl.onViewportLayout(makeBounds(0, 600));
  ctrl.onBottomLayout(makeBounds(1800, 1));
  ctrl.syncScope("article:a");

  // User scrolls up to reading offset y = 260 in article:a
  ctrl.onWheel({ delta: { x: 0, y: -20 } } as any);
  ctrl.onScroll({
    offset: { x: 0, y: 260 },
    contentSize: { width: 340, height: 1800 },
    size: { width: 340, height: 600 },
  } as any);

  // Switch tab (unmount -> remount Scroll)
  ctrl.scrollRef(null);
  calls.length = 0;
  ctrl.scrollRef(fakeScroll);
  expect(calls.at(-1)?.y).toBe(260);

  // Switch to article:b (fresh scope defaults to bottom)
  ctrl.syncScope("article:b");
  ctrl.onBottomLayout(makeBounds(1000, 1));
  ctrl.onScroll({
    offset: { x: 0, y: 400 },
    contentSize: { width: 340, height: 1000 },
    size: { width: 340, height: 600 },
  } as any);

  // Switch back to article:a -> restores y = 260
  calls.length = 0;
  ctrl.syncScope("article:a");
  expect(calls.at(-1)?.y).toBe(260);

  // Even when a shorter previous article's contentEndY was 0, target stays at 260
  expect(
    resolveReadingRestoreTarget({
      saved: { y: 260, atBottom: false },
      contentHeight: 0,
      viewportHeight: 600,
    })
  ).toEqual({ mode: "offset", y: 260 });

  expect(
    resolveReadingRestoreTarget({
      saved: { y: 260, atBottom: true },
      contentHeight: 1200,
      viewportHeight: 600,
    })
  ).toEqual({ mode: "bottom", y: 600 });

  ctrl.dispose();
});

test("Cindy 超长提问首屏保护与刻度轨激活轮次计算", () => {
  // Oversized question leaving < MIN_VISIBLE_REPLY_OPENING_PX (120px) returns 0 spacer
  expect(
    computeAnchorSpacerHeight({
      anchorActive: true,
      anchorY: 900,
      contentEndY: 1420,
      viewportHeight: 600,
      topPadding: TOP_ANCHOR_PADDING_PX,
      questionHeight: 600 - TOP_ANCHOR_PADDING_PX - (MIN_VISIBLE_REPLY_OPENING_PX - 10),
    })
  ).toBe(0);

  // Active turn follows viewport top reading edge
  const turns = [
    { turnIndex: 0, y: 12 },
    { turnIndex: 2, y: 420 },
    { turnIndex: 4, y: 980 },
  ];
  expect(computeActiveTurnIndex(turns, 0, 12)).toBe(0);
  expect(computeActiveTurnIndex(turns, 450, 12)).toBe(2);
  expect(computeActiveTurnIndex(turns, 1100, 12)).toBe(4);
});

test("chatInteractions 队列状态机、搜索、引用拼接、草稿 LRU 与中断答复格式", () => {
  const q = createChatQueueState();
  const a = q.enqueue("第一条问题");
  const b = q.enqueue("第二条问题", "引用段落内容");
  expect(a).not.toBeNull();
  expect(b).not.toBeNull();
  expect(q.items().length).toBe(2);

  q.moveUp(b!.id);
  expect(q.items()[0]?.id).toBe(b!.id);

  q.pause();
  expect(q.paused()).toBe(true);
  expect(q.dequeueNext()).toBeNull();

  q.resume();
  const head = q.dequeueNext();
  expect(head?.text).toBe("第二条问题");
  expect(head?.quote).toBe("引用段落内容");

  const pulled = q.pullForEdit(a!.id);
  expect(pulled?.text).toBe("第一条问题");
  expect(q.items().length).toBe(0);

  const matches = findChatMatches(
    [
      { role: "user", content: "什么是 Agent 工作流？" },
      { role: "assistant", content: "这里介绍 Orca 与 Cindy 的交互设计。" },
    ],
    "cindy"
  );
  expect(matches.length).toBe(1);
  expect(matches[0]?.turnIndex).toBe(1);

  expect(formatQuotedFollowUp("原文要点", "举个例子")).toContain("原文要点");
  expect(clampQuotePreview("a".repeat(200), 20).length).toBe(20);
  expect(buildInterruptedReplyMarkdown("")).toBe("");
  expect(buildInterruptedReplyMarkdown("生成了一半")).toContain("已手动停止生成");

  const drafts = createChatDraftStore(2);
  drafts.set("s1", "草稿一");
  drafts.set("s2", "草稿二");
  drafts.get("s1"); // touch s1
  drafts.set("s3", "草稿三");
  expect(drafts.get("s2")).toBe("");
  expect(drafts.get("s1")).toBe("草稿一");
  expect(drafts.get("s3")).toBe("草稿三");
});

test("Phase 2: 流式吐字平滑推进、打字降频与实时 Markdown 表格修复", () => {
  const sample = "你好，这是一段用于测试中文边界平滑推进的长文本！Next sentence.";
  const step = advanceRevealLength(0, sample, 40, 200);
  expect(step).toBeGreaterThan(0);
  expect(step).toBeLessThanOrEqual(sample.length);

  // Never split UTF-16 surrogate pairs (emoji)
  const withEmoji = "前缀🚀后缀";
  const emojiStep = advanceRevealLength(0, withEmoji, 16, 180);
  const lastCode = withEmoji.charCodeAt(Math.max(0, emojiStep - 1));
  expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);

  const now = 10_000;
  markComposerTyping(now);
  expect(isComposerTypingRecently(now + 200, 450)).toBe(true);
  expect(isComposerTypingRecently(now + 800, 450)).toBe(false);

  // Incomplete header row gets a matching separator
  expect(repairStreamingMarkdown("| 维度 | 说明 |")).toBe(
    "| 维度 | 说明 |\n| --- | --- |"
  );
  // Incomplete body row gets padded and closed
  const partialTable = "| A | B |\n| --- | --- |\n| 第一列";
  expect(repairStreamingMarkdown(partialTable)).toBe(
    "| A | B |\n| --- | --- |\n| 第一列 |   |"
  );
});

test("Phase 2: 长粘贴折叠、上下文容量环、历史提问回溯、中断识别与海报草稿", () => {
  expect(shouldFoldPastedText("短文本")).toBe(false);
  expect(shouldFoldPastedText("1\n2\n3\n4\n5\n6\n7\n8")).toBe(true);
  const blk = createPastedTextBlock("x".repeat(400));
  expect(blk.charCount).toBe(400);
  expect(blk.lineCount).toBe(1);

  const composed = composeFinalPrompt({
    draft: "请总结核心观点",
    attachedQuote: "前面提到的结论",
    pastedBlocks: [blk],
  });
  expect(composed).toContain("前面提到的结论");
  expect(composed).toContain("请总结核心观点");
  expect(composed).toContain("附带粘贴内容");

  const usage = estimateChatContextUsage({
    sourceChars: 12000,
    turns: [{ content: "你好，请分析这篇文章的结构和亮点。" }],
    modelName: "claude-sonnet-4",
  });
  expect(usage.limitTokens).toBe(200_000);
  expect(usage.totalTokens).toBeGreaterThan(7000);
  expect(usage.level).toBe("normal");

  const nav = createPromptHistoryNav();
  const hist = ["第一问", "第二问"];
  expect(nav.stepUp("已有草稿", hist)).toBeNull();
  expect(nav.stepUp("", hist)).toBe("第二问");
  expect(nav.stepUp("第二问", hist)).toBe("第一问");
  expect(nav.stepDown(hist)).toBe("第二问");
  expect(nav.stepDown(hist)).toBe("");

  expect(isInterruptedReply(buildInterruptedReplyMarkdown("部分内容"))).toBe(true);
  expect(isInterruptedReply("正常完成的回答")).toBe(false);
  expect(CONTINUE_GENERATION_PROMPT.length).toBeGreaterThan(5);

  const poster = buildMultiSelectPosterDraft({
    turns: [
      { role: "user", content: "为什么阅读需要输出？" },
      { role: "assistant", content: "输出会逼迫你暴露理解盲区。" },
    ],
    sourceTitle: "如何阅读一本书",
    sourceAuthor: "莫提默",
  });
  expect(poster.quoteZh).toContain("问：为什么阅读需要输出？");
  expect(poster.quoteZh).toContain("答：输出会逼迫你暴露理解盲区。");
  expect(poster.timeLabel).toBe("2 条精选问答");
});

test("Phase 2: createChatAutoScroll 未读新回复分割线与回问浮标检测", () => {
  const fakeScroll = { scrollTo() {} } as any;
  const ctrl = createChatAutoScroll({ isStreaming: () => false });
  ctrl.scrollRef(fakeScroll);
  ctrl.onViewportLayout(makeBounds(0, 400));
  ctrl.syncScope("article:p2");
  ctrl.onTurnLayout(0, makeBounds(12, 100));
  ctrl.onTurnLayout(1, makeBounds(120, 600));
  ctrl.onBottomLayout(makeBounds(1000, 1));
  ctrl.syncTurnCount(2);

  // First settle near bottom, then user scrolls up inside turn 1 (past turn 0's y = 12)
  ctrl.onScroll({
    offset: { x: 0, y: 600 },
    contentSize: { width: 340, height: 1000 },
    size: { width: 340, height: 400 },
  } as any);
  ctrl.onWheel({ delta: { x: 0, y: -30 } } as any);
  ctrl.onScroll({
    offset: { x: 0, y: 240 },
    contentSize: { width: 340, height: 1000 },
    size: { width: 340, height: 400 },
  } as any);

  // New reply arrives while browsing above
  ctrl.syncTurnCount(3);
  expect(ctrl.unreadStartIndex()).toBe(2);
  expect(ctrl.unreadCount(3)).toBe(1);

  const prev = ctrl.prevQuestionAbove([
    { role: "user", content: "第一个核心问题是什么？" },
    { role: "assistant", content: "很长的回答内容" },
    { role: "assistant", content: "新到达的回复" },
  ]);
  expect(prev?.turnIndex).toBe(0);
  expect(prev?.preview).toContain("第一个核心问题");

  ctrl.dismissPrevQuestionForTurn(0);
  expect(
    ctrl.prevQuestionAbove([
      { role: "user", content: "第一个核心问题是什么？" },
      { role: "assistant", content: "很长的回答内容" },
      { role: "assistant", content: "新到达的回复" },
    ])
  ).toBeNull();

  ctrl.clearUnread();
  expect(ctrl.unreadStartIndex()).toBeNull();
  expect(ctrl.unreadCount(3)).toBe(0);
  ctrl.dispose();
});

test("已在视口中的短答落盘后无需再滚动，仍不显示新回复", () => {
  const ctrl = createChatAutoScroll();
  ctrl.onViewportLayout(makeBounds(0, 683));
  ctrl.syncTurnCount(2);
  ctrl.anchorNewTurn();
  ctrl.onAnchorLayout(makeBounds(342, 42));
  ctrl.onBottomLayout(makeBounds(811.5, 1));
  ctrl.onScroll({
    zoomScale: 1, offset: { x: 0, y: 330 }, contentSize: { width: 340, height: 1066 }, size: { width: 340, height: 683 },
  });
  expect(ctrl.spacerHeight()).toBe(202);
  expect(ctrl.showJumpPill()).toBe(false);

  ctrl.syncTurnCount(3);
  expect(ctrl.unreadCount(3)).toBe(0);
  ctrl.onTurnLayout(2, makeBounds(525, 286));
  ctrl.onScroll({
    zoomScale: 1, offset: { x: 0, y: 0 }, contentSize: { width: 340, height: 864 }, size: { width: 340, height: 683 },
  });
  ctrl.syncTurnCount(4);
  expect(ctrl.unreadStartIndex()).toBe(3);
  expect(ctrl.unreadCount(4)).toBe(1);
  ctrl.dispose();
});

test("新回复先落盘后布局，留在下方的长答保留未读，滚到或跳回后清除", () => {
  const ctrl = createChatAutoScroll();
  const scroll = (y: number, h: number) => ctrl.onScroll({
    zoomScale: 1, offset: { x: 0, y }, contentSize: { width: 340, height: h }, size: { width: 340, height: 400 },
  });
  ctrl.onBottomLayout(makeBounds(900, 1));
  scroll(500, 900);
  ctrl.syncTurnCount(2);

  ctrl.syncTurnCount(3);
  expect(ctrl.unreadCount(3)).toBe(0);
  ctrl.onBottomLayout(makeBounds(1400, 1));
  expect(ctrl.unreadStartIndex()).toBe(2);
  expect(ctrl.unreadCount(3)).toBe(1);

  scroll(1000, 1400);
  expect(ctrl.unreadCount(3)).toBe(0);
  scroll(400, 1400);
  ctrl.syncTurnCount(4);
  expect(ctrl.unreadCount(4)).toBe(1);
  ctrl.jumpToBottom(false);
  expect(ctrl.unreadCount(4)).toBe(0);
  ctrl.dispose();
});

test("正文重新布局进入视口时，无需滚动也会清除未读", () => {
  const ctrl = createChatAutoScroll();
  ctrl.onBottomLayout(makeBounds(1000, 1));
  ctrl.onScroll({
    zoomScale: 1, offset: { x: 0, y: 250 }, contentSize: { width: 340, height: 1000 }, size: { width: 340, height: 400 },
  });
  ctrl.syncTurnCount(2);
  ctrl.syncTurnCount(3);
  expect(ctrl.unreadCount(3)).toBe(1);
  ctrl.onBottomLayout(makeBounds(640, 1));
  expect(ctrl.unreadCount(3)).toBe(0);
  ctrl.dispose();
});

test("Phase 3: 隐形字符清洗、纯净复制与中文裸链接边界修复", () => {
  const dirty = "你好\u200B世界\u202E测试\uFEFF！";
  const cleaned = stripHiddenPromptCharacters(dirty);
  expect(cleaned.text).toBe("你好世界测试！");
  expect(cleaned.removedCount).toBe(3);

  const rawAnswer = [
    "<think>内部推理草稿</think>",
    "这是正文结论。",
    "```sip-image",
    '{"prompt":"test"}',
    "```",
    "```ts",
    "const x = 1;",
    "```",
    "",
    "---",
    "*已手动停止生成*",
  ].join("\n");
  const copied = formatCleanCopyText(rawAnswer);
  expect(copied).not.toContain("内部推理草稿");
  expect(copied).not.toContain("sip-image");
  expect(copied).not.toContain("已手动停止生成");
  expect(copied).toContain("这是正文结论。");
  expect(copied).toContain("const x = 1;");

  // Bare URL followed by CJK text/punctuation gets cleanly separated
  expect(repairCjkBareUrls("详见 https://example.com/docs，这里有完整说明。")).toBe(
    "详见 https://example.com/docs ，这里有完整说明。"
  );
  // Markdown links and fenced code blocks are left untouched
  expect(repairCjkBareUrls("[文档](https://example.com/a)说明")).toBe(
    "[文档](https://example.com/a)说明"
  );
  expect(repairCjkBareUrls("```\nhttps://example.com/a中文\n```")).toBe(
    "```\nhttps://example.com/a中文\n```"
  );
});

test("createChatAutoScroll jumpToBottom 包含底部内边距（contentSize.height > contentEndY）", () => {
  const calls: Array<{ y?: number; animated?: boolean }> = [];
  const fakeScroll = {
    scrollTo(opts: { y?: number; animated?: boolean }) {
      calls.push({ y: opts.y, animated: opts.animated });
    },
  } as any;

  const ctrl = createChatAutoScroll({ isStreaming: () => false });
  ctrl.scrollRef(fakeScroll);
  ctrl.onViewportLayout(makeBounds(0, 600));
  ctrl.onBottomLayout(makeBounds(1600, 1));
  ctrl.onScroll({
    offset: { x: 0, y: 200 },
    contentSize: { width: 800, height: 1664 },
    size: { width: 800, height: 600 },
  } as any);

  calls.length = 0;
  ctrl.jumpToBottom(true);
  expect(calls.at(-1)?.y).toBe(1064);
  expect(calls.at(-1)?.animated).toBe(true);
  ctrl.dispose();
});

test("回底途中保持流式跟随，手动上翻后不再追赶新段落", () => {
  const positions: number[] = [];
  const ctrl = createChatAutoScroll({ isStreaming: () => true });
  ctrl.scrollRef({ scrollTo({ y }: { y: number }) { positions.push(y); } } as any);
  ctrl.onViewportLayout(makeBounds(0, 433));
  ctrl.onBottomLayout(makeBounds(823, 1));
  const scroll = (y: number) => ctrl.onScroll({
    offset: { x: 0, y }, contentSize: { width: 340, height: 848 }, size: { width: 340, height: 433 },
  } as any);
  ctrl.jumpToBottom(true);
  for (const y of [0, 59, 242, 300, 390]) {
    scroll(y);
    expect(ctrl.showJumpPill()).toBe(false);
  }
  ctrl.onBottomLayout(makeBounds(1563, 1));
  expect(positions.at(-1)).toBe(1130);
  ctrl.onWheel({ delta: { y: -120, x: 0 } } as any);
  scroll(600);
  expect(ctrl.showJumpPill()).toBe(true);
  const before = positions.length;
  ctrl.onBottomLayout(makeBounds(2303, 1));
  expect(positions.length).toBe(before);
  ctrl.dispose();
});
