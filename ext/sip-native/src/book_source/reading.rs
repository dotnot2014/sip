//! [INPUT]: catalog 获取目录。db 读取在线书。solidify 渲染章节。
//! [OUTPUT]: 按需读取、换源、追更和导出。只在缓存内检索和回顾。
//! [POS]: 阅读画布与书架入口共用同一份章节缓存。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

use super::catalog::fetch_book_toc;

/// Fetches, purifies, caches, and returns canonical XHTML for one chapter.
pub async fn fetch_and_render_chapter(
    state: &SipState,
    book_id: &str,
    chapter_idx: i64,
    force_refresh: bool,
    intent: ExecutionIntent,
) -> Result<(String, String)> {
    let (title, ch_url, cached_html, source_url, purify_enabled) = {
        let db_g = state.book_db.lock();
        let Some((t, u, h)) = db::get_chapter_body(&db_g, book_id, chapter_idx)? else {
            return Err(anyhow!("章节不存在：{chapter_idx}"));
        };
        let meta = db::get_serial_meta(&db_g, book_id).ok_or_else(|| anyhow!("非网络书源书籍"))?;
        (t, u, h, meta.active_source_url, meta.purify_enabled)
    };
    if !force_refresh && !cached_html.is_empty() {
        return Ok((title, cached_html));
    }

    let row = db::get_source(&state.book_db.lock(), &source_url)?
        .ok_or_else(|| anyhow!("原书源已被移除，请点击换源继续阅读"))?;
    let src = row.parsed().ok_or_else(|| anyhow!("书源规则无效"))?;
    let Some(rule_c) = src.rule_content.clone() else {
        return Err(anyhow!("书源未配置正文规则 ruleContent"));
    };

    let mut visited = HashSet::new();
    let mut next_url = Some(ch_url.clone());
    let mut html_parts = Vec::new();
    let next_ch_url = {
        let db_g = state.book_db.lock();
        db::get_chapter_body(&db_g, book_id, chapter_idx + 1)
            .ok()
            .flatten()
            .map(|(_, u, _)| u)
    };

    for _ in 0..MAX_CONTENT_PAGES {
        let Some(cur_u) = next_url.take() else { break };
        if cur_u.is_empty() || !visited.insert(cur_u.clone()) {
            break;
        }
        if next_ch_url.as_deref() == Some(cur_u.as_str()) {
            break;
        }
        let (clean_ch_url, ch_opt) = parse_url_option(&cur_u);
        let (page_html, final_u, ms) = fetch_legado_url(
            state,
            &src.origin(),
            src.concurrent_rate.as_deref().unwrap_or(""),
            src.header.as_deref(),
            &clean_ch_url,
            &ch_opt,
            intent,
        )
        .await
        .map_err(|e| anyhow!("{e}"))?;
        let _ = db::update_source_health(&state.book_db.lock(), &src.book_source_url, true, Some(ms), false, "");

        let src_c = src.clone();
        let rc = rule_c.clone();
        let js_env = js_env_for(state, &src, intent);
        let (chunk_html, nxt) = tokio::task::spawn_blocking(move || {
            let p = EvalPayload::from_source(&page_html);
            let mut ctx = EvalContext {
                base_url: final_u.clone(),
                book_origin: src_c.origin(),
                ..Default::default()
            };
            let body = rc
                .content
                .as_deref()
                .map(|r| eval_rule_html(&p, r, &mut ctx, Some(&js_env)))
                .unwrap_or_default();
            let n_url = rc
                .next_content_url
                .as_deref()
                .map(|r| eval_rule_string(&p, r, &mut ctx, Some(&js_env), true))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            (body, n_url)
        })
        .await?;
        if !chunk_html.trim().is_empty() {
            html_parts.push(chunk_html);
        }
        next_url = nxt;
    }

    let raw_combined = html_parts.join("\n");
    let custom_rules = {
        let db_g = state.book_db.lock();
        let mut r = db::list_purify_rules(&db_g, Some(&format!("source:{source_url}")))?;
        let r_book = db::list_purify_rules(&db_g, Some(&format!("book:{book_id}")))?;
        for rb in r_book {
            if !r.iter().any(|x| x.id == rb.id) {
                r.push(rb);
            }
        }
        r
    };

    let (paragraphs, plain_text) = solidify::purify_chapter_html(
        &raw_combined,
        rule_c.replace_regex.as_deref(),
        &custom_rules,
        purify_enabled,
    );
    let xhtml = solidify::render_canonical_chapter_xhtml(chapter_idx as usize, &title, &paragraphs);
    db::save_chapter_body(&state.book_db.lock(), book_id, chapter_idx, &xhtml, &plain_text)?;
    Ok((title, xhtml))
}

