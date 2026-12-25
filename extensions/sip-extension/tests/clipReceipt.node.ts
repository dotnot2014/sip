/**
 * [INPUT]: Node 测试框架、合成文章和模拟回环响应。
 * [OUTPUT]: 核对新旧服务的正文范围、并发剪藏、原页重试、切页隔离和按编号打开。
 * [POS]: 验证内容脚本与后台的剪藏约定。不连接实际浏览器或 Sip。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { createClipSession, installClipReceipt, type ClipResult } from "../src/lib/clipReceipt.ts";
import { clipPage, openClippedArticle } from "../src/lib/sipBridge.ts";

const url = "https://example.test/read/1";
const next = "https://example.test/read/2";
const article = { url, title: "文章一", html: "<article>正文</article>" };
type SessionArgs = Parameters<typeof createClipSession>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => { resolve = finish; });
  return { promise, resolve };
}

function fixture(send: SessionArgs[1], extract: SessionArgs[0] = () => article) {
  const events: Parameters<SessionArgs[2]>[0][] = [];
  const state = { url, now: 1000, extracted: 0 };
  const request = createClipSession(
    () => { state.extracted++; return extract(); },
    send,
    (event) => events.push(event),
    () => state.url,
    () => state.now,
  );
  return { request, state, latest: () => events.at(-1) };
}

test("快捷键和按钮共享请求。回执期间再次剪藏不重复提取或写入", async () => {
  const saved = deferred<ClipResult>();
  let writes = 0;
  const { request, state, latest } = fixture(async (command) => {
    assert.equal(command.type, "SIP_CLIP_INGEST");
    writes++;
    return saved.promise;
  });
  const pending = request();
  assert.equal(request(url), pending);
  await Promise.resolve();
  assert.equal(writes, 1);
  saved.resolve({ ok: true, articleId: "a1" });
  await pending;
  await request();
  assert.equal(writes, 1);
  assert.equal(state.extracted, 1);
  assert.equal(latest()?.label, "已剪藏到 Sip");
  assert.equal(latest()?.action, "在 Sip 中读");
  state.now += 6000;
  await request();
  assert.equal(writes, 2);
});

test("失败后可以立即重试。缺少文章编号时不显示无法使用的打开按钮", async () => {
  let attempts = 0;
  const { request, latest } = fixture(async () => {
    if (++attempts === 1) throw new Error("连接中断");
    return { ok: true };
  });
  assert.equal((await request()).ok, false);
  assert.equal(latest()?.action, "重试");
  assert.equal(latest()?.error, "连接中断");
  assert.equal((await latest()?.run?.())?.ok, true);
  assert.equal(latest()?.label, "已剪藏到 Sip");
  assert.equal(latest()?.run, undefined);
});

test("打开失败后只按文章编号重试。快速双击不重复打开", async () => {
  const commands: unknown[] = [];
  const { request, state, latest } = fixture(async (command) => {
    commands.push(command);
    if (command.type === "SIP_CLIP_INGEST") return { ok: true, articleId: "a1" };
    return { ok: commands.length === 3 };
  });
  await request();
  assert.equal(commands.length, 1);
  const open = latest()!.run!;
  const first = open();
  assert.equal(open(), first);
  assert.equal((await first).ok, false);
  assert.equal(latest()?.action, "重试");
  await latest()?.run?.();
  assert.equal(latest(), null);
  assert.equal(state.extracted, 1);
  assert.deepEqual(commands.slice(1), [
    { type: "SIP_CLIP_OPEN", articleId: "a1" },
    { type: "SIP_CLIP_OPEN", articleId: "a1" },
  ]);
});

test("标签已换页时拒绝旧命令。迟到的回执不能覆盖新页", async () => {
  const delayed = deferred<ClipResult>();
  const { request, state, latest } = fixture(
    async (cmd) => cmd.type === "SIP_CLIP_INGEST" && cmd.page.url === url
      ? delayed.promise : { ok: true, articleId: "new" },
    () => ({ ...article, url: state.url }),
  );
  const old = request();
  await Promise.resolve();
  state.url = next;
  request.reset();
  assert.equal((await request(url)).ok, false);
  assert.equal(state.extracted, 1);
  await request(next);
  const current = latest();
  delayed.resolve({ ok: true, articleId: "old" });
  await old;
  assert.equal(latest(), current);
  state.url = url;
  assert.equal((await current?.run?.())?.ok, false);
  assert.equal(latest(), null);
});

test("采集时切页后再返回同址，旧正文仍不能写入", async () => {
  const delayed = deferred<typeof article>();
  let writes = 0;
  const { request, latest } = fixture(async () => { writes++; return { ok: true }; }, () => delayed.promise);
  const old = request();
  request.reset();
  delayed.resolve(article);
  assert.equal((await old).ok, false);
  assert.equal(writes, 0);
  assert.equal(latest(), null);
});

test("保存不拉起 Sip，不返回磁盘路径。打开仅发送文章编号", async (t) => {
  const calls: unknown[] = [];
  const globals = globalThis as { chrome?: unknown };
  const before = globals.chrome;
  t.after(() => {
    if (before === undefined) delete globals.chrome;
    else globals.chrome = before;
  });
  globals.chrome = { storage: { local: { get: async (key: string) => ({ [key]: { token: "mock" } }) } } };
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    calls.push([new URL(input).pathname, init.method, JSON.parse(String(init.body))]);
    return Response.json({ ok: true, articleId: "a1", filePath: "/private/mock.md" });
  });
  const result = await clipPage(article);
  assert.equal("filePath" in result, false);
  const opened = await openClippedArticle(result.articleId!);
  assert.equal("filePath" in opened, false);
  assert.deepEqual(calls, [
    ["/api/clip/ingest", "POST", { ...article, openInSip: false }],
    ["/api/ext/clip/open", "POST", { articleId: "a1" }],
  ]);
});

test("菜单、快捷键和弹窗都定向到发起标签，来源页面只展示一条回执", async (t) => {
  const { window, document } = parseHTML("<html><body></body></html>");
  const capture = t.mock.method(window.Element.prototype, "attachShadow");
  const bind = (key: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  };
  bind("document", document);
  bind("window", window);
  bind("location", { href: url });
  bind("defineBackground", (main: () => void) => main());

  const tab = { id: 41, url };
  type Message = Record<string, unknown>;
  type Listen = (msg: Message, sender?: { tab: typeof tab }) => Promise<ClipResult>;
  let background!: Listen;
  let content!: Listen;
  let command!: (name: string, target?: typeof tab) => void;
  let menu!: (info: { menuItemId: string }, target: typeof tab) => void;
  let writes = 0;
  const targets: number[] = [];
  const browser = {
    runtime: { onMessage: { addListener: (fn: Listen) => { background = fn; } } },
    commands: { onCommand: { addListener: (fn: typeof command) => { command = fn; } } },
    contextMenus: {
      create: () => {},
      removeAll: (done: () => void) => done(),
      onClicked: { addListener: (fn: typeof menu) => { menu = fn; } },
    },
    tabs: {
      query: async () => [{ id: 99, url: next }],
      sendMessage: async (id: number, msg: Message) => {
        targets.push(id);
        return content(msg);
      },
    },
    storage: { local: { get: async (key: string) => ({ [key]: { token: "mock" } }) } },
  };
  bind("browser", browser);
  t.mock.method(globalThis, "fetch", async () => {
    writes++;
    return Response.json({ ok: true, articleId: "article-1" });
  });
  await import("../src/entrypoints/background.ts");
  browser.runtime.onMessage.addListener = (fn: Listen) => { content = fn; };
  Object.assign(browser.runtime, { sendMessage: (msg: Message) => background(msg, { tab }) });
  const request = installClipReceipt(() => article);
  try {
    command("clip-page", tab);
    menu({ menuItemId: "sip-clip-page" }, tab);
    await background({ type: "SIP_CLIP_PAGE", tabId: tab.id, sourceUrl: url });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(targets, [41, 41, 41]);
    assert.equal(writes, 1);
    assert.equal(document.querySelectorAll(".sip-ext-root").length, 1);
    const shadow = capture.mock.calls.at(-1)?.result as ShadowRoot;
    assert.equal(shadow.querySelector("[role=status]")?.textContent, "已剪藏到 Sip · 在 Sip 中读");
    assert.equal(shadow.querySelector("button")?.textContent, "在 Sip 中读");
    shadow.querySelector("button")?.click();
    assert.equal(writes, 1);
  } finally {
    request.reset();
  }
  assert.equal(document.querySelectorAll(".sip-ext-root").length, 0);
});

test("握手确认后才传正文范围，旧服务及握手失败仍能保存", async (t) => {
  const g = globalThis as { chrome?: unknown };
  const before = g.chrome;
  t.after(() => { if (before === undefined) delete g.chrome; else g.chrome = before; });
  g.chrome = { storage: { local: { get: async (key: string) => ({ [key]: { token: "mock" } }) } } };
  const requests: Record<string, unknown>[] = [];
  let mode = 0;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    if (input.endsWith("/handshake")) {
      if (mode === 2) throw new Error("不可用");
      return Response.json({ok: true, capabilities: mode === 1 ? ["scopedClipV1"] : []});
    }
    requests.push(JSON.parse(String(init.body)));
    return Response.json({ok: true, articleId:"1"});
  });
  for (mode = 0; mode < 3; mode++) {
    assert.ok((await clipPage({...article, clipScope:"article", published:"2026-12-08"})).ok);
  }
  assert.deepEqual(requests.map(p => p.clipScope), [undefined,"article",undefined]);
  assert.ok(requests.every(p => p.published === "2026-12-08"));
});
