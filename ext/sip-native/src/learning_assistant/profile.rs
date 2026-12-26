//! [INPUT]: 从本地三库与设置提取读者资料。仅显式生成档案时调用模型。
//! [OUTPUT]: 持有数据库锁时核对待改记忆原文。拆分和合并读者自述与资料快照。合并记忆增补。主题改变时使旧推荐失效。统一读者自述和原句反馈的匹配入口。按词界核对推荐理由和显式反馈的原词。
//! [POS]: 对话、工具和偏好页共用读者档案。快照不含凭据。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::feedback_topics::{FeedbackTopics, has_anchor};
use super::{SipState, atomic_write, truncate_chars, unwrap_json_reply, user_md_path};
use anyhow::Result;
use serde_json::{Value, json};
use std::{collections::HashMap, fs, sync::Arc};
use subcast_core::{agents, llm, ops, settings};

// -- 偏好页和对话共用一次读改写。只在可用于选文的主题变化时重排。 --
pub(super) fn edit_memory(
    state: &SipState,
    expected: Option<&str>,
    edit: impl FnOnce(&str) -> String,
) -> Result<(String, bool)> {
    let (before, after) = {
        let db = state.rss_db.lock();
        let mut settings = db.get_sip_settings();
        anyhow::ensure!(expected.is_none_or(|s|s==settings.ai_memory_markdown),"Memory changed");
        let next = edit(&settings.ai_memory_markdown);
        if next == settings.ai_memory_markdown {
            return Ok((next, false));
        }
        let before = std::mem::replace(&mut settings.ai_memory_markdown, next);
        db.save_sip_settings(&settings)?;
        (before, settings.ai_memory_markdown)
    };
    // 下一步先锁选择状态再读库。此处须在释放数据库锁后通知它。
    use crate::reading_profile::parse_memory_vectors;
    if parse_memory_vectors(&before) != parse_memory_vectors(&after) {
        state.invalidate_stream_profile_cache();
        super::next_step::release_topic_hold(&state.data_dir)?;
    }
    Ok((after, true))
}

pub(super) fn reading_topics(state: &SipState) -> (String, String) {
    let memory = state.rss_read().get_sip_settings().ai_memory_markdown;
    crate::reading_preferences::memory_sections(&memory)
}

pub(super) fn preferred_topics(state: &SipState) -> String {
    reading_topics(state).0
}

// 只复述偏好页的短条目。排除格式说明和翻译风格。
fn topic_lines(topics: &str) -> impl Iterator<Item = &str> {
    topics
        .lines()
        .filter_map(|line| line.strip_prefix("- ").map(str::trim))
        .filter(|topic| (2..=40).contains(&topic.chars().count()))
}

// 每次选读只建一份有效反馈索引。主动推荐和限时选读使用同一份主题规则。
#[derive(Clone, Copy)]
pub(super) struct Focus<'a> {
    pub more: &'a str,
    pub less: &'a str,
    pub feedback: Option<&'a FeedbackTopics>,
}

impl<'a> From<(&'a str, &'a str)> for Focus<'a> {
    fn from((more, less): (&'a str, &'a str)) -> Self {
        Self {
            more,
            less,
            feedback: None,
        }
    }
}

impl Focus<'_> {
    pub fn topics(&self, avoid: bool) -> &str {
        if avoid { self.less } else { self.more }
    }

    pub fn active(&self, avoid: bool) -> bool {
        topic_lines(self.topics(avoid)).next().is_some()
            || self.feedback.is_some_and(|f| f.has(avoid))
    }

    pub fn might_match(&self, body: &str, avoid: bool) -> bool {
        use unicode_segmentation::UnicodeSegmentation;
        let topics = self.topics(avoid);
        // 每个短主题挑一个词预筛，允许换行和行内标记。可见原句另做词界校验。
        (topic_lines(topics).next().is_some()
            && has_anchor(body, |text| {
                topic_lines(topics).any(|topic| {
                    let word = topic
                        .unicode_words()
                        .max_by_key(|s| s.len())
                        .unwrap_or(topic);
                    if word
                        .chars()
                        .any(|ch| !ch.is_ascii() && (ch.is_uppercase() || ch.is_lowercase()))
                    {
                        text.to_lowercase().contains(&word.to_lowercase())
                    } else {
                        text.contains(&word.to_ascii_lowercase())
                    }
                })
            }))
            || self.feedback.is_some_and(|f| f.might_match(body, avoid))
    }
}

