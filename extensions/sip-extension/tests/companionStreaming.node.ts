/**
 * [INPUT]: companionStreaming / companionMarkdown / standalone llmClient / companionBrainUI 与 linkedom。
 * [OUTPUT]: 验证流式节奏器、代理对安全、智能滚动跟随、Markdown 实时补全、五协议思考增量与零闪烁块级 DOM 补丁。
 * [POS]: 毫秒级 Node 单测，无需启动 Chromium。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { parseHTML } from "linkedom";
import { mountCompanionBrainUI } from "../src/lib/companionBrainUI.ts";
import {
  appendStreamingCaret,
  renderCompanionMarkdown,
  renderThinkBlockHtml,
  splitMarkdownBlocks,
  stabilizeStreamingMarkdown,
} from "../src/lib/companionMarkdown.ts";
import {
  advanceRevealLength,
  commonPrefixLength,
  createProgrammaticScrollGuard,
  isUnchangedExtentUpwardScroll,
  shouldRearmFollowOnScroll,
  shouldShowJumpToBottomPill,
  shouldUnpinOnWheel,
} from "../src/lib/companionStreaming.ts";
import { parseStreamChunk } from "../src/lib/standalone/llmClient.ts";
import type { BgStreamPort } from "../src/lib/storage.ts";

const tick = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));

test("advanceRevealLength snaps cleanly and never splits UTF-16 surrogate pairs", () => {
  const emojiText = "你好🚀世界，这是一个测试。";
  const step1 = advanceRevealLength(0, emojiText, 24, 120);
  assert.ok(step1 > 0 && step1 <= emojiText.length);
  // High surrogate index for 🚀 is 2; must never stop at 3 (inside pair)
  const mid = advanceRevealLength(2, emojiText, 16, 60);
  assert.notEqual(mid, 3);
  assert.equal(commonPrefixLength("abcde", "abcfg"), 3);
});

test("scroll-follow predicates protect against layout collapse and programmatic scrolls", () => {
  assert.equal(shouldUnpinOnWheel({ deltaY: -20, scrollHeight: 500, clientHeight: 300 }), true);
  assert.equal(shouldUnpinOnWheel({ deltaY: -20, scrollHeight: 300, clientHeight: 300 }), false);
  assert.equal(shouldUnpinOnWheel({ deltaX: -50, deltaY: -10, scrollHeight: 500, clientHeight: 300 }), false);

  // Content shrinking (e.g. thinking block collapsing) must NOT unpin
  assert.equal(
    isUnchangedExtentUpwardScroll({
      prevY: 200,
      nextY: 120,
      prevContentHeight: 600,
      nextContentHeight: 450,
      prevViewportHeight: 300,
      nextViewportHeight: 300,
    }),
    false,
  );
  // Same extent upward scroll DOES unpin
  assert.equal(
    isUnchangedExtentUpwardScroll({
      prevY: 200,
      nextY: 160,
      prevContentHeight: 600,
      nextContentHeight: 600,
      prevViewportHeight: 300,
      nextViewportHeight: 300,
    }),
    true,
  );

  assert.equal(shouldRearmFollowOnScroll({ prevDistanceFromBottom: 40, distanceFromBottom: 8 }), true);
  assert.equal(shouldRearmFollowOnScroll({ prevDistanceFromBottom: 40, distanceFromBottom: 30 }), false);

  assert.equal(shouldShowJumpToBottomPill({ distanceFromRealBottom: 60, isStreaming: true, currentlyVisible: false }), true);
  assert.equal(shouldShowJumpToBottomPill({ distanceFromRealBottom: 60, isStreaming: false, currentlyVisible: false }), false);
  assert.equal(shouldShowJumpToBottomPill({ distanceFromRealBottom: 30, isStreaming: false, currentlyVisible: true }), true);
  assert.equal(shouldShowJumpToBottomPill({ distanceFromRealBottom: 10, isStreaming: false, currentlyVisible: true }), false);

  const guard = createProgrammaticScrollGuard(200);
  guard.markProgrammatic(1000);
  assert.equal(guard.isProgrammatic(1150), true);
  assert.equal(guard.isProgrammatic(1250), false);
});

test("stabilizeStreamingMarkdown closes partial bold, inline code, and unwraps incomplete links", () => {
  assert.equal(stabilizeStreamingMarkdown("这是**重点"), "这是**重点**");
  assert.equal(stabilizeStreamingMarkdown("运行 `npm test"), "运行 `npm test`");
  assert.equal(stabilizeStreamingMarkdown("查看 [官方文档](https://example.com/do"), "查看 官方文档");
  assert.equal(stabilizeStreamingMarkdown("已完整 **加粗** 结束"), "已完整 **加粗** 结束");

  const blocks = splitMarkdownBlocks("第一段\n\n第二段 **正在", true);
  assert.equal(blocks.length, 2);
  assert.match(blocks[1], /<strong>正在<\/strong>/);

  const withCaret = appendStreamingCaret("<p>你好世界</p>");
  assert.match(withCaret, /<p>你好世界<span class="cb-stream-caret" aria-hidden="true"><\/span><\/p>/);

  const thinkActive = renderThinkBlockHtml("分析中", { active: true, durationMs: 1200, open: true });
  assert.match(thinkActive, /open/);
  assert.match(thinkActive, /思考中 · 1\.2s/);
  assert.match(thinkActive, /cb-think-dot/);

  const thinkDone = renderThinkBlockHtml("分析完", { active: false, durationMs: 2400, open: false });
  assert.ok(!thinkDone.includes(" open>"));
  assert.match(thinkDone, /已深度思考 2\.4s/);

  const fullHtml = renderCompanionMarkdown("<think>推理</think>结论", { streaming: true });
  assert.match(fullHtml, /cb-think/);
  assert.match(fullHtml, /cb-stream-caret/);
});

test("parseStreamChunk extracts both thinking and content deltas across all 5 protocols", () => {
  assert.deepEqual(
    parseStreamChunk("openai", 'data: {"choices":[{"delta":{"reasoning_content":"想"}}]}'),
    { delta: "", think: "想" },
  );
  assert.deepEqual(
    parseStreamChunk("openai", 'data: {"choices":[{"delta":{"content":"答"}}]}'),
    { delta: "答", think: "" },
  );
  assert.deepEqual(
    parseStreamChunk("anthropic", 'data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"思"}}'),
    { delta: "", think: "思" },
  );
  assert.deepEqual(
    parseStreamChunk("anthropic", 'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"文"}}'),
    { delta: "文", think: "" },
  );
  assert.deepEqual(
    parseStreamChunk("gemini", 'data: {"candidates":[{"content":{"parts":[{"text":"推","thought":true},{"text":"论"}]}}]}'),
    { delta: "论", think: "推" },
  );
  assert.deepEqual(
    parseStreamChunk("ollama", '{"message":{"thinking":"t","content":"c"}}'),
    { delta: "c", think: "t" },
  );
  assert.deepEqual(
    parseStreamChunk("responses", 'data: {"type":"response.reasoning_summary_text.delta","delta":"rs"}'),
    { delta: "", think: "rs" },
  );
});

function createMockStreamEnv(t: TestContext) {
  const { document, window } = parseHTML("<html><head></head><body><div id='app'></div></body></html>");
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prevBrowser = Object.getOwnPropertyDescriptor(globalThis, "browser");
  t.after(() => {
    if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc);
    if (prevWin) Object.defineProperty(globalThis, "window", prevWin);
    if (prevBrowser) Object.defineProperty(globalThis, "browser", prevBrowser);
    else Reflect.deleteProperty(globalThis, "browser");
  });

  let emitToClient: ((msg: Record<string, unknown>) => void) | null = null;
  const received: Array<Record<string, unknown>> = [];
  const runtime = {
    sendMessage: async (message: Record<string, unknown>) => {
      if (message.type === "SIP_GET_SETTINGS") return {};
      if (message.type === "SIP_AI_CATALOG") return { ok: false };
      if (message.type === "SIP_AMBIENT_SEARCH") return { ok: true, connections: [], hits: [] };
      return { ok: true };
    },
    connect: (_info: { name: string }): BgStreamPort => {
      const listeners: Array<(m: unknown) => void> = [];
      emitToClient = (m) => listeners.forEach((fn) => fn(m));
      return {
        postMessage: (m) => received.push(m as Record<string, unknown>),
        disconnect: () => {},
        onMessage: { addListener: (fn) => listeners.push(fn) },
        onDisconnect: { addListener: () => {} },
      };
    },
  };
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  Object.defineProperty(globalThis, "window", { configurable: true, value: window });
  Object.defineProperty(globalThis, "browser", { configurable: true, value: { runtime } });

  return {
    root: document.getElementById("app")! as unknown as HTMLElement,
    window,
    received,
    emit: (msg: Record<string, unknown>) => emitToClient?.(msg),
  };
}

test("mountCompanionBrainUI patches streaming blocks in place, auto-collapses think, and handles Stop", async (t) => {
  const env = createMockStreamEnv(t);
  const ctrl = mountCompanionBrainUI({
    root: env.root,
    getPageContext: async () => ({
      url: "https://example.invalid/stream",
      title: "Streaming Test",
      text: "This article explains zero-flicker streaming.",
    }),
  });
  try {
    await tick(20);

    const form = env.root.querySelector<HTMLFormElement>("[data-form='ask']")!;
    const input = env.root.querySelector<HTMLTextAreaElement>("textarea[name='q']")!;
    input.value = "请总结要点";
    input.dispatchEvent(new env.window.Event("input"));
    form.dispatchEvent(new env.window.Event("submit", { cancelable: true }));
    await tick(10);

    const start = env.received.find((m) => m.type === "START");
    assert.ok(start, "expected START over sip-ai-stream port");
    const requestId = String(start.requestId);

    // Stop button replaces Send button while streaming
    assert.ok(env.root.querySelector("[data-act='stop-ask']"), "expected stop button during streaming");

    env.emit({ type: "META", requestId, engineLabel: "AI · test-stream", isCli: false });
    env.emit({ type: "THINK", requestId, delta: "先找核心论点" });
    await tick(10);
    const thinkEl = env.root.querySelector<HTMLDetailsElement>("details.cb-think");
    assert.ok(thinkEl, "expected live think block");
    assert.equal(thinkEl.hasAttribute("open"), true, "think block should auto-expand while thinking");

    // First answer block arrives -> think auto-collapses, first <p> node preserved on next delta
    env.emit({ type: "DELTA", requestId, delta: "第一段已经完成。\n\n" });
    await tick(60);
    const firstPara = env.root.querySelector("[data-stream-md] p");
    assert.ok(firstPara);
    assert.equal(env.root.querySelector<HTMLDetailsElement>("details.cb-think")?.hasAttribute("open"), false, "think should auto-collapse on first answer delta");

    env.emit({ type: "DELTA", requestId, delta: "第二段正在" });
    await tick(60);
    const firstParaAfter = env.root.querySelector("[data-stream-md] p");
    assert.equal(firstParaAfter, firstPara, "leading paragraph DOM node must be reused without flicker");

    // Click Stop mid-stream -> sends STOP, preserves partial answer, exposes Continue & Regenerate
    env.root.querySelector<HTMLButtonElement>("[data-act='stop-ask']")!.click();
    await tick(15);
    assert.ok(env.received.some((m) => m.type === "STOP" && m.requestId === requestId));
    assert.match(env.root.innerHTML, /已停止生成/);
    assert.ok(env.root.querySelector("[data-continue-turn]"));
    assert.ok(env.root.querySelector("[data-regen-turn]"));
  } finally {
    ctrl.dispose();
  }
});
