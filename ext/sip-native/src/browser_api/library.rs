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

pub(super) async fn ai_catalog(state: &Arc<SipState>) -> Reply {
    let st = Arc::clone(state);
    let unified = match tokio::task::spawn_blocking(move || crate::media::get_unified_settings(&st))
        .await
    {
        Ok(Ok(val)) => val,
        Ok(Err(e)) => {
            return json_reply(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "ok": false, "error": e.to_string() }),
            );
        }
        Err(e) => {
            return json_reply(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "ok": false, "error": e.to_string() }),
            );
        }
    };

    let subcast = unified.get("subcast").cloned().unwrap_or_else(|| json!({}));
    let default_provider = subcast
        .get("defaultProvider")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let default_model = subcast
        .get("defaultModel")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let chat_provider = subcast
        .get("chatProvider")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let chat_model = subcast
        .get("chatModel")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let active_pid = if !chat_provider.is_empty() {
        chat_provider.as_str()
    } else {
        default_provider.as_str()
    };

    // Detect local CLI Agents managed by Sip (OAR). Never fail the catalog if detection errors.
    let detected = crate::media::detect_local_agents(state, false)
        .await
        .ok()
        .and_then(|v| v.get("agents").and_then(Value::as_array).cloned())
        .unwrap_or_default();

    let saved_providers = subcast.get("providers").and_then(Value::as_object);
    let mut local_agents: Vec<Value> = Vec::new();
    for ag in detected {
        let Some(id) = ag.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let saved = saved_providers.and_then(|m| m.get(id));
        let mut models: Vec<String> = Vec::new();
        if let Some(arr) = saved.and_then(|s| s.get("models")).and_then(Value::as_array) {
            let mut seen = std::collections::HashSet::new();
            for item in arr {
                if let Some(ms) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    if seen.insert(ms.to_string()) {
                        models.push(ms.to_string());
                    }
                }
            }
        }
        let effort = saved
            .and_then(|s| s.get("effort"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let mut efforts: Vec<String> = Vec::new();
        if let Some(map) = saved.and_then(|s| s.get("modelEfforts")).and_then(Value::as_object) {
            for v in map.values() {
                if let Some(arr) = v.as_array() {
                    let list: Vec<String> = arr
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .collect();
                    if !list.is_empty() {
                        efforts = list;
                        break;
                    }
                }
            }
        }
        if efforts.is_empty() && id == "cli-codex" {
            efforts = vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()];
        }
        local_agents.push(json!({
            "id": id,
            "name": ag.get("name").and_then(Value::as_str).unwrap_or(id),
            "version": ag.get("version").and_then(Value::as_str).unwrap_or(""),
            "models": models,
            "effort": effort,
            "efforts": efforts,
        }));
    }

    // Never leak API keys, tokens, or OAuth emails to the browser extension.
    let mut providers: Vec<Value> = Vec::new();
    if let Some(arr) = unified.get("providers").and_then(Value::as_array) {
        for p in arr {
            let id = p.get("id").and_then(Value::as_str).unwrap_or("");
            if id.is_empty() || id.starts_with("cli-") {
                continue;
            }
            let has_key = p.get("hasKey").and_then(Value::as_bool).unwrap_or(false);
            let needs_key = p.get("needsKey").and_then(Value::as_bool).unwrap_or(true);
            if !has_key && needs_key && id != active_pid && id != default_provider.as_str() {
                continue;
            }
            providers.push(json!({
                "id": id,
                "name": p.get("name").and_then(Value::as_str).unwrap_or(id),
                "group": p.get("group").and_then(Value::as_str).unwrap_or("provider"),
                "protocol": p.get("protocol").and_then(Value::as_str).unwrap_or("openai"),
                "model": p.get("model").and_then(Value::as_str).unwrap_or(""),
                "models": p.get("models").and_then(Value::as_array).cloned().unwrap_or_default(),
                "effort": p.get("effort").and_then(Value::as_str).unwrap_or(""),
                "modelEfforts": p.get("modelEfforts").and_then(Value::as_object).cloned().unwrap_or_default(),
                "needsKey": needs_key,
                "hasKey": has_key,
            }));
        }
    }

    let st_p = Arc::clone(state);
    let (active_persona_id, personas) =
        tokio::task::spawn_blocking(move || crate::learning_assistant::list_ext_personas(&st_p.data_dir))
            .await
            .unwrap_or_else(|_| ("shiba-editor".to_string(), Vec::new()));

    json_reply(
        StatusCode::OK,
        json!({
            "ok": true,
            "defaultProvider": default_provider,
            "defaultModel": default_model,
            "chatProvider": chat_provider,
            "chatModel": chat_model,
            "totalSupportedClis": subcast_core::agents::Kind::ALL.len(),
            "localAgents": local_agents,
            "providers": providers,
            "activePersonaId": active_persona_id,
            "personas": personas,
        }),
    )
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

