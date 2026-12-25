/**
 * [INPUT]: desktop_process 启动后台工具。由 desktop_files 提供可移动卷。depends on state::SipState, book_db::BookItem, book_tools::{ensure_kindle_ssh_key, kindle_get_config}, rss_db::HighlightItem, std::process::Command
 * [OUTPUT]: exports kindle_sync_pull (SSH/USB/local My Clippings & KOReader .sdr two-way sync), kindle_sync_push_progress, and Lua/Clippings parsers
 * [POS]: Bidirectional progress & annotation synchronization bridge between Kindle/KOReader devices and Sip local Bookshelf/Highlights
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_db::BookItem;
use crate::book_tools::{ensure_kindle_ssh_key, kindle_get_config};
use crate::rss_db::HighlightItem;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Default)]
pub struct DeviceAnnotation {
    pub text: String,
    pub note: String,
    pub chapter: String,
    pub color: String,
    #[allow(dead_code)]
    pub datetime: String,
}

#[derive(Clone, Debug, Default)]
pub struct KoreaderDocMeta {
    pub book_stem: String,
    pub remote_lua_path: String,
    pub percent_finished: Option<f64>,
    pub annotations: Vec<DeviceAnnotation>,
}

#[derive(Clone, Debug)]
pub struct ClippingEntry {
    pub title: String,
    pub author: String,
    pub is_note: bool,
    pub location: String,
    pub body: String,
    pub color: String,
}

fn normalize_match_key(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_alphanumeric() || (*c >= '\u{4e00}' && *c <= '\u{9fff}'))
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn normalize_quote_key(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim()
        .to_lowercase()
}

fn map_koreader_color(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "red" | "pink" | "rose" | "coral" => "rose",
        "purple" | "violet" => "violet",
        "green" | "olive" | "emerald" | "sage" => "emerald",
        "blue" | "cyan" | "sky" => "sky",
        _ => "amber",
    }
}

fn unescape_lua_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('"') => out.push('"'),
                Some('\'') => out.push('\''),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => {}
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn extract_lua_string_field(block: &str, key: &str) -> Option<String> {
    let needle = format!("[\"{key}\"]");
    let pos = block.find(&needle)?;
    let rest = &block[pos + needle.len()..];
    let eq = rest.find('=')?;
    let after_eq = rest[eq + 1..].trim_start();
    let quote = after_eq.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let mut escaped = false;
    let mut raw = String::new();
    for ch in after_eq[1..].chars() {
        if escaped {
            raw.push('\\');
            raw.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == quote {
            return Some(unescape_lua_string(&raw));
        }
        raw.push(ch);
    }
    None
}

fn extract_lua_number_field(block: &str, key: &str) -> Option<f64> {
    let needle = format!("[\"{key}\"]");
    let pos = block.find(&needle)?;
    let rest = &block[pos + needle.len()..];
    let eq = rest.find('=')?;
    let after_eq = rest[eq + 1..].trim_start();
    let num_str: String = after_eq
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-' || *c == 'e' || *c == 'E')
        .collect();
    num_str.parse::<f64>().ok()
}

fn extract_brace_block(src: &str, open_brace_idx: usize) -> Option<&str> {
    let bytes = src.as_bytes();
    if bytes.get(open_brace_idx).copied() != Some(b'{') {
        return None;
    }
    let mut depth = 0usize;
    let mut in_str: Option<u8> = None;
    let mut escaped = false;
    for (idx, &b) in bytes[open_brace_idx..].iter().enumerate() {
        if let Some(q) = in_str {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == q {
                in_str = None;
            }
            continue;
        }
        if b == b'"' || b == b'\'' {
            in_str = Some(b);
            continue;
        }
        if b == b'{' {
            depth += 1;
        } else if b == b'}' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return Some(&src[open_brace_idx..=open_brace_idx + idx]);
            }
        }
    }
    None
}

fn extract_top_level_child_blocks<'a>(table_block: &'a str) -> Vec<&'a str> {
    let bytes = table_block.as_bytes();
    let mut out = Vec::new();
    let mut depth = 0usize;
    let mut in_str: Option<u8> = None;
    let mut escaped = false;
    let mut child_start: Option<usize> = None;

    for (idx, &b) in bytes.iter().enumerate() {
        if let Some(q) = in_str {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == q {
                in_str = None;
            }
            continue;
        }
        if b == b'"' || b == b'\'' {
            in_str = Some(b);
            continue;
        }
        if b == b'{' {
            depth += 1;
            if depth == 2 {
                child_start = Some(idx);
            }
        } else if b == b'}' {
            if depth == 2 {
                if let Some(s) = child_start.take() {
                    out.push(&table_block[s..=idx]);
                }
            }
            depth = depth.saturating_sub(1);
        }
    }
    out
}

/// Parses KOReader `.sdr/metadata.*.lua` for `percent_finished` and `annotations`/`highlight`.
pub fn parse_koreader_lua(content: &str, remote_path: &str) -> KoreaderDocMeta {
    let book_stem = Path::new(remote_path)
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|s| s.to_str())
        .map(|s| s.strip_suffix(".sdr").unwrap_or(s).to_string())
        .unwrap_or_default();

    let percent_finished = extract_lua_number_field(content, "percent_finished")
        .map(|v| v.clamp(0.0, 1.0));

    let mut annotations = Vec::new();
    let mut seen_texts = HashSet::new();

    // Modern KOReader stores unified highlights/notes under ["annotations"] = { [1] = { ... } }
    if let Some(pos) = content.find("[\"annotations\"]") {
        if let Some(rel_open) = content[pos..].find('{') {
            if let Some(ann_table) = extract_brace_block(content, pos + rel_open) {
                for item in extract_top_level_child_blocks(ann_table) {
                    let text = extract_lua_string_field(item, "text")
                        .unwrap_or_default()
                        .trim()
                        .to_string();
                    if text.is_empty() {
                        continue;
                    }
                    let note = extract_lua_string_field(item, "note")
                        .unwrap_or_default()
                        .trim()
                        .to_string();
                    let chapter = extract_lua_string_field(item, "chapter")
                        .unwrap_or_default()
                        .trim()
                        .to_string();
                    let color = extract_lua_string_field(item, "color")
                        .unwrap_or_else(|| "yellow".to_string());
                    let datetime = extract_lua_string_field(item, "datetime").unwrap_or_default();
                    let key = normalize_quote_key(&text);
                    if seen_texts.insert(key) {
                        annotations.push(DeviceAnnotation {
                            text,
                            note,
                            chapter,
                            color,
                            datetime,
                        });
                    }
                }
            }
        }
    }

    // Legacy KOReader fallback: ["highlight"] = { [page] = { [1] = { ["text"] = ... } } }
    if annotations.is_empty() {
        if let Some(pos) = content.find("[\"highlight\"]") {
            if let Some(rel_open) = content[pos..].find('{') {
                if let Some(hl_table) = extract_brace_block(content, pos + rel_open) {
                    for page_block in extract_top_level_child_blocks(hl_table) {
                        for item in extract_top_level_child_blocks(page_block) {
                            let text = extract_lua_string_field(item, "text")
                                .unwrap_or_default()
                                .trim()
                                .to_string();
                            if text.is_empty() {
                                continue;
                            }
                            let key = normalize_quote_key(&text);
                            if seen_texts.insert(key) {
                                annotations.push(DeviceAnnotation {
                                    text,
                                    note: extract_lua_string_field(item, "note")
                                        .unwrap_or_default()
                                        .trim()
                                        .to_string(),
                                    chapter: extract_lua_string_field(item, "chapter")
                                        .unwrap_or_default()
                                        .trim()
                                        .to_string(),
                                    color: "yellow".to_string(),
                                    datetime: extract_lua_string_field(item, "datetime")
                                        .unwrap_or_default(),
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    KoreaderDocMeta {
        book_stem,
        remote_lua_path: remote_path.to_string(),
        percent_finished,
        annotations,
    }
}

/// Parses Kindle native `My Clippings.txt` (English & Chinese formats), merging adjacent Note onto its Highlight.
pub fn parse_kindle_clippings(raw: &str) -> Vec<ClippingEntry> {
    let cleaned = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    let mut entries: Vec<ClippingEntry> = Vec::new();

    for chunk in cleaned.split("==========") {
        let lines: Vec<&str> = chunk.lines().map(str::trim).collect();
        let non_empty: Vec<usize> = lines
            .iter()
            .enumerate()
            .filter(|(_, l)| !l.is_empty())
            .map(|(i, _)| i)
            .collect();
        if non_empty.len() < 3 {
            continue;
        }

        let header = lines[non_empty[0]].trim_start_matches('\u{feff}').trim();
        let meta = lines[non_empty[1]];
        let body = lines[non_empty[2]..]
            .iter()
            .copied()
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_string();
        if body.is_empty() {
            continue;
        }

        // Parse "Book Title (Author Name)" or "Book Title（作者）"
        let (title, author) = split_clipping_title_author(header);
        let meta_lower = meta.to_ascii_lowercase();
        let is_bookmark = meta_lower.contains("bookmark") || meta.contains("书签");
        let is_note = meta_lower.contains("your note")
            || meta_lower.contains("- note")
            || meta.contains("的笔记")
            || meta.contains("您的笔记");

        let location = meta
            .split('|')
            .next()
            .unwrap_or(meta)
            .trim_start_matches('-')
            .trim()
            .to_string();

        if is_bookmark {
            continue;
        }

        if is_note {
            if let Some(prev) = entries.last_mut() {
                if !prev.is_note
                    && normalize_match_key(&prev.title) == normalize_match_key(&title)
                {
                    if prev.body != body {
                        if prev.location.is_empty() {
                            prev.location = location.clone();
                        }
                        // Attach note onto previous highlight via ClippingEntry pair below
                    }
                }
            }
        }

        entries.push(ClippingEntry {
            title,
            author,
            is_note,
            location,
            body,
            color: "amber".to_string(),
        });
    }
    entries
}

fn map_kindle_notebook_color(raw: &str) -> &'static str {
    let low = raw.trim().to_ascii_lowercase();
    if low.contains("blue") || low.contains("蓝") {
        "sky"
    } else if low.contains("pink") || low.contains("red") || low.contains("粉") || low.contains("红") {
        "rose"
    } else if low.contains("green") || low.contains("绿") {
        "emerald"
    } else if low.contains("purple") || low.contains("紫") {
        "violet"
    } else {
        "amber"
    }
}

/// Parses Kindle App exported Notebook HTML (`.bookTitle`, `.authors`, `.noteHeading`, `.noteText`).
pub fn parse_kindle_notebook_html(raw: &str) -> Vec<ClippingEntry> {
    let doc = dom_query::Document::from(raw);
    let title = {
        let t = doc.select(".bookTitle").text().to_string();
        let clean = t.trim();
        if !clean.is_empty() {
            clean.to_string()
        } else {
            let tt = doc.select("title").text().to_string();
            let tc = tt.trim();
            if !tc.is_empty() { tc.to_string() } else { "Kindle Notebook".to_string() }
        }
    };
    let author = doc.select(".authors").text().trim().to_string();
    let mut entries = Vec::new();

    for heading in doc.select(".noteHeading").iter() {
        let label = heading.text().trim().to_string();
        let label_low = label.to_ascii_lowercase();
        let is_note = label_low.starts_with("note") || label.starts_with("笔记");
        let is_highlight = label_low.starts_with("highlight") || label.starts_with("标注") || label.starts_with("高亮");
        if !is_note && !is_highlight {
            continue;
        }
        // Locate next sibling element with class `noteText`
        let mut body_text = String::new();
        if let Some(node) = heading.nodes().first() {
            let mut sib = node.next_sibling();
            while let Some(s) = sib {
                if s.is_element() {
                    let sel = dom_query::Selection::from(s);
                    let cls = sel.attr("class").map(|v| v.to_string()).unwrap_or_default();
                    if cls.contains("noteText") {
                        body_text = sel.text().trim().to_string();
                        break;
                    }
                    if cls.contains("noteHeading") || cls.contains("sectionHeading") {
                        break;
                    }
                }
                sib = s.next_sibling();
            }
        }
        if body_text.is_empty() {
            continue;
        }
        let color_raw = heading
            .select("[class^=\"highlight_\"]")
            .text()
            .to_string();
        let location = label
            .split('-')
            .nth(1)
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|| label.clone());

        entries.push(ClippingEntry {
            title: title.clone(),
            author: author.clone(),
            is_note,
            location,
            body: body_text,
            color: map_kindle_notebook_color(&color_raw).to_string(),
        });
    }
    entries
}

pub fn parse_kindle_any(file_name_hint: &str, raw: &str) -> Vec<ClippingEntry> {
    let lower_name = file_name_hint.to_ascii_lowercase();
    let trimmed = raw.trim_start_matches('\u{feff}').trim_start();
    if lower_name.ends_with(".html") || lower_name.ends_with(".htm") || trimmed.starts_with('<') {
        parse_kindle_notebook_html(raw)
    } else {
        parse_kindle_clippings(raw)
    }
}

fn split_clipping_title_author(header: &str) -> (String, String) {
    let trimmed = header.trim();
    for (open, close) in [('(', ')'), ('（', '）')] {
        if let Some(end) = trimmed.rfind(close) {
            if end == trimmed.len() - close.len_utf8() {
                if let Some(start) = trimmed[..end].rfind(open) {
                    let t = trimmed[..start].trim();
                    let a = trimmed[start + open.len_utf8()..end].trim();
                    if !t.is_empty() {
                        return (t.to_string(), a.to_string());
                    }
                }
            }
        }
    }
    (trimmed.to_string(), String::new())
}

fn match_book_for_device<'a>(books: &'a [BookItem], stem_or_title: &str) -> Option<&'a BookItem> {
    let target = normalize_match_key(stem_or_title);
    if target.is_empty() {
        return None;
    }
    // 1. Exact stem or exact title match
    for b in books {
        let stem = Path::new(&b.file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&b.file_name);
        if normalize_match_key(stem) == target || normalize_match_key(&b.title) == target {
            return Some(b);
        }
    }
    // 2. Substring match for titles >= 4 chars
    if target.chars().count() >= 4 {
        for b in books {
            let bt = normalize_match_key(&b.title);
            let st = normalize_match_key(
                Path::new(&b.file_name)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&b.file_name),
            );
            if (!bt.is_empty() && (bt.contains(&target) || target.contains(&bt)))
                || (!st.is_empty() && (st.contains(&target) || target.contains(&st)))
            {
                return Some(b);
            }
        }
    }
    None
}

fn run_ssh_command(priv_key: &Path, host: &str, port: u16, remote_cmd: &str) -> Result<String> {
    let out = crate::desktop_process::command("ssh")
        .args([
            "-i",
            &priv_key.to_string_lossy(),
            "-p",
            &port.to_string(),
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "StrictHostKeyChecking=accept-new",
            &format!("root@{host}"),
            remote_cmd,
        ])
        .output()?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(anyhow!("SSH 连接设备失败：{err}"));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn collect_usb_koreader_luas(root: &Path, out: &mut Vec<(String, String)>) {
    let Ok(rd) = std::fs::read_dir(root) else {
        return;
    };
    for entry in rd.flatten() {
        let p = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if name.ends_with(".sdr") {
                if let Ok(sdr_rd) = std::fs::read_dir(&p) {
                    for f in sdr_rd.flatten() {
                        let fp = f.path();
                        let fnm = fp.file_name().and_then(|s| s.to_str()).unwrap_or("");
                        if fnm.starts_with("metadata.") && fnm.ends_with(".lua") && f.file_type().is_ok_and(|t| t.is_file()) {
                            if let Ok(content) = std::fs::read_to_string(&fp) {
                                out.push((fp.to_string_lossy().to_string(), content));
                            }
                        }
                    }
                }
            } else if !name.starts_with('.') {
                collect_usb_koreader_luas(&p, out);
            }
        }
    }
}

fn push_koreader_percent_ssh(
    priv_key: &Path,
    host: &str,
    port: u16,
    remote_lua_path: &str,
    fraction: f64,
) -> Result<()> {
    let pct = format!("{:.6}", fraction.clamp(0.0, 1.0));
    let safe_path = remote_lua_path.replace('\'', "'\\''");
    let cmd = format!(
        "if grep -q '\\[\"percent_finished\"\\]' '{safe_path}'; then \
           sed -i 's/\\[\"percent_finished\"\\] = [0-9.eE+-]*/[\"percent_finished\"] = {pct}/' '{safe_path}'; \
         fi"
    );
    let _ = run_ssh_command(priv_key, host, port, &cmd)?;
    Ok(())
}

