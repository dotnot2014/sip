/**
 * [INPUT]: depends on zip, tiny-skia, cosmic-text, dom_query, sha2, chrono, serde_json, card_art, readability, book_tools, state::SipState, rss_db::RssArticle
 * [OUTPUT]: exports build_articles_epub_bytes, export_articles_epub, send_articles_epub_to_kindle, and render_typographic_cover_png
 * [POS]: EPUB 3 (+ EPUB 2 NCX) article & digest bundler with minimalist LXGW WenKai typographic covers, offline image embedding, MathML declaration, optional auto-fulltext & highlights, Sip Bookshelf import, and Kindle push
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::card_art::{draw_text, encode_pixmap_png_fast, fill_rect, stroke_rrect, Rgba, FAM_WENKAI};
use crate::rss_db::{HighlightItem, RssArticle};
use crate::state::SipState;
use anyhow::{anyhow, Result};
use cosmic_text::Align;
use dom_query::Document;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use tiny_skia::Pixmap;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const MAX_IMAGES_PER_ARTICLE: usize = 20;
const MAX_SINGLE_IMAGE_BYTES: usize = 5 * 1024 * 1024;
const FULLTEXT_MIN_CHARS: usize = 400;

#[derive(Clone, Debug)]
pub struct BuiltEpub {
    pub title: String,
    pub author: String,
    pub file_name: String,
    pub bytes: Vec<u8>,
    pub article_count: usize,
    pub image_count: usize,
}

#[derive(Clone, Copy)]
struct CoverPalette {
    bg: Rgba,
    ink: Rgba,
    muted: Rgba,
    accent: Rgba,
    rule: Rgba,
}

fn cover_palette(theme: &str) -> CoverPalette {
    match theme.trim().to_ascii_lowercase().as_str() {
        "ink" => CoverPalette {
            bg: Rgba(24, 24, 27, 255),
            ink: Rgba(244, 242, 236, 255),
            muted: Rgba(161, 161, 170, 255),
            accent: Rgba(245, 158, 11, 255),
            rule: Rgba(63, 63, 70, 255),
        },
        "terracotta" => CoverPalette {
            bg: Rgba(154, 52, 18, 255),
            ink: Rgba(255, 251, 235, 255),
            muted: Rgba(254, 215, 170, 255),
            accent: Rgba(253, 230, 138, 255),
            rule: Rgba(194, 65, 12, 255),
        },
        "indigo" => CoverPalette {
            bg: Rgba(30, 58, 95, 255),
            ink: Rgba(248, 250, 252, 255),
            muted: Rgba(191, 219, 254, 255),
            accent: Rgba(147, 197, 253, 255),
            rule: Rgba(59, 91, 134, 255),
        },
        _ => CoverPalette {
            bg: Rgba(250, 247, 240, 255),
            ink: Rgba(30, 29, 26, 255),
            muted: Rgba(110, 107, 101, 255),
            accent: Rgba(194, 65, 12, 255),
            rule: Rgba(226, 220, 208, 255),
        },
    }
}

/// Renders a crisp minimalist 600×900 editorial cover PNG using bundled LXGW WenKai.
pub fn render_typographic_cover_png(
    title: &str,
    author: &str,
    article_count: usize,
    theme: &str,
) -> Result<Vec<u8>> {
    let w = 600u32;
    let h = 900u32;
    let pal = cover_palette(theme);
    let mut pm = Pixmap::new(w, h).ok_or_else(|| anyhow!("无法分配封面画布"))?;
    pm.fill(pal.bg.skia());

    // Outer hairline frame (classic literary book jacket)
    stroke_rrect(&mut pm, 36.0, 36.0, w as f32 - 72.0, h as f32 - 72.0, 4.0, pal.rule, 1.5);
    // Top accent bar (horizontal editorial rule)
    fill_rect(&mut pm, 72.0, 92.0, 64.0, 4.0, pal.accent);

    // Kicker label
    let date_label = chrono::Local::now().format("%Y · %m").to_string();
    let kicker = if article_count > 1 {
        format!("SIP 精选文摘  ·  {article_count} 篇  ·  {date_label}")
    } else {
        format!("SIP 精读单篇  ·  {date_label}")
    };
    draw_text(
        &mut pm,
        &kicker,
        FAM_WENKAI,
        72.0,
        118.0,
        456.0,
        19.0,
        28.0,
        pal.muted,
        false,
        Align::Left,
        1,
    );

    // Title (adaptive size for long vs short titles)
    let title_chars = title.trim().chars().count();
    let (title_size, title_lh) = if title_chars <= 14 {
        (52.0, 74.0)
    } else if title_chars <= 28 {
        (44.0, 64.0)
    } else {
        (36.0, 52.0)
    };
    draw_text(
        &mut pm,
        title.trim(),
        FAM_WENKAI,
        72.0,
        240.0,
        456.0,
        title_size,
        title_lh,
        pal.ink,
        true,
        Align::Left,
        6,
    );

    // Bottom author & colophon
    fill_rect(&mut pm, 72.0, 712.0, 456.0, 1.0, pal.rule);
    let author_text = if author.trim().is_empty() {
        "Sip 精选合集"
    } else {
        author.trim()
    };
    draw_text(
        &mut pm,
        author_text,
        FAM_WENKAI,
        72.0,
        740.0,
        456.0,
        24.0,
        34.0,
        pal.ink,
        false,
        Align::Left,
        2,
    );
    draw_text(
        &mut pm,
        "细品 · Sip",
        FAM_WENKAI,
        72.0,
        806.0,
        456.0,
        16.0,
        24.0,
        pal.muted,
        false,
        Align::Left,
        1,
    );

    encode_pixmap_png_fast(&pm)
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn sanitize_filename(title: &str) -> String {
    let mut out = String::new();
    for ch in title.trim().chars() {
        if ch == '/' || ch == '\\' || ch == ':' || ch == '*' || ch == '?' || ch == '"' || ch == '<' || ch == '>' || ch == '|' {
            out.push('-');
        } else if ch.is_control() {
            continue;
        } else {
            out.push(ch);
        }
    }
    let clean = out.trim().trim_matches('.').to_string();
    let truncated: String = clean.chars().take(72).collect();
    if truncated.trim().is_empty() {
        "sip-digest".to_string()
    } else {
        truncated.trim().to_string()
    }
}

fn deterministic_uuid_v5(seed: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"sip-epub-digest:");
    hasher.update(seed.as_bytes());
    let hash = hasher.finalize();
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&hash[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant RFC 4122
    format!(
        "urn:uuid:{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5],
        bytes[6], bytes[7],
        bytes[8], bytes[9],
        bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

fn plain_text_len(html: &str) -> usize {
    let doc = Document::from(html);
    doc.select("script, style, noscript").remove();
    doc.text().trim().chars().count()
}

fn guess_image_ext_and_mime(url: &str, content_type: Option<&str>) -> (&'static str, &'static str) {
    if let Some(ct) = content_type {
        let low = ct.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        match low.as_str() {
            "image/png" => return ("png", "image/png"),
            "image/gif" => return ("gif", "image/gif"),
            "image/webp" => return ("webp", "image/webp"),
            "image/jpeg" | "image/jpg" => return ("jpg", "image/jpeg"),
            _ => {}
        }
    }
    let low = url.to_ascii_lowercase();
    if low.contains(".png") {
        ("png", "image/png")
    } else if low.contains(".gif") {
        ("gif", "image/gif")
    } else if low.contains(".webp") {
        ("webp", "image/webp")
    } else {
        ("jpg", "image/jpeg")
    }
}

fn resolve_abs_url(base: &str, raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.is_empty() || t.starts_with("data:") {
        return None;
    }
    if t.starts_with("http://") || t.starts_with("https://") {
        return Some(t.to_string());
    }
    if t.starts_with("//") {
        return Some(format!("https:{t}"));
    }
    reqwest::Url::parse(base).ok()?.join(t).ok().map(|u| u.to_string())
}

const EPUB_SKIP_TAGS: &[&str] = &[
    "script", "style", "noscript", "iframe", "form", "button",
    "input", "select", "textarea", "svg", "object", "embed",
    "template", "nav",
];

const EPUB_CONTAINER_TAGS: &[&str] = &[
    "div", "section", "article", "main", "header", "footer", "aside", "center",
];

const EPUB_BLOCK_TAGS: &[&str] = &[
    "h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "pre",
    "ul", "ol", "li", "dl", "dt", "dd", "figure", "figcaption",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "hr",
];

const EPUB_MATH_TAGS: &[&str] = &[
    "math", "mrow", "mi", "mo", "mn", "ms", "mtext", "mfrac", "msqrt", "mroot",
    "msub", "msup", "msubsup", "munder", "mover", "munderover", "mtable",
    "mtr", "mtd", "mspace", "mstyle", "mpadded", "mphantom", "mfenced",
];

const EPUB_MATH_ATTRS: &[&str] = &[
    "display", "columnalign", "mathvariant", "stretchy", "linethickness", "fence", "separator",
];

const EPUB_KEEP_CLASSES: &[&str] = &[
    "bi-zh", "bi-orig", "bi-block", "highlights-section", "hl-card", "hl-note",
];

fn is_block_element_name(name: &str) -> bool {
    EPUB_BLOCK_TAGS.contains(&name) || EPUB_CONTAINER_TAGS.contains(&name)
}

fn has_block_child(node: &dom_query::NodeRef<'_>) -> bool {
    node.children().iter().any(|child| {
        if let Some(n) = child.node_name() {
            let low = n.to_ascii_lowercase();
            is_block_element_name(&low)
        } else {
            false
        }
    })
}

fn filtered_class_attr(node: &dom_query::NodeRef<'_>) -> Option<String> {
    let raw = node.attr("class")?;
    let kept: Vec<&str> = raw
        .split_whitespace()
        .filter(|c| EPUB_KEEP_CLASSES.contains(c))
        .collect();
    if kept.is_empty() {
        None
    } else {
        Some(kept.join(" "))
    }
}

fn serialize_children_grouped(node: &dom_query::NodeRef<'_>, out: &mut String) {
    let mut inline_buf = String::new();
    let flush_inline = |buf: &mut String, dst: &mut String| {
        let trimmed = buf.trim();
        if !trimmed.is_empty() && trimmed != "&#160;" {
            dst.push_str("<p>");
            dst.push_str(trimmed);
            dst.push_str("</p>\n");
        }
        buf.clear();
    };
    for child in node.children() {
        if child.is_element() {
            let name = child
                .node_name()
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if is_block_element_name(&name) {
                flush_inline(&mut inline_buf, out);
                serialize_node_to_xhtml(&child, out, false);
            } else {
                serialize_node_to_xhtml(&child, &mut inline_buf, true);
            }
        } else if child.is_text() {
            let t = child.text();
            if !t.is_empty() {
                inline_buf.push_str(&xml_escape(&t));
            }
        }
    }
    flush_inline(&mut inline_buf, out);
}

fn serialize_node_to_xhtml(node: &dom_query::NodeRef<'_>, out: &mut String, in_inline_ctx: bool) {
    if node.is_text() {
        let t = node.text();
        if !t.is_empty() {
            out.push_str(&xml_escape(&t));
        }
        return;
    }
    if !node.is_element() {
        return;
    }
    let raw_name = node
        .node_name()
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if raw_name.is_empty() || EPUB_SKIP_TAGS.contains(&raw_name.as_str()) {
        return;
    }

    // Container tags: unwrap if they contain block children, else turn leaf div into <p>
    if EPUB_CONTAINER_TAGS.contains(&raw_name.as_str()) {
        if has_block_child(node) {
            serialize_children_grouped(node, out);
        } else {
            let mut inner = String::new();
            for child in node.children() {
                serialize_node_to_xhtml(&child, &mut inner, true);
            }
            let trimmed = inner.trim();
            if !trimmed.is_empty() && trimmed != "&#160;" {
                if in_inline_ctx {
                    out.push_str(trimmed);
                    out.push_str("<br />");
                } else {
                    out.push_str("<p>");
                    out.push_str(trimmed);
                    out.push_str("</p>\n");
                }
            }
        }
        return;
    }

    // Void elements
    if raw_name == "br" {
        out.push_str("<br />");
        return;
    }
    if raw_name == "hr" {
        out.push_str("<hr />\n");
        return;
    }
    if raw_name == "img" {
        if let Some(src) = node.attr("src") {
            let s = src.trim();
            if !s.is_empty() {
                let alt = node
                    .attr("alt")
                    .map(|a| xml_escape(a.trim()))
                    .unwrap_or_default();
                out.push_str(&format!("<img src=\"{}\" alt=\"{alt}\" />", xml_escape(s)));
            }
        }
        return;
    }

    // Links: only keep safe http/https/# hrefs
    if raw_name == "a" {
        let mut inner = String::new();
        for child in node.children() {
            serialize_node_to_xhtml(&child, &mut inner, true);
        }
        if inner.trim().is_empty() {
            return;
        }
        if let Some(href) = node.attr("href") {
            let h = href.trim();
            if h.starts_with("http://") || h.starts_with("https://") || h.starts_with('#') {
                out.push_str(&format!("<a href=\"{}\">{inner}</a>", xml_escape(h)));
                return;
            }
        }
        out.push_str(&inner);
        return;
    }

    // Presentation MathML tags
    if EPUB_MATH_TAGS.contains(&raw_name.as_str()) {
        let mut attrs = String::new();
        if raw_name == "math" {
            attrs.push_str(" xmlns=\"http://www.w3.org/1998/Math/MathML\"");
        }
        for a in EPUB_MATH_ATTRS {
            if let Some(val) = node.attr(a) {
                let v = val.trim();
                if !v.is_empty() {
                    attrs.push_str(&format!(" {a}=\"{}\"", xml_escape(v)));
                }
            }
        }
        out.push_str(&format!("<{raw_name}{attrs}>"));
        for child in node.children() {
            serialize_node_to_xhtml(&child, out, true);
        }
        out.push_str(&format!("</{raw_name}>"));
        return;
    }

    // Semantic block elements
    if EPUB_BLOCK_TAGS.contains(&raw_name.as_str()) {
        let tag = if raw_name == "h1" { "h2" } else { raw_name.as_str() };
        let mut attrs = String::new();
        if let Some(cls) = filtered_class_attr(node) {
            attrs.push_str(&format!(" class=\"{cls}\""));
        }
        if tag == "th" || tag == "td" {
            for span_attr in ["colspan", "rowspan"] {
                if let Some(v) = node.attr(span_attr) {
                    if let Ok(n) = v.trim().parse::<u32>() {
                        if n > 1 && n < 50 {
                            attrs.push_str(&format!(" {span_attr}=\"{n}\""));
                        }
                    }
                }
            }
        }
        let mut inner = String::new();
        if matches!(tag, "blockquote" | "ul" | "ol" | "li" | "figure" | "table" | "thead" | "tbody" | "tfoot" | "tr" | "dl") {
            if tag == "blockquote" {
                serialize_children_grouped(node, &mut inner);
            } else {
                for child in node.children() {
                    serialize_node_to_xhtml(&child, &mut inner, matches!(tag, "li"));
                }
            }
        } else {
            for child in node.children() {
                serialize_node_to_xhtml(&child, &mut inner, true);
            }
        }
        let trimmed = inner.trim();
        if trimmed.is_empty() && !matches!(tag, "td" | "th") {
            return;
        }
        if matches!(tag, "p" | "li") && trimmed == "&#160;" {
            return;
        }
        out.push_str(&format!("<{tag}{attrs}>{trimmed}</{tag}>\n"));
        return;
    }

    // Allowed inline elements (strip all noisy styles/classes except our own whitelisted ones)
    if matches!(
        raw_name.as_str(),
        "strong" | "b" | "em" | "i" | "u" | "s" | "del" | "ins" | "sup" | "sub" | "small" | "code" | "mark" | "span"
    ) {
        let mut attrs = String::new();
        if raw_name == "span" {
            if node.attr("data-formula").is_some() {
                attrs.push_str(" data-formula=\"true\"");
            }
            if let Some(cls) = filtered_class_attr(node) {
                attrs.push_str(&format!(" class=\"{cls}\""));
            }
        }
        let mut inner = String::new();
        for child in node.children() {
            serialize_node_to_xhtml(&child, &mut inner, true);
        }
        if inner.is_empty() {
            return;
        }
        out.push_str(&format!("<{raw_name}{attrs}>{inner}</{raw_name}>"));
        return;
    }

    // Any unknown element: unwrap cleanly into children
    for child in node.children() {
        serialize_node_to_xhtml(&child, out, in_inline_ctx);
    }
}

/// Converts any raw HTML or Markdown fragment into guaranteed well-formed, clean EPUB 3 XHTML.
/// Never falls back to flattening the document into a single `.text()` wall of text.
pub fn dom_to_clean_xhtml(raw_html: &str) -> String {
    let trimmed_raw = raw_html.trim();
    if trimmed_raw.is_empty() {
        return String::new();
    }
    let has_block_html = {
        let low = trimmed_raw.to_ascii_lowercase();
        low.contains("<p")
            || low.contains("<div")
            || low.contains("<h1")
            || low.contains("<h2")
            || low.contains("<h3")
            || low.contains("<ul")
            || low.contains("<ol")
            || low.contains("<table")
            || low.contains("<blockquote")
            || low.contains("<section")
            || low.contains("<article")
    };
    let prepared = if has_block_html {
        trimmed_raw.to_string()
    } else {
        markdown_to_simple_html(trimmed_raw)
    };

    let doc = Document::from(format!("<!doctype html><html><body>{prepared}</body></html>").as_str());
    let body_sel = doc.select("body");
    let mut out = String::new();
    if let Some(body_node) = body_sel.nodes().first() {
        serialize_children_grouped(body_node, &mut out);
    }

    // Split double <br /> inside paragraphs into real paragraph breaks
    let re_br2 = regex::Regex::new(r"(?i)(?:<br\s*/>\s*){2,}").unwrap();
    out = re_br2.replace_all(&out, "</p>\n<p>").into_owned();
    // Remove any empty paragraphs created by splitting
    let re_empty_p = regex::Regex::new(r"<p>(?:\s|&#160;)*</p>\s*").unwrap();
    out = re_empty_p.replace_all(&out, "").into_owned();
    out
}

