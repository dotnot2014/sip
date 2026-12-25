//! [INPUT]: WebView2 直接载入随包的阅读器。独立数据库、临时文件、原生书籍服务。
//! [OUTPUT]: 核对脚本、压缩副本与样式摘要。检查五种文本的章节正文。验证 14 种版面和 8 种滚动条设置。覆盖路径解析、格式、拖放入库与失效路径恢复。
//! [POS]: book_import 的跨平台回归测试。不接触用户的书库。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
#[cfg(windows)]
#[test]
fn windows_desktop_dropped_book_paths() {
    let raw = r"D:\笔记 #100%20\测试.pdf";
    assert_eq!(resolve_dropped_book_path(raw).unwrap(), Path::new(raw));
    let url = "file://localhost/D:/Book%20s/100%25%23.epub?session=1";
    assert_eq!(
        resolve_dropped_book_path(url).unwrap(),
        Path::new(r"D:\Book s\100%#.epub")
    );
}

#[cfg(not(windows))]
#[test]
fn resolve_dropped_path_handles_localhost_and_percent_encoding() {
    let p = resolve_dropped_book_path(
        "file://localhost/Users/joe/Downloads/Impro%20-%20Keith%20Johnstone.pdf",
    )
    .unwrap();
    assert_eq!(
        p.to_string_lossy(),
        "/Users/joe/Downloads/Impro - Keith Johnstone.pdf"
    );

    let p2 = resolve_dropped_book_path(
        "file:///Users/joe/Downloads/Impro%20-%20Keith%20Johnstone.epub?foo=1",
    )
    .unwrap();
    assert_eq!(
        p2.to_string_lossy(),
        "/Users/joe/Downloads/Impro - Keith Johnstone.epub"
    );
}

#[test]
fn magic_bytes_detect_pdf_and_epub_without_extension() {
    assert_eq!(detect_book_format_from_bytes(b"%PDF-1.4\n..."), Some("pdf"));
    let mut fake_epub = b"PK\x03\x04\x14\x00\x00\x00mimetypeapplication/epub+zip".to_vec();
    fake_epub.extend_from_slice(b"extra");
    assert_eq!(detect_book_format_from_bytes(&fake_epub), Some("epub"));
    assert_eq!(detect_book_format_from_bytes(b"random text"), None);
}

