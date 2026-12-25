//! [INPUT]: dom_query 提供正文和候选资源。roxmltree 提供订阅附件。reqwest::Url 按网页或订阅地址解析相对路径。
//! [OUTPUT]: 为正文与订阅选择首个有效视频、对应封面和适合阅读的清晰图片。仅在旧订阅详情缺失视频或封面时补齐。
//! [POS]: RSS、预览与剪藏共用媒体选择。只解析链接，不下载资源。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use dom_query::{Document, Selection};
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::Url;

#[derive(Debug)]
pub(crate) struct Video {
    pub url: String,
    pub poster: Option<String>,
}

pub(crate) fn web_url(base: Option<&Url>, raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.starts_with(['#', '?']) || raw.chars().any(char::is_control) {
        return None;
    }
    let url = Url::options().base_url(base).parse(raw).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none())
    .then(|| url.into())
}

// 无扩展名的签名链接需有明确视频类型或来自 video 的播放源。
pub(crate) fn video_url(
    base: Option<&Url>,
    raw: &str,
    mime: &str,
    in_video: bool,
) -> Option<String> {
    let url = web_url(base, raw)?;
    let mime = mime.split(';').next()?.trim().to_ascii_lowercase();
    let video_type = matches!(
        mime.as_str(),
        "video/mp4"
            | "application/mp4"
            | "video/webm"
            | "video/ogg"
            | "video/quicktime"
            | "video/x-m4v"
            | "application/vnd.apple.mpegurl"
            | "application/x-mpegurl"
            | "video/mp2t"
    );
    if !video_type && !matches!(mime.as_str(), "" | "application/octet-stream") {
        return None;
    }
    let path = url.split(['?', '#']).next()?.rsplit('/').next()?;
    if path.is_empty() {
        return None;
    }
    let playable = match path.rsplit_once('.') {
        Some((_, ext)) => matches!(
            ext.to_ascii_lowercase().as_str(),
            "mp4" | "webm" | "mov" | "m4v" | "ogv" | "m3u8" | "ts"
        ),
        None => video_type || in_video,
    };
    playable.then_some(url)
}

pub(crate) fn has_video(html: &str) -> bool {
    static VIDEO: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)<video\b").unwrap());
    VIDEO.is_match(html)
}

pub(crate) fn html_video(html: &str, base: Option<&Url>) -> Option<Video> {
    if !has_video(html) {
        return None;
    }
    document_video(&Document::from(html), base)
}

pub(crate) fn document_video(doc: &Document, base: Option<&Url>) -> Option<Video> {
    // 正文优先。跳过导航、隐藏素材和页脚，不把旁栏的预告当作正文。
    let scope = if doc.select("article, main, [role=main]").exists() {
        "article video, main video, [role=main] video"
    } else {
        "video"
    };
    for el in doc.select(scope).iter() {
        let noise = "aside, nav, footer, template, [hidden], [aria-hidden=true]";
        if el.is(noise) || el.ancestors(None).is(noise) {
            continue;
        }
        let pick = |tag: &Selection<'_>| {
            let mime = tag.attr("type").unwrap_or_default();
            ["src", "data-src"]
                .into_iter()
                .find_map(|key| video_url(base, &tag.attr(key)?, &mime, true))
        };
        if let Some(url) =
            pick(&el).or_else(|| el.select("source").iter().find_map(|source| pick(&source)))
        {
            let poster = el.attr("poster").and_then(|s| web_url(base, &s));
            return Some(Video { url, poster });
        }
    }
    None
}

