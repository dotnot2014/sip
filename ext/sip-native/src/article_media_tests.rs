//! [INPUT]: 合成 RSS、Atom、HTML 与临时书库。
//! [OUTPUT]: 通过回环服务器验证预览、正文视频、附件优先级与响应式图片。核对预览缓存和订阅库只补齐原文缺失的媒体。
//! [POS]: 串联 rss_api、readability 和 web_clipper。无需外部网页。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::{readability, rss_api::parse_feed_xml, rss_db::RssArticle};

const PAGE: &str = "https://example.test/notes/reading";
const VIDEO: &str = r#"<video poster="/covers/page.jpg" src="blob:https://example.test/abc">
<source src="file:///tmp/demo.mp4"><source type="audio/mpeg" src="audio.mp3">
<source type="video/mp4" src="../demo.mp4?x=1&amp;y=2"><source src="second.webm"></video>"#;

fn articles(xml: &str) -> Vec<RssArticle> {
    parse_feed_xml("local", "https://example.test/rss/feed.xml", "Read", xml)
        .unwrap()
        .2
}

#[test]
fn rss_resolves_the_first_playable_video_and_keeps_the_description() {
    let feed = format!(
        r#"<rss xmlns:content="urn:content"><channel><item>
        <title>Reading notes</title><link>{PAGE}</link>
        <description>Two classmates made very different observations during the same reading.</description>
        <content:encoded><![CDATA[{VIDEO}]]></content:encoded>
        </item></channel></rss>"#
    );
    let article = articles(&feed).remove(0);
    assert_eq!(
        article.video_url.as_deref(),
        Some("https://example.test/demo.mp4?x=1&y=2")
    );
    assert_eq!(
        article.image.as_deref(),
        Some("https://example.test/covers/page.jpg")
    );
    assert!(article.content_html.unwrap().contains("Two classmates"));
}

#[test]
fn attachments_keep_audio_and_dont_confuse_video_with_cover() {
    let feed = r#"<rss xmlns:media="http://search.yahoo.com/mrss/"><channel>
      <item><title>Video</title>
        <enclosure type="video/mp4" url="javascript:alert(1)"/>
        <enclosure type="video/mp4" url="movie.mp4?download=1"/>
        <enclosure type="audio/mpeg" url="https://cdn.test/a.mp3"/>
        <media:content url="https://cdn.test/other.webm" medium="video"/>
        <media:thumbnail url="https://cdn.test/f.jpg"/>
      </item>
      <item><title>Only media</title><media:content medium="video" url="https://cdn.test/clip.webm"/></item>
      <item><title>Invalid</title><enclosure type="video/mp4" url="data:video/mp4;base64,ABCD"/>
      <description><![CDATA[<video src="cover.jpg"></video>]]></description></item>
    </channel></rss>"#;
    let items = articles(feed);
    assert_eq!(
        items[0].video_url.as_deref(),
        Some("https://example.test/rss/movie.mp4?download=1")
    );
    assert_eq!(
        items[0].audio_url.as_deref(),
        Some("https://cdn.test/a.mp3")
    );
    assert_eq!(items[0].image.as_deref(), Some("https://cdn.test/f.jpg"));
    assert_eq!(
        items[1].video_url.as_deref(),
        Some("https://cdn.test/clip.webm")
    );
    assert!(items[1].image.is_none() && items[2].video_url.is_none());
}

#[test]
fn atom_enclosure_precedes_embedded_video_and_youtube_is_unchanged() {
    let feed = r#"<feed xmlns="http://www.w3.org/2005/Atom">
      <entry><title>First</title><link href="https://example.test/notes/read"/>
        <link rel="enclosure" href="//cdn.test/v?id=10" type="video/mp4"/>
        <content type="html">&lt;video src="/another.mp4"&gt;&lt;/video&gt;</content>
      </entry>
      <entry><title>Second</title><link href="https://youtu.be/example"/>
        <link rel="enclosure" href="https://cdn.test/v.mp4" type="video/mp4"/></entry>
    </feed>"#;
    let items = articles(feed);
    assert_eq!(
        items[0].video_url.as_deref(),
        Some("https://cdn.test/v?id=10")
    );
    assert_eq!(
        items[1].video_url.as_deref(),
        Some("https://youtu.be/example")
    );
}

