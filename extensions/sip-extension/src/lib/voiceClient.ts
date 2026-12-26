/**
 * [INPUT]: 后台云端朗读状态、扩展本机偏好、桌面模型清单和浏览器音频。
 * [OUTPUT]: 只提交单声道采样。按句分段朗读，整次播放固定同一服务。解析实际任务回执。
 * [POS]: 伴读、文件转写、字幕和朗读共用的语音协议。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AudioClip } from "./cloudTts.ts";
import { loadSettings, sendBgMessage } from "./storage.ts";
import type { CaptionCue } from "./types.ts";

export interface Catalog {
  asr: { id: string; name: string; size: number; installed: boolean }[];
  tts: { supported: boolean; models: { id: string; bytes: number; installed: boolean }[] };
  downloads: { id: string; progress: number; done: boolean; error?: string }[];
}
export interface JobReply {
  existing?: boolean;
  episodeId?: string;
  transcribing?: boolean;
  stage?: string;
  done?: boolean;
  message?: string;
  progress?: number;
  segments?: CaptionCue[];
}

export async function voice<T>(action: string, data: Record<string, unknown> = {}): Promise<T> {
  const reply = await sendBgMessage<T & { ok?: boolean; error?: string }>({
    type: "SIP_LOCAL_VOICE",
    action,
    data,
  });
  if (!reply?.ok) throw new Error(reply?.error || "请先更新并连接本机 Sip");
  return reply;
}

export function preferred(items: { id: string; installed: boolean }[], saved?: string): string {
  return saved || items.find((m) => m.installed)?.id || items[0]?.id || "";
}

export async function voiceOptions(kind: "asr" | "tts") {
  const [settings, models] = await Promise.all([loadSettings(), voice<Catalog>("models")]);
  const list = kind === "asr" ? models.asr : models.tts.models;
  const model = preferred(list, kind === "asr" ? settings.voiceAsr : settings.voiceTts);
  if (kind === "tts" && !models.tts.supported) throw new Error("当前系统不支持本机朗读");
  if (!list.some((m) => m.id === model && m.installed)) throw new Error("请在插件「视频字幕与语音」中选择或安装模型");
  return { model, rate: settings.voiceRate ?? 1, voice: settings.voiceSpeaker || "zf_001" };
}

export interface TtsStatus {
  ok: boolean;
  configured?: boolean;
  cloud?: { label: string; revision: string } | null;
  error?: string;
}

export function clipUrl(clip: AudioClip) {
  const bytes = Uint8Array.from(atob(clip.data), c => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: clip.mime }));
}

export async function readingVoice() {
  const { cloud, ok, error } = await sendBgMessage<TtsStatus>({ type: "SIP_TTS_STATUS" });
  if (!ok) throw new Error(error || "请重新打开朗读设置");
  if (cloud) {
    const { voiceRate } = await loadSettings();
    const rate = voiceRate && voiceRate >= 0.5 && voiceRate <= 2 ? voiceRate : 1;
    return {
      mode: "cloud" as const, label: cloud.label, rate, playbackRate: rate,
      async speak(text: string) {
        const reply = await sendBgMessage<{ clip?: AudioClip; error?: string }>({
          type: "SIP_CLOUD_SPEAK", revision: cloud.revision, text,
        });
        if (!reply?.clip) throw new Error(reply?.error || "云端朗读失败");
        return reply.clip;
      },
    };
  }
  const options = await voiceOptions("tts");
  return {
    mode: "local" as const, label: options.model === "melo" ? "MeloTTS" : "Kokoro",
    rate: options.rate, playbackRate: 1,
    async speak(text: string) {
      const { wav } = await voice<{ wav: string }>("speak", { ...options, text });
      return { data: wav, mime: "audio/wav" };
    },
  };
}

export function sentences(text: string, limit = 160): string[] {
  const out: string[] = [];
  let chunk: string[] = [];
  for (const c of text.replace(/[ \t]+/g, " ")) {
    chunk.push(c);
    if (
      chunk.length >= limit ||
      /[。！？!?\n]/.test(c) ||
      (chunk.length > limit * 0.6 && /[，,、. ]/.test(c))
    ) {
      if (chunk.join("").trim()) out.push(chunk.join("").trim());
      chunk = [];
    }
  }
  if (chunk.join("").trim()) out.push(chunk.join("").trim());
  return out;
}

export function pcm16(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((s, i) =>
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(s * 32768))), true),
  );
  let raw = "";
  for (let start = 0; start < bytes.length; start += 8192)
    raw += String.fromCharCode(...bytes.subarray(start, start + 8192));
  return btoa(raw);
}

export async function decode(file: Blob): Promise<Float32Array> {
  const decoder = new OfflineAudioContext(1, 1, 16000);
  let audio: AudioBuffer;
  try {
    audio = await decoder.decodeAudioData(await file.arrayBuffer());
  } catch {
    throw new Error("无法解码这段音频，请使用浏览器支持的音视频格式");
  }
  const mono = new Float32Array(audio.length);
  for (let ch = 0; ch < audio.numberOfChannels; ch++) {
    const samples = audio.getChannelData(ch);
    for (let i = 0; i < mono.length; i++) mono[i] += samples[i] / audio.numberOfChannels;
  }
  return mono;
}

export async function recognize(
  audio: Float32Array,
  model: string,
  active: () => boolean,
  report: (p: number) => void,
) {
  const result: CaptionCue[] = [];
  // 每段至多 30 秒。在末尾两秒寻找静音，降低切断词语的概率。
  for (let start = 0; start < audio.length && active();) {
    let end = Math.min(start + 30 * 16000, audio.length);
    if (end < audio.length) {
      let min = Infinity;
      const stop = end - 32000;
      for (let i = end - 1600; i >= stop; i -= 800) {
        let sum = 0;
        for (let j = i; j < i + 1600; j++) sum += Math.abs(audio[j]);
        if (sum < min) {
          min = sum;
          end = i + 800;
        }
      }
    }
    const reply = await voice<JobReply>("recognize", { model, pcm: pcm16(audio.subarray(start, end)) });
    if (!active()) return [];
    for (const cue of reply.segments ?? []) {
      const offset = start / 16000;
      if (cue.text.trim())
        result.push({
          start: offset + cue.start,
          end: Math.min(end / 16000, offset + cue.end),
          text: cue.text.trim(),
        });
    }
    start = end;
    report(end / audio.length);
  }
  if (!result.length && active()) throw new Error("没听清，请检查录音后重试");
  return result;
}

export function ticket() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
}

export function srt(rows: CaptionCue[]) {
  const time = (seconds: number) => {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const pad = (n: number, size = 2) => String(Math.floor(n)).padStart(size, "0");
    return (
      pad(ms / 3600000) + ":" + pad((ms / 60000) % 60) + ":" + pad((ms / 1000) % 60) + "," + pad(ms % 1000, 3)
    );
  };
  return (
    rows.map((c, i) => [i + 1, time(c.start) + " --> " + time(c.end), c.text].join("\n")).join("\n\n") + "\n"
  );
}
