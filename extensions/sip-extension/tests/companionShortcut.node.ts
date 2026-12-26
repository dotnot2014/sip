/**
 * [INPUT]: 模拟浏览器命令、标签列表、侧栏和网页消息。
 * [OUTPUT]: 验证侧栏立即收到触发标签。拒绝打开或缺少侧栏时，抽屉跟随原标签。
 * [POS]: 扩展后台的伴读命令回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import { test } from "node:test";

test("伴读保留命令的用户手势，并把抽屉回退送给触发标签", async (t) => {
  type Tab = { id?: number; windowId?: number };
  type Message = Record<string, unknown>;
  let command!: (name: string, source?: Tab) => void;
  let message!: (request: Message, sender: { tab?: Tab }) => Promise<unknown>;
  const targets: Array<{ tabId: number } | { windowId: number }> = [];
  const drawers: number[] = [];
  const queries: unknown[] = [];
  const source = { id: 41, windowId: 42 };
  let denyPanel = false;
  let sourceClosed = false;
  const sidePanel = {
    async open(target: (typeof targets)[number]) {
      targets.push(target);
      if (denyPanel) throw new Error("side panel unavailable");
    },
  };
  const chrome = { sidePanel: sidePanel as typeof sidePanel | undefined };
  const browser = {
    runtime: { onMessage: { addListener: (handler: typeof message) => { message = handler; } } },
    commands: { onCommand: { addListener: (handler: typeof command) => { command = handler; } } },
    tabs: {
      async query(query: unknown) {
        queries.push(query);
        return [{ id: 99, windowId: 42 }];
      },
      async sendMessage(id: number, request: Message) {
        assert.equal(request.type, "TOGGLE_COMPANION_DRAWER");
        drawers.push(id);
        if (sourceClosed && id === source.id) throw new Error("No tab with that ID");
        return { ok: true, open: true };
      },
    },
  };
  for (const [name, value] of Object.entries({ chrome, browser, defineBackground: (main: () => void) => main() })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  await import("../src/entrypoints/background.ts");

  command("open-companion", source);
  assert.deepEqual(targets, [{ tabId: 41 }]);
  assert.deepEqual(queries, []);
  assert.deepEqual(drawers, []);
  command("open-companion", { windowId: 42 });
  assert.deepEqual(targets, [{ tabId: 41 }, { windowId: 42 }]);

  denyPanel = true;
  assert.deepEqual(await message({ type: "SIP_OPEN_COMPANION", tabId: 41, windowId: 42 }, {}), { ok: true, mode: "drawer" });
  assert.deepEqual(drawers, [41]);
  assert.deepEqual(queries, []);

  chrome.sidePanel = undefined;
  command("open-companion", source);
  assert.deepEqual(drawers, [41, 41]);
  assert.deepEqual(await message({ type: "SIP_OPEN_COMPANION" }, { tab: source }), { ok: true, mode: "drawer" });
  sourceClosed = true;
  assert.deepEqual(await message({ type: "SIP_OPEN_COMPANION" }, { tab: source }), {
    ok: false, mode: "drawer", error: "无法打开此页的 Sip 伴读，请刷新原网页后重试",
  });
  assert.deepEqual(drawers, [41, 41, 41, 41]);
  assert.deepEqual(queries, []);

  assert.deepEqual(await message({ type: "SIP_OPEN_COMPANION", windowId: 42 }, {}), { ok: true, mode: "drawer" });
  assert.deepEqual(queries, [{ active: true, windowId: 42 }]);
  assert.equal(drawers.at(-1), 99);
});

test("Alt+T 优先翻译选区，Alt+Q 保留侧栏手势并在失败时回退抽屉引用", async (t) => {
  type Tab = { id?: number; windowId?: number; url?: string };
  type Message = Record<string, unknown>;
  let command!: (name: string, source?: Tab) => void;
  let message!: (request: Message, sender: { tab?: Tab }) => Promise<unknown>;
  const targets: Array<{ tabId: number } | { windowId: number }> = [];
  const sentToTabs: Array<{ id: number; request: Message }> = [];
  const runtimeMessages: Message[] = [];
  const source: Tab = { id: 51, windowId: 52, url: "https://example.invalid/read" };
  let denyPanel = false;
  const sidePanel = {
    async open(target: (typeof targets)[number]) {
      targets.push(target);
      if (denyPanel) throw new Error("side panel unavailable");
    },
  };
  const chrome = { sidePanel: sidePanel as typeof sidePanel | undefined };
  const browser = {
    runtime: {
      onMessage: { addListener: (handler: typeof message) => { message = handler; } },
      async sendMessage(request: Message) {
        runtimeMessages.push(request);
        return undefined;
      },
    },
    commands: { onCommand: { addListener: (handler: typeof command) => { command = handler; } } },
    tabs: {
      async query() {
        return [source];
      },
      async sendMessage(id: number, request: Message) {
        sentToTabs.push({ id, request });
        if (request.type === "READ_SELECTION_FOR_ASK") {
          return { ok: true, text: "Selected quote", url: source.url };
        }
        return { ok: true, open: true };
      },
    },
  };
  for (const [name, value] of Object.entries({ chrome, browser, defineBackground: (main: () => void) => main() })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  await import(`../src/entrypoints/background.ts?case=ask-selection-${Date.now()}`);

  command("toggle-bilingual", source);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sentToTabs[0], { id: 51, request: { type: "TOGGLE_BILINGUAL", preferSelection: true } });

  command("ask-selection", source);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(targets, [{ tabId: 51 }]);
  assert.deepEqual(sentToTabs[1], { id: 51, request: { type: "READ_SELECTION_FOR_ASK" } });
  assert.deepEqual(runtimeMessages.at(-1), {
    type: "SIP_SIDE_QUOTE_SELECTION",
    tabId: 51,
    url: source.url,
    quote: "Selected quote",
  });
  const pending = await message({ type: "SIP_TAKE_PENDING_QUOTE", tabId: 51 }, {});
  assert.deepEqual(pending, { ok: true, url: source.url, quote: "Selected quote" });

  denyPanel = true;
  await message({
    type: "SIP_ASK_SELECTION",
    text: "Drawer quote",
    url: source.url,
    translation: "抽屉译文",
    engineLabel: "Google 翻译",
    question: "啥意思",
  }, { tab: source });
  assert.deepEqual(sentToTabs.at(-1), {
    id: 51,
    request: {
      type: "OPEN_COMPANION_ASK_SELECTION",
      text: "Drawer quote",
      translation: "抽屉译文",
      engineLabel: "Google 翻译",
      question: "啥意思",
    },
  });

  denyPanel = false;
  await message({
    type: "SIP_ASK_SELECTION",
    text: "Panel quote",
    url: source.url,
    translation: "侧栏译文",
    engineLabel: "微软翻译",
    question: "展开说说",
  }, { tab: source });
  assert.deepEqual(runtimeMessages.at(-1), {
    type: "SIP_SIDE_QUOTE_SELECTION",
    tabId: 51,
    url: source.url,
    quote: "Panel quote",
    translation: "侧栏译文",
    engineLabel: "微软翻译",
    question: "展开说说",
  });
  const handedOff = await message({ type: "SIP_TAKE_PENDING_QUOTE", tabId: 51 }, {});
  assert.deepEqual(handedOff, {
    ok: true,
    url: source.url,
    quote: "Panel quote",
    translation: "侧栏译文",
    engineLabel: "微软翻译",
    question: "展开说说",
  });
});

test("再次按下伴读侧栏快捷键会发送 CLOSE 收起已打开的侧栏，断开后再次按下重新打开", async (t) => {
  type Tab = { id?: number; windowId?: number };
  type MockPort = {
    name: string;
    postMessage: (msg: unknown) => void;
    onMessage: { addListener: (cb: (msg: unknown) => void) => void };
    onDisconnect: { addListener: (cb: () => void) => void };
  };
  let command!: (name: string, source?: Tab) => void;
  let onConnect!: (port: MockPort) => void;
  const opens: Array<{ tabId: number } | { windowId: number }> = [];
  const posted: unknown[] = [];
  const source: Tab = { id: 61, windowId: 62 };
  const chrome = {
    sidePanel: {
      async open(target: (typeof opens)[number]) {
        opens.push(target);
      },
    },
  };
  const browser = {
    runtime: {
      onMessage: { addListener: () => {} },
      onConnect: { addListener: (cb: typeof onConnect) => { onConnect = cb; } },
    },
    commands: { onCommand: { addListener: (handler: typeof command) => { command = handler; } } },
    tabs: {
      async query() { return [source]; },
      async sendMessage() { return { ok: true }; },
    },
  };
  for (const [name, value] of Object.entries({ chrome, browser, defineBackground: (main: () => void) => main() })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  await import(`../src/entrypoints/background.ts?case=toggle-close-${Date.now()}`);

  // 1. Panel closed -> opens
  command("open-companion", source);
  assert.deepEqual(opens, [{ tabId: 61 }]);

  // 2. Panel connects lifecycle port & announces window/tab
  let msgCb!: (msg: unknown) => void;
  let discCb!: () => void;
  onConnect({
    name: "sip-sidepanel-lifecycle",
    postMessage: (m) => { posted.push(m); },
    onMessage: { addListener: (cb) => { msgCb = cb; } },
    onDisconnect: { addListener: (cb) => { discCb = cb; } },
  });
  msgCb({ type: "HELLO", windowId: 62, tabId: 61 });

  // 3. Pressing open-companion again sends CLOSE instead of calling sidePanel.open
  command("open-companion", source);
  assert.deepEqual(posted, [{ type: "CLOSE" }]);
  assert.equal(opens.length, 1);

  // 4. After port disconnects, pressing open-companion reopens side panel
  discCb();
  command("open-companion", source);
  assert.equal(opens.length, 2);
});

test("录制快捷键期间连接 sip-shortcut-recorder 会拦截自身命令并回传，断开后恢复执行", async (t) => {
  type Tab = { id?: number; windowId?: number };
  type MockPort = {
    name: string;
    postMessage: (msg: unknown) => void;
    onMessage: { addListener: (cb: (msg: unknown) => void) => void };
    onDisconnect: { addListener: (cb: () => void) => void };
  };
  let command!: (name: string, source?: Tab) => void;
  let onConnect!: (port: MockPort) => void;
  const opens: Array<{ tabId: number } | { windowId: number }> = [];
  const posted: unknown[] = [];
  const source: Tab = { id: 71, windowId: 72 };
  const chrome = {
    sidePanel: {
      async open(target: (typeof opens)[number]) {
        opens.push(target);
      },
    },
  };
  const browser = {
    runtime: {
      onMessage: { addListener: () => {} },
      onConnect: { addListener: (cb: typeof onConnect) => { onConnect = cb; } },
    },
    commands: {
      onCommand: { addListener: (handler: typeof command) => { command = handler; } },
      async getAll() {
        return [{ name: "open-companion", shortcut: "⌥⇧B" }];
      },
    },
    tabs: {
      async query() { return [source]; },
      async sendMessage() { return { ok: true }; },
    },
  };
  for (const [name, value] of Object.entries({ chrome, browser, defineBackground: (main: () => void) => main() })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  await import(`../src/entrypoints/background.ts?case=rec-intercept-${Date.now()}`);

  let discCb!: () => void;
  onConnect({
    name: "sip-shortcut-recorder",
    postMessage: (m) => { posted.push(m); },
    onMessage: { addListener: () => {} },
    onDisconnect: { addListener: (cb) => { discCb = cb; } },
  });

  command("open-companion", source);
  await new Promise((r) => setImmediate(r));
  assert.equal(opens.length, 0);
  assert.deepEqual(posted, [
    { type: "COMMAND_INTERCEPTED", command: "open-companion", shortcut: "⌥⇧B" },
  ]);

  discCb();
  command("open-companion", source);
  assert.deepEqual(opens, [{ tabId: 71 }]);
});
