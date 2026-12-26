/**
 * [INPUT]: Vite dev server 浏览器环境与可选 localStorage 状态。
 * [OUTPUT]: 安装内存版 chrome/browser runtime 模拟层，支持连接状态切换、流式 AI、翻译、划词与高亮读写。
 * [POS]: UI Workbench（dev:ui）共用运行时桩，零侵入真实 src/entrypoints 代码。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { DEFAULT_QUICK_PROMPTS } from "../src/lib/quickPrompts.ts";
import { DEFAULT_EXT_SETTINGS } from "../src/lib/types.ts";

export type MockBridgeMode = "connected" | "disconnected" | "slow" | "error";

let mockQuickPrompts = DEFAULT_QUICK_PROMPTS.map((x) => ({ ...x }));

const STORAGE_KEY = "sip_wb_storage_v1";
const MODE_KEY = "sip_wb_bridge_mode_v1";

const SAMPLE_URL = "https://workbench.sip.local/article";
const SAMPLE_TITLE = "Tight Feedback Loops for Browser Extensions";
const SAMPLE_TEXT =
  "A clear record makes the change easier to follow. Tight feedback cycles turn browser extension development from a slow build-reload ritual into immediate creative iteration.";

function readStorage(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeStorage(data: Record<string, unknown>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore quota errors in workbench
  }
}

export function getMockBridgeMode(): MockBridgeMode {
  try {
    const raw = localStorage.getItem(MODE_KEY);
    if (raw === "disconnected" || raw === "slow" || raw === "error") return raw;
  } catch {
    // ignore
  }
  return "connected";
}

export function setMockBridgeMode(mode: MockBridgeMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent("sip-wb-mode-change", { detail: mode }));
}

const ENGINE_LABELS: Record<string, string> = {
  auto: "智能",
  ai: "AI",
  google: "谷歌",
  microsoft: "微软",
  bilibili: "B 站",
};

const TRANSLATE_PREFIX: Record<string, string> = {
  auto: "微软译",
  ai: "AI 精译",
  google: "谷歌译",
  microsoft: "微软译",
  bilibili: "B站译",
};

const highlights: Array<Record<string, unknown>> = [
  {
    id: "wb-hl-1",
    externalId: "ext-hl:wb-1",
    sourceKind: "article",
    sourceUrl: SAMPLE_URL,
    sourceTitle: SAMPLE_TITLE,
    quoteOrig: "A clear record makes the change easier to follow",
    quoteZh: "清晰的记录让变化更容易追踪。",
    note: "Workbench 预设划线",
    color: "amber",
  },
];

const listeners: Array<(msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => unknown> = [];
const storageListeners: Array<(changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void> = [];

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function handleMockMessage(raw: unknown): Promise<unknown> {
  const msg = (raw ?? {}) as Record<string, unknown>;
  const type = String(msg.type || "");
  const mode = getMockBridgeMode();

  if (mode === "slow") await wait(650);

  if (type === "SIP_GET_SETTINGS") {
    const store = readStorage();
    return {
      ...DEFAULT_EXT_SETTINGS,
      bridgeUrl: "http://127.0.0.1:41937",
      token: "wb-mock-token",
      enabled: true,
      showFloatingPill: true,
      webHighlightsEnabled: true,
      selectionActionMode: "instant",
      ...((store.sip_ext_settings_v1 as Record<string, unknown>) || {}),
    };
  }

  if (type === "SIP_SAVE_SETTINGS") {
    const store = readStorage();
    const prev = (store.sip_ext_settings_v1 as Record<string, unknown>) || {};
    const next = { ...DEFAULT_EXT_SETTINGS, ...prev, ...((msg.settings as Record<string, unknown>) || msg.patch || {}) };
    store.sip_ext_settings_v1 = next;
    writeStorage(store);
    for (const fn of storageListeners) fn({ sip_ext_settings_v1: { oldValue: prev, newValue: next } }, "local");
    return { ok: true, settings: next };
  }

  if (type === "SIP_GET_STATUS" || type === "SIP_STATUS" || type === "SIP_HANDSHAKE") {
    if (mode === "disconnected") return { connected: false, bridgeUrl: "http://127.0.0.1:41937", error: "模拟断连" };
    return {
      connected: true,
      ok: true,
      bridgeUrl: "http://127.0.0.1:41937",
      version: "0.5.5-wb",
      protocol: 4,
      capabilities: {
        highlightTranslation: true,
        offlineSync: true,
        localVoice: true,
      },
    };
  }

  if (type === "SIP_AUTO_PAIR") {
    if (mode === "disconnected") return { connected: false, ok: false, error: "未连接到模拟桌面端" };
    return { connected: true, ok: true, bridgeUrl: "http://127.0.0.1:41937", token: "wb-mock-token" };
  }

  if (mode === "error" && (type.includes("LOOKUP") || type.includes("TRANSLATE") || type.includes("AI_ASK"))) {
    return { ok: false, error: "Workbench 模拟服务异常，请重试" };
  }

  if (type === "SIP_TRANSLATE") {
    const engine = String(msg.engine || "microsoft");
    const texts = Array.isArray(msg.texts) ? msg.texts : [];
    const prefix = TRANSLATE_PREFIX[engine] || "译文";
    return {
      ok: true,
      engine: engine === "auto" ? "microsoft" : engine,
      translations: texts.map((t) => `[${prefix}] ${String(t)}`),
    };
  }

  if (type === "SIP_LOOKUP") {
    const engine = String(msg.engine || "microsoft");
    const text = String(msg.text || "");
    const resolvedEngine = engine === "auto" ? "microsoft" : engine;
    const label = ENGINE_LABELS[resolvedEngine] || resolvedEngine;
    const isSingle = text.trim().split(/\s+/).length === 1;
    return {
      ok: true,
      mode: isSingle ? "word" : "translate",
      engine: resolvedEngine,
      translation: `[${label}] ${text === "A clear record makes the change easier to follow" ? "清晰的记录让变化更易于追踪。" : text}`,
      word: isSingle
        ? {
            word: text,
            phonetic: "/ˈwɜːrkbentʃ/",
            pos: "n.",
            definition: "工作台模式示例词条释义：让界面调试进入 100ms 级热更新。",
            examples: ["Tight feedback loops multiply creative speed."],
          }
        : undefined,
    };
  }

  if (type === "SIP_HIGHLIGHT_LIST" || type === "SIP_HIGHLIGHTS_BY_URL") {
    return { ok: true, highlights: [...highlights] };
  }

  if (type === "SIP_HIGHLIGHT_ADD") {
    const item = {
      id: `wb-hl-${highlights.length + 1}`,
      color: "amber",
      ...msg,
    };
    highlights.push(item);
    return { ok: true, highlight: item };
  }

  if (type === "SIP_HIGHLIGHT_UPDATE") {
    const hit = highlights.find((h) => h.id === msg.id);
    if (hit) Object.assign(hit, msg);
    return { ok: true, highlight: hit || msg };
  }

  if (type === "SIP_HIGHLIGHT_TRANSLATION") {
    const hit = highlights.find((h) => h.id === msg.id);
    if (hit) hit.quoteZh = msg.quoteZh;
    return { ok: true, highlight: hit || msg };
  }

  if (type === "SIP_CLIP_PAGE" || type === "SIP_CLIP_INGEST") {
    if (mode === "disconnected") return { ok: false, error: "未连接 Sip" };
    return { ok: true, articleId: "wb-clip-001" };
  }

  if (type === "SIP_AI_CATALOG") {
    return {
      ok: true,
      defaultModel: "wb-mock",
      models: [
        { id: "wb-mock", label: "Workbench Instant Mock", provider: "mock" },
        { id: "wb-deep", label: "Workbench Deep Think", provider: "mock" },
      ],
    };
  }

  if (type === "SIP_AMBIENT_SEARCH") {
    return { ok: true, connections: [], hits: [] };
  }

  if (type === "SIP_AI_ASK") {
    if (mode === "disconnected") return { ok: false, error: "请先连接 Sip 桌面端" };
    const question = String(msg.question || "请总结这段内容");
    return {
      ok: true,
      answer: `围绕「${question}」：\n\n1. 先用 Vite HMR 调界面，改动后约 50ms 生效。\n2. 再用常驻 Dev Chromium 跑真 MV3，热重载约 300ms。\n3. 最后用并行 E2E 池做全量回归，默认仅失败截屏。`,
    };
  }

  if (type === "SIP_TAKE_PENDING_QUOTE" || type === "SIP_TAKE_PENDING_HIGHLIGHT") {
    return { ok: true, quote: null, highlight: null };
  }

  if (type === "SIP_STANDALONE_GET_STATUS") {
    return { ok: true, configured: false, pendingSync: 0, dictLoaded: true };
  }

  if (type === "SIP_QUICK_PROMPTS_GET") {
    if (mode === "disconnected") {
      return { ok: true, synced: false, offline: true, prompts: mockQuickPrompts };
    }
    return { ok: true, synced: true, prompts: mockQuickPrompts };
  }

  if (type === "SIP_QUICK_PROMPTS_SAVE") {
    if (Array.isArray(msg.prompts)) {
      mockQuickPrompts = msg.prompts as typeof mockQuickPrompts;
    }
    return {
      ok: true,
      synced: mode !== "disconnected",
      ...(mode === "disconnected" ? { offline: true } : {}),
      prompts: mockQuickPrompts,
    };
  }

  return { ok: true };
}

export function installMockChromeRuntime(): void {
  const g = globalThis as Record<string, unknown>;
  if (g.__sipWorkbenchRuntimeInstalled) return;
  g.__sipWorkbenchRuntimeInstalled = true;

  const mockStorageLocal = {
    get: async (keys?: string | string[] | Record<string, unknown> | null) => {
      const store = readStorage();
      if (!keys) return { ...store };
      if (typeof keys === "string") return { [keys]: store[keys] };
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) out[k] = store[k];
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, defVal] of Object.entries(keys)) {
        out[k] = k in store ? store[k] : defVal;
      }
      return out;
    },
    set: async (items: Record<string, unknown>) => {
      const store = readStorage();
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store[k], newValue: v };
        store[k] = v;
      }
      writeStorage(store);
      for (const fn of storageListeners) fn(changes, "local");
    },
    remove: async (keys: string | string[]) => {
      const store = readStorage();
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) delete store[k];
      writeStorage(store);
    },
  };

  const mockRuntime = {
    id: "sip-workbench-ext",
    getManifest: () => ({
      manifest_version: 3,
      version: "0.4.0-wb",
      name: "Sip · 细品 (Workbench)",
    }),
    getURL: (path: string) => {
      const clean = String(path || "").replace(/^\/+/, "");
      return `/${clean}`;
    },
    sendMessage: (msg: unknown) => handleMockMessage(msg),
    connect: ({ name }: { name: string }) => {
      const msgListeners: Array<(msg: unknown) => void> = [];
      const discListeners: Array<() => void> = [];
      let closed = false;
      const activeTimers = new Set<ReturnType<typeof setTimeout>>();
      const emit = (payload: Record<string, unknown>) => {
        if (closed) return;
        for (const fn of msgListeners) fn(payload);
      };
      return {
        name,
        postMessage: (raw: unknown) => {
          const msg = (raw ?? {}) as Record<string, unknown>;
          if (msg.type === "STOP") {
            for (const t of activeTimers) clearTimeout(t);
            activeTimers.clear();
            emit({ type: "ABORTED", requestId: msg.requestId });
            return;
          }
          if (msg.type !== "START") return;
          const requestId = String(msg.requestId || "");
          const payload = (msg.payload ?? {}) as Record<string, unknown>;
          const mode = getMockBridgeMode();
          if (mode === "disconnected") {
            const t = setTimeout(() => emit({ type: "ERROR", requestId, error: "请先连接 Sip 桌面端" }), 80);
            activeTimers.add(t);
            return;
          }
          if (mode === "error") {
            const t = setTimeout(() => emit({ type: "ERROR", requestId, error: "Workbench 模拟服务异常，请重试" }), 80);
            activeTimers.add(t);
            return;
          }
          const q = String(payload.question || "请总结这段内容");
          emit({ type: "META", requestId, engineLabel: "Workbench · Stream Mock", isCli: false });
          const frames: Array<{ delay: number; data: Record<string, unknown> }> = [
            { delay: 60, data: { type: "THINK", requestId, delta: "正在定位网页正文核心段落…\n" } },
            { delay: 180, data: { type: "THINK", requestId, delta: `对照「${q}」组织结构化要点。` } },
            { delay: 320, data: { type: "DELTA", requestId, delta: `### 核心总结\n\n围绕「**${q}**」：\n\n` } },
            { delay: 460, data: { type: "DELTA", requestId, delta: "1. **Vite HMR** 调样式，保存后约 50ms 生效。\n" } },
            { delay: 620, data: { type: "DELTA", requestId, delta: "2. **块级增量补丁**，流式期间绝不破坏选区和焦点。\n" } },
            { delay: 780, data: { type: "DELTA", requestId, delta: "3. **智能滚动跟随**，上滚立即脱锚并弹出回到底部胶囊。\n\n" } },
            { delay: 920, data: { type: "DELTA", requestId, delta: "```ts\nconsole.log('world-class streaming');\n```" } },
            { delay: 1020, data: { type: "DONE", requestId, ok: true, engineLabel: "Workbench · Stream Mock", isCli: false, durationMs: 1020 } },
          ];
          const scale = mode === "slow" ? 2.2 : 1;
          for (const f of frames) {
            const t = setTimeout(() => {
              activeTimers.delete(t);
              emit(f.data);
            }, Math.round(f.delay * scale));
            activeTimers.add(t);
          }
        },
        disconnect: () => {
          closed = true;
          for (const t of activeTimers) clearTimeout(t);
          activeTimers.clear();
          for (const fn of discListeners) fn();
        },
        onMessage: { addListener: (fn: (msg: unknown) => void) => msgListeners.push(fn) },
        onDisconnect: { addListener: (fn: () => void) => discListeners.push(fn) },
      };
    },
    onMessage: {
      addListener: (fn: (msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => unknown) => {
        listeners.push(fn);
      },
      removeListener: (fn: (msg: unknown, sender: unknown, sendResponse: (res?: unknown) => void) => unknown) => {
        const idx = listeners.indexOf(fn);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    },
    openOptionsPage: () => {
      window.open("/workbench/options.html", "_blank");
    },
  };

  const mockTabs = {
    query: async () => [{ id: 1, windowId: 1, active: true, url: SAMPLE_URL, title: SAMPLE_TITLE }],
    sendMessage: async (_tabId: number, msg: Record<string, unknown>) => {
      if (msg.type === "EXTRACT_PAGE_CONTEXT") {
        return { url: SAMPLE_URL, title: SAMPLE_TITLE, text: SAMPLE_TEXT };
      }
      if (msg.type === "GET_TAB_STATE") {
        return {
          host: "workbench.sip.local",
          url: SAMPLE_URL,
          title: SAMPLE_TITLE,
          bilingualActive: false,
          displayMode: "bilingual",
          vocabHighlightEnabled: true,
          vocabHitCount: 5,
          difficultHitCount: 2,
          highlightCount: highlights.length,
          pageLang: "non-zh",
          isYouTube: false,
          isAutoDomain: false,
          isDisabledDomain: false,
        };
      }
      if (msg.type === "SET_DISPLAY_MODE") {
        return { ok: true, active: msg.mode !== "off", mode: msg.mode };
      }
      if (msg.type === "LOCAL_VOICE") {
        return { ok: true };
      }
      if (msg.type === "READ_STUDY_SELECTION") {
        return { ok: true, text: "A clear record makes the change easier to follow" };
      }
      if (msg.type === "LOCATE_STUDY_QUOTE") {
        return { ok: true };
      }
      return { ok: true };
    },
    onActivated: { addListener: () => {} },
    onUpdated: { addListener: () => {} },
    create: async ({ url }: { url: string }) => {
      window.open(url, "_blank");
      return { id: 2, url };
    },
  };

  const mockCommands = {
    getAll: async () => [
      { name: "toggle-bilingual", shortcut: "⌥⇧T" },
      { name: "ask-selection", shortcut: "⌥⇧Q" },
      { name: "clip-page", shortcut: "⌥⇧S" },
      { name: "open-companion", shortcut: "⌥⇧B" },
    ],
  };

  const mockChrome = {
    runtime: mockRuntime,
    commands: mockCommands,
    storage: {
      local: mockStorageLocal,
      onChanged: {
        addListener: (fn: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void) => {
          storageListeners.push(fn);
        },
        removeListener: (fn: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void) => {
          const idx = storageListeners.indexOf(fn);
          if (idx >= 0) storageListeners.splice(idx, 1);
        },
      },
    },
    tabs: mockTabs,
  };

  g.chrome = mockChrome;
  g.browser = mockChrome;
}

export function emitMockRuntimeMessage(msg: Record<string, unknown>): void {
  for (const fn of listeners) {
    try {
      fn(msg, {}, () => {});
    } catch {
      // ignore listener errors during hot reload
    }
  }
}

export const WORKBENCH_SAMPLE = {
  url: SAMPLE_URL,
  title: SAMPLE_TITLE,
  text: SAMPLE_TEXT,
};

installMockChromeRuntime();
