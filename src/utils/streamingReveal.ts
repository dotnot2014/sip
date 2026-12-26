/**
 * [INPUT]: depends on effect, reduceMotion and signal from "nsh"; pure helpers (markComposerTyping, isComposerTypingRecently, commonPrefixLength, advanceRevealLength) have zero external dependencies
 * [OUTPUT]: 长回复分批追上最新文本，减少动态效果时直接显示。exports markComposerTyping, isComposerTypingRecently, commonPrefixLength, advanceRevealLength, and createStreamingReveal (adaptive CJK-aware streaming text pacer that preserves common prefixes on in-place rewrites/contractions and throttles while typing)
 * [POS]: Shared streaming reveal stabilizer consumed by AiArtifactMessage and AiUnifiedComposer across Article, Media, and Book AI chat panels
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, reduceMotion, signal } from "nsh";

const BREAK_AFTER = /[\s.,;:!?)\]}>，。；：！？、）】」』》…—-]/;
const WIDE_CHAR = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;

let lastComposerTypingAt = 0;

/** Record user typing activity in any AI composer so streaming reveal yields CPU/frame budget. */
export function markComposerTyping(now = Date.now()): void {
  lastComposerTypingAt = now;
}

/** True when the user typed in the composer within `windowMs` (default 450ms). */
export function isComposerTypingRecently(now = Date.now(), windowMs = 450): boolean {
  return lastComposerTypingAt > 0 && now - lastComposerTypingAt <= windowMs;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isCleanCutPoint(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return true;
  const before = text[index - 1]!;
  const after = text[index]!;
  return (
    /\s/.test(after) ||
    BREAK_AFTER.test(before) ||
    WIDE_CHAR.test(before) ||
    WIDE_CHAR.test(after)
  );
}

/**
 * Pure step function advancing a revealed prefix length smoothly toward `targetText.length`,
 * snapping up to 16 chars forward to a CJK/punctuation/whitespace boundary and never splitting
 * UTF-16 surrogate pairs.
 */
export function advanceRevealLength(
  currentLen: number,
  targetText: string,
  dtMs: number,
  charsPerSec: number
): number {
  const total = targetText.length;
  if (total === 0) return 0;
  if (currentLen >= total) return total;
  const safeDt = Math.max(0, Math.min(250, dtMs));
  const step = Math.max(1, Math.round((Math.max(20, charsPerSec) * safeDt) / 1000));
  return nextBoundary(currentLen, targetText, step);
}

function nextBoundary(currentLen: number, targetText: string, step: number): number {
  const total = targetText.length;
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

  // Never split a surrogate pair (e.g. emoji)
  if (next > 0 && next < total && isHighSurrogate(targetText.charCodeAt(next - 1))) {
    next = Math.min(total, next + 1);
  }
  return next;
}

/** Returns the UTF-16 length of the shared leading prefix between `a` and `b`. */
export function commonPrefixLength(a: string, b: string): number {
  if (a.length <= b.length ? b.startsWith(a) : a.startsWith(b)) return Math.min(a.length, b.length);
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/**
 * Adaptive streaming reveal controller (inspired by Cindy's streamingReveal.ts).
 * - When `streaming()` is false, exposes `sourceText()` immediately with zero delay.
 * - 追加的小分片立即显示。收到最后一个大分片后，最多再刷新四次。
 * - On in-place rewrites or tail contractions sharing a leading prefix (e.g. URL rewriting
 *   or directive stripping), preserves the revealed prefix instead of replaying from char 0.
 * - When user is actively typing in the composer, reduces emit cadence to ~50ms.
 */
export function createStreamingReveal(
  sourceText: () => string,
  streaming: () => boolean
): { text: () => string; dispose: () => void } {
  const revealedSig = signal("");
  let targetRef = "";
  let revealedText = "";
  let revealedLen = 0;
  let framesLeft = 0;
  let lastEmitAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function emitRevealed(nextText: string) {
    if (revealedText === nextText) return;
    revealedText = nextText;
    revealedLen = nextText.length;
    revealedSig.set(nextText);
  }

  function scheduleTick() {
    if (disposed || timer !== null) return;
    const delayMs = isComposerTypingRecently() ? 50 : 24;
    timer = setTimeout(() => {
      timer = null;
      if (disposed) return;
      const now = Date.now();
      const target = targetRef;
      if (revealedLen >= target.length) {
        emitRevealed(target);
        return;
      }
      const typing = isComposerTypingRecently(now);
      if (typing && now - lastEmitAt < 48) {
        scheduleTick();
        return;
      }
      // 连续追加也不延后已排定的帧。输入时减少刷新，给编辑器留出时间。
      const backlog = target.length - revealedLen;
      const step = Math.ceil(backlog / Math.max(1, framesLeft));
      framesLeft--;
      const nextLen = nextBoundary(revealedLen, target, step);
      if (nextLen !== revealedLen) {
        lastEmitAt = now;
        emitRevealed(nextLen >= target.length ? target : target.slice(0, nextLen));
      }
      if (revealedLen < target.length) {
        scheduleTick();
      }
    }, delayMs);
  }

  effect(() => {
    if (disposed) return;
    const target = sourceText();
    const isLive = streaming();
    targetRef = target;
    if (!isLive || !target || reduceMotion()) {
      clearTimer();
      emitRevealed(target);
      return;
    }
    const shared = commonPrefixLength(revealedText, target);
    if (!shared) {
      // 首包和下一轮直接替换，避免空白帧。
      clearTimer();
      const first = target.length <= 32 ? target.length : nextBoundary(0, target, 9);
      emitRevealed(target.slice(0, first));
      lastEmitAt = Date.now();
    } else if (shared < revealedLen) {
      // 已显示的链接被重写或截短时，不重播前文，也不拆开表情。
      const end = revealedLen + (isHighSurrogate(target.charCodeAt(revealedLen - 1)) ? 1 : 0);
      emitRevealed(target.slice(0, end));
    }
    const backlog = target.length - revealedLen;
    if (backlog <= 0) {
      clearTimer();
    } else if (backlog <= 12 && !isComposerTypingRecently()) {
      clearTimer();
      emitRevealed(target);
      lastEmitAt = Date.now();
    } else {
      framesLeft = isComposerTypingRecently() ? 2 : Math.min(4, Math.ceil(backlog / 12));
      scheduleTick();
    }
  });

  return {
    text: () => revealedSig(),
    dispose: () => {
      disposed = true;
      clearTimer();
    },
  };
}
