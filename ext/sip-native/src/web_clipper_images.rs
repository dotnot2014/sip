//! [INPUT]: markdown 解析图片和外层链接。共享剪藏客户端、下载上限和 GitHub 图像地址规范。
//! [OUTPUT]: 离线回放只保留图片链接。明确的原图优先写入附件。失败时改存缩图。按地址复用结果，保留普通链接和代码。
//! [POS]: 网页提取与扩展 Markdown 共用的离线图片流程。重读剪藏只需本地资源。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    DESKTOP_SAFARI_UA, MAX_CLIP_IMAGES, MAX_IMAGE_BYTES, SipState, guess_image_ext,
    normalize_clip_image_download_url,
};
use markdown::mdast::{Image, Node};
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::Url;
use std::{collections::HashMap, path::Path, sync::Arc, time::Duration};

fn remote(raw: &str) -> Option<Url> {
    let mut url = Url::parse(raw).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    url.set_fragment(None);
    Some(url)
}

// 与 articleImages.ts 的 linkedImageSource 一致。查询串中的图片名不表示链接就是图片。
fn original(link: &str, thumbnail: &str) -> Option<Url> {
    static EXT: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?i)\.(?:png|jpe?g|webp|gif|avif|bmp)$").unwrap());
    static SKIP: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)spacer|pixel|tracking|1x1|favicon|twemoji|emoji/|shields\.io|badgen\.net|\.svg(?:$|\?)").unwrap()
    });
    static AD: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"(?i)(?:^|[./_-])(?:ads?|beacons?|trackers?|doubleclick|googlesyndication|adservice)(?:[./_-]|$)").unwrap()
    });
    let url = remote(link)?;
    (EXT.is_match(url.path())
        && !SKIP.is_match(thumbnail)
        && !SKIP.is_match(url.as_str())
        && !AD.is_match(&format!("{}{}", url.host_str()?, url.path())))
    .then_some(url)
}

async fn download(
    state: &SipState,
    url: &str,
    referer: &str,
    folder: &Path,
    index: usize,
) -> Option<String> {
    download_with_client(&state.http(), url, referer, folder, index).await
}

fn image_target(node: &Node) -> Option<(&Image, Option<Url>)> {
    match node {
        Node::Image(image) => Some((image, None)),
        Node::Link(link) => {
            // 忽略单图外的排版空白和强调。含正文的链接只改内层图片。
            let mut children = &link.children;
            loop {
                let mut visible = children.iter().filter(|node| match node {
                    Node::Break(_) => false,
                    Node::Text(text) => !text
                        .value
                        .trim_matches(|c: char| {
                            c.is_whitespace() || matches!(c, '\u{200b}' | '\u{feff}')
                        })
                        .is_empty(),
                    _ => true,
                });
                let child = visible.next()?;
                if visible.next().is_some() {
                    return None;
                }
                match child {
                    Node::Image(image) => {
                        return Some((image, Some(original(&link.url, &image.url)?)));
                    }
                    Node::Emphasis(_) | Node::Strong(_) => children = child.children()?,
                    _ => return None,
                }
            }
        }
        _ => None,
    }
}

pub(super) async fn localize_markdown_images(
    state: &SipState,
    md: &str,
    referer_url: &str,
    clip_dir: &Path,
    asset_slug: &str,
) -> (String, usize) {
    #[cfg(test)]
    if std::env::var_os("SIP_CLIP_REPLAY").is_some() {
        return (md.to_owned(), 0);
    }
    if !md.contains("![") {
        return (md.to_owned(), 0);
    }
    let Ok(tree) = markdown::to_mdast(md, &markdown::ParseOptions::gfm()) else {
        return (md.to_owned(), 0);
    };
    let folder = clip_dir.join("assets").join(asset_slug);
    let mut saved = 0;
    let mut cached = HashMap::new();
    let mut output = String::with_capacity(md.len());
    let mut cursor = 0;
    let mut stack = vec![&tree];
    while let Some(node) = stack.pop() {
        let Some((image, original)) = image_target(node) else {
            if let Some(children) = node.children() {
                stack.extend(children.iter().rev());
            }
            continue;
        };
        let Some(position) = node.position() else {
            continue;
        };
        let Some(thumbnail) = remote(&image.url) else {
            continue;
        };
        // 每个地址至多请求一次。原图成功就不请求缩图，失败也计入整篇请求限额。
        for candidate in original.iter().chain(std::iter::once(&thumbnail)) {
            let url = normalize_clip_image_download_url(candidate.as_str());
            if !cached.contains_key(&url) && cached.len() < MAX_CLIP_IMAGES {
                let local = download(state, &url, referer_url, &folder, saved + 1).await;
                if local.is_some() {
                    saved += 1;
                }
                cached.insert(url.clone(), local);
            }
            let Some(Some(name)) = cached.get(&url) else {
                continue;
            };
            // 仅替换命中节点，普通外链、代码块和未下载的图片仍保留原文。
            output.push_str(&md[cursor..position.start.offset]);
            let alt = image.alt.replace(']', "&#93;").replace('[', "&#91;");
            output.push_str(&format!("![{alt}](assets/{asset_slug}/{name})"));
            cursor = position.end.offset;
            break;
        }
    }
    output.push_str(&md[cursor..]);
    (output, saved)
}

