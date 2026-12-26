/**
 * [INPUT]: pure geometry and scroll-intent heuristics with zero external dependencies
 * [OUTPUT]: exports wheel/drag unpin & repin predicates, extractWheelDelta, top-anchor spacer height (with Cindy-style MIN_VISIBLE_REPLY_OPENING_PX guard), Orca/T3-Code unchanged-extent upward scroll & non-wheel bottom re-arm predicates, reading-position restore target, active-turn index lookup, jump-to-bottom pill hysteresis, and createProgrammaticScrollGuard
 * [POS]: Shared scroll-follow intent controller used by MediaTranscriptBody and AI Q&A streams (Article, Book, Media)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export const UNPIN_MIN_SCROLLABLE_PX = 1;
export const REPIN_AT_BOTTOM_PX = 14;
export const PROGRAMMATIC_SCROLL_GRACE_MS = 260;
export const TOP_ANCHOR_PADDING_PX = 12;
export const MIN_VISIBLE_REPLY_OPENING_PX = 120;
export const JUMP_PILL_SHOW_STREAMING_PX = 48;
export const JUMP_PILL_SHOW_IDLE_PX = 140;
export const JUMP_PILL_HIDE_PX = 20;

export interface WheelIntent {
  deltaX?: number;
  deltaY?: number;
}

export interface WheelEventLike {
  delta?: { x?: number; y?: number };
  deltaX?: number;
  deltaY?: number;
}

/** Extracts normalized vertical/horizontal deltas from NSH WheelEvent (`delta.x/y`) or DOM-like objects (`deltaX/deltaY`). */
export function extractWheelDelta(
  e: WheelEventLike | null | undefined,
): { deltaX: number; deltaY: number } {
  if (!e) return { deltaX: 0, deltaY: 0 };
  const dx =
    typeof e.delta?.x === "number"
      ? e.delta.x
      : typeof e.deltaX === "number"
        ? e.deltaX
        : 0;
  const dy =
    typeof e.delta?.y === "number"
      ? e.delta.y
      : typeof e.deltaY === "number"
        ? e.deltaY
        : 0;
  return { deltaX: dx, deltaY: dy };
}

/** Computes trailing bottom spacer height so a newly submitted user turn can sit at the top of the viewport without twitching during screen-1 streaming. */
export function computeAnchorSpacerHeight(args: {
  anchorActive: boolean;
  anchorY: number;
  contentEndY: number;
  viewportHeight: number;
  topPadding?: number;
  questionHeight?: number;
}): number {
  if (!args.anchorActive || args.viewportHeight <= 0) return 0;
  const topPadding = args.topPadding ?? TOP_ANCHOR_PADDING_PX;
  // First turn in an empty chat is already at the top; avoid adding fake scrollbar runway.
  if (args.anchorY <= topPadding + 8) return 0;
  // Cindy-style fit guard: never top-anchor an oversized question that hides the opening reply lines.
  if (
    typeof args.questionHeight === "number" &&
    Number.isFinite(args.questionHeight) &&
    args.questionHeight > 0 &&
    args.viewportHeight - topPadding - args.questionHeight < MIN_VISIBLE_REPLY_OPENING_PX
  ) {
    return 0;
  }
  const activeTurnHeight = Math.max(0, args.contentEndY - args.anchorY);
  const targetVisible = Math.max(0, args.viewportHeight - topPadding);
  return Math.max(0, Math.round(targetVisible - activeTurnHeight));
}

/** Resolves where to place scrollY when returning to a chat scope (Orca-style reading-position memory). */
export function resolveReadingRestoreTarget(args: {
  saved?: { y: number; atBottom: boolean } | null;
  contentHeight: number;
  viewportHeight: number;
}): { mode: "bottom" | "offset"; y: number } {
  const maxY = Math.max(0, args.contentHeight - Math.max(0, args.viewportHeight));
  if (!args.saved || args.saved.atBottom) {
    return { mode: "bottom", y: maxY };
  }
  const clamped = Math.max(0, Math.min(maxY > 0 ? maxY : args.saved.y, args.saved.y));
  return { mode: "offset", y: Math.round(clamped) };
}

/** Returns the latest user-turn index visible at or above the top reading edge. */
export function computeActiveTurnIndex(
  turnYs: ReadonlyArray<{ turnIndex: number; y: number }>,
  scrollY: number,
  topPadding: number = TOP_ANCHOR_PADDING_PX
): number | null {
  if (turnYs.length === 0) return null;
  const edge = scrollY + topPadding + 28;
  let picked: number | null = turnYs[0]?.turnIndex ?? null;
  for (const item of turnYs) {
    if (item.y <= edge) {
      picked = item.turnIndex;
    } else {
      break;
    }
  }
  return picked;
}