#[test]
fn docx_odt_and_rtf_convert_to_html_book_and_dedupe() -> Result<()> {
    use std::io::Write;
    let temp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(&temp.path().join("library"));

    // Synthetic DOCX
    let mut docx_buf = std::io::Cursor::new(Vec::new());
    {
        let mut z = zip::ZipWriter::new(&mut docx_buf);
        let opts = zip::write::SimpleFileOptions::default();
        z.start_file("word/document.xml", opts)?;
        z.write_all(br#"<w:document><w:body><w:p><w:r><w:t>Hello DOCX World</w:t></w:r></w:p></w:body></w:document>"#)?;
        z.finish()?;
    }
    let docx_bytes = docx_buf.into_inner();
    let docx_book = import_local(&state, &docx_bytes, "sample.docx", None)?;
    assert_eq!(docx_book.format, "html");
    let docx_html = std::fs::read_to_string(&docx_book.file_path)?;
    assert!(docx_html.contains("Hello DOCX World"));
    // Re-importing original bytes deduplicates cleanly via original SHA-256
    let docx_again = import_local(&state, &docx_bytes, "sample-copy.docx", None)?;
    assert_eq!(docx_again.id, docx_book.id);

    // Synthetic ODT
    let mut odt_buf = std::io::Cursor::new(Vec::new());
    {
        let mut z = zip::ZipWriter::new(&mut odt_buf);
        let opts = zip::write::SimpleFileOptions::default();
        z.start_file("content.xml", opts)?;
        z.write_all(br#"<office:document-content><office:body><text:h>ODT Chapter</text:h><text:p>ODT Body Text</text:p></office:body></office:document-content>"#)?;
        z.finish()?;
    }
    let odt_book = import_local(&state, &odt_buf.into_inner(), "notes.odt", None)?;
    assert_eq!(odt_book.format, "html");
    let odt_html = std::fs::read_to_string(&odt_book.file_path)?;
    assert!(odt_html.contains("ODT Chapter"));
    assert!(odt_html.contains("ODT Body Text"));

    // Synthetic RTF
    let rtf_bytes = br#"{\rtf1\ansi{\fonttbl{\f0 Helvetica;}}Hello RTF Reader\par Second line}"#;
    let rtf_book = import_local(&state, rtf_bytes, "memo.rtf", None)?;
    assert_eq!(rtf_book.format, "html");
    let rtf_html = std::fs::read_to_string(&rtf_book.file_path)?;
    assert!(rtf_html.contains("Hello RTF Reader"));
    Ok(())
}

#[test]
fn transient_wechat_cache_forces_copy_not_link() {
    assert!(is_transient_app_cache_path(Path::new(
        "/Users/joe/Library/Containers/com.tencent.xinWeChat/Data/Library/Application Support/com.tencent.xinWeChat/2.0/Message/MessageTemp/abc/File/Impro.pdf"
    )));
    assert!(!is_transient_app_cache_path(Path::new(
        "/Users/joe/Downloads/Impro - Keith Johnstone.pdf"
    )));
}

fn distinct_epub() -> Vec<u8> {
    // 使用可打开的样书，修改 ZIP 尾注，使内容摘要区别于自动入库的内置副本。
    let mut bytes = include_bytes!("../assets/starter-books/11.epub").to_vec();
    let pos = bytes.windows(4).rposition(|v| v == b"PK\x05\x06").unwrap() + 20;
    bytes.truncate(pos);
    let comment = b"sip drag";
    bytes.extend_from_slice(&(comment.len() as u16).to_le_bytes());
    bytes.extend_from_slice(comment);
    bytes
}

fn delivered(state: &SipState, book: &BookItem) -> Result<Vec<u8>> {
    let url = state.book_server.book_url(&book.id);
    state.rt.block_on(async {
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(10))
            .build()?;
        Ok(client
            .get(url)
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?
            .to_vec())
    })
}

fn drop_path(state: &SipState, path: &Path, link: bool) -> Result<BookItem> {
    let url = reqwest::Url::from_file_path(path).unwrap();
    let reply = import_book_from_path(state, url.as_str(), link)?;
    Ok(serde_json::from_value(reply["book"].clone())?)
}

#[test]
fn book_drop_all_extensions_and_special_characters() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(&temp.path().join("library"));
    let before = state.book_db.lock().list_books()?.len();
    let folder = temp.path().join("中文 + #100%20 O'Brien");
    std::fs::create_dir_all(&folder)?;
    for ext in [
        "EPUB", "PDF", "mobi", "azw", "azw3", "fb2", "fbz", "cbz", "md", "markdown", "txt", "html",
        "htm",
    ] {
        let name = format!("关于 #4 + 20%20 {ext}.{ext}");
        let sample = match ext {
            "EPUB" => distinct_epub(),
            "PDF" => b"%PDF-1.7\n%%EOF\n".to_vec(),
            _ => format!("测试文件 {ext}\n").into_bytes(),
        };
        let path = folder.join(&name);
        std::fs::write(&path, &sample)?;
        let item = drop_path(&state, &path, true)?;
        assert_eq!(item.format, supported_book_format(ext).unwrap());
        assert!(!item.linked_only);
        assert_ne!(Path::new(&item.file_path), path);
        let raw = import_book_from_path(&state, path.to_str().unwrap(), false)?;
        assert_eq!(raw["book"]["id"], item.id);
        std::fs::remove_file(path)?;
        assert_eq!(delivered(&state, &item)?, sample);
    }
    assert_eq!(state.book_db.lock().list_books()?.len(), before + 13);
    Ok(())
}

