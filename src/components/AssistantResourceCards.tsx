/**
 * [INPUT]: 主动短聊复用 AssistantExcerpt、SipButton 和站内跳转。depends on nsh primitives (computed, effect, Image, signal, Text, View), sipApi (enrichAssistantRefs), appStore (sipSettings), globalAudio (globalEpisode, globalAudioPlaying, globalAudioBuffering), formatDuration, i18n (t), SIP_ACCENT, sipButtonTransition/sipIconPressStyle, SipSpinner, SipTooltip, Icons
 * [OUTPUT]: 短聊用浅底显示可选原句。sourcePlaybackLink 只按本机字幕生成播放入口。exports AssistantResourceCards rendering crisp, zero-jitter podcast/video/book mention cards under Learning Assistant replies with fixed aspect-ratio cover slots (1:1 square, 16:9 video, 2:3 book), live Global Mini-Player play/pause button for local audio podcasts, batched read-only external metadata enrichment with deduplication, and 2-column responsive layout capped at 4 visible items
 * [POS]: Companion card strip beneath Learning Assistant markdown replies, semantically separate from proactive recommendation picks (no like/dislike buttons)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, computed, effect, Image, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify, sipSettings } from "../store/appStore";
import {
  globalAudioBuffering,
  globalAudioPlaying,
  globalEpisode,
} from "../store/globalAudio";
import type { AssistantResourceRef } from "../types";
import { formatClock, formatDuration } from "../utils/format";
import { t } from "../utils/i18n";
import { sipButtonTransition, sipIconPressStyle } from "../utils/motion";
import { SIP_ACCENT } from "../utils/tokens";
import { createStudyExcerpt, StudyExcerptToggle } from "./AssistantExcerpt";
import { SipButton } from "./SipButton";
import { BookOpen, FileText, Highlighter, Link2, Headphones, Ico, Pause, Play, Tv } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

interface EnrichedRefMeta {
  title?: string | null;
  subtitle?: string | null;
  cover?: string | null;
  durationSec?: number | null;
  platform?: string;
  aspect?: string;
}

const enrichedCache = new Map<string, EnrichedRefMeta>();
const enrichInFlight = new Set<string>();
const enrichTick = signal(0);
const brokenCovers = signal<Record<string, boolean>>({});

const DEFAULT_VISIBLE_COUNT = 4;

export function platformLabel(platform: string): string {
  switch (platform) {
    case "xiaoyuzhou":
      return "小宇宙";
    case "youtube":
      return "YouTube";
    case "bilibili":
      return "B站";
    case "ted":
      return "TED";
    case "apple":
      return "Apple Podcasts";
    case "spotify":
      return "Spotify";
    case "article":
      return t("foryou.filterArticle");
    case "highlight":
      return t("assistant.refHighlight");
    case "book":
      return t("foryou.filterBook");
    default:
      return t("foryou.filterMedia");
  }
}

export function platformPalette(platform: string): { bg: string; icon: string } {
  switch (platform) {
    case "xiaoyuzhou":
      return { bg: "rgba(38, 166, 154, 0.14)", icon: Headphones };
    case "youtube":
      return { bg: "rgba(229, 57, 53, 0.12)", icon: Tv };
    case "bilibili":
      return { bg: "rgba(251, 114, 153, 0.14)", icon: Tv };
    case "ted":
      return { bg: "rgba(230, 43, 30, 0.12)", icon: Tv };
    case "apple":
      return { bg: "rgba(155, 81, 224, 0.13)", icon: Headphones };
    case "spotify":
      return { bg: "rgba(29, 185, 84, 0.12)", icon: Headphones };
    case "article":
    case "highlight":
      return { bg: "rgba(212, 99, 30, 0.12)", icon: platform === "article" ? FileText : Highlighter };
    case "book":
      return { bg: "rgba(212, 99, 30, 0.12)", icon: BookOpen };
    default:
      return { bg: "rgba(120, 120, 128, 0.12)", icon: Headphones };
  }
}

export function coverDimensions(aspect: string): { width: number; height: number; radius: number } {
  if (aspect === "video") return { width: 84, height: 48, radius: 8 };
  if (aspect === "book") return { width: 36, height: 50, radius: 6 };
  return { width: 48, height: 48, radius: 8 };
}

function mergeEnriched(ref: AssistantResourceRef): AssistantResourceRef {
  void enrichTick();
  const url = ref.url?.trim();
  if (!url) return ref;
  const meta = enrichedCache.get(url);
  if (!meta) return ref;
  return {
    ...ref,
    title: ref.title && ref.title !== url ? ref.title : (meta.title?.trim() || ref.title),
    subtitle: ref.subtitle || meta.subtitle?.trim() || "",
    cover: ref.cover || meta.cover || null,
    durationSec: ref.durationSec || meta.durationSec || null,
    platform: meta.platform || ref.platform,
    aspect: meta.aspect || ref.aspect,
    needsEnrich: false,
  };
}

function scheduleEnrich(items: AssistantResourceRef[]) {
  const pending: string[] = [];
  for (const r of items) {
    const url = r.url?.trim();
    if (!r.needsEnrich || !r.isExternal || !url) continue;
    if (enrichedCache.has(url) || enrichInFlight.has(url)) continue;
    pending.push(url);
    enrichInFlight.add(url);
    if (pending.length >= 4) break;
  }
  if (pending.length === 0) return;

  void sipApi
    .enrichAssistantRefs(pending)
    .then((resp) => {
      const map = resp?.items ?? {};
      for (const u of pending) {
        enrichedCache.set(u, map[u] ?? {});
      }
      enrichTick.update((n) => n + 1);
    })
    .catch(() => {
      for (const u of pending) {
        enrichedCache.set(u, {});
      }
    })
    .finally(() => {
      for (const u of pending) enrichInFlight.delete(u);
    });
}

function formatProgressLabel(ref: AssistantResourceRef): string | null {
  if (ref.isExternal || !ref.inLibrary) return null;
  if (ref.progress >= 0.96) return ref.kind === "book" ? "已读完" : "已听完";
  if (ref.progress >= 0.02) {
    return `${Math.round(ref.progress * 100)}%`;
  }
  return null;
}

function ResourceCardItem(props: {
  item: AssistantResourceRef;
  source?: boolean;
  onOpen: (ref: AssistantResourceRef) => unknown;
  onPlay: (ref: AssistantResourceRef) => unknown;
}) {
  const item = () => props.item;
  const dims = () => coverDimensions(item().aspect);
  const palette = () => platformPalette(item().platform);
  const showThumb = () => sipSettings().showThumbnails !== false;
  const coverSrc = () => {
    const src = item().cover?.trim();
    if (!showThumb() || !src || brokenCovers()[src]) return "";
    return src;
  };
  const title = () => item().titleZh?.trim() || item().title;
  const progressText = () => props.source ? null : formatProgressLabel(item());
  const metaText = () => {
    const parts: string[] = [platformLabel(item().platform)];
    if (item().subtitle) parts.push(item().subtitle);
    if (item().durationSec && item().aspect !== "video") {
      parts.push(formatDuration(item().durationSec!));
    }
    const prog = progressText();
    if (prog) parts.push(prog);
    if (props.source && !item().inLibrary) parts.push(t("assistant.refRemoved"));
    return parts.join(" · ");
  };

  const canPlayMini = () =>
    Boolean(item().kind === "media" && item().inLibrary && item().playableAudio && item().id);
  const isThisActive = () =>
    Boolean(item().id && globalEpisode()?.id === item().id);
  const isThisPlaying = () => isThisActive() && globalAudioPlaying();
  const isThisBuffering = () => isThisActive() && globalAudioBuffering();

  return (
    <View
      testID={`assistant-ref-card-${item().id || item().key}`}
      class="flex-row items-center gap-2.5 rounded-xl border border-border/80 bg-card/90 px-2.5 py-2 hover:bg-accent/45"
      style={{ minWidth: 0, ...(props.source ? {} : { flex: 1 }), ...sipButtonTransition() }}
    >
      {/* Fixed-slot clickable body */}
      <View
        role="button"
        onPress={() => void props.onOpen(item())}
        style={{ cursor: "pointer", minWidth: 0 }}
        class="flex-1 flex-row items-center gap-2.5 active:opacity-80"
      >
        {/* Fixed cover container: ZERO layout shift on load/error */}
        <View
          style={{
            width: dims().width,
            height: dims().height,
            borderRadius: dims().radius,
            flexShrink: 0,
            overflow: "hidden",
            position: "relative",
            backgroundColor: palette().bg,
          }}
          class="items-center justify-center border border-border/45"
        >
          <If
            when={Boolean(coverSrc())}
            else={
              <Ico
                icon={palette().icon}
                size={dims().width >= 70 ? 20 : 18}
                class="text-muted-foreground"
              />
            }
          >
            <Image
              src={coverSrc()}
              onError={() => {
                const src = item().cover?.trim();
                if (src) brokenCovers.set({ ...brokenCovers(), [src]: true });
              }}
              style={{
                width: dims().width,
                height: dims().height,
                objectFit: "cover",
              }}
            />
          </If>

          <If when={item().aspect === "video" && Boolean(item().durationSec)}>
            <View
              style={{ position: "absolute", right: 3, bottom: 3 }}
              class="rounded bg-black/72 px-1 py-0.5"
            >
              <Text class="text-[9.5px] leading-[11px] font-medium text-white tabular-nums">
                {formatDuration(item().durationSec!)}
              </Text>
            </View>
          </If>
        </View>

        <View class="flex-1 min-w-0 gap-0.5">
          <Text class={props.source ? "text-[13px] leading-[18px] font-medium text-foreground" : "text-[12.5px] leading-[17px] font-medium text-foreground line-clamp-2"}>
            {title()}
          </Text>
          <Text class={props.source ? "text-[12px] leading-[17px] text-muted-foreground" : "text-[11px] leading-[15px] text-muted-foreground line-clamp-1"}>
            {metaText()}
          </Text>
          <If when={!item().isExternal && item().inLibrary && item().progress >= 0.02 && item().progress < 0.96}>
            <View class="h-[2.5px] rounded-full bg-border/75 overflow-hidden mt-0.5" style={{ maxWidth: 120 }}>
              <View
                class={`h-full rounded-full ${SIP_ACCENT.dotBg}`}
                style={{ width: `${Math.max(3, Math.round(item().progress * 100))}%` }}
              />
            </View>
          </If>
        </View>
      </View>

      {/* Optional fixed-slot live Play/Pause button for local audio podcasts */}
      <If when={canPlayMini()}>
        <View
          testID={`assistant-ref-play-${item().id}`}
          role="button"
          accessibilityLabel={
            isThisPlaying() ? t("assistant.refPauseMini") : t("assistant.refPlayInMini")
          }
          tooltip={
            <SipTooltip
              label={() =>
                isThisPlaying() ? t("assistant.refPauseMini") : t("assistant.refPlayInMini")
              }
            />
          }
          onPress={() => void props.onPlay(item())}
          activeStyle={sipIconPressStyle(false)}
          style={{ width: 28, height: 28, flexShrink: 0, cursor: "pointer", ...sipButtonTransition() }}
          class={
            isThisActive()
              ? "rounded-full items-center justify-center bg-sip-dot/15 hover:bg-sip-dot/22"
              : "rounded-full items-center justify-center bg-secondary hover:bg-accent"
          }
        >
          <If
            when={isThisBuffering()}
            else={
              <Ico
                icon={isThisPlaying() ? Pause : Play}
                size={12.5}
                class={isThisActive() ? SIP_ACCENT.text : "text-foreground"}
              />
            }
          >
            <SipSpinner size={12} />
          </If>
        </View>
      </If>
    </View>
  );
}