fn fragment_to_xhtml(raw_html: &str) -> String {
    dom_to_clean_xhtml(raw_html)
}

/// Returns true when the text is already predominantly Chinese so translation is skipped.
pub fn is_mostly_chinese(text: &str) -> bool {
    let mut cjk = 0usize;
    let mut ascii_alpha = 0usize;
    for ch in text.chars() {
        if ('\u{4e00}'..='\u{9fff}').contains(&ch) {
            cjk += 1;
        } else if ch.is_ascii_alphabetic() {
            ascii_alpha += 1;
        }
    }
    if cjk == 0 {
        return false;
    }
    if ascii_alpha == 0 {
        return true;
    }
    let total = cjk + ascii_alpha;
    (cjk as f64 / total as f64) >= 0.18 || (cjk >= 40 && cjk * 4 > ascii_alpha)
}

const EPUB_STYLE_CSS: &str = r#"
body {
  font-family: "LXGW WenKai", "Noto Serif SC", Georgia, serif;
  line-height: 1.72;
  margin: 0 1em;
  color: #1c1b18;
}
h1 {
  font-size: 1.55em;
  line-height: 1.28;
  margin: 1.1em 0 0.35em;
}
h2 { font-size: 1.25em; margin: 1.2em 0 0.4em; }
h3 { font-size: 1.1em; margin: 1em 0 0.35em; }
.byline {
  color: #666;
  font-size: 0.88em;
  margin: 0 0 1.4em;
  padding-bottom: 0.8em;
  border-bottom: 1px solid #e2ddd3;
}
.byline a { color: #b45309; text-decoration: none; }
img { max-width: 100%; height: auto; display: block; margin: 1em auto; }
figure { margin: 1.4em 0; text-align: center; }
figcaption { color: #666; font-size: 0.84em; margin-top: 0.3em; }
pre {
  white-space: pre-wrap;
  font-size: 0.84em;
  background: #f5f2ec;
  padding: 0.8em;
  border-radius: 6px;
}
code { font-size: 0.9em; }
blockquote {
  margin: 1em 1.2em;
  padding: 0.6em 0.9em;
  background: #f7f4ee;
  border-radius: 6px;
  color: #444;
}
hr { border: 0; border-top: 1px solid #ddd6ca; margin: 1.8em 0; }
.toc-list { list-style: none; padding: 0; margin: 1em 0; }
.toc-list li { margin: 0.7em 0; padding-bottom: 0.55em; border-bottom: 1px solid #eee9df; }
.toc-list a { color: #1c1b18; text-decoration: none; font-size: 1.02em; }
.toc-meta { display: block; color: #78716c; font-size: 0.82em; margin-top: 0.15em; }
.highlights-section { margin-top: 2em; padding-top: 1em; border-top: 1px solid #e2ddd3; }
.hl-card { margin: 0.7em 0; padding: 0.6em 0.85em; background: #faf6eb; border-radius: 6px; }
.hl-note { color: #57534e; font-size: 0.88em; margin-top: 0.3em; }
.cover-page { margin: 0; padding: 0; text-align: center; }
.cover-page img { width: 100%; height: auto; margin: 0 auto; }
p { margin: 0.72em 0; }
ul, ol { margin: 0.7em 0; padding-left: 1.4em; }
li { margin: 0.35em 0; }
table { border-collapse: collapse; width: 100%; margin: 1em 0; font-size: 0.9em; }
th, td { border: 1px solid #e2ddd3; padding: 0.45em 0.6em; text-align: left; }
th { background: #f6f3ec; }
.bi-orig { margin-bottom: 0.22em; }
.bi-zh {
  color: #3f3a34;
  background: #f6f3ec;
  padding: 0.45em 0.75em;
  border-radius: 6px;
  margin: 0.22em 0 0.95em;
}
h2.bi-zh, h3.bi-zh, h4.bi-zh {
  font-size: 1.05em;
  font-weight: 600;
  background: none;
  padding: 0;
  color: #57534e;
  margin: 0.15em 0 0.7em;
}
"#;

pub struct EpubBuildOptions<'a> {
    pub title: &'a str,
    pub author: &'a str,
    pub cover_theme: &'a str,
    pub fetch_fulltext: bool,
    pub include_highlights: bool,
    pub include_transcript: bool,
    pub content_mode: &'a str,
    pub bilingual_order: &'a str,
}

#[derive(Clone, Debug)]
pub struct EpubItemRef {
    pub kind: String,
    pub id: String,
}

pub fn parse_epub_items(payload: &Value) -> Vec<EpubItemRef> {
    if let Some(arr) = payload.get("items").and_then(Value::as_array) {
        let mut out = Vec::new();
        for item in arr {
            let id = item
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(id) = id {
                let kind = item
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or("article")
                    .trim()
                    .to_ascii_lowercase();
                let norm_kind = if kind == "episode" || kind == "media" {
                    "episode"
                } else {
                    "article"
                };
                out.push(EpubItemRef {
                    kind: norm_kind.to_string(),
                    id: id.to_string(),
                });
            }
        }
        if !out.is_empty() {
            return out;
        }
    }
    payload
        .get("articleIds")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|id| EpubItemRef {
                    kind: "article".to_string(),
                    id: id.to_string(),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn format_inline_md(raw: &str) -> String {
    let mut s = xml_escape(raw);
    // Images ![alt](url)
    let re_img = regex::Regex::new(r"!\[([^\]]*)\]\((https?://[^)\s]+)\)").unwrap();
    s = re_img
        .replace_all(&s, "<figure><img src=\"$2\" alt=\"$1\" /></figure>")
        .into_owned();
    // Links [text](url)
    let re_link = regex::Regex::new(r"\[([^\]]+)\]\((https?://[^)\s]+)\)").unwrap();
    s = re_link
        .replace_all(&s, "<a href=\"$2\">$1</a>")
        .into_owned();
    // Inline code
    let re_code = regex::Regex::new(r"`([^`]+)`").unwrap();
    s = re_code.replace_all(&s, "<code>$1</code>").into_owned();
    // Bold **text**
    let re_bold = regex::Regex::new(r"\*\*([^*]+)\*\*").unwrap();
    s = re_bold.replace_all(&s, "<strong>$1</strong>").into_owned();
    // Italic *text* (runs after **bold** so remaining single * are italic)
    let re_italic = regex::Regex::new(r"\*([^*\n]+)\*").unwrap();
    s = re_italic.replace_all(&s, "<em>$1</em>").into_owned();
    s
}

/// Clean Markdown-to-semantic-HTML converter for episode deep-reads, AI guides, and Obsidian notes.
pub fn markdown_to_simple_html(md: &str) -> String {
    let mut out = String::new();
    let mut in_ul = false;
    let mut in_ol = false;
    let mut in_quote = false;
    let mut para_lines: Vec<String> = Vec::new();
    let re_ol = regex::Regex::new(r"^\d+\.\s+(.*)$").unwrap();

    let flush_para = |buf: &mut Vec<String>, dst: &mut String| {
        if !buf.is_empty() {
            let joined = buf.join(" ");
            dst.push_str(&format!("<p>{}</p>\n", format_inline_md(&joined)));
            buf.clear();
        }
    };
    let close_lists = |ul: &mut bool, ol: &mut bool, qt: &mut bool, dst: &mut String| {
        if *ul { dst.push_str("</ul>\n"); *ul = false; }
        if *ol { dst.push_str("</ol>\n"); *ol = false; }
        if *qt { dst.push_str("</blockquote>\n"); *qt = false; }
    };

    for raw_line in md.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            flush_para(&mut para_lines, &mut out);
            close_lists(&mut in_ul, &mut in_ol, &mut in_quote, &mut out);
            continue;
        }
        if line == "---" || line == "***" {
            flush_para(&mut para_lines, &mut out);
            close_lists(&mut in_ul, &mut in_ol, &mut in_quote, &mut out);
            out.push_str("<hr />\n");
            continue;
        }
        if let Some(rest) = line.strip_prefix("### ") {
            flush_para(&mut para_lines, &mut out);
            close_lists(&mut in_ul, &mut in_ol, &mut in_quote, &mut out);
            out.push_str(&format!("<h3>{}</h3>\n", format_inline_md(rest)));
        } else if let Some(rest) = line.strip_prefix("## ") {
            flush_para(&mut para_lines, &mut out);
            close_lists(&mut in_ul, &mut in_ol, &mut in_quote, &mut out);
            out.push_str(&format!("<h2>{}</h2>\n", format_inline_md(rest)));
        } else if let Some(rest) = line.strip_prefix("# ") {
            flush_para(&mut para_lines, &mut out);
            close_lists(&mut in_ul, &mut in_ol, &mut in_quote, &mut out);
            out.push_str(&format!("<h2>{}</h2>\n", format_inline_md(rest)));
        } else if let Some(rest) = line.strip_prefix("> ") {
            flush_para(&mut para_lines, &mut out);
            if in_ul { out.push_str("</ul>\n"); in_ul = false; }
            if in_ol { out.push_str("</ol>\n"); in_ol = false; }
            if !in_quote { out.push_str("<blockquote>\n"); in_quote = true; }
            out.push_str(&format!("<p>{}</p>\n", format_inline_md(rest)));
        } else if let Some(rest) = line.strip_prefix("- ").or_else(|| line.strip_prefix("* ")) {
            flush_para(&mut para_lines, &mut out);
            if in_ol { out.push_str("</ol>\n"); in_ol = false; }
            if in_quote { out.push_str("</blockquote>\n"); in_quote = false; }
            if !in_ul { out.push_str("<ul>\n"); in_ul = true; }
            out.push_str(&format!("<li>{}</li>\n", format_inline_md(rest)));
        } else if let Some(caps) = re_ol.captures(line) {
            flush_para(&mut para_lines, &mut out);
            if in_ul { out.push_str("</ul>\n"); in_ul = false; }
            if in_quote { out.push_str("</blockquote>\n"); in_quote = false; }
            if !in_ol { out.push_str("<ol>\n"); in_ol = true; }
            let rest = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            out.push_str(&format!("<li>{}</li>\n", format_inline_md(rest)));
        } else {
            close_lists(&mut in_ul, &mut in_ol, &mut in_quote, &mut out);
            para_lines.push(line.to_string());
        }
    }
    flush_para(&mut para_lines, &mut out);
    close_lists(&mut in_ul, &mut in_ol, &mut in_quote, &mut out);
    out
}

fn format_clock(sec: f64) -> String {
    let s = sec.max(0.0).floor() as i64;
    let h = s / 3600;
    let m = (s % 3600) / 60;
    let rem = s % 60;
    if h > 0 {
        format!("{h}:{m:02}:{rem:02}")
    } else {
        format!("{m:02}:{rem:02}")
    }
}

fn format_transcript_html(
    transcript: &subcast_core::model::Transcript,
    zh_lines: Option<&[Option<String>]>,
) -> String {
    let mut html = String::new();
    let chunk_size = 5usize;
    let mut idx = 0usize;
    while idx < transcript.segments.len() {
        let end = (idx + chunk_size).min(transcript.segments.len());
        let start_label = format_clock(transcript.segments[idx].start);
        let mut orig_parts = Vec::new();
        let mut zh_parts = Vec::new();
        let mut last_speaker = String::new();
        for i in idx..end {
            let seg = &transcript.segments[i];
            let text = seg.text.trim();
            if text.is_empty() { continue; }
            if let Some(ref sp) = seg.speaker {
                if !sp.trim().is_empty() && sp != &last_speaker {
                    last_speaker = sp.clone();
                    orig_parts.push(format!("<strong>{}：</strong>", xml_escape(sp.trim())));
                }
            }
            orig_parts.push(xml_escape(text));
            if let Some(lines) = zh_lines {
                if let Some(Some(zh)) = lines.get(i) {
                    let zt = zh.trim();
                    if !zt.is_empty() {
                        zh_parts.push(xml_escape(zt));
                    }
                }
            }
        }
        if !orig_parts.is_empty() {
            html.push_str(&format!(
                "<p><small>[{start_label}]</small> {}</p>\n",
                orig_parts.join(" ")
            ));
            if !zh_parts.is_empty() {
                html.push_str(&format!(
                    "<blockquote><p>{}</p></blockquote>\n",
                    zh_parts.join(" ")
                ));
            }
        }
        idx = end;
    }
    html
}

fn resolve_episode_chapter(
    state: &SipState,
    episode_id: &str,
    include_transcript: bool,
    include_highlights: bool,
) -> Result<Option<(String, String, String, String, Vec<HighlightItem>)>> {
    use subcast_core::db;
    let (episode, show, transcript, zh_lines, guide, deep_article) = {
        let conn = state.subcast.db.lock();
        let Some(episode) = db::get_episode_resolved(&conn, episode_id)? else {
            return Ok(None);
        };
        let eid = episode.id.as_str();
        let transcript = db::get_transcript(&conn, eid)?;
        let zh_lines: Option<Vec<Option<String>>> = db::get_blob(&conn, eid, "zh")?
            .and_then(|raw| serde_json::from_str(&raw).ok());
        let guide = db::get_blob(&conn, eid, "summary")?;
        let deep_article = db::get_blob(&conn, eid, "qiaomu-deep")?
            .or_else(|| db::get_blob(&conn, eid, "article").ok().flatten());
        let show = db::get_show(&conn, &episode.show_id)?.or_else(|| {
            db::get_blob(&conn, &episode.show_id, "show-json")
                .ok()
                .flatten()
                .and_then(|raw| serde_json::from_str::<subcast_core::model::Show>(&raw).ok())
        });
        (episode, show, transcript, zh_lines, guide, deep_article)
    };

    let has_deep = deep_article.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false);
    let has_guide = guide.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false);
    let has_transcript = transcript.as_ref().map(|t| !t.segments.is_empty()).unwrap_or(false);

    if !has_deep && !has_guide && !has_transcript {
        return Ok(None);
    }

    let mut body_html = String::new();
    let mode_label = if has_deep {
        "精读长文"
    } else if has_guide {
        "AI 导读与字幕"
    } else {
        "字幕逐字稿"
    };

    if let Some(ref deep_md) = deep_article {
        if !deep_md.trim().is_empty() {
            body_html.push_str(&markdown_to_simple_html(deep_md));
        }
    }
    if !has_deep {
        if let Some(ref g) = guide {
            if !g.trim().is_empty() {
                body_html.push_str("<h2>核心导读</h2>");
                body_html.push_str(&markdown_to_simple_html(g));
            }
        }
    }
    if (include_transcript || !has_deep) && has_transcript {
        if let Some(ref tr) = transcript {
            if has_deep || has_guide {
                body_html.push_str("<hr /><h2>完整逐字稿</h2>");
            }
            body_html.push_str(&format_transcript_html(tr, zh_lines.as_deref()));
        }
    }

    let show_title = show
        .as_ref()
        .map(|s| s.title.clone())
        .or_else(|| episode.show_title.clone())
        .unwrap_or_else(|| "播客与视频".to_string());
    let mut byline_parts = vec![xml_escape(&show_title), mode_label.to_string()];
    if let Some(pub_ts) = episode.published {
        if let Some(dt) = chrono::DateTime::from_timestamp(pub_ts, 0) {
            byline_parts.push(dt.format("%Y-%m-%d").to_string());
        }
    }
    if let Some(ref link) = episode.link {
        if link.starts_with("http") {
            let u = xml_escape(link);
            byline_parts.push(format!("<a href=\"{u}\">原始链接</a>"));
        }
    }
    let hls = if include_highlights {
        state
            .rss_db
            .lock()
            .list_highlights_for_source(&episode.id)
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    Ok(Some((
        episode.title.clone(),
        byline_parts.join(" · "),
        body_html,
        show_title,
        hls,
    )))
}

struct ChapterData {
    file_name: String,
    title: String,
    source_meta: String,
    xhtml: String,
    has_math: bool,
}

/// Core synchronous-friendly EPUB assembler (tests can call this directly without HTTP).
pub fn assemble_epub_zip(
    title: &str,
    author: &str,
    cover_theme: &str,
    chapters_input: &[(String, String, String, String, Vec<HighlightItem>)],
    images: &HashMap<String, (Vec<u8>, String)>,
) -> Result<Vec<u8>> {
    let cover_png = render_typographic_cover_png(title, author, chapters_input.len(), cover_theme)?;
    let mut chapters: Vec<ChapterData> = Vec::with_capacity(chapters_input.len());

    for (idx, (ch_title, byline_html, body_html, source_url, hls)) in chapters_input.iter().enumerate() {
        let mut xhtml_body = fragment_to_xhtml(body_html);
        if !hls.is_empty() {
            xhtml_body.push_str("<div class=\"highlights-section\"><h2>我的划线与笔记</h2>");
            for h in hls {
                if h.quote_orig.trim().is_empty() {
                    continue;
                }
                xhtml_body.push_str("<div class=\"hl-card\"><p>");
                xhtml_body.push_str(&xml_escape(h.quote_orig.trim()));
                xhtml_body.push_str("</p>");
                if !h.note.trim().is_empty() {
                    xhtml_body.push_str("<p class=\"hl-note\">笔记：");
                    xhtml_body.push_str(&xml_escape(h.note.trim()));
                    xhtml_body.push_str("</p>");
                }
                xhtml_body.push_str("</div>");
            }
            xhtml_body.push_str("</div>");
        }
        let has_math = xhtml_body.contains("<math") || xhtml_body.contains("http://www.w3.org/1998/Math/MathML");
        let xhtml = format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>{t}</title>
  <link rel="stylesheet" type="text/css" href="style.css" />
</head>
<body>
  <article>
    <h1>{t}</h1>
    <p class="byline">{b}</p>
    {body}
  </article>
</body>
</html>"#,
            t = xml_escape(ch_title),
            b = byline_html,
            body = xhtml_body,
        );
        let source_meta = source_url.clone();
        chapters.push(ChapterData {
            file_name: format!("chapter-{}.xhtml", idx + 1),
            title: ch_title.clone(),
            source_meta,
            xhtml,
            has_math,
        });
    }

    let seed = chapters.iter().map(|c| format!("{}:{}", c.title, c.source_meta)).collect::<Vec<_>>().join("|");
    let identifier = deterministic_uuid_v5(&format!("{title}|{author}|{seed}"));
    let modified = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();

    // Build OPF manifest & spine
    let mut manifest = String::new();
    manifest.push_str("    <item id=\"cover-image\" href=\"cover.png\" media-type=\"image/png\" properties=\"cover-image\" />\n");
    manifest.push_str("    <item id=\"cover\" href=\"cover.xhtml\" media-type=\"application/xhtml+xml\" />\n");
    manifest.push_str("    <item id=\"toc-page\" href=\"toc-page.xhtml\" media-type=\"application/xhtml+xml\" />\n");
    manifest.push_str("    <item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\" />\n");
    manifest.push_str("    <item id=\"ncx\" href=\"toc.ncx\" media-type=\"application/x-dtbncx+xml\" />\n");
    manifest.push_str("    <item id=\"style\" href=\"style.css\" media-type=\"text/css\" />\n");

    let mut spine = String::new();
    spine.push_str("    <itemref idref=\"cover\" linear=\"no\" />\n");
    if chapters.len() > 1 {
        spine.push_str("    <itemref idref=\"toc-page\" />\n");
    }

    for (i, ch) in chapters.iter().enumerate() {
        let id = format!("ch-{}", i + 1);
        let props = if ch.has_math { " properties=\"mathml\"" } else { "" };
        manifest.push_str(&format!(
            "    <item id=\"{id}\" href=\"{}\" media-type=\"application/xhtml+xml\"{props} />\n",
            ch.file_name
        ));
        spine.push_str(&format!("    <itemref idref=\"{id}\" />\n"));
    }

    for (img_idx, (rel_path, (_, mime))) in images.iter().enumerate() {
        manifest.push_str(&format!(
            "    <item id=\"img-{img_idx}\" href=\"{rel_path}\" media-type=\"{mime}\" />\n"
        ));
    }

    let opf = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="zh-CN">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">{identifier}</dc:identifier>
    <dc:title>{title_esc}</dc:title>
    <dc:creator>{author_esc}</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:publisher>Sip · 细品</dc:publisher>
    <meta property="dcterms:modified">{modified}</meta>
    <meta name="cover" content="cover-image" />
  </metadata>
  <manifest>
{manifest}  </manifest>
  <spine toc="ncx">
{spine}  </spine>
</package>"#,
        title_esc = xml_escape(title),
        author_esc = xml_escape(if author.trim().is_empty() { "Sip 精选合集" } else { author.trim() }),
    );

    let cover_xhtml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head><meta charset="UTF-8" /><title>{t}</title><link rel="stylesheet" type="text/css" href="style.css" /></head>
<body class="cover-page"><img src="cover.png" alt="{t}" /></body>
</html>"#,
        t = xml_escape(title)
    );

    let mut nav_items = String::new();
    let mut toc_page_items = String::new();
    let mut ncx_points = String::new();
    for (i, ch) in chapters.iter().enumerate() {
        let ch_t = xml_escape(&ch.title);
        nav_items.push_str(&format!("        <li><a href=\"{}\">{ch_t}</a></li>\n", ch.file_name));
        toc_page_items.push_str(&format!(
            "      <li><a href=\"{}\">{ch_t}</a><span class=\"toc-meta\">{}</span></li>\n",
            ch.file_name,
            xml_escape(&ch.source_meta)
        ));
        ncx_points.push_str(&format!(
            "    <navPoint id=\"np-{idx}\" playOrder=\"{idx}\"><navLabel><text>{ch_t}</text></navLabel><content src=\"{}\" /></navPoint>\n",
            ch.file_name,
            idx = i + 1
        ));
    }

    let nav_xhtml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN" lang="zh-CN">
<head><meta charset="UTF-8" /><title>目录</title><link rel="stylesheet" type="text/css" href="style.css" /></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
{nav_items}    </ol>
  </nav>
</body>
</html>"#
    );

    let toc_page_xhtml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN" lang="zh-CN">
<head><meta charset="UTF-8" /><title>目录</title><link rel="stylesheet" type="text/css" href="style.css" /></head>
<body>
  <h1>{t}</h1>
  <p class="byline">{a} · 共 {n} 篇</p>
  <ol class="toc-list">
{toc_page_items}  </ol>
</body>
</html>"#,
        t = xml_escape(title),
        a = xml_escape(if author.trim().is_empty() { "Sip 精选合集" } else { author.trim() }),
        n = chapters.len()
    );

    let toc_ncx = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="{identifier}" />
    <meta name="dtb:depth" content="1" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>{t}</text></docTitle>
  <navMap>
{ncx_points}  </navMap>
</ncx>"#,
        t = xml_escape(title)
    );

    let container_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>"#;

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        // Entry #0 MUST be uncompressed `mimetype` per EPUB 3 spec
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file("mimetype", stored)?;
        zip.write_all(b"application/epub+zip")?;

        let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        zip.start_file("META-INF/container.xml", deflated)?;
        zip.write_all(container_xml.as_bytes())?;

        zip.start_file("OEBPS/content.opf", deflated)?;
        zip.write_all(opf.as_bytes())?;

        zip.start_file("OEBPS/style.css", deflated)?;
        zip.write_all(EPUB_STYLE_CSS.as_bytes())?;

        zip.start_file("OEBPS/cover.png", stored)?;
        zip.write_all(&cover_png)?;

        zip.start_file("OEBPS/cover.xhtml", deflated)?;
        zip.write_all(cover_xhtml.as_bytes())?;

        zip.start_file("OEBPS/toc-page.xhtml", deflated)?;
        zip.write_all(toc_page_xhtml.as_bytes())?;

        zip.start_file("OEBPS/nav.xhtml", deflated)?;
        zip.write_all(nav_xhtml.as_bytes())?;

        zip.start_file("OEBPS/toc.ncx", deflated)?;
        zip.write_all(toc_ncx.as_bytes())?;

        for ch in &chapters {
            zip.start_file(format!("OEBPS/{}", ch.file_name), deflated)?;
            zip.write_all(ch.xhtml.as_bytes())?;
        }

        for (rel_path, (bytes, _)) in images {
            zip.start_file(format!("OEBPS/{rel_path}"), stored)?;
            zip.write_all(bytes)?;
        }

        zip.finish()?;
    }
    Ok(cursor.into_inner())
}

/// Applies paragraph/heading translations into clean XHTML in either `bilingual` or `translation` mode.
pub fn apply_translations_to_xhtml(
    clean_xhtml: &str,
    translations: &[(usize, String)],
    mode: &str,
    order: &str,
) -> String {
    if translations.is_empty() {
        return clean_xhtml.to_string();
    }
    let map: HashMap<usize, &str> = translations
        .iter()
        .map(|(i, s)| (*i, s.as_str()))
        .collect();
    let doc = Document::from(format!("<!doctype html><html><body>{clean_xhtml}</body></html>").as_str());
    let mut seq = 0usize;
    let mut ops: Vec<(dom_query::NodeRef<'_>, String, String)> = Vec::new();
    for sel in doc.select("h2, h3, h4, p, li").iter() {
        let Some(node) = sel.nodes().first().copied() else { continue };
        let tag = node
            .node_name()
            .map(|n| n.to_ascii_lowercase())
            .unwrap_or_default();
        let plain = node.text().trim().to_string();
        if plain.chars().count() < 6 || is_mostly_chinese(&plain) {
            continue;
        }
        let html_check = sel.inner_html().to_string();
        if html_check.contains("<pre") || html_check.contains("<math") {
            continue;
        }
        if let Some(&zh) = map.get(&seq) {
            let zt = zh.trim();
            if !zt.is_empty() {
                ops.push((node, tag, zt.to_string()));
            }
        }
        seq += 1;
    }

    let zh_first = order == "zh-first";
    for (node, tag, zh) in ops {
        let zh_esc = xml_escape(&zh);
        if mode == "translation" {
            // Preserve any embedded <img> inside the block so offline images survive translation
            let imgs: Vec<String> = dom_query::Selection::from(node)
                .select("img")
                .iter()
                .map(|im| {
                    let src = im.attr("src").map(|v| xml_escape(v.trim())).unwrap_or_default();
                    let alt = im.attr("alt").map(|v| xml_escape(v.trim())).unwrap_or_default();
                    if src.is_empty() { String::new() } else { format!("<img src=\"{src}\" alt=\"{alt}\" />") }
                })
                .filter(|s| !s.is_empty())
                .collect();
            if imgs.is_empty() {
                node.set_text(zh.as_str());
            } else {
                node.set_html(format!("{}{zh_esc}", imgs.join("")));
            }
        } else {
            // Bilingual mode: inject clean sibling block without left vertical accent bar
            node.add_class("bi-orig");
            let zh_tag = if matches!(tag.as_str(), "h2" | "h3" | "h4") { tag.as_str() } else { "p" };
            if tag == "li" {
                if zh_first {
                    node.prepend_html(format!("<span class=\"bi-zh\">{zh_esc}</span><br />"));
                } else {
                    node.append_html(format!("<br /><span class=\"bi-zh\">{zh_esc}</span>"));
                }
            } else {
                let block = format!("<{zh_tag} class=\"bi-zh\">{zh_esc}</{zh_tag}>");
                if zh_first {
                    node.before_html(block);
                } else {
                    node.after_html(block);
                }
            }
        }
    }
    let body = doc.select("body");
    if let Some(bn) = body.nodes().first() {
        let mut out = String::new();
        serialize_children_grouped(bn, &mut out);
        out
    } else {
        clean_xhtml.to_string()
    }
}

async fn translate_blocks_in_xhtml(
    state: &SipState,
    title: &str,
    author: &str,
    clean_xhtml: &str,
    mode: &str,
    order: &str,
) -> String {
    let texts: Vec<(usize, String)> = {
        let doc = Document::from(format!("<!doctype html><html><body>{clean_xhtml}</body></html>").as_str());
        let mut out = Vec::new();
        let mut seq = 0usize;
        for sel in doc.select("h2, h3, h4, p, li").iter() {
            let plain = sel.text().trim().to_string();
            if plain.chars().count() < 6 || is_mostly_chinese(&plain) {
                continue;
            }
            let inner = sel.inner_html().to_string();
            if inner.contains("<pre") || inner.contains("<math") {
                continue;
            }
            out.push((seq, plain));
            seq += 1;
        }
        out
    };
    if texts.is_empty() {
        return clean_xhtml.to_string();
    }

    let mut translated: Vec<(usize, String)> = Vec::new();
    for chunk in texts.chunks(40) {
        let paras: Vec<String> = chunk.iter().map(|(_, t)| t.clone()).collect();
        let resp = crate::walk_translation::translate_paragraphs(
            state,
            &json!({
                "title": title,
                "author": author,
                "paragraphs": paras,
            }),
        )
        .await;
        if let Some(arr) = resp.get("translations").and_then(Value::as_array) {
            for (local_i, (seq_idx, orig)) in chunk.iter().enumerate() {
                if let Some(zh) = arr.get(local_i).and_then(Value::as_str) {
                    let clean_zh = zh.trim();
                    if !clean_zh.is_empty() && clean_zh != orig.trim() {
                        translated.push((*seq_idx, clean_zh.to_string()));
                    }
                }
            }
        }
    }
    apply_translations_to_xhtml(clean_xhtml, &translated, mode, order)
}

async fn hydrate_qiaomu_article_if_needed(
    state: &SipState,
    art: RssArticle,
    content_mode: &str,
) -> RssArticle {
    if art.origin != "qiaomu" {
        return art;
    }
    let need_rw = content_mode == "rewrite" && art.has_rewrite && art.rewrite_body.as_deref().map(|s| s.trim().is_empty()).unwrap_or(true);
    let need_tr = matches!(content_mode, "translation" | "bilingual" | "rewrite") && art.has_translation && art.translation_md.as_deref().map(|s| s.trim().is_empty()).unwrap_or(true);
    let need_body = art.content_html.as_deref().map(|s| s.trim().is_empty()).unwrap_or(true);
    if need_rw || need_tr || need_body {
        if let Ok(fresh) = crate::rss_api::fetch_qiaomu_article_detail(state, &art.id).await {
            return fresh;
        }
    }
    art
}

async fn resolve_article_body_and_images(
    state: &SipState,
    art: &RssArticle,
    fetch_fulltext: bool,
    content_mode: &str,
    bilingual_order: &str,
    img_counter: &mut usize,
    images_out: &mut HashMap<String, (Vec<u8>, String)>,
) -> (String, String, &'static str) {
    let mut mode_label = "原文";
    let mut chosen_title = art
        .title_zh
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&art.title)
        .trim()
        .to_string();

    let mut body_html = match content_mode {
        "rewrite" if art.rewrite_body.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) => {
            mode_label = "乔木改写";
            if let Some(ref rt) = art.rewrite_title {
                if !rt.trim().is_empty() {
                    chosen_title = rt.trim().to_string();
                }
            }
            markdown_to_simple_html(art.rewrite_body.as_deref().unwrap_or(""))
        }
        "translation" if art.translation_md.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) => {
            mode_label = "中文翻译";
            art.translation_md.clone().unwrap_or_default()
        }
        _ => art
            .content_html
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| art.summary.clone()),
    };

    // Fetch fulltext when we chose the original/base HTML and it looks like a short excerpt
    if mode_label == "原文"
        && fetch_fulltext
        && art.origin != "obsidian"
        && art.link.starts_with("http")
        && plain_text_len(&body_html) < FULLTEXT_MIN_CHARS
    {
        if let Ok(extracted) = crate::readability::fetch_and_extract_article(state, &art.link, false).await {
            if extracted.text_content.chars().count() > plain_text_len(&body_html) {
                body_html = extracted.content_html;
            }
        }
    }

    // Download & embed remote images BEFORE clean XHTML serialization
    let re_img = regex::Regex::new(r#"(?i)<img\b([^>]*?)\bsrc=["']([^"']+)["']([^>]*)>"#).unwrap();
    let mut replacements: Vec<(String, String)> = Vec::new();
    let mut article_img_count = 0usize;
    for cap in re_img.captures_iter(&body_html) {
        if article_img_count >= MAX_IMAGES_PER_ARTICLE {
            break;
        }
        let raw_src = cap.get(2).map(|m| m.as_str()).unwrap_or("");
        if replacements.iter().any(|(o, _)| o == raw_src) {
            continue;
        }
        let Some(abs_url) = resolve_abs_url(&art.link, raw_src) else {
            continue;
        };
        if let Ok(resp) = state.http().get(&abs_url).send().await {
            if resp.status().is_success() {
                let ct = resp
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_string);
                if let Ok(bytes) = resp.bytes().await {
                    if !bytes.is_empty() && bytes.len() <= MAX_SINGLE_IMAGE_BYTES {
                        let (ext, mime) = guess_image_ext_and_mime(&abs_url, ct.as_deref());
                        *img_counter += 1;
                        article_img_count += 1;
                        let rel = format!("images/img-{}.{}", *img_counter, ext);
                        images_out.insert(rel.clone(), (bytes.to_vec(), mime.to_string()));
                        replacements.push((raw_src.to_string(), rel));
                    }
                }
            }
        }
    }
    for (orig, rel) in replacements {
        body_html = body_html.replace(&orig, &rel);
    }

    let mut clean_xhtml = dom_to_clean_xhtml(&body_html);

    // Apply on-demand paragraph translation for foreign articles in bilingual / translation / rewrite fallback modes
    if mode_label == "原文" && matches!(content_mode, "bilingual" | "translation" | "rewrite") {
        let plain_check = {
            let doc = Document::from(clean_xhtml.as_str());
            doc.text().to_string()
        };
        if !is_mostly_chinese(&plain_check) {
            let target_mode = if content_mode == "bilingual" {
                "bilingual"
            } else {
                "translation"
            };
            clean_xhtml = translate_blocks_in_xhtml(
                state,
                &art.title,
                &art.source_name,
                &clean_xhtml,
                target_mode,
                bilingual_order,
            )
            .await;
            mode_label = if target_mode == "bilingual" {
                "双语对照"
            } else {
                "中文翻译"
            };
        }
    }

    (chosen_title, clean_xhtml, mode_label)
}

