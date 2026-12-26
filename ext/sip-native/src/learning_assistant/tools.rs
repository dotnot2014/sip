//! [INPUT]: 解析对话里的工具请求，复用 capability 分派与设置白名单。
//! [OUTPUT]: 调研摘要按 hits 与 notices 报告条数和受限来源。返回工具结果（附带 sipLink 内部预览/打开链接）、中文工具名与结果摘要、读写分类、去重键、按工具类型分级裁剪的模型输出，以及设置差异和刷新标识。
//! [POS]: 对话与本机功能的边界。单独维护可修改的设置项。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::profile::{append_markdown_section, build_reader_dossier, merge_user_md, split_user_md};
use super::{
    SipState, assistant_activity, atomic_write, encode_query_value, is_media_url, is_raw_feed_url,
    is_social_profile_url, load_config, save_config, sip_open_link, sip_preview_link,
    truncate_chars, user_md_path,
};
use anyhow::Result;
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, sync::Arc};

pub(super) fn extract_tool_calls(raw: &str) -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let t = line.trim();
        let Some(rest) = t.strip_prefix("[SIP_TOOL]") else {
            continue;
        };
        let rest = rest.trim();
        if rest.is_empty() {
            continue;
        }
        let (tool, args_str) = match rest.find(|c: char| c.is_whitespace()) {
            Some(idx) => (&rest[..idx], rest[idx..].trim()),
            None => (rest, "{}"),
        };
        let args = if args_str.is_empty() {
            json!({})
        } else {
            serde_json::from_str::<Value>(args_str).unwrap_or_else(|_| json!({}))
        };
        out.push((tool.trim().to_string(), args));
    }
    out
}

pub(super) fn tool_display_label(tool: &str) -> String {
    match tool {
        "sip_get_settings" => "读取 Sip 设置".to_string(),
        "sip_update_settings" => "修改 Sip 设置".to_string(),
        "sip_list_subscriptions" => "查看订阅与账号".to_string(),
        "sip_subscribe" | "sip_add_rss_subscription" => "添加订阅".to_string(),
        "sip_unsubscribe" => "取消订阅".to_string(),
        "sip_manage_subscription" => "整理订阅与分组".to_string(),
        "sip_refresh_feeds" => "刷新订阅内容".to_string(),
        "sip_discover_web" => "跨平台搜索发现".to_string(),
        "sip_preview_source" => "预览内容源".to_string(),
        "sip_search_knowledge" => "检索本机知识库".to_string(),
        "sip_list_articles" => "查看文章列表".to_string(),
        "sip_get_document" => "读取正文详情".to_string(),
        "sip_list_shows" => "查看订阅节目".to_string(),
        "sip_list_episodes" => "查看播客单集".to_string(),
        "sip_get_episode" => "读取单集内容".to_string(),
        "sip_episode_ai_action" => "生成单集导读".to_string(),
        "sip_list_books" => "查看电子书架".to_string(),
        "sip_get_book" => "读取书籍详情".to_string(),
        "sip_download_book" => "下载电子书".to_string(),
        "sip_export_epub" => "导出 EPUB".to_string(),
        "sip_list_highlights" => "读取划线笔记".to_string(),
        "sip_add_highlight" => "保存笔记".to_string(),
        "sip_get_daily_briefing" => "读取今日简报".to_string(),
        "sip_get_recommendations" => "获取阅读推荐".to_string(),
        "sip_lookup_word" => "查离线词典".to_string(),
        "sip_add_vocab" => "加入生词本".to_string(),
        "sip_list_vocab" => "查看生词本".to_string(),
        "sip_get_hn" => "查看 HN 讨论".to_string(),
        "sip_get_ambient_connections" => "查找关联知识".to_string(),
        "sip_save_url" => "剪藏网页".to_string(),
        "sip_clip_social" => "剪藏社交动态".to_string(),
        "sip_research" => "跨平台调研".to_string(),
        "sip_fetch_content" => "抓取内容详情".to_string(),
        "sip_update_user_profile" => "更新读者档案".to_string(),
        "sip_generate_image" => "调用生图模型".to_string(),
        "sip_get_learning_stats" => "查看学习统计".to_string(),
        "sip_trigger_sync" => "触发云端同步".to_string(),
        other => other.to_string(),
    }
}

