/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on nsh primitives (Text, View), Icons (Check, Ico), SipArt (SipSpinner), and SipTooltip
 * [OUTPUT]: 等待按阶段唤醒。仅显示秒数时逐秒刷新。exports SipButton enforcing universal 5-state interaction feedback (hover, active press, pointer cursor, 60fps SipSpinner loading lock, danger variant, inline done state, and optional custom SipTooltip) with zero layout jitter
 * [POS]: 设置、发现、阅读与媒体共用按钮。仅在进入加载期后计时和复位。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { cleanup, colorScheme, effect, signal, Text, View } from "nsh";
import { sipButtonTransition, sipPressStyle } from "../utils/motion";
import { Check, Ico } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip, type SipTooltipProps } from "./SipTooltip";

export const SIP_BUTTON_DEFER_SPINNER_MS = 200;
export const SIP_BUTTON_SLOW_MS = 4_000;
export const SIP_BUTTON_STALL_TIMEOUT_MS = 45_000;

export type SipButtonLoadingPhase = "idle" | "pending" | "slow" | "stalled";

export function classifyLoadingPhase(
  elapsedMs: number,
  slowMs = SIP_BUTTON_SLOW_MS,
  timeoutMs = SIP_BUTTON_STALL_TIMEOUT_MS,
): SipButtonLoadingPhase {
  if (elapsedMs < 0) return "idle";
  if (timeoutMs > 0 && elapsedMs >= timeoutMs) return "stalled";
  if (slowMs > 0 && elapsedMs >= slowMs) return "slow";
  return "pending";
}

export function shouldShowButtonSpinner(
  isLoading: boolean,
  elapsedMs: number,
  deferSpinnerMs = SIP_BUTTON_DEFER_SPINNER_MS,
): boolean {
  if (!isLoading) return false;
  if (deferSpinnerMs <= 0) return true;
  return elapsedMs >= deferSpinnerMs;
}

export type SipButtonVariant = "primary" | "secondary" | "accent" | "ghost" | "success" | "danger";
export type SipButtonSize = "xs" | "sm" | "md";

export interface SipButtonProps {
  label: string | (() => string);
  onPress: () => unknown;
  variant?: SipButtonVariant | (() => SipButtonVariant);
  size?: SipButtonSize;
  icon?: string;
  loading?: () => boolean;
  loadingLabel?: string;
  done?: () => boolean;
  doneLabel?: string;
  disabled?: () => boolean;
  /** Optional spinner reveal delay in ms (default 200; 0 shows immediately). Button still disables immediately. */
  deferSpinnerMs?: number;
  /** Optional slow-network threshold in ms (default 4000; 0 disables elapsed counter). */
  slowThresholdMs?: number;
  /** Optional safety-timeout unlock threshold in ms (default 45000; 0 disables auto-unlock). */
  safetyTimeoutMs?: number;
  stalledLabel?: string;
  /** Optional fixed width in pt to prevent layout jitter when label swaps during loading. */
  fixedWidth?: number;
  /** Optional minimum width in pt for buttons with dynamic labels. */
  minWidth?: number;
  tooltip?: string | (() => string);
  tooltipShortcut?: string;
  tooltipPlacement?: SipTooltipProps["placement"];
  accessibilityLabel?: string | (() => string);
  testID?: string;
}

const SIZE_CLASS: Record<SipButtonSize, { box: string; text: string; ico: number }> = {
  xs: { box: "rounded-lg px-2.5 py-1 gap-1.5", text: "text-[11px]", ico: 11 },
  sm: { box: "rounded-lg px-3 py-1.5 gap-1.5", text: "text-[12px]", ico: 12 },
  md: { box: "rounded-xl px-3.5 py-2 gap-1.5", text: "text-[12px]", ico: 13 },
};