/// Pulls reading progress and highlights/notes from Kindle/KOReader via SSH, USB, or a local `My Clippings.txt` file.
pub fn kindle_sync_pull(state: &SipState, payload: &Value) -> Result<Value> {
    let source = payload
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("ssh");
    let push_local_higher = payload
        .get("pushLocalHigher")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let clippings_path = payload
        .get("clippingsPath")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();

    let cfg = kindle_get_config(state);
    let mode = cfg.get("mode").and_then(Value::as_str).unwrap_or("koreader");
    let host = cfg.get("host").and_then(Value::as_str).unwrap_or("").trim();
    let port = cfg
        .get("port")
        .and_then(Value::as_u64)
        .unwrap_or(if mode == "native" { 22 } else { 2222 }) as u16;
    let remote_dir = cfg
        .get("remoteDir")
        .and_then(Value::as_str)
        .unwrap_or("/mnt/us/documents");

    let books = state.book_db.lock().list_books()?;
    let existing_hls = state.rss_db.lock().list_highlights(Some("book"), None)?;
    let mut existing_keys: HashSet<(String, String)> = existing_hls
        .iter()
        .map(|h| (h.source_id.clone(), normalize_quote_key(&h.quote_orig)))
        .collect();

    let mut progress_updated = 0usize;
    let mut progress_pushed = 0usize;
    let mut highlights_added = 0usize;
    let mut highlights_skipped = 0usize;
    let mut matched_books: Vec<String> = Vec::new();
    let mut device_files_scanned = 0usize;

    // ── Source 1: Local My Clippings.txt path ────────────────────────────────
    if source == "clippingsPath" {
        if clippings_path.is_empty() {
            return Err(anyhow!("请提供 My Clippings.txt 文件路径"));
        }
        let expanded = expand_tilde(clippings_path);
        let raw = std::fs::read_to_string(&expanded)
            .map_err(|e| anyhow!("无法读取 Clippings 文件：{e}"))?;
        device_files_scanned = 1;
        let mut matched_articles: Vec<String> = Vec::new();
        let mut all_existing = existing_keys.clone();
        if let Ok(art_hls) = state.rss_db.lock().list_highlights(Some("article"), None) {
            for h in art_hls {
                all_existing.insert((h.source_id, normalize_quote_key(&h.quote_orig)));
            }
        }
        if let Ok(obs_hls) = state.rss_db.lock().list_highlights(Some("obsidian"), None) {
            for h in obs_hls {
                all_existing.insert((h.source_id, normalize_quote_key(&h.quote_orig)));
            }
        }
        import_clippings_text_with_articles(
            state,
            &expanded.to_string_lossy(),
            &raw,
            &books,
            &mut all_existing,
            &mut highlights_added,
            &mut highlights_skipped,
            &mut matched_books,
            &mut matched_articles,
        )?;
        return Ok(json!({
            "ok": true,
            "source": source,
            "filesScanned": device_files_scanned,
            "progressUpdated": progress_updated,
            "progressPushed": progress_pushed,
            "highlightsAdded": highlights_added,
            "highlightsSkipped": highlights_skipped,
            "matchedBooks": matched_books,
            "matchedArticles": matched_articles,
        }));
    }

    // ---- 读取系统已挂载的 Kindle USB 磁盘 ----
    if source == "usb" {
        let mut found_any = false;
        let mut lua_files: Vec<(String, String)> = Vec::new();
        for root in crate::desktop_files::kindle_roots() {
            let docs = root.join("documents");
            if !docs.symlink_metadata().is_ok_and(|m| m.is_dir()) {
                continue;
            }
            let clip_file = docs.join("My Clippings.txt");
            if clip_file.symlink_metadata().is_ok_and(|m| m.is_file()) {
                found_any = true;
                device_files_scanned += 1;
                if let Ok(raw) = std::fs::read_to_string(&clip_file) {
                    import_clippings_text(
                        state,
                        &raw,
                        &books,
                        &mut existing_keys,
                        &mut highlights_added,
                        &mut highlights_skipped,
                        &mut matched_books,
                    )?;
                }
            }
            collect_usb_koreader_luas(&docs, &mut lua_files);
        }
        if !lua_files.is_empty() {
            found_any = true;
            device_files_scanned += lua_files.len();
            for (path, content) in &lua_files {
                let meta = parse_koreader_lua(content, path);
                apply_koreader_meta(
                    state,
                    &meta,
                    &books,
                    &mut existing_keys,
                    None,
                    &mut progress_updated,
                    &mut progress_pushed,
                    &mut highlights_added,
                    &mut highlights_skipped,
                    &mut matched_books,
                )?;
            }
        }
        if !found_any {
            return Err(anyhow!("未在可移动磁盘中找到 Kindle 摘录或 KOReader 笔记。请确认已切换到 USB 文件传输模式。"));
        }
        return Ok(json!({
            "ok": true,
            "source": "usb",
            "filesScanned": device_files_scanned,
            "progressUpdated": progress_updated,
            "progressPushed": progress_pushed,
            "highlightsAdded": highlights_added,
            "highlightsSkipped": highlights_skipped,
            "matchedBooks": matched_books,
        }));
    }

    // ── Source 3: Wireless SSH (KOReader .sdr or Native My Clippings.txt) ────
    if host.is_empty() {
        return Err(anyhow!("请先在上方填写 Kindle / KOReader 局域网 IP 地址并完成配对"));
    }
    let (priv_key, _) = ensure_kindle_ssh_key(state)?;

    if mode == "native" {
        let clip_remote = format!("{}/My Clippings.txt", remote_dir.trim_end_matches('/'));
        let safe = clip_remote.replace('\'', "'\\''");
        let raw = run_ssh_command(&priv_key, host, port, &format!("cat '{safe}'"))?;
        device_files_scanned = 1;
        import_clippings_text(
            state,
            &raw,
            &books,
            &mut existing_keys,
            &mut highlights_added,
            &mut highlights_skipped,
            &mut matched_books,
        )?;
    } else {
        let safe_dir = remote_dir.replace('\'', "'\\''");
        let dump_cmd = format!(
            "find '{safe_dir}' -type f -path '*.sdr/metadata.*.lua' 2>/dev/null | while IFS= read -r f; do \
               printf '<<<SIP_FILE:%s>>>\\n' \"$f\"; \
               cat \"$f\"; \
               printf '\\n<<<SIP_EOF>>>\\n'; \
             done"
        );
        let output = run_ssh_command(&priv_key, host, port, &dump_cmd)?;
        let push_ctx = if push_local_higher {
            Some((priv_key.as_path(), host, port))
        } else {
            None
        };
        for section in output.split("<<<SIP_FILE:") {
            let Some((path_line, rest)) = section.split_once(">>>\n") else {
                continue;
            };
            let content = rest.split("<<<SIP_EOF>>>").next().unwrap_or(rest);
            let remote_path = path_line.trim();
            if remote_path.is_empty() {
                continue;
            }
            device_files_scanned += 1;
            let meta = parse_koreader_lua(content, remote_path);
            apply_koreader_meta(
                state,
                &meta,
                &books,
                &mut existing_keys,
                push_ctx,
                &mut progress_updated,
                &mut progress_pushed,
                &mut highlights_added,
                &mut highlights_skipped,
                &mut matched_books,
            )?;
        }
    }

    Ok(json!({
        "ok": true,
        "source": "ssh",
        "mode": mode,
        "filesScanned": device_files_scanned,
        "progressUpdated": progress_updated,
        "progressPushed": progress_pushed,
        "highlightsAdded": highlights_added,
        "highlightsSkipped": highlights_skipped,
        "matchedBooks": matched_books,
    }))
}