pub async fn build_epub_from_items(
    state: &SipState,
    items: &[EpubItemRef],
    opts: EpubBuildOptions<'_>,
) -> Result<BuiltEpub> {
    if items.is_empty() {
        return Err(anyhow!("请至少选择 1 篇文章或已转写/精读的音视频"));
    }

    let mut chapters_input = Vec::new();
    let mut images: HashMap<String, (Vec<u8>, String)> = HashMap::new();
    let mut img_counter = 0usize;

    for item in items {
        if item.kind == "episode" {
            if let Some(ch) = resolve_episode_chapter(
                state,
                &item.id,
                opts.include_transcript,
                opts.include_highlights,
            )? {
                chapters_input.push(ch);
            }
            continue;
        }
        let Some(raw_art) = state.resolve_article(&item.id)? else {
            continue;
        };
        let art = hydrate_qiaomu_article_if_needed(state, raw_art, opts.content_mode).await;
        let (ch_title, body_html, mode_label) = resolve_article_body_and_images(
            state,
            &art,
            opts.fetch_fulltext,
            opts.content_mode,
            opts.bilingual_order,
            &mut img_counter,
            &mut images,
        )
        .await;
        let mut byline_parts = Vec::new();
        if !art.source_name.trim().is_empty() {
            byline_parts.push(xml_escape(art.source_name.trim()));
        }
        byline_parts.push(mode_label.to_string());
        if let Some(ref pub_str) = art.published {
            let trimmed = pub_str.trim();
            if !trimmed.is_empty() {
                let short_date: String = trimmed.chars().take(10).collect();
                byline_parts.push(xml_escape(&short_date));
            }
        }
        if art.link.starts_with("http") {
            let u = xml_escape(&art.link);
            byline_parts.push(format!("<a href=\"{u}\">原文链接</a>"));
        }
        let byline_html = byline_parts.join(" · ");
        let hls = if opts.include_highlights {
            state
                .rss_db
                .lock()
                .list_highlights_for_source(&art.id)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        chapters_input.push((ch_title, byline_html, body_html, art.source_name.clone(), hls));
    }

    if chapters_input.is_empty() {
        return Err(anyhow!("未找到可打包的正文（音视频需先完成转写或生成精读）"));
    }

    let final_title = if opts.title.trim().is_empty() {
        if chapters_input.len() == 1 {
            chapters_input[0].0.clone()
        } else {
            format!("Sip 精选合集 · {}", chrono::Local::now().format("%Y-%m-%d"))
        }
    } else {
        opts.title.trim().to_string()
    };
    let final_author = if opts.author.trim().is_empty() {
        "Sip 精选合集".to_string()
    } else {
        opts.author.trim().to_string()
    };

    let bytes = assemble_epub_zip(&final_title, &final_author, opts.cover_theme, &chapters_input, &images)?;
    let file_name = format!("{}.epub", sanitize_filename(&final_title));
    Ok(BuiltEpub {
        title: final_title,
        author: final_author,
        file_name,
        bytes,
        article_count: chapters_input.len(),
        image_count: images.len(),
    })
}

#[allow(dead_code)]
pub async fn build_articles_epub_bytes(
    state: &SipState,
    article_ids: &[String],
    opts: EpubBuildOptions<'_>,
) -> Result<BuiltEpub> {
    let refs: Vec<EpubItemRef> = article_ids
        .iter()
        .map(|id| EpubItemRef {
            kind: "article".to_string(),
            id: id.clone(),
        })
        .collect();
    build_epub_from_items(state, &refs, opts).await
}

fn unique_dest_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("sip-digest");
    for n in 2..999 {
        let p = dir.join(format!("{stem}-{n}.epub"));
        if !p.exists() {
            return p;
        }
    }
    dir.join(format!("{stem}-{}.epub", chrono::Utc::now().timestamp()))
}