pub(super) fn is_write_tool(tool: &str) -> bool {
    if matches!(
        tool,
        "sip_update_settings" | "sip_update_user_profile" | "sip_generate_image"
    ) {
        return true;
    }
    crate::capabilities::find_capability(tool)
        .is_some_and(|spec| spec.access == crate::capabilities::CapabilityAccess::Write)
}

fn canonicalize_json(val: &Value) -> Value {
    match val {
        Value::Object(map) => {
            let mut sorted = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k.clone(), canonicalize_json(v));
            }
            let mut out = serde_json::Map::new();
            for (k, v) in sorted {
                out.insert(k, v);
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(canonicalize_json).collect()),
        other => other.clone(),
    }
}

pub(super) fn canonical_tool_call_key(tool: &str, args: &Value) -> String {
    let canonical = serde_json::to_string(&canonicalize_json(args)).unwrap_or_default();
    format!("{}|{}", tool.trim(), canonical)
}

fn count_from_keys(val: &Value, keys: &[&str]) -> Option<usize> {
    val.get("count")
        .and_then(Value::as_u64)
        .map(|c| c as usize)
        .or_else(|| keys.iter().find_map(|k| val.get(*k)?.as_array().map(Vec::len)))
}

fn count_discover_results(val: &Value) -> usize {
    let mut total = 0usize;
    for k in ["items", "results", "feeds", "podcasts", "books", "videos", "readwiseLeaderboard"] {
        if let Some(arr) = val.get(k).and_then(Value::as_array) {
            total += arr.len();
        }
    }
    if let Some(arr) = val.get("content").and_then(|c| c.get("items")).and_then(Value::as_array) {
        total += arr.len();
    }
    if let Some(arr) = val.get("featured").and_then(|f| f.get("items")).and_then(Value::as_array) {
        total += arr.len();
    }
    if let Some(creators) = val.get("creators") {
        if let Some(arr) = creators.as_array() {
            total += arr.len();
        } else if let Some(arr) = creators.get("items").and_then(Value::as_array) {
            total += arr.len();
        } else if let Some(arr) = creators.get("accounts").and_then(Value::as_array) {
            total += arr.len();
        } else if let Some(arr) = creators.get("people").and_then(Value::as_array) {
            total += arr.len();
        }
    }
    if let Some(media) = val.get("media") {
        if let Some(arr) = media.as_array() {
            total += arr.len();
        } else {
            for mk in ["items", "results", "shows", "episodes", "videos", "podcasts"] {
                if let Some(arr) = media.get(mk).and_then(Value::as_array) {
                    total += arr.len();
                }
            }
        }
    }
    total
}

fn value_has_non_empty_content(val: Option<&Value>) -> bool {
    match val {
        Some(Value::String(s)) => !s.trim().is_empty(),
        Some(Value::Object(m)) => !m.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        _ => false,
    }
}

