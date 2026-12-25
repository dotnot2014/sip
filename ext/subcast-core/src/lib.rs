//! [INPUT]: 引入媒体下载、离线缓存、转写与学习模块。
//! [OUTPUT]: 向宿主公开跟读和语音输入共用的独占录音。向宿主公开媒体核心与 video_download 的逐轨进度。
//! [POS]: subcast-core 的库入口。宿主共享同一份媒体实现。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
pub mod agents;
pub mod agent_updates;
pub mod ai;
pub mod ai_sync;
pub mod align;
pub mod anki;
pub mod asr;
pub mod asr_context;
pub mod clip;
pub mod curated_video;
pub mod cloud;
pub mod ctx;
pub mod db;
pub mod dub;
pub mod edge_tts;
pub mod fastclip;
pub mod feeds;
pub mod highlights;
pub mod hlsproxy;
pub mod import;
pub mod llm;
pub mod mcp_targets;
pub mod local_tts;
pub mod microphone;
pub mod model;
pub mod net;
pub mod netcheck;
pub mod oauth;
pub mod offline;
pub mod ops;
pub mod picks;
pub mod qiaomu;
pub mod render;
pub mod resolver;
pub mod settings;
pub mod shadow;
pub mod shared;
pub mod speech;
pub mod subexport;
pub mod sync;
pub mod transcript;
pub mod translate;
pub mod vad;
pub mod video_download;
pub mod videoclip;
pub mod vocab;
pub mod wordalign;
#[cfg(test)]
mod wordalign_eval;
pub mod youtube;
pub mod yt_tools;

pub use ctx::{CoreCtx, FnSink, NoopSink, ProgressEvent, ProgressSink};
pub use model::*;

/// Suppresses OS missing-DLL / critical error modal popups on Windows for this process and child processes.
#[cfg(windows)]
pub fn suppress_windows_error_dialogs() {
    const MODE: u32 = 0x0001 | 0x0002 | 0x8000;
    unsafe extern "system" {
        fn SetErrorMode(uMode: u32) -> u32;
    }
    unsafe {
        SetErrorMode(MODE);
    }
}

/// No-op on non-Windows platforms.
#[cfg(not(windows))]
pub fn suppress_windows_error_dialogs() {}
