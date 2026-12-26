//! [INPUT]: 用临时目录、模拟地址和独立任务测试下载。
//! [OUTPUT]: 核对原图复制、重复下载与路径编码。Windows 实际解码验证可开关字幕和烧录后双行像素。验证下载样本、烧录顺序、媒体地址、命名、格式与取消。
//! [POS]: media_save 子模块的本机回归用例。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;

#[test]
fn unwraps_local_proxy_urls_only() {
    let proxied_img = "http://127.0.0.1:41234/img-proxy?token=abc&url=https%3A%2F%2Fpbs.twimg.com%2Fmedia%2F1.jpg";
    assert_eq!(
        unwrap_local_proxy_url(proxied_img),
        "https://pbs.twimg.com/media/1.jpg"
    );
    let proxied_media = "http://localhost:41234/media-proxy/stream.mp4?token=xyz&url=https%3A%2F%2Ff.video.weibocdn.com%2Fo0%2Fa.mp4";
    assert_eq!(
        unwrap_local_proxy_url(proxied_media),
        "https://f.video.weibocdn.com/o0/a.mp4"
    );
    let public = "https://example.com/pic.png?w=100";
    assert_eq!(unwrap_local_proxy_url(public), public);
    let other_local = "http://127.0.0.1:9999/secret?url=https%3A%2F%2Fexample.com%2Fa.png";
    assert_eq!(unwrap_local_proxy_url(other_local), other_local);
}

#[test]
fn allowlist_blocks_ssrf_and_allows_book_server_port() {
    assert!(is_allowed_fetch_url(
        "https://pbs.twimg.com/media/a.jpg",
        45678
    ));
    assert!(is_allowed_fetch_url(
        "http://127.0.0.1:45678/covers/1.jpg",
        45678
    ));
    assert!(is_allowed_fetch_url(
        "http://localhost:45678/ai-image/x.png",
        45678
    ));
    assert!(!is_allowed_fetch_url("http://127.0.0.1:9999/admin", 45678));
    assert!(!is_allowed_fetch_url(
        "http://localhost:8080/internal",
        45678
    ));
    assert!(!is_allowed_fetch_url("http://[::1]:45678/x", 45678));
    assert!(!is_allowed_fetch_url(
        "http://169.254.169.254/latest/meta-data",
        45678
    ));
    assert!(!is_allowed_fetch_url("http://0.0.0.0:80/foo", 45678));
    assert!(!is_allowed_fetch_url("file:///etc/passwd", 45678));
}

#[test]
fn detects_mime_and_ext_from_magic_ct_url_and_kind() {
    assert_eq!(
        detect_media_mime_and_ext(b"\x89PNG\r\n\x1a\nxxxx", None, "", "image"),
        ("image/png", "png")
    );
    assert_eq!(
        detect_media_mime_and_ext(&[0xFF, 0xD8, 0xFF, 0xE0], None, "", "image"),
        ("image/jpeg", "jpg")
    );
    assert_eq!(
        detect_media_mime_and_ext(b"GIF89a1234", None, "", "image"),
        ("image/gif", "gif")
    );
    assert_eq!(
        detect_media_mime_and_ext(b"RIFF1234WEBP", None, "", "image"),
        ("image/webp", "webp")
    );
    assert_eq!(
        detect_media_mime_and_ext(b"\x00\x00\x00\x20ftypisom\x00\x00", None, "", "video"),
        ("video/mp4", "mp4")
    );
    assert_eq!(
        detect_media_mime_and_ext(b"\x00\x00\x00\x20ftypM4A \x00\x00", None, "", "audio"),
        ("audio/mp4", "m4a")
    );
    assert_eq!(
        detect_media_mime_and_ext(b"ID3\x04\x00\x00", None, "", "audio"),
        ("audio/mpeg", "mp3")
    );
    assert_eq!(
        detect_media_mime_and_ext(&[0x1A, 0x45, 0xDF, 0xA3, 0x01], None, "", "video"),
        ("video/webm", "webm")
    );
    assert_eq!(
        detect_media_mime_and_ext(b"unknown", Some("image/webp; charset=utf-8"), "", "image"),
        ("image/webp", "webp")
    );
    assert_eq!(
        detect_media_mime_and_ext(
            b"unknown",
            None,
            "https://cdn.example.com/a/b.png?v=1",
            "image"
        ),
        ("image/png", "png")
    );
    assert_eq!(
        detect_media_mime_and_ext(b"unknown", None, "https://cdn.example.com/stream", "audio"),
        ("audio/mpeg", "mp3")
    );
}

