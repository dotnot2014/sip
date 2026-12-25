/**
 * [INPUT]: desktop_process 启动编码器。Windows 通过 video_windows 采样 PNG。macos_video_render.m 提供逐帧回调。video_frame_pipe 排序并校验共享帧。 两端复用图注对比度、逐字题注与标题避让检查。
 * [OUTPUT]: 预检舞台。录制返回重采样帧数。SeekFailure 携带实际出错时刻。
 * [POS]: Canvas 逐帧连续绘制。确定性 DOM 动画跨窗口采样，画面不一致时单窗口重录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;
#[cfg(windows)]
#[path = "video_windows.rs"]
mod win;
#[cfg(windows)]
pub(super) use win::{audit_stage_html, render_stage_to_mp4};
#[cfg(target_os = "macos")]
use std::sync::atomic::AtomicUsize;

#[cfg(any(target_os = "macos", windows))]
const STAGE_AUDIT_SCRIPT: &str = concat!(
    "args => (",
    include_str!("video_stage_audit.js"),
    ")(args, ",
    include_str!("video_stage_contrast.js"),
    ", ",
    include_str!("video_stage_lettering.js"),
    ", ",
    include_str!("video_stage_collision.js"),
    ")"
);

#[derive(Debug)]
pub(super) struct SeekFailure {
    pub time: f64,
    message: String,
}

impl std::fmt::Display for SeekFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "舞台脚本异常（{:.3} 秒）：{}", self.time, self.message)
    }
}
impl std::error::Error for SeekFailure {}

#[cfg(any(target_os = "macos", windows))]
fn capture_error(message: String, fps: u32, total: i32) -> anyhow::Error {
    if let Some((id, text)) = message
        .strip_prefix("SIP_SEEK/")
        .and_then(|s| s.split_once('/'))
        && let Ok(frame) = id.parse::<i32>()
        && (0..total).contains(&frame)
        && fps > 0
    {
        // 用与 WebKit 相同的微秒精度定位切点，不依赖本地化报错文本。
        return SeekFailure {
            time: (f64::from(frame) * 1e6 / f64::from(fps)).round() / 1e6,
            message: text.to_owned(),
        }
        .into();
    }
    anyhow::Error::msg(message)
}

#[cfg(target_os = "macos")]
#[path = "video_frame_pipe.rs"]
mod frame_pipe;
#[cfg(target_os = "macos")]
type SipVideoFrameCallback = extern "C" fn(
    frame_index: std::ffi::c_int,
    total_frames: std::ffi::c_int,
    adjusted: std::ffi::c_int,
    rgba_bytes: *const u8,
    byte_len: usize,
    user_data: *mut std::ffi::c_void,
) -> std::ffi::c_int;

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn sip_video_render_workers() -> i32;
    fn sip_render_html_video_frames(
        html_path_utf8: *const std::ffi::c_char,
        base_dir_utf8: *const std::ffi::c_char,
        width: std::ffi::c_int,
        height: std::ffi::c_int,
        fps: std::ffi::c_int,
        duration_sec: f64,
        poster_time_sec: f64,
        poster_path_utf8: *const std::ffi::c_char,
        lane: i32,
        lanes: i32,
        frame_cb: SipVideoFrameCallback,
        user_data: *mut std::ffi::c_void,
    ) -> *mut std::ffi::c_char;
    fn sip_audit_html_video_stage(
        html_path_utf8: *const std::ffi::c_char,
        base_dir_utf8: *const std::ffi::c_char,
        width: std::ffi::c_int,
        height: std::ffi::c_int,
        sample_times: *const f64,
        sample_count: std::ffi::c_int,
        sheet_indices: *const usize,
        sheet_count: usize,
        bottom_safe_px: std::ffi::c_int,
        audit_js: *const std::ffi::c_char,
        contact_sheet_path_utf8: *const std::ffi::c_char,
    ) -> *mut std::ffi::c_char;
    fn sip_free_cstr(ptr: *mut std::ffi::c_char);
}

#[cfg(target_os = "macos")]
pub(super) async fn audit_stage_html(
    html_path: PathBuf,
    base_dir: PathBuf,
    width: u32,
    height: u32,
    frames: &ReviewFrames,
    bottom_safe_px: u32,
    contact_sheet_path: Option<PathBuf>,
) -> Option<StageAudit> {
    use std::ffi::{CStr, CString};
    let sample_times = frames.times.clone();
    let indices = frames.indices.clone();
    tokio::task::spawn_blocking(move || {
        if sample_times.is_empty() {
            return None;
        }
        let html_c = CString::new(html_path.to_string_lossy().as_ref()).ok()?;
        let base_c = CString::new(base_dir.to_string_lossy().as_ref()).ok()?;
        let sheet_c = contact_sheet_path
            .as_ref()
            .and_then(|p| CString::new(p.to_string_lossy().as_ref()).ok());
        let script = CString::new(STAGE_AUDIT_SCRIPT).expect("内置检查脚本");
        let raw_json = unsafe {
            let ptr = sip_audit_html_video_stage(
                html_c.as_ptr(),
                base_c.as_ptr(),
                width as std::ffi::c_int,
                height as std::ffi::c_int,
                sample_times.as_ptr(),
                sample_times.len() as std::ffi::c_int,
                indices.as_ptr(),
                indices.len(),
                bottom_safe_px as std::ffi::c_int,
                script.as_ptr(),
                sheet_c
                    .as_ref()
                    .map(|c| c.as_ptr())
                    .unwrap_or(std::ptr::null()),
            );
            if ptr.is_null() {
                return None;
            }
            let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            sip_free_cstr(ptr);
            s
        };
        StageAudit::parse(&raw_json, sample_times.len())
    })
    .await
    .ok()
    .flatten()
}

#[cfg(not(any(target_os = "macos", windows)))]
pub(super) async fn audit_stage_html(
    _html_path: PathBuf,
    _base_dir: PathBuf,
    _width: u32,
    _height: u32,
    _frames: &ReviewFrames,
    _bottom_safe_px: u32,
    _contact_sheet_path: Option<PathBuf>,
) -> Option<StageAudit> {
    None
}

#[cfg(target_os = "macos")]
struct PipeCallbackCtx {
    frames: frame_pipe::FramePipe<ChildStdin>,
    adjusted: AtomicUsize,
    cancel: Arc<AtomicBool>,
    job_id: String,
}

#[cfg(target_os = "macos")]
extern "C" fn video_frame_pipe_cb(
    frame_index: std::ffi::c_int,
    total_frames: std::ffi::c_int,
    adjusted: std::ffi::c_int,
    rgba_bytes: *const u8,
    byte_len: usize,
    user_data: *mut std::ffi::c_void,
) -> std::ffi::c_int {
    if user_data.is_null() || rgba_bytes.is_null() {
        return 1;
    }
    let ctx = unsafe { &*(user_data as *const PipeCallbackCtx) };
    if ctx.cancel.load(Ordering::Relaxed) {
        ctx.frames.abort("已取消视频生成".into());
        return 2;
    }
    let slice = unsafe { std::slice::from_raw_parts(rgba_bytes, byte_len) };
    match ctx.frames.submit(frame_index, total_frames, slice) {
        Err(()) => return 1,
        Ok(false) => return 0,
        Ok(true) => {}
    }
    if adjusted != 0 {
        ctx.adjusted.fetch_add(1, Ordering::Relaxed);
    }
    if frame_index == 0 || frame_index % 6 == 0 || frame_index + 1 == total_frames {
        let ratio = (frame_index + 1) as f64 / (total_frames.max(1) as f64);
        let pct = (ratio * 100.0).round() as u32;
        update_job(
            &ctx.job_id,
            "rendering",
            &format!("正在按配音节奏合成画面… {pct}%"),
            0.62 + ratio * 0.31,
        );
    }
    0
}

#[cfg(any(target_os = "macos", windows))]
fn spawn_ffmpeg_encoder(
    ffmpeg_bin: &Path,
    width: u32,
    height: u32,
    fps: u32,
    frames: usize,
    audio_path: Option<&Path>,
    output_mp4: &Path,
    use_videotoolbox: bool,
) -> Result<Child> {
    let mut cmd = crate::desktop_process::command(ffmpeg_bin);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    #[cfg(windows)]
    {
        // 原样传输 PNG。尺寸已在采集端逐帧校验，避免往返复制整幅 RGBA。
        let _ = (width, height);
        cmd.args(["-f", "image2pipe", "-vcodec", "png"]);
    }
    #[cfg(target_os = "macos")]
    cmd.args(["-f", "rawvideo", "-pix_fmt", "rgba", "-s", &format!("{width}x{height}")]);
    cmd.args(["-r", &fps.to_string(), "-i", "pipe:0"]);
    if let Some(audio) = audio_path {
        cmd.arg("-i").arg(audio);
    }
    if use_videotoolbox {
        cmd.args([
            "-c:v",
            "h264_videotoolbox",
            "-b:v",
            "8000k",
            "-maxrate",
            "12000k",
            "-bufsize",
            "16000k",
            "-profile:v",
            "high",
            "-allow_sw",
            "1",
        ]);
    } else {
        cmd.args([
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-crf",
            "19",
            "-profile:v",
            "high",
        ]);
    }
    cmd.args([
        "-pix_fmt",
        "yuv420p",
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709",
        "-movflags",
        "+faststart",
    ]);
    if audio_path.is_some() {
        cmd.args(["-c:a", "aac", "-b:a", "160k", "-af"])
            .arg(crate::video_audio::fit_audio(frames, fps));
    } else {
        cmd.arg("-an");
    }
    cmd.arg(output_mp4)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    cmd.spawn().context("启动 FFmpeg 编码器失败")
}

#[cfg(target_os = "macos")]
pub(super) async fn render_stage_to_mp4(
    ffmpeg_bin: PathBuf,
    html_path: PathBuf,
    base_dir: PathBuf,
    poster_path: PathBuf,
    audio_path: Option<PathBuf>,
    output_mp4: PathBuf,
    width: u32,
    height: u32,
    fps: u32,
    duration_sec: f64,
    poster_time_sec: f64,
    job_id: String,
    cancel: Arc<AtomicBool>,
) -> Result<usize> {
    use std::ffi::{CStr, CString};

    let _guard = RENDER_LOCK.lock().await;
    let html_c = CString::new(html_path.to_string_lossy().as_ref())?;
    let base_c = CString::new(base_dir.to_string_lossy().as_ref())?;
    let poster_c = CString::new(poster_path.to_string_lossy().as_ref())?;
    let expected = (duration_sec * f64::from(fps)).ceil() as i32;
    let try_encode = move |use_vt: bool, lanes: i32| -> Result<usize> {
        if cancel.load(Ordering::Relaxed) {
            return Err(anyhow!("已取消视频生成"));
        }
        let mut child = spawn_ffmpeg_encoder(
            &ffmpeg_bin,
            width,
            height,
            fps,
            expected as usize,
            audio_path.as_deref(),
            &output_mp4,
            use_vt,
        )?;
        let stdin = child.stdin.take().context("无法连接视频编码器")?;
        let ctx = PipeCallbackCtx {
            frames: frame_pipe::FramePipe::new(stdin, lanes, fps as i32),
            adjusted: AtomicUsize::new(0),
            cancel: Arc::clone(&cancel),
            job_id: job_id.clone(),
        };
        let capture = |lane: i32| unsafe {
            // 原生层在所有回调退出后返回。主线程从不等待其他窗口的帧。
            let ptr = sip_render_html_video_frames(
                html_c.as_ptr(),
                base_c.as_ptr(),
                width as i32,
                height as i32,
                fps as i32,
                duration_sec,
                poster_time_sec,
                poster_c.as_ptr(),
                lane,
                lanes,
                video_frame_pipe_cb,
                std::ptr::from_ref(&ctx).cast_mut().cast(),
            );
            if !ptr.is_null() {
                let msg = CStr::from_ptr(ptr).to_string_lossy().into_owned();
                sip_free_cstr(ptr);
                ctx.frames.abort(msg);
            }
        };
        std::thread::scope(|group| {
            for lane in 1..lanes {
                let capture = &capture;
                if let Err(error) =
                    std::thread::Builder::new().spawn_scoped(group, move || capture(lane))
                {
                    ctx.frames.abort(format!("无法并行渲染：{error}"));
                    return;
                }
            }
            capture(0);
        });
        // 先关闭写入端，再等待 FFmpeg 完成 MP4 封装。
        let rendered = ctx.frames.finish(expected).map(drop);
        let output = child.wait_with_output().context("等待 FFmpeg 结束失败")?;
        rendered.map_err(|e| capture_error(e, fps, expected))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(anyhow!("FFmpeg 封装失败：{}", stderr.trim()));
        }
        anyhow::ensure!(
            std::fs::metadata(&output_mp4)?.len() >= 1024,
            "生成的 MP4 文件异常为空"
        );
        Ok(ctx.adjusted.into_inner())
    };

    tokio::task::spawn_blocking(move || {
        let raw =
            std::fs::read_to_string(html_path.with_file_name("raw_stage.html")).unwrap_or_default();
        let lanes = if duration_sec >= 4.0 && parallel_safe(&raw) {
            unsafe { sip_video_render_workers() }
        } else {
            1
        };
        let mut error = match try_encode(true, lanes) {
            Ok(count) => return Ok(count),
            Err(e) => e,
        };
        let retryable = |e: &anyhow::Error| {
            let text = e.to_string();
            !text.contains("取消") && !text.starts_with("舞台脚本异常")
        };
        if !retryable(&error) {
            return Err(error);
        }
        let msg = error.to_string();
        let encoder_failure = msg.contains("FFmpeg") || msg.contains("编码管道");
        if !encoder_failure
            && (lanes > 1
                || msg.contains("渲染超时")
                || msg.contains("帧渲染失败")
                || msg.contains("内核进程"))
        {
            error = match try_encode(true, 1) {
                Ok(count) => return Ok(count),
                Err(e) => e,
            };
        }
        if !retryable(&error) {
            return Err(error);
        }
        try_encode(false, 1)
    })
    .await
    .map_err(|e| anyhow!("视频渲染线程中断：{e}"))?
}

// WebKit 的 Canvas 路径栅格化依赖窗口缓存。相同的秒帧不能证明中间笔画相同。
#[cfg(target_os = "macos")]
fn parallel_safe(raw: &str) -> bool {
    static WALL_CLOCK: Lazy<Regex> = Lazy::new(|| {
        Regex::new(
        r"(?i)(?:math\s*\.\s*random|(?:date|performance)\s*\.\s*now|requestAnimationFrame|setInterval|setTimeout|<video|<iframe|<canvas|\.getContext\s*\(|webgl|@keyframes|\.animate\s*\()"
    ).unwrap()
    });
    !raw.is_empty() && raw.contains("__sipVideoSeek") && !WALL_CLOCK.is_match(raw)
}

#[cfg(not(any(target_os = "macos", windows)))]
pub(super) async fn render_stage_to_mp4(
    _ffmpeg_bin: PathBuf,
    _html_path: PathBuf,
    _base_dir: PathBuf,
    _poster_path: PathBuf,
    _audio_path: Option<PathBuf>,
    _output_mp4: PathBuf,
    _width: u32,
    _height: u32,
    _fps: u32,
    _duration_sec: f64,
    _poster_time_sec: f64,
    _job_id: String,
    _cancel: Arc<AtomicBool>,
) -> Result<usize> {
    Err(anyhow!("当前平台暂不支持原生离屏视频渲染"))
}

#[cfg(all(target_os = "macos", test))]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn seek_error_tracks_the_failed_frame_even_when_workers_skip_ahead() {
        let error = capture_error("SIP_SEEK/10/path/to/shot".into(), 24, 48);
        assert_eq!(error.downcast_ref::<SeekFailure>().unwrap().time, 0.416667);
        assert!(error.to_string().ends_with("path/to/shot"));
        for msg in [
            "SIP_SEEK/-1/e",
            "SIP_SEEK/48/e",
            "SIP_SEEK/e",
            "已取消视频生成",
        ] {
            assert!(
                capture_error(msg.into(), 24, 48)
                    .downcast_ref::<SeekFailure>()
                    .is_none()
            );
        }
    }

    #[test]
    fn clock_driven_stages_keep_one_window() {
        let seek = "window.__sipVideoSeek = t => draw(t)";
        assert!(parallel_safe(seek));
        for non_deterministic in [
            "Math.random()",
            "setTimeout(fn)",
            "@keyframes a",
            "<video>",
            "<canvas id='scene'></canvas>",
            "const pen = stage.getContext ('2d')",
            "Date.now()",
            "window.requestAnimationFrame(fn)",
        ] {
            assert!(!parallel_safe(&format!("{seek}\n{non_deterministic}")));
        }
        assert!(!parallel_safe(""));
    }

    #[test]
    #[ignore = "需指定本地 SIP_STUDIO_FFMPEG"]
    fn encoder_keeps_hold_after_narration() -> Result<()> {
        let ffmpeg = PathBuf::from(std::env::var("SIP_STUDIO_FFMPEG")?);
        let work = tempfile::tempdir()?;
        let audio = work.path().join("voice.wav");
        let video = work.path().join("film.mp4");
        let source = Command::new(&ffmpeg)
            .args(["-v", "error", "-f", "lavfi", "-i", "sine=d=1.4:r=44100"])
            .arg(&audio)
            .status()?;
        assert!(source.success());
        let mut encoder =
            spawn_ffmpeg_encoder(&ffmpeg, 128, 72, 24, 48, Some(&audio), &video, false)?;
        encoder
            .stdin
            .take()
            .unwrap()
            .write_all(&vec![128; 128 * 72 * 4 * 48])?;
        let result = encoder.wait_with_output()?;
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let frames = Command::new(ffmpeg)
            .args(["-v", "error", "-i"])
            .arg(video)
            .args([
                "-an",
                "-vf",
                "scale=1:1",
                "-pix_fmt",
                "gray",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()?;
        assert!(frames.status.success());
        assert_eq!(frames.stdout.len(), 48);
        Ok(())
    }
}