// 宽度候选优先选满足 1600px 的最小版本，密度候选以 2x 为准。
fn responsive_url(base: Option<&Url>, img: &Selection<'_>, srcset: &str) -> Option<String> {
    let size = |key| {
        img.attr(key)?
            .trim()
            .trim_end_matches("px")
            .parse::<u32>()
            .ok()
    };
    if ["width", "height"]
        .into_iter()
        .any(|key| size(key).is_some_and(|s| s <= 64))
    {
        return None;
    }
    static ICON: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)\b(icon|logo|avatar|emoji|badge|sprite)\b").unwrap());
    if ["class", "alt", "id"]
        .into_iter()
        .any(|key| img.attr(key).is_some_and(|s| ICON.is_match(&s)))
    {
        return None;
    }
    let src = img.attr("src").and_then(|s| web_url(base, &s));
    let mut candidate = None;
    let mut current = 0.;
    let mut best = 0.;
    let mut unit = None;
    let mut rest = srcset.trim();
    while !rest.is_empty() {
        // 地址内部可包含逗号，先读完整网址，再读取描述符。
        let split = rest.find(char::is_whitespace).unwrap_or(rest.len());
        let token = &rest[..split];
        rest = rest[split..].trim_start();
        let descriptor = if token.ends_with(',') || rest.is_empty() {
            "1x"
        } else {
            let (desc, tail) = rest.split_once(',').unwrap_or((rest, ""));
            rest = tail.trim_start();
            desc.trim()
        };
        let raw = token.trim_end_matches(',');
        let Some(url) = web_url(base, raw) else {
            continue;
        };
        let (kind, value, target) = if let Some(w) = descriptor.strip_suffix('w') {
            let Ok(w) = w.parse::<u32>() else {
                continue;
            };
            ('w', w as f32, 1600.)
        } else if let Some(x) = descriptor.strip_suffix('x') {
            let Ok(x) = x.parse::<f32>() else {
                continue;
            };
            ('x', x, 2.)
        } else {
            continue;
        };
        if !value.is_finite() || value <= 0. {
            continue;
        }
        if unit.is_some_and(|u| u != kind) {
            return None;
        }
        unit = Some(kind);
        if src.as_ref() == Some(&url) {
            current = value;
        }
        if best == 0.
            || (best < target && value > best)
            || (best >= target && value >= target && value < best)
        {
            best = value;
            candidate = Some(url);
        }
    }
    if src.is_some() {
        let baseline = if unit == Some('x') {
            1.
        } else {
            size("width").unwrap_or(64) as f32
        };
        if best <= current || best <= baseline {
            return None;
        }
    }
    candidate
}

pub(crate) fn upgrade_images(doc: &Document, base: Option<&Url>) -> bool {
    let mut changed = false;
    for img in doc.select("img[srcset], img[data-srcset]").iter() {
        let best = ["data-srcset", "srcset"]
            .into_iter()
            .find_map(|key| responsive_url(base, &img, &img.attr(key)?));
        if let Some(best) = best {
            img.set_attr("src", &best);
            changed = true;
        }
    }
    changed
}

pub(crate) fn upgrade_feed_images(html: &mut String, base: Option<&Url>) {
    static HINT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\bsrcset\s*=").unwrap());
    if !HINT.is_match(html) {
        return;
    }
    let doc = Document::from(html.as_str());
    if upgrade_images(&doc, base) {
        *html = doc.select("body").inner_html().to_string();
    }
}

// XML 附件相对订阅地址解析，正文里的地址相对文章解析。
#[derive(Default)]
pub(crate) struct FeedMedia {
    pub video_url: Option<String>,
    pub audio_url: Option<String>,
    pub image: Option<String>,
}

// 不改写历史记录。只检查与全文提取上限相当的单篇正文。
pub(crate) fn restore_embedded_video(item: &mut crate::rss_db::RssArticle) {
    if !matches!(
        item.origin.as_str(),
        "personal" | "newsletter_pool" | "qiaomu"
    ) {
        return;
    }
    let needs_video = item.video_url.as_ref().is_none_or(|s| s.trim().is_empty());
    let needs_cover = item.image.as_ref().is_none_or(|s| s.trim().is_empty());
    if !needs_video && !needs_cover {
        return;
    }
    let Some(body) = item
        .content_html
        .as_deref()
        .filter(|html| html.len() <= 960_000)
    else {
        return;
    };
    if !has_video(body) {
        return;
    }
    let Some(video) = document_video(&Document::from(body), Url::parse(&item.link).ok().as_ref())
    else {
        return;
    };
    if !needs_video && item.video_url.as_ref() != Some(&video.url) {
        return;
    }
    item.video_url = Some(video.url);
    if needs_cover {
        item.image = video.poster;
    }
}