#[allow(clippy::too_many_arguments)]
fn apply_koreader_meta(
    state: &SipState,
    meta: &KoreaderDocMeta,
    books: &[BookItem],
    existing_keys: &mut HashSet<(String, String)>,
    push_ctx: Option<(&Path, &str, u16)>,
    progress_updated: &mut usize,
    progress_pushed: &mut usize,
    highlights_added: &mut usize,
    highlights_skipped: &mut usize,
    matched_books: &mut Vec<String>,
) -> Result<()> {
    let matched = match_book_for_device(books, &meta.book_stem);
    let (source_id, source_title, source_author) = if let Some(book) = matched {
        if !matched_books.contains(&book.title) {
            matched_books.push(book.title.clone());
        }
        if let Some(dev_pct) = meta.percent_finished {
            if dev_pct > book.progress_fraction + 0.004 {
                let latest_ch = meta
                    .annotations
                    .last()
                    .map(|a| a.chapter.as_str())
                    .filter(|s| !s.is_empty());
                state
                    .book_db
                    .lock()
                    .update_book_synced_progress(&book.id, dev_pct, latest_ch)?;
                *progress_updated += 1;
            } else if book.progress_fraction > dev_pct + 0.004 {
                if let Some((priv_key, host, port)) = push_ctx {
                    if push_koreader_percent_ssh(
                        priv_key,
                        host,
                        port,
                        &meta.remote_lua_path,
                        book.progress_fraction,
                    )
                    .is_ok()
                    {
                        *progress_pushed += 1;
                    }
                }
            }
        }
        (book.id.clone(), book.title.clone(), book.author.clone())
    } else {
        if meta.annotations.is_empty() {
            return Ok(());
        }
        let fallback_title = if meta.book_stem.is_empty() {
            "KOReader 书籍".to_string()
        } else {
            meta.book_stem.clone()
        };
        (
            format!("koreader:{}", normalize_match_key(&fallback_title)),
            fallback_title,
            "KOReader".to_string(),
        )
    };

    let now = chrono::Utc::now().timestamp_millis();
    for (idx, ann) in meta.annotations.iter().enumerate() {
        let qk = normalize_quote_key(&ann.text);
        if qk.is_empty() {
            continue;
        }
        if !existing_keys.insert((source_id.clone(), qk)) {
            *highlights_skipped += 1;
            continue;
        }
        let color = map_koreader_color(&ann.color);
        let label = if !ann.chapter.is_empty() {
            format!("KOReader · {}", ann.chapter)
        } else {
            "KOReader 同步".to_string()
        };
        let item = HighlightItem {
            id: format!("hl:ko:{}:{}", now, idx),
            source_kind: "book".to_string(),
            source_id: source_id.clone(),
            source_title: source_title.clone(),
            source_author: source_author.clone(),
            source_url: format!("sip://book/{source_id}"),
            quote_orig: ann.text.clone(),
            quote_zh: String::new(),
            note: ann.note.trim().to_string(),
            time_label: label,
            timestamp_sec: None,
            created_at: now + idx as i64,
            color: color.to_string(),
            tags: Vec::new(),
            anchor_json: "{}".to_string(),
            position_order: idx as f64,
            external_id: format!("koreader:{source_id}:{idx}"),
            color_updated_at: 0,
        };
        state.rss_db.lock().insert_highlight(&item)?;
        *highlights_added += 1;
    }
    Ok(())
}

