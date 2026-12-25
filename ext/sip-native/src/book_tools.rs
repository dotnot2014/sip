/**
 * [INPUT]: book_import 接收本地书籍。desktop_process 启动后台工具。Kindle 与笔记同步共用可移动卷列表。macOS 使用 say。其他系统通过 speech 查询和合成本机语音。desktop_files 转换本机路径与 file URL。depends on state::SipState, book_db, book_discovery, rusqlite, base64, std::process::Command, assets/book-engine/kindle-converter.cjs
 * [OUTPUT]: 拒绝持久化纯白封面。字体入库由 book_fonts 提供。exports local book/cover importers, native rusqlite Calibre library search & importer, Kindle wireless (KOReader & Native AZW3) transfer, and macOS native / extended TTS engines
 * [POS]: Desktop power-tool backend bringing full Qiaomu Reader Calibre, Kindle, Font, and TTS parity into Sip
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_db::sha256_bytes;
use crate::book_discovery::import_downloaded_book;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const KINDLE_CONVERTER_CJS_GZ: &[u8] = include_bytes!("../assets/book-engine/kindle-converter.cjs.gz");

pub use crate::book_import::{import_book_base64, import_book_from_path};

pub fn save_book_cover_data_url(state: &SipState, book_id: &str, data_url: &str) -> Result<Value> {
    let Some((header, b64)) = data_url.split_once(',') else {
        return Ok(json!({ "ok": false }));
    };
    let ext = if header.contains("png") { "png" } else if header.contains("webp") { "webp" } else { "jpg" };
    let bytes = B64.decode(b64)?;
    if bytes.len() < 120 {
        return Ok(json!({ "ok": false }));
    }
    if crate::book_extract::is_blank_white_image_bytes(&bytes) {
        return Ok(json!({ "ok": false, "reason": "blank_cover" }));
    }
    let db = state.book_db.lock();
    let cp = db
        .covers_dir()
        .join(format!("{}.{ext}", book_id.replace(':', "_")));
    std::fs::write(&cp, &bytes)?;
    db.update_book_meta(book_id, None, None, None, None, Some(&cp.to_string_lossy()))?;
    Ok(json!({ "ok": true, "coverUrl": state.book_server.cover_url(book_id) }))
}

// ── 2. Calibre Local Library (Native rusqlite Read-Only, Zero Python Needed!) ──
const CALIBRE_FORMATS: &[&str] = &["epub", "pdf", "fb2", "fbz", "azw3", "mobi", "azw", "cbz"];

pub fn calibre_detect(state: &SipState, configured: Option<&str>) -> Value {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(c) = configured.filter(|s| !s.trim().is_empty()) {
        candidates.push(PathBuf::from(c.trim()));
    }
    if let Some(saved) = state.book_db.lock().get_kv("calibre_path") {
        if !saved.trim().is_empty() {
            candidates.push(PathBuf::from(saved.trim()));
        }
    }
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join("Calibre Library"));
        candidates.push(home.join("Documents").join("Calibre Library"));
        candidates.push(home.join("Calibre 书库"));
        candidates.push(home.join("Books").join("Calibre Library"));
    }
    for dir in candidates {
        if dir.join("metadata.db").is_file() {
            let path_s = dir.to_string_lossy().to_string();
            let _ = state.book_db.lock().set_kv("calibre_path", &path_s);
            return json!({ "found": true, "path": path_s });
        }
    }
    json!({ "found": false, "path": "" })
}

pub fn calibre_search(state: &SipState, library_path: &str, query: &str, recent: bool, limit: i64) -> Result<Value> {
    let dir = Path::new(library_path.trim());
    let db_path = dir.join("metadata.db");
    if !db_path.is_file() {
        return Err(anyhow!("未在该目录找到 Calibre metadata.db：{}", dir.display()));
    }
    let _ = state.book_db.lock().set_kv("calibre_path", library_path.trim());

    let conn = Connection::open_with_flags(&db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let lim = limit.clamp(1, 80);

    let base_select = "SELECT b.id, b.title, b.path, b.has_cover, b.last_modified,
      COALESCE((SELECT group_concat(a.name, ' & ') FROM books_authors_link al JOIN authors a ON a.id=al.author WHERE al.book=b.id), '') AS authors,
      COALESCE((SELECT group_concat(d.format, ',') FROM data d WHERE d.book=b.id), '') AS formats,
      COALESCE((SELECT group_concat(d.format || ':' || d.uncompressed_size, ',') FROM data d WHERE d.book=b.id), '') AS sizes,
      COALESCE((SELECT group_concat(d.format || ':' || d.name, '||') FROM data d WHERE d.book=b.id), '') AS stems
      FROM books b ";

    let q = query.trim();
    let (sql, bind_term): (String, Option<String>) = if recent && q.is_empty() {
        (
            format!("{base_select} ORDER BY b.last_modified DESC LIMIT {lim}"),
            None,
        )
    } else if q.is_empty() {
        (
            format!("{base_select} ORDER BY b.last_modified DESC LIMIT {lim}"),
            None,
        )
    } else {
        let (field, term_raw) = if let Some((f, rest)) = q.split_once(':') {
            (f.trim().to_ascii_lowercase(), rest.trim())
        } else {
            (String::new(), q)
        };
        let like = format!("%{}%", term_raw.replace('%', " ").replace('_', " "));
        let where_clause = match field.as_str() {
            "title" => "WHERE b.title LIKE ?1 COLLATE NOCASE",
            "author" => "WHERE EXISTS (SELECT 1 FROM books_authors_link al JOIN authors a ON a.id=al.author WHERE al.book=b.id AND a.name LIKE ?1 COLLATE NOCASE)",
            "tag" => "WHERE EXISTS (SELECT 1 FROM books_tags_link tl JOIN tags t ON t.id=tl.tag WHERE tl.book=b.id AND t.name LIKE ?1 COLLATE NOCASE)",
            "format" => "WHERE EXISTS (SELECT 1 FROM data d WHERE d.book=b.id AND d.format LIKE ?1 COLLATE NOCASE)",
            _ => "WHERE b.title LIKE ?1 COLLATE NOCASE OR EXISTS (SELECT 1 FROM books_authors_link al JOIN authors a ON a.id=al.author WHERE al.book=b.id AND a.name LIKE ?1 COLLATE NOCASE) OR EXISTS (SELECT 1 FROM books_tags_link tl JOIN tags t ON t.id=tl.tag WHERE tl.book=b.id AND t.name LIKE ?1 COLLATE NOCASE)",
        };
        (
            format!("{base_select} {where_clause} ORDER BY b.last_modified DESC LIMIT {lim}"),
            Some(like),
        )
    };

    let mut stmt = conn.prepare(&sql)?;
    let mut results = Vec::new();
    let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<Value> {
        let id: i64 = r.get(0)?;
        let title: String = r.get(1)?;
        let rel_path: String = r.get(2)?;
        let has_cover: i64 = r.get(3)?;
        let authors: String = r.get(5)?;
        let formats_str: String = r.get(6)?;
        let sizes_str: String = r.get(7)?;
        let stems_str: String = r.get(8)?;

        let formats: Vec<String> = formats_str
            .split(',')
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| CALIBRE_FORMATS.contains(&s.as_str()))
            .collect();
        let preferred = CALIBRE_FORMATS
            .iter()
            .find(|f| formats.iter().any(|x| x == *f))
            .map(|s| s.to_string())
            .unwrap_or_default();

        let mut sizes = serde_json::Map::new();
        for p in sizes_str.split(',') {
            if let Some((f, sz)) = p.split_once(':') {
                if let Ok(n) = sz.parse::<i64>() {
                    sizes.insert(f.to_ascii_lowercase(), json!(n));
                }
            }
        }
        let mut stems = serde_json::Map::new();
        for p in stems_str.split("||") {
            if let Some((f, nm)) = p.split_once(':') {
                stems.insert(f.to_ascii_lowercase(), json!(nm));
            }
        }

        Ok(json!({
            "id": id,
            "title": title,
            "authors": authors,
            "relPath": rel_path,
            "hasCover": has_cover != 0,
            "formats": formats,
            "preferredFormat": preferred,
            "sizes": sizes,
            "stems": stems,
        }))
    };

    if let Some(like) = bind_term {
        let iter = stmt.query_map([like], map_row)?;
        for item in iter.flatten() {
            results.push(item);
        }
    } else {
        let iter = stmt.query_map([], map_row)?;
        for item in iter.flatten() {
            results.push(item);
        }
    }

    Ok(json!({ "books": results, "path": library_path }))
}

pub fn calibre_import_book(state: &SipState, payload: &Value) -> Result<Value> {
    let lib_dir = Path::new(
        payload
            .get("libraryPath")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("缺少 Calibre 书库路径"))?,
    );
    let rel_path = payload
        .get("relPath")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少书籍相对路径"))?;
    let format = payload
        .get("format")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少格式"))?
        .to_ascii_lowercase();
    let stem = payload.get("stem").and_then(Value::as_str).unwrap_or("");
    let title = payload.get("title").and_then(Value::as_str).unwrap_or("Book");
    let authors = payload.get("authors").and_then(Value::as_str).unwrap_or("");

    let book_dir = lib_dir.join(rel_path);
    let candidate = if !stem.is_empty() {
        book_dir.join(format!("{stem}.{format}"))
    } else {
        std::fs::read_dir(&book_dir)?
            .flatten()
            .map(|e| e.path())
            .find(|p| {
                p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case(&format))
            })
            .ok_or_else(|| anyhow!("在 Calibre 目录中找不到 .{format} 文件"))?
    };

    if !candidate.is_file() {
        return Err(anyhow!("找不到文件：{}", candidate.display()));
    }
    let bytes = std::fs::read(&candidate)?;
    if bytes.len() > 150 * 1024 * 1024 {
        return Err(anyhow!("书籍体积超过 150 MB 上限"));
    }

    let file_name = format!("{title}.{format}");
    let book = import_downloaded_book(state, &bytes, &file_name, title, authors, "calibre", None)?;

    // Copy Calibre cover.jpg if available
    let cover_src = book_dir.join("cover.jpg");
    if cover_src.is_file() {
        let dst = state
            .book_db
            .lock()
            .covers_dir()
            .join(format!("{}.jpg", book.id.replace(':', "_")));
        if std::fs::copy(&cover_src, &dst).is_ok() {
            let _ = state.book_db.lock().update_book_meta(
                &book.id,
                None,
                None,
                None,
                None,
                Some(&dst.to_string_lossy()),
            );
        }
    }

    let final_book = state.book_db.lock().get_book(&book.id)?.unwrap_or(book);
    Ok(json!({ "book": final_book }))
}

// ── 3. Wireless Send to Kindle (KOReader + Native Kindle + Offline AZW3) ─────
pub fn kindle_get_config(state: &SipState) -> Value {
    state
        .book_db
        .lock()
        .get_kv("kindle_config")
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .unwrap_or_else(|| {
            json!({
                "mode": "koreader",
                "host": "",
                "port": 2222,
                "user": "root",
                "paired": false,
                "remoteDir": "/mnt/us/documents"
            })
        })
}

pub fn kindle_save_config(state: &SipState, cfg: &Value) -> Result<Value> {
    state
        .book_db
        .lock()
        .set_kv("kindle_config", &cfg.to_string())?;
    Ok(cfg.clone())
}

pub fn kindle_find_usb(mode: &str) -> Value {
    kindle_on_volumes(mode, crate::desktop_files::kindle_roots())
}

fn kindle_on_volumes(mode: &str, roots: Vec<PathBuf>) -> Value {
    let mut found = Vec::new();
    for root in roots {
        let ver_file = root.join("system").join("version.txt");
        if !ver_file.symlink_metadata().is_ok_and(|m| m.is_file()) {
            continue;
        }
        let Ok(txt) = std::fs::read_to_string(ver_file) else { continue };
        if !txt.trim_start().starts_with("Kindle") { continue; }
        let has_koreader = root.join("koreader").join("koreader.sh").is_file();
        if mode == "koreader" && !has_koreader { continue; }
        let name = root.file_name().unwrap_or_else(||root.as_os_str());
        found.push(json!({
            "path": root.to_string_lossy(),
            "name": name.to_string_lossy(),
            "version": txt.lines().next().unwrap_or("Kindle").trim(),
            "hasKoreader": has_koreader,
        }));
    }
    json!({ "devices": found })
}

pub(crate) fn ensure_kindle_ssh_key(state: &SipState) -> Result<(PathBuf, String)> {
    let key_dir = state.data_dir.join("kindle");
    std::fs::create_dir_all(&key_dir)?;
    let priv_path = key_dir.join("id_ecdsa_sip");
    let pub_path = key_dir.join("id_ecdsa_sip.pub");
    if !priv_path.is_file() || !pub_path.is_file() {
        let out = crate::desktop_process::command("ssh-keygen")
            .args([
                "-t",
                "ecdsa",
                "-b",
                "256",
                "-N",
                "",
                "-C",
                "sip-reader",
                "-f",
                &priv_path.to_string_lossy(),
            ])
            .output()?;
        if !out.status.success() {
            return Err(anyhow!("生成 Kindle SSH 密钥失败"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&priv_path, std::fs::Permissions::from_mode(0o600));
        }
    }
    let pub_key = std::fs::read_to_string(&pub_path)?.trim().to_string();
    Ok((priv_path, pub_key))
}

pub fn kindle_pair_usb(state: &SipState, usb_path: &str, mode: &str) -> Result<Value> {
    let root = Path::new(usb_path.trim());
    if !root.join("system").join("version.txt").is_file() {
        return Err(anyhow!("所选路径不是有效的 Kindle USB 磁盘"));
    }
    let (_, pub_key) = ensure_kindle_ssh_key(state)?;
    let auth_path = if mode == "native" {
        let dir = root.join("usbnet").join("etc");
        std::fs::create_dir_all(&dir)?;
        dir.join("authorized_keys")
    } else {
        let dir = root.join("koreader").join("settings").join("SSH");
        std::fs::create_dir_all(&dir)?;
        dir.join("authorized_keys")
    };
    let mut existing = std::fs::read_to_string(&auth_path).unwrap_or_default();
    if !existing.contains(&pub_key) {
        if !existing.is_empty() && !existing.ends_with('\n') {
            existing.push('\n');
        }
        existing.push_str(&pub_key);
        existing.push('\n');
        std::fs::write(&auth_path, &existing)?;
    }

    let mut cfg = kindle_get_config(state);
    cfg["mode"] = json!(mode);
    cfg["port"] = json!(if mode == "native" { 22 } else { 2222 });
    cfg["paired"] = json!(true);
    kindle_save_config(state, &cfg)?;
    Ok(json!({ "paired": true, "config": cfg }))
}

pub fn kindle_test_connection(state: &SipState, host: &str, port: u16, mode: &str) -> Result<Value> {
    let clean_host = host.trim();
    if clean_host.is_empty() {
        return Err(anyhow!("请输入 Kindle 的局域网 IP 地址"));
    }
    let (priv_path, _) = ensure_kindle_ssh_key(state)?;
    let out = crate::desktop_process::command("ssh")
        .args([
            "-i",
            &priv_path.to_string_lossy(),
            "-p",
            &port.to_string(),
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=5",
            "-o",
            "StrictHostKeyChecking=accept-new",
            &format!("root@{clean_host}"),
            "echo SIP_KINDLE_OK",
        ])
        .output()?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(anyhow!("Kindle 连接失败，请确认设备已唤醒并开启 Wi-Fi/SSH：{err}"));
    }
    let mut cfg = kindle_get_config(state);
    cfg["host"] = json!(clean_host);
    cfg["port"] = json!(port);
    cfg["mode"] = json!(mode);
    cfg["paired"] = json!(true);
    kindle_save_config(state, &cfg)?;
    Ok(json!({ "ok": true, "config": cfg }))
}

fn convert_epub_to_azw3_if_needed(state: &SipState, src_path: &Path, title: &str) -> Result<(PathBuf, bool)> {
    let ext = src_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "epub" {
        return Ok((src_path.to_path_buf(), false));
    }
    let tmp_dir = state.data_dir.join("kindle").join("tmp");
    std::fs::create_dir_all(&tmp_dir)?;
    let converter_path = tmp_dir.join("kindle-converter.cjs");
    if !converter_path.is_file() {
        let mut dec = flate2::read::GzDecoder::new(KINDLE_CONVERTER_CJS_GZ);
        let mut raw = Vec::with_capacity(360_000);
        std::io::Read::read_to_end(&mut dec, &mut raw)?;
        std::fs::write(&converter_path, raw)?;
    }
    let out_azw3 = tmp_dir.join(format!("{}-{}.azw3", title.replace('/', "_"), chrono::Utc::now().timestamp_millis()));
    let runner_script = r#"
const fs = require('fs');
const conv = require(process.argv[1]);
const src = fs.readFileSync(process.argv[2]);
const fn = typeof conv === 'function' ? conv : (conv.convertEpubToAzw3 || conv.default);
if (typeof fn !== 'function') { process.exit(2); }
Promise.resolve(fn(src)).then(out => { fs.writeFileSync(process.argv[3], Buffer.from(out)); }).catch(() => process.exit(3));
"#;
    if let Ok(out) = crate::desktop_process::command("node")
        .args([
            "-e",
            runner_script,
            &converter_path.to_string_lossy(),
            &src_path.to_string_lossy(),
            &out_azw3.to_string_lossy(),
        ])
        .output()
    {
        if out.status.success() && out_azw3.is_file() {
            return Ok((out_azw3, true));
        }
    }
    // Fallback: try calibre ebook-convert if installed, else send original
    if let Ok(out) = crate::desktop_process::command("ebook-convert")
        .args([src_path.as_os_str(), out_azw3.as_os_str()])
        .output()
    {
        if out.status.success() && out_azw3.is_file() {
            return Ok((out_azw3, true));
        }
    }
    Ok((src_path.to_path_buf(), false))
}

pub fn kindle_send_file_path(state: &SipState, file_path: &Path, title: &str) -> Result<Value> {
    if !file_path.is_file() {
        return Err(anyhow!("待发送的文件不存在：{}", file_path.display()));
    }
    let cfg = kindle_get_config(state);
    let host = cfg
        .get("host")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| anyhow!("请先配对并填写 Kindle IP 地址"))?;
    let mode = cfg.get("mode").and_then(Value::as_str).unwrap_or("koreader");
    let port = cfg
        .get("port")
        .and_then(Value::as_u64)
        .unwrap_or(if mode == "native" { 22 } else { 2222 }) as u16;
    let remote_dir = cfg
        .get("remoteDir")
        .and_then(Value::as_str)
        .unwrap_or("/mnt/us/documents");

    let (priv_path, _) = ensure_kindle_ssh_key(state)?;
    let (send_path, converted) = if mode == "native" {
        convert_epub_to_azw3_if_needed(state, file_path, title)?
    } else {
        (file_path.to_path_buf(), false)
    };

    let fallback_name = file_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("book.epub");
    let dest_name = send_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(fallback_name);
    let remote_target = format!("root@{host}:{remote_dir}/{dest_name}");

    let out = crate::desktop_process::command("scp")
        .args([
            "-i",
            &priv_path.to_string_lossy(),
            "-P",
            &port.to_string(),
            "-o",
            "BatchMode=yes",
            "-o",
            "ConnectTimeout=8",
            "-o",
            "StrictHostKeyChecking=accept-new",
            &send_path.to_string_lossy(),
            &remote_target,
        ])
        .output()?;

    if converted {
        let _ = std::fs::remove_file(&send_path);
    }
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(anyhow!("发送到 Kindle 失败：{err}"));
    }

    // Native Kindle: request library refresh via dbus
    let mut scan_requested = false;
    if mode == "native" {
        if let Ok(r) = crate::desktop_process::command("ssh")
            .args([
                "-i",
                &priv_path.to_string_lossy(),
                "-p",
                &port.to_string(),
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=5",
                &format!("root@{host}"),
                "dbus-send --system /default com.lab126.powerd.resuming int32:1 || true",
            ])
            .output()
        {
            scan_requested = r.status.success();
        }
    }

    Ok(json!({
        "ok": true,
        "mode": mode,
        "converted": converted,
        "fileName": dest_name,
        "scanRequested": scan_requested,
    }))
}

pub fn kindle_send_book(state: &SipState, book_id: &str) -> Result<Value> {
    let book = state
        .book_db
        .lock()
        .get_book(book_id)?
        .ok_or_else(|| anyhow!("书籍不存在"))?;
    kindle_send_file_path(state, Path::new(&book.file_path), &book.title)
}

// ---- 系统音色与分段朗读 ----
#[cfg(not(target_os = "macos"))]
pub fn list_system_voices() -> Value {
    let voices: Vec<_> = subcast_core::speech::list_system_voices().into_iter().map(|v| {
        json!({"id": v.id, "name": v.name, "lang": v.lang, "quality": "standard", "sample": ""})
    }).collect();
    json!({ "voices": voices })
}

#[cfg(target_os = "macos")]
const MACOS_FILTERED_VOICES: &[&str] = &[
    "Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Good News",
    "Jester", "Junior", "Kathy", "Organ", "Ralph", "Superstar", "Trinoids", "Whisper",
    "Wobble", "Zarvox", "Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Rocko", "Sandy",
    "Shelley",
];

#[cfg(target_os = "macos")]
fn voice_base_key(name: &str) -> String {
    name.replace("(Premium)", "")
        .replace("(Enhanced)", "")
        .replace("(Compact)", "")
        .trim()
        .to_lowercase()
}

#[cfg(target_os = "macos")]
fn macos_friendly_voice_name(name: &str, lang: &str, quality: &str) -> String {
    let lower = name.to_lowercase();
    let region = if lang.starts_with("zh_CN") || lang.starts_with("zh-CN") {
        "普通话"
    } else if lang.starts_with("zh_TW") || lang.starts_with("zh-TW") {
        "台湾国语"
    } else if lang.starts_with("zh_HK") || lang.starts_with("zh-HK") {
        "粤语"
    } else if lang.starts_with("ja") {
        "日语"
    } else {
        "英文"
    };
    let tag = match quality {
        "premium" => "自然",
        "enhanced" => "增强",
        _ => "标准",
    };
    if lower.contains("yue") && lang.starts_with("zh") {
        return format!("{region} · 悦（{tag}女声）");
    }
    if lower.contains("lilian") {
        return format!("{region} · 丽莲（{tag}女声）");
    }
    if lower.contains("han") && lang.starts_with("zh") {
        return format!("{region} · 翰（{tag}男声）");
    }
    if lower.contains("linfei") {
        return format!("{region} · 林菲（Siri 自然女声）");
    }
    if lower.contains("yu-shu") || lower.contains("yushu") {
        return format!("{region} · 雨舒（Siri {tag}女声）");
    }
    if lower.contains("li-mu") || lower.contains("limu") {
        return format!("{region} · 李牧（Siri {tag}男声）");
    }
    if lower.contains("shufen") {
        return format!("{region} · 淑芬（自然女声）");
    }
    if lower.contains("tingting") {
        return format!("{region} · 婷婷（{tag}女声）");
    }
    if lower.contains("meijia") {
        return format!("{region} · 美佳（{tag}女声）");
    }
    if lower.contains("sinji") {
        return format!("{region} · 善怡（{tag}女声）");
    }
    if lower.contains("lili") {
        return format!("{region} · 莉莉（{tag}女声）");
    }
    if lower.contains("samantha") {
        return format!("{region} · 萨曼莎（{tag}女声）");
    }
    if lower.contains("daniel") {
        return format!("{region} · 丹尼尔（{tag}男声）");
    }
    if lower.contains("zoe") {
        return format!("{region} · 佐伊（{tag}女声）");
    }
    if lower.contains("evan") {
        return format!("{region} · 埃文（{tag}男声）");
    }
    if lower.contains("nora") {
        return format!("{region} · 诺拉（{tag}女声）");
    }
    let clean = name
        .replace(" (Premium)", "")
        .replace(" (Enhanced)", "")
        .replace(" (Compact)", "")
        .trim()
        .to_string();
    format!("{region} · {clean}（{tag}）")
}

#[cfg(target_os = "macos")]
fn is_filtered_macos_voice(name: &str) -> bool {
    let lower = name.to_lowercase();
    if lower.contains("eloquence") || lower.contains("super-compact") {
        return true;
    }
    let base = voice_base_key(name);
    MACOS_FILTERED_VOICES.iter().any(|n| {
        let nl = n.to_lowercase();
        base == nl || lower.starts_with(&format!("{nl} ("))
    })
}

#[cfg(target_os = "macos")]
fn quality_rank(quality: &str) -> u8 {
    match quality {
        "premium" => 0,
        "enhanced" => 1,
        _ => 2,
    }
}

#[cfg(target_os = "macos")]
fn lang_rank(lang: &str) -> u8 {
    if lang.starts_with("zh_CN") || lang.starts_with("zh-CN") {
        0
    } else if lang.starts_with("zh_TW") || lang.starts_with("zh-TW") {
        1
    } else if lang.starts_with("zh_HK") || lang.starts_with("zh-HK") {
        2
    } else if lang.starts_with("en_US")
        || lang.starts_with("en-US")
        || lang.starts_with("en_GB")
        || lang.starts_with("en-GB")
    {
        3
    } else if lang.starts_with("en") {
        4
    } else if lang.starts_with("ja") {
        5
    } else {
        6
    }
}

#[cfg(target_os = "macos")]
pub fn curate_macos_voices(raw: Vec<(String, String, String)>) -> Vec<Value> {
    let mut best: std::collections::HashMap<(String, String), (String, String, String, String)> =
        std::collections::HashMap::new();
    for (name, lang, sample) in raw {
        if name.is_empty() || lang.is_empty() || is_filtered_macos_voice(&name) {
            continue;
        }
        if !(lang.starts_with("zh") || lang.starts_with("en") || lang.starts_with("ja")) {
            continue;
        }
        let quality = if name.contains("Premium") {
            "premium"
        } else if name.contains("Enhanced") {
            "enhanced"
        } else {
            "standard"
        };
        let key = (lang.clone(), voice_base_key(&name));
        let replace = match best.get(&key) {
            None => true,
            Some((_, _, existing_q, existing_name)) => {
                (quality_rank(quality), &name) < (quality_rank(existing_q), existing_name)
            }
        };
        if replace {
            best.insert(key, (name, lang, quality.to_string(), sample));
        }
    }
    let mut list: Vec<_> = best.into_values().collect();
    list.sort_by(|a, b| {
        (lang_rank(&a.1), quality_rank(&a.2), &a.0)
            .cmp(&(lang_rank(&b.1), quality_rank(&b.2), &b.0))
    });
    list.into_iter()
        .map(|(name, lang, quality, sample)| {
            let friendly = macos_friendly_voice_name(&name, &lang, &quality);
            json!({
                "id": name,
                "name": name,
                "friendlyName": friendly,
                "lang": lang,
                "quality": quality,
                "sample": sample,
            })
        })
        .collect()
}

#[cfg(target_os = "macos")]
pub fn list_system_voices() -> Value {
    let mut raw = Vec::new();
    if let Ok(out) = crate::desktop_process::command("say").args(["-v", "?"]).output() {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            for line in stdout.lines() {
                let parts: Vec<&str> = line.split('#').collect();
                let left = parts.first().copied().unwrap_or("").trim();
                if left.is_empty() {
                    continue;
                }
                let mut tokens = left.rsplitn(2, char::is_whitespace);
                let lang = tokens.next().unwrap_or("").trim();
                let name = tokens.next().unwrap_or("").trim();
                if name.is_empty() || lang.is_empty() {
                    continue;
                }
                let sample = parts.get(1).copied().unwrap_or("").trim();
                raw.push((name.to_string(), lang.to_string(), sample.to_string()));
            }
        }
    }
    json!({ "voices": curate_macos_voices(raw) })
}

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn sip_macos_set_tts_now_playing(
        state: std::ffi::c_int,
        title_utf8: *const std::ffi::c_char,
        subtitle_utf8: *const std::ffi::c_char,
        current_idx: std::ffi::c_int,
        total_count: std::ffi::c_int,
        rate: f64,
    );
}

pub fn update_tts_now_playing(payload: &Value) -> Value {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        let state = match payload.get("state").and_then(Value::as_str).unwrap_or("stopped") {
            "playing" => 1,
            "paused" => 2,
            _ => 0,
        };
        let title = payload
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Sip · 细品");
        let subtitle = payload
            .get("subtitle")
            .and_then(Value::as_str)
            .unwrap_or("");
        let current_idx = payload.get("index").and_then(Value::as_i64).unwrap_or(0) as i32;
        let total_count = payload.get("total").and_then(Value::as_i64).unwrap_or(0) as i32;
        let rate = payload.get("rate").and_then(Value::as_f64).unwrap_or(1.0);
        if let (Ok(ctitle), Ok(csub)) = (CString::new(title), CString::new(subtitle)) {
            unsafe {
                sip_macos_set_tts_now_playing(
                    state,
                    ctitle.as_ptr(),
                    csub.as_ptr(),
                    current_idx,
                    total_count,
                    rate,
                );
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = payload;
    json!({ "ok": true })
}

pub async fn synthesize_book_tts(state: &SipState, payload: &Value) -> Result<Value> {
    let text = payload
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少朗读文本"))?;
    let engine = payload
        .get("engine")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("edge");
    let voice = payload.get("voice").and_then(Value::as_str).unwrap_or("");
    let rate = payload.get("rate").and_then(Value::as_f64).unwrap_or(1.0);

    #[cfg(target_os = "macos")]
    if engine == "macos" {
        let tmp = state.data_dir.join("tts_cache");
        std::fs::create_dir_all(&tmp)?;
        let wpm = (185.0 * rate.clamp(0.5, 2.0)).round() as i32;
        let hash = sha256_bytes(format!("mac|{voice}|{wpm}|{text}").as_bytes());
        let aiff = tmp.join(format!("{}.aiff", &hash[..16]));
        let m4a = tmp.join(format!("{}.m4a", &hash[..16]));
        if !m4a.is_file() {
            let mut cmd = crate::desktop_process::command("say");
            if !voice.is_empty() {
                cmd.args(["-v", voice]);
            }
            cmd.args(["-r", &wpm.to_string(), "-o", &aiff.to_string_lossy(), text]);
            let out = cmd.output()?;
            if !out.status.success() {
                return Err(anyhow!("macOS 本地语音合成失败"));
            }
            let conv = crate::desktop_process::command("afconvert")
                .args([
                    "-f",
                    "m4af",
                    "-d",
                    "aac",
                    &aiff.to_string_lossy(),
                    &m4a.to_string_lossy(),
                ])
                .output();
            let _ = std::fs::remove_file(&aiff);
            if conv.is_err() || !m4a.is_file() {
                return Err(anyhow!("macOS 语音编码失败"));
            }
        }
        return Ok(json!({
            "filePath": m4a.to_string_lossy(),
            "mime": "audio/mp4",
        }));
    }

    // Reuse Sip's unified TTS engine (Edge, Doubao, OpenAI, Qwen, MiniMax, ElevenLabs, Azure, Compatible)
    let mut synth_payload = payload.clone();
    synth_payload["text"] = json!(text);
    synth_payload["engine"] = json!(engine);
    // 兼容旧版保存的 macos 引擎。系统朗读始终留在本机。
    if matches!(engine, "system" | "macos") {
        synth_payload["engine"] = json!("system");
        synth_payload["protocol"] = json!("system");
    }
    if !voice.is_empty() {
        synth_payload["voice"] = json!(voice);
    }
    synth_payload["rate"] = json!(rate);
    crate::media::tts_preview(state, &synth_payload).await
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_voice_curation_filters_dedupes_and_labels() {
        let curated = super::curate_macos_voices(vec![
            ("Albert".into(), "en_US".into(), "".into()),
            ("Eddy (Chinese (China mainland))".into(), "zh_CN".into(), "".into()),
            ("Yue".into(), "zh_CN".into(), "".into()),
            ("Yue (Premium)".into(), "zh_CN".into(), "".into()),
            ("Samantha (Enhanced)".into(), "en_US".into(), "".into()),
            ("Samantha".into(), "en_US".into(), "".into()),
        ]);
        assert_eq!(curated.len(), 2);
        assert_eq!(curated[0]["id"], "Yue (Premium)");
        assert_eq!(curated[0]["friendlyName"], "普通话 · 悦（自然女声）");
        assert_eq!(curated[1]["id"], "Samantha (Enhanced)");
        assert_eq!(curated[1]["friendlyName"], "英文 · 萨曼莎（增强女声）");
    }

    #[test]
    fn windows_desktop_detects_only_matching_kindle_volumes() {
        let dir = tempfile::tempdir().unwrap();
        let device = dir.path().join("电子书 USB");
        let other = dir.path().join("照片");
        for (root, version) in [(&device, "Kindle 5.14\r\n"), (&other, "Storage")] {
            std::fs::create_dir_all(root.join("system")).unwrap();
            std::fs::write(root.join("system/version.txt"), version).unwrap();
        }
        let roots = vec![device.clone(), other];
        let list = super::kindle_on_volumes("native", roots.clone());
        assert_eq!(list["devices"].as_array().unwrap().len(), 1);
        assert_eq!(list["devices"][0]["name"], "电子书 USB");
        assert_eq!(list["devices"][0]["version"], "Kindle 5.14");
        assert_eq!(super::kindle_on_volumes("koreader", roots.clone())["devices"], serde_json::json!([]));
        std::fs::create_dir_all(device.join("koreader")).unwrap();
        std::fs::write(device.join("koreader/koreader.sh"), "").unwrap();
        assert_eq!(super::kindle_on_volumes("koreader", roots)["devices"][0]["hasKoreader"], true);
    }

    #[cfg(windows)]
    use super::*;

    #[cfg(windows)]
    #[test]
    fn windows_desktop_reads_the_installed_voice_with_legacy_settings() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(tmp.path());
        let installed = list_system_voices();
        let voices = installed["voices"].as_array().unwrap();
        if voices.is_empty() {
            println!("No system voices installed, verified empty picker");
            return Ok(());
        }
        let response = state.rt.block_on(synthesize_book_tts(&state, &json!({
            "engine":"macos", "voice":"Samantha", "text":"Read the whole article.", "rate":1.0
        })))?;
        let wav = std::fs::read(response["path"].as_str().unwrap())?;
        assert!(wav.starts_with(b"RIFF") && wav.len() > 1000);
        println!("Windows SAPI: {} voices, {} audio bytes", voices.len(), wav.len());
        Ok(())
    }
}