fn summarize_capability_output(tool: &str, val: &Value) -> String {
    match tool {
        "sip_list_episodes" => match count_from_keys(val, &["episodes"]).unwrap_or(0) {
            0 => "未找到匹配单集".to_string(),
            n => format!("找到 {n} 期单集"),
        },
        "sip_list_shows" => match count_from_keys(val, &["shows"]).unwrap_or(0) {
            0 => "未找到匹配节目".to_string(),
            n => format!("找到 {n} 档节目"),
        },
        "sip_list_articles" => match count_from_keys(val, &["articles"]).unwrap_or(0) {
            0 => "未找到匹配文章".to_string(),
            n => format!("找到 {n} 篇文章"),
        },
        "sip_list_books" => {
            let local = val
                .get("books")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            let weread = val
                .get("wereadBooks")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            match local + weread {
                0 => "书架未命中".to_string(),
                n => format!("找到 {n} 本书"),
            }
        }
        "sip_list_highlights" => {
            match count_from_keys(val, &["highlights", "items"]).unwrap_or(0) {
                0 => "暂无划线笔记".to_string(),
                n => format!("读取 {n} 条划线"),
            }
        }
        "sip_list_subscriptions" => "已读取订阅列表".to_string(),
        "sip_search_knowledge" => {
            match count_from_keys(val, &["hits", "results"]).unwrap_or(0) {
                0 => "知识库未命中".to_string(),
                n => format!("命中 {n} 条记录"),
            }
        }
        "sip_discover_web" => match count_discover_results(val) {
            0 => {
                let notice = val
                    .get("notice")
                    .and_then(Value::as_str)
                    .or_else(|| {
                        val.get("content")
                            .and_then(|c| c.get("notice"))
                            .and_then(Value::as_str)
                    })
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                match notice {
                    Some(n) => truncate_chars(n, 48),
                    None => "未发现匹配内容".to_string(),
                }
            }
            n => format!("发现 {n} 条结果"),
        },
        "sip_get_episode" => {
            let has_guide = value_has_non_empty_content(val.get("guide"))
                || value_has_non_empty_content(val.get("deepArticle"));
            let has_transcript = val
                .get("transcriptMeta")
                .and_then(|m| m.get("hasTranscript"))
                .and_then(Value::as_bool)
                .unwrap_or(false)
                || value_has_non_empty_content(val.get("transcriptChunk"));
            match (has_guide, has_transcript) {
                (true, true) => "已读取导读与字幕".to_string(),
                (true, false) => "已读取单集导读".to_string(),
                (false, true) => "已读取单集字幕".to_string(),
                (false, false) => "已读取简介（暂无字幕）".to_string(),
            }
        }
        "sip_get_document" | "sip_fetch_content" => "已读取正文内容".to_string(),
        "sip_research" => {
            let n = val["hits"].as_array().map_or(0, Vec::len);
            let limited = val["notices"].as_object().is_some_and(|m| !m.is_empty());
            let suffix = if limited { "，部分来源受限" } else { "" };
            match n {
                0 => format!("跨平台调研未找到匹配资料{suffix}"),
                _ => format!("跨平台调研找到 {n} 条资料{suffix}"),
            }
        }
        "sip_get_daily_briefing" => "已读取今日简报".to_string(),
        "sip_get_recommendations" => match count_from_keys(val, &["items", "picks"]).unwrap_or(0) {
            0 => "暂无新推荐".to_string(),
            n => format!("获取 {n} 条推荐"),
        },
        "sip_lookup_word" => "已查询词典".to_string(),
        "sip_subscribe" | "sip_add_rss_subscription" => "已添加订阅".to_string(),
        "sip_unsubscribe" => "已取消订阅".to_string(),
        "sip_refresh_feeds" => "已刷新订阅".to_string(),
        "sip_add_highlight" => "已保存笔记".to_string(),
        "sip_save_url" | "sip_clip_social" => "已剪藏内容".to_string(),
        "sip_add_vocab" => "已加入生词本".to_string(),
        "sip_trigger_sync" => "已触发同步".to_string(),
        _ => "已完成".to_string(),
    }
}

fn strip_noise_keys(val: &mut Value, keys: &[&str], depth: usize) {
    if depth > 8 {
        return;
    }
    match val {
        Value::Object(map) => {
            for k in keys {
                map.remove(*k);
            }
            for v in map.values_mut() {
                strip_noise_keys(v, keys, depth + 1);
            }
        }
        Value::Array(items) => {
            for item in items {
                strip_noise_keys(item, keys, depth + 1);
            }
        }
        _ => {}
    }
}

fn truncate_json_string(val: Option<&Value>, max_chars: usize) -> Option<Value> {
    match val {
        Some(Value::String(s)) => {
            if s.trim().is_empty() {
                None
            } else {
                Some(json!(truncate_chars(s, max_chars)))
            }
        }
        Some(v @ Value::Object(_)) if value_has_non_empty_content(Some(v)) => {
            let mut cloned = v.clone();
            strip_noise_keys(&mut cloned, &["cover", "thumbnail", "avatar", "audioUrl", "imageData", "artwork"], 0);
            Some(cloned)
        }
        _ => None,
    }
}

