/**
 * [INPUT]: 原生端提供本次录音的音量和最终文字。输入框提供会话、选区和草稿。
 * [OUTPUT]: voiceInputActive 指示已有输入框占用听写。createVoiceInput 绑定听写的开始、完成、取消、重试和原生编辑。
 * [POS]: 助理、伴读和题卡共用。每次只允许一个输入框持有麦克风。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, effect, keymap, signal, untracked, type InputRef } from "nsh";
import { currentWindow } from "nsh/desktop";
import { sipApi } from "../api/client";
import { openSettingsPage, selectedEpisodeId, settingsOpen } from "../store/appStore";
import { isMediaPlaying, playerAction } from "../store/playback";
import { sipTts } from "../utils/ttsController";
import { stripHiddenPromptCharacters } from "../utils/chatInteractions";
import { openPopupCount } from "./Popup";

type Phase = "idle" | "opening" | "approve" | "recording" | "transcribing" | "review" | "error";
type Issue = "setup" | "permission" | "device" | "busy" | "empty" | "failed" | "interrupted" | "length";
type Range = { start: number; end: number };
type Engine = { kind: "local" | "cloud"; id: string; name: string };
type Take = {
  token: string;
  target: string;
  original: string;
  range: Range;
  engine?: Engine;
  startedAt?: number;
  resume?: () => void;
};

export const VOICE_LIMIT = 120;
const HOLD_MS = 450;
let sequence = 0;
// -- 听写从首次确认到转写回填都属于输入。始终由当前输入框释放。 --
const cancelOwner = signal<(() => void) | undefined>(undefined);
export const voiceInputActive = () => Boolean(cancelOwner());
let approvedService = "";

function issueFor(error: unknown): Issue {
  const message = String(error);
  if (message.includes("VOICE_UNAVAILABLE")) return "setup";
  if (message.includes("VOICE_PERMISSION")) return "permission";
  if (message.includes("VOICE_BUSY")) return "busy";
  if (message.includes("VOICE_DEVICE")) return "device";
  if (message.includes("VOICE_EXPIRED")) return "interrupted";
  return "failed";
}

// -- 只补拉丁字母和数字间的空格。保留标点、原文换行和中日文间距。 --
export function dictatedEdit(value: string, range: Range, words: string) {
  const word = /[a-zA-Z0-9]/;
  const before = value.charAt(range.start - 1);
  const after = value.charAt(range.end);
  const prefix = word.test(before) && word.test(words.charAt(0)) ? " " : "";
  const suffix = word.test(after) && word.test(words.slice(-1)) ? " " : "";
  return prefix + words + suffix;
}

function pauseAudio() {
  const playing = isMediaPlaying();
  const episode = selectedEpisodeId();
  const speaking = sipTts.state() === "playing" || sipTts.state() === "loading";
  const owner = sipTts.ownerId();
  if (playing) playerAction("toggle");
  if (speaking) sipTts.pause();
  return () => {
    if (playing && episode === selectedEpisodeId() && !isMediaPlaying()) playerAction("toggle");
    if (speaking && owner === sipTts.ownerId() && sipTts.state() === "paused") sipTts.toggle();
  };
}

export function createVoiceInput(options: {
  target: () => string;
  value: () => string;
  input: () => InputRef | null;
  maxLength?: number;
  beforeStart?: () => void;
}) {
  const phase = signal<Phase>("idle");
  const issue = signal<Issue>("failed");
  const seconds = signal(0);
  const peaks = signal<number[]>([]);
  const service = signal("");
  const hasSound = signal(false);
  const pending = signal("");
  const composing = signal(false);
  const focused = signal(false);
  const active = () => phase() !== "idle";
  const win = currentWindow();
  let take: Take | undefined;
  let selection: Range | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hold: { at: number; take?: Take; long?: boolean } | undefined;
  let ignoreClick = false;
  let disposed = false;

  const target = () => settingsOpen() ? "" : options.target();
  function current(run: Take) {
    return !disposed && take === run && run.target === target() && !!options.input();
  }

  function release(run: Take) {
    clearTimeout(timer);
    const resume = run.resume;
    run.resume = undefined;
    resume?.();
  }

  function cancel() {
    const run = take;
    take = undefined;
    if (untracked(cancelOwner) === cancel) cancelOwner.set(undefined);
    if (run) {
      if (run.engine && phase() !== "approve") void sipApi.voiceCancel(run.token).catch(() => {});
      release(run);
    }
    pending.set("");
    phase.set("idle");
  }

  function fail(run: Take, problem: Issue) {
    if (!current(run)) return;
    if (run.engine) void sipApi.voiceCancel(run.token).catch(() => {});
    release(run);
    issue.set(problem);
    phase.set("error");
  }

  function insert(run: Take, words: string, at: Range) {
    const input = options.input();
    if (!current(run) || !input || composing()) return;
    const text = dictatedEdit(options.value(), at, words);
    if (options.maxLength && options.value().length - (at.end - at.start) + text.length > options.maxLength) {
      fail(run, "length");
      return;
    }
    take = undefined;
    cancelOwner.set(undefined);
    phase.set("idle");
    pending.set("");
    input.focus();
    input.setSelection(at.start, at.end);
    input.insertText(text);
  }

  function caret(): Range {
    const size = options.value().length;
    if (!selection || selection.end > size) return { start: size, end: size };
    return selection;
  }

  async function finish() {
    const run = take;
    if (!run || phase() !== "recording") return;
    clearTimeout(timer);
    phase.set("transcribing");
    try {
      const result = await sipApi.voiceFinish(run.token);
      if (!current(run)) return;
      release(run);
      const words = stripHiddenPromptCharacters(result.text).text.trim();
      if (!words) return fail(run, "empty");
      // -- 识别时读者仍可输入。草稿变动后保留两份文字，等读者选择插入点。 --
      if (options.value() !== run.original || composing()) {
        pending.set(words);
        phase.set("review");
      } else {
        insert(run, words, run.range);
      }
    } catch (error) {
      fail(run, issueFor(error));
    }
  }

  async function sample(run: Take) {
    if (!current(run) || phase() !== "recording") return;
    try {
      const result = await sipApi.voiceLevel(run.token);
      if (!current(run) || phase() !== "recording") return;
      const elapsed = Math.max(0, Math.floor((Date.now() - run.startedAt!) / 1000));
      seconds.set(elapsed);
      if (result.complete || elapsed >= VOICE_LIMIT) return void finish();
      if (result.level > 0.003) hasSound.set(true);
      peaks.update(values => [...values.slice(-13), Math.min(1, Math.sqrt(Math.max(0, result.level)))]);
      timer = setTimeout(() => void sample(run), 100);
    } catch (error) {
      if (phase() === "recording") fail(run, issueFor(error));
    }
  }

  async function openMic(run: Take, engine: Engine) {
    phase.set("opening");
    try {
      run.resume = pauseAudio();
      await sipApi.voiceStart(run.token, engine.kind, engine.id);
      if (!current(run)) {
        void sipApi.voiceCancel(run.token).catch(() => {});
        return;
      }
      run.startedAt = Date.now();
      phase.set("recording");
      void sample(run);
    } catch (error) {
      fail(run, issueFor(error));
    }
  }

  async function start() {
    if (disposed || composing() || !target() || !options.input()) return;
    untracked(cancelOwner)?.();
    options.beforeStart?.();
    const run: Take = {
      token: "sip-" + Date.now() + "-" + ++sequence,
      original: options.value(), range: caret(), target: target(),
    };
    take = run;
    cancelOwner.set(cancel);
    seconds.set(0);
    peaks.set([]);
    hasSound.set(false);
    service.set("");
    phase.set("opening");
    options.input()?.focus();
    try {
      const { kind, name, id } = await sipApi.voiceStatus();
      if (!current(run)) return;
      if (!id || kind === "none") return fail(run, "setup");
      run.engine = { kind, id, name: name || id };
      if (kind === "cloud") {
        service.set(run.engine.name);
        if (approvedService !== id) {
          phase.set("approve");
          return;
        }
      }
      await openMic(run, run.engine);
    } catch (error) {
      fail(run, issueFor(error));
    }
  }

  function primary() {
    const run = take;
    switch (phase()) {
      case "idle": return void start();
      case "recording": return void finish();
      case "approve":
        if (!run?.engine || !current(run)) return;
        approvedService = run.engine.id;
        return void openMic(run, run.engine);
      case "review":
        if (run) insert(run, pending(), caret());
        return;
      case "error":
        if (issue() === "setup") {
          cancel();
          openSettingsPage("voice");
        } else if (issue() === "permission") {
          cancel();
          void sipApi.shadowOpenMicSettings().catch(() => {});
        } else {
          void start();
        }
    }
  }

  function pressDown() {
    ignoreClick = false;
    if (active()) return;
    void start();
    hold = { at: Date.now(), take };
  }
  function pressUp() {
    const down = hold;
    hold = undefined;
    if (!down) return;
    ignoreClick = true;
    if (down.take !== take || (!down.long && Date.now() - down.at < HOLD_MS)) return;
    if (phase() === "opening") cancel();
    else void finish();
  }
  function press() {
    if (!hold && !ignoreClick) primary();
    ignoreClick = false;
  }

  effect(() => {
    const key = target();
    if (take && key !== take.target) untracked(cancel);
  });
  effect(() => {
    if (!focused() || composing() || openPopupCount() || !target()) return;
    return keymap.bind("mod+shift+m", () => {
      if (phase() === "idle" || phase() === "recording") primary();
    }, { when: "always", forFocus: true });
  });
  effect(() => {
    if (!active() || composing()) return;
    return keymap.bind("escape", cancel, { when: "always", forFocus: true });
  });
  // -- 首次申请麦克风权限时系统面板会短暂获取焦点。打开前由原生端再核对前台。 --
  const offFocus = win?.on("focusChange", e => {
    if (!e.focused && phase() === "recording") cancel();
  });
  const offClose = win?.on("closePress", cancel);
  const offMode = win?.on("modeChange", e => { if (e.minimized) cancel(); });
  cleanup(() => {
    disposed = true;
    offFocus?.();
    offMode?.();
    offClose?.();
    cancel();
  });

  return {
    active, phase, issue, seconds, peaks, hasSound, service, pending, focused, composing,
    cancel, pressDown, pressUp, press, primary,
    longPress: () => { if (hold) hold.long = true; },
    onSelection: (range: Range) => { selection = range; },
    onEdit: () => { if (phase() === "error" || phase() === "approve") cancel(); },
    onSubmit: () => {
      if (!active()) return false;
      if (!composing()) void finish();
      return true;
    },
  };
}