pub fn export_articles_epub(state: &SipState, payload: &Value) -> Result<Value> {
    let items = parse_epub_items(payload);
    let title = payload.get("title").and_then(Value::as_str).unwrap_or("");
    let author = payload.get("author").and_then(Value::as_str).unwrap_or("");
    let cover_theme = payload.get("coverTheme").and_then(Value::as_str).unwrap_or("paper");
    let fetch_fulltext = payload.get("fetchFulltext").and_then(Value::as_bool).unwrap_or(true);
    let include_highlights = payload.get("includeHighlights").and_then(Value::as_bool).unwrap_or(false);
    let include_transcript = payload.get("includeTranscript").and_then(Value::as_bool).unwrap_or(false);
    let content_mode = payload.get("contentMode").and_then(Value::as_str).unwrap_or("bilingual");
    let default_order = state.rss_db.lock().get_sip_settings().bilingual_order;
    let bilingual_order = payload
        .get("bilingualOrder")
        .and_then(Value::as_str)
        .filter(|s| *s == "orig-first" || *s == "zh-first")
        .unwrap_or(default_order.as_str());
    let add_to_bookshelf = payload.get("addToBookshelf").and_then(Value::as_bool).unwrap_or(false);
    let output_dir = payload
        .get("outputDir")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(dirs::download_dir)
        .unwrap_or_else(|| state.data_dir.join("exports"));

    std::fs::create_dir_all(&output_dir)?;
    let built = state.rt.block_on(build_epub_from_items(
        state,
        &items,
        EpubBuildOptions {
            title,
            author,
            cover_theme,
            fetch_fulltext,
            include_highlights,
            include_transcript,
            content_mode,
            bilingual_order,
        },
    ))?;

    let dest = unique_dest_path(&output_dir, &built.file_name);
    std::fs::write(&dest, &built.bytes)?;
    let file_name = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&built.file_name)
        .to_string();

    let mut book_id: Option<String> = None;
    if add_to_bookshelf {
        if let Ok(res) = crate::book_tools::import_book_from_path(state, &dest.to_string_lossy(), false) {
            book_id = res
                .pointer("/book/id")
                .or_else(|| res.get("id"))
                .and_then(Value::as_str)
                .map(ToString::to_string);
        }
    }

    Ok(json!({
        "ok": true,
        "path": dest.to_string_lossy(),
        "fileName": file_name,
        "title": built.title,
        "author": built.author,
        "articleCount": built.article_count,
        "imageCount": built.image_count,
        "bytes": built.bytes.len(),
        "bookId": book_id,
    }))
}

