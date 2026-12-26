/**
 * [INPUT]: Chrome 安装事件、浏览器命令、右键菜单和扩展页消息。
 * [OUTPUT]: 翻译或剪藏成功后标记一次性固定提醒。校验朗读消息来源。仅按已选配置合成。校验 YouTube 视频来源后导入单集，不启动听写。仅扩展弹窗可请求下载模型。划线译文和批注分开更新。剪藏和伴读抽屉跟随来源标签。Chrome 侧栏在浏览器手势内打开。单独广播划词引擎补丁。按来源窗口复用 Safari 独立伴读窗。管理侧栏麦克风授权弹窗与设置跳转。
 * [POS]: 分派内容脚本和扩展弹窗请求，复用本机桥接。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { activeSource, createCompanionWindows, safariExtension } from "../lib/companionWindow.ts";
import { cloudSpeechMessage } from "../lib/cloudTtsStore.ts";
import { registerPinGuide, recordPinMilestone } from "../lib/toolbarPin.ts";
import {
  localVoice,
  applyPairingCode,
  autoPair,
  openClippedArticle,
  exportBilingualEpub,
  fetchAmbientConnections,
  fetchWordAtlas,
  fetchWordAtlasAudio,
  fetchWordMemoryTips,
  importPdfUrl,
  isPrivateOrSensitiveUrl,
  openKnowledgeHitInSip,
  rateVocabWord,
  scanDifficultWords,
  searchKnowledge,
  speakVocabWord,
  transcribeMediaUrl,
} from "../lib/sipBridge.ts";
import {
  CLOUD_ASR_PRESETS,
  deleteCloudAsrProfile,
  loadCloudAsrProfile,
  loadCloudAsrStore,
  testCloudAsrProfile,
  transcribeAudioChunksWithCloudAsr,
  upsertCloudAsrProfile,
  type AsrContextMeta,
  type CloudAsrProfile,
} from "../lib/standalone/cloudAsr.ts";
import { getOfflineDictStats } from "../lib/standalone/dict.ts";
import { fetchStandaloneProviderModels, testStandaloneProvider } from "../lib/standalone/llmClient.ts";
import { getPendingSyncCount } from "../lib/standalone/localStore.ts";
import {
  cancelPendingOAuth,
  createOAuthSession,
  isOAuthSupportedBrowser,
  submitManualCallbackUrl,
} from "../lib/standalone/oauth.ts";
import {
  availableProviderPresets,
  getProviderPreset,
  loadStandaloneConfig,
  redactStandaloneConfig,
  saveStandaloneConfig,
  upsertStandaloneAccount,
  type AuthKind,
  type StandaloneProviderAccount,
} from "../lib/standalone/providers.ts";
import {
  getRuntimeStatus,
  invalidateBridgeCache,
  routedAnalyze,
  routedAsk,
  routedAskStream,
  routedClipIngest,
  routedExplainImage,
  routedFetchAiCatalog,
  routedHighlightAdd,
  routedHighlightDelete,
  routedHighlightsByUrl,
  routedHighlightTranslation,
  routedHighlightUpdate,
  routedLookup,
  routedQuickPromptsGet,
  routedQuickPromptsSave,
  routedSummarize,
  routedTranslateBatch,
  routedVocabAdd,
  routedVocabFamiliarity,
  routedVocabIndex,
  routedWarmAi,
  routedVocabKnown,
  syncLocalStoreWithSip,
} from "../lib/standalone/runtimeRouter.ts";
import { youtubeWatchUrl, type ClipDocument, type ClipResult } from "../lib/clipReceipt.ts";
import { getBrowserRuntime, loadSettings, saveSettings } from "../lib/storage.ts";
import type { CapturedHighlightPayload, GlossaryEntry, QuickPromptItem, TranslatePersona, VocabIndexResponse } from "../lib/types";

let vocabCache: { ts: number; data: VocabIndexResponse } | null = null;
const VOCAB_CACHE_TTL_MS = 30_000;
const LOOKUP_BG_CACHE_MAX = 400;
const LOOKUP_BG_TTL_MS = 30 * 60_000;
const ATLAS_BG_CACHE_MAX = 600;
const ATLAS_BG_TTL_MS = 60 * 60_000;
const AUDIO_BG_CACHE_MAX = 200;
const AUDIO_BG_TTL_MS = 60 * 60_000;

interface BgCacheEntry<T> {
  ts: number;
  ttl: number;
  value: T;
}

const lookupBgCache = new Map<string, BgCacheEntry<unknown>>();
const lookupInflight = new Map<string, Promise<unknown>>();
const atlasBgCache = new Map<string, BgCacheEntry<unknown>>();
const atlasInflight = new Map<string, Promise<unknown>>();
const audioBgCache = new Map<string, BgCacheEntry<unknown>>();
const audioInflight = new Map<string, Promise<unknown>>();

function bgLruGet<T>(map: Map<string, BgCacheEntry<T>>, key: string): T | undefined {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.ts > entry.ttl) {
    map.delete(key);
    return undefined;
  }
  map.delete(key);
  map.set(key, entry);
  return entry.value;
}

function bgLruSet<T>(map: Map<string, BgCacheEntry<T>>, key: string, value: T, max: number, ttl: number): void {
  map.delete(key);
  map.set(key, { ts: Date.now(), ttl, value });
  if (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function invalidateBgWordLookup(word?: string): void {
  if (!word) {
    lookupBgCache.clear();
    return;
  }
  const needle = `\0${word.trim().toLowerCase().replace(/\s+/g, " ")}\0`;
  for (const k of lookupBgCache.keys()) {
    if (k.includes(needle)) lookupBgCache.delete(k);
  }
}
let micPermWindowId: number | null = null;
let micPermTabId: number | null = null;
let micPermOpenerWindowId: number | null = null;

function getChromeExtApi() {
  return (
    globalThis as {
      chrome?: {
        runtime?: { id?: string; getURL?: (path: string) => string; sendMessage?: (msg: unknown) => Promise<unknown> | void };
        windows?: {
          getCurrent?: () => Promise<{ id?: number; left?: number; top?: number; width?: number; height?: number; state?: string }>;
          create?: (opts: {
            url: string;
            type?: "normal" | "popup";
            width?: number;
            height?: number;
            left?: number;
            top?: number;
            focused?: boolean;
          }) => Promise<{ id?: number; tabs?: Array<{ id?: number }> }>;
          update?: (windowId: number, info: { focused?: boolean }) => Promise<unknown>;
          onRemoved?: { addListener: (cb: (windowId: number) => void) => void };
        };
        tabs?: {
          create?: (opts: { url: string; active?: boolean }) => Promise<{ id?: number }>;
          update?: (tabId: number, info: { active?: boolean }) => Promise<unknown>;
          onRemoved?: { addListener: (cb: (tabId: number) => void) => void };
        };
      };
      browser?: {
        runtime?: { id?: string; getURL?: (path: string) => string; sendMessage?: (msg: unknown) => Promise<unknown> };
        tabs?: {
          create?: (opts: { url: string; active?: boolean }) => Promise<{ id?: number }>;
          update?: (tabId: number, info: { active?: boolean }) => Promise<unknown>;
        };
      };
    }
  );
}

function getExtPageUrl(path: string): string {
  const api = getChromeExtApi();
  return api.browser?.runtime?.getURL?.(path) ?? api.chrome?.runtime?.getURL?.(path) ?? path;
}

function broadcastMicPermResult(status: string, message?: string): void {
  const send = getBrowserRuntime()?.runtime?.sendMessage;
  if (typeof send !== "function") return;
  try {
    void Promise.resolve(
      send({
        type: "SIP_MIC_PERMISSION_RESULT",
        status,
        ...(message ? { message } : {}),
      }),
    ).catch(() => {});
  } catch {
    // 侧栏未打开时忽略
  }
}

async function openMicPermissionHelper(): Promise<{ ok: boolean; reused?: boolean; error?: string }> {
  const api = getChromeExtApi();
  if (validBrowserId(micPermWindowId ?? undefined) && api.chrome?.windows?.update) {
    try {
      await api.chrome.windows.update(micPermWindowId!, { focused: true });
      return { ok: true, reused: true };
    } catch {
      micPermWindowId = null;
      micPermTabId = null;
    }
  }
  if (validBrowserId(micPermTabId ?? undefined) && (api.chrome?.tabs?.update ?? api.browser?.tabs?.update)) {
    try {
      const updateTab = api.chrome?.tabs?.update ?? api.browser?.tabs?.update;
      await updateTab!(micPermTabId!, { active: true });
      return { ok: true, reused: true };
    } catch {
      micPermTabId = null;
    }
  }

  const url = getExtPageUrl("mic-permission.html");
  let currentWin: { id?: number; left?: number; top?: number; width?: number; height?: number; state?: string } | undefined;
  try {
    currentWin = await api.chrome?.windows?.getCurrent?.();
  } catch {
    currentWin = undefined;
  }
  micPermOpenerWindowId = validBrowserId(currentWin?.id) ? currentWin.id : null;

  if (api.chrome?.windows?.create && currentWin?.state !== "fullscreen") {
    const width = 420;
    const height = 408;
    const left =
      typeof currentWin?.left === "number" && typeof currentWin?.width === "number"
        ? Math.max(0, Math.round(currentWin.left + (currentWin.width - width) / 2))
        : undefined;
    const top =
      typeof currentWin?.top === "number" && typeof currentWin?.height === "number"
        ? Math.max(0, Math.round(currentWin.top + (currentWin.height - height) / 2))
        : undefined;
    try {
      const created = await api.chrome.windows.create({
        url,
        type: "popup",
        width,
        height,
        ...(left !== undefined ? { left } : {}),
        ...(top !== undefined ? { top } : {}),
        focused: true,
      });
      micPermWindowId = validBrowserId(created?.id) ? created.id : null;
      const firstTabId = created?.tabs?.[0]?.id;
      micPermTabId = validBrowserId(firstTabId) ? firstTabId : null;
      return { ok: true };
    } catch {
      // 回退到新建标签页
    }
  }

  const createTab = api.chrome?.tabs?.create ?? api.browser?.tabs?.create;
  if (typeof createTab === "function") {
    const tab = await createTab({ url, active: true });
    micPermTabId = validBrowserId(tab?.id) ? tab.id : null;
    return { ok: true };
  }
  return { ok: false, error: "当前浏览器不支持打开麦克风授权窗口" };
}

async function openChromeMicSettings(): Promise<{ ok: boolean }> {
  const api = getChromeExtApi();
  const extId = api.chrome?.runtime?.id;
  const url = extId
    ? `chrome://settings/content/siteDetails?site=${encodeURIComponent(`chrome-extension://${extId}`)}`
    : "chrome://settings/content/microphone";
  const createTab = api.chrome?.tabs?.create ?? api.browser?.tabs?.create;
  if (typeof createTab === "function") {
    try {
      await createTab({ url, active: true });
      return { ok: true };
    } catch {
      if (url !== "chrome://settings/content/microphone") {
        await createTab({ url: "chrome://settings/content/microphone", active: true });
        return { ok: true };
      }
    }
  }
  return { ok: false };
}
const pendingHighlights = new Map<number, { ts: number; url: string; highlight: CapturedHighlightPayload }>();
const PENDING_HL_TTL_MS = 15_000;
interface QuoteHandoff {
  translation?: string;
  engineLabel?: string;
  question?: string;
}

type CompanionTab = "ai" | "notes" | "vocab";
const pendingCompanionTabs = new Map<number, { ts: number; tab: CompanionTab }>();
const PENDING_TAB_TTL_MS = 60_000;

function parseCompanionTab(raw: unknown): CompanionTab | undefined {
  return raw === "ai" || raw === "notes" || raw === "vocab" ? raw : undefined;
}

const pendingQuotes = new Map<number, { ts: number; url: string; quote: string } & QuoteHandoff>();
const PENDING_QUOTE_TTL_MS = 15_000;

function pickQuoteHandoff(raw?: QuoteHandoff): QuoteHandoff {
  return {
    ...(typeof raw?.translation === "string" && raw.translation.trim() ? { translation: raw.translation.trim() } : {}),
    ...(typeof raw?.engineLabel === "string" && raw.engineLabel.trim() ? { engineLabel: raw.engineLabel.trim() } : {}),
    ...(typeof raw?.question === "string" && raw.question.trim() ? { question: raw.question.trim() } : {}),
  };
}

function storePendingHighlight(tabId: number, url: string, highlight: CapturedHighlightPayload): void {
  pendingHighlights.set(tabId, { ts: Date.now(), url, highlight });
  const runtime = getBrowserRuntime()?.runtime;
  if (runtime?.sendMessage) {
    void Promise.resolve(runtime.sendMessage({
      type: "SIP_SIDE_CAPTURE_HIGHLIGHT",
      tabId,
      url,
      highlight,
    })).catch(() => {});
  }
}

function storePendingQuote(tabId: number, url: string, quote: string, handoff?: QuoteHandoff): void {
  const extra = pickQuoteHandoff(handoff);
  pendingQuotes.set(tabId, { ts: Date.now(), url, quote, ...extra });
  const runtime = getBrowserRuntime()?.runtime;
  if (runtime?.sendMessage) {
    void Promise.resolve(runtime.sendMessage({
      type: "SIP_SIDE_QUOTE_SELECTION",
      tabId,
      url,
      quote,
      ...extra,
    })).catch(() => {});
  }
}

async function getVocabIndexCached(force = false): Promise<VocabIndexResponse> {
  const now = Date.now();
  if (!force && vocabCache && now - vocabCache.ts < VOCAB_CACHE_TTL_MS) {
    return vocabCache.data;
  }
  const data = await routedVocabIndex(false);
  vocabCache = { ts: now, data };
  return data;
}

async function broadcastToTabs(message: Record<string, unknown>): Promise<void> {
  const api = getBrowserRuntime();
  if (!api?.tabs?.query || !api?.tabs?.sendMessage) return;
  try {
    const tabs = await api.tabs.query({});
    for (const tab of tabs) {
      if (typeof tab.id === "number") {
        void api.tabs.sendMessage(tab.id, message).catch(() => {});
      }
    }
  } catch {
    // Ignore restricted tabs
  }
}

type SourceTab = { id?: number; url?: string; windowId?: number };
type LifecyclePort = { postMessage: (msg: unknown) => void };
const companionWindows = createCompanionWindows();
const openSidePanels = new Map<LifecyclePort, { windowId?: number; tabId?: number }>();
const shortcutRecorders = new Set<LifecyclePort>();

function findMatchingSidePanel(source?: SourceTab): LifecyclePort | null {
  if (openSidePanels.size === 0) return null;
  if (validBrowserId(source?.windowId)) {
    for (const [port, meta] of openSidePanels) {
      if (meta.windowId === source.windowId) return port;
    }
  }
  if (validBrowserId(source?.id)) {
    for (const [port, meta] of openSidePanels) {
      if (meta.tabId === source.id) return port;
    }
  }
  if (openSidePanels.size === 1 && !safariExtension()) {
    return openSidePanels.keys().next().value ?? null;
  }
  return null;
}

function closeOpenSidePanel(source?: SourceTab): boolean {
  const port = findMatchingSidePanel(source);
  if (!port) return false;
  openSidePanels.delete(port);
  try {
    port.postMessage({ type: "CLOSE" });
    return true;
  } catch {
    return false;
  }
}

function validBrowserId(value?: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

async function sendToTab(message: Record<string, unknown>, source?: SourceTab): Promise<unknown> {
  const tabs = getBrowserRuntime()?.tabs;
  if (!tabs?.sendMessage) return null;
  try {
    const tabId = source?.id ?? (await tabs.query({
      active: true,
      ...(validBrowserId(source?.windowId) ? { windowId: source.windowId } : { currentWindow: true }),
    }))[0]?.id;
    return validBrowserId(tabId) ? await tabs.sendMessage(tabId, message) : null;
  } catch {
    // 来源标签已关闭或未载入扩展。保留原目标。
    return null;
  }
}

async function openCompanionBrain(
  source?: SourceTab,
  captureSelection = false,
  tab?: CompanionTab,
  allowToggle = false,
): Promise<{ ok: boolean; mode: "sidepanel" | "drawer"; open?: boolean; error?: string }> {
  if (allowToggle && !tab && closeOpenSidePanel(source)) {
    return { ok: true, mode: "sidepanel", open: false };
  }
  if (safariExtension() && validBrowserId(source?.id) && findMatchingSidePanel(source)) {
    const result = await Promise.resolve(getBrowserRuntime()?.runtime?.sendMessage({
      type: "SIP_SIDE_SELECT_TAB", tabId: source.id, tab: tab ?? "ai",
    })).catch(() => null) as { handled?: boolean } | null;
    if (result?.handled) return { ok: true, mode: "sidepanel", open: true };
  }
  if (tab && validBrowserId(source?.id)) {
    pendingCompanionTabs.set(source.id, { ts: Date.now(), tab });
  }
  const chromeSidePanel = (
    globalThis as {
      chrome?: {
        sidePanel?: {
          open?: (opts: { windowId: number } | { tabId: number }) => Promise<void>;
        };
      };
    }
  ).chrome?.sidePanel;

  const target = validBrowserId(source?.id) ? { tabId: source.id }
    : validBrowserId(source?.windowId) ? { windowId: source.windowId } : null;
  if (target && typeof chromeSidePanel?.open === "function") {
    try {
      // Chrome 需要在浏览器命令或点击回调内调用。查询标签会打断这次手势。
      await chromeSidePanel.open(target);
      const runtime = getBrowserRuntime()?.runtime;
      if (tab && runtime?.sendMessage) {
        const ack = await Promise.resolve(runtime.sendMessage({
          type: "SIP_SIDE_SELECT_TAB",
          tabId: source?.id,
          tab,
        })).catch(() => null) as { handled?: boolean } | null;
        if (ack?.handled && validBrowserId(source?.id)) {
          pendingCompanionTabs.delete(source.id);
        }
      }
      if (captureSelection && runtime?.sendMessage) {
        void Promise.resolve(runtime.sendMessage({
          type: "SIP_SIDE_CAPTURE_SELECTION_IF_ANY",
          tabId: source?.id,
          url: source?.url ?? "",
        })).catch(() => {});
      }
      return { ok: true, mode: "sidepanel" };
    } catch {
      // Fall back to in-page drawer
    }
  }
  const drawer = await sendToTab(
    tab ? { type: "TOGGLE_COMPANION_DRAWER", tab } : { type: "TOGGLE_COMPANION_DRAWER" },
    source,
  ) as { ok?: boolean } | null;
  if (drawer?.ok && tab && validBrowserId(source?.id)) {
    pendingCompanionTabs.delete(source.id);
  }
  return drawer?.ok ? { ok: true, mode: "drawer" }
    : { ok: false, mode: "drawer", error: "无法打开此页的 Sip 伴读，请刷新原网页后重试" };
}

async function openCompanionAskSelection(
  source?: SourceTab,
  explicitQuote?: string,
  explicitUrl?: string,
  handoff?: QuoteHandoff,
): Promise<{ ok: boolean; mode: "sidepanel" | "drawer"; open?: boolean; error?: string }> {
  const cleanQuote = (explicitQuote ?? "").trim();
  const quoteUrl = explicitUrl || source?.url || "";
  const extra = pickQuoteHandoff(handoff);
  if (cleanQuote && validBrowserId(source?.id)) {
    pendingQuotes.set(source.id, { ts: Date.now(), url: quoteUrl, quote: cleanQuote, ...extra });
  }
  if (!cleanQuote && findMatchingSidePanel(source)) {
    const res = await sendToTab({ type: "READ_SELECTION_FOR_ASK" }, source) as {
      ok?: boolean;
      text?: string;
      url?: string;
    } | null;
    const selected = res?.text?.trim() ?? "";
    if (!selected) {
      if (closeOpenSidePanel(source)) return { ok: true, mode: "sidepanel", open: false };
    } else if (validBrowserId(source?.id)) {
      storePendingQuote(source.id, res?.url || quoteUrl, selected, extra);
      return { ok: true, mode: "sidepanel" };
    }
  }
  const chromeSidePanel = (
    globalThis as {
      chrome?: {
        sidePanel?: {
          open?: (opts: { windowId: number } | { tabId: number }) => Promise<void>;
        };
      };
    }
  ).chrome?.sidePanel;
  const runtime = getBrowserRuntime()?.runtime;
  const target = validBrowserId(source?.id) ? { tabId: source.id }
    : validBrowserId(source?.windowId) ? { windowId: source.windowId } : null;

  if (target && typeof chromeSidePanel?.open === "function") {
    try {
      await chromeSidePanel.open(target);
      if (cleanQuote && validBrowserId(source?.id)) {
        storePendingQuote(source.id, quoteUrl, cleanQuote, extra);
      } else {
        const res = await sendToTab({ type: "READ_SELECTION_FOR_ASK" }, source) as {
          ok?: boolean;
          text?: string;
          url?: string;
        } | null;
        const selected = res?.text?.trim() ?? "";
        if (selected && validBrowserId(source?.id)) {
          storePendingQuote(source.id, res?.url || quoteUrl, selected, extra);
        }
      }
      return { ok: true, mode: "sidepanel" };
    } catch {
      // Fall through to open-panel acknowledgment or in-page drawer
    }
  }

  if (cleanQuote && runtime?.sendMessage) {
    const ack = await Promise.resolve(runtime.sendMessage({
      type: "SIP_SIDE_QUOTE_SELECTION",
      tabId: source?.id,
      url: quoteUrl,
      quote: cleanQuote,
      ...extra,
    })).catch(() => null) as { handled?: boolean } | null;
    if (ack?.handled) {
      if (validBrowserId(source?.id)) pendingQuotes.delete(source.id);
      return { ok: true, mode: "sidepanel" };
    }
  }

  const drawer = await sendToTab(
    { type: "OPEN_COMPANION_ASK_SELECTION", text: cleanQuote, ...extra },
    source,
  ) as { ok?: boolean } | null;
  if (drawer?.ok && validBrowserId(source?.id)) pendingQuotes.delete(source.id);
  return drawer?.ok
    ? { ok: true, mode: "drawer" }
    : { ok: false, mode: "drawer", error: "无法打开此页的 Sip 伴读，请刷新原网页后重试" };
}

// -- 菜单、网页与弹窗都传入来源标签。只有缺少标签参数的快捷键查询一次。 --
async function clipSourceTab(source?: SourceTab): Promise<ClipResult> {
  const tabs = getBrowserRuntime()?.tabs;
  try {
    const tab = source ?? (await tabs?.query({ active: true, currentWindow: true }))?.[0];
    if (tabs && typeof tab?.id === "number") {
      const result = await tabs.sendMessage(tab.id, {
        type: "CLIP_PAGE_WITH_RECEIPT",
        sourceUrl: tab.url,
      }) as ClipResult | null;
      if (result) return result;
    }
  } catch {
    // 标签页关闭、刷新或浏览器限制注入时，不切换到别的页面重试。
  }
  return { ok: false, error: "无法读取此页，请刷新原网页后重试" };
}

function registerMenusAndCommands(): void {
  const api = getBrowserRuntime();
  if (api?.contextMenus?.removeAll && api?.contextMenus?.create) {
    api.contextMenus.removeAll(() => {
      api.contextMenus?.create({
        id: "sip-lookup",
        title: "用 Sip 查词 / 语境翻译",
        contexts: ["selection"],
      });
      api.contextMenus?.create({
        id: "sip-ask-selection",
        title: "用 Sip AI 问答选中文本",
        contexts: ["selection"],
      });
      api.contextMenus?.create({
        id: "sip-note-selection",
        title: "划线并记到 Sip 笔记",
        contexts: ["selection"],
      });
      api.contextMenus?.create({
        id: "sip-vision-image",
        title: "用 Sip 译图 / 解读图表",
        contexts: ["image"],
      });
      api.contextMenus?.create({
        id: "sip-companion",
        title: "打开 Sip 伴读大脑",
        contexts: ["page"],
      });
      api.contextMenus?.create({
        id: "sip-clip-page",
        title: "剪藏当前网页到 Sip 精读",
        contexts: ["page"],
      });
    });
    api.contextMenus.onClicked.addListener((info, tab) => {
      if (typeof tab?.id !== "number") return;
      if (info.menuItemId === "sip-lookup") {
        void api.tabs?.sendMessage(tab.id, {
          type: "OPEN_SELECTION_LOOKUP",
          text: info.selectionText ?? "",
        });
      } else if (info.menuItemId === "sip-ask-selection") {
        const pageUrl = (info as { pageUrl?: string }).pageUrl || tab.url || "";
        void openCompanionAskSelection(tab, String(info.selectionText ?? "").trim(), pageUrl);
      } else if (info.menuItemId === "sip-note-selection") {
        const quote = String(info.selectionText ?? "").trim();
        const pageUrl = (info as { pageUrl?: string }).pageUrl || tab.url || "";
        if (quote) {
          storePendingHighlight(tab.id, pageUrl, {
            quoteOrig: quote,
            color: "amber",
            sourceUrl: pageUrl,
            sourceTitle: tab.title || "",
          });
        }
        void openCompanionBrain(tab);
      } else if (info.menuItemId === "sip-vision-image") {
        const srcUrl = (info as { srcUrl?: string }).srcUrl ?? "";
        if (srcUrl) {
          void api.tabs?.sendMessage(tab.id, { type: "TRANSLATE_IMAGE", imageUrl: srcUrl });
        }
      } else if (info.menuItemId === "sip-companion") {
        void openCompanionBrain(tab);
      } else if (info.menuItemId === "sip-clip-page") {
        void clipSourceTab(tab);
      }
    });
  }

  api?.commands?.onCommand.addListener((command, tab?: SourceTab) => {
    if (shortcutRecorders.size > 0) {
      const cmdApi = api?.commands as {
        getAll?: () => Promise<Array<{ name?: string; shortcut?: string }>>;
      } | undefined;
      void Promise.resolve(cmdApi?.getAll?.())
        .then((list) => {
          const matched = Array.isArray(list) ? list.find((c) => c?.name === command) : undefined;
          return String(matched?.shortcut ?? "").trim();
        })
        .catch(() => "")
        .then((shortcut) => {
          for (const port of Array.from(shortcutRecorders)) {
            try {
              port.postMessage({ type: "COMMAND_INTERCEPTED", command, shortcut });
            } catch {
              shortcutRecorders.delete(port);
            }
          }
        });
      return;
    }
    if (command === "toggle-bilingual") {
      void sendToTab({ type: "TOGGLE_BILINGUAL", preferSelection: true }, tab);
    } else if (command === "ask-selection") {
      void openCompanionAskSelection(tab);
    } else if (command === "toggle-vocab-highlights") {
      void sendToTab({ type: "TOGGLE_VOCAB_HIGHLIGHTS" }, tab);
    } else if (command === "clip-page") {
      void clipSourceTab(tab);
    } else if (command === "open-companion") {
      void openCompanionBrain(tab, true, undefined, true);
    } else if (command === "open-spotlight") {
      void sendToTab({ type: "TOGGLE_SPOTLIGHT" }, tab);
    }
  });
}

async function handleMessage(
  msg: Record<string, unknown>,
  sender?: { tab?: SourceTab; url?: string; id?: string; frameId?: number },
): Promise<unknown> {
  const type = String(msg?.type ?? "");
  switch (type) {
    case "SIP_TTS_STATUS":
    case "SIP_CLOUD_SPEAK": {
      const api = getChromeExtApi();
      const id = api.chrome?.runtime?.id ?? api.browser?.runtime?.id;
      const page = sender?.url && new URL(sender.url);
      const content = page && /^https?:$/.test(page.protocol) && sender?.tab?.id != null && sender.frameId === 0;
      const popup = sender?.url === getExtPageUrl("popup.html");
      if (!id || sender?.id !== id || !(content || (popup && type === "SIP_TTS_STATUS"))) {
        return { ok: false, error: "请从当前网页发起朗读" };
      }
      return cloudSpeechMessage(msg);
    }
    case "SIP_LOCAL_VOICE": {
      const origin = new URL(location.href).origin;
      let allowed = false;
      if (sender?.url) {
        try {
          const su = new URL(sender.url);
          allowed = su.origin === origin && (su.pathname === "/popup.html" || su.pathname === "/options.html");
        } catch {
          allowed = false;
        }
      }
      return await localVoice(String(msg.action), msg.data, allowed);
    }
    case "SIP_REQUEST_MIC_PERMISSION":
      if (safariExtension()) return { ok: false, error: "请在当前 Safari 网页或伴读窗口允许麦克风访问" };
      return await openMicPermissionHelper();
    case "SIP_MIC_PERMISSION_RESULT": {
      const status = String(msg.status ?? "dismissed");
      micPermWindowId = null;
      micPermTabId = null;
      const openerId = micPermOpenerWindowId;
      micPermOpenerWindowId = null;
      if (status === "granted" && validBrowserId(openerId ?? undefined)) {
        try {
          await getChromeExtApi().chrome?.windows?.update?.(openerId!, { focused: true });
        } catch {
          // 忽略原窗口已关闭
        }
      }
      return { ok: true };
    }
    case "SIP_OPEN_MIC_SETTINGS":
      if (!safariExtension()) return await openChromeMicSettings();
      // Safari 的站点权限需从网站设置调整。
    case "SIP_OPEN_OPTIONS_MEDIA": {
      const url = getExtPageUrl("options.html#media");
      const createTab = getChromeExtApi().chrome?.tabs?.create ?? getChromeExtApi().browser?.tabs?.create;
      if (typeof createTab === "function") {
        await createTab({ url, active: true });
        return { ok: true };
      }
      return { ok: false, error: "无法打开扩展设置页" };
    }
    case "SIP_STATUS":
    case "SIP_RUNTIME_STATUS":
      return await getRuntimeStatus(Boolean(msg.force));
    case "SIP_AUTO_PAIR": {
      invalidateBridgeCache();
      const res = await autoPair(typeof msg.url === "string" ? msg.url : undefined);
      const rt = await getRuntimeStatus(true);
      if (rt.connected) void routedQuickPromptsGet(false).catch(() => {});
      return { ...res, ...rt };
    }
    case "SIP_APPLY_PAIR_CODE": {
      invalidateBridgeCache();
      const res = await applyPairingCode(String(msg.code ?? ""));
      const rt = await getRuntimeStatus(true);
      if (rt.connected) void routedQuickPromptsGet(false).catch(() => {});
      return { ...res, ...rt };
    }
    case "SIP_QUICK_PROMPTS_GET":
      return await routedQuickPromptsGet(Boolean(msg.force));
    case "SIP_QUICK_PROMPTS_SAVE":
      return await routedQuickPromptsSave(
        Array.isArray(msg.prompts) ? (msg.prompts as QuickPromptItem[]) : [],
      );
    case "SIP_GET_SETTINGS":
      return await loadSettings();
    case "SIP_SAVE_SETTINGS": {
      const patch = (msg.patch ?? {}) as Record<string, unknown>;
      const next = await saveSettings(patch);
const selectionEngineOnly =
        Object.keys(patch).length === 1 &&
        ("selectionTranslateEngine" in patch || "selectionEngines" in patch);
      void broadcastToTabs(
        selectionEngineOnly
          ? {
              type: "SIP_SETTINGS_UPDATED",
              ...("selectionTranslateEngine" in patch
                ? { selectionTranslateEngine: next.selectionTranslateEngine }
                : {}),
              ...("selectionEngines" in patch ? { selectionEngines: next.selectionEngines } : {}),
            }
          : { type: "SIP_SETTINGS_UPDATED", settings: next },
      );
      return { ok: true, settings: next };
    }
    case "SIP_STANDALONE_CONFIG_GET": {
      const oauthSupported = !safariExtension() && isOAuthSupportedBrowser();
      const [cfg, pending] = await Promise.all([loadStandaloneConfig(), getPendingSyncCount()]);
      return {
        ok: true,
        oauthSupported,
        presets: availableProviderPresets(oauthSupported),
        config: redactStandaloneConfig(cfg),
        pendingSync: pending,
        dictStats: getOfflineDictStats(),
      };
    }
    case "SIP_STANDALONE_CONFIG_SAVE": {
      const providerId = String(msg.providerId ?? "").trim();
      if (!providerId) {
        const cfg = await loadStandaloneConfig();
        const saved = await saveStandaloneConfig({
          ...cfg,
          activeProviderId: typeof msg.activeProviderId === "string" ? msg.activeProviderId : cfg.activeProviderId,
          activeModel: typeof msg.activeModel === "string" ? msg.activeModel : cfg.activeModel,
        });
        return { ok: true, config: redactStandaloneConfig(saved) };
      }
      const patch = (msg.patch ?? {}) as Partial<StandaloneProviderAccount>;
      const saved = await upsertStandaloneAccount(providerId, patch, Boolean(msg.makeActive));
      return { ok: true, config: redactStandaloneConfig(saved) };
    }
    case "SIP_FETCH_STANDALONE_MODELS": {
      const providerId = String(msg.providerId ?? "").trim();
      const cfg = await loadStandaloneConfig();
      const preset = getProviderPreset(providerId);
      const prev = cfg.accounts[providerId];
      const tempApiKey = typeof msg.apiKey === "string" ? msg.apiKey.trim() : undefined;
      const tempBaseUrl = typeof msg.baseUrl === "string" ? msg.baseUrl.trim() : undefined;
      const account: StandaloneProviderAccount = {
        id: providerId,
        name: prev?.name ?? preset?.name ?? providerId,
        protocol: prev?.protocol ?? preset?.protocol ?? "openai",
        baseUrl: tempBaseUrl || prev?.baseUrl || preset?.baseUrl || "",
        model: prev?.model || preset?.defaultModel || "",
        apiKey: tempApiKey !== undefined && tempApiKey ? tempApiKey : (prev?.apiKey ?? ""),
        oauth: prev?.oauth,
        enabled: true,
      };
      const result = await fetchStandaloneProviderModels(account, async (nextOAuth) => {
        await upsertStandaloneAccount(providerId, { oauth: nextOAuth }, false);
      });
      if (result.ok && result.models.length > 0 && (prev || msg.saveFetched)) {
        await upsertStandaloneAccount(providerId, { fetchedModels: result.models }, false);
      }
      return result;
    }
    case "SIP_TEST_STANDALONE_PROVIDER": {
      const providerId = String(msg.providerId ?? "").trim();
      const cfg = await loadStandaloneConfig();
      const preset = getProviderPreset(providerId);
      const prev = cfg.accounts[providerId];
      const tempApiKey = typeof msg.apiKey === "string" ? msg.apiKey.trim() : undefined;
      const tempBaseUrl = typeof msg.baseUrl === "string" ? msg.baseUrl.trim() : undefined;
      const tempModel = typeof msg.model === "string" ? msg.model.trim() : undefined;
      const account: StandaloneProviderAccount = {
        id: providerId,
        name: prev?.name ?? preset?.name ?? providerId,
        protocol: prev?.protocol ?? preset?.protocol ?? "openai",
        baseUrl: tempBaseUrl || prev?.baseUrl || preset?.baseUrl || "",
        model: tempModel || prev?.model || preset?.defaultModel || "",
        apiKey: tempApiKey !== undefined && tempApiKey ? tempApiKey : (prev?.apiKey ?? ""),
        oauth: prev?.oauth,
        enabled: true,
      };
      return await testStandaloneProvider(account, tempModel || account.model, async (nextOAuth) => {
        await upsertStandaloneAccount(providerId, { oauth: nextOAuth }, false);
      });
    }
    case "SIP_OAUTH_START": {
      const kind = String(msg.kind ?? "chatgpt") as AuthKind;
      try {
        const session = await createOAuthSession(kind);
        const result = await session.finish();
        if (result.ok) {
          if (result.oauth) {
            await upsertStandaloneAccount(kind, { oauth: result.oauth, name: result.label || getProviderPreset(kind)?.name }, true);
          } else if (result.apiKey) {
            await upsertStandaloneAccount(kind, { apiKey: result.apiKey, name: result.label || getProviderPreset(kind)?.name }, true);
          }
        }
        const cfg = await loadStandaloneConfig();
        return { ...result, config: redactStandaloneConfig(cfg) };
      } catch (err) {
        return { ok: false, kind, error: err instanceof Error ? err.message : String(err), fallbackToApiKey: true };
      }
    }
    case "SIP_OAUTH_FINISH_MANUAL":
      return submitManualCallbackUrl(String(msg.callbackUrl ?? ""));
    case "SIP_OAUTH_CANCEL":
      cancelPendingOAuth();
      return { ok: true };
    case "SIP_OAUTH_LOGOUT": {
      const providerId = String(msg.providerId ?? "").trim();
      const cfg = await loadStandaloneConfig();
      const accounts = { ...cfg.accounts };
      delete accounts[providerId];
      const activeProviderId = cfg.activeProviderId === providerId ? "" : cfg.activeProviderId;
      const saved = await saveStandaloneConfig({ ...cfg, activeProviderId, accounts });
      return { ok: true, config: redactStandaloneConfig(saved) };
    }
    case "SIP_CLOUD_ASR_CONFIG_GET": {
      const store = await loadCloudAsrStore();
      const active =
        store.profiles.find((p) => p.id === store.activeProfileId) ?? store.profiles[0];
      const redactProfile = (p: CloudAsrProfile) => ({
        ...p,
        apiKey: "",
        hasApiKey: Boolean(p.apiKey),
        apiKeyMask: p.apiKey.length >= 8 ? `${p.apiKey.slice(0, 4)}…${p.apiKey.slice(-4)}` : (p.apiKey ? "已配置" : ""),
      });
      return {
        ok: true,
        presets: CLOUD_ASR_PRESETS,
        activeProfileId: store.activeProfileId,
        profiles: store.profiles.map(redactProfile),
        profile: redactProfile(active ?? await loadCloudAsrProfile()),
      };
    }
    case "SIP_CLOUD_ASR_CONFIG_SAVE": {
      if (typeof msg.deleteId === "string" && msg.deleteId.trim()) {
        await deleteCloudAsrProfile(msg.deleteId.trim());
        return { ok: true };
      }
      const patch = (msg.patch ?? {}) as Partial<CloudAsrProfile>;
      const { profile } = await upsertCloudAsrProfile(patch, {
        keepExistingKey: Boolean(msg.keepExistingKey),
        makeActive: Boolean(msg.makeActive),
      });
      return { ok: true, id: profile.id, hasApiKey: Boolean(profile.apiKey) };
    }
    case "SIP_CLOUD_ASR_DELETE": {
      const id = String(msg.id ?? "").trim();
      if (!id) return { ok: false, error: "缺少配置编号" };
      await deleteCloudAsrProfile(id);
      return { ok: true };
    }
    case "SIP_CLOUD_ASR_TEST": {
      const patch = (msg.patch ?? {}) as Partial<CloudAsrProfile>;
      const prev = await loadCloudAsrProfile(patch.id);
      const testProfile: CloudAsrProfile = {
        ...prev,
        ...patch,
        apiKey: patch.apiKey?.trim() ? patch.apiKey.trim() : prev.apiKey,
      };
      return await testCloudAsrProfile(testProfile);
    }
    case "SIP_CLOUD_ASR_TRANSCRIBE": {
      const mediaUrl = String(msg.mediaUrl ?? "").trim();
      if (!mediaUrl || isPrivateOrSensitiveUrl(mediaUrl)) {
        return { ok: false, error: "此媒体地址无法由云端转写直接读取，请安装 Sip 桌面版使用本机模型与下载器。", suggestInstallSip: true };
      }
      const settings = await loadSettings();
      const asrDef = settings.asrDefault || "";
      const profileId = asrDef.startsWith("cloud:") ? asrDef.slice(6) : undefined;
      const profile = await loadCloudAsrProfile(profileId);
      const effective = { ...profile, useContext: settings.cloudAsrUseContext !== false && profile.useContext };
      const audioRes = await fetch(mediaUrl, { signal: AbortSignal.timeout(45_000) });
      if (!audioRes.ok) {
        return { ok: false, error: `读取音频失败（HTTP ${audioRes.status}），受保护流请安装 Sip 桌面版。`, suggestInstallSip: true };
      }
      const ab = await audioRes.arrayBuffer();
      const bytes = new Uint8Array(ab);
      const mimeType = audioRes.headers.get("content-type")?.split(";")[0] || "audio/mpeg";
      const ext = mimeType.includes("mp4") || mimeType.includes("m4a") ? "m4a" : mimeType.includes("wav") ? "wav" : "mp3";
      return await transcribeAudioChunksWithCloudAsr(
        effective,
        [{ bytes, mimeType, filename: `media.${ext}`, offsetSec: 0 }],
        {
          language: typeof msg.language === "string" ? msg.language : "auto",
          contextMeta: (msg.contextMeta as AsrContextMeta | undefined) ?? undefined,
        },
      );
    }
    case "SIP_OFFLINE_SYNC_NOW":
      invalidateBridgeCache();
      return await syncLocalStoreWithSip();
    case "SIP_OFFLINE_DICT_STATS":
      return { ok: true, ...getOfflineDictStats(), pendingSync: await getPendingSyncCount() };
    case "SIP_FETCH_IMAGE_DATA": {
      const imageUrl = String(msg.imageUrl ?? "").trim();
      if (!imageUrl || isPrivateOrSensitiveUrl(imageUrl)) {
        return { ok: false, error: "不允许抓取内网或敏感地址的图片" };
      }
      try {
        const res = await fetch(imageUrl, { redirect: "error", signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
        const ct = (res.headers.get("content-type") || "").split(";")[0]?.toLowerCase() || "";
        if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(ct)) return { ok: false, error: "非图片响应" };
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength > 8 * 1024 * 1024) return { ok: false, error: "图片超过 8MB 上限" };
        let bin = "";
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return { ok: true, dataUrl: `data:${ct};base64,${btoa(bin)}` };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    case "SIP_TRANSLATE_BATCH":
      return await routedTranslateBatch({
        texts: Array.isArray(msg.texts) ? (msg.texts as string[]) : [],
        target: typeof msg.target === "string" ? msg.target : "zh-CN",
        engine: (msg.engine as "auto" | "ai" | "google" | "microsoft" | "bilibili") ?? "auto",
        persona: (msg.persona as TranslatePersona) ?? "standard",
        glossary: Array.isArray(msg.glossary) ? (msg.glossary as GlossaryEntry[]) : [],
        title: typeof msg.title === "string" ? msg.title : "",
        force: Boolean(msg.force),
        pageUrl: typeof msg.pageUrl === "string" ? msg.pageUrl : sender?.tab?.url,
      });
    case "SIP_LOOKUP": {
      const text = String(msg.text ?? "");
      const engine = (msg.engine as "auto" | "ai" | "google" | "microsoft" | "bilibili") ?? "auto";
      const target = typeof msg.target === "string" ? msg.target : "zh-CN";
      const sentence = typeof msg.sentence === "string" ? msg.sentence : undefined;
      const force = Boolean(msg.force);
      const offlineOnly = Boolean(msg.offlineOnly);
      const translateOnly = Boolean(msg.translateOnly);
      const normText = text.trim().toLowerCase().replace(/\s+/g, " ");
      const isShort = !translateOnly && normText.length <= 48 && normText.split(" ").length <= 4;
      const sentKey = !isShort || engine === "ai"
        ? (sentence ?? "").trim().toLowerCase().replace(/\s+/g, " ").slice(0, 120)
        : "";
      const cKey = `${engine}\0${target}\0${offlineOnly ? 1 : 0}\0${translateOnly ? 1 : 0}\0${normText}\0${sentKey}`;
      if (!force) {
        const hit = bgLruGet(lookupBgCache, cKey);
        if (hit !== undefined) return hit;
        const pending = lookupInflight.get(cKey);
        if (pending) return await pending;
      }
      const p = routedLookup({
        text,
        sentence,
        passage: typeof msg.passage === "string" ? msg.passage : undefined,
        title: typeof msg.title === "string" ? msg.title : undefined,
        target,
        engine,
        offlineOnly,
        translateOnly,
        phraseCandidates: Array.isArray(msg.phraseCandidates)
          ? (msg.phraseCandidates as string[])
          : undefined,
        pageUrl: typeof msg.pageUrl === "string" ? msg.pageUrl : sender?.tab?.url,
      }).then((res) => {
        if (res?.ok) bgLruSet(lookupBgCache, cKey, res, LOOKUP_BG_CACHE_MAX, LOOKUP_BG_TTL_MS);
        return res;
      }).finally(() => lookupInflight.delete(cKey));
      lookupInflight.set(cKey, p);
      return await p;
    }
    case "SIP_ATLAS_LOOKUP": {
      const word = String(msg.word ?? "");
      const aKey = word.trim().toLowerCase();
      const hit = bgLruGet(atlasBgCache, aKey);
      if (hit !== undefined) return hit;
      const pending = atlasInflight.get(aKey);
      if (pending) return await pending;
      const p = fetchWordAtlas(word).then((res) => {
        if (res?.ok) bgLruSet(atlasBgCache, aKey, res, ATLAS_BG_CACHE_MAX, ATLAS_BG_TTL_MS);
        return res;
      }).finally(() => atlasInflight.delete(aKey));
      atlasInflight.set(aKey, p);
      return await p;
    }
    case "SIP_ATLAS_AUDIO": {
      const id = String(msg.id ?? "");
      const kind = (msg.kind as "uk" | "us" | "ex" | "ex2") ?? "us";
      const aKey = `atlas:${id}:${kind}`;
      const hit = bgLruGet(audioBgCache, aKey);
      if (hit !== undefined) return hit;
      const pending = audioInflight.get(aKey);
      if (pending) return await pending;
      const p = fetchWordAtlasAudio(id, kind).then((res) => {
        if (res?.ok && res.dataUrl) bgLruSet(audioBgCache, aKey, res, AUDIO_BG_CACHE_MAX, AUDIO_BG_TTL_MS);
        return res;
      }).finally(() => audioInflight.delete(aKey));
      audioInflight.set(aKey, p);
      return await p;
    }
    case "SIP_WORD_TIPS":
      return await fetchWordMemoryTips(
        String(msg.word ?? ""),
        typeof msg.sentence === "string" ? msg.sentence : "",
        Boolean(msg.force),
      );
    case "SIP_ANALYZE":
      return await routedAnalyze({
        sentence: String(msg.sentence ?? ""),
        context: typeof msg.context === "string" ? msg.context : undefined,
        title: typeof msg.title === "string" ? msg.title : undefined,
        force: Boolean(msg.force),
      });
    case "SIP_SCAN_DIFFICULT":
      return await scanDifficultWords(
        String(msg.text ?? ""),
        String(msg.level ?? "off"),
      );
    case "SIP_VOCAB_INDEX":
      return await getVocabIndexCached(Boolean(msg.force));
    case "SIP_VOCAB_ADD": {
      const res = await routedVocabAdd(msg as Parameters<typeof routedVocabAdd>[0]);
      vocabCache = null;
      invalidateBgWordLookup(typeof msg.word === "string" ? msg.word : undefined);
      void broadcastToTabs({ type: "SIP_VOCAB_UPDATED" });
      return res;
    }
    case "SIP_VOCAB_FAMILIARITY": {
      const res = await routedVocabFamiliarity(String(msg.id ?? ""), Number(msg.level ?? 1));
      vocabCache = null;
      invalidateBgWordLookup();
      void broadcastToTabs({ type: "SIP_VOCAB_UPDATED" });
      return res;
    }
    case "SIP_VOCAB_RATE": {
      const res = await rateVocabWord(String(msg.id ?? ""), Number(msg.grade ?? 3));
      vocabCache = null;
      invalidateBgWordLookup();
      void broadcastToTabs({ type: "SIP_VOCAB_UPDATED" });
      return res;
    }
    case "SIP_VOCAB_KNOWN": {
      const res = await routedVocabKnown(String(msg.word ?? ""));
      vocabCache = null;
      invalidateBgWordLookup(String(msg.word ?? ""));
      void broadcastToTabs({ type: "SIP_VOCAB_UPDATED" });
      return res;
    }
    case "SIP_HIGHLIGHT_ADD":
      return await routedHighlightAdd(msg as Parameters<typeof routedHighlightAdd>[0]);
    case "SIP_HIGHLIGHTS_BY_URL":
      return await routedHighlightsByUrl(String(msg.url ?? ""));
    case "SIP_HIGHLIGHT_UPDATE":
      return await routedHighlightUpdate(String(msg.id ?? ""), String(msg.note ?? ""));
    case "SIP_HIGHLIGHT_TRANSLATION":
      if (typeof msg.id !== "string" || typeof msg.previousQuoteZh !== "string" || typeof msg.quoteZh !== "string") {
        return { ok: false, error: "请重新选中原句。" };
      }
      return await routedHighlightTranslation(msg.id, msg.previousQuoteZh, msg.quoteZh);
    case "SIP_HIGHLIGHT_DELETE":
      return await routedHighlightDelete(String(msg.id ?? ""));
    case "SIP_MEDIA_TRANSCRIBE_URL":
      return await transcribeMediaUrl(
        String(msg.url ?? ""),
        msg.autoTranscribe !== false,
      );
    case "SIP_VISION_TRANSLATE":
      return await routedExplainImage({
        imageUrl: typeof msg.imageUrl === "string" ? msg.imageUrl : undefined,
        imageDataUrl: typeof msg.imageDataUrl === "string" ? msg.imageDataUrl : undefined,
        pageTitle: typeof msg.pageTitle === "string" ? msg.pageTitle : undefined,
        prompt: typeof msg.prompt === "string" ? msg.prompt : undefined,
      });
    case "SIP_KNOWLEDGE_SEARCH":
      return await searchKnowledge(
        String(msg.query ?? ""),
        Array.isArray(msg.types) ? (msg.types as string[]) : undefined,
        typeof msg.limit === "number" ? msg.limit : 16,
      );
    case "SIP_KNOWLEDGE_OPEN":
      return await openKnowledgeHitInSip({
        kind: String(msg.kind ?? ""),
        id: String(msg.id ?? ""),
        sourceKind: typeof msg.sourceKind === "string" ? msg.sourceKind : undefined,
        url: typeof msg.url === "string" ? msg.url : undefined,
        query: typeof msg.query === "string" ? msg.query : undefined,
      });
    case "SIP_EXPORT_EPUB":
      return await exportBilingualEpub({
        title: String(msg.title ?? ""),
        author: typeof msg.author === "string" ? msg.author : undefined,
        url: String(msg.url ?? ""),
        html: String(msg.html ?? ""),
        coverTheme: typeof msg.coverTheme === "string" ? msg.coverTheme : undefined,
        addToBookshelf: msg.addToBookshelf !== false,
      });
    case "SIP_AMBIENT_SEARCH":
      return await fetchAmbientConnections({
        title: String(msg.title ?? ""),
        url: typeof msg.url === "string" ? msg.url : undefined,
        text: String(msg.text ?? ""),
        limit: typeof msg.limit === "number" ? msg.limit : 8,
      });
    case "SIP_AI_CATALOG":
      return await routedFetchAiCatalog();
    case "SIP_AI_WARM":
      return await routedWarmAi({
        providerId: typeof msg.providerId === "string" ? msg.providerId : undefined,
        model: typeof msg.model === "string" ? msg.model : undefined,
      });
    case "SIP_VOCAB_SPEAK": {
      const word = String(msg.word ?? "");
      const accent = msg.accent === "uk" ? "uk" : "us";
      const sKey = `speak:${word.trim().toLowerCase()}:${accent}`;
      const hit = bgLruGet(audioBgCache, sKey);
      if (hit !== undefined) return hit;
      const pending = audioInflight.get(sKey);
      if (pending) return await pending;
      const p = speakVocabWord(word, accent).then((res) => {
        if (res?.ok && res.dataUrl) bgLruSet(audioBgCache, sKey, res, AUDIO_BG_CACHE_MAX, AUDIO_BG_TTL_MS);
        return res;
      }).finally(() => audioInflight.delete(sKey));
      audioInflight.set(sKey, p);
      return await p;
    }
    case "SIP_COMPANION_CAPTURE_HIGHLIGHT": {
      const tabId = sender?.tab?.id;
      const highlight = msg.highlight as CapturedHighlightPayload | undefined;
      if (validBrowserId(tabId) && highlight?.quoteOrig?.trim()) {
        storePendingHighlight(tabId, String(msg.url ?? sender?.tab?.url ?? ""), highlight);
      }
      return { ok: true };
    }
    case "SIP_TAKE_PENDING_HIGHLIGHT": {
      const tabId = typeof msg.tabId === "number" ? msg.tabId : sender?.tab?.id;
      if (!validBrowserId(tabId)) return { ok: true, highlight: null };
      const item = pendingHighlights.get(tabId);
      pendingHighlights.delete(tabId);
      if (!item || Date.now() - item.ts > PENDING_HL_TTL_MS) {
        return { ok: true, highlight: null };
      }
      return { ok: true, url: item.url, highlight: item.highlight };
    }
    case "SIP_ASK_SELECTION":
      return await openCompanionAskSelection(
        sender?.tab ?? {
          id: typeof msg.tabId === "number" ? msg.tabId : undefined,
          windowId: typeof msg.windowId === "number" ? msg.windowId : undefined,
          url: typeof msg.url === "string" ? msg.url : undefined,
        },
        String(msg.text ?? "").trim(),
        typeof msg.url === "string" ? msg.url : sender?.tab?.url,
        pickQuoteHandoff({
          translation: typeof msg.translation === "string" ? msg.translation : undefined,
          engineLabel: typeof msg.engineLabel === "string" ? msg.engineLabel : undefined,
          question: typeof msg.question === "string" ? msg.question : undefined,
        }),
      );
    case "SIP_TAKE_PENDING_QUOTE": {
      const tabId = typeof msg.tabId === "number" ? msg.tabId : sender?.tab?.id;
      if (!validBrowserId(tabId)) return { ok: true, quote: null };
      const item = pendingQuotes.get(tabId);
      pendingQuotes.delete(tabId);
      if (!item || Date.now() - item.ts > PENDING_QUOTE_TTL_MS) {
        return { ok: true, quote: null };
      }
      return {
        ok: true,
        url: item.url,
        quote: item.quote,
        ...(item.translation ? { translation: item.translation } : {}),
        ...(item.engineLabel ? { engineLabel: item.engineLabel } : {}),
        ...(item.question ? { question: item.question } : {}),
      };
    }
    case "SIP_AI_SUMMARIZE":
      return await routedSummarize({
        title: String(msg.title ?? ""),
        url: String(msg.url ?? ""),
        text: String(msg.text ?? ""),
        kind: typeof msg.kind === "string" ? msg.kind : "web",
        force: Boolean(msg.force),
        providerId: typeof msg.providerId === "string" ? msg.providerId : undefined,
        model: typeof msg.model === "string" ? msg.model : undefined,
        effort: typeof msg.effort === "string" ? msg.effort : undefined,
      });
    case "SIP_AI_ASK":
      return await routedAsk({
        title: String(msg.title ?? ""),
        url: String(msg.url ?? ""),
        text: String(msg.text ?? ""),
        question: String(msg.question ?? ""),
        history: Array.isArray(msg.history)
          ? (msg.history as Array<{ role: "user" | "assistant"; content: string }>)
          : undefined,
        providerId: typeof msg.providerId === "string" ? msg.providerId : undefined,
        model: typeof msg.model === "string" ? msg.model : undefined,
        effort: typeof msg.effort === "string" ? msg.effort : undefined,
        personaPrompt: typeof msg.personaPrompt === "string" ? msg.personaPrompt : undefined,
        globalPrompt: typeof msg.globalPrompt === "string" ? msg.globalPrompt : undefined,
        extraContexts: Array.isArray(msg.extraContexts)
          ? (msg.extraContexts as Array<{ label: string; quote: string }>)
          : undefined,
        images: Array.isArray(msg.images)
          ? (msg.images as Array<{ label: string; dataUrl: string }>)
          : undefined,
      });
    case "SIP_IMPORT_PDF_URL":
      return await importPdfUrl(
        String(msg.url ?? ""),
        typeof msg.title === "string" ? msg.title : undefined,
      );
    case "SIP_TAKE_PENDING_TAB": {
      const tabId = typeof msg.tabId === "number" ? msg.tabId : sender?.tab?.id;
      if (!validBrowserId(tabId)) return { ok: true, tab: null };
      const item = pendingCompanionTabs.get(tabId);
      pendingCompanionTabs.delete(tabId);
      if (!item || Date.now() - item.ts > PENDING_TAB_TTL_MS) {
        return { ok: true, tab: null };
      }
      return { ok: true, tab: item.tab };
    }
    case "SIP_OPEN_COMPANION_WINDOW": {
      const windowId = msg.windowId;
      const tabId = msg.tabId;
      if (!safariExtension() || sender?.url !== getExtPageUrl("popup.html") ||
          typeof windowId !== "number" || !validBrowserId(windowId) ||
          typeof tabId !== "number" || !validBrowserId(tabId)) {
        return { ok: false, error: "请从 Safari 的 Sip 弹窗打开伴读窗口" };
      }
      const [tab]: SourceTab[] = await getBrowserRuntime()?.tabs?.query(activeSource(windowId)) ?? [];
      if (tab?.id !== tabId || tab.windowId !== windowId) {
        return { ok: false, error: "当前标签已切换，请在原网页重试" };
      }
      if (await companionWindows.open(windowId)) return { ok: true, mode: "window" };
      return openCompanionBrain(tab, false, "ai");
    }
    case "SIP_OPEN_COMPANION":
      return await openCompanionBrain(
        sender?.tab ?? {
          id: typeof msg.tabId === "number" ? msg.tabId : undefined,
          windowId: typeof msg.windowId === "number" ? msg.windowId : undefined,
        },
        false,
        parseCompanionTab(msg.tab),
        Boolean(msg.toggle),
      );
    case "SIP_OPEN_SPOTLIGHT":
      await sendToTab({ type: "TOGGLE_SPOTLIGHT" });
      return { ok: true };
    case "SIP_CLIP_PAGE":
      return clipSourceTab(sender?.tab ?? {
        id: typeof msg.tabId === "number" ? msg.tabId : undefined,
        url: typeof msg.sourceUrl === "string" ? msg.sourceUrl : undefined,
      });
    case "SIP_CLIP_INGEST": {
      const page = msg.page as ClipDocument | undefined;
      if (!sender?.tab || !page?.url) return { ok: false, error: "未收到网页正文" };
      if (page.kind === "media") {
        const video = youtubeWatchUrl(page.url);
        if (!video || youtubeWatchUrl(sender.tab.url ?? "") !== video) return {ok:false, error:"视频已切换，请重试"};
        try {
          const saved = await transcribeMediaUrl(video, false);
          if (!saved.ok || !saved.episodeId?.trim()) return {ok:false, error:saved.error || "未收到视频保存确认"};
          return {ok:true, episodeId:saved.episodeId};
        } catch (e) {
          return {ok:false, error:e instanceof Error ? e.message : "请启动并连接 Sip 后重试"};
        }
      }
      return await routedClipIngest(page);
    }
    case "SIP_CLIP_OPEN": {
      if (!sender?.tab) {
        return { ok: false, error: "缺少剪藏编号" };
      }
      if (typeof msg.episodeId === "string" && msg.episodeId.trim()) {
        return await openKnowledgeHitInSip({
          kind: "episode",
          id: msg.episodeId.trim(),
          sourceKind: "media",
          url: typeof msg.url === "string" ? msg.url : sender.tab.url,
        });
      }
      if (typeof msg.articleId === "string" && msg.articleId.trim()) {
        return openClippedArticle(msg.articleId.trim());
      }
      return { ok: false, error: "缺少剪藏编号" };
    }
    default:
      return { ok: false, error: `Unknown message type: ${type}` };
  }
}

export default defineBackground(() => {
  registerPinGuide();
  registerMenusAndCommands();
  const chromeApi = getChromeExtApi().chrome;
  chromeApi?.windows?.onRemoved?.addListener((windowId) => {
    if (micPermWindowId === windowId) {
      micPermWindowId = null;
      micPermTabId = null;
      micPermOpenerWindowId = null;
      broadcastMicPermResult("dismissed");
    }
  });
  chromeApi?.tabs?.onRemoved?.addListener((tabId) => {
    if (micPermTabId === tabId && micPermWindowId === null) {
      micPermTabId = null;
      micPermOpenerWindowId = null;
      broadcastMicPermResult("dismissed");
    }
  });
  const api = getBrowserRuntime();
  const usesPromiseApi =
    typeof (globalThis as { browser?: { runtime?: unknown } }).browser?.runtime !== "undefined";
  api?.runtime?.onMessage.addListener((rawMsg, sender, sendResponse) => {
    const msg = (rawMsg ?? {}) as Record<string, unknown>;
    if (!msg?.type || !String(msg.type).startsWith("SIP_")) {
      return undefined;
    }
    const promise = handleMessage(msg, sender as { tab?: SourceTab }).catch((err) => ({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }));
    if (msg.type === "SIP_TRANSLATE_BATCH" || msg.type === "SIP_CLIP_INGEST") {
      void promise.then(reply => recordPinMilestone(msg.type, reply));
    }
    if (usesPromiseApi) {
      return promise;
    }
    void promise.then((res) => sendResponse(res));
    return true;
  });

  const onConnect = (api?.runtime as {
    onConnect?: {
      addListener?: (cb: (port: {
        name: string;
        postMessage: (msg: unknown) => void;
        onMessage: { addListener: (cb: (msg: unknown) => void) => void };
        onDisconnect: { addListener: (cb: () => void) => void };
      }) => void) => void;
    };
  } | undefined)?.onConnect;

  onConnect?.addListener?.((port) => {
    if (port.name === "sip-sidepanel-lifecycle") {
      openSidePanels.set(port, {});
      port.onMessage.addListener((raw) => {
        const msg = (raw ?? {}) as { type?: string; windowId?: number; tabId?: number };
        if (msg.type === "HELLO") {
          openSidePanels.set(port, {
            ...(validBrowserId(msg.windowId) ? { windowId: msg.windowId } : {}),
            ...(validBrowserId(msg.tabId) ? { tabId: msg.tabId } : {}),
          });
        }
      });
      port.onDisconnect.addListener(() => {
        openSidePanels.delete(port);
      });
      return;
    }
    if (port.name === "sip-shortcut-recorder") {
      shortcutRecorders.add(port);
      port.onDisconnect.addListener(() => {
        shortcutRecorders.delete(port);
      });
      return;
    }
    if (port.name !== "sip-ai-stream") return;
    const controllers = new Map<string, AbortController>();
    let disconnected = false;
    const post = (msg: Record<string, unknown>) => {
      if (disconnected) return;
      try {
        port.postMessage(msg);
      } catch {
        disconnected = true;
      }
    };
    port.onDisconnect.addListener(() => {
      disconnected = true;
      for (const ac of controllers.values()) ac.abort();
      controllers.clear();
    });
    port.onMessage.addListener((raw) => {
      const msg = (raw ?? {}) as Record<string, unknown>;
      const type = String(msg.type || "");
      const requestId = String(msg.requestId || "");
      if (!requestId) return;
      if (type === "STOP") {
        const ac = controllers.get(requestId);
        if (ac) {
          ac.abort();
          controllers.delete(requestId);
        }
        return;
      }
      if (type !== "START") return;
      const payload = (msg.payload ?? {}) as Parameters<typeof routedAskStream>[0];
      const ac = new AbortController();
      controllers.set(requestId, ac);
      void routedAskStream(payload, {
        signal: ac.signal,
        onMeta: (meta) => post({ type: "META", requestId, ...meta }),
        onThink: (delta) => post({ type: "THINK", requestId, delta }),
        onDelta: (delta) => post({ type: "DELTA", requestId, delta }),
      })
        .then((res) => {
          if (ac.signal.aborted) {
            post({ type: "ABORTED", requestId });
          } else if (res?.ok) {
            post({ type: "DONE", requestId, ...res });
          } else {
            post({
              type: "ERROR",
              requestId,
              error: res?.error || "问答失败",
              ...(res?.answer ? { answer: res.answer } : {}),
            });
          }
        })
        .catch((err) => {
          if (ac.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
            post({ type: "ABORTED", requestId });
          } else {
            post({
              type: "ERROR",
              requestId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        })
        .finally(() => {
          controllers.delete(requestId);
        });
    });
  });

  const storageOnChanged =
    (globalThis as {
      chrome?: { storage?: { onChanged?: { addListener: (cb: (changes: Record<string, unknown>) => void) => void } } };
      browser?: { storage?: { onChanged?: { addListener: (cb: (changes: Record<string, unknown>) => void) => void } } };
    }).chrome?.storage?.onChanged ??
    (globalThis as {
      browser?: { storage?: { onChanged?: { addListener: (cb: (changes: Record<string, unknown>) => void) => void } } };
    }).browser?.storage?.onChanged;
  storageOnChanged?.addListener((changes) => {
    if ("sip_ext_settings_v1" in changes) {
      invalidateBgWordLookup();
    }
  });
});
