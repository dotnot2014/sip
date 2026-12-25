/**
 * [INPUT]: depends on regex, dom_query, zip, sha2, epub_digest::render_typographic_cover_png, db::PurifyRuleRow
 * [OUTPUT]: exports purify_chapter_html, render_canonical_chapter_xhtml, normalize_chapter_title, match_chapter_index, build_zero_offset_epub_bytes
 * [POS]: Content purification, canonical isomorphic chapter XHTML renderer, fuzzy cross-source chapter matcher, and zero-offset Spine EPUB 3 solidifier
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_source::db::PurifyRuleRow;
use anyhow::Result;
use once_cell::sync::Lazy;
use regex::Regex;
use std::collections::HashSet;
use std::io::{Cursor, Write};
use zip::CompressionMethod;
use zip::write::SimpleFileOptions;

static BUILTIN_WATERMARK_RES: Lazy<Vec<Regex>> = Lazy::new(|| {
    [
        r"(?i)天才一秒记住本站地址[^\n]{0,60}",
        r"(?i)请记住本书首发域名[^\n]{0,60}",
        r"(?i)手机版阅读网址[^\n]{0,60}",
        r"(?i)本章未完[，,]点击下一页继续阅读[^\n]{0,40}",
        r"(?i)笔趣阁[^\n]{0,30}(?:最快更新|无弹窗)",
        r"(?i)[\(（]\s*本章完\s*[\)）]\s*$",
        r"(?i)求(?:推荐票|月票|收藏|订阅|打赏)[！!。.\s]*$",
    ]
    .iter()
    .filter_map(|p| Regex::new(p).ok())
    .collect()
});

static CHAPTER_NUM_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"第?\s*([0-9零一二三四五六七八九十百千万两]+)\s*[章回节卷话]").unwrap());

static PUNCT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"[\s\p{P}\p{S}]+").unwrap());

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Converts raw scraped chapter HTML into clean paragraphs + plain text.
pub fn purify_chapter_html(
    raw_html: &str,
    source_replace_regex: Option<&str>,
    custom_rules: &[PurifyRuleRow],
    purify_enabled: bool,
) -> (Vec<String>, String) {
    // Replace block endings with newlines before stripping tags
    let with_breaks = raw_html
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("<br>", "\n")
        .replace("<BR>", "\n")
        .replace("</p>", "\n")
        .replace("</P>", "\n")
        .replace("</div>", "\n")
        .replace("&nbsp;", " ")
        .replace("&#160;", " ");

    // Strip script/style/iframe safely via dom_query HTML5 parser
    let doc = dom_query::Document::from(with_breaks.as_str());
    for sel in ["script", "style", "iframe", "noscript", "object", "embed"] {
        for n in doc.select(sel).iter() {
            n.remove();
        }
    }
    let plain_raw = doc.select("body").text().to_string();
    let mut text = if plain_raw.trim().is_empty() {
        with_breaks
    } else {
        plain_raw
    };
    text = text.replace('\r', "\n").replace('\u{3000}', " ");

    // Apply source replaceRegex (Legado `##pattern##replacement` syntax)
    if let Some(rr) = source_replace_regex {
        let rr = rr.trim();
        if let Some(rest) = rr.strip_prefix("##") {
            let mut parts = rest.split("##");
            if let Some(pat) = parts.next() {
                let rep = parts.next().unwrap_or("");
                if !pat.is_empty() {
                    if let Ok(re) = Regex::new(pat) {
                        text = re.replace_all(&text, rep).to_string();
                    }
                }
            }
        }
    }

    // Apply custom user purification rules
    for rule in custom_rules {
        if !rule.enabled || rule.pattern.is_empty() {
            continue;
        }
        if rule.is_regex {
            if let Ok(re) = Regex::new(&rule.pattern) {
                text = re.replace_all(&text, rule.replacement.as_str()).to_string();
            }
        } else {
            text = text.replace(&rule.pattern, &rule.replacement);
        }
    }

    let mut paragraphs = Vec::new();
    for line in text.split('\n') {
        let mut p = line.trim().to_string();
        if p.is_empty() {
            continue;
        }
        if purify_enabled {
            for re in BUILTIN_WATERMARK_RES.iter() {
                p = re.replace_all(&p, "").trim().to_string();
            }
        }
        if !p.is_empty() {
            paragraphs.push(p);
        }
    }
    let joined = paragraphs.join("\n\n");
    (paragraphs, joined)
}

/// Canonical isomorphic chapter XHTML renderer shared by streaming `/legado-chapter` and EPUB 3 solidifier.
/// Guarantees byte-identical internal DOM structure so EPUB CFI offsets stay valid after solidification.
pub fn render_canonical_chapter_xhtml(idx: usize, title: &str, paragraphs: &[String]) -> String {
    let mut body = String::with_capacity(paragraphs.len() * 80 + 256);
    body.push_str(&format!("<h2 id=\"ch-h-{idx}\">{}</h2>\n", escape_xml(title)));
    for p in paragraphs {
        body.push_str("<p>");
        body.push_str(&escape_xml(p));
        body.push_str("</p>\n");
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
<!DOCTYPE html>\n\
<html xmlns=\"http://www.w3.org/1999/xhtml\" xml:lang=\"zh-CN\" lang=\"zh-CN\">\n\
<head>\n\
<meta charset=\"utf-8\"/>\n\
<title>{}</title>\n\
<style>body{{margin:0;padding:1em 1.2em;overflow-wrap:anywhere;}}h2{{line-height:1.35;margin:0.8em 0 0.9em;font-weight:600;}}p{{margin:0 0 0.9em;text-indent:0;line-height:1.85;}}</style>\n\
</head>\n\
<body>\n{body}</body>\n</html>",
        escape_xml(title)
    )
}

fn parse_zh_number(s: &str) -> Option<i64> {
    if let Ok(n) = s.parse::<i64>() {
        return Some(n);
    }
    let mut total = 0i64;
    let mut current = 0i64;
    let mut seen = false;
    for ch in s.chars() {
        let digit = match ch {
            '零' => Some(0),
            '一' => Some(1),
            '二' | '两' => Some(2),
            '三' => Some(3),
            '四' => Some(4),
            '五' => Some(5),
            '六' => Some(6),
            '七' => Some(7),
            '八' => Some(8),
            '九' => Some(9),
            _ => None,
        };
        if let Some(d) = digit {
            current = d;
            seen = true;
            continue;
        }
        let unit = match ch {
            '十' => 10,
            '百' => 100,
            '千' => 1000,
            '万' => 10000,
            _ => return None,
        };
        seen = true;
        if unit == 10000 {
            total = (total + current.max(1)) * unit;
            current = 0;
        } else {
            total += current.max(1) * unit;
            current = 0;
        }
    }
    if seen { Some(total + current) } else { None }
}

/// Extracts normalized `(chapter_number, stripped_title_key)` for cross-source chapter alignment.
pub fn normalize_chapter_title(raw: &str) -> (Option<i64>, String) {
    let trimmed = raw.trim();
    let num = CHAPTER_NUM_RE
        .captures(trimmed)
        .and_then(|c| c.get(1))
        .and_then(|m| parse_zh_number(m.as_str()));
    let stripped = CHAPTER_NUM_RE.replace(trimmed, "");
    let clean = PUNCT_RE
        .replace_all(&stripped, "")
        .to_lowercase()
        .replace("精校", "")
        .replace("修", "");
    (num, clean)
}

fn bigram_jaccard(a: &str, b: &str) -> f64 {
    if a.is_empty() && b.is_empty() {
        return 1.0;
    }
    if a == b {
        return 1.0;
    }
    let ca: Vec<char> = a.chars().collect();
    let cb: Vec<char> = b.chars().collect();
    if ca.len() < 2 || cb.len() < 2 {
        return if a.contains(b) || b.contains(a) { 0.8 } else { 0.0 };
    }
    let sa: HashSet<(char, char)> = ca.windows(2).map(|w| (w[0], w[1])).collect();
    let sb: HashSet<(char, char)> = cb.windows(2).map(|w| (w[0], w[1])).collect();
    let inter = sa.intersection(&sb).count() as f64;
    let union = sa.union(&sb).count() as f64;
    if union == 0.0 { 0.0 } else { inter / union }
}

/// Matches a chapter from source A against source B's TOC, checking a local window first.
pub fn match_chapter_index(target_idx: usize, target_title: &str, candidates: &[String]) -> Option<usize> {
    if candidates.is_empty() {
        return None;
    }
    let (t_num, t_norm) = normalize_chapter_title(target_title);
    let score_fn = |cand_title: &str| -> f64 {
        let (c_num, c_norm) = normalize_chapter_title(cand_title);
        let title_sim = bigram_jaccard(&t_norm, &c_norm);
        match (t_num, c_num) {
            (Some(a), Some(b)) if a == b => 1.0 + title_sim,
            (Some(_), Some(_)) => title_sim * 0.45,
            _ => title_sim,
        }
    };

    let lo = target_idx.saturating_sub(15);
    let hi = (target_idx + 16).min(candidates.len());
    let mut best: Option<(usize, f64)> = None;
    for i in lo..hi {
        let sc = score_fn(&candidates[i]);
        if best.map(|(_, b)| sc > b).unwrap_or(true) {
            best = Some((i, sc));
        }
    }
    if let Some((idx, sc)) = best {
        if sc >= 0.72 {
            return Some(idx);
        }
    }
    // Fallback full scan
    for (i, title) in candidates.iter().enumerate() {
        let sc = score_fn(title);
        if best.map(|(_, b)| sc > b).unwrap_or(true) {
            best = Some((i, sc));
        }
    }
    best.and_then(|(i, sc)| {
        if sc >= 0.5 {
            Some(i)
        } else {
            Some(target_idx.min(candidates.len() - 1))
        }
    })
}

/// Builds a canonical **zero-offset Spine** EPUB 3 package.
/// `<spine>` starts strictly at `ch-0.xhtml` so existing `epubcfi(/6/2!...)` locations remain valid without rewriting.
pub fn build_zero_offset_epub_bytes(
    title: &str,
    author: &str,
    chapters: &[(String, String)], // (chapter_title, canonical_xhtml)
    cover_bytes: Option<&[u8]>,
    cover_mime: &str,
) -> Result<Vec<u8>> {
    let mut buf = Cursor::new(Vec::new());
    {
        let mut zip = zip::ZipWriter::new(&mut buf);
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

        // mimetype MUST be first and uncompressed
        zip.start_file("mimetype", stored)?;
        zip.write_all(b"application/epub+zip")?;

        zip.start_file("META-INF/container.xml", deflated)?;
        zip.write_all(
            br#"<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#,
        )?;

        let own_cover = if cover_bytes.is_none() {
            crate::epub_digest::render_typographic_cover_png(title, author, chapters.len(), "paper").ok()
        } else {
            None
        };
        let (final_cover, final_mime, cover_ext) = if let Some(b) = cover_bytes {
            let ext = if cover_mime.contains("png") {
                "png"
            } else if cover_mime.contains("webp") {
                "webp"
            } else {
                "jpg"
            };
            (Some(b), cover_mime, ext)
        } else if let Some(ref b) = own_cover {
            (Some(b.as_slice()), "image/png", "png")
        } else {
            (None, "image/png", "png")
        };

        let mut manifest_items = String::new();
        let mut spine_items = String::new();
        let mut nav_items = String::new();

        manifest_items.push_str(
            "    <item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>\n",
        );
        if let Some(cb) = final_cover {
            let cname = format!("cover.{cover_ext}");
            manifest_items.push_str(&format!(
                "    <item id=\"cover-img\" href=\"{cname}\" media-type=\"{final_mime}\" properties=\"cover-image\"/>\n"
            ));
            zip.start_file(format!("OEBPS/{cname}"), deflated)?;
            zip.write_all(cb)?;
        }

        for (i, (ch_title, ch_xhtml)) in chapters.iter().enumerate() {
            let fname = format!("ch-{i}.xhtml");
            manifest_items.push_str(&format!(
                "    <item id=\"ch-{i}\" href=\"{fname}\" media-type=\"application/xhtml+xml\"/>\n"
            ));
            spine_items.push_str(&format!("    <itemref idref=\"ch-{i}\"/>\n"));
            nav_items.push_str(&format!(
                "      <li><a href=\"{fname}\">{}</a></li>\n",
                escape_xml(ch_title)
            ));
            zip.start_file(format!("OEBPS/{fname}"), deflated)?;
            zip.write_all(ch_xhtml.as_bytes())?;
        }

        let nav_xhtml = format!(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
<!DOCTYPE html>\n\
<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\" xml:lang=\"zh-CN\" lang=\"zh-CN\">\n\
<head><meta charset=\"utf-8\"/><title>目录</title></head>\n\
<body>\n  <nav epub:type=\"toc\" id=\"toc\">\n    <h1>目录</h1>\n    <ol>\n{nav_items}    </ol>\n  </nav>\n</body>\n</html>"
        );
        zip.start_file("OEBPS/nav.xhtml", deflated)?;
        zip.write_all(nav_xhtml.as_bytes())?;

        let book_uuid = format!(
            "urn:sip:legado:{:x}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(1)
        );
        let opf = format!(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\" unique-identifier=\"uid\">\n\
  <metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\">\n\
    <dc:identifier id=\"uid\">{book_uuid}</dc:identifier>\n\
    <dc:title>{}</dc:title>\n\
    <dc:creator>{}</dc:creator>\n\
    <dc:language>zh-CN</dc:language>\n\
    <meta property=\"dcterms:modified\">{}Z</meta>\n\
  </metadata>\n\
  <manifest>\n{manifest_items}  </manifest>\n\
  <spine>\n{spine_items}  </spine>\n\
</package>",
            escape_xml(title),
            escape_xml(author),
            chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S")
        );
        zip.start_file("OEBPS/content.opf", deflated)?;
        zip.write_all(opf.as_bytes())?;

        zip.finish()?;
    }
    Ok(buf.into_inner())
}
