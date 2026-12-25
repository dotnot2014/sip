/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。SocialAvatar 提供无头像时的平台首字头像占位。depends on nsh primitives, sipApi, appStore, Icons, format utilities, and DiscoverPreviewTarget
 * [OUTPUT]: 支持乔木精选、RSS、公众号与动态源在线预览（含一键订阅/退订、进入阅读、嵌入式 Cmd+K 浮层回调与单篇直读）以及小宇宙单集完整列表预览。exports PreviewDrawer inline full-height preview view for SubCast Media shows (with playable episodes before subscribing), Social feeds, Qiaomu curated columns, and RSS/Blog/WeChat feeds
 * [POS]: Detail preview view rendered inside DiscoverView when inspecting a show, podcast, YouTube channel, or RSS feed
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import { stripWechatOpenTail } from "../utils/wechatLinks";
import { effect, Image, openUrl, Scroll, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import {
  ensureBilingualTitles,
  mediaShows,
  notify,
  openPreviewArticle,
  openPreviewEpisode,
  openSettingsPage,
  personalFeeds,
  qiaomuSources,
  selectChannel,
  sidebarVisible,
  subscribeSmart,
  translatedTitles,
  tryPromptSocialLogin,
  updateQiaomuSourceMeta,
} from "../store/appStore";
import type {
  DiscoverPreviewTarget,
  MediaEpisode,
  MediaShow,
  RssArticle,
} from "../types";
import { openBilibiliLogin } from "./BilibiliLoginDialog";
import { openTedLogin } from "./TedLoginDialog";
import { openYouTubeLogin } from "./YouTubeLoginDialog";
import { isRawFeedUrl } from "../utils/assistantLinks";
import { formatDuration, formatRelativeTime, isLikelySocialUrl } from "../utils/format";
import {
  extractSocialPlainText,
  extractSocialThumbnail,
  inferSocialAuthPlatform,
  parseSocialMeta,
  platformBadgeMeta,
  stripLegacyQuotedTail,
} from "../utils/socialMeta";
import {
  ArrowLeft,
  Check,
  ExternalLink,
  Headphones,
  Ico,
  PanelLeftOpen,
  Play,
  Plus,
  RefreshCw,
  Rss,
  Tv,
} from "./Icons";
import { SipListSkeleton, SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";
import { SocialAvatar } from "./SocialAvatar";
import { SocialLoginDialog } from "./SocialLoginDialog";

function normUrl(u: string): string {
  return u.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, "");
}

export function PreviewDrawer(props: {
  target: () => DiscoverPreviewTarget | null;
  onBack: () => void;
  backLabel?: string | (() => string);
  embedded?: boolean;
  onOpenContent?: () => void;
}) {
  const normalizePreviewTarget = (t: DiscoverPreviewTarget): DiscoverPreviewTarget => {
    if (t.kind === "rss" && t.url && isLikelySocialUrl(t.url) && !isRawFeedUrl(t.url)) {
      return {
        kind: "social",
        input: t.url,
        title: t.title,
        bio: t.description,
      };
    }
    return t;
  };
  let cachedTarget: DiscoverPreviewTarget = normalizePreviewTarget(
    props.target() ?? { kind: "rss", url: "", title: "" }
  );
  const target = (): DiscoverPreviewTarget => {
    const cur = props.target();
    if (cur) cachedTarget = normalizePreviewTarget(cur);
    return cachedTarget;
  };
  const loading = signal(true);
  const refreshing = signal(false);
  const error = signal<string | null>(null);
  const subscribing = signal(false);
  const openingEpId = signal<string | null>(null);

  // Media preview state
  const previewShow = signal<MediaShow | null>(null);
  const previewEpisodes = signal<MediaEpisode[]>([]);

  // RSS & Social preview state
  const rssTitle = signal("");
  const rssFeedUrl = signal("");
  const rssSiteUrl = signal<string | null>(null);
  const rssArticles = signal<RssArticle[]>([]);
  const socialAvatar = signal<string | null>(null);
  const socialHandle = signal<string>("");
  const socialPlatform = signal<string>("");
  const socialFetchMode = signal<string>("");
  const socialNotice = signal<string | null>(null);
  const loginPlatform = signal<"x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "reddit" | null>(null);
  const openingArtId = signal<string | null>(null);

  const attempt = signal(0);
  let previewReqSeq = 0;

  async function loadPreview(t: DiscoverPreviewTarget) {
    const seq = ++previewReqSeq;
    error.set(null);
    previewShow.set(null);
    previewEpisodes.set([]);
    rssArticles.set([]);
    socialFetchMode.set("");
    socialNotice.set(null);

    if (t.kind === "media") {
      loading.set(true);
      refreshing.set(false);
      let hasCached = false;
      try {
        const cached = await sipApi.previewMedia(t.input, true);
        if (seq !== previewReqSeq) return;
        if (cached.show && cached.episodes.length > 0) {
          previewShow.set(cached.show);
          previewEpisodes.set(cached.episodes);
          ensureBilingualTitles(cached.episodes.map((e) => ({ id: e.id, text: e.title })));
          loading.set(false);
          hasCached = true;
          // If cache is fresher than 25 min, no need to refetch immediately
          if (Date.now() - cached.fetchedAt < 25 * 60_000) {
            return;
          }
        }
      } catch {
        if (seq !== previewReqSeq) return;
        // Cache miss is fine
      }

      refreshing.set(hasCached);
      try {
        const fresh = await sipApi.previewMedia(t.input, false);
        if (seq !== previewReqSeq) return;
        if (fresh.show) previewShow.set(fresh.show);
        previewEpisodes.set(fresh.episodes);
        ensureBilingualTitles(fresh.episodes.map((e) => ({ id: e.id, text: e.title })));
      } catch (e) {
        if (seq !== previewReqSeq) return;
        if (!hasCached) {
          error.set(String(e));
        }
      } finally {
        if (seq === previewReqSeq) {
          loading.set(false);
          refreshing.set(false);
        }
      }
    } else if (t.kind === "social") {
      const socialUrl = t.input;
      const socialLabel = t.title || t.handle || t.input;
      loading.set(true);
      socialAvatar.set(t.avatar ?? null);
      socialHandle.set(t.handle ?? "");
      socialPlatform.set(t.platform ?? "");
      try {
        const res = await sipApi.previewSocial(socialUrl, t.title);
        if (seq !== previewReqSeq) return;
        rssTitle.set(res.title || t.title);
        rssFeedUrl.set(res.feedUrl || socialUrl);
        rssSiteUrl.set(res.siteUrl ?? null);
        if (res.avatar) socialAvatar.set(res.avatar);
        if (res.handle) socialHandle.set(res.handle);
        if (res.platform) socialPlatform.set(res.platform);
        socialFetchMode.set(res.fetchMode ?? "");
        socialNotice.set(res.notice ?? null);
        rssArticles.set(res.articles);
        ensureBilingualTitles(
          res.articles
            .filter((a) => !a.titleZh)
            .map((a) => ({ id: a.id, text: a.title }))
        );
      } catch (e) {
        if (seq !== previewReqSeq) return;
        const prompted = await tryPromptSocialLogin(e, {
          url: socialUrl,
          label: socialLabel,
          retried: attempt() > 0,
          onRetry: () => attempt.update((n) => n + 1),
        });
        if (seq === previewReqSeq) error.set(prompted ? null : String(e));
      } finally {
        if (seq === previewReqSeq) loading.set(false);
      }
    } else if (t.kind === "qiaomu") {
      loading.set(true);
      try {
        rssTitle.set(t.title);
        rssFeedUrl.set(t.siteUrl ?? "");
        rssSiteUrl.set(t.siteUrl ?? null);
        let list = (
          await sipApi.listArticles({
            origin: "qiaomu",
            sourceId: t.sourceId,
            limit: 30,
          })
        ).articles;
        if (seq !== previewReqSeq) return;
        if (list.length === 0) {
          await sipApi.syncQiaomu({ sourceId: t.sourceId, limit: 25 });
          if (seq !== previewReqSeq) return;
          list = (
            await sipApi.listArticles({
              origin: "qiaomu",
              sourceId: t.sourceId,
              limit: 30,
            })
          ).articles;
          if (seq !== previewReqSeq) return;
        }
        rssArticles.set(list);
        ensureBilingualTitles(
          list.filter((a) => !a.titleZh).map((a) => ({ id: a.id, text: a.title }))
        );
      } catch (e) {
        if (seq === previewReqSeq) error.set(String(e));
      } finally {
        if (seq === previewReqSeq) loading.set(false);
      }
    } else {
      loading.set(true);
      try {
        const res = await sipApi.previewRss(t.url, t.title);
        if (seq !== previewReqSeq) return;
        rssTitle.set(res.title || t.title);
        rssFeedUrl.set(res.feedUrl || t.url);
        rssSiteUrl.set(res.siteUrl ?? null);
        rssArticles.set(res.articles);
        ensureBilingualTitles(
          res.articles
            .filter((a) => !a.titleZh)
            .map((a) => ({ id: a.id, text: a.title }))
        );
      } catch (e) {
        if (seq !== previewReqSeq) return;
        const prompted = await tryPromptSocialLogin(e, {
          url: t.url,
          label: t.title || t.url,
          retried: attempt() > 0,
          onRetry: () => attempt.update((n) => n + 1),
        });
        if (seq === previewReqSeq) error.set(prompted ? null : String(e));
      } finally {
        if (seq === previewReqSeq) loading.set(false);
      }
    }
  }

  effect(() => {
    const t = props.target();
    void attempt();
    if (!t) return;
    void loadPreview(t);
  });

  function subscribedMediaShow(): MediaShow | undefined {
    const t = target();
    if (t.kind !== "media") return undefined;
    const key1 = normUrl(t.input);
    const key2 = previewShow()?.feedUrl ? normUrl(previewShow()!.feedUrl) : "";
    return mediaShows().find(
      (s) => normUrl(s.feedUrl) === key1 || (key2 !== "" && normUrl(s.feedUrl) === key2)
    );
  }

  function subscribedPersonalFeed() {
    const t = target();
    if (t.kind === "media" || t.kind === "qiaomu") return undefined;
    const raw = t.kind === "social" ? t.input : t.url;
    const key1 = normUrl(raw);
    const key2 = rssFeedUrl() ? normUrl(rssFeedUrl()) : "";
    return personalFeeds().find(
      (f) => normUrl(f.url) === key1 || (key2 !== "" && normUrl(f.url) === key2)
    );
  }

  function subscribedQiaomuSource() {
    const t = target();
    if (t.kind !== "qiaomu") return false;
    return qiaomuSources().find((s) => s.id === t.sourceId)?.subscribed !== false;
  }

  async function handleSubscribe(retried = false) {
    const t = target();
    if (subscribing()) return;
    subscribing.set(true);
    try {
      if (t.kind === "media") {
        await subscribeSmart(previewShow()?.feedUrl || t.input, "media", undefined, false);
      } else if (t.kind === "social") {
        await subscribeSmart(rssFeedUrl() || t.input, "social", undefined, false);
      } else if (t.kind === "qiaomu") {
        await updateQiaomuSourceMeta(t.sourceId, { subscribed: !subscribedQiaomuSource() });
      } else {
        await subscribeSmart(rssFeedUrl() || t.url, "rss", t.subtitle, false);
      }
    } catch (e) {
      if (
        await tryPromptSocialLogin(e, {
          url: t.kind === "social" ? t.input : undefined,
          label: displayTitle(),
          retried,
          onRetry: () => handleSubscribe(true),
        })
      ) {
        return;
      }
      notify(`订阅失败：${String(e)}`, "error");
    } finally {
      subscribing.set(false);
    }
  }

  const displayTitle = () => {
    const t = target();
    if (t.kind === "media") return t.title || previewShow()?.title || t.input;
    if (t.kind === "social") return rssTitle() || t.title || t.input;
    if (t.kind === "qiaomu") return t.title;
    return rssTitle() || t.title || t.url;
  };

  const displayDesc = () => {
    const t = target();
    if (t.kind === "media") {
      const raw = t.intro || previewShow()?.description || "";
      return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 260);
    }
    if (t.kind === "social") {
      return t.bio || socialHandle() || rssSiteUrl() || t.input;
    }
    if (t.kind === "qiaomu") {
      const liveDesc = qiaomuSources().find((s) => s.id === t.sourceId)?.description?.trim();
      return liveDesc || t.description?.trim() || t.siteUrl || `乔木精选 · ${t.divider}`;
    }
    return t.description || rssSiteUrl() || t.url;
  };

  const displayCover = () => {
    const t = target();
    if (t.kind === "media") return t.cover || previewShow()?.cover || null;
    if (t.kind === "social") return socialAvatar() || t.avatar || null;
    return null;
  };

  return (
    <View testID="discover-preview-panel" class="flex-1 flex-col bg-background overflow-hidden">
      {/* Top Breadcrumb Bar */}
      <View
        desktop={props.embedded ? undefined : { windowDrag: true }}
        class="flex-row items-center justify-between border-b border-border bg-background"
        style={
          props.embedded
            ? { paddingHorizontal: 24, paddingVertical: 10 }
            : {
                height: SIP_LAYOUT.TOP_BAR_H,
                paddingLeft: sidebarVisible() ? 24 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
                paddingRight: 24,
              }
        }
      >
        <View class="flex-row items-center gap-1.5">
          <If when={!props.embedded && !sidebarVisible()}>
            <View
              onPress={() => sidebarVisible.set(true)}
              role="button"
              accessibilityLabel="展开边栏"
              tooltip={<SipTooltip label="展开边栏" />}
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
            >
              <Ico icon={PanelLeftOpen} size={15} class="text-muted-foreground" />
            </View>
          </If>
          <View
            testID="preview-back-btn"
            onPress={props.onBack}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-1.5 rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
          >
            <Ico icon={ArrowLeft} size={14} class="text-muted-foreground" />
            <Text class="text-[13px] font-medium text-foreground">
              {typeof props.backLabel === "function" ? props.backLabel() : props.backLabel || "返回探索发现"}
            </Text>
          </View>
        </View>
        <View class="flex-row items-center gap-2">
          <If when={refreshing()}>
            <Text class="text-[11px] text-muted-foreground">正在同步最新期数…</Text>
          </If>
          <View
            onPress={() => {
              if (!loading() && !refreshing()) attempt.update((n) => n + 1);
            }}
            role="button"
            accessibilityLabel="刷新预览"
            tooltip={<SipTooltip label="刷新预览" />}
            style={{ cursor: "pointer" }}
            class="p-1.5 rounded-lg hover:bg-accent active:opacity-75"
          >
            <If
              when={loading() || refreshing()}
              else={<Ico icon={RefreshCw} size={13} class="text-muted-foreground" />}
            >
              <SipSpinner size={13} />
            </If>
          </View>
        </View>
      </View>

      {/* Scrollable Preview Body */}
      <Scroll smoothWheel class="flex-1" contentClass="px-8 py-6 gap-6 items-center">
        <View class="w-full flex-col gap-6" style={{ maxWidth: 820 }}>
          {/* Editorial Show / Feed Hero Header */}
          <View class="flex-row items-start gap-5 rounded-2xl border border-border bg-card p-5">
            <If
              when={displayCover()}
              else={
                <View class="w-24 h-24 rounded-xl bg-muted items-center justify-center border border-[#E5E0D6] dark:border-[#302D28]">
                  <If
                    when={target().kind === "social"}
                    else={
                      <Ico
                        icon={
                          target().kind === "rss" || target().kind === "qiaomu"
                            ? Rss
                            : target().kind === "media" &&
                                (target() as Extract<DiscoverPreviewTarget, { kind: "media" }>).isVideo
                              ? Tv
                              : Headphones
                        }
                        size={28}
                        class="text-[#9A3412] dark:text-[#F59E0B]"
                      />
                    }
                  >
                    <SocialAvatar
                      avatar={null}
                      author={displayTitle()}
                      platform={socialPlatform()}
                      size={56}
                      ringBgClass="border-muted"
                    />
                  </If>
                </View>
              }
            >
              {(cover) => (
                <Image
                  src={cover()}
                  class="rounded-xl bg-muted"
                  style={{ width: 96, height: 96 }}
                />
              )}
            </If>

            <View class="flex-1 flex-col gap-2">
              <View class="flex-row flex-wrap items-center gap-2">
                <View class="rounded-md bg-sip-dot/10 px-2 py-0.5">
                  <Text class="text-[11px] font-medium text-sip-accent">
                    {target().kind === "rss"
                      ? (target() as Extract<DiscoverPreviewTarget, { kind: "rss" }>).subtitle || "RSS 订阅源"
                      : target().kind === "qiaomu"
                        ? `乔木精选 · ${(target() as Extract<DiscoverPreviewTarget, { kind: "qiaomu" }>).divider}`
                      : target().kind === "social"
                        ? platformBadgeMeta(socialPlatform()).label
                        : previewShow()?.kind === "ted" ||
                            (target().kind === "media" &&
                              /ted\.com\/(?:talks|topics)|^ted:/i.test(
                                (target() as Extract<DiscoverPreviewTarget, { kind: "media" }>).input.trim()
                              ))
                          ? target().kind === "media" &&
                            /ted\.com\/topics\//i.test(
                              (target() as Extract<DiscoverPreviewTarget, { kind: "media" }>).input.trim()
                            )
                            ? "TED 主题合集"
                            : "TED 演讲"
                        : previewShow()?.kind === "bilibili" ||
                            (target().kind === "media" &&
                              /bilibili\.com|b23\.tv|^bv[0-9a-z]{10}$/i.test(
                                (target() as Extract<DiscoverPreviewTarget, { kind: "media" }>).input.trim()
                              ))
                          ? "B 站 UP 主"
                        : previewShow()?.kind === "youtube" ||
                            (target() as Extract<DiscoverPreviewTarget, { kind: "media" }>).isVideo
                          ? "YouTube 视频频道"
                          : "播客节目"}
                  </Text>
                </View>
                <If
                  when={
                    target().kind === "social" &&
                    (socialFetchMode() === "x_cookie" || socialFetchMode() === "twitterapi")
                  }
                >
                  <View class="rounded-md bg-emerald-50 dark:bg-emerald-950/40 px-2 py-0.5">
                    <Text class="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      {socialFetchMode() === "x_cookie" ? "小号直连 · 实时最新" : "API · 实时最新"}
                    </Text>
                  </View>
                </If>
                <If
                  when={
                    target().kind === "social" &&
                    socialFetchMode() === "syndication_popular"
                  }
                >
                  <View class="rounded-md bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5">
                    <Text class="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                      免登录热门快照
                    </Text>
                  </View>
                </If>
                <If
                  when={
                    target().kind === "media" &&
                    (target() as Extract<DiscoverPreviewTarget, { kind: "media" }>).hasDeep
                  }
                >
                  <View class="rounded-md bg-muted px-2 py-0.5">
                    <Text class="text-[11px] text-muted-foreground">含乔木精读</Text>
                  </View>
                </If>
                <If when={target().kind === "media" && previewShow()?.author}>
                  <Text class="text-[12px] text-muted-foreground dark:text-muted-foreground">
                    {previewShow()?.author}
                  </Text>
                </If>
              </View>

              <Text class="text-[20px] font-semibold text-foreground leading-snug">
                {displayTitle()}
              </Text>

              <If when={displayDesc() !== ""}>
                <Text class="line-clamp-3 text-[13px] leading-relaxed text-muted-foreground">
                  {displayDesc()}
                </Text>
              </If>

              <View class="flex-row flex-wrap items-center gap-2.5 pt-1">
                <If
                  when={target().kind === "qiaomu"}
                  else={
                    <If
                      when={
                        target().kind === "media"
                          ? Boolean(subscribedMediaShow())
                          : Boolean(subscribedPersonalFeed())
                      }
                      else={
                        <View
                          testID="preview-subscribe-btn"
                          onPress={() => void handleSubscribe()}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center gap-1.5 rounded-xl bg-primary px-4 py-2 hover:opacity-90 active:opacity-80"
                        >
                          <Ico icon={Plus} size={14} class="text-primary-foreground" />
                          <Text class="text-[13px] font-medium text-primary-foreground">
                            {subscribing() ? "订阅中…" : "订阅"}
                          </Text>
                        </View>
                      }
                    >
                      <View
                        onPress={() => {
                          if (target().kind === "media") {
                            const sub = subscribedMediaShow();
                            if (sub) {
                              props.onOpenContent?.();
                              void selectChannel({ mode: "media", showId: sub.id, label: sub.title });
                            }
                          } else if (target().kind === "social") {
                            const feed = subscribedPersonalFeed();
                            if (feed) {
                              props.onOpenContent?.();
                              void selectChannel({
                                mode: "social",
                                feedId: feed.id,
                                label: feed.title,
                              });
                            }
                          } else {
                            const feed = subscribedPersonalFeed();
                            if (feed) {
                              props.onOpenContent?.();
                              void selectChannel({
                                mode: "personal",
                                feedId: feed.id,
                                label: feed.title,
                              });
                            }
                          }
                        }}
                        role="button"
                        class="flex-row items-center gap-1.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2"
                      >
                        <Ico icon={Check} size={14} class="text-emerald-700 dark:text-emerald-300" />
                        <Text class="text-[13px] font-medium text-emerald-700 dark:text-emerald-300">
                          已订阅 · 进入查看
                        </Text>
                      </View>
                    </If>
                  }
                >
                  <>
                    <View
                      testID="preview-subscribe-btn"
                      onPress={() => void handleSubscribe()}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class={
                        subscribedQiaomuSource()
                          ? "flex-row items-center gap-1.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2 hover:opacity-90"
                          : "flex-row items-center gap-1.5 rounded-xl bg-primary px-4 py-2 hover:opacity-90 active:opacity-80"
                      }
                    >
                      <Ico
                        icon={subscribedQiaomuSource() ? Check : Plus}
                        size={14}
                        class={
                          subscribedQiaomuSource()
                            ? "text-emerald-700 dark:text-emerald-300"
                            : "text-primary-foreground"
                        }
                      />
                      <Text
                        class={
                          subscribedQiaomuSource()
                            ? "text-[13px] font-medium text-emerald-700 dark:text-emerald-300"
                            : "text-[13px] font-medium text-primary-foreground"
                        }
                      >
                        {subscribing()
                          ? "处理中…"
                          : subscribedQiaomuSource()
                            ? "已订阅（点击取消）"
                            : "订阅此源"}
                      </Text>
                    </View>
                    <View
                      testID="preview-qiaomu-open-stream"
                      onPress={() => {
                        const t = target() as Extract<DiscoverPreviewTarget, { kind: "qiaomu" }>;
                        props.onOpenContent?.();
                        void selectChannel({ mode: "qiaomu", sourceId: t.sourceId, label: t.title });
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-xl border border-border bg-secondary px-3.5 py-2 hover:bg-accent"
                    >
                      <Text class="text-[13px] font-medium text-foreground">进入阅读</Text>
                    </View>
                  </>
                </If>

                <If when={target().kind === "media" && previewEpisodes().length > 0}>
                  <Text class="text-[12px] text-muted-foreground">
                    {`共预览 ${previewEpisodes().length} 期 · 不订阅也可以直接试听或观看`}
                  </Text>
                </If>
                <If when={target().kind !== "media" && rssArticles().length > 0}>
                  <Text class="text-[12px] text-muted-foreground">
                    {`最近 ${rssArticles().length} 条内容 · 不订阅也可以直接点击阅读`}
                  </Text>
                </If>
              </View>
            </View>
          </View>

          {/* Loading Skeleton / Error / Preview List */}
          <If when={loading()}>
            <SipListSkeleton rows={5} />
          </If>

          <If when={!loading() && error()}>
            {(() => {
              const t = target();
              const cleanErr = (error() || "").replace(/^Error:\s*/i, "");
              const targetUrl =
                t.kind === "social"
                  ? t.input
                  : t.kind === "rss"
                    ? t.url
                    : t.kind === "media"
                      ? t.input
                      : t.siteUrl || "";
              const canOpenWeb = targetUrl.startsWith("http://") || targetUrl.startsWith("https://");
              const isBiliMedia =
                t.kind === "media" &&
                /bilibili\.com|b23\.tv|^bv[0-9a-z]{10}$/i.test(t.input.trim());
              const isTedMedia =
                t.kind === "media" &&
                /ted\.com\/(?:talks|topics)\/|^ted:/i.test(t.input.trim());
              const isYtMedia =
                t.kind === "media" &&
                !isBiliMedia &&
                !isTedMedia &&
                (t.isVideo || /youtube\.com|youtu\.be/i.test(t.input));
              const needsBiliLogin =
                isBiliMedia &&
                (cleanErr.includes("412") || cleanErr.includes("风控") || cleanErr.includes("登录"));
              const needsTedLogin =
                isTedMedia &&
                (cleanErr.includes("登录") || cleanErr.includes("401") || cleanErr.includes("403"));
              const needsYtLogin =
                isYtMedia &&
                (cleanErr.includes("登录") || cleanErr.includes("机器人") || cleanErr.includes("Sign in"));
              const authPlat = inferSocialAuthPlatform(
                error(),
                t.kind === "social" ? t.input : t.kind === "rss" ? t.url : null
              );
              const authLabel =
                authPlat === "x"
                  ? "一键登录 X"
                  : authPlat === "jike"
                    ? "扫码登录即刻"
                    : authPlat === "zhihu"
                      ? "扫码登录知乎"
                      : authPlat === "weibo"
                        ? "扫码登录微博"
                        : authPlat === "xiaohongshu"
                          ? "扫码登录小红书"
                          : authPlat === "reddit"
                            ? "一键登录 Reddit"
                            : "";
              return (
                <View class="rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/25 p-5 flex-col gap-3">
                  <Text class="text-[13px] text-rose-700 dark:text-rose-300 leading-relaxed">
                    {`加载预览失败：${cleanErr}`}
                  </Text>
                  <View class="flex-row flex-wrap items-center gap-2">
                    <If when={needsBiliLogin}>
                      <View
                        onPress={() => openBilibiliLogin(() => void loadPreview(t))}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="rounded-lg bg-primary px-3 py-1.5 hover:opacity-90 active:opacity-75"
                      >
                        <Text class="text-[12px] font-medium text-primary-foreground">
                          扫码登录 B 站
                        </Text>
                      </View>
                    </If>
                    <If when={needsYtLogin}>
                      <View
                        onPress={() => openYouTubeLogin(() => void loadPreview(t))}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="rounded-lg bg-primary px-3 py-1.5 hover:opacity-90 active:opacity-75"
                      >
                        <Text class="text-[12px] font-medium text-primary-foreground">
                          登录 YouTube
                        </Text>
                      </View>
                    </If>
                    <If when={needsTedLogin}>
                      <View
                        onPress={() => openTedLogin(() => void loadPreview(t))}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="rounded-lg bg-primary px-3 py-1.5 hover:opacity-90 active:opacity-75"
                      >
                        <Text class="text-[12px] font-medium text-primary-foreground">
                          登录 TED
                        </Text>
                      </View>
                    </If>
                    <If when={Boolean(authPlat)}>
                      <View
                        onPress={() => loginPlatform.set(authPlat)}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="rounded-lg bg-primary px-3 py-1.5 hover:opacity-90 active:opacity-75"
                      >
                        <Text class="text-[12px] font-medium text-primary-foreground">
                          {authLabel}
                        </Text>
                      </View>
                    </If>
                    <View
                      onPress={() => attempt.update((n) => n + 1)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg border border-rose-300 dark:border-rose-800 px-3 py-1.5 hover:opacity-85 active:opacity-75"
                    >
                      <Ico icon={RefreshCw} size={12} class="text-rose-700 dark:text-rose-300" />
                      <Text class="text-[12px] font-medium text-rose-700 dark:text-rose-300">重试</Text>
                    </View>
                    <If when={canOpenWeb}>
                      <View
                        onPress={() => void openUrl(targetUrl)}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 hover:bg-accent active:opacity-75"
                      >
                        <Ico icon={ExternalLink} size={12} class="text-muted-foreground" />
                        <Text class="text-[12px] font-medium text-foreground">在浏览器打开</Text>
                      </View>
                    </If>
                  </View>
                </View>
              );
            })()}
          </If>

          {/* Honest Notice Banner (e.g. X no-login syndication popular snapshot) */}
          <If when={!loading() && !error() && Boolean(socialNotice())}>
            <View
              testID="preview-social-notice"
              class="flex-row items-center justify-between gap-3 rounded-2xl border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/75 dark:bg-amber-950/25 px-4 py-3"
            >
              <Text class="flex-1 text-[12px] leading-relaxed text-amber-900 dark:text-amber-200">
                {socialNotice()}
              </Text>
              <View class="flex-row items-center gap-2">
                <If when={socialPlatform() === "x"}>
                  <View
                    testID="preview-social-login-btn"
                    onPress={() => loginPlatform.set("x")}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-lg bg-primary px-3 py-1.5 hover:opacity-90 active:opacity-75"
                  >
                    <Text class="text-[12px] font-medium text-primary-foreground">
                      登录 X 小号
                    </Text>
                  </View>
                </If>
                <View
                  testID="preview-social-config-btn"
                  onPress={() => openSettingsPage("social")}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-lg border border-amber-300/90 dark:border-amber-700 bg-white dark:bg-[#1E1C19] px-3 py-1.5 hover:bg-amber-50 dark:hover:bg-[#2A2620] active:opacity-75"
                >
                  <Text class="text-[12px] font-medium text-amber-900 dark:text-amber-200">
                    API / 设置
                  </Text>
                </View>
              </View>
            </View>
          </If>

          {/* Media Episodes Preview List */}
          <If when={!loading() && !error() && target().kind === "media"}>
            <View class="flex-col gap-2">
              <Each of={previewEpisodes()}>
                {(ep) => (
                  <View
                    onPress={async () => {
                      if (openingEpId()) return;
                      openingEpId.set(ep().id);
                      try {
                        await openPreviewEpisode(
                          ep(),
                          displayTitle(),
                          previewEpisodes(),
                          target()
                        );
                        props.onOpenContent?.();
                      } finally {
                        openingEpId.set(null);
                      }
                    }}
                    role="button"
                    class="flex-row items-center justify-between gap-4 rounded-xl border border-border bg-card px-4 py-3 hover:bg-accent active:opacity-80"
                  >
                    <View class="flex-row items-center gap-3 flex-1 overflow-hidden">
                      <If when={ep().cover}>
                        {(img) => (
                          <Image
                            src={img()}
                            class="rounded-lg border border-black/5 bg-muted"
                            style={{ width: 64, height: 40 }}
                          />
                        )}
                      </If>
                      <View class="flex-1 flex-col gap-0.5 overflow-hidden">
                        <Text class="line-clamp-1 text-[13.5px] font-medium text-foreground">
                          {translatedTitles()[ep().id] || ep().title}
                        </Text>
                        <If
                          when={
                            Boolean(translatedTitles()[ep().id]) &&
                            translatedTitles()[ep().id] !== ep().title
                          }
                        >
                          <Text class="line-clamp-1 text-[11px] text-muted-foreground">
                            {ep().title}
                          </Text>
                        </If>
                        <View class="flex-row items-center gap-2.5">
                          <If when={ep().published}>
                            <Text class="text-[11px] text-muted-foreground">
                              {formatRelativeTime(ep().published)}
                            </Text>
                          </If>
                          <If when={ep().duration}>
                            <Text class="text-[11px] font-mono text-muted-foreground">
                              {formatDuration(ep().duration)}
                            </Text>
                          </If>
                          <If when={ep().hasTranscript}>
                            <Text class="text-[11px] font-medium text-sip-accent">
                              已有字幕
                            </Text>
                          </If>
                        </View>
                      </View>
                    </View>

                    <View class="flex-row items-center gap-1 rounded-lg border border-border bg-muted px-2.5 py-1.5">
                      <Ico icon={Play} size={11} class={SIP_ACCENT.icon} />
                      <Text class="text-[11.5px] font-medium text-foreground">
                        {openingEpId() === ep().id
                          ? "打开中…"
                          : ep().videoId
                            ? "观看"
                            : "试听"}
                      </Text>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>

          {/* RSS / WeChat / Social Articles Preview List (Now Clickable!) */}
          <If when={!loading() && !error() && target().kind !== "media"}>
            <View class="flex-col gap-2">
              <Each of={rssArticles()}>
                {(art) => (
                  <View class="flex-row items-center justify-between gap-4 rounded-xl border border-border bg-card px-4 py-3.5 hover:bg-accent">
                    <View
                      testID={`preview-rss-item-${art().id}`}
                      onPress={async () => {
                        if (openingArtId()) return;
                        openingArtId.set(art().id);
                        try {
                          const t = target();
                          const feedUrl =
                            rssFeedUrl() ||
                            (t.kind === "rss" ? t.url : t.kind === "social" ? t.input : "");
                          await openPreviewArticle(
                            art(),
                            rssArticles(),
                            displayTitle(),
                            feedUrl,
                            t
                          );
                          props.onOpenContent?.();
                        } finally {
                          openingArtId.set(null);
                        }
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-1 flex-row items-center justify-between gap-3 overflow-hidden active:opacity-80"
                    >
                      {(() => {
                        const sMeta = parseSocialMeta(art().socialMetaJson);
                        const thumbInfo = extractSocialThumbnail(art(), sMeta);
                        const thumb = thumbInfo?.url ?? "";
                        const hasVideo = Boolean(sMeta?.video || art().videoUrl);
                        const linkCount = sMeta?.links?.length ?? (sMeta?.linkCard ? 1 : 0);
                        const cleanSummary = sMeta
                          ? extractSocialPlainText(stripLegacyQuotedTail(art().summary || art().contentHtml || "", Boolean(sMeta.quoted)))
                          : stripWechatOpenTail(art().summary);
                        return (
                          <View class="flex-1 flex-row items-center gap-3 overflow-hidden">
                            <If when={Boolean(thumb)}>
                              <View
                                class="rounded-xl overflow-hidden border border-border bg-muted"
                                style={{ width: 56, height: 56, flexShrink: 0 }}
                              >
                                <Image
                                  src={thumb}
                                  class="w-full h-full object-cover"
                                  style={{ width: 56, height: 56 }}
                                />
                              </View>
                            </If>
                            <View class="flex-1 flex-col gap-0.5 overflow-hidden">
                              <Text class="line-clamp-2 text-[14px] font-medium text-[#1F1B17] dark:text-[#F5F2EB]">
                                {art().titleZh || translatedTitles()[art().id] || art().title}
                              </Text>
                              <If
                                when={
                                  Boolean(art().titleZh || translatedTitles()[art().id]) &&
                                  (art().titleZh || translatedTitles()[art().id]) !== art().title
                                }
                              >
                                <Text class="line-clamp-1 text-[11px] text-muted-foreground">
                                  {art().title}
                                </Text>
                              </If>
                              <If when={cleanSummary && cleanSummary !== art().title}>
                                <Text class="line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">
                                  {cleanSummary}
                                </Text>
                              </If>
                              <View class="flex-row items-center gap-2 pt-0.5">
                                <If when={art().publishedTs > 0}>
                                  <Text class="text-[11px] text-muted-foreground">
                                    {formatRelativeTime(art().publishedTs)}
                                  </Text>
                                </If>
                                <If when={Boolean(sMeta?.images && sMeta.images.length > 1)}>
                                  <View class="rounded bg-muted px-1.5 py-0.5">
                                    <Text class="text-[10px] text-muted-foreground">
                                      {`${sMeta!.images.length} 图`}
                                    </Text>
                                  </View>
                                </If>
                                <If when={hasVideo}>
                                  <View class="rounded bg-sip-dot/10 px-1.5 py-0.5">
                                    <Text class="text-[10px] font-medium text-sip-accent">
                                      ▶ 视频
                                    </Text>
                                  </View>
                                </If>
                                <If when={linkCount > 0}>
                                  <View class="rounded bg-[#EAF3FF] dark:bg-[#19283A] px-1.5 py-0.5">
                                    <Text class="text-[10px] text-[#1D5FA7] dark:text-[#7BB8FF]">
                                      {linkCount > 1 ? `${linkCount} 外链` : "外链"}
                                    </Text>
                                  </View>
                                </If>
                                <If when={Boolean(sMeta?.quoted)}>
                                  <View class="rounded bg-[#F6F4EE] dark:bg-[#252420] px-1.5 py-0.5">
                                    <Text class="text-[10px] text-muted-foreground">
                                      {`↳ 引用 ${sMeta!.quoted!.author || sMeta!.quoted!.handle}`}
                                    </Text>
                                  </View>
                                </If>
                                <If when={Boolean(art().audioUrl)}>
                                  <Text class="text-[11px] font-medium text-sip-accent">
                                    含音频
                                  </Text>
                                </If>
                              </View>
                            </View>
                          </View>
                        );
                      })()}
                      <View
                        class="flex-row items-center gap-1 rounded-lg border border-border bg-muted px-2.5 py-1.5"
                        style={{ flexShrink: 0 }}
                      >
                        <Ico icon={art().audioUrl ? Headphones : Play} size={11} class={SIP_ACCENT.icon} />
                        <Text class="text-[11.5px] font-medium text-foreground">
                          {openingArtId() === art().id
                            ? "打开中…"
                            : art().audioUrl
                              ? "试听"
                              : "阅读"}
                        </Text>
                      </View>
                    </View>
                    <If when={art().link}>
                      <View
                        onPress={() => void openUrl(art().link)}
                        role="button"
                        style={{ cursor: "pointer", flexShrink: 0 }}
                        class="flex-row items-center gap-1 rounded-lg border border-[#E2DDD4] dark:border-[#322F2A] px-2 py-1.5 hover:bg-[#F3EFE8] dark:hover:bg-[#25231F]"
                      >
                        <Ico icon={ExternalLink} size={11} class="text-muted-foreground" />
                        <Text class="text-[11px] text-muted-foreground">原文</Text>
                      </View>
                    </If>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </View>
      </Scroll>

      <SocialLoginDialog
        platform={loginPlatform}
        onClose={() => loginPlatform.set(null)}
        onSuccess={() => {
          attempt.update((n) => n + 1);
        }}
      />
    </View>
  );
}