/// Downloads remote Markdown images concurrently (max 6 in flight) for background patch-in-place.
/// Returns `(remote_url_in_markdown, relative_local_path)` pairs.
pub(super) async fn download_markdown_image_replacements(
    state: &SipState,
    md: &str,
    referer_url: &str,
    clip_dir: &Path,
    asset_slug: &str,
) -> Vec<(String, String)> {
    #[cfg(test)]
    if std::env::var_os("SIP_CLIP_REPLAY").is_some() {
        return Vec::new();
    }
    if !md.contains("![") {
        return Vec::new();
    }
    let Ok(tree) = markdown::to_mdast(md, &markdown::ParseOptions::gfm()) else {
        return Vec::new();
    };

    let mut targets: Vec<(String, String)> = Vec::new(); // (raw_md_url, normalized_download_url)
    let mut seen_norm: HashMap<String, usize> = HashMap::new();
    let mut stack = vec![&tree];
    while let Some(node) = stack.pop() {
        let Some((image, orig)) = image_target(node) else {
            if let Some(children) = node.children() {
                stack.extend(children.iter().rev());
            }
            continue;
        };
        let Some(thumb) = remote(&image.url) else {
            continue;
        };
        let chosen = orig.unwrap_or(thumb);
        let norm = normalize_clip_image_download_url(chosen.as_str());
        if let Some(&idx) = seen_norm.get(&norm) {
            // Still record raw URL alias if identical normalized target appears under another raw URL
            if targets.iter().all(|(r, _)| r != &image.url) {
                let _ = idx;
                targets.push((image.url.clone(), norm));
            }
            continue;
        }
        if seen_norm.len() >= MAX_CLIP_IMAGES {
            break;
        }
        let next_idx = seen_norm.len() + 1;
        seen_norm.insert(norm.clone(), next_idx);
        targets.push((image.url.clone(), norm));
    }
    if seen_norm.is_empty() {
        return Vec::new();
    }

    let folder = clip_dir.join("assets").join(asset_slug);
    let sem = Arc::new(tokio::sync::Semaphore::new(6));
    let mut join_set = tokio::task::JoinSet::new();
    let mut unique_jobs: Vec<(usize, String)> = seen_norm.into_iter().map(|(u, i)| (i, u)).collect();
    unique_jobs.sort_by_key(|(i, _)| *i);

    for (idx, url) in unique_jobs {
        let http = state.http();
        let ref_url = referer_url.to_string();
        let out_dir = folder.clone();
        let permit_sem = Arc::clone(&sem);
        join_set.spawn(async move {
            let Ok(_permit) = permit_sem.acquire_owned().await else {
                return (url, None);
            };
            let local = download_with_client(&http, &url, &ref_url, &out_dir, idx).await;
            (url, local)
        });
    }

    let mut downloaded: HashMap<String, String> = HashMap::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok((url, Some(fname))) = res {
            downloaded.insert(url, format!("assets/{asset_slug}/{fname}"));
        }
    }

    let mut replacements: Vec<(String, String)> = Vec::new();
    for (raw_url, norm_url) in targets {
        if let Some(rel) = downloaded.get(&norm_url) {
            if raw_url != norm_url && replacements.iter().all(|(r, _)| r != &norm_url) {
                replacements.push((norm_url, rel.clone()));
            }
            if replacements.iter().all(|(r, _)| r != &raw_url) {
                replacements.push((raw_url, rel.clone()));
            }
        }
    }
    replacements
}

