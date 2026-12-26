/**
 * [INPUT]: NSH 的动画与无障碍状态、motion 动效参数和主题颜色。图标与提示来自 Icons 和 SipTooltip。
 * [OUTPUT]: 计数按目标值启动，插值帧不重启计时。SipSwitch 在深色开启时使用按钮前景色，关闭和浅色保持白色滑块。提供 SipChevron、SipPulseIcon、SipSpinIcon、SipCopyButton 和 SipCountingNumber。
 * [POS]: 设置、伴读栏和海报共用开关。整行可点击时由父级接收操作，内层只显示状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  Animated,
  AnimatedValue,
  cleanup,
  effect,
  untracked,
  reduceMotion,
  signal,
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import {
  SIP_SPRING_PILL,
  sipButtonTransition,
  sipColorTransition,
  sipIconPressStyle,
  sipPressStyle,
  sipSpringTransition,
} from "../utils/motion";
import { Check, ChevronRight, Copy, Ico, RefreshCw } from "./Icons";
import { SipTooltip } from "./SipTooltip";

export interface SipSwitchProps {
  checked: () => boolean;
  onToggle?: () => void;
  disabled?: () => boolean;
  size?: "sm" | "md";
  /** When false, renders visual track/thumb only (for embedding inside a clickable row without double-firing). */
  interactive?: boolean;
  role?: "switch" | "button";
  testID?: string;
  accessibilityLabel?: string;
  tooltip?: JSX.Element;
}

/** Smooth spring-sliding pill switch replacing instant `alignItems` jumps. */
export function SipSwitch(props: SipSwitchProps) {
  const isSm = (props.size ?? "md") === "sm";
  const trackW = isSm ? 32 : 34;
  const trackH = isSm ? 19 : 20;
  const thumbSize = isSm ? 15 : 16;
  const pad = 2;
  const travel = trackW - thumbSize - pad * 2;
  const isDisabled = () => Boolean(props.disabled?.());
  const isOn = () => Boolean(props.checked());
  const interactive = props.interactive !== false;

  const track = (
    <View
      testID={interactive ? props.testID : undefined}
      role={interactive ? (props.role ?? "switch") : undefined}
      accessibilityLabel={interactive ? props.accessibilityLabel : undefined}
      accessibilityState={
        interactive ? { checked: isOn(), disabled: isDisabled() } : undefined
      }
      tooltip={interactive ? props.tooltip : undefined}
      onPress={
        interactive
          ? () => {
              if (isDisabled()) return;
              props.onToggle?.();
            }
          : undefined
      }
      activeStyle={interactive ? sipPressStyle(isDisabled(), 0.96) : undefined}
      class={
        isOn()
          ? "rounded-full bg-sip-dot justify-center"
          : "rounded-full bg-border justify-center"
      }
      style={{
        width: trackW,
        height: trackH,
        paddingLeft: pad,
        paddingRight: pad,
        flexShrink: 0,
        opacity: isDisabled() ? 0.5 : 1,
        borderCurve: "continuous",
        pointerEvents: interactive ? "auto" : "none",
        cursor: interactive ? (isDisabled() ? "not-allowed" : "pointer") : undefined,
        ...sipColorTransition(150),
      }}
    >
      <View
        testID={props.testID ? props.testID + "-thumb" : undefined}
        class={isOn() ? "rounded-full bg-white dark:bg-primary-foreground shadow-sm" : "rounded-full bg-white shadow-sm"}
        style={{
          width: thumbSize,
          height: thumbSize,
          transform: [{ translateX: isOn() ? travel : 0 }],
          ...sipSpringTransition("transform", "spring(480, 32)"),
        }}
      />
    </View>
  );

  return track;
}

export interface SipChevronProps {
  open: () => boolean;
  size?: number;
  class?: string;
}

