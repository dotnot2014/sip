/**
 * [INPUT]: depends on zip, dom_query, serde_json, chrono, dirs, rss_db::{PersonalFeed, RssArticle, HighlightItem, SyncedArticleMeta}, kindle_sync, web_archive, state::SipState
 * [OUTPUT]: exports ImportFormat, detect_import_format, preview_import_file, import_library_file, and export_full_library_zip
 * [POS]: Universal read-it-later migration engine (16 formats auto-detected, incl. Pocket/Instapaper/Readwise/Omnivore/Matter/Raindrop/GoodLinks/Wallabag/Texthyper/Bookmarks/Kindle/URLs) and sovereign full-library ZIP exporter
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::kindle_sync::import_clippings_text_with_articles;
use crate::rss_db::{HighlightItem, PersonalFeed, RssArticle, SyncedArticleMeta};
use crate::state::SipState;
use crate::web_archive::archive_file_path;
use anyhow::{anyhow, Result};
use dom_query::Document;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const IMPORT_FEED_ID: &str = "personal:imported-library";
const IMPORT_FEED_TITLE: &str = "导入的稍后阅读";
const IMPORT_FEED_GROUP: &str = "稍后阅读";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImportFormat {
    PocketCsv,
    PocketHtml,
    InstapaperCsv,
    ReadwiseCsv,
    ReadwiseReaderCsv,
    OmnivoreJson,
    MatterCsv,
    MatterJson,
    RaindropCsv,
    GoodLinksJson,
    WallabagJson,
    TexthyperJson,
    BrowserBookmarksHtml,
    KindleClippings,
    KindleNotebookHtml,
    PlainUrlList,
}

impl ImportFormat {
    pub fn id(self) -> &'static str {
        match self {
            Self::PocketCsv => "pocket_csv",
            Self::PocketHtml => "pocket_html",
            Self::InstapaperCsv => "instapaper_csv",
            Self::ReadwiseCsv => "readwise_csv",
            Self::ReadwiseReaderCsv => "readwise_reader_csv",
            Self::OmnivoreJson => "omnivore_json",
            Self::MatterCsv => "matter_csv",
            Self::MatterJson => "matter_json",
            Self::RaindropCsv => "raindrop_csv",
            Self::GoodLinksJson => "goodlinks_json",
            Self::WallabagJson => "wallabag_json",
            Self::TexthyperJson => "texthyper_json",
            Self::BrowserBookmarksHtml => "browser_bookmarks_html",
            Self::KindleClippings => "kindle_clippings",
            Self::KindleNotebookHtml => "kindle_notebook_html",
            Self::PlainUrlList => "plain_url_list",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::PocketCsv => "Pocket CSV",
            Self::PocketHtml => "Pocket 导出 HTML",
            Self::InstapaperCsv => "Instapaper CSV",
            Self::ReadwiseCsv => "Readwise 划线 CSV",
            Self::ReadwiseReaderCsv => "Readwise Reader CSV",
            Self::OmnivoreJson => "Omnivore JSON",
            Self::MatterCsv => "Matter CSV",
            Self::MatterJson => "Matter JSON",
            Self::RaindropCsv => "Raindrop.io CSV",
            Self::GoodLinksJson => "GoodLinks JSON",
            Self::WallabagJson => "Wallabag JSON",
            Self::TexthyperJson => "Texthyper JSON",
            Self::BrowserBookmarksHtml => "浏览器书签 HTML",
            Self::KindleClippings => "Kindle My Clippings.txt",
            Self::KindleNotebookHtml => "Kindle 笔记 HTML",
            Self::PlainUrlList => "纯链接列表",
        }
    }
}

#[derive(Clone, Debug, Default)]
struct ParsedHighlight {
    quote: String,
    note: String,
    color: String,
    tags: Vec<String>,
    created_ts: i64,
}

#[derive(Clone, Debug, Default)]
struct ParsedEntry {
    url: String,
    title: String,
    author: String,
    summary: String,
    content_html: String,
    tags: Vec<String>,
    is_read: bool,
    is_bookmarked: bool,
    created_ts: i64,
    highlights: Vec<ParsedHighlight>,
}

/// Pure-Rust RFC-4180 CSV parser handling quoted fields, escaped quotes `""`, and embedded newlines.
pub fn parse_csv(input: &str) -> Vec<Vec<String>> {
    let text = input.trim_start_matches('\u{feff}');
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut chars = text.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
        } else {
            match ch {
                '"' if field.is_empty() => in_quotes = true,
                ',' => {
                    row.push(std::mem::take(&mut field));
                }
                '\r' => {
                    if chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    row.push(std::mem::take(&mut field));
                    if row.iter().any(|c| !c.trim().is_empty()) {
                        rows.push(std::mem::take(&mut row));
                    } else {
                        row.clear();
                    }
                }
                '\n' => {
                    row.push(std::mem::take(&mut field));
                    if row.iter().any(|c| !c.trim().is_empty()) {
                        rows.push(std::mem::take(&mut row));
                    } else {
                        row.clear();
                    }
                }
                _ => field.push(ch),
            }
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        if row.iter().any(|c| !c.trim().is_empty()) {
            rows.push(row);
        }
    }
    rows
}

fn csv_escape(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn normalize_url_key(url: &str) -> String {
    let t = url.trim();
    if t.is_empty() {
        return String::new();
    }
    t.trim_end_matches('/').to_ascii_lowercase()
}

fn normalize_color(raw: &str) -> &'static str {
    let low = raw.trim().to_ascii_lowercase();
    if low.contains("red") || low.contains("pink") || low.contains("rose") || low.contains("红") || low.contains("粉") {
        "rose"
    } else if low.contains("blue") || low.contains("sky") || low.contains("蓝") {
        "sky"
    } else if low.contains("green") || low.contains("emerald") || low.contains("绿") {
        "emerald"
    } else if low.contains("purple") || low.contains("violet") || low.contains("紫") {
        "violet"
    } else {
        "amber"
    }
}

fn parse_tags_cell(raw: &str) -> Vec<String> {
    raw.split([',', '|', ';'])
        .map(|s| s.trim().trim_start_matches('#').to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn parse_ts_ms(raw: &str, fallback_ms: i64) -> i64 {
    let t = raw.trim();
    if t.is_empty() {
        return fallback_ms;
    }
    if let Ok(n) = t.parse::<i64>() {
        return if n > 10_000_000_000 { n } else { n * 1000 };
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(t) {
        return dt.timestamp_millis();
    }
    if let Ok(nd) = chrono::NaiveDateTime::parse_from_str(t, "%Y-%m-%d %H:%M:%S") {
        return nd.and_utc().timestamp_millis();
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(t, "%Y-%m-%d") {
        return d.and_hms_opt(0, 0, 0).map(|dt| dt.and_utc().timestamp_millis()).unwrap_or(fallback_ms);
    }
    fallback_ms
}

fn split_csv_with_header(raw: &str) -> Option<(HashMap<String, usize>, Vec<Vec<String>>)> {
    let mut rows = parse_csv(raw);
    if rows.is_empty() {
        return None;
    }
    let header_row = rows.remove(0);
    let mut map = HashMap::new();
    for (i, col) in header_row.into_iter().enumerate() {
        map.insert(col.trim().to_ascii_lowercase(), i);
    }
    Some((map, rows))
}

fn cell<'a>(row: &'a [String], header: &HashMap<String, usize>, keys: &[&str]) -> &'a str {
    for k in keys {
        if let Some(&idx) = header.get(&k.to_ascii_lowercase()) {
            if let Some(v) = row.get(idx) {
                return v.trim();
            }
        }
    }
    ""
}

pub fn detect_import_format(file_name: &str, content: &str) -> Option<ImportFormat> {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let trimmed = content.trim_start_matches('\u{feff}').trim_start();
    if trimmed.is_empty() {
        return None;
    }

    // Kindle My Clippings.txt
    if trimmed.contains("==========") && (trimmed.contains("Your Highlight") || trimmed.contains("的标注") || trimmed.contains("您的标注") || trimmed.contains("Your Note")) {
        return Some(ImportFormat::KindleClippings);
    }

    // HTML formats
    let head_low: String = trimmed.chars().take(1200).collect::<String>().to_ascii_lowercase();
    if ext == "html" || ext == "htm" || head_low.starts_with("<!doctype") || head_low.starts_with("<html") || head_low.contains("netscape-bookmark-file") {
        if trimmed.contains("noteHeading") && trimmed.contains("noteText") {
            return Some(ImportFormat::KindleNotebookHtml);
        }
        if head_low.contains("pocket") && (trimmed.contains("time_added") || head_low.contains("ril_export")) {
            return Some(ImportFormat::PocketHtml);
        }
        if head_low.contains("netscape-bookmark-file") || head_low.contains("<dt><a href=") {
            return Some(ImportFormat::BrowserBookmarksHtml);
        }
        return Some(ImportFormat::BrowserBookmarksHtml);
    }

    // JSON formats
    if ext == "json" || trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if let Some(obj) = val.as_object() {
                if obj.contains_key("articles") && obj.contains_key("exported_at") {
                    return Some(ImportFormat::TexthyperJson);
                }
                if obj.contains_key("articles") && obj.contains_key("folders") {
                    return Some(ImportFormat::TexthyperJson);
                }
                if obj.contains_key("feed") || obj.contains_key("queue") {
                    return Some(ImportFormat::MatterJson);
                }
            }
            if let Some(arr) = val.as_array() {
                if let Some(first) = arr.first().and_then(Value::as_object) {
                    if first.contains_key("is_archived") && first.contains_key("given_url") {
                        return Some(ImportFormat::WallabagJson);
                    }
                    if first.contains_key("slug") && first.contains_key("savedAt") {
                        return Some(ImportFormat::OmnivoreJson);
                    }
                    if first.contains_key("addedAt") && first.contains_key("readAt") && first.contains_key("url") {
                        return Some(ImportFormat::GoodLinksJson);
                    }
                    if first.contains_key("content_html") && first.contains_key("highlights") {
                        return Some(ImportFormat::TexthyperJson);
                    }
                    if first.contains_key("highlights") && first.contains_key("url") {
                        return Some(ImportFormat::OmnivoreJson);
                    }
                    if first.contains_key("url") {
                        return Some(ImportFormat::GoodLinksJson);
                    }
                }
            }
        }
    }

    // CSV formats
    let first_line = trimmed.lines().next().unwrap_or("").to_ascii_lowercase();
    if ext == "csv" || first_line.contains(',') {
        let cols: Vec<String> = parse_csv(&first_line)
            .into_iter()
            .next()
            .unwrap_or_default()
            .into_iter()
            .map(|c| c.trim().to_ascii_lowercase())
            .collect();
        let has = |k: &str| cols.iter().any(|c| c == k);

        if has("highlight") && (has("book title") || has("title")) {
            return Some(ImportFormat::ReadwiseCsv);
        }
        if has("location") && has("category") && has("saved date") {
            return Some(ImportFormat::ReadwiseReaderCsv);
        }
        if has("time_added") && (has("status") || has("tags")) {
            return Some(ImportFormat::PocketCsv);
        }
        if has("selection") && has("folder") && has("url") {
            return Some(ImportFormat::InstapaperCsv);
        }
        if has("folder") && has("excerpt") && has("created") && has("url") {
            return Some(ImportFormat::RaindropCsv);
        }
        if has("publisher") && (has("feed") || has("note")) && has("url") {
            return Some(ImportFormat::MatterCsv);
        }
        if has("url") && has("title") {
            return Some(ImportFormat::PocketCsv);
        }
    }

    // Plain URL list
    let url_lines = trimmed
        .lines()
        .filter(|l| {
            let t = l.trim();
            t.starts_with("http://") || t.starts_with("https://")
        })
        .count();
    if url_lines >= 1 {
        return Some(ImportFormat::PlainUrlList);
    }

    None
}

fn parse_entries_for_format(format: ImportFormat, raw: &str) -> Result<Vec<ParsedEntry>> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut entries = Vec::new();

    match format {
        ImportFormat::KindleClippings | ImportFormat::KindleNotebookHtml => {
            // Handled via kindle_sync delegate
            return Ok(entries);
        }
        ImportFormat::PocketCsv => {
            if let Some((hdr, rows)) = split_csv_with_header(raw) {
                for r in rows {
                    let url = cell(&r, &hdr, &["url", "given_url"]).to_string();
                    if !url.starts_with("http") { continue; }
                    let title = cell(&r, &hdr, &["title"]).to_string();
                    let status = cell(&r, &hdr, &["status"]).to_ascii_lowercase();
                    let ts = parse_ts_ms(cell(&r, &hdr, &["time_added", "created"]), now_ms);
                    let tags = parse_tags_cell(cell(&r, &hdr, &["tags"]));
                    entries.push(ParsedEntry {
                        url: url.clone(),
                        title: if title.is_empty() { url } else { title },
                        tags,
                        is_read: status == "archive" || status == "archived" || status == "read",
                        created_ts: ts,
                        ..Default::default()
                    });
                }
            }
        }
        ImportFormat::InstapaperCsv => {
            if let Some((hdr, rows)) = split_csv_with_header(raw) {
                for r in rows {
                    let url = cell(&r, &hdr, &["url"]).to_string();
                    if !url.starts_with("http") { continue; }
                    let title = cell(&r, &hdr, &["title"]).to_string();
                    let folder = cell(&r, &hdr, &["folder"]).to_ascii_lowercase();
                    let sel = cell(&r, &hdr, &["selection"]).to_string();
                    let ts = parse_ts_ms(cell(&r, &hdr, &["timestamp"]), now_ms);
                    let mut tags = Vec::new();
                    if !folder.is_empty() && folder != "unread" && folder != "archive" {
                        tags.push(folder.clone());
                    }
                    let highlights = if !sel.is_empty() {
                        vec![ParsedHighlight { quote: sel, color: "amber".to_string(), created_ts: ts, ..Default::default() }]
                    } else {
                        Vec::new()
                    };
                    entries.push(ParsedEntry {
                        url: url.clone(),
                        title: if title.is_empty() { url } else { title },
                        tags,
                        is_read: folder == "archive",
                        is_bookmarked: folder == "starred",
                        created_ts: ts,
                        highlights,
                        ..Default::default()
                    });
                }
            }
        }
        ImportFormat::ReadwiseCsv => {
            if let Some((hdr, rows)) = split_csv_with_header(raw) {
                let mut by_key: HashMap<String, usize> = HashMap::new();
                for r in rows {
                    let quote = cell(&r, &hdr, &["highlight"]).to_string();
                    if quote.is_empty() { continue; }
                    let book_title = cell(&r, &hdr, &["book title", "title"]).to_string();
                    let author = cell(&r, &hdr, &["book author", "author"]).to_string();
                    let url = cell(&r, &hdr, &["url"]).to_string();
                    let note = cell(&r, &hdr, &["note"]).to_string();
                    let color = normalize_color(cell(&r, &hdr, &["color"])).to_string();
                    let tags = parse_tags_cell(cell(&r, &hdr, &["tags"]));
                    let ts = parse_ts_ms(cell(&r, &hdr, &["highlighted at", "created"]), now_ms);
                    let key = if !url.is_empty() { normalize_url_key(&url) } else { book_title.to_lowercase() };
                    let idx = *by_key.entry(key).or_insert_with(|| {
                        let i = entries.len();
                        entries.push(ParsedEntry {
                            url: if url.starts_with("http") { url.clone() } else { format!("sip://readwise/{}", crate::rss_api::sha256_short(&book_title)) },
                            title: if book_title.is_empty() { "Readwise 导入".to_string() } else { book_title.clone() },
                            author: author.clone(),
                            tags: tags.clone(),
                            created_ts: ts,
                            ..Default::default()
                        });
                        i
                    });
                    entries[idx].highlights.push(ParsedHighlight { quote, note, color, tags, created_ts: ts });
                }
            }
        }
        ImportFormat::ReadwiseReaderCsv => {
            if let Some((hdr, rows)) = split_csv_with_header(raw) {
                for r in rows {
                    let url = cell(&r, &hdr, &["url", "document url"]).to_string();
                    if !url.starts_with("http") { continue; }
                    let title = cell(&r, &hdr, &["title"]).to_string();
                    let author = cell(&r, &hdr, &["author"]).to_string();
                    let summary = cell(&r, &hdr, &["summary", "note"]).to_string();
                    let loc = cell(&r, &hdr, &["location"]).to_ascii_lowercase();
                    let tags = parse_tags_cell(cell(&r, &hdr, &["tags", "document tags"]));
                    let ts = parse_ts_ms(cell(&r, &hdr, &["saved date", "created"]), now_ms);
                    entries.push(ParsedEntry {
                        url: url.clone(),
                        title: if title.is_empty() { url } else { title },
                        author,
                        summary,
                        tags,
                        is_read: loc == "archive",
                        created_ts: ts,
                        ..Default::default()
                    });
                }
            }
        }
        ImportFormat::RaindropCsv => {
            if let Some((hdr, rows)) = split_csv_with_header(raw) {
                for r in rows {
                    let url = cell(&r, &hdr, &["url"]).to_string();
                    if !url.starts_with("http") { continue; }
                    let title = cell(&r, &hdr, &["title"]).to_string();
                    let summary = cell(&r, &hdr, &["excerpt", "note"]).to_string();
                    let folder = cell(&r, &hdr, &["folder"]).to_string();
                    let mut tags = parse_tags_cell(cell(&r, &hdr, &["tags"]));
                    if !folder.is_empty() && !tags.contains(&folder) {
                        tags.push(folder);
                    }
                    let ts = parse_ts_ms(cell(&r, &hdr, &["created"]), now_ms);
                    entries.push(ParsedEntry {
                        url: url.clone(),
                        title: if title.is_empty() { url } else { title },
                        summary,
                        tags,
                        created_ts: ts,
                        ..Default::default()
                    });
                }
            }
        }
        ImportFormat::MatterCsv => {
            if let Some((hdr, rows)) = split_csv_with_header(raw) {
                for r in rows {
                    let url = cell(&r, &hdr, &["url"]).to_string();
                    if !url.starts_with("http") { continue; }
                    let title = cell(&r, &hdr, &["title"]).to_string();
                    let author = cell(&r, &hdr, &["author", "publisher"]).to_string();
                    let note = cell(&r, &hdr, &["note", "text"]).to_string();
                    let tags = parse_tags_cell(cell(&r, &hdr, &["tags"]));
                    let ts = parse_ts_ms(cell(&r, &hdr, &["created_at", "date"]), now_ms);
                    let highlights = if !note.is_empty() {
                        vec![ParsedHighlight { quote: note, color: "amber".to_string(), created_ts: ts, ..Default::default() }]
                    } else {
                        Vec::new()
                    };
                    entries.push(ParsedEntry {
                        url: url.clone(),
                        title: if title.is_empty() { url } else { title },
                        author,
                        tags,
                        created_ts: ts,
                        highlights,
                        ..Default::default()
                    });
                }
            }
        }
        ImportFormat::OmnivoreJson | ImportFormat::GoodLinksJson | ImportFormat::WallabagJson | ImportFormat::TexthyperJson | ImportFormat::MatterJson => {
            let val: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}'))?;
            let list: Vec<&Value> = if let Some(arr) = val.as_array() {
                arr.iter().collect()
            } else if let Some(arr) = val.get("articles").and_then(Value::as_array) {
                arr.iter().collect()
            } else if let Some(arr) = val.get("queue").and_then(Value::as_array) {
                arr.iter().collect()
            } else {
                Vec::new()
            };
            for item in list {
                let url = item
                    .get("url")
                    .or_else(|| item.get("given_url"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !url.starts_with("http") { continue; }
                let title = item
                    .get("title")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&url)
                    .trim()
                    .to_string();
                let author = item
                    .get("author")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let summary = item
                    .get("description")
                    .or_else(|| item.get("excerpt"))
                    .or_else(|| item.get("summary"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let content_html = item
                    .get("content_html")
                    .or_else(|| item.get("content"))
                    .or_else(|| item.get("contentHtml"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let mut tags = Vec::new();
                for tk in ["tags", "labels"] {
                    if let Some(arr) = item.get(tk).and_then(Value::as_array) {
                        for t in arr {
                            if let Some(s) = t.as_str() {
                                let clean = s.trim().trim_start_matches('#');
                                if !clean.is_empty() && !tags.contains(&clean.to_string()) {
                                    tags.push(clean.to_string());
                                }
                            } else if let Some(name) = t.get("name").and_then(Value::as_str) {
                                let clean = name.trim();
                                if !clean.is_empty() && !tags.contains(&clean.to_string()) {
                                    tags.push(clean.to_string());
                                }
                            }
                        }
                    }
                }
                let is_read = item.get("is_archived").and_then(Value::as_bool).unwrap_or(false)
                    || item.get("isArchived").and_then(Value::as_bool).unwrap_or(false)
                    || item.get("archived_at").map(|v| !v.is_null()).unwrap_or(false)
                    || item.get("readAt").map(|v| !v.is_null() && v.as_i64().unwrap_or(0) > 0).unwrap_or(false)
                    || item.get("state").and_then(Value::as_str) == Some("ARCHIVED");
                let is_bookmarked = item.get("is_starred").and_then(Value::as_bool).unwrap_or(false)
                    || item.get("liked").and_then(Value::as_bool).unwrap_or(false)
                    || item.get("starred").and_then(Value::as_bool).unwrap_or(false);
                let ts_str = item
                    .get("saved_at")
                    .or_else(|| item.get("savedAt"))
                    .or_else(|| item.get("created_at"))
                    .or_else(|| item.get("addedAt"))
                    .map(|v| match v {
                        Value::String(s) => s.clone(),
                        Value::Number(n) => n.to_string(),
                        _ => String::new(),
                    })
                    .unwrap_or_default();
                let ts = parse_ts_ms(&ts_str, now_ms);

                let mut highlights = Vec::new();
                for hk in ["highlights", "annotations"] {
                    if let Some(harr) = item.get(hk).and_then(Value::as_array) {
                        for h in harr {
                            let q = h
                                .get("quote")
                                .and_then(|v| v.as_str().or_else(|| v.get("exact").and_then(Value::as_str)))
                                .or_else(|| h.get("quoteOrig").and_then(Value::as_str))
                                .or_else(|| h.get("text").and_then(Value::as_str))
                                .unwrap_or("")
                                .trim()
                                .to_string();
                            if q.is_empty() { continue; }
                            let note = h
                                .get("comment")
                                .or_else(|| h.get("annotation"))
                                .or_else(|| h.get("note"))
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim()
                                .to_string();
                            let color = h
                                .get("color")
                                .and_then(Value::as_str)
                                .map(normalize_color)
                                .unwrap_or("amber")
                                .to_string();
                            highlights.push(ParsedHighlight { quote: q, note, color, tags: Vec::new(), created_ts: ts });
                        }
                    }
                }

                entries.push(ParsedEntry {
                    url,
                    title,
                    author,
                    summary,
                    content_html,
                    tags,
                    is_read,
                    is_bookmarked,
                    created_ts: ts,
                    highlights,
                });
            }
        }
        ImportFormat::PocketHtml | ImportFormat::BrowserBookmarksHtml => {
            let doc = Document::from(raw);
            for a in doc.select("a[href]").iter() {
                let url = a.attr("href").map(|v| v.trim().to_string()).unwrap_or_default();
                if !url.starts_with("http://") && !url.starts_with("https://") {
                    continue;
                }
                let title = a.text().trim().to_string();
                let tags_raw = a.attr("tags").map(|v| v.to_string()).unwrap_or_default();
                let add_date = a.attr("add_date").map(|v| v.to_string()).unwrap_or_default();
                entries.push(ParsedEntry {
                    url: url.clone(),
                    title: if title.is_empty() { url } else { title },
                    tags: parse_tags_cell(&tags_raw),
                    created_ts: parse_ts_ms(&add_date, now_ms),
                    ..Default::default()
                });
            }
        }
        ImportFormat::PlainUrlList => {
            for line in raw.lines() {
                let url = line.trim();
                if url.starts_with("http://") || url.starts_with("https://") {
                    entries.push(ParsedEntry {
                        url: url.to_string(),
                        title: url.to_string(),
                        created_ts: now_ms,
                        ..Default::default()
                    });
                }
            }
        }
    }

    Ok(entries)
}

fn load_import_payload(path: &Path) -> Result<(String, String, Option<(String, String)>)> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "zip" {
        let bytes = std::fs::read(path)?;
        let mut archive = ZipArchive::new(Cursor::new(bytes))?;
        // Prefer structured articles.json / highlights csv / html inside zip
        let candidates = ["articles.json", "articles.csv", "highlights-readwise.csv", "bookmarks.html"];
        for pref in candidates {
            if let Ok(mut f) = archive.by_name(pref) {
                let mut text = String::new();
                f.read_to_string(&mut text)?;
                return Ok((pref.to_string(), text, None));
            }
        }
        for i in 0..archive.len() {
            let mut f = archive.by_index(i)?;
            let name = f.name().to_string();
            let low = name.to_ascii_lowercase();
            if name.starts_with("__MACOSX") || name.ends_with('/') {
                continue;
            }
            if low.ends_with(".json") || low.ends_with(".csv") || low.ends_with(".html") || low.ends_with(".htm") || low.ends_with(".txt") {
                let mut text = String::new();
                if f.read_to_string(&mut text).is_ok() && !text.trim().is_empty() {
                    return Ok((name, text, None));
                }
            }
        }
        return Err(anyhow!("ZIP 压缩包中未找到可识别的 JSON / CSV / HTML / TXT 文件"));
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("import.txt")
        .to_string();
    let content = std::fs::read_to_string(path)
        .map_err(|e| anyhow!("无法读取文件：{e}"))?;
    Ok((name, content, None))
}

/// Resolves either a filesystem `path` OR `{ fileName, base64 }` payload into a preview result.
pub fn preview_import_payload(payload: &Value) -> Result<Value> {
    if let Some(p) = payload.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        return preview_import_file(p);
    }
    let file_name = payload.get("fileName").and_then(Value::as_str).unwrap_or("import.txt");
    let b64 = payload
        .get("base64")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("请提供文件路径 path 或文件数据 base64"))?;
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    let bytes = B64.decode(b64.trim()).map_err(|e| anyhow!("文件解码失败：{e}"))?;
    let tmp = tempfile::tempdir()?;
    let dest = tmp.path().join(Path::new(file_name).file_name().unwrap_or_default());
    std::fs::write(&dest, bytes)?;
    preview_import_file(&dest.to_string_lossy())
}

/// Resolves either a filesystem `path` OR `{ fileName, base64 }` payload and runs import.
pub fn import_library_payload(state: &SipState, payload: &Value) -> Result<Value> {
    if let Some(p) = payload.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        return import_library_file(state, p);
    }
    let file_name = payload.get("fileName").and_then(Value::as_str).unwrap_or("import.txt");
    let b64 = payload
        .get("base64")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("请提供文件路径 path 或文件数据 base64"))?;
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
    let bytes = B64.decode(b64.trim()).map_err(|e| anyhow!("文件解码失败：{e}"))?;
    let tmp = tempfile::tempdir()?;
    let dest = tmp.path().join(Path::new(file_name).file_name().unwrap_or_default());
    std::fs::write(&dest, bytes)?;
    import_library_file(state, &dest.to_string_lossy())
}

/// Previews the detected import format and estimated entry/highlight counts without mutating the database.
pub fn preview_import_file(path_str: &str) -> Result<Value> {
    let path = Path::new(path_str.trim());
    if !path.is_file() {
        return Err(anyhow!("文件不存在：{}", path.display()));
    }
    let (name, content, _) = load_import_payload(path)?;
    let Some(format) = detect_import_format(&name, &content) else {
        return Err(anyhow!("未能识别该文件格式；支持 Pocket / Instapaper / Readwise / Omnivore / Matter / Raindrop / GoodLinks / Wallabag / Texthyper / 浏览器书签 / Kindle 剪贴与笔记 HTML / 纯链接列表"));
    };

    if matches!(format, ImportFormat::KindleClippings | ImportFormat::KindleNotebookHtml) {
        let clips = crate::kindle_sync::parse_kindle_any(&name, &content);
        let samples: Vec<String> = clips.iter().take(4).map(|c| c.title.clone()).collect();
        let hl_count = clips.iter().filter(|c| !c.is_note).count();
        return Ok(json!({
            "ok": true,
            "fileName": name,
            "format": format.id(),
            "formatLabel": format.label(),
            "estimatedArticles": 0,
            "estimatedHighlights": hl_count,
            "sampleTitles": samples,
        }));
    }

    let entries = parse_entries_for_format(format, &content)?;
    let hl_count: usize = entries.iter().map(|e| e.highlights.len()).sum();
    let samples: Vec<String> = entries.iter().take(4).map(|e| e.title.clone()).collect();
    Ok(json!({
        "ok": true,
        "fileName": name,
        "format": format.id(),
        "formatLabel": format.label(),
        "estimatedArticles": entries.len(),
        "estimatedHighlights": hl_count,
        "sampleTitles": samples,
    }))
}

/// Imports a read-it-later or highlights export file into Sip's local SQLite library.
pub fn import_library_file(state: &SipState, path_str: &str) -> Result<Value> {
    let path = Path::new(path_str.trim());
    if !path.is_file() {
        return Err(anyhow!("文件不存在：{}", path.display()));
    }
    let (name, content, _) = load_import_payload(path)?;
    let Some(format) = detect_import_format(&name, &content) else {
        return Err(anyhow!("未能识别该文件格式，请确认文件为常见稍后阅读工具导出的 CSV / JSON / HTML / TXT / ZIP"));
    };

    // Delegate Kindle Clippings & Notebook HTML to kindle_sync (includes book + article backflow)
    if matches!(format, ImportFormat::KindleClippings | ImportFormat::KindleNotebookHtml) {
        let books = state.book_db.lock().list_books()?;
        let mut existing_keys = HashSet::new();
        {
            let db = state.rss_db.lock();
            for kind in ["book", "article", "obsidian"] {
                if let Ok(hls) = db.list_highlights(Some(kind), None) {
                    for h in hls {
                        let k: String = h.quote_orig.chars().filter(|c| c.is_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(c)).flat_map(|c| c.to_lowercase()).collect();
                        existing_keys.insert((h.source_id, k));
                    }
                }
            }
        }
        let mut hl_added = 0usize;
        let mut hl_skipped = 0usize;
        let mut matched_books = Vec::new();
        let mut matched_articles = Vec::new();
        import_clippings_text_with_articles(
            state,
            &name,
            &content,
            &books,
            &mut existing_keys,
            &mut hl_added,
            &mut hl_skipped,
            &mut matched_books,
            &mut matched_articles,
        )?;
        return Ok(json!({
            "ok": true,
            "format": format.id(),
            "formatLabel": format.label(),
            "articlesAdded": 0,
            "articlesSkipped": 0,
            "highlightsAdded": hl_added,
            "highlightsSkipped": hl_skipped,
            "matchedBooks": matched_books,
            "matchedArticles": matched_articles,
        }));
    }

    let entries = parse_entries_for_format(format, &content)?;
    if entries.is_empty() {
        return Err(anyhow!("未在文件中解析到有效条目"));
    }

    // Ensure container personal feed exists
    let now_ms = chrono::Utc::now().timestamp_millis();
    {
        let db = state.rss_db.lock();
        if db.get_personal_feed(IMPORT_FEED_ID)?.is_none() {
            let feed = PersonalFeed {
                id: IMPORT_FEED_ID.to_string(),
                title: IMPORT_FEED_TITLE.to_string(),
                url: "sip://imported-library".to_string(),
                group_name: IMPORT_FEED_GROUP.to_string(),
                site_url: None,
                updated_at: now_ms,
                created_at: now_ms,
                ..Default::default()
            };
            db.upsert_personal_feed(&feed)?;
        }
    }

    // Build URL -> article_id dedupe index
    let mut url_to_id: HashMap<String, String> = HashMap::new();
    let mut existing_hls: HashSet<(String, String)> = HashSet::new();
    {
        let db = state.rss_db.lock();
        if let Ok(arts) = db.list_articles(None, None, None, None, false, false, None, 10_000) {
            for a in arts {
                let k = normalize_url_key(&a.link);
                if !k.is_empty() {
                    url_to_id.insert(k, a.id);
                }
            }
        }
        if let Ok(hls) = db.list_highlights(None, None) {
            for h in hls {
                existing_hls.insert((h.source_id, h.quote_orig.trim().to_lowercase()));
            }
        }
    }

    let mut articles_added = 0usize;
    let mut articles_skipped = 0usize;
    let mut highlights_added = 0usize;
    let mut highlights_skipped = 0usize;
    let mut to_insert: Vec<RssArticle> = Vec::new();
    let mut post_meta: Vec<(String, bool, bool, Vec<String>, i64)> = Vec::new();
    let mut new_hls: Vec<HighlightItem> = Vec::new();

    for (idx, entry) in entries.into_iter().enumerate() {
        let ukey = normalize_url_key(&entry.url);
        let art_id = if let Some(existing_id) = url_to_id.get(&ukey) {
            articles_skipped += 1;
            existing_id.clone()
        } else {
            let id = format!("imp:{}:{}", format.id(), crate::rss_api::sha256_short(&ukey));
            url_to_id.insert(ukey, id.clone());
            let pub_str = chrono::DateTime::from_timestamp_millis(entry.created_ts)
                .map(|dt| dt.to_rfc3339());
            let content_opt = if entry.content_html.is_empty() {
                None
            } else {
                Some(entry.content_html.clone())
            };
            to_insert.push(RssArticle {
                id: id.clone(),
                source_id: IMPORT_FEED_ID.to_string(),
                source_name: if entry.author.is_empty() {
                    format.label().to_string()
                } else {
                    entry.author.clone()
                },
                origin: "personal".to_string(),
                title: entry.title.clone(),
                title_zh: None,
                summary: entry.summary.clone(),
                link: entry.url.clone(),
                image: None,
                audio_url: None,
                video_url: None,
                published: pub_str,
                published_ts: entry.created_ts,
                content_html: content_opt,
                rewrite_title: None,
                rewrite_body: None,
                translation_md: None,
                is_read: entry.is_read,
                is_bookmarked: entry.is_bookmarked,
                has_rewrite: false,
                has_translation: false,
                local_path: None,
                labels: entry.tags.clone(),
                doc_note: None,
                triage_status: if entry.is_read { "archive".to_string() } else { String::new() },
                reading_minutes: 0,
                highlight_count: 0,
                social_meta_json: None,
            });
            post_meta.push((id.clone(), entry.is_read, entry.is_bookmarked, entry.tags.clone(), entry.created_ts));
            articles_added += 1;
            id
        };

        for (h_idx, h) in entry.highlights.into_iter().enumerate() {
            let qkey = (art_id.clone(), h.quote.trim().to_lowercase());
            if !existing_hls.insert(qkey) {
                highlights_skipped += 1;
                continue;
            }
            let anchor_json = json!({
                "quote": { "exact": h.quote },
                "origin": format.id(),
            })
            .to_string();
            new_hls.push(HighlightItem {
                id: format!("hl:imp:{}:{}:{}", now_ms, idx, h_idx),
                source_kind: "article".to_string(),
                source_id: art_id.clone(),
                source_title: entry.title.clone(),
                source_author: if entry.author.is_empty() { format.label().to_string() } else { entry.author.clone() },
                source_url: entry.url.clone(),
                quote_orig: h.quote,
                quote_zh: String::new(),
                note: h.note,
                time_label: format.label().to_string(),
                timestamp_sec: None,
                created_at: h.created_ts,
                color: h.color,
                tags: h.tags,
                anchor_json,
                position_order: h_idx as f64,
                external_id: String::new(),
                color_updated_at: 0,
            });
            highlights_added += 1;
        }
    }

    {
        let mut db = state.rss_db.lock();
        if !to_insert.is_empty() {
            db.upsert_articles(&to_insert)?;
        }
        for (id, is_read, is_bm, labels, ts) in post_meta {
            if is_read {
                let _ = db.set_read(&id, true);
            }
            if is_bm {
                let _ = db.set_bookmark(&id, true);
            }
            if !labels.is_empty() || is_read {
                let _ = db.upsert_article_meta_raw(&SyncedArticleMeta {
                    article_id: id,
                    labels,
                    doc_note: String::new(),
                    triage_status: if is_read { "archive".to_string() } else { String::new() },
                    updated_at: ts,
                });
            }
        }
        for hl in &new_hls {
            let _ = db.insert_highlight(hl);
        }
    }

    Ok(json!({
        "ok": true,
        "format": format.id(),
        "formatLabel": format.label(),
        "articlesAdded": articles_added,
        "articlesSkipped": articles_skipped,
        "highlightsAdded": highlights_added,
        "highlightsSkipped": highlights_skipped,
        "matchedBooks": [],
        "matchedArticles": [],
    }))
}

fn html_esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn safe_slug(title: &str) -> String {
    let mut s = String::new();
    for ch in title.chars().take(48) {
        if ch.is_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&ch) {
            s.push(ch);
        } else if !s.ends_with('-') && !s.is_empty() {
            s.push('-');
        }
    }
    let clean = s.trim_matches('-').to_string();
    if clean.is_empty() { "article".to_string() } else { clean }
}

fn build_standalone_article_html(art: &RssArticle) -> String {
    let title = art.title_zh.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or(&art.title);
    let body = art
        .content_html
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or(art.translation_md.as_deref())
        .or(art.rewrite_body.as_deref())
        .unwrap_or(&art.summary);
    format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"/><title>{t}</title>\
<style>body{{font-family:'LXGW WenKai','Noto Serif SC',sans-serif;max-width:740px;margin:0 auto;padding:36px 24px;line-height:1.85;color:#1c1b18;background:#faf9f6;}}h1{{font-size:1.7em;}}.meta{{color:#6e6b65;font-size:13px;margin-bottom:24px;}}img{{max-width:100%;height:auto;}}blockquote{{background:#f2efe8;padding:12px 16px;border-radius:10px;}}</style>\
</head><body><h1>{t}</h1><p class=\"meta\">{s} · <a href=\"{u}\">{u}</a></p><article>{body}</article></body></html>",
        t = html_esc(title),
        s = html_esc(&art.source_name),
        u = html_esc(&art.link),
    )
}

/// Exports the entire Sip library into one portable, sovereign ZIP archive.
pub fn export_full_library_zip(state: &SipState, payload: &Value) -> Result<Value> {
    let include_offline_html = payload
        .get("includeOfflineHtml")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let include_books = payload
        .get("includeBooks")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let output_dir = payload
        .get("outputDir")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(dirs::download_dir)
        .unwrap_or_else(|| state.data_dir.join("exports"));
    std::fs::create_dir_all(&output_dir)?;

    let (feeds, articles, highlights, folders) = {
        let db = state.rss_db.lock();
        let feeds = db.list_personal_feeds().unwrap_or_default();
        let articles = db
            .list_articles(None, None, None, None, false, false, None, 20_000)
            .unwrap_or_default();
        let mut hls = db.list_highlights(None, None).unwrap_or_default();
        let mut doc_notes = db
            .list_article_doc_notes_as_highlights(None, None, 5000)
            .unwrap_or_default();
        hls.append(&mut doc_notes);
        let folders = db.list_feed_folders();
        (feeds, articles, hls, folders)
    };
    let books = state.book_db.lock().list_books().unwrap_or_default();
    let books_count = books.len();

    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let file_name = format!("sip-library-export-{stamp}.zip");
    let dest = output_dir.join(&file_name);
    let file = std::fs::File::create(&dest)?;
    let mut zip = ZipWriter::new(file);
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    // 1. README.txt
    let readme = format!(
        "Sip · 细品 全库主权备份\n\
导出时间：{}\n\
订阅源：{} | 文章：{} | 划线笔记：{} | 本地电子书：{}\n\n\
包含文件：\n\
- articles.json            完整结构化数据（订阅源、分组、文章、划线与锚点）\n\
- articles.csv             Pocket 兼容格式\n\
- highlights-readwise.csv  Readwise 兼容格式\n\
- highlights.md            Markdown 划线与整篇笔记\n\
- bookmarks.html           Netscape 浏览器书签格式（可导入 Chrome / Safari / Firefox）\n\
- books-manifest.json      电子书书目元数据、阅读进度与哈希清单（含 includeBooks 时附带 books/ 与 covers/）\n\
- articles/*.html          独立离线文章 HTML 快照\n",
        chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
        feeds.len(),
        articles.len(),
        highlights.len(),
        books_count
    );
    zip.start_file("README.txt", opts)?;
    zip.write_all(readme.as_bytes())?;

    // 2. articles.json
    let full_json = json!({
        "exportedAt": chrono::Utc::now().to_rfc3339(),
        "app": "Sip",
        "folders": folders,
        "feeds": feeds,
        "articles": articles,
        "highlights": highlights,
    });
    zip.start_file("articles.json", opts)?;
    zip.write_all(serde_json::to_string_pretty(&full_json)?.as_bytes())?;

    // 3. articles.csv (Pocket compatible)
    let mut pocket_csv = String::from("title,url,time_added,tags,status\n");
    for a in &articles {
        let status = if a.is_read { "archive" } else { "unread" };
        let ts_sec = a.published_ts / 1000;
        let tags = a.labels.join("|");
        pocket_csv.push_str(&format!(
            "{},{},{},{},{}\n",
            csv_escape(&a.title),
            csv_escape(&a.link),
            ts_sec,
            csv_escape(&tags),
            status
        ));
    }
    zip.start_file("articles.csv", opts)?;
    zip.write_all(pocket_csv.as_bytes())?;

    // 4. highlights-readwise.csv
    let mut rw_csv = String::from("Highlight,Book Title,Book Author,Note,Color,Tags,URL,Highlighted at\n");
    for h in &highlights {
        let when = chrono::DateTime::from_timestamp_millis(h.created_at)
            .map(|dt| dt.to_rfc3339())
            .unwrap_or_default();
        rw_csv.push_str(&format!(
            "{},{},{},{},{},{},{},{}\n",
            csv_escape(&h.quote_orig),
            csv_escape(&h.source_title),
            csv_escape(&h.source_author),
            csv_escape(&h.note),
            csv_escape(&h.color),
            csv_escape(&h.tags.join(", ")),
            csv_escape(&h.source_url),
            csv_escape(&when),
        ));
    }
    zip.start_file("highlights-readwise.csv", opts)?;
    zip.write_all(rw_csv.as_bytes())?;

    // 5. highlights.md
    let mut md = String::from("# Sip · 细品划线与笔记备份\n\n");
    for h in &highlights {
        md.push_str(&format!("## {}\n", h.source_title));
        if !h.source_url.is_empty() {
            md.push_str(&format!("- 链接：{}\n", h.source_url));
        }
        if !h.quote_orig.trim().is_empty() {
            md.push_str(&format!("\n> {}\n", h.quote_orig.trim().replace('\n', "\n> ")));
        }
        if !h.note.trim().is_empty() {
            md.push_str(&format!("\n笔记：{}\n", h.note.trim()));
        }
        md.push('\n');
    }
    zip.start_file("highlights.md", opts)?;
    zip.write_all(md.as_bytes())?;

    // 6. bookmarks.html (Netscape Bookmark HTML)
    let mut bm = String::from("<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">\n<TITLE>Sip Bookmarks</TITLE>\n<H1>Sip 书签与文章</H1>\n<DL><p>\n");
    for a in &articles {
        if !a.link.starts_with("http") {
            continue;
        }
        let ts_sec = (a.published_ts / 1000).max(0);
        let tags = a.labels.join(",");
        bm.push_str(&format!(
            "  <DT><A HREF=\"{}\" ADD_DATE=\"{}\" TAGS=\"{}\">{}</A>\n",
            html_esc(&a.link),
            ts_sec,
            html_esc(&tags),
            html_esc(&a.title),
        ));
    }
    bm.push_str("</DL><p>\n");
    zip.start_file("bookmarks.html", opts)?;
    zip.write_all(bm.as_bytes())?;

    // 6b. books-manifest.json (sovereign ebook library metadata + optional book files/covers)
    let manifest_items: Vec<Value> = books
        .iter()
        .map(|b| {
            json!({
                "id": b.id,
                "title": b.title,
                "author": b.author,
                "format": b.format,
                "fileName": b.file_name,
                "fileHash": b.file_hash,
                "fileSize": b.file_size,
                "progressFraction": b.progress_fraction,
                "lastCfi": b.last_cfi,
                "lastPage": b.last_page,
                "totalPages": b.total_pages,
                "currentChapter": b.current_chapter,
                "readingSeconds": b.reading_seconds,
                "status": b.status,
                "tags": b.tags,
                "publisher": b.publisher,
                "isbn": b.isbn,
                "addedAt": b.added_at,
                "lastReadAt": b.last_read_at,
            })
        })
        .collect();
    let books_manifest = json!({
        "exportedAt": chrono::Utc::now().to_rfc3339(),
        "count": books.len(),
        "includeFiles": include_books,
        "books": manifest_items,
    });
    zip.start_file("books-manifest.json", opts)?;
    zip.write_all(serde_json::to_string_pretty(&books_manifest)?.as_bytes())?;

    if include_books {
        for b in &books {
            let safe_id = safe_slug(&b.id);
            let fp = Path::new(&b.file_path);
            if fp.is_file() {
                if let Ok(bytes) = std::fs::read(fp) {
                    let entry = format!("books/{safe_id}-{}", safe_slug(&b.file_name));
                    zip.start_file(&entry, opts)?;
                    zip.write_all(&bytes)?;
                }
            }
            if let Some(ref cp) = b.cover_path {
                let cpath = Path::new(cp);
                if cpath.is_file() {
                    let ext = cpath
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("jpg");
                    if let Ok(bytes) = std::fs::read(cpath) {
                        let entry = format!("covers/{safe_id}.{ext}");
                        zip.start_file(&entry, opts)?;
                        zip.write_all(&bytes)?;
                    }
                }
            }
        }
    }

    // 7. Standalone offline HTML pages (reusing archived base64 snapshots when available)
    let mut html_count = 0usize;
    if include_offline_html {
        let mut used_names = HashSet::new();
        for a in &articles {
            let short = crate::rss_api::sha256_short(&a.id);
            let mut fname = format!("articles/{}-{}.html", safe_slug(&a.title), &short[..short.len().min(8)]);
            if !used_names.insert(fname.clone()) {
                fname = format!("articles/{}-{}.html", safe_slug(&a.title), html_count + 1);
            }
            let archived_path = archive_file_path(state, &a.id);
            let html_bytes = if archived_path.is_file() {
                std::fs::read(&archived_path).unwrap_or_else(|_| build_standalone_article_html(a).into_bytes())
            } else {
                build_standalone_article_html(a).into_bytes()
            };
            zip.start_file(&fname, opts)?;
            zip.write_all(&html_bytes)?;
            html_count += 1;
        }
    }

    zip.finish()?;
    let bytes = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
    Ok(json!({
        "ok": true,
        "path": dest.to_string_lossy(),
        "fileName": file_name,
        "bytes": bytes,
        "articlesCount": articles.len(),
        "highlightsCount": highlights.len(),
        "booksCount": books_count,
        "htmlCount": html_count,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_parser_handles_quotes_commas_and_newlines() {
        let csv = "title,url,note\n\"Hello, \"\"World\"\"\",https://example.com/a,\"line 1\nline 2\"\n";
        let rows = parse_csv(csv);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1][0], "Hello, \"World\"");
        assert_eq!(rows[1][2], "line 1\nline 2");
    }

    #[test]
    fn detects_and_parses_major_read_it_later_formats() {
        let pocket = "title,url,time_added,tags,status\n\"Pocket Post\",https://example.com/p,1700000000,ai|dev,archive\n";
        assert_eq!(detect_import_format("pocket.csv", pocket), Some(ImportFormat::PocketCsv));
        let pe = parse_entries_for_format(ImportFormat::PocketCsv, pocket).unwrap();
        assert_eq!(pe.len(), 1);
        assert!(pe[0].is_read);
        assert_eq!(pe[0].tags, vec!["ai", "dev"]);

        let instapaper = "URL,Title,Selection,Folder,Timestamp\nhttps://example.com/i,Insta Title,Great quote,Starred,1700000000\n";
        assert_eq!(detect_import_format("instapaper.csv", instapaper), Some(ImportFormat::InstapaperCsv));
        let ie = parse_entries_for_format(ImportFormat::InstapaperCsv, instapaper).unwrap();
        assert_eq!(ie[0].highlights.len(), 1);

        let readwise = "Highlight,Book Title,Book Author,Note,Color,Tags,URL\n\"Deep work wins\",Deep Work,Cal Newport,Focus,blue,work,https://example.com/dw\n";
        assert_eq!(detect_import_format("rw.csv", readwise), Some(ImportFormat::ReadwiseCsv));
        let re = parse_entries_for_format(ImportFormat::ReadwiseCsv, readwise).unwrap();
        assert_eq!(re[0].highlights[0].color, "sky");

        let raindrop = "url,title,excerpt,folder,tags,created\nhttps://example.com/r,Rain,Summary,Reading,rust,2026-01-01\n";
        assert_eq!(detect_import_format("rain.csv", raindrop), Some(ImportFormat::RaindropCsv));

        let texthyper = r#"{"exported_at":"2026-12-01T00:00:00Z","folders":[],"articles":[{"url":"https://example.com/t","title":"TH","content_html":"<p>Hi</p>","highlights":[{"quote":{"exact":"Hi"},"comment":"Nice","color":"pink"}]}]}"#;
        assert_eq!(detect_import_format("articles.json", texthyper), Some(ImportFormat::TexthyperJson));
        let te = parse_entries_for_format(ImportFormat::TexthyperJson, texthyper).unwrap();
        assert_eq!(te[0].highlights[0].color, "rose");

        let wallabag = r#"[{"given_url":"https://example.com/w","title":"WB","is_archived":true,"tags":["read"]}]"#;
        assert_eq!(detect_import_format("wallabag.json", wallabag), Some(ImportFormat::WallabagJson));

        let omnivore = r#"[{"url":"https://example.com/o","slug":"o","savedAt":"2026-12-01T00:00:00Z","title":"Omni","highlights":[{"quote":"Key","annotation":"Note"}]}]"#;
        assert_eq!(detect_import_format("omni.json", omnivore), Some(ImportFormat::OmnivoreJson));

        let goodlinks = r#"[{"url":"https://example.com/g","title":"GL","addedAt":1700000000,"readAt":1700000100}]"#;
        assert_eq!(detect_import_format("gl.json", goodlinks), Some(ImportFormat::GoodLinksJson));

        let bm = "<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF=\"https://example.com/b\" TAGS=\"tech\">BM</A></DL>";
        assert_eq!(detect_import_format("bookmarks.html", bm), Some(ImportFormat::BrowserBookmarksHtml));

        let urls = "https://example.com/1\nhttps://example.com/2\n";
        assert_eq!(detect_import_format("urls.txt", urls), Some(ImportFormat::PlainUrlList));
    }

    #[test]
    fn full_library_zip_export_contains_all_portable_formats() {
        let tmp = tempfile::tempdir().unwrap();
        let state = crate::test_state::make_test_state(&tmp.path().join("data"));
        let out_dir = tmp.path().join("out");
        let res = export_full_library_zip(
            &state,
            &json!({ "outputDir": out_dir.to_string_lossy(), "includeOfflineHtml": true }),
        )
        .unwrap();
        assert_eq!(res["ok"], true);
        let zip_path = PathBuf::from(res["path"].as_str().unwrap());
        let bytes = std::fs::read(&zip_path).unwrap();
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut names = Vec::new();
        for i in 0..archive.len() {
            names.push(archive.by_index(i).unwrap().name().to_string());
        }
        assert!(names.contains(&"README.txt".to_string()));
        assert!(names.contains(&"articles.json".to_string()));
        assert!(names.contains(&"articles.csv".to_string()));
        assert!(names.contains(&"highlights-readwise.csv".to_string()));
        assert!(names.contains(&"highlights.md".to_string()));
        assert!(names.contains(&"bookmarks.html".to_string()));
        assert!(names.contains(&"books-manifest.json".to_string()));
    }
}
