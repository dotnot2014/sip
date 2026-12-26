/**
 * [INPUT]: saved 按条目标识传递已确认的收藏操作。knowledge 隔离两库刷新并按来源索引划线。aiChatNotes 提供勾选消息类型。recommendation 写入偏好并阻止并发重复。mediaReading 分别过滤文章、音视频的无效标签。后台发现工具与用户主动检查更新分离。desktopFiles 提供文件管理器和回收站名称。saved 提供收藏数字和列表查询。navigation 保存窗口访问记录与文章位置。workspaceLayout 提供伴读栏下限。depends on signal/computed/colorScheme/Storage from "nsh", sipApi from ../api/client, types from ../types, theme helpers from ../utils/tokens, font helpers from ../utils/fonts
 * [OUTPUT]: importTranscriptFile 导入字幕文件并保留上一版。设置重读与流式快照按请求顺序生效。文章问答仅在原篇未取消时返回当前答复。图库过滤空图时同步对齐各图原帖。单篇精读按来源返回原搜索结果或预览列表。文章全文按编号与链接回填正文、视频和封面。只补缺失媒体。推荐直达只等待目标正文。同步列表不阻塞原句定位。剪藏和助理按划线或限时选读的原句定位正文。保存全部订阅的仅未读偏好。历史恢复使用原筛选。文章笔记按 ID 串行写入。逐条保存返回成功消息。成功后仅更新原列表。推荐续页按已取条数前进。subscribeSmart 返回已保存条目的入口。伴读偏好分别保存文章、音视频的可选标签和音视频左右顺序。默认显示音频随听字幕。取消置顶失败时只回滚本次列表。forgetImportedFontSettings 清理正文、伴读和常用字体中的失效引用。下载启动时提供即时任务。轮询按请求顺序隔离旧数据。下载提频不加快笔记同步。站内收藏按文章和音视频分栏。撤销后按当前查询重读。字幕与标签回包保留用户新标记。收藏写入后同步列表、详情、预览和数字。全局直达先记录阅读位置。历史恢复按原列表深度补页。单条退订返回成败供确认框重试。启动预热和首页共用当期请求。切换栏目先记录当前筛选与选中项。设置保留原列表与阅读位置。visibleEpisodes 统一筛选结果。最新列表按末行续查。推荐列表保留会话偏移。mediaPanelVisible 供布局与快捷键共用。节目首屏、续页与静默刷新共用分组。过期响应不改推荐会话。列表标已读使用当前筛选后的文章 ID。visibleArticles 统一列表、快捷键和后台预取的排序。首次加载去除重复同步。deleteMediaShowById 返回移除结果供批量退订计数。新增全频道分级后台自动刷新（`startAutoFeedRefresh`/`runBackgroundFeedRefresh`：精选栏目/个人 RSS/本地文件夹每 15 分钟、社交动态/音视频每 30 分钟静默同步并在有真实新增时无感更新列表）与全通道精准新增计数提示；导出 `isProviderReadyInSettings` 并在 `syncChatModelFromSettings` 中自动越过未配置 Key 的旧服务商同步到就绪的默认引擎/本机 Agent；跨全类型频道切换与窗口前后台切换时完整刷盘文章阅读心跳（`flushActiveReadTracker`/`handleAppLifecycleChange`），阅读或切换已读态实时同步个人源/动态源/本地文件夹未读角标（`adjustSourceUnread`），文章与收藏列表支持 `offset` 分页加载与 `J` 键按可见筛选列表导航预取（`loadOlderArticles`/`moreArticles`/`pagingArticles`/`navigateStream`），单源刷新免 `/bootstrap` 直更订阅计数，并提供 `openHighlightFromCommand`/`pendingHighlightFocus` 直达深层金句定位与短摘要单次异步全文补抓。管理五套界面主题与浅色/深色/跟随系统偏好（`setAppTheme`/`setAppColorMode`/`toggleAppColorMode`/`initSavedAppearance`）、常用本机字体置顶列表（`pinnedSystemFonts`/`pinSystemFont`/`unpinSystemFont`）、单篇预览会话、按需水合文章原位回写（`applyHydratedArticle`）、社交动态源与批量订阅整理（`restorePersonalFeedsBatch`/`batchMuteSocialFeeds`/`batchMarkSourcesRead`）、侧栏分组排序与订阅拖拽顺序（`subscriptionOrder`/`reorderFeedFolders`/`saveSubscriptionOrderBucket`/`saveSubscriptionOrderMap`/`setSidebarSortMode`/`setSidebarExpandedFolders`/`moveSubscriptionToFolder`）、书房合并导航记忆（`lastSavedTab`/`lastKnowledgeTab`/`openSavedHub`/`openKnowledgeHub`）、跨模态阅读心跳、Cmd+K 直达发现预览/图书搜索/音视频单集（`openDiscoverPreviewFromCommand`/`openDiscoverBookFromCommand`/`openEpisodeFromCommand`）。保存摘录时按操作显示确认。翻译期间仅同步有变化的译文。恢复字幕只刷新发起恢复的单集。停止识别保留当前播放位置。全部音视频按页追加。节目转写传递所选引擎、模型和语言。分组按名称索引订阅。exports appStore reactive signals and high-level actions for Sip (细品) including 本地文件夹订阅与别名、Readwise navigation, Knowledge Highlights, Posters, and Vocab SRS
 * [POS]: 剪藏与导入支持三栏混排（`mode: "clips"` / `visibleClipItems` / `clipsActiveDetailKind` / `loadOlderClips` / `openClipMixedItem`）。启动直接读信息流。仅在用户请求时打开使用指南。漫步不加载普通信息流。Central client state hub coordinating RSS, SubCast Media, Knowledge Studio, Keyboard Flow, and Settings
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { highlights, refreshHighlights, refreshVocabulary, highlightsForSource } from "./knowledge";
export { highlights, highlightsLoading, vocabBook, vocabLoading } from "./knowledge";
import type { DiscoverResultMode } from "../components/DiscoverContentResults";
import type { DiscoverSearchScope } from "../components/DiscoverScopeBar";
import type { AiSelectableTurn } from "../utils/aiChatNotes";
import {
  buildInterruptedReplyMarkdown,
  clearChatInFlight,
  markChatInFlight,
} from "../utils/chatInteractions";
import {
  type ChatTurnLedgerEntry,
  reconcileChatTurnsSnapshot,
} from "../utils/threadLedger";
import { getFolderScopeNames } from "../utils/folderTree";
import { savePreference, type Preference } from "./recommendation";
import { moveInHistory, readingPosition, recordDeparture, sameFilters, type BrowseDirection, type BrowsePoint,
  type ForYouReadingTarget, type HnSort, type LinkPlatform, type StreamFilter } from "./navigation";
import { INSPECTOR_MIN } from "../utils/workspaceLayout";
import { readArticleTabs, readMediaTabs, type OptionalArticleTab, type OptionalMediaTab } from "./mediaReading";
import { desktopFiles } from "../utils/desktopFiles";
import { Window } from "nsh/desktop";
import { colorScheme, computed, effect, lifecycle, Picker, signal, Storage } from "nsh";
import { bumpSettingsWriteEpoch, getSettingsWriteEpoch, sipApi, type ArticleFulltextResult } from "../api/client";
import { formatAiMemoryPrefix } from "../utils/aiMemoryPrompt";
import { classifyAiError } from "../utils/aiErrorAction";
import type { AiArtifact } from "../utils/aiArtifacts";
import { auxiliaryModelHealth } from "../utils/auxiliaryModelHealth";
import {
  buildHideModulePatch,
  DEFAULT_SIDEBAR_VISIBILITY_PATCH,
  isChannelHiddenBySidebar,
  resolveFallbackChannel,
  SIDEBAR_MODULE_LABELS,
  type SidebarModuleId,
} from "../utils/sidebarVisibility";
import { isClipsHubChannel, mergeClipStreamItems } from "../utils/clipsHub";
import {
  availableUpdate,
  setUpdaterNotifier,
  startUpdaterLifecycle,
} from "./updater";
import {
  buildCurrentVersionNotice,
  evaluatePostUpdateNotice,
  resolveCurrentRuntimeVersion,
  type PendingUpdateCache,
  type UpdateNoticePayload,
} from "../utils/whatsNew";
import { invalidateSavedPages, lastSavedTab, readSavedPage, recordSavedChange, refreshSavedCounts, savedCounts, type SavedTab } from "./saved";
export { lastSavedTab, refreshSavedCounts, savedCounts, savedTotal } from "./saved";
import { recognition } from "./transcription";
import type {
  ChannelSelection,
  ChatTurn,
  ClipsMixedItem,
  DiscoverPreviewTarget,
  DiscoveryItem,
  MediaSearchResult,
  SocialConfigStatus,
  SocialContentItem,
  SocialSearchPerson,
  EpisodeDetail,
  HighlightItem,
  LocalAgentInfo,
  MediaEpisode,
  MediaShow,
  ObsidianSource,
  PersonalFeed,
  PosterDraft,
  QiaomuSource,
  RssArticle,
  SettingsPrimarySectionId,
  SettingsSectionId,
  SidebarSortMode,
  SidebarSubGrouping,
  SipColorMode,
  SipSettings,
  SipThemeId,
  SipUiLanguage,
  StreamModality,
  StreamSortMode,
  TaskStatus,
  UnifiedSettings,
} from "../types";
import {
  applySipAppearance,
  currentColorMode,
  currentThemeId,
  currentUiTypography,
  DEFAULT_SIP_COLOR_MODE,
  DEFAULT_SIP_THEME_ID,
  normalizeSipColorMode,
  normalizeSipThemeId,
} from "../utils/tokens";
import {
  DEFAULT_UI_TYPOGRAPHY,
  detectUiFontPreset,
  normalizeUiTypography,
  UI_FONT_PRESETS,
  type SipUiTypography,
} from "../utils/uiTypography";
import {
  applySipUiLanguage,
  currentUiLanguage,
  DEFAULT_SIP_UI_LANGUAGE,
  normalizeSipUiLanguage,
  resolvedUiLocale,
  t,
} from "../utils/i18n";
import { isEpisodeWatched, isLikelyMediaUrl, isLikelySocialUrl, looksLikeLink } from "../utils/format";
import {
  fillMissingArticleMedia,
  isWebArticleEligibleForFulltext,
  mergeArticleFulltext,
  needsFulltextEnrichment,
} from "../utils/articleFulltext";
import {
  cancelScheduledPrefetch,
  getPrefetchedArticle,
  scheduleNextArticlesPrefetch,
  setPrefetchedArticle,
  updatePrefetchedArticle,
} from "../utils/articlePrefetch";
import {
  ensureBuiltInFont,
  FOLLOW_ZH_FONT,
  fontDisplayLabel,
  hydrateBuiltInFonts,
  isBuiltInFont,
  isOptionalBuiltInFont,
  loadSystemFonts,
  syncCustomFontsToNative,
} from "../utils/fonts";
import { inferSocialAuthPlatform, parseSocialMeta } from "../utils/socialMeta";
import { books, hydrateBooksFromBootstrap, openBookReader } from "./bookStore";
import {
  refreshXStatus,
  startXBookmarksWatcher,
  xBookmarkCount,
  xDeleteDialogTarget,
} from "./xBookmarks";

export const INSPECTOR_MIN_WIDTH = INSPECTOR_MIN;
export const INSPECTOR_DEFAULT_WIDTH = 340;

const DEFAULT_SIP_SETTINGS: SipSettings = {
  rssOrigin: "https://rss.qiaomu.ai",
  fontFamily: "LXGW WenKai",
  englishFontFamily: "",
  englishFontSizeOffset: 0,
  fontSize: 17,
  lineHeight: 1.85,
  maxWidth: 740,
  showImages: true,
  showDiscover: true,
  showForYou: true,
  showAssistant: true,
  showWalk: true,
  showFeatured: true,
  showBookshelf: true,
  showClips: true,
  showSaved: true,
  showHighlights: true,
  showVocab: true,
  showSocial: true,
  showStats: true,
  showXBookmarks: true,
  showAllSubs: true,
  showLinkImports: "auto",
  showLocalFiles: "auto",
  showQiaomuCollection: true,
  showHn: null,
  sidebarHiddenKeys: [],
  sidebarSubGrouping: "flat",
  listDensity: "comfortable",
  showThumbnails: true,
  showSummary: true,
  subtitleMode: "bilingual",
  subtitleOrder: "zh-first",
  mediaLayout: "side",
  subtitleFontSize: 15,
  videoSubtitleOverlay: true,
  audioSubtitles: true,
  audioSubtitlesShowNext: true,
  sidebarWidth: 226,
  streamWidth: 320,
  mediaPanelWidth: 420,
  inspectorWidth: INSPECTOR_DEFAULT_WIDTH,
  onboardingCompleted: false,
  autoGenerateCards: false,
  autoGenerateDeep: false,
  autoGenerateGuide: false,
  autoTranslateSubtitles: true,
  autoTranslateTitles: true,
  autoFetchSubtitles: true,
  themeId: DEFAULT_SIP_THEME_ID,
  colorMode: DEFAULT_SIP_COLOR_MODE,
  uiFontPreset: "modern",
  uiFontZh: "",
  uiFontEn: "",
  uiFontMono: "",
  uiFontScale: 1,
  hnOrigin: "https://hn.qiaomu.ai",
  hnSourceMode: "hybrid",
  sidebarSortMode: "manual",
  sidebarExpandedFolders: [],
  sidebarPinnedKeys: [],
};

// ── Navigation & Readwise Layout State ────────────────────────────────────────
export const sidebarVisible = signal(true);
export const sidebarCollapsed = signal(false);
export const sidebarEditMode = signal(false);

export function enterSidebarEditMode() {
  sidebarCollapsed.set(false);
  sidebarEditMode.set(true);
}

export function exitSidebarEditMode() {
  sidebarEditMode.set(false);
  const nextSettings = sipSettings();
  if (isChannelHiddenBySidebar(activeChannel(), nextSettings, mediaCollections())) {
    const fallback = resolveFallbackChannel(nextSettings, {
      shows: subscribedShows(),
      feeds: personalFeeds(),
      counts: mediaCollections(),
    });
    void selectChannel(fallback);
  }
}

export async function hideSidebarModule(id: SidebarModuleId) {
  const cur = sipSettings();
  const { patch, undoPatch } = buildHideModulePatch(cur, id);
  await updateSipTypography(patch);
  const nextSettings = sipSettings();
  if (isChannelHiddenBySidebar(activeChannel(), nextSettings, mediaCollections())) {
    const fallback = resolveFallbackChannel(nextSettings, {
      shows: subscribedShows(),
      feeds: personalFeeds(),
      counts: mediaCollections(),
    });
    await selectChannel(fallback);
  }
  const label = SIDEBAR_MODULE_LABELS[id] ?? id;
  notify(`已隐藏「${label}」，可随时在「编辑侧栏」中恢复`, "info", {
    label: "撤销",
    onPress: () => {
      dismissToast();
      void updateSipTypography(undoPatch);
    },
  });
}

export async function resetSidebarModules() {
  await updateSipTypography({ ...DEFAULT_SIDEBAR_VISIBILITY_PATCH });
  notify("已恢复默认侧栏显示项");
}
export const inspectorVisible = signal(false);
export const inspectorTab = signal<"ai" | "cards" | "notes">("ai");
export const sidebarWidth = signal(226);
export const streamWidth = signal(320);
export const mediaPanelWidth = signal(420);
export const mediaPanelVisible = signal(true);
export const inspectorWidth = signal(INSPECTOR_DEFAULT_WIDTH);
export const activeChannel = signal<ChannelSelection>({
  mode: "qiaomu",
  label: "精选栏目",
});
export type ClipsHubTab =
  | { kind: "all" }
  | { kind: "articles"; sourceId?: string }
  | { kind: "media"; filter?: LinkPlatform };
export const lastKnowledgeTab = signal<"highlights" | "vocab" | "stats">("highlights");
export const lastClipsTab = signal<ClipsHubTab | null>(null);
export const clipsActiveDetailKind = signal<"article" | "episode">("article");
export const settingsOpen = signal(false);
export const settingsSection = signal<SettingsPrimarySectionId>("ai");
export const settingsSubTab = signal<string>("engines");
export const onboardingOpen = signal(false);
export const commandOpen = signal(false);
export const searchOpen = signal(false);
export const posterDraft = signal<PosterDraft | null>(null);
export const xhsModalEpisodeId = signal<string | null>(null);
export const articleReadAloudTick = signal(0);
export const mediaFullscreen = signal(false);
export const cardDeckNavTick = signal<{ dir: -1 | 1; n: number }>({ dir: 1, n: 0 });
export const lightboxNavTick = signal<{ dir: -1 | 1; n: number }>({ dir: 1, n: 0 });
export type LightboxActionKind =
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "first"
  | "last"
  | "openExternal";
export const lightboxActionTick = signal<{ kind: LightboxActionKind; n: number }>({
  kind: "zoomReset",
  n: 0,
});
export const escapeDismissTick = signal(0);
export const lightboxActive = signal(false);

export interface ImageLightboxState {
  originUrls?: string[];
  images: string[];
  captions?: (string | null | undefined)[];
  index: number;
  originUrl?: string | null;
}

export const imageLightbox = signal<ImageLightboxState | null>(null);

export function openImageLightbox(
  images: string[],
  index = 0,
  opts?: { originUrl?: string | null; originUrls?: string[]; captions?: (string | null | undefined)[] }
) {
  const cleanImages: string[] = [];
  const cleanOrigins: string[] = [];
  const cleanCaptions: (string | null | undefined)[] = [];
  let mappedIndex = -1;

  for (let i = 0; i < (images?.length ?? 0); i++) {
    const trimmed = (images[i] ?? "").trim();
    if (!trimmed) continue;
    if (i === index) {
      mappedIndex = cleanImages.length;
    }
    cleanImages.push(trimmed);
    if (opts?.originUrls) cleanOrigins.push(opts.originUrls[i] ?? "");
    cleanCaptions.push(opts?.captions?.[i] ?? null);
  }

  if (cleanImages.length === 0) return;
  const clamped = Math.max(
    0,
    Math.min(cleanImages.length - 1, mappedIndex >= 0 ? mappedIndex : index)
  );
  imageLightbox.set({
    images: cleanImages,
    originUrls: opts?.originUrls ? cleanOrigins : undefined,
    captions: opts?.captions ? cleanCaptions : undefined,
    index: clamped,
    originUrl: opts?.originUrl ?? null,
  });
  lightboxActive.set(true);
}

export function setImageLightboxIndex(next: number) {
  const cur = imageLightbox();
  if (!cur || cur.images.length === 0) return;
  const clamped = Math.max(0, Math.min(cur.images.length - 1, next));
  if (clamped === cur.index) return;
  imageLightbox.set({ ...cur, index: clamped });
}

export function closeImageLightbox() {
  if (imageLightbox() !== null) {
    imageLightbox.set(null);
  }
  lightboxActive.set(false);
}

export interface AiArtifactModalState {
  artifact: AiArtifact;
  onSeekSeconds?: (seconds: number) => void;
}

export const aiArtifactModal = signal<AiArtifactModalState | null>(null);

export function openAiArtifactModal(
  artifact: AiArtifact,
  onSeekSeconds?: (seconds: number) => void
) {
  aiArtifactModal.set({ artifact, onSeekSeconds });
}

export function closeAiArtifactModal() {
  if (aiArtifactModal() !== null) {
    aiArtifactModal.set(null);
  }
}

export interface PendingSocialLoginRequest {
  platform: "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "reddit";
  reason?: string;
  onSuccess?: () => void | Promise<void>;
}
export const socialLoginPrompt = signal<PendingSocialLoginRequest | null>(null);
export { availableUpdate };
export const postUpdateNotice = signal<UpdateNoticePayload | null>(null);

const WHATS_NEW_SEEN_KEY = "sip.whatsNew.lastSeenKey.v1";
const WHATS_NEW_PENDING_KEY = "sip.whatsNew.pendingUpdate.v1";

export async function cachePendingUpdateNotice(
  cache: Omit<PendingUpdateCache, "savedAt">,
) {
  try {
    const payload: PendingUpdateCache = {
      ...cache,
      savedAt: Date.now(),
    };
    await Storage.setItem(WHATS_NEW_PENDING_KEY, JSON.stringify(payload));
  } catch {
    // Best-effort cache before restart
  }
}

export function dismissPostUpdateNotice() {
  const cur = postUpdateNotice();
  postUpdateNotice.set(null);
  if (cur?.releaseKey) {
    void Storage.setItem(WHATS_NEW_SEEN_KEY, cur.releaseKey).catch(() => {});
  }
}

export function openCurrentVersionWhatsNew() {
  postUpdateNotice.set(buildCurrentVersionNotice());
}

export async function checkPostUpdateNoticeOnStartup() {
  try {
    const current = resolveCurrentRuntimeVersion();
    const [lastSeenKey, rawPending] = await Promise.all([
      Storage.getItem(WHATS_NEW_SEEN_KEY).catch(() => null),
      Storage.getItem(WHATS_NEW_PENDING_KEY).catch(() => null),
    ]);
    let pending: PendingUpdateCache | null = null;
    if (rawPending) {
      try {
        pending = JSON.parse(rawPending) as PendingUpdateCache;
      } catch {
        pending = null;
      }
    }
    const decision = evaluatePostUpdateNotice({
      current,
      lastSeenKey: lastSeenKey || null,
      pending,
    });
    if (decision.clearPending) {
      void Storage.removeItem(WHATS_NEW_PENDING_KEY).catch(() => {});
    }
    if (decision.action === "init-silent") {
      void Storage.setItem(WHATS_NEW_SEEN_KEY, decision.nextSeenKey).catch(() => {});
      return;
    }
    if (decision.action === "none") {
      return;
    }
    // Persist immediately so each updated version notifies strictly once.
    void Storage.setItem(WHATS_NEW_SEEN_KEY, decision.nextSeenKey).catch(() => {});
    if (onboardingOpen()) {
      return;
    }
    if (decision.action === "show-card" && decision.payload) {
      postUpdateNotice.set(decision.payload);
      return;
    }
    if (decision.action === "show-toast") {
      notify(`Sip 已更新至 v${current.version}`);
    }
  } catch {
    // Non-critical startup check
  }
}

export async function checkQuietUpdateOnStartup() {
  setUpdaterNotifier(notify);
  await startUpdaterLifecycle();
}

// ── Local Agents & Active Chat Model Selection ────────────────────────────────
export const localAgents = signal<LocalAgentInfo[]>([]);
export const agentsScanning = signal(false);
export const activeChatProviderId = signal<string>("");
export const activeChatModel = signal<string>("");

// ── Collections & Catalogs ────────────────────────────────────────────────────
export const qiaomuSources = signal<QiaomuSource[]>([]);
export const subscribedQiaomuSources = computed(() =>
  qiaomuSources().filter((s) => s.subscribed !== false)
);
export const unsubscribedQiaomuSources = computed(() =>
  qiaomuSources().filter((s) => s.subscribed === false)
);
export const personalFeeds = signal<PersonalFeed[]>([]);
export const rssPersonalFeeds = computed(() =>
  personalFeeds().filter((f) => f.feedKind !== "social")
);
export const socialFeeds = computed(() =>
  personalFeeds().filter((f) => f.feedKind === "social")
);
export const feedFolders = signal<string[]>([]);
export const folderParents = signal<Record<string, string>>({});
export const subscriptionOrder = signal<Record<string, string[]>>({});
export const mediaShowGroups = signal<Record<string, string>>({});
export const mediaShows = signal<MediaShow[]>([]);
export const mediaCollections = signal<{ linkCount: number; localCount: number }>({
  linkCount: 0,
  localCount: 0,
});
export const subscribedShows = computed(() => mediaShows().filter(show => show.id !== "single"));
export const obsidianSources = signal<ObsidianSource[]>([]);
export const groupIndex = computed(() => {
  const groups = new Map<
    string,
    {
      feeds: PersonalFeed[];
      socials: PersonalFeed[];
      qiaomu: QiaomuSource[];
      shows: MediaShow[];
      obsidian: ObsidianSource[];
    }
  >();
  const bucket = (key: string) => {
    if (!groups.has(key)) {
      groups.set(key, { feeds: [], socials: [], qiaomu: [], shows: [], obsidian: [] });
    }
    return groups.get(key)!;
  };
  const showGroups = mediaShowGroups();
  for (const feed of rssPersonalFeeds()) bucket(feed.groupName?.trim() || "").feeds.push(feed);
  for (const feed of socialFeeds()) bucket(feed.groupName?.trim() || "").socials.push(feed);
  for (const src of subscribedQiaomuSources()) bucket(src.groupName?.trim() || "").qiaomu.push(src);
  for (const show of subscribedShows()) bucket(showGroups[show.id]?.trim() || "").shows.push(show);
  for (const obs of obsidianSources()) bucket(obs.groupName?.trim() || "").obsidian.push(obs);
  return groups;
});
export function getAggregatedGroupMembers(groupName: string) {
  const idx = groupIndex();
  const names = getFolderScopeNames(groupName, feedFolders(), folderParents());
  const out = {
    feeds: [] as PersonalFeed[],
    socials: [] as PersonalFeed[],
    qiaomu: [] as QiaomuSource[],
    shows: [] as MediaShow[],
    obsidian: [] as ObsidianSource[],
  };
  for (const name of names) {
    const g = idx.get(name);
    if (!g) continue;
    out.feeds.push(...g.feeds);
    out.socials.push(...g.socials);
    out.qiaomu.push(...g.qiaomu);
    out.shows.push(...g.shows);
    out.obsidian.push(...g.obsidian);
  }
  return out;
}
export const allLabels = signal<string[]>([]);
export const vaultRevision = signal<number>(1);
export const unifiedSettings = signal<UnifiedSettings | null>(null);
export const sipSettings = computed<SipSettings>(() => {
  const saved = unifiedSettings()?.sip;
  return saved ? { ...DEFAULT_SIP_SETTINGS, ...saved } : DEFAULT_SIP_SETTINGS;
});

export type AssistantDensity = "compact" | "comfortable" | "relaxed";

export interface CompanionTypographyPrefs {
  articlePanelLeft: boolean;
  mediaPanelLeft: boolean;
  mediaTabs: OptionalMediaTab[];
  articleTabs: OptionalArticleTab[];
  articleParaSpacing: number;
  articleLetterSpacing: number;
  articlePaper: "default" | "paper" | "mist";
  readFont: string;
  readFontSize: number;
  readLineHeight: number;
  readParaSpacing: number;
  readLetterSpacing: number;
  readPaper: "default" | "paper";
  chatFont: string;
  chatFontSize: number;
  chatLineHeight: number;
  chatParaSpacing: number;
  chatLetterSpacing: number;
  assistantFont: string;
  assistantFontSize: number;
  assistantDensity: AssistantDensity;
  assistantMaxWidth: number;
  assistantPaper: "default" | "paper" | "mist";
  subtitleFont: string;
  subtitleLineHeight: number;
  subtitleZhColor: string;
  subtitleOrigColor: string;
  subtitleLook: "box" | "outline";
  cardExportDir: string;
}

/** Independent persisted typography & export preferences for Article, Deep Read/Guide, AI Chat, Learning Assistant, and Subtitles. */
export const companionPrefs = computed<CompanionTypographyPrefs>(() => {
  const sub = (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>;
  const fallbackFont = sipSettings().fontFamily || "LXGW WenKai";
  const rawAssistantSize = typeof sub.sipAssistantFontSize === "number" ? sub.sipAssistantFontSize : 15;
  const rawAssistantDensity = sub.sipAssistantDensity;
  const rawAssistantWidth = sub.sipAssistantMaxWidth;
  return {
    articlePanelLeft: sub.sipArticlePanelLeft === true,
    mediaPanelLeft: sub.sipMediaPanelLeft === true,
    mediaTabs: readMediaTabs(sub.sipMediaTabs),
    articleTabs: readArticleTabs(sub.sipArticleTabs),
    articleParaSpacing: typeof sub.sipArticlePara === "number" ? sub.sipArticlePara : 1.0,
    articleLetterSpacing: typeof sub.sipArticleTrack === "number" ? sub.sipArticleTrack : 0,
    articlePaper:
      sub.sipArticlePaper === "paper" || sub.sipArticlePaper === "mist"
        ? sub.sipArticlePaper
        : "default",
    readFont: typeof sub.sipReadFont === "string" && sub.sipReadFont ? sub.sipReadFont : fallbackFont,
    readFontSize: typeof sub.sipReadFontSize === "number" ? sub.sipReadFontSize : 16,
    readLineHeight: typeof sub.sipReadLineHeight === "number" ? sub.sipReadLineHeight : 1.88,
    readParaSpacing: typeof sub.sipReadPara === "number" ? sub.sipReadPara : 1.1,
    readLetterSpacing: typeof sub.sipReadTrack === "number" ? sub.sipReadTrack : 0,
    readPaper: sub.sipReadPaper === "paper" ? "paper" : "default",
    chatFont: typeof sub.sipChatFont === "string" && sub.sipChatFont ? sub.sipChatFont : "PingFang SC",
    chatFontSize: typeof sub.sipChatFontSize === "number" ? sub.sipChatFontSize : 14,
    chatLineHeight: typeof sub.sipChatLineHeight === "number" ? sub.sipChatLineHeight : 1.68,
    chatParaSpacing: typeof sub.sipChatPara === "number" ? sub.sipChatPara : 0.8,
    chatLetterSpacing: typeof sub.sipChatTrack === "number" ? sub.sipChatTrack : 0,
    assistantFont:
      typeof sub.sipAssistantFont === "string" && sub.sipAssistantFont
        ? sub.sipAssistantFont
        : "PingFang SC",
    assistantFontSize: Math.min(22, Math.max(13, rawAssistantSize)),
    assistantDensity:
      rawAssistantDensity === "compact" || rawAssistantDensity === "relaxed"
        ? rawAssistantDensity
        : "comfortable",
    assistantMaxWidth:
      rawAssistantWidth === 680 || rawAssistantWidth === 800 || rawAssistantWidth === 940
        ? rawAssistantWidth
        : 800,
    assistantPaper:
      sub.sipAssistantPaper === "paper" || sub.sipAssistantPaper === "mist"
        ? sub.sipAssistantPaper
        : "default",
    subtitleFont:
      typeof sub.sipSubtitleFont === "string" && sub.sipSubtitleFont
        ? sub.sipSubtitleFont
        : fallbackFont,
    subtitleLineHeight: typeof sub.sipSubtitleLineHeight === "number" ? sub.sipSubtitleLineHeight : 1.6,
    subtitleZhColor: typeof sub.sipSubtitleZhColor === "string" ? sub.sipSubtitleZhColor : "",
    subtitleOrigColor: typeof sub.sipSubtitleOrigColor === "string" ? sub.sipSubtitleOrigColor : "",
    subtitleLook: sub.sipSubtitleLook === "outline" ? "outline" : "box",
    cardExportDir: typeof sub.sipCardExportDir === "string" ? sub.sipCardExportDir : "",
  };
});

export async function updateCompanionPrefs(patch: Partial<CompanionTypographyPrefs>) {
  const u = unifiedSettings();
  const prevSub = (u?.subcast ?? {}) as Record<string, unknown>;
  const nextSub: Record<string, unknown> = { ...prevSub };
  if (patch.articlePanelLeft !== undefined) nextSub.sipArticlePanelLeft = patch.articlePanelLeft;
  if (patch.mediaPanelLeft !== undefined) nextSub.sipMediaPanelLeft = patch.mediaPanelLeft;
  if (patch.mediaTabs !== undefined) nextSub.sipMediaTabs = readMediaTabs(patch.mediaTabs);
  if (patch.articleTabs !== undefined) {
    const tabs = readArticleTabs(patch.articleTabs);
    nextSub.sipArticleTabs = tabs;
    // 进入设置后文章视图已卸载。在此清除刚被隐藏的活动标签。
    const active = inspectorTab();
    if (active !== "ai" && !tabs.includes(active)) inspectorTab.set("ai");
  }
  if (patch.articleParaSpacing !== undefined) nextSub.sipArticlePara = patch.articleParaSpacing;
  if (patch.articleLetterSpacing !== undefined) nextSub.sipArticleTrack = patch.articleLetterSpacing;
  if (patch.articlePaper !== undefined) nextSub.sipArticlePaper = patch.articlePaper;
  if (patch.readFont !== undefined) nextSub.sipReadFont = patch.readFont;
  if (patch.readFontSize !== undefined) nextSub.sipReadFontSize = patch.readFontSize;
  if (patch.readLineHeight !== undefined) nextSub.sipReadLineHeight = patch.readLineHeight;
  if (patch.readParaSpacing !== undefined) nextSub.sipReadPara = patch.readParaSpacing;
  if (patch.readLetterSpacing !== undefined) nextSub.sipReadTrack = patch.readLetterSpacing;
  if (patch.readPaper !== undefined) nextSub.sipReadPaper = patch.readPaper;
  if (patch.chatFont !== undefined) nextSub.sipChatFont = patch.chatFont;
  if (patch.chatFontSize !== undefined) nextSub.sipChatFontSize = patch.chatFontSize;
  if (patch.chatLineHeight !== undefined) nextSub.sipChatLineHeight = patch.chatLineHeight;
  if (patch.chatParaSpacing !== undefined) nextSub.sipChatPara = patch.chatParaSpacing;
  if (patch.chatLetterSpacing !== undefined) nextSub.sipChatTrack = patch.chatLetterSpacing;
  if (patch.assistantFont !== undefined) nextSub.sipAssistantFont = patch.assistantFont;
  if (patch.assistantFontSize !== undefined) nextSub.sipAssistantFontSize = Math.min(22, Math.max(13, patch.assistantFontSize));
  if (patch.assistantDensity !== undefined) nextSub.sipAssistantDensity = patch.assistantDensity;
  if (patch.assistantMaxWidth !== undefined) nextSub.sipAssistantMaxWidth = patch.assistantMaxWidth;
  if (patch.assistantPaper !== undefined) nextSub.sipAssistantPaper = patch.assistantPaper;
  if (patch.subtitleFont !== undefined) nextSub.sipSubtitleFont = patch.subtitleFont;
  if (patch.subtitleLineHeight !== undefined) nextSub.sipSubtitleLineHeight = patch.subtitleLineHeight;
  if (patch.subtitleZhColor !== undefined) nextSub.sipSubtitleZhColor = patch.subtitleZhColor;
  if (patch.subtitleOrigColor !== undefined) nextSub.sipSubtitleOrigColor = patch.subtitleOrigColor;
  if (patch.subtitleLook !== undefined) nextSub.sipSubtitleLook = patch.subtitleLook;
  if (patch.cardExportDir !== undefined) nextSub.sipCardExportDir = patch.cardExportDir;

  if (u) {
    bumpSettingsWriteEpoch();
    unifiedSettings.set({ ...u, subcast: nextSub });
  }
  const writeEpoch = getSettingsWriteEpoch();
  try {
    const saved = await sipApi.saveSettings({ subcast: nextSub });
    if (getSettingsWriteEpoch() <= writeEpoch + 1) {
      unifiedSettings.set(saved);
    }
  } catch (e) {
    notify(`保存排版偏好失败：${String(e)}`, "error");
  }
}

export const pinnedSystemFonts = computed<string[]>(() => {
  const raw = (unifiedSettings()?.subcast as Record<string, unknown> | undefined)?.sipPinnedFonts;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const f = item.trim();
    if (!f || f === FOLLOW_ZH_FONT || isBuiltInFont(f) || seen.has(f)) continue;
    seen.add(f);
    out.push(f);
  }
  return out;
});

type FontSettingsPatch = Partial<Pick<UnifiedSettings, "sip" | "subcast">>;

async function saveFontSettings(current: UnifiedSettings, patch: FontSettingsPatch) {
  // 两套设置都按整份写入。忽略回包里的旧快照，保留等待期间的新选择。
  bumpSettingsWriteEpoch();
  unifiedSettings.set({ ...current, ...patch });
  await sipApi.saveSettings(patch);
}

async function savePinnedSystemFonts(nextList: string[]): Promise<boolean> {
  const previous = unifiedSettings();
  if (!previous) return false;
  try {
    await saveFontSettings(previous, {
      subcast: { ...previous.subcast, sipPinnedFonts: nextList },
    });
    return true;
  } catch (e) {
    const current = unifiedSettings();
    if (current && current.subcast?.sipPinnedFonts === nextList) {
      const subcast = { ...current.subcast, sipPinnedFonts: previous.subcast?.sipPinnedFonts };
      unifiedSettings.set({ ...current, subcast });
    }
    notify(t("fonts.savePinsFailed", { error: String(e) }), "error");
    return false;
  }
}

export async function pinSystemFont(family: string) {
  const f = family.trim();
  if (!f || f === FOLLOW_ZH_FONT || isBuiltInFont(f)) return;
  const cur = pinnedSystemFonts().filter((x) => x !== f);
  await savePinnedSystemFonts([f, ...cur].slice(0, 6));
}

