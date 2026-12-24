/**
 * [INPUT]: windowPlacementGuard 的纯逻辑与可控时钟。
 * [OUTPUT]: 验证显示器短暂变化后恢复半屏位置，调整期内的系统改动不被记住，各显示器配置分别记忆。
 * [POS]: src/utils 单元测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { describe, expect, test } from "nsh/test";
import { createPlacementGuard, displaysKey } from "./windowPlacementGuard";

const screen = (id: string, width: number, height: number) => ({ id, bounds: { origin: { x: 0, y: 0 }, size: { width, height } } });
const wide = displaysKey([screen("1", 3440, 1440)]);
const fallback = displaysKey([screen("1", 1920, 1080)]);
const half = { x: 0, y: 30, width: 1720, height: 1320 };

describe("windowPlacementGuard", () => {
  test("显示器短暂变化后放回用户摆好的半屏位置", () => {
    let t = 0;
    const guard = createPlacementGuard({ settleMs: 4000, now: () => t });
    guard.onBounds(half, wide);
    guard.onDisplays(fallback);
    t += 500;
    guard.onBounds({ x: 0, y: 30, width: 980, height: 960 }, fallback);
    guard.onDisplays(wide);
    t += 800;
    guard.onBounds({ x: 0, y: 30, width: 1755, height: 1320 }, wide);
    t += 1200;
    expect(guard.restoreTarget({ x: 0, y: 30, width: 1755, height: 1320 }, wide)).toEqual(half);
    expect(guard.restoreTarget(half, wide)).toBe(null);
  });

  test("平时没有显示器变化时不干预，用户调整会被记住", () => {
    let t = 0;
    const guard = createPlacementGuard({ now: () => t });
    guard.onBounds(half, wide);
    guard.onBounds({ x: 100, y: 30, width: 1200, height: 900 }, wide);
    expect(guard.restoreTarget(half, wide)).toBe(null);
    guard.onDisplays(fallback);
    guard.onDisplays(wide);
    t += 1000;
    expect(guard.restoreTarget(half, wide)).toEqual({ x: 100, y: 30, width: 1200, height: 900 });
  });

  test("换到从没摆过的显示器配置时不动窗口，调整期过后不再干预", () => {
    let t = 0;
    const guard = createPlacementGuard({ settleMs: 4000, now: () => t });
    guard.onBounds(half, wide);
    guard.onDisplays(fallback);
    t += 1000;
    expect(guard.restoreTarget({ x: 0, y: 30, width: 980, height: 960 }, fallback)).toBe(null);
    t += 5000;
    guard.onBounds({ x: 0, y: 30, width: 1000, height: 900 }, fallback);
    expect(guard.disturbed()).toBe(false);
  });
});
