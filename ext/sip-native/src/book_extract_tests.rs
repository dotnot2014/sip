//! [INPUT]: 合成 EPUB、CBZ、PDF、空白图和独立书架。
//! [OUTPUT]: 验证元数据、封面提取、空白判断和旧图修复。
//! [POS]: 只从 book_extract 的测试入口加载。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::covers::is_blank_white_cover_file;
use super::*;
use crate::book_db::BookItem;
use flate2::Compression;
use flate2::write::DeflateEncoder;
use std::io::Write;
use std::path::Path;

/// Builds a minimal valid ZIP archive in memory (supports Stored and Deflate entries).
fn build_test_zip(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central_dir = Vec::new();

    for &(name, content, deflate) in entries {
        let local_offset = out.len() as u32;
        let (method, payload): (u16, Vec<u8>) = if deflate {
            let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
            enc.write_all(content).unwrap();
            (8, enc.finish().unwrap())
        } else {
            (0, content.to_vec())
        };

        let name_bytes = name.as_bytes();
        let comp_len = payload.len() as u32;
        let uncomp_len = content.len() as u32;

        // Local file header
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&comp_len.to_le_bytes());
        out.extend_from_slice(&uncomp_len.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(&payload);

        // Central directory entry
        central_dir.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central_dir.extend_from_slice(&20u16.to_le_bytes());
        central_dir.extend_from_slice(&20u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&method.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u32.to_le_bytes());
        central_dir.extend_from_slice(&comp_len.to_le_bytes());
        central_dir.extend_from_slice(&uncomp_len.to_le_bytes());
        central_dir.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u32.to_le_bytes());
        central_dir.extend_from_slice(&local_offset.to_le_bytes());
        central_dir.extend_from_slice(name_bytes);
    }

    let cd_offset = out.len() as u32;
    let cd_size = central_dir.len() as u32;
    out.extend_from_slice(&central_dir);

    // EOCD
    let count = entries.len() as u16;
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn fake_jpeg() -> Vec<u8> {
    let mut b = vec![0xFF, 0xD8, 0xFF, 0xE0];
    b.extend_from_slice(&vec![0x11; 200]);
    b
}

#[test]
fn extracts_epub2_meta_and_deflated_cover() {
    let container = br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"#;
    let opf = r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>认知觉醒</dc:title>
    <dc:creator>周岭</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:publisher>人民邮电出版社</dc:publisher>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="cover-img" href="Images/cover%20art.jpg" media-type="image/jpeg"/>
  </manifest>
</package>"#
        .as_bytes();
    let jpg = fake_jpeg();
    let epub = build_test_zip(&[
        ("META-INF/container.xml", container, true),
        ("OEBPS/content.opf", opf, true),
        ("OEBPS/Images/cover art.jpg", &jpg, true),
    ]);

    let meta = extract_embedded_book_meta(&epub, "epub");
    assert_eq!(meta.title.as_deref(), Some("认知觉醒"));
    assert_eq!(meta.author.as_deref(), Some("周岭"));
    assert_eq!(meta.language.as_deref(), Some("zh-CN"));
    assert_eq!(meta.publisher.as_deref(), Some("人民邮电出版社"));
    assert_eq!(meta.cover_ext, Some("jpg"));
    assert_eq!(meta.cover_bytes.as_deref(), Some(jpg.as_slice()));
}

#[test]
fn extracts_epub3_cover_image_via_properties() {
    let container = br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#;
    let opf = br#"<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Deep Work</dc:title>
    <dc:creator>Cal Newport</dc:creator>
  </metadata>
  <manifest>
    <item id="c1" href="assets/hero.png" media-type="image/png" properties="cover-image"/>
  </manifest>
</package>"#;
    let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png.extend_from_slice(&vec![0x22; 200]);
    let epub = build_test_zip(&[
        ("META-INF/container.xml", container, false),
        ("content.opf", opf, true),
        ("assets/hero.png", &png, false),
    ]);

    let meta = extract_embedded_book_meta(&epub, "epub");
    assert_eq!(meta.title.as_deref(), Some("Deep Work"));
    assert_eq!(meta.author.as_deref(), Some("Cal Newport"));
    assert_eq!(meta.cover_ext, Some("png"));
    assert_eq!(meta.cover_bytes.as_deref(), Some(png.as_slice()));
}

