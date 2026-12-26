//! [INPUT]: 桌面 SipEngine 请求、声源选择、麦克风独占录音和本地或云端识别。
//! [OUTPUT]: /voice/ 提供就绪状态、开始、音量、完成与取消。完成只返回文字。
//! [POS]: 首次授权后等待前台稳定。仅桌面使用。校验录音令牌与自选服务地址摘要。结束采集后才向已选引擎提交音频。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{cohere, state::SipState};
use anyhow::{Result, anyhow, bail, ensure};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use subcast_core::{
    asr,
    microphone::Capture,
    shadow::{self, ShadowBackend},
    vad,
};
use tokio::sync::Notify;

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn sip_authorize_microphone(prompted: *mut bool) -> bool;
    fn sip_microphone_foreground() -> bool;
}

fn foreground() -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        sip_microphone_foreground()
    }
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetForegroundWindow, GetWindowThreadProcessId,
        };
        let mut pid = 0;
        GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid));
        pid == std::process::id()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        true
    } // 窗口失焦时由桌面端取消。原生录音线程独立检查心跳。
}

fn backend(state: &SipState) -> Option<ShadowBackend> {
    // Cohere 覆盖上一次 SubCast 选择。缺少权重时不能沿用旧的云设置。
    if state.rss_read().get_kv("use_cohere").as_deref() == Some("1") {
        return cohere::installed(state).map(|path| {
            ShadowBackend::Local(asr::Resolved {
                id: cohere::ID.to_owned(),
                engine: "cohere",
                path,
            })
        });
    }
    shadow::voice_backend(&state.subcast)
}

// 默认服务保留原 ID。自定义地址变化后重新确认，只向界面传递主机名和地址摘要。
fn voice_status(backend: Option<&ShadowBackend>) -> shadow::ShadowStatus {
    let mut status = shadow::status_from_backend(backend);
    if let Some(ShadowBackend::Cloud(service)) = backend {
        let base = service.base_url.trim().trim_end_matches('/');
        let preset = subcast_core::settings::ASR_PRESETS
            .iter()
            .find(|p| p.id == service.id);
        if !preset.is_some_and(|p| p.base_url.trim_end_matches('/') == base) {
            let fingerprint = subcast_core::model::short_hash(base, 20);
            status.id = Some(format!("{}@{fingerprint}", service.id));
            if let Ok(url) = reqwest::Url::parse(base) {
                if let (Some(name), Some(host)) = (status.name.as_mut(), url.host_str()) {
                    name.push_str(" · ");
                    name.push_str(host);
                }
            }
        }
    }
    status
}

fn selected(state: &SipState, payload: &Value) -> Result<ShadowBackend> {
    let chosen = backend(state).ok_or_else(|| anyhow!("VOICE_UNAVAILABLE"))?;
    let current = voice_status(Some(&chosen));
    ensure!(
        payload["kind"].as_str() == Some(current.kind)
            && payload["id"].as_str() == current.id.as_deref(),
        "VOICE_UNAVAILABLE"
    );
    Ok(chosen)
}

#[derive(Default)]
struct Cancellation {
    flag: Arc<AtomicBool>,
    signal: Notify,
}

struct Session {
    token: String,
    cancel: Arc<Cancellation>,
    recording: Option<(Capture, ShadowBackend)>,
}

#[derive(Default)]
struct Sessions {
    active: Option<Session>,
    // NSH 在阻塞线程池调度。如果取消先抵达，迟到的开始不能重新打开麦克风。
    retired: VecDeque<String>,
}

impl Sessions {
    fn reserve(&mut self, token: &str) -> Result<Arc<Cancellation>> {
        ensure!(!self.retired.iter().any(|s| s == token), "VOICE_EXPIRED");
        if let Some(active) = &self.active {
            ensure!(
                active
                    .recording
                    .as_ref()
                    .is_some_and(|(mic, _)| mic.expired()),
                "VOICE_BUSY"
            );
            let old = active.token.clone();
            self.retire(&old);
        }
        let cancel = Arc::new(Cancellation::default());
        self.active = Some(Session {
            token: token.to_owned(),
            cancel: cancel.clone(),
            recording: None,
        });
        Ok(cancel)
    }

