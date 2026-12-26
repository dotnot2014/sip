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

/// Aligns Chrome extension word pronunciation with Sip desktop WordCard::PronounceButton:
/// 1) Word Atlas human US/UK MP3, 2) Sip local system English TTS (Samantha / Daniel).
pub(super) async fn vocab_speak(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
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
        .trim()
        .to_string();
    if word.is_empty() || word.chars().count() > 80 {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid word" }),
        );
    }
    let accent = if v
        .get("accent")
        .and_then(Value::as_str)
        .is_some_and(|s| s.eq_ignore_ascii_case("uk"))
    {
        "uk"
    } else {
        "us"
    };

    // 1. Prefer Word Atlas human pronunciation when available
    if let Ok(atlas) = crate::word_atlas::lookup_word(state, &word).await {
        let found = atlas.get("found").and_then(Value::as_bool).unwrap_or(false);
        let has_accent = if accent == "uk" {
            atlas.get("hasUk").and_then(Value::as_bool).unwrap_or(false)
        } else {
            atlas.get("hasUs").and_then(Value::as_bool).unwrap_or(false)
        };
        if found && has_accent {
            if let Some(id) = atlas.get("id").and_then(Value::as_str) {
                if let Ok(audio) = crate::word_atlas::fetch_audio(state, id, accent).await {
                    if let Some(fp) = audio.get("filePath").and_then(Value::as_str) {
                        if let Ok(bytes) = std::fs::read(fp) {
                            if !bytes.is_empty() {
                                return json_reply(
                                    StatusCode::OK,
                                    json!({
                                        "ok": true,
                                        "source": "atlas",
                                        "accent": accent,
                                        "mime": "audio/mpeg",
                                        "dataUrl": format!("data:audio/mpeg;base64,{}", BASE64_STANDARD.encode(bytes)),
                                    }),
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Try Edge Neural TTS with disk cache & short timeout before robotic system speech
    let edge_cache_dir = state.data_dir.join("tts_cache");
    let _ = std::fs::create_dir_all(&edge_cache_dir);
    let edge_cache_path = edge_cache_dir.join(format!("{}.mp3", vocab_edge_cache_key(accent, &word)));
    if edge_cache_path.is_file() {
        if let Ok(bytes) = std::fs::read(&edge_cache_path) {
            if !bytes.is_empty() {
                return json_reply(
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "source": "edge-neural",
                        "accent": accent,
                        "mime": "audio/mpeg",
                        "dataUrl": format!("data:audio/mpeg;base64,{}", BASE64_STANDARD.encode(bytes)),
                    }),
                );
            }
        }
    }
    if let Ok(Ok(val)) = tokio::time::timeout(
        std::time::Duration::from_millis(3500),
        crate::book_tools::synthesize_book_tts(
            state,
            &json!({
                "engine": "edge",
                "voice": edge_vocab_voice(accent),
                "text": word,
                "rate": 0.95,
            }),
        ),
    )
    .await
    {
        if let Some(fp) = val
            .get("filePath")
            .or_else(|| val.get("path"))
            .and_then(Value::as_str)
        {
            if let Ok(bytes) = std::fs::read(fp) {
                if !bytes.is_empty() {
                    let _ = std::fs::write(&edge_cache_path, &bytes);
                    let mime = infer_audio_mime(fp);
                    return json_reply(
                        StatusCode::OK,
                        json!({
                            "ok": true,
                            "source": "edge-neural",
                            "accent": accent,
                            "mime": mime,
                            "dataUrl": format!("data:{mime};base64,{}", BASE64_STANDARD.encode(bytes)),
                        }),
                    );
                }
            }
        }
    }

    // 3. Offline fallback to Sip local system English TTS (explicitly selecting Samantha / Daniel on macOS)
    let engine = if cfg!(target_os = "macos") {
        "macos"
    } else {
        "system"
    };
    let preferred_voice = if cfg!(target_os = "macos") {
        if accent == "uk" { "Daniel" } else { "Samantha" }
    } else {
        ""
    };
    let mut tts_res = crate::book_tools::synthesize_book_tts(
        state,
        &json!({
            "engine": engine,
            "voice": preferred_voice,
            "text": word,
            "rate": 0.9,
        }),
    )
    .await;
    if tts_res.is_err() && !preferred_voice.is_empty() {
        tts_res = crate::book_tools::synthesize_book_tts(
            state,
            &json!({
                "engine": engine,
                "voice": "",
                "text": word,
                "rate": 0.9,
            }),
        )
        .await;
    }

    match tts_res {
        Ok(val) => {
            let Some(fp) = val
                .get("filePath")
                .or_else(|| val.get("path"))
                .and_then(Value::as_str)
            else {
                return json_reply(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({ "ok": false, "error": "No audio generated" }),
                );
            };
            let mime = val
                .get("mime")
                .and_then(Value::as_str)
                .unwrap_or_else(|| infer_audio_mime(fp));
            match std::fs::read(fp) {
                Ok(bytes) if !bytes.is_empty() => json_reply(
                    StatusCode::OK,
                    json!({
                        "ok": true,
                        "source": "system-tts",
                        "accent": accent,
                        "mime": mime,
                        "dataUrl": format!("data:{mime};base64,{}", BASE64_STANDARD.encode(bytes)),
                    }),
                ),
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
    }
}

fn edge_vocab_voice(accent: &str) -> &'static str {
    if accent.eq_ignore_ascii_case("uk") {
        "en-GB-SoniaNeural"
    } else {
        "en-US-AriaNeural"
    }
}

fn infer_audio_mime(path: &str) -> &'static str {
    let low = path.to_ascii_lowercase();
    if low.ends_with(".mp3") {
        "audio/mpeg"
    } else if low.ends_with(".wav") {
        "audio/wav"
    } else if low.ends_with(".ogg") {
        "audio/ogg"
    } else {
        "audio/mp4"
    }
}

fn vocab_edge_cache_key(accent: &str, word: &str) -> String {
    let acc = if accent.eq_ignore_ascii_case("uk") {
        "uk"
    } else {
        "us"
    };
    let norm = word.trim().to_ascii_lowercase();
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in acc.bytes().chain([b'|']).chain(norm.bytes()) {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("vocab_edge_{acc}_{hash:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edge_vocab_helpers_pick_neural_voices_and_mime() {
        assert_eq!(edge_vocab_voice("us"), "en-US-AriaNeural");
        assert_eq!(edge_vocab_voice("uk"), "en-GB-SoniaNeural");
        assert_eq!(infer_audio_mime("/tmp/a.mp3"), "audio/mpeg");
        assert_eq!(infer_audio_mime("/tmp/a.WAV"), "audio/wav");
        assert_eq!(infer_audio_mime("/tmp/a.ogg"), "audio/ogg");
        assert_eq!(infer_audio_mime("/tmp/a.m4a"), "audio/mp4");
        let k1 = vocab_edge_cache_key("us", "Reset");
        let k2 = vocab_edge_cache_key("us", " reset ");
        let k3 = vocab_edge_cache_key("uk", "reset");
        assert_eq!(k1, k2);
        assert_ne!(k1, k3);
        assert!(k1.starts_with("vocab_edge_us_"));
    }
}
