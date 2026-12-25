/**
 * [INPUT]: depends on expect, open, test from "nsh/test" and absorbed SubCast utilities (subtitleText, subtitlePieces, subtitleColors, shadowing, exportPdfHtml)
 * [OUTPUT]: 验证 A4 字体来源和样式插槽。按所选字幕内容验证标题、缺译和句数。verifies balanced CJK subtitle wrapping, word-level segment timing, concurrent gap & upcoming-live detection, subtitle color presets, shadowing scoring/pause math, script-free A4 PDF HTML, Windows paths, rewritten article selection, and SubtitleStyleEditor UI interaction
 * [POS]: Regression suite covering all SubCast v0.3.24–v0.3.28 + YouTube extraction upgrades absorbed into Sip
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import type { EpisodeDetail, RssArticle } from "../src/types";
import { pdfErrorMessage, pdfSavedMessage, buildArticlePdfHtml, buildChatPdfHtml, buildEpisodePdfHtml, buildTranscriptPdfHtml } from "../src/utils/exportPdfHtml";
import { compareShadowWords, computeSessionDisplay, computeShadowWaitMs, passesShadow, shadowWordStats } from "../src/utils/shadowing";
import { isDarkHex, isSwatchColor, matchSubScenePreset, normalizeSubColor } from "../src/utils/subtitleColors";
import { isLiveGap, isUpcomingOrLiveError, pieceAt, segmentProgress, wrapCjkLines } from "../src/utils/subtitlePieces";
import { pairBySentence, splitCjk, tidyLine } from "../src/utils/subtitleText";

test("subtitleText: tidyLine 与 splitCjk 遵循断句与中文词边界折行规则", () => {
  expect(tidyLine("，你好世界。")).toBe("你好世界");
  expect(tidyLine("今天天气真好，我们去散步吧！")).toBe("今天天气真好 我们去散步吧！");

  const longZh = "今天我们要深入讨论人工智能在播客精读中的真实应用边界与工程细节";
  const lines = splitCjk(longZh, 16);
  expect(lines.length).toBeGreaterThanOrEqual(2);
  expect(lines.join("")).toBe(longZh);
  for (const line of lines) {
    expect([...line].length).toBeLessThanOrEqual(16);
    expect([...line].length).toBeGreaterThanOrEqual(3);
  }

  const paired = pairBySentence("First sentence. Second sentence.", "第一句。第二句。");
  expect(paired).toEqual([
    { orig: "First sentence.", tr: "第一句。" },
    { orig: "Second sentence.", tr: "第二句。" },
  ]);
  expect(pairBySentence("One. Two.", "只有一句。")).toBeNull();
});

test("subtitlePieces: 词级时间推进、均衡折行、并发空洞与直播未开播识别", () => {
  // Word-level timing should follow actual spoken word timestamps instead of linear interpolation.
  const seg = {
    start: 0,
    end: 10,
    words: [
      { s: 0.5, e: 1.5, w: "Hello" },
      { s: 7.0, e: 9.0, w: "world" },
    ],
  };
  expect(Math.abs(segmentProgress(seg, 1.5) - 0.5) < 1e-3).toBe(true);
  expect(Math.abs(segmentProgress(seg, 8.0) - 0.75) < 1e-3).toBe(true);

  // Without word timings, falls back cleanly to linear interpolation.
  expect(Math.abs(segmentProgress({ start: 0, end: 10 }, 2.5) - 0.25) < 1e-3).toBe(true);

  const longText = "This is the first short clause. Here is the second sentence.";
  expect(pieceAt(longText, false, 0.1)).toBe("This is the first short clause.");
  expect(pieceAt(longText, false, 0.95)).toBe("Here is the second sentence.");

  const wrapped = wrapCjkLines("这是一段刚好超过十六个字但需要均衡折行的字幕", 16);
  expect(wrapped.lines.length).toBe(2);
  expect(wrapped.compact).toBe(false);

  // Concurrent cloud chunk gap detection (>=25s gap or >=15s intro hole while heard is ahead).
  expect(isLiveGap([{ start: 60, end: 70 }], 90, 5)).toBe(true);
  expect(isLiveGap([{ start: 0, end: 10 }, { start: 50, end: 60 }], 70, 25)).toBe(true);
  expect(isLiveGap([{ start: 0, end: 10 }, { start: 12, end: 20 }], 30, 5)).toBe(false);

  expect(isUpcomingOrLiveError("这场直播或首映尚未开始（Premieres in 2 hours），播完后再回来生成字幕")).toBe(true);
  expect(isUpcomingOrLiveError("This live event will begin in 8 hours.")).toBe(true);
  expect(isUpcomingOrLiveError("网络超时")).toBe(false);
});

test("subtitleColors: 十六进制归一、亮暗对比度与观影场景预设匹配", () => {
  expect(normalizeSubColor("#FFF")).toBe("#ffffff");
  expect(normalizeSubColor(" #FFD54F ")).toBe("#ffd54f");
  expect(normalizeSubColor("invalid")).toBeUndefined();
  expect(isSwatchColor("#7dd3fc")).toBe(true);
  expect(isDarkHex("#111111")).toBe(true);
  expect(isDarkHex("#ffffff")).toBe(false);

  expect(matchSubScenePreset({ order: "zh-first", look: "outline" })).toBe("classic");
  expect(matchSubScenePreset({ zh: "#ffffff", orig: "#ffd54f", order: "orig-first", look: "box" })).toBe("learn");
  expect(matchSubScenePreset({ zh: "#ffd54f", orig: "#ffffff", order: "zh-first", look: "outline" })).toBe("cinema");
  expect(matchSubScenePreset({ zh: "#7dd3fc", orig: "#ffffff", order: "zh-first", look: "box" })).toBeNull();
});

test("shadowing: 词级比对、通过阈值、智能停顿与会话均分计算", () => {
  const hits = compareShadowWords("Keep learning faster every day", "keep learning every day");
  expect(hits.map((h) => h.ok)).toEqual([true, true, false, true, true]);
  expect(passesShadow(hits)).toBe(true);
  expect(shadowWordStats(hits).pct).toBe(80);
  expect(passesShadow([{ ok: true }, { ok: false }, { ok: true }])).toBe(false);

  expect(computeShadowWaitMs(4, 0)).toBe(10000);
  expect(computeShadowWaitMs(4, 12)).toBe(12000);
  expect(computeSessionDisplay(2, 1.6, 0.8)).toEqual({ count: 3, avgPct: 80 });
});

test("exportPdfHtml: 生成无脚本、无左竖线且含 Sip 排版样式的 A4 HTML", () => {
  const detail = {
    episode: {
      id: "ep1",
      showId: "s1",
      guid: "ep1",
      title: "测试播客单集",
      showTitle: "Next Token",
      link: "https://nexttoken.tv/ep1",
      duration: 60,
      progress: 0,
      hasTranscript: true,
      deep: true,
    },
    transcript: {
      episodeId: "ep1",
      source: "native",
      language: "en",
      segments: [{ start: 12, end: 18, text: "Hello Sip." }],
    },
    zh: ["你好 Sip。"],
  } as unknown as EpisodeDetail;

  const deepHtml = buildEpisodePdfHtml(detail, "deep", "# 标题\n\n> 一句金句\n\n正文段落 [00:12]");
  expect(deepHtml).toContain("Sip · 细品");
  expect(deepHtml).toContain("LXGW WenKai");
  expect(deepHtml).toContain("<blockquote");
  expect(deepHtml).not.toContain("border-left");

  expect(deepHtml).toContain("font-src data:;");
  expect(deepHtml).toContain("/*sip-pdf-fonts*/");
  const trHtml = buildTranscriptPdfHtml(detail, "both");
  expect(trHtml).toContain("Hello Sip.");
  expect(trHtml).toContain("你好 Sip。");

  const chatHtml = buildChatPdfHtml("测试播客单集", "Next Token", [
    { role: "user", content: "讲了什么？" },
    { role: "assistant", content: "讲了 **核心洞察**。" },
  ]);
  expect(chatHtml).toContain("讲了什么？");
  expect(chatHtml).toContain("<strong>核心洞察</strong>");

  const artHtml = buildArticlePdfHtml({
    id: "a1",
    sourceId: "s1",
    sourceName: "乔木精选",
    origin: "qiaomu",
    title: "测试文章",
    summary: "摘要",
    link: "https://blog.qiaomu.ai",
    publishedTs: 0,
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    contentHtml: `<p>安全内容</p><script>alert(1)</script><p onclick="bad()">点击</p>`,
  } as RssArticle);
  expect(artHtml).not.toContain("<script>");
  expect(artHtml).not.toContain("onclick=");
  expect(artHtml).toContain("安全内容");
});