fn match_article_for_clipping<'a>(
    articles: &'a [crate::rss_db::RssArticle],
    clip_title: &str,
    quote_body: &str,
) -> Option<&'a crate::rss_db::RssArticle> {
    let target = normalize_match_key(clip_title);
    if !target.is_empty() {
        for a in articles {
            let at = normalize_match_key(&a.title);
            let azt = a.title_zh.as_deref().map(normalize_match_key).unwrap_or_default();
            if (!at.is_empty() && at == target) || (!azt.is_empty() && azt == target) {
                return Some(a);
            }
        }
        if target.chars().count() >= 5 {
            for a in articles {
                let at = normalize_match_key(&a.title);
                if !at.is_empty() && (at.contains(&target) || target.contains(&at)) {
                    return Some(a);
                }
            }
        }
    }
    // Digest fallback: search stored article body for distinctive quote slice
    let q_norm = normalize_quote_key(quote_body);
    let probe: String = q_norm.chars().take(28).collect();
    if probe.chars().count() >= 10 {
        for a in articles {
            let hay = normalize_quote_key(
                a.content_html
                    .as_deref()
                    .or(a.translation_md.as_deref())
                    .unwrap_or(&a.summary),
            );
            if hay.contains(&probe) {
                return Some(a);
            }
        }
    }
    None
}