pub(super) async fn ai_ask_stream(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let st = Arc::clone(state);
    let cancel_bg = Arc::clone(&cancel);
    tokio::spawn(async move {
        crate::english_study::ask_web_page_stream(st, v, tx, cancel_bg).await;
    });
    super::sse_reply(rx, cancel)
}

pub(super) async fn ai_warm(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let v = serde_json::from_slice::<Value>(body_bytes).unwrap_or_else(|_| json!({}));
    json_reply(StatusCode::OK, crate::english_study::warm_ai_backend(state, &v).await)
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

pub(super) async fn search_open(_state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let kind = v.get("kind").and_then(Value::as_str).unwrap_or("").trim();
    let id = v.get("id").and_then(Value::as_str).unwrap_or("").trim();
    if id.is_empty() {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Missing id" }),
        );
    }
    if !matches!(
        kind,
        "article" | "obsidian" | "book" | "episode" | "media" | "highlight"
    ) {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Unsupported kind" }),
        );
    }
    let source_kind = v
        .get("sourceKind")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let url = v.get("url").and_then(Value::as_str).unwrap_or("").trim();
    let query = v.get("query").and_then(Value::as_str).unwrap_or("").trim();
    json_reply(
        StatusCode::OK,
        crate::web_clipper::open_knowledge_item(kind, id, source_kind, url, query),
    )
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

