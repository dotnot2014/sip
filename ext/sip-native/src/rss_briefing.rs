/**
 * [INPUT]: RssDb 的 SQLite 连接。简报提供本期文章 ID 和换篇前的缓存。
 * [OUTPUT]: 先排除预览和退订源，再按统一发布时间取候选。取消收藏后不再使用旧收藏事件。批量读取缺译卡片的标题与有限正文。仅在原期未变时回填译文。 按 ID 读取和原子写入已读状态。换篇时校验原版并同时记录偏好。
 * [POS]: 简报包含未入库的公共通讯。直接查 read_state，避免受文章列表分页影响。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{BehaviorEvent, RssArticle, RssDb};
use anyhow::{Result, ensure};
use rusqlite::params;
use std::collections::{HashMap, HashSet};

impl RssDb {
    pub(crate) fn briefing_articles(&self, limit: i64) -> Result<Vec<RssArticle>> {
        // 两种时间单位各走发布时间索引。再合并取最近文章，防止秒级条目在分页前被挤掉。
        let mut stmt = self.conn.prepare_cached(
            "WITH eligible AS NOT MATERIALIZED (
                 SELECT a.id, a.published_ts, a.fetched_at, a.rowid AS ordinal
                 FROM articles a
                 WHERE a.source_id NOT GLOB 'preview[-:]*'
                   AND (a.origin != 'qiaomu' OR NOT EXISTS (
                       SELECT 1 FROM qiaomu_sources q WHERE q.id=a.source_id AND q.subscribed=0))
                   AND (a.origin NOT IN ('personal','social') OR
                        NOT EXISTS (SELECT 1 FROM rss_sync_tombstones t
                                    WHERE t.scope='feed' AND t.item_id=a.source_id)
                        OR EXISTS (SELECT 1 FROM personal_feeds p WHERE p.id=a.source_id))
             ), seconds AS (
                 SELECT id, published_ts * 1000 AS time_ms, fetched_at
                 FROM eligible WHERE published_ts < 10000000000
                 ORDER BY published_ts DESC, fetched_at DESC, ordinal LIMIT ?1
             ), millis AS (
                 SELECT id, published_ts AS time_ms, fetched_at
                 FROM eligible WHERE published_ts >= 10000000000
                 ORDER BY published_ts DESC, fetched_at DESC, ordinal LIMIT ?1
             ), candidates AS (
                 SELECT * FROM seconds UNION ALL SELECT * FROM millis
                 ORDER BY time_ms DESC, fetched_at DESC, id LIMIT ?1
             )
             SELECT a.id, a.source_id,
                    COALESCE(NULLIF(qs.custom_name,''), NULLIF(pf.title,''), NULLIF(os.name,''),
                             NULLIF(a.source_name,''), qs.name, a.source_id),
                    a.origin, a.title, a.title_zh, a.rewrite_title, a.summary, a.link, a.image,
                    a.audio_url, a.video_url, a.published, a.published_ts,
                    (rs.article_id IS NOT NULL), (bm.article_id IS NOT NULL),
                    (a.rewrite_body IS NOT NULL AND a.rewrite_body != ''),
                    (a.translation_md IS NOT NULL AND a.translation_md != '')
             FROM candidates c JOIN articles a ON a.id=c.id
             LEFT JOIN personal_feeds pf ON pf.id=a.source_id
             LEFT JOIN qiaomu_sources qs ON qs.id=a.source_id
             LEFT JOIN obsidian_sources os ON os.id=a.source_id
             LEFT JOIN read_state rs ON rs.article_id=a.id
             LEFT JOIN bookmarks bm ON bm.article_id=a.id
             ORDER BY c.time_ms DESC, c.fetched_at DESC, c.id",
        )?;
        let rows = stmt.query_map([limit], |row| {
            Ok(RssArticle {
                id: row.get(0)?,
                source_id: row.get(1)?,
                source_name: row.get(2)?,
                origin: row.get(3)?,
                title: row.get(4)?,
                title_zh: row.get(5)?,
                rewrite_title: row.get(6)?,
                summary: row.get(7)?,
                link: row.get(8)?,
                image: row.get(9)?,
                audio_url: row.get(10)?,
                video_url: row.get(11)?,
                published: row.get(12)?,
                published_ts: row.get(13)?,
                is_read: row.get(14)?,
                is_bookmarked: row.get(15)?,
                has_rewrite: row.get(16)?,
                has_translation: row.get(17)?,
                ..RssArticle::default()
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn briefing_events(&self, now_ms: i64) -> Result<Vec<BehaviorEvent>> {
        let cutoff = now_ms - 60 * 86_400_000;
        // 速览经常只提供文章 ID。需要来源时，用数据库中仍有效的来源编号。
        let mut stmt = self.conn.prepare_cached(
            "SELECT e.id, e.item_id, e.item_kind, COALESCE(NULLIF(a.source_id, ''), e.source_id),
                    e.event_type, e.value, e.meta_text,
                    CASE WHEN e.created_at < 10000000000 THEN e.created_at * 1000 ELSE e.created_at END
                       AS created_at_ms
             FROM behavior_events e
             LEFT JOIN articles a ON e.item_kind='article' AND a.id=e.item_id
             WHERE (e.created_at >= ?1 OR (e.created_at >= ?2 AND e.created_at < 10000000000))
               AND (e.event_type != 'bookmark' OR e.item_kind != 'article'
                    OR EXISTS (SELECT 1 FROM bookmarks b WHERE b.article_id=e.item_id))
             ORDER BY e.event_type IN ('not_interested', 'more_like') DESC, created_at_ms DESC, e.id DESC
             LIMIT 750",
        )?;
        let rows = stmt.query_map(params![cutoff, cutoff / 1000], |row| {
            Ok(BehaviorEvent {
                id: row.get(0)?,
                item_id: row.get(1)?,
                item_kind: row.get(2)?,
                source_id: row.get(3)?,
                event_type: row.get(4)?,
                value: row.get(5)?,
                meta_text: row.get(6)?,
                created_at: row.get(7)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn briefing_sources(&self, ids: &[&str]) -> Result<HashMap<String, RssArticle>> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        // 一期只读一批。正文前缀需容纳通讯的首图链接，不能先按卡片字数截断。
        let mut query = self.conn.prepare_cached(
            "SELECT id, title, title_zh, rewrite_title, substr(summary,1,8192),
                    substr(rewrite_body,1,8192), substr(translation_md,1,8192),
                    substr(content_html,1,8192)
             FROM articles WHERE id IN (SELECT value FROM json_each(?1))",
        )?;
        let rows = query.query_map([serde_json::to_string(ids)?], |r| {
            let id: String = r.get(0)?;
            Ok((
                id.clone(),
                RssArticle {
                    id,
                    title: r.get(1)?,
                    title_zh: r.get(2)?,
                    rewrite_title: r.get(3)?,
                    summary: r.get(4)?,
                    rewrite_body: r.get(5)?,
                    translation_md: r.get(6)?,
                    content_html: r.get(7)?,
                    ..RssArticle::default()
                },
            ))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub(crate) fn fill_briefing_if_unchanged(
        &self,
        key: &str,
        original: &str,
        translated: &str,
    ) -> Result<bool> {
        Ok(self.conn.execute(
            "UPDATE kv_settings SET value=?3 WHERE key=?1 AND value=?2",
            params![key, original, translated],
        )? == 1)
    }

    pub(crate) fn briefing_read_ids(&self, ids: &[&str]) -> Result<HashSet<String>> {
        if ids.is_empty() {
            return Ok(HashSet::new());
        }
        let mut stmt = self.conn.prepare_cached(
            "SELECT article_id FROM read_state WHERE article_id IN (SELECT value FROM json_each(?1))",
        )?;
        let rows = stmt.query_map([serde_json::to_string(ids)?], |row| row.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<HashSet<_>>>()?)
    }

    pub(crate) fn mark_briefing_ids(&self, ids: &[String], read: bool) -> Result<usize> {
        let ids: HashSet<&str> = ids
            .iter()
            .map(String::as_str)
            .filter(|id| !id.trim().is_empty())
            .collect();
        if ids.is_empty() {
            return Ok(0);
        }
        let values = serde_json::to_string(&ids)?;
        if read {
            self.conn.execute(
                "INSERT OR REPLACE INTO read_state(article_id,read_at) SELECT value,?2 FROM json_each(?1)",
                params![values, chrono::Utc::now().timestamp_millis()],
            )?;
        } else {
            self.conn.execute(
                "DELETE FROM read_state WHERE article_id IN (SELECT value FROM json_each(?1))",
                [values],
            )?;
        }
        Ok(ids.len())
    }

    pub(crate) fn replace_briefing_issue(
        &self,
        key: &str,
        expected: &str,
        updated: &str,
        item_id: &str,
        source_id: &str,
        meta: &str,
    ) -> Result<()> {
        // 选文期间不占用写锁。提交时再确认没有人换过这一期。
        let tx = self.conn.unchecked_transaction()?;
        let changed = tx.execute(
            "UPDATE kv_settings SET value=?3 WHERE key=?1 AND value=?2",
            params![key, expected, updated],
        )?;
        ensure!(changed == 1, "本期内容已更新，请重新打开简报");
        self.record_behavior_event(item_id, "article", source_id, "not_interested", 1.0, meta)?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn inactive_sources_cannot_displace_subscriptions_before_the_limit() -> Result<()> {
        let mut db = RssDb::open(Path::new(":memory:"))?;
        let articles = [
            ("preview-1", 1_800_000_005),
            ("preview:2", 1_800_000_004_000),
            ("removed", 1_800_000_003_000),
            ("valid", 1_800_000_001),
        ].map(|(id, published_ts)| RssArticle {
            id: id.into(), published_ts, title: id.into(), source_id: id.into(),
            source_name: id.into(), origin: "personal".into(), ..RssArticle::default()
        });
        db.upsert_articles(&articles)?;
        db.set_bookmark("removed", true)?;
        db.conn.execute("INSERT INTO rss_sync_tombstones VALUES ('feed','removed',1234)", [])?;
        assert_eq!(db.briefing_articles(1)?[0].id, "valid");
        assert!(db.get_article("removed")?.unwrap().is_bookmarked);
        Ok(())
    }

    #[test]
    fn undo_bookmark_removes_only_the_bookmark_signal() -> Result<()> {
        let db = RssDb::open(Path::new(":memory:"))?;
        let now = chrono::Utc::now().timestamp_millis();
        db.set_bookmark("item", true)?;
        for action in ["bookmark", "more_like"] {
            db.record_behavior_event("item", "article", "feed", action, 1., "阅读体验")?;
        }
        assert_eq!(db.briefing_events(now)?.len(), 2);
        db.set_bookmark("item", false)?;
        let events = db.briefing_events(now)?;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event_type, "more_like");
        Ok(())
    }

    #[test]
    fn mixed_article_clocks_share_the_limit_and_preserve_read_state() -> Result<()> {
        let mut db = RssDb::open(Path::new(":memory:"))?;
        let articles = [
            ("recent-seconds", 1_800_000_004),
            ("recent-millis", 1_800_000_003_000),
            ("older-millis", 1_800_000_001_000),
        ].map(|(id, published_ts)| RssArticle {
            id: id.into(), published_ts, title: id.into(), source_id: "manual-feed".into(),
            source_name: "手工订阅".into(), origin: "personal".into(),
            ..RssArticle::default()
        });
        db.upsert_articles(&articles)?;
        db.set_read("recent-seconds", true)?;
        let candidates = db.briefing_articles(2)?;
        assert_eq!(candidates.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            ["recent-seconds", "recent-millis"]);
        assert!(candidates[0].is_read);
        assert_eq!(candidates[0].source_id, "manual-feed");
        Ok(())
    }

    #[test]
    fn quick_feedback_uses_article_source_when_payload_did_not_supply_it() -> Result<()> {
        let mut db = RssDb::open(Path::new(":memory:"))?;
        db.upsert_articles(&[RssArticle {
            id: "story".into(), source_id: "feed".into(), title: "合成测试".into(),
            ..RssArticle::default()
        }])?;
        db.record_behavior_event("story", "article", "", "not_interested", 2.0, "主题")?;
        let now = chrono::Utc::now().timestamp_millis();
        db.conn.execute("UPDATE behavior_events SET created_at=?1", [now / 1000])?;
        let events = db.briefing_events(now)?;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].created_at, (now / 1000) * 1000);
        assert_eq!(events[0].source_id, "feed");
        Ok(())
    }

    #[test]
    fn state_includes_archived_and_public_articles_and_deduplicates_ids() -> Result<()> {
        let db = RssDb::open(Path::new(":memory:"))?;
        let ids = ["archive", "external", "archive", " "].map(String::from);
        assert_eq!(db.mark_briefing_ids(&ids, true)?, 2);
        db.set_read("unrelated", true)?;
        let read = db.briefing_read_ids(&["external", "archive", "unknown"])?;
        assert_eq!(read, HashSet::from(["archive".into(), "external".into()]));
        assert_eq!(db.mark_briefing_ids(&ids, false)?, 2);
        assert_eq!(
            db.briefing_read_ids(&["archive", "external", "unrelated"])?,
            HashSet::from(["unrelated".into()])
        );
        Ok(())
    }

    #[test]
    fn failed_batch_never_marks_part_of_a_story() -> Result<()> {
        let db = RssDb::open(Path::new(":memory:"))?;
        db.conn.execute_batch(
            "CREATE TRIGGER fail_batch BEFORE INSERT ON read_state WHEN new.article_id='b'
             BEGIN SELECT RAISE(ABORT,'test'); END;",
        )?;
        assert!(
            db.mark_briefing_ids(&["a".into(), "b".into()], true)
                .is_err()
        );
        assert!(db.briefing_read_ids(&["a", "b"])?.is_empty());
        Ok(())
    }

    #[test]
    fn stale_or_failed_swap_never_changes_preferences_or_drops_content() -> Result<()> {
        let db = RssDb::open(Path::new(":memory:"))?;
        db.set_kv("issue", "first")?;
        let swap =
            |old| db.replace_briefing_issue("issue", old, "next", "article", "source", "tag");
        assert!(swap("expired").is_err());
        assert_eq!(db.get_kv("issue").as_deref(), Some("first"));
        assert!(db.list_recent_behavior_events(1, 10)?.is_empty());
        db.conn.execute_batch(
            "CREATE TRIGGER fail_pref BEFORE INSERT ON behavior_events BEGIN SELECT RAISE(ABORT,'test'); END;",
        )?;
        assert!(swap("first").is_err());
        assert_eq!(db.get_kv("issue").as_deref(), Some("first"));
        db.conn.execute_batch("DROP TRIGGER fail_pref;")?;
        swap("first")?;
        assert_eq!(db.get_kv("issue").as_deref(), Some("next"));
        assert_eq!(db.list_recent_behavior_events(1, 10)?.len(), 1);
        Ok(())
    }
}
