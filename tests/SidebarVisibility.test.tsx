/**
 * [INPUT]: sidebarVisibility.ts 纯可见性与回退路由函数，以及 SidebarOrder.tsx 隔离侧栏窗口。
 * [OUTPUT]: 用简中界面核对剪藏入口与筛选标签。验证侧栏模块默认/自动/独立 HN 规则、回退路由与「原地编辑侧栏」勾选隐藏/空组收起/恢复默认流程。
 * [POS]: 侧栏全量插拔与原地编辑模式的回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import type { MediaShow, PersonalFeed, SipSettings } from "../src/types";
import {
  formatClipEpisodeOriginLabel,
  formatObsidianChipLabel,
  formatObsidianTabTooltip,
  isClipsHubChannel,
  isWebClipperFolder,
  looksLikeClipFolder,
  mergeClipStreamItems,
  toEpochSeconds,
} from "../src/utils/clipsHub";
import {
  buildHideModulePatch,
  DEFAULT_SIDEBAR_VISIBILITY_PATCH,
  hasVisibleStudySection,
  hasVisibleTopNav,
  isChannelHiddenBySidebar,
  isSidebarKeyHidden,
  isSidebarModuleVisible,
  makeFolderHiddenKey,
  resolveFallbackChannel,
  toggleCollectionVisibility,
} from "../src/utils/sidebarVisibility";

function makeSettings(patch: Partial<SipSettings> = {}): SipSettings {
  return {
    rssOrigin: "https://rss.qiaomu.ai",
    fontFamily: "LXGW WenKai",
    fontSize: 17,
    lineHeight: 1.85,
    maxWidth: 740,
    showImages: true,
    showHighlights: true,
    showVocab: true,
    showSocial: true,
    showStats: true,
    showXBookmarks: true,
    listDensity: "comfortable",
    showThumbnails: true,
    showSummary: true,
    subtitleMode: "bilingual",
    subtitleOrder: "zh-first",
    mediaLayout: "side",
    subtitleFontSize: 15,
    videoSubtitleOverlay: true,
    sidebarWidth: 240,
    streamWidth: 320,
    mediaPanelWidth: 420,
    inspectorWidth: 330,
    ...patch,
  };
}

test("sidebarVisibility 纯函数正确处理 auto 空集合、showHn 继承与独立覆盖、分区自动收起及回退路由", () => {
  const base = makeSettings();

  // linkImports & localFiles default to "auto": hidden at 0, shown at >0
  expect(isSidebarModuleVisible(base, "linkImports", { linkCount: 0 })).toBe(false);
  expect(isSidebarModuleVisible(base, "linkImports", { linkCount: 2 })).toBe(true);
  expect(isSidebarModuleVisible(base, "localFiles", { localCount: 0 })).toBe(false);
  expect(isSidebarModuleVisible(base, "localFiles", { localCount: 1 })).toBe(true);
  expect(isSidebarModuleVisible(makeSettings({ showLinkImports: "show" }), "linkImports", { linkCount: 0 })).toBe(true);
  expect(isSidebarModuleVisible(makeSettings({ showLinkImports: "hide" }), "linkImports", { linkCount: 5 })).toBe(false);
  expect(toggleCollectionVisibility(base, "linkImports", { linkCount: 0 })).toBe("show");
  expect(toggleCollectionVisibility(base, "linkImports", { linkCount: 2 })).toBe("hide");

  // showHn inherits showSocial when null/undefined, and overrides independently when set
  expect(isSidebarModuleVisible(makeSettings({ showSocial: false, showHn: null }), "hn")).toBe(false);
  expect(isSidebarModuleVisible(makeSettings({ showSocial: false, showHn: true }), "hn")).toBe(true);
  expect(isSidebarModuleVisible(makeSettings({ showSocial: true, showHn: false }), "hn")).toBe(false);

  // Top nav & Study section auto-collapse (3-drawer layout)
  const minimal = makeSettings({
    showAssistant: false,
    showDiscover: false,
    showForYou: false,
    showWalk: false,
    showBookshelf: false,
    showClips: false,
    showSaved: false,
    showHighlights: false,
    showVocab: false,
    showStats: false,
    showAllSubs: false,
    showQiaomuCollection: false,
    sidebarHiddenKeys: [makeFolderHiddenKey("AI"), "show:yt-1"],
  });
  expect(hasVisibleTopNav(minimal)).toBe(false);
  expect(hasVisibleStudySection(minimal)).toBe(false);
  expect(isChannelHiddenBySidebar({ mode: "qiaomu", label: "乔木精选" }, minimal)).toBe(true);
  expect(isChannelHiddenBySidebar({ mode: "obsidian", sourceId: "o1", label: "网页剪藏" }, minimal)).toBe(true);
  expect(isChannelHiddenBySidebar({ mode: "clips", label: "剪藏与导入" }, minimal)).toBe(true);
  expect(isChannelHiddenBySidebar({ mode: "media", collection: "imported", label: "音视频" }, minimal)).toBe(true);
  expect(isChannelHiddenBySidebar({ mode: "media", collection: "link", label: "音视频链接" }, minimal)).toBe(true);
  expect(isSidebarKeyHidden(minimal, "folder:AI")).toBe(true);
  expect(isSidebarKeyHidden(minimal, "show:yt-1")).toBe(true);
  expect(isSidebarKeyHidden(minimal, "show:other")).toBe(false);

  const shows: MediaShow[] = [
    {
      id: "show-yt",
      kind: "youtube",
      title: "Joe Rogan",
      feedUrl: "https://www.youtube.com/feeds/videos.xml?playlist_id=UULFzQUP1qoWDoEbmsQxvdjxgQ",
      updatedAt: 1,
      unplayed: 15,
      newCount: 15,
    },
  ];
  const feeds: PersonalFeed[] = [];
  expect(resolveFallbackChannel(minimal, { shows, feeds })).toEqual({
    mode: "media",
    showId: "show-yt",
    label: "Joe Rogan",
  });
  expect(
    resolveFallbackChannel(makeSettings({ showFeatured: false }), { shows, feeds })
  ).toEqual({
    mode: "all",
    label: "全部订阅",
  });

  // Hide & undo patches
  const { patch, undoPatch } = buildHideModulePatch(base, "knowledge");
  expect(patch).toEqual({ showHighlights: false, showVocab: false, showStats: false });
  expect(undoPatch).toEqual({ showHighlights: true, showVocab: true, showStats: true });
  expect(DEFAULT_SIDEBAR_VISIBILITY_PATCH.showHn).toBeNull();
});

test("clipsHub 纯函数准确识别网页剪藏目录、剪藏文件夹命名与 Tooltip 文案", () => {
  expect(
    isWebClipperFolder(
      { folderPath: "/Users/joe/Documents/Sip Clippings", name: "我的目录", recursive: true },
      ""
    )
  ).toBe(true);
  expect(
    isWebClipperFolder(
      { folderPath: "/Users/joe/Documents/Notes", name: "网页剪藏", recursive: true },
      ""
    )
  ).toBe(true);
  expect(
    isWebClipperFolder(
      { folderPath: "/Users/joe/Vault", name: "Obsidian", recursive: true },
      "/Users/joe/Vault/Clippings/"
    )
  ).toBe(true);
  expect(
    isWebClipperFolder(
      { folderPath: "/Users/joe/Vault/Notes", name: "Notes", recursive: true },
      "/Users/joe/Vault/Clippings"
    )
  ).toBe(false);

  expect(looksLikeClipFolder("我的笔记", "/Users/joe/Obsidian/Clippings")).toBe(true);
  expect(looksLikeClipFolder("本地剪藏", "/Users/joe/Documents/Archive")).toBe(true);
  expect(looksLikeClipFolder("读书笔记", "/Users/joe/Documents/Notes")).toBe(false);

  expect(
    formatObsidianTabTooltip(
      { name: "网页剪藏", folderPath: "/Users/joe/Documents/Sip Clippings", fileCount: 14, unreadCount: 2 },
      true
    )
  ).toBe("Sip 网页剪藏目录 · /Users/joe/Documents/Sip Clippings（共 14 篇，2 未读）");
  expect(
    formatObsidianTabTooltip(
      { name: "读书笔记", folderPath: "/Users/joe/Documents/Notes", fileCount: 8, unreadCount: 0 },
      false
    )
  ).toBe("本地 Markdown 文件夹 · /Users/joe/Documents/Notes（共 8 篇）");

  const sources = [
    { id: "obs:1", name: "本地剪藏", folderPath: "/Users/joe/Documents/rockfish/Clippings", recursive: true },
    { id: "obs:2", name: "网页剪藏", folderPath: "/Users/joe/Documents/Sip Clippings", recursive: true },
  ];
  expect(formatObsidianChipLabel(sources[0], sources, "")).toEqual({
    label: "本地剪藏 (rockfish)",
    isDefaultClipper: false,
  });
  expect(formatObsidianChipLabel(sources[1], sources, "")).toEqual({
    label: "网页剪藏",
    isDefaultClipper: true,
  });

  expect(toEpochSeconds(1797863337488)).toBe(1797863337);
  expect(toEpochSeconds(1797863337)).toBe(1797863337);
  expect(toEpochSeconds(0)).toBe(0);

  const mixed = mergeClipStreamItems(
    [
      {
        id: "a1",
        sourceId: "obs:2",
        sourceName: "网页剪藏",
        origin: "obsidian",
        title: "Article 1",
        summary: "",
        link: "",
        publishedTs: 200,
        isRead: false,
        isBookmarked: false,
        hasRewrite: false,
        hasTranslation: false,
      },
    ],
    [
      {
        id: "e1",
        showId: "single",
        guid: "local:1",
        title: "Local Audio",
        published: 300_000,
        origin: "local",
        progress: 0,
        hasTranscript: false,
        deep: false,
      },
      {
        id: "e2",
        showId: "single",
        guid: "yt:1",
        title: "YT Video",
        published: 100,
        origin: "link",
        platform: "youtube",
        progress: 0,
        hasTranscript: false,
        deep: false,
      },
    ]
  );
  expect(mixed.map((m) => m.key)).toEqual(["ep:e1", "art:a1", "ep:e2"]);
  expect(formatClipEpisodeOriginLabel({ origin: "local", guid: "local:1", platform: undefined, showTitle: undefined })).toBe("本地文件");
  expect(formatClipEpisodeOriginLabel({ origin: "link", guid: "yt:1", platform: "youtube", showTitle: "单集" })).toBe("YouTube");
  expect(isClipsHubChannel({ mode: "clips", label: "剪藏与导入" })).toBe(true);
  expect(isClipsHubChannel({ mode: "media", collection: "imported", label: "音视频" })).toBe(true);
  expect(isClipsHubChannel({ mode: "media", showId: "s1", label: "Podcast" })).toBe(false);
});

test("三抽屉侧栏支持剪藏与导入聚合、原地隐藏单项与分组、空分区收起及恢复默认", async () => {
  using app = await open("./SidebarOrder.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1180, 820);

  await app.waitFor("id:sidebar-all-subs");
  await app.waitFor("id:sidebar-more-btn");
  await app.waitFor("id:sidebar-discover-btn");
  await app.waitFor("id:sidebar-bookshelf-btn");
  await app.waitFor("id:sidebar-clips-btn");
  await app.waitFor("id:sidebar-saved-btn");
  await app.waitFor("id:sidebar-knowledge-btn");
  await app.waitFor("id:sidebar-folder-0");

  // Duplicate top「精选栏目」entry removed (unified into 乔木精选)
  expect(app.shows("id:sidebar-featured-btn")).toBe(false);

  // Clicking「剪藏与导入」opens unified 3-tab segmented hub (全部 / 文章 / 音视频)
  await app.press("id:sidebar-clips-btn");
  await app.waitFor("id:clips-hub-tabs");
  await app.waitFor("id:stream-header-title");
  expect(app.shows("text:剪藏与导入")).toBe(true);
  await app.waitFor("id:clips-tab-all");
  await app.waitFor("id:clips-tab-articles");
  await app.waitFor("id:clips-tab-media");
  expect(app.shows("text:全部")).toBe(true);
  expect(app.shows("text:文章")).toBe(true);
  expect(app.shows("text:音视频")).toBe(true);

  // Enter in-place edit mode via global bottom-bar「编辑侧栏」button
  await app.waitFor("id:sidebar-edit-btn");
  await app.press("id:sidebar-edit-btn");
  await app.waitFor("id:sidebar-edit-done-btn");
  await app.waitFor("id:sidebar-edit-summary");
  await app.waitFor("id:sidebar-edit-discover");
  await app.waitFor("id:sidebar-edit-clips");
  await app.waitFor("id:sidebar-edit-qiaomu-collection");
  await app.waitFor("id:sidebar-edit-folder-0");

  // Single exit button in top header, no duplicate bottom「完成」
  expect(app.count("text:完成")).toBe(1);

  // While editing, subscription header actions (+ / ···) stay hidden for a calm checklist
  expect(app.shows("id:sidebar-add-btn")).toBe(false);
  expect(app.shows("id:sidebar-more-btn")).toBe(false);

  // Uncheck top items, all 4 study entries, qiaomu collection, and first custom folder
  await app.press("id:sidebar-edit-for-you");
  await app.press("id:sidebar-edit-walk");
  await app.press("id:sidebar-edit-discover");
  await app.press("id:sidebar-edit-bookshelf");
  await app.press("id:sidebar-edit-clips");
  await app.press("id:sidebar-edit-saved");
  await app.press("id:sidebar-edit-knowledge");
  await app.press("id:sidebar-edit-qiaomu-collection");
  await app.press("id:sidebar-edit-folder-0");
  await app.press("id:sidebar-edit-done-btn");

  await app.waitFor("id:sidebar-all-subs");
  await app.waitFor("id:sidebar-add-btn");
  await app.waitFor("id:sidebar-more-btn");
  expect(app.shows("id:sidebar-for-you-btn")).toBe(false);
  expect(app.shows("id:sidebar-walk-btn")).toBe(false);
  expect(app.shows("id:sidebar-discover-btn")).toBe(false);
  expect(app.shows("id:sidebar-bookshelf-btn")).toBe(false);
  expect(app.shows("id:sidebar-clips-btn")).toBe(false);
  expect(app.shows("id:sidebar-saved-btn")).toBe(false);
  expect(app.shows("id:sidebar-knowledge-btn")).toBe(false);
  expect(app.shows("id:sidebar-qiaomu-collection")).toBe(false);
  expect(app.shows("text:书房")).toBe(false);
  expect(app.shows("text:AI 与技术")).toBe(false);

  // Re-enter edit mode via global bottom-bar button and reset to defaults (restores hidden folder too!)
  await app.press("id:sidebar-edit-btn");
  await app.waitFor("id:sidebar-edit-reset-btn");
  await app.press("id:sidebar-edit-reset-btn");
  await app.press("id:sidebar-edit-done-btn");

  await app.waitFor("id:sidebar-discover-btn");
  await app.waitFor("id:sidebar-bookshelf-btn");
  await app.waitFor("id:sidebar-clips-btn");
  await app.waitFor("id:sidebar-saved-btn");
  await app.waitFor("id:sidebar-knowledge-btn");
  await app.waitFor("id:sidebar-qiaomu-collection");
  await app.waitFor("text:AI 与技术");
});