pub fn build_manifest_json(state: &SipState, book_id: &str) -> Result<Value> {
    let db_g = state.book_db.lock();
    let book = db_g.get_book(book_id)?.ok_or_else(|| anyhow!("书籍不存在"))?;
    let meta = db::get_serial_meta(&db_g, book_id).ok_or_else(|| anyhow!("非网络书源书籍"))?;
    let chapters = db::list_chapters_meta(&db_g, book_id)?;
    Ok(json!({
        "bookId": book.id,
        "title": book.title,
        "author": book.author,
        "sourceName": meta.source_name,
        "chapters": chapters.iter().map(|c| json!({
            "idx": c.chapter_idx,
            "title": c.title,
            "cached": c.cached,
        })).collect::<Vec<_>>(),
    }))
}

pub async fn rpc_check_updates(state: &SipState, payload: &Value) -> Result<Value> {
    let target_id = payload.get("bookId").and_then(Value::as_str).filter(|s| !s.is_empty());
    let books: Vec<(String, String, String, i64)> = {
        let db_g = state.book_db.lock();
        let mut stmt = db_g
            .conn()
            .prepare("SELECT book_id, active_source_url, book_url, total_chapters FROM legado_books")?;
        stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .filter_map(Result::ok)
            .filter(|(id, _, _, _)| target_id.map(|t| t == id).unwrap_or(true))
            .collect()
    };

    let mut updated_books = 0usize;
    let mut new_total = 0i64;
    let now = chrono::Utc::now().timestamp_millis();

    for (book_id, src_url, book_url, old_total) in books {
        let Some(row) = db::get_source(&state.book_db.lock(), &src_url).ok().flatten() else {
            continue;
        };
        let Some(src) = row.parsed() else { continue };
        let Ok((_, _, _, _, chs)) = fetch_book_toc(state, &src, &book_url, ExecutionIntent::SilentSync).await
        else {
            continue;
        };
        let new_len = chs.len() as i64;
        let diff = (new_len - old_total).max(0);
        let latest = chs.last().map(|(t, _)| t.clone()).unwrap_or_default();
        let db_g = state.book_db.lock();
        if diff > 0 {
            let mut stmt = db_g.conn().prepare(
                "INSERT OR IGNORE INTO legado_chapters (book_id, chapter_idx, title, norm_num, norm_title, chapter_url, body_html, body_text, word_count, cached_at)
                 VALUES (?1,?2,?3,?4,?5,?6,'','',0,0)",
            )?;
            for (i, (cname, curl)) in chs.iter().enumerate().skip(old_total as usize) {
                let (nnum, ntitle) = solidify::normalize_chapter_title(cname);
                let _ = stmt.execute(params![book_id, i as i64, cname, nnum, ntitle, curl]);
            }
            updated_books += 1;
            new_total += diff;
        }
        let _ = db_g.conn().execute(
            "UPDATE legado_books
             SET latest_chapter_title = ?2, total_chapters = ?3,
                 unread_new_chapters = unread_new_chapters + ?4,
                 last_checked_at = ?5
             WHERE book_id = ?1",
            params![book_id, latest, new_len, diff, now],
        );
    }
    Ok(json!({ "updatedBooks": updated_books, "newChapters": new_total }))
}

