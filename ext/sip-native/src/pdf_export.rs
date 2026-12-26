/**
 * [INPUT]: pdf_fonts 将阅读字体写入打印页。pdf_text 校对系统字体的文字映射。批注 PDF 经 desktop_files 直接暂存到目标卷。desktop_files 清理文件名。dirs 定位下载目录。macos_pdf.m 和 windows_pdf 分别渲染 HTML。
 * [OUTPUT]: 将表格 CSV 写入下载目录。export_pdf_to_downloads 串行生成 A4 文件。Windows 回归检查印刷字体。save_annotated_pdf_to_downloads 保留 PDF.js 批注。
 * [POS]: 供 router 的 /export/pdf 与 /export/annotated-pdf 共用文件命名规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#[path = "pdf_fonts.rs"]
mod fonts;

#[cfg(target_os = "macos")]
#[path = "pdf_text.rs"]
mod pdf_text;

use crate::state::SipState;
use anyhow::{Result, anyhow};
use once_cell::sync::Lazy;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;

#[cfg(target_os = "windows")]
#[path = "windows_pdf.rs"]
mod windows_pdf;

static PDF_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn sip_render_html_to_pdf(
        html_utf8: *const std::ffi::c_char,
        title_utf8: *const std::ffi::c_char,
        dest_path_utf8: *const std::ffi::c_char,
    ) -> *mut std::ffi::c_char;
    fn sip_free_cstr(ptr: *mut std::ffi::c_char);
}

fn sanitize_pdf_filename(raw: &str) -> String {
    crate::desktop_files::safe_stem(raw, "Sip-Export", 80)
}

fn unique_download_path(dir: &Path, title: &str) -> PathBuf {
    let base = sanitize_pdf_filename(title);
    let first = dir.join(format!("{base}.pdf"));
    if !first.exists() {
        return first;
    }
    for n in 2..1000 {
        let cand = dir.join(format!("{base} ({n}).pdf"));
        if !cand.exists() {
            return cand;
        }
    }
    dir.join(format!("{base}-{}.pdf", chrono::Utc::now().timestamp()))
}

#[cfg(target_os = "macos")]
async fn render_html_to_path(title: String, html: String, dest_path: PathBuf) -> Result<()> {
    use std::ffi::{CStr, CString};

    let parent = dest_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| anyhow!("无效的导出路径"))?
        .to_path_buf();
    if !parent.exists() {
        std::fs::create_dir_all(&parent)?;
    }

    let temp = tempfile::tempdir()?;
    let html_c = CString::new(html).map_err(|_| anyhow!("HTML 包含非法空字符"))?;
    let title_c = CString::new(title).unwrap_or_else(|_| CString::new("Sip 导出").unwrap());

    tokio::task::spawn_blocking(move || -> Result<()> {
        let temp_path = temp.path().join("result.pdf");
        let temp_c = CString::new(temp_path.to_string_lossy().as_ref())
            .map_err(|_| anyhow!("临时路径包含非法字符"))?;
        let ptr =
            unsafe { sip_render_html_to_pdf(html_c.as_ptr(), title_c.as_ptr(), temp_c.as_ptr()) };
        if !ptr.is_null() {
            let msg = unsafe { CStr::from_ptr(ptr) }
                .to_string_lossy()
                .into_owned();
            unsafe { sip_free_cstr(ptr) };
            return Err(anyhow!(msg));
        }
        let mut file = std::fs::File::open(&temp_path)?;
        if file.metadata()?.len() == 0 {
            return Err(anyhow!("生成的 PDF 内容为空"));
        }
        let mut staged = tempfile::NamedTempFile::new_in(parent)?;
        if let Some(mut corrected) = pdf_text::corrected(&temp_path, html_c.to_str()?) {
            corrected.save_to(&mut staged)?;
        } else {
            std::io::copy(&mut file, &mut staged)?;
        }
        staged.persist_noclobber(dest_path)?;
        Ok(())
    })
    .await
    .map_err(|e| anyhow!("PDF 渲染线程中断：{e}"))?
}

#[cfg(target_os = "windows")]
async fn render_html_to_path(_title: String, html: String, dest_path: PathBuf) -> Result<()> {
    windows_pdf::render(html, dest_path).await
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
async fn render_html_to_path(_title: String, _html: String, _dest_path: PathBuf) -> Result<()> {
    Err(anyhow!("当前平台暂不支持原生 PDF 导出"))
}

pub async fn export_pdf_to_downloads(state: &SipState, payload: &Value) -> Result<Value> {
    let title = payload["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Sip 导出")
        .to_string();
    let html = payload["html"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("缺少可导出的 HTML 内容"))?;
    let html = fonts::apply(state, html, &payload["pdfFonts"]).await?;

    let downloads = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| anyhow!("找不到下载文件夹"))?;

    export_in(&downloads, title, html).await
}

async fn export_in(downloads: &Path, title: String, html: String) -> Result<Value> {
    let _guard = PDF_LOCK.lock().await;
    let dest = unique_download_path(downloads, &title);
    render_html_to_path(title, html, dest.clone()).await?;
    Ok(json!({ "path": dest.to_string_lossy() }))
}

/// Save a lossless incrementally-annotated PDF copy (produced by PDF.js `saveDocument()`) into ~/Downloads.
pub fn save_annotated_pdf_to_downloads(payload: &Value) -> Result<Value> {
    use base64::Engine as _;
    let title = payload["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Sip-带批注");
    let b64 = payload["base64"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少批注 PDF 数据"))?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| anyhow!("PDF 数据解码失败：{e}"))?;
    if !bytes.starts_with(b"%PDF-") {
        return Err(anyhow!("无效的 PDF 文件头"));
    }
    let downloads = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| anyhow!("找不到下载文件夹"))?;
    let dest = crate::desktop_files::save_named(
        bytes.as_slice(),
        &downloads,
        &sanitize_pdf_filename(title),
        "pdf",
    )?;
    Ok(json!({ "path": dest.to_string_lossy(), "bytes": bytes.len() }))
}

pub fn save_csv_to_downloads(payload: &Value) -> Result<Value> {
    let raw_name = payload
        .get("filename")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("sip-table");
    let stem = raw_name
        .strip_suffix(".csv")
        .or_else(|| raw_name.strip_suffix(".CSV"))
        .unwrap_or(raw_name);
    let csv = payload
        .get("csv")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("CSV 内容为空"))?;
    let downloads = dirs::download_dir()
        .or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))
        .ok_or_else(|| anyhow!("找不到下载文件夹"))?;
    // Prepend UTF-8 BOM so Excel/Numbers opens CJK cells cleanly
    let mut bytes = Vec::with_capacity(3 + csv.len());
    bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    bytes.extend_from_slice(csv.as_bytes());
    let dest = crate::desktop_files::save_named(
        bytes.as_slice(),
        &downloads,
        &sanitize_pdf_filename(stem),
        "csv",
    )?;
    Ok(json!({ "path": dest.to_string_lossy(), "bytes": bytes.len() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_pdf_filenames_safely() {
        assert_eq!(sanitize_pdf_filename("  AI / 播客: 精读? "), "AI 播客 精读");
        assert_eq!(sanitize_pdf_filename("..."), "Sip-Export");
        assert_eq!(sanitize_pdf_filename(""), "Sip-Export");
    }

    #[cfg(target_os = "windows")]
    #[test]
    #[ignore = "需要 Windows WebView2 运行时，由 Windows 构建任务显式运行"]
    fn exports_long_a4_article_on_windows() -> Result<()> {
        use std::fs;
        let folder = tempfile::tempdir()?;
        let dir = folder.path().join("下载 Downloads");
        fs::create_dir(&dir)?;
        let first = dir.join("细品 AI 改写.pdf");
        fs::write(&first, b"existing")?;
        // 模拟含内嵌配图的长页面。超过 NavigateToString 容量后仍须导出末页。
        let html = format!(
            r#"<!doctype html><html><head><meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:">
            <title>细品 · The Web Component</title>
            <style>@page {{ size: A4; margin: 15.5mm; }} body {{ font-size: 11pt; line-height: 1.7 }}
            h2 {{ break-before: page }} h1 {{ color: #174685 }} /*sip-pdf-fonts*/</style></head>
            <body><h1>The Web Component</h1><p>细品 · AI 改写</p>
            <p>SQLite 数据库可以在网页里运行。</p><!-- {} -->
            <h2>Page two</h2><p>第二页，中文与 English 正文。</p>
            <h2>End of article</h2><p>最后一页 · Sip A4</p></body></html>"#,
            "x".repeat(2_100_000)
        );
        let state = crate::test_state::make_test_state(&folder.path().join("profile"));
        let html = state.rt.block_on(fonts::apply(
            &state,
            &html,
            &json!({"fontFamily":"LXGW WenKai"}),
        ))?;
        let reply = state
            .rt
            .block_on(export_in(&dir, "细品: AI 改写".into(), html))?;
        let path = dir.join("细品 AI 改写 (2).pdf");
        assert_eq!(reply["path"], path.to_string_lossy().as_ref());
        assert_eq!(fs::read(&first)?, b"existing");
        let pdf = fs::read(&path)?;
        assert!(pdf.starts_with(b"%PDF-") && pdf.windows(5).any(|w| w == b"%%EOF"));
        // 缺字体时 WebView2 仍会返回有效 PDF。核对成品引用的字体名。
        assert!(regex::bytes::Regex::new(r"/BaseFont\s*/[A-Z+]*LXGWWenKai")?.is_match(&pdf));
        let pages = regex::bytes::Regex::new(r"/Type\s*/Page\b")?
            .find_iter(&pdf)
            .count();
        assert_eq!(pages, 3);
        let boxes = regex::bytes::Regex::new(r"/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]")?;
        let mut count = 0;
        for size in boxes.captures_iter(&pdf) {
            let width = std::str::from_utf8(&size[1])?.parse::<f64>()?;
            let height = std::str::from_utf8(&size[2])?.parse::<f64>()?;
            assert!(
                (width - 595.28).abs() < 2.0 && (height - 841.89).abs() < 2.0,
                "{width} x {height}"
            );
            count += 1;
        }
        assert!(count > 0);
        println!(
            "Windows WebView2 A4: {pages} pages, {} bytes, UTF-8, duplicate preserved",
            pdf.len()
        );
        if let Some(out) = std::env::var_os("SIP_PDF_TEST_OUTPUT") {
            fs::copy(path, out)?;
        }
        Ok(())
    }

    #[test]
    fn concurrent_annotation_exports_preserve_existing_pdf() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let original = dir.path().join("画册.pdf");
        std::fs::write(&original, b"existing")?;
        let mut paths = std::thread::scope(|s| {
            let handles = (0..4u8)
                .map(|index| {
                    let folder = dir.path();
                    s.spawn(move || {
                        let path =
                            crate::desktop_files::save_named(&[index][..], folder, "画册", "pdf")
                                .unwrap();
                        assert_eq!(std::fs::read(&path).unwrap(), [index]);
                        path
                    })
                })
                .collect::<Vec<_>>();
            handles
                .into_iter()
                .map(|h| h.join().unwrap())
                .collect::<Vec<_>>()
        });
        paths.sort();
        paths.dedup();
        assert_eq!(paths.len(), 4);
        assert_eq!(std::fs::read(&original)?, b"existing");
        Ok(())
    }

    #[test]
    fn unique_path_avoids_collisions() {
        let tmp = std::env::temp_dir().join(format!("sip-pdf-uniq-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&tmp);
        let first = tmp.join("Demo.pdf");
        std::fs::write(&first, b"pdf").unwrap();
        let next = unique_download_path(&tmp, "Demo");
        assert_eq!(next, tmp.join("Demo (2).pdf"));
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
