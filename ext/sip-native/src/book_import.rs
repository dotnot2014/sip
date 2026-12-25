//! [INPUT]: 桌面拖放、选择器、下载与同步传入路径或书籍字节。
//! [OUTPUT]: macOS 读取 PDF 首页作为缺失的封面。识别格式，按内容去重，复制或链接原件。缺失副本沿用原书记录。
//! [POS]: book_tools 和 book_discovery 共用。文件名与传输地址分开解析。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::book_db::{BookItem, sha256_bytes, supported_book_format};
use crate::desktop_files::{local_path, safe_stem, save_named};
use crate::state::SipState;
use anyhow::{Result, anyhow, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};

pub fn import_book_base64(state: &SipState, payload: &Value) -> Result<Value> {
    let file_name = payload
        .get("fileName")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少文件名"))?;
    let data_b64 = payload
        .get("base64")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少文件数据"))?;
    let bytes = B64
        .decode(data_b64)
        .map_err(|e| anyhow!("文件数据解码失败：{e}"))?;
    let book = import_local(state, &bytes, file_name, None)?;
    Ok(json!({ "book": book }))
}

#[cfg(target_os = "macos")]
fn resolve_macos_file_reference_url(file_url: &str) -> Option<String> {
    let script = r#"ObjC.import('Foundation');
function run(argv) {
  var u = $.NSURL.URLWithString(argv[0]);
  if (!u || !u.filePathURL) return '';
  var p = u.filePathURL.path;
  return p ? ObjC.unwrap(p) : '';
}"#;
    let output = crate::desktop_process::command("osascript")
        .args(["-l", "JavaScript", "-e", script, "--", file_url])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let resolved = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if resolved.is_empty() {
        None
    } else {
        Some(resolved)
    }
}

fn detect_book_format_from_bytes(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 5 && bytes.starts_with(b"%PDF-") {
        return Some("pdf");
    }
    if bytes.len() >= 68 && &bytes[60..68] == b"BOOKMOBI" {
        return Some("mobi");
    }
    // 只检查 ZIP 头部，未知格式无需读完整个文件。
    if bytes.len() >= 4 && bytes.starts_with(b"PK\x03\x04") {
        let head_len = bytes.len().min(4096);
        let head = &bytes[..head_len];
        if head.windows(20).any(|w| w == b"application/epub+zip")
            || head.windows(22).any(|w| w == b"META-INF/container.xml")
        {
            return Some("epub");
        }
    }
    None
}

fn resolve_dropped_book_path(raw: &str) -> Result<PathBuf> {
    let raw = raw.trim();
    let raw = ['"', '\'']
        .iter()
        .find_map(|quote| raw.strip_prefix(*quote)?.strip_suffix(*quote))
        .unwrap_or(raw);
    ensure!(!raw.is_empty(), "拖入的文件路径为空");
    if let Some((scheme, _)) = raw.split_once("://") {
        ensure!(
            scheme.eq_ignore_ascii_case("file") || scheme.contains(['/', '\\']),
            "请先将链接中的文件保存到本机，再拖入书架"
        );
    }
    let path = local_path(raw)?;
    #[cfg(target_os = "macos")]
    if path.starts_with("/.file")
        && path
            .file_name()
            .is_some_and(|v| v.to_string_lossy().starts_with("id="))
    {
        let url = reqwest::Url::from_file_path(&path).map_err(|_| anyhow!("无效的本机文件引用"))?;
        let resolved = resolve_macos_file_reference_url(url.as_str())
            .ok_or_else(|| anyhow!("系统文件引用已过期，请先保存到下载目录后再拖入"))?;
        return Ok(PathBuf::from(resolved));
    }
    Ok(path)
}

fn is_transient_app_cache_path(p: &Path) -> bool {
    if p.starts_with(std::env::temp_dir())
        || p.starts_with("/tmp")
        || p.starts_with("/private/tmp")
        || p.starts_with("/var/folders")
        || p.starts_with("/private/var/folders")
    {
        return true;
    }
    let lower = p.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    lower.contains("com.tencent.xinwechat")
        || lower.contains("/wechat/")
        || lower.contains("/appdata/local/temp/")
        || lower.contains("/xwechat_files/")
        || lower.contains("/wechat files/")
        || lower.contains("/inetcache/")
}

