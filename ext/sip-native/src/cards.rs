/**
 * [INPUT]: desktop_files 统一导出路径、文件名和防覆盖写入。depends on card_ai, card_art, tiny_skia, image, reqwest, regex, base64, dirs, book_server::allowed_proxy_referer, social::{build_article_ai_material, SocialPostMeta}, bundled CJK fonts (LXGW WenKai, Noto Serif SC, Noto Sans CJK SC, Smiley Sans), subcast_core::{ai, db, ops, shared}, state::SipState
 * [OUTPUT]: macOS 只接受系统朗读设置的固定地址。exports blazing-fast Joka-grade 3:4 Xiaohongshu unlimited multi-slide deck generator for Episodes, RSS Articles, Social Posts, Books, and Preview Clips (with card_ai scenario routing, anti-cache-poisoning, social metadata, embedded photos, and anti-hotlink Referer fetching), cached-stage 1080×1440 renderer, parallel batch exporter, and Finder opener
 * [POS]: Native visual card deck engine inside ext/sip-native powering MediaCompanionPanel, ArticleReader, and BookReaderInspector "卡片" tabs + full-screen Lightbox
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::card_ai::{
    distill_cards_with_ai, has_ready_cards_provider, is_mechanical_fallback_deck,
    normalize_card_target_count, CardAiOutcome, CardContentKind,
};
use crate::rss_db::RssArticle;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use cosmic_text::Align;
use crate::card_art::*;
use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use subcast_core::{ai, db, ops, shared};
use tiny_skia::{FillRule, Pixmap, Transform, PremultipliedColorU8};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct XhsSlide {
    pub kind: String, // "cover" | "point" | "summary"
    #[serde(default)]
    pub kicker: String,
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub bullets: Vec<String>,
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub timestamp: String,
    #[serde(default, rename = "imageUrl")]
    pub image_url: String,
}

// Cached pre-painted stage + card frame per (theme_id, aspect_ratio) (eliminates 95% of tiny_skia radial gradient work!)
static STAGE_CACHE: Lazy<Mutex<HashMap<(&'static str, &'static str), Pixmap>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

pub(crate) fn card_dimensions(ratio: &str) -> (&'static str, u32, u32) {
    match ratio.trim() {
        "4:5" => ("4:5", 1080, 1350),
        "1:1" => ("1:1", 1080, 1080),
        "16:9" => ("16:9", 1600, 900),
        "9:16" => ("9:16", 1080, 1920),
        _ => ("3:4", CARD_W, CARD_H),
    }
}

fn is_cjk_ideograph(c: char) -> bool {
    matches!(c as u32, 0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0xF900..=0xFAFF)
}

fn is_fullwidth_cjk_punct(c: char) -> bool {
    matches!(
        c,
        '，' | '。' | '！' | '？' | '；' | '：' | '、' | '（' | '）' | '《' | '》' | '「' | '」' | '『' | '』' | '“' | '”' | '【' | '】' | '—' | '…'
    )
}

/// Applies W3C CLReq / 盘古之白 spacing rules for crisp CJK-English mixed card typography:
/// - Inserts a single space between CJK ideographs and ASCII letters/digits (e.g. `提速26倍` -> `提速 26 倍`, `OpenAI颠覆` -> `OpenAI 颠覆`).
/// - Preserves tight number+unit forms (`100%`, `26x`, `GPT-6.3`) and removes redundant spaces next to full-width CJK punctuation.
pub(crate) fn format_cjk_typography(input: &str) -> String {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    let mut out = String::with_capacity(trimmed.len() + 16);
    for (i, &c) in chars.iter().enumerate() {
        let prev = out.chars().last();
        if c == ' ' || c == '\t' {
            let next = chars.get(i + 1).copied();
            if prev.is_some_and(|p| p == ' ' || is_fullwidth_cjk_punct(p))
                || next.is_some_and(is_fullwidth_cjk_punct)
            {
                continue;
            }
            out.push(' ');
            continue;
        }
        if is_fullwidth_cjk_punct(c) {
            while out.ends_with(' ') {
                out.pop();
            }
            out.push(c);
            continue;
        }
        if let Some(p) = prev {
            let need_space = (is_cjk_ideograph(p) && (c.is_ascii_alphanumeric() || c == '@' || c == '#'))
                || ((p.is_ascii_alphanumeric() || p == '%') && is_cjk_ideograph(c));
            if need_space {
                out.push(' ');
            }
        }
        out.push(c);
    }
    out.trim().to_string()
}

fn resolve_footer_brand(show_title: &str, brand_mode: &str, brand_text: &str) -> String {
    match brand_mode.trim() {
        "hidden" => String::new(),
        "custom" => format_cjk_typography(brand_text),
        _ => format_cjk_typography(show_title),
    }
}

// Decoded article photos cached in memory for instant theme/font switching
static PHOTO_CACHE: Lazy<Mutex<HashMap<String, Option<Arc<Pixmap>>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

fn build_photo_client() -> reqwest::Client {
    let builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15");
    crate::http_client::build_with_proxy(builder).unwrap_or_else(|_| crate::http_client::client())
}

fn format_mmss(secs: f64) -> String {
    let s = secs.max(0.0).round() as u64;
    format!("{:02}:{:02}", s / 60, s % 60)
}

// ── Community Card Deck Sharing (Aligned with SubCast subcast.qiaomu.ai) ──────

#[derive(Serialize, Deserialize)]
struct SharedCardDeckEnvelope {
    v: u32,
    slides: Vec<XhsSlide>,
}

fn card_key_hash(raw: &str) -> String {
    let hex_str = hex::encode(Sha256::digest(raw.as_bytes()));
    format!("guid:{}", &hex_str[..40])
}

fn episode_card_keys(ep: &subcast_core::model::Episode) -> Vec<String> {
    shared::keys(ep)
        .into_iter()
        .map(|k| card_key_hash(&format!("sip:xhs-cards:v2:{k}")))
        .take(4)
        .collect()
}

fn article_card_keys(art: &RssArticle) -> Vec<String> {
    let mut keys = Vec::new();
    let link = art.link.trim();
    if !link.is_empty() {
        keys.push(card_key_hash(&format!("sip:xhs-cards:v2:url:{link}")));
    }
    if art.origin == "qiaomu" && !art.id.trim().is_empty() {
        keys.push(card_key_hash(&format!("sip:xhs-cards:v2:qm:{}", art.id.trim())));
    }
    keys.truncate(4);
    keys
}

async fn lookup_shared_cards(keys: &[String]) -> Option<Vec<XhsSlide>> {
    if keys.is_empty() {
        return None;
    }
    let raw = shared::lookup_article(keys, "zh-CN").await?;
    let env: SharedCardDeckEnvelope = serde_json::from_str(&raw).ok()?;
    if env.v == 2 && env.slides.len() >= 2 {
        Some(env.slides)
    } else {
        None
    }
}

async fn upload_shared_cards(
    state: &SipState,
    keys: &[String],
    title: &str,
    show: &str,
    model: &str,
    slides: &[XhsSlide],
) {
    if keys.is_empty() || slides.len() < 2 {
        return;
    }
    let (share_on, install) = {
        let conn = state.subcast.db.lock();
        let on = db::get_setting(&conn, "app")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|v| v.get("shareTranscripts").and_then(Value::as_bool))
            .unwrap_or(true);
        (on, ops::install_id(&conn))
    };
    if !share_on {
        return;
    }
    let env = SharedCardDeckEnvelope {
        v: 2,
        slides: slides.to_vec(),
    };
    let Ok(text) = serde_json::to_string(&env) else {
        return;
    };
    let _ = shared::upload_article(keys, title, show, "zh-CN", model, &text, install).await;
}

fn resolve_effective_target_count(
    state: &SipState,
    override_opt: Option<Option<u32>>,
) -> Option<usize> {
    match override_opt {
        Some(explicit) => normalize_card_target_count(explicit),
        None => normalize_card_target_count(state.rss_db.lock().get_sip_settings().card_target_count),
    }
}

/// Generates a content-proportional or fixed-count Xiaohongshu carousel deck from the episode transcript or deep article.
pub async fn generate_xhs_slides(
    state: &SipState,
    episode_id: &str,
    regenerate: bool,
    fast: bool,
    cache_only: bool,
    provider_id: Option<&str>,
    model: Option<&str>,
    stream_key: Option<&str>,
    target_count_override: Option<Option<u32>>,
) -> Result<Value> {
    let target_count = resolve_effective_target_count(state, target_count_override);
    let blob_key = match target_count {
        Some(n) => format!("xhs-slides-v2:n{n}"),
        None => "xhs-slides-v2".to_string(),
    };
    let ai_ready = !fast && has_ready_cards_provider(state, provider_id, model);
    let (ep, transcript, zh, deep_article, cached_slides, cached_title_zh) = {
        let conn = state.subcast.db.lock();
        let ep = db::get_episode_resolved(&conn, episode_id)?
            .ok_or_else(|| anyhow!("单集不存在：{episode_id}"))?;
        let eid = ep.id.as_str();
        let t = db::get_transcript(&conn, eid)?;
        let zh: Option<Vec<Option<String>>> = db::get_blob(&conn, eid, "zh")?
            .and_then(|raw| serde_json::from_str(&raw).ok());
        let deep = db::get_blob(&conn, eid, "qiaomu-deep")?
            .or_else(|| db::get_blob(&conn, eid, "article").ok().flatten())
            .filter(|s| s.trim().len() >= 200);
        let cached: Option<Vec<XhsSlide>> = if regenerate {
            None
        } else {
            db::get_blob(&conn, eid, &blob_key)?
                .and_then(|raw| serde_json::from_str::<Vec<XhsSlide>>(&raw).ok())
                .filter(|slides| !(ai_ready && is_mechanical_fallback_deck(slides)))
        };
        let title_zh = db::get_blob(&conn, eid, "title-zh")?;
        (ep, t, zh, deep, cached, title_zh)
    };
    let episode_id = ep.id.as_str();

    let show_title = ep.show_title.clone().unwrap_or_default();
    let display_title = cached_title_zh
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| ep.title.clone());

    if let Some(slides) = cached_slides.filter(|s| !s.is_empty()) {
        return Ok(json!({
            "slides": slides,
            "showTitle": show_title,
            "episodeTitle": display_title,
            "source": "本地缓存",
            "targetCount": target_count,
            "themes": themes_json(),
        }));
    }

    // Community shared card deck lookup (only for unlimited/auto mode so fixed-count requests stay exact)
    let card_keys = episode_card_keys(&ep);
    if !regenerate && !fast && target_count.is_none() {
        if let Some(shared_slides) = lookup_shared_cards(&card_keys)
            .await
            .filter(|s| !is_mechanical_fallback_deck(s))
        {
            if let Ok(raw) = serde_json::to_string(&shared_slides) {
                let _ = db::set_blob(&state.subcast.db.lock(), episode_id, &blob_key, &raw);
            }
            return Ok(json!({
                "slides": shared_slides,
                "showTitle": show_title,
                "episodeTitle": display_title,
                "source": "社区共享",
                "targetCount": target_count,
                "themes": themes_json(),
            }));
        }
    }

    if cache_only {
        return Ok(json!({
            "slides": [],
            "showTitle": show_title,
            "episodeTitle": display_title,
            "source": "",
            "notGenerated": true,
            "targetCount": target_count,
            "themes": themes_json(),
        }));
    }

    let t = transcript.ok_or_else(|| anyhow!("该单集尚无字幕，请先在「字幕」栏获取或识别字幕"))?;

    let (slides, source, shared_model, ai_warning, should_persist) = if fast {
        (
            build_fallback_slides(&display_title, &show_title, &t.segments, zh.as_deref(), target_count),
            "极速全文切片".to_string(),
            None,
            None,
            true,
        )
    } else {
        let material = if let Some(ref deep) = deep_article {
            deep.chars().take(16_000).collect::<String>()
        } else {
            ai::transcript_for_model(&t.segments, zh.as_deref(), 22_000)
        };
        match distill_cards_with_ai(
            state,
            CardContentKind::Episode,
            &show_title,
            &display_title,
            &material,
            "全文智能切片",
            provider_id,
            model,
            stream_key,
            target_count,
        )
        .await?
        {
            CardAiOutcome::Slides { slides, model_label } => (
                slides,
                format!("AI 提炼 · {model_label}"),
                Some(model_label),
                None,
                true,
            ),
            CardAiOutcome::Fallback {
                source_note,
                warning,
            } => (
                build_fallback_slides(&display_title, &show_title, &t.segments, zh.as_deref(), target_count),
                source_note,
                None,
                warning,
                false,
            ),
        }
    };

    if should_persist {
        if let Ok(raw) = serde_json::to_string(&slides) {
            let _ = db::set_blob(&state.subcast.db.lock(), episode_id, &blob_key, &raw);
        }
    }
    if target_count.is_none() {
        if let Some(ref mdl) = shared_model {
            upload_shared_cards(state, &card_keys, &display_title, &show_title, mdl, &slides).await;
        }
    }

    Ok(json!({
        "slides": slides,
        "showTitle": show_title,
        "episodeTitle": display_title,
        "source": source,
        "aiWarning": ai_warning,
        "targetCount": target_count,
        "themes": themes_json(),
    }))
}

fn is_usable_article_image(url: &str) -> bool {
    let u = url.trim();
    if !(u.starts_with("https://") || u.starts_with("http://")) {
        return false;
    }
    let lower = u.to_ascii_lowercase();
    if lower.ends_with(".svg")
        || lower.ends_with(".gif")
        || lower.ends_with(".ico")
        || lower.contains("favicon")
        || lower.contains("avatar")
        || lower.contains("emoji")
        || lower.contains("1x1")
        || lower.contains("pixel")
        || lower.contains("badge")
        || lower.contains("logo")
    {
        return false;
    }
    true
}

fn extract_article_images(art: &RssArticle) -> Vec<String> {
    static RE_HTML_IMG: Lazy<Regex> =
        Lazy::new(|| Regex::new(r#"(?i)<img[^>]+src=["']([^"']+)["']"#).unwrap());
    static RE_MD_IMG: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"!\[[^\]]*\]\((https?://[^)\s]+)\)").unwrap());

    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |raw: &str| -> bool {
        let u = raw.trim().replace("&amp;", "&");
        if is_usable_article_image(&u) && seen.insert(u.clone()) {
            out.push(u);
        }
        out.len() >= 12
    };

    if let Some(ref c) = art.image {
        let _ = push(c);
    }
    if let Some(meta) = art
        .social_meta_json
        .as_deref()
        .and_then(|raw| serde_json::from_str::<crate::social::SocialPostMeta>(raw).ok())
    {
        for u in &meta.images {
            if push(u) {
                return out;
            }
        }
        if let Some(ref p) = meta.video.as_ref().and_then(|v| v.poster.as_ref()) {
            if push(p) {
                return out;
            }
        }
        if let Some(ref t) = meta.link_card.as_ref().and_then(|c| c.thumb.as_ref()) {
            if push(t) {
                return out;
            }
        }
        for c in &meta.links {
            if let Some(ref t) = c.thumb {
                if push(t) {
                    return out;
                }
            }
        }
        if let Some(ref q) = meta.quoted {
            for u in &q.images {
                if push(u) {
                    return out;
                }
            }
            if let Some(ref p) = q.video.as_ref().and_then(|v| v.poster.as_ref()) {
                if push(p) {
                    return out;
                }
            }
        }
    }
    for src in [
        art.rewrite_body.as_deref(),
        art.translation_md.as_deref(),
        art.content_html.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        for cap in RE_HTML_IMG.captures_iter(src) {
            if let Some(m) = cap.get(1) {
                if push(m.as_str()) {
                    return out;
                }
            }
        }
        for cap in RE_MD_IMG.captures_iter(src) {
            if let Some(m) = cap.get(1) {
                if push(m.as_str()) {
                    return out;
                }
            }
        }
    }
    out
}

fn strip_markup_to_paragraphs(raw: &str) -> Vec<String> {
    static RE_SCRIPT: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?is)<(script|style)[^>]*>.*?</(script|style)>").unwrap());
    static RE_BLOCK: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)</?(p|div|h[1-6]|li|br|blockquote|section|article)[^>]*>").unwrap());
    static RE_TAG: Lazy<Regex> = Lazy::new(|| Regex::new(r"<[^>]+>").unwrap());
    static RE_MD_IMG: Lazy<Regex> = Lazy::new(|| Regex::new(r"!\[[^\]]*\]\([^)]*\)").unwrap());
    static RE_MD_LINK: Lazy<Regex> = Lazy::new(|| Regex::new(r"\[([^\]]+)\]\([^)]*\)").unwrap());

    let cleaned = RE_SCRIPT.replace_all(raw, "\n");
    let cleaned = RE_MD_IMG.replace_all(&cleaned, "\n");
    let cleaned = RE_MD_LINK.replace_all(&cleaned, "$1");
    let cleaned = RE_BLOCK.replace_all(&cleaned, "\n");
    let cleaned = RE_TAG.replace_all(&cleaned, "");
    let cleaned = cleaned
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'");

    let lines: Vec<String> = cleaned
        .lines()
        .map(|line| {
            line.trim()
                .trim_start_matches('#')
                .trim_start_matches('>')
                .trim_start_matches("- ")
                .trim_start_matches("* ")
                .trim()
                .replace("**", "")
                .replace("__", "")
        })
        .collect();
    let long_lines: Vec<String> = lines
        .iter()
        .filter(|s| s.chars().count() >= 4)
        .cloned()
        .collect();
    if !long_lines.is_empty() {
        return long_lines;
    }
    lines
        .into_iter()
        .filter(|s| s.chars().count() >= 2)
        .collect()
}

fn assign_article_images(slides: &mut [XhsSlide], images: &[String]) {
    if images.is_empty() || slides.is_empty() {
        return;
    }
    let mut img_idx = 0usize;
    // Cover slide gets the hero image first
    if slides[0].image_url.is_empty() {
        slides[0].image_url = images[img_idx].clone();
        img_idx += 1;
    }
    if img_idx >= images.len() {
        return;
    }
    // Distribute remaining distinct images evenly across point slides so cards look editorial & balanced
    let point_indices: Vec<usize> = slides
        .iter()
        .enumerate()
        .filter(|(_, s)| s.kind == "point" && s.image_url.is_empty())
        .map(|(i, _)| i)
        .collect();
    if point_indices.is_empty() {
        return;
    }
    let remaining = images.len() - img_idx;
    let step = (point_indices.len() / remaining.max(1)).max(1);
    for &si in point_indices.iter().step_by(step) {
        if img_idx >= images.len() {
            break;
        }
        slides[si].image_url = images[img_idx].clone();
        img_idx += 1;
    }
}

fn build_article_fallback_slides(
    title: &str,
    source_name: &str,
    paragraphs: &[String],
    target_count: Option<usize>,
) -> Vec<XhsSlide> {
    let total_chars: usize = paragraphs.iter().map(|s| s.chars().count()).sum();
    let point_count = match target_count {
        Some(n) if n >= 3 => {
            if paragraphs.is_empty() {
                0
            } else {
                (n - 2).min(paragraphs.len())
            }
        }
        _ => ((total_chars / 360).max(3)).min(22).min(paragraphs.len().max(1)),
    };
    let chunk_size = (paragraphs.len() / point_count.max(1)).max(1);
    let mut slides = Vec::new();

    slides.push(XhsSlide {
        kind: "cover".into(),
        kicker: source_name.chars().take(18).collect(),
        title: title.chars().take(36).collect(),
        subtitle: paragraphs
            .first()
            .map(|s| s.chars().take(58).collect())
            .unwrap_or_else(|| "深度全文精华图文拆解".into()),
        bullets: vec![],
        quote: String::new(),
        timestamp: String::new(),
        image_url: String::new(),
    });

    for idx in 0..point_count {
        let start_i = idx * chunk_size;
        if start_i >= paragraphs.len() {
            break;
        }
        let end_i = if idx + 1 == point_count {
            paragraphs.len()
        } else {
            ((idx + 1) * chunk_size).min(paragraphs.len())
        };
        let slice = &paragraphs[start_i..end_i];
        if slice.is_empty() {
            continue;
        }
        let step = (slice.len() / 3).max(1);
        let bullets: Vec<String> = slice
            .iter()
            .step_by(step)
            .take(3)
            .map(|s| s.chars().take(68).collect())
            .collect();
        let quote = slice
            .get(slice.len() / 2)
            .map(|s| s.chars().take(48).collect())
            .unwrap_or_default();
        let lead_title: String = slice[0].chars().take(18).collect();
        slides.push(XhsSlide {
            kind: "point".into(),
            kicker: format!("PART {:02}", idx + 1),
            title: if lead_title.chars().count() >= 6 {
                lead_title
            } else {
                format!("核心观点 {:02}", idx + 1)
            },
            subtitle: String::new(),
            bullets,
            quote,
            timestamp: String::new(),
            image_url: String::new(),
        });
    }

    slides.push(XhsSlide {
        kind: "summary".into(),
        kicker: "核心带走".into(),
        title: "这篇文章值得记住的要点".into(),
        subtitle: format!("整理自 {source_name}"),
        bullets: slides
            .iter()
            .skip(1)
            .take(3)
            .filter_map(|s| s.bullets.first().cloned())
            .collect(),
        quote: "在右上角点击「AI 精炼」可用大模型重写更具传播力的小红书金句文案。".into(),
        timestamp: String::new(),
        image_url: String::new(),
    });

    slides
}

/// Generates a content-proportional or fixed-count, image-enriched Xiaohongshu carousel deck from any RSS, Social, or Preview article.
pub async fn generate_article_xhs_slides(
    state: &SipState,
    article_id: &str,
    regenerate: bool,
    fast: bool,
    cache_only: bool,
    provider_id: Option<&str>,
    model: Option<&str>,
    article_fallback: Option<RssArticle>,
    stream_key: Option<&str>,
    target_count_override: Option<Option<u32>>,
) -> Result<Value> {
    let target_count = resolve_effective_target_count(state, target_count_override);
    let ai_ready = !fast && has_ready_cards_provider(state, provider_id, model);
    let cache_key = match target_count {
        Some(n) => format!("xhs_article_v2:{article_id}:n{n}"),
        None => format!("xhs_article_v2:{article_id}"),
    };
    let article = state
        .resolve_article_or_cache(article_id, article_fallback)?
        .ok_or_else(|| anyhow!("文章不存在：{article_id}"))?;
    let cached_slides: Option<Vec<XhsSlide>> = if regenerate {
        None
    } else {
        state
            .rss_db
            .lock()
            .get_kv(&cache_key)
            .and_then(|raw| serde_json::from_str::<Vec<XhsSlide>>(&raw).ok())
            .filter(|slides| !(ai_ready && is_mechanical_fallback_deck(slides)))
    };

    let show_title = article.source_name.trim().to_string();
    let display_title = article
        .rewrite_title
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| article.title_zh.clone().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| article.title.clone());

    if let Some(slides) = cached_slides.filter(|s| !s.is_empty()) {
        prefetch_slide_images(&slides).await;
        return Ok(json!({
            "slides": slides,
            "showTitle": show_title,
            "episodeTitle": display_title,
            "source": "本地缓存",
            "targetCount": target_count,
            "themes": themes_json(),
        }));
    }

    // Community shared article card deck lookup (only for unlimited/auto mode so fixed-count requests stay exact)
    let card_keys = article_card_keys(&article);
    if !regenerate && !fast && target_count.is_none() {
        if let Some(shared_slides) = lookup_shared_cards(&card_keys)
            .await
            .filter(|s| !is_mechanical_fallback_deck(s))
        {
            prefetch_slide_images(&shared_slides).await;
            if let Ok(raw) = serde_json::to_string(&shared_slides) {
                let _ = state.rss_db.lock().set_kv(&cache_key, &raw);
            }
            return Ok(json!({
                "slides": shared_slides,
                "showTitle": show_title,
                "episodeTitle": display_title,
                "source": "社区共享",
                "targetCount": target_count,
                "themes": themes_json(),
            }));
        }
    }

    if cache_only {
        return Ok(json!({
            "slides": [],
            "showTitle": show_title,
            "episodeTitle": display_title,
            "source": "",
            "notGenerated": true,
            "targetCount": target_count,
            "themes": themes_json(),
        }));
    }

    let material_text = crate::social::build_article_ai_material(state, &article, 18_000);
    let mut paragraphs = strip_markup_to_paragraphs(&material_text);
    if paragraphs.is_empty() && !display_title.trim().is_empty() {
        paragraphs.push(display_title.clone());
    }
    let article_images = extract_article_images(&article);

    let (mut slides, source, shared_model, ai_warning, should_persist) = if fast {
        (
            build_article_fallback_slides(&display_title, &show_title, &paragraphs, target_count),
            "极速全文切片".to_string(),
            None,
            None,
            true,
        )
    } else {
        let content_kind = if article.origin == "social" {
            CardContentKind::Social
        } else {
            CardContentKind::Article
        };
        match distill_cards_with_ai(
            state,
            content_kind,
            &show_title,
            &display_title,
            &material_text,
            "文章智能切片",
            provider_id,
            model,
            stream_key,
            target_count,
        )
        .await?
        {
            CardAiOutcome::Slides { slides, model_label } => (
                slides,
                format!("AI 提炼 · {model_label}"),
                Some(model_label),
                None,
                true,
            ),
            CardAiOutcome::Fallback {
                source_note,
                warning,
            } => (
                build_article_fallback_slides(&display_title, &show_title, &paragraphs, target_count),
                source_note,
                None,
                warning,
                false,
            ),
        }
    };

    // Embed real images from the article into cover & key point cards
    assign_article_images(&mut slides, &article_images);
    prefetch_slide_images(&slides).await;

    if should_persist {
        if let Ok(raw) = serde_json::to_string(&slides) {
            let _ = state.rss_db.lock().set_kv(&cache_key, &raw);
        }
    }
    if target_count.is_none() {
        if let Some(ref mdl) = shared_model {
            upload_shared_cards(state, &card_keys, &display_title, &show_title, mdl, &slides).await;
        }
    }

    Ok(json!({
        "slides": slides,
        "showTitle": show_title,
        "episodeTitle": display_title,
        "source": source,
        "aiWarning": ai_warning,
        "targetCount": target_count,
        "themes": themes_json(),
    }))
}

pub async fn generate_book_xhs_slides(state: &SipState, payload: &Value) -> Result<Value> {
    let book_id = payload
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 book id"))?;
    let regenerate = payload.get("regenerate").and_then(Value::as_bool).unwrap_or(false);
    let fast = payload.get("fast").and_then(Value::as_bool).unwrap_or(false);
    let provider_id = payload.get("providerId").and_then(Value::as_str);
    let model = payload.get("model").and_then(Value::as_str);
    let stream_key = payload.get("streamKey").and_then(Value::as_str);
    let target_count_override = payload
        .get("targetCount")
        .map(|v| v.as_u64().map(|n| n.min(u32::MAX as u64) as u32));
    let target_count = resolve_effective_target_count(state, target_count_override);
    let chapter_text = payload.get("chapterText").and_then(Value::as_str).unwrap_or("");
    let ai_ready = !fast && has_ready_cards_provider(state, provider_id, model);

    let book = state
        .book_db
        .lock()
        .get_book(book_id)?
        .ok_or_else(|| anyhow!("书籍不存在：{book_id}"))?;
    let cache_key = match target_count {
        Some(n) => format!("xhs_book_v1:{book_id}:n{n}"),
        None => format!("xhs_book_v1:{book_id}"),
    };
    if !regenerate {
        if let Some(raw) = state.book_db.lock().get_kv(&cache_key) {
            if let Ok(slides) = serde_json::from_str::<Vec<XhsSlide>>(&raw) {
                if !slides.is_empty() && !(ai_ready && is_mechanical_fallback_deck(&slides)) {
                    return Ok(json!({
                        "slides": slides,
                        "showTitle": book.author,
                        "episodeTitle": book.title,
                        "source": "本地缓存",
                        "targetCount": target_count,
                        "themes": themes_json(),
                    }));
                }
            }
        }
    }

    // Gather highlights + current chapter text as card source material
    let book_hls: Vec<String> = state
        .rss_db
        .lock()
        .list_highlights(Some("book"), None)
        .unwrap_or_default()
        .into_iter()
        .filter(|h| h.source_id == book.id)
        .map(|h| {
            if h.note.is_empty() {
                h.quote_orig
            } else {
                format!("{}（批注：{}）", h.quote_orig, h.note)
            }
        })
        .collect();

    let mut material_parts = Vec::new();
    if !book_hls.is_empty() {
        material_parts.push(format!("【读者划线与批注】\n{}", book_hls.join("\n\n")));
    }
    if !chapter_text.trim().is_empty() {
        material_parts.push(format!("【当前阅读章节】\n{}", chapter_text.trim()));
    }
    let joined = material_parts.join("\n\n");
    let paragraphs = strip_markup_to_paragraphs(if joined.trim().is_empty() { &book.title } else { &joined });

    let (slides, source, ai_warning, should_persist) = if fast || paragraphs.is_empty() {
        (
            build_article_fallback_slides(&book.title, &book.author, &paragraphs, target_count),
            "读书笔记切片".to_string(),
            None,
            fast,
        )
    } else {
        let mat: String = paragraphs.join("\n\n").chars().take(18_000).collect();
        let show_t = if book.author.is_empty() {
            "读书卡片".to_string()
        } else {
            book.author.clone()
        };
        match distill_cards_with_ai(
            state,
            CardContentKind::Book,
            &show_t,
            &book.title,
            &mat,
            "读书笔记切片",
            provider_id,
            model,
            stream_key,
            target_count,
        )
        .await?
        {
            CardAiOutcome::Slides { slides, model_label } => {
                (slides, format!("AI 提炼 · {model_label}"), None, true)
            }
            CardAiOutcome::Fallback {
                source_note,
                warning,
            } => (
                build_article_fallback_slides(&book.title, &book.author, &paragraphs, target_count),
                source_note,
                warning,
                false,
            ),
        }
    };
    if should_persist {
        if let Ok(raw) = serde_json::to_string(&slides) {
            let _ = state.book_db.lock().set_kv(&cache_key, &raw);
        }
    }
    Ok(json!({
        "slides": slides,
        "showTitle": book.author,
        "episodeTitle": book.title,
        "source": source,
        "aiWarning": ai_warning,
        "targetCount": target_count,
        "themes": themes_json(),
    }))
}

async fn prefetch_slide_images(slides: &[XhsSlide]) {
    let mut urls: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    {
        let cache = PHOTO_CACHE.lock();
        for s in slides {
            let u = s.image_url.trim();
            if !u.is_empty() && !cache.contains_key(u) && seen.insert(u.to_string()) {
                urls.push(u.to_string());
            }
        }
    }
    if urls.is_empty() {
        return;
    }

    let mut handles = Vec::with_capacity(urls.len());
    for url in urls.into_iter().take(10) {
        handles.push(tokio::spawn(async move {
            let decoded = fetch_and_decode_photo(&url).await;
            PHOTO_CACHE.lock().insert(url, decoded);
        }));
    }
    for h in handles {
        let _ = h.await;
    }
}

async fn fetch_and_decode_photo(url: &str) -> Option<Arc<Pixmap>> {
    let mut req = build_photo_client()
        .get(url)
        .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
    if let Some(referer) = crate::book_server::allowed_proxy_referer(url) {
        let origin = referer.trim_end_matches('/');
        req = req.header("Referer", referer).header("Origin", origin);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    if bytes.is_empty() || bytes.len() > 10 * 1024 * 1024 {
        return None;
    }
    let img = image::load_from_memory(&bytes).ok()?;
    let (w, h) = (img.width(), img.height());
    // Filter out tiny icons/trackers
    if w < 120 || h < 80 {
        return None;
    }
    // Downscale huge photos to at most 960px wide for snappy compositing
    let resized = if w > 960 {
        let nh = ((h as f32) * (960.0 / w as f32)).round().max(1.0) as u32;
        img.resize_exact(960, nh, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    let rgba = resized.to_rgba8();
    let (rw, rh) = rgba.dimensions();
    let mut pm = Pixmap::new(rw, rh)?;
    let dst = pm.pixels_mut();
    for (i, px) in rgba.pixels().enumerate() {
        let [r, g, b, a] = px.0;
        dst[i] = PremultipliedColorU8::from_rgba(
            ((r as u16 * a as u16) / 255) as u8,
            ((g as u16 * a as u16) / 255) as u8,
            ((b as u16 * a as u16) / 255) as u8,
            a,
        )
        .unwrap_or(PremultipliedColorU8::TRANSPARENT);
    }
    Some(Arc::new(pm))
}

fn build_fallback_slides(
    title: &str,
    show_title: &str,
    segments: &[subcast_core::model::Segment],
    zh: Option<&[Option<String>]>,
    target_count: Option<usize>,
) -> Vec<XhsSlide> {
    let lines: Vec<(f64, String)> = segments
        .iter()
        .enumerate()
        .filter_map(|(i, seg)| {
            let text = zh
                .and_then(|z| z.get(i))
                .and_then(|o| o.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| seg.text.trim());
            if text.len() < 6 {
                None
            } else {
                Some((seg.start, text.to_string()))
            }
        })
        .collect();

    // Scale card count naturally with total transcript density (or honor user-specified count)
    let total_chars: usize = lines.iter().map(|(_, s)| s.chars().count()).sum();
    let point_count = match target_count {
        Some(n) if n >= 3 => {
            if lines.is_empty() {
                0
            } else {
                (n - 2).min(lines.len())
            }
        }
        _ => ((total_chars / 380).max(4)).min(26).min(lines.len().max(1)),
    };
    let chunk_size = (lines.len() / point_count.max(1)).max(1);
    let mut slides = Vec::new();

    slides.push(XhsSlide {
        kind: "cover".into(),
        kicker: show_title.chars().take(18).collect(),
        title: title.chars().take(36).collect(),
        subtitle: lines
            .first()
            .map(|(_, s)| s.chars().take(58).collect())
            .unwrap_or_else(|| "整期字幕精华完整拆解".into()),
        bullets: vec![],
        quote: String::new(),
        timestamp: "00:00".into(),
        image_url: String::new(),
    });

    for idx in 0..point_count {
        let start_i = idx * chunk_size;
        if start_i >= lines.len() {
            break;
        }
        let end_i = if idx + 1 == point_count {
            lines.len()
        } else {
            ((idx + 1) * chunk_size).min(lines.len())
        };
        let slice = &lines[start_i..end_i];
        if slice.is_empty() {
            continue;
        }
        let step = (slice.len() / 3).max(1);
        let bullets: Vec<String> = slice
            .iter()
            .step_by(step)
            .take(3)
            .map(|(_, s)| s.chars().take(64).collect())
            .collect();
        let quote = slice
            .get(slice.len() / 2)
            .map(|(_, s)| s.chars().take(48).collect())
            .unwrap_or_default();
        let lead_title: String = slice[0].1.chars().take(18).collect();
        slides.push(XhsSlide {
            kind: "point".into(),
            kicker: format!("PART {:02}", idx + 1),
            title: if lead_title.chars().count() >= 6 {
                lead_title
            } else {
                format!("核心观点 {:02}", idx + 1)
            },
            subtitle: String::new(),
            bullets,
            quote,
            timestamp: format_mmss(slice[0].0),
            image_url: String::new(),
        });
    }

    slides.push(XhsSlide {
        kind: "summary".into(),
        kicker: "本期收束".into(),
        title: "值得带走的核心要点".into(),
        subtitle: format!("整理自 {show_title}"),
        bullets: slides
            .iter()
            .skip(1)
            .take(3)
            .filter_map(|s| s.bullets.first().cloned())
            .collect(),
        quote: "在设置中连接 AI 模型或本机 Agent，可点击「重新提炼」生成更具小红书网感的精炼卡片。".into(),
        timestamp: String::new(),
        image_url: String::new(),
    });

    slides
}

// ── Joka-Grade 1080×1440 Vector + Bundled-CJK-Font Painter ────────────────────

/// Renders an uncropped, width-adaptive rounded editorial photo frame (fits card width without horizontal clipping!).
/// Returns the actual rendered frame height.
fn draw_rounded_photo(
    pm: &mut Pixmap,
    photo: &Pixmap,
    x: f32,
    y: f32,
    w: f32,
    max_h: f32,
    radius: f32,
    backdrop: Rgba,
    border: Rgba,
) -> f32 {
    let sw = photo.width() as f32;
    let sh = photo.height() as f32;
    if sw <= 1.0 || sh <= 1.0 || max_h < 90.0 {
        return 0.0;
    }
    // Fit exact card width naturally; only cap height when photo is taller than max_h
    let natural_h = w * (sh / sw);
    let frame_h = natural_h.min(max_h).max(110.0);

    let Some(path) = rounded_rect(x, y, w, frame_h, radius) else {
        return 0.0;
    };
    let Some(mut mask) = tiny_skia::Mask::new(pm.width(), pm.height()) else {
        return 0.0;
    };
    mask.fill_path(&path, FillRule::Winding, true, Transform::identity());

    // Soft backdrop inside frame (visible only if tall portrait image is letterboxed vertically)
    fill_rrect(pm, x, y, w, frame_h, radius, backdrop);

    // Contain scaling: guarantees 100% of charts, diagrams & text remain unclipped!
    let scale = (w / sw).min(frame_h / sh);
    let draw_w = sw * scale;
    let draw_h = sh * scale;
    let tx = x + (w - draw_w) * 0.5;
    let ty = y + (frame_h - draw_h) * 0.5;
    let xform = Transform::from_row(scale, 0.0, 0.0, scale, tx, ty);

    let paint = tiny_skia::PixmapPaint {
        opacity: 1.0,
        blend_mode: tiny_skia::BlendMode::SourceOver,
        quality: tiny_skia::FilterQuality::Bilinear,
    };
    pm.draw_pixmap(0, 0, photo.as_ref(), &paint, xform, Some(&mask));
    stroke_rrect(pm, x, y, w, frame_h, radius, border, 1.5);
    frame_h
}

fn stage_pixmap_for(theme: &JokaTheme, aspect_ratio: &str) -> Result<Pixmap> {
    let (ratio_key, card_w, card_h) = card_dimensions(aspect_ratio);
    if let Some(cached) = STAGE_CACHE.lock().get(&(theme.id, ratio_key)) {
        return Ok(cached.clone());
    }
    let mut pm = Pixmap::new(card_w, card_h).ok_or_else(|| anyhow!("创建画布失败"))?;
    paint_stage_backdrop(&mut pm, theme);

    let v_scale = (card_h as f32 / 1440.0).clamp(0.72, 1.05);
    let base_inset = match theme.stage {
        StageKind::MuseumGold => 62.0,
        StageKind::SwissGrid => 50.0,
        _ => 56.0,
    };
    let inset = (base_inset * v_scale).round();
    let cw = card_w as f32 - inset * 2.0;
    let ch = card_h as f32 - inset * 2.0;
    let radius = match theme.stage {
        StageKind::SwissGrid => 10.0,
        StageKind::MuseumGold => 14.0,
        StageKind::Magazine => 18.0,
        _ => 30.0,
    };

    fill_rrect(
        &mut pm,
        inset,
        inset + 18.0,
        cw,
        ch,
        radius,
        if theme.dark {
            Rgba(0, 0, 0, 115)
        } else {
            Rgba(24, 20, 16, 14)
        },
    );
    fill_rrect(
        &mut pm,
        inset,
        inset + 8.0,
        cw,
        ch,
        radius,
        if theme.dark {
            Rgba(0, 0, 0, 70)
        } else {
            Rgba(24, 20, 16, 12)
        },
    );
    fill_rrect(&mut pm, inset, inset, cw, ch, radius, theme.surface);
    stroke_rrect(&mut pm, inset, inset, cw, ch, radius, theme.rule, 1.8);

    match theme.stage {
        StageKind::Magazine => {
            fill_rrect(&mut pm, inset + 2.0, inset + 2.0, cw - 4.0, 12.0, 6.0, theme.accent);
        }
        StageKind::SwissGrid => {
            fill_rect(&mut pm, inset + 64.0, inset + 30.0, 110.0, 8.0, theme.accent);
            fill_rect(&mut pm, inset + 182.0, inset + 30.0, 24.0, 8.0, theme.ink);
        }
        StageKind::MuseumGold => {
            stroke_rrect(
                &mut pm,
                inset + 18.0,
                inset + 18.0,
                cw - 36.0,
                ch - 36.0,
                radius - 6.0,
                theme.accent.with_alpha(90),
                1.2,
            );
        }
        StageKind::ObsidianHalo => {
            stroke_rrect(
                &mut pm,
                inset,
                inset,
                cw,
                ch,
                radius,
                theme.accent.with_alpha(80),
                1.8,
            );
        }
        _ => {}
    }

    STAGE_CACHE.lock().insert((theme.id, ratio_key), pm.clone());
    Ok(pm)
}

fn render_single_slide_pixmap(
    slide: &XhsSlide,
    idx: usize,
    total: usize,
    theme: &JokaTheme,
    font_override: Option<&str>,
    show_title: &str,
    aspect_ratio: &str,
    brand_mode: &str,
    brand_text: &str,
) -> Result<Pixmap> {
    let (_ratio_key, card_w, card_h) = card_dimensions(aspect_ratio);
    let mut pm = stage_pixmap_for(theme, aspect_ratio)?;

    let title_fam = resolve_font_override(font_override, theme.title_font);
    let body_fam = resolve_font_override(font_override, theme.body_font);

    let v_scale = (card_h as f32 / 1440.0).clamp(0.72, 1.05);
    let font_scale = (card_h as f32 / 1440.0).clamp(0.78, 1.04);
    let base_inset = match theme.stage {
        StageKind::MuseumGold => 62.0,
        StageKind::SwissGrid => 50.0,
        _ => 56.0,
    };
    let inset = (base_inset * v_scale).round();
    let cw = card_w as f32 - inset * 2.0;
    let card_h_f = card_h as f32;

    let photo: Option<Arc<Pixmap>> = if !slide.image_url.trim().is_empty() {
        PHOTO_CACHE
            .lock()
            .get(slide.image_url.trim())
            .and_then(|o| o.clone())
    } else {
        None
    };

    let side_pad = if card_w > 1200 { 88.0 } else { 68.0 };
    let pad_x = inset + side_pad;
    let inner_w = cw - side_pad * 2.0;
    let top_y = inset + (62.0 * v_scale).round();

    let clean_title = format_cjk_typography(&slide.title);
    let clean_subtitle = format_cjk_typography(&slide.subtitle);
    let clean_quote = format_cjk_typography(&slide.quote);
    let footer_brand = resolve_footer_brand(show_title, brand_mode, brand_text);

    // Masthead row: Kicker / Edition + Page counter
    let kicker = if !slide.kicker.trim().is_empty() {
        format_cjk_typography(&slide.kicker)
    } else if slide.kind == "cover" {
        footer_brand.chars().take(18).collect()
    } else if slide.kind == "summary" {
        "核心收束".to_string()
    } else {
        format!("POINT {:02}", idx)
    };
    draw_text(
        &mut pm,
        &kicker,
        body_fam,
        pad_x,
        top_y,
        inner_w * 0.68,
        24.0,
        32.0,
        theme.accent,
        true,
        Align::Left,
        1,
    );
    draw_text(
        &mut pm,
        &format!("{:02} / {:02}", idx + 1, total),
        FAM_SANS,
        pad_x + inner_w * 0.68,
        top_y,
        inner_w * 0.32,
        24.0,
        32.0,
        theme.muted,
        true,
        Align::Right,
        1,
    );

    // Magazine thick-thin double rule OR clean single hairline
    if theme.stage == StageKind::Magazine || theme.stage == StageKind::MuseumGold {
        fill_rect(&mut pm, pad_x, top_y + 46.0, inner_w, 2.2, theme.ink.with_alpha(200));
        fill_rect(&mut pm, pad_x, top_y + 52.0, inner_w, 1.0, theme.rule);
    } else {
        fill_rect(&mut pm, pad_x, top_y + 46.0, inner_w, 1.5, theme.rule);
    }

    let mut cur_y = top_y + (98.0 * v_scale).round();

    if slide.kind == "cover" {
        // Oversized decorative ambient quote glyph in top-right of card
        draw_text(
            &mut pm,
            "“",
            FAM_SERIF,
            pad_x + inner_w - 140.0,
            cur_y - 26.0,
            140.0,
            (180.0 * font_scale).round(),
            (180.0 * font_scale).round(),
            theme.accent.with_alpha(if theme.dark { 46 } else { 32 }),
            true,
            Align::Right,
            1,
        );

        // Editorial category pill
        let badge_text = format!("深度图文 · 共 {} 页", total);
        let badge_w = 248.0;
        let badge_h = (48.0 * v_scale).clamp(38.0, 48.0);
        fill_rrect(&mut pm, pad_x, cur_y, badge_w, badge_h, badge_h * 0.5, theme.surface_soft);
        stroke_rrect(&mut pm, pad_x, cur_y, badge_w, badge_h, badge_h * 0.5, theme.accent.with_alpha(75), 1.5);
        draw_text(
            &mut pm,
            &badge_text,
            body_fam,
            pad_x,
            cur_y + (badge_h - 28.0) * 0.5,
            badge_w,
            23.0 * font_scale,
            28.0 * font_scale,
            theme.accent,
            true,
            Align::Center,
            1,
        );
        cur_y += (108.0 * v_scale).round();

        // Expressive oversized cover headline (scaled smoothly for compact/widescreen ratios)
        let th = draw_text(
            &mut pm,
            &clean_title,
            title_fam,
            pad_x,
            cur_y,
            inner_w,
            (72.0 * font_scale).round(),
            (98.0 * font_scale).round(),
            theme.ink,
            true,
            Align::Left,
            if card_h <= 960 { 2 } else { 4 },
        );
        cur_y += th + (42.0 * v_scale).round();

        // Signature two-tone accent bar
        fill_rrect(&mut pm, pad_x, cur_y, 88.0, 8.0, 4.0, theme.accent);
        fill_rrect(&mut pm, pad_x + 98.0, cur_y, 24.0, 8.0, 4.0, theme.accent2);
        cur_y += (40.0 * v_scale).round();

        // Embedded editorial hero photo from article (width-adaptive, uncropped; tall photos get generous visual stage!)
        if let Some(ref pic) = photo {
            let aspect = (pic.height() as f32) / (pic.width().max(1) as f32);
            let target_cap = (if aspect >= 0.72 { 500.0 } else { 420.0 }) * v_scale;
            let max_photo_h = (card_h_f - inset - 220.0 * v_scale - cur_y).clamp(150.0, target_cap);
            if max_photo_h >= 150.0 {
                let drawn_h = draw_rounded_photo(
                    &mut pm,
                    pic,
                    pad_x,
                    cur_y,
                    inner_w,
                    max_photo_h,
                    20.0,
                    theme.surface_soft,
                    theme.rule,
                );
                if drawn_h > 0.0 {
                    cur_y += drawn_h + (30.0 * v_scale).round();
                }
            }
        }

        if !clean_subtitle.is_empty() && cur_y < card_h_f - 190.0 * v_scale {
            let sh = draw_text(
                &mut pm,
                &clean_subtitle,
                body_fam,
                pad_x,
                cur_y,
                inner_w,
                (if photo.is_some() { 32.0 } else { 36.0 } * font_scale).round(),
                (if photo.is_some() { 50.0 } else { 58.0 } * font_scale).round(),
                theme.muted,
                false,
                Align::Left,
                if photo.is_some() || card_h <= 960 { 2 } else { 5 },
            );
            cur_y += sh + (36.0 * v_scale).round();
        }

        if !clean_quote.is_empty() && cur_y < card_h_f - 190.0 * v_scale {
            let qtext = format!("“{}”", clean_quote);
            let chars_per_line = if card_w > 1200 { 38.0 } else { 24.0 };
            let q_lines = ((qtext.chars().count() as f32) / chars_per_line).ceil().clamp(1.0, if card_h <= 960 { 2.0 } else { 3.0 });
            let q_lh = (48.0 * font_scale).round();
            let qh = q_lines * q_lh + (52.0 * v_scale).round();
            if cur_y + qh <= card_h_f - inset - 96.0 * v_scale {
                fill_rrect(&mut pm, pad_x, cur_y, inner_w, qh, 24.0, theme.surface_soft);
                stroke_rrect(&mut pm, pad_x, cur_y, inner_w, qh, 24.0, theme.rule, 1.5);
                draw_text(
                    &mut pm,
                    &qtext,
                    body_fam,
                    pad_x + 36.0,
                    cur_y + (26.0 * v_scale).round(),
                    inner_w - 72.0,
                    (30.0 * font_scale).round(),
                    q_lh,
                    theme.ink,
                    false,
                    Align::Left,
                    if card_h <= 960 { 2 } else { 3 },
                );
            }
        }
    } else {
        // Subtle giant watermark numeral on top-right for editorial hierarchy
        let wm = if slide.kind == "summary" {
            "END".to_string()
        } else {
            format!("{:02}", idx)
        };
        draw_text(
            &mut pm,
            &wm,
            FAM_SMILEY,
            pad_x + inner_w - 220.0,
            cur_y - 34.0 * v_scale,
            220.0,
            (150.0 * font_scale).round(),
            (150.0 * font_scale).round(),
            theme.accent.with_alpha(if theme.dark { 36 } else { 22 }),
            true,
            Align::Right,
            1,
        );

        if !slide.timestamp.trim().is_empty() {
            let ts_label = format!("⏱ {}", slide.timestamp.trim());
            fill_rrect(&mut pm, pad_x, cur_y - 10.0, 148.0, 42.0, 21.0, theme.surface_soft);
            stroke_rrect(&mut pm, pad_x, cur_y - 10.0, 148.0, 42.0, 21.0, theme.rule, 1.2);
            draw_text(
                &mut pm,
                &ts_label,
                FAM_SANS,
                pad_x,
                cur_y - 1.0,
                148.0,
                21.0,
                26.0,
                theme.accent,
                true,
                Align::Center,
                1,
            );
            cur_y += (58.0 * v_scale).round();
        }

        // Bold section headline
        let th = draw_text(
            &mut pm,
            &clean_title,
            title_fam,
            pad_x,
            cur_y,
            inner_w - 40.0,
            (54.0 * font_scale).round(),
            (74.0 * font_scale).round(),
            theme.ink,
            true,
            Align::Left,
            if card_h <= 960 { 2 } else { 3 },
        );
        cur_y += th + (32.0 * v_scale).round();

        if !clean_subtitle.is_empty() {
            let sh = draw_text(
                &mut pm,
                &clean_subtitle,
                body_fam,
                pad_x,
                cur_y,
                inner_w,
                (30.0 * font_scale).round(),
                (46.0 * font_scale).round(),
                theme.muted,
                false,
                Align::Left,
                2,
            );
            cur_y += sh + (24.0 * v_scale).round();
        }

        // Embedded article photo frame inside point card
        let mut bullet_limit = 4usize;
        if let Some(ref pic) = photo {
            let aspect = (pic.height() as f32) / (pic.width().max(1) as f32);
            let (reserve_below, target_cap, max_b) = if aspect >= 1.15 {
                (210.0 * v_scale, 680.0 * v_scale, 1)
            } else if aspect >= 0.72 {
                (270.0 * v_scale, 560.0 * v_scale, 2)
            } else {
                (400.0 * v_scale, 390.0 * v_scale, 4)
            };
            bullet_limit = max_b;
            let max_photo_h = (card_h_f - inset - reserve_below - cur_y).clamp(140.0, target_cap);
            if max_photo_h >= 140.0 {
                let drawn_h = draw_rounded_photo(
                    &mut pm,
                    pic,
                    pad_x,
                    cur_y,
                    inner_w,
                    max_photo_h,
                    18.0,
                    theme.surface_soft,
                    theme.rule,
                );
                if drawn_h > 0.0 {
                    cur_y += drawn_h + (26.0 * v_scale).round();
                }
            }
        }

        // Airy numbered editorial points (zero left vertical accent bars!)
        for (bi, bullet) in slide.bullets.iter().take(bullet_limit).enumerate() {
            if cur_y > card_h_f - inset - 165.0 * v_scale {
                break;
            }
            let badge_sz = (40.0 * font_scale).round();
            fill_rrect(
                &mut pm,
                pad_x,
                cur_y + 7.0 * v_scale,
                badge_sz,
                badge_sz,
                badge_sz * 0.5,
                theme.accent.with_alpha(if theme.dark { 48 } else { 28 }),
            );
            draw_text(
                &mut pm,
                &format!("{}", bi + 1),
                FAM_SANS,
                pad_x,
                cur_y + (13.0 * v_scale).round(),
                badge_sz,
                (22.0 * font_scale).round(),
                (26.0 * font_scale).round(),
                theme.accent,
                true,
                Align::Center,
                1,
            );
            let clean_bullet = format_cjk_typography(bullet);
            let bh = draw_text(
                &mut pm,
                &clean_bullet,
                body_fam,
                pad_x + badge_sz + 18.0,
                cur_y,
                inner_w - badge_sz - 18.0,
                (34.0 * font_scale).round(),
                (56.0 * font_scale).round(),
                theme.ink,
                false,
                Align::Left,
                if card_h <= 960 { 2 } else { 4 },
            );
            cur_y += bh + (30.0 * v_scale).round();
        }

        // Soft rounded pull-quote card (ZERO left vertical bar, content-fitted height!)
        if !clean_quote.is_empty() && cur_y < card_h_f - 190.0 * v_scale {
            let qtext = format!("“{}”", clean_quote);
            let chars_per_line = if card_w > 1200 { 38.0 } else { 25.0 };
            let q_lines = ((qtext.chars().count() as f32) / chars_per_line).ceil().clamp(1.0, if card_h <= 960 { 2.0 } else { 3.0 });
            let q_lh = (46.0 * font_scale).round();
            let box_h = q_lines * q_lh + (52.0 * v_scale).round();
            let box_y = (cur_y + 14.0 * v_scale).min(card_h_f - inset - 110.0 * v_scale - box_h);
            if box_y >= cur_y - 4.0 {
                fill_rrect(&mut pm, pad_x, box_y, inner_w, box_h, 22.0, theme.surface_soft);
                stroke_rrect(&mut pm, pad_x, box_y, inner_w, box_h, 22.0, theme.rule, 1.5);
                draw_text(
                    &mut pm,
                    &qtext,
                    body_fam,
                    pad_x + 34.0,
                    box_y + (26.0 * v_scale).round(),
                    inner_w - 68.0,
                    (29.0 * font_scale).round(),
                    q_lh,
                    theme.ink,
                    false,
                    Align::Left,
                    if card_h <= 960 { 2 } else { 3 },
                );
            }
        }
    }

    // Minimal editorial footer: honors brandMode ("auto" | "custom" | "hidden")
    if !footer_brand.is_empty() {
        let foot_y = card_h_f - inset - (80.0 * v_scale).round();
        fill_rect(&mut pm, pad_x, foot_y - (24.0 * v_scale).round(), inner_w, 1.5, theme.rule);
        draw_text(
            &mut pm,
            &footer_brand.chars().take(36).collect::<String>(),
            body_fam,
            pad_x,
            foot_y,
            inner_w,
            (23.0 * font_scale).round(),
            (30.0 * font_scale).round(),
            theme.muted,
            false,
            Align::Left,
            1,
        );
    }

    Ok(pm)
}

fn encode_pixmap_jpeg_fast(pm: &Pixmap) -> Result<Vec<u8>> {
    let pixels = pm.pixels();
    let mut rgb = Vec::with_capacity(pixels.len() * 3);
    for px in pixels {
        rgb.push(px.red());
        rgb.push(px.green());
        rgb.push(px.blue());
    }
    let mut out = Vec::with_capacity(64 * 1024);
    let mut enc = JpegEncoder::new_with_quality(&mut out, 91);
    enc.encode(&rgb, pm.width(), pm.height(), ExtendedColorType::Rgb8)
        .map_err(|e| anyhow!("编码 JPEG 失败：{e}"))?;
    Ok(out)
}

pub async fn render_xhs_slides(payload: &Value) -> Result<Value> {
    let slides: Vec<XhsSlide> = serde_json::from_value(
        payload.get("slides").cloned().unwrap_or_else(|| json!([])),
    )?;
    if slides.is_empty() {
        return Err(anyhow!("没有可渲染的卡片内容"));
    }
    prefetch_slide_images(&slides).await;

    let theme_id = payload
        .get("themeId")
        .and_then(Value::as_str)
        .unwrap_or("magazine");
    let font_id = payload.get("fontId").and_then(Value::as_str);
    let show_title = payload
        .get("showTitle")
        .and_then(Value::as_str)
        .unwrap_or("");
    let aspect_ratio = payload
        .get("aspectRatio")
        .and_then(Value::as_str)
        .unwrap_or("3:4");
    let brand_mode = payload
        .get("brandMode")
        .and_then(Value::as_str)
        .unwrap_or("auto");
    let brand_text = payload
        .get("brandText")
        .and_then(Value::as_str)
        .unwrap_or("");
    let theme = theme_by_id(theme_id);
    let total = slides.len();

    // Step 1: Render all Pixmaps (cached stage clone < 1ms + fast font glyph blit)
    let mut pixmaps = Vec::with_capacity(total);
    for (i, slide) in slides.iter().enumerate() {
        pixmaps.push(render_single_slide_pixmap(
            slide,
            i,
            total,
            theme,
            font_id,
            show_title,
            aspect_ratio,
            brand_mode,
            brand_text,
        )?);
    }

    // Step 2: Encode all full-HD 1080×1440 JPEGs in parallel across CPU cores!
    let encoded: Result<Vec<String>> = std::thread::scope(|s| {
        let handles: Vec<_> = pixmaps
            .iter()
            .map(|pm| {
                s.spawn(move || {
                    let jpg = encode_pixmap_jpeg_fast(pm)?;
                    Ok::<String, anyhow::Error>(format!("data:image/jpeg;base64,{}", B64.encode(jpg)))
                })
            })
            .collect();
        let mut out = Vec::with_capacity(handles.len());
        for h in handles {
            let res = h.join().map_err(|_| anyhow!("卡片并行渲染异常"))??;
            out.push(res);
        }
        Ok(out)
    });

    Ok(json!({ "images": encoded?, "themeId": theme.id }))
}

fn sanitize_folder_name(name: &str) -> String {
    crate::desktop_files::safe_stem(name, "Sip卡片", 48)
}

pub async fn export_xhs_slides(state: &SipState, payload: &Value) -> Result<Value> {
    let slides: Vec<XhsSlide> = serde_json::from_value(
        payload.get("slides").cloned().unwrap_or_else(|| json!([])),
    )?;
    if slides.is_empty() {
        return Err(anyhow!("没有可导出的卡片"));
    }
    prefetch_slide_images(&slides).await;

    let theme_id = payload
        .get("themeId")
        .and_then(Value::as_str)
        .unwrap_or("magazine");
    let font_id = payload.get("fontId").and_then(Value::as_str);
    let show_title = payload
        .get("showTitle")
        .and_then(Value::as_str)
        .unwrap_or("");
    let aspect_ratio = payload
        .get("aspectRatio")
        .and_then(Value::as_str)
        .unwrap_or("3:4");
    let brand_mode = payload
        .get("brandMode")
        .and_then(Value::as_str)
        .unwrap_or("auto");
    let brand_text = payload
        .get("brandText")
        .and_then(Value::as_str)
        .unwrap_or("");
    let episode_title = payload
        .get("episodeTitle")
        .and_then(Value::as_str)
        .unwrap_or("小红书卡片");

    let saved_dir = db::get_setting(&state.subcast.db.lock(), "sipCardExportDir")
        .ok()
        .flatten()
        .and_then(|v| serde_json::from_str::<String>(&v).ok())
        .unwrap_or_default();
    let raw_base = payload
        .get("exportDir")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let t = saved_dir.trim();
            if t.is_empty() {
                None
            } else {
                Some(t.to_string())
            }
        });

    let base_dir = crate::desktop_files::export_folder(raw_base.as_deref().unwrap_or(""), "Sip卡片")?;
    let folder = base_dir.join(sanitize_folder_name(episode_title));
    let theme = theme_by_id(theme_id);
    let total = slides.len();
    let mut rendered = Vec::with_capacity(total);
    for (i, slide) in slides.iter().enumerate() {
        let pm = render_single_slide_pixmap(
            slide,
            i,
            total,
            theme,
            font_id,
            show_title,
            aspect_ratio,
            brand_mode,
            brand_text,
        )?;
        let suffix = sanitize_folder_name(&slide.title);
        let stem = format!("{:02}-{}", i + 1, suffix.chars().take(20).collect::<String>());
        rendered.push((pm, stem));
    }

    // Parallel lossless PNG encoding + write to disk across CPU cores
    let files: Result<Vec<String>> = std::thread::scope(|s| {
        let handles: Vec<_> = rendered
            .iter()
            .map(|(pm, stem)| {
                let folder = &folder;
                s.spawn(move || {
                    let png = encode_pixmap_png_fast(pm)?;
                    let fpath = crate::desktop_files::save_named(png.as_slice(), folder, stem, "png")?;
                    Ok::<String, anyhow::Error>(fpath.to_string_lossy().to_string())
                })
            })
            .collect();
        let mut out = Vec::with_capacity(handles.len());
        for h in handles {
            out.push(h.join().map_err(|_| anyhow!("并行导出卡片异常"))??);
        }
        Ok(out)
    });
    let files = files?;

    Ok(json!({
        "dir": folder.to_string_lossy().to_string(),
        "files": files,
        "count": files.len(),
    }))
}

pub fn open_system_path(path: &str) -> Result<Value> {
    let p = path.trim();
    if p.is_empty() {
        return Err(anyhow!("路径为空"));
    }
    #[cfg(target_os = "macos")]
    if p == "x-apple.systempreferences:com.apple.Accessibility-Settings.extension?AX_SPOKEN_VOICE" {
        let status = crate::desktop_process::command("/usr/bin/open")
            .arg(p)
            .status()
            .map_err(|e| anyhow!("无法打开系统设置：{e}"))?;
        if !status.success() {
            return Err(anyhow!("系统设置跳转失败"));
        }
        return Ok(json!({ "ok": true }));
    }
    let expanded = crate::desktop_files::local_path(p)?;
    let reveal_file = expanded.is_file();
    let target = if reveal_file || expanded.is_dir() {
        expanded
    } else if let Some(parent) = expanded.parent().filter(|d| d.exists()) {
        parent.to_path_buf()
    } else {
        let _ = std::fs::create_dir_all(&expanded);
        expanded
    };
    crate::desktop_files::reveal(&target)?;
    Ok(json!({ "ok": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::social::{SocialLinkCard, SocialPostMeta, SocialQuotedPost, SocialVideoMeta};

    #[test]
    fn formats_cjk_latin_spacing_per_clreq_and_resolves_ratio_and_brand() {
        assert_eq!(
            format_cjk_typography("提速26倍！OpenAI颠覆电脑操作方式"),
            "提速 26 倍！OpenAI 颠覆电脑操作方式"
        );
        assert_eq!(
            format_cjk_typography("从截图轮询到实时视频流，深度拆解Skydive、GPT-6.3与DeepSeek新模型"),
            "从截图轮询到实时视频流，深度拆解 Skydive、GPT-6.3 与 DeepSeek 新模型"
        );
        assert_eq!(
            format_cjk_typography("100%还原 ， 你好 ！ 欢迎来到这里 。"),
            "100% 还原，你好！欢迎来到这里。"
        );
        assert_eq!(card_dimensions("16:9"), ("16:9", 1600, 900));
        assert_eq!(card_dimensions("1:1"), ("1:1", 1080, 1080));
        assert_eq!(card_dimensions("unknown"), ("3:4", 1080, 1440));
        assert_eq!(resolve_footer_brand("Latent Space", "auto", ""), "Latent Space");
        assert_eq!(resolve_footer_brand("Latent Space", "custom", "@向阳乔木"), "@向阳乔木");
        assert_eq!(resolve_footer_brand("Latent Space", "hidden", "@向阳乔木"), "");
    }

    #[test]
    fn extract_article_images_reads_social_meta_and_quoted_images() {
        let meta = SocialPostMeta {
            platform: "xiaohongshu".to_string(),
            author: "测试".to_string(),
            handle: "xhs:1".to_string(),
            images: vec![
                "https://sns-img-bd.xhscdn.com/p1.jpg".to_string(),
                "https://sns-img-bd.xhscdn.com/p2.jpg".to_string(),
            ],
            video: Some(SocialVideoMeta {
                url: "https://sns-video-bd.xhscdn.com/v.mp4".to_string(),
                poster: Some("https://sns-img-bd.xhscdn.com/poster.jpg".to_string()),
                duration_ms: None,
                is_gif: false,
            }),
            link_card: Some(SocialLinkCard {
                url: "https://example.com".to_string(),
                title: "Link".to_string(),
                description: String::new(),
                thumb: Some("https://cdn.example.com/thumb.jpg".to_string()),
                domain: "example.com".to_string(),
            }),
            quoted: Some(SocialQuotedPost {
                author: "Orig".to_string(),
                handle: "@orig".to_string(),
                text: "Quoted".to_string(),
                url: None,
                images: vec!["https://pbs.twimg.com/media/q1.jpg".to_string()],
                video: None,
                ..Default::default()
            }),
            ..Default::default()
        };
        let art = RssArticle {
            id: "clip:xhs".to_string(),
            source_id: "preview-clip:xhs".to_string(),
            source_name: "小红书".to_string(),
            origin: "social".to_string(),
            title: "配图笔记".to_string(),
            title_zh: None,
            summary: String::new(),
            link: "https://www.xiaohongshu.com/explore/1".to_string(),
            image: None,
            audio_url: None,
            video_url: None,
            published: None,
            published_ts: 0,
            content_html: Some("<p>看图</p>".to_string()),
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
            reading_minutes: 1,
            highlight_count: 0,
            social_meta_json: serde_json::to_string(&meta).ok(),
        };
        let imgs = extract_article_images(&art);
        assert_eq!(
            imgs,
            vec![
                "https://sns-img-bd.xhscdn.com/p1.jpg",
                "https://sns-img-bd.xhscdn.com/p2.jpg",
                "https://sns-img-bd.xhscdn.com/poster.jpg",
                "https://cdn.example.com/thumb.jpg",
                "https://pbs.twimg.com/media/q1.jpg",
            ]
        );
    }

    #[test]
    fn strip_markup_to_paragraphs_keeps_short_social_posts() {
        let short_post = "<p>AI 正在改变阅读方式</p><p>试试看</p>";
        let paras = strip_markup_to_paragraphs(short_post);
        assert_eq!(paras, vec!["AI 正在改变阅读方式"]);

        let very_short = "<p>早安</p>";
        assert_eq!(strip_markup_to_paragraphs(very_short), vec!["早安"]);
    }

    #[test]
    fn fallback_slides_honor_target_count_and_unlimited_mode() {
        let paras: Vec<String> = (1..=12)
            .map(|i| format!("第 {i} 段核心观点：这是一段用于测试知识卡片分卡逻辑的足够长内容。"))
            .collect();
        assert_eq!(build_article_fallback_slides("标题", "来源", &paras, Some(4)).len(), 4);
        assert_eq!(build_article_fallback_slides("标题", "来源", &paras, Some(6)).len(), 6);
        assert_eq!(build_article_fallback_slides("标题", "来源", &paras, Some(9)).len(), 9);
        assert_eq!(build_article_fallback_slides("标题", "来源", &paras, None).len(), 5);
        assert_eq!(build_article_fallback_slides("标题", "来源", &[], Some(4)).len(), 2);

        let segs: Vec<subcast_core::model::Segment> = (0..10)
            .map(|i| subcast_core::model::Segment {
                start: (i * 30) as f64,
                end: (i * 30 + 25) as f64,
                text: format!("Segment {i}: detailed explanation of topic {i} for card slicing."),
                speaker: None,
                words: None,
            })
            .collect();
        assert_eq!(build_fallback_slides("节目", "频道", &segs, None, Some(4)).len(), 4);
        assert_eq!(build_fallback_slides("节目", "频道", &segs, None, Some(6)).len(), 6);
        assert_eq!(build_fallback_slides("节目", "频道", &segs, None, None).len(), 6);
    }

    #[test]
    fn rss_xhs_generate_isolates_cache_keys_by_target_count_and_inherits_setting() {
        let state = SipState::global().expect("state");
        let art_id = format!("test:card-count-cache:{}", chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0));
        let html = (1..=10)
            .map(|i| format!("<p>第 {i} 段分析：关于知识卡片数量隔离与缓存继承的测试正文。</p>"))
            .collect::<String>();
        let prev_count = {
            let mut db = state.rss_db.lock();
            db.upsert_articles(&[RssArticle {
                id: art_id.clone(),
                source_id: "test-src".into(),
                source_name: "Test Source".into(),
                origin: "rss".into(),
                title: "Card Count Test".into(),
                summary: "Summary".into(),
                link: format!("https://example.com/{art_id}"),
                published_ts: 1_700_000_300_000,
                content_html: Some(html),
                ..Default::default()
            }])
            .expect("upsert article");
            let mut s = db.get_sip_settings();
            let prev = s.card_target_count;
            s.card_target_count = Some(6);
            db.save_sip_settings(&s).expect("save settings");
            prev
        };

        let call = |body: Value| -> Value {
            let raw = crate::router::dispatch("/rss/xhs-generate", &body.to_string()).expect("dispatch");
            serde_json::from_str(&raw).expect("json")
        };

        // Omitted targetCount inherits SipSettings.card_target_count (6)
        let inherited = call(json!({ "id": art_id, "fast": true }));
        assert_eq!(inherited["targetCount"].as_u64(), Some(6));
        assert_eq!(inherited["slides"].as_array().map(|a| a.len()), Some(6));

        // Explicit targetCount=4 uses separate cache key (:n4)
        let four = call(json!({ "id": art_id, "fast": true, "targetCount": 4 }));
        assert_eq!(four["targetCount"].as_u64(), Some(4));
        assert_eq!(four["slides"].as_array().map(|a| a.len()), Some(4));

        // Explicit targetCount=null overrides global default to unlimited
        let auto = call(json!({ "id": art_id, "fast": true, "targetCount": Value::Null }));
        assert!(auto["targetCount"].is_null());

        // Subsequent cacheOnly check for 6 vs 4 hits their own cached decks
        let hit6 = call(json!({ "id": art_id, "cacheOnly": true, "targetCount": 6 }));
        assert_eq!(hit6["source"].as_str(), Some("本地缓存"));
        assert_eq!(hit6["slides"].as_array().map(|a| a.len()), Some(6));

        let hit4 = call(json!({ "id": art_id, "cacheOnly": true, "targetCount": 4 }));
        assert_eq!(hit4["source"].as_str(), Some("本地缓存"));
        assert_eq!(hit4["slides"].as_array().map(|a| a.len()), Some(4));

        // Restore global setting
        let db = state.rss_db.lock();
        let mut s = db.get_sip_settings();
        s.card_target_count = prev_count;
        let _ = db.save_sip_settings(&s);
    }
}
