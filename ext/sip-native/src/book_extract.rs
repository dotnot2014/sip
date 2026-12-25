//! [INPUT]: flate2 解压 ZIP 条目。roxmltree 解析书目与图像引用。
//! [OUTPUT]: 提取 EPUB 与 CBZ 的元数据。重导出封面保存与修复入口。
//! [POS]: 导入与书架共用此入口。封面读写交给 book_covers。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use flate2::read::DeflateDecoder;
use std::collections::HashMap;
use std::io::Read;

#[path = "book_covers.rs"]
mod covers;
pub use covers::{backfill_missing_covers, is_blank_white_image_bytes, render_pdf_cover_to_file, save_extracted_cover};
#[cfg(test)]
#[path = "book_extract_tests.rs"]
mod tests;

const MAX_ZIP_ENTRY_UNCOMPRESSED: usize = 20 * 1024 * 1024; // 20 MB guard against zip bombs
const MIN_COVER_BYTES: usize = 120;

#[derive(Debug, Default)]
pub struct EmbeddedBookMeta {
    pub title: Option<String>,
    pub author: Option<String>,
    pub language: Option<String>,
    pub publisher: Option<String>,
    pub description: Option<String>,
    pub cover_bytes: Option<Vec<u8>>,
    pub cover_ext: Option<&'static str>,
}

// ── Minimal Pure-Rust ZIP Reader (Stored + Deflate via flate2) ───────────────

#[derive(Clone, Debug)]
struct ZipEntryMeta {
    name: String,
    compression_method: u16,
    compressed_size: usize,
    uncompressed_size: usize,
    local_header_offset: usize,
}

struct MiniZip<'a> {
    data: &'a [u8],
    entries: Vec<ZipEntryMeta>,
    by_exact: HashMap<String, usize>,
    by_lower: HashMap<String, usize>,
}

