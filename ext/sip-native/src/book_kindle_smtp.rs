/**
 * [INPUT]: depends on state::SipState, book_db, lettre (tokio1-rustls), roxmltree, zip, serde_json, chrono
 * [OUTPUT]: exports KindleSmtpConfig, check_epub_content, kindle_smtp_get_config, kindle_smtp_save_config, kindle_smtp_test, kindle_smtp_check_epub, kindle_smtp_send_book
 * [POS]: Native TLS-only SMTP Send-to-Kindle delivery with optional EPUB spine & UTF-8 pre-flight verification
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{anyhow, Result};
use lettre::message::header::ContentType;
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use std::path::Path;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use zip::ZipArchive;

const CONFIG_KV_KEY: &str = "kindle_smtp_config";
const PASSWORD_KEY: &str = "kindle_smtp_password";
const MAX_EMAIL_FILE_BYTES: u64 = 50 * 1024 * 1024;
const GMAIL_MAX_MIME_BYTES: u64 = 25 * 1024 * 1024;
const MAX_EPUB_CHAPTER_BYTES: u64 = 8 * 1024 * 1024;
const MAX_EPUB_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_SPINE_CHECK: usize = 10_000;
const MAX_WARNINGS: usize = 4;

const ALLOWED_EXTENSIONS: &[&str] = &[
    "epub", "pdf", "txt", "doc", "docx", "rtf", "htm", "html", "mobi",
];

fn default_preset() -> String {
    "qq".to_string()
}

fn default_port() -> u16 {
    465
}

fn default_security() -> String {
    "auto".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KindleSmtpConfig {
    #[serde(default = "default_preset")]
    pub preset: String,
    #[serde(default)]
    pub to: String,
    #[serde(default)]
    pub from: String,
    #[serde(default)]
    pub smtp_host: String,
    #[serde(default = "default_port")]
    pub smtp_port: u16,
    #[serde(default = "default_security")]
    pub smtp_security: String, // "auto" | "tls" | "starttls"
    #[serde(default = "default_true")]
    pub check_content: bool,
}

impl Default for KindleSmtpConfig {
    fn default() -> Self {
        Self {
            preset: default_preset(),
            to: String::new(),
            from: String::new(),
            smtp_host: "smtp.qq.com".to_string(),
            smtp_port: 465,
            smtp_security: "auto".to_string(),
            check_content: true,
        }
    }
}

impl KindleSmtpConfig {
    /// Resolves effective TLS mode: `"tls"` (implicit TLS/SSL) or `"starttls"`.
    /// Never allows plaintext downgrade.
    pub fn resolved_security(&self) -> Result<&'static str> {
        match self.smtp_security.trim().to_ascii_lowercase().as_str() {
            "" | "auto" => {
                if self.smtp_port == 465 {
                    Ok("tls")
                } else {
                    Ok("starttls")
                }
            }
            "tls" | "ssl" => Ok("tls"),
            "starttls" => Ok("starttls"),
            other => Err(anyhow!("不支持的 SMTP 加密模式：{other}（可选 auto / tls / starttls）")),
        }
    }

    pub fn validate_server(&self) -> Result<()> {
        if self.from.trim().is_empty() {
            return Err(anyhow!("请填写发件邮箱地址"));
        }
        if self.smtp_host.trim().is_empty() {
            return Err(anyhow!("请填写 SMTP 服务器地址"));
        }
        if self.smtp_port == 0 {
            return Err(anyhow!("SMTP 端口必须大于 0"));
        }
        let _ = self.resolved_security()?;
        Ok(())
    }

    pub fn validate_delivery(&self) -> Result<()> {
        if self.to.trim().is_empty() {
            return Err(anyhow!("请填写 Kindle 接收邮箱地址"));
        }
        self.validate_server()
    }
}

fn load_config(state: &SipState) -> KindleSmtpConfig {
    state
        .book_db
        .lock()
        .get_kv(CONFIG_KV_KEY)
        .and_then(|raw| serde_json::from_str::<KindleSmtpConfig>(&raw).ok())
        .unwrap_or_default()
}

fn save_config(state: &SipState, cfg: &KindleSmtpConfig) -> Result<()> {
    state
        .book_db
        .lock()
        .set_kv(CONFIG_KV_KEY, &serde_json::to_string(cfg)?)
}

fn get_password(state: &SipState) -> String {
    let mem = state
        .local_keys
        .lock()
        .get(PASSWORD_KEY)
        .cloned()
        .unwrap_or_default();
    if !mem.trim().is_empty() {
        return mem;
    }
    state
        .reload_local_api_key(PASSWORD_KEY)
        .unwrap_or_default()
}

fn set_password(state: &SipState, password: &str) -> Result<()> {
    state.set_local_api_key(PASSWORD_KEY, password)
}

fn estimate_mime_size(raw_bytes: u64) -> u64 {
    let b64 = ((raw_bytes + 2) / 3) * 4;
    let lines = (b64 + 75) / 76;
    b64 + lines * 2 + 2048
}

fn validate_attachment_size(host: &str, file_size: u64, file_name: &str) -> Result<()> {
    if file_size == 0 {
        return Err(anyhow!("书籍文件为空：{file_name}"));
    }
    if file_size > MAX_EMAIL_FILE_BYTES {
        return Err(anyhow!(
            "文件过大（{:.1} MB），Kindle 邮箱推送上限为 50 MB，请改用 Wi-Fi / USB 传输",
            file_size as f64 / (1024.0 * 1024.0)
        ));
    }
    if host.to_ascii_lowercase().contains("gmail") {
        let est = estimate_mime_size(file_size);
        if est > GMAIL_MAX_MIME_BYTES {
            return Err(anyhow!(
                "附件编码后约 {:.1} MB，超出 Gmail 25 MB 邮件上限，请换用其他邮箱或 Wi-Fi 传输",
                est as f64 / (1024.0 * 1024.0)
            ));
        }
    }
    Ok(())
}

fn resolve_zip_path(base_dir: &str, href: &str) -> Option<String> {
    let clean_href = href.split('#').next().unwrap_or(href).split('?').next().unwrap_or(href);
    let decoded = urlencoding::decode(clean_href).ok()?.into_owned();
    let combined = if base_dir.is_empty() || decoded.starts_with('/') {
        decoded.trim_start_matches('/').to_string()
    } else {
        format!("{}/{}", base_dir.trim_end_matches('/'), decoded)
    };
    let mut parts: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            s => parts.push(s),
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

fn xml_encoding_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?i)<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']"#).expect("valid xml regex")
    })
}

fn expects_utf8(data: &[u8]) -> bool {
    if data.starts_with(&[0xFF, 0xFE]) || data.starts_with(&[0xFE, 0xFF]) {
        return false;
    }
    let body = data.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(data);
    let head_len = body.len().min(512);
    let head = String::from_utf8_lossy(&body[..head_len]);
    match xml_encoding_re().captures(&head).and_then(|c| c.get(1)) {
        None => true,
        Some(m) => {
            let enc = m.as_str().trim().to_ascii_uppercase();
            enc == "UTF-8" || enc == "UTF8"
        }
    }
}

/// Checks EPUB reading-order spine integrity and UTF-8 validity before SMTP delivery.
/// Returns a list of human-readable warning messages (empty when clean).
pub fn check_epub_content(bytes: &[u8]) -> Vec<String> {
    let cursor = Cursor::new(bytes);
    let mut archive = match ZipArchive::new(cursor) {
        Ok(a) => a,
        Err(_) => return vec!["无法解析 EPUB 压缩包结构，请确认文件未损坏。".to_string()],
    };

    let mut container_xml = String::new();
    if let Ok(mut f) = archive.by_name("META-INF/container.xml") {
        if f.read_to_string(&mut container_xml).is_err() {
            return vec!["无法读取 EPUB 的 META-INF/container.xml。".to_string()];
        }
    } else {
        return vec!["EPUB 缺少 META-INF/container.xml，Kindle 可能会拒收。".to_string()];
    }

    let opf_path = {
        let doc = match roxmltree::Document::parse(&container_xml) {
            Ok(d) => d,
            Err(_) => return vec!["EPUB container.xml 格式无效。".to_string()],
        };
        match doc
            .descendants()
            .find(|n| n.tag_name().name() == "rootfile")
            .and_then(|n| n.attribute("full-path"))
        {
            Some(p) if !p.trim().is_empty() => p.trim().to_string(),
            _ => return vec!["EPUB container.xml 未指定 OPF 主文件路径。".to_string()],
        }
    };

    let mut opf_xml = String::new();
    if let Ok(mut f) = archive.by_name(&opf_path) {
        if f.read_to_string(&mut opf_xml).is_err() {
            return vec![format!("无法读取 OPF 主文件：{opf_path}")];
        }
    } else {
        return vec![format!("EPUB 缺少 OPF 主文件：{opf_path}")];
    }

    let opf_doc = match roxmltree::Document::parse(&opf_xml) {
        Ok(d) => d,
        Err(_) => return vec!["EPUB OPF 文件 XML 格式错误。".to_string()],
    };

    let base_dir = opf_path
        .rsplit_once('/')
        .map(|(d, _)| d)
        .unwrap_or("");

    let mut manifest: HashMap<String, (String, String)> = HashMap::new();
    for item in opf_doc
        .descendants()
        .filter(|n| n.tag_name().name() == "item")
    {
        if let (Some(id), Some(href)) = (item.attribute("id"), item.attribute("href")) {
            let media_type = item.attribute("media-type").unwrap_or("").to_string();
            manifest.insert(id.to_string(), (href.to_string(), media_type));
        }
    }

    let spine_ids: Vec<String> = opf_doc
        .descendants()
        .filter(|n| n.tag_name().name() == "itemref")
        .filter_map(|n| n.attribute("idref").map(str::to_string))
        .collect();

    if spine_ids.is_empty() {
        return vec!["EPUB 阅读顺序（spine）为空，没有可检查的章节。".to_string()];
    }

    let mut warnings = Vec::new();
    let mut seen = HashSet::new();
    let mut remaining_bytes = MAX_EPUB_TOTAL_BYTES;

    for (idx, idref) in spine_ids.iter().enumerate() {
        if warnings.len() >= MAX_WARNINGS || idx >= MAX_SPINE_CHECK {
            warnings.push("EPUB 检查提前结束，部分章节未完成校验。".to_string());
            break;
        }
        let Some((href, media_type)) = manifest.get(idref) else {
            warnings.push(format!("第 {} 个阅读顺序条目在 manifest 中找不到对应章节。", idx + 1));
            continue;
        };
        if href.len() > 4096 {
            warnings.push(format!("第 {} 个章节路径过长，无法检查。", idx + 1));
            continue;
        }
        let Some(entry_name) = resolve_zip_path(base_dir, href) else {
            warnings.push(format!("第 {} 个章节路径非法：{href}", idx + 1));
            continue;
        };
        if !seen.insert(entry_name.clone()) {
            continue;
        }

        let mut file = match archive.by_name(&entry_name) {
            Ok(f) => f,
            Err(_) => {
                warnings.push(format!(
                    "缺少章节「{entry_name}」，Kindle 可能拒收并报错 E999。"
                ));
                continue;
            }
        };

        if media_type != "application/xhtml+xml" {
            continue;
        }

        let size = file.size();
        if size > MAX_EPUB_CHAPTER_BYTES {
            warnings.push(format!("章节「{entry_name}」体积超过 8 MB，跳过编码检查。"));
            continue;
        }
        if size > remaining_bytes {
            warnings.push("EPUB 展开总大小超过 64 MB 限制，其余章节未完成校验。".to_string());
            break;
        }
        remaining_bytes -= size;

        let mut buf = Vec::with_capacity(size.min(1024 * 1024) as usize);
        if file
            .by_ref()
            .take(MAX_EPUB_CHAPTER_BYTES + 1)
            .read_to_end(&mut buf)
            .is_err()
        {
            warnings.push(format!("无法读取章节内容：「{entry_name}」。"));
            continue;
        }
        if buf.len() as u64 > MAX_EPUB_CHAPTER_BYTES {
            warnings.push(format!("章节「{entry_name}」解压后超过 8 MB。"));
            continue;
        }
        if expects_utf8(&buf) && std::str::from_utf8(&buf).is_err() {
            warnings.push(format!(
                "章节「{entry_name}」包含无效 UTF-8 字节，在 Kindle 上可能出现乱码。"
            ));
        }
    }

    warnings
}

fn build_smtp_transport(
    cfg: &KindleSmtpConfig,
    password: &str,
) -> Result<AsyncSmtpTransport<Tokio1Executor>> {
    cfg.validate_server()?;
    if password.trim().is_empty() {
        return Err(anyhow!("请先填写 SMTP 邮箱授权码或密码"));
    }
    let host = cfg.smtp_host.trim();
    let security = cfg.resolved_security()?;
    let tls_params = TlsParameters::new(host.to_string())
        .map_err(|e| anyhow!("初始化 TLS 失败（{host}）：{e}"))?;
    let tls_mode = if security == "tls" {
        Tls::Wrapper(tls_params)
    } else {
        Tls::Required(tls_params)
    };
    let creds = Credentials::new(cfg.from.trim().to_string(), password.trim().to_string());
    let transport = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host)
        .port(cfg.smtp_port)
        .tls(tls_mode)
        .credentials(creds)
        .timeout(Some(Duration::from_secs(45)))
        .build();
    Ok(transport)
}

fn format_smtp_error(cfg: &KindleSmtpConfig, err: &dyn std::fmt::Display) -> anyhow::Error {
    let sec = cfg.resolved_security().unwrap_or("tls");
    let msg = err.to_string();
    let low = msg.to_ascii_lowercase();
    if low.contains("auth") || low.contains("535") || low.contains("password") || low.contains("login") {
        return anyhow!("SMTP 认证失败（{}:{} / {sec}），请检查发件邮箱与授权码：{msg}", cfg.smtp_host, cfg.smtp_port);
    }
    if low.contains("starttls") {
        return anyhow!(
            "服务器不支持 STARTTLS（{}:{}）。请切换为「隐式 TLS / SSL」并确认端口（如 465 或 994）：{msg}",
            cfg.smtp_host,
            cfg.smtp_port
        );
    }
    if low.contains("eof") || low.contains("timeout") || low.contains("unexpected") || low.contains("tls") {
        let alt = if sec == "tls" { "starttls" } else { "tls" };
        return anyhow!(
            "SMTP 连接失败（{}:{}，当前 {sec}）。可尝试切换加密模式为 {alt} 后重试：{msg}",
            cfg.smtp_host,
            cfg.smtp_port
        );
    }
    anyhow!("SMTP 发送失败（{}:{} / {sec}）：{msg}", cfg.smtp_host, cfg.smtp_port)
}

pub fn kindle_smtp_get_config(state: &SipState) -> Value {
    let cfg = load_config(state);
    let has_password = !get_password(state).trim().is_empty();
    json!({
        "config": cfg,
        "hasPassword": has_password,
    })
}

pub fn kindle_smtp_save_config(state: &SipState, payload: &Value) -> Result<Value> {
    let mut cfg = load_config(state);
    if let Some(v) = payload.get("preset").and_then(Value::as_str) {
        cfg.preset = v.trim().to_string();
    }
    if let Some(v) = payload.get("to").and_then(Value::as_str) {
        cfg.to = v.trim().to_string();
    }
    if let Some(v) = payload.get("from").and_then(Value::as_str) {
        cfg.from = v.trim().to_string();
    }
    if let Some(v) = payload.get("smtpHost").and_then(Value::as_str) {
        cfg.smtp_host = v.trim().to_string();
    }
    if let Some(v) = payload.get("smtpPort").and_then(Value::as_u64) {
        cfg.smtp_port = v.min(65535) as u16;
    }
    if let Some(v) = payload.get("smtpSecurity").and_then(Value::as_str) {
        cfg.smtp_security = v.trim().to_string();
    }
    if let Some(v) = payload.get("checkContent").and_then(Value::as_bool) {
        cfg.check_content = v;
    }
    save_config(state, &cfg)?;

    if payload
        .get("clearPassword")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        set_password(state, "")?;
    } else if let Some(pw) = payload.get("password").and_then(Value::as_str) {
        if !pw.trim().is_empty() {
            set_password(state, pw.trim())?;
        }
    }

    Ok(kindle_smtp_get_config(state))
}

fn config_with_overrides(base: &KindleSmtpConfig, payload: &Value) -> KindleSmtpConfig {
    let mut cfg = base.clone();
    if let Some(v) = payload.get("to").and_then(Value::as_str) {
        cfg.to = v.trim().to_string();
    }
    if let Some(v) = payload.get("from").and_then(Value::as_str) {
        cfg.from = v.trim().to_string();
    }
    if let Some(v) = payload.get("smtpHost").and_then(Value::as_str) {
        cfg.smtp_host = v.trim().to_string();
    }
    if let Some(v) = payload.get("smtpPort").and_then(Value::as_u64) {
        cfg.smtp_port = v.min(65535) as u16;
    }
    if let Some(v) = payload.get("smtpSecurity").and_then(Value::as_str) {
        cfg.smtp_security = v.trim().to_string();
    }
    cfg
}

pub async fn kindle_smtp_test(state: &SipState, payload: &Value) -> Result<Value> {
    let cfg = config_with_overrides(&load_config(state), payload);
    let pw = payload
        .get("password")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| get_password(state));
    let transport = build_smtp_transport(&cfg, &pw)?;
    let start = Instant::now();
    let ok = transport
        .test_connection()
        .await
        .map_err(|e| format_smtp_error(&cfg, &e))?;
    if !ok {
        return Err(anyhow!("SMTP 连接测试未通过（服务器未返回预期响应）"));
    }
    let latency_ms = start.elapsed().as_millis() as u64;
    Ok(json!({
        "ok": true,
        "latencyMs": latency_ms,
        "security": cfg.resolved_security()?,
        "message": format!("连接并认证成功（{} ms）", latency_ms),
    }))
}

pub fn kindle_smtp_check_epub(state: &SipState, book_id: &str) -> Result<Value> {
    let book = state
        .book_db
        .lock()
        .get_book(book_id)?
        .ok_or_else(|| anyhow!("未找到指定书籍"))?;
    if book.sync_status == "cloud_only" || book.file_path.trim().is_empty() {
        return Err(anyhow!("该书仅在云端，请先下载到本地书架后再检查。"));
    }
    let path = Path::new(&book.file_path);
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "epub" {
        return Ok(json!({ "ok": true, "skipped": true, "warnings": [] }));
    }
    let bytes = std::fs::read(path).map_err(|e| anyhow!("读取书籍失败：{e}"))?;
    let warnings = check_epub_content(&bytes);
    Ok(json!({
        "ok": warnings.is_empty(),
        "skipped": false,
        "warnings": warnings,
    }))
}

fn sanitize_attachment_name(raw: &str, ext: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    let base = if trimmed.is_empty() { "book" } else { trimmed };
    if base.to_ascii_lowercase().ends_with(&format!(".{ext}")) {
        base.to_string()
    } else {
        format!("{base}.{ext}")
    }
}

pub async fn kindle_smtp_send_book(
    state: &SipState,
    book_id: &str,
    skip_check: bool,
) -> Result<Value> {
    let cfg = load_config(state);
    cfg.validate_delivery()?;
    let password = get_password(state);
    if password.trim().is_empty() {
        return Err(anyhow!("请先在「邮箱推送」中填写并保存 SMTP 授权码"));
    }

    let book = state
        .book_db
        .lock()
        .get_book(book_id)?
        .ok_or_else(|| anyhow!("未找到指定书籍"))?;
    if book.sync_status == "cloud_only" || book.file_path.trim().is_empty() {
        return Err(anyhow!("该书仅在云端，请先从 WebDAV 下载到本地后再推送。"));
    }
    let path = Path::new(&book.file_path);
    if !path.is_file() {
        return Err(anyhow!("本地书籍文件不存在：{}", book.file_path));
    }

    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or(&book.format)
        .to_ascii_lowercase();
    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(anyhow!(
            "Send to Kindle 邮箱暂不支持 .{ext} 格式，建议使用 EPUB/PDF/TXT/DOCX，或切换到 Wi-Fi 模式。"
        ));
    }

    let meta = std::fs::metadata(path).map_err(|e| anyhow!("读取文件信息失败：{e}"))?;
    let fallback_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&book.title);
    let file_name = sanitize_attachment_name(
        if !book.title.trim().is_empty() {
            &book.title
        } else {
            fallback_name
        },
        &ext,
    );
    validate_attachment_size(&cfg.smtp_host, meta.len(), &file_name)?;

    let bytes = std::fs::read(path).map_err(|e| anyhow!("读取书籍文件失败：{e}"))?;

    if cfg.check_content && !skip_check && ext == "epub" {
        let warnings = check_epub_content(&bytes);
        if !warnings.is_empty() {
            return Ok(json!({
                "ok": false,
                "blockedByCheck": true,
                "warnings": warnings,
                "fileName": file_name,
            }));
        }
    }

    let from_mb: Mailbox = cfg
        .from
        .trim()
        .parse()
        .map_err(|e| anyhow!("发件邮箱格式无效（{}）：{e}", cfg.from))?;
    let to_mb: Mailbox = cfg
        .to
        .trim()
        .parse()
        .map_err(|e| anyhow!("Kindle 邮箱格式无效（{}）：{e}", cfg.to))?;

    let content_type = ContentType::parse("application/octet-stream")
        .map_err(|e| anyhow!("构造附件类型失败：{e}"))?;
    let attachment = Attachment::new(file_name.clone()).body(bytes, content_type);
    let email = Message::builder()
        .from(from_mb)
        .to(to_mb)
        .subject(file_name.clone())
        .multipart(
            MultiPart::mixed()
                .singlepart(SinglePart::plain("Sent from Sip.".to_string()))
                .singlepart(attachment),
        )
        .map_err(|e| anyhow!("构造邮件失败：{e}"))?;

    let transport = build_smtp_transport(&cfg, &password)?;
    let start = Instant::now();
    transport
        .send(email)
        .await
        .map_err(|e| format_smtp_error(&cfg, &e))?;
    let latency_ms = start.elapsed().as_millis() as u64;

    Ok(json!({
        "ok": true,
        "blockedByCheck": false,
        "fileName": file_name,
        "to": cfg.to.trim(),
        "latencyMs": latency_ms,
        "warnings": [],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn build_test_epub(chapter_bytes: Option<&[u8]>, encoding_decl: Option<&str>) -> Vec<u8> {
        let mut buf = Vec::new();
        {
            let mut zw = ZipWriter::new(Cursor::new(&mut buf));
            let opts = SimpleFileOptions::default();
            zw.start_file("META-INF/container.xml", opts).unwrap();
            zw.write_all(
                br#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#,
            )
            .unwrap();
            zw.start_file("OEBPS/content.opf", opts).unwrap();
            zw.write_all(
                br#"<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><manifest><item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>"#,
            )
            .unwrap();
            if let Some(body) = chapter_bytes {
                zw.start_file("OEBPS/text/ch1.xhtml", opts).unwrap();
                if let Some(decl) = encoding_decl {
                    zw.write_all(decl.as_bytes()).unwrap();
                }
                zw.write_all(body).unwrap();
            }
            zw.finish().unwrap();
        }
        buf
    }

    #[test]
    fn resolves_tls_mode_by_port() {
        let mut cfg = KindleSmtpConfig::default();
        cfg.smtp_port = 465;
        cfg.smtp_security = "auto".into();
        assert_eq!(cfg.resolved_security().unwrap(), "tls");
        cfg.smtp_port = 587;
        assert_eq!(cfg.resolved_security().unwrap(), "starttls");
        cfg.smtp_port = 994;
        cfg.smtp_security = "tls".into();
        assert_eq!(cfg.resolved_security().unwrap(), "tls");
        cfg.smtp_security = "plain".into();
        assert!(cfg.resolved_security().is_err());
    }

    #[test]
    fn gmail_25mb_mime_limit_checked() {
        assert!(validate_attachment_size("smtp.gmail.com", 20 * 1024 * 1024, "a.epub").is_err());
        assert!(validate_attachment_size("smtp.gmail.com", 10 * 1024 * 1024, "a.epub").is_ok());
        assert!(validate_attachment_size("smtp.qq.com", 40 * 1024 * 1024, "a.epub").is_ok());
        assert!(validate_attachment_size("smtp.qq.com", 60 * 1024 * 1024, "a.epub").is_err());
    }

    #[test]
    fn epub_checker_detects_missing_chapter_and_bad_utf8() {
        let ok = build_test_epub(Some("<html><body>你好</body></html>".as_bytes()), None);
        assert!(check_epub_content(&ok).is_empty());

        let missing = build_test_epub(None, None);
        let w = check_epub_content(&missing);
        assert_eq!(w.len(), 1);
        assert!(w[0].contains("E999"));

        let bad_utf8 = build_test_epub(Some(&[0xC0, 0xAF, 0xFF]), Some("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"));
        let w2 = check_epub_content(&bad_utf8);
        assert_eq!(w2.len(), 1);
        assert!(w2[0].contains("UTF-8"));

        let utf16 = build_test_epub(Some(&[0xFF, 0xFE, b'<', 0x00]), None);
        assert!(check_epub_content(&utf16).is_empty());
    }
}
