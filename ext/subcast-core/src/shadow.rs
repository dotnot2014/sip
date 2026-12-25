//! [INPUT]: microphone 独占麦克风。asr 和 cloud 转写 16 kHz 单声道语音。
//! [OUTPUT]: 提供跟读录音与打分、分段拼接。语音输入单独解析用户选择的服务。
//! [POS]: 跟读可按可用性回退。输入框只向已选服务发送口述音频。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::ctx::CoreCtx;
use crate::microphone::Capture;
use anyhow::{anyhow, Result};
use parking_lot::Mutex;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

static MIC: Mutex<Option<Capture>> = Mutex::new(None);

pub fn start(on_level: impl Fn(f32) + Send + 'static) -> Result<()> {
    let mut mic = MIC.lock();
    drop(mic.take());
    *mic = Some(Capture::shadow(on_level)?);
    Ok(())
}

pub fn stop() {
    MIC.lock().take();
}

pub fn clear() {
    if let Some(mic) = MIC.lock().as_ref() { mic.clear(); }
}

fn take() -> Option<Vec<f32>> {
    MIC.lock().as_ref().map(Capture::snapshot)
}

#[derive(Clone)]
pub enum ShadowBackend {
    Local(crate::asr::Resolved),
    Cloud(crate::cloud::CloudAsr),
}

#[derive(serde::Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ShadowStatus {
    /// "local" | "cloud" | "none"
    pub kind: &'static str,
    pub id: Option<String>,
    pub name: Option<String>,
}

const CLOUD_FALLBACK_ORDER: &[&str] = &["deepseek", "doubao", "groq", "openai", "siliconflow", "glm", "stepfun"];

static CRISPASR_LOCK: once_cell::sync::Lazy<tokio::sync::Mutex<()>> =
    once_cell::sync::Lazy::new(|| tokio::sync::Mutex::new(()));

/// The installed local model to hear with: the one picked in settings, else any other installed one.
fn pick_local(data: &Path, wanted: &str) -> Option<crate::asr::Resolved> {
    let usable = |r: &crate::asr::Resolved| {
        r.path.is_file() && (r.engine == "whisper" || crate::asr::crispasr_supported())
    };
    std::iter::once(wanted.to_string())
        .chain(crate::asr::MODELS.iter().map(|m| m.id.to_string()))
        .filter_map(|id| crate::asr::resolve(data, &id))
        .find(usable)
}

fn resolve_backend_with(
    data: &Path,
    s: &serde_json::Value,
    wanted_model: &str,
    has_key: impl Fn(&crate::cloud::CloudAsr) -> bool,
) -> Option<ShadowBackend> {
    resolve_with_policy(data, s, wanted_model, true, has_key)
}

fn resolve_with_policy(
    data: &Path,
    s: &serde_json::Value,
    wanted_model: &str,
    allow_fallback: bool,
    has_key: impl Fn(&crate::cloud::CloudAsr) -> bool,
) -> Option<ShadowBackend> {
    let asr_engine = s["asrEngine"].as_str().unwrap_or("local");
    let effective_model = if wanted_model.trim().is_empty() {
        s["asrModel"].as_str().unwrap_or("qwen3-asr")
    } else {
        wanted_model
    };
    let cloud_ready = |id: &str, explicit: bool| -> Option<crate::cloud::CloudAsr> {
        let obj = &s["cloudAsr"][id];
        if !obj.is_object() { return None; }
        let cfg: crate::cloud::CloudAsr = serde_json::from_value(obj.clone()).ok()?;
        if cfg.id != id || cfg.base_url.trim().is_empty() { return None; }
        let ok = if cfg.needs_key.unwrap_or(true) { has_key(&cfg) } else { explicit };
        ok.then_some(cfg)
    };

    if !allow_fallback {
        return match asr_engine {
            "local" | "" => pick_local(data, effective_model).map(ShadowBackend::Local),
            id => cloud_ready(id, true).map(ShadowBackend::Cloud),
        };
    }

    if asr_engine != "local" {
        return cloud_ready(asr_engine, true)
            .map(ShadowBackend::Cloud)
            .or_else(|| pick_local(data, effective_model).map(ShadowBackend::Local))
            .or_else(|| CLOUD_FALLBACK_ORDER.iter().find_map(|id| cloud_ready(id, false)).map(ShadowBackend::Cloud));
    }
    pick_local(data, effective_model)
        .map(ShadowBackend::Local)
        .or_else(|| CLOUD_FALLBACK_ORDER.iter().find_map(|id| cloud_ready(id, false)).map(ShadowBackend::Cloud))
}

