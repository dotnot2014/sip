/**
 * [INPUT]: Chrome 标签激活与导航事件，内容脚本提取当前网页。
 * [OUTPUT]: 侧栏跟随当前标签切换来源，消费待带入划线和待引用选文，并在已打开时直接接收选文问答。
 * [POS]: Chrome 侧栏入口。核对标签和地址后把正文与引用交给伴读会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { COMPANION_STYLES, mountCompanionBrainUI, type CompanionTab } from "../../lib/companionBrainUI.ts";
import { companionSourceKey } from "../../lib/companionSessions.ts";
import { matchesShortcut, resolveEffectiveShortcuts } from "../../lib/shortcuts.ts";
import { connectBgPort, getBrowserRuntime, loadSettings, sendBgMessage, watchSettings } from "../../lib/storage.ts";
import type { CapturedHighlightPayload, ExtSettings, PageContext } from "../../lib/types.ts";

const style = document.createElement("style");
style.textContent = COMPANION_STYLES;
document.head.appendChild(style);

interface PanelTab {
  id?: number;
  windowId?: number;
  url?: string;
  title?: string;
}

let panelWindow: number | undefined;
let sourceTab: number | undefined;
let customShortcuts: ExtSettings["customShortcuts"] = {};

const lifecyclePort = connectBgPort("sip-sidepanel-lifecycle");
function announcePanel(): void {
  if (!lifecyclePort) return;
  try {
    lifecyclePort.postMessage({ type: "HELLO", windowId: panelWindow, tabId: sourceTab });
  } catch {
    // 忽略端口断开
  }
}
lifecyclePort?.onMessage.addListener((raw) => {
  if ((raw as { type?: string } | null)?.type === "CLOSE") {
    window.close();
  }
});

void loadSettings().then((s) => {
  customShortcuts = s.customShortcuts;
}).catch(() => {});
watchSettings((next) => {
  if ("customShortcuts" in next) {
    customShortcuts = next.customShortcuts;
  }
});

window.addEventListener("keydown", (ev) => {
  if (ev.isComposing || ev.repeat) return;
  const eff = resolveEffectiveShortcuts(customShortcuts);
  if (matchesShortcut(ev, eff["open-companion"])) {
    ev.preventDefault();
    ev.stopPropagation();
    window.close();
  }
}, true);

async function initPanelIdentity(): Promise<void> {
  const tabsApi = getBrowserRuntime()?.tabs;
  if (!tabsApi?.query) {
    announcePanel();
    return;
  }
  const [tab]: PanelTab[] = await tabsApi.query({ active: true, currentWindow: true }).catch(() => []);
  if (tab) {
    panelWindow = tab.windowId;
    sourceTab = tab.id;
  }
  announcePanel();
}
void initPanelIdentity();

async function getActiveTabContext(): Promise<PageContext | null> {
  const tabsApi = getBrowserRuntime()?.tabs;
  if (!tabsApi) return null;
  const [tab]: PanelTab[] = await tabsApi.query({ active: true, currentWindow: true });
  if (typeof tab?.id !== "number") return null;
  const result = await tabsApi.sendMessage(tab.id, { type: "EXTRACT_PAGE_CONTEXT" })
    .catch(() => null) as PageContext | null;
  const [current]: PanelTab[] = await tabsApi.query({ active: true, currentWindow: true });
  if (current?.id !== tab.id) return null;
  panelWindow = current.windowId;
  sourceTab = tab.id;
  announcePanel();
  queueMicrotask(() => {
    void consumePendingTab();
    void consumePendingQuote();
    void consumePendingHighlight();
  });
  const expected = current.url || tab.url;
  if (result?.url && (!expected || companionSourceKey(result.url) === companionSourceKey(expected))) {
    return result;
  }
  if (expected && /^https?:\/\//i.test(expected)) {
    return { url: expected, title: current.title || expected, text: "" };
  }
  return null;
}

async function requestSource(type: string, url: string, id?: string) {
  const tabs = getBrowserRuntime()?.tabs;
  const expected = sourceTab;
  if (!tabs || expected === undefined) return;
  const [active] = await tabs.query({active: true, currentWindow: true});
  if (active?.id !== expected || expected !== sourceTab) return;
  const result = await tabs.sendMessage(expected, {type, id, url}) as {ok?: boolean; text?: string};
  if (expected === sourceTab) return result;
}

const app = document.getElementById("app")!;
const controller = mountCompanionBrainUI({
  root: app, getPageContext: getActiveTabContext,
  studyPage: {
    async locate(id, url) { return (await requestSource("LOCATE_STUDY_QUOTE", url, id))?.ok === true; },
    async selection(url) { return (await requestSource("READ_STUDY_SELECTION", url))?.text || ""; },
  },
  onHighlightRemoved: async (id, url) => {
    await requestSource("REMOVE_PAGE_HIGHLIGHT", url, id).catch(() => {});
  },
});
async function consumePendingTab(): Promise<void> {
  if (typeof sourceTab !== "number") return;
  const res = await sendBgMessage<{ ok?: boolean; tab?: CompanionTab | null }>({
    type: "SIP_TAKE_PENDING_TAB",
    tabId: sourceTab,
  }).catch(() => null);
  if (res?.ok && (res.tab === "ai" || res.tab === "notes" || res.tab === "vocab")) {
    controller.selectTab(res.tab);
  }
}

async function consumePendingHighlight(): Promise<void> {
  if (typeof sourceTab !== "number") return;
  const res = await sendBgMessage<{ ok?: boolean; url?: string; highlight?: CapturedHighlightPayload | null }>({
    type: "SIP_TAKE_PENDING_HIGHLIGHT",
    tabId: sourceTab,
  }).catch(() => null);
  if (res?.ok && res.highlight?.quoteOrig) {
    controller.captureHighlight(res.highlight);
  }
}

async function consumePendingQuote(): Promise<void> {
  if (typeof sourceTab !== "number") return;
  const res = await sendBgMessage<{
    ok?: boolean;
    url?: string;
    quote?: string | null;
    translation?: string;
    engineLabel?: string;
    question?: string;
  }>({
    type: "SIP_TAKE_PENDING_QUOTE",
    tabId: sourceTab,
  }).catch(() => null);
  if (res?.ok && res.quote?.trim()) {
    const handoff = {
      ...(res.translation ? { translation: res.translation } : {}),
      ...(res.engineLabel ? { engineLabel: res.engineLabel } : {}),
      ...(res.question ? { question: res.question } : {}),
    };
    controller.quoteSelection(res.quote, res.url, Object.keys(handoff).length ? handoff : undefined);
  }
}

const chromeTabs = (globalThis as {
  chrome?: {
    tabs?: {
      onActivated?: { addListener: (callback: (info: { windowId: number }) => void) => void };
      onUpdated?: {
        addListener: (callback: (
          id: number,
          change: { url?: string; status?: string },
          tab: { active?: boolean; windowId?: number },
        ) => void) => void;
      };
    };
  };
}).chrome?.tabs;

chromeTabs?.onActivated?.addListener(({ windowId }) => {
  if (panelWindow === undefined || panelWindow === windowId) {
    void controller.refreshContext().then(() => {
      void consumePendingTab();
      void consumePendingQuote();
      void consumePendingHighlight();
    });
  }
});
chromeTabs?.onUpdated?.addListener((_id, change, tab) => {
  if (tab.active && (panelWindow === undefined || panelWindow === tab.windowId)
    && (change.url !== undefined || change.status === "complete")) {
    void controller.refreshContext().then(() => {
      void consumePendingTab();
      void consumePendingQuote();
      void consumePendingHighlight();
    });
  }
});

const usesPromiseApi =
  typeof (globalThis as { browser?: { runtime?: unknown } }).browser?.runtime !== "undefined";

getBrowserRuntime()?.runtime?.onMessage?.addListener((rawMsg, _sender, sendResponse) => {
  const msg = (rawMsg ?? {}) as {
    type?: string;
    tabId?: number;
    tab?: string;
    url?: string;
    quote?: string;
    translation?: string;
    engineLabel?: string;
    question?: string;
    highlight?: CapturedHighlightPayload;
  };
  if (msg.type === "SIP_SIDE_SELECT_TAB" && (msg.tab === "ai" || msg.tab === "notes" || msg.tab === "vocab")) {
    if (typeof sourceTab === "number" && msg.tabId !== undefined && msg.tabId !== sourceTab) {
      return undefined;
    }
    controller.selectTab(msg.tab);
    const reply = { ok: true, handled: true };
    if (usesPromiseApi) return Promise.resolve(reply);
    sendResponse(reply);
    return undefined;
  }
  if (msg.type === "SIP_SIDE_CAPTURE_HIGHLIGHT" && msg.highlight?.quoteOrig) {
    if (typeof sourceTab !== "number" || msg.tabId === undefined || msg.tabId === sourceTab) {
      controller.captureHighlight(msg.highlight);
    }
    return undefined;
  }
  if (msg.type === "SIP_SIDE_QUOTE_SELECTION" && msg.quote?.trim()) {
    if (typeof sourceTab === "number" && msg.tabId !== undefined && msg.tabId !== sourceTab) {
      return undefined;
    }
    const handoff = {
      ...(msg.translation ? { translation: msg.translation } : {}),
      ...(msg.engineLabel ? { engineLabel: msg.engineLabel } : {}),
      ...(msg.question ? { question: msg.question } : {}),
    };
    controller.quoteSelection(msg.quote, msg.url, Object.keys(handoff).length ? handoff : undefined);
    const reply = { ok: true, handled: true };
    if (usesPromiseApi) return Promise.resolve(reply);
    sendResponse(reply);
    return undefined;
  }
  if (msg.type === "SIP_SIDE_CAPTURE_SELECTION_IF_ANY") {
    if (typeof sourceTab === "number" && (msg.tabId === undefined || msg.tabId === sourceTab)) {
      void requestSource("READ_STUDY_SELECTION", msg.url || "").then((res) => {
        if (res?.text?.trim()) controller.quoteSelection(res.text, msg.url);
      }).catch(() => {});
    }
    return undefined;
  }
  return undefined;
});

void consumePendingTab();
void consumePendingQuote();
void consumePendingHighlight();