test("字幕 PDF 不错标双语，译文模式只计算实际输出的行", () => {
  const detail = {
    episode: { title: "对白" },
    transcript: { segments: [
      { start: 1, end: 2, text: "First" },
      { start: 3, end: 4, text: "Second" },
      { start: 5, end: 6, text: " " },
    ] },
    zh: ["第一句", "  ", null, "不属于当前轨道"],
  } as unknown as EpisodeDetail;
  const orig = buildTranscriptPdfHtml(detail,"orig");
  expect(orig).toContain("原文字幕");
  expect(orig).toContain("2 句");
  expect(orig).not.toContain("第一句");
  const both = buildTranscriptPdfHtml(detail,"both");
  expect(both).toContain("双语字幕");
  expect(both).toContain("1 句有对照");
  expect(both).toContain("Second");
  const zh = buildTranscriptPdfHtml(detail,"zh");
  expect(zh).toContain("译文字幕");
  expect(zh).toContain("1 句");
  expect(zh).toContain("第一句");
  expect(zh).not.toContain("Second");
  expect(zh).not.toContain("不属于当前轨道");
  expect(buildTranscriptPdfHtml({ ...detail, zh: [] },"both")).toContain("原文字幕");
});

test("A4 PDF 按所选正文导出，Windows 与 macOS 只显示文件名", () => {
  const article = {
    title: "The Web Component",
    sourceName: "示例",
    contentHtml: '<base href="https://example.org"><meta http-equiv="refresh" content="0"><p>Original body</p>',
  } as RssArticle;
  const original = buildArticlePdfHtml(article);
  const rewrite = buildArticlePdfHtml(article, { zhMarkdown: "## 可复用组件\n\n改写后的正文" });
  expect(original).toContain("Original body");
  expect(original).not.toContain("<base");
  expect(original).not.toContain("refresh");
  expect(rewrite).toContain("改写后的正文");
  expect(rewrite).not.toContain("Original body");
  expect(rewrite).toContain("size: A4");
  expect(rewrite).toContain("Microsoft YaHei");
  expect(pdfSavedMessage("C:\\Users\\A B\\Downloads\\细品 (2).pdf")).toBe("已导出 PDF：细品 (2).pdf");
  expect(pdfSavedMessage("/Users/A/Downloads/细品.pdf")).toBe("已导出 PDF：细品.pdf");
  expect(pdfErrorMessage(new Error("磁盘空间不足"))).toBe("导出 PDF 失败：磁盘空间不足");
});

