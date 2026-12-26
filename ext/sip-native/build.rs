/**
 * [INPUT]: macos_app_icon.m 绘制运行图标。release.sh 指定发布版本。仅在缺少覆盖值时跟踪并读取 nsh.json。macOS 的本机句向量、麦克风、媒体控制、文字识别、Cookie、PDF、WebKit 视频捕获、原生分镜及图层头文件。
 * [OUTPUT]: 为各端提供 SIP_APP_VERSION。编译 libsip_macos_cookies.a，链接系统框架。
 * [POS]: 只在 macOS 目标编译 Objective-C。Rust 通过 C ABI 调用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    // 预备发布只改临时清单。安装和独立编译则跟随仓库中的应用版本。
    println!("cargo:rerun-if-env-changed=SIP_RELEASE_APP_VERSION");
    let version = env::var("SIP_RELEASE_APP_VERSION").unwrap_or_else(|_| {
        // 发布版本已由环境指定。只在本地构建时监听清单，避免版本落盘后重编两种架构。
        println!("cargo:rerun-if-changed=../../nsh.json");
        let config = std::fs::read("../../nsh.json").expect("读取 Sip 应用配置");
        let manifest: serde_json::Value =
            serde_json::from_slice(&config).expect("解析 Sip 应用配置");
        manifest["version"]
            .as_str()
            .expect("缺少应用版本")
            .to_owned()
    });
    assert!(
        !version.is_empty() && !version.contains(['\r', '\n']),
        "无效的应用版本"
    );
    println!("cargo:rustc-env=SIP_APP_VERSION={version}");

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR missing"));
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("x86_64") => "x86_64",
        _ => "arm64",
    };

    println!("cargo:rerun-if-changed=src/macos_video_canvas.h");
    println!("cargo:rerun-if-changed=src/macos_video_layers.h");
    println!("cargo:rerun-if-changed=src/macos_video_figure.h");
    let mut archive = Command::new("/usr/bin/ar");
    archive
        .arg("rcs")
        .arg(out_dir.join("libsip_macos_cookies.a"));
    for module in [
        "macos_cookies",
        "macos_embedding",
        "macos_app_icon",
        "macos_microphone",
        "macos_pdf",
        "macos_video_render",
        "macos_video_studio",
        "macos_media_session",
        "macos_vision_ocr",
    ] {
        let src = format!("src/{module}.m");
        let obj = out_dir.join(format!("{module}.o"));
        println!("cargo:rerun-if-changed={src}");
        let status = Command::new("/usr/bin/clang")
            .args(["-fobjc-arc", "-arch", arch, "-O2", "-c", &src, "-o"])
            .arg(&obj)
            .status()
            .expect("failed to invoke /usr/bin/clang");
        assert!(status.success(), "clang failed compiling {src}");
        archive.arg(obj);
    }
    let status = archive.status().expect("failed to invoke /usr/bin/ar");
    assert!(
        status.success(),
        "ar failed archiving libsip_macos_cookies.a"
    );

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=sip_macos_cookies");
    for framework in [
        "WebKit",
        "AppKit",
        "CoreGraphics",
        "NaturalLanguage",
        "Foundation",
        "AVFoundation",
        "CoreVideo",
        "CoreMedia",
        "CoreText",
        "ImageIO",
        "MediaPlayer",
        "Vision",
        "PDFKit",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
