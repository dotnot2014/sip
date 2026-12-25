/**
 * [INPUT]: transport 核对来源。依赖 rusqlite, serde, serde_json, chrono, book_db::BookDb, schema::LegadoBookSource
 * [OUTPUT]: 仅取同源、有效且路径匹配的 Cookie。导出 SerialBookMeta, StoredSourceRow, StoredChapterMeta, PurifyRuleRow, and SQLite CRUD helpers for legado_sources/legado_books/legado_chapters/legado_cookies/legado_purify_rules
 * [POS]: Persistence layer for Sip's Legado 3.0 book source ecosystem sharing BookDb WAL connection
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_db::{BookDb, BookItem};
use crate::book_source::schema::LegadoBookSource;
use anyhow::Result;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialBookMeta {
    pub active_source_url: String,
    pub source_name: String,
    pub book_url: String,
    pub toc_url: String,
    pub latest_chapter_title: String,
    pub total_chapters: i64,
    pub cached_chapters: i64,
    pub unread_new_chapters: i64,
    pub current_chapter_idx: i64,
    pub avg_latency_ms: Option<i64>,
    pub purify_enabled: bool,
    pub last_checked_at: i64,
    pub alt_source_count: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredSourceRow {
    pub source_url: String,
    pub name: String,
    pub source_group: String,
    pub raw_json: String,
    pub subscription_url: String,
    pub enabled: bool,
    pub custom_order: i64,
    pub concurrent_rate: String,
    pub has_explore: bool,
    pub has_js: bool,
    pub needs_verify: bool,
    /// "fast" | "stable" | "verify" | "muted"
    pub health_tier: String,
    pub health_score: f64,
    pub avg_latency_ms: Option<i64>,
    pub consecutive_failures: i64,
    pub last_ok_at: i64,
    pub last_err_msg: String,
    pub variable_json: String,
    pub updated_at: i64,
}

impl StoredSourceRow {
    pub fn parsed(&self) -> Option<LegadoBookSource> {
        serde_json::from_str(&self.raw_json).ok()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredChapterMeta {
    pub chapter_idx: i64,
    pub title: String,
    pub norm_num: Option<i64>,
    pub norm_title: String,
    pub chapter_url: String,
    pub cached: bool,
    pub word_count: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurifyRuleRow {
    pub id: String,
    pub scope: String,
    pub name: String,
    pub pattern: String,
    pub replacement: String,
    pub is_regex: bool,
    pub enabled: bool,
    pub created_at: i64,
}

pub fn list_sources(db: &BookDb) -> Result<Vec<StoredSourceRow>> {
    let mut stmt = db.conn().prepare(
        "SELECT source_url, name, source_group, raw_json, subscription_url,
                enabled, custom_order, concurrent_rate, has_explore, has_js,
                needs_verify, health_tier, health_score, avg_latency_ms,
                consecutive_failures, last_ok_at, last_err_msg, variable_json, updated_at
         FROM legado_sources
         ORDER BY CASE health_tier
                    WHEN 'fast' THEN 0
                    WHEN 'stable' THEN 1
                    WHEN 'verify' THEN 2
                    ELSE 3
                  END,
                  enabled DESC,
                  health_score DESC,
                  custom_order ASC,
                  name ASC",
    )?;
    let rows = stmt
        .query_map([], |r| {
            Ok(StoredSourceRow {
                source_url: r.get(0)?,
                name: r.get(1)?,
                source_group: r.get(2)?,
                raw_json: r.get(3)?,
                subscription_url: r.get(4)?,
                enabled: r.get::<_, i64>(5)? != 0,
                custom_order: r.get(6)?,
                concurrent_rate: r.get(7)?,
                has_explore: r.get::<_, i64>(8)? != 0,
                has_js: r.get::<_, i64>(9)? != 0,
                needs_verify: r.get::<_, i64>(10)? != 0,
                health_tier: r.get(11)?,
                health_score: r.get(12)?,
                avg_latency_ms: r.get(13)?,
                consecutive_failures: r.get(14)?,
                last_ok_at: r.get(15)?,
                last_err_msg: r.get(16)?,
                variable_json: r.get(17)?,
                updated_at: r.get(18)?,
            })
        })?
        .filter_map(Result::ok)
        .collect();
    Ok(rows)
}

pub fn get_source(db: &BookDb, source_url: &str) -> Result<Option<StoredSourceRow>> {
    db.conn()
        .query_row(
            "SELECT source_url, name, source_group, raw_json, subscription_url,
                    enabled, custom_order, concurrent_rate, has_explore, has_js,
                    needs_verify, health_tier, health_score, avg_latency_ms,
                    consecutive_failures, last_ok_at, last_err_msg, variable_json, updated_at
             FROM legado_sources WHERE source_url = ?1",
            params![source_url.trim().trim_end_matches('/')],
            |r| {
                Ok(StoredSourceRow {
                    source_url: r.get(0)?,
                    name: r.get(1)?,
                    source_group: r.get(2)?,
                    raw_json: r.get(3)?,
                    subscription_url: r.get(4)?,
                    enabled: r.get::<_, i64>(5)? != 0,
                    custom_order: r.get(6)?,
                    concurrent_rate: r.get(7)?,
                    has_explore: r.get::<_, i64>(8)? != 0,
                    has_js: r.get::<_, i64>(9)? != 0,
                    needs_verify: r.get::<_, i64>(10)? != 0,
                    health_tier: r.get(11)?,
                    health_score: r.get(12)?,
                    avg_latency_ms: r.get(13)?,
                    consecutive_failures: r.get(14)?,
                    last_ok_at: r.get(15)?,
                    last_err_msg: r.get(16)?,
                    variable_json: r.get(17)?,
                    updated_at: r.get(18)?,
                })
            },
        )
        .optional()
        .map_err(Into::into)
}

/// Inserts or updates imported sources while preserving local cookies, variables, and enabled flags on update.
pub fn upsert_sources(
    db: &BookDb,
    sources: &[LegadoBookSource],
    subscription_url: &str,
) -> Result<(usize, usize)> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut added = 0usize;
    let mut updated = 0usize;
    for s in sources {
        let key = s.book_source_url.trim().trim_end_matches('/').to_string();
        if key.is_empty() {
            continue;
        }
        let raw_json = serde_json::to_string(s)?;
        let group = s.book_source_group.as_deref().unwrap_or("").trim().to_string();
        let rate = s.concurrent_rate.as_deref().unwrap_or("").trim().to_string();
        let has_explore = s.has_explore();
        let has_js = s.has_js();
        let needs_verify = s.needs_verify_hint();
        let broken = s.is_likely_broken_hint();
        let init_tier = if needs_verify {
            "verify"
        } else if broken {
            "muted"
        } else {
            "stable"
        };
        let init_score = if needs_verify {
            60.0
        } else if broken {
            20.0
        } else {
            75.0
        };
        let existing: Option<i64> = db
            .conn()
            .query_row(
                "SELECT 1 FROM legado_sources WHERE source_url = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()?;
        if existing.is_some() {
            db.conn().execute(
                "UPDATE legado_sources
                 SET name = ?2, source_group = ?3, raw_json = ?4,
                     subscription_url = CASE WHEN ?5 != '' THEN ?5 ELSE subscription_url END,
                     concurrent_rate = ?6, has_explore = ?7, has_js = ?8,
                     updated_at = ?9
                 WHERE source_url = ?1",
                params![
                    key,
                    s.book_source_name.trim(),
                    group,
                    raw_json,
                    subscription_url.trim(),
                    rate,
                    has_explore as i64,
                    has_js as i64,
                    now
                ],
            )?;
            updated += 1;
        } else {
            db.conn().execute(
                "INSERT INTO legado_sources
                 (source_url, name, source_group, raw_json, subscription_url,
                  enabled, custom_order, concurrent_rate, has_explore, has_js,
                  needs_verify, health_tier, health_score, avg_latency_ms,
                  consecutive_failures, last_ok_at, last_err_msg, variable_json, updated_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,NULL,0,0,'','{}',?14)",
                params![
                    key,
                    s.book_source_name.trim(),
                    group,
                    raw_json,
                    subscription_url.trim(),
                    (!broken) as i64,
                    s.custom_order,
                    rate,
                    has_explore as i64,
                    has_js as i64,
                    needs_verify as i64,
                    init_tier,
                    init_score,
                    now
                ],
            )?;
            added += 1;
        }
    }
    Ok((added, updated))
}

pub fn set_source_enabled(db: &BookDb, source_url: &str, enabled: bool) -> Result<()> {
    db.conn().execute(
        "UPDATE legado_sources SET enabled = ?2 WHERE source_url = ?1",
        params![source_url.trim().trim_end_matches('/'), enabled as i64],
    )?;
    Ok(())
}

pub fn delete_source(db: &BookDb, source_url: &str) -> Result<()> {
    let key = source_url.trim().trim_end_matches('/');
    db.conn()
        .execute("DELETE FROM legado_sources WHERE source_url = ?1", params![key])?;
    db.conn()
        .execute("DELETE FROM legado_cookies WHERE source_origin = ?1", params![key])?;
    Ok(())
}

pub fn update_source_health(
    db: &BookDb,
    source_url: &str,
    ok: bool,
    latency_ms: Option<i64>,
    needs_verify: bool,
    err_msg: &str,
) -> Result<()> {
    let key = source_url.trim().trim_end_matches('/');
    let now = chrono::Utc::now().timestamp_millis();
    let cur: Option<(f64, Option<i64>, i64)> = db
        .conn()
        .query_row(
            "SELECT health_score, avg_latency_ms, consecutive_failures FROM legado_sources WHERE source_url = ?1",
            params![key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((old_score, old_lat, old_fail)) = cur else {
        return Ok(());
    };
    if ok {
        let lat = latency_ms.unwrap_or(500).max(10);
        let new_lat = match old_lat {
            Some(prev) => ((prev as f64 * 0.6) + (lat as f64 * 0.4)).round() as i64,
            None => lat,
        };
        let target_score = if new_lat < 400 {
            96.0
        } else if new_lat < 1200 {
            82.0
        } else {
            70.0
        };
        let new_score = old_score * 0.5 + target_score * 0.5;
        let tier = if new_lat < 420 { "fast" } else { "stable" };
        db.conn().execute(
            "UPDATE legado_sources
             SET health_tier = ?2, health_score = ?3, avg_latency_ms = ?4,
                 consecutive_failures = 0, needs_verify = 0, last_ok_at = ?5, last_err_msg = '',
                 updated_at = ?5
             WHERE source_url = ?1",
            params![key, tier, new_score, new_lat, now],
        )?;
    } else if needs_verify {
        db.conn().execute(
            "UPDATE legado_sources
             SET health_tier = 'verify', needs_verify = 1, last_err_msg = ?2, updated_at = ?3
             WHERE source_url = ?1",
            params![key, err_msg, now],
        )?;
    } else {
        let fails = old_fail + 1;
        let new_score = (old_score * 0.65).max(5.0);
        let tier = if fails >= 2 || old_lat.is_none() {
            "muted"
        } else {
            "stable"
        };
        db.conn().execute(
            "UPDATE legado_sources
             SET health_tier = ?2, health_score = ?3, consecutive_failures = ?4,
                 last_err_msg = ?5, updated_at = ?6
             WHERE source_url = ?1",
            params![key, tier, new_score, fails, err_msg, now],
        )?;
    }
    Ok(())
}

pub fn get_source_variable(db: &BookDb, source_url: &str) -> String {
    db.conn()
        .query_row(
            "SELECT variable_json FROM legado_sources WHERE source_url = ?1",
            params![source_url.trim().trim_end_matches('/')],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or_else(|| "{}".to_string())
}

pub fn set_source_variable(db: &BookDb, source_url: &str, value: &str) -> Result<()> {
    db.conn().execute(
        "UPDATE legado_sources SET variable_json = ?2 WHERE source_url = ?1",
        params![source_url.trim().trim_end_matches('/'), value],
    )?;
    Ok(())
}

// ── Cookies (isolated by source_origin) ─────────────────────────────────────

pub fn get_cookie_header(db: &BookDb, source_origin: &str, url: &reqwest::Url) -> String {
    if !super::transport::same_origin(source_origin, url) {
        return String::new();
    }
    let host_low = url.host_str().unwrap_or_default();
    let now = chrono::Utc::now().timestamp();
    let Ok(mut stmt) = db.conn().prepare(
        "SELECT domain, name, value, expires_at, path FROM legado_cookies WHERE source_origin = ?1 ORDER BY length(path) DESC",
    ) else {
        return String::new();
    };
    let mut pairs = Vec::new();
    if let Ok(rows) = stmt.query_map(params![source_origin.trim_end_matches('/')], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, i64>(3)?,
            r.get::<_, String>(4)?,
        ))
    }) {
        for (domain, name, value, exp, path) in rows.filter_map(Result::ok) {
            if exp > 0 && exp <= now {
                continue;
            }
            let d = domain.trim_start_matches('.').to_ascii_lowercase();
            let matches_path = url.path() == path
                || url
                    .path()
                    .strip_prefix(&path)
                    .is_some_and(|rest| path.ends_with('/') || rest.starts_with('/'));
            if !d.is_empty() && host_low == d && matches_path {
                pairs.push(format!("{name}={value}"));
            }
        }
    }
    pairs.join("; ")
}

pub fn save_cookie_pair(
    db: &BookDb,
    source_origin: &str,
    domain: &str,
    path: &str,
    name: &str,
    value: &str,
    expires_at: i64,
) -> Result<()> {
    if name.trim().is_empty() {
        return Ok(());
    }
    db.conn().execute(
        "INSERT INTO legado_cookies (source_origin, domain, path, name, value, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(source_origin, domain, path, name)
         DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at",
        params![
            source_origin.trim_end_matches('/'),
            domain.to_ascii_lowercase(),
            if path.is_empty() { "/" } else { path },
            name.trim(),
            value,
            expires_at
        ],
    )?;
    Ok(())
}

pub fn clear_cookies(db: &BookDb, source_origin: &str) -> Result<()> {
    db.conn().execute(
        "DELETE FROM legado_cookies WHERE source_origin = ?1",
        params![source_origin.trim_end_matches('/')],
    )?;
    Ok(())
}

// ── Serial Books & Chapters ─────────────────────────────────────────────────

pub fn get_serial_meta_map(db: &BookDb) -> HashMap<String, SerialBookMeta> {
    let mut map = HashMap::new();
    let Ok(mut stmt) = db.conn().prepare(
        "SELECT b.book_id, b.active_source_url, b.source_name, b.book_url, b.toc_url,
                b.latest_chapter_title, b.total_chapters,
                (SELECT COUNT(*) FROM legado_chapters c WHERE c.book_id = b.book_id AND c.body_html != ''),
                b.unread_new_chapters, b.current_chapter_idx, s.avg_latency_ms,
                b.purify_enabled, b.last_checked_at, b.alt_sources_json
         FROM legado_books b
         LEFT JOIN legado_sources s ON s.source_url = b.active_source_url",
    ) else {
        return map;
    };
    if let Ok(rows) = stmt.query_map([], |r| {
        let book_id: String = r.get(0)?;
        let alt_json: String = r.get(13)?;
        let alt_count = serde_json::from_str::<Vec<serde_json::Value>>(&alt_json)
            .map(|v| v.len() as i64)
            .unwrap_or(0);
        Ok((
            book_id,
            SerialBookMeta {
                active_source_url: r.get(1)?,
                source_name: r.get(2)?,
                book_url: r.get(3)?,
                toc_url: r.get(4)?,
                latest_chapter_title: r.get(5)?,
                total_chapters: r.get(6)?,
                cached_chapters: r.get(7)?,
                unread_new_chapters: r.get(8)?,
                current_chapter_idx: r.get(9)?,
                avg_latency_ms: r.get(10)?,
                purify_enabled: r.get::<_, i64>(11)? != 0,
                last_checked_at: r.get(12)?,
                alt_source_count: alt_count,
            },
        ))
    }) {
        for (id, meta) in rows.filter_map(Result::ok) {
            map.insert(id, meta);
        }
    }
    map
}

pub fn attach_serial_meta(db: &BookDb, books: &mut [BookItem]) {
    if !books.iter().any(|b| b.format == "legado") {
        return;
    }
    let map = get_serial_meta_map(db);
    for b in books {
        if b.format == "legado" {
            b.serial_meta = map.get(&b.id).cloned();
        }
    }
}

pub fn get_serial_meta(db: &BookDb, book_id: &str) -> Option<SerialBookMeta> {
    db.conn()
        .query_row(
            "SELECT b.active_source_url, b.source_name, b.book_url, b.toc_url,
                    b.latest_chapter_title, b.total_chapters,
                    (SELECT COUNT(*) FROM legado_chapters c WHERE c.book_id = b.book_id AND c.body_html != ''),
                    b.unread_new_chapters, b.current_chapter_idx, s.avg_latency_ms,
                    b.purify_enabled, b.last_checked_at, b.alt_sources_json
             FROM legado_books b
             LEFT JOIN legado_sources s ON s.source_url = b.active_source_url
             WHERE b.book_id = ?1",
            params![book_id],
            |r| {
                let alt_json: String = r.get(12)?;
                let alt_count = serde_json::from_str::<Vec<serde_json::Value>>(&alt_json)
                    .map(|v| v.len() as i64)
                    .unwrap_or(0);
                Ok(SerialBookMeta {
                    active_source_url: r.get(0)?,
                    source_name: r.get(1)?,
                    book_url: r.get(2)?,
                    toc_url: r.get(3)?,
                    latest_chapter_title: r.get(4)?,
                    total_chapters: r.get(5)?,
                    cached_chapters: r.get(6)?,
                    unread_new_chapters: r.get(7)?,
                    current_chapter_idx: r.get(8)?,
                    avg_latency_ms: r.get(9)?,
                    purify_enabled: r.get::<_, i64>(10)? != 0,
                    last_checked_at: r.get(11)?,
                    alt_source_count: alt_count,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
}

pub fn list_chapters_meta(db: &BookDb, book_id: &str) -> Result<Vec<StoredChapterMeta>> {
    let mut stmt = db.conn().prepare(
        "SELECT chapter_idx, title, norm_num, norm_title, chapter_url,
                CASE WHEN body_html != '' THEN 1 ELSE 0 END, word_count
         FROM legado_chapters
         WHERE book_id = ?1
         ORDER BY chapter_idx ASC",
    )?;
    let rows = stmt
        .query_map(params![book_id], |r| {
            Ok(StoredChapterMeta {
                chapter_idx: r.get(0)?,
                title: r.get(1)?,
                norm_num: r.get(2)?,
                norm_title: r.get(3)?,
                chapter_url: r.get(4)?,
                cached: r.get::<_, i64>(5)? != 0,
                word_count: r.get(6)?,
            })
        })?
        .filter_map(Result::ok)
        .collect();
    Ok(rows)
}

pub fn get_chapter_body(db: &BookDb, book_id: &str, chapter_idx: i64) -> Result<Option<(String, String, String)>> {
    db.conn()
        .query_row(
            "SELECT title, chapter_url, body_html FROM legado_chapters WHERE book_id = ?1 AND chapter_idx = ?2",
            params![book_id, chapter_idx],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(Into::into)
}

pub fn save_chapter_body(
    db: &BookDb,
    book_id: &str,
    chapter_idx: i64,
    body_html: &str,
    body_text: &str,
) -> Result<()> {
    let now = chrono::Utc::now().timestamp_millis();
    let wc = body_text.chars().filter(|c| !c.is_whitespace()).count() as i64;
    db.conn().execute(
        "UPDATE legado_chapters
         SET body_html = ?3, body_text = ?4, word_count = ?5, cached_at = ?6
         WHERE book_id = ?1 AND chapter_idx = ?2",
        params![book_id, chapter_idx, body_html, body_text, wc, now],
    )?;
    db.conn().execute(
        "UPDATE legado_books
         SET cached_chapters = (SELECT COUNT(*) FROM legado_chapters WHERE book_id = ?1 AND body_html != '')
         WHERE book_id = ?1",
        params![book_id],
    )?;
    Ok(())
}

pub fn list_purify_rules(db: &BookDb, scope_filter: Option<&str>) -> Result<Vec<PurifyRuleRow>> {
    let mut stmt = db.conn().prepare(
        "SELECT id, scope, name, pattern, replacement, is_regex, enabled, created_at
         FROM legado_purify_rules ORDER BY created_at DESC",
    )?;
    let rows: Vec<PurifyRuleRow> = stmt
        .query_map([], |r| {
            Ok(PurifyRuleRow {
                id: r.get(0)?,
                scope: r.get(1)?,
                name: r.get(2)?,
                pattern: r.get(3)?,
                replacement: r.get(4)?,
                is_regex: r.get::<_, i64>(5)? != 0,
                enabled: r.get::<_, i64>(6)? != 0,
                created_at: r.get(7)?,
            })
        })?
        .filter_map(Result::ok)
        .filter(|r| match scope_filter {
            None | Some("") => true,
            Some(sf) => r.scope == "global" || r.scope == sf,
        })
        .collect();
    Ok(rows)
}

pub fn add_purify_rule(
    db: &BookDb,
    scope: &str,
    name: &str,
    pattern: &str,
    replacement: &str,
    is_regex: bool,
) -> Result<PurifyRuleRow> {
    let now = chrono::Utc::now().timestamp_millis();
    let id = format!("pr-{:x}", now ^ (pattern.len() as i64 * 997));
    db.conn().execute(
        "INSERT INTO legado_purify_rules (id, scope, name, pattern, replacement, is_regex, enabled, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7)",
        params![id, scope, name, pattern, replacement, is_regex as i64, now],
    )?;
    Ok(PurifyRuleRow {
        id,
        scope: scope.to_string(),
        name: name.to_string(),
        pattern: pattern.to_string(),
        replacement: replacement.to_string(),
        is_regex,
        enabled: true,
        created_at: now,
    })
}

pub fn delete_purify_rule(db: &BookDb, id: &str) -> Result<()> {
    db.conn()
        .execute("DELETE FROM legado_purify_rules WHERE id = ?1", params![id])?;
    Ok(())
}