#[test]
fn extracts_cover_via_guide_xhtml_svg_image() {
    let container = br#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#;
    let opf = r#"<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>知行合一</dc:title>
    <dc:creator>度阴山</dc:creator>
  </metadata>
  <manifest>
    <item id="covpage" href="Text/titlepage.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <guide>
    <reference type="cover" href="Text/titlepage.xhtml"/>
  </guide>
</package>"#
        .as_bytes();
    let xhtml = br#"<html xmlns="http://www.w3.org/1999/xhtml"><body><svg xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="../Images/front.jpg"/></svg></body></html>"#;
    let jpg = fake_jpeg();
    let epub = build_test_zip(&[
        ("META-INF/container.xml", container, true),
        ("OPS/book.opf", opf, true),
        ("OPS/Text/titlepage.xhtml", xhtml, true),
        ("OPS/Images/front.jpg", &jpg, false),
    ]);

    let meta = extract_embedded_book_meta(&epub, "epub");
    assert_eq!(meta.cover_ext, Some("jpg"));
    assert_eq!(meta.cover_bytes.as_deref(), Some(jpg.as_slice()));
}

fn encode_rgb_jpeg(w: u32, h: u32, fill: impl Fn(u32, u32) -> [u8; 3]) -> Vec<u8> {
    let mut img = image::RgbImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            img.put_pixel(x, y, image::Rgb(fill(x, y)));
        }
    }
    let mut out = Vec::new();
    image::DynamicImage::ImageRgb8(img)
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Jpeg)
        .unwrap();
    out
}

fn encode_rgb_png(w: u32, h: u32, fill: impl Fn(u32, u32) -> [u8; 3]) -> Vec<u8> {
    let mut img = image::RgbImage::new(w, h);
    for y in 0..h {
        for x in 0..w {
            img.put_pixel(x, y, image::Rgb(fill(x, y)));
        }
    }
    let mut out = Vec::new();
    image::DynamicImage::ImageRgb8(img)
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
        .unwrap();
    out
}

fn build_dark_rect_pdf() -> Vec<u8> {
    let content = b"0.1 0.1 0.1 rg 10 10 180 280 re f\n";
    let objects: Vec<Vec<u8>> = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Contents 4 0 R >>".to_vec(),
        format!(
            "<< /Length {} >>\nstream\n{}endstream",
            content.len(),
            std::str::from_utf8(content).unwrap()
        )
        .into_bytes(),
    ];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![0usize];
    for (idx, obj) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n", idx + 1).as_bytes());
        pdf.extend_from_slice(obj);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref_pos = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes());
    for off in &offsets[1..] {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

#[test]
fn blank_white_image_detection_handles_white_sparse_dark_and_invalid() {
    let white_jpg = encode_rgb_jpeg(100, 100, |_, _| [255, 255, 255]);
    let white_png = encode_rgb_png(100, 100, |_, _| [255, 255, 255]);
    assert!(is_blank_white_image_bytes(&white_jpg));
    assert!(is_blank_white_image_bytes(&white_png));

    // 0.2% dark pixels (20 / 10_000) simulates a sparse text-only title page — must NOT be flagged blank.
    let sparse_png = encode_rgb_png(100, 100, |x, y| {
        if y == 50 && x < 20 {
            [20, 20, 20]
        } else {
            [255, 255, 255]
        }
    });
    assert!(!is_blank_white_image_bytes(&sparse_png));

    let dark_jpg = encode_rgb_jpeg(100, 100, |_, _| [15, 20, 25]);
    assert!(!is_blank_white_image_bytes(&dark_jpg));

    // Non-decodable synthetic fixtures must return false.
    assert!(!is_blank_white_image_bytes(&fake_jpeg()));
}

#[test]
fn save_book_cover_rejects_blank_white_and_accepts_non_blank() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_state::make_test_state(&dir.path().join("library"));
    let now = chrono::Utc::now().timestamp_millis();
    let book_id = format!("book:{now}:covtest1");
    let pdf_path = dir.path().join("covtest.pdf");
    std::fs::write(&pdf_path, build_dark_rect_pdf()).unwrap();
    let book = BookItem {
        id: book_id.clone(),
        file_path: pdf_path.to_string_lossy().to_string(),
        file_name: "covtest.pdf".to_string(),
        format: "pdf".to_string(),
        file_size: 100,
        file_hash: "covtest1hash".to_string(),
        title: "Cover Test".to_string(),
        author: String::new(),
        language: String::new(),
        cover_path: None,
        status: "unread".to_string(),
        progress_fraction: 0.0,
        last_cfi: String::new(),
        last_page: 1,
        total_pages: 1,
        current_chapter: String::new(),
        reading_seconds: 0,
        is_starter: false,
        starter_id: None,
        linked_only: false,
        source_tag: "local".to_string(),
        added_at: now,
        last_read_at: 0,
        highlight_count: 0,
        description: String::new(),
        tags: String::new(),
        publisher: String::new(),
        isbn: String::new(),
        rating: 0.0,
        audio_path: String::new(),
        sync_status: "local".to_string(),
        remote_path: String::new(),
        meta_updated_at: now,
        serial_meta: None,
    };
    state.book_db.lock().upsert_book(&book).unwrap();

    use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
    let white_jpg = encode_rgb_jpeg(80, 100, |_, _| [255, 255, 255]);
    let white_url = format!("data:image/jpeg;base64,{}", B64.encode(&white_jpg));
    let rejected = crate::book_tools::save_book_cover_data_url(&state, &book_id, &white_url).unwrap();
    assert_eq!(rejected["ok"], false);
    assert_eq!(rejected["reason"], "blank_cover");

    let dark_jpg = encode_rgb_jpeg(80, 100, |_, _| [30, 30, 30]);
    let dark_url = format!("data:image/jpeg;base64,{}", B64.encode(&dark_jpg));
    let accepted = crate::book_tools::save_book_cover_data_url(&state, &book_id, &dark_url).unwrap();
    assert_eq!(accepted["ok"], true);
}

