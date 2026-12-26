/**
 * [INPUT]: images 将正文原图并发写入附件。article_media 核实扩展传入的直链和封面。复用 browser_reading 匹配网页来源与划线。depends on readability::{fetch_and_extract_article, build_obsidian_clipper_markdown, build_obsidian_clipper_markdown_with_media, html_to_markdown, ExtractedArticle}, x_client::{extract_x_status_target, clip_x_single_post}, obsidian_source, obsidian_db::ObsidianSource, rss_db::RssArticle, social::SocialPostMeta, state::SipState, dom_query, reqwest, regex, sha2, dirs, serde_json
 * [OUTPUT]: is_clip_media_url 让 YouTube/B 站视频剪藏直接进音视频库。浏览器剪藏（/api/clip/ingest）前台立即写盘 + 单文件入库并返回（不阻塞等待视频/图片下载），随后在后台并行本地化视频、封面与正文图片并原子回填 Markdown 与索引。回归测试串行核对到达队列与同文合并。prepare_clip_html 区分已选正文、旧网页与 Markdown（X 状态页视频/空 DOM 不阻断结构化提取）。ingest_clipped_document 对包含 HTML 的 X 状态页优先走结构化管线（追加连续自回复，兼容 xThreadReplies 与旧版 DOM）。清理作者外层 [[...]]。普通网页视频保留远程直链。预览与剪藏共用视频和封面。按来源复用剪藏，保留手改原文和笔记。整页扩展剪藏同时按标准化链接回填已有订阅文章的缺失正文。按文章合并到达回执。exports is_clip_media_url, resolve_clip_folder, set_clip_folder, clip_url_to_local_folder, clip_url_for_mcp, ingest_clipped_document, and take_pending_clip_arrival
 * [POS]: Local-first web clipper engine in ext/sip-native powering right-click "抓取" on external links, Qiaomu Clipper Chrome extension direct ingestion, and configurable clip folder storage in Settings
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::obsidian_db::ObsidianSource;
use crate::obsidian_source;
use crate::readability::{
    build_obsidian_clipper_markdown, build_obsidian_clipper_markdown_with_media,
    fetch_and_extract_article, html_to_markdown, ExtractedArticle,
};
use crate::rss_db::RssArticle;
use crate::social::SocialPostMeta;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;

#[path = "web_clipper_images.rs"]
mod images;
use images::localize_markdown_images;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const DESKTOP_SAFARI_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";
const MAX_CLIP_IMAGES: usize = 30;
const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
const MAX_CLIP_VIDEO_BYTES: usize = 80 * 1024 * 1024;

static PENDING_CLIP_ARRIVAL: Lazy<Mutex<VecDeque<Value>>> = Lazy::new(|| Mutex::new(VecDeque::new()));

fn announce_clip(arrival: Value) {
    let mut queue = PENDING_CLIP_ARRIVAL.lock();
    let open = arrival["openInSip"] == true;
    if let Some(id) = arrival["articleId"].as_str().filter(|s| !s.is_empty()) {
        if !open && queue.iter().any(|old| old["articleId"] == id && old["openInSip"] == true) { return; }
        queue.retain(|old| old["articleId"] != id);
    }
    if open {
        // 打开请求共用一个位置，旧回执不能抢走新目标。
        queue.retain(|old| old["openInSip"] != true);
        queue.push_front(arrival);
    } else {
        queue.push_back(arrival);
    }
    if queue.len() > 32 {
        let i = usize::from(queue[0]["openInSip"] == true);
        queue.remove(i);
    }
}

pub fn take_pending_clip_arrival() -> Option<Value> {
    PENDING_CLIP_ARRIVAL.lock().pop_front()
}

// 后台窗口只接收点过的阅读和练习请求。普通保存留到下次前台刷新。
pub fn take_pending_open() -> Option<Value> {
    let mut queue = PENDING_CLIP_ARRIVAL.lock();
    if queue.front().is_some_and(|v| v["openInSip"] == true) {
        return queue.pop_front();
    }
    None
}

fn open_in_sip(target: Value) {
    announce_clip(target);
    #[cfg(all(target_os = "macos", not(test)))]
    let _ = std::process::Command::new("open").args(["-b", "ai.qiaomu.sip"]).spawn();
}

pub(crate) fn open_saved_clip(state: &SipState, article_id: &str) -> Result<Value> {
    open_in_sip(crate::browser_reading::reading_target(state, article_id)?);
    Ok(json!({"ok":true, "articleId":article_id}))
}

pub(crate) fn open_knowledge_item(
    kind: &str,
    id: &str,
    source_kind: &str,
    url: &str,
    query: &str,
) -> Value {
    open_in_sip(json!({
        "openInSip": true,
        "spotlightOpen": {
            "kind": kind,
            "id": id,
            "sourceKind": source_kind,
            "url": url,
            "query": query,
        },
        "ts": chrono::Utc::now().timestamp_millis(),
    }));
    json!({ "ok": true, "kind": kind, "id": id })
}

pub fn clip_folder_display_name(state: &SipState) -> (PathBuf, String) {
    let (dir, is_default) = resolve_clip_folder(state);
    let name = if is_default {
        "网页剪藏".to_string()
    } else {
        dir.file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("网页剪藏")
            .to_string()
    };
    (dir, name)
}

// -- Markdown 由提交方提供时优先。旧客户端和未知范围沿用网页解析。 --
pub(crate) fn prepare_clip_html(payload: &mut Value) -> Result<()> {
    if non_empty_str(payload, "markdown").is_some() {
        return Ok(());
    }
    let html = non_empty_str(payload, "html").unwrap_or_default();
    let url = non_empty_str(payload, "url").unwrap_or_default();
    // 视频页交给音视频库处理，不抽取网页正文。
    if is_clip_media_url(url) {
        return Ok(());
    }
    let is_x_status = crate::x_client::extract_x_status_target(url).is_some();
    if payload["clipScope"] == "article" {
        match crate::readability::scoped_markdown(html, url) {
            Ok(body) => payload["markdown"] = Value::String(body),
            Err(_) if is_x_status => return Ok(()),
            Err(e) => return Err(e),
        }
    } else if !html.is_empty() && !url.is_empty() {
        match crate::readability::extract_from_html(html, url) {
            Ok(article) => {
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("markdown".into(), json!(article.content_markdown));
                    obj.entry("title").or_insert_with(|| json!(article.title));
                    obj.entry("author").or_insert_with(|| json!(article.byline));
                    obj.entry("siteName").or_insert_with(|| json!(article.site_name));
                    obj.entry("excerpt").or_insert_with(|| json!(article.excerpt));
                }
            }
            Err(_) if is_x_status => return Ok(()),
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

fn strip_leading_yaml_frontmatter(raw: &str) -> &str {
    let trimmed = raw.trim_start_matches('\u{feff}');
    if let Some(rest) = trimmed.strip_prefix("---\r\n").or_else(|| trimmed.strip_prefix("---\n")) {
        if let Some(end_idx) = rest.find("\n---\n").or_else(|| rest.find("\n---\r\n")) {
            let after = &rest[end_idx..];
            if let Some(s) = after.strip_prefix("\n---\r\n") {
                return s.trim_start();
            }
            if let Some(s) = after.strip_prefix("\n---\n") {
                return s.trim_start();
            }
        } else if let Some(after) = rest.strip_prefix("---\n").or_else(|| rest.strip_prefix("---\r\n")) {
            return after.trim_start();
        }
    }
    raw
}

// -- 只认文件头的来源字段。正文提到相同链接、重名文件和软链接都不能覆盖。 --
fn same_clip(path: &Path, url: &str) -> bool {
    if !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return false;
    }
    let Ok(raw) = std::fs::read_to_string(path) else { return false };
    let mut lines = raw.trim_start_matches('\u{feff}').lines();
    if lines.next() != Some("---") {
        return false;
    }
    let source = lines.take_while(|line| line.trim() != "---")
        .find_map(|line| line.strip_prefix("source:"));
    source.is_some_and(|link| {
        let link = link.trim().trim_matches(['\'', '"']);
        crate::knowledge::normalize_match_url(link) == crate::knowledge::normalize_match_url(url)
    })
}

fn choose_clip_md_path(clip_dir: &Path, clean_title: &str, url: &str) -> PathBuf {
    let mut candidate = clip_dir.join(format!("{clean_title}.md"));
    let hash = short_hash(url);
    let mut n = 0;
    while candidate.symlink_metadata().is_ok() && !same_clip(&candidate, url) {
        n += 1;
        let suffix = if n == 1 { hash.clone() } else { format!("{hash}-{n}") };
        candidate = clip_dir.join(format!("{clean_title} ({suffix}).md"));
    }
    candidate
}

fn clip_path(state: &SipState, dir: &Path, title: &str, url: &str) -> Result<PathBuf> {
    // 标题改变或用户重命名文件时，仍只在当前剪藏目录内复用原文。
    let matches = crate::browser_reading::saved_articles(&state.rss_read(), url)?;
    for (_, path) in matches {
        if let Some(path) = path.map(PathBuf::from) {
            if path.parent() == Some(dir) && same_clip(&path, url) {
                return Ok(path);
            }
        }
    }
    Ok(choose_clip_md_path(dir, title, url))
}

fn write_new_clip(path: &Path, content: &str, url: &str) -> Result<()> {
    use std::io::Write;
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    tmp.write_all(content.as_bytes())?;
    if let Err(err) = tmp.persist_noclobber(path) {
        // 并发保存同一篇时，复用先完成的那一份。
        if !same_clip(path, url) {
            return Err(err.error.into());
        }
    }
    Ok(())
}

/// 剪藏时应直接导入音视频库的单个视频链接（YouTube 视频/Shorts/直播、B 站视频）。
pub fn is_clip_media_url(url: &str) -> bool {
    if subcast_core::feeds::youtube_video_id(url).is_some() {
        return true;
    }
    let low = url.trim().to_ascii_lowercase();
    let Some(rest) = low
        .strip_prefix("https://")
        .or_else(|| low.strip_prefix("http://"))
    else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let path = &rest[host.len()..];
    (host == "b23.tv" && path.len() > 1)
        || ((host == "bilibili.com" || host.ends_with(".bilibili.com")) && path.starts_with("/video/"))
}

pub fn default_clip_folder() -> PathBuf {
    dirs::document_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Sip Clippings")
}

pub fn resolve_clip_folder(state: &SipState) -> (PathBuf, bool) {
    let custom = state
        .rss_db
        .lock()
        .get_sip_settings()
        .clip_folder_path
        .trim()
        .to_string();
    if !custom.is_empty() {
        (PathBuf::from(custom), false)
    } else {
        (default_clip_folder(), true)
    }
}

fn short_hash(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    let hex_str = hex::encode(h.finalize());
    hex_str.chars().take(8).collect()
}

fn sanitize_filename(title: &str) -> String {
    let mut out = String::new();
    let mut prev_space = false;
    for ch in title.trim().chars() {
        let forbidden = matches!(
            ch,
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\n' | '\r' | '\t' | '#' | '[' | ']'
        );
        if forbidden || ch.is_control() {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
        if out.chars().count() >= 64 {
            break;
        }
    }
    let trimmed = out.trim().trim_matches('.').trim().to_string();
    if trimmed.is_empty() {
        "Untitled Clip".to_string()
    } else {
        trimmed
    }
}

fn guess_image_ext(url: &str, content_type: Option<&str>) -> &'static str {
    if let Some(ct) = content_type {
        let low = ct.to_ascii_lowercase();
        if low.contains("png") {
            return "png";
        }
        if low.contains("webp") {
            return "webp";
        }
        if low.contains("gif") {
            return "gif";
        }
        if low.contains("avif") {
            return "avif";
        }
        if low.contains("svg") {
            return "svg";
        }
        if low.contains("jpeg") || low.contains("jpg") {
            return "jpg";
        }
    }
    let path = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    if path.ends_with(".png") || url.contains("wx_fmt=png") {
        "png"
    } else if path.ends_with(".webp") || url.contains("wx_fmt=webp") {
        "webp"
    } else if path.ends_with(".gif") || url.contains("wx_fmt=gif") {
        "gif"
    } else if path.ends_with(".avif") {
        "avif"
    } else if path.ends_with(".svg") {
        "svg"
    } else {
        "jpg"
    }
}

fn normalize_clip_image_download_url(url: &str) -> String {
    let trimmed = url.trim();
    static GH_BLOB_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"^https?://github\.com/([^/?#]+)/([^/?#]+)/blob/([^?#]+)(?:\?.*)?$").unwrap());
    if let Some(caps) = GH_BLOB_RE.captures(trimmed) {
        let owner = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let repo = caps.get(2).map(|m| m.as_str()).unwrap_or("");
        let rest = caps.get(3).map(|m| m.as_str()).unwrap_or("");
        if !owner.is_empty() && !repo.is_empty() && !rest.is_empty() {
            return format!("https://raw.githubusercontent.com/{owner}/{repo}/{rest}");
        }
    }
    trimmed.to_string()
}

fn guess_video_ext(url: &str, content_type: Option<&str>) -> &'static str {
    if let Some(ct) = content_type {
        let low = ct.to_ascii_lowercase();
        if low.contains("webm") {
            return "webm";
        }
        if low.contains("quicktime") || low.contains("mov") {
            return "mov";
        }
        if low.contains("mp4") || low.contains("m4v") {
            return "mp4";
        }
    }
    let path = url.split('?').next().unwrap_or(url).to_ascii_lowercase();
    if path.ends_with(".webm") {
        "webm"
    } else if path.ends_with(".mov") {
        "mov"
    } else {
        "mp4"
    }
}

/// Downloads a single cover/poster image into `<clip_dir>/assets/<asset_slug>/cover.<ext>`.
async fn localize_single_image(
    state: &SipState,
    image_url: &str,
    referer_url: &str,
    clip_dir: &Path,
    asset_slug: &str,
) -> Option<String> {
    let fetch_url = normalize_clip_image_download_url(image_url);
    if !fetch_url.starts_with("http://") && !fetch_url.starts_with("https://") {
        return None;
    }
    let resp = state
        .http()
        .get(&fetch_url)
        .header("User-Agent", DESKTOP_SAFARI_UA)
        .header("Referer", referer_url)
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);
    if let Some(ref c) = ct {
        let low = c.to_ascii_lowercase();
        if low.contains("text/html") || low.contains("application/json") {
            return None;
        }
    }
    let bytes = resp.bytes().await.ok()?;
    if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let asset_dir = clip_dir.join("assets").join(asset_slug);
    std::fs::create_dir_all(&asset_dir).ok()?;
    let ext = guess_image_ext(&fetch_url, ct.as_deref());
    let fname = format!("cover.{ext}");
    let disk_path = asset_dir.join(&fname);
    std::fs::write(&disk_path, &bytes).ok()?;
    Some(format!("assets/{asset_slug}/{fname}"))
}

/// Streams a remote video (up to `MAX_CLIP_VIDEO_BYTES`) into `<clip_dir>/assets/<asset_slug>/video-01.<ext>`.
async fn localize_clip_video(
    state: &SipState,
    video_url: &str,
    referer_url: &str,
    clip_dir: &Path,
    asset_slug: &str,
) -> Option<String> {
    if !video_url.starts_with("http://") && !video_url.starts_with("https://") {
        return None;
    }
    let mut resp = state
        .http()
        .get(video_url)
        .header("User-Agent", DESKTOP_SAFARI_UA)
        .header("Referer", referer_url)
        .timeout(Duration::from_secs(45))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(ToString::to_string);
    if let Some(ref c) = ct {
        let low = c.to_ascii_lowercase();
        if low.contains("text/html") || low.contains("application/json") || low.contains("mpegurl") {
            return None;
        }
    }
    if let Some(cl) = resp.content_length() {
        if cl == 0 || cl as usize > MAX_CLIP_VIDEO_BYTES {
            return None;
        }
    }
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp.chunk().await.ok()? {
        if buf.len().saturating_add(chunk.len()) > MAX_CLIP_VIDEO_BYTES {
            return None;
        }
        buf.extend_from_slice(&chunk);
    }
    if buf.is_empty() {
        return None;
    }
    let asset_dir = clip_dir.join("assets").join(asset_slug);
    std::fs::create_dir_all(&asset_dir).ok()?;
    let ext = guess_video_ext(video_url, ct.as_deref());
    let fname = format!("video-01.{ext}");
    let disk_path = asset_dir.join(&fname);
    std::fs::write(&disk_path, &buf).ok()?;
    Some(format!("assets/{asset_slug}/{fname}"))
}

/// Extracts a single X status URL via Sip's structured X pipeline (FxTwitter -> Syndication -> Cookie GraphQL).
/// Returns `(article, video_url, cover_url)`, or `None` when not an X status URL, extraction failed,
/// or (when `allow_short_link_fallthrough` is true) a short external-link tweet should expand the target page.
async fn extract_x_post_for_clip(
    state: &SipState,
    url: &str,
    allow_short_link_fallthrough: bool,
) -> Option<(ExtractedArticle, Option<String>, Option<String>)> {
    if crate::x_client::extract_x_status_target(url).is_none() {
        return None;
    }
    let res = crate::x_client::clip_x_single_post(state, url).await.ok()?;
    let article: RssArticle = serde_json::from_value(res.get("article")?.clone()).ok()?;
    let meta: Option<SocialPostMeta> = article
        .social_meta_json
        .as_deref()
        .and_then(|s| serde_json::from_str::<SocialPostMeta>(s).ok());

    let content_html = article.content_html.clone().unwrap_or_default();
    let is_x_article = content_html.contains("x-article-body");

    let primary_video: Option<(String, Option<String>)> = meta
        .as_ref()
        .and_then(|m| m.video.as_ref().map(|v| (v.url.clone(), v.poster.clone())))
        .or_else(|| {
            article
                .video_url
                .clone()
                .filter(|s| !s.trim().is_empty())
                .map(|v| (v, article.image.clone()))
        })
        .or_else(|| {
            meta.as_ref().and_then(|m| {
                m.quoted
                    .as_ref()
                    .and_then(|q| q.video.as_ref().map(|v| (v.url.clone(), v.poster.clone())))
            })
        });

    let has_images = meta.as_ref().is_some_and(|m| !m.images.is_empty());
    let has_quoted = meta.as_ref().is_some_and(|m| m.quoted.is_some());
    let links_count = meta.as_ref().map(|m| m.links.len()).unwrap_or(0);
    let body_md_raw = html_to_markdown(&content_html);
    let clean_len = body_md_raw.trim().chars().count();

    // Preserve existing external-article expansion for short X tweets that only share one link.
    if allow_short_link_fallthrough
        && primary_video.is_none()
        && !has_images
        && !has_quoted
        && !is_x_article
        && links_count == 1
        && clean_len <= 180
    {
        return None;
    }

    let mut body_parts: Vec<String> = Vec::new();
    let trimmed_body = body_md_raw.trim();
    if !trimmed_body.is_empty() {
        body_parts.push(trimmed_body.to_string());
    }

    if !is_x_article {
        if let Some(ref m) = meta {
            for img in &m.images {
                if img.starts_with("http://") || img.starts_with("https://") {
                    body_parts.push(format!("![]({img})"));
                }
            }
            if let Some(ref q) = m.quoted {
                let mut q_lines: Vec<String> = Vec::new();
                let header = if q.handle.is_empty() {
                    format!("> **{}**", q.author)
                } else {
                    format!("> **{} ({})**", q.author, q.handle)
                };
                q_lines.push(header);
                if !q.text.trim().is_empty() {
                    for line in q.text.trim().lines() {
                        q_lines.push(format!("> {line}"));
                    }
                }
                for q_img in &q.images {
                    if q_img.starts_with("http://") || q_img.starts_with("https://") {
                        q_lines.push(format!("> ![]({q_img})"));
                    }
                }
                if let Some(ref q_url) = q.url {
                    if !q_url.trim().is_empty() {
                        q_lines.push(format!("> [查看原帖]({q_url})"));
                    }
                }
                body_parts.push(q_lines.join("\n"));
            }
            if !m.links.is_empty() {
                let mut link_lines: Vec<String> = Vec::new();
                for l in &m.links {
                    if l.url.starts_with("http://") || l.url.starts_with("https://") {
                        let label = if l.title.trim().is_empty() {
                            l.url.as_str()
                        } else {
                            l.title.trim()
                        };
                        link_lines.push(format!("- [{label}]({})", l.url));
                    }
                }
                if !link_lines.is_empty() {
                    body_parts.push(link_lines.join("\n"));
                }
            }
        }
    }

    let final_body_md = body_parts.join("\n\n");
    let video_url = primary_video.as_ref().map(|(u, _)| u.clone());
    let cover_url = primary_video
        .as_ref()
        .and_then(|(_, p)| p.clone())
        .or_else(|| meta.as_ref().and_then(|m| m.images.first().cloned()))
        .or_else(|| article.image.clone());
    let byline = meta
        .as_ref()
        .map(|m| {
            if !m.handle.is_empty() && !m.handle.eq_ignore_ascii_case("x.com") {
                format!("{} ({})", m.author, m.handle)
            } else {
                m.author.clone()
            }
        })
        .filter(|s| !s.trim().is_empty());

    let excerpt = if !article.summary.trim().is_empty() {
        Some(article.summary.chars().take(240).collect())
    } else {
        None
    };

    let extracted = ExtractedArticle {
        url: if article.link.trim().is_empty() {
            url.to_string()
        } else {
            article.link
        },
        title: if article.title.trim().is_empty() {
            url.to_string()
        } else {
            article.title
        },
        byline,
        site_name: Some("X".to_string()),
        excerpt,
        published_time: article.published,
        lead_image: cover_url.clone(),
        video_url: video_url.clone(),
        content_html,
        content_markdown: final_body_md.clone(),
        text_content: final_body_md,
        engine: "x-structured".to_string(),
    };

    Some((extracted, video_url, cover_url))
}

fn extract_handle_from_byline(byline: Option<&str>) -> Option<String> {
    static HANDLE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"@([A-Za-z0-9_]{1,20})").unwrap());
    HANDLE_RE
        .captures(byline?)
        .and_then(|c| c.get(1).map(|m| m.as_str().to_ascii_lowercase()))
}

fn extract_handle_from_x_article(article: &dom_query::Selection<'_>) -> Option<String> {
    static PROFILE_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"^(?:https?://(?:www\.|mobile\.)?(?:x|twitter)\.com)?/([A-Za-z0-9_]{1,20})/?$").unwrap()
    });
    static AT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"@([A-Za-z0-9_]{1,20})").unwrap());
    let reserved = [
        "i", "web", "home", "explore", "search", "notifications", "messages", "settings", "compose",
    ];
    let user_name = article.select(r#"[data-testid="User-Name"]"#);
    let scope = if user_name.exists() { user_name } else { article.clone() };
    for a in scope.select("a[href]").iter() {
        if let Some(href) = a.attr("href") {
            if let Some(caps) = PROFILE_RE.captures(href.trim()) {
                let seg = caps.get(1).map(|m| m.as_str()).unwrap_or("");
                if !seg.is_empty() && !reserved.contains(&seg.to_ascii_lowercase().as_str()) {
                    return Some(seg.to_ascii_lowercase());
                }
            }
        }
    }
    AT_RE
        .captures(scope.text().as_ref())
        .and_then(|c| c.get(1).map(|m| m.as_str().to_ascii_lowercase()))
}

fn upgrade_x_media_url(raw: &str) -> String {
    let Ok(mut u) = reqwest::Url::parse(raw.trim()) else {
        return raw.trim().to_string();
    };
    if u.host_str() == Some("pbs.twimg.com") && u.path().starts_with("/media/") {
        let pairs: Vec<(String, String)> = u
            .query_pairs()
            .map(|(k, v)| {
                if k == "name" {
                    let low = v.to_ascii_lowercase();
                    if matches!(low.as_str(), "small" | "medium" | "360x360" | "240x240" | "120x120" | "thumb") {
                        return (k.into_owned(), "large".to_string());
                    }
                }
                (k.into_owned(), v.into_owned())
            })
            .collect();
        let has_name = pairs.iter().any(|(k, _)| k == "name");
        u.query_pairs_mut().clear();
        for (k, v) in pairs {
            u.query_pairs_mut().append_pair(&k, &v);
        }
        if !has_name {
            u.query_pairs_mut().append_pair("name", "large");
        }
    }
    u.to_string()
}

fn render_legacy_x_reply_markdown(article: &dom_query::Selection<'_>) -> String {
    static DOMAIN_LABEL_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)^(?:https?://)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:/[^\s]*)?$").unwrap());
    static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
    let mut parts: Vec<String> = Vec::new();

    let text_nodes = article.select(r#"[data-testid="tweetText"]"#);
    if text_nodes.exists() {
        for tn in text_nodes.iter() {
            let frag = dom_query::Document::from(tn.inner_html().as_ref());
            for a in frag.select("a[href]").iter() {
                let raw_href = a.attr("href").map(|v| v.trim().to_string()).unwrap_or_default();
                let label = WS_RE.replace_all(a.text().trim(), " ").into_owned();
                if raw_href.to_ascii_lowercase().contains("://t.co/")
                    && !label.is_empty()
                    && !label.contains('…')
                    && !label.contains("...")
                    && DOMAIN_LABEL_RE.is_match(&label)
                {
                    let upgraded = if label.starts_with("http://") || label.starts_with("https://") {
                        label.clone()
                    } else {
                        format!("https://{label}")
                    };
                    a.set_attr("href", &upgraded);
                }
            }
            for img in frag.select("img[alt]").iter() {
                let src = img.attr("src").map(|v| v.to_string()).unwrap_or_default();
                let alt = img.attr("alt").map(|v| v.to_string()).unwrap_or_default();
                if !alt.is_empty() && (src.contains("twimg.com/emoji") || src.contains("twemoji")) {
                    img.replace_with_html(alt);
                }
            }
            let md = html_to_markdown(&frag.select("body").inner_html());
            if !md.trim().is_empty() {
                parts.push(md.trim().to_string());
            }
        }
    }

    for img in article.select(r#"[data-testid="tweetPhoto"] img"#).iter() {
        if let Some(src) = img.attr("src") {
            let raw = src.trim();
            if raw.starts_with("http://") || raw.starts_with("https://") {
                if !raw.contains("profile_images") {
                    parts.push(format!("![]({})", upgrade_x_media_url(raw)));
                }
            }
        }
    }

    for card in article.select(r#"[data-testid="card.wrapper"]"#).iter() {
        if let Some(a) = card.select("a[href]").iter().next() {
            let href = a.attr("href").map(|v| v.trim().to_string()).unwrap_or_default();
            let label = WS_RE.replace_all(a.text().trim(), " ").into_owned();
            if href.starts_with("http://") || href.starts_with("https://") {
                if let Some(img) = card.select("img[src]").iter().next() {
                    if let Some(isrc) = img.attr("src") {
                        let s = isrc.trim();
                        if s.starts_with("http://") || s.starts_with("https://") {
                            parts.push(format!("![]({s})"));
                        }
                    }
                }
                let display = if label.is_empty() { href.clone() } else { label };
                parts.push(format!("[{display}]({href})"));
            }
        }
    }

    parts.join("\n\n")
}

/// Extracts author's consecutive self-replies (Thread) either from the new extension's
/// `xThreadReplies` array (Path A) or from legacy full-page DOM `html` (Path B).
fn extract_x_self_thread_markdown(
    payload: &Value,
    focal_handle: Option<&str>,
    focal_tweet_id: &str,
) -> Vec<String> {
    const MAX_REPLIES: usize = 20;
    let page_url = non_empty_str(payload, "url").unwrap_or("https://x.com/");
    let mut out: Vec<String> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    // Path A: structured xThreadReplies from updated Chrome extension
    if let Some(arr) = payload.get("xThreadReplies").and_then(Value::as_array) {
        if !arr.is_empty() {
            for item in arr {
                if out.len() >= MAX_REPLIES {
                    break;
                }
                let Some(html) = item.get("html").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else {
                    continue;
                };
                let base_url = item
                    .get("statusUrl")
                    .and_then(Value::as_str)
                    .filter(|s| s.starts_with("http"))
                    .unwrap_or(page_url);
                let md = crate::readability::scoped_markdown(html, base_url)
                    .unwrap_or_else(|_| html_to_markdown(html));
                let clean = md.trim().to_string();
                if !clean.is_empty() && seen.insert(clean.clone()) {
                    out.push(clean);
                }
            }
            return out;
        }
    }

    // Path B: legacy Chrome extension sent raw DOM containing focal tweet + reply list
    let Some(raw_html) = non_empty_str(payload, "html") else {
        return out;
    };
    let doc = dom_query::Document::from(raw_html);
    let typed = doc.select(r#"article[data-testid="tweet"]"#);
    let articles: Vec<dom_query::Selection<'_>> = if typed.exists() {
        typed.iter().collect()
    } else {
        doc.select("article").iter().collect()
    };
    if articles.len() < 2 {
        return out;
    }

    let status_marker = format!("/status/{focal_tweet_id}");
    let focal_idx = articles
        .iter()
        .position(|art| {
            art.select("time").iter().any(|t| {
                t.ancestors(Some(3))
                    .select("a[href]")
                    .attr("href")
                    .is_some_and(|h| h.contains(&status_marker))
            })
        })
        .or_else(|| {
            articles.iter().position(|art| {
                art.select("a[href]").iter().any(|a| {
                    a.attr("href").is_some_and(|h| {
                        h.contains(&status_marker)
                            && !h.contains("/analytics")
                            && !h.contains("/quotes")
                    })
                })
            })
        })
        .unwrap_or(0);

    let effective_handle = focal_handle
        .map(|h| h.trim().trim_start_matches('@').to_ascii_lowercase())
        .filter(|h| !h.is_empty())
        .or_else(|| extract_handle_from_x_article(&articles[focal_idx]));
    let Some(target_handle) = effective_handle else {
        return out;
    };

    for cand in articles.iter().skip(focal_idx + 1) {
        if out.len() >= MAX_REPLIES {
            break;
        }
        let Some(cand_handle) = extract_handle_from_x_article(cand) else {
            break;
        };
        if cand_handle != target_handle {
            break;
        }
        let reply_md = render_legacy_x_reply_markdown(cand);
        if !reply_md.trim().is_empty() && seen.insert(reply_md.clone()) {
            out.push(reply_md);
        }
    }
    out
}

fn collect_clip_tags(payload: &Value) -> Vec<String> {
    let mut extra_tags: Vec<String> = Vec::new();
    if let Some(arr) = payload.get("tags").and_then(Value::as_array) {
        for v in arr {
            if let Some(s) = v.as_str() {
                let clean = s.trim().trim_start_matches('#').to_string();
                if !clean.is_empty() && !extra_tags.iter().any(|t| t == &clean) {
                    extra_tags.push(clean);
                }
            }
        }
    }
    for required in ["clippings", "qiaomu-clipper"] {
        if !extra_tags.iter().any(|t| t == required) {
            extra_tags.push(required.to_string());
        }
    }
    extra_tags
}

struct PendingMediaJob {
    source_id: String,
    source_url: String,
    md_path: PathBuf,
    clip_dir: PathBuf,
    asset_slug: String,
    body_md: String,
    remote_video: Option<String>,
    remote_cover: Option<String>,
}

async fn localize_clip_media_in_place(state: &Arc<SipState>, job: PendingMediaJob) -> bool {
    let download_video = job.remote_video.is_some();
    let video_fut = async {
        match job.remote_video.as_deref() {
            Some(vurl) => localize_clip_video(state, vurl, &job.source_url, &job.clip_dir, &job.asset_slug).await,
            None => None,
        }
    };
    let cover_fut = async {
        if !download_video {
            return None;
        }
        match job.remote_cover.as_deref() {
            Some(curl) if curl.starts_with("http://") || curl.starts_with("https://") => {
                localize_single_image(state, curl, &job.source_url, &job.clip_dir, &job.asset_slug).await
            }
            _ => None,
        }
    };
    let imgs_fut = images::download_markdown_image_replacements(
        state,
        &job.body_md,
        &job.source_url,
        &job.clip_dir,
        &job.asset_slug,
    );

    let (local_video, local_cover, replacements) = tokio::join!(video_fut, cover_fut, imgs_fut);
    let patched = obsidian_source::patch_clip_localized_media(
        &job.md_path,
        &job.source_url,
        &replacements,
        local_video.as_deref(),
        local_cover.as_deref(),
    )
    .unwrap_or(false);

    if patched {
        let sources = state.rss_db.lock().list_obsidian_sources();
        if let Ok(sources) = sources {
            if let Some(src) = sources.into_iter().find(|s| s.id == job.source_id) {
                let _ = obsidian_source::index_single_markdown_file(state, &src, &job.md_path);
            }
        }
    }
    patched
}

fn spawn_background_media_localization(state: &Arc<SipState>, job: PendingMediaJob) {
    let has_remote_img = job.body_md.contains("![") && (job.body_md.contains("http://") || job.body_md.contains("https://"));
    let has_remote_video = job
        .remote_video
        .as_deref()
        .is_some_and(|u| u.starts_with("http://") || u.starts_with("https://"));
    let has_remote_cover = job.remote_video.is_some()
        && job
            .remote_cover
            .as_deref()
            .is_some_and(|u| u.starts_with("http://") || u.starts_with("https://"));
    if !has_remote_img && !has_remote_video && !has_remote_cover {
        return;
    }
    #[cfg(not(test))]
    {
        let st = Arc::clone(state);
        state.rt.spawn(async move {
            let _ = localize_clip_media_in_place(&st, job).await;
        });
    }
    #[cfg(test)]
    {
        let _ = (state, job);
    }
}

async fn write_structured_x_ingest_clip(
    state: &SipState,
    mut extracted: ExtractedArticle,
    video_url: Option<String>,
    cover_url: Option<String>,
    payload: &Value,
    focal_handle: Option<&str>,
    tweet_id: &str,
) -> Result<(ExtractedArticle, PathBuf, PathBuf, bool, bool, Option<PendingMediaJob>)> {
    let replies = extract_x_self_thread_markdown(payload, focal_handle, tweet_id);
    if !replies.is_empty() {
        let mut sections = Vec::new();
        let main_trimmed = extracted.content_markdown.trim();
        if !main_trimmed.is_empty() {
            sections.push(main_trimmed.to_string());
        }
        for reply in replies {
            if !main_trimmed.contains(reply.trim()) {
                sections.push(reply);
            }
        }
        extracted.content_markdown = sections.join("\n\n---\n\n");
    }

    let (clip_dir, is_default) = resolve_clip_folder(state);
    std::fs::create_dir_all(&clip_dir)?;

    let clean_title = sanitize_filename(&extracted.title);
    let url_hash = short_hash(&extracted.url);
    let asset_slug = format!("clip-{url_hash}");
    let md_path = clip_path(state, &clip_dir, &clean_title, &extracted.url)?;

    let raw_cover = cover_url.or_else(|| extracted.lead_image.clone());
    let has_video = video_url.is_some();

    if same_clip(&md_path, &extracted.url) {
        extracted.video_url = video_url.clone();
        extracted.lead_image = raw_cover.clone();
        obsidian_source::backfill_clip_media(&md_path, &extracted)?;
        let pending = (video_url.is_some() || raw_cover.is_some()).then(|| PendingMediaJob {
            source_id: String::new(),
            source_url: extracted.url.clone(),
            md_path: md_path.clone(),
            clip_dir: clip_dir.clone(),
            asset_slug,
            body_md: String::new(),
            remote_video: video_url,
            remote_cover: raw_cover,
        });
        return Ok((extracted, md_path, clip_dir, is_default, has_video, pending));
    }

    let mut body_md = extracted.content_markdown.clone();
    if !has_video && !body_md.contains("![") {
        if let Some(ref cover) = raw_cover {
            if cover.starts_with("http://") || cover.starts_with("https://") {
                body_md = format!("![]({cover})\n\n{body_md}");
            }
        }
    }
    let extra_tags = collect_clip_tags(payload);
    let tag_refs: Vec<&str> = extra_tags.iter().map(String::as_str).collect();
    let final_md = build_obsidian_clipper_markdown_with_media(
        &extracted,
        &body_md,
        &tag_refs,
        raw_cover.as_deref(),
        video_url.as_deref(),
    );
    write_new_clip(&md_path, &final_md, &extracted.url)?;

    let pending = PendingMediaJob {
        source_id: String::new(),
        source_url: extracted.url.clone(),
        md_path: md_path.clone(),
        clip_dir: clip_dir.clone(),
        asset_slug,
        body_md,
        remote_video: video_url,
        remote_cover: raw_cover,
    };

    Ok((extracted, md_path, clip_dir, is_default, has_video, Some(pending)))
}

/// Ensures `clip_dir` is mounted (directly or via a recursive parent) as an Obsidian local folder source.
pub fn ensure_clip_folder_mounted(
    state: &Arc<SipState>,
    clip_dir: &Path,
    is_default: bool,
) -> Result<ObsidianSource> {
    std::fs::create_dir_all(clip_dir)?;
    let canon_raw = std::fs::canonicalize(clip_dir).unwrap_or_else(|_| clip_dir.to_path_buf());
    let canon_str = obsidian_source::normalize_folder_path(&canon_raw);
    let canon = PathBuf::from(&canon_str);

    let existing_sources = state.rss_db.lock().list_obsidian_sources()?;
    for src in &existing_sources {
        let src_path = Path::new(&src.folder_path);
        if canon == src_path || (src.recursive && canon.starts_with(src_path)) {
            return Ok(src.clone());
        }
    }

    let vault_root = obsidian_source::detect_vault_root(&canon);
    let display_name = if is_default {
        "网页剪藏".to_string()
    } else {
        canon
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("网页剪藏")
            .to_string()
    };

    let source = state.rss_db.lock().upsert_obsidian_source(
        &display_name,
        &canon_str,
        &vault_root,
        true,
        "managed_block",
    )?;
    obsidian_source::start_or_refresh_watcher(Arc::clone(state));
    Ok(source)
}

/// Updates `clip_folder_path` in settings, creates the folder if needed, and mounts it as a readable local folder.
pub fn set_clip_folder(state: &Arc<SipState>, folder_path: &str) -> Result<Value> {
    let trimmed = obsidian_source::normalize_folder_path_str(folder_path);
    let (target_dir, is_default) = if trimmed.is_empty() {
        (default_clip_folder(), true)
    } else {
        (PathBuf::from(trimmed), false)
    };
    std::fs::create_dir_all(&target_dir)?;
    let canon_raw = std::fs::canonicalize(&target_dir).unwrap_or(target_dir);
    let canon_str = obsidian_source::normalize_folder_path(&canon_raw);
    let canon = PathBuf::from(&canon_str);

    {
        let db = state.rss_db.lock();
        let mut settings = db.get_sip_settings();
        settings.clip_folder_path = if is_default {
            String::new()
        } else {
            canon_str.clone()
        };
        db.save_sip_settings(&settings)?;
    }

    let source = ensure_clip_folder_mounted(state, &canon, is_default)?;
    let _ = obsidian_source::scan_obsidian_source(state, &source.id);
    let sources = state.rss_db.lock().list_obsidian_sources()?;

    Ok(json!({
        "folderPath": canon_str,
        "isDefault": is_default,
        "source": source,
        "sources": sources,
    }))
}

// -- 以实际文件路径定位文章，不依赖列表顺序或分页。入库失败时不发成功回执。 --
fn index_clip(
    state: &Arc<SipState>,
    dir: &Path,
    is_default: bool,
    path: &Path,
) -> Result<(ObsidianSource, String, RssArticle)> {
    let source = ensure_clip_folder_mounted(state, dir, is_default)?;
    let canon = obsidian_source::normalize_folder_path(&std::fs::canonicalize(path)?);
    let id = obsidian_source::obsidian_article_id_for_path(Path::new(&canon));
    {
        let db = state.rss_db.lock();
        if path != Path::new(&canon) {
            db.clear_article_tombstone(&obsidian_source::obsidian_article_id_for_path(path))?;
        }
        db.clear_article_tombstone(&id)?;
    }
    obsidian_source::index_single_markdown_file(state, &source, Path::new(&canon))?;
    let article = state.rss_read().get_article(&id)?
        .ok_or_else(|| anyhow!("剪藏文件已保存，但正文未能入库"))?;
    Ok((source, canon, article))
}

fn attach_clip_highlights(state: &SipState, url: &str, id: &str) -> Result<usize> {
    let count = crate::browser_reading::attach_saved_highlights(&state.rss_db.lock(), url, id)?;
    if count > 0 {
        obsidian_source::writeback_article_to_obsidian(state, id)?;
    }
    Ok(count)
}

struct WrittenClip {
    extracted: ExtractedArticle,
    md_path: PathBuf,
    clip_dir: PathBuf,
    is_default: bool,
    image_count: usize,
    has_video: bool,
}

async fn extract_and_write_clip(
    state: &SipState,
    trimmed_url: &str,
    tag_list: &[&str],
) -> Result<WrittenClip> {
    let (extracted, video_url, cover_url) =
        if let Some(x_res) = extract_x_post_for_clip(state, trimmed_url, true).await {
            x_res
        } else {
            let art = fetch_and_extract_article(state, trimmed_url, true).await?;
            let cover = art.lead_image.clone();
            let video = art.video_url.clone();
            (art, video, cover)
        };

    let (clip_dir, is_default) = resolve_clip_folder(state);
    std::fs::create_dir_all(&clip_dir)?;

    let clean_title = sanitize_filename(&extracted.title);
    let url_hash = short_hash(&extracted.url);
    let md_path = clip_path(state, &clip_dir, &clean_title, &extracted.url)?;
    if same_clip(&md_path, &extracted.url) {
        obsidian_source::backfill_clip_media(&md_path, &extracted)?;
        return Ok(WrittenClip {
            extracted,
            md_path,
            clip_dir,
            is_default,
            image_count: 0,
            has_video: video_url.is_some(),
        });
    }
    let asset_slug = format!("clip-{url_hash}");

    let mut body_md = extracted.content_markdown.clone();
    let has_video = video_url.is_some();
    // Prepend lead image only when there is no video (video cover lives in YAML `cover:`).
    if !has_video && !body_md.contains("![") {
        if let Some(ref cover) = extracted.lead_image {
            if cover.starts_with("http://") || cover.starts_with("https://") {
                body_md = format!("![]({cover})\n\n{body_md}");
            }
        }
    }

    let (localized_md, image_count) =
        localize_markdown_images(state, &body_md, &extracted.url, &clip_dir, &asset_slug).await;

    // 普通网页的长视频直接播放。仅保留原有 X 剪藏的附件下载。
    let download_video = extracted.engine == "x-structured";
    let final_video = if !download_video {
        video_url
    } else if let Some(vurl) = video_url {
        let local_v = localize_clip_video(state, &vurl, &extracted.url, &clip_dir, &asset_slug).await;
        Some(local_v.unwrap_or(vurl))
    } else {
        None
    };

    let final_cover = if has_video {
        let raw_cover = cover_url.or_else(|| extracted.lead_image.clone());
        if !download_video {
            raw_cover
        } else if let Some(c) = raw_cover {
            let local_c = localize_single_image(state, &c, &extracted.url, &clip_dir, &asset_slug).await;
            Some(local_c.unwrap_or(c))
        } else {
            None
        }
    } else {
        static FIRST_LOCAL_IMG_RE: Lazy<Regex> =
            Lazy::new(|| Regex::new(r"!\[[^\]]*\]\((assets/[^)\s]+)\)").unwrap());
        FIRST_LOCAL_IMG_RE
            .captures(&localized_md)
            .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
            .or_else(|| cover_url.or_else(|| extracted.lead_image.clone()))
    };

    let final_md = build_obsidian_clipper_markdown_with_media(
        &extracted,
        &localized_md,
        tag_list,
        final_cover.as_deref(),
        final_video.as_deref(),
    );
    write_new_clip(&md_path, &final_md, &extracted.url)?;

    Ok(WrittenClip {
        extracted,
        md_path,
        clip_dir,
        is_default,
        image_count,
        has_video: final_video.is_some(),
    })
}

/// Fetches an external URL, extracts rich Markdown with Obsidian Web Clipper frontmatter,
/// downloads images (and X post videos) locally, writes `<title>.md` into the configured clip folder,
/// and scans it into the mounted local folder source so it is immediately readable in Sip.
pub async fn clip_url_to_local_folder(state: &Arc<SipState>, url: &str) -> Result<Value> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(anyhow!("仅支持抓取 http:// 或 https:// 外部链接"));
    }

    let written = extract_and_write_clip(state, trimmed, &["clippings"]).await?;
    let WrittenClip {
        extracted,
        md_path,
        clip_dir,
        is_default,
        image_count,
        has_video,
    } = written;

    let (source, canon_md, clipped_article) = index_clip(state, &clip_dir, is_default, &md_path)?;
    let sources = state.rss_db.lock().list_obsidian_sources()?;

    Ok(json!({
        "ok": true,
        "title": clipped_article.title,
        "url": extracted.url,
        "engine": extracted.engine,
        "filePath": canon_md,
        "folderPath": clip_dir.to_string_lossy(),
        "imageCount": image_count,
        "hasVideo": has_video,
        "source": source,
        "sources": sources,
        "article": clipped_article,
    }))
}

/// Fetches and extracts a web article strictly in memory (zero disk writes),
/// caches it in Sip's preview article store so `ArticleReader` can display it
/// natively, and returns the transient `RssArticle`.
pub async fn preview_web_article(state: &Arc<SipState>, url: &str) -> Result<Value> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(anyhow!("仅支持预览 http:// 或 https:// 链接"));
    }
    let extracted = fetch_and_extract_article(state, trimmed, true).await?;
    let host = reqwest::Url::parse(&extracted.url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_default();
    let source_name = extracted
        .site_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| (!host.is_empty()).then_some(host))
        .unwrap_or_else(|| "网页预览".to_string());
    let summary = extracted
        .excerpt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| extracted.text_content.chars().take(220).collect());
    let content_html = if !extracted.content_html.trim().is_empty() {
        extracted.content_html.clone()
    } else {
        extracted.content_markdown.clone()
    };
    let reading_minutes = ((extracted.text_content.chars().count() as i32) / 350).max(1);
    let article = crate::rss_db::RssArticle {
        id: format!("preview-web:{}", short_hash(&extracted.url)),
        source_id: "preview:web".into(),
        source_name,
        origin: "personal".into(),
        title: extracted.title,
        title_zh: None,
        summary,
        link: extracted.url,
        image: extracted.lead_image,
        audio_url: None,
        video_url: extracted.video_url,
        published: extracted.published_time,
        published_ts: chrono::Utc::now().timestamp_millis(),
        content_html: Some(content_html),
        rewrite_title: None,
        rewrite_body: None,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite: false,
        has_translation: false,
        local_path: None,
        labels: Vec::new(),
        doc_note: None,
        triage_status: String::new(),
        reading_minutes,
        highlight_count: 0,
        social_meta_json: None,
    };
    state.cache_preview_articles(std::slice::from_ref(&article));
    Ok(json!({
        "ok": true,
        "article": article,
    }))
}

/// Lightweight URL clipper for MCP (`sip_save_url`) taking `&SipState`.
/// Fetches & extracts via the unified readability pipeline (including X structured video posts, Google Docs, and Wayback fallback),
/// writes Markdown to the clip folder, mounts/scans it if already registered, and returns compact metadata.
pub async fn clip_url_for_mcp(state: &SipState, url: &str, extra_tags: &[&str]) -> Result<Value> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(anyhow!("Only http:// or https:// URLs can be saved."));
    }
    let mut tag_list: Vec<&str> = vec!["clippings"];
    for t in extra_tags {
        let ct = t.trim().trim_start_matches('#');
        if !ct.is_empty() && !tag_list.contains(&ct) {
            tag_list.push(ct);
        }
    }
    let written = extract_and_write_clip(state, trimmed, &tag_list).await?;
    let WrittenClip {
        extracted,
        md_path,
        clip_dir,
        is_default,
        image_count,
        has_video,
    } = written;

    let canon_raw = std::fs::canonicalize(&clip_dir).unwrap_or_else(|_| clip_dir.clone());
    let canon_str = obsidian_source::normalize_folder_path(&canon_raw);
    let canon = PathBuf::from(&canon_str);
    let existing = state.rss_db.lock().list_obsidian_sources().unwrap_or_default();
    let source = if let Some(found) = existing
        .into_iter()
        .find(|s| canon == Path::new(&s.folder_path) || (s.recursive && canon.starts_with(&s.folder_path)))
    {
        found
    } else {
        let vault_root = obsidian_source::detect_vault_root(&canon);
        let name = if is_default {
            "网页剪藏".to_string()
        } else {
            canon.file_name().and_then(|s| s.to_str()).unwrap_or("网页剪藏").to_string()
        };
        state.rss_db.lock().upsert_obsidian_source(&name, &canon_str, &vault_root, true, "managed_block")?
    };
    {
        let db = state.rss_db.lock();
        let _ = db.clear_article_tombstone(&obsidian_source::obsidian_article_id_for_path(&md_path));
        if let Ok(canon) = std::fs::canonicalize(&md_path) {
            let _ = db.clear_article_tombstone(&obsidian_source::obsidian_article_id_for_path(&canon));
        }
    }
    let _ = obsidian_source::scan_obsidian_source(state, &source.id);
    let canon_md_pb = std::fs::canonicalize(&md_path).unwrap_or(md_path);
    let norm_md_path = obsidian_source::normalize_folder_path(&canon_md_pb);
    let canon_md = canon_md_pb.to_string_lossy().to_string();
    let article_id: Option<String> = {
        let db = state.rss_read();
        db.conn()
            .query_row(
                "SELECT article_id FROM article_meta WHERE local_path = ?1 LIMIT 1",
                [&norm_md_path],
                |r| r.get(0),
            )
            .ok()
            .or_else(|| {
                db.conn()
                    .query_row(
                        "SELECT id FROM articles WHERE link = ?1 ORDER BY published_ts DESC LIMIT 1",
                        [&extracted.url],
                        |r| r.get(0),
                    )
                    .ok()
            })
    };
    Ok(json!({
        "ok": true,
        "articleId": article_id,
        "title": extracted.title,
        "url": extracted.url,
        "engine": extracted.engine,
        "filePath": canon_md,
        "imageCount": image_count,
        "hasVideo": has_video,
        "chars": extracted.text_content.chars().count(),
    }))
}

fn non_empty_str<'a>(payload: &'a Value, key: &str) -> Option<&'a str> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Ingests a pre-extracted web clip directly from Qiaomu Clipper Chrome extension (or local scripts).
/// Builds clean Obsidian Web Clipper YAML frontmatter, localizes remote images, writes Markdown to the
/// configured clip folder, scans it into the mounted local source, imports deduplicated highlights,
/// queues a live arrival event for Sip's UI, and optionally brings Sip to the foreground on macOS.
pub async fn ingest_clipped_document(state: &Arc<SipState>, payload: &Value) -> Result<Value> {
    let url = non_empty_str(payload, "url")
        .ok_or_else(|| anyhow!("缺少链接 url"))?
        .to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(anyhow!("仅支持剪藏 http:// 或 https:// 网页链接"));
    }

    let kind = non_empty_str(payload, "kind").unwrap_or("auto");
    let raw_md = payload
        .get("markdown")
        .and_then(Value::as_str)
        // 网页片段里的水平线不是外部 Markdown 文件的属性区。
        .map(|md| if payload["clipScope"] == "article" { md } else { strip_leading_yaml_frontmatter(md) })
        .map(str::trim)
        .unwrap_or("");
    let open_in_sip = payload
        .get("openInSip")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    // 浏览器剪藏 X 状态页时优先走结构化提取（拿 MP4 视频/封面 + 连续自回复，兼容旧扩展 DOM）。
    if payload.get("html").is_some() {
        if let Some((url_handle, tweet_id)) = crate::x_client::extract_x_status_target(&url) {
            if let Some((extracted, video_url, cover_url)) =
                extract_x_post_for_clip(state, &url, false).await
            {
                let focal_handle = url_handle
                    .or_else(|| extract_handle_from_byline(extracted.byline.as_deref()));
                let (saved_extracted, md_path, clip_dir, is_default, has_video, pending_media) =
                    write_structured_x_ingest_clip(
                        state,
                        extracted,
                        video_url,
                        cover_url,
                        payload,
                        focal_handle.as_deref(),
                        &tweet_id,
                    )
                    .await?;
                let (source, canon_md, clipped_article) =
                    index_clip(state, &clip_dir, is_default, &md_path)?;
                if let Some(mut job) = pending_media {
                    job.source_id = source.id.clone();
                    spawn_background_media_localization(state, job);
                }
                let article_id = clipped_article.id;
                let title = clipped_article.title;
                let mut highlights_imported = attach_clip_highlights(state, &url, &article_id)?;
                if let Some(hls) = payload.get("highlights").and_then(Value::as_array) {
                    if !hls.is_empty() {
                        let mut seen: std::collections::HashSet<String> = state
                            .rss_read()
                            .list_highlights_for_source(&article_id)?
                            .into_iter()
                            .map(|h| h.quote_orig.trim().to_string())
                            .collect();
                        for hl in hls {
                            let text = hl
                                .get("text")
                                .or_else(|| hl.get("quote"))
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .unwrap_or("");
                            if text.is_empty() || !seen.insert(text.to_string()) {
                                continue;
                            }
                            let note = hl.get("note").and_then(Value::as_str).unwrap_or("");
                            let color = hl.get("color").and_then(Value::as_str).unwrap_or("amber");
                            let hl_payload = json!({
                                "sourceKind": "obsidian",
                                "sourceId": article_id,
                                "sourceTitle": title,
                                "sourceAuthor": saved_extracted.byline.as_deref().unwrap_or(""),
                                "sourceUrl": url,
                                "quoteOrig": text,
                                "note": note,
                                "color": color,
                                "tags": ["qiaomu-clipper"],
                            });
                            if crate::knowledge::add_highlight(state, &hl_payload).is_ok() {
                                highlights_imported += 1;
                            }
                        }
                    }
                }
                announce_clip(json!({
                    "sourceId": source.id,
                    "sourceName": source.name,
                    "title": title,
                    "articleId": article_id,
                    "imageCount": 0,
                    "highlightsImported": highlights_imported,
                    "openInSip": open_in_sip,
                    "ts": chrono::Utc::now().timestamp_millis(),
                }));
                #[cfg(all(target_os = "macos", not(test)))]
                if open_in_sip {
                    let _ = std::process::Command::new("open")
                        .args(["-b", "ai.qiaomu.sip"])
                        .spawn();
                }
                return Ok(json!({
                    "ok": true,
                    "kind": "article",
                    "title": title,
                    "url": saved_extracted.url,
                    "filePath": canon_md,
                    "folderPath": clip_dir.to_string_lossy(),
                    "folderName": source.name,
                    "sourceId": source.id,
                    "articleId": article_id,
                    "imageCount": 0,
                    "hasVideo": has_video,
                    "mediaPending": true,
                    "highlightsImported": highlights_imported,
                    "openedInSip": open_in_sip,
                }));
            }
        }
    }

    // 已选片段无法转换时绝不回抓整页。
    if payload["clipScope"] == "article" && raw_md.is_empty() {
        return Err(anyhow!("未能保存所选正文，请重新选择原文"));
    }
    // 视频页（YouTube / B 站单集）即使扩展附带了模板 Markdown，也进音视频库，
    // 这样才能拿到字幕、转写和精读，而不是一篇只有嵌入框的空壳网页。
    if (kind == "media" && raw_md.is_empty()) || is_clip_media_url(&url) {
        let media_res = crate::media::subscribe_media(state, &url).await?;
        let title = media_res["episode"]["title"]
            .as_str()
            .or_else(|| media_res["show"]["title"].as_str())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| non_empty_str(payload, "title"))
            .unwrap_or(&url)
            .to_string();
        return Ok(json!({
            "ok": true,
            "kind": "media",
            "title": title,
            "url": url,
            "folderName": "音视频",
            "imageCount": 0,
            "highlightsImported": 0,
            "media": media_res,
            "openedInSip": open_in_sip,
        }));
    }

    // If extension sent no Markdown body, fall back to server-side extraction
    if raw_md.is_empty() {
        let clipped = clip_url_to_local_folder(state, &url).await?;
        let source_id = clipped["source"]["id"].as_str().unwrap_or("").to_string();
        let source_name = clipped["source"]["name"].as_str().unwrap_or("网页剪藏").to_string();
        let title = clipped["title"].as_str().unwrap_or(&url).to_string();
        let article_id = clipped["article"]["id"].as_str()
            .ok_or_else(|| anyhow!("未能取得剪藏编号"))?;
        let image_count = clipped["imageCount"].as_u64().unwrap_or(0) as usize;

        let highlights_imported = attach_clip_highlights(state, &url, article_id)?;
        if !source_id.is_empty() {
            announce_clip(json!({
                "sourceId": source_id,
                "sourceName": source_name,
                "title": title,
                "articleId": article_id,
                "imageCount": image_count,
                "highlightsImported": highlights_imported,
                "openInSip": open_in_sip,
                "ts": chrono::Utc::now().timestamp_millis(),
            }));
        }
        #[cfg(all(target_os = "macos", not(test)))]
        if open_in_sip {
            let _ = std::process::Command::new("open")
                .args(["-b", "ai.qiaomu.sip"])
                .spawn();
        }
        return Ok(json!({
            "ok": true,
            "kind": "article",
            "title": title,
            "url": clipped["url"],
            "filePath": clipped["filePath"],
            "folderPath": clipped["folderPath"],
            "folderName": source_name,
            "sourceId": source_id,
            "articleId": article_id,
            "imageCount": image_count,
            "highlightsImported": highlights_imported,
            "openedInSip": open_in_sip,
        }));
    }

    let title = non_empty_str(payload, "title")
        .unwrap_or(&url)
        .to_string();
    let author = non_empty_str(payload, "author")
        .map(|s| {
            s.trim()
                .trim_start_matches("[[")
                .trim_end_matches("]]")
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty());
    let site_name = non_empty_str(payload, "site").or_else(|| non_empty_str(payload, "siteName")).map(ToString::to_string);
    let published_time = non_empty_str(payload, "published").map(ToString::to_string);
    let excerpt = non_empty_str(payload, "description").or_else(|| non_empty_str(payload, "excerpt")).map(ToString::to_string);
    let base = reqwest::Url::parse(&url).ok();
    let embedded = non_empty_str(payload, "html")
        .and_then(|html| crate::article_media::html_video(html, base.as_ref()));
    let video_url = non_empty_str(payload, "videoUrl")
        .and_then(|v| crate::article_media::video_url(base.as_ref(), v, "", true))
        .or_else(|| embedded.as_ref().map(|v| v.url.clone()));
    let lead_image = non_empty_str(payload, "cover")
        .and_then(|s| crate::article_media::web_url(base.as_ref(), s))
        .or_else(|| embedded.and_then(|v| v.poster))
        .or_else(|| non_empty_str(payload, "image")
            .and_then(|s| crate::article_media::web_url(base.as_ref(), s)));

    let extra_tags = collect_clip_tags(payload);

    let extracted = crate::readability::ExtractedArticle {
        url: url.clone(),
        title: title.clone(),
        byline: author.clone(),
        site_name,
        published_time,
        excerpt,
        lead_image: lead_image.clone(),
        video_url,
        content_html: String::new(),
        content_markdown: raw_md.to_string(),
        text_content: String::new(),
        engine: "qiaomu-clipper".to_string(),
    };

    let (clip_dir, is_default) = resolve_clip_folder(state);
    std::fs::create_dir_all(&clip_dir)?;

    let clean_title = sanitize_filename(&title);
    let url_hash = short_hash(&url);
    let md_path = clip_path(state, &clip_dir, &clean_title, &url)?;
    let asset_slug = format!("clip-{url_hash}");
    let pending_body_md = if same_clip(&md_path, &url) {
        obsidian_source::backfill_clip_media(&md_path, &extracted)?;
        None
    } else {
        let mut body_md = raw_md.to_string();
        if extracted.video_url.is_none() && !body_md.contains("![") {
            if let Some(ref cover) = lead_image {
                body_md = format!("![]({cover})\n\n{body_md}");
            }
        }
        let tag_refs: Vec<&str> = extra_tags.iter().map(String::as_str).collect();
        let final_md = build_obsidian_clipper_markdown(&extracted, &body_md, &tag_refs);
        write_new_clip(&md_path, &final_md, &url)?;
        Some(body_md)
    };

    let (source, canon_md, clipped_article) = index_clip(state, &clip_dir, is_default, &md_path)?;
    if let Some(body_md) = pending_body_md {
        spawn_background_media_localization(
            state,
            PendingMediaJob {
                source_id: source.id.clone(),
                source_url: url.clone(),
                md_path: md_path.clone(),
                clip_dir: clip_dir.clone(),
                asset_slug,
                body_md,
                remote_video: None,
                remote_cover: None,
            },
        );
    }
    let image_count = 0usize;
    // Backfill matching subscription article when a full-page browser clip carries richer clean HTML
    if payload["clipScope"] != "article" {
        if let Some(raw_html) = non_empty_str(payload, "html") {
            let (cleaned_html, plain_text) =
                crate::readability::clean_html_fragment(raw_html, base.as_ref());
            if plain_text.chars().count() >= 80
                && !crate::readability::is_wechat_verification_page(&cleaned_html, &url)
            {
                let canonical_url = crate::wechat_mp::canonicalize_wechat_article_url(&url);
                let _ = state.rss_db.lock().backfill_article_fulltext_by_link(
                    &canonical_url,
                    &url,
                    &cleaned_html,
                    extracted.video_url.as_deref(),
                    extracted.lead_image.as_deref(),
                );
            }
        }
    }
    let article_id = clipped_article.id;
    let title = clipped_article.title;
    let mut highlights_imported = attach_clip_highlights(state, &url, &article_id)?;
    if let Some(hls) = payload.get("highlights").and_then(Value::as_array) {
        if !hls.is_empty() {
            let mut seen: std::collections::HashSet<String> = state.rss_read()
                .list_highlights_for_source(&article_id)?
                .into_iter()
                .map(|h| h.quote_orig.trim().to_string())
                .collect();
            for hl in hls {
                let text = hl
                    .get("text")
                    .or_else(|| hl.get("quote"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if text.is_empty() || !seen.insert(text.to_string()) {
                    continue;
                }
                let note = hl.get("note").and_then(Value::as_str).unwrap_or("");
                let color = hl.get("color").and_then(Value::as_str).unwrap_or("amber");
                let hl_payload = json!({
                    "sourceKind": "obsidian",
                    "sourceId": article_id,
                    "sourceTitle": title,
                    "sourceAuthor": author.as_deref().unwrap_or(""),
                    "sourceUrl": url,
                    "quoteOrig": text,
                    "note": note,
                    "color": color,
                    "tags": ["qiaomu-clipper"],
                });
                if crate::knowledge::add_highlight(state, &hl_payload).is_ok() {
                    highlights_imported += 1;
                }
            }
        }
    }

    let now_ms = chrono::Utc::now().timestamp_millis();
    announce_clip(json!({
        "sourceId": source.id,
        "sourceName": source.name,
        "title": title,
        "articleId": article_id,
        "imageCount": image_count,
        "highlightsImported": highlights_imported,
        "openInSip": open_in_sip,
        "ts": now_ms,
    }));

    #[cfg(all(target_os = "macos", not(test)))]
    if open_in_sip {
        let _ = std::process::Command::new("open")
            .args(["-b", "ai.qiaomu.sip"])
            .spawn();
    }

    Ok(json!({
        "ok": true,
        "kind": "article",
        "title": title,
        "url": url,
        "filePath": canon_md,
        "folderPath": clip_dir.to_string_lossy(),
        "folderName": source.name,
        "sourceId": source.id,
        "articleId": article_id,
        "imageCount": image_count,
        "highlightsImported": highlights_imported,
        "openedInSip": open_in_sip,
    }))
}

#[cfg(test)]
mod tests {

    #[test]
    fn video_pages_are_clipped_into_the_media_library() {
        for url in [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s",
            "https://youtu.be/dQw4w9WgXcQ",
            "https://m.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.bilibili.com/video/BV1GJ411x7h7/?spm_id_from=333",
            "https://b23.tv/abc123",
        ] {
            assert!(is_clip_media_url(url), "{url} 应作为视频导入");
        }
        for url in [
            "https://www.youtube.com/@lexfridman",
            "https://www.youtube.com/results?search_query=rust",
            "https://space.bilibili.com/123",
            "https://example.com/video/1",
            "https://x.com/vista8/status/123",
            "https://notbilibili.com/video/BV1",
        ] {
            assert!(!is_clip_media_url(url), "{url} 不应作为视频导入");
        }
    }
    use super::*;

    // 两个用例共享进程级回执队列。只锁测试，保留真实入队与取件路径。
    static ARRIVAL_TEST: Mutex<()> = Mutex::new(());

    #[test]
    fn strips_leading_yaml_frontmatter_cleanly() {
        let raw = "---\ntitle: \"Hello\"\ntags:\n  - a\n---\n\n# Body\n\nParagraph.";
        assert_eq!(strip_leading_yaml_frontmatter(raw), "# Body\n\nParagraph.");
        let plain = "# Just Heading\n\nNo frontmatter.";
        assert_eq!(strip_leading_yaml_frontmatter(plain), plain);
    }

    #[test]
    fn chooses_unique_md_path_for_different_urls_with_same_title() {
        let dir = std::env::temp_dir().join(format!("sip-clip-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let url_a = "https://example.com/post-a";
        let url_b = "https://example.com/post-b";
        let p1 = choose_clip_md_path(&dir, "Same Title", url_a);
        assert_eq!(p1.file_name().unwrap(), "Same Title.md");
        std::fs::write(&p1, format!("---\nsource: \"{url_a}\"\n---\nHello")).unwrap();

        // Same URL reuses existing path
        let p1_again = choose_clip_md_path(&dir, "Same Title", url_a);
        assert_eq!(p1_again, p1);

        // Different URL gets hashed suffix
        let p2 = choose_clip_md_path(&dir, "Same Title", url_b);
        assert_ne!(p2, p1);
        let name2 = p2.file_name().unwrap().to_string_lossy();
        assert!(name2.starts_with("Same Title ("));
        assert!(name2.ends_with(").md"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn same_title_or_link_in_body_never_replaces_a_local_document() -> Result<()> {
        let folder = tempfile::tempdir()?;
        let dir = folder.path();
        let url = "https://reading.example.invalid/Field?x=1";
        let local = dir.join("Notes.md");
        let prose = format!("---\nsource: {url}0\n---\nA reference to {url}.");
        std::fs::write(&local, &prose)?;
        let other = choose_clip_md_path(dir, "Notes", url);
        assert_ne!(local, other);
        std::fs::write(&other, "用户的另一篇笔记")?;
        let fresh = choose_clip_md_path(dir, "Notes", url);
        assert_ne!(fresh, other);
        assert_ne!(fresh, local);
        assert!(write_new_clip(&other, "不应写入", url).is_err());
        assert_eq!(std::fs::read_to_string(other)?, "用户的另一篇笔记");
        assert_eq!(std::fs::read_to_string(local)?, prose);
        Ok(())
    }

    #[test]
    fn pending_clip_arrival_drains_once() {
        let _guard = ARRIVAL_TEST.lock();
        announce_clip(json!({ "articleId": "first" }));
        announce_clip(json!({ "articleId": "second" }));
        announce_clip(json!({ "articleId": "second", "openInSip": true, "title": "Test Arrival" }));
        announce_clip(json!({ "articleId": "second" }));
        let first = take_pending_open();
        assert_eq!(first.unwrap()["title"], "Test Arrival");
        assert!(take_pending_open().is_none());
        assert_eq!(take_pending_clip_arrival().unwrap()["articleId"], "first");
        assert!(take_pending_clip_arrival().is_none());
    }

    #[test]
    fn normalizes_github_blob_images_and_emits_media_frontmatter() {
        assert_eq!(
            normalize_clip_image_download_url(
                "https://github.com/nilbuild/goofyfish/blob/main/.github/banner.png?raw=true"
            ),
            "https://raw.githubusercontent.com/nilbuild/goofyfish/main/.github/banner.png"
        );
        assert_eq!(
            normalize_clip_image_download_url("https://pbs.twimg.com/media/abc.jpg"),
            "https://pbs.twimg.com/media/abc.jpg"
        );

        let art = ExtractedArticle {
            url: "https://x.com/vista8/status/123".into(),
            title: "Video post".into(),
            byline: Some("Vista8 (@vista8)".into()),
            site_name: Some("X".into()),
            excerpt: Some("Watch this".into()),
            published_time: None,
            lead_image: Some("assets/clip-123/cover.jpg".into()),
            video_url: None,
            content_html: String::new(),
            content_markdown: "Watch this".into(),
            text_content: "Watch this".into(),
            engine: "x-structured".into(),
        };
        let md = build_obsidian_clipper_markdown_with_media(
            &art,
            "Watch this",
            &["clippings"],
            Some("assets/clip-123/cover.jpg"),
            Some("assets/clip-123/video-01.mp4"),
        );
        assert!(md.contains("cover: \"assets/clip-123/cover.jpg\"\n"));
        assert!(md.contains("video: \"assets/clip-123/video-01.mp4\"\n"));
    }

    #[test]
    fn browser_clip_backfills_wechat_subscription_article_without_overwriting_longer_body() -> Result<()> {
        let _guard = ARRIVAL_TEST.lock();
        let dir = tempfile::tempdir()?;
        let state = Arc::new(crate::test_state::make_test_state(dir.path()));
        let clip_dir = dir.path().join("clips");
        set_clip_folder(&state, clip_dir.to_str().unwrap())?;

        let canonical_url = "https://mp.weixin.qq.com/s?__biz=MzkxNjY0MzM1MA==&mid=2247499385&idx=1&sn=fccb7eb679d2546018b5af8379bf149d";
        let volatile_url = format!("{canonical_url}&chksm=abc123&scene=126#rd");
        let existing = crate::rss_db::RssArticle {
            id: "art:wechat-digest".into(),
            source_id: "feed:wx".into(),
            source_name: "甲木未来派".into(),
            origin: "personal".into(),
            title: "我电脑里装了十多个 Agent".into(),
            title_zh: None,
            summary: "有点东西~".into(),
            link: canonical_url.into(),
            image: None,
            audio_url: None,
            video_url: None,
            published: Some("2026-12-24".into()),
            published_ts: 1798168025000,
            content_html: Some("<p>有点东西~</p>".into()),
            rewrite_title: None,
            rewrite_body: None,
            translation_md: None,
            is_read: false,
            is_bookmarked: false,
            has_rewrite: false,
            has_translation: false,
            local_path: None,
            labels: Vec::new(),
            doc_note: None,
            triage_status: String::new(),
            reading_minutes: 0,
            highlight_count: 0,
            social_meta_json: None,
        };
        state.rss_db.lock().upsert_articles(&[existing])?;

        // 1. Partial selection clip (clipScope: "article") must NOT overwrite subscription body
        let partial_body = "<div><p>这是通过浏览器局部选文剪藏的片段内容，虽然字数远远超过八十个字符，但因为明确标记为局部选文所以绝对不能覆盖订阅库里原有的文章正文，这里再多写一些测试文字确保长度绝对超过阈值并精准验证边界保护逻辑。</p></div>";
        state.rt.block_on(ingest_clipped_document(
            &state,
            &json!({
                "url": volatile_url,
                "title": "我电脑里装了十多个 Agent",
                "clipScope": "article",
                "markdown": "局部选文片段内容",
                "html": partial_body,
            }),
        ))?;
        let after_partial = state
            .rss_read()
            .get_article("art:wechat-digest")?
            .expect("article exists");
        assert_eq!(after_partial.content_html.as_deref(), Some("<p>有点东西~</p>"));

        // 2. Full-page browser clip with richer HTML backfills the canonicalized WeChat subscription article
        let rich_body = "<div><p>这是在真实浏览器打开并通过 Sip 扩展完整剪藏回传的微信公众号正文第一段，包含详细操作步骤与实战经验分享，字数足够长以触发订阅回填逻辑，同时验证懒加载图片属性会被自动水合为标准图片地址。</p><img data-src=\"https://mmbiz.qpic.cn/demo.png\" src=\"data:image/gif;base64,R0lGODlhAQABAAAAACw=\" /><p>第二段补充完整教程结论、常见问题排查方式以及后续进阶玩法，确保整段 HTML 的字节长度显著大于后面的较短版本。</p></div>";
        state.rt.block_on(ingest_clipped_document(
            &state,
            &json!({
                "url": volatile_url,
                "title": "我电脑里装了十多个 Agent",
                "markdown": "完整正文 Markdown",
                "html": rich_body,
            }),
        ))?;
        let after_full = state
            .rss_read()
            .get_article("art:wechat-digest")?
            .expect("article exists");
        let filled = after_full.content_html.as_deref().unwrap_or("");
        assert!(filled.contains("完整剪藏回传的微信公众号正文第一段"));
        assert!(filled.contains(r#"src="https://mmbiz.qpic.cn/demo.png""#));

        // 3. Shorter subsequent clip must NOT overwrite the already-backfilled longer body
        let shorter_body = "<div><p>这是一段比已有全文更短的摘要内容，虽然也明确超过八十个字符阈值以便真正进入回填逻辑，但因为总长度小于数据库里已保存的完整正文所以绝对不能覆盖掉原来的完整内容。</p></div>";
        let saved = state.rt.block_on(ingest_clipped_document(
            &state,
            &json!({
                "url": volatile_url,
                "title": "我电脑里装了十多个 Agent",
                "markdown": "较短正文 Markdown",
                "html": shorter_body,
            }),
        ))?;
        let after_shorter = state
            .rss_read()
            .get_article("art:wechat-digest")?
            .expect("article exists");
        assert_eq!(after_shorter.content_html.as_deref(), Some(filled));

        // 同一网页保存三次，只留下最后一次回执。
        let arrival = take_pending_clip_arrival().expect("收到剪藏回执");
        assert_eq!(arrival["articleId"], saved["articleId"]);
        assert!(take_pending_clip_arrival().is_none());
        Ok(())
    }

    #[test]
    fn open_knowledge_item_enqueues_pending_open_payload() {
        let _guard = ARRIVAL_TEST.lock();
        while take_pending_clip_arrival().is_some() {}
        let res = open_knowledge_item("book", "book-42", "book", "sip://book/book-42", "鳄鱼");
        assert_eq!(res["ok"], true);
        let pending = take_pending_open().expect("spotlight open queued");
        assert_eq!(pending["openInSip"], true);
        assert_eq!(pending["spotlightOpen"]["kind"], "book");
        assert_eq!(pending["spotlightOpen"]["id"], "book-42");
        assert_eq!(pending["spotlightOpen"]["query"], "鳄鱼");
    }

    #[test]
    fn extracts_x_self_thread_from_structured_payload_and_legacy_dom() {
        // Path A: structured xThreadReplies
        let structured = json!({
            "url": "https://x.com/vista8/status/2136348115154481643",
            "xThreadReplies": [
                {
                    "statusUrl": "https://x.com/vista8/status/2136349676865794221",
                    "html": "<p>下载地址 <a href=\"https://sip.qiaomu.ai\">sip.qiaomu.ai</a></p>"
                }
            ]
        });
        let replies_a = extract_x_self_thread_markdown(&structured, Some("vista8"), "2136348115154481643");
        assert_eq!(replies_a.len(), 1);
        assert!(replies_a[0].contains("[sip.qiaomu.ai](https://sip.qiaomu.ai)"), "{}", replies_a[0]);

        // Path B: legacy raw DOM containing focal tweet + reply composer + self-reply + others
        let legacy_dom = r#"<div>
            <article data-testid="tweet">
                <div data-testid="User-Name"><a href="/vista8">向阳乔木</a><a href="/vista8">@vista8</a></div>
                <div data-testid="tweetText">主帖正文</div>
                <a href="/vista8/status/2136348115154481643"><time datetime="2026-12-24T14:27:00Z">下午10:27</time></a>
            </article>
            <div>发布你的回复</div>
            <article data-testid="tweet">
                <div data-testid="User-Name"><a href="/vista8">向阳乔木</a><a href="/vista8">@vista8</a></div>
                <div data-testid="tweetText">下载地址 <a href="https://t.co/MRRHsOTxg5">sip.qiaomu.ai</a> 开源地址 <a href="https://t.co/io4l7b1VMZ">github.com/joeseesun/sip</a></div>
                <a href="/vista8/status/2136349676865794221"><time datetime="2026-12-24T14:30:00Z">23小时</time></a>
            </article>
            <article data-testid="tweet">
                <div data-testid="User-Name"><a href="/Pixelxzen">紫苏子</a><a href="/Pixelxzen">@Pixelxzen</a></div>
                <div data-testid="tweetText">评论区路人回复</div>
                <a href="/Pixelxzen/status/2136474652096835994"><time datetime="2026-12-24T22:00:00Z">15小时</time></a>
            </article>
            <article data-testid="tweet">
                <div data-testid="User-Name"><a href="/vista8">向阳乔木</a><a href="/vista8">@vista8</a></div>
                <div data-testid="tweetText">被别人隔开的后续回复</div>
                <a href="/vista8/status/2136348824776196473"><time datetime="2026-12-24T22:10:00Z">15小时</time></a>
            </article>
        </div>"#;
        let legacy = json!({
            "url": "https://x.com/vista8/status/2136348115154481643",
            "html": legacy_dom
        });
        let replies_b = extract_x_self_thread_markdown(&legacy, Some("vista8"), "2136348115154481643");
        assert_eq!(replies_b.len(), 1);
        assert!(replies_b[0].contains("https://sip.qiaomu.ai"), "{}", replies_b[0]);
        assert!(replies_b[0].contains("https://github.com/joeseesun/sip"), "{}", replies_b[0]);
        assert!(!replies_b[0].contains("评论区路人回复"));
        assert!(!replies_b[0].contains("被别人隔开的后续回复"));
    }

    #[test]
    fn prepare_clip_html_allows_video_only_x_status_dom() -> Result<()> {
        let mut x_payload = json!({
            "url": "https://x.com/vista8/status/2136348115154481643",
            "clipScope": "article",
            "html": r#"<video src="blob:https://x.com/abc"></video>"#
        });
        prepare_clip_html(&mut x_payload)?;
        assert!(x_payload.get("markdown").is_none());

        let mut non_x_payload = json!({
            "url": "https://example.org/post",
            "clipScope": "article",
            "html": r#"<video src="blob:https://example.org/abc"></video>"#
        });
        assert!(prepare_clip_html(&mut non_x_payload).is_err());
        Ok(())
    }

    #[test]
    fn writes_x_structured_clip_with_video_cover_and_self_thread() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = Arc::new(crate::test_state::make_test_state(dir.path()));
        let clip_dir = dir.path().join("clips");
        set_clip_folder(&state, clip_dir.to_str().unwrap())?;

        let extracted = ExtractedArticle {
            url: "https://x.com/vista8/status/999000111".into(),
            title: "Sip 演示视频".into(),
            byline: Some("向阳乔木 (@vista8)".into()),
            site_name: Some("X".into()),
            excerpt: Some("主帖正文".into()),
            published_time: Some("2026-12-24".into()),
            lead_image: Some("https://pbs.twimg.com/thumb/demo.jpg".into()),
            video_url: Some("https://video.twimg.com/demo.mp4".into()),
            content_html: "<p>主帖正文</p>".into(),
            content_markdown: "主帖正文".into(),
            text_content: "主帖正文".into(),
            engine: "x-structured".into(),
        };
        let payload = json!({
            "url": "https://x.com/vista8/status/999000111",
            "xThreadReplies": [
                {
                    "statusUrl": "https://x.com/vista8/status/999000112",
                    "html": "<p>自回复链接 <a href=\"https://sip.qiaomu.ai\">sip.qiaomu.ai</a></p>"
                }
            ]
        });

        let (_, md_path, _, _, has_video, pending) = state.rt.block_on(write_structured_x_ingest_clip(
            &state,
            extracted.clone(),
            Some("https://video.twimg.com/demo.mp4".into()),
            Some("https://pbs.twimg.com/thumb/demo.jpg".into()),
            &payload,
            Some("vista8"),
            "999000111",
        ))?;
        assert!(has_video);
        assert!(pending.is_some());
        let written = std::fs::read_to_string(&md_path)?;
        assert!(written.contains("video: \"https://video.twimg.com/demo.mp4\""), "{written}");
        assert!(written.contains("cover: \"https://pbs.twimg.com/thumb/demo.jpg\""), "{written}");
        assert!(written.contains("主帖正文\n\n---\n\n自回复链接 [sip.qiaomu.ai](https://sip.qiaomu.ai)"), "{written}");

        // Verify same_clip backfills missing video/cover on an older clip without overwriting body
        let old_md = "---\ntitle: \"Sip 演示视频\"\nsource: \"https://x.com/vista8/status/999000111\"\n---\n\n旧正文保留\n";
        std::fs::write(&md_path, old_md)?;
        let _ = state.rt.block_on(write_structured_x_ingest_clip(
            &state,
            extracted,
            Some("https://video.twimg.com/demo.mp4".into()),
            Some("https://pbs.twimg.com/thumb/demo.jpg".into()),
            &payload,
            Some("vista8"),
            "999000111",
        ))?;
        let backfilled = std::fs::read_to_string(&md_path)?;
        assert!(backfilled.contains("video: \"https://video.twimg.com/demo.mp4\""), "{backfilled}");
        assert!(backfilled.contains("cover: \"https://pbs.twimg.com/thumb/demo.jpg\""), "{backfilled}");
        assert!(backfilled.contains("旧正文保留"), "{backfilled}");
        Ok(())
    }

    #[test]
    fn background_media_localization_patches_video_cover_and_images_in_place() -> Result<()> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let dir = tempfile::tempdir()?;
        let state = Arc::new(crate::test_state::make_test_state(dir.path()));
        let clip_dir = dir.path().join("clips");
        set_clip_folder(&state, clip_dir.to_str().unwrap())?;

        state.rt.block_on(async {
            let server = TcpListener::bind("127.0.0.1:0").await?;
            let base = format!("http://{}", server.local_addr()?);
            let srv = tokio::spawn(async move {
                while let Ok((mut client, _)) = server.accept().await {
                    let mut buf = [0u8; 4096];
                    let n = client.read(&mut buf).await.unwrap_or(0);
                    let path = String::from_utf8_lossy(&buf[..n])
                        .split_whitespace()
                        .nth(1)
                        .unwrap_or("/")
                        .to_string();
                    let (ct, body): (&str, &[u8]) = match path.as_str() {
                        "/demo.mp4" => ("video/mp4", b"\x00\x00\x00\x18ftypmp42demo"),
                        "/cover.png" => ("image/png", b"\x89PNG\r\n\x1a\ncover"),
                        _ => ("image/png", b"\x89PNG\r\n\x1a\nbody"),
                    };
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = client.write_all(head.as_bytes()).await;
                    let _ = client.write_all(body).await;
                }
            });

            let source_url = format!("{base}/status/123");
            let video_url = format!("{base}/demo.mp4");
            let cover_url = format!("{base}/cover.png");
            let img_url = format!("{base}/photo.png");
            let body_md = format!("主帖正文\n\n![]({img_url})");
            let md_path = clip_dir.join("fast-clip.md");
            let initial_md = format!(
                "---\ntitle: \"Fast\"\nsource: \"{source_url}\"\ncover: \"{cover_url}\"\nvideo: \"{video_url}\"\n---\n\n{body_md}\n"
            );
            std::fs::write(&md_path, &initial_md)?;
            let (source, _, _) = index_clip(&state, &clip_dir, false, &md_path)?;

            let patched = localize_clip_media_in_place(
                &state,
                PendingMediaJob {
                    source_id: source.id.clone(),
                    source_url,
                    md_path: md_path.clone(),
                    clip_dir: clip_dir.clone(),
                    asset_slug: "clip-fast".into(),
                    body_md,
                    remote_video: Some(video_url),
                    remote_cover: Some(cover_url),
                },
            )
            .await;
            srv.abort();
            let _ = srv.await;

            assert!(patched);
            let updated = std::fs::read_to_string(&md_path)?;
            assert!(updated.contains("video: \"assets/clip-fast/video-01.mp4\""), "{updated}");
            assert!(updated.contains("cover: \"assets/clip-fast/cover.png\""), "{updated}");
            assert!(updated.contains("![](assets/clip-fast/img-01.png)"), "{updated}");
            assert!(clip_dir.join("assets/clip-fast/video-01.mp4").exists());
            assert!(clip_dir.join("assets/clip-fast/cover.png").exists());
            assert!(clip_dir.join("assets/clip-fast/img-01.png").exists());
            Ok::<_, anyhow::Error>(())
        })
    }
}

#[cfg(test)]
#[path = "clip_replay.rs"]
mod clip_replay;
