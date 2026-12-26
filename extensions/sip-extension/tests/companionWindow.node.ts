/**
 * [INPUT]: 模拟扩展窗口、标签切换、麦克风错误与独立模型目录。
 * [OUTPUT]: 验证伴读窗按来源复用、拒绝时回退、权限说明和密钥入口。
 * [POS]: Safari 和 Chrome 共用的离线回归。无需用户账户。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { activeSource, createCompanionWindows, safariExtension, windowSource } from "../src/lib/companionWindow.ts";
import { drawerWidth } from "../src/lib/companionDrawer.ts";
import { classifyMicError } from "../src/lib/micPermission.ts";
import { availableProviderPresets } from "../src/lib/standalone/providers.ts";

const safari = { getURL: (p: string) => "safari-web-extension://sip/" + p };

test("独立伴读按来源窗口合并打开请求，关闭和失效后可重新打开", async () => {
  const panel = createCompanionWindows();
  const urls: string[] = [], focused: number[] = [];
  let removed!: (id: number) => void;
  const api = {
    runtime: safari,
    windows: {
      create: async ({url}: {url: string}) => ({ id: 100 + urls.push(url) }),
      update: async (id: number) => { focused.push(id); if (id === 102) throw new Error("已关闭"); },
      onRemoved: { addListener: (fn: typeof removed) => { removed = fn; } },
    },
  };
  assert.equal(safariExtension(api), true);
  assert.deepEqual(await Promise.all([panel.open(7, api), panel.open(7, api)]), [true, true]);
  assert.deepEqual(urls, ["safari-web-extension://sip/sidepanel.html?sourceWindow=7"]);
  await panel.open(7, api);
  await panel.open(8, api);
  await panel.open(8, api);
  assert.deepEqual(focused, [101, 102]);
  assert.equal(urls.length, 3);
  removed(101);
  await panel.open(7, api);
  removed(7);
  await panel.open(7, api);
  assert.equal(urls.length, 5);
});

test("窗口能力不可用或拒绝时可回到抽屉，Chrome 保持原生侧栏", async () => {
  const panel = createCompanionWindows();
  assert.equal(await panel.open(3, { runtime: safari }), false);
  assert.equal(await panel.open(3, { runtime: safari, windows: {
    create: async () => { throw new Error("拒绝弹窗"); },
  } }), false);
  assert.equal(await panel.open(3, { runtime: {getURL: p => "chrome-extension://sip/" + p},
    windows: { create: async () => ({id: 18}) } }), false);
  assert.deepEqual(activeSource(windowSource("")), {active: true, currentWindow: true});
  assert.deepEqual(activeSource(windowSource("?sourceWindow=0")), {active: true, windowId: 0});
  for (const id of ["", "-1", "NaN", "1.5", "1e2", "9007199254740992"]) {
    assert.throws(() => windowSource("?sourceWindow=" + id));
  }
});

test("Safari 网站和系统权限提示分开，Chrome 侧栏保留独立授权", () => {
  const opts = { safari: true, permissionState: "denied", isSidePanel: false, isDrawer: true } as const;
  const err = { name: "NotAllowedError" };
  for (const name of ["NotAllowedError", "SecurityError", "PermissionDeniedError"]) {
    const reason = classifyMicError({ name }, opts);
    assert.match(reason.message, /Safari.*网站/);
    assert.equal(reason.actionKind, "retry");
  }
  assert.match(classifyMicError(err, {...opts, permissionState:"granted"}).message, /系统设置/);
  assert.equal(classifyMicError(err, {...opts, safari:false, isSidePanel:true, isDrawer:false}).actionKind, "open-chrome-settings");
});

test("Safari 保留支持密钥的厂商，隐藏必须走登录回调的入口", () => {
  const before = availableProviderPresets(true);
  const available = availableProviderPresets(false);
  assert.ok(available.every(p => p.tier !== "oauth" && !p.oauthKind));
  assert.ok(!available.some(p => p.id === "chatgpt" || p.id === "codex"));
  for (const id of ["openrouter","tokendance"]) {
    const one = available.find(p => p.id === id)!;
    const original = before.find(p => p.id === id)!;
    assert.equal(one.tier, "api");
    assert.equal(one.keyRequired, true);
    assert.equal(one.baseUrl, original.baseUrl);
    assert.equal(original.tier, "oauth");
  }
});

test("抽屉宽度不挤出窄窗，宽屏保留上下界", () => {
  assert.equal(drawerWidth(388, 1440), 388);
  assert.equal(drawerWidth(200, 1000), 320);
  assert.equal(drawerWidth(950, 1600), 720);
  assert.equal(drawerWidth(720, 300), 282);
});

test("后台只接受 Safari 工具栏的原标签请求，拒绝新窗时回到原网页", async t => {
  type Mock = Record<string, unknown>;
  let handler!: (msg: Mock, sender: Mock) => Promise<{ok: boolean; mode?: string}>;
  let fail = false;
  const drawers: number[] = [];
  const opened: string[] = [];
  const browser = {
    runtime: { ...safari, onMessage: {addListener: (fn: typeof handler) => { handler = fn; }} },
    windows: { create: async ({url}: {url: string}) => {
      if (fail) throw new Error("拒绝打开弹窗");
      opened.push(url);
      return {id: 19};
    } },
    tabs: {
      query: async (query: unknown) => {
        assert.deepEqual(query, {windowId: 8, active: true});
        return [{id: 23, windowId: 8}];
      },
      sendMessage: async (id: number, m: Mock) => {
        assert.equal(m.type, "TOGGLE_COMPANION_DRAWER");
        drawers.push(id);
        return {ok:true};
      },
    },
  };
  for (const [key, value] of Object.entries({browser, defineBackground: (callback: () => void) => callback()})) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value, configurable:true});
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  await import("../src/entrypoints/background.ts");
  const msg = {type:"SIP_OPEN_COMPANION_WINDOW", tabId:23, windowId:8};
  const popup = {url:safari.getURL("popup.html")};
  assert.equal((await handler(msg, {url:"https://example.invalid/popup.html"})).ok, false);
  assert.equal((await handler({...msg, tabId:22}, popup)).ok, false);
  assert.deepEqual(opened, []);
  assert.equal((await handler(msg, popup)).mode, "window");
  assert.deepEqual(opened, [safari.getURL("sidepanel.html?sourceWindow=8")]);
  fail = true;
  assert.equal((await handler(msg, popup)).mode, "drawer");
  assert.deepEqual(drawers, [23]);
});
