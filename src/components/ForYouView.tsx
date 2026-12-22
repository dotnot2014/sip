/**
 * [INPUT]: recommendation 按内容类型和编号串行写入反馈。briefingSession 提供期次、进度和偏移。SIP_ACCENT 提供品牌橙。depends on nsh primitives (List), Menu from "nsh/desktop", sipApi, appStore, bookStore, tokens, format, Icons, SipButton, SipArt
 * [OUTPUT]: 打开成功才上报行为。仅原批次收到保存回执后变更卡片。正文成功打开后再更新简报进度。exports ForYouView unified cross-media recommendation studio (RSS + Video/Podcast + Ebooks) with local privacy-first scoring transparency, explainable reason pills, media-type filters, and More-Like / Not-Interested feedback loop
 * [POS]: Full-width smart editorial feed mounted in SipShell when activeChannel().mode === "recommend"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT } from "../utils/tokens";
import { Clipboard, computed, effect, Image, List, openUrl, signal, Text, View } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { createBriefingSession } from "../store/briefingSession";
import { sipApi } from "../api/client";
import {
  activeArticle,
  activeChannel,
  activeForYouReadingTarget,
  clearReaderReturnStack,
  escapeDismissTick,
  notify,
  openRecommendationDetail,
  openDiscoverPage,
  sidebarVisible,
} from "../store/appStore";
import { recommendationKey, recordRecommendationOpen, savePreference, savingPreference } from "../store/recommendation";
import { activeBookDetail, openBookReader } from "../store/bookStore";
import { getAiMemoryMarkdown, openAiMemoryModal } from "../store/aiMemory";
import type {
  DiscoverPreviewTarget,
  RecommendFeedPayload,
  RecommendedItem,
} from "../types";
import { formatDuration, formatRelativeTime } from "../utils/format";
import { t } from "../utils/i18n";
import { SIP_LAYOUT } from "../utils/tokens";
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  EyeOff,
  Feather,
  Heart,
  Ico,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Rss,
  Shuffle,
  Sun,
  Tv,
} from "./Icons";
import { ArticleReader } from "./ArticleReader";
import { DailyBriefingPanel, type BriefingOpenTarget } from "./DailyBriefingPanel";
import { PreviewDrawer } from "./PreviewDrawer";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { SipTooltip } from "./SipTooltip";

type KindFilter = "all" | "article" | "media" | "book";
type StudioTab = "briefing" | "feed";

export function ForYouView() {
  const studioTab = signal<StudioTab>("briefing");
  const session = createBriefingSession();
  const { issue: briefing, loading: briefingLoading, load: loadBriefing } = session;
  const readingTarget = activeForYouReadingTarget;
  const kindFilter = signal<KindFilter>("all");
  const loading = signal(false);
  const data = signal<RecommendFeedPayload | null>(null);
  const feedFailed = signal(false);
  const dismissedIds = signal<Record<string, boolean>>({});
  const likedIds = signal<Record<string, boolean>>({});
  const hiddenFeedCovers = signal<Record<string, boolean>>({});
  const previewTarget = signal<DiscoverPreviewTarget | null>(null);
  let lastForYouEsc = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick !== lastForYouEsc) {
      lastForYouEsc = tick;
      if (previewTarget()) {
        previewTarget.set(null);
      } else if (readingTarget()) {
        readingTarget.set(null);
        clearReaderReturnStack();
      }
    }
  });
  const batchSeed = signal(0);
  const seenIdsByKind: Record<KindFilter, Set<string>> = {
    all: new Set(),
    article: new Set(),
    media: new Set(),
    book: new Set(),
  };

  let loadSeq = 0;
  async function loadFeed(isNextBatch = false) {
    if (isNextBatch && loading()) return;
    feedFailed.set(false);
    const seq = ++loadSeq;
    loading.set(true);
    const kf = kindFilter();
    if (!isNextBatch) data.set(null);
    const seen = seenIdsByKind[kf];
    try {
      if (isNextBatch) {
        for (const it of data()?.items ?? []) {
          seen.add(it.id);
        }
        batchSeed.update((n) => n + 1);
      }
      const excludeIds = isNextBatch ? Array.from(seen) : [];
      const res = await sipApi.getRecommendFeed({
        limit: 18,
        kind: kf,
        excludeIds,
        seed: batchSeed(),
      });
      if (seq !== loadSeq) return;
      if (res.cycled) {
        seen.clear();
        for (const it of res.items) seen.add(it.id);
      }
      if (isNextBatch) dismissedIds.set({});
      data.set(res);
      if (isNextBatch) {
        notify(res.cycled ? "已看完一轮，为你重新推荐" : "已为你换一批推荐");
      }
    } catch (e) {
      if (seq === loadSeq) {
        feedFailed.set(true);
        notify(`加载推荐失败：${String(e)}`, "error");
      }
    } finally {
      if (seq === loadSeq) {
        loading.set(false);
      }
    }
  }

  let lastMode = "";
  let lastTab: StudioTab = "briefing";
  let lastFilter: KindFilter = "all";
  effect(() => {
    const mode = activeChannel().mode;
    const tab = studioTab();
    const kf = kindFilter();
    if (mode === "recommend") {
      if (tab === "briefing") {
        if (mode !== lastMode || tab !== lastTab || !briefing()) {
          lastMode = mode;
          lastTab = tab;
          void loadBriefing(false);
        }
      } else if (mode !== lastMode || tab !== lastTab || kf !== lastFilter) {
        lastMode = mode;
        lastTab = tab;
        lastFilter = kf;
        void loadFeed(false);
      }
    } else {
      lastMode = mode;
      readingTarget.set(null);
    }
  });

  const readingNavList = computed(() => {
    const target = readingTarget();
    if (!target) return [];
    const fixed = session.readingOrder();
    return fixed.some(item=>item.id===target.id && item.kind===target.kind) ? fixed : session.order(target);
  });

  const readingNavIndex = computed(() => {
    const target = readingTarget();
    if (!target) return -1;
    return readingNavList().findIndex((it) => it.id === target.id);
  });

  const canAdvance = () => readingNavIndex() >= 0 && readingNavIndex() < readingNavList().length - 1;
  async function openBriefingTargetInPlace(target: BriefingOpenTarget) {
    const initial = briefing();
    session.keepIssue();
    if (!readingTarget()) session.readingOrder.set(session.order(target));
    readingTarget.set(target);
    if (!await openRecommendationDetail(target.id, "briefing")) return;
    const latest = briefing();
    if (!initial || !latest || latest.date !== initial.date || readingTarget()?.id !== target.id) return;
    const article = activeArticle();
    if (!article || article.id !== target.id || readingTarget()?.kind !== target.kind) return;
    recordRecommendationOpen({ kind:"article", id:article.id, sourceId:article.sourceId,
      title:article.title || target.title, summary:article.summary });
    if (target.kind === "hot") return;
    const items = target.kind === "deep" ? latest.deepReads : latest.briefs;
    const item = items.find(d => d.id === target.id);
    if (item && !item.isRead) void session.mark([item],true);
  }

  function stepBriefingReader(delta: -1 | 1) {
    const list = readingNavList();
    const idx = readingNavIndex();
    if (idx<0) return;
    const next = list[idx + delta];
    if (next) {
      void openBriefingTargetInPlace(next);
    }
  }

  const visibleItems = computed(() => {
    const items = data()?.items ?? [];
    const dis = dismissedIds();
    return items.filter((it) => !dis[recommendationKey(it)]);
  });

  async function openItem(it: RecommendedItem) {
    if (it.isExternal && it.actionKind === "preview_rss" && it.actionUrl) {
      previewTarget.set({
        kind: "rss",
        url: it.actionUrl,
        title: it.title,
        subtitle: it.sourceName,
        description: it.summary,
      });
      return;
    }
    if (it.isExternal && it.actionKind === "preview_media" && it.actionUrl) {
      previewTarget.set({
        kind: "media",
        input: it.actionUrl,
        title: it.title,
        subtitle: it.sourceName,
        intro: it.summary,
        cover: it.cover ?? undefined,
      });
      return;
    }
    if (it.isExternal && it.actionKind === "discover_book") {
      openDiscoverPage("books");
      return;
    }

    if (it.kind === "book") {
      const prior = activeBookDetail();
      await openBookReader(it.id);
      const current = activeBookDetail();
      const channel = activeChannel();
      if (channel.mode !== "book-reader" || channel.bookId !== it.id ||
          current === prior || current?.book.id !== it.id) return;
    } else if (!await openRecommendationDetail(it.id, it.kind)) return;
    recordRecommendationOpen(it);
  }

  async function submitPreference(item: RecommendedItem, more: boolean) {
    const flags = more ? likedIds : dismissedIds;
    const key = recommendationKey(item);
    const batch = data();
    if (flags()[key] || !batch?.items.includes(item)) return;
    const result = await savePreference(item, more ? "more_like" : "not_interested");
    if (result === "failed") notify(t("briefing.savedMuteError"), "error");
    if (result !== "saved" || data() !== batch || studioTab() !== "feed" ||
        activeChannel().mode !== "recommend") return;
    flags.update(m => ({...m, [key]:true}));
    notify(more ? "已记住你的偏好，将推荐更多类似内容" : "已隐藏，后续将减少类似内容");
  }
  const markMoreLike = (item: RecommendedItem) => submitPreference(item,true);
  const markNotInterested = (item: RecommendedItem) => submitPreference(item,false);

  function openCardContextMenu(it: RecommendedItem, pos: { x: number; y: number }) {
    const items: MenuItem[] = [
      {
        label: "打开阅读 / 精听",
        symbol: "book.open",
        onSelect: () => void openItem(it),
      },
    ];
    if (it.actionUrl) {
      const targetUrl = it.actionUrl;
      items.push(
        { type: "separator" },
        {
          label: "在浏览器打开原文",
          symbol: "safari",
          onSelect: () => void openUrl(targetUrl),
        },
        {
          label: "复制链接",
          symbol: "link",
          onSelect: () => {
            void Clipboard.write({ text: targetUrl });
            notify("已复制链接");
          },
        }
      );
    }
    items.push(
      { type: "separator" },
      {
        label: "显示更多类似内容",
        symbol: "hand.thumbsup",
        onSelect: () => void markMoreLike(it),
      },
      { type: "separator" },
      {
        label: "不感兴趣（隐藏此条）",
        symbol: "eye.slash",
        onSelect: () => void markNotInterested(it),
      }
    );
    void Menu.popup(items, pos);
  }

  function kindBadge(kind: RecommendedItem["kind"]) {
    if (kind === "book") return { label: "电子书", icon: BookOpen, tone: "#8C5E3C" };
    if (kind === "media") return { label: "视听", icon: Tv, tone: "#2B6CB0" };
    return { label: "文章", icon: Rss, tone: SIP_ACCENT.mark };
  }

  return (
    <If
      when={!previewTarget()}
      else={
        <PreviewDrawer
          target={() => previewTarget()!}
          onBack={() => previewTarget.set(null)}
        />
      }
    >
      <If
        when={!readingTarget()}
        else={
          <View testID="briefing-inline-reader" class="flex-1 bg-background flex-col overflow-hidden">
            <View
              desktop={{ windowDrag: true }}
              class="flex-row items-center justify-between px-4 border-b border-border bg-background"
              style={{
                height: SIP_LAYOUT.TOP_BAR_H,
                paddingLeft: sidebarVisible() ? 16 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
              }}
            >
              <View class="flex-row items-center gap-2 min-w-0 flex-1">
                <View
                  onPress={() => sidebarVisible.update((v) => !v)}
                  role="button"
                  accessibilityLabel={sidebarVisible() ? "收起边栏" : "展开边栏"}
                  tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起边栏" : "展开边栏")} />}
                  style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
                  class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
                >
                  <Ico
                    icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                    size={15}
                    class="text-muted-foreground"
                  />
                </View>

                <View
                  testID="briefing-reader-back-btn"
                  onPress={() => {
                    readingTarget.set(null);
                    clearReaderReturnStack();
                  }}
                  role="button"
                  accessibilityLabel="返回今日细品"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1.5 rounded-lg px-2.5 py-1.5 hover:bg-secondary active:opacity-75"
                >
                  <Ico icon={ArrowLeft} size={14} class="text-foreground" />
                  <Text class="text-[13px] font-medium text-foreground">返回今日细品</Text>
                </View>

                <Text class="text-[12px] text-border">|</Text>

                <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                  <View class="rounded-md bg-secondary px-2 py-0.5">
                    <Text class="text-[11px] font-medium text-secondary-foreground">
                      {readingNavIndex()<0 ? readingTarget()?.badge : readingTarget()?.kind === "deep"
                        ? `必精读 ${readingNavIndex() + 1} / ${readingNavList().length}`
                        : readingTarget()?.kind === "hot"
                          ? `24 小时热点 ${readingNavIndex() + 1} / ${readingNavList().length}`
                          : `速览 ${readingNavIndex() + 1} / ${readingNavList().length}`}
                    </Text>
                  </View>
                </View>
              </View>

              <View class="flex-row items-center gap-1.5">
                <View
                  testID="briefing-previous-article" accessibilityState={{disabled:readingNavIndex()<=0}}
                  onPress={() => stepBriefingReader(-1)}
                  role="button"
                  accessibilityLabel="上一篇"
                  style={{ cursor: readingNavIndex() > 0 ? "pointer" : "default" }}
                  class={
                    readingNavIndex() > 0
                      ? "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 hover:bg-secondary active:opacity-75"
                      : "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 opacity-40"
                  }
                >
                  <Ico icon={ChevronLeft} size={13} class="text-foreground" />
                  <Text class="text-[11.5px] text-foreground">上一篇</Text>
                </View>
                <View
                  testID="briefing-next-article" accessibilityState={{disabled:!canAdvance()}}
                  onPress={() => stepBriefingReader(1)}
                  role="button"
                  accessibilityLabel="下一篇"
                  style={{ cursor: canAdvance() ? "pointer" : "default" }}
                  class={
                    canAdvance()
                      ? "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 hover:bg-secondary active:opacity-75"
                      : "flex-row items-center gap-1 rounded-lg border border-border px-2.5 py-1 opacity-40"
                  }
                >
                  <Text class="text-[11.5px] text-foreground">下一篇</Text>
                  <Ico icon={ChevronRight} size={13} class="text-foreground" />
                </View>
              </View>
            </View>

            <View class="flex-1 min-h-0">
              <ArticleReader hideSidebarToggle />
            </View>
          </View>
        }
      >
      <View testID="for-you-view" class="flex-1 bg-background flex-col overflow-hidden">
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center justify-between px-6 border-b border-border bg-background"
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: sidebarVisible() ? 24 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
        }}
      >
        <View class="flex-row items-center gap-2.5">
          <View
            onPress={() => sidebarVisible.update((v) => !v)}
            role="button"
            accessibilityLabel={sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
            tooltip={<SipTooltip label={() => (sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar"))} />}
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
              size={15}
              class="text-muted-foreground"
            />
          </View>
          <Ico icon={Sun} size={15} class={SIP_ACCENT.icon} />
          <Text class="text-[14.5px] font-semibold text-foreground">
            {t("foryou.title")}
          </Text>
          <View class="flex-row items-center rounded-lg bg-secondary border border-border p-0.5 ml-1">
            <View
              onPress={() => studioTab.set("briefing")}
              role="button"
              accessibilityLabel={t("foryou.dailyBriefing")}
              style={{ cursor: "pointer" }}
              class={
                studioTab() === "briefing"
                  ? "rounded-md bg-card px-2.5 py-0.5"
                  : "rounded-md px-2.5 py-0.5 hover:bg-muted/60 active:opacity-75"
              }
            >
              <Text
                class={
                  studioTab() === "briefing"
                    ? "text-[11.5px] font-medium text-foreground"
                    : "text-[11.5px] text-muted-foreground"
                }
              >
                {t("foryou.dailyBriefing")}
              </Text>
            </View>
            <View
              onPress={() => studioTab.set("feed")}
              role="button"
              accessibilityLabel={t("foryou.moreRecommendations")}
              style={{ cursor: "pointer" }}
              class={
                studioTab() === "feed"
                  ? "rounded-md bg-card px-2.5 py-0.5"
                  : "rounded-md px-2.5 py-0.5 hover:bg-muted/60 active:opacity-75"
              }
            >
              <Text
                class={
                  studioTab() === "feed"
                    ? "text-[11.5px] font-medium text-foreground"
                    : "text-[11.5px] text-muted-foreground"
                }
              >
                {t("foryou.moreRecommendations")}
              </Text>
            </View>
          </View>
        </View>

        <View class="flex-row items-center gap-2">
          <SipButton
            testID="for-you-memory-btn"
            label={() => (getAiMemoryMarkdown() ? t("foryou.readingMemoryEnabled") : t("foryou.readingMemory"))}
            size="sm"
            icon={Feather}
            variant="ghost"
            tooltip={() => t("foryou.readingMemoryTooltip")}
            onPress={() => openAiMemoryModal()}
          />
          <If
            when={studioTab() === "briefing"}
            else={
              <SipButton
                label={() => t("foryou.shuffleBatch")}
                loadingLabel={t("foryou.computing")}
                size="sm"
                loading={() => loading()}
                icon={RefreshCw}
                variant="secondary"
                onPress={() => {
                  void loadFeed(true);
                }}
              />
            }
          >
            <SipButton
              testID="daily-briefing-refresh-btn"
              label={() => t(session.isArchive() ? "briefing.today" : "foryou.regenerate")}
              loadingLabel={t("foryou.regenerating")}
              size="sm"
              loading={() => briefingLoading()}
              icon={RefreshCw}
              variant="secondary"
              tooltip={() => t(session.isArchive() ? "briefing.today" : "foryou.regenerateTooltip")}
              onPress={() => void loadBriefing(!session.isArchive(), null)}
            />
          </If>
        </View>
      </View>

      <If
        when={studioTab() === "feed"}
        else={
          <DailyBriefingPanel
            session={session}
            onOpenArticleInPlace={(t) => void openBriefingTargetInPlace(t)}
          />
        }
      >
      <List
        class="flex-1"
        smoothWheel
        contentStyle={{ paddingHorizontal: 28, paddingVertical: 22, gap: 12 }}
        each={visibleItems()}
        keyExtractor={(item) => item.id}
        estimatedItemSize={156}
        header={
          <View class="flex-row items-center justify-between flex-wrap gap-3" style={{ paddingBottom: 6 }}>
            <View class="flex-row items-center gap-1.5">
              {(
                [
                  ["all", "全部精选"],
                  ["article", "文章"],
                  ["media", "视频与播客"],
                  ["book", "电子书"],
                ] as const
              ).map(([id, label]) => (
                <View
                  onPress={() => kindFilter.set(id)}
                  role="button"
                  accessibilityLabel={label}
                  style={{ cursor: "pointer" }}
                  class={
                    kindFilter() === id
                      ? "rounded-lg bg-primary px-3 py-1.5"
                      : "rounded-lg bg-secondary hover:bg-muted px-3 py-1.5 active:opacity-75"
                  }
                >
                  <Text
                    class={
                      kindFilter() === id
                        ? "text-[12px] font-medium text-primary-foreground"
                        : "text-[12px] text-muted-foreground"
                    }
                  >
                    {label}
                  </Text>
                </View>
              ))}
            </View>

            <If when={Boolean(data())}>
              <Text class="text-[11.5px] text-muted-foreground">
                {data()!.signalCount > 0 ? `基于 ${data()!.signalCount} 条本地阅读偏好` : "本地偏好推荐"}
              </Text>
            </If>
          </View>
        }
        empty={
          <>
            <If when={loading() && visibleItems().length === 0}>
              <View class="py-16 items-center justify-center gap-3">
                <SipSpinner size={22} />
                <Text class="text-[12.5px] text-muted-foreground">正在挑选推荐内容…</Text>
              </View>
            </If>
            <If when={!loading() && visibleItems().length === 0}>
              <SipEmptyState
                kind="compass"
                title={feedFailed() ? "推荐暂时无法加载" : t("foryou.emptyTitle")}
                hint={feedFailed() ? "请检查网络后重试" : t("foryou.emptyHint")}
                primaryAction={{testID:"feed-retry",label:t("briefing.retry"),onPress:()=>void loadFeed(false)}}
                secondaryAction={{testID:"feed-discover",label:t("nav.discover"),onPress:()=>openDiscoverPage()}}
              />
            </If>
          </>
        }
      >
        {(item) => {
          const badge = () => kindBadge(item().kind);
          const isLiked = () => Boolean(likedIds()[recommendationKey(item())]);
          const pending = () => savingPreference(item());
          return (
            <View class="w-full" style={{ maxWidth: 920 }}>
                <View
                  onContextMenu={(e) => openCardContextMenu(item(), e.pagePosition)}
                  class="rounded-2xl border border-border bg-card hover:bg-accent/40 p-4 flex-row gap-4 items-start"
                >
                  <View class="flex-1 min-w-0 gap-2">
                    <View
                      onPress={() => void openItem(item())}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="gap-2 active:opacity-75"
                    >
                      <View class="flex-row items-center flex-wrap gap-2">
                        <View class="flex-row items-center gap-1 rounded-md bg-muted px-2 py-0.5">
                          <Ico icon={badge().icon} size={11} class="text-muted-foreground" />
                          <Text class="text-[10.5px] font-medium text-muted-foreground">
                            {badge().label}
                          </Text>
                        </View>

                        <View
                          class={
                            item().serendipity
                              ? "flex-row items-center gap-1 rounded-md bg-[#EEF4F0] dark:bg-[#1B2A22] px-2 py-0.5"
                              : "flex-row items-center gap-1 rounded-md bg-sip-dot/10 px-2 py-0.5"
                          }
                        >
                          <If when={item().isExternal}>
                            <Ico icon={Compass} size={10} class="text-[#3C6E52] dark:text-[#7EC49A]" />
                          </If>
                          <If when={!item().isExternal && item().serendipity}>
                            <Ico icon={Shuffle} size={10} class="text-[#3C6E52] dark:text-[#7EC49A]" />
                          </If>
                          <Text
                            class={
                              item().serendipity
                                ? "text-[10.5px] font-medium text-[#3C6E52] dark:text-[#7EC49A]"
                                : "text-[10.5px] font-medium text-sip-accent"
                            }
                          >
                            {item().reasonTag}
                          </Text>
                        </View>

                        <Text class="text-[11px] text-muted-foreground line-clamp-1">
                          {item().sourceName}
                          {item().publishedTs > 0 ? ` · ${formatRelativeTime(item().publishedTs)}` : ""}
                          {item().durationSec ? ` · ${formatDuration(item().durationSec!)}` : ""}
                        </Text>
                      </View>

                      <View class="gap-0.5">
                        <Text class="line-clamp-2 text-[15px] font-semibold leading-[22px] text-foreground">
                          {item().titleZh || item().title}
                        </Text>
                        <If when={Boolean(item().titleZh && item().titleZh !== item().title)}>
                          <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                            {item().title}
                          </Text>
                        </If>
                      </View>

                      <If when={Boolean(item().summary)}>
                        <Text class="line-clamp-2 text-[12.5px] leading-[19px] text-muted-foreground">
                          {item().summary}
                        </Text>
                      </If>
                    </View>

                    <View class="flex-row items-center justify-between pt-1">
                      <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                        <Ico icon={Clock} size={11} class="text-muted-foreground" />
                        <Text class="line-clamp-1 text-[11px] text-muted-foreground">
                          {item().reasonDetail}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-1">
                        <View
                          testID={`feed-more-${item().id}`} accessibilityState={{disabled:isLiked() || pending(),selected:isLiked()}}
                          onPress={() => void markMoreLike(item())}
                          role="button"
                          accessibilityLabel={isLiked() ? "已偏好此类内容" : "显示更多类似内容"}
                          style={{ cursor: "pointer" }}
                          class={
                            isLiked()
                              ? "flex-row items-center gap-1 rounded-md bg-sip-dot/10 px-2 py-1"
                              : "flex-row items-center gap-1 rounded-md hover:bg-accent px-2 py-1 active:opacity-75"
                          }
                        >
                          <Ico
                            icon={Heart}
                            size={11}
                            class={isLiked() ? SIP_ACCENT.text : "text-muted-foreground"}
                          />
                          <Text
                            class={
                              isLiked()
                                ? "text-[11px] font-medium text-sip-accent"
                                : "text-[11px] text-muted-foreground"
                            }
                          >
                            {isLiked() ? "已偏好" : "更多类似"}
                          </Text>
                        </View>
                        <View
                          testID={`feed-hide-${item().id}`} accessibilityState={{disabled:pending()}} onPress={() => void markNotInterested(item())}
                          role="button"
                          accessibilityLabel="不感兴趣"
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center gap-1 rounded-md hover:bg-accent px-2 py-1 active:opacity-75"
                        >
                          <Ico icon={EyeOff} size={11} class="text-muted-foreground" />
                          <Text class="text-[11px] text-muted-foreground">不感兴趣</Text>
                        </View>
                      </View>
                    </View>
                  </View>

                  <If when={Boolean(item().cover && item().cover!.startsWith("http") && !hiddenFeedCovers()[item().cover!])}>
                    <View
                      onPress={() => void openItem(item())}
                      role="button"
                      style={{ width: 96, height: 72, flexShrink: 0, cursor: "pointer" }}
                      class="rounded-xl overflow-hidden border border-border bg-muted active:opacity-75"
                    >
                      <Image
                        src={item().cover!}
                        onError={() =>
                          hiddenFeedCovers.update((prev) => ({ ...prev, [item().cover!]: true }))
                        }
                        style={{ width: 96, height: 72 }}
                        class="object-cover"
                      />
                    </View>
                  </If>
                </View>
            </View>
          );
        }}
      </List>
      </If>
    </View>
      </If>
    </If>
  );
}