export async function unpinSystemFont(family: string): Promise<boolean> {
  const f = family.trim();
  if (!f || !unifiedSettings()) return false;
  const current = pinnedSystemFonts();
  if (!current.includes(f)) return true;
  return savePinnedSystemFonts(current.filter((x) => x !== f));
}

export async function forgetImportedFontSettings(aliases: ReadonlySet<string>) {
  const current = unifiedSettings();
  if (!current) return;
  const matches = (value: unknown) => typeof value === "string" && aliases.has(value.trim());
  const sip = { ...sipSettings() };
  const subcast = { ...current.subcast };
  const patch: FontSettingsPatch = {};
  if (matches(sip.fontFamily)) {
    sip.fontFamily = DEFAULT_SIP_SETTINGS.fontFamily;
    patch.sip = sip;
  }
  if (matches(sip.englishFontFamily)) {
    sip.englishFontFamily = "";
    patch.sip = sip;
  }
  let uiFontCleared = false;
  if (matches(sip.uiFontZh)) {
    sip.uiFontZh = "";
    uiFontCleared = true;
  }
  if (matches(sip.uiFontEn)) {
    sip.uiFontEn = "";
    uiFontCleared = true;
  }
  if (matches(sip.uiFontMono)) {
    sip.uiFontMono = "";
    uiFontCleared = true;
  }
  if (uiFontCleared) {
    sip.uiFontPreset = detectUiFontPreset({
      zh: sip.uiFontZh ?? "",
      en: sip.uiFontEn ?? "",
      mono: sip.uiFontMono ?? "",
    });
    patch.sip = sip;
    const nextTypo = extractUiTypography(sip);
    applySipAppearance(currentThemeId(), currentColorMode(), nextTypo);
    persistAppearanceCache(currentThemeId(), currentColorMode(), nextTypo);
  }
  for (const key of ["sipReadFont", "sipChatFont", "sipSubtitleFont", "sipAssistantFont"]) {
    if (!matches(subcast[key])) continue;
    subcast[key] = "";
    patch.subcast = subcast;
  }
  const pinned = subcast.sipPinnedFonts;
  if (Array.isArray(pinned) && pinned.some(matches)) {
    subcast.sipPinnedFonts = pinned.filter((family) => !matches(family));
    patch.subcast = subcast;
  }
  if (patch.sip || patch.subcast) await saveFontSettings(current, patch);
}

export async function resetTypographyScope(scope: "article" | "read" | "chat" | "subtitle" | "assistant") {
  if (scope === "article") {
    await updateSipTypography({
      fontFamily: "LXGW WenKai",
      englishFontFamily: "",
      englishFontSizeOffset: 0,
      fontSize: 17,
      lineHeight: 1.82,
      maxWidth: 740,
    });
    await updateCompanionPrefs({
      articleParaSpacing: 1.0,
      articleLetterSpacing: 0,
      articlePaper: "default",
    });
  } else if (scope === "read") {
    await updateCompanionPrefs({
      readFont: "LXGW WenKai",
      readFontSize: 16,
      readLineHeight: 1.88,
      readParaSpacing: 1.1,
      readLetterSpacing: 0,
      readPaper: "default",
    });
  } else if (scope === "chat") {
    await updateCompanionPrefs({
      chatFont: "PingFang SC",
      chatFontSize: 14,
      chatLineHeight: 1.68,
      chatParaSpacing: 0.8,
      chatLetterSpacing: 0,
    });
  } else if (scope === "assistant") {
    await updateCompanionPrefs({
      assistantFont: "PingFang SC",
      assistantFontSize: 15,
      assistantDensity: "comfortable",
      assistantMaxWidth: 800,
      assistantPaper: "default",
    });
  } else {
    await updateSipTypography({
      subtitleFontSize: 15,
      subtitleMode: "bilingual",
      subtitleOrder: "zh-first",
    });
    await updateCompanionPrefs({
      subtitleFont: "LXGW WenKai",
      subtitleLineHeight: 1.6,
      subtitleZhColor: "",
      subtitleOrigColor: "",
      subtitleLook: "box",
    });
  }
  notify("已恢复默认排版");
}

/** Returns true when at least one general-purpose AI provider (cloud key, explicitly selected local server, or ready local CLI Agent) is available. */
export const hasAiReady = computed<boolean>(() => {
  const u = unifiedSettings();
  const sub = (u?.subcast ?? {}) as Record<string, unknown>;
  const selectedIds = new Set(
    [sub.defaultProvider, sub.chatProvider, sub.articleProvider, sub.guideProvider]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim())
  );
  const hasProviderReady = Boolean(
    u?.providers?.some((p) => {
      if (p.id === "bilibili") return false;
      if (p.hasKey) return true;
      return !p.needsKey && selectedIds.has(p.id) && Boolean(p.model?.trim()) && Boolean(p.baseUrl?.trim());
    })
  );
  const agents = localAgents();
  const hasReadyAgent = agents.some((a) => a.login === "ready");
  const curId = activeChatProviderId();
  const pickedAgent =
    curId.startsWith("cli-") &&
    (agents.length === 0 || agents.some((a) => a.id === curId && a.login !== "needsLogin"));
  return hasProviderReady || hasReadyAgent || pickedAgent;
});

// ── Stream List State ─────────────────────────────────────────────────────────
export const articles = signal<RssArticle[]>([]);
export const moreArticles = signal(false);
export const pagingArticles = signal(false);
let articlePageGen = 0;

// 收藏按保存时间打开。用户在本栏选推荐时不影响订阅流。
const savedSortMode = signal<StreamSortMode>("latest");
export const streamSortMode = computed<StreamSortMode>(() =>
  activeChannel().mode === "bookmarks" ? savedSortMode() :
  sipSettings().streamSortMode === "recommended" ? "recommended" : "latest"
);
let streamRankSessionId = "";
let streamRankSeed = 0;
const impressionPending = new Map<string, { id: string; sourceId: string }>();
const impressionSentInBatch = new Set<string>();
let impressionTimer: ReturnType<typeof setTimeout> | null = null;

export function supportsRecommendedSort(ch: ChannelSelection): boolean {
  switch (ch.mode) {
    case "all":
    case "bookmarks":
      return streamModality() !== "media";
    case "qiaomu":
    case "obsidian":
    case "x_bookmarks":
      return true;
    case "personal":
      return !(ch.groupName && streamModality() === "media");
    case "social":
      return !(ch.platform === "hn" && !ch.feedId);
    default:
      return false;
  }
}

export function queueArticleImpressions(list: Array<{ id: string; sourceId: string }>) {
  if (streamSortMode() !== "recommended" || list.length === 0) return;
  let added = 0;
  for (const item of list) {
    if (!item.id || impressionSentInBatch.has(item.id)) continue;
    impressionSentInBatch.add(item.id);
    impressionPending.set(item.id, item);
    added += 1;
  }
  if (added === 0) return;
  if (impressionTimer) clearTimeout(impressionTimer);
  impressionTimer = setTimeout(() => {
    impressionTimer = null;
    const batch = Array.from(impressionPending.values());
    impressionPending.clear();
    if (batch.length === 0) return;
    void sipApi.recordImpressions(batch).catch(() => {});
  }, 1200);
}

export async function setStreamSortMode(mode: StreamSortMode) {
  if (streamSortMode() === mode) return;
  streamRankSessionId = "";
  if (mode === "recommended") {
    streamRankSeed += 1;
    impressionSentInBatch.clear();
  }
  if (activeChannel().mode === "bookmarks") savedSortMode.set(mode);
  else await updateSipTypography({ streamSortMode: mode });
  await loadCurrentStream(false);
}

export async function rerankRecommendedStream() {
  if (streamSortMode() !== "recommended") {
    await setStreamSortMode("recommended");
    return;
  }
  // Flush any pending impressions first so seen items sink immediately on refresh
  if (impressionTimer) {
    clearTimeout(impressionTimer);
    impressionTimer = null;
  }
  const pending = Array.from(impressionPending.values());
  impressionPending.clear();
  if (pending.length > 0) {
    try {
      await sipApi.recordImpressions(pending);
    } catch {
      // non-fatal
    }
  }
  impressionSentInBatch.clear();
  streamRankSessionId = "";
  streamRankSeed += 1;
  await loadCurrentStream(false);
  notify("已刷新推荐排序");
}

// 列表隐藏不改变服务端排序快照的位置。换列表时丢弃本次的隐藏记录。
function streamFeedback(rows: RssArticle[] = []) {
  return {
    ids: new Set<string>(), sources: new Set<string>(), liked: new Set<string>(),
    consumed: rows.length, afterId: rows[rows.length - 1]?.id,
  };
}
let feedback = streamFeedback();

function isHiddenByFeedback(article: RssArticle) {
  return feedback.ids.has(article.id) || feedback.sources.has(article.sourceId);
}

export function feedbackStreamArticle(article: RssArticle, action: Preference) {
  return submitStreamPreference(article, action);
}

export function muteSourceForRecommendation(article: RssArticle) {
  return submitStreamPreference(article, "mute_source");
}

async function submitStreamPreference(article: RssArticle, action: Preference | "mute_source") {
  const source = article.sourceId?.trim();
  const mute = action === "mute_source";
  if (mute && !source) {
    notify("这篇内容没有来源编号，无法降低来源权重", "error");
    return false;
  }
  if (isHiddenByFeedback(article) || (action === "more_like" && feedback.liked.has(article.id))) return false;
  const channel = activeChannel(), session = feedback, request = streamReqSeq;
  const reader = articleReqSeq, selected = selectedArticleId();
  const query = searchQuery(), filter = streamFilter(), modality = streamModality();
  const result = await savePreference({ ...article, kind:"article" }, action);
  if (result === "busy") return false;
  if (result === "failed") {
    notify(t("briefing.savedMuteError"), "error");
    return false;
  }
  if (request !== streamReqSeq || session !== feedback || channel !== activeChannel() ||
      query !== searchQuery() || filter !== streamFilter() || modality !== streamModality()) return true;
  if (action === "more_like") {
    session.liked.add(article.id);
    notify("已记住偏好，后续将多推荐此类内容");
    return true;
  }
  const list = articles();
  if (!list.some(row => row.id === article.id && row.sourceId === article.sourceId)) return true;
  const visible = visibleArticles();
  const index = visible.findIndex(row => row.id === selected);
  if (mute) session.sources.add(source);
  else session.ids.add(article.id);
  articles.set(list.filter(row => !isHiddenByFeedback(row)));
  if (mute && buildArticleListParams(channel)?.sourceId === source) moreArticles.set(false);
  if (selected && reader === articleReqSeq && selected === selectedArticleId() &&
      list.some(row => row.id === selected && isHiddenByFeedback(row))) {
    const next = visible.slice(index + 1).find(row => !isHiddenByFeedback(row)) ??
      visible.slice(0, Math.max(0, index)).reverse().find(row => !isHiddenByFeedback(row));
    if (next) void openArticle(next.id);
    else {
      articleReqSeq++;
      cancelScheduledPrefetch();
      flushActiveReadTracker();
      selectedArticleId.set(null);
      activeArticle.set(null);
      articleError.set(null);
      articleLoading.set(false);
    }
  }
  notify(mute ? `已暂时降权「${article.sourceName}」` : "已隐藏，后续将减少类似内容");
  return true;
}

export const episodes = signal<MediaEpisode[]>([]);
export const moreEpisodes=signal(false);
export const pagingEpisodes=signal(false);
export const canLoadRemoteHistory = signal(false);
export const remoteHistoryExhausted = signal(false);
export const loadingRemoteHistory = signal(false);
export const loadingAllHistoryShowId = signal<string | null>(null);

const SHOW_INITIAL_PAGE_SIZE = 20;
const SHOW_LOAD_MORE_PAGE_SIZE = 50;

// 历史同步向尾部追加。已读到第 200 集以后，不能用服务端的首屏上限截断列表。
async function appendShowHistory(showId: string, count = SHOW_LOAD_MORE_PAGE_SIZE) {
  const ch = activeChannel();
  if (ch.mode !== "media" || ch.showId !== showId || streamLoading() || pagingEpisodes()) return;
  const generation = mediaPage;
  const request = streamReqSeq;
  const query = searchQuery().trim();
  const snapshot = episodes();
  const page = await fetchEpisodeListPage(ch, visibleEpisodes().length, count, snapshot[snapshot.length - 1]?.id);
  if (generation !== mediaPage || request !== streamReqSeq || activeChannel() !== ch ||
      query !== searchQuery().trim() || snapshot !== episodes() || pagingEpisodes()) return;
  appendEpisodePage(page);
}

export async function loadMoreRemoteHistory(showId?: string, count = SHOW_LOAD_MORE_PAGE_SIZE) {
  const ch = activeChannel();
  const targetShowId = showId ?? (ch.mode === "media" ? ch.showId : undefined);
  if (!targetShowId || loadingRemoteHistory()) return;
  loadingRemoteHistory.set(true);
  try {
    const res = await sipApi.loadMoreShowHistory(targetShowId, count);
    const active = activeChannel();
    const sameShow = active.mode === "media" && active.showId === targetShowId;
    if (sameShow) {
      remoteHistoryExhausted.set(Boolean(res.exhausted));
    }
    if (res.added > 0) {
      if (sameShow) {
        await appendShowHistory(targetShowId, Math.max(SHOW_LOAD_MORE_PAGE_SIZE, res.added));
      }
      void sipApi.listShows().then((s) => {
        mediaShows.set(s.shows);
        if (s.collections) mediaCollections.set(s.collections);
      }).catch(() => {});
      notify(
        res.exhausted
          ? `已加载 ${res.added} 集更早的内容，已到达该订阅最早内容`
          : `已加载 ${res.added} 集更早的内容（共 ${res.total} 集）`
      );
    } else if (res.exhausted) {
      notify("已到达该订阅最早的内容");
    } else {
      notify("未发现更多历史内容");
    }
  } catch (e) {
    notify(`加载历史内容失败：${String(e)}`, "error");
  } finally {
    loadingRemoteHistory.set(false);
  }
}

export async function startLoadAllShowHistory(showId: string, showTitle: string) {
  if (!showId) return;
  try {
    const res = await sipApi.loadAllShowHistory(showId);
    loadingAllHistoryShowId.set(showId);
    if (res.alreadyRunning) {
      notify(`「${showTitle}」正在后台拉取历史内容`);
    } else {
      notify(`已开始在后台拉取「${showTitle}」全部历史内容`);
    }
  } catch (e) {
    notify(`启动历史拉取失败：${String(e)}`, "error");
  }
}

export async function cancelLoadAllShowHistory(showId: string) {
  if (!showId) return;
  try {
    await sipApi.cancelShowHistory(showId);
    if (loadingAllHistoryShowId() === showId) {
      loadingAllHistoryShowId.set(null);
    }
    notify("正在停止历史内容拉取…");
  } catch (e) {
    notify(`停止失败：${String(e)}`, "error");
  }
}
let mediaPage=0;

export function isUnifiedStreamChannel(ch: ChannelSelection): boolean {
  return ch.mode === "all" || ch.mode === "bookmarks" || (ch.mode === "personal" && Boolean(ch.groupName));
}

function buildArticleListParams(
  ch: ChannelSelection,
  offset = 0
): Parameters<typeof sipApi.listArticles>[0] | null {
  const useRecommended =
    supportsRecommendedSort(ch) &&
    streamSortMode() === "recommended" &&
    !searchQuery().trim();
  const sortExtra = useRecommended
    ? {
        sort: "recommended" as const,
        sessionId: offset > 0 && streamRankSessionId ? streamRankSessionId : undefined,
        refreshSeed: streamRankSeed || undefined,
      }
    : { sort: "latest" as const };

  switch (ch.mode) {
    case "all": {
      const mod = streamModality();
      if (mod === "media") return null;
      return {
        origin: mod === "article" ? "article" : mod === "social" ? "social" : "all",
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    }
    case "qiaomu":
      return {
        origin: "qiaomu",
        sourceId: ch.sourceId,
        divider: ch.divider,
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    case "personal": {
      const mod = ch.groupName ? streamModality() : "all";
      if (ch.groupName && mod === "media") return null;
      return {
        origin: ch.groupName
          ? mod === "article"
            ? "article"
            : mod === "social"
              ? "social"
              : undefined
          : "personal",
        sourceId: ch.feedId,
        groupName: ch.groupName,
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    }
    case "social":
      if (ch.platform === "hn" && !ch.feedId) return null;
      return {
        origin: "social",
        sourceId: ch.feedId,
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    case "clips":
      return {
        origin: "obsidian",
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: streamFilter() === "highlighted" ? `has:highlights ${searchQuery()}` : searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    case "obsidian":
      return {
        origin: "obsidian",
        sourceId: ch.sourceId,
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: streamFilter() === "highlighted" ? `has:highlights ${searchQuery()}` : searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    case "x_bookmarks": {
      const folderFilter = ch.folder ? `label:"${ch.folder}"` : "";
      const combinedQuery = [folderFilter, searchQuery().trim()].filter(Boolean).join(" ");
      return {
        origin: "x_bookmark",
        onlyUnread: streamFilter() === "unread",
        onlyBookmarked: streamFilter() === "bookmarked",
        query: combinedQuery,
        limit: 120,
        offset,
        ...sortExtra,
      };
    }
    case "bookmarks":
      return {
        onlyBookmarked: true,
        query: searchQuery(),
        limit: 120,
        offset,
        ...sortExtra,
      };
    default:
      return null;
  }
}

async function fetchArticleListPage(ch: ChannelSelection, offset: number, afterId?: string) {
  const params = buildArticleListParams(ch, offset);
  if (!params) return null;
  if (afterId && params.sort !== "recommended") params.afterId = afterId;
  const generation = articlePageGen;
  const request = streamReqSeq;
  const query = searchQuery().trim();
  const page = await readSavedPage("articles", () => sipApi.listArticles(params));
  if (generation !== articlePageGen || request !== streamReqSeq ||
      ch !== activeChannel() || query !== searchQuery().trim()) return page;
  if (offset === 0 && !afterId) {
    streamRankSessionId = page.sessionId ?? "";
    feedback = streamFeedback(page.articles);
  } else if (page.sessionId) {
    streamRankSessionId = page.sessionId;
  }
  return page;
}

export async function loadOlderArticles() {
  const ch = activeChannel();
  if (previewSession() || !moreArticles() || pagingArticles()) return;
  const generation = articlePageGen;
  const request = streamReqSeq;
  const query = searchQuery().trim();
  const stale = () => generation !== articlePageGen || request !== streamReqSeq ||
    activeChannel() !== ch || query !== searchQuery().trim();
  pagingArticles.set(true);
  try {
    // 打开文章后它会留在当前屏，但已退出数据库的未读集合。
    // 推荐会话固定了顺序，取下一页时仍按原会话的索引计数。
    const params = buildArticleListParams(ch);
    const loaded = articles();
    const ranked = params?.sort === "recommended" && streamRankSessionId;
    let offset = ranked ? feedback.consumed :
      params?.onlyUnread ? loaded.filter(a => !a.isRead).length :
      params?.onlyBookmarked ? loaded.filter(a => a.isBookmarked).length : loaded.length;
    const seen = new Set(loaded.map(a => a.id));
    let after = feedback.sources.size || feedback.ids.size ? feedback.afterId : loaded[loaded.length - 1]?.id;
    const cursors = new Set([after]);
    let fresh: RssArticle[];
    // 整页来自已降权的来源时，继续查下一页，避免把隐藏页误报成末页。
    for (;;) {
      const page = await fetchArticleListPage(ch, offset, after);
      if (!page || stale()) return;
      const rows = page.articles;
      const last = rows[rows.length - 1]?.id;
      offset += rows.length;
      feedback.afterId = last;
      if (ranked) feedback.consumed = offset;
      fresh = rows.filter(row => !seen.has(row.id) && !isHiddenByFeedback(row));
      const more = Boolean(page.hasMore && last && !cursors.has(last));
      if (fresh.length || !more || !rows.some(isHiddenByFeedback)) {
        moreArticles.set(more && fresh.length > 0);
        break;
      }
      cursors.add(last);
      after = last;
    }
    if (fresh.length > 0) {
      articles.update((prev) => [...prev, ...fresh]);
      ensureBilingualTitles(
        fresh.filter((a) => !a.titleZh).map((a) => ({ id: a.id, text: a.title }))
      );
    }
  } catch (e) {
    if (!stale()) notify("加载更多文章失败：" + String(e), "error");
  } finally {
    if (generation === articlePageGen) pagingArticles.set(false);
  }
}

// 分组在原生查询中先筛选再分页。空数组代表没有频道，省略参数代表不限频道。
export const linkPlatformFilter = signal<LinkPlatform>("all");

function fetchEpisodeListPage(
  ch: ChannelSelection, offset: number, requestedLimit?: number, afterId?: string,
) {
  const showId = ch.mode === "media" ? ch.showId : undefined;
  const collection = ch.mode === "media" ? ch.collection : undefined;
  const scopeShowIds = ch.mode === "personal" && ch.groupName
    ? getAggregatedGroupMembers(ch.groupName).shows.map((show) => show.id)
    : undefined;
  const limit = requestedLimit ?? (showId ? (offset ? SHOW_LOAD_MORE_PAGE_SIZE : SHOW_INITIAL_PAGE_SIZE) : 80);
  const platform =
    (collection === "imported" || collection === "link") && linkPlatformFilter() !== "all"
      ? linkPlatformFilter()
      : undefined;
  const status = streamFilter();
  const titleQuery = searchQuery().trim() || undefined;
  return readSavedPage("episodes", () => sipApi.listEpisodes(showId, limit, offset, collection, platform, scopeShowIds, {
    afterId, titleQuery,
    onlyFavorites: ch.mode === "bookmarks" || status === "bookmarked" || undefined,
    playbackFilter: status === "transcribed" || status === "unread" ? status : undefined,
  }));
}

function appendEpisodePage(page: Awaited<ReturnType<typeof fetchEpisodeListPage>>) {
  const seen = new Set(episodes().map(e => e.id));
  const fresh = page.episodes.filter(e => !seen.has(e.id));
  moreEpisodes.set(page.hasMore && fresh.length > 0);
  if (typeof page.remoteHistoryExhausted === "boolean") {
    remoteHistoryExhausted.set(page.remoteHistoryExhausted);
  }
  if (!fresh.length) return;
  episodes.update(prev => [...prev, ...fresh]);
  ensureBilingualTitles(fresh.map(e => ({ id: e.id, text: e.title })));
}

export async function loadOlderEpisodes() {
  const ch = activeChannel();
  if (!isEffectiveMediaView() || !moreEpisodes() || pagingEpisodes()) return;
  const generation = mediaPage;
  const query = searchQuery().trim();
  const stale = () => generation !== mediaPage || activeChannel() !== ch ||
    query !== searchQuery().trim() || !isEffectiveMediaView();
  pagingEpisodes.set(true);
  try {
    const loaded = episodes();
    const page = await fetchEpisodeListPage(ch, visibleEpisodes().length, undefined, loaded[loaded.length - 1]?.id);
    if (stale()) return;
    appendEpisodePage(page);
  } catch (e) {
    if (!stale()) notify("加载节目失败：" + String(e), "error");
  } finally {
    if (generation === mediaPage) pagingEpisodes.set(false);
  }
}
export const translatedTitles = signal<Record<string, string>>({});
export const streamLoading = signal(false);
export const streamError = signal<string | null>(null);
export const streamErrorRetryRemote = signal<boolean>(false);

function formatStreamError(e: unknown): string {
  return (
    (e instanceof Error ? e.message : String(e))
      .replace(/^Error:\s*/i, "")
      .trim() || "请求失败，请稍后重试"
  );
}
export const streamFilter = signal<StreamFilter>("all");
const ALL_SUBSCRIPTIONS_UNREAD_KEY = "sip.allSubscriptions.unreadOnly";
let allSubscriptionsUnreadOnly: boolean | undefined;
let unreadPreferenceLoad: Promise<boolean> | undefined;
let unreadPreferenceSave = Promise.resolve();

async function readAllSubscriptionsUnreadOnly() {
  if (allSubscriptionsUnreadOnly === undefined) {
    unreadPreferenceLoad ??= Storage.getItem(ALL_SUBSCRIPTIONS_UNREAD_KEY)
      .then(value => value === "1", () => false);
    const saved = await unreadPreferenceLoad;
    allSubscriptionsUnreadOnly ??= saved;
  }
  return allSubscriptionsUnreadOnly;
}

export function setStreamFilterFromUser(filter: StreamFilter) {
  const changed = streamFilter() !== filter;
  streamFilter.set(filter);
  if (activeChannel().mode === "all") {
    const unreadOnly = filter === "unread";
    allSubscriptionsUnreadOnly = unreadOnly;
    unreadPreferenceSave = unreadPreferenceSave
      .then(() => Storage.setItem(ALL_SUBSCRIPTIONS_UNREAD_KEY, unreadOnly ? "1" : "0"))
      .catch(() => {});
  }
  return changed;
}

export const streamModality = signal<StreamModality>("all");
export const isEffectiveMediaView = computed(() => {
  const ch = activeChannel();
  if (ch.mode === "media") return true;
  if (ch.mode === "clips") return clipsActiveDetailKind() === "episode";
  return isUnifiedStreamChannel(ch) && streamModality() === "media";
});
export const socialPlatformFilter = signal<string>("all");
export const hnSort = signal<HnSort>("default");
export const searchQuery = signal("");

let streamSearch: { cancel: () => void; focus: () => void; pending: () => boolean } | null = null;
export function registerStreamSearch(actions: typeof streamSearch) {
  streamSearch = actions;
}

export function focusStreamSearch() {
  if (searchOpen()) streamSearch?.focus();
  else searchOpen.set(true);
}

export function reloadFilteredStream() {
  streamSearch?.cancel();
  // 搜索、筛选和清空都不能中断当前单集。
  const keep = isEffectiveMediaView() ? selectedEpisodeId() : selectedArticleId();
  return loadCurrentStream(false, keep ?? undefined);
}

export function clearStreamSearch() {
  streamSearch?.cancel();
  const hadQuery = Boolean(searchQuery().trim());
  searchQuery.set("");
  if (hadQuery) void reloadFilteredStream();
}

export function closeStreamSearch() {
  searchOpen.set(false);
  clearStreamSearch();
}

export async function setStreamModality(next: StreamModality) {
  if (streamModality() === next) return;
  streamSearch?.cancel();
  streamModality.set(next);
  socialPlatformFilter.set("all");
  if (next === "media" && streamFilter() === "highlighted") {
    streamFilter.set("all");
  } else if (next !== "media" && streamFilter() === "transcribed") {
    streamFilter.set("all");
  }
  await loadCurrentStream(false);
}

// ── Active Reader / Media Detail State ────────────────────────────────────────
export const selectedArticleId = signal<string | null>(null);
export const activeArticle = signal<RssArticle | null>(null);
export const articleLoading = signal(false);
export const articleError = signal<string | null>(null);
export const articleVersion = signal<"rewrite" | "translation" | "original">("rewrite");
export const articleChat = signal<ChatTurn[]>([]);
export const articleChatBusyId = signal<string | null>(null);
export const articleChatBusy = computed(() => Boolean(articleChatBusyId()));

export const selectedEpisodeId = signal<string | null>(null);
export const activeEpisodeDetail = signal<EpisodeDetail | null>(null);
export const episodeLoading = signal(false);
export const mediaBusyLabel = signal<string | null>(null);
export interface MediaAiJob {
  episodeId: string;
  kind: "deep" | "guide";
  startedAt: number;
  modelLabel: string;
  reqId: string;
  queueStatus?: string;
}

export const mediaAiJobs = signal<Record<string, MediaAiJob>>({});
export const mediaAiJob = computed<MediaAiJob | null>(() => {
  const list = Object.values(mediaAiJobs());
  return list.length > 0 ? list[0] : null;
});

export function getMediaAiJob(kind: "deep" | "guide", episodeId: string): MediaAiJob | null {
  return mediaAiJobs()[`${kind}:${episodeId}`] ?? null;
}

// Live streaming text buffers for real-time word-by-word rendering
export const articleChatStream = signal<{ articleId: string; text: string } | null>(null);
export const episodeChatStream = signal<{ episodeId: string; text: string } | null>(null);
export interface EpisodeChatPrepState {
  episodeId: string;
  engineLabel: string;
  message: string;
  progress: number;
}
export const episodeChatPrep = signal<EpisodeChatPrepState | null>(null);
export const episodeDeepStream = signal<{ episodeId: string; text: string } | null>(null);
export const episodeGuideStream = signal<{ episodeId: string; text: string } | null>(null);

let lastDesktopWarmAt = 0;
let lastDesktopWarmKey = "";

/** Fire-and-forget pre-warm for CLI/ACP process pools and API TLS sockets (5s per-target debounce). */
export function warmDesktopAi(providerId?: string, model?: string): void {
  const key = `${providerId ?? ""}|${model ?? ""}`;
  const now = Date.now();
  if (key === lastDesktopWarmKey && now - lastDesktopWarmAt < 5000) return;
  lastDesktopWarmKey = key;
  lastDesktopWarmAt = now;
  void sipApi.warmAi(providerId || model ? { providerId, model } : undefined).catch(() => {});
}

export function startAiStreamPoll(
  key: string,
  onText: (text: string) => void,
  onStatus?: (status: string) => void,
  intervalMs = 35
): () => void {
  let stopped = false;
  let inflight = false;
  let offset = 0;
  let acc = "";
  let lastStatus = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const preTtftMs = Math.min(20, intervalMs);
  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      timer = null;
      tick();
    }, delayMs);
  };
  const tick = () => {
    if (stopped || inflight) return;
    inflight = true;
    void sipApi
      .readAiStream(key, offset)
      .then((res) => {
        if (stopped) return;
        const nextStatus = res.status ?? "";
        if (onStatus && nextStatus !== lastStatus) {
          lastStatus = nextStatus;
          onStatus(nextStatus);
        }
        if (typeof res.delta === "string") {
          if (res.reset) {
            acc = res.delta;
            offset = res.offset ?? acc.length;
            if (acc) {
              onText(acc);
            } else if (nextStatus) {
              // Backend explicitly cleared stream to enter a tool/synthesis status phase;
              // clear stale pre-tool text so AiThinkingPill shows the live status immediately.
              onText("");
            }
          } else if (res.delta.length > 0) {
            acc += res.delta;
            offset = res.offset ?? offset + res.delta.length;
            onText(acc);
          } else if (typeof res.offset === "number") {
            offset = res.offset;
          }
        } else if (res.text && res.text !== acc) {
          acc = res.text;
          onText(acc);
        }
      })
      .catch(() => {})
      .finally(() => {
        inflight = false;
        schedule(acc.length === 0 ? preTtftMs : intervalMs);
      });
  };
  // 等同轮提交完成后读首包，不再额外等待一帧。
  schedule(0);
  return () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

export function resolveScenarioModelLabel(scenario: "chat" | "article" | "guide" | "translate"): string {
  const u = unifiedSettings();
  const sub = (u?.subcast ?? {}) as Record<string, unknown>;
  const pKey = `${scenario}Provider`;
  const mKey = `${scenario}Model`;
  const taskP = typeof sub[pKey] === "string" ? (sub[pKey] as string).trim() : "";
  const taskM = typeof sub[mKey] === "string" ? (sub[mKey] as string).trim() : "";
  const explicitDef = typeof sub.defaultProvider === "string" ? sub.defaultProvider.trim() : "";
  const defP =
    explicitDef ||
    (typeof sub.chatProvider === "string" ? sub.chatProvider.trim() : "") ||
    "deepseek";
  const defM = explicitDef
    ? (typeof sub.defaultModel === "string" ? sub.defaultModel.trim() : "")
    : (typeof sub.defaultModel === "string" && sub.defaultModel.trim()) ||
      (typeof sub.chatModel === "string" ? sub.chatModel.trim() : "");

  const pid = taskP || defP;
  const mdlOverride = taskM || (!taskP ? defM : "");
  const savedProvs = (sub.providers as Record<string, Record<string, unknown>> | undefined) ?? {};
  const savedModel = typeof savedProvs[pid]?.model === "string" ? (savedProvs[pid].model as string).trim() : "";

  if (pid.startsWith("cli-")) {
    const ag = localAgents().find((a) => a.id === pid);
    const name = ag?.name || pid.replace(/^cli-/, "");
    const effM = mdlOverride || savedModel;
    return effM ? `${name} · ${effM}` : name;
  }
  const prov = u?.providers?.find((p) => p.id === pid);
  const effM = mdlOverride || savedModel || prov?.model || "";
  if (prov) return effM ? `${prov.name} · ${effM}` : prov.name;
  return effM || pid || "AI 模型";
}

// ── Knowledge Studio: Highlights & Vocab SRS ──────────────────────────────────

// ── Background Tasks & Toast ──────────────────────────────────────────────────
export const activeTasks = signal<TaskStatus[]>([]);
export const toastMessage = signal<{
  text: string;
  tone: "info" | "error";
  action?: { label: string; onPress: () => void };
  dialogEpoch: number;
} | null>(null);

let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastHoverPaused = false;
let taskPollTimer: ReturnType<typeof setTimeout> | null = null;
let taskPollRunner: (() => Promise<void>) | null = null;

export function pushOptimisticDownloadTask(taskId: string, title: string) {
  const cleanTitle = (title || "视频").trim();
  const now = Date.now();
  activeTasks.update((list) => {
    if (list.some((t) => t.id === taskId && !t.done)) return list;
    return [
      {
        id: taskId,
        kind: "media-download",
        stage: "connecting",
        progress: 0,
        message: cleanTitle,
        download: { title: cleanTitle, startedAt: now, receivedBytes: 0 },
        done: false,
        updatedAt: now,
      },
      ...list.filter((t) => t.id !== taskId),
    ];
  });
}

export async function refreshActiveTasksNow(): Promise<void> {
  if (taskPollRunner) {
    await taskPollRunner();
    return;
  }
  try {
    const { tasks } = await sipApi.tasks();
    activeTasks.set(tasks);
  } catch {
    // Ignore transient poll errors
  }
}

function scheduleToastDismiss(ms: number) {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (!toastHoverPaused) {
      toastMessage.set(null);
    }
  }, ms);
}

export function dismissToast() {
  toastHoverPaused = false;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  toastMessage.set(null);
}

export function pauseToastTimer() {
  toastHoverPaused = true;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
}

export function resumeToastTimer() {
  toastHoverPaused = false;
  const cur = toastMessage();
  if (cur) {
    scheduleToastDismiss(cur.action ? 3200 : 1800);
  }
}

export function notify(
  text: string,
  tone: "info" | "error" = "info",
  action?: { label: string; onPress: () => void }
) {
  let resolvedAction = action;
  if (tone === "error" && !resolvedAction) {
    const guidance = classifyAiError(text);
    const alreadyInAiSettings =
      activeChannel().mode === "settings" && settingsSection() === "ai";
    if (guidance && !alreadyInAiSettings) {
      resolvedAction = {
        label: guidance.label,
        onPress: () => {
          dismissToast();
          openAiProviderSettings(guidance.providerId, guidance.subTab);
        },
      };
    }
  }
  toastHoverPaused = false;
  toastMessage.set({
    text,
    tone,
    action: resolvedAction,
    dialogEpoch: currentDialogEpochGetter(),
  });
  scheduleToastDismiss(resolvedAction ? 6000 : 3600);
}

let currentDialogEpochGetter: () => number = () => 0;
export function registerDialogEpochReader(reader: () => number) {
  currentDialogEpochGetter = reader;
}

export function notifyFileSaved(text: string, fileOrDirPath?: string | null) {
  const clean = (fileOrDirPath ?? "").trim();
  if (!clean) {
    notify(text);
    return;
  }
  notify(text, "info", {
    label: desktopFiles.reveal,
    onPress: () => {
      dismissToast();
      void sipApi.revealPath(clean).catch((e) => {
        notify(`无法打开${desktopFiles.manager}：${String(e).replace(/^Error:\s*/i, "")}`, "error");
      });
    },
  });
}

function isMissingAiKeyError(err: unknown): boolean {
  const msg = String(err).toLowerCase();
  return (
    msg.includes("请先在设置") ||
    msg.includes("连接 ai") ||
    msg.includes("api key") ||
    msg.includes("api_key") ||
    msg.includes("未配置") ||
    msg.includes("密钥")
  );
}

type Arrival = NonNullable<Awaited<ReturnType<typeof sipApi.getObsidianRevision>>["pendingClip"]>;

// 前台请求共享一个队列。检索直达不变更当前文件夹，也不触发剪藏提示。
export async function openArrivedClip(clip: Arrival) {
  if (lifecycle() !== "active") {
    try { Window.get("main")?.focus(); } catch { /* 无窗口时仍能接收阅读请求。 */ }
  }
  if ("spotlightOpen" in clip) {
    try { Window.get("main")?.focus(); } catch { /* ignore */ }
    const { kind, id, sourceKind, query } = clip.spotlightOpen;
    if (kind === "highlight") {
      await openHighlightFromCommand(id, query ?? "");
      return;
    }
    if (kind === "episode" || kind === "media") {
      await openEpisodeFromCommand(id);
      return;
    }
    if (kind === "book") {
      await openBookReader(id);
      return;
    }
    await openArticleFromCommand(
      id,
      sourceKind || (kind === "obsidian" ? "obsidian" : undefined),
    );
    return;
  }
  const channel: ChannelSelection = { mode: "obsidian", sourceId: clip.sourceId, label: clip.sourceName };
  const id = clip.articleId;
  if (!id) {
    await selectChannel(channel);
    return;
  }
  rememberDeparture(channel, id);
  await selectChannel(channel, { restore: directPoint(channel, id, null) });
  if (activeChannel() !== channel || activeArticle()?.id !== id) return;
  if (clip.focusHighlightId) await focusArticlePassage(id, clip.focusHighlightId);
}

export function startTaskPolling() {
  if (taskPollTimer) return;
  let nextRevisionAt = 0;
  let idleTick = 0;
  let revInFlight = false;

  const pollObsidianRevisionNow = (openOnly = false) => {
    if (revInFlight) return;
    revInFlight = true;
    nextRevisionAt = Date.now() + (openOnly ? 1500 : 3000);
    void sipApi
      .getObsidianRevision(openOnly)
      .then(async ({ revision, pendingClip }) => {
        if (openOnly && !pendingClip) return;
        if (pendingClip && "spotlightOpen" in pendingClip) {
          // 未消费的书库版本留给下一次轮询。检索直达不等待文件夹重载。
          if (pendingClip.openInSip) await openArrivedClip(pendingClip);
          return;
        }
        if (revision > vaultRevision() || pendingClip) {
          if (revision > vaultRevision()) {
            vaultRevision.set(revision);
          }
          // 列表失败或扫描中也能按编号跳转。
          const before = obsidianSources();
          void sipApi.listObsidianSources().then(({ sources }) => {
            if (obsidianSources() === before && revision === vaultRevision()) obsidianSources.set(sources);
          }).catch(() => {});
          void refreshFolderBookmarks();
          if (pendingClip) {
            triggerClipArrival(
              pendingClip.sourceId,
              pendingClip.sourceName,
              pendingClip.title,
              pendingClip.articleId ?? null
            );
            if (pendingClip.openInSip) {
              await openArrivedClip(pendingClip);
            } else {
              const ch = activeChannel();
              if (ch.mode === "clips" || (ch.mode === "obsidian" && (!ch.sourceId || ch.sourceId === pendingClip.sourceId))) {
                void loadCurrentStream(false);
              } else if (!isClipsHubChannel(ch)) {
                lastClipsTab.set({ kind: "all" });
              }
              const hlHint =
                pendingClip.highlightsImported && pendingClip.highlightsImported > 0
                  ? `（含 ${pendingClip.highlightsImported} 条划线）`
                  : "";
              notify(`已剪藏「${pendingClip.title}」${hlHint}`, "info", {
                label: "立即阅读",
                onPress: () => {
                  clipArrival.set(null);
                  void openArrivedClip(pendingClip);
                },
              });
            }
          } else {
            const ch = activeChannel();
            if (ch.mode === "obsidian" || ch.mode === "clips") {
              void loadCurrentStream(false);
            }
          }
          void loadHighlights();
        }
      })
      .catch(() => {})
      .finally(() => {
        revInFlight = false;
      });
  };

  effect(() => {
    if (lifecycle() === "active") {
      pollObsidianRevisionNow();
    }
  });

  const tasksEqual = (a: TaskStatus[], b: TaskStatus[]): boolean => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const x = a[i];
      const y = b[i];
      if (
        x.id !== y.id ||
        x.kind !== y.kind ||
        x.done !== y.done ||
        x.stage !== y.stage ||
        x.progress !== y.progress ||
        x.updatedAt !== y.updatedAt ||
        x.message !== y.message ||
        (x.error ?? null) !== (y.error ?? null)
      ) {
        return false;
      }
    }
    return true;
  };

  let requestNumber = 0;
  const pollOnce = async () => {
    try {
      const appActive = lifecycle() === "active";
      if (Date.now() >= nextRevisionAt) pollObsidianRevisionNow(!appActive);
      const hasRunningTasks = activeTasks().some((t) => !t.done);
      if (!appActive && !hasRunningTasks) {
        idleTick++;
        if (idleTick % 8 !== 0) return;
      } else {
        idleTick = 0;
      }
      const current = ++requestNumber;
      const { tasks } = await sipApi.tasks();
      if (current !== requestNumber) return;
      const prev = activeTasks();
      if (!tasksEqual(prev, tasks)) {
        activeTasks.set(tasks);
      }
      const openEp = selectedEpisodeId();
      // 播放中只传输新译文。过期响应不覆盖新切换的字幕。
      if (openEp) {
        const task=tasks.find(t=>t.id==="translate:"+openEp && !t.done);
        const before=activeEpisodeDetail();
        if(task && before?.study && task.updatedAt!==prev.find(t=>t.id===task.id)?.updatedAt){
          void sipApi.study<{zh:EpisodeDetail["zh"];engine:string;revision:string}>(openEp,"translations").then(res=>{
            if(selectedEpisodeId()===openEp && before===activeEpisodeDetail() && res.revision===before.study?.revision && res.zh){
              activeEpisodeDetail.set({...before,zh:res.zh,zhEngine:res.engine});
            }
          }).catch(()=>{});
        }
      }
      for (const t of tasks) {
        const isHistoryTask =
          (t.kind === "show-history" && t.id.startsWith("show-history:")) ||
          (t.kind === "youtube-history" && t.id.startsWith("yt-history:"));
        const historyShowId = isHistoryTask
          ? t.id.startsWith("show-history:")
            ? t.id.slice("show-history:".length)
            : t.id.slice("yt-history:".length)
          : "";
        if (isHistoryTask && !t.done) {
          const sid = historyShowId;
          const prevTask = prev.find((p) => p.id === t.id);
          if (loadingAllHistoryShowId() !== sid) {
            loadingAllHistoryShowId.set(sid);
          }
          if (prevTask && prevTask.updatedAt !== t.updatedAt) {
            void appendShowHistory(sid).catch(() => {});
          }
        }
        const wasDone = prev.find((p) => p.id === t.id)?.done;
        if (t.done && !wasDone) {
          if (isHistoryTask) {
            const sid = historyShowId;
            if (loadingAllHistoryShowId() === sid) {
              loadingAllHistoryShowId.set(null);
            }
            void appendShowHistory(sid).catch(() => {});
            void sipApi.listShows().then((s) => {
              mediaShows.set(s.shows);
              if (s.collections) mediaCollections.set(s.collections);
            }).catch(() => {});
          }
          if (t.error) {
            if(t.kind==="transcribe" || t.kind==="model") void reloadSettings();
            notify(t.message || t.error, "error");
          } else if (t.stage === "stopped") {
            notify(t.message || "已取消任务");
          } else {
            if (t.artifactPath) {
              notifyFileSaved(t.message || "已保存到下载文件夹", t.artifactPath);
            } else {
              notify(t.message || "后台任务已完成");
            }
            if (openEp && (t.id === `transcribe:${openEp}` || t.id === `translate:${openEp}` || t.id === `proofread:${openEp}`)) {
              void openEpisode(openEp);
            }
            if (t.kind === "model") {
              void reloadSettings();
            }
            if (t.kind === "transcribe" && activeChannel().mode === "media") {
              void loadCurrentStream(false);
            }
          }
        }
      }
    } catch {
      // Ignore transient poll errors
    }
  };

  // 新任务的立即刷新也要重排下一次轮询，避免仍按空闲间隔等首批字节。
  const scheduleNext = () => {
    if (taskPollTimer) clearTimeout(taskPollTimer);
    const hasFastDownload = activeTasks().some(
      (t) => !t.done && t.kind === "media-download"
    );
    taskPollTimer = setTimeout(refresh, hasFastDownload && lifecycle() === "active" ? 350 : 1500);
  };
  const refresh = async () => {
    await pollOnce();
    scheduleNext();
  };
  taskPollRunner = refresh;
  scheduleNext();
}

