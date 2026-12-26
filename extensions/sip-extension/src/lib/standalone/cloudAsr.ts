/**
 * [INPUT]: 用户配置的云端 ASR 服务参数、音频分片字节流与页面标题/作者/简介元信息。
 * [OUTPUT]: 纯浏览器直连云端 ASR（豆包语音极速版 / 硅基流动 Qwen3-ASR / 智谱 GLM / 阶跃 / Groq / OpenAI / 自定义），支持热词上下文与分片时间戳合并。
 * [POS]: 吸收自乔木剪藏 asr-settings.ts / native/asr_cloud.py / asr_context.py；扩展绝不下载或缓存本地 ASR/TTS 权重。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue } from "../types.ts";

export type CloudAsrProviderId =
  | "siliconflow"
  | "doubao"
  | "glm"
  | "stepfun"
  | "groq"
  | "openai"
  | "custom";

export type CloudAsrProtocol = "openai-transcriptions" | "doubao-flash";

export interface CloudAsrProviderPreset {
  id: CloudAsrProviderId;
  label: string;
  protocol: CloudAsrProtocol;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  chunkSeconds: number;
  contextMode?: "doubao" | "prompt";
  keyHelpUrl?: string;
  note: string;
}

export interface CloudAsrProfile {
  id: string;
  name?: string;
  provider: CloudAsrProviderId;
  baseUrl: string;
  model: string;
  apiKey: string;
  protocol: CloudAsrProtocol;
  useContext: boolean;
}

export interface CloudAsrStore {
  activeProfileId: string;
  profiles: CloudAsrProfile[];
}

export const CLOUD_ASR_PRESETS: CloudAsrProviderPreset[] = [
  {
    id: "siliconflow",
    label: "硅基流动 SiliconFlow（推荐）",
    protocol: "openai-transcriptions",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Qwen/Qwen3-ASR-1.7B",
    models: ["Qwen/Qwen3-ASR-1.7B", "FunAudioLLM/SenseVoiceSmall"],
    chunkSeconds: 300,
    keyHelpUrl: "https://cloud.siliconflow.cn/account/ak",
    note: "Qwen3-ASR 识别中英文与专有名词快且准，国内直连",
  },
  {
    id: "doubao",
    label: "豆包语音（火山引擎）",
    protocol: "doubao-flash",
    baseUrl: "https://openspeech.bytedance.com/api/v3",
    defaultModel: "bigmodel",
    models: ["bigmodel"],
    chunkSeconds: 300,
    contextMode: "doubao",
    keyHelpUrl: "https://console.volcengine.com/speech/new/experience/asr",
    note: "录音文件极速版，返回逐句时间戳最准；API Key 填写控制台 UUID",
  },
  {
    id: "glm",
    label: "智谱 GLM",
    protocol: "openai-transcriptions",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-asr-2512",
    models: ["glm-asr-2512"],
    chunkSeconds: 20,
    keyHelpUrl: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys",
    note: "单次最长约 30 秒，扩展自动按 20 秒切片合并",
  },
  {
    id: "stepfun",
    label: "阶跃星辰 StepFun",
    protocol: "openai-transcriptions",
    baseUrl: "https://api.stepfun.com/v1",
    defaultModel: "stepaudio-2.5-asr",
    models: ["stepaudio-2.5-asr", "step-asr"],
    chunkSeconds: 300,
    keyHelpUrl: "https://platform.stepfun.com/interface-key",
    note: "中文播客与访谈响应迅速",
  },
  {
    id: "groq",
    label: "Groq（Whisper）",
    protocol: "openai-transcriptions",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "whisper-large-v3-turbo",
    models: ["whisper-large-v3-turbo", "whisper-large-v3"],
    chunkSeconds: 300,
    contextMode: "prompt",
    keyHelpUrl: "https://console.groq.com/keys",
    note: "海外高速 Whisper，返回逐句时间戳",
  },
  {
    id: "openai",
    label: "OpenAI Whisper",
    protocol: "openai-transcriptions",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "whisper-1",
    models: ["whisper-1", "gpt-4o-mini-transcribe"],
    chunkSeconds: 300,
    contextMode: "prompt",
    keyHelpUrl: "https://platform.openai.com/api-keys",
    note: "whisper-1 支持返回逐句时间戳",
  },
  {
    id: "custom",
    label: "自定义（OpenAI 兼容）",
    protocol: "openai-transcriptions",
    baseUrl: "",
    defaultModel: "",
    models: [],
    chunkSeconds: 300,
    contextMode: "prompt",
    note: "支持任意兼容 /audio/transcriptions 的云端或本机地址（如 http://127.0.0.1:8765/v1）",
  },
];

export const CLOUD_ASR_STORAGE_KEY = "sip_ext_cloud_asr_v1";

export function getCloudAsrPreset(id: string): CloudAsrProviderPreset {
  return CLOUD_ASR_PRESETS.find((p) => p.id === id) ?? CLOUD_ASR_PRESETS[0]!;
}

export function defaultCloudAsrProfile(): CloudAsrProfile {
  const p = CLOUD_ASR_PRESETS[0]!;
  return {
    id: "default",
    provider: p.id,
    baseUrl: p.baseUrl,
    model: p.defaultModel,
    apiKey: "",
    protocol: p.protocol,
    useContext: true,
  };
}

export function sanitizeCloudAsrProfile(raw: unknown): CloudAsrProfile {
  const base = defaultCloudAsrProfile();
  if (!raw || typeof raw !== "object") return base;
  const v = raw as Partial<CloudAsrProfile>;
  const preset = getCloudAsrPreset(String(v.provider || base.provider));
  const id = typeof v.id === "string" && v.id.trim() ? v.id.trim().slice(0, 64) : "default";
  return {
    id,
    name: typeof v.name === "string" && v.name.trim() ? v.name.trim().slice(0, 48) : undefined,
    provider: preset.id,
    baseUrl: typeof v.baseUrl === "string" && v.baseUrl.trim() ? v.baseUrl.trim().slice(0, 300) : preset.baseUrl,
    model: typeof v.model === "string" && v.model.trim() ? v.model.trim().slice(0, 120) : preset.defaultModel,
    apiKey: typeof v.apiKey === "string" ? v.apiKey.trim().slice(0, 300) : "",
    protocol: v.protocol === "doubao-flash" ? "doubao-flash" : preset.protocol,
    useContext: v.useContext !== false,
  };
}

export function sanitizeCloudAsrStore(raw: unknown): CloudAsrStore {
  if (!raw || typeof raw !== "object") return { activeProfileId: "", profiles: [] };
  const v = raw as { activeProfileId?: unknown; profiles?: unknown; provider?: unknown };
  if (Array.isArray(v.profiles)) {
    const profiles = v.profiles
      .map((item) => sanitizeCloudAsrProfile(item))
      .slice(0, 12);
    const active =
      typeof v.activeProfileId === "string" && profiles.some((p) => p.id === v.activeProfileId)
        ? v.activeProfileId
        : (profiles[0]?.id ?? "");
    return { activeProfileId: active, profiles };
  }
  // 兼容旧版单配置格式
  if (typeof v.provider === "string") {
    const single = sanitizeCloudAsrProfile(raw);
    return { activeProfileId: single.id, profiles: single.apiKey ? [single] : [] };
  }
  return { activeProfileId: "", profiles: [] };
}

export interface AsrContextMeta {
  title?: string;
  author?: string;
  description?: string;
}

/** 从页面标题、作者与简介提取热词与背景提示，帮助识别人名与专有名词。 */
export function buildAsrContextPrompt(
  meta: AsrContextMeta | undefined,
  mode: "prompt" | "doubao" | undefined,
): string {
  if (!meta) return "";
  const title = (meta.title || "").replace(/\s+/g, " ").trim().slice(0, 160);
  const author = (meta.author || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const desc = (meta.description || "").replace(/\s+/g, " ").trim().slice(0, 260);
  if (!title && !author && !desc) return "";

  if (mode === "doubao") {
    const terms = new Set<string>();
    const combined = `${title} ${author} ${desc}`;
    for (const m of combined.matchAll(/\b[A-Z][A-Za-z0-9.+-]{1,24}\b/g)) {
      terms.add(m[0]);
      if (terms.size >= 16) break;
    }
    return [...terms].join(" ");
  }

  return [
    title ? `标题：${title}` : "",
    author ? `作者/主播：${author}` : "",
    desc ? `简介：${desc}` : "",
  ]
    .filter(Boolean)
    .join("；")
    .slice(0, 420);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** 构造 1 秒 16kHz 静音 WAV，用于设置页快速校验 Key 与端点连通性。 */
export function createSilentWavBytes(durationSec = 1, sampleRate = 16000): Uint8Array {
  const samples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataLen = samples * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buf);
  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataLen, true);
  return new Uint8Array(buf);
}

