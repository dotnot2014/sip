/**
 * [INPUT]: GlobalHud 的延时剪藏、NSH 测试时钟和合成显示器布局。
 * [OUTPUT]: 校验选屏、窗口显隐、焦点切换和剪藏反馈时长。
 * [POS]: 系统快捷键回归。仅使用测试剪贴板和合成网页。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import type { Display } from "nsh/desktop";
import { hudDisplay, hudPosition } from "../src/utils/hudPlacement";

function screen(id: string, x: number, y: number, primary = false): Display {
  return {
    id, primary, name: id, scaleFactor: 2, cutouts: [],
    bounds: { origin: { x, y }, size: { width: 1512, height: 982 } },
    visibleBounds: { origin: { x, y: y + 30 }, size: { width: 1512, height: 952 } },
  };
}

test("桌面提示跟随鼠标所在屏幕，支持负坐标、相邻边界、拔屏和任务栏", () => {
  const main = screen("内建", 0, 0, true);
  const external = screen("外接", 1512, 0);
  const left = screen("左上", -1512, -300);
  const list = [main, external, left];
  expect(hudDisplay(list, main.id, [1512, 42])).toEqual(external);
  expect(hudDisplay(list, external.id, [-300, -100])).toEqual(left);
  expect(hudPosition(left)).toEqual({x:-364, y:-252});
  expect(hudDisplay(list, external.id, [])).toEqual(external);
  expect(hudDisplay([main], left.id)).toEqual(main);
  expect(hudDisplay([])).toBe(undefined);
});

function setup(path = "ok") {
  return open("./GlobalHud.tsx", { platform:"macos", clock:{}, clipboard:"https://example.org/" + path });
}

test("主窗口隐藏时，进度和成功提示在同一个非聚焦窗口内显示并自动关闭", async () => {
  using app = await setup();
  await app.window("main").pressClose();
  await app.wait(180);
  const hud = app.window("global-hud");
  expect(hud.state()?.visible).toBe(true);
  expect(hud.state()?.focused).toBe(false);
  await app.wait(900);
  expect(hud.state()?.visible).toBe(true);
  expect(app.window("main").state()?.visible).toBe(false);
  await app.wait(3500);
  expect(app.windowIds()).toEqual(["main"]);
});

test("切到其他应用后显示失败原因，提示保留五秒", async () => {
  using app = await setup("fail");
  await app.setLifecycle("inactive");
  await app.press("id:clip");
  await app.wait(80);
  expect(app.shows("text:正在静默剪藏…")).toBe(true);
  await app.wait(850);
  expect(app.shows("text:剪藏失败")).toBe(true);
  expect(app.window("global-hud").state()?.focused).toBe(false);
  await app.wait(4000);
  expect(app.window("global-hud").state()?.visible).toBe(true);
  await app.wait(900);
  expect(app.windowIds()).toEqual(["main"]);
});

test("剪藏途中切回 Sip，应用内接收结果并收起桌面进度", async () => {
  using app = await setup();
  await app.setLifecycle("inactive");
  await app.press("id:clip");
  await app.wait(100);
  expect(app.window("global-hud").state()?.visible).toBe(true);
  await app.setLifecycle("active");
  await app.wait(800);
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.shows("text:已收入「测试文章」，抽空在剪藏细品")).toBe(true);
});

test("后台剪藏成功显示查看按钮且停留更久，点击查看唤起主窗口并打开内容", async () => {
  using app = await setup("view-ok");
  await app.setLifecycle("inactive");
  await app.press("id:clip-with-view");
  await app.wait(850);
  expect(app.window("global-hud").state()?.visible).toBe(true);
  expect(app.shows("id:global-hud-action")).toBe(true);
  expect(app.shows("text:查看")).toBe(true);
  await app.wait(3800);
  expect(app.window("global-hud").state()?.visible).toBe(true);
  await app.press("id:global-hud-action");
  await app.wait(100);
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.shows("text:已打开：测试文章")).toBe(true);
});

test("后台 HUD 带查看按钮时点击卡片主体仅关闭，不唤起主窗口或打开内容", async () => {
  using app = await setup("dismiss-only");
  await app.setLifecycle("inactive");
  await app.press("id:clip-with-view");
  await app.wait(850);
  expect(app.shows("id:global-hud-action")).toBe(true);
  await app.press("id:global-hud-dismiss");
  await app.wait(100);
  expect(app.windowIds()).toEqual(["main"]);
  expect(app.shows("text:未打开文章")).toBe(true);
});

test("前台静默剪藏完成后应用内 Toast 带查看按钮并可直达文章", async () => {
  using app = await setup("fg-view");
  await app.setLifecycle("active");
  await app.press("id:clip-with-view");
  await app.wait(850);
  expect(app.shows("text:已收入「测试文章」，抽空在剪藏细品")).toBe(true);
  expect(app.shows("id:toast-action")).toBe(true);
  expect(app.shows("text:查看")).toBe(true);
  await app.press("id:toast-action");
  await app.wait(100);
  expect(app.shows("text:已打开：测试文章")).toBe(true);
});
