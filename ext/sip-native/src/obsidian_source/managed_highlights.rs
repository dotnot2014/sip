//! [INPUT]: obsidian_source 提供去掉管理块的正文、来源和划线。
//! [OUTPUT]: 写入可读的原句、批注和译文。用断行位置和重复句序号恢复格式与定位。
//! [POS]: 只读写 Sip 管理块。新库使用本地划线身份，不复制浏览器锚点或权限。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{HighlightItem, RssArticle, strip_color_prefix};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) const MANAGED_START: &str = "<!-- sip:highlights:start -->";
const MANAGED_END: &str = "<!-- sip:highlights:end -->";
const LAYOUT: &str = "<!-- sip-layout-v1:";
static ID: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"<!--\s*sip-id:([^\s<>]+)(?:\s+color:([a-z]+))?\s*-->\s*$").unwrap());

pub(super) fn strip_managed_block(body: &str) -> (String, Option<String>) {
    // 只认独占一行的边界。正文、批注和 YAML 中的示例文字不是管理块。
    let boundary = |text: &str, marker: &str| {
        text.match_indices(marker).find_map(|(pos, _)| {
            let after = &text[pos + marker.len()..];
            let starts_line = pos == 0 || text[..pos].ends_with('\n');
            let ends_line =
                after.is_empty() || after.starts_with('\n') || after.starts_with("\r\n");
            (starts_line && ends_line).then_some(pos)
        })
    };
    let Some(start) = boundary(body, MANAGED_START) else {
        return (body.to_owned(), None);
    };
    let before = &body[..start];
    let rest = &body[start + MANAGED_START.len()..];
    let Some(end) = boundary(rest, MANAGED_END) else {
        return (body.to_owned(), None);
    };
    let block = &rest[..end];
    let after = &rest[end + MANAGED_END.len()..];
    let mut clean = before.trim_end().to_owned();
    if !after.trim_start().is_empty() {
        clean.push_str("\n\n");
        clean.push_str(after.trim_start());
    }
    (clean, Some(block.to_owned()))
}

// 老版按单行读取引文和紧随的批注。保留这种写法，仅为有换行的字段记录位置。
// 字段值改过时摘要不匹配，沿用编辑器里的新文本。
#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Layout {
    #[serde(skip_serializing_if = "Option::is_none")]
    occurrence: Option<usize>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    breaks: BTreeMap<String, Vec<usize>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    escaped: bool,
}

impl Layout {
    fn line(&mut self, field: &str, text: &str) -> String {
        let text = text.trim().replace("\r\n", "\n").replace('\r', "\n");
        let flat = text.replace('\n', " ");
        if flat != text {
            let key = format!("{field}:{}", crate::rss_api::sha256_short(&flat));
            self.breaks
                .insert(key, text.match_indices('\n').map(|(i, _)| i).collect());
        }
        // 避免普通文字中的 HTML 注释截断管理块。
        if flat.contains(['<', '&']) {
            self.escaped = true;
        }
        flat.replace('&', "&amp;").replace('<', "&lt;")
    }

    fn restore(&self, field: &str, text: &str) -> String {
        let mut result = if self.escaped {
            text.replace("&lt;", "<").replace("&amp;", "&")
        } else {
            text.to_owned()
        };
        if !self.breaks.is_empty() {
            let key = format!("{field}:{}", crate::rss_api::sha256_short(&result));
            if let Some(offsets) = self.breaks.get(&key) {
                for &offset in offsets {
                    if result.as_bytes().get(offset) == Some(&b' ') {
                        result.replace_range(offset..offset + 1, "\n");
                    }
                }
            }
        }
        result
    }
}

