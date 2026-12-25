/**
 * [INPUT]: 浏览器扩展运行时、local 存储和默认设置。
 * [OUTPUT]: 串行合并设置补丁，只按明确选项显示悬浮球。
 * [POS]: 统一处理 Chrome 与 Safari 的存储和消息接口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { DEFAULT_EXT_SETTINGS, normalizeSelectionTranslateEngine, type ExtSettings } from "./types.ts";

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
      autoBilingualDomains: Array.isArray(saved.autoBilingualDomains)
        ? saved.autoBilingualDomains
        : [],
      disabledDomains: Array.isArray(saved.disabledDomains)
        ? saved.disabledDomains
        : [],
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
