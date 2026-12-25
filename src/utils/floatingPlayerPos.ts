/**
 * [INPUT]: Pure TypeScript geometry helpers with zero external runtime dependencies
 * [OUTPUT]: exports FloatingPlayerSide, FloatingPlayerPos, FloatingPlayerBox, FloatingPlayerClampOpts, DEFAULT_FLOATING_PLAYER_POS, FLOATING_PLAYER_MARGIN, FLOATING_PLAYER_ORB_SIZE, FLOATING_PLAYER_PILL_PAD, FLOATING_PLAYER_BORDER, FLOATING_PLAYER_COLLAPSED_SIZE, FLOATING_PLAYER_EXPANDED_W, FLOATING_PLAYER_EXPANDED_H, parseFloatingPlayerPos, clampDragFrame, commitDragToFloatingPos, clampFloatingPlayerPos
 * [POS]: Shared positioning and clamping math for SubCast-style draggable single-orb floating mini players (used by BriefingMiniPlayer and regression tests)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export type FloatingPlayerSide = "left" | "right";

export interface FloatingPlayerPos {
  side: FloatingPlayerSide;
  edgeX: number;
  bottomY: number;
}

export interface FloatingPlayerBox {
  width: number;
  height: number;
}

export interface FloatingPlayerClampOpts {
  margin?: number;
  topSafeMargin?: number;
}

export const FLOATING_PLAYER_MARGIN = 12;
export const FLOATING_PLAYER_ORB_SIZE = 42;
export const FLOATING_PLAYER_PILL_PAD = 5;
export const FLOATING_PLAYER_BORDER = 1;
export const FLOATING_PLAYER_COLLAPSED_SIZE =
  FLOATING_PLAYER_ORB_SIZE + FLOATING_PLAYER_PILL_PAD * 2 + FLOATING_PLAYER_BORDER * 2;
export const FLOATING_PLAYER_EXPANDED_W = 458;
export const FLOATING_PLAYER_EXPANDED_H = FLOATING_PLAYER_COLLAPSED_SIZE;
export const FLOATING_CARD_EXPANDED_W = 376;
export const FLOATING_CARD_EXPANDED_H = 128;

export const DEFAULT_FLOATING_PLAYER_POS: FloatingPlayerPos = {
  side: "right",
  edgeX: 20,
  bottomY: 20,
};

const DEFAULT_TOP_SAFE_MARGIN = 44;

function resolveMargins(opts?: FloatingPlayerClampOpts): {
  margin: number;
  topSafeMargin: number;
} {
  const margin =
    typeof opts?.margin === "number" && Number.isFinite(opts.margin)
      ? Math.max(0, opts.margin)
      : FLOATING_PLAYER_MARGIN;
  const topSafeMargin =
    typeof opts?.topSafeMargin === "number" && Number.isFinite(opts.topSafeMargin)
      ? Math.max(margin, opts.topSafeMargin)
      : DEFAULT_TOP_SAFE_MARGIN;
  return { margin, topSafeMargin };
}

/**
 * Parses persisted JSON `{ side, edgeX, bottomY }` for the floating mini player.
 * Falls back to `DEFAULT_FLOATING_PLAYER_POS` (`custom: false`) when missing or invalid.
 */
export function parseFloatingPlayerPos(raw: string | null): {
  pos: FloatingPlayerPos;
  custom: boolean;
} {
  if (!raw) return { pos: DEFAULT_FLOATING_PLAYER_POS, custom: false };
  try {
    const parsed = JSON.parse(raw) as Partial<FloatingPlayerPos>;
    if (
      (parsed.side === "left" || parsed.side === "right") &&
      typeof parsed.edgeX === "number" &&
      Number.isFinite(parsed.edgeX) &&
      typeof parsed.bottomY === "number" &&
      Number.isFinite(parsed.bottomY)
    ) {
      return {
        pos: {
          side: parsed.side,
          edgeX: Math.max(FLOATING_PLAYER_MARGIN, Math.round(parsed.edgeX)),
          bottomY: Math.max(FLOATING_PLAYER_MARGIN, Math.round(parsed.bottomY)),
        },
        custom: true,
      };
    }
  } catch {
    // Ignore malformed persisted payloads
  }
  return { pos: DEFAULT_FLOATING_PLAYER_POS, custom: false };
}

/**
 * Clamps a live drag frame `{ left, bottom }` inside the current viewport bounds
 * while keeping the macOS top titlebar region clear.
 */
export function clampDragFrame(
  rawLeft: number,
  rawBottom: number,
  viewport: FloatingPlayerBox,
  box: FloatingPlayerBox,
  opts?: FloatingPlayerClampOpts
): { left: number; bottom: number } {
  const { margin, topSafeMargin } = resolveMargins(opts);
  const maxLeft = Math.max(margin, viewport.width - box.width - margin);
  const maxBottom = Math.max(margin, viewport.height - box.height - topSafeMargin);
  const left = Math.max(margin, Math.min(rawLeft, maxLeft));
  const bottom = Math.max(margin, Math.min(rawBottom, maxBottom));
  return {
    left: Math.round(left),
    bottom: Math.round(bottom),
  };
}

/**
 * Mirrors SubCast's `Chrome.tsx` MiniPlayer commit rule:
 * Keeps the exact dropped position (does NOT snap to screen walls), only choosing
 * the nearest horizontal anchor (`left` vs `right`) so hover-expand drawers open
 * inward without displacing the floating orb.
 */
export function commitDragToFloatingPos(
  frame: { left: number; bottom: number },
  viewport: FloatingPlayerBox,
  box: FloatingPlayerBox,
  opts?: FloatingPlayerClampOpts
): FloatingPlayerPos {
  const { margin } = resolveMargins(opts);
  const clamped = clampDragFrame(frame.left, frame.bottom, viewport, box, opts);
  const boxCenterX = clamped.left + box.width / 2;
  const side: FloatingPlayerSide = boxCenterX < viewport.width / 2 ? "left" : "right";
  const edgeX =
    side === "left"
      ? Math.max(margin, Math.round(clamped.left))
      : Math.max(margin, Math.round(viewport.width - (clamped.left + box.width)));
  const bottomY = Math.max(margin, Math.round(clamped.bottom));
  return { side, edgeX, bottomY };
}

/**
 * Re-clamps a persisted `FloatingPlayerPos` against the active viewport and current
 * box dimensions (e.g. window resize or orb ↔ expanded toggle), and returns the
 * resolved `left` coordinate needed to initialize a new drag session.
 */
export function clampFloatingPlayerPos(
  pos: FloatingPlayerPos,
  viewport: FloatingPlayerBox,
  box: FloatingPlayerBox,
  opts?: FloatingPlayerClampOpts
): { edgeX: number; bottomY: number; left: number } {
  const { margin, topSafeMargin } = resolveMargins(opts);
  const maxEdgeX = Math.max(margin, viewport.width - box.width - margin);
  const maxBottomY = Math.max(margin, viewport.height - box.height - topSafeMargin);
  const edgeX = Math.round(Math.max(margin, Math.min(pos.edgeX, maxEdgeX)));
  const bottomY = Math.round(Math.max(margin, Math.min(pos.bottomY, maxBottomY)));
  const left =
    pos.side === "left"
      ? edgeX
      : Math.round(Math.max(margin, viewport.width - edgeX - box.width));
  return { edgeX, bottomY, left };
}
