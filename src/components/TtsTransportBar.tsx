/**
 * [INPUT]: ttsCatalog 提供系统音色。depends on nsh primitives (cleanup, PanResponder, signal, Text, View), appStore, ttsCatalog, ttsController, Icons, PlaybackControls, Popup, SipSpinner, SipTooltip, TtsVoicePopover
 * [OUTPUT]: 可选连播开关与随机下一篇按钮；状态提示可点击定位。 exports TtsTransportBar zero-jitter unified read-aloud bar with sentence slider (drag preview, release commit), paused seeking, permanent follow/locate control, speech spotlight toggle, sleep timer popup (15/30/60/end-of-chapter/custom), searchable voice picker, and live rate switching
 * [POS]: Shared read-aloud transport bar mounted in BookReaderWorkspace, ArticleReader, and DeepReader
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, PanResponder, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { notify, openSettingsPage, updateSipTypography } from "../store/appStore";
import { loadSystemVoices, systemVoices, formatTtsVoiceLabel, type TtsProfile } from "../utils/ttsCatalog";
import { sipTts } from "../utils/ttsController";
import { sipButtonTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { SIP_ACCENT, SIP_BACKDROP } from "../utils/tokens";
import {
  Clock,
  Compass,
  Eye,
  Headphones,
  Ico,
  Pause,
  Play,
  RotateCcw,
  Settings,
  Shuffle,
  SkipBack,
  SkipForward,
  Square,
  X,
} from "./Icons";
import { RateMenu } from "./PlaybackControls";
import { Popup, popupAnchor } from "./Popup";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";
import { TtsVoicePopover } from "./TtsVoicePopover";

export interface TtsTransportBarProps {
  /** Compact layout for side-panel readers like DeepReader */
  compact?: boolean;
  /** Optional custom macOS HUD backdrop (e.g. inside BookReaderWorkspace) */
  hudBackdrop?: boolean;
  /** Called when user clicks close/stop */
  onClose: () => void;
  /** Called when user clicks Locate/Return-to-reading */
  onLocate?: () => void;
  /** Optional "Read from current page" action (shown when user browsed away) */
  onReadFromHere?: () => void;
  /** Called when user clicks Restart from beginning */
  onRestart?: () => void;
  /** Optional callback after selecting a new voice profile */
  onProfileChange?: (profile: TtsProfile) => void;
  /** Optional helper hint on the right side of the status row (clicking it calls onLocate) */
  statusHint?: string;
  /** Optional auto-continue toggle: after finishing, jump to a random next item */
  autoNext?: () => boolean;
  onToggleAutoNext?: () => void;
  /** Optional "next item" action (skip the rest and continue with the next article) */
  onNextItem?: () => void;
  /** Optional speech spotlight state and toggle callback */
  spotlight?: () => boolean;
  onToggleSpotlight?: () => void;
}

