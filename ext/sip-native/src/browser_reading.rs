//! [INPUT]: 扩展提供网页地址、划线锚点、新旧译文和剪藏后的文章编号。
//! [OUTPUT]: 按网址索引预选后核实路径和查询串。把网页划线和同源剪藏双向关联。按保存位置去重。按旧译原值更新同一条划线。返回继续阅读的目标。测试从隔离 Chromium 保存划线。核对快照逐篇回执、短片段和代码落盘。核对旧网页恢复、重复剪藏补视频、指定练习与继续阅读的顺序。助理按编号回查原句、译文和批注。
//! [POS]: knowledge 与 web_clipper 共用的阅读定位逻辑。链接匹配与划线写入共用数据库锁。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    knowledge::normalize_match_url,
    rss_db::{HighlightItem, RssDb},
    state::SipState,
};
use anyhow::{Result, ensure};
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

/// 按浏览器和知识库共用的地址规则匹配。SQL 只预筛路径，保留查询串和路径大小写。
pub(crate) fn saved_articles(db: &RssDb, url: &str) -> Result<Vec<(String, Option<String>)>> {
    let target = normalize_match_url(url);
    let prefix = target.split('?').next().unwrap_or_default();
    let mut stmt = db.conn().prepare(
        "SELECT a.id, a.link, m.local_path FROM articles a
         LEFT JOIN article_meta m ON m.article_id = a.id
         WHERE a.origin = 'obsidian' AND substr(a.link, 1, length(?1)) = ?1 COLLATE NOCASE
         ORDER BY a.fetched_at DESC, a.rowid DESC",
    )?;
    let mut rows = stmt.query([prefix])?;
    let mut matches = Vec::new();
    while let Some(row) = rows.next()? {
        if normalize_match_url(&row.get::<_, String>(1)?) == target {
            matches.push((row.get(0)?, row.get(2)?));
        }
    }
    Ok(matches)
}

