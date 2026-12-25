//! [INPUT]: 规则引擎提取目录。transport 获取封面。db 保存章节。
//! [OUTPUT]: 向书架新增在线书。向换源和追更提供目录。
//! [POS]: 按书名和作者选择候选。仅在目录可用后写入书架。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

// ── Book Info, TOC & Chapter Fetch ──────────────────────────────────────────

pub(super) async fn fetch_book_toc(
    state: &SipState,
    src: &LegadoBookSource,
    book_url: &str,
    intent: ExecutionIntent,
) -> Result<(String, String, String, String, Vec<(String, String)>)> {
    let opt = schema::UrlOption {
        method: "GET".to_string(),
        ..Default::default()
    };
    let (info_html, final_info_url, ms) = fetch_legado_url(
        state,
        &src.origin(),
        src.concurrent_rate.as_deref().unwrap_or(""),
        src.header.as_deref(),
        book_url,
        &opt,
        intent,
    )
    .await
    .map_err(|e| anyhow!("{e}"))?;
    let _ = db::update_source_health(&state.book_db.lock(), &src.book_source_url, true, Some(ms), false, "");

    let js_env = js_env_for(state, src, intent);
    let src_c = src.clone();
    let info_html_c = info_html.clone();
    let final_info_c = final_info_url.clone();
    let (title, author, intro, cover, toc_url) = tokio::task::spawn_blocking(move || {
        let p = EvalPayload::from_source(&info_html_c);
        let mut ctx = EvalContext {
            base_url: final_info_c.clone(),
            book_origin: src_c.origin(),
            book_url: final_info_c.clone(),
            ..Default::default()
        };
        let info = src_c.rule_book_info.clone().unwrap_or_default();
        let info_payload = match info.init.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(init_r) => rule_engine::eval_rule_payload(&p, init_r, &mut ctx, Some(&js_env)),
            None => p.clone(),
        };
        let t = info
            .name
            .as_deref()
            .map(|r| eval_rule_string(&info_payload, r, &mut ctx, Some(&js_env), false))
            .unwrap_or_default();
        let a = info
            .author
            .as_deref()
            .map(|r| eval_rule_string(&info_payload, r, &mut ctx, Some(&js_env), false))
            .unwrap_or_default();
        let d = info
            .intro
            .as_deref()
            .map(|r| eval_rule_string(&info_payload, r, &mut ctx, Some(&js_env), false))
            .unwrap_or_default();
        let cv = info
            .cover_url
            .as_deref()
            .map(|r| eval_rule_string(&info_payload, r, &mut ctx, Some(&js_env), true))
            .unwrap_or_default();
        let tu = info
            .toc_url
            .as_deref()
            .map(|r| eval_rule_string(&info_payload, r, &mut ctx, Some(&js_env), true))
            .unwrap_or_default();
        (
            t.trim().to_string(),
            a.trim().to_string(),
            d.trim().to_string(),
            cv.trim().to_string(),
            tu.trim().to_string(),
        )
    })
    .await?;

    let initial_toc_url = if toc_url.is_empty() {
        final_info_url.clone()
    } else {
        toc_url
    };

    let Some(toc_rule) = src.rule_toc.clone() else {
        return Err(anyhow!("书源未配置目录规则 ruleToc"));
    };

    let mut chapters: Vec<(String, String)> = Vec::new();
    let mut visited = HashSet::new();
    let mut next_url = Some(initial_toc_url.clone());

    for _ in 0..MAX_TOC_PAGES {
        let Some(cur_u) = next_url.take() else { break };
        if cur_u.is_empty() || !visited.insert(cur_u.clone()) {
            break;
        }
        let (clean_toc_u, toc_opt) = parse_url_option(&cur_u);
        let (toc_html, toc_final) = if clean_toc_u == final_info_url {
            (info_html.clone(), final_info_url.clone())
        } else {
            let (h, f, _) = fetch_legado_url(
                state,
                &src.origin(),
                src.concurrent_rate.as_deref().unwrap_or(""),
                src.header.as_deref(),
                &clean_toc_u,
                &toc_opt,
                intent,
            )
            .await
            .map_err(|e| anyhow!("{e}"))?;
            (h, f)
        };
        let src_c = src.clone();
        let rule_c = toc_rule.clone();
        let js_env2 = js_env_for(state, src, intent);
        let (page_chaps, next_opt) = tokio::task::spawn_blocking(move || {
            let p = EvalPayload::from_source(&toc_html);
            let mut ctx = EvalContext {
                base_url: toc_final.clone(),
                book_origin: src_c.origin(),
                book_url: toc_final,
                ..Default::default()
            };
            let list_r = rule_c.chapter_list.as_deref().unwrap_or("");
            let name_r = rule_c.chapter_name.as_deref().unwrap_or("text");
            let url_r = rule_c.chapter_url.as_deref().unwrap_or("href");
            let items = eval_rule_list(&p, list_r, &mut ctx, Some(&js_env2));
            let mut chs = Vec::new();
            for it in items {
                let cname = eval_rule_string(&it, name_r, &mut ctx, Some(&js_env2), false)
                    .trim()
                    .to_string();
                let curl = eval_rule_string(&it, url_r, &mut ctx, Some(&js_env2), true)
                    .trim()
                    .to_string();
                if !cname.is_empty() && !curl.is_empty() {
                    chs.push((cname, curl));
                }
            }
            let nxt = rule_c
                .next_toc_url
                .as_deref()
                .map(|r| eval_rule_string(&p, r, &mut ctx, Some(&js_env2), true))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            (chs, nxt)
        })
        .await?;
        chapters.extend(page_chaps);
        next_url = next_opt;
    }

    // Fallback: if following toc_url produced no chapters, check chapters embedded in the book info page itself
    if chapters.is_empty() && initial_toc_url != final_info_url {
        let src_c = src.clone();
        let rule_c = toc_rule.clone();
        let js_env_fb = js_env_for(state, src, intent);
        let info_html_fb = info_html.clone();
        let final_info_fb = final_info_url.clone();
        if let Ok(fb_chaps) = tokio::task::spawn_blocking(move || {
            let p = EvalPayload::from_source(&info_html_fb);
            let mut ctx = EvalContext {
                base_url: final_info_fb.clone(),
                book_origin: src_c.origin(),
                book_url: final_info_fb,
                ..Default::default()
            };
            let list_r = rule_c.chapter_list.as_deref().unwrap_or("");
            let name_r = rule_c.chapter_name.as_deref().unwrap_or("text");
            let url_r = rule_c.chapter_url.as_deref().unwrap_or("href");
            let mut chs = Vec::new();
            for it in eval_rule_list(&p, list_r, &mut ctx, Some(&js_env_fb)) {
                let cname = eval_rule_string(&it, name_r, &mut ctx, Some(&js_env_fb), false)
                    .trim()
                    .to_string();
                let curl = eval_rule_string(&it, url_r, &mut ctx, Some(&js_env_fb), true)
                    .trim()
                    .to_string();
                if !cname.is_empty() && !curl.is_empty() {
                    chs.push((cname, curl));
                }
            }
            chs
        })
        .await
        {
            chapters = fb_chaps;
        }
    }

    Ok((
        title,
        author,
        intro,
        if !cover.is_empty() { cover } else { String::new() },
        chapters,
    ))
}