pub(super) fn format_tool_output_for_llm(tool: &str, val: &Value) -> String {
    if val.get("error").is_some() {
        let serialized = serde_json::to_string(val).unwrap_or_default();
        return truncate_chars(&serialized, 1_200);
    }
    match tool {
        "sip_get_episode" => {
            let mut compact = serde_json::Map::new();
            if let Some(ep) = val.get("episode").and_then(Value::as_object) {
                let mut ep_out = serde_json::Map::new();
                for k in ["id", "title", "titleZh", "publishedIso", "duration", "url", "sipLink"] {
                    if let Some(v) = ep.get(k) {
                        ep_out.insert(k.to_string(), v.clone());
                    }
                }
                if let Some(desc) = ep.get("description").and_then(Value::as_str) {
                    if !desc.trim().is_empty() {
                        ep_out.insert("description".to_string(), json!(truncate_chars(desc, 1200)));
                    }
                }
                compact.insert("episode".to_string(), Value::Object(ep_out));
            }
            if let Some(show) = val.get("show").and_then(Value::as_object) {
                let mut show_out = serde_json::Map::new();
                for k in ["id", "title", "author"] {
                    if let Some(v) = show.get(k) {
                        show_out.insert(k.to_string(), v.clone());
                    }
                }
                compact.insert("show".to_string(), Value::Object(show_out));
            }
            if let Some(notes) = truncate_json_string(val.get("notes"), 800) {
                compact.insert("notes".to_string(), notes);
            }
            let guide = truncate_json_string(val.get("guide"), 4000);
            let deep = truncate_json_string(val.get("deepArticle"), 4000);
            let tr_chunk = truncate_json_string(val.get("transcriptChunk"), 5000);
            let has_any_body = guide.is_some() || deep.is_some() || tr_chunk.is_some();
            if let Some(g) = guide {
                compact.insert("guide".to_string(), g);
            }
            if let Some(d) = deep {
                compact.insert("deepArticle".to_string(), d);
            }
            if let Some(tm) = val.get("transcriptMeta") {
                compact.insert("transcriptMeta".to_string(), tm.clone());
            }
            if let Some(tc) = tr_chunk {
                compact.insert("transcriptChunk".to_string(), tc);
            }
            if let Some(hls) = val.get("highlights").and_then(Value::as_array) {
                if !hls.is_empty() {
                    let sliced: Vec<Value> = hls.iter().take(10).cloned().collect();
                    compact.insert("highlights".to_string(), Value::Array(sliced));
                }
            }
            if let Some(link) = val.get("sipLink") {
                compact.insert("sipLink".to_string(), link.clone());
            }
            if !has_any_body {
                compact.insert(
                    "contentStatus".to_string(),
                    json!("no_transcript_or_guide_yet"),
                );
            }
            let serialized = serde_json::to_string(&Value::Object(compact)).unwrap_or_default();
            truncate_chars(&serialized, 10_000)
        }
        "sip_discover_web" => {
            let mut compact = serde_json::Map::new();
            if let Some(p) = val.get("platform") {
                compact.insert("platform".to_string(), p.clone());
            }
            if let Some(n) = val
                .get("notice")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                compact.insert("notice".to_string(), json!(n));
            }
            if let Some(content) = val.get("content") {
                let mut c_out = serde_json::Map::new();
                if let Some(cn) = content
                    .get("notice")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    c_out.insert("notice".to_string(), json!(cn));
                }
                if let Some(arr) = content.get("items").and_then(Value::as_array) {
                    let sliced: Vec<Value> = arr
                        .iter()
                        .take(10)
                        .map(|it| {
                            let mut o = serde_json::Map::new();
                            for k in [
                                "platform",
                                "title",
                                "author",
                                "authorUrl",
                                "url",
                                "sipLink",
                                "metricsText",
                                "publishedText",
                                "mediaKind",
                            ] {
                                if let Some(v) = it.get(k) {
                                    o.insert(k.to_string(), v.clone());
                                }
                            }
                            if let Some(sn) = it
                                .get("snippet")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            {
                                o.insert("snippet".to_string(), json!(truncate_chars(sn, 180)));
                            }
                            Value::Object(o)
                        })
                        .collect();
                    c_out.insert("items".to_string(), Value::Array(sliced));
                }
                if !c_out.is_empty() {
                    compact.insert("content".to_string(), Value::Object(c_out));
                }
            }
            if let Some(creators) = val.get("creators") {
                let arr = creators.as_array().or_else(|| {
                    ["results", "people", "accounts", "items"]
                        .iter()
                        .find_map(|k| creators.get(*k).and_then(Value::as_array))
                });
                if let Some(list) = arr {
                    let sliced: Vec<Value> = list
                        .iter()
                        .take(6)
                        .map(|it| {
                            let mut o = serde_json::Map::new();
                            for k in ["name", "handle", "inputUrl", "sipLink", "followers"] {
                                if let Some(v) = it.get(k) {
                                    o.insert(k.to_string(), v.clone());
                                }
                            }
                            if let Some(bio) = it
                                .get("bio")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            {
                                o.insert("bio".to_string(), json!(truncate_chars(bio, 100)));
                            }
                            Value::Object(o)
                        })
                        .collect();
                    compact.insert("creators".to_string(), Value::Array(sliced));
                }
            }
            for k in ["results", "items", "books"] {
                if let Some(arr) = val.get(k).and_then(Value::as_array) {
                    let mut sliced: Vec<Value> = arr.iter().take(10).cloned().collect();
                    for item in &mut sliced {
                        strip_noise_keys(
                            item,
                            &["cover", "thumbnail", "avatar", "audioUrl", "contentHtml", "imageData", "artwork"],
                            0,
                        );
                    }
                    compact.insert(k.to_string(), Value::Array(sliced));
                }
            }
            let serialized = serde_json::to_string(&Value::Object(compact)).unwrap_or_default();
            truncate_chars(&serialized, 6_000)
        }
        "sip_get_document"
        | "sip_fetch_content"
        | "sip_research"
        | "sip_get_book"
        | "sip_get_daily_briefing" => {
            let mut cloned = val.clone();
            strip_noise_keys(
                &mut cloned,
                &["cover", "thumbnail", "avatar", "audioUrl", "imageData", "artwork"],
                0,
            );
            let serialized = serde_json::to_string(&cloned).unwrap_or_default();
            truncate_chars(&serialized, 8_000)
        }
        _ => {
            let mut cloned = val.clone();
            strip_noise_keys(
                &mut cloned,
                &[
                    "cover",
                    "thumbnail",
                    "avatar",
                    "audioUrl",
                    "contentHtml",
                    "imageData",
                    "artwork",
                ],
                0,
            );
            let serialized = serde_json::to_string(&cloned).unwrap_or_default();
            truncate_chars(&serialized, 3_600)
        }
    }
}

