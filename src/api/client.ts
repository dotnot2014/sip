/**
 * [INPUT]: detectAgents 声明是否为后台发现。用 videoArtifacts 的任务和作品类型约束视频接口。depends on SipEngine from "sip-native" and domain interfaces from ../types
 * [OUTPUT]: writeWindowPlacementLog 写入主窗口位置诊断日志。importTranscript 上传字幕文件文本替换单集字幕。成功收藏、划线和播放后检查图标进度。appIcons 读取图鉴和切换图标。按语义查找历史对话。携带纠错旧值和绘图出处。按原会话编号切换助理对话。查询 Pinterest 作者与画板。调用传书、书库和 PDF 批注接口。传递本轮看图创作意图、原图编号和新图方案。Pinterest 读取本机会话与待选画板。听写按本次录音编号启动、读取音量、结束或取消。学习回顾和主动提醒开关独立。pause_auto 取消自动消息。全文接口返回正文和可选视频、封面。主动消息传递界面语言。助理按需返回独立的下一句预测。追问传递语言、独立的学习材料和重试共用的轮次编号。文章偏好可附原句。按已确认的原句查另一篇未读段落。限时选读和观点对照直接从本地选材。点击历史划线时重查来源。剪藏回执带最近一条划线编号。独立登录窗打开、读取和关闭共用一次登录会话。支持书内查词仅访问本地词典。从已选对话提炼笔记。区分自动与手动登录检查。getWechatCircuitStatus 读取本机冷却秒数。shortcutPointer 用 NSH 坐标返回按键时的鼠标位置。exportPdf 透传本次阅读的字体名。简报 deferTranslation 让首屏只等本机结果。 previewCatalogFont 下载指定开源字体。addCatalogFont 将预览加入导入列表。queryDiscovery 提供目录分页和匹配总数。latestWindowsRelease 返回可下载的正式版本号和大小。listSystemVoices 返回本机可用音色。downloadCaptionPreview 按原文、译文和行序绘制字幕。查询本机字幕和画质上限，随导出请求提交选择。getSavedCounts 读取站内两类收藏数。listEpisodes 可仅查收藏。换篇附带期次日期，原生端拒绝过期选择。文章与节目可按 afterId 续页。listEpisodes 在分页前按标题、播放状态和分组筛选。shutdownAgentPool 在应用退出时释放本机 Agent。batchMarkArticlesRead 按文章 ID 标记列表已读。getArticle 允许预取时关闭已读写入。`generateXhsSlides`/`generateArticleXhsSlides`/`generateBookXhsSlides` 支持 `streamKey` 流式进度/取消与 `aiWarning` 诊断回传；新增 getSettingsWriteEpoch/bumpSettingsWriteEpoch 拦截 saveSettings 写入代次以防止慢返回读取覆盖最新设置；新增 listSystemFonts 与 deleteBookFont 字体接口（importBookFont 支持 applyToBook）。study 按单集连接原生精听操作。按快照标识恢复上一版单集。缓存分类清理与单集识别控制。文章列表（`listArticles`）与节目接口均提供 `offset` 偏移量与 `hasMore` 后续页标识，个人源与动态源刷新直接返回 `personalFeeds`。 独立保存 Cohere 选择。分组移动/拖拽排序与订阅桶排序（`reorderFolders`/`saveSubscriptionOrder`）返回保存后的顺序。新增 translateBilingualParagraphs 批量双语对照翻译、hydrateWeiboArticle 微博长文按需水合、restorePersonalFeeds 与 batchMarkSourcesRead 订阅批量整理接口。exports typed async sipApi methods covering local folders, Bootstrap, walk preview translation, RSS, Discovery, Media/ASR, Knowledge Highlights, WeRead book modes and chapters, poster preview and save, 选文翻译、查词、生词出处与复习、设置
 * [POS]: Single IPC gateway between TSX store/components and the Rust ext/sip-native engine
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AiVideoArtifactData, VideoAction, VideoGenOptions, ResearchMode } from "../utils/videoArtifacts";
import type { VideoSource } from "../utils/videoSource";
import { SipEngine } from "sip-native";
import type {
  ActivityHistoryRecord,
  PdfFonts,
  AgentCatalogItem,
  AgentCliUpdateInfo,
  AgentCliUpdateRunResult,
  AgentModelOption,
  AgentPoolStatus,
  AmbientConnection,
  AssistantAskEffects,
  AssistantConfig,
  AssistantMemoryFiles,
  AssistantMessage,
  AssistantPersonaOverride,
  AssistantStatePayload,
  AssistantNextStep,
  AssistantPickCard,
  AssistantStudy,
  ArticleArchiveStatus,
  BookAppearance,
  BookAudioState,
  BookBookmark,
  BookChatSession,
  BookDetailPayload,
  BookItem,
  BookLookupResponse,
  BookMetadataCandidate,
  BookQuickPrompt,
  BookServerInfo,
  RemoteBrowseResponse,
  WebDavStatus,
  WebDavSyncReport,
  WebDavTestResponse,
  BrainSearchHit,
  CalibreBookItem,
  ChatTurn,
  CustomFontEntry,
  DiagnosticsReport,
  RearviewEntry,
  RearviewSnapshot,
  RearviewStats,
  DiscoveryItem,
  DiscoveredVault,
  EpisodeDetail,
  GutenbergResult,
  HighlightItem,
  HnDiscussionBundle,
  YoutubeVideoSummary,
  HnTopicId,
  JikeFollowingResult,
  KindleConfig,
  KindleSmtpConfig,
  KindleSmtpSendResult,
  KindleSmtpStatus,
  KindleSyncResult,
  BookPluginPreview,
  BookPluginStatus,
  ExternalBookCandidate,
  InstalledBookPlugin,
  OpdsCatalog,
  WeReadUploadAccount,
  WeReadUploadQrPoll,
  WeReadUploadQrStart,
  WeReadUploadTask,
  LegadoExploreSource,
  LegadoPurifyRule,
  LegadoSearchCandidate,
  LegadoSearchGroup,
  LegadoSourceImportPreview,
  LegadoSourceItem,
  LegadoSourceSummary,
  LegadoSwitchCandidate,
  LocalAgentInfo,
  LocalAsrModel,
  MacOsVoiceItem,
  McpStatusPayload,
  MediaEpisode,
  MediaPreviewResult,
  MediaSearchResult,
  MediaShow,
  NetworkCheckItem,
  ObsidianExportResult,
  ObsidianSource,
  PersonalFeed,
  PinterestImportList,
  PinterestSearchResult,
  PosterResult,
  QiaomuEbookCandidate,
  QiaomuSource,
  DailyBriefingPayload,
  BriefingPrewarmedAssets,
  BriefingVideoState,
  StartBriefingVideoParams,
  RecommendFeedPayload,
  RemoteModelInfo,
  RssArticle,
  ScannedWordItem,
  SentenceAnalysisResult,
  WordMemoryTipsResult,
  RssPreviewResult,
  SocialConfigStatus,
  SocialContentItem,
  SocialPreviewResult,
  SocialSearchPerson,
  StarterPack,
  StatsOverviewPayload,
  StatsRange,
  SystemFontEntry,
  TaskStatus,
  SubtitleFont,
  VideoDownloadFeatures,
  VideoDownloadChoices,
  Transcript,
  UnifiedSettings,
  VocabBookResponse,
  VocabLookupResult,
  WordAtlasBrief,
  WordAtlasEntry,
  WordAtlasSfxName,
  VocabWord,
  WeReadPopularItem,
  WeReadStatus,
  XBookmarksStatus,
  XSyncSettings,
  XTombstone,
  ZhihuFollowingResult,
} from "../types";

let settingsWriteEpoch = 0;

export function getSettingsWriteEpoch(): number {
  return settingsWriteEpoch;
}

export function bumpSettingsWriteEpoch(): number {
  return ++settingsWriteEpoch;
}

export type SaveSettingsPayload = {
  useCohere?: boolean;
  sip?: UnifiedSettings["sip"];
  subcast?: Record<string, unknown>;
  apiKey?: { provider: string; key: string };
};

let saveSettingsImpl = (payload: SaveSettingsPayload) =>
  rpc<UnifiedSettings>("/settings/save", payload);

export const LEGACY_KERNEL_UPGRADE_HINT =
  "当前 Sip 原生内核版本较旧，不支持此新功能，请前往「设置 → 关于与更新」升级到最新版本并重启";

export function isUnknownRouteError(err: unknown): boolean {
  const msg = String(err ?? "");
  return (
    msg.includes("未知接口路由") ||
    msg.includes("原生内核版本较旧") ||
    /unknown route/i.test(msg)
  );
}

async function rpc<T>(route: string, body: Record<string, unknown> = {}): Promise<T> {
  try {
    const raw = await SipEngine.request(route, JSON.stringify(body));
    return JSON.parse(raw) as T;
  } catch (err) {
    const msg = String(err ?? "");
    if (msg.includes("未知接口路由") || /unknown route/i.test(msg)) {
      throw new Error(LEGACY_KERNEL_UPGRADE_HINT);
    }
    throw err;
  }
}

// 只通知成功写入。API 层不依赖图鉴状态，也不传递用户内容。
let iconActivity: (() => void) | undefined;
export function onIconActivity(notify: () => void) {
  iconActivity = notify;
  return () => { if (iconActivity === notify) iconActivity = undefined; };
}
function trackIconProgress<T extends { ok?: boolean; ignored?: boolean; highlight?: HighlightItem }>(result: T): T {
  if (result.highlight || (result.ok && !result.ignored)) iconActivity?.();
  return result;
}

export type AppIconId = "orange" | "classic" | "apricot" | "porcelain" | "straw" | "blocks";
export interface IconShelf {
  selected: AppIconId;
  items: { id: AppIconId; value: number; goal: number; unlocked: boolean }[];
  newly: AppIconId[];
  colors: string[];
  tracks: number[];
  today: boolean;
}

export interface ArticleFulltextResult {
  contentHtml: string;
  videoUrl?: string | null;
  image?: string | null;
}

interface BatchReadResult {
  count: number;
  personalFeeds: PersonalFeed[];
  obsidianSources?: ObsidianSource[];
  qiaomuSources?: QiaomuSource[];
}

export const sipApi = {
  shortcutPointer: (primaryHeight: number): number[] => {
    // 老内核或无桌面时，选屏回退到 Sip 窗口。
    try { return SipEngine.shortcutPointer?.(primaryHeight) ?? []; }
    catch { return []; }
  },
  study: <T>(id:string,action:string,params:Record<string,unknown>={})=>rpc<T>("/media/study",{...params,id,action}),
  readingCache: (clear?: "images"|"books") => rpc<{images:number;books:number}>("/cache",{clear}),
  controlTranscription: (id:string, action:"pause"|"resume"|"stop") =>
    rpc<{tasks:TaskStatus[]}>("/media/transcription/control",{id,action}),
  bootstrap: () =>
    rpc<{
      qiaomuSources: QiaomuSource[];
      personalFeeds: PersonalFeed[];
      folders?: string[];
      folderParents?: Record<string, string>;
      showGroups?: Record<string, string>;
      shows: MediaShow[];
      mediaCollections?: { linkCount: number; localCount: number };
      settings: UnifiedSettings;
      books?: BookItem[];
      bookAppearance?: BookAppearance;
      bookPrompts?: BookQuickPrompt[];
      bookServer?: BookServerInfo;
      obsidianSources?: ObsidianSource[];
      subscriptionOrder?: Record<string, string[]>;
      allLabels?: string[];
      vaultRevision?: number;
      xBookmarkCount?: number;
    }>("/bootstrap"),

  getSavedCounts: () => rpc<{ articles: number; episodes: number }>("/saved/counts"),

  tasks: () => rpc<{ tasks: TaskStatus[] }>("/tasks"),

  activityHistory: (limit = 100) =>
    rpc<{ items: ActivityHistoryRecord[]; hasOutputFiles?: boolean }>(
      "/activity/history",
      { limit }
    ),

  upsertActivityHistory: (record: ActivityHistoryRecord) =>
    rpc<{ ok: boolean }>(
      "/activity/upsert",
      record as unknown as Record<string, unknown>
    ),

  clearCompletedActivityHistory: (scope?: "all" | "tasks") =>
    rpc<{ ok: boolean; deleted?: number }>(
      "/activity/clear-completed",
      scope ? { scope } : {}
    ),

  dismissActivityHistory: (id: string) =>
    rpc<{ ok: boolean; deleted?: number }>("/activity/dismiss", { id }),

  exportActivityArtifact: (payload: { path: string; title?: string }) =>
    rpc<{ ok: boolean; path: string }>("/activity/export-artifact", payload),

  rescanActivityHistory: (limit = 100) =>
    rpc<{ added: number; items: ActivityHistoryRecord[] }>("/activity/rescan", {
      limit,
    }),

  openActivityOutputs: (kind?: "video" | "image" | "all") =>
    rpc<{ ok: boolean; path?: string }>(
      "/activity/open-outputs",
      kind ? { kind } : {}
    ),

  appendChatTurns: (payload: {
    targetKey: string;
    turns: Array<{
      role: "user" | "assistant";
      content: string;
      model?: string;
      createdAt?: number;
    }>;
    sessionId?: string;
  }) =>
    rpc<{
      ok: boolean;
      chat?: Array<{ role: "user" | "assistant"; content: string; model?: string; createdAt?: number }>;
      session?: BookChatSession;
      sessions?: BookChatSession[];
    }>("/chat/append", payload),

  truncateChatTurns: (payload: {
    targetKey: string;
    keepCount: number;
    sessionId?: string;
  }) =>
    rpc<{
      ok: boolean;
      chat?: ChatTurn[];
      sessionId?: string;
      session?: BookChatSession;
      sessions?: BookChatSession[];
    }>("/chat/truncate", payload),

  readAiStream: (key: string, offset?: number) =>
    rpc<{
      text?: string;
      delta?: string;
      offset?: number;
      reset?: boolean;
      status?: string;
    }>("/ai/stream", offset === undefined ? { key } : { key, offset }),

  cancelAiJob: (payload: { requestId?: string; taskId?: string }) =>
    rpc<{ ok: boolean }>("/ai/cancel", payload),

  warmAi: (payload?: { providerId?: string; model?: string }) =>
    rpc<{ ok: boolean; kind?: string; providerId?: string }>("/ai/warm", payload ?? {}),

  // ── RSS & Readwise Triage ─────────────────────────────────────────────────
  syncQiaomu: (
    opts: {
      sourceId?: string;
      divider?: string;
      cursor?: string;
      limit?: number;
      syncSources?: boolean;
    } = {}
  ) =>
    rpc<{
      sources: QiaomuSource[];
      sync: { count: number; added?: number; hasMore: boolean; nextCursor: string | null };
    }>("/rss/qiaomu/sync", opts),

  listArticles: (opts: {
    origin?: string;
    sourceId?: string;
    divider?: string;
    groupName?: string;
    onlyBookmarked?: boolean;
    onlyUnread?: boolean;
    query?: string;
    sort?: "latest" | "recommended";
    afterId?: string;
    sessionId?: string;
    refreshSeed?: number;
    limit?: number;
    offset?: number;
  }) => rpc<{ articles: RssArticle[]; hasMore?: boolean; sessionId?: string }>("/rss/articles", opts),

  getArticle: (id: string, { markRead = true } = {}) =>
    rpc<{ article: RssArticle; chat?: ChatTurn[] }>("/rss/article", { id, markRead }),

  setArticleRead: (id: string, read: boolean) => rpc<{ ok: boolean }>("/rss/read", { id, read }),

  setArticleBookmark: (id: string, bookmarked: boolean) =>
    rpc<{ ok: boolean }>("/rss/bookmark", { id, bookmarked }).then(result => bookmarked ? trackIconProgress(result) : result),

  deleteArticle: (id: string, trashFile = false) =>
    rpc<{
      ok: boolean;
      deleted: boolean;
      trashedFile: boolean;
      origin?: RssArticle["origin"];
      sourceId?: string;
      wasUnread?: boolean;
      snapshot?: unknown;
      sources?: ObsidianSource[] | null;
    }>("/article/delete", { id, trashFile }),

  restoreArticle: (snapshot: unknown) =>
    rpc<{
      ok: boolean;
      restored: boolean;
      article?: RssArticle | null;
      sources?: ObsidianSource[] | null;
    }>("/article/restore", { snapshot }),

  markAllRead: (opts: { origin?: string; sourceId?: string }) =>
    rpc<{ count: number }>("/rss/mark-all-read", opts),

  previewRss: (url: string, title?: string) =>
    rpc<RssPreviewResult>("/rss/preview", { url, title }),

  previewWebArticle: (url: string) =>
    rpc<{ ok: boolean; article: RssArticle }>("/web/preview-article", { url }),

  subscribeRss: (url: string, title?: string, group?: string) =>
    rpc<{ feed: PersonalFeed; count: number; personalFeeds: PersonalFeed[] }>("/rss/personal/subscribe", {
      url,
      title,
      group,
    }),

  refreshPersonal: (feedId?: string) =>
    rpc<{ count?: number; added?: number; feeds?: number; items?: number; personalFeeds?: PersonalFeed[] }>(
      "/rss/personal/refresh",
      { feedId }
    ),

  refreshPersonalBatch: (feedIds: string[]) =>
    rpc<{ feeds?: number; items?: number; added?: number; personalFeeds: PersonalFeed[] }>(
      "/rss/personal/refresh",
      { feedIds }
    ),

  updatePersonalFeed: (id: string, title: string, group: string) =>
    rpc<{ personalFeeds: PersonalFeed[]; folders: string[] }>("/rss/personal/update", {
      id,
      title,
      group,
    }),

  updateQiaomuSource: (payload: {
    id: string;
    name?: string;
    group?: string;
    subscribed?: boolean;
  }) =>
    rpc<{ qiaomuSources: QiaomuSource[]; folders: string[] }>("/rss/qiaomu/update", payload),

  batchUpdateQiaomuSources: (payload: {
    ids: string[];
    group?: string;
    subscribed?: boolean;
  }) =>
    rpc<{ qiaomuSources: QiaomuSource[]; folders: string[] }>("/rss/qiaomu/batch", payload),

  batchUpdatePersonalFeeds: (payload: {
    ids: string[];
    group?: string;
    delete?: boolean;
  }) =>
    rpc<{ personalFeeds: PersonalFeed[]; folders: string[] }>("/rss/personal/batch", payload),

  restorePersonalFeeds: (feeds: PersonalFeed[]) =>
    rpc<{ restored: number; personalFeeds: PersonalFeed[]; folders: string[] }>(
      "/rss/personal/restore",
      { feeds }
    ),

  batchMarkSourcesRead: (sourceIds: string[]) =>
    rpc<BatchReadResult>("/rss/sources/batch-read", { sourceIds }),

  batchMarkArticlesRead: (articleIds: string[]) =>
    rpc<BatchReadResult>("/rss/articles/batch-read", { articleIds }),

  deletePersonalFeed: (id: string) =>
    rpc<{ personalFeeds: PersonalFeed[] }>("/rss/personal/delete", { id }),

  listFolders: () =>
    rpc<{
      folders: string[];
      folderParents?: Record<string, string>;
      showGroups: Record<string, string>;
    }>("/rss/folders/list"),

  moveFolder: (name: string, up: boolean) =>
    rpc<{ folders: string[]; folderParents?: Record<string, string> }>("/rss/folders/move", {
      name,
      up,
    }),

  reorderFolders: (folders: string[]) =>
    rpc<{ folders: string[]; folderParents?: Record<string, string> }>("/rss/folders/reorder", {
      folders,
    }),

  saveSubscriptionOrder: (
    payload: { bucket: string; keys: string[] } | { orders: Record<string, string[]> }
  ) => rpc<{ subscriptionOrder: Record<string, string[]> }>("/rss/subscriptions/order", payload),

  createFolder: (name: string, parent?: string) =>
    rpc<{ folders: string[]; folderParents?: Record<string, string> }>("/rss/folders/create", {
      name,
      ...(parent ? { parent } : {}),
    }),

  setFolderParent: (name: string, parent: string | null) =>
    rpc<{ folders: string[]; folderParents: Record<string, string> }>("/rss/folders/set-parent", {
      name,
      parent,
    }),

  renameFolder: (oldName: string, newName: string) =>
    rpc<{
      folders: string[];
      folderParents?: Record<string, string>;
      personalFeeds: PersonalFeed[];
      showGroups: Record<string, string>;
      qiaomuSources?: QiaomuSource[];
      obsidianSources?: ObsidianSource[];
      subscriptionOrder?: Record<string, string[]>;
    }>("/rss/folders/rename", { oldName, newName }),

  deleteFolder: (name: string, deleteFeeds = false) =>
    rpc<{
      folders: string[];
      folderParents?: Record<string, string>;
      personalFeeds: PersonalFeed[];
      showGroups: Record<string, string>;
      qiaomuSources?: QiaomuSource[];
      obsidianSources?: ObsidianSource[];
      subscriptionOrder?: Record<string, string[]>;
    }>("/rss/folders/delete", { name, deleteFeeds }),

  setMediaShowGroup: (id: string, group: string) =>
    rpc<{ showGroups: Record<string, string>; folders: string[] }>("/media/show/group", {
      id,
      group,
    }),

  updateMediaShowMeta: (payload: { id: string; title?: string; group?: string }) =>
    rpc<{ shows: MediaShow[]; showGroups: Record<string, string>; folders: string[] }>(
      "/media/show/update",
      payload
    ),

  importOpml: (xml: string) =>
    rpc<{
      added: number;
      skipped?: number;
      total?: number;
      addedFeedIds?: string[];
      personalFeeds: PersonalFeed[];
      folders?: string[];
      folderParents?: Record<string, string>;
    }>("/rss/opml/import", { xml }),

  importOpmlPath: (path: string) =>
    rpc<{
      added: number;
      skipped?: number;
      total?: number;
      addedFeedIds?: string[];
      personalFeeds: PersonalFeed[];
      folders?: string[];
      folderParents?: Record<string, string>;
    }>("/rss/opml/import-path", { path }),

  exportOpml: () => rpc<{ xml: string }>("/rss/opml/export"),

  exportOpmlFile: (opts?: { outputDir?: string; reveal?: boolean }) =>
    rpc<{ path: string; fileName: string; bytes: number; feedCount: number; xml: string }>(
      "/rss/opml/export-file",
      opts ?? {}
    ),

  askArticle: (
    id: string,
    question: string,
    history: { role: string; content: string }[],
    providerId?: string,
    model?: string,
    streamKey?: string,
    article?: RssArticle,
    deriveImage = false
  ) =>
    rpc<{ answer: string; model: string; chat?: ChatTurn[]; imageBrief?: string | null; imageNumbers?: number[] }>("/rss/article/ask", {
      deriveImage,
      id,
      question,
      history,
      providerId,
      model,
      streamKey,
      ...(article ? { article } : {}),
    }),

  clearArticleChat: (id: string) =>
    rpc<{ ok: boolean }>("/rss/article/chat-clear", { id }),

  // ── Discovery Catalog ─────────────────────────────────────────────────────
  queryDiscovery: (collection: string, query: string, limit = 60, offset = 0) =>
    rpc<{ items: DiscoveryItem[]; total: number }>("/discovery/query", { collection, query, limit, offset }),

  // ── SubCast Video & Podcast Media Engine ──────────────────────────────────
  searchMedia: (query: string, country?: string) =>
    rpc<{ results: MediaSearchResult[]; warning?: string | null }>("/media/search", {
      query,
      country,
    }),

  previewMedia: (input: string, cachedOnly = false) =>
    rpc<MediaPreviewResult>("/media/preview", { input, cachedOnly }),

  listShows: () =>
    rpc<{ shows: MediaShow[]; collections?: { linkCount: number; localCount: number } }>("/media/shows"),

  listEpisodes: (
    showId?: string,
    limit = 80,
    offset = 0,
    collection?: "link" | "local" | "imported",
    platform?: string,
    scopeShowIds?: string[],
    filters?: { onlyFavorites?: boolean; afterId?: string; titleQuery?: string; playbackFilter?: "unread" | "transcribed" }
  ) =>
    rpc<{
      episodes: MediaEpisode[];
      hasMore: boolean;
      canLoadRemoteHistory?: boolean;
      remoteHistoryExhausted?: boolean;
      totalEpisodes?: number;
    }>("/media/episodes", {
      showId,
      limit,
      offset,
      ...(collection ? { collection } : {}),
      ...(platform ? { platform } : {}),
      ...(scopeShowIds !== undefined ? { scopeShowIds } : {}),
      ...filters,
    }),

  loadMoreShowHistory: (showId: string, count = 50) =>
    rpc<{
      added: number;
      total: number;
      hasMore: boolean;
      exhausted: boolean;
      engine: string;
    }>("/media/show/load-more", { showId, count }),

  loadAllShowHistory: (showId: string) =>
    rpc<{ started: boolean; taskId: string; alreadyRunning?: boolean }>(
      "/media/show/load-all-history",
      { showId }
    ),

  cancelShowHistory: (showId: string) =>
    rpc<{ cancelled: boolean }>("/media/show/cancel-history", { showId }),

  deleteMediaEpisode: (id: string, deleteManagedFile = false) =>
    rpc<{
      deleted: boolean;
      removedFile: boolean;
      collections?: { linkCount: number; localCount: number };
    }>("/media/episode/delete", { id, deleteManagedFile }),

  renameMediaEpisode: (id: string, title: string) =>
    rpc<{ updated: boolean; episode?: MediaEpisode | null }>("/media/episode/rename", { id, title }),

  pickLocalMediaFiles: (multiple = true) =>
    rpc<{ paths: string[] }>("/media/local/pick", { multiple }),

  importLocalMedia: (paths: string[], mode: "managed" | "reference" = "managed") =>
    rpc<{
      imported: Array<{ episode: MediaEpisode; duplicate: boolean }>;
      skipped: Array<{ path: string; reason: string }>;
      collections?: { linkCount: number; localCount: number };
    }>("/media/local/import", { paths, mode }),

  relocateLocalMedia: (id: string, path: string) =>
    rpc<{ ok: boolean; sourcePath: string }>("/media/local/relocate", { id, path }),

  revealLocalMedia: (id: string) =>
    rpc<{ ok: boolean; path: string }>("/media/local/reveal", { id }),

  localMediaStats: () =>
    rpc<{ localEpisodes: number; managedFiles: number; managedBytes: number }>("/media/local/stats"),

  subscribeMedia: (input: string) =>
    rpc<{
      added: { show?: MediaShow | null; episode?: MediaEpisode | null };
      shows: MediaShow[];
      collections?: { linkCount: number; localCount: number };
    }>("/media/subscribe", { input }),

  seedStarterMedia: (force = false) =>
    rpc<{
      seeded: boolean;
      showId: string;
      episodeId: string;
      shows: MediaShow[];
    }>("/media/seed-starter", { force }),

  refreshMedia: (showId?: string) => rpc<Record<string, unknown>>("/media/refresh", { showId }),

  deleteShow: (showId: string) => rpc<{ shows: MediaShow[] }>("/media/show/delete", { showId }),

  restoreTranscript: (id: string, token: string) => rpc<EpisodeDetail>("/media/transcription/restore", { id, token }),
  importTranscript: (id: string, text: string, filename?: string) =>
    rpc<EpisodeDetail>("/media/transcription/import", { id, text, filename }),
  getEpisodeDetail: (id: string) => rpc<EpisodeDetail>("/media/episode", { id }),

  copyMediaImage: (params: { url: string; referer?: string }) =>
    rpc<{ dataUrl: string; mime: string; bytes: number }>("/media/asset/copy-image", params),

  downloadMediaAsset: (params: {
    url: string;
    kind: "image" | "video" | "audio";
    title?: string;
    referer?: string;
    originUrl?: string;
  }) =>
    rpc<{
      ok: boolean;
      path?: string;
      fileName?: string;
      bytes?: number;
      taskId?: string;
      started?: boolean;
      title?: string;
    }>("/media/asset/download", params),

  cancelMediaDownload: (taskId: string) =>
    rpc<{ ok: boolean; cancelled: boolean }>("/media/download/cancel", { taskId }),

  downloadCaptionPreview: (params: {
    subtitleFont: SubtitleFont; text: string; translation?: string; originalFirst: boolean; fetch: boolean;
  }) =>
    rpc<{ dataUrl?: string; family?: string; needsDownload?: boolean }>(
      "/media/download/caption-preview", params
    ),

  videoDownloadOptions: (episodeId: string, playbackSec?: number) =>
    rpc<VideoDownloadFeatures>("/media/episode/download-options", { episodeId, playbackSec }),

  exportEpisodeMedia: (episodeId: string, choices?: VideoDownloadChoices) =>
    rpc<{
      done?: boolean;
      path?: string;
      fileName?: string;
      taskId?: string;
      started?: boolean;
      alreadyRunning?: boolean;
    }>("/media/episode/export-file", { episodeId, ...choices }),

  resolveVideoStream: (
    videoId: string,
    fresh = false,
    mode?: "native-hls" | "proxy-hls" | "mp4"
  ) =>
    rpc<{
      url: string;
      kind?: "hls" | "mp4";
      hls?: boolean;
      duration?: number;
      expiresAt?: number;
    }>("/media/video-stream", { videoId, fresh, ...(mode ? { mode } : {}) }),

  youtubeAuthStatus: () => rpc<{ signedIn: boolean }>("/media/youtube-auth/status"),
  youtubeAuthRefresh: () =>
    rpc<{ ok: boolean; signedIn: boolean }>("/media/youtube-auth/refresh"),
  youtubeSignOut: () =>
    rpc<{ ok: boolean; signedIn: boolean; cleared?: number }>("/media/youtube-auth/sign-out"),
  youtubeSearch: (query: string, mode: "channel" | "video" = "channel", limit = 16) =>
    rpc<{
      results: Array<{
        kind: "channel" | "video";
        id?: string;
        videoId?: string;
        title: string;
        author: string;
        authorUrl?: string | null;
        intro?: string;
        cover?: string | null;
        feedUrl: string;
        duration?: number | null;
        viewsText?: string;
        publishedText?: string;
        source: "youtube";
        isVideo: true;
        subscribed: boolean;
      }>;
      signedIn: boolean;
    }>("/media/youtube/search", { query, mode, limit }),
  youtubeSubscriptions: () =>
    rpc<{
      items: Array<{
        id: string;
        title: string;
        author: string;
        authorUrl?: string | null;
        intro?: string;
        cover?: string | null;
        feedUrl: string;
        source: "youtube";
        subscribed: boolean;
      }>;
      total: number;
    }>("/media/youtube/subscriptions"),

  bilibiliAuthStatus: () =>
    rpc<{
      signedIn: boolean;
      mid?: string | null;
      uname?: string | null;
      face?: string | null;
    }>("/media/bilibili-auth/status"),
  bilibiliAuthRefresh: () =>
    rpc<{
      signedIn: boolean;
      mid?: string | null;
      uname?: string | null;
      face?: string | null;
    }>("/media/bilibili-auth/refresh"),
  bilibiliSignOut: () =>
    rpc<{ ok: boolean; signedIn: boolean; cleared?: number }>("/media/bilibili-auth/sign-out"),
  bilibiliSearch: (query: string, mode: "channel" | "video" = "channel", limit = 16) =>
    rpc<{
      results: Array<{
        kind: "channel" | "video";
        videoId?: string;
        bvid?: string;
        title: string;
        author: string;
        authorUrl?: string | null;
        intro?: string;
        cover?: string | null;
        feedUrl: string;
        duration?: number | null;
        views?: number | null;
        publishedAt?: number | null;
        episodes?: number | null;
        followers?: number | null;
        source: "bilibili";
        isVideo: true;
        subscribed: boolean;
      }>;
      signedIn: boolean;
    }>("/media/bilibili/search", { query, mode, limit }),
  bilibiliFollowings: (page = 1, pageSize = 50) =>
    rpc<{
      items: Array<{
        id: string;
        title: string;
        author: string;
        authorUrl?: string | null;
        intro?: string;
        cover?: string | null;
        feedUrl: string;
        source: "bilibili";
        subscribed: boolean;
      }>;
      total: number;
      page: number;
      hasMore: boolean;
    }>("/media/bilibili/followings", { page, pageSize }),

  tedAuthStatus: () =>
    rpc<{
      signedIn: boolean;
      supported?: boolean;
      windowOpen?: boolean;
      userId?: string | null;
      loginUrl?: string;
    }>("/media/ted-auth/status"),
  tedAuthRefresh: () =>
    rpc<{
      signedIn: boolean;
      supported?: boolean;
      windowOpen?: boolean;
      userId?: string | null;
      loginUrl?: string;
    }>("/media/ted-auth/refresh"),
  tedSignOut: () =>
    rpc<{ ok: boolean; signedIn: boolean; clearedCookies?: number }>("/media/ted-auth/sign-out"),
  tedSearch: (query: string, limit = 12) =>
    rpc<{
      results: Array<{
        kind: "video";
        id: string;
        videoId: string;
        slug: string;
        title: string;
        author: string;
        authorUrl?: string | null;
        intro?: string;
        cover?: string | null;
        feedUrl: string;
        duration?: number | null;
        views?: number | null;
        publishedText?: string;
        hasSubtitles?: boolean | null;
        source: "ted";
        subscribed: boolean;
      }>;
    }>("/media/ted/search", { query, limit }),
  tedBrowse: (topic = "newest", limit = 16) =>
    rpc<{
      topic: string;
      results: Array<{
        kind: "video";
        id: string;
        videoId: string;
        slug: string;
        title: string;
        author: string;
        authorUrl?: string | null;
        intro?: string;
        cover?: string | null;
        feedUrl: string;
        duration?: number | null;
        views?: number | null;
        publishedText?: string;
        hasSubtitles?: boolean | null;
        source: "ted";
        subscribed: boolean;
      }>;
    }>("/media/ted/browse", { topic, limit }),
  tedMyList: () =>
    rpc<{
      items: Array<{
        id: string;
        slug: string;
        title: string;
        author: string;
        cover?: string | null;
        feedUrl: string;
        source: "ted";
        subscribed: boolean;
      }>;
      total: number;
      hasMore: boolean;
    }>("/media/ted/my-list"),
  tedEnsureLatest: (force = false) =>
    rpc<{
      seeded: boolean;
      alreadySubscribed?: boolean;
      skipped?: boolean;
      episodesCount?: number;
      show?: MediaShow;
      shows?: MediaShow[];
    }>("/media/ted/ensure-latest", { force }),
  setBlueskyFilterBypass: (enabled?: boolean) =>
    rpc<{ bypassBlueskyFilter: boolean }>(
      "/labs/bluesky-filter",
      enabled === undefined ? {} : { enabled }
    ),

  fetchTranscript: (id: string) =>
    rpc<{
      episodeId?: string;
      transcript: Transcript | null;
      source: string;
      hasSharedGuide?: boolean;
      hasSharedArticle?: boolean;
    }>("/media/transcript/fetch", { id }),

  startTranscribe: (opts: {
    id: string;
    engine?: string;
    model?: string;
    language?: string;
    skipShared?: boolean;
    fastMode?: boolean;
    autoProofread?: boolean;
  }) => rpc<{ taskId: string }>("/media/transcribe", opts),

  startLocalTranscribe: (opts: {
    filePath: string;
    engine?: string;
    model?: string;
    language?: string;
    fastMode?: boolean;
    autoProofread?: boolean;
  }) => rpc<{ taskId: string }>("/media/transcribe-local", opts),

  proofreadTranscript: (id: string, provider?: string, model?: string) =>
    rpc<{ taskId: string; alreadyRunning?: boolean }>("/media/transcript/proofread", {
      id,
      provider,
      model,
    }),

  translateEpisode: (
    id: string,
    mode: "auto" | "google" | "llm" = "auto",
    force = false,
    quality?: "fast" | "best"
  ) =>
    rpc<{ taskId: string; alreadyRunning?: boolean }>("/media/translate", {
      id,
      mode,
      quality,
      force,
    }),

  retranslateLine: (id: string, index: number) =>
    rpc<{ index: number; text: string; zh: (string | null)[] }>("/media/translate-line", {
      id,
      index,
    }),

  translateWalk: (payload: { id: string; title?: string; summary?: string }) =>
    rpc<{ title?: string; summary?: string }>("/walk/translate", payload),

  translateTitles: (items: { id: string; text: string }[], force = false) =>
    rpc<{ titles: Record<string, string> }>("/media/translate-titles", { items, force }),

  generateDeepArticle: (
    id: string,
    regenerate = false,
    providerId?: string,
    model?: string,
    streamKey?: string
  ) =>
    rpc<{ article: string; model: string }>("/media/deep-article", {
      id,
      regenerate,
      providerId,
      model,
      streamKey,
    }),

  generateXhsSlides: (
    id: string,
    regenerate = false,
    providerId?: string,
    model?: string,
    fast = false,
    cacheOnly = false,
    streamKey?: string,
    targetCount?: number | null
  ) =>
    rpc<{
      slides: {
        kind: "cover" | "point" | "summary";
        kicker?: string;
        title: string;
        subtitle?: string;
        bullets: string[];
        quote?: string;
        timestamp?: string;
        imageUrl?: string;
      }[];
      showTitle: string;
      episodeTitle: string;
      source: string;
      aiWarning?: string | null;
      notGenerated?: boolean;
      targetCount?: number | null;
      themes: { id: string; name: string; tag: string; bg: string; accent: string; dark: boolean }[];
    }>("/media/xhs-generate", {
      id,
      regenerate,
      providerId,
      model,
      fast,
      cacheOnly,
      ...(streamKey ? { streamKey } : {}),
      ...(targetCount !== undefined ? { targetCount } : {}),
    }),

  generateArticleXhsSlides: (
    id: string,
    regenerate = false,
    providerId?: string,
    model?: string,
    fast = false,
    cacheOnly = false,
    article?: RssArticle,
    streamKey?: string,
    targetCount?: number | null
  ) =>
    rpc<{
      slides: {
        kind: "cover" | "point" | "summary";
        kicker?: string;
        title: string;
        subtitle?: string;
        bullets: string[];
        quote?: string;
        timestamp?: string;
        imageUrl?: string;
      }[];
      showTitle: string;
      episodeTitle: string;
      source: string;
      aiWarning?: string | null;
      notGenerated?: boolean;
      targetCount?: number | null;
      themes: { id: string; name: string; tag: string; bg: string; accent: string; dark: boolean }[];
    }>("/rss/xhs-generate", {
      id,
      regenerate,
      providerId,
      model,
      fast,
      cacheOnly,
      ...(article ? { article } : {}),
      ...(streamKey ? { streamKey } : {}),
      ...(targetCount !== undefined ? { targetCount } : {}),
    }),

  renderXhsSlides: (opts: {
    slides: {
      kind: "cover" | "point" | "summary";
      kicker?: string;
      title: string;
      subtitle?: string;
      bullets: string[];
      quote?: string;
      timestamp?: string;
      imageUrl?: string;
    }[];
    themeId: string;
    fontId?: string;
    showTitle: string;
    episodeTitle: string;
    aspectRatio?: string;
    brandMode?: string;
    brandText?: string;
  }) => rpc<{ images: string[]; themeId: string }>("/media/xhs-render", opts),

  exportXhsSlides: (opts: {
    slides: {
      kind: "cover" | "point" | "summary";
      kicker?: string;
      title: string;
      subtitle?: string;
      bullets: string[];
      quote?: string;
      timestamp?: string;
      imageUrl?: string;
    }[];
    themeId: string;
    fontId?: string;
    showTitle: string;
    episodeTitle: string;
    aspectRatio?: string;
    brandMode?: string;
    brandText?: string;
    exportDir?: string;
  }) => rpc<{ dir: string; files: string[]; count: number }>("/media/xhs-export", opts),

  latestWindowsRelease: () => rpc<{ version: string; size: number }>("/system/windows-release", {}),
  openSystemPath: (path: string) => rpc<{ ok: boolean }>("/system/open-path", { path }),

  generateGuide: (
    id: string,
    regenerate = false,
    providerId?: string,
    model?: string,
    streamKey?: string
  ) =>
    rpc<{ guide: string; model: string }>("/media/guide", {
      id,
      regenerate,
      providerId,
      model,
      streamKey,
    }),

  askEpisode: (
    id: string,
    question: string,
    reset = false,
    providerId?: string,
    model?: string,
    streamKey?: string,
    allowNotesFallback = false
  ) =>
    rpc<{ answer: string; chat: ChatTurn[] }>("/media/ask", {
      id,
      question,
      reset,
      providerId,
      model,
      streamKey,
      allowNotesFallback,
    }),

  // ── OAuth One-Click Login (ChatGPT SIWC / TokenDance / OpenRouter) ─────────
  oauthStart: (provider: string) =>
    rpc<{ ok: boolean; provider: string; label: string; email?: string | null }>("/oauth/start", {
      provider,
    }),

  oauthCancel: () => rpc<{ ok: boolean }>("/oauth/cancel"),

  oauthStatus: (provider: string) =>
    rpc<{
      provider: string;
      supported: boolean;
      connected: boolean;
      email?: string | null;
      expires?: number | null;
    }>("/oauth/status", { provider }),

  oauthLogout: (provider: string) =>
    rpc<{ ok: boolean; provider: string; revoked: boolean }>("/oauth/logout", { provider }),

  // ── Conversational Image Generation ────────────────────────────────────────
  generateChatImage: (payload: {
    visualBrief?: boolean;
    directPrompt?: boolean;
    prompt: string;
    requestId?: string;
    providerId?: string;
    model?: string;
    aspectRatio?: string;
    style?: string;
    baseUrl?: string;
  }) =>
    rpc<{
      ok: boolean;
      path: string;
      fileUrl: string;
      markdown: string;
      prompt: string;
      revisedPrompt?: string | null;
      provider: string;
      model: string;
      aspectRatio: string;
      elapsedMs: number;
    }>("/ai/image-gen", payload),

  generateAiMemory: (payload: {
    topics: string[];
    avoidTopics: string[];
    replyStyles: string[];
    languagePrefs: string[];
    extraNote?: string;
    existingMarkdown?: string;
    includeFootprint?: boolean;
  }) =>
    rpc<{
      markdown: string;
      model: string;
      usedFootprint: boolean;
      footprintCounts?: {
        feeds: number;
        shows: number;
        books: number;
        highlights: number;
      };
    }>("/ai/memory-generate", payload),

  refineChatNote: (payload: {
    sourceTitle: string;
    kindLabel: string;
    messages: { role: "user" | "assistant"; content: string; sourceQuote?: string }[];
    providerId?: string;
    model?: string;
  }) => rpc<{ title: string; markdown: string; model: string }>("/ai/refine-note", payload),

  fetchImageModels: (payload: {
    providerId: string;
    baseUrl?: string;
    apiKey?: string;
  }) =>
    rpc<{
      providerId: string;
      models: Array<{ id: string; name: string }>;
      count?: number;
    }>("/ai/image-models", payload),

  startChatVideo: (payload: Partial<VideoGenOptions & VideoSource> & {
    prompt: string;
    title?: string;
    contentKind?: "article" | "media" | "book";
    images?: Array<{ url: string; caption?: string }>;
    useSourceImages?: boolean;
    researchMode?: ResearchMode;
    researchQuery?: string;
    mode?: VideoAction["mode"];
    sourceJobId?: string;
    sceneIndex?: number;
    refineInstruction?: string;
    ttsVoice?: string;
  }) => rpc<{ jobId: string }>("/ai/video-start", payload),

  getChatVideoStatus: (jobId: string) =>
    rpc<{
      jobId: string;
      status: "running" | "done" | "error" | "cancelled";
      stage: string;
      message: string;
      progress: number;
      previewPath?: string | null;
      result?: AiVideoArtifactData | null;
      error?: string | null;
    }>("/ai/video-status", { jobId }),

  cancelChatVideo: (jobId: string) =>
    rpc<{ ok: boolean; jobId: string }>("/ai/video-cancel", { jobId }),

  exportChatVideo: (payload: { path: string; title?: string }) =>
    rpc<{ path: string }>("/ai/video-export", payload),

  revealChatVideo: (path: string, showKit = false) =>
    rpc<{ ok: boolean; path: string }>("/ai/video-reveal", { path, showKit }),

  setEpisodeFavorite: (id: string, favorite: boolean) =>
    rpc<{ ok: boolean; isFavorite: boolean }>("/media/favorite", { id, favorite }),

  setEpisodeProgress: (
    id: string,
    seconds: number,
    options?: { completed?: boolean; duration?: number }
  ) =>
    rpc<{
      ok: boolean;
      episodeId?: string;
      showId?: string;
      progress?: number;
      duration?: number | null;
      watchedOverride?: string | null;
      isWatched?: boolean;
      unplayed?: number;
    }>("/media/progress", {
      id,
      seconds,
      completed: options?.completed ?? false,
      duration: options?.duration,
    }),

  setEpisodeWatched: (id: string, watched: "done" | "unseen" | null) =>
    rpc<{
      ok: boolean;
      episodeId?: string;
      showId?: string;
      progress?: number;
      duration?: number | null;
      watchedOverride?: string | null;
      isWatched?: boolean;
      unplayed?: number;
    }>("/media/episode/watched", { id, watched }),

  markShowWatched: (showId: string) =>
    rpc<{ ok: boolean; count: number; showId: string; shows: MediaShow[] }>(
      "/media/show/watched",
      { showId }
    ),

  listAsrModels: () => rpc<{ models: LocalAsrModel[] }>("/media/models"),

  downloadAsrModel: (id: string) => rpc<{ taskId: string }>("/media/model/download", { id }),

  // ── Knowledge Studio: Highlights, Quote Posters & Vocab SRS ───────────────
  listHighlights: (kind?: string, query?: string, sourceId?: string) =>
    rpc<{ highlights: HighlightItem[] }>("/knowledge/highlights", { kind, query, sourceId }),

  addHighlight: (payload: {
    sourceKind: "article" | "media" | "book" | "obsidian" | "web_clip" | "weread";
    sourceId: string;
    sourceTitle: string;
    sourceAuthor: string;
    sourceUrl: string;
    quoteOrig: string;
    quoteZh?: string;
    note?: string;
    timeLabel?: string;
    timestampSec?: number;
    color?: string;
    tags?: string[];
    anchorJson?: string;
    positionOrder?: number;
    externalId?: string;
  }) => rpc<{ highlight: HighlightItem }>("/knowledge/highlight/add", payload).then(trackIconProgress),

  updateHighlightNote: (id: string, note: string) =>
    rpc<{ ok: boolean }>("/knowledge/highlight/note", { id, note }),

  updateHighlightColor: (id: string, color: string) =>
    rpc<{ ok: boolean; color: string }>("/knowledge/highlight/color", { id, color }).then(trackIconProgress),

  deleteHighlight: (id: string) =>
    rpc<{ ok: boolean }>("/knowledge/highlight/delete", { id }),

  exportHighlightsMarkdown: () =>
    rpc<{ markdown: string }>("/knowledge/highlights/export"),

  renderPoster: (payload: {
    theme: string;
    ratio: string;
    fontId: string;
    showLogo: boolean;
    quoteOrig: string;
    quoteZh: string;
    showTitle: string;
    episodeTitle: string;
    timeLabel: string;
    shareUrl: string;
    contextBefore?: string;
    contextAfter?: string;
    note?: string;
    showContext?: boolean;
  }) => rpc<PosterResult>("/knowledge/poster", payload),

  savePoster: (dataUri: string) => rpc<{filePath: string}>("/knowledge/poster/save", {dataUri}),
  saveArtifactHtml: (payload: { title: string; html: string; toOpenArtifacts?: boolean }) =>
    rpc<{ filePath: string }>("/knowledge/artifact/save-html", payload),

  getVocabBook: () => rpc<VocabBookResponse>("/vocab/book"),

  lookupVocab: (word: string, context?: string) =>
    rpc<VocabLookupResult>("/vocab/lookup", { word, context }),

  lookupWordAtlas: (word: string) =>
    rpc<WordAtlasEntry>("/vocab/atlas/lookup", { word }),

  lookupWordAtlasBatch: (words: string[]) =>
    rpc<{ items: Record<string, WordAtlasBrief> }>("/vocab/atlas/batch", { words }),

  getWordAtlasAudio: (id: string, kind: "uk" | "us" | "ex" | "ex2") =>
    rpc<{ filePath: string; id: string; kind: string }>("/vocab/atlas/audio", { id, kind }),

  getWordAtlasSfx: (name: WordAtlasSfxName) =>
    rpc<{ filePath: string; name: string }>("/vocab/atlas/sfx", { name }),

  scanDifficultWords: (text: string, level: string) =>
    rpc<{ words: ScannedWordItem[]; knownCount: number }>("/study/scan-words", { text, level }),

  listKnownWords: () =>
    rpc<{ words: string[]; count: number }>("/study/known-words"),

  addKnownWord: (word: string) =>
    rpc<{ ok: boolean; lemma: string; count: number }>("/study/known-words/add", { word }),

  removeKnownWord: (word: string) =>
    rpc<{ ok: boolean; count: number }>("/study/known-words/remove", { word }),

  analyzeSentence: (payload: {
    sentence: string;
    context?: string;
    title?: string;
    force?: boolean;
  }) => rpc<SentenceAnalysisResult>("/study/analyze-sentence", payload),

  getWordMemoryTips: (payload: {
    word: string;
    sentence?: string;
    force?: boolean;
  }) => rpc<WordMemoryTipsResult>("/study/word-tips", payload),

  addVocabWord: (payload: {
    word: string;
    ipa?: string;
    meaning: string;
    tag?: string;
    sentence?: string;
    sentenceZh?: string;
    episodeId?: string;
    episodeTitle?: string;
    showTitle?: string;
    sourceKind?: string;
    sourceUrl?: string;
    familiarity?: number;
    surface?: string;
    start?: number;
    end?: number;
  }) => rpc<VocabBookResponse>("/vocab/add", payload),

  rateVocabWord: (id: string, grade: number) =>
    rpc<{ updated: VocabWord; book: VocabBookResponse }>("/vocab/rate", { id, grade }),

  setVocabFamiliarity: (id: string, level: number) =>
    rpc<{ updated: VocabWord; book: VocabBookResponse }>("/vocab/familiarity", { id, level }),

  deleteVocabWord: (id: string) => rpc<VocabBookResponse>("/vocab/delete", { id }),

  exportVocabAnki: () => rpc<{ count: number; path: string }>("/vocab/export/anki"),

  exportVocabCsv: () => rpc<{ csv: string; count: number }>("/vocab/export/csv"),

  // ── Unified Settings, Local Agents, TTS Preview & Network Check ───────────
  appIcons: (action: AppIconId | "restore" | "collection") =>
    action === "restore" || action === "collection"
      ? rpc<IconShelf>("/app-icons/" + action)
      : rpc<IconShelf>("/app-icons/select", { id: action }),

  getSettings: () => rpc<UnifiedSettings>("/settings/get"),

  get saveSettings() {
    return (payload: SaveSettingsPayload) => {
      bumpSettingsWriteEpoch();
      return saveSettingsImpl(payload);
    };
  },
  set saveSettings(fn: (payload: SaveSettingsPayload) => Promise<UnifiedSettings>) {
    saveSettingsImpl = fn;
  },

  detectAgents: (background = false) =>
    rpc<{ agents: LocalAgentInfo[]; catalog?: AgentCatalogItem[] }>("/agents/detect", { background }),

  checkAgentUpdates: (force = false) =>
    rpc<{ updates: AgentCliUpdateInfo[]; checkedAt: number }>("/agents/updates/check", {
      force: Boolean(force),
    }),

  pickAgentExecutable: (prompt?: string) =>
    rpc<{ path: string | null }>("/agents/pick-executable", { prompt }),

  runAgentUpdate: (kind: string) =>
    rpc<AgentCliUpdateRunResult>("/agents/updates/run", { kind }),

  fetchAgentModels: (kind: string) =>
    rpc<{ models: AgentModelOption[]; providerId: string; savedIds: string[] }>("/agents/models", {
      kind,
    }),

  getAgentPoolStatus: () =>
    rpc<{ pools: AgentPoolStatus[]; maxConcurrency: number }>("/agents/pool/status"),

  shutdownAgentPool: () =>
    rpc<{ drained: boolean }>("/agents/pool/shutdown", {}),

  resetAgentPool: (kind?: string) =>
    rpc<{ ok: boolean; pools: AgentPoolStatus[] }>("/agents/pool/reset", { kind }),

  testLlm: (providerId: string, model?: string) =>
    rpc<{ ok: boolean; reply: string; ms: number; model: string }>("/settings/test-llm", {
      providerId,
      model,
    }),

  fetchProviderModels: (providerId: string, baseUrl?: string, apiKey?: string) =>
    rpc<{ models: RemoteModelInfo[]; count: number; sourceUrl: string }>("/settings/fetch-models", {
      providerId,
      baseUrl,
      apiKey,
    }),

  ttsPreview: (payload: {
    engine: string;
    protocol?: string;
    voice?: string;
    model?: string;
    baseUrl?: string;
    resource?: string;
    rate?: number;
    text?: string;
  }) => rpc<{ path: string; seconds: number }>("/settings/tts-preview", payload),

  networkCheck: () => rpc<{ checks: NetworkCheckItem[] }>("/settings/network-check"),

  // ── Ebook Library, Reader, AI Companion, Lookup, Anki, Discovery, Calibre, Kindle ──
  listBooks: () => rpc<{ books: BookItem[]; bookServer: BookServerInfo }>("/books/list"),

  getBookDetail: (id: string) => rpc<BookDetailPayload>("/books/detail", { id }),

  importBookBase64: (fileName: string, base64: string) =>
    rpc<{ book: BookItem }>("/books/import-base64", { fileName, base64 }),

  importBookPath: (path: string, linkOnly?: boolean) =>
    rpc<{ book: BookItem }>("/books/import-path", { path, linkOnly }),

  saveBookCover: (id: string, dataUrl: string) =>
    rpc<{ ok: boolean; coverUrl?: string }>("/books/save-cover", { id, dataUrl }),

  saveBookProgress: (payload: {
    id: string;
    cfi: string;
    fraction: number;
    page: number;
    totalPages?: number;
    chapter?: string;
    addSeconds?: number;
  }) => rpc<{ ok: boolean }>("/books/progress", payload),

  updateBookMeta: (payload: {
    id: string;
    title?: string;
    author?: string;
    status?: "unread" | "reading" | "finished";
    language?: string;
  }) => rpc<{ book: BookItem | null }>("/books/meta", payload),

  resetBookTimer: (id: string) => rpc<{ ok: boolean }>("/books/reset-timer", { id }),

  deleteBook: (id: string, deleteFile = false) =>
    rpc<{ ok: boolean }>("/books/delete", { id, deleteFile }),

  restoreStarterBooks: () =>
    rpc<{ added: number; books: BookItem[] }>("/books/restore-starters"),

  saveBookAppearance: (appearance: BookAppearance) =>
    rpc<{ appearance: BookAppearance }>("/books/appearance/save", appearance as unknown as Record<string, unknown>),

  listSystemFonts: (refresh = false) =>
    rpc<{ fonts: SystemFontEntry[] }>("/fonts/system", { refresh }),

  builtinFontsStatus: () =>
    rpc<{ fonts: Record<string, { cached: boolean; file: string; urlPath: string }> }>(
      "/fonts/builtin/status"
    ),

  ensureBuiltinFont: (id: string) =>
    rpc<{ id: string; url: string; cached: boolean }>("/fonts/builtin/ensure", { id }),

  previewCatalogFont: (id: string) =>
    rpc<{ url: string }>("/fonts/catalog/preview", { id }),

  addCatalogFont: (id: string) =>
    rpc<{ font: CustomFontEntry; appearance: BookAppearance }>("/fonts/catalog/add", { id }),

  importBookFont: (fileName: string, base64: string, applyToBook = true) =>
    rpc<{ appearance: BookAppearance; font?: CustomFontEntry }>("/books/font/import", {
      fileName,
      base64,
      applyToBook,
    }),

  deleteBookFont: (id: string) =>
    rpc<{ appearance: BookAppearance }>("/books/font/delete", { id }),

  addBookBookmark: (payload: {
    bookId: string;
    label: string;
    cfi: string;
    page: number;
    fraction: number;
    chapter: string;
  }) => rpc<{ bookmark: BookBookmark; bookmarks: BookBookmark[] }>("/books/bookmark/add", payload),

  deleteBookBookmark: (id: string) => rpc<{ ok: boolean }>("/books/bookmark/delete", { id }),

  askBook: (payload: {
    bookId: string;
    sessionId?: string;
    question: string;
    contextText?: string;
    sourceQuote?: string;
    sourceLabel?: string;
    sourceCfi?: string;
    sourcePage?: number;
    images?: string[];
    answerStyle?: "concise" | "standard" | "deep" | "audit";
    extraBookIds?: string[];
    providerId?: string;
    model?: string;
    streamKey?: string;
  }) =>
    rpc<{
      answer: string;
      model: string;
      suggestedTitle: string;
      session: BookChatSession;
      sessions: BookChatSession[];
    }>("/books/ask", payload),

  getBookGlossary: (bookId: string) =>
    rpc<{ entries: import("../types").BookGlossaryEntry[] }>("/books/glossary/get", { bookId }),

  saveBookGlossary: (bookId: string, entries: import("../types").BookGlossaryEntry[]) =>
    rpc<{ entries: import("../types").BookGlossaryEntry[] }>("/books/glossary/save", { bookId, entries }),

  getBookPdfMarkup: (bookId: string) =>
    rpc<import("../types").PdfMarkupState>("/books/pdf-markup/get", { bookId }),

  saveBookPdfMarkup: (bookId: string, state: import("../types").PdfMarkupState) =>
    rpc<import("../types").PdfMarkupState>("/books/pdf-markup/save", { bookId, ...state }),

  generateBookSmartAnnotations: (payload: {
    bookId: string;
    page?: number;
    contextText: string;
    intensity?: "concise" | "standard" | "detailed";
    providerId?: string;
    model?: string;
  }) =>
    rpc<{ candidates: import("../types").SmartAnnotationCandidate[]; model: string }>(
      "/books/smart-annotations",
      payload
    ),

  exportBookNoteToFile: (id: string, filePath: string) =>
    rpc<{ path: string; merged: boolean }>("/books/export-note-file", { id, filePath }),

  savePdfTableCsv: (filename: string, csv: string) =>
    rpc<{ path: string; bytes: number }>("/books/export-csv", { filename, csv }),

  renameBookChat: (id: string, title: string) =>
    rpc<{ ok: boolean }>("/books/chat/rename", { id, title }),

  deleteBookChat: (id: string) => rpc<{ ok: boolean }>("/books/chat/delete", { id }),

  saveBookDraft: (bookId: string, draft: string) =>
    rpc<{ ok: boolean }>("/books/draft/save", { bookId, draft }),

  saveBookPrompts: (prompts: BookQuickPrompt[] | null, restoreDefaults = false) =>
    rpc<{ prompts: BookQuickPrompt[] }>("/books/prompts/save", { prompts, restoreDefaults }),

  bookLookup: (payload: {
    translateOnly?: boolean;
    offlineOnly?: boolean;
    text: string;
    sentence?: string;
    passage?: string;
    bookTitle?: string;
    target?: string;
    engine?: "auto" | "bilibili" | "microsoft" | "google" | "google2" | "yandex" | "deepl" | "ai";
  }) => rpc<BookLookupResponse>("/books/lookup", payload),

  exportBookReadingNote: (id: string) =>
    rpc<{ title: string; markdown: string }>("/books/export-note", { id }),

  generateBookXhsSlides: (payload: {
    id: string;
    chapterText?: string;
    regenerate?: boolean;
    fast?: boolean;
    providerId?: string;
    model?: string;
    streamKey?: string;
    targetCount?: number | null;
  }) =>
    rpc<{
      slides: { kind: string; kicker: string; title: string; subtitle: string; body: string; bullets: string[]; quote: string; imageUrl?: string }[];
      showTitle: string;
      episodeTitle: string;
      source: string;
      aiWarning?: string | null;
      targetCount?: number | null;
      themes: { id: string; name: string; accent: string }[];
    }>("/books/xhs-generate", payload),

  ankiSync: (payload: {
    url?: string;
    deck?: string;
    testOnly?: boolean;
    word?: string;
    meaning?: string;
    context?: string;
  }) =>
    rpc<{ ok?: boolean; version?: number; added?: number; skipped?: number; deck?: string; url?: string }>(
      "/anki/sync",
      payload
    ),

  hackerbooksFetch: (kind: "books" | "books-top" | "topics" | "paths" | "co-index" | "detail", bookId?: string) =>
    rpc<{ data: unknown }>("/books/discovery/hackerbooks", { kind, bookId }),

  hackerbooksLists: () => rpc<{ want: string[]; read: string[] }>("/books/discovery/lists"),

  hackerbooksToggleList: (workId: string, listKind: "want" | "read") =>
    rpc<{ want: string[]; read: string[] }>("/books/discovery/list-toggle", { workId, listKind }),

  gutenbergSearch: (query: string) =>
    rpc<{ results: GutenbergResult[] }>("/books/discovery/gutenberg-search", { query }),

  gutenbergDownload: (id: string, title: string, author: string) =>
    rpc<{ book: BookItem }>("/books/discovery/gutenberg-download", { id, title, author }),

  qiaomuEbookStatus: () =>
    rpc<{ activated: boolean; profile?: Record<string, unknown>; error?: string }>("/books/qiaomu/status"),

  qiaomuEbookActivate: (code: string) =>
    rpc<{ activated: boolean; profile?: Record<string, unknown> }>("/books/qiaomu/activate", { code }),

  qiaomuEbookLogout: () => rpc<{ activated: boolean }>("/books/qiaomu/logout"),

  qiaomuEbookSearch: (query: string) =>
    rpc<{ results: QiaomuEbookCandidate[] }>("/books/qiaomu/search", { query }),

  qiaomuEbookDownload: (payload: { candidateId: string; title?: string; author?: string }) =>
    rpc<{ book: BookItem }>("/books/qiaomu/download", payload),

  listBookSources: () =>
    rpc<{ sources: LegadoSourceItem[]; summary: LegadoSourceSummary }>("/books/sources/list"),

  sniffBookSourceJson: (text: string) =>
    rpc<{ isLegadoSource: boolean }>("/books/sources/sniff", { text }),

  previewBookSourceImport: (payload: { json?: string; path?: string; url?: string }) =>
    rpc<LegadoSourceImportPreview>("/books/sources/import", { ...payload, mode: "preview" }),

  importBookSources: (payload: { json?: string; path?: string; url?: string }) =>
    rpc<{
      added: number;
      updated: number;
      skipped: number;
      sources: LegadoSourceItem[];
      summary: LegadoSourceSummary;
    }>("/books/sources/import", { ...payload, mode: "import" }),

  toggleBookSource: (sourceUrl: string, enabled: boolean) =>
    rpc<{ sources: LegadoSourceItem[]; summary: LegadoSourceSummary }>("/books/sources/toggle", { sourceUrl, enabled }),

  deleteBookSource: (sourceUrl: string) =>
    rpc<{ sources: LegadoSourceItem[]; summary: LegadoSourceSummary }>("/books/sources/delete", { sourceUrl }),

  healthCheckBookSources: (sourceUrl?: string) =>
    rpc<{
      results: { sourceUrl: string; ok: boolean; latencyMs?: number; needsVerify?: boolean; error?: string }[];
      sources: LegadoSourceItem[];
      summary: LegadoSourceSummary;
    }>("/books/sources/health-check", { sourceUrl }),

  openBookSourceVerify: (sourceUrl: string) =>
    rpc<{ opened: boolean; url: string; name: string }>("/books/sources/verify-open", { sourceUrl }),

  completeBookSourceVerify: (sourceUrl: string) =>
    rpc<{
      syncedCookies: number;
      check: { sourceUrl: string; ok: boolean; latencyMs?: number; error?: string }[];
      sources: LegadoSourceItem[];
      summary: LegadoSourceSummary;
    }>("/books/sources/verify-complete", { sourceUrl }),

  searchBookSources: (query: string, limit = 8) =>
    rpc<{
      groups: LegadoSearchGroup[];
      searchedSources: number;
      errors: { source: string; error: string; needsVerify?: boolean }[];
    }>("/books/sources/search", { query, limit }),

  listExploreBookSources: () =>
    rpc<{ sources: LegadoExploreSource[]; hiddenVerifyCount?: number; hiddenBrokenCount?: number }>("/books/sources/explore-list"),

  fetchExploreBooks: (sourceUrl: string, categoryUrl: string, page = 1) =>
    rpc<{ books: LegadoSearchCandidate[]; latencyMs: number }>("/books/sources/explore-books", { sourceUrl, categoryUrl, page }),

  addBookFromSource: (payload: { sourceUrl: string; bookUrl: string; title?: string; author?: string; intro?: string; coverUrl?: string }) =>
    rpc<{ bookId: string; title: string; chapterCount: number; sourceName?: string; autoSwitchedFrom?: string }>("/books/sources/add-book", payload),

  checkSerialBookUpdates: (bookId?: string) =>
    rpc<{ updatedBooks: number; newChapters: number }>("/books/sources/check-updates", { bookId }),

  listSwitchCandidates: (bookId: string, chapterIdx: number) =>
    rpc<{ candidates: LegadoSwitchCandidate[] }>("/books/sources/switch-candidates", { bookId, chapterIdx }),

  applySwitchSource: (payload: { bookId: string; sourceUrl: string; bookUrl: string; chapterIdx: number }) =>
    rpc<{ matchedIdx: number; matchedTitle: string; sourceName: string; totalChapters: number }>("/books/sources/switch-apply", payload),

  cacheLegadoChapters: (bookId: string, startIdx: number, count = 50) =>
    rpc<{ cachedAdded: number; failed: number }>("/books/sources/cache-chapters", { bookId, startIdx, count }),

  solidifyLegadoToEpub: (bookId: string, onlyCached = true) =>
    rpc<{ bookId: string; epubPath: string; fileSize: number; chapterCount: number }>("/books/sources/solidify-epub", { bookId, onlyCached }),

  listPurifyRules: (scope?: string) =>
    rpc<{ rules: LegadoPurifyRule[] }>("/books/sources/purify/list", { scope }),

  addPurifyRule: (payload: { scope: string; name?: string; pattern: string; replacement?: string; isRegex?: boolean; bookId?: string; chapterIdx?: number }) =>
    rpc<{ rule: LegadoPurifyRule }>("/books/sources/purify/add", payload),

  deletePurifyRule: (id: string) =>
    rpc<{ deleted: string }>("/books/sources/purify/delete", { id }),

  searchLegadoCachedChapters: (bookId: string, query: string) =>
    rpc<{ hits: { cfi: string; page: number; chapter: string; excerpt: string }[]; cachedChapters: number; totalChapters: number }>("/books/sources/search-cached", { bookId, query }),

  getLegadoRecapContext: (bookId: string, chapterIdx: number, mode: "recap" | "characters") =>
    rpc<{ horizonChapter: number; includedChapters: number; prompt: string; contextText: string }>("/books/sources/recap-context", { bookId, chapterIdx, mode }),

  calibreDetect: (path?: string) =>
    rpc<{ found: boolean; path: string }>("/calibre/detect", { path }),

  calibreSearch: (path: string, query: string, recent = false, limit = 40) =>
    rpc<{ books: CalibreBookItem[]; path: string }>("/calibre/search", { path, query, recent, limit }),

  calibreImport: (payload: {
    libraryPath: string;
    relPath: string;
    format: string;
    stem?: string;
    title: string;
    authors: string;
  }) => rpc<{ book: BookItem }>("/calibre/import", payload),

  kindleConfig: () => rpc<KindleConfig>("/kindle/config"),

  kindleSaveConfig: (cfg: KindleConfig) =>
    rpc<KindleConfig>("/kindle/config/save", cfg as unknown as Record<string, unknown>),

  kindleFindUsb: (mode: "koreader" | "native") =>
    rpc<{ devices: { path: string; name: string; version: string; hasKoreader: boolean }[] }>(
      "/kindle/find-usb",
      { mode }
    ),

  kindlePairUsb: (usbPath: string, mode: "koreader" | "native") =>
    rpc<{ paired: boolean; config: KindleConfig }>("/kindle/pair-usb", { usbPath, mode }),

  kindleTest: (host: string, port: number, mode: "koreader" | "native") =>
    rpc<{ ok: boolean; config: KindleConfig }>("/kindle/test", { host, port, mode }),

  kindleSend: (bookId: string) =>
    rpc<{ ok: boolean; mode: string; converted: boolean; fileName: string; scanRequested: boolean }>(
      "/kindle/send",
      { bookId }
    ),

  kindleSyncPull: (payload: {
    source?: "ssh" | "usb" | "clippingsPath";
    pushLocalHigher?: boolean;
    clippingsPath?: string;
  }) => rpc<KindleSyncResult>("/kindle/sync-pull", payload),

  kindleSyncPush: (bookId: string) =>
    rpc<{ ok: boolean; bookTitle: string; progress: number; remoteLua: string }>(
      "/kindle/sync-push",
      { bookId }
    ),

  // Native Kindle SMTP Send-to-Kindle Push
  kindleSmtpConfig: () => rpc<KindleSmtpStatus>("/books/kindle/smtp/config"),

  kindleSmtpSave: (payload: Partial<KindleSmtpConfig> & { password?: string; clearPassword?: boolean }) =>
    rpc<KindleSmtpStatus>("/books/kindle/smtp/save", payload as Record<string, unknown>),

  kindleSmtpTest: (payload: Partial<KindleSmtpConfig> & { password?: string }) =>
    rpc<{ ok: boolean; latencyMs: number; security: string; message: string }>(
      "/books/kindle/smtp/test",
      payload as Record<string, unknown>
    ),

  kindleSmtpCheckEpub: (bookId: string) =>
    rpc<{ ok: boolean; skipped?: boolean; warnings: string[] }>("/books/kindle/smtp/check-epub", {
      bookId,
    }),

  kindleSmtpSend: (bookId: string, skipCheck = false) =>
    rpc<KindleSmtpSendResult>("/books/kindle/smtp/send", { bookId, skipCheck }),

  // Native WeRead Web QR Login & Personal Book Upload
  wereadUploadStatus: (refreshName = false) =>
    rpc<WeReadUploadAccount>("/books/weread/upload/status", { refreshName }),

  wereadUploadQrStart: () => rpc<WeReadUploadQrStart>("/books/weread/upload/qr/start"),

  wereadUploadQrPoll: (sessionId: string, otp = "") =>
    rpc<WeReadUploadQrPoll>("/books/weread/upload/qr/poll", { sessionId, otp }),

  wereadUploadLogout: () => rpc<{ ok: boolean }>("/books/weread/upload/logout"),

  wereadUploadSend: (bookId: string) =>
    rpc<{ taskId: string; fileName: string; totalBytes: number }>("/books/weread/upload/send", {
      bookId,
    }),

  wereadUploadProgress: (taskId: string) =>
    rpc<{ found: boolean; task: WeReadUploadTask | null }>("/books/weread/upload/progress", {
      taskId,
    }),

  wereadUploadCancel: (taskId: string) =>
    rpc<{ ok: boolean }>("/books/weread/upload/cancel", { taskId }),

  // Neutral External Book Plugins (sip-book-plugin/v1) & OPDS 1.2
  listBookPlugins: () =>
    rpc<{ plugins: InstalledBookPlugin[]; opdsCatalogs: OpdsCatalog[] }>("/books/plugins/list"),

  previewBookPlugin: (payload: { url?: string; path?: string; json?: string }) =>
    rpc<BookPluginPreview>("/books/plugins/preview", payload),

  installBookPlugin: (payload: {
    url?: string;
    path?: string;
    json?: string;
    acceptedDisclaimer: boolean;
    useSystemBinary?: boolean;
  }) => rpc<{ plugin: InstalledBookPlugin; plugins: InstalledBookPlugin[] }>("/books/plugins/install", payload),

  toggleBookPlugin: (id: string, enabled: boolean) =>
    rpc<{ plugins: InstalledBookPlugin[] }>("/books/plugins/toggle", { id, enabled }),

  setBookPluginBinary: (id: string, path: string) =>
    rpc<{ plugins: InstalledBookPlugin[] }>("/books/plugins/set-binary", { id, path }),

  uninstallBookPlugin: (id: string, deleteBinary = true) =>
    rpc<{ plugins: InstalledBookPlugin[] }>("/books/plugins/uninstall", { id, deleteBinary }),

  checkBookPluginStatus: (id: string) => rpc<BookPluginStatus>("/books/plugins/status", { id }),

  openBookPluginLoginTerminal: (id: string) =>
    rpc<{ opened: boolean; command: string }>("/books/plugins/open-login", { id }),

  searchBookPlugin: (payload: {
    id: string;
    query: string;
    page?: number;
    limit?: number;
    format?: string;
  }) =>
    rpc<{
      results: ExternalBookCandidate[];
      page: number;
      totalPages: number;
      authRequired?: boolean;
      error?: string;
    }>("/books/plugins/search", payload),

  downloadBookPlugin: (id: string, candidateId: string) =>
    rpc<{ book: BookItem }>("/books/plugins/download", { id, candidateId }),

  saveOpdsCatalog: (payload: {
    id?: string;
    name: string;
    url: string;
    username?: string;
    password?: string;
    clearPassword?: boolean;
    enabled?: boolean;
  }) =>
    rpc<{ plugins: InstalledBookPlugin[]; opdsCatalogs: OpdsCatalog[] }>("/books/opds/save", payload),

  toggleOpdsCatalog: (id: string, enabled: boolean) =>
    rpc<{ plugins: InstalledBookPlugin[]; opdsCatalogs: OpdsCatalog[] }>("/books/opds/toggle", {
      id,
      enabled,
    }),

  deleteOpdsCatalog: (id: string) =>
    rpc<{ plugins: InstalledBookPlugin[]; opdsCatalogs: OpdsCatalog[] }>("/books/opds/delete", { id }),

  testOpdsCatalog: (payload: { id?: string; url: string; username?: string; password?: string }) =>
    rpc<{ ok: boolean; entryCount: number; navCount?: number; hasSearch: boolean; feedTitle?: string }>(
      "/books/opds/test",
      payload
    ),

  discoverLocalOpds: () =>
    rpc<{
      found: {
        name: string;
        url: string;
        requiresAuth: boolean;
        entryCount: number;
        navCount: number;
        hasSearch: boolean;
      }[];
    }>("/books/opds/discover-local"),

  searchOpdsCatalog: (id: string, query: string) =>
    rpc<{ results: ExternalBookCandidate[] }>("/books/opds/search", { id, query }),

  downloadOpdsBook: (payload: {
    id: string;
    downloadUrl: string;
    title: string;
    format: string;
  }) => rpc<{ book: BookItem }>("/books/opds/download", payload),

  searchBookMetadata: (query: string, source: "all" | "douban" | "google" | "openlibrary" = "all") =>
    rpc<{ query: string; candidates: BookMetadataCandidate[] }>("/books/meta/search", {
      query,
      source,
    }),

  applyBookMetadata: (payload: {
    bookId: string;
    title?: string;
    author?: string;
    publisher?: string;
    isbn?: string;
    description?: string;
    tags?: string[] | string;
    coverUrl?: string;
    rating?: number;
  }) =>
    rpc<{ ok: boolean; book: BookItem; coverUpdated: boolean; coverUrl: string }>(
      "/books/meta/apply",
      payload
    ),

  scanWatchFolder: (folder?: string) =>
    rpc<{
      ok: boolean;
      configured: boolean;
      folder?: string;
      unavailable?: string[];
      scanned: number;
      imported: number;
      skipped: number;
      scraped: number;
      books: BookItem[];
    }>("/books/watch/scan", { folder }),

  getWebDavStatus: (detectFolders = false) =>
    rpc<WebDavStatus>(
      "/books/webdav/status",
      detectFolders ? { detectFolders: true } : {}
    ),

  saveWebDavConfig: (payload: {
    enabled?: boolean;
    mode?: "folder" | "webdav";
    localFolder?: string;
    localFolderLabel?: string;
    preset?: string;
    url?: string;
    remoteDir?: string;
    username?: string;
    password?: string;
    clearPassword?: boolean;
    autoSync?: boolean;
    onDemandDownload?: boolean;
    scanSubfolders?: boolean;
    scopes?: {
      books: boolean;
      subscriptions: boolean;
      mediaShows: boolean;
      readingState: boolean;
      highlights: boolean;
      vocab: boolean;
      memory: boolean;
    };
  }) => rpc<WebDavStatus>("/books/webdav/save", payload),

  disconnectWebDav: () => rpc<WebDavStatus>("/books/webdav/disconnect"),

  testWebDav: (payload?: {
    mode?: "folder" | "webdav";
    localFolder?: string;
    url?: string;
    remoteDir?: string;
    username?: string;
    password?: string;
  }) => rpc<WebDavTestResponse>("/books/webdav/test", payload ?? {}),

  syncWebDav: (forceScan = false) =>
    rpc<{ report: WebDavSyncReport; status: WebDavStatus }>("/books/webdav/sync", { forceScan }),

  downloadWebDavBook: (id: string) => rpc<{ book: BookItem }>("/books/webdav/download", { id }),

  releaseLocalBookFile: (id: string) =>
    rpc<{ book: BookItem }>("/books/webdav/release-local", { id }),

  browseWebDavDir: (relPath = "") =>
    rpc<RemoteBrowseResponse>("/books/webdav/browse", { relPath }),

  importWebDavRemoteItems: (
    items: { relPath: string; name: string; size?: number }[],
    downloadNow = false
  ) =>
    rpc<{ importedCount: number; books: BookItem[]; firstBook?: BookItem | null }>(
      "/books/webdav/import-remote",
      { items, downloadNow }
    ),

  attachBookAudio: (bookId: string, audioPath: string) =>
    rpc<BookAudioState>("/books/audio/attach", { bookId, audioPath }),

  detachBookAudio: (bookId: string) =>
    rpc<BookAudioState>("/books/audio/detach", { bookId }),

  getBookAudioState: (bookId: string) =>
    rpc<BookAudioState>("/books/audio/state", { bookId }),

  listSystemVoices: () => rpc<{ voices: MacOsVoiceItem[] }>("/tts/system-voices"),

  updateTtsNowPlaying: (payload: {
    state: "playing" | "paused" | "stopped";
    title?: string;
    subtitle?: string;
    index?: number;
    total?: number;
    rate?: number;
  }) => rpc<{ ok: boolean }>("/tts/now-playing", payload),

  synthesizeBookTts: (payload: {
    text: string;
    engine?: string;
    voice?: string;
    rate?: number;
    protocol?: string;
    model?: string;
    baseUrl?: string;
    resource?: string;
  }) => rpc<{ filePath?: string; path?: string; mime?: string }>("/books/tts-synthesize", payload),

  // ── For You Local Privacy-First Recommender & Behavior Signals ─────────────
  getRecommendFeed: (params?: {
    limit?: number;
    kind?: "all" | "article" | "media" | "book";
    excludeIds?: string[];
    seed?: number;
  }) => rpc<RecommendFeedPayload>("/recommend/feed", params ?? {}),

  recordBehaviorEvent: (payload: {
    itemId: string;
    itemKind: "article" | "media" | "book";
    sourceId: string;
    eventType:
      | "open"
      | "dwell"
      | "complete"
      | "bookmark"
      | "highlight"
      | "tts"
      | "skip"
      | "not_interested"
      | "more_like";
    value?: number;
    metaText?: string;
  }) => rpc<{ ok: boolean }>("/recommend/event", payload),

  recordImpressions: (items: Array<{ id: string; sourceId: string }>) =>
    rpc<{ ok: boolean; count: number }>("/recommend/impressions", { items }),

  getDailyBriefing: (params?: { force?: boolean; useAi?: boolean; date?: string; deferTranslation?: boolean }) =>
    rpc<DailyBriefingPayload>("/recommend/daily-briefing", params ?? {}),

  markBriefingItemsRead: (ids: string[], read = true) =>
    rpc<{ ok: boolean; count: number; read: boolean }>("/recommend/briefing/mark-read", {
      ids,
      read,
    }),

  replaceBriefingDeepItem: (dismissedId: string, excludeIds: string[] = [], issueDate?: string) =>
    rpc<DailyBriefingPayload>("/recommend/briefing/replace-deep", {
      dismissedId,
      excludeIds,
      issueDate,
    }),

  exportBriefingAudio: (payload: {
    title: string;
    date?: string;
    artist?: string;
    album?: string;
    segments: Array<{ path: string; label: string; section: string }>;
  }) =>
    rpc<{
      path: string;
      fileName: string;
      bytes: number;
      durationSec: number;
      chaptersCount: number;
      format: string;
      normalized: boolean;
    }>("/recommend/briefing/export-audio", payload),

  prewarmBriefingVideoAssets: (params?: { date?: string; force?: boolean }) =>
    rpc<BriefingPrewarmedAssets>("/recommend/briefing/video-assets", params ?? {}),

  getBriefingVideoState: (date?: string) =>
    rpc<BriefingVideoState>("/recommend/briefing/video-state", date ? { date } : {}),

  startBriefingVideo: (params: StartBriefingVideoParams) =>
    rpc<{ jobId: string; date: string }>(
      "/recommend/briefing/video-start",
      params as unknown as Record<string, unknown>
    ),

  exportBriefingVideoCover: (payload: { path: string; title?: string }) =>
    rpc<{ path: string }>("/recommend/briefing/video-export-cover", payload),

  // ── Obsidian Folder Sources & Unified Article Meta ─
  discoverObsidianVaults: () => rpc<{ vaults: DiscoveredVault[] }>("/obsidian/discover"),

  pickLocalFolder: (prompt?: string) =>
    rpc<{ path: string | null }>("/obsidian/pick-folder", { prompt }),

  // ── 外部链接抓取为本地图文 Markdown ──
  getClipFolder: () =>
    rpc<{ folderPath: string; isDefault: boolean }>("/clip/folder/get"),

  setClipFolder: (folderPath: string) =>
    rpc<{
      folderPath: string;
      isDefault: boolean;
      source: ObsidianSource;
      sources: ObsidianSource[];
    }>("/clip/folder/set", { folderPath }),

  clipUrlToFolder: (url: string) =>
    rpc<{
      ok: boolean;
      title: string;
      url: string;
      engine: string;
      filePath: string;
      folderPath: string;
      imageCount: number;
      source: ObsidianSource;
      sources: ObsidianSource[];
      article?: RssArticle | null;
    }>("/clip/url-to-folder", { url }),

  listObsidianSources: () =>
    rpc<{ sources: ObsidianSource[]; revision: number }>("/obsidian/sources"),

  addObsidianSource: (payload: {
    folderPath: string;
    name?: string;
    vaultRoot?: string;
    recursive?: boolean;
    writebackMode?: "managed_block" | "readonly";
  }) =>
    rpc<{
      source: ObsidianSource;
      scan: { indexed: number; removed: number; revision: number };
      sources: ObsidianSource[];
    }>("/obsidian/source/add", payload),

  scanObsidianSource: (sourceId?: string) =>
    rpc<{
      scan: { indexed: number; removed?: number; revision: number };
      sources: ObsidianSource[];
    }>("/obsidian/source/scan", { sourceId }),

  updateLocalFolder: (payload: Pick<ObsidianSource, "id" | "name" | "writebackMode"> & { folderPath?: string }) =>
    rpc<{ sources: ObsidianSource[] }>("/obsidian/source/update", payload),

  setObsidianSourceGroup: (id: string, group: string) =>
    rpc<{ sources: ObsidianSource[]; folders: string[] }>("/obsidian/source/group", {
      id,
      group,
    }),

  deleteObsidianSource: (id: string) =>
    rpc<{ sources: ObsidianSource[] }>("/obsidian/source/delete", { id }),

  exportToObsidianVault: (payload: {
    targetDir: string;
    queryDsl?: string;
    mode?: "highlights" | "full";
  }) => rpc<ObsidianExportResult>("/obsidian/export", payload),

  getObsidianRevision: (openOnly = false) =>
    rpc<{
      revision: number;
      pendingClip?:
        | {
            openInSip: true;
            spotlightOpen: {
              kind: string;
              id: string;
              sourceKind?: string;
              url?: string;
              query?: string;
            };
            ts?: number;
          }
        | {
        sourceId: string;
        sourceName: string;
        title: string;
        articleId?: string | null;
        imageCount?: number;
        highlightsImported?: number;
        openInSip?: boolean;
        focusHighlightId?: string | null;
        ts?: number;
      } | null;
    }>("/obsidian/revision", { openOnly }),

  updateArticleMeta: (payload: {
    id: string;
    labels?: string[];
    docNote?: string;
    triageStatus?: string;
  }) => rpc<{ article: RssArticle | null; allLabels: string[] }>("/article/meta", payload),

  // ── WeRead Dual-Track Sync (Official Agent API + Pluggable Local CLI) ──────
  setWeReadMode: (bookId: string, mode: "active" | "paused" | "hidden") =>
    rpc<Pick<WeReadStatus, "bookModes">>("/weread/mode", { bookId, mode }),

  getWeReadStatus: () => rpc<WeReadStatus>("/weread/status"),

  saveWeReadApiKey: (apiKey: string) => rpc<WeReadStatus>("/weread/save-key", { apiKey }),

  syncWeRead: (maxBooks = 40) =>
    rpc<{
      ok: boolean;
      syncedBooksDetail: number;
      syncedHighlights: number;
      matchedLocal: number;
      status: WeReadStatus;
    }>("/weread/sync", { maxBooks }),

  fetchWeReadInfo: (bookId: string) =>
    rpc<{
      intro: string | null; publisher: string | null; translator: string | null;
      wordCount: number | null; rating: number | null; ratingCount: number | null;
      readerLink: string | null; deepLink: string | null; category: string | null; cover: string | null;
    }>("/weread/info", { bookId }),

  fetchWeReadChapters: (bookId: string) =>
    rpc<{ chapters: { chapterUid: number; title: string }[] }>("/weread/chapters", { bookId }),

  fetchWeReadPopular: (bookId: string, chapterUid = 0) =>
    rpc<{ bookId: string; totalCount: number | null; items: WeReadPopularItem[] }>(
      "/weread/popular", { bookId, chapterUid }
    ),

  exportWeReadEpubViaCli: (bookId: string) =>
    rpc<{ ok: boolean; imported: number; stitched: number; outputDir: string }>(
      "/weread/cli-export-epub",
      { bookId }
    ),

  importWeReadEpubFolder: (folderPath: string) =>
    rpc<{ ok: boolean; imported: number; skipped: number; stitched: number }>(
      "/weread/import-folder",
      { folderPath }
    ),

  // ── Permanent Single-File Offline Web Archiving ────────────────────────────
  archiveArticleOffline: (id: string) =>
    rpc<ArticleArchiveStatus & { ok: boolean; articleId: string }>("/article/archive", { id }),

  getArticleArchiveStatus: (id: string) =>
    rpc<ArticleArchiveStatus>("/article/archive/status", { id }),

  getAmbientConnections: (params: { articleId?: string; text?: string; limit?: number }) =>
    rpc<{
      connections: AmbientConnection[];
      engine?: "cache" | "ai" | "local";
      cached?: boolean;
      aiReady?: boolean;
    }>("/knowledge/ambient", params),

  refineAmbientConnections: (params: { articleId: string; limit?: number; force?: boolean }) =>
    rpc<{
      connections: AmbientConnection[];
      engine?: "cache" | "ai" | "local";
      cached?: boolean;
    }>("/knowledge/ambient/refine", params),

  dismissAmbientConnection: (params: { articleId: string; targetKey: string }) =>
    rpc<{ ok: boolean }>("/knowledge/ambient/dismiss", params),

  hybridSearchKnowledge: (params: { query: string; sourceTypes?: string[]; limit?: number }) =>
    rpc<{ hits: BrainSearchHit[]; total: number }>("/knowledge/search", params),

  getMcpStatus: () => rpc<McpStatusPayload>("/mcp/status"),

  selfTestMcp: () =>
    rpc<{ ok: boolean; toolsCount: number; status: McpStatusPayload }>("/mcp/self-test"),

  runDiagnostics: () => rpc<DiagnosticsReport>("/diagnostics/run"),
  writeWindowPlacementLog: (text: string) => rpc<{ ok: boolean }>("/diagnostics/window-placement", { text }),
  getRearview: (limit = 20) =>
    rpc<{ stats: RearviewStats; recent: RearviewEntry[] }>("/diagnostics/rearview", { limit }),
  freezeRearview: (limit = 100) =>
    rpc<RearviewSnapshot>("/diagnostics/rearview/freeze", { limit }),

  listCapabilities: () =>
    rpc<{
      count: number;
      capabilities: { name: string; route: string; access: "read" | "write"; description: string }[];
    }>("/capabilities/list"),

  // ── X (Twitter) Bookmarks Sync, Native GraphQL & Bidirectional Delete ─────
  getXStatus: () => rpc<XBookmarksStatus>("/x/status"),

  saveXSettings: (patch: Partial<XSyncSettings>) =>
    rpc<{ ok: boolean; settings: XSyncSettings }>("/x/settings/save", patch as Record<string, unknown>),

  listXFolders: () => rpc<{ folders: { name: string; count: number }[] }>("/x/folders"),

  listXTombstones: (limit = 200) =>
    rpc<{ tombstones: XTombstone[] }>("/x/tombstones", { limit }),

  restoreXTombstone: (tweetId: string) =>
    rpc<{ ok: boolean }>("/x/tombstone/restore", { tweetId }),

  cancelXPendingUnbookmark: (tweetId: string) =>
    rpc<{ ok: boolean }>("/x/pending-unbookmark/cancel", { tweetId }),

  deleteXBookmark: (id: string, alsoUnbookmarkRemote: boolean) =>
    rpc<{ ok: boolean; tweetId: string; remoteStatus: string; message: string }>("/x/delete", {
      id,
      alsoUnbookmarkRemote,
    }),

  syncXViaNative: (maxPages = 2) =>
    rpc<{
      ok: boolean;
      fetched: number;
      imported: number;
      updated: number;
      skippedTombstone: number;
      total: number;
    }>("/x/sync/native", { maxPages }),

  importXJson: (opts: { filePath?: string; jsonText?: string }) =>
    rpc<{
      ok: boolean;
      parsed: number;
      imported: number;
      updated: number;
      skippedTombstone: number;
      total: number;
    }>("/x/import/json", opts),

  startXOauth: (clientId: string) =>
    rpc<{ ok: boolean; authUrl: string; redirectUri: string }>("/x/oauth/start", { clientId }),

  getXOauthStatus: () =>
    rpc<{ status: string; message: string; username: string }>("/x/oauth/status"),

  disconnectXOauth: () => rpc<{ ok: boolean }>("/x/oauth/disconnect"),

  syncXViaApi: (maxPages = 2) =>
    rpc<{
      ok: boolean;
      fetched: number;
      imported: number;
      updated: number;
      skippedTombstone: number;
      total: number;
    }>("/x/sync/api", { maxPages }),

  enrichXBookmarkLink: (id: string) =>
    rpc<{
      ok: boolean;
      url: string;
      pageTitle: string;
      article?: RssArticle | null;
    }>("/x/enrich-link", { id }),

  fetchArticleFulltext: (url: string, id?: string) =>
    rpc<ArticleFulltextResult>("/rss/article-fulltext", { url, id }),

  translateBilingualParagraphs: (
    paragraphs: string[],
    opts?: boolean | { force?: boolean; title?: string; author?: string; glossary?: Array<{ en: string; zh: string }> },
  ) => {
    const normalized = typeof opts === "boolean" ? { force: opts } : (opts ?? {});
    return rpc<{ translations: (string | null)[]; engine: string }>(
      "/article/bilingual-translate",
      {
        paragraphs,
        ...normalized,
      },
    );
  },

  // ── Social Subscriptions (X / Weibo / Bluesky / Jike / Zhihu / Reddit) ───
  getSocialConfig: () => rpc<SocialConfigStatus>("/social/config"),

  saveSocialConfig: (patch: {
    showSocial?: boolean;
    weiboCookie?: string;
    twitterApiKey?: string;
    xCookie?: string;
    jikeCookie?: string;
    zhihuCookie?: string;
    xhsCookie?: string;
    redditCookie?: string;
    wechatBridgeBaseUrl?: string;
    wechatMpCookie?: string;
    wechatMpToken?: string;
    wechatDajialaKey?: string;
    wechatDajialaVerifycode?: string;
    everyinfraApiKey?: string;
    xTimelinePreferOfficialApi?: boolean;
  }) => rpc<SocialConfigStatus>("/social/config/save", patch),

  resetSocialCircuit: () => rpc<SocialConfigStatus>("/social/reset-circuit"),

  captureSocialCookie: (
    platform: "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "reddit",
    token?: string,
    manual?: boolean,
    nativeSession?: number,
  ) =>
    rpc<{
      captured: boolean;
      config: SocialConfigStatus;
      supported?: boolean;
      nativeWindowOpen?: boolean;
      nativeError?: string | null;
    }>("/social/capture-cookie", {
      platform,
      token,
      manual,
      nativeSession,
    }),

  logoutSocialCookie: (platform: "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "reddit") =>
    rpc<{ ok: boolean; clearedCookies: number; config: SocialConfigStatus }>(
      "/social/logout-cookie",
      { platform }
    ),

  pinterestBoards: () =>
    rpc<PinterestImportList>("/social/pinterest-boards"),

  pinterestSearch: (
    query: string,
    kind: "pins" | "users" | "boards" = "pins",
    bookmark?: string,
    pageSize = 24
  ) =>
    rpc<PinterestSearchResult>("/social/pinterest-search", {
      query,
      kind,
      bookmark,
      pageSize,
    }),

  pinterestSession: (nativeSession?: number) =>
    rpc<{ supported: boolean; hasSession: boolean; windowOpen: boolean; loadFailed: boolean }>(
      "/social/pinterest-session", { nativeSession }
    ),

  clearSocialWebview: (platform: "pinterest" | "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "reddit") =>
    rpc<{ ok: boolean; clearedCookies: number }>("/social/clear-webview", { platform }),

  openNativeSocialLogin: (url: string, title: string) =>
    rpc<{ ok: boolean; nativeSession?: number }>("/social/open-native-login", { url, title }),

  closeNativeSocialLogin: (nativeSession?: number) =>
    rpc<{ ok: boolean }>("/social/close-native-login", { nativeSession }),

  testSocialConnection: (
    platform: "weibo" | "x" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "wechat_dajiala" | "everyinfra" | "bluesky" | "reddit" | "github" | "hn" | "v2ex"
  ) =>
    rpc<{ ok: boolean; ms: number; message: string; fetchMode?: string; notice?: string | null; circuitOpen?: boolean; circuitRemainingSecs?: number; balanceUsd?: number; rateLimitRpm?: number }>(
      "/social/test",
      { platform }
    ),

  getWechatCircuitStatus: () => rpc<{ remainingSecs: number }>("/wechat/circuit-status"),

  searchWechatAccounts: (keyword: string, limit = 5) =>
    rpc<{
      accounts: import("../types").WechatSearchAccount[];
      cached: boolean;
      remainMoney?: number | null;
      source?: string;
    }>("/wechat/search", { keyword, limit }),

  searchWechatArticles: (keyword: string) =>
    rpc<{
      articles: import("../types").WechatSearchArticle[];
      cached: boolean;
      remainMoney?: number | null;
    }>("/wechat/search-articles", { keyword }),

  subscribeWechatByName: (opts: {
    name: string;
    biz?: string;
    ghid?: string;
    avatar?: string | null;
    group?: string;
  }) =>
    rpc<{ feed: PersonalFeed; count: number; personalFeeds: PersonalFeed[] }>(
      "/wechat/subscribe-by-name",
      opts,
    ),

  searchSocialPeople: (query: string, platform = "all", limit?: number) =>
    rpc<{
      results: SocialSearchPerson[];
      total?: number;
      curatedOnly: boolean;
      xLiveAvailable?: boolean;
      jikeLiveAvailable?: boolean;
      jikeAuthExpired?: boolean;
      weiboLiveAvailable?: boolean;
      weiboAuthExpired?: boolean;
      zhihuLiveAvailable?: boolean;
      zhihuAuthExpired?: boolean;
      xhsLiveAvailable?: boolean;
      xhsAuthExpired?: boolean;
      xhsCircuitOpen?: boolean;
    }>(
      "/social/search",
      limit === undefined ? { query, platform } : { query, platform, limit }
    ),

  getStarterPacks: () => rpc<{ packs: StarterPack[] }>("/social/starter-packs"),

  searchSocialContent: (query: string, platform: string, limit = 16) =>
    rpc<{
      platform: string;
      items: SocialContentItem[];
      notice?: string | null;
      supportsContentSearch: boolean;
    }>("/social/search-content", { query, platform, limit }),

  getJikeFollowing: (opts: { query?: string; refresh?: boolean } = {}) =>
    rpc<JikeFollowingResult>("/social/jike-following", opts),

  resolveJikeVideo: (input: string, postType?: string) =>
    rpc<{ url: string; rawUrl?: string }>("/social/jike-video", { input, postType }),

  getWeiboFollowing: (opts: { query?: string; refresh?: boolean } = {}) =>
    rpc<JikeFollowingResult>("/social/weibo-following", opts),

  resolveWeiboVideo: (input: string) =>
    rpc<{ url: string; rawUrl?: string }>("/social/weibo-video", { input }),

  getZhihuFollowing: (opts: { query?: string; refresh?: boolean } = {}) =>
    rpc<ZhihuFollowingResult>("/social/zhihu-following", opts),

  getRedditFollowing: (opts: { query?: string; refresh?: boolean } = {}) =>
    rpc<ZhihuFollowingResult>("/social/reddit-following", opts),

  getReadwiseLeaderboard: (
    opts: { mode?: "threads" | "tweets"; query?: string; limit?: number; refresh?: boolean } = {}
  ) =>
    rpc<{
      items: SocialSearchPerson[];
      total: number;
      catalogTotal: number;
      mode: string;
      sourceUrl: string;
    }>("/social/readwise-leaderboard", opts),

  previewSocial: (input: string, title?: string) =>
    rpc<SocialPreviewResult>("/social/preview", { input, title }),

  hydrateXhsArticle: (id: string) =>
    rpc<{ article: import("../types").RssArticle }>("/social/xhs-hydrate", { id }),

  hydrateWeiboArticle: (id: string) =>
    rpc<{ article: import("../types").RssArticle; expanded?: boolean }>(
      "/social/weibo-hydrate",
      { id },
    ),

  clipSocialUrl: (url: string) =>
    rpc<{
      article: import("../types").RssArticle;
      authorFeedUrl?: string | null;
      authorName?: string | null;
      platform?: string | null;
    }>("/social/clip-url", { url }),

  subscribeSocial: (input: string, title?: string, group?: string) =>
    rpc<{ feed: PersonalFeed; count: number; personalFeeds: PersonalFeed[] }>("/social/subscribe", {
      input,
      title,
      group,
    }),

  refreshSocial: (feedId?: string) =>
    rpc<{ count?: number; added?: number; feeds?: number; items?: number; personalFeeds?: PersonalFeed[] }>(
      "/social/refresh",
      { feedId }
    ),

  // ── Hacker News Dual-Track Native Endpoints ───────────────────────────────
  fetchHnStories: (opts: { topic: HnTopicId | string; feedId?: string }) =>
    rpc<{
      topic: string;
      label: string;
      sourceMode: "cloud" | "local" | string;
      articles: RssArticle[];
    }>("/hn/stories", opts),

  fetchHnDiscussion: (hnId: string, forceRefresh = false) =>
    rpc<HnDiscussionBundle>("/hn/discussion", { hnId, forceRefresh }),

  generateHnDiscussion: (hnId: string, force = false, articleId?: string, streamKey?: string) =>
    rpc<HnDiscussionBundle>("/hn/discussion/generate", { hnId, force, articleId, streamKey }),

  summarizeYoutubeUrl: (
    url: string,
    opts?: { articleId?: string; force?: boolean; cacheOnly?: boolean },
  ) =>
    rpc<{ summary: YoutubeVideoSummary | null }>("/rss/youtube-summary", {
      url,
      articleId: opts?.articleId,
      force: opts?.force ?? false,
      cacheOnly: opts?.cacheOnly ?? false,
    }),

  translateHnComments: (hnId: string, force = false) =>
    rpc<HnDiscussionBundle>("/hn/comments/translate", { hnId, force }),

  // ── Cross-Modal Learning Stats & Analytics ────────────────────────────────
  recordLearningHeartbeat: (opts: {
    modality: "media" | "book" | "article" | "social" | "vocab";
    itemId: string;
    sourceId?: string;
    sourceTitle?: string;
    itemTitle?: string;
    seconds: number;
    foreign?: boolean;
    translated?: boolean;
  }) => rpc<{ ok: boolean; ignored?: boolean }>("/stats/heartbeat", opts)
    .then(result => opts.modality === "media" ? trackIconProgress(result) : result),

  getStatsOverview: (range: StatsRange = "month") =>
    rpc<StatsOverviewPayload>("/stats/overview", { range }),

  generateStatsPortrait: (range: StatsRange, streamKey?: string) =>
    rpc<{ text: string; model: string }>("/stats/portrait", { range, streamKey }),

  // ── Media Shadowing & Native A4 PDF Export ────────────────────────────────
  // -- 语音输入只传引擎和录音编号。音频留在原生端。 --
  voiceStatus: () => rpc<import("../types").ShadowStatus>("/voice/status"),
  voiceStart: (token: string, kind: "local" | "cloud", id: string) =>
    rpc<{ ok: boolean }>("/voice/start", { token, kind, id }),
  voiceLevel: (token: string) =>
    rpc<{ level: number; complete: boolean }>("/voice/level", { token }),
  voiceFinish: (token: string) =>
    rpc<{ text: string }>("/voice/finish", { token, language: "auto" }),
  voiceCancel: (token: string) => rpc<{ ok: boolean }>("/voice/cancel", { token }),

  shadowStatus: (model?: string) =>
    rpc<import("../types").ShadowStatus>("/media/shadow/status", { model: model ?? "" }),

  shadowStart: () => rpc<{ ok: boolean }>("/media/shadow/start"),

  shadowLevel: () => rpc<{ level: number }>("/media/shadow/level"),

  shadowClear: () => rpc<{ ok: boolean }>("/media/shadow/clear"),

  shadowHear: (model?: string, language = "en") =>
    rpc<{ text: string }>("/media/shadow/hear", { model: model ?? "", language }),

  shadowStop: () => rpc<{ ok: boolean }>("/media/shadow/stop"),

  shadowOpenMicSettings: () => rpc<{ ok: boolean }>("/media/shadow/open-mic-settings"),

  exportPdf: (title: string, html: string, pdfFonts: PdfFonts) =>
    rpc<{ path: string }>("/export/pdf", { title, html, pdfFonts }),

  saveAnnotatedPdf: (title: string, base64: string) =>
    rpc<{ path: string; bytes: number }>("/export/annotated-pdf", { title, base64 }),

  pdfLayoutModelStatus: () =>
    rpc<{ name: string; installed: boolean; bytes: number; sha256: string; path: string }>(
      "/pdf/layout-model/status"
    ),

  pdfLayoutModelEnsure: () =>
    rpc<{ name: string; installed: boolean; bytes: number; sha256: string; path: string }>(
      "/pdf/layout-model/ensure"
    ),

  // ── Article & Media Collection EPUB 3 Studio & Kindle Push ────────────────
  exportArticlesEpub: (opts: {
    items?: Array<{ kind: "article" | "episode"; id: string }>;
    articleIds?: string[];
    title: string;
    author?: string;
    coverTheme?: "paper" | "ink" | "terracotta" | "indigo";
    contentMode?: "bilingual" | "translation" | "rewrite" | "original";
    bilingualOrder?: "orig-first" | "zh-first";
    fetchFulltext?: boolean;
    includeHighlights?: boolean;
    includeTranscript?: boolean;
    addToBookshelf?: boolean;
    outputDir?: string;
  }) =>
    rpc<{
      ok: boolean;
      path: string;
      fileName: string;
      title: string;
      author: string;
      articleCount: number;
      imageCount: number;
      bytes: number;
      bookId?: string | null;
    }>("/export/articles-epub", opts),

  sendArticlesEpubToKindle: (opts: {
    epubPath?: string;
    items?: Array<{ kind: "article" | "episode"; id: string }>;
    articleIds?: string[];
    title?: string;
    author?: string;
    coverTheme?: "paper" | "ink" | "terracotta" | "indigo";
    contentMode?: "bilingual" | "translation" | "rewrite" | "original";
    bilingualOrder?: "orig-first" | "zh-first";
    fetchFulltext?: boolean;
    includeHighlights?: boolean;
    includeTranscript?: boolean;
  }) =>
    rpc<{
      ok: boolean;
      mode: string;
      converted: boolean;
      fileName: string;
      scanRequested?: boolean;
      articleCount?: number;
      bytes?: number;
    }>("/kindle/send-articles-epub", opts),

  // ── Universal Read-It-Later Importer & Full-Library Sovereign ZIP Export ─
  previewLibraryImport: (payload: { path?: string; fileName?: string; base64?: string }) =>
    rpc<{
      ok: boolean;
      fileName: string;
      format: string;
      formatLabel: string;
      estimatedArticles: number;
      estimatedHighlights: number;
      sampleTitles: string[];
    }>("/library/import/preview", payload),

  runLibraryImport: (payload: { path?: string; fileName?: string; base64?: string }) =>
    rpc<{
      ok: boolean;
      format: string;
      formatLabel: string;
      articlesAdded: number;
      articlesSkipped: number;
      highlightsAdded: number;
      highlightsSkipped: number;
      matchedBooks: string[];
      matchedArticles: string[];
    }>("/library/import/run", payload),

  exportFullLibraryZip: (opts?: { outputDir?: string; includeOfflineHtml?: boolean }) =>
    rpc<{
      ok: boolean;
      path: string;
      fileName: string;
      bytes: number;
      articlesCount: number;
      highlightsCount: number;
      booksCount: number;
      htmlCount: number;
    }>("/library/export/zip", opts ?? {}),

  revealPath: (path: string) =>
    rpc<{ ok: boolean; path: string }>("/system/reveal-path", { path }),

  // ── Personal Learning Assistant (Personas, Layered Memory & Heartbeat) ────
  getAssistantState: () =>
    rpc<AssistantStatePayload>("/assistant/state"),

  getHighlightSource: (id: string) =>
    rpc<{ source: AssistantNextStep | null; anchorJson?: string; sourceKind?: string }>("/assistant/highlight-source", { id }),

  getAssistantRelatedPassage: (id: string, startQuote: string) =>
    rpc<{ pick: AssistantPickCard | null }>("/assistant/related-passage", { id, startQuote }),

  getAssistantNextStep: () =>
    rpc<{ nextStep: AssistantNextStep | null }>("/assistant/next-step"),

  actAssistantNextStep: (payload: {
    key: string;
    action: "open" | "recalled" | "snooze" | "skip" | "more_like" | "not_interested";
    targetKind?: string;
    targetId?: string;
    sourceId?: string;
    title?: string;
    startQuote?: string;
    snoozeHours?: number;
  }) =>
    rpc<{ ok: boolean; nextStep: AssistantNextStep | null }>("/assistant/next-step/action", payload),

  updateAssistantConfig: (payload: {
    onboarded?: boolean;
    activePersonaId?: string;
    personaOverride?: { id?: string } & AssistantPersonaOverride;
    createPersona?: {
      templateId?: string;
      name?: string;
      avatar?: string;
      tag?: string;
      customPrompt?: string;
      replyLength?: AssistantPersonaOverride["replyLength"];
      styleTraits?: AssistantPersonaOverride["styleTraits"];
      providerId?: string;
      model?: string;
      activate?: boolean;
    };
    deletePersonaId?: string;
    heartbeatEnabled?: boolean;
    learningHistoryEnabled?: boolean;
    crossSessionEnabled?: boolean;
    expectedMemoryMarkdown?: string;
    quietHoursStart?: number;
    quietHoursEnd?: number;
    dailyProactiveCap?: number;
    memoryMarkdown?: string;
    heartbeatMarkdown?: string;
    userProfileMarkdown?: string;
  }) =>
    rpc<AssistantStatePayload>("/assistant/update-config", payload),

  markAssistantSeen: () =>
    rpc<{ ok: boolean; unreadCount: number }>("/assistant/mark-seen"),

  askAssistant: (payload: {
    question: string;
    quickRead?: boolean;
    compareRead?: boolean;
    composerPrediction?: boolean;
    language?: string;
    study?: AssistantStudy;
    studyTurnId?: string;
    clientMessageId?: string;
    providerId?: string;
    model?: string;
    streamKey?: string;
    personaId?: string;
  }) =>
    rpc<{
      answer: string;
      model: string;
      message: AssistantMessage;
      messages: AssistantMessage[];
      memoryMarkdown: string;
      heartbeatMarkdown: string;
      userProfileMarkdown?: string;
      prediction?: string | null;
      effects?: AssistantAskEffects;
    }>("/assistant/ask", payload),

  enrichAssistantRefs: (urls: string[]) =>
    rpc<{
      items: Record<
        string,
        {
          title?: string | null;
          subtitle?: string | null;
          cover?: string | null;
          durationSec?: number | null;
          platform?: string;
          aspect?: string;
        }
      >;
    }>("/assistant/enrich-refs", { urls }),

  getAiCardStates: (payload: { surface: string; scopeId: string }) =>
    rpc<{
      items: Array<{
        cardKey: string;
        contentHash: string;
        kind: string;
        stateJson: string;
        updatedAt: number;
      }>;
    }>("/ai/card-state/batch", payload),

  saveAiCardState: (payload: {
    cardKey: string;
    surface: string;
    scopeId: string;
    messageId: string;
    contentHash: string;
    kind: string;
    stateJson: string;
  }) => rpc<{ ok: boolean }>("/ai/card-state/save", payload),

  addAiCardBinding: (payload: {
    cardKey: string;
    itemId: string;
    targetKind: string;
    targetId: string;
    anchorJson?: string;
  }) => rpc<{ ok: boolean }>("/ai/card-binding/add", payload),

  evolveAiCard: (payload: {
    kind: string;
    currentCode: string;
    directive: string;
    providerId?: string;
    model?: string;
  }) => rpc<{ evolvedCode: string; model?: string }>("/ai/card-evolve", payload),

  searchAssistantSessions: (query: string) => rpc<import("../types").AssistantSessionHit[]>("/assistant/search-sessions", { query }),

  switchAssistantSession: (from: string, target: string) =>
    rpc<{ ok: boolean; sessions: import("../types").AssistantSessions; messages: AssistantMessage[] }>(
      "/assistant/session", { from, target }),

  clearAssistantChat: () =>
    rpc<{ ok: boolean; messages: AssistantMessage[] }>("/assistant/clear"),

  appendAssistantTurn: (payload: {
    sessionId?: string;
    sourceMessageId?: string;
    sourceQuote?: boolean;
    userContent: string;
    assistantContent: string;
    model?: string;
    toolCalls?: AssistantMessage["toolCalls"];
  }) =>
    rpc<{ ok: boolean; messages: AssistantMessage[] }>("/assistant/append-turn", payload),

  rewindAssistantChat: (keepCount: number) =>
    rpc<{ ok: boolean; messages: AssistantMessage[] }>("/assistant/rewind", { keepCount }),

  runAssistantHeartbeat: (payload?: { language?: string; force?: boolean; kind?: "auto" | "daily_pick" | "summary" | "pause_auto" }) =>
    rpc<{
      status: string;
      spoke: boolean;
      message?: AssistantMessage;
      messages?: AssistantMessage[];
      unreadCount: number;
      config: AssistantConfig;
    }>("/assistant/heartbeat", payload ?? {}),

  uploadAssistantAvatar: (payload: string | { sourcePath?: string; fileName?: string; base64?: string }) =>
    rpc<{ ok: boolean; path: string; fileUrl: string }>(
      "/assistant/upload-avatar",
      typeof payload === "string" ? { sourcePath: payload } : payload
    ),

  getAssistantMemoryFiles: () =>
    rpc<AssistantMemoryFiles>("/assistant/memory-files"),

  refreshAssistantProfile: (useAi = false) =>
    rpc<{ ok: boolean; userProfileMarkdown: string; dossier: string }>("/assistant/refresh-profile", { useAi }),
};
