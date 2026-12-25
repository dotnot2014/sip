//! [INPUT]: 三库状态、词典和生词本。
//! [OUTPUT]: 返回生词索引、发音和插图。写入生词与复习反馈。
//! [POS]: 浏览器生词学习入口。复用桌面的词汇服务。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::query_param;
use super::{Reply, SipState, StatusCode, json_reply};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use serde_json::{Value, json};
use std::sync::Arc;

pub(super) async fn vocab_index(state: &Arc<SipState>, target: &str) -> Reply {
    let include_mastered = query_param(target, "includeMastered")
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || {
        crate::knowledge::get_vocab_highlight_index(&st, include_mastered)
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

pub(super) async fn study_scan_words(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || {
        crate::english_study::scan_difficult_words(&st, &v)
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

pub(super) async fn vocab_add(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || crate::knowledge::add_vocab_word(&st, &v))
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

pub(super) async fn vocab_familiarity(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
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
    let level = v.get("level").and_then(Value::as_u64).unwrap_or(1) as u8;
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || {
        crate::knowledge::update_vocab_familiarity(&st, &id, level)
    })
    .await
    {
        Ok(Ok(val)) => json_reply(
            StatusCode::OK,
            json!({ "ok": true, "updated": val["updated"], "book": val["book"] }),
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

pub(super) async fn vocab_rate(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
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
    let grade = v.get("grade").and_then(Value::as_u64).unwrap_or(3) as u8;
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || {
        crate::knowledge::rate_vocab_word(&st, &id, grade)
    })
    .await
    {
        Ok(Ok(val)) => json_reply(
            StatusCode::OK,
            json!({ "ok": true, "updated": val["updated"], "book": val["book"] }),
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

pub(super) async fn vocab_known(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let word = v
        .get("word")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let st = Arc::clone(state);
    return match tokio::task::spawn_blocking(move || {
        crate::english_study::add_known_word(&st, &word)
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

pub(super) async fn atlas_lookup(state: &Arc<SipState>, target: &str) -> Reply {
    let word = query_param(target, "word").unwrap_or_default();
    if word.trim().is_empty() {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Missing word" }),
        );
    }
    return match crate::word_atlas::lookup_word(state, &word).await {
        Ok(mut val) => {
            if val.get("found").and_then(Value::as_bool) == Some(true) {
                if let Some(id) = val.get("id").and_then(Value::as_str).map(String::from) {
                    let has_img = val
                        .get("imagePath")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.is_empty());
                    if has_img {
                        let img_path = state
                            .data_dir
                            .join("word-atlas-cache")
                            .join("img")
                            .join(format!("{id}.webp"));
                        if let Ok(bytes) = std::fs::read(&img_path) {
                            if !bytes.is_empty() && bytes.len() <= 1_500_000 {
                                let b64 = BASE64_STANDARD.encode(bytes);
                                if let Some(obj) = val.as_object_mut() {
                                    obj.insert(
                                        "imageDataUrl".into(),
                                        json!(format!("data:image/webp;base64,{b64}")),
                                    );
                                }
                            }
                        }
                    }
                }
            }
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

pub(super) async fn atlas_audio(state: &Arc<SipState>, target: &str) -> Reply {
    let id = query_param(target, "id").unwrap_or_default();
    let kind = query_param(target, "kind").unwrap_or_else(|| "us".to_string());
    if id.trim().is_empty() {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Missing id" }),
        );
    }
    return match crate::word_atlas::fetch_audio(state, &id, &kind).await {
        Ok(val) => {
            let Some(file_path) = val.get("filePath").and_then(Value::as_str) else {
                return json_reply(
                    StatusCode::NOT_FOUND,
                    json!({ "ok": false, "error": "Audio not found" }),
                );
            };
            match std::fs::read(file_path) {
                Ok(bytes) if !bytes.is_empty() => {
                    let data_url =
                        format!("data:audio/mpeg;base64,{}", BASE64_STANDARD.encode(bytes));
                    json_reply(
                        StatusCode::OK,
                        json!({
                            "ok": true,
                            "id": val["id"],
                            "kind": val["kind"],
                            "mime": "audio/mpeg",
                            "dataUrl": data_url,
                        }),
                    )
                }
                Ok(_) => json_reply(
                    StatusCode::NOT_FOUND,
                    json!({ "ok": false, "error": "Audio empty" }),
                ),
                Err(e) => json_reply(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "ok": false, "error": e.to_string() }),
                ),
            }
        }
        Err(e) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn study_word_tips(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    return match crate::english_study::word_memory_tips(state, &v).await {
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