fn page() -> String {
    format!(
        r#"<html><head><title>Notes on observation</title></head><body>
        <nav><video src="advert.mp4"></video></nav>
        <article><h1>Reading</h1><p>{}</p>{VIDEO}
        <figure><img width="640" src="/small.jpg" srcset="/small.jpg 320w, /sharp.jpg 1600w, /poster.jpg 5000w"></figure>
        </article></body></html>"#,
        "Careful observation is central to understanding these two descriptions. ".repeat(10)
    )
}

#[test]
fn extraction_keeps_the_article_video_before_the_readability_pass() {
    let article = readability::extract_from_html(&page(), PAGE).unwrap();
    let md = readability::build_obsidian_clipper_markdown(&article, &article.content_markdown, &[]);
    assert!(
        md.contains("video: \"https://example.test/demo.mp4?x=1&y=2\""),
        "{md}"
    );
    assert!(md.contains("cover: \"https://example.test/covers/page.jpg\""));
    assert!(md.contains("https://example.test/sharp.jpg"));
    assert!(!md.contains("advert.mp4"));
}

#[test]
fn html_video_without_prose_remains_playable() {
    let html = "<article><video poster='t.jpg' controls src='m.mp4'></video></article>";
    let article = readability::extract_from_html(html, PAGE).unwrap();
    assert_eq!(
        article.video_url.as_deref(),
        Some("https://example.test/notes/m.mp4")
    );
    assert!(article.fulltext_body().is_none());
}

#[test]
fn srcset_upgrade_keeps_icons_and_skips_invalid_or_mixed_candidates() {
    let feed = r#"<rss><channel><item><link>https://example.test/notes/post</link>
      <description><![CDATA[
        <img src="tiny.jpg" data-srcset="tiny.jpg 1x, sharp.jpg 2x, wall.jpg 4x">
        <img width="24" src="icon.jpg" srcset="icon.jpg 1x, icon-big.jpg 2x">
        <img src="original.jpg" srcset="small.jpg 240w, huge.jpg 2x">
        <img src="original.jpg" srcset="file:///tmp/x.jpg 2x, data:image/png;base64,AAAA 3x">
      ]]></description></item></channel></rss>"#;
    let item = articles(feed).remove(0);
    let html = item.content_html.unwrap();
    let doc = dom_query::Document::from(html.as_str());
    let urls: Vec<_> = doc
        .select("img")
        .iter()
        .map(|img| img.attr("src").unwrap().to_string())
        .collect();
    assert_eq!(
        urls,
        [
            "https://example.test/notes/sharp.jpg",
            "icon.jpg",
            "original.jpg",
            "original.jpg"
        ]
    );
    assert_eq!(
        item.image.as_deref(),
        Some("https://example.test/notes/sharp.jpg")
    );
}

#[test]
fn fulltext_preserves_source_metadata_and_checks_both_identity_fields() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(dir.path());
    let mut item = articles(&format!("<rss><channel><item><title>Original</title><link>{PAGE}</link><description>Original notes</description></item></channel></rss>")).remove(0);
    let mut article = readability::extract_from_html(&page(), PAGE)?;
    article.text_content.clear();
    article.content_html.clear();
    for (i, origin, requested, existing, expected) in [
        (0, "personal", PAGE, None, article.video_url.clone()),
        (
            1,
            "qiaomu",
            PAGE,
            Some("https://cdn.test/existing.mov"),
            Some("https://cdn.test/existing.mov".into()),
        ),
        (2, "newsletter_pool", PAGE, None, article.video_url.clone()),
        (3, "personal", "https://example.test/other", None, None),
        (4, "social", PAGE, None, None),
        (5, "obsidian", PAGE, None, None),
    ] {
        item.id = format!("case-{i}");
        item.origin = origin.into();
        item.video_url = existing.map(String::from);
        item.image = existing.map(|_| "https://cdn.test/old-cover.jpg".into());
        state.cache_preview_article(item.clone());
        {
            let mut db = state.rss_db.lock();
            db.upsert_articles(std::slice::from_ref(&item))?;
            db.update_article_fulltext(&item.id, requested, &article)?;
        }
        state.update_preview_fulltext(&item.id, requested, &article);
        for saved in [
            state.rss_read().get_article(&item.id)?.unwrap(),
            state.get_preview_article(&item.id).unwrap(),
        ] {
            assert_eq!(saved.video_url, expected, "{i}");
            assert_eq!(saved.content_html, item.content_html);
            let cover = if expected.is_some() {
                item.image.clone().or_else(|| article.lead_image.clone())
            } else {
                None
            };
            assert_eq!(saved.image, cover);
        }
    }
    Ok(())
}

