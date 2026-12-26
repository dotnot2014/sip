/**
 * [INPUT]: Sip 与 Subcast 的语音预设，用户在扩展设置页确认的服务和密钥。
 * [OUTPUT]: 校验服务目的地，将单段文字合成为带格式的音频。错误不携带请求或响应正文。
 * [POS]: 仅供设置页试听和后台合成。播放端负责倍速，避免重复变速。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export interface TtsPreset {
  name: string;
  url: string;
  models: string[];
  voices: string[];
  labels?: string[];
}
const openAI = {
  models: ["gpt-4o-mini-tts", "tts-1", "tts-1-hd"],
  voices: ["alloy", "ash", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"],
};
export const presets: Record<string, TtsPreset> = {
  doubao: {
    name: "豆包语音", url: "https://openspeech.bytedance.com/api/v3/tts/unidirectional",
    models: ["seed-tts-2.0"],
    voices: ["zh_female_vv_uranus_bigtts", "zh_female_xiaohe_uranus_bigtts", "zh_male_taocheng_uranus_bigtts", "zh_male_m191_uranus_bigtts"],
    labels: ["Vivi · 自然女声", "小何 · 温柔女声", "小天 · 阳光男声", "云舟 · 磁性男声"],
  },
  deepseek: {
    name: "DeepSeek", url: "https://api.deepseek.com/v1/tools/tts", models: [],
    voices: ["stella", "tide"], labels: ["Stella · 女声", "Tide · 男声"],
  },
  mimo: {
    name: "小米 MiMo", url: "https://api.xiaomimimo.com/v1/chat/completions",
    models: ["mimo-v2.5-tts"], voices: ["mimo_default", "冰糖", "茉莉", "苏打", "白桦", "Mia", "Chloe", "Milo", "Dean"],
  },
  qwen: {
    name: "通义千问", url: "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
    models: ["qwen3-tts-flash", "qwen-tts-latest"],
    voices: ["Cherry", "Ethan", "Chelsie", "Serena", "Dylan", "Jada", "Sunny"],
    labels: ["芊悦 Cherry", "晨煦 Ethan", "千雪 Chelsie", "苏瑶 Serena", "晓东 Dylan", "阿珍 Jada", "晴儿 Sunny"],
  },
  openai: { name: "OpenAI", url: "https://api.openai.com/v1/audio/speech", ...openAI },
  siliconflow: {
    name: "硅基流动", url: "https://api.siliconflow.cn/v1/audio/speech",
    models: ["FunAudioLLM/CosyVoice2-0.5B", "fnlp/MOSS-TTSD-v0.5"],
    voices: ["anna", "alex", "bella", "benjamin", "claire", "charles", "diana", "david"],
  },
  minimax: {
    name: "MiniMax", url: "https://api.minimaxi.com/v1/t2a_v2",
    models: ["speech-02-hd", "speech-02-turbo", "speech-2.6-hd"],
    voices: ["male-qn-qingse", "female-shaonv", "male-qn-jingying", "female-yujie", "presenter_male", "presenter_female"],
    labels: ["青涩青年", "少女", "精英青年", "御姐", "男性主持人", "女性主持人"],
  },
  elevenlabs: {
    name: "ElevenLabs", url: "https://api.elevenlabs.io/v1/text-to-speech/",
    models: ["eleven_multilingual_v2", "eleven_flash_v2_5", "eleven_turbo_v2_5"],
    voices: ["JBFqnCBsd6RMkjVDRZzb", "21m00Tcm4TlvDq8ikWAM", "EXAVITQu4vr4xnSDxMaL"],
    labels: ["George", "Rachel", "Sarah"],
  },
  custom: { name: "自定义（OpenAI 兼容）", url: "", ...openAI },
};

export interface CloudProfile {
  id: string;
  key: string;
  model: string;
  voice: string;
  url: string;
}
export type AudioClip = { data: string; mime: string };
class SpeechError extends Error {}

export function customEndpoint(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new SpeechError("请填写完整的接口地址"); }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash) {
    throw new SpeechError("请使用不含凭据和参数的 HTTPS 地址，本机可用 HTTP");
  }
  const base = url.href.replace(/\/+$/, "");
  return base.endsWith("/audio/speech") ? base : base + "/audio/speech";
}

export function validateProfile(p: CloudProfile) {
  if (!Object.hasOwn(presets, p.id)) throw new SpeechError("请选择朗读服务");
  if (!p.key && p.id !== "custom") throw new SpeechError("请填写 API Key");
  if (/[\r\n]/.test(p.key)) throw new SpeechError("请检查 API Key");
  if (!p.model && p.id !== "deepseek") throw new SpeechError("请填写模型名称");
  if (!p.voice || p.voice === "." || p.voice === "..") throw new SpeechError("请填写音色 ID");
  if (p.id === "custom") customEndpoint(p.url);
  return p;
}

function requestFor(p: CloudProfile, text: string) {
  const { id, model, key, voice } = validateProfile(p);
  const url = presets[id].url;
  const auth: Record<string, string> = key ? { Authorization: "Bearer " + key } : {};
  switch (id) {
    case "doubao":
      return { url, auth: { "X-Api-Key": key, "X-Api-Resource-Id": model, "X-Api-Request-Id": crypto.randomUUID() },
        body: { req_params: { text, speaker: voice, audio_params: { format: "mp3", sample_rate: 24000 } } } };
    case "deepseek":
      return { url, auth, body: { text, voice_id: voice, format: "wav", filter_markdown: true } };
    case "mimo":
      return { url, auth: { "api-key": key }, body: { model, messages: [
        { role: "user", content: "自然清晰地朗读。" }, { role: "assistant", content: text },
      ], audio: { format: "wav", voice } } };
    case "qwen":
      return { url, auth, body: { model, input: { text, voice, language_type: "Auto" } } };
    case "minimax":
      return { url, auth, body: { model, text, stream: false, output_format: "hex",
        voice_setting: { voice_id: voice }, audio_setting: { format: "mp3", sample_rate: 32000, bitrate: 128000, channel: 1 } } };
    case "elevenlabs":
      return { url: url + encodeURIComponent(voice), auth: { "xi-api-key": key }, body: { text, model_id: model } };
    default: {
      const sf = id === "siliconflow";
      return { url: id === "custom" ? customEndpoint(p.url) : url, auth,
        body: { model, input: text, response_format: "mp3",
          voice: sf && presets[id].voices.includes(voice) ? model + ":" + voice : voice,
          ...(sf ? { sample_rate: 32000 } : {}) } };
    }
  }
}

async function checkedFetch(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, credentials: "omit", redirect: "error", cache: "no-store" });
  if (res.status === 401 || res.status === 403) throw new SpeechError("请检查 API Key 和语音服务权限");
  if (res.status === 429) throw new SpeechError("请求过于频繁或额度不足，请稍后重试");
  if (!res.ok) throw new SpeechError("合成失败（HTTP " + res.status + "），请检查模型和音色");
  const limit = 12 * 1024 * 1024;
  if (!res.body) throw new SpeechError("未收到音频");
  if (Number(res.headers.get("content-length")) > limit) {
    void res.body.cancel();
    throw new SpeechError("音频响应过大");
  }
  let length = 0;
  // 流式服务通常省略 Content-Length，按实际读取字节限长。
  return new Response(res.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      length += chunk.byteLength;
      if (length > limit) throw new SpeechError("音频响应过大");
      controller.enqueue(chunk);
    },
  })));
}

function binaryAudio(bytes: Uint8Array): AudioClip {
  const tag = String.fromCharCode(...bytes.subarray(0, 4));
  const wav = tag === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WAVE";
  const mp3 = tag.startsWith("ID3") || (bytes[0] === 255 && (bytes[1] & 224) === 224);
  if (!wav && !mp3) throw new SpeechError("未收到有效的 MP3 或 WAV 音频，请检查模型和音色");
  if (wav) {
    // DeepSeek 流式 WAV 在合成结束前无法写入实际长度。
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint32(4, bytes.length - 8, true);
    for (let i = 12; i + 8 <= bytes.length;) {
      const size = view.getUint32(i + 4, true);
      if (view.getUint32(i) === 0x64617461) {
        if (!size || size > bytes.length - i - 8) view.setUint32(i + 4, bytes.length - i - 8, true);
        break;
      }
      i += 8 + size + (size % 2);
    }
  }
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { data: btoa(raw), mime: wav ? "audio/wav" : "audio/mpeg" };
}

async function responseAudio(id: string, res: Response, signal: AbortSignal) {
  const fromBase64 = (data: string) => binaryAudio(Uint8Array.from(atob(data), c => c.charCodeAt(0)));
  if (id === "doubao") {
    const chunks = [];
    for (const line of (await res.text()).split("\n").filter(line => line.trim())) {
      const { code, data } = JSON.parse(line);
      if (code && code !== 20000000) throw new SpeechError("豆包拒绝合成，请检查资源和音色");
      if (data) chunks.push(atob(data));
    }
    return binaryAudio(Uint8Array.from(chunks.join(""), c => c.charCodeAt(0)));
  }
  if (id === "mimo") return fromBase64((await res.json()).choices[0].message.audio.data);
  if (id === "minimax") {
    const hex = (await res.json()).data?.audio;
    if (!hex || hex.length % 2 || /[^a-f0-9]/i.test(hex)) throw new SpeechError("MiniMax 未返回音频，请检查模型和音色");
    return binaryAudio(Uint8Array.from({ length: hex.length / 2 }, (_, i) => parseInt(hex.slice(2*i, 2*i+2), 16)));
  }
  if (id === "qwen") {
    const audio = (await res.json()).output?.audio;
    if (audio?.data) return fromBase64(audio.data);
    const url = new URL(audio?.url);
    if (url.protocol !== "https:" || !/\.(aliyuncs\.com|aliyun\.com)$/.test(url.hostname)) {
      throw new SpeechError("通义音频地址无效");
    }
    res = await checkedFetch(url.href, { signal });
  }
  return binaryAudio(new Uint8Array(await res.arrayBuffer()));
}

export async function synthesize(p: CloudProfile, text: string, cancel?: AbortSignal) {
  if (typeof text !== "string" || !text.trim() || text.length > 640) throw new SpeechError("朗读文字为空或过长");
  const { url, auth, body } = requestFor(p, text);
  const timeout = AbortSignal.timeout(28000);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  try {
    const response = await checkedFetch(url, {
      method: "POST", headers: { "Content-Type": "application/json", ...auth } as HeadersInit,
      body: JSON.stringify(body), signal,
    });
    return await responseAudio(p.id, response, signal);
  } catch (error) {
    if (error instanceof SpeechError) throw error;
    throw new SpeechError(timeout.aborted ? "语音合成超时，请重试" : "无法获取音频，请检查网络和服务配置");
  }
}