pub async fn rpc_switch_candidates(state: &SipState, payload: &Value) -> Result<Value> {
    let book_id = payload
        .get("bookId")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 bookId"))?;
    let chapter_idx = payload.get("chapterIdx").and_then(Value::as_i64).unwrap_or(0);
    let (title, author, active_src, cur_ch_title) = {
        let db_g = state.book_db.lock();
        let book = db_g.get_book(book_id)?.ok_or_else(|| anyhow!("书籍不存在"))?;
        let meta = db::get_serial_meta(&db_g, book_id).ok_or_else(|| anyhow!("非网络书源书籍"))?;
        let ch_title = db::get_chapter_body(&db_g, book_id, chapter_idx)?
            .map(|(t, _, _)| t)
            .unwrap_or_default();
        (book.title, book.author, meta.active_source_url, ch_title)
    };

    let search = rpc_search(state, &json!({ "query": title, "limit": 8 })).await?;
    let target_key = norm_book_key(&title, &author);
    let target_title_low = title.trim().to_lowercase();
    let mut best_by_source: HashMap<String, (u8, i64, Value)> = HashMap::new();
    if let Some(groups) = search.get("groups").and_then(Value::as_array) {
        for g in groups {
            let gk = g.get("key").and_then(Value::as_str).unwrap_or("");
            let g_title = g.get("title").and_then(Value::as_str).unwrap_or("").trim();
            let g_title_low = g_title.to_lowercase();
            let rank = if gk == target_key {
                0u8
            } else if g_title_low == target_title_low {
                1u8
            } else if g_title.contains(&title) {
                2u8
            } else {
                continue;
            };
            if let Some(srcs) = g.get("sources").and_then(Value::as_array) {
                for s in srcs {
                    let surl = s.get("sourceUrl").and_then(Value::as_str).unwrap_or("").to_string();
                    if surl.is_empty() {
                        continue;
                    }
                    let lat = s.get("latencyMs").and_then(Value::as_i64).unwrap_or(i64::MAX);
                    let replace = match best_by_source.get(&surl) {
                        None => true,
                        Some((prev_rank, prev_lat, _)) => (rank, lat) < (*prev_rank, *prev_lat),
                    };
                    if replace {
                        best_by_source.insert(
                            surl.clone(),
                            (
                                rank,
                                lat,
                                json!({
                                    "sourceUrl": surl,
                                    "sourceName": s["sourceName"],
                                    "bookUrl": s["bookUrl"],
                                    "latencyMs": s["latencyMs"],
                                    "lastChapter": s["lastChapter"],
                                    "isActive": surl == active_src,
                                    "targetChapterTitle": cur_ch_title,
                                }),
                            ),
                        );
                    }
                }
            }
        }
    }
    let mut ranked: Vec<(bool, u8, i64, Value)> = best_by_source
        .into_iter()
        .map(|(surl, (rank, lat, val))| (surl != active_src, rank, lat, val))
        .collect();
    ranked.sort_by_key(|(not_active, rank, lat, _)| (*not_active, *rank, *lat));
    let candidates: Vec<Value> = ranked.into_iter().map(|(_, _, _, v)| v).collect();
    Ok(json!({ "candidates": candidates }))
}

