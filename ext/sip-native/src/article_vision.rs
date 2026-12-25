//! [INPUT]: RssArticle 提供主帖、引用帖与正文。article_media 解析图源。
//! [OUTPUT]: prepare 按原始序号交付本轮 JPEG 与可用范围。只读公开图源、内嵌图与已入库剪藏附件。
//! [POS]: 文章伴读的取图边界。图片留在内存，不写入会话或阅读记忆。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{article_media, rss_db::RssArticle};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use dom_query::Document;
use reqwest::Url;
use serde_json::Value;
use std::{
    collections::HashSet,
    io::Cursor,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use subcast_core::hlsproxy::is_safe_public_host;

const LIMIT: usize = 9;
const DOWNLOAD: usize = 12 * 1024 * 1024;
const BUDGET: usize = 10 * 1024 * 1024;

#[derive(Default)]
pub(super) struct Pictures {
    pub jpeg: Vec<String>,
    pub total: usize,
    pub numbers: Vec<usize>,
}

static MARKDOWN_IMAGE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(r"!\[[^\]\n]*\]\(\s*<?([^\s)>]+)>?[^)\n]*\)").unwrap()
});

// 标出 Markdown 图片位置，不向模型传递私有附件路径或临时令牌。
pub(super) fn material(raw: &str) -> String {
    MARKDOWN_IMAGE.replace_all(raw, "〔正文图片〕").into_owned()
}

// 仅允许已入库笔记旁的剪藏目录。网页和预览传入的任意本机路径无效。
fn clip_asset(url: &Url, note: &Path) -> Option<String> {
    if url.host_str() != Some("127.0.0.1") || url.path() != "/vault-asset" {
        return None;
    }
    let path = url.query_pairs().find(|(k, _)| k == "path")?.1.into_owned();
    let root = note.canonicalize().ok()?.parent()?.join("assets");
    let file = PathBuf::from(path).canonicalize().ok()?;
    let relative = file.strip_prefix(root).ok()?;
    if relative.components().count() != 2
        || !file.file_name()?.to_str()?.starts_with("img-")
        || !file.is_file()
    {
        return None;
    }
    Some(Url::from_file_path(file).ok()?.into())
}

fn sources(article: &RssArticle, note: Option<&Path>) -> Vec<String> {
    let base = Url::parse(&article.link).ok();
    let meta: Value = article
        .social_meta_json
        .as_deref()
        .and_then(|v| serde_json::from_str(v).ok())
        .unwrap_or_default();
    let mut seen = HashSet::new();
    let mut urls = Vec::new();
    let mut add = |raw: &str, fallback: bool| {
        if fallback && !urls.is_empty() {
            return;
        }
        if raw.starts_with("data:image/") {
            if raw.len() <= DOWNLOAD && raw.contains(";base64,") && seen.insert(raw.to_string()) {
                urls.push(raw.to_string());
            }
            return;
        }
        let raw = crate::media_save::unwrap_local_proxy_url(raw);
        let Some(url) = article_media::web_url(base.as_ref(), &raw) else {
            return;
        };
        let Ok(parsed) = Url::parse(&url) else {
            return;
        };
        if let Some(file) = note.and_then(|p| clip_asset(&parsed, p)) {
            if seen.insert(file.clone()) {
                urls.push(file);
            }
            return;
        }
        if !parsed.host_str().is_some_and(is_safe_public_host) || parsed.port().is_some() {
            return;
        }
        let path = parsed.path().to_lowercase();
        if path.ends_with(".svg")
            || path.contains("avatar")
            || path.contains("favicon")
            || path.contains("/emoji/")
        {
            return;
        }
        if seen.insert(url.clone()) {
            urls.push(url);
        }
    };
    for list in [&meta["images"], &meta["quoted"]["images"]] {
        for item in list
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            add(item, false);
        }
    }
    if let Some(html) = article.content_html.as_deref().filter(|s| s.contains('<')) {
        let doc = Document::from(html);
        article_media::upgrade_images(&doc, base.as_ref());
        for img in doc.select("img").iter() {
            if ["width", "height"].iter().any(|k| {
                img.attr(k)
                    .and_then(|n| n.parse::<u32>().ok())
                    .is_some_and(|n| n < 32)
            }) {
                continue;
            }
            if let Some(raw) = ["data-original", "data-src", "src"]
                .iter()
                .find_map(|k| img.attr(k).filter(|s| !s.is_empty()))
            {
                add(&raw, false);
            }
        }
    }
    if let Some(md) = article.content_html.as_deref().filter(|s| s.contains("![")) {
        for cap in MARKDOWN_IMAGE.captures_iter(md) {
            add(&cap[1], false);
        }
    }
    if let Some(raw) = &article.image {
        add(raw, true);
    }
    urls
}