fn read_error(e: std::io::Error, file: &Path) -> anyhow::Error {
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    match e.kind() {
        std::io::ErrorKind::PermissionDenied => {
            anyhow!("没有权限读取“{name}”，请授权或先复制到下载目录")
        }
        std::io::ErrorKind::NotFound => {
            anyhow!("找不到“{name}”，请确认文件已下载到本机且未被移动，再拖入书架")
        }
        _ => anyhow!("读取“{name}”失败：{e}"),
    }
}

fn extension(file_name: &str) -> &str {
    Path::new(file_name)
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
}

fn local_format(name: &str, bytes: &[u8]) -> Result<&'static str> {
    let ext = extension(name);
    supported_book_format(ext)
        .or_else(|| detect_book_format_from_bytes(bytes))
        .ok_or_else(|| anyhow!("暂不支持“{name}”，请选择电子书或文稿"))
}

pub fn import_book_from_path(state: &SipState, path_str: &str, link_only: bool) -> Result<Value> {
    let src = resolve_dropped_book_path(path_str)?;
    let info = src.metadata().map_err(|e| read_error(e, &src))?;
    ensure!(
        !info.is_dir(),
        "请通过书架的“导入文件夹”选择目录，或直接拖入多个文件"
    );
    ensure!(info.is_file(), "请拖入本地书籍文件");
    let name = src
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| anyhow!("无法识别文件名"))?;
    let file = std::fs::File::open(&src).map_err(|e| read_error(e, &src))?;
    let mut reader = BufReader::with_capacity(4096, file);
    // 常见临时文件没有原扩展名。先读一页，避免把误拖的大视频读入内存。
    local_format(name, reader.fill_buf().map_err(|e| read_error(e, &src))?)?;
    let mut bytes = Vec::new();
    reader
        .read_to_end(&mut bytes)
        .map_err(|e| read_error(e, &src))?;
    let link = (link_only && !is_transient_app_cache_path(&src)).then_some(src.as_path());
    let book = import_local(state, &bytes, name, link)?;
    Ok(json!({ "book": book }))
}

struct Import<'a> {
    file_name: &'a str,
    title: &'a str,
    author: &'a str,
    source_tag: &'a str,
    cover_path: Option<String>,
    link: Option<&'a Path>,
}

fn import_local(
    state: &SipState,
    bytes: &[u8],
    file_name: &str,
    link: Option<&Path>,
) -> Result<BookItem> {
    let format = local_format(file_name, bytes)?;
    persist(
        state,
        bytes,
        format,
        Import {
            file_name,
            title: "",
            author: "",
            source_tag: if link.is_some() {
                "local-link"
            } else {
                "local"
            },
            cover_path: None,
            link,
        },
    )
}

pub fn import_downloaded_book(
    state: &SipState,
    bytes: &[u8],
    file_name: &str,
    title: &str,
    author: &str,
    source_tag: &str,
    cover_path: Option<String>,
) -> Result<BookItem> {
    let ext = extension(file_name);
    let format = supported_book_format(if ext.is_empty() { "epub" } else { ext })
        .ok_or_else(|| anyhow!("暂不支持该电子书格式：.{ext}"))?;
    persist(
        state,
        bytes,
        format,
        Import {
            file_name,
            title,
            author,
            source_tag,
            cover_path,
            link: None,
        },
    )
}