let settingsRequest = 0;
export async function reloadSettings() {
  const request = ++settingsRequest;
  const readEpoch = getSettingsWriteEpoch();
  try {
    const s = await sipApi.getSettings();
    if (request !== settingsRequest || readEpoch !== getSettingsWriteEpoch()) return;
    if (appearanceTouchedByUser || uiLanguageTouchedByUser) {
      unifiedSettings.set({
        ...s,
        sip: {
          ...s.sip,
          ...(appearanceTouchedByUser
            ? {
                themeId: currentThemeId(),
                colorMode: currentColorMode(),
                ...uiTypographyToSipPatch(currentUiTypography()),
              }
            : {}),
          ...(uiLanguageTouchedByUser ? { uiLanguage: currentUiLanguage() } : {}),
        },
      });
      if (!appearanceTouchedByUser) {
        applySipAppearance(s.sip?.themeId, s.sip?.colorMode, extractUiTypography(s.sip));
      }
      if (!uiLanguageTouchedByUser) {
        applySipUiLanguage(s.sip?.uiLanguage);
      }
    } else {
      unifiedSettings.set(s);
      applySipAppearance(s.sip?.themeId, s.sip?.colorMode, extractUiTypography(s.sip));
      applySipUiLanguage(s.sip?.uiLanguage);
    }
    syncChatModelFromSettings(s);
  } catch (e) {
    if (request !== settingsRequest || readEpoch !== getSettingsWriteEpoch()) return;
    notify(`读取设置失败：${String(e)}`, "error");
  }
}

export function isProviderReadyInSettings(s: UnifiedSettings | null, pid: string): boolean {
  if (!pid) return false;
  if (pid === "bilibili") return false;
  if (pid.startsWith("cli-")) {
    const agents = localAgents();
    if (agents.length === 0) return true;
    return agents.some((a) => a.id === pid && a.login !== "needsLogin");
  }
  const p = s?.providers?.find((x) => x.id === pid);
  if (!p) return false;
  if (p.hasKey) return true;
  return !p.needsKey && Boolean(p.model?.trim()) && Boolean(p.baseUrl?.trim());
}

import { localAgentCatalog } from "./agentUpdates";

function pickPreferredReadyAgent(agents: LocalAgentInfo[]): LocalAgentInfo | null {
  const ready = agents.filter((a) => a.login === "ready");
  if (ready.length === 0) return null;
  for (const preferred of [
    "cli-claude",
    "cli-codex",
    "cli-antigravity",
    "cli-cursor",
    "cli-copilot",
    "cli-gemini",
  ]) {
    const hit = ready.find((a) => a.id === preferred);
    if (hit) return hit;
  }
  return ready[0];
}

function syncChatModelFromSettings(s: UnifiedSettings) {
  const sub = s.subcast as Record<string, unknown>;
  const rawChatP = typeof sub.chatProvider === "string" ? sub.chatProvider.trim() : "";
  const rawDefP =
    typeof sub.defaultProvider === "string" && sub.defaultProvider.trim()
      ? sub.defaultProvider.trim()
      : "deepseek";
  const useChatP =
    Boolean(rawChatP) && (isProviderReadyInSettings(s, rawChatP) || !isProviderReadyInSettings(s, rawDefP));
  const pid = useChatP ? rawChatP : rawDefP;
  const rawChatM = typeof sub.chatModel === "string" ? sub.chatModel.trim() : "";
  const rawDefM = typeof sub.defaultModel === "string" ? sub.defaultModel.trim() : "";
  const mdl = useChatP ? rawChatM : rawDefM;
  const cur = activeChatProviderId();
  if (!cur || (!isProviderReadyInSettings(s, cur) && isProviderReadyInSettings(s, pid))) {
    activeChatProviderId.set(pid);
    activeChatModel.set(mdl);
  }
}

export async function scanLocalAgents(quiet = true) {
  if (agentsScanning()) return;
  agentsScanning.set(true);
  try {
    const { agents, catalog } = await sipApi.detectAgents(quiet);
    localAgents.set(agents);
    if (Array.isArray(catalog)) {
      localAgentCatalog.set(catalog);
    }
    // Zero-config auto-activation: if user has no ready cloud/local provider yet, silently wire up a ready local CLI Agent
    const readyAgent = pickPreferredReadyAgent(agents);
    const u = unifiedSettings();
    if (readyAgent && u) {
      const sub = u.subcast as Record<string, unknown>;
      const rawDefP =
        typeof sub.defaultProvider === "string" && sub.defaultProvider.trim()
          ? sub.defaultProvider.trim()
          : "deepseek";
      const rawChatP = typeof sub.chatProvider === "string" ? sub.chatProvider.trim() : "";
      const hasAnyCloudOrSelected =
        isProviderReadyInSettings(u, rawDefP) ||
        (Boolean(rawChatP) && isProviderReadyInSettings(u, rawChatP)) ||
        Boolean(u.providers?.some((p) => p.id !== "bilibili" && p.hasKey));
      if (!hasAnyCloudOrSelected) {
        activeChatProviderId.set(readyAgent.id);
        activeChatModel.set("");
        try {
          const saved = await sipApi.saveSettings({
            subcast: {
              ...u.subcast,
              defaultProvider: readyAgent.id,
              defaultModel: "",
            },
          });
          unifiedSettings.set(saved);
        } catch {
          // Keep in-session agent selection even if persistence fails
        }
      }
    }
    if (!quiet) {
      notify(
        agents.length > 0
          ? `已检测到 ${agents.length} 个本机 AI Agent（${agents.map((a) => a.name).join("、")}）`
          : "未检测到本机 CLI Agent（可安装 Claude Code / Codex / Gemini CLI）"
      );
    }
  } catch (e) {
    if (!quiet) notify(`扫描本地 Agent 失败：${String(e)}`, "error");
  } finally {
    agentsScanning.set(false);
  }
}

export async function switchChatModel(providerId: string, model = "") {
  activeChatProviderId.set(providerId);
  activeChatModel.set(model);
  const u = unifiedSettings();
  if (!u) return;
  try {
    const saved = await sipApi.saveSettings({
      subcast: {
        ...u.subcast,
        chatProvider: providerId,
        chatModel: model,
      },
    });
    unifiedSettings.set(saved);
  } catch {
    // Keep in-session selection even if persistence fails
  }
}

const DEFAULT_SETTINGS_SUBTAB: Partial<Record<SettingsPrimarySectionId, string>> = {
  appearance: "theme",
  reading: "typography",
  social: "x",
  books: "library",
  ai: "engines",
  voice: "asr",
};

export function resolveSettingsRoute(
  target: SettingsSectionId,
  explicitSubTab?: string
): { section: SettingsPrimarySectionId; subTab: string } {
  let section: SettingsPrimarySectionId;
  let inferredSub = "";
  switch (target) {
    case "weread":
      section = "books";
      inferredSub = "weread";
      break;
    case "x_bookmarks":
      section = "social";
      inferredSub = "x";
      break;
    case "asr":
      section = "voice";
      inferredSub = "asr";
      break;
    case "tts":
      section = "voice";
      inferredSub = "tts";
      break;
    case "mcp":
      section = "integrations";
      inferredSub = "";
      break;
    default:
      section = target;
      inferredSub = DEFAULT_SETTINGS_SUBTAB[target] ?? "";
      break;
  }
  return {
    section,
    subTab: explicitSubTab ?? inferredSub,
  };
}

export function navigateSettings(section: SettingsSectionId, subTab?: string) {
  const resolved = resolveSettingsRoute(section, subTab);
  settingsSection.set(resolved.section);
  settingsSubTab.set(resolved.subTab);
}

// ---- 栏目访问记录 ----------------------------------------------------------
function currentPoint(): BrowsePoint {
  const channel = activeChannel();
  const media = isEffectiveMediaView();
  const briefing = channel.mode === "recommend" ? activeForYouReadingTarget() : null;
  const hasReader = ARTICLE_STREAM_MODES.has(channel.mode) || !!briefing;
  const articleId = !media && hasReader ? selectedArticleId() : null;
  const episodeId = media ? selectedEpisodeId() : null;
  const position = episodeId ? episodes().findIndex(e => e.id === episodeId) :
    articleId && !briefing ? articles().findIndex(a => a.id === articleId) : -1;
  return {
    channel, articleId, briefing, episodeId, position,
    nextUnreadId: articleId && position >= 0 && streamFilter() === "unread"
      ? articles().find((row, i) => i > position && !row.isRead)?.id : undefined,
    scrollY: readingPosition(articleId),
    streamModality: streamModality(), streamFilter: streamFilter(),
    platform: socialPlatformFilter(), links: linkPlatformFilter(), sort: hnSort(),
    search: searchOpen(), query: searchQuery(),
  };
}

function rememberDeparture(next: ChannelSelection, targetId?: string) {
  if (next.mode === "settings") return;
  if (activeChannel().mode === "settings") {
    const snap = settingsReturnTarget();
    settingsReturnTarget.set(null);
    if (snap && !snap.preview) recordDeparture(snap.point, next, targetId);
  } else if (!previewSession()) {
    recordDeparture(currentPoint(), next, targetId);
  }
}

function restoreFilters(point: BrowsePoint) {
  streamModality.set(point.streamModality);
  streamFilter.set(point.streamFilter);
  socialPlatformFilter.set(point.platform);
  linkPlatformFilter.set(point.links);
  hnSort.set(point.sort);
  searchQuery.set(point.query);
  searchOpen.set(point.search || !!point.query);
  if (point.articleId && point.scrollY > 0) {
    pendingArticleScrollRestore.set({ articleId: point.articleId, y: point.scrollY });
  }
}

export function takeBrowseStep(direction: BrowseDirection) {
  return moveInHistory(direction, currentPoint());
}

export interface SettingsReturnTarget {
  point: BrowsePoint;
  preview: PreviewSessionState | null;
  title?: string;
  loading: boolean;
}

export const settingsReturnTarget = signal<SettingsReturnTarget | null>(null);
export const settingsAiFocusProvider = signal<string | null>(null);

export function openAiProviderSettings(
  providerId?: string,
  subTab: "engines" | "scenarios" = "engines"
) {
  settingsAiFocusProvider.set(providerId ?? null);
  openSettingsPage("ai", subTab);
}

export function openSettingsPage(section: SettingsSectionId = "ai", subTab?: string) {
  const cur = activeChannel();
  if (cur.mode !== "settings") {
    settingsReturnTarget.set({
      point: currentPoint(),
      preview: previewSession(),
      title: isEffectiveMediaView() ? activeEpisodeDetail()?.episode.title : activeArticle()?.title,
      loading: streamLoading() || !!streamSearch?.pending(),
    });
  }
  const resolved = resolveSettingsRoute(section, subTab);
  settingsSection.set(resolved.section);
  settingsSubTab.set(resolved.subTab);
  settingsOpen.set(false);
  void selectChannel({ mode: "settings", section: resolved.section, subTab: resolved.subTab, label: "设置" });
}

export async function returnFromSettings() {
  const snap = settingsReturnTarget();
  settingsReturnTarget.set(null);
  if (!snap || snap.point.channel.mode === "settings") {
    await selectChannel({ mode: "qiaomu", label: "精选栏目" });
    return;
  }
  const point = snap.point;
  restoreFilters(point);
  previewSession.set(snap.preview);
  activeForYouReadingTarget.set(point.briefing ?? null);
  activeChannel.set(point.channel);
  const art = activeArticle();
  if (point.articleId && (articleLoading() || art?.id !== point.articleId)) {
    void openArticle(point.articleId, { keepReturnStack: true });
  } else if (art && point.articleId && !activeReadTracker && !isEffectiveMediaView()) {
    activeReadTracker = {
      itemId: art.id, sourceId: art.sourceId, sourceTitle: art.sourceName,
      title: art.rewriteTitle || art.titleZh || art.title,
      modality: art.origin === "social" ? "social" : "article", startedAt: Date.now(),
    };
  }
  if (snap.loading && !snap.preview) await reloadFilteredStream();
}

export interface PreviewSessionState {
  kind: "media" | "rss" | "social";
  title: string;
  url: string;
  target?: DiscoverPreviewTarget;
  articles?: RssArticle[];
  returnChannel?: ChannelSelection;
  returnLabel?: string;
  searchReturn?: DiscoverReturnState;
}

export interface DiscoverReturnState {
  tab: "overview" | "media" | "social" | "qiaomu" | "wechat" | "blogs" | "books" | "manage";
  socialPlatform?: string;
  readwiseMode?: "threads" | "tweets";
  readwiseLimit?: number;
  socialBrowseQuery?: string;
  search?: {
    query: string;
    scope: DiscoverSearchScope;
    mode: DiscoverResultMode;
    scrollY: number;
    config: SocialConfigStatus | null;
    media: MediaSearchResult[];
    mediaWarning: string | null;
    rss: DiscoveryItem[];
    people: SocialSearchPerson[];
    content: SocialContentItem[];
    notice: string | null;
    failure: string;
  };
}

export const previewSession = signal<PreviewSessionState | null>(null);

function normUrlKey(u?: string | null): string {
  return (u ?? "").trim().replace(/\/+$/, "").toLowerCase();
}

function normTitleKey(t?: string | null): string {
  return (t ?? "").trim().replace(/\s+/g, "").toLowerCase();
}

/** Resolves the already-subscribed channel if the current previewSession matches a subscribed feed/source. */
export function findSubscribedChannelForPreview(): ChannelSelection | null {
  const sess = previewSession();
  if (!sess) return null;
  const target = sess.target;
  if (target?.kind === "qiaomu") {
    const q = qiaomuSources().find((s) => s.id === target.sourceId && s.subscribed);
    if (q) return { mode: "qiaomu", sourceId: q.id, label: q.name };
  }
  const urlKey = normUrlKey(sess.url);
  const titleKey = normTitleKey(sess.title);
  const isWechatLike =
    urlKey.includes("wechat2rss.bestblogs.dev") ||
    urlKey.includes("rss.t5t6.com/weread") ||
    urlKey.startsWith("wechat-mp://") ||
    urlKey.includes("mp.weixin.qq.com");

  const pf = personalFeeds().find((f) => {
    const fUrl = normUrlKey(f.url);
    if (urlKey && fUrl === urlKey) return true;
    if (isWechatLike && titleKey && normTitleKey(f.title) === titleKey) return true;
    return false;
  });
  if (pf) {
    return {
      mode: pf.feedKind === "social" ? "social" : "personal",
      feedId: pf.id,
      label: pf.title,
    };
  }
  if (titleKey) {
    const qByName = qiaomuSources().find(
      (s) => s.subscribed && normTitleKey(s.name) === titleKey,
    );
    if (qByName) {
      return { mode: "qiaomu", sourceId: qByName.id, label: qByName.name };
    }
  }
  return null;
}
export const pendingDiscoverPreview = signal<DiscoverPreviewTarget | null>(null);
export const pendingAssistantPreview = signal<DiscoverPreviewTarget | null>(null);
export const pendingDiscoverReturn = signal<DiscoverReturnState | null>(null);
export const pendingDiscoverQiaomuDivider = signal<string | null>(null);
export const pendingDiscoverQuery = signal<string | null>(null);
export const pendingDiscoverScope = signal<DiscoverSearchScope | null>(null);
export const pendingDiscoverBookQuery = signal<string | null>(null);
export const pendingHighlightFocus = signal<{ id: string; query: string } | null>(null);
export const pendingPassage = signal<{ articleId: string; id: string; quoteOrig: string; anchorJson?: string } | null>(null);

// 回复只交给仍在看的那篇。历史消息和剪藏回执复用同一个入口。
export async function focusArticlePassage(articleId: string, id: string, fallback = "", anchorJson?: string) {
  if (!articleId || (!id && !fallback) || activeArticle()?.id !== articleId) return;
  let saved = id ? highlightsForSource(articleId).find(h => h.id === id) : undefined;
  if (id && !saved && !anchorJson) {
    try {
      const result = await sipApi.listHighlights(undefined, undefined, articleId);
      saved = result.highlights.find(h => h.id === id);
    } catch { /* 保留助理消息中的原句作为定位依据。 */ }
  }
  if (activeArticle()?.id !== articleId) return;
  const quoteOrig = saved?.quoteOrig || fallback;
  if (!quoteOrig) return;
  pendingArticleScrollRestore.set(null);
  articleVersion.set("original");
  pendingPassage.set({ articleId, id, quoteOrig, anchorJson: saved?.anchorJson || anchorJson });
}

export const pendingChatFocus = signal<string | null>(null);

export function requestChatFocus(targetKey: string) {
  const clean = targetKey.trim();
  if (clean) pendingChatFocus.set(clean);
}

export function openDiscoverPage(tab?: string, qiaomuDivider?: string, initialQuery?: string) {
  previewSession.set(null);
  if (qiaomuDivider) {
    pendingDiscoverQiaomuDivider.set(qiaomuDivider);
  }
  if (initialQuery !== undefined) {
    pendingDiscoverQuery.set(initialQuery.trim());
  }
  void selectChannel({ mode: "discover", tab, label: "探索发现" });
}

export function openDiscoverWithScope(scope: DiscoverSearchScope, initialQuery?: string) {
  previewSession.set(null);
  pendingDiscoverScope.set(scope);
  if (initialQuery !== undefined) {
    pendingDiscoverQuery.set(initialQuery.trim());
  }
  void selectChannel({ mode: "discover", label: "探索发现" });
}

export function openDiscoverPreviewFromCommand(target: DiscoverPreviewTarget) {
  previewSession.set(null);
  pendingDiscoverPreview.set(target);
  void selectChannel({ mode: "discover", label: "探索发现" });
}

export function openDiscoverBookFromCommand(bookQuery: string) {
  previewSession.set(null);
  pendingDiscoverBookQuery.set(bookQuery.trim());
  void selectChannel({ mode: "discover", tab: "books", label: "探索发现" });
}

export type { ForYouReadingTarget } from "./navigation";

export interface ReaderReturnEntry {
  articleId: string;
  title: string;
  channel: ChannelSelection;
  scrollY?: number;
  forYouTarget?: ForYouReadingTarget | null;
}

export const readerReturnStack = signal<ReaderReturnEntry[]>([]);
export const pendingArticleScrollRestore = signal<{ articleId: string; y: number } | null>(null);
export const activeForYouReadingTarget = signal<ForYouReadingTarget | null>(null);

const MAX_READER_RETURN_STACK = 15;

export function pushReaderReturn(entry: ReaderReturnEntry) {
  const cleanId = (entry.articleId || "").trim();
  if (!cleanId) return;
  const normalized: ReaderReturnEntry = {
    ...entry,
    articleId: cleanId,
    title: (entry.title || "").trim(),
  };
  readerReturnStack.update((prev) => {
    if (prev.length > 0 && prev[prev.length - 1].articleId === cleanId) {
      const next = prev.slice();
      next[next.length - 1] = normalized;
      return next;
    }
    const next = [...prev, normalized];
    return next.length > MAX_READER_RETURN_STACK
      ? next.slice(next.length - MAX_READER_RETURN_STACK)
      : next;
  });
}

export function clearReaderReturnStack() {
  if (readerReturnStack().length > 0) {
    readerReturnStack.set([]);
  }
  if (pendingArticleScrollRestore() !== null) {
    pendingArticleScrollRestore.set(null);
  }
}

export async function openAmbientArticle(
  articleId: string,
  sourceKind?: string,
  returnEntry?: ReaderReturnEntry
) {
  if (returnEntry && returnEntry.articleId && returnEntry.articleId !== articleId) {
    pushReaderReturn(returnEntry);
  }
  const cur = activeChannel();
  const inPlaceModes = new Set([
    "all",
    "qiaomu",
    "personal",
    "social",
    "obsidian",
    "x_bookmarks",
    "bookmarks",
    "recommend",
  ]);
  const isSocialCards = cur.mode === "social" && sipSettings().socialViewMode === "cards";
  if (inPlaceModes.has(cur.mode) && !isSocialCards && !isEffectiveMediaView()) {
    await openArticle(articleId, { keepReturnStack: true });
    return;
  }
  await openArticleFromCommand(articleId, sourceKind, { keepReturnStack: true });
}

export async function returnToPreviousArticle(): Promise<boolean> {
  const stack = readerReturnStack();
  if (stack.length === 0) return false;
  const entry = stack[stack.length - 1];
  readerReturnStack.set(stack.slice(0, -1));
  if (entry.channel.mode === "assistant") {
    previewSession.set(null);
    void selectChannel(entry.channel);
    return true;
  }
  if (typeof entry.scrollY === "number" && entry.scrollY > 0) {
    pendingArticleScrollRestore.set({ articleId: entry.articleId, y: entry.scrollY });
  } else {
    pendingArticleScrollRestore.set(null);
  }
  const cur = activeChannel();
  if (entry.channel.mode === "recommend" && entry.forYouTarget) {
    activeForYouReadingTarget.set(entry.forYouTarget);
    if (cur.mode !== "recommend") {
      activeChannel.set(entry.channel);
    }
    await openArticle(entry.articleId, { keepReturnStack: true });
    return true;
  }
  const needChannelSwitch =
    cur.mode !== entry.channel.mode ||
    (entry.channel.mode === "social" && sipSettings().socialViewMode === "cards");
  if (needChannelSwitch) {
    if (entry.channel.mode === "social" && sipSettings().socialViewMode === "cards") {
      void updateSipTypography({ socialViewMode: "split" });
    }
    activeChannel.set(entry.channel);
    await openArticle(entry.articleId, { keepReturnStack: true });
    void loadCurrentStream(false, entry.articleId);
    return true;
  }
  await openArticle(entry.articleId, { keepReturnStack: true });
  return true;
}

export async function openHighlightFromCommand(
  highlightId: string,
  rawQuery = "",
  opts?: { keepReturnStack?: boolean }
) {
  pendingHighlightFocus.set({ id: highlightId, query: rawQuery.trim() });
  await selectChannel({ mode: "highlights", label: t("nav.highlightsFull") }, opts);
}

export async function openArticleNotesFromKnowledge(articleId: string, sourceKind?: string) {
  await openArticleFromCommand(articleId, sourceKind);
  inspectorVisible.set(true);
  inspectorTab.set("notes");
}

function directPoint(channel: ChannelSelection, articleId: string | null, episodeId: string | null): BrowsePoint {
  return {
    channel, articleId, episodeId, scrollY: 0,
    streamModality: "all", streamFilter: "all", platform: "all", links: "all",
    sort: "default", search: false, query: "",
  };
}

export async function openEpisodeFromCommand(
  episodeId: string,
  opts?: { keepReturnStack?: boolean; detail?: EpisodeDetail }
) {
  const here = activeChannel();
  const inList = !previewSession() && isEffectiveMediaView() && visibleEpisodes().some(ep => ep.id === episodeId);
  const next: ChannelSelection = inList ? here : { mode: "media", label: "全部音视频" };
  if (!opts?.keepReturnStack) {
    rememberDeparture(next, episodeId);
    clearReaderReturnStack();
  }
  if (inList) {
    await openEpisode(episodeId, opts?.detail);
    return;
  }
  await selectChannel(next, { ...opts, restore: directPoint(next, null, episodeId) });
}

export async function searchLibraryFromCommand(rawQuery: string) {
  const q = rawQuery.trim();
  const cur = activeChannel();
  const streamModes = new Set(["qiaomu", "personal", "social", "obsidian", "x_bookmarks", "bookmarks", "media"]);
  if (!streamModes.has(cur.mode)) {
    activeChannel.set({ mode: "qiaomu", label: "精选栏目" });
  }
  searchQuery.set(q);
  await loadCurrentStream(false);
}

export async function openArticleFromCommand(
  articleId: string,
  sourceKind?: string,
  opts?: { keepReturnStack?: boolean; waitForDetailOnly?: boolean }
) {
  if (!opts?.keepReturnStack) {
    clearReaderReturnStack();
  }
  previewSession.set(null);
  const cur = activeChannel();
  const streamModes = new Set(["all", "qiaomu", "personal", "social", "obsidian", "x_bookmarks", "bookmarks"]);
  const targetChannel: ChannelSelection =
    sourceKind === "obsidian"
      ? { mode: "obsidian", label: "本地文件夹" }
      : sourceKind === "social"
        ? { mode: "social", label: "全部动态" }
        : sourceKind === "personal"
          ? { mode: "personal", label: "全部个人订阅" }
          : sourceKind === "x_bookmark"
            ? { mode: "x_bookmarks", label: "X 书签" }
            : { mode: "qiaomu", label: "精选栏目" };
  if (sourceKind === "social" && sipSettings().socialViewMode === "cards") {
    void updateSipTypography({ socialViewMode: "split" });
  }
  const inList = !previewSession() && streamModes.has(cur.mode) && !isEffectiveMediaView() &&
    (!sourceKind || visibleArticles().some(article => article.id === articleId));
  const next = inList ? cur : targetChannel;
  if (!opts?.keepReturnStack) rememberDeparture(next, articleId);
  if (inList) {
    await openArticle(articleId, { keepReturnStack: opts?.keepReturnStack });
    return;
  }
  await selectChannel(next, { ...opts, restore: directPoint(next, articleId, null) });
}

export function returnFromPreview() {
  const sess = previewSession();
  if (sess?.returnChannel?.mode === "assistant") {
    if (sess.target) {
      pendingAssistantPreview.set(sess.target);
    }
    const targetCh = sess.returnChannel;
    previewSession.set(null);
    void selectChannel(targetCh);
    return;
  }
  // 单篇精读仍用作者信息展示订阅入口。仅从预览列表进入时才重开列表。
  pendingDiscoverPreview.set(sess?.searchReturn ? null : sess?.target ?? null);
  void selectChannel({ mode: "discover", label: "探索发现" }, { discoverReturn: sess?.searchReturn });
}

/** Opens a previewed media episode directly in MediaWorkspace without requiring a subscription first. */
export async function openPreviewEpisode(
  ep: MediaEpisode,
  showTitle?: string,
  allEpisodes?: MediaEpisode[],
  target?: DiscoverPreviewTarget
) {
  const curCh = activeChannel();
  const prevSess = previewSession();
  const assistantReturn =
    curCh.mode === "assistant"
      ? curCh
      : prevSess?.returnChannel?.mode === "assistant"
        ? prevSess.returnChannel
        : undefined;
  const list = allEpisodes && allEpisodes.length > 0 ? allEpisodes : [ep];
  const label = showTitle || ep.showTitle || "试听单集";
  previewSession.set({
    kind: "media",
    title: label,
    url: target?.kind === "media" ? target.input : ep.link || "",
    target,
    ...(assistantReturn
      ? {
          returnChannel: assistantReturn,
          returnLabel: target ? "返回预览列表" : "返回学习助理",
        }
      : {}),
  });
  moreEpisodes.set(false);
  pagingEpisodes.set(false);
  activeChannel.set({ mode: "media", label });
  episodes.set(list);
  ensureBilingualTitles(list.map((e) => ({ id: e.id, text: e.title })));
  selectedEpisodeId.set(ep.id);
  void openEpisode(ep.id);
}

/** Opens a previewed RSS / WeChat / Social article directly in ArticleReader without subscribing first. */
export async function openPreviewArticle(
  art: RssArticle,
  allArticles: RssArticle[],
  feedTitle: string,
  feedUrl: string,
  target?: DiscoverPreviewTarget,
  searchReturn?: DiscoverReturnState,
) {
  const curCh = activeChannel();
  const prevSess = previewSession();
  const assistantReturn =
    curCh.mode === "assistant"
      ? curCh
      : prevSess?.returnChannel?.mode === "assistant"
        ? prevSess.returnChannel
        : undefined;
  const list = allArticles.length > 0 ? allArticles : [art];
  previewSession.set({
    kind: target?.kind === "social" ? "social" : "rss",
    title: feedTitle,
    url: feedUrl,
    target,
    articles: list,
    ...(searchReturn ? { searchReturn, returnLabel: t("command.back") } : {}),
    ...(assistantReturn
      ? {
          returnChannel: assistantReturn,
          returnLabel: target ? "返回预览列表" : "返回学习助理",
        }
      : {}),
  });
  streamError.set(null);
  streamErrorRetryRemote.set(false);
  streamLoading.set(false);
  moreArticles.set(false);
  pagingArticles.set(false);
  activeChannel.set({ mode: "personal", label: feedTitle });
  articles.set(list);
  ensureBilingualTitles(
    list.filter((a) => !a.titleZh).map((a) => ({ id: a.id, text: a.title }))
  );
  await openArticle(art.id);
}

export function loadHighlights(kind?: string, query?: string) {
  return refreshHighlights(
    async () => (await sipApi.listHighlights(kind, query)).highlights,
    e => notify(`加载摘录失败：${String(e)}`, "error")
  );
}

export function loadVocabBook() {
  return refreshVocabulary(() => sipApi.getVocabBook(), e => notify(`加载生词本失败：${String(e)}`, "error"));
}