#[test]
fn backfill_heals_stale_blank_white_pdf_cover() {
    let dir = tempfile::tempdir().unwrap();
    let state = crate::test_state::make_test_state(&dir.path().join("library"));
    let now = chrono::Utc::now().timestamp_millis();
    let book_id = format!("book:{now}:pdfheal1");
    let pdf_path = dir.path().join("dark.pdf");
    std::fs::write(&pdf_path, build_dark_rect_pdf()).unwrap();

    let covers_dir = state.book_db.lock().covers_dir();
    std::fs::create_dir_all(&covers_dir).unwrap();
    let stale_cover = covers_dir.join(format!("{}.jpg", book_id.replace(':', "_")));
    let white_jpg = encode_rgb_jpeg(120, 180, |_, _| [255, 255, 255]);
    std::fs::write(&stale_cover, &white_jpg).unwrap();
    assert!(is_blank_white_cover_file(&stale_cover));

    let book = BookItem {
        id: book_id.clone(),
        file_path: pdf_path.to_string_lossy().to_string(),
        file_name: "dark.pdf".to_string(),
        format: "pdf".to_string(),
        file_size: std::fs::metadata(&pdf_path).unwrap().len() as i64,
        file_hash: "pdfheal1hash".to_string(),
        title: "Dark PDF".to_string(),
        author: String::new(),
        language: String::new(),
        cover_path: Some(stale_cover.to_string_lossy().to_string()),
        status: "reading".to_string(),
        progress_fraction: 0.0,
        last_cfi: String::new(),
        last_page: 1,
        total_pages: 1,
        current_chapter: String::new(),
        reading_seconds: 0,
        is_starter: false,
        starter_id: None,
        linked_only: false,
        source_tag: "local".to_string(),
        added_at: now,
        last_read_at: now,
        highlight_count: 0,
        description: String::new(),
        tags: String::new(),
        publisher: String::new(),
        isbn: String::new(),
        rating: 0.0,
        audio_path: String::new(),
        sync_status: "local".to_string(),
        remote_path: String::new(),
        meta_updated_at: now,
        serial_meta: None,
    };
    state.book_db.lock().upsert_book(&book).unwrap();

    let mut books = vec![book];
    let healed = backfill_missing_covers(&state, &mut books);
    assert_eq!(healed, 1);

    #[cfg(target_os = "macos")]
    {
        let cp = books[0].cover_path.as_deref().expect("macOS should render cover");
        assert!(!is_blank_white_cover_file(Path::new(cp)));
    }
    #[cfg(not(target_os = "macos"))]
    {
        assert!(books[0].cover_path.is_none());
        assert!(!stale_cover.exists());
    }
}

#[test]
fn backfill_only_removes_a_books_own_cached_copy() {
    let dir = tempfile::tempdir().unwrap();
    let covers = dir.path().join("covers");
    std::fs::create_dir_all(&covers).unwrap();
    let user_file = dir.path().join("book_test.jpg");
    let other = covers.join("other.jpg");
    let own = covers.join("book_test.png");
    for path in [&user_file, &other, &own] {
        std::fs::write(path, b"test").unwrap();
        covers::remove_stale_cover(&covers, "book:test", path.to_str().unwrap());
    }
    assert!(user_file.exists() && other.exists() && !own.exists());
}