/// 幂等合并扩展离线积累的划线、生词与剪藏队列（保留已有译文与批注，支持删除墓碑）。
pub(super) async fn sync_push(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let highlights = v
        .get("highlights")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let vocab = v
        .get("vocab")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let clips = v
        .get("clips")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let st = Arc::clone(state);
    let (hl_map, vb_map, hl_count, vb_count) = match tokio::task::spawn_blocking(move || {
        let mut hl_map = serde_json::Map::new();
        let mut vb_map = serde_json::Map::new();
        let mut hl_count = 0usize;
        let mut vb_count = 0usize;

        for item in highlights.iter().take(200) {
            let client_id = item
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let server_id = item
                .get("serverId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let deleted = item.get("deletedAt").and_then(Value::as_i64).is_some_and(|t| t > 0);
            if deleted {
                if !server_id.is_empty() {
                    let _ = crate::knowledge::delete_highlight(&st, &server_id);
                }
                if !client_id.is_empty() {
                    hl_map.insert(client_id, json!(server_id));
                }
                hl_count += 1;
                continue;
            }
            let raw_ext_id = item
                .get("externalId")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(&client_id);
            let ext_id = if raw_ext_id.starts_with("ext-hl:") {
                raw_ext_id.to_string()
            } else {
                format!("ext-hl:{raw_ext_id}")
            };
            let payload = json!({
                "quoteOrig": item.get("quoteOrig").and_then(Value::as_str).unwrap_or(""),
                "quoteZh": item.get("quoteZh").and_then(Value::as_str).unwrap_or(""),
                "note": item.get("note").and_then(Value::as_str).unwrap_or(""),
                "sourceKind": "article",
                "sourceTitle": item.get("sourceTitle").and_then(Value::as_str).unwrap_or(""),
                "sourceAuthor": item.get("sourceAuthor").and_then(Value::as_str).unwrap_or(""),
                "sourceUrl": item.get("sourceUrl").and_then(Value::as_str).unwrap_or(""),
                "color": item.get("color").and_then(Value::as_str).unwrap_or("amber"),
                "anchorJson": item.get("anchorJson").and_then(Value::as_str).unwrap_or("{}"),
                "externalId": ext_id,
            });
            if let Ok(saved) = crate::knowledge::add_highlight(&st, &payload) {
                let sid = saved
                    .pointer("/highlight/id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if !sid.is_empty() {
                    if let Some(note) = item.get("note").and_then(Value::as_str) {
                        if !note.trim().is_empty()
                            && saved
                                .pointer("/highlight/note")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim()
                                .is_empty()
                        {
                            let _ = crate::knowledge::update_highlight_note(&st, &sid, note);
                        }
                    }
                    if !client_id.is_empty() {
                        hl_map.insert(client_id, json!(sid));
                    }
                }
                hl_count += 1;
            }
        }

        for item in vocab.iter().take(300) {
            let client_id = item
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let word = item
                .get("word")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if word.is_empty() {
                continue;
            }
            let payload = json!({
                "word": word,
                "ipa": item.get("ipa").and_then(Value::as_str).unwrap_or(""),
                "meaning": item.get("meaning").and_then(Value::as_str).unwrap_or(""),
                "tag": item.get("tag").and_then(Value::as_str).unwrap_or(""),
                "sentence": item.get("sentence").and_then(Value::as_str).unwrap_or(""),
                "sentenceZh": item.get("sentenceZh").and_then(Value::as_str).unwrap_or(""),
                "sourceKind": "web",
                "episodeTitle": item.get("sourceTitle").and_then(Value::as_str).unwrap_or(""),
                "sourceUrl": item.get("sourceUrl").and_then(Value::as_str).unwrap_or(""),
                "familiarity": item.get("familiarity").and_then(Value::as_u64).unwrap_or(1),
            });
            if crate::knowledge::add_vocab_word(&st, &payload).is_ok() {
                if !client_id.is_empty() {
                    vb_map.insert(client_id, json!(word));
                }
                vb_count += 1;
            }
        }

        (hl_map, vb_map, hl_count, vb_count)
    })
    .await
    {
        Ok(res) => res,
        Err(e) => {
            return json_reply(
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({ "ok": false, "error": e.to_string() }),
            );
        }
    };

    let mut clip_map = serde_json::Map::new();
    let mut clip_count = 0usize;
    for clip in clips.iter().take(20) {
        let client_id = clip
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let url = clip.get("url").and_then(Value::as_str).unwrap_or("").trim();
        if url.is_empty() {
            continue;
        }
        let doc = json!({
            "url": url,
            "title": clip.get("title").and_then(Value::as_str).unwrap_or(url),
            "html": clip.get("html").and_then(Value::as_str),
            "markdown": clip.get("markdown").and_then(Value::as_str),
            "author": clip.get("author").and_then(Value::as_str),
            "siteName": clip.get("siteName").and_then(Value::as_str),
            "excerpt": clip.get("excerpt").and_then(Value::as_str),
            "openInSip": false,
        });
        if let Ok(saved) = crate::web_clipper::ingest_clipped_document(state, &doc).await {
            let aid = saved
                .get("articleId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if !client_id.is_empty() && !aid.is_empty() {
                clip_map.insert(client_id, json!(aid));
            }
            clip_count += 1;
        }
    }

    json_reply(
        StatusCode::OK,
        json!({
            "ok": true,
            "cursor": chrono::Utc::now().timestamp_millis(),
            "pushed": { "highlights": hl_count, "vocab": vb_count, "clips": clip_count },
            "highlightIdMap": hl_map,
            "vocabIdMap": vb_map,
            "clipIdMap": clip_map,
        }),
    )
}

/// 返回服务端同步游标与最近划线/生词统计，供扩展对账。
pub(super) async fn sync_pull(state: &Arc<SipState>, target: &str) -> Reply {
    let since = query_param(target, "since")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    let url = query_param(target, "url").unwrap_or_default();
    let st = Arc::clone(state);
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let highlights = if !url.trim().is_empty() {
            crate::knowledge::list_highlights_by_url(&st, &url)?
        } else {
            let all = crate::knowledge::list_highlights(&st, None, None)?;
            all.get("highlights")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| serde_json::from_value(v.clone()).ok())
                        .take(100)
                        .collect()
                })
                .unwrap_or_default()
        };
        let stats = crate::knowledge::get_vocab_book(&st)
            .ok()
            .and_then(|v| v.get("stats").cloned())
            .unwrap_or_else(|| json!({}));
        Ok(json!({
            "ok": true,
            "cursor": chrono::Utc::now().timestamp_millis(),
            "since": since,
            "highlights": highlights,
            "vocabStats": stats,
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
    }
}

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    raw.chars().take(max_chars).collect()
}