fn read_u16_le(buf: &[u8], off: usize) -> Option<u16> {
    let b = buf.get(off..off + 2)?;
    Some(u16::from_le_bytes([b[0], b[1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    let b = buf.get(off..off + 4)?;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

impl<'a> MiniZip<'a> {
    fn parse(data: &'a [u8]) -> Option<Self> {
        if data.len() < 22 {
            return None;
        }
        // Locate End of Central Directory (EOCD: 0x06054b50) scanning backwards
        let min_pos = data.len().saturating_sub(65535 + 22);
        let mut eocd_pos = None;
        let mut i = data.len() - 22;
        loop {
            if read_u32_le(data, i) == Some(0x0605_4b50) {
                let comment_len = read_u16_le(data, i + 20)? as usize;
                if i + 22 + comment_len == data.len() {
                    eocd_pos = Some(i);
                    break;
                }
            }
            if i == min_pos {
                break;
            }
            i -= 1;
        }
        let eocd = eocd_pos?;
        let cd_size = read_u32_le(data, eocd + 12)? as usize;
        let cd_offset = read_u32_le(data, eocd + 16)? as usize;
        let cd_end = cd_offset.checked_add(cd_size)?;
        if cd_end > data.len() {
            return None;
        }

        let mut entries = Vec::new();
        let mut by_exact = HashMap::new();
        let mut by_lower = HashMap::new();
        let mut pos = cd_offset;
        while pos + 46 <= cd_end {
            if read_u32_le(data, pos) != Some(0x0201_4b50) {
                break;
            }
            let compression_method = read_u16_le(data, pos + 10)?;
            let compressed_size = read_u32_le(data, pos + 20)? as usize;
            let uncompressed_size = read_u32_le(data, pos + 24)? as usize;
            let name_len = read_u16_le(data, pos + 28)? as usize;
            let extra_len = read_u16_le(data, pos + 30)? as usize;
            let comment_len = read_u16_le(data, pos + 32)? as usize;
            let local_header_offset = read_u32_le(data, pos + 42)? as usize;

            let name_start = pos + 46;
            let name_end = name_start.checked_add(name_len)?;
            let next_pos = name_end.checked_add(extra_len)?.checked_add(comment_len)?;
            if next_pos > cd_end {
                break;
            }
            let raw_name = String::from_utf8_lossy(&data[name_start..name_end]);
            let norm_name = normalize_zip_path(&raw_name);
            let idx = entries.len();
            entries.push(ZipEntryMeta {
                name: norm_name.clone(),
                compression_method,
                compressed_size,
                uncompressed_size,
                local_header_offset,
            });
            by_lower.entry(norm_name.to_ascii_lowercase()).or_insert(idx);
            by_exact.entry(norm_name).or_insert(idx);
            pos = next_pos;
        }

        Some(Self {
            data,
            entries,
            by_exact,
            by_lower,
        })
    }

    fn read_index(&self, idx: usize) -> Option<Vec<u8>> {
        let e = self.entries.get(idx)?;
        if e.uncompressed_size > MAX_ZIP_ENTRY_UNCOMPRESSED
            || e.compressed_size > MAX_ZIP_ENTRY_UNCOMPRESSED
        {
            return None;
        }
        let off = e.local_header_offset;
        if read_u32_le(self.data, off) != Some(0x0403_4b50) {
            return None;
        }
        let name_len = read_u16_le(self.data, off + 26)? as usize;
        let extra_len = read_u16_le(self.data, off + 28)? as usize;
        let data_start = off.checked_add(30)?.checked_add(name_len)?.checked_add(extra_len)?;
        let data_end = data_start.checked_add(e.compressed_size)?;
        let slice = self.data.get(data_start..data_end)?;

        match e.compression_method {
            0 => Some(slice.to_vec()),
            8 => {
                let mut decoder = DeflateDecoder::new(slice);
                let mut out = Vec::with_capacity(e.uncompressed_size.min(1024 * 1024));
                let mut limited = decoder.by_ref().take((MAX_ZIP_ENTRY_UNCOMPRESSED + 1) as u64);
                limited.read_to_end(&mut out).ok()?;
                if out.len() > MAX_ZIP_ENTRY_UNCOMPRESSED {
                    return None;
                }
                Some(out)
            }
            _ => None,
        }
    }

    fn read_entry(&self, path: &str) -> Option<Vec<u8>> {
        let norm = normalize_zip_path(path);
        if let Some(&idx) = self.by_exact.get(&norm) {
            return self.read_index(idx);
        }
        if let Some(&idx) = self.by_lower.get(&norm.to_ascii_lowercase()) {
            return self.read_index(idx);
        }
        None
    }
}

fn normalize_zip_path(raw: &str) -> String {
    let stripped = raw
        .split('#')
        .next()
        .unwrap_or(raw)
        .split('?')
        .next()
        .unwrap_or(raw);
    let decoded = urlencoding::decode(stripped)
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| stripped.to_string());
    let replaced = decoded.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in replaced.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn resolve_relative_zip_path(base_file: &str, href: &str) -> String {
    let trimmed = href.trim();
    if trimmed.starts_with('/') {
        return normalize_zip_path(trimmed);
    }
    let dir = match base_file.rfind('/') {
        Some(pos) => &base_file[..pos],
        None => "",
    };
    if dir.is_empty() {
        normalize_zip_path(trimmed)
    } else {
        normalize_zip_path(&format!("{dir}/{trimmed}"))
    }
}

// ── Image & Text Helpers ─────────────────────────────────────────────────────

fn detect_raster_image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() < MIN_COVER_BYTES {
        return None;
    }
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else {
        None
    }
}

fn is_raster_image_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".png")
        || lower.ends_with(".webp")
        || lower.ends_with(".gif")
}

fn is_raster_media_type(mt: &str) -> bool {
    let lower = mt.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "image/jpeg" | "image/jpg" | "image/png" | "image/webp" | "image/gif"
    )
}

fn strip_simple_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn contains_cjk(s: &str) -> bool {
    s.chars()
        .any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c) || ('\u{3400}'..='\u{4dbf}').contains(&c))
}

