//! [INPUT]: 翻译引擎、词典和网页上下文。
//! [OUTPUT]: 返回译文、实际来源、未命中或暂不可用状态、长句拆解与截图翻译。
//! [POS]: 浏览器阅读请求。独立于书库写入。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Reply, SipState, StatusCode, json_reply};
use serde_json::{Value, json};
use std::sync::Arc;

pub(super) async fn translate(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let texts: Vec<String> = v
        .get("texts")
        .or_else(|| v.get("paragraphs"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(|s| s.trim().to_string()))
                .take(48)
                .collect()
        })
        .unwrap_or_default();
    if texts.is_empty() {
        return json_reply(
            StatusCode::OK,
            json!({ "ok": true, "translations": [], "engine": "empty" }),
        );
    }
    let target_lang = v
        .get("target")
        .and_then(Value::as_str)
        .unwrap_or("zh-CN")
        .trim();
    let engine_raw = v
        .get("engine")
        .and_then(Value::as_str)
        .unwrap_or("auto")
        .trim();
    let force = v.get("force").and_then(Value::as_bool).unwrap_or(false);
    let title = v.get("title").and_then(Value::as_str).unwrap_or("");
    let persona = v
        .get("persona")
        .and_then(Value::as_str)
        .unwrap_or("standard")
        .trim();
    let glossary: Vec<(String, String)> = v
        .get("glossary")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let s = item
                        .get("source")
                        .and_then(Value::as_str)?
                        .trim()
                        .to_string();
                    let t = item
                        .get("target")
                        .and_then(Value::as_str)?
                        .trim()
                        .to_string();
                    (!s.is_empty() && !t.is_empty()).then_some((s, t))
                })
                .take(30)
                .collect()
        })
        .unwrap_or_default();
    let is_zh = target_lang.is_empty() || target_lang.to_ascii_lowercase().starts_with("zh");

    if matches!(engine_raw, "auto" | "ai" | "")
        && ((!persona.is_empty() && persona != "standard") || !glossary.is_empty())
    {
        if let Ok(styled) = crate::english_study::translate_with_style(
            state,
            &texts,
            target_lang,
            persona,
            &glossary,
            title,
            force,
        )
        .await
        {
            return json_reply(
                StatusCode::OK,
                json!({
                    "ok": true,
                    "translations": styled.get("translations").cloned().unwrap_or_else(|| json!([])),
                    "engine": styled.get("engine").and_then(Value::as_str).unwrap_or("ai-styled"),
                }),
            );
        }
    }

    if is_zh && matches!(engine_raw, "auto" | "ai" | "") {
        let payload = json!({
            "paragraphs": texts,
            "title": title,
            "force": force,
        });
        let res = crate::walk_translation::translate_paragraphs(state, &payload).await;
        return json_reply(
            StatusCode::OK,
            json!({
                "ok": true,
                "translations": res.get("translations").cloned().unwrap_or_else(|| json!([])),
                "engine": res.get("engine").and_then(Value::as_str).unwrap_or("auto"),
            }),
        );
    }

    let free_engine = subcast_core::translate::FreeEngine::parse(engine_raw);
    let tl = if target_lang.is_empty() {
        "zh-CN"
    } else {
        target_lang
    };
    return match subcast_core::translate::translate_lines_with_source(&texts, tl, free_engine).await
    {
        Ok((lines, source)) => json_reply(
            StatusCode::OK,
            json!({
                "ok": true,
                "translations": lines,
                "engine": source.id(),
            }),
        ),
        Err(e) => json_reply(
            StatusCode::BAD_GATEWAY,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn lookup(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    let text = v
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if text.is_empty() {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Missing text" }),
        );
    }
    let mapped = json!({
        "text": text,
        "sentence": v.get("sentence").and_then(Value::as_str).unwrap_or(""),
        "passage": v.get("passage").and_then(Value::as_str).unwrap_or(""),
        "bookTitle": v.get("title").or_else(|| v.get("bookTitle")).and_then(Value::as_str).unwrap_or(""),
        "target": v.get("target").and_then(Value::as_str).unwrap_or("zh-CN"),
        "engine": v.get("engine").and_then(Value::as_str).unwrap_or("auto"),
        "offlineOnly": v.get("offlineOnly").and_then(Value::as_bool).unwrap_or(false),
        "translateOnly": v.get("translateOnly").and_then(Value::as_bool).unwrap_or(false),
    });
    let mut res = match crate::book_ai::lookup_or_translate(state, &mapped).await {
        Ok(val) => val,
        Err(e) => {
            return json_reply(
                StatusCode::OK,
                json!({ "ok": false, "errorCode": "translation_unavailable", "error": e.to_string() }),
            );
        }
    };

    let is_short_en = !text.contains('\n')
        && text.len() <= 48
        && text.split_whitespace().count() <= 4
        && text.chars().any(|c| c.is_ascii_alphabetic());
    let dict_hit = if is_short_en {
        crate::knowledge::lookup_local_dict(state, &text)
    } else {
        None
    };
    let lookup_key = dict_hit
        .as_ref()
        .map(|d| d.lemma.as_str())
        .unwrap_or(text.as_str());
    let vocab_match = subcast_core::vocab::load_book(&state.subcast).ok().and_then(|book| {
            book.words.values().find(|w| {
                w.word.eq_ignore_ascii_case(lookup_key)
                    || w.word.eq_ignore_ascii_case(&text)
                    || w.forms.iter().any(|f| f.eq_ignore_ascii_case(&text))
            }).map(|w| {
                let contexts_count = if w.contexts.is_empty() {
                    usize::from(!w.sentence.trim().is_empty())
                } else {
                    w.contexts.len()
                };
                let contexts_json: Vec<Value> = if !w.contexts.is_empty() {
                    w.contexts
                        .iter()
                        .take(6)
                        .map(|c| {
                            json!({
                                "sentence": c.sentence,
                                "sentenceZh": c.sentence_zh,
                                "sourceKind": c.source_kind,
                                "episodeTitle": c.episode_title,
                                "showTitle": c.show_title,
                                "sourceUrl": c.source_url,
                                "start": c.start,
                                "added": c.added,
                                "thumbnail": c.thumbnail,
                            })
                        })
                        .collect()
                } else if !w.sentence.trim().is_empty() {
                    vec![json!({
                        "sentence": w.sentence,
                        "sentenceZh": w.sentence_zh,
                        "sourceKind": subcast_core::vocab::infer_source_kind(&w.episode_id, w.show_title.as_deref(), w.source_url.as_deref()),
                        "episodeTitle": w.episode_title,
                        "showTitle": w.show_title,
                        "sourceUrl": w.source_url,
                        "start": w.start,
                        "added": w.added,
                    })]
                } else {
                    Vec::new()
                };
                let now_ms = chrono::Utc::now().timestamp_millis();
                json!({
                    "id": w.id,
                    "word": w.word,
                    "mastery": subcast_core::vocab::mastery_level(w),
                    "familiarity": w.familiarity,
                    "due": subcast_core::vocab::is_due(w, now_ms),
                    "reps": w.card.reps,
                    "scheduledDays": w.card.scheduled_days,
                    "contextsCount": contexts_count,
                    "meaning": w.meaning,
                    "forms": w.forms,
                    "contexts": contexts_json,
                })
            })
        });
    let phrase_hit = v
        .get("phraseCandidates")
        .and_then(Value::as_array)
        .and_then(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .take(6)
                .map(str::trim)
                .filter(|s| s.contains(' ') && s.len() <= 48)
                .find_map(|cand| {
                    crate::knowledge::lookup_local_dict(state, cand).and_then(|d| {
                        (!d.meaning.trim().is_empty()).then(|| {
                            json!({
                                "text": cand,
                                "lemma": d.lemma,
                                "ipa": d.ipa,
                                "meaning": d.meaning,
                                "tagLabel": d.tag_label,
                            })
                        })
                    })
                })
        });
    if let Some(obj) = res.as_object_mut() {
        obj.insert("ok".into(), json!(true));
        if mapped["offlineOnly"] == true
            && obj
                .get("meaning")
                .and_then(Value::as_str)
                .is_none_or(|s| s.trim().is_empty())
        {
            obj.insert("errorCode".into(), json!("dictionary_miss"));
        }
        if let Some(d) = dict_hit {
            obj.insert(
                "dict".into(),
                json!({
                    "lemma": d.lemma,
                    "ipa": d.ipa,
                    "meaning": d.meaning,
                    "tagLabel": d.tag_label,
                    "rank": d.rank,
                }),
            );
        }
        if let Some(vm) = vocab_match {
            obj.insert("vocab".into(), vm);
        }
        if let Some(ph) = phrase_hit {
            obj.insert("phrase".into(), ph);
        }
    }
    return json_reply(StatusCode::OK, res);
}

pub(super) async fn analyze(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    return match crate::english_study::analyze_sentence(state, &v).await {
        Ok(analysis) => json_reply(StatusCode::OK, json!({ "ok": true, "analysis": analysis })),
        Err(e) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": e.to_string() }),
        ),
    };
}

pub(super) async fn vision_translate(state: &Arc<SipState>, body_bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(body_bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({ "ok": false, "error": "Invalid JSON" }),
        );
    };
    return match crate::english_study::explain_web_image(state, &v).await {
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