pub fn resolve_backend(ctx: &CoreCtx, wanted_model: &str) -> Option<ShadowBackend> {
    let s = crate::settings::load_effective(ctx).unwrap_or_else(|_| crate::settings::defaults_json());
    resolve_backend_with(&ctx.data, &s, wanted_model, |cfg| crate::cloud::resolve_api_key(cfg).is_some())
}

/// 输入框的云服务须由用户明确选定。缺少凭据时不轮询其他服务。
pub fn voice_backend(ctx: &CoreCtx) -> Option<ShadowBackend> {
    let s = crate::settings::load_effective(ctx).ok()?;
    resolve_with_policy(&ctx.data, &s, "", false, |cfg| crate::cloud::resolve_api_key(cfg).is_some())
}

pub fn status_from_backend(backend: Option<&ShadowBackend>) -> ShadowStatus {
    match backend {
        Some(ShadowBackend::Local(r)) => ShadowStatus {
            kind: "local",
            id: Some(r.id.clone()),
            name: None,
        },
        Some(ShadowBackend::Cloud(c)) => {
            let name = crate::settings::ASR_PRESETS
                .iter()
                .find(|p| p.id == c.id)
                .map(|p| p.name.to_string())
                .unwrap_or_else(|| c.id.clone());
            ShadowStatus {
                kind: "cloud",
                id: Some(c.id.clone()),
                name: Some(name),
            }
        }
        None => ShadowStatus {
            kind: "none",
            id: None,
            name: None,
        },
    }
}

pub fn status(ctx: &CoreCtx, wanted_model: &str) -> ShadowStatus {
    status_from_backend(resolve_backend(ctx, wanted_model).as_ref())
}

pub fn ready(ctx: &CoreCtx, wanted_model: &str) -> bool {
    resolve_backend(ctx, wanted_model).is_some()
}

/// Text of what the listener said since their turn started; "" for less than half a second of sound.
pub async fn hear(ctx: &CoreCtx, wanted_model: &str, language: &str) -> Result<String> {
    let pcm = take().ok_or_else(|| anyhow!("麦克风没有打开"))?;
    if pcm.len() < 8000 { return Ok(String::new()); }
    let backend = resolve_backend(ctx, wanted_model)
        .ok_or_else(|| anyhow!("先在「语音识别」里下载本机模型，或配置 DeepSeek 等云端 API Key，即可跟读打分"))?;
    recognize(ctx, backend, pcm, language, Arc::new(AtomicBool::new(false))).await
}

