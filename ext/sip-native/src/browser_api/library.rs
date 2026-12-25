//! [INPUT]: 剪藏、笔记、媒体与本地检索。
//! [OUTPUT]: 批注和译文独立写入。旧译冲突返回 409。按编号打开剪藏或网页划线练习。转写启动失败返回错误。提供问答、文件导入与导出。
//! [POS]: 浏览器的书库操作。复用桌面端的内容入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::query_param;
use super::{Reply, SipState, StatusCode, json_reply};
use hyper::header;
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::Duration;

pub(super) async fn clip_open(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let id = serde_json::from_slice::<Value>(body_bytes)
        .ok()
        .and_then(|v| v.get("articleId")?.as_str().map(str::to_owned))
        .unwrap_or_default();
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || crate::web_clipper::open_saved_clip(&st, &id))
        .await
    {
        Ok(Ok(val)) => json_reply(StatusCode::OK, val),
        Ok(Err(e)) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({"ok":false,"error":e.to_string()}),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({"ok":false,"error":e.to_string()}),
        ),
    };
}

pub(super) async fn highlight_add(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || crate::knowledge::add_highlight(&st, &v)).await
    {
        Ok(Ok(val)) => json_reply(
            StatusCode::OK,
            json!({ "ok": true, "highlight": val["highlight"], "deduplicated": val["deduplicated"] == true }),
        ),
        Ok(Err(e)) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn ambient(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let title = v
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let text = v
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let limit = v
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(6)
        .clamp(1, 12) as usize;
    let query = if title.is_empty() {
        text.chars().take(1600).collect::<String>()
    } else {
        let excerpt: String = text.chars().take(1400).collect();
        format!("{title}\n{excerpt}")
    };
    let short_query: String = if !title.is_empty() {
        title.chars().take(120).collect()
    } else {
        text.chars().take(120).collect()
    };
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let connections = crate::ambient_brain::find_local_text_connections(&st, &query, limit)?;
        let hits = if connections.len() < 3 && !short_query.trim().is_empty() {
            crate::ambient_brain::hybrid_search_knowledge(&st, &short_query, None, limit)
                .ok()
                .and_then(|res| res.get("hits").and_then(Value::as_array).cloned())
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        Ok(json!({
            "ok": true,
            "connections": connections,
            "hits": hits,
        }))
    })
    .await
    {
        Ok(Ok(val)) => json_reply(StatusCode::OK, val),
        Ok(Err(e)) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn ai_summarize(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    return match crate::english_study::summarize_web_page(state, &v).await {
        Ok(mut val) => {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("ok".into(), json!(true));
            }
            json_reply(StatusCode::OK, val)
        }
        Err(e) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn ai_ask(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    return match crate::english_study::ask_web_page(state, &v).await {
        Ok(mut val) => {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("ok".into(), json!(true));
            }
            json_reply(StatusCode::OK, val)
        }
        Err(e) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn pdf_import_url(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let raw_url = v
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if !(raw_url.starts_with("http://") || raw_url.starts_with("https://")) {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "仅支持 http/https PDF 链接" }),
        );
    }
    let title_hint = v
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let resp = match crate::http_client::client()
        .get(&raw_url)
        .timeout(Duration::from_secs(30))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return json_reply(
                StatusCode::BAD_GATEWAY,
                json!({ "ok": false, "error": format!("下载 PDF 失败：{e}") }),
            );
        }
    };
    if !resp.status().is_success() {
        return json_reply(
            StatusCode::BAD_GATEWAY,
            json!({ "ok": false, "error": format!("下载 PDF 失败（HTTP {}）", resp.status().as_u16()) }),
        );
    }
    let is_pdf_ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| s.to_ascii_lowercase().contains("application/pdf"));
    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(e) => {
            return json_reply(
                StatusCode::BAD_GATEWAY,
                json!({ "ok": false, "error": format!("读取 PDF 失败：{e}") }),
            );
        }
    };
    if bytes.len() > 50 * 1024 * 1024 {
        return json_reply(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "ok": false, "error": "PDF 文件超过 50 MB 限制" }),
        );
    }
    if !is_pdf_ct && !bytes.starts_with(b"%PDF-") {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "目标链接不是有效的 PDF 文件" }),
        );
    }
    let fallback_name = raw_url
        .split('?')
        .next()
        .unwrap_or("")
        .rsplit('/')
        .next()
        .unwrap_or("web-paper.pdf")
        .trim();
    let base_stem = if !title_hint.is_empty() {
        title_hint.clone()
    } else if !fallback_name.is_empty() {
        fallback_name.trim_end_matches(".pdf").to_string()
    } else {
        "web-paper".to_string()
    };
    let sanitized: String = base_stem
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' || c == ' ' || (c as u32) >= 0x4e00 {
                c
            } else {
                '_'
            }
        })
        .take(80)
        .collect();
    let file_name = format!(
        "{}.pdf",
        sanitized.trim().trim_matches('_').replace(' ', "_")
    );
    let st = Arc::clone(state);
    let bytes_vec = bytes.to_vec();
    return match tokio::task::spawn_blocking(move || {
        crate::book_import::import_downloaded_book(
            &st,
            &bytes_vec,
            &file_name,
            &title_hint,
            "",
            "web-pdf",
            None,
        )
    })
    .await
    {
        Ok(Ok(book)) => json_reply(StatusCode::OK, json!({ "ok": true, "book": book })),
        Ok(Err(e)) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn highlights_by_url(state: &Arc<SipState>, target: &str) -> Reply {
    let url = query_param(target, "url").unwrap_or_default();
    if url.trim().is_empty() {
        return json_reply(StatusCode::OK, json!({ "ok": true, "highlights": [] }));
    }
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || {
        crate::knowledge::list_highlights_by_url(&st, &url)
    })
    .await
    {
        Ok(Ok(highlights)) => json_reply(
            StatusCode::OK,
            json!({ "ok": true, "highlights": highlights }),
        ),
        Ok(Err(e)) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn highlight_update(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let id = v
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    // 缺少批注不表示清空。仅接受显式的字符串，空串仍可删除批注。
    let Some(note) = v["note"].as_str().map(str::to_owned) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Missing note" }),
        );
    };
    if id.trim().is_empty() {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Missing id" }),
        );
    }
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || {
        crate::knowledge::update_highlight_note(&st, &id, &note)
    })
    .await
    {
        Ok(Ok(_)) => json_reply(StatusCode::OK, json!({ "ok": true })),
        Ok(Err(e)) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

fn highlight_missing() -> Reply {
    json_reply(
        StatusCode::NOT_FOUND,
        json!({"ok":false, "errorCode":"highlight_missing", "error":"找不到这条网页划线，请重新选中原句。"}),
    )
}

pub(super) async fn highlight_practice(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let payload = serde_json::from_slice::<Value>(body_bytes).unwrap_or_default();
    let Some(id) = payload["id"].as_str().filter(|s| !s.trim().is_empty()) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({"ok":false, "error":"请选择一条已保存的网页划线。"}),
        );
    };
    let st = Arc::clone(state);
    let target = id.to_owned();
    match tokio::task::spawn_blocking(move || {
        crate::web_clipper::open_highlight_practice(&st, &target)
    })
    .await
    {
        Ok(Ok(true)) => json_reply(StatusCode::OK, json!({"ok":true, "highlightId":id})),
        Ok(Ok(false)) => highlight_missing(),
        Ok(Err(e)) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({"ok":false, "error":e.to_string()}),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({"ok":false, "error":e.to_string()}),
        ),
    }
}