pub(super) fn matching_topic<'a>(
    topics: &'a str,
    title: &str,
    translated: Option<&str>,
    excerpt: &str,
) -> Option<&'a str> {
    let text = format!("{title}\n{}\n{excerpt}", translated.unwrap_or_default()).to_lowercase();
    topic_lines(topics)
        .filter(|topic| contains_topic(&text, &topic.to_lowercase()))
        .max_by_key(|topic| topic.chars().count())
}

// 两边都传小写文本。不能把英文长词内部的短串当成独立话题。
pub(super) fn contains_topic(text: &str, literal: &str) -> bool {
    text.match_indices(literal).any(|(i, phrase)| {
        let inside_word = |a: Option<char>, b: Option<char>| {
            a.is_some_and(|c| c.is_ascii_alphanumeric())
                && b.is_some_and(|c| c.is_ascii_alphanumeric())
        };
        !inside_word(text[..i].chars().next_back(), phrase.chars().next())
            && !inside_word(
                phrase.chars().next_back(),
                text[i + phrase.len()..].chars().next(),
            )
    })
}

const DOSSIER_START: &str = "<!--SIP_DOSSIER_START-->";
const DOSSIER_END: &str = "<!--SIP_DOSSIER_END-->";
const DEFAULT_USER_MD_HEADER: &str = "# 读者档案与偏好画像（USER.md）\n\n这里记录你的长期兴趣、信息摄入习惯与身份线索（仅保存在本机，随时可编辑）。\n";

pub(super) fn split_user_md(raw: &str) -> (String, String) {
    if let (Some(s), Some(e)) = (raw.find(DOSSIER_START), raw.find(DOSSIER_END)) {
        if e > s {
            let head = raw[..s].trim().to_string();
            let body = raw[s + DOSSIER_START.len()..e].trim().to_string();
            return (
                if head.is_empty() {
                    DEFAULT_USER_MD_HEADER.trim().to_string()
                } else {
                    head
                },
                body,
            );
        }
    }
    let clean = raw.trim();
    (
        if clean.is_empty() {
            DEFAULT_USER_MD_HEADER.trim().to_string()
        } else {
            clean.to_string()
        },
        String::new(),
    )
}

pub(super) fn merge_user_md(curated_head: &str, dossier: &str) -> String {
    let head = if curated_head.trim().is_empty() {
        DEFAULT_USER_MD_HEADER.trim()
    } else {
        curated_head.trim()
    };
    if dossier.trim().is_empty() {
        format!("{head}\n")
    } else {
        format!(
            "{head}\n\n{DOSSIER_START}\n{}\n{DOSSIER_END}\n",
            dossier.trim()
        )
    }
}

fn theme_label(id: &str) -> &'static str {
    match id {
        "frost-amber" => "霜银琥珀",
        "pure-ink" => "素纸纯墨",
        "cloud-indigo" => "云石深靛",
        "bone-seal" => "骨瓷朱印",
        "celadon-rain" => "雨霁天青",
        _ => "默认主题",
    }
}