#[test]
fn book_drop_restores_existing_progress_and_bookmarks() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(&temp.path().join("library"));
    let file = temp.path().join("原件 #1.tmp");
    let pdf = b"%PDF-1.5\n%first\n%%EOF";
    std::fs::write(&file, pdf)?;
    let first = drop_path(&state, &file, true)?;
    assert!(!first.linked_only);
    assert_eq!(first.format, "pdf");
    assert!(first.file_name.ends_with(".pdf"));
    {
        let db = state.book_db.lock();
        db.update_book_progress(&first.id, "chapter-3", 0.6, 6, 10, "第三章", 90)?;
        db.add_bookmark(&crate::book_db::BookBookmark {
            id: "saved".into(),
            book_id: first.id.clone(),
            label: "保留书签".into(),
            cfi: "chapter-3".into(),
            page: 6,
            fraction: 0.6,
            chapter: "第三章".into(),
            created_at: 1,
        })?;
    }
    std::fs::remove_file(&first.file_path)?;
    let moved = temp.path().join("原件已移动.PDF");
    std::fs::rename(&file, &moved)?;
    let restored = drop_path(&state, &moved, false)?;
    assert_eq!(restored.id, first.id);
    assert_eq!(restored.last_page, 6);
    assert_eq!(restored.last_cfi, "chapter-3");
    assert_eq!(
        state.book_db.lock().list_bookmarks(&first.id)?[0].label,
        "保留书签"
    );
    assert_eq!(delivered(&state, &restored)?, pdf);
    // 同名的另一份书不得覆盖刚修复的副本。
    std::fs::write(&moved, b"%PDF-1.5\n%another\n%%EOF")?;
    let other = drop_path(&state, &moved, false)?;
    assert_ne!(other.file_path, restored.file_path);
    assert_eq!(delivered(&state, &restored)?, pdf);
    Ok(())
}

#[test]
fn book_drop_unknown_extension_and_picker_share_detection() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(temp.path());
    let bytes = &distinct_epub();
    let imported = import_book_base64(
        &state,
        &json!({"fileName":"下载.part","base64":B64.encode(bytes)}),
    )?;
    assert_eq!(imported["book"]["format"], "epub");
    let path = temp.path().join("没有后缀");
    std::fs::write(&path, bytes)?;
    assert_eq!(drop_path(&state, &path, false)?.id, imported["book"]["id"]);
    let path = temp.path().join("音频.mp3");
    std::fs::write(&path, b"ID3")?;
    assert!(
        drop_path(&state, &path, false)
            .unwrap_err()
            .to_string()
            .contains("暂不支持")
    );
    assert!(
        drop_path(&state, temp.path(), false)
            .unwrap_err()
            .to_string()
            .contains("文件夹")
    );
    assert!(resolve_dropped_book_path("https://example.com/book.pdf").is_err());
    assert!(
        resolve_dropped_book_path("file:///tmp/%00bad.pdf").is_err()
            || import_book_from_path(&state, "file:///tmp/%00bad.pdf", false).is_err()
    );
    assert!(is_transient_app_cache_path(Path::new(
        r"C:\Users\Joe\AppData\Local\Temp\attachment.pdf"
    )));
    Ok(())
}

#[cfg(windows)]
#[test]
fn book_drop_windows_legacy_drive_and_unc_paths() -> Result<()> {
    for spelling in [
        r"/C:/笔记 #1%20.pdf",
        r"\C:\笔记 #1%20.pdf",
        r"file:///C:/%E7%AC%94%E8%AE%B0%20%231%2520.pdf",
    ] {
        assert_eq!(
            resolve_dropped_book_path(spelling)?,
            Path::new(r"C:\笔记 #1%20.pdf")
        );
    }
    assert_eq!(
        resolve_dropped_book_path("file://server/share/test%20book.epub")?,
        Path::new(r"\\server\share\test book.epub")
    );
    let temp = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(&temp.path().join("library"));
    let path = temp.path().join("磁盘 #1%20.pdf");
    let data = b"%PDF-1.7\n%%EOF\n";
    std::fs::write(&path, data)?;
    let raw = format!("/{}", path.display().to_string().replace('\\', "/"));
    let result = import_book_from_path(&state, &raw, false)?;
    let book = drop_path(&state, &path, false)?;
    assert_eq!(book.id, result["book"]["id"]);
    assert_eq!(delivered(&state, &book)?, data);
    Ok(())
}

