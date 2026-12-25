/**
 * [INPUT]: windowPlacementGuard 的纯逻辑与可控时钟。
 * [OUTPUT]: 验证显示器短暂变化后恢复半屏位置；系统先挪窗口、后发显示器通知时临时尺寸不被记住；各显示器配置分别记忆。
 * [POS]: src/utils 单元测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { describe, expect, test } from "nsh/test";
import { createPlacementGuard, displaysKey } from "./windowPlacementGuard";

const screen = (id: string, width: number, height: number) => ({ id, bounds: { origin: { x: 0, y: 0 }, size: { width, height } } });
const wide = displaysKey([screen("1", 3440, 1440)]);
const fallback = displaysKey([screen("1", 1920, 1080)]);
const half = { x: 0, y: 30, width: 1720, height: 1320 };

function placed(guard: ReturnType<typeof createPlacementGuard>, clock: { t: number }, bounds: typeof half, key: string) {
  guard.onBounds(bounds, key);
  clock.t += 3100;
  return guard.commit(key);
}

describe("windowPlacementGuard", () => {
  test("显示器短暂断开、系统先挪窗口后发通知时，仍放回用户摆好的半屏位置", () => {
    const clock = { t: 0 };
    const guard = createPlacementGuard({ now: () => clock.t });
    expect(placed(guard, clock, half, wide)).toBe(true);
    // 系统先把窗口压小，此时显示器列表还没更新。
    guard.onBounds({ x: 0, y: 30, width: 980, height: 960 }, wide);
    clock.t += 300;
    guard.onDisplays(fallback);
    clock.t += 3000;
    expect(guard.commit(wide)).toBe(false);
    guard.onDisplays(wide);
    clock.t += 500;
    guard.onBounds({ x: 0, y: 30, width: 3081, height: 1320 }, wide);
    clock.t += 1200;
    expect(guard.restoreTarget({ x: 0, y: 30, width: 3081, height: 1320 }, wide)).toEqual(half);
    expect(guard.restoreTarget(half, wide)).toBe(null);
  });

  test("平时用户调整稳定后被记住，未稳定的中间尺寸不记", () => {
    const clock = { t: 0 };
    const guard = createPlacementGuard({ now: () => clock.t });
    placed(guard, clock, half, wide);
    guard.onBounds({ x: 50, y: 30, width: 1500, height: 900 }, wide);
    clock.t += 1000;
    expect(guard.commit(wide)).toBe(false);
    expect(placed(guard, clock, { x: 100, y: 30, width: 1200, height: 900 }, wide)).toBe(true);
    guard.onDisplays(fallback);
    guard.onDisplays(wide);
    clock.t += 1000;
    expect(guard.restoreTarget(half, wide)).toEqual({ x: 100, y: 30, width: 1200, height: 900 });
  });

  test("换到从没摆过的显示器配置时不动窗口，调整期过后不再干预", () => {
    const clock = { t: 0 };
    const guard = createPlacementGuard({ settleMs: 6000, now: () => clock.t });
    placed(guard, clock, half, wide);
    guard.onDisplays(fallback);
    clock.t += 1000;
    expect(guard.restoreTarget({ x: 0, y: 30, width: 980, height: 960 }, fallback)).toBe(null);
    clock.t += 6000;
    expect(guard.disturbed()).toBe(false);
    expect(placed(guard, clock, { x: 0, y: 30, width: 1000, height: 900 }, fallback)).toBe(true);
  });
});
