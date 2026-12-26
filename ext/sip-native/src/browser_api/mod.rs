//! [INPUT]: mcp_http 完成请求解析与权限检查。
//! [OUTPUT]: 按写权限开放本机语音。按方法和路径分派浏览器操作。握手与自动配对共用能力表。scopedClipV1 表示支持已选正文。按能力开放划线换译。
//! [POS]: 语言、生词和书库操作共用的扩展入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Reply, SipState, StatusCode, empty, json_reply, query_param, sse_reply};
use serde_json::json;
use std::sync::Arc;
mod language;
mod library;
mod study;
mod voice;
// 自动连接与手动连接共用一份能力表。扩展据此判断能否打开原文。
pub(super) const EXT_PROTOCOL: u32 = 4;
pub(super) const EXT_CAPABILITIES: &[&str] = &[
    "translate",
    "lookup",
    "analyze",
    "vocab",
    "highlight",
    "clip",
    "openClip",
    "atlas",
    "wordTips",
    "ambient",
    "aiCompanion",
    "aiStream",
    "aiCatalog",
    "vocabSpeak",
    "pdfImport",
    "highlightsSync",
    "highlightTranslation",
    "scopedClipV1",
    "mediaTranscribe",
    "localVoice",
    "vision",
    "spotlight",
    "epubExport",
    "glossary",
    "fsrsInline",
    "offlineSync",
    "quickPrompts",
];

pub(super) async fn dispatch(
    state: &Arc<SipState>,
    method: &str,
    path_only: &str,
    target: &str,
    body_bytes: &[u8],
) -> Reply {
    if method == "POST" {
        if let Some(action) = path_only.strip_prefix("/api/ext/voice/") {
            return voice::dispatch(state, action, body_bytes).await;
        }
    }
    match (method, path_only) {
        ("GET", "/api/ext/handshake") => {
            let stats = crate::knowledge::get_vocab_book(state)
                .ok()
                .and_then(|v| v.get("stats").cloned())
                .unwrap_or_else(|| json!({}));
            return json_reply(
                StatusCode::OK,
                json!({
                    "ok": true,
                    "app": "Sip",
                    "version": crate::APP_VERSION,
                    "protocolVersion": EXT_PROTOCOL,
                    "capabilities": EXT_CAPABILITIES,
                    "vocabStats": stats,
                }),
            );
        }
        ("GET", "/api/ext/vocab/index") => study::vocab_index(state, target).await,
        ("POST", "/api/ext/translate") => language::translate(state, body_bytes).await,
        ("POST", "/api/ext/lookup") => language::lookup(state, body_bytes).await,
        ("POST", "/api/ext/analyze") => language::analyze(state, body_bytes).await,
        ("POST", "/api/ext/study/scan-words") => study::study_scan_words(state, body_bytes).await,
        ("POST", "/api/ext/vocab/add") => study::vocab_add(state, body_bytes).await,
        ("POST", "/api/ext/vocab/familiarity") => study::vocab_familiarity(state, body_bytes).await,
        ("POST", "/api/ext/vocab/rate") => study::vocab_rate(state, body_bytes).await,
        ("POST", "/api/ext/vocab/known") => study::vocab_known(state, body_bytes).await,
        ("POST", "/api/ext/clip/open") => library::clip_open(state, body_bytes).await,
        ("POST", "/api/ext/highlight/add") => library::highlight_add(state, body_bytes).await,
        ("GET", "/api/ext/atlas/lookup") => study::atlas_lookup(state, target).await,
        ("GET", "/api/ext/atlas/audio") => study::atlas_audio(state, target).await,
        ("POST", "/api/ext/study/word-tips") => study::study_word_tips(state, body_bytes).await,
        ("POST", "/api/ext/ambient") => library::ambient(state, body_bytes).await,
        ("GET", "/api/ext/ai/catalog") => library::ai_catalog(state).await,
        ("POST", "/api/ext/ai/summarize") => library::ai_summarize(state, body_bytes).await,
        ("POST", "/api/ext/ai/ask") => library::ai_ask(state, body_bytes).await,
        ("POST", "/api/ext/ai/ask/stream") => library::ai_ask_stream(state, body_bytes).await,
        ("POST", "/api/ext/ai/warm") => library::ai_warm(state, body_bytes).await,
        ("POST", "/api/ext/vocab/speak") => study::vocab_speak(state, body_bytes).await,
        ("POST", "/api/ext/pdf/import-url") => library::pdf_import_url(state, body_bytes).await,
        ("GET", "/api/ext/highlights/by-url") => library::highlights_by_url(state, target).await,
        ("POST", "/api/ext/highlight/update") => library::highlight_update(state, body_bytes).await,
        ("POST", "/api/ext/highlight/translation") => {
            library::highlight_translation(state, body_bytes).await
        }
        ("POST", "/api/ext/highlight/delete") => library::highlight_delete(state, body_bytes).await,
        ("POST", "/api/ext/media/transcribe-url") => {
            library::media_transcribe_url(state, body_bytes).await
        }
        ("POST", "/api/ext/vision/translate") => {
            language::vision_translate(state, body_bytes).await
        }
        ("POST", "/api/ext/search") => library::search(state, body_bytes).await,
        ("POST", "/api/ext/search/open") => library::search_open(state, body_bytes).await,
        ("POST", "/api/ext/export/epub") => library::export_epub(state, body_bytes).await,
        ("POST", "/api/ext/sync/push") => library::sync_push(state, body_bytes).await,
        ("GET", "/api/ext/sync/pull") => library::sync_pull(state, target).await,
        ("GET", "/api/ext/quick-prompts") => library::quick_prompts_get(state).await,
        ("POST", "/api/ext/quick-prompts/save") => library::quick_prompts_save(state, body_bytes).await,
        _ => empty(StatusCode::NOT_FOUND),
    }
}
