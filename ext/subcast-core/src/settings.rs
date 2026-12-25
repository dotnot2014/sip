//! [INPUT]: 内置配置和已保存的偏好。
//! [OUTPUT]: 解析语音、模型与插图默认风格，向桌面端和命令行提供一致的设置。
//! [POS]: 读取与写回配置。图像生成由调用方发起。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{agents, cloud, ctx::CoreCtx, llm, ops, speech};
use anyhow::{anyhow, Result};
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProviderPreset {
    pub id: &'static str,
    pub name: &'static str,
    pub group: &'static str,
    pub protocol: &'static str,
    pub base_url: &'static str,
    pub model: &'static str,
    pub needs_key: bool,
    pub models: &'static [&'static str],
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AsrServicePreset {
    pub id: &'static str,
    pub name: &'static str,
    pub protocol: &'static str,
    pub base_url: &'static str,
    pub model: &'static str,
    pub needs_key: bool,
    pub chunk_secs: f64,
    pub models: &'static [&'static str],
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TtsServicePreset {
    pub id: &'static str,
    pub name: &'static str,
    pub group: &'static str,
    pub protocol: &'static str,
    pub base_url: &'static str,
    pub model: &'static str,
    pub voice: &'static str,
    pub resource: Option<&'static str>,
    pub needs_key: bool,
}

pub const CHATGPT_FALLBACK_MODELS: &[&str] = &["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6-luna"];