function variantClasses(v: SipButtonVariant, inactive: boolean, isHardDisabled: boolean): {
  box: string;
  text: string;
  ico: string;
  spinnerColor: string;
  spinnerTrack: string;
} {
  const interactive = isHardDisabled ? "opacity-45" : inactive ? "opacity-80" : "";
  const pal = activeThemePalette(colorScheme());
  switch (v) {
    case "primary":
      return {
        box: `border border-transparent bg-primary ${inactive ? "" : "hover:opacity-90"} ${interactive}`,
        text: "font-medium text-primary-foreground",
        ico: "text-primary-foreground",
        spinnerColor: pal.btnFg,
        spinnerTrack: "rgba(128,128,128,0.28)",
      };
    case "accent":
      return {
        box: `border border-sip-dot/20 bg-sip-dot/10 ${inactive ? "" : "hover:bg-sip-dot/15"} ${interactive}`,
        text: `font-medium ${SIP_ACCENT.text}`,
        ico: SIP_ACCENT.icon,
        spinnerColor: SIP_ACCENT.mark,
        spinnerTrack: "rgba(128,128,128,0.22)",
      };
    case "success":
      return {
        box: `border border-emerald-200/70 dark:border-emerald-800/50 bg-emerald-50 dark:bg-emerald-950/50 ${interactive}`,
        text: "font-medium text-emerald-700 dark:text-emerald-300",
        ico: "text-emerald-600 dark:text-emerald-400",
        spinnerColor: "#059669",
        spinnerTrack: "rgba(5,150,105,0.2)",
      };
    case "danger":
      return {
        box: `border border-red-200/70 dark:border-red-900/45 bg-red-50 dark:bg-red-950/40 ${inactive ? "" : "hover:bg-red-100/80 dark:hover:bg-red-950/70"} ${interactive}`,
        text: "font-medium text-red-700 dark:text-red-300",
        ico: "text-red-600 dark:text-red-400",
        spinnerColor: "#DC2626",
        spinnerTrack: "rgba(220,38,38,0.2)",
      };
    case "ghost":
      return {
        box: `border border-transparent ${inactive ? "" : "hover:bg-accent"} ${interactive}`,
        text: "font-medium text-muted-foreground",
        ico: "text-muted-foreground",
        spinnerColor: pal.muted,
        spinnerTrack: "rgba(128,128,128,0.2)",
      };
    case "secondary":
    default:
      return {
        box: `border border-border bg-card ${inactive ? "" : "hover:bg-muted hover:border-border"} ${interactive}`,
        text: "font-medium text-foreground",
        ico: "text-muted-foreground",
        spinnerColor: pal.muted,
        spinnerTrack: "rgba(128,128,128,0.22)",
      };
  }
}