#[test]
fn sanitizes_filename_stems_and_deduplicates_paths() {
    assert_eq!(
        sanitize_download_stem(Some("  AI/Agent: 未来已来?*  "), "fallback"),
        "AI Agent 未来已来"
    );
    let long_zh = "这是一段非常非常长的中文标题".repeat(6);
    let stem = sanitize_download_stem(Some(&long_zh), "fallback");
    assert!(stem.chars().count() <= MAX_DOWNLOAD_STEM_CHARS);
    assert_eq!(
        sanitize_download_stem(Some("...///..."), "sip-image"),
        "sip-image"
    );

    let tmp = tempfile::tempdir().unwrap();
    let p1 = unique_download_path(tmp.path(), "demo", "png");
    assert_eq!(p1.file_name().unwrap(), "demo.png");
    std::fs::write(&p1, b"1").unwrap();
    let p2 = unique_download_path(tmp.path(), "demo", "png");
    assert_eq!(p2.file_name().unwrap(), "demo (2).png");
    std::fs::write(&p2, b"2").unwrap();
    let p3 = unique_download_path(tmp.path(), "demo", "png");
    assert_eq!(p3.file_name().unwrap(), "demo (3).png");
}

#[test]
fn parses_data_url_image_bytes() {
    let png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x00";
    let b64 = base64::engine::general_purpose::STANDARD.encode(png);
    let (mime, bytes) = parse_data_url(&format!("data:image/png;base64,{b64}")).unwrap();
    assert_eq!(mime, "image/png");
    assert_eq!(bytes, png);
}

#[test]
fn formats_bytes_and_cancels_registered_download() {
    assert_eq!(format_bytes(512), "512 B");
    assert_eq!(format_bytes(4096), "4 KB");
    assert_eq!(format_bytes(12_800_000), "12.2 MB");
    assert_eq!(format_bytes(1_342_177_280), "1.25 GB");

    let flag = register_download_cancel("media-dl:test-cancel-1");
    assert!(!flag.load(Ordering::Relaxed));
    let res = cancel_download(&json!({ "taskId": "media-dl:test-cancel-1" })).unwrap();
    assert_eq!(res["cancelled"], true);
    assert!(flag.load(Ordering::Relaxed));
    remove_download_cancel("media-dl:test-cancel-1");
    let missing = cancel_download(&json!({ "taskId": "media-dl:test-cancel-1" })).unwrap();
    assert_eq!(missing["cancelled"], false);
}

use crate::test_state::make_test_state;
use subcast_core::{
    db,
    model::{Episode, Segment, Transcript},
};