/// Async-safe EPUB 3 exporter for browser extension bilingual web articles (zero nested `block_on`).
pub async fn export_web_bilingual_epub(
    state: &std::sync::Arc<SipState>,
    payload: &Value,
) -> Result<Value> {
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Sip 网页双语精读")
        .to_string();
    let author = payload
        .get("author")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Sip Web")
        .to_string();
    let url = payload
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let html = payload
        .get("html")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if html.is_empty() {
        return Err(anyhow!("网页正文为空，无法导出 EPUB"));
    }
    let cover_theme = payload
        .get("coverTheme")
        .and_then(Value::as_str)
        .unwrap_or("paper")
        .to_string();
    let add_to_bookshelf = payload
        .get("addToBookshelf")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let output_dir = dirs::download_dir().unwrap_or_else(|| state.data_dir.join("exports"));
    let st = std::sync::Arc::clone(state);

    tokio::task::spawn_blocking(move || -> Result<Value> {
        std::fs::create_dir_all(&output_dir)?;
        let byline_html = if url.is_empty() {
            format!("<p class=\"byline\">{}</p>", xml_escape(&author))
        } else {
            format!(
                "<p class=\"byline\">{} · <a href=\"{}\">{}</a></p>",
                xml_escape(&author),
                xml_escape(&url),
                xml_escape(&url)
            )
        };
        let chapters = vec![(title.clone(), byline_html, html, url.clone(), Vec::new())];
        let images = HashMap::new();
        let bytes = assemble_epub_zip(&title, &author, &cover_theme, &chapters, &images)?;
        let raw_name = format!("{}.epub", sanitize_filename(&title));
        let dest = unique_dest_path(&output_dir, &raw_name);
        std::fs::write(&dest, &bytes)?;
        let file_name = dest
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&raw_name)
            .to_string();
        let mut book_id: Option<String> = None;
        if add_to_bookshelf {
            if let Ok(res) = crate::book_tools::import_book_from_path(&st, &dest.to_string_lossy(), false) {
                book_id = res
                    .pointer("/book/id")
                    .or_else(|| res.get("id"))
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
            }
        }
        Ok(json!({
            "ok": true,
            "path": dest.to_string_lossy(),
            "fileName": file_name,
            "title": title,
            "author": author,
            "bytes": bytes.len(),
            "bookId": book_id,
        }))
    })
    .await?
}