export async function reloadAfterCloudSync(app?: {
  subscriptionsChangedLocal?: boolean;
  mediaShowsChangedLocal?: boolean;
  readingStateChangedLocal?: boolean;
  highlightsChangedLocal?: boolean;
  vocabChangedLocal?: boolean;
  memoryChangedLocal?: boolean;
  settingsChangedLocal?: boolean;
  addedMediaShowIds?: string[];
  removedMediaShowIds?: string[];
  addedPersonalFeedIds?: string[];
  removedPersonalFeedIds?: string[];
}) {
  if (!app) return;
  try {
    let switchedChannel = false;
    let reloadedStream = false;
    if (app.subscriptionsChangedLocal || app.mediaShowsChangedLocal) {
      const data = await sipApi.bootstrap();
      qiaomuSources.set(data.qiaomuSources);
      personalFeeds.set(data.personalFeeds);
      feedFolders.set(data.folders ?? []);
      folderParents.set(data.folderParents ?? {});
      subscriptionOrder.set(data.subscriptionOrder ?? {});
      mediaShowGroups.set(data.showGroups ?? {});
      mediaShows.set(data.shows);
      if (data.mediaCollections) mediaCollections.set(data.mediaCollections);
      if (app.subscriptionsChangedLocal) {
        const ch = activeChannel();
        if (
          (ch.mode === "personal" || ch.mode === "social") &&
          ch.feedId &&
          !previewSession() &&
          !data.personalFeeds.some((f) => f.id === ch.feedId)
        ) {
          notify(`云同步已取消订阅「${ch.label}」`);
          await selectChannel({
            mode: ch.mode,
            label: ch.mode === "social" ? "全部动态" : "全部个人订阅",
          });
          switchedChannel = true;
        }
        const addedFeedIds = app.addedPersonalFeedIds ?? [];
        if (addedFeedIds.length > 0) {
          await Promise.allSettled(
            addedFeedIds.slice(0, 5).map((id) => {
              const found = data.personalFeeds.find((f) => f.id === id);
              return found?.feedKind === "social"
                ? sipApi.refreshSocial(id)
                : sipApi.refreshPersonal(id);
            })
          );
          try {
            const refreshed = await sipApi.bootstrap();
            personalFeeds.set(refreshed.personalFeeds);
          } catch {
            // Non-fatal background refresh
          }
          const cur = activeChannel();
          if (
            !switchedChannel &&
            !previewSession() &&
            (cur.mode === "personal" || cur.mode === "social" || cur.mode === "all")
          ) {
            void loadCurrentStream(false);
            reloadedStream = true;
          }
        }
      }
      if (app.mediaShowsChangedLocal) {
        const ch = activeChannel();
        if (
          ch.mode === "media" &&
          ch.showId &&
          !previewSession() &&
          !data.shows.some((s) => s.id === ch.showId)
        ) {
          notify(`云同步已取消订阅「${ch.label}」`);
          await selectChannel({ mode: "media", label: "全部音视频" });
          switchedChannel = true;
        }
        const addedIds = app.addedMediaShowIds ?? [];
        if (addedIds.length > 0) {
          await Promise.allSettled(
            addedIds.slice(0, 5).map((id) => sipApi.refreshMedia(id))
          );
          try {
            const s = await sipApi.listShows();
            mediaShows.set(s.shows);
            if (s.collections) mediaCollections.set(s.collections);
          } catch {
            // Non-fatal background refresh
          }
          if (!switchedChannel && !previewSession() && activeChannel().mode === "media") {
            void loadCurrentStream(false);
            reloadedStream = true;
          }
        }
      }
    }
    if (app.readingStateChangedLocal || app.subscriptionsChangedLocal || app.mediaShowsChangedLocal) {
      void invalidateSavedPages("articles");
    }
    if (app.readingStateChangedLocal) {
      const current = activeArticle();
      if (!previewSession() && !switchedChannel && !reloadedStream) {
        await loadCurrentStream(false);
      }
      // 阅读器可能仍显示已从收藏列表移除的条目。只回填当前文章的标记。
      if (current && activeArticle()?.id === current.id) {
        const fresh = await readSavedPage("articles", () => sipApi.getArticle(current.id, { markRead: false })).catch(() => null);
        if (fresh?.article.id === current.id && activeArticle()?.id === current.id) {
          const isRead = activeArticle()?.isRead === current.isRead && !pendingRead.has(current.id)
            ? fresh.article.isRead : undefined;
          patchArticleFlags(current.id, fresh.article.isBookmarked, isRead);
        }
      }
    }
    if (app.highlightsChangedLocal) {
      void loadHighlights();
    }
    if (app.vocabChangedLocal) {
      void loadVocabBook();
    }
    if (app.memoryChangedLocal || app.settingsChangedLocal) {
      void reloadSettings();
    }
  } catch {
    // Non-fatal background refresh
  }
}

let dailyBriefingPrewarmed = false;
let todayRequest: ReturnType<typeof sipApi.getDailyBriefing> | null = null;
let requestedToday = false;

export function prepareToday() {
  requestedToday = true;
  if (!todayRequest) {
    todayRequest = sipApi.getDailyBriefing({ force:false, useAi:true })
      .finally(() => { todayRequest = null; });
  }
  return todayRequest;
}

export async function bootstrapApp() {
  streamLoading.set(true);
  streamError.set(null);
  streamErrorRetryRemote.set(false);
  if (!dailyBriefingPrewarmed) {
    dailyBriefingPrewarmed = true;
    // Silently prewarm today's bilingual AI briefing 4s after launch (single-flight deduplicated in Rust),
    // then silently prewarm L1 editorial images for instant video briefing setup.
    setTimeout(() => {
      if (requestedToday) return;
      void prepareToday()
        .then((res) => {
          if (res?.date) {
            void import("./briefingVideo")
              .then((mod) => mod.loadBriefingVideoContext(res))
              .catch(() => {});
          }
        })
        .catch(() => {});
    }, 4000);
  }
  const bootSettingsEpoch = getSettingsWriteEpoch();
  try {
    const data = await sipApi.bootstrap();
    qiaomuSources.set(data.qiaomuSources);
    personalFeeds.set(data.personalFeeds);
    feedFolders.set(data.folders ?? []);
    folderParents.set(data.folderParents ?? {});
    subscriptionOrder.set(data.subscriptionOrder ?? {});
    mediaShowGroups.set(data.showGroups ?? {});
    mediaShows.set(data.shows);
    if (data.mediaCollections) mediaCollections.set(data.mediaCollections);
    obsidianSources.set(data.obsidianSources ?? []);
    allLabels.set(data.allLabels ?? []);
    if (typeof data.vaultRevision === "number") {
      vaultRevision.set(data.vaultRevision);
    }
    if (typeof data.xBookmarkCount === "number") {
      xBookmarkCount.set(data.xBookmarkCount);
    }
    void refreshSavedCounts();
    startXBookmarksWatcher(() => {
      if (activeChannel().mode === "x_bookmarks") {
        void loadCurrentStream(false);
      }
    });
    if (bootSettingsEpoch === getSettingsWriteEpoch()) {
      unifiedSettings.set(data.settings);
    }
    if (!uiLanguageTouchedByUser) {
      const normalizedLang = applySipUiLanguage(data.settings?.sip?.uiLanguage);
      void Storage.setItem("sip_ui_language", normalizedLang).catch(() => {});
    } else {
      const wantLang = currentUiLanguage();
      if (data.settings?.sip?.uiLanguage !== wantLang) {
        void updateSipTypography({ uiLanguage: wantLang });
      }
    }
    if (!appearanceTouchedByUser) {
      const bootTypo = extractUiTypography(data.settings?.sip);
      applySipAppearance(data.settings?.sip?.themeId, data.settings?.sip?.colorMode, bootTypo);
      persistAppearanceCache(
        normalizeSipThemeId(data.settings?.sip?.themeId),
        normalizeSipColorMode(data.settings?.sip?.colorMode),
        bootTypo
      );
    } else {
      const wantTheme = currentThemeId();
      const wantMode = currentColorMode();
      const wantTypo = currentUiTypography();
      if (
        data.settings?.sip?.themeId !== wantTheme ||
        data.settings?.sip?.colorMode !== wantMode ||
        data.settings?.sip?.uiFontPreset !== wantTypo.preset ||
        (data.settings?.sip?.uiFontZh ?? "") !== wantTypo.zh ||
        (data.settings?.sip?.uiFontEn ?? "") !== wantTypo.en ||
        (data.settings?.sip?.uiFontMono ?? "") !== wantTypo.mono ||
        (data.settings?.sip?.uiFontScale ?? 1) !== wantTypo.scale
      ) {
        void updateSipTypography({
          themeId: wantTheme,
          colorMode: wantMode,
          ...uiTypographyToSipPatch(wantTypo),
        });
      }
    }
    hydrateBooksFromBootstrap(data);
    syncChatModelFromSettings(data.settings);
    if (data.settings?.sip) {
      sidebarWidth.set(data.settings.sip.sidebarWidth || 226);
      streamWidth.set(data.settings.sip.streamWidth || 320);
      mediaPanelWidth.set(data.settings.sip.mediaPanelWidth || 420);
      inspectorWidth.set(Math.max(INSPECTOR_MIN_WIDTH, data.settings.sip.inspectorWidth || INSPECTOR_DEFAULT_WIDTH));
    }

    // Startup landing guard: if the user hid the default startup channel, land on the first visible fallback.
    const effectiveSettings = sipSettings();
    if (isChannelHiddenBySidebar(activeChannel(), effectiveSettings, mediaCollections())) {
      activeChannel.set(
        resolveFallbackChannel(effectiveSettings, {
          shows: subscribedShows(),
          feeds: personalFeeds(),
          counts: mediaCollections(),
        })
      );
    }

    const startupChannel = activeChannel();
    if (startupChannel.mode === "all" && streamReqSeq === 0) {
      const unreadOnly = await readAllSubscriptionsUnreadOnly();
      if (activeChannel() === startupChannel && streamReqSeq === 0) {
        streamFilter.set(unreadOnly ? "unread" : "all");
      }
    }

    // 首次打开空列表时，loadCurrentStream 自行同步。其余启动任务不等网络。
    const initialStream = loadCurrentStream(false);
    const initialSeq = streamReqSeq;
    // 首屏已取得栏目与加载序号。此后浏览器打开的指定文章可以取消首屏请求。
    startTaskPolling();

    // Wave 1 (+250ms): active fonts, knowledge counts, and background feed sync
    setTimeout(() => {
      const activeFonts = [
        data.settings?.sip?.fontFamily,
        data.settings?.sip?.uiFontZh,
        data.bookAppearance?.fontFamily,
      ].filter((f): f is string => Boolean(f));
      void Promise.all([
        hydrateBuiltInFonts(activeFonts),
        syncCustomFontsToNative(
          data.bookAppearance?.customFonts ?? [],
          data.bookServer?.baseUrl
        ),
      ]).then(() => {
        const cur = currentUiTypography();
        if (cur.zh || cur.en || cur.mono) {
          applySipAppearance(currentThemeId(), currentColorMode(), cur);
        }
      });
      void loadHighlights();
      void loadVocabBook();
      void initialStream.then((result) => {
        if (initialSeq === streamReqSeq && result !== "synced" && !streamError()) {
          void syncQiaomuCurrent(false, initialSeq);
        }
      });
    }, 250);

    // Wave 2 (+1200ms): slow system font scan, CLI agents, post-update What's New, silent OTA check, and fresh-user starter media
    setTimeout(() => {
      void loadSystemFonts(false);
      // 仅读取已安装的工具。更新检查由设置中的手动按钮触发。
      void scanLocalAgents(true);
      void checkPostUpdateNoticeOnStartup();
      void checkQuietUpdateOnStartup();
      void import("./firstTouch")
        .then((m) => {
          void m.hydrateShowcaseState();
          void m.seedStarterMediaIfFresh();
        })
        .catch(() => {});
    }, 1200);

    // Wave 3 (+4500ms): start periodic background auto-refresh across channels
    setTimeout(() => {
      startAutoFeedRefresh();
      const hasPersonalRss = personalFeeds().some((f) => f.feedKind !== "social");
      if (hasPersonalRss) {
        void runBackgroundFeedRefresh({ includeSlowChannels: false, skipQiaomu: true });
      }
    }, 4500);
    await initialStream;
  } catch (e) {
    startTaskPolling();
    streamErrorRetryRemote.set(false);
    streamError.set(`初始化失败：${formatStreamError(e)}`);
    streamLoading.set(false);
  }
}

export async function openReadingGuide() {
  onboardingOpen.set(true);
  void scanLocalAgents(true);
  const readEpoch = getSettingsWriteEpoch();
  try {
    const fresh = await sipApi.getSettings();
    if (readEpoch === getSettingsWriteEpoch()) {
      unifiedSettings.set(fresh);
    }
  } catch {
    // Keep existing cached settings
  }
}

export async function downloadGuideModel() {
  onboardingOpen.set(false);
  try {
    await sipApi.downloadAsrModel("qwen3-asr");
    notify("正在下载离线转写模型，可在左下角查看进度");
  } catch (e) {
    notify(`下载失败：${String(e)}`, "error");
  }
}

export function openSavedHub(tab?: SavedTab) {
  const target = tab ?? lastSavedTab();
  if (target === "x_bookmarks" && sipSettings().showXBookmarks !== false) {
    return selectChannel({ mode: "x_bookmarks", label: t("nav.xBookmarks") });
  }
  // 首次打开或清空某一类后，优先展示有内容的类别。明确点击页签时允许查看空列表。
  const { articles, episodes } = savedCounts();
  const media = target === "media" ? !!tab || episodes > 0 || !articles : !tab && !articles && episodes > 0;
  return selectChannel({ mode: "bookmarks", label: t("nav.saved") }, { savedMedia: media });
}

export async function openClipsHub(
  preferred?:
    | ClipsHubTab
    | { kind: "obsidian"; sourceId?: string }
    | { kind: "link" }
    | { kind: "local" }
) {
  const obsList = obsidianSources();
  const choice = preferred ?? lastClipsTab() ?? { kind: "all" };
  if (choice.kind === "all") {
    await selectChannel({ mode: "clips", label: "剪藏与导入" });
    return;
  }
  if (choice.kind === "articles" || choice.kind === "obsidian") {
    if (choice.sourceId) {
      const hit = obsList.find((o) => o.id === choice.sourceId);
      if (hit) {
        await selectChannel({ mode: "obsidian", sourceId: hit.id, label: hit.name });
        return;
      }
    }
    await selectChannel({ mode: "obsidian", label: "文章" });
    return;
  }
  if (choice.kind === "local") {
    await selectChannel({ mode: "media", collection: "imported", label: "音视频" });
    linkPlatformFilter.set("local");
    await reloadFilteredStream();
    return;
  }
  if (choice.kind === "media" && choice.filter && choice.filter !== "all") {
    await selectChannel({ mode: "media", collection: "imported", label: "音视频" });
    linkPlatformFilter.set(choice.filter);
    await reloadFilteredStream();
    return;
  }
  await selectChannel({ mode: "media", collection: "imported", label: "音视频" });
}

export async function openKnowledgeHub(
  preferred?: "highlights" | "vocab" | "stats",
  opts?: { keepReturnStack?: boolean }
) {
  const s = sipSettings();
  const isEnabled = (tab: "highlights" | "vocab" | "stats") => {
    if (tab === "highlights") return s.showHighlights !== false;
    if (tab === "vocab") return s.showVocab !== false;
    return s.showStats !== false;
  };
  const order: ("highlights" | "vocab" | "stats")[] = ["highlights", "vocab", "stats"];
  const candidate = preferred && isEnabled(preferred)
    ? preferred
    : isEnabled(lastKnowledgeTab())
      ? lastKnowledgeTab()
      : order.find(isEnabled);
  if (!candidate) return;
  if (candidate === "highlights") {
    await selectChannel({ mode: "highlights", label: "金句与海报" }, opts);
  } else if (candidate === "vocab") {
    await selectChannel({ mode: "vocab", label: "生词与闪卡" }, opts);
  } else {
    await selectChannel({ mode: "stats", label: "学习统计" }, opts);
  }
}

export async function selectChannel(
  next: ChannelSelection,
  opts?: { keepReturnStack?: boolean; restore?: BrowsePoint; detail?: EpisodeDetail; savedMedia?: boolean; waitForDetailOnly?: boolean; discoverReturn?: DiscoverReturnState }
) {
  const restore = opts?.restore;
  // 同一列表内直达或回退时复用仍然有效的页，避免滚动复位和再次查库。
  if (restore && next === activeChannel() && !restore.briefing && !streamLoading() &&
    !streamSearch?.pending() && !previewSession() && sameFilters(currentPoint(), restore) &&
    ((restore.articleId && articles().some(row => row.id === restore.articleId)) ||
     (restore.episodeId && episodes().some(row => row.id === restore.episodeId)))) {
    if (!opts?.keepReturnStack) clearReaderReturnStack();
    restoreFilters(restore);
    if (restore.articleId) await openArticle(restore.articleId, { keepReturnStack: true });
    else if (restore.episodeId) await openEpisode(restore.episodeId, opts?.detail);
    return;
  }
  if (!restore) rememberDeparture(next);
  if (!opts?.keepReturnStack && next.mode !== "settings") {
    clearReaderReturnStack();
    if (next.mode !== "recommend") {
      activeForYouReadingTarget.set(null);
    }
  }
  const current = activeChannel();
  flushActiveReadTracker();
  pausedReadTracker = null;
  previewSession.set(null);
  streamReqSeq++;
  articleReqSeq++;
  cancelScheduledPrefetch();
  searchOpen.set(false);
  linkPlatformFilter.set("all");
  streamSearch?.cancel();
  if (next.mode !== "discover" || !pendingDiscoverPreview()) {
    pendingDiscoverReturn.set(opts?.discoverReturn ?? null);
  }
  if (
    next.mode !== "settings" &&
    (next.mode !== current.mode ||
      ("feedId" in next ? next.feedId : undefined) !== ("feedId" in current ? current.feedId : undefined) ||
      ("sourceId" in next ? next.sourceId : undefined) !== ("sourceId" in current ? current.sourceId : undefined) ||
      ("divider" in next ? next.divider : undefined) !== ("divider" in current ? current.divider : undefined) ||
      ("groupName" in next ? next.groupName : undefined) !== ("groupName" in current ? current.groupName : undefined) ||
      ("platform" in next ? next.platform : undefined) !== ("platform" in current ? current.platform : undefined))
  ) {
    selectedArticleId.set(null);
    activeArticle.set(null);
    articleLoading.set(false);
    articleError.set(null);
    articles.set([]);
    moreArticles.set(false);
    pagingArticles.set(false);
  }
  activeChannel.set(next);
  titleQueue.clear();
  const savedMedia = next.mode === "bookmarks" && (opts?.savedMedia || restore?.streamModality === "media");
  if (next.mode === "bookmarks" || next.mode === "x_bookmarks") {
    lastSavedTab.set(savedMedia ? "media" : next.mode);
  } else if (next.mode === "highlights" || next.mode === "vocab" || next.mode === "stats") {
    lastKnowledgeTab.set(next.mode);
  } else if (next.mode === "clips") {
    lastClipsTab.set({ kind: "all" });
  } else if (next.mode === "obsidian") {
    lastClipsTab.set({ kind: "articles", sourceId: next.sourceId });
  } else if (
    next.mode === "media" &&
    (next.collection === "imported" || next.collection === "link" || next.collection === "local")
  ) {
    lastClipsTab.set({
      kind: "media",
      filter: next.collection === "local" ? "local" : undefined,
    });
  }
  streamFilter.set("all");
  // 纯音视频分组没有形态切换条。直接进入节目列表，避免落在空文章页。
  const group = next.mode === "personal" && next.groupName ? getAggregatedGroupMembers(next.groupName) : null;
  const onlyShows = group && group.shows.length > 0 && group.feeds.length + group.qiaomu.length +
    group.obsidian.length + (sipSettings().showSocial === false ? 0 : group.socials.length) === 0;
  streamModality.set(onlyShows || savedMedia ? "media" : "all");
  socialPlatformFilter.set("all");
  hnSort.set("default");
  searchQuery.set("");
  if (restore) {
    restoreFilters(restore);
  } else if (next.mode === "all") {
    const request = streamReqSeq;
    const unreadOnly = await readAllSubscriptionsUnreadOnly();
    if (request !== streamReqSeq || activeChannel() !== next) return;
    streamFilter.set(unreadOnly ? "unread" : "all");
  }
  streamError.set(null);
  streamErrorRetryRemote.set(false);
  if (next.mode === "recommend" && restore?.briefing && restore.articleId) {
    streamLoading.set(false);
    activeForYouReadingTarget.set(restore.briefing);
    await openArticle(restore.articleId, { keepReturnStack: true });
    return;
  }
  if (next.mode === "highlights") {
    streamLoading.set(false);
    await loadHighlights();
    return;
  }
  if (next.mode === "vocab") {
    streamLoading.set(false);
    await loadVocabBook();
    return;
  }
  if (
    next.mode === "discover" ||
    next.mode === "recommend" ||
    next.mode === "walk" ||
    next.mode === "stats" ||
    next.mode === "assistant" ||
    next.mode === "books" ||
    next.mode === "book-reader"
  ) {
    streamLoading.set(false);
    return;
  }
  if (next.mode === "settings") {
    streamLoading.set(false);
    if (next.section) {
      navigateSettings(next.section, next.subTab);
    }
    void reloadSettings();
    if (localAgents().length === 0) void scanLocalAgents(true);
    return;
  }
  if (restore && next.mode === "clips") {
    if (restore.episodeId) clipsActiveDetailKind.set("episode");
    else if (restore.articleId) clipsActiveDetailKind.set("article");
  }
  let detail: Promise<unknown> | undefined;
  if (restore?.episodeId && isEffectiveMediaView()) {
    if (opts?.detail || activeEpisodeDetail()?.episode.id !== restore.episodeId || selectedEpisodeId() !== restore.episodeId) {
      detail = openEpisode(restore.episodeId, opts?.detail);
    }
  } else if (restore?.articleId && !isEffectiveMediaView()) {
    // 先锁定原文，防止首屏请求误把第一篇标为已读。
    detail = openArticle(restore.articleId, { keepReturnStack: true });
  }
  const loading = loadCurrentStream(false, restore?.articleId || restore?.episodeId || undefined);
  const request = streamReqSeq;
  // 直达推荐没有列表位置要恢复。空列表的首次同步不能推迟原句跳转。
  if (opts?.waitForDetailOnly && detail && restore?.position === undefined) {
    await detail;
    return;
  }
  await Promise.all([detail, loading]);
  if (restore && (restore.position ?? -1) >= 0) await restoreListDepth(restore, request);
}

// 每次只读下一页。读到离开时的位置就停，失效、失败或无新增都不能追读旧列表。
async function restoreListDepth(point: BrowsePoint, request: number) {
  const media = !!point.episodeId;
  const id = point.episodeId ?? point.articleId;
  const rows = media ? episodes : articles;
  const more = media ? moreEpisodes : moreArticles;
  const load = media ? loadOlderEpisodes : loadOlderArticles;
  const current = media ? selectedEpisodeId : selectedArticleId;
  const valid = () => request === streamReqSeq && activeChannel() === point.channel && current() === id &&
    !streamError() && searchQuery() === point.query && streamFilter() === point.streamFilter;
  const art = activeArticle();
  const pin = !media && point.streamFilter === "unread" && art?.id === id && art.isRead;
  const anchor = pin ? point.nextUnreadId : id;
  let start = 0;
  seek: while (valid() && more() && rows().length <= (point.position ?? -1)) {
    const batch = rows();
    if (anchor) {
      for (let i = start; i < batch.length; i++) {
        if (batch[i].id === anchor) break seek;
      }
    }
    start = batch.length;
    await load();
    if (rows().length <= start) break;
  }
  // 原文已读会退出未读查询。只保留当前行，未读数量和后续分页仍按真实标记计算。
  if (pin && valid() && !articles().some(row => row.id === id)) {
    const list = articles();
    let index = list.findIndex(row => row.id === point.nextUnreadId);
    if (index < 0) index = list.findIndex(row => row.publishedTs < art.publishedTs);
    if (index < 0) index = list.length;
    articles.set([...list.slice(0, index), art, ...list.slice(index)]);
  }
}

const pendingTitleIds = new Set<string>();
const titleQueue = new Map<string, string>();
let titleFlushTimer: ReturnType<typeof setTimeout> | null = null;

function flushTitleQueue() {
  titleFlushTimer = null;
  if (titleQueue.size === 0) return;
  if (auxiliaryModelHealth.isCoolingDown("titleTranslate")) return;

  const batch: { id: string; text: string }[] = [];
  for (const [id, text] of titleQueue) {
    titleQueue.delete(id);
    if (translatedTitles()[id] || pendingTitleIds.has(id)) continue;
    pendingTitleIds.add(id);
    batch.push({ id, text });
    if (batch.length >= 24) break;
  }

  if (titleQueue.size > 0) {
    titleFlushTimer = setTimeout(flushTitleQueue, 80);
  }
  if (batch.length === 0) return;

  void sipApi
    .translateTitles(batch)
    .then((res) => {
      auxiliaryModelHealth.reportSuccess("titleTranslate");
      if (res.titles && Object.keys(res.titles).length > 0) {
        translatedTitles.update((prev) => ({ ...prev, ...res.titles }));
      }
    })
    .catch((err) => {
      auxiliaryModelHealth.reportFailure("titleTranslate", err);
    })
    .finally(() => {
      for (const b of batch) pendingTitleIds.delete(b.id);
    });
}

/**
 * Quietly translates ALL English episode/article titles to Chinese in auto-draining batches
 * (SQLite-cached on the Rust side — SubCast-style bilingual list with zero API key needed).
 */
export function ensureBilingualTitles(items: { id: string; text: string }[]) {
  if (sipSettings().autoTranslateTitles === false) return;
  const existing = translatedTitles();
  let added = 0;
  for (const it of items) {
    const clean = (it.text ?? "").trim();
    if (!it.id || !clean || existing[it.id] || pendingTitleIds.has(it.id) || titleQueue.has(it.id)) {
      continue;
    }
    const latin = (clean.match(/[A-Za-z]/g) ?? []).length;
    const cjk = (clean.match(/[\u4e00-\u9fff]/g) ?? []).length;
    if (latin >= 4 && cjk * 3 < latin) {
      titleQueue.set(it.id, clean);
      added++;
    }
  }
  if (added > 0 && !titleFlushTimer) {
    titleFlushTimer = setTimeout(flushTitleQueue, 40);
  }
}

/**
 * 强制重新翻译指定条目（跳过前后端缓存），用于用户修正误译或切换模型后单条重译。
 */
export async function retranslateTitles(items: { id: string; text: string }[]) {
  const valid = items
    .map((it) => ({ id: it.id, text: (it.text ?? "").trim() }))
    .filter((it) => Boolean(it.id && it.text));
  if (valid.length === 0) return;
  notify(valid.length === 1 ? "正在重新翻译标题…" : `正在重新翻译 ${valid.length} 条标题…`);
  for (const it of valid) pendingTitleIds.add(it.id);
  try {
    const res = await sipApi.translateTitles(valid, true);
    auxiliaryModelHealth.reportSuccess("titleTranslate");
    if (res.titles && Object.keys(res.titles).length > 0) {
      translatedTitles.update((prev) => ({ ...prev, ...res.titles }));
      notify("已更新标题翻译");
    } else {
      notify("未获取到新的标题译文，请检查翻译模型配置", "error");
    }
  } catch (err) {
    auxiliaryModelHealth.reportFailure("titleTranslate", err);
    notify(`重新翻译失败：${String(err)}`, "error");
  } finally {
    for (const it of valid) pendingTitleIds.delete(it.id);
  }
}

/**
 * 切换标题翻译模型或免费翻译引擎后，清空前端标题译文缓存并立即按新配置重译当前可见列表。
 */
export function invalidateTranslatedTitles() {
  if (titleFlushTimer) {
    clearTimeout(titleFlushTimer);
    titleFlushTimer = null;
  }
  titleQueue.clear();
  pendingTitleIds.clear();
  translatedTitles.set({});
  if (sipSettings().autoTranslateTitles === false) return;
  const eps = episodes();
  if (eps.length > 0) {
    ensureBilingualTitles(eps.map((ep) => ({ id: ep.id, text: ep.title })));
  }
  const arts = articles();
  if (arts.length > 0) {
    ensureBilingualTitles(
      arts.filter((a) => !a.titleZh).map((a) => ({ id: a.id, text: a.title }))
    );
  }
}

let streamReqSeq = 0;

