//! [INPUT]: book_extract 提取内嵌封面。macOS 通过 PDFKit 绘制第一页。
//! [OUTPUT]: 保存有效封面。分批补全书架封面和作者。
//! [POS]: 按书架目录核实旧图路径。渲染成功后替换封面。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::{MIN_COVER_BYTES, extract_embedded_book_meta};
use crate::book_db::BookItem;
use crate::state::SipState;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use std::collections::HashSet;
use std::path::Path;

const MAX_BLANK_CHECK_FILE_BYTES: u64 = 24 * 1024;
const MAX_BACKFILL_PER_CALL: usize = 60;
const MAX_PDF_BACKFILL_PER_CALL: usize = 8;
#[cfg(target_os = "macos")]
const PDF_COVER_MAX_DIM: i32 = 480;

static NO_COVER_CACHE: Lazy<Mutex<HashSet<String>>> = Lazy::new(|| Mutex::new(HashSet::new()));

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn sip_macos_render_pdf_cover(
        pdf_path_utf8: *const std::ffi::c_char,
        out_jpg_path_utf8: *const std::ffi::c_char,
        max_dim: std::ffi::c_int,
    ) -> std::ffi::c_int;
}

/// 解码成功且深色像素不足万分之五时判为空白。
pub fn is_blank_white_image_bytes(bytes: &[u8]) -> bool {
    let Ok(img) = image::load_from_memory(bytes) else {
        return false;
    };
    let rgb = img.to_rgb8();
    let total = (rgb.width() as u64).saturating_mul(rgb.height() as u64);
    if total == 0 {
        return true;
    }
    let mut non_white: u64 = 0;
    for px in rgb.pixels() {
        if px[0] < 245 || px[1] < 245 || px[2] < 245 {
            non_white += 1;
        }
    }
    non_white.saturating_mul(2000) < total
}

pub fn is_blank_white_cover_file(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() > MAX_BLANK_CHECK_FILE_BYTES {
        return false;
    }
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    is_blank_white_image_bytes(&bytes)
}

#[cfg(target_os = "macos")]
pub fn render_pdf_cover_to_file(pdf_path: &Path, dst_path: &Path) -> bool {
    use std::ffi::CString;
    if let Some(parent) = dst_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let tmp_path = dst_path.with_extension("tmp.jpg");
    let _ = std::fs::remove_file(&tmp_path);
    let (Some(pdf_str), Some(tmp_str)) = (pdf_path.to_str(), tmp_path.to_str()) else {
        return false;
    };
    let (Ok(c_pdf), Ok(c_tmp)) = (CString::new(pdf_str), CString::new(tmp_str)) else {
        return false;
    };
    let rc = unsafe { sip_macos_render_pdf_cover(c_pdf.as_ptr(), c_tmp.as_ptr(), PDF_COVER_MAX_DIM) };
    if rc != 1 {
        let _ = std::fs::remove_file(&tmp_path);
        return false;
    }
    let valid_size = std::fs::metadata(&tmp_path)
        .map(|m| m.is_file() && m.len() >= MIN_COVER_BYTES as u64)
        .unwrap_or(false);
    if !valid_size || is_blank_white_cover_file(&tmp_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return false;
    }
    if std::fs::rename(&tmp_path, dst_path).is_err() {
        let _ = std::fs::remove_file(&tmp_path);
        return false;
    }
    true
}

#[cfg(not(target_os = "macos"))]
pub fn render_pdf_cover_to_file(_pdf_path: &Path, _dst_path: &Path) -> bool {
    false
}

pub fn save_extracted_cover(covers_dir: &Path, book_id: &str, cover_bytes: &[u8], ext: &str) -> Option<String> {
    if cover_bytes.len() < MIN_COVER_BYTES || is_blank_white_image_bytes(cover_bytes) {
        return None;
    }
    let _ = std::fs::create_dir_all(covers_dir);
    let dst = covers_dir.join(format!("{}.{ext}", book_id.replace(':', "_")));
    std::fs::write(&dst, cover_bytes).ok()?;
    Some(dst.to_string_lossy().to_string())
}

/// 只移除当前书在封面目录内的旧副本。
pub(super) fn remove_stale_cover(covers_dir: &Path, book_id: &str, old: &str) {
    let old = Path::new(old);
    let stem = book_id.replace(':', "_");
    if old.parent() == Some(covers_dir) && old.file_stem().is_some_and(|name| name == stem.as_str()) {
        let _ = std::fs::remove_file(old);
    }
}

