/**
 * [INPUT]: Node 模拟标签页、Sip 握手、保存的网页划线和练习回执。
 * [OUTPUT]: 核对侧栏来源、练习入口、指定编号、旧版本、连续点击和较早的回执。
 * [POS]: 验证真实的后台消息分派与回环请求。浏览器另行检查可见性、草稿与键盘。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test from "node:test";
import { practiceButton } from "../src/lib/highlightPractice.ts";
import { practiceHighlight } from "../src/lib/sipBridge.ts";

const saved = { id: "h1", externalId: "ext-hl:web", quoteOrig: "海风", color: "amber" };
const supported = { ok: true, capabilities: ["highlightPractice"] };
const endpoint = "/api/ext/highlight/practice";

test("只有桌面已存的非空网页划线可以练习。允许短句，拒绝合成编号、未写入或其他来源", () => {
  for (const style of ["btn-sec", "audio-pill"] as const) {
    assert.match(practiceButton(saved, style), />考考我</);
    for (const invalid of [{ id: "" }, { id: saved.externalId }, { externalId: undefined },
      { externalId: "imported" }, { quoteOrig: " " }]) {
      assert.equal(practiceButton({ ...saved, ...invalid }, style), "");
    }
  }
});

function mockBrowser(t: import("node:test").TestContext) {
  type Response = { ok: boolean; highlightId?: string; error?: string };
  type Message = (msg: Record<string, unknown>, sender?: { tab?: { id: number }; url?: string }) => Promise<Response>;
  let message!: Message;
  const browser = {
    runtime: { onMessage: { addListener: (handler: Message) => { message = handler; } } },
    storage: { local: { get: async (key: string) => ({ [key]: { token: "fixture" } }) } },
  };
  for (const [key, value] of Object.entries({ browser, location: { href: "chrome-extension://sip/background.js" }, defineBackground: (setup: () => void) => setup() })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  return (id: unknown, tab?: number | string) => message({
    type: "SIP_HIGHLIGHT_PRACTICE", id, note: "浏览器草稿", quoteZh: "不参与请求",
  }, tab === undefined ? undefined : typeof tab === "string" ? {url:tab} : { tab: { id: tab } });
}

test("后台要求真实划线编号和来源标签。旧协议 4 不发练习，当前协议只传编号并逐项确认", async (t) => {
  const send = mockBrowser(t);
  await import("../src/entrypoints/background.ts");
  const calls: unknown[] = [];
  const replies = [
    { ok: true, protocolVersion: 4, capabilities: ["highlightTranslation"] },
    supported, { ok: true, highlightId: "wrong" },
    supported, { ok: true, highlightId: "h1" },
  ];
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    calls.push([new URL(url).pathname, request.method ?? "GET", request.body]);
    return Response.json(replies.shift());
  });
  for (const invalid of [null, 1, " ", "x".repeat(257)]) {
    assert.equal((await send(invalid, 4)).ok, false);
  }
  assert.equal((await send("h1")).ok, false);
  for (const url of ["chrome-extension://other/sidepanel.html", "chrome-extension://sip/popup.html",
    "https://example.org/sidepanel.html", "chrome-extension://sip/sidepanel.html?fake"]) {
    assert.equal((await send("h1", url)).ok, false);
  }
  assert.deepEqual(calls, []);
  assert.match((await send("h1", 4)).error!, /请更新/);
  assert.match((await send("h1", 4)).error!, /未能确认/);
  assert.deepEqual(await send("h1", "chrome-extension://sip/sidepanel.html"), { ok: true, highlightId: "h1" });
  const hello = ["/api/ext/handshake", "GET", undefined];
  const post = [endpoint, "POST", JSON.stringify({ id: "h1" })];
  assert.deepEqual(calls, [hello, hello, post, hello, post]);
});

test("两个标签先后请求同一题时只发一次。旧握手迟到后不会挤掉后选的划线", async (t) => {
  mockBrowser(t);
  let checks = 0;
  const sent: string[] = [];
  let release!: (response: Response) => void, notify!: () => void;
  const delayed = new Promise<Response>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { notify = resolve; });
  t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
    if (new URL(url).pathname === endpoint) {
      const { id } = JSON.parse(String(request.body));
      sent.push(id);
      return Response.json({ ok: true, highlightId: id });
    }
    if (++checks === 1) {
      notify();
      return delayed;
    }
    return Response.json(supported);
  });
  const first = practiceHighlight("h1");
  await started;
  const second = practiceHighlight("h2");
  const again = practiceHighlight("h2");
  assert.equal((await second).ok, true);
  assert.equal((await again).ok, true);
  release(Response.json(supported));
  const old = await first;
  assert.deepEqual(sent, ["h2"]);
  assert.equal(old.ok, false);
});