/// 从本地设置、账号和书库生成资料快照。
/// 快照不写入 Cookie、密钥和令牌。
pub(super) fn build_reader_dossier(state: &SipState) -> String {
    let social_cfg = crate::social::get_social_config(state);
    let mut connected: Vec<String> = Vec::new();
    if social_cfg
        .get("xCookieConfigured")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || social_cfg
            .get("xOfficialApiConnected")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    {
        let handle = social_cfg
            .get("xOfficialApiUsername")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(|u| format!("（@{u}）"))
            .unwrap_or_default();
        connected.push(format!("X / Twitter{handle}"));
    }
    if social_cfg
        .get("zhihuCookieConfigured")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        connected.push("知乎".to_string());
    }
    if social_cfg
        .get("jikeCookieConfigured")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        connected.push("即刻".to_string());
    }
    if social_cfg
        .get("weiboCookieConfigured")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        connected.push("微博".to_string());
    }
    if social_cfg
        .get("xhsCookieConfigured")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        connected.push("小红书".to_string());
    }
    if social_cfg
        .get("redditCookieConfigured")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        connected.push("Reddit".to_string());
    }
    if social_cfg
        .get("wechatMpConfigured")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || social_cfg
            .get("wechatMpCookieConfigured")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    {
        connected.push("微信公众号".to_string());
    }
    if crate::wk_cookies::youtube_signed_in() {
        connected.push("YouTube".to_string());
    }
    if crate::wk_cookies::bilibili_signed_in() {
        connected.push("B站（Bilibili）".to_string());
    }

    let (feeds, qiaomu_sources, obsidian_sources, highlights, sip_s) = {
        let db = state.rss_db.lock();
        let f = db.list_personal_feeds().unwrap_or_default();
        let q = db.list_qiaomu_sources().unwrap_or_default();
        let o = db.list_obsidian_sources().unwrap_or_default();
        let h = db.list_highlights_limit(10).unwrap_or_default();
        let s = db.get_sip_settings();
        (f, q, o, h, s)
    };
    let shows = state
        .subcast
        .db
        .lock()
        .pipe_ref(|conn| subcast_core::db::list_shows(conn).unwrap_or_default());
    let books = state.book_db.lock().list_books().unwrap_or_default();
    let local_agents: Vec<String> = agents::installed()
        .into_iter()
        .map(|f| agents::display(f.kind).to_string())
        .collect();

    if highlights.iter().any(|h| h.source_kind == "weread") {
        connected.push("微信读书（已同步笔记）".to_string());
    }
    if !obsidian_sources.is_empty() {
        let names: Vec<String> = obsidian_sources
            .iter()
            .take(4)
            .map(|o| o.name.clone())
            .collect();
        connected.push(format!("Obsidian 本地文件夹（{}）", names.join("、")));
    }

    // 按平台和类型汇总关注的作者。
    let mut by_platform: HashMap<String, Vec<String>> = HashMap::new();
    for f in &feeds {
        let key = if !f.platform.trim().is_empty() {
            f.platform.to_ascii_lowercase()
        } else if f.feed_kind == "social" {
            "social".to_string()
        } else {
            "rss".to_string()
        };
        let label = match key.as_str() {
            "x" | "twitter" => "X 关注",
            "zhihu" => "知乎关注",
            "jike" => "即刻关注",
            "weibo" => "微博关注",
            "xiaohongshu" | "xhs" => "小红书关注",
            "reddit" => "Reddit",
            "wechat" | "wechat_mp" => "微信公众号",
            "bluesky" => "Bluesky",
            "github" => "GitHub",
            "rss" => "博客/RSS",
            _ => "其他订阅",
        };
        by_platform
            .entry(label.to_string())
            .or_default()
            .push(f.title.clone());
    }

    let mut lines = vec!["## 本机账号与订阅档案（自动同步，不含密钥/Cookie）".to_string()];
    if connected.is_empty() {
        lines.push("- 已登录平台账号：暂未检测到已登录的社交/音视频平台账号（可在「设置」或「发现」登录）。".to_string());
    } else {
        lines.push(format!("- 已登录/已连接平台：{}", connected.join("、")));
    }
    if !local_agents.is_empty() {
        lines.push(format!("- 可用本机 CLI Agent：{}", local_agents.join("、")));
    }
    lines.push(format!(
        "- 订阅总览：博客/社交源 {} 个、精选栏目 {} 个、播客/视频节目 {} 个、本地电子书 {} 本、近期划线 {} 条",
        feeds.len(),
        qiaomu_sources.len(),
        shows.len(),
        books.len(),
        highlights.len()
    ));

    let mut plat_keys: Vec<String> = by_platform.keys().cloned().collect();
    plat_keys.sort();
    for pk in plat_keys {
        if let Some(list) = by_platform.get(&pk) {
            let sample: Vec<&str> = list.iter().take(12).map(String::as_str).collect();
            let suffix = if list.len() > 12 {
                format!(" 等 {} 个", list.len())
            } else {
                String::new()
            };
            lines.push(
                format!("- {pk}：{}{} ", sample.join("、"), suffix)
                    .trim_end()
                    .to_string(),
            );
        }
    }

    if !shows.is_empty() {
        let sample: Vec<&str> = shows.iter().take(16).map(|s| s.title.as_str()).collect();
        let suffix = if shows.len() > 16 {
            format!(" 等 {} 档", shows.len())
        } else {
            String::new()
        };
        lines.push(format!(
            "- 已订阅播客/视频节目：{}{}",
            sample.join("、"),
            suffix
        ));
    }

    if !books.is_empty() {
        let sample: Vec<String> = books
            .iter()
            .filter(|b| b.status == "reading" || b.progress_fraction > 0.01)
            .take(6)
            .map(|b| {
                format!(
                    "《{}》({}%)",
                    b.title,
                    (b.progress_fraction * 100.0).round() as i32
                )
            })
            .collect();
        if !sample.is_empty() {
            lines.push(format!("- 在读书籍：{}", sample.join("、")));
        }
    }

    lines.push(format!(
        "- 当前界面设置：主题「{}」({}) · 外观 {} · 字体 {} {}px · 双语模式 {} ({}) · 字幕模式 {} · 语言 {}",
        theme_label(&sip_s.theme_id),
        sip_s.theme_id,
        sip_s.color_mode,
        sip_s.font_family,
        sip_s.font_size,
        sip_s.bilingual_default_mode,
        sip_s.bilingual_order,
        sip_s.subtitle_mode,
        sip_s.ui_language
    ));

    lines.join("\n")
}

