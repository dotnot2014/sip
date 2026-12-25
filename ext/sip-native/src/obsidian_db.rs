/**
 * [INPUT]: depends on rusqlite, serde, serde_json, chrono, rss_db::{RssDb, HighlightItem}
 * [OUTPUT]: 提供本地文件夹、文章笔记与外部划线的数据库操作。复扫时保留浏览器的原定位和最新译文。旧文件缺少译文时沿用已存值。
 * [POS]: 显示名只在 Sip 内更新。目录、文件与来源 ID 保持不变。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::{HighlightItem, RssDb};
use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianSource {
    pub id: String,
    pub name: String,
    pub folder_path: String,
    pub vault_root: String,
    pub recursive: bool,
    /// "managed_block" | "readonly"
    pub writeback_mode: String,
    #[serde(default)]
    pub group_name: String,
    pub enabled: bool,
    pub file_count: i64,
    pub unread_count: i64,
    pub last_scan_at: i64,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPreferences {
    pub id: String,
    pub name: String,
    pub writeback_mode: String,
    #[serde(default)]
    pub folder_path: Option<String>,
}

impl RssDb {
    pub fn update_folder_preferences(&self, prefs: &FolderPreferences) -> Result<bool> {
        let name = prefs.name.trim();
        anyhow::ensure!(!name.is_empty(), "请填写名称");
        anyhow::ensure!(matches!(prefs.writeback_mode.as_str(), "managed_block" | "readonly"), "请选择读写方式");

        let mut path_changed = false;
        let new_folder: Option<(String, String)> = if let Some(raw) = prefs.folder_path.as_deref() {
            let trimmed = crate::obsidian_source::normalize_folder_path_str(raw);
            if !trimmed.is_empty() {
                let pb = std::path::PathBuf::from(&trimmed);
                anyhow::ensure!(pb.is_dir(), "文件夹不存在：{trimmed}");
                let canon_pb = std::fs::canonicalize(&pb).unwrap_or(pb);
                let canon = crate::obsidian_source::normalize_folder_path(&canon_pb);
                let current_path: Option<String> = self
                    .conn()
                    .query_row(
                        "SELECT folder_path FROM obsidian_sources WHERE id=?1",
                        params![prefs.id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if current_path.as_deref() != Some(canon.as_str()) {
                    for other in self.list_obsidian_sources()? {
                        if other.id == prefs.id {
                            continue;
                        }
                        let p = std::path::Path::new(&canon);
                        let old = std::path::Path::new(&other.folder_path);
                        if p == old || (other.recursive && p.starts_with(old)) || old.starts_with(p) {
                            anyhow::bail!("与已添加的「{}」重复，请选择其他文件夹", other.name);
                        }
                    }
                    let vault_root = crate::obsidian_source::detect_vault_root(std::path::Path::new(&canon));
                    path_changed = true;
                    Some((canon, vault_root))
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };

        let tx = self.conn().unchecked_transaction()?;
        let changed = if let Some((ref folder_path, ref vault_root)) = new_folder {
            tx.execute(
                "UPDATE obsidian_sources SET name=?1, writeback_mode=?2, folder_path=?3, vault_root=?4 WHERE id=?5",
                params![name, prefs.writeback_mode, folder_path, vault_root, prefs.id],
            )?
        } else {
            tx.execute(
                "UPDATE obsidian_sources SET name=?1, writeback_mode=?2 WHERE id=?3",
                params![name, prefs.writeback_mode, prefs.id],
            )?
        };
        anyhow::ensure!(changed == 1, "文件夹已移除");
        tx.execute(
            "UPDATE articles SET source_name=?1 WHERE source_id=?2 AND origin='obsidian'",
            params![name, prefs.id],
        )?;
        tx.commit()?;
        Ok(path_changed)
    }

    pub fn set_obsidian_source_group(&self, id: &str, group_name: &str) -> Result<()> {
        let trimmed = group_name.trim();
        self.conn().execute(
            "UPDATE obsidian_sources SET group_name = ?2 WHERE id = ?1",
            params![id, trimmed],
        )?;
        if !trimmed.is_empty() {
            let _ = self.create_feed_folder(trimmed);
        }
        Ok(())
    }

    pub fn list_obsidian_sources(&self) -> Result<Vec<ObsidianSource>> {
        let mut stmt = self.conn().prepare(
            "SELECT os.id, os.name, os.folder_path, os.vault_root, os.recursive,
                    os.writeback_mode, os.enabled, os.file_count, os.last_scan_at, os.created_at,
                    (SELECT COUNT(*) FROM articles a
                     WHERE a.source_id = os.id AND a.origin = 'obsidian'
                       AND a.id NOT IN (SELECT article_id FROM read_state)) AS unread_count,
                    COALESCE(os.group_name, '') AS group_name
             FROM obsidian_sources os
             ORDER BY os.created_at ASC, os.name ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ObsidianSource {
                id: r.get(0)?,
                name: r.get(1)?,
                folder_path: r.get(2)?,
                vault_root: r.get(3)?,
                recursive: r.get::<_, i32>(4)? != 0,
                writeback_mode: r.get(5)?,
                group_name: r.get(11)?,
                enabled: r.get::<_, i32>(6)? != 0,
                file_count: r.get(7)?,
                last_scan_at: r.get(8)?,
                created_at: r.get(9)?,
                unread_count: r.get(10)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn get_obsidian_source(&self, id: &str) -> Result<Option<ObsidianSource>> {
        Ok(self
            .list_obsidian_sources()?
            .into_iter()
            .find(|s| s.id == id))
    }

    pub fn upsert_obsidian_source(
        &self,
        name: &str,
        folder_path: &str,
        vault_root: &str,
        recursive: bool,
        writeback_mode: &str,
    ) -> Result<ObsidianSource> {
        let now = chrono::Utc::now().timestamp_millis();
        let existing_id: Option<String> = self
            .conn()
            .query_row(
                "SELECT id FROM obsidian_sources WHERE folder_path = ?1",
                params![folder_path],
                |r| r.get(0),
            )
            .optional()?;
        let id = existing_id
            .unwrap_or_else(|| format!("obs:{}", crate::rss_api::sha256_short(folder_path)));
        let mode = if writeback_mode == "readonly" {
            "readonly"
        } else {
            "managed_block"
        };
        self.conn().execute(
            "INSERT INTO obsidian_sources(
                id, name, folder_path, vault_root, recursive, writeback_mode, enabled, file_count, last_scan_at, created_at
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, 1, 0, 0, ?7)
             ON CONFLICT(folder_path) DO UPDATE SET
               name = excluded.name,
               vault_root = excluded.vault_root,
               recursive = excluded.recursive,
               writeback_mode = excluded.writeback_mode,
               enabled = 1",
            params![
                id,
                name.trim(),
                folder_path,
                vault_root,
                if recursive { 1 } else { 0 },
                mode,
                now
            ],
        )?;
        self.get_obsidian_source(&id)?
            .ok_or_else(|| anyhow::anyhow!("failed to reload obsidian source"))
    }

    pub fn update_obsidian_source_stats(&self, id: &str, file_count: i64) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        self.conn().execute(
            "UPDATE obsidian_sources SET file_count = ?2, last_scan_at = ?3 WHERE id = ?1",
            params![id, file_count, now],
        )?;
        Ok(())
    }

    pub fn delete_obsidian_source(&self, id: &str) -> Result<()> {
        self.conn().execute(
            "DELETE FROM articles WHERE source_id = ?1 AND origin = 'obsidian'",
            params![id],
        )?;
        self.conn()
            .execute("DELETE FROM obsidian_sources WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn prune_missing_obsidian_docs(&self, source_id: &str, keep_ids: &[String]) -> Result<usize> {
        let mut stmt = self
            .conn()
            .prepare("SELECT id FROM articles WHERE source_id = ?1 AND origin = 'obsidian'")?;
        let existing: Vec<String> = stmt
            .query_map(params![source_id], |r| r.get(0))?
            .filter_map(|r| r.ok())
            .collect();
        let keep: std::collections::HashSet<&str> = keep_ids.iter().map(|s| s.as_str()).collect();
        let mut removed = 0usize;
        for id in existing {
            if !keep.contains(id.as_str()) {
                self.conn()
                    .execute("DELETE FROM article_meta WHERE article_id = ?1", params![id])?;
                self.conn()
                    .execute("DELETE FROM articles WHERE id = ?1", params![id])?;
                removed += 1;
            }
        }
        Ok(removed)
    }

    pub fn upsert_article_meta(
        &self,
        article_id: &str,
        local_path: Option<&str>,
        labels: Option<&[String]>,
        doc_note: Option<&str>,
        triage_status: Option<&str>,
        reading_minutes: Option<i32>,
        content_hash: Option<&str>,
    ) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        let cur: Option<(Option<String>, String, String, String, i32, String)> = self
            .conn()
            .query_row(
                "SELECT local_path, labels_json, doc_note, triage_status, reading_minutes, content_hash
                 FROM article_meta WHERE article_id = ?1",
                params![article_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
            )
            .optional()?;
        let (c_path, c_labels, c_note, c_triage, c_mins, c_hash) =
            cur.unwrap_or((None, "[]".into(), String::new(), String::new(), 0, String::new()));

        let next_path = local_path.map(str::to_string).or(c_path);
        let next_labels = match labels {
            Some(list) => {
                let mut clean: Vec<String> = list
                    .iter()
                    .map(|s| s.trim().trim_start_matches('#').to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                clean.sort();
                clean.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
                serde_json::to_string(&clean).unwrap_or_else(|_| "[]".to_string())
            }
            None => c_labels,
        };
        let next_note = doc_note.map(str::to_string).unwrap_or(c_note);
        let next_triage = triage_status.map(str::to_string).unwrap_or(c_triage);
        let next_mins = reading_minutes.unwrap_or(c_mins);
        let next_hash = content_hash.map(str::to_string).unwrap_or(c_hash);

        self.conn().execute(
            "INSERT INTO article_meta(
                article_id, local_path, labels_json, doc_note, triage_status, reading_minutes, content_hash, updated_at
             ) VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(article_id) DO UPDATE SET
               local_path = excluded.local_path,
               labels_json = excluded.labels_json,
               doc_note = excluded.doc_note,
               triage_status = excluded.triage_status,
               reading_minutes = excluded.reading_minutes,
               content_hash = excluded.content_hash,
               updated_at = excluded.updated_at",
            params![
                article_id,
                next_path,
                next_labels,
                next_note,
                next_triage,
                next_mins,
                next_hash,
                now
            ],
        )?;
        Ok(())
    }

    pub fn get_article_content_hash(&self, article_id: &str) -> Option<String> {
        self.conn()
            .query_row(
                "SELECT content_hash FROM article_meta JOIN articles ON articles.id=article_meta.article_id WHERE article_id = ?1",
                params![article_id],
                |r| r.get(0),
            )
            .ok()
    }

    pub fn list_all_labels(&self) -> Vec<String> {
        let mut counts: std::collections::HashMap<String, (String, usize)> =
            std::collections::HashMap::new();
        if let Ok(mut stmt) = self
            .conn()
            .prepare("SELECT labels_json FROM article_meta WHERE labels_json != '[]'")
        {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for raw in rows.flatten() {
                    if let Ok(list) = serde_json::from_str::<Vec<String>>(&raw) {
                        for label in list {
                            let clean = label.trim().trim_start_matches('#');
                            if !clean.is_empty() {
                                let key = clean.to_lowercase();
                                let entry = counts
                                    .entry(key)
                                    .or_insert_with(|| (clean.to_string(), 0));
                                entry.1 += 1;
                            }
                        }
                    }
                }
            }
        }
        let mut items: Vec<(String, usize)> = counts.into_values().collect();
        items.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase())));
        items.into_iter().map(|(label, _)| label).collect()
    }

    pub fn list_highlights_for_source(&self, source_id: &str) -> Result<Vec<HighlightItem>> {
        let mut stmt = self.conn().prepare(
            "SELECT id, source_kind, source_id, source_title, source_author, source_url,
                    quote_orig, quote_zh, note, time_label, timestamp_sec, created_at,
                    COALESCE(color, 'amber'), COALESCE(tags_json, '[]'),
                    COALESCE(anchor_json, '{}'), COALESCE(position_order, 0), COALESCE(external_id, ''),
                    COALESCE(color_updated_at, 0)
             FROM highlights
             WHERE source_id = ?1 AND deleted_at IS NULL
             ORDER BY position_order ASC, created_at ASC",
        )?;
        let rows = stmt.query_map(params![source_id], |r| {
            let tags_raw: String = r.get(13)?;
            let tags = serde_json::from_str::<Vec<String>>(&tags_raw).unwrap_or_default();
            Ok(HighlightItem {
                id: r.get(0)?,
                source_kind: r.get(1)?,
                source_id: r.get(2)?,
                source_title: r.get(3)?,
                source_author: r.get(4)?,
                source_url: r.get(5)?,
                quote_orig: r.get(6)?,
                quote_zh: r.get(7)?,
                note: r.get(8)?,
                time_label: r.get(9)?,
                timestamp_sec: r.get(10)?,
                created_at: r.get(11)?,
                color: r.get(12)?,
                tags,
                anchor_json: r.get(14)?,
                position_order: r.get(15)?,
                external_id: r.get(16)?,
                color_updated_at: r.get(17)?,
            })
        })?;
        Ok(rows.filter_map(|r| r.ok()).collect())
    }

    pub fn upsert_external_highlight(&self, h: &HighlightItem) -> Result<()> {
        // 管理块只可更新同一篇已有划线。手机或其他电脑带回的旧稿不能清除本机换译。
        if h.external_id.starts_with("obs_managed:")
            && let Some(previous) = self.get_highlight(&h.id)?
        {
            if previous.source_id != h.source_id {
                return Ok(());
            }
            let (color, note) = crate::rss_db::clean_highlight_color_and_note(&h.color, &h.note);
            // 旧版将多行显示为一行。外部编辑只改颜色时保留原换行。
            let quote = if previous.quote_orig.replace('\n', " ") == h.quote_orig {
                &previous.quote_orig
            } else {
                &h.quote_orig
            };
            let note = if previous.note.replace('\n', " ") == note {
                &previous.note
            } else {
                &note
            };
            let browser = previous.external_id.starts_with("ext-hl:");
            let translation = if h.quote_zh.is_empty() || (browser && !previous.quote_zh.is_empty())
            {
                &previous.quote_zh
            } else {
                &h.quote_zh
            };
            let anchor = if browser || h.anchor_json == "{}" {
                &previous.anchor_json
            } else {
                &h.anchor_json
            };
            if previous.color == color
                && *quote == previous.quote_orig
                && *note == previous.note
                && *translation == previous.quote_zh
                && *anchor == previous.anchor_json
            {
                return Ok(());
            }
            self.conn().execute(
                "UPDATE highlights SET color=?1, note=?2, quote_orig=?3, quote_zh=?4,
                 anchor_json=?5 WHERE id=?6",
                params![color, note, quote, translation, anchor, h.id],
            )?;
            return Ok(());
        }
        if h.external_id.is_empty() {
            return self.insert_highlight(h);
        }
        let existing: Option<String> = self
            .conn()
            .query_row(
                "SELECT id FROM highlights WHERE external_id = ?1 LIMIT 1",
                params![h.external_id],
                |r| r.get(0),
            )
            .optional()?;
        let mut next = h.clone();
        if let Some(eid) = existing {
            next.id = eid;
        }
        self.insert_highlight(&next)
    }

    pub fn list_obsidian_allowed_roots(&self) -> Vec<String> {
        let mut roots = Vec::new();
        if let Ok(sources) = self.list_obsidian_sources() {
            for s in sources {
                if !s.folder_path.is_empty() {
                    roots.push(s.folder_path);
                }
                if !s.vault_root.is_empty() {
                    roots.push(s.vault_root);
                }
            }
        }
        roots
    }
}