pub fn send_articles_epub_to_kindle(state: &SipState, payload: &Value) -> Result<Value> {
    if let Some(existing_path) = payload
        .get("epubPath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let title = payload.get("title").and_then(Value::as_str).unwrap_or("Sip 文摘");
        return crate::book_tools::kindle_send_file_path(state, Path::new(existing_path), title);
    }

    let items = parse_epub_items(payload);
    let title = payload.get("title").and_then(Value::as_str).unwrap_or("");
    let author = payload.get("author").and_then(Value::as_str).unwrap_or("");
    let cover_theme = payload.get("coverTheme").and_then(Value::as_str).unwrap_or("paper");
    let fetch_fulltext = payload.get("fetchFulltext").and_then(Value::as_bool).unwrap_or(true);
    let include_highlights = payload.get("includeHighlights").and_then(Value::as_bool).unwrap_or(false);
    let include_transcript = payload.get("includeTranscript").and_then(Value::as_bool).unwrap_or(false);
    let content_mode = payload.get("contentMode").and_then(Value::as_str).unwrap_or("bilingual");
    let default_order = state.rss_db.lock().get_sip_settings().bilingual_order;
    let bilingual_order = payload
        .get("bilingualOrder")
        .and_then(Value::as_str)
        .filter(|s| *s == "orig-first" || *s == "zh-first")
        .unwrap_or(default_order.as_str());

    let built = state.rt.block_on(build_epub_from_items(
        state,
        &items,
        EpubBuildOptions {
            title,
            author,
            cover_theme,
            fetch_fulltext,
            include_highlights,
            include_transcript,
            content_mode,
            bilingual_order,
        },
    ))?;

    let tmp_dir = tempfile::tempdir()?;
    let tmp_path = tmp_dir.path().join(&built.file_name);
    std::fs::write(&tmp_path, &built.bytes)?;
    let mut res = crate::book_tools::kindle_send_file_path(state, &tmp_path, &built.title)?;
    if let Some(obj) = res.as_object_mut() {
        obj.insert("articleCount".to_string(), json!(built.article_count));
        obj.insert("bytes".to_string(), json!(built.bytes.len()));
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use zip::ZipArchive;

    #[test]
    fn epub3_bundle_is_valid_with_stored_mimetype_cover_ncx_and_mathml() {
        let ch1 = (
            "第一章：本地优先阅读".to_string(),
            "Sip · 2026-12-19".to_string(),
            "<p>这是一段包含公式的正文：</p><math display=\"block\"><mi>x</mi><mo>=</mo><mn>1</mn></math><p>结束段落。</p>".to_string(),
            "Example Blog".to_string(),
            vec![],
        );
        let ch2 = (
            "Chapter 2: Resilience".to_string(),
            "Tech Press".to_string(),
            "<p>Clean HTML with <br>break and &ldquo;quotes&rdquo; &amp; &nbsp;space.</p>".to_string(),
            "Tech Press".to_string(),
            vec![],
        );
        let bytes = assemble_epub_zip("测试合集", "向阳乔木", "terracotta", &[ch1, ch2], &HashMap::new()).unwrap();
        let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();

        // Entry 0 MUST be uncompressed `mimetype`
        let first = archive.by_index(0).unwrap();
        assert_eq!(first.name(), "mimetype");
        assert_eq!(first.compression(), CompressionMethod::Stored);
        drop(first);

        let mut names = Vec::new();
        for i in 0..archive.len() {
            names.push(archive.by_index(i).unwrap().name().to_string());
        }
        assert!(names.contains(&"META-INF/container.xml".to_string()));
        assert!(names.contains(&"OEBPS/content.opf".to_string()));
        assert!(names.contains(&"OEBPS/cover.png".to_string()));
        assert!(names.contains(&"OEBPS/cover.xhtml".to_string()));
        assert!(names.contains(&"OEBPS/nav.xhtml".to_string()));
        assert!(names.contains(&"OEBPS/toc.ncx".to_string()));
        assert!(names.contains(&"OEBPS/toc-page.xhtml".to_string()));

        let mut opf = String::new();
        archive.by_name("OEBPS/content.opf").unwrap().read_to_string(&mut opf).unwrap();
        assert!(roxmltree::Document::parse(&opf).is_ok(), "content.opf must be valid XML");
        assert!(opf.contains("properties=\"mathml\""), "mathml chapter must be flagged in OPF");
        assert!(opf.contains("properties=\"cover-image\""));
        assert!(opf.contains("<dc:title>测试合集</dc:title>"));
        assert!(opf.contains("<dc:creator>向阳乔木</dc:creator>"));
    }

    #[test]
    fn markdown_to_html_and_mixed_items_parser() {
        let html = markdown_to_simple_html("## 核心观点\n\n这是**加粗**与`代码`以及[链接](https://example.com)。\n\n> 金句引用\n\n- 要点一\n- 要点二\n");
        assert!(html.contains("<h2>核心观点</h2>"));
        assert!(html.contains("<strong>加粗</strong>"));
        assert!(html.contains("<code>代码</code>"));
        assert!(html.contains("<blockquote>"));
        assert!(html.contains("<ul>"));

        let parsed = parse_epub_items(&json!({
            "items": [
                { "kind": "article", "id": "art:1" },
                { "kind": "episode", "id": "ep:2" }
            ]
        }));
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].kind, "article");
        assert_eq!(parsed[1].kind, "episode");

        let legacy = parse_epub_items(&json!({ "articleIds": ["a1", "a2"] }));
        assert_eq!(legacy.len(), 2);
        assert_eq!(legacy[0].kind, "article");
    }

    #[test]
    fn dom_to_clean_xhtml_preserves_structure_and_strips_wp_junk() {
        let dirty = r#"
          <div class="show-notes">
            <div>本期主持人：歸藏 / 橘子 / 杨攀</div>
            <div>00:00:00 精彩预告</div>
            <div>00:02:05 歸藏实测 HappyWan</div>
            <h2 class="wp-block-heading has-black-color" id="h-1" style="color:red">Public Release <br><mark style="background:none">Members</mark></h2>
            <p class="wp-block-paragraph">Read more at <a href="https://example.com/post?a=1&b=2" class="fancy">our link</a> &amp; <img src="images/img-1.jpg" alt="hero"></p>
            <ul class="wp-block-list"><li>Item one</li><li>Item two</li></ul>
          </div>
        "#;
        let xhtml = dom_to_clean_xhtml(dirty);
        let probe = format!("<root xmlns:m=\"http://www.w3.org/1998/Math/MathML\">{xhtml}</root>");
        assert!(roxmltree::Document::parse(&probe).is_ok(), "output must be valid XML: {xhtml}");
        assert!(xhtml.contains("<p>00:00:00 精彩预告</p>"), "timestamp div must stay separate paragraph");
        assert!(xhtml.contains("<p>00:02:05 歸藏实测 HappyWan</p>"));
        assert!(xhtml.contains("https://example.com/post?a=1&amp;b=2"), "URL & must be XML-escaped");
        assert!(xhtml.contains("<img src=\"images/img-1.jpg\" alt=\"hero\" />"));
        assert!(xhtml.contains("<ul><li>Item one</li><li>Item two</li></ul>") || xhtml.contains("<li>Item one</li>"));
        assert!(!xhtml.contains("wp-block-"), "wordpress classes must be stripped");
        assert!(!xhtml.contains("style="), "inline styles must be stripped");
    }

    #[test]
    fn bilingual_and_translation_block_injection() {
        let clean = "<p>Welcome back to the robotics update.</p><p>这是一段原本就是中文的段落。</p><p><img src=\"images/img-1.jpg\" alt=\"pic\" />Second English paragraph here.</p>";
        let tr = vec![
            (0usize, "欢迎回到机器人特辑。".to_string()),
            (1usize, "这里是第二段英文的中文翻译。".to_string()),
        ];

        let bi = apply_translations_to_xhtml(clean, &tr, "bilingual", "orig-first");
        let probe_bi = format!("<root>{bi}</root>");
        assert!(roxmltree::Document::parse(&probe_bi).is_ok(), "bilingual XML invalid: {bi}");
        assert!(bi.contains("bi-orig"));
        assert!(bi.contains("<p class=\"bi-zh\">欢迎回到机器人特辑。</p>"));
        assert!(bi.contains("这是一段原本就是中文的段落。"));

        let zh_first = apply_translations_to_xhtml(clean, &tr, "bilingual", "zh-first");
        assert!(zh_first.find("欢迎回到机器人特辑。").unwrap() < zh_first.find("Welcome back").unwrap());

        let zh_only = apply_translations_to_xhtml(clean, &tr, "translation", "orig-first");
        let probe_zh = format!("<root>{zh_only}</root>");
        assert!(roxmltree::Document::parse(&probe_zh).is_ok(), "translation XML invalid: {zh_only}");
        assert!(zh_only.contains("欢迎回到机器人特辑。"));
        assert!(!zh_only.contains("Welcome back"));
        assert!(zh_only.contains("<img src=\"images/img-1.jpg\" alt=\"pic\" />"), "inline image must survive translation");
    }
}
