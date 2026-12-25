//! [INPUT]: 临时 Sip 书库、独立 Markdown 副本和合成浏览器划线。
//! [OUTPUT]: 验证同时保存批注与媒体。覆盖跨书库复习、重复原句定位、旧块兼容和外部编辑。
//! [POS]: 通过真实索引与写回入口检验管理块。测试不读取日常数据。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use crate::{browser_reading, knowledge, learning_assistant, test_state::make_test_state};

#[test]
fn legacy_fields_and_bad_layout_remain_readable() {
    let raw = r#"
> 整篇笔记：这是一篇长文
- 「「引文」」 <!-- sip-id:test1 color:sky -->
  - 批注：译文：这不是译文
- 「"quoted"」 <!-- sip-id:test2 -->
  - 译文：第二条译文
  <!-- sip-layout-v1:{bad} -->
"#;
    let (note, items) = managed_highlights::parse(raw, "", "doc", "", "", "", 1);
    assert_eq!(note.as_deref(), Some("这是一篇长文"));
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].quote_orig, "「引文」");
    assert!(items[0].quote_zh.is_empty());
    assert_eq!(items[0].note, "译文：这不是译文");
    assert_eq!(items[0].color, "sky");
    assert_eq!(items[1].quote_orig, "\"quoted\"");
    assert_eq!(items[1].quote_zh, "第二条译文");
    assert!(items[1].note.is_empty());
}

#[test]
fn only_standalone_markers_delimit_a_managed_block() {
    let prose = "例子：<!-- sip:highlights:start --> 和 <!-- sip:highlights:end -->。";
    let raw = format!(
        "{prose}\r\n\r\n<!-- sip:highlights:start -->\r\n- 「引文」 <!-- sip-id:a -->\r\n  - 批注：举例 <!-- sip:highlights:end -->\r\n<!-- sip:highlights:end -->\r\n后记"
    );
    let (body, block) = strip_managed_block(&raw);
    assert_eq!(body, format!("{prose}\n\n后记"));
    assert!(
        block
            .unwrap()
            .contains("批注：举例 <!-- sip:highlights:end -->")
    );
}

fn index(state: &SipState, file: &Path) -> Result<String> {
    let folder = file.parent().unwrap().to_str().unwrap();
    let source = state.rss_db.lock().upsert_obsidian_source(
        "剪藏",
        folder,
        folder,
        false,
        "managed_block",
    )?;
    index_single_markdown_file(state, &source, file)?.ok_or_else(|| anyhow!("未索引剪藏"))
}

#[test]
fn concurrent_clip_media_and_annotation_keep_both_edits() -> Result<()> {
    let root = tempfile::tempdir()?;
    let state = make_test_state(&root.path().join("library"));
    let clip = root.path().join("review.md");
    let url = "https://example.invalid/clip";
    let raw = format!("---\ntitle: 观察记录\nsource: {url}\ncustom: keep\n---\n\n我的原文。\n");
    std::fs::write(&clip, &raw)?;
    let id = index(&state, &clip)?;
    let linked = knowledge::add_highlight(
        &state,
        &json!({
            "sourceUrl":url, "externalId":"ext-hl:concurrent-clip",
            "quoteOrig":"我的原文。", "note":"关注例外", "quoteZh":"我的译文。"
        }),
    )?;
    assert_eq!(linked["highlight"]["sourceId"], id);
    let media = crate::readability::extract_from_html(
        r#"<article><video src="/film.mp4" poster="/cover.jpg"></video></article>"#,
        url,
    )?;
    // 从同一份无标注的文件起跑。两种写入顺序都必须保留另一次修改。
    for _ in 0..8 {
        std::fs::write(&clip, &raw)?;
        let start = std::sync::Barrier::new(2);
        std::thread::scope(|scope| -> Result<()> {
            let other = scope.spawn(|| {
                start.wait();
                backfill_clip_media(&clip, &media)
            });
            start.wait();
            writeback_article_to_obsidian(&state, &id)?;
            other.join().unwrap()?;
            Ok(())
        })?;
        let saved = std::fs::read_to_string(&clip)?;
        assert!(saved.contains("custom: keep") && saved.contains("我的原文。"));
        assert!(saved.contains("关注例外") && saved.contains("我的译文。"));
        assert_eq!(saved.matches("https://example.invalid/film.mp4").count(), 1);
        assert_eq!(saved.matches("https://example.invalid/cover.jpg").count(), 1);
    }
    Ok(())
}