fn find_img_href_in_xhtml(xhtml: &str) -> Option<String> {
    // Try XML parser first
    if let Ok(doc) = roxmltree::Document::parse(xhtml) {
        for node in doc.descendants() {
            let tag = node.tag_name().name();
            if tag.eq_ignore_ascii_case("img") {
                if let Some(src) = node.attribute("src").filter(|s| !s.trim().is_empty()) {
                    return Some(src.trim().to_string());
                }
            } else if tag.eq_ignore_ascii_case("image") {
                for attr in node.attributes() {
                    if attr.name().eq_ignore_ascii_case("href") && !attr.value().trim().is_empty() {
                        return Some(attr.value().trim().to_string());
                    }
                }
            }
        }
    }
    // Lightweight fallback scan for non-strict HTML
    let lower = xhtml.to_ascii_lowercase();
    for needle in ["src=\"", "src='", "href=\"", "href='"] {
        let mut start = 0;
        while let Some(pos) = lower[start..].find(needle) {
            let quote = needle.as_bytes()[needle.len() - 1] as char;
            let val_start = start + pos + needle.len();
            if let Some(end_rel) = xhtml[val_start..].find(quote) {
                let candidate = xhtml[val_start..val_start + end_rel].trim();
                if is_raster_image_name(candidate) {
                    return Some(candidate.to_string());
                }
                start = val_start + end_rel + 1;
            } else {
                break;
            }
        }
    }
    None
}

// ── EPUB Embedded Metadata & Cover Extractor ─────────────────────────────────

struct OpfManifestItem {
    id: String,
    href: String,
    media_type: String,
    properties: String,
}