test("Player 内实时视频字幕样式编辑器支持观影场景与配色切换", async () => {
  using app = await open("./Player.tsx", { platform: "macos" });
  await app.setViewport(1380, 860);
  await app.waitFor("id:video-subtitle-style-btn");
  await app.press("id:video-subtitle-style-btn");
  await app.waitFor("id:subtitle-style-editor");
  expect(app.shows("text:观影场景")).toBe(true);
  await app.press("id:sub-scene-cinema");
  await app.press("id:sub-zh-color-cyan");
  await app.keyboard.press("escape");
  expect(app.shows("id:subtitle-style-editor")).toBe(false);
});

test("视频画面字幕字号仅影响左侧画面，右侧字幕列表跟随全局正文字号", async () => {
  using app = await open("./Player.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1380, 860);
  await app.waitFor("id:subtitle-orig-0");
  const beforeH = app.layout("id:subtitle-orig-0")!.height;

  await app.press("id:video-subtitle-style-btn");
  await app.waitFor("id:sub-size-inc");
  for (let i = 0; i < 10; i++) {
    await app.press("id:sub-size-inc");
  }
  await app.waitFor("text:25px");
  expect(app.shows("text:25px")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("id:subtitle-style-editor")).toBe(false);
  expect(app.layout("id:subtitle-orig-0")!.height).toBe(beforeH);

  await app.press("label:伴读排版设置");
  await app.waitFor("id:player-sub-font-value");
  await app.waitFor("id:transcript-font-value");
  expect(app.shows("text:25px")).toBe(true);
  expect(app.shows("text:17px")).toBe(true);
  for (let i = 0; i < 6; i++) {
    await app.press("id:transcript-font-inc");
  }
  await app.waitFor("text:23px");
  await app.wait(60);
  expect(app.layout("id:subtitle-orig-0")!.height).toBeGreaterThan(beforeH);
  expect(app.shows("text:25px")).toBe(true);
});
