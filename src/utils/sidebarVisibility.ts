/**
 * [INPUT]: depends on types (ChannelSelection, MediaShow, PersonalFeed, SidebarCollectionVisibility, SipSettings)
 * [OUTPUT]: exports SidebarModuleId, SidebarVisibilityCounts, ALL_SIDEBAR_MODULES, SIDEBAR_MODULE_LABELS, DEFAULT_SIDEBAR_VISIBILITY_PATCH, isSidebarModuleVisible, isSidebarKeyHidden, makeFolderHiddenKey, countVisibleSidebarModules, hasVisibleTopNav, hasVisibleStudySection, isChannelHiddenBySidebar, resolveFallbackChannel, buildHideModulePatch, toggleCollectionVisibility
 * [POS]: Pure sidebar module visibility rules, fallback routing, and in-place edit helpers shared by Sidebar, SidebarSubscriptions, appStore, and tests
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type {
  ChannelSelection,
  MediaShow,
  PersonalFeed,
  SidebarCollectionVisibility,
  SipSettings,
} from "../types";

export type SidebarModuleId =
  | "discover"
  | "forYou"
  | "assistant"
  | "walk"
  | "featured"
  | "bookshelf"
  | "clips"
  | "saved"
  | "xBookmarks"
  | "knowledge"
  | "highlights"
  | "vocab"
  | "stats"
  | "allSubs"
  | "linkImports"
  | "localFiles"
  | "qiaomuCollection"
  | "hn"
  | "social";

export interface SidebarVisibilityCounts {
  linkCount?: number;
  localCount?: number;
}

export const ALL_SIDEBAR_MODULES: readonly SidebarModuleId[] = [
  "assistant",
  "forYou",
  "allSubs",
  "discover",
  "bookshelf",
  "clips",
  "saved",
  "xBookmarks",
  "knowledge",
  "highlights",
  "vocab",
  "stats",
  "walk",
  "qiaomuCollection",
  "hn",
  "social",
];

export const SIDEBAR_MODULE_LABELS: Record<SidebarModuleId, string> = {
  discover: "探索发现",
  forYou: "今日细品",
  assistant: "学习助理",
  walk: "随机漫步",
  featured: "精选栏目",
  bookshelf: "电子书架",
  clips: "剪藏与导入",
  saved: "收藏",
  xBookmarks: "X 书签",
  knowledge: "知识本",
  highlights: "笔记",
  vocab: "生词本",
  stats: "学习统计",
  allSubs: "全部订阅",
  linkImports: "音视频链接",
  localFiles: "本地音视频",
  qiaomuCollection: "乔木精选",
  hn: "Hacker News",
  social: "社交动态",
};

export const DEFAULT_SIDEBAR_VISIBILITY_PATCH: Partial<SipSettings> = {
  showDiscover: true,
  showForYou: true,
  showAssistant: true,
  showWalk: true,
  showFeatured: true,
  showBookshelf: true,
  showClips: true,
  showSaved: true,
  showXBookmarks: true,
  showHighlights: true,
  showVocab: true,
  showStats: true,
  showAllSubs: true,
  showLinkImports: "auto",
  showLocalFiles: "auto",
  showQiaomuCollection: true,
  showHn: null,
  showSocial: true,
  sidebarHiddenKeys: [],
};

export function makeFolderHiddenKey(name: string): string {
  return `folder:${name}`;
}

export function isSidebarKeyHidden(s: SipSettings, key: string): boolean {
  return (s.sidebarHiddenKeys ?? []).includes(key);
}

function resolveCollectionMode(
  raw: SidebarCollectionVisibility | undefined | null
): SidebarCollectionVisibility {
  if (raw === "show" || raw === "hide" || raw === "auto") return raw;
  return "auto";
}

/**
 * Computes whether a built-in sidebar entry should be displayed in normal mode.
 */
