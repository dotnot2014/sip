/**
 * [INPUT]: depends on createMotion, reduceMotion, type MotionSpec, type ViewStyle from "nsh"
 * [OUTPUT]: sipWorkspaceMotion 统一切换专注和换栏的过渡。exports unified motion timing/spring tokens (SIP_EASE_SNAPPY, SIP_SPRING_TACTILE, SIP_SPRING_PILL, SIP_SPRING_POPOVER) and reduceMotion-aware style/motion builders (sipButtonTransition, sipColorTransition, sipSpringTransition, sipPressStyle, sipIconPressStyle, sipEnterSpec, sipEnterMotion)
 * [POS]: Single source of truth for Sip's native Animate-UI inspired physics and Zero Hover Jitter interaction tokens
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createMotion, reduceMotion, type MotionSpec, type ViewStyle } from "nsh";

/** Snappy macOS / Linear settle curve: fast start, weightless stop, zero wobble. */
export const SIP_EASE_SNAPPY = "cubic-bezier(0.16, 1, 0.3, 1)" as const;
export const SIP_EASE_BEZIER: [number, number, number, number] = [0.16, 1, 0.3, 1];

/** Button press recovery and micro-icon pop spring. */
export const SIP_SPRING_TACTILE = "spring(520, 34)" as const;
/** Sliding segmented pill, switch thumb, and chevron rotation spring. */
export const SIP_SPRING_PILL = "spring(420, 34)" as const;
/** Anchored popover and floating bar settle spring. */
export const SIP_SPRING_POPOVER = "spring(460, 32)" as const;

/** Smooth button chrome transition (colors, opacity, press-only transform) with continuous corners. */
export function sipButtonTransition(reduced = reduceMotion()): ViewStyle {
  return {
    borderCurve: "continuous",
    transitionProperty: reduced ? "none" : "opacity, transform, background-color, border-color",
    transitionDuration: reduced ? 0 : 135,
    transitionTimingFunction: SIP_EASE_SNAPPY,
  };
}

/** Smooth color/opacity transition for rows, tabs, and surfaces (zero geometry jitter). */
export function sipColorTransition(durationMs = 130, reduced = reduceMotion()): ViewStyle {
  return {
    transitionProperty: reduced ? "none" : "opacity, background-color, border-color",
    transitionDuration: reduced ? 0 : durationMs,
    transitionTimingFunction: SIP_EASE_SNAPPY,
  };
}

/** Native spring transition for a given CSS property list (e.g. "transform, width"). */
export function sipSpringTransition(
  property: string,
  spring: `spring(${string})` = SIP_SPRING_PILL,
  reduced = reduceMotion(),
): ViewStyle {
  return {
    transitionProperty: reduced ? "none" : property,
    transitionTimingFunction: spring,
  };
}

/**
 * Tactile press feedback strictly for `activeStyle` (never `hoverStyle`).
 * Respects disabled lock and system reduce-motion preference.
 */
export function sipPressStyle(
  disabled: boolean,
  scale = 0.975,
  reduced = reduceMotion(),
): ViewStyle | undefined {
  if (disabled) return undefined;
  if (reduced) return { opacity: 0.78 };
  return { opacity: 0.88, scale };
}

/** Compact square icon-button press feedback (clean opacity dip without blurring small vector icons). */
export function sipIconPressStyle(
  disabled: boolean,
  reduced = reduceMotion(),
): ViewStyle | undefined {
  if (disabled) return undefined;
  return { opacity: reduced ? 0.78 : 0.72 };
}

export interface SipEnterMotionOptions {
  y?: number;
  scale?: number;
  duration?: number;
  reduced?: boolean;
}

/** Builds a MotionSpec for calm entrance animations (popovers, dialogs, selection bars). */
export function sipEnterSpec(opts: SipEnterMotionOptions = {}): MotionSpec {
  const y = opts.y ?? 6;
  const scale = opts.scale ?? 0.97;
  const duration = opts.duration ?? 170;
  return {
    keyframes: {
      opacity: [0, 1],
      translateY: [y, 0],
      scale: [scale, 1],
    },
    duration,
    easing: SIP_EASE_BEZIER,
  };
}

/** Creates a one-shot entrance motion that automatically rests immediately under reduceMotion. */
export function sipEnterMotion(opts: SipEnterMotionOptions = {}) {
  const reduced = opts.reduced ?? reduceMotion();
  if (reduced) {
    return createMotion({
      initial: { opacity: 1, translateY: 0, scale: 1 },
    });
  }
  return createMotion({
    enter: sipEnterSpec(opts),
  });
}


// 只改变合成属性。保留原来的布局、命中区域和滚动锚点。
export function sipWorkspaceMotion() {
  const motion = createMotion();
  function play(action: "enter" | "leave" | "swap") {
    if (reduceMotion()) {
      motion.reset();
      return;
    }
    const scale = action === "enter" ? 0.994 : action === "leave" ? 1.003 : 1;
    void motion.play({
      keyframes: { opacity: [0.86, 1], scale: [scale, 1] },
      duration: action === "enter" ? 180 : 150,
      easing: SIP_EASE_BEZIER,
    });
  }
  return { style: motion.style, play };
}