/// 分批补全缺失的书目与封面。超过本次预算的 PDF 留待下次读取。
pub fn backfill_missing_covers(state: &SipState, books: &mut [BookItem]) -> usize {
    let covers_dir = state.book_db.lock().covers_dir();
    let mut updated = 0usize;
    let mut pdf_attempts = 0usize;

    for book in books.iter_mut() {
        if updated >= MAX_BACKFILL_PER_CALL {
            break;
        }
        if book.sync_status == "cloud_only" {
            continue;
        }
        let fmt = book.format.to_ascii_lowercase();
        if fmt == "pdf" {
            if pdf_attempts >= MAX_PDF_BACKFILL_PER_CALL || book.id.contains(['/', '\\']) {
                continue;
            }
            let existing_file = book
                .cover_path
                .as_deref()
                .filter(|p| !p.trim().is_empty() && Path::new(p).is_file())
                .map(|p| p.to_string());
            let is_stale_blank = existing_file
                .as_deref()
                .is_some_and(|p| is_blank_white_cover_file(Path::new(p)));
            if existing_file.is_some() && !is_stale_blank {
                continue;
            }
            if NO_COVER_CACHE.lock().contains(&book.id) {
                continue;
            }
            let file_path = Path::new(&book.file_path);
            if !file_path.is_file() {
                continue;
            }
            let dst = covers_dir.join(format!("{}.jpg", book.id.replace(':', "_")));
            pdf_attempts += 1;
            if render_pdf_cover_to_file(file_path, &dst) {
                let cp_str = dst.to_string_lossy().to_string();
                if state
                    .book_db
                    .lock()
                    .update_book_meta(&book.id, None, None, None, None, Some(&cp_str))
                    .is_ok()
                {
                    if let Some(old) = existing_file.as_deref() {
                        if old != cp_str {
                            remove_stale_cover(&covers_dir, &book.id, old);
                        }
                    }
                    book.cover_path = Some(cp_str);
                    book.meta_updated_at = chrono::Utc::now().timestamp_millis();
                    updated += 1;
                }
            } else if is_stale_blank {
                if state.book_db.lock().clear_book_cover(&book.id).is_ok() {
                    if let Some(old) = existing_file.as_deref() {
                        remove_stale_cover(&covers_dir, &book.id, old);
                    }
                    book.cover_path = None;
                    book.meta_updated_at = chrono::Utc::now().timestamp_millis();
                    NO_COVER_CACHE.lock().insert(book.id.clone());
                    updated += 1;
                }
            } else {
                NO_COVER_CACHE.lock().insert(book.id.clone());
            }
            continue;
        }
        if fmt != "epub" && fmt != "cbz" {
            continue;
        }
        let has_valid_cover = book
            .cover_path
            .as_deref()
            .is_some_and(|p| !p.trim().is_empty() && Path::new(p).is_file());
        if has_valid_cover {
            continue;
        }
        if NO_COVER_CACHE.lock().contains(&book.id) {
            continue;
        }
        let file_path = Path::new(&book.file_path);
        if !file_path.is_file() {
            continue;
        }
        let Ok(bytes) = std::fs::read(file_path) else {
            continue;
        };

        let extracted = extract_embedded_book_meta(&bytes, &fmt);
        let saved_cover = match (extracted.cover_bytes.as_deref(), extracted.cover_ext) {
            (Some(cb), Some(ext)) => save_extracted_cover(&covers_dir, &book.id, cb, ext),
            _ => None,
        };

        let new_author = if book.author.trim().is_empty() {
            extracted.author.as_deref().filter(|s| !s.trim().is_empty())
        } else {
            None
        };
        let new_lang = if book.language.trim().is_empty() {
            extracted.language.as_deref().filter(|s| !s.trim().is_empty())
        } else {
            None
        };

        if saved_cover.is_none() && new_author.is_none() && new_lang.is_none() {
            NO_COVER_CACHE.lock().insert(book.id.clone());
            continue;
        }

        if state
            .book_db
            .lock()
            .update_book_meta(&book.id, None, new_author, new_lang, None, saved_cover.as_deref())
            .is_ok()
        {
            if let Some(cp) = saved_cover {
                book.cover_path = Some(cp);
            } else {
                NO_COVER_CACHE.lock().insert(book.id.clone());
            }
            if let Some(a) = new_author {
                book.author = a.to_string();
            }
            if let Some(l) = new_lang {
                book.language = l.to_string();
            }
            updated += 1;
        }
    }
    updated
}