    fn session(&mut self, token: &str) -> Result<&mut Session> {
        self.active
            .as_mut()
            .filter(|s| s.token == token)
            .ok_or_else(|| anyhow!("VOICE_EXPIRED"))
    }

    fn retire(&mut self, token: &str) {
        if self.active.as_ref().is_some_and(|s| s.token == token) {
            let session = self.active.take().unwrap();
            session.cancel.flag.store(true, Ordering::Release);
            session.cancel.signal.notify_one();
        }
        if !self.retired.iter().any(|s| s == token) {
            if self.retired.len() == 32 {
                self.retired.pop_front();
            }
            self.retired.push_back(token.to_owned());
        }
    }
}

static SESSIONS: std::sync::LazyLock<Mutex<Sessions>> = std::sync::LazyLock::new(Mutex::default);

// 授权回调和主窗口恢复焦点没有固定顺序。只在首次授权后等候，期间不开麦。
#[cfg(any(target_os = "macos", test))]
fn await_focus(
    cancel: &AtomicBool,
    mut focused: impl FnMut() -> bool,
    mut tick: impl FnMut(),
) -> Result<()> {
    let mut stable = 0;
    for _ in 0..100 {
        ensure!(!cancel.load(Ordering::Acquire), "VOICE_EXPIRED");
        stable = if focused() { stable + 1 } else { 0 };
        if stable == 4 {
            return Ok(());
        }
        tick();
    }
    bail!("VOICE_EXPIRED")
}

fn start(state: &SipState, token: &str, payload: &Value) -> Result<Value> {
    let cancel = SESSIONS.lock().reserve(token)?;
    // 权限面板和设备初始化期间不持有会话锁，允许窗口关闭时立即取消。
    let begin = || -> Result<Value> {
        let chosen = selected(state, payload)?;
        ensure!(!cancel.flag.load(Ordering::Acquire), "VOICE_EXPIRED");
        #[cfg(target_os = "macos")]
        {
            let mut prompted = false;
            ensure!(
                unsafe { sip_authorize_microphone(&mut prompted) },
                "VOICE_PERMISSION"
            );
            if prompted {
                await_focus(&cancel.flag, foreground, || {
                    std::thread::sleep(std::time::Duration::from_millis(20))
                })?;
            }
        }
        ensure!(
            !cancel.flag.load(Ordering::Acquire) && foreground(),
            "VOICE_EXPIRED"
        );
        let mic = Capture::voice(foreground).map_err(|e| match e.to_string().as_str() {
            "VOICE_BUSY" => e,
            _ => anyhow!("VOICE_DEVICE"),
        })?;
        SESSIONS.lock().session(token)?.recording = Some((mic, chosen));
        Ok(json!({ "ok":true }))
    };
    let result = begin();
    if result.is_err() {
        SESSIONS.lock().retire(token);
    }
    result
}

async fn transcribe(
    state: &SipState,
    chosen: ShadowBackend,
    pcm: Vec<f32>,
    language: &str,
    cancel: &Cancellation,
) -> Result<String> {
    // 只在确认有人声后才允许写临时文件或请求已选云服务。
    if pcm.len() < 4000
        || vad::detect_speech_and_silences(&pcm, 16000)
            .speech
            .is_empty()
    {
        return Ok(String::new());
    }
    let recognize = async {
        match chosen {
            ShadowBackend::Local(model) if model.id == cohere::ID => {
                cohere::dictate(state, model.path, &pcm, language, cancel.flag.clone()).await
            }
            _ => {
                shadow::recognize(&state.subcast, chosen, pcm, language, cancel.flag.clone()).await
            }
        }
    };
    tokio::select! {
        biased;
        _ = cancel.signal.notified() => bail!("VOICE_EXPIRED"),
        result = recognize => result.map_err(|_| anyhow!("VOICE_TRANSCRIPTION")),
    }
}

