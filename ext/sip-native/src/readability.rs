/**
 * [INPUT]: article_media 在正文精简前提取直链视频、封面与清晰图。depends on dom_smoothie, dom_query, htmd, flate2, reqwest, regex, chrono, parking_lot, serde_json, state::SipState, wk_cookies::fetch_page_via_wkwebview_with_script
 * [OUTPUT]: clean_converted_markdown 清理链接内 &#10; 实体与多余空行（不改动围栏代码块）。normalize_wechat_dom / normalize_zhihu_dom 幂等还原公众号语义结构与剥离知乎直答注入链。scoped_markdown 清理指定正文并保留代码。clean_html_fragment 复用水合懒加载与片段净化。is_wechat_verification_page 识别微信「环境异常」拦截并在抓取失败时回退 EveryInfra 云端提取。网页预览与剪藏共享视频地址。纯视频页保留标题和播放入口。exports ExtractedArticle, extract_from_html, fetch_and_extract_article, html_to_markdown, build_obsidian_clipper_markdown, google_doc_mobilebasic_url, is_google_doc_editor_shell, detect_x_short_link_post, and wayback_page_url
 * [POS]: Unified 3-layer web content extraction engine in ext/sip-native (Layer 0 site-specific extractors -> Layer 1 pure-Rust HTML5 dom_smoothie -> Layer 2 macOS offscreen WKWebView + embedded Defuddle -> polite Wayback fallback) with Pandoc/footnote/MathML protection, Google Docs /mobilebasic, and X short-post auto-expansion
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use crate::wk_cookies::fetch_page_via_wkwebview_with_script;
use anyhow::{anyhow, Result};
use chrono::{DateTime, Utc};
use dom_query::Document;
use dom_smoothie::{Config, Readability};
use flate2::read::GzDecoder;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use regex::Regex;
use reqwest::Url;
use std::io::Read;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const DEFUDDLE_JS_GZ: &[u8] = include_bytes!("../assets/sip-defuddle.js.gz");
static DEFUDDLE_JS: OnceLock<String> = OnceLock::new();

const DESKTOP_SAFARI_UA: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";
const WAYBACK_UA: &str = "Sip/1.0 (+https://sip.qiaomu.ai)";
const MATH_PLACEHOLDER: &str = "\u{E000}";
const SIP_ANCHOR_PREFIX: &str = "#sip-anchor:";
const X_SHORT_POST_MAX_WORDS: usize = 80;
const WAYBACK_MIN_INTERVAL: Duration = Duration::from_secs(12);
const WAYBACK_MAX_PER_MIN: u32 = 5;
const WECHAT_VERIFY_BASE_MSG: &str = "微信触发「环境异常」人机验证，无法直接抓取正文；请点「打开原文」在浏览器查看后用 Sip 扩展剪藏";

pub(crate) fn is_wechat_article_host(url: &str) -> bool {
    Url::parse(url.trim())
        .ok()
        .and_then(|u| u.host_str().map(|h| h.eq_ignore_ascii_case("mp.weixin.qq.com")))
        .unwrap_or(false)
}

/// Detects WeChat Official Account anti-bot verification / rate-limit interstitial pages.
pub fn is_wechat_verification_page(html: &str, url: &str) -> bool {
    if !is_wechat_article_host(url) {
        return false;
    }
    if html.contains("id=\"js_content\"") || html.contains("id='js_content'") {
        return false;
    }
    [
        "环境异常",
        "id=\"js_verify\"",
        "id='js_verify'",
        "wappoc_appmsgcaptcha",
        "secitptpage/verify",
        "访问过于频繁",
    ]
    .iter()
    .any(|marker| html.contains(marker))
}

fn is_wechat_verify_err(err: &anyhow::Error) -> bool {
    err.to_string().contains("环境异常")
}

#[derive(Default)]
struct WaybackState {
    last_request_at: Option<Instant>,
    window_minute: i64,
    window_count: u32,
    paused_until: Option<Instant>,
    paused_reason: Option<&'static str>,
}

static WAYBACK_GATE: Lazy<Mutex<WaybackState>> = Lazy::new(|| Mutex::new(WaybackState::default()));

#[derive(Clone, Debug)]
pub struct XShortLinkPost {
    pub quote_html: String,
    pub quote_markdown: String,
    pub shared_url: String,
    pub fallback_post_html: String,
    pub title: String,
    pub byline: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ExtractedArticle {
    pub url: String,
    pub title: String,
    pub byline: Option<String>,
    pub site_name: Option<String>,
    pub excerpt: Option<String>,
    pub published_time: Option<String>,
    pub lead_image: Option<String>,
    pub video_url: Option<String>,
    pub content_html: String,
    pub content_markdown: String,
    pub text_content: String,
    pub engine: String,
}

impl ExtractedArticle {
    // 纯视频页只补媒体，避免抹掉订阅自带的说明文字。
    pub(crate) fn fulltext_body(&self) -> Option<&str> {
        if self.content_html.trim().is_empty()
            || (self.video_url.is_some() && self.text_content.trim().chars().take(30).count() < 30)
        {
            return None;
        }
        Some(&self.content_html)
    }
}

fn defuddle_bundle_js() -> &'static str {
    DEFUDDLE_JS
        .get_or_init(|| {
            let mut dec = GzDecoder::new(DEFUDDLE_JS_GZ);
            let mut out = String::new();
            let _ = dec.read_to_string(&mut out);
            out
        })
        .as_str()
}

fn resolve_url(base: Option<&Url>, raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("data:")
        || trimmed.starts_with("mailto:")
        || trimmed.starts_with('#')
    {
        return trimmed.to_string();
    }
    if trimmed.starts_with("//") {
        let scheme = base.map(|u| u.scheme()).unwrap_or("https");
        return format!("{scheme}:{trimmed}");
    }
    if let Some(b) = base {
        if let Ok(joined) = b.join(trimmed) {
            return joined.to_string();
        }
    }
    trimmed.to_string()
}

fn is_placeholder_src(src: &str) -> bool {
    let s = src.trim().to_ascii_lowercase();
    s.is_empty()
        || s.starts_with("data:image/")
        || s.contains("placeholder")
        || s.contains("blank.gif")
        || s.contains("spacer.gif")
        || s.ends_with("/pixel.png")
}

fn hydrate_lazy_images(doc: &Document, base: Option<&Url>) {
    // 在正文提取器移除响应式候选前选图。
    crate::article_media::upgrade_images(doc, base);
    for img in doc.select("img").iter() {
        let current = img.attr("src").map(|v| v.to_string()).unwrap_or_default();
        if is_placeholder_src(&current) {
            let candidate = ["data-src", "data-original", "data-lazy-src", "data-actualsrc", "data-url"]
                .iter()
                .find_map(|attr| {
                    img.attr(attr)
                        .map(|v| v.trim().to_string())
                        .filter(|s| !is_placeholder_src(s))
                });
            if let Some(best) = candidate {
                img.set_attr("src", &resolve_url(base, &best));
            }
        } else {
            img.set_attr("src", &resolve_url(base, &current));
        }
        img.remove_attr("srcset");
        img.remove_attr("data-srcset");
        img.remove_attr("loading");
    }
}

/// Cleans a pre-extracted HTML fragment (e.g. from EveryInfra or browser extension),
/// hydrating lazy images, stripping scripts/styles, and returning `(cleaned_html, plain_text)`.
pub(crate) fn clean_html_fragment(raw_html: &str, base: Option<&Url>) -> (String, String) {
    let doc = Document::from(raw_html);
    hydrate_lazy_images(&doc, base);
    doc.select("script, style, noscript").remove();
    let body = doc.select("body");
    let inner = if body.exists() {
        body.inner_html().to_string()
    } else {
        doc.html().to_string()
    };
    let cleaned = postprocess_fragment_html(&inner, base);
    let plain_text = plain_text_from_html(&cleaned);
    (cleaned, plain_text)
}

/// Normalizes a parsed DOM in place: hydrates lazy images, resolves relative URLs,
/// protects Pandoc table headers, footnote anchors, and MathML formulas, removes chrome images & noise.
fn preprocess_document(doc: &Document, base: Option<&Url>) {
    static CHROME_IMG_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)\b(icon|logo|avatar|emoji|badge|toggle|share|social|sprite)\b").unwrap()
    });
    static MW_ALIGN_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"mwe-math-columnalign-([lrc])\b").unwrap());

    // 0a. Strip non-<figure> site chrome images (logos, avatars, theme toggles, share buttons)
    for node in doc.select("img, picture").iter() {
        if node.ancestors(None).is("figure") {
            continue;
        }
        let cls = node.attr("class").map(|v| v.to_string()).unwrap_or_default();
        let parent_cls = node
            .parent()
            .attr("class")
            .map(|v| v.to_string())
            .unwrap_or_default();
        let alt = node.attr("alt").map(|v| v.to_string()).unwrap_or_default();
        let combined = format!("{cls} {parent_cls} {alt}");
        if CHROME_IMG_RE.is_match(&combined) {
            node.remove();
        }
    }

    // 0b. Preserve legacy <a name="..."> footnote targets through extractors
    for a in doc.select("a[name]:not([href])").iter() {
        if let Some(name) = a.attr("name") {
            let trimmed = name.trim();
            if !trimmed.is_empty() {
                a.set_attr("href", &format!("{SIP_ANCHOR_PREFIX}{trimmed}"));
            }
        }
    }

    // 0c. Protect Pandoc / academic table header rows from extractors stripping `.header`
    for cell in doc
        .select("table thead.header, table tr.header, table th.header, table td.header")
        .iter()
    {
        cell.remove_class("header");
    }

    // 0d. Protect Wikipedia MathML column alignment and empty formula spacer elements
    for mtd in doc.select("mtd[class*=\"mwe-math-columnalign-\"]").iter() {
        if let Some(cls) = mtd.attr("class") {
            if let Some(cap) = MW_ALIGN_RE.captures(&cls) {
                let side = match cap.get(1).map(|m| m.as_str()) {
                    Some("l") => "left",
                    Some("r") => "right",
                    Some("c") => "center",
                    _ => "",
                };
                if !side.is_empty() {
                    mtd.set_attr("columnalign", side);
                }
            }
        }
    }
    for el in doc.select("math *").iter() {
        if el.ancestors(None).is("annotation, annotation-xml") {
            continue;
        }
        if el.children().is_empty() && el.text().trim().is_empty() {
            el.set_text(MATH_PLACEHOLDER);
        }
    }

    hydrate_lazy_images(doc, base);

    // 2. Resolve relative href on links
    for a in doc.select("a[href]").iter() {
        if let Some(href) = a.attr("href") {
            let raw = href.to_string();
            if raw.starts_with(SIP_ANCHOR_PREFIX) {
                continue;
            }
            let resolved = resolve_url(base, &raw);
            if !resolved.is_empty() {
                a.set_attr("href", &resolved);
            }
        }
    }

    // 3. Remove pure boilerplate/invisible chrome elements
    for sel in [
        "script",
        "style",
        "noscript",
        "template",
        "svg",
        "[aria-hidden=\"true\"]",
        "[hidden]",
        ".uni-breadcrumb",
        "[class*=\"breadcrumb\"]",
        "[class*=\"cookie-banner\"]",
        "[id*=\"cookie-banner\"]",
        "[class*=\"share-buttons\"]",
    ] {
        doc.select(sel).remove();
    }
}

fn escape_html_attr(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Cleans extracted fragment HTML: resolves URLs, restores footnote anchors, tidies layout tables
/// and duplicate captions, sanitizes MathML to presentation MathML, and wraps wide formulas.
fn postprocess_fragment_html(fragment: &str, base: Option<&Url>) -> String {
    let cleaned_placeholder = fragment.replace(MATH_PLACEHOLDER, "");
    let doc = Document::from(cleaned_placeholder.as_str());

    // Restore preserved <a href="#sip-anchor:foo"> back into <a id="foo">
    for a in doc.select("a[href^=\"#sip-anchor:\"]").iter() {
        if let Some(href) = a.attr("href") {
            if let Some(anchor_name) = href.strip_prefix(SIP_ANCHOR_PREFIX) {
                let clean = anchor_name.trim();
                if !clean.is_empty() {
                    a.set_attr("id", clean);
                    a.remove_attr("href");
                }
            }
        }
    }

    // Collapse single-row presentation layout tables into plain block divs
    for table in doc.select("table[role=\"presentation\"]").iter() {
        let rows = table.select("tr");
        if rows.length() == 1 {
            let mut blocks = String::new();
            for cell in table.select("td, th").iter() {
                let inner = cell.inner_html().to_string();
                if !inner.trim().is_empty() {
                    blocks.push_str(&format!("<div>{inner}</div>"));
                }
            }
            if !blocks.is_empty() {
                table.replace_with_html(blocks);
            }
        }
    }

    // Remove <p> immediately following <figure> if it repeats the <figcaption> text
    for fig in doc.select("figure").iter() {
        let cap_text = plain_text_from_html(&fig.select("figcaption").inner_html());
        if cap_text.is_empty() {
            continue;
        }
        if let Some(node) = fig.nodes().first() {
            let mut sib = node.next_sibling();
            while let Some(s) = sib {
                if s.is_element() {
                    let s_sel = dom_query::Selection::from(s);
                    if s_sel.is("p") {
                        let p_text = plain_text_from_html(&s_sel.inner_html());
                        if !p_text.is_empty() && p_text == cap_text {
                            s_sel.remove();
                        }
                    }
                    break;
                }
                sib = s.next_sibling();
            }
        }
    }

    // Remove <li> holding only a single tiny unlabelled icon <img>
    for li in doc.select("li").iter() {
        if !li.text().trim().is_empty() {
            continue;
        }
        let imgs = li.select("img");
        if imgs.length() == 1 {
            let alt = imgs.attr("alt").map(|v| v.trim().to_string()).unwrap_or_default();
            let w = imgs.attr("width").and_then(|v| v.trim().parse::<u32>().ok()).unwrap_or(0);
            let h = imgs.attr("height").and_then(|v| v.trim().parse::<u32>().ok()).unwrap_or(0);
            if alt.is_empty() && ((w > 0 && w <= 32) || (h > 0 && h <= 32)) {
                li.remove();
            }
        }
    }

    // Sanitize MathML to presentation MathML and wrap block / long inline formulas for scrolling
    doc.select("math annotation-xml, math mglyph, math maction, math script, math a").remove();
    for el in doc.select("math *").iter() {
        el.remove_attrs(&["id", "style", "class"]);
        let on_attrs: Vec<String> = el
            .attrs()
            .into_iter()
            .map(|a| a.name.local.to_string())
            .filter(|n| n.to_ascii_lowercase().starts_with("on"))
            .collect();
        for name in on_attrs {
            el.remove_attr(&name);
        }
    }
    for math in doc.select("math").iter() {
        if math.ancestors(None).is("span[data-formula]") {
            continue;
        }
        math.remove_attrs(&["id", "style", "class"]);
        let is_block = math
            .attr("display")
            .map(|v| v.trim().eq_ignore_ascii_case("block"))
            .unwrap_or(false);
        let text_len = math.text().trim().chars().count();
        if is_block || text_len > 40 {
            let outer = math.html().to_string();
            math.replace_with_html(format!("<span data-formula=\"true\">{outer}</span>"));
        }
    }

    for img in doc.select("img").iter() {
        if let Some(src) = img.attr("src") {
            let resolved = resolve_url(base, &src);
            if is_placeholder_src(&resolved) {
                img.remove();
            } else {
                img.set_attr("src", &resolved);
            }
        } else {
            img.remove();
        }
    }
    for a in doc.select("a[href]").iter() {
        if let Some(href) = a.attr("href") {
            let resolved = resolve_url(base, &href);
            a.set_attr("href", &resolved);
        }
    }
    doc.select("script, style, noscript, iframe, form, button").remove();
    let body = doc.select("body");
    if body.exists() {
        body.inner_html().to_string().trim().to_string()
    } else {
        doc.html().to_string().trim().to_string()
    }
}

/// Maps a Google Docs editor/share URL to its plain HTML `/mobilebasic` endpoint.
pub fn google_doc_mobilebasic_url(url: &str) -> Option<String> {
    static RE_GDOC: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"^https://docs\.google\.com/document/(?:u/\d+/)?d/([\w-]{25,})").unwrap()
    });
    let caps = RE_GDOC.captures(url.trim())?;
    let doc_id = caps.get(1)?.as_str();
    Some(format!("https://docs.google.com/document/d/{doc_id}/mobilebasic"))
}

/// Detects the Google Docs canvas editor shell (`kix-appview`) which holds no readable body text.
pub fn is_google_doc_editor_shell(html: &str) -> bool {
    html.contains("kix-appview")
}

/// Builds a Wayback Machine `id_` (unrewritten original) snapshot URL.
pub fn wayback_page_url(url: &str, ts: DateTime<Utc>) -> String {
    format!("https://web.archive.org/web/{}id_/{url}", ts.format("%Y%m%d%H%M%S"))
}

fn is_private_or_local_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return true;
    };
    match parsed.host_str().map(|h| h.to_ascii_lowercase()) {
        None => true,
        Some(h) if h == "localhost" || h.ends_with(".local") || h == "127.0.0.1" || h == "::1" => true,
        Some(h) => {
            if let Ok(ip) = h.parse::<std::net::Ipv4Addr>() {
                ip.is_private() || ip.is_loopback() || ip.is_link_local()
            } else {
                false
            }
        }
    }
}

fn try_reserve_wayback_slot() -> Result<Duration, &'static str> {
    let now = Instant::now();
    let minute = Utc::now().timestamp() / 60;
    let mut gate = WAYBACK_GATE.lock();
    if let Some(until) = gate.paused_until {
        if now < until {
            return Err(gate.paused_reason.unwrap_or("Wayback Machine 冷却中"));
        }
        gate.paused_until = None;
        gate.paused_reason = None;
    }
    if gate.window_minute != minute {
        gate.window_minute = minute;
        gate.window_count = 0;
    }
    if gate.window_count >= WAYBACK_MAX_PER_MIN {
        return Err("Wayback Machine 请求频率已达上限");
    }
    let wait = gate
        .last_request_at
        .map(|last| WAYBACK_MIN_INTERVAL.saturating_sub(now.saturating_duration_since(last)))
        .unwrap_or(Duration::ZERO);
    gate.window_count += 1;
    gate.last_request_at = Some(now + wait);
    Ok(wait)
}

fn record_wayback_pause(blocked: bool) {
    let mut gate = WAYBACK_GATE.lock();
    let dur = if blocked {
        Duration::from_secs(60 * 60)
    } else {
        Duration::from_secs(2 * 60)
    };
    gate.paused_until = Some(Instant::now() + dur);
    gate.paused_reason = Some(if blocked {
        "Wayback Machine 连接被拒绝，已暂停 1 小时"
    } else {
        "Wayback Machine 返回 429，已暂停 2 分钟"
    });
}

fn is_x_status_url(url: &str) -> bool {
    static RE_STATUS: Lazy<Regex> = Lazy::new(|| Regex::new(r"^/\w+/status(?:es)?/\d+").unwrap());
    let Ok(parsed) = Url::parse(url.trim()) else {
        return false;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    let on_x = host == "x.com"
        || host.ends_with(".x.com")
        || host == "twitter.com"
        || host.ends_with(".twitter.com");
    on_x && RE_STATUS.is_match(parsed.path())
}

fn is_internal_x_url(raw: &str) -> bool {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return true;
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    host == "x.com"
        || host.ends_with(".x.com")
        || host == "twitter.com"
        || host.ends_with(".twitter.com")
        || host == "t.co"
        || host.ends_with(".t.co")
        || host == "pic.x.com"
}

/// Detects a short X/Twitter post (<= 80 words outside links) that shares exactly one external link.
pub fn detect_x_short_link_post(raw_html: &str, url: &str) -> Option<XShortLinkPost> {
    if !is_x_status_url(url) {
        return None;
    }
    let doc = Document::from(raw_html);
    let mut target_text_node = None;
    let mut target_article = None;
    for art in doc.select("article").iter() {
        let has_permalink = art
            .select("a[aria-current=\"page\"][href*=\"/status/\"]")
            .exists();
        if has_permalink {
            let text_el = art.select("div[dir=\"auto\"][lang]");
            if text_el.exists() {
                target_text_node = Some(text_el);
                target_article = Some(art);
                break;
            }
        }
    }
    let text_sel = target_text_node?;
    let article_sel = target_article?;

    let mut external_links: Vec<String> = Vec::new();
    let mut link_words = 0usize;
    for a in text_sel.select("a[href]").iter() {
        let title_attr = a.attr("title").map(|v| v.trim().to_string()).unwrap_or_default();
        let href_attr = a.attr("href").map(|v| v.trim().to_string()).unwrap_or_default();
        let real = if title_attr.starts_with("http://") || title_attr.starts_with("https://") {
            title_attr
        } else {
            href_attr
        };
        link_words += a.text().split_whitespace().count();
        if real.starts_with("http://") || real.starts_with("https://") {
            if !is_internal_x_url(&real) && !external_links.contains(&real) {
                external_links.push(real);
            }
        }
    }
    if external_links.len() != 1 {
        return None;
    }
    let post_text = text_sel.text().to_string();
    let total_words = post_text.split_whitespace().count();
    if total_words.saturating_sub(link_words) > X_SHORT_POST_MAX_WORDS {
        return None;
    }

    let handle = article_sel
        .select("a[aria-current=\"page\"][href*=\"/status/\"]")
        .attr("href")
        .and_then(|h| h.split('/').nth(1).map(ToString::to_string))
        .or_else(|| {
            Url::parse(url)
                .ok()
                .and_then(|u| u.path().split('/').nth(1).map(ToString::to_string))
        })
        .unwrap_or_default();
    let byline = if handle.is_empty() {
        None
    } else {
        Some(format!("@{handle}"))
    };
    let clean_text = post_text.trim().to_string();
    let esc_text = escape_html_attr(&clean_text);
    let esc_url = escape_html_attr(url);
    let footer = if handle.is_empty() {
        format!("<a href=\"{esc_url}\">原推文 on X</a>")
    } else {
        format!("<a href=\"{esc_url}\">@{handle} on X</a>", handle = escape_html_attr(&handle))
    };
    let quote_html = format!("<blockquote><p>{esc_text}</p><footer>{footer}</footer></blockquote><hr/>");
    let quote_markdown = format!("> {clean_text}\n>\n> — [{label}]({url})\n\n---\n\n", label = byline.as_deref().unwrap_or("X"));

    let mut fallback_post_html = format!("<p>{esc_text}</p>");
    for img in article_sel.select("img[src]").iter() {
        if let Some(src) = img.attr("src") {
            let s = src.to_string();
            if s.starts_with("http") && !s.contains("profile_images") {
                fallback_post_html.push_str(&format!("<figure><img src=\"{}\" alt=\"\"/></figure>", escape_html_attr(&s)));
            }
        }
    }
    let title = byline
        .as_deref()
        .map(|h| format!("Post by {h}"))
        .unwrap_or_else(|| "X Post".to_string());

    Some(XShortLinkPost {
        quote_html,
        quote_markdown,
        shared_url: external_links.remove(0),
        fallback_post_html,
        title,
        byline,
    })
}

fn plain_text_from_html(html: &str) -> String {
    let doc = Document::from(html);
    doc.select("script, style, noscript").remove();
    let raw = doc.text().to_string();
    static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
    WS_RE.replace_all(raw.trim(), " ").into_owned()
}

fn meta_content(doc: &Document, selectors: &[&str]) -> Option<String> {
    for sel in selectors {
        let el = doc.select(sel);
        if let Some(val) = el.attr("content") {
            let t = val.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

fn parse_inline_style_prop<'a>(style: &'a str, target_prop: &str) -> Option<&'a str> {
    let target = target_prop.trim().to_ascii_lowercase();
    for decl in style.split(';') {
        if let Some((k, v)) = decl.split_once(':') {
            if k.trim().eq_ignore_ascii_case(&target) {
                let val = v.trim();
                if !val.is_empty() {
                    return Some(val);
                }
            }
        }
    }
    None
}

fn parse_css_px(val: &str) -> f32 {
    static PX_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)([\d.]+)\s*(px|pt|em|rem)?").unwrap());
    let Some(caps) = PX_RE.captures(val) else {
        return 0.0;
    };
    let n: f32 = caps.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(0.0);
    if n <= 0.0 {
        return 0.0;
    }
    match caps.get(2).map(|m| m.as_str().to_ascii_lowercase()).as_deref() {
        Some("pt") => n * (4.0 / 3.0),
        Some("em") | Some("rem") => n * 16.0,
        _ => n,
    }
}

fn parse_css_weight(val: &str) -> u32 {
    let low = val.trim().to_ascii_lowercase();
    if low == "bold" || low == "bolder" {
        return 700;
    }
    if low == "normal" || low == "lighter" {
        return 400;
    }
    low.parse::<u32>().unwrap_or(0)
}

fn has_visible_left_border_style(style: &str) -> bool {
    let border_left = parse_inline_style_prop(style, "border-left")
        .or_else(|| parse_inline_style_prop(style, "border-left-width"))
        .unwrap_or("");
    let low = border_left.trim().to_ascii_lowercase();
    if low.is_empty() || low == "none" || low == "0" || low.contains("transparent") {
        return false;
    }
    let bstyle = parse_inline_style_prop(style, "border-left-style")
        .unwrap_or("")
        .to_ascii_lowercase();
    if bstyle == "none" || bstyle == "hidden" {
        return false;
    }
    parse_css_px(border_left) >= 2.0
}

fn has_tinted_bg_style(style: &str) -> bool {
    let Some(bg) = parse_inline_style_prop(style, "background-color")
        .or_else(|| parse_inline_style_prop(style, "background"))
    else {
        return false;
    };
    let low = bg.trim().to_ascii_lowercase();
    if matches!(
        low.as_str(),
        "" | "transparent" | "none" | "inherit" | "initial" | "white" | "#fff" | "#ffffff" | "#fefefe"
    ) {
        return false;
    }
    static RGBA_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)").unwrap()
    });
    if let Some(c) = RGBA_RE.captures(&low) {
        let r: f32 = c.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(255.0);
        let g: f32 = c.get(2).and_then(|m| m.as_str().parse().ok()).unwrap_or(255.0);
        let b: f32 = c.get(3).and_then(|m| m.as_str().parse().ok()).unwrap_or(255.0);
        let a: f32 = c.get(4).and_then(|m| m.as_str().parse().ok()).unwrap_or(1.0);
        return a >= 0.08 && !(r >= 252.0 && g >= 252.0 && b >= 252.0);
    }
    if let Some(hex) = low.strip_prefix('#') {
        let full = if hex.len() == 3 {
            hex.chars().flat_map(|ch| [ch, ch]).collect::<String>()
        } else if hex.len() >= 6 {
            hex[..6].to_string()
        } else {
            return true;
        };
        let r = u8::from_str_radix(&full[0..2], 16).unwrap_or(255);
        let g = u8::from_str_radix(&full[2..4], 16).unwrap_or(255);
        let b = u8::from_str_radix(&full[4..6], 16).unwrap_or(255);
        return !(r >= 252 && g >= 252 && b >= 252);
    }
    true
}

fn is_wechat_boilerplate_text(text: &str) -> bool {
    let t = text.replace('\u{00a0}', " ").replace(['\u{200b}', '\u{feff}'], "");
    let t = t.trim();
    matches!(
        t,
        "预览时标签不可点" | "继续滑动看下一个" | "轻触阅读原文" | "阅读原文" | "赞赏" | "写留言" | "喜欢此内容的人还喜欢"
    ) || (t.contains("微信扫一扫") && t.contains("关注该公众号"))
}

fn normalize_wechat_dom(doc: &Document) {
    // 1. Convert WeChat code snippets without line-number gutters
    for snippet in doc
        .select(".code-snippet__fix, .code-snippet__js, .code-snippet")
        .iter()
    {
        if snippet
            .ancestors(None)
            .is(".code-snippet__fix, .code-snippet__js, .code-snippet")
        {
            continue;
        }
        snippet.select(".code-snippet__line-index").remove();
        let lang = snippet
            .select("pre[data-lang]")
            .attr("data-lang")
            .or_else(|| snippet.attr("data-lang"))
            .map(|v| v.trim().to_string())
            .unwrap_or_default();
        let code_nodes = snippet.select("code");
        let code_text = if code_nodes.length() > 1 {
            code_nodes
                .iter()
                .map(|c| c.text().to_string())
                .collect::<Vec<_>>()
                .join("\n")
        } else if code_nodes.length() == 1 {
            code_nodes.text().to_string()
        } else {
            snippet.text().to_string()
        };
        let cls = if lang.is_empty() {
            String::new()
        } else {
            format!(r#" class="language-{}""#, escape_attr_html(&lang))
        };
        let trimmed_code = code_text.trim_end_matches('\n');
        snippet.replace_with_html(format!("<pre><code{cls}>{}</code></pre>", escape_attr_html(trimmed_code)));
    }

    // 2. Strip WeChat UI boilerplate
    for el in doc.select("section, p, div, span").iter() {
        if el.is("body, html") || el.select("img, pre, code").exists() {
            continue;
        }
        let raw = el.text().to_string();
        if is_wechat_boilerplate_text(&raw) {
            el.remove();
        }
    }

    let total_chars = doc.select("body").text().replace('\u{00a0}', " ").trim().chars().count();

    // 3. Promote bounded left-border / tinted callout cards to <blockquote>
    for el in doc.select("section, div").iter() {
        if el.is("body, html") || el.attr("id").as_deref() == Some("js_content") {
            continue;
        }
        if el.ancestors(None).is("blockquote, pre, table, li")
            || el.select("pre, blockquote, h1, h2, h3, table").exists()
        {
            continue;
        }
        let txt = el.text().replace('\u{00a0}', " ").replace(['\u{200b}', '\u{feff}'], "");
        let txt = txt.trim();
        let len = txt.chars().count();
        if !(10..=800).contains(&len) || (total_chars > 0 && len * 2 >= total_chars) {
            continue;
        }
        let style = el.attr("style").map(|v| v.to_string()).unwrap_or_default();
        let has_pad = parse_inline_style_prop(&style, "padding-left")
            .or_else(|| parse_inline_style_prop(&style, "padding"))
            .is_some_and(|p| parse_css_px(p) >= 6.0);
        if has_visible_left_border_style(&style) || (has_tinted_bg_style(&style) && has_pad) {
            let inner = el.inner_html().to_string();
            el.replace_with_html(format!("<blockquote>{inner}</blockquote>"));
        }
    }

    // 4. Promote inline-styled WeChat section headings to <h2> / <h3>
    for el in doc.select("section, p, div").iter() {
        if el.is("body, html") || el.attr("id").as_deref() == Some("js_content") {
            continue;
        }
        if el.ancestors(None).is("blockquote, pre, table, li, h1, h2, h3, h4")
            || el.select("img, pre, blockquote, table, h1, h2, h3, section, p, div").exists()
        {
            continue;
        }
        let txt = el.text().replace('\u{00a0}', " ").replace(['\u{200b}', '\u{feff}'], "");
        let txt = txt.trim();
        let len = txt.chars().count();
        if !(2..=60).contains(&len) || (txt.ends_with('。') && len > 16) {
            continue;
        }
        let style = el.attr("style").map(|v| v.to_string()).unwrap_or_default();
        let mut fs = parse_inline_style_prop(&style, "font-size")
            .map(parse_css_px)
            .unwrap_or(0.0);
        let mut bold = parse_inline_style_prop(&style, "font-weight")
            .is_some_and(|w| parse_css_weight(w) >= 600);
        if !bold && el.select("strong, b").exists() {
            let b_len = el.select("strong, b").text().replace('\u{00a0}', " ").trim().chars().count();
            if b_len * 10 >= len * 7 {
                bold = true;
            }
        }
        if fs <= 0.0 {
            for child in el.select("span, strong, b").iter() {
                let c_style = child.attr("style").map(|v| v.to_string()).unwrap_or_default();
                let c_fs = parse_inline_style_prop(&c_style, "font-size")
                    .map(parse_css_px)
                    .unwrap_or(0.0);
                if c_fs > 0.0 && child.text().trim().chars().count() * 10 >= len * 7 {
                    fs = c_fs;
                    break;
                }
            }
        }
        let tag = if fs >= 19.0 {
            Some("h2")
        } else if fs >= 17.0 && bold {
            Some("h3")
        } else {
            None
        };
        if let Some(t) = tag {
            el.replace_with_html(format!("<{t}>{}</{t}>", escape_attr_html(txt)));
        }
    }

    // 5. Convert centered / small caption text right after an image-only block
    for el in doc.select("p, section, div").iter() {
        if el.is("body, html") || el.attr("id").as_deref() == Some("js_content") {
            continue;
        }
        if el.ancestors(None).is("pre, blockquote, table, h1, h2, h3, h4")
            || el.select("img, pre, blockquote, table, h1, h2, h3, p, section, div").exists()
        {
            continue;
        }
        let txt = el.text().replace('\u{00a0}', " ").replace(['\u{200b}', '\u{feff}'], "");
        let txt = txt.trim();
        let len = txt.chars().count();
        if !(2..=80).contains(&len) {
            continue;
        }
        let style = el.attr("style").map(|v| v.to_string()).unwrap_or_default();
        let centered = parse_inline_style_prop(&style, "text-align")
            .is_some_and(|v| v.eq_ignore_ascii_case("center"));
        let small = parse_inline_style_prop(&style, "font-size")
            .is_some_and(|v| {
                let px = parse_css_px(v);
                px > 0.0 && px <= 14.0
            });
        if !centered && !small {
            continue;
        }
        let prev_is_img_only = el.nodes().first().is_some_and(|node| {
            let mut cur = node.prev_sibling();
            while let Some(sib) = cur {
                if sib.is_element() {
                    let s = dom_query::Selection::from(sib);
                    if s.select("img").exists() && s.text().replace('\u{00a0}', " ").trim().is_empty() {
                        return true;
                    }
                    if !s.text().replace('\u{00a0}', " ").trim().is_empty() {
                        return false;
                    }
                }
                cur = sib.prev_sibling();
            }
            false
        });
        if prev_is_img_only {
            el.replace_with_html(format!("<p><em>{}</em></p>", escape_attr_html(txt)));
        }
    }
}

fn normalize_zhihu_dom(doc: &Document, base: Option<&Url>) {
    static VOTE_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"^\d[\d,.\s万]*人赞同了该(?:文章|回答)$").unwrap());
    static WS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());

    // 1. Strip Zhihu UI chrome
    doc.select(
        ".Voters, .ContentItem-actions, .Reward, .Post-topicsAndReviewer, .RichContent-actions, .BottomActions, .Catalog, td.gutter, .ln",
    )
    .remove();
    for el in doc.select("p, div, span").iter() {
        if el.is("body, html") || el.select("img, pre, a").exists() {
            continue;
        }
        let txt = el.text().to_string();
        let trimmed = txt.trim();
        if !trimmed.is_empty() && VOTE_RE.is_match(trimmed) {
            el.remove();
        }
    }

    // 2. Unwrap Zhihu Zhida auto-injected search links back to plain text
    for a in doc
        .select(r#"a[href*="zhida.zhihu.com/search"], a.RichContent-EntityWord"#)
        .iter()
    {
        a.select("svg, .SearchIcon").remove();
        let txt = WS_RE.replace_all(a.text().trim(), " ").into_owned();
        a.replace_with_html(escape_attr_html(&txt));
    }

    // 3. Preserve Zhihu LaTeX math formulas
    for math in doc
        .select("span.ztext-math[data-tex], img.ztext-math[data-formula]")
        .iter()
    {
        let tex = math
            .attr("data-tex")
            .or_else(|| math.attr("data-formula"))
            .map(|v| v.trim().to_string())
            .unwrap_or_default();
        if !tex.is_empty() {
            math.replace_with_html(format!("<code>{}</code>", escape_attr_html(&tex)));
        }
    }

    // 4. Hydrate Zhihu lazy images
    for img in doc.select("img").iter() {
        let best = ["data-original", "data-actualsrc", "data-src"]
            .into_iter()
            .find_map(|k| {
                img.attr(k)
                    .map(|v| v.trim().to_string())
                    .filter(|s| !is_placeholder_src(s))
            });
        if let Some(src) = best {
            img.set_attr("src", &resolve_url(base, &src));
        }
    }

    // 5. Flatten a.LinkCard so nested divs never emit &#10;
    for card in doc.select("a.LinkCard").iter() {
        let href = card
            .attr("href")
            .map(|v| resolve_url(base, &v))
            .unwrap_or_default();
        let title_txt = card.select(".LinkCard-title").text().to_string();
        let raw_label = if title_txt.trim().is_empty() {
            card.text().to_string()
        } else {
            title_txt
        };
        let label = WS_RE.replace_all(raw_label.trim(), " ").into_owned();
        let display = if label.is_empty() { href.clone() } else { label };
        if href.is_empty() {
            card.replace_with_html(escape_attr_html(&display));
        } else {
            card.replace_with_html(format!(
                r#"<a href="{}">{}</a>"#,
                escape_attr_html(&href),
                escape_attr_html(&display)
            ));
        }
    }
}

fn normalize_site_dom(doc: &Document, base: Option<&Url>) {
    let host = base
        .and_then(|u| u.host_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if host.contains("mp.weixin.qq.com") {
        normalize_wechat_dom(doc);
    } else if host == "zhuanlan.zhihu.com" || host == "www.zhihu.com" || host == "zhihu.com" {
        normalize_zhihu_dom(doc, base);
    }
}

/// Layer 0: Site-specific DOM extractors inspired by Defuddle's extractor registry.
fn try_site_specific_extractor(doc: &Document, url: &str, base: Option<&Url>) -> Option<ExtractedArticle> {
    let host = base
        .and_then(|u| u.host_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let (selector, title_sel, author_sel): (&str, Option<&str>, Option<&str>) =
        if host.contains("mp.weixin.qq.com") {
            ("#js_content", Some("#activity-name"), Some("#js_name"))
        } else if host == "zhuanlan.zhihu.com" || host == "www.zhihu.com" || host == "zhihu.com" {
            (
                ".Post-RichTextContainer, .Post-RichText, .AnswerItem .RichContent-inner",
                Some("h1.Post-Title, h1.QuestionHeader-title"),
                Some(".AuthorInfo-name"),
            )
        } else if host == "github.com" || host.ends_with(".github.com") {
            ("article.markdown-body, .comment-body.markdown-body", Some("h1, title"), None)
        } else if host.ends_with(".substack.com") || host == "substack.com" {
            (".available-content .body.markup, .body.markup", Some("h1.post-title"), None)
        } else if host == "arxiv.org" {
            ("article.ltx_document, blockquote.abstract", Some("h1.title"), Some(".authors"))
        } else {
            return None;
        };

    let node = doc.select(selector);
    if !node.exists() {
        return None;
    }
    let raw_inner = node.inner_html().to_string();
    let frag_doc = Document::from(raw_inner.as_str());
    normalize_site_dom(&frag_doc, base);
    let normalized_inner = frag_doc.select("body").inner_html().to_string();
    let content_html = postprocess_fragment_html(&normalized_inner, base);
    let text_content = plain_text_from_html(&content_html);
    if text_content.chars().count() < 80 {
        return None;
    }

    let title = title_sel
        .and_then(|s| {
            let t = doc.select(s).text().to_string();
            let clean = t.trim().to_string();
            if clean.is_empty() { None } else { Some(clean) }
        })
        .or_else(|| meta_content(doc, &["meta[property=\"og:title\"]", "meta[name=\"twitter:title\"]"]))
        .or_else(|| {
            let t = doc.select("title").text().to_string();
            let clean = t.trim().to_string();
            if clean.is_empty() { None } else { Some(clean) }
        })
        .unwrap_or_else(|| url.to_string());

    let byline = author_sel
        .and_then(|s| {
            let t = doc.select(s).text().to_string();
            let clean = t
                .trim()
                .trim_start_matches("[[")
                .trim_end_matches("]]")
                .trim()
                .to_string();
            if clean.is_empty() { None } else { Some(clean) }
        })
        .or_else(|| meta_content(doc, &["meta[name=\"author\"]", "meta[property=\"article:author\"]"]));

    let excerpt = meta_content(
        doc,
        &["meta[property=\"og:description\"]", "meta[name=\"description\"]"],
    );
    let lead_image = meta_content(
        doc,
        &["meta[property=\"og:image\"]", "meta[name=\"twitter:image\"]"],
    )
    .map(|u| resolve_url(base, &u));
    let site_name = meta_content(doc, &["meta[property=\"og:site_name\"]"]).or_else(|| {
        if host.contains("mp.weixin.qq.com") {
            Some("微信公众号".to_string())
        } else if host == "zhuanlan.zhihu.com" || host == "www.zhihu.com" || host == "zhihu.com" {
            Some("知乎".to_string())
        } else if !host.is_empty() {
            Some(host.clone())
        } else {
            None
        }
    });
    let published_time = meta_content(
        doc,
        &[
            "meta[property=\"article:published_time\"]",
            "meta[name=\"pubdate\"]",
            "meta[name=\"date\"]",
        ],
    )
    .or_else(|| {
        if host.contains("mp.weixin.qq.com") {
            let t = doc.select("#publish_time").text().to_string();
            let clean = t.trim().to_string();
            (!clean.is_empty()).then_some(clean)
        } else {
            None
        }
    });
    let content_markdown = html_to_markdown(&content_html);

    Some(ExtractedArticle {
        url: url.to_string(),
        title,
        byline,
        site_name,
        excerpt,
        published_time,
        lead_image,
        video_url: None,
        content_html,
        content_markdown,
        text_content,
        engine: "site-extractor".to_string(),
    })
}

// -- 浏览器已圈定正文。只做清理和格式转换，不再按字数筛选。 --
pub(crate) fn scoped_markdown(html: &str, url: &str) -> Result<String> {
    let base = Url::parse(url)?;
    let doc = Document::from(html);
    preprocess_document(&doc, Some(&base));
    normalize_site_dom(&doc, Some(&base));
    doc.select("object,embed,input,textarea,select,.sip-ext-root,.sip-ext-tr").remove();
    for (selector, attr) in [("a[href]", "href"), ("img[src]", "src")] {
        for node in doc.select(selector).iter() {
            if let Some(value) = node.attr(attr) {
                if attr == "href" && (value.starts_with('#') || value.starts_with("mailto:")) {
                    continue;
                }
                if crate::article_media::web_url(Some(&base), &value).is_none() {
                    node.remove_attr(attr);
                }
            }
        }
    }
    let fragment = postprocess_fragment_html(&doc.select("body").inner_html(), Some(&base));
    static SCOPED: Lazy<htmd::HtmlToMarkdown> = Lazy::new(|| markdown_converter(true));
    let md = clean_converted_markdown(&SCOPED.convert(&fragment)?);
    if md.trim().is_empty() {
        if let Some(video) = crate::article_media::document_video(&doc, Some(&base)) {
            return Ok(format!("<{}>", video.url));
        }
        return Err(anyhow!("正文清理后为空，请重新选择原文"));
    }
    Ok(md)
}

/// Cleans Markdown emitted by `htmd` outside fenced code blocks:
/// unescapes `&#10;` artifacts inside links, normalizes `\u{00a0}` / zero-width chars,
/// trims trailing spaces, and collapses 3+ blank lines. Fenced code blocks are untouched.
pub(crate) fn clean_converted_markdown(md: &str) -> String {
    static LINK_ENTITY_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(!?\[)((?:[^\]]|\n)*?)(\]\([^)]*\))").unwrap());
    static NL_ENTITY_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)(?:&#10;|&#x0?a;)").unwrap());
    static MULTI_SPACE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"[ \t]{2,}").unwrap());
    static MULTI_NL_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\n{3,}").unwrap());

    let mut out_lines: Vec<String> = Vec::new();
    let mut fence_marker: Option<(char, usize)> = None;
    let mut chunk = String::new();

    let flush_prose = |buf: &mut String, out: &mut Vec<String>| {
        if buf.is_empty() {
            return;
        }
        let replaced_links = LINK_ENTITY_RE.replace_all(buf, |caps: &regex::Captures| {
            let prefix = &caps[1];
            let label_raw = &caps[2];
            let suffix = &caps[3];
            let cleaned_label = NL_ENTITY_RE.replace_all(label_raw, " ");
            let cleaned_label = cleaned_label.replace(['\r', '\n', '\u{00a0}'], " ");
            let cleaned_label = MULTI_SPACE_RE.replace_all(cleaned_label.trim(), " ");
            format!("{prefix}{cleaned_label}{suffix}")
        });
        let cleaned = NL_ENTITY_RE
            .replace_all(&replaced_links, " ")
            .replace('\u{00a0}', " ")
            .replace(['\u{200b}', '\u{feff}'], "");
        let collapsed = MULTI_NL_RE.replace_all(&cleaned, "\n\n");
        for line in collapsed.split('\n') {
            out.push(line.trim_end_matches([' ', '\t']).to_string());
        }
        buf.clear();
    };

    for line in md.replace("\r\n", "\n").split('\n') {
        let trimmed_start = line.trim_start();
        let fence_hit = if trimmed_start.starts_with("```") {
            let count = trimmed_start.chars().take_while(|&c| c == '`').count();
            Some(('`', count))
        } else if trimmed_start.starts_with("~~~") {
            let count = trimmed_start.chars().take_while(|&c| c == '~').count();
            Some(('~', count))
        } else {
            None
        };

        if let Some((open_ch, open_len)) = fence_marker {
            out_lines.push(line.to_string());
            if let Some((ch, len)) = fence_hit {
                if ch == open_ch && len >= open_len && trimmed_start[len..].trim().is_empty() {
                    fence_marker = None;
                }
            }
            continue;
        }

        if let Some((ch, len)) = fence_hit {
            flush_prose(&mut chunk, &mut out_lines);
            fence_marker = Some((ch, len));
            out_lines.push(line.to_string());
        } else {
            if !chunk.is_empty() {
                chunk.push('\n');
            }
            chunk.push_str(line);
        }
    }
    flush_prose(&mut chunk, &mut out_lines);

    out_lines.join("\n").trim().to_string()
}

fn markdown_converter(bare_pre_as_code_block: bool) -> htmd::HtmlToMarkdown {
    htmd::HtmlToMarkdown::builder()
        .options(htmd::options::Options {
            bare_pre_as_code_block,
            ..Default::default()
        })
        .skip_tags(vec!["script", "style", "noscript", "svg", "iframe", "form", "button"])
        .build()
}

/// Converts cleaned article HTML into readable Markdown (Turndown-style via `htmd`).
pub fn html_to_markdown(html: &str) -> String {
    static CONVERTER: Lazy<htmd::HtmlToMarkdown> = Lazy::new(|| markdown_converter(false));
    let md = CONVERTER.convert(html).unwrap_or_else(|_| plain_text_from_html(html));
    clean_converted_markdown(&md)
}

fn escape_attr_html(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub(crate) fn detect_image_mime(
    content_type: Option<&str>,
    bytes: &[u8],
    _url: &str,
) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"BM") && bytes.len() >= 14 {
        return Some("image/bmp");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let brand = &bytes[8..12];
        if brand == b"avif" || brand == b"avis" {
            return Some("image/avif");
        }
        if brand == b"heic" || brand == b"heix" || brand == b"mif1" || brand == b"msf1" {
            return Some("image/heic");
        }
    }
    if let Some(ct) = content_type {
        let mime = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        if let Some(sub) = mime.strip_prefix("image/") {
            return match sub {
                "jpeg" | "jpg" => Some("image/jpeg"),
                "png" => Some("image/png"),
                "gif" => Some("image/gif"),
                "webp" => Some("image/webp"),
                "bmp" => Some("image/bmp"),
                "avif" => Some("image/avif"),
                "heic" | "heif" => Some("image/heic"),
                "svg+xml" => {
                    let head = std::str::from_utf8(&bytes[..bytes.len().min(256)])
                        .unwrap_or("")
                        .trim_start()
                        .to_ascii_lowercase();
                    if head.starts_with("<svg") || head.starts_with("<?xml") {
                        Some("image/svg+xml")
                    } else {
                        None
                    }
                }
                _ => Some("image/unknown"),
            };
        }
    }
    None
}

pub(crate) fn detect_non_html_binary(content_type: Option<&str>, bytes: &[u8]) -> Option<&'static str> {
    if let Some(ct) = content_type {
        let mime = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        if mime == "application/pdf" {
            return Some("application/pdf");
        }
        if mime == "application/octet-stream" {
            return Some("application/octet-stream");
        }
        if mime == "application/zip" {
            return Some("application/zip");
        }
        if mime == "application/gzip" || mime == "application/x-gzip" {
            return Some("application/gzip");
        }
        if mime == "application/x-tar" {
            return Some("application/x-tar");
        }
        if mime.starts_with("audio/") {
            return Some("audio");
        }
        if mime.starts_with("video/") {
            return Some("video");
        }
        if mime.starts_with("font/") {
            return Some("font");
        }
    }
    if bytes.starts_with(b"%PDF-") {
        return Some("application/pdf");
    }
    if bytes.starts_with(&[0x50, 0x4B, 0x03, 0x04]) {
        return Some("application/zip");
    }
    if bytes.starts_with(&[0x1F, 0x8B]) {
        return Some("application/gzip");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        return Some("video/media");
    }
    let sample = &bytes[..bytes.len().min(4096)];
    if !sample.is_empty() {
        let mut nul_count = 0usize;
        let mut ctrl_count = 0usize;
        for &b in sample {
            if b == 0x00 {
                nul_count += 1;
            }
            if b < 0x20 && !matches!(b, b'\t' | b'\n' | b'\r') {
                ctrl_count += 1;
            }
        }
        if nul_count >= 4 || ctrl_count * 100 / sample.len() > 8 {
            return Some("binary");
        }
    }
    None
}

pub(crate) fn text_looks_like_binary_garbage(s: &str) -> bool {
    let mut sample_len = 0usize;
    let mut fffd_count = 0usize;
    let mut ctrl_count = 0usize;
    for c in s.chars().take(1024) {
        sample_len += 1;
        if c == '\0' {
            return true;
        }
        if c == '\u{FFFD}' {
            fffd_count += 1;
        } else if (c as u32) < 0x20 && !matches!(c, '\t' | '\n' | '\r') {
            ctrl_count += 1;
        }
    }
    if sample_len == 0 {
        return false;
    }
    (fffd_count >= 4 && fffd_count * 100 / sample_len >= 8) || ctrl_count >= 8
}

pub(crate) fn build_direct_image_article(final_url: &str) -> ExtractedArticle {
    let parsed = Url::parse(final_url).ok();
    let alt = parsed
        .as_ref()
        .and_then(|u| u.path_segments()?.next_back())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Image")
        .to_string();
    let escaped_url = escape_attr_html(final_url);
    let escaped_alt = escape_attr_html(&alt);
    let content_html = format!(r#"<figure><img src="{escaped_url}" alt="{escaped_alt}" /></figure>"#);
    let content_markdown = format!("![{alt}]({final_url})");
    ExtractedArticle {
        url: final_url.to_string(),
        title: alt,
        byline: None,
        site_name: parsed.as_ref().and_then(|u| u.host_str()).map(ToString::to_string),
        excerpt: None,
        published_time: None,
        lead_image: Some(final_url.to_string()),
        video_url: None,
        content_html,
        content_markdown,
        text_content: String::new(),
        engine: "direct-image".to_string(),
    }
}

/// Pure-Rust HTML5 DOM extraction (Layer 0 site-specific -> Layer 1 dom_smoothie).
pub fn extract_from_html(raw_html: &str, url: &str) -> Result<ExtractedArticle> {
    if text_looks_like_binary_garbage(raw_html) {
        return Err(anyhow!("响应内容疑似二进制乱码，已跳过正文提取"));
    }
    if is_google_doc_editor_shell(raw_html) {
        return Err(anyhow!(
            "检测到 Google Docs 画布编辑壳，无法直接提取正文；请使用公开分享链接（/mobilebasic）或通过浏览器扩展剪藏"
        ));
    }
    if is_wechat_verification_page(raw_html, url) {
        return Err(anyhow!("{WECHAT_VERIFY_BASE_MSG}"));
    }
    let base = Url::parse(url).ok();
    let doc = Document::from(raw_html);
    preprocess_document(&doc, base.as_ref());
    let video = crate::article_media::document_video(&doc, base.as_ref());
    let (video_url, poster) = video.map(|v| (Some(v.url), v.poster)).unwrap_or_default();

    // Special path: Google Docs /mobilebasic plain HTML
    if url.contains("docs.google.com/document/") && raw_html.contains("doc-content") {
        let node = doc.select(".doc-content, #contents");
        if node.exists() {
            let content_html = postprocess_fragment_html(&node.inner_html(), base.as_ref());
            let text_content = plain_text_from_html(&content_html);
            if text_content.chars().count() >= 10 {
                let raw_title = doc.select("title").text().to_string();
                let title = raw_title
                    .trim()
                    .strip_suffix(" - Google Docs")
                    .unwrap_or(raw_title.trim())
                    .to_string();
                let content_markdown = html_to_markdown(&content_html);
                return Ok(ExtractedArticle {
                    url: url.to_string(),
                    title: if title.is_empty() { url.to_string() } else { title },
                    byline: None,
                    site_name: Some("Google Docs".to_string()),
                    excerpt: None,
                    published_time: None,
                    lead_image: poster,
                    video_url,
                    content_html,
                    content_markdown,
                    text_content,
                    engine: "google-doc".to_string(),
                });
            }
        }
    }

    // Layer 0: Site-specific extractor
    if let Some(mut extracted) = try_site_specific_extractor(&doc, url, base.as_ref()) {
        extracted.video_url = video_url;
        extracted.lead_image = poster.or(extracted.lead_image);
        return Ok(extracted);
    }

    // Layer 1: dom_smoothie (Mozilla Readability port on html5ever + dom_query)
    let normalized_html = doc.html().to_string();
    let cfg = Config {
        strict_visibility: true,
        ..Default::default()
    };
    let mut readability = Readability::new(normalized_html.as_str(), Some(url), Some(cfg))
        .map_err(|e| anyhow!("DOM 解析失败：{e}"))?;
    let article = match readability.parse() {
        Ok(article) => article,
        Err(_) if video_url.is_some() => {
            // 纯视频页没有足够的文字供正文评分。保留播放入口和页面标题。
            let title = ["article h1", "title", "h1"].into_iter()
                .map(|s| doc.select(s).text().trim().to_string())
                .find(|s| !s.is_empty())
                .unwrap_or_else(|| url.to_string());
            return Ok(ExtractedArticle {
                url: url.to_string(),
                content_html: String::new(),
                content_markdown: title.clone(),
                text_content: String::new(),
                title,
                byline: None,
                site_name: base.as_ref().and_then(|u| u.host_str()).map(str::to_string),
                excerpt: None,
                published_time: None,
                lead_image: poster,
                video_url,
                engine: "html-video-only".to_string(),
            });
        }
        Err(e) => return Err(anyhow!("未能提取正文：{e}")),
    };

    let content_html = postprocess_fragment_html(article.content.as_ref(), base.as_ref());
    let text_content = plain_text_from_html(&content_html);
    if video_url.is_none() && text_content.chars().count() < 30 {
        return Err(anyhow!("未能从原文页提取到有效正文"));
    }

    let content_markdown = html_to_markdown(&content_html);
    let title = if article.title.trim().is_empty() {
        url.to_string()
    } else {
        article.title.trim().to_string()
    };

    Ok(ExtractedArticle {
        url: article.url.unwrap_or_else(|| url.to_string()),
        title,
        byline: article.byline.filter(|s| !s.trim().is_empty()),
        site_name: article
            .site_name
            .filter(|s| !s.trim().is_empty())
            .or_else(|| base.as_ref().and_then(|u| u.host_str()).map(ToString::to_string)),
        excerpt: article.excerpt.filter(|s| !s.trim().is_empty()),
        published_time: article.published_time.filter(|s| !s.trim().is_empty()),
        lead_image: if video_url.is_some() {
            poster
        } else {
            article.image
                .filter(|s| !s.trim().is_empty())
                .map(|u| resolve_url(base.as_ref(), &u))
        },
        video_url,
        content_html,
        content_markdown,
        text_content,
        engine: "dom-smoothie".to_string(),
    })
}

fn looks_like_weak_or_js_shell(art: &ExtractedArticle) -> bool {
    let char_count = art.text_content.chars().count();
    if char_count < 140 {
        return true;
    }
    let lower = art.text_content.to_ascii_lowercase();
    let shell_signals = [
        "enable javascript",
        "javascript is disabled",
        "please enable cookies",
        "just a moment",
        "checking your browser",
        "access denied",
        "verify you are human",
    ];
    char_count < 600 && shell_signals.iter().any(|sig| lower.contains(sig))
}

/// 动态正文经 WKWebView 或 WebView2 加载，再调用内置 Defuddle。
async fn extract_via_wkwebview_defuddle(url: &str) -> Result<ExtractedArticle> {
    let target = url.to_string();
    let val = tokio::task::spawn_blocking(move || {
        let bundle = defuddle_bundle_js();
        if bundle.is_empty() {
            return None;
        }
        fetch_page_via_wkwebview_with_script(
            &target,
            bundle,
            "window.__sipDefuddleExtract ? window.__sipDefuddleExtract() : '{\"ready\":false}'",
            14_000,
        )
    })
    .await
    .map_err(|e| anyhow!("离屏渲染线程异常：{e}"))?
    .ok_or_else(|| anyhow!("未能加载动态正文"))?;

    if !val.get("ready").and_then(|v| v.as_bool()).unwrap_or(false) {
        let err = val
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("页面未就绪");
        return Err(anyhow!("Defuddle 提取未完成：{err}"));
    }

    let final_url = val
        .get("url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(url)
        .to_string();
    let base = Url::parse(&final_url).ok();
    let raw_html = val.get("contentHtml").and_then(|v| v.as_str()).unwrap_or("");
    if is_wechat_verification_page(raw_html, &final_url) {
        return Err(anyhow!("{WECHAT_VERIFY_BASE_MSG}"));
    }
    let content_html = postprocess_fragment_html(raw_html, base.as_ref());
    let text_content = plain_text_from_html(&content_html);
    let video = crate::article_media::html_video(raw_html, base.as_ref());
    if video.is_none() && text_content.chars().count() < 40 {
        return Err(anyhow!("Defuddle 未能提取到足够正文"));
    }

    let raw_md = val
        .get("contentMarkdown")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let content_markdown = if raw_md.len() >= 40 {
        raw_md.to_string()
    } else {
        html_to_markdown(&content_html)
    };

    let str_opt = |k: &str| -> Option<String> {
        val.get(k)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
    };

    Ok(ExtractedArticle {
        url: final_url.clone(),
        title: str_opt("title").unwrap_or(final_url),
        byline: str_opt("author"),
        site_name: str_opt("site")
            .or_else(|| base.as_ref().and_then(|u| u.host_str()).map(ToString::to_string)),
        excerpt: str_opt("description"),
        published_time: str_opt("published"),
        lead_image: video.as_ref().and_then(|v| v.poster.clone())
            .or_else(|| str_opt("image").map(|u| resolve_url(base.as_ref(), &u))),
        video_url: video.map(|v| v.url),
        content_html,
        content_markdown,
        text_content,
        engine: "wkwebview-defuddle".to_string(),
    })
}

async fn fetch_via_wayback(state: &SipState, url: &str) -> Result<ExtractedArticle> {
    if is_private_or_local_url(url) || google_doc_mobilebasic_url(url).is_some() {
        return Err(anyhow!("跳过 Wayback 回源"));
    }
    let wait = try_reserve_wayback_slot().map_err(|r| anyhow!("{r}"))?;
    if !wait.is_zero() && wait <= Duration::from_secs(15) {
        tokio::time::sleep(wait).await;
    } else if wait > Duration::from_secs(15) {
        return Err(anyhow!("Wayback Machine 队列繁忙，请稍后再试"));
    }
    let wb_url = wayback_page_url(url, Utc::now());
    let resp = match state
        .http()
        .get(&wb_url)
        .header("User-Agent", WAYBACK_UA)
        .header("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            if e.is_connect() {
                record_wayback_pause(true);
            }
            return Err(anyhow!("Wayback 请求失败：{e}"));
        }
    };
    if resp.status().as_u16() == 429 {
        record_wayback_pause(false);
        return Err(anyhow!("Wayback Machine 返回 429，已暂停"));
    }
    if !resp.status().is_success() {
        return Err(anyhow!("Wayback 快照不可用（HTTP {}）", resp.status().as_u16()));
    }
    let final_wb_url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = resp.bytes().await?;
    if bytes.len() > 6 * 1024 * 1024 {
        return Err(anyhow!("Wayback 页面过大"));
    }
    if detect_image_mime(content_type.as_deref(), &bytes, &final_wb_url).is_some() {
        return Ok(build_direct_image_article(&final_wb_url));
    }
    if let Some(kind) = detect_non_html_binary(content_type.as_deref(), &bytes) {
        return Err(anyhow!("目标链接为非网页文件（{kind}），无法提取正文"));
    }
    let html = String::from_utf8_lossy(&bytes).into_owned();
    let mut art = extract_from_html(&html, url)?;
    art.engine = format!("wayback-{}", art.engine);
    Ok(art)
}

fn escape_yt_html(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn format_yt_timestamp(secs: f64) -> String {
    let total = secs.max(0.0).floor() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

fn is_cjk_char(c: char) -> bool {
    matches!(
        c,
        '\u{3040}'..='\u{30ff}'
            | '\u{3400}'..='\u{4dbf}'
            | '\u{4e00}'..='\u{9fff}'
            | '\u{ac00}'..='\u{d7af}'
            | '\u{f900}'..='\u{faff}'
    )
}

fn ends_with_sentence_punct(s: &str) -> bool {
    matches!(
        s.trim_end().chars().last(),
        Some('.' | '!' | '?' | '。' | '！' | '？' | '…')
    )
}

fn group_youtube_segments(segments: &[subcast_core::model::Segment]) -> Vec<(f64, String)> {
    let mut paragraphs: Vec<(f64, String)> = Vec::new();
    let mut buf = String::new();
    let mut para_start = 0.0f64;
    let mut last_end = 0.0f64;
    let mut prev_cue = String::new();

    for seg in segments {
        let normalized = seg.text.split_whitespace().collect::<Vec<_>>().join(" ");
        if normalized.is_empty() || normalized == prev_cue {
            continue;
        }
        prev_cue = normalized.clone();

        if !buf.is_empty() && (seg.start - last_end) > 4.0 && buf.chars().count() >= 60 {
            paragraphs.push((para_start, std::mem::take(&mut buf)));
        }

        if buf.is_empty() {
            para_start = seg.start.max(0.0);
            buf.push_str(&normalized);
        } else {
            let last_c = buf.chars().last();
            let first_c = normalized.chars().next();
            let needs_space = match (last_c, first_c) {
                (Some(a), Some(b)) => !(is_cjk_char(a) || is_cjk_char(b)),
                _ => true,
            };
            if needs_space {
                buf.push(' ');
            }
            buf.push_str(&normalized);
        }
        last_end = seg.end.max(seg.start);

        let len = buf.chars().count();
        if (len >= 260 && ends_with_sentence_punct(&buf))
            || len >= 520
            || ((last_end - para_start) >= 90.0 && len >= 180)
        {
            paragraphs.push((para_start, std::mem::take(&mut buf)));
        }
    }

    if !buf.is_empty() {
        paragraphs.push((para_start, buf));
    }
    paragraphs
}

fn build_youtube_article_html(
    video_id: &str,
    info: &subcast_core::youtube::VideoInfo,
    track: Option<&subcast_core::youtube::Track>,
    segments: &[subcast_core::model::Segment],
) -> (String, String) {
    let thumb = format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg");
    let title_esc = escape_yt_html(if info.title.trim().is_empty() {
        "YouTube 视频"
    } else {
        info.title.trim()
    });
    let mut parts = Vec::new();
    parts.push(format!(
        "<figure><img src=\"{thumb}\" alt=\"{title_esc}\" /></figure>"
    ));

    let mut meta_items = Vec::new();
    if !segments.is_empty() {
        meta_items.push("<strong>YouTube 视频字幕</strong>".to_string());
    } else {
        meta_items.push("<strong>YouTube 视频简介</strong>".to_string());
    }
    if !info.author.trim().is_empty() {
        meta_items.push(escape_yt_html(info.author.trim()));
    }
    if let Some(dur) = info.duration.filter(|d| *d > 0.0) {
        meta_items.push(format_yt_timestamp(dur));
    }
    if !segments.is_empty() {
        if let Some(t) = track {
            let kind = if t.auto { "自动字幕" } else { "人工字幕" };
            meta_items.push(format!("字幕：{}（{kind}）", escape_yt_html(&t.language)));
        }
    }
    parts.push(format!("<p>{}</p>", meta_items.join(" · ")));

    if !segments.is_empty() {
        parts.push("<h3>视频字幕全文</h3>".to_string());
        for (start, text) in group_youtube_segments(segments) {
            let ts = format_yt_timestamp(start);
            parts.push(format!(
                "<p><strong>[{ts}]</strong> {}</p>",
                escape_yt_html(&text)
            ));
        }
        (parts.join("\n"), "youtube-captions".to_string())
    } else {
        parts.push(
            "<p>该 YouTube 视频暂无公开字幕，以下为视频简介（可点击「在视频页观看」使用本机语音转写）。</p>"
                .to_string(),
        );
        parts.push("<h3>视频简介</h3>".to_string());
        let clipped: String = info.description.trim().chars().take(4000).collect();
        for para in clipped.split('\n') {
            let line = para.trim();
            if !line.is_empty() {
                parts.push(format!("<p>{}</p>", escape_yt_html(line)));
            }
        }
        (parts.join("\n"), "youtube-metadata".to_string())
    }
}

async fn extract_youtube_video_article(url: &str, video_id: &str) -> Result<ExtractedArticle> {
    let info = subcast_core::youtube::video_info(video_id).await?;
    let primary = subcast_core::youtube::choose(
        &info.tracks,
        info.original_language.as_deref(),
        subcast_core::youtube::script_hint(&info.title),
        "zh-CN",
    );

    let mut chosen_track: Option<subcast_core::youtube::Track> = None;
    let mut segments: Vec<subcast_core::model::Segment> = Vec::new();
    let mut tried_urls: Vec<String> = Vec::new();

    if let Some(t) = primary {
        tried_urls.push(t.base_url.clone());
        if let Ok(segs) = subcast_core::youtube::fetch_track(t).await {
            if !segs.is_empty() {
                chosen_track = Some(t.clone());
                segments = segs;
            }
        }
    }

    if segments.is_empty() {
        let mut fallback_attempts = 0usize;
        for t in &info.tracks {
            if tried_urls.contains(&t.base_url) {
                continue;
            }
            if fallback_attempts >= 2 {
                break;
            }
            fallback_attempts += 1;
            tried_urls.push(t.base_url.clone());
            if let Ok(segs) = subcast_core::youtube::fetch_track(t).await {
                if !segs.is_empty() {
                    chosen_track = Some(t.clone());
                    segments = segs;
                    break;
                }
            }
        }
    }

    if segments.is_empty() && info.description.trim().is_empty() {
        return Err(anyhow!(
            "该 YouTube 视频暂无公开字幕，可点击「在视频页观看」使用本机语音转写"
        ));
    }

    let (content_html, engine) =
        build_youtube_article_html(video_id, &info, chosen_track.as_ref(), &segments);
    let content_markdown = html_to_markdown(&content_html);
    let text_content = plain_text_from_html(&content_html);
    let title = if info.title.trim().is_empty() {
        "YouTube 视频".to_string()
    } else {
        info.title.trim().to_string()
    };
    let byline = (!info.author.trim().is_empty()).then(|| info.author.trim().to_string());
    let excerpt = Some(text_content.chars().take(240).collect());

    Ok(ExtractedArticle {
        url: url.to_string(),
        title,
        byline,
        site_name: Some("YouTube".to_string()),
        excerpt,
        published_time: None,
        lead_image: Some(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg")),
        video_url: None,
        content_html,
        content_markdown,
        text_content,
        engine,
    })
}

/// Full 3-layer extraction pipeline:
/// Google Docs `/mobilebasic` | YouTube captions | HTTP fetch -> X short-link expansion -> Layer 0/1 -> Layer 2 (WebView + Defuddle) -> polite Wayback fallback.
pub async fn fetch_and_extract_article(
    state: &SipState,
    url: &str,
    allow_wkwebview_fallback: bool,
) -> Result<ExtractedArticle> {
    Box::pin(fetch_and_extract_article_inner(state, url, allow_wkwebview_fallback, 0)).await
}

async fn fetch_and_extract_article_inner(
    state: &SipState,
    url: &str,
    allow_wkwebview_fallback: bool,
    depth: u8,
) -> Result<ExtractedArticle> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(anyhow!("无效的文章链接"));
    }

    // Dedicated Google Docs `/mobilebasic` path (never fall back to Wayback)
    if let Some(mb_url) = google_doc_mobilebasic_url(trimmed) {
        let resp = state
            .http()
            .get(&mb_url)
            .header("User-Agent", DESKTOP_SAFARI_UA)
            .send()
            .await?;
        if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
            return Err(anyhow!(
                "该 Google Doc 未公开分享，请设为「知道链接的任何人可查看」或通过浏览器扩展直接剪藏当前页面"
            ));
        }
        let resp = resp.error_for_status()?;
        let html = resp.text().await?;
        if !html.contains("doc-content") {
            return Err(anyhow!(
                "该 Google Doc 未公开分享，请设为「知道链接的任何人可查看」或通过浏览器扩展直接剪藏当前页面"
            ));
        }
        let mut art = extract_from_html(&html, &mb_url)?;
        art.url = trimmed.to_string();
        return Ok(art);
    }

    // Dedicated YouTube caption extraction path (never fall back to WebView / Wayback)
    if let Some(video_id) = subcast_core::feeds::youtube_video_id(trimmed) {
        return extract_youtube_video_article(trimmed, &video_id).await;
    }

    let http_attempt: Result<ExtractedArticle> = async {
        let resp = state
            .http()
            .get(trimmed)
            .header("User-Agent", DESKTOP_SAFARI_UA)
            .header(
                "Accept",
                "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            )
            .header("Accept-Language", "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7")
            .send()
            .await?
            .error_for_status()?;
        let final_url = resp.url().to_string();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let bytes = resp.bytes().await?;
        if bytes.len() > 6 * 1024 * 1024 {
            return Err(anyhow!("页面内容过大"));
        }
        if detect_image_mime(content_type.as_deref(), &bytes, &final_url).is_some() {
            return Ok(build_direct_image_article(&final_url));
        }
        if let Some(kind) = detect_non_html_binary(content_type.as_deref(), &bytes) {
            return Err(anyhow!("BINARY_PAYLOAD:目标链接为非网页文件（{kind}），无法提取正文"));
        }
        let html = String::from_utf8_lossy(&bytes).into_owned();

        // Short X post sharing a single external article: expand & quote original post on top
        if depth == 0 {
            if let Some(x_post) = detect_x_short_link_post(&html, &final_url) {
                if let Ok(mut linked) = Box::pin(fetch_and_extract_article_inner(
                    state,
                    &x_post.shared_url,
                    allow_wkwebview_fallback,
                    1,
                ))
                .await
                {
                    linked.content_html = format!("{}{}", x_post.quote_html, linked.content_html);
                    linked.content_markdown = format!("{}{}", x_post.quote_markdown, linked.content_markdown);
                    linked.engine = format!("x-expanded-{}", linked.engine);
                    return Ok(linked);
                }
                let text_content = plain_text_from_html(&x_post.fallback_post_html);
                return Ok(ExtractedArticle {
                    url: final_url,
                    title: x_post.title,
                    byline: x_post.byline,
                    site_name: Some("X".to_string()),
                    excerpt: Some(text_content.chars().take(200).collect()),
                    published_time: None,
                    lead_image: None,
                    video_url: None,
                    content_markdown: html_to_markdown(&x_post.fallback_post_html),
                    content_html: x_post.fallback_post_html,
                    text_content,
                    engine: "x-post".to_string(),
                });
            }
        }

        extract_from_html(&html, &final_url)
    }
    .await;

    match http_attempt {
        Ok(art) if art.engine == "direct-image" || art.video_url.is_some() => Ok(art),
        Ok(art) if !allow_wkwebview_fallback || !looks_like_weak_or_js_shell(&art) => Ok(art),
        Ok(weak_art) => {
            // Try Layer 2 WebView + Defuddle and keep whichever extracted more meaningful text
            let mut best = weak_art;
            if let Ok(wk_art) = extract_via_wkwebview_defuddle(trimmed).await {
                if wk_art.text_content.chars().count() > best.text_content.chars().count() {
                    best = wk_art;
                }
            }
            if is_wechat_article_host(trimmed)
                && looks_like_weak_or_js_shell(&best)
                && crate::everyinfra::is_configured(state)
            {
                if let Ok(ei_art) =
                    crate::everyinfra::fetch_wechat_article_extracted(state, trimmed).await
                {
                    if ei_art.text_content.chars().count() > best.text_content.chars().count() {
                        return Ok(ei_art);
                    }
                }
            }
            Ok(best)
        }
        Err(http_err) => {
            let msg = http_err.to_string();
            if let Some(clean_msg) = msg.strip_prefix("BINARY_PAYLOAD:") {
                return Err(anyhow!("{clean_msg}"));
            }
            if allow_wkwebview_fallback {
                if let Ok(wk_art) = extract_via_wkwebview_defuddle(trimmed).await {
                    return Ok(wk_art);
                }
            }
            if is_wechat_article_host(trimmed) {
                if crate::everyinfra::is_configured(state) {
                    match crate::everyinfra::fetch_wechat_article_extracted(state, trimmed).await {
                        Ok(ei_art) => return Ok(ei_art),
                        Err(ei_err) if is_wechat_verify_err(&http_err) => {
                            return Err(anyhow!(
                                "微信触发「环境异常」人机验证，云端备用提取也未成功（{ei_err}）；请点「打开原文」在浏览器查看后用 Sip 扩展剪藏"
                            ));
                        }
                        Err(_) => {}
                    }
                } else if is_wechat_verify_err(&http_err) {
                    return Err(anyhow!(
                        "{WECHAT_VERIFY_BASE_MSG}（或在「设置 › 社交平台 › EveryInfra」配置云端备用提取）"
                    ));
                }
                if is_wechat_verify_err(&http_err) {
                    return Err(http_err);
                }
            }
            if depth == 0 {
                if let Ok(wb_art) = fetch_via_wayback(state, trimmed).await {
                    return Ok(wb_art);
                }
            }
            Err(http_err)
        }
    }
}

fn yaml_escape(s: &str) -> String {
    let clean = s.replace(['\r', '\n'], " ").trim().to_string();
    format!("\"{}\"", clean.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Builds an Obsidian Web Clipper-compatible Markdown document with YAML frontmatter.
pub fn build_obsidian_clipper_markdown(
    article: &ExtractedArticle,
    body_md: &str,
    extra_tags: &[&str],
) -> String {
    let video = article.video_url.as_deref();
    let cover = video.and(article.lead_image.as_deref());
    build_obsidian_clipper_markdown_with_media(article, body_md, extra_tags, cover, video)
}

/// Builds an Obsidian Web Clipper-compatible Markdown document with optional `cover` and `video` frontmatter.
pub fn build_obsidian_clipper_markdown_with_media(
    article: &ExtractedArticle,
    body_md: &str,
    extra_tags: &[&str],
    cover: Option<&str>,
    video: Option<&str>,
) -> String {
    let created = chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let mut fm = String::from("---\n");
    fm.push_str(&format!("title: {}\n", yaml_escape(&article.title)));
    fm.push_str(&format!("source: {}\n", yaml_escape(&article.url)));
    if let Some(ref author) = article.byline {
        fm.push_str(&format!("author:\n  - {}\n", yaml_escape(author)));
    }
    if let Some(ref published) = article.published_time {
        fm.push_str(&format!("published: {}\n", yaml_escape(published)));
    }
    fm.push_str(&format!("created: {created}\n"));
    if let Some(ref desc) = article.excerpt {
        let short: String = desc.chars().take(240).collect();
        fm.push_str(&format!("description: {}\n", yaml_escape(&short)));
    }
    if let Some(ref site) = article.site_name {
        fm.push_str(&format!("site: {}\n", yaml_escape(site)));
    }
    if let Some(c) = cover.map(str::trim).filter(|s| !s.is_empty()) {
        fm.push_str(&format!("cover: {}\n", yaml_escape(c)));
    }
    if let Some(v) = video.map(str::trim).filter(|s| !s.is_empty()) {
        fm.push_str(&format!("video: {}\n", yaml_escape(v)));
    }
    fm.push_str("tags:\n");
    if extra_tags.is_empty() {
        fm.push_str("  - clippings\n");
    } else {
        for tag in extra_tags {
            let t = tag.trim().trim_start_matches('#');
            if !t.is_empty() {
                fm.push_str(&format!("  - {t}\n"));
            }
        }
    }
    fm.push_str("---\n\n");
    format!("{fm}{}\n", body_md.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blog_google_hero_json_attributes_never_leak_into_body() {
        let sample = r#"<!doctype html>
        <html>
          <head>
            <title>Gemini Decision 2: A frontier decision model</title>
            <meta property="og:description" content="Introducing Gemini Decision 2" />
          </head>
          <body>
            <header class="uni-header">
              <nav><a href="/home">Home</a><svg><path d="M0 0"/></svg></nav>
            </header>
            <main>
              <div class="uni-hero"
                   data-hero-type="standard"
                   data-gradient-overlay="none"
                   data-content-position="middle-center"
                   data-abstract-text-size="large"
                   data-enable-abstract-animation="true"
                   data-analytics-module='{
                     "module_name": "Hero Menu",
                     "section_header": "Gemini Decision 2: A frontier decision model"
                   }'>
                <a class="uni-breadcrumb__button font-body-s"
                   data-ga4-analytics-landing-lead='{
                     "event": "landing_page_lead",
                     "link_text": "Innovation \u0026 AI"
                   }' href="/innovation">Innovation &amp; AI</a>
                <h1>Gemini Decision 2: A frontier decision model</h1>
              </div>
              <article class="uni-article-body">
                <p>Today we are introducing Gemini Decision 2, our most capable model for complex multi-step reasoning and real-world decision making across engineering, science, and everyday workflows.</p>
                <p>Unlike earlier systems that only optimize single-turn accuracy, Gemini Decision 2 evaluates tradeoffs, verifies constraints, and adapts dynamically when new evidence arrives.</p>
                <img data-src="/images/hero-chart.png" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" alt="Benchmark Chart" />
                <p>Developers can try the model starting today through the API and Google AI Studio with full support for structured outputs and long-horizon tool use.</p>
              </article>
            </main>
          </body>
        </html>"#;

        let extracted = extract_from_html(sample, "https://blog.google/technology/ai/gemini-decision-2/").unwrap();
        assert!(!extracted.text_content.contains("data-hero-type"), "leaked attribute in text: {}", extracted.text_content);
        assert!(!extracted.text_content.contains("data-analytics-module"));
        assert!(!extracted.text_content.contains("uni-breadcrumb__button"));
        assert!(extracted.text_content.contains("most capable model for complex multi-step reasoning"));
        assert!(extracted.content_html.contains("https://blog.google/images/hero-chart.png"));
        assert!(extracted.content_markdown.contains("https://blog.google/images/hero-chart.png"));
    }

    #[test]
    fn wechat_site_extractor_hydrates_data_src_images() {
        let sample = r#"<!doctype html>
        <html>
          <head><title>Ignored</title></head>
          <body>
            <h1 id="activity-name">深度实测：本地优先阅读器</h1>
            <a id="js_name">向阳乔木</a>
            <div id="js_content">
              <p>这是一篇来自微信公众号的完整长文，测试站点特化提取器是否能够精准抓出正文并还原所有懒加载图片。</p>
              <p>第二段继续展开技术细节，确保字数超过阈值并且完整保留图片和排版结构。</p>
              <img data-src="https://mmbiz.qpic.cn/mmbiz_png/example/640?wx_fmt=png" alt="配图" />
            </div>
          </body>
        </html>"#;

        let extracted = extract_from_html(sample, "https://mp.weixin.qq.com/s/abcdef12345").unwrap();
        assert_eq!(extracted.engine, "site-extractor");
        assert_eq!(extracted.title, "深度实测：本地优先阅读器");
        assert_eq!(extracted.byline.as_deref(), Some("向阳乔木"));
        assert!(extracted.content_html.contains("https://mmbiz.qpic.cn/mmbiz_png/example/640?wx_fmt=png"));
    }

    #[test]
    fn preprocess_protects_pandoc_headers_anchors_and_mathml() {
        let html = r#"<!doctype html>
        <html><body>
          <article>
            <p>Academic table test with enough body text to pass readability thresholds comfortably for extraction.</p>
            <a name="fn1"></a>
            <table><thead><tr class="header"><th>Metric</th><th>Score</th></tr></thead><tbody><tr><td>F1</td><td>0.92</td></tr></tbody></table>
            <math display="block" id="eq1" style="color:red"><mtd class="mwe-math-columnalign-l"></mtd><mi>x</mi><mo>=</mo><mn>1</mn><annotation-xml><svg></svg></annotation-xml></math>
            <figure><img src="https://example.com/fig.png" alt="Figure 1" /><figcaption>Caption text</figcaption></figure>
            <p>Caption text</p>
            <img class="site-logo" src="https://example.com/logo.png" alt="Logo" />
          </article>
        </body></html>"#;
        let doc = Document::from(html);
        let base = Url::parse("https://gwern.net/paper").ok();
        preprocess_document(&doc, base.as_ref());
        assert!(!doc.select("tr.header").exists(), "pandoc tr.header class must be removed");
        assert!(doc.select("a[href=\"#sip-anchor:fn1\"]").exists(), "a[name] must be protected");
        assert!(doc.select("mtd[columnalign=\"left\"]").exists(), "wikipedia math alignment must persist");
        assert!(!doc.select("img.site-logo").exists(), "chrome logo outside figure must be stripped");

        let post = postprocess_fragment_html(&doc.select("article").inner_html(), base.as_ref());
        assert!(!post.contains(MATH_PLACEHOLDER), "placeholder must be stripped");
        assert!(post.contains("id=\"fn1\""), "footnote anchor id must be restored");
        assert!(post.contains("data-formula=\"true\""), "block math must be wrapped in scrollable span");
        assert!(!post.contains("annotation-xml"), "annotation-xml must be sanitized out");
        assert!(!post.contains("style=\"color:red\""), "math inline style must be stripped");
        assert_eq!(post.matches("Caption text").count(), 1, "duplicate caption paragraph must be dropped");
    }

    #[test]
    fn google_doc_helpers_and_editor_shell_detection() {
        let mb = google_doc_mobilebasic_url("https://docs.google.com/document/u/0/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/edit");
        assert_eq!(mb.as_deref(), Some("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/mobilebasic"));
        assert!(google_doc_mobilebasic_url("https://example.com/doc").is_none());
        assert!(is_google_doc_editor_shell("<div class='kix-appview'></div>"));
        let err = extract_from_html("<div class='kix-appview'>canvas</div>", "https://docs.google.com/document/d/12345/edit");
        assert!(err.is_err());

        let ok = extract_from_html(
            "<html><head><title>Design Notes - Google Docs</title></head><body><div class='doc-content'><p>Readable Google Doc body content extracted cleanly from mobilebasic.</p></div></body></html>",
            "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/mobilebasic",
        ).unwrap();
        assert_eq!(ok.engine, "google-doc");
        assert_eq!(ok.title, "Design Notes");
    }

    #[test]
    fn detects_short_x_post_with_single_external_link() {
        let html = r#"<html><body>
          <article>
            <a aria-current="page" href="/vista8/status/1234567890">time</a>
            <div dir="auto" lang="en">Great deep dive on local-first software <a href="https://t.co/xyz" title="https://inkandswitch.com/local-first/">inkandswitch.com</a></div>
          </article>
        </body></html>"#;
        let post = detect_x_short_link_post(html, "https://x.com/vista8/status/1234567890").unwrap();
        assert_eq!(post.shared_url, "https://inkandswitch.com/local-first/");
        assert!(post.quote_html.contains("<blockquote>"));
        assert_eq!(post.byline.as_deref(), Some("@vista8"));
    }

    #[test]
    fn wayback_url_and_private_host_guard() {
        let dt = chrono::DateTime::parse_from_rfc3339("2026-12-01T08:09:10Z")
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(
            wayback_page_url("https://example.com/post", dt),
            "https://web.archive.org/web/20261201080910id_/https://example.com/post"
        );
        assert!(is_private_or_local_url("http://127.0.0.1:41937/mcp"));
        assert!(is_private_or_local_url("http://localhost:3000"));
        assert!(!is_private_or_local_url("https://example.com/article"));
    }

    #[test]
    fn youtube_caption_formatting_grouping_and_fallback() {
        assert_eq!(format_yt_timestamp(0.0), "00:00");
        assert_eq!(format_yt_timestamp(125.9), "02:05");
        assert_eq!(format_yt_timestamp(3723.0), "1:02:03");

        let segs = vec![
            subcast_core::model::Segment {
                start: 0.0,
                end: 3.0,
                text: "Hello   world".into(),
                words: None,
                speaker: None,
            },
            subcast_core::model::Segment {
                start: 3.0,
                end: 6.0,
                text: "Hello world".into(),
                words: None,
                speaker: None,
            },
            subcast_core::model::Segment {
                start: 6.1,
                end: 9.0,
                text: "this is a long enough sentence to stay together before a pause arrives.".into(),
                words: None,
                speaker: None,
            },
            subcast_core::model::Segment {
                start: 16.0,
                end: 20.0,
                text: "After a long pause this starts a new paragraph.".into(),
                words: None,
                speaker: None,
            },
        ];
        let grouped = group_youtube_segments(&segs);
        assert_eq!(grouped.len(), 2);
        assert_eq!(grouped[0].0, 0.0);
        assert_eq!(grouped[0].1.matches("Hello world").count(), 1);
        assert!(grouped[1].1.starts_with("After a long pause"));

        let info = subcast_core::youtube::VideoInfo {
            title: "Linux in the Land of LLMs".into(),
            author: "ExampleConf".into(),
            duration: Some(1842.0),
            description: "First line of talk.\n\nSecond line of talk.".into(),
            tracks: vec![],
            original_language: Some("en".into()),
            channel_id: None,
            author_url: None,
            playability_error: None,
        };
        let track = subcast_core::youtube::Track {
            base_url: "https://example.com".into(),
            language: "en".into(),
            auto: true,
        };
        let (cap_html, cap_engine) = build_youtube_article_html("abc123def45", &info, Some(&track), &segs);
        assert_eq!(cap_engine, "youtube-captions");
        assert!(cap_html.contains("视频字幕全文"));
        assert!(cap_html.contains("自动字幕"));
        assert!(cap_html.contains("[00:00]"));
        assert!(cap_html.contains("https://i.ytimg.com/vi/abc123def45/hqdefault.jpg"));

        let (meta_html, meta_engine) = build_youtube_article_html("abc123def45", &info, None, &[]);
        assert_eq!(meta_engine, "youtube-metadata");
        assert!(meta_html.contains("暂无公开字幕"));
        assert!(meta_html.contains("First line of talk."));
    }

    #[test]
    fn detects_image_and_binary_payloads_and_rejects_garbage_html() {
        let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F'];
        assert_eq!(
            detect_image_mime(None, &jpeg, "https://lemmy.ml/pictrs/image/demo.jpeg"),
            Some("image/jpeg")
        );
        let png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00];
        assert_eq!(detect_image_mime(Some("application/octet-stream"), &png, "https://x.test/a"), Some("image/png"));
        assert_eq!(detect_image_mime(Some("text/html; charset=utf-8"), b"<html></html>", "https://x.test/"), None);

        let pdf = b"%PDF-1.7\n1 0 obj";
        assert_eq!(detect_non_html_binary(None, pdf), Some("application/pdf"));
        assert_eq!(detect_non_html_binary(Some("application/pdf"), b"x"), Some("application/pdf"));
        assert_eq!(detect_non_html_binary(Some("text/html"), b"<html><body>Hello world</body></html>"), None);
        let nul_soup = vec![0x00u8; 64];
        assert_eq!(detect_non_html_binary(None, &nul_soup), Some("binary"));

        let direct = build_direct_image_article("https://lemmy.ml/pictrs/image/demo.jpeg?w=800&h=600");
        assert_eq!(direct.engine, "direct-image");
        assert!(direct.content_html.contains("<figure><img src=\"https://lemmy.ml/pictrs/image/demo.jpeg?w=800&amp;h=600\""));
        assert_eq!(direct.lead_image.as_deref(), Some("https://lemmy.ml/pictrs/image/demo.jpeg?w=800&h=600"));

        let garbage = "\u{FFFD}\u{FFFD}\u{FFFD}\u{FFFD}C\x01\x01\x01\x01\x01\x01\x01\x01\x01\x01\u{FFFD}\u{FFFD}";
        assert!(text_looks_like_binary_garbage(garbage));
        assert!(extract_from_html(garbage, "https://lemmy.ml/pictrs/image/demo.jpeg").is_err());
        assert!(!text_looks_like_binary_garbage("这是一篇正常的中文技术文章，包含少量英文 Rust 与 JSON。"));
    }

    #[test]
    fn detects_wechat_environment_abnormal_verification_page() {
        let wx_url = "https://mp.weixin.qq.com/s?__biz=MzkxNjY0MzM1MA==&mid=2247499385&idx=1&sn=fccb7eb679d2546018b5af8379bf149d";
        let verify_html = r#"<!doctype html><html><body>
            <div class="weui-msg">
                <h2 class="weui-msg__title">环境异常</h2>
                <p class="weui-msg__desc">当前环境异常，完成验证后即可继续访问。</p>
                <a class="weui-btn weui-btn_primary" id="js_verify">去验证</a>
            </div>
        </body></html>"#;
        assert!(is_wechat_verification_page(verify_html, wx_url));
        let err = extract_from_html(verify_html, wx_url).unwrap_err().to_string();
        assert!(err.contains("环境异常"), "unexpected error: {err}");

        let real_html = r#"<!doctype html><html><body>
            <h1 id="activity-name">为什么有些网页会提示环境异常</h1>
            <div id="js_content">
                <p>这篇文章讨论常见风控机制，有时网页会返回环境异常提示，但这里是真正的公众号正文内容，字数足够长，不应被误判为验证拦截页面。</p>
            </div>
        </body></html>"#;
        assert!(!is_wechat_verification_page(real_html, wx_url));
        assert!(!is_wechat_verification_page(verify_html, "https://example.com/post"));
    }

    #[test]
    fn clean_html_fragment_hydrates_wechat_lazy_images_and_strips_scripts() {
        let wx_url = Url::parse("https://mp.weixin.qq.com/s/demo").unwrap();
        let raw = r#"<section>
            <p>第一段正文。</p>
            <img data-src="https://mmbiz.qpic.cn/mmbiz_png/abc/640?wx_fmt=png" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="插图" />
            <script>window.__evil = 1;</script>
            <style>.hide{display:none}</style>
            <p>第二段正文。</p>
        </section>"#;
        let (html, text) = clean_html_fragment(raw, Some(&wx_url));
        assert!(html.contains(r#"src="https://mmbiz.qpic.cn/mmbiz_png/abc/640?wx_fmt=png""#));
        assert!(!html.contains("<script"));
        assert!(!html.contains("<style"));
        assert!(text.contains("第一段正文。"));
        assert!(text.contains("第二段正文。"));
    }

    #[test]
    fn clean_converted_markdown_fixes_link_entities_and_preserves_fenced_code() {
        let raw = "[&#10;&#10;向阳乔木&#10;&#10;](https://x.com/vista8)\n\n\n正文\u{00a0}含不换行空格\u{200b}。\n\n```\n# 示例\n    x = 1\n\n\n    y = 2\n```";
        let cleaned = clean_converted_markdown(raw);
        assert!(cleaned.contains("[向阳乔木](https://x.com/vista8)"), "{cleaned}");
        assert!(!cleaned.contains("&#10;"));
        assert!(!cleaned.contains('\u{00a0}'));
        assert!(!cleaned.contains('\u{200b}'));
        assert!(cleaned.contains("```\n# 示例\n    x = 1\n\n\n    y = 2\n```"), "{cleaned}");
    }

    #[test]
    fn normalizes_wechat_semantics_and_strips_boilerplate() {
        let wx_url = "https://mp.weixin.qq.com/s/demo";
        let html = r#"<!doctype html><html><body>
            <h1 id="activity-name">公众号语义测试</h1>
            <span id="js_name">硅谷AI判断</span>
            <em id="publish_time">2026-12-19</em>
            <div id="js_content">
                <section style="font-size: 20px; font-weight: bold;">一、核心结论</section>
                <p>第一段正文足够长以确保超过站点提取器的八十字符门槛，同时验证不换行空格&nbsp;会被正确清洗为普通空格。</p>
                <section style="border-left: 3px solid #d97706; padding-left: 12px;">这是一段非常重要的引用卡片内容，用于测试左边框识别。</section>
                <div class="code-snippet__fix">
                    <ul class="code-snippet__line-index"><li>1</li><li>2</li></ul>
                    <pre data-lang="rust"><code>let x = 1;</code><code>let y = 2;</code></pre>
                </div>
                <p><img data-src="https://mmbiz.qpic.cn/demo/640?wx_fmt=png" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" /></p>
                <p style="text-align: center; font-size: 13px;">图 1：示例图注</p>
                <section>预览时标签不可点</section>
                <p>阅读原文</p>
            </div>
        </body></html>"#;
        let art = extract_from_html(html, wx_url).unwrap();
        assert_eq!(art.site_name.as_deref(), Some("微信公众号"));
        assert_eq!(art.published_time.as_deref(), Some("2026-12-19"));
        assert!(art.content_markdown.contains("## 一、核心结论"), "{}", art.content_markdown);
        assert!(art.content_markdown.contains("> 这是一段非常重要的引用卡片内容"), "{}", art.content_markdown);
        assert!(art.content_markdown.contains("let x = 1;\nlet y = 2;"), "{}", art.content_markdown);
        assert!(!art.content_markdown.contains("预览时标签不可点"));
        assert!(!art.content_markdown.contains("阅读原文"));
        assert!(art.content_markdown.contains("*图 1：示例图注*"), "{}", art.content_markdown);
    }

    #[test]
    fn normalizes_zhihu_zhida_links_votes_math_and_lazy_images() {
        let zh_url = "https://zhuanlan.zhihu.com/p/2113265804586260470";
        let html = r#"<!doctype html><html><body>
            <h1 class="Post-Title">@土豆姐Lauren的那些神级提示词</h1>
            <div class="AuthorInfo-name">[[老金带你玩AI]]</div>
            <div class="Post-RichTextContainer">
                <div class="Voters">2 人赞同了该文章</div>
                <p>最近 <a href="https://zhida.zhihu.com/search?content_id=1&q=土豆姐">土豆姐<svg><path/></svg></a> 发的提示词非常火，这里补充足够多的正文文字来通过八十字符最小正文长度校验，同时确认知乎直答链接被干净解开为纯文本并且保留原有段落节奏与阅读顺序。</p>
                <p>核心公式：<img class="ztext-math" data-formula="E=mc^2" src="https://www.zhihu.com/equation?tex=E" /></p>
                <figure><img data-original="https://picx.zhimg.com/v2-demo_r.jpg" src="data:image/svg+xml;utf8,<svg/>" /></figure>
                <a class="LinkCard" href="https://example.com/guide"><div class="LinkCard-title">完整指南</div><div>简介</div></a>
            </div>
        </body></html>"#;
        let art = extract_from_html(html, zh_url).unwrap();
        assert_eq!(art.byline.as_deref(), Some("老金带你玩AI"));
        assert_eq!(art.site_name.as_deref(), Some("知乎"));
        assert!(art.content_markdown.contains("土豆姐"), "{}", art.content_markdown);
        assert!(!art.content_markdown.contains("zhida.zhihu.com"));
        assert!(!art.content_markdown.contains("2 人赞同了该文章"));
        assert!(art.content_markdown.contains("`E=mc^2`"), "{}", art.content_markdown);
        assert!(art.content_markdown.contains("https://picx.zhimg.com/v2-demo_r.jpg"));
        assert!(art.content_markdown.contains("[完整指南](https://example.com/guide)"));
    }
}