#[test]
fn local_web_preview_exposes_the_player_and_poster() -> anyhow::Result<()> {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        sync::Arc,
    };
    let dir = tempfile::tempdir()?;
    let state = Arc::new(crate::test_state::make_test_state(dir.path()));
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let origin = format!("http://{}", listener.local_addr()?);
    let serve = std::thread::spawn(move || -> std::io::Result<()> {
        let (mut stream, _) = listener.accept()?;
        let mut buf = [0; 4096];
        assert!(stream.read(&mut buf)? > 0);
        let html = page();
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
            html.len()
        )?;
        Ok(())
    });
    let reply = state.rt.block_on(crate::web_clipper::preview_web_article(
        &state,
        &format!("{origin}/notes/reading"),
    ))?;
    serve.join().unwrap()?;
    let item = &reply["article"];
    assert_eq!(item["videoUrl"], format!("{origin}/demo.mp4?x=1&y=2"));
    assert_eq!(item["image"], format!("{origin}/covers/page.jpg"));
    let cached = state
        .get_preview_article(item["id"].as_str().unwrap())
        .unwrap();
    assert_eq!(cached.video_url.as_deref(), item["videoUrl"].as_str());
    Ok(())
}

#[test]
fn old_articles_restore_only_the_matching_video_without_writing_history() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let state = crate::test_state::make_test_state(dir.path());
    let origin = format!(
        "<rss><channel><item><title>Notes</title><link>{PAGE}</link></item></channel></rss>"
    );
    let mut item = articles(&origin).remove(0);
    let unrelated = r#"<img src="https://cdn.test/unrelated.jpg">"#;
    let no_poster = format!("{unrelated}<video src='video.mp4'></video>");
    let html = format!("{unrelated}{VIDEO}");
    for (i, origin, source, video, expected, cover) in [
        (
            0,
            "personal",
            html.as_str(),
            None,
            Some("https://example.test/demo.mp4?x=1&y=2"),
            Some("https://example.test/covers/page.jpg"),
        ),
        (
            1,
            "qiaomu",
            &no_poster,
            None,
            Some("https://example.test/notes/video.mp4"),
            None,
        ),
        (
            2,
            "personal",
            &html,
            Some("https://cdn.test/existing.mp4"),
            Some("https://cdn.test/existing.mp4"),
            None,
        ),
        (3, "social", &html, None, None, None),
        (
            4,
            "newsletter_pool",
            &html,
            Some("https://example.test/demo.mp4?x=1&y=2"),
            Some("https://example.test/demo.mp4?x=1&y=2"),
            Some("https://example.test/covers/page.jpg"),
        ),
    ] {
        item.id = format!("old-{i}");
        item.origin = origin.into();
        item.content_html = Some(source.into());
        item.video_url = video.map(String::from);
        let mut db = state.rss_db.lock();
        db.upsert_articles(std::slice::from_ref(&item))?;
        let read = db.get_article(&item.id)?.unwrap();
        assert_eq!(read.video_url.as_deref(), expected);
        assert_eq!(read.image.as_deref(), cover);
        assert_eq!(read.content_html, item.content_html);
        let stored: Option<String> = db.conn().query_row(
            "SELECT video_url FROM articles WHERE id=?1",
            [&item.id],
            |row| row.get(0),
        )?;
        assert_eq!(stored, item.video_url);
    }
    let feed = format!(
        "<rss><channel><item><link>{PAGE}</link><description><![CDATA[{no_poster}]]></description></item></channel></rss>"
    );
    assert!(articles(&feed)[0].image.is_none());
    Ok(())
}