fn sample(state: &SipState, file: &Path, id: &str) -> Result<()> {
    let mut db = state.subcast.db.lock();
    let ep = Episode {
        id: id.into(),
        guid: format!("local:{}", file.display()),
        title: "灯光 · 海岸".into(),
        video_id: Some(format!("local:{id}")),
        origin: "local".into(),
        ..Default::default()
    };
    db::upsert_episodes(&mut db, &[ep])?;
    let segments = [
        (0.5, 2.0, "The waves return."),
        (3.0, 4.5, "We wait for dawn."),
    ]
    .into_iter()
    .map(|(start, end, text)| Segment {
        start,
        end,
        text: text.to_string(),
        words: None,
        speaker: None,
    })
    .collect();
    db::save_transcript(
        &db,
        &Transcript {
            episode_id: id.into(),
            source: "fixture".into(),
            language: "en".into(),
            segments,
        },
    )?;
    db::set_blob(&db, id, "zh", r#"["潮水又回来了。","我们等待黎明。"]"#)?;
    db::set_blob(&db, id, "sip-offset", "0.25")?;
    Ok(())
}

fn wait_for_file(state: &SipState, id: &str) -> Result<PathBuf> {
    for _ in 0..600 {
        if let Some(t) = state
            .tasks
            .lock()
            .get(&format!("media-dl:{id}"))
            .filter(|t| t.done)
        {
            return t
                .artifact_path
                .as_deref()
                .map(PathBuf::from)
                .ok_or_else(|| anyhow!("下载未成功 {:?}", t.error));
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    Err(anyhow!("测试超时"))
}

#[test]
fn options_validate_source_and_subtitle_availability() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let input = dir.path().join("input.mp4");
    std::fs::write(&input, b"unchanged")?;
    sample(&state, &input, "export")?;
    let payload = json!({"episodeId":"export"});
    let opt = video_download_options(&state, &payload)?;
    assert_eq!(opt["qualityCaps"], json!([]));
    assert_eq!(opt["hasSubtitles"], true);
    assert_eq!(opt["hasTranslation"], true);
    assert_eq!(opt["englishOriginal"], true);
    assert_eq!(opt["missingTranslations"], 0);
    assert_eq!(
        opt["captionSamples"][0],
        json!({
            "original":"The waves return.", "translation":"潮水又回来了。", "startSec":0.75
        })
    );
    let later = video_download_options(&state, &json!({"episodeId":"export", "playbackSec":3.6}))?;
    assert_eq!(later["captionSamples"][0]["original"], "We wait for dawn.");
    assert_eq!(later["captionSamples"][0]["startSec"], 3.25);
    assert_eq!(later["captionSamples"].as_array().unwrap().len(), 2);
    db::set_blob(
        &state.subcast.db.lock(),
        "export",
        "zh",
        r#"["The waves return.", "我们等待黎明。"]"#,
    )?;
    let partial = video_download_options(&state, &payload)?;
    assert_eq!(partial["missingTranslations"], 1);
    assert_eq!(partial["captionSamples"][0]["translation"], Value::Null);
    assert_eq!(
        partial["captionSamples"][1]["translation"],
        "我们等待黎明。"
    );
    assert!(
        start_episode_download(&state, &json!({"episodeId":"export","videoMaxHeight":720}))
            .is_err()
    );
    assert!(
        start_episode_download(
            &state,
            &json!({"episodeId":"export","subtitleMode":"always"})
        )
        .is_err()
    );
    db::delete_blob(&state.subcast.db.lock(), "export", "zh")?;
    assert_eq!(
        video_download_options(&state, &payload)?["hasTranslation"],
        false
    );
    let out = downloads_dir(&state);
    std::fs::create_dir_all(&out)?;
    let first = out.join("灯光 · 海岸.mp4");
    std::fs::write(&first, b"first")?;
    assert_eq!(start_episode_download(&state, &payload)?["started"], true);
    let saved = wait_for_file(&state, "export")?;
    assert_eq!(std::fs::read(saved)?, b"unchanged");
    assert_eq!(std::fs::read(first)?, b"first");
    assert_eq!(std::fs::read(input)?, b"unchanged");
    assert_eq!(std::fs::read_dir(&out)?.count(), 2);
    for (vid, caps) in [
        ("bili:BV1234567890", vec![480, 720, 1080]),
        ("ted:intro", vec![]),
        ("ytdlp:123", vec![]),
        ("vid-123", vec![480, 720, 1080, 2160]),
    ] {
        db::upsert_episodes(
            &mut state.subcast.db.lock(),
            &[Episode {
                id: vid.into(),
                video_id: Some(vid.into()),
                guid: vid.into(),
                ..Default::default()
            }],
        )?;
        let opt = video_download_options(&state, &json!({"episodeId":vid}))?;
        assert_eq!(opt["qualityCaps"], json!(caps));
        assert_eq!(opt["hasSubtitles"], false);
    }
    Ok(())
}

#[test]
fn cancel_stalled_stream_and_remove_partial() -> Result<()> {
    use std::io::{Read, Write};
    let dir = tempfile::tempdir()?;
    let mut state = make_test_state(dir.path());
    let out = downloads_dir(&state);
    std::fs::create_dir_all(&out)?;
    let server = std::net::TcpListener::bind("127.0.0.1:0")?;
    state.book_server.port = server.local_addr()?.port();
    let url = format!("http://{}/sample.mp4", server.local_addr()?);
    let cancel = Arc::new(AtomicBool::new(false));
    let stopped = cancel.clone();
    let worker = std::thread::spawn(move || {
        let (mut client, _) = server.accept().unwrap();
        let mut buf = [0u8; 4096];
        client.read(&mut buf).unwrap();
        client.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100000\r\nContent-Type: video/mp4\r\n\r\n12345678").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(250));
        stopped.store(true, Ordering::Relaxed);
        client
            .set_read_timeout(Some(std::time::Duration::from_secs(3)))
            .unwrap();
        let _ = client.read(&mut buf);
    });
    let start = std::time::Instant::now();
    let error = state
        .rt
        .block_on(async {
            tokio::time::timeout(
                std::time::Duration::from_secs(2),
                stream_http_to_downloads(
                    &state,
                    &url,
                    "video",
                    &out,
                    "sample",
                    None,
                    cancel,
                    Some("test"),
                ),
            )
            .await
        })?
        .unwrap_err();
    assert!(is_cancelled_err(&error), "{error:#}");
    assert!(start.elapsed().as_secs_f64() < 1.8);
    assert_eq!(std::fs::read_dir(out)?.count(), 0);
    assert_eq!(state.tasks.lock()["test"].progress, 8.0 / 100000.0);
    worker.join().unwrap();
    Ok(())
}

#[test]
#[ignore = "需要 FFmpeg 和包含 combined.mp4 的合成视频夹具目录"]
fn local_caption_export() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let fixture = PathBuf::from(std::env::var_os("SIP_VIDEO_FIXTURES").unwrap());
    let input = fixture.join("combined.mp4");
    let original = std::fs::read(&input)?;
    sample(&state, &input, "caption-test")?;
    let mut cases = vec![("soft", "wenkai", "soft"), ("burn", "wenkai", "burn")];
    let fonts = crate::font_assets::builtin_dir(&state.data_dir);
    std::fs::create_dir_all(&fonts)?;
    for key in ["sans", "serif"] {
        let spec = crate::font_assets::resolve_spec(key).unwrap();
        let file = fixture.join("fonts").join(spec.file_name);
        if file.is_file() {
            std::fs::copy(file, fonts.join(spec.file_name))?;
            cases.push(("burn", key, key));
        }
    }
    for &(mode, font, out) in &cases {
        let preview = state.rt.block_on(caption_preview(
            &state,
            &json!({"subtitleFont":font,"text":"The waves return.","translation":"潮水又回来了。"}),
        ))?;
        assert_eq!(
            preview["family"],
            crate::card_art::resolve_font_override(Some(font), "")
        );
        let url = preview["dataUrl"].as_str().context("没有生成预览")?;
        std::fs::write(
            fixture.join(format!("{font}.png")),
            base64::engine::general_purpose::STANDARD.decode(url.split_once(',').unwrap().1)?,
        )?;
        let request = json!({"episodeId":"caption-test","subtitleMode":mode,"subtitleContent":"bilingual","subtitleFont":font});
        assert_eq!(start_episode_download(&state, &request)?["started"], true);
        let saved = wait_for_file(&state, "caption-test")?;
        assert_eq!(saved.extension().unwrap(), "mp4");
        assert!(saved.metadata()?.len() > 0);
        let info = std::process::Command::new("ffprobe")
            .args(["-v", "error", "-show_streams", "-of", "json"])
            .arg(&saved)
            .output()?;
        let data: Value = serde_json::from_slice(&info.stdout)?;
        let types = data["streams"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s["codec_type"].as_str())
            .collect::<Vec<_>>();
        assert_eq!(types.contains(&"subtitle"), mode == "soft");
        if mode == "soft" {
            let converted = std::process::Command::new("ffmpeg")
                .args(["-v", "error", "-i"])
                .arg(&saved)
                .args(["-map", "0:s:0", "-f", "srt", "-"])
                .output()?;
            assert!(converted.status.success());
            let srt = String::from_utf8(converted.stdout)?.replace("\r\n", "\n");
            assert!(
                srt.contains("00:00:00,750 --> 00:00:02,250\n潮水又回来了。\nThe waves return.")
            );
            assert!(
                srt.contains("00:00:03,250 --> 00:00:04,750\n我们等待黎明。\nWe wait for dawn.")
            );
        }
        assert!(types.contains(&"audio") && types.contains(&"video"));
        let output = fixture.join(format!("{out}-test.mp4"));
        std::fs::copy(saved, output)?;
    }
    assert_eq!(std::fs::read(input)?, original);
    assert_eq!(
        std::fs::read_dir(downloads_dir(&state))?.count(),
        cases.len()
    );
    Ok(())
}

#[test]
fn rejects_an_error_page_with_a_video_filename() -> Result<()> {
    use std::io::{Read, Write};
    let dir = tempfile::tempdir()?;
    let mut state = make_test_state(dir.path());
    let server = std::net::TcpListener::bind("127.0.0.1:0")?;
    state.book_server.port = server.local_addr()?.port();
    let url = format!("http://{}/sample.mp4", server.local_addr()?);
    let worker = std::thread::spawn(move || {
        let (mut client, _) = server.accept().unwrap();
        let _ = client.read(&mut [0; 4096]).unwrap();
        client.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: Text/HTML; charset=UTF-8\r\nContent-Length: 13\r\n\r\n<html></html>").unwrap();
    });
    let out = downloads_dir(&state);
    std::fs::create_dir_all(&out)?;
    let err = state
        .rt
        .block_on(stream_http_to_downloads(
            &state,
            &url,
            "video",
            &out,
            "sample",
            None,
            Arc::new(AtomicBool::new(false)),
            None,
        ))
        .unwrap_err();
    worker.join().unwrap();
    assert!(err.to_string().contains("未返回可下载的媒体"));
    assert_eq!(std::fs::read_dir(out)?.count(), 0);
    Ok(())
}

#[test]
fn drawing_and_encoding_do_not_reuse_download_percent() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let report = Report {
        state: &state,
        task_id: "sample",
        stem: "下载测试",
    };
    report.bytes("video", 92, Some(100));
    assert_eq!(state.tasks.lock()["sample"].progress, 0.92);
    report.stage("drawing");
    report.drawing(28, 350);
    let status = state.tasks.lock()["sample"].clone();
    assert_eq!(status.progress, 0.);
    assert_eq!(status.download.unwrap().caption_progress, Some((28, 350)));
    report.encode(0.05);
    report.drawing(45, 350);
    let status = state.tasks.lock()["sample"].clone();
    assert_eq!(status.stage, "burning");
    assert_eq!(status.progress, 0.05);
    assert_eq!(status.download.unwrap().caption_progress, None);
    Ok(())
}