pub(super) struct ToolExecOutcome {
    pub(super) output: Value,
    pub(super) summary: String,
    pub(super) ok: bool,
    pub(super) settings_patch: Option<Value>,
    pub(super) refresh_subscriptions: bool,
    pub(super) refresh_books: bool,
    pub(super) refresh_highlights: bool,
}

fn apply_sip_settings_patch(state: &SipState, args: &Value) -> Result<(Value, Value)> {
    let mut s = state.rss_db.lock().get_sip_settings();
    let mut patch = serde_json::Map::new();

    if let Some(v) = args.get("themeId").and_then(Value::as_str) {
        if matches!(
            v,
            "frost-amber" | "pure-ink" | "cloud-indigo" | "bone-seal" | "celadon-rain"
        ) {
            s.theme_id = v.to_string();
            patch.insert("themeId".into(), json!(v));
        }
    }
    if let Some(v) = args.get("colorMode").and_then(Value::as_str) {
        if matches!(v, "system" | "light" | "dark") {
            s.color_mode = v.to_string();
            patch.insert("colorMode".into(), json!(v));
        }
    }
    if let Some(v) = args
        .get("fontFamily")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
    {
        s.font_family = v.trim().to_string();
        patch.insert("fontFamily".into(), json!(s.font_family));
    }
    if let Some(v) = args.get("fontSize").and_then(Value::as_i64) {
        s.font_size = v.clamp(13, 28) as i32;
        patch.insert("fontSize".into(), json!(s.font_size));
    }
    if let Some(v) = args.get("lineHeight").and_then(Value::as_f64) {
        s.line_height = v.clamp(1.2, 2.4);
        patch.insert("lineHeight".into(), json!(s.line_height));
    }
    if let Some(v) = args.get("maxWidth").and_then(Value::as_i64) {
        s.max_width = v.clamp(560, 1100) as i32;
        patch.insert("maxWidth".into(), json!(s.max_width));
    }
    if let Some(v) = args.get("uiLanguage").and_then(Value::as_str) {
        if matches!(v, "system" | "zh-CN" | "zh-TW" | "en" | "ja") {
            s.ui_language = v.to_string();
            patch.insert("uiLanguage".into(), json!(v));
        }
    }
    if let Some(v) = args.get("listDensity").and_then(Value::as_str) {
        if matches!(v, "compact" | "comfortable" | "spacious") {
            s.list_density = v.to_string();
            patch.insert("listDensity".into(), json!(v));
        }
    }
    if let Some(v) = args.get("bilingualDefaultMode").and_then(Value::as_str) {
        if matches!(v, "original" | "bilingual" | "zh") {
            s.bilingual_default_mode = v.to_string();
            patch.insert("bilingualDefaultMode".into(), json!(v));
        }
    }
    if let Some(v) = args.get("bilingualOrder").and_then(Value::as_str) {
        if matches!(v, "orig-first" | "zh-first") {
            s.bilingual_order = v.to_string();
            patch.insert("bilingualOrder".into(), json!(v));
        }
    }
    if let Some(v) = args.get("subtitleMode").and_then(Value::as_str) {
        if matches!(v, "off" | "orig" | "zh" | "bilingual") {
            s.subtitle_mode = v.to_string();
            patch.insert("subtitleMode".into(), json!(v));
        }
    }
    if let Some(v) = args.get("subtitleOrder").and_then(Value::as_str) {
        if matches!(v, "orig-first" | "zh-first") {
            s.subtitle_order = v.to_string();
            patch.insert("subtitleOrder".into(), json!(v));
        }
    }
    macro_rules! bool_setting {
        ($key:literal, $field:ident) => {
            if let Some(v) = args.get($key).and_then(Value::as_bool) {
                s.$field = v;
                patch.insert($key.into(), json!(v));
            }
        };
    }
    bool_setting!("showImages", show_images);
    bool_setting!("showThumbnails", show_thumbnails);
    bool_setting!("showSummary", show_summary);
    bool_setting!("autoBilingual", auto_bilingual);
    bool_setting!("autoTranslateTitles", auto_translate_titles);
    bool_setting!("autoTranslateSubtitles", auto_translate_subtitles);
    bool_setting!("showForYou", show_for_you);
    bool_setting!("showAssistant", show_assistant);
    bool_setting!("showWalk", show_walk);
    bool_setting!("showDiscover", show_discover);
    bool_setting!("showBookshelf", show_bookshelf);
    bool_setting!("showClips", show_clips);
    bool_setting!("showSaved", show_saved);
    bool_setting!("showHighlights", show_highlights);
    bool_setting!("showVocab", show_vocab);
    bool_setting!("showStats", show_stats);
    bool_setting!("showSocial", show_social);
    bool_setting!("showAllSubs", show_all_subs);

    state.rss_db.lock().save_sip_settings(&s)?;

    // 同次设置请求也可更改提醒时段。
    let activity = assistant_activity(&state.data_dir);
    let mut activity = activity.lock();
    let mut cfg = load_config(&state.data_dir);
    let mut cfg_changed = false;
    if let Some(v) = args.get("heartbeatEnabled").and_then(Value::as_bool) {
        cfg.heartbeat_enabled = v;
        cfg_changed = true;
    }
    if let Some(v) = args.get("quietHoursStart").and_then(Value::as_u64) {
        cfg.quiet_hours_start = (v as u8).min(23);
        cfg_changed = true;
    }
    if let Some(v) = args.get("quietHoursEnd").and_then(Value::as_u64) {
        cfg.quiet_hours_end = (v as u8).min(23);
        cfg_changed = true;
    }
    if let Some(v) = args.get("dailyProactiveCap").and_then(Value::as_u64) {
        cfg.daily_proactive_cap = (v as u8).clamp(1, 6);
        cfg_changed = true;
    }
    if cfg_changed {
        save_config(&state.data_dir, &cfg)?;
        activity.stop_heartbeat();
    }

    let patch_val = Value::Object(patch);
    Ok((
        json!({ "ok": true, "applied": patch_val, "heartbeatEnabled": cfg.heartbeat_enabled }),
        patch_val,
    ))
}