// -- 只有本机字幕附带的时间能触发定位。普通播放键保留原进度。 --
export function sourcePlaybackLink(ref: AssistantResourceRef): string {
  const sec = ref.sourceStartSec;
  if (!ref.inLibrary || ref.kind !== "media" || !ref.id || !ref.sourceExcerpt || sec == null
    || !Number.isSafeInteger(sec) || sec < 0 || (ref.durationSec && sec >= ref.durationSec)) return "";
  return `sip://play/media/${encodeURIComponent(ref.id)}?t=${sec}`;
}

function SourceCard(props: {
  item: AssistantResourceRef;
  onLink: (url: string) => unknown;
  onPlay: (ref: AssistantResourceRef) => unknown;
}) {
  const item = () => props.item;
  const excerpt = createStudyExcerpt(() => item().sourceExcerpt || "");
  const playback = () => sourcePlaybackLink(item());
  const original = () => item().url?.trim() || "";
  const copy = async () => {
    try {
      await Clipboard.writeText(original());
      notify(t("common.copied"));
    } catch {
      notify(t("common.copyFailed"), "error");
    }
  };
  return (
    <View class="gap-1.5">
      <ResourceCardItem item={item()} source onPlay={props.onPlay}
        onOpen={(ref) => ref.inLibrary ? props.onLink(ref.sipLink) : notify(t("assistant.refRemoved"))} />
      <If when={Boolean(item().sourceExcerpt)}>
        <View selectable class="rounded-lg bg-secondary/45 px-2.5 py-1.5">
          <Text class={excerpt.collapsed() ? "text-[13px] leading-[20px] text-foreground line-clamp-4" : "text-[13px] leading-[20px] text-foreground"}>
            {item().sourceExcerpt}
          </Text>
        </View>
      </If>
      <If when={Boolean(playback() || original() || excerpt.long())}>
        <View class="flex-row flex-wrap items-center gap-1">
          <If when={Boolean(playback())}>
            <SipButton size="xs" variant="secondary" icon={Play} testID={"assistant-source-play-" + item().id}
              label={() => t("assistant.refPlayFrom", { time: formatClock(item().sourceStartSec) })}
              onPress={() => { void props.onLink(playback()); }} />
          </If>
          <StudyExcerptToggle excerpt={excerpt} testID={"assistant-source-expand-" + item().id} />
          <If when={Boolean(original())}>
            <SipButton size="xs" variant="ghost" icon={Link2} testID={"assistant-source-copy-" + item().id}
              label={() => t("assistant.refCopyOriginal")} onPress={copy} />
          </If>
        </View>
      </If>
    </View>
  );
}

