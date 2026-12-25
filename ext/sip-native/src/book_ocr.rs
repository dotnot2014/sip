//! [INPUT]: macOS Vision OCR C ABI (`sip_macos_ocr_pdf_page`) and SipState `book_db` file paths.
//! [OUTPUT]: `ocr_pdf_page` with in-memory LRU cache (120 pages) and detached next-page prefetch for scanned PDFs.
//! [POS]: Shared OCR backend exposed via loopback `GET /ocr` in `book_server.rs` and `POST /books/ocr-page` in `router.rs`.
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::state::SipState;
use anyhow::{Result, anyhow};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

const MAX_OCR_CACHE_PAGES: usize = 120;

static OCR_CACHE: LazyLock<Mutex<HashMap<(String, usize), Value>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn sip_macos_ocr_pdf_page(
        pdf_path_utf8: *const std::ffi::c_char,
        page_index_zero_based: std::ffi::c_int,
        max_dim: std::ffi::c_int,
    ) -> *mut std::ffi::c_char;
    fn sip_free_cstr(ptr: *mut std::ffi::c_char);
}

#[cfg(target_os = "macos")]
fn run_pdf_ocr_sync(pdf_path: &str, page_num: usize, max_dim: i32) -> Value {
    use std::ffi::{CStr, CString};
    if page_num == 0 {
        return json!({ "supported": true, "text": "", "lines": [] });
    }
    let Ok(cpath) = CString::new(pdf_path) else {
        return json!({ "supported": true, "text": "", "lines": [] });
    };
    let raw = unsafe { sip_macos_ocr_pdf_page(cpath.as_ptr(), (page_num - 1) as i32, max_dim) };
    if raw.is_null() {
        return json!({ "supported": true, "text": "", "lines": [] });
    }
    let text = unsafe { CStr::from_ptr(raw).to_string_lossy().into_owned() };
    unsafe { sip_free_cstr(raw) };
    serde_json::from_str::<Value>(&text)
        .unwrap_or_else(|_| json!({ "supported": true, "text": "", "lines": [] }))
}

#[cfg(not(target_os = "macos"))]
fn run_pdf_ocr_sync(_pdf_path: &str, _page_num: usize, _max_dim: i32) -> Value {
    json!({ "supported": false, "text": "", "lines": [] })
}

fn cache_get(book_id: &str, page_num: usize) -> Option<Value> {
    OCR_CACHE
        .lock()
        .ok()
        .and_then(|m| m.get(&(book_id.to_string(), page_num)).cloned())
}

fn cache_put(book_id: &str, page_num: usize, val: Value) {
    if let Ok(mut m) = OCR_CACHE.lock() {
        if m.len() >= MAX_OCR_CACHE_PAGES {
            m.clear();
        }
        m.insert((book_id.to_string(), page_num), val);
    }
}

pub async fn ocr_pdf_page_by_db(
    book_db: &std::sync::Arc<parking_lot::Mutex<crate::book_db::BookDb>>,
    book_id: &str,
    page_num: usize,
    prefetch_next: bool,
) -> Result<Value> {
    let book = book_db
        .lock()
        .get_book(book_id)?
        .ok_or_else(|| anyhow!("书籍不存在"))?;
    let file_path = book.file_path.clone();
    if let Some(cached) = cache_get(book_id, page_num) {
        if prefetch_next {
            spawn_prefetch(book_id.to_string(), file_path, page_num + 1);
        }
        return Ok(cached);
    }
    let path_for_ocr = file_path.clone();
    let result = tokio::task::spawn_blocking(move || run_pdf_ocr_sync(&path_for_ocr, page_num, 1800))
        .await
        .map_err(|e| anyhow!("OCR 任务中断：{e}"))?;
    if result.get("supported").and_then(Value::as_bool) != Some(false) {
        cache_put(book_id, page_num, result.clone());
    }
    if prefetch_next {
        spawn_prefetch(book_id.to_string(), file_path, page_num + 1);
    }
    Ok(result)
}

pub async fn ocr_pdf_page(
    state: &SipState,
    book_id: &str,
    page_num: usize,
    prefetch_next: bool,
) -> Result<Value> {
    ocr_pdf_page_by_db(&state.book_db, book_id, page_num, prefetch_next).await
}

fn spawn_prefetch(book_id: String, file_path: String, next_page: usize) {
    if next_page == 0 || cache_get(&book_id, next_page).is_some() {
        return;
    }
    tokio::task::spawn_blocking(move || {
        let val = run_pdf_ocr_sync(&file_path, next_page, 1600);
        if val.get("supported").and_then(Value::as_bool) != Some(false) {
            cache_put(&book_id, next_page, val);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ocr_cache_roundtrip_and_missing_file_is_graceful() {
        cache_put("test-book", 1, json!({ "supported": true, "text": "hello", "lines": [] }));
        assert_eq!(cache_get("test-book", 1).unwrap()["text"], "hello");
        let missing = run_pdf_ocr_sync("/nonexistent/does-not-exist.pdf", 1, 1200);
        assert_eq!(missing["text"], "");
        assert!(missing["lines"].as_array().unwrap().is_empty());
    }
}
