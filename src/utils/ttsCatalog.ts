/**
 * [INPUT]: desktopPlatform 统一系统识别。depends on sipApi from ../api/client, unifiedSettings from ../store/appStore, and MacOsVoiceItem from ../types
 * [OUTPUT]: 设置与朗读弹窗共用系统音色和一次进行中的查询。保存语速时同步写入 sip.readRate。exports TTS_VOICE_CATALOG (voices + selectable models), OPENAI_VOICES, TtsProfile, TtsModelOption, TtsRecentChoice, ttsPreviewTextForVoice, engine readiness & model-option helpers, voice label resolution, recent-choice LRU management (max 8, credential-free), and unified TTS settings persistence
 * [POS]: Single source of truth for TTS voice/model catalogs, active profile resolution, preview sample copy, and recent voice history across SettingsVoicePanel, TtsVoicePopover, and SipTtsController
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { isMacPlatform } from "./desktopPlatform";
import { signal } from "nsh";
import { sipApi } from "../api/client";
import { unifiedSettings } from "../store/appStore";
import type { MacOsVoiceItem } from "../types";

export interface TtsVoiceOption {
  id: string;
  label: string;
}

export interface TtsModelOption {
  id: string;
  label: string;
}

export interface TtsVoiceCatalog {
  voices: TtsVoiceOption[];
  models?: TtsModelOption[];
  docsUrl?: string;
  docsLabel?: string;
}

export interface TtsProfile {
  engine: string;
  voice: string;
  protocol?: string;
  model?: string;
  baseUrl?: string;
  resource?: string;
}

export interface TtsRecentChoice {
  engine: string;
  voice: string;
  model?: string;
  baseUrl?: string;
  resource?: string;
}

const MAX_RECENT = 8;

export const OPENAI_VOICES: TtsVoiceOption[] = [
  { id: "alloy", label: "Alloy（中性平衡）" },
  { id: "ash", label: "Ash（冷静舒缓）" },
  { id: "ballad", label: "Ballad（叙事抒情）" },
  { id: "coral", label: "Coral（明亮活力）" },
  { id: "echo", label: "Echo（低沉磁性）" },
  { id: "fable", label: "Fable（英式故事感）" },
  { id: "nova", label: "Nova（友好清脆）" },
  { id: "onyx", label: "Onyx（权威浑厚）" },
  { id: "sage", label: "Sage（知性沉稳）" },
  { id: "shimmer", label: "Shimmer（轻柔细腻）" },
  { id: "verse", label: "Verse（诗意表现）" },
];

export const TTS_VOICE_CATALOG: Record<string, TtsVoiceCatalog> = {
  edge: {
    docsUrl: "https://learn.microsoft.com/zh-cn/azure/ai-services/speech-service/language-support?tabs=tts",
    docsLabel: "微软神经音色全表",
    voices: [
      { id: "zh-CN-YunxiNeural", label: "云希（男 · 沉稳播客）" },
      { id: "zh-CN-XiaoxiaoNeural", label: "晓晓（女 · 自然清晰）" },
      { id: "zh-CN-YunjianNeural", label: "云健（男 · 纪录片旁白）" },
      { id: "zh-CN-XiaoyiNeural", label: "晓伊（女 · 温和叙事）" },
      { id: "zh-CN-YunyangNeural", label: "云扬（男 · 新闻播报）" },
      { id: "zh-HK-HiuGaaiNeural", label: "晓佳（粤语女声）" },
      { id: "zh-TW-HsiaoChenNeural", label: "晓臻（台湾女声）" },
      { id: "en-US-AndrewMultilingualNeural", label: "Andrew（多语 · 英文男声）" },
      { id: "en-US-AvaMultilingualNeural", label: "Ava（多语 · 英文女声）" },
      { id: "en-US-AriaNeural", label: "Aria（英文女声）" },
    ],
  },
  doubao: {
    docsUrl: "https://www.volcengine.com/docs/6561/1257544",
    docsLabel: "豆包 2.0 官方音色列表",
    models: [
      { id: "seed-tts-2.0", label: "Seed TTS 2.0" },
      { id: "seed-tts-1.0", label: "Seed TTS 1.0" },
    ],
    voices: [
      { id: "zh_female_vv_uranus_bigtts", label: "Vivi 2.0（自然女声）" },
      { id: "zh_female_xiaohe_uranus_bigtts", label: "小何 2.0（温柔女声）" },
      { id: "zh_male_taocheng_uranus_bigtts", label: "小天 2.0（阳光青年）" },
      { id: "zh_male_m191_uranus_bigtts", label: "云舟 2.0（磁性男声）" },
      { id: "zh_male_ruyayichen_uranus_bigtts", label: "儒雅逸辰（温润男声）" },
      { id: "zh_male_liufei_uranus_bigtts", label: "刘飞（资讯男声）" },
      { id: "zh_male_sophie_uranus_bigtts", label: "魅力苏菲（多语情感）" },
      { id: "zh_female_peiqi_uranus_bigtts", label: "佩奇猪 2.0（趣味角色）" },
    ],
  },
  deepseek: {
    docsUrl: "https://api-docs.deepseek.com/guides/tts",
    docsLabel: "DeepSeek TTS 官方文档",
    voices: [
      { id: "stella", label: "Stella（温柔自然女声 · 默认）" },
      { id: "tide", label: "Tide（清晰沉稳男声）" },
    ],
  },
  mimo: {
    docsUrl: "https://platform.xiaomimimo.com/#/docs/api/text-to-speech/openai-api",
    docsLabel: "小米 MiMo 音色文档",
    models: [{ id: "mimo-v2.5-tts", label: "mimo-v2.5-tts" }],
    voices: [
      { id: "mimo_default", label: "默认音色（标准播报）" },
      { id: "冰糖", label: "冰糖（清甜女声）" },
      { id: "茉莉", label: "茉莉（温婉女声）" },
      { id: "苏打", label: "苏打（清爽青年）" },
      { id: "白桦", label: "白桦（沉稳男声）" },
      { id: "Mia", label: "Mia（多语女声）" },
      { id: "Chloe", label: "Chloe（多语女声）" },
      { id: "Milo", label: "Milo（多语男声）" },
      { id: "Dean", label: "Dean（多语男声）" },
    ],
  },
  qwen: {
    docsUrl: "https://help.aliyun.com/zh/model-studio/qwen-tts",
    docsLabel: "通义 Qwen-TTS 音色列表",
    models: [
      { id: "qwen3-tts-flash", label: "qwen3-tts-flash" },
      { id: "qwen-tts-latest", label: "qwen-tts-latest" },
    ],
    voices: [
      { id: "Cherry", label: "芊悦 Cherry（亲切女声）" },
      { id: "Ethan", label: "晨煦 Ethan（阳光男声）" },
      { id: "Serena", label: "Serena（温柔沉稳）" },
      { id: "Chelsie", label: "Chelsie（甜美二次元）" },
      { id: "Momo", label: "Momo（俏皮可爱）" },
      { id: "Vivian", label: "Vivian（干练飒爽）" },
      { id: "Dylan", label: "Dylan（北京方言）" },
      { id: "Jada", label: "Jada（上海话方言）" },
      { id: "Sunny", label: "Sunny（四川话方言）" },
    ],
  },
  openai: {
    docsUrl: "https://platform.openai.com/docs/guides/text-to-speech#voice-options",
    docsLabel: "OpenAI 音色文档",
    models: [
      { id: "gpt-4o-mini-tts", label: "gpt-4o-mini-tts" },
      { id: "tts-1", label: "tts-1" },
      { id: "tts-1-hd", label: "tts-1-hd" },
    ],
    voices: OPENAI_VOICES,
  },
  siliconflow: {
    docsUrl: "https://docs.siliconflow.cn/cn/userguide/capabilities/text-to-speech",
    docsLabel: "硅基流动音色文档",
    models: [
      { id: "FunAudioLLM/CosyVoice2-0.5B", label: "CosyVoice2-0.5B" },
      { id: "fnlp/MOSS-TTSD-v0.5", label: "MOSS-TTSD-v0.5" },
    ],
    voices: [
      { id: "anna", label: "Anna（沉稳女声）" },
      { id: "alex", label: "Alex（沉稳男声）" },
      { id: "bella", label: "Bella（激情女声）" },
      { id: "claire", label: "Claire（温柔女声）" },
      { id: "diana", label: "Diana（欢快女声）" },
      { id: "benjamin", label: "Benjamin（低沉男声）" },
      { id: "charles", label: "Charles（磁性男声）" },
      { id: "david", label: "David（欢快男声）" },
    ],
  },
  minimax: {
    docsUrl: "https://platform.minimaxi.com/document/T2A%20V2",
    docsLabel: "MiniMax 官方音色文档",
    models: [
      { id: "speech-02-hd", label: "speech-02-hd" },
      { id: "speech-02-turbo", label: "speech-02-turbo" },
      { id: "speech-01-hd", label: "speech-01-hd" },
    ],
    voices: [
      { id: "male-qn-qingse", label: "青涩青年（男声）" },
      { id: "male-qn-jingying", label: "精英青年（沉稳男声）" },
      { id: "male-qn-badao", label: "霸道青年（磁性男声）" },
      { id: "male-qn-daxuesheng", label: "青年大学生（清爽男声）" },
      { id: "female-shaonv", label: "少女（清甜女声）" },
      { id: "female-yujie", label: "御姐（知性女声）" },
      { id: "female-tianmei", label: "甜美（温柔女声）" },
      { id: "female-chengshu", label: "成熟女性（端庄女声）" },
      { id: "presenter_male", label: "主持人男声（播报感）" },
      { id: "presenter_female", label: "主持人女声（播报感）" },
    ],
  },
  elevenlabs: {
    docsUrl: "https://elevenlabs.io/app/voice-library",
    docsLabel: "ElevenLabs 音色库",
    models: [
      { id: "eleven_multilingual_v2", label: "Multilingual v2" },
      { id: "eleven_flash_v2_5", label: "Flash v2.5" },
      { id: "eleven_turbo_v2_5", label: "Turbo v2.5" },
    ],
    voices: [
      { id: "JBFqnCBsd6RMkjVDRZzb", label: "George（沉稳英式男声）" },
      { id: "EXAVITQu4vr4xnSDxMaL", label: "Sarah（柔和自然女声）" },
      { id: "IKne3meq5aSn9XLyUdCD", label: "Charlie（自然澳洲男声）" },
      { id: "21m00Tcm4TlvDq8ikWAM", label: "Rachel（经典叙事女声）" },
    ],
  },
  local: {
    models: [
      { id: "melo", label: "MeloTTS" },
      { id: "kokoro", label: "Kokoro" },
    ],
    voices: [
      { id: "zf_001", label: "默认女声（zf_001）" },
      { id: "zm_001", label: "默认男声（zm_001）" },
    ],
  },
  custom: {
    docsUrl: "https://platform.openai.com/docs/api-reference/audio/createSpeech",
    docsLabel: "OpenAI 兼容 TTS 文档",
    models: [
      { id: "tts-1", label: "tts-1" },
      { id: "tts-1-hd", label: "tts-1-hd" },
      { id: "gpt-4o-mini-tts", label: "gpt-4o-mini-tts" },
    ],
    voices: OPENAI_VOICES,
  },
};

// ---- 本机朗读引擎 ----
export const SYSTEM_TTS_ENGINE = isMacPlatform() ? "macos" : "system";
export const systemVoices = signal<MacOsVoiceItem[]>([]);
export const loadingSystemVoices = signal(false);

export function loadSystemVoices(): void {
  if (systemVoices().length || loadingSystemVoices()) return;
  loadingSystemVoices.set(true);
  void sipApi.listSystemVoices()
    .then(({ voices }) => systemVoices.set(voices ?? []))
    .catch(() => systemVoices.set([]))
    .finally(() => loadingSystemVoices.set(false));
}

export const TTS_ENGINE_LABELS: Record<string, string> = {
  edge: "Edge",
  macos: "Mac 本机",
  system: "系统语音",
  local: "本机模型",
  doubao: "豆包",
  deepseek: "DeepSeek",
  mimo: "小米 MiMo",
  qwen: "通义千问",
  openai: "OpenAI",
  siliconflow: "硅基流动",
  minimax: "MiniMax",
  elevenlabs: "ElevenLabs",
  custom: "自定义",
};

export const TTS_PREVIEW_ZH = "你好，这是细品朗读试听，慢下来，细品好内容。";
export const TTS_PREVIEW_EN = "Hello, welcome to Sip. Slow down and savor every great idea.";

const ENGLISH_VOICE_IDS = new Set([
  "JBFqnCBsd6RMkjVDRZzb",
  "EXAVITQu4vr4xnSDxMaL",
  "IKne3meq5aSn9XLyUdCD",
  "21m00Tcm4TlvDq8ikWAM",
]);

export function ttsPreviewTextForVoice(engine: string, voice: string): string {
  const v = voice.trim();
  if (
    /^en[-_]/i.test(v) ||
    (engine === "elevenlabs" && ENGLISH_VOICE_IDS.has(v))
  ) {
    return TTS_PREVIEW_EN;
  }
  return TTS_PREVIEW_ZH;
}

export function cleanTtsChoice(value: unknown): TtsRecentChoice | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const engine = typeof raw.engine === "string" ? raw.engine.trim() : "";
  if (!engine || engine.length > 64) return null;
  const voice = typeof raw.voice === "string" ? raw.voice.trim().slice(0, 256) : "";
  const choice: TtsRecentChoice = { engine, voice };
  if (typeof raw.model === "string" && raw.model.trim() && raw.model.length <= 256) {
    choice.model = raw.model.trim();
  }
  if (typeof raw.baseUrl === "string" && raw.baseUrl.trim() && raw.baseUrl.length <= 512) {
    choice.baseUrl = raw.baseUrl.trim();
  }
  if (typeof raw.resource === "string" && raw.resource.trim() && raw.resource.length <= 256) {
    choice.resource = raw.resource.trim();
  }
  return choice;
}

export function ttsChoiceKey(value: Pick<TtsRecentChoice, "engine" | "voice" | "model" | "baseUrl" | "resource">): string {
  return JSON.stringify([
    value.engine,
    value.voice || "",
    value.model || "",
    value.baseUrl || "",
    value.resource || "",
  ]);
}

export function normalizeRecentChoices(values: unknown): TtsRecentChoice[] {
  if (!Array.isArray(values)) return [];
  const out: TtsRecentChoice[] = [];
  const seen = new Set<string>();
  for (const item of values) {
    const clean = cleanTtsChoice(item);
    if (!clean) continue;
    const key = ttsChoiceKey(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_RECENT) break;
  }
  return out;
}

export function prependRecentChoice(existing: unknown, profile: TtsProfile): { list: TtsRecentChoice[]; changed: boolean } {
  const entry = cleanTtsChoice(profile);
  const current = normalizeRecentChoices(existing);
  if (!entry) return { list: current, changed: false };
  if (current[0] && ttsChoiceKey(current[0]) === ttsChoiceKey(entry)) {
    return { list: current, changed: false };
  }
  return { list: normalizeRecentChoices([entry, ...current]), changed: true };
}

export function resolveActiveTtsProfile(): TtsProfile {
  const u = unifiedSettings();
  const sub = (u?.subcast ?? {}) as Record<string, unknown>;
  const savedEngine = typeof sub.ttsEngine === "string" ? sub.ttsEngine.trim() : "";
  const savedVoice = typeof sub.ttsVoice === "string" ? sub.ttsVoice.trim() : "";
  // Upgrade legacy mismatched default (system + doubao voice) seamlessly to free Edge Neural TTS
  const isLegacyUnconfiguredDefault =
    savedEngine === "system" && savedVoice === "zh_female_vv_uranus_bigtts";
  const rawEngine = !savedEngine || isLegacyUnconfiguredDefault ? "edge" : savedEngine;
  const system = rawEngine === "system" || rawEngine === "macos";
  const engine = system ? SYSTEM_TTS_ENGINE : rawEngine;
  const preset = findTtsPreset(engine);
  const services = (sub.ttsServices as Record<string, Record<string, unknown>> | undefined) ?? {};
  const svc = services[engine] ?? services[rawEngine] ?? {};
  const voice =
    (typeof svc.voice === "string" && svc.voice.trim()) ||
    (!isLegacyUnconfiguredDefault && savedVoice) ||
    preset?.voice ||
    (system ? "" : "zh-CN-YunxiNeural");
  return {
    engine,
    voice: engine === "system" && /^(?:Tingting|Samantha|.*Neural)$/.test(voice) ? "" : voice,
    protocol: system ? "system" : (typeof svc.protocol === "string" && svc.protocol) || preset?.protocol,
    model: (typeof svc.model === "string" && svc.model) || preset?.model,
    baseUrl: (typeof svc.baseUrl === "string" && svc.baseUrl) || preset?.baseUrl,
    resource: (typeof svc.resource === "string" && svc.resource) || preset?.resource || undefined,
  };
}

export function getRecentTtsChoices(): TtsRecentChoice[] {
  const sub = (unifiedSettings()?.subcast ?? {}) as Record<string, unknown>;
  return normalizeRecentChoices(sub.ttsRecent);
}

export function findTtsPreset(engine: string) {
  const id = engine === "macos" ? "system" : engine;
  return unifiedSettings()?.ttsPresets?.find((p) => p.id === id || p.id === engine);
}

export function isTtsEngineReady(engine: string): boolean {
  if (engine === "edge" || engine === "macos" || engine === "system" || engine === "local") {
    return true;
  }
  const preset = findTtsPreset(engine);
  if (!preset) return true;
  return !preset.needsKey || Boolean(preset.hasKey);
}

export function getTtsModelOptions(engine: string, currentModel?: string): TtsModelOption[] {
  const base = TTS_VOICE_CATALOG[engine]?.models ? [...(TTS_VOICE_CATALOG[engine]?.models ?? [])] : [];
  const presetModel = findTtsPreset(engine)?.model?.trim();
  if (presetModel && !base.some((m) => m.id === presetModel)) {
    base.unshift({ id: presetModel, label: presetModel });
  }
  const cur = currentModel?.trim();
  if (cur && !base.some((m) => m.id === cur)) {
    base.unshift({ id: cur, label: cur });
  }
  return base;
}

export function engineDisplayName(engine: string): string {
  const preset = findTtsPreset(engine);
  if (preset?.name) return preset.name.split("（")[0].split("(")[0].trim();
  return TTS_ENGINE_LABELS[engine] || engine;
}

export function formatTtsVoiceLabel(
  engine: string,
  voice: string,
  macVoices: MacOsVoiceItem[] = []
): string {
  const engLabel = engineDisplayName(engine);
  if (!voice) return `${engLabel} · 默认`;
  if (engine === "macos" || engine === "system") {
    const found = macVoices.find((v) => v.id === voice || v.name === voice);
    if (found?.friendlyName) {
      return found.friendlyName.slice(0, 18);
    }
    const short = (found?.name || voice).replace(/\s*\((Enhanced|Premium|Compact)\)/i, "").trim();
    return `${engLabel} · ${short.slice(0, 14)}`;
  }
  const cat = TTS_VOICE_CATALOG[engine];
  const found = cat?.voices.find((v) => v.id === voice);
  if (found) {
    const short = found.label.split("（")[0].split("(")[0].trim();
    return `${engLabel} · ${short.slice(0, 14)}`;
  }
  const fallback = voice.split(/[:/.]/).pop() || voice;
  return `${engLabel} · ${fallback.slice(0, 14)}`;
}

export async function persistTtsProfile(profile: TtsProfile, opts?: { rate?: number }): Promise<void> {
  const u = unifiedSettings();
  if (!u) return;
  const prevServices = (u.subcast.ttsServices as Record<string, Record<string, unknown>>) ?? {};
  const nextSubcast: Record<string, unknown> = {
    ...u.subcast,
    ttsEngine: profile.engine,
    ttsVoice: profile.voice,
    ttsServices: {
      ...prevServices,
      [profile.engine]: {
        ...(prevServices[profile.engine] ?? {}),
        voice: profile.voice,
        ...(profile.model ? { model: profile.model } : {}),
        ...(profile.baseUrl ? { baseUrl: profile.baseUrl } : {}),
        ...(profile.resource ? { resource: profile.resource } : {}),
      },
    },
  };
  const hasRate = typeof opts?.rate === "number" && opts.rate >= 0.5 && opts.rate <= 2;
  if (hasRate) nextSubcast.ttsRate = opts!.rate;
  // 朗读优先读取 sip.readRate，设置页改语速时一并写入，避免两处语速互相遮挡。
  const saved = await sipApi.saveSettings(
    hasRate && u.sip
      ? { subcast: nextSubcast, sip: { ...u.sip, readRate: opts!.rate } }
      : { subcast: nextSubcast }
  );
  unifiedSettings.set(saved);
}

export async function persistRecentTtsChoices(list: TtsRecentChoice[]): Promise<void> {
  const u = unifiedSettings();
  if (!u) return;
  const saved = await sipApi.saveSettings({
    subcast: {
      ...u.subcast,
      ttsRecent: normalizeRecentChoices(list),
    },
  });
  unifiedSettings.set(saved);
}
