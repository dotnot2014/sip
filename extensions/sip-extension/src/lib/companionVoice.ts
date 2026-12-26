/**
 * [INPUT]: 读取伴读的原草稿、选区、浏览器麦克风权限与识别事件。
 * [OUTPUT]: 只在当前来源回填最终文字。Chrome 侧栏本机模式自动处理一次授权并在授权后无缝开始录音，提供实时电平与就近修复按钮。兼容多行 textarea 回车发送（Shift+Enter 换行）。
 * [POS]: 侧栏和抽屉默认使用本机模型。按浏览器区分授权提示。选用浏览器识别时另行确认。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { safariExtension } from "./companionWindow.ts";
import { loadSettings, sendBgMessage } from "./storage.ts";
import { localMic } from "./localMic.ts";
import {
  classifyMicError,
  isExtensionSidePanel,
  queryMicPermission,
  type MicActionKind,
  type MicPermissionState,
} from "./micPermission.ts";
import { voiceOptions } from "./voiceClient.ts";
import type { CompanionSession } from "./companionSessions.ts";

// -- Web Speech 的实现同时存在标准和前缀名称。 --
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: () => void;
  onresult: (event: { results: SpeechRecognitionResultList }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
type AskField = HTMLTextAreaElement | HTMLInputElement;
type NoticeAction = MicActionKind | "open-voice-settings" | "reopen-grant";

type RuntimeWithListeners = {
  runtime?: {
    onMessage?: {
      addListener?: (cb: (msg: unknown) => unknown) => void;
      removeListener?: (cb: (msg: unknown) => unknown) => void;
    };
  };
};

const fallback = () =>
  /Mac/i.test(navigator.platform)
    ? "也可点输入框，在「编辑」菜单中开始听写。"
    : /Win/i.test(navigator.platform)
      ? "也可点输入框，按 Win + H 语音键入。"
      : "也可点输入框，使用系统听写。";

function speechError(code: string): string {
  switch (code) {
    case "no-speech":
      return "没听清，请再说一次。";
    case "audio-capture":
      return "找不到可用的麦克风，请检查输入设备。";
    case "not-allowed":
    case "service-not-allowed":
      return "请允许麦克风和语音识别权限。Safari 还需启用 Siri。" + fallback();
    case "network":
      return "浏览器语音服务连接失败。" + fallback();
    default:
      return "此处无法使用浏览器语音识别。" + fallback();
  }
}

export const voiceControls = `
  <button type="button" class="cb-icon-btn cb-mic" data-voice="mic" data-tip="语音输入" aria-label="语音输入">
    <svg width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/>
    </svg>
  </button>
  <button type="button" class="cb-btn-sec cb-voice-act" data-voice="cancel" data-tip="取消听写 (Esc)" aria-label="取消" hidden>取消</button>
  <button type="button" class="cb-btn-pri cb-voice-act" data-voice="confirm" aria-label="开始听写" hidden>开始听写</button>
  <button type="button" class="cb-btn-pri cb-voice-act" data-voice="finish" data-tip="完成听写 (Enter)" aria-label="完成" hidden>完成</button>`;

export const voiceNotice = `
  <div class="cb-voice-note" hidden>
    <time aria-hidden="true" hidden></time>
    <span class="cb-voice-wave" aria-hidden="true" hidden><i></i><i></i><i></i><i></i><i></i></span>
    <span role="status"></span>
    <button type="button" class="cb-voice-fix" data-voice="action" hidden></button>
  </div>`;

export function createCompanionVoice(root: HTMLElement) {
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  let approved = "";
  let mode: "local" | "browser" = "local";
  let epoch = 0;
  let confirming = false;
  let awaitingPermission = false;
  let pendingSession: CompanionSession | null = null;
  let pendingModel = "";
  let current: Pick<Recognition, "start" | "stop" | "abort"> | null = null;
  let finishing = false;
  let timer: number | undefined;
  let clock: number | undefined;
  let startedAt = 0;
  let note = "";
  let noteIsError = false;
  let actionKind: NoticeAction | null = null;
  let actionLabel = "";
  let composing = false;
  let permStatus: PermissionStatus | null = null;
  let msgListener: ((msg: unknown) => void) | null = null;
  let waveBars: number[] = [];

  const isDrawer = () => root.getRootNode() !== doc;
  const navOf = () => (view.navigator?.permissions ? view.navigator : navigator);
  const active = () => confirming || awaitingPermission || !!current;
  const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-voice='${id}']`)!;
  const fieldOf = (scope: ParentNode = root) => scope.querySelector<AskField>("[name='q']");

  function runtimeOf() {
    const g = globalThis as { browser?: RuntimeWithListeners; chrome?: RuntimeWithListeners };
    return g.browser?.runtime ?? g.chrome?.runtime;
  }

  function detachPermListeners() {
    if (permStatus) {
      permStatus.onchange = null;
      permStatus = null;
    }
    if (msgListener) {
      runtimeOf()?.onMessage?.removeListener?.(msgListener);
      msgListener = null;
    }
  }

  function paintWave() {
    const wave = root.querySelector<HTMLElement>(".cb-voice-wave");
    if (!wave) return;
    const show = !!current && mode === "local" && !!startedAt && !finishing;
    wave.hidden = !show;
    if (!show) return;
    const bars = wave.querySelectorAll<HTMLElement>("i");
    bars.forEach((bar, i) => {
      const level = waveBars[i] ?? 0.22;
      bar.style.transform = `scaleY(${level.toFixed(2)})`;
    });
  }

  function tick() {
    const time = root.querySelector<HTMLTimeElement>(".cb-voice-note time");
    if (!time) return;
    time.hidden = !startedAt || finishing;
    if (!time.hidden) {
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      time.textContent = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    }
  }

  function setNotice(message: string, opts?: { error?: boolean; action?: NoticeAction; label?: string }) {
    note = message;
    noteIsError = Boolean(opts?.error);
    actionKind = opts?.action ?? null;
    actionLabel = opts?.label ?? "";
    paint();
  }

  function paint() {
    const form = root.querySelector<HTMLFormElement>("[data-form='ask']");
    if (!form || !button("mic")) return;
    const submit = form.querySelector<HTMLButtonElement>("button[type='submit']");
    if (submit) submit.hidden = active();
    const askField = fieldOf(form);
    if (askField) askField.readOnly = !!current;
    root.querySelectorAll<HTMLButtonElement>("[data-q], [data-retry-turn]").forEach((item) => {
      item.disabled = active() || Boolean(submit?.disabled);
    });
    const composer = form.classList;
    if (current && !finishing) composer.add("recording");
    else composer.remove("recording");
    button("mic").hidden = active();
    button("cancel").hidden = !active();
    button("confirm").hidden = !confirming;
    button("finish").hidden = !current;
    button("finish").disabled = finishing;
    const notice = root.querySelector<HTMLElement>(".cb-voice-note");
    if (!notice) return;
    notice.hidden = !note;
    notice.classList.toggle("err", noteIsError);
    tick();
    paintWave();
    const statusEl = notice.querySelector("[role='status']");
    if (statusEl) statusEl.textContent = note;
    const actionBtn = notice.querySelector<HTMLButtonElement>("[data-voice='action']");
    if (actionBtn) {
      actionBtn.hidden = !actionKind || !actionLabel;
      actionBtn.textContent = actionLabel;
    }
  }

  function clear(
    message = "",
    opts?: { error?: boolean; action?: NoticeAction; label?: string; keepListeners?: boolean },
  ) {
    epoch++;
    const old = current;
    current = null;
    confirming = awaitingPermission = finishing = false;
    pendingModel = "";
    waveBars = [];
    clearTimeout(timer);
    clearInterval(clock);
    startedAt = 0;
    doc.removeEventListener("visibilitychange", hidden);
    view.removeEventListener("blur", reset);
    view.removeEventListener("pagehide", reset);
    if (!opts?.keepListeners) detachPermListeners();
    note = message;
    noteIsError = Boolean(opts?.error);
    actionKind = opts?.action ?? null;
    actionLabel = opts?.label ?? "";
    paint();
    try {
      old?.abort();
    } catch {
      /* 设备已断开。 */
    }
  }

  function reset() {
    composing = false;
    pendingSession = null;
    clear();
  }
  function hidden() {
    if (doc.hidden && !awaitingPermission) reset();
  }

  function finish() {
    if (!current || finishing) return;
    finishing = true;
    clearInterval(clock);
    view.removeEventListener("blur", reset);
    waveBars = [];
    note = "正在转写…";
    noteIsError = false;
    actionKind = null;
    actionLabel = "";
    paint();
    clearTimeout(timer);
    timer = view.setTimeout(() => clear("转写超时。" + fallback()), mode === "local" ? 120_000 : 10_000);
    try {
      current.stop();
    } catch {
      clear(speechError("unavailable"), { error: true });
    }
  }

  function watchPermissionForDeniedHint(status: PermissionStatus | null) {
    if (!status) return;
    detachPermListeners();
    permStatus = status;
    status.onchange = () => {
      if (status.state === "granted" && !current && !awaitingPermission) {
        detachPermListeners();
        setNotice("麦克风权限已开启，点麦克风即可说话。");
      }
    };
  }

  function requestSidePanelPermission(session: CompanionSession, model: string) {
    const requestEpoch = ++epoch;
    awaitingPermission = true;
    confirming = false;
    pendingSession = session;
    pendingModel = model;
    view.removeEventListener("blur", reset);
    doc.removeEventListener("visibilitychange", hidden);
    view.addEventListener("pagehide", reset);
    detachPermListeners();

    const handleGranted = () => {
      if (requestEpoch !== epoch || !awaitingPermission) return;
      awaitingPermission = false;
      detachPermListeners();
      const target = fieldOf();
      if (!target?.isConnected) return;
      target.focus({ preventScroll: true });
      launchLocalCapture(session, model);
    };

    const handleResult = (status: string, message?: string) => {
      if (requestEpoch !== epoch || !awaitingPermission) return;
      if (status === "granted") {
        handleGranted();
      } else if (status === "denied") {
        clear("Chrome 已拦截 Sip 扩展的麦克风权限。", {
          error: true,
          action: "open-chrome-settings",
          label: "打开麦克风设置",
        });
      } else if (status === "os-denied") {
        clear(message || "系统未允许 Chrome 使用麦克风，请在系统隐私设置中开启后重试。", {
          error: true,
          action: "retry",
          label: "重试",
        });
      } else {
        clear("未完成麦克风授权，点击右侧可重新授权。", {
          action: "grant",
          label: "授权麦克风",
        });
      }
    };

    msgListener = (rawMsg: unknown) => {
      const msg = (rawMsg ?? {}) as { type?: string; status?: string; message?: string };
      if (msg.type === "SIP_MIC_PERMISSION_RESULT") {
        handleResult(String(msg.status ?? "dismissed"), msg.message);
      }
    };
    runtimeOf()?.onMessage?.addListener?.(msgListener);

    void queryMicPermission(navOf()).then(({ status }) => {
      if (requestEpoch !== epoch || !awaitingPermission || !status) return;
      permStatus = status;
      status.onchange = () => {
        if (status.state === "granted") handleGranted();
        else if (status.state === "denied") handleResult("denied");
      };
    });

    setNotice("请在弹出的窗口中点击「允许」开启麦克风…", {
      action: "reopen-grant",
      label: "重新打开",
    });

    void sendBgMessage<{ ok?: boolean; error?: string }>({ type: "SIP_REQUEST_MIC_PERMISSION" }).catch((e) => {
      if (requestEpoch !== epoch || !awaitingPermission) return;
      clear(e instanceof Error ? e.message : "无法打开麦克风授权窗口，请重试。", {
        error: true,
        action: "grant",
        label: "授权麦克风",
      });
    });
  }

  function showDiagnosis(err: unknown, permissionState: MicPermissionState, session: CompanionSession, model: string) {
    const diagnosis = classifyMicError(err, {
      permissionState,
      isSidePanel: isExtensionSidePanel(view),
      isDrawer: isDrawer(),
      platform: navOf()?.platform,
      safari: safariExtension(),
    });
    if (diagnosis.kind === "sidepanel-prompt-needed" && isExtensionSidePanel(view)) {
      requestSidePanelPermission(session, model);
      return;
    }
    if (diagnosis.actionKind === "open-chrome-settings") {
      clear(diagnosis.message, {
        error: true,
        action: "open-chrome-settings",
        label: diagnosis.actionLabel ?? "打开麦克风设置",
      });
      void queryMicPermission(navOf()).then(({ status }) => watchPermissionForDeniedHint(status));
      return;
    }
    clear(diagnosis.message, {
      error: true,
      action: diagnosis.actionKind,
      label: diagnosis.actionLabel,
    });
  }

  function launchLocalCapture(session: CompanionSession, preloadedModel = "") {
    const input = fieldOf();
    if (!input?.isConnected || current || doc.hidden) return;
    const before = input.value;
    const from = input.selectionStart ?? before.length;
    const to = input.selectionEnd ?? from;
    let text = "";
    const onStart = () => {
      if (mic !== current || finishing) return;
      startedAt = Date.now();
      waveBars = [0.2, 0.3, 0.24, 0.28, 0.18];
      clock = view.setInterval(tick, 1000);
      view.addEventListener("blur", reset);
      setNotice("正在听…　Enter 完成，Esc 取消");
      clearTimeout(timer);
      timer = view.setTimeout(finish, 120_000);
    };
    const onEnd = () => {
      if (mic !== current) return;
      current = null;
      clear(text ? "" : speechError("no-speech"));
      const target = fieldOf();
      if (!text || !target?.isConnected || session.draft !== before || target.value !== before) return;
      const gap = (left: string, right: string) =>
        /[a-z0-9]$/i.test(left) && /^[a-z0-9]/i.test(right) ? " " : "";
      const inserted = gap(before.slice(0, from), text) + text + gap(text, before.slice(to));
      target.setRangeText(inserted, from, to, "end");
      session.draft = target.value;
      target.dispatchEvent(new view.Event("input"));
      target.focus({ preventScroll: true });
    };
    const mic = localMic(
      onStart,
      (final) => {
        text = final;
        onEnd();
      },
      (problem) => {
        if (mic !== current) return;
        const openSettings = /模型|Sip/.test(problem);
        clear(problem, {
          error: true,
          ...(openSettings ? { action: "open-voice-settings" as const, label: "打开语音设置" } : {}),
        });
      },
      {
        skipOptionsCheck: Boolean(preloadedModel),
        preloadedModel: preloadedModel || undefined,
        onLevel: (bars) => {
          if (mic !== current || finishing) return;
          waveBars = bars;
          paintWave();
        },
        onDomError: (domErr) => {
          if (mic !== current) return;
          const errEpoch = epoch;
          void queryMicPermission(navOf()).then(({ state }) => {
            if (errEpoch !== epoch || mic !== current) return;
            showDiagnosis(domErr, state, session, preloadedModel);
          });
        },
      },
    );
    current = mic;
    doc.addEventListener("visibilitychange", hidden);
    view.addEventListener("pagehide", reset);
    setNotice("正在打开麦克风…");
    timer = view.setTimeout(() => clear("麦克风未启动，请检查权限。", { error: true, action: "retry", label: "重试" }), 30_000);
    mic.start();
  }

  async function beginLocalSidePanel(session: CompanionSession, requestEpoch: number) {
    pendingSession = session;
    setNotice("正在检查语音与权限…");
    let model = "";
    try {
      const opts = await voiceOptions("asr");
      model = opts.model;
    } catch (e) {
      if (requestEpoch !== epoch) return;
      clear(e instanceof Error ? e.message : "请先连接本机 Sip 并安装语音模型", {
        error: true,
        action: "open-voice-settings",
        label: "打开语音设置",
      });
      return;
    }
    if (requestEpoch !== epoch || !fieldOf()?.isConnected || doc.hidden) return;
    const { state, status } = await queryMicPermission(navOf());
    if (requestEpoch !== epoch || !fieldOf()?.isConnected || doc.hidden) return;
    if (state === "denied") {
      clear("Chrome 已拦截 Sip 扩展的麦克风权限。", {
        error: true,
        action: "open-chrome-settings",
        label: "打开麦克风设置",
      });
      watchPermissionForDeniedHint(status);
      return;
    }
    if (state === "prompt") {
      requestSidePanelPermission(session, model);
      return;
    }
    launchLocalCapture(session, model);
  }

  function start(session: CompanionSession) {
    if (composing || current || awaitingPermission || !root.isConnected || doc.hidden) return;
    pendingSession = session;
    const api = view as SpeechWindow;
    const Recognition = api.SpeechRecognition ?? api.webkitSpeechRecognition;
    const input = fieldOf()!;
    input.focus({ preventScroll: true });
    const local = mode === "local";
    if (
      !view.isSecureContext ||
      (local
        ? !(view.navigator?.mediaDevices?.getUserMedia ?? navigator.mediaDevices?.getUserMedia) ||
          !(view as Window & { MediaRecorder?: unknown }).MediaRecorder
        : !Recognition)
    ) {
      clear(speechError("unavailable"), { error: true });
      return;
    }

    // Chrome 侧栏本机模式无需每次重复确认，自动检测并引导一次性授权
    if (local && isExtensionSidePanel(view)) {
      const req = ++epoch;
      void beginLocalSidePanel(session, req);
      return;
    }

    if (approved !== mode) {
      confirming = true;
      setNotice(
        (local ? "用本机 Sip 听写，录音不入库。" : "浏览器可能将语音发给其识别服务。") +
          (!isDrawer() ? "文字可编辑，需手动提问。" : "只在信任此网站时允许麦克风访问。"),
      );
      button("confirm").focus();
      return;
    }
    confirming = false;

    if (local) {
      launchLocalCapture(session);
      return;
    }

    const before = input.value;
    const from = input.selectionStart ?? before.length;
    const to = input.selectionEnd ?? from;
    let text = "";
    try {
      const onStart = () => {
        if (mic !== current || finishing) return;
        startedAt = Date.now();
        clock = view.setInterval(tick, 1000);
        view.addEventListener("blur", reset);
        setNotice("正在听…　Enter 完成，Esc 取消");
        clearTimeout(timer);
        timer = view.setTimeout(finish, 120_000);
      };
      const onEnd = () => {
        if (mic !== current) return;
        current = null;
        clear(text ? "" : speechError("no-speech"));
        const target = fieldOf();
        if (!text || !target?.isConnected || session.draft !== before || target.value !== before) return;
        // 英文单词之间保留分隔。中文和标点按识别结果插入。
        const gap = (left: string, right: string) =>
          /[a-z0-9]$/i.test(left) && /^[a-z0-9]/i.test(right) ? " " : "";
        const inserted = gap(before.slice(0, from), text) + text + gap(text, before.slice(to));
        target.setRangeText(inserted, from, to, "end");
        session.draft = target.value;
        target.dispatchEvent(new view.Event("input"));
        target.focus({ preventScroll: true });
      };
      const browserMic = Recognition ? new Recognition() : null;
      if (!browserMic) {
        clear(speechError("unavailable"), { error: true });
        return;
      }
      const mic = browserMic;
      current = mic;
      browserMic.lang = navigator.language || "zh-CN";
      browserMic.continuous = true;
      browserMic.interimResults = true;
      browserMic.onstart = onStart;
      browserMic.onend = onEnd;
      browserMic.onresult = ({ results }) => {
        if (mic !== current) return;
        // results 是整轮快照。临时句会反复改写，只预览，不写入草稿。
        const parts = Array.from(results);
        text = parts
          .filter((r) => r.isFinal)
          .map((r) => r[0]?.transcript)
          .join("")
          .trim();
        const preview = Array.from(
          parts
            .map((r) => r[0]?.transcript)
            .join("")
            .trim(),
        );
        if (!finishing) {
          setNotice((preview.length > 42 ? "…" : "") + preview.slice(-42).join("") || "正在听…");
        }
      };
      browserMic.onerror = ({ error }) => {
        if (mic !== current) return;
        const msg = speechError(error);
        if ((error === "not-allowed" || error === "service-not-allowed") && isExtensionSidePanel(view)) {
          const errEpoch = epoch + 1;
          clear(msg, { error: true });
          void queryMicPermission(navOf()).then(({ state, status }) => {
            if (errEpoch !== epoch || current || awaitingPermission) return;
            if (state === "denied") {
              setNotice(msg, { error: true, action: "open-chrome-settings", label: "打开麦克风设置" });
              watchPermissionForDeniedHint(status);
            } else if (state === "prompt") {
              setNotice(msg, { error: true, action: "grant", label: "授权麦克风" });
            }
          });
          return;
        }
        clear(msg, { error: true });
      };
      doc.addEventListener("visibilitychange", hidden);
      view.addEventListener("pagehide", reset);
      setNotice("正在打开麦克风…");
      timer = view.setTimeout(() => clear("麦克风未启动，请检查权限。", { error: true }), 30_000);
      mic.start();
    } catch {
      clear(speechError("unavailable"), { error: true });
    }
  }

  function handleAction(session: CompanionSession) {
    const act = actionKind;
    if (!act) return;
    if (act === "open-chrome-settings") {
      void sendBgMessage({ type: "SIP_OPEN_MIC_SETTINGS" }).catch(() => {});
      return;
    }
    if (act === "open-voice-settings") {
      void sendBgMessage({ type: "SIP_OPEN_OPTIONS_MEDIA" }).catch(() => {});
      return;
    }
    if (act === "open-sidepanel") {
      void sendBgMessage({ type: "SIP_OPEN_COMPANION" }).catch(() => {});
      return;
    }
    if (act === "reopen-grant") {
      void sendBgMessage({ type: "SIP_REQUEST_MIC_PERMISSION" }).catch(() => {});
      return;
    }
    if (act === "grant") {
      requestSidePanelPermission(pendingSession ?? session, pendingModel);
      return;
    }
    if (act === "retry") {
      const target = pendingSession ?? session;
      clear();
      start(target);
    }
  }

  function attach(input: AskField, session: CompanionSession) {
    const form = root.querySelector<HTMLFormElement>("[data-form='ask']")!;
    composing = false;
    input.addEventListener("compositionstart", () => {
      composing = true;
    });
    input.addEventListener("compositionend", () => {
      composing = false;
    });
    input.addEventListener("input", () => {
      if (note && !awaitingPermission) clear();
    });
    button("mic").onclick = (event) => {
      if (!event.isTrusted || !input.isConnected || composing || active()) return;
      const request = ++epoch;
      void loadSettings().then((settings) => {
        if (request !== epoch || !input.isConnected) return;
        mode = settings.voiceInput === "browser" ? "browser" : "local";
        start(session);
      });
    };
    button("confirm").onclick = (event) => {
      if (!event.isTrusted || !input.isConnected || !confirming) return;
      approved = mode;
      start(session);
    };
    const actionBtn = root.querySelector<HTMLButtonElement>("[data-voice='action']");
    if (actionBtn) {
      actionBtn.onclick = (event) => {
        if (!event.isTrusted || !input.isConnected) return;
        handleAction(session);
      };
    }
    const cancel = () => {
      reset();
      input.focus({ preventScroll: true });
    };
    button("cancel").onclick = cancel;
    button("finish").onclick = finish;
    const keys = (event: KeyboardEvent) => {
      if (event.isComposing || composing || event.keyCode === 229) return;
      if (event.key === "Escape" && (active() || note)) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      } else if (event.key === "Enter" && event.target === input) {
        if (active() || event.repeat) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) finish();
        } else if (!event.shiftKey && input.tagName === "TEXTAREA") {
          event.preventDefault();
          if (typeof form.requestSubmit === "function") {
            form.requestSubmit();
          } else {
            form.dispatchEvent(new view.Event("submit", { cancelable: true }));
          }
        }
      }
    };
    form.addEventListener("keydown", keys);
    paint();
  }

  return { attach, reset, blocksSend: () => active() || composing };
}
