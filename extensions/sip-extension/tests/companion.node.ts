/**
 * [INPUT]: 使用 WXT 的 DOM 解析依赖挂载伴读界面。模拟标签事件、Sip 模型目录与后台应答。
 * [OUTPUT]: 核对跨页草稿隔离、迟到回答丢弃、原位重试、保存回链、Chrome 侧栏导航、抽屉换边与草稿隔离、Sip 本机 CLI 模型透传与网页划线自动切笔记 Tab 并聚焦输入框。
 * [POS]: 执行实际侧栏入口和伴读按钮，无需启动浏览器或连接 Sip。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { parseHTML } from "linkedom";
import { mountCompanionBrainUI, COMPANION_STYLES } from "../src/lib/companionBrainUI.ts";
import { cleanPageTitle } from "../src/lib/companionPresentation.ts";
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
  bind("browser", {
    runtime: {
      sendMessage: async (message: Record<string, unknown>) => {
        if (message.type === "SIP_GET_SETTINGS") return {};
        if (message.type === "SIP_AI_CATALOG") return { ok: false };
        if (message.type === "SIP_AMBIENT_SEARCH") return { ok: true, connections: [], hits: [] };
        if (message.type === "SIP_SAVE_SETTINGS") return { ok: true };
        if (message.type === "SIP_AI_WARM") return { ok: true };
        assert.ok(sends, "unexpected request from fixture");
        return await sends(message);
      },
    },
  });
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
    const input = element<HTMLTextAreaElement>("textarea[name='q']", scope);
    input.value = value;
    input.dispatchEvent(new window.Event("input"));
  }
  return { root, element, click, draft, bind, window, document };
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
    assert.fail("unexpected request: " + String(message.type));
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
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']").value, "");
  draft("乙页问题");
  element("form[data-form='ask']").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settle();
  draft("乙页草稿");
  firstAnswer.resolve({ ok: true, answer: "甲页迟到的回答" });
  await settle();
  assert.equal(root.querySelector(".cb-chat-ai")?.textContent?.includes("乙页回答"), true);
  assert.equal(root.textContent?.includes("甲页迟到的回答"), false);
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']").value, "乙页草稿");

  page = { ...a, title: "甲页的新标签标题" };
  await ui.refreshContext();
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']").value, "甲页下一问的草稿");
  assert.equal(root.querySelector(".cb-chat-user")?.textContent, "甲页问题");
  assert.equal(root.querySelector(".cb-chat-ai")?.textContent?.includes("甲页迟到的回答"), true);

  click("[data-save-turn='0']");
  assert.equal(element<HTMLButtonElement>("[data-save-turn='0']").disabled, true);
  assert.match(element("[data-save-turn='0']").textContent ?? "", /保存中/);
  assert.deepEqual(calls.at(-1), {
    type: "SIP_HIGHLIGHT_ADD",
    quoteOrig: "甲页问题",
    quoteZh: "甲页迟到的回答",
    sourceKind: "article",
    sourceTitle: "甲",
    sourceUrl: a.url,
    color: "amber",
    tags: ["伴读问答"],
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
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']").value, "还未发送的下一问");
  assert.equal(requests[2].question, "第二问");
  assert.deepEqual(requests[2].history, [
    { role: "user", content: "第一问" },
    { role: "assistant", content: "回复：第一问" },
  ]);
});

test("同步 Sip 本机 CLI Agent 与云端模型并在提问时透传 providerId / model / effort", async (t) => {
  const askCalls: Array<Record<string, unknown>> = [];
  const { root, element, click, window, draft, bind } = fixtures(t);
  bind("browser", {
    runtime: {
      sendMessage: async (message: Record<string, unknown>) => {
        if (message.type === "SIP_GET_SETTINGS") return {};
        if (message.type === "SIP_AMBIENT_SEARCH") return { ok: true, connections: [], hits: [] };
        if (message.type === "SIP_SAVE_SETTINGS") return { ok: true };
        if (message.type === "SIP_AI_WARM") return { ok: true };
        if (message.type === "SIP_AI_CATALOG") {
          return {
            ok: true,
            defaultProvider: "deepseek",
            defaultModel: "deepseek-flash",
            chatProvider: "cli-codex",
            chatModel: "gpt-5.6-codex",
            totalSupportedClis: 23,
            localAgents: [
              { id: "cli-codex", name: "Codex CLI", version: "0.48.0", models: ["gpt-5.6-codex"], effort: "medium", efforts: ["low", "medium", "high"] },
            ],
            providers: [
              { id: "deepseek", name: "DeepSeek", group: "provider", protocol: "openai", model: "deepseek-flash", models: ["deepseek-flash"], needsKey: true, hasKey: true },
            ],
          };
        }
        if (message.type === "SIP_AI_ASK") {
          askCalls.push(message);
          return { ok: true, answer: "来自 Codex CLI 的回答", engineLabel: "CLI · gpt-5.6-codex", isCli: true, durationMs: 1200 };
        }
        return { ok: true };
      },
    },
  });
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => source("CLI测试") });
  t.after(ui.dispose);
  await settle();
  await settle();

  click("[data-act='open-model']");
  assert.match(root.textContent ?? "", /已同步本机 Sip（1 CLI · 1 服务）/);
  click("[data-pick-model='cli-codex::gpt-5.6-codex']");
  await settle();

  draft("总结核心观点");
  element("form[data-form='ask']").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settle();

  assert.equal(askCalls.length, 1);
  assert.equal(askCalls[0].providerId, "cli-codex");
  assert.equal(askCalls[0].model, "gpt-5.6-codex");
  assert.equal(askCalls[0].effort, "medium");
  assert.equal(root.querySelector(".cb-trace summary")?.textContent?.trim(), "gpt-5.6-codex");
  assert.doesNotMatch(root.querySelector(".cb-trace summary")?.textContent ?? "", /CLI\s*·/);
});

test("网页划线自动切到笔记 Tab、带入输入框并发布到 Sip", async (t) => {
  const sent: Array<Record<string, unknown>> = [];
  const page = source("划线文章");
  const { root, element, click, window } = fixtures(t, (m) => {
    sent.push(m);
    if (m.type === "SIP_HIGHLIGHTS_BY_URL") return { ok: true, highlights: [] };
    if (m.type === "SIP_HIGHLIGHT_ADD") return { ok: true, highlight: { id: "new-1" } };
    return { ok: true };
  });
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => page });
  t.after(ui.dispose);
  await settle();

  ui.captureHighlight({ quoteOrig: "这是一段重要的网页划线原句。", color: "blue" });
  await settle();
  assert.equal(element("[data-tab='notes']").classList.contains("active"), true);
  assert.match(root.textContent ?? "", /这是一段重要的网页划线原句/);

  const noteInput = element<HTMLTextAreaElement>("#noteInput");
  noteInput.value = "记下我的批注";
  noteInput.dispatchEvent(new window.Event("input"));
  click("[data-act='publish-note']");
  await settle();

  const addCall = sent.find((x) => x.type === "SIP_HIGHLIGHT_ADD");
  assert.ok(addCall);
  assert.equal(addCall.quoteOrig, "这是一段重要的网页划线原句。");
  assert.equal(addCall.note, "记下我的批注");
  assert.equal(addCall.color, "blue");
});

test("伴读笔记 Tab 支持直接二次确认删除伴读笔记与网页划线并触发联动回调", async (t) => {
  const { root, element, click, bind } = fixtures(t);
  const deletedIds: string[] = [];
  const removedCallbacks: Array<[string, string]> = [];
  let store = [
    {
      id: "note-1",
      externalId: "",
      quoteOrig: "有点意思",
      quoteZh: "",
      note: "",
      color: "amber",
      sourceUrl: source("删除测试").url,
      sourceTitle: "删除测试",
    },
    {
      id: "web-2",
      externalId: "ext-hl:abc123",
      quoteOrig: "Web highlight sentence.",
      quoteZh: "网页划线句。",
      note: "",
      color: "blue",
      sourceUrl: source("删除测试").url,
      sourceTitle: "删除测试",
    },
  ];
  bind("browser", {
    runtime: {
      sendMessage: async (m: Record<string, unknown>) => {
        if (m.type === "SIP_AI_CATALOG") return { ok: false };
        if (m.type === "SIP_AMBIENT_SEARCH") return { ok: true, connections: [], hits: [] };
        if (m.type === "SIP_HIGHLIGHTS_BY_URL") return { ok: true, highlights: [...store] };
        if (m.type === "SIP_HIGHLIGHT_DELETE") {
          const id = String(m.id ?? "");
          deletedIds.push(id);
          store = store.filter((x) => x.id !== id);
          return { ok: true };
        }
        return {};
      },
      onMessage: { addListener: () => {} },
    },
  });
  const ui = mountCompanionBrainUI({
    root,
    getPageContext: async () => source("删除测试"),
    onHighlightRemoved: (id, url) => {
      removedCallbacks.push([id, url]);
    },
  });
  t.after(() => ui.dispose());
  await settle();
  click("[data-tab='notes']");
  await settle();

  assert.match(root.textContent ?? "", /有点意思/);
  assert.match(root.textContent ?? "", /Web highlight sentence\./);
  assert.equal(root.querySelectorAll("[data-del-hl-arm]").length, 2);
  // 确认不再出现考考我按钮
  assert.equal(root.querySelectorAll("[data-practice-id]").length, 0);
  assert.doesNotMatch(root.textContent ?? "", /考考我/);

  // 第一次点击进入确认态，不立即发送删除
  click("[data-del-hl-arm='note-1']");
  assert.equal(deletedIds.length, 0);
  assert.ok(element("[data-del-hl-confirm='note-1']"));
  assert.ok(element("[data-del-hl-cancel='1']"));

  // 取消后恢复
  click("[data-del-hl-cancel='1']");
  assert.equal(root.querySelectorAll("[data-del-hl-arm]").length, 2);

  // 确认删除伴读笔记
  click("[data-del-hl-arm='note-1']");
  click("[data-del-hl-confirm='note-1']");
  await settle();
  assert.deepEqual(deletedIds, ["note-1"]);
  assert.doesNotMatch(root.textContent ?? "", /有点意思/);
  assert.match(root.textContent ?? "", /本页已存 1 条/);
  assert.deepEqual(removedCallbacks[0], ["note-1", source("删除测试").url]);

  // 确认删除网页划线
  click("[data-del-hl-arm='web-2']");
  click("[data-del-hl-confirm='web-2']");
  await settle();
  assert.deepEqual(deletedIds, ["note-1", "web-2"]);
  assert.doesNotMatch(root.textContent ?? "", /Web highlight sentence\./);
  assert.match(root.textContent ?? "", /本页暂无划线/);
  assert.deepEqual(removedCallbacks[1], ["web-2", source("删除测试").url]);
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
  bind("browser", {
    tabs,
    runtime: {
      sendMessage: async (m: Record<string, unknown>) => {
        if (m.type === "SIP_AI_CATALOG") return { ok: false };
        if (m.type === "SIP_AMBIENT_SEARCH") return { ok: true, connections: [], hits: [] };
        return {};
      },
      onMessage: { addListener: () => {} },
    },
  });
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
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']").value, "");
  navigate(source("最初"));
  await settle();
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']").value, "最初页面草稿");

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
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']").value, "最初页面草稿");
});

test("网页抽屉关闭重开后恢复当前来源草稿，保留 SPA 路由边界", async (t) => {
  const { element, draft, bind } = fixtures(t);
  let page = source("抽屉");
  const current = { href: page.url };
  bind("location", current);
  const proto = Object.getPrototypeOf(document.createElement("div"));
  const attach = proto.attachShadow;
  let tree: ShadowRoot;
  t.mock.method(proto, "attachShadow", function (this: HTMLElement, options: ShadowRootInit) {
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
  const grip = element<HTMLElement>("[role='separator']", shadow());
  const drawerHost = document.getElementById("sip-ext-companion-drawer-host")!;
  grip.dispatchEvent(new window.Event("dblclick"));
  assert.match(drawerHost.style.left, /^0(px)?$/);
  grip.dispatchEvent(Object.assign(new window.Event("keydown"), { key: "Enter" }));
  assert.match(drawerHost.style.right, /^0(px)?$/);
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']", shadow()).value, "抽屉文章草稿");
  drawer.close();
  page = source("另一个抽屉来源");
  current.href = page.url;
  drawer.open();
  await settle();
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']", shadow()).value, "");
  drawer.close();
  page = source("抽屉");
  current.href = page.url;
  drawer.open();
  await settle();
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']", shadow()).value, "抽屉文章草稿");

  const app = "https://reader.example.invalid/app";
  page = { ...source("路由一"), url: `${app}#/page-one` };
  current.href = page.url;
  await new Promise((done) => setTimeout(done, 350));
  draft("路由一草稿", shadow());
  page = { ...source("路由二"), url: `${app}#/page-two` };
  current.href = page.url;
  await new Promise((done) => setTimeout(done, 350));
  assert.equal(shadow().querySelector(".cb-page-title")?.textContent, "路由二");
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']", shadow()).value, "");
  drawer.close();
  assert.equal(companionSourceKey(`${app}#section`), app);
  assert.notEqual(companionSourceKey(`${app}#/page-one`), companionSourceKey(`${app}#/page-two`));
});

test("笔记 Tab 划线列表断线可重试，SPA 切页后丢弃旧页显示更新", async (t) => {
  let page = source("原页");
  const late = deferred<{ ok: true; highlights: never[] }>();
  let count = 0;
  const { click, root } = fixtures(t, (m) => {
    if (m.type === "SIP_HIGHLIGHTS_BY_URL") {
      if (++count === 1) throw new Error("连接中断");
      if (count === 2) return late.promise;
      return { ok: true, highlights: [{ id: "new", externalId: "ext-hl:new", sourceUrl: page.url, quoteOrig: "另页原句", color: "amber" }] };
    }
    return { ok: true };
  });
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => page });
  await settle();
  click("[data-tab=notes]");
  await settle();
  assert.match(root.textContent!, /连接中断/);
  click("[data-act='reload-hl']");
  page = source("新页");
  await ui.refreshContext();
  late.resolve({ ok: true, highlights: [] });
  await settle();
  assert.match(root.textContent!, /另页原句/);
  ui.dispose();
});

test("清洗网页标题、过滤自身 URL 闪电关联并确保按钮样式使用零特异性重置", async (t) => {
  assert.equal(
    cleanPageTitle('(1) X 上的 向阳乔木：“AI 阅读工具 Sip，截止今天已有 5000 多次下载…”'),
    '向阳乔木：“AI 阅读工具 Sip，截止今天已有 5000 多次下载…”',
  );
  assert.equal(cleanPageTitle("后打开"), "后打开");
  assert.equal(COMPANION_STYLES.includes(":where(.cb-shell button"), true);
  assert.equal(/\.cb-shell\s+button\s*\{/.test(COMPANION_STYLES), false);

  const page = source("self-check");
  const { root, bind, click } = fixtures(t);
  bind("browser", {
    runtime: {
      sendMessage: async (message: Record<string, unknown>) => {
        if (message.type === "SIP_GET_SETTINGS") return {};
        if (message.type === "SIP_AI_CATALOG") return { ok: false };
        if (message.type === "SIP_AMBIENT_SEARCH") {
          return {
            ok: true,
            connections: [
              { highlightId: "self", sourceKind: "article", sourceTitle: "self-check", sourceUrl: page.url, quoteOrig: "当前页自己" },
              { highlightId: "other", sourceKind: "podcast", sourceTitle: "Next Token EP.42", sourceUrl: "https://nexttoken.tv/ep42", quoteOrig: "好工具应该在阅读现场长出记忆" },
            ],
            hits: [],
          };
        }
        return { ok: true };
      },
    },
  });
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => page });
  t.after(ui.dispose);
  await settle();
  await settle();

  assert.match(root.textContent ?? "", /命中 1 条 Sip 记忆/);
  assert.match(root.textContent ?? "", /Next Token EP\.42/);
  assert.equal((root.textContent ?? "").includes("当前页自己"), false);
  click("[data-inject-top='1']");
  assert.match(root.querySelector(".cb-ctx-row")?.textContent ?? "", /Next Token/);
});

test("斜杠菜单、@记忆菜单与各浮层支持点击外部、Esc、切换、拖出防护与关闭按钮", async (t) => {
  const askCalls: Array<Record<string, unknown>> = [];
  const { root, element, window, document, click, draft, bind } = fixtures(t);
  bind("browser", {
    runtime: {
      sendMessage: async (message: Record<string, unknown>) => {
        if (message.type === "SIP_GET_SETTINGS") return {};
        if (message.type === "SIP_AI_CATALOG") return { ok: false };
        if (message.type === "SIP_SAVE_SETTINGS") return { ok: true };
        if (message.type === "SIP_AMBIENT_SEARCH") {
          return {
            ok: true,
            connections: [
              { highlightId: "m1", sourceKind: "article", sourceTitle: "关联记忆一篇", sourceUrl: "https://other.example.invalid/m1", quoteOrig: "内容" },
            ],
            hits: [],
          };
        }
        if (message.type === "SIP_AI_ASK") {
          askCalls.push(message);
          return { ok: true, answer: "收到" };
        }
        return { ok: true };
      },
    },
  });

  const ui = mountCompanionBrainUI({ root, getPageContext: async () => source("浮层关闭测试") });
  t.after(ui.dispose);
  await settle();
  await settle();

  const mouseDown = (el: EventTarget) => el.dispatchEvent(new window.Event("mousedown", { bubbles: true, cancelable: true }));
  const clickOutsideEl = (el: EventTarget) => {
    mouseDown(el);
    el.dispatchEvent(new window.Event("click", { bubbles: true, cancelable: true }));
  };
  const pressEscape = (target: EventTarget = document) => {
    const ev = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
      key: "Escape",
      isComposing: false,
    });
    target.dispatchEvent(ev);
  };

  // 1. slash menu: opens, stays open on inside click, closes on .cb-body, textarea, doc mousedown
  click("[data-act='open-slash']");
  assert.ok(root.querySelector(".cb-slash-menu"));
  assert.equal(element("[data-act='open-slash']").getAttribute("aria-expanded"), "true");

  // inside mousedown+click on header label does not close
  clickOutsideEl(element(".cb-slash-menu .cb-slash-title"));
  assert.ok(root.querySelector(".cb-slash-menu"));

  // clicking × inside slash menu closes even after mousedown inside modal
  mouseDown(element(".cb-slash-menu [data-close-modal='1']"));
  click(".cb-slash-menu [data-close-modal='1']");
  assert.equal(root.querySelector(".cb-slash-menu"), null);

  // reopen and click .cb-body
  click("[data-act='open-slash']");
  assert.ok(root.querySelector(".cb-slash-menu"));
  clickOutsideEl(element(".cb-body"));
  assert.equal(root.querySelector(".cb-slash-menu"), null);

  // reopen and click textarea
  click("[data-act='open-slash']");
  assert.ok(root.querySelector(".cb-slash-menu"));
  clickOutsideEl(element("textarea[name='q']"));
  assert.equal(root.querySelector(".cb-slash-menu"), null);

  // reopen and mousedown outside root on document.body
  click("[data-act='open-slash']");
  assert.ok(root.querySelector(".cb-slash-menu"));
  mouseDown(document.body);
  assert.equal(root.querySelector(".cb-slash-menu"), null);

  // toggle cleanly by clicking trigger twice
  click("[data-act='open-slash']");
  assert.ok(root.querySelector(".cb-slash-menu"));
  mouseDown(element("[data-act='open-slash']"));
  click("[data-act='open-slash']");
  assert.equal(root.querySelector(".cb-slash-menu"), null);

  // 2. composer @ button works even when .cb-mem-strip-main[data-act='open-mention'] is rendered above it
  assert.ok(root.querySelector(".cb-mem-strip-main[data-act='open-mention']"));
  const composerMention = element<HTMLButtonElement>(".cb-composer [data-act='open-mention']");
  mouseDown(composerMention);
  composerMention.click();
  assert.ok(root.querySelector(".cb-slash-menu"));
  assert.match(root.querySelector(".cb-slash-menu")?.textContent ?? "", /关联记忆一篇/);

  // 3. single-click switch: slash -> mention -> model
  mouseDown(element("[data-act='open-slash']"));
  click("[data-act='open-slash']");
  assert.match(root.querySelector(".cb-slash-menu")?.textContent ?? "", /快捷提示词/);
  mouseDown(element(".cb-composer [data-act='open-mention']"));
  element<HTMLButtonElement>(".cb-composer [data-act='open-mention']").click();
  assert.match(root.querySelector(".cb-slash-menu")?.textContent ?? "", /引用 Sip 记忆/);
  mouseDown(element("[data-act='open-model']"));
  click("[data-act='open-model']");
  assert.ok(root.querySelector(".cb-popover"));

  // 4. drag-out guard on .cb-backdrop: mousedown inside .cb-popover + click on .cb-backdrop keeps model open
  mouseDown(element(".cb-popover"));
  element(".cb-backdrop").dispatchEvent(new window.Event("click", { bubbles: true, cancelable: true }));
  assert.ok(root.querySelector(".cb-popover"));

  // direct click on .cb-backdrop closes it
  mouseDown(element(".cb-backdrop"));
  element(".cb-backdrop").dispatchEvent(new window.Event("click", { bubbles: true, cancelable: true }));
  assert.equal(root.querySelector(".cb-popover"), null);

  // 5. Escape closes all 5 modals
  for (const [openSel, modalSel] of [
    ["[data-act='open-slash']", ".cb-slash-menu"],
    [".cb-composer [data-act='open-mention']", ".cb-slash-menu"],
    ["[data-act='open-model']", ".cb-popover"],
    ["[data-act='open-persona']", ".cb-sheet"],
    ["[data-act='open-more']", ".cb-popover"],
  ] as const) {
    click(openSel);
    assert.ok(root.querySelector(modalSel), `expected ${modalSel} open for ${openSel}`);
    pressEscape(element(modalSel));
    assert.equal(root.querySelector(modalSel), null, `expected ${modalSel} closed on Escape`);
  }

  // 6. typing "/" opens slash, "/fey" keeps slash open for filtering, "hello" or "" closes it; slash-send clears "/" draft
  draft("/");
  assert.ok(root.querySelector(".cb-slash-menu"));
  draft("/fey");
  assert.ok(root.querySelector(".cb-slash-menu"));
  assert.equal(root.querySelectorAll(".cb-slash-row").length, 1);
  draft("hello");
  assert.equal(root.querySelector(".cb-slash-menu"), null);
  draft("/");
  assert.ok(root.querySelector(".cb-slash-menu"));
  draft("");
  assert.equal(root.querySelector(".cb-slash-menu"), null);
  draft("/");
  assert.ok(root.querySelector(".cb-slash-menu"));
  click("[data-slash-send]");
  await settle();
  assert.equal(root.querySelector(".cb-slash-menu"), null);
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']").value, "");
  assert.equal(askCalls.length, 1);

  // 7. drag-out guard on "more" popover too
  click("[data-act='open-more']");
  assert.ok(root.querySelector(".cb-popover"));
  mouseDown(element(".cb-popover"));
  element(".cb-backdrop").dispatchEvent(new window.Event("click", { bubbles: true, cancelable: true }));
  assert.ok(root.querySelector(".cb-popover"));
  mouseDown(element(".cb-backdrop"));
  element(".cb-backdrop").dispatchEvent(new window.Event("click", { bubbles: true, cancelable: true }));
  assert.equal(root.querySelector(".cb-popover"), null);
});

test("CompanionDrawer 封闭影子树内打开浮层后，点击网页空白处可关闭浮层", async (t) => {
  const { document, window, click, bind } = fixtures(t);
  const page = source("抽屉外部点击");
  bind("location", { href: page.url });
  const proto = Object.getPrototypeOf(document.createElement("div"));
  const attach = proto.attachShadow;
  let tree: ShadowRoot;
  t.mock.method(proto, "attachShadow", function (this: HTMLElement, options: ShadowRootInit) {
    tree = attach.call(this, options);
    return tree;
  });
  const drawer = new CompanionDrawer(async () => page);
  t.after(() => drawer.close());
  drawer.open();
  await settle();
  await settle();

  click("[data-act='open-slash']", tree!);
  assert.ok(tree!.querySelector(".cb-slash-menu"));
  document.body.dispatchEvent(new window.Event("mousedown", { bubbles: true, cancelable: true }));
  assert.equal(tree!.querySelector(".cb-slash-menu"), null);

  click("[data-act='open-model']", tree!);
  assert.ok(tree!.querySelector(".cb-popover"));
  document.body.dispatchEvent(new window.Event("mousedown", { bubbles: true, cancelable: true }));
  assert.equal(tree!.querySelector(".cb-popover"), null);
});

test("quoteSelection 在初始加载前或加载后均切到 AI 助手、挂载引用、聚焦输入框并随提问发送", async (t) => {
  const pageDeferred = deferred<PageContext>();
  const askCalls: Record<string, unknown>[] = [];
  const { root, element, window } = fixtures(t, (message) => {
    if (message.type === "SIP_AI_ASK") {
      askCalls.push(message);
      return { ok: true, answer: "已解读引用内容。" };
    }
    return { ok: true };
  });
  const focused: HTMLElement[] = [];
  const origFocus = window.HTMLElement.prototype.focus;
  t.mock.method(window.HTMLElement.prototype, "focus", function (this: HTMLElement) {
    focused.push(this);
    return origFocus?.apply(this, arguments as unknown as []);
  });
  const ui = mountCompanionBrainUI({
    root,
    getPageContext: () => pageDeferred.promise,
  });
  t.after(() => ui.dispose());

  const page = source("引用问答");
  ui.quoteSelection("First quoted sentence for AI", page.url);
  pageDeferred.resolve(page);
  await settle();
  await settle();

  assert.equal(element(".cb-tab.active").textContent?.trim(), "AI 助手");
  assert.ok(root.querySelector("[data-role='selection-quote-preview']")?.textContent?.includes("First quoted sentence for AI"));
  assert.ok(focused.some((el) => el.getAttribute("name") === "q" && el.tagName.toLowerCase() === "textarea"), "expected textarea to receive focus");

  // 替换引用并保留草稿
  const input = element<HTMLTextAreaElement>("textarea[name='q']");
  input.value = "这句话怎么理解？";
  input.dispatchEvent(new window.Event("input"));
  ui.quoteSelection("Second quoted sentence", page.url);
  assert.ok(root.querySelector("[data-role='selection-quote-preview']")?.textContent?.includes("Second quoted sentence"));
  assert.equal(element<HTMLTextAreaElement>("textarea[name='q']").value, "这句话怎么理解？");

  element<HTMLFormElement>("form[data-form='ask']").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settle();
  await settle();
  assert.equal(askCalls.length, 1);
  assert.deepEqual(askCalls[0].extraContexts, [
    { id: undefined, label: undefined, quote: "Second quoted sentence" },
  ].map(({ quote }) => ({ label: "引用：Second quoted sent…", quote })));
});

test("快速追问带入译文卡片并以翻译轮次作为历史上下文自动提问", async (t) => {
  const pageDeferred = deferred<PageContext | null>();
  const askCalls: Record<string, unknown>[] = [];
  const { root, element } = fixtures(t, (message) => {
    if (message.type === "SIP_AI_ASK") {
      askCalls.push(message);
      return { ok: true, answer: "这里指由云端代理和团队共同协作的工作流。" };
    }
    return { ok: true };
  });
  const ui = mountCompanionBrainUI({
    root,
    getPageContext: () => pageDeferred.promise,
  });
  t.after(() => ui.dispose());

  const page = source("快速追问");
  ui.quoteSelection("cloud agent", page.url, {
    translation: "云代理",
    engineLabel: "Google 翻译",
    question: "啥意思",
  });
  pageDeferred.resolve(page);
  await settle();
  await settle();

  assert.equal(element(".cb-tab.active").textContent?.trim(), "AI 助手");
  assert.equal(root.querySelector(".cb-turn-quote-text")?.textContent, "cloud agent");
  assert.equal(root.querySelector(".cb-turn-tr-badge")?.textContent?.trim(), "翻译");
  assert.match(root.textContent ?? "", /翻译 · Google 翻译/);
  assert.equal(root.querySelector(".cb-chat-user")?.textContent, "啥意思");
  assert.equal(askCalls.length, 1);
  assert.equal(askCalls[0].question, "啥意思");
  assert.deepEqual(askCalls[0].history, [
    { role: "user", content: "请翻译这段内容：\ncloud agent" },
    { role: "assistant", content: "云代理" },
  ]);

  // 仅带入译文不自动追问时，应渲染译文轮次并提示可直接追问
  ui.quoteSelection("team workflow", page.url, {
    translation: "团队工作流",
    engineLabel: "微软翻译",
  });
  assert.equal(root.querySelectorAll(".cb-turn-tr-badge").length, 2);
  assert.equal(askCalls.length, 1);
  assert.match(root.textContent ?? "", /已带入译文，可直接追问/);
});

test("AI 回答渲染 Markdown 并消费已发送的选文引用", async (t) => {
  const { root, element, window } = fixtures(t, (message) => {
    if (message.type === "SIP_AI_ASK") {
      return { ok: true, answer: "**译法拆解**\n- **workstream**: 保留 `工作流` 含义" };
    }
    return { ok: true };
  });
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => source("md") });
  t.after(ui.dispose);
  await settle();

  ui.quoteSelection("to the same workstream", "https://reader.example.invalid/md");
  assert.ok(root.querySelector("[data-role='selection-quote-preview']"));

  const input = element<HTMLTextAreaElement>("textarea[name='q']");
  input.value = "为啥";
  input.dispatchEvent(new window.Event("input"));
  element<HTMLFormElement>("form[data-form='ask']").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settle();
  await settle();

  // 发送后输入框上方的一次性引用预览应被消费清除
  assert.equal(root.querySelector("[data-role='selection-quote-preview']"), null);
  const mdEl = root.querySelector(".cb-md");
  assert.ok(mdEl, "expected .cb-md markdown container");
  assert.equal(mdEl.querySelector("strong")?.textContent, "译法拆解");
  assert.equal(mdEl.querySelector("ul li code")?.textContent, "工作流");
  assert.equal(mdEl.textContent?.includes("**译法拆解**"), false);
});

test("createStreamPacer 首包零延迟直出，且 cached 回答在 trace 显示秒出并触发 SIP_AI_WARM", async (t) => {
  const { createStreamPacer } = await import("../src/lib/companionStreaming.ts");
  const emitted: string[] = [];
  const pacer = createStreamPacer((txt) => emitted.push(txt));
  const burst = "这是一段超过三十二个字符的首个流式响应分片，用于验证浏览器侧栏零延迟首字直出能力。";
  pacer.setTarget(burst, true);
  assert.ok(emitted.length >= 1 && emitted[0].length > 0, "expected synchronous first-token emit");
  assert.ok(burst.startsWith(emitted[0]));
  pacer.dispose();

  const warmCalls: Record<string, unknown>[] = [];
  const { root, element, window } = fixtures(t, (message) => {
    if (message.type === "SIP_AI_ASK") {
      return { ok: true, answer: "缓存秒回答案", engineLabel: "AI · fast", cached: true, ttftMs: 2, durationMs: 2 };
    }
    return { ok: true };
  });
  const g = globalThis as unknown as { browser: { runtime: { sendMessage: (m: Record<string, unknown>) => Promise<unknown> } } };
  const origSend = g.browser.runtime.sendMessage;
  g.browser.runtime.sendMessage = async (m) => {
    if (m.type === "SIP_AI_WARM") {
      warmCalls.push(m);
      return { ok: true };
    }
    return await origSend(m);
  };
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => source("warm") });
  t.after(ui.dispose);
  await settle();
  await settle();
  assert.ok(warmCalls.length >= 1, "expected SIP_AI_WARM on AI tab load");
  const input = element<HTMLTextAreaElement>("textarea[name='q']");
  input.value = "总结";
  input.dispatchEvent(new window.Event("input"));
  element<HTMLFormElement>("form[data-form='ask']").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settle();
  await settle();
  assert.match(root.querySelector("[data-stream-trace]")?.textContent ?? "", /秒出/);
});

test("待响应态使用温和文案且无边框来源框，完成后来源信息降级到回答底部", async (t) => {
  let resolveAsk!: (value: Record<string, unknown>) => void;
  const { root, element, window } = fixtures(t, (message) => {
    if (message.type === "SIP_AI_ASK") {
      return new Promise((resolve) => {
        resolveAsk = resolve;
      });
    }
    return { ok: true };
  });
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => source("calm-trace") });
  t.after(ui.dispose);
  await settle();
  await settle();

  const input = element<HTMLTextAreaElement>("textarea[name='q']");
  input.value = "这段话核心意思是什么";
  input.dispatchEvent(new window.Event("input"));
  element<HTMLFormElement>("form[data-form='ask']").dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settle();

  const statusText = root.querySelector("[data-stream-status]")?.textContent ?? "";
  assert.equal(statusText.trim(), "思考中…");
  assert.doesNotMatch(statusText, /连接模型中/);
  assert.equal(root.querySelector("[data-stream-trace]")?.textContent?.trim() ?? "", "");

  resolveAsk({
    ok: true,
    answer: "核心意思是保持简洁。",
    engineLabel: "CLI · gemini-helium-medium",
    isCli: true,
    ttftMs: 1200,
    durationMs: 2400,
  });
  await settle();
  await settle();

  const turn = root.querySelector(".cb-chat-ai");
  assert.ok(turn);
  const children = Array.from(turn.children);
  const mdIdx = children.findIndex((el) => el.hasAttribute("data-stream-md"));
  const traceIdx = children.findIndex((el) => el.hasAttribute("data-stream-trace"));
  assert.ok(mdIdx >= 0 && traceIdx > mdIdx, "expected trace caption after markdown answer");

  const summaryText = root.querySelector(".cb-trace summary")?.textContent?.trim() ?? "";
  assert.equal(summaryText, "gemini-helium-medium");
  assert.doesNotMatch(summaryText, /CLI\s*·|首字|共|字/);

  const detailText = root.querySelector(".cb-trace-body")?.textContent ?? "";
  assert.match(detailText, /首字 1\.2s/);
  assert.match(detailText, /共 2\.4s/);
  assert.doesNotMatch(detailText, /本机 CLI Agent|Sip 托管模型接口|经 Sip 桥接/);
});

test("闪卡支持原位 3D 翻面、原句词高亮、五态入生词本反馈与失败留在原卡", async (t) => {
  const words = [
    { surface: "reset", lemma: "reset", ipa: ".ri:'set", meaning: "v. 重置；重新设定", kind: "difficult" },
    { surface: "anchor", lemma: "anchor", ipa: "ˈæŋkər", meaning: "n. 锚；支柱", kind: "difficult" },
  ];
  let vocabChanges = 0;
  let saveCall!: ReturnType<typeof deferred<{ ok: boolean; error?: string }>>;
  let knownCall!: ReturnType<typeof deferred<{ ok: boolean; error?: string }>>;
  let saveAttempts = 0;
  const page: PageContext = {
    url: "https://reader.example.invalid/flash",
    title: "Flash Article",
    text: "Please reset the workspace before running checks. Use an anchor to keep notes steady.",
  };

  const { root, element, click } = fixtures(t, (message) => {
    if (message.type === "SIP_SCAN_DIFFICULT") return { ok: true, words };
    if (message.type === "SIP_VOCAB_INDEX") return { ok: true, items: [] };
    if (message.type === "SIP_VOCAB_ADD") {
      saveAttempts += 1;
      saveCall = deferred();
      return saveCall.promise;
    }
    if (message.type === "SIP_VOCAB_KNOWN") {
      knownCall = deferred();
      return knownCall.promise;
    }
    return { ok: true };
  });
  const ui = mountCompanionBrainUI({
    root,
    getPageContext: async () => page,
    onVocabChanged: () => { vocabChanges += 1; },
  });
  t.after(ui.dispose);
  await settle();

  click("[data-tab='vocab']");
  await settle();
  await settle();
  click("[data-act='fc-start']");

  const innerBefore = element<HTMLElement>(".cb-fc-inner");
  assert.ok(root.querySelector(".cb-fc-face.front"));
  assert.ok(root.querySelector(".cb-fc-face.back"));
  assert.equal(root.querySelector(".cb-fc-hl")?.textContent?.toLowerCase(), "reset");
  assert.equal(innerBefore.classList.contains("is-flipped"), false);

  // 原位翻面：同一个 DOM 节点切换 is-flipped，不重建闪卡容器
  click("[data-act='fc-flip']");
  const innerAfter = element<HTMLElement>(".cb-fc-inner");
  assert.equal(innerAfter, innerBefore);
  assert.equal(innerAfter.classList.contains("is-flipped"), true);
  assert.equal(innerAfter.getAttribute("aria-pressed"), "true");

  // 第一次加入生词本：先显示 loading 并禁用，失败后停留在原卡并显示错误
  click("[data-act='fc-save']");
  assert.equal(element<HTMLButtonElement>("[data-act='fc-save']").disabled, true);
  assert.match(element<HTMLButtonElement>("[data-act='fc-save']").textContent ?? "", /加入中…/);
  saveCall.resolve({ ok: false, error: "Sip 未连接" });
  await settle();
  assert.equal(element<HTMLButtonElement>("[data-act='fc-save']").disabled, false);
  assert.match(root.querySelector(".cb-fc-feedback")?.textContent ?? "", /Sip 未连接/);
  assert.equal(root.querySelector(".cb-fc-word")?.textContent?.trim(), "reset");

  // 第二次加入生词本成功：就近显示确认印章、按钮成功态并通知 onVocabChanged
  click("[data-act='fc-save']");
  assert.equal(saveAttempts, 2);
  saveCall.resolve({ ok: true });
  await settle();
  assert.equal(vocabChanges, 1);
  assert.match(root.querySelector("[data-act='fc-save']")?.textContent ?? "", /已入生词本/);
  assert.match(root.querySelector(".cb-fc-stamp")?.textContent ?? "", /已加入生词本/);
  assert.match(root.querySelector(".cb-fc-feedback")?.textContent ?? "", /已入生词本「reset」/);

  // 切到下一词并测试「已认识」五态反馈
  click("[data-act='fc-next']");
  await new Promise((r) => setTimeout(r, 230));
  assert.equal(root.querySelector(".cb-fc-word")?.textContent?.trim(), "anchor");
  click("[data-act='fc-known']");
  assert.equal(element<HTMLButtonElement>("[data-act='fc-known']").disabled, true);
  assert.match(element<HTMLButtonElement>("[data-act='fc-known']").textContent ?? "", /标记中…/);
  knownCall.resolve({ ok: true });
  await settle();
  assert.equal(vocabChanges, 2);
  assert.match(root.querySelector("[data-act='fc-known']")?.textContent ?? "", /已标熟/);
  assert.match(root.querySelector(".cb-fc-stamp")?.textContent ?? "", /已标记认识/);
});

test("闪卡默认自动美音朗读、翻面重读、开关持久化，且播放按钮保持「美/英」显示声波态", async (t) => {
  const words = [
    { surface: "reset", lemma: "reset", ipa: ".ri:'set", meaning: "v. 重置；重新设定", kind: "difficult" },
    { surface: "anchor", lemma: "anchor", ipa: "ˈæŋkər", meaning: "n. 锚；支柱", kind: "difficult" },
  ];
  const speakCalls: Array<{ word: string; accent: string }> = [];
  const savePatches: Array<Record<string, unknown>> = [];
  const speakDeferreds: Array<ReturnType<typeof deferred<{ ok: boolean }>>> = [];
  const page: PageContext = {
    url: "https://reader.example.invalid/flash-speak",
    title: "Flash Speak",
    text: "Please reset the workspace. Use an anchor to keep notes steady.",
  };

  const { root, element, click } = fixtures(t, (message) => {
    if (message.type === "SIP_SCAN_DIFFICULT") return { ok: true, words };
    if (message.type === "SIP_VOCAB_INDEX") return { ok: true, items: [] };
    return { ok: true };
  });
  const g = globalThis as unknown as {
    browser: { runtime: { sendMessage: (m: Record<string, unknown>) => Promise<unknown> } };
  };
  const origSend = g.browser.runtime.sendMessage;
  g.browser.runtime.sendMessage = async (m) => {
    if (m.type === "SIP_VOCAB_SPEAK") {
      speakCalls.push({ word: String(m.word ?? ""), accent: String(m.accent ?? "") });
      const d = deferred<{ ok: boolean }>();
      speakDeferreds.push(d);
      return d.promise;
    }
    if (m.type === "SIP_SAVE_SETTINGS") {
      savePatches.push((m.patch ?? {}) as Record<string, unknown>);
      return { ok: true };
    }
    return await origSend(m);
  };

  const ui = mountCompanionBrainUI({ root, getPageContext: async () => page });
  t.after(ui.dispose);
  await settle();
  assert.equal(root.querySelector("[data-tab='vocab']")?.textContent?.trim(), "生词本");
  click("[data-tab='vocab']");
  await settle();
  await settle();

  // 打开闪卡：自动美音朗读，按钮保持「美」且带声波占位容器
  click("[data-act='fc-start']");
  await settle();
  assert.deepEqual(speakCalls, [{ word: "reset", accent: "us" }]);
  const usBtn = element<HTMLButtonElement>("[data-speak-kind='us']");
  assert.equal(usBtn.querySelector(".cb-aud-lbl")?.textContent, "美");
  assert.doesNotMatch(usBtn.textContent ?? "", /停/);
  assert.ok(usBtn.querySelector(".cb-eq"));
  assert.equal(usBtn.classList.contains("loading"), true);

  // 翻面：即便上一次朗读尚未返回，也重新触发一次美音朗读
  click("[data-act='fc-flip']");
  await settle();
  assert.deepEqual(speakCalls, [
    { word: "reset", accent: "us" },
    { word: "reset", accent: "us" },
  ]);

  // 关闭自动朗读：持久化 flashcardAutoSpeak: false，切词不再自动朗读
  click("[data-act='fc-auto-speak']");
  await settle();
  assert.equal(savePatches.at(-1)?.flashcardAutoSpeak, false);
  assert.equal(element<HTMLButtonElement>("[data-act='fc-auto-speak']").getAttribute("aria-pressed"), "false");
  click("[data-act='fc-next']");
  await new Promise((r) => setTimeout(r, 230));
  assert.equal(root.querySelector(".cb-fc-word")?.textContent?.trim(), "anchor");
  assert.equal(speakCalls.length, 2);

  // 重新开启自动朗读：持久化 true 并立即美音朗读当前词
  click("[data-act='fc-auto-speak']");
  await settle();
  assert.equal(savePatches.at(-1)?.flashcardAutoSpeak, true);
  assert.deepEqual(speakCalls.at(-1), { word: "anchor", accent: "us" });

  // 释放未决 Promise 防止挂起
  speakDeferreds.forEach((d) => d.resolve({ ok: false }));
  await settle();
});