pub(super) async fn highlight_translation(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    use crate::browser_reading::{TranslationUpdate, update_translation};

    let payload = serde_json::from_slice::<Value>(body_bytes).unwrap_or_default();
    let (Some(id), Some(previous), Some(translation)) = (
        payload["id"].as_str().filter(|s| !s.trim().is_empty()),
        payload["previousQuoteZh"].as_str(),
        payload["quoteZh"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
    ) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({"ok":false, "error":"请提供划线编号、原译文和非空的新译文。"}),
        );
    };
    let st = Arc::clone(state);
    let (id, previous, translation) = (id.to_owned(), previous.to_owned(), translation.to_owned());
    match tokio::task::spawn_blocking(move || update_translation(&st, &id, &previous, &translation))
        .await
    {
        Ok(Ok(TranslationUpdate::Saved(item))) => {
            json_reply(StatusCode::OK, json!({"ok":true, "highlight":item}))
        }
        Ok(Ok(TranslationUpdate::Missing)) => highlight_missing(),
        Ok(Ok(TranslationUpdate::Changed)) => json_reply(
            StatusCode::CONFLICT,
            json!({"ok":false, "errorCode":"translation_changed", "error":"这条划线的译文已更改，请重新选中原句。"}),
        ),
        Ok(Err(e)) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({"ok":false, "error":e.to_string()}),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({"ok":false, "error":e.to_string()}),
        ),
    }
}

pub(super) async fn highlight_delete(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let id = v
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if id.trim().is_empty() {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Missing id" }),
        );
    }
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || crate::knowledge::delete_highlight(&st, &id))
        .await
    {
        Ok(Ok(_)) => json_reply(StatusCode::OK, json!({ "ok": true })),
        Ok(Err(e)) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn media_transcribe_url(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let raw_url = v
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let auto_transcribe = v
        .get("autoTranscribe")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if !(raw_url.starts_with("http://") || raw_url.starts_with("https://")) {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "请提供有效的音视频链接" }),
        );
    }
    return match crate::media::subscribe_media(state, &raw_url).await {
        Ok(res) => {
            let ep_id = res
                .pointer("/episode/id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let title = res
                .pointer("/episode/title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let mut transcribing = false;
            if auto_transcribe {
                if ep_id.is_empty() {
                    return json_reply(StatusCode::BAD_REQUEST, json!({"ok":false,"error":"请打开具体单集后再转写"}));
                }
                if let Err(e) = crate::media::start_transcribe_job(
                    Arc::clone(state),
                    ep_id.clone(),
                    "local".into(),
                    String::new(),
                    "auto".into(),
                    false,
                    None,
                    None,
                ) {
                    return json_reply(StatusCode::CONFLICT, json!({"ok":false,"error":e.to_string()}));
                }
                transcribing = true;
            }
            json_reply(
                StatusCode::OK,
                json!({
                    "ok": true,
                    "episodeId": ep_id,
                    "title": title,
                    "transcribing": transcribing,
                }),
            )
        }
        Err(e) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn search(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let query = v
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let types: Option<Vec<String>> = v.get("types").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(String::from)
            .collect()
    });
    let limit = v
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(16)
        .clamp(1, 40) as usize;
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || {
        crate::ambient_brain::hybrid_search_knowledge(&st, &query, types.as_deref(), limit)
    })
    .await
    {
        Ok(Ok(mut val)) => {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("ok".into(), json!(true));
            }
            json_reply(StatusCode::OK, val)
        }
        Ok(Err(e)) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn export_epub(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    return match crate::epub_digest::export_web_bilingual_epub(state, &v).await {
        Ok(val) => json_reply(StatusCode::OK, val),
        Err(e) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}
