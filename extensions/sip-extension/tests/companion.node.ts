/**
 * [INPUT]: 使用 WXT 的 DOM 解析依赖挂载伴读界面。模拟标签事件和 Sip 后台应答。
 * [OUTPUT]: 核对单句和对读互不串题。验证抽屉隔离、来源切换、草稿、迟到回包、重试和笔记回链。
 * [POS]: 执行实际侧栏入口和伴读按钮，无需启动浏览器或连接 Sip。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { parseHTML } from "linkedom";
import { mountCompanionBrainUI } from "../src/lib/companionBrainUI.ts";
import { CompanionDrawer } from "../src/lib/companionDrawer.ts";
import { companionSourceKey } from "../src/lib/companionSessions.ts";
import type { PageContext } from "../src/lib/types.ts";

function source(name: string): PageContext {
  return { url: `https://reader.example.invalid/${name}`, title: name, text: `来自 ${name} 的正文。` };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}

function fixtures(t: TestContext, sends?: (message: Record<string, unknown>) => unknown) {
  const { document, window } = parseHTML("<html><head></head><body><div id='app'></div></body></html>");
  const bound = new Set<string>();
  function bind(key: string, value: unknown): void {
    if (!bound.has(key)) {
      bound.add(key);
      const previous = Object.getOwnPropertyDescriptor(globalThis, key);
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else Reflect.deleteProperty(globalThis, key);
      });
    }
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  bind("document", document);
  bind("window", window);
  bind("browser", { runtime: { sendMessage: async (message: Record<string, unknown>) => {
    if (message.type === "SIP_GET_SETTINGS") return {};
    assert.ok(sends, "unexpected request from fixture");
    return await sends(message);
  } } });
  const root = document.getElementById("app")! as unknown as HTMLElement;
  function element<T extends HTMLElement>(selector: string, scope: ParentNode = root): T {
    const node = scope.querySelector<T>(selector);
    assert.ok(node, selector);
    return node;
  }
  function click(selector: string, scope: ParentNode = root): void {
    element<HTMLButtonElement>(selector, scope).click();
  }
  function draft(value: string, scope: ParentNode = root): void {
    const input = element<HTMLInputElement>("input[name='q']", scope);
    input.value = value;
    input.dispatchEvent(new window.Event("input"));
  }
  return { root, element, click, draft, bind, window };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("返回原页面恢复问题、回答和草稿，保存使用提问时的笔记回链", async (t) => {
  const firstAnswer = deferred<{ ok: true; answer: string }>();
  const firstSave = deferred<{ ok: false; error: string }>();
  const calls: Record<string, unknown>[] = [];
  let saveCount = 0;
  const { root, element, window, click, draft } = fixtures(t, (message) => {
    calls.push(message);
    if (message.type === "SIP_AI_ASK" && message.question === "甲页问题") return firstAnswer.promise;
    if (message.type === "SIP_AI_ASK" && message.question === "乙页问题") return { ok: true, answer: "乙页回答" };
    if (message.type === "SIP_HIGHLIGHT_ADD") {
      saveCount += 1;
      return saveCount === 1 ? firstSave.promise : { ok: true };
    }
    assert.fail("unexpected request");
  });
  const a = source("甲");
  const b = source("乙");
  let page = a;
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => page });
  t.after(ui.dispose);
  await settle();

  draft("甲页问题");
  element("form[data-form='ask']").dispatchEvent(new window.Event("submit", { cancelable: true }));
  draft("甲页下一问的草稿");
  page = b;
  await ui.refreshContext();
  assert.equal(element<HTMLInputElement>("input[name='q']").value, "");
  draft("乙页问题");
  element("form[data-form='ask']").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settle();
  draft("乙页草稿");
  firstAnswer.resolve({ ok: true, answer: "甲页迟到的回答" });
  await settle();
  assert.equal(root.querySelector(".cb-chat-ai")?.textContent?.includes("乙页回答"), true);
  assert.equal(root.textContent?.includes("甲页迟到的回答"), false);
  assert.equal(element<HTMLInputElement>("input[name='q']").value, "乙页草稿");

  page = { ...a, title: "甲页的新标签标题" };
  await ui.refreshContext();
  assert.equal(element<HTMLInputElement>("input[name='q']").value, "甲页下一问的草稿");
  assert.equal(root.querySelector(".cb-chat-user")?.textContent, "甲页问题");
  assert.equal(root.querySelector(".cb-chat-ai")?.textContent?.includes("甲页迟到的回答"), true);

  click("[data-save-turn='0']");
  assert.equal(element<HTMLButtonElement>("[data-save-turn='0']").disabled, true);
  assert.match(element("[data-save-turn='0']").textContent ?? "", /保存中/);
  assert.deepEqual(calls.at(-1), {
    type: "SIP_HIGHLIGHT_ADD", quoteOrig: "甲页问题", quoteZh: "甲页迟到的回答",
    sourceKind: "article", sourceTitle: "甲", sourceUrl: a.url, color: "amber", tags: ["伴读问答"],
  });

  page = b;
  await ui.refreshContext();
  firstSave.resolve({ ok: false, error: "写入失败" });
  await settle();
  assert.equal(root.textContent?.includes("写入失败"), false);
  page = a;
  await ui.refreshContext();
  assert.match(element(".cb-foot-note.err").textContent ?? "", /写入失败/);
  click("[data-save-turn='0']");
  await settle();
  assert.equal(element<HTMLButtonElement>("[data-save-turn='0']").disabled, true);
  assert.match(element("[data-save-turn='0']").textContent ?? "", /已存笔记/);
  assert.equal(saveCount, 2);
});

test("问答失败原位重试，前文只包含已完成的问答", async (t) => {
  const requests: Array<Record<string, unknown>> = [];
  const { root, element, click, window, draft } = fixtures(t, (message) => {
    assert.equal(message.type, "SIP_AI_ASK");
    requests.push(message);
    if (requests.length === 2) return { ok: false, error: "暂时不可用" };
    return { ok: true, answer: `回复：${message.question}` };
  });
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => source("专题") });
  t.after(ui.dispose);
  await settle();
  const ask = (question: string) => {
    draft(question);
    element("form[data-form='ask']").dispatchEvent(new window.Event("submit", { cancelable: true }));
  };
  ask("第一问");
  await settle();
  ask("第二问");
  await settle();
  draft("还未发送的下一问");
  assert.match(root.textContent ?? "", /暂时不可用/);
  click("[data-retry-turn='1']");
  await settle();

  assert.equal(root.querySelectorAll(".cb-chat-user").length, 2);
  assert.equal(root.querySelectorAll(".cb-chat-ai").length, 2);
  assert.equal(element<HTMLInputElement>("input[name='q']").value, "还未发送的下一问");
  assert.equal(requests[2].question, "第二问");
  assert.deepEqual(requests[2].history, [
    { role: "user", content: "第一问" },
    { role: "assistant", content: "回复：第一问" },
  ]);
});

test("实际 Chrome 侧栏识别同一标签的导航并忽略迟到的页面上下文", async (t) => {
  const slow = deferred<PageContext>();
  const { root, element, draft, bind } = fixtures(t);
  let changed: ((id: number, change: { url: string }, tab: { active: boolean; windowId: number }) => void) | undefined;
  let activated: ((info: { tabId: number; windowId: number }) => void) | undefined;
  let page = source("最初");
  let tabId = 3;
  const tabs = {
    query: async () => [{ id: tabId, windowId: 8, active: true, url: page.url, title: page.title }],
    sendMessage: async () => page.title === "未完成" ? slow.promise : page,
    onUpdated: { addListener: (listener: typeof changed) => { changed = listener; } },
    onActivated: { addListener: (listener: typeof activated) => { activated = listener; } },
  };
  // 侧栏启动时同时读取设置。
  bind("browser", { tabs, runtime: { sendMessage: async () => ({}) } });
  bind("chrome", { tabs });
  await import("../src/entrypoints/sidepanel/main.ts");
  await settle();
  draft("最初页面草稿");
  const navigate = (next: PageContext) => {
    page = next;
    assert.ok(changed);
    changed(3, { url: next.url }, { active: true, windowId: 8 });
  };
  const intermediate = source("未完成");
  navigate(intermediate);
  await settle();
  navigate(source("后打开"));
  await settle();
  slow.resolve(intermediate);
  await settle();
  assert.equal(root.querySelector(".cb-page-title")?.textContent, "后打开");
  assert.equal(element<HTMLInputElement>("input[name='q']").value, "");
  navigate(source("最初"));
  await settle();
  assert.equal(element<HTMLInputElement>("input[name='q']").value, "最初页面草稿");

  assert.ok(activated);
  tabId = 5;
  page = source("另一标签");
  activated({ tabId, windowId: 8 });
  await settle();
  assert.equal(root.querySelector(".cb-page-title")?.textContent, "另一标签");
  draft("另一标签的草稿");
  tabId = 3;
  page = source("最初");
  activated({ tabId, windowId: 8 });
  await settle();
  assert.equal(element<HTMLInputElement>("input[name='q']").value, "最初页面草稿");
});

test("网页抽屉关闭重开后恢复当前来源草稿，保留 SPA 路由边界", async (t) => {
  const { element, draft, bind } = fixtures(t);
  let page = source("抽屉");
  const current = { href: page.url };
  bind("location", current);
  // 从测试 DOM 捕获引用。页面脚本不能读取抽屉内的听写和草稿。
  const proto = Object.getPrototypeOf(document.createElement("div"));
  const attach = proto.attachShadow;
  let tree: ShadowRoot;
  t.mock.method(proto, "attachShadow", function(this: HTMLElement, options: ShadowRootInit) {
    tree = attach.call(this, options);
    return tree;
  });
  const drawer = new CompanionDrawer(async () => page);
  t.after(() => drawer.close());
  const shadow = () => {
    const host = document.getElementById("sip-ext-companion-drawer-host");
    assert.ok(host);
    assert.equal(host.shadowRoot, null);
    return tree;
  };
  drawer.open();
  await settle();
  draft("抽屉文章草稿", shadow());
  drawer.close();
  page = source("另一个抽屉来源");
  current.href = page.url;
  drawer.open();
  await settle();
  assert.equal(element<HTMLInputElement>("input[name='q']", shadow()).value, "");
  drawer.close();
  page = source("抽屉");
  current.href = page.url;
  drawer.open();
  await settle();
  assert.equal(element<HTMLInputElement>("input[name='q']", shadow()).value, "抽屉文章草稿");

  const app = "https://reader.example.invalid/app";
  page = { ...source("路由一"), url: `${app}#/page-one` };
  current.href = page.url;
  await new Promise((done) => setTimeout(done, 350));
  draft("路由一草稿", shadow());
  page = { ...source("路由二"), url: `${app}#/page-two` };
  current.href = page.url;
  await new Promise((done) => setTimeout(done, 350));
  assert.equal(shadow().querySelector(".cb-page-title")?.textContent, "路由二");
  assert.equal(element<HTMLInputElement>("input[name='q']", shadow()).value, "");
  drawer.close();
  assert.equal(companionSourceKey(`${app}#section`), app);
  assert.notEqual(companionSourceKey(`${app}#/page-one`), companionSourceKey(`${app}#/page-two`));
});

test("学习助理只发选定原文，单句和对读分别保留问题、重试与草稿", async (t) => {
  const page = source("书摘");
  const requests: Record<string, unknown>[] = [];
  const pending = deferred<{ok: true; answer: string}>();
  const quote = (id: string, text: string) => ({
    id, externalId: "ext-hl:" + id, sourceUrl: page.url, quoteOrig: text,
    quoteZh: "私人译文", note: "私人批注",
  });
  const { root, click, element, window } = fixtures(t, m => {
    if (m.type === "SIP_HIGHLIGHTS_BY_URL") return {ok:true, highlights:[
      quote("1", "第一句<img src=x>"), quote("2", "第二句"), quote("1","重复"),
      {...quote("3","别页"), sourceUrl:page.url+"#/another"}, {...quote("4","问答笔记"),externalId:""},
    ]};
    assert.equal(m.type, "SIP_AI_ASK");
    requests.push(m);
    if (requests.length === 1) return pending.promise;
    if (requests.length === 2) return {ok:false, error:"模型断线"};
    return {ok:true, answer:"对读回答"};
  });
  const ui = mountCompanionBrainUI({root, getPageContext: async () => page});
  await settle();
  click("[data-tab=study]");
  await settle();
  assert.equal(root.querySelectorAll("option").length, 2);
  assert.equal(root.querySelector("img"), null);
  const field = element<HTMLInputElement>("[data-follow]");
  field.value = "保留这条追问";
  field.dispatchEvent(new window.Event("input"));
  click("[data-explain]");
  assert.match(String(requests[0].text), /第一句/);
  assert.doesNotMatch(JSON.stringify(requests[0]), /第二句|私人|来自|保留这条/);
  click("[data-pair]");
  assert.equal(element<HTMLInputElement>("[data-follow]").value, "");
  pending.resolve({ok:true, answer:"原句单独回答"});
  await settle();
  assert.doesNotMatch(root.textContent!, /原句单独回答/);
  click("[data-explain]");
  await settle();
  assert.match(root.textContent!, /模型断线/);
  click("[data-retry]");
  await settle();
  assert.deepEqual(requests[2], requests[1]);
  assert.match(String(requests[2].text), /第一句.*第二句/s);
  assert.deepEqual(requests[2].history, []);
  click("[data-remove]");
  assert.equal(element<HTMLInputElement>("[data-follow]").value, "保留这条追问");
  assert.match(root.textContent!, /原句单独回答/);
  assert.doesNotMatch(root.textContent!, /对读回答/);
  ui.dispose();
});

test("划线列表断线可重试，SPA 切页后丢弃旧页的显示更新", async t => {
  let page = source("原页");
  const late = deferred<{ok:true;highlights:never[]}>();
  let count = 0;
  const {click,root} = fixtures(t, m => {
    assert.equal(m.type, "SIP_HIGHLIGHTS_BY_URL");
    if (++count === 1) throw new Error("连接中断");
    if (count === 2) return late.promise;
    return {ok:true,highlights:[{id:"new",externalId:"ext-hl:new",sourceUrl:page.url,quoteOrig:"另页原句"}]};
  });
  const ui = mountCompanionBrainUI({root,getPageContext:async()=>page});
  await settle();
  click("[data-tab=study]");
  await settle();
  assert.match(root.textContent!,/连接中断/);
  click("[data-reload]");
  page = source("新页");
  await ui.refreshContext();
  late.resolve({ok:true,highlights:[]});
  await settle();
  assert.match(root.textContent!,/另页原句/);
  ui.dispose();
});
