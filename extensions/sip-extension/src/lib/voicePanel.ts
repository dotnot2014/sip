/**
 * [INPUT]: 当前网页、选文或用户选取的文件。voiceClient 提供语音请求。
 * [OUTPUT]: 展示进度，控制播放与取消，导出字幕。页面切换后拒收旧结果。
 * [POS]: 用封闭影子树隔离网页控件。本地文件只在扩展页读取。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  decode,
  recognize,
  sentences,
  srt,
  ticket,
  voice,
  voiceOptions,
  type JobReply,
} from "./voiceClient.ts";
import { extractReadingContext } from "./bilingualExporter.ts";
import type { CaptionCue } from "./types.ts";

function panel(title: string, full = false) {
  const host = document.createElement("aside");
  host.className = "sip-ext-root";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>
    :host{all:initial;color-scheme:light dark}
    section{--paper:#fffdf9;--ink:#28231e;--mute:#72675b;--soft:#f5efe6;--line:#e6ddd1;--accent:#c44d0a;
      box-sizing:border-box;position:fixed;z-index:2147483647;right:18px;bottom:18px;width:min(362px,calc(100vw - 36px));max-height:80vh;overflow:auto;
      color:var(--ink);background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:16px;box-shadow:0 10px 45px #20120526;
      font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;text-align:left}
    section.full{position:relative;inset:auto;margin:7vh auto;width:min(720px,95vw);padding:24px;max-height:none}
    header,footer{display:flex;gap:8px;align-items:center;flex-wrap:wrap}strong{font-size:16px;margin-right:auto}
    p{margin:8px 0;color:var(--mute);overflow-wrap:anywhere}
    button,input{font:inherit;cursor:pointer;color:var(--ink);max-width:100%}
    button{border:0;border-radius:8px;background:var(--soft);padding:6px 12px}
    button:hover{color:var(--accent)}button:disabled{opacity:.55}
    button.primary{background:var(--ink);color:var(--paper)}header button{padding:2px 9px;font-size:18px}
    progress{width:100%;height:6px;accent-color:var(--accent);margin:0 0 12px}
    article{max-height:35vh;overflow:auto;margin:12px 0;white-space:pre-wrap;overflow-wrap:anywhere}
    .full article{max-height:55vh;font-size:16px}
    article:empty{display:none}article button{display:block;text-align:left;background:transparent;padding:7px 0;width:100%;border-radius:0;border-bottom:1px solid var(--line)}
    @media(prefers-color-scheme:dark){section{--paper:#25221e;--ink:#fff6eb;--mute:#c6baaa;--line:#484038;--soft:#39322b;--accent:#ffa362}}
  </style><section><header><strong></strong></header><p role="status"></p><progress max="1"></progress><article></article><footer></footer></section>`;
  const section = root.querySelector("section")!;
  section.classList.toggle("full", full);
  root.querySelector("strong")!.textContent = title;
  const note = root.querySelector("p")!;
  const meter = root.querySelector("progress")!;
  const body = root.querySelector("article")!;
  const actions = root.querySelector("footer")!;
  const url = location.href;
  let dispose = () => {};
  let timer = 0;
  const active = () => host.isConnected && location.href === url;
  const close = () => {
    host.remove();
    window.removeEventListener("pagehide", close);
    clearInterval(timer);
    dispose();
  };
  function button(text: string, action: () => void, primary = false) {
    const btn = document.createElement("button");
    btn.textContent = text;
    btn.classList.toggle("primary", primary);
    btn.onclick = (event) => {
      if (event.isTrusted) action();
    };
    actions.append(btn);
    return btn;
  }
  if (!full) {
    const exit = button("×", close);
    exit.ariaLabel = "关闭并停止";
    root.querySelector("header")!.append(exit);
    timer = window.setInterval(() => {
      if (!active()) close();
    }, 500);
  }
  window.addEventListener("pagehide", close);
  document.body.append(host);
  function problem(e: unknown, retry: () => void) {
    if (!active()) return;
    note.textContent = e instanceof Error ? e.message : "操作失败，请检查本机 Sip";
    meter.hidden = true;
    actions.replaceChildren();
    button("重试", retry, true);
  }
  function result(rows: CaptionCue[], name: string, video?: HTMLMediaElement | null) {
    meter.value = 1;
    note.textContent = "已生成 " + rows.length + " 条字幕";
    actions.replaceChildren();
    body.replaceChildren();
    for (const row of rows) {
      const line = document.createElement(video ? "button" : "div");
      line.textContent =
        Math.floor(row.start / 60) +
        ":" +
        String(Math.floor(row.start % 60)).padStart(2, "0") +
        "　" +
        row.text;
      if (video)
        line.onclick = () => {
          video.currentTime = row.start;
        };
      body.append(line);
    }
    button(
      "保存 SRT",
      () => {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([srt(rows)], { type: "text/plain;charset=utf-8" }));
        link.download = name + ".srt";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 5000);
      },
      true,
    );
    button(
      "复制文字",
      () =>
        void navigator.clipboard.writeText(rows.map((c) => c.text).join("\n")).then(
          () => {
            note.textContent = "文字已复制";
          },
          () => {
            note.textContent = "请选中文字后复制";
          },
        ),
    );
  }
  return {
    active,
    close,
    button,
    note,
    meter,
    body,
    actions,
    problem,
    result,
    cleanup(fn: () => void) {
      dispose = fn;
    },
  };
}

let reader: ReturnType<typeof panel> | undefined;
export function readLocal(kind: string, selected?: string) {
  reader?.close();
  const ui = (reader = panel(kind === "both" ? "双语朗读" : kind === "selection" ? "朗读选文" : "朗读正文"));
  const text =
    selected ??
    (kind === "selection"
      ? (window.getSelection()?.toString() ?? "")
      : extractReadingContext(Infinity, kind === "both"));
  const lines = sentences(text);
  if (
    !lines.length ||
    (kind === "both" && !document.querySelector(".sip-ext-tr:not([data-sip-loading],[data-sip-error])"))
  ) {
    ui.note.textContent = kind === "both" ? "请先打开网页双语翻译，等待译文出现。" : "请先选择需要朗读的文字。";
    ui.meter.hidden = true;
    return;
  }
  const player = new Audio();
  let src = "";
  let pos = 0;
  let paused = false;
  let ready = false;
  function release() {
    player.pause();
    if (src) URL.revokeObjectURL(src);
    src = "";
  }
  ui.cleanup(release);
  ui.note.textContent = "正在准备本机朗读…";
  const retry = () => readLocal(kind, text);
  const failed = (e: unknown) => {
    release();
    ui.problem(e, retry);
  };
  const play = () =>
    void player.play().catch((e) => {
      if (!ui.active() || paused) return;
      if (e.name === "NotAllowedError") {
        paused = true;
        toggle.textContent = "开始播放";
        ui.note.textContent = "浏览器需要点击后播放";
      } else failed(new Error("此页无法播放本机语音"));
    });
  const toggle = ui.button(
    "暂停",
    () => {
      paused = !paused;
      toggle.textContent = paused ? "继续" : "暂停";
      if (paused) player.pause();
      else if (ready) play();
    },
    true,
  );
  ui.button("停止", ui.close);
  void (async () => {
    const options = await voiceOptions("tts");
    async function next() {
      if (!ui.active()) return;
      ready = false;
      release();
      ui.meter.value = pos / lines.length;
      if (pos === lines.length) {
        ui.note.textContent = "朗读完成";
        ui.actions.replaceChildren();
        ui.button("再听一次", retry, true);
        return;
      }
      ui.body.textContent = lines[pos];
      ui.note.textContent =
        pos +
        1 +
        " / " +
        lines.length +
        "　" +
        (options.model === "melo" ? "MeloTTS" : "Kokoro") +
        " · " +
        options.rate +
        " ×";
      const { wav } = await voice<{ wav: string }>("speak", { ...options, text: lines[pos] });
      if (!ui.active()) return;
      const bytes = Uint8Array.from(atob(wav), (c) => c.charCodeAt(0));
      src = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      player.src = src;
      ready = true;
      if (!paused) play();
    }
    player.onended = () => {
      pos++;
      void next().catch(failed);
    };
    await next();
  })().catch(failed);
}

let media: ReturnType<typeof panel> | undefined;
export function transcribePage(apply: (rows: CaptionCue[]) => void, replace = false) {
  if (media?.active()) return;
  const ui = (media = panel("视频转字幕"));
  const url = location.href;
  const run = { ticket: ticket(), episodeId: "" };
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (run.episodeId) void voice("stop", run).catch(() => {});
  };
  ui.cleanup(stop);
  ui.note.textContent = "正在读取视频链接…";
  const cancel = ui.button("取消", () => {
    if (!run.episodeId || stopped) return ui.close();
    cancel.disabled = true;
    ui.note.textContent = "正在停止识别…";
    void voice<JobReply>("stop", run)
      .then(() => {
        stopped = true;
        ui.close();
      })
      .catch((e) => {
        cancel.disabled = false;
        ui.note.textContent = e instanceof Error ? e.message : "请到 Sip 查看任务";
      });
  });
  const retry = () => {
    ui.close();
    transcribePage(apply);
  };
  void (async () => {
    const { model } = await voiceOptions("asr");
    if (!ui.active()) return;
    const start = await voice<JobReply>("start", { url, model, ticket: run.ticket, replace });
    if (start.existing) {
      ui.note.textContent = "Sip 里已有字幕，重新识别将更新原字幕。";
      ui.meter.hidden = true;
      ui.button(
        "重新识别",
        () => {
          ui.close();
          transcribePage(apply, true);
        },
        true,
      );
      return;
    }
    if (!start.episodeId || !start.transcribing) throw new Error("识别任务未启动");
    run.episodeId = start.episodeId;
    if (!ui.active()) {
      await voice("stop", run);
      return;
    }
    while (ui.active()) {
      const status = await voice<JobReply>("progress", run);
      if (!ui.active()) return;
      ui.note.textContent = status.message || "正在转写…";
      ui.meter.value = status.progress ?? 0;
      if (status.done) {
        stopped = true;
        if (status.stage !== "done" || !status.segments?.length)
          throw new Error(status.message || "未生成字幕");
        ui.result(status.segments, document.title, document.querySelector<HTMLMediaElement>("video,audio"));
        apply(status.segments);
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  })().catch((e) => ui.problem(e, retry));
}

export function filePage() {
  document.title = "本地文件转字幕 · Sip";
  document.body.style.width = "auto";
  const ui = panel("本地音视频转字幕", true);
  ui.meter.hidden = true;
  ui.note.textContent = "选择浏览器可解码的音视频。录音仅传给本机 Sip，不写入书库。";
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "audio/*,video/*";
  ui.actions.before(input);
  let epoch = 0;
  const run = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const turn = ++epoch;
    const active = () => turn === epoch && ui.active();
    ui.meter.hidden = false;
    ui.meter.value = 0;
    ui.actions.replaceChildren();
    ui.body.replaceChildren();
    ui.button("取消", () => {
      epoch++;
      ui.meter.hidden = true;
      ui.note.textContent = "已取消";
      ui.actions.replaceChildren();
      ui.button("重试", run);
    });
    ui.note.textContent = "正在解码 " + file.name;
    try {
      if (file.size > 256 * 1024 * 1024) throw new Error("超过 256 MB 的文件请在 Sip 桌面端打开");
      const { model } = await voiceOptions("asr");
      if (!active()) return;
      const audio = await decode(file);
      const rows = await recognize(audio, model, active, (p) => {
        ui.meter.value = p;
        ui.note.textContent = "本机识别 · " + Math.round(100 * p) + "%";
      });
      if (active()) ui.result(rows, file.name.replace(/\.[^.]+$/, ""));
    } catch (e) {
      if (active()) ui.problem(e, run);
    }
  };
  input.onchange = run;
}