export function SipButton(props: SipButtonProps) {
  const sz = SIZE_CLASS[props.size ?? "sm"];
  const deferMs = props.deferSpinnerMs ?? SIP_BUTTON_DEFER_SPINNER_MS;
  const slowMs = props.slowThresholdMs ?? SIP_BUTTON_SLOW_MS;
  const timeoutMs = props.safetyTimeoutMs ?? SIP_BUTTON_STALL_TIMEOUT_MS;

  const loadingElapsedMs = signal(-1);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startedAt: number | null = null;

  function stopTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function updateLoading() {
    timer = null;
    if (startedAt === null) return;
    const elapsed = Math.max(0, Date.now() - startedAt);
    loadingElapsedMs.set(elapsed);
    const phase = classifyLoadingPhase(elapsed, slowMs, timeoutMs);
    if (phase === "stalled") return;
    let next = Infinity;
    if (deferMs > elapsed) next = deferMs;
    if (slowMs > elapsed) next = Math.min(next, slowMs);
    if (timeoutMs > elapsed) next = Math.min(next, timeoutMs);
    if (phase === "slow" && elapsed >= deferMs) {
      next = Math.min(next, (Math.floor(elapsed / 1000) + 1) * 1000);
    }
    if (Number.isFinite(next)) timer = setTimeout(updateLoading, next - elapsed);
  }

  function beginLoading() {
    stopTimer();
    startedAt = Date.now();
    updateLoading();
  }

  effect(() => {
    if (props.loading?.()) {
      if (startedAt === null) beginLoading();
    } else if (startedAt !== null) {
      stopTimer();
      startedAt = null;
      loadingElapsedMs.set(-1);
    }
  });
  cleanup(stopTimer);

  const loadingPhase = (): SipButtonLoadingPhase => {
    if (!props.loading?.()) return "idle";
    return classifyLoadingPhase(Math.max(0, loadingElapsedMs()), slowMs, timeoutMs);
  };
  const isStalled = () => loadingPhase() === "stalled";
  const isLoading = () => Boolean(props.loading?.()) && !isStalled();
  const showSpinner = () =>
    shouldShowButtonSpinner(isLoading(), Math.max(0, loadingElapsedMs()), deferMs);
  const isDone = () => !isLoading() && !isStalled() && Boolean(props.done?.());
  const isDisabled = () => isLoading() || Boolean(props.disabled?.());
  const resolvedVariant = (): SipButtonVariant => {
    if (isDone()) return "success";
    return typeof props.variant === "function" ? props.variant() : (props.variant ?? "secondary");
  };
  const resolvedLabel = () => {
    if (isStalled()) return props.stalledLabel || "未确认，可重试";
    if (isLoading()) {
      const idleLabel = typeof props.label === "function" ? props.label() : props.label;
      if (!showSpinner()) return idleLabel;
      const base = props.loadingLabel || idleLabel;
      if (loadingPhase() === "slow") {
        const sec = Math.max(1, Math.floor(loadingElapsedMs() / 1000));
        return `${base} ${sec}s`;
      }
      return base;
    }
    if (isDone() && props.doneLabel) return props.doneLabel;
    return typeof props.label === "function" ? props.label() : props.label;
  };
  const hasLabel = () => resolvedLabel().trim().length > 0;
  const resolvedA11yLabel = () => {
    if (props.accessibilityLabel) {
      return typeof props.accessibilityLabel === "function"
        ? props.accessibilityLabel()
        : props.accessibilityLabel;
    }
    return resolvedLabel();
  };
  const isHardDisabled = () => !isLoading() && Boolean(props.disabled?.());
  const styleSet = () => variantClasses(resolvedVariant(), isDisabled(), isHardDisabled());

  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={resolvedA11yLabel() || undefined}
      accessibilityState={{ disabled: isDisabled(), busy: isLoading() }}
      tooltip={
        props.tooltip ? (
          <SipTooltip
            label={props.tooltip}
            shortcut={props.tooltipShortcut}
            placement={props.tooltipPlacement}
          />
        ) : undefined
      }
      onPress={() => {
        if (isDisabled()) return;
        if (isStalled()) {
          beginLoading();
        }
        void props.onPress();
      }}
      class={`flex-row items-center justify-center ${sz.box} ${styleSet().box}`}
      activeStyle={sipPressStyle(isDisabled(), 0.975)}
      style={{
        flexShrink: 0,
        ...(hasLabel() ? {} : { gap: 0 }),
        ...(props.fixedWidth ? { width: props.fixedWidth } : {}),
        ...(props.minWidth ? { minWidth: props.minWidth } : {}),
        cursor: isDisabled() ? "not-allowed" : "pointer",
        ...sipButtonTransition(),
      }}
    >
      <If
        when={showSpinner()}
        else={
          <If
            when={isDone()}
            else={
              <If when={Boolean(props.icon)}>
                <Ico icon={props.icon!} size={sz.ico} class={styleSet().ico} />
              </If>
            }
          >
            <Ico icon={Check} size={sz.ico} class={styleSet().ico} />
          </If>
        }
      >
        <SipSpinner
          size={sz.ico + 1}
          color={styleSet().spinnerColor}
          trackColor={styleSet().spinnerTrack}
        />
      </If>
      <If when={hasLabel()}>
        <Text
          class={`${sz.text} ${styleSet().text}`}
          style={loadingPhase() === "slow" ? { fontVariant: ["tabular-nums"] } : undefined}
        >
          {resolvedLabel()}
        </Text>
      </If>
    </View>
  );
}