#[test]
fn copied_markdown_rebuilds_bilingual_practice_for_both_occurrences() -> Result<()> {
    let root = tempfile::tempdir()?;
    let first = make_test_state(&root.path().join("library-a"));
    let second = make_test_state(&root.path().join("library-b"));
    let clip = root.path().join("clips").join("reading.md");
    let copy = root.path().join("copies").join("copy.md");
    std::fs::create_dir_all(clip.parent().unwrap())?;
    std::fs::create_dir_all(copy.parent().unwrap())?;
    let url = "https://example.invalid/study";
    let quote = "「\"A clear record\nmakes the change easier to follow.\"」";
    let raw = format!(
        "---\ntitle: 阅读随笔\nsource: {url}\ncustom: keep\n---\n\n## 读者自己的小节\n\n前言：{quote} 这是第一处。\n\n附录：{quote} 这是第二处。\n"
    );
    std::fs::write(&clip, &raw)?;
    let first_id = index(&first, &clip)?;
    let save = |prefix: &str, note: &str, zh: &str, color: &str| -> Result<String> {
        let h = knowledge::add_highlight(
            &first,
            &json!({
                "sourceUrl": url, "quoteOrig":quote, "note":note, "quoteZh":zh, "color":color,
                "externalId":format!("ext-hl:{prefix}"),
                "anchorJson": json!({
                    "quote": {"exact":quote, "prefix":prefix},
                    "sentence":"PRIVATE_BROWSER_SENTENCE", "internal":"PRIVATE_BROWSER_VALUE"
                }).to_string(),
            }),
        )?;
        Ok(h["highlight"]["id"].as_str().unwrap().to_owned())
    };
    let first_note = "回想最初的判断。\n\n第二天再看。";
    let other_note = "附录批注：A & B < C";
    let initial = "原来的译文。";
    let translation = "记录清晰，\n就容易看出变化。";
    let other_translation = "保留文字 <!-- sip:highlights:end -->\n- 批注：这仍然是译文。";
    let a = save("前言：", first_note, initial, "green")?;
    let b = save("附录：", other_note, other_translation, "sky")?;
    let stale = std::fs::read_to_string(&clip)?;
    assert!(matches!(
        browser_reading::update_translation(&first, &a, initial, translation)?,
        browser_reading::TranslationUpdate::Saved(_)
    ));
    let md = std::fs::read_to_string(&clip)?;
    assert!(md.contains("custom: keep"));
    assert!(md.contains("## 读者自己的小节"));
    assert!(md.contains("  - 批注：回想最初的判断。  第二天再看。"));
    assert!(md.contains("  - 译文：记录清晰， 就容易看出变化。"));
    assert!(!md.contains(initial));
    assert!(!md.contains("PRIVATE_BROWSER"));
    assert!(!md.contains("ext-hl:"));
    assert_eq!(md.matches("<!-- sip:highlights:end -->").count(), 1);

    // 只拷贝 Markdown，第二个库不访问原数据库。按真实助理练习顺序核对两条。
    std::fs::copy(&clip, &copy)?;
    let second_id = index(&second, &copy)?;
    assert_ne!(second_id, first_id);
    assert_eq!(second.rss_read().count_highlights()?, 2);
    for (id, other, note, zh, color, prefix) in [
        (&a, &b, first_note, translation, "emerald", "前言："),
        (&b, &a, other_note, other_translation, "sky", "附录："),
    ] {
        let payload = json!({"excludeKey":format!("highlight:{other}")});
        let step = &learning_assistant::highlight_practice(&second, &payload)?["nextStep"];
        assert_eq!(step["targetId"], *id);
        assert_eq!(step["recallAnswer"], quote);
        assert_eq!(step["recallAnswerZh"], zh);
        assert_eq!(step["recallNote"], note);
        assert_eq!(step["revisitId"], second_id);
        let stored = second.rss_read().get_highlight(id)?.unwrap();
        assert_eq!(stored.external_id, format!("obs_managed:{id}"));
        assert_eq!(stored.color, color);
        let anchor: Value = serde_json::from_str(&stored.anchor_json)?;
        assert!(
            anchor["quote"]["prefix"]
                .as_str()
                .unwrap()
                .ends_with(prefix)
        );
        assert!(matches!(
            browser_reading::update_translation(&second, id, zh, "不写入")?,
            browser_reading::TranslationUpdate::Missing
        ));
    }
    assert!(!writeback_article_to_obsidian(&second, &second_id)?);
    assert_eq!(std::fs::read_to_string(&copy)?, md);

    // 手改旧卡片的批注和颜色，再扫描不能把原库的新译文回滚。
    let edited = stale
        .replace("回想最初的判断。  第二天再看。", "在文稿中改过的笔记")
        .replace("color:emerald", "color:rose");
    std::fs::write(&clip, edited)?;
    index(&first, &clip)?;
    let current = first.rss_read().get_highlight(&a)?.unwrap();
    assert_eq!(current.note, "在文稿中改过的笔记");
    assert_eq!(current.color, "rose");
    assert_eq!(current.quote_orig, quote);
    assert_eq!(current.quote_zh, translation);
    assert!(current.anchor_json.contains("PRIVATE_BROWSER_SENTENCE"));

    // 旧客户端写回的块没有译文行。重扫保留译文与原顺序，刷新后仍是两条。
    let legacy = md
        .lines()
        .filter(|line| !line.starts_with("  - 译文：") && !line.contains("sip-layout-v1:"))
        .collect::<Vec<_>>()
        .join("\n");
    std::fs::write(&copy, legacy)?;
    index(&second, &copy)?;
    let preserved = second.rss_read().get_highlight(&a)?.unwrap();
    assert_eq!(preserved.quote_zh, translation);
    assert_eq!(preserved.note, first_note);
    assert_eq!(preserved.quote_orig, quote);
    assert_eq!(second.rss_read().count_highlights()?, 2);
    Ok(())
}