pub fn import_clippings_text_with_articles(
    state: &SipState,
    file_name_hint: &str,
    raw: &str,
    books: &[BookItem],
    existing_keys: &mut HashSet<(String, String)>,
    highlights_added: &mut usize,
    highlights_skipped: &mut usize,
    matched_books: &mut Vec<String>,
    matched_articles: &mut Vec<String>,
) -> Result<()> {
    let entries = parse_kindle_any(file_name_hint, raw);
    // Attach standalone note entries to the preceding highlight of the same book/article
    let mut merged: Vec<(ClippingEntry, String)> = Vec::new();
    for entry in entries {
        if entry.is_note {
            if let Some((prev, prev_note)) = merged.last_mut() {
                if normalize_match_key(&prev.title) == normalize_match_key(&entry.title) {
                    if !prev_note.is_empty() {
                        prev_note.push('\n');
                    }
                    prev_note.push_str(&entry.body);
                    continue;
                }
            }
        }
        merged.push((entry, String::new()));
    }

    let articles = state
        .rss_db
        .lock()
        .list_articles(None, None, None, None, false, false, None, 1000)
        .unwrap_or_default();

    let now = chrono::Utc::now().timestamp_millis();
    let mut target_cache: HashMap<String, (String, String, String, String, String)> = HashMap::new();

    for (idx, (entry, note_text)) in merged.into_iter().enumerate() {
        let title_key = normalize_match_key(&entry.title);
        let qk = normalize_quote_key(&entry.body);
        if qk.is_empty() {
            continue;
        }

        let (source_kind, source_id, source_title, source_author, source_url) =
            if let Some(cached) = target_cache.get(&title_key) {
                cached.clone()
            } else if let Some(book) = match_book_for_device(books, &entry.title) {
                if !matched_books.contains(&book.title) {
                    matched_books.push(book.title.clone());
                }
                let val = (
                    "book".to_string(),
                    book.id.clone(),
                    book.title.clone(),
                    book.author.clone(),
                    format!("sip://book/{}", book.id),
                );
                target_cache.insert(title_key.clone(), val.clone());
                val
            } else if let Some(art) = match_article_for_clipping(&articles, &entry.title, &entry.body) {
                let kind = if art.origin == "obsidian" { "obsidian" } else { "article" };
                if !matched_articles.contains(&art.title) {
                    matched_articles.push(art.title.clone());
                }
                let val = (
                    kind.to_string(),
                    art.id.clone(),
                    art.title.clone(),
                    art.source_name.clone(),
                    art.link.clone(),
                );
                // Only cache article by title if title actually matched (digest titles map per quote)
                if normalize_match_key(&art.title) == title_key {
                    target_cache.insert(title_key.clone(), val.clone());
                }
                val
            } else {
                let id = format!("kindle:{title_key}");
                let val = (
                    "book".to_string(),
                    id.clone(),
                    entry.title.clone(),
                    if entry.author.is_empty() {
                        "Kindle".to_string()
                    } else {
                        entry.author.clone()
                    },
                    format!("sip://book/{id}"),
                );
                target_cache.insert(title_key.clone(), val.clone());
                val
            };

        if !existing_keys.insert((source_id.clone(), qk)) {
            *highlights_skipped += 1;
            continue;
        }
        let label = if entry.location.is_empty() {
            "Kindle Clippings".to_string()
        } else {
            format!("Kindle · {}", entry.location)
        };
        let color = if entry.color.trim().is_empty() {
            "amber".to_string()
        } else {
            entry.color.clone()
        };
        let anchor_json = json!({
            "quote": { "exact": entry.body },
            "origin": "kindle",
        })
        .to_string();
        let item = HighlightItem {
            id: format!("hl:kd:{}:{}", now, idx),
            source_kind,
            source_id: source_id.clone(),
            source_title,
            source_author,
            source_url,
            quote_orig: entry.body,
            quote_zh: String::new(),
            note: note_text.trim().to_string(),
            time_label: label,
            timestamp_sec: None,
            created_at: now + idx as i64,
            color,
            tags: Vec::new(),
            anchor_json,
            position_order: idx as f64,
            external_id: format!("kindle:{source_id}:{idx}"),
            color_updated_at: 0,
        };
        state.rss_db.lock().insert_highlight(&item)?;
        *highlights_added += 1;
    }
    Ok(())
}

