/**
 * [INPUT]: 用户许可的麦克风、浏览器录音器及本机识别偏好。
 * [OUTPUT]: 停止录音后返回最终文字，可选回调实时音量电平与原始 DOMException。取消时释放设备与音频节点。
 * [POS]: 仅 companionVoice 的本机模式调用。不调用浏览器识别服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { decode, recognize, voiceOptions } from "./voiceClient.ts";

export interface LocalMicHooks {
  skipOptionsCheck?: boolean;
  preloadedModel?: string;
  onLevel?: (bars: number[]) => void;
  onDomError?: (err: DOMException) => void;
}

const BAR_COUNT = 5;

export function localMic(
  started: () => void,
  result: (text: string) => void,
  fail: (note: string) => void,
  hooks?: LocalMicHooks,
) {
  let aborted = false;
  let capture: MediaRecorder | undefined;
  let stream: MediaStream | undefined;
  let meterTimer: number | undefined;
  let audioCtx: AudioContext | undefined;

  const stopMeter = () => {
    if (meterTimer !== undefined) {
      clearInterval(meterTimer);
      meterTimer = undefined;
    }
    if (audioCtx) {
      const ctx = audioCtx;
      audioCtx = undefined;
      void ctx.close().catch(() => {});
    }
  };

  const release = () => {
    stopMeter();
    stream?.getTracks().forEach((t) => t.stop());
    stream = undefined;
  };

  const startMeter = (media: MediaStream) => {
    const onLevel = hooks?.onLevel;
    if (!onLevel || typeof AudioContext === "undefined") return;
    try {
      const ctx = new AudioContext();
      audioCtx = ctx;
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      const source = ctx.createMediaStreamSource(media);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
      const bins = new Uint8Array(analyser.frequencyBinCount);
      const step = Math.max(1, Math.floor((bins.length * 0.65) / BAR_COUNT));
      meterTimer = window.setInterval(() => {
        if (aborted) return;
        analyser.getByteFrequencyData(bins);
        const bars: number[] = [];
        for (let i = 0; i < BAR_COUNT; i += 1) {
          let peak = 0;
          const start = i * step;
          for (let j = start; j < Math.min(bins.length, start + step); j += 1) {
            if (bins[j] > peak) peak = bins[j];
          }
          bars.push(Math.max(0.14, Math.min(1, peak / 210)));
        }
        onLevel(bars);
      }, 42);
    } catch {
      // 无 Web Audio 时仍保持正常录音
    }
  };

  const error = (e: unknown) => {
    release();
    if (aborted) return;
    if (e instanceof DOMException && hooks?.onDomError) {
      hooks.onDomError(e);
      return;
    }
    fail(
      e instanceof DOMException
        ? "请允许麦克风权限，或检查录音设备"
        : e instanceof Error
          ? e.message
          : "本机听写失败",
    );
  };

  async function begin() {
    const model =
      hooks?.skipOptionsCheck && hooks.preloadedModel
        ? hooks.preloadedModel
        : (await voiceOptions("asr")).model;
    if (aborted) return;
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (aborted) return release();
    startMeter(stream);
    const recorder = new MediaRecorder(stream);
    capture = recorder;
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (!aborted && e.data.size) parts.push(e.data);
    };
    recorder.onerror = () => error(new Error("录音中断，请重试"));
    recorder.onstart = () => {
      if (!aborted) started();
    };
    recorder.onstop = () => {
      release();
      if (aborted) return;
      void decode(new Blob(parts, { type: recorder.mimeType }))
        .then((audio) =>
          recognize(
            audio,
            model,
            () => !aborted,
            () => {},
          ),
        )
        .then((rows) => {
          if (!aborted)
            result(
              rows
                .map((c) => c.text)
                .join(" ")
                .trim(),
            );
        })
        .catch(error);
    };
    recorder.start();
  }
  return {
    start() {
      void begin().catch(error);
    },
    stop() {
      if (capture?.state === "recording") capture.stop();
      else error(new Error("麦克风尚未就绪"));
      release();
    },
    abort() {
      aborted = true;
      if (capture?.state === "recording") capture.stop();
      release();
    },
  };
}