fn escape_html_text(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn extract_xml_paragraphs(xml: &str, para_tags: &[&str], text_tag: &str) -> Vec<(bool, String)> {
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(open_pos) = rest.find('<') {
        rest = &rest[open_pos + 1..];
        let Some(gt_pos) = rest.find('>') else { break };
        let header = &rest[..gt_pos];
        let tag_name = header.split_whitespace().next().unwrap_or("").trim_end_matches('/');
        rest = &rest[gt_pos + 1..];
        if header.ends_with('/') {
            continue;
        }
        let is_para = para_tags.contains(&tag_name);
        if !is_para {
            continue;
        }
        let close_marker = format!("</{tag_name}>");
        let Some(end_pos) = rest.find(&close_marker) else { break };
        let body = &rest[..end_pos];
        rest = &rest[end_pos + close_marker.len()..];
        let is_heading = tag_name.ends_with(":h") || body.contains("Heading") || body.contains("heading");
        let mut buf = String::new();
        let mut inner = body;
        let t_open = format!("<{text_tag}");
        let t_close = format!("</{text_tag}>");
        if text_tag.is_empty() {
            // Strip tags for ODT paragraphs directly
            let mut in_tag = false;
            for ch in body.chars() {
                match ch {
                    '<' => in_tag = true,
                    '>' => in_tag = false,
                    _ if !in_tag => buf.push(ch),
                    _ => {}
                }
            }
        } else {
            while let Some(p) = inner.find(&t_open) {
                inner = &inner[p + t_open.len()..];
                let Some(gt) = inner.find('>') else { break };
                let after = &inner[gt + 1..];
                if inner[..gt].ends_with('/') {
                    inner = after;
                    continue;
                }
                let Some(cl) = after.find(&t_close) else { break };
                buf.push_str(&after[..cl]);
                inner = &after[cl + t_close.len()..];
            }
        }
        let decoded = buf
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'");
        let trimmed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
        if !trimmed.is_empty() {
            out.push((is_heading, trimmed));
        }
    }
    out
}

fn wrap_converted_html(title: &str, blocks: &[(bool, String)]) -> String {
    let mut html = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{}</title></head><body>\n",
        escape_html_text(title)
    );
    for (is_h, text) in blocks {
        if *is_h {
            html.push_str(&format!("<h2>{}</h2>\n", escape_html_text(text)));
        } else {
            html.push_str(&format!("<p>{}</p>\n", escape_html_text(text)));
        }
    }
    html.push_str("</body></html>\n");
    html
}

fn convert_docx_to_html(bytes: &[u8], fallback_title: &str) -> Result<Vec<u8>> {
    let cursor = std::io::Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(cursor).map_err(|e| anyhow!("无法解析 DOCX 压缩包：{e}"))?;
    let mut xml = String::new();
    archive
        .by_name("word/document.xml")
        .map_err(|_| anyhow!("DOCX 缺少 word/document.xml 正文"))?
        .read_to_string(&mut xml)?;
    let blocks = extract_xml_paragraphs(&xml, &["w:p"], "w:t");
    ensure!(!blocks.is_empty(), "DOCX 文档内未提取到正文文字");
    Ok(wrap_converted_html(fallback_title, &blocks).into_bytes())
}

fn convert_odt_to_html(bytes: &[u8], fallback_title: &str) -> Result<Vec<u8>> {
    let cursor = std::io::Cursor::new(bytes);
    let mut archive = zip::ZipArchive::new(cursor).map_err(|e| anyhow!("无法解析 ODT 压缩包：{e}"))?;
    let mut xml = String::new();
    archive
        .by_name("content.xml")
        .map_err(|_| anyhow!("ODT 缺少 content.xml 正文"))?
        .read_to_string(&mut xml)?;
    let blocks = extract_xml_paragraphs(&xml, &["text:h", "text:p"], "");
    ensure!(!blocks.is_empty(), "ODT 文档内未提取到正文文字");
    Ok(wrap_converted_html(fallback_title, &blocks).into_bytes())
}

