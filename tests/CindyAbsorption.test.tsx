/**
 * [INPUT]: depends on expect, test from "nsh/test", streamingMarkdown, scrollFollowIntent, auxiliaryModelHealth, AiChatPrimitives.classifyRhythmStep, SipButton.classifyLoadingPhase
 * [OUTPUT]: verifies streaming Markdown healing, scroll-follow intent guards, Work Rhythm Bar classification, SipButton slow/stall phase transitions, and auxiliary model health sliding-window & cooldown state machine
 * [POS]: Automated regression suite for Cindy-inspired engineering & UX upgrades in Sip
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { repairStreamingMarkdown } from "../src/utils/streamingMarkdown";
import {
  computeAnchorSpacerHeight,
  createProgrammaticScrollGuard,
  extractWheelDelta,
  isVerticalWheelIntent,
  shouldRepinAtBottom,
  shouldRepinOnWheel,
  shouldShowJumpToBottomPill,
  shouldUnpinOnWheel,
  TOP_ANCHOR_PADDING_PX,
} from "../src/utils/scrollFollowIntent";
import {
  AUX_COOLDOWN_MS,
  createAuxiliaryHealthMonitor,
  isDeterministicConfigError,
  resolveLightestEffort,
} from "../src/utils/auxiliaryModelHealth";
import { classifyRhythmStep, createChatAutoScroll } from "../src/components/AiChatPrimitives";
import { classifyLoadingPhase } from "../src/components/SipButton";
import {
  SHADOW_ACOUSTIC_RELEASE_MS,
  SHADOW_CONSERVATIVE_PAUSE_MS,
  shouldCommitShadowUtterance,
} from "../src/utils/shadowing";

test("repairStreamingMarkdown 自动闭合未完成的围栏代码块、行内代码、强调、删除线、链接、图片与公式", () => {
  // Unclosed code fence
  expect(repairStreamingMarkdown("示例：\n```ts\nconst x = 1;")).toBe(
    "示例：\n```ts\nconst x = 1;\n```",
  );
  // Already closed code fence stays untouched
  const closedFence = "```ts\nconst x = 1;\n```";
  expect(repairStreamingMarkdown(closedFence)).toBe(closedFence);

  // Unclosed inline code
  expect(repairStreamingMarkdown("运行 `nsh check")).toBe("运行 `nsh check`");

  // Unclosed bold & italic, while preserving list bullets and escaped stars
  expect(repairStreamingMarkdown("核心结论：**阅读要慢")).toBe("核心结论：**阅读要慢**");
  expect(repairStreamingMarkdown("* 列表项不受影响")).toBe("* 列表项不受影响");
  expect(repairStreamingMarkdown("转义 \\* 不补全")).toBe("转义 \\* 不补全");
  expect(repairStreamingMarkdown("强调 *斜体中")).toBe("强调 *斜体中*");

  // Unclosed strikethrough
  expect(repairStreamingMarkdown("旧方案 ~~已废弃")).toBe("旧方案 ~~已废弃~~");

  // Trailing broken image is hidden; trailing broken link keeps readable label
  expect(repairStreamingMarkdown("配图如下：![概念图](https://example.com/a")).toBe("配图如下：");
  expect(repairStreamingMarkdown("详见 [官方文档](https://example.com/do")).toBe("详见 官方文档");

  // Unclosed display math
  expect(repairStreamingMarkdown("公式：\n$$\nE = mc^2")).toBe("公式：\n$$\nE = mc^2\n$$");
});

test("scrollFollowIntent 精准区分水平/垂直滚轮、程序滚动保护窗与底部重吸", () => {
  expect(isVerticalWheelIntent({ deltaX: 2, deltaY: -12 })).toBe(true);
  expect(isVerticalWheelIntent({ deltaX: 18, deltaY: -4 })).toBe(false);
  expect(isVerticalWheelIntent({ deltaX: 0, deltaY: 0 })).toBe(false);

  expect(
    shouldUnpinOnWheel({ deltaX: 0, deltaY: -8, scrollHeight: 1200, clientHeight: 600 }),
  ).toBe(true);
  expect(
    shouldUnpinOnWheel({ deltaX: 0, deltaY: 8, scrollHeight: 1200, clientHeight: 600 }),
  ).toBe(false);
  expect(
    shouldUnpinOnWheel({ deltaX: 0, deltaY: -8, scrollHeight: 500, clientHeight: 600 }),
  ).toBe(false);

  expect(shouldRepinOnWheel({ deltaX: 0, deltaY: 10, distanceFromBottom: 6 })).toBe(true);
  expect(shouldRepinOnWheel({ deltaX: 0, deltaY: 10, distanceFromBottom: 40 })).toBe(false);
  expect(shouldRepinAtBottom(0)).toBe(true);
  expect(shouldRepinAtBottom(25)).toBe(false);

  const guard = createProgrammaticScrollGuard(200);
  expect(guard.isProgrammatic(1000)).toBe(false);
  guard.markProgrammatic(1000);
  expect(guard.isProgrammatic(1150)).toBe(true);
  expect(guard.isProgrammatic(1250)).toBe(false);
  guard.markProgrammatic(2000);
  guard.clear();
  expect(guard.isProgrammatic(2010)).toBe(false);
});

test("classifyRhythmStep 按动作重量映射高度与错误状态", () => {
  expect(classifyRhythmStep("正在思考回答结构").kind).toBe("think");
  expect(classifyRhythmStep("正在思考回答结构").height).toBe(4);

  expect(classifyRhythmStep("正在读取文章正文与字幕上下文").kind).toBe("read");
  expect(classifyRhythmStep("正在读取文章正文与字幕上下文").height).toBe(7);

  expect(classifyRhythmStep("调用模型执行双语翻译").kind).toBe("run");
  expect(classifyRhythmStep("调用模型执行双语翻译").height).toBe(10);

  expect(classifyRhythmStep("正在生成思维导图结构").kind).toBe("write");
  expect(classifyRhythmStep("正在生成思维导图结构").height).toBe(13);

  expect(classifyRhythmStep("请求超时失败").kind).toBe("error");
});

test("SipButton classifyLoadingPhase 正确区分待命/正常加载/慢网4s/超时45s", () => {
  expect(classifyLoadingPhase(-1)).toBe("idle");
  expect(classifyLoadingPhase(0)).toBe("pending");
  expect(classifyLoadingPhase(3999)).toBe("pending");
  expect(classifyLoadingPhase(4000)).toBe("slow");
  expect(classifyLoadingPhase(44999)).toBe("slow");
  expect(classifyLoadingPhase(45000)).toBe("stalled");
  // Timeout disabled when 0
  expect(classifyLoadingPhase(999999, 4000, 0)).toBe("slow");
});

test("auxiliaryModelHealth 区分配置错误立即熔断与运行时 3次提醒/5次冷却/单次成功恢复", () => {
  let latestCount = 0;
  const monitor = createAuxiliaryHealthMonitor((list) => {
    latestCount = list.length;
  });

  // 1-2 runtime network blips do not alarm the user
  expect(monitor.reportFailure("titleTranslate", "network timeout", 1000).status).toBe("healthy");
  expect(monitor.reportFailure("titleTranslate", "network timeout", 2000).status).toBe("healthy");
  expect(latestCount).toBe(0);

  // 3rd failure enters degraded warning
  expect(monitor.reportFailure("titleTranslate", "network timeout", 3000).status).toBe("degraded");
  expect(latestCount).toBe(1);
  expect(monitor.isCoolingDown("titleTranslate", 3500)).toBe(false);

  // 5th failure pauses with 60s cooldown
  monitor.reportFailure("titleTranslate", "network timeout", 4000);
  const paused = monitor.reportFailure("titleTranslate", "network timeout", 5000);
  expect(paused.status).toBe("paused");
  expect(monitor.isCoolingDown("titleTranslate", 5000 + AUX_COOLDOWN_MS - 1)).toBe(true);
  expect(monitor.isCoolingDown("titleTranslate", 5000 + AUX_COOLDOWN_MS + 1)).toBe(false);

  // Any single success immediately recovers
  const recovered = monitor.reportSuccess("titleTranslate", 70000);
  expect(recovered.status).toBe("healthy");
  expect(latestCount).toBe(0);

  // Deterministic 401/quota config error pauses immediately on 1st failure
  expect(isDeterministicConfigError("HTTP 401 Unauthorized: invalid api key")).toBe(true);
  const cfgErr = monitor.reportFailure("bilingualArticle", "401 Unauthorized: invalid api key", 80000);
  expect(cfgErr.status).toBe("paused");
  expect(cfgErr.isConfigError).toBe(true);

  // Lightest effort helper picks low > medium and never minimal
  expect(resolveLightestEffort(["minimal", "low", "medium", "high"])).toBe("low");
  expect(resolveLightestEffort(["minimal", "medium", "high"])).toBe("medium");
  expect(resolveLightestEffort(["minimal", "high"])).toBeUndefined();
  expect(resolveLightestEffort([])).toBeUndefined();
});

test("shouldCommitShadowUtterance 区分清晰发声 900ms 快速释放与弱声 1250ms 保守回退", () => {
  // Sustained clear speech (>= 4 frames) commits at 900ms
  expect(
    shouldCommitShadowUtterance({
      isListening: true,
      isHearing: false,
      heardSinceClear: true,
      speechFrames: 5,
      silentMs: SHADOW_ACOUSTIC_RELEASE_MS - 1,
    }),
  ).toBe(false);
  expect(
    shouldCommitShadowUtterance({
      isListening: true,
      isHearing: false,
      heardSinceClear: true,
      speechFrames: 5,
      silentMs: SHADOW_ACOUSTIC_RELEASE_MS,
    }),
  ).toBe(true);

  // Brief/soft speech (< 4 frames) waits for conservative 1250ms
  expect(
    shouldCommitShadowUtterance({
      isListening: true,
      isHearing: false,
      heardSinceClear: true,
      speechFrames: 2,
      silentMs: SHADOW_ACOUSTIC_RELEASE_MS + 100,
    }),
  ).toBe(false);
  expect(
    shouldCommitShadowUtterance({
      isListening: true,
      isHearing: false,
      heardSinceClear: true,
      speechFrames: 2,
      silentMs: SHADOW_CONSERVATIVE_PAUSE_MS,
    }),
  ).toBe(true);

  // Guard conditions: not listening, already hearing, or nothing heard yet
  expect(
    shouldCommitShadowUtterance({
      isListening: false,
      isHearing: false,
      heardSinceClear: true,
      speechFrames: 6,
      silentMs: 2000,
    }),
  ).toBe(false);
  expect(
    shouldCommitShadowUtterance({
      isListening: true,
      isHearing: true,
      heardSinceClear: true,
      speechFrames: 6,
      silentMs: 2000,
    }),
  ).toBe(false);
});

test("scrollFollowIntent 支持 NSH delta 归一化、顶部锚定留白与悬浮回底胶囊迟滞", () => {
  expect(extractWheelDelta({ delta: { x: 2, y: -18 } })).toEqual({ deltaX: 2, deltaY: -18 });
  expect(extractWheelDelta({ deltaX: 4, deltaY: 12 })).toEqual({ deltaX: 4, deltaY: 12 });
  expect(extractWheelDelta(null)).toEqual({ deltaX: 0, deltaY: 0 });

  // Empty chat first turn stays at top with zero fake spacer
  expect(
    computeAnchorSpacerHeight({
      anchorActive: true,
      anchorY: 14,
      contentEndY: 80,
      viewportHeight: 600,
    }),
  ).toBe(0);

  // Inactive anchor emits zero spacer
  expect(
    computeAnchorSpacerHeight({
      anchorActive: false,
      anchorY: 900,
      contentEndY: 980,
      viewportHeight: 600,
    }),
  ).toBe(0);

  // Multi-turn short reply fills remaining viewport height below the anchored question
  expect(
    computeAnchorSpacerHeight({
      anchorActive: true,
      anchorY: 900,
      contentEndY: 1020,
      viewportHeight: 600,
      topPadding: 12,
    }),
  ).toBe(468);

  // Long reply overflowing viewport collapses spacer to 0
  expect(
    computeAnchorSpacerHeight({
      anchorActive: true,
      anchorY: 900,
      contentEndY: 1700,
      viewportHeight: 600,
      topPadding: 12,
    }),
  ).toBe(0);

  // Hysteresis for jump-to-bottom pill
  expect(shouldShowJumpToBottomPill({ distanceFromRealBottom: 40, isStreaming: true, currentlyVisible: false })).toBe(false);
  expect(shouldShowJumpToBottomPill({ distanceFromRealBottom: 60, isStreaming: true, currentlyVisible: false })).toBe(true);
  expect(shouldShowJumpToBottomPill({ distanceFromRealBottom: 30, isStreaming: true, currentlyVisible: true })).toBe(true);
  expect(shouldShowJumpToBottomPill({ distanceFromRealBottom: 18, isStreaming: true, currentlyVisible: true })).toBe(false);
  expect(shouldShowJumpToBottomPill({ distanceFromRealBottom: 100, isStreaming: false, currentlyVisible: false })).toBe(false);
  expect(shouldShowJumpToBottomPill({ distanceFromRealBottom: 180, isStreaming: false, currentlyVisible: false })).toBe(true);
});

test("createChatAutoScroll Orca/T3 Code 自然跟底：无留白占位、流式跟底、零延迟滚轮脱钩与回底重吸", async () => {
  let streaming = true;
  const calls: Array<{ y?: number; animated?: boolean }> = [];
  const fakeScroll = {
    scrollTo(opts: { y?: number; animated?: boolean }) {
      calls.push({ y: opts.y, animated: opts.animated });
    },
  } as any;
  const makeBounds = (y: number, h: number) => ({
    bounds: { origin: { x: 0, y }, size: { width: 380, height: h } },
  });

  const ctrl = createChatAutoScroll({ isStreaming: () => streaming });
  ctrl.scrollRef(fakeScroll);
  ctrl.onViewportLayout(makeBounds(0, 600));
  ctrl.onBottomLayout(makeBounds(1000, 1));

  // New question submitted -> zero fake trailing spacer, follows bottom naturally
  ctrl.anchorNewTurn();
  expect(ctrl.spacerHeight()).toBe(0);
  expect(calls.at(-1)?.y).toBe(400);

  ctrl.onAnchorLayout(makeBounds(900, 48));
  ctrl.onBottomLayout(makeBounds(1020, 1));
  expect(ctrl.spacerHeight()).toBe(0);
  expect(calls.at(-1)?.y).toBe(420);

  // Content grows past viewport during streaming -> naturally tracks the bottom
  ctrl.onBottomLayout(makeBounds(1700, 1));
  expect(ctrl.spacerHeight()).toBe(0);
  expect(calls.at(-1)?.y).toBe(1100);
  expect(ctrl.showJumpPill()).toBe(false);

  // Immediately (within 1ms, no 100/120ms deadlock) wheeling UP unpins immediately
  ctrl.onWheel({
    position: { x: 100, y: 200 },
    pagePosition: { x: 100, y: 200 },
    delta: { x: 0, y: -8 },
    deltaMode: "points",
    modifiers: {},
  } as any);
  ctrl.onScroll({
    offset: { x: 0, y: 800 },
    contentSize: { width: 380, height: 1700 },
    size: { width: 380, height: 600 },
  } as any);
  expect(ctrl.showJumpPill()).toBe(true);

  const countAfterUnpin = calls.length;
  ctrl.onBottomLayout(makeBounds(2200, 1));
  expect(calls.length).toBe(countAfterUnpin);

  // User opts back in via pill -> scrolls to real bottom and resumes following
  ctrl.jumpToBottom(true);
  expect(ctrl.showJumpPill()).toBe(false);
  expect(calls.at(-1)?.y).toBe(1600);

  ctrl.onBottomLayout(makeBounds(2400, 1));
  expect(calls.at(-1)?.y).toBe(1800);

  streaming = false;
  ctrl.dispose();
});
