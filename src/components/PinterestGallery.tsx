/**
 * [INPUT]: sipApi 预览公开源。appStore 提供订阅与灯箱。AdaptiveMediaGrid 显示单张图片。
 * [OUTPUT]: PinterestGallery 标明精选图库，按栏宽排图。切换主题时隔离迟到结果。
 * [POS]: 探索发现的社交图片页。PinterestAccount 单独打开个人首页。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, openUrl, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { openImageLightbox, socialFeeds, subscribeSmart } from "../store/appStore";
import type { SocialPreviewResult } from "../types";
import { t } from "../utils/i18n";
import { parseSocialMeta } from "../utils/socialMeta";
import { AdaptiveMediaGrid } from "./AdaptiveMediaGrid";
import { PinterestAccount } from "./PinterestAccount";
import { SipButton } from "./SipButton";

const TOPICS = [
  { path: "500px", key: "photo" },
  { path: "mymodernmet", key: "art" },
  { path: "designboom", key: "design" },
  { path: "contemporist/architecture", key: "architecture" },
  { path: "food52", key: "food" },
  { path: "etsy", key: "craft" },
] as const;
const profile = (path: string) => "https://www.pinterest.com/" + path + "/";

export function PinterestGallery(props: { source: () => string; select: (url: string) => void }) {
  const selected = signal("");
  const preview = signal<SocialPreviewResult | null>(null);
  const loading = signal(false);
  const error = signal("");
  const subscribing = signal(false);
  const count = signal(4);
  const cache = new Map<string, SocialPreviewResult>();
  const feeds = () => socialFeeds().filter(feed => feed.platform === "pinterest");
  const following = () => socialFeeds().some(feed => feed.url === preview()?.feedUrl);
  let request = 0;
  cleanup(() => { ++request; });

  async function show(url: string, force = false) {
    const seq = ++request;
    selected.set(url);
    error.set("");
    const saved = cache.get(url);
    preview.set(saved ?? null);
    loading.set(!saved || force);
    if (saved && !force) return;
    try {
      const data = await sipApi.previewSocial(url);
      if (seq !== request) return;
      if (data.platform !== "pinterest") throw new Error();
      for (const [key, old] of cache) {
        if (old.feedUrl === data.feedUrl) cache.set(key, data);
      }
      cache.set(data.feedUrl, data);
      cache.set(url, data);
      preview.set(data);
    } catch (e) {
      if (seq === request) error.set(t(String(e).includes("429") ? "pinterest.limited" : "pinterest.failed"));
    } finally {
      if (seq === request) loading.set(false);
    }
  }

  effect(() => { void show(props.source() || profile(TOPICS[0].path)); });

  async function follow() {
    const url = preview()?.feedUrl;
    if (!url || subscribing() || following()) return;
    error.set("");
    subscribing.set(true);
    try {
      await subscribeSmart(url, "social", undefined, false);
    } catch {
      if (url === preview()?.feedUrl) error.set(t("pinterest.followFailed"));
    } finally {
      subscribing.set(false);
    }
  }

  const pins = computed(() => {
    const seen = new Set<string>();
    return (preview()?.articles ?? []).flatMap(article => {
      const src = parseSocialMeta(article.socialMetaJson)?.images?.[0] || article.image;
      if (!src?.startsWith("https://i.pinimg.com/") || seen.has(src) ||
        !/^https:\/\/(?:www\.)?pinterest\.com\/pin\//i.test(article.link)) return [];
      seen.add(src);
      const title = article.title?.trim();
      return [{
        src, link: article.link,
        title: title && title !== "无标题" ? title : article.summary?.trim() || preview()?.title || "Pinterest",
      }];
    });
  });
  const columns = computed(() => {
    const groups = Array.from({ length: count() }, () => [] as number[]);
    pins().forEach((_, i) => groups[i % groups.length].push(i));
    return groups;
  });

  function open(index: number) {
    const items = pins();
    openImageLightbox(items.map(p => p.src), index, {
      captions: items.map(p => p.title), originUrls: items.map(p => p.link),
    });
  }

  return (
    <View testID="pinterest-gallery" class="gap-3">
      <View class="flex-row items-center justify-between flex-wrap gap-2">
        <Text class="text-[16px] font-semibold text-foreground">{t("pinterest.gallery")}</Text>
        <PinterestAccount />
      </View>
      <View class="flex-row items-center flex-wrap gap-1">
        <Each of={[...TOPICS]}>
          {topic => <SipButton testID={"pinterest-" + topic().key} size="sm"
            label={() => t(`pinterest.${topic().key}` as const)}
            variant={() => selected() === profile(topic().path) ? "secondary" : "ghost"}
            onPress={() => props.select(profile(topic().path))} />}
        </Each>
      </View>
      <If when={feeds().length > 0}>
        <View class="flex-row items-center gap-1 flex-wrap">
          <Text class="text-[12px] text-muted-foreground">{t("pinterest.following")}</Text>
          <Each of={feeds()}>
            {feed => <SipButton size="xs" label={() => feed().title}
              variant={() => preview()?.feedUrl === feed().url ? "secondary" : "ghost"}
              onPress={() => props.select(feed().url)} />}
          </Each>
        </View>
      </If>
      <If when={preview()}>
        <View class="flex-row items-center gap-2 border-t border-border pt-3">
          <Text class="flex-1 min-w-0 text-[14px] font-semibold text-foreground line-clamp-1">
            {(preview()?.title || "") + " · " + pins().length}
          </Text>
          <SipButton testID="pinterest-refresh" size="xs" variant="ghost" loading={loading}
            label={() => t("pinterest.refresh")} onPress={() => void show(selected(), true)} />
          <If when={pins().length > 0}>
            <SipButton testID="pinterest-follow" size="xs" variant="secondary" loading={subscribing}
              label={() => following() ? t("pinterest.followed") : t("discover.subscribe")}
              disabled={following} onPress={() => void follow()} />
          </If>
        </View>
      </If>
      <If when={loading() && !preview()}>
        <Text class="text-[13px] text-muted-foreground py-4">{t("pinterest.loading")}</Text>
      </If>
      <If when={Boolean(error()) || (!loading() && preview() && !pins().length)}>
        <View class="flex-row items-center flex-wrap gap-3 py-3">
          <Text class="text-[13px] text-muted-foreground">{error() || t("pinterest.empty")}</Text>
          <If when={!preview()}>
            <SipButton testID="pinterest-retry" size="sm" variant="secondary"
              label={() => t("gallery.retry")} onPress={() => void show(selected(), true)} />
          </If>
        </View>
      </If>
      <View class="flex-row gap-3 items-start" onLayout={e => {
        const width = e.bounds.size.width;
        if (width > 0) count.set(Math.max(1, Math.min(5, Math.floor(width / 208))));
      }}>
        <Each of={columns()}>
          {column => (
            <View class="flex-1 min-w-0 gap-4">
              <Each of={column()}>
                {idx => (
                  <View class="gap-1.5">
                    <AdaptiveMediaGrid testID={"pinterest-image-" + idx()} compact maxSingleHeight={400}
                      images={[pins()[idx()].src]} title={pins()[idx()].title}
                      originUrl={pins()[idx()].link} onOpen={() => open(idx())} />
                    <View role="button" style={{ cursor: "pointer" }} accessibilityLabel={t("pinterest.original")}
                      onPress={() => void openUrl(pins()[idx()].link)}>
                      <Text class="text-[12px] text-muted-foreground hover:text-foreground line-clamp-2">{pins()[idx()].title}</Text>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}
