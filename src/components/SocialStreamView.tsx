/**
 * [INPUT]: depends on nsh primitives (computed, effect, Image, List, openUrl, signal, Text, View), Input from "nsh/base", sipApi, appStore, bilingual, socialMeta (incl. formatDisplaySocialHandle, extractArticleSocialPlainText), AdaptiveMediaGrid, SocialVideoPlayer, Icons, format, fonts, SipArt, SipButton, SipPixelFriend, SipTooltip
 * [OUTPUT]: exports SocialStreamView centered 640pt warm paper card stream for X, Weibo, Bluesky, 即刻, 知乎, and Reddit micro-posts with automatic bilingual translation, on-demand Weibo longtext/quote hydration, inline video playback, multi-link cards, unified fullscreen lightbox gallery (including quoted images), quote/poster bridge, and deep-read handoff
 * [POS]: Full-width calm social stream workspace inside SipShell when activeChannel().mode === "social"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, computed, effect, Image, List, openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu } from "nsh/desktop";
import { sipButtonTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { sipApi } from "../api/client";
import {
  activeChannel,
  applyHydratedArticle,
  articles,
  feedbackStreamArticle,
  loadCurrentStream,
  loadOlderArticles,
  moreArticles,
  muteSourceForRecommendation,
  notify,
  openArticle,
  openDiscoverPage,
  openImageLightbox,
  openPosterForQuote,
  openSettingsPage,
  pagingArticles,
  requestDeleteArticle,
  retranslateTitles,
  saveHighlight,
  selectChannel,
  sidebarVisible,
  sipSettings,
  socialFeeds,
  streamError,
  streamFilter,
  streamLoading,
  toggleArticleBookmark,
  toggleArticleRead,
  translatedTitles,
  tryPromptSocialLogin,
  updateSipTypography,
} from "../store/appStore";
import type { BilingualDisplayMode, RssArticle, SocialPostMeta } from "../types";
import { resolveFontFamily } from "../utils/fonts";
import { formatRelativeTime } from "../utils/format";
import { bilingualToggleTick, isNonChineseText } from "../utils/bilingual";
import {
  extractArticleSocialPlainText,
  extractSocialPlainText,
  formatDisplaySocialHandle,
  parseSocialMeta,
  PLATFORM_ORDER,
  platformBadgeMeta,
  resolveSocialMediaUrl,
  stripLegacyQuotedTail,
} from "../utils/socialMeta";
import { SocialAvatar } from "./SocialAvatar";
import { PlatformIcon } from "./PlatformIcon";
import { isMacPlatform } from "./SipTooltip";
import { buildArticleContextMenu } from "../utils/articleContextMenu";
import { startEpubSelectMode } from "../store/epubBasket";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import {
  Bookmark,
  BookOpen,
  Check,
  Columns2,
  ExternalLink,
  Highlighter,
  Ico,
  ImageIcon,
  Languages,
  Link2,
  MessageCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Settings,
  X,
} from "./Icons";
import { SipListSkeleton, SipSpinner, SipWorkingDot } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { SipTooltip } from "./SipTooltip";
import { SocialVideoPlayer } from "./SocialVideoPlayer";
import { AdaptiveMediaGrid } from "./AdaptiveMediaGrid";

function resolveMetaOrFallback(art: RssArticle): SocialPostMeta {
  const img = art.image ? resolveSocialMediaUrl(art.image, "image") : "";
  return (
    parseSocialMeta(art.socialMetaJson) ?? {
      platform: "web",
      author: art.sourceName,
      handle: "",
      avatar: null,
      images: img ? [img] : [],
      video: art.videoUrl
        ? { url: resolveSocialMediaUrl(art.videoUrl, "video"), poster: img || null }
        : null,
      quoted: null,
      linkCard: null,
      links: [],
      repostBy: null,
      likes: 0,
      reposts: 0,
      replies: 0,
      isRepost: false,
    }
  );
}

export function SocialStreamView() {
  const platformFilter = signal<string>("all");
  const localQuery = signal("");
  const refreshing = signal(false);
  const translatingId = signal<string | null>(null);
  const translatedMap = signal<Record<string, string>>({});
  const expandedBodyIds = signal<Record<string, boolean>>({});
  const expandedQuoteIds = signal<Record<string, boolean>>({});
  const hydratingIds = signal<Record<string, boolean>>({});

  async function hydrateStreamWeibo(art: RssArticle, expandQuoteOnly = false, retried = false) {
    if (hydratingIds()[art.id]) return;
    hydratingIds.update((m) => ({ ...m, [art.id]: true }));
    try {
      const res = await sipApi.hydrateWeiboArticle(art.id);
      applyHydratedArticle(res.article);
      if (expandQuoteOnly) {
        expandedQuoteIds.update((m) => ({ ...m, [art.id]: true }));
      } else {
        expandedBodyIds.update((m) => ({ ...m, [art.id]: true }));
      }
      if (res.expanded) notify("已展开完整微博");
    } catch (e) {
      const msg = String(e).replace(/^Error:\s*/i, "");
      if (
        await tryPromptSocialLogin(e, {
          url: art.link || "https://weibo.com/",
          label: art.sourceName || "微博长文",
          retried,
          onRetry: () => hydrateStreamWeibo(art, expandQuoteOnly, true),
        })
      ) {
        return;
      }
      notify(`展开微博长文失败：${msg}`, "error");
    } finally {
      hydratingIds.update((m) => ({ ...m, [art.id]: false }));
    }
  }

  const activeFeed = computed(() => {
    const ch = activeChannel();
    if (ch.mode === "social" && ch.feedId) {
      return socialFeeds().find((f) => f.id === ch.feedId) ?? null;
    }
    return null;
  });

  const subscribedPlatforms = computed(() => {
    const present = new Set<string>();
    for (const f of socialFeeds()) {
      if (f.platform) present.add(f.platform.toLowerCase());
    }
    return PLATFORM_ORDER.filter((p) => present.has(p));
  });

  const activeChannelPlatform = computed(() => {
    const ch = activeChannel();
    return ch.mode === "social" && !ch.feedId ? ch.platform : undefined;
  });

  const filteredPosts = computed(() => {
    const pf = activeChannelPlatform() || platformFilter();
    const originalOnly = Boolean(sipSettings().socialOriginalOnly);
    const q = localQuery().trim().toLowerCase();
    const f = streamFilter();
    return articles().filter((art) => {
      if (f === "bookmarked" && !art.isBookmarked) return false;
      if (f === "unread" && art.isRead) return false;
      const meta = resolveMetaOrFallback(art);
      if (pf !== "all" && meta.platform !== pf) return false;
      if (originalOnly && meta.isRepost) return false;
      if (q) {
        const hay = `${art.sourceName} ${meta.handle} ${art.title} ${art.summary} ${art.contentHtml ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  });

  const activeFontFamily = computed(() => resolveFontFamily(sipSettings().fontFamily));
  const streamBilingualMode = signal<BilingualDisplayMode>(
    sipSettings().bilingualDefaultMode ?? (sipSettings().autoBilingual === false ? "orig" : "bilingual")
  );
  const revealedCardIds = signal<Record<string, boolean>>({});
  const savingQuoteId = signal<string | null>(null);
  const savedQuoteIds = signal<Record<string, boolean>>({});
  const autoRequestedIds = new Set<string>();
  let lastBilingualTick = bilingualToggleTick();

  effect(() => {
    const tick = bilingualToggleTick();
    if (tick === lastBilingualTick) return;
    lastBilingualTick = tick;
    const cur = streamBilingualMode();
    const next: BilingualDisplayMode =
      cur === "bilingual" ? "zh" : cur === "zh" ? "orig" : "bilingual";
    streamBilingualMode.set(next);
  });

  effect(() => {
    const mode = streamBilingualMode();
    if (mode === "orig") return;
    const posts = filteredPosts().slice(0, 14);
    const existing = translatedMap();
    const pendingItems: { id: string; text: string; title: string; author: string }[] = [];
    for (const art of posts) {
      if (existing[art.id] || autoRequestedIds.has(art.id)) continue;
      const meta = resolveMetaOrFallback(art);
      const body = extractSocialPlainText(
        stripLegacyQuotedTail(art.contentHtml || art.summary || art.title, Boolean(meta.quoted))
      );
      if (body && isNonChineseText(body)) {
        autoRequestedIds.add(art.id);
        pendingItems.push({ id: art.id, text: body, title: art.title, author: meta.author });
      }
    }
    if (pendingItems.length === 0) return;
    void sipApi
      .translateBilingualParagraphs(pendingItems.map((x) => x.text), {
        title: pendingItems[0]?.title,
        author: pendingItems[0]?.author,
      })
      .then((res) => {
        const trs = res?.translations ?? [];
        const updates: Record<string, string> = {};
        pendingItems.forEach((item, idx) => {
          const zh = trs[idx]?.trim();
          if (zh) updates[item.id] = zh;
          else autoRequestedIds.delete(item.id);
        });
        if (Object.keys(updates).length > 0) {
          translatedMap.update((m) => ({ ...m, ...updates }));
        }
      })
      .catch(() => {
        for (const item of pendingItems) autoRequestedIds.delete(item.id);
      });
  });

  async function handleRefresh() {
    if (refreshing()) return;
    refreshing.set(true);
    autoRequestedIds.clear();
    try {
      await loadCurrentStream(true);
      notify("动态已刷新");
    } catch (e) {
      notify(`刷新失败：${String(e)}`, "error");
    } finally {
      refreshing.set(false);
    }
  }

  async function handleTranslatePost(art: RssArticle) {
    if (translatingId()) return;
    if (translatedMap()[art.id]) {
      translatedMap.update((m) => {
        const next = { ...m };
        delete next[art.id];
        return next;
      });
      return;
    }
    const text = extractSocialPlainText(stripLegacyQuotedTail(art.contentHtml || art.summary || art.title, true));
    if (!text) return;
    translatingId.set(art.id);
    try {
      const res = await sipApi.translateBilingualParagraphs([text], true);
      const zh = res?.translations?.[0]?.trim();
      if (zh) {
        translatedMap.update((m) => ({ ...m, [art.id]: zh }));
      } else {
        notify("未能获取译文，请检查网络或 AI 模型配置", "error");
      }
    } catch (e) {
      notify(`翻译失败：${String(e)}`, "error");
    } finally {
      translatingId.set(null);
    }
  }

  async function handleQuotePost(art: RssArticle, meta: SocialPostMeta) {
    if (savingQuoteId() === art.id) return;
    savingQuoteId.set(art.id);
    try {
      const body = extractSocialPlainText(stripLegacyQuotedTail(art.contentHtml || art.summary || art.title, Boolean(meta.quoted)));
      const zh = translatedMap()[art.id] || "";
      const saved = await saveHighlight({
        sourceKind: "article",
        sourceId: art.id,
        sourceTitle: `${meta.author}（${platformBadgeMeta(meta.platform).label}）`,
        sourceAuthor: meta.handle || meta.author,
        sourceUrl: art.link,
        quoteOrig: body.slice(0, 600),
        quoteZh: zh.slice(0, 600),
      });
      if (saved) {
        savedQuoteIds.update((m) => ({ ...m, [art.id]: true }));
      }
    } finally {
      if (savingQuoteId() === art.id) savingQuoteId.set(null);
    }
  }

  function handlePosterPost(art: RssArticle, meta: SocialPostMeta) {
    const body = extractSocialPlainText(stripLegacyQuotedTail(art.contentHtml || art.summary || art.title, Boolean(meta.quoted)));
    const zh = translatedMap()[art.id] || "";
    openPosterForQuote({
      quoteOrig: body.slice(0, 420),
      quoteZh: zh.slice(0, 420),
      showTitle: `${platformBadgeMeta(meta.platform).label} · ${meta.author}`,
      episodeTitle: meta.handle || formatRelativeTime(art.publishedTs),
      timeLabel: formatRelativeTime(art.publishedTs),
      shareUrl: art.link,
    });
  }

  async function handleOpenInReader(art: RssArticle) {
    await updateSipTypography({ socialViewMode: "split" });
    await openArticle(art.id);
  }

  return (
    <View testID="social-stream-view" class="flex-1 flex-col bg-background overflow-hidden">
      {/* Calm Top Header with macOS Traffic-Light Safe Inset */}
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center justify-between gap-3 pr-6 border-b border-border bg-background/95"
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: sidebarVisible() ? 20 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
        }}
      >
        <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
          <View
            onPress={() => sidebarVisible.update((v) => !v)}
            role="button"
            accessibilityLabel={sidebarVisible() ? "收起左侧栏" : "展开左侧栏"}
            tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起左侧栏" : "展开左侧栏")} shortcut="[" />}
            style={{
              cursor: "pointer",
              height: SIP_LAYOUT.TOOLBAR_BTN_H,
              width: SIP_LAYOUT.TOOLBAR_BTN_H,
              flexShrink: 0,
            }}
            class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
              size={15}
              class="text-muted-foreground"
            />
          </View>
          <Ico icon={MessageCircle} size={15} class={SIP_ACCENT.icon} />
          <Text class="line-clamp-1 text-[14.5px] font-semibold text-foreground">
            {activeChannel().label || "全部动态"}
          </Text>
          <If when={Boolean(formatDisplaySocialHandle(activeFeed()?.handle, activeFeed()?.title))}>
            <Text class="text-[12px] text-muted-foreground">
              {formatDisplaySocialHandle(activeFeed()?.handle, activeFeed()?.title)}
            </Text>
          </If>
          <Text
            class="text-[11.5px] text-muted-foreground"
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {`${filteredPosts().length} 条`}
          </Text>
        </View>

        <View class="flex-row items-center gap-2">
          <View
            testID="social-stream-bilingual-bar"
            class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5"
          >
            <Each
              of={[
                { id: "bilingual" as const, label: "双语" },
                { id: "zh" as const, label: "中文" },
                { id: "orig" as const, label: "原文" },
              ]}
            >
              {(opt) => {
                const active = () => streamBilingualMode() === opt().id;
                const workingHere = () => Boolean(translatingId()) && active() && opt().id !== "orig";
                return (
                  <View
                    onPress={() => streamBilingualMode.set(opt().id)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "flex-row items-center gap-1 rounded-md bg-background px-2 py-1"
                        : "flex-row items-center gap-1 rounded-md px-2 py-1 hover:opacity-85 active:opacity-75"
                    }
                  >
                    <If when={workingHere()}>
                      <SipWorkingDot size={9} />
                    </If>
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-foreground"
                          : "text-[11.5px] text-muted-foreground"
                      }
                    >
                      {opt().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
          <SipButton
            testID="social-view-split-btn"
            label="分栏精读"
            tooltip="切回三栏分栏精读"
            icon={Columns2}
            size="sm"
            variant="secondary"
            onPress={() => void updateSipTypography({ socialViewMode: "split" })}
          />
          <SipButton
            testID="social-refresh-btn"
            label="刷新"
            loadingLabel="刷新中…"
            icon={RefreshCw}
            size="sm"
            variant="secondary"
            loading={refreshing}
            onPress={() => void handleRefresh()}
          />
          <If when={!activeFeed()}>
            <SipButton
              testID="social-add-btn"
              label="找博主"
              tooltip="发现与订阅博主"
              icon={Plus}
              size="sm"
              variant="secondary"
              onPress={() => openDiscoverPage("social")}
            />
          </If>
          <View
            onPress={() => openSettingsPage("social")}
            role="button"
            tooltip={<SipTooltip label="社交平台与账号设置" />}
            style={{ cursor: "pointer" }}
            class="p-1.5 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75"
          >
            <Ico icon={Settings} size={13} class="text-muted-foreground" />
          </View>
        </View>
      </View>

      {/* Filter & Quick Search Strip */}
      <View class="flex-row flex-wrap items-center justify-between gap-2.5 px-6 py-2.5 border-b border-border bg-secondary">
        <View class="flex-row flex-wrap items-center gap-1.5">
          <If when={!activeFeed() && !activeChannelPlatform() && subscribedPlatforms().length >= 2}>
            <View
              onPress={() => platformFilter.set("all")}
              role="button"
              activeStyle={sipPressStyle(false, 0.95)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class={
                platformFilter() === "all"
                  ? "rounded-full border border-transparent bg-primary px-2.5 py-1 items-center justify-center"
                  : "rounded-full border border-border bg-card hover:bg-accent px-2.5 py-1 items-center justify-center"
              }
            >
              <Text
                class={
                  platformFilter() === "all"
                    ? "text-[11.5px] font-medium text-primary-foreground"
                    : "text-[11.5px] text-muted-foreground"
                }
              >
                全部平台
              </Text>
            </View>
            <Each of={subscribedPlatforms()}>
              {(p) => {
                const on = () => platformFilter() === p();
                const badge = () => platformBadgeMeta(p());
                return (
                  <View
                    onPress={() => platformFilter.set(p())}
                    role="button"
                    activeStyle={sipPressStyle(false, 0.95)}
                    style={{ cursor: "pointer", ...sipButtonTransition() }}
                    class={
                      on()
                        ? "rounded-full border border-transparent bg-primary px-2.5 py-1 flex-row items-center justify-center gap-1"
                        : "rounded-full border border-border bg-card hover:bg-accent px-2.5 py-1 flex-row items-center justify-center gap-1"
                    }
                  >
                    <PlatformIcon
                      platform={p()}
                      size={11}
                      variant="glyph"
                      class={on() ? "text-primary-foreground" : "text-muted-foreground"}
                    />
                    <Text
                      class={
                        on()
                          ? "text-[11.5px] font-medium text-primary-foreground"
                          : "text-[11.5px] text-muted-foreground"
                      }
                    >
                      {badge().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </If>

          <View
            onPress={() =>
              void updateSipTypography({
                socialOriginalOnly: !sipSettings().socialOriginalOnly,
              })
            }
            role="button"
            activeStyle={sipPressStyle(false, 0.96)}
            style={{ cursor: "pointer", ...sipButtonTransition() }}
            class={
              sipSettings().socialOriginalOnly
                ? "rounded-md bg-sip-dot/10 px-2.5 py-1"
                : "rounded-md hover:bg-accent px-2.5 py-1"
            }
          >
            <Text
              class={
                sipSettings().socialOriginalOnly
                  ? "text-[11.5px] font-medium text-sip-accent"
                  : "text-[11.5px] text-muted-foreground"
              }
            >
              仅看原创
            </Text>
          </View>
          <Each
            of={[
              { id: "all" as const, label: "全部" },
              { id: "bookmarked" as const, label: "已收藏" },
            ]}
          >
            {(f) => {
              const on = () => streamFilter() === f().id;
              return (
                <View
                  onPress={() => streamFilter.set(f().id)}
                  role="button"
                  activeStyle={sipPressStyle(false, 0.96)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class={
                    on()
                      ? "rounded-md bg-sip-dot/10 px-2.5 py-1"
                      : "rounded-md hover:bg-accent px-2.5 py-1"
                  }
                >
                  <Text
                    class={
                      on()
                        ? "text-[11.5px] font-medium text-sip-accent"
                        : "text-[11.5px] text-muted-foreground"
                    }
                  >
                    {f().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1" style={{ width: 220 }}>
          <Ico icon={Search} size={12} class="text-muted-foreground" />
          <View class="flex-1">
            <Input
              value={localQuery()}
              placeholder="筛选动态关键词…"
              onChange={(e) => localQuery.set(e.value)}
              class="text-[12px] text-foreground"
            />
          </View>
          <If when={localQuery() !== ""}>
            <View
              onPress={() => localQuery.set("")}
              role="button"
              activeStyle={sipIconPressStyle(false)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class="p-0.5 rounded hover:bg-accent"
            >
              <Ico icon={X} size={11} class="text-muted-foreground" />
            </View>
          </If>
        </View>
      </View>

      {/* Centered 640pt Paper-Feel Social Card Stream (Virtualized) */}
      <List
        class="flex-1"
        smoothWheel
        contentClass="px-6 py-7 gap-4"
        each={streamLoading() ? [] : filteredPosts()}
        keyExtractor={(a) => a.id}
        estimatedItemSize={260}
        onLoadMore={() => {
          if (moreArticles() && !pagingArticles()) void loadOlderArticles();
        }}
        header={
          <If when={Boolean(streamError())}>
            <View class="w-full items-center pb-4">
              <View class="w-full" style={{ maxWidth: 640 }}>
                <View class="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/25 px-4 py-3 flex-col gap-2.5">
                  <Text class="text-[12.5px] text-rose-700 dark:text-rose-300">{streamError()}</Text>
                  <View class="flex-row items-center gap-2">
                    <SipButton
                      label="重试"
                      size="xs"
                      variant="secondary"
                      loading={refreshing}
                      onPress={() => void handleRefresh()}
                    />
                    <SipButton
                      label="账号与登录设置"
                      size="xs"
                      variant="ghost"
                      onPress={() => openSettingsPage("social")}
                    />
                  </View>
                </View>
              </View>
            </View>
          </If>
        }
        empty={
          <View class="w-full items-center">
            <View class="w-full" style={{ maxWidth: 640 }}>
              <If when={!streamLoading()} else={<SipListSkeleton rows={5} />}>
                <SipEmptyState
                  kind="read"
                  title={socialFeeds().length === 0 ? "还没有订阅动态" : "当前筛选暂无动态"}
                  hint={
                    socialFeeds().length === 0
                      ? "支持 X、微博、即刻、知乎、Bluesky 等平台"
                      : "换个关键词或重置筛选"
                  }
                >
                  <If
                    when={
                      socialFeeds().length > 0 &&
                      (Boolean(localQuery().trim()) ||
                        platformFilter() !== "all" ||
                        streamFilter() !== "all" ||
                        Boolean(sipSettings().socialOriginalOnly))
                    }
                  >
                    <SipButton
                      label="重置筛选"
                      size="sm"
                      variant="primary"
                      onPress={() => {
                        localQuery.set("");
                        platformFilter.set("all");
                        streamFilter.set("all");
                        if (sipSettings().socialOriginalOnly) {
                          void updateSipTypography({ socialOriginalOnly: false });
                        }
                      }}
                    />
                  </If>
                  <SipButton
                    label="发现博主"
                    icon={Plus}
                    size="sm"
                    variant={socialFeeds().length === 0 ? "primary" : "secondary"}
                    onPress={() => openDiscoverPage("social")}
                  />
                  <If when={socialFeeds().length === 0}>
                    <SipButton
                      label="平台配置"
                      icon={Settings}
                      size="sm"
                      variant="secondary"
                      onPress={() => openSettingsPage("social")}
                    />
                  </If>
                </SipEmptyState>
              </If>
            </View>
          </View>
        }
        footer={
          <If when={!streamLoading() && moreArticles() && filteredPosts().length > 0}>
            <View class="w-full items-center pt-1 pb-4">
              <View
                role="button"
                style={{ cursor: pagingArticles() ? "default" : "pointer" }}
                class="py-2.5 px-4 items-center flex-row justify-center gap-1.5 rounded-lg border border-border/75 bg-card hover:bg-accent active:opacity-75"
                onPress={() => {
                  if (!pagingArticles()) void loadOlderArticles();
                }}
              >
                <If when={pagingArticles()}>
                  <SipSpinner size={12} color={SIP_ACCENT.mark} />
                </If>
                <Text class="text-[12px] text-muted-foreground">
                  {pagingArticles() ? "加载中…" : "加载更多"}
                </Text>
              </View>
            </View>
          </If>
        }
      >
        {(art) => {
          const meta = computed(() => resolveMetaOrFallback(art()));
          const badge = computed(() => platformBadgeMeta(meta().platform));
          const bodyText = computed(() =>
            extractArticleSocialPlainText(art(), Boolean(meta().quoted), true)
          );
          const targetAuthorFeed = computed(() => {
            const f = socialFeeds().find((x) => x.id === art().sourceId);
            if (!f) return null;
            const ch = activeChannel();
            return ch.mode === "social" && ch.feedId === f.id ? null : f;
          });
          const isWeiboTruncated = () =>
            meta().platform === "weibo" && Boolean(meta().truncated);
          const isLongBody = () => bodyText().length > 220 || isWeiboTruncated();
          const isHydrating = () => Boolean(hydratingIds()[art().id]);
          const bodyExpanded = () => Boolean(expandedBodyIds()[art().id]);
          const quoteExpanded = () => Boolean(expandedQuoteIds()[art().id]);
          const zhText = () => translatedMap()[art().id] || "";
          return (
            <View class="w-full items-center">
              <View class="w-full" style={{ maxWidth: 640 }}>
                    <View
                      testID={`social-post-${art().id}`}
                      onContextMenu={(e) => {
                        const a = art();
                        const canRetranslate =
                          !a.titleZh &&
                          Boolean(translatedTitles()[a.id] || /[A-Za-z]{4,}/.test(a.title));
                        const items = buildArticleContextMenu(a, {
                          activeChannelMode: activeChannel().mode,
                          isMac: isMacPlatform(),
                          canRetranslateTitle: canRetranslate,
                          onToggleRead: () => void toggleArticleRead(a),
                          onToggleBookmark: () => void toggleArticleBookmark(a),
                          onOpenExternal: () => {
                            if (a.link) void openUrl(a.link);
                          },
                          onCopyLink: () => {
                            if (!a.link) return;
                            void Clipboard.write({ text: a.link });
                            notify("已复制链接");
                          },
                          onRevealFile: () => {
                            if (a.localPath) void sipApi.revealPath(a.localPath);
                          },
                          onRetranslateTitle: () =>
                            void retranslateTitles([{ id: a.id, text: a.title }]),
                          onStartEpub: () =>
                            startEpubSelectMode({
                              kind: "article",
                              id: a.id,
                              title: a.titleZh || a.title,
                              sourceName: a.sourceName || "动态",
                              publishedTs: a.publishedTs || 0,
                              badge: "文章",
                            }),
                          onMoreLike: () => void feedbackStreamArticle(a, "more_like"),
                          onNotInterested: () =>
                            void feedbackStreamArticle(a, "not_interested"),
                          onMuteSource: () => void muteSourceForRecommendation(a),
                          onOpenXSettings: () => openSettingsPage("x_bookmarks"),
                          onDelete: () => requestDeleteArticle(a),
                        });
                        void Menu.popup(items, e.pagePosition);
                      }}
                      class="rounded-2xl border border-border bg-card p-5 flex-col gap-3.5"
                    >
                      {/* Post Author Header */}
                      <View class="flex-row items-center justify-between gap-3">
                        <View
                          onPress={() => {
                            const f = targetAuthorFeed();
                            if (f) void selectChannel({ mode: "social", feedId: f.id, label: f.title });
                          }}
                          role={targetAuthorFeed() ? "button" : undefined}
                          style={{ cursor: targetAuthorFeed() ? "pointer" : "default" }}
                          class={`flex-row items-center gap-2.5 flex-1 min-w-0 ${
                            targetAuthorFeed() ? "hover:opacity-90 active:opacity-75" : ""
                          }`}
                        >
                          <SocialAvatar
                            avatar={meta().avatar}
                            author={meta().author}
                            platform={meta().platform}
                            size={36}
                            ringBgClass="border-card"
                          />
                          <View class="flex-1 min-w-0">
                            <View class="flex-row items-center gap-1.5">
                              <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                                {meta().author}
                              </Text>
                              <View class={`rounded-md px-1.5 py-0.5 ${badge().pillClass}`}>
                                <Text class={`text-[10px] font-medium ${badge().textClass}`}>
                                  {badge().label}
                                </Text>
                              </View>
                            </View>
                            {(() => {
                              const displayHandle = formatDisplaySocialHandle(
                                meta().handle,
                                meta().author,
                              );
                              return (
                                <View class="flex-row items-center gap-1.5">
                                  <If when={displayHandle !== ""}>
                                    <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                                      {displayHandle}
                                    </Text>
                                  </If>
                                  <If when={art().publishedTs > 0}>
                                    <Text class="text-[11px] text-muted-foreground">
                                      {displayHandle
                                        ? `· ${formatRelativeTime(art().publishedTs)}`
                                        : formatRelativeTime(art().publishedTs)}
                                    </Text>
                                  </If>
                                </View>
                              );
                            })()}
                          </View>
                        </View>
                      </View>

                      {/* Main Micro-Post Copy & Bilingual Translation (respects mode, order & style) */}
                      {(() => {
                        const mode = () => streamBilingualMode();
                        const order = () => sipSettings().bilingualOrder ?? "orig-first";
                        const style = () => sipSettings().bilingualStyle ?? "subtle";
                        const hasZh = () => zhText() !== "";
                        const showOrig = () => mode() !== "zh" || !hasZh();
                        const showZh = () => mode() !== "orig" && hasZh();
                        const revealed = () => Boolean(revealedCardIds()[art().id]);

                        const origNode = (
                          <View class="gap-1.5" style={mode() === "bilingual" && order() === "zh-first" && hasZh() ? { opacity: 0.72 } : undefined}>
                            <Text
                              class={
                                isLongBody() && !bodyExpanded()
                                  ? "line-clamp-5 text-[15px] leading-[25px] text-foreground"
                                  : "text-[15px] leading-[25px] text-foreground"
                              }
                              style={{ fontFamily: activeFontFamily() }}
                            >
                              {bodyText()}
                            </Text>
                            <If when={isLongBody()}>
                              <View
                                onPress={() => {
                                  if (isWeiboTruncated()) {
                                    void hydrateStreamWeibo(art(), false);
                                    return;
                                  }
                                  expandedBodyIds.update((m) => ({ ...m, [art().id]: !m[art().id] }));
                                }}
                                role="button"
                                style={{
                                  cursor: isHydrating() ? "default" : "pointer",
                                  alignSelf: "flex-start",
                                  opacity: isHydrating() ? 0.72 : 1,
                                }}
                                class="flex-row items-center gap-1 rounded-md px-2 py-0.5 bg-secondary hover:bg-accent active:opacity-75"
                              >
                                <If when={isHydrating()}>
                                  <SipSpinner size={10} color={SIP_ACCENT.mark} />
                                </If>
                                <Text class="text-[11px] font-medium text-sip-accent">
                                  {isHydrating()
                                    ? "加载中…"
                                    : isWeiboTruncated()
                                      ? "展开完整微博"
                                      : bodyExpanded()
                                        ? "收起长文"
                                        : "展开全文"}
                                </Text>
                              </View>
                            </If>
                          </View>
                        );

                        const zhNode = () => {
                          if (style() === "blur" && mode() === "bilingual" && !revealed()) {
                            return (
                              <View
                                onPress={() =>
                                  revealedCardIds.update((m) => ({ ...m, [art().id]: !m[art().id] }))
                                }
                                role="button"
                                style={{ cursor: "pointer", alignSelf: "flex-start" }}
                                class="rounded-lg bg-secondary hover:bg-accent active:opacity-75 px-3 py-1.5"
                              >
                                <Text class="text-[12px] text-muted-foreground">
                                  点击显现中文对照
                                </Text>
                              </View>
                            );
                          }
                          const primary = order() === "zh-first" || mode() === "zh";
                          const textEl = (
                            <Text
                              class={
                                primary
                                  ? "text-[15px] leading-[25px] text-foreground"
                                  : style() === "tint"
                                    ? "text-[14px] leading-[23px] text-sip-accent"
                                    : "text-[14px] leading-[23px] text-muted-foreground"
                              }
                              style={{ fontFamily: activeFontFamily() }}
                            >
                              {zhText()}
                            </Text>
                          );
                          if (style() === "blur" && mode() === "bilingual") {
                            return (
                              <View
                                onPress={() =>
                                  revealedCardIds.update((m) => ({ ...m, [art().id]: !m[art().id] }))
                                }
                                role="button"
                                style={{ cursor: "pointer" }}
                                class="active:opacity-75"
                              >
                                {textEl}
                              </View>
                            );
                          }
                          return style() === "paper" ? (
                            <View class="pt-2 border-t border-border/60">
                              {textEl}
                            </View>
                          ) : textEl;
                        };

                        return (
                          <View class="gap-1.5">
                            <If when={showZh() && order() === "zh-first"}>{zhNode()}</If>
                            <If when={showOrig()}>{origNode}</If>
                            <If when={showZh() && order() !== "zh-first"}>{zhNode()}</If>
                          </View>
                        );
                      })()}

                      {/* Inline Video / GIF Player */}
                      <If when={Boolean(meta().video || art().videoUrl)}>
                        <SocialVideoPlayer
                          video={
                            meta().video ?? {
                              url: resolveSocialMediaUrl(art().videoUrl!, "video"),
                              poster: meta().images[0] || (art().image ? resolveSocialMediaUrl(art().image!, "image") : null),
                            }
                          }
                          compact
                          originUrl={art().link}
                          title={art().title}
                        />
                      </If>

                      {/* External Link Preview Cards */}
                      <Each
                        of={
                          meta().links && meta().links!.length > 0
                            ? meta().links!
                            : meta().linkCard
                              ? [meta().linkCard!]
                              : []
                        }
                      >
                        {(lc) => (
                          <View
                            onPress={() => void openUrl(lc().url)}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-3 rounded-xl border border-border bg-muted p-3 hover:bg-accent"
                          >
                            <If when={Boolean(lc().thumb)}>
                              <Image
                                src={lc().thumb!}
                                class="rounded-lg object-cover bg-muted"
                                style={{ width: 56, height: 56, flexShrink: 0 }}
                              />
                            </If>
                            <View class="flex-1 min-w-0 gap-0.5">
                              <View class="flex-row items-center gap-1">
                                <Ico icon={Link2} size={10} class="text-muted-foreground" />
                                <Text class="text-[10.5px] text-muted-foreground">
                                  {lc().domain || "外链"}
                                </Text>
                              </View>
                              <Text class="line-clamp-1 text-[13px] font-medium text-foreground">
                                {lc().title || lc().url}
                              </Text>
                              <If when={Boolean(lc().description)}>
                                <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                                  {lc().description}
                                </Text>
                              </If>
                            </View>
                          </View>
                        )}
                      </Each>

                      {/* Quoted / Reposted Soft Surface Card (Auto-collapsed to 2 lines, zero left vertical bar!) */}
                      <If when={Boolean(meta().quoted)}>
                        <View class="rounded-xl bg-secondary border border-border p-3.5 gap-1.5">
                          <View class="flex-row items-center justify-between gap-2">
                            <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                              <Text class="text-[11px] text-muted-foreground">引用</Text>
                              <Text class="text-[12px] font-semibold text-foreground">
                                {meta().quoted!.author}
                              </Text>
                              <Text class="line-clamp-1 text-[11px] text-muted-foreground">{meta().quoted!.handle}</Text>
                            </View>
                            <If
                              when={
                                meta().quoted!.text.length > 100 ||
                                meta().quoted!.images.length > 0 ||
                                Boolean(meta().quoted!.video) ||
                                (meta().platform === "weibo" && Boolean(meta().quoted!.truncated))
                              }
                            >
                              <View
                                onPress={() => {
                                  if (meta().platform === "weibo" && meta().quoted!.truncated) {
                                    void hydrateStreamWeibo(art(), true);
                                    return;
                                  }
                                  expandedQuoteIds.update((m) => ({ ...m, [art().id]: !m[art().id] }));
                                }}
                                role="button"
                                style={{ cursor: isHydrating() ? "default" : "pointer" }}
                                class="flex-row items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                              >
                                <If when={isHydrating()}>
                                  <SipSpinner size={10} color={SIP_ACCENT.mark} />
                                </If>
                                <Text class="text-[10.5px] font-medium text-sip-accent">
                                  {isHydrating()
                                    ? "加载中…"
                                    : meta().platform === "weibo" && meta().quoted!.truncated
                                      ? "展开完整引用"
                                      : quoteExpanded()
                                        ? "收起"
                                        : "展开"}
                                </Text>
                              </View>
                            </If>
                          </View>
                          <Text
                            class={
                              meta().quoted!.text.length > 100 && !quoteExpanded()
                                ? "line-clamp-2 text-[13px] leading-[21px] text-muted-foreground"
                                : "text-[13px] leading-[21px] text-muted-foreground"
                            }
                          >
                            {meta().quoted!.text}
                          </Text>
                          <If when={quoteExpanded() && Boolean(meta().quoted!.video)}>
                            <SocialVideoPlayer
                              video={meta().quoted!.video!}
                              compact
                              originUrl={meta().quoted!.url || art().link}
                              title={meta().quoted!.author || art().title}
                            />
                          </If>
                          <If
                            when={
                              meta().quoted!.images.length > 0 &&
                              (quoteExpanded() || meta().quoted!.text.length <= 100)
                            }
                          >
                            <View class="pt-1">
                              <AdaptiveMediaGrid
                                images={meta().quoted!.images}
                                title={meta().quoted!.author || art().title}
                                originUrl={meta().quoted!.url || art().link}
                                maxCount={4}
                                maxSingleHeight={220}
                                compact
                                testID="social-quote-image-item"
                                onOpen={(idx) =>
                                  openImageLightbox(meta().quoted!.images, idx, {
                                    originUrl: meta().quoted!.url || art().link,
                                  })
                                }
                              />
                            </View>
                          </If>
                        </View>
                      </If>

                      {/* Adaptive Natural-Ratio Image Grid with Lightbox Zoom */}
                      <If when={meta().images.length > 0}>
                        <AdaptiveMediaGrid
                          images={meta().images}
                          title={art().title}
                          originUrl={art().link}
                          maxCount={6}
                          maxSingleHeight={380}
                          onOpen={(idx) =>
                            openImageLightbox(meta().images, idx, { originUrl: art().link })
                          }
                        />
                      </If>

                      {/* Quiet Action Footer */}
                      <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
                        <View class="flex-row items-center gap-1">
                          <View
                            onPress={() => void handleTranslatePost(art())}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
                          >
                            <If
                              when={translatingId() === art().id}
                              else={<Ico icon={Languages} size={12} class="text-muted-foreground" />}
                            >
                              <SipSpinner size={11} color={SIP_ACCENT.mark} />
                            </If>
                            <Text class="text-[11.5px] text-muted-foreground">
                              {translatingId() === art().id
                                ? "翻译中…"
                                : zhText()
                                  ? "收起译文"
                                  : "翻译"}
                            </Text>
                          </View>

                          <View
                            onPress={() => void toggleArticleBookmark(art())}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
                          >
                            <Ico
                              icon={Bookmark}
                              size={12}
                              class={art().isBookmarked ? SIP_ACCENT.icon : "text-muted-foreground"}
                            />
                            <Text
                              class={
                                art().isBookmarked
                                  ? "text-[11.5px] font-medium text-sip-accent"
                                  : "text-[11.5px] text-muted-foreground"
                              }
                            >
                              {art().isBookmarked ? "已收藏" : "收藏"}
                            </Text>
                          </View>

                          <View
                            onPress={() => void handleQuotePost(art(), meta())}
                            role="button"
                            style={{ cursor: savingQuoteId() === art().id ? "default" : "pointer" }}
                            class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
                          >
                            <If
                              when={savingQuoteId() === art().id}
                              else={
                                <Ico
                                  icon={savedQuoteIds()[art().id] ? Check : Highlighter}
                                  size={12}
                                  class={savedQuoteIds()[art().id] ? SIP_ACCENT.icon : "text-muted-foreground"}
                                />
                              }
                            >
                              <SipSpinner size={11} color={SIP_ACCENT.mark} />
                            </If>
                            <Text
                              class={
                                savedQuoteIds()[art().id]
                                  ? "text-[11.5px] font-medium text-sip-accent"
                                  : "text-[11.5px] text-muted-foreground"
                              }
                            >
                              {savingQuoteId() === art().id
                                ? "收藏中…"
                                : savedQuoteIds()[art().id]
                                  ? "已收金句"
                                  : "收金句"}
                            </Text>
                          </View>

                          <View
                            onPress={() => handlePosterPost(art(), meta())}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
                          >
                            <Ico icon={ImageIcon} size={12} class="text-muted-foreground" />
                            <Text class="text-[11.5px] text-muted-foreground">做海报</Text>
                          </View>
                        </View>

                        <View class="flex-row items-center gap-1">
                          <View
                            onPress={() => void handleOpenInReader(art())}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
                          >
                            <Ico icon={BookOpen} size={12} class="text-muted-foreground" />
                            <Text class="text-[11.5px] text-muted-foreground">精读与朗读</Text>
                          </View>
                          <If when={Boolean(art().link)}>
                            <View
                              onPress={() => void openUrl(art().link)}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
                            >
                              <Ico icon={ExternalLink} size={11.5} class="text-muted-foreground" />
                              <Text class="text-[11.5px] text-muted-foreground">原文</Text>
                            </View>
                          </If>
                        </View>
                      </View>
                    </View>
              </View>
            </View>
          );
        }}
      </List>
    </View>
  );
}