async fn read(raw: &str) -> Result<Vec<u8>> {
    if raw.starts_with("data:image/") {
        let (_, data) = raw
            .split_once(";base64,")
            .ok_or_else(|| anyhow::anyhow!("图片编码无效"))?;
        return Ok(STANDARD.decode(data)?);
    }
    let url = Url::parse(raw)?;
    if url.scheme() == "file" {
        use tokio::io::AsyncReadExt;
        let path = url
            .to_file_path()
            .map_err(|_| anyhow::anyhow!("附件路径无效"))?;
        let file = tokio::fs::File::open(path).await?;
        let mut bytes = Vec::new();
        file.take(DOWNLOAD as u64 + 1)
            .read_to_end(&mut bytes)
            .await?;
        ensure!(bytes.len() <= DOWNLOAD);
        return Ok(bytes);
    }
    download(url).await
}

// 解析后固定公网地址。每次跳转重新校验，禁止转入本机服务。
async fn download(mut url: Url) -> Result<Vec<u8>> {
    for _ in 0..4 {
        let host = url.host_str().unwrap_or_default();
        ensure!(is_safe_public_host(host) && url.port().is_none());
        let addrs: Vec<_> =
            tokio::net::lookup_host((host, url.port_or_known_default().unwrap_or(443)))
                .await?
                .collect();
        ensure!(
            !addrs.is_empty()
                && addrs
                    .iter()
                    .all(|a| is_safe_public_host(&a.ip().to_canonical().to_string()))
        );
        let client = crate::http_client::build_with_proxy(
            reqwest::Client::builder()
                .resolve_to_addrs(host, &addrs)
                .redirect(reqwest::redirect::Policy::none()),
        )?;
        let mut req = client.get(url.clone()).header("Accept","image/webp,image/png,image/jpeg,image/gif")
            .header("User-Agent","Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.6 Safari/605.1.15");
        if let Some(origin) = crate::book_server::allowed_proxy_referer(url.as_str()) {
            req = req.header("Referer", origin);
        }
        let mut response = req.send().await?;
        if response.status().is_redirection() {
            let raw = response
                .headers()
                .get("location")
                .ok_or_else(|| anyhow::anyhow!("缺少跳转地址"))?
                .to_str()?;
            url = Url::parse(
                &article_media::web_url(Some(&url), raw)
                    .ok_or_else(|| anyhow::anyhow!("无效跳转"))?,
            )?;
            continue;
        }
        ensure!(
            response.status().is_success()
                && response.content_length().unwrap_or(0) <= DOWNLOAD as u64
        );
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(bytes.len() + chunk.len() <= DOWNLOAD);
            bytes.extend_from_slice(&chunk);
        }
        return Ok(bytes);
    }
    anyhow::bail!("图片跳转过多")
}

fn encode(bytes: Vec<u8>) -> Result<String> {
    let mut reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(100 * 1024 * 1024);
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    reader.limits(limits);
    let mut decoder = reader.into_decoder()?;
    use image::ImageDecoder;
    let (w, h) = decoder.dimensions();
    ensure!(w >= 32 && h >= 32 && w as u64 * h as u64 <= 24_000_000);
    let orientation = decoder.orientation()?;
    let mut picture = image::DynamicImage::from_decoder(decoder)?;
    picture.apply_orientation(orientation);
    if w.max(h) > 2048 {
        picture = picture.thumbnail(2048, 2048);
    }
    let mut rgb = picture.to_rgb8();
    if picture.color().has_alpha() {
        for (pixel, source) in rgb.pixels_mut().zip(picture.to_rgba8().pixels()) {
            for c in &mut pixel.0 {
                *c = 255 - (((255 - *c) as u16 * source[3] as u16) / 255) as u8;
            }
        }
    }
    let mut output = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut output, 88).encode_image(&rgb)?;
    ensure!(output.len() <= 3_500_000);
    Ok(STANDARD.encode(output))
}

