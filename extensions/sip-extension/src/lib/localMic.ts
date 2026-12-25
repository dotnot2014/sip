/**
 * [INPUT]: 用户许可的麦克风、浏览器录音器及本机识别偏好。
 * [OUTPUT]: 停止录音后返回最终文字。取消时释放设备并忽略迟到结果。
 * [POS]: 仅 companionVoice 的本机模式调用。不调用浏览器识别服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { decode, recognize, voiceOptions } from "./voiceClient.ts";

export function localMic(started: () => void, result: (text: string) => void, fail: (note: string) => void) {
  let aborted = false;
  let capture: MediaRecorder | undefined;
  let stream: MediaStream | undefined;
  const release = () => stream?.getTracks().forEach((t) => t.stop());
  const error = (e: unknown) => {
    release();
    if (!aborted)
      fail(
        e instanceof DOMException
          ? "请允许麦克风权限，或检查录音设备"
          : e instanceof Error
            ? e.message
            : "本机听写失败",
      );
  };
  async function begin() {
    const { model } = await voiceOptions("asr");
    if (aborted) return;
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (aborted) return release();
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
