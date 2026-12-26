/**
 * [INPUT]: 零外部依赖的纯流式文本平滑与滚动意图计算函数。
 * [OUTPUT]: 导出自适应 CJK 流式节奏器（55–720 字/秒、代理对安全、输入法打字让帧）与智能滚动跟随控制器（上滚即脱锚、高度收缩防误脱、260ms 程序滚动保护、回到底部滞后胶囊）。
 * [POS]: 从 Sip 桌面端 streamingReveal.ts 与 scrollFollowIntent.ts 迁移并适配浏览器扩展 DOM。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

const BREAK_AFTER = /[\s.,;:!?)\]}>，。；：！？、）】」』》…—-]/;
const WIDE_CHAR = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;

export const UNPIN_MIN_SCROLLABLE_PX = 1;
export const REPIN_AT_BOTTOM_PX = 14;
export const PROGRAMMATIC_SCROLL_GRACE_MS = 260;
export const JUMP_PILL_SHOW_STREAMING_PX = 48;
export const JUMP_PILL_SHOW_IDLE_PX = 140;
export const JUMP_PILL_HIDE_PX = 20;

let lastComposerTypingAt = 0;

export function markComposerTyping(now = Date.now()): void {
  lastComposerTypingAt = now;
}

export function isComposerTypingRecently(now = Date.now(), windowMs = 450): boolean {
  return lastComposerTypingAt > 0 && now - lastComposerTypingAt <= windowMs;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isCleanCutPoint(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return true;
  const before = text[index - 1];
  const after = text[index];
  return (
    /\s/.test(after) ||
    BREAK_AFTER.test(before) ||
    WIDE_CHAR.test(before) ||
    WIDE_CHAR.test(after)
  );
}

export function advanceRevealLength(
  currentLen: number,
  targetText: string,
  dtMs: number,
  charsPerSec: number,
): number {
  const total = targetText.length;
  if (total === 0) return 0;
  if (currentLen >= total) return total;
  const safeDt = Math.max(0, Math.min(250, dtMs));
  const step = Math.max(1, Math.round((Math.max(20, charsPerSec) * safeDt) / 1000));
  let next = Math.min(total, Math.max(0, currentLen) + step);

  if (next < total) {
    const maxLookahead = Math.min(total, next + 16);
    for (let i = next; i <= maxLookahead; i++) {
      if (isCleanCutPoint(targetText, i)) {
        next = i;
        break;
      }
    }
  }

  if (next > 0 && next < total && isHighSurrogate(targetText.charCodeAt(next - 1))) {
    next = Math.min(total, next + 1);
  }
  return next;
}

export function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

export interface StreamPacer {
  setTarget(fullText: string, isLive: boolean): void;
  flush(): void;
  getRevealed(): string;
  dispose(): void;
}

export function createStreamPacer(onUpdate: (revealed: string) => void): StreamPacer {
  let targetRef = "";
  let revealedText = "";
  let revealedLen = 0;
  let lastTickAt = 0;
  let lastEmitAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function emit(nextText: string): void {
    if (nextText === revealedText) return;
    revealedText = nextText;
    revealedLen = nextText.length;
    onUpdate(nextText);
  }

  function scheduleTick(): void {
    if (disposed || timer !== null) return;
    const delayMs = isComposerTypingRecently() ? 50 : 20;
    timer = setTimeout(() => {
      timer = null;
      if (disposed) return;
      const now = Date.now();
      const target = targetRef;
      if (revealedLen >= target.length) {
        if (revealedText !== target) emit(target);
        return;
      }
      if (isComposerTypingRecently(now) && now - lastEmitAt < 48) {
        scheduleTick();
        return;
      }
      const dt = lastTickAt > 0 ? now - lastTickAt : delayMs;
      lastTickAt = now;
      const backlog = target.length - revealedLen;
      const speed = Math.max(55, Math.min(720, backlog * 5.5));
      const nextLen = advanceRevealLength(revealedLen, target, dt, speed);
      if (nextLen !== revealedLen) {
        lastEmitAt = now;
        emit(nextLen >= target.length ? target : target.slice(0, nextLen));
      }
      if (revealedLen < target.length) scheduleTick();
    }, delayMs);
  }

  return {
    setTarget(fullText: string, isLive: boolean): void {
      if (disposed) return;
      targetRef = fullText;
      if (!isLive) {
        clearTimer();
        lastTickAt = 0;
        emit(fullText);
        return;
      }
      if (fullText.length === 0) {
        clearTimer();
        lastTickAt = 0;
        emit("");
        return;
      }
      if (revealedText.length > 0) {
        const lcp = commonPrefixLength(revealedText, fullText);
        if (lcp === revealedText.length) {
          // monotonic append
        } else if (lcp > 0) {
          if (fullText.length <= revealedLen) {
            clearTimer();
            emit(fullText);
            return;
          }
          emit(fullText.slice(0, Math.max(lcp, Math.min(revealedLen, fullText.length))));
        } else {
          clearTimer();
          revealedText = "";
          revealedLen = 0;
          lastTickAt = Date.now();
          onUpdate("");
        }
      }
      if (revealedLen === 0 && fullText.length > 0) {
        lastTickAt = Date.now();
        lastEmitAt = lastTickAt;
        const firstLen = fullText.length <= 32 ? fullText.length : advanceRevealLength(0, fullText, 24, 360);
        emit(firstLen >= fullText.length ? fullText : fullText.slice(0, firstLen));
        if (revealedLen < fullText.length) scheduleTick();
        return;
      }
      if (revealedLen < fullText.length) {
        if (lastTickAt === 0) lastTickAt = Date.now();
        scheduleTick();
      }
    },
    flush(): void {
      clearTimer();
      lastTickAt = 0;
      emit(targetRef);
    },
    getRevealed(): string {
      return revealedText;
    },
    dispose(): void {
      disposed = true;
      clearTimer();
    },
  };
}

export function isVerticalWheelIntent(deltaX = 0, deltaY = 0): boolean {
  if (Math.abs(deltaY) < 0.5) return false;
  return Math.abs(deltaY) >= Math.abs(deltaX);
}

export function shouldUnpinOnWheel(args: {
  deltaX?: number;
  deltaY?: number;
  scrollHeight: number;
  clientHeight: number;
}): boolean {
  const deltaY = args.deltaY ?? 0;
  if (deltaY >= 0 || !isVerticalWheelIntent(args.deltaX, deltaY)) return false;
  return args.scrollHeight - args.clientHeight > UNPIN_MIN_SCROLLABLE_PX;
}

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

export function shouldShowJumpToBottomPill(args: {
  distanceFromRealBottom: number;
  isStreaming: boolean;
  currentlyVisible: boolean;
}): boolean {
  const dist = Math.max(0, args.distanceFromRealBottom);
  if (args.currentlyVisible) return dist > JUMP_PILL_HIDE_PX;
  const threshold = args.isStreaming ? JUMP_PILL_SHOW_STREAMING_PX : JUMP_PILL_SHOW_IDLE_PX;
  return dist > threshold;
}

export function createProgrammaticScrollGuard(graceMs: number = PROGRAMMATIC_SCROLL_GRACE_MS) {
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

export interface ScrollFollowController {
  onContentGrown(isStreaming: boolean): void;
  scrollToBottom(smooth?: boolean): void;
  pin(): void;
  isPinned(): boolean;
  isJumpPillVisible(): boolean;
  refreshState(isStreaming: boolean): void;
  destroy(): void;
}

export function createScrollFollowController(
  el: HTMLElement,
  opts?: {
    onJumpPillChange?: (visible: boolean, isStreaming: boolean) => void;
    initialPinned?: boolean;
  },
): ScrollFollowController {
  let pinned = opts?.initialPinned ?? true;
  let pillVisible = false;
  let streamingNow = false;
  let prevY = el.scrollTop || 0;
  let prevH = el.scrollHeight || 0;
  let prevVh = el.clientHeight || 0;
  let prevDist = Math.max(0, prevH - prevY - prevVh);
  const guard = createProgrammaticScrollGuard();

  const updatePill = (isStreaming: boolean) => {
    streamingNow = isStreaming;
    const dist = Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
    const next = !pinned && shouldShowJumpToBottomPill({
      distanceFromRealBottom: dist,
      isStreaming,
      currentlyVisible: pillVisible,
    });
    if (next !== pillVisible) {
      pillVisible = next;
      opts?.onJumpPillChange?.(pillVisible, isStreaming);
    }
  };

  const applyScrollBottom = (smooth: boolean) => {
    guard.markProgrammatic();
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (smooth && typeof el.scrollTo === "function") {
      try {
        el.scrollTo({ top: maxTop, behavior: "smooth" });
      } catch {
        el.scrollTop = maxTop;
      }
    } else {
      el.scrollTop = maxTop;
    }
    prevY = el.scrollTop;
    prevH = el.scrollHeight;
    prevVh = el.clientHeight;
    prevDist = Math.max(0, prevH - prevY - prevVh);
  };

  const onWheel = (ev: WheelEvent) => {
    if (shouldUnpinOnWheel({
      deltaX: ev.deltaX,
      deltaY: ev.deltaY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    })) {
      pinned = false;
      updatePill(streamingNow);
    }
  };

  const onScroll = () => {
    const nextY = el.scrollTop;
    const nextH = el.scrollHeight;
    const nextVh = el.clientHeight;
    const nextDist = Math.max(0, nextH - nextY - nextVh);

    if (!guard.isProgrammatic()) {
      if (isUnchangedExtentUpwardScroll({
        prevY,
        nextY,
        prevContentHeight: prevH,
        nextContentHeight: nextH,
        prevViewportHeight: prevVh,
        nextViewportHeight: nextVh,
      })) {
        pinned = false;
      } else if (shouldRearmFollowOnScroll({
        prevDistanceFromBottom: prevDist,
        distanceFromBottom: nextDist,
      })) {
        pinned = true;
      }
    }
    prevY = nextY;
    prevH = nextH;
    prevVh = nextVh;
    prevDist = nextDist;
    updatePill(streamingNow);
  };

  el.addEventListener("wheel", onWheel, { passive: true });
  el.addEventListener("scroll", onScroll, { passive: true });

  return {
    onContentGrown(isStreaming: boolean): void {
      streamingNow = isStreaming;
      if (pinned) {
        applyScrollBottom(false);
        if (pillVisible) {
          pillVisible = false;
          opts?.onJumpPillChange?.(false, isStreaming);
        }
      } else {
        prevH = el.scrollHeight;
        prevVh = el.clientHeight;
        prevDist = Math.max(0, prevH - el.scrollTop - prevVh);
        updatePill(isStreaming);
      }
    },
    scrollToBottom(smooth = false): void {
      pinned = true;
      applyScrollBottom(smooth);
      if (pillVisible) {
        pillVisible = false;
        opts?.onJumpPillChange?.(false, streamingNow);
      }
    },
    pin(): void {
      pinned = true;
    },
    isPinned(): boolean {
      return pinned;
    },
    isJumpPillVisible(): boolean {
      return pillVisible;
    },
    refreshState(isStreaming: boolean): void {
      updatePill(isStreaming);
    },
    destroy(): void {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", onScroll);
    },
  };
}