fn extract_epub_embedded_meta(bytes: &[u8]) -> EmbeddedBookMeta {
    let mut meta = EmbeddedBookMeta::default();
    let Some(zip) = MiniZip::parse(bytes) else {
        return meta;
    };

    // 1. Locate OPF via META-INF/container.xml, fallback to first *.opf in archive
    let opf_path = zip
        .read_entry("META-INF/container.xml")
        .and_then(|raw| String::from_utf8(raw).ok())
        .and_then(|xml| {
            let doc = roxmltree::Document::parse(&xml).ok()?;
            doc.descendants()
                .find(|n| n.tag_name().name() == "rootfile")
                .and_then(|n| n.attribute("full-path"))
                .map(normalize_zip_path)
        })
        .or_else(|| {
            zip.entries
                .iter()
                .find(|e| e.name.to_ascii_lowercase().ends_with(".opf"))
                .map(|e| e.name.clone())
        });

    let Some(opf_path) = opf_path else {
        // Still try fallback cover.* in root
        try_fallback_cover_in_zip(&zip, &mut meta);
        return meta;
    };

    let Some(opf_bytes) = zip.read_entry(&opf_path) else {
        try_fallback_cover_in_zip(&zip, &mut meta);
        return meta;
    };
    let opf_xml = String::from_utf8_lossy(&opf_bytes);
    let Ok(doc) = roxmltree::Document::parse(&opf_xml) else {
        try_fallback_cover_in_zip(&zip, &mut meta);
        return meta;
    };

    // 2. Parse <metadata>
    let mut creators: Vec<String> = Vec::new();
    let mut meta_cover_id: Option<String> = None;

    if let Some(metadata_node) = doc
        .descendants()
        .find(|n| n.tag_name().name().eq_ignore_ascii_case("metadata"))
    {
        for child in metadata_node.children().filter(|n| n.is_element()) {
            let name = child.tag_name().name();
            if name.eq_ignore_ascii_case("title") {
                if meta.title.is_none() {
                    if let Some(t) = child.text().map(str::trim).filter(|s| !s.is_empty()) {
                        meta.title = Some(t.to_string());
                    }
                }
            } else if name.eq_ignore_ascii_case("creator") {
                if let Some(a) = child.text().map(str::trim).filter(|s| !s.is_empty()) {
                    if !creators.iter().any(|x| x == a) {
                        creators.push(a.to_string());
                    }
                }
            } else if name.eq_ignore_ascii_case("language") {
                if meta.language.is_none() {
                    if let Some(l) = child.text().map(str::trim).filter(|s| !s.is_empty()) {
                        meta.language = Some(l.to_string());
                    }
                }
            } else if name.eq_ignore_ascii_case("publisher") {
                if meta.publisher.is_none() {
                    if let Some(p) = child.text().map(str::trim).filter(|s| !s.is_empty()) {
                        meta.publisher = Some(p.to_string());
                    }
                }
            } else if name.eq_ignore_ascii_case("description") {
                if meta.description.is_none() {
                    if let Some(d) = child.text().map(strip_simple_html).filter(|s| !s.is_empty()) {
                        meta.description = Some(d.chars().take(360).collect());
                    }
                }
            } else if name.eq_ignore_ascii_case("meta") {
                if child
                    .attribute("name")
                    .is_some_and(|v| v.eq_ignore_ascii_case("cover"))
                {
                    if let Some(c) = child.attribute("content").map(str::trim).filter(|s| !s.is_empty())
                    {
                        meta_cover_id = Some(c.to_string());
                    }
                }
            }
        }
    }

    if !creators.is_empty() {
        let sep = if creators.iter().any(|c| contains_cjk(c)) {
            "、"
        } else {
            ", "
        };
        meta.author = Some(creators.join(sep));
    }

    // 3. Parse <manifest>
    let mut manifest: Vec<OpfManifestItem> = Vec::new();
    if let Some(manifest_node) = doc
        .descendants()
        .find(|n| n.tag_name().name().eq_ignore_ascii_case("manifest"))
    {
        for item in manifest_node
            .children()
            .filter(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case("item"))
        {
            let id = item.attribute("id").unwrap_or("").trim().to_string();
            let href = item.attribute("href").unwrap_or("").trim().to_string();
            let media_type = item.attribute("media-type").unwrap_or("").trim().to_string();
            let properties = item.attribute("properties").unwrap_or("").trim().to_string();
            if !href.is_empty() {
                manifest.push(OpfManifestItem {
                    id,
                    href,
                    media_type,
                    properties,
                });
            }
        }
    }

    // 4. Locate cover image via 5-tier fallback
    let mut image_candidates: Vec<String> = Vec::new();
    let mut xhtml_candidates: Vec<String> = Vec::new();

    // Tier 1: EPUB 3 properties="cover-image"
    for item in &manifest {
        if item
            .properties
            .split_whitespace()
            .any(|p| p.eq_ignore_ascii_case("cover-image"))
        {
            image_candidates.push(resolve_relative_zip_path(&opf_path, &item.href));
        }
    }

    // Tier 2: EPUB 2 <meta name="cover" content="...">
    if let Some(ref cover_ref) = meta_cover_id {
        if let Some(item) = manifest
            .iter()
            .find(|i| i.id == *cover_ref || i.href == *cover_ref)
        {
            let resolved = resolve_relative_zip_path(&opf_path, &item.href);
            if is_raster_media_type(&item.media_type) || is_raster_image_name(&item.href) {
                image_candidates.push(resolved);
            } else {
                xhtml_candidates.push(resolved);
            }
        } else if is_raster_image_name(cover_ref) {
            image_candidates.push(resolve_relative_zip_path(&opf_path, cover_ref));
        }
    }

    // Tier 3: Manifest image item whose id or filename contains "cover"
    for item in &manifest {
        let is_img = is_raster_media_type(&item.media_type) || is_raster_image_name(&item.href);
        if is_img
            && (item.id.to_ascii_lowercase().contains("cover")
                || item.href.to_ascii_lowercase().contains("cover"))
        {
            image_candidates.push(resolve_relative_zip_path(&opf_path, &item.href));
        }
    }

    // Tier 4: <guide><reference type="cover" href="..."/></guide> or first spine item if named cover/titlepage
    if let Some(guide) = doc
        .descendants()
        .find(|n| n.tag_name().name().eq_ignore_ascii_case("guide"))
    {
        for reference in guide
            .children()
            .filter(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case("reference"))
        {
            if reference
                .attribute("type")
                .is_some_and(|t| t.eq_ignore_ascii_case("cover"))
            {
                if let Some(href) = reference.attribute("href") {
                    let resolved = resolve_relative_zip_path(&opf_path, href);
                    if is_raster_image_name(&resolved) {
                        image_candidates.push(resolved);
                    } else {
                        xhtml_candidates.push(resolved);
                    }
                }
            }
        }
    }
    if let Some(spine) = doc
        .descendants()
        .find(|n| n.tag_name().name().eq_ignore_ascii_case("spine"))
    {
        if let Some(first_ref) = spine
            .children()
            .find(|n| n.is_element() && n.tag_name().name().eq_ignore_ascii_case("itemref"))
        {
            if let Some(idref) = first_ref.attribute("idref") {
                if let Some(item) = manifest.iter().find(|i| i.id == idref) {
                    let lower_id = item.id.to_ascii_lowercase();
                    let lower_href = item.href.to_ascii_lowercase();
                    if lower_id.contains("cover")
                        || lower_href.contains("cover")
                        || lower_id.contains("titlepage")
                        || lower_href.contains("titlepage")
                    {
                        xhtml_candidates.push(resolve_relative_zip_path(&opf_path, &item.href));
                    }
                }
            }
        }
    }

    // Try direct image candidates first
    for path in image_candidates {
        if try_load_cover(&zip, &path, &mut meta) {
            return meta;
        }
    }

    // Try extracting image from cover XHTML candidates
    for xhtml_path in xhtml_candidates {
        if let Some(raw) = zip.read_entry(&xhtml_path) {
            let text = String::from_utf8_lossy(&raw);
            if let Some(img_href) = find_img_href_in_xhtml(&text) {
                let img_path = resolve_relative_zip_path(&xhtml_path, &img_href);
                if try_load_cover(&zip, &img_path, &mut meta) {
                    return meta;
                }
            }
        }
    }

    // Tier 5: Any archive entry named cover.(jpg|jpeg|png|webp)
    try_fallback_cover_in_zip(&zip, &mut meta);
    meta
}