fn selected(count: usize, question: &str) -> Vec<usize> {
    static N: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
            r"(?i)(?:第\s*([0-9]+)\s*[张張幅页頁枚]|(?:图|圖|image|photo|picture)\s*#?\s*([0-9]+))",
        )
        .unwrap()
    });
    let mut nums = Vec::new();
    let mut specified = false;
    for cap in N.captures_iter(question) {
        specified = true;
        if let Some(n) = cap
            .get(1)
            .or_else(|| cap.get(2))
            .and_then(|s| s.as_str().parse::<usize>().ok())
            && n > 0
            && n <= count
            && !nums.contains(&n)
        {
            nums.push(n);
        }
    }
    if !specified {
        nums.extend(1..=count.min(LIMIT));
    }
    nums.truncate(LIMIT);
    nums.sort_unstable();
    nums
}

pub(super) async fn prepare(
    article: &RssArticle,
    question: &str,
    cancel: &AtomicBool,
    note: Option<&Path>,
) -> Pictures {
    let urls = sources(article, note);
    let mut out = Pictures {
        total: urls.len(),
        ..Default::default()
    };
    let mut pending = selected(urls.len(), question).into_iter();
    let mut jobs = tokio::task::JoinSet::new();
    let mut results = Vec::new();
    let deadline = tokio::time::sleep(Duration::from_secs(16));
    tokio::pin!(deadline);
    while !cancel.load(Ordering::Relaxed) {
        while jobs.len() < 3 {
            let Some(n) = pending.next() else { break };
            let raw = urls[n - 1].clone();
            jobs.spawn(async move {
                let bytes = tokio::time::timeout(Duration::from_secs(9), read(&raw))
                    .await
                    .ok()?
                    .ok()?;
                Some((
                    n,
                    tokio::task::spawn_blocking(move || encode(bytes))
                        .await
                        .ok()?
                        .ok()?,
                ))
            });
        }
        if jobs.is_empty() {
            break;
        }
        tokio::select! {
            _ = &mut deadline => break,
            _ = tokio::time::sleep(Duration::from_millis(100)) => (),
            item = jobs.join_next() => if let Some(Ok(Some(result))) = item { results.push(result); }
        }
    }
    results.sort_by_key(|(n, _)| *n);
    let mut remaining = BUDGET;
    for (n, data) in results {
        if data.len() <= remaining {
            remaining -= data.len();
            out.numbers.push(n);
            out.jpeg.push(data);
        }
    }
    out
}

pub(super) fn rejected(message: &str) -> bool {
    let msg = message.to_lowercase();
    ["image", "vision", "multimodal", "图片", "图像", "多模态"]
        .iter()
        .any(|s| msg.contains(s))
        && [
            "unsupported",
            "not support",
            "doesn't support",
            "not allowed",
            "not available",
            "text only",
            "text-only",
            "不支持",
            "只支持文本",
        ]
        .iter()
        .any(|s| msg.contains(s))
        || (msg.contains("content") && msg.contains("string") && msg.contains("array"))
}

