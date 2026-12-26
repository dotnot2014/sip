/**
 * [INPUT]: depends on state::SipState, book_db, book_import, desktop_process, reqwest, flate2, tar, zip, roxmltree, sha2, serde_json
 * [OUTPUT]: exports neutral OPDS 1.2 catalog client & generic CLI-JSON book provider plugin engine (sip-book-plugin/v1)
 * [POS]: Neutral external book source & plugin subsystem; ships with zero third-party rules or bundled binaries
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_import::import_book_from_path;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use flate2::read::GzDecoder;
use regex::Regex;
use reqwest::Client;
use roxmltree::Document;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tar::Archive;
use zip::ZipArchive;

const PLUGINS_KV_KEY: &str = "book_plugins_v1";
const OPDS_KV_KEY: &str = "book_opds_catalogs";
const MAX_MANIFEST_BYTES: usize = 512 * 1024;
const MAX_ASSET_BYTES: usize = 120 * 1024 * 1024;
const MAX_OPDS_DOWNLOAD_BYTES: usize = 200 * 1024 * 1024;

// ── Shared Types ────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalBookCandidate {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub year: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub size: String,
    #[serde(default)]
    pub cover_url: String,
    #[serde(default)]
    pub publisher: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub download_url: String,
    pub source_id: String,
    pub source_name: String,
    pub source_kind: String, // "plugin" | "opds"
}

// ── Plugin Manifest Schema (sip-book-plugin/v1) ─────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubReleaseSpec {
    pub repo: String,
    #[serde(default = "default_latest")]
    pub tag: String,
    #[serde(default)]
    pub checksums_asset: Option<String>,
    #[serde(default)]
    pub assets: HashMap<String, String>,
    #[serde(default)]
    pub binary_path_in_archive: Option<String>,
}

fn default_latest() -> String {
    "latest".to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginRuntimeSpec {
    pub binary_name: String,
    #[serde(default)]
    pub detect_in_path: bool,
    #[serde(default)]
    pub github_release: Option<GitHubReleaseSpec>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginQuotaFields {
    #[serde(default)]
    pub used: Option<String>,
    #[serde(default)]
    pub limit: Option<String>,
    #[serde(default)]
    pub remaining: Option<String>,
    #[serde(default)]
    pub account_name: Option<String>,
    #[serde(default)]
    pub account_email: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginAuthSpec {
    #[serde(default)]
    pub check_args: Vec<String>,
    #[serde(default)]
    pub login_terminal_command: Option<String>,
    #[serde(default)]
    pub login_hint: Option<String>,
    #[serde(default)]
    pub quota_fields: Option<PluginQuotaFields>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSearchFields {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub authors: Option<String>,
    #[serde(default)]
    pub year: Option<String>,
    #[serde(default)]
    pub language: Option<String>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub size: Option<String>,
    #[serde(default)]
    pub cover_url: Option<String>,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSearchSpec {
    pub args: Vec<String>,
    #[serde(default)]
    pub optional_flags: HashMap<String, Vec<String>>,
    #[serde(default)]
    pub items_path: String,
    #[serde(default)]
    pub page_path: Option<String>,
    #[serde(default)]
    pub total_pages_path: Option<String>,
    pub fields: PluginSearchFields,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginDownloadSpec {
    pub args: Vec<String>,
    #[serde(default)]
    pub path_field: String,
    #[serde(default)]
    pub size_field: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginCommandsSpec {
    #[serde(default)]
    pub version_args: Vec<String>,
    pub search: PluginSearchSpec,
    pub download: PluginDownloadSpec,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookPluginManifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub homepage: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub license: String,
    pub kind: String,
    pub runtime: PluginRuntimeSpec,
    #[serde(default)]
    pub auth: Option<PluginAuthSpec>,
    pub commands: PluginCommandsSpec,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledBookPlugin {
    pub manifest: BookPluginManifest,
    pub manifest_url: String,
    pub binary_path: String,
    pub binary_source: String, // "managed" | "system" | "custom"
    pub installed_version: String,
    pub enabled: bool,
    pub installed_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpdsCatalog {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub username: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub created_at: i64,
}

fn default_true() -> bool {
    true
}

fn plugin_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-z0-9][a-z0-9_-]{1,47}$").expect("valid id regex"))
}

fn github_repo_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$").expect("valid repo regex")
    })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn current_platform_key() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "darwin-arm64",
        ("macos", "x86_64") => "darwin-x86_64",
        ("windows", "x86_64") => "windows-x86_64",
        ("windows", "aarch64") => "windows-arm64",
        ("linux", "x86_64") => "linux-x86_64",
        ("linux", "aarch64") => "linux-arm64",
        _ => "unknown",
    }
}

/// Unwraps `sip://install-book-plugin?manifest=<url>` and rewrites GitHub blob URLs to raw.
pub fn normalize_manifest_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("请提供插件清单链接"));
    }
    let candidate = if trimmed.starts_with("sip://") {
        let parsed = reqwest::Url::parse(trimmed)
            .map_err(|e| anyhow!("无效的插件安装链接：{e}"))?;
        if parsed.host_str() != Some("install-book-plugin") {
            return Err(anyhow!("不支持的协议链接：{trimmed}"));
        }
        parsed
            .query_pairs()
            .find(|(k, _)| k == "manifest")
            .map(|(_, v)| v.into_owned())
            .ok_or_else(|| anyhow!("安装链接缺少 manifest 参数"))?
    } else {
        trimmed.to_string()
    };

    let parsed = reqwest::Url::parse(&candidate)
        .map_err(|e| anyhow!("清单 URL 无效：{e}"))?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err(anyhow!("清单 URL 必须使用 https:// 或 http://"));
    }
    if parsed.host_str() == Some("github.com") {
        let segs: Vec<&str> = parsed.path().trim_matches('/').split('/').collect();
        if segs.len() >= 5 && segs[2] == "blob" {
            let owner = segs[0];
            let repo = segs[1];
            let rest = segs[3..].join("/");
            return Ok(format!("https://raw.githubusercontent.com/{owner}/{repo}/{rest}"));
        }
    }
    Ok(candidate)
}

pub fn validate_manifest(m: &BookPluginManifest) -> Result<()> {
    if m.schema_version != 1 {
        return Err(anyhow!(
            "不支持的插件清单版本：{}（当前仅支持 schemaVersion: 1）",
            m.schema_version
        ));
    }
    if !plugin_id_re().is_match(&m.id) {
        return Err(anyhow!(
            "插件 ID 不合法（仅限小写字母、数字、连字符和下划线，长度 2–48）：{}",
            m.id
        ));
    }
    if m.name.trim().is_empty() {
        return Err(anyhow!("插件清单缺少 name"));
    }
    if m.kind != "cli-json" {
        return Err(anyhow!("不支持的插件类型：{}（当前仅支持 cli-json）", m.kind));
    }
    let bin = m.runtime.binary_name.trim();
    if bin.is_empty() || bin.contains('/') || bin.contains('\\') || bin.contains("..") {
        return Err(anyhow!("插件 binaryName 不合法：{bin}"));
    }
    if let Some(gh) = &m.runtime.github_release {
        if !github_repo_re().is_match(gh.repo.trim()) {
            return Err(anyhow!("GitHub 仓库格式不合法：{}", gh.repo));
        }
    }
    if m.commands.search.args.is_empty() {
        return Err(anyhow!("插件缺少 commands.search.args"));
    }
    if m.commands.download.args.is_empty() {
        return Err(anyhow!("插件缺少 commands.download.args"));
    }
    if let Some(auth) = &m.auth {
        if let Some(cmd) = &auth.login_terminal_command {
            for bad in [";", "|", "`", "$(", "\n", "\r"] {
                if cmd.contains(bad) {
                    return Err(anyhow!("loginTerminalCommand 包含不安全的字符：{bad}"));
                }
            }
        }
    }
    Ok(())
}

fn load_plugins(state: &SipState) -> Vec<InstalledBookPlugin> {
    state
        .book_db
        .lock()
        .get_kv(PLUGINS_KV_KEY)
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_plugins(state: &SipState, list: &[InstalledBookPlugin]) -> Result<()> {
    state
        .book_db
        .lock()
        .set_kv(PLUGINS_KV_KEY, &serde_json::to_string(list)?)
}

fn load_opds(state: &SipState) -> Vec<OpdsCatalog> {
    state
        .book_db
        .lock()
        .get_kv(OPDS_KV_KEY)
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_opds(state: &SipState, list: &[OpdsCatalog]) -> Result<()> {
    state
        .book_db
        .lock()
        .set_kv(OPDS_KV_KEY, &serde_json::to_string(list)?)
}

fn opds_pw_slot(id: &str) -> String {
    format!("opds_pw_{id}")
}

fn get_opds_password(state: &SipState, id: &str) -> String {
    let slot = opds_pw_slot(id);
    state
        .local_keys
        .lock()
        .get(&slot)
        .cloned()
        .or_else(|| state.reload_local_api_key(&slot))
        .unwrap_or_default()
}

fn find_binary_in_path(binary_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    let exe_names = if cfg!(windows) && !binary_name.to_ascii_lowercase().ends_with(".exe") {
        vec![format!("{binary_name}.exe"), binary_name.to_string()]
    } else {
        vec![binary_name.to_string()]
    };
    for dir in std::env::split_paths(&path_var) {
        for name in &exe_names {
            let cand = dir.join(name);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let parts: Vec<&str> = pattern.split('*').collect();
    if parts.len() == 1 {
        return pattern == text;
    }
    let mut rest = text;
    for (i, part) in parts.iter().enumerate() {
        if i == 0 {
            if !rest.starts_with(part) {
                return false;
            }
            rest = &rest[part.len()..];
        } else if i == parts.len() - 1 {
            return rest.ends_with(part);
        } else if let Some(idx) = rest.find(part) {
            rest = &rest[idx + part.len()..];
        } else {
            return false;
        }
    }
    true
}

fn resolve_asset_pattern(pattern: &str, tag: &str) -> String {
    let version = tag.trim_start_matches('v');
    pattern
        .replace("{tag}", tag)
        .replace("{version}", version)
}

fn http_client(timeout_secs: u64) -> Result<Client> {
    Client::builder()
        .user_agent("Sip-Book-Client/1.0")
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| anyhow!("构建网络客户端失败：{e}"))
}

async fn load_manifest_source(payload: &Value) -> Result<(BookPluginManifest, String)> {
    let (raw, source_url) = if let Some(txt) = payload.get("json").and_then(Value::as_str) {
        (txt.to_string(), String::new())
    } else if let Some(path_str) = payload.get("path").and_then(Value::as_str) {
        let p = crate::desktop_files::local_path(path_str)?;
        let txt = std::fs::read_to_string(&p).map_err(|e| anyhow!("读取清单文件失败：{e}"))?;
        (txt, format!("file://{}", p.to_string_lossy()))
    } else if let Some(url_str) = payload.get("url").and_then(Value::as_str) {
        let normalized = normalize_manifest_url(url_str)?;
        let client = http_client(20)?;
        let resp = client
            .get(&normalized)
            .send()
            .await
            .map_err(|e| anyhow!("拉取插件清单失败：{e}"))?;
        if !resp.status().is_success() {
            return Err(anyhow!("拉取插件清单失败（HTTP {}）", resp.status()));
        }
        let bytes = resp.bytes().await?;
        if bytes.len() > MAX_MANIFEST_BYTES {
            return Err(anyhow!("插件清单体积过大"));
        }
        (String::from_utf8_lossy(&bytes).into_owned(), normalized)
    } else {
        return Err(anyhow!("请提供插件清单 URL、本地 JSON 文件或内容"));
    };

    let manifest: BookPluginManifest =
        serde_json::from_str(&raw).map_err(|e| anyhow!("插件清单 JSON 解析失败：{e}"))?;
    validate_manifest(&manifest)?;
    Ok((manifest, source_url))
}

struct ResolvedRelease {
    tag: String,
    asset_name: String,
    asset_url: String,
    asset_size: u64,
    checksums_url: Option<String>,
}

async fn resolve_github_release(gh: &GitHubReleaseSpec) -> Result<ResolvedRelease> {
    let platform = current_platform_key();
    let pattern = gh
        .assets
        .get(platform)
        .ok_or_else(|| anyhow!("该插件未提供当前平台（{platform}）的安装包"))?;
    let client = http_client(25)?;
    let api_url = if gh.tag.trim().is_empty() || gh.tag == "latest" {
        format!("https://api.github.com/repos/{}/releases/latest", gh.repo.trim())
    } else {
        format!(
            "https://api.github.com/repos/{}/releases/tags/{}",
            gh.repo.trim(),
            gh.tag.trim()
        )
    };
    let resp = client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| anyhow!("查询上游 Release 失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!(
            "查询上游 Release 失败（HTTP {}），请检查网络或稍后重试",
            resp.status()
        ));
    }
    let rel: Value = resp.json().await?;
    let tag = rel
        .get("tag_name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let expected_name = resolve_asset_pattern(pattern, &tag);
    let assets = rel
        .get("assets")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("上游 Release 缺少资产列表"))?;

    let matched = assets
        .iter()
        .find(|a| {
            let n = a.get("name").and_then(Value::as_str).unwrap_or("");
            n == expected_name || wildcard_match(&expected_name, n)
        })
        .ok_or_else(|| anyhow!("未找到匹配资产：{expected_name}"))?;

    let asset_name = matched
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let asset_url = matched
        .get("browser_download_url")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("资产缺少下载地址"))?
        .to_string();
    let asset_size = matched.get("size").and_then(Value::as_u64).unwrap_or(0);

    let checksums_url = gh.checksums_asset.as_deref().and_then(|chk_name| {
        assets.iter().find_map(|a| {
            let n = a.get("name").and_then(Value::as_str)?;
            if n == chk_name || wildcard_match(chk_name, n) {
                a.get("browser_download_url")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            } else {
                None
            }
        })
    });

    Ok(ResolvedRelease {
        tag,
        asset_name,
        asset_url,
        asset_size,
        checksums_url,
    })
}

/// Verifies SHA-256 of `data` against a standard `checksums.txt` file.
pub fn verify_sha256_checksums(checksums_text: &str, asset_name: &str, data: &[u8]) -> Result<()> {
    let expected = checksums_text
        .lines()
        .find_map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                return None;
            }
            let mut parts = trimmed.split_whitespace();
            let hash = parts.next()?;
            let file = parts.next()?.trim_start_matches('*');
            if file == asset_name && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit())
            {
                Some(hash.to_ascii_lowercase())
            } else {
                None
            }
        })
        .ok_or_else(|| anyhow!("checksums 文件中未找到 {asset_name} 的 SHA-256 记录"))?;

    let actual = hex::encode(Sha256::digest(data));
    if actual != expected {
        return Err(anyhow!(
            "SHA-256 校验失败：期望 {expected}，实际 {actual}，已中止安装"
        ));
    }
    Ok(())
}

fn is_safe_archive_path(path: &Path) -> bool {
    !path.components().any(|c| {
        matches!(
            c,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    })
}

fn extract_binary_from_archive(
    bytes: &[u8],
    asset_name: &str,
    target_bin_name: &str,
    hint_in_archive: Option<&str>,
    dest_dir: &Path,
) -> Result<PathBuf> {
    std::fs::create_dir_all(dest_dir)?;
    let lower = asset_name.to_ascii_lowercase();
    let expected_exe = if cfg!(windows) && !target_bin_name.to_ascii_lowercase().ends_with(".exe") {
        format!("{target_bin_name}.exe")
    } else {
        target_bin_name.to_string()
    };
    let hint = hint_in_archive.unwrap_or(&expected_exe);

    let matches_target = |entry_path: &Path| -> bool {
        let s = entry_path.to_string_lossy();
        let file_name = entry_path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        s == hint
            || file_name == expected_exe
            || file_name == target_bin_name
            || (cfg!(windows) && file_name.eq_ignore_ascii_case(&expected_exe))
    };

    let dest_path = dest_dir.join(&expected_exe);

    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        let gz = GzDecoder::new(Cursor::new(bytes));
        let mut archive = Archive::new(gz);
        for entry in archive.entries()? {
            let mut entry = entry?;
            let path = entry.path()?.into_owned();
            if !is_safe_archive_path(&path) {
                return Err(anyhow!("压缩包包含非法路径：{:?}", path));
            }
            if entry.header().entry_type().is_file() && matches_target(&path) {
                entry.unpack(&dest_path)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&dest_path, std::fs::Permissions::from_mode(0o755))?;
                }
                return Ok(dest_path);
            }
        }
        return Err(anyhow!("在压缩包中未找到可执行文件：{expected_exe}"));
    }

    if lower.ends_with(".zip") {
        let mut archive = ZipArchive::new(Cursor::new(bytes))?;
        for i in 0..archive.len() {
            let mut f = archive.by_index(i)?;
            let Some(path) = f.enclosed_name().map(PathBuf::from) else {
                return Err(anyhow!("ZIP 压缩包包含不安全路径"));
            };
            if f.is_file() && matches_target(&path) {
                let mut out = std::fs::File::create(&dest_path)?;
                std::io::copy(&mut f, &mut out)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&dest_path, std::fs::Permissions::from_mode(0o755))?;
                }
                return Ok(dest_path);
            }
        }
        return Err(anyhow!("在 ZIP 中未找到可执行文件：{expected_exe}"));
    }

    // Raw binary asset
    std::fs::write(&dest_path, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dest_path, std::fs::Permissions::from_mode(0o755))?;
    }
    Ok(dest_path)
}

fn json_get_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    if path.trim().is_empty() {
        return Some(root);
    }
    let mut cur = root;
    for seg in path.split('.') {
        if let Ok(idx) = seg.parse::<usize>() {
            cur = cur.get(idx)?;
        } else {
            cur = cur.get(seg)?;
        }
    }
    Some(cur)
}

fn value_to_string(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|x| x.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", "),
        _ => String::new(),
    }
}

fn value_to_string_vec(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect(),
        Some(Value::String(s)) if !s.trim().is_empty() => vec![s.trim().to_string()],
        _ => Vec::new(),
    }
}

fn expand_args(template: &[String], vars: &[(&str, &str)]) -> Vec<String> {
    template
        .iter()
        .map(|arg| {
            let mut out = arg.clone();
            for (k, v) in vars {
                out = out.replace(&format!("{{{k}}}"), v);
            }
            out
        })
        .collect()
}

fn looks_like_auth_error(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    low.contains("not logged in")
        || low.contains("login")
        || low.contains("session")
        || low.contains("unauthorized")
        || low.contains("sign in")
        || low.contains("未登录")
}

async fn run_plugin_cmd(bin: &str, args: &[String], timeout_secs: u64) -> Result<(bool, String, String)> {
    let mut cmd = crate::desktop_process::async_command(bin);
    cmd.args(args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null());
    let fut = cmd.output();
    let out = tokio::time::timeout(Duration::from_secs(timeout_secs), fut)
        .await
        .map_err(|_| anyhow!("插件命令执行超时（{timeout_secs}s）"))?
        .map_err(|e| anyhow!("启动插件程序失败：{e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    Ok((out.status.success(), stdout, stderr))
}

// ── Public Plugin RPCs ──────────────────────────────────────────────────────

pub fn plugins_list(state: &SipState) -> Value {
    let plugins = load_plugins(state);
    let opds = load_opds(state);
    let opds_json: Vec<Value> = opds
        .iter()
        .map(|c| {
            json!({
                "id": c.id,
                "name": c.name,
                "url": c.url,
                "username": c.username,
                "hasPassword": !get_opds_password(state, &c.id).is_empty(),
                "enabled": c.enabled,
                "createdAt": c.created_at,
            })
        })
        .collect();
    json!({
        "plugins": plugins,
        "opdsCatalogs": opds_json,
    })
}

pub async fn plugin_preview(state: &SipState, payload: &Value) -> Result<Value> {
    let (manifest, source_url) = load_manifest_source(payload).await?;
    let installed = load_plugins(state)
        .into_iter()
        .any(|p| p.manifest.id == manifest.id);
    let detected_path = if manifest.runtime.detect_in_path {
        find_binary_in_path(&manifest.runtime.binary_name)
            .map(|p| p.to_string_lossy().into_owned())
    } else {
        None
    };

    let release_info = if let Some(gh) = &manifest.runtime.github_release {
        match resolve_github_release(gh).await {
            Ok(rel) => json!({
                "ok": true,
                "repo": gh.repo,
                "tag": rel.tag,
                "assetName": rel.asset_name,
                "assetUrl": rel.asset_url,
                "assetSize": rel.asset_size,
                "hasChecksumVerification": rel.checksums_url.is_some(),
            }),
            Err(e) => json!({
                "ok": false,
                "repo": gh.repo,
                "error": e.to_string(),
            }),
        }
    } else {
        json!({ "ok": false, "error": "该插件未配置自动下载源，需要本机已安装对应可执行文件" })
    };

    Ok(json!({
        "manifest": manifest,
        "manifestUrl": source_url,
        "platform": current_platform_key(),
        "alreadyInstalled": installed,
        "detectedPathBinary": detected_path,
        "release": release_info,
    }))
}

pub async fn plugin_install(state: &SipState, payload: &Value) -> Result<Value> {
    if !payload
        .get("acceptedDisclaimer")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Err(anyhow!("请先确认第三方插件来源与使用风险说明后再安装"));
    }
    let (manifest, source_url) = load_manifest_source(payload).await?;
    let use_system = payload
        .get("useSystemBinary")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let (binary_path, binary_source, installed_version) =
        if let Some(sys) = use_system
            .then(|| find_binary_in_path(&manifest.runtime.binary_name))
            .flatten()
        {
            (
                sys.to_string_lossy().into_owned(),
                "system".to_string(),
                manifest.version.clone(),
            )
        } else if let Some(gh) = &manifest.runtime.github_release {
            let rel = resolve_github_release(gh).await?;
            let client = http_client(120)?;
            let resp = client
                .get(&rel.asset_url)
                .send()
                .await
                .map_err(|e| anyhow!("下载插件安装包失败：{e}"))?;
            if !resp.status().is_success() {
                return Err(anyhow!("下载插件安装包失败（HTTP {}）", resp.status()));
            }
            let bytes = resp.bytes().await?;
            if bytes.len() > MAX_ASSET_BYTES {
                return Err(anyhow!("插件安装包体积超出安全限制（120 MB）"));
            }
            if let Some(chk_url) = &rel.checksums_url {
                let chk_resp = client
                    .get(chk_url)
                    .send()
                    .await
                    .map_err(|e| anyhow!("下载校验文件 checksums 失败：{e}"))?;
                if !chk_resp.status().is_success() {
                    return Err(anyhow!("下载校验文件失败（HTTP {}）", chk_resp.status()));
                }
                let chk_text = chk_resp.text().await?;
                verify_sha256_checksums(&chk_text, &rel.asset_name, &bytes)?;
            }
            let dest_dir = state.data_dir.join("plugins").join(&manifest.id);
            let extracted = extract_binary_from_archive(
                &bytes,
                &rel.asset_name,
                &manifest.runtime.binary_name,
                gh.binary_path_in_archive.as_deref(),
                &dest_dir,
            )?;
            (
                extracted.to_string_lossy().into_owned(),
                "managed".to_string(),
                rel.tag,
            )
        } else {
            return Err(anyhow!("本机未检测到 {} 且插件未提供自动下载源", manifest.runtime.binary_name));
        };

    let record = InstalledBookPlugin {
        manifest: manifest.clone(),
        manifest_url: source_url,
        binary_path,
        binary_source,
        installed_version,
        enabled: true,
        installed_at: now_ms(),
    };

    let mut list = load_plugins(state);
    list.retain(|p| p.manifest.id != manifest.id);
    list.push(record.clone());
    save_plugins(state, &list)?;

    Ok(json!({
        "plugin": record,
        "plugins": list,
    }))
}

pub fn plugin_toggle(state: &SipState, id: &str, enabled: bool) -> Result<Value> {
    let mut list = load_plugins(state);
    let Some(p) = list.iter_mut().find(|p| p.manifest.id == id) else {
        return Err(anyhow!("未找到插件：{id}"));
    };
    p.enabled = enabled;
    save_plugins(state, &list)?;
    Ok(json!({ "plugins": list }))
}

pub fn plugin_set_binary(state: &SipState, id: &str, path_str: &str) -> Result<Value> {
    let p = crate::desktop_files::local_path(path_str)?;
    if !p.is_file() {
        return Err(anyhow!("所选可执行文件不存在：{}", p.display()));
    }
    let mut list = load_plugins(state);
    let Some(rec) = list.iter_mut().find(|r| r.manifest.id == id) else {
        return Err(anyhow!("未找到插件：{id}"));
    };
    rec.binary_path = p.to_string_lossy().into_owned();
    rec.binary_source = "custom".to_string();
    save_plugins(state, &list)?;
    Ok(json!({ "plugins": list }))
}

pub fn plugin_uninstall(state: &SipState, id: &str, delete_binary: bool) -> Result<Value> {
    let mut list = load_plugins(state);
    let removed = list.iter().find(|p| p.manifest.id == id).cloned();
    list.retain(|p| p.manifest.id != id);
    save_plugins(state, &list)?;
    if delete_binary {
        if let Some(rec) = removed {
            if rec.binary_source == "managed" {
                let dir = state.data_dir.join("plugins").join(id);
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }
    Ok(json!({ "plugins": list }))
}

fn find_plugin(state: &SipState, id: &str) -> Result<InstalledBookPlugin> {
    load_plugins(state)
        .into_iter()
        .find(|p| p.manifest.id == id)
        .ok_or_else(|| anyhow!("未找到插件：{id}"))
}

pub async fn plugin_check_status(state: &SipState, id: &str) -> Result<Value> {
    let rec = find_plugin(state, id)?;
    if !Path::new(&rec.binary_path).is_file() {
        return Ok(json!({
            "ok": false,
            "loggedIn": false,
            "error": format!("可执行文件不存在：{}", rec.binary_path),
        }));
    }

    let mut binary_version = String::new();
    if !rec.manifest.commands.version_args.is_empty() {
        if let Ok((true, out, _)) =
            run_plugin_cmd(&rec.binary_path, &rec.manifest.commands.version_args, 10).await
        {
            binary_version = out.lines().next().unwrap_or("").trim().to_string();
        }
    }

    let Some(auth) = &rec.manifest.auth else {
        return Ok(json!({
            "ok": true,
            "loggedIn": true,
            "binaryVersion": binary_version,
        }));
    };
    if auth.check_args.is_empty() {
        return Ok(json!({
            "ok": true,
            "loggedIn": true,
            "binaryVersion": binary_version,
        }));
    }

    let (ok, stdout, stderr) = run_plugin_cmd(&rec.binary_path, &auth.check_args, 20).await?;
    if !ok {
        let combined = format!("{stderr}\n{stdout}").trim().to_string();
        return Ok(json!({
            "ok": true,
            "loggedIn": false,
            "authRequired": true,
            "binaryVersion": binary_version,
            "error": if combined.is_empty() { "未登录或会话已失效".to_string() } else { combined.lines().next().unwrap_or("").to_string() },
        }));
    }

    let parsed: Value = serde_json::from_str(stdout.trim()).unwrap_or(Value::Null);
    let qf = auth.quota_fields.as_ref();
    let quota_used = qf
        .and_then(|q| q.used.as_deref())
        .and_then(|p| json_get_path(&parsed, p))
        .and_then(Value::as_i64);
    let quota_limit = qf
        .and_then(|q| q.limit.as_deref())
        .and_then(|p| json_get_path(&parsed, p))
        .and_then(Value::as_i64);
    let quota_remaining = qf
        .and_then(|q| q.remaining.as_deref())
        .and_then(|p| json_get_path(&parsed, p))
        .and_then(Value::as_i64);
    let account_name = qf
        .and_then(|q| q.account_name.as_deref())
        .map(|p| value_to_string(json_get_path(&parsed, p)))
        .unwrap_or_default();
    let account_email = qf
        .and_then(|q| q.account_email.as_deref())
        .map(|p| value_to_string(json_get_path(&parsed, p)))
        .unwrap_or_default();

    Ok(json!({
        "ok": true,
        "loggedIn": true,
        "binaryVersion": binary_version,
        "accountName": account_name,
        "accountEmail": account_email,
        "quotaUsed": quota_used,
        "quotaLimit": quota_limit,
        "quotaRemaining": quota_remaining,
    }))
}

pub fn plugin_open_login_terminal(state: &SipState, id: &str) -> Result<Value> {
    let rec = find_plugin(state, id)?;
    let cmd_tpl = rec
        .manifest
        .auth
        .as_ref()
        .and_then(|a| a.login_terminal_command.as_deref())
        .ok_or_else(|| anyhow!("该插件未声明登录命令"))?;

    let quoted_bin = if cfg!(windows) {
        format!("\"{}\"", rec.binary_path.replace('"', ""))
    } else {
        format!("'{}'", rec.binary_path.replace('\'', "'\\''"))
    };
    let full_cmd = cmd_tpl.replace("{bin}", &quoted_bin);

    #[cfg(target_os = "macos")]
    {
        let escaped = full_cmd.replace('\\', "\\\\").replace('"', "\\\"");
        let script = format!(
            "tell application \"Terminal\"\nactivate\ndo script \"{escaped}\"\nend tell"
        );
        let status = crate::desktop_process::command("osascript")
            .args(["-e", &script])
            .status();
        let opened = status.map(|s| s.success()).unwrap_or(false);
        return Ok(json!({ "opened": opened, "command": full_cmd }));
    }
    #[cfg(target_os = "windows")]
    {
        let status = crate::desktop_process::command("cmd")
            .args(["/C", "start", "cmd", "/K", &full_cmd])
            .status();
        let opened = status.map(|s| s.success()).unwrap_or(false);
        return Ok(json!({ "opened": opened, "command": full_cmd }));
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(json!({ "opened": false, "command": full_cmd }))
    }
}

pub async fn plugin_search(
    state: &SipState,
    id: &str,
    query: &str,
    page: u32,
    limit: u32,
    format: Option<&str>,
) -> Result<Value> {
    let rec = find_plugin(state, id)?;
    let q = query.trim();
    if q.is_empty() {
        return Ok(json!({ "results": [], "page": 1, "totalPages": 1 }));
    }
    let page_s = page.max(1).to_string();
    let limit_s = limit.clamp(1, 50).to_string();
    let fmt_s = format.unwrap_or("").trim().to_ascii_lowercase();
    let mut args = expand_args(
        &rec.manifest.commands.search.args,
        &[
            ("query", q),
            ("page", &page_s),
            ("limit", &limit_s),
            ("format", &fmt_s),
        ],
    );
    if !fmt_s.is_empty() && fmt_s != "all" {
        if let Some(flag_tpl) = rec.manifest.commands.search.optional_flags.get("format") {
            args.extend(expand_args(flag_tpl, &[("format", &fmt_s)]));
        }
    }

    let (ok, stdout, stderr) = run_plugin_cmd(&rec.binary_path, &args, 30).await?;
    if !ok {
        let msg = format!("{stderr}\n{stdout}").trim().to_string();
        let auth_req = looks_like_auth_error(&msg);
        return Ok(json!({
            "results": [],
            "page": page,
            "totalPages": 1,
            "authRequired": auth_req,
            "error": msg.lines().next().unwrap_or("检索失败").to_string(),
        }));
    }

    let root: Value = serde_json::from_str(stdout.trim())
        .map_err(|e| anyhow!("插件返回的检索结果不是合法 JSON：{e}"))?;
    let items_val = json_get_path(&root, &rec.manifest.commands.search.items_path)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let f = &rec.manifest.commands.search.fields;
    let results: Vec<ExternalBookCandidate> = items_val
        .iter()
        .filter_map(|item| {
            let cid = value_to_string(json_get_path(item, &f.id));
            let title = value_to_string(json_get_path(item, &f.title));
            if cid.is_empty() || title.is_empty() {
                return None;
            }
            Some(ExternalBookCandidate {
                id: cid,
                title,
                authors: f
                    .authors
                    .as_deref()
                    .map(|p| value_to_string_vec(json_get_path(item, p)))
                    .unwrap_or_default(),
                year: f
                    .year
                    .as_deref()
                    .map(|p| value_to_string(json_get_path(item, p)))
                    .unwrap_or_default(),
                language: f
                    .language
                    .as_deref()
                    .map(|p| value_to_string(json_get_path(item, p)))
                    .unwrap_or_default(),
                format: f
                    .format
                    .as_deref()
                    .map(|p| value_to_string(json_get_path(item, p)).to_ascii_lowercase())
                    .unwrap_or_default(),
                size: f
                    .size
                    .as_deref()
                    .map(|p| value_to_string(json_get_path(item, p)))
                    .unwrap_or_default(),
                cover_url: f
                    .cover_url
                    .as_deref()
                    .map(|p| value_to_string(json_get_path(item, p)))
                    .unwrap_or_default(),
                publisher: f
                    .publisher
                    .as_deref()
                    .map(|p| value_to_string(json_get_path(item, p)))
                    .unwrap_or_default(),
                description: f
                    .description
                    .as_deref()
                    .map(|p| value_to_string(json_get_path(item, p)))
                    .unwrap_or_default(),
                download_url: String::new(),
                source_id: rec.manifest.id.clone(),
                source_name: rec.manifest.name.clone(),
                source_kind: "plugin".to_string(),
            })
        })
        .collect();

    let out_page = rec
        .manifest
        .commands
        .search
        .page_path
        .as_deref()
        .and_then(|p| json_get_path(&root, p))
        .and_then(Value::as_u64)
        .unwrap_or(page as u64);
    let total_pages = rec
        .manifest
        .commands
        .search
        .total_pages_path
        .as_deref()
        .and_then(|p| json_get_path(&root, p))
        .and_then(Value::as_u64)
        .unwrap_or(1);

    Ok(json!({
        "results": results,
        "page": out_page,
        "totalPages": total_pages,
        "authRequired": false,
    }))
}

pub async fn plugin_download(state: &SipState, id: &str, candidate_id: &str) -> Result<Value> {
    let rec = find_plugin(state, id)?;
    let cid = candidate_id.trim();
    if cid.is_empty() {
        return Err(anyhow!("缺少书籍编号"));
    }
    let dl_root = state.data_dir.join("plugin-downloads");
    std::fs::create_dir_all(&dl_root)?;
    let job_dir = dl_root.join(format!("{}-{}", id, now_ms()));
    std::fs::create_dir_all(&job_dir)?;

    let dir_str = job_dir.to_string_lossy().into_owned();
    let args = expand_args(
        &rec.manifest.commands.download.args,
        &[("id", cid), ("dir", &dir_str)],
    );

    let res = run_plugin_cmd(&rec.binary_path, &args, 300).await;
    let outcome = (|| -> Result<Value> {
        let (ok, stdout, stderr) = res?;
        if !ok {
            let msg = format!("{stderr}\n{stdout}").trim().to_string();
            return Err(anyhow!(
                "{}",
                msg.lines().next().unwrap_or("插件下载失败")
            ));
        }

        let target_path = if !rec.manifest.commands.download.path_field.is_empty() {
            let parsed: Value = serde_json::from_str(stdout.trim())
                .map_err(|e| anyhow!("插件下载输出不是合法 JSON：{e}"))?;
            let p = json_get_path(&parsed, &rec.manifest.commands.download.path_field)
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("插件输出中缺少下载文件路径"))?;
            PathBuf::from(p)
        } else {
            let mut files = Vec::new();
            for entry in std::fs::read_dir(&job_dir)? {
                let entry = entry?;
                if entry.path().is_file() {
                    files.push(entry.path());
                }
            }
            files
                .into_iter()
                .next()
                .ok_or_else(|| anyhow!("下载目录中未找到生成的文件"))?
        };

        let canon_root = std::fs::canonicalize(&job_dir)?;
        let canon_file = std::fs::canonicalize(&target_path)
            .map_err(|_| anyhow!("下载文件不存在：{}", target_path.display()))?;
        if !canon_file.starts_with(&canon_root) {
            return Err(anyhow!("下载文件路径超出插件隔离目录，已拒绝导入"));
        }

        import_book_from_path(state, &canon_file.to_string_lossy(), false)
    })();

    let _ = std::fs::remove_dir_all(&job_dir);
    outcome
}

// ── Generic OPDS 1.2 Catalogs ───────────────────────────────────────────────

pub fn opds_save(state: &SipState, payload: &Value) -> Result<Value> {
    let url = payload
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if url.is_empty() || (!url.starts_with("https://") && !url.starts_with("http://")) {
        return Err(anyhow!("请填写有效的 OPDS 订阅地址（http:// 或 https://）"));
    }
    let name = payload
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let final_name = if name.is_empty() {
        reqwest::Url::parse(&url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_else(|| "OPDS 书库".to_string())
    } else {
        name
    };
    let username = payload
        .get("username")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let enabled = payload
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("opds-{}", now_ms()));

    let mut list = load_opds(state);
    list.retain(|c| c.id != id);
    list.push(OpdsCatalog {
        id: id.clone(),
        name: final_name,
        url,
        username,
        enabled,
        created_at: now_ms(),
    });
    save_opds(state, &list)?;

    if payload
        .get("clearPassword")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        state.set_local_api_key(&opds_pw_slot(&id), "")?;
    } else if let Some(pw) = payload.get("password").and_then(Value::as_str) {
        if !pw.is_empty() {
            state.set_local_api_key(&opds_pw_slot(&id), pw)?;
        }
    }

    Ok(plugins_list(state))
}

pub fn opds_toggle(state: &SipState, id: &str, enabled: bool) -> Result<Value> {
    let mut list = load_opds(state);
    let Some(cat) = list.iter_mut().find(|c| c.id == id) else {
        return Err(anyhow!("未找到 OPDS 书库：{id}"));
    };
    cat.enabled = enabled;
    save_opds(state, &list)?;
    Ok(plugins_list(state))
}

pub fn opds_delete(state: &SipState, id: &str) -> Result<Value> {
    let mut list = load_opds(state);
    list.retain(|c| c.id != id);
    save_opds(state, &list)?;
    let _ = state.set_local_api_key(&opds_pw_slot(id), "");
    Ok(plugins_list(state))
}

fn resolve_relative_url(base: &str, href: &str) -> String {
    if href.starts_with("http://") || href.starts_with("https://") {
        return href.to_string();
    }
    reqwest::Url::parse(base)
        .ok()
        .and_then(|u| u.join(href).ok())
        .map(|u| u.to_string())
        .unwrap_or_else(|| href.to_string())
}

fn apply_basic_auth(req: reqwest::RequestBuilder, user: &str, pass: &str) -> reqwest::RequestBuilder {
    if !user.trim().is_empty() || !pass.is_empty() {
        req.basic_auth(user.trim(), Some(pass))
    } else {
        req
    }
}

fn opds_ext_from_mime(mime: &str) -> &'static str {
    let low = mime.to_ascii_lowercase();
    if low.contains("epub") {
        "epub"
    } else if low.contains("pdf") {
        "pdf"
    } else if low.contains("mobi") || low.contains("x-mobipocket") {
        "mobi"
    } else if low.contains("azw3") {
        "azw3"
    } else if low.contains("plain") {
        "txt"
    } else {
        ""
    }
}

/// Parses an OPDS 1.2 Atom XML feed into unified candidates.
pub fn parse_opds_feed(
    xml: &str,
    base_url: &str,
    source_id: &str,
    source_name: &str,
) -> Result<(Vec<ExternalBookCandidate>, Option<String>, Option<String>)> {
    let doc = Document::parse(xml).map_err(|e| anyhow!("OPDS XML 解析失败：{e}"))?;
    let mut search_template: Option<String> = None;
    let mut opensearch_url: Option<String> = None;

    for link in doc
        .root_element()
        .children()
        .filter(|n| n.tag_name().name() == "link")
    {
        let rel = link.attribute("rel").unwrap_or("");
        let typ = link.attribute("type").unwrap_or("");
        let href = link.attribute("href").unwrap_or("");
        if rel == "search" && !href.is_empty() {
            let full = resolve_relative_url(base_url, href);
            if typ.contains("opensearchdescription") {
                opensearch_url = Some(full);
            } else if full.contains("{searchTerms}") {
                search_template = Some(full);
            }
        }
    }

    let mut items = Vec::new();
    for entry in doc.descendants().filter(|n| n.tag_name().name() == "entry") {
        let title = entry
            .children()
            .find(|c| c.tag_name().name() == "title")
            .and_then(|c| c.text())
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() {
            continue;
        }
        let id = entry
            .children()
            .find(|c| c.tag_name().name() == "id")
            .and_then(|c| c.text())
            .unwrap_or(&title)
            .trim()
            .to_string();
        let authors: Vec<String> = entry
            .children()
            .filter(|c| c.tag_name().name() == "author")
            .filter_map(|a| {
                a.children()
                    .find(|n| n.tag_name().name() == "name")
                    .and_then(|n| n.text())
            })
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        let description = entry
            .children()
            .find(|c| matches!(c.tag_name().name(), "summary" | "content"))
            .and_then(|c| c.text())
            .unwrap_or("")
            .trim()
            .to_string();
        let publisher = entry
            .children()
            .find(|c| c.tag_name().name() == "publisher")
            .and_then(|c| c.text())
            .unwrap_or("")
            .trim()
            .to_string();
        let year = entry
            .children()
            .find(|c| matches!(c.tag_name().name(), "issued" | "updated" | "published"))
            .and_then(|c| c.text())
            .map(|t| t.chars().take(4).collect::<String>())
            .unwrap_or_default();

        let mut cover_url = String::new();
        let mut download_url = String::new();
        let mut format = String::new();

        for link in entry.children().filter(|c| c.tag_name().name() == "link") {
            let rel = link.attribute("rel").unwrap_or("");
            let typ = link.attribute("type").unwrap_or("");
            let href = link.attribute("href").unwrap_or("");
            if href.is_empty() {
                continue;
            }
            if cover_url.is_empty()
                && (rel.contains("opds-spec.org/image") || rel == "http://opds-spec.org/image/thumbnail")
            {
                cover_url = resolve_relative_url(base_url, href);
            }
            let ext = opds_ext_from_mime(typ);
            if !ext.is_empty() && (rel.contains("acquisition") || rel.is_empty() || download_url.is_empty()) {
                // Prefer EPUB if multiple formats exist
                if download_url.is_empty() || ext == "epub" {
                    download_url = resolve_relative_url(base_url, href);
                    format = ext.to_string();
                }
            }
        }

        if !download_url.is_empty() {
            items.push(ExternalBookCandidate {
                id,
                title,
                authors,
                year,
                language: String::new(),
                format,
                size: String::new(),
                cover_url,
                publisher,
                description,
                download_url,
                source_id: source_id.to_string(),
                source_name: source_name.to_string(),
                source_kind: "opds".to_string(),
            });
        }
    }

    Ok((items, search_template, opensearch_url))
}

fn parse_opensearch_template(xml: &str, base_url: &str) -> Option<String> {
    let doc = Document::parse(xml).ok()?;
    for node in doc.descendants().filter(|n| n.tag_name().name() == "Url") {
        let typ = node.attribute("type").unwrap_or("");
        let tpl = node.attribute("template").unwrap_or("");
        if tpl.contains("{searchTerms}")
            && (typ.is_empty() || typ.contains("atom") || typ.contains("opds"))
        {
            return Some(resolve_relative_url(base_url, tpl));
        }
    }
    None
}

/// Extracts feed title and total entry count alongside parsed books and search links.
pub fn parse_opds_feed_meta(xml: &str) -> (String, usize) {
    let Ok(doc) = Document::parse(xml) else {
        return (String::new(), 0);
    };
    let title = doc
        .root_element()
        .children()
        .find(|n| n.tag_name().name() == "title")
        .and_then(|n| n.text())
        .unwrap_or("")
        .trim()
        .to_string();
    let total_entries = doc
        .descendants()
        .filter(|n| n.tag_name().name() == "entry")
        .count();
    (title, total_entries)
}

pub async fn opds_test(state: &SipState, payload: &Value) -> Result<Value> {
    let url = payload
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if url.is_empty() {
        return Err(anyhow!("请填写 OPDS 地址"));
    }
    let id = payload.get("id").and_then(Value::as_str).unwrap_or("");
    let user = payload
        .get("username")
        .and_then(Value::as_str)
        .unwrap_or("");
    let pass = payload
        .get("password")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if !id.is_empty() {
                get_opds_password(state, id)
            } else {
                String::new()
            }
        });
    let client = http_client(20)?;
    let resp = apply_basic_auth(client.get(url), user, &pass)
        .send()
        .await
        .map_err(|e| anyhow!("连接 OPDS 失败：{e}"))?;
    let status = resp.status();
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err(anyhow!(
            "该 OPDS 书库需要账号认证（HTTP {}），请填写用户名或密码后再测试",
            status.as_u16()
        ));
    }
    if !status.is_success() {
        return Err(anyhow!("OPDS 响应异常（HTTP {status}）"));
    }
    let xml = resp.text().await?;
    let (items, tpl, os_url) = parse_opds_feed(&xml, url, "test", "OPDS")?;
    let (feed_title, total_entries) = parse_opds_feed_meta(&xml);
    let nav_count = total_entries.saturating_sub(items.len());
    let fallback_search = url.to_ascii_lowercase().contains("search.opds");
    Ok(json!({
        "ok": true,
        "entryCount": items.len(),
        "navCount": nav_count,
        "hasSearch": tpl.is_some() || os_url.is_some() || fallback_search,
        "feedTitle": feed_title,
    }))
}

/// Concurrently probes common localhost OPDS 1.2 endpoints (loopback only, bypassing system proxy).
pub async fn opds_discover_local() -> Value {
    let candidates: &[(&str, &str)] = &[
        ("Calibre 内容服务器", "http://127.0.0.1:8080/opds"),
        ("本机 OPDS 书库", "http://127.0.0.1:8080/"),
        ("Calibre-Web", "http://127.0.0.1:8083/opds"),
        ("Komga", "http://127.0.0.1:25600/opds/v1.2/catalog"),
    ];
    let client = match Client::builder()
        .no_proxy()
        .user_agent("Sip-Book-Client/1.0")
        .timeout(Duration::from_millis(1500))
        .build()
    {
        Ok(c) => c,
        Err(_) => return json!({ "found": [] }),
    };

    let mut handles = Vec::with_capacity(candidates.len());
    for (fallback_name, url) in candidates {
        let client = client.clone();
        let name = (*fallback_name).to_string();
        let url_s = (*url).to_string();
        handles.push(tokio::spawn(async move {
            let resp = client.get(&url_s).send().await.ok()?;
            let status = resp.status();
            if status.as_u16() == 401 || status.as_u16() == 403 {
                let has_auth_hdr = resp.headers().contains_key("www-authenticate");
                if has_auth_hdr || url_s.contains("opds") {
                    return Some(json!({
                        "name": name,
                        "url": url_s,
                        "requiresAuth": true,
                        "entryCount": 0,
                        "navCount": 0,
                        "hasSearch": true,
                    }));
                }
                return None;
            }
            if !status.is_success() {
                return None;
            }
            let xml = resp.text().await.ok()?;
            let (items, tpl, os_url) = parse_opds_feed(&xml, &url_s, "local", &name).ok()?;
            let (feed_title, total_entries) = parse_opds_feed_meta(&xml);
            let nav_count = total_entries.saturating_sub(items.len());
            let final_name = if feed_title.trim().is_empty() {
                name
            } else {
                feed_title
            };
            Some(json!({
                "name": final_name,
                "url": url_s,
                "requiresAuth": false,
                "entryCount": items.len(),
                "navCount": nav_count,
                "hasSearch": tpl.is_some() || os_url.is_some(),
            }))
        }));
    }

    let mut found: Vec<Value> = Vec::new();
    let mut saw_8080_opds = false;
    for h in handles {
        if let Ok(Some(item)) = h.await {
            let u = item.get("url").and_then(Value::as_str).unwrap_or("");
            if u == "http://127.0.0.1:8080/opds" {
                saw_8080_opds = true;
            }
            if u == "http://127.0.0.1:8080/" && saw_8080_opds {
                continue;
            }
            found.push(item);
        }
    }
    json!({ "found": found })
}

pub async fn opds_search(state: &SipState, catalog_id: &str, query: &str) -> Result<Value> {
    let cat = load_opds(state)
        .into_iter()
        .find(|c| c.id == catalog_id)
        .ok_or_else(|| anyhow!("未找到 OPDS 书库"))?;
    let pass = get_opds_password(state, &cat.id);
    let client = http_client(25)?;
    let root_resp = apply_basic_auth(client.get(&cat.url), &cat.username, &pass)
        .send()
        .await
        .map_err(|e| anyhow!("访问 OPDS 书库失败：{e}"))?;
    if !root_resp.status().is_success() {
        return Err(anyhow!("OPDS 返回 HTTP {}", root_resp.status()));
    }
    let root_xml = root_resp.text().await?;
    let (root_items, mut tpl, os_url) = parse_opds_feed(&root_xml, &cat.url, &cat.id, &cat.name)?;
    let q = query.trim();
    if q.is_empty() {
        return Ok(json!({ "results": root_items }));
    }

    if tpl.is_none() {
        if let Some(os) = os_url {
            if let Ok(os_resp) = apply_basic_auth(client.get(&os), &cat.username, &pass)
                .send()
                .await
            {
                if os_resp.status().is_success() {
                    if let Ok(os_xml) = os_resp.text().await {
                        tpl = parse_opensearch_template(&os_xml, &os);
                    }
                }
            }
        }
    }

    if tpl.is_none() && cat.url.to_ascii_lowercase().contains("search.opds") {
        let sep = if cat.url.contains('?') { "&" } else { "?" };
        tpl = Some(format!("{}{sep}query={{searchTerms}}", cat.url));
    }

    if let Some(template) = tpl {
        let search_url = template.replace("{searchTerms}", &urlencoding::encode(q));
        let s_resp = apply_basic_auth(client.get(&search_url), &cat.username, &pass)
            .send()
            .await
            .map_err(|e| anyhow!("OPDS 检索失败：{e}"))?;
        if !s_resp.status().is_success() {
            return Err(anyhow!("OPDS 检索返回 HTTP {}", s_resp.status()));
        }
        let s_xml = s_resp.text().await?;
        let (items, _, _) = parse_opds_feed(&s_xml, &search_url, &cat.id, &cat.name)?;
        return Ok(json!({ "results": items }));
    }

    let low = q.to_lowercase();
    let filtered: Vec<ExternalBookCandidate> = root_items
        .into_iter()
        .filter(|b| {
            b.title.to_lowercase().contains(&low)
                || b.authors.iter().any(|a| a.to_lowercase().contains(&low))
        })
        .collect();
    Ok(json!({ "results": filtered }))
}

pub async fn opds_download(
    state: &SipState,
    catalog_id: &str,
    download_url: &str,
    title: &str,
    format: &str,
) -> Result<Value> {
    let cat = load_opds(state)
        .into_iter()
        .find(|c| c.id == catalog_id)
        .ok_or_else(|| anyhow!("未找到 OPDS 书库"))?;
    let pass = get_opds_password(state, &cat.id);
    let client = http_client(120)?;
    let resp = apply_basic_auth(client.get(download_url), &cat.username, &pass)
        .send()
        .await
        .map_err(|e| anyhow!("下载 OPDS 书籍失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(anyhow!("下载失败（HTTP {}）", resp.status()));
    }
    let bytes = resp.bytes().await?;
    if bytes.len() > MAX_OPDS_DOWNLOAD_BYTES {
        return Err(anyhow!("书籍体积超出 200 MB 上限"));
    }

    let dl_root = state.data_dir.join("plugin-downloads");
    std::fs::create_dir_all(&dl_root)?;
    let ext = if !format.trim().is_empty() {
        format.trim().to_ascii_lowercase()
    } else {
        "epub".to_string()
    };
    let safe_title: String = title
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(60)
        .collect();
    let fname = format!(
        "{}-{}.{}",
        if safe_title.is_empty() { "book" } else { &safe_title },
        now_ms(),
        ext
    );
    let tmp_path = dl_root.join(fname);
    std::fs::write(&tmp_path, &bytes)?;
    let out = import_book_from_path(state, &tmp_path.to_string_lossy(), false);
    let _ = std::fs::remove_file(&tmp_path);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_deep_link_and_github_blob_url() {
        let u = normalize_manifest_url(
            "sip://install-book-plugin?manifest=https%3A%2F%2Fgithub.com%2Fdemo%2Fplugin%2Fblob%2Fmain%2Fmanifest.json",
        )
        .unwrap();
        assert_eq!(
            u,
            "https://raw.githubusercontent.com/demo/plugin/main/manifest.json"
        );
        assert!(normalize_manifest_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn validates_manifest_constraints() {
        let valid: BookPluginManifest = serde_json::from_value(json!({
            "schemaVersion": 1,
            "id": "demo-catalog",
            "name": "Demo Catalog",
            "version": "1.0.0",
            "kind": "cli-json",
            "runtime": { "binaryName": "demo-cli", "detectInPath": true },
            "commands": {
                "search": { "args": ["search", "{query}", "--json"], "itemsPath": "books", "fields": { "id": "id", "title": "name" } },
                "download": { "args": ["download", "{id}", "--dir", "{dir}"], "pathField": "path" }
            }
        }))
        .unwrap();
        assert!(validate_manifest(&valid).is_ok());

        let mut bad_id = valid.clone();
        bad_id.id = "../evil".into();
        assert!(validate_manifest(&bad_id).is_err());

        let mut bad_bin = valid.clone();
        bad_bin.runtime.binary_name = "/bin/sh".into();
        assert!(validate_manifest(&bad_bin).is_err());

        let mut bad_login = valid;
        bad_login.auth = Some(PluginAuthSpec {
            login_terminal_command: Some("{bin} login; rm -rf /".into()),
            ..Default::default()
        });
        assert!(validate_manifest(&bad_login).is_err());
    }

    #[test]
    fn verifies_sha256_checksums_pass_and_tamper() {
        let data = b"hello world";
        let digest = hex::encode(Sha256::digest(data));
        let txt = format!("{digest}  demo_1.0.0_darwin_arm64.tar.gz\n");
        assert!(verify_sha256_checksums(&txt, "demo_1.0.0_darwin_arm64.tar.gz", data).is_ok());
        assert!(verify_sha256_checksums(&txt, "demo_1.0.0_darwin_arm64.tar.gz", b"tampered").is_err());
        assert!(verify_sha256_checksums(&txt, "other.tar.gz", data).is_err());
    }

    #[test]
    fn parses_opds_feed_and_opensearch() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <link rel="search" type="application/opensearchdescription+xml" href="/opds/search.xml"/>
  <entry>
    <id>urn:book:42</id>
    <title>Meditations</title>
    <author><name>Marcus Aurelius</name></author>
    <link rel="http://opds-spec.org/acquisition" type="application/epub+zip" href="/books/42.epub"/>
    <link rel="http://opds-spec.org/image/thumbnail" type="image/jpeg" href="/covers/42.jpg"/>
  </entry>
</feed>"#;
        let (items, tpl, os) = parse_opds_feed(xml, "https://books.example/opds", "s1", "Demo").unwrap();
        assert!(tpl.is_none());
        assert_eq!(os.as_deref(), Some("https://books.example/opds/search.xml"));
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Meditations");
        assert_eq!(items[0].download_url, "https://books.example/books/42.epub");
        assert_eq!(items[0].cover_url, "https://books.example/covers/42.jpg");
        assert_eq!(items[0].format, "epub");

        let (title, total_entries) = parse_opds_feed_meta(xml);
        assert_eq!(title, "");
        assert_eq!(total_entries, 1);

        let nav_xml = r#"<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Project Gutenberg</title>
  <link rel="search" type="application/opensearchdescription+xml" href="https://www.gutenberg.org/catalog/osd-books.xml"/>
  <entry>
    <id>popular</id>
    <title>Popular</title>
    <link rel="subsection" type="application/atom+xml;profile=opds-catalog" href="/ebooks/search.opds/?sort_order=downloads"/>
  </entry>
</feed>"#;
        let (nav_items, _, nav_os) = parse_opds_feed(nav_xml, "https://m.gutenberg.org/ebooks.opds/", "pg", "PG").unwrap();
        let (nav_title, nav_total) = parse_opds_feed_meta(nav_xml);
        assert_eq!(nav_title, "Project Gutenberg");
        assert_eq!(nav_total, 1);
        assert_eq!(nav_items.len(), 0);
        assert_eq!(nav_os.as_deref(), Some("https://www.gutenberg.org/catalog/osd-books.xml"));

        let os_xml = r#"<OpenSearchDescription><Url type="application/atom+xml" template="/search?q={searchTerms}"/></OpenSearchDescription>"#;
        assert_eq!(
            parse_opensearch_template(os_xml, "https://books.example/opds/search.xml").as_deref(),
            Some("https://books.example/search?q={searchTerms}")
        );
    }

    #[cfg(unix)]
    #[test]
    fn mock_cli_plugin_search_and_download_imports_book() {
        use std::os::unix::fs::PermissionsExt;
        let state_dir = tempfile::tempdir().unwrap();
        let state = crate::test_state::make_test_state(state_dir.path());
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("mock-book-cli.sh");
        std::fs::write(
            &script,
            r#"#!/bin/sh
if [ "$1" = "search" ]; then
  echo '{"books":[{"id":"b1:h1","name":"Mock Book","authors":["Alice"],"year":"2025","extension":"txt","size":"1 KB"}],"page":1,"total_pages":1}'
  exit 0
fi
if [ "$1" = "download" ]; then
  OUT="$4/mock_book.txt"
  echo "hello sip mock book" > "$OUT"
  echo "{\"path\":\"$OUT\",\"size\":20}"
  exit 0
fi
exit 1
"#,
        )
        .unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let manifest: BookPluginManifest = serde_json::from_value(json!({
            "schemaVersion": 1,
            "id": "mock-cli",
            "name": "Mock CLI",
            "version": "1.0.0",
            "kind": "cli-json",
            "runtime": { "binaryName": "mock-book-cli.sh" },
            "commands": {
                "search": {
                    "args": ["search", "{query}", "--json"],
                    "itemsPath": "books",
                    "pagePath": "page",
                    "totalPagesPath": "total_pages",
                    "fields": { "id": "id", "title": "name", "authors": "authors", "year": "year", "format": "extension", "size": "size" }
                },
                "download": {
                    "args": ["download", "{id}", "--dir", "{dir}"],
                    "pathField": "path"
                }
            }
        }))
        .unwrap();

        save_plugins(
            &state,
            &[InstalledBookPlugin {
                manifest,
                manifest_url: String::new(),
                binary_path: script.to_string_lossy().into_owned(),
                binary_source: "custom".into(),
                installed_version: "1.0.0".into(),
                enabled: true,
                installed_at: now_ms(),
            }],
        )
        .unwrap();

        let res = state
            .rt
            .block_on(plugin_search(&state, "mock-cli", "mock", 1, 10, None))
            .unwrap();
        let arr = res["results"].as_array().unwrap();
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["id"], "b1:h1");
        assert_eq!(arr[0]["title"], "Mock Book");

        let dl = state
            .rt
            .block_on(plugin_download(&state, "mock-cli", "b1:h1"))
            .unwrap();
        assert_eq!(dl["book"]["title"], "mock_book");
    }
}