fn try_load_cover(zip: &MiniZip<'_>, path: &str, meta: &mut EmbeddedBookMeta) -> bool {
    if let Some(bytes) = zip.read_entry(path) {
        if let Some(ext) = detect_raster_image_ext(&bytes) {
            meta.cover_bytes = Some(bytes);
            meta.cover_ext = Some(ext);
            return true;
        }
    }
    false
}

fn try_fallback_cover_in_zip(zip: &MiniZip<'_>, meta: &mut EmbeddedBookMeta) {
    let mut matches: Vec<&str> = zip
        .entries
        .iter()
        .map(|e| e.name.as_str())
        .filter(|name| {
            let file_name = name.rsplit('/').next().unwrap_or(name).to_ascii_lowercase();
            !name.starts_with("__MACOSX/")
                && !file_name.starts_with('.')
                && is_raster_image_name(&file_name)
                && (file_name.starts_with("cover.") || file_name.contains("cover"))
        })
        .collect();
    matches.sort_by_key(|n| n.len());
    for path in matches {
        if try_load_cover(zip, path, meta) {
            return;
        }
    }
}

// ── CBZ Cover Extractor ──────────────────────────────────────────────────────

fn extract_cbz_embedded_meta(bytes: &[u8]) -> EmbeddedBookMeta {
    let mut meta = EmbeddedBookMeta::default();
    let Some(zip) = MiniZip::parse(bytes) else {
        return meta;
    };
    let mut imgs: Vec<&str> = zip
        .entries
        .iter()
        .map(|e| e.name.as_str())
        .filter(|name| {
            let file_name = name.rsplit('/').next().unwrap_or(name);
            !name.starts_with("__MACOSX/")
                && !file_name.starts_with('.')
                && is_raster_image_name(file_name)
        })
        .collect();
    imgs.sort();
    for path in imgs.into_iter().take(3) {
        if try_load_cover(&zip, path, &mut meta) {
            break;
        }
    }
    meta
}

// ── Public API ───────────────────────────────────────────────────────────────

pub fn extract_embedded_book_meta(bytes: &[u8], format: &str) -> EmbeddedBookMeta {
    match format.to_ascii_lowercase().as_str() {
        "epub" => extract_epub_embedded_meta(bytes),
        "cbz" => extract_cbz_embedded_meta(bytes),
        _ => EmbeddedBookMeta::default(),
    }
}