/** Fixed-slot ChevronRight that smoothly rotates 90deg via spring physics when expanded. */
export function SipChevron(props: SipChevronProps) {
  const sz = props.size ?? 13;
  return (
    <View
      class="items-center justify-center"
      style={{
        width: sz,
        height: sz,
        flexShrink: 0,
        transform: [{ rotate: props.open() ? "90deg" : "0deg" }],
        ...sipSpringTransition("transform", SIP_SPRING_PILL),
      }}
    >
      <Ico
        icon={ChevronRight}
        size={sz}
        class={props.class ?? "text-muted-foreground"}
      />
    </View>
  );
}

export interface SipPulseIconProps {
  icon: string;
  active: () => boolean;
  size?: number;
  activeClass?: string;
  idleClass?: string;
  strokeWidth?: number;
}

/** Single-shot spring pop icon triggered only on `false -> true` state changes (never on hover or mount). */
export function SipPulseIcon(props: SipPulseIconProps) {
  const sz = props.size ?? 14;
  const scale = new AnimatedValue(1);
  let prev = Boolean(props.active());
  let anim: ReturnType<typeof Animated.sequence> | null = null;

  effect(() => {
    const next = Boolean(props.active());
    if (next && !prev && !reduceMotion()) {
      anim?.stop();
      scale.set(1);
      anim = Animated.sequence([
        Animated.timing(scale, { toValue: 1.24, duration: 95, easing: "easeOut" }),
        Animated.spring(scale, { toValue: 1, stiffness: 520, damping: 22 }),
      ]);
      void anim.start();
    } else if (!next && prev) {
      anim?.stop();
      scale.set(1);
    }
    prev = next;
  });

  cleanup(() => anim?.stop());

  return (
    <View
      class="items-center justify-center"
      style={{
        width: sz,
        height: sz,
        flexShrink: 0,
        transform: [{ scale }],
      }}
    >
      <Ico
        icon={props.icon}
        size={sz}
        strokeWidth={props.strokeWidth}
        class={
          props.active()
            ? (props.activeClass ?? "text-sip-accent")
            : (props.idleClass ?? "text-muted-foreground")
        }
      />
    </View>
  );
}

export interface SipSpinIconProps {
  icon?: string;
  trigger: () => number;
  size?: number;
  class?: string;
  strokeWidth?: number;
}

/** One-shot clockwise 360deg rotation icon for refresh and sync controls. */
export function SipSpinIcon(props: SipSpinIconProps) {
  const sz = props.size ?? 13;
  const angle = new AnimatedValue(0);
  let prev = props.trigger();
  let anim: ReturnType<typeof Animated.timing> | null = null;

  effect(() => {
    const next = props.trigger();
    if (next !== prev && next > prev && !reduceMotion()) {
      anim?.stop();
      angle.set(0);
      anim = Animated.timing(angle, {
        toValue: 360,
        duration: 420,
        easing: "easeOut",
      });
      void anim.start();
    }
    prev = next;
  });

  cleanup(() => anim?.stop());

  return (
    <View
      class="items-center justify-center"
      style={{
        width: sz,
        height: sz,
        flexShrink: 0,
        transform: [{ rotate: angle }],
      }}
    >
      <Ico
        icon={props.icon ?? RefreshCw}
        size={sz}
        strokeWidth={props.strokeWidth}
        class={props.class ?? "text-muted-foreground"}
      />
    </View>
  );
}

export interface SipCopyButtonProps {
  onCopy: () => unknown | Promise<unknown>;
  label?: string;
  copiedLabel?: string;
  size?: "xs" | "sm" | "icon";
  variant?: "ghost" | "secondary";
  resetMs?: number;
  tooltip?: string;
  testID?: string;
  class?: string;
  style?: ViewStyle;
}

