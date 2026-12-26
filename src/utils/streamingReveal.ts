/**
 * [INPUT]: depends on effect and signal from "nsh"; pure helpers (markComposerTyping, isComposerTypingRecently, commonPrefixLength, advanceRevealLength) have zero external dependencies
 * [OUTPUT]: exports markComposerTyping, isComposerTypingRecently, commonPrefixLength, advanceRevealLength, and createStreamingReveal (adaptive CJK-aware streaming text pacer that preserves common prefixes on in-place rewrites/contractions and throttles while typing)
 * [POS]: Shared streaming reveal stabilizer consumed by AiArtifactMessage and AiUnifiedComposer across Article, Media, and Book AI chat panels
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, signal } from "nsh";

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
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/**
 * Adaptive streaming reveal controller (inspired by Cindy's streamingReveal.ts).
 * - When `streaming()` is false, exposes `sourceText()` immediately with zero delay.
 * - While streaming, paces bursty network chunks smoothly at 55~720 chars/sec.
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
  let lastTickAt = 0;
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
    revealedText = nextText;
    revealedLen = nextText.length;
    if (revealedSig() !== nextText) revealedSig.set(nextText);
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
        if (revealedSig() !== target) emitRevealed(target);
        return;
      }
      const typing = isComposerTypingRecently(now);
      if (typing && now - lastEmitAt < 48) {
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
        emitRevealed(nextLen >= target.length ? target : target.slice(0, nextLen));
      }
      if (revealedLen < target.length) {
        scheduleTick();
      }
    }, delayMs);
  }

  effect(() => {
    const target = sourceText();
    const isLive = streaming();
    targetRef = target;
    if (!isLive) {
      clearTimer();
      lastTickAt = 0;
      emitRevealed(target);
      return;
    }
    if (target.length === 0) {
      clearTimer();
      lastTickAt = 0;
      emitRevealed("");
      return;
    }
    if (revealedText.length > 0) {
      const lcp = commonPrefixLength(revealedText, target);
      if (lcp === revealedText.length) {
        // Normal monotonic append — keep revealedLen unchanged.
      } else if (lcp > 0) {
        // In-place rewrite or tail contraction sharing a prefix (e.g. URL shortening
        // or directive stripping): never replay from char 0.
        if (target.length <= revealedLen) {
          clearTimer();
          emitRevealed(target);
          return;
        }
        const keepLen = Math.max(lcp, Math.min(revealedLen, target.length));
        emitRevealed(target.slice(0, keepLen));
      } else {
        // Completely different text from character 0 (e.g. a brand-new turn/round).
        clearTimer();
        revealedText = "";
        revealedLen = 0;
        lastTickAt = Date.now();
        revealedSig.set("");
      }
    }
    if (revealedLen === 0 && target.length > 0) {
      lastTickAt = Date.now();
      lastEmitAt = lastTickAt;
      const firstLen = target.length <= 32 ? target.length : advanceRevealLength(0, target, 24, 360);
      emitRevealed(firstLen >= target.length ? target : target.slice(0, firstLen));
      if (revealedLen < target.length) scheduleTick();
      return;
    }
    if (revealedLen < target.length) {
      if (lastTickAt === 0) lastTickAt = Date.now();
      scheduleTick();
    } else if (revealedSig() !== target) {
      emitRevealed(target);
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