export interface AudioChunkInput {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
  offsetSec: number;
  durationSec?: number;
}

export function mergeChunkCues(
  chunks: Array<{ offsetSec: number; cues: CaptionCue[] }>,
): CaptionCue[] {
  const merged: CaptionCue[] = [];
  for (const chunk of chunks) {
    for (const cue of chunk.cues) {
      const text = (cue.text || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const start = Math.max(0, cue.start + chunk.offsetSec);
      const end = Math.max(start + 0.5, cue.end + chunk.offsetSec);
      merged.push({ start, end, text });
    }
  }
  return merged.sort((a, b) => a.start - b.start);
}

export function parseDoubaoFlashResponse(data: Record<string, unknown>, fallbackDuration = 30): CaptionCue[] {
  const result = data.result as {
    text?: string;
    utterances?: Array<{ text?: string; start_time?: number; end_time?: number }>;
  } | undefined;
  const utterances = Array.isArray(result?.utterances) ? result.utterances : [];
  if (utterances.length > 0) {
    return utterances
      .map((u) => {
        const start = Number(u.start_time ?? 0) / 1000;
        const end = Number(u.end_time ?? (start + 2) * 1000) / 1000;
        return {
          start: Number.isFinite(start) ? start : 0,
          end: Number.isFinite(end) ? Math.max(start + 0.4, end) : start + 2,
          text: String(u.text ?? "").trim(),
        };
      })
      .filter((c) => Boolean(c.text));
  }
  const fullText = String(result?.text ?? "").trim();
  return fullText ? [{ start: 0, end: Math.max(1, fallbackDuration), text: fullText }] : [];
}

export function parseOpenAiTranscriptionResponse(
  data: Record<string, unknown>,
  fallbackDuration = 30,
): CaptionCue[] {
  const segments = Array.isArray(data.segments) ? data.segments : [];
  if (segments.length > 0) {
    return segments
      .map((seg) => {
        const s = seg as { start?: number; end?: number; text?: string };
        const start = Number(s.start ?? 0);
        const end = Number(s.end ?? start + 2);
        return {
          start: Number.isFinite(start) ? start : 0,
          end: Number.isFinite(end) ? Math.max(start + 0.4, end) : start + 2,
          text: String(s.text ?? "").trim(),
        };
      })
      .filter((c) => Boolean(c.text));
  }
  const text = String(data.text ?? "").trim();
  return text ? [{ start: 0, end: Math.max(1, fallbackDuration), text }] : [];
}

export async function buildTranscriptionRequest(
  profile: CloudAsrProfile,
  chunk: AudioChunkInput,
  contextMeta?: AsrContextMeta,
  language?: string,
): Promise<{ url: string; init: RequestInit }> {
  const preset = getCloudAsrPreset(profile.provider);
  const contextPrompt = profile.useContext
    ? buildAsrContextPrompt(contextMeta, preset.contextMode ?? "prompt")
    : "";

  if (profile.protocol === "doubao-flash") {
    const url = `${profile.baseUrl.replace(/\/+$/, "")}/auc/bigmodel/recognize/flash`;
    const reqId = typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `sip-${Date.now()}`;
    const body: Record<string, unknown> = {
      user: { uid: "sip-extension" },
      audio: {
        data: bytesToBase64(chunk.bytes),
        format: chunk.filename.split(".").pop()?.toLowerCase() || "wav",
      },
      request: {
        model_name: profile.model || "bigmodel",
        enable_itn: true,
        enable_punc: true,
        show_utterances: true,
        ...(contextPrompt ? { corpus: { context: JSON.stringify({ hotwords: contextPrompt.split(/\s+/).filter(Boolean).map((word) => ({ word })) }) } } : {}),
      },
    };
    return {
      url,
      init: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Api-Key": profile.apiKey,
          "X-Api-Resource-Id": "volc.bigasr.auc_turbo",
          "X-Api-Request-Id": reqId,
          "X-Api-Sequence": "-1",
        },
        body: JSON.stringify(body),
      },
    };
  }

  const base = profile.baseUrl.replace(/\/+$/, "").replace(/\/audio\/transcriptions$/, "");
  const url = `${base}/audio/transcriptions`;
  const form = new FormData();
  const blobBytes = new Uint8Array(chunk.bytes.byteLength);
  blobBytes.set(chunk.bytes);
  form.append("file", new Blob([blobBytes], { type: chunk.mimeType }), chunk.filename);
  form.append("model", profile.model);
  form.append("response_format", "verbose_json");
  if (language && language !== "auto") form.append("language", language);
  if (contextPrompt) form.append("prompt", contextPrompt);
  const headers: Record<string, string> = {};
  if (profile.apiKey) headers.Authorization = `Bearer ${profile.apiKey}`;
  return {
    url,
    init: {
      method: "POST",
      headers,
      body: form,
    },
  };
}

