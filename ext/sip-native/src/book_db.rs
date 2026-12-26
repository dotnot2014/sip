/**
 * [INPUT]: book_import 通过 restore_book_file 修复遗失的原件。desktop_files 解析用户指定的书库位置。depends on rusqlite, serde, serde_json, sha2, hex, chrono, assets/starter-books/
 * [OUTPUT]: 按书籍编号保存术语表、笔迹和文本框。移除失效封面时标记同步。保存在线书来源、章节、站点凭据和正文净化规则。exports BookDb SQLite engine, BookItem/BookBookmark/BookChatSession/BookPrompt/BookAppearance 多目录配置, and 6-book starter library seeder
 * [POS]: Local SQLite persistence layer for Sip Ebook Bookshelf, reading continuity, bookmarks, AI reading chats/drafts/prompts, and book settings
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

// Bundled public-domain starter EPUBs + covers (from Qiaomu Reader)
const STARTER_EDITIONS_JSON: &str = include_str!("../assets/starter-books/editions.json");
const STARTER_BOOKS_DATA: &[(&str, &[u8], &[u8])] = &[
    (
        "7337",
        include_bytes!("../assets/starter-books/7337.epub"),
        include_bytes!("../assets/starter-books/covers/7337.jpg"),
    ),
    (
        "52323",
        include_bytes!("../assets/starter-books/52323.epub"),
        include_bytes!("../assets/starter-books/covers/52323.jpg"),
    ),
    (
        "24047",
        include_bytes!("../assets/starter-books/24047.epub"),
        include_bytes!("../assets/starter-books/covers/24047.jpg"),
    ),
    (
        "2680",
        include_bytes!("../assets/starter-books/2680.epub"),
        include_bytes!("../assets/starter-books/covers/2680.jpg"),
    ),
    (
        "43",
        include_bytes!("../assets/starter-books/43.epub"),
        include_bytes!("../assets/starter-books/covers/43.jpg"),
    ),
    (
        "11",
        include_bytes!("../assets/starter-books/11.epub"),
        include_bytes!("../assets/starter-books/covers/11.jpg"),
    ),
];

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookItem {
    pub id: String,
    pub file_path: String,
    pub file_name: String,
    pub format: String,
    pub file_size: i64,
    pub file_hash: String,
    pub title: String,
    pub author: String,
    pub language: String,
    pub cover_path: Option<String>,
    /// "unread" | "reading" | "finished"
    pub status: String,
    pub progress_fraction: f64,
    pub last_cfi: String,
    pub last_page: i64,
    pub total_pages: i64,
    pub current_chapter: String,
    pub reading_seconds: i64,
    pub is_starter: bool,
    pub starter_id: Option<String>,
    pub linked_only: bool,
    pub source_tag: String,
    pub added_at: i64,
    pub last_read_at: i64,
    #[serde(default)]
    pub highlight_count: i64,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: String,
    #[serde(default)]
    pub publisher: String,
    #[serde(default)]
    pub isbn: String,
    #[serde(default)]
    pub rating: f64,
    #[serde(default)]
    pub audio_path: String,
    #[serde(default)]
    pub sync_status: String,
    #[serde(default)]
    pub remote_path: String,
    #[serde(default)]
    pub meta_updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial_meta: Option<crate::book_source::SerialBookMeta>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookBookmark {
    pub id: String,
    pub book_id: String,
    pub label: String,
    pub cfi: String,
    pub page: i64,
    pub fraction: f64,
    pub chapter: String,
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookGroundedSource {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub quote: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookChatTurn {
    pub role: String,
    pub content: String,
    pub model: Option<String>,
    #[serde(default)]
    pub source_quote: Option<String>,
    #[serde(default)]
    pub source_label: Option<String>,
    #[serde(default)]
    pub source_cfi: Option<String>,
    #[serde(default)]
    pub source_page: Option<i64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<BookGroundedSource>,
    #[serde(default)]
    pub interrupted: bool,
    #[serde(default)]
    pub created_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookChatSession {
    pub id: String,
    pub book_id: String,
    pub title: String,
    pub turns: Vec<BookChatTurn>,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookQuickPrompt {
    pub id: String,
    pub name: String,
    pub prompt: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookAppearance {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_book_font")]
    pub font_family: String,
    #[serde(default)]
    pub english_font_family: String,
    #[serde(default)]
    pub english_font_size_offset: i32,
    #[serde(default = "default_font_size")]
    pub font_size: i32,
    #[serde(default = "default_line_height")]
    pub line_height: f64,
    #[serde(default = "default_align")]
    pub text_align: String,
    #[serde(default = "default_columns")]
    pub columns: String,
    #[serde(default = "default_read_mode")]
    pub read_mode: String,
    #[serde(default = "default_true")]
    pub compact_epub_spacers: bool,
    #[serde(default)]
    pub eink: bool,
    #[serde(default = "default_true")]
    pub show_images: bool,
    #[serde(default = "default_translate_to")]
    pub translate_to: String,
    #[serde(default = "default_translate_engine")]
    pub translate_engine: String,
    #[serde(default = "default_import_mode")]
    pub import_mode: String, // "copy" | "link"
    #[serde(default)]
    pub custom_library_dir: String,
    #[serde(default)]
    pub custom_fonts: Vec<CustomFontEntry>,
    #[serde(default)]
    pub selection_toolbar: Vec<String>,
    #[serde(default)]
    pub watch_folder: String,
    #[serde(default)]
    pub watch_folders: Vec<String>,
    #[serde(default = "default_true")]
    pub watch_auto_scrape: bool,
    #[serde(default)]
    pub show_reading_timer: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomFontEntry {
    pub id: String,
    pub name: String,
    pub file_path: String,
}

fn default_theme() -> String { "paper".to_string() }
fn default_book_font() -> String { "LXGW WenKai".to_string() }
fn default_font_size() -> i32 { 18 }
fn default_line_height() -> f64 { 1.85 }
fn default_align() -> String { "left".to_string() }
fn default_columns() -> String { "1".to_string() }
fn default_read_mode() -> String { "paginated".to_string() }
fn default_true() -> bool { true }
fn default_translate_to() -> String { "zh-CN".to_string() }
fn default_translate_engine() -> String { "google".to_string() }
fn default_import_mode() -> String { "copy".to_string() }

impl Default for BookAppearance {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            font_family: default_book_font(),
            english_font_family: String::new(),
            english_font_size_offset: 0,
            font_size: default_font_size(),
            line_height: default_line_height(),
            text_align: default_align(),
            columns: default_columns(),
            read_mode: default_read_mode(),
            compact_epub_spacers: true,
            eink: false,
            show_images: true,
            translate_to: default_translate_to(),
            translate_engine: default_translate_engine(),
            import_mode: default_import_mode(),
            custom_library_dir: String::new(),
            custom_fonts: Vec::new(),
            selection_toolbar: vec![
                "highlight".into(),
                "note".into(),
                "translate".into(),
                "ask".into(),
                "poster".into(),
                "readAloud".into(),
                "copy".into(),
            ],
            watch_folder: String::new(),
            watch_folders: Vec::new(),
            watch_auto_scrape: true,
            show_reading_timer: false,
        }
    }
}

pub fn default_quick_prompts() -> Vec<BookQuickPrompt> {
    vec![
        BookQuickPrompt {
            id: "builtin-explain".into(),
            name: "通俗解释".into(),
            prompt: "请用通俗易懂的语言解释这段内容的核心含义，并补充关键背景知识。".into(),
        },
        BookQuickPrompt {
            id: "builtin-takeaways".into(),
            name: "提炼要点".into(),
            prompt: "请提炼这段内容的核心论点、关键证据与可复用的思维框架，用结构化清单呈现。".into(),
        },
        BookQuickPrompt {
            id: "builtin-example".into(),
            name: "举个例子".into(),
            prompt: "请结合现实生活中的具体案例，举例说明这段内容表达的观点。".into(),
        },
        BookQuickPrompt {
            id: "builtin-critique".into(),
            name: "批判反思".into(),
            prompt: "这段观点有哪些前提假设、局限性或反面视角？请给出理性客观的批判性分析。".into(),
        },
        BookQuickPrompt {
            id: "builtin-quiz".into(),
            name: "出 3 道自测题".into(),
            prompt: "请根据这段内容出 3 道检验理解深度的思考题，并附简明参考答案。".into(),
        },
        BookQuickPrompt {
            id: "builtin-translate".into(),
            name: "精准翻译".into(),
            prompt: "请将这段原文精准、自然地翻译为简体中文，保留作者语气和专业术语一致性。".into(),
        },
        BookQuickPrompt {
            id: "builtin-paper-audit".into(),
            name: "学术批判剖析".into(),
            prompt: "请拒绝套话式摘要，严格对照原文按 5 个维度做技术审稿剖析：1) 核心主张与证据对齐（标出证据不足或夸大之处）；2) 消融实验与核心机制审查（区分真正突破与工程技巧）；3) 关键公式/假设的直觉推演；4) 实验公平性与基线对比；5) 局限盲点与可复用启发。".into(),
        },
    ]
}

pub fn sha256_bytes(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    hex::encode(h.finalize())
}

pub fn supported_book_format(ext: &str) -> Option<&'static str> {
    match ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "epub" => Some("epub"),
        "pdf" => Some("pdf"),
        "mobi" => Some("mobi"),
        "azw" => Some("azw"),
        "azw3" => Some("azw3"),
        "fb2" => Some("fb2"),
        "fbz" => Some("fbz"),
        "cbz" => Some("cbz"),
        "md" | "markdown" => Some("md"),
        "txt" => Some("txt"),
        "html" | "htm" => Some("html"),
        "docx" => Some("docx"),
        "odt" => Some("odt"),
        "rtf" => Some("rtf"),
        _ => None,
    }
}

pub struct BookDb {
    conn: Connection,
    default_books_dir: PathBuf,
}

impl BookDb {
    pub fn open(db_path: &Path, data_dir: &Path) -> Result<Self> {
        let default_books_dir = data_dir.join("books");
        std::fs::create_dir_all(&default_books_dir)?;
        std::fs::create_dir_all(default_books_dir.join("covers"))?;
        std::fs::create_dir_all(default_books_dir.join("fonts"))?;

        let conn = Connection::open(db_path)?;
        conn.busy_timeout(std::time::Duration::from_secs(10))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "cache_size", -16000_i64)?;
        conn.pragma_update(None, "mmap_size", 67_108_864_i64)?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS books (
                id TEXT PRIMARY KEY,
                file_path TEXT NOT NULL,
                file_name TEXT NOT NULL,
                format TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                file_hash TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL,
                author TEXT NOT NULL DEFAULT '',
                language TEXT NOT NULL DEFAULT '',
                cover_path TEXT,
                status TEXT NOT NULL DEFAULT 'unread',
                progress_fraction REAL NOT NULL DEFAULT 0.0,
                last_cfi TEXT NOT NULL DEFAULT '',
                last_page INTEGER NOT NULL DEFAULT 1,
                total_pages INTEGER NOT NULL DEFAULT 0,
                current_chapter TEXT NOT NULL DEFAULT '',
                reading_seconds INTEGER NOT NULL DEFAULT 0,
                is_starter INTEGER NOT NULL DEFAULT 0,
                starter_id TEXT,
                linked_only INTEGER NOT NULL DEFAULT 0,
                source_tag TEXT NOT NULL DEFAULT 'local',
                added_at INTEGER NOT NULL DEFAULT 0,
                last_read_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_books_last_read ON books(last_read_at DESC, added_at DESC);
            CREATE INDEX IF NOT EXISTS idx_books_hash ON books(file_hash);

            CREATE TABLE IF NOT EXISTS book_bookmarks (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL,
                label TEXT NOT NULL,
                cfi TEXT NOT NULL DEFAULT '',
                page INTEGER NOT NULL DEFAULT 1,
                fraction REAL NOT NULL DEFAULT 0.0,
                chapter TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_book_bookmarks_book ON book_bookmarks(book_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS book_chats (
                id TEXT PRIMARY KEY,
                book_id TEXT NOT NULL,
                title TEXT NOT NULL,
                turns_json TEXT NOT NULL DEFAULT '[]',
                updated_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_book_chats_book ON book_chats(book_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS book_drafts (
                book_id TEXT PRIMARY KEY,
                draft_text TEXT NOT NULL DEFAULT '',
                updated_at INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS book_kv (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS book_sync_tombstones (
                entity_kind TEXT NOT NULL,
                entity_key TEXT NOT NULL,
                book_hash TEXT NOT NULL DEFAULT '',
                deleted_at INTEGER NOT NULL,
                PRIMARY KEY (entity_kind, entity_key)
            );
            CREATE INDEX IF NOT EXISTS idx_tombstones_book ON book_sync_tombstones(entity_kind, book_hash);

            CREATE TABLE IF NOT EXISTS legado_sources (
                source_url TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                source_group TEXT NOT NULL DEFAULT '',
                raw_json TEXT NOT NULL,
                subscription_url TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                custom_order INTEGER NOT NULL DEFAULT 0,
                concurrent_rate TEXT NOT NULL DEFAULT '',
                has_explore INTEGER NOT NULL DEFAULT 0,
                has_js INTEGER NOT NULL DEFAULT 0,
                needs_verify INTEGER NOT NULL DEFAULT 0,
                health_tier TEXT NOT NULL DEFAULT 'stable',
                health_score REAL NOT NULL DEFAULT 75.0,
                avg_latency_ms INTEGER,
                consecutive_failures INTEGER NOT NULL DEFAULT 0,
                last_ok_at INTEGER NOT NULL DEFAULT 0,
                last_err_msg TEXT NOT NULL DEFAULT '',
                variable_json TEXT NOT NULL DEFAULT '{}',
                updated_at INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_legado_sources_tier ON legado_sources(enabled, health_tier, health_score DESC);

            CREATE TABLE IF NOT EXISTS legado_books (
                book_id TEXT PRIMARY KEY,
                active_source_url TEXT NOT NULL,
                source_name TEXT NOT NULL DEFAULT '',
                book_url TEXT NOT NULL,
                toc_url TEXT NOT NULL DEFAULT '',
                latest_chapter_title TEXT NOT NULL DEFAULT '',
                total_chapters INTEGER NOT NULL DEFAULT 0,
                cached_chapters INTEGER NOT NULL DEFAULT 0,
                unread_new_chapters INTEGER NOT NULL DEFAULT 0,
                current_chapter_idx INTEGER NOT NULL DEFAULT 0,
                purify_enabled INTEGER NOT NULL DEFAULT 1,
                variable_json TEXT NOT NULL DEFAULT '{}',
                alt_sources_json TEXT NOT NULL DEFAULT '[]',
                last_checked_at INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS legado_chapters (
                book_id TEXT NOT NULL,
                chapter_idx INTEGER NOT NULL,
                title TEXT NOT NULL,
                norm_num INTEGER,
                norm_title TEXT NOT NULL DEFAULT '',
                chapter_url TEXT NOT NULL,
                body_html TEXT NOT NULL DEFAULT '',
                body_text TEXT NOT NULL DEFAULT '',
                word_count INTEGER NOT NULL DEFAULT 0,
                cached_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (book_id, chapter_idx)
            );
            CREATE INDEX IF NOT EXISTS idx_legado_chapters_book ON legado_chapters(book_id, chapter_idx);

            CREATE TABLE IF NOT EXISTS legado_cookies (
                source_origin TEXT NOT NULL,
                domain TEXT NOT NULL,
                path TEXT NOT NULL DEFAULT '/',
                name TEXT NOT NULL,
                value TEXT NOT NULL,
                expires_at INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (source_origin, domain, path, name)
            );

            CREATE TABLE IF NOT EXISTS legado_purify_rules (
                id TEXT PRIMARY KEY,
                scope TEXT NOT NULL DEFAULT 'global',
                name TEXT NOT NULL,
                pattern TEXT NOT NULL,
                replacement TEXT NOT NULL DEFAULT '',
                is_regex INTEGER NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL DEFAULT 0
            );
            ",
        )?;

        let db = Self {
            conn,
            default_books_dir,
        };
        db.ensure_book_columns();
        let _ = db.seed_starter_books(false);
        Ok(db)
    }

    fn ensure_book_columns(&self) {
        let migrations = [
            "ALTER TABLE books ADD COLUMN description TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE books ADD COLUMN tags TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE books ADD COLUMN publisher TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE books ADD COLUMN isbn TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE books ADD COLUMN rating REAL NOT NULL DEFAULT 0.0",
            "ALTER TABLE books ADD COLUMN audio_path TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE books ADD COLUMN sync_status TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE books ADD COLUMN remote_path TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE books ADD COLUMN meta_updated_at INTEGER NOT NULL DEFAULT 0",
        ];
        for sql in migrations {
            let _ = self.conn.execute(sql, []);
        }
    }

    pub(crate) fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn books_dir(&self) -> PathBuf {
        let app = self.get_appearance();
        let custom = app.custom_library_dir.trim();
        if let Ok(p) = crate::desktop_files::local_path(custom)
            && std::fs::create_dir_all(&p).is_ok()
        {
            return p;
        }
        self.default_books_dir.clone()
    }

    pub fn covers_dir(&self) -> PathBuf {
        let p = self.default_books_dir.join("covers");
        let _ = std::fs::create_dir_all(&p);
        p
    }

    pub fn custom_fonts_dir(&self) -> PathBuf {
        let p = self.default_books_dir.join("fonts");
        let _ = std::fs::create_dir_all(&p);
        p
    }

    pub fn get_kv(&self, key: &str) -> Option<String> {
        self.conn
            .query_row("SELECT value FROM book_kv WHERE key = ?1", params![key], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .ok()
            .flatten()
    }

    pub fn set_kv(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO book_kv (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn get_appearance(&self) -> BookAppearance {
        self.get_kv("appearance")
            .and_then(|s| serde_json::from_str::<BookAppearance>(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_appearance(&self, appearance: &BookAppearance) -> Result<()> {
        self.set_kv("appearance", &serde_json::to_string(appearance)?)
    }

    pub fn get_book_glossary(&self, book_id: &str) -> Vec<serde_json::Value> {
        let key = format!("glossary:{book_id}");
        self.get_kv(&key)
            .and_then(|s| serde_json::from_str::<Vec<serde_json::Value>>(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_book_glossary(
        &self,
        book_id: &str,
        entries: &[serde_json::Value],
    ) -> Result<Vec<serde_json::Value>> {
        let mut seen = HashSet::new();
        let mut clean = Vec::new();
        let now = chrono::Utc::now().timestamp_millis();
        for (idx, item) in entries.iter().enumerate() {
            let en = item.get("en").and_then(serde_json::Value::as_str).unwrap_or("").trim();
            let zh = item.get("zh").and_then(serde_json::Value::as_str).unwrap_or("").trim();
            if en.is_empty() || zh.is_empty() {
                continue;
            }
            let norm = en.to_ascii_lowercase();
            if !seen.insert(norm) {
                continue;
            }
            let id = item
                .get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("g-{now}-{idx}"));
            let updated_at = item
                .get("updatedAt")
                .and_then(serde_json::Value::as_i64)
                .unwrap_or(now);
            clean.push(serde_json::json!({
                "id": id,
                "en": en,
                "zh": zh,
                "updatedAt": updated_at,
            }));
            if clean.len() >= 120 {
                break;
            }
        }
        let key = format!("glossary:{book_id}");
        self.set_kv(&key, &serde_json::to_string(&clean)?)?;
        Ok(clean)
    }

    pub fn get_pdf_markup(&self, book_id: &str) -> serde_json::Value {
        let key = format!("pdf_markup:{book_id}");
        self.get_kv(&key)
            .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
            .filter(|v| v.is_object())
            .unwrap_or_else(|| serde_json::json!({ "strokes": [], "textBoxes": [] }))
    }

    pub fn save_pdf_markup(
        &self,
        book_id: &str,
        payload: &serde_json::Value,
    ) -> Result<serde_json::Value> {
        let strokes: Vec<serde_json::Value> = payload
            .get("strokes")
            .and_then(serde_json::Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter(|item| {
                        item.get("page").and_then(serde_json::Value::as_u64).unwrap_or(0) >= 1
                            && item
                                .get("points")
                                .and_then(serde_json::Value::as_array)
                                .is_some_and(|pts| !pts.is_empty() && pts.len() <= 2000)
                    })
                    .take(2000)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let text_boxes: Vec<serde_json::Value> = payload
            .get("textBoxes")
            .and_then(serde_json::Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter(|item| {
                        item.get("page").and_then(serde_json::Value::as_u64).unwrap_or(0) >= 1
                            && item
                                .get("text")
                                .and_then(serde_json::Value::as_str)
                                .is_some_and(|t| !t.trim().is_empty())
                    })
                    .take(500)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let clean = serde_json::json!({
            "strokes": strokes,
            "textBoxes": text_boxes,
        });
        let key = format!("pdf_markup:{book_id}");
        self.set_kv(&key, &serde_json::to_string(&clean)?)?;
        Ok(clean)
    }

    fn removed_starter_ids(&self) -> HashSet<String> {
        self.get_kv("removed_starter_ids")
            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
            .unwrap_or_default()
            .into_iter()
            .collect()
    }

    fn mark_starter_removed(&self, starter_id: &str) -> Result<()> {
        let mut set = self.removed_starter_ids();
        set.insert(starter_id.to_string());
        let list: Vec<String> = set.into_iter().collect();
        self.set_kv("removed_starter_ids", &serde_json::to_string(&list)?)
    }

    /// Seeds the 6 public-domain starter EPUBs. When `force_restore` is true, also restores previously deleted ones.
    pub fn seed_starter_books(&self, force_restore: bool) -> Result<usize> {
        #[derive(Deserialize)]
        struct EditionMeta {
            id: String,
            title: String,
            author: String,
            language: String,
        }
        let editions: Vec<EditionMeta> = serde_json::from_str(STARTER_EDITIONS_JSON)?;
        let mut removed = if force_restore {
            let _ = self.set_kv("removed_starter_ids", "[]");
            HashSet::new()
        } else {
            self.removed_starter_ids()
        };

        let starter_dir = self.default_books_dir.join("starter");
        std::fs::create_dir_all(&starter_dir)?;
        let covers_dir = self.covers_dir();

        let existing_starters: HashSet<String> = {
            let mut stmt = self
                .conn
                .prepare("SELECT starter_id FROM books WHERE starter_id IS NOT NULL")?;
            stmt.query_map([], |r| r.get::<_, String>(0))?
                .filter_map(Result::ok)
                .collect()
        };

        let mut added = 0usize;
        let base_ts = chrono::Utc::now().timestamp_millis();

        for (idx, meta) in editions.iter().enumerate() {
            if existing_starters.contains(&meta.id) || removed.contains(&meta.id) {
                continue;
            }
            let Some((_, epub_bytes, cover_bytes)) =
                STARTER_BOOKS_DATA.iter().find(|(id, _, _)| *id == meta.id.as_str())
            else {
                continue;
            };
            let epub_path = starter_dir.join(format!("{}.epub", meta.id));
            if !epub_path.exists() {
                std::fs::write(&epub_path, epub_bytes)?;
            }
            let cover_path = covers_dir.join(format!("starter-{}.jpg", meta.id));
            if !cover_path.exists() {
                std::fs::write(&cover_path, cover_bytes)?;
            }

            let book_id = format!("book:starter:{}", meta.id);
            let hash = sha256_bytes(epub_bytes);
            self.conn.execute(
                "INSERT OR IGNORE INTO books (
                    id, file_path, file_name, format, file_size, file_hash,
                    title, author, language, cover_path, status,
                    progress_fraction, last_cfi, last_page, total_pages, current_chapter,
                    reading_seconds, is_starter, starter_id, linked_only, source_tag,
                    added_at, last_read_at
                ) VALUES (
                    ?1, ?2, ?3, 'epub', ?4, ?5,
                    ?6, ?7, ?8, ?9, 'unread',
                    0.0, '', 1, 0, '',
                    0, 1, ?10, 0, 'starter',
                    ?11, 0
                )",
                params![
                    book_id,
                    epub_path.to_string_lossy().to_string(),
                    format!("{}.epub", meta.title),
                    epub_bytes.len() as i64,
                    hash,
                    meta.title,
                    meta.author,
                    meta.language,
                    cover_path.to_string_lossy().to_string(),
                    meta.id,
                    base_ts - (idx as i64) * 1000,
                ],
            )?;
            added += 1;
            removed.remove(&meta.id);
        }
        Ok(added)
    }

    fn row_to_book(r: &rusqlite::Row<'_>) -> rusqlite::Result<BookItem> {
        Ok(BookItem {
            id: r.get(0)?,
            file_path: r.get(1)?,
            file_name: r.get(2)?,
            format: r.get(3)?,
            file_size: r.get(4)?,
            file_hash: r.get(5)?,
            title: r.get(6)?,
            author: r.get(7)?,
            language: r.get(8)?,
            cover_path: r.get(9)?,
            status: r.get(10)?,
            progress_fraction: r.get(11)?,
            last_cfi: r.get(12)?,
            last_page: r.get(13)?,
            total_pages: r.get(14)?,
            current_chapter: r.get(15)?,
            reading_seconds: r.get(16)?,
            is_starter: r.get::<_, i64>(17)? != 0,
            starter_id: r.get(18)?,
            linked_only: r.get::<_, i64>(19)? != 0,
            source_tag: r.get(20)?,
            added_at: r.get(21)?,
            last_read_at: r.get(22)?,
            highlight_count: 0,
            description: r.get::<_, String>(23).unwrap_or_default(),
            tags: r.get::<_, String>(24).unwrap_or_default(),
            publisher: r.get::<_, String>(25).unwrap_or_default(),
            isbn: r.get::<_, String>(26).unwrap_or_default(),
            rating: r.get::<_, f64>(27).unwrap_or(0.0),
            audio_path: r.get::<_, String>(28).unwrap_or_default(),
            sync_status: r.get::<_, String>(29).unwrap_or_default(),
            remote_path: r.get::<_, String>(30).unwrap_or_default(),
            meta_updated_at: r.get::<_, i64>(31).unwrap_or(0),
            serial_meta: None,
        })
    }

    pub fn list_books(&self) -> Result<Vec<BookItem>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, file_path, file_name, format, file_size, file_hash,
                    title, author, language, cover_path, status,
                    progress_fraction, last_cfi, last_page, total_pages, current_chapter,
                    reading_seconds, is_starter, starter_id, linked_only, source_tag,
                    added_at, last_read_at,
                    description, tags, publisher, isbn, rating, audio_path,
                    sync_status, remote_path, meta_updated_at
             FROM books
             ORDER BY CASE WHEN last_read_at > 0 THEN 0 ELSE 1 END, last_read_at DESC, added_at DESC",
        )?;
        let rows = stmt
            .query_map([], Self::row_to_book)?
            .filter_map(Result::ok)
            .collect();
        Ok(rows)
    }

    pub fn get_book(&self, id: &str) -> Result<Option<BookItem>> {
        self.conn
            .query_row(
                "SELECT id, file_path, file_name, format, file_size, file_hash,
                        title, author, language, cover_path, status,
                        progress_fraction, last_cfi, last_page, total_pages, current_chapter,
                        reading_seconds, is_starter, starter_id, linked_only, source_tag,
                        added_at, last_read_at,
                        description, tags, publisher, isbn, rating, audio_path,
                        sync_status, remote_path, meta_updated_at
                 FROM books WHERE id = ?1",
                params![id],
                Self::row_to_book,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn find_by_hash(&self, hash: &str) -> Result<Option<BookItem>> {
        if hash.is_empty() {
            return Ok(None);
        }
        self.conn
            .query_row(
                "SELECT id, file_path, file_name, format, file_size, file_hash,
                        title, author, language, cover_path, status,
                        progress_fraction, last_cfi, last_page, total_pages, current_chapter,
                        reading_seconds, is_starter, starter_id, linked_only, source_tag,
                        added_at, last_read_at,
                        description, tags, publisher, isbn, rating, audio_path,
                        sync_status, remote_path, meta_updated_at
                 FROM books WHERE file_hash = ?1 LIMIT 1",
                params![hash],
                Self::row_to_book,
            )
            .optional()
            .map_err(Into::into)
    }

    // 同一内容的本地副本失效时，仅替换文件定位信息，保留书签、进度与云端标识。
    pub(crate) fn restore_book_file(&self, book: &BookItem) -> Result<()> {
        let updated = self.conn.execute(
            "UPDATE books SET file_path=?1, file_name=?2, file_size=?3, format=?4,
                    linked_only=?5, source_tag=?6, sync_status=?7
             WHERE id=?8 AND file_hash=?9",
            params![book.file_path, book.file_name, book.file_size, book.format,
                book.linked_only, book.source_tag, book.sync_status, book.id, book.file_hash],
        )?;
        anyhow::ensure!(updated == 1, "书籍记录已变化，请重新导入");
        Ok(())
    }

    pub fn find_by_remote_path(&self, remote_path: &str) -> Result<Option<BookItem>> {
        let clean = remote_path.trim();
        if clean.is_empty() {
            return Ok(None);
        }
        self.conn
            .query_row(
                "SELECT id, file_path, file_name, format, file_size, file_hash,
                        title, author, language, cover_path, status,
                        progress_fraction, last_cfi, last_page, total_pages, current_chapter,
                        reading_seconds, is_starter, starter_id, linked_only, source_tag,
                        added_at, last_read_at,
                        description, tags, publisher, isbn, rating, audio_path,
                        sync_status, remote_path, meta_updated_at
                 FROM books WHERE remote_path = ?1 LIMIT 1",
                params![clean],
                Self::row_to_book,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn upsert_book(&self, book: &BookItem) -> Result<()> {
        if !book.file_hash.is_empty() {
            let _ = self.clear_tombstone("book", &book.file_hash);
        }
        self.conn.execute(
            "INSERT INTO books (
                id, file_path, file_name, format, file_size, file_hash,
                title, author, language, cover_path, status,
                progress_fraction, last_cfi, last_page, total_pages, current_chapter,
                reading_seconds, is_starter, starter_id, linked_only, source_tag,
                added_at, last_read_at,
                description, tags, publisher, isbn, rating, audio_path,
                sync_status, remote_path, meta_updated_at
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6,
                ?7, ?8, ?9, ?10, ?11,
                ?12, ?13, ?14, ?15, ?16,
                ?17, ?18, ?19, ?20, ?21,
                ?22, ?23,
                ?24, ?25, ?26, ?27, ?28, ?29,
                ?30, ?31, ?32
            ) ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                author = excluded.author,
                language = excluded.language,
                cover_path = COALESCE(excluded.cover_path, books.cover_path),
                status = excluded.status,
                description = CASE WHEN excluded.description != '' THEN excluded.description ELSE books.description END,
                tags = CASE WHEN excluded.tags != '' THEN excluded.tags ELSE books.tags END,
                publisher = CASE WHEN excluded.publisher != '' THEN excluded.publisher ELSE books.publisher END,
                isbn = CASE WHEN excluded.isbn != '' THEN excluded.isbn ELSE books.isbn END,
                rating = CASE WHEN excluded.rating > 0 THEN excluded.rating ELSE books.rating END,
                audio_path = CASE WHEN excluded.audio_path != '' THEN excluded.audio_path ELSE books.audio_path END,
                sync_status = CASE WHEN excluded.sync_status != '' THEN excluded.sync_status ELSE books.sync_status END,
                remote_path = CASE WHEN excluded.remote_path != '' THEN excluded.remote_path ELSE books.remote_path END,
                meta_updated_at = MAX(books.meta_updated_at, excluded.meta_updated_at)",
            params![
                book.id,
                book.file_path,
                book.file_name,
                book.format,
                book.file_size,
                book.file_hash,
                book.title,
                book.author,
                book.language,
                book.cover_path,
                book.status,
                book.progress_fraction,
                book.last_cfi,
                book.last_page,
                book.total_pages,
                book.current_chapter,
                book.reading_seconds,
                if book.is_starter { 1 } else { 0 },
                book.starter_id,
                if book.linked_only { 1 } else { 0 },
                book.source_tag,
                book.added_at,
                book.last_read_at,
                book.description,
                book.tags,
                book.publisher,
                book.isbn,
                book.rating,
                book.audio_path,
                book.sync_status,
                book.remote_path,
                book.meta_updated_at,
            ],
        )?;
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn update_book_progress(
        &self,
        id: &str,
        cfi: &str,
        fraction: f64,
        page: i64,
        total_pages: i64,
        chapter: &str,
        add_seconds: i64,
    ) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        let clamped = fraction.clamp(0.0, 1.0);
        let auto_status = if clamped >= 0.985 {
            "finished"
        } else if clamped > 0.0 || page > 1 {
            "reading"
        } else {
            "reading"
        };
        self.conn.execute(
            "UPDATE books
             SET last_cfi = ?2,
                 progress_fraction = ?3,
                 last_page = ?4,
                 total_pages = CASE WHEN ?5 > 0 THEN ?5 ELSE total_pages END,
                 current_chapter = CASE WHEN ?6 != '' THEN ?6 ELSE current_chapter END,
                 reading_seconds = reading_seconds + MAX(0, ?7),
                 status = CASE WHEN status = 'finished' AND ?3 < 0.98 THEN status ELSE ?8 END,
                 last_read_at = ?9
             WHERE id = ?1",
            params![id, cfi, clamped, page, total_pages, chapter, add_seconds, auto_status, now],
        )?;
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn update_book_meta(
        &self,
        id: &str,
        title: Option<&str>,
        author: Option<&str>,
        status: Option<&str>,
        language: Option<&str>,
        cover_path: Option<&str>,
    ) -> Result<()> {
        if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
            self.conn
                .execute("UPDATE books SET title = ?2 WHERE id = ?1", params![id, t.trim()])?;
        }
        if let Some(a) = author {
            self.conn
                .execute("UPDATE books SET author = ?2 WHERE id = ?1", params![id, a.trim()])?;
        }
        if let Some(s) = status {
            if matches!(s, "unread" | "reading" | "finished") {
                self.conn
                    .execute("UPDATE books SET status = ?2 WHERE id = ?1", params![id, s])?;
            }
        }
        if let Some(l) = language.filter(|s| !s.trim().is_empty()) {
            self.conn
                .execute("UPDATE books SET language = ?2 WHERE id = ?1", params![id, l.trim()])?;
        }
        if let Some(cp) = cover_path.filter(|s| !s.trim().is_empty()) {
            self.conn.execute(
                "UPDATE books SET cover_path = ?2 WHERE id = ?1",
                params![id, cp.trim()],
            )?;
        }
        let now = chrono::Utc::now().timestamp_millis();
        let _ = self.conn.execute(
            "UPDATE books SET meta_updated_at = ?2 WHERE id = ?1",
            params![id, now],
        );
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn clear_book_cover(&self, id: &str) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        self.conn.execute(
            "UPDATE books SET cover_path = NULL, meta_updated_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn update_book_rich_meta(
        &self,
        id: &str,
        description: Option<&str>,
        tags: Option<&str>,
        publisher: Option<&str>,
        isbn: Option<&str>,
        rating: Option<f64>,
    ) -> Result<()> {
        if let Some(d) = description {
            self.conn.execute(
                "UPDATE books SET description = ?2 WHERE id = ?1",
                params![id, d.trim()],
            )?;
        }
        if let Some(t) = tags {
            self.conn.execute(
                "UPDATE books SET tags = ?2 WHERE id = ?1",
                params![id, t.trim()],
            )?;
        }
        if let Some(p) = publisher {
            self.conn.execute(
                "UPDATE books SET publisher = ?2 WHERE id = ?1",
                params![id, p.trim()],
            )?;
        }
        if let Some(i) = isbn {
            self.conn.execute(
                "UPDATE books SET isbn = ?2 WHERE id = ?1",
                params![id, i.trim()],
            )?;
        }
        if let Some(r) = rating {
            self.conn.execute(
                "UPDATE books SET rating = ?2 WHERE id = ?1",
                params![id, r.clamp(0.0, 10.0)],
            )?;
        }
        let now = chrono::Utc::now().timestamp_millis();
        let _ = self.conn.execute(
            "UPDATE books SET meta_updated_at = ?2 WHERE id = ?1",
            params![id, now],
        );
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn update_book_audio_path(&self, id: &str, audio_path: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE books SET audio_path = ?2 WHERE id = ?1",
            params![id, audio_path.trim()],
        )?;
        Ok(())
    }

    pub fn update_book_synced_progress(&self, id: &str, fraction: f64, chapter: Option<&str>) -> Result<()> {
        let now = chrono::Utc::now().timestamp_millis();
        let clamped = fraction.clamp(0.0, 1.0);
        let status = if clamped >= 0.98 {
            "finished"
        } else if clamped > 0.005 {
            "reading"
        } else {
            "unread"
        };
        let ch = chapter.unwrap_or("").trim();
        self.conn.execute(
            "UPDATE books
             SET progress_fraction = ?2,
                 status = ?3,
                 current_chapter = CASE WHEN ?4 != '' THEN ?4 ELSE current_chapter END,
                 last_read_at = MAX(last_read_at, ?5)
             WHERE id = ?1",
            params![id, clamped, status, ch, now],
        )?;
        Ok(())
    }

    pub fn reset_reading_timer(&self, id: &str) -> Result<()> {
        self.conn
            .execute("UPDATE books SET reading_seconds = 0 WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn delete_book(&self, id: &str, delete_file: bool) -> Result<()> {
        self.delete_book_internal(id, delete_file, true)
    }

    pub fn delete_book_from_sync(&self, id: &str) -> Result<()> {
        self.delete_book_internal(id, true, false)
    }

    fn delete_book_internal(&self, id: &str, delete_file: bool, record_tombstone: bool) -> Result<()> {
        let Some(book) = self.get_book(id)? else {
            return Ok(());
        };
        if let Some(ref sid) = book.starter_id {
            let _ = self.mark_starter_removed(sid);
        }
        if record_tombstone && !book.is_starter {
            let now = chrono::Utc::now().timestamp_millis();
            if !book.file_hash.is_empty() {
                let _ = self.record_tombstone("book", &book.file_hash, &book.file_hash, now);
            } else if !book.remote_path.is_empty() {
                let _ = self.record_tombstone("book", &book.remote_path, "", now);
            }
            self.mark_sync_dirty();
        }
        self.conn.execute("DELETE FROM books WHERE id = ?1", params![id])?;
        self.conn
            .execute("DELETE FROM book_bookmarks WHERE book_id = ?1", params![id])?;
        self.conn
            .execute("DELETE FROM book_chats WHERE book_id = ?1", params![id])?;
        self.conn
            .execute("DELETE FROM book_drafts WHERE book_id = ?1", params![id])?;
        self.conn
            .execute("DELETE FROM legado_books WHERE book_id = ?1", params![id])?;
        self.conn
            .execute("DELETE FROM legado_chapters WHERE book_id = ?1", params![id])?;

        if delete_file && !book.linked_only && !book.file_path.is_empty() {
            let p = Path::new(&book.file_path);
            if p.starts_with(&self.default_books_dir) || p.starts_with(self.books_dir()) {
                let _ = std::fs::remove_file(p);
            }
        }
        if let Some(ref cp) = book.cover_path {
            if !book.is_starter {
                let _ = std::fs::remove_file(cp);
            }
        }
        Ok(())
    }

    // ── Bookmarks ────────────────────────────────────────────────────────────
    pub fn list_bookmarks(&self, book_id: &str) -> Result<Vec<BookBookmark>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, book_id, label, cfi, page, fraction, chapter, created_at
             FROM book_bookmarks WHERE book_id = ?1 ORDER BY created_at DESC",
        )?;
        let items = stmt
            .query_map(params![book_id], |r| {
                Ok(BookBookmark {
                    id: r.get(0)?,
                    book_id: r.get(1)?,
                    label: r.get(2)?,
                    cfi: r.get(3)?,
                    page: r.get(4)?,
                    fraction: r.get(5)?,
                    chapter: r.get(6)?,
                    created_at: r.get(7)?,
                })
            })?
            .filter_map(Result::ok)
            .collect();
        Ok(items)
    }

    pub fn add_bookmark(&self, bm: &BookBookmark) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO book_bookmarks (id, book_id, label, cfi, page, fraction, chapter, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![bm.id, bm.book_id, bm.label, bm.cfi, bm.page, bm.fraction, bm.chapter, bm.created_at],
        )?;
        let _ = self.clear_tombstone("bookmark", &bm.id);
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn delete_bookmark(&self, id: &str) -> Result<()> {
        let book_hash: String = self
            .conn
            .query_row(
                "SELECT COALESCE(b.file_hash, '') FROM book_bookmarks m JOIN books b ON b.id = m.book_id WHERE m.id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_default();
        self.conn
            .execute("DELETE FROM book_bookmarks WHERE id = ?1", params![id])?;
        if !book_hash.is_empty() {
            let _ = self.record_tombstone("bookmark", id, &book_hash, chrono::Utc::now().timestamp_millis());
        }
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn delete_bookmark_from_sync(&self, id: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM book_bookmarks WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ── Book AI Chats, Drafts & Custom Quick Prompts ─────────────────────────
    pub fn list_chats(&self, book_id: &str) -> Result<Vec<BookChatSession>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, book_id, title, turns_json, updated_at
             FROM book_chats WHERE book_id = ?1 ORDER BY updated_at DESC",
        )?;
        let rows = stmt
            .query_map(params![book_id], |r| {
                let raw: String = r.get(3)?;
                let turns: Vec<BookChatTurn> = serde_json::from_str(&raw).unwrap_or_default();
                Ok(BookChatSession {
                    id: r.get(0)?,
                    book_id: r.get(1)?,
                    title: r.get(2)?,
                    turns,
                    updated_at: r.get(4)?,
                })
            })?
            .filter_map(Result::ok)
            .collect();
        Ok(rows)
    }

    pub fn save_chat(&self, session: &BookChatSession) -> Result<()> {
        let raw = serde_json::to_string(&session.turns)?;
        self.conn.execute(
            "INSERT INTO book_chats (id, book_id, title, turns_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET title = excluded.title, turns_json = excluded.turns_json, updated_at = excluded.updated_at",
            params![session.id, session.book_id, session.title, raw, session.updated_at],
        )?;
        let _ = self.clear_tombstone("chat", &session.id);
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn rename_chat(&self, id: &str, title: &str) -> Result<()> {
        let clean = title.trim();
        if clean.is_empty() {
            return Err(anyhow!("标题不能为空"));
        }
        let now = chrono::Utc::now().timestamp_millis();
        self.conn
            .execute("UPDATE book_chats SET title = ?2, updated_at = ?3 WHERE id = ?1", params![id, clean, now])?;
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn delete_chat(&self, id: &str) -> Result<()> {
        let book_hash: String = self
            .conn
            .query_row(
                "SELECT COALESCE(b.file_hash, '') FROM book_chats c JOIN books b ON b.id = c.book_id WHERE c.id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_default();
        self.conn
            .execute("DELETE FROM book_chats WHERE id = ?1", params![id])?;
        if !book_hash.is_empty() {
            let _ = self.record_tombstone("chat", id, &book_hash, chrono::Utc::now().timestamp_millis());
        }
        self.mark_sync_dirty();
        Ok(())
    }

    pub fn delete_chat_from_sync(&self, id: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM book_chats WHERE id = ?1", params![id])?;
        Ok(())
    }

    pub fn get_draft(&self, book_id: &str) -> String {
        self.get_draft_with_ts(book_id).0
    }

    pub fn get_draft_with_ts(&self, book_id: &str) -> (String, i64) {
        self.conn
            .query_row(
                "SELECT draft_text, updated_at FROM book_drafts WHERE book_id = ?1",
                params![book_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
            )
            .optional()
            .ok()
            .flatten()
            .unwrap_or_default()
    }

    pub fn save_draft(&self, book_id: &str, draft: &str) -> Result<()> {
        self.save_draft_with_ts(book_id, draft, chrono::Utc::now().timestamp_millis())
    }

    pub fn save_draft_with_ts(&self, book_id: &str, draft: &str, updated_at: i64) -> Result<()> {
        let trimmed: String = draft.chars().take(20_000).collect();
        if trimmed.trim().is_empty() {
            self.conn
                .execute("DELETE FROM book_drafts WHERE book_id = ?1", params![book_id])?;
        } else {
            self.conn.execute(
                "INSERT INTO book_drafts (book_id, draft_text, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(book_id) DO UPDATE SET draft_text = excluded.draft_text, updated_at = excluded.updated_at",
                params![book_id, trimmed, updated_at],
            )?;
            // Cap to 30 most recent book drafts (matching qiaomu-reader contract)
            self.conn.execute(
                "DELETE FROM book_drafts WHERE book_id NOT IN (
                    SELECT book_id FROM book_drafts ORDER BY updated_at DESC LIMIT 30
                )",
                [],
            )?;
        }
        self.mark_sync_dirty();
        Ok(())
    }

    // ── WebDAV Sync Helpers & Tombstones ─────────────────────────────────────
    pub fn mark_sync_dirty(&self) {
        let now = chrono::Utc::now().timestamp_millis().to_string();
        let _ = self.set_kv("webdav_dirty_at", &now);
    }

    pub fn sync_dirty_at(&self) -> i64 {
        self.get_kv("webdav_dirty_at")
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0)
    }

    pub fn clear_sync_dirty(&self) {
        let _ = self.set_kv("webdav_dirty_at", "0");
    }

    pub fn record_tombstone(&self, kind: &str, key: &str, book_hash: &str, deleted_at: i64) -> Result<()> {
        self.conn.execute(
            "INSERT INTO book_sync_tombstones (entity_kind, entity_key, book_hash, deleted_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(entity_kind, entity_key) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at), book_hash = excluded.book_hash",
            params![kind, key, book_hash, deleted_at],
        )?;
        Ok(())
    }

    pub fn clear_tombstone(&self, kind: &str, key: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM book_sync_tombstones WHERE entity_kind = ?1 AND entity_key = ?2",
            params![kind, key],
        )?;
        Ok(())
    }

    pub fn list_tombstones(&self, kind: &str, book_hash: Option<&str>) -> Result<std::collections::HashMap<String, i64>> {
        let mut map = std::collections::HashMap::new();
        if let Some(bh) = book_hash {
            let mut stmt = self.conn.prepare(
                "SELECT entity_key, deleted_at FROM book_sync_tombstones WHERE entity_kind = ?1 AND book_hash = ?2",
            )?;
            for row in stmt.query_map(params![kind, bh], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
                if let Ok((k, ts)) = row {
                    map.insert(k, ts);
                }
            }
        } else {
            let mut stmt = self.conn.prepare(
                "SELECT entity_key, deleted_at FROM book_sync_tombstones WHERE entity_kind = ?1",
            )?;
            for row in stmt.query_map(params![kind], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? {
                if let Ok((k, ts)) = row {
                    map.insert(k, ts);
                }
            }
        }
        Ok(map)
    }

    pub fn update_book_sync_fields(
        &self,
        id: &str,
        sync_status: &str,
        remote_path: &str,
        file_path: Option<&str>,
        file_hash: Option<&str>,
        file_size: Option<i64>,
    ) -> Result<()> {
        self.conn.execute(
            "UPDATE books SET sync_status = ?2, remote_path = ?3 WHERE id = ?1",
            params![id, sync_status, remote_path],
        )?;
        if let Some(fp) = file_path {
            self.conn.execute("UPDATE books SET file_path = ?2 WHERE id = ?1", params![id, fp])?;
        }
        if let Some(fh) = file_hash {
            self.conn.execute("UPDATE books SET file_hash = ?2 WHERE id = ?1", params![id, fh])?;
        }
        if let Some(fs) = file_size {
            self.conn.execute("UPDATE books SET file_size = ?2 WHERE id = ?1", params![id, fs])?;
        }
        Ok(())
    }

    pub fn apply_synced_book_state(&self, book: &BookItem) -> Result<()> {
        self.conn.execute(
            "UPDATE books
             SET title = ?2, author = ?3, language = ?4, cover_path = COALESCE(?5, cover_path),
                 status = ?6, progress_fraction = ?7, last_cfi = ?8, last_page = ?9,
                 total_pages = ?10, current_chapter = ?11, reading_seconds = ?12,
                 last_read_at = ?13, description = ?14, tags = ?15, publisher = ?16,
                 isbn = ?17, rating = ?18, sync_status = ?19, remote_path = ?20, meta_updated_at = ?21
             WHERE id = ?1",
            params![
                book.id,
                book.title,
                book.author,
                book.language,
                book.cover_path,
                book.status,
                book.progress_fraction,
                book.last_cfi,
                book.last_page,
                book.total_pages,
                book.current_chapter,
                book.reading_seconds,
                book.last_read_at,
                book.description,
                book.tags,
                book.publisher,
                book.isbn,
                book.rating,
                book.sync_status,
                book.remote_path,
                book.meta_updated_at,
            ],
        )?;
        Ok(())
    }

    pub fn release_local_book_file(&self, id: &str) -> Result<BookItem> {
        let Some(mut book) = self.get_book(id)? else {
            return Err(anyhow!("书籍不存在：{id}"));
        };
        if book.is_starter {
            return Err(anyhow!("示例书无需释放本地缓存"));
        }
        if book.remote_path.trim().is_empty() {
            return Err(anyhow!("该书尚未同步到 WebDAV，请先同步后再释放本地文件"));
        }
        if !book.linked_only && !book.file_path.is_empty() {
            let p = Path::new(&book.file_path);
            if p.starts_with(&self.default_books_dir) || p.starts_with(self.books_dir()) {
                let _ = std::fs::remove_file(p);
            }
        }
        book.file_path = String::new();
        book.sync_status = "cloud_only".to_string();
        self.update_book_sync_fields(&book.id, "cloud_only", &book.remote_path, Some(""), None, None)?;
        Ok(book)
    }

    pub fn get_quick_prompts(&self) -> Vec<BookQuickPrompt> {
        match self.get_kv("quick_prompts") {
            Some(raw) => serde_json::from_str::<Vec<BookQuickPrompt>>(&raw)
                .unwrap_or_else(|_| default_quick_prompts()),
            None => default_quick_prompts(),
        }
    }

    pub fn save_quick_prompts(&self, prompts: Option<Vec<BookQuickPrompt>>) -> Result<Vec<BookQuickPrompt>> {
        match prompts {
            None => {
                self.conn
                    .execute("DELETE FROM book_kv WHERE key = 'quick_prompts'", [])?;
                Ok(default_quick_prompts())
            }
            Some(list) => {
                let clean: Vec<BookQuickPrompt> = list
                    .into_iter()
                    .filter(|p| !p.name.trim().is_empty() && !p.prompt.trim().is_empty())
                    .take(20)
                    .map(|p| BookQuickPrompt {
                        id: if p.id.trim().is_empty() {
                            format!("qp:{}", chrono::Utc::now().timestamp_millis())
                        } else {
                            p.id
                        },
                        name: p.name.trim().to_string(),
                        prompt: p.prompt.trim().to_string(),
                    })
                    .collect();
                self.set_kv("quick_prompts", &serde_json::to_string(&clean)?)?;
                Ok(clean)
            }
        }
    }
}