#[test]
fn book_drop_includes_current_reader_assets() -> Result<()> {
    let css = include_str!("../assets/book-engine/book-engine.css");
    assert_eq!(
        css,
        include_str!("../../../book-engine/src/book-engine.css"),
        "书架必须使用当前阅读器样式"
    );
    let packed = include_bytes!("../assets/book-engine/book-engine.js.gz");
    let script = include_bytes!("../assets/book-engine/book-engine.js");
    let mut decoded = Vec::new();
    flate2::read::GzDecoder::new(&packed[..]).read_to_end(&mut decoded)?;
    assert_eq!(
        sha256_bytes(&decoded),
        sha256_bytes(script),
        "阅读脚本已变动，请同步 .js.gz"
    );

    let manifest = crate::diagnostics::verify_embedded_asset_manifest().unwrap();
    for (path, bytes) in [
        ("book-engine/book-engine.css", css.as_bytes()),
        ("book-engine/book-engine.js.gz", &packed[..]),
    ] {
        let entry = manifest
            .assets
            .iter()
            .find(|item| item.path == path)
            .expect("随包资产清单缺少阅读器资源");
        assert_eq!(entry.bytes, bytes.len() as u64, "{path}");
        assert_eq!(entry.sha256, sha256_bytes(bytes), "{path}");
    }
    Ok(())
}

#[cfg(windows)]
#[test]
#[ignore = "Windows 打包任务使用真实 WebView2 验证离线书页布局"]
fn windows_desktop_book_page_edges_are_reachable() -> Result<()> {
    use crate::windows_webview::{Config, on_sta};
    use std::time::{Duration, Instant};

    let dir = tempfile::tempdir()?;
    let html = format!(
        "<!doctype html><meta charset=utf-8><style>{}</style><div id=pages></div>",
        include_str!("../assets/book-engine/book-engine.css")
    );
    std::fs::write(dir.path().join("reader.html"), html)?;
    let end = Instant::now() + Duration::from_secs(30);
    let mut config = Config::isolated(1050, 750);
    config.allow_script = true;
    let report = on_sta(config, end, |page| {
        page.load_local(dir.path(), "reader.html", end)?;
        page.eval(r##"(() => {
          const host = document.getElementById("pages");
          host.style.width = "960px";
          host.style.height = "700px";
          const layouts = [
            [920, 1302, true, 1], [340, 240, true, 1], [1450, 1900, true, 1],
            [660, 930, true, 2], [1260, 1600, false, 2], [390, 560, false, 3],
            [940, 1310, true, 1], [905, 684, true, 1], [461, 700, true, 2],
            [915, 690, false, 3], [380, 690, true, 1], [930, 1302, false, 3],
            [912, 1290, true, 1], [440, 620, true, 2],
          ];
          const errors = [];
          const gutter = document.createElement("style");
          document.head.append(gutter);
          let total = 0;
          for (const bar of [null, 0, 12, 15, 17, 20, 24, 32]) {
            gutter.textContent = bar == null ? "" :
              "#pages::-webkit-scrollbar { width:" + bar + "px;height:" + bar + "px; }";
            for (const [w, h, paged, n] of layouts) {
              host.replaceChildren();
              host.className = "sip-pdf-host" + (paged ? " sip-pdf-paginated" : "");
              if (paged) host.scrollTo(0, 0);
              const leaf = '<div class="sip-pdf-page-shell" style="width:' + w + 'px;height:' + h + 'px"></div>';
              host.innerHTML = paged ? '<div class="sip-pdf-spread">' + leaf.repeat(n) + '</div>' : leaf.repeat(n);
              if (!paged) host.scrollTo(0, 0);
              const pages = host.querySelectorAll(".sip-pdf-page-shell");
              const first = pages[0].getBoundingClientRect();
              const width = host.clientWidth, height = host.clientHeight;
              const row = paged ? host.firstElementChild.getBoundingClientRect().width : first.width;
              const centered = row > width ||
                (host.scrollWidth === width && Math.abs(first.left * 2 + row - width) <= 1);
              const vertical = !paged || h > height ||
                (host.scrollHeight === height && Math.abs(first.top * 2 + h - height) <= 1);
              host.scrollTo(10000, 10000);
              const last = pages[n - 1].getBoundingClientRect();
              const edges = [first.left, first.top, width - last.right, height - last.bottom];
              if (!centered || !vertical || first.width !== w || first.height !== h ||
                  first.left < 0 || first.top < 0 || last.right > width + 1 || last.bottom > height + 1) {
                errors.push({bar, w, h, paged, n, width, height, edges, centered, vertical});
              }
              total++;
            }
          }
          return {total, errors};
        })()"##, end)
    })?;
    assert_eq!(report, json!({"total": 112, "errors": []}));
    Ok(())
}