fn import_clippings_text(
    state: &SipState,
    raw: &str,
    books: &[BookItem],
    existing_keys: &mut HashSet<(String, String)>,
    highlights_added: &mut usize,
    highlights_skipped: &mut usize,
    matched_books: &mut Vec<String>,
) -> Result<()> {
    let mut matched_articles = Vec::new();
    import_clippings_text_with_articles(
        state,
        "My Clippings.txt",
        raw,
        books,
        existing_keys,
        highlights_added,
        highlights_skipped,
        matched_books,
        &mut matched_articles,
    )
}

/// Pushes a single Sip book's progress fraction back to its KOReader `.sdr` metadata file via SSH.
pub fn kindle_sync_push_progress(state: &SipState, book_id: &str) -> Result<Value> {
    let book = state
        .book_db
        .lock()
        .get_book(book_id)?
        .ok_or_else(|| anyhow!("书籍不存在"))?;
    let cfg = kindle_get_config(state);
    let host = cfg
        .get("host")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("请先配对并填写 Kindle / KOReader IP 地址"))?;
    let mode = cfg.get("mode").and_then(Value::as_str).unwrap_or("koreader");
    if mode != "koreader" {
        return Err(anyhow!("进度回写目前仅支持 KOReader 模式（原生 Kindle 仅支持拉取 Clippings 批注）"));
    }
    let port = cfg.get("port").and_then(Value::as_u64).unwrap_or(2222) as u16;
    let remote_dir = cfg
        .get("remoteDir")
        .and_then(Value::as_str)
        .unwrap_or("/mnt/us/documents");
    let (priv_key, _) = ensure_kindle_ssh_key(state)?;

    let safe_dir = remote_dir.replace('\'', "'\\''");
    let list_out = run_ssh_command(
        &priv_key,
        host,
        port,
        &format!("find '{safe_dir}' -type f -path '*.sdr/metadata.*.lua' 2>/dev/null"),
    )?;

    let stem_key = normalize_match_key(
        Path::new(&book.file_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&book.file_name),
    );
    let title_key = normalize_match_key(&book.title);

    let target_lua = list_out.lines().map(str::trim).find(|p| {
        if p.is_empty() {
            return false;
        }
        let sdr = Path::new(p)
            .parent()
            .and_then(|d| d.file_name())
            .and_then(|n| n.to_str())
            .map(|n| n.strip_suffix(".sdr").unwrap_or(n))
            .unwrap_or("");
        let k = normalize_match_key(sdr);
        !k.is_empty() && (k == stem_key || k == title_key || k.contains(&title_key) || title_key.contains(&k))
    });

    let Some(lua_path) = target_lua else {
        return Err(anyhow!(
            "在 KOReader 设备上未找到《{}》对应的 .sdr 记录，请先在设备上打开过该书一次",
            book.title
        ));
    };

    push_koreader_percent_ssh(&priv_key, host, port, lua_path, book.progress_fraction)?;
    Ok(json!({
        "ok": true,
        "bookTitle": book.title,
        "progress": book.progress_fraction,
        "remoteLua": lua_path,
    }))
}