async fn download_with_client(
    client: &reqwest::Client,
    url: &str,
    referer: &str,
    folder: &Path,
    index: usize,
) -> Option<String> {
    let mut response = client
        .get(url)
        .header("User-Agent", DESKTOP_SAFARI_UA)
        .header("Referer", referer)
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .ok()?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|n| n > MAX_IMAGE_BYTES as u64)
    {
        return None;
    }
    let ct = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_ascii_lowercase);
    if ct
        .as_ref()
        .is_some_and(|s| s.contains("text/html") || s.contains("application/json"))
    {
        return None;
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > MAX_IMAGE_BYTES {
            return None;
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return None;
    }
    let mime = crate::readability::detect_image_mime(ct.as_deref(), &bytes, url)?;
    let ext = if mime == "image/bmp" {
        "bmp"
    } else {
        guess_image_ext(url, Some(mime))
    };
    let name = format!("img-{index:02}.{ext}");
    std::fs::create_dir_all(folder).ok()?;
    std::fs::write(folder.join(&name), bytes).ok()?;
    Some(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_state::make_test_state;
    use std::{fs, sync::Arc};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[test]
    fn only_promotes_direct_article_images() {
        let thumb = "https://example.test/small.png";
        for target in [
            "https://example.test/article?image=large.jpg",
            "https://example.test/ads/ad.jpg",
            "https://user@example.test/chart.png",
            "file:///tmp/chart.png",
            "https://example.test/logo.svg",
        ] {
            assert!(original(target, thumb).is_none());
        }
        assert!(
            original(
                "https://example.test/chart.jpg",
                "https://example.test/emoji/icon.png"
            )
            .is_none()
        );
    }

    #[test]
    fn offline_original_or_thumbnail_does_not_reopen_the_network() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let state = Arc::new(make_test_state(temp.path()));
        let folder = temp.path().join("Web Clips");
        fs::create_dir_all(&folder)?;
        state.rt.block_on(verify(&state, &folder))
    }

    async fn verify(state: &Arc<SipState>, folder: &Path) -> anyhow::Result<()> {
        let server = TcpListener::bind("127.0.0.1:0").await?;
        let base = format!("http://{}", server.local_addr()?);
        let requests = Arc::new(parking_lot::Mutex::new(Vec::<String>::new()));
        let log = requests.clone();
        let serving = tokio::spawn(async move {
            while let Ok((mut client, _)) = server.accept().await {
                let mut buffer = [0u8; 4096];
                let n = client.read(&mut buffer).await.unwrap();
                let path = String::from_utf8_lossy(&buffer[..n])
                    .split_whitespace()
                    .nth(1)
                    .unwrap()
                    .to_string();
                log.lock().push(path.clone());
                let (mime, data) = match path.as_str() {
                    "/full.png?q=1" => ("image/png", b"\x89PNG\r\n\x1a\noriginal".as_slice()),
                    "/broken.jpg" => ("text/html", b"missing".as_slice()),
                    _ => ("image/png", b"\x89PNG\r\n\x1a\nthumb".as_slice()),
                };
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    data.len()
                );
                client.write_all(head.as_bytes()).await.unwrap();
                client.write_all(data).await.unwrap();
            }
        });
        let md = format!(
            "正文
[![图一]({base}/small.png)]({base}/full.png?q=1)

[ **![加粗]({base}/small.png)** ]({base}/full.png?q=1#part)

[![图二]({base}/small.png)]({base}/broken.jpg)

[![重复]({base}/small.png)]({base}/broken.jpg)

[![来源]({base}/small.png)]({base}/story?ref=.png)

![普通]({base}/regular.png)

例子 `![示例]({base}/code.png)`

```md
[![代码]({base}/code.png)]({base}/code.jpg)
```
"
        );
        let (local, count) = localize_markdown_images(state, &md, &base, folder, "fixture").await;
        serving.abort();
        let _ = serving.await;
        assert_eq!(
            requests.lock().as_slice(),
            ["/full.png?q=1", "/broken.jpg", "/small.png", "/regular.png"]
        );
        assert_eq!(count, 3);
        assert!(local.contains("正文\n![图一](assets/fixture/img-01.png)"));
        assert!(local.contains("![加粗](assets/fixture/img-01.png)"));
        assert!(local.contains("![图二](assets/fixture/img-02.png)"));
        assert!(local.contains("![重复](assets/fixture/img-02.png)"));
        assert!(local.contains(&format!(
            "[![来源](assets/fixture/img-02.png)]({base}/story?ref=.png)"
        )));
        assert!(local.contains("![普通](assets/fixture/img-03.png)"));
        assert!(local.contains(&format!("[![代码]({base}/code.png)]({base}/code.jpg)")));
        assert!(!local.contains("/full.png") && !local.contains("/broken.jpg"));
        assert!(fs::read(folder.join("assets/fixture/img-01.png"))?.ends_with(b"original"));
        assert!(fs::read(folder.join("assets/fixture/img-02.png"))?.ends_with(b"thumb"));
        let path = folder.join("chart.md");
        fs::write(&path, &local)?;
        let (_, _, article) = super::super::index_clip(state, folder, false, &path)?;
        let body = article.content_html.unwrap();
        assert!(body.contains("/vault-asset?") && body.contains("img-01.png"));
        assert!(!body.contains("/full.png") && !body.contains("/broken.jpg"));
        Ok(())
    }
}