pub async fn rpc_switch_apply(state: &SipState, payload: &Value) -> Result<Value> {
    let book_id = payload
        .get("bookId")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 bookId"))?;
    let new_src_url = payload
        .get("sourceUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 sourceUrl"))?;
    let new_book_url = payload
        .get("bookUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 bookUrl"))?;
    let current_idx = payload.get("chapterIdx").and_then(Value::as_i64).unwrap_or(0).max(0) as usize;

    let old_title = db::get_chapter_body(&state.book_db.lock(), book_id, current_idx as i64)?
        .map(|(t, _, _)| t)
        .unwrap_or_default();

    let row = db::get_source(&state.book_db.lock(), new_src_url)?.ok_or_else(|| anyhow!("目标书源不存在"))?;
    let src = row.parsed().ok_or_else(|| anyhow!("书源规则无效"))?;
    let (_, _, _, _, chs) = fetch_book_toc(state, &src, new_book_url, ExecutionIntent::InteractiveUser).await?;
    if chs.is_empty() {
        return Err(anyhow!("目标书源目录为空"));
    }

    let titles: Vec<String> = chs.iter().map(|(t, _)| t.clone()).collect();
    let matched_idx = solidify::match_chapter_index(current_idx, &old_title, &titles).unwrap_or(0);
    let now = chrono::Utc::now().timestamp_millis();
    let latest = chs.last().map(|(t, _)| t.clone()).unwrap_or_default();

    {
        let db_g = state.book_db.lock();
        db_g.conn().execute(
            "UPDATE legado_books
             SET active_source_url = ?2, source_name = ?3, book_url = ?4,
                 latest_chapter_title = ?5, total_chapters = ?6, cached_chapters = 0,
                 current_chapter_idx = ?7, last_checked_at = ?8
             WHERE book_id = ?1",
            params![
                book_id,
                src.book_source_url,
                src.book_source_name,
                new_book_url,
                latest,
                chs.len() as i64,
                matched_idx as i64,
                now
            ],
        )?;
        db_g.conn()
            .execute("DELETE FROM legado_chapters WHERE book_id = ?1", params![book_id])?;
        let mut stmt = db_g.conn().prepare(
            "INSERT INTO legado_chapters (book_id, chapter_idx, title, norm_num, norm_title, chapter_url, body_html, body_text, word_count, cached_at)
             VALUES (?1,?2,?3,?4,?5,?6,'','',0,0)",
        )?;
        for (i, (cname, curl)) in chs.iter().enumerate() {
            let (nnum, ntitle) = solidify::normalize_chapter_title(cname);
            stmt.execute(params![book_id, i as i64, cname, nnum, ntitle, curl])?;
        }
    }

    let (matched_title, _) = fetch_and_render_chapter(
        state,
        book_id,
        matched_idx as i64,
        true,
        ExecutionIntent::InteractiveUser,
    )
    .await?;
    Ok(json!({
        "matchedIdx": matched_idx,
        "matchedTitle": matched_title,
        "sourceName": src.book_source_name,
        "totalChapters": chs.len(),
    }))
}

pub async fn rpc_cache_chapters(state: &SipState, payload: &Value) -> Result<Value> {
    let book_id = payload
        .get("bookId")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 bookId"))?;
    let start = payload.get("startIdx").and_then(Value::as_i64).unwrap_or(0).max(0);
    let count = payload.get("count").and_then(Value::as_i64).unwrap_or(50).clamp(1, 500);
    let metas = db::list_chapters_meta(&state.book_db.lock(), book_id)?;
    let mut cached_now = 0usize;
    let mut failed = 0usize;
    for m in metas
        .into_iter()
        .filter(|m| m.chapter_idx >= start && !m.cached)
        .take(count as usize)
    {
        match fetch_and_render_chapter(
            state,
            book_id,
            m.chapter_idx,
            false,
            ExecutionIntent::BackgroundPrefetch,
        )
        .await
        {
            Ok(_) => cached_now += 1,
            Err(_) => {
                failed += 1;
                if failed >= 3 {
                    break;
                }
            }
        }
    }
    let meta = db::get_serial_meta(&state.book_db.lock(), book_id);
    Ok(json!({
        "cachedAdded": cached_now,
        "failed": failed,
        "serialMeta": meta,
    }))
}