/// 先剪藏、后划线。从本地正文找来源，无需再次请求原网站。
pub(crate) fn link_and_find_duplicate(
    db: &RssDb,
    item: &mut HighlightItem,
) -> Result<Option<HighlightItem>> {
    if !item.external_id.starts_with("ext-hl:") || item.source_url.is_empty() {
        return Ok(None);
    }
    let target = normalize_match_url(&item.source_url);
    let mut stmt = db.conn().prepare(
        "SELECT id,source_url FROM highlights WHERE external_id=?1 AND deleted_at IS NULL AND quote_orig=?2"
    )?;
    let existing = stmt.query_map(params![item.external_id, item.quote_orig], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for row in existing {
        let (id, url) = row?;
        if normalize_match_url(&url) == target {
            return db.get_highlight(&id);
        }
    }
    if item.source_kind != "article" || !item.source_id.is_empty() || target.is_empty() {
        return Ok(None);
    }
    if let Some((id, _)) = saved_articles(db, &item.source_url)?.into_iter().next() {
        item.source_kind = "obsidian".into();
        item.source_id = id;
    }
    Ok(None)
}

pub(crate) enum TranslationUpdate {
    Saved(Box<HighlightItem>),
    Missing,
    Changed,
}

/// 旧卡片只能替换自己读到的译文。同一事务读取回执，重试相同译文时不再写入。
pub(crate) fn update_translation(
    state: &SipState,
    id: &str,
    previous: &str,
    translation: &str,
) -> Result<TranslationUpdate> {
    ensure!(!translation.trim().is_empty(), "译文不能为空");
    let (changed, item) = {
        let db = state.rss_db.lock();
        let tx = db.conn().unchecked_transaction()?;
        let changed = tx.execute(
            "UPDATE highlights SET quote_zh=?3
             WHERE id=?1 AND deleted_at IS NULL AND external_id GLOB 'ext-hl:*'
             AND quote_zh=?2 AND quote_zh<>?3",
            params![id, previous, translation],
        )?;
        let item = db.get_highlight(id)?;
        tx.commit()?;
        (changed, item)
    };
    let Some(item) = item.filter(|h| h.external_id.starts_with("ext-hl:")) else {
        return Ok(TranslationUpdate::Missing);
    };
    if item.quote_zh != translation {
        return Ok(TranslationUpdate::Changed);
    }
    if changed > 0 && !item.source_id.is_empty() {
        let _ = crate::obsidian_source::writeback_article_to_obsidian(state, &item.source_id);
    }
    Ok(TranslationUpdate::Saved(Box::new(item)))
}

// 网址索引只缩小路径范围。完整地址核对保留路径大小写和查询串，忽略片段。
pub(crate) fn page_highlight_ids(db: &RssDb, url: &str, limit: usize) -> Result<Vec<String>> {
    let target = normalize_match_url(url);
    if target.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let prefix = target.split('?').next().unwrap_or_default();
    let mut stmt = db.conn().prepare_cached(
        "SELECT id, source_url FROM highlights
         WHERE deleted_at IS NULL AND source_url<>''
           AND ltrim(source_url,char(9,10,11,12,13,32)) COLLATE NOCASE BETWEEN ?1 AND ?2
         ORDER BY created_at DESC, rowid DESC",
    )?;
    let mut rows = stmt.query(params![prefix, format!("{prefix}{}", char::MAX)])?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next()? {
        if normalize_match_url(&row.get::<_, String>(1)?) == target {
            ids.push(row.get(0)?);
            if ids.len() == limit {
                break;
            }
        }
    }
    Ok(ids)
}

/// 先划线、后剪藏。只认领该地址下尚未关联文章的浏览器划线，保留颜色、笔记和原编号。
pub(crate) fn attach_saved_highlights(db: &RssDb, url: &str, article_id: &str) -> Result<usize> {
    if article_id.is_empty() {
        return Ok(0);
    }
    // 网页回显有数量上限，剪藏要带上该页的全部划线。
    let ids = page_highlight_ids(db, url, usize::MAX)?;
    let mut count = 0;
    for id in ids {
        count += db.conn().execute(
            "UPDATE highlights SET source_id=?1,source_kind='obsidian'
             WHERE id=?2 AND source_id='' AND source_kind='article'
             AND deleted_at IS NULL AND external_id GLOB 'ext-hl:*'",
            params![article_id, id],
        )?;
    }
    Ok(count)
}

/// 打开已保存的那一篇。回执只含真实文章编号，原网页切换不会改变目标。
pub(crate) fn reading_target(state: &SipState, id: &str) -> Result<Value> {
    ensure!(!id.is_empty(), "尚未取得剪藏编号");
    let db = state.rss_read();
    let article = db
        .get_article(id)?
        .filter(|a| a.origin == "obsidian")
        .ok_or_else(|| anyhow::anyhow!("剪藏已移除，请重新剪藏"))?;
    let last: Option<String> = db
        .conn()
        .query_row(
            "SELECT id FROM highlights WHERE source_id=?1 AND deleted_at IS NULL
         AND external_id GLOB 'ext-hl:*' ORDER BY created_at DESC,rowid DESC LIMIT 1",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    Ok(json!({
        "articleId": article.id, "sourceId": article.source_id, "sourceName": article.source_name,
        "title": article.title, "focusHighlightId": last, "openInSip": true,
        "ts": chrono::Utc::now().timestamp_millis()
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{knowledge::add_highlight, test_state::make_test_state};
    #[test]
    fn translation_cannot_modify_a_soft_deleted_browser_highlight() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let saved = add_highlight(
            &state,
            &json!({"quoteOrig":"A private note.", "quoteZh":"旧译", "externalId":"ext-hl:gone"}),
        )?;
        let id = saved["highlight"]["id"].as_str().unwrap();
        state
            .rss_db
            .lock()
            .conn()
            .execute("UPDATE highlights SET deleted_at=1 WHERE id=?1", [id])?;
        for target in ["旧译", "新译"] {
            assert!(matches!(
                update_translation(&state, id, "旧译", target)?,
                TranslationUpdate::Missing
            ));
        }
        let stored: String = state.rss_read().conn().query_row(
            "SELECT quote_zh FROM highlights WHERE id=?1 AND deleted_at=1",
            [id],
            |row| row.get(0),
        )?;
        assert_eq!(stored, "旧译");
        Ok(())
    }

    #[test]
    fn reopens_old_web_highlights_before_limiting_this_page() -> Result<()> {
        use crate::knowledge::list_highlights_by_url;

        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let link = "https://reading.example.invalid/Trail_5%25!?day=Mon&n=2";
        let saved = add_highlight(
            &state,
            &json!({
                "quoteOrig":"Low tide.", "quoteZh":"低潮。", "note":"清晨还是傍晚？",
                "sourceUrl":" HTTPS://READING.EXAMPLE.INVALID/Trail_5%25!/?day=Mon&n=2#first ",
                "externalId":"ext-hl:old"
            }),
        )?;
        let now = saved["highlight"]["createdAt"].as_i64().unwrap();
        // 同一站点的其他页面、不同查询串和已移除划线都不能挤掉旧网页的练习入口。
        state.rss_db.lock().conn().execute(
            "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<670)
             INSERT INTO highlights(id,source_kind,source_url,quote_orig,created_at,deleted_at)
             SELECT 'other-'||n, 'article',
                CASE n%5 WHEN 0 THEN lower(?1) WHEN 1 THEN ?1||'0'
                         WHEN 2 THEN replace(?1,'Trail','trail')
                         WHEN 3 THEN replace(?1,'Mon','mon') ELSE ?1 END,
                'other-'||n, ?2+n, CASE WHEN n%5=4 THEN 1 END FROM seq",
            params![link, now],
        )?;
        let items = list_highlights_by_url(&state, &format!("{link}#other"))?;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, saved["highlight"]["id"]);
        assert_eq!(items[0].quote_zh, "低潮。");
        assert_eq!(items[0].note, "清晨还是傍晚？");
        assert!(list_highlights_by_url(&state, "#no-page")?.is_empty());

        state.rss_db.lock().conn().execute(
            "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<90)
             INSERT INTO highlights(id,source_kind,source_url,quote_orig,created_at)
             SELECT 'page-'||n, 'article', ?1||'#item-'||n, 'item-'||n, ?2+n FROM seq",
            params![link, now],
        )?;
        let newest = list_highlights_by_url(&state, link)?;
        assert_eq!(newest.len(), 80);
        assert_eq!(newest[0].id, "page-90");
        assert_eq!(newest[79].id, "page-11");

        // 原网页划线排在第 91 位。剪藏仍需绑定并保留它，跳过其余非扩展摘录。
        let db = state.rss_db.lock();
        assert_eq!(attach_saved_highlights(&db, link, "document")?, 1);
        let old = db.get_highlight(&items[0].id)?.unwrap();
        assert_eq!(old.source_id, "document");
        assert_eq!(old.quote_zh, "低潮。");
        Ok(())
    }

    #[test]
    fn saved_passage_follows_clipping_in_both_orders() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let mut payload = json!({"sourceKind":"article","sourceUrl":"https://example.org/read#here",
            "quoteOrig":"The same words in a different context.", "note":"我的想法", "color":"green",
            "anchorJson":r#"{"quote":{"prefix":"chapter two","exact":"The same words in a different context."}}"#,
            "externalId":"ext-hl:one"});
        let a = add_highlight(&state, &payload)?["highlight"].clone();
        assert_eq!(a["sourceId"], "");
        payload["note"] = json!("");
        let repeated = add_highlight(&state, &payload)?;
        assert_eq!(repeated["highlight"]["id"], a["id"]);
        assert_eq!(repeated["highlight"]["note"], "我的想法");
        {
            let db = state.rss_db.lock();
            db.conn().execute(
                "INSERT INTO articles (id, source_id, source_name, origin, title, link)
                VALUES ('web-1','clip','浏览器','obsidian','Reading','https://example.org/read')",
                [],
            )?;
            assert_eq!(
                attach_saved_highlights(&db, "https://example.org/Read", "wrong")?,
                0
            );
            assert_eq!(
                attach_saved_highlights(&db, "https://example.org/read/", "web-1")?,
                1
            );
            assert_eq!(
                attach_saved_highlights(&db, "https://example.org/read", "web-1")?,
                0
            );
            let saved = db.get_highlight(a["id"].as_str().unwrap())?.unwrap();
            assert_eq!(saved.source_id, "web-1");
            assert_eq!(saved.color, "emerald");
            assert_eq!(saved.anchor_json, payload["anchorJson"]);
        }
        payload["externalId"] = json!("ext-hl:two");
        let b = add_highlight(&state, &payload)?["highlight"].clone();
        assert_ne!(a["id"], b["id"]);
        assert_eq!(b["sourceId"], "web-1");
        assert_eq!(b["sourceKind"], "obsidian");
        assert_eq!(
            reading_target(&state, "web-1")?["focusHighlightId"],
            b["id"]
        );
        assert!(reading_target(&state, "missing").is_err());
        Ok(())
    }
}