fn normalize(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

// 重复引文按紧邻的前后文打分。只输出正文里的序号，不把浏览器上下文带入文件。
fn occurrence(body: &str, h: &HighlightItem) -> Option<usize> {
    let anchor = serde_json::from_str::<Value>(&h.anchor_json).ok()?;
    let prefix = normalize(anchor["quote"]["prefix"].as_str().unwrap_or_default());
    let suffix = normalize(anchor["quote"]["suffix"].as_str().unwrap_or_default());
    let quote = normalize(&h.quote_orig);
    if quote.is_empty() || (prefix.is_empty() && suffix.is_empty()) {
        return None;
    }
    let mut best = 0;
    let mut selected = None;
    let mut matches = 0;
    for (i, (start, _)) in body.match_indices(&quote).enumerate() {
        matches += 1;
        let left = body[..start]
            .trim_end()
            .chars()
            .rev()
            .zip(prefix.chars().rev());
        let right = body[start + quote.len()..]
            .trim_start()
            .chars()
            .zip(suffix.chars());
        let score =
            left.take_while(|(a, b)| a == b).count() + right.take_while(|(a, b)| a == b).count();
        if score > best {
            best = score;
            selected = Some(i);
        } else if score == best {
            selected = None;
        }
    }
    selected.filter(|_| matches > 1)
}

fn local_anchor(body: &str, original: &str, occurrence: usize) -> Option<String> {
    let quote = normalize(original);
    if quote.is_empty() {
        return None;
    }
    let (start, _) = body.match_indices(&quote).nth(occurrence)?;
    let prefix: String = body[..start]
        .chars()
        .rev()
        .take(32)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let suffix: String = body[start + quote.len()..].chars().take(32).collect();
    Some(
        json!({
            "quote":{"exact":quote, "prefix":prefix, "suffix":suffix},
            "start":body[..start].encode_utf16().count()
        })
        .to_string(),
    )
}

pub(super) fn render(article: &RssArticle, hls: &[HighlightItem], body: &str) -> String {
    let note = article
        .doc_note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if hls.is_empty() && note.is_none() {
        return String::new();
    }
    let mut out = format!("{MANAGED_START}\n## Sip 划线与批注\n");
    if let Some(note) = note {
        out.push_str(&format!("\n> 整篇笔记：{}\n", note.replace('\n', " ")));
    }
    if !hls.is_empty() {
        out.push('\n');
    }
    let body = normalize(body);
    for h in hls {
        let mut layout = Layout {
            occurrence: occurrence(&body, h),
            ..Default::default()
        };
        let (fallback, note) = strip_color_prefix(&h.note);
        let color = if h.color.is_empty() {
            fallback
        } else {
            &h.color
        };
        let quote = layout.line("quote", &h.quote_orig);
        out.push_str(&format!(
            "- 「{quote}」 <!-- sip-id:{} color:{color} -->\n",
            h.id
        ));
        for (key, label, text) in [
            ("note", "批注", note.as_str()),
            ("zh", "译文", h.quote_zh.as_str()),
        ] {
            if !text.trim().is_empty() {
                let line = layout.line(key, text);
                out.push_str(&format!("  - {label}：{line}\n"));
            }
        }
        if layout.occurrence.is_some() || layout.escaped || !layout.breaks.is_empty() {
            out.push_str(&format!("  {LAYOUT}{} -->\n", json!(layout)));
        }
    }
    out.push_str(MANAGED_END);
    out
}

pub(super) fn parse(
    block: &str,
    body: &str,
    article_id: &str,
    title: &str,
    author: &str,
    source_url: &str,
    now_ms: i64,
) -> (Option<String>, Vec<HighlightItem>) {
    let mut doc_note = None;
    let mut items = Vec::new();
    let body = std::cell::LazyCell::new(|| normalize(body));
    let mut lines = block.lines().map(str::trim).peekable();
    while let Some(line) = lines.next() {
        if let Some(rest) = line.strip_prefix("> 整篇笔记：") {
            doc_note = Some(rest.trim().to_owned()).filter(|s| !s.is_empty());
            continue;
        }
        let Some(line) = line.strip_prefix("- ") else {
            continue;
        };
        let Some(cap) = ID.captures(line) else {
            continue;
        };
        let id = &cap[1];
        let color = cap.get(2).map_or("amber", |v| v.as_str());
        let raw = line[..cap.get(0).unwrap().start()].trim();
        // 只去掉写入时加的一对引号。保留原句自带的中文或英文引号。
        let raw = raw
            .strip_prefix('「')
            .and_then(|s| s.strip_suffix('」'))
            .unwrap_or(raw);
        let (mut note, mut translation) = ("", "");
        let mut layout = Layout::default();
        while let Some(&next) = lines.peek() {
            if let Some(s) = next.strip_prefix("- 批注：") {
                note = s.trim();
            } else if let Some(s) = next.strip_prefix("- 译文：") {
                translation = s.trim();
            } else if let Some(s) = next
                .strip_prefix(LAYOUT)
                .and_then(|s| s.strip_suffix("-->"))
            {
                layout = serde_json::from_str(s.trim()).unwrap_or_default();
            } else {
                break;
            }
            lines.next();
        }
        let quote = layout.restore("quote", raw);
        if quote.trim().is_empty() {
            continue;
        }
        let anchor = layout
            .occurrence
            .and_then(|i| local_anchor(&body, &quote, i));
        items.push(HighlightItem {
            id: id.to_owned(),
            source_kind: "obsidian".into(),
            source_id: article_id.to_owned(),
            source_title: title.to_owned(),
            source_author: author.to_owned(),
            source_url: source_url.to_owned(),
            quote_orig: quote,
            quote_zh: layout.restore("zh", translation),
            note: layout.restore("note", note),
            time_label: "Obsidian 双向同步".into(),
            timestamp_sec: None,
            created_at: now_ms + items.len() as i64,
            color: crate::rss_db::normalize_highlight_color(color).into(),
            tags: Vec::new(),
            anchor_json: anchor.unwrap_or_else(|| "{}".into()),
            position_order: items.len() as f64,
            external_id: format!("obs_managed:{id}"),
            color_updated_at: 0,
        });
    }
    (doc_note, items)
}