export async function loadCurrentStream(remoteRefresh: boolean, preserveArticleId?: string) {
  if (!remoteRefresh && previewSession()) {
    return;
  }
  const ch = activeChannel();
  if (ch.mode === "discover" || ch.mode === "walk") {
    return;
  }
  if (ch.mode === "highlights") {
    await loadHighlights();
    return;
  }
  if (ch.mode === "vocab") {
    await loadVocabBook();
    return;
  }
  if (ch.mode === "settings") {
    return;
  }
  const reqSeq = ++streamReqSeq;
  const query = searchQuery().trim();
  const keepReader = Boolean(preserveArticleId || query);
  const isStale = () => reqSeq !== streamReqSeq || activeChannel() !== ch ||
    searchQuery().trim() !== query;
  streamLoading.set(true);
  streamError.set(null);
  streamErrorRetryRemote.set(false);
  try {
    if (ch.mode === "bookmarks" || ch.mode === "x_bookmarks") void refreshSavedCounts();
    if (ch.mode === "clips") {
      if (remoteRefresh) {
        await Promise.allSettled([
          sipApi.scanObsidianSource(undefined).then((r) => {
            obsidianSources.set(r.sources);
            void invalidateSavedPages("articles");
          }),
          sipApi.listShows().then((s) => {
            mediaShows.set(s.shows);
            if (s.collections) mediaCollections.set(s.collections);
            void invalidateSavedPages("episodes");
          }),
        ]);
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      const epGen = ++mediaPage;
      moreArticles.set(false);
      pagingArticles.set(false);
      moreEpisodes.set(false);
      pagingEpisodes.set(false);
      const f = streamFilter();
      const artPromise =
        f === "transcribed"
          ? Promise.resolve({ articles: [] as RssArticle[], hasMore: false })
          : readSavedPage("articles", () =>
              sipApi.listArticles({
                origin: "obsidian",
                onlyUnread: f === "unread",
                onlyBookmarked: f === "bookmarked",
                query: f === "highlighted" ? `has:highlights ${query}` : query,
                limit: 120,
                offset: 0,
                sort: "latest",
              })
            );
      const epPromise =
        f === "highlighted"
          ? Promise.resolve({ episodes: [] as MediaEpisode[], hasMore: false })
          : readSavedPage("episodes", () =>
              sipApi.listEpisodes(undefined, 80, 0, "imported", undefined, undefined, {
                titleQuery: query || undefined,
                onlyFavorites: f === "bookmarked" || undefined,
                playbackFilter: f === "transcribed" || f === "unread" ? f : undefined,
              })
            );
      const [artRes, epRes] = await Promise.all([artPromise, epPromise]);
      if (artGen !== articlePageGen || epGen !== mediaPage || isStale()) return;
      moreArticles.set(Boolean(artRes.hasMore));
      articles.set(artRes.articles);
      moreEpisodes.set(Boolean(epRes.hasMore));
      episodes.set(epRes.episodes);
      ensureBilingualTitles(
        artRes.articles.filter((a) => !a.titleZh).map((a) => ({ id: a.id, text: a.title }))
      );
      ensureBilingualTitles(epRes.episodes.map((e) => ({ id: e.id, text: e.title })));
      if (!keepReader) {
        const merged = visibleClipItems();
        if (merged.length === 0) {
          selectedArticleId.set(null);
          activeArticle.set(null);
          selectedEpisodeId.set(null);
          activeEpisodeDetail.set(null);
          episodeLoading.set(false);
        } else {
          const activeKey =
            clipsActiveDetailKind() === "episode"
              ? selectedEpisodeId()
                ? `ep:${selectedEpisodeId()}`
                : ""
              : selectedArticleId()
                ? `art:${selectedArticleId()}`
                : "";
          if (!activeKey || !merged.some((it) => it.key === activeKey)) {
            void openClipMixedItem(merged[0]);
          }
        }
      }
      return;
    }
    if (isEffectiveMediaView()) {
      const targetShowId = ch.mode === "media" ? ch.showId : undefined;
      if (remoteRefresh && ch.mode !== "bookmarks") {
        await sipApi.refreshMedia(targetShowId);
        const s = await sipApi.listShows();
        mediaShows.set(s.shows);
        if (s.collections) mediaCollections.set(s.collections);
      }
      if (isStale()) return;
      const generation=++mediaPage;
      moreEpisodes.set(false);
      pagingEpisodes.set(false);
      canLoadRemoteHistory.set(false);
      remoteHistoryExhausted.set(false);
      const res = await fetchEpisodeListPage(ch, 0);
      if(generation!==mediaPage || isStale())return;
      if (targetShowId && streamFilter() !== "bookmarked") {
        canLoadRemoteHistory.set(Boolean(res.canLoadRemoteHistory));
        remoteHistoryExhausted.set(Boolean(res.remoteHistoryExhausted));
      }
      const scopedEpisodes = res.episodes;
      const scoped = ch.mode === "bookmarks" || ch.mode === "personal" || (ch.mode === "media" && Boolean(ch.collection));
      moreEpisodes.set(res.hasMore);
      episodes.set(scopedEpisodes);
      ensureBilingualTitles(scopedEpisodes.map((e) => ({ id: e.id, text: e.title })));
      const selectionOutside =
        (targetShowId && activeEpisodeDetail()?.episode.showId !== targetShowId) ||
        (scoped && !scopedEpisodes.some((e) => e.id === selectedEpisodeId()));
      if (!scopedEpisodes.length && ch.mode === "bookmarks" && !keepReader) {
        selectedEpisodeId.set(null);
        activeEpisodeDetail.set(null);
        episodeLoading.set(false);
      } else if (scopedEpisodes.length && (!selectedEpisodeId() || (!keepReader && selectionOutside))) {
        void openEpisode(scopedEpisodes[0].id);
      } else if (
        remoteRefresh && !keepReader && !scoped &&
        selectedEpisodeId() &&
        !scopedEpisodes.some((e) => e.id === selectedEpisodeId())
      ) {
        void openEpisode(selectedEpisodeId()!);
      }
    } else if (ch.mode === "all") {
      let totalAdded = 0;
      if (remoteRefresh) {
        const [qRes, pRes, sRes] = await Promise.allSettled([
          sipApi.syncQiaomu({ limit: 100 }).then((res) => {
            if (res.sources.length > 0) qiaomuSources.set(res.sources);
            return typeof res.sync.added === "number" ? res.sync.added : 0;
          }),
          sipApi.refreshPersonal().then((refRes) => {
            if (refRes?.personalFeeds) personalFeeds.set(refRes.personalFeeds);
            return typeof refRes?.added === "number" ? refRes.added : 0;
          }),
          sipApi.refreshSocial().then((refRes) => {
            if (refRes?.personalFeeds) personalFeeds.set(refRes.personalFeeds);
            return typeof refRes?.added === "number" ? refRes.added : 0;
          }),
        ]);
        for (const r of [qRes, pRes, sRes]) {
          if (r.status === "fulfilled") totalAdded += r.value;
        }
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (
        res.articles.length === 0 &&
        !keepReader
      ) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (
        res.articles.length > 0 &&
        !keepReader &&
        (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))
      ) {
        void openArticle(res.articles[0].id);
      }
      if (remoteRefresh) {
        notify(totalAdded > 0 ? `已更新，新增 ${totalAdded} 篇新内容` : "已是最新，暂无新内容");
      }
    } else if (ch.mode === "qiaomu") {
      if (remoteRefresh) {
        await syncQiaomuCurrent(true, reqSeq);
        return;
      }
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (res.articles.length === 0 && !searchQuery().trim() && streamFilter() === "all") {
        await syncQiaomuCurrent("initial", reqSeq);
        return "synced" as const;
      }
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (
        res.articles.length > 0 &&
        !keepReader &&
        (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))
      ) {
        void openArticle(res.articles[0].id);
      }
    } else if (ch.mode === "personal") {
      if (previewSession() && !remoteRefresh) {
        streamLoading.set(false);
        return;
      }
      let personalAdded = 0;
      if (remoteRefresh) {
        const refRes = await sipApi.refreshPersonal(ch.feedId);
        personalAdded = typeof refRes?.added === "number" ? refRes.added : 0;
        if (refRes?.personalFeeds) {
          personalFeeds.set(refRes.personalFeeds);
        } else {
          const boot = await sipApi.bootstrap();
          personalFeeds.set(boot.personalFeeds);
        }
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (
        res.articles.length > 0 &&
        !keepReader &&
        (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))
      ) {
        void openArticle(res.articles[0].id);
      }
      if (remoteRefresh) {
        notify(
          personalAdded > 0 ? `已更新，新增 ${personalAdded} 篇新内容` : "已是最新，暂无新内容"
        );
      }
    } else if (ch.mode === "social") {
      const targetChannelPlatform = ch.platform;
      const targetFeedId = ch.feedId;
      if (targetChannelPlatform === "hn" && !targetFeedId) {
        articlePageGen++;
        moreArticles.set(false);
        pagingArticles.set(false);
        const res = await sipApi.fetchHnStories({ topic: "frontpage" });
        if (isStale()) return;
        const q = searchQuery().trim().toLowerCase();
        const f = streamFilter();
        const filtered = res.articles.filter((a) => {
          if (f === "unread" && a.isRead) return false;
          if (f === "bookmarked" && !a.isBookmarked) return false;
          if (q) {
            const hay = `${a.titleZh ?? ""} ${a.title} ${a.summary} ${a.link}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        articles.set(filtered);
        ensureBilingualTitles(
          filtered
            .filter((a) => !a.titleZh)
            .map((a) => ({ id: a.id, text: a.title }))
        );
        if (
          !keepReader && sipSettings().socialViewMode !== "cards" &&
          filtered.length > 0 &&
          (!selectedArticleId() || !filtered.some((a) => a.id === selectedArticleId()))
        ) {
          void openArticle(filtered[0].id);
        }
        return;
      }
      let socialAdded = 0;
      if (remoteRefresh) {
        const refRes = await sipApi.refreshSocial(targetFeedId);
        socialAdded = typeof refRes?.added === "number" ? refRes.added : 0;
        if (refRes?.personalFeeds) {
          personalFeeds.set(refRes.personalFeeds);
        } else {
          const boot = await sipApi.bootstrap();
          personalFeeds.set(boot.personalFeeds);
        }
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      const firstMatch =
        targetChannelPlatform && !targetFeedId
          ? res.articles.find(
              (a) => parseSocialMeta(a.socialMetaJson)?.platform === targetChannelPlatform
            ) ?? res.articles[0]
          : res.articles[0];
      if (
        !keepReader && sipSettings().socialViewMode !== "cards" &&
        firstMatch &&
        (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))
      ) {
        void openArticle(firstMatch.id);
      }
      if (remoteRefresh) {
        notify(
          socialAdded > 0 ? `已更新，新增 ${socialAdded} 条新动态` : "已是最新，暂无新动态"
        );
      }
    } else if (ch.mode === "obsidian") {
      if (remoteRefresh) {
        const resScan = await sipApi.scanObsidianSource(ch.sourceId);
        obsidianSources.set(resScan.sources);
        void invalidateSavedPages("articles");
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (!selectedArticleId() && res.articles.length > 0 && !keepReader) {
        void openArticle(res.articles[0].id);
      }
    } else if (ch.mode === "x_bookmarks") {
      if (remoteRefresh) {
        const st = await refreshXStatus(false);
        if (st?.apiConnected) {
          const r = await sipApi.syncXViaApi(2);
          notify(`X API 同步完成：新增 ${r.imported} 条，更新 ${r.updated} 条`);
        } else if (st?.nativeXConnected) {
          const r = await sipApi.syncXViaNative(2);
          notify(`X 书签同步完成：新增 ${r.imported} 条，更新 ${r.updated} 条`);
        } else {
          notify("已刷新本地 X 书签（可在设置中一键登录 X 账号或通过乔木剪藏同步）");
        }
        await refreshXStatus(false);
      } else {
        void refreshXStatus(false);
      }
      if (isStale()) return;
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (!keepReader && res.articles.length > 0 && (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))) {
        void openArticle(res.articles[0].id);
      }
    } else if (ch.mode === "bookmarks") {
      const artGen = ++articlePageGen;
      moreArticles.set(false);
      pagingArticles.set(false);
      const res = (await fetchArticleListPage(ch, 0))!;
      if (artGen !== articlePageGen || isStale()) return;
      moreArticles.set(Boolean(res.hasMore));
      articles.set(res.articles);
      ensureBilingualTitles(
        res.articles
          .filter((a) => !a.titleZh)
          .map((a) => ({ id: a.id, text: a.title }))
      );
      if (res.articles.length === 0 && !keepReader) {
        selectedArticleId.set(null);
        activeArticle.set(null);
      } else if (!keepReader && res.articles.length > 0 && (!selectedArticleId() || !res.articles.some((a) => a.id === selectedArticleId()))) {
        void openArticle(res.articles[0].id);
      }
    }
  } catch (e) {
    if (!isStale()) {
      const msg = formatStreamError(e);
      streamErrorRetryRemote.set(Boolean(remoteRefresh));
      streamError.set(msg);
      notify(msg, "error");
    }
  } finally {
    if (!isStale()) streamLoading.set(false);
  }
}

export async function syncQiaomuCurrent(showFeedback: boolean | "initial", expectedSeq?: number) {
  const ch = activeChannel();
  if (ch.mode !== "qiaomu") return;
  const reqSeq = expectedSeq ?? streamReqSeq;
  const query = searchQuery().trim();
  const isStale = () => reqSeq !== streamReqSeq || activeChannel() !== ch || searchQuery().trim() !== query;
  if (showFeedback) streamLoading.set(true);
  try {
    const res = await sipApi.syncQiaomu({
      sourceId: ch.sourceId,
      divider: ch.divider,
      syncSources: qiaomuSources().length === 0 || (showFeedback && !ch.divider && !ch.sourceId),
      limit: ch.sourceId ? 50 : 100,
    });
    if (res.sources.length > 0) {
      qiaomuSources.set(res.sources);
    }
    if (isStale()) return;
    const artGen = ++articlePageGen;
    moreArticles.set(false);
    pagingArticles.set(false);
    const list = (await fetchArticleListPage(ch, 0))!;
    if (artGen !== articlePageGen || isStale()) return;
    moreArticles.set(Boolean(list.hasMore));
    articles.set(list.articles);
    ensureBilingualTitles(
      list.articles
        .filter((a) => !a.titleZh)
        .map((a) => ({ id: a.id, text: a.title }))
    );
    if (!selectedArticleId() && !searchQuery().trim() && list.articles.length > 0) {
      void openArticle(list.articles[0].id);
    }
    const added = typeof res.sync.added === "number" ? res.sync.added : res.sync.count;
    if (showFeedback === true) {
      notify(added > 0 ? `已更新，新增 ${added} 篇新内容` : "已是最新，暂无新内容");
    }
  } catch (e) {
    if (showFeedback && !isStale()) {
      const msg = formatStreamError(e);
      streamErrorRetryRemote.set(true);
      streamError.set(msg);
      notify(`同步失败：${msg}`, "error");
    }
  } finally {
    if (showFeedback && !isStale()) streamLoading.set(false);
  }
}

// ── Tiered Background Auto-Refresh Across Channels ───────────────────────────
const AUTO_REFRESH_INTERVAL_MS = 15 * 60 * 1000;
let autoRefreshTimer: ReturnType<typeof setInterval> | null = null;
let autoRefreshInFlight = false;
let autoRefreshTickCount = 0;

async function refreshVisibleArticleStreamSilently(expectedChannel: ChannelSelection) {
  if (activeChannel() !== expectedChannel || searchQuery().trim() || isEffectiveMediaView() ||
      pagingArticles() || streamLoading()) return;
  const request = streamReqSeq;
  const snapshot = articles();
  if (snapshot.length > 120) return;
  const params = buildArticleListParams(expectedChannel);
  if (!params) return;
  const artGen = articlePageGen;
  const list = await sipApi.listArticles(params);
  if (snapshot !== articles() || pagingArticles() || artGen !== articlePageGen || activeChannel() !== expectedChannel ||
      request !== streamReqSeq || searchQuery().trim() || isEffectiveMediaView()) return;
  streamRankSessionId = list.sessionId ?? "";
  feedback = streamFeedback(list.articles);
  moreArticles.set(Boolean(list.hasMore));
  articles.set(list.articles);
  ensureBilingualTitles(
    list.articles
      .filter((a) => !a.titleZh)
      .map((a) => ({ id: a.id, text: a.title }))
  );
}

export async function runBackgroundFeedRefresh(opts?: {
  includeSlowChannels?: boolean;
  skipQiaomu?: boolean;
}) {
  if (autoRefreshInFlight || streamLoading()) return;
  autoRefreshInFlight = true;
  const includeSlow = opts?.includeSlowChannels ?? true;
  const skipQiaomu = opts?.skipQiaomu ?? false;
  let qiaomuAdded = 0;
  let personalAdded = 0;
  let socialAdded = 0;
  let mediaUpdated = false;
  try {
    const fastTasks: Promise<void>[] = [];
    if (!skipQiaomu) {
      fastTasks.push(
        sipApi
          .syncQiaomu({ limit: 100 })
          .then((res) => {
            if (res.sources.length > 0) qiaomuSources.set(res.sources);
            qiaomuAdded = typeof res.sync.added === "number" ? res.sync.added : 0;
          })
          .catch(() => {})
      );
    }
    if (personalFeeds().some((f) => f.feedKind !== "social")) {
      fastTasks.push(
        sipApi
          .refreshPersonal()
          .then((res) => {
            if (res?.personalFeeds) personalFeeds.set(res.personalFeeds);
            personalAdded = typeof res?.added === "number" ? res.added : 0;
          })
          .catch(() => {})
      );
    }
    if (obsidianSources().length > 0) {
      fastTasks.push(
        sipApi
          .scanObsidianSource()
          .then((res) => {
            obsidianSources.set(res.sources);
            if (res.scan.revision > vaultRevision()) {
              vaultRevision.set(res.scan.revision);
              void refreshFolderBookmarks();
            }
          })
          .catch(() => {})
      );
    }
    if (includeSlow) {
      if (personalFeeds().some((f) => f.feedKind === "social")) {
        fastTasks.push(
          sipApi
            .refreshSocial()
            .then((res) => {
              if (res?.personalFeeds) personalFeeds.set(res.personalFeeds);
              socialAdded = typeof res?.added === "number" ? res.added : 0;
            })
            .catch(() => {})
        );
      }
      if (mediaShows().length > 0) {
        const prevCount = mediaShows().reduce((acc, s) => acc + (s.unplayed || 0), 0);
        fastTasks.push(
          sipApi
            .refreshMedia()
            .then((res) =>
              sipApi.listShows().then((s) => ({
                shows: s.shows,
                added: typeof res?.added === "number" ? res.added : 0,
              }))
            )
            .then(({ shows, added }) => {
              mediaShows.set(shows);
              const nextCount = shows.reduce((acc, sh) => acc + (sh.unplayed || 0), 0);
              if (added > 0 || nextCount > prevCount) mediaUpdated = true;
            })
            .catch(() => {})
        );
      }
    }
    await Promise.allSettled(fastTasks);

    const ch = activeChannel();
    if (isEffectiveMediaView()) {
      if (!mediaUpdated || searchQuery().trim() || streamLoading() || pagingEpisodes()) return;
      const generation = mediaPage;
      const snapshot = episodes();
      if (snapshot.length > (ch.mode === "media" && ch.showId ? SHOW_INITIAL_PAGE_SIZE : 80)) return;
      const res = await fetchEpisodeListPage(ch, 0);
      if (snapshot === episodes() && activeChannel() === ch && isEffectiveMediaView() && generation === mediaPage &&
          !searchQuery().trim() && !pagingEpisodes() && !streamLoading()) {
        moreEpisodes.set(res.hasMore);
        episodes.set(res.episodes);
        ensureBilingualTitles(res.episodes.map((e) => ({ id: e.id, text: e.title })));
        notify("音视频订阅已自动更新");
      }
    } else if (ch.mode === "qiaomu" && qiaomuAdded > 0) {
      await refreshVisibleArticleStreamSilently(ch);
      notify(`精选栏目已自动更新，新增 ${qiaomuAdded} 篇新内容`);
    } else if (ch.mode === "personal" && personalAdded > 0) {
      await refreshVisibleArticleStreamSilently(ch);
      notify(`个人订阅已自动更新，新增 ${personalAdded} 篇新内容`);
    } else if (ch.mode === "social" && socialAdded > 0) {
      await refreshVisibleArticleStreamSilently(ch);
      notify(`社交动态已自动更新，新增 ${socialAdded} 条新动态`);
    } else if (ch.mode === "all") {
      const total = qiaomuAdded + personalAdded + socialAdded;
      if (total > 0) {
        await refreshVisibleArticleStreamSilently(ch);
        notify(`已自动更新，新增 ${total} 篇新内容`);
      }
    }
  } finally {
    autoRefreshInFlight = false;
  }
}

export function startAutoFeedRefresh() {
  if (autoRefreshTimer) return;
  autoRefreshTimer = setInterval(() => {
    autoRefreshTickCount += 1;
    // Fast channels (精选栏目 / 个人 RSS / 本地文件夹) every 15 min;
    // Slow / rate-limited channels (社交动态 / 音视频) every 30 min.
    void runBackgroundFeedRefresh({
      includeSlowChannels: autoRefreshTickCount % 2 === 0,
    });
  }, AUTO_REFRESH_INTERVAL_MS);
}

// ── Keyboard Navigation (j / k / e / s / l) ───────────────────────────────────
export const visibleEpisodes = computed(() => {
  const q = searchQuery().trim().toLowerCase();
  const f = streamFilter();
  const ch = activeChannel();
  const platform =
    ch.mode === "media" && (ch.collection === "imported" || ch.collection === "link")
      ? linkPlatformFilter()
      : "all";
  return episodes().filter((ep) => {
    if ((ch.mode === "bookmarks" || f === "bookmarked") && !ep.isFavorite) return false;
    if (f === "transcribed" && !ep.hasTranscript) return false;
    if (f === "unread" && isEpisodeWatched(ep)) return false;
    if (f === "highlighted") return false;
    if (platform !== "all") {
      const isLocal = ep.origin === "local" || ep.guid.startsWith("local:");
      if (platform === "local") {
        if (!isLocal) return false;
      } else {
        if (isLocal) return false;
        const actual = (ep.platform ?? "").toLowerCase();
        if (platform === "other" ? ["youtube", "bilibili", "xiaoyuzhou"].includes(actual) : actual !== platform) return false;
      }
    }
    if (q) {
      const hay = `${ep.title} ${translatedTitles()[ep.id] ?? ""} ${ep.showTitle ?? ""} ${ep.matchedTitle ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
});

export const visibleClipItems = computed<ClipsMixedItem[]>(() => {
  if (activeChannel().mode !== "clips") return [];
  const f = streamFilter();
  const q = searchQuery().trim().toLowerCase();
  const arts =
    f === "transcribed"
      ? []
      : articles().filter((a) => {
          if (f === "unread" && a.isRead) return false;
          if (f === "bookmarked" && !a.isBookmarked) return false;
          if (f === "highlighted" && (a.highlightCount ?? 0) <= 0) return false;
          if (q) {
            const hay = `${a.titleZh ?? ""} ${a.title} ${a.summary} ${a.sourceName}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
  const eps = f === "highlighted" ? [] : visibleEpisodes();
  return mergeClipStreamItems(arts, eps);
});

export async function openClipMixedItem(item: ClipsMixedItem) {
  if (item.kind === "episode") {
    clipsActiveDetailKind.set("episode");
    await openEpisode(item.episode.id);
  } else {
    clipsActiveDetailKind.set("article");
    await openArticle(item.article.id);
  }
}

export async function loadOlderClips() {
  const ch = activeChannel();
  if (ch.mode !== "clips") return;
  const tasks: Promise<unknown>[] = [];
  if (moreArticles() && !pagingArticles() && streamFilter() !== "transcribed") {
    tasks.push(loadOlderArticles());
  }
  if (moreEpisodes() && !pagingEpisodes() && streamFilter() !== "highlighted") {
    const generation = mediaPage;
    const request = streamReqSeq;
    const query = searchQuery().trim();
    const f = streamFilter();
    const stale = () =>
      generation !== mediaPage || request !== streamReqSeq || activeChannel() !== ch || query !== searchQuery().trim();
    pagingEpisodes.set(true);
    tasks.push(
      (async () => {
        try {
          const loaded = episodes();
          const page = await readSavedPage("episodes", () =>
            sipApi.listEpisodes(undefined, 80, loaded.length, "imported", undefined, undefined, {
              afterId: loaded[loaded.length - 1]?.id,
              titleQuery: query || undefined,
              onlyFavorites: f === "bookmarked" || undefined,
              playbackFilter: f === "transcribed" || f === "unread" ? f : undefined,
            })
          );
          if (stale()) return;
          appendEpisodePage(page);
        } catch (e) {
          if (!stale()) notify("加载节目失败：" + String(e), "error");
        } finally {
          if (generation === mediaPage) pagingEpisodes.set(false);
        }
      })()
    );
  }
  await Promise.all(tasks);
}

export const visibleArticles = computed(() => {
  const ch = activeChannel();
  const list = ch.mode === "bookmarks" || streamFilter() === "bookmarked"
    ? articles().filter(a => a.isBookmarked) : articles();
  const isSoc = ch.mode === "social" || (isUnifiedStreamChannel(ch) && streamModality() === "social");
  if (!isSoc) return list;
  const channelPlat = ch.mode === "social" && !ch.feedId ? ch.platform : undefined;
  const pf = channelPlat || socialPlatformFilter();
  const originalOnly = Boolean(sipSettings().socialOriginalOnly);
  let out =
    (!pf || pf === "all") && !originalOnly
      ? list
      : list.filter((a) => {
          const m = parseSocialMeta(a.socialMetaJson);
          if (pf && pf !== "all" && m?.platform !== pf) return false;
          if (originalOnly && m?.isRepost) return false;
          return true;
        });
  const sortBy = hnSort();
  const isHn = pf === "hn" || (ch.mode === "social" && Boolean(ch.feedId) && socialFeeds().find((p) => p.id === ch.feedId)?.platform === "hn");
  if (isHn && sortBy !== "default") {
    out = [...out].sort((a, b) => {
      const ma = parseSocialMeta(a.socialMetaJson);
      const mb = parseSocialMeta(b.socialMetaJson);
      if (sortBy === "points") return (mb?.likes ?? 0) - (ma?.likes ?? 0);
      return (mb?.replies ?? 0) - (ma?.replies ?? 0);
    });
  }
  return out;
});

// ---- 文末动作与 J / K 共用同一份排序 ---------------------------------------
export const articleSequence = computed(() => {
  const ch = activeChannel();
  const id = selectedArticleId();
  const list = visibleArticles();
  const standalone = !id || ch.mode === "walk" || ("fromWalk" in ch && ch.fromWalk) ||
    ch.mode === "recommend" || isEffectiveMediaView();
  const index = standalone ? -1 : list.findIndex(a => a.id === id);
  const next = index >= 0 ? list[index + 1] : undefined;
  return {
    index, next, previous: index > 0 ? list[index - 1] : undefined,
    more: index >= 0 && !next && !previewSession() && moreArticles(),
  };
});

export function hasNextStreamArticle(): boolean {
  return Boolean(articleSequence().next);
}

export function navigateStream(delta: 1 | -1) {
  const ch = activeChannel();
  if (ch.mode === "walk" || ("fromWalk" in ch && ch.fromWalk) || ch.mode === "highlights" || ch.mode === "vocab") return;
  if (ch.mode === "clips") {
    const list = visibleClipItems();
    if (list.length === 0) return;
    const curKey =
      clipsActiveDetailKind() === "episode"
        ? `ep:${selectedEpisodeId() ?? ""}`
        : `art:${selectedArticleId() ?? ""}`;
    const idx = list.findIndex((it) => it.key === curKey);
    const nextIdx =
      idx === -1 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta));
    if (delta > 0 && nextIdx >= list.length - 3 && (moreArticles() || moreEpisodes())) {
      void loadOlderClips();
    }
    if (nextIdx !== idx) void openClipMixedItem(list[nextIdx]);
    return;
  }
  if (isEffectiveMediaView()) {
    const list = visibleEpisodes();
    if (list.length === 0) return;
    const idx = list.findIndex((e) => e.id === selectedEpisodeId());
    const nextIdx =
      idx === -1 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta));
    if (delta > 0 && nextIdx >= list.length - 3 && moreEpisodes() && !pagingEpisodes()) {
      void loadOlderEpisodes();
    }
    if (nextIdx !== idx) void openEpisode(list[nextIdx].id);
  } else {
    const list = visibleArticles();
    if (list.length === 0) return;
    const idx = list.findIndex((a) => a.id === selectedArticleId());
    const nextIdx =
      idx === -1 ? 0 : Math.max(0, Math.min(list.length - 1, idx + delta));
    if (delta > 0 && nextIdx >= list.length - 3 && moreArticles() && !pagingArticles()) {
      void loadOlderArticles();
    }
    if (nextIdx !== idx) void openArticle(list[nextIdx].id);
  }
}

export const finishingArticle = signal<string | null>(null);

export async function finishAndAdvance() {
  const art = activeArticle(), ch = activeChannel();
  if (!art || finishingArticle() === art.id) return;
  const sequence = articleSequence();
  const request = streamReqSeq;
  const stillHere = () => request === streamReqSeq && ch === activeChannel() &&
    selectedArticleId() === art.id && activeArticle()?.id === art.id;
  finishingArticle.set(art.id);
  try {
    if (!art.isRead && !await toggleArticleRead(art)) return;
    if (!stillHere()) return;
    if (sequence.more) {
      if (pagingArticles()) return;
      await loadOlderArticles();
      if (!stillHere()) return;
    }
    const current = articleSequence();
    if (current.next && (sequence.more || current.next.id === sequence.next?.id)) {
      navigateStream(1);
    } else if (!current.more && !current.next) {
      notify(art.isRead ? t("reader.loadedToEnd") : t("reader.doneNotice"));
    }
  } finally {
    if (finishingArticle() === art.id) finishingArticle.set(null);
  }
}

const articleChatMemory = new Map<string, ChatTurn[]>();
const articleChatLedger = new Map<string, ChatTurnLedgerEntry>();
function getArticleChatLedger(id: string): ChatTurnLedgerEntry {
  let entry = articleChatLedger.get(id);
  if (!entry) {
    entry = { lastLiveWriteAt: 0, clearedAt: 0, inFlight: false };
    articleChatLedger.set(id, entry);
  }
  return entry;
}
const MAX_ARTICLE_CHAT_CACHE = 64;

function rememberArticleChat(id: string, turns: ChatTurn[]) {
  if (articleChatMemory.has(id)) articleChatMemory.delete(id);
  articleChatMemory.set(id, turns);
  if (articleChatMemory.size > MAX_ARTICLE_CHAT_CACHE) {
    const oldest = articleChatMemory.keys().next().value;
    if (oldest) articleChatMemory.delete(oldest);
  }
}

// Track dwell time & quick-skip signals purely locally for "为你推荐" & "学习统计"
interface ReadTrackerSnapshot {
  itemId: string;
  sourceId: string;
  sourceTitle: string;
  title: string;
  modality: "article" | "social";
  startedAt: number;
}

const ARTICLE_STREAM_MODES = new Set([
  "all",
  "clips",
  "qiaomu",
  "personal",
  "social",
  "obsidian",
  "x_bookmarks",
  "bookmarks",
]);

let activeReadTracker: ReadTrackerSnapshot | null = null;
let pausedReadTracker: Omit<ReadTrackerSnapshot, "startedAt"> | null = null;
const attemptedFulltextIds = new Set<string>();
const inFlightFulltextIds = new Set<string>();
export const fulltextLoadingArticleId = signal<string | null>(null);
export const fulltextErrorById = signal<Record<string, string>>({});

export async function hydrateArticleFulltext(
  article: RssArticle,
  opts?: { force?: boolean; silent?: boolean }
): Promise<boolean> {
  if (!isWebArticleEligibleForFulltext(article)) return false;
  const force = Boolean(opts?.force);
  const silent = Boolean(opts?.silent);
  const id = article.id;
  const link = article.link;
  const isCurrent = () => selectedArticleId() === id && activeArticle()?.id === id && activeArticle()?.link === link;
  if (inFlightFulltextIds.has(id)) return false;

  attemptedFulltextIds.add(id);
  inFlightFulltextIds.add(id);
  fulltextLoadingArticleId.set(id);
  fulltextErrorById.update((prev) => {
    if (!prev[id]) return prev;
    const next = { ...prev };
    delete next[id];
    return next;
  });

  try {
    const res = await sipApi.fetchArticleFulltext(link, id);
    const current = activeArticle();
    const latest = current?.id === id ? current : getPrefetchedArticle(id)?.article ??
      articles().find((a) => a.id === id) ?? article;
    if (latest.link !== link) return false;
    const merged = mergeArticleFulltext(latest, link, res, force);
    if (merged !== latest) {
      patchArticleFulltext(id, link, res, force);
      if (!silent && isCurrent()) {
        notify(merged.contentHtml !== latest.contentHtml ? "已提取原文全文" :
          merged.videoUrl !== latest.videoUrl ? "已找到原文视频" : "已找到原文配图");
      }
      return true;
    }
    const msg = "未能从原网页提取到更完整的正文，可直接打开原文查看。";
    fulltextErrorById.update((prev) => ({ ...prev, [id]: msg }));
    if (!silent && isCurrent()) {
      notify(msg, "info");
    }
    return false;
  } catch (e) {
    const raw = String(e).replace(/^Error:\s*/i, "").trim();
    const msg = raw ? `全文提取受限：${raw}` : "原文全文提取受限，可直接打开原文查看。";
    fulltextErrorById.update((prev) => ({ ...prev, [id]: msg }));
    if (!silent && isCurrent()) {
      notify(msg, "error");
    }
    return false;
  } finally {
    inFlightFulltextIds.delete(id);
    if (fulltextLoadingArticleId() === id) {
      fulltextLoadingArticleId.set(null);
    }
  }
}

export function flushActiveReadTracker() {
  if (!activeReadTracker) return;
  const elapsedSec = Math.round((Date.now() - activeReadTracker.startedAt) / 1000);
  const prev = activeReadTracker;
  activeReadTracker = null;
  if (elapsedSec >= 8) {
    void sipApi
      .recordLearningHeartbeat({
        modality: prev.modality,
        itemId: prev.itemId,
        sourceId: prev.sourceId,
        sourceTitle: prev.sourceTitle,
        itemTitle: prev.title,
        seconds: Math.min(120, elapsedSec),
      })
      .catch(() => {});
  }
  if (elapsedSec >= 15) {
    void sipApi
      .recordBehaviorEvent({
        itemId: prev.itemId,
        itemKind: "article",
        sourceId: prev.sourceId,
        eventType: elapsedSec >= 90 ? "complete" : "dwell",
        value: Math.min(1200, elapsedSec),
        metaText: prev.title,
      })
      .catch(() => {});
  } else if (elapsedSec >= 1 && elapsedSec < 8) {
    void sipApi
      .recordBehaviorEvent({
        itemId: prev.itemId,
        itemKind: "article",
        sourceId: prev.sourceId,
        eventType: "skip",
        value: elapsedSec,
        metaText: prev.title,
      })
      .catch(() => {});
  }
}

export function handleAppLifecycleChange(state: string) {
  if (state !== "active") {
    if (activeReadTracker) {
      pausedReadTracker = {
        itemId: activeReadTracker.itemId,
        sourceId: activeReadTracker.sourceId,
        sourceTitle: activeReadTracker.sourceTitle,
        title: activeReadTracker.title,
        modality: activeReadTracker.modality,
      };
      flushActiveReadTracker();
    }
    return;
  }
  void refreshSavedCounts();
  if (
    !activeReadTracker &&
    pausedReadTracker &&
    ARTICLE_STREAM_MODES.has(activeChannel().mode) &&
    selectedArticleId() === pausedReadTracker.itemId
  ) {
    activeReadTracker = {
      ...pausedReadTracker,
      startedAt: Date.now(),
    };
    pausedReadTracker = null;
  }
}

function updateFolderUnread(sourceId: string, change: number | "clear") {
  obsidianSources.update(sources => sources.map(s => s.id !== sourceId ? s : {
    ...s, unreadCount: change === "clear" ? 0 : Math.max(0, s.unreadCount + change),
  }));
}

function adjustSourceUnread(origin: string, sourceId: string, delta: number) {
  if (!sourceId || delta === 0) return;
  if (origin === "obsidian") {
    updateFolderUnread(sourceId, delta);
  } else if (origin === "personal" || origin === "social") {
    personalFeeds.update((feeds) =>
      feeds.map((f) =>
        f.id !== sourceId
          ? f
          : { ...f, unreadCount: Math.max(0, (f.unreadCount ?? 0) + delta) }
      )
    );
  } else if (origin === "qiaomu") {
    qiaomuSources.update((sources) =>
      sources.map((s) =>
        s.id !== sourceId
          ? s
          : { ...s, unreadCount: Math.max(0, (s.unreadCount ?? 0) + delta) }
      )
    );
  }
}

export function syncEpisodeProgressResult(
  episodeId: string,
  seconds: number,
  res?: {
    episodeId?: string;
    showId?: string;
    progress?: number;
    duration?: number | null;
    watchedOverride?: string | null;
    unplayed?: number;
  }
) {
  const canonicalId = res?.episodeId || episodeId;
  const nextProgress = typeof res?.progress === "number" ? res.progress : seconds;
  const hasWatchedOverride = res !== undefined && "watchedOverride" in res;
  const hasDuration = typeof res?.duration === "number" && res.duration > 0;

  episodes.update((list) =>
    list.map((ep) =>
      ep.id === episodeId || ep.id === canonicalId
        ? {
            ...ep,
            progress: nextProgress,
            ...(hasDuration ? { duration: res!.duration } : {}),
            ...(hasWatchedOverride ? { watchedOverride: res!.watchedOverride ?? null } : {}),
          }
        : ep
    )
  );

  const cur = activeEpisodeDetail();
  if (cur && (cur.episode.id === episodeId || cur.episode.id === canonicalId)) {
    activeEpisodeDetail.set({
      ...cur,
      episode: {
        ...cur.episode,
        progress: nextProgress,
        ...(hasDuration ? { duration: res!.duration } : {}),
        ...(hasWatchedOverride ? { watchedOverride: res!.watchedOverride ?? null } : {}),
      },
    });
  }

  if (res?.showId && typeof res.unplayed === "number") {
    const sid = res.showId;
    const nextUnplayed = Math.max(0, res.unplayed);
    mediaShows.update((list) =>
      list.map((s) => (s.id === sid ? { ...s, unplayed: nextUnplayed } : s))
    );
  }
}

export async function markShowAllWatched(showId: string, label: string, isVideo = false) {
  try {
    const res = await sipApi.markShowWatched(showId);
    if (Array.isArray(res.shows)) {
      mediaShows.set(res.shows);
    } else {
      mediaShows.update((list) =>
        list.map((s) => (s.id === showId ? { ...s, unplayed: 0 } : s))
      );
    }
    episodes.update((list) =>
      list.map((ep) => (ep.showId === showId ? { ...ep, watchedOverride: "done" } : ep))
    );
    const cur = activeEpisodeDetail();
    if (cur && cur.episode.showId === showId) {
      activeEpisodeDetail.set({
        ...cur,
        episode: { ...cur.episode, watchedOverride: "done" },
      });
    }
    const verb = isVideo ? "已看" : "已听";
    notify(res.count > 0 ? `已将「${label}」${res.count} 集标为${verb}` : `「${label}」暂无未${isVideo ? "看" : "听"}单集`);
  } catch (e) {
    notify(`标为已听失败：${String(e)}`, "error");
  }
}

let articleReqSeq = 0;
let confirmedArticleRequest = -1;
let confirmedEpisodeRequest = -1;

// 缓存和列表占位能提前显示标题。只认当前请求真正载入的正文或单集。
export async function openRecommendationDetail(
  id: string,
  kind: "article" | "media" | "briefing",
  opts?: { keepReturnStack?: boolean; sourceKind?: string }
) {
  // 浏览器剪藏和本地笔记共用 obsdoc 编号。旧推荐没有单独保存来源类型。
  const sourceKind = opts?.sourceKind ?? (id.startsWith("obsdoc:") ? "obsidian" : undefined);
  const opening = kind === "briefing" ? openArticle(id, opts) :
    kind === "media" ? openEpisodeFromCommand(id, opts) :
      openArticleFromCommand(id, sourceKind, { ...opts, waitForDetailOnly: true });
  const channel = activeChannel();
  const request = kind === "media" ? episodeReqSeq : articleReqSeq;
  await opening;
  if (channel !== activeChannel()) return false;
  if (kind === "media") return request === episodeReqSeq && confirmedEpisodeRequest === request &&
    activeEpisodeDetail()?.episode.id === selectedEpisodeId();
  return request === articleReqSeq && confirmedArticleRequest === request && activeArticle()?.id === id;
}


export async function openArticle(id: string, opts?: { keepReturnStack?: boolean }) {
  pendingPassage.set(null);
  if (activeChannel().mode === "clips") {
    clipsActiveDetailKind.set("article");
  }
  if (!opts?.keepReturnStack && selectedArticleId() && selectedArticleId() !== id) {
    clearReaderReturnStack();
  }
  const reqSeq = ++articleReqSeq;
  cancelScheduledPrefetch();
  pausedReadTracker = null;
  if (activeReadTracker && activeReadTracker.itemId !== id) {
    flushActiveReadTracker();
  }
  selectedArticleId.set(id);
  articleError.set(null);
  const chatRequestedAt = Date.now();
  articleChat.set(articleChatMemory.get(id) ?? []);
  // Check in-memory preview articles first so unsubscribed RSS/WeChat/Social preview items open smoothly
  const previewHit = previewSession()?.articles?.find((a) => a.id === id);
  if (previewHit) {
    activeReadTracker = {
      itemId: previewHit.id,
      sourceId: previewHit.sourceId,
      sourceTitle: previewHit.sourceName,
      title: previewHit.titleZh || previewHit.title,
      modality: previewHit.origin === "social" ? "social" : "article",
      startedAt: Date.now(),
    };
    activeArticle.set({ ...previewHit, isRead: true });
    articleVersion.set("original");
    articleLoading.set(false);
    // Lazily enrich short, image-only, or truncated RSS/briefing excerpts from the original URL
    if (needsFulltextEnrichment(previewHit)) {
      void hydrateArticleFulltext(previewHit, { silent: true });
    }
    return;
  }

  // 缓存提供正文，列表提供用户最近修改的标记。
  const prefetched = getPrefetchedArticle(id);
  const listed = articles().find((a) => a.id === id);
  const stub = prefetched?.article ?? listed;
  const wasUnread = listed?.isRead === false;
  const initiallyBookmarked = listed?.isBookmarked ?? stub?.isBookmarked;
  if (stub) {
    activeReadTracker = {
      itemId: stub.id,
      sourceId: stub.sourceId,
      sourceTitle: stub.sourceName,
      title: stub.rewriteTitle || stub.titleZh || stub.title,
      modality: stub.origin === "social" ? "social" : "article",
      startedAt: Date.now(),
    };
    activeArticle.set({ ...stub, isRead: true, isBookmarked: initiallyBookmarked ?? false });
    if (prefetched) {
      const reconciled = reconcileChatTurnsSnapshot(
        articleChatMemory.get(id) ?? [],
        prefetched.chat,
        chatRequestedAt,
        getArticleChatLedger(id)
      );
      rememberArticleChat(id, reconciled);
      articleChat.set(reconciled);
    }
    if (stub.rewriteBody) {
      articleVersion.set("rewrite");
    } else if (stub.translationMd) {
      articleVersion.set("translation");
    } else {
      articleVersion.set("original");
    }
  } else {
    activeArticle.set(null);
  }
  articleLoading.set(!prefetched);
  if (wasUnread) {
    articles.update((list) => list.map((a) => (a.id === id ? { ...a, isRead: true } : a)));
  }
  try {
    const { article: fetched, chat } = await sipApi.getArticle(id);
    if (wasUnread && stub) adjustSourceUnread(stub.origin, stub.sourceId, -1);
    if (reqSeq !== articleReqSeq || selectedArticleId() !== id) return;
    // 补全正文时保留等待期间手动修改的阅读、收藏标记。
    const current = activeArticle();
    const article = current?.id === id ? {
      ...(current.link === fetched.link && isWebArticleEligibleForFulltext(fetched) ?
        fillMissingArticleMedia(fetched, current) : fetched),
      isRead: current.isRead,
      isBookmarked: current.isBookmarked !== initiallyBookmarked ? current.isBookmarked : fetched.isBookmarked,
    } : fetched;
    confirmedArticleRequest = reqSeq;
    setPrefetchedArticle(article, Array.isArray(chat) ? chat : []);
    if (!activeReadTracker || activeReadTracker.itemId !== article.id) {
      activeReadTracker = {
        itemId: article.id,
        sourceId: article.sourceId,
        sourceTitle: article.sourceName,
        title: article.rewriteTitle || article.titleZh || article.title,
        modality: article.origin === "social" ? "social" : "article",
        startedAt: Date.now(),
      };
    }
    activeArticle.set(article);
    // Auto-hydrate any web/RSS/briefing article (personal, newsletter_pool, qiaomu) whose
    // visible body text is empty, image-only, or truncated—measured by visible text, not raw HTML.
    if (
      !article.rewriteBody &&
      !article.translationMd &&
      needsFulltextEnrichment(article) &&
      !attemptedFulltextIds.has(article.id)
    ) {
      void hydrateArticleFulltext(article, { silent: true });
    }
    const persistedChat = Array.isArray(chat) ? chat : [];
    const reconciledChat = reconcileChatTurnsSnapshot(
      articleChatMemory.get(id) ?? articleChat(),
      persistedChat,
      chatRequestedAt,
      getArticleChatLedger(id)
    );
    rememberArticleChat(id, reconciledChat);
    articleChat.set(reconciledChat);
    if (article.rewriteBody) {
      articleVersion.set("rewrite");
    } else if (article.translationMd) {
      articleVersion.set("translation");
    } else {
      articleVersion.set("original");
    }
    articles.update((list) =>
      list.map((a) =>
        a.id === id
          ? {
              ...a,
              isRead: article.isRead,
              isBookmarked: article.isBookmarked,
              title: article.title,
              titleZh: article.titleZh,
              summary: article.summary,
              image: article.image,
              videoUrl: article.videoUrl,
              contentHtml: article.contentHtml,
              readingMinutes: article.readingMinutes,
              socialMetaJson: article.socialMetaJson,
              hasRewrite: article.hasRewrite,
              hasTranslation: article.hasTranslation,
            }
          : a
      )
    );
    scheduleNextArticlesPrefetch({
      currentId: id,
      list: visibleArticles(),
      settings: sipSettings(),
      attemptedFulltextIds,
      onFulltextPatched: patchArticleFulltext,
    });
  } catch (e) {
    if (wasUnread) {
      articles.update((list) => list.map((a) => (a.id === id ? { ...a, isRead: false } : a)));
      const current = activeArticle();
      if (reqSeq === articleReqSeq && current?.id === id) {
        activeArticle.set({ ...current, isRead: false });
      }
    }
    if (reqSeq === articleReqSeq) {
      const msg = String(e);
      if (!activeArticle()) articleError.set(msg);
      notify(`加载正文失败：${msg}`, "error");
    }
  } finally {
    if (reqSeq === articleReqSeq && selectedArticleId() === id) articleLoading.set(false);
  }
}

export function applyHydratedArticle(article: RssArticle) {
  if (!article?.id) return;
  articles.update((list) =>
    list.map((a) => (a.id === article.id ? { ...a, ...article, isBookmarked: a.isBookmarked } : a))
  );
  activeArticle.update((cur) =>
    cur && cur.id === article.id ? { ...cur, ...article, isBookmarked: cur.isBookmarked } : cur
  );
}

export function patchArticleContentHtml(id: string, contentHtml: string) {
  if (!id || !contentHtml) return;
  updateArticleCopies(id, (article) => ({ ...article, contentHtml }));
}

function patchArticleFulltext(id: string, link: string, result: ArticleFulltextResult, force = false) {
  updateArticleCopies(id, (article) => mergeArticleFulltext(article, link, result, force));
}

function updateArticleCopies(id: string, update: (article: RssArticle) => RssArticle) {
  updatePrefetchedArticle(id, update);
  articles.update((list) =>
    list.map((a) => (a.id === id ? update(a) : a))
  );
  activeArticle.update((cur) =>
    cur && cur.id === id ? update(cur) : cur
  );
  previewSession.update((s) =>
    s?.articles
      ? {
          ...s,
          articles: s.articles.map((a) => (a.id === id ? update(a) : a)),
        }
      : s
  );
}

const pendingRead = new Set<string>();
const pendingBookmark = new Set<string>();

export async function toggleArticleRead(article: RssArticle): Promise<boolean> {
  if (pendingRead.has(article.id)) return false;
  pendingRead.add(article.id);
  const next = !article.isRead;
  try {
    await sipApi.setArticleRead(article.id, next);
    adjustSourceUnread(article.origin, article.sourceId, next ? -1 : 1);
    patchArticleFlags(article.id, undefined, next);
    return true;
  } catch (e) {
    notify(`更新状态失败：${String(e)}`, "error");
    return false;
  } finally {
    pendingRead.delete(article.id);
  }
}

export const articleDeleteDialogTarget = signal<RssArticle | null>(null);
export const articleDeleteBusy = signal(false);

export function requestDeleteArticle(article: RssArticle) {
  if (article.origin === "x_bookmark") {
    xDeleteDialogTarget.set(article);
    return;
  }
  if (article.origin === "obsidian") {
    articleDeleteDialogTarget.set(article);
    return;
  }
  void deleteArticleById(article, { trashFile: false });
}

export async function restoreDeletedArticle(snapshot: unknown) {
  if (!snapshot) return false;
  try {
    const res = await sipApi.restoreArticle(snapshot);
    if (!res.restored) return false;
    void invalidateSavedPages("articles");
    if (res.sources) {
      obsidianSources.set(res.sources);
    }
    const restored = res.article;
    if (restored && !restored.isRead && !res.sources) {
      adjustSourceUnread(restored.origin, restored.sourceId, 1);
    }
    // 用户可在撤销前切换栏目。用当前查询还原范围、搜索条件和收藏顺序。
    if (!previewSession() && !isEffectiveMediaView() && buildArticleListParams(activeChannel())) {
      await reloadFilteredStream();
    }
    notify("已恢复文章");
    return true;
  } catch (e) {
    notify(`恢复失败：${String(e)}`, "error");
    return false;
  }
}

export async function deleteArticleById(
  article: RssArticle,
  opts?: { trashFile?: boolean }
): Promise<boolean> {
  const trashFile = Boolean(opts?.trashFile);
  const prevList = visibleArticles();
  const idx = prevList.findIndex((a) => a.id === article.id);
  const neighbor =
    idx >= 0 ? (prevList[idx + 1] ?? prevList[idx - 1] ?? null) : null;
  try {
    const res = await sipApi.deleteArticle(article.id, trashFile);
    if (!res.deleted) {
      notify("文章已不存在或已被移除", "info");
      return false;
    }
    articles.update((list) => list.filter((a) => a.id !== article.id));
    void invalidateSavedPages("articles");
    if (!article.isRead) {
      adjustSourceUnread(article.origin, article.sourceId, -1);
    }
    if (res.sources) {
      obsidianSources.set(res.sources);
    }
    if (selectedArticleId() === article.id) {
      if (neighbor) {
        void openArticle(neighbor.id);
      } else {
        selectedArticleId.set(null);
        activeArticle.set(null);
      }
    }
    if (res.trashedFile) {
      notify(`已移入${desktopFiles.trash}`);
    } else if (res.snapshot) {
      notify(article.origin === "obsidian" ? "已从列表移除" : "已删除文章", "info", {
        label: "撤销",
        onPress: () => void restoreDeletedArticle(res.snapshot),
      });
    } else {
      notify("已删除文章");
    }
    return true;
  } catch (e) {
    notify(`删除失败：${String(e).replace(/^Error:\s*/i, "")}`, "error");
    return false;
  }
}

function patchArticleFlags(id: string, isBookmarked?: boolean, isRead?: boolean) {
  const patch = (a: RssArticle) => a.id === id ? { ...a, isBookmarked: isBookmarked ?? a.isBookmarked, isRead: isRead ?? a.isRead } : a;
  articles.update(list => list.map(patch));
  activeArticle.update(cur => cur && patch(cur));
  previewSession.update(s => s?.articles ? { ...s, articles: s.articles.map(patch) } : s);
  const cached = getPrefetchedArticle(id);
  if (cached) setPrefetchedArticle(patch(cached.article), cached.chat);
}

export async function toggleArticleBookmark(article: RssArticle) {
  if (pendingBookmark.has(article.id)) return;
  pendingBookmark.add(article.id);
  const current = activeArticle();
  const row = current?.id === article.id ? current : articles().find(a => a.id === article.id) ?? article;
  const next = !row.isBookmarked;
  try {
    const res = await sipApi.setArticleBookmark(article.id, next);
    if (!res.ok) throw new Error(t("reader.saveFailed"));
    patchArticleFlags(article.id, next);
    recordSavedChange("articles", next, article.id);
    if (next) {
      savedSortMode.set("latest");
      if (!previewSession() && !isEffectiveMediaView() && buildArticleListParams(activeChannel())?.onlyBookmarked) {
        void reloadFilteredStream();
      }
    }
    if (!next && moreArticles() && !visibleArticles().length && !isEffectiveMediaView()) void loadOlderArticles();
    notify(t(next ? "reader.savedNotice" : "reader.removedNotice"));
    if (next) {
      void sipApi
        .recordBehaviorEvent({
          itemId: article.id,
          itemKind: "article",
          sourceId: article.sourceId,
          eventType: "bookmark",
          value: 1,
          metaText: `${article.title} ${article.summary.slice(0, 120)}`,
        })
        .catch(() => {});
    }
  } catch (e) {
    notify(`收藏操作失败：${String(e)}`, "error");
  } finally {
    pendingBookmark.delete(article.id);
  }
}

export const listedUnreadIds = computed(() => visibleArticles().filter((a) => !a.isRead).map((a) => a.id));

export async function markCurrentAllRead(scope: "channel" | "listed" = "channel") {
  const ch = activeChannel();
  if (isEffectiveMediaView()) return;
  try {
    const filtered = searchQuery().trim() || streamFilter() !== "all" || streamModality() !== "all" ||
      (ch.mode === "social" && (socialPlatformFilter() !== "all" || sipSettings().socialOriginalOnly));
    if (scope === "listed" || filtered) {
      const ids = listedUnreadIds();
      if (!ids.length) return;
      const res = await sipApi.batchMarkArticlesRead(ids);
      const selected = new Set(ids);
      articles.update((list) => list.map((a) => selected.has(a.id) ? { ...a, isRead: true } : a));
      const current = activeArticle();
      if (current && selected.has(current.id)) activeArticle.set({ ...current, isRead: true });
      personalFeeds.set(res.personalFeeds);
      if (res.obsidianSources) obsidianSources.set(res.obsidianSources);
      if (res.qiaomuSources) qiaomuSources.set(res.qiaomuSources);
      notify(res.count ? `已将 ${res.count} 篇文章标为已读` : "当前列表没有未读文章");
      return;
    }
    if (ch.mode === "personal" && ch.groupName) {
      const m = getAggregatedGroupMembers(ch.groupName);
      const ids = [
        ...m.qiaomu.map((s) => s.id),
        ...m.feeds.map((f) => f.id),
        ...m.obsidian.map((o) => o.id),
        ...m.socials.map((s) => s.id),
      ];
      if (ids.length === 0) return;
      await batchMarkSourcesRead(ids);
      return;
    }
    if (ch.mode === "qiaomu" && ch.divider && !ch.sourceId) {
      const ids = qiaomuSources()
        .filter((s) => s.subscribed && s.divider === ch.divider)
        .map((s) => s.id);
      if (ids.length === 0) return;
      await batchMarkSourcesRead(ids);
      return;
    }
    if (ch.mode === "social" && ch.platform && !ch.feedId) {
      const ids = socialFeeds()
        .filter((f) => f.platform?.toLowerCase() === ch.platform?.toLowerCase())
        .map((f) => f.id);
      if (ids.length === 0) return;
      await batchMarkSourcesRead(ids);
      return;
    }
    if (ch.mode === "clips" || (ch.mode === "obsidian" && !ch.sourceId)) {
      const ids = obsidianSources().map((o) => o.id);
      if (ids.length === 0) return;
      await batchMarkSourcesRead(ids);
      return;
    }
    if (ch.mode === "all") {
      const { count } = await sipApi.markAllRead({});
      personalFeeds.update((list) => list.map((f) => ({ ...f, unreadCount: 0 })));
      qiaomuSources.update((list) => list.map((s) => ({ ...s, unreadCount: 0 })));
      obsidianSources.update((list) => list.map((o) => ({ ...o, unreadCount: 0 })));
      if (activeChannel() !== ch) return;
      const current = activeArticle();
      if (current && articles().some((a) => a.id === current.id)) activeArticle.set({ ...current, isRead: true });
      articles.update((list) => list.map((a) => ({ ...a, isRead: true })));
      notify(`已将 ${count} 篇文章标记为已读`);
      return;
    }
    if (ch.mode === "x_bookmarks") {
      const { count } = await sipApi.markAllRead({ origin: "x_bookmark" });
      if (activeChannel() !== ch) return;
      const current = activeArticle();
      if (current && articles().some((a) => a.id === current.id)) activeArticle.set({ ...current, isRead: true });
      articles.update((list) => list.map((a) => ({ ...a, isRead: true })));
      notify(`已将 ${count} 条书签标记为已读`);
      return;
    }
    if (ch.mode !== "qiaomu" && ch.mode !== "personal" && ch.mode !== "obsidian" && ch.mode !== "social") return;
    const { count } = await sipApi.markAllRead({
      origin: ch.mode,
      sourceId: ch.mode === "personal" || ch.mode === "social" ? ch.feedId : ch.sourceId,
    });
    if (ch.mode === "obsidian" && ch.sourceId) updateFolderUnread(ch.sourceId, "clear");
    if (ch.mode === "personal" || ch.mode === "social") {
      if (ch.feedId) {
        personalFeeds.update((list) =>
          list.map((f) => (f.id === ch.feedId ? { ...f, unreadCount: 0 } : f))
        );
      } else {
        const wantSocial = ch.mode === "social";
        personalFeeds.update((list) =>
          list.map((f) => ((f.feedKind === "social") === wantSocial ? { ...f, unreadCount: 0 } : f))
        );
      }
    } else if (ch.mode === "qiaomu") {
      if (ch.sourceId) {
        qiaomuSources.update((list) =>
          list.map((s) => (s.id === ch.sourceId ? { ...s, unreadCount: 0 } : s))
        );
      } else {
        qiaomuSources.update((list) => list.map((s) => ({ ...s, unreadCount: 0 })));
      }
    }
    if (activeChannel() !== ch) return;
    const current = activeArticle();
    if (current && articles().some(a => a.id === current.id)) activeArticle.set({...current, isRead:true});
    articles.update((list) => list.map((a) => ({ ...a, isRead: true })));
    notify(`已将 ${count} 篇文章标记为已读`);
  } catch (e) {
    notify(`操作失败：${String(e)}`, "error");
  }
}

const activeArticleStreamKeys = new Map<string, string>();
const activeEpisodeStreamKeys = new Map<string, string>();
const cancelledChatStreamKeys = new Set<string>();

export function stopActiveArticleChat(articleId: string): { stopped: boolean; hadPartial: boolean } {
  const key = activeArticleStreamKeys.get(articleId);
  if (!key) return { stopped: false, hadPartial: false };
  cancelledChatStreamKeys.add(key);
  activeArticleStreamKeys.delete(articleId);
  const partial =
    articleChatStream()?.articleId === articleId ? (articleChatStream()?.text ?? "") : "";
  articleChatStream.set(null);
  if (articleChatBusyId() === articleId) articleChatBusyId.set(null);
  void sipApi.cancelAiJob({ requestId: key }).catch(() => {});
  clearChatInFlight(`article:${articleId}`);
  const ledger = getArticleChatLedger(articleId);
  ledger.inFlight = false;
  ledger.lastLiveWriteAt = Date.now();

  const savedPartial = buildInterruptedReplyMarkdown(partial);
  if (savedPartial) {
    const modelLabel = activeChatModel() || "AI";
    const createdAt = Date.now();
    const turn: ChatTurn = {
      role: "assistant",
      content: savedPartial,
      model: modelLabel,
    };
    const nextChat = [...(articleChatMemory.get(articleId) ?? articleChat()), turn];
    articleChatMemory.set(articleId, nextChat);
    if (activeArticle()?.id === articleId) {
      articleChat.set(nextChat);
    }
    void sipApi
      .appendChatTurns({
        targetKey: `article:${articleId}`,
        turns: [{ role: "assistant", content: savedPartial, model: modelLabel, createdAt }],
      })
      .catch(() => {});
  }
  notify(savedPartial ? "已停止生成，保留当前内容" : "已停止生成");
  return { stopped: true, hadPartial: Boolean(savedPartial) };
}

export async function askActiveArticle(question: string, deriveImage = false) {
  const art = activeArticle();
  const q = question.trim();
  if (!art || !q) return;
  const prevHistory = articleChat();
  const optimistic = [...prevHistory, { role: "user" as const, content: q }];
  const chatLedger = getArticleChatLedger(art.id);
  chatLedger.inFlight = true;
  chatLedger.lastLiveWriteAt = Date.now();
  articleChat.set(optimistic);
  articleChatMemory.set(art.id, optimistic);
  articleChatBusyId.set(art.id);
  const streamKey = `art-chat:${art.id}:${Date.now()}`;
  activeArticleStreamKeys.set(art.id, streamKey);
  markChatInFlight(`article:${art.id}`, q);
  articleChatStream.set({ articleId: art.id, text: "" });
  const stopPoll = startAiStreamPoll(streamKey, (text) => {
    if (cancelledChatStreamKeys.has(streamKey)) return;
    articleChatStream.set({ articleId: art.id, text });
  });
  try {
    const articleSnap =
      previewSession() || art.sourceId.startsWith("preview") || art.id.startsWith("clip:")
        ? art
        : undefined;
    const memoryPrefix =
      prevHistory.length === 0 ? formatAiMemoryPrefix(sipSettings().aiMemoryMarkdown) : "";
    const promptToSend = memoryPrefix ? `${memoryPrefix}${q}` : q;
    const res = await sipApi.askArticle(
      art.id,
      promptToSend,
      prevHistory.map((m) => ({ role: m.role, content: m.content })),
      activeChatProviderId() || undefined,
      activeChatModel() || undefined,
      streamKey,
      articleSnap,
      deriveImage
    );
    if (cancelledChatStreamKeys.has(streamKey)) return;
    const rawChat: ChatTurn[] =
      Array.isArray(res.chat) && res.chat.length > 0
        ? res.chat
        : [...optimistic, { role: "assistant", content: res.answer, model: res.model }];
    const nextChat: ChatTurn[] = memoryPrefix
      ? rawChat.map((turn, i) =>
          i === prevHistory.length && turn.role === "user" && turn.content.startsWith(memoryPrefix)
            ? { ...turn, content: q }
            : turn
        )
      : rawChat;
    articleChatMemory.set(art.id, nextChat);
    getArticleChatLedger(art.id).lastLiveWriteAt = Date.now();
    if (activeArticle()?.id === art.id) {
      articleChat.set(nextChat);
      return res;
    }
  } catch (e) {
    if (cancelledChatStreamKeys.has(streamKey)) return;
    notify(String(e), "error");
    const errChat: ChatTurn[] = [
      ...optimistic,
      { role: "assistant", content: `抱歉，请求失败：${String(e)}` },
    ];
    articleChatMemory.set(art.id, errChat);
    if (activeArticle()?.id === art.id) {
      articleChat.set(errChat);
    }
  } finally {
    stopPoll();
    clearChatInFlight(`article:${art.id}`);
    if (activeArticleStreamKeys.get(art.id) === streamKey) {
      activeArticleStreamKeys.delete(art.id);
      getArticleChatLedger(art.id).inFlight = false;
      articleChatStream.set(null);
      if (articleChatBusyId() === art.id) articleChatBusyId.set(null);
    }
    cancelledChatStreamKeys.delete(streamKey);
  }
}

export async function rewindActiveArticleChat(keepCount: number): Promise<boolean> {
  const art = activeArticle();
  if (!art) return false;
  const safeKeep = Math.max(0, Math.floor(keepCount));
  const runningKey = activeArticleStreamKeys.get(art.id);
  if (runningKey) {
    cancelledChatStreamKeys.add(runningKey);
    activeArticleStreamKeys.delete(art.id);
    articleChatStream.set(null);
    if (articleChatBusyId() === art.id) articleChatBusyId.set(null);
    clearChatInFlight(`article:${art.id}`);
    void sipApi.cancelAiJob({ requestId: runningKey }).catch(() => {});
  }
  const prev = articleChat();
  const sliced = prev.slice(0, safeKeep);
  const rewindLedger = getArticleChatLedger(art.id);
  rewindLedger.inFlight = false;
  rewindLedger.clearedAt = Date.now();
  rewindLedger.lastLiveWriteAt = rewindLedger.clearedAt;
  articleChat.set(sliced);
  articleChatMemory.set(art.id, sliced);
  try {
    const res = await sipApi.truncateChatTurns({
      targetKey: `article:${art.id}`,
      keepCount: safeKeep,
    });
    if (Array.isArray(res.chat)) {
      articleChatMemory.set(art.id, res.chat);
      if (activeArticle()?.id === art.id) {
        articleChat.set(res.chat);
      }
    }
    return true;
  } catch (e) {
    articleChat.set(prev);
    articleChatMemory.set(art.id, prev);
    notify(`回溯失败：${String(e)}`, "error");
    return false;
  }
}

export async function clearActiveArticleChat() {
  const art = activeArticle();
  articleChat.set([]);
  if (!art) return;
  const clearLedger = getArticleChatLedger(art.id);
  clearLedger.inFlight = false;
  clearLedger.clearedAt = Date.now();
  clearLedger.lastLiveWriteAt = clearLedger.clearedAt;
  articleChatMemory.delete(art.id);
  try {
    await sipApi.clearArticleChat(art.id);
  } catch (e) {
    notify(`清空对话失败：${String(e)}`, "error");
  }
}

// ── Highlights & Quote Poster Actions ─────────────────────────────────────────
export async function saveHighlight(payload: Parameters<typeof sipApi.addHighlight>[0],message="已保存划线") {
  try {
    const { highlight } = await sipApi.addHighlight(payload);
    highlights.update((list) => [highlight, ...list]);
    articles.update((list) =>
      list.map((a) =>
        a.id === payload.sourceId ? { ...a, highlightCount: (a.highlightCount ?? 0) + 1 } : a
      )
    );
    if (message) notify(message);
    return highlight;
  } catch (e) {
    notify(`摘录失败：${String(e)}`, "error");
    return null;
  }
}

export async function saveIndividualChatNotes(
  selectedCount: number,
  writes: readonly {
    turn: AiSelectableTurn;
    highlight: Parameters<typeof sipApi.addHighlight>[0];
  }[]
): Promise<AiSelectableTurn[]> {
  const saved: AiSelectableTurn[] = [];
  for (const { turn, highlight } of writes) {
    if (await saveHighlight(highlight, "")) saved.push(turn);
  }
  const missing = selectedCount - saved.length;
  if (missing > 0) {
    notify(`已保存 ${saved.length} 条，${missing} 条未保存`, "error");
  } else {
    notify(`已逐条保存 ${saved.length} 条笔记`);
  }
  return saved;
}

function refreshFolderBookmarks() {
  void invalidateSavedPages("articles");
  if (!previewSession() && !isEffectiveMediaView() && buildArticleListParams(activeChannel())?.onlyBookmarked) {
    return loadCurrentStream(false);
  }
}

export async function addLocalFolder(folderPath: string, name: string) {
  const res = await sipApi.addObsidianSource({ folderPath, name, recursive: true, writebackMode: "readonly" });
  obsidianSources.set(res.sources);
  vaultRevision.set(res.scan.revision);
  void invalidateSavedPages("articles");
  void loadHighlights();
  await selectChannel({ mode: "obsidian", sourceId: res.source.id, label: res.source.name });
  notify(`已添加「${res.source.name}」，共 ${res.scan.indexed} 篇`);
}

const clippingUrls = new Set<string>();

export interface ClipArrivalHighlight {
  sourceId: string;
  sourceName: string;
  title: string;
  articleId?: string | null;
  pulse: boolean;
}

export const clipArrival = signal<ClipArrivalHighlight | null>(null);
let clipArrivalTimer: ReturnType<typeof setTimeout> | null = null;
let clipArrivalPulseInterval: ReturnType<typeof setInterval> | null = null;

export function triggerClipArrival(sourceId: string, sourceName: string, title: string, articleId?: string | null) {
  if (clipArrivalTimer) clearTimeout(clipArrivalTimer);
  if (clipArrivalPulseInterval) clearInterval(clipArrivalPulseInterval);

  // 剪藏提示不改变阅读布局。
  clipArrival.set({ sourceId, sourceName, title, articleId, pulse: true });

  let ticks = 0;
  clipArrivalPulseInterval = setInterval(() => {
    ticks += 1;
    const cur = clipArrival();
    if (!cur || cur.sourceId !== sourceId) {
      if (clipArrivalPulseInterval) clearInterval(clipArrivalPulseInterval);
      clipArrivalPulseInterval = null;
      return;
    }
    clipArrival.set({ ...cur, pulse: ticks % 2 === 0 });
  }, 520);

  clipArrivalTimer = setTimeout(() => {
    if (clipArrivalPulseInterval) clearInterval(clipArrivalPulseInterval);
    clipArrivalPulseInterval = null;
    clipArrivalTimer = null;
    clipArrival.set(null);
  }, 4800);
}

export async function clipExternalLinkToFolder(url: string) {
  const trimmed = (url || "").trim();
  if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
    notify("请右键点击 http/https 外部链接进行抓取", "error");
    return null;
  }
  if (clippingUrls.has(trimmed)) {
    notify("该链接正在抓取中，请稍候…");
    return null;
  }
  clippingUrls.add(trimmed);
  notify("正在抓取链接…");
  try {
    const res = await sipApi.clipUrlToFolder(trimmed);
    obsidianSources.set(res.sources);
    const ch = activeChannel();
    if (ch.mode === "clips" || (ch.mode === "obsidian" && (!ch.sourceId || ch.sourceId === res.source.id))) {
      void loadCurrentStream(false);
    } else if (!isClipsHubChannel(ch)) {
      lastClipsTab.set({ kind: "all" });
    }
    triggerClipArrival(res.source.id, res.source.name, res.title, res.article?.id ?? null);
    const imgHint = res.imageCount > 0 ? `（含 ${res.imageCount} 张图）` : "";
    notify(`已存入左侧「${res.source.name}」${imgHint}`, "info", {
      label: "立即查看",
      onPress: () => {
        clipArrival.set(null);
        void (async () => {
          await selectChannel({
            mode: "obsidian",
            sourceId: res.source.id,
            label: res.source.name,
          });
          if (res.article?.id) {
            void openArticle(res.article.id);
          }
        })();
      },
    });
    return res;
  } catch (e) {
    notify(`抓取失败：${String(e).replace(/^Error:\s*/i, "")}`, "error");
    return null;
  } finally {
    clippingUrls.delete(trimmed);
  }
}

export async function editLocalFolder(prefs: Pick<ObsidianSource, "id" | "name" | "writebackMode"> & { folderPath?: string }) {
  const { sources } = await sipApi.updateLocalFolder(prefs);
  obsidianSources.set(sources);
  const ch = activeChannel();
  if (ch.mode === "obsidian" && ch.sourceId === prefs.id) {
    activeChannel.set({ ...ch, label: prefs.name });
    if (prefs.folderPath) void loadCurrentStream(false);
  }
  articles.update(list => list.map(a => a.sourceId === prefs.id ? { ...a, sourceName: prefs.name } : a));
  const current = activeArticle();
  if (current?.sourceId === prefs.id) activeArticle.set({ ...current, sourceName: prefs.name });
}

export async function rescanObsidianSource(sourceId?: string) {
  try {
    const res = await sipApi.scanObsidianSource(sourceId);
    obsidianSources.set(res.sources);
    vaultRevision.set(res.scan.revision);
    await refreshFolderBookmarks();
    void loadHighlights();
    if (activeChannel().mode === "obsidian" || activeChannel().mode === "clips") {
      void loadCurrentStream(false);
    }
    notify(`已更新（共 ${res.scan.indexed} 篇）`);
    return res.scan.indexed;
  } catch (e) {
    notify(`扫描失败：${String(e)}`, "error");
    return 0;
  }
}

export async function unmountObsidianSource(id: string) {
  try {
    const res = await sipApi.deleteObsidianSource(id);
    obsidianSources.set(res.sources);
    await refreshFolderBookmarks();
    const ch = activeChannel();
    if (ch.mode === "obsidian" && ch.sourceId === id) {
      await selectChannel({ mode: "qiaomu", label: "精选栏目" });
    }
    notify("已取消订阅，原文件保留在本机");
    return true;
  } catch (e) {
    notify(`取消订阅失败：${String(e)}`, "error");
    return false;
  }
}

const pendingArticleDocNotes = new Map<string, { note: string; saved: ReturnType<typeof saveArticleMeta> }>();

export function articleDocNoteForEdit(article: Pick<RssArticle, "id" | "docNote">): string {
  return pendingArticleDocNotes.get(article.id)?.note ?? article.docNote ?? "";
}

export function saveArticleDocNote(id: string, note: string) {
  const write = () => saveArticleMeta(id, { docNote: note });
  const previous = pendingArticleDocNotes.get(id);
  const saved = previous ? previous.saved.then(write) : write();
  const pending = { note, saved };
  pendingArticleDocNotes.set(id, pending);
  void saved.then(() => {
    if (pendingArticleDocNotes.get(id) === pending) pendingArticleDocNotes.delete(id);
  });
  return saved;
}

export async function saveArticleMeta(
  id: string,
  patch: { labels?: string[]; docNote?: string; triageStatus?: string }
) {
  try {
    const res = await sipApi.updateArticleMeta({ id, ...patch });
    if (res.allLabels) allLabels.set(res.allLabels);
    if (res.article) {
      const updated = res.article;
      const changesRead = patch.triageStatus === "archive" || patch.triageStatus === "inbox";
      const mergeMeta = (a: RssArticle) => a.id === id ? {
        ...a,
        labels: updated.labels,
        docNote: updated.docNote,
        triageStatus: updated.triageStatus,
        isRead: changesRead ? updated.isRead : a.isRead,
      } : a;
      activeArticle.update(cur => cur && mergeMeta(cur));
      articles.update(list => list.map(mergeMeta));
      if (patch.docNote !== undefined || patch.labels !== undefined) {
        const docId = `docnote:${id}`;
        const trimmedNote = (updated.docNote ?? "").trim();
        if (trimmedNote) {
          const projected: HighlightItem = {
            id: docId,
            sourceKind: updated.origin === "obsidian" ? "obsidian" : "article",
            sourceId: id,
            sourceTitle: updated.titleZh || updated.title || "已保存文章",
            sourceAuthor: updated.sourceName || "",
            sourceUrl: updated.link || "",
            quoteOrig: "",
            quoteZh: "",
            note: trimmedNote,
            timeLabel: "",
            createdAt: Date.now(),
            color: "amber",
            tags: updated.labels ?? [],
            anchorJson: '{"kind":"doc_note"}',
            positionOrder: 0,
          };
          highlights.update((list) => {
            const exists = list.some((h) => h.id === docId);
            if (!exists) return [projected, ...list];
            return list.map((h) => (h.id === docId ? projected : h));
          });
        } else if (patch.docNote !== undefined) {
          highlights.update((list) => list.filter((h) => h.id !== docId));
        }
      }
    }
    return res.article;
  } catch (e) {
    notify(`更新笔记元数据失败：${String(e)}`, "error");
    return null;
  }
}

export async function updateHighlightNoteById(id: string, note: string): Promise<boolean> {
  const trimmed = note.trim();
  try {
    await sipApi.updateHighlightNote(id, trimmed);
    highlights.update((list) =>
      list.map((h) => (h.id === id ? { ...h, note: trimmed } : h))
    );
    if (id.startsWith("docnote:")) {
      const articleId = id.slice("docnote:".length);
      const nextNote = trimmed || null;
      const cur = activeArticle();
      if (cur && cur.id === articleId) {
        activeArticle.set({ ...cur, docNote: nextNote });
      }
      articles.update((list) =>
        list.map((a) => (a.id === articleId ? { ...a, docNote: nextNote } : a))
      );
    }
    notify("已更新笔记");
    return true;
  } catch (e) {
    notify(`更新笔记失败：${String(e)}`, "error");
    return false;
  }
}

export async function updateHighlightColorById(id: string, color: string): Promise<boolean> {
  try {
    const res = await sipApi.updateHighlightColor(id, color);
    const nextColor = res?.color || color;
    highlights.update((list) =>
      list.map((h) => (h.id === id ? { ...h, color: nextColor } : h))
    );
    notify(t("highlight.colorUpdated"));
    return true;
  } catch (e) {
    notify(t("highlight.colorUpdateFailed", { error: String(e) }), "error");
    return false;
  }
}

const inFlightHighlightDeletes = new Map<string, Promise<boolean>>();

export async function deleteHighlightById(id: string, message?: string): Promise<boolean> {
  const existing = inFlightHighlightDeletes.get(id);
  if (existing) return existing;

  const task = (async () => {
    try {
      await sipApi.deleteHighlight(id);
      let removed: HighlightItem | undefined;
      highlights.update((list) => {
        const next: HighlightItem[] = [];
        for (const h of list) {
          if (h.id === id) {
            removed = h;
          } else {
            next.push(h);
          }
        }
        return removed ? next : list;
      });
      if (id.startsWith("docnote:")) {
        const articleId = id.slice("docnote:".length);
        const cur = activeArticle();
        if (cur && cur.id === articleId) {
          activeArticle.set({ ...cur, docNote: null });
        }
        articles.update((list) =>
          list.map((a) => (a.id === articleId ? { ...a, docNote: null } : a))
        );
      } else if (removed) {
        if ((removed.sourceKind === "article" || removed.sourceKind === "obsidian") && removed.sourceId) {
          articles.update((list) =>
            list.map((a) =>
              a.id === removed!.sourceId
                ? { ...a, highlightCount: Math.max(0, (a.highlightCount ?? 0) - 1) }
                : a
            )
          );
          const cur = activeArticle();
          if (cur && cur.id === removed.sourceId) {
            activeArticle.set({
              ...cur,
              highlightCount: Math.max(0, (cur.highlightCount ?? 0) - 1),
            });
          }
        } else if (removed.sourceKind === "book" && removed.sourceId) {
          books.update((list) =>
            list.map((b) =>
              b.id === removed!.sourceId
                ? { ...b, highlightCount: Math.max(0, (b.highlightCount ?? 0) - 1) }
                : b
            )
          );
        }
      }
      notify(message ?? t("highlight.deletedNote"));
      return true;
    } catch (e) {
      notify(t("highlight.deleteFailed", { error: String(e) }), "error");
      return false;
    } finally {
      inFlightHighlightDeletes.delete(id);
    }
  })();

  inFlightHighlightDeletes.set(id, task);
  return task;
}

export function openPosterForQuote(draft: PosterDraft) {
  posterDraft.set(draft);
}

// ── Media / SubCast Actions ───────────────────────────────────────────────────
let episodeReqSeq = 0;
const pendingFavorites = signal<ReadonlySet<string>>(new Set());
export const savingEpisodeFavorite = computed(() => pendingFavorites().has(activeEpisodeDetail()?.episode.id ?? ""));

export async function toggleEpisodeFavorite() {
  const detail = activeEpisodeDetail();
  if (!detail || detail.episode.id !== selectedEpisodeId() || savingEpisodeFavorite()) return;
  const id = detail.episode.id;
  const next = !detail.isFavorite;
  pendingFavorites.update(ids => new Set(ids).add(id));
  try {
    const res = await sipApi.setEpisodeFavorite(id, next);
    if (!res.ok || res.isFavorite !== next) throw new Error(t("reader.saveFailed"));
    const patch = (e: MediaEpisode) => e.id === id ? { ...e, isFavorite: next } : e;
    episodes.update(list => list.map(patch));
    activeEpisodeDetail.update(cur => cur?.episode.id === id
      ? { ...cur, episode: patch(cur.episode), isFavorite: next } : cur);
    recordSavedChange("episodes", next, id);
    if (next && !previewSession() && isEffectiveMediaView() &&
        (activeChannel().mode === "bookmarks" || streamFilter() === "bookmarked")) {
      void reloadFilteredStream();
    }
    if (!next && moreEpisodes() && !visibleEpisodes().length && isEffectiveMediaView()) void loadOlderEpisodes();
    notify(t(next ? "reader.savedNotice" : "reader.removedNotice"));
  } catch (error) {
    notify(String(error), "error");
  } finally {
    pendingFavorites.update(ids => {
      const remaining = new Set(ids);
      remaining.delete(id);
      return remaining;
    });
  }
}

// 字幕操作返回整份详情。只接受当前单集的响应，收藏状态以用户最近的操作为准。
export function applyEpisodeStudyDetail(detail: EpisodeDetail) {
  if (selectedEpisodeId() !== detail.episode.id) return;
  const current = activeEpisodeDetail();
  const isFavorite = current?.episode.id === detail.episode.id ? current.isFavorite : detail.isFavorite;
  activeEpisodeDetail.set({ ...detail, isFavorite, episode: { ...detail.episode, isFavorite } });
}

export async function openEpisode(id: string, loaded?: EpisodeDetail): Promise<string | null> {
  if (activeChannel().mode === "clips") {
    clipsActiveDetailKind.set("episode");
  }
  const reqSeq = ++episodeReqSeq;
  selectedEpisodeId.set(id);
  episodeLoading.set(true);
  const stub = episodes().find((e) => e.id === id);
  if (!loaded && stub && activeEpisodeDetail()?.episode.id !== id) {
    const show = mediaShows().find((s) => s.id === stub.showId) ?? null;
    activeEpisodeDetail.set({
      episode: stub,
      show,
      transcript: null,
      zh: null,
      zhEngine: null,
      guide: null,
      deepArticle: null,
      chat: [],
      isFavorite: stub.isFavorite ?? false,
    });
  }
  let resolvedId = id;
  const initialFavorite = activeEpisodeDetail()?.isFavorite;
  try {
    const detail = loaded?.episode.id === id ? loaded : await sipApi.getEpisodeDetail(id);
    if (reqSeq !== episodeReqSeq || selectedEpisodeId() !== id) return null;
    confirmedEpisodeRequest = reqSeq;
    resolvedId = detail.episode.id;
    if (resolvedId !== id) {
      selectedEpisodeId.set(resolvedId);
      episodes.update((list) => {
        if (list.some((e) => e.id === resolvedId)) {
          return list
            .filter((e) => e.id !== id)
            .map((e) => (e.id === resolvedId ? detail.episode : e));
        }
        return list.map((e) => (e.id === id ? detail.episode : e));
      });
    }
    const current = activeEpisodeDetail();
    const isFavorite = current?.episode.id === resolvedId && current.isFavorite !== initialFavorite
      ? current.isFavorite : detail.isFavorite;
    activeEpisodeDetail.set({ ...detail, isFavorite, episode: { ...detail.episode, isFavorite } });
    if (episodes().some(e => e.id === resolvedId && e.isFavorite !== isFavorite)) {
      episodes.update(list => list.map(e => e.id === resolvedId ? { ...e, isFavorite } : e));
    }
    return resolvedId;
  } catch (e) {
    if (reqSeq === episodeReqSeq) {
      notify(`加载单集失败：${String(e)}`, "error");
    }
    return null;
  } finally {
    if (reqSeq === episodeReqSeq && (selectedEpisodeId() === id || selectedEpisodeId() === resolvedId)) {
      episodeLoading.set(false);
    }
  }
}

export type SubscribeSmartResult =
  | { kind: "social" | "rss"; feedId: string; title: string }
  | { kind: "media"; showId?: string; episodeId?: string; title: string };

export async function subscribeSmart(
  input: string,
  preferredKind?: "rss" | "media" | "social",
  group?: string,
  navigateAfter = true,
  silentNotify = false
): Promise<SubscribeSmartResult | undefined> {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (!looksLikeLink(trimmed)) {
    throw new Error(`「${trimmed}」是搜索词而非链接，请直接在发现页搜索并预览节目`);
  }
  const asSocial =
    preferredKind === "social" || (!preferredKind && isLikelySocialUrl(trimmed));
  if (asSocial) {
    const res = await sipApi.subscribeSocial(trimmed, undefined, group);
    personalFeeds.set(res.personalFeeds);
    const isActualSocial = res.feed.feedKind === "social";
    if (navigateAfter) {
      await selectChannel({
        mode: isActualSocial ? "social" : "personal",
        feedId: res.feed.id,
        label: res.feed.title,
      });
    }
    if (!silentNotify) {
      notify(
        isActualSocial
          ? `已订阅动态：${res.feed.title}（拉取 ${res.count} 条）`
          : `已订阅：${res.feed.title}（拉取 ${res.count} 篇）`,
      );
    }
    return {
      kind: isActualSocial ? "social" : "rss",
      feedId: res.feed.id,
      title: res.feed.title,
    };
  }
  const asMedia = preferredKind === "media" || (!preferredKind && isLikelyMediaUrl(trimmed));
  if (asMedia) {
    const res = await sipApi.subscribeMedia(trimmed);
    mediaShows.set(res.shows);
    if (res.collections) mediaCollections.set(res.collections);
    const show = res.added.show;
    const ep = res.added.episode;
    if (show) {
      if (navigateAfter) {
        await selectChannel({ mode: "media", showId: show.id, label: show.title });
      }
      if (!silentNotify) {
        notify(`已订阅视频/播客：${show.title}`);
      }
      return { kind: "media", showId: show.id, title: show.title };
    } else if (ep) {
      if (navigateAfter) {
        if (activeChannel().mode === "clips") {
          await loadCurrentStream(false, ep.id);
        } else {
          await selectChannel({ mode: "media", collection: "imported", label: "音视频" });
          linkPlatformFilter.set("all");
          await reloadFilteredStream();
        }
        await openEpisode(ep.id);
      }
      if (!silentNotify) {
        notify(`已导入单集：${ep.title}`);
      }
      return { kind: "media", episodeId: ep.id, title: ep.title };
    }
    return undefined;
  } else {
    try {
      const res = await sipApi.subscribeRss(trimmed, undefined, group);
      personalFeeds.set(res.personalFeeds);
      const isActualSocial = res.feed.feedKind === "social";
      if (navigateAfter) {
        await selectChannel({
          mode: isActualSocial ? "social" : "personal",
          feedId: res.feed.id,
          label: res.feed.title,
        });
      }
      if (!silentNotify) {
        notify(`已订阅：${res.feed.title}（拉取 ${res.count} 篇）`);
      }
      return {
        kind: isActualSocial ? "social" : "rss",
        feedId: res.feed.id,
        title: res.feed.title,
      };
    } catch (e) {
      const prompted = await tryPromptSocialLogin(e, {
        url: trimmed,
        onRetry: async () => {
          await subscribeSmart(trimmed, preferredKind, group, navigateAfter, silentNotify);
        },
      });
      if (!prompted) throw e;
      return undefined;
    }
  }
}

export async function deletePersonalFeedById(id: string): Promise<boolean> {
  try {
    const wasSocial = personalFeeds().find((f) => f.id === id)?.feedKind === "social";
    const res = await sipApi.deletePersonalFeed(id);
    personalFeeds.set(res.personalFeeds);
    const ch = activeChannel();
    if (ch.mode === "personal" && ch.feedId === id) {
      await selectChannel({ mode: "personal", label: "全部个人订阅" });
    } else if (ch.mode === "social" && ch.feedId === id) {
      await selectChannel({ mode: "social", label: "全部动态" });
    }
    notify(wasSocial ? "已取消动态订阅（收藏动态已保留）" : "已取消 RSS 订阅（收藏文章已保留）");
    return true;
  } catch (e) {
    notify(`删除失败：${String(e)}`, "error");
    return false;
  }
}

export async function updatePersonalFeedMeta(id: string, title: string, group: string) {
  try {
    const prev = personalFeeds().find((f) => f.id === id);
    const res = await sipApi.updatePersonalFeed(id, title, group);
    personalFeeds.set(res.personalFeeds);
    feedFolders.set(res.folders);
    const cleanTitle = title.trim();
    const cleanGroup = group.trim();
    if (cleanTitle && prev && cleanTitle !== prev.title) {
      articles.update((list) =>
        list.map((a) => (a.sourceId === id ? { ...a, sourceName: cleanTitle } : a))
      );
      const curArt = activeArticle();
      if (curArt?.sourceId === id) {
        activeArticle.set({ ...curArt, sourceName: cleanTitle });
      }
      const ch = activeChannel();
      if ((ch.mode === "personal" || ch.mode === "social") && ch.feedId === id) {
        activeChannel.set({ ...ch, label: cleanTitle });
      }
      notify(`已重命名为「${cleanTitle}」`);
    } else if (cleanGroup && cleanGroup !== (prev?.groupName || "").trim()) {
      notify(`已移至分组「${cleanGroup}」`);
    } else if (!cleanGroup && (prev?.groupName || "").trim()) {
      notify("已移出分组");
    } else {
      notify("已更新订阅设置");
    }
    return true;
  } catch (e) {
    notify(`更新失败：${String(e)}`, "error");
    return false;
  }
}

export async function updateQiaomuSourceMeta(
  id: string,
  opts: { name?: string; group?: string; subscribed?: boolean },
  silent = false
) {
  try {
    const prev = qiaomuSources().find((s) => s.id === id);
    const prevName = prev?.name || id;
    const res = await sipApi.updateQiaomuSource({ id, ...opts });
    qiaomuSources.set(res.qiaomuSources);
    feedFolders.set(res.folders);
    const updated = res.qiaomuSources.find((s) => s.id === id);
    const nextName = updated?.name || prevName;
    if (opts.name !== undefined) {
      articles.update((list) =>
        list.map((a) => (a.sourceId === id ? { ...a, sourceName: nextName } : a))
      );
      const curArt = activeArticle();
      if (curArt?.sourceId === id) {
        activeArticle.set({ ...curArt, sourceName: nextName });
      }
      const ch = activeChannel();
      if (ch.mode === "qiaomu" && ch.sourceId === id) {
        activeChannel.set({ ...ch, label: nextName });
      }
      if (!silent) {
        notify(`已重命名为「${nextName}」`);
      }
    } else if (opts.subscribed === false) {
      const ch = activeChannel();
      if (ch.mode === "qiaomu" && ch.sourceId === id) {
        await selectChannel({ mode: "qiaomu", label: "精选栏目" });
      } else if (ch.mode === "qiaomu" || (ch.mode === "personal" && ch.groupName)) {
        void loadCurrentStream(false);
      }
      if (!silent) {
        notify(`已取消订阅「${prevName}」`, "info", {
          label: "撤销",
          onPress: () => void updateQiaomuSourceMeta(id, { subscribed: true }),
        });
      }
    } else if (opts.subscribed === true) {
      if (activeChannel().mode === "qiaomu") {
        void loadCurrentStream(false);
      }
      if (!silent) {
        notify(`已订阅「${nextName}」`);
      }
    } else if (opts.group !== undefined) {
      const ch = activeChannel();
      if (ch.mode === "personal" && ch.groupName) {
        void loadCurrentStream(false);
      }
      if (!silent) {
        const cleanGroup = opts.group.trim();
        notify(cleanGroup ? `已移至分组「${cleanGroup}」` : "已移出分组");
      }
    }
    return true;
  } catch (e) {
    notify(`更新失败：${String(e)}`, "error");
    return false;
  }
}

export async function batchUpdateQiaomuSources(
  ids: string[],
  opts: { group?: string; subscribed?: boolean; silent?: boolean }
) {
  if (ids.length === 0) return false;
  try {
    const res = await sipApi.batchUpdateQiaomuSources({
      ids,
      group: opts.group,
      subscribed: opts.subscribed,
    });
    qiaomuSources.set(res.qiaomuSources);
    feedFolders.set(res.folders);
    const ch = activeChannel();
    if (ch.mode === "qiaomu" || (ch.mode === "personal" && ch.groupName)) {
      void loadCurrentStream(false);
    }
    if (!opts.silent) {
      if (opts.subscribed === false) {
        notify(`已取消订阅 ${ids.length} 个精选源`);
      } else if (opts.subscribed === true) {
        notify(`已订阅 ${ids.length} 个精选源`);
      } else if (opts.group !== undefined) {
        const g = opts.group.trim();
        notify(g ? `已将 ${ids.length} 个精选源移至「${g}」` : `已将 ${ids.length} 个精选源移出分组`);
      }
    }
    return true;
  } catch (e) {
    if (!opts.silent) notify(`批量操作失败：${e instanceof Error ? e.message : String(e)}`, "error");
    return false;
  }
}

export async function batchUpdatePersonalFeeds(
  ids: string[],
  opts: { group?: string; delete?: boolean; silent?: boolean }
) {
  if (ids.length === 0) return false;
  try {
    const res = await sipApi.batchUpdatePersonalFeeds({
      ids,
      group: opts.group,
      delete: opts.delete,
    });
    personalFeeds.set(res.personalFeeds);
    feedFolders.set(res.folders);
    const ch = activeChannel();
    if ((ch.mode === "personal" || ch.mode === "social") && ch.feedId && ids.includes(ch.feedId) && opts.delete) {
      await selectChannel({
        mode: ch.mode,
        label: ch.mode === "social" ? "全部动态" : "全部个人订阅",
      });
    } else if ((ch.mode === "personal" && ch.groupName) ||
      (opts.delete && (ch.mode === "all" || ch.mode === "personal" || ch.mode === "social"))) {
      void loadCurrentStream(false);
    }
    if (!opts.silent) {
      if (opts.delete) {
        notify(`已取消 ${ids.length} 个订阅`);
      } else if (opts.group !== undefined) {
        const g = opts.group.trim();
        notify(g ? `已将 ${ids.length} 个订阅移至「${g}」` : `已将 ${ids.length} 个订阅移出分组`);
      }
    }
    return true;
  } catch (e) {
    if (!opts.silent) notify(`批量操作失败：${e instanceof Error ? e.message : String(e)}`, "error");
    return false;
  }
}

export async function restorePersonalFeedsBatch(feeds: PersonalFeed[], silent = false) {
  if (feeds.length === 0) return false;
  try {
    const res = await sipApi.restorePersonalFeeds(feeds);
    personalFeeds.set(res.personalFeeds);
    feedFolders.set(res.folders);
    const ch = activeChannel();
    if (ch.mode === "all" || ch.mode === "personal" || ch.mode === "social") {
      void loadCurrentStream(false);
    }
    if (!silent) {
      notify(`已恢复 ${res.restored} 个订阅`);
    }
    return true;
  } catch (e) {
    if (!silent) notify(`恢复订阅失败：${e instanceof Error ? e.message : String(e)}`, "error");
    return false;
  }
}

export async function batchMuteSocialFeeds(ids: string[], muted: boolean) {
  if (ids.length === 0) return false;
  const cur = sipSettings().mutedSocialFeedIds ?? [];
  const targetSet = new Set(ids);
  const next = muted
    ? Array.from(new Set([...cur, ...ids]))
    : cur.filter((id) => !targetSet.has(id));
  await updateSipTypography({ mutedSocialFeedIds: next });
  notify(
    muted
      ? `已将 ${ids.length} 个动态源设为静默（不计未读）`
      : `已恢复 ${ids.length} 个动态源的未读计数`
  );
  return true;
}

export async function batchMarkSourcesRead(sourceIds: string[]) {
  if (sourceIds.length === 0) return false;
  try {
    const res = await sipApi.batchMarkSourcesRead(sourceIds);
    const idSet = new Set(sourceIds);
    articles.update((list) =>
      list.map((a) => (idSet.has(a.sourceId) ? { ...a, isRead: true } : a))
    );
    const cur = activeArticle();
    if (cur && idSet.has(cur.sourceId)) {
      activeArticle.set({ ...cur, isRead: true });
    }
    if (res.personalFeeds) {
      personalFeeds.set(res.personalFeeds);
    } else {
      personalFeeds.update((list) =>
        list.map((f) => (idSet.has(f.id) ? { ...f, unreadCount: 0 } : f))
      );
    }
    if (res.obsidianSources) {
      obsidianSources.set(res.obsidianSources);
    }
    if (res.qiaomuSources) {
      qiaomuSources.set(res.qiaomuSources);
    } else {
      qiaomuSources.update((list) =>
        list.map((s) => (idSet.has(s.id) ? { ...s, unreadCount: 0 } : s))
      );
    }
    notify(
      res.count > 0
        ? `已将 ${sourceIds.length} 个订阅源的 ${res.count} 篇内容标为已读`
        : "所选订阅源暂无未读"
    );
    return true;
  } catch (e) {
    notify(`批量标为已读失败：${String(e)}`, "error");
    return false;
  }
}

export async function updateMediaShowMeta(
  id: string,
  opts: { title?: string; group?: string }
) {
  try {
    const res = await sipApi.updateMediaShowMeta({ id, ...opts });
    mediaShows.set(res.shows);
    mediaShowGroups.set(res.showGroups);
    feedFolders.set(res.folders);
    const updated = res.shows.find((s) => s.id === id);
    if (opts.title !== undefined && updated) {
      const ch = activeChannel();
      if (ch.mode === "media" && ch.showId === id) {
        activeChannel.set({ ...ch, label: updated.title });
      }
      if (activeEpisodeDetail()?.show?.id === id) {
        const d = activeEpisodeDetail()!;
        activeEpisodeDetail.set({
          ...d,
          show: d.show ? { ...d.show, title: updated.title } : d.show,
        });
      }
      notify(`已重命名为「${updated.title}」`);
    } else if (opts.group !== undefined) {
      const g = opts.group.trim();
      notify(g ? `已移至分组「${g}」` : "已移出分组");
    }
    return true;
  } catch (e) {
    notify(`更新失败：${String(e)}`, "error");
    return false;
  }
}

export async function moveObsidianSourceToFolder(id: string, group: string) {
  try {
    const res = await sipApi.setObsidianSourceGroup(id, group);
    obsidianSources.set(res.sources);
    feedFolders.set(res.folders);
    const ch = activeChannel();
    if (ch.mode === "personal" && ch.groupName) {
      void loadCurrentStream(false);
    }
    const clean = group.trim();
    notify(clean ? `已移至分组「${clean}」` : "已移出分组");
    return true;
  } catch (e) {
    notify(`移动失败：${String(e)}`, "error");
    return false;
  }
}

export async function markSourceAllRead(
  origin: "qiaomu" | "personal" | "social" | "obsidian",
  sourceId: string,
  label: string
) {
  try {
    const { count } = await sipApi.markAllRead({ origin, sourceId });
    articles.update((list) =>
      list.map((a) => (a.sourceId === sourceId ? { ...a, isRead: true } : a))
    );
    const cur = activeArticle();
    if (cur && cur.sourceId === sourceId) {
      activeArticle.set({ ...cur, isRead: true });
    }
    if (origin === "personal" || origin === "social") {
      personalFeeds.update((list) =>
        list.map((f) => (f.id === sourceId ? { ...f, unreadCount: 0 } : f))
      );
    } else if (origin === "obsidian") {
      updateFolderUnread(sourceId, "clear");
    } else if (origin === "qiaomu") {
      qiaomuSources.update((list) =>
        list.map((s) => (s.id === sourceId ? { ...s, unreadCount: 0 } : s))
      );
    }
    notify(count > 0 ? `已将「${label}」${count} 篇标为已读` : `「${label}」暂无未读`);
  } catch (e) {
    notify(`标为已读失败：${String(e)}`, "error");
  }
}

export async function refreshSingleSource(
  kind: "qiaomu" | "rss" | "social" | "show" | "obsidian",
  id: string,
  label: string
) {
  try {
    if (kind === "qiaomu") {
      const res = await sipApi.syncQiaomu({ sourceId: id, limit: 50 });
      if (res.sources.length > 0) qiaomuSources.set(res.sources);
      if (activeChannel().mode === "qiaomu") void loadCurrentStream(false);
      const added = typeof res.sync.added === "number" ? res.sync.added : res.sync.count;
      notify(added > 0 ? `「${label}」新增 ${added} 篇新内容` : `「${label}」已是最新，暂无新内容`);
    } else if (kind === "rss") {
      const res = await sipApi.refreshPersonal(id);
      if (res?.personalFeeds) {
        personalFeeds.set(res.personalFeeds);
      } else {
        const boot = await sipApi.bootstrap();
        personalFeeds.set(boot.personalFeeds);
      }
      if (activeChannel().mode === "personal") void loadCurrentStream(false);
      const added = typeof res.added === "number" ? res.added : (res.count ?? 0);
      notify(added > 0 ? `「${label}」新增 ${added} 篇新内容` : `「${label}」已是最新，暂无新内容`);
    } else if (kind === "social") {
      const res = await sipApi.refreshSocial(id);
      if (res?.personalFeeds) {
        personalFeeds.set(res.personalFeeds);
      } else {
        const boot = await sipApi.bootstrap();
        personalFeeds.set(boot.personalFeeds);
      }
      if (activeChannel().mode === "social" || activeChannel().mode === "personal") {
        void loadCurrentStream(false);
      }
      const added = typeof res.added === "number" ? res.added : (res.count ?? 0);
      notify(added > 0 ? `「${label}」新增 ${added} 条新动态` : `「${label}」已是最新，暂无新动态`);
    } else if (kind === "show") {
      await sipApi.refreshMedia(id);
      const s = await sipApi.listShows();
      mediaShows.set(s.shows);
      if (s.collections) mediaCollections.set(s.collections);
      if (activeChannel().mode === "media") void loadCurrentStream(false);
      notify(`已刷新「${label}」`);
    } else if (kind === "obsidian") {
      await rescanObsidianSource(id);
    }
  } catch (e) {
    notify(`刷新「${label}」失败：${String(e)}`, "error");
  }
}

let opmlRefreshSeq = 0;

function refreshImportedFeedsInBackground(feedIds: string[]) {
  const unique = Array.from(new Set(feedIds.map((s) => s.trim()).filter(Boolean)));
  if (unique.length === 0) return;
  const seq = ++opmlRefreshSeq;
  void (async () => {
    let totalAdded = 0;
    const chunkSize = 10;
    for (let i = 0; i < unique.length; i += chunkSize) {
      if (seq !== opmlRefreshSeq) return;
      const chunk = unique.slice(i, i + chunkSize);
      try {
        const res = await sipApi.refreshPersonalBatch(chunk);
        if (Array.isArray(res?.personalFeeds)) {
          personalFeeds.set(res.personalFeeds);
        }
        totalAdded += typeof res?.added === "number" ? res.added : 0;
        const m = activeChannel().mode;
        if (m === "all" || m === "personal") {
          void loadCurrentStream(false);
        }
      } catch {
        // Per-feed errors are already recorded on lastError server-side
      }
    }
    if (seq === opmlRefreshSeq && totalAdded > 0) {
      notify(`后台拉取完成，新增 ${totalAdded} 篇文章`);
    }
  })();
}

type OpmlImportApiResult = {
  added: number;
  skipped?: number;
  total?: number;
  addedFeedIds?: string[];
  personalFeeds: PersonalFeed[];
  folders?: string[];
  folderParents?: Record<string, string>;
};

async function applyOpmlImportResult(res: OpmlImportApiResult) {
  personalFeeds.set(res.personalFeeds);
  if (res.folders) {
    feedFolders.set(res.folders);
    if (res.folderParents) folderParents.set(res.folderParents);
  } else {
    const listed = await sipApi.listFolders();
    feedFolders.set(listed.folders);
    if (listed.folderParents) folderParents.set(listed.folderParents);
  }
  const added = res.added ?? 0;
  const skipped = res.skipped ?? 0;
  if (added > 0 && skipped > 0) {
    notify(`已导入 ${added} 个订阅（跳过 ${skipped} 个重复），正在后台拉取最新内容`);
  } else if (added > 0) {
    notify(`已导入 ${added} 个订阅，正在后台拉取最新内容`);
  } else if (skipped > 0) {
    notify(`所有 ${skipped} 个订阅均已存在，无需重复导入`);
  } else {
    notify("未找到可导入的订阅源");
  }
  if (Array.isArray(res.addedFeedIds) && res.addedFeedIds.length > 0) {
    refreshImportedFeedsInBackground(res.addedFeedIds);
  }
}

export async function importOpmlContent(content: string): Promise<OpmlImportApiResult> {
  const res = await sipApi.importOpml(content);
  await applyOpmlImportResult(res);
  return res;
}

export async function importOpmlViaPicker(): Promise<boolean> {
  try {
    const picked = await Picker.pickFiles({
      multiple: false,
      maxSize: 10 * 1024 * 1024,
      filters: [{ name: "OPML / 订阅列表", extensions: ["opml", "xml", "txt"] }],
    }).catch(() => []);
    const first = picked[0];
    if (!first || first.status !== "read" || !first.file) return false;
    const text = await first.file.text();
    await importOpmlContent(text);
    return true;
  } catch (e) {
    notify(`导入失败：${String(e)}`, "error");
    return false;
  }
}

export async function importOpmlFromDrop(drop: {
  uris?: string[];
  files?: Array<{ name: string; status: string; file?: { text(): Promise<string> } | null }>;
}): Promise<boolean> {
  const matchesExt = (name: string) => /\.(?:opml|xml|txt)$/i.test(name.trim());
  const uris = (drop.uris ?? []).filter(matchesExt);
  const files = (drop.files ?? []).filter(
    (f) => f.status === "read" && f.file && matchesExt(f.name)
  );
  if (uris.length === 0 && files.length === 0) {
    notify("请拖入 .opml、.xml 或 .txt 订阅列表文件（电子书请拖到书架）", "error");
    return false;
  }

  let totalAdded = 0;
  let totalSkipped = 0;
  const allAddedIds: string[] = [];
  let lastRes: OpmlImportApiResult | null = null;
  let lastError = "";

  for (const uri of uris) {
    try {
      const res = await sipApi.importOpmlPath(uri);
      lastRes = res;
      totalAdded += res.added ?? 0;
      totalSkipped += res.skipped ?? 0;
      if (Array.isArray(res.addedFeedIds)) allAddedIds.push(...res.addedFeedIds);
    } catch (e) {
      lastError = String(e);
    }
  }
  for (const item of files) {
    try {
      const text = await item.file!.text();
      const res = await sipApi.importOpml(text);
      lastRes = res;
      totalAdded += res.added ?? 0;
      totalSkipped += res.skipped ?? 0;
      if (Array.isArray(res.addedFeedIds)) allAddedIds.push(...res.addedFeedIds);
    } catch (e) {
      lastError = String(e);
    }
  }

  if (lastRes) {
    await applyOpmlImportResult({
      ...lastRes,
      added: totalAdded,
      skipped: totalSkipped,
      addedFeedIds: allAddedIds,
    });
    return true;
  }
  notify(`导入失败：${lastError || "无法解析文件"}`, "error");
  return false;
}

export async function exportOpmlToFile(): Promise<boolean> {
  try {
    const res = await sipApi.exportOpmlFile({ reveal: true });
    if (!res.feedCount) {
      notify("当前暂无可导出的 RSS 订阅源");
      return false;
    }
    notify(`已导出 ${res.feedCount} 个订阅至 ${res.fileName}`);
    return true;
  } catch (e) {
    notify(`导出失败：${String(e)}`, "error");
    return false;
  }
}

export async function createFeedFolder(name: string, parent?: string) {
  const clean = name.trim();
  const cleanParent = parent?.trim() || undefined;
  if (!clean) return false;
  try {
    const res = await sipApi.createFolder(clean, cleanParent);
    feedFolders.set(res.folders);
    if (res.folderParents) folderParents.set(res.folderParents);
    if (cleanParent) {
      const expanded = sipSettings().sidebarExpandedFolders ?? [];
      if (!expanded.includes(cleanParent)) {
        void updateSipTypography({ sidebarExpandedFolders: [...expanded, cleanParent] });
      }
    }
    notify(cleanParent ? `已在「${cleanParent}」下创建「${clean}」` : `已创建「${clean}」`);
    return true;
  } catch (e) {
    notify(`创建分组失败：${String(e)}`, "error");
    return false;
  }
}

export async function setFeedFolderParent(name: string, parent: string | null) {
  const clean = name.trim();
  const cleanParent = parent?.trim() || null;
  if (!clean) return false;
  try {
    const res = await sipApi.setFolderParent(clean, cleanParent);
    feedFolders.set(res.folders);
    folderParents.set(res.folderParents);
    if (cleanParent) {
      const expanded = sipSettings().sidebarExpandedFolders ?? [];
      if (!expanded.includes(cleanParent)) {
        void updateSipTypography({ sidebarExpandedFolders: [...expanded, cleanParent] });
      }
    }
    notify(cleanParent ? `已将「${clean}」设为「${cleanParent}」的子分组` : `已将「${clean}」移出父分组`);
    return true;
  } catch (e) {
    notify(`调整分组层级失败：${String(e)}`, "error");
    return false;
  }
}

export async function renameFeedFolder(oldName: string, newName: string) {
  const next = newName.trim();
  if (!next || next === oldName) return false;
  try {
    const res = await sipApi.renameFolder(oldName, next);
    feedFolders.set(res.folders);
    if (res.folderParents) folderParents.set(res.folderParents);
    personalFeeds.set(res.personalFeeds);
    mediaShowGroups.set(res.showGroups);
    if (res.qiaomuSources) qiaomuSources.set(res.qiaomuSources);
    if (res.obsidianSources) obsidianSources.set(res.obsidianSources);
    if (res.subscriptionOrder) subscriptionOrder.set(res.subscriptionOrder);
    const expanded = sipSettings().sidebarExpandedFolders ?? [];
    if (expanded.includes(oldName)) {
      const updated = expanded.map((f) => (f === oldName ? next : f));
      void updateSipTypography({ sidebarExpandedFolders: Array.from(new Set(updated)) });
    }
    const ch = activeChannel();
    if (ch.mode === "personal" && ch.groupName === oldName) {
      activeChannel.set({ ...ch, groupName: next, label: next });
    }
    notify(`已改名为「${next}」`);
    return true;
  } catch (e) {
    notify(`重命名失败：${String(e)}`, "error");
    return false;
  }
}

export async function deleteFeedFolder(name: string, deleteFeeds = false) {
  try {
    const res = await sipApi.deleteFolder(name, deleteFeeds);
    feedFolders.set(res.folders);
    if (res.folderParents) folderParents.set(res.folderParents);
    personalFeeds.set(res.personalFeeds);
    mediaShowGroups.set(res.showGroups);
    if (res.qiaomuSources) qiaomuSources.set(res.qiaomuSources);
    if (res.obsidianSources) obsidianSources.set(res.obsidianSources);
    if (res.subscriptionOrder) subscriptionOrder.set(res.subscriptionOrder);
    const expanded = sipSettings().sidebarExpandedFolders ?? [];
    if (expanded.includes(name)) {
      void updateSipTypography({ sidebarExpandedFolders: expanded.filter((f) => f !== name) });
    }
    const ch = activeChannel();
    if (ch.mode === "personal" && ch.groupName === name) {
      await selectChannel({ mode: "personal", label: "全部个人订阅" });
    }
    notify(deleteFeeds ? "已删除分组并取消 RSS 订阅" : "已删除分组，订阅已保留");
    return true;
  } catch (e) {
    notify(`删除分组失败：${String(e)}`, "error");
    return false;
  }
}

export async function moveMediaShowToFolder(showId: string, group: string) {
  try {
    const res = await sipApi.setMediaShowGroup(showId, group);
    mediaShowGroups.set(res.showGroups);
    feedFolders.set(res.folders);
    notify(group.trim() ? `已移至分组「${group.trim()}」` : "已移出分组");
    return true;
  } catch (e) {
    notify(`移动失败：${String(e)}`, "error");
    return false;
  }
}

export async function reorderFeedFolders(ordered: string[]) {
  const prev = feedFolders();
  feedFolders.set(ordered);
  try {
    const res = await sipApi.reorderFolders(ordered);
    feedFolders.set(res.folders);
    if (res.folderParents) folderParents.set(res.folderParents);
    return true;
  } catch (e) {
    feedFolders.set(prev);
    notify(`排序失败：${String(e)}`, "error");
    return false;
  }
}

export async function saveSubscriptionOrderBucket(bucket: string, keys: string[]) {
  const prev = subscriptionOrder();
  const next = { ...prev };
  if (keys.length === 0) delete next[bucket];
  else next[bucket] = keys;
  subscriptionOrder.set(next);
  try {
    const res = await sipApi.saveSubscriptionOrder({ bucket, keys });
    subscriptionOrder.set(res.subscriptionOrder);
    return true;
  } catch (e) {
    subscriptionOrder.set(prev);
    notify(`保存排序失败：${String(e)}`, "error");
    return false;
  }
}

export async function saveSubscriptionOrderMap(orders: Record<string, string[]>) {
  const prev = subscriptionOrder();
  subscriptionOrder.set(orders);
  try {
    const res = await sipApi.saveSubscriptionOrder({ orders });
    subscriptionOrder.set(res.subscriptionOrder);
    return true;
  } catch (e) {
    subscriptionOrder.set(prev);
    notify(`保存排序失败：${String(e)}`, "error");
    return false;
  }
}

export async function setSidebarSortMode(mode: SidebarSortMode) {
  await updateSipTypography({ sidebarSortMode: mode });
}

export async function setSidebarSubGrouping(mode: SidebarSubGrouping) {
  await updateSipTypography({ sidebarSubGrouping: mode });
}

export async function toggleSidebarHiddenKey(key: string) {
  const cur = sipSettings().sidebarHiddenKeys ?? [];
  const exists = cur.includes(key);
  const next = exists ? cur.filter((k) => k !== key) : [...cur, key];
  await updateSipTypography({ sidebarHiddenKeys: next });
}

export async function hideSidebarKey(key: string, label: string) {
  const prev = sipSettings().sidebarHiddenKeys ?? [];
  if (prev.includes(key)) return;
  const next = [...prev, key];
  await updateSipTypography({ sidebarHiddenKeys: next });
  notify(`已从侧栏隐藏「${label}」（不退订），可在「编辑侧栏」中恢复`, "info", {
    label: "撤销",
    onPress: () => {
      dismissToast();
      void updateSipTypography({ sidebarHiddenKeys: prev });
    },
  });
}

export async function setSidebarHiddenKeysBatch(keys: string[], hide: boolean) {
  const cur = new Set(sipSettings().sidebarHiddenKeys ?? []);
  for (const k of keys) {
    if (hide) cur.add(k);
    else cur.delete(k);
  }
  await updateSipTypography({ sidebarHiddenKeys: Array.from(cur) });
}

export async function setSidebarExpandedFolders(folders: string[]) {
  await updateSipTypography({ sidebarExpandedFolders: Array.from(new Set(folders)) });
}

export async function setSidebarPinnedKeys(keys: string[]) {
  await updateSipTypography({ sidebarPinnedKeys: Array.from(new Set(keys)) });
}

export async function toggleSidebarPin(key: string, label?: string) {
  const cur = sipSettings().sidebarPinnedKeys ?? [];
  const exists = cur.includes(key);
  const next = exists ? cur.filter((k) => k !== key) : [key, ...cur];
  await updateSipTypography({ sidebarPinnedKeys: next });
  if (label) {
    notify(exists ? `已取消置顶「${label}」` : `已星标置顶「${label}」`);
  }
}

export async function moveSubscriptionToFolder(
  target: {
    kind: "qiaomu" | "rss" | "social" | "show" | "obsidian";
    id: string;
    title: string;
  },
  folder: string,
  silent = false
): Promise<boolean> {
  if (target.kind === "qiaomu") {
    return updateQiaomuSourceMeta(target.id, { group: folder }, silent);
  }
  if (target.kind === "rss" || target.kind === "social") {
    return updatePersonalFeedMeta(target.id, target.title, folder);
  }
  if (target.kind === "show") {
    return updateMediaShowMeta(target.id, { group: folder });
  }
  return moveObsidianSourceToFolder(target.id, folder);
}

export async function deleteMediaShowById(showId: string) {
  try {
    const res = await sipApi.deleteShow(showId);
    mediaShows.set(res.shows);
    const ch = activeChannel();
    if (ch.mode === "media" && ch.showId === showId) {
      await selectChannel({ mode: "media", label: "全部音视频" });
    }
    notify("已移除节目订阅");
    return true;
  } catch (e) {
    notify(`移除失败：${String(e)}`, "error");
    return false;
  }
}

export async function refreshMediaCollectionsCount() {
  try {
    const s = await sipApi.listShows();
    mediaShows.set(s.shows);
    if (s.collections) mediaCollections.set(s.collections);
  } catch {
    // non-fatal
  }
}

export async function importLocalMediaViaPicker(mode: "managed" | "reference" = "managed") {
  try {
    const picked = await sipApi.pickLocalMediaFiles(true);
    if (!picked.paths.length) return 0;
    const res = await sipApi.importLocalMedia(picked.paths, mode);
    if (res.collections) mediaCollections.set(res.collections);
    const freshCount = res.imported.filter((i) => !i.duplicate).length;
    const dupCount = res.imported.filter((i) => i.duplicate).length;
    if (res.imported.length > 0) {
      if (activeChannel().mode === "clips") {
        await loadCurrentStream(false, res.imported[0].episode.id);
      } else {
        await selectChannel({ mode: "media", collection: "imported", label: "音视频" });
        linkPlatformFilter.set("all");
        await reloadFilteredStream();
      }
      if (res.imported.length === 1) {
        void openEpisode(res.imported[0].episode.id);
      }
      const parts: string[] = [];
      if (freshCount > 0) parts.push(`已导入 ${freshCount} 个本地音视频`);
      if (dupCount > 0) parts.push(`${dupCount} 个已在库中`);
      if (res.skipped.length > 0) parts.push(`跳过 ${res.skipped.length} 个不支持的文件`);
      notify(parts.join("，") || "导入完成");
    } else if (res.skipped.length > 0) {
      notify(res.skipped[0].reason || "未找到支持的音视频文件", "error");
    }
    return freshCount;
  } catch (e) {
    notify(`导入本地音视频失败：${String(e)}`, "error");
    return 0;
  }
}

export async function deleteMediaEpisodeById(episodeId: string, deleteManagedFile = false) {
  try {
    const res = await sipApi.deleteMediaEpisode(episodeId, deleteManagedFile);
    if (res.collections) mediaCollections.set(res.collections);
    if (!res.deleted) {
      notify("仅支持删除独立导入的单集或本地文件", "error");
      return false;
    }
    episodes.update((list) => list.filter((e) => e.id !== episodeId));
    void invalidateSavedPages("episodes");
    if (selectedEpisodeId() === episodeId) {
      selectedEpisodeId.set(null);
      activeEpisodeDetail.set(null);
      episodeLoading.set(false);
    }
    if (moreEpisodes() && !visibleEpisodes().length && (isEffectiveMediaView() || activeChannel().mode === "clips")) {
      if (activeChannel().mode === "clips") void loadOlderClips();
      else void loadOlderEpisodes();
    }
    notify(res.removedFile ? "已移除条目并删除托管文件" : "已从音视频库移除");
    return true;
  } catch (e) {
    notify(`移除失败：${String(e)}`, "error");
    return false;
  }
}

export async function renameMediaEpisodeById(episodeId: string, title: string) {
  try {
    const res = await sipApi.renameMediaEpisode(episodeId, title);
    if (res.updated && res.episode) {
      const nextTitle = res.episode.title;
      episodes.update((list) =>
        list.map((e) => (e.id === episodeId ? { ...e, title: nextTitle } : e))
      );
      if (activeEpisodeDetail()?.episode.id === episodeId) {
        activeEpisodeDetail.update((d) =>
          d ? { ...d, episode: { ...d.episode, title: nextTitle } } : d
        );
      }
      notify("已更新标题");
      return true;
    }
    return false;
  } catch (e) {
    notify(`重命名失败：${String(e)}`, "error");
    return false;
  }
}

export async function relocateLocalMediaViaPicker(episodeId: string) {
  try {
    const picked = await sipApi.pickLocalMediaFiles(false);
    if (!picked.paths.length) return false;
    await sipApi.relocateLocalMedia(episodeId, picked.paths[0]);
    if (selectedEpisodeId() === episodeId) {
      void openEpisode(episodeId);
    }
    notify("已重新定位本地文件");
    return true;
  } catch (e) {
    notify(`重新定位失败：${String(e)}`, "error");
    return false;
  }
}

export async function revealLocalMediaById(episodeId: string) {
  try {
    await sipApi.revealLocalMedia(episodeId);
  } catch (e) {
    notify(`无法定位文件：${String(e)}`, "error");
  }
}

export const transcriptFetchErrors = signal<Record<string, string>>({});

export async function fetchOfficialTranscript(episodeId: string) {
  mediaBusyLabel.set("正在拉取官方 / 共享字幕…");
  try {
    const res = await sipApi.fetchTranscript(episodeId);
    const nextErrs = { ...transcriptFetchErrors() };
    delete nextErrs[episodeId];
    transcriptFetchErrors.set(nextErrs);
    if (res.transcript) {
      await openEpisode(episodeId);
      notify(res.source === "official" ? "已获取官方字幕" : "已加载社区共享字幕");
    } else {
      notify("暂无现成字幕，可点击「AI 转写」使用本机或云端引擎识别");
    }
  } catch (e) {
    const msg = String(e).replace(/^Error:\s*/, "");
    transcriptFetchErrors.set({ ...transcriptFetchErrors(), [episodeId]: msg });
    notify(`获取字幕失败：${msg}`, "error");
  } finally {
    mediaBusyLabel.set(null);
  }
}

/** 用用户选择的字幕文件（SRT / VTT / LRC / JSON）替换当前单集字幕，旧字幕可用「恢复上一版字幕」换回。 */
export async function importTranscriptFile(id: string, text: string, filename?: string) {
  try {
    const detail = await sipApi.importTranscript(id, text, filename);
    if (selectedEpisodeId() !== id) return false;
    applyEpisodeStudyDetail(detail);
    const count = detail.transcript?.segments.length ?? 0;
    notify(`已导入字幕（${count} 句）${detail.previousTranscript ? "，可在 ··· 里恢复上一版" : ""}`);
    return true;
  } catch (e) {
    notify("导入字幕失败：" + String(e).replace(/^Error:\s*/, ""), "error");
    return false;
  }
}

export async function restoreTranscript(id: string, token: string) {
  try {
    const detail = await sipApi.restoreTranscript(id, token);
    if (selectedEpisodeId() !== id) return false;
    applyEpisodeStudyDetail(detail);
    notify("已恢复上一版字幕，可再次切换");
    return true;
  } catch (e) {
    notify("恢复失败：" + String(e), "error");
    return false;
  }
}

export async function startEpisodeTranscribe(
  episodeId: string,
  options: { engine: string; model: string; language: string; fastMode?: boolean; autoProofread?: boolean },
  skipShared = false
) {
  try {
    await sipApi.startTranscribe({ id: episodeId, ...options, skipShared });
    const { tasks } = await sipApi.tasks();
    const key = "transcribe:"+episodeId;
    activeTasks.update(list=>[...list.filter(t=>t.id!==key),...tasks.filter(t=>t.id===key && !t.done)]);
    notify(skipShared && activeEpisodeDetail()?.transcript?"正在重新识别，旧字幕仍可阅读":"已开始识别字幕");
  } catch (e) {
    notify(`启动转写失败：${String(e)}`, "error");
  }
}

export async function proofreadActiveEpisode(episodeId: string) {
  try {
    const res = await sipApi.proofreadTranscript(episodeId);
    const { tasks } = await sipApi.tasks();
    activeTasks.set(tasks);
    if (!res.alreadyRunning) {
      notify("已启动 AI 语境精校，将结合简介与热词修错字");
    }
  } catch (e) {
    notify(`启动语境精校失败：${String(e)}`, "error");
  }
}

export async function translateActiveEpisode(
  episodeId: string,
  mode: "auto" | "google" | "llm" = "auto",
  force = false,
  quality?: "fast" | "best",
  quiet = false
) {
  try {
    const res = await sipApi.translateEpisode(episodeId, mode, force, quality);
    auxiliaryModelHealth.reportSuccess("subtitleTranslate");
    if (!quiet && !res.alreadyRunning) {
      const label =
        mode === "google"
          ? "免费极速翻译"
          : mode === "llm" && quality === "best"
            ? "AI 精翻润色"
            : mode === "llm"
              ? "AI 语境精翻"
              : "智能双语翻译";
      notify(`已启动${label}，字幕将逐批实时呈现`);
    }
    const { tasks } = await sipApi.tasks();
    activeTasks.set(tasks);
  } catch (e) {
    auxiliaryModelHealth.reportFailure("subtitleTranslate", e);
    if (!quiet) notify(`启动翻译失败：${String(e)}`, "error");
  }
}

export async function retranslateEpisodeLine(episodeId: string, index: number) {
  try {
    const res = await sipApi.retranslateLine(episodeId, index);
    const cur = activeEpisodeDetail();
    if (cur && cur.episode.id === episodeId) {
      activeEpisodeDetail.set({ ...cur, zh: res.zh });
    }
    notify("已重新翻译该句字幕");
  } catch (e) {
    notify(`重译失败：${String(e)}`, "error");
  }
}

export async function cancelTranslateEpisode(episodeId: string) {
  const taskId = `translate:${episodeId}`;
  try {
    await sipApi.cancelAiJob({ taskId });
    const { tasks } = await sipApi.tasks();
    activeTasks.set(tasks);
    notify("已取消字幕翻译");
  } catch (e) {
    notify(`取消失败：${String(e)}`, "error");
  }
}

type TranscriptWaitDecision =
  | { status: "ready" }
  | { status: "fallback_notes" }
  | { status: "cancelled" }
  | { status: "failed"; error: string };

interface ActiveTranscriptWait {
  episodeId: string;
  startedByWait: boolean;
  resolve: (decision: TranscriptWaitDecision) => void;
  timer: ReturnType<typeof setInterval>;
}

const activeTranscriptWaits = new Map<string, ActiveTranscriptWait>();

function settleTranscriptWait(key: string, decision: TranscriptWaitDecision) {
  const w = activeTranscriptWaits.get(key);
  if (!w) return;
  activeTranscriptWaits.delete(key);
  clearInterval(w.timer);
  w.resolve(decision);
}

export async function cancelEpisodeChatPrep(episodeId: string, stopTranscribe = true) {
  const key = `chat:${episodeId}`;
  const w = activeTranscriptWaits.get(key);
  const shouldStop = stopTranscribe && Boolean(w?.startedByWait);
  settleTranscriptWait(key, { status: "cancelled" });
  episodeChatPrep.set(null);
  if (shouldStop) {
    try {
      const { tasks } = await sipApi.controlTranscription(episodeId, "stop");
      activeTasks.set(tasks);
    } catch {
      // Ignore if transcription already ended
    }
  }
}

export function fallbackEpisodeChatToNotes(episodeId: string) {
  const key = `chat:${episodeId}`;
  settleTranscriptWait(key, { status: "fallback_notes" });
  episodeChatPrep.set(null);
}

/**
 * Ensures an episode has a transcript before running AI Q&A / Guide / Deep Read.
 * Reuses any in-flight `transcribe:{episodeId}` task or starts one using the user's
 * configured default ASR engine (which checks official & SubCast shared captions first).
 */
export async function ensureEpisodeTranscript(
  episodeId: string,
  opts: {
    purpose: "chat" | "guide" | "deep";
    onProgress?: (task: TaskStatus | null, label: string) => void;
  }
): Promise<TranscriptWaitDecision> {
  const cur = activeEpisodeDetail();
  if (cur && cur.episode.id === episodeId && (cur.transcript?.segments?.length ?? 0) > 0) {
    return { status: "ready" };
  }
  try {
    const det = await sipApi.getEpisodeDetail(episodeId);
    if ((det.transcript?.segments?.length ?? 0) > 0) {
      applyEpisodeStudyDetail(det);
      return { status: "ready" };
    }
  } catch {
    // Fall through to transcription attempt
  }

  const rec = recognition(unifiedSettings());
  const taskId = `transcribe:${episodeId}`;
  const alreadyRunning = activeTasks().some((t) => t.id === taskId && !t.done);
  let startedByWait = false;

  if (!alreadyRunning) {
    if (rec.unavailable) {
      return {
        status: "failed",
        error: `当前云端语音识别（${rec.label}）尚未配置 API Key，请在「设置 → 语音识别」配置或切换本机模型`,
      };
    }
    try {
      await sipApi.startTranscribe({
        id: episodeId,
        engine: rec.engine,
        model: rec.model,
        language: rec.language,
        skipShared: false,
      });
      startedByWait = true;
      const { tasks } = await sipApi.tasks();
      activeTasks.update((list) => [
        ...list.filter((t) => t.id !== taskId),
        ...tasks.filter((t) => t.id === taskId && !t.done),
      ]);
    } catch (e) {
      return { status: "failed", error: String(e) };
    }
  }

  const waitKey = `${opts.purpose}:${episodeId}`;
  // Cancel any stale waiter for the same purpose + episode
  settleTranscriptWait(waitKey, { status: "cancelled" });

  return new Promise<TranscriptWaitDecision>((resolve) => {
    const startedAt = Date.now();
    let checkingDetail = false;
    const poll = () => {
      const task = activeTasks().find((t) => t.id === taskId) ?? null;
      opts.onProgress?.(task, rec.label);
      if (task && task.done) {
        if (task.stage === "stopped") {
          settleTranscriptWait(waitKey, { status: "cancelled" });
          return;
        }
        if (task.error) {
          settleTranscriptWait(waitKey, { status: "failed", error: task.error });
          return;
        }
        if (!checkingDetail) {
          checkingDetail = true;
          void sipApi
            .getEpisodeDetail(episodeId)
            .then((det) => {
              applyEpisodeStudyDetail(det);
              if ((det.transcript?.segments?.length ?? 0) > 0) {
                settleTranscriptWait(waitKey, { status: "ready" });
              } else {
                settleTranscriptWait(waitKey, {
                  status: "failed",
                  error: "转写已完成但未生成有效字幕",
                });
              }
            })
            .catch((e) => {
              settleTranscriptWait(waitKey, { status: "failed", error: String(e) });
            });
        }
        return;
      }
      if (!task && Date.now() - startedAt > 4000 && !checkingDetail) {
        checkingDetail = true;
        void sipApi
          .getEpisodeDetail(episodeId)
          .then((det) => {
            applyEpisodeStudyDetail(det);
            if ((det.transcript?.segments?.length ?? 0) > 0) {
              settleTranscriptWait(waitKey, { status: "ready" });
            } else {
              settleTranscriptWait(waitKey, {
                status: "failed",
                error: "字幕转写任务已中断，请重试",
              });
            }
          })
          .catch(() => {
            settleTranscriptWait(waitKey, {
              status: "failed",
              error: "字幕转写任务已中断，请重试",
            });
          });
      }
    };
    const timer = setInterval(poll, 600);
    activeTranscriptWaits.set(waitKey, { episodeId, startedByWait, resolve, timer });
    poll();
  });
}

export async function cancelMediaAiJob(kind: "deep" | "guide", episodeId: string) {
  const waitKey = `${kind}:${episodeId}`;
  if (activeTranscriptWaits.has(waitKey)) {
    const w = activeTranscriptWaits.get(waitKey);
    const shouldStop = Boolean(w?.startedByWait);
    settleTranscriptWait(waitKey, { status: "cancelled" });
    if (shouldStop) {
      try {
        const { tasks } = await sipApi.controlTranscription(episodeId, "stop");
        activeTasks.set(tasks);
      } catch {
        // Ignore if already ended
      }
    }
    return;
  }
  const job = getMediaAiJob(kind, episodeId);
  if (!job) return;
  try {
    await sipApi.cancelAiJob({ requestId: job.reqId });
    notify("已发送取消指令");
  } catch (e) {
    notify(`取消失败：${String(e)}`, "error");
  }
}

export async function generateActiveDeepArticle(episodeId: string, regenerate = false) {
  const key = `deep:${episodeId}`;
  if (mediaAiJobs()[key]) return;
  const streamKey = `ep-deep:${episodeId}:${Date.now()}`;
  mediaAiJobs.update((prev) => ({
    ...prev,
    [key]: {
      episodeId,
      kind: "deep",
      startedAt: Date.now(),
      modelLabel: resolveScenarioModelLabel("article"),
      reqId: streamKey,
    },
  }));
  const setQueueStatus = (status: string | undefined) => {
    mediaAiJobs.update((prev) => {
      const cur = prev[key];
      return cur ? { ...prev, [key]: { ...cur, queueStatus: status } } : prev;
    });
  };
  let stopPoll: (() => void) | null = null;
  try {
    const prep = await ensureEpisodeTranscript(episodeId, {
      purpose: "deep",
      onProgress: (task, label) => {
        const pct = task && task.progress > 0 ? ` ${Math.round(task.progress * 100)}%` : "";
        const detail = task?.message ? ` · ${task.message}` : "";
        setQueueStatus(`步骤 1/2 · 正在获取逐字稿（${label}${pct}）${detail}`);
      },
    });
    if (prep.status === "cancelled") {
      notify("已取消精读生成");
      return;
    }
    if (prep.status === "failed") {
      notify(`获取字幕失败：${prep.error}`, "error", {
        label: "语音识别设置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("voice", "asr");
        },
      });
      return;
    }
    setQueueStatus("步骤 2/2 · 已获取逐字稿，正在生成深度精读…");
    episodeDeepStream.set({ episodeId, text: "" });
    stopPoll = startAiStreamPoll(
      streamKey,
      (text) => {
        episodeDeepStream.set({ episodeId, text });
      },
      (status) => {
        setQueueStatus(status || undefined);
      }
    );
    await sipApi.generateDeepArticle(
      episodeId,
      regenerate,
      undefined,
      undefined,
      streamKey
    );
    await openEpisode(episodeId);
    notify("精读长文已生成");
  } catch (e) {
    const msg = String(e);
    if (msg.includes("已取消") || msg.includes("已重置")) {
      notify("已取消精读生成");
    } else if (classifyAiError(e)?.kind === "relogin") {
      notify(`生成精读失败：${msg}`, "error");
    } else if (isMissingAiKeyError(e)) {
      notify("尚未连接 AI 模型或本机 Agent，配置后即可生成精读", "info", {
        label: "去配置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("ai");
        },
      });
    } else {
      notify(`生成精读失败：${msg}`, "error");
    }
  } finally {
    stopPoll?.();
    episodeDeepStream.set(null);
    mediaAiJobs.update((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }
}

export async function generateActiveGuide(episodeId: string, regenerate = false) {
  const key = `guide:${episodeId}`;
  if (mediaAiJobs()[key]) return;
  const streamKey = `ep-guide:${episodeId}:${Date.now()}`;
  mediaAiJobs.update((prev) => ({
    ...prev,
    [key]: {
      episodeId,
      kind: "guide",
      startedAt: Date.now(),
      modelLabel: resolveScenarioModelLabel("guide"),
      reqId: streamKey,
    },
  }));
  const setQueueStatus = (status: string | undefined) => {
    mediaAiJobs.update((prev) => {
      const cur = prev[key];
      return cur ? { ...prev, [key]: { ...cur, queueStatus: status } } : prev;
    });
  };
  let stopPoll: (() => void) | null = null;
  try {
    const prep = await ensureEpisodeTranscript(episodeId, {
      purpose: "guide",
      onProgress: (task, label) => {
        const pct = task && task.progress > 0 ? ` ${Math.round(task.progress * 100)}%` : "";
        const detail = task?.message ? ` · ${task.message}` : "";
        setQueueStatus(`步骤 1/2 · 正在获取逐字稿（${label}${pct}）${detail}`);
      },
    });
    if (prep.status === "cancelled") {
      notify("已取消导读生成");
      return;
    }
    if (prep.status === "failed") {
      notify(`获取字幕失败：${prep.error}`, "error", {
        label: "语音识别设置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("voice", "asr");
        },
      });
      return;
    }
    setQueueStatus("步骤 2/2 · 已获取逐字稿，正在生成 AI 导读…");
    episodeGuideStream.set({ episodeId, text: "" });
    stopPoll = startAiStreamPoll(
      streamKey,
      (text) => {
        episodeGuideStream.set({ episodeId, text });
      },
      (status) => {
        setQueueStatus(status || undefined);
      }
    );
    await sipApi.generateGuide(
      episodeId,
      regenerate,
      undefined,
      undefined,
      streamKey
    );
    await openEpisode(episodeId);
    notify("AI 导读已生成");
  } catch (e) {
    const msg = String(e);
    if (msg.includes("已取消") || msg.includes("已重置")) {
      notify("已取消导读生成");
    } else if (classifyAiError(e)?.kind === "relogin") {
      notify(`生成导读失败：${msg}`, "error");
    } else if (isMissingAiKeyError(e)) {
      notify("尚未连接 AI 模型或本机 Agent，配置后即可使用", "info", {
        label: "去配置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("ai");
        },
      });
    } else {
      notify(`生成导读失败：${msg}`, "error");
    }
  } finally {
    stopPoll?.();
    episodeGuideStream.set(null);
    mediaAiJobs.update((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }
}

export async function askActiveEpisode(
  episodeId: string,
  question: string,
  reset = false,
  options?: { allowNotesFallback?: boolean }
) {
  const q = question.trim();
  if (!q) return;
  const curBefore = activeEpisodeDetail();
  const prevChat = curBefore && curBefore.episode.id === episodeId ? curBefore.chat : null;
  if (curBefore && curBefore.episode.id === episodeId) {
    const baseChat = reset ? [] : curBefore.chat;
    activeEpisodeDetail.set({
      ...curBefore,
      chat: [...baseChat, { role: "user", content: q }],
    });
  }

  let useNotesFallback = Boolean(options?.allowNotesFallback);
  if (!useNotesFallback) {
    const hasSubNow =
      curBefore &&
      curBefore.episode.id === episodeId &&
      (curBefore.transcript?.segments?.length ?? 0) > 0;
    if (!hasSubNow) {
      const rec = recognition(unifiedSettings());
      episodeChatPrep.set({
        episodeId,
        engineLabel: rec.label,
        message: "正在查找官方/共享字幕或准备转写…",
        progress: 0,
      });
      const prep = await ensureEpisodeTranscript(episodeId, {
        purpose: "chat",
        onProgress: (task, label) => {
          episodeChatPrep.set({
            episodeId,
            engineLabel: label,
            message: task?.message || "正在转写音频生成逐字稿…",
            progress: task?.progress ?? 0,
          });
        },
      });
      episodeChatPrep.set(null);
      if (prep.status === "cancelled") {
        const curNow = activeEpisodeDetail();
        if (curNow && curNow.episode.id === episodeId && prevChat) {
          activeEpisodeDetail.set({ ...curNow, chat: prevChat });
        }
        notify("已取消本次问答");
        return;
      }
      if (prep.status === "failed") {
        const curNow = activeEpisodeDetail();
        if (curNow && curNow.episode.id === episodeId && prevChat) {
          activeEpisodeDetail.set({ ...curNow, chat: prevChat });
        }
        notify(`获取字幕失败：${prep.error}`, "error", {
          label: "语音识别设置",
          onPress: () => {
            toastMessage.set(null);
            openSettingsPage("voice", "asr");
          },
        });
        return;
      }
      if (prep.status === "fallback_notes") {
        useNotesFallback = true;
      }
    }
  }

  mediaBusyLabel.set(
    useNotesFallback ? "AI 正在基于本集简介思考…" : "AI 正在结合完整逐字稿思考…"
  );
  const streamKey = `ep-chat:${episodeId}:${Date.now()}`;
  activeEpisodeStreamKeys.set(episodeId, streamKey);
  markChatInFlight(`media:${episodeId}`, q);
  episodeChatStream.set({ episodeId, text: "" });
  const stopPoll = startAiStreamPoll(streamKey, (text) => {
    if (cancelledChatStreamKeys.has(streamKey)) return;
    episodeChatStream.set({ episodeId, text });
  });
  try {
    const res = await sipApi.askEpisode(
      episodeId,
      q,
      reset,
      activeChatProviderId() || undefined,
      activeChatModel() || undefined,
      streamKey,
      useNotesFallback
    );
    if (cancelledChatStreamKeys.has(streamKey)) return;
    const cur = activeEpisodeDetail();
    if (cur && cur.episode.id === episodeId) {
      activeEpisodeDetail.set({ ...cur, chat: res.chat });
    }
  } catch (e) {
    if (cancelledChatStreamKeys.has(streamKey)) return;
    if (classifyAiError(e)?.kind === "relogin") {
      notify(`AI 问答失败：${String(e)}`, "error");
    } else if (isMissingAiKeyError(e)) {
      notify("尚未连接 AI 模型或本机 Agent，配置后即可问答", "info", {
        label: "去配置",
        onPress: () => {
          toastMessage.set(null);
          openSettingsPage("ai");
        },
      });
    } else {
      notify(`AI 问答失败：${String(e)}`, "error");
    }
  } finally {
    stopPoll();
    clearChatInFlight(`media:${episodeId}`);
    if (activeEpisodeStreamKeys.get(episodeId) === streamKey) {
      activeEpisodeStreamKeys.delete(episodeId);
      episodeChatStream.set(null);
      mediaBusyLabel.set(null);
    }
    cancelledChatStreamKeys.delete(streamKey);
  }
}

export async function rewindActiveEpisodeChat(keepCount: number): Promise<boolean> {
  const detail = activeEpisodeDetail();
  if (!detail) return false;
  const episodeId = detail.episode.id;
  const safeKeep = Math.max(0, Math.floor(keepCount));
  const runningKey = activeEpisodeStreamKeys.get(episodeId);
  if (runningKey) {
    cancelledChatStreamKeys.add(runningKey);
    activeEpisodeStreamKeys.delete(episodeId);
    episodeChatStream.set(null);
    mediaBusyLabel.set(null);
    clearChatInFlight(`media:${episodeId}`);
    void sipApi.cancelAiJob({ requestId: runningKey }).catch(() => {});
  }
  const prev = detail.chat;
  const sliced = prev.slice(0, safeKeep);
  activeEpisodeDetail.set({ ...detail, chat: sliced });
  try {
    const res = await sipApi.truncateChatTurns({
      targetKey: `media:${episodeId}`,
      keepCount: safeKeep,
    });
    const cur = activeEpisodeDetail();
    if (cur && cur.episode.id === episodeId && Array.isArray(res.chat)) {
      activeEpisodeDetail.set({ ...cur, chat: res.chat });
    }
    return true;
  } catch (e) {
    const cur = activeEpisodeDetail();
    if (cur && cur.episode.id === episodeId) {
      activeEpisodeDetail.set({ ...cur, chat: prev });
    }
    notify(`回溯失败：${String(e)}`, "error");
    return false;
  }
}

export function stopActiveEpisodeChat(episodeId: string): { stopped: boolean; hadPartial: boolean } {
  const key = activeEpisodeStreamKeys.get(episodeId);
  if (!key) {
    if (episodeChatPrep()?.episodeId === episodeId) {
      void cancelEpisodeChatPrep(episodeId);
      return { stopped: true, hadPartial: false };
    }
    return { stopped: false, hadPartial: false };
  }
  cancelledChatStreamKeys.add(key);
  activeEpisodeStreamKeys.delete(episodeId);
  const partial =
    episodeChatStream()?.episodeId === episodeId ? (episodeChatStream()?.text ?? "") : "";
  episodeChatStream.set(null);
  mediaBusyLabel.set(null);
  void sipApi.cancelAiJob({ requestId: key }).catch(() => {});
  clearChatInFlight(`media:${episodeId}`);

  const savedPartial = buildInterruptedReplyMarkdown(partial);
  if (savedPartial) {
    const modelLabel = activeChatModel() || "AI";
    const cur = activeEpisodeDetail();
    if (cur && cur.episode.id === episodeId) {
      activeEpisodeDetail.set({
        ...cur,
        chat: [...cur.chat, { role: "assistant", content: savedPartial, model: modelLabel }],
      });
    }
    void sipApi
      .appendChatTurns({
        targetKey: `media:${episodeId}`,
        turns: [{ role: "assistant", content: savedPartial, model: modelLabel, createdAt: Date.now() }],
      })
      .catch(() => {});
  }
  notify(savedPartial ? "已停止生成，保留当前内容" : "已停止生成");
  return { stopped: true, hadPartial: Boolean(savedPartial) };
}

export const activeThemeId = currentThemeId;
export const activeColorMode = currentColorMode;
export const activeUiLanguage = currentUiLanguage;
let appearanceTouchedByUser = false;
let uiLanguageTouchedByUser = false;

export async function initSavedUiLanguage() {
  try {
    const raw = await Storage.getItem("sip_ui_language");
    if (uiLanguageTouchedByUser) return;
    applySipUiLanguage(raw ?? DEFAULT_SIP_UI_LANGUAGE);
  } catch {
    if (!uiLanguageTouchedByUser) {
      applySipUiLanguage(DEFAULT_SIP_UI_LANGUAGE);
    }
  }
}

export async function setAppUiLanguage(lang: SipUiLanguage) {
  uiLanguageTouchedByUser = true;
  const nextLang = normalizeSipUiLanguage(lang);
  applySipUiLanguage(nextLang);
  void Storage.setItem("sip_ui_language", nextLang).catch(() => {});
  if (unifiedSettings()) {
    await updateSipTypography({ uiLanguage: nextLang });
  }
}

export const activeUiTypography = currentUiTypography;

function extractUiTypography(sip?: Partial<SipSettings> | null): SipUiTypography {
  return normalizeUiTypography({
    zh: sip?.uiFontZh ?? "",
    en: sip?.uiFontEn ?? "",
    mono: sip?.uiFontMono ?? "",
    scale: sip?.uiFontScale ?? 1,
  });
}

function uiTypographyToSipPatch(typo: SipUiTypography): Partial<SipSettings> {
  return {
    uiFontPreset: typo.preset,
    uiFontZh: typo.zh,
    uiFontEn: typo.en,
    uiFontMono: typo.mono,
    uiFontScale: typo.scale,
  };
}

function persistAppearanceCache(
  themeId: SipThemeId,
  colorMode: SipColorMode,
  uiTypography: SipUiTypography
) {
  void Storage.setItem(
    "sip_appearance",
    JSON.stringify({ themeId, colorMode, uiTypography })
  ).catch(() => {});
}

export async function initSavedAppearance() {
  try {
    const raw = await Storage.getItem("sip_appearance");
    if (appearanceTouchedByUser) return;
    if (!raw) {
      applySipAppearance(DEFAULT_SIP_THEME_ID, DEFAULT_SIP_COLOR_MODE, DEFAULT_UI_TYPOGRAPHY);
      return;
    }
    const parsed = JSON.parse(raw) as {
      themeId?: string;
      colorMode?: string;
      uiTypography?: Partial<SipUiTypography>;
    };
    applySipAppearance(
      parsed.themeId,
      parsed.colorMode,
      parsed.uiTypography ? normalizeUiTypography(parsed.uiTypography) : DEFAULT_UI_TYPOGRAPHY
    );
  } catch {
    if (!appearanceTouchedByUser) {
      applySipAppearance(DEFAULT_SIP_THEME_ID, DEFAULT_SIP_COLOR_MODE, DEFAULT_UI_TYPOGRAPHY);
    }
  }
}

export async function setAppTheme(themeId: SipThemeId) {
  appearanceTouchedByUser = true;
  const nextTheme = normalizeSipThemeId(themeId);
  const mode = currentColorMode();
  const typo = currentUiTypography();
  applySipAppearance(nextTheme, mode, typo);
  persistAppearanceCache(nextTheme, mode, typo);
  if (unifiedSettings()) {
    await updateSipTypography({ themeId: nextTheme, colorMode: mode });
  }
}

export async function setAppColorMode(mode: SipColorMode) {
  appearanceTouchedByUser = true;
  const nextMode = normalizeSipColorMode(mode);
  const themeId = currentThemeId();
  const typo = currentUiTypography();
  applySipAppearance(themeId, nextMode, typo);
  persistAppearanceCache(themeId, nextMode, typo);
  if (unifiedSettings()) {
    await updateSipTypography({ themeId, colorMode: nextMode });
  }
}

export async function setAppUiTypography(patch: Partial<SipUiTypography>): Promise<boolean> {
  appearanceTouchedByUser = true;
  const next = normalizeUiTypography({ ...currentUiTypography(), ...patch });
  if (next.zh && isOptionalBuiltInFont(next.zh)) {
    const ok = await ensureBuiltInFont(next.zh);
    if (!ok) {
      notify(t("fonts.downloadFailed", { name: fontDisplayLabel(next.zh) }), "error");
      return false;
    }
  }
  const themeId = currentThemeId();
  const mode = currentColorMode();
  applySipAppearance(themeId, mode, next);
  persistAppearanceCache(themeId, mode, next);
  if (unifiedSettings()) {
    await updateSipTypography(uiTypographyToSipPatch(next));
  }
  return true;
}

export async function applyAppUiFontPreset(presetId: "modern" | "editorial"): Promise<boolean> {
  const preset = UI_FONT_PRESETS.find((p) => p.id === presetId);
  if (!preset) return false;
  return setAppUiTypography({ zh: preset.zh, en: preset.en, mono: preset.mono });
}

export async function resetAppUiTypography(): Promise<boolean> {
  return setAppUiTypography({ ...DEFAULT_UI_TYPOGRAPHY });
}

export async function toggleAppColorMode() {
  const next: SipColorMode = colorScheme() === "dark" ? "light" : "dark";
  await setAppColorMode(next);
}

export async function updateSipTypography(patch: Partial<SipSettings>) {
  const u = unifiedSettings();
  const next = { ...sipSettings(), ...patch };
  if (u) {
    bumpSettingsWriteEpoch();
    unifiedSettings.set({ ...u, sip: next });
  }
  const writeEpoch = getSettingsWriteEpoch();
  try {
    const saved = await sipApi.saveSettings({ sip: next });
    if (getSettingsWriteEpoch() <= writeEpoch + 1) {
      unifiedSettings.set(saved);
    }
    if (saved?.sip && typeof saved.sip === "object" && Object.keys(saved.sip).length > 5) {
      const savedSip = saved.sip as unknown as Record<string, unknown>;
      const missing = Object.entries(patch)
        .filter(([k, v]) => v !== undefined && v !== null && !(k in savedSip))
        .map(([k]) => k);
      if (missing.length > 0) {
        notify(
          `当前原生内核版本滞后（缺少字段：${missing.join(", ")}），请重新完整打包并重启 Sip`,
          "error"
        );
      }
    }
  } catch (e) {
    notify(`保存阅读偏好失败：${String(e)}`, "error");
  }
}

export async function tryPromptSocialLogin(
  err: unknown,
  opts: {
    url?: string | null;
    label?: string;
    retried?: boolean;
    onRetry?: () => void | Promise<void>;
  } = {},
): Promise<boolean> {
  if (opts.retried) return false;
  const platform = inferSocialAuthPlatform(err, opts.url);
  if (!platform) return false;

  const cfg = await sipApi.getSocialConfig().catch(() => null);
  const isLoggedIn =
    platform === "x"
      ? Boolean(cfg?.xCookieConfigured)
      : platform === "weibo"
        ? Boolean(cfg?.weiboCookieConfigured)
        : platform === "zhihu"
          ? Boolean(cfg?.zhihuCookieConfigured)
          : platform === "xiaohongshu"
            ? Boolean(cfg?.xhsCookieConfigured)
            : platform === "wechat"
              ? Boolean(cfg?.wechatMpConfigured)
              : platform === "reddit"
                ? Boolean(cfg?.redditCookieConfigured)
                : Boolean(cfg?.jikeCookieConfigured);

  const msg = String(err ?? "");
  const explicitAuthHint =
    msg.includes("登录态失效") ||
    msg.includes("过期") ||
    msg.includes("重新登录") ||
    msg.includes("未登录") ||
    msg.includes("401") ||
    msg.includes("登录小红书") ||
    msg.includes("登录 Reddit");

  if (isLoggedIn && !explicitAuthHint) return false;

  const platName =
    platform === "x"
      ? "X"
      : platform === "jike"
        ? "即刻"
        : platform === "zhihu"
          ? "知乎"
          : platform === "xiaohongshu"
            ? "小红书"
            : platform === "wechat"
              ? "微信公众平台"
              : platform === "reddit"
                ? "Reddit"
                : "微博";
  const reason = opts.label
    ? `读取「${opts.label}」需要先登录${platName}，登录成功后将自动继续`
    : `请先登录${platName}，登录成功后将自动继续`;

  socialLoginPrompt.set({
    platform,
    reason,
    onSuccess: opts.onRetry,
  });
  return true;
}

export async function toggleMuteSocialFeed(feedId: string) {
  const cur = sipSettings().mutedSocialFeedIds ?? [];
  const exists = cur.includes(feedId);
  const next = exists ? cur.filter((id) => id !== feedId) : [...cur, feedId];
  await updateSipTypography({ mutedSocialFeedIds: next });
  notify(exists ? "已恢复该动态源未读计数" : "已将该动态源设为静默（不计未读）");
}

export async function openSingleUrlInReader(
  url: string,
  retried = false,
  searchOrigin?: () => DiscoverReturnState | null,
) {
  const clean = url.trim();
  if (!clean) return;
  notify("正在提取正文以供精读…");
  try {
    const res = await sipApi.clipSocialUrl(clean);
    const searchReturn = searchOrigin?.();
    if (searchReturn === null) return;
    const feedTitle = res.authorName || res.article.sourceName || res.article.title;
    const feedUrl = res.authorFeedUrl || clean;
    const feedUrlLow = feedUrl.toLowerCase();
    const isRssLike =
      !isLikelySocialUrl(feedUrl) &&
      (res.platform === "wechat" ||
        res.platform === "web" ||
        res.article.origin !== "social" ||
        feedUrlLow.startsWith("wechat-mp://") ||
        feedUrlLow.includes("mp.weixin.qq.com"));
    await openPreviewArticle(
      res.article,
      [res.article],
      feedTitle,
      feedUrl,
      isRssLike
        ? {
            kind: "rss",
            url: feedUrl,
            title: feedTitle,
          }
        : {
            kind: "social",
            input: feedUrl,
            title: feedTitle,
            platform: res.platform ?? undefined,
          },
      searchReturn,
    );
  } catch (e) {
    if (searchOrigin?.() === null) return;
    if (
      await tryPromptSocialLogin(e, {
        url: clean,
        label: clean,
        retried,
        onRetry: () => openSingleUrlInReader(clean, true, searchOrigin),
      })
    ) {
      return;
    }
    notify(`提取单篇失败：${String(e)}`, "error");
  }
}