/// 使用录音开始时选定的引擎。临时目录随任务销毁，即使模型加载失败或用户取消。
pub async fn recognize(
    ctx: &CoreCtx,
    backend: ShadowBackend,
    pcm: Vec<f32>,
    language: &str,
    cancel: Arc<AtomicBool>,
) -> Result<String> {
    let context = crate::asr::AsrContext::default();
    let segments = match backend {
        ShadowBackend::Cloud(cfg) => {
            let limit = cfg.chunk_secs.unwrap_or(20.).max(4.);
            if pcm.len() as f64 <= limit * 16000. {
                return crate::cloud::recognize_utterance(&cfg, &pcm, language).await;
            }
            crate::cloud::transcribe(&cfg, pcm, language, &context, cancel, |_| {}).await?
        }
        ShadowBackend::Local(model) => {
            struct Workspace(std::path::PathBuf);
            impl Drop for Workspace {
                fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
            }
            let work = Workspace(ctx.data.join("work").join(format!("shadow-{}", uuid::Uuid::new_v4().simple())));
            std::fs::create_dir_all(&work.0)?;
            if model.engine == "whisper" {
                let wav = work.0.join("said.wav");
                crate::asr::write_wav(&wav, &pcm)?;
                crate::asr::run_worker(&wav, &model.path, language, "", cancel, |_| {}).await?.segments
            } else {
                let bin = match crate::asr::find_crispasr(&ctx.data) {
                    Some(p) => p,
                    None => {
                        let _g = CRISPASR_LOCK.lock().await;
                        match crate::asr::find_crispasr(&ctx.data) {
                            Some(p) => p,
                            None => crate::asr::install_crispasr(&ctx.data, &cancel, |_, _| {}).await?,
                        }
                    }
                };
                crate::asr::run_crispasr_stream_with_backend(
                    &bin, &model.path, &pcm, &work.0, language, &context, model.engine, cancel, |_| {}, |_| {},
                ).await?
            }
        }
    };
    Ok(utterance_text(segments.into_iter().map(|s| s.text)))
}

/// 只处理识别分段间的空白。保留原话内的数字、外语和标点。
pub fn utterance_text(parts: impl IntoIterator<Item = String>) -> String {
    let compact = |c: char| matches!(c, '。' | '、' | '，' | '！' | '？' | '：' | '；' | '“' | '”'
        | 'ぁ'..='ヿ' | '㐀'..='鿿');
    let mut text = String::new();
    for part in parts {
        let next = part.trim();
        if next.is_empty() { continue; }
        if !text.is_empty() && !text.ends_with(compact) && !next.starts_with(compact)
            && !next.starts_with([',', '.', '!', '?', ':', ';'])
        {
            text.push(' ');
        }
        text.push_str(next);
    }
    text
}

