/**
 * [INPUT]: depends on webdav_client::WebDavClient, book_db::{BookDb, BookItem, BookBookmark, BookChatSession, sha256_bytes, supported_book_format}, rss_db::{RssDb, HighlightItem}, state::SipState, chrono, serde_json
 * [OUTPUT]: exports WebDavConfig, WebDavStatus, WebDavSyncReport, webdav_get_status, webdav_get_status_with_detect, webdav_save_config, webdav_test_connection, webdav_sync_now, ensure_book_downloaded, and core merge/sync engine
 * [POS]: Bidirectional WebDAV book library synchronization engine syncing books, covers, progress, bookmarks, highlights, AI chats, and drafts with zero-conflict semantic merging and on-demand cloud downloads
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::app_sync::{self, AppSyncReport, AppSyncScopes};
use crate::book_db::{
    sha256_bytes, supported_book_format, BookBookmark, BookChatSession, BookDb, BookItem,
};
use crate::rss_db::{HighlightItem, RssDb};
use crate::state::SipState;
use crate::webdav_client::{
    detect_cloud_folders, normalize_base_url, normalize_remote_dir, DetectedCloudFolder,
    LocalSyncClient, SyncTransport, WebDavClient,
};
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

const WEBDAV_CONFIG_KEY: &str = "webdav_config";
const WEBDAV_PASSWORD_KEY: &str = "webdav_password";
const WEBDAV_SYNC_MARKS_KEY: &str = "webdav_sync_marks";
const META_DIR: &str = "_sip";
const INDEX_PATH: &str = "_sip/index.json";
const STATE_DIR: &str = "_sip/state";
const COVERS_DIR: &str = "_sip/covers";
const REMOTE_SCAN_INTERVAL_MS: i64 = 15 * 60 * 1000;

static WEBDAV_SYNCING: AtomicBool = AtomicBool::new(false);

fn default_true() -> bool {
    true
}

fn default_remote_dir() -> String {
    "/SipBooks".to_string()
}

fn default_preset() -> String {
    "nutstore".to_string()
}

fn default_mode() -> String {
    "webdav".to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_mode")]
    pub mode: String, // "folder" | "webdav"
    #[serde(default)]
    pub local_folder: String,
    #[serde(default)]
    pub local_folder_label: String,
    #[serde(default = "default_preset")]
    pub preset: String,
    #[serde(default)]
    pub url: String,
    #[serde(default = "default_remote_dir")]
    pub remote_dir: String,
    #[serde(default)]
    pub username: String,
    #[serde(default = "default_true")]
    pub auto_sync: bool,
    #[serde(default = "default_true")]
    pub on_demand_download: bool,
    #[serde(default)]
    pub scan_subfolders: bool,
    #[serde(default)]
    pub last_sync_at: i64,
    #[serde(default)]
    pub last_remote_scan_at: i64,
    #[serde(default)]
    pub last_sync_summary: String,
    #[serde(default)]
    pub last_sync_error: String,
    #[serde(default)]
    pub last_index_etag: String,
    #[serde(default)]
    pub scopes: AppSyncScopes,
}

impl Default for WebDavConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: default_mode(),
            local_folder: String::new(),
            local_folder_label: String::new(),
            preset: default_preset(),
            url: String::new(),
            remote_dir: default_remote_dir(),
            username: String::new(),
            auto_sync: true,
            on_demand_download: true,
            scan_subfolders: false,
            last_sync_at: 0,
            last_remote_scan_at: 0,
            last_sync_summary: String::new(),
            last_sync_error: String::new(),
            last_index_etag: String::new(),
            scopes: AppSyncScopes::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavStatus {
    pub configured: bool,
    pub has_password: bool,
    pub syncing: bool,
    pub cloud_only_count: usize,
    pub synced_count: usize,
    #[serde(default)]
    pub detected_folders: Vec<DetectedCloudFolder>,
    pub config: WebDavConfig,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDavSyncReport {
    pub up_to_date: bool,
    pub uploaded_books: usize,
    pub downloaded_books: usize,
    pub cloud_added: usize,
    pub discovered_remote: usize,
    pub updated_states: usize,
    pub deleted_books: usize,
    #[serde(default)]
    pub app: AppSyncReport,
    pub synced_at: i64,
    pub summary: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteIndex {
    #[serde(default = "default_index_version")]
    version: u32,
    #[serde(default)]
    updated_at: i64,
    #[serde(default)]
    books: HashMap<String, RemoteIndexEntry>,
    #[serde(default)]
    deleted_books: HashMap<String, i64>,
    #[serde(default)]
    app_revision: i64,
}

fn default_index_version() -> u32 {
    1
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteIndexEntry {
    file_hash: String,
    remote_path: String,
    file_name: String,
    format: String,
    file_size: i64,
    title: String,
    author: String,
    language: String,
    status: String,
    progress_fraction: f64,
    last_read_at: i64,
    meta_updated_at: i64,
    state_updated_at: i64,
    #[serde(default)]
    cover_ext: String,
    #[serde(default)]
    cover_hash: String,
    added_at: i64,
    #[serde(default)]
    is_starter: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteBookState {
    file_hash: String,
    status: String,
    progress_fraction: f64,
    last_cfi: String,
    last_page: i64,
    total_pages: i64,
    current_chapter: String,
    reading_seconds: i64,
    last_read_at: i64,
    title: String,
    author: String,
    language: String,
    description: String,
    tags: String,
    publisher: String,
    isbn: String,
    rating: f64,
    meta_updated_at: i64,
    #[serde(default)]
    bookmarks: Vec<BookBookmark>,
    #[serde(default)]
    deleted_bookmarks: HashMap<String, i64>,
    #[serde(default)]
    highlights: Vec<HighlightItem>,
    #[serde(default)]
    deleted_highlights: HashMap<String, i64>,
    #[serde(default)]
    chats: Vec<BookChatSession>,
    #[serde(default)]
    deleted_chats: HashMap<String, i64>,
    #[serde(default)]
    draft_text: String,
    #[serde(default)]
    draft_updated_at: i64,
    #[serde(default)]
    updated_at: i64,
}

struct SyncLockGuard;
impl Drop for SyncLockGuard {
    fn drop(&mut self) {
        WEBDAV_SYNCING.store(false, Ordering::SeqCst);
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct BookSyncMark {
    local_sig: String,
    remote_ts: i64,
}

fn load_sync_marks(db: &BookDb) -> HashMap<String, BookSyncMark> {
    db.get_kv(WEBDAV_SYNC_MARKS_KEY)
        .and_then(|raw| serde_json::from_str::<HashMap<String, BookSyncMark>>(&raw).ok())
        .unwrap_or_default()
}

fn save_sync_marks(db: &BookDb, marks: &HashMap<String, BookSyncMark>) -> Result<()> {
    db.set_kv(WEBDAV_SYNC_MARKS_KEY, &serde_json::to_string(marks)?)
}

pub fn load_config(db: &BookDb) -> WebDavConfig {
    db.get_kv(WEBDAV_CONFIG_KEY)
        .and_then(|raw| serde_json::from_str::<WebDavConfig>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_config(db: &BookDb, cfg: &WebDavConfig) -> Result<()> {
    db.set_kv(WEBDAV_CONFIG_KEY, &serde_json::to_string(cfg)?)
}

fn get_password(state: &SipState) -> String {
    state
        .local_keys
        .lock()
        .get(WEBDAV_PASSWORD_KEY)
        .cloned()
        .unwrap_or_default()
}

pub fn webdav_get_status(state: &SipState) -> Result<Value> {
    webdav_get_status_with_detect(state, false)
}

pub fn webdav_get_status_with_detect(state: &SipState, detect_folders: bool) -> Result<Value> {
    let db = state.book_db.lock();
    let cfg = load_config(&db);
    let books = db.list_books().unwrap_or_default();
    let cloud_only_count = books
        .iter()
        .filter(|b| b.sync_status == "cloud_only")
        .count();
    let synced_count = books
        .iter()
        .filter(|b| b.sync_status == "synced" || b.sync_status == "cloud_only")
        .count();
    let has_password = !get_password(state).is_empty();
    let configured = if cfg.mode == "folder" {
        !cfg.local_folder.trim().is_empty()
    } else {
        !cfg.url.trim().is_empty() && !cfg.username.trim().is_empty() && has_password
    };
    let status = WebDavStatus {
        configured,
        has_password,
        syncing: WEBDAV_SYNCING.load(Ordering::SeqCst),
        cloud_only_count,
        synced_count,
        detected_folders: if detect_folders {
            detect_cloud_folders()
        } else {
            Vec::new()
        },
        config: cfg,
    };
    Ok(serde_json::to_value(status)?)
}

fn build_transport(cfg: &WebDavConfig, password: &str) -> Result<SyncTransport> {
    if cfg.mode == "folder" {
        return Ok(SyncTransport::LocalFolder(LocalSyncClient::new(
            &cfg.local_folder,
        )?));
    }
    if cfg.url.trim().is_empty() || cfg.username.trim().is_empty() || password.is_empty() {
        return Err(anyhow!("请先配置同步方式或填写 WebDAV 账号和密码"));
    }
    Ok(SyncTransport::WebDav(WebDavClient::new(
        &cfg.url,
        &cfg.remote_dir,
        &cfg.username,
        password,
    )?))
}

pub fn webdav_save_config(state: &SipState, payload: &Value) -> Result<Value> {
    let mut cfg = {
        let db = state.book_db.lock();
        load_config(&db)
    };
    let prev_mode = cfg.mode.clone();
    let prev_url = cfg.url.clone();
    let prev_dir = cfg.remote_dir.clone();
    let prev_local = cfg.local_folder.clone();

    if let Some(v) = payload.get("enabled").and_then(Value::as_bool) {
        cfg.enabled = v;
    }
    if let Some(v) = payload.get("mode").and_then(Value::as_str) {
        if matches!(v, "folder" | "webdav") {
            cfg.mode = v.to_string();
        }
    }
    if let Some(v) = payload.get("localFolder").and_then(Value::as_str) {
        cfg.local_folder = v.trim().to_string();
    }
    if let Some(v) = payload.get("localFolderLabel").and_then(Value::as_str) {
        cfg.local_folder_label = v.trim().to_string();
    }
    if let Some(v) = payload.get("preset").and_then(Value::as_str) {
        if !v.trim().is_empty() {
            cfg.preset = v.trim().to_string();
        }
    }
    if let Some(v) = payload.get("url").and_then(Value::as_str) {
        let clean = v.trim();
        cfg.url = if clean.is_empty() {
            String::new()
        } else {
            normalize_base_url(clean)?
        };
    }
    if let Some(v) = payload.get("remoteDir").and_then(Value::as_str) {
        cfg.remote_dir = normalize_remote_dir(v);
    }
    if let Some(v) = payload.get("username").and_then(Value::as_str) {
        cfg.username = v.trim().to_string();
    }
    if let Some(v) = payload.get("autoSync").and_then(Value::as_bool) {
        cfg.auto_sync = v;
    }
    if let Some(v) = payload.get("onDemandDownload").and_then(Value::as_bool) {
        cfg.on_demand_download = v;
    }
    if let Some(v) = payload.get("scanSubfolders").and_then(Value::as_bool) {
        if v != cfg.scan_subfolders {
            cfg.scan_subfolders = v;
            cfg.last_remote_scan_at = 0;
        }
    }
    if let Some(scopes_val) = payload.get("scopes") {
        if let Ok(parsed) = serde_json::from_value::<AppSyncScopes>(scopes_val.clone()) {
            cfg.scopes = parsed;
        }
    }
    if let Some(pw) = payload.get("password").and_then(Value::as_str) {
        if !pw.is_empty() {
            state.set_local_api_key(WEBDAV_PASSWORD_KEY, pw)?;
        }
    }
    if payload
        .get("clearPassword")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        state.set_local_api_key(WEBDAV_PASSWORD_KEY, "")?;
    }

    if cfg.mode != prev_mode
        || cfg.url != prev_url
        || cfg.remote_dir != prev_dir
        || cfg.local_folder != prev_local
    {
        cfg.last_index_etag.clear();
        cfg.last_remote_scan_at = 0;
        cfg.last_sync_error.clear();
        let _ = state.book_db.lock().set_kv(WEBDAV_SYNC_MARKS_KEY, "{}");
        app_sync::clear_app_sync_marks(state);
    }

    {
        let db = state.book_db.lock();
        save_config(&db, &cfg)?;
    }
    webdav_get_status(state)
}

pub fn webdav_disconnect(state: &SipState) -> Result<Value> {
    state.set_local_api_key(WEBDAV_PASSWORD_KEY, "")?;
    {
        let db = state.book_db.lock();
        save_config(&db, &WebDavConfig::default())?;
        let _ = db.set_kv(WEBDAV_SYNC_MARKS_KEY, "{}");
    }
    webdav_get_status_with_detect(state, true)
}

pub async fn webdav_test_connection(state: &SipState, payload: &Value) -> Result<Value> {
    let saved = {
        let db = state.book_db.lock();
        load_config(&db)
    };
    let mode = payload
        .get("mode")
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "folder" | "webdav"))
        .unwrap_or(&saved.mode);

    let (transport, display_dir) = if mode == "folder" {
        let folder = payload
            .get("localFolder")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&saved.local_folder);
        let client = LocalSyncClient::new(folder)?;
        let disp = client.root().to_string_lossy().to_string();
        (SyncTransport::LocalFolder(client), disp)
    } else {
        let url = payload
            .get("url")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&saved.url);
        let remote_dir = payload
            .get("remoteDir")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&saved.remote_dir);
        let username = payload
            .get("username")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&saved.username);
        let saved_pw = get_password(state);
        let password = payload
            .get("password")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(&saved_pw);

        if url.trim().is_empty() {
            return Err(anyhow!("请先填写网盘地址"));
        }
        if username.trim().is_empty() || password.is_empty() {
            return Err(anyhow!("请填写账号和密码"));
        }
        let client = WebDavClient::new(url, remote_dir, username, password)?;
        (SyncTransport::WebDav(client), normalize_remote_dir(remote_dir))
    };

    let res = transport.test_connection().await?;
    let remote_book_count = res
        .entries
        .iter()
        .filter(|e| !e.is_dir && !e.name.starts_with('.') && ext_of(&e.name).and_then(supported_book_format).is_some())
        .count();

    let message = if res.root_created {
        format!("✓ 目录就绪 · 已新建同步文件夹 {display_dir}")
    } else if remote_book_count > 0 {
        if mode == "folder" {
            format!("✓ 目录可用 · 发现 {remote_book_count} 本已有电子书")
        } else {
            format!(
                "✓ 连接正常 · {}ms · 发现 {remote_book_count} 本已有电子书",
                res.latency_ms
            )
        }
    } else if mode == "folder" {
        "✓ 同步文件夹可用".to_string()
    } else {
        format!("✓ 连接正常 · {}ms", res.latency_ms)
    };

    Ok(json!({
        "ok": true,
        "latencyMs": res.latency_ms,
        "rootCreated": res.root_created,
        "remoteBookCount": remote_book_count,
        "message": message,
    }))
}

pub async fn webdav_sync_now(state: &SipState, force_scan: bool) -> Result<Value> {
    if WEBDAV_SYNCING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(anyhow!("正在同步中，请稍候"));
    }
    let _guard = SyncLockGuard;

    let (cfg, password) = {
        let db = state.book_db.lock();
        (load_config(&db), get_password(state))
    };
    let client = build_transport(&cfg, &password)?;
    match run_sync_with_client(state, &client, cfg.clone(), force_scan).await {
        Ok(report) => {
            let status = webdav_get_status(state)?;
            Ok(json!({ "report": report, "status": status }))
        }
        Err(err) => {
            let msg = format!("{err:#}");
            let mut failed_cfg = cfg;
            failed_cfg.last_sync_error = msg.clone();
            let _ = save_config(&state.book_db.lock(), &failed_cfg);
            Err(anyhow!(msg))
        }
    }
}

pub async fn ensure_book_downloaded(state: &SipState, book_id: &str) -> Result<BookItem> {
    let book = state
        .book_db
        .lock()
        .get_book(book_id)?
        .ok_or_else(|| anyhow!("书籍不存在：{book_id}"))?;

    let needs_download = book.sync_status == "cloud_only"
        || book.file_path.trim().is_empty()
        || !Path::new(&book.file_path).is_file();
    if !needs_download {
        return Ok(book);
    }
    if book.remote_path.trim().is_empty() {
        return Err(anyhow!("本地文件不存在，且尚未同步到 WebDAV"));
    }

    let (cfg, password) = {
        let db = state.book_db.lock();
        (load_config(&db), get_password(state))
    };
    let client = build_transport(&cfg, &password)?;
    download_book_binary(state, &client, &book).await
}

async fn download_book_binary(
    state: &SipState,
    client: &SyncTransport,
    book: &BookItem,
) -> Result<BookItem> {
    let Some((bytes, _)) = client.get_bytes(&book.remote_path).await? else {
        return Err(anyhow!("WebDAV 上找不到原件：{}", book.remote_path));
    };
    let hash = sha256_bytes(&bytes);
    let file_size = bytes.len() as i64;
    let books_dir = state.book_db.lock().books_dir();
    std::fs::create_dir_all(&books_dir)?;

    let target = choose_local_book_path(&books_dir, &book.file_name, &book.format, &hash);
    std::fs::write(&target, &bytes)?;
    let target_str = target.to_string_lossy().to_string();

    let db = state.book_db.lock();
    // If this was a manually-dropped cloud book (empty hash) and another local row already had this exact hash, merge cleanly.
    if book.file_hash.is_empty() {
        if let Some(existing) = db.find_by_hash(&hash)? {
            if existing.id != book.id {
                db.update_book_sync_fields(
                    &existing.id,
                    "synced",
                    &book.remote_path,
                    Some(&target_str),
                    Some(&hash),
                    Some(file_size),
                )?;
                let _ = db.delete_book_from_sync(&book.id);
                db.mark_sync_dirty();
                return db
                    .get_book(&existing.id)?
                    .ok_or_else(|| anyhow!("同步后读取书籍失败"));
            }
        }
    }

    db.update_book_sync_fields(
        &book.id,
        "synced",
        &book.remote_path,
        Some(&target_str),
        Some(&hash),
        Some(file_size),
    )?;
    if book.file_hash.is_empty() {
        db.mark_sync_dirty();
    }
    db.get_book(&book.id)?
        .ok_or_else(|| anyhow!("下载后读取书籍失败"))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteBrowseItem {
    pub name: String,
    pub rel_path: String,
    pub is_dir: bool,
    pub format: String,
    pub size: i64,
    pub in_library: bool,
    pub local_book_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemotePickItem {
    pub rel_path: String,
    pub name: String,
    #[serde(default)]
    pub size: i64,
}

fn clean_rel_dir(raw: &str) -> String {
    raw.split('/')
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "." && *s != "..")
        .collect::<Vec<_>>()
        .join("/")
}

fn is_ignored_remote_name(name: &str) -> bool {
    name.starts_with('.') || name == META_DIR || name == ".sip" || name.starts_with("_sip_tmp_")
}

async fn discover_remote_entries(
    client: &SyncTransport,
    scan_subfolders: bool,
) -> Result<Vec<crate::webdav_client::WebDavEntry>> {
    let mut files = Vec::new();
    let mut queue: std::collections::VecDeque<(String, usize)> = std::collections::VecDeque::new();
    queue.push_back((String::new(), 0));
    let mut visited_dirs = 0usize;
    const MAX_DEPTH: usize = 4;
    const MAX_DIRS: usize = 60;

    while let Some((dir, depth)) = queue.pop_front() {
        let entries = match client.propfind(&dir, "1").await {
            Ok(list) => list,
            Err(_) if depth > 0 => continue,
            Err(e) => return Err(e),
        };
        for entry in entries {
            if is_ignored_remote_name(&entry.name) {
                continue;
            }
            if entry.is_dir {
                if scan_subfolders && depth < MAX_DEPTH && visited_dirs < MAX_DIRS {
                    visited_dirs += 1;
                    queue.push_back((entry.rel_path, depth + 1));
                }
            } else {
                files.push(entry);
            }
        }
    }
    Ok(files)
}

pub async fn webdav_browse_dir(state: &SipState, raw_rel_path: &str) -> Result<Value> {
    let (cfg, password) = {
        let db = state.book_db.lock();
        (load_config(&db), get_password(state))
    };
    let transport = build_transport(&cfg, &password)?;
    let clean_path = clean_rel_dir(raw_rel_path);
    let entries = match transport.propfind(&clean_path, "1").await {
        Ok(list) => list,
        Err(err) if clean_path.is_empty() => {
            let err_text = format!("{err:#}");
            if err_text.contains("404") || err_text.contains("409") || err_text.contains("不存在") {
                let _ = transport.ensure_root_dir().await?;
                transport.propfind("", "1").await?
            } else {
                return Err(err);
            }
        }
        Err(err) => return Err(err),
    };

    let existing_books = state.book_db.lock().list_books()?;
    let mut by_remote: HashMap<String, String> = HashMap::new();
    let mut by_name_size: HashMap<(String, i64), String> = HashMap::new();
    for b in existing_books {
        if !b.remote_path.is_empty() {
            by_remote.insert(b.remote_path.clone(), b.id.clone());
        }
        if b.file_size > 0 {
            by_name_size.insert((b.file_name.clone(), b.file_size), b.id.clone());
        }
    }

    let mut items = Vec::new();
    for entry in entries {
        if is_ignored_remote_name(&entry.name) {
            continue;
        }
        if entry.is_dir {
            items.push(RemoteBrowseItem {
                name: entry.name,
                rel_path: entry.rel_path,
                is_dir: true,
                format: String::new(),
                size: 0,
                in_library: false,
                local_book_id: None,
            });
        } else if let Some(fmt) = ext_of(&entry.name).and_then(supported_book_format) {
            let local_book_id = by_remote
                .get(&entry.rel_path)
                .cloned()
                .or_else(|| by_name_size.get(&(entry.name.clone(), entry.size)).cloned());
            items.push(RemoteBrowseItem {
                name: entry.name,
                rel_path: entry.rel_path,
                is_dir: false,
                format: fmt.to_string(),
                size: entry.size,
                in_library: local_book_id.is_some(),
                local_book_id,
            });
        }
    }

    items.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let parent_path = if clean_path.is_empty() {
        None
    } else {
        Some(
            clean_path
                .rsplit_once('/')
                .map(|(p, _)| p.to_string())
                .unwrap_or_default(),
        )
    };
    let root_label = if cfg.mode == "folder" {
        if cfg.local_folder_label.is_empty() {
            "云盘文件夹".to_string()
        } else {
            cfg.local_folder_label.clone()
        }
    } else {
        cfg.remote_dir.clone()
    };

    Ok(json!({
        "path": clean_path,
        "parentPath": parent_path,
        "rootLabel": root_label,
        "items": items,
    }))
}

pub async fn webdav_import_remote_items(
    state: &SipState,
    picks: Vec<RemotePickItem>,
    download_now: bool,
) -> Result<Value> {
    let (cfg, password) = {
        let db = state.book_db.lock();
        (load_config(&db), get_password(state))
    };
    let transport = build_transport(&cfg, &password)?;
    let now = chrono::Utc::now().timestamp_millis();
    let should_download = download_now || !cfg.on_demand_download;
    let mut imported: Vec<BookItem> = Vec::new();

    for pick in picks {
        let rel_path = clean_rel_dir(&pick.rel_path);
        if rel_path.is_empty() {
            continue;
        }
        let file_name = if pick.name.trim().is_empty() {
            rel_path.rsplit('/').next().unwrap_or(&rel_path).to_string()
        } else {
            pick.name.trim().to_string()
        };
        let Some(fmt) = ext_of(&file_name).and_then(supported_book_format) else {
            continue;
        };

        let _ = state.book_db.lock().clear_tombstone("book", &rel_path);
        if let Some(existing) = state.book_db.lock().find_by_remote_path(&rel_path)? {
            let ready = if should_download && existing.sync_status == "cloud_only" {
                download_book_binary(state, &transport, &existing).await?
            } else {
                existing
            };
            imported.push(ready);
            continue;
        }

        if should_download {
            let Some((bytes, _)) = transport.get_bytes(&rel_path).await? else {
                continue;
            };
            let hash = sha256_bytes(&bytes);
            if let Some(existing) = state.book_db.lock().find_by_hash(&hash)? {
                state.book_db.lock().update_book_sync_fields(
                    &existing.id,
                    "synced",
                    &rel_path,
                    None,
                    None,
                    None,
                )?;
                let refreshed = state
                    .book_db
                    .lock()
                    .get_book(&existing.id)?
                    .unwrap_or(existing);
                imported.push(refreshed);
                continue;
            }
            let books_dir = state.book_db.lock().books_dir();
            std::fs::create_dir_all(&books_dir)?;
            let target = choose_local_book_path(&books_dir, &file_name, fmt, &hash);
            std::fs::write(&target, &bytes)?;
            let book = BookItem {
                id: format!("book:dav:{}", &hash[..12.min(hash.len())]),
                file_path: target.to_string_lossy().to_string(),
                file_name: file_name.clone(),
                format: fmt.to_string(),
                file_size: bytes.len() as i64,
                file_hash: hash,
                title: file_stem_title(&file_name),
                author: String::new(),
                language: String::new(),
                cover_path: None,
                status: "unread".to_string(),
                progress_fraction: 0.0,
                last_cfi: String::new(),
                last_page: 1,
                total_pages: 0,
                current_chapter: String::new(),
                reading_seconds: 0,
                is_starter: false,
                starter_id: None,
                linked_only: false,
                source_tag: "webdav".to_string(),
                added_at: now,
                last_read_at: 0,
                highlight_count: 0,
                description: String::new(),
                tags: String::new(),
                publisher: String::new(),
                isbn: String::new(),
                rating: 0.0,
                audio_path: String::new(),
                sync_status: "synced".to_string(),
                remote_path: rel_path,
                meta_updated_at: now,
                serial_meta: None,
            };
            state.book_db.lock().upsert_book(&book)?;
            imported.push(book);
        } else {
            let path_hash = sha256_bytes(rel_path.as_bytes());
            let book = BookItem {
                id: format!("book:davpath:{}", &path_hash[..12]),
                file_path: String::new(),
                file_name: file_name.clone(),
                format: fmt.to_string(),
                file_size: pick.size,
                file_hash: String::new(),
                title: file_stem_title(&file_name),
                author: String::new(),
                language: String::new(),
                cover_path: None,
                status: "unread".to_string(),
                progress_fraction: 0.0,
                last_cfi: String::new(),
                last_page: 1,
                total_pages: 0,
                current_chapter: String::new(),
                reading_seconds: 0,
                is_starter: false,
                starter_id: None,
                linked_only: false,
                source_tag: "webdav".to_string(),
                added_at: now,
                last_read_at: 0,
                highlight_count: 0,
                description: String::new(),
                tags: String::new(),
                publisher: String::new(),
                isbn: String::new(),
                rating: 0.0,
                audio_path: String::new(),
                sync_status: "cloud_only".to_string(),
                remote_path: rel_path,
                meta_updated_at: 0,
                serial_meta: None,
            };
            state.book_db.lock().upsert_book(&book)?;
            imported.push(book);
        }
    }

    let first_book = imported.first().cloned();
    Ok(json!({
        "importedCount": imported.len(),
        "books": imported,
        "firstBook": first_book,
    }))
}

pub async fn run_sync_with_client(
    state: &SipState,
    client: &SyncTransport,
    mut cfg: WebDavConfig,
    force_scan: bool,
) -> Result<WebDavSyncReport> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut report = WebDavSyncReport {
        synced_at: now,
        ..Default::default()
    };

    let books_local_dirty = cfg.scopes.books && state.book_db.lock().sync_dirty_at() > cfg.last_sync_at;
    let should_scan_remote_root = cfg.scopes.books
        && (force_scan
            || cfg.last_remote_scan_at == 0
            || (now - cfg.last_remote_scan_at) >= REMOTE_SCAN_INTERVAL_MS);
    let app_local_dirty = app_sync::local_app_dirty(state, &cfg.scopes);

    // Unified 1-HEAD fast path when both books and all enabled app domains are clean locally
    if !force_scan
        && !books_local_dirty
        && !app_local_dirty
        && !should_scan_remote_root
        && !cfg.last_index_etag.is_empty()
    {
        if let Ok(Some(head)) = client.head(INDEX_PATH).await {
            if head.etag.as_deref() == Some(cfg.last_index_etag.as_str()) {
                cfg.last_sync_at = now;
                cfg.last_sync_error.clear();
                let _ = save_config(&state.book_db.lock(), &cfg);
                return Ok(WebDavSyncReport {
                    up_to_date: true,
                    synced_at: now,
                    summary: "已是最新".to_string(),
                    ..Default::default()
                });
            }
        }
    }

    let mut books_up_to_date = true;
    if cfg.scopes.books {
        books_up_to_date = run_books_sync_phase(state, client, &mut cfg, force_scan, now, &mut report).await?;
    }

    let app_report = app_sync::sync_all_domains(state, client, &cfg.scopes, force_scan).await?;
    let app_had_activity = app_report.any_activity();
    let app_pushed = app_report.any_pushed;
    report.app = app_report;
    report.up_to_date = books_up_to_date && !app_had_activity;
    report.summary = format_report_summary(&report);

    // Bump index.json app_revision when any app domain pushed changes so other devices invalidate their 1-HEAD fast path
    if app_pushed {
        let mut idx = match client.get_bytes(INDEX_PATH).await? {
            Some((bytes, _)) if !bytes.is_empty() => {
                serde_json::from_slice::<RemoteIndex>(&bytes).unwrap_or_default()
            }
            _ => RemoteIndex::default(),
        };
        idx.app_revision = now;
        idx.updated_at = idx.updated_at.max(now);
        let bytes = serde_json::to_vec(&idx)?;
        if let Some(et) = client
            .put_bytes(INDEX_PATH, bytes, "application/json; charset=utf-8")
            .await?
        {
            cfg.last_index_etag = et;
        } else if let Ok(Some(h)) = client.head(INDEX_PATH).await {
            if let Some(et) = h.etag {
                cfg.last_index_etag = et;
            }
        }
    }

    cfg.last_sync_at = now;
    cfg.last_sync_summary = report.summary.clone();
    cfg.last_sync_error.clear();
    {
        let db = state.book_db.lock();
        save_config(&db, &cfg)?;
    }

    Ok(report)
}

async fn run_books_sync_phase(
    state: &SipState,
    client: &SyncTransport,
    cfg: &mut WebDavConfig,
    force_scan: bool,
    now: i64,
    report: &mut WebDavSyncReport,
) -> Result<bool> {
    let local_dirty = state.book_db.lock().sync_dirty_at() > cfg.last_sync_at;
    let should_scan_remote_root = force_scan
        || cfg.last_remote_scan_at == 0
        || (now - cfg.last_remote_scan_at) >= REMOTE_SCAN_INTERVAL_MS;

    // Fast path: 1 HEAD request when idle and nothing changed locally
    if !force_scan && !local_dirty && !should_scan_remote_root && !cfg.last_index_etag.is_empty() {
        if let Ok(Some(head)) = client.head(INDEX_PATH).await {
            if head.etag.as_deref() == Some(cfg.last_index_etag.as_str()) {
                return Ok(true);
            }
        }
    }

    // Ensure directory layout on first run or when index is absent (propagate auth/network errors!)
    let mut index_opt = client.get_bytes(INDEX_PATH).await?;
    if index_opt.is_none() {
        let _ = client.ensure_root_dir().await?;
        client.ensure_dir(META_DIR).await?;
        client.ensure_dir(STATE_DIR).await?;
        client.ensure_dir(COVERS_DIR).await?;
        index_opt = client.get_bytes(INDEX_PATH).await?;
    }

    let (mut remote_index, mut current_etag) = match index_opt {
        Some((bytes, etag)) => {
            if bytes.is_empty() {
                (RemoteIndex::default(), etag.unwrap_or_default())
            } else {
                let parsed = serde_json::from_slice::<RemoteIndex>(&bytes)
                    .map_err(|_| anyhow!("云端同步索引格式损坏，已暂停同步以保护数据"))?;
                (parsed, etag.unwrap_or_default())
            }
        }
        None => (RemoteIndex::default(), String::new()),
    };

    let mut sync_marks = load_sync_marks(&state.book_db.lock());
    let mut index_dirty = false;

    // 1. Reconcile book deletion tombstones
    let local_book_tombstones = state.book_db.lock().list_tombstones("book", None)?;
    for (k, &del_ts) in &local_book_tombstones {
        let cur = remote_index.deleted_books.get(k).copied().unwrap_or(0);
        if del_ts > cur {
            remote_index.deleted_books.insert(k.clone(), del_ts);
            index_dirty = true;
        }
    }
    for (k, &del_ts) in &remote_index.deleted_books {
        let _ = state.book_db.lock().record_tombstone("book", k, k, del_ts);
    }

    // Apply deletions to remote index entries
    let hashes_to_remove_remote: Vec<String> = remote_index
        .books
        .iter()
        .filter_map(|(h, entry)| {
            let del_ts = remote_index.deleted_books.get(h).copied().unwrap_or(0);
            if del_ts > entry.added_at && del_ts > entry.state_updated_at {
                Some(h.clone())
            } else {
                None
            }
        })
        .collect();
    for h in hashes_to_remove_remote {
        if let Some(entry) = remote_index.books.remove(&h) {
            let _ = client.delete(&state_path(&h)).await;
            if !entry.cover_ext.is_empty() {
                let _ = client.delete(&cover_remote_path(&h, &entry.cover_ext)).await;
            }
            if !entry.is_starter && !entry.remote_path.is_empty() {
                let _ = client.delete(&entry.remote_path).await;
            }
            report.deleted_books += 1;
            index_dirty = true;
        }
    }

    // Apply remote deletions to local books (including manually dropped cloud placeholders by remote_path)
    let local_books_initial = state.book_db.lock().list_books()?;
    for book in &local_books_initial {
        if book.is_starter {
            continue;
        }
        let del_key = if !book.file_hash.is_empty() {
            &book.file_hash
        } else if !book.remote_path.is_empty() {
            &book.remote_path
        } else {
            continue;
        };
        let del_ts = remote_index
            .deleted_books
            .get(del_key)
            .copied()
            .unwrap_or(0);
        if del_ts > book.added_at && del_ts > book.last_read_at && del_ts > book.meta_updated_at {
            let _ = state.book_db.lock().delete_book_from_sync(&book.id);
            sync_marks.remove(del_key);
            report.deleted_books += 1;
        }
    }

    // 2. Build maps of local books (by file_hash)
    let local_books = state.book_db.lock().list_books()?;
    let mut local_by_hash: HashMap<String, BookItem> = HashMap::new();
    for b in local_books {
        if !b.file_hash.is_empty() && b.format != "legado" {
            local_by_hash.insert(b.file_hash.clone(), b);
        }
    }

    let mut used_remote_paths: HashSet<String> = remote_index
        .books
        .values()
        .map(|e| e.remote_path.clone())
        .filter(|p| !p.is_empty())
        .collect();

    // 3. Push local-only books (upload full binary for ALL sizes + cover + state)
    for (hash, mut local) in local_by_hash.clone() {
        if remote_index.books.contains_key(&hash) {
            continue;
        }
        let local_state = collect_local_book_state(state, &local)?;
        if local.is_starter && !has_user_activity(&local, &local_state) {
            continue;
        }

        let mut remote_path = String::new();
        if !local.is_starter && !local.file_path.is_empty() && Path::new(&local.file_path).is_file() {
            // Reuse existing remote file if this book was downloaded from a manually dropped file in WebDAV root
            let existing_remote_ok = if !local.remote_path.is_empty() {
                client.head(&local.remote_path).await.ok().flatten().is_some()
            } else {
                false
            };
            if existing_remote_ok {
                used_remote_paths.insert(local.remote_path.clone());
                remote_path = local.remote_path.clone();
            } else {
                let bytes = std::fs::read(&local.file_path)?;
                let desired = pick_remote_book_path(&local.file_name, &local.format, &hash, &used_remote_paths);
                client
                    .put_bytes(&desired, bytes, mime_for_format(&local.format))
                    .await?;
                used_remote_paths.insert(desired.clone());
                remote_path = desired;
                report.uploaded_books += 1;
            }
        }

        let (cover_ext, cover_hash) = upload_cover_if_present(client, &local).await?;
        let state_ts = local_state.updated_at.max(now);
        client
            .put_bytes(
                &state_path(&hash),
                serde_json::to_vec(&local_state)?,
                "application/json; charset=utf-8",
            )
            .await?;
        sync_marks.insert(
            hash.clone(),
            BookSyncMark {
                local_sig: state_signature(&local_state),
                remote_ts: state_ts,
            },
        );

        let entry = RemoteIndexEntry {
            file_hash: hash.clone(),
            remote_path: remote_path.clone(),
            file_name: local.file_name.clone(),
            format: local.format.clone(),
            file_size: local.file_size,
            title: local.title.clone(),
            author: local.author.clone(),
            language: local.language.clone(),
            status: local.status.clone(),
            progress_fraction: local.progress_fraction,
            last_read_at: local.last_read_at,
            meta_updated_at: local.meta_updated_at,
            state_updated_at: state_ts,
            cover_ext,
            cover_hash,
            added_at: local.added_at,
            is_starter: local.is_starter,
        };
        remote_index.books.insert(hash.clone(), entry);
        remote_index.deleted_books.remove(&hash);
        if !local.is_starter {
            local.sync_status = "synced".to_string();
            local.remote_path = remote_path.clone();
            state.book_db.lock().update_book_sync_fields(
                &local.id,
                "synced",
                &remote_path,
                None,
                None,
                None,
            )?;
        }
        index_dirty = true;
    }

    // 4. Pull remote-only books & merge shared books (skipping unchanged state GETs!)
    let remote_hashes: Vec<String> = remote_index.books.keys().cloned().collect();
    for hash in remote_hashes {
        let Some(mut entry) = remote_index.books.get(&hash).cloned() else {
            continue;
        };

        if let Some(mut local) = local_by_hash.get(&hash).cloned() {
            let local_state = collect_local_book_state(state, &local)?;
            let local_sig = state_signature(&local_state);
            let local_cover_hash = read_file_hash(local.cover_path.as_deref());
            let cover_in_sync = (entry.cover_hash.is_empty() && local_cover_hash.is_none())
                || (!entry.cover_hash.is_empty()
                    && local_cover_hash.as_deref() == Some(entry.cover_hash.as_str()));
            let binary_in_sync = (local.is_starter || !entry.remote_path.is_empty())
                && (local.sync_status != "cloud_only" || cfg.on_demand_download);

            if let Some(mark) = sync_marks.get(&hash) {
                if mark.local_sig == local_sig
                    && entry.state_updated_at <= mark.remote_ts
                    && cover_in_sync
                    && binary_in_sync
                {
                    continue;
                }
            }

            let remote_state: Option<RemoteBookState> = match client.get_bytes(&state_path(&hash)).await? {
                Some((bytes, _)) => serde_json::from_slice(&bytes).ok(),
                None => None,
            };

            // Book exists on both sides → zero-conflict semantic merge
            let merged = match remote_state {
                Some(ref rs) => merge_book_states(&local_state, rs),
                None => local_state.clone(),
            };

            // Cover sync
            let mut local_cover_path = local.cover_path.clone();
            if !entry.cover_ext.is_empty()
                && !entry.cover_hash.is_empty()
                && local_cover_hash.as_deref() != Some(entry.cover_hash.as_str())
                && (local_cover_hash.is_none() || entry.meta_updated_at > local.meta_updated_at)
            {
                if let Some(downloaded_cp) =
                    download_cover(state, client, &local.id, &hash, &entry.cover_ext).await?
                {
                    local_cover_path = Some(downloaded_cp);
                }
            } else if local_cover_hash.is_some()
                && local_cover_hash.as_deref() != Some(entry.cover_hash.as_str())
            {
                let (cext, chash) = upload_cover_if_present(client, &local).await?;
                if !chash.is_empty() {
                    entry.cover_ext = cext;
                    entry.cover_hash = chash;
                    index_dirty = true;
                }
            }

            // Ensure remote binary exists for non-starter local books
            if !local.is_starter
                && entry.remote_path.is_empty()
                && !local.file_path.is_empty()
                && Path::new(&local.file_path).is_file()
            {
                let bytes = std::fs::read(&local.file_path)?;
                let desired =
                    pick_remote_book_path(&local.file_name, &local.format, &hash, &used_remote_paths);
                client
                    .put_bytes(&desired, bytes, mime_for_format(&local.format))
                    .await?;
                used_remote_paths.insert(desired.clone());
                entry.remote_path = desired;
                report.uploaded_books += 1;
                index_dirty = true;
            }

            // Download binary immediately if on_demand_download is disabled and local is cloud_only
            if local.sync_status == "cloud_only" && !cfg.on_demand_download && !entry.remote_path.is_empty() {
                local.remote_path = entry.remote_path.clone();
                local = download_book_binary(state, client, &local).await?;
                report.downloaded_books += 1;
            } else if !local.is_starter && !entry.remote_path.is_empty() {
                local.remote_path = entry.remote_path.clone();
                if local.sync_status.is_empty() || local.sync_status == "local" {
                    local.sync_status = if !local.file_path.is_empty() && Path::new(&local.file_path).is_file() {
                        "synced".to_string()
                    } else {
                        "cloud_only".to_string()
                    };
                }
            }

            // Apply merged state locally
            let local_changed = apply_merged_state_locally(state, &mut local, &merged, local_cover_path)?;
            if local_changed {
                report.updated_states += 1;
            }

            // Push merged state back to remote if different from remote_state
            let merged_sig = state_signature(&merged);
            let remote_needs_write = remote_state
                .as_ref()
                .map(|rs| state_signature(rs) != merged_sig)
                .unwrap_or(true);
            if remote_needs_write {
                client
                    .put_bytes(
                        &state_path(&hash),
                        serde_json::to_vec(&merged)?,
                        "application/json; charset=utf-8",
                    )
                    .await?;
                entry.title = merged.title.clone();
                entry.author = merged.author.clone();
                entry.language = merged.language.clone();
                entry.status = merged.status.clone();
                entry.progress_fraction = merged.progress_fraction;
                entry.last_read_at = merged.last_read_at;
                entry.meta_updated_at = merged.meta_updated_at;
                entry.state_updated_at = merged.updated_at.max(now);
                remote_index.books.insert(hash.clone(), entry.clone());
                index_dirty = true;
            } else if index_dirty {
                remote_index.books.insert(hash.clone(), entry.clone());
            }
            sync_marks.insert(
                hash.clone(),
                BookSyncMark {
                    local_sig: merged_sig,
                    remote_ts: entry.state_updated_at,
                },
            );
        } else {
            // Remote-only book → add to local bookshelf (on-demand cloud placeholder or full download)
            if entry.is_starter {
                continue;
            }
            let remote_state: Option<RemoteBookState> = match client.get_bytes(&state_path(&hash)).await? {
                Some((bytes, _)) => serde_json::from_slice(&bytes).ok(),
                None => None,
            };
            let new_id = format!("book:dav:{}", &hash[..12.min(hash.len())]);
            let cover_path = if !entry.cover_ext.is_empty() {
                download_cover(state, client, &new_id, &hash, &entry.cover_ext).await?
            } else {
                None
            };

            let (file_path, sync_status) = if !cfg.on_demand_download && !entry.remote_path.is_empty() {
                if let Some((bytes, _)) = client.get_bytes(&entry.remote_path).await? {
                    let books_dir = state.book_db.lock().books_dir();
                    std::fs::create_dir_all(&books_dir)?;
                    let target = choose_local_book_path(&books_dir, &entry.file_name, &entry.format, &hash);
                    std::fs::write(&target, &bytes)?;
                    report.downloaded_books += 1;
                    (target.to_string_lossy().to_string(), "synced".to_string())
                } else {
                    report.cloud_added += 1;
                    (String::new(), "cloud_only".to_string())
                }
            } else {
                report.cloud_added += 1;
                (String::new(), "cloud_only".to_string())
            };

            let rs = remote_state.unwrap_or_else(|| RemoteBookState {
                file_hash: hash.clone(),
                status: entry.status.clone(),
                progress_fraction: entry.progress_fraction,
                last_page: 1,
                last_read_at: entry.last_read_at,
                title: entry.title.clone(),
                author: entry.author.clone(),
                language: entry.language.clone(),
                meta_updated_at: entry.meta_updated_at,
                updated_at: entry.state_updated_at,
                ..Default::default()
            });

            let mut new_book = BookItem {
                id: new_id,
                file_path,
                file_name: entry.file_name.clone(),
                format: entry.format.clone(),
                file_size: entry.file_size,
                file_hash: hash.clone(),
                title: if rs.title.is_empty() { entry.title.clone() } else { rs.title.clone() },
                author: if rs.author.is_empty() { entry.author.clone() } else { rs.author.clone() },
                language: rs.language.clone(),
                cover_path: cover_path.clone(),
                status: if rs.status.is_empty() { "unread".to_string() } else { rs.status.clone() },
                progress_fraction: rs.progress_fraction,
                last_cfi: rs.last_cfi.clone(),
                last_page: rs.last_page.max(1),
                total_pages: rs.total_pages,
                current_chapter: rs.current_chapter.clone(),
                reading_seconds: rs.reading_seconds,
                is_starter: false,
                starter_id: None,
                linked_only: false,
                source_tag: "webdav".to_string(),
                added_at: if entry.added_at > 0 { entry.added_at } else { now },
                last_read_at: rs.last_read_at,
                highlight_count: 0,
                description: rs.description.clone(),
                tags: rs.tags.clone(),
                publisher: rs.publisher.clone(),
                isbn: rs.isbn.clone(),
                rating: rs.rating,
                audio_path: String::new(),
                sync_status,
                remote_path: entry.remote_path.clone(),
                meta_updated_at: rs.meta_updated_at,
                serial_meta: None,
            };
            state.book_db.lock().upsert_book(&new_book)?;
            apply_merged_state_locally(state, &mut new_book, &rs, cover_path)?;
            sync_marks.insert(
                hash.clone(),
                BookSyncMark {
                    local_sig: state_signature(&rs),
                    remote_ts: entry.state_updated_at,
                },
            );
        }
    }

    // 5. Discover manually dropped ebook files sitting in remote root (and subfolders if enabled)
    if should_scan_remote_root {
        if let Ok(entries) = discover_remote_entries(client, cfg.scan_subfolders).await {
            cfg.last_remote_scan_at = now;
            let indexed_paths: HashSet<String> = remote_index
                .books
                .values()
                .map(|e| e.remote_path.clone())
                .collect();

            for entry in entries {
                if entry.is_dir || is_ignored_remote_name(&entry.name) {
                    continue;
                }
                let Some(fmt) = ext_of(&entry.name).and_then(supported_book_format) else {
                    continue;
                };
                if indexed_paths.contains(&entry.rel_path) {
                    continue;
                }
                if remote_index.deleted_books.contains_key(&entry.rel_path) {
                    continue;
                }
                if state
                    .book_db
                    .lock()
                    .find_by_remote_path(&entry.rel_path)?
                    .is_some()
                {
                    continue;
                }

                if !cfg.on_demand_download {
                    if let Some((bytes, _)) = client.get_bytes(&entry.rel_path).await? {
                        let hash = sha256_bytes(&bytes);
                        if state.book_db.lock().find_by_hash(&hash)?.is_none() {
                            let books_dir = state.book_db.lock().books_dir();
                            std::fs::create_dir_all(&books_dir)?;
                            let target =
                                choose_local_book_path(&books_dir, &entry.name, fmt, &hash);
                            std::fs::write(&target, &bytes)?;
                            let title = file_stem_title(&entry.name);
                            let book = BookItem {
                                id: format!("book:dav:{}", &hash[..12.min(hash.len())]),
                                file_path: target.to_string_lossy().to_string(),
                                file_name: entry.name.clone(),
                                format: fmt.to_string(),
                                file_size: bytes.len() as i64,
                                file_hash: hash.clone(),
                                title: title.clone(),
                                author: String::new(),
                                language: String::new(),
                                cover_path: None,
                                status: "unread".to_string(),
                                progress_fraction: 0.0,
                                last_cfi: String::new(),
                                last_page: 1,
                                total_pages: 0,
                                current_chapter: String::new(),
                                reading_seconds: 0,
                                is_starter: false,
                                starter_id: None,
                                linked_only: false,
                                source_tag: "webdav".to_string(),
                                added_at: now,
                                last_read_at: 0,
                                highlight_count: 0,
                                description: String::new(),
                                tags: String::new(),
                                publisher: String::new(),
                                isbn: String::new(),
                                rating: 0.0,
                                audio_path: String::new(),
                                sync_status: "synced".to_string(),
                                remote_path: entry.rel_path.clone(),
                                meta_updated_at: now,
                                serial_meta: None,
                            };
                            state.book_db.lock().upsert_book(&book)?;
                            let st = collect_local_book_state(state, &book)?;
                            client
                                .put_bytes(
                                    &state_path(&hash),
                                    serde_json::to_vec(&st)?,
                                    "application/json; charset=utf-8",
                                )
                                .await?;
                            remote_index.books.insert(
                                hash.clone(),
                                RemoteIndexEntry {
                                    file_hash: hash,
                                    remote_path: entry.rel_path.clone(),
                                    file_name: entry.name.clone(),
                                    format: fmt.to_string(),
                                    file_size: bytes.len() as i64,
                                    title,
                                    author: String::new(),
                                    language: String::new(),
                                    status: "unread".to_string(),
                                    progress_fraction: 0.0,
                                    last_read_at: 0,
                                    meta_updated_at: now,
                                    state_updated_at: now,
                                    cover_ext: String::new(),
                                    cover_hash: String::new(),
                                    added_at: now,
                                    is_starter: false,
                                },
                            );
                            index_dirty = true;
                            report.discovered_remote += 1;
                            report.downloaded_books += 1;
                        }
                    }
                } else {
                    // On-demand cloud placeholder for manually dropped remote file
                    let path_hash = sha256_bytes(entry.rel_path.as_bytes());
                    let book = BookItem {
                        id: format!("book:davpath:{}", &path_hash[..12]),
                        file_path: String::new(),
                        file_name: entry.name.clone(),
                        format: fmt.to_string(),
                        file_size: entry.size,
                        file_hash: String::new(),
                        title: file_stem_title(&entry.name),
                        author: String::new(),
                        language: String::new(),
                        cover_path: None,
                        status: "unread".to_string(),
                        progress_fraction: 0.0,
                        last_cfi: String::new(),
                        last_page: 1,
                        total_pages: 0,
                        current_chapter: String::new(),
                        reading_seconds: 0,
                        is_starter: false,
                        starter_id: None,
                        linked_only: false,
                        source_tag: "webdav".to_string(),
                        added_at: now,
                        last_read_at: 0,
                        highlight_count: 0,
                        description: String::new(),
                        tags: String::new(),
                        publisher: String::new(),
                        isbn: String::new(),
                        rating: 0.0,
                        audio_path: String::new(),
                        sync_status: "cloud_only".to_string(),
                        remote_path: entry.rel_path.clone(),
                        meta_updated_at: 0,
                        serial_meta: None,
                    };
                    state.book_db.lock().upsert_book(&book)?;
                    report.discovered_remote += 1;
                    report.cloud_added += 1;
                }
            }
        }
    }

    // 6. Persist updated index.json if anything changed
    if index_dirty {
        remote_index.updated_at = now;
        let bytes = serde_json::to_vec(&remote_index)?;
        let new_etag = client
            .put_bytes(INDEX_PATH, bytes, "application/json; charset=utf-8")
            .await?;
        if let Some(et) = new_etag {
            current_etag = et;
        } else if let Ok(Some(h)) = client.head(INDEX_PATH).await {
            if let Some(et) = h.etag {
                current_etag = et;
            }
        }
    }

    cfg.last_index_etag = current_etag;
    {
        let db = state.book_db.lock();
        let _ = save_sync_marks(&db, &sync_marks);
        db.clear_sync_dirty();
    }

    let books_changed = report.uploaded_books > 0
        || report.downloaded_books > 0
        || report.cloud_added > 0
        || report.updated_states > 0
        || report.deleted_books > 0;
    Ok(!books_changed)
}

fn format_report_summary(r: &WebDavSyncReport) -> String {
    let mut parts = Vec::new();
    if r.uploaded_books > 0 {
        parts.push(format!("上传 {} 本书", r.uploaded_books));
    }
    if r.downloaded_books > 0 {
        parts.push(format!("下载 {} 本书", r.downloaded_books));
    }
    if r.cloud_added > 0 {
        parts.push(format!("新增云端书 {} 本", r.cloud_added));
    }
    if r.updated_states > 0 {
        parts.push(format!("合并 {} 本进度与笔记", r.updated_states));
    }
    if r.deleted_books > 0 {
        parts.push(format!("清理 {} 本书", r.deleted_books));
    }
    parts.extend(r.app.format_parts());
    if parts.is_empty() {
        "已是最新".to_string()
    } else {
        parts.join(" · ")
    }
}

fn state_path(hash: &str) -> String {
    format!("{STATE_DIR}/{hash}.json")
}

fn cover_remote_path(hash: &str, ext: &str) -> String {
    format!("{COVERS_DIR}/{hash}.{ext}")
}

fn ext_of(name: &str) -> Option<&str> {
    Path::new(name).extension().and_then(|s| s.to_str())
}

fn file_stem_title(name: &str) -> String {
    Path::new(name)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("未命名书籍")
        .to_string()
}

fn sanitize_filename(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .take(120)
        .collect();
    if clean.trim().is_empty() {
        "book.epub".to_string()
    } else {
        clean
    }
}

fn pick_remote_book_path(
    file_name: &str,
    format: &str,
    hash: &str,
    used: &HashSet<String>,
) -> String {
    let mut candidate = sanitize_filename(file_name);
    if !candidate.to_ascii_lowercase().ends_with(&format!(".{format}")) {
        candidate = format!("{candidate}.{format}");
    }
    if !used.contains(&candidate) {
        return candidate;
    }
    let stem = Path::new(&candidate)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("book");
    format!("{stem}-{}.{format}", &hash[..6.min(hash.len())])
}

fn choose_local_book_path(books_dir: &Path, file_name: &str, format: &str, hash: &str) -> std::path::PathBuf {
    let safe = sanitize_filename(file_name);
    let mut target = books_dir.join(&safe);
    if target.exists() {
        let stem = target
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("book");
        target = books_dir.join(format!("{stem}-{}.{format}", &hash[..6.min(hash.len())]));
    }
    target
}

fn mime_for_format(fmt: &str) -> &'static str {
    match fmt {
        "epub" => "application/epub+zip",
        "pdf" => "application/pdf",
        "md" => "text/markdown; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "html" => "text/html; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn read_file_hash(path: Option<&str>) -> Option<String> {
    let p = path.map(str::trim).filter(|s| !s.is_empty())?;
    let bytes = std::fs::read(p).ok()?;
    Some(sha256_bytes(&bytes))
}

async fn upload_cover_if_present(
    client: &SyncTransport,
    book: &BookItem,
) -> Result<(String, String)> {
    let Some(ref cp) = book.cover_path else {
        return Ok((String::new(), String::new()));
    };
    let p = Path::new(cp);
    if !p.is_file() {
        return Ok((String::new(), String::new()));
    }
    let bytes = std::fs::read(p)?;
    if bytes.is_empty() {
        return Ok((String::new(), String::new()));
    }
    let ext = p
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|e| matches!(e.as_str(), "jpg" | "jpeg" | "png" | "webp"))
        .unwrap_or_else(|| "jpg".to_string());
    let mime = match ext.as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        _ => "image/jpeg",
    };
    let chash = sha256_bytes(&bytes);
    client
        .put_bytes(&cover_remote_path(&book.file_hash, &ext), bytes, mime)
        .await?;
    Ok((ext, chash))
}

async fn download_cover(
    state: &SipState,
    client: &SyncTransport,
    book_id: &str,
    book_hash: &str,
    ext: &str,
) -> Result<Option<String>> {
    let Some((bytes, _)) = client.get_bytes(&cover_remote_path(book_hash, ext)).await? else {
        return Ok(None);
    };
    if bytes.is_empty() {
        return Ok(None);
    }
    let covers_dir = state.book_db.lock().covers_dir();
    let cp = covers_dir.join(format!("{}.{ext}", book_id.replace(':', "_")));
    std::fs::write(&cp, &bytes)?;
    Ok(Some(cp.to_string_lossy().to_string()))
}

fn has_user_activity(book: &BookItem, st: &RemoteBookState) -> bool {
    book.last_read_at > 0
        || book.progress_fraction > 0.0
        || !st.bookmarks.is_empty()
        || !st.highlights.is_empty()
        || !st.chats.is_empty()
        || !st.draft_text.trim().is_empty()
}

fn collect_local_book_state(state: &SipState, book: &BookItem) -> Result<RemoteBookState> {
    let (bookmarks, chats, draft_text, draft_updated_at, del_bm, del_hl, del_chat) = {
        let db = state.book_db.lock();
        let bookmarks = db.list_bookmarks(&book.id)?;
        let chats = db.list_chats(&book.id)?;
        let (draft_text, draft_updated_at) = db.get_draft_with_ts(&book.id);
        let del_bm = db.list_tombstones("bookmark", Some(&book.file_hash))?;
        let del_hl = db.list_tombstones("highlight", Some(&book.file_hash))?;
        let del_chat = db.list_tombstones("chat", Some(&book.file_hash))?;
        (bookmarks, chats, draft_text, draft_updated_at, del_bm, del_hl, del_chat)
    };
    let highlights: Vec<HighlightItem> = state
        .rss_db
        .lock()
        .list_highlights(Some("book"), None)?
        .into_iter()
        .filter(|h| h.source_id == book.id)
        .collect();

    let max_ts = [
        book.last_read_at,
        book.meta_updated_at,
        draft_updated_at,
        bookmarks.iter().map(|b| b.created_at).max().unwrap_or(0),
        highlights.iter().map(|h| h.created_at).max().unwrap_or(0),
        chats.iter().map(|c| c.updated_at).max().unwrap_or(0),
        del_bm.values().copied().max().unwrap_or(0),
        del_hl.values().copied().max().unwrap_or(0),
        del_chat.values().copied().max().unwrap_or(0),
    ]
    .into_iter()
    .max()
    .unwrap_or(0);

    Ok(RemoteBookState {
        file_hash: book.file_hash.clone(),
        status: book.status.clone(),
        progress_fraction: book.progress_fraction,
        last_cfi: book.last_cfi.clone(),
        last_page: book.last_page,
        total_pages: book.total_pages,
        current_chapter: book.current_chapter.clone(),
        reading_seconds: book.reading_seconds,
        last_read_at: book.last_read_at,
        title: book.title.clone(),
        author: book.author.clone(),
        language: book.language.clone(),
        description: book.description.clone(),
        tags: book.tags.clone(),
        publisher: book.publisher.clone(),
        isbn: book.isbn.clone(),
        rating: book.rating,
        meta_updated_at: book.meta_updated_at,
        bookmarks,
        deleted_bookmarks: del_bm,
        highlights,
        deleted_highlights: del_hl,
        chats,
        deleted_chats: del_chat,
        draft_text,
        draft_updated_at,
        updated_at: max_ts,
    })
}

fn merge_tombstones(a: &HashMap<String, i64>, b: &HashMap<String, i64>) -> HashMap<String, i64> {
    let mut out = a.clone();
    for (k, &ts) in b {
        let cur = out.get(k).copied().unwrap_or(0);
        if ts > cur {
            out.insert(k.clone(), ts);
        }
    }
    out
}

fn norm_quote(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn merge_book_states(local: &RemoteBookState, remote: &RemoteBookState) -> RemoteBookState {
    // 1. Progress: LWW by last_read_at; reading_seconds = max
    let use_remote_progress = remote.last_read_at > local.last_read_at
        || (remote.last_read_at == local.last_read_at
            && remote.progress_fraction > local.progress_fraction);
    let prog = if use_remote_progress { remote } else { local };

    // 2. Metadata: LWW by meta_updated_at (prefer non-empty on ties)
    let use_remote_meta = remote.meta_updated_at > local.meta_updated_at;
    let pick_str = |l: &str, r: &str| -> String {
        if use_remote_meta {
            if !r.trim().is_empty() { r.to_string() } else { l.to_string() }
        } else if !l.trim().is_empty() {
            l.to_string()
        } else {
            r.to_string()
        }
    };

    // 3. Bookmarks: union + tombstones
    let deleted_bookmarks = merge_tombstones(&local.deleted_bookmarks, &remote.deleted_bookmarks);
    let mut bm_by_id: HashMap<String, BookBookmark> = HashMap::new();
    let mut bm_seen_loc: HashSet<(String, i64)> = HashSet::new();
    for bm in local.bookmarks.iter().chain(remote.bookmarks.iter()) {
        if deleted_bookmarks
            .get(&bm.id)
            .is_some_and(|&dt| dt >= bm.created_at)
        {
            continue;
        }
        if bm_by_id.contains_key(&bm.id) {
            continue;
        }
        let loc_key = (bm.cfi.clone(), bm.page);
        if !bm.cfi.is_empty() && bm_seen_loc.contains(&loc_key) {
            continue;
        }
        bm_seen_loc.insert(loc_key);
        bm_by_id.insert(bm.id.clone(), bm.clone());
    }
    let mut bookmarks: Vec<BookBookmark> = bm_by_id.into_values().collect();
    bookmarks.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| a.id.cmp(&b.id)));

    // 4. Highlights: union + content dedup + tombstones
    let deleted_highlights = merge_tombstones(&local.deleted_highlights, &remote.deleted_highlights);
    let mut hl_by_id: HashMap<String, HighlightItem> = HashMap::new();
    let mut hl_by_fp: HashMap<(String, String), String> = HashMap::new();
    for hl in local.highlights.iter().chain(remote.highlights.iter()) {
        if deleted_highlights
            .get(&hl.id)
            .is_some_and(|&dt| dt >= hl.created_at)
        {
            continue;
        }
        let fp = (norm_quote(&hl.quote_orig), hl.anchor_json.clone());
        let existing_id = if hl_by_id.contains_key(&hl.id) {
            Some(hl.id.clone())
        } else if !fp.0.is_empty() {
            hl_by_fp.get(&fp).cloned()
        } else {
            None
        };
        if let Some(eid) = existing_id {
            if let Some(cur) = hl_by_id.get_mut(&eid) {
                if cur.note.trim().is_empty() && !hl.note.trim().is_empty() {
                    cur.note = hl.note.clone();
                } else if hl.note.len() > cur.note.len() {
                    cur.note = hl.note.clone();
                }
                if cur.quote_zh.trim().is_empty() && !hl.quote_zh.trim().is_empty() {
                    cur.quote_zh = hl.quote_zh.clone();
                }
                if hl.color_updated_at > cur.color_updated_at
                    || (hl.color_updated_at == cur.color_updated_at
                        && hl.created_at > cur.created_at)
                {
                    cur.color = hl.color.clone();
                    cur.color_updated_at = hl.color_updated_at;
                }
            }
        } else {
            if !fp.0.is_empty() {
                hl_by_fp.insert(fp, hl.id.clone());
            }
            hl_by_id.insert(hl.id.clone(), hl.clone());
        }
    }
    let mut highlights: Vec<HighlightItem> = hl_by_id.into_values().collect();
    highlights.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| a.id.cmp(&b.id)));

    // 5. AI Companion Chats: union by session id + LWW by updated_at (tie-break by turns.len) + tombstones
    let deleted_chats = merge_tombstones(&local.deleted_chats, &remote.deleted_chats);
    let mut chat_by_id: HashMap<String, BookChatSession> = HashMap::new();
    for ch in local.chats.iter().chain(remote.chats.iter()) {
        if deleted_chats
            .get(&ch.id)
            .is_some_and(|&dt| dt >= ch.updated_at)
        {
            continue;
        }
        match chat_by_id.get(&ch.id) {
            Some(cur) => {
                if ch.updated_at > cur.updated_at
                    || (ch.updated_at == cur.updated_at && ch.turns.len() > cur.turns.len())
                {
                    chat_by_id.insert(ch.id.clone(), ch.clone());
                }
            }
            None => {
                chat_by_id.insert(ch.id.clone(), ch.clone());
            }
        }
    }
    let mut chats: Vec<BookChatSession> = chat_by_id.into_values().collect();
    chats.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));

    // 6. Draft: LWW by draft_updated_at
    let (draft_text, draft_updated_at) = if remote.draft_updated_at > local.draft_updated_at {
        (remote.draft_text.clone(), remote.draft_updated_at)
    } else {
        (local.draft_text.clone(), local.draft_updated_at)
    };

    RemoteBookState {
        file_hash: local.file_hash.clone(),
        status: prog.status.clone(),
        progress_fraction: prog.progress_fraction,
        last_cfi: prog.last_cfi.clone(),
        last_page: prog.last_page.max(1),
        total_pages: local.total_pages.max(remote.total_pages),
        current_chapter: prog.current_chapter.clone(),
        reading_seconds: local.reading_seconds.max(remote.reading_seconds),
        last_read_at: local.last_read_at.max(remote.last_read_at),
        title: pick_str(&local.title, &remote.title),
        author: pick_str(&local.author, &remote.author),
        language: pick_str(&local.language, &remote.language),
        description: pick_str(&local.description, &remote.description),
        tags: pick_str(&local.tags, &remote.tags),
        publisher: pick_str(&local.publisher, &remote.publisher),
        isbn: pick_str(&local.isbn, &remote.isbn),
        rating: if use_remote_meta && remote.rating > 0.0 {
            remote.rating
        } else if local.rating > 0.0 {
            local.rating
        } else {
            remote.rating
        },
        meta_updated_at: local.meta_updated_at.max(remote.meta_updated_at),
        bookmarks,
        deleted_bookmarks,
        highlights,
        deleted_highlights,
        chats,
        deleted_chats,
        draft_text,
        draft_updated_at,
        updated_at: local.updated_at.max(remote.updated_at),
    }
}

fn state_signature(s: &RemoteBookState) -> String {
    let normalized = json!({
        "status": s.status,
        "progress": (s.progress_fraction * 10000.0).round() as i64,
        "cfi": s.last_cfi,
        "page": s.last_page,
        "chapter": s.current_chapter,
        "sec": s.reading_seconds,
        "lastReadAt": s.last_read_at,
        "title": s.title,
        "author": s.author,
        "desc": s.description,
        "tags": s.tags,
        "bm": s.bookmarks.iter().map(|b| (&b.id, &b.cfi, b.page)).collect::<Vec<_>>(),
        "hl": s.highlights.iter().map(|h| (&h.id, &h.quote_orig, &h.note, &h.color, h.color_updated_at)).collect::<Vec<_>>(),
        "chats": s.chats.iter().map(|c| (&c.id, &c.title, c.turns.len(), c.updated_at)).collect::<Vec<_>>(),
        "draft": (&s.draft_text, s.draft_updated_at),
        "delBm": s.deleted_bookmarks,
        "delHl": s.deleted_highlights,
        "delChat": s.deleted_chats,
    });
    sha256_bytes(normalized.to_string().as_bytes())
}

fn apply_merged_state_locally(
    state: &SipState,
    book: &mut BookItem,
    merged: &RemoteBookState,
    cover_path: Option<String>,
) -> Result<bool> {
    let before = collect_local_book_state(state, book)?;
    let changed = state_signature(&before) != state_signature(merged) || book.cover_path != cover_path;

    book.status = merged.status.clone();
    book.progress_fraction = merged.progress_fraction;
    book.last_cfi = merged.last_cfi.clone();
    book.last_page = merged.last_page.max(1);
    book.total_pages = merged.total_pages;
    book.current_chapter = merged.current_chapter.clone();
    book.reading_seconds = merged.reading_seconds;
    book.last_read_at = merged.last_read_at;
    book.title = merged.title.clone();
    book.author = merged.author.clone();
    book.language = merged.language.clone();
    book.description = merged.description.clone();
    book.tags = merged.tags.clone();
    book.publisher = merged.publisher.clone();
    book.isbn = merged.isbn.clone();
    book.rating = merged.rating;
    book.meta_updated_at = merged.meta_updated_at;
    if cover_path.is_some() {
        book.cover_path = cover_path;
    }

    {
        let db = state.book_db.lock();
        db.apply_synced_book_state(book)?;

        // Sync bookmarks
        let keep_bm: HashSet<&str> = merged.bookmarks.iter().map(|b| b.id.as_str()).collect();
        for existing in db.list_bookmarks(&book.id)? {
            if !keep_bm.contains(existing.id.as_str()) {
                let _ = db.delete_bookmark_from_sync(&existing.id);
            }
        }
        for bm in &merged.bookmarks {
            let mut local_bm = bm.clone();
            local_bm.book_id = book.id.clone();
            db.add_bookmark(&local_bm)?;
        }
        for (k, &ts) in &merged.deleted_bookmarks {
            let _ = db.record_tombstone("bookmark", k, &book.file_hash, ts);
        }

        // Sync AI chats
        let keep_chat: HashSet<&str> = merged.chats.iter().map(|c| c.id.as_str()).collect();
        for existing in db.list_chats(&book.id)? {
            if !keep_chat.contains(existing.id.as_str()) {
                let _ = db.delete_chat_from_sync(&existing.id);
            }
        }
        for ch in &merged.chats {
            let mut local_ch = ch.clone();
            local_ch.book_id = book.id.clone();
            db.save_chat(&local_ch)?;
        }
        for (k, &ts) in &merged.deleted_chats {
            let _ = db.record_tombstone("chat", k, &book.file_hash, ts);
        }

        // Sync draft
        if merged.draft_updated_at > 0 || !merged.draft_text.is_empty() {
            db.save_draft_with_ts(&book.id, &merged.draft_text, merged.draft_updated_at)?;
        }

        for (k, &ts) in &merged.deleted_highlights {
            let _ = db.record_tombstone("highlight", k, &book.file_hash, ts);
        }
    }

    // Sync book highlights inside RssDb (remapping source_id & source_url to local book.id)
    {
        let rss: &RssDb = &state.rss_db.lock();
        let existing_hls: Vec<HighlightItem> = rss
            .list_highlights(Some("book"), None)?
            .into_iter()
            .filter(|h| h.source_id == book.id)
            .collect();
        let keep_hl: HashSet<&str> = merged.highlights.iter().map(|h| h.id.as_str()).collect();
        for existing in existing_hls {
            if !keep_hl.contains(existing.id.as_str()) {
                let _ = rss.delete_highlight(&existing.id);
            }
        }
        for hl in &merged.highlights {
            let mut local_hl = hl.clone();
            local_hl.source_kind = "book".to_string();
            local_hl.source_id = book.id.clone();
            local_hl.source_title = book.title.clone();
            local_hl.source_author = book.author.clone();
            if let Some((_, qs)) = local_hl.source_url.split_once('?') {
                local_hl.source_url = format!("sip://book/{}?{qs}", urlencoding::encode(&book.id));
            } else {
                local_hl.source_url = format!("sip://book/{}", urlencoding::encode(&book.id));
            }
            rss.insert_highlight(&local_hl)?;
        }
    }

    Ok(changed)
}

#[cfg(test)]
#[path = "webdav_tests.rs"]
mod tests;