export function isSidebarModuleVisible(
  s: SipSettings,
  id: SidebarModuleId,
  counts?: SidebarVisibilityCounts
): boolean {
  switch (id) {
    case "discover":
      return s.showDiscover !== false;
    case "forYou":
      return s.showForYou !== false;
    case "assistant":
      return s.showAssistant !== false;
    case "walk":
      return s.showWalk !== false;
    case "featured":
      return s.showFeatured !== false;
    case "bookshelf":
      return s.showBookshelf !== false;
    case "clips":
      return s.showClips !== false;
    case "saved":
      return s.showSaved !== false;
    case "xBookmarks":
      return s.showXBookmarks !== false;
    case "highlights":
      return Boolean(s.showHighlights);
    case "vocab":
      return Boolean(s.showVocab);
    case "stats":
      return s.showStats !== false;
    case "knowledge":
      return Boolean(s.showHighlights || s.showVocab || s.showStats !== false);
    case "allSubs":
      return s.showAllSubs !== false;
    case "linkImports": {
      const mode = resolveCollectionMode(s.showLinkImports);
      if (mode === "show") return true;
      if (mode === "hide") return false;
      return (counts?.linkCount ?? 0) > 0;
    }
    case "localFiles": {
      const mode = resolveCollectionMode(s.showLocalFiles);
      if (mode === "show") return true;
      if (mode === "hide") return false;
      return (counts?.localCount ?? 0) > 0;
    }
    case "qiaomuCollection":
      return s.showQiaomuCollection !== false;
    case "hn":
      return s.showHn !== undefined && s.showHn !== null
        ? s.showHn
        : s.showSocial !== false;
    case "social":
      return s.showSocial !== false;
  }
}

export function countVisibleSidebarModules(
  s: SipSettings,
  counts?: SidebarVisibilityCounts
): { visible: number; total: number } {
  let visible = 0;
  for (const id of ALL_SIDEBAR_MODULES) {
    if (id === "xBookmarks") {
      if (isSidebarModuleVisible(s, "saved") && isSidebarModuleVisible(s, "xBookmarks")) {
        visible += 1;
      }
      continue;
    }
    if (isSidebarModuleVisible(s, id, counts)) {
      visible += 1;
    }
  }
  return { visible, total: ALL_SIDEBAR_MODULES.length };
}

export function hasVisibleTopNav(s: SipSettings): boolean {
  return (
    isSidebarModuleVisible(s, "assistant") ||
    isSidebarModuleVisible(s, "forYou") ||
    isSidebarModuleVisible(s, "allSubs") ||
    isSidebarModuleVisible(s, "discover")
  );
}

export function hasVisibleStudySection(s: SipSettings): boolean {
  return (
    isSidebarModuleVisible(s, "bookshelf") ||
    isSidebarModuleVisible(s, "clips") ||
    isSidebarModuleVisible(s, "saved") ||
    isSidebarModuleVisible(s, "knowledge") ||
    isSidebarModuleVisible(s, "walk")
  );
}

/**
 * Returns the patch to hide a single sidebar module (and the previous values needed for Undo).
 */
export function buildHideModulePatch(
  s: SipSettings,
  id: SidebarModuleId
): { patch: Partial<SipSettings>; undoPatch: Partial<SipSettings> } {
  switch (id) {
    case "discover":
      return { patch: { showDiscover: false }, undoPatch: { showDiscover: s.showDiscover ?? true } };
    case "forYou":
      return { patch: { showForYou: false }, undoPatch: { showForYou: s.showForYou ?? true } };
    case "assistant":
      return { patch: { showAssistant: false }, undoPatch: { showAssistant: s.showAssistant ?? true } };
    case "walk":
      return { patch: { showWalk: false }, undoPatch: { showWalk: s.showWalk ?? true } };
    case "featured":
      return { patch: { showFeatured: false }, undoPatch: { showFeatured: s.showFeatured ?? true } };
    case "bookshelf":
      return { patch: { showBookshelf: false }, undoPatch: { showBookshelf: s.showBookshelf ?? true } };
    case "clips":
      return { patch: { showClips: false }, undoPatch: { showClips: s.showClips ?? true } };
    case "saved":
      return { patch: { showSaved: false }, undoPatch: { showSaved: s.showSaved ?? true } };
    case "xBookmarks":
      return { patch: { showXBookmarks: false }, undoPatch: { showXBookmarks: s.showXBookmarks ?? true } };
    case "knowledge":
      return {
        patch: { showHighlights: false, showVocab: false, showStats: false },
        undoPatch: {
          showHighlights: s.showHighlights,
          showVocab: s.showVocab,
          showStats: s.showStats ?? true,
        },
      };
    case "highlights":
      return { patch: { showHighlights: false }, undoPatch: { showHighlights: s.showHighlights } };
    case "vocab":
      return { patch: { showVocab: false }, undoPatch: { showVocab: s.showVocab } };
    case "stats":
      return { patch: { showStats: false }, undoPatch: { showStats: s.showStats ?? true } };
    case "allSubs":
      return { patch: { showAllSubs: false }, undoPatch: { showAllSubs: s.showAllSubs ?? true } };
    case "linkImports":
      return {
        patch: { showLinkImports: "hide" },
        undoPatch: { showLinkImports: resolveCollectionMode(s.showLinkImports) },
      };
    case "localFiles":
      return {
        patch: { showLocalFiles: "hide" },
        undoPatch: { showLocalFiles: resolveCollectionMode(s.showLocalFiles) },
      };
    case "qiaomuCollection":
      return {
        patch: { showQiaomuCollection: false },
        undoPatch: { showQiaomuCollection: s.showQiaomuCollection ?? true },
      };
    case "hn":
      return {
        patch: { showHn: false },
        undoPatch: { showHn: s.showHn === undefined ? null : s.showHn },
      };
    case "social":
      return { patch: { showSocial: false }, undoPatch: { showSocial: s.showSocial ?? true } };
  }
}