fn xml_base(node: roxmltree::Node<'_, '_>, base: Option<Url>) -> Option<Url> {
    let bases = node
        .ancestors()
        .filter_map(|n| n.attribute(("http://www.w3.org/XML/1998/namespace", "base")))
        .collect::<Vec<_>>();
    bases.into_iter().rev().fold(base, |url, path| {
        Url::options()
            .base_url(url.as_ref())
            .parse(path)
            .ok()
            .or(url)
    })
}

pub(crate) fn feed_media(
    entry: roxmltree::Node<'_, '_>,
    feed_url: &str,
    link: &str,
    content: &mut Option<String>,
    summary: Option<&str>,
) -> FeedMedia {
    let mut out = FeedMedia::default();
    let base = xml_base(entry, Url::parse(feed_url).ok());
    let article = web_url(base.as_ref(), link)
        .and_then(|u| Url::parse(&u).ok())
        .or_else(|| base.clone());
    if link.contains("youtube.com/watch") || link.contains("youtu.be/") {
        out.video_url = web_url(base.as_ref(), link);
    }
    // media:group 仅在直接子项中找，不把 XHTML 正文或链接列表误当附件。
    let children = entry.children().filter(|n| n.is_element());
    let groups = children
        .clone()
        .filter(|c| c.tag_name().name().eq_ignore_ascii_case("group"));
    for c in children.chain(groups.flat_map(|group| group.children().filter(|n| n.is_element()))) {
        let name = c.tag_name().name().to_ascii_lowercase();
        let raw = match name.as_str() {
            "enclosure" | "thumbnail" => c.attribute("url"),
            "content" => c.attribute("url").or_else(|| c.attribute("src")),
            "link"
                if c.attribute("rel")
                    .is_some_and(|s| s.eq_ignore_ascii_case("enclosure")) =>
            {
                c.attribute("href")
            }
            _ => None,
        };
        let Some(raw) = raw else {
            continue;
        };
        let own_base = xml_base(c, Url::parse(feed_url).ok());
        let Some(url) = web_url(own_base.as_ref(), raw) else {
            continue;
        };
        let mime = c.attribute("type").unwrap_or_default().to_ascii_lowercase();
        let kind = c.attribute("medium").unwrap_or_default();
        let path = url
            .split(['?', '#'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        let audio = [".mp3", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".flac"]
            .iter()
            .any(|ext| path.ends_with(ext));
        if name == "thumbnail" || mime.starts_with("image/") || kind.eq_ignore_ascii_case("image") {
            out.image.get_or_insert(url);
        } else if mime.starts_with("audio/")
            || kind.eq_ignore_ascii_case("audio")
            || (audio && !mime.starts_with("video/"))
        {
            out.audio_url.get_or_insert(url);
        } else if let Some(video) = video_url(None, &url, &mime, kind.eq_ignore_ascii_case("video"))
        {
            out.video_url.get_or_insert(video);
        } else if name == "content" && mime.is_empty() && kind.is_empty() && c.has_attribute("url")
        {
            out.image.get_or_insert(url);
        }
    }
    out.include_body(article.as_ref(), content, summary);
    out
}

impl FeedMedia {
    pub(crate) fn include_body(
        &mut self,
        base: Option<&Url>,
        content: &mut Option<String>,
        summary: Option<&str>,
    ) {
        if let Some(body) = content {
            upgrade_feed_images(body, base);
        }
        let embedded = content
            .as_deref()
            .and_then(|html| html_video(html, base))
            .or_else(|| summary.and_then(|html| html_video(html, base)));
        if let Some(video) = embedded {
            if self.video_url.as_ref().is_none_or(|url| *url == video.url) {
                self.video_url = Some(video.url);
                self.image = self.image.take().or(video.poster);
            }
        }
    }
}
