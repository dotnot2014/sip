/**
 * [INPUT]: depends on nsh primitives (Canvas, cleanup, colorScheme, computed, Image, PanResponder, reduceMotion, signal, Storage, Text, View, type ViewRef, windowSize), globalAudio store, briefingAudio store, briefingVideo store, appStore, sipTts, floatingPlayerPos helpers, formatClock, i18n, SIP_ACCENT/SIP_BACKDROP/SIP_LAYOUT/activeThemePalette/currentThemeId, Icons (ArrowUpRight/Minus/Subtitles/etc.), SipArt (SipSpinner), and SipTooltip
 * [OUTPUT]: exports GlobalMiniPlayer — Two-Tier Studio Precision Card (方案 D) draggable floating mini player supporting both Podcast Episode mode (square cover, subtitle, ArrowUpRight return-to-detail, full-width scrubber with flanking clocks, fixed-width speed pill, -15s/+30s skip, solid accent play/pause) and Daily Briefing mode, collapsing seamlessly into a circular Cover + 60fps Canvas progress ring orb
 * [POS]: Mounted globally in SipShell so podcast and briefing audio persist seamlessly across Learning Assistant and all other Sip views
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  Canvas,
  cleanup,
  colorScheme,
  computed,
  Image,
  PanResponder,
  reduceMotion,
  signal,
  Storage,
  Text,
  View,
  type ViewRef,
  windowSize,
} from "nsh";
import {
  briefingAudioExportDone,
  briefingAudioExporting,
  briefingAudioExportStage,
  briefingAudioSegments,
  currentBriefingSegment,
  exportBriefingAudio,
  isBriefingAudioActive,
  isBriefingAudioPlaying,
  nextBriefingSegment,
  prevBriefingSegment,
  stopBriefingAudio,
  togglePauseBriefingAudio,
} from "../store/briefingAudio";
import { openBriefingPictorial } from "../store/briefingVideo";
import {
  globalAudioBuffering,
  globalAudioDuration,
  globalAudioPlaying,
  globalAudioRate,
  globalAudioResolving,
  globalAudioResolvingMeta,
  globalAudioTime,
  globalEpisode,
  isGlobalEpisodeActive,
  MINI_PLAYER_RATES,
  openGlobalEpisodeDetail,
  seekGlobalEpisode,
  setGlobalAudioRate,
  skipGlobalEpisode,
  stopGlobalEpisode,
  toggleGlobalEpisodePlay,
} from "../store/globalAudio";
import {
  openArticleFromCommand,
  selectChannel,
} from "../store/appStore";
import {
  clampDragFrame,
  clampFloatingPlayerPos,
  commitDragToFloatingPos,
  DEFAULT_FLOATING_PLAYER_POS,
  FLOATING_CARD_EXPANDED_H,
  FLOATING_CARD_EXPANDED_W,
  FLOATING_PLAYER_BORDER,
  FLOATING_PLAYER_COLLAPSED_SIZE,
  FLOATING_PLAYER_MARGIN,
  FLOATING_PLAYER_ORB_SIZE,
  FLOATING_PLAYER_PILL_PAD,
  parseFloatingPlayerPos,
  type FloatingPlayerPos,
} from "../utils/floatingPlayerPos";
import { formatClock } from "../utils/format";
import { t } from "../utils/i18n";
import { sipTts } from "../utils/ttsController";
import {
  activeThemePalette,
  currentThemeId,
  SIP_ACCENT,
  SIP_BACKDROP,
  SIP_LAYOUT,
} from "../utils/tokens";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  Clapperboard,
  Download,
  Headphones,
  Ico,
  Maximize2,
  Minus,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  SkipForward,
  Subtitles,
  X,
} from "./Icons";
import { sipButtonTransition, sipIconPressStyle } from "../utils/motion";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

const MINI_POS_KEY = "sip.briefing.mini.pos.v1";
const MINI_PIN_KEY = "sip.briefing.mini.pinned.v1";
const INNER_MEDALLION_SIZE = 34;

export function GlobalMiniPlayer(props: { walking: () => boolean }) {
  const mode = computed<"episode" | "briefing" | null>(() => {
    if (isGlobalEpisodeActive()) return "episode";
    if (isBriefingAudioActive()) return "briefing";
    return null;
  });

  const posState = signal<{ pos: FloatingPlayerPos; custom: boolean }>({
    pos: DEFAULT_FLOATING_PLAYER_POS,
    custom: false,
  });
  const expanded = signal(true);
  const orbHovered = signal(false);
  const draggingPos = signal(false);
  const dragLivePos = signal<{ left: number; bottom: number } | null>(null);
  const seekDragIndex = signal<number | null>(null);
  const seekDragFrac = signal<number | null>(null);
  const brokenImgUrl = signal("");

  let pillRef: ViewRef | null = null;
  let hydrated = false;
  let seekDragging = false;
  let seekTrackW = 0;
  let seekStartX = 0;
  let suppressPressUntil = 0;
  let dragOriginLeft = 0;
  let dragOriginBottom = 0;
  let dragBoxW = FLOATING_PLAYER_COLLAPSED_SIZE;
  let dragBoxH = FLOATING_PLAYER_COLLAPSED_SIZE;

  if (!hydrated) {
    hydrated = true;
    try {
      void Storage.getItem(MINI_POS_KEY)
        .then((raw) => {
          posState.set(parseFloatingPlayerPos(raw));
        })
        .catch(() => {});
      void Storage.getItem(MINI_PIN_KEY)
        .then((raw) => {
          if (raw === "0") expanded.set(false);
          else if (raw === "1") expanded.set(true);
        })
        .catch(() => {});
    } catch {
      // Ignore in headless environments without Storage
    }
  }

  cleanup(() => {
    dragLivePos.set(null);
    draggingPos.set(false);
    seekDragIndex.set(null);
    seekDragFrac.set(null);
    seekDragging = false;
    pillRef = null;
  });

  const topSafeMargin = SIP_LAYOUT.TITLEBAR_SAFE_H + 8;

  const viewport = () => {
    const ws = windowSize();
    return {
      width: Math.max(360, ws.width || 1280),
      height: Math.max(320, ws.height || 820),
    };
  };

  // Briefing derived state
  const segments = () => briefingAudioSegments();
  const total = () => segments().length;
  const idx = () => Math.max(0, Math.min(sipTts.index(), Math.max(0, total() - 1)));
  const displayIdx = () => seekDragIndex() ?? idx();
  const displaySegment = () => {
    const list = segments();
    if (list.length === 0) return currentBriefingSegment();
    return list[Math.max(0, Math.min(displayIdx(), list.length - 1))] ?? currentBriefingSegment();
  };

  // Shared active state across episode & briefing
  const isEpisode = () => mode() === "episode";
  const loading = () =>
    isEpisode() ? (globalAudioResolving() || globalAudioBuffering()) : sipTts.state() === "loading";
  const playing = () =>
    isEpisode() ? (globalAudioPlaying() && !globalAudioResolving()) : isBriefingAudioPlaying();

  const epDur = () => Math.max(0, globalAudioDuration() || globalEpisode()?.durationSec || 0);
  const epDisplayTime = () => {
    const frac = seekDragFrac();
    if (frac !== null && epDur() > 0) return frac * epDur();
    return globalAudioTime();
  };

  const progressFraction = () => {
    if (isEpisode()) {
      const frac = seekDragFrac();
      if (frac !== null) return frac;
      const d = epDur();
      if (d <= 0) return 0;
      return Math.min(1, Math.max(0, globalAudioTime() / d));
    }
    const tCount = total();
    if (tCount <= 0) return 0;
    return Math.min(1, Math.max(0, (displayIdx() + 1) / tCount));
  };

  const cardWidth = () =>
    Math.min(FLOATING_CARD_EXPANDED_W, Math.max(300, viewport().width - FLOATING_PLAYER_MARGIN * 2));
  const currentBox = () => ({
    width: expanded() ? cardWidth() : FLOATING_PLAYER_COLLAPSED_SIZE,
    height: expanded() ? FLOATING_CARD_EXPANDED_H : FLOATING_PLAYER_COLLAPSED_SIZE,
  });

  const clampedPos = () => {
    const st = posState();
    const effectiveBottom = !st.custom && props.walking() ? 94 : st.pos.bottomY;
    const effectivePos: FloatingPlayerPos = {
      ...st.pos,
      bottomY: effectiveBottom,
    };
    return clampFloatingPlayerPos(effectivePos, viewport(), currentBox(), {
      margin: FLOATING_PLAYER_MARGIN,
      topSafeMargin,
    });
  };

  const setExpandedAnimated = (next: boolean) => {
    if (expanded() === next) return;
    if (!reduceMotion()) {
      pillRef?.animateLayout({
        type: "spring",
        stiffness: 360,
        damping: 36,
        mass: 1,
      });
    }
    expanded.set(next);
    try {
      void Storage.setItem(MINI_PIN_KEY, next ? "1" : "0").catch(() => {});
    } catch {
      // Ignore in headless environments without Storage
    }
  };

  const jumpToCurrentTarget = () => {
    if (Date.now() < suppressPressUntil) return;
    if (isEpisode()) {
      void openGlobalEpisodeDetail();
      return;
    }
    const seg = currentBriefingSegment();
    if (seg?.articleId) {
      sipTts.pause();
      void openArticleFromCommand(seg.articleId);
      return;
    }
    void selectChannel({ mode: "recommend", label: "今日细品" });
  };

  const handleTogglePlay = () => {
    if (Date.now() < suppressPressUntil) return;
    if (isEpisode()) {
      toggleGlobalEpisodePlay();
      return;
    }
    togglePauseBriefingAudio();
  };

  const handleOrbPress = () => {
    if (Date.now() < suppressPressUntil) return;
    setExpandedAnimated(true);
  };

  const posPan = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponderCapture: (_e, g) =>
      !seekDragging && Math.hypot(g.dx, g.dy) >= 5,
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
    onPanResponderGrant: () => {
      const box = currentBox();
      dragBoxW = box.width;
      dragBoxH = box.height;
      const resolved = clampedPos();
      dragOriginLeft = resolved.left;
      dragOriginBottom = resolved.bottomY;
      suppressPressUntil = Date.now() + 260;
      draggingPos.set(true);
      dragLivePos.set({ left: dragOriginLeft, bottom: dragOriginBottom });
    },
    onPanResponderMove: (_e, g) => {
      const frame = clampDragFrame(
        dragOriginLeft + g.dx,
        dragOriginBottom - g.dy,
        viewport(),
        { width: dragBoxW, height: dragBoxH },
        { margin: FLOATING_PLAYER_MARGIN, topSafeMargin }
      );
      dragLivePos.set(frame);
    },
    onPanResponderRelease: () => {
      const frame = dragLivePos() ?? {
        left: dragOriginLeft,
        bottom: dragOriginBottom,
      };
      const nextPos = commitDragToFloatingPos(
        frame,
        viewport(),
        { width: dragBoxW, height: dragBoxH },
        { margin: FLOATING_PLAYER_MARGIN, topSafeMargin }
      );
      posState.set({ pos: nextPos, custom: true });
      try {
        void Storage.setItem(MINI_POS_KEY, JSON.stringify(nextPos)).catch(() => {});
      } catch {
        // Ignore in headless environments without Storage
      }
      dragLivePos.set(null);
      draggingPos.set(false);
      suppressPressUntil = Date.now() + 220;
    },
    onPanResponderTerminate: () => {
      const frame = dragLivePos();
      if (frame) {
        const nextPos = commitDragToFloatingPos(
          frame,
          viewport(),
          { width: dragBoxW, height: dragBoxH },
          { margin: FLOATING_PLAYER_MARGIN, topSafeMargin }
        );
        posState.set({ pos: nextPos, custom: true });
        try {
          void Storage.setItem(MINI_POS_KEY, JSON.stringify(nextPos)).catch(() => {});
        } catch {
          // Ignore in headless environments without Storage
        }
      }
      dragLivePos.set(null);
      draggingPos.set(false);
      suppressPressUntil = Date.now() + 220;
    },
  });

  const xToSegmentIndex = (x: number): number => {
    const tCount = total();
    if (tCount <= 1 || seekTrackW <= 0) return 0;
    const frac = Math.min(1, Math.max(0, x / seekTrackW));
    return Math.round(frac * (tCount - 1));
  };

  const xToFraction = (x: number): number => {
    if (seekTrackW <= 0) return 0;
    return Math.min(1, Math.max(0, x / seekTrackW));
  };

  const seekPan = PanResponder.create({
    onStartShouldSetPanResponder: () =>
      expanded() && (isEpisode() ? epDur() > 0 : total() > 1),
    onMoveShouldSetPanResponder: () =>
      expanded() && (isEpisode() ? epDur() > 0 : total() > 1),
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
    onPanResponderGrant: (e) => {
      seekDragging = true;
      seekStartX = e.nativeEvent.locationX;
      if (isEpisode()) seekDragFrac.set(xToFraction(seekStartX));
      else seekDragIndex.set(xToSegmentIndex(seekStartX));
    },
    onPanResponderMove: (_e, g) => {
      if (isEpisode()) seekDragFrac.set(xToFraction(seekStartX + g.dx));
      else seekDragIndex.set(xToSegmentIndex(seekStartX + g.dx));
    },
    onPanResponderRelease: () => {
      if (isEpisode()) {
        const frac = seekDragFrac();
        seekDragFrac.set(null);
        seekDragging = false;
        suppressPressUntil = Date.now() + 180;
        if (frac !== null && epDur() > 0) seekGlobalEpisode(frac * epDur());
      } else {
        const target = seekDragIndex();
        seekDragIndex.set(null);
        seekDragging = false;
        suppressPressUntil = Date.now() + 180;
        if (target !== null) sipTts.seek(target);
      }
    },
    onPanResponderTerminate: () => {
      seekDragIndex.set(null);
      seekDragFrac.set(null);
      seekDragging = false;
    },
  });

  const activeImage = () => {
    const img = isEpisode()
      ? (globalEpisode()?.cover?.trim() || globalAudioResolvingMeta()?.cover?.trim())
      : displaySegment()?.image?.trim();
    if (!img || img === brokenImgUrl()) return "";
    return img;
  };

  const hasCover = () => Boolean(activeImage());

  const titleLabel = () => {
    if (isEpisode()) {
      const ep = globalEpisode();
      if (ep) return ep.titleZh || ep.title || "";
      return globalAudioResolvingMeta()?.title || t("player.loadingEpisode");
    }
    return displaySegment()?.label || "正在播报今日细品…";
  };

  const subtitleLabel = () => {
    if (isEpisode()) {
      return globalEpisode()?.showTitle?.trim() || "播客音频";
    }
    const seg = displaySegment();
    return [seg?.tag || "今日细品", seg?.sourceName].filter(Boolean).join(" · ");
  };

  const cycleEpisodeRate = () => {
    if (Date.now() < suppressPressUntil) return;
    const cur = globalAudioRate();
    const curIdx = MINI_PLAYER_RATES.findIndex((r) => Math.abs(r - cur) < 0.05);
    const next = MINI_PLAYER_RATES[(curIdx + 1) % MINI_PLAYER_RATES.length] ?? 1;
    setGlobalAudioRate(next);
  };

  const rateLabel = () => `${globalAudioRate()}x`;

  const orbOverlayBg = () => {
    if (!hasCover()) return "transparent";
    if (loading()) return "rgba(14, 14, 18, 0.48)";
    if (orbHovered()) return "rgba(14, 14, 18, 0.54)";
    if (playing()) return "rgba(14, 14, 18, 0.14)";
    return "rgba(14, 14, 18, 0.44)";
  };

  const controlsTooltipDisabled = () => !expanded() || draggingPos();

  const iconBtnClass =
    "w-[26px] h-[26px] rounded-full items-center justify-center hover:bg-accent active:opacity-75";

  return (
    <If when={mode() !== null}>
      <View
        ref={(el) => {
          pillRef = el;
        }}
        testID={isEpisode() ? "global-mini-player" : "briefing-mini-player"}
        macos={SIP_BACKDROP.popover}
        {...posPan.panHandlers}
        style={(() => {
          const live = dragLivePos();
          const side = posState().pos.side;
          const clamped = clampedPos();
          const exp = expanded();
          return {
            ...(live
              ? { left: live.left, bottom: live.bottom }
              : side === "left"
                ? { left: clamped.edgeX, bottom: clamped.bottomY }
                : { right: clamped.edgeX, bottom: clamped.bottomY }),
            boxSizing: "border-box",
            width: exp ? cardWidth() : FLOATING_PLAYER_COLLAPSED_SIZE,
            height: exp ? FLOATING_CARD_EXPANDED_H : FLOATING_PLAYER_COLLAPSED_SIZE,
            borderRadius: exp ? 18 : FLOATING_PLAYER_COLLAPSED_SIZE / 2,
            paddingHorizontal: exp ? 14 : FLOATING_PLAYER_PILL_PAD,
            paddingVertical: exp ? 11 : FLOATING_PLAYER_PILL_PAD,
            borderWidth: FLOATING_PLAYER_BORDER,
            cursor: draggingPos() ? "grabbing" : "grab",
          };
        })()}
        class={
          draggingPos()
            ? "absolute z-40 border-sip-dot/28 bg-popover/95 shadow-2xl justify-center"
            : "absolute z-40 border-border/80 bg-popover/95 shadow-2xl justify-center"
        }
      >
        <If
          when={expanded()}
          else={
            /* Collapsed: Circular Cover + 60fps Canvas Progress Ring Orb */
            <View
              testID={isEpisode() ? "global-mini-orb" : "briefing-mini-toggle"}
              onPress={handleOrbPress}
              onMouseEnter={() => orbHovered.set(true)}
              onMouseLeave={() => orbHovered.set(false)}
              role="button"
              accessibilityLabel={isEpisode() ? "展开精听卡" : "展开早报播控卡"}
              tooltip={
                <SipTooltip
                  label={() => {
                    const label = titleLabel();
                    return label ? `展开 · ${label}` : "展开播控卡";
                  }}
                  placement="top"
                  disabled={draggingPos}
                />
              }
              style={{
                width: FLOATING_PLAYER_ORB_SIZE,
                height: FLOATING_PLAYER_ORB_SIZE,
                cursor: draggingPos() ? "grabbing" : "pointer",
              }}
              class="rounded-full items-center justify-center relative active:opacity-80"
            >
              <Canvas
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: FLOATING_PLAYER_ORB_SIZE,
                  height: FLOATING_PLAYER_ORB_SIZE,
                  pointerEvents: "none",
                }}
                draw={(cx) => {
                  void currentThemeId();
                  const scheme = colorScheme();
                  const dragging = draggingPos();
                  const frac = progressFraction();
                  const accent = SIP_ACCENT.mark;
                  const size = FLOATING_PLAYER_ORB_SIZE;
                  const c = size / 2;
                  const r = 19.5;

                  cx.clearRect(0, 0, size, size);
                  cx.lineCap = "round";
                  cx.lineWidth = dragging ? 2.4 : 2.1;

                  cx.strokeStyle =
                    scheme === "dark"
                      ? dragging
                        ? "rgba(255, 255, 255, 0.28)"
                        : "rgba(255, 255, 255, 0.14)"
                      : dragging
                        ? "rgba(20, 22, 26, 0.24)"
                        : "rgba(20, 22, 26, 0.12)";
                  cx.beginPath();
                  cx.arc(c, c, r, 0, Math.PI * 2);
                  cx.stroke();

                  if (frac > 0) {
                    cx.strokeStyle = accent;
                    cx.beginPath();
                    cx.arc(c, c, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
                    cx.stroke();
                  }
                }}
              />

              <View
                style={{ width: INNER_MEDALLION_SIZE, height: INNER_MEDALLION_SIZE }}
                class="rounded-full overflow-hidden items-center justify-center relative bg-primary"
              >
                <If when={hasCover()}>
                  <Image
                    src={activeImage()}
                    onError={() => brokenImgUrl.set(activeImage())}
                    style={{
                      width: INNER_MEDALLION_SIZE,
                      height: INNER_MEDALLION_SIZE,
                      objectFit: "cover",
                    }}
                  />
                </If>
                <View
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: INNER_MEDALLION_SIZE,
                    height: INNER_MEDALLION_SIZE,
                    backgroundColor: orbOverlayBg(),
                    transitionProperty: reduceMotion() ? "none" : "background-color, opacity",
                    transitionDuration: 140,
                  }}
                  class="items-center justify-center"
                >
                  <If
                    when={loading()}
                    else={
                      <If
                        when={orbHovered()}
                        else={
                          <If
                            when={playing()}
                            else={
                              <Ico
                                icon={Play}
                                size={13.5}
                                class={hasCover() ? "text-white" : "text-primary-foreground"}
                              />
                            }
                          >
                            <If when={!hasCover()}>
                              <Ico
                                icon={Headphones}
                                size={14}
                                class="text-primary-foreground"
                              />
                            </If>
                          </If>
                        }
                      >
                        <Ico
                          icon={Maximize2}
                          size={13}
                          class={hasCover() ? "text-white" : "text-primary-foreground"}
                        />
                      </If>
                    }
                  >
                    <SipSpinner
                      size={14}
                      color={hasCover() ? "#FFFFFF" : activeThemePalette(colorScheme()).btnFg}
                    />
                  </If>
                </View>
              </View>
            </View>
          }
        >
          {/* Expanded: Two-Tier Studio Precision Card (方案 D) */}
          <View class="flex-1 justify-between gap-1.5">
            {/* Tier 1: Square Cover + Title/Subtitle + ArrowUpRight / Minus / X */}
            <View class="flex-row items-center gap-2.5">
              <View
                role="button"
                onPress={jumpToCurrentTarget}
                accessibilityLabel={isEpisode() ? t("player.backToDetail") : "打开原文"}
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 9,
                  flexShrink: 0,
                  overflow: "hidden",
                  cursor: draggingPos() ? "grabbing" : "pointer",
                }}
                class="bg-secondary border border-border/55 items-center justify-center active:opacity-80"
              >
                <If
                  when={hasCover()}
                  else={
                    <Ico
                      icon={isEpisode() ? Headphones : BookOpen}
                      size={18}
                      class="text-muted-foreground"
                    />
                  }
                >
                  <Image
                    src={activeImage()}
                    onError={() => brokenImgUrl.set(activeImage())}
                    style={{ width: 42, height: 42, objectFit: "cover" }}
                  />
                </If>
              </View>

              <View
                role="button"
                onPress={jumpToCurrentTarget}
                style={{ cursor: draggingPos() ? "grabbing" : "pointer", minWidth: 0 }}
                class="flex-1 gap-0.5 hover:opacity-75 active:opacity-60"
              >
                <Text class="text-[13px] leading-[18px] font-semibold text-foreground line-clamp-1">
                  {titleLabel()}
                </Text>
                <Text class="text-[11px] leading-[15px] text-muted-foreground line-clamp-1">
                  {subtitleLabel()}
                </Text>
              </View>

              <View class="flex-row items-center gap-0.5 self-start" style={{ flexShrink: 0 }}>
                <View
                  testID={isEpisode() ? "global-mini-jump" : "briefing-mini-jump"}
                  onPress={jumpToCurrentTarget}
                  role="button"
                  accessibilityLabel={
                    isEpisode()
                      ? t("player.backToDetail")
                      : currentBriefingSegment()?.articleId
                        ? "暂停并阅读原文"
                        : "打开今日细品"
                  }
                  tooltip={
                    <SipTooltip
                      label={() =>
                        isEpisode()
                          ? t("player.backToDetail")
                          : currentBriefingSegment()?.articleId
                            ? "暂停并阅读原文"
                            : "打开今日细品"
                      }
                      placement="top"
                      disabled={controlsTooltipDisabled}
                    />
                  }
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="w-[26px] h-[26px] rounded-full items-center justify-center hover:bg-sip-dot/12 active:opacity-75"
                >
                  <Ico icon={ArrowUpRight} size={14} class={SIP_ACCENT.text} />
                </View>

                <View
                  testID={isEpisode() ? "global-mini-collapse" : "briefing-mini-collapse"}
                  onPress={() => setExpandedAnimated(false)}
                  role="button"
                  accessibilityLabel="收起为悬浮球"
                  tooltip={<SipTooltip label="收起为悬浮球" placement="top" disabled={controlsTooltipDisabled} />}
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class={iconBtnClass}
                >
                  <Ico icon={Minus} size={14} class="text-muted-foreground" />
                </View>

                <View
                  testID={isEpisode() ? "global-mini-close" : "briefing-mini-close"}
                  onPress={() => {
                    if (isEpisode()) stopGlobalEpisode();
                    else stopBriefingAudio();
                  }}
                  role="button"
                  accessibilityLabel={isEpisode() ? t("player.stopEpisode") : "停止早报"}
                  tooltip={
                    <SipTooltip
                      label={() => (isEpisode() ? t("player.stopEpisode") : "停止早报")}
                      placement="top"
                      disabled={controlsTooltipDisabled}
                    />
                  }
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class={iconBtnClass}
                >
                  <Ico icon={X} size={13.5} class="text-muted-foreground" />
                </View>
              </View>
            </View>

            {/* Tier 2: Full-Width Precision Scrubber + Flanking Clocks */}
            <View class="flex-row items-center gap-2">
              <Text
                style={{ width: 46, flexShrink: 0 }}
                class="text-[10.5px] leading-[14px] tabular-nums text-muted-foreground"
              >
                {isEpisode()
                  ? formatClock(epDisplayTime())
                  : `${displayIdx() + 1}/${Math.max(1, total())}`}
              </Text>

              <View
                testID={isEpisode() ? "global-mini-seek" : "briefing-mini-seek"}
                role="adjustable"
                accessibilityLabel={isEpisode() ? "播客播放进度" : "早报播报段落进度"}
                accessibilityValue={
                  isEpisode()
                    ? { min: 0, max: Math.max(1, Math.round(epDur())), now: Math.round(epDisplayTime()) }
                    : { min: 1, max: Math.max(1, total()), now: displayIdx() + 1 }
                }
                tooltip={
                  <SipTooltip
                    label={() =>
                      isEpisode()
                        ? `${formatClock(epDisplayTime())} / ${epDur() > 0 ? formatClock(epDur()) : "--:--"}`
                        : `第 ${displayIdx() + 1}/${Math.max(1, total())} 段${total() > 1 ? " · 拖动切换" : ""}`
                    }
                    placement="top"
                    disabled={controlsTooltipDisabled}
                  />
                }
                {...seekPan.panHandlers}
                onLayout={(e) => {
                  seekTrackW = e.bounds.size.width;
                }}
                style={{
                  cursor: (isEpisode() ? epDur() > 0 : total() > 1) ? "pointer" : "default",
                }}
                class="flex-1 py-1.5 justify-center"
              >
                <View class="h-[4px] rounded-full bg-border/85 overflow-hidden">
                  <View
                    class={`h-full rounded-full ${SIP_ACCENT.dotBg}`}
                    style={{ width: `${Math.round(progressFraction() * 100)}%` }}
                  />
                </View>
              </View>

              <Text
                style={{ width: 46, flexShrink: 0, textAlign: "right" }}
                class="text-[10.5px] leading-[14px] tabular-nums text-muted-foreground line-clamp-1"
              >
                {isEpisode()
                  ? epDur() > 0
                    ? formatClock(epDur())
                    : "--:--"
                  : `共 ${Math.max(1, total())} 段`}
              </Text>
            </View>

            {/* Tier 3: Balanced 3-Column Transport */}
            <If
              when={isEpisode()}
              else={
                <View class="flex-row items-center">
                  <View class="flex-1 flex-row items-center gap-1">
                    <View
                      testID="briefing-mini-pictorial"
                      onPress={() => {
                        if (Date.now() < suppressPressUntil) return;
                        openBriefingPictorial();
                      }}
                      role="button"
                      accessibilityLabel="打开实时画报模式"
                      tooltip={<SipTooltip label="实时画报模式" placement="top" disabled={controlsTooltipDisabled} />}
                      activeStyle={sipIconPressStyle(false)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class={iconBtnClass}
                    >
                      <Ico icon={Clapperboard} size={13.5} class="text-muted-foreground" />
                    </View>

                    <View
                      testID="briefing-mini-download"
                      onPress={() => {
                        if (Date.now() < suppressPressUntil) return;
                        void exportBriefingAudio();
                      }}
                      role="button"
                      accessibilityLabel={
                        briefingAudioExporting()
                          ? "取消下载早报音频"
                          : briefingAudioExportDone()
                            ? "已保存早报音频"
                            : "下载完整早报音频"
                      }
                      tooltip={
                        <SipTooltip
                          label={() =>
                            briefingAudioExporting()
                              ? `${briefingAudioExportStage() || "正在生成…"}（点击取消）`
                              : briefingAudioExportDone()
                                ? "已保存至「下载」"
                                : "下载完整早报音频"
                          }
                          placement="top"
                          disabled={controlsTooltipDisabled}
                        />
                      }
                      activeStyle={sipIconPressStyle(false)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class={iconBtnClass}
                    >
                      <If
                        when={briefingAudioExporting()}
                        else={
                          <If
                            when={briefingAudioExportDone()}
                            else={<Ico icon={Download} size={13.5} class="text-muted-foreground" />}
                          >
                            <Ico icon={Check} size={13.5} class="text-emerald-600 dark:text-emerald-400" />
                          </If>
                        }
                      >
                        <SipSpinner size={12.5} />
                      </If>
                    </View>
                  </View>

                  <View class="flex-row items-center gap-2.5">
                    <View
                      testID="briefing-mini-prev"
                      onPress={prevBriefingSegment}
                      role="button"
                      accessibilityLabel="上一条"
                      tooltip={<SipTooltip label="上一条" placement="top" disabled={controlsTooltipDisabled} />}
                      activeStyle={sipIconPressStyle(idx() <= 0)}
                      style={{
                        cursor: idx() > 0 ? "pointer" : "default",
                        opacity: idx() > 0 ? 1 : 0.35,
                        ...sipButtonTransition(),
                      }}
                      class="w-[28px] h-[28px] rounded-full items-center justify-center hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={SkipBack} size={14} class="text-foreground" />
                    </View>

                    <View
                      testID="briefing-mini-toggle"
                      onPress={handleTogglePlay}
                      role="button"
                      accessibilityLabel={loading() ? "正在加载早报" : playing() ? "暂停早报" : "继续播报"}
                      tooltip={
                        <SipTooltip
                          label={() => (loading() ? "正在准备…" : playing() ? "暂停" : "继续播报")}
                          placement="top"
                          disabled={controlsTooltipDisabled}
                        />
                      }
                      activeStyle={sipIconPressStyle(false)}
                      style={{
                        width: 34,
                        height: 34,
                        backgroundColor: SIP_ACCENT.mark,
                        cursor: "pointer",
                        ...sipButtonTransition(),
                      }}
                      class="rounded-full items-center justify-center hover:opacity-90 active:opacity-75"
                    >
                      <If
                        when={loading()}
                        else={
                          <Ico
                            icon={playing() ? Pause : Play}
                            size={14}
                            class="text-white"
                          />
                        }
                      >
                        <SipSpinner size={14} color="#FFFFFF" />
                      </If>
                    </View>

                    <View
                      testID="briefing-mini-next"
                      onPress={nextBriefingSegment}
                      role="button"
                      accessibilityLabel="下一条"
                      tooltip={<SipTooltip label="下一条" placement="top" disabled={controlsTooltipDisabled} />}
                      activeStyle={sipIconPressStyle(idx() + 1 >= total())}
                      style={{
                        cursor: idx() + 1 < total() ? "pointer" : "default",
                        opacity: idx() + 1 < total() ? 1 : 0.35,
                        ...sipButtonTransition(),
                      }}
                      class="w-[28px] h-[28px] rounded-full items-center justify-center hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={SkipForward} size={14} class="text-foreground" />
                    </View>
                  </View>

                  <View class="flex-1 flex-row items-center justify-end">
                    <View
                      onPress={jumpToCurrentTarget}
                      role="button"
                      accessibilityLabel="查看原文"
                      tooltip={<SipTooltip label="查看原文" placement="top" disabled={controlsTooltipDisabled} />}
                      activeStyle={sipIconPressStyle(false)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class={iconBtnClass}
                    >
                      <Ico icon={BookOpen} size={13.5} class="text-muted-foreground" />
                    </View>
                  </View>
                </View>
              }
            >
              <View class="flex-row items-center">
                <View class="flex-1 flex-row items-center">
                  <View
                    testID="global-mini-rate"
                    onPress={cycleEpisodeRate}
                    role="button"
                    accessibilityLabel={t("player.playbackSpeed")}
                    tooltip={
                      <SipTooltip
                        label={() => `${t("player.playbackSpeed")} · ${rateLabel()}`}
                        placement="top"
                        disabled={controlsTooltipDisabled}
                      />
                    }
                    activeStyle={sipIconPressStyle(false)}
                    style={{
                      minWidth: 44,
                      height: 24,
                      paddingHorizontal: 8,
                      cursor: "pointer",
                      ...sipButtonTransition(),
                    }}
                    class="rounded-full border border-border bg-secondary/75 items-center justify-center hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[11px] font-semibold text-foreground tabular-nums">
                      {rateLabel()}
                    </Text>
                  </View>
                </View>

                <View class="flex-row items-center gap-2.5">
                  <View
                    testID="global-mini-back15"
                    onPress={() => skipGlobalEpisode(-15)}
                    role="button"
                    accessibilityLabel={t("player.skipBack15")}
                    tooltip={<SipTooltip label={() => t("player.skipBack15")} placement="top" disabled={controlsTooltipDisabled} />}
                    activeStyle={sipIconPressStyle(false)}
                    style={{ cursor: "pointer", ...sipButtonTransition() }}
                    class="w-[28px] h-[28px] rounded-full items-center justify-center hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={RotateCcw} size={14} class="text-foreground" />
                  </View>

                  <View
                    testID="global-mini-toggle"
                    onPress={handleTogglePlay}
                    role="button"
                    accessibilityLabel={loading() ? "正在缓冲音频" : playing() ? "暂停" : "继续播放"}
                    tooltip={
                      <SipTooltip
                        label={() => (loading() ? "正在缓冲…" : playing() ? "暂停" : "继续播放")}
                        placement="top"
                        disabled={controlsTooltipDisabled}
                      />
                    }
                    activeStyle={sipIconPressStyle(false)}
                    style={{
                      width: 34,
                      height: 34,
                      backgroundColor: SIP_ACCENT.mark,
                      cursor: "pointer",
                      ...sipButtonTransition(),
                    }}
                    class="rounded-full items-center justify-center hover:opacity-90 active:opacity-75"
                  >
                    <If
                      when={loading()}
                      else={
                        <Ico
                          icon={playing() ? Pause : Play}
                          size={14}
                          class="text-white"
                        />
                      }
                    >
                      <SipSpinner size={14} color="#FFFFFF" />
                    </If>
                  </View>

                  <View
                    testID="global-mini-fwd30"
                    onPress={() => skipGlobalEpisode(30)}
                    role="button"
                    accessibilityLabel={t("player.skipForward30")}
                    tooltip={<SipTooltip label={() => t("player.skipForward30")} placement="top" disabled={controlsTooltipDisabled} />}
                    activeStyle={sipIconPressStyle(false)}
                    style={{ cursor: "pointer", ...sipButtonTransition() }}
                    class="w-[28px] h-[28px] rounded-full items-center justify-center hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={RotateCw} size={14} class="text-foreground" />
                  </View>
                </View>

                <View class="flex-1 flex-row items-center justify-end">
                  <View
                    onPress={jumpToCurrentTarget}
                    role="button"
                    accessibilityLabel="查看字幕与精读"
                    tooltip={<SipTooltip label="查看字幕与精读" placement="top" disabled={controlsTooltipDisabled} />}
                    activeStyle={sipIconPressStyle(false)}
                    style={{ cursor: "pointer", ...sipButtonTransition() }}
                    class={iconBtnClass}
                  >
                    <Ico icon={Subtitles} size={14} class="text-muted-foreground" />
                  </View>
                </View>
              </View>
            </If>
          </View>
        </If>
      </View>
    </If>
  );
}
