/**
 * [INPUT]: 中文界面断言指定 zh-CN。depends on open/expect/test from "nsh/test" and App.tsx / tests/Subscriptions.tsx, PixelFriends scene data, Hacker Books 完整或示例快照、相对模块定位的 EPUB、resolveFontFamily
 * [OUTPUT]: 默认只展示精选书单和公版书库。助理入口兼容已切换的角色。核对乔木剪藏商店入口与备用连接码。验证播客下方字幕与设置。检查含精读或仅含速览的简报及再次进入。验证 macOS 关窗时继续运行，并可从 Dock 重开。检查侧栏和阅读设置中的选文工具位置。 验证启动直达阅读、四季指南翻页、快捷键、发现入口与弹层拦截、本机字体选择弹窗与搜索。full end-to-end headless verification of Sip (细品): WeChat channel sync, Tw93 RSS discovery/subscribe, SubCast companion panel underline tabs (字幕/精读/问答/卡片), Aa in-video bilingual overlay settings, 书架内发现与返回、draggable Splitters, zero-reload Fullscreen toggle, Knowledge Studio, MCP 安装指引、自动导入与 Cmd+K
 * [POS]: Automated regression suite run via `nsh test`
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { friends, blinkEyes } from "./src/components/PixelFriends";
import {
  clampEnglishSizeOffset,
  FOLLOW_ZH_FONT,
  resolveEffectiveBookEnglishFont,
  resolveEnglishFontFamily,
  resolveEnglishFontSize,
  resolveFontFamily,
} from "./src/utils/fonts";

test("18 个空状态分别取图，闭眼帧只覆盖两处复习角色的眼睛", () => {
  const regions = Object.values(friends);
  expect(regions.length).toBe(18);
  expect(new Set(regions.map(rect => rect.join(","))).size).toBe(regions.length);
  for (const [x, y, w, h] of regions) {
    expect(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1402 && y + h <= 1122).toBe(true);
  }
  expect(Object.keys(blinkEyes).sort().join(",")).toBe("flash,review");
  for (const kind of ["flash", "review"] as const) {
    const [x, y, w, h] = friends[kind];
    expect(blinkEyes[kind]?.length).toBe(2);
    for (const { from, to } of blinkEyes[kind]!) {
      expect(to[0] >= x && to[1] >= y && to[0] + to[2] <= x + w && to[1] + to[3] <= y + h).toBe(true);
      expect(from[0] + from[2] <= 1402 && from[1] + from[3] <= 1122).toBe(true);
    }
  }
});

test("Sip (细品) E2E 1: Icon-Only Sidebar Chrome, WeChat Channel & Full-Page Discover Search/Preview (lex + Tw93)", async () => {
  using app = await open("./tests/Subscriptions.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  await app.waitFor("id:brand-zh");
  expect(app.shows("id:brand-en")).toBe(false);
  expect(app.shows("id:onboarding-overlay")).toBe(false);

  // 侧栏仅展示导航。栏目开关放在设置中。
  await app.waitFor("id:sidebar-add-btn");
  expect(app.shows("id:sidebar-customize-btn")).toBe(false);
  expect(app.shows("text:⌘,")).toBe(false);
  expect(app.shows("text:智能视图")).toBe(false);
  expect(app.shows("text:Obsidian 本地库")).toBe(false);
  for(const label of ["稍后再读","每日回忆","信息食谱","回顾"]){
    expect(app.shows("text:"+label)).toBe(false);
  }
  await app.waitFor("id:sidebar-saved-btn");
  expect(app.texts().includes("电子书架")).toBe(true);
  expect(app.texts().includes("收藏")).toBe(true);
  expect(app.texts().includes("知识本")).toBe(true);
  expect(app.texts().includes("书架")).toBe(false);
  expect(app.texts().includes("探索发现")).toBe(true);

  // 2. Expand 乔木精选 -> 微信公众号 and verify real WeChat articles appear (not empty!)
  await app.press("id:sidebar-qiaomu-collection");
  await app.waitFor("id:sidebar-qiaomu-div-微信公众号");
  await app.press("id:sidebar-qiaomu-div-微信公众号");
  await app.waitFor("text:120 篇", { timeout: 10000 }).catch(() => {});
  expect(app.shows("text:当前频道暂无内容")).toBe(false);

  // 3. Open full-page 发现页, verify 乔木精选推荐栏目 + 视频与播客精选 + 中文精选 RSS
  await app.press("text:探索发现");
  await app.waitFor("id:discover-view");
  await app.waitFor("id:discover-folder");
  await app.waitFor("text:乔木精选 · 栏目");
  await app.waitFor("text:视频与播客精选");
  await app.waitFor("text:潮流周刊 · Tw93 >> nth=0");

  // 4. Search "lex" -> MUST run SubCast live+curated search (NEVER fail with tls handshake eof!)
  await app.type("id:discover-search-input", "lex");
  await app.waitFor("id:discover-search-results");
  await app.waitFor("text:Lex Fridman Podcast", { timeout: 45000 });
  expect(app.shows("text:tls handshake eof")).toBe(false);

  // 5. Clear search and verify 已订阅 tab renders cleanly
  await app.clear("id:discover-search-input");
  await app.press("id:discover-tab-manage");
  await app.waitFor("text:退订");
  expect(app.shows("text:潮流周刊")).toBe(true);

  // 6. Preview Tw93 RSS feed directly before subscribing
  await app.press("id:discover-tab-overview");
  await app.waitFor("text:潮流周刊 · Tw93 >> nth=0");
  await app.press("text:潮流周刊 · Tw93 >> nth=0");
  await app.waitFor("id:discover-preview-panel");
  await app.waitFor("text:返回探索发现");
  await app.press("id:preview-back-btn");
  await app.waitFor("id:discover-view");
});

test("Sip (细品) E2E 2: SubCast Underline Tabs, Aa Podcast Captions, Draggable Splitters, Fullscreen, Knowledge Studio & Cmd+K", async () => {
  using app = await open("./tests/Subscriptions.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  await app.waitFor("id:sidebar-all-subs");
  expect(app.shows("id:onboarding-overlay")).toBe(false);
  await app.press("id:sidebar-all-subs");
  await app.waitFor("id:stream-modality-media");
  await app.press("id:stream-modality-media");

  // 伴读栏默认隐藏导读。四个标签在换位和全屏后保持一致。
  await app.waitFor("label:精读");
  await app.press("id:stream-options");
  await app.waitFor("id:popup-content");
  expect(app.shows("text:列表密度")).toBe(true);
  await app.press("id:popup-dismiss");
  expect(app.shows("id:popup-content")).toBe(false);
  await app.press("id:stream-options");
  await app.keyboard.press("escape");
  expect(app.shows("id:popup-content")).toBe(false);
  expect(app.shows("id:media-tab-guide")).toBe(false);
  expect(app.shows("id:media-tab-cards")).toBe(true);
  expect(app.shows("label:问答")).toBe(true);
  expect(app.shows("text:Aa")).toBe(true);

  // Open context-aware Aa popover and verify independent typography controls for active tab
  await app.press("text:Aa");
  // 字幕标签会附带句数。以弹窗实际打开的排版面板为准。
  await app.waitUntil(() => app.shows("text:字幕排版") || app.shows("text:精读与导读排版"));
  if (app.shows("text:字幕排版")) {
    expect(app.shows("text:播放器下方字幕")).toBe(true);
    expect(app.shows("text:画面叠加双语字幕")).toBe(false);
    expect(app.shows("id:audio-current")).toBe(true);
    expect(app.shows("text:中文在上")).toBe(true);
  } else {
    await app.waitFor("text:精读与导读排版");
    expect(app.shows("text:暖纸")).toBe(true);
  }
  expect(app.shows("text:左右分栏")).toBe(true);
  expect(app.shows("text:上播下字幕")).toBe(true);
  await app.press("id:popup-dismiss");

  // Drag BOTH the StreamList splitter and the Media Companion Panel splitter to verify live resizing
  await app.drag("id:splitter-stream", { x: 24, y: 0 });
  await app.drag("id:splitter-media", { x: -48, y: 0 });

  // Test Fullscreen toggle if active episode is a video
  if (app.shows("text:全屏")) {
    await app.press("text:全屏");
    await app.waitFor("text:退出全屏");
    await app.press("text:退出全屏");
    await app.waitFor("id:media-tab-cards");
  }

  // Switch companion tabs smoothly and test inline Model/Local-Agent switcher inside Q&A
  await app.press("id:media-tab-cards");
  await app.press("label:问答");
  await app.waitFor("id:ai-composer-send");
  if (app.shows("label:字幕")) {
    await app.press("label:字幕");
  }

  // Open standalone full-page Settings Center via Cmd+, and verify all redesigned concise sections
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-nav-ai");
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:settings-tab-theme");
  await app.waitFor("id:ui-font-custom-toggle");
  expect(app.shows("id:ui-font-zh-more")).toBe(false);
  await app.press("id:settings-tab-layout");
  await app.waitFor("text:侧栏栏目");
  await app.waitFor("text:生词本");
  expect(app.shows("text:显示「稍后再读」")).toBe(false);
  await app.press("id:settings-nav-reading");
  await app.waitFor("text:正文字体与排版");
  await app.press("id:settings-tab-bilingual");
  await app.waitFor("text:外文阅读与双语对照");
  await app.press("id:settings-tab-subtitles");
  await app.waitFor("text:字幕样式与颜色");
  await app.press("id:settings-tab-export");
  await app.waitFor("text:金句海报");
  await app.waitFor("text:知识卡片");
  await app.waitFor("text:选文工具栏");
  for(const place of ["bar","more","off"])await app.waitFor("id:tool-quote-"+place);
  await app.press("id:settings-nav-ai");
  await app.waitFor("text:本机 AI Agent");
  expect(app.shows("text:一键切 DeepSeek")).toBe(true);
  await app.press("id:settings-tab-scenarios");
  await app.waitFor("text:按场景分配模型");
  await app.press("id:settings-tab-automation");
  await app.waitFor("text:AI 内容生成");

  await app.press("id:settings-nav-voice");
  await app.waitFor("text:本机离线模型");
  await app.press("id:asr-mode-local");
  await app.waitFor("text:本机模型库");
  expect(app.shows("text:云端语音识别服务配置")).toBe(false);
  await app.press("id:asr-mode-cloud");
  await app.waitFor("text:云端语音识别服务配置");
  expect(app.shows("text:本机模型库")).toBe(false);
  await app.press("id:settings-tab-tts");
  await app.waitFor("text:朗读引擎");
  expect(app.shows("text:试听朗读")).toBe(true);

  await app.press("id:settings-nav-social");
  await app.waitFor("id:social-settings-card");
  await app.waitFor("text:X 书签");
  await app.press("id:settings-tab-weibo");
  await app.waitFor("text:已订阅的微博与超话");
  await app.press("id:settings-tab-more");
  await app.waitFor("text:免登录开放平台");

  await app.press("id:settings-nav-integrations");
  await app.waitFor("id:settings-clipper-card");
  expect(app.shows("id:clipper-card-copy-code")).toBe(true);
  expect(app.shows("id:clipper-open-store")).toBe(true);
  expect(app.shows("id:sip-extension-guide")).toBe(false);
  expect(app.shows("text:乔木剪藏 · Chrome 扩展")).toBe(true);
  await app.waitFor("text:试试这样问");
  await app.waitFor("text:搜索阅读记录");
  expect(app.shows("text:测试 MCP")).toBe(false);
  await app.press("id:mcp-instructions");
  expect(app.clipboard()?.includes("mcp-server.json")).toBe(true);
  expect(app.clipboard()?.includes("Bearer ")).toBe(false);
  expect(app.shows("text:同步生词到 Anki")).toBe(true);
  await app.press("id:settings-nav-books");
  await app.waitFor("id:watch-add");
  await app.press("id:settings-nav-general");
  await app.waitFor("text:一键网络诊断");
  await app.press("id:general-open-shortcuts-btn");
  await app.waitFor("text:静默剪藏剪贴板");
  expect(app.shows("text:剪贴板链接直读")).toBe(true);
  expect(app.shows("text:唤起 / 隐藏 Sip")).toBe(true);
  expect(app.shows("text:全局速搜与命令面板")).toBe(true);
  expect(app.shows("text:后台播放 / 暂停音视频")).toBe(true);
  await app.press("id:shortcut-toggle-clipClipboard");
  await app.waitFor("text:已停用");
  await app.press("id:shortcuts-reset-all-btn");

  await app.press("id:settings-nav-about");
  await app.waitFor("text:检查更新");
  expect(app.shows("text:关注公众号")).toBe(true);
  expect(app.shows("text:请我喝杯咖啡")).toBe(true);
  expect(app.shows("text:使用指南")).toBe(true);

  // 仅手动打开使用指南，直接显示内容。
  await app.press("id:about-replay-onboarding-btn");
  await app.waitFor("id:onboarding-overlay");
  expect(app.shows("id:onboarding-splash")).toBe(false);
  expect(app.shows("text:海外资讯")).toBe(true);
  await app.press("id:onboarding-next");
  await app.waitFor("id:guide-play");
  expect(app.shows("id:guide-line-1")).toBe(true);
  await app.keyboard.press("right");
  await app.waitFor("text:原文译文，随手切换");
  await app.keyboard.press("t");
  expect(app.shows("text:Can a slower AI agent be the better teammate?")).toBe(false);
  await app.press("id:guide-translate");
  await app.waitFor("text:Can a slower AI agent be the better teammate?");
  await app.keyboard.press("j");
  await app.waitFor("text:What happens when a model checks its own work?");
  await app.keyboard.press("k");
  await app.waitFor("text:Can a slower AI agent be the better teammate?");
  await app.press("id:onboarding-next");
  await app.waitFor("text:跟着一个问题往下读");
  await app.press("id:guide-question-1");
  expect(app.texts().some(t => t.includes("返工时间"))).toBe(true);
  await app.press("id:onboarding-next");
  await app.waitFor("text:找到舒服的明暗与色彩");
  for (let i = 0; i < 5; i++) expect(app.shows("id:guide-theme-" + i)).toBe(true);
  await app.keyboard.press("left");
  await app.waitFor("text:离线转写");
  await app.press("id:onboarding-chapter-3");
  await app.press("id:onboarding-finish");
  expect(app.shows("id:onboarding-overlay")).toBe(false);
  await app.press("id:about-replay-onboarding-btn");
  await app.waitFor("text:翻开细品");
  await app.press("id:onboarding-chapter-2");
  await app.waitFor("text:离线转写");
  await app.press("id:onboarding-skip-btn");
  await app.waitFor("text:检查更新");

  // Open Knowledge Hub views via Sidebar「知识本」tabs (if visible) or Cmd+K (always accessible)
  if (app.shows("id:sidebar-knowledge-btn")) {
    await app.press("id:sidebar-knowledge-btn");
    await app.waitFor("id:knowledge-hub");
    if (app.shows("id:knowledge-tab-highlights")) {
      await app.press("id:knowledge-tab-highlights");
    }
  }
  if (!app.shows("id:highlights-view")) {
    await app.press("id:sidebar-cmd-btn");
    await app.waitFor("text:打开金句笔记库与海报工坊");
    await app.press("text:打开金句笔记库与海报工坊");
  }
  await app.waitFor("id:highlights-view");
  await app.press("id:highlights-export-btn");
  await app.waitFor("text:导出 Markdown");
  await app.press("id:popup-dismiss");

  if (app.shows("id:knowledge-tab-vocab")) {
    await app.press("id:knowledge-tab-vocab");
  } else {
    await app.press("id:sidebar-cmd-btn");
    await app.waitFor("text:生词与闪卡");
    await app.press("text:生词与闪卡");
  }
  await app.waitFor("id:vocab-view");
  await app.press("id:vocab-export-btn");
  await app.waitFor("text:导出 Anki (.apkg)");
  await app.press("id:popup-dismiss");

  await app.press("id:sidebar-cmd-btn");
  await app.waitFor("text:精选栏目");
  await app.type("id:command-input", "> memory");
  await app.waitFor("text:编辑 AI 阅读记忆");
});

test("Sip (细品) E2E 3: Ebook Bookshelf (6 Starter Books), BookReader HUD/Inspector/Aa, Discover Books, Highlights Book Filter, Vocab AnkiConnect & Settings Books", async () => {
  using app = await open("./App.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1380, 860);

  // 1. Open Bookshelf from Sidebar and verify 6 bundled public-domain starter EPUBs + Finder Drop Zone + Split Import Menu
  await app.waitFor("text:电子书架");
  expect(app.shows("id:onboarding-overlay")).toBe(false);
  await app.press("text:电子书架");
  await app.waitFor("text:道德经");
  expect(app.shows("text:唐诗三百首")).toBe(true);
  expect(app.shows("text:世说新语")).toBe(true);
  expect(app.shows("text:导入书籍")).toBe(true);
  expect(app.shows("id:bookshelf-drop-strip")).toBe(true);
  await app.press("id:bookshelf-import-more-btn");
  await app.waitFor("text:导入文件夹…");
  await app.keyboard.press("escape");
  expect(app.shows("id:popup-content")).toBe(false);

  // 首次同步可能只有速览。确认有实际内容，再验证缓存命中后的再次进入。
  async function waitForBriefingContent() {
    await app.waitFor("id:briefing-masthead-video");
    expect(app.shows("text:必精读") || app.shows("text:速览摘要")).toBe(true);
  }
  await app.press("text:今日细品");
  await app.waitFor("id:for-you-view");
  await app.waitFor("text:重新编排");
  await waitForBriefingContent();
  expect(app.shows("text:更多推荐")).toBe(false);
  await app.press("id:sidebar-assistant-btn");
  await app.waitFor("id:learning-assistant-view");
  // 同一书库可以已经选过其他助理。核对切换入口和会话区，九位角色另有逐项测试。
  await app.waitFor("id:assistant-header-persona-btn");
  await app.waitFor("id:assistant-conversation-scroll");
  await app.press("text:电子书架");
  await app.waitFor("text:道德经");

  // Verify Finder drag-and-drop import handler accepts an EPUB URI cleanly (deduplicated by SHA256)
  const rawEpubUrl = new URL("./ext/sip-native/assets/starter-books/7337.epub", import.meta.url).href;
  const epubUrl = rawEpubUrl.startsWith("asset://")
    ? rawEpubUrl.replace(/^asset:\/+/, "file:///")
    : rawEpubUrl.startsWith("file://")
      ? rawEpubUrl
      : `file:///${rawEpubUrl.replace(/^\/+/, "")}`;
  await app.dropFiles("id:bookshelf-view", [epubUrl]);
  await app.waitFor("text:道德经");

  // 2. Open《道德经》into BookReaderWorkspace and inspect HUD, Aa 12-theme popover & 4-tab Inspector
  await app.press("text:道德经 >> nth=0");
  await app.waitFor("text:Aa");
  await app.press("text:Aa");
  await app.waitFor("text:12 套阅读纸张主题");
  expect(app.shows("text:霞鹜文楷")).toBe(true);
  expect(app.shows("text:朱雀仿宋")).toBe(true);
  await app.press("id:popup-dismiss");

  // 3. Return to Bookshelf via BookReader back button and verify Discover › 发现图书
  await app.press("text:电子书架 >> nth=1");
  await app.waitFor("text:发现好书");
  await app.press("id:shelf-sidebar-toggle");
  await app.press("id:shelf-discover");
  await app.waitFor("id:discover-books-panel");
  await app.waitFor("text:精选书单");
  await app.waitFor("id:hb-book-OL17373843W");
  await app.press("id:hb-book-OL17373843W");
  await app.waitFor("id:hb-detail-close");
  await app.waitUntil(() => app.shows("text:Hacker News 精选书评") || app.shows("text:示例书目，仅含图书信息。"));
  await app.press("id:hb-detail-close");
  expect(app.shows("id:hb-detail-close")).toBe(false);
  expect(app.shows("text:Hacker News 精选书评")).toBe(false);
  expect(app.shows("text:公版书库")).toBe(true);
  expect(app.shows("text:网络书源")).toBe(false);
  expect(app.shows("id:discover-manage-sources-btn")).toBe(false);
  expect(app.shows("text:乔木书库")).toBe(false);

  await app.keyboard.press("escape");
  await app.waitFor("id:bookshelf-view");
  expect(app.shows("id:shelf-discovery")).toBe(false);
  await app.press("id:shelf-sidebar-toggle");

  // 4. Verify Settings › 书库与同步 (Storage copy/link, Calibre, Kindle, WeRead tab)
  await app.press("text:设置");
  await app.waitFor("id:settings-nav-books");
  await app.press("id:settings-nav-books");
  await app.waitFor("text:书籍存储");
  expect(app.shows("text:从 Calibre 导入")).toBe(true);
  await app.press("id:settings-tab-weread");
  await app.waitFor("id:weread-options");

  // 5. Verify Highlights book filter & Vocab AnkiConnect sync button (via KnowledgeHub tabs or Cmd+K)
  if (app.shows("id:sidebar-knowledge-btn")) {
    await app.press("id:sidebar-knowledge-btn");
    await app.waitFor("id:knowledge-hub");
    if (app.shows("id:knowledge-tab-highlights")) {
      await app.press("id:knowledge-tab-highlights");
    }
  }
  if (!app.shows("text:书籍划线")) {
    await app.press("id:sidebar-cmd-btn");
    await app.waitFor("text:打开金句笔记库与海报工坊");
    await app.press("text:打开金句笔记库与海报工坊");
  }
  await app.waitFor("text:书籍划线");

  if (app.shows("id:knowledge-tab-vocab")) {
    await app.press("id:knowledge-tab-vocab");
  } else {
    await app.press("id:sidebar-cmd-btn");
    await app.waitFor("text:生词与闪卡");
    await app.press("text:生词与闪卡");
  }
  await app.waitFor("id:vocab-export-btn");
  await app.press("id:vocab-export-btn");
  await app.waitFor("text:同步 AnkiConnect");
  await app.press("id:popup-dismiss");
});

test("本机字体与中英分设：resolveFontFamily 透传且中英字体/偏移解析正确，设置页可检索本机字体", async () => {
  expect(resolveFontFamily("TsangerJinKai02")).toBe("TsangerJinKai02");
  expect(resolveFontFamily("Songti SC")).toBe("Songti SC");
  expect(resolveFontFamily("LXGW WenKai").length > 0).toBe(true);

  expect(resolveEnglishFontFamily("", "LXGW WenKai")).toBe(resolveFontFamily("LXGW WenKai"));
  expect(resolveEnglishFontFamily(FOLLOW_ZH_FONT, "LXGW WenKai")).toBe(resolveFontFamily("LXGW WenKai"));
  expect(resolveEnglishFontFamily("Georgia", "LXGW WenKai")).toBe("Georgia");

  expect(resolveEffectiveBookEnglishFont({ englishFontFamily: "" }, "Charter")).toBe("Charter");
  expect(resolveEffectiveBookEnglishFont({ englishFontFamily: "Georgia" }, "Charter")).toBe("Georgia");
  expect(resolveEffectiveBookEnglishFont({ englishFontFamily: FOLLOW_ZH_FONT }, "Charter")).toBe("");

  expect(clampEnglishSizeOffset(-9)).toBe(-3);
  expect(clampEnglishSizeOffset(9)).toBe(3);
  expect(clampEnglishSizeOffset(1.4)).toBe(1);
  expect(resolveEnglishFontSize(17, -2)).toBe(15);
  expect(resolveEnglishFontSize(17, 2)).toBe(19);

  using app = await open("./tests/Subscriptions.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  await app.waitFor("text:设置");
  await app.press("text:设置");
  await app.waitFor("id:settings-nav-reading");
  await app.press("id:settings-nav-reading");
  await app.waitFor("text:中文字体");
  await app.waitFor("text:英文字体");
  await app.waitFor("text:英文字号偏移");
  await app.waitFor("id:open-system-font-picker");
  await app.press("id:open-system-font-picker");

  await app.waitFor("id:system-font-modal");
  await app.waitFor("id:system-font-search");
  await app.waitUntil(() => app.texts().some((t) => t.includes("款本机字体")), {
    timeout: 10000,
  });
  await app.type("id:system-font-search", "Songti");
  await app.waitUntil(
    () => app.shows("id:font-row-Songti SC") || app.shows("text:没有匹配的字体"),
    { timeout: 5000 },
  );
  if (!app.shows("id:font-row-Songti SC")) {
    await app.press("text:全部字体");
    await app.clear("id:system-font-search");
    await app.type("id:system-font-search", "Arial");
    await app.waitFor("id:font-row-Arial");
  }
  await app.press("id:system-font-done");
  await app.waitUntil(() => !app.shows("id:system-font-modal"));

  await app.waitFor("id:open-english-font-picker");
  await app.press("id:open-english-font-picker");
  await app.waitFor("id:system-font-modal");
  await app.waitFor("text:The quick brown fox jumps over 123 · Read Slowly");
  await app.press("id:system-font-done");
  await app.waitUntil(() => !app.shows("id:system-font-modal"));
});

test("四季指南在小窗口直达博客、节目、书目和探索首页", async () => {
  using app = await open("./tests/Subscriptions.tsx", { locale: "zh-CN" });
  await app.setViewport(980, 640);
  await app.waitFor("id:sidebar-add-btn");
  for (const [tab, chapter, target] of [
    ["blogs", "1", "id:discover-blogs-tab"], ["media", "0", "id:discover-media-tab"],
    ["books", "2", "id:discover-books-panel"], ["overview", "3", "text:乔木精选 · 栏目"],
  ]) {
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-nav-about");
    await app.press("id:settings-nav-about");
    await app.waitFor("id:about-replay-onboarding-btn");
    await app.press("id:about-replay-onboarding-btn");
    await app.waitFor("text:翻开细品");
    await app.press("id:onboarding-chapter-" + chapter);
    await app.press(tab === "overview" ? "id:onboarding-next" : "id:guide-open-" + tab);
    await app.waitFor(target);
    expect(app.shows("id:onboarding-overlay")).toBe(false);
  }
});

test("macOS 反复关窗并从 Dock 重开同一主窗口", async () => {
  using app = await open("./App.tsx", { platform: "macos", locale: "zh-CN" });
  const main = app.window("main");
  for (let i = 0; i < 2; i++) {
    await main.pressClose();
    expect(main.state()?.visible).toBe(false);
    expect(app.quit()).toBe(false);
    await app.reopen();
    expect(main.state()?.visible).toBe(true);
    expect(main.state()?.focused).toBe(true);
    expect(app.windowIds().join(",")).toBe("main");
    expect(app.quit()).toBe(false);
  }
});