#[cfg(test)]
mod integration {
    use super::*;
    use crate::{mcp_server, test_state::make_test_state, web_clipper};
    use std::{fs, process::Command, sync::Arc, time::Duration};

    // -- 服务端口、剪藏到达队列与文件监听器都是进程级资源，单独运行这一条。 --
    #[test]
    fn extension_clip_roundtrip() -> Result<()> {
        const CHILD: &str = "SIP_TEST_ISOLATED_CLIP";
        if std::env::var_os(CHILD).is_none() {
            let dir = tempfile::tempdir()?;
            let data = dir.path().join("Sip");
            let status = Command::new(std::env::current_exe()?)
                .args([
                    "--exact",
                    "browser_reading::integration::extension_clip_roundtrip",
                    "--nocapture",
                ])
                .env(CHILD, "1")
                .env("SIP_DATA_DIR", &data)
                .env("SUBCAST_DATA_DIR", dir.path().join("Subcast"))
                .env("SIP_USE_KEYCHAIN", "false")
                .status()?;
            ensure!(
                status.success() && data.join("sip-rss.db").exists(),
                "独立剪藏回归未通过"
            );
            return Ok(());
        }

        let data = std::path::PathBuf::from(std::env::var_os("SIP_DATA_DIR").unwrap());
        ensure!(!data.exists(), "测试目录必须独立且为空");
        let state = Arc::new(make_test_state(&data));
        let folder = data.join("Web Clips");
        let mounted = web_clipper::set_clip_folder(&state, folder.to_str().unwrap())?;
        assert_eq!(mounted["isDefault"], false);
        let (actual, default) = web_clipper::resolve_clip_folder(&state);
        assert!(!default);
        assert_eq!(actual.canonicalize()?, folder.canonicalize()?);

        mcp_server::start_mcp_server(state.clone());
        let server = mcp_server::get_mcp_info().expect("启动临时回环服务");
        let browser_step = std::env::var_os("SIP_MV3_E2E_PYTHON")
            .map(|python| verify_browser(&state, &server, &folder, python))
            .transpose()?;
        state.rt.block_on(async {
            let client = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(15)).build()?;
            let base = format!("http://127.0.0.1:{}", server.port);
            let post = async |path: &str, body: &Value| -> Result<Value> {
                let res = client.post(format!("{base}/api/{path}"))
                    .bearer_auth(&server.token).header("X-Sip-Extension", "1")
                    .json(body).send().await?;
                let status = res.status();
                let value: Value = res.json().await?;
                ensure!(status.is_success() && value["ok"] == true, "{path}: {status} {}", value["error"]);
                Ok(value)
            };

            let short = json!({
                "url":"https://reading.example.invalid/Short", "clipScope":"article",
                "html":"<p>只留这句。</p><pre><code>a\n    b</code></pre><script>bad()</script>",
                "author":"小乔", "published":"2026-11-30", "openInSip":false
            });
            let receipt = post("clip/ingest", &short).await?;
            let saved = fs::read_to_string(receipt["filePath"].as_str().unwrap())?;
            assert!(saved.contains("只留这句。") && saved.contains("a\n    b") && !saved.contains("bad()"));
            assert!(saved.contains("小乔") && saved.contains("published: \"2026-11-30\""));
            web_clipper::take_pending_clip_arrival();

            let passage = "「A precise observation makes a better reading note.」";
            let markup = format!("<html><head><title>Field notes</title></head><body><article><h1>Field notes</h1><p>{passage}</p><p>{}</p></article></body></html>",
                "A reader can revisit the original passage, follow the reasoning and revise a question after a second reading. ".repeat(8));
            let url = "https://reading.example.invalid/First";
            let document = json!({"url":url, "title":"Field notes", "html":markup, "author":"River",
                "siteName":"Example Review", "excerpt":"Close reading", "openInSip":false});
            let mut highlight = json!({
                "type":"SIP_HIGHLIGHT_ADD", "sourceKind":"article",
                "sourceUrl":format!("{url}#essay"), "sourceTitle":"Field notes",
                "sourceAuthor":"reading.example.invalid", "quoteOrig":passage,
                "quoteZh":"细致的观察让阅读笔记更有用。", "color":"green",
                "note":"先记下我的问题", "tags":["双语摘录"], "externalId":"ext-hl:00000001",
                "anchorJson":json!({"quote":{"exact":passage,"prefix":"","suffix":"A reader"}}).to_string()
            });
            let one = post("ext/highlight/add", &highlight).await?["highlight"].clone();
            assert_eq!(one["sourceId"], "");
            // 尚未剪藏时，以划线编号直接出题。网页提交的原句不能替换本地原文。
            let start = post("ext/highlight/practice", &json!({"id":one["id"],"quoteOrig":"别的句子"})).await?;
            assert_eq!(start, json!({"ok":true, "highlightId":one["id"]}));
            let target = web_clipper::take_pending_open().expect("主动练习");
            assert_eq!(target["practiceHighlightId"], one["id"]);
            assert!(target["ts"].as_i64().unwrap() > 0);
            assert_eq!(target.as_object().unwrap().len(), 3);
            let requested = json!({"highlightId":target["practiceHighlightId"]});
            let direct = crate::learning_assistant::highlight_practice(&state, &requested)?;
            assert_eq!(direct["nextStep"]["revisitKind"], "web");
            assert_eq!(direct["nextStep"]["recallAnswer"], passage);
            assert!(saved_articles(&state.rss_read(), url)?.is_empty());
            assert!(web_clipper::take_pending_clip_arrival().is_none());
            let saved = post("clip/ingest", &document).await?;
            let id = saved["articleId"].as_str().expect("HTML 入库后返回文章编号");
            assert_eq!(saved["openedInSip"], false);
            assert_eq!(saved["highlightsImported"], 1);
            assert_eq!(saved["sourceId"], mounted["source"]["id"]);
            let path = std::path::Path::new(saved["filePath"].as_str().unwrap()).canonicalize()?;
            assert!(path.starts_with(folder.canonicalize()?));
            assert!(fs::read_to_string(&path)?.contains(passage));
            let item = state.rss_read().get_article(id)?.expect("真实剪藏文章");
            assert_eq!(item.link, url);
            assert!(item.content_html.as_deref().unwrap_or_default().contains(passage));
            let note = json!({"id":one["id"], "note":"第二次阅读后\n的笔记"});
            post("ext/highlight/update", &note).await?;
            let rendered_note = "第二次阅读后 的笔记";
            assert!(fs::read_to_string(&path)?.contains(rendered_note), "更新的批注应写回本地 Markdown");
            // -- 读者在旧卡片打开后改过批注。换译仅影响译文，复习即时回查。 --
            let chosen = "仔细观察，才能写出更好的读书笔记。";
            let change = json!({"id":one["id"], "previousQuoteZh":highlight["quoteZh"],
                "quoteZh":chosen, "note":"过时的批注"});
            let updated = post("ext/highlight/translation", &change).await?;
            assert_eq!(updated["highlight"]["sourceId"], id);
            assert_eq!(updated["highlight"]["note"], note["note"]);
            assert_eq!(updated["highlight"]["quoteZh"], chosen);
            // 旧版剪藏只有正文。重存时保留手改批注，只补播放地址和封面。
            let mut with_video = document.clone();
            with_video["html"] = json!(markup.replace("</article>",
                "<video poster='/page.jpg'><source src='/movie.mp4'></video></article>"));
            let repeated = post("clip/ingest", &with_video).await?;
            let restored = state.rss_read().get_article(id)?.unwrap();
            assert_eq!(restored.video_url.as_deref(), Some("https://reading.example.invalid/movie.mp4"));
            assert_eq!(restored.image.as_deref(), Some("https://reading.example.invalid/page.jpg"));
            let first_save = fs::read_to_string(&path)?;
            with_video["videoUrl"] = json!("https://example.invalid/new.mp4");
            post("clip/ingest", &with_video).await?;
            assert_eq!(fs::read_to_string(&path)?, first_save);
            assert!(fs::read_to_string(&path)?.contains(rendered_note), "重复剪藏后必须保留本地批注");
            assert_eq!(repeated["articleId"], id);
            assert_eq!(repeated["highlightsImported"], 0);
            let linked = state.rss_read().get_highlight(one["id"].as_str().unwrap())?.expect("保留原划线");
            assert_eq!(linked.source_id, id);
            assert_eq!(linked.note, note["note"]);
            assert_eq!(linked.quote_orig, passage);
            assert_eq!(linked.anchor_json, highlight["anchorJson"]);
            assert_eq!(linked.color, "emerald");
            assert_eq!(linked.quote_zh, chosen);
            // 有实包时，上一题也是带笔记的双语划线。沿用「下一题」语义排除刚验过的卡。
            let practice = crate::learning_assistant::highlight_practice(
                &state, &json!({"excludeKey":browser_step}),
            )?;
            let step = &practice["nextStep"];
            assert_eq!(step["targetId"], one["id"]);
            assert_eq!(step["recallAnswer"], passage);
            assert_eq!(step["recallAnswerZh"], chosen);
            assert_eq!(step["recallNote"], note["note"]);
            assert_eq!(linked.external_id, highlight["externalId"]);

            // -- 用户在外部编辑器中添加正文和修改批注。原标题变更也复用同一文件。 --
            let local_edit = fs::read_to_string(&path)?
                .replacen(passage, &format!("{passage}\n\n自己的阅读札记。"), 1)
                .replace(rendered_note, "手动修改的批注")
                .replace("color:emerald", "color:sky");
            fs::write(&path, &local_edit)?;
            let mut renamed = document.clone();
            renamed["title"] = json!("Revised title");
            let again = post("clip/ingest", &renamed).await?;
            assert_eq!(again["articleId"], id);
            assert_eq!(again["filePath"], saved["filePath"]);
            assert_eq!(fs::read_to_string(&path)?, local_edit);
            let duplicate = post("ext/highlight/add", &highlight).await?;
            assert_eq!(duplicate["deduplicated"], true);
            assert_eq!(duplicate["highlight"]["note"], "手动修改的批注");
            assert_eq!(duplicate["highlight"]["color"], "sky");
            assert_eq!(duplicate["highlight"]["quoteZh"], chosen);
            assert_eq!(duplicate["highlight"]["anchorJson"], highlight["anchorJson"]);
            assert_eq!(state.rss_read().list_highlights_for_source(id)?.len(), 1);

            // -- 第二篇先存为 Markdown，再从原网页划线。两篇引用相同句子。 --
            let other = "https://reading.example.invalid/second";
            let other_doc = json!({
                "url":format!("{other}#first"), "title":"Another day", "markdown":passage, "openInSip":false
            });
            let md = post("clip/ingest", &other_doc).await?;
            let other_id = md["articleId"].as_str().expect("Markdown 入库后返回文章编号");
            assert_ne!(id, other_id);
            highlight["sourceUrl"] = json!(format!("{other}#second"));
            highlight["sourceTitle"] = json!("Another day");
            highlight["externalId"] = json!("ext-hl:00000002");
            let two = post("ext/highlight/add", &highlight).await?["highlight"].clone();
            assert_eq!(two["sourceId"], other_id);
            assert_eq!(two["sourceKind"], "obsidian");

            highlight["sourceUrl"] = json!(url);
            highlight["sourceTitle"] = json!("Field notes");
            highlight["externalId"] = json!("ext-hl:00000003");
            highlight["quoteOrig"] = json!("A reader can revisit the original passage");
            let latest = post("ext/highlight/add", &highlight).await?["highlight"].clone();
            assert_eq!(latest["sourceId"], id);
            assert_ne!(one["id"], latest["id"]);
            let refreshed = post("clip/ingest", &document).await?;
            assert_eq!(refreshed["articleId"], id);
            assert!(fs::read_to_string(&path)?.contains("自己的阅读札记。"));
            let open = post("ext/clip/open", &json!({"articleId":id})).await?;
            assert_eq!(open["articleId"], id);
            // 普通剪藏留在队列。练习与继续阅读只接受最后一次点击，按编号区分同一句。
            post("ext/highlight/practice", &json!({"id":two["id"]})).await?;
            post("ext/highlight/practice", &json!({"id":one["id"]})).await?;
            let target = web_clipper::take_pending_open().expect("打开第一篇的原划线");
            assert_eq!(target["practiceHighlightId"], one["id"]);
            assert!(web_clipper::take_pending_open().is_none());
            let current = crate::learning_assistant::highlight_practice(&state, &requested)?;
            assert_eq!(current["nextStep"]["revisitId"], id);
            assert_eq!(current["nextStep"]["targetId"], one["id"]);
            assert_eq!(current["nextStep"]["recallAnswerZh"], chosen);
            assert_eq!(current["nextStep"]["recallNote"], "手动修改的批注");

            post("ext/highlight/practice", &json!({"id":two["id"]})).await?;
            post("ext/clip/open", &json!({"articleId":id})).await?;
            let arrival = web_clipper::take_pending_clip_arrival().expect("优先继续阅读");
            assert_eq!(arrival["articleId"], id);
            assert_eq!(arrival["openInSip"], true);
            assert_eq!(arrival["focusHighlightId"], latest["id"]);
            let queued = web_clipper::take_pending_clip_arrival().unwrap();
            assert_eq!(queued["articleId"], other_id);
            assert_eq!(queued["openInSip"], false);
            assert!(web_clipper::take_pending_clip_arrival().is_none());
            Ok(())
        })
    }

    // -- 只由显式选择的本地验收启用。临时令牌不进入命令行、日志和截图。 --
    fn verify_browser(
        state: &SipState,
        server: &mcp_server::McpServerInfo,
        folder: &std::path::Path,
        python: std::ffi::OsString,
    ) -> Result<String> {
        use std::{io::Write, process::Stdio};

        let script = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../extensions/sip-extension/tests/desktop_e2e.py");
        let mut child = Command::new(python)
            .arg("-B")
            .arg(script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let args = json!({"port":server.port, "token":server.token});
        child
            .stdin
            .take()
            .unwrap()
            .write_all(args.to_string().as_bytes())?;
        let output = child.wait_with_output()?;
        ensure!(output.status.success(), "Chromium 扩展验收失败");
        let ui: Value = serde_json::from_slice(&output.stdout)?;
        let id = ui["articleId"].as_str().unwrap();
        let db = state.rss_read();
        let article = db.get_article(id)?.expect("浏览器剪藏文章");
        assert_eq!(article.link, ui["sourceUrl"]);
        assert_eq!(saved_articles(&db, &article.link)?.len(), 1);
        assert_eq!(db.count_highlights()?, 1);
        let items = db.list_highlights_for_source(id)?;
        let [saved] = &items[..] else {
            anyhow::bail!("文章必须恰好保留一处划线")
        };
        assert_eq!(saved.id, ui["highlightId"]);
        assert_eq!(saved.anchor_json, ui["anchorJson"]);
        assert_eq!(saved.note, ui["note"]);
        assert_eq!(saved.quote_orig, ui["quoteOrig"]);
        assert_eq!(saved.source_url, article.link);
        let path = fs::canonicalize(article.local_path.unwrap())?;
        assert_eq!(path.parent().unwrap(), folder.canonicalize()?);
        let md = fs::read_to_string(path)?;
        assert_eq!(md.matches(&saved.note).count(), 1);
        assert!(md.contains(&saved.quote_orig));
        let arrival = web_clipper::take_pending_clip_arrival().expect("主动打开剪藏");
        assert_eq!(arrival["articleId"], id);
        assert_eq!(arrival["openInSip"], true);
        assert_eq!(arrival["focusHighlightId"], saved.id);
        if std::env::var_os("SIP_CLIP_REPLAY").is_some() {
            let batch = ui["batch"].as_array().expect("浏览器逐篇回执");
            ensure!(!batch.is_empty(), "未执行网页回放");
            for item in batch {
                let queued = web_clipper::take_pending_clip_arrival().expect("后台保存回执");
                assert_eq!(queued["articleId"], item["articleId"]);
                assert_eq!(queued["openInSip"], false);
                let record = db.get_article(item["articleId"].as_str().unwrap())?.unwrap();
                assert_eq!(record.link, item["url"]);
                let path = fs::canonicalize(record.local_path.unwrap())?;
                assert_eq!(path.parent().unwrap(), folder.canonicalize()?);
                ensure!(!fs::read_to_string(path)?.trim().is_empty(), "文件为空");
            }
        }
        assert!(web_clipper::take_pending_clip_arrival().is_none());
        drop(db);

        // 用真正的网页划线出题。核对两种语言和第二次出现的位置。
        let practice = crate::learning_assistant::highlight_practice(state, &json!({}))?;
        let step = &practice["nextStep"];
        assert_eq!(step["targetId"], saved.id);
        assert_eq!(step["revisitId"], id);
        assert_eq!(step["revisitKind"], "article");
        assert_eq!(step["recallAnswer"], ui["quoteOrig"]);
        assert_eq!(step["recallAnswerZh"], "清楚的记录让变化更易于理解。");
        assert_eq!(step["recallNote"], ui["note"]);
        let source = crate::learning_assistant::highlight_source(state, &json!({"id":saved.id}))?;
        assert_eq!(source["source"]["revisitId"], id);
        assert_eq!(source["anchorJson"], ui["anchorJson"]);
        let key = format!("highlight:{}", saved.id);
        assert_eq!(step["key"], key);
        eprintln!(
            "PASS Chromium MV3 → Sip → 学习助理。SQLite、Markdown、阅读队列、原句、译文、批注与定位一致"
        );
        Ok(key)
    }
}
