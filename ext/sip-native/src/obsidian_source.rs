/**
 * [INPUT]: managed_highlights 读写可携带的双语划线。depends on notify, regex, sha2, hex, chrono, dirs, serde_json, rfd (Windows), state::SipState, rss_db::{RssArticle, HighlightItem}, obsidian_db::ObsidianSource, query_dsl
 * [OUTPUT]: 串行写回划线与剪藏附加信息。重复剪藏仅追加缺失的视频与封面。从本地正文恢复重复原句的位置。导入笔记保留原始状态字段并解析 video/cover/created frontmatter（优先按 created 或同日 mtime 排序，content_hash 升级为 md4:）与净化 Markdown 图片摘要。 只在用户添加时建议文件夹，预览仅访问文件名与修改时间。exports Obsidian vault auto-discovery, macOS/Windows native folder picker, cross-platform folder path normalization, Markdown/Frontmatter indexer, FSEvents watcher, non-destructive bidirectional write-back, and Omnivore-style conditional vault exporter
 * [POS]: Core local-first Obsidian & qiaomu-clipper integration engine in ext/sip-native
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::obsidian_db::ObsidianSource;
use crate::query_dsl::{estimate_reading_minutes, ParsedQuery};
use crate::rss_db::{HighlightItem, RssArticle};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, UNIX_EPOCH};

mod managed_highlights;
#[cfg(test)]
mod managed_tests;
use managed_highlights::strip_managed_block;

const EXPORT_START: &str = "<!-- sip:auto:start -->";
const EXPORT_END: &str = "<!-- sip:auto:end -->";

// 进程内同一篇剪藏可能同时收到批注与补视频。锁住读、改、换文件的完整过程。
// 先拿此锁，再读取划线快照。下载与网页提取在锁外完成。
static CLIP_WRITE: Mutex<()> = Mutex::new(());
static RECENT_SELF_WRITES: Lazy<Mutex<HashMap<PathBuf, Instant>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static VAULT_REVISION: AtomicU64 = AtomicU64::new(1);
static WATCHER_HANDLE: Lazy<Mutex<Option<RecommendedWatcher>>> = Lazy::new(|| Mutex::new(None));

static RE_INLINE_HL: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)==([^\n=]{1,2000}?)==|<mark(?:\s[^>]*)?>([^<]{1,2000})</mark>").unwrap());
static RE_WIKI_IMG: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"!\[\[([^\]|]+?)(?:\|[^\]]*)?\]\]").unwrap());
static RE_MD_IMG: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"!\[([^\]]*)\]\(([^)\s]+)(?:\s+[^)]*)?\)").unwrap());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredVault {
    pub name: String,
    pub path: String,
    pub suggested_folders: Vec<SuggestedFolder>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuggestedFolder {
    pub name: String,
    pub path: String,
    pub md_count: usize,
    pub sample: Option<String>,
}

#[derive(Default, Debug)]
struct ParsedFrontmatter {
    title: Option<String>,
    author: Option<String>,
    source_url: Option<String>,
    cover: Option<String>,
    video: Option<String>,
    created: Option<String>,
    published: Option<String>,
    tags: Vec<String>,
    sip_labels: Vec<String>,
    sip_status: Option<String>,
    sip_read: Option<bool>,
    sip_note: Option<String>,
}

pub fn current_vault_revision() -> u64 {
    VAULT_REVISION.load(Ordering::Relaxed)
}

pub fn bump_vault_revision() {
    VAULT_REVISION.fetch_add(1, Ordering::Relaxed);
}

fn mark_self_write(path: &Path) {
    let mut map = RECENT_SELF_WRITES.lock();
    let now = Instant::now();
    map.retain(|_, t| now.duration_since(*t) < Duration::from_secs(5));
    let key = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    map.insert(key, now);
}

fn is_recent_self_write(path: &Path) -> bool {
    let map = RECENT_SELF_WRITES.lock();
    let key = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    map.get(&key)
        .is_some_and(|t| Instant::now().duration_since(*t) < Duration::from_secs(3))
}

fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    hex::encode(h.finalize())
}

pub fn discover_obsidian_vaults() -> Vec<DiscoveredVault> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(cfg_dir) = dirs::config_dir() {
        let obs_json = cfg_dir.join("obsidian").join("obsidian.json");
        if let Ok(raw) = std::fs::read_to_string(&obs_json) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if let Some(vaults) = val.get("vaults").and_then(Value::as_object) {
                    for (_id, entry) in vaults {
                        if let Some(p) = entry.get("path").and_then(Value::as_str) {
                            let pb = PathBuf::from(p);
                            if pb.is_dir() && !candidates.contains(&pb) {
                                candidates.push(pb);
                            }
                        }
                    }
                }
            }
        }
    }

    candidates.into_iter().map(suggest_folders).collect()
}

fn suggest_folders(vault: PathBuf) -> DiscoveredVault {
    let mut folders = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&vault) {
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || matches!(name.as_str(), "attachments" | "assets")
                || !ent.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let lower = name.to_lowercase();
            let priority = if lower.contains("clip") || name.contains("剪藏") {
                0
            } else if matches!(lower.as_str(), "readlater" | "read later" | "inbox" | "articles" | "reading" | "稍后阅读" | "收集箱" | "读书笔记" | "文章") {
                1
            } else { 2 };
            folders.push((priority, name, ent.path()));
        }
    }
    folders.sort();
    let mut suggested_folders = Vec::new();
    for (priority, name, path) in folders {
        let (md_count, sample) = inspect_folder(&path, true, 501, true);
        if md_count > 0 || priority == 0 {
            suggested_folders.push(SuggestedFolder {
                name, path: path.to_string_lossy().into_owned(), md_count, sample,
            });
            if suggested_folders.len() >= 8 { break; }
        }
    }
    DiscoveredVault {
        name: vault.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        path: vault.to_string_lossy().into_owned(),
        suggested_folders,
    }
}

/// Normalizes a folder path for storage and UI display:
/// - Strips Windows verbatim prefixes (`\\?\UNC\...` -> `\\...`, `\\?\C:\...` -> `C:\...`)
/// - Strips trailing `/` or `\` except for Unix root (`/`) and Windows drive roots (`C:\`)
pub(crate) fn normalize_folder_path(path: &Path) -> String {
    normalize_folder_path_str(&path.to_string_lossy())
}

pub(crate) fn normalize_folder_path_str(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if let Some(unc) = s.strip_prefix(r"\\?\UNC\") {
        s = format!(r"\\{unc}");
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        s = rest.to_string();
    }
    while s.len() > 1 && (s.ends_with('/') || s.ends_with('\\')) {
        // Preserve Windows drive root such as `C:\` or `C:/`
        if s.len() == 3 && s.as_bytes()[1] == b':' {
            break;
        }
        s.pop();
    }
    s
}

pub fn pick_local_folder(prompt: &str) -> Result<Option<String>> {
    #[cfg(target_os = "macos")]
    {
        let script = r#"on run argv
activate
return POSIX path of (choose folder with prompt (item 1 of argv))
end run"#;
        let out = std::process::Command::new("/usr/bin/osascript")
            .arg("-e")
            .arg(script)
            .arg(prompt)
            .output()?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            if stderr.contains("-128") || stderr.contains("canceled") || stderr.contains("cancelled") {
                return Ok(None);
            }
            return Err(anyhow!("打开文件夹选择器失败：{}", stderr.trim()));
        }
        let path = normalize_folder_path_str(&String::from_utf8_lossy(&out.stdout));
        if path.is_empty() {
            Ok(None)
        } else {
            Ok(Some(path))
        }
    }
    #[cfg(target_os = "windows")]
    {
        // Run IFileOpenDialog on a dedicated OS thread so COM STA initialization never collides with Tokio/MTA threads.
        let title = prompt.to_string();
        let picked = std::thread::spawn(move || {
            rfd::FileDialog::new()
                .set_title(&title)
                .pick_folder()
        })
        .join()
        .map_err(|_| anyhow!("打开文件夹选择器失败"))?;
        Ok(picked.map(|p| normalize_folder_path(&p)).filter(|s| !s.is_empty()))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = prompt;
        Err(anyhow!("当前系统暂不支持原生文件夹选择器"))
    }
}

pub fn detect_vault_root(folder: &Path) -> String {
    let mut cur = Some(folder);
    while let Some(dir) = cur {
        if dir.join(".obsidian").is_dir() {
            return dir.to_string_lossy().to_string();
        }
        cur = dir.parent();
    }
    folder.to_string_lossy().to_string()
}

fn inspect_folder(dir: &Path, recursive: bool, cap: usize, preview: bool) -> (usize, Option<String>) {
    let mut sample = None;
    let mut latest = None;
    let mut total = 0usize;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&cur) else {
            continue;
        };
        for ent in rd.flatten() {
            let p = ent.path();
            let name = ent.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            if !ent.file_type().is_ok_and(|t| t.is_dir() || t.is_file()) { continue; }
            if p.is_dir() {
                if recursive {
                    stack.push(p);
                }
            } else if p
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("md"))
            {
                total += 1;
                if total >= cap {
                    return (total, sample);
                }
                if preview {
                    let modified = ent.metadata().and_then(|m| m.modified()).ok();
                    if sample.is_none() || modified > latest {
                        latest = modified;
                        sample = p.file_stem().map(|s| s.to_string_lossy().into_owned());
                    }
                }
            }
        }
    }
    (total, sample)
}

fn collect_md_files(dir: &Path, recursive: bool) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&cur) else {
            continue;
        };
        for ent in rd.flatten() {
            let p = ent.path();
            let name = ent.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || name == ".obsidian" || name == ".trash" {
                continue;
            }
            if !ent.file_type().is_ok_and(|t| t.is_dir() || t.is_file()) { continue; }
            if p.is_dir() {
                if recursive {
                    stack.push(p);
                }
            } else if p
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("md"))
            {
                files.push(p);
            }
        }
    }
    files.sort();
    files
}

fn split_frontmatter(raw: &str) -> (Option<&str>, &str) {
    let trimmed = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    if let Some(rest) = trimmed.strip_prefix("---\n").or_else(|| trimmed.strip_prefix("---\r\n")) {
        if let Some(end) = rest.find("\n---\n") {
            return (Some(&rest[..end]), &rest[end + 5..]);
        }
        if let Some(end) = rest.find("\r\n---\r\n") {
            return (Some(&rest[..end]), &rest[end + 7..]);
        }
        if let Some(end) = rest.find("\n---") {
            let after = &rest[end + 4..];
            if after.is_empty() || after.starts_with('\n') || after.starts_with('\r') {
                return (Some(&rest[..end]), after.trim_start_matches(['\r', '\n']));
            }
        }
    }
    (None, trimmed)
}

fn unquote_yaml(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        t[1..t.len() - 1].replace("\\\"", "\"").trim().to_string()
    } else {
        t.to_string()
    }
}

fn parse_yaml_list_inline(val: &str) -> Vec<String> {
    let t = val.trim();
    if t.starts_with('[') && t.ends_with(']') {
        t[1..t.len() - 1]
            .split(',')
            .map(unquote_yaml)
            .map(|s| s.trim_start_matches('#').to_string())
            .filter(|s| !s.is_empty())
            .collect()
    } else {
        t.split(',')
            .map(unquote_yaml)
            .map(|s| s.trim_start_matches('#').to_string())
            .filter(|s| !s.is_empty())
            .collect()
    }
}

fn parse_frontmatter(yaml: &str) -> ParsedFrontmatter {
    let mut fm = ParsedFrontmatter::default();
    let mut active_list: Option<&str> = None;
    for raw_line in yaml.lines() {
        let line = raw_line.trim_end();
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if (line.starts_with("  - ") || line.starts_with("- ") || line.starts_with("\t- "))
            && active_list.is_some()
        {
            let item = unquote_yaml(trimmed.trim_start_matches('-').trim())
                .trim_start_matches('#')
                .to_string();
            if !item.is_empty() {
                match active_list {
                    Some("tags") => fm.tags.push(item),
                    Some("sip_labels") => fm.sip_labels.push(item),
                    _ => {}
                }
            }
            continue;
        }
        active_list = None;
        let Some((k, v)) = trimmed.split_once(':') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        match key.as_str() {
            "title" => {
                let s = unquote_yaml(val);
                if !s.is_empty() {
                    fm.title = Some(s);
                }
            }
            "author" | "authors" | "creator" => {
                let s = unquote_yaml(val).replace("[[", "").replace("]]", "");
                if !s.is_empty() {
                    fm.author = Some(s);
                }
            }
            "source" | "url" | "source_url" | "link" | "site" => {
                let s = unquote_yaml(val);
                if s.starts_with("http://") || s.starts_with("https://") {
                    if fm.source_url.is_none() {
                        fm.source_url = Some(s);
                    }
                }
            }
            "cover" | "image" | "banner" | "thumbnail" => {
                let s = unquote_yaml(val);
                if !s.is_empty() && fm.cover.is_none() {
                    fm.cover = Some(s);
                }
            }
            "video" | "video_url" => {
                let s = unquote_yaml(val);
                if !s.is_empty() && fm.video.is_none() {
                    fm.video = Some(s);
                }
            }
            "created" | "saved_date" => {
                let s = unquote_yaml(val);
                if !s.is_empty() && fm.created.is_none() {
                    fm.created = Some(s);
                }
            }
            "published" | "date" => {
                let s = unquote_yaml(val);
                if !s.is_empty() && fm.published.is_none() {
                    fm.published = Some(s);
                }
            }
            "tags" | "tag" => {
                if val.is_empty() {
                    active_list = Some("tags");
                } else {
                    fm.tags.extend(parse_yaml_list_inline(val));
                }
            }
            "sip_labels" | "labels" => {
                if val.is_empty() {
                    active_list = Some("sip_labels");
                } else {
                    fm.sip_labels.extend(parse_yaml_list_inline(val));
                }
            }
            "sip_status" => {
                let s = unquote_yaml(val).to_ascii_lowercase();
                if !s.is_empty() {
                    fm.sip_status = Some(s);
                }
            }
            "sip_read" => {
                let s = unquote_yaml(val).to_ascii_lowercase();
                if s == "true" || s == "1" {
                    fm.sip_read = Some(true);
                } else if s == "false" || s == "0" {
                    fm.sip_read = Some(false);
                }
            }
            "sip_note" => {
                let s = unquote_yaml(val);
                if !s.is_empty() {
                    fm.sip_note = Some(s);
                }
            }
            _ => {}
        }
    }
    fm
}

fn resolve_local_image(raw_target: &str, note_path: &Path, vault_root: &Path) -> Option<PathBuf> {
    let target = raw_target.trim().trim_matches('"').trim_matches('\'');
    if target.is_empty()
        || target.starts_with("http://")
        || target.starts_with("https://")
        || target.starts_with("data:")
    {
        return None;
    }
    let decoded = urlencoding::decode(target).unwrap_or_else(|_| target.into());
    let rel = Path::new(decoded.as_ref());
    if rel.is_absolute() && rel.is_file() {
        return Some(rel.to_path_buf());
    }
    let parent = note_path.parent().unwrap_or(vault_root);
    let direct_candidates = [
        parent.join(rel),
        vault_root.join(rel),
        parent.join("attachments").join(rel),
        vault_root.join("attachments").join(rel),
        parent.join("assets").join(rel),
        vault_root.join("assets").join(rel),
        vault_root.join("images").join(rel),
        vault_root.join("Assets").join(rel),
        vault_root.join("Attachments").join(rel),
    ];
    for cand in direct_candidates {
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

fn rewrite_obsidian_images(
    md: &str,
    note_path: &Path,
    vault_root: &Path,
    server_base: &str,
    server_token: &str,
) -> (String, Option<String>) {
    let mut first_img: Option<String> = None;
    let step1 = RE_WIKI_IMG.replace_all(md, |caps: &regex::Captures| {
        let target = caps.get(1).map(|m| m.as_str()).unwrap_or("").trim();
        let lower = target.to_ascii_lowercase();
        let is_img = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".avif"]
            .iter()
            .any(|ext| lower.ends_with(ext));
        if !is_img {
            return caps.get(0).map(|m| m.as_str()).unwrap_or("").to_string();
        }
        if let Some(resolved) = resolve_local_image(target, note_path, vault_root) {
            let url = format!(
                "{server_base}/vault-asset?path={}&token={server_token}",
                urlencoding::encode(&resolved.to_string_lossy())
            );
            if first_img.is_none() {
                first_img = Some(url.clone());
            }
            let alt = Path::new(target)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("image");
            format!("![{alt}]({url})")
        } else {
            caps.get(0).map(|m| m.as_str()).unwrap_or("").to_string()
        }
    });

    let step2 = RE_MD_IMG.replace_all(&step1, |caps: &regex::Captures| {
        let alt = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let target = caps.get(2).map(|m| m.as_str()).unwrap_or("");
        if target.starts_with("http://") || target.starts_with("https://") {
            if first_img.is_none() {
                first_img = Some(target.to_string());
            }
            return caps.get(0).map(|m| m.as_str()).unwrap_or("").to_string();
        }
        if let Some(resolved) = resolve_local_image(target, note_path, vault_root) {
            let url = format!(
                "{server_base}/vault-asset?path={}&token={server_token}",
                urlencoding::encode(&resolved.to_string_lossy())
            );
            if first_img.is_none() {
                first_img = Some(url.clone());
            }
            format!("![{alt}]({url})")
        } else {
            caps.get(0).map(|m| m.as_str()).unwrap_or("").to_string()
        }
    });

    (step2.into_owned(), first_img)
}

fn build_w3c_anchor_json(full_text: &str, start_byte: usize, end_byte: usize, exact: &str) -> String {
    let prefix: String = full_text[..start_byte]
        .chars()
        .rev()
        .take(32)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let suffix: String = full_text[end_byte..].chars().take(32).collect();
    json!({
        "schema": "w3c-web-annotation-v1",
        "selectors": [
            { "type": "TextQuoteSelector", "exact": exact, "prefix": prefix, "suffix": suffix },
            { "type": "TextPositionSelector", "start": start_byte, "end": end_byte }
        ]
    })
    .to_string()
}

fn summarize_markdown(md: &str, max_chars: usize) -> String {
    static RE_LINKED_IMG: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"\[!\[[^\]]*\]\([^)]+\)\]\([^)]+\)").unwrap());
    static RE_INLINE_IMG: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"!\[[^\]]*\]\([^)]+\)").unwrap());
    static RE_WIKI_EMBED: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"!\[\[[^\]]+\]\]").unwrap());

    let mut out = String::new();
    for line in md.lines() {
        let t = line.trim();
        if t.is_empty()
            || t.starts_with('#')
            || t.starts_with("![")
            || t.starts_with("```")
            || t.starts_with("---")
            || t.starts_with("<!--")
        {
            continue;
        }
        let s1 = RE_LINKED_IMG.replace_all(t, "");
        let s2 = RE_INLINE_IMG.replace_all(&s1, "");
        let s3 = RE_WIKI_EMBED.replace_all(&s2, "");
        let stripped = s3.trim();
        if stripped.is_empty() {
            continue;
        }
        let clean = stripped
            .replace("==", "")
            .replace("**", "")
            .replace("__", "")
            .replace("[[", "")
            .replace("]]", "");
        let clean_trimmed = clean.trim_start_matches(['>', '-', '*', ' ']).trim();
        if clean_trimmed.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(clean_trimmed);
        if out.chars().count() >= max_chars {
            break;
        }
    }
    let trimmed: String = out.chars().take(max_chars).collect();
    trimmed.trim().to_string()
}

fn parse_date_ts_secs(date_str: Option<&str>, fallback_secs: i64) -> i64 {
    let Some(raw) = date_str.map(str::trim).filter(|s| !s.is_empty()) else {
        return fallback_secs;
    };
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(raw) {
        return dt.timestamp();
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S") {
        return ndt.and_utc().timestamp();
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M") {
        return ndt.and_utc().timestamp();
    }
    if let Ok(nd) = chrono::NaiveDate::parse_from_str(&raw.chars().take(10).collect::<String>(), "%Y-%m-%d") {
        if let Some(ndt) = nd.and_hms_opt(12, 0, 0) {
            let noon_ts = ndt.and_utc().timestamp();
            // For date-only stamps matching the file's mtime calendar window (±36h across timezones),
            // keep exact mtime so multiple clips created on the same day sort accurately to the second.
            if (fallback_secs - noon_ts).abs() <= 36 * 3600 {
                return fallback_secs;
            }
            return noon_ts;
        }
    }
    fallback_secs
}

fn extract_inline_highlights(
    body_md: &str,
    article_id: &str,
    title: &str,
    author: &str,
    source_url: &str,
    now_ms: i64,
) -> Vec<HighlightItem> {
    let mut out = Vec::new();
    for (idx, cap) in RE_INLINE_HL.captures_iter(body_md).enumerate() {
        let Some(m) = cap.get(0) else { continue };
        let exact = cap.get(1).or_else(|| cap.get(2)).map(|c| c.as_str()).unwrap_or("").trim();
        if exact.len() < 2 {
            continue;
        }
        let hash = &sha256_hex(&format!("{article_id}|inline|{exact}"))[..16];
        let ext_id = format!("obs_inline:{article_id}:{hash}");
        let anchor_json = build_w3c_anchor_json(body_md, m.start(), m.end(), exact);
        out.push(HighlightItem {
            id: format!("hl:obs:{hash}"),
            source_kind: "obsidian".to_string(),
            source_id: article_id.to_string(),
            source_title: title.to_string(),
            source_author: author.to_string(),
            source_url: source_url.to_string(),
            quote_orig: exact.to_string(),
            quote_zh: String::new(),
            note: String::new(),
            time_label: "原文划线".to_string(),
            timestamp_sec: None,
            created_at: now_ms + idx as i64,
            color: "amber".to_string(),
            tags: Vec::new(),
            anchor_json,
            position_order: m.start() as f64,
            external_id: ext_id,
            color_updated_at: 0,
        });
    }
    out
}

pub fn index_single_markdown_file(
    state: &SipState,
    source: &ObsidianSource,
    file_path: &Path,
) -> Result<Option<String>> {
    let raw = match std::fs::read_to_string(file_path) {
        Ok(s) => s,
        Err(_) => return Ok(None),
    };
    let abs_str = file_path.to_string_lossy().to_string();
    let article_id = obsidian_article_id_for_path(file_path);
    if state.rss_db.lock().is_article_tombstoned(&article_id) {
        return Ok(None);
    }
    let content_hash = format!("md4:{}", sha256_hex(&raw));

    // Skip unchanged files for instant incremental scans
    if state
        .rss_db
        .lock()
        .get_article_content_hash(&article_id)
        .as_deref()
        == Some(content_hash.as_str())
    {
        return Ok(Some(article_id));
    }

    let mtime_secs = std::fs::metadata(file_path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or_else(|| chrono::Utc::now().timestamp());

    let (fm_raw, body_raw) = split_frontmatter(&raw);
    let fm = fm_raw.map(parse_frontmatter).unwrap_or_default();
    let (clean_body, managed_block) = strip_managed_block(body_raw);

    let file_stem = file_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名笔记")
        .to_string();
    let title = fm
        .title
        .clone()
        .or_else(|| {
            clean_body
                .lines()
                .find_map(|l| l.trim().strip_prefix("# ").map(|s| s.trim().to_string()))
        })
        .unwrap_or(file_stem);

    let vault_root = if source.vault_root.is_empty() {
        PathBuf::from(&source.folder_path)
    } else {
        PathBuf::from(&source.vault_root)
    };
    let (rendered_md, first_img) = rewrite_obsidian_images(
        &clean_body,
        file_path,
        &vault_root,
        &state.book_server.base_url(),
        &state.book_server.token,
    );
    let cover_img = fm
        .cover
        .as_deref()
        .and_then(|c| {
            if c.starts_with("http://") || c.starts_with("https://") {
                Some(c.to_string())
            } else {
                resolve_local_image(c, file_path, &vault_root).map(|p| {
                    format!(
                        "{}/vault-asset?path={}&token={}",
                        state.book_server.base_url(),
                        urlencoding::encode(&p.to_string_lossy()),
                        state.book_server.token
                    )
                })
            }
        })
        .or_else(|| fm.video.is_none().then_some(first_img).flatten());

    let video_url = fm.video.as_deref().and_then(|v| {
        if v.starts_with("http://") || v.starts_with("https://") {
            Some(v.to_string())
        } else {
            resolve_local_image(v, file_path, &vault_root).map(|p| {
                let fname = p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("video.mp4");
                format!(
                    "{}/vault-asset/{}?path={}&token={}",
                    state.book_server.base_url(),
                    urlencoding::encode(fname),
                    urlencoding::encode(&p.to_string_lossy()),
                    state.book_server.token
                )
            })
        }
    });

    let author = fm
        .author
        .clone()
        .unwrap_or_else(|| source.name.clone());
    let link = fm
        .source_url
        .clone()
        .unwrap_or_else(|| format!("obsidian://open?path={}", urlencoding::encode(&abs_str)));

    let sort_date = fm.created.as_deref().or(fm.published.as_deref());
    let published_ts = parse_date_ts_secs(sort_date, mtime_secs);
    let summary = summarize_markdown(&RE_INLINE_HL.replace_all(&clean_body, "$1$2"), 220);
    let reading_minutes = estimate_reading_minutes(&clean_body);

    let mut labels = fm.tags.clone();
    labels.extend(fm.sip_labels.clone());
    labels.sort();
    labels.dedup_by(|a, b| a.eq_ignore_ascii_case(b));

    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut extracted_hl =
        extract_inline_highlights(&clean_body, &article_id, &title, &author, &link, now_ms);
    let mut managed_doc_note: Option<String> = None;
    if let Some(block) = managed_block {
        let (dn, m_hls) = managed_highlights::parse(
            &block,
            &clean_body,
            &article_id,
            &title,
            &author,
            &link,
            now_ms,
        );
        managed_doc_note = dn;
        extracted_hl.extend(m_hls);
    }
    let doc_note = fm.sip_note.or(managed_doc_note);

    // 阅读器已显示标题。保留首段不同的小标题和原文件中的标题。
    let start = rendered_md.trim_start();
    let body = match start.split_once('\n') {
        Some((line, rest)) if line.strip_prefix("# ").map(str::trim) == Some(title.as_str()) => rest.trim_start(),
        _ => &rendered_md,
    };
    let display_md = RE_INLINE_HL.replace_all(body, "$1$2").into_owned();

    let article = RssArticle {
        id: article_id.clone(),
        source_id: source.id.clone(),
        source_name: source.name.clone(),
        origin: "obsidian".to_string(),
        title,
        title_zh: None,
        summary,
        link,
        image: cover_img,
        audio_url: None,
        video_url,
        published: fm.published.clone(),
        published_ts,
        content_html: Some(display_md),
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: fm.sip_read.unwrap_or(false),
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: Some(abs_str.clone()),
        labels: labels.clone(),
        doc_note: doc_note.clone(),
        triage_status: fm.sip_status.clone().unwrap_or_default(),
        reading_minutes,
        highlight_count: extracted_hl.len() as i64,
        social_meta_json: None,
    };

    {
        let mut db = state.rss_db.lock();
        db.upsert_articles(&[article])?;
        db.upsert_article_meta(
            &article_id,
            Some(&abs_str),
            Some(&labels),
            doc_note.as_deref(),
            fm.sip_status.as_deref(),
            Some(reading_minutes),
            Some(&content_hash),
        )?;
        if let Some(r) = fm.sip_read {
            let _ = db.set_read(&article_id, r);
        }
        for hl in &extracted_hl {
            let _ = db.upsert_external_highlight(hl);
        }
    }

    Ok(Some(article_id))
}

pub fn scan_obsidian_source(state: &SipState, source_id: &str) -> Result<Value> {
    let source = state
        .rss_db
        .lock()
        .get_obsidian_source(source_id)?
        .ok_or_else(|| anyhow!("未找到对应的 Obsidian 文件夹源"))?;
    let folder = PathBuf::from(&source.folder_path);
    if !folder.is_dir() {
        return Err(anyhow!("文件夹不存在或无法访问：{}", source.folder_path));
    }

    let files = collect_md_files(&folder, source.recursive);
    let mut keep_ids = Vec::with_capacity(files.len());
    for f in &files {
        if let Ok(Some(id)) = index_single_markdown_file(state, &source, f) {
            keep_ids.push(id);
        }
    }

    let removed = {
        let db = state.rss_db.lock();
        let rem = db.prune_missing_obsidian_docs(&source.id, &keep_ids)?;
        db.update_obsidian_source_stats(&source.id, keep_ids.len() as i64)?;
        rem
    };

    refresh_allowed_vault_roots(state);
    bump_vault_revision();
    Ok(json!({
        "sourceId": source.id,
        "indexed": keep_ids.len(),
        "removed": removed,
        "revision": current_vault_revision(),
    }))
}

pub fn scan_all_obsidian_sources(state: &SipState) -> Result<usize> {
    let sources = state.rss_db.lock().list_obsidian_sources()?;
    let mut total = 0usize;
    for s in sources {
        if !s.enabled {
            continue;
        }
        if let Ok(v) = scan_obsidian_source(state, &s.id) {
            total += v.get("indexed").and_then(Value::as_u64).unwrap_or(0) as usize;
        }
    }
    Ok(total)
}

pub fn refresh_allowed_vault_roots(state: &SipState) {
    let roots = state.rss_db.lock().list_obsidian_allowed_roots();
    state.book_server.set_vault_roots(roots);
}

pub fn start_or_refresh_watcher(state: Arc<SipState>) {
    refresh_allowed_vault_roots(&state);
    let sources = state.rss_db.lock().list_obsidian_sources().unwrap_or_default();
    let enabled_sources: Vec<ObsidianSource> = sources
        .into_iter()
        .filter(|s| s.enabled && Path::new(&s.folder_path).is_dir())
        .collect();

    if enabled_sources.is_empty() {
        *WATCHER_HANDLE.lock() = None;
        return;
    }

    let state_cb = Arc::clone(&state);
    let sources_cb = enabled_sources.clone();
    let watcher_res = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        if !matches!(
            event.kind,
            EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
        ) {
            return;
        }
        let md_paths: Vec<PathBuf> = event
            .paths
            .into_iter()
            .filter(|p| {
                p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("md"))
            })
            .filter(|p| !is_recent_self_write(p))
            .collect();
        if md_paths.is_empty() {
            return;
        }
        for path in md_paths {
            let matching_source = sources_cb.iter().find(|s| {
                let root = Path::new(&s.folder_path);
                if s.recursive {
                    path.starts_with(root)
                } else {
                    path.parent() == Some(root)
                }
            });
            let Some(src) = matching_source else { continue };
            let Ok(relative) = path.strip_prefix(&src.folder_path) else { continue };
            if relative.iter().any(|s| s.to_string_lossy().starts_with('.')) || path.is_symlink() { continue; }
            if path.is_file() {
                let _ = index_single_markdown_file(&state_cb, src, &path);
                let count = inspect_folder(Path::new(&src.folder_path), src.recursive, usize::MAX, false).0;
                let _ = state_cb
                    .rss_db
                    .lock()
                    .update_obsidian_source_stats(&src.id, count as i64);
                bump_vault_revision();
            } else {
                // File removed or renamed away → rescan source
                let _ = scan_obsidian_source(&state_cb, &src.id);
            }
        }
    });

    if let Ok(mut watcher) = watcher_res {
        for s in &enabled_sources {
            let mode = if s.recursive {
                RecursiveMode::Recursive
            } else {
                RecursiveMode::NonRecursive
            };
            let _ = watcher.watch(Path::new(&s.folder_path), mode);
        }
        *WATCHER_HANDLE.lock() = Some(watcher);
    }
}

pub(crate) fn obsidian_article_id_for_path(file_path: &Path) -> String {
    let abs_str = file_path.to_string_lossy();
    format!("obsdoc:{}", &sha256_hex(&abs_str)[..20])
}

/// Non-destructive atomic write-back of Sip highlights, docNote, labels, and read status into an Obsidian `.md` file.
pub fn writeback_article_to_obsidian(state: &SipState, article_id: &str) -> Result<bool> {
    let _write = CLIP_WRITE.lock();
    let (article, source, hls) = {
        let db = state.rss_db.lock();
        let Some(art) = db.get_article(article_id)? else {
            return Ok(false);
        };
        if art.origin != "obsidian" {
            return Ok(false);
        }
        let Some(src) = db.get_obsidian_source(&art.source_id)? else {
            return Ok(false);
        };
        if src.writeback_mode == "readonly" {
            return Ok(false);
        }
        let hls = db.list_highlights_for_source(&art.id)?;
        (art, src, hls)
    };
    let _ = source;
    let Some(path_str) = article.local_path.as_deref() else {
        return Ok(false);
    };
    let path = PathBuf::from(path_str);
    if !path.is_file() {
        return Ok(false);
    }

    let raw = std::fs::read_to_string(&path)?;
    let updated = apply_non_destructive_writeback(&raw, &article, &hls);
    if updated == raw {
        return Ok(false);
    }

    mark_self_write(&path);
    atomic_write_text(&path, &updated)?;
    let new_hash = format!("md2:{}", sha256_hex(&updated));
    let _ = state.rss_db.lock().upsert_article_meta(
        &article.id,
        None,
        None,
        None,
        None,
        None,
        Some(&new_hash),
    );
    bump_vault_revision();
    Ok(true)
}

fn strip_color_prefix(note: &str) -> (&'static str, String) {
    crate::rss_db::clean_highlight_color_and_note("", note)
}

fn upsert_sip_frontmatter(raw: &str, article: &RssArticle) -> String {
    let (fm_opt, body) = split_frontmatter(raw);
    let now_day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let status = if !article.triage_status.is_empty() {
        article.triage_status.as_str()
    } else if article.is_read {
        "archive"
    } else {
        "inbox"
    };
    let labels_yaml = format!(
        "[{}]",
        article
            .labels
            .iter()
            .map(|l| format!("\"{}\"", l.replace('"', "\\\"")))
            .collect::<Vec<_>>()
            .join(", ")
    );

    let mut lines: Vec<String> = Vec::new();
    if let Some(fm) = fm_opt {
        for line in fm.lines() {
            let low = line.trim().to_ascii_lowercase();
            if low.starts_with("sip_status:")
                || low.starts_with("sip_read:")
                || low.starts_with("sip_labels:")
                || low.starts_with("sip_updated:")
            {
                continue;
            }
            lines.push(line.to_string());
        }
    }
    lines.push(format!("sip_status: {status}"));
    lines.push(format!("sip_read: {}", if article.is_read { "true" } else { "false" }));
    if !article.labels.is_empty() {
        lines.push(format!("sip_labels: {labels_yaml}"));
    }
    lines.push(format!("sip_updated: {now_day}"));

    format!("---\n{}\n---\n{}", lines.join("\n"), body)
}

fn apply_non_destructive_writeback(
    raw: &str,
    article: &RssArticle,
    hls: &[HighlightItem],
) -> String {
    let with_fm = upsert_sip_frontmatter(raw, article);
    let (clean_body_with_fm, _old_block) = strip_managed_block(&with_fm);
    let (_, body) = split_frontmatter(&clean_body_with_fm);
    let managed = managed_highlights::render(article, hls, body);
    if managed.is_empty() {
        format!("{}\n", clean_body_with_fm.trim_end())
    } else {
        format!("{}\n\n{}\n", clean_body_with_fm.trim_end(), managed)
    }
}

// 旧版已保存正文时，仅追加缺失的媒体字段。保留读者手改的内容、换行和本地附件。
pub(crate) fn backfill_clip_media(
    path: &Path,
    article: &crate::readability::ExtractedArticle,
) -> Result<()> {
    let Some(video) = article.video_url.as_deref() else { return Ok(()) };
    let _write = CLIP_WRITE.lock();
    let raw = std::fs::read_to_string(path)?;
    let (Some(yaml), _) = split_frontmatter(&raw) else { return Ok(()) };
    let fm = parse_frontmatter(yaml);
    let Some(source) = fm.source_url else { return Ok(()) };
    if crate::knowledge::normalize_match_url(&source) != crate::knowledge::normalize_match_url(&article.url)
        || fm.video.as_deref().is_some_and(|saved| saved != video)
    {
        return Ok(());
    }
    let newline = if raw.starts_with("---\r\n") || raw.starts_with("\u{feff}---\r\n") { "\r\n" } else { "\n" };
    let mut fields = String::new();
    if fm.video.is_none() {
        fields.push_str(&format!("{newline}video: {}", serde_json::to_string(video)?));
    }
    if fm.cover.is_none() && let Some(cover) = article.lead_image.as_deref() {
        fields.push_str(&format!("{newline}cover: {}", serde_json::to_string(cover)?));
    }
    if !fields.is_empty() && std::fs::read_to_string(path)? == raw {
        let offset = raw.find('\n').unwrap() + 1 + yaml.len();
        let mut updated = raw;
        updated.insert_str(offset, &fields);
        atomic_write_text(path, &updated)?;
    }
    Ok(())
}

// 后台媒体本地化完成后，仅原子替换匹配的远程 video/cover/图片地址，保留读者手改正文与托管划线块。
pub(crate) fn patch_clip_localized_media(
    path: &Path,
    expected_source_url: &str,
    body_replacements: &[(String, String)],
    local_video: Option<&str>,
    local_cover: Option<&str>,
) -> Result<bool> {
    let _write = CLIP_WRITE.lock();
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Ok(false);
    };
    let (Some(yaml), _) = split_frontmatter(&raw) else {
        return Ok(false);
    };
    let fm = parse_frontmatter(yaml);
    let Some(source) = fm.source_url else {
        return Ok(false);
    };
    if crate::knowledge::normalize_match_url(&source)
        != crate::knowledge::normalize_match_url(expected_source_url)
    {
        return Ok(false);
    }

    let newline = if raw.starts_with("---\r\n") || raw.starts_with("\u{feff}---\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let fm_start = match raw.find('\n') {
        Some(i) => i + 1,
        None => return Ok(false),
    };
    let fm_end = fm_start + yaml.len();
    let yaml_slice = &raw[fm_start..fm_end];
    let rest_slice = &raw[fm_end..];

    let is_remote = |s: &str| {
        let t = s.trim().trim_matches(['"', '\'']);
        t.starts_with("http://") || t.starts_with("https://")
    };

    let mut updated_yaml_lines: Vec<String> = Vec::new();
    let mut saw_video = false;
    let mut saw_cover = false;
    let mut yaml_changed = false;
    for line in yaml_slice.split('\n') {
        let clean_line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(val) = clean_line.strip_prefix("video:") {
            saw_video = true;
            if let Some(lv) = local_video {
                if is_remote(val) {
                    updated_yaml_lines.push(format!("video: {}", serde_json::to_string(lv)?));
                    yaml_changed = true;
                    continue;
                }
            }
        } else if let Some(val) = clean_line.strip_prefix("video_url:") {
            saw_video = true;
            if let Some(lv) = local_video {
                if is_remote(val) {
                    updated_yaml_lines.push(format!("video: {}", serde_json::to_string(lv)?));
                    yaml_changed = true;
                    continue;
                }
            }
        } else if let Some(val) = clean_line.strip_prefix("cover:") {
            saw_cover = true;
            if let Some(lc) = local_cover {
                if is_remote(val) {
                    updated_yaml_lines.push(format!("cover: {}", serde_json::to_string(lc)?));
                    yaml_changed = true;
                    continue;
                }
            }
        }
        updated_yaml_lines.push(clean_line.to_string());
    }

    let mut new_yaml = updated_yaml_lines.join(newline);
    if !saw_video {
        if let Some(lv) = local_video {
            if !new_yaml.is_empty() && !new_yaml.ends_with('\n') {
                new_yaml.push_str(newline);
            }
            new_yaml.push_str(&format!("video: {}{newline}", serde_json::to_string(lv)?));
            yaml_changed = true;
        }
    }
    if !saw_cover {
        if let Some(lc) = local_cover {
            if !new_yaml.is_empty() && !new_yaml.ends_with('\n') {
                new_yaml.push_str(newline);
            }
            new_yaml.push_str(&format!("cover: {}{newline}", serde_json::to_string(lc)?));
            yaml_changed = true;
        }
    }

    let mut new_rest = rest_slice.to_string();
    let mut body_changed = false;
    for (remote_url, local_rel) in body_replacements {
        if remote_url.is_empty() || local_rel.is_empty() {
            continue;
        }
        let needle = format!("]({remote_url})");
        if new_rest.contains(&needle) {
            let replacement = format!("]({local_rel})");
            new_rest = new_rest.replace(&needle, &replacement);
            body_changed = true;
        }
    }

    if !yaml_changed && !body_changed {
        return Ok(false);
    }

    let mut updated = String::with_capacity(raw.len() + 64);
    updated.push_str(&raw[..fm_start]);
    updated.push_str(&new_yaml);
    updated.push_str(&new_rest);
    if updated == raw {
        return Ok(false);
    }
    atomic_write_text(path, &updated)?;
    Ok(true)
}

fn atomic_write_text(path: &Path, content: &str) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| anyhow!("invalid file path"))?;
    let tmp = parent.join(format!(
        ".sip-tmp-{}-{}.md",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    std::fs::write(&tmp, content.as_bytes())?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    let truncated: String = trimmed.chars().take(110).collect();
    if truncated.is_empty() {
        "Untitled".to_string()
    } else {
        truncated
    }
}

/// Omnivore/Readwise-style conditional export to an Obsidian Vault folder.
/// Supports `mode = "highlights"` (highlights only) or `mode = "full"` (full article + highlights).
pub fn export_to_obsidian_vault(
    state: &SipState,
    target_dir: &str,
    query_dsl: &str,
    mode: &str,
) -> Result<Value> {
    let dir = PathBuf::from(target_dir.trim());
    if target_dir.trim().is_empty() {
        return Err(anyhow!("请先选择要导出到的 Obsidian 目标文件夹"));
    }
    std::fs::create_dir_all(&dir)?;

    let effective_dsl = if query_dsl.trim().is_empty() {
        "has:highlights"
    } else {
        query_dsl.trim()
    };
    let parsed = ParsedQuery::parse(effective_dsl);
    let include_full = mode == "full";

    let (articles, all_highlights) = {
        let db = state.rss_db.lock();
        let arts = db.list_articles(None, None, None, None, false, false, Some(effective_dsl), 300)?;
        let hls = db.list_highlights(None, None)?;
        (arts, hls)
    };

    // Group highlights by source_id sorted by position_order
    let mut hl_by_source: BTreeMap<String, Vec<HighlightItem>> = BTreeMap::new();
    for h in all_highlights {
        if !parsed.is_empty() && !parsed.has_highlights.unwrap_or(false) && !parsed.matches_highlight(&h) {
            continue;
        }
        hl_by_source.entry(h.source_id.clone()).or_default().push(h);
    }
    for list in hl_by_source.values_mut() {
        list.sort_by(|a, b| {
            a.position_order
                .partial_cmp(&b.position_order)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.created_at.cmp(&b.created_at))
        });
    }

    let mut exported_files = 0usize;
    let mut exported_highlights = 0usize;
    let mut handled_sources: HashSet<String> = HashSet::new();

    for art in articles {
        handled_sources.insert(art.id.clone());
        let full_art = state
            .rss_db
            .lock()
            .get_article(&art.id)?
            .unwrap_or(art);
        let hls = hl_by_source.get(&full_art.id).cloned().unwrap_or_default();
        if !include_full && hls.is_empty() && full_art.doc_note.as_deref().unwrap_or("").is_empty() {
            continue;
        }
        let file_path = dir.join(format!("{}.md", sanitize_filename(&full_art.title)));
        let md = render_export_markdown(
            &full_art.title,
            &full_art.source_name,
            &full_art.origin,
            &full_art.link,
            &full_art.labels,
            full_art.doc_note.as_deref(),
            &hls,
            if include_full {
                full_art.content_html.as_deref()
            } else {
                None
            },
        );
        write_non_destructive_export(&file_path, &md)?;
        exported_files += 1;
        exported_highlights += hls.len();
    }

    // Also export book / media highlights matching the DSL
    for (sid, hls) in hl_by_source {
        if handled_sources.contains(&sid) || hls.is_empty() {
            continue;
        }
        if !parsed.types.is_empty() && !parsed.matches_highlight(&hls[0]) {
            continue;
        }
        let first = &hls[0];
        let file_path = dir.join(format!("{}.md", sanitize_filename(&first.source_title)));
        let md = render_export_markdown(
            &first.source_title,
            &first.source_author,
            &first.source_kind,
            &first.source_url,
            &[],
            None,
            &hls,
            None,
        );
        write_non_destructive_export(&file_path, &md)?;
        exported_files += 1;
        exported_highlights += hls.len();
    }

    Ok(json!({
        "ok": true,
        "targetDir": dir.to_string_lossy(),
        "exportedFiles": exported_files,
        "exportedHighlights": exported_highlights,
        "mode": if include_full { "full" } else { "highlights" },
        "queryDsl": effective_dsl,
    }))
}

#[allow(clippy::too_many_arguments)]
fn render_export_markdown(
    title: &str,
    author: &str,
    category: &str,
    source_url: &str,
    labels: &[String],
    doc_note: Option<&str>,
    hls: &[HighlightItem],
    full_body: Option<&str>,
) -> String {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut tags = vec![format!("sip/{category}")];
    tags.extend(labels.iter().cloned());
    let tags_yaml = tags
        .iter()
        .map(|t| format!("  - \"{}\"", t.replace('"', "\\\"")))
        .collect::<Vec<_>>()
        .join("\n");

    let mut out = String::new();
    out.push_str("---\n");
    out.push_str(&format!("title: \"{}\"\n", title.replace('"', "\\\"")));
    out.push_str(&format!("author: \"{}\"\n", author.replace('"', "\\\"")));
    out.push_str(&format!("category: {category}\n"));
    if !source_url.is_empty() {
        out.push_str(&format!("source: \"{source_url}\"\n"));
    }
    out.push_str(&format!("synced_at: {today}\n"));
    out.push_str(&format!("tags:\n{tags_yaml}\n"));
    out.push_str("---\n\n");
    out.push_str(EXPORT_START);
    out.push('\n');
    out.push_str(&format!("# {title}\n\n"));
    if !source_url.is_empty() {
        out.push_str(&format!("- 来源：{author} · [打开原文]({source_url})\n"));
    } else if !author.is_empty() {
        out.push_str(&format!("- 来源：{author}\n"));
    }
    out.push_str(&format!("- 同步日期：{today}\n\n"));

    if let Some(dn) = doc_note.map(str::trim).filter(|s| !s.is_empty()) {
        out.push_str("## 整篇笔记\n\n");
        out.push_str(dn);
        out.push_str("\n\n");
    }

    if !hls.is_empty() {
        out.push_str("## 划线与批注\n\n");
        for h in hls {
            let (_color, clean_note) = strip_color_prefix(&h.note);
            out.push_str(&format!("> {}\n", h.quote_orig.trim().replace('\n', "\n> ")));
            if !h.quote_zh.trim().is_empty() {
                out.push_str(&format!(">\n> {}\n", h.quote_zh.trim().replace('\n', "\n> ")));
            }
            if !clean_note.is_empty() {
                out.push_str(&format!("\n- **批注**：{clean_note}\n"));
            }
            if !h.time_label.is_empty() {
                out.push_str(&format!("- *位置*：`{}`\n", h.time_label));
            }
            out.push('\n');
        }
    }

    if let Some(body) = full_body.map(str::trim).filter(|s| !s.is_empty()) {
        out.push_str("## 正文全文\n\n");
        out.push_str(body);
        out.push('\n');
    }

    out.push_str(EXPORT_END);
    out.push('\n');
    out
}

fn write_non_destructive_export(path: &Path, rendered: &str) -> Result<()> {
    if !path.is_file() {
        return atomic_write_text(path, rendered);
    }
    let existing = std::fs::read_to_string(path)?;
    if let (Some(e_start), Some(e_rel_end), Some(r_start), Some(r_rel_end)) = (
        existing.find(EXPORT_START),
        existing.find(EXPORT_START).and_then(|s| existing[s..].find(EXPORT_END)),
        rendered.find(EXPORT_START),
        rendered.find(EXPORT_START).and_then(|s| rendered[s..].find(EXPORT_END)),
    ) {
        let e_end = e_start + e_rel_end + EXPORT_END.len();
        let r_end = r_start + r_rel_end + EXPORT_END.len();
        let mut merged = String::new();
        merged.push_str(&existing[..e_start]);
        merged.push_str(&rendered[r_start..r_end]);
        merged.push_str(&existing[e_end..]);
        atomic_write_text(path, &merged)
    } else {
        atomic_write_text(path, rendered)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggestions_use_real_folder_names_and_skip_hidden_files() {
        let root = std::env::temp_dir().join(format!("sip-suggest-{}", std::process::id()));
        let clips = root.join("Clip");
        std::fs::create_dir_all(clips.join("archive")).unwrap();
        std::fs::write(clips.join("archive/文章.md"), "").unwrap();
        std::fs::write(clips.join(".hidden.md"), "").unwrap();
        std::fs::write(root.join("私人.md"), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, clips.join("loop")).unwrap();
        let choices = suggest_folders(root.clone()).suggested_folders;
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!(choices.len(), 1);
        assert_eq!(choices[0].md_count, 1);
        assert_eq!(choices[0].sample.as_deref(), Some("文章"));
        let body = "==第一条== 和 <mark class='yellow'>第二条</mark>";
        let quotes = extract_inline_highlights(body, "id", "", "", "", 0);
        assert_eq!(quotes.len(), 2);
        assert_eq!(quotes[1].quote_orig, "第二条");
        assert_eq!(RE_INLINE_HL.replace_all(body, "$1$2"), "第一条 和 第二条");
    }

    #[test]
    fn parses_frontmatter_and_inline_highlights() {
        let md = "---\ntitle: \"测试文章\"\nauthor: \"乔木\"\nsource: https://blog.qiaomu.ai/test\ntags:\n  - AI\n  - PKM\n---\n\n# 测试文章\n\n第一段包含 ==这是关键观点== 和普通内容。\n";
        let (fm_raw, body) = split_frontmatter(md);
        let fm = parse_frontmatter(fm_raw.unwrap());
        assert_eq!(fm.title.as_deref(), Some("测试文章"));
        assert_eq!(fm.author.as_deref(), Some("乔木"));
        assert_eq!(fm.source_url.as_deref(), Some("https://blog.qiaomu.ai/test"));
        assert_eq!(fm.tags, vec!["AI", "PKM"]);

        let hls = extract_inline_highlights(body, "obsdoc:1", "测试文章", "乔木", "", 1000);
        assert_eq!(hls.len(), 1);
        assert_eq!(hls[0].quote_orig, "这是关键观点");
        assert!(hls[0].anchor_json.contains("TextQuoteSelector"));
    }

    #[test]
    fn parses_video_and_cover_frontmatter() {
        let md = "---\ntitle: \"Video Tweet\"\ncover: \"assets/clip-abc/cover.jpg\"\nvideo: \"assets/clip-abc/video-01.mp4\"\n---\n\nBody text.\n";
        let (fm_raw, _) = split_frontmatter(md);
        let fm = parse_frontmatter(fm_raw.unwrap());
        assert_eq!(fm.cover.as_deref(), Some("assets/clip-abc/cover.jpg"));
        assert_eq!(fm.video.as_deref(), Some("assets/clip-abc/video-01.mp4"));

        let md_remote = "---\nvideo_url: https://video.twimg.com/ext_tw_video/1/vid/avc1/1280x720/a.mp4\n---\n\nBody.\n";
        let (fm_raw2, _) = split_frontmatter(md_remote);
        let fm2 = parse_frontmatter(fm_raw2.unwrap());
        assert_eq!(
            fm2.video.as_deref(),
            Some("https://video.twimg.com/ext_tw_video/1/vid/avc1/1280x720/a.mp4")
        );
    }

    #[test]
    fn patch_clip_localized_media_replaces_remote_only_and_checks_source() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("tweet.md");
        let raw = "---\ntitle: \"Demo\"\nsource: \"https://x.com/vista8/status/123\"\ncover: \"https://pbs.twimg.com/thumb.jpg\"\nvideo: \"https://video.twimg.com/demo.mp4\"\n---\n\n正文 ![](https://pbs.twimg.com/media/abc.jpg)\n\n用户手写笔记保留。\n";
        std::fs::write(&path, raw)?;

        // Mismatched source must refuse to touch the file
        let skipped = patch_clip_localized_media(
            &path,
            "https://x.com/other/status/999",
            &[("https://pbs.twimg.com/media/abc.jpg".into(), "assets/clip-1/img-01.jpg".into())],
            Some("assets/clip-1/video-01.mp4"),
            Some("assets/clip-1/cover.jpg"),
        )?;
        assert!(!skipped);
        assert_eq!(std::fs::read_to_string(&path)?, raw);

        // Matching source replaces remote video, cover, and body image while keeping prose
        let patched = patch_clip_localized_media(
            &path,
            "https://x.com/vista8/status/123",
            &[("https://pbs.twimg.com/media/abc.jpg".into(), "assets/clip-1/img-01.jpg".into())],
            Some("assets/clip-1/video-01.mp4"),
            Some("assets/clip-1/cover.jpg"),
        )?;
        assert!(patched);
        let after = std::fs::read_to_string(&path)?;
        assert!(after.contains("video: \"assets/clip-1/video-01.mp4\""), "{after}");
        assert!(after.contains("cover: \"assets/clip-1/cover.jpg\""), "{after}");
        assert!(after.contains("![](assets/clip-1/img-01.jpg)"), "{after}");
        assert!(after.contains("用户手写笔记保留。"), "{after}");

        // Already-localized relative video/cover must never be overwritten
        let second = patch_clip_localized_media(
            &path,
            "https://x.com/vista8/status/123",
            &[],
            Some("assets/clip-2/video-99.mp4"),
            Some("assets/clip-2/cover.png"),
        )?;
        assert!(!second);
        assert!(std::fs::read_to_string(&path)?.contains("assets/clip-1/video-01.mp4"));
        Ok(())
    }

    #[test]
    fn summarize_markdown_strips_nested_and_inline_images() {
        let md = "[![banner](https://github.com/nilbuild/goofyfish/blob/main/.github/banner.png)](https://github.com/nilbuild/goofyfish)\n\n![](https://example.com/a.jpg)\n\n![[local.png]]\n\n> [![x](https://example.com/b.png)](https://example.com)\n\n真实正文第一句。";
        assert_eq!(summarize_markdown(md, 200), "真实正文第一句。");

        let mixed = "前缀 ![](https://example.com/a.jpg) 后缀";
        assert_eq!(summarize_markdown(mixed, 200), "前缀  后缀");
    }

    #[test]
    fn non_destructive_writeback_preserves_user_prose_and_yaml() {
        let raw = "---\ntitle: \"My Note\"\ncustom_field: keep_me\n---\n\nUser paragraph with [[WikiLink]].\n";
        let art = RssArticle {
            id: "obsdoc:1".into(),
            source_id: "obs:1".into(),
            source_name: "Clippings".into(),
            origin: "obsidian".into(),
            title: "My Note".into(),
            title_zh: None,
            summary: String::new(),
            link: String::new(),
            image: None,
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: 0,
            content_html: None,
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: true,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: vec!["AI".into()],
            doc_note: Some("核心启发".into()),
            triage_status: "archive".into(),
            reading_minutes: 2,
            highlight_count: 1,
            social_meta_json: None,
        };
        let hl = HighlightItem {
            id: "hl:1".into(),
            source_kind: "obsidian".into(),
            source_id: "obsdoc:1".into(),
            source_title: "My Note".into(),
            source_author: "Clippings".into(),
            source_url: String::new(),
            quote_orig: "重要金句".into(),
            quote_zh: String::new(),
            note: "[color:blue] 我的思考".into(),
            time_label: String::new(),
            timestamp_sec: None,
            created_at: 1,
            color: "blue".into(),
            tags: Vec::new(),
            anchor_json: "{}".into(),
            position_order: 10.0,
            external_id: String::new(),
            color_updated_at: 0,
        };
        let out = apply_non_destructive_writeback(raw, &art, &[hl]);
        assert!(out.contains("custom_field: keep_me"));
        assert!(out.contains("sip_read: true"));
        assert!(out.contains("User paragraph with [[WikiLink]]."));
        assert!(out.contains(managed_highlights::MANAGED_START));
        assert!(out.contains("重要金句"));
        assert!(out.contains("批注：我的思考"));
        assert!(out.contains("整篇笔记：核心启发"));
    }

    #[test]
    fn normalize_folder_path_handles_windows_and_unix_paths() {
        assert_eq!(
            normalize_folder_path_str(r"\\?\C:\Users\wwk\Documents\Sip Clippings\"),
            r"C:\Users\wwk\Documents\Sip Clippings"
        );
        assert_eq!(normalize_folder_path_str(r"\\?\D:\"), r"D:\");
        assert_eq!(normalize_folder_path_str(r"D:\"), r"D:\");
        assert_eq!(
            normalize_folder_path_str(r"\\?\UNC\nas\share\notes\"),
            r"\\nas\share\notes"
        );
        assert_eq!(
            normalize_folder_path_str("/Users/joe/Documents/Sip Clippings/"),
            "/Users/joe/Documents/Sip Clippings"
        );
        assert_eq!(normalize_folder_path_str("/"), "/");
    }

    #[test]
    fn created_timestamp_prefers_exact_clip_time_and_same_day_mtime() {
        let md = "---\ntitle: \"Old Article\"\npublished: 2023-05-01\ncreated: 2026-12-21T06:29:15+08:00\n---\n\nBody.\n";
        let (fm_raw, _) = split_frontmatter(md);
        let fm = parse_frontmatter(fm_raw.unwrap());
        let sort_date = fm.created.as_deref().or(fm.published.as_deref());
        let ts = parse_date_ts_secs(sort_date, 1_700_000_000);
        let expected = chrono::DateTime::parse_from_rfc3339("2026-12-21T06:29:15+08:00")
            .unwrap()
            .timestamp();
        assert_eq!(ts, expected);

        let noon_2026_12_21 = chrono::NaiveDate::from_ymd_opt(2026, 12, 21)
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp();
        let mtime_same_day = noon_2026_12_21 + 3_720;
        assert_eq!(
            parse_date_ts_secs(Some("2026-12-21"), mtime_same_day),
            mtime_same_day
        );

        let noon_2024_01_15 = chrono::NaiveDate::from_ymd_opt(2024, 1, 15)
            .unwrap()
            .and_hms_opt(12, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp();
        assert_eq!(
            parse_date_ts_secs(Some("2024-01-15"), mtime_same_day),
            noon_2024_01_15
        );
    }
}