pub async fn rpc_solidify_epub(state: &SipState, payload: &Value) -> Result<Value> {
    let book_id = payload
        .get("bookId")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 bookId"))?;
    let only_cached = payload.get("onlyCached").and_then(Value::as_bool).unwrap_or(true);
    let (book, metas) = {
        let db_g = state.book_db.lock();
        let b = db_g.get_book(book_id)?.ok_or_else(|| anyhow!("书籍不存在"))?;
        let m = db::list_chapters_meta(&db_g, book_id)?;
        (b, m)
    };
    if metas.is_empty() {
        return Err(anyhow!("本书尚无章节目录"));
    }

    let mut chapters_out = Vec::new();
    for m in metas {
        let html = if m.cached {
            db::get_chapter_body(&state.book_db.lock(), book_id, m.chapter_idx)?
                .map(|(_, _, h)| h)
                .unwrap_or_default()
        } else if !only_cached {
            fetch_and_render_chapter(
                state,
                book_id,
                m.chapter_idx,
                false,
                ExecutionIntent::BackgroundPrefetch,
            )
            .await
            .map(|(_, h)| h)
            .unwrap_or_else(|_| {
                solidify::render_canonical_chapter_xhtml(
                    m.chapter_idx as usize,
                    &m.title,
                    &["（本章暂未抓取成功）".to_string()],
                )
            })
        } else {
            // Keep canonical spine slot so CFI offsets stay 100% intact even for partial solidifications
            solidify::render_canonical_chapter_xhtml(
                m.chapter_idx as usize,
                &m.title,
                &["（尚未离线缓存）".to_string()],
            )
        };
        chapters_out.push((m.title, html));
    }

    let bytes =
        solidify::build_zero_offset_epub_bytes(&book.title, &book.author, &chapters_out, None, "image/png")?;
    let hash = sha256_bytes(&bytes);
    let safe_title: String = book
        .title
        .chars()
        .filter(|c| !['/', '\\', ':', '*', '?', '"', '<', '>', '|'].contains(c))
        .collect();
    let dir = state.book_db.lock().books_dir();
    std::fs::create_dir_all(&dir)?;
    let out_path = dir.join(format!(
        "{}-{}.epub",
        if safe_title.is_empty() {
            "book"
        } else {
            safe_title.trim()
        },
        &hash[..8]
    ));
    std::fs::write(&out_path, &bytes)?;

    let out_str = out_path.to_string_lossy().to_string();
    let now = chrono::Utc::now().timestamp_millis();
    {
        let db_g = state.book_db.lock();
        // In-place upgrade preserving `books.id` so every highlight/bookmark/CFI remains intact!
        db_g.conn().execute(
            "UPDATE books SET format = 'epub', file_path = ?2, file_name = ?3, file_size = ?4, file_hash = ?5, meta_updated_at = ?6 WHERE id = ?1",
            params![
                book_id,
                out_str,
                format!("{}.epub", safe_title.trim()),
                bytes.len() as i64,
                hash,
                now
            ],
        )?;
        db_g.mark_sync_dirty();
    }
    Ok(json!({
        "bookId": book_id,
        "epubPath": out_str,
        "fileSize": bytes.len(),
        "chapterCount": chapters_out.len(),
    }))
}

pub fn rpc_purify_list(state: &SipState, payload: &Value) -> Result<Value> {
    let scope = payload.get("scope").and_then(Value::as_str);
    let rules = db::list_purify_rules(&state.book_db.lock(), scope)?;
    Ok(json!({ "rules": rules }))
}

pub fn rpc_purify_add(state: &SipState, payload: &Value) -> Result<Value> {
    let scope = payload.get("scope").and_then(Value::as_str).unwrap_or("global");
    let pattern = payload.get("pattern").and_then(Value::as_str).unwrap_or("").trim();
    if pattern.is_empty() {
        return Err(anyhow!("净化关键词不能为空"));
    }
    let name = payload.get("name").and_then(Value::as_str).unwrap_or(pattern);
    let replacement = payload.get("replacement").and_then(Value::as_str).unwrap_or("");
    let is_regex = payload.get("isRegex").and_then(Value::as_bool).unwrap_or(false);
    let rule = db::add_purify_rule(&state.book_db.lock(), scope, name, pattern, replacement, is_regex)?;

    // Invalidate cached chapters in affected book so immediate reload reflects rule
    if let Some(bid) = payload.get("bookId").and_then(Value::as_str) {
        if let Some(ch_idx) = payload.get("chapterIdx").and_then(Value::as_i64) {
            let _ = state.book_db.lock().conn().execute(
                "UPDATE legado_chapters SET body_html = '', body_text = '' WHERE book_id = ?1 AND chapter_idx = ?2",
                params![bid, ch_idx],
            );
        }
    }
    Ok(json!({ "rule": rule }))
}

pub fn rpc_purify_delete(state: &SipState, payload: &Value) -> Result<Value> {
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 id"))?;
    db::delete_purify_rule(&state.book_db.lock(), id)?;
    Ok(json!({ "deleted": id }))
}

