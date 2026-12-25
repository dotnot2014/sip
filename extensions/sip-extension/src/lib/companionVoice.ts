/**
 * [INPUT]: 读取伴读的原草稿、选区和浏览器识别事件。
 * [OUTPUT]: 只在当前来源回填最终文字。结束和取消均不提问。
 * [POS]: 侧栏和抽屉默认使用本机模型。选用浏览器识别时另行确认。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { loadSettings } from "./storage.ts";
import { localMic } from "./localMic.ts";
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
  <button type="button" class="cb-icon-btn cb-mic" data-voice="mic" title="语音输入" aria-label="语音输入">
    <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5"/>
    </svg>
  </button>
  <button type="button" class="cb-btn-sec" data-voice="cancel" title="取消听写 (Esc)" hidden>取消</button>
  <button type="button" class="cb-btn-pri" data-voice="confirm" hidden>开始听写</button>
  <button type="button" class="cb-btn-pri" data-voice="finish" title="完成听写 (Enter)" hidden>完成</button>`;

export const voiceNotice = `
  <div class="cb-voice-note" hidden>
    <time aria-hidden="true" hidden></time><span role="status"></span>
  </div>`;

export function createCompanionVoice(root: HTMLElement) {
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  let approved = "";
  let mode: "local" | "browser" = "local";
  let epoch = 0;
  let confirming = false;
  let current: Pick<Recognition, "start" | "stop" | "abort"> | null = null;
  let finishing = false;
  let timer: number | undefined;
  let clock: number | undefined;
  let startedAt = 0;
  let note = "";
  let composing = false;

  const active = () => confirming || !!current;
  const button = (id: string) => root.querySelector<HTMLButtonElement>(`[data-voice='${id}']`)!;

  function tick() {
    const time = root.querySelector<HTMLTimeElement>(".cb-voice-note time");
    if (!time) return;
    time.hidden = !startedAt || finishing;
    if (!time.hidden) {
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      time.textContent = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    }
  }

  function paint() {
    const form = root.querySelector<HTMLFormElement>("[data-form='ask']");
    if (!form || !button("mic")) return;
    const submit = form.querySelector<HTMLButtonElement>("button[type='submit']")!;
    submit.hidden = active();
    form.querySelector<HTMLInputElement>("input")!.readOnly = !!current;
    root.querySelectorAll<HTMLButtonElement>("[data-q], [data-retry-turn]").forEach((item) => {
      item.disabled = active() || submit.disabled;
    });
    button("mic").hidden = active();
    button("cancel").hidden = !active();
    button("confirm").hidden = !confirming;
    button("finish").hidden = !current;
    button("finish").disabled = finishing;
    const notice = root.querySelector<HTMLElement>(".cb-voice-note")!;
    notice.hidden = !note;
    tick();
    notice.querySelector("span")!.textContent = note;
  }

  function clear(message = "") {
    epoch++;
    const old = current;
    current = null;
    confirming = finishing = false;
    clearTimeout(timer);
    clearInterval(clock);
    startedAt = 0;
    doc.removeEventListener("visibilitychange", hidden);
    view.removeEventListener("blur", reset);
    view.removeEventListener("pagehide", reset);
    note = message;
    paint();
    try {
      old?.abort();
    } catch {
      /* 设备已断开。 */
    }
  }

  function reset() {
    composing = false;
    clear();
  }
  function hidden() {
    if (doc.hidden) reset();
  }

  function finish() {
    if (!current || finishing) return;
    finishing = true;
    clearInterval(clock);
    view.removeEventListener("blur", reset);
    note = "正在转写…";
    paint();
    clearTimeout(timer);
    timer = view.setTimeout(() => clear("转写超时。" + fallback()), mode === "local" ? 120_000 : 10_000);
    try {
      current.stop();
    } catch {
      clear(speechError("unavailable"));
    }
  }

  function start(session: CompanionSession) {
    if (composing || current || !root.isConnected || doc.hidden) return;
    const api = view as SpeechWindow;
    const Recognition = api.SpeechRecognition ?? api.webkitSpeechRecognition;
    const input = root.querySelector<HTMLInputElement>("input[name='q']")!;
    input.focus({ preventScroll: true });
    const local = mode === "local";
    if (
      !view.isSecureContext ||
      (local ? !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder : !Recognition)
    ) {
      clear(speechError("unavailable"));
      return;
    }
    if (approved !== mode) {
      confirming = true;
      note =
        (local ? "用本机 Sip 听写，录音不入库。" : "浏览器可能将语音发给其识别服务。") +
        (root.getRootNode() === doc ? "文字可编辑，需手动提问。" : "只在信任此网站时允许麦克风访问。");
      paint();
      button("confirm").focus();
      return;
    }
    confirming = false;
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
        note = "正在听…　Enter 完成，Esc 取消";
        paint();
        clearTimeout(timer);
        timer = view.setTimeout(finish, 120_000);
      };
      const onEnd = () => {
        if (mic !== current) return;
        current = null;
        clear(text ? "" : speechError("no-speech"));
        const target = root.querySelector<HTMLInputElement>("input[name='q']");
        if (!text || !target?.isConnected || session.draft !== before || target.value !== before) return;
        // 英文单词之间保留分隔。中文和标点按识别结果插入。
        const gap = (left: string, right: string) =>
          /[a-z0-9]$/i.test(left) && /^[a-z0-9]/i.test(right) ? " " : "";
        const inserted = gap(before.slice(0, from), text) + text + gap(text, before.slice(to));
        target.setRangeText(inserted, from, to, "end");
        session.draft = target.value;
        target.focus({ preventScroll: true });
      };
      const browserMic = !local && Recognition ? new Recognition() : null;
      const mic = !browserMic
        ? localMic(
            onStart,
            (final) => {
              text = final;
              onEnd();
            },
            (problem) => {
              if (mic === current) clear(problem);
            },
          )
        : browserMic;
      current = mic;
      if (browserMic) {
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
            note = (preview.length > 42 ? "…" : "") + preview.slice(-42).join("") || "正在听…";
            paint();
          }
        };
        browserMic.onerror = ({ error }) => {
          if (mic === current) clear(speechError(error));
        };
      }
      doc.addEventListener("visibilitychange", hidden);
      view.addEventListener("pagehide", reset);
      note = "正在打开麦克风…";
      paint();
      timer = view.setTimeout(() => clear("麦克风未启动，请检查权限。"), 30_000);
      mic.start();
    } catch {
      clear(speechError("unavailable"));
    }
  }

  function attach(input: HTMLInputElement, session: CompanionSession) {
    const form = root.querySelector<HTMLFormElement>("[data-form='ask']")!;
    composing = false;
    input.addEventListener("compositionstart", () => {
      composing = true;
    });
    input.addEventListener("compositionend", () => {
      composing = false;
    });
    input.addEventListener("input", () => {
      if (note) clear();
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
      } else if (event.key === "Enter" && event.target === input && (active() || event.repeat)) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) finish();
      }
    };
    form.addEventListener("keydown", keys);
    paint();
  }

  return { attach, reset, blocksSend: () => active() || composing };
}
