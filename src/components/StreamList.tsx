/**
 * [INPUT]: desktopFiles 提供本机文件操作文案。downloadEpisodeMedia 统一视频导出入口。savedCounts 提供各类收藏总数。visibleEpisodes 共用列表与键盘筛选。reloadFilteredStream 保留当前单集。listedUnreadIds 为菜单数量与操作提供同一范围。appStore 提供 visibleArticles 和 clearStreamSearch。study 保存待播队列。Popup 在根层显示菜单。SipTooltip 提供自定义图标悬停提示。SIP_ACCENT 提供品牌橙。MediaStreamDialogs 提供统一样式的音视频链接导入、单集重命名与本地删除弹窗。PlatformIcon、SocialAvatar、extractArticleThumbnail、extractArticleMediaFlags、resolveSocialMediaUrl 与 dedupeSocialSummary 渲染统一平台品牌图标、媒体微标、防盗链封面代理、摘要去重与多级缩略图。depends on nsh primitives, Input from "nsh/base", appStore signals/actions, formatters, Lucide icons, SipEmptyState, SipSpinner
 * [OUTPUT]: 通过 appStore 记录全部订阅的筛选选择和重置。剪藏入口按列表净宽收起导入文字。空列表用等宽竖排操作。列表顶部采用方案 2 顶栏合一设计，计数与筛选图标收进顶栏，仅保留一条顶栏底线，移除下方多余分割横线（单频道直出卡片，多标签/筛选芯片/搜索框无边框轻浮）。收藏页按文章、音视频和可选 X 书签分栏。剪藏与导入收敛为「全部 | 文章 | 音视频」三栏分段控制，全部页混排文档与导入音视频并复用 `ArticleStreamRow`/`EpisodeStreamRow`，文章页在多目录时显示去重消歧的目录筛选芯片（默认剪藏目录标注「默认」），音视频页整合链接平台与本地文件筛选，顶栏 `+ 导入` 收口三种导入入口。文章与节目统一标题层级和当前行描边。恢复检索结果时不抢回输入焦点。专注时保留列表位置并释放输入焦点。搜索范围覆盖当前频道的全部本地内容。按可用宽度呈现列表。窄窗为系统窗口按钮留出空间。仅在目标条目离开视口时滚动。回车立即查找，清空后保留输入焦点。文章/动态/收藏/X书签与音视频节目列表统一采用原生虚拟 `<List>` 按视口绘制，滚到底部无感加载下一页（`loadOlderArticles` / `loadOlderEpisodes` / `loadOlderClips`），动态条目以矢量品牌图标、媒体微标、去重摘要、兼容紧凑/舒适模式的缩略图与轻文本附件呈现，仅在聚合「全部动态」顶栏轻量化展示发现博主按钮；音视频单集封面按视/音比例自适应并经 `resolveSocialMediaUrl` 代理与图标兜底；排序栏仅在支持推荐或 HN 排序时无底线轻浮展示。exports StreamList quiet Readwise-style triage column with custom icon tooltips, self-evident view customization drawer, and unified top header + filter popover
 * [POS]: Middle column of SipShell providing calm scannable reading/listening triage with progressive disclosure
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { desktopFiles } from "../utils/desktopFiles";
import {enqueue,upNext} from "../store/study";
import { Popup, popupAnchor } from "./Popup";
import { SIP_ACCENT } from "../utils/tokens";
import { downloadEpisodeMedia } from "../utils/mediaContextMenu";
import { stripWechatOpenTail } from "../utils/wechatLinks";
import { t } from "../utils/i18n";
import { cleanup, Clipboard, computed, effect, Image, type InputRef, List, type ListRef, openUrl, reduceMotion, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import {
  activeChannel,
  articles,
  clearStreamSearch,
  clipsActiveDetailKind,
  closeStreamSearch,
  visibleArticles,
  visibleClipItems,
  deleteMediaEpisodeById,
  episodes,
  escapeDismissTick,
  feedbackStreamArticle,
  getAggregatedGroupMembers,
  hnSort,
  importLocalMediaViaPicker,
  isEffectiveMediaView,
  isUnifiedStreamChannel,
  loadCurrentStream,
  loadOlderArticles,
  loadOlderClips,
  listedUnreadIds,
  markCurrentAllRead,
  mediaCollections,
  moreArticles,
  muteSourceForRecommendation,
  notify,
  obsidianSources,
  openArticle,
  openClipMixedItem,
  openDiscoverPage,
  openEpisode, loadOlderEpisodes, moreEpisodes, pagingArticles, pagingEpisodes,
  canLoadRemoteHistory, remoteHistoryExhausted, loadingRemoteHistory,
  loadingAllHistoryShowId, loadMoreRemoteHistory, startLoadAllShowHistory,
  cancelLoadAllShowHistory,
  openSettingsPage,
  savedCounts,
  openSavedHub,
  queueArticleImpressions,
  registerStreamSearch,
  reloadFilteredStream,
  linkPlatformFilter,
  visibleEpisodes as filteredEpisodes,
  relocateLocalMediaViaPicker,
  renameMediaEpisodeById,
  rerankRecommendedStream,
  requestDeleteArticle,
  rescanObsidianSource,
  revealLocalMediaById,
  searchOpen,
  searchQuery,
  selectChannel,
  selectedArticleId,
  selectedEpisodeId,
  setStreamModality,
  setStreamSortMode,
  sidebarVisible,
  sipSettings,
  socialFeeds,
  socialPlatformFilter,
  streamError,
  streamErrorRetryRemote,
  streamFilter,
  setStreamFilterFromUser,
  streamLoading,
  streamModality,
  streamSortMode,
  streamWidth,
  subscribedShows,
  subscribeSmart,
  supportsRecommendedSort,
  toggleArticleBookmark,
  toggleArticleRead,
  toggleSidebarPin,
  retranslateTitles,
  translatedTitles,
  updateSipTypography,
} from "../store/appStore";
import type { ClipsMixedItem, MediaEpisode, RssArticle, StreamModality } from "../types";
import { formatDuration, formatRelativeTime, isEpisodeWatched } from "../utils/format";
import {
  dedupeSocialSummary,
  extractArticleMediaFlags,
  extractArticleSocialPlainText,
  extractArticleThumbnail,
  parseSocialMeta,
  PLATFORM_ORDER,
  platformBadgeMeta,
  resolveSocialMediaUrl,
} from "../utils/socialMeta";
import { PlatformIcon } from "./PlatformIcon";
import { SocialAvatar } from "./SocialAvatar";
import { SipTooltip, isMacPlatform } from "./SipTooltip";
import { buildArticleContextMenu } from "../utils/articleContextMenu";
import { sipApi } from "../api/client";
import { EpubMakerDialog } from "./EpubMakerDialog";
import {
  addEpubBasketItems,
  clearEpubBasket,
  epubBasketItems,
  epubSelectMode,
  exitEpubSelectMode,
  isInEpubBasket,
  openEpubMakerDialog,
  startEpubSelectMode,
  toggleEpubBasketItem,
} from "../store/epubBasket";
import { SIP_LAYOUT } from "../utils/tokens";
import {
  BookOpen,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronUp,
  Ellipsis,
  ExternalLink,
  Feather,
  FileAudio,
  Folder,
  FolderSync,
  Globe,
  Headphones,
  Highlighter,
  Ico,
  ImageIcon,
  Layers,
  Link2,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Subtitles,
  Tv,
  X,
} from "./Icons";
import { SipListSkeleton, SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { MediaDeleteDialog, MediaLinkImportDialog, MediaRenameDialog } from "./MediaStreamDialogs";
import { SipEmptyState } from "./SipEmptyState";
import type { SavedTab } from "../store/saved";
import { xBookmarkCount, xDeleteDialogTarget, xFolders } from "../store/xBookmarks";
import { makeSubKey } from "../utils/sidebarOrder";
import {
  formatClipArticleOriginLabel,
  formatClipEpisodeOriginLabel,
  formatObsidianChipLabel,
  formatObsidianTabTooltip,
  isClipsHubChannel,
  isWebClipperFolder,
} from "../utils/clipsHub";
import { showFolderDialog } from "./SettingsObsidianPanel";

function SavedTabButton(props: { id: SavedTab; label: () => string; count: () => number }) {
  const testID = "saved-tab-" + props.id.replace("_", "-");
  const selected = () => activeChannel().mode === "x_bookmarks"
    ? props.id === "x_bookmarks" : props.id === (isEffectiveMediaView() ? "media" : "bookmarks");
  return (
    <View
      testID={testID}
      role="button"
      accessibilityLabel={props.label()}
      accessibilityState={{ selected: selected() }}
      onPress={() => void openSavedHub(props.id)}
      style={{ cursor: "pointer", minHeight: 25 }}
      class={selected()
        ? "flex-1 min-w-0 flex-row items-center justify-center gap-1 rounded-md bg-card border border-border/45 px-1 py-0.5 shadow-xs"
        : "flex-1 min-w-0 flex-row items-center justify-center gap-1 rounded-md border border-transparent px-1 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"}
    >
      <Text class={selected()
        ? "line-clamp-1 text-[11.5px] font-medium text-foreground"
        : "line-clamp-1 text-[11.5px] text-muted-foreground"} style={{ flexShrink: 1 }}>
        {props.label()}
      </Text>
      <Text testID={testID + "-count"} class="text-[10.5px] tabular-nums text-muted-foreground" style={{ flexShrink: 0 }}>
        {String(props.count())}
      </Text>
    </View>
  );
}

export function StreamList(props: { width?: number; sidebarInline?: boolean; hidden?: boolean } = {}) {
  const menuOpenAnchor = popupAnchor();
  const menuOpen = signal(false);
  const filterMenuAnchor = popupAnchor();
  const filterMenuOpen = signal(false);
  const clipsImportAnchor = popupAnchor();
  const clipsImportOpen = signal(false);
  let articleListRef: ListRef | null = null;
  let mediaListRef: ListRef | null = null;
  let clipsListRef: ListRef | null = null;
  const linkImportOpen = signal(false);
  const linkImportUrl = signal("");
  const linkImportBusy = signal(false);
  const linkImportErr = signal<string | null>(null);
  const renameTarget = signal<MediaEpisode | null>(null);
  const renameDraft = signal("");
  const renameBusy = signal(false);
  const deleteTarget = signal<MediaEpisode | null>(null);
  const deleteBusy = signal(false);
  let lastEscTick = escapeDismissTick();

  const mediaCollection = computed(() => {
    const ch = activeChannel();
    return ch.mode === "media" ? (ch.collection ?? null) : null;
  });

  async function submitLinkImport() {
    const raw = linkImportUrl().trim();
    if (!raw || linkImportBusy()) return;
    linkImportBusy.set(true);
    linkImportErr.set(null);
    try {
      await subscribeSmart(raw, "media", undefined, true);
      linkImportUrl.set("");
      linkImportOpen.set(false);
    } catch (e) {
      linkImportErr.set(String(e));
    } finally {
      linkImportBusy.set(false);
    }
  }

  async function submitRenameEpisode() {
    const target = renameTarget();
    if (!target || renameBusy()) return;
    renameBusy.set(true);
    try {
      const ok = await renameMediaEpisodeById(target.id, renameDraft());
      if (ok) renameTarget.set(null);
    } finally {
      renameBusy.set(false);
    }
  }

  async function submitDeleteEpisode(deleteManagedFile: boolean) {
    const target = deleteTarget();
    if (!target || deleteBusy()) return;
    deleteBusy.set(true);
    try {
      const ok = await deleteMediaEpisodeById(target.id, deleteManagedFile);
      if (ok) deleteTarget.set(null);
    } finally {
      deleteBusy.set(false);
    }
  }

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      menuOpen.set(false);
      filterMenuOpen.set(false);
      clipsImportOpen.set(false);
    }
  });

  const isMedia = computed(() => isEffectiveMediaView());
  const isSocial = computed(() => {
    const ch = activeChannel();
    return ch.mode === "social" || (isUnifiedStreamChannel(ch) && streamModality() === "social");
  });
  const isSocialAggregate = computed(() => {
    const ch = activeChannel();
    return (
      (ch.mode === "social" && !ch.feedId && !ch.platform) ||
      (ch.mode === "all" && streamModality() === "social")
    );
  });
  const availableModalities = computed<{ id: StreamModality; label: string }[]>(() => {
    const ch = activeChannel();
    if (!isUnifiedStreamChannel(ch)) return [];
    const specific: { id: StreamModality; label: string }[] = [];
    if (ch.mode === "all") {
      specific.push({ id: "article", label: "文章" });
      if (sipSettings().showSocial !== false && socialFeeds().length > 0) {
        specific.push({ id: "social", label: "动态" });
      }
      if (subscribedShows().length > 0) {
        specific.push({ id: "media", label: "视听" });
      }
    } else if (ch.mode === "personal" && ch.groupName) {
      const m = getAggregatedGroupMembers(ch.groupName);
      if (m.qiaomu.length + m.feeds.length + m.obsidian.length > 0) {
        specific.push({ id: "article", label: "文章" });
      }
      if (sipSettings().showSocial !== false && m.socials.length > 0) {
        specific.push({ id: "social", label: "动态" });
      }
      if (m.shows.length > 0) {
        specific.push({ id: "media", label: "视听" });
      }
    }
    if (specific.length < 2) return [];
    return [{ id: "all", label: "全部" }, ...specific];
  });
  const isCompact = computed(() => sipSettings().listDensity === "compact");

  const activeHnFeed = computed(() => {
    const ch = activeChannel();
    if (ch.mode !== "social") return null;
    if (ch.feedId) {
      const f = socialFeeds().find((p) => p.id === ch.feedId);
      if (f?.platform === "hn") return f;
    }
    if (ch.platform === "hn") return { id: undefined, url: "", title: ch.label };
    return null;
  });
  const isHnView = computed(
    () => Boolean(activeHnFeed()) || (isSocial() && socialPlatformFilter() === "hn")
  );

  let lastScrolledArtId: string | null = null;
  let lastScrolledEpId: string | null = null;
  let lastScrolledClipKey: string | null = null;
  let visibleArticleIds = new Set<string>();
  let visibleEpisodeIds = new Set<string>();
  let visibleClipKeys = new Set<string>();
  let lastChannel: ReturnType<typeof activeChannel> | null = null;
  effect(() => {
    const ch = activeChannel();
    if (ch !== lastChannel) {
      lastChannel = ch;
      lastScrolledArtId = lastScrolledEpId = lastScrolledClipKey = null;
      visibleArticleIds.clear();
      visibleEpisodeIds.clear();
      visibleClipKeys.clear();
      articleListRef?.scrollTo({ y: 0, animated: false });
      mediaListRef?.scrollTo({ y: 0, animated: false });
      clipsListRef?.scrollTo({ y: 0, animated: false });
    }
  });

  let searchRef: InputRef | null = null;
  let streamSearchTimer: ReturnType<typeof setTimeout> | null = null;
  const clearStreamSearchTimer = () => {
    if (streamSearchTimer) {
      clearTimeout(streamSearchTimer);
      streamSearchTimer = null;
    }
  };
  registerStreamSearch({
    cancel: clearStreamSearchTimer,
    pending: () => Boolean(streamSearchTimer),
    focus: () => {
      searchRef?.focus();
      searchRef?.setSelection(0, searchQuery().length);
    },
  });
  cleanup(() => {
    clearStreamSearchTimer();
    registerStreamSearch(null);
  });

  effect(() => {
    if (props.hidden) searchRef?.blur();
  });

  // 已经看得见的行不移动，连续按键时避开原生滚动动画排队。
  effect(() => {
    if (activeChannel().mode !== "clips" || props.hidden) return;
    const key =
      clipsActiveDetailKind() === "episode"
        ? selectedEpisodeId()
          ? `ep:${selectedEpisodeId()}`
          : ""
        : selectedArticleId()
          ? `art:${selectedArticleId()}`
          : "";
    if (!key || key === lastScrolledClipKey) return;
    const list = visibleClipItems();
    const index = list.findIndex((it) => it.key === key);
    if (index < 0 || !clipsListRef) return;
    lastScrolledClipKey = key;
    if (!visibleClipKeys.has(key)) {
      clipsListRef.scrollToIndex({ index, animated: false, viewPosition: 0.3 });
    }
  });

  effect(() => {
    const id = selectedArticleId();
    const list = visibleArticles();
    if (props.hidden || activeChannel().mode === "clips" || !id || id === lastScrolledArtId) return;
    const index = list.findIndex((article) => article.id === id);
    if (index < 0 || !articleListRef) return;
    lastScrolledArtId = id;
    if (!visibleArticleIds.has(id)) {
      articleListRef.scrollToIndex({ index, animated: false, viewPosition: 0.3 });
    }
  });

  effect(() => {
    const id = selectedEpisodeId();
    const list = filteredEpisodes();
    if (activeChannel().mode === "clips" || !id || id === lastScrolledEpId) return;
    const index = list.findIndex((ep) => ep.id === id);
    if (index < 0 || !mediaListRef) return;
    lastScrolledEpId = id;
    if (!visibleEpisodeIds.has(id)) {
      mediaListRef.scrollToIndex({ index, animated: false, viewPosition: 0.3 });
    }
  });

  const subscribedPlatforms = computed(() => {
    const present = new Set<string>();
    for (const f of socialFeeds()) {
      if (f.platform) present.add(f.platform.toLowerCase());
    }
    return PLATFORM_ORDER.filter((p) => present.has(p));
  });

  const platformUnreadMap = computed(() => {
    const map: Record<string, number> = {};
    for (const art of articles()) {
      if (art.isRead) continue;
      const p = parseSocialMeta(art.socialMetaJson)?.platform;
      if (p) map[p] = (map[p] ?? 0) + 1;
    }
    return map;
  });

  const showFilterRow = computed(() => {
    if (searchOpen()) return false;
    const m = activeChannel().mode;
    return m !== "bookmarks";
  });

  const canRecommendSort = computed(
    () =>
      !isMedia() &&
      !isHnView() &&
      !searchOpen() &&
      !searchQuery().trim() &&
      supportsRecommendedSort(activeChannel())
  );

  const reranking = signal(false);

  function SortModeSegmented() {
    return (
      <View class="flex-row items-center gap-1">
        <View class="flex-row items-center rounded-md bg-muted/75 p-0.5">
          <View
            testID="stream-sort-latest"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => void setStreamSortMode("latest")}
            class={
              streamSortMode() === "latest"
                ? "rounded px-1.5 py-0.5 bg-card border border-border/45"
                : "rounded px-1.5 py-0.5 border border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
            }
          >
            <Text
              class={
                streamSortMode() === "latest"
                  ? "text-[10.5px] font-medium text-foreground"
                  : "text-[10.5px] text-muted-foreground"
              }
            >
              {t("stream.latest")}
            </Text>
          </View>
          <View
            testID="stream-sort-recommended"
            role="button"
            style={{ cursor: "pointer" }}
            onPress={() => void setStreamSortMode("recommended")}
            class={
              streamSortMode() === "recommended"
                ? "rounded px-1.5 py-0.5 bg-card border border-border/45"
                : "rounded px-1.5 py-0.5 border border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
            }
          >
            <Text
              class={
                streamSortMode() === "recommended"
                  ? "text-[10.5px] font-medium text-sip-accent"
                  : "text-[10.5px] text-muted-foreground"
              }
            >
              {t("stream.recommended")}
            </Text>
          </View>
        </View>
        <If when={streamSortMode() === "recommended"}>
          <View
            testID="stream-sort-rerank"
            role="button"
            tooltip={<SipTooltip label={() => (reranking() ? "正在重新排序推荐…" : t("stream.rerankTooltip"))} placement="bottom" />}
            style={{ cursor: reranking() ? "default" : "pointer" }}
            onPress={() => {
              if (reranking()) return;
              reranking.set(true);
              void rerankRecommendedStream().finally(() => reranking.set(false));
            }}
            class={
              reranking()
                ? "rounded-md p-1"
                : "rounded-md p-1 hover:bg-accent active:opacity-75"
            }
          >
            <If
              when={reranking()}
              else={<Ico icon={RefreshCw} size={11} class="text-muted-foreground" />}
            >
              <SipSpinner size={11} color={SIP_ACCENT.mark} />
            </If>
          </View>
        </If>
      </View>
    );
  }

  const unreadArticleCount = () => listedUnreadIds().length;

  const isMediaImportCollection = () => {
    const c = mediaCollection();
    return c === "imported" || c === "link";
  };

  const hasActiveFilter = computed(
    () =>
      streamFilter() !== "all" ||
      (isSocial() && Boolean(sipSettings().socialOriginalOnly)) ||
      (isMediaImportCollection() && linkPlatformFilter() !== "all")
  );

  const activeFilterTooltip = computed(() => {
    const parts: string[] = [];
    const f = streamFilter();
    if (f === "unread") parts.push(t("stream.unreadOnly"));
    else if (f === "bookmarked") parts.push(t("stream.bookmarkedOnly"));
    else if (f === "highlighted") parts.push(t("stream.withHighlights"));
    else if (f === "transcribed") parts.push(t("stream.withSubtitles"));
    if (isSocial() && sipSettings().socialOriginalOnly) parts.push(t("stream.originalOnly"));
    if (isMediaImportCollection() && linkPlatformFilter() !== "all") {
      const platNames: Record<string, string> = {
        youtube: "YouTube",
        bilibili: t("stream.platformBilibili"),
        xiaoyuzhou: t("stream.platformXiaoyuzhou"),
        other: "其他链接",
        local: "本地文件",
      };
      parts.push(platNames[linkPlatformFilter()] ?? linkPlatformFilter());
    }
    return parts.length > 0 ? t("stream.filterActive", { items: parts.join(" · ") }) : t("stream.filterList");
  });

  const isClipsHub = computed(() => isClipsHubChannel(activeChannel()));
  // 预留系统窗口按钮的空间。窄栏保留五个操作，数量由下方标签显示。
  const headerLeft = () => (props.sidebarInline ?? sidebarVisible()) ? 14 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT;
  const headerSpace = () => (props.width ?? streamWidth()) - headerLeft();
  const compactClips = () => isClipsHub() && headerSpace() < 320;
  const toolWidth = () => compactClips() ? 24 : SIP_LAYOUT.TOOLBAR_BTN_H;
  const clipsTitle = () => headerSpace() < 218 || (compactClips() && t("nav.clipsAndImports").length > 5)
    ? t("stream.clipsShort") : t("nav.clipsAndImports");
  const isClipsAll = computed(() => activeChannel().mode === "clips");
  const clipsArticlesTotal = computed(() =>
    obsidianSources().reduce((sum, s) => sum + Math.max(0, s.fileCount || 0), 0)
  );
  const clipsMediaTotal = computed(
    () => Math.max(0, mediaCollections().linkCount || 0) + Math.max(0, mediaCollections().localCount || 0)
  );
  const clipsGrandTotal = computed(() => clipsArticlesTotal() + clipsMediaTotal());

  const streamHeaderCount = computed(() => {
    if (isClipsAll()) return visibleClipItems().length;
    if (isMedia()) return filteredEpisodes().length;
    if (activeChannel().mode === "bookmarks") return savedCounts().articles;
    return visibleArticles().length;
  });

  const streamCountText = computed(() =>
    streamLoading()
      ? t("stream.syncing")
      : isClipsAll()
        ? `${visibleClipItems().length} 项`
        : isMedia()
          ? t("stream.episodesCount", { n: filteredEpisodes().length })
          : isSocial()
            ? t("stream.postsCount", { n: visibleArticles().length })
            : activeChannel().mode === "obsidian" &&
                unreadArticleCount() > 0 &&
                streamFilter() === "all" &&
                !searchQuery().trim()
              ? `${t("stream.articlesCount", { n: visibleArticles().length })} · ${unreadArticleCount()} 未读`
              : t("stream.articlesCount", { n: visibleArticles().length })
  );

  function FilterMenuRow(props: {
    id: "all" | "unread" | "bookmarked" | "transcribed" | "highlighted";
    label: string;
    testID?: string;
  }) {
    const active = () => streamFilter() === props.id;
    return (
      <View
        testID={props.testID}
        onPress={() => {
          filterMenuOpen.set(false);
          if (!setStreamFilterFromUser(props.id)) return;
          if (isMedia()) void reloadFilteredStream();
          else void loadCurrentStream(false);
        }}
        role="button"
        style={{ cursor: "pointer" }}
        class={
          active()
            ? "flex-row items-center justify-between rounded-md bg-muted/70 px-2 py-1.5"
            : "flex-row items-center justify-between rounded-md px-2 py-1.5 hover:bg-accent active:opacity-75"
        }
      >
        <Text
          class={
            active()
              ? "text-[12px] font-medium text-foreground"
              : "text-[12px] text-foreground/90"
          }
        >
          {props.label}
        </Text>
        <If when={active()}>
          <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
        </If>
      </View>
    );
  }

  function ArticleStreamRow(props: { item: () => RssArticle }) {
                  const item = props.item;
                  const selected = () => (activeChannel().mode !== "clips" || clipsActiveDetailKind() === "article") && selectedArticleId() === item().id;
                  const sMeta = computed(() => parseSocialMeta(item().socialMetaJson));
                  const resolvedZhTitle = computed(() => item().titleZh || translatedTitles()[item().id] || "");
                  const isSingleSocialAuthor = () => {
                    const ch = activeChannel();
                    return ch.mode === "social" && Boolean(ch.feedId);
                  };
                  const cleanSummary = computed(() => {
                    const m = sMeta();
                    if (m) {
                      if (
                        m.platform === "hn" &&
                        (item().summary || "").includes("中文翻译暂未准备")
                      ) {
                        return "";
                      }
                      const rawPlain = extractArticleSocialPlainText(item(), Boolean(m.quoted));
                      const deduped = dedupeSocialSummary(item().title, rawPlain);
                      const zhTitle = resolvedZhTitle();
                      return zhTitle && zhTitle !== item().title
                        ? dedupeSocialSummary(zhTitle, deduped)
                        : deduped;
                    }
                    return item().origin === "obsidian"
                      ? item().summary.replace(/\[([^\]]+)\]\([^)]*(?:\)|$)/g, "$1").replace(/<\/?mark\b[^>]*>/gi, "")
                      : stripWechatOpenTail(item().summary);
                  });
                  const thumbInfo = computed(() => extractArticleThumbnail(item(), sMeta()));
                  const mediaFlags = computed(() => extractArticleMediaFlags(item(), sMeta()));
                  const linkDomain = () => sMeta()?.linkCard?.domain || sMeta()?.links?.[0]?.domain || "";
                  const durationLabel = () => {
                    const ms = mediaFlags().videoDurationMs;
                    if (!ms || ms <= 0) return "";
                    return formatDuration(Math.round(ms / 1000));
                  };
                  // Real viewport dwell impression (800ms) for virtualized <List> rows in recommended mode
                  effect(() => {
                    if (streamSortMode() !== "recommended" || !canRecommendSort()) return;
                    const art = item();
                    if (!art.id) return;
                    const timer = setTimeout(() => {
                      queueArticleImpressions([{ id: art.id, sourceId: art.sourceId }]);
                    }, 800);
                    cleanup(() => clearTimeout(timer));
                  });
                  const inBasket = () => epubSelectMode() && isInEpubBasket("article", item().id);
                  return (
                    <View class="px-2 py-0.5">
                      <View
                        testID={`stream-article-${item().id}`}
                        accessibilityLabel={item().titleZh || item().title}
                        accessibilityState={{ selected: selected() }}
                        onPress={() => {
                          if (epubSelectMode()) {
                            const art = item();
                            toggleEpubBasketItem({
                              kind: "article",
                              id: art.id,
                              title: art.titleZh || art.title,
                              sourceName: art.sourceName || "文章",
                              publishedTs: art.publishedTs || 0,
                              badge: "文章",
                            });
                            return;
                          }
                          searchRef?.blur();
                          void openArticle(item().id);
                        }}
                        onContextMenu={(e) => {
                          const art = item();
                          const canRetranslate =
                            !art.titleZh &&
                            Boolean(translatedTitles()[art.id] || /[A-Za-z]{4,}/.test(art.title));
                          const items = buildArticleContextMenu(art, {
                            activeChannelMode: activeChannel().mode,
                            isMac: isMacPlatform(),
                            canRetranslateTitle: canRetranslate,
                            onToggleRead: () => void toggleArticleRead(art),
                            onToggleBookmark: () => void toggleArticleBookmark(art),
                            onOpenExternal: () => {
                              if (art.link) void openUrl(art.link);
                            },
                            onCopyLink: () => {
                              if (!art.link) return;
                              void Clipboard.write({ text: art.link });
                              notify("已复制链接");
                            },
                            onRevealFile: () => {
                              if (art.localPath) void sipApi.revealPath(art.localPath);
                            },
                            onRetranslateTitle: () =>
                              void retranslateTitles([{ id: art.id, text: art.title }]),
                            onStartEpub: () =>
                              startEpubSelectMode({
                                kind: "article",
                                id: art.id,
                                title: art.titleZh || art.title,
                                sourceName: art.sourceName || "文章",
                                publishedTs: art.publishedTs || 0,
                                badge: "文章",
                              }),
                            onMoreLike: () => void feedbackStreamArticle(art, "more_like"),
                            onNotInterested: () =>
                              void feedbackStreamArticle(art, "not_interested"),
                            onMuteSource: () => void muteSourceForRecommendation(art),
                            onOpenXSettings: () => openSettingsPage("x_bookmarks"),
                            onDelete: () => requestDeleteArticle(art),
                          });
                          void Menu.popup(items, e.pagePosition);
                        }}
                        role="button"
                        class={
                          inBasket()
                            ? "rounded-[10px] bg-sip-dot/[0.08] border border-sip-dot/25 px-3 active:opacity-85"
                            : selected()
                              ? "rounded-[10px] bg-background border border-sip-dot/[0.14] dark:bg-muted dark:border-sip-dot/[0.22] shadow-xs px-3 active:opacity-85"
                              : "rounded-[10px] border border-transparent hover:bg-background/80 dark:hover:bg-muted active:opacity-80 px-3"
                        }
                        style={{
                          cursor: "pointer",
                          paddingTop: isCompact() ? 8 : 11,
                          paddingBottom: isCompact() ? 8 : 11,
                        }}
                      >
                        <View
                          class="flex-row items-start gap-2.5"
                          style={{
                            opacity: item().isRead && !selected() && !inBasket() ? 0.62 : 1,
                            transitionProperty: reduceMotion() ? "none" : "opacity",
                            transitionDuration: reduceMotion() ? 0 : 180,
                          }}
                        >
                          <If when={epubSelectMode()}>
                            <View
                              class={
                                inBasket()
                                  ? "mt-0.5 h-4 w-4 rounded items-center justify-center bg-sip-accent shrink-0"
                                  : "mt-0.5 h-4 w-4 rounded border border-border bg-background shrink-0"
                              }
                            >
                              <If when={inBasket()}>
                                <Ico icon={Check} size={11} class="text-white" />
                              </If>
                            </View>
                          </If>
                          <View class="flex-1 min-w-0 gap-1">
                          {/* Quiet Meta Line: Social rows anchor cleanly on SocialAvatar; RSS rows align on unread dot + source */}
                          <View class="flex-row items-center justify-between gap-2">
                            <If
                              when={Boolean(sMeta())}
                              else={
                                <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                                  <If when={!item().isRead}>
                                    <View
                                      class="rounded-full bg-sip-dot"
                                      style={{ width: 5, height: 5, flexShrink: 0 }}
                                    />
                                  </If>
                                  <Text
                                    class={
                                      selected()
                                        ? "line-clamp-1 text-[11.5px] font-semibold text-sip-accent flex-1 min-w-0"
                                        : "line-clamp-1 text-[11.5px] font-medium text-muted-foreground flex-1 min-w-0"
                                    }
                                  >
                                    {(() => {
                                      const ch = activeChannel();
                                      return isClipsAll() || (ch.mode === "obsidian" && !ch.sourceId)
                                        ? formatClipArticleOriginLabel(item(), obsidianSources(), sipSettings().clipFolderPath)
                                        : item().sourceName;
                                    })()}
                                  </Text>
                                </View>
                              }
                            >
                              <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                                <If
                                  when={!isSingleSocialAuthor()}
                                  else={
                                    <View testID="stream-single-author-badge">
                                      <PlatformIcon
                                        platform={sMeta()?.platform ?? "rss"}
                                        size={15}
                                        variant="badge"
                                      />
                                    </View>
                                  }
                                >
                                  <SocialAvatar
                                    avatar={sMeta()?.avatar}
                                    author={sMeta()?.author || item().sourceName}
                                    platform={sMeta()?.platform ?? "rss"}
                                    size={20}
                                    ringBgClass={
                                      selected()
                                        ? "border-white dark:border-[#232220]"
                                        : "border-[#FAF9F7] dark:border-[#141413]"
                                    }
                                  />
                                </If>
                                <If when={!isSingleSocialAuthor() || Boolean(sMeta()?.isRepost)}>
                                  <Text
                                    class={
                                      selected()
                                        ? "line-clamp-1 text-[11.5px] font-medium text-sip-accent flex-1 min-w-0"
                                        : "line-clamp-1 text-[11.5px] font-medium text-muted-foreground flex-1 min-w-0"
                                    }
                                  >
                                    {isSingleSocialAuthor()
                                      ? "转发"
                                      : sMeta()?.author || item().sourceName}
                                  </Text>
                                </If>
                              </View>
                            </If>
                            <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                              <If when={Boolean(sMeta()) && !item().isRead}>
                                <View
                                  class="rounded-full bg-sip-dot"
                                  style={{ width: 5, height: 5 }}
                                />
                              </If>
                              <If when={mediaFlags().hasVideo}>
                                <View class="flex-row items-center gap-0.5">
                                  <Ico icon={Play} size={9.5} class="text-muted-foreground" />
                                  <If when={Boolean(durationLabel())}>
                                    <Text class="text-[10px] text-muted-foreground font-mono">
                                      {durationLabel()}
                                    </Text>
                                  </If>
                                </View>
                              </If>
                              <If when={mediaFlags().imageCount > 0}>
                                <View class="flex-row items-center gap-0.5">
                                  <Ico icon={ImageIcon} size={10} class="text-muted-foreground" />
                                  <If when={mediaFlags().imageCount > 1}>
                                    <Text class="text-[10px] text-muted-foreground font-mono">
                                      {`${mediaFlags().imageCount}`}
                                    </Text>
                                  </If>
                                </View>
                              </If>
                              <If when={mediaFlags().hasAudio}>
                                <Ico icon={Headphones} size={10} class="text-muted-foreground" />
                              </If>
                              <If when={item().isBookmarked}>
                                <Ico
                                  icon={Bookmark}
                                  size={10}
                                  class={SIP_ACCENT.text}
                                />
                              </If>
                              <Text class="text-[11px] text-muted-foreground">
                                {formatRelativeTime(item().publishedTs)}
                              </Text>
                            </View>
                          </View>

                          {/* Title + Optional Summary + Crisp Framed Thumbnail */}
                          <View class="flex-row gap-2.5 items-start">
                            <View class="flex-1 min-w-0 gap-1">
                              <Text
                                class={
                                  item().isRead && !selected() && !inBasket()
                                    ? "line-clamp-2 text-[14px] leading-[20.5px] font-normal text-muted-foreground"
                                    : "line-clamp-2 text-[14px] leading-[20.5px] font-semibold text-foreground"
                                }
                              >
                                {resolvedZhTitle() || item().title}
                              </Text>
                              <If
                                when={
                                  Boolean(resolvedZhTitle()) &&
                                  resolvedZhTitle() !== item().title
                                }
                              >
                                <Text class="line-clamp-1 text-[11px] leading-[15px] text-muted-foreground">
                                  {item().title}
                                </Text>
                              </If>
                              <If
                                when={
                                  !isCompact() &&
                                  sipSettings().showSummary &&
                                  cleanSummary() !== "" &&
                                  cleanSummary() !== item().title
                                }
                              >
                                <Text class="line-clamp-2 text-[12.5px] leading-[18px] text-muted-foreground">
                                  {cleanSummary()}
                                </Text>
                              </If>
                              <If when={Boolean(sMeta()?.quoted) || Boolean(linkDomain()) || sMeta()?.platform === "hn"}>
                                <View class="flex-row items-center justify-between gap-1.5 pt-0.5 min-w-0">
                                  <View class="flex-row items-center gap-1.5 flex-wrap flex-1 min-w-0">
                                    <If when={Boolean(sMeta()?.quoted)}>
                                      <Text class="line-clamp-1 text-[11px] text-muted-foreground">
                                        {`↳ ${sMeta()?.quoted?.author || sMeta()?.quoted?.handle || ""}`}
                                      </Text>
                                    </If>
                                    <If when={Boolean(linkDomain())}>
                                      <View class="flex-row items-center gap-0.5 min-w-0">
                                        <Ico icon={Link2} size={10} class="text-muted-foreground" />
                                        <Text class="line-clamp-1 text-[11px] text-muted-foreground">
                                          {linkDomain()}
                                        </Text>
                                      </View>
                                    </If>
                                    <If when={sMeta()?.platform === "hn"}>
                                      <View class="flex-row items-center gap-2">
                                        <View class="flex-row items-center gap-0.5">
                                          <Ico icon={ChevronUp} size={11.5} class="text-muted-foreground" />
                                          <Text class="text-[11px] tabular-nums text-muted-foreground">
                                            {`${sMeta()?.likes ?? 0}`}
                                          </Text>
                                        </View>
                                        <View class="flex-row items-center gap-1">
                                          <Ico icon={MessageSquare} size={10} class="text-muted-foreground" />
                                          <Text class="text-[11px] tabular-nums text-muted-foreground">
                                            {`${sMeta()?.replies ?? 0}`}
                                          </Text>
                                        </View>
                                      </View>
                                      <If when={Boolean(sMeta()?.hn?.articleReady)}>
                                        <View class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-1.5 py-0.5">
                                          <Text class="text-[10px] font-medium text-[#C85A17] dark:text-[#FFA266]">
                                            速读
                                          </Text>
                                        </View>
                                      </If>
                                      <If when={Boolean(sMeta()?.hn?.reason)}>
                                        <View class="rounded bg-muted px-1.5 py-0.5">
                                          <Text class="text-[10px] text-muted-foreground">
                                            {sMeta()?.hn?.reason ?? ""}
                                          </Text>
                                        </View>
                                      </If>
                                    </If>
                                  </View>
                                  <If when={sMeta()?.platform === "hn" && Boolean(item().link)}>
                                    <View
                                      role="button"
                                      tooltip={<SipTooltip label="在浏览器打开原文" placement="top" />}
                                      style={{ cursor: "pointer", flexShrink: 0 }}
                                      onPress={() => {
                                        void openUrl(item().link);
                                      }}
                                      class="rounded-md p-1 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] active:opacity-75"
                                    >
                                      <Ico icon={ExternalLink} size={11} class="text-muted-foreground" />
                                    </View>
                                  </If>
                                </View>
                              </If>
                              <If
                                when={
                                  Boolean(streamSortMode() === "recommended" && item().recommendReason) ||
                                  item().origin === "obsidian" ||
                                  (item().highlightCount ?? 0) > 0 ||
                                  (item().origin !== "social" && (item().labels?.length ?? 0) > 0)
                                }
                              >
                                <View class="flex-row items-center flex-wrap gap-1.5 pt-0.5">
                                  <If when={streamSortMode() === "recommended" && Boolean(item().recommendReason)}>
                                    <View
                                      testID="stream-recommend-reason"
                                      class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-1.5 py-0.5"
                                    >
                                      <Text class="text-[10px] font-medium text-[#C85A17] dark:text-[#FFA266]">
                                        {item().recommendReason ?? ""}
                                      </Text>
                                    </View>
                                  </If>
                                  <If when={item().origin === "obsidian"}>
                                    <View class="flex-row items-center gap-1 rounded bg-muted px-1.5 py-0.5">
                                      <Ico icon={FolderSync} size={9.5} class="text-muted-foreground" />
                                      <Text class="text-[10px] text-muted-foreground">
                                        {obsidianSources().some(
                                          (s) =>
                                            s.id === item().sourceId &&
                                            isWebClipperFolder(s, sipSettings().clipFolderPath)
                                        )
                                          ? "网页剪藏"
                                          : "本地"}
                                        {(item().readingMinutes ?? 0) > 0
                                          ? ` · ${item().readingMinutes}m`
                                          : ""}
                                      </Text>
                                    </View>
                                  </If>
                                  <If when={(item().highlightCount ?? 0) > 0}>
                                    <View class="flex-row items-center gap-0.5 rounded bg-muted px-1.5 py-0.5">
                                      <Ico
                                        icon={Highlighter}
                                        size={9.5}
                                        class="text-muted-foreground"
                                      />
                                      <Text class="text-[10px] font-medium text-muted-foreground">
                                        {item().highlightCount}
                                      </Text>
                                    </View>
                                  </If>
                                  <If when={item().origin !== "social"}>
                                    <Each of={(item().labels ?? []).slice(0, 3)}>
                                      {(lb) => (
                                        <View class="rounded bg-muted px-1.5 py-0.5">
                                          <Text class="text-[10px] text-muted-foreground">
                                            #{lb()}
                                          </Text>
                                        </View>
                                      )}
                                    </Each>
                                  </If>
                                </View>
                              </If>
                            </View>
                            <If
                              when={
                                sipSettings().showThumbnails &&
                                Boolean(thumbInfo())
                              }
                            >
                              {(() => {
                                const isVisual =
                                  Boolean(sMeta()) &&
                                  platformBadgeMeta(sMeta()?.platform ?? "rss").displayHint === "visual";
                                const thumbSide = isCompact() ? 42 : isVisual ? 64 : 56;
                                return (
                                  <View
                                    testID="stream-entry-thumb"
                                    class="rounded-lg overflow-hidden border border-border bg-muted relative"
                                    style={{ width: thumbSide, height: thumbSide, flexShrink: 0 }}
                                  >
                                    <Image
                                      src={thumbInfo()?.url ?? ""}
                                      class="object-cover"
                                      style={{ width: thumbSide, height: thumbSide }}
                                    />
                                    <If when={thumbInfo()?.kind === "video"}>
                                      <View
                                        class="absolute inset-0 items-center justify-center"
                                        style={{ backgroundColor: "rgba(18, 17, 15, 0.28)" }}
                                      >
                                        <View
                                          class="rounded-full items-center justify-center"
                                          style={{
                                            width: isCompact() ? 18 : 22,
                                            height: isCompact() ? 18 : 22,
                                            backgroundColor: "rgba(24, 23, 21, 0.72)",
                                          }}
                                        >
                                          <Ico icon={Play} size={isCompact() ? 9 : 11} class="text-white" />
                                        </View>
                                      </View>
                                    </If>
                                    <If when={thumbInfo()?.kind === "image" && (thumbInfo()?.extraCount ?? 0) > 0}>
                                      <View class="absolute right-0.5 bottom-0.5 rounded bg-black/65 px-1">
                                        <Text class="text-[9px] text-white font-medium">{`+${thumbInfo()?.extraCount ?? 0}`}</Text>
                                      </View>
                                    </If>
                                    <If when={thumbInfo()?.kind === "quoted"}>
                                      <View class="absolute right-0.5 bottom-0.5 rounded bg-black/65 px-1">
                                        <Text class="text-[9px] text-white font-medium">
                                          {(thumbInfo()?.extraCount ?? 0) > 0 ? `↳ +${thumbInfo()?.extraCount ?? 0}` : "↳"}
                                        </Text>
                                      </View>
                                    </If>
                                  </View>
                                );
                              })()}
                            </If>
                          </View>
                        </View>
                      </View>
                      </View>
                    </View>
                  );
  }

  function EpisodeStreamRow(props: { ep: () => MediaEpisode }) {
                const ep = props.ep;
                const selected = () => (activeChannel().mode !== "clips" || clipsActiveDetailKind() === "episode") && selectedEpisodeId() === ep().id;
                const eligible = () => Boolean(ep().deep || ep().hasTranscript);
                const inBasket = () => epubSelectMode() && isInEpubBasket("episode", ep().id);
                return (
                  <View class="px-2 py-0.5">
                    <View
                      testID={`stream-episode-${ep().id}`}
                      accessibilityLabel={ep().matchedTitle || translatedTitles()[ep().id] || ep().title}
                      accessibilityState={{ selected: selected() }}
                      onPress={() => {
                        if (epubSelectMode()) {
                          const item = ep();
                          if (!item.deep && !item.hasTranscript) {
                            notify("该节目尚未转写或生成精读，请先打开转写/精读后再加入电子书");
                            return;
                          }
                          toggleEpubBasketItem({
                            kind: "episode",
                            id: item.id,
                            title: item.title,
                            sourceName: item.showTitle || "播客与视频",
                            publishedTs: (item.published || 0) * 1000,
                            badge: item.deep ? "精读" : "字幕",
                          });
                          return;
                        }
                        searchRef?.blur();
                        void openEpisode(ep().id);
                      }}
                      onContextMenu={(e) => {
                        const item = ep();
                        const isLocal = item.origin === "local" || item.guid.startsWith("local:");
                        const isSingle = item.showId === "single";
                        const inQueue = upNext().some((e) => e.id === item.id);
                        const groups: MenuItem[][] = [];

                        // Group 1: Queue
                        const queueGroup: MenuItem[] = [];
                        if (!selected()) {
                          queueGroup.push({
                            label: inQueue ? "移出待播队列" : "加入待播队列",
                            symbol: inQueue ? "text.badge.minus" : "text.badge.plus",
                            onSelect: () => {
                              if (inQueue) {
                                upNext.set(upNext().filter((e) => e.id !== item.id));
                              } else {
                                enqueue({ id: item.id, title: item.title }, true);
                              }
                            },
                          });
                        }
                        if (queueGroup.length > 0) groups.push(queueGroup);

                        // Group 2: Link / File Location
                        const locGroup: MenuItem[] = [];
                        if (isLocal) {
                          if (item.videoId) locGroup.push({
                            label: t("media.saveLocal"),
                            symbol: "square.and.arrow.down",
                            onSelect: () => void downloadEpisodeMedia(item),
                          });
                          locGroup.push(
                            {
                              label: `${desktopFiles.reveal}文件`,
                              symbol: "folder",
                              onSelect: () => void revealLocalMediaById(item.id),
                            },
                            {
                              label: "重新定位本地文件…",
                              symbol: "arrow.triangle.2.circlepath",
                              onSelect: () => void relocateLocalMediaViaPicker(item.id),
                            }
                          );
                        } else {
                          if (item.videoId || item.audioUrl) {
                            locGroup.push({
                              label: item.videoId ? t("media.saveMenu") : "下载音频",
                              symbol: "arrow.down.circle",
                              onSelect: () => void downloadEpisodeMedia(item),
                            });
                          }
                          if (item.link) {
                            locGroup.push(
                              {
                                label: "在浏览器打开原链接",
                                symbol: "safari",
                                onSelect: () => {
                                  if (item.link) void openUrl(item.link);
                                },
                              },
                              {
                                label: "复制链接",
                                symbol: "link",
                                onSelect: () => {
                                  if (!item.link) return;
                                  void Clipboard.write({ text: item.link });
                                  notify("已复制链接");
                                },
                              }
                            );
                          }
                        }
                        if (locGroup.length > 0) groups.push(locGroup);

                        // Group 3: Tools
                        const toolGroup: MenuItem[] = [
                          {
                            label: "重命名标题…",
                            symbol: "pencil",
                            onSelect: () => {
                              renameTarget.set(item);
                              renameDraft.set(item.title);
                            },
                          },
                        ];
                        if (
                          translatedTitles()[item.id] ||
                          /[A-Za-z]{4,}/.test(item.title)
                        ) {
                          toolGroup.push({
                            label: "重新翻译标题",
                            symbol: "character.book.closed",
                            onSelect: () =>
                              void retranslateTitles([{ id: item.id, text: item.title }]),
                          });
                        }
                        if (item.deep || item.hasTranscript) {
                          toolGroup.push({
                            label: "制作电子书（EPUB）…",
                            symbol: "book",
                            onSelect: () =>
                              startEpubSelectMode({
                                kind: "episode",
                                id: item.id,
                                title: item.title,
                                sourceName: item.showTitle || "播客与视频",
                                publishedTs: (item.published || 0) * 1000,
                                badge: item.deep ? "精读" : "字幕",
                              }),
                          });
                        }
                        groups.push(toolGroup);

                        // Group 4: Destructive Delete
                        if (isSingle) {
                          groups.push([
                            {
                              label: isLocal ? "移除本地音视频…" : "从音视频链接中移除",
                              symbol: "trash",
                              destructive: true,
                              onSelect: () => {
                                if (isLocal) {
                                  deleteTarget.set(item);
                                } else {
                                  void deleteMediaEpisodeById(item.id, false);
                                }
                              },
                            },
                          ]);
                        }

                        const menuItems: MenuItem[] = [];
                        for (let i = 0; i < groups.length; i += 1) {
                          if (i > 0) menuItems.push({ type: "separator" });
                          menuItems.push(...groups[i]);
                        }
                        void Menu.popup(menuItems, e.pagePosition);
                      }}
                      role="button"
                      class={
                        inBasket()
                          ? "rounded-[10px] bg-sip-dot/[0.08] border border-sip-dot/25 px-3 active:opacity-85"
                          : epubSelectMode() && !eligible()
                            ? "rounded-xl border border-transparent opacity-55 px-3"
                            : selected()
                              ? "rounded-[10px] bg-background border border-sip-dot/[0.14] dark:bg-muted dark:border-sip-dot/[0.22] shadow-xs px-3 active:opacity-85"
                              : "rounded-[10px] border border-transparent hover:bg-background/80 dark:hover:bg-muted active:opacity-80 px-3"
                      }
                      style={{
                        cursor: epubSelectMode() && !eligible() ? "not-allowed" : "pointer",
                        paddingTop: isCompact() ? 8 : 11,
                        paddingBottom: isCompact() ? 8 : 11,
                      }}
                    >
                      <View
                        class="flex-row items-start gap-2.5"
                        style={{
                          opacity: isEpisodeWatched(ep()) && !selected() && !inBasket() ? 0.62 : 1,
                          transitionProperty: reduceMotion() ? "none" : "opacity",
                          transitionDuration: reduceMotion() ? 0 : 180,
                        }}
                      >
                        <If when={epubSelectMode()}>
                          <View
                            class={
                              inBasket()
                                ? "mt-0.5 h-4 w-4 rounded items-center justify-center bg-sip-accent shrink-0"
                                : eligible()
                                  ? "mt-0.5 h-4 w-4 rounded border border-border bg-background shrink-0"
                                  : "mt-0.5 h-4 w-4 rounded border border-border bg-muted opacity-50 shrink-0"
                            }
                          >
                            <If when={inBasket()}>
                              <Ico icon={Check} size={11} class="text-white" />
                            </If>
                          </View>
                        </If>
                        <View class="flex-1 min-w-0 gap-1">
                          <If when={epubSelectMode() && !eligible()}>
                            <View class="self-start rounded bg-muted px-1.5 py-0.5">
                              <Text class="text-[9.5px] text-muted-foreground">需先转写或生成精读</Text>
                            </View>
                          </If>
                        <View class="flex-row items-center justify-between gap-2">
                          <View class="flex-row items-center gap-1.5 flex-1 overflow-hidden">
                            <Ico
                              icon={ep()?.videoId ? Tv : Headphones}
                              size={11}
                              class={
                                selected()
                                  ? SIP_ACCENT.text
                                  : "text-muted-foreground"
                              }
                            />
                            <Text
                              class={
                                selected()
                                  ? "line-clamp-1 text-[11.5px] font-semibold text-sip-accent flex-1"
                                  : "line-clamp-1 text-[11.5px] font-medium text-muted-foreground flex-1"
                              }
                            >
                              {isClipsAll() || mediaCollection() === "imported"
                                ? formatClipEpisodeOriginLabel(ep())
                                : ep().showTitle || "单集"}
                            </Text>
                          </View>
                          <If when={ep().isFavorite}>
                            <Ico icon={Bookmark} size={11} class={SIP_ACCENT.text} />
                          </If>
                          <Text class="text-[11px] text-muted-foreground">
                            {formatRelativeTime(ep().published)}
                          </Text>
                        </View>

                        <View class="flex-row gap-2.5 items-start">
                          <View class="flex-1 min-w-0 gap-1">
                            <Text
                              class={
                                isEpisodeWatched(ep()) && !selected() && !inBasket()
                                  ? "line-clamp-2 text-[14px] leading-[20.5px] font-normal text-muted-foreground"
                                  : "line-clamp-2 text-[14px] leading-[20.5px] font-semibold text-foreground"
                              }
                            >
                              {ep().matchedTitle || translatedTitles()[ep().id] || ep().title}
                            </Text>
                            <If
                              when={
                                Boolean(ep().matchedTitle || translatedTitles()[ep().id]) &&
                                (ep().matchedTitle || translatedTitles()[ep().id]) !== ep().title
                              }
                            >
                              <Text class="line-clamp-1 text-[11px] leading-[15px] text-muted-foreground">
                                {ep().title}
                              </Text>
                            </If>
                            <View class="flex-row items-center gap-2">
                              <If when={Boolean(ep().duration)}>
                                <Text class="text-[11px] font-mono text-muted-foreground">
                                  {formatDuration(ep().duration)}
                                </Text>
                              </If>
                              <If when={ep().hasTranscript}>
                                <Ico icon={Subtitles} size={11} class="text-muted-foreground" />
                              </If>
                              <If when={ep().deep}>
                                <Ico
                                  icon={Feather}
                                  size={11}
                                  class={SIP_ACCENT.text}
                                />
                              </If>
                            </View>
                          </View>
                          <If
                            when={
                              sipSettings().showThumbnails &&
                              Boolean(ep()?.cover)
                            }
                          >
                            {(() => {
                              const isVideo = Boolean(ep()?.videoId);
                              const thumbW = isVideo ? (isCompact() ? 52 : 64) : (isCompact() ? 40 : 48);
                              const thumbH = isVideo ? (isCompact() ? 34 : 40) : (isCompact() ? 40 : 48);
                              const coverSrc = resolveSocialMediaUrl(ep()?.cover, "image");
                              return (
                                <View
                                  class="relative rounded-lg overflow-hidden border border-border/80 bg-muted/70 items-center justify-center"
                                  style={{ width: thumbW, height: thumbH, flexShrink: 0 }}
                                >
                                  <Ico
                                    icon={isVideo ? Tv : Headphones}
                                    size={15}
                                    class="text-muted-foreground/45"
                                  />
                                  <If when={Boolean(coverSrc)}>
                                    <Image
                                      src={coverSrc}
                                      class="absolute inset-0 object-cover"
                                      style={{ width: thumbW, height: thumbH }}
                                    />
                                  </If>
                                </View>
                              );
                            })()}
                          </If>
                        </View>
                      </View>
                    </View>
                    </View>
                  </View>
                );
  }

  return (
    <View
      class="bg-sidebar flex-col relative"
      testID="stream-column"
      style={{ width: props.width ?? streamWidth(), flexShrink: 0, display: props.hidden ? "none" : "flex" }}
    >
      {/* Stream Header: Unified 48px baseline + Traffic-Light Safe Inset */}
      <View
        desktop={{ windowDrag: true }}
        class="bg-sidebar flex-col justify-center"
      >
        <View
          class="flex-row items-center justify-between gap-2 pr-3 border-b border-border"
          style={{
            height: SIP_LAYOUT.TOP_BAR_H,
            paddingLeft: headerLeft(),
          }}
        >
          <View class="flex-row items-baseline gap-1.5 flex-1 min-w-0">
            <If when={!isClipsHub() || headerSpace() >= 202}>
              <Text
                testID="stream-header-title"
                class="line-clamp-1 text-[14.5px] font-semibold tracking-tight text-foreground"
                style={{ flexShrink: 1 }}
              >
                {isClipsHub() ? clipsTitle() : activeChannel().label}
              </Text>
            </If>
            <If when={!isClipsHub() && !streamLoading() && !canRecommendSort() && !isHnView() && activeChannel().mode !== "bookmarks" && streamHeaderCount() > 0}>
              <Text
                testID="stream-header-count"
                class="text-[11.5px] tabular-nums text-muted-foreground"
                style={{ flexShrink: 0 }}
              >
                {streamCountText()}
              </Text>
            </If>
          </View>
          <View class="flex-row items-center gap-0.5" style={{ flexShrink: 0 }}>
            <If when={isClipsHub()}>
              <View
                ref={clipsImportAnchor.ref}
                testID="media-collection-import-btn"
                accessibilityLabel={t("stream.import")}
                onPress={() => {
                  menuOpen.set(false);
                  filterMenuOpen.set(false);
                  clipsImportOpen.update((v) => !v);
                }}
                role="button"
                tooltip={
                  <SipTooltip
                    label={() => t("stream.importChoices")}
                    disabled={clipsImportOpen}
                  />
                }
                style={{ cursor: "pointer", height: 24, width: compactClips() ? toolWidth() : undefined }}
                class={`flex-row items-center justify-center rounded-md border border-border ${compactClips() ? "" : "gap-1 px-2 mr-1"} ${clipsImportOpen() ? "bg-accent" : "bg-card hover:bg-accent active:opacity-75"}`}
              >
                <Ico icon={Plus} size={compactClips() ? 14 : 12} class="text-foreground/80" />
                <If when={!compactClips()}>
                  <Text testID="clips-import-label" class="text-[11.5px] font-medium text-foreground">{t("stream.import")}</Text>
                </If>
              </View>
            </If>
            <If when={isSocialAggregate()}>
              <View
                testID="social-add-btn"
                onPress={() => openDiscoverPage("social")}
                role="button"
                tooltip={<SipTooltip label={() => t("stream.discoverCreatorsTooltip")} />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
              >
                <Ico icon={Plus} size={14} class="text-muted-foreground" />
              </View>
            </If>
            <If when={isSocial()}>
              <View
                testID="social-view-cards-btn"
                onPress={() => {
                  void updateSipTypography({ socialViewMode: "cards" });
                  if (activeChannel().mode !== "social") {
                    void selectChannel({ mode: "social", label: t("nav.allSocial") });
                  }
                }}
                role="button"
                tooltip={<SipTooltip label={() => t("stream.switchCardViewTooltip")} />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
              >
                <Ico icon={Layers} size={14} class="text-muted-foreground" />
              </View>
            </If>
            <If when={activeChannel().mode !== "bookmarks"}>
              <View
                ref={filterMenuAnchor.ref}
                testID="stream-filter-btn"
                role="button"
                tooltip={<SipTooltip label={activeFilterTooltip} placement="bottom" disabled={filterMenuOpen} />}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: toolWidth() }}
                onPress={() => {
                  menuOpen.set(false);
                  filterMenuOpen.update((v) => !v);
                }}
                class={
                  filterMenuOpen() || hasActiveFilter()
                    ? "relative items-center justify-center rounded-md bg-sip-accent/10 border border-sip-accent/30"
                    : "relative items-center justify-center rounded-md border border-transparent hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
                }
              >
                <Ico
                  icon={SlidersHorizontal}
                  size={13}
                  class={hasActiveFilter() ? SIP_ACCENT.icon : "text-muted-foreground"}
                />
                <If when={hasActiveFilter()}>
                  <View
                    class="absolute rounded-full"
                    style={{
                      width: 5,
                      height: 5,
                      top: 4,
                      right: 4,
                      backgroundColor: SIP_ACCENT.mark,
                    }}
                  />
                </If>
              </View>
            </If>
            <View
              onPress={() => {
                menuOpen.set(false);
                filterMenuOpen.set(false);
                if (searchOpen()) {
                  closeStreamSearch();
                } else {
                  searchOpen.set(true);
                }
              }}
              role="button"
              testID="stream-search-toggle"
              accessibilityLabel={searchOpen() ? t("stream.closeSearch") : t("stream.searchCurrentList")}
              tooltip={<SipTooltip label={() => (searchOpen() ? t("stream.closeSearch") : t("stream.searchCurrentList"))} shortcut={() => searchOpen() ? "Esc" : isMedia() ? "/" : "Mod+F"} />}
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: toolWidth() }}
              class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
            >
              <Ico
                icon={searchOpen() ? X : Search}
                size={14}
                class="text-muted-foreground"
              />
            </View>
            <View
              testID="stream-refresh"
              onPress={() => {
                if (streamLoading()) return;
                void loadCurrentStream(true);
              }}
              role="button"
              tooltip={<SipTooltip label={() => (streamLoading() ? t("stream.refreshing") : t("stream.refreshCurrentList"))} />}
              style={{ cursor: streamLoading() ? "default" : "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: toolWidth() }}
              class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
            >
              <If
                when={streamLoading()}
                else={<Ico icon={RefreshCw} size={14} class="text-muted-foreground" />}
              >
                <SipSpinner size={13} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.22)" />
              </If>
            </View>
            <View ref={menuOpenAnchor.ref} testID="stream-options"
              onPress={() => {
                filterMenuOpen.set(false);
                menuOpen.update((v) => !v);
              }}
              role="button"
              tooltip={<SipTooltip label={() => t("stream.listViewAndBatch")} disabled={menuOpen} />}
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: toolWidth() }}
              class={
                menuOpen()
                  ? "items-center justify-center rounded-md bg-black/[0.07] dark:bg-white/[0.12]"
                  : "items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
              }
            >
              <Ico icon={Ellipsis} size={14} class="text-muted-foreground" />
            </View>
          </View>
        </View>

        {/* Floating Clips Import Menu */}
        <If when={clipsImportOpen()}>
          <Popup anchor={clipsImportAnchor} close={() => clipsImportOpen.set(false)}>
            <View
              testID="clips-import-menu"
              class="rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-lg"
              style={{ width: 224 }}
            >
              <View
                testID="clips-import-url-btn"
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => {
                  clipsImportOpen.set(false);
                  linkImportErr.set(null);
                  linkImportOpen.set(true);
                }}
                class="flex-row items-center gap-2 rounded-md px-2.5 py-1.5 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Link2} size={13} class="text-muted-foreground" />
                <Text class="text-[12px] text-foreground">{t("stream.pasteMediaLink")}</Text>
              </View>
              <View
                testID="clips-import-local-media-btn"
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => {
                  clipsImportOpen.set(false);
                  void importLocalMediaViaPicker("managed");
                }}
                class="flex-row items-center gap-2 rounded-md px-2.5 py-1.5 hover:bg-accent active:opacity-75"
              >
                <Ico icon={FileAudio} size={13} class="text-muted-foreground" />
                <Text class="text-[12px] text-foreground">{t("stream.actionLocalMedia")}</Text>
              </View>
              <View
                testID="clips-import-folder-btn"
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => {
                  clipsImportOpen.set(false);
                  showFolderDialog();
                }}
                class="flex-row items-center gap-2 rounded-md px-2.5 py-1.5 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Folder} size={13} class="text-muted-foreground" />
                <Text class="text-[12px] text-foreground">{t("stream.actionAddFolder")}</Text>
              </View>
            </View>
          </Popup>
        </If>

        {/* Floating List View Customization & Bulk Actions Menu (Zero Layout Shift!) */}
        <If when={menuOpen()}>
          <Popup anchor={menuOpenAnchor} close={()=>menuOpen.set(false)}>
            <View
              class="rounded-xl border border-border bg-card p-2.5 gap-2 shadow-lg"
              style={{ width: 244 }}
            >
              <View class="flex-row items-center justify-between">
                <Text class="text-[11px] text-muted-foreground">{t("stream.listDensity")}</Text>
                <View class="flex-row items-center gap-1 rounded-md bg-muted p-0.5">
                  <View
                    onPress={() => void updateSipTypography({ listDensity: "comfortable" })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      !isCompact()
                        ? "rounded bg-background px-2 py-0.5 active:opacity-75"
                        : "rounded px-2 py-0.5 hover:bg-background/60 active:opacity-75"
                    }
                  >
                    <Text class="text-[11px] text-foreground">{t("stream.densityComfortable")}</Text>
                  </View>
                  <View
                    onPress={() => void updateSipTypography({ listDensity: "compact" })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      isCompact()
                        ? "rounded bg-background px-2 py-0.5 active:opacity-75"
                        : "rounded px-2 py-0.5 hover:bg-background/60 active:opacity-75"
                    }
                  >
                    <Text class="text-[11px] text-foreground">{t("stream.densityCompact")}</Text>
                  </View>
                </View>
              </View>

              <View class="flex-row items-center justify-between gap-2">
                <View
                  onPress={() =>
                    void updateSipTypography({ showThumbnails: !sipSettings().showThumbnails })
                  }
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-1 flex-row items-center justify-between rounded-md border border-border px-2.5 py-1 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11px] text-muted-foreground">{t("stream.coverThumbnails")}</Text>
                  <If when={sipSettings().showThumbnails}>
                    <Ico icon={Check} size={11} class={SIP_ACCENT.icon} />
                  </If>
                </View>
                <View
                  onPress={() =>
                    void updateSipTypography({ showSummary: !sipSettings().showSummary })
                  }
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-1 flex-row items-center justify-between rounded-md border border-border px-2.5 py-1 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11px] text-muted-foreground">{t("stream.articleSummary")}</Text>
                  <If when={sipSettings().showSummary}>
                    <Ico icon={Check} size={11} class={SIP_ACCENT.icon} />
                  </If>
                </View>
              </View>

              <View class="border-t border-border pt-1.5 gap-0.5">
                <If when={!isMedia() && !isClipsAll() && activeChannel().mode !== "bookmarks"}>
                  <View
                    onPress={() => {
                      if (unreadArticleCount() === 0) return;
                      menuOpen.set(false);
                      void markCurrentAllRead("listed");
                    }}
                    testID="stream-mark-read"
                    role="button"
                    accessibilityState={{ disabled: unreadArticleCount() === 0 }}
                    style={{ cursor: unreadArticleCount() === 0 ? "not-allowed" : "pointer" }}
                    class={
                      unreadArticleCount() === 0
                        ? "flex-row items-center gap-2 rounded-md px-2 py-1.5 opacity-45"
                        : "flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:opacity-75"
                    }
                  >
                    <Ico icon={CheckCircle2} size={13} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">
                      {t("stream.markUnreadRead", { n: unreadArticleCount() })}
                    </Text>
                  </View>
                </If>
                <If when={isClipsHub()}>
                  <View
                    onPress={() => {
                      menuOpen.set(false);
                      linkImportErr.set(null);
                      linkImportOpen.set(true);
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:bg-muted"
                  >
                    <Ico icon={Link2} size={13} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">{t("stream.pasteMediaUrl")}</Text>
                  </View>
                  <View
                    onPress={() => {
                      menuOpen.set(false);
                      void importLocalMediaViaPicker("managed");
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:bg-muted"
                  >
                    <Ico icon={FileAudio} size={13} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">{t("stream.pickLocalMedia")}</Text>
                  </View>
                  <View
                    onPress={() => {
                      menuOpen.set(false);
                      void importLocalMediaViaPicker("reference");
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:bg-muted"
                  >
                    <Ico icon={FolderSync} size={13} class="text-muted-foreground" />
                    <Text class="text-[12px] text-foreground">{t("stream.linkLocalMedia")}</Text>
                  </View>
                </If>
                <View
                  onPress={() => {
                    menuOpen.set(false);
                    startEpubSelectMode();
                  }}
                  testID="stream-make-epub"
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={BookOpen} size={13} class="text-muted-foreground" />
                  <Text class="text-[12px] text-foreground">制作电子书（EPUB）…</Text>
                </View>
                <View
                  onPress={() => {
                    menuOpen.set(false);
                    openDiscoverPage(isSocial() ? "social" : undefined);
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent active:bg-muted"
                >
                  <Ico icon={Plus} size={13} class="text-muted-foreground" />
                  <Text class="text-[12px] text-foreground">
                    {isSocial() ? t("stream.discoverMoreCreators") : t("stream.addNewSource")}
                  </Text>
                </View>
              </View>
            </View>
          </Popup>
        </If>

        {/* Unified Modality Filter Bar (全部 | 文章 | 动态 | 视听) for 全部订阅 & Multi-Modal Folders */}
        <If when={availableModalities().length > 0}>
          <View class="px-3 pt-2 pb-1">
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted/75 p-0.5">
              <Each of={availableModalities()}>
                {(tab) => {
                  const active = () => streamModality() === tab().id;
                  return (
                    <View
                      testID={`stream-modality-${tab().id}`}
                      onPress={() => void setStreamModality(tab().id)}
                      role="button"
                      style={{ cursor: "pointer", minHeight: 24 }}
                      class={
                        active()
                          ? "flex-1 flex-row items-center justify-center rounded-md bg-card border border-border/45 px-2 py-0.5 shadow-xs"
                          : "flex-1 flex-row items-center justify-center rounded-md border border-transparent px-2 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[11.5px] font-medium text-foreground"
                            : "text-[11.5px] text-muted-foreground"
                        }
                      >
                        {tab().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>
        </If>

        {/* Clips & Imports Hub: 3-Tab Segmented Control (全部 | 文章 | 音视频) */}
        <If when={isClipsHub()}>
          <View
            testID="clips-hub-tabs"
            class="px-2.5 pt-2 pb-1"
          >
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted/75 p-0.5">
              {(
                [
                  {
                    id: "all" as const,
                    testID: "clips-tab-all",
                    label: t("stream.all"),
                    count: clipsGrandTotal,
                    active: () => activeChannel().mode === "clips",
                    onPress: () => void selectChannel({ mode: "clips", label: t("nav.clipsAndImports") }),
                  },
                  {
                    id: "articles" as const,
                    testID: "clips-tab-articles",
                    label: t("nav.savedArticles"),
                    count: clipsArticlesTotal,
                    active: () => activeChannel().mode === "obsidian",
                    onPress: () => void selectChannel({ mode: "obsidian", label: t("nav.savedArticles") }),
                  },
                  {
                    id: "media" as const,
                    testID: "clips-tab-media",
                    label: t("nav.savedMedia"),
                    count: clipsMediaTotal,
                    active: () => {
                      const ch = activeChannel();
                      return (
                        ch.mode === "media" &&
                        (ch.collection === "imported" ||
                          ch.collection === "link" ||
                          ch.collection === "local")
                      );
                    },
                    onPress: () =>
                      void selectChannel({
                        mode: "media",
                        collection: "imported",
                        label: t("nav.savedMedia"),
                      }),
                  },
                ]
              ).map((tab) => (
                <View
                  testID={tab.testID}
                  role="button"
                  accessibilityLabel={tab.label}
                  accessibilityState={{ selected: tab.active() }}
                  onPress={tab.onPress}
                  style={{ cursor: "pointer", minHeight: 25 }}
                  class={
                    tab.active()
                      ? "flex-1 min-w-0 flex-row items-center justify-center gap-1 rounded-md bg-card border border-border/45 px-1 py-0.5 shadow-xs"
                      : "flex-1 min-w-0 flex-row items-center justify-center gap-1 rounded-md border border-transparent px-1 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                  }
                >
                  <Text
                    class={
                      tab.active()
                        ? "line-clamp-1 text-[11.5px] font-medium text-foreground"
                        : "line-clamp-1 text-[11.5px] text-muted-foreground"
                    }
                    style={{ flexShrink: 1 }}
                  >
                    {tab.label}
                  </Text>
                  <If when={tab.count() > 0}>
                    <Text
                      testID={`${tab.testID}-count`}
                      class="text-[10.5px] tabular-nums text-muted-foreground"
                      style={{ flexShrink: 0 }}
                    >
                      {String(tab.count())}
                    </Text>
                  </If>
                </View>
              ))}
            </View>
          </View>
        </If>

        {/* Secondary Folder Filter Chips inside 剪藏与导入 › 文章 (only when ≥ 2 folders exist) */}
        <If when={activeChannel().mode === "obsidian" && obsidianSources().length >= 2}>
          <View
            testID="clips-folder-filters"
            class="flex-row items-center flex-wrap gap-1 px-3 pt-1 pb-1"
          >
            <View
              testID="clips-folder-all"
              role="button"
              style={{ cursor: "pointer", minHeight: 22 }}
              onPress={() => void selectChannel({ mode: "obsidian", label: "文章" })}
              class={
                activeChannel().mode === "obsidian" && !(activeChannel() as { sourceId?: string }).sourceId
                  ? "flex-row items-center gap-1 rounded-md bg-card border border-border/60 px-2 py-0.5"
                  : "flex-row items-center gap-1 rounded-md border border-transparent px-2 py-0.5 hover:bg-accent active:opacity-75"
              }
            >
              <Text
                class={
                  activeChannel().mode === "obsidian" && !(activeChannel() as { sourceId?: string }).sourceId
                    ? "text-[11px] font-medium text-foreground"
                    : "text-[11px] text-muted-foreground"
                }
              >
                全部目录
              </Text>
            </View>
            <Each of={obsidianSources()}>
              {(src, idx) => {
                const isActive = () => {
                  const ch = activeChannel();
                  return ch.mode === "obsidian" && ch.sourceId === src().id;
                };
                const chipMeta = computed(() =>
                  formatObsidianChipLabel(src(), obsidianSources(), sipSettings().clipFolderPath)
                );
                return (
                  <View
                    testID={`clips-folder-${idx()}`}
                    role="button"
                    tooltip={
                      <SipTooltip
                        label={() => {
                          const base = formatObsidianTabTooltip(src(), chipMeta().isDefaultClipper);
                          return chipMeta().isDefaultClipper
                            ? `${base} · 快捷键默认写入`
                            : base;
                        }}
                        placement="bottom"
                      />
                    }
                    onPress={() =>
                      void selectChannel({
                        mode: "obsidian",
                        sourceId: src().id,
                        label: src().name,
                      })
                    }
                    onContextMenu={(e) => {
                      const s = src();
                      void Menu.popup(
                        [
                          {
                            label: "星标置顶到侧栏",
                            onSelect: () =>
                              void toggleSidebarPin(makeSubKey("obsidian", s.id), s.name),
                          },
                          {
                            label: "重新扫描文件夹",
                            onSelect: () => void rescanObsidianSource(s.id),
                          },
                          {
                            label: "编辑文件夹…",
                            onSelect: () => showFolderDialog(s),
                          },
                        ],
                        e.pagePosition
                      );
                    }}
                    style={{ cursor: "pointer", minHeight: 22 }}
                    class={
                      isActive()
                        ? "flex-row items-center gap-1 rounded-md bg-card border border-border/60 px-2 py-0.5"
                        : "flex-row items-center gap-1 rounded-md border border-transparent px-2 py-0.5 hover:bg-accent active:opacity-75"
                    }
                  >
                    <Ico
                      icon={chipMeta().isDefaultClipper ? Globe : Folder}
                      size={11}
                      class={isActive() ? "text-foreground/80" : "text-muted-foreground/80"}
                    />
                    <Text
                      class={
                        isActive()
                          ? "text-[11px] font-medium text-foreground"
                          : "text-[11px] text-muted-foreground"
                      }
                    >
                      {chipMeta().label}
                    </Text>
                    <If when={chipMeta().isDefaultClipper}>
                      <View class="rounded bg-muted px-1 py-0.5">
                        <Text class="text-[9.5px] leading-[11px] text-muted-foreground">默认</Text>
                      </View>
                    </If>
                    <If when={(src().fileCount || 0) > 0}>
                      <Text class="text-[10px] tabular-nums text-muted-foreground/80">
                        {String(src().fileCount)}
                      </Text>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>

        <If when={activeChannel().mode === "bookmarks" || activeChannel().mode === "x_bookmarks"}>
          <View class="px-2.5 pt-2 pb-1">
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted/75 p-0.5">
              <SavedTabButton id="bookmarks" label={() => t("nav.savedArticles")} count={() => savedCounts().articles} />
              <SavedTabButton id="media" label={() => t("nav.savedMedia")} count={() => savedCounts().episodes} />
              <If when={sipSettings().showXBookmarks !== false}>
                <SavedTabButton id="x_bookmarks" label={() => t("nav.xBookmarks")} count={xBookmarkCount} />
              </If>
            </View>
          </View>
        </If>

        {/* 按需展开搜索框 */}
        <If when={searchOpen()}>
          <View class="px-3 pt-2 pb-1 gap-1.5">
            <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5">
              <Ico icon={Search} size={13} class="text-muted-foreground" />
              <Input
                testID="stream-search-input"
                accessibilityLabel={t("stream.searchCurrentList")}
                ref={(r: InputRef) => { searchRef = r; }}
                value={searchQuery()}
                placeholder={
                  isClipsAll()
                    ? "搜索全部剪藏与导入…"
                    : isMedia()
                      ? t("stream.searchEpisodesPlaceholder")
                      : t("stream.searchArticlesPlaceholder")
                }
                autoFocus={!searchQuery()}
                onChange={(e) => {
                  const prev = searchQuery().trim();
                  const next = e.value.trim();
                  searchQuery.set(e.value);
                  if (next === prev) return;
                  clearStreamSearchTimer();
                  if (!next) {
                    void reloadFilteredStream();
                    return;
                  }
                  streamSearchTimer = setTimeout(() => {
                    streamSearchTimer = null;
                    void reloadFilteredStream();
                  }, 160);
                }}
                onSubmit={() => {
                  if (streamSearchTimer) void reloadFilteredStream();
                }}
                class="flex-1 text-[12px] text-foreground"
              />
              <If when={searchQuery().length > 0}>
                <View
                  testID="stream-search-clear"
                  role="button"
                  accessibilityLabel={t("common.clearSearch")}
                  onPress={() => { clearStreamSearch(); searchRef?.focus(); }}
                  class="rounded-md p-1 hover:bg-accent active:opacity-75"
                  style={{ cursor: "pointer" }}
                >
                  <Ico icon={X} size={13} class="text-muted-foreground" />
                </View>
              </If>
            </View>
          </View>
        </If>

        {/* Borderless Sort Strip (shown only when recommend sort or Hacker News sort applies) */}
        <If when={!searchOpen() && (canRecommendSort() || isHnView())}>
          <View class="flex-row items-center justify-between gap-1.5 px-3 pt-2 pb-1">
            <If when={canRecommendSort()}>
              <SortModeSegmented />
            </If>
            <If when={!canRecommendSort() && isHnView()}>
              <View class="flex-row items-center rounded-md bg-muted/75 p-0.5">
                <Each of={[{ id: "default", label: () => t("stream.hnDefault") }, { id: "points", label: () => t("stream.hnTop") }, { id: "comments", label: () => t("stream.hnHot") }] as const}>
                  {(s) => {
                    const active = () => hnSort() === s().id;
                    return (
                      <View
                        role="button"
                        style={{ cursor: "pointer" }}
                        onPress={() => hnSort.set(s().id)}
                        class={
                          active()
                            ? "rounded px-1.5 py-0.5 bg-card border border-border/45"
                            : "rounded px-1.5 py-0.5 border border-transparent hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                        }
                      >
                        <Text class={active() ? "text-[10.5px] font-medium text-foreground" : "text-[10.5px] text-muted-foreground"}>
                          {s().label()}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
            <View class="flex-1" />
            <Text class="text-[11px] tabular-nums text-muted-foreground">
              {showFilterRow() ? streamCountText() : (streamLoading() ? t("stream.syncing") : t("stream.articlesCount", { n: savedCounts().articles }))}
            </Text>
          </View>
        </If>
        <If when={filterMenuOpen()}>
          <Popup anchor={filterMenuAnchor} close={() => filterMenuOpen.set(false)}>
            <View
              class="rounded-xl border border-border bg-card p-2 gap-1 shadow-lg"
              style={{ width: 176 }}
            >
              <View class="flex-row items-center justify-between px-2 py-0.5">
                <Text class="text-[11px] font-medium text-muted-foreground">{t("stream.filterLabel")}</Text>
                <If when={hasActiveFilter()}>
                  <View
                    testID="stream-filter-reset"
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => {
                      setStreamFilterFromUser("all");
                      if (isMediaImportCollection()) {
                        linkPlatformFilter.set("all");
                      }
                      if (isSocial() && sipSettings().socialOriginalOnly) {
                        void updateSipTypography({ socialOriginalOnly: false });
                      }
                      if (isMedia() && !isClipsAll()) void reloadFilteredStream();
                      else void loadCurrentStream(false);
                    }}
                    class="rounded px-1 py-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[11px] font-medium text-sip-accent">{t("stream.reset")}</Text>
                  </View>
                </If>
              </View>
              <FilterMenuRow id="all" label={t("stream.all")} testID="stream-filter-all" />
              <FilterMenuRow id="unread" label={t("stream.unreadOnly")} testID="stream-filter-unread" />
              <If when={activeChannel().mode === "obsidian" || isClipsAll()}>
                <FilterMenuRow id="highlighted" label={t("stream.withHighlights")} testID="stream-filter-highlighted" />
              </If>
              <FilterMenuRow id="bookmarked" label={t("stream.bookmarkedOnly")} testID="stream-filter-bookmarked" />
              <If when={isMedia() || isClipsAll()}>
                <FilterMenuRow id="transcribed" label={t("stream.withSubtitles")} testID="stream-filter-transcribed" />
              </If>
              <If when={isSocial()}>
                <View class="border-t border-border pt-1 mt-0.5">
                  <View
                    testID="social-original-only-btn"
                    onPress={() =>
                      void updateSipTypography({
                        socialOriginalOnly: !sipSettings().socialOriginalOnly,
                      })
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      sipSettings().socialOriginalOnly
                        ? "flex-row items-center justify-between rounded-md bg-muted/70 px-2 py-1.5"
                        : "flex-row items-center justify-between rounded-md px-2 py-1.5 hover:bg-accent active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        sipSettings().socialOriginalOnly
                          ? "text-[12px] font-medium text-foreground"
                          : "text-[12px] text-foreground/90"
                      }
                    >
                      {t("stream.originalOnly")}
                    </Text>
                    <If when={sipSettings().socialOriginalOnly}>
                      <Ico icon={Check} size={12} class={SIP_ACCENT.icon} />
                    </If>
                  </View>
                </View>
              </If>
            </View>
          </Popup>
        </If>
        {/* Dynamic Platform Filter Chips in Social Mode (only shows platforms actually subscribed!) */}
        <If when={(() => { const ch = activeChannel(); return ((ch.mode === "social" && !ch.feedId && !ch.platform) || (ch.mode === "all" && streamModality() === "social")) && subscribedPlatforms().length >= 2; })()}>
          <View class="flex-row items-center flex-wrap gap-1 px-3 pt-1.5 pb-1">
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => socialPlatformFilter.set("all")}
              class={
                socialPlatformFilter() === "all"
                  ? "rounded-md bg-card border border-border/60 px-2 py-0.5"
                  : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent"
              }
            >
              <Text class={socialPlatformFilter() === "all" ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>全部平台</Text>
            </View>
            <Each of={subscribedPlatforms()}>
              {(pid) => {
                const badge = () => platformBadgeMeta(pid());
                const on = () => socialPlatformFilter() === pid();
                const unread = () => platformUnreadMap()[pid()] ?? 0;
                return (
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => socialPlatformFilter.set(pid())}
                    class={
                      on()
                        ? "rounded-md bg-card border border-border/60 px-2 py-0.5 flex-row items-center gap-1"
                        : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent flex-row items-center gap-1"
                    }
                  >
                    <PlatformIcon
                      platform={pid()}
                      size={11}
                      variant="glyph"
                      class={on() ? "text-foreground" : "text-muted-foreground"}
                    />
                    <Text class={on() ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                      {unread() > 0 ? `${badge().label} ${unread()}` : badge().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
        {/* X Bookmarks Folder Filter Chips */}
        <If when={activeChannel().mode === "x_bookmarks" && xFolders().length > 0}>
          <View class="flex-row items-center flex-wrap gap-1 px-3 pt-1.5 pb-1">
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => void selectChannel({ mode: "x_bookmarks", label: "X 书签" })}
              class={
                activeChannel().mode === "x_bookmarks" && !(activeChannel() as { folder?: string }).folder
                  ? "rounded-md bg-card border border-border/60 px-2 py-0.5"
                  : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent"
              }
            >
              <Text class={activeChannel().mode === "x_bookmarks" && !(activeChannel() as { folder?: string }).folder ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>全部文件夹</Text>
            </View>
            <Each of={xFolders().slice(0, 8)}>
              {(f) => {
                const active = () =>
                  activeChannel().mode === "x_bookmarks" &&
                  (activeChannel() as { folder?: string }).folder === f().name;
                return (
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() =>
                      void selectChannel({
                        mode: "x_bookmarks",
                        folder: f().name,
                        label: `X 书签 · ${f().name}`,
                      })
                    }
                    class={
                      active()
                        ? "rounded-md bg-card border border-border/60 px-2 py-0.5"
                        : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent"
                    }
                  >
                    <Text class={active() ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                      {f().name} ({f().count})
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
        {/* Source Filter Strip for 剪藏与导入 › 音视频 (merges link platforms + local files) */}
        <If
          when={
            isMediaImportCollection() &&
            ((mediaCollections().linkCount > 0 && (episodes().length > 0 || linkPlatformFilter() !== "all")) ||
              (mediaCollections().linkCount > 0 && mediaCollections().localCount > 0))
          }
        >
          <View
            testID="clips-media-filters"
            class="flex-row items-center flex-wrap gap-1 px-3 pt-1 pb-1"
          >
            {(
              [
                ["all", "全部", "clips-media-filter-all", true],
                ["youtube", "YouTube", "clips-media-filter-youtube", mediaCollections().linkCount > 0 || linkPlatformFilter() === "youtube"],
                ["bilibili", "B站", "clips-media-filter-bilibili", mediaCollections().linkCount > 0 || linkPlatformFilter() === "bilibili"],
                ["xiaoyuzhou", "小宇宙", "clips-media-filter-xiaoyuzhou", mediaCollections().linkCount > 0 || linkPlatformFilter() === "xiaoyuzhou"],
                ["other", "其他链接", "clips-media-filter-other", mediaCollections().linkCount > 0 || linkPlatformFilter() === "other"],
                ["local", "本地文件", "clips-media-filter-local", mediaCollection() === "imported" && (mediaCollections().localCount > 0 || linkPlatformFilter() === "local")],
              ] as const
            )
              .filter(([, , , show]) => show)
              .map(([key, label, testID]) => (
                <View
                  testID={testID}
                  role="button"
                  style={{ cursor: "pointer", minHeight: 22 }}
                  onPress={() => {
                    if (linkPlatformFilter() === key) return;
                    linkPlatformFilter.set(key);
                    void reloadFilteredStream();
                  }}
                  class={
                    linkPlatformFilter() === key
                      ? "rounded-md bg-card border border-border/60 px-2 py-0.5"
                      : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent active:opacity-75"
                  }
                >
                  <Text
                    class={
                      linkPlatformFilter() === key
                        ? "text-[11px] font-medium text-foreground"
                        : "text-[11px] text-muted-foreground"
                    }
                  >
                    {label}
                  </Text>
                </View>
              ))}
          </View>
        </If>
      </View>

      {/* Cross-Channel & Cross-Modality EPUB Curation Basket Bar */}
      <If when={epubSelectMode()}>
        <View
          testID="epub-basket-bar"
          class="bg-muted/85 border-b border-border px-3 py-2 gap-1.5"
        >
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
              <Ico icon={BookOpen} size={13} class={SIP_ACCENT.icon} />
              <Text class="text-[12px] font-semibold text-foreground">
                制书篮 · 已选 {epubBasketItems().length} 篇
              </Text>
              <Text class="text-[10.5px] text-muted-foreground line-clamp-1">
                可切其他栏目继续加选
              </Text>
            </View>
            <SipButton
              size="xs"
              variant="primary"
              label={() => `制作电子书 (${epubBasketItems().length})`}
              disabled={() => epubBasketItems().length === 0}
              onPress={openEpubMakerDialog}
            />
          </View>
          <View class="flex-row items-center gap-1.5 flex-wrap">
            <SipButton
              size="xs"
              variant="secondary"
              label="全选本栏"
              onPress={() => {
                if (isMedia()) {
                  const eligible = filteredEpisodes().filter((e) => e.deep || e.hasTranscript);
                  if (eligible.length === 0) {
                    notify("当前栏目暂无已转写或已精读的音视频");
                    return;
                  }
                  addEpubBasketItems(
                    eligible.map((e) => ({
                      kind: "episode" as const,
                      id: e.id,
                      title: e.title,
                      sourceName: e.showTitle || "播客与视频",
                      publishedTs: (e.published || 0) * 1000,
                      badge: e.deep ? "精读" : "字幕",
                    }))
                  );
                } else {
                  addEpubBasketItems(
                    visibleArticles().map((a) => ({
                      kind: "article" as const,
                      id: a.id,
                      title: a.titleZh || a.title,
                      sourceName: a.sourceName || "文章",
                      publishedTs: a.publishedTs || 0,
                      badge: "文章",
                    }))
                  );
                }
              }}
            />
            <SipButton
              size="xs"
              variant="ghost"
              label="清空"
              disabled={() => epubBasketItems().length === 0}
              onPress={clearEpubBasket}
            />
            <SipButton
              size="xs"
              variant="ghost"
              label="退出"
              onPress={exitEpubSelectMode}
            />
          </View>
        </View>
      </If>

      {/* Error Strip */}
      <If when={streamError()}>
        {(err) => (
          <View class="bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900 px-3 py-2 flex-col gap-2">
            <Text class="text-[12px] text-red-700 dark:text-red-300 leading-[17px]">{err()}</Text>
            <View class="flex-row items-center gap-1.5">
              <SipButton
                label="重试"
                size="xs"
                variant="secondary"
                icon={RefreshCw}
                loading={streamLoading}
                onPress={() => void loadCurrentStream(streamErrorRetryRemote())}
              />
              <SipButton
                label="关闭"
                size="xs"
                variant="ghost"
                onPress={() => {
                  streamError.set(null);
                  streamErrorRetryRemote.set(false);
                }}
              />
            </View>
          </View>
        )}
      </If>

      {/* Feed / Episode Rows (Airy floating cards — zero left vertical bar!) */}
      <If
        when={isClipsAll()}
        else={
      <If when={isMedia()} else={
          <If
            when={visibleArticles().length > 0}
            else={
              <Scroll smoothWheel class="flex-1" contentClass="py-1.5 pb-10">
                <If
                  when={streamLoading()}
                  else={
                    <If
                      when={
                        streamFilter() !== "all" ||
                        searchQuery().trim() !== "" ||
                        (isSocial() && (socialPlatformFilter() !== "all" || Boolean(sipSettings().socialOriginalOnly)))
                      }
                      else={
                        <SipEmptyState
                          compact
                          kind={activeChannel().mode === "bookmarks" ? "bookmarks" : "inbox"}
                          title={
                            activeChannel().mode === "x_bookmarks"
                              ? t("stream.emptyXBookmarksTitle")
                              : activeChannel().mode === "social"
                                ? t("stream.emptySocialTitle")
                                : activeChannel().mode === "bookmarks"
                                  ? t("stream.emptySavedTitle")
                                  : t("stream.emptyDefaultTitle")
                          }
                          hint={
                            activeChannel().mode === "x_bookmarks"
                              ? t("stream.emptyXBookmarksHint")
                              : activeChannel().mode === "social"
                                ? "feedId" in activeChannel() && (activeChannel() as { feedId?: string }).feedId
                                  ? t("stream.emptySocialCreatorHint")
                                  : t("stream.emptySocialHint")
                                : activeChannel().mode === "bookmarks"
                                  ? t("stream.emptySavedHint")
                                  : t("stream.emptyDefaultHint")
                          }
                        >
                          <If when={activeChannel().mode === "x_bookmarks"}>
                            <SipButton
                              label={t("stream.configureXBookmarks")}
                              size="sm"
                              variant="primary"
                              onPress={() => openSettingsPage("x_bookmarks")}
                            />
                          </If>
                        </SipEmptyState>
                      }
                    >
                      <SipEmptyState
                        compact
                        kind={activeChannel().mode === "bookmarks" ? "bookmarks" : "inbox"}
                        title={t("stream.emptyFilterTitle")}
                        hint={t("stream.emptyFilterHint")}
                      >
                        <SipButton
                          label={t("stream.resetFilters")}
                          size="sm"
                          variant="secondary"
                          onPress={() => {
                            setStreamFilterFromUser("all");
                            socialPlatformFilter.set("all");
                            clearStreamSearchTimer();
                            searchQuery.set("");
                            searchOpen.set(false);
                            if (isSocial() && sipSettings().socialOriginalOnly) {
                              void updateSipTypography({ socialOriginalOnly: false });
                            }
                            void loadCurrentStream(false);
                          }}
                        />
                      </SipEmptyState>
                    </If>
                  }
                >
                  <SipListSkeleton rows={6} />
                </If>
              </Scroll>
            }
          >
            <List
              ref={(r) => { articleListRef = r; }}
              class="flex-1"
              smoothWheel
              testID="article-stream-list"
              viewabilityConfig={{ itemVisibleThreshold: 0.95 }}
              onViewableItemsChange={({ viewableItems }) => {
                visibleArticleIds.clear();
                for (const row of viewableItems) visibleArticleIds.add(row.key);
              }}
              contentClass="py-1.5 pb-10"
              each={visibleArticles()}
              keyExtractor={(a) => a.id}
              estimatedItemSize={isCompact() ? 76 : 108}
              onLoadMore={() => void loadOlderArticles()}
              footer={
                <If when={moreArticles()}>
                  <View
                    testID="article-load-more-btn"
                    role="button"
                    style={{ cursor: pagingArticles() ? "default" : "pointer" }}
                    class="py-4 items-center flex-row justify-center gap-1.5 hover:opacity-85 active:opacity-75"
                    onPress={() => void loadOlderArticles()}
                  >
                    <If when={pagingArticles()}>
                      <SipSpinner size={12} color={SIP_ACCENT.mark} />
                    </If>
                    <Text class="text-[12px] text-muted-foreground">
                      {pagingArticles() ? "加载中…" : "加载更多"}
                    </Text>
                  </View>
                </If>
              }
            >
              {(item) => <ArticleStreamRow item={item} />}
            </List>
          </If>
      }>
          {/* Media Episode List (Floating rounded cards — zero left vertical bar!) */}
          <If
            when={filteredEpisodes().length > 0}
            else={
              <If
                when={streamLoading()}
                else={
                  <If
                    when={
                      streamFilter() !== "all" ||
                      searchQuery().trim() !== "" ||
                      (isMediaImportCollection() && linkPlatformFilter() !== "all")
                    }
                    else={
                      <SipEmptyState
                        compact
                        kind={activeChannel().mode === "bookmarks" ? "bookmarks" : "media"}
                        title={
                          activeChannel().mode === "bookmarks"
                            ? t("stream.emptySavedMedia")
                            : mediaCollection() === "local"
                              ? t("stream.emptyLocalMediaTitle")
                              : mediaCollection() === "link"
                                ? t("stream.emptyUrlMediaTitle")
                                : mediaCollection() === "imported"
                                  ? t("stream.emptyImportedMediaTitle")
                                  : t("stream.emptyMediaTitle")
                        }
                        hint={
                          activeChannel().mode === "bookmarks"
                            ? t("stream.emptySavedMediaHint")
                            : mediaCollection() === "local"
                              ? t("stream.emptyLocalMediaHint")
                              : mediaCollection() === "link"
                                ? t("stream.emptyUrlMediaHint")
                                : mediaCollection() === "imported"
                                  ? t("stream.emptyImportedMediaHint")
                                  : t("stream.emptyMediaHint")
                        }
                      >
                        <If when={activeChannel().mode !== "bookmarks"}>
                          <If
                            when={mediaCollection() === "imported"}
                            else={
                              <SipButton
                                label={
                                  mediaCollection() === "local"
                                    ? t("stream.actionLocalFile")
                                    : mediaCollection() === "link"
                                      ? t("stream.actionPasteLink")
                                      : t("nav.discover")
                                }
                                size="sm"
                                variant="primary"
                                onPress={() => {
                                  if (mediaCollection() === "local") {
                                    void importLocalMediaViaPicker("managed");
                                  } else if (mediaCollection() === "link") {
                                    linkImportErr.set(null);
                                    linkImportOpen.set(true);
                                  } else {
                                    openDiscoverPage();
                                  }
                                }}
                              />
                            }
                          >
                            <SipButton
                              label={t("stream.actionPasteLink")}
                              size="sm"
                              variant="primary"
                              icon={Link2}
                              onPress={() => {
                                linkImportErr.set(null);
                                linkImportOpen.set(true);
                              }}
                            />
                            <SipButton
                              label={t("stream.actionLocalFile")}
                              size="sm"
                              variant="secondary"
                              icon={FileAudio}
                              onPress={() => void importLocalMediaViaPicker("managed")}
                            />
                          </If>
                        </If>
                      </SipEmptyState>
                    }
                  >
                    <SipEmptyState
                      compact
                      kind="media"
                      title={t("stream.emptyFilterMediaTitle")}
                      hint={t("stream.emptyFilterHint")}
                    >
                      <SipButton
                        label={t("stream.resetFilters")}
                        size="sm"
                        variant="secondary"
                        onPress={() => {
                          setStreamFilterFromUser("all");
                          linkPlatformFilter.set("all");
                          searchQuery.set("");
                          searchOpen.set(false);
                          void reloadFilteredStream();
                        }}
                      />
                    </SipEmptyState>
                  </If>
                }
              >
                <SipListSkeleton rows={5} />
              </If>
            }
          >
            <List testID="media-stream-list" ref={(r) => { mediaListRef = r; }} class="flex-1" smoothWheel each={filteredEpisodes()} keyExtractor={ep=>ep.id}
              viewabilityConfig={{ itemVisibleThreshold: 0.95 }}
              onViewableItemsChange={({ viewableItems }) => {
                visibleEpisodeIds.clear();
                for (const row of viewableItems) visibleEpisodeIds.add(row.key);
              }}
              estimatedItemSize={108} onLoadMore={()=>void loadOlderEpisodes()}
              footer={
                <If
                  when={moreEpisodes()}
                  else={
                    <If
                      when={(() => {
                        const ch = activeChannel();
                        return ch.mode === "media" && Boolean(ch.showId) && canLoadRemoteHistory();
                      })()}
                    >
                      {(() => {
                        const curShowId = () => {
                          const ch = activeChannel();
                          return ch.mode === "media" ? ch.showId ?? "" : "";
                        };
                        const curShowTitle = () => activeChannel().label;
                        const isBulkRunning = () =>
                          Boolean(curShowId()) && loadingAllHistoryShowId() === curShowId();
                        return (
                          <If
                            when={!remoteHistoryExhausted()}
                            else={
                              <View class="py-4 px-3 items-center">
                                <Text class="text-[11.5px] text-muted-foreground/80">
                                  已加载全部内容（共 {episodes().length} 集）
                                </Text>
                              </View>
                            }
                          >
                            <View class="py-3.5 px-3 flex-row items-center justify-center gap-2">
                              <View
                                testID="stream-load-yt-history-btn"
                                role="button"
                                onPress={() => {
                                  const sid = curShowId();
                                  if (!sid || loadingRemoteHistory() || isBulkRunning()) return;
                                  void loadMoreRemoteHistory(sid, 50);
                                }}
                                style={{
                                  cursor: loadingRemoteHistory() || isBulkRunning() ? "default" : "pointer",
                                  opacity: loadingRemoteHistory() || isBulkRunning() ? 0.65 : 1,
                                }}
                                class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card hover:bg-accent px-3 py-1.5 active:opacity-75"
                              >
                                <If when={loadingRemoteHistory()}>
                                  <SipSpinner size={11.5} color={SIP_ACCENT.mark} />
                                </If>
                                <Text class="text-[12px] font-medium text-foreground">
                                  {loadingRemoteHistory() ? "正在加载更早内容…" : "加载更多历史内容"}
                                </Text>
                              </View>
                              <View
                                testID="stream-load-all-yt-history-btn"
                                role="button"
                                onPress={() => {
                                  const sid = curShowId();
                                  if (!sid) return;
                                  if (isBulkRunning()) {
                                    void cancelLoadAllShowHistory(sid);
                                  } else {
                                    void startLoadAllShowHistory(sid, curShowTitle());
                                  }
                                }}
                                style={{ cursor: "pointer" }}
                                class="flex-row items-center gap-1.5 rounded-lg border border-transparent hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                              >
                                <If when={isBulkRunning()}>
                                  <SipSpinner size={11.5} color={SIP_ACCENT.mark} />
                                </If>
                                <Text class="text-[11.5px] text-muted-foreground">
                                  {isBulkRunning() ? "正在后台拉取… 点击停止" : "拉取全部历史"}
                                </Text>
                              </View>
                            </View>
                          </If>
                        );
                      })()}
                    </If>
                  }
                >
                  <View class="py-3.5 px-3 flex-row items-center justify-center gap-2">
                    <View
                      testID="media-load-more-btn"
                      role="button"
                      style={{ cursor: pagingEpisodes() ? "default" : "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card hover:bg-accent px-3 py-1.5 active:opacity-75"
                      onPress={() => void loadOlderEpisodes()}
                    >
                      <If when={pagingEpisodes()}><SipSpinner size={11.5} color={SIP_ACCENT.mark} /></If>
                      <Text class="text-[12px] font-medium text-foreground">{pagingEpisodes() ? "加载中…" : "加载更多"}</Text>
                    </View>
                    <If
                      when={(() => {
                        const ch = activeChannel();
                        return (
                          ch.mode === "media" &&
                          Boolean(ch.showId) &&
                          canLoadRemoteHistory() &&
                          !remoteHistoryExhausted()
                        );
                      })()}
                    >
                      {(() => {
                        const curShowId = () => {
                          const ch = activeChannel();
                          return ch.mode === "media" ? ch.showId ?? "" : "";
                        };
                        const isBulkRunning = () =>
                          Boolean(curShowId()) && loadingAllHistoryShowId() === curShowId();
                        return (
                          <View
                            testID="stream-load-all-yt-history-btn"
                            role="button"
                            onPress={() => {
                              const sid = curShowId();
                              if (!sid) return;
                              if (isBulkRunning()) {
                                void cancelLoadAllShowHistory(sid);
                              } else {
                                void startLoadAllShowHistory(sid, activeChannel().label);
                              }
                            }}
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-1.5 rounded-lg border border-transparent hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                          >
                            <If when={isBulkRunning()}>
                              <SipSpinner size={11.5} color={SIP_ACCENT.mark} />
                            </If>
                            <Text class="text-[11.5px] text-muted-foreground">
                              {isBulkRunning() ? "正在后台拉取… 点击停止" : "拉取全部历史"}
                            </Text>
                          </View>
                        );
                      })()}
                    </If>
                  </View>
                </If>
              }>
              {(ep) => <EpisodeStreamRow ep={ep} />}
            </List>
          </If>
          <If
            when={!filteredEpisodes().length && moreEpisodes()}
            else={
              <If
                when={(() => {
                  const ch = activeChannel();
                  return (
                    !filteredEpisodes().length &&
                    ch.mode === "media" &&
                    Boolean(ch.showId) &&
                    canLoadRemoteHistory() &&
                    !remoteHistoryExhausted()
                  );
                })()}
              >
                <View
                  onPress={() => {
                    const ch = activeChannel();
                    if (ch.mode === "media" && ch.showId && !loadingRemoteHistory()) {
                      void loadMoreRemoteHistory(ch.showId, 50);
                    }
                  }}
                  role="button"
                  style={{ cursor: loadingRemoteHistory() ? "default" : "pointer" }}
                  class="py-4 items-center flex-row justify-center gap-1.5 hover:opacity-85 active:opacity-75"
                >
                  <If when={loadingRemoteHistory()}><SipSpinner size={12} color={SIP_ACCENT.mark} /></If>
                  <Text class="text-[12px] text-muted-foreground">
                    {loadingRemoteHistory() ? "正在加载更早内容…" : "加载更多历史内容"}
                  </Text>
                </View>
              </If>
            }
          >
            <View
              onPress={() => void loadOlderEpisodes()}
              role="button"
              style={{ cursor: pagingEpisodes() ? "default" : "pointer" }}
              class="py-4 items-center flex-row justify-center gap-1.5 hover:opacity-85 active:opacity-75"
            >
              <If when={pagingEpisodes()}><SipSpinner size={12} color={SIP_ACCENT.mark} /></If>
              <Text class="text-[12px] text-muted-foreground">{pagingEpisodes() ? "加载中…" : "查看更早的节目"}</Text>
            </View>
          </If>
        </If>
        }
      >
        <If
          when={visibleClipItems().length > 0}
          else={
            <Scroll smoothWheel class="flex-1" contentClass="py-1.5 pb-10">
              <If
                when={streamLoading()}
                else={
                  <If
                    when={streamFilter() !== "all" || searchQuery().trim() !== ""}
                    else={
                      <SipEmptyState
                        compact
                        kind="inbox"
                        title={t("stream.emptyClipsTitle")}
                        hint={t("stream.emptyClipsHint")}
                      >
                        <View class="w-full gap-2" style={{ maxWidth: 200 }}>
                          <SipButton
                            testID="clips-empty-paste-link"
                            label={t("stream.pasteMediaLink")}
                            size="sm"
                            variant="primary"
                            icon={Link2}
                            onPress={() => {
                              linkImportErr.set(null);
                              linkImportOpen.set(true);
                            }}
                          />
                          <SipButton
                            testID="clips-empty-local-media"
                            label={t("stream.actionLocalMedia")}
                            size="sm"
                            variant="secondary"
                            icon={FileAudio}
                            onPress={() => void importLocalMediaViaPicker("managed")}
                          />
                          <SipButton
                            testID="clips-empty-add-folder"
                            label={t("stream.actionAddFolder")}
                            size="sm"
                            variant="secondary"
                            icon={Folder}
                            onPress={() => showFolderDialog()}
                          />
                        </View>
                      </SipEmptyState>
                    }
                  >
                    <SipEmptyState
                      compact
                      kind="inbox"
                      title={t("stream.emptyFilterTitle")}
                      hint={t("stream.emptyFilterHint")}
                    >
                      <SipButton
                        label={t("stream.resetFilters")}
                        size="sm"
                        variant="secondary"
                        onPress={() => {
                          setStreamFilterFromUser("all");
                          clearStreamSearchTimer();
                          searchQuery.set("");
                          searchOpen.set(false);
                          void loadCurrentStream(false);
                        }}
                      />
                    </SipEmptyState>
                  </If>
                }
              >
                <SipListSkeleton rows={6} />
              </If>
            </Scroll>
          }
        >
          <List
            ref={(r) => { clipsListRef = r; }}
            class="flex-1"
            smoothWheel
            testID="clips-mixed-list"
            viewabilityConfig={{ itemVisibleThreshold: 0.95 }}
            onViewableItemsChange={({ viewableItems }) => {
              visibleClipKeys.clear();
              for (const row of viewableItems) visibleClipKeys.add(row.key);
            }}
            contentClass="py-1.5 pb-10"
            each={visibleClipItems()}
            keyExtractor={(it) => it.key}
            estimatedItemSize={isCompact() ? 78 : 108}
            onLoadMore={() => void loadOlderClips()}
            footer={
              <If when={moreArticles() || moreEpisodes()}>
                <View
                  testID="clips-load-more-btn"
                  role="button"
                  style={{ cursor: pagingArticles() || pagingEpisodes() ? "default" : "pointer" }}
                  class="py-4 items-center flex-row justify-center gap-1.5 hover:opacity-85 active:opacity-75"
                  onPress={() => void loadOlderClips()}
                >
                  <If when={pagingArticles() || pagingEpisodes()}>
                    <SipSpinner size={12} color={SIP_ACCENT.mark} />
                  </If>
                  <Text class="text-[12px] text-muted-foreground">
                    {pagingArticles() || pagingEpisodes() ? "加载中…" : "加载更多"}
                  </Text>
                </View>
              </If>
            }
          >
            {(it) => {
              let lastArticle: RssArticle | undefined;
              let lastEpisode: MediaEpisode | undefined;
              const articleItem = () => {
                const cur = it();
                if (cur.kind === "article") lastArticle = cur.article;
                return lastArticle!;
              };
              const episodeItem = () => {
                const cur = it();
                if (cur.kind === "episode") lastEpisode = cur.episode;
                return lastEpisode!;
              };
              return (
                <If
                  when={it().kind === "article"}
                  else={<EpisodeStreamRow ep={episodeItem} />}
                >
                  <ArticleStreamRow item={articleItem} />
                </If>
              );
            }}
          </List>
        </If>
      </If>

        <MediaLinkImportDialog
          open={linkImportOpen}
          url={linkImportUrl}
          busy={linkImportBusy}
          error={linkImportErr}
          onSubmit={() => void submitLinkImport()}
        />

        <MediaRenameDialog
          target={renameTarget}
          draft={renameDraft}
          busy={renameBusy}
          onSubmit={() => void submitRenameEpisode()}
        />

        <MediaDeleteDialog
          target={deleteTarget}
          busy={deleteBusy}
          onDelete={(deleteManagedCopy) => void submitDeleteEpisode(deleteManagedCopy)}
        />

        <EpubMakerDialog />
    </View>
  );
}