async fn download_and_save_book_cover(
    covers_dir: &std::path::Path,
    book_id: &str,
    cover_url: &str,
    source_origin: &str,
) -> Option<String> {
    let trimmed = cover_url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return None;
    }
    let target = net::validate_safe_url(trimmed).ok()?;
    let http = transport::client_for(&target).await.ok()?;
    let resp = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        http.get(target)
            .header("Referer", format!("{}/", source_origin.trim_end_matches('/')))
            .header("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
            .send(),
    )
    .await
    .ok()?
    .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_ascii_lowercase();
    let ext = if mime.contains("png") {
        "png"
    } else if mime.contains("webp") {
        "webp"
    } else {
        "jpg"
    };
    let bytes = transport::read_limited(resp, 5 * 1024 * 1024).await.ok()?;
    crate::book_extract::save_extracted_cover(covers_dir, book_id, &bytes, ext)
}

pub(super) fn select_failover_candidates(
    groups: &[Value],
    failed_source_url: &str,
    target_title: &str,
    target_author: &str,
) -> Vec<(String, String, String)> {
    let failed_norm = failed_source_url.trim().trim_end_matches('/');
    let exact_key = norm_book_key(target_title, target_author);
    let title_key = norm_book_key(target_title, "");
    let has_author = !target_author.trim().is_empty();
    let mut ranked: Vec<(u8, String, String, String)> = Vec::new();
    let mut seen_sources = HashSet::new();

    for g in groups {
        let g_title = g.get("title").and_then(Value::as_str).unwrap_or("");
        let g_author = g.get("author").and_then(Value::as_str).unwrap_or("");
        let prio = if has_author && norm_book_key(g_title, g_author) == exact_key {
            0u8
        } else if norm_book_key(g_title, "") == title_key && !target_title.trim().is_empty() {
            1u8
        } else {
            continue;
        };
        let Some(sources) = g.get("sources").and_then(Value::as_array) else {
            continue;
        };
        for s in sources {
            let s_url = s
                .get("sourceUrl")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .trim_end_matches('/');
            let b_url = s.get("bookUrl").and_then(Value::as_str).unwrap_or("").trim();
            let s_name = s.get("sourceName").and_then(Value::as_str).unwrap_or("").trim();
            if s_url.is_empty() || b_url.is_empty() || s_url == failed_norm {
                continue;
            }
            if seen_sources.insert(s_url.to_string()) {
                ranked.push((prio, s_url.to_string(), b_url.to_string(), s_name.to_string()));
            }
        }
    }

    ranked.sort_by_key(|(prio, _, _, _)| *prio);
    ranked
        .into_iter()
        .take(3)
        .map(|(_, s_url, b_url, s_name)| (s_url, b_url, s_name))
        .collect()
}

