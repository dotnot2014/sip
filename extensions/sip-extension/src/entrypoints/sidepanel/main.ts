/**
 * [INPUT]: Chrome 标签激活与导航事件，内容脚本提取当前网页。
 * [OUTPUT]: 侧栏跟随当前标签切换来源。只在原标签读取选文、定位原句。
 * [POS]: Chrome 侧栏入口。核对标签和地址后把正文交给伴读会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { COMPANION_STYLES, mountCompanionBrainUI } from "../../lib/companionBrainUI.ts";
import { companionSourceKey } from "../../lib/companionSessions.ts";
import { getBrowserRuntime } from "../../lib/storage.ts";
import type { PageContext } from "../../lib/types.ts";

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
});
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
  if (panelWindow === undefined || panelWindow === windowId) void controller.refreshContext();
});
chromeTabs?.onUpdated?.addListener((_id, change, tab) => {
  if (tab.active && (panelWindow === undefined || panelWindow === tab.windowId)
    && (change.url !== undefined || change.status === "complete")) {
    void controller.refreshContext();
  }
});
