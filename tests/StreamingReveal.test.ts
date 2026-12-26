/**
 * [INPUT]: depends on effect, signal from "nsh"; expect, test from "nsh/test"; commonPrefixLength, createStreamingReveal from ../src/utils/streamingReveal; assistantReplyPreview from ../src/utils/assistantNextStep
 * [OUTPUT]: verifies streaming reveal preserves shared leading prefixes across URL rewriting and directive stripping (never replaying from char 0), transitions cleanly on full text replacement, and holds back partial prefixes of all [SIP_*] directives while keeping [SIP](url) Markdown links intact
 * [POS]: Regression suite for AI streaming stability and directive prefix holdback
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, signal } from "nsh";
import { expect, test } from "nsh/test";
import { assistantReplyPreview } from "../src/utils/assistantNextStep";
import { commonPrefixLength, createStreamingReveal } from "../src/utils/streamingReveal";

test("commonPrefixLength handles empty, identical, partial, and disjoint strings", () => {
  expect(commonPrefixLength("", "abc")).toBe(0);
  expect(commonPrefixLength("abc", "abc")).toBe(3);
  expect(commonPrefixLength("你好世界", "你好sip")).toBe(2);
  expect(commonPrefixLength("abc", "xyz")).toBe(0);
});

test("createStreamingReveal preserves revealed prefix when a Markdown URL is shortened in-place", async () => {
  const src = signal("请参考这篇文章：[AI Agent 最佳实践](https://example.com/very/long/path/with/query?foo=bar&baz=123)");
  const streaming = signal(true);
  const revealed = createStreamingReveal(() => src(), () => streaming());
  const seen: string[] = [];
  effect(() => {
    seen.push(revealed.text());
  });

  // Let the streaming pacer reveal past the URL prefix
  await new Promise((r) => setTimeout(r, 420));
  const before = revealed.text();
  expect(before.length).toBeGreaterThan(20);
  expect(before.includes("请参考这篇文章：")).toBe(true);

  // Simulate prepareAssistantMarkdown replacing the long URL with a shorter sip:// link
  src.set("请参考这篇文章：[AI Agent 最佳实践](sip://preview/article/1) 继续读。");
  await new Promise((r) => setTimeout(r, 80));

  const afterIdx = seen.findIndex((s) => s.includes("sip://preview/article/1"));
  expect(afterIdx).toBeGreaterThanOrEqual(0);
  // None of the emitted states after initial start should ever collapse to ""
  const nonEmptyStart = seen.findIndex((s) => s.length > 0);
  expect(nonEmptyStart).toBeGreaterThanOrEqual(0);
  for (let i = nonEmptyStart; i < seen.length; i++) {
    expect(seen[i]!.length).toBeGreaterThan(0);
  }
  revealed.dispose();
});

test("createStreamingReveal never resets to empty when a trailing directive is stripped", async () => {
  const src = signal("先说核心结论：保持简洁最重要。\n[SIP_MEMORY_ADD] 用户偏好简洁回答");
  const streaming = signal(true);
  const revealed = createStreamingReveal(() => src(), () => streaming());
  const seen: string[] = [];
  effect(() => {
    seen.push(revealed.text());
  });

  await new Promise((r) => setTimeout(r, 380));
  expect(revealed.text().startsWith("先说核心结论：")).toBe(true);

  src.set("先说核心结论：保持简洁最重要。");
  await new Promise((r) => setTimeout(r, 60));

  expect(revealed.text()).toBe("先说核心结论：保持简洁最重要。");
  const nonEmptyStart = seen.findIndex((s) => s.length > 0);
  expect(nonEmptyStart).toBeGreaterThanOrEqual(0);
  for (let i = nonEmptyStart; i < seen.length; i++) {
    expect(seen[i]!.startsWith("先说")).toBe(true);
  }
  revealed.dispose();
});

test("createStreamingReveal cleanly replaces text when lcp is 0", async () => {
  const src = signal("第一轮内容");
  const streaming = signal(true);
  const revealed = createStreamingReveal(() => src(), () => streaming());
  expect(revealed.text()).toBe("第一轮内容");

  src.set("全新的第二轮内容");
  await new Promise((r) => setTimeout(r, 120));
  expect(revealed.text()).toBe("全新的第二轮内容");
  revealed.dispose();
});

test("assistantReplyPreview holds back partial prefixes of all [SIP_*] directives without blocking [SIP](url)", () => {
  for (const tag of ["[SIP_TOOL]", "[SIP_NEXT]", "[SIP_MEMORY_ADD]", "[SIP_HEARTBEAT_ADD]", "[SIP_USER_ADD]"]) {
    for (let len = 1; len < tag.length; len++) {
      const partial = "正文内容。\n" + tag.slice(0, len);
      expect(assistantReplyPreview(partial)).toBe("正文内容。\n");
    }
    expect(assistantReplyPreview("正文内容。\n" + tag + " payload")).toBe("正文内容。\n");
  }
  expect(assistantReplyPreview("推荐阅读 [SIP](https://example.com)")).toBe(
    "推荐阅读 [SIP](https://example.com)"
  );
  expect(assistantReplyPreview("正文。\n[SIP](https://example.com)")).toBe(
    "正文。\n[SIP](https://example.com)"
  );
});

test("createStreamingReveal emits first chunk immediately without waiting for timer even for long bursts", () => {
  const longFirstBurst = "这是一段超过三十二个字符的首个流式响应分片，用于验证零延迟首字直出能力是否生效。";
  const src = signal(longFirstBurst);
  const streaming = signal(true);
  const revealed = createStreamingReveal(() => src(), () => streaming());
  expect(revealed.text().length).toBeGreaterThan(0);
  expect(longFirstBurst.startsWith(revealed.text())).toBe(true);
  revealed.dispose();
});
