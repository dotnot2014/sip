/**
 * [INPUT]: depends on expect, test from "nsh/test", ttsText, and ttsCatalog
 * [OUTPUT]: verifies Markdown/HTML speech cleaning, AI answer fence stripping, adaptive engine chunking, fingerprint progress resume, recent-8 deduplication, word-timing estimation, and voice label formatting
 * [POS]: Automated regression suite guarding Sip's unified read-aloud TTS architecture
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  cleanTtsChoice,
  formatTtsVoiceLabel,
  normalizeRecentChoices,
  prependRecentChoice,
  TTS_PREVIEW_EN,
  TTS_PREVIEW_ZH,
  ttsPreviewTextForVoice,
} from "../src/utils/ttsCatalog";
import {
  chunkingForEngine,
  cleanHtmlForSpeech,
  cleanMarkdownForSpeech,
  estimateWordMarks,
  extractAnswerSpeechSentences,
  extractArticleSpeechSentences,
  packSpeechSentences,
  getSavedTtsIndex,
  markIndexAtTime,
  rememberTtsProgress,
  speechFingerprint,
  splitSpeechSentences,
} from "../src/utils/ttsText";

test("cleanMarkdownForSpeech strips frontmatter, code, math, comments, URLs, and keeps link labels", () => {
  const md = [
    "---",
    "title: Secret Meta",
    "---",
    "# 标题一",
    "这是[乔木博客](https://blog.qiaomu.ai)和[[内部笔记|别名]]的内容。",
    "行内公式 $E = mc^2$ 不应读出。",
    "```ts",
    "const hidden = 42;",
    "```",
    "%% 隐藏注释 %%",
    "访问 https://example.com/foo 查看。",
    "| 列一 | 列二 |",
    "| --- | --- |",
    "| 苹果 | 香蕉 |",
  ].join("\n");

  const cleaned = cleanMarkdownForSpeech(md);
  expect(cleaned).not.toContain("Secret Meta");
  expect(cleaned).not.toContain("hidden = 42");
  expect(cleaned).not.toContain("mc^2");
  expect(cleaned).not.toContain("隐藏注释");
  expect(cleaned).not.toContain("https://");
  expect(cleaned).toContain("标题一");
  expect(cleaned).toContain("乔木博客");
  expect(cleaned).toContain("别名");
  expect(cleaned).toContain("苹果，香蕉");
});

test("cleanHtmlForSpeech strips scripts/styles/pre/URLs and preserves block breaks", () => {
  const html = `
    <style>.a { color: red; }</style>
    <p>第一段话 &amp; 测试。</p>
    <pre>code_block()</pre>
    <p>第二段话 https://example.com 结束。</p>
  `;
  const cleaned = cleanHtmlForSpeech(html);
  expect(cleaned).not.toContain("color: red");
  expect(cleaned).not.toContain("code_block");
  expect(cleaned).not.toContain("https://");
  expect(cleaned).toContain("第一段话 & 测试。");
  expect(cleaned).toContain("第二段话");
});

test("adaptive chunking splits local model into shorter clauses and cloud into full sentences", () => {
  const text =
    "这是一段很长的中文句子，包含多个逗号分句，用来验证本机离线模型是否会被拆成更短的分句，从而降低首字延迟。";
  const localChunks = splitSpeechSentences(text, chunkingForEngine("local"));
  const edgeChunks = splitSpeechSentences(text, chunkingForEngine("edge"));
  expect(localChunks.length).toBeGreaterThan(edgeChunks.length);
  expect(localChunks.every((c) => c.length <= 40)).toBe(true);
  expect(edgeChunks.length).toBe(1);
});

test("extractArticleSpeechSentences handles long articles beyond 900 chars without truncation", () => {
  const body = Array.from(
    { length: 40 },
    (_, i) => `<p>这是第 ${i + 1} 段用于验证全文完整朗读不被截断的测试内容。</p>`
  ).join("");
  const sentences = extractArticleSpeechSentences(body, {
    isHtml: true,
    title: "长文测试",
    engine: "edge",
  });
  expect(sentences[0]).toBe("长文测试");
  const joined = sentences.join("");
  for (let i = 1; i <= 40; i++) expect(joined).toContain(`第 ${i} 段`);
  // 云端引擎把短句合并成较长的段落，减少请求和段间停顿
  expect(sentences.length < 41).toBe(true);
  expect(sentences.slice(1).every((s) => s.length <= 160)).toBe(true);
  expect(sentences[sentences.length - 1]).toContain("第 40 段");
});

test("speechFingerprint + progress resume matches exact content and resets when ended", () => {
  const fp = speechFingerprint("句子一\n句子二\n句子三");
  rememberTtsProgress("test:doc1", fp, 2, false);
  expect(getSavedTtsIndex("test:doc1", fp, 3)).toBe(2);
  expect(getSavedTtsIndex("test:doc1", speechFingerprint("已修改内容"), 3)).toBe(0);
  rememberTtsProgress("test:doc1", fp, 0, true);
  expect(getSavedTtsIndex("test:doc1", fp, 3)).toBe(0);
});

test("estimateWordMarks spreads duration across CJK/Latin tokens and binary searches accurately", () => {
  const marks = estimateWordMarks("细品慢读，Hello world。", 4.0);
  expect(marks.length).toBeGreaterThan(4);
  expect(marks[0].from).toBe(0);
  expect(Math.abs(marks[marks.length - 1].to - 4.0)).toBeLessThan(0.001);
  expect(markIndexAtTime(marks, 0.01)).toBe(0);
  expect(markIndexAtTime(marks, 3.99)).toBe(marks.length - 1);
});

test("ttsCatalog deduplicates and caps recent choices at 8 without credentials", () => {
  let list: unknown[] = [];
  for (let i = 0; i < 10; i++) {
    const res = prependRecentChoice(list, {
      engine: "edge",
      voice: `voice-${i}`,
    });
    list = res.list;
  }
  const normalized = normalizeRecentChoices(list);
  expect(normalized.length).toBe(8);
  expect(normalized[0].voice).toBe("voice-9");
  expect(cleanTtsChoice({ engine: "openai", voice: "coral", key: "sk-secret" })).toEqual({
    engine: "openai",
    voice: "coral",
  });
});

test("formatTtsVoiceLabel reflects actual voice instead of hardcoded label", () => {
  expect(formatTtsVoiceLabel("edge", "zh-CN-YunxiNeural")).toBe("Edge · 云希");
  expect(formatTtsVoiceLabel("edge", "zh-CN-XiaoxiaoNeural")).toBe("Edge · 晓晓");
  expect(formatTtsVoiceLabel("doubao", "zh_female_vv_uranus_bigtts")).toBe("豆包 · Vivi 2.0");
});

test("ttsPreviewTextForVoice picks concise Chinese or English sample text by voice", () => {
  expect(ttsPreviewTextForVoice("doubao", "zh_female_xiaohe_uranus_bigtts")).toBe(TTS_PREVIEW_ZH);
  expect(ttsPreviewTextForVoice("edge", "zh-CN-YunxiNeural")).toBe(TTS_PREVIEW_ZH);
  expect(ttsPreviewTextForVoice("edge", "en-US-AriaNeural")).toBe(TTS_PREVIEW_EN);
  expect(ttsPreviewTextForVoice("elevenlabs", "JBFqnCBsd6RMkjVDRZzb")).toBe(TTS_PREVIEW_EN);
});

test("extractAnswerSpeechSentences 只读 AI 回答正文，跳过图解和代码块", () => {
  const answer = [
    "## 结论",
    "通用模型决定上限。稳定运营决定下限。",
    "```mindmap",
    "# 不应被读出",
    "```",
    "详见 [原文](https://example.com/a)。",
  ].join("\n");
  const cloud = extractAnswerSpeechSentences(answer, "edge");
  expect(cloud.join("|")).toBe("结论。通用模型决定上限。稳定运营决定下限。详见 原文。");
  expect(extractAnswerSpeechSentences("```svg\n<svg/>\n```", "edge").length).toBe(0);
  expect(extractAnswerSpeechSentences(answer, "local").every((s) => s.length <= 40)).toBe(true);
});

test("packSpeechSentences 合并短句、保留长度上限，并给无标点标题补停顿", () => {
  expect(packSpeechSentences(["标题", "第一句。", "Second line"], 160)).toEqual(["标题。第一句。Second line"]);
  expect(packSpeechSentences(["Heading", "Body."], 160)).toEqual(["Heading. Body."]);
  expect(packSpeechSentences(["甲。", "乙。", "丙。"], 4)).toEqual(["甲。乙。", "丙。"]);
  expect(packSpeechSentences(["a", "b"], 0)).toEqual(["a", "b"]);
});