function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function TtsTransportBar(props: TtsTransportBarProps) {
  const voiceAnchor = popupAnchor();
  const sleepAnchor = popupAnchor();
  const voiceOpen = signal(false);
  const sleepOpen = signal(false);
  const customMinutes = signal("25");
  const dragIndex = signal<number | null>(null);
  let trackWidth = 0;
  let dragStartX = 0;

  const sleepBadge = () => {
    const mode = sipTts.sleepMode();
    if (mode === "endOfChapter") return "本章";
    const rem = sipTts.sleepRemainingSec();
    if (mode === "minutes" && rem !== null) return formatCountdown(rem);
    return "";
  };

  const total = () => sipTts.items().length;
  const currentIdx = () => {
    const t = total();
    if (t <= 0) return 0;
    return Math.max(0, Math.min(sipTts.index(), t - 1));
  };
  const displayIdx = () => dragIndex() ?? currentIdx();

  const state = () => sipTts.state();
  const isRunning = () => state() === "playing" || state() === "loading";
  const isLoading = () => state() === "loading";

  const statusText = () => {
    switch (state()) {
      case "loading":
        return "准备中";
      case "playing":
        return "朗读中";
      case "paused":
        return "已暂停";
      case "error":
        return "重试";
      case "ended":
        return "读完了";
      default:
        return "就绪";
    }
  };

  const voiceLabel = () => {
    const prof = sipTts.profile();
    return formatTtsVoiceLabel(prof.engine, prof.voice, systemVoices());
  };

  const previewFraction = () => {
    const t = total();
    if (t <= 1) return 1;
    return Math.min(1, Math.max(0, displayIdx() / (t - 1)));
  };

  const xToSentenceIndex = (x: number): number => {
    const t = total();
    if (t <= 1 || trackWidth <= 0) return 0;
    const frac = Math.min(1, Math.max(0, x / trackWidth));
    return Math.round(frac * (t - 1));
  };

  const pan = PanResponder.create({
    onStartShouldSetPanResponder: () => total() > 1,
    onPanResponderGrant: (e) => {
      dragStartX = e.nativeEvent.locationX;
      dragIndex.set(xToSentenceIndex(dragStartX));
    },
    onPanResponderMove: (_, g) => {
      dragIndex.set(xToSentenceIndex(dragStartX + g.dx));
    },
    onPanResponderRelease: () => {
      const target = dragIndex();
      dragIndex.set(null);
      if (target !== null) {
        sipTts.seek(target);
      }
    },
    onPanResponderTerminate: () => {
      dragIndex.set(null);
    },
  });

  cleanup(() => {
    dragIndex.set(null);
    voiceOpen.set(false);
    sleepOpen.set(false);
  });

  const iconBtn =
    "w-7 h-7 rounded-md items-center justify-center hover:bg-accent active:opacity-75";

  return (
    <View
      macos={props.hudBackdrop ? SIP_BACKDROP.hud : undefined}
      class={
        props.compact
          ? "px-3 py-2 border-b border-border bg-card/95 gap-1.5"
          : "px-4 py-2 border-b border-border bg-sidebar/90 gap-1.5"
      }
    >
      {/* Row 1: Stable Fixed-Slot Transport Controls (Zero Layout Shift) */}
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-1.5 min-w-0">
          {/* Voice Picker Trigger */}
          <View
            ref={voiceAnchor.ref}
            testID="read-voice"
            role="button"
            accessibilityLabel="切换朗读音色"
            tooltip={<SipTooltip label="切换音色与引擎" disabled={voiceOpen} />}
            style={{ cursor: "pointer" }}
            onPress={() => {
              loadSystemVoices();
              voiceOpen.update((v) => !v);
            }}
            class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-2 h-7 hover:bg-accent active:opacity-75 max-w-[152px]"
          >
            <Ico icon={Headphones} size={12.5} class={SIP_ACCENT.icon} />
            <Text class="text-[11.5px] font-medium text-foreground line-clamp-1">
              {voiceLabel()}
            </Text>
          </View>

          {/* Previous Sentence */}
          <View
            testID="read-prev"
            role="button"
            accessibilityLabel="上一句"
            tooltip={<SipTooltip label="上一句" />}
            activeStyle={sipIconPressStyle(currentIdx() <= 0)}
            style={{
              cursor: currentIdx() <= 0 ? "default" : "pointer",
              opacity: currentIdx() <= 0 ? 0.38 : 1,
              ...sipButtonTransition(),
            }}
            class={iconBtn}
            onPress={() => {
              if (currentIdx() > 0) sipTts.skip(-1);
            }}
          >
            <Ico icon={SkipBack} size={14} class="text-muted-foreground" />
          </View>

          {/* Primary Play / Pause / Retry Button (fixed 32x32 circle: zero jitter) */}
          <View
            testID="read-toggle"
            role="button"
            accessibilityLabel={isRunning() ? "暂停朗读" : "继续朗读"}
            tooltip={
              <SipTooltip
                label={() =>
                  isRunning()
                    ? "暂停"
                    : state() === "ended"
                      ? "重新朗读"
                      : state() === "error"
                        ? "重试"
                        : "继续朗读"
                }
              />
            }
            activeStyle={sipPressStyle(false, 0.92)}
            style={{ cursor: "pointer", ...sipButtonTransition() }}
            class="w-8 h-8 items-center justify-center rounded-full bg-primary hover:opacity-90"
            onPress={() => sipTts.toggle()}
          >
            <If
              when={isLoading()}
              else={
                <Ico
                  icon={
                    isRunning()
                      ? Pause
                      : state() === "ended" || state() === "error"
                        ? RotateCcw
                        : Play
                  }
                  size={14}
                  class="text-primary-foreground"
                />
              }
            >
              <SipSpinner size={13} color="#FAF5EC" />
            </If>
          </View>

          {/* Next Sentence */}
          <View
            testID="read-next"
            role="button"
            accessibilityLabel="下一句"
            tooltip={<SipTooltip label="下一句" />}
            activeStyle={sipIconPressStyle(currentIdx() >= total() - 1)}
            style={{
              cursor: currentIdx() >= total() - 1 ? "default" : "pointer",
              opacity: currentIdx() >= total() - 1 ? 0.38 : 1,
              ...sipButtonTransition(),
            }}
            class={iconBtn}
            onPress={() => {
              if (currentIdx() < total() - 1) sipTts.skip(1);
            }}
          >
            <Ico icon={SkipForward} size={14} class="text-muted-foreground" />
          </View>

          {/* Live Speed Selector */}
          <RateMenu
            rate={sipTts.rate}
            reading
            change={(r) => {
              sipTts.setRate(r);
              void updateSipTypography({ readRate: r });
            }}
          />
        </View>

        {/* Middle (Wide Mode Only): Current Sentence Preview or Error */}
        <If when={!props.compact}>
          <View class="flex-1 min-w-0 px-2">
            <If
              when={Boolean(sipTts.error())}
              else={
                <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                  {sipTts.items()[displayIdx()]?.text ?? ""}
                </Text>
              }
            >
              <Text class="line-clamp-1 text-[11.5px] text-[#B91C1C]">
                {sipTts.error()}
              </Text>
            </If>
          </View>
        </If>

        {/* Right Controls: Spotlight + Sleep Timer + Locate/Follow + Optional Read-Here + Settings + Stop */}
        <View class="flex-row items-center gap-1">
          <If when={Boolean(props.onToggleSpotlight)}>
            <View
              testID="read-spotlight"
              role="button"
              accessibilityLabel="聚光灯听书模式"
              tooltip={
                <SipTooltip
                  label={() => (props.spotlight?.() ? "关闭聚光灯模式" : "聚光灯模式（柔暗非当前段落）")}
                />
              }
              style={{ cursor: "pointer" }}
              class={
                props.spotlight?.()
                  ? "w-7 h-7 rounded-md items-center justify-center bg-sip-dot/12 hover:bg-sip-dot/20 active:opacity-75"
                  : iconBtn
              }
              onPress={() => props.onToggleSpotlight?.()}
            >
              <Ico
                icon={Eye}
                size={14}
                class={props.spotlight?.() ? SIP_ACCENT.icon : "text-muted-foreground"}
              />
            </View>
          </If>

          {/* Sleep Timer Trigger */}
          <View
            ref={sleepAnchor.ref}
            testID="read-sleep"
            role="button"
            accessibilityLabel="睡眠定时"
            tooltip={<SipTooltip label="睡眠定时" disabled={sleepOpen} />}
            style={{ cursor: "pointer" }}
            class={
              sleepBadge()
                ? "h-7 px-1.5 rounded-md flex-row items-center gap-1 bg-sip-dot/12 hover:bg-sip-dot/20 active:opacity-75"
                : iconBtn
            }
            onPress={() => sleepOpen.update((v) => !v)}
          >
            <Ico
              icon={Clock}
              size={13.5}
              class={sleepBadge() ? SIP_ACCENT.icon : "text-muted-foreground"}
            />
            <If when={Boolean(sleepBadge())}>
              <Text
                class={`text-[10.5px] font-medium ${SIP_ACCENT.text}`}
                style={{ fontVariant: ["tabular-nums"] }}
              >
                {sleepBadge()}
              </Text>
            </If>
          </View>

          {/* Permanent Follow / Locate Control (never shifts layout) */}
          <View
            testID="read-follow"
            role="button"
            accessibilityLabel={sipTts.follow() ? "正在跟随朗读" : "定位到当前朗读句"}
            tooltip={
              <SipTooltip
                label={() =>
                  sipTts.follow() ? "正在跟随（手动滚动自动解除）" : "回到朗读处并恢复跟随"
                }
              />
            }
            style={{ cursor: "pointer" }}
            class={
              sipTts.follow()
                ? "w-7 h-7 rounded-md items-center justify-center bg-sip-dot/12 hover:bg-sip-dot/20 active:opacity-75"
                : iconBtn
            }
            onPress={() => {
              if (!sipTts.follow()) {
                sipTts.setFollow(true);
                props.onLocate?.();
              } else {
                sipTts.setFollow(false);
              }
            }}
          >
            <Ico
              icon={Compass}
              size={14}
              class={sipTts.follow() ? SIP_ACCENT.icon : "text-muted-foreground"}
            />
          </View>

          <If when={Boolean(props.onReadFromHere) && !props.compact}>
            <View
              role="button"
              accessibilityLabel="从当前页重新朗读"
              tooltip={<SipTooltip label="从当前页读" />}
              style={{ cursor: "pointer" }}
              class="h-7 px-2 rounded-md border border-border bg-card items-center justify-center hover:bg-accent active:opacity-75"
              onPress={() => props.onReadFromHere?.()}
            >
              <Text class="text-[11px] font-medium text-foreground">从当前页读</Text>
            </View>
          </If>

          <If when={Boolean(props.onRestart) && props.compact}>
            <View
              role="button"
              accessibilityLabel="从头朗读"
              tooltip={<SipTooltip label="从头朗读" />}
              activeStyle={sipIconPressStyle(false)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class={iconBtn}
              onPress={() => props.onRestart?.()}
            >
              <Ico icon={RotateCcw} size={13.5} class="text-muted-foreground" />
            </View>
          </If>

          <If when={Boolean(props.onToggleAutoNext)}>
            <View
              testID="read-auto-next"
              role="button"
              accessibilityLabel={props.autoNext?.() ? "关闭读完自动续播" : "开启读完自动续播"}
              tooltip={
                <SipTooltip
                  label={() =>
                    props.autoNext?.()
                      ? "连播已开：读完随机接下一篇大白话讲解"
                      : "连播已关：读完就停"
                  }
                />
              }
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class={
                props.autoNext?.()
                  ? "h-7 px-2 flex-row items-center gap-1 rounded-md bg-sip-dot/12 hover:bg-sip-dot/20 active:opacity-75"
                  : "h-7 px-2 flex-row items-center gap-1 rounded-md hover:bg-accent active:opacity-75"
              }
              onPress={() => props.onToggleAutoNext?.()}
            >
              <Ico icon={Shuffle} size={12.5} class={props.autoNext?.() ? SIP_ACCENT.icon : "text-muted-foreground"} />
              <If when={!props.compact}>
                <Text class={props.autoNext?.() ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                  连播
                </Text>
              </If>
            </View>
          </If>

          <If when={Boolean(props.onNextItem)}>
            <View
              testID="read-next-item"
              role="button"
              accessibilityLabel="随机换下一篇"
              tooltip={<SipTooltip label="跳过本篇，随机读下一篇大白话讲解" />}
              activeStyle={sipIconPressStyle(false)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class={iconBtn}
              onPress={() => props.onNextItem?.()}
            >
              <Ico icon={SkipForward} size={13.5} class={SIP_ACCENT.icon} />
            </View>
          </If>

          <View
            role="button"
            accessibilityLabel="朗读与音色设置"
            tooltip={<SipTooltip label="朗读与音色设置" />}
            activeStyle={sipIconPressStyle(false)}
            style={{ cursor: "pointer", ...sipButtonTransition() }}
            class={iconBtn}
            onPress={() => {
              props.onClose();
              openSettingsPage("tts");
            }}
          >
            <Ico icon={Settings} size={14} class="text-muted-foreground" />
          </View>

          <View
            testID="read-stop"
            role="button"
            accessibilityLabel="停止朗读"
            tooltip={<SipTooltip label="停止朗读" />}
            activeStyle={sipIconPressStyle(false)}
            style={{ cursor: "pointer", ...sipButtonTransition() }}
            class={iconBtn}
            onPress={props.onClose}
          >
            <Ico
              icon={props.compact ? Square : X}
              size={props.compact ? 13 : 14}
              class="text-muted-foreground"
            />
          </View>
        </View>
      </View>

      {/* Row 2: Sentence-Position Slider + Stable Status Counter */}
      <View class="flex-row items-center gap-2.5 h-5">
        <View
          role="button"
          style={{ cursor: "pointer" }}
          class="flex-row items-center gap-1 rounded px-1 py-0.5 hover:bg-accent/50 active:opacity-75"
          onPress={() => {
            sipTts.setFollow(true);
            props.onLocate?.();
          }}
        >
          <Text
            class={`text-[11px] font-medium ${SIP_ACCENT.text}`}
            style={{ fontVariant: ["tabular-nums"] }}
          >
            {statusText()} · {total() > 0 ? displayIdx() + 1 : 0} / {total()}
          </Text>
        </View>

        {/* Sentence Slider (drag previews sentence index, release seeks) */}
        <View
          testID="read-seek"
          accessibilityLabel="朗读句子进度"
          style={{ cursor: total() > 1 ? "pointer" : "default" }}
          {...pan.panHandlers}
          onLayout={(e) => {
            trackWidth = e.bounds.size.width;
          }}
          class="flex-1 py-1.5 justify-center"
        >
          <View class="h-1.5 rounded-full bg-border overflow-hidden">
            <View
              class="h-full rounded-full bg-sip-dot"
              style={{ width: `${Math.round(previewFraction() * 100)}%` }}
            />
          </View>
        </View>

        <If when={Boolean(props.statusHint)}>
          <View
            role="button"
            style={{ cursor: props.onLocate ? "pointer" : "default", flexShrink: 1 }}
            class="rounded px-1 py-0.5 hover:bg-accent/50 active:opacity-75 max-w-[260px]"
            onPress={() => props.onLocate?.()}
          >
            <Text class="text-[10.5px] text-muted-foreground line-clamp-1">{props.statusHint}</Text>
          </View>
        </If>
      </View>

      {/* Compact Error Row (only expands on actionable error) */}
      <If when={props.compact && Boolean(sipTts.error())}>
        <Text class="text-[11px] text-[#B91C1C] line-clamp-2">{sipTts.error()}</Text>
      </If>

      {/* Searchable Voice Picker Popup */}
      <If when={voiceOpen()}>
        <Popup anchor={voiceAnchor} align="start" close={() => voiceOpen.set(false)}>
          <TtsVoicePopover
            close={() => voiceOpen.set(false)}
            onSelectProfile={props.onProfileChange}
          />
        </Popup>
      </If>

      {/* Sleep Timer Popup */}
      <If when={sleepOpen()}>
        <Popup anchor={sleepAnchor} align="end" close={() => sleepOpen.set(false)}>
          <View class="w-[216px] rounded-xl border border-border bg-card shadow-xl p-2 gap-1">
            <Text class="px-2 py-1 text-[11px] font-medium text-muted-foreground">睡眠定时停止</Text>
            {(
              [
                ["off", "关闭"],
                [15, "15 分钟"],
                [30, "30 分钟"],
                [60, "60 分钟"],
                ["endOfChapter", "播完本章"],
              ] as const
            ).map(([opt, label]) => {
              const active = () => {
                if (opt === "off") return sipTts.sleepMode() === "off";
                if (opt === "endOfChapter") return sipTts.sleepMode() === "endOfChapter";
                return false;
              };
              return (
                <View
                  role="button"
                  testID={`read-sleep-${opt}`}
                  style={{ cursor: "pointer" }}
                  class={
                    active()
                      ? "rounded-lg px-2.5 h-8 flex-row items-center justify-between bg-sip-dot/12"
                      : "rounded-lg px-2.5 h-8 flex-row items-center justify-between hover:bg-accent active:opacity-75"
                  }
                  onPress={() => {
                    sipTts.setSleepTimer(opt, () =>
                      notify(
                        opt === "endOfChapter"
                          ? "本章已朗读完毕，已按定时停止"
                          : "已按睡眠定时停止朗读"
                      )
                    );
                    sleepOpen.set(false);
                  }}
                >
                  <Text
                    class={
                      active()
                        ? `text-[12px] font-medium ${SIP_ACCENT.text}`
                        : "text-[12px] text-foreground"
                    }
                  >
                    {label}
                  </Text>
                </View>
              );
            })}
            <View class="pt-1 mt-0.5 border-t border-border/60 flex-row items-center gap-1.5 px-1">
              <Input
                value={customMinutes()}
                onChange={(e) => customMinutes.set(e.value.replace(/[^\d]/g, "").slice(0, 3))}
                placeholder="分钟"
                class="flex-1 h-7 rounded-md border border-border bg-background px-2 text-[12px] text-foreground"
              />
              <View
                role="button"
                testID="read-sleep-custom-apply"
                style={{ cursor: "pointer" }}
                class="h-7 px-2.5 rounded-md bg-primary items-center justify-center hover:opacity-90 active:opacity-75"
                onPress={() => {
                  const mins = Number(customMinutes());
                  if (!Number.isFinite(mins) || mins < 1 || mins > 480) {
                    notify("请输入 1–480 分钟", "error");
                    return;
                  }
                  sipTts.setSleepTimer(mins, () => notify("已按睡眠定时停止朗读"));
                  sleepOpen.set(false);
                }}
              >
                <Text class="text-[11px] font-medium text-primary-foreground">定时</Text>
              </View>
            </View>
          </View>
        </Popup>
      </If>
    </View>
  );
}