/** Hysteresis predicate for the floating jump-to-bottom pill above AI chat composers. */
export function shouldShowJumpToBottomPill(args: {
  distanceFromRealBottom: number;
  isStreaming: boolean;
  currentlyVisible: boolean;
}): boolean {
  const dist = Math.max(0, args.distanceFromRealBottom);
  if (args.currentlyVisible) {
    return dist > JUMP_PILL_HIDE_PX;
  }
  const threshold = args.isStreaming
    ? JUMP_PILL_SHOW_STREAMING_PX
    : JUMP_PILL_SHOW_IDLE_PX;
  return dist > threshold;
}

/** True when a wheel event expresses meaningful vertical scrolling rather than horizontal panning. */
export function isVerticalWheelIntent({ deltaX = 0, deltaY = 0 }: WheelIntent): boolean {
  if (Math.abs(deltaY) < 0.5) return false;
  return Math.abs(deltaY) >= Math.abs(deltaX);
}

/** True when the user scrolls upward on a scrollable container. */
export function shouldUnpinOnWheel(args: {
  deltaX?: number;
  deltaY?: number;
  scrollHeight: number;
  clientHeight: number;
}): boolean {
  const deltaY = args.deltaY ?? 0;
  if (deltaY >= 0 || !isVerticalWheelIntent(args)) return false;
  return args.scrollHeight - args.clientHeight > UNPIN_MIN_SCROLLABLE_PX;
}

/** True when the user scrolls back down to the bottom threshold and should re-engage auto-follow. */
export function shouldRepinOnWheel(args: {
  deltaX?: number;
  deltaY?: number;
  distanceFromBottom: number;
}): boolean {
  const deltaY = args.deltaY ?? 0;
  if (deltaY <= 0 || !isVerticalWheelIntent(args)) return false;
  return args.distanceFromBottom <= REPIN_AT_BOTTOM_PX;
}

export function shouldRepinAtBottom(distanceFromBottom: number): boolean {
  return distanceFromBottom <= REPIN_AT_BOTTOM_PX;
}

/**
 * Orca / T3 Code upward-scroll predicate:
 * Only treats an offset decrease as a user upward scroll when contentHeight did NOT shrink
 * and viewportHeight did NOT change, preventing layout collapses from falsely detaching follow.
 */
export function isUnchangedExtentUpwardScroll(args: {
  prevY: number;
  nextY: number;
  prevContentHeight: number;
  nextContentHeight: number;
  prevViewportHeight: number;
  nextViewportHeight: number;
  tolerancePx?: number;
}): boolean {
  if (args.nextContentHeight < args.prevContentHeight - 1) return false;
  if (Math.abs(args.nextViewportHeight - args.prevViewportHeight) > 1) return false;
  return args.nextY < args.prevY - (args.tolerancePx ?? 2);
}

/**
 * Re-arms natural follow-bottom when any scroll input (wheel, trackpad momentum, scrollbar drag,
 * or keyboard PageDown/End) moves toward the tail and settles inside the re-arm threshold.
 */
export function shouldRearmFollowOnScroll(args: {
  prevDistanceFromBottom: number;
  distanceFromBottom: number;
  rearmThresholdPx?: number;
}): boolean {
  const threshold = args.rearmThresholdPx ?? REPIN_AT_BOTTOM_PX;
  return (
    args.distanceFromBottom <= threshold &&
    args.distanceFromBottom <= args.prevDistanceFromBottom + 0.5
  );
}

/**
 * Tracks a short grace window after programmatic scrollToIndex / scrollToEnd calls
 * so synthetic scroll events emitted by the native scroll view do not falsely unpin auto-follow.
 */
export interface ProgrammaticScrollGuard {
  markProgrammatic: (nowMs?: number) => void;
  isProgrammatic: (nowMs?: number) => boolean;
  clear: () => void;
}

export function createProgrammaticScrollGuard(
  graceMs: number = PROGRAMMATIC_SCROLL_GRACE_MS,
): ProgrammaticScrollGuard {
  let untilMs = 0;
  return {
    markProgrammatic(nowMs = Date.now()) {
      untilMs = nowMs + graceMs;
    },
    isProgrammatic(nowMs = Date.now()) {
      return nowMs <= untilMs;
    },
    clear() {
      untilMs = 0;
    },
  };
}
