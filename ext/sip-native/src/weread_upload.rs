/**
 * [INPUT]: depends on state::SipState, reqwest (redirect::none), hmac, sha1, hex, qrcode, image, base64, tokio, serde_json
 * [OUTPUT]: exports weread_upload_status, weread_upload_qr_start, weread_upload_qr_poll, weread_upload_logout, weread_upload_send_book, weread_upload_progress, weread_upload_cancel
 * [POS]: Native WeRead web QR login & Tencent COS direct personal-book upload (decoupled from official Agent Gateway sync)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use hmac::{Hmac, Mac};
use image::{ColorType, GrayImage, Luma};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use qrcode::QrCode;
use regex::Regex;
use reqwest::header::{COOKIE, ORIGIN, REFERER, SET_COOKIE};
use reqwest::redirect::Policy;
use reqwest::{Body, Client};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::io::Cursor;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncReadExt;

type HmacSha1 = Hmac<Sha1>;

const WEB_ORIGIN: &str = "https://weread.qq.com";
const COS_HOST_SUFFIX: &str = ".cos.accelerate.myqcloud.com";
const SESSION_KEY_SLOT: &str = "weread_upload_session";
const QR_LIFETIME_SECS: i64 = 5 * 60;
const MAX_TXT_BYTES: u64 = 20 * 1024 * 1024;
const MAX_BOOK_BYTES: u64 = 300 * 1024 * 1024;
const MAX_JSON_RESPONSE: usize = 1024 * 1024;
const NOTIFY_INTERVAL: Duration = Duration::from_secs(2);
const NOTIFY_MAX_ATTEMPTS: u32 = 90;

pub const IMPORT_FORMATS: &[&str] = &["epub", "pdf", "mobi", "azw3", "txt"];

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct WeReadWebCreds {
    #[serde(default)]
    wr_vid: String,
    #[serde(default)]
    wr_skey: String,
    #[serde(default)]
    wr_rt: String,
    #[serde(default)]
    wr_ql: String,
    #[serde(default)]
    name: String,
}

impl WeReadWebCreds {
    fn valid(&self) -> bool {
        !self.wr_vid.trim().is_empty() && !self.wr_skey.trim().is_empty()
    }

    fn cookie_header(&self) -> String {
        let mut parts = Vec::new();
        for (k, v) in [
            ("wr_vid", &self.wr_vid),
            ("wr_skey", &self.wr_skey),
            ("wr_rt", &self.wr_rt),
            ("wr_ql", &self.wr_ql),
        ] {
            if !v.trim().is_empty() {
                parts.push(format!("{k}={}", v.trim()));
            }
        }
        parts.join("; ")
    }
}

struct QrSession {
    uid: String,
    cookies: HashMap<String, String>,
    expires_at_ms: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct UploadTaskState {
    task_id: String,
    book_id: String,
    file_name: String,
    stage: String, // "prepare" | "upload" | "process" | "done" | "error" | "cancelled" | "session_expired" | "verification_required"
    sent: u64,
    total: u64,
    attempt: u32,
    attempts: u32,
    remote_book_id: Option<String>,
    already_existed: bool,
    error: Option<String>,
    cancelled: bool,
}

struct UploadTaskEntry {
    state: UploadTaskState,
    cancel_flag: Arc<AtomicBool>,
}

static QR_SESSIONS: Lazy<Mutex<HashMap<String, QrSession>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static UPLOAD_TASKS: Lazy<Mutex<HashMap<String, UploadTaskEntry>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static SEQ_COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn next_id(prefix: &str) -> String {
    let n = SEQ_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{}-{n}", now_ms())
}

fn bucket_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-z0-9][a-z0-9-]{0,62}$").expect("valid bucket regex"))
}

fn book_id_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z0-9_-]{1,64}$").expect("valid book id regex"))
}

fn build_http_client(timeout_secs: u64) -> Result<Client> {
    Client::builder()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| anyhow!("构建网络客户端失败：{e}"))
}

fn load_creds(state: &SipState) -> Option<WeReadWebCreds> {
    let raw = state
        .local_keys
        .lock()
        .get(SESSION_KEY_SLOT)
        .cloned()
        .or_else(|| state.reload_local_api_key(SESSION_KEY_SLOT))?;
    let creds: WeReadWebCreds = serde_json::from_str(&raw).ok()?;
    creds.valid().then_some(creds)
}

fn save_creds(state: &SipState, creds: &WeReadWebCreds) -> Result<()> {
    state.set_local_api_key(SESSION_KEY_SLOT, &serde_json::to_string(creds)?)
}

fn clear_creds(state: &SipState) -> Result<()> {
    state.set_local_api_key(SESSION_KEY_SLOT, "")
}

fn collect_set_cookies(headers: &reqwest::header::HeaderMap, map: &mut HashMap<String, String>) {
    for val in headers.get_all(SET_COOKIE) {
        if let Ok(raw) = val.to_str() {
            if let Some(first) = raw.split(';').next() {
                if let Some((k, v)) = first.split_once('=') {
                    let key = k.trim();
                    let val = v.trim();
                    if !key.is_empty() {
                        map.insert(key.to_string(), val.to_string());
                    }
                }
            }
        }
    }
}

fn format_cookie_map(map: &HashMap<String, String>) -> String {
    map.iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ")
}

fn render_qr_png_data_url(content: &str) -> Result<String> {
    let code = QrCode::new(content.as_bytes()).map_err(|e| anyhow!("生成二维码失败：{e}"))?;
    let width = code.width();
    let quiet: usize = 4;
    let scale: usize = 6;
    let total_px = ((width + quiet * 2) * scale) as u32;
    let mut img = GrayImage::from_pixel(total_px, total_px, Luma([255u8]));
    for y in 0..width {
        for x in 0..width {
            if code[(x, y)] == qrcode::Color::Dark {
                let px0 = ((x + quiet) * scale) as u32;
                let py0 = ((y + quiet) * scale) as u32;
                for dy in 0..scale as u32 {
                    for dx in 0..scale as u32 {
                        img.put_pixel(px0 + dx, py0 + dy, Luma([18u8]));
                    }
                }
            }
        }
    }
    let mut png_bytes = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new(Cursor::new(&mut png_bytes));
    image::ImageEncoder::write_image(
        encoder,
        img.as_raw(),
        total_px,
        total_px,
        ColorType::L8.into(),
    )
    .map_err(|e| anyhow!("编码二维码图片失败：{e}"))?;
    Ok(format!("data:image/png;base64,{}", B64.encode(png_bytes)))
}

fn extract_err_code(v: &Value) -> i64 {
    v.get("errCode")
        .or_else(|| v.get("errcode"))
        .and_then(Value::as_i64)
        .unwrap_or(0)
}

fn extract_err_msg(v: &Value) -> String {
    v.get("errMsg")
        .or_else(|| v.get("errmsg"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

fn parse_nickname(v: &Value) -> String {
    for key in ["name", "nickName", "nick"] {
        if let Some(s) = v.get(key).and_then(Value::as_str) {
            if !s.trim().is_empty() {
                return s.trim().to_string();
            }
        }
    }
    if let Some(s) = v
        .get("user")
        .and_then(|u| u.get("name"))
        .and_then(Value::as_str)
    {
        if !s.trim().is_empty() {
            return s.trim().to_string();
        }
    }
    String::new()
}

fn cos_escape(s: &str) -> String {
    urlencoding::encode(s).into_owned()
}

fn sha1_hex(s: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(s.as_bytes());
    hex::encode(hasher.finalize())
}

fn hmac_sha1_hex(key: &str, msg: &str) -> String {
    let mut mac = HmacSha1::new_from_slice(key.as_bytes()).expect("hmac accepts any key len");
    mac.update(msg.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Computes Tencent COS XML API signature (`q-sign-algorithm=sha1`).
pub(crate) fn cos_authorization(
    secret_id: &str,
    secret_key: &str,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    start: i64,
    end: i64,
) -> String {
    let key_time = format!("{start};{end}");
    let mut sorted: Vec<(String, String)> = headers
        .iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), (*v).to_string()))
        .collect();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));

    let names: Vec<String> = sorted.iter().map(|(k, _)| k.clone()).collect();
    let pairs: Vec<String> = sorted
        .iter()
        .map(|(k, v)| format!("{}={}", cos_escape(k), cos_escape(v)))
        .collect();

    let http_string = format!(
        "{}\n{}\n\n{}\n",
        method.to_ascii_lowercase(),
        path,
        pairs.join("&")
    );
    let string_to_sign = format!("sha1\n{key_time}\n{}\n", sha1_hex(&http_string));
    let sign_key = hmac_sha1_hex(secret_key, &key_time);
    let signature = hmac_sha1_hex(&sign_key, &string_to_sign);

    format!(
        "q-sign-algorithm=sha1&q-ak={secret_id}&q-sign-time={key_time}&q-key-time={key_time}&q-header-list={}&q-url-param-list=&q-signature={signature}",
        names.join(";")
    )
}

pub fn validate_import_file(path: &Path) -> Result<(String, String, u64)> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !IMPORT_FORMATS.contains(&ext.as_str()) {
        return Err(anyhow!(
            "微信读书网页传书仅支持 EPUB、PDF、MOBI、AZW3、TXT 格式（当前为 .{ext}）"
        ));
    }
    let meta = std::fs::metadata(path).map_err(|e| anyhow!("读取文件信息失败：{e}"))?;
    if !meta.is_file() {
        return Err(anyhow!("目标不是有效文件"));
    }
    let size = meta.len();
    if size == 0 {
        return Err(anyhow!("文件内容为空"));
    }
    let limit = if ext == "txt" {
        MAX_TXT_BYTES
    } else {
        MAX_BOOK_BYTES
    };
    if size > limit {
        return Err(anyhow!(
            "文件过大（{:.1} MB），微信读书对 {} 格式上限为 {} MB",
            size as f64 / (1024.0 * 1024.0),
            ext.to_ascii_uppercase(),
            limit / (1024 * 1024)
        ));
    }
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("book")
        .to_string();
    Ok((file_name, ext, size))
}

async fn read_json_limited(resp: reqwest::Response, label: &str) -> Result<(u16, Value)> {
    let status = resp.status().as_u16();
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| anyhow!("{label} 读取响应失败：{e}"))?;
    if bytes.len() > MAX_JSON_RESPONSE {
        return Err(anyhow!("{label} 响应体积异常"));
    }
    let v: Value = serde_json::from_slice(&bytes)
        .map_err(|_| anyhow!("{label} 返回了非 JSON 内容（HTTP {status}）"))?;
    Ok((status, v))
}

async fn fetch_nickname(client: &Client, creds: &WeReadWebCreds) -> Option<String> {
    let url = format!(
        "{WEB_ORIGIN}/web/user?userVid={}",
        urlencoding::encode(&creds.wr_vid)
    );
    let resp = client
        .get(&url)
        .header(REFERER, format!("{WEB_ORIGIN}/web/upload"))
        .header(COOKIE, creds.cookie_header())
        .send()
        .await
        .ok()?;
    let (status, v) = read_json_limited(resp, "WeRead 用户信息").await.ok()?;
    if status != 200 || extract_err_code(&v) < 0 {
        return None;
    }
    let name = parse_nickname(&v);
    (!name.is_empty()).then_some(name)
}

pub async fn weread_upload_status(state: &SipState, refresh_name: bool) -> Value {
    let Some(mut creds) = load_creds(state) else {
        return json!({ "loggedIn": false, "vid": "", "name": "" });
    };
    if refresh_name && creds.name.trim().is_empty() {
        if let Ok(client) = build_http_client(12) {
            if let Some(name) = fetch_nickname(&client, &creds).await {
                creds.name = name;
                let _ = save_creds(state, &creds);
            }
        }
    }
    json!({
        "loggedIn": true,
        "vid": creds.wr_vid,
        "name": creds.name,
    })
}

pub async fn weread_upload_qr_start(_state: &SipState) -> Result<Value> {
    let client = build_http_client(20)?;
    let resp = client
        .get(format!("{WEB_ORIGIN}/api/auth/getLoginUid"))
        .header(REFERER, format!("{WEB_ORIGIN}/"))
        .send()
        .await
        .map_err(|_| anyhow!("无法连接微信读书网页登录接口"))?;
    let mut cookies = HashMap::new();
    collect_set_cookies(resp.headers(), &mut cookies);
    let (status, data) = read_json_limited(resp, "WeRead 登录票据").await?;
    if status != 200 {
        return Err(anyhow!("微信读书登录票据获取失败（HTTP {status}）"));
    }
    let uid = data
        .get("uid")
        .or_else(|| data.get("UID"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if uid.is_empty() {
        return Err(anyhow!("微信读书未返回登录票据"));
    }

    let qr_url = format!("{WEB_ORIGIN}/web/confirm?uid={}", urlencoding::encode(&uid));
    let qr_data_url = render_qr_png_data_url(&qr_url)?;
    let expires_at_ms = now_ms() + QR_LIFETIME_SECS * 1000;
    let session_id = next_id("wrqr");
    QR_SESSIONS.lock().insert(
        session_id.clone(),
        QrSession {
            uid,
            cookies,
            expires_at_ms,
        },
    );
    Ok(json!({
        "sessionId": session_id,
        "qrDataUrl": qr_data_url,
        "expiresAt": expires_at_ms,
    }))
}

pub async fn weread_upload_qr_poll(
    state: &SipState,
    session_id: &str,
    otp: &str,
) -> Result<Value> {
    let (uid, mut cookies, expires_at_ms) = {
        let guard = QR_SESSIONS.lock();
        let Some(sess) = guard.get(session_id) else {
            return Ok(json!({ "status": "expired", "error": "二维码会话不存在，请刷新" }));
        };
        (sess.uid.clone(), sess.cookies.clone(), sess.expires_at_ms)
    };
    if now_ms() >= expires_at_ms {
        QR_SESSIONS.lock().remove(session_id);
        return Ok(json!({ "status": "expired" }));
    }

    let client = build_http_client(14)?;
    let url = format!(
        "{WEB_ORIGIN}/api/auth/getLoginInfo?uid={}&otp={}",
        urlencoding::encode(&uid),
        urlencoding::encode(otp.trim())
    );
    let mut req = client.get(&url).header(REFERER, format!("{WEB_ORIGIN}/"));
    let cookie_str = format_cookie_map(&cookies);
    if !cookie_str.is_empty() {
        req = req.header(COOKIE, cookie_str);
    }
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) if e.is_timeout() => return Ok(json!({ "status": "pending" })),
        Err(_) => return Err(anyhow!("轮询微信读书登录状态失败，请检查网络")),
    };
    collect_set_cookies(resp.headers(), &mut cookies);
    if let Some(sess) = QR_SESSIONS.lock().get_mut(session_id) {
        sess.cookies = cookies.clone();
    }
    let (status, data) = read_json_limited(resp, "WeRead 登录确认").await?;
    if status != 200 {
        return Err(anyhow!("微信读书登录确认失败（HTTP {status}）"));
    }

    let succeed = data
        .get("succeed")
        .or_else(|| data.get("Succeed"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if succeed {
        let mut creds = WeReadWebCreds {
            wr_vid: cookies.get("wr_vid").cloned().unwrap_or_default(),
            wr_skey: cookies.get("wr_skey").cloned().unwrap_or_default(),
            wr_rt: cookies.get("wr_rt").cloned().unwrap_or_default(),
            wr_ql: cookies.get("wr_ql").cloned().unwrap_or_default(),
            name: String::new(),
        };
        if !creds.valid() {
            return Err(anyhow!("微信读书未下发完整网页会话，请重新扫码"));
        }
        if let Some(name) = fetch_nickname(&client, &creds).await {
            creds.name = name;
        }
        save_creds(state, &creds)?;
        QR_SESSIONS.lock().remove(session_id);
        return Ok(json!({
            "status": "ok",
            "account": {
                "loggedIn": true,
                "vid": creds.wr_vid,
                "name": creds.name,
            }
        }));
    }

    let logic_code = data
        .get("logicCode")
        .or_else(|| data.get("LogicCode"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let mapped = match logic_code {
        "NEED_OTP" => "need_otp",
        "OTP_NOT_MATCH" => "otp_mismatch",
        "OTP_EXPIRED" | "QR_EXPIRED" => {
            QR_SESSIONS.lock().remove(session_id);
            "expired"
        }
        "LOGIN_CANCEL" | "LOGIN_DECLINED" => {
            QR_SESSIONS.lock().remove(session_id);
            "declined"
        }
        "LOGIN_TIMEOUT" | "" => "pending",
        _ => "pending",
    };
    Ok(json!({ "status": mapped }))
}

pub fn weread_upload_logout(state: &SipState) -> Result<Value> {
    clear_creds(state)?;
    Ok(json!({ "ok": true }))
}

fn update_task(task_id: &str, f: impl FnOnce(&mut UploadTaskState)) {
    if let Some(entry) = UPLOAD_TASKS.lock().get_mut(task_id) {
        f(&mut entry.state);
    }
}

pub fn weread_upload_progress(task_id: &str) -> Value {
    let guard = UPLOAD_TASKS.lock();
    match guard.get(task_id) {
        Some(entry) => json!({ "found": true, "task": entry.state }),
        None => json!({ "found": false, "task": Value::Null }),
    }
}

pub fn weread_upload_cancel(task_id: &str) -> Value {
    let mut guard = UPLOAD_TASKS.lock();
    if let Some(entry) = guard.get_mut(task_id) {
        entry.cancel_flag.store(true, Ordering::SeqCst);
        entry.state.cancelled = true;
        json!({ "ok": true })
    } else {
        json!({ "ok": false })
    }
}

enum ApiFailure {
    SessionExpired,
    VerificationRequired,
    Other(String),
}

async fn notify_weread(
    client: &Client,
    creds: &WeReadWebCreds,
    name: &str,
    object_name: &str,
    cancel: bool,
) -> std::result::Result<(i64, String), ApiFailure> {
    let mut body = json!({ "name": name, "path": object_name });
    if cancel {
        body["cancel"] = json!(1);
    }
    let resp = client
        .post(format!("{WEB_ORIGIN}/web/cos/notify"))
        .header(ORIGIN, WEB_ORIGIN)
        .header(REFERER, format!("{WEB_ORIGIN}/web/upload"))
        .header(COOKIE, creds.cookie_header())
        .json(&body)
        .send()
        .await
        .map_err(|e| ApiFailure::Other(format!("通知微信读书入库失败：{e}")))?;
    let (status, v) = read_json_limited(resp, "WeRead 传书确认")
        .await
        .map_err(|e| ApiFailure::Other(e.to_string()))?;
    let code = extract_err_code(&v);
    if code == -2041 {
        return Err(ApiFailure::VerificationRequired);
    }
    if status == 401 || status == 403 || code == -2012 || code == -2013 {
        return Err(ApiFailure::SessionExpired);
    }
    if status != 200 || code < 0 {
        let msg = extract_err_msg(&v);
        return Err(ApiFailure::Other(if msg.is_empty() {
            format!("微信读书接口返回错误（HTTP {status} / {code}）")
        } else {
            msg
        }));
    }
    let notify_status = v.get("status").and_then(Value::as_i64).unwrap_or(-1);
    let book_id = v
        .get("bookId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok((notify_status, book_id))
}

pub fn weread_upload_send_book(state: &SipState, book_id: &str) -> Result<Value> {
    let creds = load_creds(state).ok_or_else(|| anyhow!("请先扫码登录微信读书网页传书"))?;
    let book = state
        .book_db
        .lock()
        .get_book(book_id)?
        .ok_or_else(|| anyhow!("未找到指定书籍"))?;
    if book.sync_status == "cloud_only" || book.file_path.trim().is_empty() {
        return Err(anyhow!("该书仅在云端，请先下载到本地书架后再传书。"));
    }
    let path = Path::new(&book.file_path).to_path_buf();
    let (raw_name, ext, total_bytes) = validate_import_file(&path)?;
    let display_stem = if !book.title.trim().is_empty() {
        book.title
            .trim()
            .chars()
            .map(|c| match c {
                '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
                c if c.is_control() => '_',
                c => c,
            })
            .collect::<String>()
    } else {
        Path::new(&raw_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("book")
            .to_string()
    };
    let file_name = if display_stem.to_ascii_lowercase().ends_with(&format!(".{ext}")) {
        display_stem
    } else {
        format!("{display_stem}.{ext}")
    };

    let task_id = next_id("wrup");
    let cancel_flag = Arc::new(AtomicBool::new(false));
    UPLOAD_TASKS.lock().insert(
        task_id.clone(),
        UploadTaskEntry {
            state: UploadTaskState {
                task_id: task_id.clone(),
                book_id: book_id.to_string(),
                file_name: file_name.clone(),
                stage: "prepare".to_string(),
                sent: 0,
                total: total_bytes,
                attempt: 0,
                attempts: NOTIFY_MAX_ATTEMPTS,
                remote_book_id: None,
                already_existed: false,
                error: None,
                cancelled: false,
            },
            cancel_flag: Arc::clone(&cancel_flag),
        },
    );

    let tid = task_id.clone();
    let fname = file_name.clone();
    let stem = Path::new(&file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("book")
        .to_string();

    state.rt.spawn(async move {
        let client = match build_http_client(30 * 60) {
            Ok(c) => c,
            Err(e) => {
                update_task(&tid, |s| {
                    s.stage = "error".to_string();
                    s.error = Some(e.to_string());
                });
                return;
            }
        };

        // Stage 1: Request temporary Tencent COS upload credential
        let cred_url = format!(
            "{WEB_ORIGIN}/web/cos/getcredential?name={}",
            urlencoding::encode(&stem)
        );
        let resp = match client
            .get(&cred_url)
            .header(REFERER, format!("{WEB_ORIGIN}/web/upload"))
            .header(COOKIE, creds.cookie_header())
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => {
                update_task(&tid, |s| {
                    s.stage = "error".to_string();
                    s.error = Some(format!("获取上传凭据失败：{e}"));
                });
                return;
            }
        };
        if cancel_flag.load(Ordering::SeqCst) {
            update_task(&tid, |s| s.stage = "cancelled".to_string());
            return;
        }
        let (status, v) = match read_json_limited(resp, "WeRead 上传凭据").await {
            Ok(pair) => pair,
            Err(e) => {
                update_task(&tid, |s| {
                    s.stage = "error".to_string();
                    s.error = Some(e.to_string());
                });
                return;
            }
        };
        let code = extract_err_code(&v);
        if code == -2041 {
            update_task(&tid, |s| {
                s.stage = "verification_required".to_string();
                s.error = Some("微信读书要求安全验证，请先在网页端打开 weread.qq.com 完成一次验证".to_string());
            });
            return;
        }
        if status == 401 || status == 403 || code == -2012 || code == -2013 {
            update_task(&tid, |s| {
                s.stage = "session_expired".to_string();
                s.error = Some("微信读书网页登录已过期，请重新扫码继续传书".to_string());
            });
            return;
        }
        if status != 200 || code < 0 {
            let msg = extract_err_msg(&v);
            update_task(&tid, |s| {
                s.stage = "error".to_string();
                s.error = Some(if msg.is_empty() {
                    format!("获取上传凭据失败（HTTP {status} / {code}）")
                } else {
                    msg
                });
            });
            return;
        }

        let bucket = v.get("bucket").and_then(Value::as_str).unwrap_or("");
        let object_name = v.get("ObjectName").and_then(Value::as_str).unwrap_or("");
        let key = object_name.trim_start_matches('/');
        let creds_node = v.get("Response").and_then(|r| r.get("Credentials"));
        let tmp_id = creds_node
            .and_then(|c| c.get("TmpSecretId"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let tmp_key = creds_node
            .and_then(|c| c.get("TmpSecretKey"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let tmp_token = creds_node
            .and_then(|c| c.get("Token"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let expired_time = v
            .get("Response")
            .and_then(|r| r.get("ExpiredTime"))
            .and_then(Value::as_i64)
            .unwrap_or(0);

        if !bucket_re().is_match(bucket)
            || key.is_empty()
            || key.contains("..")
            || tmp_id.is_empty()
            || tmp_key.is_empty()
            || tmp_token.is_empty()
        {
            update_task(&tid, |s| {
                s.stage = "error".to_string();
                s.error = Some("微信读书返回的上传凭据不完整".to_string());
            });
            return;
        }

        // Stage 2: Stream upload to Tencent COS
        update_task(&tid, |s| s.stage = "upload".to_string());
        let file = match tokio::fs::File::open(&path).await {
            Ok(f) => f,
            Err(e) => {
                update_task(&tid, |s| {
                    s.stage = "error".to_string();
                    s.error = Some(format!("打开本地书籍失败：{e}"));
                });
                return;
            }
        };

        let (tx, rx) = tokio::sync::mpsc::channel::<std::result::Result<Vec<u8>, std::io::Error>>(4);
        let tid_reader = tid.clone();
        let cancel_reader = Arc::clone(&cancel_flag);
        tokio::spawn(async move {
            let mut reader = file;
            let mut buf = vec![0u8; 64 * 1024];
            let mut sent: u64 = 0;
            loop {
                if cancel_reader.load(Ordering::SeqCst) {
                    let _ = tx
                        .send(Err(std::io::Error::new(
                            std::io::ErrorKind::Interrupted,
                            "cancelled",
                        )))
                        .await;
                    break;
                }
                match reader.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        sent += n as u64;
                        update_task(&tid_reader, |s| s.sent = sent);
                        if tx.send(Ok(buf[..n].to_vec())).await.is_err() {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(e)).await;
                        break;
                    }
                }
            }
        });

        let stream = async_stream_channel(rx);
        let cos_host = format!("{bucket}{COS_HOST_SUFFIX}");
        let cos_url = format!("https://{cos_host}/{key}");
        let now = now_secs();
        let start_ts = now - 60;
        let end_ts = if expired_time > now && expired_time < now + 3600 {
            expired_time
        } else {
            now + 3600
        };
        let len_str = total_bytes.to_string();
        let auth = cos_authorization(
            tmp_id,
            tmp_key,
            "PUT",
            &format!("/{key}"),
            &[("content-length", &len_str), ("host", &cos_host)],
            start_ts,
            end_ts,
        );

        let put_res = client
            .put(&cos_url)
            .header("Content-Type", "application/octet-stream")
            .header("Content-Length", &len_str)
            .header("x-cos-security-token", tmp_token)
            .header("Authorization", auth)
            .body(Body::wrap_stream(stream))
            .send()
            .await;

        if cancel_flag.load(Ordering::SeqCst) {
            update_task(&tid, |s| s.stage = "cancelled".to_string());
            return;
        }
        match put_res {
            Ok(resp) if resp.status().is_success() => {}
            Ok(resp) => {
                let code = resp.status().as_u16();
                let txt = resp.text().await.unwrap_or_default();
                let detail = if txt.len() > 160 { &txt[..160] } else { &txt };
                update_task(&tid, |s| {
                    s.stage = "error".to_string();
                    s.error = Some(format!("上传至云存储失败（HTTP {code}）：{detail}"));
                });
                return;
            }
            Err(e) => {
                update_task(&tid, |s| {
                    s.stage = "error".to_string();
                    s.error = Some(format!("上传至云存储失败：{e}"));
                });
                return;
            }
        }

        // Stage 3: Poll /web/cos/notify until WeRead finishes importing
        for attempt in 1..=NOTIFY_MAX_ATTEMPTS {
            if cancel_flag.load(Ordering::SeqCst) {
                let _ = notify_weread(&client, &creds, &fname, object_name, true).await;
                update_task(&tid, |s| s.stage = "cancelled".to_string());
                return;
            }
            update_task(&tid, |s| {
                s.stage = "process".to_string();
                s.sent = total_bytes;
                s.attempt = attempt;
            });

            match notify_weread(&client, &creds, &fname, object_name, false).await {
                Ok((code @ (0 | 3), bid)) => {
                    let already = code == 3;
                    if !book_id_re().is_match(&bid) {
                        update_task(&tid, |s| {
                            s.stage = "error".to_string();
                            s.error = Some("传书请求已提交，但未返回有效书籍编号，请稍后在微信读书查看".to_string());
                        });
                        return;
                    }
                    update_task(&tid, |s| {
                        s.stage = "done".to_string();
                        s.remote_book_id = Some(bid);
                        s.already_existed = already;
                    });
                    return;
                }
                Ok((2, _)) => {
                    update_task(&tid, |s| {
                        s.stage = "error".to_string();
                        s.error = Some("微信读书解析该电子书失败，请检查文件是否完整或尝试重新转换。".to_string());
                    });
                    return;
                }
                Ok((1, _)) | Ok((-1, _)) => {}
                Ok((other, _)) => {
                    update_task(&tid, |s| {
                        s.stage = "error".to_string();
                        s.error = Some(format!("微信读书拒绝了传书请求（状态码 {other}）"));
                    });
                    return;
                }
                Err(ApiFailure::SessionExpired) => {
                    update_task(&tid, |s| {
                        s.stage = "session_expired".to_string();
                        s.error = Some("微信读书网页登录已过期，请重新扫码".to_string());
                    });
                    return;
                }
                Err(ApiFailure::VerificationRequired) => {
                    update_task(&tid, |s| {
                        s.stage = "verification_required".to_string();
                        s.error = Some("微信读书要求完成安全验证，请先访问 weread.qq.com 验证后再试".to_string());
                    });
                    return;
                }
                Err(ApiFailure::Other(msg)) => {
                    update_task(&tid, |s| {
                        s.stage = "error".to_string();
                        s.error = Some(msg);
                    });
                    return;
                }
            }

            if attempt == NOTIFY_MAX_ATTEMPTS {
                update_task(&tid, |s| {
                    s.stage = "error".to_string();
                    s.error = Some("微信读书仍在处理中，请稍后在手机端书架查看。".to_string());
                });
                return;
            }
            tokio::time::sleep(NOTIFY_INTERVAL).await;
        }
    });

    Ok(json!({
        "taskId": task_id,
        "fileName": file_name,
        "totalBytes": total_bytes,
    }))
}

struct ChannelByteStream {
    rx: tokio::sync::mpsc::Receiver<std::result::Result<Vec<u8>, std::io::Error>>,
}

impl futures_core::Stream for ChannelByteStream {
    type Item = std::result::Result<Vec<u8>, std::io::Error>;
    fn poll_next(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Self::Item>> {
        self.rx.poll_recv(cx)
    }
}

fn async_stream_channel(
    rx: tokio::sync::mpsc::Receiver<std::result::Result<Vec<u8>, std::io::Error>>,
) -> ChannelByteStream {
    ChannelByteStream { rx }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cos_signature_matches_rfc_shape() {
        let sig = cos_authorization(
            "AKIDtest",
            "SECRETtest",
            "PUT",
            "/books/demo.epub",
            &[("host", "b-125.cos.accelerate.myqcloud.com"), ("content-length", "123")],
            1700000000,
            1700003600,
        );
        assert!(sig.starts_with("q-sign-algorithm=sha1&q-ak=AKIDtest"));
        assert!(sig.contains("q-header-list=content-length;host"));
        assert!(sig.contains("q-sign-time=1700000000;1700003600"));
        assert!(sig.contains("q-signature="));
        // Deterministic output check
        let sig2 = cos_authorization(
            "AKIDtest",
            "SECRETtest",
            "PUT",
            "/books/demo.epub",
            &[("content-length", "123"), ("host", "b-125.cos.accelerate.myqcloud.com")],
            1700000000,
            1700003600,
        );
        assert_eq!(sig, sig2);
    }

    #[test]
    fn validates_bucket_and_book_id() {
        assert!(bucket_re().is_match("weread-1258344707"));
        assert!(!bucket_re().is_match("evil.example.com/"));
        assert!(!bucket_re().is_match("../etc"));
        assert!(book_id_re().is_match("CB_abc123-XYZ"));
        assert!(!book_id_re().is_match("bad/id"));
    }

    #[test]
    fn validates_import_format_and_size() {
        let dir = tempfile::tempdir().unwrap();
        let txt = dir.path().join("note.txt");
        std::fs::write(&txt, b"hello").unwrap();
        let (name, ext, sz) = validate_import_file(&txt).unwrap();
        assert_eq!(name, "note.txt");
        assert_eq!(ext, "txt");
        assert_eq!(sz, 5);

        let bad = dir.path().join("x.exe");
        std::fs::write(&bad, b"123").unwrap();
        assert!(validate_import_file(&bad).is_err());

        let big_txt = dir.path().join("huge.txt");
        let f = std::fs::File::create(&big_txt).unwrap();
        f.set_len(MAX_TXT_BYTES + 1).unwrap();
        assert!(validate_import_file(&big_txt).is_err());
    }
}
