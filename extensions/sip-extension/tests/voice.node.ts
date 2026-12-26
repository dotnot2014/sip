/**
 * [INPUT]: 模型偏好、转写采样协议、字幕时间轴和语音桥接。
 * [OUTPUT]: 验证分段边界、采样端序、过期偏好与回环限制。
 * [POS]: 语音纯函数和请求边界回归。不调用识别服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { pcm16, preferred, recognize, sentences, srt } from "../src/lib/voiceClient.ts";
import { localVoice } from "../src/lib/sipBridge.ts";
import { classifyMicError, isExtensionSidePanel } from "../src/lib/micPermission.ts";
import { createCompanionVoice, voiceControls, voiceNotice } from "../src/lib/companionVoice.ts";

test("保留失效的明确选择，避免静默替换模型", () => {
  const models = [
    { id: "qwen", installed: false },
    { id: "base", installed: true },
  ];
  assert.equal(preferred(models), "base");
  assert.equal(preferred(models, "qwen"), "qwen");
});
test("中英长句分段不切开代理对，不跳过末尾", () => {
  const text = "中文。hello!\n" + "😄".repeat(173) + "末尾";
  const parts = sentences(text);
  assert.equal(parts.join(""), text.replace("\n", ""));
  assert.ok(parts.every((p) => [...p].length <= 160));
});
test("有符号 16 位采样与毫秒进位", () => {
  assert.deepEqual(
    [...Buffer.from(pcm16(new Float32Array([-1, 0.5, 1])), "base64")],
    [0, 128, 0, 64, 255, 127],
  );
  assert.equal(
    srt([{ start: 59.9999, end: 3600.01, text: "字幕" }]),
    "1\n00:01:00,000 --> 01:00:00,010\n字幕\n",
  );
});
test("长文件逐段使用绝对时间。取消后不再发下一段", async () => {
  let calls = 0;
  const mock = {
    runtime: {
      sendMessage: async () => {
        calls++;
        return { ok: true, segments: [{ start: 0, end: 1, text: "句子" }] };
      },
    },
  };
  Object.assign(globalThis, { browser: mock });
  const audio = new Float32Array(31 * 16000);
  const rows = await recognize(
    audio,
    "base",
    () => true,
    () => {},
  );
  assert.equal(calls, 2);
  assert.equal(rows[1].start, 29.95);
  assert.deepEqual(
    await recognize(
      audio,
      "base",
      () => calls < 3,
      () => {},
    ),
    [],
  );
  assert.equal(calls, 3);
  Reflect.deleteProperty(globalThis, "browser");
});
test("网页不能发起下载、任意路径请求或把音频传给远端地址", async () => {
  assert.throws(() => localVoice("install", {}));
  assert.throws(() => localVoice("../other", {}));
  const local = {
    get: async (key: string) => ({ [key]: { bridgeUrl: "http://127.0.0.1.example.invalid", token: "sample" } }),
  };
  Object.assign(globalThis, { browser: { storage: { local } } });
  await assert.rejects(localVoice("recognize", {}), /仅可连接本机/);
  Reflect.deleteProperty(globalThis, "browser");
});

test("classifyMicError 准确区分侧栏授权、浏览器拦截、系统拦截、设备与策略错误", () => {
  const err = (name: string, message = "") => ({ name, message });
  assert.deepEqual(
    classifyMicError(err("NotAllowedError", "Permission dismissed"), {
      permissionState: "prompt",
      isSidePanel: true,
      isDrawer: false,
    }),
    {
      kind: "sidepanel-prompt-needed",
      message: "Chrome 侧栏无法直接弹出麦克风授权框，请在弹出的授权窗口中点击「允许」。",
      actionKind: "grant",
      actionLabel: "授权麦克风",
    },
  );
  const macOsDenied = classifyMicError(err("NotAllowedError", "Permission denied by system"), {
    permissionState: "prompt",
    isSidePanel: true,
    isDrawer: false,
    platform: "MacIntel",
  });
  assert.equal(macOsDenied.kind, "os-denied");
  assert.match(macOsDenied.message, /macOS/);

  const winGrantedDenied = classifyMicError(err("NotAllowedError", "Permission denied"), {
    permissionState: "granted",
    isSidePanel: true,
    isDrawer: false,
    platform: "Win32",
  });
  assert.equal(winGrantedDenied.kind, "os-denied");
  assert.match(winGrantedDenied.message, /Windows/);

  const browserDenied = classifyMicError(err("NotAllowedError", "Permission denied"), {
    permissionState: "denied",
    isSidePanel: true,
    isDrawer: false,
  });
  assert.equal(browserDenied.kind, "browser-denied");
  assert.equal(browserDenied.actionKind, "open-chrome-settings");
  assert.equal(browserDenied.actionLabel, "打开麦克风设置");

  assert.equal(
    classifyMicError(err("NotFoundError"), { permissionState: "granted", isSidePanel: true, isDrawer: false }).kind,
    "no-device",
  );
  assert.equal(
    classifyMicError(err("NotReadableError"), { permissionState: "granted", isSidePanel: true, isDrawer: false }).kind,
    "device-busy",
  );
  const drawerPolicy = classifyMicError(err("SecurityError"), {
    permissionState: "unknown",
    isSidePanel: false,
    isDrawer: true,
  });
  assert.equal(drawerPolicy.kind, "policy-blocked");
  assert.equal(drawerPolicy.actionKind, "open-sidepanel");

  assert.equal(
    isExtensionSidePanel({ location: { protocol: "chrome-extension:", pathname: "/sidepanel.html" } } as Window),
    true,
  );
  assert.equal(
    isExtensionSidePanel({ location: { protocol: "https:", pathname: "/sidepanel.html" } } as Window),
    false,
  );
});

function createSidePanelVoiceHarness(permState: PermissionState) {
  const { document, window } = parseHTML(
    `<!doctype html><html><body><div id="root"><form data-form="ask"><textarea name="q"></textarea>${voiceControls}<button type="submit">发送</button></form>${voiceNotice}</div></body></html>`,
  );
  Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
  Object.defineProperty(window, "location", {
    value: { protocol: "chrome-extension:", pathname: "/sidepanel.html", href: "chrome-extension://test/sidepanel.html" },
    configurable: true,
  });
  const sentMessages: Array<Record<string, unknown>> = [];
  const listeners = new Set<(msg: unknown) => void>();
  const statusObj: { state: PermissionState; onchange: (() => void) | null } = { state: permState, onchange: null };
  let getUserMediaCalls = 0;
  let recorderStopped = false;
  const mockNav = {
    platform: "MacIntel",
    language: "zh-CN",
    permissions: {
      query: async () => statusObj,
    },
    mediaDevices: {
      getUserMedia: async () => {
        getUserMediaCalls += 1;
        return { getTracks: () => [{ stop() {} }] };
      },
    },
  };
  Object.defineProperty(window, "navigator", { value: mockNav, configurable: true });
  const prevGlobals = {
    browser: (globalThis as Record<string, unknown>).browser,
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    MediaRecorder: (globalThis as Record<string, unknown>).MediaRecorder,
    OfflineAudioContext: (globalThis as Record<string, unknown>).OfflineAudioContext,
  };
  Object.defineProperty(globalThis, "navigator", { value: mockNav, configurable: true });
  const MockMediaRecorder = class {
    state = "inactive";
    mimeType = "audio/webm";
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstart: (() => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    start() {
      this.state = "recording";
      this.onstart?.();
    }
    stop() {
      if (this.state !== "recording") return;
      this.state = "inactive";
      recorderStopped = true;
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }) });
      this.onstop?.();
    }
  };
  (window as unknown as Record<string, unknown>).MediaRecorder = MockMediaRecorder;
  (globalThis as Record<string, unknown>).MediaRecorder = MockMediaRecorder;
  (globalThis as Record<string, unknown>).OfflineAudioContext = class {
    async decodeAudioData() {
      return {
        length: 1600,
        numberOfChannels: 1,
        getChannelData: () => new Float32Array(1600),
      };
    }
  };
  (globalThis as Record<string, unknown>).browser = {
    storage: { local: { get: async (k: string) => ({ [k]: { voiceInput: "local", voiceAsr: "base" } }) } },
    runtime: {
      sendMessage: async (msg: Record<string, unknown>) => {
        sentMessages.push(msg);
        if (msg.type === "SIP_LOCAL_VOICE" && msg.action === "models") {
          return {
            ok: true,
            asr: [{ id: "base", name: "Whisper", size: 100, installed: true }],
            tts: { supported: false, models: [] },
            downloads: [],
          };
        }
        if (msg.type === "SIP_LOCAL_VOICE" && msg.action === "recognize") {
          return { ok: true, segments: [{ start: 0, end: 1, text: "测试听写" }] };
        }
        return { ok: true };
      },
      onMessage: {
        addListener: (cb: (msg: unknown) => void) => listeners.add(cb),
        removeListener: (cb: (msg: unknown) => void) => listeners.delete(cb),
      },
    },
  };
  const root = document.getElementById("root")!;
  const input = root.querySelector<HTMLTextAreaElement>("textarea[name='q']")!;
  input.setRangeText = function (replacement: string, start?: number, end?: number) {
    const s = start ?? this.value.length;
    const e = end ?? s;
    this.value = this.value.slice(0, s) + replacement + this.value.slice(e);
    this.selectionStart = this.selectionEnd = s + replacement.length;
  };
  input.selectionStart = 0;
  input.selectionEnd = 0;
  const session = { draft: "", questions: [] } as unknown as Parameters<ReturnType<typeof createCompanionVoice>["attach"]>[1];
  const voice = createCompanionVoice(root);
  voice.attach(input, session);

  const click = (selector: string) => {
    const el = root.querySelector<HTMLButtonElement>(selector)!;
    const ev = new window.Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "isTrusted", { value: true });
    el.dispatchEvent(ev);
  };
  const emitMessage = (msg: unknown) => listeners.forEach((fn) => fn(msg));
  const restore = () => {
    voice.reset();
    if (prevGlobals.browser === undefined) Reflect.deleteProperty(globalThis, "browser");
    else (globalThis as Record<string, unknown>).browser = prevGlobals.browser;
    if (prevGlobals.navigator) Object.defineProperty(globalThis, "navigator", prevGlobals.navigator);
    if (prevGlobals.MediaRecorder === undefined) Reflect.deleteProperty(globalThis, "MediaRecorder");
    else (globalThis as Record<string, unknown>).MediaRecorder = prevGlobals.MediaRecorder;
    if (prevGlobals.OfflineAudioContext === undefined) Reflect.deleteProperty(globalThis, "OfflineAudioContext");
    else (globalThis as Record<string, unknown>).OfflineAudioContext = prevGlobals.OfflineAudioContext;
  };

  return {
    window,
    root,
    input,
    session,
    sentMessages,
    emitMessage,
    click,
    getUserMediaCalls: () => getUserMediaCalls,
    recorderStopped: () => recorderStopped,
    statusObj,
    restore,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

test("侧栏本机听写：prompt 时弹窗授权、blur 不取消、授权后自动开始录音并回填", async () => {
  const h = createSidePanelVoiceHarness("prompt");
  try {
    h.click("[data-voice='mic']");
    await flush();
    assert.ok(h.sentMessages.some((m) => m.type === "SIP_REQUEST_MIC_PERMISSION"));
    assert.equal(h.getUserMediaCalls(), 0);
    // 弹出授权窗口会触发 blur，不应取消等待
    h.window.dispatchEvent(new h.window.Event("blur"));
    await flush();
    assert.equal(h.root.querySelector(".cb-voice-note")!.hasAttribute("hidden"), false);

    // 授权窗口回传 granted，应自动启动录音
    h.emitMessage({ type: "SIP_MIC_PERMISSION_RESULT", status: "granted" });
    await flush();
    assert.equal(h.getUserMediaCalls(), 1);
    assert.match(h.root.querySelector(".cb-voice-note [role='status']")!.textContent || "", /正在听/);

    h.click("[data-voice='finish']");
    await flush();
    assert.equal(h.recorderStopped(), true);
    assert.equal(h.input.value, "测试听写");
    assert.equal(h.session.draft, "测试听写");
  } finally {
    h.restore();
  }
});

test("侧栏本机听写：denied 时直接显示打开麦克风设置按钮", async () => {
  const h = createSidePanelVoiceHarness("denied");
  try {
    h.click("[data-voice='mic']");
    await flush();
    const fixBtn = h.root.querySelector<HTMLButtonElement>("[data-voice='action']")!;
    assert.equal(fixBtn.hidden, false);
    assert.equal(fixBtn.textContent, "打开麦克风设置");
    h.click("[data-voice='action']");
    await flush();
    assert.ok(h.sentMessages.some((m) => m.type === "SIP_OPEN_MIC_SETTINGS"));
  } finally {
    h.restore();
  }
});

test("侧栏本机听写：granted 时一键直接开始录音，无多余确认步骤", async () => {
  const h = createSidePanelVoiceHarness("granted");
  try {
    h.click("[data-voice='mic']");
    await flush();
    assert.equal(h.sentMessages.some((m) => m.type === "SIP_REQUEST_MIC_PERMISSION"), false);
    assert.equal(h.getUserMediaCalls(), 1);
    assert.equal(h.root.querySelector<HTMLButtonElement>("[data-voice='confirm']")!.hidden, true);
    assert.match(h.root.querySelector(".cb-voice-note [role='status']")!.textContent || "", /正在听/);
  } finally {
    h.restore();
  }
});