/// System Settings › Privacy › Microphone, for a microphone that only gives silence (access turned off).
pub fn open_mic_settings() {
    #[cfg(target_os = "macos")]
    { let _ = std::process::Command::new("open").arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone").spawn(); }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = std::process::Command::new("cmd");
        cmd.args(["/C", "start", "", "ms-settings:privacy-microphone"])
            .creation_flags(0x08000000);
        let _ = cmd.spawn();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_joins_question_fragments_without_artificial_spaces() {
        let join = |s: &[&str]| utterance_text(s.iter().map(|v| v.to_string()));
        assert_eq!(join(&["请帮我", " 总结。", "举例。"]), "请帮我总结。举例。");
        assert_eq!(join(&["この", "文章を", "読んで。"]), "この文章を読んで。");
        assert_eq!(join(&[" Ask ", " me", " ", "again", "?"]), "Ask me again?");
    }

    #[test]
    fn voice_never_uses_an_unselected_cloud_service() {
        let tmp = tempfile::tempdir().unwrap();
        let mut settings = crate::settings::defaults_json();
        let voice = |s: &serde_json::Value| {
            resolve_with_policy(tmp.path(), s, "", false, |cfg| cfg.id == "deepseek")
        };
        assert!(voice(&settings).is_none());
        settings["asrEngine"] = "openai".into();
        assert!(voice(&settings).is_none());
        settings["asrEngine"] = "deepseek".into();
        assert_eq!(status_from_backend(voice(&settings).as_ref()).kind, "cloud");
        settings["cloudAsr"]["deepseek"]["id"] = "other".into();
        assert!(voice(&settings).is_none());
        settings["asrEngine"] = "local".into();
        std::fs::create_dir_all(crate::asr::models_dir(tmp.path())).unwrap();
        std::fs::write(crate::asr::resolve(tmp.path(), "base").unwrap().path, b"fixture").unwrap();
        assert_eq!(status_from_backend(voice(&settings).as_ref()).kind, "local");
    }

    #[test]
    fn resolves_cloud_and_local_backends_correctly() {
        let dir = std::env::temp_dir().join(format!("subcast-shadow-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(crate::asr::models_dir(&dir)).unwrap();
        let defs = crate::settings::defaults_json();

        // 1. Default asrEngine="local", no local model, no API keys -> None (must not pick local-server).
        let none = resolve_backend_with(&dir, &defs, "qwen3-asr", |_| false);
        assert_eq!(status_from_backend(none.as_ref()).kind, "none");

        // 2. Default asrEngine="local", no local model, DeepSeek key configured -> falls back to Cloud(deepseek).
        let ds_fallback = resolve_backend_with(&dir, &defs, "qwen3-asr", |cfg| cfg.id == "deepseek");
        assert_eq!(
            status_from_backend(ds_fallback.as_ref()),
            ShadowStatus { kind: "cloud", id: Some("deepseek".into()), name: Some("DeepSeek".into()) }
        );

        // 3. Explicit asrEngine="deepseek" with DeepSeek key -> Cloud(deepseek).
        let mut ds_explicit = defs.clone();
        ds_explicit["asrEngine"] = serde_json::json!("deepseek");
        let ds = resolve_backend_with(&dir, &ds_explicit, "qwen3-asr", |cfg| cfg.id == "deepseek");
        assert_eq!(
            status_from_backend(ds.as_ref()),
            ShadowStatus { kind: "cloud", id: Some("deepseek".into()), name: Some("DeepSeek".into()) }
        );

        // 4. Explicit asrEngine="local-server" (needsKey=false) -> Cloud(local-server).
        let mut local_srv = defs.clone();
        local_srv["asrEngine"] = serde_json::json!("local-server");
        let ls = resolve_backend_with(&dir, &local_srv, "qwen3-asr", |_| false);
        assert_eq!(
            status_from_backend(ls.as_ref()),
            ShadowStatus { kind: "cloud", id: Some("local-server".into()), name: Some("本机识别服务".into()) }
        );

        // 5. Installed local model + asrEngine="local" + DeepSeek key -> prefers Local.
        let model_path = crate::asr::resolve(&dir, "base").unwrap().path;
        std::fs::write(&model_path, b"dummy").unwrap();
        let local_pref = resolve_backend_with(&dir, &defs, "qwen3-asr", |cfg| cfg.id == "deepseek");
        assert_eq!(
            status_from_backend(local_pref.as_ref()),
            ShadowStatus { kind: "local", id: Some("base".into()), name: None }
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Real microphone and model: `say` speaks a sentence through the speakers while the microphone records, then
    /// the local model hears it. Needs microphone access for the test runner and an installed model.
    /// cargo test --lib shadow::tests::mic_hears_say -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn mic_hears_say() {
        let data = dirs::data_dir().unwrap().join("ai.qiaomu.subcast");
        let ctx = CoreCtx::open(Some(data)).unwrap();
        super::start(|_| {}).expect("mic");
        super::clear();
        let st = std::process::Command::new("say").args(["-v", "Samantha", "I guess I really want us to be about technology companies again."]).status().unwrap();
        assert!(st.success());
        std::thread::sleep(std::time::Duration::from_millis(400));
        let pcm = super::take().unwrap();
        let peak = pcm.iter().fold(0f32, |m, x| m.max(x.abs()));
        println!("recorded {:.1}s, peak {peak:.3}", pcm.len() as f32 / 16000.0);
        let t0 = std::time::Instant::now();
        let text = super::hear(&ctx, "qwen3-asr", "en").await.unwrap();
        println!("heard in {:?}: {text}", t0.elapsed());
        super::stop();
    }
}