fn strip_rtf_fallback(raw: &str) -> String {
    let mut out = String::new();
    let mut chars = raw.chars().peekable();
    let mut depth = 0i32;
    let mut skip_depth: Option<i32> = None;
    while let Some(ch) = chars.next() {
        match ch {
            '{' => {
                depth += 1;
                if matches!(chars.peek(), Some('\\')) {
                    let look: String = chars.clone().take(12).collect();
                    if look.starts_with("\\fonttbl")
                        || look.starts_with("\\colortbl")
                        || look.starts_with("\\stylesheet")
                        || look.starts_with("\\info")
                    {
                        if skip_depth.is_none() {
                            skip_depth = Some(depth);
                        }
                    }
                }
            }
            '}' => {
                if skip_depth == Some(depth) {
                    skip_depth = None;
                }
                depth = (depth - 1).max(0);
            }
            '\\' if skip_depth.is_none() => {
                if let Some(&next) = chars.peek() {
                    if matches!(next, '\\' | '{' | '}') {
                        out.push(next);
                        chars.next();
                    } else if next == '\n' || next == '\r' {
                        out.push('\n');
                        chars.next();
                    } else {
                        let mut word = String::new();
                        while let Some(&c) = chars.peek() {
                            if c.is_ascii_alphabetic() {
                                word.push(c);
                                chars.next();
                            } else {
                                break;
                            }
                        }
                        while let Some(&c) = chars.peek() {
                            if c.is_ascii_digit() || c == '-' {
                                chars.next();
                            } else {
                                break;
                            }
                        }
                        if chars.peek() == Some(&' ') {
                            chars.next();
                        }
                        if word == "par" || word == "line" {
                            out.push('\n');
                        }
                    }
                }
            }
            _ if skip_depth.is_none() && ch != '\r' => out.push(ch),
            _ => {}
        }
    }
    out
}