trait PipeRef<T> {
    fn pipe_ref<R>(&self, f: impl FnOnce(&T) -> R) -> R;
}
impl<T> PipeRef<T> for parking_lot::MutexGuard<'_, T> {
    fn pipe_ref<R>(&self, f: impl FnOnce(&T) -> R) -> R {
        f(&**self)
    }
}

pub(super) fn ensure_user_md(state: &SipState) -> String {
    let p = user_md_path(&state.data_dir);
    let existing = fs::read_to_string(&p).unwrap_or_default();
    let (head, _) = split_user_md(&existing);
    let dossier = build_reader_dossier(state);
    let merged = merge_user_md(&head, &dossier);
    if merged != existing {
        let _ = atomic_write(&p, &merged);
    }
    merged
}

pub async fn refresh_user_profile(state: &Arc<SipState>, payload: &Value) -> Result<Value> {
    let use_ai = payload
        .get("useAi")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let p = user_md_path(&state.data_dir);
    let existing = fs::read_to_string(&p).unwrap_or_default();
    let (mut head, _) = split_user_md(&existing);
    let dossier = build_reader_dossier(state);

    if use_ai {
        let memory_md = state.rss_db.lock().get_sip_settings().ai_memory_markdown;
        let highlights = state
            .rss_db
            .lock()
            .list_highlights_limit(18)
            .unwrap_or_default();
        let hl_lines: Vec<String> = highlights
            .iter()
            .map(|h| {
                let q = if !h.quote_zh.trim().is_empty() {
                    &h.quote_zh
                } else {
                    &h.quote_orig
                };
                format!("- 《{}》：{}", h.source_title, truncate_chars(q, 80))
            })
            .collect();
        if let Ok(resolved) = settings::resolve_chat_provider(&state.subcast, None, None) {
            if settings::provider_ready(&resolved) {
                let prompt = format!(
                    "请基于以下真实的 Sip 本机账号/订阅档案、阅读记忆与近期划线，帮用户整理一份精炼克制的中文「读者档案与偏好画像」（Markdown，200～350 字，包含：核心关注领域、信息摄入渠道特征、偏好深度与表达风格、近期思考主线）。严禁编造未出现的事实，严禁包在 JSON 里，不使用 emoji。\n\n{}\n\n【MEMORY.md】\n{}\n\n【近期划线样本】\n{}",
                    dossier,
                    truncate_chars(&memory_md, 800),
                    hl_lines.join("\n")
                );
                let noop = subcast_core::ctx::NoopSink;
                let req_id = format!("user-profile:{}", chrono::Utc::now().timestamp_millis());
                if let Ok(text) = ops::llm_chat(
                    &state.subcast,
                    &req_id,
                    &resolved.provider,
                    "你是严谨克制的个人阅读研究助理，只输出纯中文 Markdown 档案正文。",
                    &[llm::Message {
                        role: "user".to_string(),
                        content: prompt,
                    }],
                    Some(800),
                    None,
                    None,
                    &noop,
                )
                .await
                {
                    let clean = unwrap_json_reply(&text);
                    if !clean.trim().is_empty() {
                        head = if clean.trim_start().starts_with('#') {
                            clean.trim().to_string()
                        } else {
                            format!("# 读者档案与偏好画像（USER.md）\n\n{}", clean.trim())
                        };
                    }
                }
            }
        }
    }

    let merged = merge_user_md(&head, &dossier);
    atomic_write(&p, &merged)?;
    Ok(json!({
        "ok": true,
        "userProfileMarkdown": merged,
        "dossier": dossier,
    }))
}

