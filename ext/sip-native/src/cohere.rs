/**
 * [INPUT]: TED 音频沿用当前资料目录中的工具。Sip 数据目录、transcription 暂停标记、Zap 现有权重和 SubCast 的音频缓存与子进程协议。
 * [OUTPUT]: 语音输入复用已装模型，临时文件不进入节目库。提供 Apple 芯片 Mac 与 Windows x64 的 Cohere 模型清单、校验下载（Windows 拉取官方 cpu-vulkan 运行时归档并在失败时回退 CPU）、节目与文件转写（含双路并行失败自动退回单进程兜底）。
 * [POS]: Sip 单独保存模型选择。转写结果写入共享字幕库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{Context, Result, ensure};
use sha2::{Digest, Sha256};
use std::{
    path::{Component, Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use subcast_core::{
    asr,
    ctx::{CoreCtx, ProgressEvent, ProgressSink},
    db,
    model::{Episode, Transcript, now_ms, short_hash},
    offline, ops, transcript,
};

pub const ID: &str = "cohere-transcribe-2.0-nano";
pub const FILE: &str = "cohere-transcribe-2.0-nano-Q8_0.gguf";
const SIZE: u64 = 527797280;
const HASH: &str = "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89";
pub const SUPPORTED: bool = cfg!(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64"),
));

const RUNTIME_FILES: &[(&str, &str)] = &[
    ("libggml-base.dylib", "cb6b901263b342f9240f76f004cb4a010809bbcf4b0eecaea3b072142de3f099"),
    ("libggml.dylib", "0a795047538f24e5e4b65595fbf4832067445172eb3c97787cd1030956e1719c"),
    ("libggml-cpu.dylib", "adb23034ad451d8faff8a2628fba5a0aaf1ee636699436b8af88261af1d83053"),
    ("libggml-metal.dylib", "be7b53346d49643f406c58d893f050968f5270e79a6a245aa1c1727103c39811"),
    ("libtranscribe.dylib", "d10282ef3621b4eb210afa0548a9f5a353c0f6c4f51b9a89e59eef8c241cd6cf"),
    ("NOTICES.txt", "ad4daaeb00bcf649bdb2bed78078b0d69b639b1f1ea94e6594b32d0583746e89"),
];

#[allow(dead_code)]
const WINDOWS_X64_ARCHIVE_URL: &str = "https://github.com/handy-computer/transcribe.cpp/releases/download/v0.6.0/transcribe-native-0.6.0-windows-x86_64-cpu-vulkan.tar.gz";
#[allow(dead_code)]
const WINDOWS_X64_ARCHIVE_SHA256: &str =
    "d30604227513b5b6545544940806379b5d4e2349efd47265d4db6611cdab453f";
#[allow(dead_code)]
const WINDOWS_X64_ARCHIVE_SIZE: u64 = 18_044_508;
#[allow(dead_code)]
const WINDOWS_X64_ARCHIVE_PREFIX: &str = "transcribe-native-windows-x86_64-cpu-vulkan";
#[allow(dead_code)]
const WINDOWS_X64_RUNTIME_FILES: &[(&str, &str)] = &[
    ("transcribe.dll", "5b6e946a852b995b1e2454c105bc418a5af30628e203d83e57ab4e6a55b852e7"),
    ("ggml.dll", "c2e0953c4ec01f71a0dfb991382d8c2d240a63ade24ec390d36dfb3319fe495a"),
    ("ggml-base.dll", "1b654f23ed4e0a931966564eae842cbc592baa99ff186abf3c1f79faa472ba9c"),
    ("ggml-vulkan.dll", "fa8b8b13655cca70476c1792ad749aee3e2a60d2b376dea1c9979b2beeeefca2"),
    ("ggml-cpu-x64.dll", "c636957d6b10291e8af897e33328534d5ae39fef4abbf5629da22143aa8de3eb"),
    ("ggml-cpu-sse42.dll", "db4ff45b3fd9fa8b8f371760cdb98aed53a3141c77e7b53b1938239979061a81"),
    ("ggml-cpu-sandybridge.dll", "5e9f9f9245db70a63aaf5fdfa7459ea66d46f7bb23083b871484e2fcdbe15858"),
    ("ggml-cpu-haswell.dll", "45b56ae5547a86bb27ac4298fae6cb1a9444be6975fe99198192636b0ecd201e"),
    ("ggml-cpu-skylakex.dll", "f3742dd33d3546df7d54bf19202190dbf38d8269646bc0e840d7b655f5781cf8"),
    ("ggml-cpu-cannonlake.dll", "9213efa90456d00d7b638a19809ced43f1a0b3e2de76170a7483336e925e18d5"),
    ("ggml-cpu-cascadelake.dll", "fe92aafc4d3070afcb7e3880fafa746e8e2bbd309daddf27ae35e379b3feefc1"),
    ("ggml-cpu-icelake.dll", "1c085e030e136b525521b595f98219a2704f9e93526b67de673016e2d40ae3ba"),
    ("ggml-cpu-alderlake.dll", "7f403f19221aec401ac729d56b92a2e81ed349dc5cd85e155dd07b1fe5f7f269"),
    ("contract.json", "659cb55b27f41e0a29821c6bc389139da5c2a9c7fa15a8211b59383cfb93b985"),
];

static RUNTIME_LOCK: once_cell::sync::Lazy<tokio::sync::Mutex<()>> =
    once_cell::sync::Lazy::new(|| tokio::sync::Mutex::new(()));

pub fn runtime_library_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "transcribe.dll"
    } else {
        "libtranscribe.dylib"
    }
}

pub fn runtime_dir(data_dir: &Path) -> PathBuf {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        return data_dir.join("engines").join("cohere-macos-arm64-v0.6.0");
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        return data_dir.join("engines").join("cohere-windows-x86_64-v0.6.0");
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "windows", target_arch = "x86_64")
    )))]
    {
        data_dir.join("engines").join("cohere-unsupported")
    }
}

pub(crate) fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(share) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{share}"));
        }
        if let Some(normal) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(normal);
        }
    }
    path.to_path_buf()
}

fn sha256_file_hex(path: &Path) -> Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest)?;
    Ok(hex::encode(digest.finalize()))
}

#[allow(dead_code)]
fn verify_runtime_files(dir: &Path, files: &[(&str, &str)]) -> bool {
    files.iter().all(|&(file_name, expected_sha)| {
        let dest = dir.join(file_name);
        dest.is_file() && sha256_file_hex(&dest).is_ok_and(|h| h == expected_sha)
    })
}

#[allow(dead_code)]
fn extract_runtime_tar_gz(archive_path: &Path, expected_prefix: &str, dest_dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dest_dir)?;
    let file = std::fs::File::open(archive_path)?;
    let decoder = flate2::read::GzDecoder::new(file);
    let mut archive = tar::Archive::new(decoder);

    for entry in archive.entries()? {
        let mut entry = entry?;
        let entry_type = entry.header().entry_type();
        ensure!(
            !entry_type.is_symlink() && !entry_type.is_hard_link(),
            "Cohere 运行时压缩包包含不安全的链接条目"
        );
        let raw_path = entry.path()?.into_owned();
        let mut components: Vec<&std::ffi::OsStr> = Vec::new();
        for comp in raw_path.components() {
            match comp {
                Component::CurDir => {}
                Component::Normal(part) => components.push(part),
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    anyhow::bail!("Cohere 运行时压缩包包含非法路径：{raw_path:?}");
                }
            }
        }
        if components.first().is_some_and(|p| *p == std::ffi::OsStr::new(expected_prefix)) {
            components.remove(0);
        }
        if components.is_empty() {
            continue;
        }
        let mut rel = PathBuf::new();
        for part in components {
            rel.push(part);
        }
        let target = dest_dir.join(&rel);
        if entry_type.is_dir() {
            std::fs::create_dir_all(&target)?;
        } else if entry_type.is_file() {
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut out = std::fs::File::create(&target)?;
            std::io::copy(&mut entry, &mut out)?;
        }
    }
    Ok(())
}

#[allow(dead_code)]
fn install_extracted_tree(src_dir: &Path, dest_dir: &Path) -> Result<()> {
    std::fs::create_dir_all(dest_dir)?;
    for entry in std::fs::read_dir(src_dir)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        let from = entry.path();
        let to = dest_dir.join(entry.file_name());
        if file_type.is_dir() {
            install_extracted_tree(&from, &to)?;
        } else if file_type.is_file() {
            if let Some(parent) = to.parent() {
                std::fs::create_dir_all(parent)?;
            }
            if cfg!(windows) && to.exists() {
                let _ = std::fs::remove_file(&to);
            }
            if std::fs::rename(&from, &to).is_err() {
                std::fs::copy(&from, &to)?;
                let _ = std::fs::remove_file(&from);
            }
        }
    }
    Ok(())
}

pub async fn ensure_runtime(state: &SipState, sink: &dyn ProgressSink) -> Result<PathBuf> {
    ensure!(SUPPORTED, "此模型目前支持 Apple 芯片 Mac 和 Windows x64");
    let _guard = RUNTIME_LOCK.lock().await;
    let dir = runtime_dir(&state.data_dir);
    tokio::fs::create_dir_all(&dir).await?;

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    for &(file_name, expected_sha) in RUNTIME_FILES {
        let dest = dir.join(file_name);
        if dest.is_file() {
            let check_path = dest.clone();
            let valid = tokio::task::spawn_blocking(move || {
                sha256_file_hex(&check_path).is_ok_and(|h| h == expected_sha)
            })
            .await
            .unwrap_or(false);
            if valid {
                continue;
            }
        }
        sink.emit(ProgressEvent::Asr {
            episode_id: String::new(),
            stage: "runtime".into(),
            progress: 0.0,
            message: Some("正在准备 Cohere 加速组件…".into()),
            segment: None,
        });
        let mirrors = [
            format!(
                "https://cdn.jsdelivr.net/gh/joeseesun/sip@v0.3.1/ext/sip-native/assets/transcribe-macos-arm64/{file_name}"
            ),
            format!(
                "https://raw.githubusercontent.com/joeseesun/sip/v0.3.1/ext/sip-native/assets/transcribe-macos-arm64/{file_name}"
            ),
        ];
        let mut downloaded = false;
        let mut last_err = anyhow::anyhow!("下载 Cohere 运行时组件失败");
        for url in mirrors {
            let resp = match state
                .http()
                .get(&url)
                .timeout(std::time::Duration::from_secs(45))
                .send()
                .await
            {
                Ok(r) if r.status().is_success() => r,
                Ok(r) => {
                    last_err = anyhow::anyhow!("下载 {file_name} 返回 HTTP {}", r.status());
                    continue;
                }
                Err(e) => {
                    last_err = anyhow::anyhow!("下载 {file_name} 网络失败：{e}");
                    continue;
                }
            };
            let bytes = match resp.bytes().await {
                Ok(b) => b,
                Err(e) => {
                    last_err = anyhow::anyhow!("读取 {file_name} 失败：{e}");
                    continue;
                }
            };
            let mut digest = Sha256::new();
            digest.update(&bytes);
            if hex::encode(digest.finalize()) != expected_sha {
                last_err = anyhow::anyhow!("{file_name} 校验值不匹配");
                continue;
            }
            let tmp = dir.join(format!("{file_name}.{}.tmp", std::process::id()));
            tokio::fs::write(&tmp, &bytes).await?;
            tokio::fs::rename(&tmp, &dest).await?;
            downloaded = true;
            break;
        }
        ensure!(downloaded, "{last_err}");
    }

    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        let check_dir = dir.clone();
        let ready = tokio::task::spawn_blocking(move || {
            verify_runtime_files(&check_dir, WINDOWS_X64_RUNTIME_FILES)
        })
        .await
        .unwrap_or(false);
        if ready {
            return Ok(dir);
        }
        sink.emit(ProgressEvent::Asr {
            episode_id: String::new(),
            stage: "runtime".into(),
            progress: 0.0,
            message: Some("正在准备 Cohere 加速组件（约 18 MB）…".into()),
            segment: None,
        });
        let engines_dir = state.data_dir.join("engines");
        tokio::fs::create_dir_all(&engines_dir).await?;
        let temp = tempfile::tempdir_in(&engines_dir)?;
        let archive_path = temp.path().join("runtime.tar.gz");
        let cancel = AtomicBool::new(false);
        asr::download(WINDOWS_X64_ARCHIVE_URL, &archive_path, &cancel, |received, total| {
            let denom = total.unwrap_or(WINDOWS_X64_ARCHIVE_SIZE).max(1) as f64;
            let p = (received as f64 / denom).clamp(0.0, 0.95);
            sink.emit(ProgressEvent::Asr {
                episode_id: String::new(),
                stage: "runtime".into(),
                progress: p,
                message: Some("正在准备 Cohere 加速组件（约 18 MB）…".into()),
                segment: None,
            });
        })
        .await
        .context("下载 Cohere Windows 运行时失败，请检查网络后重试")?;
        let unpacked = temp.path().join("unpacked");
        let dest_dir = dir.clone();
        let archive_for_job = archive_path.clone();
        tokio::task::spawn_blocking(move || -> Result<()> {
            let actual_sha = sha256_file_hex(&archive_for_job)?;
            ensure!(
                actual_sha == WINDOWS_X64_ARCHIVE_SHA256,
                "Cohere Windows 运行时压缩包校验值不匹配"
            );
            extract_runtime_tar_gz(&archive_for_job, WINDOWS_X64_ARCHIVE_PREFIX, &unpacked)?;
            ensure!(
                verify_runtime_files(&unpacked, WINDOWS_X64_RUNTIME_FILES),
                "Cohere Windows 运行时解压后校验失败"
            );
            install_extracted_tree(&unpacked, &dest_dir)?;
            ensure!(
                verify_runtime_files(&dest_dir, WINDOWS_X64_RUNTIME_FILES),
                "Cohere Windows 运行时安装后校验失败"
            );
            Ok(())
        })
        .await??;
    }

    Ok(dir)
}

fn destination(state: &SipState) -> PathBuf {
    state.data_dir.join("models").join(FILE)
}

// 文件被替换后重新校验。损坏的已有权重不再标为可用。
type Fingerprint = (PathBuf, u64, std::time::SystemTime);
static CHECKS: std::sync::Mutex<Vec<(Fingerprint, bool)>> = std::sync::Mutex::new(Vec::new());

fn fingerprint(path: &Path) -> Option<Fingerprint> {
    let meta = path.metadata().ok()?;
    if !meta.is_file() || meta.len() != SIZE {
        return None;
    }
    Some((path.to_owned(), meta.len(), meta.modified().ok()?))
}

fn checked(path: &Path) -> Option<bool> {
    let key = fingerprint(path)?;
    CHECKS
        .lock()
        .ok()?
        .iter()
        .find(|(k, _)| k == &key)
        .map(|(_, ok)| *ok)
}

pub(crate) fn installed(state: &SipState) -> Option<PathBuf> {
    if !SUPPORTED {
        return None;
    }
    let own = destination(state);
    let zap = dirs::data_dir().map(|d| d.join("Zap/models").join(FILE));
    [Some(own), zap]
        .into_iter()
        .flatten()
        .find(|p| fingerprint(p).is_some() && checked(p) != Some(false))
}

pub fn catalog(state: &SipState) -> Vec<asr::ModelInfo> {
    let mut models = asr::list_models(&state.subcast.data);
    if let Some(m) = models.iter_mut().find(|m| m.id == "qwen3-asr") {
        m.name = "Qwen3-ASR 0.6B（中文推荐）".into();
    }
    if SUPPORTED {
        let path = installed(state);
        let shared = path.as_ref().is_some_and(|p| p != &destination(state));
        models.insert(
            1,
            asr::ModelInfo {
                id: ID.into(),
                name: "Cohere Transcribe 2 Nano".into(),
                size_mb: 528,
                installed: path.is_some(),
                from: shared.then(|| "Zap".into()),
                note: if shared {
                    "复用 Zap 模型 · 极速 14–100× · 14 种语言 · 逐词时间轴"
                } else if cfg!(target_os = "windows") {
                    "极速本机识别（Vulkan / CPU）· 14 种语言 · 逐词时间轴"
                } else {
                    "极速本机识别 · 14 种语言 · 逐词时间轴"
                }
                .into(),
            },
        );
    }
    models
}

async fn verify(path: PathBuf) -> Result<PathBuf> {
    tokio::task::spawn_blocking(move || {
        if checked(&path) == Some(true) {
            return Ok(path);
        }
        let key = fingerprint(&path).context("模型文件不完整，请重新下载")?;
        let mut file = std::fs::File::open(&path)?;
        let mut digest = Sha256::new();
        let n = std::io::copy(&mut file, &mut digest)?;
        let ok = n == SIZE
            && hex::encode(digest.finalize()) == HASH
            && fingerprint(&path).as_ref() == Some(&key);
        if let Ok(mut entries) = CHECKS.lock() {
            entries.retain(|(entry, _)| entry.0 != path);
            entries.push((key, ok));
        }
        ensure!(ok, "模型文件不完整，请重新下载");
        Ok(path)
    })
    .await?
}

static DOWNLOADING: AtomicBool = AtomicBool::new(false);
pub async fn download(state: &SipState, sink: &dyn ProgressSink) -> Result<()> {
    ensure!(SUPPORTED, "此模型目前支持 Apple 芯片 Mac 和 Windows x64");
    ensure!(!DOWNLOADING.swap(true, Ordering::AcqRel), "正在下载 Cohere");
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            DOWNLOADING.store(false, Ordering::Release);
        }
    }
    let _guard = Guard;
    if let Some(p) = installed(state) {
        if verify(p).await.is_ok() {
            ensure_runtime(state, sink).await?;
            return Ok(());
        }
    }
    ensure_runtime(state, sink).await?;
    download_to(&destination(state), sink, || {
        state.update_task(
            &format!("model:{ID}"),
            "model",
            "checking",
            0.99,
            "正在校验 Cohere 模型…",
            false,
            None,
        );
    })
    .await
}

#[cfg(test)]
#[test]
#[ignore = "手动联网验收，下载 528 MB 到隔离目录"]
fn clean_model_download() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dest = temp.path().join(FILE);
    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(download_to(&dest, &subcast_core::ctx::NoopSink, || {}))?;
    assert_eq!(dest.metadata()?.len(), SIZE);
    Ok(())
}

async fn download_to(dest: &Path, sink: &dyn ProgressSink, checking: impl Fn()) -> Result<()> {
    let dir = dest.parent().context("缺少模型目录")?;
    std::fs::create_dir_all(dir)?;
    let temp = tempfile::tempdir_in(dir)?;
    let pending = temp.path().join(FILE);
    let cancel = AtomicBool::new(false);
    for host in ["huggingface.co", "hf-mirror.com"] {
        let url = format!(
            "https://{host}/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/main/{FILE}"
        );
        let result = asr::download(&url, &pending, &cancel, |received, _| {
            sink.emit(ProgressEvent::ModelDownload {
                id: "Cohere".into(),
                received,
                total: Some(SIZE),
            });
        })
        .await;
        if result.is_err() && host == "huggingface.co" {
            continue;
        }
        result.context("下载 Cohere 失败，请检查网络后重试")?;
        checking();
        let checked = verify(pending).await?;
        std::fs::rename(checked, dest)?;
        break;
    }
    Ok(())
}

fn progress_stage(sink: &dyn ProgressSink, id: &str, stage: &str, p: f64, message: &str) {
    sink.emit(ProgressEvent::Asr {
        episode_id: id.into(),
        stage: stage.into(),
        progress: p,
        message: Some(message.into()),
        segment: None,
    });
}

fn progress(sink: &dyn ProgressSink, id: &str, p: f64, message: &str) {
    progress_stage(sink, id, "transcribe", p, message);
}

async fn audio(
    ctx: &CoreCtx,
    ep: &Episode,
    work: &Path,
    cancel: Arc<AtomicBool>,
    sink: &dyn ProgressSink,
) -> Result<PathBuf> {
    let id = &ep.id;
    if let Some(saved) = offline::find(&ctx.data, id).or_else(|| offline::cached(&ctx.data, id)) {
        return Ok(saved.path.into());
    }
    if let Some(vid) = ep.video_id.as_deref() {
        if crate::ted::strip_ted_video_id(vid).is_some() {
            let out = work.join("audio.m4a");
            progress_stage(sink, id, "download", 0.2, "正在获取 TED 演讲音频…");
            crate::ted::download_audio_for_asr(&ctx.data, vid, &out).await?;
            return Ok(out);
        }
        if let Some(saved) = offline::cached_video(&ctx.data, vid) {
            return Ok(saved.path.into());
        }
        let out = work.join("audio.m4a");
        if subcast_core::fastclip::download_youtube_audio(vid, &out, &cancel, |p| {
            progress_stage(sink, id, "download", p, "正在获取视频音频…")
        })
        .await
        .is_ok()
        {
            return Ok(out);
        }
        let ff = subcast_core::videoclip::find_ffmpeg(&ctx.data);
        let data = ctx.data.clone();
        let result = asr::with_ytdlp(&ctx.data, |bin| {
            let (d, dir, c, ff, v) = (data.clone(), work.to_owned(), cancel.clone(), ff.clone(), vid.to_owned());
            async move { asr::youtube_audio_with_pot(&d, &bin, ff.as_deref(), &v, &dir, c, || {}, |_| {}).await }
        })
        .await;
        if result.is_ok() || ep.audio_url.is_none() {
            return result;
        }
    }
    let url = ep.audio_url.as_deref().context("没有可用的节目音频")?;
    if ep.show_id == "single" && ep.guid.starts_with("local:") && Path::new(url).is_file() {
        return Ok(url.into());
    }
    ensure!(
        url.starts_with("http://") || url.starts_with("https://"),
        "找不到本地音频"
    );
    let out = work.join(format!("episode.{}", offline::audio_ext(url)));
    asr::download(url, &out, &cancel, |n, total| {
        let p = total.map_or(0., |size| n as f64 / size.max(1) as f64);
        progress_stage(sink, id, "download", p, "正在获取节目音频…");
    })
    .await?;
    Ok(out)
}

async fn run_cohere_worker(
    data_dir: &Path,
    audio: &Path,
    model: &Path,
    lang: &str,
    marker: &Path,
    ctx_file: Option<&Path>,
    cpu_only: bool,
    cancel: Arc<AtomicBool>,
    mut on_event: impl FnMut(asr::WorkerEvent),
) -> Result<asr::WorkerResult> {
    use tokio::io::{AsyncBufReadExt, BufReader};
    let me = std::env::current_exe()?;
    let mut cmd = crate::desktop_process::async_command(me);
    cmd.arg("--asr-worker")
        .arg(audio)
        .arg(model)
        .arg(lang)
        .arg(marker)
        .env("SIP_DATA_DIR", data_dir)
        .kill_on_drop(true)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    if let Some(cf) = ctx_file {
        cmd.env("SIP_COHERE_CTX_FILE", cf);
    }
    if cpu_only {
        cmd.env("TRANSCRIBE_BACKENDS", "cpu");
    }
    let mut child = cmd.spawn()?;
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let stderr = child.stderr.take().unwrap();
    let errtail = tokio::spawn(async move {
        let mut tail = Vec::new();
        let mut l = BufReader::new(stderr).lines();
        while let Ok(Some(x)) = l.next_line().await {
            tail.push(x);
            if tail.len() > 8 {
                tail.remove(0);
            }
        }
        tail.join("\n")
    });
    let mut segments = Vec::new();
    let mut final_segments = Vec::new();
    let mut language_out = lang.to_string();
    let mut error: Option<String> = None;
    loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill().await;
            return Err(anyhow::anyhow!("已取消"));
        }
        tokio::select! {
            line = lines.next_line() => {
                let Some(line) = line? else { break };
                let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
                match v["type"].as_str() {
                    Some("progress") => on_event(asr::WorkerEvent::Progress(v["p"].as_f64().unwrap_or(0.0))),
                    Some("segment") => {
                        let s = subcast_core::model::Segment {
                            speaker: None,
                            start: v["start"].as_f64().unwrap_or(0.0),
                            end: v["end"].as_f64().unwrap_or(0.0),
                            text: v["text"].as_str().unwrap_or("").trim().to_string(),
                            words: None,
                        };
                        if !s.text.is_empty() {
                            on_event(asr::WorkerEvent::Segment(s.clone()));
                            segments.push(s);
                        }
                    }
                    Some("final_segment") => {
                        let words: Option<Vec<subcast_core::model::WordTiming>> =
                            serde_json::from_value(v["words"].clone())
                                .ok()
                                .filter(|w: &Vec<subcast_core::model::WordTiming>| !w.is_empty());
                        let s = subcast_core::model::Segment {
                            speaker: None,
                            start: v["start"].as_f64().unwrap_or(0.0),
                            end: v["end"].as_f64().unwrap_or(0.0),
                            text: v["text"].as_str().unwrap_or("").trim().to_string(),
                            words,
                        };
                        if !s.text.is_empty() {
                            final_segments.push(s);
                        }
                    }
                    Some("language") => language_out = v["language"].as_str().unwrap_or(lang).to_string(),
                    Some("error") => error = v["message"].as_str().map(String::from),
                    _ => {}
                }
            }
            _ = tokio::time::sleep(std::time::Duration::from_millis(300)) => {
                if cancel.load(Ordering::Relaxed) {
                    let _ = child.kill().await;
                    return Err(anyhow::anyhow!("已取消"));
                }
            }
        }
    }
    let status = child.wait().await?;
    let tail = errtail.await.unwrap_or_default();
    if let Some(e) = error {
        return Err(anyhow::anyhow!(e));
    }
    if !status.success() {
        return Err(anyhow::anyhow!(
            "转写进程异常退出：{}",
            tail.lines().last().unwrap_or("")
        ));
    }
    Ok(asr::WorkerResult {
        language: language_out,
        segments: if !final_segments.is_empty() {
            final_segments
        } else {
            segments
        },
    })
}

/// 口述草稿不创建节目，也不写字幕缓存。子进程单独接收本次取消信号。
pub(crate) async fn dictate(
    state: &SipState,
    model: PathBuf,
    pcm: &[f32],
    language: &str,
    cancel: Arc<AtomicBool>,
) -> Result<String> {
    let model = verify(model).await?;
    ensure_runtime(state, &subcast_core::NoopSink).await?;
    ensure!(!cancel.load(Ordering::Relaxed), "已停止识别");
    let work = tempfile::tempdir()?;
    let wav = work.path().join("said.wav");
    asr::write_wav(&wav, pcm)?;
    let result = run_cohere_worker(
        &state.data_dir, &wav, &model, language, Path::new(""), None, false, cancel, |_| {},
    ).await?;
    Ok(subcast_core::shadow::utterance_text(result.segments.into_iter().map(|s| s.text)))
}

fn shift_segment(mut seg: subcast_core::model::Segment, offset_sec: f64) -> subcast_core::model::Segment {
    seg.start += offset_sec;
    seg.end += offset_sec;
    if let Some(ref mut words) = seg.words {
        for w in words.iter_mut() {
            w.s += offset_sec;
            w.e += offset_sec;
        }
    }
    seg
}

fn pick_midpoint_split(samples: &[f32]) -> Option<usize> {
    let min_parallel_samples = 20 * 60 * 16_000;
    if samples.len() < min_parallel_samples {
        return None;
    }
    let mid = samples.len() / 2;
    let chunks = subcast_core::vad::split_audio_chunks(samples, 16_000, 24., 30.);
    let best = chunks
        .into_iter()
        .map(|(_, _, _, ei)| ei)
        .filter(|&ei| ei > samples.len() / 5 && ei < samples.len() * 4 / 5)
        .min_by_key(|&ei| ei.abs_diff(mid));
    best.or(Some(mid))
}

async fn recognize(
    state: &SipState,
    ep: &Episode,
    file: Option<&Path>,
    lang: &str,
    sink: &dyn ProgressSink,
) -> Result<Transcript> {
    let ctx = &state.subcast;
    let id = &ep.id;
    let model = installed(state).context("请在「设置 → 语音识别模型」下载 Cohere")?;
    ensure!(!ctx.running(id), "这一集正在转写");
    let cancel = ctx.job(id);
    let result = async {
        let model = verify(model).await?;
        let work = tempfile::tempdir()?;
        let mut src = match file {
            Some(path) => path.to_owned(),
            None => audio(ctx, ep, work.path(), cancel.clone(), sink).await?,
        };
        ensure!(!cancel.load(Ordering::Relaxed), "已停止识别");
        if src.starts_with(work.path())
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            if let Ok(cached) = offline::keep_cached(&ctx.data, id, &src) {
                src = cached.path.into();
            }
        }
        progress_stage(sink, id, "extract", 0., "正在准备 Cohere…");
        ensure_runtime(state, sink).await?;
        let asr_ctx = ops::build_asr_context(ctx, ep, lang);
        let ctx_path = work.path().join("cohere-ctx.json");
        let ctx_file = if !asr_ctx.prompt.is_empty() || !asr_ctx.hotwords.is_empty() {
            let payload = serde_json::json!({
                "prompt": asr_ctx.prompt,
                "hotwords": asr_ctx.hotwords,
            });
            if tokio::fs::write(&ctx_path, payload.to_string()).await.is_ok() {
                Some(ctx_path)
            } else {
                None
            }
        } else {
            None
        };

        if !asr::is_wav_16k_mono_pcm(&src) {
            let can_dec = asr::can_decode(&src);
            let large_file = std::fs::metadata(&src).is_ok_and(|m| m.len() >= 15 * 1024 * 1024);
            let wav = work.path().join("decoded.wav");
            if !can_dec {
                let ff = subcast_core::videoclip::ensure_ffmpeg(&ctx.data, &cancel, |_, _| {}).await?;
                asr::transcode_to_wav_16k(&ff, &src, &wav, &cancel).await?;
                src = wav;
            } else if large_file {
                if let Some(ff) = subcast_core::videoclip::find_ffmpeg(&ctx.data) {
                    if asr::transcode_to_wav_16k(&ff, &src, &wav, &cancel).await.is_ok() {
                        src = wav;
                    } else if cancel.load(Ordering::Relaxed) {
                        anyhow::bail!("已停止识别");
                    }
                }
            }
        }

        let marker = work.path().join("pause");
        progress(sink, id, 0., "Cohere 正在识别…");
        crate::transcription::attach(id, &marker);

        let parallel_split = if asr::cohere_parallelism() >= 2 && asr::is_wav_16k_mono_pcm(&src) {
            let wav_p = src.clone();
            match tokio::task::spawn_blocking(move || asr::read_wav_16k(&wav_p)).await {
                Ok(Ok(samples)) => pick_midpoint_split(&samples).map(|idx| (samples, idx)),
                _ => None,
            }
        } else {
            None
        };

        let result = if let Some((samples, split_idx)) = parallel_split {
            let total_len = samples.len().max(1) as f64;
            let w0 = split_idx as f64 / total_len;
            let w1 = 1.0 - w0;
            let split_sec = split_idx as f64 / 16_000.0;
            let part0_wav = work.path().join("cohere-part-0.wav");
            let part1_wav = work.path().join("cohere-part-1.wav");
            let (p0w, p1w) = (part0_wav.clone(), part1_wav.clone());
            tokio::task::spawn_blocking(move || -> Result<()> {
                asr::write_wav(&p0w, &samples[..split_idx])?;
                asr::write_wav(&p1w, &samples[split_idx..])?;
                Ok(())
            })
            .await??;
            let prog_state = parking_lot::Mutex::new((0.0f64, 0.0f64, 0.0f64));
            let update_prog = |part: usize, p: f64| {
                let clamped = p.clamp(0.0, 1.0);
                let mut st = prog_state.lock();
                if part == 0 {
                    st.0 = st.0.max(clamped);
                } else {
                    st.1 = st.1.max(clamped);
                }
                let combined = st.0 * w0 + st.1 * w1;
                if combined > st.2 {
                    st.2 = combined;
                    let emit_val = combined.min(1.0);
                    drop(st);
                    progress(sink, id, emit_val, "Cohere 正在并行识别…");
                }
            };
            let f0 = run_cohere_worker(
                &state.data_dir,
                &part0_wav,
                &model,
                lang,
                &marker,
                ctx_file.as_deref(),
                false,
                cancel.clone(),
                |ev| {
                    if let asr::WorkerEvent::Progress(p) = ev {
                        update_prog(0, p);
                    }
                },
            );
            let f1 = run_cohere_worker(
                &state.data_dir,
                &part1_wav,
                &model,
                lang,
                &marker,
                ctx_file.as_deref(),
                false,
                cancel.clone(),
                |ev| {
                    if let asr::WorkerEvent::Progress(p) = ev {
                        update_prog(1, p);
                    }
                },
            );
            let joined = tokio::try_join!(f0, f1);
            let _ = tokio::fs::remove_file(&part0_wav).await;
            let _ = tokio::fs::remove_file(&part1_wav).await;
            match joined {
                Ok((r0, r1)) => {
                    let mut merged = r0.segments;
                    merged.extend(r1.segments.into_iter().map(|s| shift_segment(s, split_sec)));
                    let detected_lang = if r0.language.is_empty() {
                        r1.language
                    } else {
                        r0.language
                    };
                    asr::WorkerResult {
                        language: detected_lang,
                        segments: merged,
                    }
                }
                Err(err) => {
                    if cancel.load(Ordering::Relaxed) {
                        return Err(err);
                    }
                    eprintln!(
                        "[cohere] parallel workers failed ({err:#}), retrying with single worker"
                    );
                    progress(sink, id, 0., "Cohere 切换单进程重试…");
                    run_cohere_worker(
                        &state.data_dir,
                        &src,
                        &model,
                        lang,
                        &marker,
                        ctx_file.as_deref(),
                        false,
                        cancel.clone(),
                        |event| {
                            if let asr::WorkerEvent::Progress(p) = event {
                                progress(sink, id, p, "Cohere 正在识别…");
                            }
                        },
                    )
                    .await?
                }
            }
        } else {
            let first = run_cohere_worker(
                &state.data_dir,
                &src,
                &model,
                lang,
                &marker,
                ctx_file.as_deref(),
                false,
                cancel.clone(),
                |event| {
                    if let asr::WorkerEvent::Progress(p) = event {
                        progress(sink, id, p, "Cohere 正在识别…");
                    }
                },
            )
            .await;
            match first {
                Ok(res) => res,
                Err(err)
                    if cfg!(target_os = "windows")
                        && !cancel.load(Ordering::Relaxed)
                        && std::env::var_os("TRANSCRIBE_BACKENDS").is_none() =>
                {
                    eprintln!("[cohere] Windows worker failed ({err:#}), retrying with CPU backend");
                    progress(sink, id, 0., "Cohere 切换 CPU 模式重试…");
                    run_cohere_worker(
                        &state.data_dir,
                        &src,
                        &model,
                        lang,
                        &marker,
                        ctx_file.as_deref(),
                        true,
                        cancel.clone(),
                        |event| {
                            if let asr::WorkerEvent::Progress(p) = event {
                                progress(sink, id, p, "Cohere 正在识别…");
                            }
                        },
                    )
                    .await?
                }
                Err(err) => return Err(err),
            }
        };
        let segments = transcript::clean(result.segments);
        ensure!(!segments.is_empty(), "没有识别出语音");
        ensure!(!cancel.load(Ordering::Relaxed), "已停止识别");
        crate::transcription::before_save(id)?;
        let transcript =
            ops::save_transcript_direct(ctx, id, "cohere", &result.language, segments)?;
        db::set_blob(
            &ctx.db.lock(),
            id,
            "asr-meta",
            &serde_json::json!({"source":"cohere","model":ID}).to_string(),
        )?;
        Ok(transcript)
    }
    .await;
    ctx.done_with(id, &cancel);
    result
}

pub async fn episode(
    state: &SipState,
    id: &str,
    lang: &str,
    skip_shared: bool,
    sink: &dyn ProgressSink,
) -> Result<Transcript> {
    let ctx = &state.subcast;
    let ep = db::get_episode_resolved(&ctx.db.lock(), id)?.context("找不到这期节目")?;
    if !skip_shared {
        if let Some(t) = ops::take_shared(ctx, &ep, None).await {
            return Ok(t);
        }
    }
    recognize(state, &ep, None, lang, sink).await
}

pub async fn file(
    state: &SipState,
    path: &Path,
    lang: &str,
    sink: &dyn ProgressSink,
) -> Result<(Episode, Transcript)> {
    let path = strip_verbatim_prefix(&path.canonicalize().context("找不到文件")?);
    ensure!(path.is_file(), "请选择音视频文件");
    let guid = format!("local:{}", path.display());
    let id = short_hash(&guid, 20);
    let ctx = &state.subcast;
    let existing = db::get_episode(&ctx.db.lock(), &id)?;
    let mut ep = existing.unwrap_or_else(|| Episode {
        id,
        show_id: "single".into(),
        guid,
        title: path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        published: Some(now_ms()),
        audio_url: Some(path.to_string_lossy().into_owned()),
        ..Default::default()
    });
    db::upsert_episodes(&mut ctx.db.lock(), std::slice::from_ref(&ep))?;
    let t = recognize(state, &ep, Some(&path), lang, sink).await?;
    ep.duration = t.segments.last().map(|s| s.end);
    db::upsert_episodes(&mut ctx.db.lock(), std::slice::from_ref(&ep))?;
    Ok((ep, t))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn write_tar_gz(path: &Path, entries: &[(&str, tar::EntryType, &[u8])]) -> Result<()> {
        let file = std::fs::File::create(path)?;
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        for &(name, kind, data) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(kind);
            header.set_mode(0o644);
            if kind.is_symlink() || kind.is_hard_link() {
                header.set_size(0);
                builder.append_link(&mut header, name, "target")?;
            } else {
                header.set_size(data.len() as u64);
                builder.append_data(&mut header, name, data)?;
            }
        }
        builder.into_inner()?.finish()?;
        Ok(())
    }

    #[test]
    fn cohere_catalog_includes_model_on_supported_platform() {
        let unique: HashSet<&str> = WINDOWS_X64_RUNTIME_FILES.iter().map(|(n, _)| *n).collect();
        assert_eq!(unique.len(), 14);
        assert_eq!(unique.len(), WINDOWS_X64_RUNTIME_FILES.len());
        assert!(unique.contains("transcribe.dll"));
        assert!(unique.contains("ggml-vulkan.dll"));
        assert!(unique.contains("contract.json"));

        let data = Path::new("/tmp/sip-cohere-test");
        let dir = runtime_dir(data);
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            assert!(SUPPORTED);
            assert_eq!(runtime_library_name(), "libtranscribe.dylib");
            assert!(dir.ends_with("engines/cohere-macos-arm64-v0.6.0"));
        } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
            assert!(SUPPORTED);
            assert_eq!(runtime_library_name(), "transcribe.dll");
            assert!(dir.ends_with(Path::new("engines").join("cohere-windows-x86_64-v0.6.0")));
        }

        let tmp = tempfile::tempdir().unwrap();
        let state = crate::test_state::make_test_state(tmp.path());
        let models = catalog(&state);
        assert_eq!(models.iter().any(|m| m.id == ID), SUPPORTED);
    }

    #[test]
    fn cohere_extract_runtime_tar_gz_strips_prefix_and_rejects_traversal() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let valid_archive = tmp.path().join("valid.tar.gz");
        write_tar_gz(
            &valid_archive,
            &[
                (
                    "transcribe-native-windows-x86_64-cpu-vulkan/transcribe.dll",
                    tar::EntryType::Regular,
                    b"dll-bytes",
                ),
                (
                    "transcribe-native-windows-x86_64-cpu-vulkan/licenses/LICENSE",
                    tar::EntryType::Regular,
                    b"MIT",
                ),
            ],
        )?;
        let out_valid = tmp.path().join("out-valid");
        extract_runtime_tar_gz(&valid_archive, WINDOWS_X64_ARCHIVE_PREFIX, &out_valid)?;
        assert_eq!(std::fs::read(out_valid.join("transcribe.dll"))?, b"dll-bytes");
        assert_eq!(std::fs::read(out_valid.join("licenses/LICENSE"))?, b"MIT");

        let traversal_archive = tmp.path().join("traversal.tar.gz");
        {
            let file = std::fs::File::create(&traversal_archive)?;
            let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
            let mut builder = tar::Builder::new(encoder);
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Regular);
            header.set_mode(0o644);
            header.set_size(3);
            let path_bytes = b"../evil.dll";
            header.as_gnu_mut().unwrap().name[..path_bytes.len()].copy_from_slice(path_bytes);
            header.set_cksum();
            builder.append(&header, &b"bad"[..])?;
            builder.into_inner()?.finish()?;
        }
        assert!(
            extract_runtime_tar_gz(
                &traversal_archive,
                WINDOWS_X64_ARCHIVE_PREFIX,
                &tmp.path().join("out-traversal"),
            )
            .is_err()
        );

        let symlink_archive = tmp.path().join("symlink.tar.gz");
        write_tar_gz(
            &symlink_archive,
            &[(
                "transcribe-native-windows-x86_64-cpu-vulkan/link.dll",
                tar::EntryType::Symlink,
                b"",
            )],
        )?;
        assert!(
            extract_runtime_tar_gz(
                &symlink_archive,
                WINDOWS_X64_ARCHIVE_PREFIX,
                &tmp.path().join("out-symlink"),
            )
            .is_err()
        );
        Ok(())
    }

    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    #[test]
    fn windows_desktop_cohere_runtime_downloads_and_loads_abi() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let data_dir = tmp.path().join("独立数据");
        std::fs::create_dir_all(&data_dir)?;
        let state = crate::test_state::make_test_state(&data_dir);
        assert!(catalog(&state).iter().any(|m| m.id == ID));
        let dir = state
            .rt
            .block_on(ensure_runtime(&state, &subcast_core::ctx::NoopSink))?;
        let device_count = crate::cohere_worker::probe_runtime_abi(&dir)?;
        assert!(device_count >= 1, "expected at least one compute device, got {device_count}");
        Ok(())
    }
}