// i18n-ignore-start (mirrored from src/lib/settings.ts presets)
pub const PROVIDER_PRESETS: &[ProviderPreset] = &[
    ProviderPreset { id: "chatgpt", name: "ChatGPT（账号登录）", group: "account", protocol: "chatgpt-siwc", base_url: "https://api.openai.com/v1", model: "gpt-6.3-astra", needs_key: true, models: &["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6-luna", "gpt-6.1-terra"] },
    ProviderPreset { id: "deepseek", name: "DeepSeek", group: "provider", protocol: "openai", base_url: "https://api.deepseek.com/v1", model: "deepseek-flash", needs_key: true, models: &["deepseek-flash", "deepseek-v4-pro"] },
    ProviderPreset { id: "siliconflow", name: "硅基流动", group: "relay", protocol: "openai", base_url: "https://api.siliconflow.cn/v1", model: "deepseek-ai/deepseek-v4-flash", needs_key: true, models: &["deepseek-ai/deepseek-v4-flash", "deepseek-ai/deepseek-v4-pro"] },
    ProviderPreset { id: "tokendance", name: "TokenDance", group: "relay", protocol: "openai", base_url: "https://tokendance.space/gateway/v1", model: "deepseek-v4-flash", needs_key: true, models: &["deepseek-v4-flash", "qwen3.8-flash", "kimi-k3"] },
    ProviderPreset { id: "openrouter", name: "OpenRouter", group: "relay", protocol: "openai", base_url: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-5.5", needs_key: true, models: &["anthropic/claude-sonnet-5.5"] },
    ProviderPreset { id: "opencode-go", name: "OpenCode Go", group: "relay", protocol: "openai", base_url: "https://opencode.ai/zen/go/v1", model: "deepseek-v4.1-flash", needs_key: true, models: &["deepseek-v4.1-flash", "glm-5.3-flash", "kimi-k3", "longcat-2.0", "mimo-v2.6-flash"] },
    ProviderPreset { id: "anthropic", name: "Claude（Anthropic）", group: "provider", protocol: "anthropic", base_url: "https://api.anthropic.com", model: "claude-opus-5-5", needs_key: true, models: &["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] },
    ProviderPreset { id: "openai", name: "OpenAI", group: "provider", protocol: "openai", base_url: "https://api.openai.com/v1", model: "gpt-5.6-luna", needs_key: true, models: &["gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-sol"] },
    ProviderPreset { id: "google-gemini", name: "Google Gemini", group: "provider", protocol: "openai", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-4-hydrogen", needs_key: true, models: &["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"] },
    ProviderPreset { id: "moonshot", name: "Kimi（月之暗面）", group: "provider", protocol: "openai", base_url: "https://api.moonshot.cn/v1", model: "kimi-k3", needs_key: true, models: &["kimi-k3", "kimi-k2.6"] },
    ProviderPreset { id: "zhipu", name: "智谱 GLM", group: "provider", protocol: "openai", base_url: "https://open.bigmodel.cn/api/paas/v4", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "qwen-cn", name: "通义千问（百炼）", group: "provider", protocol: "openai", base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "doubao", name: "豆包（火山方舟）", group: "provider", protocol: "openai", base_url: "https://ark.cn-beijing.volces.com/api/v3", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "minimax-cn", name: "MiniMax", group: "provider", protocol: "openai", base_url: "https://api.minimaxi.com/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "stepfun", name: "阶跃星辰", group: "provider", protocol: "openai", base_url: "https://api.stepfun.com/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "qianfan", name: "百度千帆", group: "provider", protocol: "openai", base_url: "https://qianfan.baidubce.com/v2", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "hunyuan", name: "腾讯混元", group: "provider", protocol: "openai", base_url: "https://api.hunyuan.cloud.tencent.com/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "mimo", name: "小米 MiMo", group: "provider", protocol: "openai", base_url: "https://api.xiaomimimo.com/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "xai", name: "xAI", group: "provider", protocol: "openai", base_url: "https://api.x.ai/v1", model: "grok-4.5", needs_key: true, models: &["grok-4.5", "grok-4.3"] },
    ProviderPreset { id: "mistral", name: "Mistral", group: "provider", protocol: "openai", base_url: "https://api.mistral.ai/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "groq", name: "Groq", group: "provider", protocol: "openai", base_url: "https://api.groq.com/openai/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "perplexity", name: "Perplexity", group: "provider", protocol: "openai", base_url: "https://api.perplexity.ai", model: "sonar", needs_key: true, models: &["sonar", "sonar-pro"] },
    ProviderPreset { id: "nvidia", name: "NVIDIA", group: "provider", protocol: "openai", base_url: "https://integrate.api.nvidia.com/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "together", name: "Together AI", group: "provider", protocol: "openai", base_url: "https://api.together.xyz/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "fireworks", name: "Fireworks AI", group: "provider", protocol: "openai", base_url: "https://api.fireworks.ai/inference/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "cerebras", name: "Cerebras", group: "provider", protocol: "openai", base_url: "https://api.cerebras.ai/v1", model: "", needs_key: true, models: &[] },
    ProviderPreset { id: "bilibili", name: "B 站翻译（免费）", group: "provider", protocol: "openai", base_url: "https://index-translate.bilibili.com/v1", model: "Index-Translate-35B-A3B", needs_key: false, models: &["Index-Translate-35B-A3B"] },
    ProviderPreset { id: "ollama", name: "Ollama", group: "local", protocol: "openai", base_url: "http://127.0.0.1:11434/v1", model: "qwen3.5", needs_key: false, models: &["qwen3.5", "gemma4", "gpt-oss:20b"] },
    ProviderPreset { id: "lmstudio", name: "LM Studio", group: "local", protocol: "openai", base_url: "http://127.0.0.1:1234/v1", model: "", needs_key: false, models: &[] },
    ProviderPreset { id: "magpie", name: "Magpie", group: "local", protocol: "openai", base_url: "http://127.0.0.1:3425/v1", model: "", needs_key: false, models: &[] },
    ProviderPreset { id: "custom", name: "其他（OpenAI 兼容）", group: "provider", protocol: "openai", base_url: "", model: "", needs_key: true, models: &[] },
];

pub const ASR_PRESETS: &[AsrServicePreset] = &[
    AsrServicePreset { id: "doubao", name: "豆包语音（极速版）", protocol: "doubao", base_url: "https://openspeech.bytedance.com/api/v3", model: "bigmodel", needs_key: true, chunk_secs: 300.0, models: &["bigmodel"] },
    AsrServicePreset { id: "deepseek", name: "DeepSeek", protocol: "deepseek", base_url: "https://api.deepseek.com", model: "asr", needs_key: true, chunk_secs: 60.0, models: &["asr"] },
    AsrServicePreset { id: "siliconflow", name: "硅基流动", protocol: "openai", base_url: "https://api.siliconflow.cn/v1", model: "Qwen/Qwen3-ASR-1.7B", needs_key: true, chunk_secs: 20.0, models: &["Qwen/Qwen3-ASR-1.7B", "FunAudioLLM/SenseVoiceSmall", "XingChenAGI/XingChenASR-V3.2"] },
    AsrServicePreset { id: "groq", name: "Groq", protocol: "openai", base_url: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", needs_key: true, chunk_secs: 600.0, models: &["whisper-large-v3-turbo", "whisper-large-v3"] },
    AsrServicePreset { id: "openai", name: "OpenAI", protocol: "openai", base_url: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe", needs_key: true, chunk_secs: 600.0, models: &["whisper-1", "gpt-4o-mini-transcribe", "gpt-4o-transcribe"] },
    AsrServicePreset { id: "glm", name: "智谱 GLM-ASR", protocol: "openai", base_url: "https://open.bigmodel.cn/api/paas/v4", model: "glm-asr-2512", needs_key: true, chunk_secs: 25.0, models: &["glm-asr-2512"] },
    AsrServicePreset { id: "stepfun", name: "阶跃星辰", protocol: "openai", base_url: "https://api.stepfun.com/v1", model: "stepaudio-2.5-asr", needs_key: true, chunk_secs: 20.0, models: &["stepaudio-2.5-asr", "step-asr"] },
    AsrServicePreset { id: "local-server", name: "本机识别服务", protocol: "openai", base_url: "http://127.0.0.1:8765/v1", model: "Qwen/Qwen3-ASR-0.6B", needs_key: false, chunk_secs: 60.0, models: &["Qwen/Qwen3-ASR-0.6B", "whisper-1"] },
];

pub const TTS_PRESETS: &[TtsServicePreset] = &[
    TtsServicePreset { id: "system", name: "系统语音", group: "local", protocol: "system", base_url: "", model: "", voice: "", resource: None, needs_key: false },
    TtsServicePreset { id: "local", name: "本地语音", group: "local", protocol: "local", base_url: "", model: "melo", voice: "zf_001", resource: None, needs_key: false },
    TtsServicePreset { id: "doubao", name: "豆包语音", group: "cloud", protocol: "doubao", base_url: "https://openspeech.bytedance.com/api/v3/tts/unidirectional", model: "seed-tts-2.0", voice: "zh_female_vv_uranus_bigtts", resource: Some("seed-tts-2.0"), needs_key: true },
    TtsServicePreset { id: "deepseek", name: "DeepSeek", group: "cloud", protocol: "deepseek", base_url: "https://api.deepseek.com", model: "", voice: "stella", resource: None, needs_key: true },
    TtsServicePreset { id: "mimo", name: "小米 MiMo", group: "cloud", protocol: "mimo", base_url: "https://api.xiaomimimo.com/v1", model: "mimo-v2.5-tts", voice: "mimo_default", resource: None, needs_key: true },
    TtsServicePreset { id: "qwen", name: "通义 Qwen-TTS", group: "cloud", protocol: "qwen", base_url: "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation", model: "qwen3-tts-flash", voice: "Cherry", resource: None, needs_key: true },
    TtsServicePreset { id: "openai", name: "OpenAI", group: "cloud", protocol: "openai", base_url: "https://api.openai.com/v1", model: "gpt-4o-mini-tts", voice: "alloy", resource: None, needs_key: true },
    TtsServicePreset { id: "edge", name: "Edge 在线语音", group: "cloud", protocol: "edge", base_url: "", model: "", voice: "zh-CN-YunxiNeural", resource: None, needs_key: false },
    TtsServicePreset { id: "siliconflow", name: "硅基流动", group: "cloud", protocol: "openai", base_url: "https://api.siliconflow.cn/v1", model: "FunAudioLLM/CosyVoice2-0.5B", voice: "anna", resource: None, needs_key: true },
    TtsServicePreset { id: "minimax", name: "MiniMax", group: "cloud", protocol: "minimax", base_url: "https://api.minimaxi.com/v1", model: "speech-02-hd", voice: "male-qn-qingse", resource: None, needs_key: true },
    TtsServicePreset { id: "elevenlabs", name: "ElevenLabs", group: "cloud", protocol: "elevenlabs", base_url: "https://api.elevenlabs.io/v1", model: "eleven_multilingual_v2", voice: "JBFqnCBsd6RMkjVDRZzb", resource: None, needs_key: true },
    TtsServicePreset { id: "custom", name: "其他（OpenAI 兼容）", group: "cloud", protocol: "openai", base_url: "http://127.0.0.1:8880/v1", model: "tts-1", voice: "alloy", resource: None, needs_key: false },
];
// i18n-ignore-end

pub fn defaults_json() -> Value {
    let mut providers = serde_json::Map::new();
    for p in PROVIDER_PRESETS {
        providers.insert(p.id.into(), json!({
            "id": p.id, "name": p.name, "group": p.group, "protocol": p.protocol,
            "baseUrl": p.base_url, "model": p.model, "needsKey": p.needs_key, "models": p.models
        }));
    }
    let mut cloud_asr = serde_json::Map::new();
    for a in ASR_PRESETS {
        cloud_asr.insert(a.id.into(), json!({
            "id": a.id, "name": a.name, "protocol": a.protocol, "baseUrl": a.base_url,
            "model": a.model, "needsKey": a.needs_key, "chunkSecs": a.chunk_secs, "models": a.models
        }));
    }
    let mut tts_services = serde_json::Map::new();
    for t in TTS_PRESETS {
        tts_services.insert(t.id.into(), json!({
            "id": t.id, "name": t.name, "group": t.group, "protocol": t.protocol,
            "baseUrl": t.base_url, "model": t.model, "voice": t.voice,
            "resource": t.resource, "needsKey": t.needs_key
        }));
    }
    let mut m = serde_json::Map::new();
    m.insert("providers".into(), Value::Object(providers));
    m.insert("cloudAsr".into(), Value::Object(cloud_asr));
    m.insert("ttsServices".into(), Value::Object(tts_services));
    let kvs: &[(&str, Value)] = &[
        ("defaultProvider", "deepseek".into()),
        ("defaultModel", "".into()),
        ("chatProvider", "".into()),
        ("articleProvider", "".into()),
        ("guideProvider", "".into()),
        ("chaptersProvider", "".into()),
        ("translateProvider", "".into()),
        ("proofreadProvider", "".into()),
        ("proofreadModel", "".into()),
        ("asrProofread", false.into()),
        ("imageProvider", "".into()),
        ("imageModel", "".into()),
        ("imageSize", "1:1".into()),
        ("imageStyle", "swiss_editorial".into()),
        ("imageCustomBaseUrl", "".into()),
        ("translateMode", "auto".into()),
        ("freeTranslateEngine", "auto".into()),
        ("onboarded", false.into()),
        ("proxy", "".into()),
        ("asrModel", "qwen3-asr".into()),
        ("asrLanguage", "auto".into()),
        ("mirrorFirst", true.into()),
        ("autoTranslate", true.into()),
        ("translateQuality", "fast".into()),
        ("useShowNotes", true.into()),
        ("subtitleMode", "bilingual".into()),
        ("playbackRate", 1.0.into()),
        ("asrEngine", "local".into()),
        ("asrAlign", true.into()),
        ("ttsEngine", "edge".into()),
        ("ttsRate", 1.0.into()),
        ("ttsVoice", "zh-CN-YunxiNeural".into()),
        ("ttsResource", "seed-tts-2.0".into()),
        ("chatModel", "".into()),
        ("articleModel", "".into()),
        ("guideModel", "".into()),
        ("chaptersModel", "".into()),
        ("translateModel", "".into()),
        ("cliMaxConcurrency", 3.into()),
        ("aiConfigUpdatedAt", 0.into()),
        ("chatPrompt", "".into()),
        ("chatPromptOn", true.into()),
        ("quickPrompts", Value::Null),
        ("uiLang", "auto".into()),
        ("youtubePromo", true.into()),
        ("translateShowNames", false.into()),
        ("autoUpdate", true.into()),
        ("homeBannerHidden", false.into()),
        ("sideCurated", true.into()),
        ("learnOn", false.into()),
        ("learnLevel", "cet6".into()),
        ("learnMark", true.into()),
        ("learnCard", true.into()),
        ("learnAi", true.into()),
        ("learnSide", true.into()),
        ("learnDaily", 20.into()),
        ("learnRemind", false.into()),
        ("learnSounds", true.into()),
        ("learnPauseCard", false.into()),
        ("learnAsked", false.into()),
    ];
    for (k, v) in kvs {
        m.insert((*k).into(), v.clone());
    }
    m.insert("shareTranscripts".into(), true.into());
    m.insert("sync".into(), json!({
        "cloudEnabled": false,
        "cloudUrl": "",
        "icloudEnabled": false,
        "icloudDir": "",
        "webdavEnabled": false,
        "webdavUrl": "",
        "webdavPath": "/SubCast",
        "webdavUsername": "",
        "autoSync": true,
        "syncProgress": true,
        "syncContent": true,
        "syncAiConfig": true,
        "syncApiKeys": false
    }));
    Value::Object(m)
}

fn merge_json(base: &mut Value, overlay: &Value) {
    match (base, overlay) {
        (Value::Object(b), Value::Object(o)) => {
            for (k, v) in o {
                match b.get_mut(k) {
                    Some(existing) if existing.is_object() && v.is_object() => merge_json(existing, v),
                    _ => { b.insert(k.clone(), v.clone()); }
                }
            }
        }
        (b, o) if !o.is_null() => *b = o.clone(),
        _ => {}
    }
}

pub fn load_effective(ctx: &CoreCtx) -> Result<Value> {
    let mut base = defaults_json();
    let stored = ops::get_settings(ctx)?;
    if !stored.is_null() {
        merge_json(&mut base, &stored);
    }
    Ok(base)
}

pub fn get_path<'a>(val: &'a Value, path: &str) -> Option<&'a Value> {
    let mut cur = val;
    for seg in path.split('.').filter(|s| !s.is_empty()) {
        cur = cur.get(seg)?;
    }
    Some(cur)
}

pub fn set_path(val: &mut Value, path: &str, new_val: Value) -> Result<()> {
    let segs: Vec<&str> = path.split('.').filter(|s| !s.is_empty()).collect();
    if segs.is_empty() {
        return Err(anyhow!("empty setting path")); // i18n-ignore
    }
    let mut cur = val;
    for &seg in &segs[..segs.len() - 1] {
        if !cur.is_object() {
            *cur = json!({});
        }
        let map = cur.as_object_mut().unwrap();
        if !map.contains_key(seg) || !map[seg].is_object() {
            map.insert(seg.to_string(), json!({}));
        }
        cur = map.get_mut(seg).unwrap();
    }
    if !cur.is_object() {
        *cur = json!({});
    }
    cur.as_object_mut().unwrap().insert(segs[segs.len() - 1].to_string(), new_val);
    Ok(())
}

pub fn parse_cli_value(raw: &str) -> Value {
    let trimmed = raw.trim();
    if trimmed == "true" { return Value::Bool(true); }
    if trimmed == "false" { return Value::Bool(false); }
    if trimmed == "null" { return Value::Null; }
    if (trimmed.starts_with('{') && trimmed.ends_with('}'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'))
        || (trimmed.starts_with('"') && trimmed.ends_with('"'))
    {
        if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
            return v;
        }
    }
    if let Ok(i) = trimmed.parse::<i64>() {
        return Value::Number(i.into());
    }
    if let Ok(f) = trimmed.parse::<f64>() {
        if let Some(n) = serde_json::Number::from_f64(f) {
            return Value::Number(n);
        }
    }
    Value::String(raw.to_string())
}

pub fn normalize_model_id(provider_id: &str, base_url: &str, model: &str) -> String {
    let trimmed = model.trim();
    let is_gemini = provider_id == "google-gemini"
        || base_url.to_ascii_lowercase().contains("generativelanguage.googleapis.com");
    if is_gemini {
        trimmed.strip_prefix("models/").unwrap_or(trimmed).to_string()
    } else {
        trimmed.to_string()
    }
}

#[derive(Clone, Debug)]
pub struct ResolvedProvider {
    pub provider: llm::Provider,
    pub group: String,
    pub needs_key: bool,
}

fn resolve_id_from_settings(
    s: &Value,
    id: &str,
    model_override: Option<&str>,
    effort_override: Option<&str>,
) -> Option<ResolvedProvider> {
    if let Some(kind_name) = id.strip_prefix("cli-") {
        if agents::Kind::parse(kind_name).is_some() {
            let p = &s["providers"][id];
            let model = model_override
                .filter(|m| !m.is_empty())
                .or_else(|| p["model"].as_str().filter(|m| !m.is_empty()))
                .unwrap_or("")
                .to_string();
            let effort = effort_override
                .filter(|e| !e.is_empty())
                .or_else(|| p["effort"].as_str().filter(|e| !e.is_empty()))
                .map(str::to_string);
            return Some(ResolvedProvider {
                provider: llm::Provider {
                    id: id.to_string(),
                    protocol: "cli".into(),
                    base_url: String::new(),
                    model,
                    effort,
                },
                group: "cli".into(),
                needs_key: false,
            });
        }
    }
    let preset = PROVIDER_PRESETS.iter().find(|x| x.id == id);
    let p = &s["providers"][id];
    if p.is_object() {
        let protocol = p["protocol"]
            .as_str()
            .filter(|x| !x.trim().is_empty())
            .or_else(|| preset.map(|pr| pr.protocol))
            .unwrap_or("openai")
            .to_string();
        let base_url = p["baseUrl"]
            .as_str()
            .filter(|x| !x.trim().is_empty())
            .or_else(|| preset.map(|pr| pr.base_url))
            .unwrap_or("")
            .to_string();
        let group = p["group"]
            .as_str()
            .filter(|x| !x.trim().is_empty())
            .or_else(|| preset.map(|pr| pr.group))
            .unwrap_or("provider")
            .to_string();
        let raw_model = pick_compatible_model(
            id,
            &protocol,
            &base_url,
            &group,
            &[
                model_override.filter(|m| !m.is_empty()),
                p["model"].as_str().filter(|m| !m.is_empty()),
                preset.map(|pr| pr.model),
            ],
        );
        let model = normalize_model_id(id, &base_url, raw_model);
        let effort = effort_override
            .filter(|e| !e.is_empty())
            .or_else(|| p["effort"].as_str().filter(|e| !e.is_empty()))
            .map(str::to_string);
        let needs_key = p["needsKey"]
            .as_bool()
            .unwrap_or_else(|| preset.map(|pr| pr.needs_key).unwrap_or(group != "local"));
        if protocol == "cli" || !base_url.is_empty() || !model.is_empty() {
            return Some(ResolvedProvider {
                provider: llm::Provider { id: id.to_string(), protocol, base_url, model, effort },
                group,
                needs_key,
            });
        }
    }
    if let Some(preset) = preset {
        let raw_model = pick_compatible_model(
            preset.id,
            preset.protocol,
            preset.base_url,
            preset.group,
            &[model_override.filter(|m| !m.is_empty()), Some(preset.model)],
        );
        return Some(ResolvedProvider {
            provider: llm::Provider {
                id: preset.id.into(),
                protocol: preset.protocol.into(),
                base_url: preset.base_url.into(),
                model: normalize_model_id(preset.id, preset.base_url, raw_model),
                effort: effort_override.filter(|e| !e.is_empty()).map(str::to_string),
            },
            group: preset.group.into(),
            needs_key: preset.needs_key,
        });
    }
    None
}

pub fn provider_ready(r: &ResolvedProvider) -> bool {
    if r.provider.protocol == "cli" {
        let kind = agents::Kind::parse(r.provider.id.trim_start_matches("cli-"));
        return kind.and_then(agents::path_of).is_some();
    }
    !r.provider.model.is_empty()
        && !r.provider.base_url.is_empty()
        && (!r.needs_key || llm::get_key(&r.provider.id).is_some_and(|k| !k.is_empty()))
}

/// Guards official single-vendor endpoints (ChatGPT/Codex, OpenAI, Anthropic, Google Gemini, DeepSeek)
/// against stale foreign-vendor model IDs left over after switching providers or inheriting global defaults.
/// Open relays / aggregators / local / custom gateways accept any model ID.
pub fn is_model_compatible_with_provider(
    id: &str,
    protocol: &str,
    base_url: &str,
    group: &str,
    model: &str,
) -> bool {
    let m = model.trim().to_ascii_lowercase();
    if m.is_empty() {
        return false;
    }
    if matches!(group, "relay" | "local")
        || matches!(
            id,
            "openrouter" | "siliconflow" | "tokendance" | "opencode-go" | "ollama" | "magpie"
        )
        || id.starts_with("custom")
    {
        return true;
    }
    // Strip optional vendor prefix like "google/gemini-..." when inspecting model family
    let tail = m.rsplit('/').next().unwrap_or(&m);
    let url = base_url.to_ascii_lowercase();

    let is_openai_family = tail.starts_with("gpt-")
        || tail.starts_with("o1")
        || tail.starts_with("o3")
        || tail.starts_with("o4")
        || tail.starts_with("codex")
        || tail.starts_with("chatgpt-");
    let is_claude_family = tail.starts_with("claude-");
    let is_gemini_family = tail.starts_with("gemini-") || tail.starts_with("gemma-");
    let is_deepseek_family = tail.starts_with("deepseek-");
    let is_other_cn_family = tail.starts_with("qwen")
        || tail.starts_with("glm-")
        || tail.starts_with("kimi-")
        || tail.starts_with("moonshot-")
        || tail.starts_with("minimax-")
        || tail.starts_with("doubao-")
        || tail.starts_with("abab");

    if id == "chatgpt" || protocol == "chatgpt-siwc" || id == "cli-codex" {
        return is_openai_family;
    }
    if id == "openai" || url.contains("api.openai.com") {
        return !(is_claude_family || is_gemini_family || is_deepseek_family || is_other_cn_family);
    }
    if id == "anthropic" || protocol == "anthropic" || id == "cli-claude" || url.contains("api.anthropic.com") {
        return !(is_openai_family || is_gemini_family || is_deepseek_family || is_other_cn_family);
    }
    if id == "google-gemini" || id == "cli-gemini" || url.contains("generativelanguage.googleapis.com") {
        return !(is_openai_family || is_claude_family || is_deepseek_family || is_other_cn_family);
    }
    if id == "deepseek" || url.contains("api.deepseek.com") {
        return !(is_openai_family || is_claude_family || is_gemini_family || is_other_cn_family);
    }
    true
}

fn pick_compatible_model<'a>(
    id: &str,
    protocol: &str,
    base_url: &str,
    group: &str,
    candidates: &[Option<&'a str>],
) -> &'a str {
    for cand in candidates.iter().flatten() {
        let trimmed = cand.trim();
        if !trimmed.is_empty() && is_model_compatible_with_provider(id, protocol, base_url, group, trimmed) {
            return trimmed;
        }
    }
    candidates
        .iter()
        .rev()
        .flatten()
        .map(|s| s.trim())
        .find(|s| !s.is_empty())
        .unwrap_or("")
}

fn is_lightweight_auxiliary_task(task_provider_key: &str) -> bool {
    matches!(
        task_provider_key,
        "translateProvider" | "bilingualProvider" | "titleProvider" | "chaptersProvider" | "proofreadProvider"
    )
}

fn is_heavy_effort(level: &str) -> bool {
    matches!(
        level.trim().to_ascii_lowercase().as_str(),
        "xhigh" | "high" | "max" | "heavy" | "very_high"
    )
}

/// Picks the lightest safe effort ("low" > "medium", never "minimal") when a lightweight
/// auxiliary task inherits or falls back to a provider configured with a heavy reasoning budget.
fn clamp_auxiliary_effort(
    s: &Value,
    provider_id: &str,
    model_id: &str,
    effort: Option<String>,
) -> Option<String> {
    let cur = effort?;
    if !is_heavy_effort(&cur) {
        return Some(cur);
    }
    if let Some(arr) = s["providers"][provider_id]["modelEfforts"][model_id].as_array() {
        let levels: Vec<&str> = arr.iter().filter_map(|v| v.as_str()).collect();
        if let Some(low) = levels.iter().find(|l| l.eq_ignore_ascii_case("low")) {
            return Some((*low).to_string());
        }
        if let Some(med) = levels.iter().find(|l| l.eq_ignore_ascii_case("medium")) {
            return Some((*med).to_string());
        }
    }
    Some("low".to_string())
}

fn resolve_task_provider(
    s: &Value,
    task_provider_key: &str,
    task_model_key: &str,
    id_override: Option<&str>,
    model_override: Option<&str>,
) -> Option<ResolvedProvider> {
    let explicit_def = s["defaultProvider"].as_str().filter(|x| !x.is_empty());
    let def_p = explicit_def
        .or_else(|| s["chatProvider"].as_str().filter(|x| !x.is_empty()))
        .unwrap_or("deepseek");
    let def_m = if explicit_def.is_some() {
        s["defaultModel"].as_str().filter(|x| !x.is_empty())
    } else {
        s["defaultModel"]
            .as_str()
            .filter(|x| !x.is_empty())
            .or_else(|| s["chatModel"].as_str().filter(|x| !x.is_empty()))
    };
    let def_e = if explicit_def.is_some() {
        s["defaultEffort"].as_str().filter(|x| !x.is_empty())
    } else {
        s["defaultEffort"]
            .as_str()
            .filter(|x| !x.is_empty())
            .or_else(|| s["chatEffort"].as_str().filter(|x| !x.is_empty()))
    };
    let task_p = if task_provider_key.is_empty() {
        None
    } else {
        s[task_provider_key].as_str().filter(|x| !x.is_empty())
    };
    let task_effort_key = task_provider_key
        .strip_suffix("Provider")
        .map(|prefix| format!("{prefix}Effort"));
    let id = id_override
        .filter(|x| !x.is_empty())
        .or(task_p)
        .unwrap_or(def_p);
    let model = if id_override.is_none() {
        model_override
            .filter(|x| !x.is_empty())
            .or_else(|| {
                if task_model_key.is_empty() {
                    None
                } else {
                    s[task_model_key].as_str().filter(|x| !x.is_empty())
                }
            })
            .or_else(|| if task_p.is_none() { def_m } else { None })
    } else {
        model_override
    };
    let explicit_task_effort = if id_override.is_none() {
        task_effort_key
            .as_deref()
            .and_then(|k| s[k].as_str().filter(|x| !x.is_empty()))
    } else {
        None
    };
    let effort = if id_override.is_none() {
        explicit_task_effort.or_else(|| if task_p.is_none() { def_e } else { None })
    } else {
        None
    };
    let clamp_aux = is_lightweight_auxiliary_task(task_provider_key) && explicit_task_effort.is_none();
    let mut resolved = resolve_id_from_settings(s, id, model, effort);
    if id_override.filter(|x| !x.is_empty()).is_none()
        && task_p.is_some()
        && id != def_p
        && resolved.as_ref().is_none_or(|r| !provider_ready(r))
    {
        if let Some(mut def_res) = resolve_id_from_settings(s, def_p, def_m, def_e) {
            if provider_ready(&def_res) {
                if clamp_aux {
                    def_res.provider.effort = clamp_auxiliary_effort(
                        s,
                        &def_res.provider.id,
                        &def_res.provider.model,
                        def_res.provider.effort.take(),
                    );
                }
                return Some(def_res);
            }
        }
    }
    if clamp_aux {
        if let Some(ref mut r) = resolved {
            r.provider.effort = clamp_auxiliary_effort(
                s,
                &r.provider.id,
                &r.provider.model,
                r.provider.effort.take(),
            );
        }
    }
    resolved
}

pub fn resolve_default_provider(ctx: &CoreCtx, id_override: Option<&str>, model_override: Option<&str>) -> Result<ResolvedProvider> {
    let s = load_effective(ctx)?;
    resolve_task_provider(&s, "", "", id_override, model_override)
        .ok_or_else(|| anyhow!("请先在设置里连接 AI 模型"))
}

pub fn resolve_chat_provider(ctx: &CoreCtx, id_override: Option<&str>, model_override: Option<&str>) -> Result<ResolvedProvider> {
    let s = load_effective(ctx)?;
    resolve_task_provider(&s, "chatProvider", "chatModel", id_override, model_override)
        .ok_or_else(|| anyhow!("请先在设置里连接 AI 模型"))
}

pub fn resolve_article_provider(ctx: &CoreCtx, id_override: Option<&str>, model_override: Option<&str>) -> Result<ResolvedProvider> {
    let s = load_effective(ctx)?;
    resolve_task_provider(&s, "articleProvider", "articleModel", id_override, model_override)
        .ok_or_else(|| anyhow!("请先在设置里连接 AI 模型"))
}

pub fn resolve_guide_provider(ctx: &CoreCtx, id_override: Option<&str>, model_override: Option<&str>) -> Result<ResolvedProvider> {
    let s = load_effective(ctx)?;
    resolve_task_provider(&s, "guideProvider", "guideModel", id_override, model_override)
        .ok_or_else(|| anyhow!("请先在设置里连接 AI 模型"))
}

pub fn resolve_chapters_provider(ctx: &CoreCtx, id_override: Option<&str>, model_override: Option<&str>) -> Result<ResolvedProvider> {
    let s = load_effective(ctx)?;
    resolve_task_provider(&s, "chaptersProvider", "chaptersModel", id_override, model_override)
        .ok_or_else(|| anyhow!("请先在设置里连接 AI 模型"))
}

pub fn resolve_translate_provider(ctx: &CoreCtx, id_override: Option<&str>, model_override: Option<&str>) -> Option<ResolvedProvider> {
    let s = load_effective(ctx).ok()?;
    resolve_task_provider(&s, "translateProvider", "translateModel", id_override, model_override)
}

pub fn resolve_proofread_provider(ctx: &CoreCtx, id_override: Option<&str>, model_override: Option<&str>) -> Result<ResolvedProvider> {
    let s = load_effective(ctx)?;
    resolve_task_provider(&s, "proofreadProvider", "proofreadModel", id_override, model_override)
        .ok_or_else(|| anyhow!("请先在设置里连接 AI 模型"))
}

pub fn resolve_cloud_asr(ctx: &CoreCtx, engine_id: Option<&str>, model_override: Option<&str>) -> Result<Option<cloud::CloudAsr>> {
    let s = load_effective(ctx)?;
    let engine = engine_id
        .filter(|x| !x.is_empty())
        .or_else(|| s["asrEngine"].as_str())
        .unwrap_or("local");
    if engine == "local" {
        return Ok(None);
    }
    let obj = &s["cloudAsr"][engine];
    if !obj.is_object() {
        return Err(anyhow!("未知的云端语音识别服务：{engine}")); // i18n-ignore
    }
    let mut cfg: cloud::CloudAsr = serde_json::from_value(obj.clone())?;
    if let Some(m) = model_override.filter(|m| !m.is_empty()) {
        cfg.model = m.to_string();
    }
    Ok(Some(cfg))
}

pub fn resolve_tts_request(
    ctx: &CoreCtx,
    text: &str,
    engine_override: Option<&str>,
    voice_override: Option<&str>,
    rate_override: Option<f64>,
    model_override: Option<&str>,
) -> Result<speech::TtsRequest> {
    let s = load_effective(ctx)?;
    let engine = engine_override
        .filter(|x| !x.is_empty())
        .or_else(|| s["ttsEngine"].as_str())
        .unwrap_or("system");
    let svc = &s["ttsServices"][engine];
    if !svc.is_object() {
        return Err(anyhow!("未知的朗读引擎：{engine}")); // i18n-ignore
    }
    let protocol = svc["protocol"].as_str().unwrap_or(engine).to_string();
    let voice = voice_override
        .filter(|v| !v.is_empty())
        .or_else(|| svc["voice"].as_str())
        .unwrap_or("")
        .to_string();
    let wanted_rate = rate_override.or_else(|| s["ttsRate"].as_f64()).unwrap_or(1.0);
    let rate = if protocol == "deepseek" { 1.0 } else { wanted_rate };
    Ok(speech::TtsRequest {
        engine: engine.to_string(),
        protocol,
        base_url: svc["baseUrl"].as_str().filter(|x| !x.is_empty()).map(String::from),
        model: model_override
            .filter(|x| !x.is_empty())
            .or_else(|| svc["model"].as_str().filter(|x| !x.is_empty()))
            .map(String::from),
        voice,
        resource: svc["resource"].as_str().filter(|x| !x.is_empty()).map(String::from),
        text: text.to_string(),
        rate: Some(rate),
        needs_key: svc["needsKey"].as_bool(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn get_and_set_path_preserves_unknown_fields() {
        let mut v = json!({ "proxy": "", "customGuiFlag": { "nested": 42 } });
        set_path(&mut v, "providers.openai.model", Value::String("gpt-5".into())).unwrap();
        assert_eq!(get_path(&v, "providers.openai.model").unwrap(), &json!("gpt-5"));
        assert_eq!(get_path(&v, "customGuiFlag.nested").unwrap(), &json!(42));
    }

    #[test]
    fn google_gemini_defaults_to_gemini_4_and_strips_models_prefix() {
        let preset = PROVIDER_PRESETS.iter().find(|p| p.id == "google-gemini").unwrap();
        assert_eq!(preset.model, "gemini-4-hydrogen");
        assert_eq!(preset.models, &["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"]);
        assert_eq!(normalize_model_id("google-gemini", preset.base_url, "models/gemini-4-neon"), "gemini-4-neon");
        assert_eq!(normalize_model_id("openrouter", "https://openrouter.ai/api/v1", "models/foo"), "models/foo");
        let defs = defaults_json();
        assert_eq!(defs["cliMaxConcurrency"], 3);
    }

    #[test]
    fn task_provider_falls_back_to_ready_default_when_task_provider_has_no_key() {
        let mut provs = defaults_json()["providers"].clone();
        provs["test-no-key-cloud"] = json!({
            "id": "test-no-key-cloud",
            "name": "Test Cloud",
            "group": "provider",
            "protocol": "openai",
            "baseUrl": "https://example.invalid/v1",
            "model": "test-model",
            "needsKey": true,
            "models": ["test-model"]
        });
        let s = json!({
            "defaultProvider": "ollama",
            "defaultModel": "qwen3.5",
            "chatProvider": "test-no-key-cloud",
            "chatModel": "test-model",
            "providers": provs
        });
        let resolved = resolve_task_provider(&s, "chatProvider", "chatModel", None, None).unwrap();
        assert_eq!(resolved.provider.id, "ollama");
        assert_eq!(resolved.provider.model, "qwen3.5");
    }

    #[test]
    fn task_provider_resolves_native_effort_precedence() {
        let s = json!({
            "defaultProvider": "cli-codex",
            "defaultModel": "gpt-5.6-codex",
            "defaultEffort": "medium",
            "chatProvider": "cli-codex",
            "chatModel": "gpt-5.6-codex",
            "chatEffort": "xhigh",
            "providers": {
                "cli-codex": { "model": "gpt-5.6-codex", "effort": "low" }
            }
        });
        let chat = resolve_task_provider(&s, "chatProvider", "chatModel", None, None).unwrap();
        assert_eq!(chat.provider.effort.as_deref(), Some("xhigh"));
        let def = resolve_task_provider(&s, "", "", None, None).unwrap();
        assert_eq!(def.provider.effort.as_deref(), Some("medium"));
        let s_provider_only = json!({
            "defaultProvider": "cli-codex",
            "providers": { "cli-codex": { "model": "gpt-5.6-codex", "effort": "high" } }
        });
        let p_only = resolve_task_provider(&s_provider_only, "", "", None, None).unwrap();
        assert_eq!(p_only.provider.effort.as_deref(), Some("high"));
    }

    #[test]
    fn auxiliary_task_clamps_inherited_heavy_effort_but_respects_explicit_override() {
        let s = json!({
            "defaultProvider": "cli-codex",
            "defaultModel": "gpt-5.6-codex",
            "defaultEffort": "xhigh",
            "providers": {
                "cli-codex": {
                    "model": "gpt-5.6-codex",
                    "modelEfforts": {
                        "gpt-5.6-codex": ["minimal", "low", "medium", "high", "xhigh"]
                    }
                }
            }
        });
        // Inherited heavy defaultEffort is clamped to "low" (never "minimal") for lightweight translation
        let tr = resolve_task_provider(&s, "translateProvider", "translateModel", None, None).unwrap();
        assert_eq!(tr.provider.effort.as_deref(), Some("low"));
        // Chapters also clamps inherited xhigh
        let ch = resolve_task_provider(&s, "chaptersProvider", "chaptersModel", None, None).unwrap();
        assert_eq!(ch.provider.effort.as_deref(), Some("low"));
        // Deep-read / chat keeps full xhigh
        let chat = resolve_task_provider(&s, "chatProvider", "chatModel", None, None).unwrap();
        assert_eq!(chat.provider.effort.as_deref(), Some("xhigh"));

        // Explicit translateEffort override is respected
        let s_explicit = json!({
            "defaultProvider": "cli-codex",
            "defaultModel": "gpt-5.6-codex",
            "defaultEffort": "xhigh",
            "translateEffort": "high",
            "providers": {
                "cli-codex": { "model": "gpt-5.6-codex" }
            }
        });
        let tr_explicit = resolve_task_provider(&s_explicit, "translateProvider", "translateModel", None, None).unwrap();
        assert_eq!(tr_explicit.provider.effort.as_deref(), Some("high"));
    }

    #[test]
    fn partial_chatgpt_provider_inherits_preset_fields() {
        let s = json!({
            "defaultProvider": "cli-codex",
            "providers": {
                "chatgpt": { "model": "gpt-5.4" }
            }
        });
        let resolved = resolve_task_provider(&s, "chatProvider", "chatModel", Some("chatgpt"), Some("gpt-5.4")).unwrap();
        assert_eq!(resolved.provider.id, "chatgpt");
        assert_eq!(resolved.provider.protocol, "chatgpt-siwc");
        assert_eq!(resolved.provider.base_url, "https://api.openai.com/v1");
        assert_eq!(resolved.provider.model, "gpt-5.4");
    }

    #[test]
    fn rejects_foreign_vendor_stale_model_for_official_providers_but_allows_relays() {
        let s = json!({
            "defaultProvider": "chatgpt",
            "defaultModel": "gemini-4-neon-low",
            "cardsModel": "gemini-4-neon-low",
            "providers": {
                "chatgpt": { "model": "gpt-6.3-astra" },
                "openrouter": { "model": "google/gemini-4-neon-low", "group": "relay" }
            }
        });
        let cards = resolve_task_provider(&s, "cardsProvider", "cardsModel", None, None).unwrap();
        assert_eq!(cards.provider.id, "chatgpt");
        assert_eq!(cards.provider.model, "gpt-6.3-astra");

        let relay = resolve_task_provider(&s, "cardsProvider", "cardsModel", Some("openrouter"), Some("google/gemini-4-neon-low")).unwrap();
        assert_eq!(relay.provider.id, "openrouter");
        assert_eq!(relay.provider.model, "google/gemini-4-neon-low");
    }
}
