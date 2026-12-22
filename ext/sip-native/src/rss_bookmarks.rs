/**
 * [INPUT]: SipState 提供预览缓存。RssDb 提供入库事务和同步删除记录。
 * [OUTPUT]: 写入成功后刷新推荐画像。set_article_bookmark 同时保存预览原文和收藏。RSS、社交预览与单篇直读回填本机收藏。bookmark_count 只统计本机能打开的文章。
 * [POS]: 社交预览只改来源，保留订阅时的文章编号。阅读器与 MCP 共用写入口。同步仍允许收藏标记先于原文到达。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::{RssArticle, RssDb};
use crate::state::SipState;
use anyhow::{anyhow, ensure, Result};
use serde_json::Value;

impl SipState {
    pub(crate) fn set_article_bookmark(&self, id: &str, bookmarked: bool) -> Result<()> {
        let preview = if bookmarked {
            self.get_preview_article(id)
        } else {
            None
        };
        self.rss_db
            .lock()
            .save_article_bookmark(id, bookmarked, preview.as_ref())?;
        self.invalidate_stream_profile_cache();
        Ok(())
    }
}

impl RssDb {
    pub fn bookmark_count(&self) -> Result<i64> {
        Ok(self.conn().query_row(
            "SELECT COUNT(*) FROM bookmarks bm JOIN articles a ON a.id = bm.article_id",
            [],
            |row| row.get(0),
        )?)
    }

    pub(crate) fn article_is_bookmarked(&self, id: &str) -> Result<bool> {
        Ok(self
            .conn()
            .prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM bookmarks bm JOIN articles a ON a.id = bm.article_id
                           WHERE bm.article_id = ?1)",
            )?
            .query_row([id], |row| row.get(0))?)
    }

    pub(crate) fn hydrate_preview_bookmarks(&self, articles: &mut [RssArticle]) -> Result<()> {
        for article in articles {
            article.is_bookmarked = self.article_is_bookmarked(&article.id)?;
        }
        Ok(())
    }

    pub(crate) fn prepare_social_preview(
        &self,
        feed_id: &str,
        articles: &mut [RssArticle],
    ) -> Result<()> {
        let source_id = format!("preview-{feed_id}");
        for article in articles.iter_mut() {
            article.source_id.clone_from(&source_id);
        }
        self.hydrate_preview_bookmarks(articles)
    }

    pub(crate) fn hydrate_clip_bookmark(&self, mut clip: Value) -> Result<Value> {
        // 各平台返回的作者与来源字段不同，只改文章的收藏状态。
        let id = clip["article"]["id"]
            .as_str()
            .ok_or_else(|| anyhow!("缺少单篇文章 id"))?;
        let bookmarked = self.article_is_bookmarked(id)?;
        clip["article"]["isBookmarked"] = Value::Bool(bookmarked);
        Ok(clip)
    }

    fn save_article_bookmark(
        &self,
        id: &str,
        bookmarked: bool,
        preview: Option<&RssArticle>,
    ) -> Result<()> {
        ensure!(!id.trim().is_empty(), "缺少文章 id");
        let tx = self.conn().unchecked_transaction()?;
        // 原文优先。过期预览不能覆盖已订阅文章或恢复用户删除的内容。
        if bookmarked
            && !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM articles WHERE id = ?1)",
                [id],
                |row| row.get::<_, bool>(0),
            )?
        {
            let article = preview
                .filter(|a| a.id == id)
                .ok_or_else(|| anyhow!("文章不存在或预览已过期，请重新打开文章"))?;
            let inserted = Self::upsert_articles_in(&tx, std::slice::from_ref(article))?;
            ensure!(inserted == 1, "文章已删除，无法收藏");
        }
        self.set_bookmark(id, bookmarked)?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn preview(id: &str) -> RssArticle {
        RssArticle {
            id: id.into(),
            origin: "personal".into(),
            source_id: "preview:feed".into(),
            title: "收藏预览".into(),
            content_html: Some("<p>离线正文</p>".into()),
            ..Default::default()
        }
    }

    #[test]
    fn bookmark_route_persists_only_selected_preview_and_rejects_missing_articles() -> Result<()> {
        let state = SipState::global()?;
        let id = "local:bookmarked-preview";
        let other = "local:unsaved-preview";
        state.cache_preview_articles(&[preview(id), preview(other)]);
        let save = |id: &str, on: bool| {
            crate::router::dispatch(
                "/rss/bookmark",
                &json!({"id":id,"bookmarked":on}).to_string(),
            )
        };
        assert!(save("local:missing-preview", true).is_err());
        save(id, true)?;
        assert!(state.rss_read().get_article(other)?.is_none());
        let raw = crate::router::dispatch(
            "/rss/article",
            &json!({"id":id,"markRead":false}).to_string(),
        )?;
        let detail: Value = serde_json::from_str(&raw)?;
        assert_eq!(detail["article"]["contentHtml"], "<p>离线正文</p>");
        assert_eq!(detail["article"]["isBookmarked"], true);
        assert_eq!(detail["article"]["isRead"], false);
        save(id, false)?;
        assert!(!state.rss_read().article_is_bookmarked(id)?);
        Ok(())
    }

    #[test]
    fn social_preview_and_clip_reload_local_bookmarks_without_saving_other_posts() -> Result<()> {
        let db = RssDb::open(":memory:".as_ref())?;
        let mut posts = [preview("social:preview"), preview("social:unsaved")];
        posts[1].is_bookmarked = true;
        let clip = preview("clip:single");
        let response = json!({"article":clip, "authorName":"作者", "platform":"x"});
        for post in [&posts[0], &clip] {
            db.save_article_bookmark(&post.id, true, Some(post))?;
        }
        db.hydrate_preview_bookmarks(&mut posts)?;
        assert!(posts[0].is_bookmarked);
        assert!(!posts[1].is_bookmarked);
        assert!(db.get_article(&posts[1].id)?.is_none());
        let saved = db.hydrate_clip_bookmark(response.clone())?;
        assert_eq!(saved["article"]["isBookmarked"], true);
        assert_eq!(saved["platform"], "x");
        assert_eq!(saved["authorName"], "作者");
        assert_eq!(db.bookmark_count()?, 2);
        db.save_article_bookmark(&posts[0].id, false, None)?;
        db.save_article_bookmark(&clip.id, false, None)?;
        db.hydrate_preview_bookmarks(&mut posts)?;
        assert!(!posts[0].is_bookmarked);
        assert_eq!(db.hydrate_clip_bookmark(saved)?, response);
        assert_eq!(db.bookmark_count()?, 0);
        Ok(())
    }

    #[test]
    fn social_preview_keeps_article_ids_and_isolates_sources() -> Result<()> {
        use crate::social::{parse_github_trending_html, SocialTarget};
        let mut db = RssDb::open(":memory:".as_ref())?;
        let targets = [
            SocialTarget::GitHubTrending {
                language: None,
                since: "daily".into(),
            },
            SocialTarget::HackerNews {
                kind: "frontpage".into(),
            },
            SocialTarget::XiaohongshuUser {
                id: "author".into(),
            },
        ];
        for target in targets {
            let (canonical, feed_id) = target.feed_identity();
            let hash = crate::rss_api::sha256_short(&canonical.to_lowercase());
            assert_eq!(feed_id, format!("social:{hash}"));
            let mut subscribed = match &target {
                SocialTarget::GitHubTrending { .. } => parse_github_trending_html(
                    r#"<article class="Box-row"><h2><a href="/example/repo">repo</a></h2></article>"#,
                    &feed_id,
                    "GitHub",
                    "daily",
                ),
                SocialTarget::HackerNews { .. } => vec![crate::hn::story_to_article(
                    &feed_id,
                    &crate::hn::HnStory {
                        id: "42".into(),
                        title: "讨论".into(),
                        ..Default::default()
                    },
                    None,
                    "local",
                )],
                SocialTarget::XiaohongshuUser { id } => {
                    crate::xiaohongshu::parse_xiaohongshu_profile_payload(
                        &json!({"ready":true,"notes":[{"noteId":"note","title":"笔记"}]}),
                        id,
                        &feed_id,
                        None,
                    )
                    .unwrap()
                    .articles
                }
                _ => unreachable!(),
            };
            assert_eq!(subscribed.len(), 1);
            let mut posts = subscribed.clone();
            db.prepare_social_preview(&feed_id, &mut posts)?;
            let id = &subscribed[0].id;
            assert_eq!(&posts[0].id, id);
            assert_eq!(posts[0].source_id, format!("preview-social:{hash}"));
            assert!(db.get_article(id)?.is_none());
            db.save_article_bookmark(id, true, Some(&posts[0]))?;
            assert!(db.get_personal_feed(&feed_id)?.is_none());
            let listed = |db: &RssDb| {
                db.list_articles(
                    Some("social"),
                    Some(&feed_id),
                    None,
                    None,
                    false,
                    false,
                    None,
                    10,
                )
            };
            assert!(listed(&db)?.is_empty());

            subscribed[0].title = "正式正文".into();
            assert_eq!(db.upsert_articles(&subscribed)?, 0);
            let rows = listed(&db)?;
            assert_eq!(rows.len(), 1);
            assert!(rows[0].is_bookmarked);
            db.prepare_social_preview(&feed_id, &mut posts)?;
            assert!(posts[0].is_bookmarked);
            db.save_article_bookmark(&posts[0].id, true, Some(&posts[0]))?;
            let article = db.get_article(&posts[0].id)?.unwrap();
            assert!(article.is_bookmarked);
            assert_eq!(article.source_id, feed_id);
            assert_eq!(article.title, "正式正文");
        }
        assert_eq!(db.bookmark_count()?, 3);
        Ok(())
    }

    #[test]
    fn rss_and_atom_bookmarks_follow_the_subscribed_source_and_origin() -> Result<()> {
        let mut db = RssDb::open(":memory:".as_ref())?;
        let url = "https://example.test/feed";
        for (xml, origin, feed_id) in [
            (
                "<rss><channel><item><guid>one</guid><title>RSS</title></item></channel></rss>",
                "personal",
                "feed:one",
            ),
            (
                "<feed><entry><id>two</id><title>Atom</title></entry></feed>",
                "social",
                "social:two",
            ),
        ] {
            let parse = |source| crate::rss_api::parse_feed_xml(source, url, "测试", xml);
            let (_, _, preview) = parse("preview:feed")?;
            let (_, _, mut subscribed) = parse(feed_id)?;
            subscribed[0].origin = origin.into();
            let id = &preview[0].id;
            assert_eq!(id, &subscribed[0].id);
            db.save_article_bookmark(id, true, Some(&preview[0]))?;
            assert_eq!(db.upsert_articles(&subscribed)?, 0);
            let article = db.get_article(id)?.unwrap();
            assert!(article.is_bookmarked);
            assert_eq!(article.source_id, feed_id);
            assert_eq!(article.origin, origin);
            let rows = db.list_articles(Some(origin), None, None, None, false, false, None, 10)?;
            assert_eq!(rows.len(), 1);
            assert_eq!(&rows[0].id, id);
        }
        assert_eq!(db.bookmark_count()?, 2);
        Ok(())
    }

    #[test]
    fn hn_stories_keep_bookmarks_across_cloud_and_local_refresh() -> Result<()> {
        let mut db = RssDb::open(":memory:".as_ref())?;
        let story = crate::hn::HnStory {
            id: "123456".into(),
            title: "讨论".into(),
            ..Default::default()
        };
        let topic = "hn-topic:frontpage";
        let first = crate::hn::story_to_article(topic, &story, None, "cloud");
        db.upsert_articles(std::slice::from_ref(&first))?;
        db.save_article_bookmark(&first.id, true, None)?;
        let fresh = crate::hn::story_to_article(topic, &story, None, "local");
        assert_eq!(db.upsert_articles(std::slice::from_ref(&fresh))?, 0);
        assert!(db.get_article(&fresh.id)?.unwrap().is_bookmarked);
        assert_eq!(db.bookmark_count()?, 1);
        Ok(())
    }

    #[test]
    fn bookmarked_previews_stay_out_of_subscriptions_until_same_article_arrives() -> Result<()> {
        let mut db = RssDb::open(":memory:".as_ref())?;
        for (source, origin) in [
            ("preview:feed", "personal"),
            ("preview-social:blog", "social"),
            ("preview-clip:link", "social"),
            ("newsletter", "newsletter_pool"),
        ] {
            let mut art = preview(source);
            art.source_id = source.into();
            art.origin = origin.into();
            db.save_article_bookmark(source, true, Some(&art))?;
            for scope in ["all", "personal", "social"] {
                let list =
                    db.list_articles(Some(scope), None, None, None, false, false, None, 20)?;
                assert!(!list.iter().any(|a| a.id == source));
            }
            let mut subscribed = art.clone();
            subscribed.source_id = "feed".into();
            subscribed.origin = if origin == "social" {
                "social"
            } else {
                "personal"
            }
            .into();
            subscribed.title = "订阅原文".into();
            assert_eq!(db.upsert_articles(&[subscribed])?, 0);
            db.save_article_bookmark(source, true, Some(&art))?;
            let row = db.get_article(source)?.unwrap();
            assert!(row.is_bookmarked);
            assert_eq!(row.source_id, "feed");
            assert_eq!(row.title, "订阅原文");
        }
        let list = db.list_articles(Some("all"), None, None, None, false, false, None, 20)?;
        assert_eq!(list.len(), 4);
        assert_eq!(db.bookmark_count()?, 4);
        Ok(())
    }

    #[test]
    fn bookmark_page_orders_by_save_time_and_counts_only_available_articles() -> Result<()> {
        let db = RssDb::open(":memory:".as_ref())?;
        db.conn().execute_batch(
            "INSERT INTO articles(id, source_id, origin, title, published_ts) VALUES
                ('a','s','personal','甲',1), ('b','s','personal','乙',2),
                ('c','s','personal','丙',3), ('d','s','personal','丁',4);
             INSERT INTO bookmarks(article_id, saved_at, note) VALUES
                ('d',10,NULL), ('c',20,NULL), ('b',20,NULL), ('a',30,'笔记'), ('missing',40,NULL);",
        )?;
        let page = |scope: Option<&str>, cursor: Option<&str>, offset| -> Result<Vec<String>> {
            let rows = db.list_articles_after(
                scope, None, None, None, true, false, None, 2, offset, cursor,
            )?;
            Ok(rows.into_iter().map(|a| a.id).collect())
        };
        assert_eq!(db.bookmark_count()?, 4);
        assert_eq!(page(None, None, 0)?, ["a", "b"]);
        assert_eq!(page(Some("personal"), None, 0)?, ["d", "c"]);
        db.save_article_bookmark("a", true, None)?;
        assert_eq!(page(None, Some("b"), 0)?, ["c", "d"]);
        let saved = db.conn().query_row(
            "SELECT saved_at,note FROM bookmarks WHERE article_id='a'",
            [],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )?;
        assert_eq!(saved, (30, "笔记".into()));
        db.save_article_bookmark("b", false, None)?;
        assert_eq!(page(None, Some("b"), 1)?, ["c", "d"]);
        assert_eq!(db.bookmark_count()?, 3);
        Ok(())
    }

    #[test]
    fn failed_bookmark_rolls_back_the_preview_and_respects_deletion() -> Result<()> {
        let db = RssDb::open(":memory:".as_ref())?;
        let art = preview("local:rollback");
        db.conn().execute_batch(
            "CREATE TRIGGER reject_save BEFORE INSERT ON bookmarks
             BEGIN SELECT RAISE(ABORT,'模拟写入失败'); END;",
        )?;
        assert!(db.save_article_bookmark(&art.id, true, Some(&art)).is_err());
        assert!(db.get_article(&art.id)?.is_none());
        db.conn().execute_batch("DROP TRIGGER reject_save;")?;
        db.record_sync_tombstone("article", &art.id, 1)?;
        assert!(db.save_article_bookmark(&art.id, true, Some(&art)).is_err());
        assert!(db.get_article(&art.id)?.is_none());
        assert_eq!(db.bookmark_count()?, 0);
        Ok(())
    }
}
