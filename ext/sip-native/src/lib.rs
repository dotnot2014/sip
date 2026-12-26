#![recursion_limit = "256"]
/**
 * [INPUT]: subtitle_import 解析 SRT/VTT/LRC 字幕文件。app_icons 提供桌面图标选择。book_source 解析用户导入的书源。article_vision 为文章问答准备图片。pinterest 解析公开画板，桌面独占登录画板列表。voice_rpc 提供桌面听写。book_ocr 提供扫描页识别。everyinfra 提供 EveryInfra 数据与检索统一引擎。article_media 统一正文与订阅的直链视频和清晰图片。reading_preferences 统一三处选文偏好。reading_profile 和 recommend_terms 共建阅读画像。ai_notes 为三个伴读入口提供笔记提炼。macOS 用 NSEvent 读取鼠标位置。book_fonts 保存字体副本。font_catalog 提供开源字体预览与添加。book_import 统一书架入库。build.rs 传入打包版本。rss_xml 隔离订阅重试。desktop_process 创建无控制台的后台进程。windows_webview 负责离屏任务的 STA 生命周期。desktop_release 读取正式版 Windows 安装包信息。desktop_files 统一路径、定位和文章回收。rss_bookmarks 持久化预览收藏。episode_query 读取节目列表。media_titles 缓存节目标题。rss_fts 维护全文索引。测试构建注入 recommendation_tests、test_state、media_request_tests、knowledge_search_tests 和 rss_scale_tests。rss_unsubscribe 统一订阅移除与保留规则。epub_digest 提供跨栏目/音视频混编 EPUB 3 电子书与极简排印封面打包。library_transfer 提供 16 格式稍后阅读自动识别迁移与全库主权 ZIP 备份。video_gen 编排导演、素材研究、原生渲染和交付。briefing_audio_export 提供每日早报多段音频拼接、静音留白、EBU R128 响度均衡、章节元数据与 MP3/M4A 导出。card_ai 提供卡片 AI 提炼与容错解析。system_fonts 扫描并缓存本机已安装字体供原生界面与电子书安全加载。study 接入精听。shadow_rpc 接入跟读打分。pdf_export 提供原生 A4 PDF 导出。http_client 提供动态代理客户端。transcript_history 保存上一版。cohere_worker 读取暂停标记（macOS arm64 / Windows x64）。SubCast worker_main 解码音频并执行 Whisper。social_filter 提供非 AI NSFW 与垃圾小号过滤。weibo 提供微博登录校验、长文展开、超话、关注导入、搜索与单条剪藏。zhihu 提供知乎登录校验、懒图/外链归一、答主与专栏混排、关注与专栏导入、全站搜索及单篇剪藏。xiaohongshu 提供小红书 WKWebView 串行限流引擎、15 分钟风控熔断、xsec_token 缓存、博主搜索、主页笔记流与单篇按需水合。depends on nsh_core::prelude::*, router::dispatch
 * [OUTPUT]: browser_reading 连接浏览器选句、剪藏与续读。APP_VERSION 为 MCP、CLI 和诊断共用的应用版本。转写子进程在窗口创建前退出。SipEngine.request 异步分发业务。shortcutPointer 仅供桌面提示选屏。
 * [POS]: Crate root of ext/sip-native registered via #[native_module("sip-native")]
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#[cfg(test)]
mod test_state;
#[cfg(test)]
mod media_request_tests;
#[cfg(test)]
mod knowledge_search_tests;
#[cfg(test)]
mod rss_scale_tests;
mod activity_history;
mod app_icons;
mod ai_card_state;
mod ai_memory;
mod ai_notes;
pub mod ambient_brain;
mod app_sync;
mod article_media;
mod article_vision;
#[cfg(test)]
mod article_media_tests;
pub mod bilibili;
pub mod ted;
pub mod book_ai;
pub mod book_db;
pub mod book_discovery;
pub mod book_extract;
mod book_import;
mod book_fonts;
mod book_kindle_smtp;
mod book_meta;
mod book_ocr;
mod book_plugins;
mod book_read_along;
mod book_server;
pub mod book_source;
mod book_tools;
mod book_webdav;
#[cfg(any(
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "windows", target_arch = "x86_64")
))]
pub mod cohere_worker;
pub mod cohere;
pub mod http_client;
mod image_gen;
mod pdf_export;
mod pdf_layout_model;
mod shadow_rpc;
mod voice_rpc;
mod video_audio;
mod video_gen;
mod video_editor;
mod video_research;
#[cfg(target_os="macos")]
mod video_studio;
mod video_delivery;
mod video_captions;
mod video_prompt;
mod video_stage_runtime;
mod transcript_history;
mod subtitle_import;
mod study;
mod transcription;
mod reading_cache;
mod card_ai;
mod card_art;
pub mod cards;
pub mod capabilities;
pub mod diagnostics;
pub const APP_VERSION: &str = env!("SIP_APP_VERSION");
pub mod quote_poster;
mod browser_reading;
pub mod discovery;
pub mod everyinfra;
mod english_study;
pub mod epub_digest;
mod font_assets;
mod font_catalog;
mod generic_media;
mod hackerbooks;
pub mod hn;
pub mod hn_discussion;
mod kindle_sync;
pub mod knowledge;
pub mod learning_assistant;
mod library_transfer;
mod local_media;
mod mcp_handlers;
mod mcp_omni;
pub mod mcp_server;
pub mod origin_guard;
pub mod rearview;
#[cfg(test)]
mod perf_baseline;
pub mod media;
mod media_titles;
mod episode_query;
pub mod media_save;
mod models_catalog;
mod obsidian_db;
pub mod obsidian_source;
mod query_dsl;
pub mod readability;
mod recommend_pool;
#[cfg(test)]
mod recommendation_tests;
mod reading_preferences;
mod reading_profile;
mod recommend_terms;
mod recommender;
mod stream_ranker;
pub mod daily_briefing;
mod briefing_audio_export;
mod briefing_video;
pub mod router;
pub mod show_history;
pub mod rss_api;
pub mod rss_db;
mod rss_bookmarks;
mod rss_fts;
mod rss_xml;
mod rss_unsubscribe;
mod pinterest;
pub mod social;
pub mod social_discover;
mod social_filter;
pub mod stats;
mod weibo;
pub mod wechat_mp;
mod weread_policy;
pub mod state;
mod desktop_files;
mod desktop_process;
mod desktop_release;
mod system_fonts;
pub mod walk_translation;
pub mod web_archive;
pub mod web_clipper;
mod webdav_client;
pub mod weread_sync;
mod weread_upload;
pub mod youtube;
#[cfg(target_os = "windows")]
mod windows_cookies;
#[cfg(windows)]
mod windows_webview;
#[cfg(windows)]
mod windows_reader;
mod wk_cookies;
mod word_atlas;
pub mod x_bookmarks;
mod x_client;
mod x_sync_sources;
mod xiaohongshu;
mod zhihu;

use nsh_core::prelude::*;

/// Unified native Rust backend for Sip (细品): RSS, SubCast Video/Podcast, ASR Transcription, and AI Learning.
#[module]
pub struct SipEngine;

#[module]
impl SipEngine {
    /// 仅在触发快捷键时取一次位置。AppKit 以主屏左下为原点，NSH 以左上为原点。
    pub fn shortcut_pointer(primary_height: f64) -> Vec<f64> {
        #[cfg(target_os = "macos")]
        {
            let point = objc2_app_kit::NSEvent::mouseLocation();
            vec![point.x, primary_height - point.y]
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = primary_height;
            Vec::new()
        }
    }

    /// Dispatches a JSON-RPC request off the UI thread and returns the JSON response string.
    pub async fn request(route: String, body: String) -> Result<String, String> {
        blocking(move || {
            // 麦克风不接入 CLI、MCP 和回环 HTTP 使用的通用路由。
            if route == "/social/pinterest-boards" {
                state::SipState::global()
                    .and_then(|state| state.rt.block_on(pinterest::my_subscriptions(&state)))
            } else if route.starts_with("/app-icons/") {
                app_icons::dispatch(&route, &body)
            } else if route.starts_with("/voice/") {
                voice_rpc::dispatch(&route, &body)
            } else {
                router::dispatch(&route, &body)
            }
            .map_err(|e| format!("{e:#}"))
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

#[native_module("sip-native")]
fn native(registry: &mut Registry) {
    // SubCast 用当前可执行文件隔离解码和 Whisper。子进程不启动 UI。
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--asr-worker")) {
        let params: Vec<_> = args.map(|v| v.to_string_lossy().into_owned()).collect();
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        ))]
        if let [audio, model, lang, marker] = params.as_slice() {
            if std::path::Path::new(model).file_name()==Some(std::ffi::OsStr::new(cohere::FILE)) {
                std::process::exit(cohere_worker::main(audio, model, lang, marker));
            }
        }
        std::process::exit(subcast_core::asr::worker_main(&params));
    }
    registry.module::<SipEngine>();
}
