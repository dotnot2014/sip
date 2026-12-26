/**
 * [INPUT]: 浏览器扩展运行时、local 存储和默认设置。
 * [OUTPUT]: watchSettings 监听本地偏好更新。串行合并设置补丁，规范默认关闭的悬浮球与划词操作条。
 * [POS]: 统一处理 Chrome 与 Safari 的存储和消息接口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { normalizeCustomShortcuts } from "./shortcuts.ts";
import {
  AI_SCENARIO_IDS,
  DEFAULT_EXT_SETTINGS,
  normalizePopoverFontSize,
  normalizeSelectionActionMode,
  normalizeSelectionEngines,
  normalizeSelectionToolbarItems,
  normalizeSelectionTranslateEngine,
  normalizeVocabHighlightStyle,
  type AiScenarioId,
  type AiScenarioRoute,
  type ExtSettings,
} from "./types.ts";

function normalizeAiScenarios(raw: unknown): Partial<Record<AiScenarioId, AiScenarioRoute>> {
  if (!raw || typeof raw !== "object") return {};
  const src = raw as Record<string, unknown>;
  const out: Partial<Record<AiScenarioId, AiScenarioRoute>> = {};
  for (const id of AI_SCENARIO_IDS) {
    const entry = src[id];
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const route: AiScenarioRoute = {};
    if (typeof e.providerId === "string") route.providerId = e.providerId.trim().slice(0, 80);
    if (typeof e.model === "string") route.model = e.model.trim().slice(0, 140);
    if (typeof e.effort === "string") route.effort = e.effort.trim().slice(0, 32);
    if (route.providerId || route.model || route.effort) out[id] = route;
  }
  return out;
}

const STORAGE_KEY = "sip_ext_settings_v1";

type BrowserStorageArea = {
  get: (keys: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

function getStorageArea(): BrowserStorageArea | null {
  const g = globalThis as {
    browser?: { storage?: { local?: BrowserStorageArea } };
    chrome?: { storage?: { local?: BrowserStorageArea } };
  };
  return g.browser?.storage?.local ?? g.chrome?.storage?.local ?? null;
}

export function watchSettings(accept: (settings: Partial<ExtSettings>) => void): () => void {
  type Changes = Record<string, {newValue?: ExtSettings}>;
  const listener = (changes: Changes, area: string) => {
    if (area === "local" && changes[STORAGE_KEY]) accept(changes[STORAGE_KEY].newValue ?? {});
  };
  type Api = {storage?: {onChanged?: {
    addListener: (fn: typeof listener) => void;
    removeListener: (fn: typeof listener) => void;
  }}};
  const g = globalThis as {browser?: Api; chrome?: Api};
  const event = g.browser?.storage?.onChanged ?? g.chrome?.storage?.onChanged;
  event?.addListener(listener);
  return () => event?.removeListener(listener);
}

export async function loadSettings(): Promise<ExtSettings> {
  const area = getStorageArea();
  if (!area) return { ...DEFAULT_EXT_SETTINGS };
  try {
    const raw = await area.get(STORAGE_KEY);
    const saved = raw?.[STORAGE_KEY] as Partial<ExtSettings> | undefined;
    if (!saved || typeof saved !== "object") return { ...DEFAULT_EXT_SETTINGS };
    return {
      ...DEFAULT_EXT_SETTINGS,
      ...saved,
      // 旧版保存任意偏好都会写入 floatingPillEnabled，无法据此判断用户是否主动开启。
      showFloatingPill: saved.showFloatingPill === true,
      hiddenPillDomains: Array.isArray(saved.hiddenPillDomains)
        ? saved.hiddenPillDomains.filter((entry) => typeof entry === "string")
        : [],
      selectionTranslateEngine: normalizeSelectionTranslateEngine(saved.selectionTranslateEngine),
      selectionEngines: normalizeSelectionEngines(saved.selectionEngines),
      selectionActionMode: normalizeSelectionActionMode(saved.selectionActionMode),
      selectionToolbarItems: normalizeSelectionToolbarItems(saved.selectionToolbarItems),
      vocabHighlightStyle: normalizeVocabHighlightStyle(saved.vocabHighlightStyle),
      popoverFontSize: normalizePopoverFontSize(saved.popoverFontSize),
      autoBilingualDomains: Array.isArray(saved.autoBilingualDomains)
        ? saved.autoBilingualDomains
        : [],
      disabledDomains: Array.isArray(saved.disabledDomains)
        ? saved.disabledDomains
        : [],
      standaloneOnlineTranslateConsent: saved.standaloneOnlineTranslateConsent === true,
      cloudAsrUseContext: saved.cloudAsrUseContext !== false,
      flashcardAutoSpeak: saved.flashcardAutoSpeak !== false,
      aiScenarios: normalizeAiScenarios(saved.aiScenarios),
      asrDefault:
        typeof saved.asrDefault === "string" && saved.asrDefault.trim()
          ? saved.asrDefault.trim()
          : "local:auto",
      tripleKeyEnabled: saved.tripleKeyEnabled === true,
      tripleKeyMap:
        saved.tripleKeyMap && typeof saved.tripleKeyMap === "object"
          ? saved.tripleKeyMap
          : { ...DEFAULT_EXT_SETTINGS.tripleKeyMap },
      tripleKeyDisabledDomains: Array.isArray(saved.tripleKeyDisabledDomains)
        ? saved.tripleKeyDisabledDomains.filter((entry) => typeof entry === "string")
        : [],
      customShortcuts: normalizeCustomShortcuts(saved.customShortcuts),
    };
  } catch {
    return { ...DEFAULT_EXT_SETTINGS };
  }
}

let settingsWrite = Promise.resolve();

export function saveSettings(patch: Partial<ExtSettings>): Promise<ExtSettings> {
  const write = settingsWrite.then(async () => {
    const current = await loadSettings();
    const next: ExtSettings = { ...current, ...patch };
    next.selectionTranslateEngine = normalizeSelectionTranslateEngine(next.selectionTranslateEngine);
    next.selectionEngines = normalizeSelectionEngines(next.selectionEngines);
    next.selectionActionMode = normalizeSelectionActionMode(next.selectionActionMode);
    next.selectionToolbarItems = normalizeSelectionToolbarItems(next.selectionToolbarItems);
    next.vocabHighlightStyle = normalizeVocabHighlightStyle(next.vocabHighlightStyle);
    next.popoverFontSize = normalizePopoverFontSize(next.popoverFontSize);
    next.aiScenarios = normalizeAiScenarios(next.aiScenarios);
    next.customShortcuts = normalizeCustomShortcuts(next.customShortcuts);
    const area = getStorageArea();
    if (!area) throw new Error("浏览器设置存储不可用");
    await area.set({ [STORAGE_KEY]: next });
    return next;
  });
  settingsWrite = write.then(() => {}, () => {});
  return write;
}

export function getBrowserRuntime() {
  const g = globalThis as {
    browser?: typeof globalThis & {
      runtime?: {
        sendMessage: (msg: unknown) => Promise<unknown>;
        onMessage: { addListener: (cb: (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown) => void };
      };
      tabs?: {
        query: (q: unknown) => Promise<Array<{ id?: number; url?: string; title?: string }>>;
        sendMessage: (tabId: number, msg: unknown) => Promise<unknown>;
      };
      contextMenus?: {
        removeAll: (cb?: () => void) => void;
        create: (opts: unknown) => void;
        onClicked: { addListener: (cb: (info: { menuItemId: string | number; selectionText?: string }, tab?: { id?: number; url?: string; title?: string }) => void) => void };
      };
      commands?: {
        onCommand: { addListener: (cb: (command: string) => void) => void };
      };
      storage?: {
        onChanged?: { addListener: (cb: (changes: Record<string, { newValue?: unknown }>, area: string) => void) => void };
      };
    };
    chrome?: {
      runtime?: {
        sendMessage: (msg: unknown, cb?: (r: unknown) => void) => Promise<unknown> | void;
        onMessage: { addListener: (cb: (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown) => void };
      };
      tabs?: {
        query: (q: unknown) => Promise<Array<{ id?: number; url?: string; title?: string }>>;
        sendMessage: (tabId: number, msg: unknown) => Promise<unknown>;
      };
      contextMenus?: {
        removeAll: (cb?: () => void) => void;
        create: (opts: unknown) => void;
        onClicked: { addListener: (cb: (info: { menuItemId: string | number; selectionText?: string }, tab?: { id?: number; url?: string; title?: string }) => void) => void };
      };
      commands?: {
        onCommand: { addListener: (cb: (command: string) => void) => void };
      };
      storage?: {
        onChanged?: { addListener: (cb: (changes: Record<string, { newValue?: unknown }>, area: string) => void) => void };
      };
    };
  };
  return g.browser ?? g.chrome;
}

export interface BgStreamPort {
  postMessage(msg: unknown): void;
  disconnect(): void;
  onMessage: { addListener(cb: (msg: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
}

export function connectBgPort(name: string): BgStreamPort | null {
  const g = globalThis as {
    browser?: { runtime?: { connect?: (info: { name: string }) => BgStreamPort } };
    chrome?: { runtime?: { connect?: (info: { name: string }) => BgStreamPort } };
  };
  const connect = g.browser?.runtime?.connect ?? g.chrome?.runtime?.connect;
  if (typeof connect !== "function") return null;
  try {
    return connect.call(g.browser?.runtime ?? g.chrome?.runtime, { name });
  } catch {
    return null;
  }
}

export async function sendBgMessage<T = Record<string, unknown>>(payload: Record<string, unknown>): Promise<T> {
  const g = globalThis as {
    browser?: { runtime?: { sendMessage: (msg: unknown) => Promise<unknown> } };
    chrome?: {
      runtime?: {
        sendMessage: (msg: unknown, cb?: (r: unknown) => void) => Promise<unknown> | void;
        lastError?: { message?: string };
      };
    };
  };
  if (g.browser?.runtime?.sendMessage) {
    const res = await g.browser.runtime.sendMessage(payload);
    if (!res || typeof res !== "object") {
      throw new Error("未收到后台响应，请刷新页面或重启浏览器扩展");
    }
    return res as T;
  }
  const sendFn = g.chrome?.runtime?.sendMessage;
  if (!sendFn) {
    throw new Error("Extension runtime unavailable");
  }
  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    try {
      const maybePromise = sendFn(payload, (res: unknown) => {
        if (settled) return;
        settled = true;
        const err = g.chrome?.runtime?.lastError?.message;
        if (err) {
          reject(new Error(err));
        } else {
          resolve(res as T);
        }
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === "function") {
        (maybePromise as Promise<unknown>).then(
          (res) => {
            if (settled) return;
            settled = true;
            resolve(res as T);
          },
          (err) => {
            if (settled) return;
            settled = true;
            reject(err);
          },
        );
      }
    } catch (e) {
      if (!settled) {
        settled = true;
        reject(e);
      }
    }
  });
}