fn finish(state: &SipState, token: &str, language: &str) -> Result<Value> {
    let (mic, chosen, cancel) = {
        let mut sessions = SESSIONS.lock();
        let session = sessions.session(token)?;
        let (mic, chosen) = session
            .recording
            .take()
            .ok_or_else(|| anyhow!("VOICE_EXPIRED"))?;
        (mic, chosen, session.cancel.clone())
    };
    let result = mic.finish().and_then(|pcm| {
        ensure!(foreground(), "VOICE_EXPIRED");
        state
            .rt
            .block_on(transcribe(state, chosen, pcm, language, &cancel))
    });
    let mut sessions = SESSIONS.lock();
    ensure!(!cancel.flag.load(Ordering::Acquire), "VOICE_EXPIRED");
    sessions.retire(token);
    Ok(json!({ "text": result?.trim() }))
}

pub(crate) fn dispatch(route: &str, body: &str) -> Result<String> {
    ensure!(!crate::state::is_headless_cli_mode(), "VOICE_UNAVAILABLE");
    let state = SipState::global()?;
    if route == "/voice/status" {
        return Ok(serde_json::to_string(&voice_status(
            backend(&state).as_ref(),
        ))?);
    }
    let payload: Value = serde_json::from_str(body)?;
    let token = payload["token"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 160)
        .ok_or_else(|| anyhow!("VOICE_EXPIRED"))?;
    let result = match route {
        "/voice/start" => start(&state, token, &payload)?,
        "/voice/level" => {
            let mut sessions = SESSIONS.lock();
            let session = sessions.session(token)?;
            let (mic, _) = session
                .recording
                .as_ref()
                .ok_or_else(|| anyhow!("VOICE_EXPIRED"))?;
            let (level, complete) = mic.level()?;
            json!({ "level": level, "complete": complete })
        }
        "/voice/finish" => finish(
            &state,
            token,
            payload["language"].as_str().unwrap_or("auto"),
        )?,
        "/voice/cancel" => {
            SESSIONS.lock().retire(token);
            json!({ "ok":true })
        }
        _ => bail!("VOICE_UNAVAILABLE"),
    };
    Ok(result.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_waits_for_stable_focus_and_obeys_cancellation() {
        let cancel = AtomicBool::new(false);
        let mut events = [false, true, false, true, true, true, true].into_iter();
        let mut ticks = 0;
        await_focus(&cancel, || events.next().unwrap(), || ticks += 1).unwrap();
        assert_eq!(ticks, 6);
        assert!(await_focus(&cancel, || false, || {}).is_err());
        assert!(await_focus(&cancel, || true, || cancel.store(true, Ordering::Release)).is_err());
    }

    #[test]
    fn pending_and_out_of_order_cancellations_are_isolated() {
        let mut sessions = Sessions::default();
        sessions.retire("canceled-before-start");
        assert!(sessions.reserve("canceled-before-start").is_err());
        let first = sessions.reserve("first").unwrap();
        assert!(sessions.reserve("other").is_err());
        sessions.retire("first");
        assert!(first.flag.load(Ordering::Acquire));
        let second = sessions.reserve("second").unwrap();
        sessions.retire("first");
        assert!(sessions.session("first").is_err());
        assert!(sessions.session("second").is_ok());
        assert!(!second.flag.load(Ordering::Acquire));
    }

    #[test]
    fn voice_routes_are_not_part_of_the_shared_rpc_router() {
        for route in ["status", "start", "level", "finish", "cancel"] {
            assert!(crate::router::dispatch(&format!("/voice/{route}"), "{}").is_err());
        }
    }

    #[test]
    fn custom_cloud_requires_new_consent_without_exposing_credentials() {
        let mut config: subcast_core::cloud::CloudAsr = serde_json::from_value(
            subcast_core::settings::defaults_json()["cloudAsr"]["openai"].clone(),
        )
        .unwrap();
        let describe = |cfg| voice_status(Some(&ShadowBackend::Cloud(cfg)));
        let standard = describe(config.clone());
        assert_eq!(standard.id.as_deref(), Some("openai"));
        config.base_url = "https://user:passwd@example.org/private?key=credential".into();
        let custom = describe(config.clone());
        assert_ne!(custom.id, standard.id);
        assert_eq!(custom.name.as_deref(), Some("OpenAI · example.org"));
        let serialized = serde_json::to_string(&custom).unwrap();
        for secret in ["passwd", "credential", "private", "user:"] {
            assert!(!serialized.contains(secret));
        }
        config.base_url.push('2');
        assert_ne!(custom.id, describe(config).id);
    }

    #[test]
    fn local_cohere_setting_never_reuses_a_previous_cloud_service() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(tmp.path());
        subcast_core::ops::set_settings(&state.subcast, &json!({"asrEngine": "local-server"}))?;
        assert!(matches!(backend(&state), Some(ShadowBackend::Cloud(_))));
        state.rss_db.lock().set_kv("use_cohere", "1")?;
        assert!(!matches!(backend(&state), Some(ShadowBackend::Cloud(_))));
        assert!(selected(&state, &json!({"kind":"cloud","id":"local-server"})).is_err());
        Ok(())
    }

    // 用含“核心观点”和“生活中的例子”的合成中文 WAV 验证完整转写。只用预装本地模型。
    #[test]
    #[ignore = "需要隔离的 SIP_DATA_DIR、SUBCAST_DATA_DIR、本地 Qwen3 和 SIP_VOICE_WAV"]
    fn voice_local_fixture_preserves_beginning_and_end() -> Result<()> {
        let path = std::env::var("SIP_VOICE_WAV")?;
        let state = SipState::global()?;
        let pcm = asr::decode_16k_mono(std::path::Path::new(&path))?;
        let chosen = selected(&state, &json!({"kind":"local","id":"qwen3-asr"}))?;
        assert!(asr::find_crispasr(&state.subcast.data).is_some());
        let text = state.rt.block_on(transcribe(
            &state,
            chosen,
            pcm,
            "auto",
            &Cancellation::default(),
        ))?;
        println!("合成语音转写 {text}");
        assert!(text.contains("核心观点") && text.contains("生活中的例子"));
        assert!(!text.contains("。 "));
        Ok(())
    }

    #[test]
    fn voice_silence_and_cancel_never_contact_a_service() -> Result<()> {
        let state = SipState::global()?;
        let server = std::net::TcpListener::bind("127.0.0.1:0")?;
        server.set_nonblocking(true)?;
        let chosen = ShadowBackend::Cloud(subcast_core::cloud::CloudAsr {
            id: "local-server".to_owned(),
            protocol: "openai".to_owned(),
            model: "fixture".to_owned(),
            base_url: format!("http://{}", server.local_addr()?),
            chunk_secs: None,
            needs_key: Some(false),
        });
        let cancel = Cancellation::default();
        for pcm in [
            vec![],
            vec![0.; 16000],
            vec![0.0001; 16000],
            vec![0.3; 1024],
        ] {
            let text =
                state
                    .rt
                    .block_on(transcribe(&state, chosen.clone(), pcm, "auto", &cancel))?;
            assert!(text.is_empty());
        }
        cancel.signal.notify_one();
        let result = state.rt.block_on(transcribe(
            &state,
            chosen,
            vec![0.1; 16000],
            "auto",
            &cancel,
        ));
        assert_eq!(result.unwrap_err().to_string(), "VOICE_EXPIRED");
        assert_eq!(
            server.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        Ok(())
    }
}