/// Strictly searches only SQLite-cached chapters (never triggers network crawl storm!).
pub fn rpc_search_cached(state: &SipState, payload: &Value) -> Result<Value> {
    let book_id = payload
        .get("bookId")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 bookId"))?;
    let q = payload.get("query").and_then(Value::as_str).unwrap_or("").trim();
    if q.is_empty() {
        return Ok(json!({ "hits": [], "cachedChapters": 0, "totalChapters": 0 }));
    }
    let db_g = state.book_db.lock();
    let meta = db::get_serial_meta(&db_g, book_id);
    let q_low = q.to_lowercase();
    let mut stmt = db_g.conn().prepare(
        "SELECT chapter_idx, title, body_text FROM legado_chapters WHERE book_id = ?1 AND body_text != '' ORDER BY chapter_idx ASC",
    )?;
    let mut hits = Vec::new();
    let rows = stmt.query_map(params![book_id], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
    })?;
    for (idx, title, body) in rows.filter_map(Result::ok) {
        let lower = body.to_lowercase();
        if let Some(pos) = lower.find(&q_low) {
            let start = pos.saturating_sub(24);
            let s_idx = body
                .char_indices()
                .find(|(i, _)| *i >= start)
                .map(|(i, _)| i)
                .unwrap_or(0);
            let end = (pos + q.len() + 48).min(body.len());
            let e_idx = body
                .char_indices()
                .rev()
                .find(|(i, _)| *i <= end)
                .map(|(i, c)| i + c.len_utf8())
                .unwrap_or(body.len());
            let excerpt = body[s_idx..e_idx].replace('\n', " ");
            hits.push(json!({
                "cfi": format!("epubcfi(/6/{}!/4/2)", 2 * (idx + 1)),
                "page": idx + 1,
                "chapter": title,
                "excerpt": excerpt,
            }));
            if hits.len() >= 40 {
                break;
            }
        }
    }
    Ok(json!({
        "hits": hits,
        "cachedChapters": meta.as_ref().map(|m| m.cached_chapters).unwrap_or(0),
        "totalChapters": meta.as_ref().map(|m| m.total_chapters).unwrap_or(0),
    }))
}

/// Spoiler-safe AI companion context builder: strictly truncates `chapter_idx <= max_chapter_idx`.
pub fn rpc_recap_context(state: &SipState, payload: &Value) -> Result<Value> {
    let book_id = payload
        .get("bookId")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 bookId"))?;
    let max_idx = payload.get("chapterIdx").and_then(Value::as_i64).unwrap_or(0).max(0);
    let mode = payload.get("mode").and_then(Value::as_str).unwrap_or("recap");
    let db_g = state.book_db.lock();
    let book = db_g.get_book(book_id)?.ok_or_else(|| anyhow!("书籍不存在"))?;
    let mut stmt = db_g.conn().prepare(
        "SELECT chapter_idx, title, body_text FROM legado_chapters
         WHERE book_id = ?1 AND chapter_idx <= ?2 AND body_text != ''
         ORDER BY chapter_idx DESC LIMIT 6",
    )?;
    let mut chapters: Vec<(i64, String, String)> = stmt
        .query_map(params![book_id, max_idx], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .filter_map(Result::ok)
        .collect();
    chapters.reverse();

    let mut context_text = String::new();
    let mut budget = 14_000usize;
    for (_, title, body) in &chapters {
        if budget == 0 {
            break;
        }
        let slice_len = body.len().min(budget);
        let safe_end = body
            .char_indices()
            .take_while(|(i, _)| *i <= slice_len)
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0);
        context_text.push_str(&format!("\n### {title}\n{}\n", &body[..safe_end]));
        budget = budget.saturating_sub(safe_end);
    }

    let prompt = if mode == "characters" {
        format!(
            "请严格基于《{}》截至第 {} 章的以下正文（严禁剧透任何后文剧情！），整理出场核心人物与势力谱：姓名、当前身份/阵营、关系与最近动向。",
            book.title,
            max_idx + 1
        )
    } else {
        format!(
            "请严格基于《{}》截至第 {} 章的以下正文（严禁剧透任何后文剧情！），用简明条理生成「前情提要」：最近主线进展、关键线索与未解伏笔。",
            book.title,
            max_idx + 1
        )
    };
    Ok(json!({
        "horizonChapter": max_idx + 1,
        "includedChapters": chapters.len(),
        "prompt": prompt,
        "contextText": context_text,
    }))
}