pub(super) fn sanitize_quick_prompts(arr: &[Value]) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for raw in arr {
        if out.len() >= 60 {
            break;
        }
        let Some(obj) = raw.as_object() else {
            continue;
        };
        let id = truncate_chars(obj.get("id").and_then(Value::as_str).unwrap_or("").trim(), 96);
        let title = truncate_chars(obj.get("title").and_then(Value::as_str).unwrap_or("").trim(), 120);
        let body_raw = obj
            .get("body")
            .and_then(Value::as_str)
            .or_else(|| obj.get("prompt").and_then(Value::as_str))
            .unwrap_or("")
            .trim();
        let body = truncate_chars(body_raw, 8000);
        if id.is_empty() || title.is_empty() || body.is_empty() {
            continue;
        }
        if !seen.insert(id.clone()) {
            continue;
        }
        let slash = obj
            .get("slash")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(&s.trim().trim_start_matches('/').to_lowercase(), 40))
            .filter(|s| !s.is_empty());
        let category = obj
            .get("category")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(s.trim(), 40))
            .filter(|s| {
                !s.is_empty()
                    && !matches!(s.as_str(), "understand" | "critical" | "action" | "visual")
            });
        let scope = match obj.get("scope").and_then(Value::as_str).unwrap_or("all") {
            "article" => "article",
            "media" => "media",
            "book" => "book",
            _ => "all",
        };
        let builtin = obj.get("builtin").and_then(Value::as_bool).unwrap_or(false);
        let mut item = serde_json::Map::new();
        item.insert("id".into(), json!(id));
        item.insert("title".into(), json!(title));
        if let Some(s) = slash {
            item.insert("slash".into(), json!(s));
        }
        if let Some(c) = category {
            item.insert("category".into(), json!(c));
        }
        item.insert("scope".into(), json!(scope));
        item.insert("body".into(), json!(body));
        item.insert("builtin".into(), json!(builtin));
        out.push(Value::Object(item));
    }
    out
}

pub(super) async fn quick_prompts_get(state: &Arc<SipState>) -> Reply {
    let st = Arc::clone(state);
    match tokio::task::spawn_blocking(move || {
        let subcast = subcast_core::settings::load_effective(&st.subcast)
            .unwrap_or_else(|_| subcast_core::settings::defaults_json());
        match subcast.get("quickPrompts").and_then(Value::as_array) {
            Some(arr) => json!({
                "ok": true,
                "initialized": true,
                "prompts": sanitize_quick_prompts(arr),
            }),
            None => json!({
                "ok": true,
                "initialized": false,
                "prompts": Value::Null,
            }),
        }
    })
    .await
    {
        Ok(val) => json_reply(StatusCode::OK, val),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    }
}

pub(super) async fn quick_prompts_save(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let Some(arr) = v.get("prompts").and_then(Value::as_array) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Missing prompts array" }),
        );
    };
    let clean = sanitize_quick_prompts(arr);
    let clean_out = clean.clone();
    let st = Arc::clone(state);
    match tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let mut subcast = subcast_core::settings::load_effective(&st.subcast)
            .unwrap_or_else(|_| subcast_core::settings::defaults_json());
        if let Some(obj) = subcast.as_object_mut() {
            obj.insert("quickPrompts".into(), json!(clean));
        }
        subcast_core::ops::set_settings(&st.subcast, &subcast)?;
        Ok(json!({ "ok": true, "prompts": clean_out }))
    })
    .await
    {
        Ok(Ok(val)) => json_reply(StatusCode::OK, val),
        Ok(Err(e)) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
        Err(e) => json_reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    }
}