export function AssistantResourceCards(props: {
  onSourceLink?: (url: string) => unknown;
  refs: () => AssistantResourceRef[];
  onOpenRef: (ref: AssistantResourceRef) => unknown;
  onPlayRef: (ref: AssistantResourceRef) => unknown;
}) {
  if (props.onSourceLink) {
    const onLink = props.onSourceLink;
    return (
      <View class="gap-2 pt-0.5" testID="assistant-source-cards">
        <Text class="text-[11px] font-medium text-muted-foreground">{t("assistant.nudgeSources")}</Text>
        <Each of={props.refs()} key={(ref) => ref.key}>
          {(item) => <SourceCard item={item()} onLink={onLink} onPlay={props.onPlayRef} />}
        </Each>
      </View>
    );
  }
  const expanded = signal(false);
  const width = signal(0);

  const hydrated = computed(() => props.refs().map(mergeEnriched));

  effect(() => {
    const list = props.refs();
    scheduleEnrich(list);
  });

  const visible = computed(() => {
    const list = hydrated();
    if (expanded() || list.length <= DEFAULT_VISIBLE_COUNT) return list;
    return list.slice(0, DEFAULT_VISIBLE_COUNT);
  });

  const hiddenCount = computed(() =>
    Math.max(0, hydrated().length - DEFAULT_VISIBLE_COUNT)
  );

  const twoCols = computed(() => width() >= 520 && visible().length >= 2);

  const rows = computed(() => {
    const list = visible();
    if (!twoCols()) return list.map((item) => [item]);
    const out: AssistantResourceRef[][] = [];
    for (let i = 0; i < list.length; i += 2) {
      out.push(list.slice(i, i + 2));
    }
    return out;
  });

  return (
    <If when={hydrated().length > 0}>
      <View
        testID="assistant-ref-cards"
        onLayout={(e) => {
          const w = e.bounds.size.width;
          if (w > 0 && Math.abs(w - width()) > 4) width.set(w);
        }}
        class="gap-1.5 pt-0.5"
      >
        <Each of={rows()} key="index">
          {(row) => (
            <View class="flex-row gap-2">
              <Each of={row()} key="index">
                {(item) => (
                  <ResourceCardItem
                    item={item()}
                    onOpen={props.onOpenRef}
                    onPlay={props.onPlayRef}
                  />
                )}
              </Each>
              <If when={twoCols() && row().length === 1}>
                <View style={{ flex: 1, minWidth: 0 }} />
              </If>
            </View>
          )}
        </Each>

        <If when={hiddenCount() > 0}>
          <View class="flex-row pt-0.5">
            <View
              role="button"
              onPress={() => expanded.set(!expanded())}
              style={{ cursor: "pointer" }}
              class="rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
            >
              <Text class="text-[11px] font-medium text-muted-foreground">
                {expanded()
                  ? t("assistant.refsCollapse")
                  : t("assistant.refsExpandMore", { count: hiddenCount() })}
              </Text>
            </View>
          </View>
        </If>
      </View>
    </If>
  );
}