pub(super) fn format_add_book_failure(primary_err: &str, tried_failover: bool) -> String {
    if primary_err.contains("404") {
        if tried_failover {
            "该榜单书源的此书页面已失效（404），已自动检索其他可用书源但暂未收录此书".to_string()
        } else {
            "该书源的此书页面已失效（404），请尝试其他书源".to_string()
        }
    } else if tried_failover {
        format!("当前书源暂时无法打开此书（{primary_err}），其他可用书源也暂未找到可替代版本")
    } else {
        format!("当前书源暂时无法打开此书：{primary_err}")
    }
}

pub async fn rpc_add_book(state: &SipState, payload: &Value) -> Result<Value> {
    let source_url = payload
        .get("sourceUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 sourceUrl"))?;
    let book_url = payload
        .get("bookUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 bookUrl"))?;
    let fallback_title = payload
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let fallback_author = payload
        .get("author")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let fallback_intro = payload
        .get("intro")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let fallback_cover = payload
        .get("coverUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    let row = db::get_source(&state.book_db.lock(), source_url)?.ok_or_else(|| anyhow!("书源不存在"))?;
    let src = row.parsed().ok_or_else(|| anyhow!("书源规则无效"))?;

    let mut active_src = src.clone();
    let mut active_book_url = book_url.to_string();
    let mut auto_switched_from: Option<String> = None;

    let mut resolved =
        match fetch_book_toc(state, &active_src, &active_book_url, ExecutionIntent::InteractiveUser).await {
            Ok(res) if !res.4.is_empty() => Ok(res),
            Ok(_) => Err("未解析到目录章节".to_string()),
            Err(e) => Err(e.to_string()),
        };

    if resolved.is_err() && !fallback_title.is_empty() {
        if let Ok(search_res) = rpc_search(state, &json!({ "query": fallback_title, "limit": 8 })).await {
            if let Some(groups) = search_res.get("groups").and_then(Value::as_array) {
                let candidates =
                    select_failover_candidates(groups, &src.book_source_url, &fallback_title, &fallback_author);
                for (alt_src_url, alt_book_url, _alt_name) in candidates {
                    let alt_row = db::get_source(&state.book_db.lock(), &alt_src_url).ok().flatten();
                    let Some(alt_src) = alt_row.and_then(|r| r.parsed()) else {
                        continue;
                    };
                    if let Ok(res) =
                        fetch_book_toc(state, &alt_src, &alt_book_url, ExecutionIntent::InteractiveUser).await
                    {
                        if !res.4.is_empty() {
                            active_src = alt_src;
                            active_book_url = alt_book_url;
                            auto_switched_from = Some(src.book_source_name.clone());
                            resolved = Ok(res);
                            break;
                        }
                    }
                }
            }
        }
    }

    let (t, a, d, cover, chapters) = match resolved {
        Ok(res) => res,
        Err(primary_err) => {
            return Err(anyhow!(format_add_book_failure(
                &primary_err,
                !fallback_title.is_empty()
            )));
        }
    };

    let final_title = if !t.is_empty() { t } else { fallback_title };
    let final_author = if !a.is_empty() { a } else { fallback_author };
    let final_intro = if !d.is_empty() { d } else { fallback_intro };
    let final_cover_url = if !cover.is_empty() { cover } else { fallback_cover };
    let book_id = format!(
        "net:{}",
        &sha256_bytes(format!("{final_title}::{final_author}").as_bytes())[..16]
    );
    let now = chrono::Utc::now().timestamp_millis();
    let latest_title = chapters.last().map(|(ct, _)| ct.clone()).unwrap_or_default();
    let covers_dir = state.book_db.lock().covers_dir();
    let saved_cover_path =
        download_and_save_book_cover(&covers_dir, &book_id, &final_cover_url, &active_src.origin()).await;

    let item = BookItem {
        id: book_id.clone(),
        file_path: String::new(),
        file_name: format!("{final_title}.legado"),
        format: "legado".to_string(),
        file_size: 0,
        file_hash: String::new(),
        title: final_title,
        author: final_author,
        language: "zh-CN".to_string(),
        cover_path: saved_cover_path,
        status: "unread".to_string(),
        progress_fraction: 0.0,
        last_cfi: String::new(),
        last_page: 1,
        total_pages: chapters.len() as i64,
        current_chapter: chapters.first().map(|(ct, _)| ct.clone()).unwrap_or_default(),
        reading_seconds: 0,
        is_starter: false,
        starter_id: None,
        linked_only: false,
        source_tag: "book_source".to_string(),
        added_at: now,
        last_read_at: now,
        highlight_count: 0,
        description: final_intro,
        tags: "网络书源".to_string(),
        publisher: active_src.book_source_name.clone(),
        isbn: String::new(),
        rating: 0.0,
        audio_path: String::new(),
        sync_status: String::new(),
        remote_path: String::new(),
        meta_updated_at: now,
        serial_meta: None,
    };

    {
        let db_g = state.book_db.lock();
        db_g.conn().execute_batch("BEGIN IMMEDIATE")?;
        let write_res: Result<()> = (|| {
            db_g.upsert_book(&item)?;
            db_g.conn().execute(
                "INSERT INTO legado_books
                 (book_id, active_source_url, source_name, book_url, toc_url,
                  latest_chapter_title, total_chapters, cached_chapters, unread_new_chapters,
                  current_chapter_idx, purify_enabled, variable_json, alt_sources_json, last_checked_at)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,0,0,0,1,'{}','[]',?8)
                 ON CONFLICT(book_id) DO UPDATE SET
                   active_source_url=excluded.active_source_url,
                   source_name=excluded.source_name,
                   book_url=excluded.book_url,
                   latest_chapter_title=excluded.latest_chapter_title,
                   total_chapters=excluded.total_chapters,
                   last_checked_at=excluded.last_checked_at",
                params![
                    book_id,
                    active_src.book_source_url,
                    active_src.book_source_name,
                    active_book_url,
                    active_book_url,
                    latest_title,
                    chapters.len() as i64,
                    now
                ],
            )?;
            db_g.conn()
                .execute("DELETE FROM legado_chapters WHERE book_id = ?1", params![book_id])?;
            let mut stmt = db_g.conn().prepare(
                "INSERT INTO legado_chapters (book_id, chapter_idx, title, norm_num, norm_title, chapter_url, body_html, body_text, word_count, cached_at)
                 VALUES (?1,?2,?3,?4,?5,?6,'','',0,0)",
            )?;
            for (idx, (cname, curl)) in chapters.iter().enumerate() {
                let (nnum, ntitle) = solidify::normalize_chapter_title(cname);
                stmt.execute(params![book_id, idx as i64, cname, nnum, ntitle, curl])?;
            }
            Ok(())
        })();
        match write_res {
            Ok(()) => {
                db_g.conn().execute_batch("COMMIT")?;
            }
            Err(e) => {
                let _ = db_g.conn().execute_batch("ROLLBACK");
                return Err(e);
            }
        }
    }

    // Pre-warm Chapter 0 in background so opening the reader shows content immediately
    if let Ok(st_bg) = SipState::global() {
        let bid_bg = book_id.clone();
        state.rt.spawn(async move {
            let _ = fetch_and_render_chapter(&st_bg, &bid_bg, 0, false, ExecutionIntent::BackgroundPrefetch).await;
        });
    }

    let mut out = json!({
        "bookId": book_id,
        "title": item.title,
        "chapterCount": chapters.len(),
        "sourceName": active_src.book_source_name,
    });
    if let Some(prev) = auto_switched_from {
        out["autoSwitchedFrom"] = Value::String(prev);
    }
    Ok(out)
}