export async function transcribeAudioChunksWithCloudAsr(
  profile: CloudAsrProfile,
  chunks: AudioChunkInput[],
  opts?: { language?: string; contextMeta?: AsrContextMeta; signal?: AbortSignal },
): Promise<{ ok: boolean; cues: CaptionCue[]; error?: string; suggestInstallSip?: boolean }> {
  const isLocal = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(profile.baseUrl);
  if (!profile.apiKey.trim() && !isLocal) {
    return {
      ok: false,
      cues: [],
      error: "尚未配置云端转写 API Key，可填入豆包语音 / 硅基流动 Key，或安装 Sip 使用免费本机模型。",
      suggestInstallSip: true,
    };
  }
  const results: Array<{ offsetSec: number; cues: CaptionCue[] }> = [];
  for (const chunk of chunks) {
    const req = await buildTranscriptionRequest(profile, chunk, opts?.contextMeta, opts?.language);
    const res = await fetch(req.url, { ...req.init, signal: opts?.signal });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 220);
      return {
        ok: false,
        cues: [],
        error: `转写服务返回 HTTP ${res.status}${detail ? `：${detail}` : ""}`,
      };
    }
    const data = (await res.json()) as Record<string, unknown>;
    const cues =
      profile.protocol === "doubao-flash"
        ? parseDoubaoFlashResponse(data, chunk.durationSec ?? 30)
        : parseOpenAiTranscriptionResponse(data, chunk.durationSec ?? 30);
    results.push({ offsetSec: chunk.offsetSec, cues });
  }
  return { ok: true, cues: mergeChunkCues(results) };
}

