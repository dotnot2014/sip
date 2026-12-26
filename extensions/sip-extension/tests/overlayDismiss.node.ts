/**
 * [INPUT]: 使用 linkedom 构造最小 DOM 与模拟 ShadowRoot，驱动各类浮层控制器。
 * [OUTPUT]: 验证知识检索、译图卡片、悬浮球菜单、划线批注与选区触发胶囊的点击外部、捕获阶段注册与 Esc 关闭行为。
 * [POS]: 扩展浮层关闭逻辑回归测试，无需启动浏览器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { parseHTML } from "linkedom";
import { FloatingPill } from "../src/lib/floatingPill.ts";
import { ImageOverlay } from "../src/lib/imageOverlay.ts";
import { KnowledgeSpotlight } from "../src/lib/knowledgeSpotlight.ts";
import { SelectionEngineChoice } from "../src/lib/selectionEngineChoice.ts";
import { clearSelectionPopoverCaches, SelectionPopover } from "../src/lib/selectionPopover.ts";
import { DEFAULT_EXT_SETTINGS } from "../src/lib/types.ts";
import { WebHighlighter } from "../src/lib/webHighlighter.ts";

function setupDom(t: TestContext) {
  const { document, window } = parseHTML("<html><head></head><body><button id='page-btn'>stop</button></body></html>");
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(window, "cancelAnimationFrame", { configurable: true, value: () => {} });

  const capturedListeners: Array<{ type: string; capture: boolean }> = [];
  const origDocAdd = document.addEventListener.bind(document);
  document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    capturedListeners.push({ type, capture });
    return origDocAdd(type, listener, options);
  }) as typeof document.addEventListener;

  const shadows = new WeakMap<Element, ShadowRoot>();
  const proto = Object.getPrototypeOf(document.createElement("div"));
  const origAttach = proto.attachShadow;
  t.mock.method(proto, "attachShadow", function (this: HTMLElement, opts: ShadowRootInit) {
    const sr = origAttach.call(this, opts) as ShadowRoot;
    shadows.set(this, sr);
    return sr;
  });
  const bind = (key: string, value: unknown) => {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  };
  bind("document", document);
  bind("window", window);
  bind("location", { href: "https://example.invalid/article", hostname: "example.invalid" });
  bind("MutationObserver", class {
    observe() {}
    disconnect() {}
  });
  bind("browser", {
    runtime: {
      sendMessage: async () => ({ ok: false, error: "offline" }),
    },
  });

  const makeKey = (key: string) =>
    Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
      key,
      isComposing: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
    });

  return {
    document,
    window,
    capturedListeners,
    makeKey,
    shadowOf: (el: Element | null) => (el ? shadows.get(el) ?? null : null),
  };
}

test("KnowledgeSpotlight 点击面板内（含事件重定向到 host）不关闭，点遮罩或按 Esc 可关闭", (t) => {
  const { document, window, capturedListeners, makeKey, shadowOf } = setupDom(t);
  const spot = new KnowledgeSpotlight();
  spot.open();
  try {
    assert.ok(capturedListeners.some((l) => l.type === "keydown" && l.capture));

    const host = document.getElementById("sip-ext-spotlight-host");
    assert.ok(host);
    const shadow = shadowOf(host);
    assert.ok(shadow);
    const panel = shadow.querySelector(".panel");
    assert.ok(panel);

    // 模拟 Shadow DOM Retargeting：ev.target 为 host，但 composedPath() 包含 panel
    const insideEv = new window.Event("mousedown", { bubbles: true, cancelable: true });
    Object.defineProperty(insideEv, "composedPath", { value: () => [panel, shadow, host, document.body, document, window] });
    host.dispatchEvent(insideEv);
    assert.ok(document.getElementById("sip-ext-spotlight-host"), "panel click must not close spotlight");

    // 焦点不在搜索框（如切到筛选芯片）时按 Esc 也能关闭
    const chip = shadow.querySelector<HTMLButtonElement>("[data-filter='article']")!;
    chip.focus();
    document.dispatchEvent(makeKey("Escape"));
    assert.equal(document.getElementById("sip-ext-spotlight-host"), null);

    // 重新打开后点击遮罩（composedPath 不包含 panel）可关闭
    spot.open();
    const host2 = document.getElementById("sip-ext-spotlight-host")!;
    const outsideEv = new window.Event("mousedown", { bubbles: true, cancelable: true });
    Object.defineProperty(outsideEv, "composedPath", { value: () => [host2, document.body, document, window] });
    host2.dispatchEvent(outsideEv);
    assert.equal(document.getElementById("sip-ext-spotlight-host"), null);
  } finally {
    spot.close();
  }
});

test("KnowledgeSpotlight Enter 在 Sip 打开，⌘↵ 打开原网页（无网页回退 Sip），且高亮关键词", async (t) => {
  const { document, window, shadowOf } = setupDom(t);
  const sent: Array<Record<string, unknown>> = [];
  const openedUrls: string[] = [];
  const prevBrowser = Object.getOwnPropertyDescriptor(globalThis, "browser");
  const prevOpen = (window as unknown as { open?: unknown }).open;
  t.after(() => {
    if (prevBrowser) Object.defineProperty(globalThis, "browser", prevBrowser);
    else Reflect.deleteProperty(globalThis, "browser");
    (window as unknown as { open?: unknown }).open = prevOpen;
  });
  Object.defineProperty(globalThis, "browser", {
    configurable: true,
    value: {
      runtime: {
        sendMessage: async (msg: Record<string, unknown>) => {
          sent.push(msg);
          if (msg.type === "SIP_KNOWLEDGE_SEARCH") {
            return {
              ok: true,
              hits: [
                {
                  kind: "highlight",
                  id: "hl-1",
                  title: "押沙龙讲世界史",
                  snippet: "十个手指头像鳄鱼的爪子",
                  url: "https://example.invalid/croc",
                  sourceKind: "book",
                },
                {
                  kind: "book",
                  id: "book-9",
                  title: "本地鳄鱼图鉴",
                  snippet: "离线电子书内容",
                  url: "sip://book/book-9",
                  sourceKind: "book",
                },
              ],
            };
          }
          if (msg.type === "SIP_KNOWLEDGE_OPEN") return { ok: true };
          return { ok: true };
        },
      },
    },
  });
  (window as unknown as { open: (url: string) => void }).open = (url: string) => {
    openedUrls.push(url);
  };

  const spot = new KnowledgeSpotlight();
  try {
    const runQuery = async () => {
      spot.open();
      const shadow = shadowOf(document.getElementById("sip-ext-spotlight-host")!)!;
      const input = shadow.querySelector<HTMLInputElement>(".search")!;
      input.value = "鳄鱼";
      input.dispatchEvent(new window.Event("input"));
      await new Promise((r) => setTimeout(r, 260));
      await new Promise((r) => setImmediate(r));
      return { shadow, input };
    };

    // 1. 关键词高亮 + 第一条有原网页、第二条本地书隐藏原网页；Enter 直达 Sip 并关闭
    const r1 = await runQuery();
    assert.equal(r1.shadow.querySelector(".hl")?.textContent, "鳄鱼");
    assert.equal(r1.shadow.querySelectorAll("[data-act='open-sip']").length, 2);
    assert.equal(r1.shadow.querySelectorAll("[data-act='open-web']").length, 1);
    assert.doesNotMatch(r1.shadow.textContent ?? "", /复制/);
    const enterEv = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(enterEv, "key", { value: "Enter" });
    r1.input.dispatchEvent(enterEv);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const openMsg = sent.find((m) => m.type === "SIP_KNOWLEDGE_OPEN");
    assert.ok(openMsg);
    assert.equal(openMsg.kind, "highlight");
    assert.equal(openMsg.id, "hl-1");
    assert.equal(openMsg.query, "鳄鱼");
    assert.equal(document.getElementById("sip-ext-spotlight-host"), null);

    // 2. ⌘↵ 打开原网页
    const r2 = await runQuery();
    const cmdEnter = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(cmdEnter, "key", { value: "Enter" });
    Object.defineProperty(cmdEnter, "metaKey", { value: true });
    r2.input.dispatchEvent(cmdEnter);
    assert.deepEqual(openedUrls, ["https://example.invalid/croc"]);
    assert.equal(document.getElementById("sip-ext-spotlight-host"), null);

    // 3. 切到无网页的本地电子书按 ⌘↵，自动回退 Sip 打开
    const r3 = await runQuery();
    const downEv = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(downEv, "key", { value: "ArrowDown" });
    r3.input.dispatchEvent(downEv);
    const cmdEnter2 = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(cmdEnter2, "key", { value: "Enter" });
    Object.defineProperty(cmdEnter2, "metaKey", { value: true });
    r3.input.dispatchEvent(cmdEnter2);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(sent.filter((m) => m.type === "SIP_KNOWLEDGE_OPEN").at(-1)?.id, "book-9");
  } finally {
    spot.close();
  }
});

test("ImageOverlay 结果卡片以捕获阶段监听外部点击与 Esc，点击内部保持打开", async (t) => {
  const { document, window, capturedListeners, makeKey } = setupDom(t);
  const overlay = new ImageOverlay();
  assert.ok(capturedListeners.some((l) => l.type === "mousedown" && l.capture));
  assert.ok(capturedListeners.some((l) => l.type === "keydown" && l.capture));

  await overlay.translateImageUrl("https://example.invalid/pic.png");
  const host = document.getElementById("sip-ext-img-result-host");
  assert.ok(host);

  // 点击内部保持打开
  const insideEv = new window.Event("mousedown", { bubbles: true, cancelable: true });
  Object.defineProperty(insideEv, "composedPath", { value: () => [host, document.body, document, window] });
  host.dispatchEvent(insideEv);
  assert.ok(document.getElementById("sip-ext-img-result-host"));

  // 点击外部关闭
  document.body.dispatchEvent(new window.Event("mousedown", { bubbles: true, cancelable: true }));
  assert.equal(Boolean(document.getElementById("sip-ext-img-result-host")), false);

  // 重新打开后按 Esc 关闭
  await overlay.translateImageUrl("https://example.invalid/pic.png");
  assert.ok(document.getElementById("sip-ext-img-result-host"));
  document.dispatchEvent(makeKey("Escape"));
  assert.equal(Boolean(document.getElementById("sip-ext-img-result-host")), false);
});

test("FloatingPill 与 WebHighlighter 注册捕获阶段外部点击监听并正确关闭", (t) => {
  const { document, window, capturedListeners, makeKey, shadowOf } = setupDom(t);

  const pill = new FloatingPill({
    getState: () => ({ active: false, displayMode: "bilingual", highlights: [] }),
    onSetMode: () => {},
    onOpenCompanion: () => {},
    onClipPage: async () => ({ ok: true }),
    onHide: async () => {},
    onTopChange: () => {},
  });
  t.after(() => pill.unmount());
  pill.mount(42);
  assert.ok(capturedListeners.some((l) => l.type === "mousedown" && l.capture));
  assert.ok(capturedListeners.some((l) => l.type === "keydown" && l.capture));

  const host = document.getElementById("sip-ext-floating-pill-host")!;
  const shadow = shadowOf(host)!;
  const openMenu = () => {
    const toggle = shadow.querySelector<HTMLButtonElement>("[data-act='toggle']")!;
    toggle.dispatchEvent(Object.assign(new window.Event("click", { bubbles: true }), { detail: 0 }));
  };

  openMenu();
  assert.ok(shadow.querySelector(".menu"));
  document.body.dispatchEvent(new window.Event("mousedown", { bubbles: true, cancelable: true }));
  assert.equal(shadow.querySelector(".menu"), null);

  openMenu();
  assert.ok(shadow.querySelector(".menu"));
  document.dispatchEvent(makeKey("Escape"));
  assert.equal(shadow.querySelector(".menu"), null);

  // WebHighlighter 注册捕获阶段 mousedown 监听；keydown 保持冒泡以兼容内联改译 Esc
  capturedListeners.length = 0;
  const wh = new WebHighlighter();
  assert.ok(capturedListeners.some((l) => l.type === "mousedown" && l.capture));
  assert.ok(capturedListeners.some((l) => l.type === "keydown" && !l.capture));

  const openNote = (wh as unknown as { openNotePopover: (item: Record<string, unknown>) => void }).openNotePopover.bind(wh);
  openNote({ id: "hl1", quoteOrig: "测试划线", color: "amber" });
  assert.ok(document.getElementById("sip-ext-hl-note-host"));
  document.body.dispatchEvent(new window.Event("mousedown", { bubbles: true, cancelable: true }));
  assert.equal(Boolean(document.getElementById("sip-ext-hl-note-host")), false);
});

test("SelectionPopover 仅显示触发胶囊时渲染 AI 问答与翻译按钮，支持点击问答和按 Esc 关闭", (t) => {
  const { document, window, makeKey } = setupDom(t);
  const choice = new SelectionEngineChoice(() => ({ ...DEFAULT_EXT_SETTINGS }), async () => {});
  const pop = new SelectionPopover(choice);
  t.after(() => pop.hide());
  const asked: string[] = [];
  const rect = { left: 10, top: 10, right: 50, bottom: 30, width: 40, height: 20, x: 10, y: 10, toJSON: () => ({}) } as DOMRect;
  pop.showTriggerPill({
    text: "hello world",
    rect,
    sourceUrl: "https://example.invalid/article",
    sourceTitle: "Test",
    targetLang: "zh-CN",
    onAskSelection: (quote) => asked.push(typeof quote === "string" ? quote : quote.text),
  });
  assert.equal(pop.isOpen(), true);
  const shadow = document.getElementById("sip-ext-popover-host")?.shadowRoot;
  assert.ok(shadow);
  const hlBtn = shadow.querySelector<HTMLButtonElement>("[data-pill-act='highlight']");
  const askBtn = shadow.querySelector<HTMLButtonElement>("[data-pill-act='ask']");
  const trBtn = shadow.querySelector<HTMLButtonElement>("[data-pill-act='translate']");
  assert.equal(hlBtn?.textContent?.trim(), "划线");
  assert.equal(askBtn?.textContent?.trim(), "AI 问答");
  assert.equal(trBtn?.textContent?.trim(), "翻译");
  window.dispatchEvent(makeKey("Escape"));
  assert.equal(pop.isOpen(), false);

  pop.showTriggerPill({
    text: "context matters",
    rect,
    sourceUrl: "https://example.invalid/article",
    sourceTitle: "Test",
    targetLang: "zh-CN",
    onAskSelection: (quote) => asked.push(typeof quote === "string" ? quote : quote.text),
  });
  document.getElementById("sip-ext-popover-host")?.shadowRoot
    ?.querySelector<HTMLButtonElement>("[data-pill-act='ask']")?.click();
  assert.equal(pop.isOpen(), false);
  assert.deepEqual(asked, ["context matters"]);
});

test("SelectionPopover 操作条支持自定义按钮、一键划线写想法与撤销", async (t) => {
  const { document, window, makeKey } = setupDom(t);
  const sent: Array<Record<string, unknown>> = [];
  const added: Array<{ id: string; note?: string }> = [];
  const removed: string[] = [];
  const searched: string[] = [];
  const prevBrowserDesc = Object.getOwnPropertyDescriptor(globalThis, "browser");
  Object.defineProperty(globalThis, "browser", {
    configurable: true,
    writable: true,
    value: {
      runtime: {
        sendMessage: async (msg: Record<string, unknown>) => {
          sent.push(msg);
          if (msg.type === "SIP_HIGHLIGHT_ADD") {
            return {
              ok: true,
              highlight: {
                id: "hl-quick-1",
                quoteOrig: String(msg.quoteOrig ?? ""),
                quoteZh: "",
                note: "",
                color: "amber",
              },
            };
          }
          return { ok: true };
        },
      },
    },
  });
  t.after(() => {
    if (prevBrowserDesc) Object.defineProperty(globalThis, "browser", prevBrowserDesc);
    else Reflect.deleteProperty(globalThis, "browser");
  });

  const choice = new SelectionEngineChoice(() => ({ ...DEFAULT_EXT_SETTINGS }), async () => {});
  const pop = new SelectionPopover(choice);
  t.after(() => pop.hide());
  const rect = { left: 20, top: 40, right: 120, bottom: 60, width: 100, height: 20, x: 20, y: 40, toJSON: () => ({}) } as DOMRect;

  pop.showTriggerPill({
    text: "Atomic Habits",
    rect,
    sourceUrl: "https://example.invalid/article",
    sourceTitle: "Test",
    targetLang: "zh-CN",
    toolbarItems: ["highlight", "search-sip", "copy"],
    onSearchSip: (q) => searched.push(q),
  });
  let shadow = document.getElementById("sip-ext-popover-host")?.shadowRoot;
  assert.ok(shadow);
  assert.ok(shadow.querySelector("[data-pill-act='highlight']"));
  assert.ok(shadow.querySelector("[data-pill-act='search-sip']"));
  assert.ok(shadow.querySelector("[data-pill-act='copy']"));
  assert.equal(shadow.querySelector("[data-pill-act='translate']"), null);
  shadow.querySelector<HTMLButtonElement>("[data-pill-act='search-sip']")?.click();
  assert.deepEqual(searched, ["Atomic Habits"]);

  pop.showTriggerPill({
    text: "You do not rise to the level of your goals.",
    rect,
    sourceUrl: "https://example.invalid/article",
    sourceTitle: "Test",
    targetLang: "zh-CN",
    onHighlightAdded: (item) => added.push({ id: item.id, note: item.note }),
    onHighlightRemoved: (id) => removed.push(id),
  });
  shadow = document.getElementById("sip-ext-popover-host")?.shadowRoot;
  shadow?.querySelector<HTMLButtonElement>("[data-pill-act='highlight']")?.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent.some((m) => m.type === "SIP_HIGHLIGHT_ADD"), true);
  assert.deepEqual(added, [{ id: "hl-quick-1", note: "" }]);
  assert.match(shadow?.querySelector(".hl-dock-status")?.textContent || "", /已划线/);

  shadow?.querySelector<HTMLButtonElement>("[data-hl-act='toggle-note']")?.click();
  const noteInput = shadow?.querySelector<HTMLInputElement>("[data-role='pill-hl-note']");
  assert.ok(noteInput);
  noteInput.value = "系统比目标更重要";
  noteInput.dispatchEvent(makeKey("Enter"));
  await new Promise((r) => setTimeout(r, 20));
  const upd = sent.find((m) => m.type === "SIP_HIGHLIGHT_UPDATE");
  assert.deepEqual(upd, { type: "SIP_HIGHLIGHT_UPDATE", id: "hl-quick-1", note: "系统比目标更重要" });
  assert.equal(added.at(-1)?.note, "系统比目标更重要");

  shadow?.querySelector<HTMLButtonElement>("[data-hl-act='undo']")?.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent.some((m) => m.type === "SIP_HIGHLIGHT_DELETE" && m.id === "hl-quick-1"), true);
  assert.deepEqual(removed, ["hl-quick-1"]);
  assert.equal(pop.isOpen(), false);
});

test("SelectionPopover 固定图钉后外部点击不关闭，新选区原位复用，Esc 关闭并解除固定", async (t) => {
  const { document, window, makeKey } = setupDom(t);
  for (const [key, val] of [
    ["HTMLElement", window.HTMLElement],
    ["HTMLInputElement", window.HTMLInputElement],
    ["HTMLImageElement", window.HTMLImageElement],
    ["ShadowRoot", window.ShadowRoot ?? class {}],
    ["location", { href: "https://example.invalid/a", hostname: "example.invalid" }],
  ] as const) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: val });
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const origSend = (globalThis as { browser?: { runtime?: { sendMessage?: unknown } } }).browser;
  Object.defineProperty(globalThis, "browser", {
    configurable: true,
    value: { runtime: { sendMessage: async () => ({ ok: true, translation: "测试译文", engineLabel: "Google 翻译" }) } },
  });
  t.after(() => {
    if (origSend !== undefined) Object.defineProperty(globalThis, "browser", { configurable: true, value: origSend });
    else Reflect.deleteProperty(globalThis, "browser");
  });
  const choice = new SelectionEngineChoice(() => ({ ...DEFAULT_EXT_SETTINGS }), async () => {});
  const pop = new SelectionPopover(choice);
  t.after(() => pop.hide());
  const rect = { left: 20, top: 30, right: 90, bottom: 50, width: 70, height: 20, x: 20, y: 30, toJSON: () => ({}) } as DOMRect;
  await pop.open({ text: "hello world test sentence", rect, sourceUrl: "https://example.invalid/a", sourceTitle: "A", targetLang: "zh-CN" });

  const shadow = document.getElementById("sip-ext-popover-host")?.shadowRoot;
  const pinBtn = shadow?.querySelector<HTMLButtonElement>("[data-act='toggle-pin']");
  assert.ok(pinBtn);
  assert.equal(pinBtn.getAttribute("aria-pressed"), "false");
  pinBtn.click();
  assert.equal(shadow?.querySelector("[data-act='toggle-pin']")?.getAttribute("aria-pressed"), "true");

  // 固定时点击页面空白处不关闭
  document.dispatchEvent(Object.assign(new window.Event("mousedown", { bubbles: true }), { composedPath: () => [document.body] }));
  assert.equal(pop.isOpen(), true);

  // 新选区原位复用且保持固定状态
  const rect2 = { left: 240, top: 300, right: 310, bottom: 320, width: 70, height: 20, x: 240, y: 300, toJSON: () => ({}) } as DOMRect;
  await pop.open({ text: "second sentence here", rect: rect2, sourceUrl: "https://example.invalid/a", sourceTitle: "A", targetLang: "zh-CN" });
  assert.equal(pop.isOpen(), true);
  assert.equal(document.getElementById("sip-ext-popover-host")?.shadowRoot?.querySelector("[data-act='toggle-pin']")?.getAttribute("aria-pressed"), "true");

  // 按 Esc 关闭后解除固定
  window.dispatchEvent(makeKey("Escape"));
  assert.equal(pop.isOpen(), false);
  await pop.open({ text: "third sentence", rect: rect2, sourceUrl: "https://example.invalid/a", sourceTitle: "A", targetLang: "zh-CN" });
  assert.equal(document.getElementById("sip-ext-popover-host")?.shadowRoot?.querySelector("[data-act='toggle-pin']")?.getAttribute("aria-pressed"), "false");
});

test("SelectionPopover 客户端缓存使二次查词零 IPC，手动重试传 force: true 穿透缓存", async (t) => {
  const { document, window } = setupDom(t);
  for (const [key, val] of [
    ["HTMLElement", window.HTMLElement],
    ["HTMLInputElement", window.HTMLInputElement],
    ["HTMLImageElement", window.HTMLImageElement],
    ["ShadowRoot", window.ShadowRoot ?? class {}],
    ["location", { href: "https://example.invalid/a", hostname: "example.invalid" }],
  ] as const) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: val });
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  clearSelectionPopoverCaches();
  t.after(clearSelectionPopoverCaches);
  const calls: Array<Record<string, unknown>> = [];
  const prevBrowser = Object.getOwnPropertyDescriptor(globalThis, "browser");
  t.after(() => {
    if (prevBrowser) Object.defineProperty(globalThis, "browser", prevBrowser);
    else Reflect.deleteProperty(globalThis, "browser");
  });
  Object.defineProperty(globalThis, "browser", {
    configurable: true,
    value: {
      runtime: {
        sendMessage: async (msg: Record<string, unknown>) => {
          calls.push(msg);
          if (msg.type === "SIP_LOOKUP") {
            return { ok: true, engine: "google", engineLabel: "谷歌翻译", translation: "锚定" };
          }
          if (msg.type === "SIP_ATLAS_LOOKUP") {
            return { ok: true, found: true, id: "a-anchor", word: "anchor", us: "ˈæŋkər", hasUs: true, hasUk: true };
          }
          return { ok: true };
        },
      },
    },
  });
  const choice = new SelectionEngineChoice(() => ({ ...DEFAULT_EXT_SETTINGS, selectionTranslateEngine: "google" }), async () => {});
  const pop = new SelectionPopover(choice);
  t.after(() => pop.hide());
  const rect = { left: 20, top: 30, right: 90, bottom: 50, width: 70, height: 20, x: 20, y: 30, toJSON: () => ({}) } as DOMRect;
  const opts = { text: "anchor", sentence: "Use an anchor.", rect, sourceUrl: "https://example.invalid/a", sourceTitle: "A", targetLang: "zh-CN" as const };

  await pop.open(opts);
  const firstLookupCount = calls.filter((c) => c.type === "SIP_LOOKUP").length;
  assert.equal(firstLookupCount, 1);
  pop.hide();

  // 第二次打开相同单词：命中客户端 LRU 缓存，不发 SIP_LOOKUP 也不再发 SIP_ATLAS_LOOKUP
  await pop.open({ ...opts, sentence: "Another anchor sentence." });
  assert.equal(calls.filter((c) => c.type === "SIP_LOOKUP").length, 1);
  assert.equal(calls.filter((c) => c.type === "SIP_ATLAS_LOOKUP").length, 1);

  // 点击手动重试：携带 force: true 穿透缓存重新查询
  document.getElementById("sip-ext-popover-host")?.shadowRoot
    ?.querySelector<HTMLButtonElement>("[data-act='retry-lookup']")?.click();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const lookups = calls.filter((c) => c.type === "SIP_LOOKUP");
  assert.equal(lookups.length, 2);
  assert.equal(lookups[1].force, true);
});

test("SelectionPopover 划线后聚焦批注输入框不自动隐藏，点外部关闭，Enter 保存后收起并提示", async (t) => {
  const { document, window, makeKey } = setupDom(t);
  for (const [key, val] of [
    ["HTMLElement", window.HTMLElement],
    ["HTMLInputElement", window.HTMLInputElement],
    ["HTMLImageElement", window.HTMLImageElement],
    ["ShadowRoot", window.ShadowRoot ?? class {}],
    ["location", { href: "https://example.invalid/article", hostname: "example.invalid" }],
  ] as const) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: val });
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const origSend = (globalThis as { browser?: { runtime?: { sendMessage?: unknown } } }).browser;
  const sent: Array<Record<string, unknown>> = [];
  Object.defineProperty(globalThis, "browser", {
    configurable: true,
    value: {
      runtime: {
        sendMessage: async (msg: Record<string, unknown>) => {
          sent.push(msg);
          if (msg.type === "SIP_HIGHLIGHT_ADD") {
            return { ok: true, highlight: { id: "hl-focus-1", externalId: "ext-hl:focus1", quoteOrig: String(msg.quoteOrig ?? ""), quoteZh: "", note: "", color: "amber", sourceUrl: String(msg.sourceUrl ?? ""), sourceTitle: "Test" } };
          }
          if (msg.type === "SIP_HIGHLIGHT_UPDATE") return { ok: true };
          return { ok: true };
        },
      },
    },
  });
  t.after(() => {
    if (origSend !== undefined) Object.defineProperty(globalThis, "browser", { configurable: true, value: origSend });
    else Reflect.deleteProperty(globalThis, "browser");
  });

  // Intercept window.setTimeout so we can verify auto-hide timer cancellation and expiry deterministically
  const origSetTimeout = window.setTimeout.bind(window);
  const origClearTimeout = window.clearTimeout.bind(window);
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextTimerId = 1;
  window.setTimeout = ((fn: () => void, ms?: number) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms: ms ?? 0 });
    return id;
  }) as typeof window.setTimeout;
  window.clearTimeout = ((id?: number) => {
    if (typeof id === "number") timers.delete(id);
  }) as typeof window.clearTimeout;
  t.after(() => {
    window.setTimeout = origSetTimeout;
    window.clearTimeout = origClearTimeout;
  });

  const choice = new SelectionEngineChoice(() => ({ ...DEFAULT_EXT_SETTINGS }), async () => {});
  const pop = new SelectionPopover(choice);
  t.after(() => pop.hide());
  const rect = { left: 20, top: 30, right: 160, bottom: 52, width: 140, height: 22, x: 20, y: 30, toJSON: () => ({}) } as DOMRect;

  pop.showTriggerPill({
    text: "Make choices that will be a blessing for your descendants.",
    rect,
    sourceUrl: "https://example.invalid/article",
    sourceTitle: "Test",
    targetLang: "zh-CN",
  });
  let shadow = document.getElementById("sip-ext-popover-host")?.shadowRoot;
  shadow?.querySelector<HTMLButtonElement>("[data-pill-act='highlight']")?.click();
  await new Promise((r) => origSetTimeout(r, 20));

  const pill = shadow?.querySelector<HTMLElement>(".pill.hl-dock");
  const noteBox = shadow?.querySelector<HTMLElement>(".hl-dock-note");
  const noteInput = shadow?.querySelector<HTMLInputElement>("[data-role='pill-hl-note']");
  assert.ok(pill);
  assert.ok(noteBox);
  assert.ok(noteInput);
  assert.equal(noteBox.hidden, false);
  // Auto-hide timer should initially be armed (3600ms)
  assert.equal([...timers.values()].some((x) => x.ms === 3600), true);

  // Focusing the input clears the auto-hide timer, and mouseleave must NOT re-arm it
  noteInput.dispatchEvent(new window.Event("focus"));
  assert.equal(timers.size, 0);
  pill.dispatchEvent(new window.Event("mouseleave"));
  assert.equal(timers.size, 0);
  assert.equal(pop.isOpen(), true);

  // Clicking outside immediately hides the dock
  document.dispatchEvent(Object.assign(new window.Event("mousedown", { bubbles: true }), { composedPath: () => [document.body] }));
  assert.equal(pop.isOpen(), false);

  // Re-open, type note, press Enter -> saves note, hides noteBox, shows confirmation, arms 1100ms timer
  pop.showTriggerPill({
    text: "Second quote for note save.",
    rect,
    sourceUrl: "https://example.invalid/article",
    sourceTitle: "Test",
    targetLang: "zh-CN",
  });
  shadow = document.getElementById("sip-ext-popover-host")?.shadowRoot;
  shadow?.querySelector<HTMLButtonElement>("[data-pill-act='highlight']")?.click();
  await new Promise((r) => origSetTimeout(r, 20));
  const input2 = shadow?.querySelector<HTMLInputElement>("[data-role='pill-hl-note']");
  const box2 = shadow?.querySelector<HTMLElement>(".hl-dock-note");
  assert.ok(input2 && box2);
  input2.value = "很受启发";
  input2.dispatchEvent(new window.Event("input"));
  input2.dispatchEvent(makeKey("Enter"));
  await new Promise((r) => origSetTimeout(r, 20));
  assert.equal(sent.some((m) => m.type === "SIP_HIGHLIGHT_UPDATE" && m.note === "很受启发"), true);
  assert.equal(box2.hidden, true);
  assert.match(shadow?.querySelector(".hl-dock-msg")?.textContent || "", /已存入 Sip 笔记/);
  assert.equal([...timers.values()].some((x) => x.ms === 1100), true);
});
