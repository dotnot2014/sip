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
