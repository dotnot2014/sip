/**
 * [INPUT]: desktop_process 启动后台工具。从系统 PATH 定位命令行工具和 Python。depends on weread_policy, reqwest, rusqlite, serde, serde_json, chrono, regex, state::SipState, rss_db::HighlightItem, book_tools
 * [OUTPUT]: exports WeRead official Agent API Gateway sync (bookshelf, notebooks, highlights, thoughts, book details, chapter directory, book and chapter rankings), 本地同名书关联, and pluggable open-source CLI/folder EPUB adapter
 * [POS]: Dual-track WeRead (微信读书) integration module in ext/sip-native
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::weread_policy;
use crate::rss_db::HighlightItem;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

const WEREAD_GATEWAY_URL: &str = "https://i.weread.qq.com/api/agent/gateway";
const WEREAD_SKILL_VERSION: &str = "1.0.5";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeReadBook {
    pub book_id: String,
    pub title: String,
    pub author: String,
    pub cover: String,
    pub category: String,
    pub reader_link: String,
    pub deep_link: String,
    pub note_count: i64,
    pub review_count: i64,
    pub bookmark_count: i64,
    pub reading_progress: i64,
    pub finish_reading: bool,
    pub read_update_time: i64,
    pub local_book_id: Option<String>,
    pub synced_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeReadCliStatus {
    pub weread_cli: Option<String>,
    pub weread_exporter: Option<String>,
    pub python3: Option<String>,
}

pub fn ensure_weread_tables(state: &SipState) -> Result<()> {
    let db = state.rss_db.lock();
    weread_policy::init(db.conn())?;
    db.conn().execute_batch(
        "
        CREATE TABLE IF NOT EXISTS weread_books (
            book_id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT '',
            author TEXT NOT NULL DEFAULT '',
            cover TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '',
            reader_link TEXT NOT NULL DEFAULT '',
            deep_link TEXT NOT NULL DEFAULT '',
            note_count INTEGER NOT NULL DEFAULT 0,
            review_count INTEGER NOT NULL DEFAULT 0,
            bookmark_count INTEGER NOT NULL DEFAULT 0,
            reading_progress INTEGER NOT NULL DEFAULT 0,
            finish_reading INTEGER NOT NULL DEFAULT 0,
            read_update_time INTEGER NOT NULL DEFAULT 0,
            local_book_id TEXT,
            synced_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_weread_books_update ON weread_books(read_update_time DESC);
        ",
    )?;
    Ok(())
}

pub fn resolve_weread_api_key(state: &SipState) -> Option<(String, &'static str)> {
    if let Some(k) = state
        .local_keys
        .lock()
        .get("weread")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        return Some((k, "saved"));
    }
    if let Ok(env_k) = std::env::var("WEREAD_API_KEY") {
        let clean = env_k.trim().to_string();
        if !clean.is_empty() {
            return Some((clean, "env"));
        }
    }
    None
}

pub fn save_weread_api_key(state: &SipState, api_key: &str) -> Result<()> {
    let clean = api_key.trim();
    state.set_local_api_key("weread", clean)?;
    Ok(())
}

fn mask_key(raw: &str) -> String {
    let chars: Vec<char> = raw.chars().collect();
    if chars.len() <= 8 {
        return "*".repeat(chars.len());
    }
    let head: String = chars[..4].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}••••{tail}")
}

fn find_tool(dirs: impl Iterator<Item = PathBuf>, bin: &str) -> Option<PathBuf> {
    #[cfg(windows)]
    let names = ["exe","cmd","bat"].map(|ext|format!("{bin}.{ext}"));
    #[cfg(not(windows))]
    let names = [bin.to_owned()];
    for dir in dirs.filter(|p|p.is_absolute()) {
        for name in &names {
            let candidate = dir.join(name);
            let Ok(meta) = candidate.metadata() else { continue };
            if !meta.is_file() { continue }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if meta.permissions().mode() & 0o111 == 0 { continue }
            }
            // 系统 Python 占位入口会打开应用商店。检测阶段只运行已安装的解释器。
            #[cfg(windows)]
            if bin.starts_with("python") && dir.ends_with("Microsoft/WindowsApps") { continue }
            return Some(candidate);
        }
    }
    None
}

fn find_in_path(bin: &str) -> Option<String> {
    let paths = std::env::var_os("PATH")?;
    find_tool(std::env::split_paths(&paths), bin).map(|p|p.to_string_lossy().into_owned())
}

pub fn detect_local_weread_clis() -> WeReadCliStatus {
    let weread_cli = find_in_path("weread-cli");
    let mut weread_exporter = find_in_path("weread-exporter");
    let python3 = find_in_path("python3").or_else(|| find_in_path("python"));
    if weread_exporter.is_none() {
        if let Some(ref py) = python3 {
            let probe = crate::desktop_process::command(py)
                .args(["-c", "import weread_exporter; print('ok')"])
                .output()
                .ok();
            if probe.is_some_and(|o| o.status.success()) {
                weread_exporter = Some(format!("{py} -m weread_exporter"));
            }
        }
    }
    WeReadCliStatus {
        weread_cli,
        weread_exporter,
        python3,
    }
}

pub fn list_weread_books(state: &SipState) -> Result<Vec<WeReadBook>> {
    ensure_weread_tables(state)?;
    let db = state.rss_db.lock();
    let mut stmt = db.conn().prepare(
        "SELECT book_id, title, author, cover, category, reader_link, deep_link,
                note_count, review_count, bookmark_count, reading_progress,
                finish_reading, read_update_time, local_book_id, synced_at
         FROM weread_books
         ORDER BY (note_count + review_count) DESC, read_update_time DESC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(WeReadBook {
            book_id: r.get(0)?,
            title: r.get(1)?,
            author: r.get(2)?,
            cover: r.get(3)?,
            category: r.get(4)?,
            reader_link: r.get(5)?,
            deep_link: r.get(6)?,
            note_count: r.get(7)?,
            review_count: r.get(8)?,
            bookmark_count: r.get(9)?,
            reading_progress: r.get(10)?,
            finish_reading: r.get::<_, i32>(11)? != 0,
            read_update_time: r.get(12)?,
            local_book_id: r.get(13)?,
            synced_at: r.get(14)?,
        })
    })?;
    Ok(rows.filter_map(|r| r.ok()).collect())
}

fn upsert_weread_book(state: &SipState, b: &WeReadBook) -> Result<()> {
    ensure_weread_tables(state)?;
    let db = state.rss_db.lock();
    if weread_policy::blocked(db.conn(), &b.book_id)? {return Ok(());}
    db.conn().execute(
        "INSERT INTO weread_books(
            book_id, title, author, cover, category, reader_link, deep_link,
            note_count, review_count, bookmark_count, reading_progress,
            finish_reading, read_update_time, local_book_id, synced_at
         ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)
         ON CONFLICT(book_id) DO UPDATE SET
            title = CASE WHEN excluded.title != '' THEN excluded.title ELSE weread_books.title END,
            author = CASE WHEN excluded.author != '' THEN excluded.author ELSE weread_books.author END,
            cover = CASE WHEN excluded.cover != '' THEN excluded.cover ELSE weread_books.cover END,
            category = CASE WHEN excluded.category != '' THEN excluded.category ELSE weread_books.category END,
            reader_link = CASE WHEN excluded.reader_link != '' THEN excluded.reader_link ELSE weread_books.reader_link END,
            deep_link = CASE WHEN excluded.deep_link != '' THEN excluded.deep_link ELSE weread_books.deep_link END,
            note_count = MAX(excluded.note_count, weread_books.note_count),
            review_count = MAX(excluded.review_count, weread_books.review_count),
            bookmark_count = MAX(excluded.bookmark_count, weread_books.bookmark_count),
            reading_progress = CASE WHEN excluded.reading_progress > 0 THEN excluded.reading_progress ELSE weread_books.reading_progress END,
            finish_reading = CASE WHEN excluded.finish_reading != 0 THEN 1 ELSE weread_books.finish_reading END,
            read_update_time = MAX(excluded.read_update_time, weread_books.read_update_time),
            local_book_id = COALESCE(excluded.local_book_id, weread_books.local_book_id),
            synced_at = excluded.synced_at",
        params![
            b.book_id,
            b.title,
            b.author,
            b.cover,
            b.category,
            b.reader_link,
            b.deep_link,
            b.note_count,
            b.review_count,
            b.bookmark_count,
            b.reading_progress,
            if b.finish_reading { 1 } else { 0 },
            b.read_update_time,
            b.local_book_id,
            b.synced_at
        ],
    )?;
    Ok(())
}

pub fn get_weread_status(state: &SipState) -> Result<Value> {
    ensure_weread_tables(state)?;
    let key_info = resolve_weread_api_key(state);
    let mut books = list_weread_books(state)?;
    let local=state.book_db.lock().list_books()?;
    let mut index=HashMap::new();
    for book in local {
        let key=normalize_book_title_key(&book.title);
        if key.chars().count()>=2 {
            index.entry(key).and_modify(|id| *id=None).or_insert(Some(book.id));
        }
    }
    for b in &mut books {
        b.local_book_id=index.get(&normalize_book_title_key(&b.title)).cloned().flatten();
    }
    let modes=weread_policy::list(state.rss_db.lock().conn())?;
    let highlights_count: i64=state.rss_db.lock().conn().query_row(
        "SELECT COUNT(*) FROM highlights WHERE source_kind='weread' AND deleted_at IS NULL",[],|r|r.get(0))?;
    let matched_local = books.iter().filter(|b| b.local_book_id.is_some()).count();
    let last_sync = state
        .rss_db
        .lock()
        .get_kv("weread_last_sync")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    let cli_tools = detect_local_weread_clis();
    Ok(json!({
        "configured": key_info.is_some(),
        "keySource": key_info.as_ref().map(|(_, s)| *s).unwrap_or("none"),
        "maskedKey": key_info.as_ref().map(|(k, _)| mask_key(k)).unwrap_or_default(),
        "cliTools": cli_tools,
        "booksCount": books.len() - books.iter().filter(|b| modes.get(&b.book_id).is_some_and(|m|m=="hidden")).count(),
        "bookModes": modes,
        "highlightsCount": highlights_count,
        "matchedLocalCount": matched_local,
        "lastSyncAt": last_sync,
        "books": books,
    }))
}

async fn call_weread_gateway(
    state: &SipState,
    api_key: &str,
    api_name: &str,
    extra: Value,
) -> Result<Value> {
    let mut body = serde_json::Map::new();
    body.insert("api_name".to_string(), Value::String(api_name.to_string()));
    body.insert(
        "skill_version".to_string(),
        Value::String(WEREAD_SKILL_VERSION.to_string()),
    );
    if let Some(obj) = extra.as_object() {
        for (k, v) in obj {
            body.insert(k.clone(), v.clone());
        }
    }
    let resp = state
        .http()
        .post(WEREAD_GATEWAY_URL)
        .header("Authorization", format!("Bearer {api_key}"))
        .header("Content-Type", "application/json")
        .json(&Value::Object(body))
        .send()
        .await?;
    let status = resp.status();
    let val: Value = resp.json().await.map_err(|e| anyhow!("微信读书响应解析失败：{e}"))?;
    if !status.is_success() {
        let msg = val
            .get("errmsg")
            .or_else(|| val.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("接口返回错误");
        return Err(anyhow!("微信读书接口异常（HTTP {}）：{msg}", status.as_u16()));
    }
    if let Some(code) = val.get("errcode").and_then(Value::as_i64) {
        if code != 0 {
            let msg = val
                .get("errmsg")
                .and_then(Value::as_str)
                .unwrap_or("请检查 WEREAD_API_KEY 是否有效");
            return Err(anyhow!("微信读书接口错误 ({code})：{msg}"));
        }
    }
    Ok(val)
}

/// Maps WeRead `colorStyle` (1=红, 2=紫, 3=蓝, 4=绿, 5=黄, 0=默认黄) 1:1 to Sip's 5-color palette.
pub fn map_weread_color(style: i64) -> &'static str {
    match style {
        1 => "rose",
        2 => "violet",
        3 => "sky",
        4 => "emerald",
        5 | 0 => "amber",
        _ => "amber",
    }
}

fn parse_range_start(range: &str) -> f64 {
    range
        .split('-')
        .next()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .unwrap_or(0.0)
}

pub fn normalize_book_title_key(raw: &str) -> String {
    let mut s = raw.to_lowercase();
    for sep in ["（", "(", "：", ":", "——", "—", " - ", "·"] {
        if let Some((head, _)) = s.split_once(sep) {
            if head.chars().count() >= 2 {
                s = head.to_string();
            }
        }
    }
    s.chars()
        .filter(|c| c.is_alphanumeric() || (*c as u32) >= 0x4E00)
        .collect()
}

// 书名去掉副标题后必须唯一匹配。笔记按原始来源读取，不复制、不覆盖。
pub fn stitch_weread_with_local_books(state: &SipState) -> Result<usize> {
    Ok(get_weread_status(state)?["matchedLocalCount"].as_u64().unwrap_or(0) as usize)
}

pub async fn sync_weread_all(state: &SipState, max_books: usize) -> Result<Value> {
    ensure_weread_tables(state)?;
    let (api_key, _) = resolve_weread_api_key(state)
        .ok_or_else(|| anyhow!("请先填写微信读书 WEREAD_API_KEY（格式 wrk-xxxxxxxx）"))?;

    let now_ms = chrono::Utc::now().timestamp_millis();
    let modes=weread_policy::list(state.rss_db.lock().conn())?;

    // 1. Pull Bookshelf (/shelf/sync)
    let shelf = call_weread_gateway(state, &api_key, "/shelf/sync", json!({})).await?;
    let mut shelf_map: HashMap<String, WeReadBook> = HashMap::new();
    if let Some(arr) = shelf.get("books").and_then(Value::as_array) {
        for item in arr {
            let book_id = item
                .get("bookId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if book_id.is_empty() {
                continue;
            }
            if modes.contains_key(&book_id) {continue;}
            let title = item.get("title").and_then(Value::as_str).unwrap_or("").to_string();
            let local_book_id = None;
            let wb = WeReadBook {
                book_id: book_id.clone(),
                title,
                author: item.get("author").and_then(Value::as_str).unwrap_or("").to_string(),
                cover: item.get("cover").and_then(Value::as_str).unwrap_or("").to_string(),
                category: item.get("category").and_then(Value::as_str).unwrap_or("").to_string(),
                reader_link: item.get("readerLink").and_then(Value::as_str).unwrap_or("").to_string(),
                deep_link: item.get("deepLink").and_then(Value::as_str).unwrap_or("").to_string(),
                note_count: 0,
                review_count: 0,
                bookmark_count: 0,
                reading_progress: 0,
                finish_reading: item.get("finishReading").and_then(Value::as_i64).unwrap_or(0) == 1,
                read_update_time: item.get("readUpdateTime").and_then(Value::as_i64).unwrap_or(0),
                local_book_id,
                synced_at: now_ms,
            };
            upsert_weread_book(state, &wb)?;
            shelf_map.insert(book_id, wb);
        }
    }

    // 2. Cursor-paginate all notebooks (/user/notebooks with top-level count + lastSort)
    let mut last_sort: Option<i64> = None;
    let mut notebook_ids: Vec<String> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    for _page in 0..20 {
        let params_val = match last_sort {
            Some(ls) => json!({ "count": 100, "lastSort": ls }),
            None => json!({ "count": 100 }),
        };
        let nb = call_weread_gateway(state, &api_key, "/user/notebooks", params_val).await?;
        let Some(books_arr) = nb.get("books").and_then(Value::as_array) else {
            break;
        };
        if books_arr.is_empty() {
            break;
        }
        let mut page_last_sort = None;
        for entry in books_arr {
            let book_id = entry
                .get("bookId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if book_id.is_empty() {
                continue;
            }
            if let Some(s) = entry.get("sort").and_then(Value::as_i64) {
                page_last_sort = Some(s);
            }
            if modes.contains_key(&book_id) {continue;}
            let b_obj = entry.get("book").unwrap_or(&Value::Null);
            let title = b_obj
                .get("title")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| shelf_map.get(&book_id).map(|b| b.title.clone()))
                .unwrap_or_else(|| book_id.clone());
            let author = b_obj
                .get("author")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| shelf_map.get(&book_id).map(|b| b.author.clone()))
                .unwrap_or_default();
            let cover = b_obj
                .get("cover")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| shelf_map.get(&book_id).map(|b| b.cover.clone()))
                .unwrap_or_default();
            let note_count = entry.get("noteCount").and_then(Value::as_i64).unwrap_or(0);
            let review_count = entry.get("reviewCount").and_then(Value::as_i64).unwrap_or(0);
            let bookmark_count = entry.get("bookmarkCount").and_then(Value::as_i64).unwrap_or(0);
            let reading_progress = entry.get("readingProgress").and_then(Value::as_i64).unwrap_or(0);
            let finish_reading = entry.get("markedStatus").and_then(Value::as_i64).unwrap_or(0) == 1;
            let reader_link = shelf_map
                .get(&book_id)
                .map(|b| b.reader_link.clone())
                .unwrap_or_default();
            let deep_link = shelf_map
                .get(&book_id)
                .map(|b| b.deep_link.clone())
                .unwrap_or_default();
            let local_book_id = None;

            let wb = WeReadBook {
                book_id: book_id.clone(),
                title,
                author,
                cover,
                category: shelf_map
                    .get(&book_id)
                    .map(|b| b.category.clone())
                    .unwrap_or_default(),
                reader_link,
                deep_link,
                note_count,
                review_count,
                bookmark_count,
                reading_progress,
                finish_reading,
                read_update_time: page_last_sort.unwrap_or(0),
                local_book_id,
                synced_at: now_ms,
            };
            upsert_weread_book(state, &wb)?;
            shelf_map.insert(book_id.clone(), wb);
            if (note_count + review_count) > 0 && seen_ids.insert(book_id.clone()) {
                notebook_ids.push(book_id);
            }
        }
        let has_more = nb.get("hasMore").and_then(Value::as_i64).unwrap_or(0) == 1;
        if !has_more || page_last_sort.is_none() || page_last_sort == last_sort {
            break;
        }
        last_sort = page_last_sort;
    }

    // 3. Pull highlights + personal thoughts per notebook book
    let mut synced_highlights = 0usize;
    let mut synced_books_detail = 0usize;
    let cap = max_books.clamp(1, 80);
    for book_id in notebook_ids.into_iter().take(cap) {
        if weread_policy::blocked(state.rss_db.lock().conn(), &book_id)? {continue;}
        if let Ok(cnt) = sync_single_weread_book_notes(state, &api_key, &book_id, shelf_map.get(&book_id)).await {
            synced_highlights += cnt;
            synced_books_detail += 1;
        }
    }


    let _ = state
        .rss_db
        .lock()
        .set_kv("weread_last_sync", &now_ms.to_string());

    let status = get_weread_status(state)?;
    Ok(json!({
        "ok": true,
        "syncedBooksDetail": synced_books_detail,
        "syncedHighlights": synced_highlights,
        "matchedLocal": status["matchedLocalCount"],
        "status": status,
    }))
}

pub async fn sync_single_weread_book_notes(
    state: &SipState,
    api_key: &str,
    book_id: &str,
    book_meta: Option<&WeReadBook>,
) -> Result<usize> {
    let bm_val =
        call_weread_gateway(state, api_key, "/book/bookmarklist", json!({ "bookId": book_id }))
            .await?;

    let mut chapter_titles: HashMap<i64, (i64, String)> = HashMap::new();
    if let Some(chs) = bm_val.get("chapters").and_then(Value::as_array) {
        for c in chs {
            let uid = c.get("chapterUid").and_then(Value::as_i64).unwrap_or(0);
            let idx = c.get("chapterIdx").and_then(Value::as_i64).unwrap_or(uid);
            let title = c
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            chapter_titles.insert(uid, (idx, title));
        }
    }

    let book_title = book_meta
        .map(|b| b.title.clone())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            bm_val
                .get("book")
                .and_then(|b| b.get("title"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| format!("微信读书 #{book_id}"));
    let book_author = book_meta
        .map(|b| b.author.clone())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            bm_val
                .get("book")
                .and_then(|b| b.get("author"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| "微信读书".to_string());
    let reader_link = book_meta
        .map(|b| b.reader_link.clone())
        .unwrap_or_default();

    // Pull personal thoughts & reviews (/review/list/mine uses lowercase `bookid`)
    struct WeReadReviewEntry {
        review_id: String,
        quote_orig: String,
        content: String,
        ch_uid: i64,
        range: String,
        create_sec: i64,
        ch_name: String,
        color: &'static str,
    }
    let mut thought_by_range: HashMap<(i64, String), Vec<String>> = HashMap::new();
    let mut all_real_reviews: Vec<WeReadReviewEntry> = Vec::new();
    let mut synckey = 0i64;
    for _ in 0..8 {
        let rev_val = call_weread_gateway(
            state,
            api_key,
            "/review/list/mine",
            json!({ "bookid": book_id, "count": 50, "synckey": synckey }),
        )
        .await;
        let Ok(rv) = rev_val else { break };
        let Some(arr) = rv.get("reviews").and_then(Value::as_array) else {
            break;
        };
        if arr.is_empty() {
            break;
        }
        for entry in arr {
            let r_obj = entry.get("review").unwrap_or(entry);
            let review_id = entry
                .get("reviewId")
                .or_else(|| r_obj.get("reviewId"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let content = r_obj
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            // Skip empty-content review stubs (WeRead emits duplicate review records with content="" for colored underlines)
            if content.is_empty() {
                continue;
            }
            let abstract_text = r_obj
                .get("abstract")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let range = r_obj
                .get("range")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let ch_uid = r_obj.get("chapterUid").and_then(Value::as_i64).unwrap_or(0);
            let create_ts = r_obj.get("createTime").and_then(Value::as_i64).unwrap_or(0);
            let ch_name = r_obj
                .get("chapterName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let color = r_obj
                .get("colorStyle")
                .and_then(Value::as_i64)
                .map(map_weread_color)
                .unwrap_or("sky");
            if !range.is_empty() {
                thought_by_range
                    .entry((ch_uid, range.clone()))
                    .or_default()
                    .push(content.clone());
            }
            all_real_reviews.push(WeReadReviewEntry {
                review_id,
                quote_orig: if abstract_text.is_empty() {
                    content.clone()
                } else {
                    abstract_text
                },
                content,
                ch_uid,
                range,
                create_sec: create_ts,
                ch_name,
                color,
            });
        }
        let has_more = rv.get("hasMore").and_then(Value::as_i64).unwrap_or(0) == 1;
        let next_sk = rv.get("synckey").and_then(Value::as_i64).unwrap_or(0);
        if !has_more || next_sk == synckey {
            break;
        }
        synckey = next_sk;
    }

    let mut count = 0usize;
    let mut attached_ranges: HashSet<(i64, String)> = HashSet::new();
    let mut valid_rev_ext_ids: HashSet<String> = HashSet::new();
    let source_id = format!("weread:{book_id}");

    let db = state.rss_db.lock();
    if weread_policy::blocked(db.conn(),book_id)? {return Ok(0);}
    if let Some(arr) = bm_val.get("updated").and_then(Value::as_array) {
        for item in arr {
            let mark_text = item
                .get("markText")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if mark_text.is_empty() {
                continue;
            }
            let bm_id = item
                .get("bookmarkId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let ch_uid = item.get("chapterUid").and_then(Value::as_i64).unwrap_or(0);
            let range = item
                .get("range")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let style = item.get("colorStyle").and_then(Value::as_i64).unwrap_or(0);
            let color = map_weread_color(style);
            let create_sec = item
                .get("createTime")
                .and_then(Value::as_i64)
                .unwrap_or_else(|| chrono::Utc::now().timestamp());
            let (ch_idx, ch_title) = chapter_titles
                .get(&ch_uid)
                .cloned()
                .unwrap_or((ch_uid, String::new()));

            let thoughts = thought_by_range
                .get(&(ch_uid, range.clone()))
                .cloned()
                .unwrap_or_default();
            if !thoughts.is_empty() {
                attached_ranges.insert((ch_uid, range.clone()));
            }
            let note_body = thoughts.join("\n");
            let ext_id = if !bm_id.is_empty() {
                format!("weread:{book_id}:{bm_id}")
            } else {
                format!(
                    "weread:{book_id}:{}",
                    crate::rss_api::sha256_short(&format!("{ch_uid}|{range}|{mark_text}"))
                )
            };
            let position_order = (ch_idx as f64) * 1_000_000.0 + parse_range_start(&range);
            let anchor_json = json!({
                "schema": "weread-range-v1",
                "bookId": book_id,
                "bookmarkId": bm_id,
                "chapterUid": ch_uid,
                "range": range,
                "selectors": [{ "type": "TextQuoteSelector", "exact": mark_text }]
            })
            .to_string();
            let time_label = if ch_title.is_empty() {
                "微信读书".to_string()
            } else {
                format!("微信读书 · {ch_title}")
            };
            let hl = HighlightItem {
                id: format!("hl:wr:{}", crate::rss_api::sha256_short(&ext_id)),
                source_kind: "weread".to_string(),
                source_id: source_id.clone(),
                source_title: book_title.clone(),
                source_author: book_author.clone(),
                source_url: reader_link.clone(),
                quote_orig: mark_text,
                quote_zh: String::new(),
                note: note_body,
                time_label,
                timestamp_sec: None,
                created_at: create_sec * 1000,
                color: color.to_string(),
                tags: vec!["微信读书".to_string()],
                anchor_json,
                position_order,
                external_id: ext_id,
                color_updated_at: 0,
            };
            db.upsert_external_highlight(&hl)?;
            count += 1;
        }
    }

    // Persist real thoughts/reviews whose (chapterUid, range) was NOT already merged into a bookmark
    for rev in all_real_reviews {
        if !rev.range.is_empty() && attached_ranges.contains(&(rev.ch_uid, rev.range.clone())) {
            continue;
        }
        let ext_id = if !rev.review_id.is_empty() {
            format!("weread_rev:{book_id}:{}", rev.review_id)
        } else {
            format!(
                "weread_rev:{book_id}:{}",
                crate::rss_api::sha256_short(&format!("{}|{}|{}", rev.ch_uid, rev.quote_orig, rev.content))
            )
        };
        valid_rev_ext_ids.insert(ext_id.clone());
        let (ch_idx, mapped_title) = chapter_titles
            .get(&rev.ch_uid)
            .cloned()
            .unwrap_or((rev.ch_uid, rev.ch_name));
        let label = if mapped_title.is_empty() {
            "微信读书 · 想法".to_string()
        } else {
            format!("微信读书 · {mapped_title}")
        };
        let note_field = if rev.content == rev.quote_orig {
            String::new()
        } else {
            rev.content
        };
        let hl = HighlightItem {
            id: format!("hl:wrr:{}", crate::rss_api::sha256_short(&ext_id)),
            source_kind: "weread".to_string(),
            source_id: source_id.clone(),
            source_title: book_title.clone(),
            source_author: book_author.clone(),
            source_url: reader_link.clone(),
            quote_orig: rev.quote_orig,
            quote_zh: String::new(),
            note: note_field,
            time_label: label,
            timestamp_sec: None,
            created_at: if rev.create_sec > 0 {
                rev.create_sec * 1000
            } else {
                chrono::Utc::now().timestamp_millis()
            },
            color: rev.color.to_string(),
            tags: vec!["微信读书".to_string(), "想法".to_string()],
            anchor_json: json!({ "schema": "weread-review-v1", "bookId": book_id, "chapterUid": rev.ch_uid, "range": rev.range }).to_string(),
            position_order: (ch_idx as f64) * 1_000_000.0 + parse_range_start(&rev.range),
            external_id: ext_id,
            color_updated_at: 0,
        };
        db.upsert_external_highlight(&hl)?;
        count += 1;
    }

    // Prune obsolete duplicate weread_rev rows for this book from earlier syncs
    let rev_prefix = format!("weread_rev:{book_id}:%");
    if let Ok(mut stmt) = db
        .conn()
        .prepare("SELECT id, external_id FROM highlights WHERE external_id LIKE ?1")
    {
        let existing_revs: Vec<(String, String)> = stmt
            .query_map(params![rev_prefix], |r| Ok((r.get(0)?, r.get(1)?)))
            .ok()
            .into_iter()
            .flatten()
            .filter_map(|r| r.ok())
            .collect();
        for (row_id, eid) in existing_revs {
            if !valid_rev_ext_ids.contains(&eid) {
                let _ = db.conn().execute("DELETE FROM highlights WHERE id = ?1", params![row_id]);
            }
        }
    }

    Ok(count)
}

pub async fn fetch_weread_info(state: &SipState, book_id: &str) -> Result<Value> {
    let (key, _) = resolve_weread_api_key(state)
        .ok_or_else(|| anyhow!("请先配置微信读书 WEREAD_API_KEY"))?;
    let info = call_weread_gateway(state, &key, "/book/info", json!({"bookId": book_id})).await?;
    Ok(json!({
        "intro": info["intro"], "publisher": info["publisher"], "translator": info["translator"],
        "wordCount": info["wordCount"], "rating": info["newRating"], "ratingCount": info["newRatingCount"],
        "readerLink": info["readerLink"], "deepLink": info["deepLink"], "category": info["category"],
        "cover": info["cover"],
    }))
}

pub async fn fetch_weread_chapters(state: &SipState, book_id: &str) -> Result<Value> {
    let (key, _) = resolve_weread_api_key(state)
        .ok_or_else(|| anyhow!("请先配置微信读书 WEREAD_API_KEY"))?;
    let data = call_weread_gateway(state, &key, "/book/chapterinfo", json!({"bookId": book_id})).await?;
    let chapters = data.get("chapters").and_then(Value::as_array)
        .ok_or_else(|| anyhow!("微信读书未返回章节目录"))?;
    let items: Vec<Value> = chapters.iter().filter_map(|c| {
        let uid = c.get("chapterUid")?.as_u64().filter(|id| *id > 0)?;
        let title = c.get("title")?.as_str()?.trim();
        (!title.is_empty()).then(|| json!({"chapterUid": uid, "title": title}))
    }).collect();
    Ok(json!({"chapters": items}))
}

pub async fn fetch_weread_popular_highlights(state: &SipState, book_id: &str, uid: u64) -> Result<Value> {
    let (api_key, _) = resolve_weread_api_key(state)
        .ok_or_else(|| anyhow!("请先配置微信读书 WEREAD_API_KEY"))?;
    let val = call_weread_gateway(
        state,
        &api_key,
        "/book/bestbookmarks",
        json!({ "bookId": book_id, "chapterUid": uid }),
    )
    .await?;
    let mut ch_map: HashMap<i64, String> = HashMap::new();
    if let Some(chs) = val.get("chapters").and_then(Value::as_array) {
        for c in chs {
            let uid = c.get("chapterUid").and_then(Value::as_i64).unwrap_or(0);
            let t = c.get("title").and_then(Value::as_str).unwrap_or("").to_string();
            ch_map.insert(uid, t);
        }
    }
    let items: Vec<Value> = val
        .get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|it| {
                    let uid = it.get("chapterUid").and_then(Value::as_i64).unwrap_or(0);
                    json!({
                        "bookmarkId": it.get("bookmarkId").and_then(Value::as_str).unwrap_or(""),
                        "markText": it.get("markText").and_then(Value::as_str).unwrap_or(""),
                        "totalCount": it.get("totalCount").and_then(Value::as_i64).unwrap_or(0),
                        "chapterTitle": ch_map.get(&uid).cloned().unwrap_or_default(),
                        "range": it.get("range").and_then(Value::as_str).unwrap_or(""),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    // 顶层是全书热门划线条数。每项的同名字段是该句的划线人数。
    let total = val.get("totalCount").and_then(Value::as_u64);
    Ok(json!({ "bookId": book_id, "totalCount": total, "items": items }))
}

/// Track 2 Pluggable Open-Source CLI Adapter: runs user's locally installed `weread-exporter`
/// to export an EPUB and automatically imports & stitches WeRead highlights into Sip Bookshelf.
pub fn export_weread_epub_via_local_cli(state: &SipState, book_id: &str) -> Result<Value> {
    let cli = detect_local_weread_clis();
    let Some(exporter) = cli.weread_exporter else {
        return Err(anyhow!(
            "未检测到本机 weread-exporter CLI。如需导出本地 EPUB，可先自行安装开源项目 weread-exporter，或直接点击「导入已导出 EPUB 文件夹」。"
        ));
    };
    let out_dir = state.data_dir.join("weread-epubs");
    std::fs::create_dir_all(&out_dir)?;

    let before: HashSet<PathBuf> = std::fs::read_dir(&out_dir)?
        .flatten()
        .map(|e| e.path())
        .collect();

    let status = if exporter.contains(" -m weread_exporter") {
        let py = cli.python3.unwrap_or_else(|| "python3".to_string());
        crate::desktop_process::command(&py)
            .args([
                "-m",
                "weread_exporter",
                "-b",
                book_id,
                "-o",
                "epub",
                "--output-dir",
                &out_dir.to_string_lossy(),
            ])
            .output()?
    } else {
        crate::desktop_process::command(&exporter)
            .args([
                "-b",
                book_id,
                "-o",
                "epub",
                "--output-dir",
                &out_dir.to_string_lossy(),
            ])
            .output()?
    };

    if !status.status.success() {
        let stderr = String::from_utf8_lossy(&status.stderr);
        return Err(anyhow!(
            "本机 weread-exporter 执行失败：{}",
            stderr.trim().chars().take(260).collect::<String>()
        ));
    }

    let mut imported = 0usize;
    for ent in std::fs::read_dir(&out_dir)?.flatten() {
        let p = ent.path();
        if !before.contains(&p)
            && p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "epub" | "pdf"))
        {
            if crate::book_tools::import_book_from_path(state, &p.to_string_lossy(), false).is_ok() {
                imported += 1;
            }
        }
    }
    let stitched = stitch_weread_with_local_books(state).unwrap_or(0);
    Ok(json!({
        "ok": true,
        "imported": imported,
        "stitched": stitched,
        "outputDir": out_dir.to_string_lossy(),
    }))
}

/// Batch-imports EPUB/PDF files from any user folder (e.g. exported by weread-exporter) and stitches WeRead highlights.
pub fn import_weread_epub_folder(state: &SipState, folder_path: &str) -> Result<Value> {
    let dir = Path::new(folder_path.trim());
    if !dir.is_dir() {
        return Err(anyhow!("文件夹不存在：{folder_path}"));
    }
    let mut imported = 0usize;
    let mut skipped = 0usize;
    for ent in std::fs::read_dir(dir)?.flatten() {
        let p = ent.path();
        if !p.is_file() {
            continue;
        }
        let is_book = p
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "epub" | "pdf" | "txt" | "md"));
        if !is_book {
            continue;
        }
        match crate::book_tools::import_book_from_path(state, &p.to_string_lossy(), false) {
            Ok(_) => imported += 1,
            Err(_) => skipped += 1,
        }
    }
    let stitched = stitch_weread_with_local_books(state).unwrap_or(0);
    Ok(json!({
        "ok": true,
        "imported": imported,
        "skipped": skipped,
        "stitched": stitched,
    }))
}

#[cfg(test)]
mod tests {
    #[test]
    fn windows_desktop_resolves_installed_tools_in_paths_with_spaces() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("本机 工具");
        std::fs::create_dir(&dir).unwrap();
        let bin = dir.join(if cfg!(windows) { "weread-exporter.exe" } else { "weread-exporter" });
        std::fs::write(&bin, "sample").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        assert_eq!(super::find_tool(std::iter::once(dir), "weread-exporter"), Some(bin));
    }

    use super::*;

    #[test]
    fn normalizes_cjk_book_titles_for_epub_stitching() {
        assert_eq!(
            normalize_book_title_key("置身事内：中国政府与经济发展（精装版）"),
            "置身事内"
        );
        assert_eq!(
            normalize_book_title_key("Designing Data-Intensive Applications (O'Reilly)"),
            "designingdataintensiveapplications"
        );
        assert_eq!(parse_range_start("2959-3007"), 2959.0);
    }

    #[test]
    fn maps_weread_five_colors_and_cleans_legacy_note_tags() {
        assert_eq!(map_weread_color(1), "rose");
        assert_eq!(map_weread_color(2), "violet");
        assert_eq!(map_weread_color(3), "sky");
        assert_eq!(map_weread_color(4), "emerald");
        assert_eq!(map_weread_color(5), "amber");
        assert_eq!(map_weread_color(0), "amber");

        let (c1, n1) = crate::rss_db::clean_highlight_color_and_note("amber", "[color:blue] 个人想法");
        assert_eq!(c1, "sky");
        assert_eq!(n1, "个人想法");

        let (c2, n2) = crate::rss_db::clean_highlight_color_and_note("violet", "[color:violet]");
        assert_eq!(c2, "violet");
        assert_eq!(n2, "");

        let (c3, n3) = crate::rss_db::clean_highlight_color_and_note("", "[淡紫] 有意思的观点");
        assert_eq!(c3, "violet");
        assert_eq!(n3, "有意思的观点");
    }
}