pub(crate) fn expand_tilde(path_str: &str) -> PathBuf {
    let trimmed = path_str.trim();
    if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_desktop_scans_nested_usb_annotations_without_following_links() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("documents");
        let folder = root.join("文学/图书.sdr");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("metadata.epub.lua"), "return {}").unwrap();
        std::fs::write(folder.join("other.lua"), "skip").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, root.join("loop")).unwrap();
        let mut files = Vec::new();
        collect_usb_koreader_luas(&root, &mut files);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].1, "return {}");
    }

    #[test]
    fn parses_koreader_lua_progress_and_annotations() {
        let lua = r#"
return {
    ["percent_finished"] = 0.625,
    ["annotations"] = {
        [1] = {
            ["chapter"] = "第三章 复利",
            ["color"] = "blue",
            ["datetime"] = "2026-11-10 21:05:12",
            ["note"] = "核心洞见：长期主义",
            ["text"] = "所有回报都来自复利，无论是财富、关系还是知识。",
        },
        [2] = {
            ["chapter"] = "第四章",
            ["color"] = "yellow",
            ["text"] = "Seek wealth, not money or \"status\".",
        },
    },
}
"#;
        let meta = parse_koreader_lua(lua, "/mnt/us/documents/纳瓦尔宝典.sdr/metadata.epub.lua");
        assert_eq!(meta.book_stem, "纳瓦尔宝典");
        assert!((meta.percent_finished.unwrap() - 0.625).abs() < 1e-6);
        assert_eq!(meta.annotations.len(), 2);
        assert_eq!(meta.annotations[0].note, "核心洞见：长期主义");
        assert_eq!(map_koreader_color(&meta.annotations[0].color), "sky");
        assert_eq!(
            meta.annotations[1].text,
            "Seek wealth, not money or \"status\"."
        );
    }

    #[test]
    fn parses_bilingual_kindle_clippings() {
        let raw = "\u{feff}纳瓦尔宝典 (埃里克·乔根森)\r\n\
- 您在位置 #412-415的标注 | 添加于 2026年11月1日星期日 下午10:12:00\r\n\r\n\
专长无法通过培训获得，只能通过追随真正的好奇心。\r\n\
==========\r\n\
纳瓦尔宝典 (埃里克·乔根森)\r\n\
- 您在位置 #415的笔记 | 添加于 2026年11月1日星期日 下午10:13:00\r\n\r\n\
对应个人杠杆的核心。\r\n\
==========\r\n\
The Almanack (Naval Ravikant)\r\n\
- Your Highlight on page 42 | Location 612-615 | Added on Monday\r\n\r\n\
Play long-term games with long-term people.\r\n\
==========\r\n";

        let list = parse_kindle_clippings(raw);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].title, "纳瓦尔宝典");
        assert_eq!(list[0].author, "埃里克·乔根森");
        assert!(!list[0].is_note);
        assert!(list[1].is_note);
        assert_eq!(list[2].title, "The Almanack");
        assert_eq!(list[2].author, "Naval Ravikant");
    }

    #[test]
    fn parses_kindle_notebook_html_with_colors_and_notes() {
        let html = r#"<!doctype html><html><body>
          <div class="bookTitle">Sip 精选文摘</div>
          <div class="authors">向阳乔木</div>
          <div class="noteHeading">Highlight (<span class="highlight_blue">blue</span>) - Location 42</div>
          <div class="noteText">A reading list is years of your attention.</div>
          <div class="noteHeading">Note - Location 42</div>
          <div class="noteText">Worth revisiting when building Sip.</div>
          <div class="noteHeading">Highlight (<span class="highlight_pink">pink</span>) - Location 88</div>
          <div class="noteText">Every article is archived in full.</div>
        </body></html>"#;

        let list = parse_kindle_any("notebook.html", html);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].title, "Sip 精选文摘");
        assert_eq!(list[0].author, "向阳乔木");
        assert_eq!(list[0].color, "sky");
        assert!(!list[0].is_note);
        assert!(list[1].is_note);
        assert_eq!(list[1].body, "Worth revisiting when building Sip.");
        assert_eq!(list[2].color, "rose");
    }
}
