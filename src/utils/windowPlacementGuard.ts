/**
 * [INPUT]: 窗口的 boundsChange 事件、displays() 显示器列表与时钟。
 * [OUTPUT]: createPlacementGuard：记住显示器配置稳定时用户摆好的窗口位置。显示器短暂断开或休眠唤醒、配置恢复后，把被系统改动的窗口放回原处。
 * [POS]: src/utils 的窗口位置守护。App.tsx 接入主窗口。逻辑与 NSH 解耦，便于单测。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface Rect { x: number; y: number; width: number; height: number }
/** 与 NSH 的 Display 同形：bounds 为 origin + size。 */
export interface ScreenInfo { id: string; bounds: { origin: { x: number; y: number }; size: { width: number; height: number } } }

/** 显示器配置的指纹：编号与整块区域。 */
export function displaysKey(screens: readonly ScreenInfo[]): string {
  return screens
    .map((s) => {
      const { origin, size } = s.bounds;
      return `${s.id}:${Math.round(origin.x)},${Math.round(origin.y)},${Math.round(size.width)}x${Math.round(size.height)}`;
    })
    .sort()
    .join("|");
}

function sameRect(a: Rect, b: Rect): boolean {
  return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1
    && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;
}

export interface PlacementGuardOptions {
  /** 显示器变化后多久内的窗口变动算系统改动，不记作用户摆放（毫秒）。 */
  settleMs?: number;
  now?: () => number;
}

export interface PlacementGuard {
  /** 窗口移动或缩放后调用（全屏、最小化时不要调用）。 */
  onBounds(bounds: Rect, screensKey: string): void;
  /** 显示器列表变化后调用，开始一段系统调整期。 */
  onDisplays(screensKey: string): void;
  /** 系统调整完后调用：当前显示器配置下用户上次摆好的位置与现状不同时返回它，否则 null。 */
  restoreTarget(current: Rect | null, screensKey: string): Rect | null;
  /** 是否处在显示器变化后的调整期。 */
  disturbed(): boolean;
}

export function createPlacementGuard(options: PlacementGuardOptions = {}): PlacementGuard {
  const settleMs = options.settleMs ?? 4000;
  const now = options.now ?? (() => Date.now());
  // 每种显示器配置各记一份：外接屏与笔记本屏各回各的位置。
  const placed = new Map<string, Rect>();
  let disturbedUntil = 0;
  let pending = false;

  return {
    onBounds(bounds, key) {
      if (now() < disturbedUntil) return;
      placed.set(key, { ...bounds });
    },
    onDisplays() {
      disturbedUntil = now() + settleMs;
      pending = true;
    },
    disturbed() {
      return pending && now() < disturbedUntil;
    },
    restoreTarget(current, key) {
      if (!pending) return null;
      // 调整期内系统可能多次改窗口，每次都放回；调整期过后不再干预。
      if (now() >= disturbedUntil) pending = false;
      const target = placed.get(key);
      if (!target || (current && sameRect(current, target))) return null;
      return { ...target };
    },
  };
}
