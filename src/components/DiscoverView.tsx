/**
 * [INPUT]: PinterestSearch 在站内网页展示图片。DiscoverHeader 固定搜索和分类。DiscoverTedOverview 按需读取演讲。使用指南通过 activeChannel.tab 直达博客、音视频与图书。本地音视频导入提示从 Finder 复制路径。显示任务操作。recognition 选择本机模型。SIP_ACCENT 提供品牌橙。depends on nsh primitives, Input from "nsh/base", sipApi, appStore, DiscoverPrimitives, DiscoverSocialTab, DiscoverManageTab, WechatCatalogPanel, DiscoverBooksPanel, VideoPlatformHub, PreviewDrawer, JikeFollowsDialog, Icons, format utilities
 * [OUTPUT]: Pinterest 范围联动图库、画板与站内搜图。精读返回复用原搜索结果和滚动位置。按节目语言和主题标签区分中文、AI 与视频。博客目录按筛选结果分页。后续页失败可原地重试。分开读取媒体、博客和专题目录。单个目录可重试。按分类保存滚动位置。查询与预览各自返回。跨栏目保留推荐与重试状态。换词立即作废旧结果。区分零条结果与分区请求失败。保留原词和重试入口。exports DiscoverView clean bookstore-style scrollable discovery workspace with unified editorial cards, compact top bar, in-place preview browsing, live search, and 8 harmonized discovery tabs
 * [POS]: Full-width Studio view inside SipShell reachable from Sidebar「探索发现」、专栏管理或「+」icon
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Clipboard, computed, effect, Image, List, Picker, Scroll, type ScrollRef, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  activeChannel,
  type DiscoverReturnState,
  activeTasks,
  feedFolders,
  folderParents,
  importLocalMediaViaPicker,
  mediaShows,
  notify,
  openSettingsPage,
  openSingleUrlInReader,
  pendingDiscoverPreview,
  pendingDiscoverQiaomuDivider,
  pendingDiscoverQuery,
  pendingDiscoverReturn,
  pendingDiscoverScope,
  personalFeeds,
  previewSession,
  qiaomuSources,
  selectChannel,
  sipSettings,
  subscribeSmart,
  tryPromptSocialLogin,
  unifiedSettings,
  updateQiaomuSourceMeta,
} from "../store/appStore";
import { recognition } from "../store/transcription";
import type {
  DiscoverPreviewTarget,
  DiscoveryItem,
  MediaSearchResult,
  QiaomuSource,
  SocialConfigStatus,
  SocialContentItem,
  SocialSearchPerson,
  StarterPack,
} from "../types";
import {
  isLikelyMediaUrl,
  isLikelySocialUrl,
  isPinterestFeed,
  normalizePastedUrl,
} from "../utils/format";
import { platformBadgeMeta, SHOW_XHS_UI_ENTRY } from "../utils/socialMeta";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { bilibiliAuth, refreshBilibiliAuthStatus } from "./BilibiliLoginDialog";
import { DiscoverBooksPanel } from "./DiscoverBooksPanel";
import {
  DiscoverContentResults,
  DiscoverSearchModeToggle,
  type DiscoverResultMode,
} from "./DiscoverContentResults";
import { DiscoverHeader, type DiscoverTab, type DiscoverFinder } from "./DiscoverHeader";
import { createDirectory, DirectoryState } from "./DiscoverDirectory";
import { DiscoverManageTab } from "./DiscoverManageTab";
import {
  chunkRows,
  cleanTemplateDescription,
  DiscoverFilterInput,
  DiscoverNoticeBar,
  DiscoverSectionHeader,
  DiscoverSourceCard,
} from "./DiscoverPrimitives";
import {
  isDiscoverLink,
  parseScopePrefix,
  scopeSupportsContent,
  type DiscoverSearchScope,
} from "./DiscoverScopeBar";
import { createTedOverview, DiscoverTedOverview } from "./DiscoverTedOverview";
import { refreshPinterestSession } from "./PinterestAccount";
import { PinterestSearch } from "./PinterestSearch";
import { DiscoverSocialTab } from "./DiscoverSocialTab";
import {
  ConnectedPlatformsStrip,
  DiscoverStarterPacks,
  isStarterPlatformReady,
} from "./DiscoverStarterPacks";
import { refreshTedAuthStatus, tedAuth } from "./TedLoginDialog";
import { refreshYouTubeAuthStatus, youtubeSignedIn } from "./YouTubeLoginDialog";
import {
  Check,
  Download,
  FileAudio,
  FolderOpen,
  Globe,
  Headphones,
  Ico,
  Mail,
  MessageCircle,
  Plus,
  Search,
  Tv,
  Upload,
  X,
} from "./Icons";
import { JikeFollowsDialog, WeiboFollowsDialog, ZhihuFollowsDialog } from "./JikeFollowsDialog";
import { PreviewDrawer } from "./PreviewDrawer";
import { showFolderDialog } from "./SettingsObsidianPanel";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";
import { TranscriptionProgress } from "./TranscriptionControls";
import { VideoPlatformHub } from "./VideoPlatformHub";
import { WechatCatalogPanel } from "./WechatCatalogPanel";

const QIAOMU_DIVIDERS = ["全部", "微信公众号", "播客", "Newsletter", "博客与资讯"] as const;
const MEDIA_TOPICS = ["全部", "AI", "科技", "商业", "科学", "历史", "人文", "设计", "视频", "中文"] as const;
type MediaTopic = typeof MEDIA_TOPICS[number];

// 英文节目也有中文译名与简介。语言和技术标签只读目录字段。
function matchesMediaTopic(p: DiscoveryItem, topic: MediaTopic): boolean {
  switch (topic) {
    case "全部": return true;
    case "视频": return p.isVideo;
    case "中文": return p.tags.some(tag => tag.startsWith("中文"));
    case "AI": return p.tags.some(tag => /^AI\b/i.test(tag));
    case "科技": return p.tags.some(tag => /科技|软件工程|网络安全/.test(tag));
    case "商业": return p.tags.some(tag => /商业|财经|创业|投资|产品与增长/.test(tag));
    case "人文": return p.tags.some(tag => /人文|哲学/.test(tag));
    default: return p.tags.some(tag => tag.includes(topic));
  }
}

function normUrl(u: string): string {
  return u.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
}

function dividerIcon(div: string): string {
  switch (div) {
    case "微信公众号":
      return MessageCircle;
    case "播客":
      return Headphones;
    case "Newsletter":
      return Mail;
    default:
      return Globe;
  }
}

// 首帧使用目标栏目，避免直达图书或博主时挂载精选推荐。
function requestedTab(): DiscoverTab | undefined {
  const ch = activeChannel();
  if (ch.mode !== "discover") return;
  if (ch.tab === "social" && sipSettings().showSocial !== false) return "social";
  if (ch.tab === "books" || ch.tab === "blogs" || ch.tab === "media" || ch.tab === "qiaomu") return ch.tab;
}

const isContentOnlyScope = (s: DiscoverSearchScope) =>
  s === "web" || s === "news" || s === "scholar" || s === "threads" || s === "medium";

const isEveryInfraScope = (s: DiscoverSearchScope) =>
  s === "web" ||
  s === "news" ||
  s === "scholar" ||
  s === "telegram" ||
  s === "threads" ||
  s === "substack" ||
  s === "medium" ||
  s === "xiaohongshu";

const isLazyDualModeScope = (s: DiscoverSearchScope) =>
  s === "x" ||
  s === "weibo" ||
  s === "zhihu" ||
  s === "xiaohongshu" ||
  s === "telegram" ||
  s === "threads" ||
  s === "substack" ||
  s === "medium";

const localJob = signal("");

export function DiscoverView(props: { register:(finder:DiscoverFinder|null)=>void }) {
  const initialReturn = pendingDiscoverReturn();
  if (initialReturn) pendingDiscoverReturn.set(null);
  const activeTab = signal<DiscoverTab>(requestedTab() ?? initialReturn?.tab ?? "overview");
  const saved = initialReturn?.search;
  const query = signal(pendingDiscoverQuery() ?? saved?.query ?? "");
  const previewTarget = signal<DiscoverPreviewTarget | null>(pendingDiscoverPreview());

  effect(() => {
    const ch = activeChannel();
    const tab = requestedTab();
    if (tab) activeTab.set(tab);
    const div = pendingDiscoverQiaomuDivider();
    if (ch.mode === "discover" && div) {
      qiaomuDivider.set(div);
      pendingDiscoverQiaomuDivider.set(null);
    }
    const pq = pendingDiscoverQuery();
    if (ch.mode === "discover" && pq !== null) {
      pendingDiscoverQuery.set(null);
      query.set(pq);
      previewTarget.set(null);
      scheduleSearch(pq, 0);
    }
    const ps = pendingDiscoverScope();
    if (ch.mode === "discover" && ps !== null) {
      pendingDiscoverScope.set(null);
      previewTarget.set(null);
      handleSelectScope(ps);
      queueMicrotask(() => finder?.focus());
    }
  });

  effect(() => {
    const pending = pendingDiscoverPreview();
    if (pending) {
      previewTarget.set(pending);
      pendingDiscoverPreview.set(null);
    }
  });

  // Live unified search state
  const searchScope = signal<DiscoverSearchScope>(saved?.scope ?? "all");
  const resultMode = signal<DiscoverResultMode>(saved?.mode ?? "accounts");
  const searching = signal(false);
  const searchFailure = signal(saved?.failure ?? "");
  const blogFailed = signal(false);
  const mediaSearchResults = signal<MediaSearchResult[]>(saved?.media ?? []);
  const mediaSearchWarning = signal<string | null>(saved?.mediaWarning ?? null);
  const rssSearchResults = signal<DiscoveryItem[]>(saved?.rss ?? []);
  const socialSearchResults = signal<SocialSearchPerson[]>(saved?.people ?? []);
  const contentSearchResults = signal<SocialContentItem[]>(saved?.content ?? []);
  const contentSearchLoading = signal(false);
  const contentSearchNotice = signal<string | null>(saved?.notice ?? null);
  const socialConfig = signal<SocialConfigStatus | null>(saved?.config ?? null);
  const starterPacks = signal<StarterPack[]>([]);
  const pinterestSource = signal("");
  const pinterestQuery = signal("");
  const socialBrowseQuery = signal(initialReturn?.socialBrowseQuery ?? "");
  const socialPlatform = signal<string>(initialReturn?.socialPlatform ?? "all");
  const morePlatformsOpen = signal(false);
  const socialBrowseItems = signal<SocialSearchPerson[]>([]);
  const socialBrowseLoading = signal(false);
  const xLiveAvailable = signal(true);
  const jikeLiveAvailable = signal(true);
  const jikeAuthExpired = signal(false);
  const jikeFollowsOpen = signal(false);
  const weiboLiveAvailable = signal(true);
  const weiboAuthExpired = signal(false);
  const weiboFollowsOpen = signal(false);
  const zhihuLiveAvailable = signal(true);
  const zhihuAuthExpired = signal(false);
  const zhihuFollowsOpen = signal(false);
  const readwiseMode = signal<"threads" | "tweets">(initialReturn?.readwiseMode ?? "threads");
  const readwiseItems = signal<SocialSearchPerson[]>([]);
  const readwiseTotal = signal(0);
  const readwiseCatalogTotal = signal(0);
  const readwiseLimit = signal(initialReturn?.readwiseLimit ?? 60);
  const readwiseLoading = signal(false);
  const readwiseOverview = signal<SocialSearchPerson[]>([]);

  // Catalog state
  const media = createDirectory("media", 500);
  const featured = createDirectory("featured",40);
  const wechat = createDirectory("wechat",400);
  const mediaPicks = media.items;
  const featuredRss = featured.items;
  const wechatRss = wechat.items;
  let finder: DiscoverFinder | null = null;
  const focusSearch = () => finder?.focus();
  const wechatDajialaConfigured = signal(false);
  const wechatMpConfigured = signal(false);
  const tedOverview = createTedOverview();
  const videoHubPreferredPlatform = signal<"youtube" | "bilibili" | "ted" | null>(null);
  const videoHubImportTrigger = signal<{
    platform: "youtube" | "bilibili" | "ted";
    seq: number;
  } | null>(null);
  let videoHubImportSeq = 0;
  const blogItems = signal<DiscoveryItem[]>([]);
  const blogTotal = signal(0);
  const blogQuery = signal("");
  const blogMatchTotal = signal(0);
  const blogLoading = signal(false);
  const socialFailed = signal(false);
  const readwiseFailed = signal(false);

  // Filters & bottom import drawers
  const mediaTopic = signal<MediaTopic>("全部");
  const qiaomuDivider = signal<string>("全部");
  const qiaomuLocalQuery = signal("");
  const busyKeys = signal<Record<string, boolean>>({});
  const isBusyKey = (k: string) => Boolean(busyKeys()[k]);
  const setBusyKey = (k: string, val: boolean) => {
    busyKeys.update((prev) => {
      if (val) return { ...prev, [k]: true };
      const next = { ...prev };
      delete next[k];
      return next;
    });
  };
  const linkBusy = signal(false);
  const opmlOpen = signal(false);
  const opmlText = signal("");
  const localFileOpen = signal(false);
  const localFilePath = signal("");
  const localBusy = signal(false);
  const opmlBusy = signal(false);

  const isPastedLink = computed(() => isDiscoverLink(query(), searchScope()));
  const trimmedQuery = computed(() => query().trim());
  const searchingPinterest = () => searchScope() === "pinterest" && Boolean(trimmedQuery()) && !isPastedLink();

  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let blogTimer: ReturnType<typeof setTimeout> | null = null;
  let searchSeq = 0;
  let runningKey = "";
  let blogSeq = 0;

  async function loadBlogs(q: string, offset = 0) {
    if (blogTimer) clearTimeout(blogTimer);
    blogTimer = null;
    const seq = ++blogSeq;
    blogFailed.set(false);
    blogLoading.set(true);
    try {
      const page = await sipApi.queryDiscovery("blogs", q.trim(), 80, offset);
      if (seq !== blogSeq) return;
      blogItems.set(offset ? [...blogItems(), ...page.items] : page.items);
      blogMatchTotal.set(page.total);
      if (!q.trim()) blogTotal.set(page.total);
    } catch {
      if (seq === blogSeq) blogFailed.set(true);
    } finally {
      if (seq === blogSeq) blogLoading.set(false);
    }
  }

  function loadPlatformStatus() {
    void sipApi
      .getSocialConfig()
      .then((c) => {
        socialConfig.set(c);
        wechatDajialaConfigured.set(Boolean(c.wechatDajialaConfigured));
        wechatMpConfigured.set(Boolean(c.wechatMpConfigured));
      })
      .catch(() => {});
    if (youtubeSignedIn() === null) void refreshYouTubeAuthStatus();
    if (bilibiliAuth() === null) void refreshBilibiliAuthStatus();
    if (tedAuth() === null) void refreshTedAuthStatus();
    if (sipSettings().showSocial !== false) {
      void refreshPinterestSession();
      void sipApi
        .getStarterPacks()
        .then((res) => starterPacks.set(res.packs ?? []))
        .catch(() => {});
    }
  }

  function loadPeople() {
    if (sipSettings().showSocial !== false) {
      if (socialPlatform() === "readwise_x") {
        const isDefaultThreads = readwiseMode() === "threads" && !socialBrowseQuery().trim();
        void loadReadwiseLeaderboard(
          readwiseMode(),
          socialBrowseQuery(),
          readwiseLimit(),
          false,
          isDefaultThreads,
        );
        if (!isDefaultThreads) {
          void sipApi
            .getReadwiseLeaderboard({ mode: "threads", query: "", limit: 6, refresh: false })
            .then((r) => {
              if (r.items.length > 0) readwiseOverview.set(r.items.slice(0, 6));
            })
            .catch(() => {});
        }
      } else {
        void loadSocialDirectory(socialBrowseQuery(), socialPlatform());
        void loadReadwiseLeaderboard("threads", "", 60, false, true);
      }
    }
  }

  let socialSearchSeq = 0;
  async function loadSocialDirectory(q: string, platform: string) {
    if (platform === "pinterest") {
      ++socialSearchSeq;
      socialBrowseLoading.set(false);
      return;
    }
    if (platform === "readwise_x") {
      await loadReadwiseLeaderboard(readwiseMode(), q, readwiseLimit(), false, false);
      return;
    }
    const seq = ++socialSearchSeq;
    socialFailed.set(false);
    socialBrowseItems.set([]);
    socialBrowseLoading.set(true);
    try {
      const res = await sipApi.searchSocialPeople(q, platform);
      if (seq === socialSearchSeq) {
        socialBrowseItems.set(res.results);
        if (typeof res.xLiveAvailable === "boolean") xLiveAvailable.set(res.xLiveAvailable);
        if (typeof res.jikeLiveAvailable === "boolean") jikeLiveAvailable.set(res.jikeLiveAvailable);
        if (typeof res.jikeAuthExpired === "boolean") jikeAuthExpired.set(res.jikeAuthExpired);
        if (typeof res.weiboLiveAvailable === "boolean") weiboLiveAvailable.set(res.weiboLiveAvailable);
        if (typeof res.weiboAuthExpired === "boolean") weiboAuthExpired.set(res.weiboAuthExpired);
        if (typeof res.zhihuLiveAvailable === "boolean") zhihuLiveAvailable.set(res.zhihuLiveAvailable);
        if (typeof res.zhihuAuthExpired === "boolean") zhihuAuthExpired.set(res.zhihuAuthExpired);
      }
    } catch {
      if (seq === socialSearchSeq) socialFailed.set(true);
    } finally {
      if (seq === socialSearchSeq) socialBrowseLoading.set(false);
    }
  }

  let readwiseSeq = 0;
  let lastRank = "";
  async function loadReadwiseLeaderboard(
    mode: "threads" | "tweets",
    q: string,
    limit: number,
    refresh = false,
    seedOverview = false,
  ) {
    const seq = ++readwiseSeq;
    const rank = mode+":"+q;
    if (rank!==lastRank) {
      lastRank = rank;
      readwiseItems.set([]);
      readwiseTotal.set(0);
    }
    readwiseFailed.set(false);
    readwiseLoading.set(true);
    try {
      const res = await sipApi.getReadwiseLeaderboard({ mode, query: q, limit, refresh });
      if (seq === readwiseSeq) {
        readwiseItems.set(res.items);
        readwiseTotal.set(res.total);
        readwiseCatalogTotal.set(res.catalogTotal);
        if (seedOverview && res.items.length > 0) {
          readwiseOverview.set(res.items.slice(0, 6));
        }
      }
    } catch {
      if (seq === readwiseSeq) readwiseFailed.set(true);
    } finally {
      if (seq === readwiseSeq) readwiseLoading.set(false);
    }
  }

  // 本地目录独立启动。直达某个平台时不读取无关的账号清单。
  let peopleRequested = false;
  loadPlatformStatus();
  effect(()=>{
    if (trimmedQuery() && !isPastedLink()) return;
    const tab=activeTab();
    if (tab==="media" || tab==="overview") media.ensure();
    if (tab==="overview") featured.ensure();
    if (tab==="wechat") wechat.ensure();
    if ((tab==="blogs" || tab==="overview") && !blogSeq) void loadBlogs("");
    if (!peopleRequested && (tab==="social" || tab==="overview")) {
      peopleRequested=true;
      loadPeople();
    }
  });

  // 输入时立即作废旧请求，等待期间不允许旧卡片响应订阅。
  function resetSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = null;
    searchSeq++;
    pinterestQuery.set("");
    runningKey = "";
    mediaSearchResults.set([]);
    rssSearchResults.set([]);
    socialSearchResults.set([]);
    contentSearchResults.set([]);
    contentSearchNotice.set(null);
    mediaSearchWarning.set(null);
    searchFailure.set("");
    searching.set(false);
    contentSearchLoading.set(false);
  }

  const eiConfigured = () => Boolean(socialConfig()?.everyinfraConfigured);

  effect(() => {
    const cfg = socialConfig();
    if (!cfg || SHOW_XHS_UI_ENTRY || cfg.everyinfraConfigured) return;
    if (socialPlatform() === "xiaohongshu") {
      socialPlatform.set("all");
      void loadSocialDirectory(socialBrowseQuery(), "all");
    }
    if (searchScope() === "xiaohongshu") {
      searchScope.set("all");
    }
  });

  function scheduleSearch(raw: string, delay?: number) {
    resetSearch();
    const q = raw.trim();
    const sc = searchScope();
    if (!q || isDiscoverLink(q, sc)) return;
    const waitMs = delay ?? (isEveryInfraScope(sc) || sc === "pinterest" ? 500 : 220);
    searching.set(sc !== "pinterest");
    const wantsContentNow =
      isContentOnlyScope(sc) ||
      (scopeSupportsContent(sc, eiConfigured()) &&
        (!isLazyDualModeScope(sc) || resultMode() === "content"));
    contentSearchLoading.set(wantsContentNow);
    searchTimer = setTimeout(() => void runUnifiedSearch(q), waitMs);
  }

  async function fetchContentLazily() {
    const q = query().trim();
    const sc = searchScope();
    if (!q || isDiscoverLink(q, sc) || sc === "all") return;
    if (!scopeSupportsContent(sc, eiConfigured())) return;
    if (contentSearchResults().length > 0 || contentSearchLoading() || contentSearchNotice()) {
      return;
    }
    const seq = searchSeq;
    contentSearchLoading.set(true);
    try {
      const res = await sipApi.searchSocialContent(q, sc, 16);
      if (seq !== searchSeq) return;
      contentSearchResults.set(res.items);
      contentSearchNotice.set(res.notice ?? null);
    } catch {
      if (seq !== searchSeq) return;
      searchFailure.set("帖子与内容暂时无法加载");
    } finally {
      if (seq === searchSeq) contentSearchLoading.set(false);
    }
  }

  async function runUnifiedSearch(rawQ: string, scope = searchScope()) {
    const q = rawQ.trim();
    const key = scope + ":" + q;
    if (runningKey === key) return;
    resetSearch();
    if (!q || isDiscoverLink(q, scope)) return;
    if (scope === "pinterest") {
      pinterestQuery.set(q);
      return;
    }
    runningKey = key;
    const seq = searchSeq;
    searching.set(true);
    const wantsContent =
      scope !== "all" &&
      scopeSupportsContent(scope, eiConfigured()) &&
      (!isLazyDualModeScope(scope) || resultMode() === "content");
    contentSearchLoading.set(wantsContent);
    const reportFailure = (label: string) => {
      if (seq !== searchSeq) return;
      searchFailure.set(searchFailure() ? "部分搜索结果暂时无法加载" : label);
    };
    const failed = <T,>(label: string, fallback: T) => () => {
      reportFailure(label);
      return fallback;
    };
    const searchContent = (limit: number) =>
      sipApi.searchSocialContent(q, scope, limit).catch(failed("帖子与内容暂时无法加载", {
        items: [] as SocialContentItem[],
        notice: null,
      }));

    try {
      const socialOn = sipSettings().showSocial !== false;

      if (scope === "all") {
        // Progressive rendering: fast local/social sources render immediately without waiting on slow media search
        const pDiscovery = sipApi
          .queryDiscovery("all", q, 40)
          .then((dRes) => {
            if (seq === searchSeq) rssSearchResults.set(dRes.items.filter((it) => it.kind === "rss"));
          })
          .catch(() => reportFailure("订阅源暂时无法加载"));

        const pSocial = socialOn
          ? sipApi
              .searchSocialPeople(q, "all")
              .then((sRes) => {
                if (seq === searchSeq) {
                  socialSearchResults.set(sRes.results);
                  syncSocialSearchFlags(sRes);
                }
              })
              .catch(() => reportFailure("博主账号暂时无法加载"))
          : Promise.resolve().then(() => {
              if (seq === searchSeq) socialSearchResults.set([]);
            });

        const pMedia = Promise.all([
          sipApi.searchMedia(q).catch(failed("音视频暂时无法加载", { results: [] as MediaSearchResult[], warning: null })),
          sipApi.bilibiliSearch(q, "channel", 4).catch(failed("B 站频道暂时无法加载", { results: [], signedIn: false })),
          sipApi.tedSearch(q, 4).catch(failed("TED 演讲暂时无法加载", { results: [] })),
        ]).then(([mRes, biliRes, tedRes]) => {
          if (seq !== searchSeq) return;
          const biliRows: MediaSearchResult[] = (biliRes.results ?? []).map((b) => ({
            title: b.title,
            origTitle: b.title,
            author: b.author,
            intro: b.intro ?? "",
            cover: b.cover ?? null,
            feedUrl: b.feedUrl,
            genre: "B 站 UP 主",
            episodes: b.episodes ?? null,
            source: "bilibili",
            isVideo: true,
            hasDeep: false,
            curated: false,
            subscribed: b.subscribed,
          }));
          const tedRows: MediaSearchResult[] = (tedRes.results ?? []).map((t) => ({
            title: t.title,
            origTitle: t.title,
            author: t.author,
            intro: t.intro ?? "",
            cover: t.cover ?? null,
            feedUrl: t.feedUrl,
            genre: "TED 演讲 · 英中字幕",
            episodes: null,
            source: "ted",
            isVideo: true,
            hasDeep: false,
            curated: false,
            subscribed: t.subscribed,
          }));
          mediaSearchResults.set([...biliRows, ...tedRows, ...mRes.results]);
          mediaSearchWarning.set(mRes.warning ?? null);
        });

        await Promise.all([pDiscovery, pSocial, pMedia]);
      } else if (scope === "youtube") {
        const [ytRes, contentRes] = await Promise.all([
          sipApi.youtubeSearch(q, "channel", 16).catch(failed("YouTube 频道暂时无法加载", { results: [], signedIn: false })),
          searchContent(16),
        ]);
        if (seq !== searchSeq) return;
        const ytRows: MediaSearchResult[] = (ytRes.results ?? []).map((y) => ({
          title: y.title,
          origTitle: y.title,
          author: y.author,
          intro: y.intro ?? "",
          cover: y.cover ?? null,
          feedUrl: y.feedUrl,
          genre: "YouTube 频道",
          episodes: null,
          source: "youtube",
          isVideo: true,
          hasDeep: false,
          curated: false,
          subscribed: y.subscribed,
        }));
        mediaSearchResults.set(ytRows);
        rssSearchResults.set([]);
        socialSearchResults.set([]);
        contentSearchResults.set(contentRes.items);
        contentSearchNotice.set(contentRes.notice ?? null);
      } else if (scope === "bilibili") {
        const [biliRes, contentRes] = await Promise.all([
          sipApi.bilibiliSearch(q, "channel", 16).catch(failed("B 站频道暂时无法加载", { results: [], signedIn: false })),
          searchContent(16),
        ]);
        if (seq !== searchSeq) return;
        const biliRows: MediaSearchResult[] = (biliRes.results ?? []).map((b) => ({
          title: b.title,
          origTitle: b.title,
          author: b.author,
          intro: b.intro ?? "",
          cover: b.cover ?? null,
          feedUrl: b.feedUrl,
          genre: "B 站 UP 主",
          episodes: b.episodes ?? null,
          source: "bilibili",
          isVideo: true,
          hasDeep: false,
          curated: false,
          subscribed: b.subscribed,
        }));
        mediaSearchResults.set(biliRows);
        rssSearchResults.set([]);
        socialSearchResults.set([]);
        contentSearchResults.set(contentRes.items);
        contentSearchNotice.set(contentRes.notice ?? null);
      } else if (scope === "ted") {
        const [tedRes, contentRes] = await Promise.all([
          sipApi.tedSearch(q, 12).catch(failed("TED 演讲暂时无法加载", { results: [] })),
          searchContent(12),
        ]);
        if (seq !== searchSeq) return;
        const tedRows: MediaSearchResult[] = (tedRes.results ?? []).map((t) => ({
          title: t.title,
          origTitle: t.title,
          author: t.author,
          intro: t.intro ?? "",
          cover: t.cover ?? null,
          feedUrl: t.feedUrl,
          genre: "TED 演讲 · 英中字幕",
          episodes: null,
          source: "ted",
          isVideo: true,
          hasDeep: false,
          curated: false,
          subscribed: t.subscribed,
        }));
        mediaSearchResults.set(tedRows);
        rssSearchResults.set([]);
        socialSearchResults.set([]);
        contentSearchResults.set(contentRes.items);
        contentSearchNotice.set(contentRes.notice ?? null);
      } else if (scope === "wechat") {
        const [dRes, contentRes] = await Promise.all([
          sipApi.queryDiscovery("wechat", q, 40),
          searchContent(16),
        ]);
        if (seq !== searchSeq) return;
        mediaSearchResults.set([]);
        socialSearchResults.set([]);
        rssSearchResults.set(dRes.items);
        contentSearchResults.set(contentRes.items);
        contentSearchNotice.set(contentRes.notice ?? null);
      } else if (scope === "blogs") {
        const dRes = await sipApi.queryDiscovery("blogs", q, 60);
        if (seq !== searchSeq) return;
        mediaSearchResults.set([]);
        socialSearchResults.set([]);
        rssSearchResults.set(dRes.items);
      } else if (isContentOnlyScope(scope)) {
        const contentRes = await searchContent(16);
        if (seq !== searchSeq) return;
        mediaSearchResults.set([]);
        rssSearchResults.set([]);
        socialSearchResults.set([]);
        contentSearchResults.set(contentRes.items);
        contentSearchNotice.set(contentRes.notice ?? null);
      } else {
        const [sRes, contentRes] = await Promise.all([
          sipApi.searchSocialPeople(q, scope, 25).catch(failed("博主账号暂时无法加载", { results: [], curatedOnly: true })),
          wantsContent
            ? searchContent(16)
            : Promise.resolve(null),
        ]);
        if (seq !== searchSeq) return;
        mediaSearchResults.set([]);
        rssSearchResults.set([]);
        socialSearchResults.set(sRes.results);
        syncSocialSearchFlags(sRes);
        if (contentRes) {
          contentSearchResults.set(contentRes.items);
          contentSearchNotice.set(contentRes.notice ?? null);
        }
      }
    } catch {
      if (seq !== searchSeq) return;
      reportFailure("搜索未完成，请检查网络后重试");
    } finally {
      if (seq === searchSeq) {
        runningKey = "";
        searching.set(false);
        contentSearchLoading.set(false);
      }
    }
  }

  function syncSocialSearchFlags(sRes: Record<string, unknown>) {
    if (typeof sRes.xLiveAvailable === "boolean") xLiveAvailable.set(sRes.xLiveAvailable);
    if (typeof sRes.jikeLiveAvailable === "boolean") jikeLiveAvailable.set(sRes.jikeLiveAvailable);
    if (typeof sRes.jikeAuthExpired === "boolean") jikeAuthExpired.set(sRes.jikeAuthExpired);
    if (typeof sRes.weiboLiveAvailable === "boolean") weiboLiveAvailable.set(sRes.weiboLiveAvailable);
    if (typeof sRes.weiboAuthExpired === "boolean") weiboAuthExpired.set(sRes.weiboAuthExpired);
    if (typeof sRes.zhihuLiveAvailable === "boolean") zhihuLiveAvailable.set(sRes.zhihuLiveAvailable);
    if (typeof sRes.zhihuAuthExpired === "boolean") zhihuAuthExpired.set(sRes.zhihuAuthExpired);
  }

  // -- 范围、平台标签和设置入口共用同一图库。 --
  function selectScope(next: DiscoverSearchScope, source = "") {
    searchScope.set(next);
    if (next === "pinterest") {
      pinterestSource.set(source);
      socialPlatform.set(next);
      activeTab.set("social");
      offsets.delete("social");
      reveal("social");
    } else if (socialPlatform() === "pinterest") {
      socialPlatform.set("all");
      void loadSocialDirectory("", "all");
    }
  }

  function handleSelectScope(next: DiscoverSearchScope) {
    selectScope(next);
    // Default HN, EveryInfra content-first scopes, and Xiaohongshu (when EI is configured) to content mode
    resultMode.set(
      next === "hn" ||
        isContentOnlyScope(next) ||
        (next === "xiaohongshu" && eiConfigured())
        ? "content"
        : "accounts",
    );
    const q = query().trim();
    if (q && !isDiscoverLink(q, next)) {
      void runUnifiedSearch(q, next);
      return;
    }
    if (next === "ted") {
      videoHubPreferredPlatform.set("ted");
      activeTab.set("media");
    }
  }

  function handleSearchInputChange(raw: string) {
    const parsed = parseScopePrefix(raw, eiConfigured());
    if (parsed && (parsed.scope !== "pinterest" || sipSettings().showSocial !== false)) {
      selectScope(parsed.scope);
      resultMode.set(
        parsed.scope === "hn" ||
          isContentOnlyScope(parsed.scope) ||
          (parsed.scope === "xiaohongshu" && eiConfigured())
          ? "content"
          : "accounts",
      );
      query.set(parsed.rest);
      scheduleSearch(parsed.rest);
      return;
    }
    query.set(raw);
    scheduleSearch(raw);
  }

  function isSocialOrMediaSubscribed(item: SocialSearchPerson): boolean {
    return isRssSubscribed(item.inputUrl) || isMediaSubscribed(item.inputUrl);
  }

  function starterItemKind(platform: string): "media" | "rss" | "social" {
    if (platform === "bilibili" || platform === "youtube" || platform === "podcast") {
      return "media";
    }
    if (platform === "blogs") return "rss";
    return "social";
  }

  async function handleSubscribeStarterPack(pack: StarterPack) {
    const ready = pack.items.filter((it) => isStarterPlatformReady(it.platform, socialConfig()));
    const skippedAuth = pack.items.length - ready.length;
    const pending = ready.filter((it) => !isSocialOrMediaSubscribed(it));
    if (pending.length === 0) {
      notify(
        skippedAuth > 0
          ? `已连接平台的账号均已订阅（另有 ${skippedAuth} 个需先连接对应平台）`
          : `「${pack.title}」中的订阅源已全部订阅`,
      );
      return;
    }
    let ok = 0;
    let fail = 0;
    for (const item of pending) {
      try {
        await subscribeSmart(item.inputUrl, starterItemKind(item.platform), pack.title, false);
        ok += 1;
      } catch {
        fail += 1;
      }
    }
    if (ok > 0 && fail === 0 && skippedAuth === 0) {
      notify(`已一键订阅「${pack.title}」全部 ${ok} 个订阅源`);
    } else if (ok > 0) {
      notify(
        `已订阅 ${ok} 个订阅源${
          fail + skippedAuth > 0 ? `（另有 ${fail + skippedAuth} 个需连接对应平台或稍后重试）` : ""
        }`,
      );
    } else {
      notify(`订阅失败，请检查网络或先在「设置 → 社交平台」连接对应平台`, "error");
    }
  }

  function discoverReturn(): DiscoverReturnState {
    return {
      tab: activeTab(),
      socialPlatform: socialPlatform(),
      readwiseMode: readwiseMode(),
      readwiseLimit: readwiseLimit(),
      socialBrowseQuery: socialBrowseQuery(),
      search: surfaceKey() === "results" ? {
        query: query(), scope: searchScope(), mode: resultMode(),
        scrollY: offsets.get("results") ?? 0, config: socialConfig(),
        media: mediaSearchResults(), mediaWarning: mediaSearchWarning(),
        rss: rssSearchResults(), people: socialSearchResults(),
        content: contentSearchResults(), notice: contentSearchNotice(), failure: searchFailure(),
      } : undefined,
    };
  }

  let openSeq = 0;
  function handleOpenContentItem(item: SocialContentItem) {
    const request = ++openSeq;
    if (item.mediaKind === "video") {
      previewTarget.set({
        kind: "media",
        input: item.url,
        title: item.title,
        subtitle: item.author,
        intro: item.snippet,
        cover: item.cover,
        isVideo: true,
      });
      return;
    }
    if (item.mediaKind === "repo") {
      previewTarget.set({
        kind: "social",
        input: item.url,
        title: item.title,
        platform: "github",
        handle: item.author,
        bio: item.snippet,
      });
      return;
    }
    // 提取期间换词、切换结果类型或离开页面后，旧回执不能接管阅读区。
    const seq = searchSeq;
    const mode = resultMode();
    void openSingleUrlInReader(item.url, false, () =>
      request === openSeq && seq === searchSeq && mode === resultMode() && !previewTarget()
        ? discoverReturn() : null,
    );
  }

  function handleSubscribeContentAuthor(item: SocialContentItem) {
    const targetUrl = item.authorUrl;
    if (!targetUrl) return;
    const kind = item.platform === "bilibili" || item.platform === "youtube" ? "media" : "social";
    void handleQuickSubscribe(targetUrl, kind, item.author);
  }

  cleanup(() => {
    searchSeq++;
    blogSeq++;
    socialSearchSeq++;
    readwiseSeq++;
    if (searchTimer) clearTimeout(searchTimer);
    if (blogTimer) clearTimeout(blogTimer);
  });

  const matchingQiaomuSources = computed<QiaomuSource[]>(() => {
    const q = trimmedQuery().toLowerCase();
    if (!q || isPastedLink()) return [];
    return qiaomuSources()
      .filter((s) =>
        `${s.name} ${s.divider} ${s.description ?? ""} ${s.category}`.toLowerCase().includes(q),
      )
      .slice(0, 12);
  });

  const filteredQiaomuBrowse = computed<QiaomuSource[]>(() => {
    const div = qiaomuDivider();
    const q = qiaomuLocalQuery().trim().toLowerCase();
    const list = qiaomuSources().filter((s) => (div === "全部" ? true : s.divider === div));
    return q
      ? list.filter((s) =>
          `${s.name} ${s.originalName ?? ""} ${s.divider} ${s.description ?? ""} ${s.category}`
            .toLowerCase()
            .includes(q),
        )
      : list;
  });

  const filteredMediaPicks = computed<DiscoveryItem[]>(() => {
    const topic = mediaTopic();
    const list = mediaPicks();
    if (topic === "全部") return list;
    return list.filter(p => matchesMediaTopic(p, topic));
  });

  const mediaPickRows = computed(() => chunkRows(filteredMediaPicks(), 4));
  const qiaomuBrowseRows = computed(() => chunkRows(filteredQiaomuBrowse(), 2));
  const blogRows = computed(() => chunkRows(blogItems(), 2));

  function isMediaSubscribed(feedUrl: string): boolean {
    const k = normUrl(feedUrl);
    return mediaShows().some((s) => normUrl(s.feedUrl) === k);
  }

  function isRssSubscribed(url: string): boolean {
    const k = normUrl(url);
    return personalFeeds().some((f) => normUrl(f.url) === k);
  }

  async function handleQuickSubscribe(
    url: string,
    kind: "media" | "rss" | "social",
    label: string,
    group?: string,
    retried = false,
  ) {
    if (isBusyKey(url)) return;
    setBusyKey(url, true);
    try {
      await subscribeSmart(url, kind, group, false);
    } catch (e) {
      if (
        await tryPromptSocialLogin(e, {
          url,
          label,
          retried,
          onRetry: () => handleQuickSubscribe(url, kind, label, group, true),
        })
      ) {
        return;
      }
      notify(`订阅「${label}」失败：${String(e)}`, "error");
    } finally {
      setBusyKey(url, false);
    }
  }

  function handleLinkPreview() {
    const raw = trimmedQuery();
    if (!raw || !isPastedLink()) return;
    const clean = normalizePastedUrl(raw) || raw;
    if (sipSettings().showSocial !== false && isPinterestFeed(clean)) {
      handleSearchInputChange("");
      selectScope("pinterest", clean);
      return;
    }
    if (sipSettings().showSocial !== false && (isLikelySocialUrl(clean) || clean.startsWith("@"))) {
      const input = clean.startsWith("@") ? `x:${clean}` : clean;
      previewTarget.set({ kind: "social", input, title: clean });
    } else if (isLikelyMediaUrl(clean)) {
      previewTarget.set({
        kind: "media",
        input: clean,
        title: clean,
        isVideo:
          clean.toLowerCase().includes("youtube") ||
          clean.toLowerCase().includes("bilibili") ||
          clean.toLowerCase().includes("b23.tv") ||
          /^bv[0-9a-z]{10}$/i.test(clean),
      });
    } else {
      const normalized = clean.startsWith("http") ? clean : `https://${clean}`;
      previewTarget.set({ kind: "rss", url: normalized, title: clean });
    }
  }

  async function handleLinkDirectSubscribe(retried = false) {
    const raw = trimmedQuery();
    if (!raw || !isPastedLink() || linkBusy()) return;
    linkBusy.set(true);
    try {
      const isSocial = sipSettings().showSocial !== false && (isLikelySocialUrl(raw) || raw.startsWith("@"));
      const normalized = isSocial
        ? raw.startsWith("@")
          ? `x:${raw}`
          : raw
        : raw.startsWith("http") || isLikelyMediaUrl(raw)
          ? raw
          : `https://${raw}`;
      await subscribeSmart(normalized, isSocial ? "social" : undefined, undefined, true);
      if (trimmedQuery() === raw) handleSearchInputChange("");
    } catch (e) {
      if (
        await tryPromptSocialLogin(e, {
          url: raw,
          label: raw,
          retried,
          onRetry: () => handleLinkDirectSubscribe(true),
        })
      ) {
        return;
      }
      notify(`订阅失败：${String(e)}`, "error");
    } finally {
      linkBusy.set(false);
    }
  }

  async function handleStartLocalFile() {
    const filePath = localFilePath().trim();
    if (!filePath || localBusy()) return;
    localBusy.set(true);
    try {
      const { engine, model, language, installed } = recognition(unifiedSettings(), "local");
      if (!installed) {
        notify("请先在「设置 → 语音与朗读」下载本机模型", "error", {
          label: "去下载",
          onPress: () => openSettingsPage("voice"),
        });
        return;
      }
      const { taskId } = await sipApi.startLocalTranscribe({ filePath, engine, model, language });
      localJob.set(taskId);
      localFilePath.set("");
      localFileOpen.set(false);
      notify(`已开始识别音视频：${filePath}`);
    } catch (e) {
      notify(`导入音视频失败：${String(e)}`, "error");
    } finally {
      localBusy.set(false);
    }
  }

  async function handleImportOpml() {
    const xml = opmlText().trim();
    if (!xml || opmlBusy()) return;
    opmlBusy.set(true);
    try {
      const res = await sipApi.importOpml(xml);
      personalFeeds.set(res.personalFeeds);
      if (res.folders) feedFolders.set(res.folders);
      if (res.folderParents) folderParents.set(res.folderParents);
      opmlText.set("");
      opmlOpen.set(false);
      notify(`已导入 ${res.added} 个新 RSS 订阅`);
    } catch (e) {
      notify(`导入失败：${String(e)}`, "error");
    } finally {
      opmlBusy.set(false);
    }
  }

  async function handleExportOpml() {
    try {
      const { xml } = await sipApi.exportOpml();
      await Clipboard.write({ text: xml });
      notify("已导出订阅列表到剪贴板");
    } catch (e) {
      notify(`导出失败：${String(e)}`, "error");
    }
  }

  function QiaomuSourceCard(p: { src: QiaomuSource }) {
    const isSub = () => p.src.subscribed !== false;
    const key = () => `qm:${p.src.id}`;
    const isBusy = () => isBusyKey(key());
    return (
      <DiscoverSourceCard
        title={p.src.name}
        badge={p.src.divider}
        summary={p.src.description?.trim() || undefined}
        icon={dividerIcon(p.src.divider)}
        monogramTone="accent"
        subscribed={isSub}
        busy={isBusy}
        subTestID={`discover-qiaomu-sub-${p.src.id}`}
        onPreview={() =>
          previewTarget.set({
            kind: "qiaomu",
            sourceId: p.src.id,
            title: p.src.name,
            divider: p.src.divider,
            siteUrl: p.src.siteUrl,
            description: p.src.description,
          })
        }
        onSubscribe={() => {
          if (isBusy()) return;
          setBusyKey(key(), true);
          void updateQiaomuSourceMeta(p.src.id, { subscribed: !isSub() }).finally(() => {
            setBusyKey(key(), false);
          });
        }}
      />
    );
  }

  function RssRowCard(props: { item: DiscoveryItem; tone?: "auto" | "wechat" }) {
    const done = () => isRssSubscribed(props.item.url);
    const busy = () => isBusyKey(props.item.url);
    const cleaned = cleanTemplateDescription(props.item.description, props.item.subtitle);
    const openPreview = () =>
      previewTarget.set({
        kind: "rss",
        url: props.item.url,
        title: props.item.name,
        subtitle: props.item.subtitle,
        description: props.item.description,
      });

    return (
      <DiscoverSourceCard
        title={props.item.name}
        badge={cleaned.badge}
        summary={cleaned.summary || undefined}
        monogramTone={props.tone ?? "auto"}
        subscribed={done}
        busy={busy}
        onPreview={openPreview}
        onSubscribe={() =>
          void handleQuickSubscribe(props.item.url, "rss", props.item.name, props.item.subtitle)
        }
        onOpenSubscribed={() => {
          const feed = personalFeeds().find((f) => normUrl(f.url) === normUrl(props.item.url));
          if (feed) {
            void selectChannel({
              mode: feed.feedKind === "social" ? "social" : "personal",
              feedId: feed.id,
              label: feed.title,
            });
          }
        }}
      />
    );
  }

  function SocialPersonCard(props: { p: SocialSearchPerson }) {
    const isBili = props.p.platform === "bilibili";
    const done = () => isSocialOrMediaSubscribed(props.p);
    const busy = () => isBusyKey(props.p.inputUrl);
    const badge = () => platformBadgeMeta(props.p.platform);
    const metaText = [props.p.handle, props.p.followers].filter(Boolean).join(" · ");

    return (
      <DiscoverSourceCard
        title={props.p.name}
        badge={badge().label}
        badgePillClass={badge().pillClass}
        badgeTextClass={badge().textClass}
        meta={metaText || undefined}
        summary={props.p.bio || undefined}
        avatar={props.p.avatar}
        avatarRounded="full"
        monogramTone="accent"
        subscribed={done}
        busy={busy}
        onPreview={() =>
          isBili
            ? previewTarget.set({
                kind: "media",
                input: props.p.inputUrl,
                title: props.p.name,
                subtitle: "B 站 UP 主",
                intro: props.p.bio,
                cover: props.p.avatar,
                isVideo: true,
              })
            : previewTarget.set({
                kind: "social",
                input: props.p.inputUrl,
                title: props.p.name,
                platform: props.p.platform,
                handle: props.p.handle,
                avatar: props.p.avatar,
                bio: props.p.bio,
              })
        }
        onSubscribe={() =>
          void handleQuickSubscribe(props.p.inputUrl, isBili ? "media" : "social", props.p.name)
        }
        onOpenSubscribed={() => {
          if (isBili) {
            const sub = mediaShows().find((s) => normUrl(s.feedUrl) === normUrl(props.p.inputUrl));
            if (sub) void selectChannel({ mode: "media", showId: sub.id, label: sub.title });
            return;
          }
          const feed = personalFeeds().find((f) => normUrl(f.url) === normUrl(props.p.inputUrl));
          if (feed) void selectChannel({ mode: "social", feedId: feed.id, label: feed.title });
        }}
      />
    );
  }

  /** SubCast-Style Borderless Square Cover Tile: Artwork first, zero box clutter */
  function MediaCoverTile(props: {
    title: string;
    subtitle: string;
    intro: string;
    cover?: string | null;
    feedUrl: string;
    isVideo: boolean;
    hasDeep?: boolean;
  }) {
    const done = () => isMediaSubscribed(props.feedUrl);
    const busy = () => isBusyKey(props.feedUrl);
    const openPreview = () =>
      previewTarget.set({
        kind: "media",
        input: props.feedUrl,
        title: props.title,
        subtitle: props.subtitle,
        intro: props.intro,
        cover: props.cover,
        isVideo: props.isVideo,
        hasDeep: props.hasDeep,
      });

    return (
      <View class="flex-1 flex-col gap-2 min-w-0">
        <View
          class="relative w-full rounded-xl overflow-hidden border border-border bg-muted"
          style={{ height: 176 }}
        >
          <View
            onPress={openPreview}
            role="button"
            style={{ cursor: "pointer" }}
            class="w-full h-full items-center justify-center active:opacity-85"
          >
            <If
              when={props.cover}
              else={
                <Ico
                  icon={props.isVideo ? Tv : Headphones}
                  size={30}
                  class="text-muted-foreground"
                />
              }
            >
              {(img) => (
                <Image
                  src={img()}
                  class="w-full h-full object-cover"
                  style={{ width: "100%", height: 176 }}
                />
              )}
            </If>
          </View>

          <If when={props.hasDeep || props.isVideo}>
            <View
              class="absolute top-2 left-2 rounded-md px-1.5 py-0.5"
              style={{
                backgroundColor: props.hasDeep
                  ? "rgba(233, 111, 26, 0.9)"
                  : "rgba(24, 23, 21, 0.72)",
              }}
            >
              <Text class="text-[10px] font-medium text-white">
                {props.hasDeep ? "精读" : "视频"}
              </Text>
            </View>
          </If>

          <If
            when={done()}
            else={
              <View
                onPress={() => {
                  if (busy()) return;
                  void handleQuickSubscribe(props.feedUrl, "media", props.title);
                }}
                role="button"
                accessibilityState={{ disabled: busy() }}
                style={{ backgroundColor: "rgba(24, 23, 21, 0.84)", cursor: busy() ? "not-allowed" : "pointer" }}
                class="absolute bottom-2 right-2 w-7 h-7 rounded-full items-center justify-center hover:opacity-90 active:opacity-75"
              >
                <If when={busy()} else={<Ico icon={Plus} size={14} class="text-white" />}>
                  <SipSpinner size={12} color="#FFFFFF" trackColor="rgba(255,255,255,0.28)" />
                </If>
              </View>
            }
          >
            <View
              onPress={() => {
                const sub = mediaShows().find((s) => normUrl(s.feedUrl) === normUrl(props.feedUrl));
                if (sub) void selectChannel({ mode: "media", showId: sub.id, label: sub.title });
              }}
              role="button"
              style={{ backgroundColor: "rgba(16, 130, 88, 0.92)", cursor: "pointer" }}
              class="absolute bottom-2 right-2 w-7 h-7 rounded-full items-center justify-center hover:opacity-90 active:opacity-75"
            >
              <Ico icon={Check} size={13} class="text-white" />
            </View>
          </If>
        </View>

        <View
          onPress={openPreview}
          role="button"
          style={{ cursor: "pointer" }}
          class="flex-col gap-0.5 px-0.5 active:opacity-75"
        >
          <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
            {busy() ? `${props.title}（订阅中…）` : props.title}
          </Text>
          <If when={props.subtitle}>
            <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">{props.subtitle}</Text>
          </If>
          <If when={props.intro}>
            <Text class="line-clamp-2 text-[12px] leading-[17.5px] text-muted-foreground pt-0.5">
              {props.intro}
            </Text>
          </If>
        </View>
      </View>
    );
  }

  /** Clean Horizontal Row for Live Media Search Results */
  function MediaSearchRow(props: { r: MediaSearchResult }) {
    const done = () => isMediaSubscribed(props.r.feedUrl);
    const busy = () => isBusyKey(props.r.feedUrl);
    const openPreview = () =>
      previewTarget.set({
        kind: "media",
        input: props.r.feedUrl,
        title: props.r.title,
        subtitle: props.r.author,
        intro: props.r.intro,
        cover: props.r.cover,
        isVideo: props.r.isVideo,
        hasDeep: props.r.hasDeep,
      });

    return (
      <View class="flex-row items-center justify-between gap-3.5 rounded-xl border border-border bg-card px-3.5 py-2.5 hover:bg-accent">
        <View
          onPress={openPreview}
          role="button"
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-3 flex-1 min-w-0 overflow-hidden active:opacity-75"
        >
          <If
            when={props.r.cover}
            else={
              <View class="w-11 h-11 rounded-lg bg-muted items-center justify-center border border-border">
                <Ico
                  icon={props.r.isVideo ? Tv : Headphones}
                  size={17}
                  class="text-muted-foreground"
                />
              </View>
            }
          >
            {(img) => (
              <Image
                src={img()}
                class="rounded-lg border border-border/60 bg-muted object-cover"
                style={{ width: 44, height: 44, flexShrink: 0 }}
              />
            )}
          </If>

          <View class="flex-1 min-w-0 flex-col gap-0.5 overflow-hidden">
            <View class="flex-row items-center gap-1.5 min-w-0">
              <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground shrink">
                {props.r.title}
              </Text>
              <View class="rounded-md bg-muted px-1.5 py-0.5" style={{ flexShrink: 0 }}>
                <Text class="text-[10px] text-muted-foreground">
                  {props.r.source === "ted"
                    ? "TED · 英中字幕"
                    : props.r.source === "bilibili"
                      ? "B 站"
                      : props.r.isVideo
                        ? "视频"
                        : "播客"}
                </Text>
              </View>
            </View>
            <Text class="line-clamp-1 text-[12px] text-muted-foreground">
              {props.r.episodes
                ? `${props.r.author || "播客"} · ${props.r.episodes} 期`
                : props.r.author ||
                  (props.r.source === "ted"
                    ? "TED 演讲"
                    : props.r.source === "bilibili"
                      ? "B 站 UP 主"
                      : props.r.isVideo
                        ? "YouTube 频道"
                        : "播客")}
            </Text>
          </View>
        </View>

        <View style={{ flexShrink: 0 }}>
          <If
            when={done()}
            else={
              <SipButton
                size="xs"
                variant="primary"
                icon={Plus}
                minWidth={60}
                label="订阅"
                loadingLabel="订阅中…"
                loading={busy}
                onPress={() => void handleQuickSubscribe(props.r.feedUrl, "media", props.r.title)}
              />
            }
          >
            <SipButton
              size="xs"
              variant="success"
              icon={Check}
              minWidth={66}
              label="已订阅"
              onPress={() => {
                const sub = mediaShows().find((s) => normUrl(s.feedUrl) === normUrl(props.r.feedUrl));
                if (sub) void selectChannel({ mode: "media", showId: sub.id, label: sub.title });
              }}
            />
          </If>
        </View>
      </View>
    );
  }

  // == 每个栏目和当前检索保留各自的位置。预览返回后等列表提交布局。 ==
  const offsets = new Map<string,number>();
  if (saved) offsets.set("results", saved.scrollY);
  let scroll:ScrollRef|null=null;
  let frame:number|undefined;
  let surface="";
  let inTransition=false;
  function reveal(key:string) {
    if (frame!==undefined) cancelAnimationFrame(frame);
    surface=key;
    inTransition=true;
    frame=requestAnimationFrame(()=>{
      frame=undefined;
      scroll?.scrollTo({y:offsets.get(surface) ?? 0,animated:false});
      inTransition=false;
    });
  }
  function surfaceKey() {
    return trimmedQuery() && !isPastedLink() ? "results" : activeTab();
  }
  effect(()=>{
    const key=surfaceKey();
    if (previewTarget()) return;
    if (key!==surface) reveal(key);
  });
  cleanup(()=>{ if(frame!==undefined)cancelAnimationFrame(frame); });
  function changeQuery(raw:string) {
    offsets.delete("results");
    handleSearchInputChange(raw);
    if (surfaceKey()==="results") reveal("results");
  }

  return (
    <If
      when={previewTarget()}
      else={
        <View testID="discover-view" class="flex-1 bg-background overflow-hidden">
          <DiscoverHeader
            tab={activeTab} select={next=>{
              if (searchScope() === "pinterest") selectScope("all");
              if (next===activeTab()) { offsets.delete(next); reveal(next); }
              activeTab.set(next);
            }} blogs={blogTotal} query={query}
            scope={searchScope} setScope={handleSelectScope} config={socialConfig}
            change={changeQuery} composing={raw=>{ resetSearch(); query.set(raw); }}
            submit={()=>void runUnifiedSearch(query())} searching={searching}
            preview={handleLinkPreview} subscribe={()=>void handleLinkDirectSubscribe()} subscribing={linkBusy}
            register={value=>{ finder=value;props.register(value); }}/>
          <If when={searchingPinterest()}>
            <PinterestSearch query={pinterestQuery} gallery={() => changeQuery("")}
              preview={url => { changeQuery(""); selectScope("pinterest", url); }} />
          </If>
          <If when={!searchingPinterest()}>
          <Scroll testID="discover-scroll" smoothWheel class="flex-1" contentClass="px-6 pt-5 pb-16 items-center"
            ref={ref=>{scroll=ref;reveal(surfaceKey());}}
            onScroll={e=>{ if (!inTransition && !previewTarget()) offsets.set(surface,Math.max(0,e.offset.y)); }}>
            <View class="w-full flex-col gap-6" style={{ maxWidth: 1040 }}>
              {/* ── LIVE SEARCH RESULTS ────────────────────────────────────────── */}
              <If when={trimmedQuery() !== "" && !isPastedLink()}>
                <View testID="discover-search-results" class="flex-col gap-5">
                  <If when={searchFailure()}>
                    <DiscoverNoticeBar message={searchFailure} actionLabel="重试" actionTestID="discover-search-retry"
                      onAction={() => void runUnifiedSearch(query())} />
                  </If>
                  <If
                    when={
                      searchScope() !== "all" &&
                      !isContentOnlyScope(searchScope()) &&
                      scopeSupportsContent(searchScope(), eiConfigured())
                    }
                  >
                    <DiscoverSearchModeToggle
                      mode={resultMode}
                      onChangeMode={(m) => {
                        resultMode.set(m);
                        if (m === "content") void fetchContentLazily();
                      }}
                      accountCount={() =>
                        mediaSearchResults().length +
                        socialSearchResults().length +
                        rssSearchResults().length
                      }
                      contentCount={() => contentSearchResults().length}
                      platformLabel={() => platformBadgeMeta(searchScope()).label}
                      contentLabel={() =>
                        searchScope() === "xiaohongshu" ? "笔记 / 内容" : "帖子 / 内容"
                      }
                    />
                  </If>

                  <If
                    when={
                      searchScope() !== "all" &&
                      scopeSupportsContent(searchScope(), eiConfigured()) &&
                      (isContentOnlyScope(searchScope()) || resultMode() === "content")
                    }
                    else={
                      <View class="flex-col gap-6">
                        <If
                          when={
                            searchScope() === "all" ||
                            searchScope() === "youtube" ||
                            searchScope() === "bilibili" ||
                            searchScope() === "ted"
                          }
                        >
                          <View class="flex-col gap-2.5">
                            <View class="flex-row items-center justify-between">
                              <Text class="text-[14px] font-semibold text-foreground">
                                {searching()
                                  ? `正在搜索「${trimmedQuery()}」…`
                                  : searchScope() === "bilibili"
                                    ? `B 站 UP 主（${mediaSearchResults().length}）`
                                    : searchScope() === "youtube"
                                      ? `YouTube 频道（${mediaSearchResults().length}）`
                                      : searchScope() === "ted"
                                        ? `TED 演讲（${mediaSearchResults().length}）`
                                        : `视频与播客（${mediaSearchResults().length}）`}
                              </Text>
                              <If when={mediaSearchWarning()}>
                                <Text class="text-[11.5px] text-rose-600 dark:text-rose-400">
                                  {mediaSearchWarning()}
                                </Text>
                              </If>
                            </View>
                            <If
                              when={mediaSearchResults().length > 0}
                              else={
                                <If when={!searching() && !searchFailure() && !mediaSearchWarning()}>
                                  <Text testID="discover-media-empty" class="text-[12.5px] text-muted-foreground py-2">
                                    未找到匹配的播客或视频频道，可以换个关键词，或切换至「帖子 / 内容」检索单条视频。
                                  </Text>
                                </If>
                              }
                            >
                              <View class="flex-col gap-2">
                                <Each of={mediaSearchResults()}>
                                  {(r) => <MediaSearchRow r={r()} />}
                                </Each>
                              </View>
                            </If>
                          </View>
                        </If>

                        <If when={searchScope() === "all" && matchingQiaomuSources().length > 0}>
                          <View class="flex-col gap-2.5">
                            <DiscoverSectionHeader title={`乔木精选栏目（${matchingQiaomuSources().length}）`} />
                            <View class="flex-col gap-2.5">
                              <Each of={chunkRows(matchingQiaomuSources(), 2)}>
                                {(row) => (
                                  <View class="flex-row gap-3">
                                    <Each of={row()}>{(src) => <QiaomuSourceCard src={src()} />}</Each>
                                    <If when={row().length < 2}>
                                      <View class="flex-1" />
                                    </If>
                                  </View>
                                )}
                              </Each>
                            </View>
                          </View>
                        </If>

                        <If
                          when={
                            sipSettings().showSocial !== false &&
                            (socialSearchResults().length > 0 ||
                              (searchScope() !== "all" &&
                                searchScope() !== "youtube" &&
                                searchScope() !== "bilibili" &&
                                searchScope() !== "ted" &&
                                searchScope() !== "wechat" &&
                                searchScope() !== "blogs"))
                          }
                        >
                          <View class="flex-col gap-2.5">
                            <DiscoverSectionHeader
                              title={
                                searching()
                                  ? searchScope() === "all"
                                    ? `社交创作者与圈子（${socialSearchResults().length}）`
                                    : `正在检索「${platformBadgeMeta(searchScope()).label}」…`
                                  : searchScope() === "all"
                                    ? `社交创作者与圈子（${socialSearchResults().length}）`
                                    : `${platformBadgeMeta(searchScope()).label} 账号与社区（${socialSearchResults().length}）`
                              }
                            />
                            <If
                              when={socialSearchResults().length > 0}
                              else={
                                <If when={!searching() && !searchFailure()}>
                                  <View class="rounded-xl border border-border bg-card px-5 py-6 items-center">
                                    <Text class="text-[12.5px] text-muted-foreground">
                                      {`未在「${platformBadgeMeta(searchScope()).label}」找到匹配账号，可尝试换个关键词或直接粘贴主页链接`}
                                    </Text>
                                  </View>
                                </If>
                              }
                            >
                              <View class="flex-col gap-2.5">
                                <Each of={chunkRows(socialSearchResults(), 2)}>
                                  {(row) => (
                                    <View class="flex-row gap-3">
                                      <Each of={row()}>{(p) => <SocialPersonCard p={p()} />}</Each>
                                      <If when={row().length < 2}>
                                        <View class="flex-1" />
                                      </If>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            </If>
                          </View>
                        </If>

                        <If
                          when={
                            rssSearchResults().length > 0 ||
                            searchScope() === "wechat" ||
                            searchScope() === "blogs"
                          }
                        >
                          <View class="flex-col gap-2.5">
                            <DiscoverSectionHeader
                              title={
                                searching() && !rssSearchResults().length
                                  ? `正在搜索「${trimmedQuery()}」…`
                                  : searchScope() === "wechat"
                                  ? `微信公众号（${rssSearchResults().length}）`
                                  : searchScope() === "blogs"
                                    ? `独立博客（${rssSearchResults().length}）`
                                    : `RSS 与独立博客（${rssSearchResults().length}）`
                              }
                            />
                            <If
                              when={rssSearchResults().length > 0}
                              else={
                                <If when={!searching() && !searchFailure()}>
                                  <View class="rounded-xl border border-border bg-card px-5 py-6 items-center">
                                    <Text class="text-[12.5px] text-muted-foreground">
                                      未找到匹配的订阅源，试试更短的关键词或直接粘贴链接
                                    </Text>
                                  </View>
                                </If>
                              }
                            >
                              <View class="flex-col gap-2.5">
                                <Each of={chunkRows(rssSearchResults(), 2)}>
                                  {(row) => (
                                    <View class="flex-row gap-3">
                                      <Each of={row()}>
                                        {(item) => (
                                          <RssRowCard
                                            item={item()}
                                            tone={searchScope() === "wechat" ? "wechat" : "auto"}
                                          />
                                        )}
                                      </Each>
                                      <If when={row().length < 2}>
                                        <View class="flex-1" />
                                      </If>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            </If>
                          </View>
                        </If>
                      </View>
                    }
                  >
                    <DiscoverContentResults
                      items={contentSearchResults}
                      loading={contentSearchLoading}
                      notice={contentSearchNotice}
                      failed={() => Boolean(searchFailure())}
                      query={trimmedQuery}
                      onOpenContent={handleOpenContentItem}
                      onSubscribeAuthor={handleSubscribeContentAuthor}
                      onOpenSettings={() => openSettingsPage("social", "everyinfra")}
                    />
                  </If>
                </View>
              </If>

              {/* ── TAB: 发现图书 ──────────────────────────────────────────────── */}
              <If when={(trimmedQuery() === "" || isPastedLink()) && activeTab() === "books"}>
                <DiscoverBooksPanel />
              </If>

              {/* ── TAB 1: 精选推荐 ────────────────────────────────────────────── */}
              <If when={(trimmedQuery() === "" || isPastedLink()) && activeTab() === "overview"}>
                <View class="flex-col gap-8">
                  {/* 单行一键导入关注提示条 */}
                  <If when={sipSettings().showSocial !== false}>
                    <ConnectedPlatformsStrip
                      socialConfig={socialConfig}
                      youtubeSignedIn={() => Boolean(youtubeSignedIn())}
                      bilibiliSignedIn={() => Boolean(bilibiliAuth()?.signedIn)}
                      tedSignedIn={() => Boolean(tedAuth()?.signedIn)}
                      onImportFollows={(plat) => {
                        if (plat === "jike") jikeFollowsOpen.set(true);
                        else if (plat === "weibo") weiboFollowsOpen.set(true);
                        else if (plat === "zhihu") zhihuFollowsOpen.set(true);
                        else if (plat === "ted") {
                          videoHubPreferredPlatform.set("ted");
                          activeTab.set("media");
                          videoHubImportTrigger.set({
                            platform: "ted",
                            seq: ++videoHubImportSeq,
                          });
                        }
                      }}
                      onOpenSettings={() => openSettingsPage("social")}
                    />
                  </If>

                  <DiscoverTedOverview
                    overview={tedOverview}
                    onBrowse={() => {
                      videoHubPreferredPlatform.set("ted");
                      activeTab.set("media");
                    }}
                    onPreview={(input, title) => previewTarget.set({ kind: "media", input, title, isVideo: true })}
                  />

                  {/* 乔木精选 · 栏目 (4 Equal Editorial Shelves) */}
                  <View class="flex-col gap-3">
                    <DiscoverSectionHeader
                      title="乔木精选 · 栏目"
                      actionLabel="查看全部 →"
                      onAction={() => activeTab.set("qiaomu")}
                    />

                    <View class="flex-row gap-3">
                      <Each
                        of={[
                          { div: "微信公众号", desc: "AI 产品实测与长文" },
                          { div: "播客", desc: "中英文访谈精华" },
                          { div: "Newsletter", desc: "海外作者周刊" },
                          { div: "博客与资讯", desc: "一线技术博客" },
                        ]}
                      >
                        {(col) => {
                          const totalCount = () =>
                            qiaomuSources().filter((s) => s.divider === col().div).length;
                          const subCount = () =>
                            qiaomuSources().filter(
                              (s) => s.divider === col().div && s.subscribed !== false,
                            ).length;
                          return (
                            <View
                              testID={`discover-qiaomu-col-${col().div}`}
                              onPress={() => {
                                qiaomuDivider.set(col().div);
                                qiaomuLocalQuery.set("");
                                activeTab.set("qiaomu");
                              }}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="flex-1 min-w-0 rounded-xl border border-border bg-card p-3.5 flex-col gap-2.5 hover:bg-accent active:opacity-80"
                            >
                              <View class="flex-row items-center justify-between gap-2">
                                <View
                                  class="items-center justify-center rounded-lg bg-sip-dot/10"
                                  style={{ width: 28, height: 28 }}
                                >
                                  <Ico icon={dividerIcon(col().div)} size={14} class={SIP_ACCENT.text} />
                                </View>
                                <Text class="text-[11px] text-muted-foreground">
                                  {totalCount() > 0 ? `已订 ${subCount()}/${totalCount()}` : "目录"}
                                </Text>
                              </View>
                              <View class="flex-col gap-0.5">
                                <Text class="line-clamp-1 text-[14px] font-semibold text-foreground">
                                  {col().div}
                                </Text>
                                <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                                  {col().desc}
                                </Text>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </View>

                  {/* 主题订阅包（Starter Packs） */}
                  <If when={sipSettings().showSocial !== false && starterPacks().length > 0}>
                    <DiscoverStarterPacks
                      packs={starterPacks}
                      socialConfig={socialConfig}
                      isItemSubscribed={isSocialOrMediaSubscribed}
                      onSubscribeOne={(it) =>
                        handleQuickSubscribe(
                          it.inputUrl,
                          starterItemKind(it.platform),
                          it.name,
                        )
                      }
                      onSubscribePack={handleSubscribeStarterPack}
                      onOpenSettings={() => openSettingsPage("social")}
                      onPreviewItem={(it) => {
                        const k = starterItemKind(it.platform);
                        if (k === "media") {
                          previewTarget.set({
                            kind: "media",
                            input: it.inputUrl,
                            title: it.name,
                            subtitle: platformBadgeMeta(it.platform).label,
                            intro: it.bio,
                            cover: it.avatar,
                            isVideo: it.platform === "bilibili" || it.platform === "youtube",
                          });
                        } else if (k === "rss") {
                          previewTarget.set({
                            kind: "rss",
                            url: it.inputUrl,
                            title: it.name,
                            subtitle: "独立博客",
                            description: it.bio,
                          });
                        } else {
                          previewTarget.set({
                            kind: "social",
                            input: it.inputUrl,
                            title: it.name,
                            platform: it.platform,
                            handle: it.handle,
                            avatar: it.avatar,
                            bio: it.bio,
                          });
                        }
                      }}
                    />
                  </If>

                  {/* 视频与播客精选 (4-Column Artwork Grid) */}
                  <View class="flex-col gap-3.5">
                    <DiscoverSectionHeader
                      title="视频与播客精选"
                      actionLabel={mediaPicks().length ? `全部 ${mediaPicks().length} 档 →` : t("discover.catalogAllMedia")}
                      onAction={() => activeTab.set("media")}
                    />

                    <View class="flex-col gap-5">
                      <DirectoryState id="discover-overview-media" name={t("discover.tabMedia")} loading={media.loading()}
                        failed={media.failed()} empty={!mediaPicks().length} retry={media.retry}/>
                      <Each of={chunkRows(mediaPicks().slice(0, 8), 4)}>
                        {(row) => (
                          <View class="flex-row gap-4">
                            <Each of={row()}>
                              {(p) => (
                                <MediaCoverTile
                                  title={p().name}
                                  subtitle={p().subtitle}
                                  intro={p().description}
                                  cover={p().cover}
                                  feedUrl={p().url}
                                  isVideo={p().isVideo}
                                  hasDeep={p().hasDeep}
                                />
                              )}
                            </Each>
                            <If when={row().length < 4}>
                              <Each of={Array.from({ length: 4 - row().length }, (_, i) => i)}>
                                {() => <View class="flex-1" />}
                              </Each>
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>

                  {/* X 高被引创作者（Readwise 热藏榜） */}
                  <If when={sipSettings().showSocial !== false && readwiseOverview().length > 0}>
                    <View class="flex-col gap-3">
                      <DiscoverSectionHeader
                        title="X 高被引创作者（Readwise 热藏榜）"
                        subtitle="来自 Readwise 全球读者高频收藏与引用的 X 长推 / 单推榜单"
                        actionTestID="discover-open-readwise-btn"
                        actionAccent
                        actionLabel={`浏览完整榜单${readwiseCatalogTotal() > 0 ? ` (${readwiseCatalogTotal()})` : ""} →`}
                        onAction={() => {
                          socialPlatform.set("readwise_x");
                          activeTab.set("social");
                          void loadReadwiseLeaderboard(readwiseMode(), socialBrowseQuery(), readwiseLimit());
                        }}
                      />

                      <View class="flex-col gap-2.5">
                        <Each of={chunkRows(readwiseOverview(), 2)}>
                          {(row) => (
                            <View class="flex-row gap-3">
                              <Each of={row()}>{(p) => <SocialPersonCard p={p()} />}</Each>
                              <If when={row().length < 2}>
                                <View class="flex-1" />
                              </If>
                            </View>
                          )}
                        </Each>
                      </View>
                    </View>
                  </If>

                  {/* 中文精选博客 */}
                  <View class="flex-col gap-3">
                    <DiscoverSectionHeader
                      title="中文精选博客"
                      actionLabel={blogTotal() ? `全部 ${blogTotal()} 博客 →` : t("discover.catalogAllBlogs")}
                      onAction={() => activeTab.set("blogs")}
                    />

                    <View class="flex-col gap-2.5">
                      <DirectoryState id="discover-overview-featured" name={t("discover.tabBlogs")} loading={featured.loading()}
                        failed={featured.failed()} empty={!featuredRss().length} retry={featured.retry}/>
                      <Each of={chunkRows(featuredRss().slice(0, 6), 2)}>
                        {(row) => (
                          <View class="flex-row gap-3">
                            <Each of={row()}>{(item) => <RssRowCard item={item()} />}</Each>
                            <If when={row().length < 2}>
                              <View class="flex-1" />
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>

                  {/* Quiet Footer Utilities (Local Media / OPML) */}
                  <If when={activeTasks().find((t) => t.id === localJob() && !t.done)}>
                    {(task) => <TranscriptionProgress task={task} />}
                  </If>
                  <View class="pt-4 border-t border-border flex-col gap-3">
                    <View class="flex-row flex-wrap items-center gap-2">
                      <SipButton
                        size="xs"
                        variant={localFileOpen() ? "secondary" : "ghost"}
                        icon={FileAudio}
                        label="导入本地音视频"
                        onPress={() => {
                          localFileOpen.update((v) => !v);
                          opmlOpen.set(false);
                        }}
                      />
                      <SipButton
                        size="xs"
                        variant={opmlOpen() ? "secondary" : "ghost"}
                        icon={Upload}
                        label="批量导入或导出 OPML"
                        onPress={() => {
                          opmlOpen.update((v) => !v);
                          localFileOpen.set(false);
                        }}
                      />
                    </View>

                    <If when={localFileOpen()}>
                      <View class="rounded-xl border border-border bg-sidebar p-3 flex-row items-center gap-2">
                        <SipButton
                          size="sm"
                          variant="primary"
                          icon={FolderOpen}
                          label="选择文件…"
                          onPress={() => void importLocalMediaViaPicker("managed")}
                        />
                        <View class="flex-1 rounded-lg border border-border bg-card px-3 py-1.5">
                          <Input
                            value={localFilePath()}
                            placeholder="或粘贴本地音视频文件路径…"
                            onChange={(e) => localFilePath.set(e.value)}
                            onSubmit={() => void handleStartLocalFile()}
                            class="w-full text-[12.5px] text-foreground"
                          />
                        </View>
                        <SipButton
                          size="sm"
                          variant="secondary"
                          label="导入并生成字幕"
                          loadingLabel="启动中…"
                          loading={localBusy}
                          disabled={() => !localFilePath().trim()}
                          onPress={() => void handleStartLocalFile()}
                        />
                      </View>
                    </If>

                    <If when={opmlOpen()}>
                      <View class="rounded-xl border border-border bg-sidebar p-3 flex-col gap-2">
                        <View class="flex-row items-center justify-between gap-2">
                          <Text class="text-[12px] text-muted-foreground">
                            选择 OPML 文件或粘贴备份 XML 批量导入
                          </Text>
                          <View class="flex-row items-center gap-1.5">
                            <SipButton
                              size="xs"
                              variant="primary"
                              icon={FolderOpen}
                              label="选择 OPML 文件…"
                              loading={opmlBusy}
                              onPress={async () => {
                                const picked = await Picker.pickFiles({
                                  multiple: false,
                                  maxSize: 10 * 1024 * 1024,
                                  filters: [{ name: "OPML 订阅文件", extensions: ["opml", "xml"] }],
                                }).catch(() => []);
                                const first = picked[0];
                                if (!first || first.status !== "read" || !first.file) return;
                                opmlText.set(await first.file.text());
                                await handleImportOpml();
                              }}
                            />
                            <SipButton
                              size="xs"
                              variant="secondary"
                              icon={Download}
                              label="复制备份"
                              onPress={() => void handleExportOpml()}
                            />
                          </View>
                        </View>
                        <View class="flex-row items-end gap-2">
                          <View class="flex-1 rounded-lg border border-border bg-card px-3 py-1.5">
                            <Input
                              value={opmlText()}
                              multiline
                              style={{ minHeight: 56 }}
                              placeholder="或粘贴 OPML 订阅备份内容…"
                              onChange={(e) => opmlText.set(e.value)}
                              class="w-full text-[12px] text-foreground"
                            />
                          </View>
                          <SipButton
                            size="sm"
                            variant="secondary"
                            label="确认导入"
                            loadingLabel="导入中…"
                            loading={opmlBusy}
                            disabled={() => !opmlText().trim()}
                            onPress={() => void handleImportOpml()}
                          />
                        </View>
                      </View>
                    </If>
                  </View>
                </View>
              </If>

              {/* ── TAB 2: 视频与播客 ──────────────────────────────────────────── */}
              <If when={(trimmedQuery() === "" || isPastedLink()) && activeTab() === "media"}>
                <View testID="discover-media-tab" class="flex-col gap-5">
                  <VideoPlatformHub
                    preferredPlatform={videoHubPreferredPlatform}
                    importTrigger={videoHubImportTrigger}
                    onPreviewChannel={(url, title) =>
                      previewTarget.set({
                        kind: "media",
                        input: url,
                        title,
                        isVideo: true,
                      })
                    }
                  />
                  <View class="flex-col gap-3.5">
                    <View class="flex-row flex-wrap items-center justify-between gap-2">
                      <View class="flex-row flex-wrap items-center gap-1.5">
                        <Each of={[...MEDIA_TOPICS]}>
                          {(topic) => {
                            const on = () => mediaTopic() === topic();
                            return (
                              <View
                                testID={`discover-media-topic-${topic()}`}
                                accessibilityLabel={topic()}
                                accessibilityState={{ selected: on() }}
                                onPress={() => mediaTopic.set(topic())}
                                role="button"
                                style={{ cursor: "pointer" }}
                                class={
                                  on()
                                    ? "rounded-full border border-transparent bg-primary px-3 py-1 items-center justify-center"
                                    : "rounded-full border border-border bg-card px-3 py-1 hover:bg-accent items-center justify-center active:opacity-75"
                                }
                              >
                                <Text
                                  class={
                                    on()
                                      ? "text-[12px] font-medium text-primary-foreground"
                                      : "text-[12px] text-muted-foreground"
                                  }
                                >
                                  {topic()}
                                </Text>
                              </View>
                            );
                          }}
                        </Each>
                      </View>
                      <Text class="text-[11.5px] text-muted-foreground">
                        {filteredMediaPicks().length ? `${filteredMediaPicks().length} 档精选节目` : ""}
                      </Text>
                    </View>

                    <DirectoryState id="discover-picks" name={t("discover.tabMedia")} loading={media.loading()}
                      failed={media.failed()} empty={!filteredMediaPicks().length} retry={media.retry}
                      emptyTitle={t("discover.mediaEmpty")} hint={t("discover.mediaHint")}
                      filtered={mediaTopic()!=="全部"} reset={()=>mediaTopic.set("全部")} search={focusSearch}/>

                    <List
                      viewport="parent"
                      contentClass="gap-5"
                      each={mediaPickRows()}
                      keyExtractor={(row, idx) => row.map((x) => x.id).join("|") || String(idx)}
                      estimatedItemSize={220}
                    >
                      {(row) => (
                        <View class="flex-row gap-4">
                          <Each of={row()}>
                            {(p) => (
                              <MediaCoverTile
                                title={p().name}
                                subtitle={p().subtitle}
                                intro={p().description}
                                cover={p().cover}
                                feedUrl={p().url}
                                isVideo={p().isVideo}
                                hasDeep={p().hasDeep}
                              />
                            )}
                          </Each>
                          <If when={row().length < 4}>
                            <Each of={Array.from({ length: 4 - row().length }, (_, i) => i)}>
                              {() => <View class="flex-1" />}
                            </Each>
                          </If>
                        </View>
                      )}
                    </List>
                  </View>
                </View>
              </If>

              {/* ── TAB 3: 社交动态 ────────────────────────────────────────────── */}
              <If
                when={
                  (trimmedQuery() === "" || isPastedLink()) &&
                  activeTab() === "social" &&
                  sipSettings().showSocial !== false
                }
              >
                <DiscoverSocialTab failed={socialFailed} rankFailed={readwiseFailed} focusSearch={focusSearch}
                  everyinfraConfigured={eiConfigured}
                  pinterestSource={pinterestSource} setPinterestSource={url => pinterestSource.set(url)}
                  socialBrowseQuery={socialBrowseQuery}
                  setSocialBrowseQuery={(q) => socialBrowseQuery.set(q)}
                  socialPlatform={socialPlatform}
                  setSocialPlatform={(p) => {
                    if (p === "pinterest") return handleSelectScope("pinterest");
                    socialPlatform.set(p);
                    if (p === "all" || p === "readwise_x") {
                      searchScope.set(p === "readwise_x" ? "x" : "all");
                    } else {
                      searchScope.set(p as DiscoverSearchScope);
                    }
                  }}
                  morePlatformsOpen={morePlatformsOpen}
                  toggleMorePlatforms={() => morePlatformsOpen.update((v) => !v)}
                  socialBrowseItems={socialBrowseItems}
                  socialBrowseLoading={socialBrowseLoading}
                  xLiveAvailable={xLiveAvailable}
                  jikeLiveAvailable={jikeLiveAvailable}
                  setJikeLiveAvailable={(v) => jikeLiveAvailable.set(v)}
                  jikeAuthExpired={jikeAuthExpired}
                  setJikeAuthExpired={(v) => jikeAuthExpired.set(v)}
                  onOpenJikeFollows={() => jikeFollowsOpen.set(true)}
                  weiboLiveAvailable={weiboLiveAvailable}
                  setWeiboLiveAvailable={(v) => weiboLiveAvailable.set(v)}
                  weiboAuthExpired={weiboAuthExpired}
                  setWeiboAuthExpired={(v) => weiboAuthExpired.set(v)}
                  onOpenWeiboFollows={() => weiboFollowsOpen.set(true)}
                  zhihuLiveAvailable={zhihuLiveAvailable}
                  setZhihuLiveAvailable={(v) => zhihuLiveAvailable.set(v)}
                  zhihuAuthExpired={zhihuAuthExpired}
                  setZhihuAuthExpired={(v) => zhihuAuthExpired.set(v)}
                  onOpenZhihuFollows={() => zhihuFollowsOpen.set(true)}
                  readwiseMode={readwiseMode}
                  setReadwiseMode={(m) => readwiseMode.set(m)}
                  readwiseItems={readwiseItems}
                  readwiseTotal={readwiseTotal}
                  readwiseLimit={readwiseLimit}
                  setReadwiseLimit={(n) => readwiseLimit.set(n)}
                  readwiseLoading={readwiseLoading}
                  onSearchDirectory={(q, plat) => void loadSocialDirectory(q, plat)}
                  onLoadReadwise={(mode, q, limit) => void loadReadwiseLeaderboard(mode, q, limit)}
                  renderPersonCard={(p) => <SocialPersonCard p={p} />}
                />
              </If>

              {/* ── TAB 4: 乔木精选全部栏目 ────────────────────────────────────── */}
              <If when={(trimmedQuery() === "" || isPastedLink()) && activeTab() === "qiaomu"}>
                <View class="flex-col gap-4">
                  <View class="flex-row flex-wrap items-center justify-between gap-2.5">
                    <View class="flex-row flex-wrap items-center gap-1.5">
                      <Each of={[...QIAOMU_DIVIDERS]}>
                        {(div) => {
                          const on = () => qiaomuDivider() === div();
                          const divList = () =>
                            div() === "全部"
                              ? qiaomuSources()
                              : qiaomuSources().filter((s) => s.divider === div());
                          const subLen = () => divList().filter((s) => s.subscribed !== false).length;
                          return (
                            <View
                              onPress={() => qiaomuDivider.set(div())}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class={
                                on()
                                  ? "rounded-full border border-transparent bg-primary px-3 py-1 items-center justify-center"
                                  : "rounded-full border border-border bg-card px-3 py-1 hover:bg-accent items-center justify-center active:opacity-75"
                              }
                            >
                              <Text
                                class={
                                  on()
                                    ? "text-[12px] font-medium text-primary-foreground"
                                    : "text-[12px] text-muted-foreground"
                                }
                              >
                                {divList().length > 0
                                  ? `${div()} (${subLen()}/${divList().length})`
                                  : div()}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                    </View>

                    <View class="flex-row items-center gap-2">
                      <DiscoverFilterInput
                        testID="discover-qiaomu-filter-input"
                        value={qiaomuLocalQuery}
                        onChange={(v) => qiaomuLocalQuery.set(v)}
                        placeholder="筛选名称，例如 36氪、晚点…"
                        width={230}
                      />
                      <If when={qiaomuDivider() !== "全部"}>
                        <SipButton
                          size="sm"
                          variant="secondary"
                          label={`进入「${qiaomuDivider()}」阅读流`}
                          onPress={() =>
                            void selectChannel({
                              mode: "qiaomu",
                              divider: qiaomuDivider(),
                              label: qiaomuDivider(),
                            })
                          }
                        />
                      </If>
                    </View>
                  </View>

                  <DirectoryState id="discover-columns" name={t("nav.featured")} loading={false}
                    failed={false} empty={!filteredQiaomuBrowse().length} retry={focusSearch}
                    emptyTitle={t("discover.filterEmpty")} filtered={!!qiaomuLocalQuery().trim() || qiaomuDivider()!=="全部"}
                    reset={()=>{qiaomuLocalQuery.set("");qiaomuDivider.set("全部");}} search={focusSearch}/>
                  <List
                    viewport="parent"
                    contentClass="gap-2.5"
                    each={qiaomuBrowseRows()}
                    keyExtractor={(row, idx) => row.map((x) => x.id).join("|") || String(idx)}
                    estimatedItemSize={106}
                  >
                    {(row) => (
                      <View class="flex-row gap-3">
                        <Each of={row()}>{(src) => <QiaomuSourceCard src={src()} />}</Each>
                        <If when={row().length < 2}>
                          <View class="flex-1" />
                        </If>
                      </View>
                    )}
                  </List>
                </View>
              </If>

              {/* ── TAB 5: 微信公众号 ──────────────────────────────────────────── */}
              <If when={(trimmedQuery() === "" || isPastedLink()) && activeTab() === "wechat"}>
                <DirectoryState id="discover-public-list" loading={wechat.loading()} name={t("discover.tabWechat")}
                  failed={wechat.failed()} empty={!wechatRss().length} retry={wechat.retry}/>
                <WechatCatalogPanel
                  items={() => wechatRss()}
                  dajialaConfigured={() => wechatDajialaConfigured()}
                  mpConfigured={() => wechatMpConfigured()}
                  renderFreeCard={(item) => <RssRowCard item={item} tone="wechat" />}
                />
              </If>

              {/* ── TAB 6: 独立博客目录 ────────────────────────────────────────── */}
              <If when={(trimmedQuery() === "" || isPastedLink()) && activeTab() === "blogs"}>
                <View testID="discover-blogs-tab" class="flex-col gap-4">
                  <View class="flex-row flex-wrap items-center justify-between gap-2.5">
                    <Text class="text-[12.5px] text-muted-foreground">
                      {blogLoading() && !blogItems().length ? "正在检索独立博客…" : blogFailed() && !blogItems().length ? "独立博客" : blogQuery().trim()
                        ? `匹配到 ${blogMatchTotal()} 个独立博客`
                        : `收录 ${blogTotal() || blogItems().length} 个博客与通讯源，支持搜索和试读`}
                    </Text>
                    <DiscoverFilterInput
                      testID="discover-blogs-filter-input"
                      value={blogQuery}
                      onChange={(v) => {
                        blogSeq++;
                        blogQuery.set(v);
                        blogMatchTotal.set(0);
                        blogFailed.set(false);
                        blogLoading.set(true);
                        blogItems.set([]);
                        if (blogTimer) clearTimeout(blogTimer);
                        blogTimer = setTimeout(() => {
                          void loadBlogs(v);
                        }, 220);
                      }}
                      onSubmit={() => void loadBlogs(blogQuery())}
                      placeholder="筛选独立博客名称、作者或话题…"
                      width={280}
                    />
                  </View>

                  <DirectoryState id="blog-search" name={t("discover.tabBlogs")} loading={!blogItems().length && blogLoading()}
                    failed={!blogItems().length && blogFailed()} empty={!blogItems().length} retry={()=>void loadBlogs(blogQuery())}
                    emptyTitle={t("discover.blogEmpty")} hint={t("discover.blogHint")} filtered={!!blogQuery().trim()}
                    reset={()=>{blogQuery.set("");void loadBlogs("");}} search={focusSearch}/>
                  <If when={blogItems().length>0}>
                    <List
                      viewport="parent"
                      contentClass="gap-2.5"
                      each={blogRows()}
                      keyExtractor={(row, idx) => row.map((x) => x.id).join("|") || String(idx)}
                      estimatedItemSize={94}
                    >
                      {(row) => (
                        <View class="flex-row gap-3">
                          <Each of={row()}>{(item) => <RssRowCard item={item()} />}</Each>
                          <If when={row().length < 2}>
                            <View class="flex-1" />
                          </If>
                        </View>
                      )}
                    </List>
                  </If>

                  <If when={blogItems().length > 0 && blogItems().length < blogMatchTotal()}>
                    <View class="items-center pt-1">
                      <SipButton
                        testID="discover-blogs-load-more"
                        size="sm"
                        variant="secondary"
                        loading={blogLoading}
                        label={() => `${blogFailed() ? "加载失败，重试" : "加载更多博客"}（已显示 ${blogItems().length} / ${blogMatchTotal()}）`}
                        onPress={() => void loadBlogs(blogQuery(), blogItems().length)}
                      />
                    </View>
                  </If>
                </View>
              </If>

              {/* ── TAB 7: 已订阅管理 ──────────────────────────────────────────── */}
              <If when={(trimmedQuery() === "" || isPastedLink()) && activeTab() === "manage"}>
                <DiscoverManageTab browse={() => activeTab.set("overview")} />
              </If>
            </View>
          </Scroll>
          </If>

          <JikeFollowsDialog
            open={jikeFollowsOpen}
            onClose={() => jikeFollowsOpen.set(false)}
            onPreview={(p) => {
              jikeFollowsOpen.set(false);
              previewTarget.set({
                kind: "social",
                input: p.inputUrl,
                title: p.name,
                platform: p.platform,
                handle: p.handle,
                avatar: p.avatar,
                bio: p.bio,
              });
            }}
            onImported={() => {
              void loadSocialDirectory(socialBrowseQuery(), socialPlatform());
            }}
          />
          <ZhihuFollowsDialog
            open={zhihuFollowsOpen}
            onClose={() => zhihuFollowsOpen.set(false)}
            onPreview={(p) => {
              zhihuFollowsOpen.set(false);
              previewTarget.set({
                kind: "social",
                input: p.inputUrl,
                title: p.name,
                platform: p.platform,
                handle: p.handle,
                avatar: p.avatar,
                bio: p.bio,
              });
            }}
            onImported={() => {
              void loadSocialDirectory(socialBrowseQuery(), socialPlatform());
            }}
          />
          <WeiboFollowsDialog
            open={weiboFollowsOpen}
            onClose={() => weiboFollowsOpen.set(false)}
            onPreview={(p) => {
              weiboFollowsOpen.set(false);
              previewTarget.set({
                kind: "social",
                input: p.inputUrl,
                title: p.name,
                platform: p.platform,
                handle: p.handle,
                avatar: p.avatar,
                bio: p.bio,
              });
            }}
            onImported={() => {
              void loadSocialDirectory(socialBrowseQuery(), socialPlatform());
            }}
          />
        </View>
      }
    >
      {(target) => (
        <PreviewDrawer
          target={target}
          backLabel={() =>
            surfaceKey() === "results" ? t("command.back") : activeTab() === "social" && socialPlatform() === "readwise_x"
              ? "返回 Readwise 热藏榜"
              : activeTab() === "social"
                ? "返回动态与社交"
                : activeTab() === "media"
                  ? "返回视频与播客"
                  : activeTab() === "qiaomu"
                    ? "返回乔木精选"
                    : activeTab() === "wechat"
                      ? "返回公众号"
                      : activeTab() === "blogs"
                        ? "返回精选博客"
                        : activeTab() === "books"
                          ? "返回发现好书"
                          : "返回探索发现"
          }
          onOpenContent={() => {
            if (previewSession()) {
              pendingDiscoverReturn.set(discoverReturn());
            }
          }}
          onBack={() => previewTarget.set(null)}
        />
      )}
    </If>
  );
}