#[test]
#[ignore = "需要 FFmpeg，由 Windows 桌面构建显式运行"]
fn windows_desktop_downloads_bilingual_video() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("下载 100% #1");
    std::fs::create_dir(&root)?;
    let state = Arc::new(make_test_state(&root));
    let ffmpeg = state.rt.block_on(subcast_core::videoclip::ensure_ffmpeg(
        &state.subcast.data,
        &AtomicBool::new(false),
        |_, _| {},
    ))?;
    let run = || {
        let mut cmd = crate::desktop_process::command(&ffmpeg);
        cmd.args(["-nostdin", "-loglevel", "error"]);
        cmd
    };
    let input = root.join("海岸 #1.mp4");
    let source = run()
        .args([
            "-f",
            "lavfi",
            "-i",
            "color=c=0x152130:size=960x540:rate=12:duration=5",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=5",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            "-pix_fmt",
            "yuv420p",
        ])
        .arg(&input)
        .output()?;
    assert!(
        source.status.success(),
        "{}",
        String::from_utf8_lossy(&source.stderr)
    );
    let original = std::fs::read(&input)?;
    sample(&state, &input, "desktop-bilingual")?;
    for mode in ["soft", "burn"] {
        let request = json!({
            "episodeId":"desktop-bilingual", "subtitleMode":mode,
            "subtitleContent":"bilingual","subtitleFont":"wenkai"
        });
        assert_eq!(start_episode_download(&state, &request)?["started"], true);
        let saved = wait_for_file(&state, "desktop-bilingual")?;
        let result = run()
            .arg("-i")
            .arg(&saved)
            .args(["-map", "0:s:0", "-f", "srt", "pipe:1"])
            .output()?;
        if mode == "soft" {
            assert!(result.status.success());
            let srt = String::from_utf8(result.stdout)?.replace("\r\n", "\n");
            assert!(
                srt.contains("00:00:00,750 --> 00:00:02,250\n潮水又回来了。\nThe waves return.")
            );
            assert!(
                srt.contains("00:00:03,250 --> 00:00:04,750\n我们等待黎明。\nWe wait for dawn.")
            );
            continue;
        }
        assert!(!result.status.success());
        // 背景为深色，按亮色文字行的连续区间计数。对比字幕前、句中和两句之间。
        for (time, visible) in [("0.2", false), ("1.4", true), ("2.7", false), ("3.8", true)] {
            let shot = run()
                .args(["-ss", time, "-i"])
                .arg(&saved)
                .args([
                    "-frames:v",
                    "1",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "gray",
                    "pipe:1",
                ])
                .output()?;
            assert_eq!(shot.stdout.len(), 960 * 540);
            let mut bands = 0;
            let mut last = 0;
            for (y, row) in shot.stdout.chunks_exact(960).enumerate() {
                if row.iter().filter(|p| **p > 135).count() >= 4 {
                    if y > last + 5 {
                        bands += 1;
                    }
                    last = y;
                }
            }
            assert_eq!(bands, if visible { 2 } else { 0 }, "字幕行数异常 {time}s");
        }
        if let Some(out) = std::env::var_os("SIP_CAPTION_TEST_OUTPUT") {
            std::fs::copy(&saved, out)?;
        }
    }
    assert_eq!(std::fs::read(input)?, original);
    Ok(())
}

#[test]
fn chat_image_file_url_copies_and_downloads_original_bytes() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(tmp.path());
    let path = tmp.path().join("原图 1 #2.jpg");
    let original = include_bytes!("../../../assets/assistant-avatars/cat-scholar.jpg");
    std::fs::write(&path, original)?;
    let url = reqwest::Url::from_file_path(&path).unwrap().to_string();
    let payload = serde_json::json!({"url":url, "kind":"image","title":"阅读伙伴"});
    let data = state.rt.block_on(copy_image(&state, &payload))?;
    let (_, bytes) = parse_data_url(data["dataUrl"].as_str().unwrap())?;
    assert_eq!(bytes.as_slice(), original.as_slice());
    let a = state.rt.block_on(download_asset(&state, &payload))?;
    let b = state.rt.block_on(download_asset(&state, &payload))?;
    assert_ne!(a["path"], b["path"]);
    for item in [a, b] {
        let dst = PathBuf::from(item["path"].as_str().unwrap());
        assert!(dst.starts_with(tmp.path().join("downloads")));
        assert_eq!(std::fs::read(dst)?.as_slice(), original.as_slice());
    }
    Ok(())
}
