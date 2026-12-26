/**
 * [INPUT]: wechat_mp 统一公众号链接。rss_fts 升级并维护全文索引键。rss_unsubscribe 在单个事务内移除订阅和普通缓存。depends on rusqlite::{Connection, params}, crate::discovery::lookup_bestblogs_wechat_for_legacy_t5t6, serde, serde_json, chrono
 * [OUTPUT]: 改色按独立时间戳同步，保留批注和线型。支持轻量两级分组（`feed_folder_parents`、严格封顶两层、`create_feed_folder_with_parent`/`set_feed_folder_parent`/`folder_and_descendants`、同级上移下移、重命名级联与删除自动提升子分组，以及父分组文章聚合查询）。批量映射文章标题和来源。同毫秒反馈按行号倒排。迁移合并公众号重复文章和阅读记录。摘要刷新保留全文。音频随听字幕单独保存，旧设置默认开启。简报独立按文章 ID 查询与写入。混合文字中的英文字母忽略大小写。检索字面量并转义通配符。重复同步内容相同时只更新抓取时间。最新列表按末行 ID 续读。先筛选有效划线再分页。单源统计仅读取该源。批量已读区分文章 ID 和订阅源 ID。目录检查与名称查询跳过未读聚合。已退订源的保留文章不再混入订阅流。提供 `list_articles_paged` 偏移分页、记忆闪电多池召回（`AmbientArticleCandidate`/`recall_ambient_article_candidates`，含剪藏/收藏/剔除批量已读后的真实已读/库内延伸）与持久缓存/忽略表（`ambient_recall_cache`/`ambient_dismissed`）、旧 `rss.t5t6.com` 微信公众号订阅自动迁移至 BestBlogs 源及 `FTS5 trigram + 零分配 INSTR/LIKE 正文与作者融合召回`（覆盖 1–2 字中文短词、英文缩写与中英混合检索）。支持精选源本地别名/跨模态分组/订阅态覆盖与公众号目录默认收敛、节目自定义名称与批量更新（含事务删除、恢复与批量标已读）、侧栏排序模式与展开记忆（`sidebarSortMode`/`sidebarExpandedFolders`）、任意订阅桶手动排序（`subscription_order`）与拖拽重排（`reorder_feed_folders`）以及订阅入库时间/内容活跃度聚合。支持社交动态与学习统计开关、动态元字段、study_pulse 与 hn_discussions 讨论缓存表。阅读状态和收藏独立保存，保留历史数据表。 保存频道倍速、精读语速。按名称移动现有分组，保留订阅关系。exports RssDb, HnDiscussionRow and core RSS domain models (PersonalFeed, QiaomuSource, RssArticle, SipSettings 含海报与 HN 双轨默认值)
 * [POS]: 单篇详情只读补齐旧网页视频。全文回填核对原文链接（含浏览器扩展按链接回填 `backfill_article_fulltext_by_link`）。仅为订阅补齐缺失的视频和封面。文章入库与 rss_bookmarks 共用事务。收藏按保存时间续页。订阅流隐藏未订阅的预览。正式订阅同时接管预览的来源编号与类型。为网页划线提供有效网址索引。提供本地订阅、文章、已读、标注与偏好存储。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::Result;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

pub const FEATURED_WECHAT_IDS: &[&str] = &[
    "wechat-qiaomu",
    "wechat-agentju",
    "wechat-cyberzen",
    "wechat-kazike",
    "wechat-latepost",
    "wechat-xinzhiyuan",
    "wechat-elsewhere",
    "wechat-zangai",
    "wechat-bestblogs-1c3e3571b1627d23ee9c64521a0b0a41d3fe2987",
    "wechat-bestblogs-9645a69180041ff935c458753174fa8bc2061295",
];

pub fn default_qiaomu_subscribed(id: &str, divider: &str) -> bool {
    if divider != "微信公众号" {
        return true;
    }
    FEATURED_WECHAT_IDS.contains(&id)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QiaomuSource {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub original_name: String,
    #[serde(default)]
    pub custom_name: String,
    #[serde(default)]
    pub group_name: String,
    pub category: String,
    #[serde(default)]
    pub description: String,
    pub site_url: Option<String>,
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub subscribed: bool,
    pub divider: String,
    #[serde(default)]
    pub unread_count: i64,
    #[serde(default)]
    pub latest_published_ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PersonalFeed {
    pub id: String,
    pub title: String,
    pub url: String,
    pub group_name: String,
    pub site_url: Option<String>,
    pub updated_at: i64,
    pub last_error: Option<String>,
    pub unread_count: i64,
    #[serde(default = "default_feed_kind")]
    pub feed_kind: String,
    #[serde(default)]
    pub platform: String,
    #[serde(default)]
    pub handle: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub article_count: i64,
    #[serde(default)]
    pub latest_published_ts: i64,
}

impl Default for PersonalFeed {
    fn default() -> Self {
        Self {
            id: String::new(),
            title: String::new(),
            url: String::new(),
            group_name: String::new(),
            site_url: None,
            updated_at: 0,
            last_error: None,
            unread_count: 0,
            feed_kind: default_feed_kind(),
            platform: String::new(),
            handle: String::new(),
            avatar_url: None,
            created_at: 0,
            article_count: 0,
            latest_published_ts: 0,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RssArticle {
    pub id: String,
    pub source_id: String,
    pub source_name: String,
    /// "qiaomu" | "personal" | "obsidian"
    pub origin: String,
    pub title: String,
    pub title_zh: Option<String>,
    pub summary: String,
    pub link: String,
    pub image: Option<String>,
    pub audio_url: Option<String>,
    pub video_url: Option<String>,
    pub published: Option<String>,
    pub published_ts: i64,
    pub content_html: Option<String>,
    pub rewrite_title: Option<String>,
    pub rewrite_body: Option<String>,
    pub translation_md: Option<String>,
    pub is_read: bool,
    pub is_bookmarked: bool,
    pub has_rewrite: bool,
    pub has_translation: bool,
    #[serde(default)]
    pub local_path: Option<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub doc_note: Option<String>,
    #[serde(default)]
    pub triage_status: String,
    #[serde(default)]
    pub reading_minutes: i32,
    #[serde(default)]
    pub highlight_count: i64,
    #[serde(default)]
    pub social_meta_json: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BehaviorEvent {
    pub id: i64,
    pub item_id: String,
    pub item_kind: String,
    pub source_id: String,
    pub event_type: String,
    pub value: f64,
    pub meta_text: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmbientArticleCandidate {
    pub article: RssArticle,
    /// "clip" | "bookmark" | "read_article" | "extension_article"
    pub memory_kind: String,
    pub activity_ts: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightItem {
    pub id: String,
    /// "article" | "media" | "book" | "obsidian" | "web_clip" | "weread"
    pub source_kind: String,
    pub source_id: String,
    pub source_title: String,
    pub source_author: String,
    pub source_url: String,
    pub quote_orig: String,
    pub quote_zh: String,
    pub note: String,
    pub time_label: String,
    pub timestamp_sec: Option<f64>,
    pub created_at: i64,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub anchor_json: String,
    #[serde(default)]
    pub position_order: f64,
    #[serde(default)]
    pub external_id: String,
    #[serde(default)]
    pub color_updated_at: i64,
}

fn default_true() -> bool { true }
fn default_feed_kind() -> String { "rss".to_string() }
fn default_rss_origin() -> String { "https://rss.qiaomu.ai".to_string() }
fn default_hn_origin() -> String { "https://hn.qiaomu.ai".to_string() }
fn default_hn_source_mode() -> String { "hybrid".to_string() }
fn default_font_family() -> String { "LXGW WenKai".to_string() }
fn default_font_size() -> i32 { 17 }
fn default_line_height() -> f64 { 1.85 }
fn default_max_width() -> i32 { 740 }
fn default_list_density() -> String { "comfortable".to_string() }
fn default_subtitle_mode() -> String { "bilingual".to_string() }
fn default_subtitle_order() -> String { "zh-first".to_string() }
fn default_bilingual_mode() -> String { "bilingual".to_string() }
fn default_bilingual_order() -> String { "orig-first".to_string() }
fn default_bilingual_style() -> String { "subtle".to_string() }
fn default_bilingual_translate_style() -> String { "standard".to_string() }
fn default_english_level() -> String { "off".to_string() }
fn default_media_layout() -> String { "side".to_string() }
fn default_subtitle_font_size() -> i32 { 15 }
fn default_sidebar_width() -> i32 { 226 }
fn default_stream_width() -> i32 { 320 }
fn default_media_panel_width() -> i32 { 420 }
fn default_inspector_width() -> i32 { 330 }
fn default_social_view_mode() -> String { "split".to_string() }
fn default_theme_id() -> String { "frost-amber".to_string() }
fn default_color_mode() -> String { "system".to_string() }
fn default_social_sidebar_view() -> String { "people".to_string() }
fn default_sidebar_sort_mode() -> String { "manual".to_string() }
fn default_sidebar_sub_grouping() -> String { "flat".to_string() }
fn default_stream_sort_mode() -> String { "latest".to_string() }
fn default_auto() -> String { "auto".to_string() }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletedArticleSnapshot {
    pub id: String,
    pub source_id: String,
    pub source_name: String,
    pub origin: String,
    pub title: String,
    pub title_zh: Option<String>,
    pub summary: String,
    pub link: String,
    pub image: Option<String>,
    pub audio_url: Option<String>,
    pub video_url: Option<String>,
    pub published: Option<String>,
    pub published_ts: i64,
    pub content_html: Option<String>,
    pub rewrite_title: Option<String>,
    pub rewrite_body: Option<String>,
    pub translation_md: Option<String>,
    pub fetched_at: i64,
    pub social_meta_json: Option<String>,
    #[serde(default)]
    pub read_at: Option<i64>,
    #[serde(default)]
    pub bookmark_saved_at: Option<i64>,
    #[serde(default)]
    pub bookmark_note: Option<String>,
    #[serde(default)]
    pub meta_local_path: Option<String>,
    #[serde(default)]
    pub meta_labels_json: Option<String>,
    #[serde(default)]
    pub meta_doc_note: Option<String>,
    #[serde(default)]
    pub meta_triage_status: Option<String>,
    #[serde(default)]
    pub meta_reading_minutes: Option<i64>,
    #[serde(default)]
    pub meta_content_hash: Option<String>,
    #[serde(default)]
    pub meta_updated_at: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GlobalShortcutConfig {
    #[serde(default)]
    pub shortcut: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SipSettings {
    #[serde(default = "default_rss_origin")]
    pub rss_origin: String,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default)]
    pub english_font_family: String,
    #[serde(default)]
    pub english_font_size_offset: i32,
    #[serde(default = "default_font_size")]
    pub font_size: i32,
    #[serde(default = "default_line_height")]
    pub line_height: f64,
    #[serde(default = "default_max_width")]
    pub max_width: i32,
    #[serde(default = "default_true")]
    pub show_images: bool,
    // Customizable Sidebar Sections
    #[serde(default = "default_true")]
    pub show_discover: bool,
    #[serde(default = "default_true")]
    pub show_for_you: bool,
    #[serde(default = "default_true")]
    pub show_assistant: bool,
    #[serde(default = "default_true")]
    pub show_walk: bool,
    #[serde(default = "default_true")]
    pub show_featured: bool,
    #[serde(default = "default_true")]
    pub show_bookshelf: bool,
    #[serde(default = "default_true")]
    pub show_clips: bool,
    #[serde(default = "default_true")]
    pub show_saved: bool,
    #[serde(default = "default_true")]
    pub show_highlights: bool,
    #[serde(default = "default_true")]
    pub show_vocab: bool,
    #[serde(default = "default_true")]
    pub show_social: bool,
    #[serde(default = "default_true")]
    pub show_stats: bool,
    #[serde(default = "default_true")]
    pub show_all_subs: bool,
    #[serde(default = "default_auto")]
    pub show_link_imports: String,
    #[serde(default = "default_auto")]
    pub show_local_files: String,
    #[serde(default = "default_true")]
    pub show_qiaomu_collection: bool,
    #[serde(default)]
    pub show_hn: Option<bool>,
    #[serde(default = "default_social_view_mode")]
    pub social_view_mode: String,
    #[serde(default)]
    pub wechat_bridge_base_url: String,
    // Customizable Stream List Display
    #[serde(default = "default_list_density")]
    pub list_density: String,
    #[serde(default = "default_true")]
    pub show_thumbnails: bool,
    #[serde(default = "default_true")]
    pub show_summary: bool,
    // Customizable SubCast Media & Bilingual Subtitle Preferences
    #[serde(default = "default_subtitle_mode")]
    pub subtitle_mode: String,
    #[serde(default = "default_subtitle_order")]
    pub subtitle_order: String,
    #[serde(default = "default_media_layout")]
    pub media_layout: String,
    #[serde(default = "default_subtitle_font_size")]
    pub subtitle_font_size: i32,
    #[serde(default = "default_true")]
    pub video_subtitle_overlay: bool,
    #[serde(default = "default_true")]
    pub audio_subtitles: bool,
    // Customizable Resizable Pane Widths
    #[serde(default = "default_sidebar_width")]
    pub sidebar_width: i32,
    #[serde(default = "default_stream_width")]
    pub stream_width: i32,
    #[serde(default = "default_media_panel_width")]
    pub media_panel_width: i32,
    #[serde(default = "default_inspector_width")]
    pub inspector_width: i32,
    // First-run onboarding completion flag
    #[serde(default)]
    pub onboarding_completed: bool,
    // AI & Background Auto-Generation Preferences
    #[serde(default)]
    pub auto_generate_cards: bool,
    #[serde(default)]
    pub auto_generate_deep: bool,
    #[serde(default)]
    pub auto_generate_guide: bool,
    #[serde(default = "default_true")]
    pub auto_translate_subtitles: bool,
    #[serde(default = "default_true")]
    pub auto_translate_titles: bool,
    #[serde(default = "default_true")]
    pub auto_bilingual: bool,
    #[serde(default = "default_bilingual_mode")]
    pub bilingual_default_mode: String,
    #[serde(default = "default_bilingual_order")]
    pub bilingual_order: String,
    #[serde(default = "default_bilingual_style")]
    pub bilingual_style: String,
    #[serde(default = "default_bilingual_translate_style")]
    pub bilingual_translate_style: String,
    #[serde(default = "default_english_level")]
    pub english_level: String,
    #[serde(default = "default_true")]
    pub auto_fetch_subtitles: bool,
    #[serde(default)]
    pub poster_auto_save: bool,
    #[serde(default = "default_true")]
    pub poster_show_logo: bool,
    #[serde(default)]
    pub poster_directory: String,
    #[serde(default)]
    pub clip_folder_path: String,
    #[serde(default)]
    pub poster_ratio: String,
    #[serde(default)]
    pub show_rates: std::collections::BTreeMap<String, f64>,
    #[serde(default)]
    pub read_rate: Option<f64>,
    #[serde(default = "default_theme_id")]
    pub theme_id: String,
    #[serde(default = "default_color_mode")]
    pub color_mode: String,
    #[serde(default = "default_ui_language")]
    pub ui_language: String,
    #[serde(default = "default_ui_font_preset")]
    pub ui_font_preset: String,
    #[serde(default)]
    pub ui_font_zh: String,
    #[serde(default)]
    pub ui_font_en: String,
    #[serde(default)]
    pub ui_font_mono: String,
    #[serde(default = "default_ui_font_scale")]
    pub ui_font_scale: f64,
    #[serde(default = "default_true")]
    pub audio_subtitles_show_next: bool,
    #[serde(default = "default_social_sidebar_view")]
    pub social_sidebar_view: String,
    #[serde(default)]
    pub social_original_only: bool,
    #[serde(default)]
    pub muted_social_feed_ids: Vec<String>,
    #[serde(default = "default_true")]
    pub show_x_bookmarks: bool,
    #[serde(default = "default_hn_origin")]
    pub hn_origin: String,
    #[serde(default = "default_hn_source_mode")]
    pub hn_source_mode: String,
    #[serde(default = "default_sidebar_sort_mode")]
    pub sidebar_sort_mode: String,
    #[serde(default = "default_stream_sort_mode")]
    pub stream_sort_mode: String,
    #[serde(default)]
    pub sidebar_expanded_folders: Vec<String>,
    #[serde(default)]
    pub sidebar_pinned_keys: Vec<String>,
    #[serde(default)]
    pub sidebar_hidden_keys: Vec<String>,
    #[serde(default = "default_sidebar_sub_grouping")]
    pub sidebar_sub_grouping: String,
    #[serde(default)]
    pub card_aspect_ratio: Option<String>,
    #[serde(default)]
    pub card_target_count: Option<u32>,
    #[serde(default)]
    pub card_brand_mode: Option<String>,
    #[serde(default)]
    pub card_brand_text: String,
    #[serde(default)]
    pub ai_memory_markdown: String,
    #[serde(default)]
    pub dismissed_tips: Vec<String>,
    #[serde(default = "default_true")]
    pub prefetch_enabled: bool,
    #[serde(default = "default_true")]
    pub global_clip_enabled: bool,
    #[serde(default = "default_global_clip_shortcut")]
    pub global_clip_shortcut: String,
    #[serde(default = "default_true")]
    pub global_shortcuts_enabled: bool,
    #[serde(default)]
    pub global_shortcuts: std::collections::BTreeMap<String, GlobalShortcutConfig>,
    #[serde(default)]
    pub reading_focus_shortcut: Option<String>,
}

fn default_global_clip_shortcut() -> String {
    "mod+alt+o".to_string()
}

fn default_ui_language() -> String {
    "system".to_string()
}

fn default_ui_font_preset() -> String {
    "modern".to_string()
}

fn default_ui_font_scale() -> f64 {
    1.0
}

impl Default for SipSettings {
    fn default() -> Self {
        Self {
            rss_origin: default_rss_origin(),
            font_family: default_font_family(),
            english_font_family: String::new(),
            english_font_size_offset: 0,
            font_size: default_font_size(),
            line_height: default_line_height(),
            max_width: default_max_width(),
            show_images: true,
            show_discover: true,
            show_for_you: true,
            show_assistant: true,
            show_walk: true,
            show_featured: true,
            show_bookshelf: true,
            show_clips: true,
            show_saved: true,
            show_highlights: true,
            show_vocab: true,
            show_social: true,
            show_stats: true,
            show_all_subs: true,
            show_link_imports: default_auto(),
            show_local_files: default_auto(),
            show_qiaomu_collection: true,
            show_hn: None,
            social_view_mode: default_social_view_mode(),
            wechat_bridge_base_url: String::new(),
            list_density: default_list_density(),
            show_thumbnails: true,
            show_summary: true,
            subtitle_mode: default_subtitle_mode(),
            subtitle_order: default_subtitle_order(),
            media_layout: default_media_layout(),
            subtitle_font_size: default_subtitle_font_size(),
            video_subtitle_overlay: true,
            audio_subtitles: true,
            sidebar_width: default_sidebar_width(),
            stream_width: default_stream_width(),
            media_panel_width: default_media_panel_width(),
            inspector_width: default_inspector_width(),
            onboarding_completed: false,
            auto_generate_cards: false,
            auto_generate_deep: false,
            auto_generate_guide: false,
            auto_translate_subtitles: true,
            auto_translate_titles: true,
            auto_bilingual: true,
            bilingual_default_mode: default_bilingual_mode(),
            bilingual_order: default_bilingual_order(),
            bilingual_style: default_bilingual_style(),
            bilingual_translate_style: default_bilingual_translate_style(),
            english_level: default_english_level(),
            auto_fetch_subtitles: true,
            poster_auto_save: false,
            poster_show_logo: true,
            poster_directory: String::new(),
            clip_folder_path: String::new(),
            poster_ratio: "3:4".into(),
            show_rates: Default::default(),
            read_rate: None,
            theme_id: default_theme_id(),
            color_mode: default_color_mode(),
            ui_language: default_ui_language(),
            ui_font_preset: default_ui_font_preset(),
            ui_font_zh: String::new(),
            ui_font_en: String::new(),
            ui_font_mono: String::new(),
            ui_font_scale: default_ui_font_scale(),
            audio_subtitles_show_next: true,
            social_sidebar_view: default_social_sidebar_view(),
            social_original_only: false,
            muted_social_feed_ids: Vec::new(),
            show_x_bookmarks: true,
            hn_origin: default_hn_origin(),
            hn_source_mode: default_hn_source_mode(),
            sidebar_sort_mode: default_sidebar_sort_mode(),
            stream_sort_mode: default_stream_sort_mode(),
            sidebar_expanded_folders: Vec::new(),
            sidebar_pinned_keys: Vec::new(),
            sidebar_hidden_keys: Vec::new(),
            sidebar_sub_grouping: default_sidebar_sub_grouping(),
            card_aspect_ratio: None,
            card_target_count: None,
            card_brand_mode: None,
            card_brand_text: String::new(),
            ai_memory_markdown: String::new(),
            dismissed_tips: Vec::new(),
            prefetch_enabled: true,
            global_clip_enabled: true,
            global_clip_shortcut: default_global_clip_shortcut(),
            global_shortcuts_enabled: true,
            global_shortcuts: std::collections::BTreeMap::new(),
            reading_focus_shortcut: None,
        }
    }
}

#[cfg(test)]
pub fn split_fts_and_short_tokens(q: &str) -> (Option<String>, Vec<String>) {
    let mut fts_tokens: Vec<String> = Vec::new();
    let mut short_tokens: Vec<String> = Vec::new();
    for raw in q.split_whitespace().map(str::trim).filter(|s| !s.is_empty()) {
        if raw.chars().count() >= 3 {
            fts_tokens.push(format!("\"{}\"", raw.replace('"', "\"\"")));
        } else {
            short_tokens.push(raw.to_string());
        }
    }
    let fts_query = if fts_tokens.is_empty() {
        None
    } else {
        Some(fts_tokens.join(" AND "))
    };
    (fts_query, short_tokens)
}

#[cfg(test)]
pub fn build_fts5_trigram_query(q: &str) -> Option<String> {
    let (fts_q, short) = split_fts_and_short_tokens(q);
    if short.is_empty() {
        fts_q
    } else {
        None
    }
}

// 搜索框中的 % 和 _ 是文字。保留 LIKE 的 ASCII 大小写匹配。
fn literal_pattern(token: &str) -> String {
    let literal = token.replace('!', "!!").replace('%', "!%").replace('_', "!_");
    format!("%{literal}%")
}

// 表达式仅由下方固定列名组成。用户输入一律经参数传递。
fn append_literal_matches(
    sql: &mut String,
    bind: &mut Vec<String>,
    token: &str,
    columns: &[&str],
) {
    let pattern = token.bytes().any(|b| b.is_ascii_alphabetic()).then(|| literal_pattern(token));
    for (index, column) in columns.iter().enumerate() {
        if index != 0 {
            sql.push_str(" OR ");
        }
        if let Some(pattern) = &pattern {
            sql.push_str(column);
            sql.push_str(" LIKE ? ESCAPE '!'");
            bind.push(pattern.clone());
        } else {
            // 只判断是否命中。大段 UTF-8 正文按字节匹配，跳过字符位置计算。
            if matches!(*column, "a.content_html" | "a.rewrite_body" | "a.translation_md") {
                sql.push_str(&format!("INSTR(CAST({column} AS BLOB), CAST(? AS BLOB))>0"));
            } else {
                sql.push_str(&format!("INSTR({column}, ?)>0"));
            }
            bind.push(token.to_owned());
        }
    }
}

fn append_article_body_and_meta_fallback(sql: &mut String, bind: &mut Vec<String>, token: &str) {
    append_literal_matches(sql, bind, token, &[
        "a.content_html", "a.rewrite_title", "a.rewrite_body", "a.translation_md",
        "COALESCE(NULLIF(qs.custom_name,''), pf.title, os.name, qs.name)",
        "am.labels_json", "am.doc_note",
    ]);
}

fn append_article_short_token_clause(sql: &mut String, bind: &mut Vec<String>, token: &str) {
    sql.push_str(" AND (");
    append_literal_matches(sql, bind, token, &["a.title", "a.title_zh", "a.summary", "a.source_name"]);
    sql.push_str(" OR ");
    append_article_body_and_meta_fallback(sql, bind, token);
    sql.push(')');
}

fn append_highlight_short_token_clause(sql: &mut String, bind: &mut Vec<String>, token: &str) {
    sql.push_str(" AND (");
    append_literal_matches(sql, bind, token, &[
        "quote_orig", "quote_zh", "note", "source_title", "source_author", "tags_json",
    ]);
    sql.push(')');
}

#[path = "rss_briefing.rs"]
mod briefing;

pub struct RssDb {
    conn: Connection,
}

pub(crate) fn sanitize_folder_parents(
    folders: &[String],
    raw: BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    let valid: HashSet<&str> = folders.iter().map(|s| s.as_str()).collect();
    let mut filtered: BTreeMap<String, String> = BTreeMap::new();
    for (child, parent) in raw {
        let c = child.trim();
        let p = parent.trim();
        if !c.is_empty() && !p.is_empty() && c != p && valid.contains(c) && valid.contains(p) {
            filtered.insert(c.to_string(), p.to_string());
        }
    }
    let child_keys: HashSet<String> = filtered.keys().cloned().collect();
    filtered.retain(|_, parent| !child_keys.contains(parent));
    filtered
}

fn folder_parents_json(map: &BTreeMap<String, String>) -> Result<String> {
    Ok(serde_json::to_string(map)?)
}

impl RssDb {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(10))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "cache_size", -32000_i64)?;
        conn.pragma_update(None, "mmap_size", 134_217_728_i64)?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS qiaomu_sources (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT '',
                site_url TEXT,
                enabled INTEGER NOT NULL DEFAULT 1,
                divider TEXT NOT NULL DEFAULT '博客与资讯',
                updated_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS personal_feeds (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                url TEXT NOT NULL UNIQUE,
                group_name TEXT NOT NULL DEFAULT '',
                site_url TEXT,
                updated_at INTEGER NOT NULL DEFAULT 0,
                last_error TEXT
            );
            CREATE TABLE IF NOT EXISTS articles (
                id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL,
                source_name TEXT NOT NULL DEFAULT '',
                origin TEXT NOT NULL,
                title TEXT NOT NULL,
                title_zh TEXT,
                summary TEXT NOT NULL DEFAULT '',
                link TEXT NOT NULL DEFAULT '',
                image TEXT,
                audio_url TEXT,
                video_url TEXT,
                published TEXT,
                published_ts INTEGER NOT NULL DEFAULT 0,
                content_html TEXT,
                rewrite_title TEXT,
                rewrite_body TEXT,
                translation_md TEXT,
                fetched_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_articles_origin_ts ON articles(origin, published_ts DESC);
            CREATE INDEX IF NOT EXISTS idx_articles_source_ts ON articles(source_id, published_ts DESC);
            CREATE TABLE IF NOT EXISTS read_state (
                article_id TEXT PRIMARY KEY,
                read_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS bookmarks (
                article_id TEXT PRIMARY KEY,
                saved_at INTEGER NOT NULL,
                note TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_bookmarks_saved_at ON bookmarks(saved_at);
            CREATE TABLE IF NOT EXISTS highlights (
                id TEXT PRIMARY KEY,
                source_kind TEXT NOT NULL,
                source_id TEXT NOT NULL DEFAULT '',
                source_title TEXT NOT NULL DEFAULT '',
                source_author TEXT NOT NULL DEFAULT '',
                source_url TEXT NOT NULL DEFAULT '',
                quote_orig TEXT NOT NULL DEFAULT '',
                quote_zh TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                time_label TEXT NOT NULL DEFAULT '',
                timestamp_sec REAL,
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_highlights_created ON highlights(created_at DESC);
            CREATE TABLE IF NOT EXISTS kv_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS known_words (
                lemma TEXT PRIMARY KEY,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS behavior_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                item_id TEXT NOT NULL,
                item_kind TEXT NOT NULL,
                source_id TEXT NOT NULL DEFAULT '',
                event_type TEXT NOT NULL,
                value REAL NOT NULL DEFAULT 1.0,
                meta_text TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_behavior_created ON behavior_events(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_behavior_source ON behavior_events(source_id, event_type);
            CREATE TABLE IF NOT EXISTS article_impressions (
                item_id TEXT PRIMARY KEY,
                source_id TEXT NOT NULL DEFAULT '',
                seen_count INTEGER NOT NULL DEFAULT 1,
                last_seen_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_impressions_seen ON article_impressions(last_seen_at DESC);
            CREATE TABLE IF NOT EXISTS article_meta (
                article_id TEXT PRIMARY KEY,
                local_path TEXT,
                labels_json TEXT NOT NULL DEFAULT '[]',
                doc_note TEXT NOT NULL DEFAULT '',
                triage_status TEXT NOT NULL DEFAULT '',
                reading_minutes INTEGER NOT NULL DEFAULT 0,
                content_hash TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_article_meta_path ON article_meta(local_path);
            CREATE TABLE IF NOT EXISTS obsidian_sources (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                folder_path TEXT NOT NULL UNIQUE,
                vault_root TEXT NOT NULL DEFAULT '',
                recursive INTEGER NOT NULL DEFAULT 1,
                writeback_mode TEXT NOT NULL DEFAULT 'readonly',
                enabled INTEGER NOT NULL DEFAULT 1,
                file_count INTEGER NOT NULL DEFAULT 0,
                last_scan_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS study_pulse (
                day TEXT NOT NULL,
                hour INTEGER NOT NULL,
                modality TEXT NOT NULL,
                item_id TEXT NOT NULL,
                source_id TEXT NOT NULL DEFAULT '',
                source_title TEXT NOT NULL DEFAULT '',
                item_title TEXT NOT NULL DEFAULT '',
                seconds REAL NOT NULL DEFAULT 0.0,
                foreign_flag INTEGER NOT NULL DEFAULT 0,
                translated_flag INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (day, hour, modality, item_id)
            );
            CREATE INDEX IF NOT EXISTS idx_study_pulse_day ON study_pulse(day DESC);
            CREATE TABLE IF NOT EXISTS hn_discussions (
                hn_id TEXT PRIMARY KEY,
                story_json TEXT NOT NULL,
                comments_json TEXT NOT NULL,
                translations_json TEXT NOT NULL,
                best_comments_json TEXT NOT NULL,
                article_json TEXT,
                comments_status TEXT NOT NULL DEFAULT 'ready',
                source_mode TEXT NOT NULL DEFAULT 'cloud',
                fetched_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS youtube_summaries (
                video_id TEXT PRIMARY KEY,
                summary_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS rss_sync_tombstones (
                scope TEXT NOT NULL,
                item_id TEXT NOT NULL,
                deleted_at INTEGER NOT NULL,
                PRIMARY KEY (scope, item_id)
            );
            CREATE TABLE IF NOT EXISTS ambient_recall_cache (
                article_id TEXT PRIMARY KEY,
                hydrated INTEGER NOT NULL DEFAULT 0,
                engine TEXT NOT NULL DEFAULT 'ai',
                payload_json TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS ambient_dismissed (
                article_id TEXT NOT NULL,
                target_key TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (article_id, target_key)
            );
            ",
        )?;
        crate::activity_history::ensure_schema(&conn)?;
        crate::ai_card_state::ensure_schema(&conn)?;
        // Smooth backward-compatible column migrations on highlights, personal_feeds, articles
        for ddl in [
            "ALTER TABLE highlights ADD COLUMN color TEXT NOT NULL DEFAULT 'amber'",
            "ALTER TABLE highlights ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'",
            "ALTER TABLE highlights ADD COLUMN anchor_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE personal_feeds ADD COLUMN feed_kind TEXT NOT NULL DEFAULT 'rss'",
            "ALTER TABLE personal_feeds ADD COLUMN platform TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE personal_feeds ADD COLUMN handle TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE personal_feeds ADD COLUMN avatar_url TEXT",
            "ALTER TABLE personal_feeds ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE articles ADD COLUMN social_meta_json TEXT",
            "ALTER TABLE highlights ADD COLUMN position_order REAL NOT NULL DEFAULT 0",
            "ALTER TABLE highlights ADD COLUMN external_id TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE highlights ADD COLUMN deleted_at INTEGER",
            "ALTER TABLE highlights ADD COLUMN color_updated_at INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE qiaomu_sources ADD COLUMN custom_name TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE qiaomu_sources ADD COLUMN group_name TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE qiaomu_sources ADD COLUMN subscribed INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE obsidian_sources ADD COLUMN group_name TEXT NOT NULL DEFAULT ''",
        ] {
            let _ = conn.execute(ddl, []);
        }
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_highlights_external_id ON highlights(external_id)",
            [],
        );
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_highlights_source_pos ON highlights(source_id, position_order ASC, created_at ASC)",
            [],
        );
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_articles_ts ON articles(published_ts DESC, fetched_at DESC)",
            [],
        );
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_articles_origin_source_ts ON articles(origin, source_id, published_ts DESC)",
            [],
        );
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_highlights_active_kind_source ON highlights(source_kind, source_id) WHERE deleted_at IS NULL",
            [],
        );
        // 与 browser_reading 的网址范围查询共用表达式。兼容含前导空白的旧摘录。
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_highlights_active_url ON highlights(
                ltrim(source_url,char(9,10,11,12,13,32)) COLLATE NOCASE
             ) WHERE deleted_at IS NULL AND source_url<>''",
            [],
        );
        let mut db = Self { conn };
        crate::rss_fts::install(&db.conn)?;
        let _ = db.migrate_clean_highlight_colors();
        let _ = db.migrate_qiaomu_wechat_opt_in();
        let _ = db.migrate_legacy_t5t6_wechat_feeds();
        const WECHAT_DEDUP: &str = "wechat_article_dedup_v1";
        if db.get_kv(WECHAT_DEDUP).as_deref() != Some("1")
            && db.migrate_dedup_wechat_articles().is_ok()
        {
            let _ = db.set_kv(WECHAT_DEDUP, "1");
        }
        // 旧版抓取器才会写入二进制正文。修复成功后，启动时跳过全库正文扫描。
        const BODY_REPAIR: &str = "readability_binary_repair_v1";
        if db.get_kv(BODY_REPAIR).as_deref() != Some("1") && db.repair_corrupted_readability_html().is_ok() {
            let _ = db.set_kv(BODY_REPAIR, "1");
        }
        Ok(db)
    }

    /// Clears corrupted `readability-page-1` bodies created before binary/image Content-Type guards.
    fn repair_corrupted_readability_html(&self) -> Result<()> {
        self.conn.execute(
            "UPDATE articles
             SET content_html = NULL
             WHERE content_html LIKE '%readability-page-1%'
               AND (length(content_html) - length(replace(content_html, ?1, ''))) >= 4",
            params!["\u{FFFD}"],
        )?;
        Ok(())
    }

    pub fn open_readonly(path: &Path) -> Result<Self> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.pragma_update(None, "query_only", "ON")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "cache_size", -16000_i64)?;
        conn.pragma_update(None, "mmap_size", 134_217_728_i64)?;
        Ok(Self { conn })
    }

    /// One-time & idempotent opt-in migration: separates curated WeChat directory (`131` opt-in sources)
    /// from the user's sidebar subscriptions by defaulting only `FEATURED_WECHAT_IDS` to `subscribed = 1`,
    /// while leaving all non-WeChat AI curated sources (`博客与资讯`, `Newsletter`, `播客`) subscribed.
    fn migrate_qiaomu_wechat_opt_in(&self) -> Result<()> {
        if self.get_kv("qiaomu_wechat_optin_migrated_v1").as_deref() == Some("1") {
            return Ok(());
        }
        let placeholders = (1..=FEATURED_WECHAT_IDS.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "UPDATE qiaomu_sources SET subscribed = 0
             WHERE divider = '微信公众号' AND id NOT IN ({placeholders})"
        );
        let param_refs: Vec<&dyn rusqlite::ToSql> = FEATURED_WECHAT_IDS
            .iter()
            .map(|id| id as &dyn rusqlite::ToSql)
            .collect();
        self.conn.execute(&sql, param_refs.as_slice())?;
        self.set_kv("qiaomu_wechat_optin_migrated_v1", "1")?;
        Ok(())
    }

    /// Idempotent migration: upgrades stale `rss.t5t6.com/weread/MP_WXS_*.xml` personal feeds
    /// to live BestBlogs WeChat RSS URLs when available, clearing stale `last_error` without
    /// violating the `personal_feeds.url` UNIQUE constraint.
    fn migrate_legacy_t5t6_wechat_feeds(&self) -> Result<()> {
        let mut stmt = self.conn.prepare(
            "SELECT id, title, url FROM personal_feeds WHERE LOWER(url) LIKE '%rss.t5t6.com/weread/mp_wxs_%'",
        )?;
        let rows: Vec<(String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .filter_map(|r| r.ok())
            .collect();
        for (id, title, url) in rows {
            let Some((_, bestblogs_url)) =
                crate::discovery::lookup_bestblogs_wechat_for_legacy_t5t6(&url, &title)
            else {
                continue;
            };
            let duplicate_exists: bool = self
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM personal_feeds WHERE url = ?1 AND id <> ?2)",
                    params![bestblogs_url, id],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0)
                != 0;
            if duplicate_exists {
                continue;
            }
            let _ = self.conn.execute(
                "UPDATE personal_feeds SET url = ?2, last_error = NULL WHERE id = ?1",
                params![id, bestblogs_url],
            );
        }
        Ok(())
    }

    /// One-time idempotent migration: merges duplicate WeChat articles caused by volatile
    /// URL params (`chksm`, `sessionid`, `scene`, `click_id`, `#rd`), re-keys `art:%` rows
    /// (and URL-hashed `local:%` rows) to canonical IDs, and migrates all side-table refs.
    fn migrate_dedup_wechat_articles(&mut self) -> Result<()> {
        struct Row {
            id: String,
            source_id: String,
            source_name: String,
            origin: String,
            title: String,
            title_zh: Option<String>,
            summary: String,
            link: String,
            image: Option<String>,
            audio_url: Option<String>,
            video_url: Option<String>,
            published: Option<String>,
            published_ts: i64,
            content_html: Option<String>,
            rewrite_title: Option<String>,
            rewrite_body: Option<String>,
            translation_md: Option<String>,
            fetched_at: i64,
            social_meta_json: Option<String>,
            is_read: bool,
            is_bookmarked: bool,
            has_meta: bool,
            highlight_cnt: i64,
        }

        let tx = self.conn.transaction()?;
        let has_later_state: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='later_state')",
                [],
                |r| r.get::<_, i64>(0),
            )
            .unwrap_or(0)
            != 0;

        let mut feed_urls: HashMap<String, String> = HashMap::new();
        {
            let mut stmt = tx.prepare("SELECT id, url FROM personal_feeds")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows.flatten() {
                feed_urls.insert(row.0, row.1);
            }
        }

        let mut groups: BTreeMap<(String, String), Vec<Row>> = BTreeMap::new();
        {
            let mut stmt = tx.prepare(
                "SELECT a.id, a.source_id, a.source_name, a.origin, a.title, a.title_zh,
                        a.summary, a.link, a.image, a.audio_url, a.video_url,
                        a.published, a.published_ts, a.content_html,
                        a.rewrite_title, a.rewrite_body, a.translation_md,
                        a.fetched_at, a.social_meta_json,
                        (rs.article_id IS NOT NULL) AS is_read,
                        (bm.article_id IS NOT NULL) AS is_bookmarked,
                        (am.article_id IS NOT NULL) AS has_meta,
                        (SELECT COUNT(*) FROM highlights h WHERE h.source_id = a.id) AS hl_cnt
                 FROM articles a
                 LEFT JOIN read_state rs ON rs.article_id = a.id
                 LEFT JOIN bookmarks bm ON bm.article_id = a.id
                 LEFT JOIN article_meta am ON am.article_id = a.id
                 WHERE a.link LIKE '%mp.weixin.qq.com%'",
            )?;
            let mapped = stmt.query_map([], |r| {
                Ok(Row {
                    id: r.get(0)?,
                    source_id: r.get(1)?,
                    source_name: r.get(2)?,
                    origin: r.get(3)?,
                    title: r.get(4)?,
                    title_zh: r.get(5)?,
                    summary: r.get(6)?,
                    link: r.get(7)?,
                    image: r.get(8)?,
                    audio_url: r.get(9)?,
                    video_url: r.get(10)?,
                    published: r.get(11)?,
                    published_ts: r.get(12)?,
                    content_html: r.get(13)?,
                    rewrite_title: r.get(14)?,
                    rewrite_body: r.get(15)?,
                    translation_md: r.get(16)?,
                    fetched_at: r.get(17)?,
                    social_meta_json: r.get(18)?,
                    is_read: r.get::<_, i64>(19)? != 0,
                    is_bookmarked: r.get::<_, i64>(20)? != 0,
                    has_meta: r.get::<_, i64>(21)? != 0,
                    highlight_cnt: r.get(22)?,
                })
            })?;
            for row in mapped.flatten() {
                let canonical = crate::wechat_mp::canonicalize_wechat_article_url(&row.link);
                groups
                    .entry((row.source_id.clone(), canonical))
                    .or_default()
                    .push(row);
            }
        }

        for ((source_id, canonical_link), mut rows) in groups {
            if rows.len() == 1 && rows[0].link == canonical_link {
                continue;
            }
            rows.sort_by_key(|r| {
                let html_len = r.content_html.as_deref().map_or(0, str::len);
                let has_ai = r.rewrite_title.is_some()
                    || r.rewrite_body.is_some()
                    || r.translation_md.is_some();
                (
                    html_len,
                    has_ai,
                    r.is_bookmarked,
                    r.has_meta,
                    r.highlight_cnt,
                    r.is_read,
                    r.fetched_at,
                )
            });
            let mut winner = rows.pop().expect("non-empty group");
            let has_art_prefix = winner.id.starts_with("art:")
                || rows.iter().any(|r| r.id.starts_with("art:"));

            let mut old_ids: Vec<String> = Vec::new();
            let mut existing_ids: HashSet<String> = HashSet::new();
            existing_ids.insert(winner.id.clone());

            for loser in rows {
                existing_ids.insert(loser.id.clone());
                if winner.title_zh.is_none() {
                    winner.title_zh = loser.title_zh;
                }
                if winner.rewrite_title.is_none() {
                    winner.rewrite_title = loser.rewrite_title;
                }
                if winner.rewrite_body.is_none() {
                    winner.rewrite_body = loser.rewrite_body;
                }
                if winner.translation_md.is_none() {
                    winner.translation_md = loser.translation_md;
                }
                if winner.image.is_none() {
                    winner.image = loser.image;
                }
                if winner.audio_url.is_none() {
                    winner.audio_url = loser.audio_url;
                }
                if winner.video_url.is_none() {
                    winner.video_url = loser.video_url;
                }
                if winner.social_meta_json.is_none() {
                    winner.social_meta_json = loser.social_meta_json;
                }
                if winner.source_name.is_empty() && !loser.source_name.is_empty() {
                    winner.source_name = loser.source_name;
                }
                if winner.summary.trim().is_empty() && !loser.summary.trim().is_empty() {
                    winner.summary = loser.summary;
                }
                if winner.published_ts == 0 && loser.published_ts > 0 {
                    winner.published_ts = loser.published_ts;
                    winner.published = loser.published;
                } else if winner.published.is_none() {
                    winner.published = loser.published;
                }
                let loser_len = loser.content_html.as_deref().map_or(0, str::len);
                let winner_len = winner.content_html.as_deref().map_or(0, str::len);
                if loser_len > winner_len {
                    winner.content_html = loser.content_html;
                }
                if loser.fetched_at > winner.fetched_at {
                    winner.fetched_at = loser.fetched_at;
                }
                old_ids.push(loser.id);
            }

            let target_id = if has_art_prefix {
                format!(
                    "art:{}",
                    crate::rss_api::sha256_short(&format!("{source_id}::{canonical_link}"))
                )
            } else if winner.id.starts_with("local:") {
                if let Some(feed_url) = feed_urls.get(&source_id) {
                    let old_expected = format!(
                        "local:{}",
                        crate::rss_api::sha256_short(&format!("{feed_url}|{}", winner.link))
                    );
                    if winner.id == old_expected {
                        format!(
                            "local:{}",
                            crate::rss_api::sha256_short(&format!("{feed_url}|{canonical_link}"))
                        )
                    } else {
                        winner.id.clone()
                    }
                } else {
                    winner.id.clone()
                }
            } else {
                winner.id.clone()
            };

            if winner.id != target_id {
                old_ids.push(winner.id.clone());
            }
            old_ids.retain(|id| id != &target_id);
            old_ids.sort();
            old_ids.dedup();

            let target_exists = existing_ids.contains(&target_id)
                || tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM articles WHERE id = ?1)",
                        params![target_id],
                        |r| r.get::<_, i64>(0),
                    )
                    .unwrap_or(0)
                    != 0;

            if target_exists {
                tx.execute(
                    "UPDATE articles SET
                        source_id = ?2,
                        source_name = ?3,
                        origin = ?4,
                        title = ?5,
                        title_zh = ?6,
                        summary = ?7,
                        link = ?8,
                        image = ?9,
                        audio_url = ?10,
                        video_url = ?11,
                        published = ?12,
                        published_ts = ?13,
                        content_html = ?14,
                        rewrite_title = ?15,
                        rewrite_body = ?16,
                        translation_md = ?17,
                        fetched_at = ?18,
                        social_meta_json = ?19
                     WHERE id = ?1",
                    params![
                        target_id,
                        winner.source_id,
                        winner.source_name,
                        winner.origin,
                        winner.title,
                        winner.title_zh,
                        winner.summary,
                        canonical_link,
                        winner.image,
                        winner.audio_url,
                        winner.video_url,
                        winner.published,
                        winner.published_ts,
                        winner.content_html,
                        winner.rewrite_title,
                        winner.rewrite_body,
                        winner.translation_md,
                        winner.fetched_at,
                        winner.social_meta_json,
                    ],
                )?;
            } else {
                tx.execute(
                    "INSERT INTO articles(
                        id, source_id, source_name, origin, title, title_zh, summary, link,
                        image, audio_url, video_url, published, published_ts,
                        content_html, rewrite_title, rewrite_body, translation_md, fetched_at,
                        social_meta_json
                     ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)",
                    params![
                        target_id,
                        winner.source_id,
                        winner.source_name,
                        winner.origin,
                        winner.title,
                        winner.title_zh,
                        winner.summary,
                        canonical_link,
                        winner.image,
                        winner.audio_url,
                        winner.video_url,
                        winner.published,
                        winner.published_ts,
                        winner.content_html,
                        winner.rewrite_title,
                        winner.rewrite_body,
                        winner.translation_md,
                        winner.fetched_at,
                        winner.social_meta_json,
                    ],
                )?;
            }

            for old_id in old_ids {
                tx.execute(
                    "INSERT INTO read_state(article_id, read_at)
                     SELECT ?2, read_at FROM read_state WHERE article_id = ?1
                     ON CONFLICT(article_id) DO UPDATE SET read_at = MAX(read_at, excluded.read_at)",
                    params![old_id, target_id],
                )?;
                tx.execute("DELETE FROM read_state WHERE article_id = ?1", params![old_id])?;

                tx.execute(
                    "INSERT INTO bookmarks(article_id, saved_at, note)
                     SELECT ?2, saved_at, note FROM bookmarks WHERE article_id = ?1
                     ON CONFLICT(article_id) DO UPDATE SET
                        saved_at = MAX(saved_at, excluded.saved_at),
                        note = COALESCE(NULLIF(bookmarks.note, ''), excluded.note)",
                    params![old_id, target_id],
                )?;
                tx.execute("DELETE FROM bookmarks WHERE article_id = ?1", params![old_id])?;

                if has_later_state {
                    tx.execute(
                        "INSERT INTO later_state(article_id, saved_at)
                         SELECT ?2, saved_at FROM later_state WHERE article_id = ?1
                         ON CONFLICT(article_id) DO UPDATE SET saved_at = MAX(saved_at, excluded.saved_at)",
                        params![old_id, target_id],
                    )?;
                    tx.execute("DELETE FROM later_state WHERE article_id = ?1", params![old_id])?;
                }

                tx.execute(
                    "INSERT OR IGNORE INTO article_meta(
                        article_id, local_path, labels_json, doc_note, triage_status,
                        reading_minutes, content_hash, updated_at
                     )
                     SELECT ?2, local_path, labels_json, doc_note, triage_status,
                            reading_minutes, content_hash, updated_at
                     FROM article_meta WHERE article_id = ?1",
                    params![old_id, target_id],
                )?;
                tx.execute("DELETE FROM article_meta WHERE article_id = ?1", params![old_id])?;

                tx.execute(
                    "UPDATE highlights SET source_id = ?2, source_url = ?3 WHERE source_id = ?1",
                    params![old_id, target_id, canonical_link],
                )?;

                tx.execute(
                    "INSERT OR IGNORE INTO ambient_recall_cache(article_id, hydrated, engine, payload_json, updated_at)
                     SELECT ?2, hydrated, engine, payload_json, updated_at
                     FROM ambient_recall_cache WHERE article_id = ?1",
                    params![old_id, target_id],
                )?;
                tx.execute("DELETE FROM ambient_recall_cache WHERE article_id = ?1", params![old_id])?;

                tx.execute(
                    "INSERT OR IGNORE INTO ambient_dismissed(article_id, target_key, created_at)
                     SELECT ?2, target_key, created_at
                     FROM ambient_dismissed WHERE article_id = ?1",
                    params![old_id, target_id],
                )?;
                tx.execute("DELETE FROM ambient_dismissed WHERE article_id = ?1", params![old_id])?;

                tx.execute(
                    "INSERT INTO article_impressions(item_id, source_id, seen_count, last_seen_at)
                     SELECT ?2, source_id, seen_count, last_seen_at
                     FROM article_impressions WHERE item_id = ?1
                     ON CONFLICT(item_id) DO UPDATE SET
                        seen_count = seen_count + excluded.seen_count,
                        last_seen_at = MAX(last_seen_at, excluded.last_seen_at)",
                    params![old_id, target_id],
                )?;
                tx.execute("DELETE FROM article_impressions WHERE item_id = ?1", params![old_id])?;

                tx.execute(
                    "UPDATE behavior_events SET item_id = ?2 WHERE item_id = ?1",
                    params![old_id, target_id],
                )?;

                let old_chat_key = format!("article_chat:{old_id}");
                let new_chat_key = format!("article_chat:{target_id}");
                tx.execute(
                    "INSERT OR IGNORE INTO kv_settings(key, value)
                     SELECT ?2, value FROM kv_settings WHERE key = ?1",
                    params![old_chat_key, new_chat_key],
                )?;
                tx.execute("DELETE FROM kv_settings WHERE key = ?1", params![old_chat_key])?;

                tx.execute("DELETE FROM articles WHERE id = ?1", params![old_id])?;
            }
        }

        tx.commit()?;
        Ok(())
    }

    /// One-time & idempotent sanitizer: strips legacy `[color:xxx]` / `[暖黄]` tags out of `highlights.note`,
    /// normalizes `highlights.color` to Sip's canonical 5-color palette (`amber|rose|violet|sky|emerald`),
    /// and removes obsolete bogus duplicate WeRead empty-review rows (`个人书评/想法`).
    fn migrate_clean_highlight_colors(&self) -> Result<()> {
        let _ = self.conn.execute(
            "DELETE FROM highlights
             WHERE external_id LIKE 'weread_rev:%'
               AND (note = '[color:blue] 个人书评/想法' OR note = '个人书评/想法')",
            [],
        );
        let mut stmt = self.conn.prepare(
            "SELECT id, COALESCE(color, 'amber'), COALESCE(note, '')
             FROM highlights
             WHERE note LIKE '[%' OR color NOT IN ('amber','rose','violet','sky','emerald')",
        )?;
        let rows: Vec<(String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .filter_map(|r| r.ok())
            .collect();
        for (id, raw_color, raw_note) in rows {
            let (norm_color, clean_note) = clean_highlight_color_and_note(&raw_color, &raw_note);
            if norm_color != raw_color || clean_note != raw_note {
                let _ = self.conn.execute(
                    "UPDATE highlights SET color = ?2, note = ?3 WHERE id = ?1",
                    params![id, norm_color, clean_note],
                );
            }
        }
        Ok(())
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn get_sip_settings(&self) -> SipSettings {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM kv_settings WHERE key = 'sip_settings'",
                [],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None);
        raw.and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_sip_settings(&self, s: &SipSettings) -> Result<()> {
        let prev = self.get_sip_settings();
        let json = serde_json::to_string(s)?;
        self.conn.execute(
            "INSERT INTO kv_settings(key, value) VALUES('sip_settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![json],
        )?;
        let now = chrono::Utc::now().timestamp_millis();
        // 仅在云同步白名单字段真实变化（或尚无时间戳）时刷新 sip_settings_updated_at，避免本机布局/主题调整污染云同步时间戳
        let synced_changed = crate::app_sync::synced_settings_changed(&prev, s)
            || self.get_kv("sip_settings_updated_at").is_none();
        if synced_changed {
            let _ = self.set_kv("sip_settings_updated_at", &now.to_string());
        }
        if s.ai_memory_markdown != prev.ai_memory_markdown {
            let _ = self.set_kv("ai_memory_updated_at", &now.to_string());
        }
        Ok(())
    }

    pub fn get_kv(&self, key: &str) -> Option<String> {
        self.conn
            .query_row("SELECT value FROM kv_settings WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()
            .unwrap_or(None)
    }

    pub fn list_kv_keys_with_prefix(&self, prefix: &str) -> Vec<String> {
        let pattern = format!("{prefix}%");
        let Ok(mut stmt) = self
            .conn
            .prepare("SELECT key FROM kv_settings WHERE key LIKE ?1 ORDER BY key ASC")
        else {
            return Vec::new();
        };
        let Ok(rows) = stmt.query_map(params![pattern], |r| r.get::<_, String>(0)) else {
            return Vec::new();
        };
        rows.flatten().collect()
    }

    pub fn set_kv(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO kv_settings(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn delete_kv(&self, key: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM kv_settings WHERE key = ?1", params![key])?;
        Ok(())
    }

    pub fn get_article_chat(&self, article_id: &str) -> Vec<serde_json::Value> {
        let key = format!("article_chat:{article_id}");
        self.get_kv(&key)
            .and_then(|raw| serde_json::from_str::<Vec<serde_json::Value>>(&raw).ok())
            .unwrap_or_default()
    }

    pub fn save_article_chat(&self, article_id: &str, turns: &[serde_json::Value]) -> Result<()> {
        let key = format!("article_chat:{article_id}");
        let raw = serde_json::to_string(turns)?;
        self.set_kv(&key, &raw)
    }

    pub fn clear_article_chat(&self, article_id: &str) -> Result<()> {
        let key = format!("article_chat:{article_id}");
        self.delete_kv(&key)
    }

    pub fn upsert_qiaomu_sources(&mut self, sources: &[QiaomuSource]) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        let tx = self.conn.transaction()?;
        for s in sources {
            let upstream_name = if s.original_name.trim().is_empty() {
                s.name.as_str()
            } else {
                s.original_name.as_str()
            };
            let init_subscribed = default_qiaomu_subscribed(&s.id, &s.divider) as i32;
            tx.execute(
                "INSERT INTO qiaomu_sources(id, name, category, site_url, enabled, divider, updated_at, subscribed)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name,
                   category = excluded.category,
                   site_url = excluded.site_url,
                   enabled = excluded.enabled,
                   divider = excluded.divider,
                   updated_at = excluded.updated_at",
                params![s.id, upstream_name, s.category, s.site_url, s.enabled as i32, s.divider, now, init_subscribed],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn has_qiaomu_sources(&self) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM qiaomu_sources WHERE enabled = 1)",
            [],
            |r| r.get(0),
        )?)
    }

    pub fn qiaomu_source_names(&self) -> Result<HashMap<String, String>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, COALESCE(NULLIF(custom_name, ''), name) FROM qiaomu_sources WHERE enabled = 1",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn list_qiaomu_sources(&self) -> Result<Vec<QiaomuSource>> {
        let mut stmt = self.conn.prepare(
            "SELECT q.id,
                    COALESCE(NULLIF(q.custom_name,''), q.name) AS display_name,
                    q.name AS original_name,
                    COALESCE(q.custom_name, '') AS custom_name,
                    COALESCE(q.group_name, '') AS group_name,
                    q.category,
                    q.site_url,
                    q.enabled,
                    COALESCE(q.subscribed, 1) AS subscribed,
                    q.divider,
                    COALESCE(s.unread_count, 0) AS unread_count,
                    COALESCE(s.latest_ts, 0) AS latest_published_ts
             FROM qiaomu_sources q
             LEFT JOIN (
               SELECT a.source_id,
                      COALESCE(MAX(a.published_ts), 0) AS latest_ts,
                      SUM(CASE WHEN r.article_id IS NULL THEN 1 ELSE 0 END) AS unread_count
               FROM articles a
               LEFT JOIN read_state r ON r.article_id = a.id
               WHERE a.origin = 'qiaomu'
               GROUP BY a.source_id
             ) s ON s.source_id = q.id
             WHERE q.enabled = 1
             ORDER BY q.divider, display_name",
        )?;
        let rows = stmt.query_map([], |r| {
            let id: String = r.get(0)?;
            let original_name: String = r.get(2)?;
            let description = crate::discovery::lookup_qiaomu_source_description(&id, &original_name);
            Ok(QiaomuSource {
                id,
                name: r.get(1)?,
                original_name,
                custom_name: r.get(3)?,
                group_name: r.get(4)?,
                category: r.get(5)?,
                description,
                site_url: r.get(6)?,
                enabled: r.get::<_, i32>(7)? != 0,
                subscribed: r.get::<_, i32>(8)? != 0,
                divider: r.get(9)?,
                unread_count: r.get(10)?,
                latest_published_ts: r.get(11)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn update_qiaomu_source_meta(
        &self,
        id: &str,
        custom_name: Option<&str>,
        group_name: Option<&str>,
        subscribed: Option<bool>,
    ) -> Result<()> {
        if let Some(raw_name) = custom_name {
            let trimmed = raw_name.trim();
            let upstream: Option<String> = self
                .conn
                .query_row(
                    "SELECT name FROM qiaomu_sources WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()?;
            let stored = if trimmed.is_empty() || upstream.as_deref().is_some_and(|u| u == trimmed) {
                ""
            } else {
                trimmed
            };
            self.conn.execute(
                "UPDATE qiaomu_sources SET custom_name = ?2 WHERE id = ?1",
                params![id, stored],
            )?;
        }
        if let Some(raw_group) = group_name {
            let trimmed = raw_group.trim();
            self.conn.execute(
                "UPDATE qiaomu_sources SET group_name = ?2 WHERE id = ?1",
                params![id, trimmed],
            )?;
            if !trimmed.is_empty() {
                let _ = self.create_feed_folder(trimmed);
            }
        }
        if let Some(sub) = subscribed {
            self.conn.execute(
                "UPDATE qiaomu_sources SET subscribed = ?2 WHERE id = ?1",
                params![id, sub as i32],
            )?;
        }
        Ok(())
    }

    pub fn batch_update_qiaomu_sources(
        &self,
        ids: &[String],
        group_name: Option<&str>,
        subscribed: Option<bool>,
    ) -> Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction()?;
        if let Some(raw_group) = group_name {
            let trimmed = raw_group.trim();
            for id in ids {
                tx.execute(
                    "UPDATE qiaomu_sources SET group_name = ?2 WHERE id = ?1",
                    params![id, trimmed],
                )?;
            }
        }
        if let Some(sub) = subscribed {
            for id in ids {
                tx.execute(
                    "UPDATE qiaomu_sources SET subscribed = ?2 WHERE id = ?1",
                    params![id, sub as i32],
                )?;
            }
        }
        tx.commit()?;
        if let Some(raw_group) = group_name {
            let trimmed = raw_group.trim();
            if !trimmed.is_empty() {
                let _ = self.create_feed_folder(trimmed);
            }
        }
        Ok(())
    }

    pub fn batch_update_personal_feeds(
        &self,
        ids: &[String],
        group_name: Option<&str>,
        delete: bool,
    ) -> Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        if delete {
            return self.unsubscribe_local(ids);
        }
        if let Some(raw_group) = group_name {
            let trimmed = raw_group.trim();
            let tx = self.conn.unchecked_transaction()?;
            for id in ids {
                tx.execute(
                    "UPDATE personal_feeds SET group_name = ?2 WHERE id = ?1",
                    params![id, trimmed],
                )?;
            }
            tx.commit()?;
            if !trimmed.is_empty() {
                let _ = self.create_feed_folder(trimmed);
            }
        }
        Ok(())
    }

    pub fn restore_personal_feeds(&self, feeds: &[PersonalFeed]) -> Result<usize> {
        if feeds.is_empty() {
            return Ok(0);
        }
        let now = chrono::Utc::now().timestamp_millis();
        let tx = self.conn.unchecked_transaction()?;
        let mut restored = 0usize;
        let mut folders_to_create: Vec<String> = Vec::new();
        for feed in feeds {
            if feed.id.trim().is_empty() || feed.url.trim().is_empty() {
                continue;
            }
            let kind = if feed.feed_kind.trim().is_empty() {
                "rss"
            } else {
                feed.feed_kind.as_str()
            };
            let created_at = if feed.created_at > 0 { feed.created_at } else { now };
            tx.execute(
                "INSERT INTO personal_feeds(id, title, url, group_name, site_url, updated_at, last_error, feed_kind, platform, handle, avatar_url, created_at)
                 VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(url) DO UPDATE SET
                   title = excluded.title,
                   group_name = excluded.group_name,
                   site_url = COALESCE(excluded.site_url, personal_feeds.site_url),
                   feed_kind = CASE WHEN excluded.feed_kind != '' THEN excluded.feed_kind ELSE personal_feeds.feed_kind END,
                   platform = CASE WHEN excluded.platform != '' THEN excluded.platform ELSE personal_feeds.platform END,
                   handle = CASE WHEN excluded.handle != '' THEN excluded.handle ELSE personal_feeds.handle END,
                   avatar_url = COALESCE(excluded.avatar_url, personal_feeds.avatar_url),
                   created_at = CASE WHEN personal_feeds.created_at > 0 THEN personal_feeds.created_at ELSE excluded.created_at END",
                params![
                    feed.id,
                    feed.title,
                    feed.url,
                    feed.group_name.trim(),
                    feed.site_url,
                    feed.updated_at,
                    feed.last_error,
                    kind,
                    feed.platform,
                    feed.handle,
                    feed.avatar_url,
                    created_at
                ],
            )?;
            let g = feed.group_name.trim();
            if !g.is_empty() {
                folders_to_create.push(g.to_string());
            }
            let _ = tx.execute(
                "DELETE FROM rss_sync_tombstones WHERE scope = 'feed' AND item_id = ?1",
                params![feed.id],
            );
            let norm_url = feed.url.trim().to_ascii_lowercase();
            if !norm_url.is_empty() {
                let _ = tx.execute(
                    "DELETE FROM rss_sync_tombstones WHERE scope = 'feed_url' AND item_id = ?1",
                    params![norm_url],
                );
            }
            restored += 1;
        }
        tx.commit()?;
        for g in folders_to_create {
            let _ = self.create_feed_folder(&g);
        }
        Ok(restored)
    }

    pub fn upsert_personal_feed(&self, feed: &PersonalFeed) -> Result<()> {
        let kind = if feed.feed_kind.trim().is_empty() { "rss" } else { feed.feed_kind.as_str() };
        let created_at = if feed.created_at > 0 {
            feed.created_at
        } else {
            chrono::Utc::now().timestamp_millis()
        };
        self.conn.execute(
            "INSERT INTO personal_feeds(id, title, url, group_name, site_url, updated_at, last_error, feed_kind, platform, handle, avatar_url, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(url) DO UPDATE SET
               title = excluded.title,
               group_name = CASE WHEN excluded.group_name != '' THEN excluded.group_name ELSE personal_feeds.group_name END,
               site_url = COALESCE(excluded.site_url, personal_feeds.site_url),
               updated_at = excluded.updated_at,
               last_error = excluded.last_error,
               feed_kind = CASE WHEN excluded.feed_kind != '' THEN excluded.feed_kind ELSE personal_feeds.feed_kind END,
               platform = CASE WHEN excluded.platform != '' THEN excluded.platform ELSE personal_feeds.platform END,
               handle = CASE WHEN excluded.handle != '' THEN excluded.handle ELSE personal_feeds.handle END,
               avatar_url = COALESCE(excluded.avatar_url, personal_feeds.avatar_url),
               created_at = CASE WHEN personal_feeds.created_at > 0 THEN personal_feeds.created_at ELSE excluded.created_at END",
            params![
                feed.id,
                feed.title,
                feed.url,
                feed.group_name,
                feed.site_url,
                feed.updated_at,
                feed.last_error,
                kind,
                feed.platform,
                feed.handle,
                feed.avatar_url,
                created_at
            ],
        )?;
        let _ = self.clear_sync_tombstone("feed", &feed.id);
        let norm_url = feed.url.trim().to_ascii_lowercase();
        if !norm_url.is_empty() {
            let _ = self.clear_sync_tombstone("feed_url", &norm_url);
        }
        Ok(())
    }

    pub fn update_personal_feed_meta(&self, id: &str, title: &str, group_name: &str) -> Result<()> {
        let trimmed_title = title.trim();
        let trimmed_group = group_name.trim();
        if trimmed_title.is_empty() {
            self.conn.execute(
                "UPDATE personal_feeds SET group_name = ?2 WHERE id = ?1",
                params![id, trimmed_group],
            )?;
        } else {
            self.conn.execute(
                "UPDATE personal_feeds SET title = ?2, group_name = ?3 WHERE id = ?1",
                params![id, trimmed_title, trimmed_group],
            )?;
        }
        if !trimmed_group.is_empty() {
            let _ = self.create_feed_folder(trimmed_group);
        }
        Ok(())
    }

    pub fn list_feed_folders(&self) -> Vec<String> {
        let mut folders: Vec<String> = self
            .get_kv("feed_folders")
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let mut seen: HashSet<String> = folders.iter().cloned().collect();

        for stmt_sql in [
            "SELECT DISTINCT group_name FROM personal_feeds WHERE TRIM(group_name) <> '' ORDER BY group_name",
            "SELECT DISTINCT group_name FROM qiaomu_sources WHERE subscribed = 1 AND TRIM(group_name) <> '' ORDER BY group_name",
            "SELECT DISTINCT group_name FROM obsidian_sources WHERE TRIM(group_name) <> '' ORDER BY group_name",
        ] {
            if let Ok(mut stmt) = self.conn.prepare(stmt_sql) {
                if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                    for g in rows.flatten() {
                        let t = g.trim().to_string();
                        if !t.is_empty() && seen.insert(t.clone()) {
                            folders.push(t);
                        }
                    }
                }
            }
        }
        for g in self.get_media_show_groups().values() {
            let t = g.trim().to_string();
            if !t.is_empty() && seen.insert(t.clone()) {
                folders.push(t);
            }
        }
        folders
    }

    pub fn get_feed_folder_parents(&self) -> BTreeMap<String, String> {
        let raw: BTreeMap<String, String> = self
            .get_kv("feed_folder_parents")
            .and_then(|s| serde_json::from_str::<BTreeMap<String, String>>(&s).ok())
            .unwrap_or_default();
        if raw.is_empty() {
            return raw;
        }
        sanitize_folder_parents(&self.list_feed_folders(), raw)
    }

    fn save_feed_folder_parents(
        &self,
        map: &BTreeMap<String, String>,
    ) -> Result<BTreeMap<String, String>> {
        let clean = sanitize_folder_parents(&self.list_feed_folders(), map.clone());
        self.set_kv("feed_folder_parents", &folder_parents_json(&clean)?)?;
        let now = chrono::Utc::now().timestamp_millis();
        let _ = self.set_kv("subscriptions_org_updated_at", &now.to_string());
        Ok(clean)
    }

    pub fn folder_and_descendants(&self, name: &str) -> Vec<String> {
        let target = name.trim();
        if target.is_empty() {
            return Vec::new();
        }
        let folders = self.list_feed_folders();
        let parents = self.get_feed_folder_parents();
        let mut out = vec![target.to_string()];
        for f in folders {
            if f != target && parents.get(&f).map(String::as_str) == Some(target) {
                out.push(f);
            }
        }
        out
    }

    pub fn move_feed_folder(&self, name: &str, up: bool) -> Result<Vec<String>> {
        let mut folders = self.list_feed_folders();
        let index = folders.iter().position(|f| f == name)
            .ok_or_else(|| anyhow::anyhow!("分组已不存在"))?;
        let parents = self.get_feed_folder_parents();
        let my_parent = parents.get(name).map(String::as_str);
        let siblings: Vec<usize> = folders
            .iter()
            .enumerate()
            .filter(|(_, f)| parents.get(f.as_str()).map(String::as_str) == my_parent)
            .map(|(i, _)| i)
            .collect();
        let sib_pos = siblings
            .iter()
            .position(|&i| i == index)
            .ok_or_else(|| anyhow::anyhow!("分组已不存在"))?;
        let target_sib_pos = if up {
            sib_pos.saturating_sub(1)
        } else {
            (sib_pos + 1).min(siblings.len() - 1)
        };
        folders.swap(siblings[sib_pos], siblings[target_sib_pos]);
        self.set_kv("feed_folders", &serde_json::to_string(&folders)?)?;
        let now = chrono::Utc::now().timestamp_millis();
        let _ = self.set_kv("subscriptions_org_updated_at", &now.to_string());
        Ok(folders)
    }

    pub fn reorder_feed_folders(&self, ordered: &[String]) -> Result<Vec<String>> {
        let current = self.list_feed_folders();
        let current_set: HashSet<&str> = current.iter().map(|s| s.as_str()).collect();
        let mut seen: HashSet<String> = HashSet::new();
        let mut out: Vec<String> = Vec::with_capacity(current.len());
        for name in ordered {
            let trimmed = name.trim();
            if !trimmed.is_empty() && current_set.contains(trimmed) && seen.insert(trimmed.to_string()) {
                out.push(trimmed.to_string());
            }
        }
        for name in current {
            if seen.insert(name.clone()) {
                out.push(name);
            }
        }
        self.set_kv("feed_folders", &serde_json::to_string(&out)?)?;
        Ok(out)
    }

    pub fn get_subscription_order(&self) -> BTreeMap<String, Vec<String>> {
        self.get_kv("subscription_order")
            .and_then(|raw| serde_json::from_str::<BTreeMap<String, Vec<String>>>(&raw).ok())
            .unwrap_or_default()
    }

    pub fn set_subscription_order(
        &self,
        orders: &BTreeMap<String, Vec<String>>,
    ) -> Result<BTreeMap<String, Vec<String>>> {
        let mut clean: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (bucket, keys) in orders {
            let b = bucket.trim();
            if b.is_empty() {
                continue;
            }
            let mut seen = HashSet::new();
            let deduped: Vec<String> = keys
                .iter()
                .map(|k| k.trim().to_string())
                .filter(|k| !k.is_empty() && seen.insert(k.clone()))
                .collect();
            if !deduped.is_empty() {
                clean.insert(b.to_string(), deduped);
            }
        }
        self.set_kv("subscription_order", &serde_json::to_string(&clean)?)?;
        Ok(clean)
    }

    pub fn patch_subscription_order_bucket(
        &self,
        bucket: &str,
        keys: &[String],
    ) -> Result<BTreeMap<String, Vec<String>>> {
        let b = bucket.trim();
        anyhow::ensure!(!b.is_empty(), "排序桶标识不能为空");
        let mut orders = self.get_subscription_order();
        let mut seen = HashSet::new();
        let deduped: Vec<String> = keys
            .iter()
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty() && seen.insert(k.clone()))
            .collect();
        if deduped.is_empty() {
            orders.remove(b);
        } else {
            orders.insert(b.to_string(), deduped);
        }
        self.set_subscription_order(&orders)
    }

    pub fn create_feed_folder(&self, name: &str) -> Result<Vec<String>> {
        let clean = name.trim();
        if clean.is_empty() {
            return Err(anyhow::anyhow!("分组名称不能为空"));
        }
        let _ = self.clear_sync_tombstone("folder", clean);
        let mut folders = self.list_feed_folders();
        if !folders.iter().any(|f| f == clean) {
            folders.push(clean.to_string());
        }
        self.set_kv("feed_folders", &serde_json::to_string(&folders)?)?;
        let now = chrono::Utc::now().timestamp_millis();
        let _ = self.set_kv("subscriptions_org_updated_at", &now.to_string());
        Ok(folders)
    }

    pub fn create_feed_folder_with_parent(
        &self,
        name: &str,
        parent: Option<&str>,
    ) -> Result<(Vec<String>, BTreeMap<String, String>)> {
        let clean = name.trim();
        if clean.is_empty() {
            return Err(anyhow::anyhow!("分组名称不能为空"));
        }
        let clean_parent = parent.map(str::trim).filter(|s| !s.is_empty());
        let Some(p) = clean_parent else {
            let folders = self.create_feed_folder(clean)?;
            return Ok((folders, self.get_feed_folder_parents()));
        };
        if clean == p {
            return Err(anyhow::anyhow!("子分组名称不能与父分组相同"));
        }
        let mut parents = self.get_feed_folder_parents();
        if parents.contains_key(p) {
            return Err(anyhow::anyhow!("二级分组下不能再创建子分组"));
        }
        if parents.values().any(|pv| pv == clean) {
            return Err(anyhow::anyhow!("已有子分组的目录不能设为子分组"));
        }
        let _ = self.clear_sync_tombstone("folder", p);
        let _ = self.clear_sync_tombstone("folder", clean);
        let mut folders = self.list_feed_folders();
        if !folders.iter().any(|f| f == p) {
            folders.push(p.to_string());
        }
        if !folders.iter().any(|f| f == clean) {
            let mut insert_at = folders.len();
            if let Some(p_idx) = folders.iter().position(|f| f == p) {
                insert_at = p_idx + 1;
                for (idx, f) in folders.iter().enumerate().skip(p_idx + 1) {
                    if parents.get(f).map(String::as_str) == Some(p) {
                        insert_at = idx + 1;
                    }
                }
            }
            folders.insert(insert_at, clean.to_string());
        }
        self.set_kv("feed_folders", &serde_json::to_string(&folders)?)?;
        parents.insert(clean.to_string(), p.to_string());
        let saved_parents = self.save_feed_folder_parents(&parents)?;
        Ok((folders, saved_parents))
    }

    pub fn set_feed_folder_parent(
        &self,
        name: &str,
        parent: Option<&str>,
    ) -> Result<(Vec<String>, BTreeMap<String, String>)> {
        let clean = name.trim();
        let folders = self.list_feed_folders();
        if clean.is_empty() || !folders.iter().any(|f| f == clean) {
            return Err(anyhow::anyhow!("分组已不存在"));
        }
        let mut parents = self.get_feed_folder_parents();
        let clean_parent = parent.map(str::trim).filter(|s| !s.is_empty());
        if let Some(p) = clean_parent {
            if p == clean {
                return Err(anyhow::anyhow!("不能将分组设为自己的子分组"));
            }
            if !folders.iter().any(|f| f == p) {
                return Err(anyhow::anyhow!("目标父分组不存在"));
            }
            if parents.contains_key(p) {
                return Err(anyhow::anyhow!("二级分组下不能再嵌套子分组"));
            }
            if parents.values().any(|pv| pv == clean) {
                return Err(anyhow::anyhow!("已有子分组的目录不能设为子分组"));
            }
            parents.insert(clean.to_string(), p.to_string());
        } else {
            parents.remove(clean);
        }
        let saved_parents = self.save_feed_folder_parents(&parents)?;
        Ok((folders, saved_parents))
    }

    pub fn rename_feed_folder(&self, old_name: &str, new_name: &str) -> Result<Vec<String>> {
        let old = old_name.trim();
        let next = new_name.trim();
        if old.is_empty() || next.is_empty() {
            return Err(anyhow::anyhow!("分组名称不能为空"));
        }
        let mut folders = self.list_feed_folders();
        let mut replaced = false;
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for f in folders.drain(..) {
            let val = if f == old {
                replaced = true;
                next.to_string()
            } else {
                f
            };
            if seen.insert(val.clone()) {
                out.push(val);
            }
        }
        if !replaced && seen.insert(next.to_string()) {
            out.push(next.to_string());
        }
        self.conn.execute(
            "UPDATE personal_feeds SET group_name = ?2 WHERE group_name = ?1",
            params![old, next],
        )?;
        self.conn.execute(
            "UPDATE qiaomu_sources SET group_name = ?2 WHERE group_name = ?1",
            params![old, next],
        )?;
        self.conn.execute(
            "UPDATE obsidian_sources SET group_name = ?2 WHERE group_name = ?1",
            params![old, next],
        )?;
        let mut show_groups = self.get_media_show_groups();
        let mut sg_changed = false;
        for v in show_groups.values_mut() {
            if v == old {
                *v = next.to_string();
                sg_changed = true;
            }
        }
        if sg_changed {
            self.set_kv("media_show_groups", &serde_json::to_string(&show_groups)?)?;
        }
        let mut sub_orders = self.get_subscription_order();
        let old_bucket = format!("folder:{old}");
        let next_bucket = format!("folder:{next}");
        if let Some(old_keys) = sub_orders.remove(&old_bucket) {
            let entry = sub_orders.entry(next_bucket).or_default();
            for k in old_keys {
                if !entry.contains(&k) {
                    entry.push(k);
                }
            }
            let _ = self.set_subscription_order(&sub_orders);
        }
        self.set_kv("feed_folders", &serde_json::to_string(&out)?)?;
        let mut parents = self
            .get_kv("feed_folder_parents")
            .and_then(|s| serde_json::from_str::<BTreeMap<String, String>>(&s).ok())
            .unwrap_or_default();
        let old_parent = parents.remove(old);
        let mut updated_parents: BTreeMap<String, String> = BTreeMap::new();
        for (child, p) in parents {
            let next_p = if p == old { next.to_string() } else { p };
            if child != next_p {
                updated_parents.insert(child, next_p);
            }
        }
        if let Some(p) = old_parent {
            if p != next && !updated_parents.values().any(|pv| pv == next) {
                updated_parents.insert(next.to_string(), p);
            }
        }
        let _ = self.save_feed_folder_parents(&updated_parents);
        if old != next {
            let _ = self.record_sync_tombstone("folder", old, chrono::Utc::now().timestamp_millis());
        }
        let _ = self.clear_sync_tombstone("folder", next);
        Ok(out)
    }

    pub fn delete_feed_folder(&self, name: &str, delete_feeds: bool) -> Result<Vec<String>> {
        let target = name.trim();
        if target.is_empty() {
            return Ok(self.list_feed_folders());
        }
        if delete_feeds {
            let mut stmt = self
                .conn
                .prepare("SELECT id FROM personal_feeds WHERE group_name = ?1")?;
            let ids: Vec<String> = stmt
                .query_map(params![target], |r| r.get(0))?
                .flatten()
                .collect();
            self.unsubscribe_local(&ids)?;
        } else {
            self.conn.execute(
                "UPDATE personal_feeds SET group_name = '' WHERE group_name = ?1",
                params![target],
            )?;
        }
        self.conn.execute(
            "UPDATE qiaomu_sources SET group_name = '' WHERE group_name = ?1",
            params![target],
        )?;
        self.conn.execute(
            "UPDATE obsidian_sources SET group_name = '' WHERE group_name = ?1",
            params![target],
        )?;
        let mut show_groups = self.get_media_show_groups();
        let before_len = show_groups.len();
        show_groups.retain(|_, v| v != target);
        if show_groups.len() != before_len {
            self.set_kv("media_show_groups", &serde_json::to_string(&show_groups)?)?;
        }
        let mut sub_orders = self.get_subscription_order();
        if sub_orders.remove(&format!("folder:{target}")).is_some() {
            let _ = self.set_subscription_order(&sub_orders);
        }
        let folders: Vec<String> = self
            .list_feed_folders()
            .into_iter()
            .filter(|f| f != target)
            .collect();
        self.set_kv("feed_folders", &serde_json::to_string(&folders)?)?;
        let mut parents = self
            .get_kv("feed_folder_parents")
            .and_then(|s| serde_json::from_str::<BTreeMap<String, String>>(&s).ok())
            .unwrap_or_default();
        parents.remove(target);
        parents.retain(|_, p| p != target);
        let _ = self.save_feed_folder_parents(&parents);
        let _ = self.record_sync_tombstone("folder", target, chrono::Utc::now().timestamp_millis());
        Ok(folders)
    }

    pub fn get_media_show_groups(&self) -> BTreeMap<String, String> {
        self.get_kv("media_show_groups")
            .and_then(|raw| serde_json::from_str::<BTreeMap<String, String>>(&raw).ok())
            .unwrap_or_default()
    }

    pub fn set_media_show_group(
        &self,
        show_id: &str,
        group_name: &str,
    ) -> Result<BTreeMap<String, String>> {
        let mut map = self.get_media_show_groups();
        let g = group_name.trim();
        if g.is_empty() {
            map.remove(show_id);
        } else {
            map.insert(show_id.to_string(), g.to_string());
            let _ = self.create_feed_folder(g);
        }
        self.set_kv("media_show_groups", &serde_json::to_string(&map)?)?;
        Ok(map)
    }

    pub fn get_media_show_names(&self) -> BTreeMap<String, String> {
        self.get_kv("media_show_names")
            .and_then(|raw| serde_json::from_str::<BTreeMap<String, String>>(&raw).ok())
            .unwrap_or_default()
    }

    pub fn set_media_show_name(
        &self,
        show_id: &str,
        title: &str,
    ) -> Result<BTreeMap<String, String>> {
        let mut map = self.get_media_show_names();
        let clean = title.trim();
        if clean.is_empty() {
            map.remove(show_id);
        } else {
            map.insert(show_id.to_string(), clean.to_string());
        }
        self.set_kv("media_show_names", &serde_json::to_string(&map)?)?;
        Ok(map)
    }

    pub fn set_personal_feed_error(&self, id: &str, err: Option<&str>) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        self.conn.execute(
            "UPDATE personal_feeds SET last_error = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, err, now],
        )?;
        Ok(())
    }

    pub fn list_personal_feeds(&self) -> Result<Vec<PersonalFeed>> {
        self.personal_feed_rows(None)
    }

    pub fn get_personal_feed(&self, id: &str) -> Result<Option<PersonalFeed>> {
        Ok(self.personal_feed_rows(Some(id))?.into_iter().next())
    }

    fn personal_feed_rows(&self, id: Option<&str>) -> Result<Vec<PersonalFeed>> {
        // 将单源约束放进聚合子查询。只限定外层仍需统计全部订阅。
        let (scope, feed) = match id {
            Some(_) => ("AND a.source_id = ?1", "WHERE f.id = ?1"),
            None => ("", ""),
        };
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT f.id, f.title, f.url, f.group_name, f.site_url, f.updated_at, f.last_error,
                    COALESCE(s.unread_count, 0) AS unread_count,
                    COALESCE(NULLIF(f.feed_kind,''), 'rss') AS feed_kind,
                    COALESCE(f.platform, '') AS platform,
                    COALESCE(f.handle, '') AS handle,
                    f.avatar_url,
                    COALESCE(NULLIF(f.created_at, 0), f.updated_at, 0) AS created_at,
                    COALESCE(s.article_count, 0) AS article_count,
                    COALESCE(s.latest_ts, 0) AS latest_published_ts
             FROM personal_feeds f
             LEFT JOIN (
               SELECT a.source_id,
                      COUNT(*) AS article_count,
                      COALESCE(MAX(a.published_ts), 0) AS latest_ts,
                      SUM(CASE WHEN r.article_id IS NULL THEN 1 ELSE 0 END) AS unread_count
               FROM articles a
               LEFT JOIN read_state r ON r.article_id = a.id
               WHERE a.origin IN ('personal', 'social') {scope}
               GROUP BY a.source_id
             ) s ON s.source_id = f.id
             {feed}
             ORDER BY f.group_name, f.title"
        ))?;
        let rows = stmt.query_map(rusqlite::params_from_iter(id), |r| {
            Ok(PersonalFeed {
                id: r.get(0)?,
                title: r.get(1)?,
                url: r.get(2)?,
                group_name: r.get(3)?,
                site_url: r.get(4)?,
                updated_at: r.get(5)?,
                last_error: r.get(6)?,
                unread_count: r.get(7)?,
                feed_kind: r.get(8)?,
                platform: r.get(9)?,
                handle: r.get(10)?,
                avatar_url: r.get(11)?,
                created_at: r.get(12)?,
                article_count: r.get(13)?,
                latest_published_ts: r.get(14)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn upsert_articles(&mut self, articles: &[RssArticle]) -> Result<usize> {
        let tx = self.conn.transaction()?;
        let added = Self::upsert_articles_in(&tx, articles)?;
        tx.commit()?;
        Ok(added)
    }

    pub(crate) fn upsert_articles_in(tx: &rusqlite::Transaction<'_>, articles: &[RssArticle]) -> Result<usize> {
        let now = chrono::Utc::now().timestamp_millis();
        let mut added = 0usize;
        {
            let mut status = tx.prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM rss_sync_tombstones WHERE scope='article' AND item_id=?1),
                        EXISTS(SELECT 1 FROM articles WHERE id=?1)",
            )?;
            // 重复拉取保留抓取时间语义。内容完全相同时，不触发发布字段索引或全文索引更新。
            // 与下方插入共用参数顺序。IS 同时比较空值和非空值。
            let mut touch = tx.prepare_cached(
                "UPDATE articles SET fetched_at=?18 WHERE id=?1 AND
                 (source_id,source_name,origin,title,title_zh,summary,link,image,
                  audio_url,video_url,published,published_ts,content_html,
                  rewrite_title,rewrite_body,translation_md,social_meta_json)
                 IS (?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?19)",
            )?;
            let mut upsert = tx.prepare_cached(
                "INSERT INTO articles(
                    id, source_id, source_name, origin, title, title_zh, summary, link,
                    image, audio_url, video_url, published, published_ts,
                    content_html, rewrite_title, rewrite_body, translation_md, fetched_at,
                    social_meta_json
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)
                 ON CONFLICT(id) DO UPDATE SET
                   (source_id, origin) = (
                     SELECT CASE WHEN promote THEN excluded.source_id ELSE articles.source_id END,
                            CASE WHEN promote THEN excluded.origin ELSE articles.origin END
                     FROM (SELECT (articles.source_id GLOB 'preview[-:]*' OR articles.origin = 'newsletter_pool')
                                  AND excluded.source_id NOT GLOB 'preview[-:]*'
                                  AND excluded.origin != 'newsletter_pool' AS promote)
                   ),
                   source_name = CASE WHEN excluded.source_name != '' THEN excluded.source_name ELSE articles.source_name END,
                   title = CASE
                     WHEN articles.id LIKE 'social:wb:%'
                      AND COALESCE(articles.social_meta_json, '') NOT LIKE '%\"truncated\":true%'
                      AND COALESCE(excluded.social_meta_json, '') LIKE '%\"truncated\":true%'
                      AND length(COALESCE(articles.content_html, '')) > length(COALESCE(excluded.content_html, ''))
                     THEN articles.title
                     WHEN (articles.id LIKE 'social:x:%' OR articles.id LIKE 'x:%')
                      AND COALESCE(articles.content_html, '') LIKE '%x-article-body%'
                      AND COALESCE(excluded.content_html, '') NOT LIKE '%x-article-body%'
                      AND length(COALESCE(articles.content_html, '')) > length(COALESCE(excluded.content_html, ''))
                     THEN articles.title
                     ELSE excluded.title
                   END,
                   title_zh = CASE
                     WHEN (articles.id LIKE 'social:x:%' OR articles.id LIKE 'x:%')
                      AND COALESCE(excluded.content_html, '') LIKE '%x-article-body%'
                      AND COALESCE(articles.content_html, '') NOT LIKE '%x-article-body%'
                     THEN excluded.title_zh
                     ELSE COALESCE(excluded.title_zh, articles.title_zh)
                   END,
                   summary = CASE
                     WHEN articles.id LIKE 'social:wb:%'
                      AND COALESCE(articles.social_meta_json, '') NOT LIKE '%\"truncated\":true%'
                      AND COALESCE(excluded.social_meta_json, '') LIKE '%\"truncated\":true%'
                      AND length(COALESCE(articles.content_html, '')) > length(COALESCE(excluded.content_html, ''))
                     THEN articles.summary
                     WHEN (articles.id LIKE 'social:x:%' OR articles.id LIKE 'x:%')
                      AND COALESCE(articles.content_html, '') LIKE '%x-article-body%'
                      AND COALESCE(excluded.content_html, '') NOT LIKE '%x-article-body%'
                      AND length(COALESCE(articles.content_html, '')) > length(COALESCE(excluded.content_html, ''))
                     THEN articles.summary
                     WHEN excluded.summary != '' THEN excluded.summary
                     ELSE articles.summary
                   END,
                   link = CASE WHEN excluded.link != '' THEN excluded.link ELSE articles.link END,
                   image = COALESCE(excluded.image, articles.image),
                   audio_url = COALESCE(excluded.audio_url, articles.audio_url),
                   video_url = COALESCE(excluded.video_url, articles.video_url),
                   published = COALESCE(excluded.published, articles.published),
                   published_ts = CASE WHEN excluded.published_ts > 0 THEN excluded.published_ts ELSE articles.published_ts END,
                   content_html = CASE
                     WHEN articles.id LIKE 'social:wb:%'
                      AND COALESCE(articles.social_meta_json, '') NOT LIKE '%\"truncated\":true%'
                      AND COALESCE(excluded.social_meta_json, '') LIKE '%\"truncated\":true%'
                      AND length(COALESCE(articles.content_html, '')) > length(COALESCE(excluded.content_html, ''))
                     THEN articles.content_html
                     WHEN (articles.id LIKE 'social:x:%' OR articles.id LIKE 'x:%')
                      AND COALESCE(articles.content_html, '') LIKE '%x-article-body%'
                      AND COALESCE(excluded.content_html, '') NOT LIKE '%x-article-body%'
                      AND length(COALESCE(articles.content_html, '')) > length(COALESCE(excluded.content_html, ''))
                     THEN articles.content_html
                     WHEN (articles.id LIKE 'art:%' OR articles.link LIKE '%mp.weixin.qq.com%')
                      AND length(COALESCE(articles.content_html, '')) > length(COALESCE(excluded.content_html, ''))
                     THEN articles.content_html
                     ELSE COALESCE(excluded.content_html, articles.content_html)
                   END,
                   rewrite_title = COALESCE(excluded.rewrite_title, articles.rewrite_title),
                   rewrite_body = COALESCE(excluded.rewrite_body, articles.rewrite_body),
                   translation_md = COALESCE(excluded.translation_md, articles.translation_md),
                   fetched_at = excluded.fetched_at,
                   social_meta_json = CASE
                     WHEN articles.id LIKE 'social:wb:%'
                      AND COALESCE(articles.social_meta_json, '') NOT LIKE '%\"truncated\":true%'
                      AND COALESCE(excluded.social_meta_json, '') LIKE '%\"truncated\":true%'
                      AND length(COALESCE(articles.content_html, '')) > length(COALESCE(excluded.content_html, ''))
                     THEN articles.social_meta_json
                     WHEN (articles.id LIKE 'social:x:%' OR articles.id LIKE 'x:%')
                      AND COALESCE(articles.content_html, '') LIKE '%x-article-body%'
                      AND COALESCE(excluded.content_html, '') NOT LIKE '%x-article-body%'
                      AND length(COALESCE(articles.content_html, '')) > length(COALESCE(excluded.content_html, ''))
                     THEN articles.social_meta_json
                     ELSE COALESCE(excluded.social_meta_json, articles.social_meta_json)
                   END",
            )?;
            for a in articles {
                let (removed, existed): (bool, bool) = status
                    .query_row([&a.id], |r| Ok((r.get(0)?, r.get(1)?)))?;
                if removed {
                    continue;
                }
                let values = params![
                    a.id,
                    a.source_id,
                    a.source_name,
                    a.origin,
                    a.title,
                    a.title_zh,
                    a.summary,
                    a.link,
                    a.image,
                    a.audio_url,
                    a.video_url,
                    a.published,
                    a.published_ts,
                    a.content_html,
                    a.rewrite_title,
                    a.rewrite_body,
                    a.translation_md,
                    now,
                    a.social_meta_json
                ];
                if existed && touch.execute(values)? == 1 {
                    continue;
                }
                upsert.execute(values)?;
                if !existed {
                    added += 1;
                }
            }
        }
        Ok(added)
    }

    pub(crate) fn update_article_fulltext(
        &self,
        id: &str,
        link: &str,
        article: &crate::readability::ExtractedArticle,
    ) -> Result<()> {
        self.conn.execute(
            "UPDATE articles SET
               content_html = COALESCE(?3, content_html),
               video_url = CASE WHEN trim(COALESCE(video_url, '')) = '' THEN ?4 ELSE video_url END,
               image = CASE WHEN trim(COALESCE(image, '')) = '' THEN ?5 ELSE image END
             WHERE id = ?1 AND link = ?2 AND origin IN ('personal', 'newsletter_pool', 'qiaomu')",
            params![id, link, article.fulltext_body(), article.video_url, article.lead_image],
        )?;
        Ok(())
    }

    pub(crate) fn backfill_article_fulltext_by_link(
        &self,
        canonical_link: &str,
        raw_link: &str,
        content_html: &str,
        video_url: Option<&str>,
        lead_image: Option<&str>,
    ) -> Result<usize> {
        let updated = self.conn.execute(
            "UPDATE articles SET
               content_html = ?3,
               video_url = CASE WHEN trim(COALESCE(video_url, '')) = '' THEN ?4 ELSE video_url END,
               image = CASE WHEN trim(COALESCE(image, '')) = '' THEN ?5 ELSE image END
             WHERE (link = ?1 OR link = ?2)
               AND origin IN ('personal', 'newsletter_pool', 'qiaomu')
               AND length(COALESCE(content_html, '')) < length(?3)",
            params![canonical_link, raw_link, content_html, video_url, lead_image],
        )?;
        Ok(updated)
    }

    pub fn update_article_versions(
        &self,
        id: &str,
        content_html: Option<&str>,
        rewrite_title: Option<&str>,
        rewrite_body: Option<&str>,
        translation_md: Option<&str>,
    ) -> Result<()> {
        self.conn.execute(
            "UPDATE articles SET
               content_html = COALESCE(?2, content_html),
               rewrite_title = COALESCE(?3, rewrite_title),
               rewrite_body = COALESCE(?4, rewrite_body),
               translation_md = COALESCE(?5, translation_md)
             WHERE id = ?1",
            params![id, content_html, rewrite_title, rewrite_body, translation_md],
        )?;
        Ok(())
    }

    pub fn list_articles(
        &self,
        origin: Option<&str>,
        source_id: Option<&str>,
        divider: Option<&str>,
        group_name: Option<&str>,
        only_bookmarked: bool,
        only_unread: bool,
        query: Option<&str>,
        limit: i64,
    ) -> Result<Vec<RssArticle>> {
        self.list_articles_paged(
            origin,
            source_id,
            divider,
            group_name,
            only_bookmarked,
            only_unread,
            query,
            limit,
            0,
        )
    }

    pub fn list_articles_paged(
        &self,
        origin: Option<&str>,
        source_id: Option<&str>,
        divider: Option<&str>,
        group_name: Option<&str>,
        only_bookmarked: bool,
        only_unread: bool,
        query: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<RssArticle>> {
        self.list_articles_after(
            origin, source_id, divider, group_name, only_bookmarked, only_unread,
            query, limit, offset, None,
        )
    }

    pub(super) fn list_articles_after(
        &self,
        origin: Option<&str>,
        source_id: Option<&str>,
        divider: Option<&str>,
        group_name: Option<&str>,
        only_bookmarked: bool,
        only_unread: bool,
        query: Option<&str>,
        limit: i64,
        offset: i64,
        after_id: Option<&str>,
    ) -> Result<Vec<RssArticle>> {
        let safe_limit = limit.clamp(1, 501);
        let mut safe_offset = offset.max(0);
        // 收藏夹按保存时间排序。订阅内的“仅看收藏”保留原频道顺序。
        let saved_order = only_bookmarked
            && [origin, source_id, divider, group_name].into_iter().all(|v| v.is_none_or(str::is_empty));
        let mut parsed = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(crate::query_dsl::ParsedQuery::parse);
        let use_dsl = parsed.as_ref().is_some_and(|p| p.has_structured_filters());
        // 计数在选页后批量填充。先用有效划线的文章 ID 做筛选，避免用占位零判断。
        let highlights = parsed.as_mut().and_then(|p| p.has_highlights.take());
        let filter_rows = use_dsl && parsed.as_ref().is_some_and(|p| !p.is_empty());
        let mut sql = String::from(
            "SELECT a.id, a.source_id,
                    COALESCE(NULLIF(qs.custom_name,''), NULLIF(pf.title,''), NULLIF(os.name,''), NULLIF(a.source_name,''), qs.name, a.source_id) AS sname,
                    a.origin, a.title, a.title_zh, a.summary, a.link, a.image,
                    a.audio_url, a.video_url, a.published, a.published_ts,
                    a.rewrite_title,
                    (a.rewrite_body IS NOT NULL AND a.rewrite_body != '') AS has_rw,
                    (a.translation_md IS NOT NULL AND a.translation_md != '') AS has_tr,
                    (rs.article_id IS NOT NULL) AS is_read,
                    (bm.article_id IS NOT NULL) AS is_bookmarked,
                    am.local_path,
                    COALESCE(am.labels_json, '[]') AS labels_json,
                    COALESCE(am.doc_note, '') AS doc_note,
                    COALESCE(am.triage_status, '') AS triage_status,
                    COALESCE(am.reading_minutes, 0) AS reading_minutes,
                    0 AS hl_count,
                    a.social_meta_json,
                    CASE WHEN a.origin = 'social' THEN a.content_html ELSE NULL END AS social_html
             FROM articles a ",
        );
        if !only_bookmarked {
            sql.push_str("LEFT ");
        }
        sql.push_str(
            "JOIN bookmarks bm ON bm.article_id = a.id
             LEFT JOIN qiaomu_sources qs ON qs.id = a.source_id
             LEFT JOIN personal_feeds pf ON pf.id = a.source_id
             LEFT JOIN obsidian_sources os ON os.id = a.source_id
             LEFT JOIN read_state rs ON rs.article_id = a.id
             LEFT JOIN article_meta am ON am.article_id = a.id
             WHERE 1=1",
        );
        let mut bind: Vec<String> = Vec::new();
        // 末行已移除时沿用前端按现存条目计算的偏移量。
        let cursor_id = after_id.filter(|s| !s.is_empty());
        if let Some(id) = cursor_id.filter(|_| saved_order) {
            let cursor = self.conn.prepare_cached(
                "SELECT saved_at, rowid FROM bookmarks WHERE article_id=?"
            )?.query_row([id], |r| Ok([r.get::<_, i64>(0)?, r.get(1)?])).optional()?;
            if let Some(keys) = cursor {
                sql.push_str(" AND (bm.saved_at, bm.rowid) < (CAST(? AS INTEGER), CAST(? AS INTEGER))");
                bind.extend(keys.map(|key| key.to_string()));
                safe_offset = 0;
            }
        } else if let Some(id) = cursor_id {
            let cursor = self.conn.prepare_cached(
                "SELECT published_ts, fetched_at, rowid FROM articles WHERE id=?"
            )?.query_row([id], |r| {
                Ok([r.get::<_, i64>(0)?, r.get(1)?, r.get(2)?])
            }).optional()?;
            if let Some(keys) = cursor {
                sql.push_str(
                    " AND (a.published_ts, a.fetched_at, -a.rowid) <
                      (CAST(? AS INTEGER), CAST(? AS INTEGER), -CAST(? AS INTEGER))",
                );
                bind.extend(keys.map(|key| key.to_string()));
                safe_offset = 0;
            }
        }
        let has_explicit_source = source_id.is_some_and(|s| !s.is_empty());
        if !saved_order && !has_explicit_source && matches!(origin, Some("all" | "article" | "personal" | "social")) {
            sql.push_str(" AND a.source_id NOT GLOB 'preview[-:]*'");
        }
        // 退订后，收藏与笔记仍可打开原文。订阅流只展示未被移除的源。
        if !only_bookmarked && !has_explicit_source && matches!(origin, Some("all" | "article" | "personal" | "social")) {
            sql.push_str(
                " AND (a.origin NOT IN ('personal', 'social') OR pf.id IS NOT NULL
                 OR NOT EXISTS (SELECT 1 FROM rss_sync_tombstones t
                                WHERE t.scope = 'feed' AND t.item_id = a.source_id))",
            );
        }
        if let Some(o) = origin.filter(|s| !s.is_empty()) {
            // 多种来源共用发布时间索引。对文本枚举加一元 +，避开按来源分段再全量排序。
            if o == "all" {
                sql.push_str(
                    " AND +a.origin IN ('qiaomu', 'personal', 'social', 'obsidian') AND (a.origin != 'qiaomu' OR qs.id IS NULL OR qs.subscribed = 1)",
                );
            } else if o == "article" {
                sql.push_str(
                    " AND +a.origin IN ('qiaomu', 'personal', 'obsidian') AND (a.origin != 'qiaomu' OR qs.id IS NULL OR qs.subscribed = 1)",
                );
            } else {
                sql.push_str(" AND a.origin = ?");
                bind.push(o.to_string());
                if o == "qiaomu" && !has_explicit_source {
                    sql.push_str(" AND (qs.id IS NULL OR qs.subscribed = 1)");
                }
            }
        }
        if let Some(sid) = source_id.filter(|s| !s.is_empty()) {
            sql.push_str(" AND a.source_id = ?");
            bind.push(sid.to_string());
        }
        if let Some(div) = divider.filter(|s| !s.is_empty()) {
            sql.push_str(" AND qs.divider = ?");
            bind.push(div.to_string());
        }
        if let Some(grp) = group_name.filter(|s| !s.is_empty()) {
            let targets = self.folder_and_descendants(grp);
            let placeholders = vec!["?"; targets.len()].join(", ");
            sql.push_str(&format!(
                " AND (pf.group_name IN ({placeholders}) OR (qs.group_name IN ({placeholders}) AND qs.subscribed = 1) OR os.group_name IN ({placeholders}))"
            ));
            for _ in 0..3 {
                for t in &targets {
                    bind.push(t.clone());
                }
            }
        }
        if only_unread {
            sql.push_str(" AND rs.article_id IS NULL");
        }
        if let Some(want) = highlights {
            sql.push_str(if want { " AND a.id IN " } else { " AND a.id NOT IN " });
            sql.push_str("(SELECT source_id FROM highlights WHERE deleted_at IS NULL)");
        }
        if !use_dsl {
            if let Some(q) = query.map(str::trim).filter(|s| !s.is_empty()) {
                for raw in q.split_whitespace().map(str::trim).filter(|s| !s.is_empty()) {
                    if raw.chars().count() >= 3 {
                        let fts_tok = format!("\"{}\"", raw.replace('"', "\"\""));
                        sql.push_str(
                            " AND (a.id IN (SELECT article_id FROM articles_fts WHERE articles_fts MATCH ?) OR ",
                        );
                        bind.push(fts_tok);
                        append_article_body_and_meta_fallback(&mut sql, &mut bind, raw);
                        sql.push(')');
                    } else {
                        append_article_short_token_clause(&mut sql, &mut bind, raw);
                    }
                }
            }
        }
        // 复合条件逐条匹配，收满本页即停。固定候选上限会截断稀疏结果。
        sql.push_str(if saved_order {
            " ORDER BY bm.saved_at DESC, bm.rowid DESC"
        } else {
            " ORDER BY a.published_ts DESC, a.fetched_at DESC, a.rowid ASC"
        });
        if !filter_rows {
            sql.push_str(&format!(" LIMIT {safe_limit} OFFSET {safe_offset}"));
        }
        let mut stmt = self.conn.prepare_cached(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(&bind), |r| {
            let labels_raw: String = r.get(19)?;
            let labels = serde_json::from_str::<Vec<String>>(&labels_raw).unwrap_or_default();
            let note_raw: String = r.get(20)?;
            let art = RssArticle {
                id: r.get(0)?,
                source_id: r.get(1)?,
                source_name: r.get(2)?,
                origin: r.get(3)?,
                title: r.get(4)?,
                title_zh: r.get(5)?,
                summary: r.get(6)?,
                link: r.get(7)?,
                image: r.get(8)?,
                audio_url: r.get(9)?,
                video_url: r.get(10)?,
                published: r.get(11)?,
                published_ts: r.get(12)?,
                content_html: r.get(25)?,
                rewrite_title: r.get(13)?,
                rewrite_body: None,
                translation_md: None,
                has_rewrite: r.get::<_, i32>(14)? != 0,
                has_translation: r.get::<_, i32>(15)? != 0,
                is_read: r.get::<_, i32>(16)? != 0,
                is_bookmarked: r.get::<_, i32>(17)? != 0,
                local_path: r.get(18)?,
                labels,
                doc_note: if note_raw.is_empty() { None } else { Some(note_raw) },
                triage_status: r.get(21)?,
                reading_minutes: r.get(22)?,
                highlight_count: r.get(23)?,
                social_meta_json: r.get(24)?,
            };
            Ok(art)
        })?;
        let mut items: Vec<RssArticle> = Vec::new();
        let mut skipped_dsl = 0_i64;
        for art in rows {
            let art = art?;
            if let Some(ref pq) = parsed {
                if filter_rows && !pq.matches_article(&art) {
                    continue;
                }
            }
            if filter_rows && skipped_dsl < safe_offset {
                skipped_dsl += 1;
                continue;
            }
            items.push(art);
            if items.len() >= safe_limit as usize {
                break;
            }
        }
        if !items.is_empty() {
            let placeholders = (1..=items.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(",");
            let hl_sql = format!(
                "SELECT source_id, COUNT(*) FROM highlights WHERE deleted_at IS NULL AND source_id IN ({placeholders}) GROUP BY source_id"
            );
            let mut hl_stmt = self.conn.prepare_cached(&hl_sql)?;
            let id_refs: Vec<&dyn rusqlite::ToSql> = items
                .iter()
                .map(|a| &a.id as &dyn rusqlite::ToSql)
                .collect();
            let counts: HashMap<String, i64> = hl_stmt
                .query_map(id_refs.as_slice(), |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
                .flatten()
                .collect();
            for item in &mut items {
                item.highlight_count = counts.get(&item.id).copied().unwrap_or(0);
            }
        }
        Ok(items)
    }

    pub fn get_article(&self, id: &str) -> Result<Option<RssArticle>> {
        let mut res = self.conn
            .query_row(
                "SELECT a.id, a.source_id,
                        COALESCE(NULLIF(qs.custom_name,''), NULLIF(pf.title,''), NULLIF(os.name,''), NULLIF(a.source_name,''), qs.name, a.source_id) AS sname,
                        a.origin, a.title, a.title_zh, a.summary, a.link, a.image,
                        a.audio_url, a.video_url, a.published, a.published_ts,
                        a.content_html, a.rewrite_title, a.rewrite_body, a.translation_md,
                        (rs.article_id IS NOT NULL) AS is_read,
                        (bm.article_id IS NOT NULL) AS is_bookmarked,
                        am.local_path,
                        COALESCE(am.labels_json, '[]') AS labels_json,
                        COALESCE(am.doc_note, '') AS doc_note,
                        COALESCE(am.triage_status, '') AS triage_status,
                        COALESCE(am.reading_minutes, 0) AS reading_minutes,
                        (SELECT COUNT(*) FROM highlights h WHERE h.source_id = a.id AND h.deleted_at IS NULL) AS hl_count,
                        a.social_meta_json
                 FROM articles a
                 LEFT JOIN qiaomu_sources qs ON qs.id = a.source_id
                 LEFT JOIN personal_feeds pf ON pf.id = a.source_id
                 LEFT JOIN obsidian_sources os ON os.id = a.source_id
                 LEFT JOIN read_state rs ON rs.article_id = a.id
                 LEFT JOIN bookmarks bm ON bm.article_id = a.id
                 LEFT JOIN article_meta am ON am.article_id = a.id
                 WHERE a.id = ?1",
                params![id],
                |r| {
                    let rw: Option<String> = r.get(15)?;
                    let tr: Option<String> = r.get(16)?;
                    let labels_raw: String = r.get(20)?;
                    let labels = serde_json::from_str::<Vec<String>>(&labels_raw).unwrap_or_default();
                    let note_raw: String = r.get(21)?;
                    Ok(RssArticle {
                        id: r.get(0)?,
                        source_id: r.get(1)?,
                        source_name: r.get(2)?,
                        origin: r.get(3)?,
                        title: r.get(4)?,
                        title_zh: r.get(5)?,
                        summary: r.get(6)?,
                        link: r.get(7)?,
                        image: r.get(8)?,
                        audio_url: r.get(9)?,
                        video_url: r.get(10)?,
                        published: r.get(11)?,
                        published_ts: r.get(12)?,
                        content_html: r.get(13)?,
                        rewrite_title: r.get(14)?,
                        has_rewrite: rw.as_deref().is_some_and(|s| !s.is_empty()),
                        has_translation: tr.as_deref().is_some_and(|s| !s.is_empty()),
                        rewrite_body: rw,
                        translation_md: tr,
                        is_read: r.get::<_, i32>(17)? != 0,
                        is_bookmarked: r.get::<_, i32>(18)? != 0,
                        local_path: r.get(19)?,
                        labels,
                        doc_note: if note_raw.is_empty() { None } else { Some(note_raw) },
                        triage_status: r.get(22)?,
                        reading_minutes: r.get(23)?,
                        highlight_count: r.get(24)?,
                        social_meta_json: r.get(25)?,
                    })
                },
            )
            .optional()?;
        if let Some(ref mut art) = res {
            crate::x_bookmarks::hydrate_x_bookmark_article(&self.conn, art);
            crate::article_media::restore_embedded_video(art);
        }
        Ok(res)
    }

    pub fn set_read(&self, id: &str, read: bool) -> Result<()> {
        if read {
            let now = chrono::Utc::now().timestamp_millis();
            self.conn.execute(
                "INSERT OR REPLACE INTO read_state(article_id, read_at) VALUES(?1, ?2)",
                params![id, now],
            )?;
        } else {
            self.conn
                .execute("DELETE FROM read_state WHERE article_id = ?1", params![id])?;
        }
        Ok(())
    }

    pub fn is_article_tombstoned(&self, article_id: &str) -> bool {
        self.conn
            .query_row(
                "SELECT 1 FROM rss_sync_tombstones WHERE scope = 'article' AND item_id = ?1 LIMIT 1",
                params![article_id],
                |_| Ok(true),
            )
            .optional()
            .unwrap_or(None)
            .unwrap_or(false)
    }

    pub fn clear_article_tombstone(&self, article_id: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM rss_sync_tombstones WHERE scope = 'article' AND item_id = ?1",
            params![article_id],
        )?;
        Ok(())
    }

    pub fn delete_article(
        &mut self,
        article_id: &str,
        record_tombstone: bool,
    ) -> Result<Option<DeletedArticleSnapshot>> {
        let mut snap: Option<DeletedArticleSnapshot> = self
            .conn
            .query_row(
                "SELECT id, source_id, source_name, origin, title, title_zh, summary, link,
                        image, audio_url, video_url, published, published_ts,
                        content_html, rewrite_title, rewrite_body, translation_md, fetched_at,
                        social_meta_json
                 FROM articles WHERE id = ?1",
                params![article_id],
                |r| {
                    Ok(DeletedArticleSnapshot {
                        id: r.get(0)?,
                        source_id: r.get(1)?,
                        source_name: r.get(2)?,
                        origin: r.get(3)?,
                        title: r.get(4)?,
                        title_zh: r.get(5)?,
                        summary: r.get(6)?,
                        link: r.get(7)?,
                        image: r.get(8)?,
                        audio_url: r.get(9)?,
                        video_url: r.get(10)?,
                        published: r.get(11)?,
                        published_ts: r.get(12)?,
                        content_html: r.get(13)?,
                        rewrite_title: r.get(14)?,
                        rewrite_body: r.get(15)?,
                        translation_md: r.get(16)?,
                        fetched_at: r.get(17)?,
                        social_meta_json: r.get(18)?,
                        read_at: None,
                        bookmark_saved_at: None,
                        bookmark_note: None,
                        meta_local_path: None,
                        meta_labels_json: None,
                        meta_doc_note: None,
                        meta_triage_status: None,
                        meta_reading_minutes: None,
                        meta_content_hash: None,
                        meta_updated_at: None,
                    })
                },
            )
            .optional()?;

        let Some(ref mut s) = snap else {
            return Ok(None);
        };

        s.read_at = self
            .conn
            .query_row(
                "SELECT read_at FROM read_state WHERE article_id = ?1",
                params![article_id],
                |r| r.get(0),
            )
            .optional()?;

        if let Some((saved_at, note)) = self
            .conn
            .query_row(
                "SELECT saved_at, note FROM bookmarks WHERE article_id = ?1",
                params![article_id],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)),
            )
            .optional()?
        {
            s.bookmark_saved_at = Some(saved_at);
            s.bookmark_note = note;
        }

        if let Some((local_path, labels_json, doc_note, triage_status, reading_minutes, content_hash, updated_at)) =
            self.conn
                .query_row(
                    "SELECT local_path, labels_json, doc_note, triage_status, reading_minutes, content_hash, updated_at
                     FROM article_meta WHERE article_id = ?1",
                    params![article_id],
                    |r| {
                        Ok((
                            r.get::<_, Option<String>>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, String>(5)?,
                            r.get::<_, i64>(6)?,
                        ))
                    },
                )
                .optional()?
        {
            s.meta_local_path = local_path;
            s.meta_labels_json = Some(labels_json);
            s.meta_doc_note = Some(doc_note);
            s.meta_triage_status = Some(triage_status);
            s.meta_reading_minutes = Some(reading_minutes);
            s.meta_content_hash = Some(content_hash);
            s.meta_updated_at = Some(updated_at);
        }

        let origin = s.origin.clone();
        let source_id = s.source_id.clone();
        let now = chrono::Utc::now().timestamp_millis();

        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM articles WHERE id = ?1", params![article_id])?;
        tx.execute("DELETE FROM read_state WHERE article_id = ?1", params![article_id])?;
        tx.execute("DELETE FROM bookmarks WHERE article_id = ?1", params![article_id])?;
        tx.execute("DELETE FROM article_meta WHERE article_id = ?1", params![article_id])?;
        tx.execute(
            "DELETE FROM ambient_recall_cache WHERE article_id = ?1",
            params![article_id],
        )?;
        if record_tombstone {
            tx.execute(
                "INSERT INTO rss_sync_tombstones(scope, item_id, deleted_at) VALUES('article', ?1, ?2)
                 ON CONFLICT(scope, item_id) DO UPDATE SET deleted_at = excluded.deleted_at",
                params![article_id, now],
            )?;
        }
        if origin == "obsidian" {
            tx.execute(
                "UPDATE obsidian_sources
                 SET file_count = (SELECT COUNT(*) FROM articles WHERE source_id = ?1 AND origin = 'obsidian')
                 WHERE id = ?1",
                params![source_id],
            )?;
        }
        tx.commit()?;
        Ok(snap)
    }

    pub fn restore_article(&mut self, snap: &DeletedArticleSnapshot) -> Result<bool> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "DELETE FROM rss_sync_tombstones WHERE scope = 'article' AND item_id = ?1",
            params![snap.id],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO articles(
                id, source_id, source_name, origin, title, title_zh, summary, link,
                image, audio_url, video_url, published, published_ts,
                content_html, rewrite_title, rewrite_body, translation_md, fetched_at,
                social_meta_json
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)",
            params![
                snap.id,
                snap.source_id,
                snap.source_name,
                snap.origin,
                snap.title,
                snap.title_zh,
                snap.summary,
                snap.link,
                snap.image,
                snap.audio_url,
                snap.video_url,
                snap.published,
                snap.published_ts,
                snap.content_html,
                snap.rewrite_title,
                snap.rewrite_body,
                snap.translation_md,
                snap.fetched_at,
                snap.social_meta_json,
            ],
        )?;
        if let Some(read_at) = snap.read_at {
            tx.execute(
                "INSERT OR REPLACE INTO read_state(article_id, read_at) VALUES(?1, ?2)",
                params![snap.id, read_at],
            )?;
        }
        if let Some(saved_at) = snap.bookmark_saved_at {
            tx.execute(
                "INSERT OR REPLACE INTO bookmarks(article_id, saved_at, note) VALUES(?1, ?2, ?3)",
                params![snap.id, saved_at, snap.bookmark_note],
            )?;
        }
        if snap.meta_local_path.is_some()
            || snap.meta_labels_json.is_some()
            || snap.meta_doc_note.is_some()
            || snap.meta_triage_status.is_some()
            || snap.meta_reading_minutes.is_some()
            || snap.meta_content_hash.is_some()
        {
            tx.execute(
                "INSERT OR REPLACE INTO article_meta(
                    article_id, local_path, labels_json, doc_note, triage_status, reading_minutes, content_hash, updated_at
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![
                    snap.id,
                    snap.meta_local_path,
                    snap.meta_labels_json.as_deref().unwrap_or("[]"),
                    snap.meta_doc_note.as_deref().unwrap_or(""),
                    snap.meta_triage_status.as_deref().unwrap_or(""),
                    snap.meta_reading_minutes.unwrap_or(0),
                    snap.meta_content_hash.as_deref().unwrap_or(""),
                    snap.meta_updated_at.unwrap_or_else(|| chrono::Utc::now().timestamp_millis()),
                ],
            )?;
        }
        if snap.origin == "obsidian" {
            tx.execute(
                "UPDATE obsidian_sources
                 SET file_count = (SELECT COUNT(*) FROM articles WHERE source_id = ?1 AND origin = 'obsidian')
                 WHERE id = ?1",
                params![snap.source_id],
            )?;
        }
        tx.commit()?;
        Ok(true)
    }

    pub fn set_bookmark(&self, id: &str, bookmarked: bool) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        if bookmarked {
            self.conn.execute(
                "INSERT INTO bookmarks(article_id, saved_at) VALUES(?1, ?2)
                 ON CONFLICT(article_id) DO NOTHING",
                params![id, now],
            )?;
            self.clear_sync_tombstone("bookmark", id)?;
        } else {
            self.conn
                .execute("DELETE FROM bookmarks WHERE article_id = ?1", params![id])?;
            self.record_sync_tombstone("bookmark", id, now)?;
        }
        Ok(())
    }

    pub fn insert_highlight(&self, h: &HighlightItem) -> Result<()> {
        let (color, clean_note) = clean_highlight_color_and_note(&h.color, &h.note);
        let tags_json = serde_json::to_string(&h.tags).unwrap_or_else(|_| "[]".to_string());
        let anchor_json = if h.anchor_json.is_empty() { "{}" } else { h.anchor_json.as_str() };
        self.conn.execute(
            "INSERT OR REPLACE INTO highlights(
                id, source_kind, source_id, source_title, source_author, source_url,
                quote_orig, quote_zh, note, time_label, timestamp_sec, created_at,
                color, tags_json, anchor_json, position_order, external_id, deleted_at, color_updated_at
             ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,NULL,?18)",
            params![
                h.id,
                h.source_kind,
                h.source_id,
                h.source_title,
                h.source_author,
                h.source_url,
                h.quote_orig,
                h.quote_zh,
                clean_note,
                h.time_label,
                h.timestamp_sec,
                h.created_at,
                color,
                tags_json,
                anchor_json,
                h.position_order,
                h.external_id,
                h.color_updated_at
            ],
        )?;
        let _ = self.clear_sync_tombstone("highlight", &h.id);
        Ok(())
    }

    pub fn list_highlights(
        &self,
        kind: Option<&str>,
        query: Option<&str>,
    ) -> Result<Vec<HighlightItem>> {
        let parsed = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(crate::query_dsl::ParsedQuery::parse);
        let use_dsl = parsed.as_ref().is_some_and(|p| p.has_structured_filters());
        let mut sql = String::from(
            "SELECT id, source_kind, source_id, source_title, source_author, source_url,
                    quote_orig, quote_zh, note, time_label, timestamp_sec, created_at,
                    COALESCE(color, 'amber'), COALESCE(tags_json, '[]'),
                    COALESCE(anchor_json, '{}'), COALESCE(position_order, 0), COALESCE(external_id, ''),
                    COALESCE(color_updated_at, 0)
             FROM highlights WHERE deleted_at IS NULL",
        );
        let mut bind: Vec<String> = Vec::new();
        if let Some(k) = kind.filter(|s| !s.is_empty() && *s != "all") {
            sql.push_str(" AND source_kind = ?");
            bind.push(k.to_string());
        }
        if !use_dsl {
            if let Some(q) = query.map(str::trim).filter(|s| !s.is_empty()) {
                for raw in q.split_whitespace().map(str::trim).filter(|s| !s.is_empty()) {
                    if raw.chars().count() >= 3 {
                        let fts_tok = format!("\"{}\"", raw.replace('"', "\"\""));
                        sql.push_str(
                            " AND (id IN (SELECT highlight_id FROM highlights_fts WHERE highlights_fts MATCH ?) OR source_author LIKE ? ESCAPE '!')",
                        );
                        bind.push(fts_tok);
                        bind.push(literal_pattern(raw));
                    } else {
                        append_highlight_short_token_clause(&mut sql, &mut bind, raw);
                    }
                }
            }
        }
        sql.push_str(" ORDER BY created_at DESC LIMIT 500");
        let mut stmt = self.conn.prepare(&sql)?;
        let params_refs: Vec<&dyn rusqlite::ToSql> =
            bind.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
        let rows = stmt.query_map(params_refs.as_slice(), |r| {
            let tags_raw: String = r.get(13)?;
            let tags = serde_json::from_str::<Vec<String>>(&tags_raw).unwrap_or_default();
            Ok(HighlightItem {
                id: r.get(0)?,
                source_kind: r.get(1)?,
                source_id: r.get(2)?,
                source_title: r.get(3)?,
                source_author: r.get(4)?,
                source_url: r.get(5)?,
                quote_orig: r.get(6)?,
                quote_zh: r.get(7)?,
                note: r.get(8)?,
                time_label: r.get(9)?,
                timestamp_sec: r.get(10)?,
                created_at: r.get(11)?,
                color: r.get(12)?,
                tags,
                anchor_json: r.get(14)?,
                position_order: r.get(15)?,
                external_id: r.get(16)?,
                color_updated_at: r.get(17)?,
            })
        })?;
        let mut items: Vec<HighlightItem> = Vec::new();
        for h in rows.flatten() {
            if let Some(ref pq) = parsed {
                if use_dsl && !pq.matches_highlight(&h) {
                    continue;
                }
            }
            items.push(h);
        }
        Ok(items)
    }

    pub fn list_article_doc_notes_as_highlights(
        &self,
        kind: Option<&str>,
        query: Option<&str>,
        limit: i64,
    ) -> Result<Vec<HighlightItem>> {
        let kind_filter = kind.filter(|s| !s.is_empty() && *s != "all");
        if let Some(k) = kind_filter {
            if !matches!(k, "article" | "obsidian" | "doc_note") {
                return Ok(Vec::new());
            }
        }
        let mut stmt = self.conn.prepare(
            "SELECT am.article_id,
                    COALESCE(am.doc_note, ''),
                    COALESCE(am.labels_json, '[]'),
                    COALESCE(am.updated_at, 0),
                    COALESCE(a.origin, 'article'),
                    COALESCE(a.title, ''),
                    COALESCE(a.title_zh, ''),
                    COALESCE(a.source_name, ''),
                    COALESCE(a.link, '')
             FROM article_meta am
             LEFT JOIN articles a ON a.id = am.article_id
             WHERE TRIM(COALESCE(am.doc_note, '')) != ''
             ORDER BY am.updated_at DESC
             LIMIT ?1",
        )?;
        let q_tokens: Vec<String> = query
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|q| {
                q.split_whitespace()
                    .map(|t| t.trim().trim_start_matches('#').to_lowercase())
                    .filter(|t| !t.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let rows = stmt.query_map(params![limit.clamp(1, 500)], |r| {
            let article_id: String = r.get(0)?;
            let doc_note: String = r.get(1)?;
            let labels_raw: String = r.get(2)?;
            let updated_at: i64 = r.get(3)?;
            let origin: String = r.get(4)?;
            let title: String = r.get(5)?;
            let title_zh: String = r.get(6)?;
            let source_name: String = r.get(7)?;
            let link: String = r.get(8)?;
            let tags = serde_json::from_str::<Vec<String>>(&labels_raw).unwrap_or_default();
            let source_kind = if origin == "obsidian" {
                "obsidian".to_string()
            } else {
                "article".to_string()
            };
            let display_title = if !title_zh.trim().is_empty() {
                title_zh.trim().to_string()
            } else if !title.trim().is_empty() {
                title.trim().to_string()
            } else {
                "已保存文章".to_string()
            };
            Ok(HighlightItem {
                id: format!("docnote:{article_id}"),
                source_kind,
                source_id: article_id,
                source_title: display_title,
                source_author: source_name,
                source_url: link,
                quote_orig: String::new(),
                quote_zh: String::new(),
                note: doc_note.trim().to_string(),
                time_label: String::new(),
                timestamp_sec: None,
                created_at: updated_at,
                color: "amber".to_string(),
                tags,
                anchor_json: r#"{"kind":"doc_note"}"#.to_string(),
                position_order: 0.0,
                external_id: String::new(),
                color_updated_at: 0,
            })
        })?;
        let mut items = Vec::new();
        for item in rows.flatten() {
            if let Some(k) = kind_filter {
                if k != "doc_note" && item.source_kind != k {
                    continue;
                }
            }
            if !q_tokens.is_empty() {
                let hay = format!(
                    "{} {} {} {}",
                    item.note,
                    item.source_title,
                    item.source_author,
                    item.tags.join(" ")
                )
                .to_lowercase();
                if !q_tokens.iter().all(|tok| hay.contains(tok)) {
                    continue;
                }
            }
            items.push(item);
        }
        Ok(items)
    }

    pub fn count_highlights_by_kind(&self, source_kind: &str) -> Result<HashMap<String, i64>> {
        let mut stmt = self.conn.prepare(
            "SELECT source_id, COUNT(*) FROM highlights WHERE source_kind = ?1 AND deleted_at IS NULL GROUP BY source_id",
        )?;
        let map = stmt
            .query_map(params![source_kind], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })?
            .flatten()
            .collect();
        Ok(map)
    }

    pub fn list_highlights_limit(&self, limit: i64) -> Result<Vec<HighlightItem>> {
        let cap = limit.clamp(1, 1000);
        let mut stmt = self.conn.prepare(
            "SELECT id, source_kind, source_id, source_title, source_author, source_url,
                    quote_orig, quote_zh, note, time_label, timestamp_sec, created_at,
                    COALESCE(color, 'amber'), COALESCE(tags_json, '[]'),
                    COALESCE(anchor_json, '{}'), COALESCE(position_order, 0), COALESCE(external_id, ''),
                    COALESCE(color_updated_at, 0)
             FROM highlights WHERE deleted_at IS NULL
             ORDER BY created_at DESC LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![cap], |r| {
            let tags_raw: String = r.get(13)?;
            let tags = serde_json::from_str::<Vec<String>>(&tags_raw).unwrap_or_default();
            Ok(HighlightItem {
                id: r.get(0)?,
                source_kind: r.get(1)?,
                source_id: r.get(2)?,
                source_title: r.get(3)?,
                source_author: r.get(4)?,
                source_url: r.get(5)?,
                quote_orig: r.get(6)?,
                quote_zh: r.get(7)?,
                note: r.get(8)?,
                time_label: r.get(9)?,
                timestamp_sec: r.get(10)?,
                created_at: r.get(11)?,
                color: r.get(12)?,
                tags,
                anchor_json: r.get(14)?,
                position_order: r.get(15)?,
                external_id: r.get(16)?,
                color_updated_at: r.get(17)?,
            })
        })?;
        Ok(rows.flatten().collect())
    }

    pub fn count_highlights(&self) -> Result<i64> {
        let count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM highlights WHERE deleted_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        Ok(count)
    }

    /// Recalls highlights matching short (2+ char) terms in primary content fields ONLY
    /// (`quote_orig`, `quote_zh`, `note`, `tags_json`), explicitly excluding `source_title`
    /// so book titles cannot hijack ambient recall.
    pub fn recall_highlights_by_short_terms(
        &self,
        terms: &[String],
        limit: i64,
    ) -> Result<Vec<HighlightItem>> {
        let mut clean_terms: Vec<String> = Vec::new();
        for t in terms {
            let trimmed = t.trim();
            if trimmed.chars().count() >= 2 && !clean_terms.iter().any(|x| x == trimmed) {
                clean_terms.push(trimmed.to_string());
            }
            if clean_terms.len() >= 6 {
                break;
            }
        }
        if clean_terms.is_empty() {
            return Ok(Vec::new());
        }
        let mut sql = String::from(
            "SELECT id, source_kind, source_id, source_title, source_author, source_url,
                    quote_orig, quote_zh, note, time_label, timestamp_sec, created_at,
                    COALESCE(color, 'amber'), COALESCE(tags_json, '[]'),
                    COALESCE(anchor_json, '{}'), COALESCE(position_order, 0), COALESCE(external_id, ''),
                    COALESCE(color_updated_at, 0)
             FROM highlights
             WHERE deleted_at IS NULL AND (",
        );
        let mut bind: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        for (idx, term) in clean_terms.iter().enumerate() {
            if idx > 0 {
                sql.push_str(" OR ");
            }
            sql.push_str("(quote_orig LIKE ? ESCAPE '!' OR quote_zh LIKE ? ESCAPE '!' OR note LIKE ? ESCAPE '!' OR tags_json LIKE ? ESCAPE '!')");
            let pat = literal_pattern(term);
            for _ in 0..4 {
                bind.push(Box::new(pat.clone()));
            }
        }
        sql.push_str(") ORDER BY created_at DESC LIMIT ?");
        let cap = limit.clamp(1, 300);
        bind.push(Box::new(cap));
        let params_refs: Vec<&dyn rusqlite::ToSql> = bind.iter().map(|b| b.as_ref()).collect();
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_refs.as_slice(), |r| {
            let tags_raw: String = r.get(13)?;
            let tags = serde_json::from_str::<Vec<String>>(&tags_raw).unwrap_or_default();
            Ok(HighlightItem {
                id: r.get(0)?,
                source_kind: r.get(1)?,
                source_id: r.get(2)?,
                source_title: r.get(3)?,
                source_author: r.get(4)?,
                source_url: r.get(5)?,
                quote_orig: r.get(6)?,
                quote_zh: r.get(7)?,
                note: r.get(8)?,
                time_label: r.get(9)?,
                timestamp_sec: r.get(10)?,
                created_at: r.get(11)?,
                color: r.get(12)?,
                tags,
                anchor_json: r.get(14)?,
                position_order: r.get(15)?,
                external_id: r.get(16)?,
                color_updated_at: r.get(17)?,
            })
        })?;
        Ok(rows.flatten().collect())
    }

    pub fn fts_recall_highlights_by_terms(
        &self,
        terms: &[String],
        limit: i64,
    ) -> Result<Vec<HighlightItem>> {
        let mut or_parts: Vec<String> = Vec::new();
        for t in terms {
            let clean = t.trim();
            if clean.chars().count() >= 3 {
                or_parts.push(format!("\"{}\"", clean.replace('"', "\"\"")));
            }
            if or_parts.len() >= 10 {
                break;
            }
        }
        if or_parts.is_empty() {
            return self.list_highlights_limit(limit);
        }
        let fts_expr = or_parts.join(" OR ");
        let cap = limit.clamp(1, 500);
        let mut stmt = self.conn.prepare(
            "SELECT h.id, h.source_kind, h.source_id, h.source_title, h.source_author, h.source_url,
                    h.quote_orig, h.quote_zh, h.note, h.time_label, h.timestamp_sec, h.created_at,
                    COALESCE(h.color, 'amber'), COALESCE(h.tags_json, '[]'),
                    COALESCE(h.anchor_json, '{}'), COALESCE(h.position_order, 0), COALESCE(h.external_id, ''),
                    COALESCE(h.color_updated_at, 0)
             FROM highlights h
             JOIN highlights_fts f ON f.highlight_id = h.id
             WHERE highlights_fts MATCH ?1 AND h.deleted_at IS NULL
             ORDER BY bm25(highlights_fts), h.created_at DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![fts_expr, cap], |r| {
            let tags_raw: String = r.get(13)?;
            let tags = serde_json::from_str::<Vec<String>>(&tags_raw).unwrap_or_default();
            Ok(HighlightItem {
                id: r.get(0)?,
                source_kind: r.get(1)?,
                source_id: r.get(2)?,
                source_title: r.get(3)?,
                source_author: r.get(4)?,
                source_url: r.get(5)?,
                quote_orig: r.get(6)?,
                quote_zh: r.get(7)?,
                note: r.get(8)?,
                time_label: r.get(9)?,
                timestamp_sec: r.get(10)?,
                created_at: r.get(11)?,
                color: r.get(12)?,
                tags,
                anchor_json: r.get(14)?,
                position_order: r.get(15)?,
                external_id: r.get(16)?,
                color_updated_at: r.get(17)?,
            })
        })?;
        Ok(rows.flatten().collect())
    }

    // ── Ambient Recall Cache, Dismiss & Multi-Pool Article Recall ──────────

    pub fn get_ambient_cache(
        &self,
        article_id: &str,
    ) -> Result<Option<(bool, String, String, i64)>> {
        let row = self
            .conn
            .query_row(
                "SELECT hydrated, engine, payload_json, updated_at
                 FROM ambient_recall_cache WHERE article_id = ?1",
                params![article_id],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)? != 0,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn put_ambient_cache(
        &self,
        article_id: &str,
        hydrated: bool,
        engine: &str,
        payload_json: &str,
    ) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        self.conn.execute(
            "INSERT INTO ambient_recall_cache(article_id, hydrated, engine, payload_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(article_id) DO UPDATE SET
               hydrated = excluded.hydrated,
               engine = excluded.engine,
               payload_json = excluded.payload_json,
               updated_at = excluded.updated_at",
            params![article_id, if hydrated { 1 } else { 0 }, engine, payload_json, now],
        )?;
        Ok(())
    }

    pub fn delete_ambient_cache(&self, article_id: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM ambient_recall_cache WHERE article_id = ?1",
            params![article_id],
        )?;
        Ok(())
    }

    pub fn dismiss_ambient_target(&self, article_id: &str, target_key: &str) -> Result<()> {
        let aid = article_id.trim();
        let tk = target_key.trim();
        if aid.is_empty() || tk.is_empty() {
            return Ok(());
        }
        let now = chrono::Utc::now().timestamp_millis();
        self.conn.execute(
            "INSERT OR REPLACE INTO ambient_dismissed(article_id, target_key, created_at)
             VALUES (?1, ?2, ?3)",
            params![aid, tk, now],
        )?;
        Ok(())
    }

    pub fn list_dismissed_ambient_keys(&self, article_id: &str) -> Result<HashSet<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT target_key FROM ambient_dismissed WHERE article_id = ?1")?;
        let rows = stmt.query_map(params![article_id], |r| r.get::<_, String>(0))?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    /// Multi-pool article recall for Ambient Recall ("记忆闪电").
    /// Deduplicates strictly by priority: clip > bookmark > read_article > extension_article.
    /// Excludes bulk `mark_all_read` noise from the read_article pool.
    pub fn recall_ambient_article_candidates(
        &self,
        exclude_article_id: Option<&str>,
        fts_terms: &[String],
        short_terms: &[String],
    ) -> Result<Vec<AmbientArticleCandidate>> {
        let mut out: Vec<AmbientArticleCandidate> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        if let Some(ex) = exclude_article_id.filter(|s| !s.is_empty()) {
            seen.insert(ex.to_string());
        }

        let mut fts_parts: Vec<String> = Vec::new();
        for t in fts_terms {
            let clean = t.trim();
            if clean.chars().count() >= 3 {
                fts_parts.push(format!("\"{}\"", clean.replace('"', "\"\"")));
            }
            if fts_parts.len() >= 16 {
                break;
            }
        }
        let fts_expr: Option<String> = if fts_parts.is_empty() {
            None
        } else {
            Some(fts_parts.join(" OR "))
        };

        let clean_shorts: Vec<String> = short_terms
            .iter()
            .map(|s| s.trim().to_lowercase())
            .filter(|s| s.chars().count() >= 2)
            .take(8)
            .collect();

        const SELECT_COLS: &str = "
            a.id, a.source_id,
            COALESCE(NULLIF(qs.custom_name,''), NULLIF(pf.title,''), NULLIF(os.name,''), NULLIF(a.source_name,''), qs.name, a.source_id) AS sname,
            a.origin, a.title, a.title_zh, a.summary, a.link, a.image,
            a.audio_url, a.video_url, a.published, a.published_ts,
            SUBSTR(COALESCE(a.content_html,''), 1, 5000),
            a.rewrite_title,
            SUBSTR(COALESCE(a.rewrite_body,''), 1, 5000),
            SUBSTR(COALESCE(a.translation_md,''), 1, 3500),
            (rs.article_id IS NOT NULL) AS is_read,
            (bm.article_id IS NOT NULL) AS is_bookmarked,
            am.local_path,
            COALESCE(am.labels_json, '[]') AS labels_json,
            COALESCE(am.doc_note, '') AS doc_note,
            COALESCE(am.triage_status, '') AS triage_status,
            COALESCE(am.reading_minutes, 0) AS reading_minutes,
            a.social_meta_json";

        fn map_row(r: &rusqlite::Row<'_>, kind: &str) -> rusqlite::Result<AmbientArticleCandidate> {
            let content_s: String = r.get(13)?;
            let rw_s: String = r.get(15)?;
            let tr_s: String = r.get(16)?;
            let labels_raw: String = r.get(20)?;
            let labels = serde_json::from_str::<Vec<String>>(&labels_raw).unwrap_or_default();
            let note_raw: String = r.get(21)?;
            let activity_ts: i64 = r.get(25)?;
            let art = RssArticle {
                id: r.get(0)?,
                source_id: r.get(1)?,
                source_name: r.get(2)?,
                origin: r.get(3)?,
                title: r.get(4)?,
                title_zh: r.get(5)?,
                summary: r.get(6)?,
                link: r.get(7)?,
                image: r.get(8)?,
                audio_url: r.get(9)?,
                video_url: r.get(10)?,
                published: r.get(11)?,
                published_ts: r.get(12)?,
                content_html: if content_s.is_empty() { None } else { Some(content_s) },
                rewrite_title: r.get(14)?,
                has_rewrite: !rw_s.is_empty(),
                has_translation: !tr_s.is_empty(),
                rewrite_body: if rw_s.is_empty() { None } else { Some(rw_s) },
                translation_md: if tr_s.is_empty() { None } else { Some(tr_s) },
                is_read: r.get::<_, i32>(17)? != 0,
                is_bookmarked: r.get::<_, i32>(18)? != 0,
                local_path: r.get(19)?,
                labels,
                doc_note: if note_raw.is_empty() { None } else { Some(note_raw) },
                triage_status: r.get(22)?,
                reading_minutes: r.get(23)?,
                highlight_count: 0,
                social_meta_json: r.get(24)?,
            };
            Ok(AmbientArticleCandidate {
                article: art,
                memory_kind: kind.to_string(),
                activity_ts,
            })
        }

        let build_short_clause = |shorts: &[String], title_only: bool, start_idx: usize| -> (String, Vec<String>) {
            let mut clauses = Vec::new();
            let mut binds = Vec::new();
            for (i, s) in shorts.iter().enumerate() {
                let p = format!("?{}", start_idx + i);
                if title_only {
                    clauses.push(format!(
                        "(INSTR(LOWER(a.title), {p}) > 0 OR INSTR(LOWER(COALESCE(a.title_zh,'')), {p}) > 0)"
                    ));
                } else {
                    clauses.push(format!(
                        "(INSTR(LOWER(a.title), {p}) > 0 OR INSTR(LOWER(COALESCE(a.title_zh,'')), {p}) > 0 OR INSTR(LOWER(COALESCE(a.summary,'')), {p}) > 0)"
                    ));
                }
                binds.push(s.clone());
            }
            (clauses.join(" OR "), binds)
        };

        let push_rows = |sql: &str,
                         bind: &[rusqlite::types::Value],
                         kind: &str,
                         out: &mut Vec<AmbientArticleCandidate>,
                         seen: &mut HashSet<String>| {
            if let Ok(mut stmt) = self.conn.prepare(sql) {
                let params_iter = bind.iter().map(|v| v as &dyn rusqlite::ToSql);
                if let Ok(rows) = stmt.query_map(rusqlite::params_from_iter(params_iter), |r| {
                    map_row(r, kind)
                }) {
                    for cand in rows.flatten() {
                        if seen.insert(cand.article.id.clone()) {
                            out.push(cand);
                        }
                    }
                }
            }
        };

        // Helper for pool queries (FTS first, then short terms, then recent fallback if requested)
        let recall_pool = |join_clause: &str,
                           where_clause: &str,
                           ts_expr: &str,
                           order_expr: &str,
                           kind: &str,
                           fts_limit: i64,
                           short_limit: i64,
                           recent_limit: i64,
                           short_title_only: bool,
                           out: &mut Vec<AmbientArticleCandidate>,
                           seen: &mut HashSet<String>| {
            if let Some(ref expr) = fts_expr {
                let sql = format!(
                    "SELECT {SELECT_COLS}, {ts_expr} AS act_ts
                     FROM articles a
                     JOIN articles_fts f ON f.article_id = a.id
                     LEFT JOIN qiaomu_sources qs ON qs.id = a.source_id
                     LEFT JOIN personal_feeds pf ON pf.id = a.source_id
                     LEFT JOIN obsidian_sources os ON os.id = a.source_id
                     LEFT JOIN read_state rs ON rs.article_id = a.id
                     LEFT JOIN bookmarks bm ON bm.article_id = a.id
                     LEFT JOIN article_meta am ON am.article_id = a.id
                     {join_clause}
                     WHERE articles_fts MATCH ?1 AND ({where_clause})
                     ORDER BY bm25(articles_fts), {order_expr}
                     LIMIT ?2"
                );
                let binds = vec![
                    rusqlite::types::Value::from(expr.clone()),
                    rusqlite::types::Value::from(fts_limit),
                ];
                push_rows(&sql, &binds, kind, out, seen);
            }

            if !clean_shorts.is_empty() {
                let (sc, sb) = build_short_clause(&clean_shorts, short_title_only, 1);
                let lim_idx = sb.len() + 1;
                let sql = format!(
                    "SELECT {SELECT_COLS}, {ts_expr} AS act_ts
                     FROM articles a
                     LEFT JOIN qiaomu_sources qs ON qs.id = a.source_id
                     LEFT JOIN personal_feeds pf ON pf.id = a.source_id
                     LEFT JOIN obsidian_sources os ON os.id = a.source_id
                     LEFT JOIN read_state rs ON rs.article_id = a.id
                     LEFT JOIN bookmarks bm ON bm.article_id = a.id
                     LEFT JOIN article_meta am ON am.article_id = a.id
                     {join_clause}
                     WHERE ({where_clause}) AND ({sc})
                     ORDER BY {order_expr}
                     LIMIT ?{lim_idx}"
                );
                let mut binds: Vec<rusqlite::types::Value> =
                    sb.into_iter().map(rusqlite::types::Value::from).collect();
                binds.push(rusqlite::types::Value::from(short_limit));
                push_rows(&sql, &binds, kind, out, seen);
            }

            if recent_limit > 0 {
                let sql = format!(
                    "SELECT {SELECT_COLS}, {ts_expr} AS act_ts
                     FROM articles a
                     LEFT JOIN qiaomu_sources qs ON qs.id = a.source_id
                     LEFT JOIN personal_feeds pf ON pf.id = a.source_id
                     LEFT JOIN obsidian_sources os ON os.id = a.source_id
                     LEFT JOIN read_state rs ON rs.article_id = a.id
                     LEFT JOIN bookmarks bm ON bm.article_id = a.id
                     LEFT JOIN article_meta am ON am.article_id = a.id
                     {join_clause}
                     WHERE ({where_clause})
                     ORDER BY {order_expr}
                     LIMIT ?1"
                );
                let binds = vec![rusqlite::types::Value::from(recent_limit)];
                push_rows(&sql, &binds, kind, out, seen);
            }
        };

        // 1. L1 Clippings & Obsidian local documents
        recall_pool(
            "",
            "a.origin = 'obsidian'",
            "COALESCE(NULLIF(a.published_ts, 0), a.fetched_at, 0)",
            "a.published_ts DESC, a.fetched_at DESC",
            "clip",
            40,
            24,
            80,
            false,
            &mut out,
            &mut seen,
        );

        // 2. L1 Bookmarks
        recall_pool(
            "",
            "bm.article_id IS NOT NULL",
            "COALESCE(bm.saved_at, a.published_ts, 0)",
            "bm.saved_at DESC",
            "bookmark",
            40,
            24,
            100,
            false,
            &mut out,
            &mut seen,
        );

        // 3. L2 Genuinely read articles (exclude bulk mark_all_read noise)
        const GENUINE_READ_WHERE: &str = "rs.article_id IS NOT NULL AND (
            EXISTS (SELECT 1 FROM study_pulse sp WHERE sp.item_id = a.id AND sp.seconds >= 12.0)
            OR EXISTS (SELECT 1 FROM behavior_events be WHERE be.item_id = a.id AND be.event_type IN ('read', 'dwell', 'open', 'bookmark', 'highlight'))
            OR (SELECT COUNT(*) FROM read_state rs2 WHERE rs2.read_at = rs.read_at) <= 3
        )";
        recall_pool(
            "",
            GENUINE_READ_WHERE,
            "COALESCE(rs.read_at, a.published_ts, 0)",
            "rs.read_at DESC",
            "read_article",
            40,
            24,
            60,
            false,
            &mut out,
            &mut seen,
        );

        // 4. L3 Extension articles (unread only, FTS or short title match, substantive content required)
        recall_pool(
            "",
            "a.origin != 'obsidian' AND bm.article_id IS NULL AND rs.article_id IS NULL AND (LENGTH(TRIM(a.summary)) >= 24 OR LENGTH(TRIM(COALESCE(a.rewrite_body,''))) >= 40 OR LENGTH(TRIM(COALESCE(a.content_html,''))) >= 80)",
            "COALESCE(NULLIF(a.published_ts, 0), a.fetched_at, 0)",
            "a.published_ts DESC",
            "extension_article",
            36,
            20,
            0,
            true,
            &mut out,
            &mut seen,
        );

        Ok(out)
    }

    pub fn get_highlight(&self, id: &str) -> Result<Option<HighlightItem>> {
        self.conn
            .prepare_cached(
                "SELECT id, source_kind, source_id, source_title, source_author, source_url,
                        quote_orig, quote_zh, note, time_label, timestamp_sec, created_at,
                        COALESCE(color, 'amber'), COALESCE(tags_json, '[]'),
                        COALESCE(anchor_json, '{}'), COALESCE(position_order, 0), COALESCE(external_id, ''),
                        COALESCE(color_updated_at, 0)
                 FROM highlights WHERE id = ?1 AND deleted_at IS NULL",
            )?
            .query_row(
                params![id],
                |r| {
                    let tags_raw: String = r.get(13)?;
                    let tags = serde_json::from_str::<Vec<String>>(&tags_raw).unwrap_or_default();
                    Ok(HighlightItem {
                        id: r.get(0)?,
                        source_kind: r.get(1)?,
                        source_id: r.get(2)?,
                        source_title: r.get(3)?,
                        source_author: r.get(4)?,
                        source_url: r.get(5)?,
                        quote_orig: r.get(6)?,
                        quote_zh: r.get(7)?,
                        note: r.get(8)?,
                        time_label: r.get(9)?,
                        timestamp_sec: r.get(10)?,
                        created_at: r.get(11)?,
                        color: r.get(12)?,
                        tags,
                        anchor_json: r.get(14)?,
                        position_order: r.get(15)?,
                        external_id: r.get(16)?,
                        color_updated_at: r.get(17)?,
                    })
                },
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn update_highlight_note(&self, id: &str, note: &str) -> Result<()> {
        let existing_color: String = self
            .conn
            .query_row(
                "SELECT COALESCE(color, 'amber') FROM highlights WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_else(|| "amber".to_string());
        let (norm_color, clean_note) = clean_highlight_color_and_note(&existing_color, note);
        self.conn.execute(
            "UPDATE highlights SET note = ?2, color = ?3 WHERE id = ?1",
            params![id, clean_note, norm_color],
        )?;
        Ok(())
    }

    pub fn update_highlight_color(&self, id: &str, color: &str) -> Result<String> {
        let norm_color = parse_strict_highlight_color(color).ok_or_else(|| {
            anyhow::anyhow!("无效的划线颜色: {color}（支持 amber/rose/violet/sky/emerald）")
        })?;
        let now = chrono::Utc::now().timestamp_millis();
        // 改色保留原划线的直线或波浪线。单条语句返回实际保存值。
        self.conn.query_row(
            "UPDATE highlights
             SET color = ?2 || CASE
                 WHEN color LIKE '%:underline' THEN ':underline'
                 WHEN color LIKE '%:wavy' THEN ':wavy'
                 ELSE '' END,
                 color_updated_at = MAX(COALESCE(color_updated_at, 0) + 1, ?3)
             WHERE id = ?1 AND deleted_at IS NULL RETURNING color",
            params![id, norm_color, now],
            |row| row.get(0),
        ).optional()?.ok_or_else(|| anyhow::anyhow!("未找到划线: {id}"))
    }

    pub fn delete_highlight(&self, id: &str) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        self.conn
            .execute("DELETE FROM highlights WHERE id = ?1", params![id])?;
        let _ = self.record_sync_tombstone("highlight", id, now);
        Ok(())
    }

    pub fn mark_all_read(&self, origin: Option<&str>, source_id: Option<&str>) -> Result<usize> {
        let now = chrono::Utc::now().timestamp_millis();
        let count = match (origin, source_id) {
            (_, Some(sid)) if !sid.is_empty() => self.conn.execute(
                "INSERT OR IGNORE INTO read_state(article_id, read_at)
                 SELECT id, ?1 FROM articles WHERE source_id = ?2",
                params![now, sid],
            )?,
            (Some(o), _) if !o.is_empty() => self.conn.execute(
                "INSERT OR IGNORE INTO read_state(article_id, read_at)
                 SELECT id, ?1 FROM articles WHERE origin = ?2",
                params![now, o],
            )?,
            _ => self.conn.execute(
                "INSERT OR IGNORE INTO read_state(article_id, read_at)
                 SELECT id, ?1 FROM articles",
                params![now],
            )?,
        };
        Ok(count)
    }

    // 只写界面选中的已入库文章。空数组不扩大范围，重复点击不改变阅读时间。
    pub fn batch_mark_articles_read(&self, article_ids: &[String]) -> Result<usize> {
        if article_ids.is_empty() {
            return Ok(0);
        }
        Ok(self.conn.execute(
            "INSERT OR IGNORE INTO read_state(article_id, read_at)
             SELECT id, ?1 FROM articles WHERE id IN (SELECT value FROM json_each(?2))",
            params![chrono::Utc::now().timestamp_millis(), serde_json::to_string(article_ids)?],
        )?)
    }

    pub fn batch_mark_sources_read(&self, source_ids: &[String]) -> Result<usize> {
        if source_ids.is_empty() {
            return Ok(0);
        }
        let now = chrono::Utc::now().timestamp_millis();
        let tx = self.conn.unchecked_transaction()?;
        let mut total = 0usize;
        for sid in source_ids {
            let clean = sid.trim();
            if clean.is_empty() {
                continue;
            }
            total += tx.execute(
                "INSERT OR IGNORE INTO read_state(article_id, read_at)
                 SELECT id, ?1 FROM articles WHERE source_id = ?2",
                params![now, clean],
            )?;
        }
        tx.commit()?;
        Ok(total)
    }

    /// 划线存文章编号。速览也可能只有文章编号。按主键批量取回来源，不取正文。
    pub(crate) fn recommendation_articles(&self, ids: &[&str]) -> Result<HashMap<String, (String, String)>> {
        if ids.is_empty() { return Ok(HashMap::new()); }
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, source_id, title FROM articles WHERE id IN (SELECT value FROM json_each(?1))",
        )?;
        let rows = stmt.query_map([serde_json::to_string(ids)?], |row| {
            Ok((row.get(0)?, (row.get(1)?, row.get(2)?)))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn record_behavior_event(
        &self,
        item_id: &str,
        item_kind: &str,
        source_id: &str,
        event_type: &str,
        value: f64,
        meta_text: &str,
    ) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        self.conn.execute(
            "INSERT INTO behavior_events(item_id, item_kind, source_id, event_type, value, meta_text, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![item_id, item_kind, source_id, event_type, value, meta_text, now],
        )?;
        // Prune very old events (> 180 days) lazily to keep SQLite nimble
        let cutoff = now - 180_i64 * 86_400_000;
        let _ = self.conn.execute(
            "DELETE FROM behavior_events WHERE created_at < ?1",
            params![cutoff],
        );
        Ok(())
    }

    pub fn list_recent_behavior_events(&self, days: i64, limit: i64) -> Result<Vec<BehaviorEvent>> {
        let cutoff = chrono::Utc::now().timestamp_millis() - days * 86_400_000;
        let mut stmt = self.conn.prepare(
            "SELECT id, item_id, item_kind, source_id, event_type, value, meta_text, created_at
             FROM behavior_events
             WHERE created_at >= ?1
             ORDER BY created_at DESC, id DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![cutoff, limit], |r| {
            Ok(BehaviorEvent {
                id: r.get(0)?,
                item_id: r.get(1)?,
                item_kind: r.get(2)?,
                source_id: r.get(3)?,
                event_type: r.get(4)?,
                value: r.get(5)?,
                meta_text: r.get(6)?,
                created_at: r.get(7)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn record_impressions(&self, items: &[(String, String)]) -> Result<usize> {
        if items.is_empty() {
            return Ok(0);
        }
        let now = chrono::Utc::now().timestamp_millis();
        let mut count = 0usize;
        for (item_id, source_id) in items.iter().take(120) {
            let id = item_id.trim();
            if id.is_empty() {
                continue;
            }
            let sid = source_id.trim();
            self.conn.execute(
                "INSERT INTO article_impressions(item_id, source_id, seen_count, last_seen_at)
                 VALUES (?1, ?2, 1, ?3)
                 ON CONFLICT(item_id) DO UPDATE SET
                   source_id = CASE WHEN excluded.source_id <> '' THEN excluded.source_id ELSE article_impressions.source_id END,
                   seen_count = MIN(article_impressions.seen_count + 1, 50),
                   last_seen_at = excluded.last_seen_at",
                params![id, sid, now],
            )?;
            count += 1;
        }
        let cutoff = now - 14_i64 * 86_400_000;
        let _ = self.conn.execute(
            "DELETE FROM article_impressions WHERE last_seen_at < ?1",
            params![cutoff],
        );
        Ok(count)
    }

    pub fn list_recent_impressions(
        &self,
        days: i64,
    ) -> Result<(std::collections::HashMap<String, i64>, std::collections::HashMap<String, i64>)> {
        let cutoff = chrono::Utc::now().timestamp_millis() - days * 86_400_000;
        let mut stmt = self.conn.prepare(
            "SELECT item_id, source_id, seen_count
             FROM article_impressions
             WHERE last_seen_at >= ?1",
        )?;
        let mut by_item = std::collections::HashMap::new();
        let mut by_source = std::collections::HashMap::new();
        let rows = stmt.query_map(params![cutoff], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })?;
        for row in rows.flatten() {
            let (item_id, source_id, seen) = row;
            by_item.insert(item_id, seen);
            if !source_id.is_empty() {
                *by_source.entry(source_id).or_insert(0) += seen;
            }
        }
        Ok((by_item, by_source))
    }

    pub fn get_hn_discussion(&self, hn_id: &str) -> Result<Option<HnDiscussionRow>> {
        self.conn
            .query_row(
                "SELECT hn_id, story_json, comments_json, translations_json, best_comments_json, article_json, comments_status, source_mode, fetched_at
                 FROM hn_discussions
                 WHERE hn_id = ?1",
                params![hn_id],
                |r| {
                    Ok(HnDiscussionRow {
                        hn_id: r.get(0)?,
                        story_json: r.get(1)?,
                        comments_json: r.get(2)?,
                        translations_json: r.get(3)?,
                        best_comments_json: r.get(4)?,
                        article_json: r.get(5)?,
                        comments_status: r.get(6)?,
                        source_mode: r.get(7)?,
                        fetched_at: r.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn upsert_hn_discussion(&self, row: &HnDiscussionRow) -> Result<()> {
        self.conn.execute(
            "INSERT INTO hn_discussions(
                hn_id, story_json, comments_json, translations_json, best_comments_json,
                article_json, comments_status, source_mode, fetched_at
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(hn_id) DO UPDATE SET
                story_json = excluded.story_json,
                comments_json = excluded.comments_json,
                translations_json = excluded.translations_json,
                best_comments_json = excluded.best_comments_json,
                article_json = excluded.article_json,
                comments_status = excluded.comments_status,
                source_mode = excluded.source_mode,
                fetched_at = excluded.fetched_at",
            params![
                row.hn_id,
                row.story_json,
                row.comments_json,
                row.translations_json,
                row.best_comments_json,
                row.article_json,
                row.comments_status,
                row.source_mode,
                row.fetched_at,
            ],
        )?;
        Ok(())
    }

    pub fn get_youtube_summary(&self, video_id: &str) -> Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT summary_json FROM youtube_summaries WHERE video_id = ?1",
                params![video_id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn upsert_youtube_summary(
        &self,
        video_id: &str,
        summary_json: &str,
        updated_at: i64,
    ) -> Result<()> {
        self.conn.execute(
            "INSERT INTO youtube_summaries(video_id, summary_json, updated_at)
             VALUES(?1, ?2, ?3)
             ON CONFLICT(video_id) DO UPDATE SET
                summary_json = excluded.summary_json,
                updated_at = excluded.updated_at",
            params![video_id, summary_json, updated_at],
        )?;
        Ok(())
    }

    // ── Known English Words (Difficult-Words Threshold Suppression) ─────────
    pub fn list_known_words(&self) -> Result<Vec<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT lemma FROM known_words ORDER BY created_at DESC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn add_known_word(&self, lemma: &str) -> Result<()> {
        let clean = lemma.trim().to_ascii_lowercase();
        if clean.is_empty() {
            return Ok(());
        }
        let now = chrono::Utc::now().timestamp_millis();
        self.conn.execute(
            "INSERT OR REPLACE INTO known_words (lemma, created_at) VALUES (?1, ?2)",
            params![clean, now],
        )?;
        let _ = self.clear_sync_tombstone("known_word", &clean);
        Ok(())
    }

    pub fn remove_known_word(&self, lemma: &str) -> Result<()> {
        let clean = lemma.trim().to_ascii_lowercase();
        let now = chrono::Utc::now().timestamp_millis();
        self.conn
            .execute("DELETE FROM known_words WHERE lemma = ?1", params![clean])?;
        if !clean.is_empty() {
            let _ = self.record_sync_tombstone("known_word", &clean, now);
        }
        Ok(())
    }

    // ── Full-App Multi-Device Sync Helpers ──────────────────────────────────

    pub fn record_sync_tombstone(&self, scope: &str, item_id: &str, deleted_at: i64) -> Result<()> {
        if item_id.trim().is_empty() {
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO rss_sync_tombstones(scope, item_id, deleted_at) VALUES(?1, ?2, ?3)
             ON CONFLICT(scope, item_id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)",
            params![scope, item_id, deleted_at],
        )?;
        Ok(())
    }

    pub fn clear_sync_tombstone(&self, scope: &str, item_id: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM rss_sync_tombstones WHERE scope = ?1 AND item_id = ?2",
            params![scope, item_id],
        )?;
        Ok(())
    }

    pub fn list_sync_tombstones(&self, scope: &str) -> HashMap<String, i64> {
        let mut out = HashMap::new();
        let Ok(mut stmt) = self
            .conn
            .prepare("SELECT item_id, deleted_at FROM rss_sync_tombstones WHERE scope = ?1")
        else {
            return out;
        };
        let Ok(rows) = stmt.query_map(params![scope], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) else {
            return out;
        };
        for row in rows.flatten() {
            out.insert(row.0, row.1);
        }
        out
    }

    pub fn merge_sync_tombstones(&self, scope: &str, map: &HashMap<String, i64>) -> Result<()> {
        if map.is_empty() {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction()?;
        for (id, ts) in map {
            if id.trim().is_empty() {
                continue;
            }
            tx.execute(
                "INSERT INTO rss_sync_tombstones(scope, item_id, deleted_at) VALUES(?1, ?2, ?3)
                 ON CONFLICT(scope, item_id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)",
                params![scope, id, ts],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_qiaomu_source_overrides(&self) -> Result<Vec<SyncedQiaomuOverride>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, COALESCE(subscribed, 1), COALESCE(custom_name, ''), COALESCE(group_name, ''), COALESCE(updated_at, 0)
             FROM qiaomu_sources",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(SyncedQiaomuOverride {
                id: r.get(0)?,
                subscribed: r.get::<_, i64>(1)? != 0,
                custom_name: r.get(2)?,
                group_name: r.get(3)?,
                updated_at: r.get(4)?,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn apply_qiaomu_source_override(&self, o: &SyncedQiaomuOverride) -> Result<()> {
        let updated = self.conn.execute(
            "UPDATE qiaomu_sources
             SET subscribed = ?2, custom_name = ?3, group_name = ?4, updated_at = ?5
             WHERE id = ?1",
            params![
                o.id,
                if o.subscribed { 1_i64 } else { 0_i64 },
                o.custom_name,
                o.group_name,
                o.updated_at
            ],
        )?;
        if updated == 0 {
            self.conn.execute(
                "INSERT OR IGNORE INTO qiaomu_sources(id, name, category, enabled, divider, updated_at, subscribed, custom_name, group_name)
                 VALUES(?1, ?2, '', 1, '博客与资讯', ?3, ?4, ?5, ?6)",
                params![
                    o.id,
                    if o.custom_name.is_empty() { o.id.as_str() } else { o.custom_name.as_str() },
                    o.updated_at,
                    if o.subscribed { 1_i64 } else { 0_i64 },
                    o.custom_name,
                    o.group_name
                ],
            )?;
        }
        Ok(())
    }

    pub fn upsert_personal_feed_raw(&self, f: &PersonalFeed) -> Result<()> {
        let kind = if f.feed_kind.trim().is_empty() {
            "rss"
        } else {
            f.feed_kind.as_str()
        };
        self.conn.execute(
            "INSERT INTO personal_feeds(id, title, url, group_name, site_url, updated_at, last_error, feed_kind, platform, handle, avatar_url, created_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(url) DO UPDATE SET
               title = excluded.title,
               group_name = excluded.group_name,
               site_url = COALESCE(excluded.site_url, personal_feeds.site_url),
               updated_at = MAX(personal_feeds.updated_at, excluded.updated_at),
               feed_kind = CASE WHEN excluded.feed_kind != '' THEN excluded.feed_kind ELSE personal_feeds.feed_kind END,
               platform = CASE WHEN excluded.platform != '' THEN excluded.platform ELSE personal_feeds.platform END,
               handle = CASE WHEN excluded.handle != '' THEN excluded.handle ELSE personal_feeds.handle END,
               avatar_url = COALESCE(excluded.avatar_url, personal_feeds.avatar_url),
               created_at = CASE WHEN personal_feeds.created_at > 0 THEN personal_feeds.created_at ELSE excluded.created_at END",
            params![
                f.id,
                f.title,
                f.url,
                f.group_name.trim(),
                f.site_url,
                f.updated_at,
                kind,
                f.platform,
                f.handle,
                f.avatar_url,
                f.created_at
            ],
        )?;
        Ok(())
    }

    pub fn list_all_read_state_recent(&self, min_ts: i64, limit: usize) -> Result<Vec<(String, i64)>> {
        let mut stmt = self.conn.prepare(
            "SELECT article_id, read_at FROM read_state
             WHERE read_at >= ?1
             ORDER BY read_at DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![min_ts, limit as i64], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_read_state_batch(&self, items: &[(String, i64)]) -> Result<usize> {
        if items.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0usize;
        for (article_id, read_at) in items {
            let n = tx.execute(
                "INSERT INTO read_state(article_id, read_at) VALUES(?1, ?2)
                 ON CONFLICT(article_id) DO UPDATE SET read_at = MAX(read_at, excluded.read_at)
                 WHERE excluded.read_at > read_state.read_at",
                params![article_id, read_at],
            )?;
            changed += n;
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn list_all_bookmarks_raw(&self) -> Result<Vec<(String, i64, Option<String>)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT article_id, saved_at, note FROM bookmarks ORDER BY saved_at DESC")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_bookmark_raw(&self, article_id: &str, saved_at: i64, note: Option<&str>) -> Result<()> {
        self.conn.execute(
            "INSERT INTO bookmarks(article_id, saved_at, note) VALUES(?1, ?2, ?3)
             ON CONFLICT(article_id) DO UPDATE SET
               saved_at = MAX(saved_at, excluded.saved_at),
               note = COALESCE(excluded.note, bookmarks.note)",
            params![article_id, saved_at, note],
        )?;
        Ok(())
    }

    pub fn delete_bookmark_raw(&self, article_id: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM bookmarks WHERE article_id = ?1", params![article_id])?;
        Ok(())
    }

    pub fn list_all_article_meta_raw(&self) -> Result<Vec<SyncedArticleMeta>> {
        let mut stmt = self.conn.prepare(
            "SELECT article_id, labels_json, doc_note, triage_status, updated_at
             FROM article_meta
             WHERE labels_json != '[]' OR doc_note != '' OR triage_status != ''",
        )?;
        let rows = stmt.query_map([], |r| {
            let labels_json: String = r.get(1)?;
            let labels: Vec<String> = serde_json::from_str(&labels_json).unwrap_or_default();
            Ok(SyncedArticleMeta {
                article_id: r.get(0)?,
                labels,
                doc_note: r.get(2)?,
                triage_status: r.get(3)?,
                updated_at: r.get(4)?,
            })
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_article_meta_raw(&self, m: &SyncedArticleMeta) -> Result<()> {
        let labels_json = serde_json::to_string(&m.labels).unwrap_or_else(|_| "[]".to_string());
        self.conn.execute(
            "INSERT INTO article_meta(article_id, labels_json, doc_note, triage_status, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(article_id) DO UPDATE SET
               labels_json = excluded.labels_json,
               doc_note = excluded.doc_note,
               triage_status = excluded.triage_status,
               updated_at = excluded.updated_at
             WHERE excluded.updated_at >= article_meta.updated_at",
            params![m.article_id, labels_json, m.doc_note, m.triage_status, m.updated_at],
        )?;
        Ok(())
    }

    pub fn list_all_non_book_highlights(&self) -> Result<Vec<HighlightItem>> {
        let all = self.list_highlights(None, None)?;
        Ok(all.into_iter().filter(|h| h.source_kind != "book").collect())
    }

    pub fn delete_highlight_raw(&self, id: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM highlights WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn list_all_known_words_raw(&self) -> Result<Vec<(String, i64)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT lemma, created_at FROM known_words ORDER BY created_at DESC")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?;
        Ok(rows.filter_map(Result::ok).collect())
    }

    pub fn upsert_known_word_raw(&self, lemma: &str, created_at: i64) -> Result<()> {
        let clean = lemma.trim().to_ascii_lowercase();
        if clean.is_empty() {
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO known_words(lemma, created_at) VALUES(?1, ?2)
             ON CONFLICT(lemma) DO UPDATE SET created_at = MAX(created_at, excluded.created_at)",
            params![clean, created_at],
        )?;
        Ok(())
    }

    pub fn remove_known_word_raw(&self, lemma: &str) -> Result<()> {
        let clean = lemma.trim().to_ascii_lowercase();
        self.conn
            .execute("DELETE FROM known_words WHERE lemma = ?1", params![clean])?;
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedQiaomuOverride {
    pub id: String,
    pub subscribed: bool,
    #[serde(default)]
    pub custom_name: String,
    #[serde(default)]
    pub group_name: String,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedArticleMeta {
    pub article_id: String,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub doc_note: String,
    #[serde(default)]
    pub triage_status: String,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HnDiscussionRow {
    pub hn_id: String,
    pub story_json: String,
    pub comments_json: String,
    pub translations_json: String,
    pub best_comments_json: String,
    pub article_json: Option<String>,
    pub comments_status: String,
    pub source_mode: String,
    pub fetched_at: i64,
}

/// Strictly parses any supported color token or Chinese label into Sip's canonical 5-color palette.
/// Returns `None` for empty or unknown/misspelled values so write endpoints never silently coerce them to `amber`.
pub fn parse_strict_highlight_color(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "rose" | "red" | "pink" | "coral" | "crimson" | "柔红" | "柔粉" | "红色" | "红" => Some("rose"),
        "violet" | "purple" | "lavender" | "plum" | "淡紫" | "紫色" | "紫" => Some("violet"),
        "sky" | "blue" | "cyan" | "indigo" | "晴蓝" | "蓝色" | "蓝" => Some("sky"),
        "emerald" | "green" | "olive" | "sage" | "mint" | "浅翠" | "绿色" | "绿" => Some("emerald"),
        "amber" | "yellow" | "orange" | "gold" | "暖黄" | "黄色" | "黄" => Some("amber"),
        _ => None,
    }
}

/// Normalizes any color token or Chinese label into Sip's canonical 5-color palette
/// matching WeRead 1:1 (`amber` 黄, `rose` 红, `violet` 紫, `sky` 蓝, `emerald` 绿).
pub fn normalize_highlight_color(raw: &str) -> &'static str {
    // 对齐前端 encodeHighlightColor。旧数据和普通荧光笔只保存色名。
    const STYLED: [&str; 10] = [
        "amber:underline", "rose:underline", "violet:underline", "sky:underline", "emerald:underline",
        "amber:wavy", "rose:wavy", "violet:wavy", "sky:wavy", "emerald:wavy",
    ];
    if raw.contains(':') {
        if let Some(value) = STYLED.into_iter().find(|v| v.eq_ignore_ascii_case(raw.trim())) {
            return value;
        }
    }
    parse_strict_highlight_color(raw).unwrap_or("amber")
}

fn parse_note_color_prefix(s: &str) -> Option<(&'static str, &str)> {
    let trimmed = s.trim_start();
    if !trimmed.starts_with('[') {
        return None;
    }
    let end = trimmed.find(']')?;
    let inner = trimmed[1..end].trim();
    let rest = trimmed[end + 1..].trim_start();
    if let Some(code) = inner.strip_prefix("color:") {
        return Some((normalize_highlight_color(code), rest));
    }
    match inner {
        "暖黄" | "黄色" | "黄" => Some(("amber", rest)),
        "柔红" | "柔粉" | "红色" | "红" => Some(("rose", rest)),
        "淡紫" | "紫色" | "紫" => Some(("violet", rest)),
        "晴蓝" | "蓝色" | "蓝" => Some(("sky", rest)),
        "浅翠" | "绿色" | "绿" => Some(("emerald", rest)),
        _ => None,
    }
}

/// Extracts canonical color ID and strips any legacy `[color:xxx]` or `[暖黄]` tag prefix(es) from `note`.
pub fn clean_highlight_color_and_note(raw_color: &str, raw_note: &str) -> (&'static str, String) {
    let mut rest = raw_note.trim();
    let mut inferred: Option<&'static str> = None;
    while let Some((col, next)) = parse_note_color_prefix(rest) {
        if inferred.is_none() {
            inferred = Some(col);
        }
        rest = next;
    }
    let explicit = raw_color.trim();
    let final_color = if !explicit.is_empty() && !(explicit.eq_ignore_ascii_case("amber") && inferred.is_some()) {
        normalize_highlight_color(explicit)
    } else if let Some(col) = inferred {
        col
    } else {
        normalize_highlight_color(explicit)
    };
    (final_color, rest.trim().to_string())
}

#[test]
fn folder_order_survives_rename_and_preserves_membership() {
    let db = RssDb::open(Path::new(":memory:")).unwrap();
    db.create_feed_folder("阅读").unwrap();
    db.create_feed_folder("播客").unwrap();
    db.set_kv("media_show_groups", r#"{"p":"播客"}"#).unwrap();
    assert_eq!(db.move_feed_folder("播客", true).unwrap(), ["播客", "阅读"]);
    assert_eq!(db.list_feed_folders(), ["播客", "阅读"]);
    assert_eq!(db.get_media_show_groups()["p"], "播客");
    assert_eq!(db.rename_feed_folder("播客", "声音").unwrap(), ["声音", "阅读"]);
    assert!(db.move_feed_folder("已删", false).is_err());
    assert_eq!(db.move_feed_folder("声音", false).unwrap(), ["阅读", "声音"]);
}

#[test]
fn subscription_order_and_folder_reorder_survive_rename_and_delete() {
    let db = RssDb::open(Path::new(":memory:")).unwrap();
    db.create_feed_folder("AI").unwrap();
    db.create_feed_folder("设计").unwrap();
    db.create_feed_folder("博客").unwrap();

    let reordered = db
        .reorder_feed_folders(&["博客".into(), "AI".into()])
        .unwrap();
    assert_eq!(reordered, ["博客", "AI", "设计"]);

    let orders = db
        .patch_subscription_order_bucket(
            "folder:AI",
            &["rss:1".into(), "qiaomu:2".into(), "rss:1".into()],
        )
        .unwrap();
    assert_eq!(orders["folder:AI"], ["rss:1", "qiaomu:2"]);

    db.rename_feed_folder("AI", "人工智能").unwrap();
    let after_rename = db.get_subscription_order();
    assert!(!after_rename.contains_key("folder:AI"));
    assert_eq!(after_rename["folder:人工智能"], ["rss:1", "qiaomu:2"]);

    db.delete_feed_folder("人工智能", false).unwrap();
    let after_delete = db.get_subscription_order();
    assert!(!after_delete.contains_key("folder:人工智能"));
}

#[test]
fn two_level_folder_hierarchy_enforces_cap_cascades_and_aggregates_articles() -> Result<()> {
    let mut db = RssDb::open(Path::new(":memory:"))?;
    db.create_feed_folder("AI")?;
    let (folders, parents) = db.create_feed_folder_with_parent("播客", Some("AI"))?;
    assert_eq!(folders, ["AI", "播客"]);
    assert_eq!(parents.get("播客").map(String::as_str), Some("AI"));

    // Create a second child and verify sibling-only move
    db.create_feed_folder_with_parent("论文", Some("AI"))?;
    db.create_feed_folder("生活")?;
    assert_eq!(db.move_feed_folder("论文", true)?, ["AI", "论文", "播客", "生活"]);
    // Moving parent down swaps with top-level sibling ("生活"), not child
    let after_parent_down = db.move_feed_folder("AI", false)?;
    assert_eq!(after_parent_down, ["生活", "论文", "播客", "AI"]);
    assert_eq!(db.move_feed_folder("AI", true)?, ["AI", "论文", "播客", "生活"]);

    // Strict 2-level cap rejections
    assert!(db.create_feed_folder_with_parent("孙目录", Some("播客")).is_err());
    assert!(db.set_feed_folder_parent("AI", Some("生活")).is_err());
    assert!(db.set_feed_folder_parent("生活", Some("播客")).is_err());
    assert!(db.set_feed_folder_parent("生活", Some("生活")).is_err());

    // Nesting & unnesting an existing top-level folder
    let (_, parents) = db.set_feed_folder_parent("生活", Some("AI"))?;
    assert_eq!(parents.get("生活").map(String::as_str), Some("AI"));
    let (_, parents) = db.set_feed_folder_parent("生活", None)?;
    assert!(!parents.contains_key("生活"));

    // Article aggregation across parent + child folders
    db.upsert_personal_feed(&PersonalFeed {
        id: "f-parent".into(),
        title: "Parent Blog".into(),
        url: "https://example.com/parent.xml".into(),
        group_name: "AI".into(),
        site_url: None,
        updated_at: 100,
        last_error: None,
        unread_count: 0,
        feed_kind: "rss".into(),
        platform: String::new(),
        handle: String::new(),
        avatar_url: None,
        created_at: 100,
        article_count: 0,
        latest_published_ts: 0,
    })?;
    db.upsert_personal_feed(&PersonalFeed {
        id: "f-child".into(),
        title: "Child Pod".into(),
        url: "https://example.com/child.xml".into(),
        group_name: "播客".into(),
        site_url: None,
        updated_at: 100,
        last_error: None,
        unread_count: 0,
        feed_kind: "rss".into(),
        platform: String::new(),
        handle: String::new(),
        avatar_url: None,
        created_at: 100,
        article_count: 0,
        latest_published_ts: 0,
    })?;
    db.upsert_articles(&[
        RssArticle {
            id: "a-parent".into(),
            origin: "personal".into(),
            source_id: "f-parent".into(),
            source_name: "Parent Blog".into(),
            title: "Parent Article".into(),
            link: "https://example.com/1".into(),
            published_ts: 200,
            ..Default::default()
        },
        RssArticle {
            id: "a-child".into(),
            origin: "personal".into(),
            source_id: "f-child".into(),
            source_name: "Child Pod".into(),
            title: "Child Article".into(),
            link: "https://example.com/2".into(),
            published_ts: 300,
            ..Default::default()
        },
    ])?;
    let parent_arts = db.list_articles(None, None, None, Some("AI"), false, false, None, 20)?;
    assert_eq!(parent_arts.len(), 2);
    let child_arts = db.list_articles(None, None, None, Some("播客"), false, false, None, 20)?;
    assert_eq!(child_arts.len(), 1);
    assert_eq!(child_arts[0].id, "a-child");

    // Rename parent cascades to children
    db.rename_feed_folder("AI", "人工智能")?;
    let parents = db.get_feed_folder_parents();
    assert_eq!(parents.get("播客").map(String::as_str), Some("人工智能"));
    assert_eq!(parents.get("论文").map(String::as_str), Some("人工智能"));

    // Rename child keeps parent link
    db.rename_feed_folder("播客", "音频")?;
    let parents = db.get_feed_folder_parents();
    assert!(!parents.contains_key("播客"));
    assert_eq!(parents.get("音频").map(String::as_str), Some("人工智能"));

    // Delete parent promotes children safely to top-level
    db.delete_feed_folder("人工智能", false)?;
    assert!(db.get_feed_folder_parents().is_empty());
    let remaining = db.list_feed_folders();
    assert!(remaining.contains(&"音频".to_string()));
    assert!(remaining.contains(&"论文".to_string()));
    Ok(())
}

#[test]
fn opening_library_leaves_retired_tables_untouched() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("library.db");
    let retired = ["later_state", "learning_sessions", "highlight_fsrs"];
    {
        let db = RssDb::open(&path)?;
        for name in retired {
            db.conn.execute_batch(&format!("CREATE TABLE {name}(id INTEGER); INSERT INTO {name} VALUES (42);"))?;
        }
    }
    let db = RssDb::open(&path)?;
    for name in retired {
        let id: i64 = db.conn.query_row(&format!("SELECT id FROM {name}"), [], |row| row.get(0))?;
        assert_eq!(id, 42);
    }
    Ok(())
}

#[test]
fn qiaomu_optin_sync_safety_and_cross_modal_groups() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("sub_optin.db");
    {
        let mut db = RssDb::open(&path)?;
        let sources = vec![
            QiaomuSource {
                id: "wechat-qiaomu".into(),
                name: "乔木".into(),
                original_name: "乔木".into(),
                custom_name: String::new(),
                group_name: String::new(),
                category: "wechat".into(),
                description: String::new(),
                site_url: Some("https://mp.weixin.qq.com/1".into()),
                enabled: true,
                subscribed: true,
                divider: "微信公众号".into(),
                unread_count: 0,
                latest_published_ts: 0,
            },
            QiaomuSource {
                id: "wechat-36kr".into(),
                name: "36氪".into(),
                original_name: "36氪".into(),
                custom_name: String::new(),
                group_name: String::new(),
                category: "wechat".into(),
                description: String::new(),
                site_url: Some("https://mp.weixin.qq.com/2".into()),
                enabled: true,
                subscribed: true,
                divider: "微信公众号".into(),
                unread_count: 0,
                latest_published_ts: 0,
            },
            QiaomuSource {
                id: "importai".into(),
                name: "Import AI".into(),
                original_name: "Import AI".into(),
                custom_name: String::new(),
                group_name: String::new(),
                category: "newsletter".into(),
                description: String::new(),
                site_url: Some("https://importai.substack.com".into()),
                enabled: true,
                subscribed: true,
                divider: "Newsletter".into(),
                unread_count: 0,
                latest_published_ts: 0,
            },
        ];
        db.upsert_qiaomu_sources(&sources)?;
        let listed = db.list_qiaomu_sources()?;
        assert!(listed.iter().find(|s| s.id == "wechat-qiaomu").unwrap().subscribed);
        assert!(!listed.iter().find(|s| s.id == "wechat-36kr").unwrap().subscribed);
        assert!(listed.iter().find(|s| s.id == "importai").unwrap().subscribed);

        // User customizes name, group, and toggles subscription -> remote re-sync MUST preserve overrides
        db.update_qiaomu_source_meta("wechat-36kr", Some("36Kr AI"), Some("AI 前沿"), Some(true))?;
        db.upsert_qiaomu_sources(&sources)?;
        let after_resync = db.list_qiaomu_sources()?;
        let kr = after_resync.iter().find(|s| s.id == "wechat-36kr").unwrap();
        assert_eq!(kr.name, "36Kr AI");
        assert_eq!(kr.original_name, "36氪");
        assert_eq!(kr.group_name, "AI 前沿");
        assert!(kr.subscribed);

        // Articles respect subscribed filter in aggregate view & groupName cross-modal query & renamed source name
        db.update_qiaomu_source_meta("wechat-36kr", None, None, Some(false))?;
        db.upsert_articles(&[
            RssArticle {
                id: "art-kr".into(),
                source_id: "wechat-36kr".into(),
                source_name: "36氪".into(),
                origin: "qiaomu".into(),
                title: "KR Post".into(),
                title_zh: None,
                summary: "".into(),
                link: "".into(),
                image: None,
                audio_url: None,
                video_url: None,
                published: None,
                published_ts: 100,
                content_html: None,
                rewrite_title: None,
                rewrite_body: None,
                translation_md: None,
                is_read: false,
                is_bookmarked: false,
                has_rewrite: false,
                has_translation: false,
                local_path: None,
                labels: vec![],
                doc_note: None,
                triage_status: String::new(),
                reading_minutes: 0,
                highlight_count: 0,
                social_meta_json: None,
            },
            RssArticle {
                id: "art-qm".into(),
                source_id: "wechat-qiaomu".into(),
                source_name: "乔木".into(),
                origin: "qiaomu".into(),
                title: "QM Post".into(),
                title_zh: None,
                summary: "".into(),
                link: "".into(),
                image: None,
                audio_url: None,
                video_url: None,
                published: None,
                published_ts: 90,
                content_html: None,
                rewrite_title: None,
                rewrite_body: None,
                translation_md: None,
                is_read: false,
                is_bookmarked: false,
                has_rewrite: false,
                has_translation: false,
                local_path: None,
                labels: vec![],
                doc_note: None,
                triage_status: String::new(),
                reading_minutes: 0,
                highlight_count: 0,
                social_meta_json: None,
            },
        ])?;

        let agg = db.list_articles(Some("qiaomu"), None, None, None, false, false, None, 20)?;
        assert_eq!(agg.len(), 1);
        assert_eq!(agg[0].id, "art-qm");

        // Re-subscribe wechat-36kr -> now appears in aggregate AND cross-modal group_name query with custom name
        db.update_qiaomu_source_meta("wechat-36kr", None, None, Some(true))?;
        let by_grp = db.list_articles(None, None, None, Some("AI 前沿"), false, false, None, 20)?;
        assert_eq!(by_grp.len(), 1);
        assert_eq!(by_grp[0].source_name, "36Kr AI");

        // Rename & delete folder propagate to qiaomu_sources and custom show names persist
        db.rename_feed_folder("AI 前沿", "精选洞察")?;
        assert!(db.list_feed_folders().contains(&"精选洞察".to_string()));
        db.set_media_show_name("show-1", "我的播客别名")?;
        assert_eq!(db.get_media_show_names()["show-1"], "我的播客别名");
        db.delete_feed_folder("精选洞察", false)?;
        let post_del = db.list_qiaomu_sources()?;
        assert_eq!(post_del.iter().find(|s| s.id == "wechat-36kr").unwrap().group_name, "");

        // Simulate legacy DB re-opening without opt-in flag: non-featured WeChat converges to unsubscribed
        db.conn.execute("UPDATE qiaomu_sources SET subscribed = 1 WHERE divider = '微信公众号'", [])?;
        db.conn.execute("DELETE FROM kv_settings WHERE key = 'qiaomu_wechat_optin_migrated_v1'", [])?;
    }

    let db2 = RssDb::open(&path)?;
    let migrated = db2.list_qiaomu_sources()?;
    assert!(migrated.iter().find(|s| s.id == "wechat-qiaomu").unwrap().subscribed);
    assert!(!migrated.iter().find(|s| s.id == "wechat-36kr").unwrap().subscribed);
    assert!(migrated.iter().find(|s| s.id == "importai").unwrap().subscribed);
    Ok(())
}

#[test]
fn fts5_trigram_search_readonly_pool_and_batch_highlights() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("fts5.db");
    let mut db = RssDb::open(&path)?;

    let make_art = |id: &str, title: &str, summary: &str, ts: i64| RssArticle {
        id: id.into(),
        source_id: "src-1".into(),
        source_name: "测试专栏".into(),
        origin: "personal".into(),
        title: title.into(),
        title_zh: None,
        summary: summary.into(),
        link: format!("https://example.com/{id}"),
        image: None,
        audio_url: None,
        video_url: None,
        published: None,
        published_ts: ts,
        content_html: None,
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: vec![],
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: 0,
        highlight_count: 0,
        social_meta_json: None,
    };

    let mut batch = Vec::new();
    for i in 0..250 {
        batch.push(make_art(
            &format!("art-{i}"),
            &format!("Ordinary post #{i}"),
            "General tech roundup",
            1000 + i,
        ));
    }
    batch.push(make_art(
        "art-hit",
        "Deep dive into SQLite FTS5 trigram indexing",
        "高效检索中文与英文长文本的实战记录",
        5000,
    ));
    db.upsert_articles(&batch)?;

    db.insert_highlight(&HighlightItem {
        id: "hl-1".into(),
        source_kind: "article".into(),
        source_id: "art-hit".into(),
        source_title: "Deep dive into SQLite FTS5".into(),
        source_author: "Joe".into(),
        source_url: "https://example.com/art-hit".into(),
        quote_orig: "Trigram tokenization makes substring search instantaneous.".into(),
        quote_zh: "三元组分词让中英文子串检索瞬间完成。".into(),
        note: "核心笔记".into(),
        time_label: String::new(),
        timestamp_sec: None,
        created_at: 5000,
        color: "amber".into(),
        tags: vec!["sqlite".into()],
        anchor_json: "{}".into(),
        position_order: 1.0,
        external_id: String::new(),
        color_updated_at: 0,
    })?;
    db.insert_highlight(&HighlightItem {
        id: "hl-book".into(),
        source_kind: "book".into(),
        source_id: "book-42".into(),
        source_title: "Designing Data-Intensive Applications".into(),
        source_author: "Martin".into(),
        source_url: String::new(),
        quote_orig: "Indexes trade write overhead for read speed.".into(),
        quote_zh: String::new(),
        note: String::new(),
        time_label: String::new(),
        timestamp_sec: None,
        created_at: 4000,
        color: "sky".into(),
        tags: vec![],
        anchor_json: "{}".into(),
        position_order: 1.0,
        external_id: String::new(),
        color_updated_at: 0,
    })?;

    let ro = RssDb::open_readonly(&path)?;
    assert_eq!(build_fts5_trigram_query("AI"), None);
    assert!(build_fts5_trigram_query("SQLite 中文检索").is_some());

    let t0 = std::time::Instant::now();
    let en_hits = ro.list_articles(None, None, None, None, false, false, Some("trigram"), 20)?;
    let zh_hits = ro.list_articles(None, None, None, None, false, false, Some("中文与英文"), 20)?;
    let short_hits = ro.list_articles(None, None, None, None, false, false, Some("SQL"), 20)?;
    let elapsed = t0.elapsed();
    assert_eq!(en_hits.len(), 1);
    assert_eq!(en_hits[0].id, "art-hit");
    assert_eq!(en_hits[0].highlight_count, 1);
    assert_eq!(zh_hits.len(), 1);
    assert_eq!(zh_hits[0].id, "art-hit");
    assert_eq!(short_hits.len(), 1);
    assert!(elapsed.as_millis() < 50, "FTS5 queries took {:?}", elapsed);

    let hl_hits = ro.list_highlights(None, Some("三元组分词"))?;
    assert_eq!(hl_hits.len(), 1);
    assert_eq!(hl_hits[0].id, "hl-1");

    let counts = ro.count_highlights_by_kind("book")?;
    assert_eq!(counts.get("book-42").copied(), Some(1));
    Ok(())
}

#[test]
fn upsert_articles_guards_weibo_fulltext_against_truncated_downgrade() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("wb_guard.db");
    let mut db = RssDb::open(&path)?;

    let make_wb = |html: &str, truncated: bool| RssArticle {
        id: "social:wb:888001".into(),
        source_id: "social:wb".into(),
        source_name: "水晶苍蝇拍".into(),
        origin: "social".into(),
        title: if truncated { "截断标题".into() } else { "完整标题".into() },
        title_zh: None,
        summary: html.chars().take(60).collect(),
        link: "https://weibo.com/12345/Abc".into(),
        image: None,
        audio_url: None,
        video_url: None,
        published: None,
        published_ts: 1000,
        content_html: Some(html.into()),
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: vec!["微博".into()],
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: 1,
        highlight_count: 0,
        social_meta_json: Some(if truncated {
            r#"{"platform":"weibo","author":"水晶苍蝇拍","handle":"uid:12345","images":[],"likes":0,"reposts":0,"replies":0,"isRepost":false,"truncated":true}"#.into()
        } else {
            r#"{"platform":"weibo","author":"水晶苍蝇拍","handle":"uid:12345","images":[],"likes":0,"reposts":0,"replies":0,"isRepost":false,"longtextChecked":true}"#.into()
        }),
    };

    let full_html = "<p>这是非常完整的微博长文内容，包含第一段、第二段以及第三段的全部细节，不会被后续失败的刷新覆盖。</p>";
    let short_html = "<p>这是被截断的摘要</p>";

    // 1. Insert full version, then try to upsert truncated version -> full must be preserved
    db.upsert_articles(&[make_wb(full_html, false)])?;
    db.upsert_articles(&[make_wb(short_html, true)])?;
    let stored = db.get_article("social:wb:888001")?.unwrap();
    assert_eq!(stored.content_html.as_deref(), Some(full_html));
    assert!(!stored.social_meta_json.as_deref().unwrap().contains("\"truncated\":true"));

    // 2. Insert truncated version first (new id), then upgrade with full version -> full must win
    let mut trunc_first = make_wb(short_html, true);
    trunc_first.id = "social:wb:888002".into();
    let mut full_second = make_wb(full_html, false);
    full_second.id = "social:wb:888002".into();
    db.upsert_articles(&[trunc_first])?;
    db.upsert_articles(&[full_second])?;
    let upgraded = db.get_article("social:wb:888002")?.unwrap();
    assert_eq!(upgraded.content_html.as_deref(), Some(full_html));
    assert!(upgraded.social_meta_json.as_deref().unwrap().contains("\"longtextChecked\":true"));
    Ok(())
}

#[test]
fn two_char_cjk_ascii_and_mixed_queries_recall_body_and_use_fts_narrowing() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("short_search.db");
    let mut db = RssDb::open(&path)?;

    let body_only_article = RssArticle {
        id: "art-body-only-1".into(),
        source_id: "wechat-qiaomu".into(),
        source_name: "向阳乔木".into(),
        origin: "qiaomu".into(),
        title: "周末复盘随笔".into(),
        summary: "记录本周工作与休息".into(),
        link: "https://blog.qiaomu.ai/weekend".into(),
        published_ts: 1_700_000_500_000,
        content_html: Some("<p>清晨去水库玩了半天路亚，回来实测了 Agent 记忆架构与 ai 编程流。</p>".into()),
        ..Default::default()
    };
    db.upsert_articles(&[body_only_article])?;

    db.insert_highlight(&HighlightItem {
        id: "hl-short-1".into(),
        source_kind: "book".into(),
        source_id: "book-naval".into(),
        source_title: "纳瓦尔宝典".into(),
        source_author: "Naval Ravikant".into(),
        source_url: "sip://book/book-naval".into(),
        quote_orig: "Productize yourself with code and media leverage.".into(),
        quote_zh: "用代码和媒体杠杆将自己产品化。".into(),
        note: "核心财富洞察".into(),
        time_label: "第 1 章".into(),
        timestamp_sec: None,
        created_at: 1_700_000_600_000,
        color: "amber".into(),
        tags: vec!["杠杆".into()],
        anchor_json: "{}".into(),
        position_order: 1.0,
        external_id: String::new(),
        color_updated_at: 0,
    })?;

    // 1. 2-char CJK body-only recall ("路亚" is ONLY in content_html, not title/summary)
    let hit_cjk = db.list_articles(None, None, None, None, false, false, Some("路亚"), 20)?;
    assert_eq!(hit_cjk.len(), 1);
    assert_eq!(hit_cjk[0].id, "art-body-only-1");

    // 2. 2-char uppercase ASCII body-only recall ("AI" matches lowercase "ai" in content_html)
    let hit_ascii = db.list_articles(None, None, None, None, false, false, Some("AI"), 20)?;
    assert_eq!(hit_ascii.len(), 1);
    assert_eq!(hit_ascii[0].id, "art-body-only-1");

    // 3. Mixed FTS (>=3 chars "Agent") + short CJK ("架构") narrows via FTS5 AND verifies short token in body
    let (fts_q, short_toks) = split_fts_and_short_tokens("Agent 架构");
    assert_eq!(fts_q.as_deref(), Some("\"Agent\""));
    assert_eq!(short_toks, vec!["架构".to_string()]);
    let hit_mixed = db.list_articles(None, None, None, None, false, false, Some("Agent 架构"), 20)?;
    assert_eq!(hit_mixed.len(), 1);
    assert_eq!(hit_mixed[0].id, "art-body-only-1");

    let miss_mixed = db.list_articles(None, None, None, None, false, false, Some("Agent 台钓"), 20)?;
    assert!(miss_mixed.is_empty());

    // 4. Highlights mixed FTS ("Naval") + 2-char CJK ("杠杆")
    let hl_hits = db.list_highlights(None, Some("Naval 杠杆"))?;
    assert_eq!(hl_hits.len(), 1);
    assert_eq!(hl_hits[0].id, "hl-short-1");
    Ok(())
}

#[test]
fn list_articles_paged_returns_disjoint_pages_and_reaches_deep_archive() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("paged_articles.db");
    let mut db = RssDb::open(&path)?;

    let total = 265usize;
    let mut items = Vec::with_capacity(total);
    for i in 0..total {
        items.push(RssArticle {
            id: format!("bm-art-{i:03}"),
            source_id: "wechat-qiaomu".into(),
            source_name: "向阳乔木".into(),
            origin: "qiaomu".into(),
            title: format!("收藏长文 #{i}"),
            summary: "分页归档校验".into(),
            link: format!("https://blog.qiaomu.ai/p/{i}"),
            published_ts: 1_700_000_000_000 + (i as i64) * 1000,
            is_bookmarked: true,
            ..Default::default()
        });
    }
    db.upsert_articles(&items)?;

    // Fetch 3 consecutive 120-item pages (+1 probe pattern used by /rss/articles)
    let p1 = db.list_articles_paged(None, None, None, None, false, true, None, 121, 0)?;
    assert_eq!(p1.len(), 121);
    let page1 = &p1[..120];

    let p2 = db.list_articles_paged(None, None, None, None, false, true, None, 121, 120)?;
    assert_eq!(p2.len(), 121);
    let page2 = &p2[..120];

    let p3 = db.list_articles_paged(None, None, None, None, false, true, None, 121, 240)?;
    assert_eq!(p3.len(), 25); // 265 - 240 = 25 (hasMore = false)

    let mut seen = std::collections::HashSet::new();
    for a in page1.iter().chain(page2.iter()).chain(p3.iter()) {
        assert!(seen.insert(a.id.clone()), "duplicate id across pages: {}", a.id);
    }
    assert_eq!(seen.len(), total);
    // Earliest article (#0) previously truncated beyond 120/200 cap is now reachable on page 3!
    assert_eq!(p3.last().unwrap().id, "bm-art-000");
    Ok(())
}

#[test]
fn upsert_articles_returns_exact_newly_inserted_count() -> Result<()> {
    let dir = std::env::temp_dir().join(format!(
        "sip-upsert-added-{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let mut db = RssDb::open(&dir)?;
    let make = |id: &str, title: &str| RssArticle {
        id: id.into(),
        source_id: "src-qiaomu".into(),
        source_name: "今日精选".into(),
        origin: "qiaomu".into(),
        title: title.into(),
        summary: "测试".into(),
        link: format!("https://example.com/{id}"),
        published_ts: 1_700_000_000_000,
        ..Default::default()
    };

    // First batch with duplicate inside the same slice -> 2 distinct newly inserted
    let first = db.upsert_articles(&[
        make("a-1", "标题 1"),
        make("a-2", "标题 2"),
        make("a-1", "标题 1 更新"),
    ])?;
    assert_eq!(first, 2);

    // Second batch with only existing IDs -> 0 newly inserted
    let second = db.upsert_articles(&[
        make("a-1", "标题 1 再更新"),
        make("a-2", "标题 2 更新"),
    ])?;
    assert_eq!(second, 0);

    // Mixed batch (1 existing + 1 brand new) -> 1 newly inserted
    let third = db.upsert_articles(&[
        make("a-2", "标题 2"),
        make("a-3", "标题 3"),
    ])?;
    assert_eq!(third, 1);

    Ok(())
}

#[test]
fn migrate_legacy_t5t6_wechat_feeds_switches_to_bestblogs_and_clears_error() -> Result<()> {
    let dir = std::env::temp_dir().join(format!(
        "sip-migrate-t5t6-{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    {
        let db = RssDb::open(&dir)?;
        db.conn.execute(
            "INSERT INTO personal_feeds(id, title, url, group_name, last_error) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                "feed:agentju",
                "AGENT橘",
                "https://rss.t5t6.com/weread/MP_WXS_3903697567.xml",
                "微信公众号",
                "error sending request"
            ],
        )?;
        db.conn.execute(
            "INSERT INTO personal_feeds(id, title, url, group_name, last_error) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                "feed:zangai",
                "葬AI",
                "https://rss.t5t6.com/weread/MP_WXS_3988614169.xml",
                "微信公众号",
                Option::<String>::None
            ],
        )?;
        db.conn.execute(
            "INSERT INTO personal_feeds(id, title, url, group_name, last_error) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                "feed:unmatched",
                "未收录测试公众号-XYZ",
                "https://rss.t5t6.com/weread/MP_WXS_0000000001.xml",
                "微信公众号",
                Option::<String>::None
            ],
        )?;
        // Also insert an already-existing BestBlogs feed for 赛博禅心 and a duplicate legacy t5t6 feed
        db.conn.execute(
            "INSERT INTO personal_feeds(id, title, url, group_name) VALUES (?1, ?2, ?3, ?4)",
            params![
                "feed:cyberzen-bb",
                "赛博禅心",
                "https://wechat2rss.bestblogs.dev/feed/752c31ca0446b837339463fc5440539e20267d2f.xml",
                "微信公众号"
            ],
        )?;
        db.conn.execute(
            "INSERT INTO personal_feeds(id, title, url, group_name) VALUES (?1, ?2, ?3, ?4)",
            params![
                "feed:cyberzen-old",
                "赛博禅心",
                "https://rss.t5t6.com/weread/MP_WXS_3934419561.xml",
                "微信公众号"
            ],
        )?;
    }

    let db2 = RssDb::open(&dir)?;
    let feeds = db2.list_personal_feeds()?;
    let agentju = feeds.iter().find(|f| f.id == "feed:agentju").unwrap();
    assert_eq!(
        agentju.url,
        "https://wechat2rss.bestblogs.dev/feed/6cef434b771dd75a91864b2e699a622cb4e3eb33.xml"
    );
    assert!(agentju.last_error.is_none());

    // 葬AI is now present in BestBlogs 674-feed catalog and migrates cleanly
    let zangai = feeds.iter().find(|f| f.id == "feed:zangai").unwrap();
    assert_eq!(
        zangai.url,
        "https://wechat2rss.bestblogs.dev/feed/1246d10fc107e600ae8897ec3dcb9be31cda79d7.xml"
    );

    // Account without BestBlogs entry remains untouched
    let unmatched = feeds.iter().find(|f| f.id == "feed:unmatched").unwrap();
    assert_eq!(unmatched.url, "https://rss.t5t6.com/weread/MP_WXS_0000000001.xml");

    // Duplicate legacy row is skipped cleanly without UNIQUE constraint error
    let cyber_old = feeds.iter().find(|f| f.id == "feed:cyberzen-old").unwrap();
    assert_eq!(cyber_old.url, "https://rss.t5t6.com/weread/MP_WXS_3934419561.xml");

    let _ = std::fs::remove_file(&dir);
    Ok(())
}

#[test]
fn list_article_doc_notes_as_highlights_projects_non_empty_notes() -> Result<()> {
    let dir = std::env::temp_dir().join(format!(
        "sip-doc-notes-{}",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let db = RssDb::open(&dir)?;
    db.conn.execute(
        "INSERT INTO articles(id, origin, source_id, source_name, title, title_zh, link, summary, content_html, published_ts)
         VALUES('art-1', 'qiaomu', 'src-1', '测试源', 'Chip Kernel', '芯片算子优化', 'https://example.com/1', '', '', 100)",
        [],
    )?;
    db.conn.execute(
        "INSERT INTO articles(id, origin, source_id, source_name, title, link, summary, content_html, published_ts)
         VALUES('art-empty', 'obsidian', 'src-2', 'Obsidian', 'Empty Note', '', '', '', 90)",
        [],
    )?;
    db.upsert_article_meta(
        "art-1",
        None,
        Some(&["AI".to_string(), "芯片".to_string()]),
        Some("关键启发：roofline 优化可由模型自动完成"),
        None,
        None,
        None,
    )?;
    db.upsert_article_meta("art-empty", None, None, Some("   "), None, None, None)?;

    let all = db.list_article_doc_notes_as_highlights(None, None, 20)?;
    assert_eq!(all.len(), 1);
    assert_eq!(all[0].id, "docnote:art-1");
    assert_eq!(all[0].source_kind, "article");
    assert_eq!(all[0].source_title, "芯片算子优化");
    assert_eq!(all[0].tags, vec!["AI".to_string(), "芯片".to_string()]);
    assert!(all[0].note.contains("roofline"));
    assert!(all[0].quote_orig.is_empty());

    let media_filtered = db.list_article_doc_notes_as_highlights(Some("media"), None, 20)?;
    assert!(media_filtered.is_empty());

    let q_hit = db.list_article_doc_notes_as_highlights(None, Some("芯片"), 20)?;
    assert_eq!(q_hit.len(), 1);

    let _ = std::fs::remove_file(&dir);
    Ok(())
}

#[test]
fn audio_subtitles_are_independent_and_enabled_on_upgrade() -> Result<()> {
    let mut settings = serde_json::to_value(SipSettings::default())?;
    settings.as_object_mut().unwrap().remove("audioSubtitles");
    settings["videoSubtitleOverlay"] = false.into();
    let upgraded: SipSettings = serde_json::from_value(settings.clone())?;
    assert!(upgraded.audio_subtitles);
    assert!(!upgraded.video_subtitle_overlay);
    settings["audioSubtitles"] = false.into();
    let saved: SipSettings = serde_json::from_value(settings)?;
    assert!(!saved.audio_subtitles);
    Ok(())
}

#[test]
fn sip_settings_sidebar_visibility_roundtrip() -> Result<()> {
    let dir = std::env::temp_dir().join(format!(
        "sip-settings-roundtrip-{}-{}.db",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let db = RssDb::open(&dir)?;

    let mut s = db.get_sip_settings();
    s.show_discover = false;
    s.show_for_you = false;
    s.show_walk = false;
    s.show_featured = false;
    s.show_bookshelf = false;
    s.show_clips = false;
    s.show_saved = false;
    s.show_highlights = false;
    s.show_vocab = false;
    s.show_social = false;
    s.show_stats = false;
    s.show_x_bookmarks = false;
    s.show_all_subs = false;
    s.show_link_imports = "hide".to_string();
    s.show_local_files = "show".to_string();
    s.show_qiaomu_collection = false;
    s.show_hn = Some(false);
    s.sidebar_hidden_keys = vec!["show:yt-1".to_string(), "folder:AI".to_string()];
    s.sidebar_sub_grouping = "kind".to_string();

    // JSON roundtrip (mirrors TSX <-> Rust IPC serialization)
    let json_val = serde_json::to_value(&s)?;
    let decoded: SipSettings = serde_json::from_value(json_val)?;
    db.save_sip_settings(&decoded)?;

    let loaded = db.get_sip_settings();
    assert!(!loaded.show_discover);
    assert!(!loaded.show_for_you);
    assert!(!loaded.show_walk);
    assert!(!loaded.show_featured);
    assert!(!loaded.show_bookshelf);
    assert!(!loaded.show_clips);
    assert!(!loaded.show_saved);
    assert!(!loaded.show_highlights);
    assert!(!loaded.show_vocab);
    assert!(!loaded.show_social);
    assert!(!loaded.show_stats);
    assert!(!loaded.show_x_bookmarks);
    assert!(!loaded.show_all_subs);
    assert_eq!(loaded.show_link_imports, "hide");
    assert_eq!(loaded.show_local_files, "show");
    assert!(!loaded.show_qiaomu_collection);
    assert_eq!(loaded.show_hn, Some(false));
    assert_eq!(
        loaded.sidebar_hidden_keys,
        vec!["show:yt-1".to_string(), "folder:AI".to_string()]
    );
    assert_eq!(loaded.sidebar_sub_grouping, "kind");

    let _ = std::fs::remove_file(&dir);
    Ok(())
}

#[test]
fn global_shortcuts_settings_roundtrip_and_backcompat() -> Result<()> {
    let dir = std::env::temp_dir().join(format!(
        "sip_global_shortcuts_test_{}.db",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let db = RssDb::open(&dir)?;

    // Backward-compatible deserialization when new fields are absent
    let legacy: SipSettings = serde_json::from_str(r#"{"fontSize": 16}"#)?;
    assert!(legacy.global_shortcuts_enabled);
    assert!(legacy.global_shortcuts.is_empty());
    assert_eq!(legacy.global_clip_shortcut, "mod+alt+o");
    assert_eq!(legacy.reading_focus_shortcut, None);

    let mut s = db.get_sip_settings();
    s.reading_focus_shortcut = Some("alt+f".to_string());
    s.global_shortcuts_enabled = false;
    s.global_shortcuts.insert(
        "clipClipboard".to_string(),
        GlobalShortcutConfig {
            shortcut: "mod+alt+o".to_string(),
            enabled: true,
        },
    );
    s.global_shortcuts.insert(
        "openCommand".to_string(),
        GlobalShortcutConfig {
            shortcut: "alt+shift+space".to_string(),
            enabled: false,
        },
    );

    let json_val = serde_json::to_value(&s)?;
    assert_eq!(
        json_val.get("globalShortcutsEnabled").and_then(|v| v.as_bool()),
        Some(false)
    );
    let decoded: SipSettings = serde_json::from_value(json_val)?;
    db.save_sip_settings(&decoded)?;

    let loaded = db.get_sip_settings();
    assert!(!loaded.global_shortcuts_enabled);
    assert_eq!(loaded.reading_focus_shortcut.as_deref(), Some("alt+f"));
    assert_eq!(loaded.global_shortcuts.len(), 2);
    assert_eq!(
        loaded.global_shortcuts.get("clipClipboard"),
        Some(&GlobalShortcutConfig {
            shortcut: "mod+alt+o".to_string(),
            enabled: true,
        })
    );
    assert_eq!(
        loaded.global_shortcuts.get("openCommand"),
        Some(&GlobalShortcutConfig {
            shortcut: "alt+shift+space".to_string(),
            enabled: false,
        })
    );

    let _ = std::fs::remove_file(&dir);
    Ok(())
}

#[test]
fn delete_and_restore_article_respects_tombstone() -> Result<()> {
    let dir = std::env::temp_dir().join(format!(
        "sip_delete_restore_test_{}.db",
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    let mut db = RssDb::open(&dir)?;

    let art = RssArticle {
        id: "rss:del-test-1".to_string(),
        source_id: "feed:1".to_string(),
        source_name: "Test Feed".to_string(),
        origin: "personal".to_string(),
        title: "Deletable Article".to_string(),
        title_zh: None,
        summary: "Summary".to_string(),
        link: "https://example.com/del".to_string(),
        image: None,
        audio_url: None,
        video_url: None,
        published: None,
        published_ts: 1700000000000,
        content_html: Some("<p>Body</p>".to_string()),
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: Vec::new(),
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: 0,
        highlight_count: 0,
        social_meta_json: None,
    };

    assert_eq!(db.upsert_articles(&[art.clone()])?, 1);
    db.set_read(&art.id, true)?;
    db.set_bookmark(&art.id, true)?;
    db.upsert_article_meta(&art.id, None, Some(&vec!["ai".into()]), Some("my note"), Some("inbox"), Some(3), Some("h1"))?;

    let snap = db.delete_article(&art.id, true)?.expect("snapshot returned");
    assert!(db.get_article(&art.id)?.is_none());
    assert!(db.is_article_tombstoned(&art.id));
    assert!(snap.read_at.is_some());
    assert!(snap.bookmark_saved_at.is_some());

    // Re-upserting a tombstoned article must be ignored
    assert_eq!(db.upsert_articles(&[art.clone()])?, 0);
    assert!(db.get_article(&art.id)?.is_none());

    // Restoring clears tombstone and restores article + read/bookmark/meta
    assert!(db.restore_article(&snap)?);
    assert!(!db.is_article_tombstoned(&art.id));
    let restored = db.get_article(&art.id)?.expect("restored article");
    assert!(restored.is_read);
    assert!(restored.is_bookmarked);
    assert_eq!(restored.doc_note.as_deref(), Some("my note"));
    assert_eq!(restored.labels, vec!["ai".to_string()]);

    let _ = std::fs::remove_file(&dir);
    Ok(())
}

#[test]
fn repair_corrupted_readability_html_clears_only_binary_blobs() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut db = RssDb::open(&tmp.path().join("sip-repair-readability.db"))?;
    let bad = RssArticle {
        id: "social:test:hn:bad".to_string(),
        source_id: "social:test".to_string(),
        source_name: "HN".to_string(),
        origin: "social".to_string(),
        title: "JPEG link".to_string(),
        title_zh: None,
        summary: String::new(),
        link: "https://lemmy.ml/pictrs/image/demo.jpeg".to_string(),
        image: None,
        audio_url: None,
        video_url: None,
        published: None,
        published_ts: 1700000000000,
        content_html: Some("<div id=\"readability-page-1\" class=\"page\">\u{FFFD}\u{FFFD}\u{FFFD}\u{FFFD}C\x01\x01</div>".to_string()),
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: Vec::new(),
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: 0,
        highlight_count: 0,
        social_meta_json: None,
    };
    let good = RssArticle {
        id: "social:test:hn:good".to_string(),
        content_html: Some("<div id=\"readability-page-1\" class=\"page\"><p>Normal article with one \u{FFFD} char.</p></div>".to_string()),
        ..bad.clone()
    };
    db.upsert_articles(&[bad.clone(), good.clone()])?;
    db.repair_corrupted_readability_html()?;
    assert!(db.get_article(&bad.id)?.unwrap().content_html.is_none());
    assert!(db.get_article(&good.id)?.unwrap().content_html.is_some());
    Ok(())
}

#[test]
fn upsert_articles_preserves_wechat_fulltext_against_digest_downgrade() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut db = RssDb::open(&tmp.path().join("wx-fulltext.db"))?;
    let canon = "https://mp.weixin.qq.com/s?__biz=MzkxNjY0MzM1MA==&mid=2247499150&idx=1&sn=fc72b15a66d47380dfca5b4273278297";
    let id = format!("art:{}", crate::rss_api::sha256_short(&format!("feed:wx::{canon}")));
    let full = format!("<article>{}</article>", "<p>正文段落内容非常完整</p>".repeat(40));

    let full_art = RssArticle {
        id: id.clone(),
        source_id: "feed:wx".into(),
        source_name: "甲木未来派".into(),
        origin: "personal".into(),
        title: "WorkBuddy 年终复盘直播，速来！".into(),
        summary: "workbuddy年终揭秘！".into(),
        link: canon.into(),
        published_ts: 1797693774000,
        content_html: Some(full.clone()),
        ..Default::default()
    };
    let digest_art = RssArticle {
        content_html: Some("<p>workbuddy年终揭秘！</p>".into()),
        ..full_art.clone()
    };

    assert_eq!(db.upsert_articles(&[full_art])?, 1);
    assert_eq!(db.upsert_articles(&[digest_art])?, 0);
    assert_eq!(db.get_article(&id)?.unwrap().content_html.as_deref(), Some(full.as_str()));
    Ok(())
}

#[test]
fn migrate_dedup_wechat_articles_merges_duplicates_and_preserves_state() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let db_path = tmp.path().join("wx-dedup.db");
    let source_id = "feed:e67dc4aabd32f51b";
    let base = "https://mp.weixin.qq.com/s?__biz=MzkxNjY0MzM1MA==&mid=2247499150&idx=1&sn=fc72b15a66d47380dfca5b4273278297";
    let link_1 = format!("{base}&chksm=aaa111&scene=126&sessionid=1001");
    let link_2 = format!("{base}&chksm=bbb222&scene=126&sessionid=2002");
    let id_1 = format!("art:{}", crate::rss_api::sha256_short(&format!("{source_id}::{link_1}")));
    let id_2 = format!("art:{}", crate::rss_api::sha256_short(&format!("{source_id}::{link_2}")));
    let canonical_id = format!("art:{}", crate::rss_api::sha256_short(&format!("{source_id}::{base}")));
    let full_html = format!("<div class=\"rich_media_content\">{}</div>", "<p>完整正文</p>".repeat(50));

    {
        let mut db = RssDb::open(&db_path)?;
        db.upsert_articles(&[
            RssArticle {
                id: id_1.clone(),
                source_id: source_id.into(),
                source_name: "甲木未来派".into(),
                origin: "personal".into(),
                title: "WorkBuddy 年终复盘直播，速来！".into(),
                summary: "workbuddy年终揭秘！".into(),
                link: link_1,
                published_ts: 1797693774000,
                content_html: Some(full_html.clone()),
                ..Default::default()
            },
            RssArticle {
                id: id_2.clone(),
                source_id: source_id.into(),
                source_name: "甲木未来派".into(),
                origin: "personal".into(),
                title: "WorkBuddy 年终复盘直播，速来！".into(),
                summary: "workbuddy年终揭秘！".into(),
                link: link_2,
                published_ts: 1797693774000,
                content_html: Some("<p>workbuddy年终揭秘！</p>".into()),
                ..Default::default()
            },
        ])?;
        // Attach user state to the loser row (id_2) and chat to id_1
        db.conn.execute(
            "INSERT INTO read_state(article_id, read_at) VALUES(?1, 999999)",
            params![id_2],
        )?;
        db.conn.execute(
            "INSERT INTO bookmarks(article_id, saved_at, note) VALUES(?1, 888888, 'keep me')",
            params![id_2],
        )?;
        db.conn.execute(
            "INSERT INTO article_meta(article_id, labels_json, doc_note, triage_status, reading_minutes, content_hash, updated_at)
             VALUES(?1, '[\"wx\"]', 'doc note', '', 3, '', 777)",
            params![id_2],
        )?;
        db.conn.execute(
            "INSERT INTO highlights(id, source_kind, source_id, source_title, source_author, source_url, quote_orig, created_at)
             VALUES('hl-wx-1', 'article', ?1, 't', 'a', 'old', 'quote', 666)",
            params![id_2],
        )?;
        db.save_article_chat(&id_1, &[serde_json::json!({"role":"user","text":"hi"})])?;
        // Reset migration flag to simulate upgrading an existing database
        db.conn.execute("DELETE FROM kv_settings WHERE key = 'wechat_article_dedup_v1'", [])?;
    }

    let mut db2 = RssDb::open(&db_path)?;
    assert_eq!(db2.get_kv("wechat_article_dedup_v1").as_deref(), Some("1"));
    let count: i64 = db2.conn.query_row(
        "SELECT COUNT(*) FROM articles WHERE source_id = ?1",
        params![source_id],
        |r| r.get(0),
    )?;
    assert_eq!(count, 1);

    let kept = db2.get_article(&canonical_id)?.expect("canonical row should exist");
    assert_eq!(kept.link, base);
    assert_eq!(kept.content_html.as_deref(), Some(full_html.as_str()));
    assert!(kept.is_read);
    assert!(kept.is_bookmarked);
    assert_eq!(kept.doc_note.as_deref(), Some("doc note"));
    assert_eq!(kept.labels, vec!["wx".to_string()]);
    assert_eq!(db2.get_article_chat(&canonical_id).len(), 1);

    let (hl_sid, hl_url): (String, String) = db2.conn.query_row(
        "SELECT source_id, source_url FROM highlights WHERE id = 'hl-wx-1'",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    assert_eq!(hl_sid, canonical_id);
    assert_eq!(hl_url, base);

    // FTS still finds the canonical article
    let fts_hits: i64 = db2.conn.query_row(
        "SELECT COUNT(*) FROM articles_fts WHERE articles_fts MATCH 'WorkBuddy' AND article_id = ?1",
        params![canonical_id],
        |r| r.get(0),
    )?;
    assert_eq!(fts_hits, 1);

    // Subsequent refresh with digest does not insert a duplicate or clobber full text
    let added = db2.upsert_articles(&[RssArticle {
        id: canonical_id.clone(),
        source_id: source_id.into(),
        source_name: "甲木未来派".into(),
        origin: "personal".into(),
        title: "WorkBuddy 年终复盘直播，速来！".into(),
        summary: "workbuddy年终揭秘！".into(),
        link: base.into(),
        published_ts: 1797693774000,
        content_html: Some("<p>workbuddy年终揭秘！</p>".into()),
        ..Default::default()
    }])?;
    assert_eq!(added, 0);
    assert_eq!(
        db2.get_article(&canonical_id)?.unwrap().content_html.as_deref(),
        Some(full_html.as_str())
    );
    Ok(())
}

#[test]
fn sip_settings_defaults_ui_typography_and_audio_subtitles_next() {
    let legacy: SipSettings = serde_json::from_str(r#"{"fontSize": 18}"#).unwrap();
    assert_eq!(legacy.ui_font_preset, "modern");
    assert_eq!(legacy.ui_font_zh, "");
    assert_eq!(legacy.ui_font_en, "");
    assert_eq!(legacy.ui_font_mono, "");
    assert!((legacy.ui_font_scale - 1.0).abs() < f64::EPSILON);
    assert!(legacy.audio_subtitles_show_next);

    let round_trip = serde_json::json!({
        "uiFontPreset": "editorial",
        "uiFontZh": "LXGW WenKai",
        "uiFontEn": "Avenir Next",
        "uiFontMono": "JetBrains Mono",
        "uiFontScale": 1.05,
        "audioSubtitlesShowNext": false,
    });
    let parsed: SipSettings = serde_json::from_value(round_trip).unwrap();
    assert_eq!(parsed.ui_font_preset, "editorial");
    assert_eq!(parsed.ui_font_zh, "LXGW WenKai");
    assert_eq!(parsed.ui_font_en, "Avenir Next");
    assert_eq!(parsed.ui_font_mono, "JetBrains Mono");
    assert!((parsed.ui_font_scale - 1.05).abs() < 1e-6);
    assert!(!parsed.audio_subtitles_show_next);

    let serialized = serde_json::to_value(&parsed).unwrap();
    assert_eq!(serialized["uiFontPreset"], "editorial");
    assert_eq!(serialized["uiFontZh"], "LXGW WenKai");
    assert_eq!(serialized["uiFontEn"], "Avenir Next");
    assert_eq!(serialized["uiFontMono"], "JetBrains Mono");
    assert_eq!(serialized["uiFontScale"], 1.05);
    assert_eq!(serialized["audioSubtitlesShowNext"], false);
}

#[test]
fn update_highlight_color_normalizes_preserves_note_and_rejects_missing_id() -> Result<()> {
    let db = RssDb::open(Path::new(":memory:"))?;
    let hl = HighlightItem {
        id: "hl-color-1".into(),
        source_kind: "article".into(),
        source_id: "art-1".into(),
        source_title: "Title".into(),
        source_author: "Author".into(),
        source_url: "https://example.invalid/a".into(),
        quote_orig: "Original quote".into(),
        quote_zh: String::new(),
        note: "Keep this thought untouched".into(),
        time_label: String::new(),
        timestamp_sec: None,
        created_at: 1000,
        color: "amber".into(),
        tags: Vec::new(),
        anchor_json: String::new(),
        position_order: 0.0,
        external_id: String::new(),
        color_updated_at: 0,
    };
    db.insert_highlight(&hl)?;

    for style in ["underline", "wavy"] {
        let mut styled = hl.clone();
        styled.id = format!("styled-{style}");
        styled.color = format!("sky:{style}");
        db.insert_highlight(&styled)?;
        assert_eq!(db.get_highlight(&styled.id)?.unwrap().color, styled.color);
        assert_eq!(db.update_highlight_color(&styled.id, "green")?, format!("emerald:{style}"));
        let saved = db.get_highlight(&styled.id)?.unwrap();
        assert_eq!(saved.color, format!("emerald:{style}"));
        assert_eq!(saved.note, styled.note);
    }
    for color in ["amber", "rose", "violet", "sky", "emerald"] {
        let updated = db.update_highlight_color(&hl.id, color)?;
        assert_eq!(updated, color);
        let row = db.get_highlight(&hl.id)?.expect("highlight exists");
        assert_eq!(row.color, color);
        assert_eq!(row.note, "Keep this thought untouched");
    }

    assert_eq!(db.update_highlight_color(&hl.id, "blue")?, "sky");
    assert_eq!(db.update_highlight_color(&hl.id, "绿色")?, "emerald");
    assert_eq!(db.update_highlight_color(&hl.id, "RED")?, "rose");
    assert_eq!(db.update_highlight_color(&hl.id, "purple")?, "violet");
    let after_violet = db.get_highlight(&hl.id)?.expect("highlight exists");
    assert_eq!(after_violet.color, "violet");
    assert!(after_violet.color_updated_at > 0);
    assert_eq!(after_violet.note, "Keep this thought untouched");

    // Strict validation: empty or unknown/misspelled colors must fail without mutating color
    assert!(db.update_highlight_color(&hl.id, "").is_err());
    assert!(db.update_highlight_color(&hl.id, "   ").is_err());
    assert!(db.update_highlight_color(&hl.id, "bleu").is_err());
    assert!(db.update_highlight_color(&hl.id, "invalid-color").is_err());
    let still_violet = db.get_highlight(&hl.id)?.expect("highlight exists");
    assert_eq!(still_violet.color, "violet");
    assert_eq!(still_violet.color_updated_at, after_violet.color_updated_at);

    // Monotonic color_updated_at on subsequent recolor
    assert_eq!(db.update_highlight_color(&hl.id, "amber")?, "amber");
    let final_row = db.get_highlight(&hl.id)?.expect("highlight exists");
    assert_eq!(final_row.color, "amber");
    assert!(final_row.color_updated_at > after_violet.color_updated_at);
    assert_eq!(final_row.note, "Keep this thought untouched");

    assert!(db.update_highlight_color("hl-missing", "sky").is_err());
    Ok(())
}