/**
 * Toggles a virtual collection ("auto" | "show" | "hide") based on whether it is currently visible.
 */
export function toggleCollectionVisibility(
  s: SipSettings,
  id: "linkImports" | "localFiles",
  counts?: SidebarVisibilityCounts
): SidebarCollectionVisibility {
  const currentlyVisible = isSidebarModuleVisible(s, id, counts);
  return currentlyVisible ? "hide" : "show";
}

export function isChannelHiddenBySidebar(
  ch: ChannelSelection,
  s: SipSettings,
  counts?: SidebarVisibilityCounts
): boolean {
  switch (ch.mode) {
    case "discover":
      return !isSidebarModuleVisible(s, "discover");
    case "recommend":
      return !isSidebarModuleVisible(s, "forYou");
    case "assistant":
      return !isSidebarModuleVisible(s, "assistant");
    case "walk":
      return !isSidebarModuleVisible(s, "walk");
    case "qiaomu":
      return !isSidebarModuleVisible(s, "qiaomuCollection");
    case "books":
    case "book-reader":
      return !isSidebarModuleVisible(s, "bookshelf");
    case "clips":
    case "obsidian":
      return !isSidebarModuleVisible(s, "clips");
    case "bookmarks":
      return !isSidebarModuleVisible(s, "saved");
    case "x_bookmarks":
      return !isSidebarModuleVisible(s, "saved") || !isSidebarModuleVisible(s, "xBookmarks");
    case "highlights":
      return !isSidebarModuleVisible(s, "highlights");
    case "vocab":
      return !isSidebarModuleVisible(s, "vocab");
    case "stats":
      return !isSidebarModuleVisible(s, "stats");
    case "all":
      return !isSidebarModuleVisible(s, "allSubs");
    case "media":
      if (ch.collection === "imported" || ch.collection === "link" || ch.collection === "local") {
        return !isSidebarModuleVisible(s, "clips");
      }
      return false;
    case "social":
      if (ch.platform === "hn") {
        return !isSidebarModuleVisible(s, "hn");
      }
      return !isSidebarModuleVisible(s, "social");
    default:
      return false;
  }
}

export function resolveFallbackChannel(
  s: SipSettings,
  opts: {
    shows: MediaShow[];
    feeds: PersonalFeed[];
    counts?: SidebarVisibilityCounts;
  }
): ChannelSelection {
  if (isSidebarModuleVisible(s, "allSubs")) {
    return { mode: "all", label: "全部订阅" };
  }
  const firstShow = opts.shows.find((sh) => sh.kind !== "single");
  if (firstShow) {
    return { mode: "media", showId: firstShow.id, label: firstShow.title };
  }
  if (opts.shows.length > 0) {
    return { mode: "media", label: "全部音视频" };
  }
  const firstRss = opts.feeds.find((f) => f.feedKind !== "social");
  if (firstRss) {
    return { mode: "personal", feedId: firstRss.id, label: firstRss.title };
  }
  if (isSidebarModuleVisible(s, "featured")) {
    return { mode: "qiaomu", label: "精选栏目" };
  }
  if (isSidebarModuleVisible(s, "forYou")) {
    return { mode: "recommend", label: "今日细品" };
  }
  if (isSidebarModuleVisible(s, "discover")) {
    return { mode: "discover", label: "探索发现" };
  }
  return { mode: "all", label: "全部订阅" };
}