/** Anti-jitter copy button swapping Copy -> Check with emerald tint and subtle pop confirmation. */
export function SipCopyButton(props: SipCopyButtonProps) {
  const copied = signal(false);
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  cleanup(clearTimer);

  const sz = props.size ?? "xs";
  const isIcon = sz === "icon";
  const icoSize = isIcon ? 13 : sz === "xs" ? 11 : 12;
  const variant = props.variant ?? "ghost";
  const label = props.label ?? "复制";
  const copiedLabel = props.copiedLabel ?? "已复制";

  function markCopied() {
    clearTimer();
    copied.set(true);
    timer = setTimeout(() => {
      timer = null;
      copied.set(false);
    }, props.resetMs ?? 1600);
  }

  function handlePress() {
    try {
      const res = props.onCopy();
      if (res && typeof (res as Promise<unknown>).then === "function") {
        void (res as Promise<unknown>)
          .then((v) => {
            if (v !== false) markCopied();
          })
          .catch(() => {});
      } else if (res !== false) {
        markCopied();
      }
    } catch {
      // Ignore copy failure
    }
  }

  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={copied() ? copiedLabel : label}
      tooltip={
        props.tooltip
          ? <SipTooltip label={() => (copied() ? copiedLabel : props.tooltip!)} />
          : undefined
      }
      onPress={handlePress}
      activeStyle={isIcon ? sipIconPressStyle(false) : sipPressStyle(false, 0.96)}
      style={{
        cursor: "pointer",
        flexShrink: 0,
        ...(isIcon ? { width: 26, height: 26 } : {}),
        ...sipButtonTransition(),
        ...(props.style ?? {}),
      }}
      class={
        isIcon
          ? `items-center justify-center rounded-md ${
              copied()
                ? "bg-emerald-50 dark:bg-emerald-950/45"
                : variant === "secondary"
                  ? "border border-border bg-card hover:bg-muted"
                  : "hover:bg-accent"
            } ${props.class ?? ""}`
          : `flex-row items-center justify-center gap-1 rounded-md ${
              sz === "xs" ? "px-2 py-1" : "px-2.5 py-1.5"
            } ${
              copied()
                ? "border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/45"
                : variant === "secondary"
                  ? "border border-border bg-card hover:bg-muted"
                  : "border border-transparent hover:bg-accent"
            } ${props.class ?? ""}`
      }
    >
      <SipPulseIcon
        icon={copied() ? Check : Copy}
        active={copied}
        size={icoSize}
        activeClass="text-emerald-600 dark:text-emerald-400"
        idleClass="text-muted-foreground"
      />
      <If when={!isIcon}>
        <Text
          class={`${sz === "xs" ? "text-[11px]" : "text-[12px]"} font-medium ${
            copied() ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground"
          }`}
        >
          {copied() ? copiedLabel : label}
        </Text>
      </If>
    </View>
  );
}

export interface SipCountingNumberProps {
  value: () => number;
  format?: (n: number) => string;
  class?: string;
  style?: TextStyle;
  durationMs?: number;
}

/** Smoothly eases numeric counters with tabular-nums, jumping immediately under reduceMotion. */
export function SipCountingNumber(props: SipCountingNumberProps) {
  const initial = Number.isFinite(props.value()) ? props.value() : 0;
  const display = signal(initial);
  let lastTarget = initial;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stop = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };
  cleanup(stop);

  effect(() => {
    const raw = props.value();
    const target = Number.isFinite(raw) ? raw : 0;
    const from = untracked(display);
    const reduced = reduceMotion();
    if (target === lastTarget && (from === target || (timer !== null && !reduced))) return;
    lastTarget = target;
    stop();

    const duration = props.durationMs ?? 380;
    if (reduced || duration <= 0 || Math.abs(target - from) < 1) {
      display.set(target);
      return;
    }

    const startAt = Date.now();
    timer = setInterval(() => {
      const t = Math.max(0, Math.min(1, (Date.now() - startAt) / duration));
      const eased = 1 - Math.pow(1 - t, 3);
      if (t >= 1) {
        stop();
        display.set(target);
      } else {
        display.set(from + (target - from) * eased);
      }
    }, 16);
  });

  const formatted = () => {
    const v = display();
    const isInt = Number.isInteger(lastTarget);
    const num = isInt ? Math.round(v) : v;
    return props.format ? props.format(num) : String(num);
  };

  return (
    <Text
      class={props.class}
      style={{
        fontVariant: ["tabular-nums"],
        ...(props.style ?? {}),
      }}
    >
      {formatted()}
    </Text>
  );
}