#[cfg(windows)]
#[test]
#[ignore = "Windows 打包任务在真实 WebView2 中打开随包文本阅读器"]
fn windows_desktop_book_text_chapters_render() -> Result<()> {
    use crate::windows_webview::{Config, on_sta, pump_until};
    use std::time::{Duration, Instant};

    let dir = tempfile::tempdir()?;
    let engine = dir.path().join("engine");
    std::fs::create_dir(&engine)?;
    std::fs::write(
        engine.join("index.html"),
        include_bytes!("../assets/book-engine/index.html"),
    )?;
    std::fs::write(
        engine.join("book-engine.css"),
        include_bytes!("../assets/book-engine/book-engine.css"),
    )?;
    let packed = include_bytes!("../assets/book-engine/book-engine.js.gz");
    std::io::copy(
        &mut flate2::read::GzDecoder::new(&packed[..]),
        &mut std::fs::File::create(engine.join("book-engine.js"))?,
    )?;

    let end = Instant::now() + Duration::from_secs(45);
    let mut config = Config::isolated(960, 700);
    config.allow_script = true;
    config.paint = true;
    let report = on_sta(config, end, |page| {
        page.load_local(dir.path(), "engine/index.html", end)?;
        // ExecuteScript 不等待 Promise。让阅读器逐本换书，在 STA 继续分发事件。
        page.eval(r##"
          window.readResult = null;
          (async () => {
            const reader = window.__sipBookController;
            const samples = [];
            for (const ext of ["txt", "md", "markdown", "html", "htm"]) {
              const marker = "书架正文 & Sip " + ext;
              const source = ext === "txt" ? "第一章 读书\n\n" + marker
                : ext.startsWith("ht") ? "<h1>读书</h1><p>" + marker + "</p>"
                : "# 读书\n\n" + marker;
              const url = URL.createObjectURL(new Blob([source]));
              try {
                await reader.openBook({url, fileName: "样书 # 100%." + ext, bookId: ext});
                const doc = reader.foliateView?.renderer?.getContents()?.[0]?.doc;
                if (!doc?.body?.innerText.includes(marker) || doc.querySelector("parsererror"))
                  throw new Error(ext + " 正文未显示 " + document.querySelector("#sip-error").textContent);
                samples.push(ext);
              } finally {
                URL.revokeObjectURL(url);
              }
            }
            return samples;
          })().then(result => window.readResult = result, e => window.readResult = String(e));
          true
        "##, end)?;
        loop {
            let result = page.eval("window.readResult", end)?;
            if !result.is_null() {
                return Ok(result);
            }
            ensure!(Instant::now() < end, "等待书籍正文超时");
            pump_until(Instant::now() + Duration::from_millis(40))?;
        }
    })?;
    assert_eq!(report, json!(["txt", "md", "markdown", "html", "htm"]));
    Ok(())
}