pub(super) fn annotate_tool_output_sip_links(val: &mut Value) {
    annotate_sip_links_recursive(val, 0);
}

fn annotate_sip_links_recursive(val: &mut Value, depth: usize) {
    if depth > 8 {
        return;
    }
    match val {
        Value::Array(items) => {
            for item in items {
                annotate_sip_links_recursive(item, depth + 1);
            }
        }
        Value::Object(map) => {
            for v in map.values_mut() {
                annotate_sip_links_recursive(v, depth + 1);
            }
            if map.contains_key("sipLink") {
                return;
            }
            let title = ["titleZh", "title", "name"]
                .iter()
                .find_map(|k| {
                    map.get(*k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or("")
                .to_string();
            let action_kind = map
                .get("actionKind")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let kind = map
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let is_external = map
                .get("isExternal")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let url = ["actionUrl", "feedUrl", "url", "inputUrl"]
                .iter()
                .find_map(|k| {
                    map.get(*k)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                })
                .map(str::to_string);

            let sip_link = if !is_external {
                if matches!(
                    kind.as_str(),
                    "article" | "media" | "episode" | "book" | "highlight"
                ) {
                    map.get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|id| sip_open_link(&kind, id))
                } else if map.contains_key("showId") && map.contains_key("id") {
                    map.get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|id| sip_open_link("media", id))
                } else {
                    None
                }
            } else {
                None
            }
            .or_else(|| {
                let u = url.as_deref()?;
                if action_kind == "preview_rss"
                    || matches!(kind.as_str(), "feed" | "rss")
                    || is_raw_feed_url(u)
                {
                    Some(sip_preview_link("rss", u, &title))
                } else if action_kind == "preview_media" || is_media_url(u) {
                    Some(sip_preview_link("media", u, &title))
                } else if is_social_profile_url(u) {
                    Some(sip_preview_link("social", u, &title))
                } else {
                    None
                }
            })
            .or_else(|| {
                if action_kind == "discover_book" && !title.is_empty() {
                    Some(format!("sip://preview/book?title={}", encode_query_value(&title)))
                } else {
                    None
                }
            });

            if let Some(link) = sip_link {
                map.insert("sipLink".to_string(), json!(link));
            }
        }
        _ => {}
    }
}

pub(super) fn execute_assistant_tool(
    state: &Arc<SipState>,
    tool: &str,
    args: &Value,
) -> ToolExecOutcome {
    match tool {
        "sip_get_settings" => {
            let s = state.rss_db.lock().get_sip_settings();
            let cfg = load_config(&state.data_dir);
            let dossier = build_reader_dossier(state);
            ToolExecOutcome {
                ok: true,
                summary: "已读取当前设置与账号状态".to_string(),
                output: json!({
                    "themeId": s.theme_id,
                    "colorMode": s.color_mode,
                    "fontFamily": s.font_family,
                    "fontSize": s.font_size,
                    "lineHeight": s.line_height,
                    "maxWidth": s.max_width,
                    "uiLanguage": s.ui_language,
                    "listDensity": s.list_density,
                    "bilingualDefaultMode": s.bilingual_default_mode,
                    "bilingualOrder": s.bilingual_order,
                    "subtitleMode": s.subtitle_mode,
                    "subtitleOrder": s.subtitle_order,
                    "showForYou": s.show_for_you,
                    "showAssistant": s.show_assistant,
                    "showWalk": s.show_walk,
                    "showDiscover": s.show_discover,
                    "showBookshelf": s.show_bookshelf,
                    "showClips": s.show_clips,
                    "showSaved": s.show_saved,
                    "showHighlights": s.show_highlights,
                    "showVocab": s.show_vocab,
                    "showStats": s.show_stats,
                    "showSocial": s.show_social,
                    "heartbeatEnabled": cfg.heartbeat_enabled,
                    "quietHoursStart": cfg.quiet_hours_start,
                    "quietHoursEnd": cfg.quiet_hours_end,
                    "dailyProactiveCap": cfg.daily_proactive_cap,
                    "dossier": dossier,
                }),
                settings_patch: None,
                refresh_subscriptions: false,
                refresh_books: false,
                refresh_highlights: false,
            }
        }
        "sip_update_settings" => match apply_sip_settings_patch(state, args) {
            Ok((out, patch)) => {
                let keys_count = patch.as_object().map(|m| m.len()).unwrap_or(0);
                ToolExecOutcome {
                    ok: true,
                    summary: format!("已更新 {keys_count} 项设置"),
                    output: out,
                    settings_patch: if keys_count > 0 { Some(patch) } else { None },
                    refresh_subscriptions: false,
                    refresh_books: false,
                    refresh_highlights: false,
                }
            }
            Err(e) => ToolExecOutcome {
                ok: false,
                summary: format!("修改设置失败：{e}"),
                output: json!({ "error": e.to_string() }),
                settings_patch: None,
                refresh_subscriptions: false,
                refresh_books: false,
                refresh_highlights: false,
            },
        },
        "sip_update_user_profile" => {
            let p = user_md_path(&state.data_dir);
            let existing = fs::read_to_string(&p).unwrap_or_default();
            let (mut head, _) = split_user_md(&existing);
            if let Some(append) = args
                .get("append")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                head = append_markdown_section(&head, "补充档案", append);
            }
            let dossier = build_reader_dossier(state);
            let merged = merge_user_md(&head, &dossier);
            match atomic_write(&p, &merged) {
                Ok(_) => ToolExecOutcome {
                    ok: true,
                    summary: "已更新读者档案 USER.md".to_string(),
                    output: json!({ "ok": true, "userProfileMarkdown": truncate_chars(&merged, 1200) }),
                    settings_patch: None,
                    refresh_subscriptions: false,
                    refresh_books: false,
                    refresh_highlights: false,
                },
                Err(e) => ToolExecOutcome {
                    ok: false,
                    summary: format!("更新档案失败：{e}"),
                    output: json!({ "error": e.to_string() }),
                    settings_patch: None,
                    refresh_subscriptions: false,
                    refresh_books: false,
                    refresh_highlights: false,
                },
            }
        }
        other => match crate::capabilities::execute_capability(state, other, args, true) {
            Ok(val) => {
                let refresh_subscriptions = matches!(
                    other,
                    "sip_subscribe"
                        | "sip_unsubscribe"
                        | "sip_manage_subscription"
                        | "sip_add_rss_subscription"
                        | "sip_refresh_feeds"
                );
                let refresh_books = matches!(other, "sip_download_book" | "sip_export_epub");
                let refresh_highlights = matches!(
                    other,
                    "sip_add_highlight"
                        | "sip_manage_highlight"
                        | "sip_save_url"
                        | "sip_clip_social"
                );
                ToolExecOutcome {
                    ok: true,
                    summary: summarize_capability_output(other, &val),
                    output: val,
                    settings_patch: None,
                    refresh_subscriptions,
                    refresh_books,
                    refresh_highlights,
                }
            }
            Err(e) => ToolExecOutcome {
                ok: false,
                summary: truncate_chars(&e.to_string(), 80),
                output: json!({ "error": e.to_string() }),
                settings_patch: None,
                refresh_subscriptions: false,
                refresh_books: false,
                refresh_highlights: false,
            },
        },
    }
}
