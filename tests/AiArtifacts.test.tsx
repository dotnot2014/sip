/**
 * [INPUT]: depends on expect, test from "nsh/test", aiArtifacts from ../src/utils/aiArtifacts, SIP_THEMES from ../src/utils/tokens
 * [OUTPUT]: verifies mindmap Markdown outline parsing (headings + bullets + podcast timestamps), streaming/closed AI Artifact fence splitting, HTML vs plain code snippet disambiguation, and self-contained offline canvas HTML generation
 * [POS]: Automated regression suite for Sip built-in AI Artifacts engine (mindmap / svg / html)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  buildArtifactCanvasHtml,
  buildMindMapPrompt,
  buildVisualArtifactPrompt,
  parseMindMapMarkdown,
  splitAiArtifactSegments,
} from "../src/utils/aiArtifacts";
import {
  VIDEO_DURATION_PRESETS,
  detectVideoIntent,
  readVideoDefaultsFromSettings,
  serializeVideoArtifactBlock,
  shouldSuggestVideoForAnswer,
} from "../src/utils/videoArtifacts";
import {
  DEFAULT_INFOGRAPHIC_STYLE,
  INFOGRAPHIC_STYLE_PRESETS,
  applyImageStyleToPrompt,
  extractImageRatioFromText,
  extractImageStyleFromText,
  normalizeImageStylePreset,
  normalizeInfographicStyle,
  parseImageArtifactBlock,
  resolveEffectiveImageStyle,
  serializeImageArtifactBlock,
} from "../src/utils/imageArtifacts";
import { buildDiagramPromptFromAnswer } from "../src/components/AiChatPrimitives";
import {
  DEFAULT_QUICK_PROMPTS,
  filterSlashMenuItems,
  parseSlashMenuQuery,
} from "../src/utils/quickPrompts";
import { SIP_THEMES } from "../src/utils/tokens";
import {
  MAX_INLINE_WEBVIEWS,
  claimInlineWebViewSlot,
  isInlineWebViewSlotActive,
  releaseInlineWebViewSlot,
  resetInlineWebViewSlotsForTest,
} from "../src/components/AiArtifactCard";

test("parseMindMapMarkdown 解析层级标题、无序列表与播客时间戳", () => {
  const md = [
    "# 深度工作方法论",
    "## 核心原则",
    "### 减少浅层切换 [04:15]",
    "- 每次切换损耗 20 分钟注意力",
    "## 实践工具",
    "### 时间块规划 [[18:30]](sip-cue://1110)",
  ].join("\n");

  const parsed = parseMindMapMarkdown(md);
  expect(parsed.root.text).toBe("深度工作方法论");
  expect(parsed.branchCount).toBe(2);
  expect(parsed.nodeCount).toBe(6);
  expect(parsed.root.children[0].children[0].timeLabel).toBe("04:15");
  expect(parsed.root.children[0].children[0].timeSec).toBe(255);
  expect(parsed.root.children[1].children[0].timeLabel).toBe("18:30");
  expect(parsed.root.children[1].children[0].timeSec).toBe(1110);
});

test("splitAiArtifactSegments 区分 mindmap / artifact 与普通代码片段，并平滑处理流式未闭合代码块", () => {
  const full = [
    "先看核心结构：",
    "```mindmap",
    "# AI 读书工作流",
    "## 输入",
    "### RSS 与播客",
    "## 输出",
    "### 思维导图与卡片",
    "```",
    "普通代码保持原样：",
    "```html",
    "<div>hello</div>",
    "```",
    "```artifact",
    "<style>.card{padding:12px}</style><div class='card'><h1>交互对比</h1></div>",
    "```",
  ].join("\n");

  const segs = splitAiArtifactSegments(full, false);
  const artifacts = segs.filter((s) => s.kind === "artifact");
  expect(artifacts.length).toBe(2);
  if (artifacts[0].kind === "artifact") {
    expect(artifacts[0].artifact.kind).toBe("mindmap");
    expect(artifacts[0].artifact.title).toBe("AI 读书工作流");
    expect(artifacts[0].artifact.streaming).toBe(false);
  }
  if (artifacts[1].kind === "artifact") {
    expect(artifacts[1].artifact.kind).toBe("html");
    expect(artifacts[1].artifact.title).toBe("交互对比");
  }

  // Unclosed streaming mindmap fence should render as streaming artifact card
  const streamingMd = "正在整理：\n```mindmap\n# 流式主题\n## 分支一\n";
  const streamSegs = splitAiArtifactSegments(streamingMd, true);
  const streamArt = streamSegs.find((s) => s.kind === "artifact");
  expect(Boolean(streamArt)).toBe(true);
  if (streamArt && streamArt.kind === "artifact") {
    expect(streamArt.artifact.streaming).toBe(true);
    expect(streamArt.artifact.mindmap?.nodeCount).toBe(2);
  }
});

test("buildArtifactCanvasHtml 与提示词模板生成自包含离线画布", () => {
  expect(buildMindMapPrompt("article")).toContain("```mindmap");
  expect(buildVisualArtifactPrompt("media")).toContain("```artifact");

  const segs = splitAiArtifactSegments("```mindmap\n# 测试导图\n## 一级\n### 二级\n```", false);
  const art = segs.find((s) => s.kind === "artifact");
  expect(Boolean(art)).toBe(true);
  if (art && art.kind === "artifact") {
    const html = buildArtifactCanvasHtml(art.artifact, SIP_THEMES[0].light, false, "http://127.0.0.1:4321", {
      fontFamily: "Noto Serif SC",
    });
    expect(html).toContain("LXGW WenKai");
    expect(html).toContain('"Noto Serif SC"');
    expect(html).toContain("/fonts/wenkai.ttf");
    expect(html).toContain("collapseToDepth(DATA.tree, 1)");
    expect(html).toContain("exportPng");
    expect(html).toContain("测试导图");
  }

  const infoSegs = splitAiArtifactSegments(
    "```infographic\ninfographic list-row-simple-horizontal-arrow\ndata\n  title 三步精读法\n  items\n    - label 速览\n      desc 抓骨架\n```",
    false
  );
  const infoArt = infoSegs.find((s) => s.kind === "artifact");
  expect(Boolean(infoArt)).toBe(true);
  if (infoArt && infoArt.kind === "artifact") {
    expect(infoArt.artifact.kind).toBe("infographic");
    expect(infoArt.artifact.title).toBe("三步精读法");
    const html = buildArtifactCanvasHtml(
      infoArt.artifact,
      SIP_THEMES[0].light,
      false,
      "http://127.0.0.1:43210"
    );
    expect(html).toContain("/engine/infographic.min.js");
    expect(html).toContain("AntVInfographic");
    expect(html).toContain("三步精读法");
  }
});

test("sip-video 围栏块解析、意图识别与主动推荐芯片判定", () => {
  const md = serializeVideoArtifactBlock({
    id: "vid-test-1",
    title: "注意力机制精讲",
    archetype: "动态机制图解",
    layoutMetaphor: "矩阵光束汇聚",
    mp4Path: "/tmp/video.mp4",
    mp4Url: "file:///tmp/video.mp4",
    posterUrl: "file:///tmp/poster.jpg",
    aspectRatio: "9:16",
    width: 720,
    height: 1280,
    fps: 24,
    durationSec: 42,
    hasAudio: true,
    bilingual: true,
  });

  const segs = splitAiArtifactSegments(md, false);
  const vidArt = segs.find((s) => s.kind === "artifact");
  expect(Boolean(vidArt)).toBe(true);
  if (vidArt && vidArt.kind === "artifact") {
    expect(vidArt.artifact.kind).toBe("video");
    expect(vidArt.artifact.title).toBe("注意力机制精讲");
    expect(vidArt.artifact.video?.mp4Url).toBe("file:///tmp/video.mp4");
    expect(vidArt.artifact.video?.bilingual).toBe(true);
  }

  expect(detectVideoIntent("/视频 把这篇文章做成反转科普").mode).toBe("direct");
  expect(detectVideoIntent("帮我生成一个讲解视频").mode).toBe("direct");
  expect(detectVideoIntent("这篇文章的核心观点是什么？").mode).toBe("none");

  expect(shouldSuggestVideoForAnswer("太短了")).toBe(false);
  expect(
    shouldSuggestVideoForAnswer(
      "## 核心原理拆解\n1. 第一步先建立直觉模型，理解输入如何转化为向量表示。\n2. 第二步通过对比机制找出关键注意力权重，放大重要信息。\n3. 第三步综合全局上下文输出结论，从而在复杂长文中保持精准推理与高信息密度。这套机制不仅解释了模型为何擅长总结，也揭示了它在多模态任务中的本质优势。"
    )
  ).toBe(true);
});

test("obsidianmd/pele 同步渲染 mermaid 围栏块为 Sip 主题化 SVG 与可导出画布", () => {
  const md = "结构如下：\n```mermaid\nflowchart LR\n  A[阅读原文] --> B[提炼框架]\n  B --> C[输出卡片]\n```\n";
  const segs = splitAiArtifactSegments(md, false);
  const mmd = segs.find((s) => s.kind === "artifact");
  expect(Boolean(mmd)).toBe(true);
  if (mmd && mmd.kind === "artifact") {
    expect(mmd.artifact.kind).toBe("mermaid");
    expect(mmd.artifact.mermaid?.svg).toContain("<svg");
    const html = buildArtifactCanvasHtml(mmd.artifact, SIP_THEMES[0].light, false);
    expect(html).toContain("--pele-accent");
    expect(html).toContain("exportPng");
    expect(html).toContain("阅读原文");
  }
});

test("imageArtifacts 8 套出版级信息图风格、旧 ID 迁移、比例识别与默认风格解析", () => {
  expect(DEFAULT_INFOGRAPHIC_STYLE).toBe("swiss_editorial");
  expect(INFOGRAPHIC_STYLE_PRESETS.length).toBe(8);
  const seenIds = new Set<string>();
  for (const st of INFOGRAPHIC_STYLE_PRESETS) {
    expect(seenIds.has(st.id)).toBe(false);
    seenIds.add(st.id);
    expect(st.swatches.length).toBe(3);
    expect(st.directive).toContain("严禁");
    expect(st.directive).toContain("粗黑手绘圆角框");
  }

  expect(extractImageRatioFromText("帮我画一张 16:9 的系统架构图").ratio).toBe("16:9");
  expect(extractImageRatioFromText("/画图 小红书知识卡片").ratio).toBe("3:4");
  expect(extractImageRatioFromText("做一张抖音竖屏封面").ratio).toBe("9:16");
  expect(extractImageRatioFromText("生成一个幻灯片配图").ratio).toBe("4:3");
  expect(extractImageRatioFromText("画一个方图头像").ratio).toBe("1:1");
  expect(extractImageRatioFromText("画一只可爱的柴犬").ratio).toBe(null);

  // 泛指"信息图/图解"不得强行覆盖用户默认风格
  expect(extractImageStyleFromText("画一张信息图解说明这个原理")).toBe(null);
  // 显式点名具体风格才覆盖
  expect(extractImageStyleFromText("用苹果便当盒 bento 风画")).toBe("apple_bento");
  expect(extractImageStyleFromText("NYT 数据新闻风")).toBe("nyt_data");
  expect(extractImageStyleFromText("等距轴测架构图")).toBe("isometric_tech");
  expect(extractImageStyleFromText("深色 Keynote 发布会风")).toBe("dark_keynote");
  expect(extractImageStyleFromText("工程蓝图风")).toBe("blueprint");
  expect(extractImageStyleFromText("Risograph 孔版套印")).toBe("risograph");
  expect(extractImageStyleFromText("手绘白板笔记风")).toBe("clean_sketchnote");
  expect(extractImageStyleFromText("Monocle 杂志风")).toBe("swiss_editorial");

  // 旧 ID 无损迁移
  expect(normalizeInfographicStyle("infographic")).toBe("swiss_editorial");
  expect(normalizeInfographicStyle("editorial")).toBe("swiss_editorial");
  expect(normalizeInfographicStyle("minimal")).toBe("apple_bento");
  expect(normalizeInfographicStyle("whiteboard")).toBe("clean_sketchnote");
  expect(normalizeInfographicStyle("auto")).toBe("swiss_editorial");
  expect(normalizeImageStylePreset("auto")).toBe("auto");

  // 默认风格路由
  expect(
    resolveEffectiveImageStyle({
      rawPrompt: "将上面的回答画成信息图",
      defaultStyle: "dark_keynote",
      isInfographic: true,
    })
  ).toBe("dark_keynote");
  expect(
    resolveEffectiveImageStyle({
      rawPrompt: "画一只可爱的柴犬",
      defaultStyle: "blueprint",
      isDrawMode: false,
      isInfographic: false,
    })
  ).toBe("auto");
  expect(
    resolveEffectiveImageStyle({
      rawPrompt: "一只在海边钓鱼的水豚，电影光影",
      defaultStyle: "nyt_data",
      isDrawMode: true,
      isInfographic: false,
    })
  ).toBe("auto");
  expect(
    resolveEffectiveImageStyle({
      rawPrompt: "把核心观点画成信息图",
      defaultStyle: "nyt_data",
      isDrawMode: true,
    })
  ).toBe("nyt_data");
  expect(
    resolveEffectiveImageStyle({
      rawPrompt: "把核心观点画成蓝图风信息图",
      defaultStyle: "apple_bento",
      isInfographic: true,
    })
  ).toBe("blueprint");
  expect(
    resolveEffectiveImageStyle({
      rawPrompt: "任意主题",
      explicitStyle: "risograph",
      defaultStyle: "swiss_editorial",
      isInfographic: true,
    })
  ).toBe("risograph");

  const styled = applyImageStyleToPrompt("解释 Transformer 注意力机制", "nyt_data");
  expect(styled).toContain("NYT Graphics");

  // buildDiagramPromptFromAnswer 应保持风格中立，不硬编码米白底/杂志风冲突词
  const diag = buildDiagramPromptFromAnswer("核心论点：AI 提高效率但也带来负担。", "测试标题");
  expect(diag).toContain("Infographic");
  expect(diag).not.toContain("温润浅米白底色");
  expect(diag).not.toContain("现代编辑杂志风");

  // 旧 sip-image 风格字段兼容解析
  const legacyParsed = parseImageArtifactBlock(
    JSON.stringify({
      id: "legacy-1",
      prompt: "old",
      fileUrl: "file:///tmp/old.png",
      aspectRatio: "3:4",
      style: "whiteboard",
    })
  );
  expect(legacyParsed?.style).toBe("clean_sketchnote");
});

test("sip-image 围栏块可完整序列化并被 splitAiArtifactSegments 解析为 image artifact", () => {
  const md = serializeImageArtifactBlock({
    id: "img-test-1",
    title: "核心概念图解",
    prompt: "画一张 3:4 小红书信息图",
    rawPrompt: "画一张 3:4 小红书信息图",
    revisedPrompt: "Swiss Grid 现代编辑杂志风中文信息图",
    fileUrl: "file:///tmp/sip-img-test.png",
    path: "/tmp/sip-img-test.png",
    aspectRatio: "3:4",
    style: "swiss_editorial",
    provider: "doubao",
    model: "seedream-4.5",
    elapsedMs: 3200,
  });
  const segs = splitAiArtifactSegments(md, false);
  const imgSeg = segs.find((s) => s.kind === "artifact");
  expect(Boolean(imgSeg)).toBe(true);
  if (imgSeg && imgSeg.kind === "artifact") {
    expect(imgSeg.artifact.kind).toBe("image");
    expect(imgSeg.artifact.image?.aspectRatio).toBe("3:4");
    expect(imgSeg.artifact.image?.style).toBe("swiss_editorial");
    expect(imgSeg.artifact.image?.fileUrl).toBe("file:///tmp/sip-img-test.png");
    expect(imgSeg.artifact.image?.rawPrompt).toBe("画一张 3:4 小红书信息图");
  }
});

test("parseSlashMenuQuery 与 filterSlashMenuItems 精准触发并模糊匹配创作模式与快捷指令", () => {
  expect(parseSlashMenuQuery("/")).toBe("");
  expect(parseSlashMenuQuery("/画")).toBe("画");
  expect(parseSlashMenuQuery("/fey")).toBe("fey");
  // 输入空格后关闭菜单进入参数输入态，且句中斜杠不误触
  expect(parseSlashMenuQuery("/画图 一只猫")).toBe(null);
  expect(parseSlashMenuQuery("https://example.com/a")).toBe(null);
  expect(parseSlashMenuQuery("对比 A/B 方案")).toBe(null);

  const all = filterSlashMenuItems("", {
    scope: "article",
    hasVideoMode: true,
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(all[0]?.kind).toBe("mode");
  expect(all.some((i) => i.kind === "mode" && i.slash === "小红书" && i.ratio === "3:4")).toBe(true);
  expect(all.some((i) => i.kind === "prompt" && i.slash === "feynman")).toBe(true);

  const fuzzy = filterSlashMenuItems("fyn", {
    scope: "all",
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(fuzzy.some((i) => i.kind === "prompt" && i.slash === "feynman")).toBe(true);

  const xhs = filterSlashMenuItems("xhs", {
    scope: "all",
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(xhs[0]?.kind).toBe("mode");
  if (xhs[0]?.kind === "mode") {
    expect(xhs[0].ratio).toBe("3:4");
  }
});

test("videoArtifacts 默认采用智能时长(0)并兼容显式时长档位", () => {
  expect(VIDEO_DURATION_PRESETS[0]?.sec).toBe(0);
  expect(readVideoDefaultsFromSettings(null).durationSec).toBe(0);
  expect(readVideoDefaultsFromSettings({ videoDurationSec: 0 }).durationSec).toBe(0);
  expect(readVideoDefaultsFromSettings({ videoDurationSec: 75 }).durationSec).toBe(75);
});

test("行内 WebView 槽位采用最新优先 LRU 淘汰并支持 Mermaid 行内点击放大", () => {
  resetInlineWebViewSlotsForTest();
  expect(MAX_INLINE_WEBVIEWS).toBe(4);

  for (const id of ["s1", "s2", "s3", "s4", "s5", "s6"]) {
    claimInlineWebViewSlot(id);
  }
  expect(isInlineWebViewSlotActive("s1")).toBe(false);
  expect(isInlineWebViewSlotActive("s2")).toBe(false);
  expect(isInlineWebViewSlotActive("s3")).toBe(true);
  expect(isInlineWebViewSlotActive("s4")).toBe(true);
  expect(isInlineWebViewSlotActive("s5")).toBe(true);
  expect(isInlineWebViewSlotActive("s6")).toBe(true);

  // 点击较早图表重新展开行内预览时，应立即抢占槽位并淘汰最久未使用的 s3
  claimInlineWebViewSlot("s1");
  expect(isInlineWebViewSlotActive("s1")).toBe(true);
  expect(isInlineWebViewSlotActive("s3")).toBe(false);
  expect(isInlineWebViewSlotActive("s6")).toBe(true);

  releaseInlineWebViewSlot("s1");
  expect(isInlineWebViewSlotActive("s1")).toBe(false);
  resetInlineWebViewSlotsForTest();

  const segs = splitAiArtifactSegments(
    "```mermaid\nmindmap\n  root((恐龙))\n    蜥臀目\n    鸟臀目\n```",
    false
  );
  const art = segs.find((s) => s.kind === "artifact");
  expect(Boolean(art)).toBe(true);
  if (art && art.kind === "artifact") {
    const inlineHtml = buildArtifactCanvasHtml(
      art.artifact,
      SIP_THEMES[0].light,
      false,
      undefined,
      undefined,
      { mode: "inline" }
    );
    expect(inlineHtml).toContain("INLINE_MODE = true");
    expect(inlineHtml).toContain('postHost({ type: "openFullscreen" })');
    expect(inlineHtml).toContain("window.nsh && window.nsh.postMessage");
  }
});