export async function testCloudAsrProfile(
  profile: CloudAsrProfile,
): Promise<{ ok: boolean; ms?: number; error?: string }> {
  const started = Date.now();
  try {
    const wav = createSilentWavBytes(1, 16000);
    const res = await transcribeAudioChunksWithCloudAsr(
      profile,
      [{ bytes: wav, mimeType: "audio/wav", filename: "ping.wav", offsetSec: 0, durationSec: 1 }],
      { signal: AbortSignal.timeout(20_000) },
    );
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

type StorageArea = {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

let memoryAsrStore: CloudAsrStore = { activeProfileId: "", profiles: [] };

function getStorageArea(): StorageArea | null {
  const g = globalThis as {
    browser?: { storage?: { local?: StorageArea } };
    chrome?: { storage?: { local?: StorageArea } };
  };
  return g.browser?.storage?.local ?? g.chrome?.storage?.local ?? null;
}

export async function loadCloudAsrStore(): Promise<CloudAsrStore> {
  const area = getStorageArea();
  if (!area) return sanitizeCloudAsrStore(memoryAsrStore);
  try {
    const raw = await area.get(CLOUD_ASR_STORAGE_KEY);
    return sanitizeCloudAsrStore(raw?.[CLOUD_ASR_STORAGE_KEY]);
  } catch {
    return { activeProfileId: "", profiles: [] };
  }
}

export async function saveCloudAsrStore(store: CloudAsrStore): Promise<CloudAsrStore> {
  const clean = sanitizeCloudAsrStore(store);
  memoryAsrStore = clean;
  const area = getStorageArea();
  if (area) await area.set({ [CLOUD_ASR_STORAGE_KEY]: clean });
  return clean;
}

export async function upsertCloudAsrProfile(
  patch: Partial<CloudAsrProfile> & { id?: string },
  options?: { keepExistingKey?: boolean; makeActive?: boolean },
): Promise<{ store: CloudAsrStore; profile: CloudAsrProfile }> {
  const store = await loadCloudAsrStore();
  const id = patch.id?.trim() || `asr_${Date.now().toString(36)}`;
  const idx = store.profiles.findIndex((p) => p.id === id);
  const prev = idx >= 0 ? store.profiles[idx] : undefined;
  const apiKey =
    patch.apiKey !== undefined && patch.apiKey.trim() === "" && options?.keepExistingKey && prev
      ? prev.apiKey
      : patch.apiKey !== undefined
        ? patch.apiKey.trim()
        : (prev?.apiKey ?? "");
  const next = sanitizeCloudAsrProfile({ ...prev, ...patch, id, apiKey });
  const profiles = idx >= 0
    ? store.profiles.map((p, i) => (i === idx ? next : p))
    : [...store.profiles, next];
  const activeProfileId = options?.makeActive || !store.activeProfileId ? next.id : store.activeProfileId;
  const saved = await saveCloudAsrStore({ activeProfileId, profiles });
  return { store: saved, profile: next };
}

export async function deleteCloudAsrProfile(id: string): Promise<CloudAsrStore> {
  const store = await loadCloudAsrStore();
  const profiles = store.profiles.filter((p) => p.id !== id);
  const activeProfileId =
    store.activeProfileId === id ? (profiles[0]?.id ?? "") : store.activeProfileId;
  return await saveCloudAsrStore({ activeProfileId, profiles });
}

export async function loadCloudAsrProfile(profileId?: string): Promise<CloudAsrProfile> {
  const store = await loadCloudAsrStore();
  if (profileId) {
    const hit = store.profiles.find((p) => p.id === profileId);
    if (hit) return hit;
  }
  const active = store.profiles.find((p) => p.id === store.activeProfileId) ?? store.profiles[0];
  return active ?? defaultCloudAsrProfile();
}

export async function saveCloudAsrProfile(patch: Partial<CloudAsrProfile>): Promise<CloudAsrProfile> {
  const store = await loadCloudAsrStore();
  const targetId = patch.id || store.activeProfileId || "default";
  const { profile } = await upsertCloudAsrProfile({ ...patch, id: targetId }, { makeActive: true });
  return profile;
}