pub(super) fn brief(answer: &str) -> Option<&str> {
    let (_, description) = answer.rsplit_once("【新图方案】")?;
    let text = description
        .trim_start_matches(['*', '：', ':', ' ', '\n'])
        .trim();
    (text.chars().count() >= 12).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "需要独立的临时资料目录和本地模拟模型"]
    fn article_vision_gateway() {
        for key in ["SIP_DATA_DIR", "SUBCAST_DATA_DIR"] {
            let dir = std::path::PathBuf::from(std::env::var(key).unwrap())
                .canonicalize()
                .unwrap();
            assert!(dir.starts_with(std::env::temp_dir().canonicalize().unwrap()));
        }
        let port = std::env::var("SIP_TEST_GATEWAY")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let url = std::env::var("SIP_TEST_PICTURE").unwrap();
        crate::state::set_headless_cli_mode(true);
        let state = crate::state::SipState::global().unwrap();
        let settings = serde_json::json!({"providers":{"ollama":{"baseUrl":format!("http://127.0.0.1:{port}/v1"),"model":"vision-test"}}});
        subcast_core::ops::set_settings(&state.subcast, &settings).unwrap();
        let article = RssArticle {
            id: "preview-test".into(),
            origin: "social".into(),
            social_meta_json: Some(serde_json::json!({"images":[url]}).to_string()),
            ..Default::default()
        };
        let ask = |question: &str, derive: bool| {
            let body = serde_json::json!({"id":article.id,"article":article,"providerId":"ollama","model":"vision-test","question":question,"deriveImage":derive});
            let answer = crate::router::dispatch("/rss/article/ask", &body.to_string()).unwrap();
            assert!(!answer.contains("base64"));
            serde_json::from_str::<Value>(&answer).unwrap()
        };
        let reply = ask("描述下图片内容，衍生做一个新图", true);
        assert_eq!(reply["imageNumbers"], serde_json::json!([1]));
        assert_eq!(reply["imageBrief"], "橘色小狐狸在浅绿色雪地里放风筝");
        let summary = ask("总结", false);
        assert!(summary["answer"].as_str().unwrap().contains("仅使用文字"));
        assert!(summary["imageBrief"].is_null());
    }

    #[test]
    fn article_vision_sources_and_order() {
        let art = RssArticle { link:"https://example.org/p/1".into(),
            social_meta_json: Some(serde_json::json!({"images":["https://cdn.test/1","https://cdn.test/2"],"quoted":{"images":["https://cdn.test/3"]},"avatar":"https://cdn.test/u"}).to_string()),
            content_html:Some(r#"<img src="http://127.0.0.1:4000/img-proxy?url=https%3A%2F%2Fcdn.test%2F1&amp;token=abc"><img src="/4"><img src="file:///private/a.png"><img src="http://localhost/a"><img src="/pixel" width="1">"#.into()),
            ..Default::default() };
        assert_eq!(
            sources(&art, None),
            [
                "https://cdn.test/1",
                "https://cdn.test/2",
                "https://cdn.test/3",
                "https://example.org/4"
            ]
        );
        assert_eq!(selected(20, "图12 与第 2 张"), [2, 12]);
        assert!(selected(2, "第 12 张").is_empty());
        assert_eq!(selected(20, "总结"), (1..=LIMIT).collect::<Vec<_>>());
    }
    #[test]
    #[ignore = "由测试人员提供公开图片地址"]
    fn article_vision_live_cdn() {
        let raw = std::env::var("SIP_TEST_PICTURE").unwrap();
        let art = RssArticle {
            social_meta_json: Some(serde_json::json!({"images":[raw]}).to_string()),
            ..Default::default()
        };
        let out = tokio::runtime::Runtime::new().unwrap().block_on(prepare(
            &art,
            "描述下图片内容，衍生做一个新图",
            &AtomicBool::new(false),
            None,
        ));
        assert_eq!(out.numbers, [1]);
        let img = image::load_from_memory(&STANDARD.decode(&out.jpeg[0]).unwrap()).unwrap();
        println!(
            "JPEG {}x{}, {} bytes",
            img.width(),
            img.height(),
            out.jpeg[0].len()
        );
    }
    #[test]
    fn article_vision_routing() {
        assert!(rejected("The model does not support image inputs"));
        assert!(rejected("ACP agent does not support image input"));
        assert!(!rejected("429 Too many requests"));
        assert!(brief("无法看到原图").is_none());
        assert_eq!(
            brief("看到了。\n**【新图方案】**\n橙色狐狸在绿色雪地放风筝。"),
            Some("橙色狐狸在绿色雪地放风筝。")
        );
        let md = "![图](https://cdn.test/a.webp) ![](http://localhost:123/vault-asset?path=test&token=secret)";
        assert_eq!(
            sources(
                &RssArticle {
                    content_html: Some(md.into()),
                    ..Default::default()
                },
                None
            ),
            ["https://cdn.test/a.webp"]
        );
        assert!(!material(md).contains("secret"));
    }

    #[test]
    fn article_vision_attachments() {
        let folder = tempfile::tempdir().unwrap();
        let note = folder.path().join("clip.md");
        let assets = folder.path().join("assets/post");
        std::fs::create_dir_all(&assets).unwrap();
        std::fs::write(&note, "").unwrap();
        let image = assets.join("img-01.png");
        std::fs::write(&image, "").unwrap();
        let local = |path: &Path| {
            format!(
                "http://127.0.0.1:12345/vault-asset?path={}&token=hidden",
                urlencoding::encode(&path.to_string_lossy())
            )
        };
        let art = RssArticle {
            content_html: Some(format!("![a]({}) ![b]({})", local(&image), local(&note))),
            ..Default::default()
        };
        assert!(sources(&art, None).is_empty());
        assert_eq!(
            sources(&art, Some(&note)),
            [Url::from_file_path(image.canonicalize().unwrap())
                .unwrap()
                .to_string()]
        );
    }
    #[test]
    fn article_vision_webp() {
        let mut bytes = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2200, 120)
            .write_to(&mut bytes, image::ImageFormat::WebP)
            .unwrap();
        let jpg = STANDARD
            .decode(encode(bytes.into_inner()).unwrap())
            .unwrap();
        assert_eq!(image::load_from_memory(&jpg).unwrap().width(), 2048);
        assert!(encode(b"bad gateway".to_vec()).is_err());
    }
}