pub(super) fn append_markdown_section(existing: &str, heading: &str, addition: &str) -> String {
    let clean = addition.trim();
    if clean.is_empty() {
        return existing.to_string();
    }
    if existing.contains(clean) {
        return existing.to_string();
    }
    let bullet = if clean.starts_with('-') || clean.starts_with('•') {
        clean.to_string()
    } else {
        format!("- {clean}")
    };
    let base = existing.trim_end();
    if base.is_empty() {
        return format!("## {heading}\n{bullet}\n");
    }
    if base.contains(&format!("## {heading}")) {
        format!("{base}\n{bullet}\n")
    } else {
        format!("{base}\n\n## {heading}\n{bullet}\n")
    }
}

/// 提取正文末尾的阅读偏好、心跳与档案增补。
/// 兼容旧版 HTML 注释指令。依次返回
/// `(clean_visible_text, memory_append, heartbeat_append, user_append)`.
pub(super) fn extract_memory_update(
    raw: &str,
) -> (String, Option<String>, Option<String>, Option<String>) {
    let mut mem: Option<String> = None;
    let mut hb: Option<String> = None;
    let mut usr: Option<String> = None;
    let mut working = raw.to_string();

    // 兼容旧版注释指令。
    let marker = "<!--SIP_MEMORY_UPDATE:";
    if let Some(start) = working.find(marker) {
        let rest = &working[start + marker.len()..];
        if let Some(end_rel) = rest.find("-->") {
            let json_str = rest[..end_rel].trim();
            let parsed: Value = serde_json::from_str(json_str).unwrap_or(Value::Null);
            mem = parsed
                .get("memoryAppend")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            hb = parsed
                .get("heartbeatAppend")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let after = rest[end_rel + 3..].to_string();
            working = format!("{}{}", working[..start].trim_end(), after)
                .trim()
                .to_string();
        } else {
            working = working[..start].trim_end().to_string();
        }
    }

    // 逐行提取纯文本标记，避免要求命令行模型输出整段 JSON。
    let mut kept_lines = Vec::new();
    for line in working.lines() {
        let t = line.trim();
        if let Some(v) = t.strip_prefix("[SIP_MEMORY_ADD]") {
            let clean = v.trim();
            if !clean.is_empty() {
                mem = Some(clean.to_string());
            }
            continue;
        }
        if let Some(v) = t.strip_prefix("[SIP_HEARTBEAT_ADD]") {
            let clean = v.trim();
            if !clean.is_empty() {
                hb = Some(clean.to_string());
            }
            continue;
        }
        if let Some(v) = t.strip_prefix("[SIP_USER_ADD]") {
            let clean = v.trim();
            if !clean.is_empty() {
                usr = Some(clean.to_string());
            }
            continue;
        }
        kept_lines.push(line);
    }

    (kept_lines.join("\n").trim().to_string(), mem, hb, usr)
}