fn convert_rtf_to_html(bytes: &[u8], fallback_title: &str) -> Result<Vec<u8>> {
    #[cfg(target_os = "macos")]
    {
        let tmp = std::env::temp_dir().join(format!(
            "sip-rtf-{}-{}.rtf",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        if std::fs::write(&tmp, bytes).is_ok() {
            let out = crate::desktop_process::command("textutil")
                .args(["-convert", "html", "-stdout"])
                .arg(&tmp)
                .output();
            let _ = std::fs::remove_file(&tmp);
            if let Ok(o) = out {
                if o.status.success() && !o.stdout.is_empty() {
                    return Ok(o.stdout);
                }
            }
        }
    }
    let text = String::from_utf8_lossy(bytes);
    let plain = strip_rtf_fallback(&text);
    let blocks: Vec<(bool, String)> = plain
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| (false, s.to_string()))
        .collect();
    ensure!(!blocks.is_empty(), "RTF 文档内未提取到正文文字");
    Ok(wrap_converted_html(fallback_title, &blocks).into_bytes())
}

fn persist(state: &SipState, bytes: &[u8], format: &str, source: Import<'_>) -> Result<BookItem> {
    ensure!(!bytes.is_empty(), "文件为空，请确认文件已完整下载");
    let Import {
        file_name,
        title,
        author,
        source_tag,
        cover_path,
        link,
    } = source;
    let hash = sha256_bytes(bytes);
    let db = state.book_db.lock();
    let existing = db.find_by_hash(&hash)?;
    if let Some(ref book) = existing {
        let old = Path::new(&book.file_path);
        if old.is_file() && !(book.linked_only && is_transient_app_cache_path(old)) {
            return Ok(book.clone());
        }
    }
    let raw_stem = Path::new(file_name)
        .file_stem()
        .and_then(|v| v.to_str())
        .unwrap_or("book");
    let converted_html = match format {
        "docx" => Some(convert_docx_to_html(bytes, raw_stem)?),
        "odt" => Some(convert_odt_to_html(bytes, raw_stem)?),
        "rtf" => Some(convert_rtf_to_html(bytes, raw_stem)?),
        _ => None,
    };
    let (effective_bytes, effective_format, effective_link): (&[u8], &str, Option<&Path>) =
        if let Some(ref html) = converted_html {
            (html.as_slice(), "html", None)
        } else {
            (bytes, format, link)
        };
    let target = if let Some(path) = effective_link {
        path.canonicalize()?
    } else {
        let stem = safe_stem(raw_stem, "book", 120);
        let ext = extension(file_name);
        let suffix = if converted_html.is_some() {
            "html"
        } else if supported_book_format(ext).is_some() {
            ext
        } else {
            effective_format
        };
        save_named(effective_bytes, &db.books_dir(), &stem, suffix)?
    };
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name);
    let file_name = if supported_book_format(extension(file_name)).is_some() {
        file_name.to_owned()
    } else {
        format!("{file_name}.{effective_format}")
    };
    if let Some(mut book) = existing {
        book.file_path = target.to_string_lossy().into_owned();
        book.file_name = file_name;
        book.file_size = effective_bytes.len() as i64;
        book.format = effective_format.to_string();
        book.linked_only = effective_link.is_some();
        if matches!(book.source_tag.as_str(), "local" | "local-link") {
            book.source_tag = source_tag.to_string();
        }
        if book.sync_status == "cloud_only" {
            book.sync_status = if book.remote_path.is_empty() {
                "local"
            } else {
                "synced"
            }
            .to_string();
        }
        if let Err(e) = db.restore_book_file(&book) {
            if !book.linked_only {
                let _ = std::fs::remove_file(&target);
            }
            return Err(e);
        }
        return Ok(book);
    }
    let embedded = crate::book_extract::extract_embedded_book_meta(effective_bytes, effective_format);

    let clean_title = if !title.trim().is_empty() {
        title.trim().to_string()
    } else if let Some(t) = embedded.title.filter(|s| !s.trim().is_empty()) {
        t
    } else {
        raw_stem.to_string()
    };

    let clean_author = if !author.trim().is_empty() {
        author.trim().to_string()
    } else {
        embedded.author.unwrap_or_default()
    };

    let now = chrono::Utc::now().timestamp_millis();
    let book_id = format!("book:{}:{}", now, &hash[..8]);
    let final_cover_path =
        cover_path
            .or_else(
                || match (embedded.cover_bytes.as_deref(), embedded.cover_ext) {
                    (Some(cb), Some(ext)) => {
                        crate::book_extract::save_extracted_cover(&db.covers_dir(), &book_id, cb, ext)
                    }
                    _ => None,
                },
            )
            .or_else(|| {
                if effective_format.eq_ignore_ascii_case("pdf") {
                    let dst = db
                        .covers_dir()
                        .join(format!("{}.jpg", book_id.replace(':', "_")));
                    if crate::book_extract::render_pdf_cover_to_file(&target, &dst) {
                        return Some(dst.to_string_lossy().to_string());
                    }
                }
                None
            });

    let book = BookItem {
        id: book_id,
        file_path: target.to_string_lossy().to_string(),
        file_name,
        format: effective_format.to_string(),
        file_size: effective_bytes.len() as i64,
        file_hash: hash,
        title: clean_title,
        author: clean_author,
        language: embedded.language.unwrap_or_default(),
        cover_path: final_cover_path,
        status: "unread".to_string(),
        progress_fraction: 0.0,
        last_cfi: String::new(),
        last_page: 1,
        total_pages: 0,
        current_chapter: String::new(),
        reading_seconds: 0,
        is_starter: false,
        starter_id: None,
        linked_only: effective_link.is_some(),
        source_tag: source_tag.to_string(),
        added_at: now,
        last_read_at: 0,
        highlight_count: 0,
        description: embedded.description.unwrap_or_default(),
        tags: String::new(),
        publisher: embedded.publisher.unwrap_or_default(),
        isbn: String::new(),
        rating: 0.0,
        audio_path: String::new(),
        sync_status: "local".to_string(),
        remote_path: String::new(),
        meta_updated_at: now,
        serial_meta: None,
    };

    if let Err(e) = db.upsert_book(&book) {
        if !book.linked_only {
            let _ = std::fs::remove_file(&target);
        }
        return Err(e);
    }
    Ok(book)
}

#[cfg(test)]
#[path = "book_import_tests.rs"]
mod tests;
