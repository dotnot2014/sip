/**
 * [INPUT]: subtitle_import 解析并导入字幕文件。book_source 提供书源和在线书接口。deriveImage 标识本轮看图创作请求。book_fonts 提供文件入库和移除。font_catalog 校验开源字体编号。本机工具检测区分前台请求与后台发现。desktop_files 校验并回收本地文章。回收失败时保留列表记录。换篇接收 issueDate。episode_query 解析节目分页请求。system_fonts 提供本机字体列表查询。study 提供字幕与校准操作。transcript_history 提供版本交换。reading_cache 提供书籍缓存。transcription 提供单集识别控制。depends on state::SipState, rss_db, rss_api, discovery, hackerbooks, hn, hn_discussion, media, walk_translation, quote_poster, weread_policy, weread_sync, serde_json
 * [OUTPUT]: /diagnostics/window-placement 覆盖写入主窗口位置诊断日志。/media/transcription/import 用导入的字幕替换单集字幕。按问题查找其他会话。切换学习助理会话。分发书库插件、传书、术语、批注与读书笔记导出。Pinterest 搜索和关注列表由本机读取。/books/sources/ 分发书源与章节操作。Pinterest 只返回本机会话与窗口状态。/rss/article-fulltext 同时返回正文、视频与封面。按已确认的原句查另一篇文章。按编号定位划线原文。按编号练习本地划线，未指定时抽题。后台只取主动阅读与练习请求。新增 `/rss/folders/set-parent` 并在 `/bootstrap`、分组 CRUD 与 `/rss/opml/import` 返回 `folderParents`。/recommend/event 由推荐模块保存并刷新画像。/ai/refine-note 接收所选对话。社交登录区分主动读取并携带本次会话。/wechat/circuit-status 返回本机冷却秒数。/export/pdf 接受 pdfFonts。/recommend/daily-briefing 可按 deferTranslation 先返回本机中文。 /fonts/catalog/preview 预览。/fonts/catalog/add 导入。/mcp/self-test 检查实际连接。/discovery/query 按匹配偏移返回一页和总数。/system/windows-release 读取正式发布信息。/tts/system-voices 接受旧的 macos-voices 路由。/media/episode/download-options 返回画质和字幕能力。caption-preview 绘制字样。/saved/counts 分列有效文章和单集数。/rss/bookmark 校验原文并保存预览。最新列表支持 afterId。/media/episodes 支持全库标题与状态筛选。/agents/pool/shutdown 只清理本机 Agent。/rss/articles/batch-read 只接收文章 ID。精选同步返回入库后的未读数。`/rss/article` 在 markRead 为 false 时只预取正文。移除短摘要个人 RSS 的同步整源重拉阻塞以实现本地亚毫秒直出；`/rss/articles` 与节目列表均支持 `offset`+`hasMore` 分页；`/rss/personal/refresh` 与 `/social/refresh` 直接返回最新 `personalFeeds` 省去前端全量 `/bootstrap`。提供精选源单体与批量更新（`/rss/qiaomu/update`、`/rss/qiaomu/batch`）、个人源批量更新/恢复/批量标已读（`/rss/personal/batch`、`/rss/personal/restore`、`/rss/sources/batch-read`）、节目自定义改名（`/media/show/update`）、本地文件夹分组（`/obsidian/source/group`）、分组拖拽排序（`/rss/folders/reorder`）与订阅桶手动排序（`/rss/subscriptions/order`）及 Hacker News 双轨接口（`/hn/stories`、`/hn/discussion`、`/hn/discussion/generate`、`/hn/comments/translate`）。 未指定转写模型时交给 media 解析。分组移动只接收名称与方向。exports dispatch(route, body) handling all JSON-RPC calls from the TSX UI
 * [POS]: Single unified IPC router bridging TSX UI requests to Rust RSS/SubCast/AI modules
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::{
    ambient_brain, book_ai, book_db, book_discovery, book_kindle_smtp, book_meta, book_plugins,
    book_read_along, book_tools, book_webdav, briefing_audio_export, briefing_video, cards,
    daily_briefing, discovery, hn, hn_discussion, kindle_sync, knowledge, mcp_server, media,
    obsidian_source, recommender, rss_api, rss_db::RssDb, social, state::SipState, stats,
    stream_ranker, system_fonts, web_archive, weread_sync, weread_upload, x_bookmarks,
    x_sync_sources,
};
use anyhow::{anyhow, Result};
use serde_json::{json, Value};

fn apply_media_show_names(db: &RssDb, shows: &mut [subcast_core::model::Show]) {
    let names = db.get_media_show_names();
    for show in shows {
        if let Some(custom) = names.get(&show.id).filter(|v| !v.trim().is_empty()) {
            show.title = custom.clone();
        }
    }
}

pub fn dispatch(route: &str, body: &str) -> Result<String> {
    let state = SipState::global()?;
    let payload: Value = if body.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(body).map_err(|e| anyhow!("请求 JSON 解析失败：{e}"))?
    };

    let result: Value = match route {
        // ── Bootstrap & Tasks ────────────────────────────────────────────────
        "/bootstrap" => {
            let _ = x_bookmarks::ensure_x_tables(&state);
            let db = state.rss_read();
            let sources = db.list_qiaomu_sources()?;
            let personal_feeds = db.list_personal_feeds()?;
            let folders = db.list_feed_folders();
            let folder_parents = db.get_feed_folder_parents();
            let show_groups = db.get_media_show_groups();
            let obsidian_sources = db.list_obsidian_sources().unwrap_or_default();
            let subscription_order = db.get_subscription_order();
            let all_labels = db.list_all_labels();
            let book_hl_counts = db.count_highlights_by_kind("book").unwrap_or_default();
            let x_bookmark_count: i64 = db
                .conn()
                .query_row("SELECT COUNT(*) FROM x_bookmarks_meta", [], |r| r.get(0))
                .unwrap_or(0);
            drop(db);
            let mut shows = subcast_core::db::list_shows(&state.subcast.db.lock())?;
            {
                let db = state.rss_read();
                apply_media_show_names(&db, &mut shows);
            }
            let settings = media::get_unified_settings(&state)?;
            let mut books = state.book_db.lock().list_books()?;
            crate::book_source::db::attach_serial_meta(&state.book_db.lock(), &mut books);
            for b in &mut books {
                b.highlight_count = book_hl_counts.get(&b.id).copied().unwrap_or(0);
            }
            let book_appearance = state.book_db.lock().get_appearance();
            let book_prompts = state.book_db.lock().get_quick_prompts();
            let (link_count, local_count) = subcast_core::db::count_single_collections(&state.subcast.db.lock()).unwrap_or((0, 0));
            json!({
                "qiaomuSources": sources,
                "personalFeeds": personal_feeds,
                "folders": folders,
                "folderParents": folder_parents,
                "showGroups": show_groups,
                "shows": shows,
                "mediaCollections": { "linkCount": link_count, "localCount": local_count },
                "settings": settings,
                "books": books,
                "bookAppearance": book_appearance,
                "bookPrompts": book_prompts,
                "bookServer": {
                    "baseUrl": state.book_server.base_url(),
                    "engineUrl": state.book_server.engine_url(),
                    "token": state.book_server.token,
                    "legadoSupported": true,
                },
                "obsidianSources": obsidian_sources,
                "subscriptionOrder": subscription_order,
                "allLabels": all_labels,
                "vaultRevision": obsidian_source::current_vault_revision(),
                "xBookmarkCount": x_bookmark_count,
            })
        }
        "/media/study" => state.rt.block_on(crate::study::action(&state,&payload))?,
        "/media/shadow/status" => crate::shadow_rpc::status(&state, &payload),
        "/media/shadow/start" => crate::shadow_rpc::start()?,
        "/media/shadow/level" => crate::shadow_rpc::level(),
        "/media/shadow/clear" => crate::shadow_rpc::clear(),
        "/media/shadow/hear" => state.rt.block_on(crate::shadow_rpc::hear(&state, &payload))?,
        "/media/shadow/stop" => crate::shadow_rpc::stop(),
        "/media/shadow/open-mic-settings" => crate::shadow_rpc::open_mic_settings(),
        "/export/pdf" => state.rt.block_on(crate::pdf_export::export_pdf_to_downloads(&state, &payload))?,
        "/export/annotated-pdf" => crate::pdf_export::save_annotated_pdf_to_downloads(&payload)?,
        "/export/articles-epub" => crate::epub_digest::export_articles_epub(&state, &payload)?,
        "/kindle/send-articles-epub" => {
            crate::epub_digest::send_articles_epub_to_kindle(&state, &payload)?
        }
        "/library/import/preview" => crate::library_transfer::preview_import_payload(&payload)?,
        "/library/import/run" => crate::library_transfer::import_library_payload(&state, &payload)?,
        "/library/export/zip" => {
            crate::library_transfer::export_full_library_zip(&state, &payload)?
        }
        "/system/windows-release" => state.rt.block_on(crate::desktop_release::latest_windows())?,
        "/system/reveal-path" => {
            let raw = payload
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow!("缺少路径 path"))?;
            crate::desktop_files::reveal(&crate::desktop_files::local_path(raw)?)?;
            json!({ "ok": true, "path": raw })
        }
        "/pdf/layout-model/status" => crate::pdf_layout_model::model_status()?,
        "/pdf/layout-model/ensure" => state.rt.block_on(crate::pdf_layout_model::ensure_model())?,
        "/tasks" => json!({ "tasks": crate::transcription::tasks(&state) }),
        "/activity/history" => {
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(100) as usize;
            crate::activity_history::list_history(&state, limit)?
        }
        "/activity/upsert" => crate::activity_history::upsert_from_payload(&state, &payload)?,
        "/activity/dismiss" => crate::activity_history::dismiss_record(&state, &payload)?,
        "/activity/clear-completed" => crate::activity_history::clear_completed(&state, &payload)?,
        "/activity/export-artifact" => {
            crate::activity_history::export_artifact_to_downloads(&payload)?
        }
        "/activity/rescan" => {
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(100) as usize;
            crate::activity_history::rescan_disk_artifacts(&state, limit)?
        }
        "/activity/open-outputs" => {
            let kind = payload.get("kind").and_then(Value::as_str);
            crate::activity_history::open_outputs_dir(&state, kind)?
        }
        "/chat/append" => append_chat_turns(&state, &payload)?,
        "/chat/truncate" => truncate_chat_turns(&state, &payload)?,
        "/media/transcription/restore" => {
            let raw_id = payload["id"].as_str().ok_or_else(|| anyhow!("请先打开节目"))?;
            let id = media::resolve_episode_id(&state, raw_id)?;
            let token = payload["token"].as_str().ok_or_else(|| anyhow!("没有上一版字幕"))?;
            let _guard = crate::transcription::Job::start(&id)?;
            if state.list_tasks().iter().any(|t|t.id==format!("translate:{id}")&&!t.done) {
                return Err(anyhow!("请等字幕翻译完成后再恢复"));
            }
            crate::transcript_history::swap(&mut state.subcast.db.lock(),&id,token)?;
            media::get_episode_detail(&state,&id)?
        }
        "/media/transcription/import" => crate::subtitle_import::import(&state, &payload)?,
        "/media/transcription/control" => {
            crate::transcription::command(payload["id"].as_str().unwrap_or_default(),payload["action"].as_str().unwrap_or_default())?;
            json!({"tasks":crate::transcription::tasks(&state)})
        }
        "/ai/stream" => {
            let key = payload.get("key").and_then(Value::as_str).unwrap_or("");
            let status = state.read_stream_status(key);
            if let Some(offset) = payload.get("offset").and_then(Value::as_u64) {
                let (delta, next_offset, reset) = state.read_stream_from(key, offset as usize);
                json!({
                    "delta": delta,
                    "offset": next_offset,
                    "reset": reset,
                    "status": status,
                })
            } else {
                json!({
                    "text": state.read_stream(key),
                    "status": status,
                })
            }
        }
        "/ai/cancel" => {
            let request_id = payload.get("requestId").and_then(Value::as_str);
            let task_id = payload.get("taskId").and_then(Value::as_str);
            media::cancel_ai_job(&state, request_id, task_id)
        }
        "/ai/warm" => {
            state.rt.block_on(crate::english_study::warm_ai_backend(&state, &payload))
        }

        // ── Qiaomu RSS & Personal RSS ────────────────────────────────────────
        "/rss/qiaomu/sync" => {
            let source_id = payload.get("sourceId").and_then(Value::as_str);
            let divider = payload.get("divider").and_then(Value::as_str);
            let cursor = payload.get("cursor").and_then(Value::as_str);
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(80) as usize;
            let sync_sources = payload
                .get("syncSources")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            state.rt.block_on(async {
                if sync_sources || !state.rss_read().has_qiaomu_sources()? {
                    rss_api::sync_qiaomu_sources(&state).await?;
                }
                let page = if source_id.is_none() && divider.is_some_and(|d| !d.is_empty()) {
                    rss_api::sync_qiaomu_divider_entries(&state, divider.unwrap(), 10).await?
                } else {
                    rss_api::sync_qiaomu_entries(&state, source_id, cursor, limit).await?
                };
                let sources = state.rss_read().list_qiaomu_sources()?;
                Ok::<Value, anyhow::Error>(json!({
                    "sources": sources,
                    "sync": page,
                }))
            })?
        }
        "/saved/counts" => {
            // 各库分别取数，读取音视频时不占用文章库连接。
            let articles = state.rss_read().bookmark_count()?;
            let episodes = crate::episode_query::favorite_count(&state.subcast.db.lock())?;
            json!({ "articles": articles, "episodes": episodes })
        }
        "/rss/articles" => {
            let origin = payload.get("origin").and_then(Value::as_str);
            let source_id = payload.get("sourceId").and_then(Value::as_str);
            let divider = payload.get("divider").and_then(Value::as_str);
            let group_name = payload.get("groupName").and_then(Value::as_str);
            let only_bookmarked = payload
                .get("onlyBookmarked")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let only_unread = payload
                .get("onlyUnread")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let query = payload.get("query").and_then(Value::as_str);
            let sort = payload.get("sort").and_then(Value::as_str).unwrap_or("latest");
            let session_id = payload.get("sessionId").and_then(Value::as_str);
            let refresh_seed = payload.get("refreshSeed").and_then(Value::as_u64).unwrap_or(0);
            let limit = payload.get("limit").and_then(Value::as_i64).unwrap_or(120).clamp(1, 500);
            let offset = payload.get("offset").and_then(Value::as_i64).unwrap_or(0).max(0);
            if sort == "recommended" {
                stream_ranker::rank_article_stream(
                    &state,
                    origin,
                    source_id,
                    divider,
                    group_name,
                    only_bookmarked,
                    only_unread,
                    query,
                    limit as usize,
                    offset as usize,
                    session_id,
                    refresh_seed,
                )?
            } else {
                let mut articles = state.rss_read().list_articles_after(
                    origin,
                    source_id,
                    divider,
                    group_name,
                    only_bookmarked,
                    only_unread,
                    query,
                    limit + 1,
                    offset,
                    payload.get("afterId").and_then(Value::as_str),
                )?;
                let has_more = articles.len() > limit as usize;
                if has_more {
                    articles.truncate(limit as usize);
                }
                json!({ "articles": articles, "hasMore": has_more })
            }
        }
        "/rss/article" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 id"))?;
            let mark_read = payload.get("markRead").and_then(Value::as_bool).unwrap_or(true);
            let mut cached = state.rss_read().get_article(id)?;
            if cached.is_none() {
                if let Some(preview_art) = state.get_preview_article(id) {
                    let mut preview_art = if crate::x_client::needs_x_article_hydration(&preview_art) {
                        match state
                            .rt
                            .block_on(crate::x_client::hydrate_x_article(&state, &preview_art, false))
                        {
                            Ok(h) => {
                                state.cache_preview_article(h.clone());
                                h
                            }
                            Err(_) => preview_art,
                        }
                    } else {
                        preview_art
                    };
                    preview_art.is_bookmarked = state.rss_read().article_is_bookmarked(id)?;
                    let chat = state.rss_read().get_article_chat(id);
                    return Ok(serde_json::to_string(&json!({
                        "article": preview_art,
                        "chat": chat,
                    }))?);
                }
            }
            // 在等待网络前登记本次打开。慢响应不能覆盖用户随后点的“标为未读”。
            let opened_directly = cached.is_none();
            if mark_read {
                if let Some(article) = cached.as_mut() {
                    state.rss_db.lock().set_read(id, true)?;
                    article.is_read = true;
                }
            }
            let needs_remote = match &cached {
                Some(a) if a.origin == "qiaomu" => {
                    a.content_html.is_none() || (!a.has_rewrite && !a.has_translation)
                }
                None => {
                    !id.starts_with("local:")
                        && !id.starts_with("social:")
                        && !id.starts_with("clip:")
                        && !id.starts_with("preview:")
                        && !id.starts_with("hn:")
                }
                _ => false,
            };
            let needs_xhs_hydration = match &cached {
                Some(a) => {
                    a.origin == "social"
                        && a.content_html.is_none()
                        && crate::xiaohongshu::is_xiaohongshu_note_url(&a.link)
                        && crate::social::get_secret(&state, crate::social::KEY_XHS_COOKIE).is_some()
                }
                None => false,
            };
            let needs_weibo_hydration = cached
                .as_ref()
                .is_some_and(crate::weibo::needs_weibo_longtext_hydration);
            let needs_x_article_hydration = cached
                .as_ref()
                .is_some_and(crate::x_client::needs_x_article_hydration);
            let mut article = if needs_remote {
                match state
                    .rt
                    .block_on(rss_api::fetch_qiaomu_article_detail(&state, id))
                {
                    Ok(a) => a,
                    Err(e) => cached.ok_or(e)?,
                }
            } else if needs_xhs_hydration {
                let existing = cached.unwrap();
                match state
                    .rt
                    .block_on(crate::xiaohongshu::hydrate_xiaohongshu_article(&state, &existing))
                {
                    Ok(h) => h,
                    Err(_) => existing,
                }
            } else if needs_weibo_hydration {
                let existing = cached.unwrap();
                match state
                    .rt
                    .block_on(crate::weibo::hydrate_weibo_article(&state, &existing, false))
                {
                    Ok((h, _)) => h,
                    Err(_) => existing,
                }
            } else if needs_x_article_hydration {
                let existing = cached.unwrap();
                match state
                    .rt
                    .block_on(crate::x_client::hydrate_x_article(&state, &existing, true))
                {
                    Ok(h) => h,
                    Err(_) => existing,
                }
            } else {
                cached.ok_or_else(|| anyhow!("文章不存在：{id}"))?
            };
            if mark_read && opened_directly {
                state.rss_db.lock().set_read(id, true)?;
                article.is_read = true;
            }
            let chat = state.rss_read().get_article_chat(id);
            json!({ "article": article, "chat": chat })
        }
        "/rss/read" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            let read = payload.get("read").and_then(Value::as_bool).unwrap_or(true);
            state.rss_db.lock().set_read(id, read)?;
            let _ = obsidian_source::writeback_article_to_obsidian(&state, id);
            json!({ "ok": true })
        }
        "/rss/bookmark" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            let bookmarked = payload
                .get("bookmarked")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            state.set_article_bookmark(id, bookmarked)?;
            json!({ "ok": true })
        }
        "/article/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow!("缺少 id"))?;
            let trash_file = payload
                .get("trashFile")
                .and_then(Value::as_bool)
                .unwrap_or(false);

            let (origin, source_id, local_path, was_unread, allowed_roots) = {
                let db = state.rss_db.lock();
                let Some(art) = db.get_article(id)? else {
                    return Ok(json!({
                        "ok": true,
                        "deleted": false,
                        "trashedFile": false,
                    }).to_string());
                };
                let roots: Vec<std::path::PathBuf> = if art.origin == "obsidian" {
                    db.list_obsidian_sources()
                        .unwrap_or_default()
                        .into_iter()
                        .map(|s| {
                            let p = std::path::PathBuf::from(s.folder_path);
                            std::fs::canonicalize(&p).unwrap_or(p)
                        })
                        .collect()
                } else {
                    Vec::new()
                };
                (
                    art.origin,
                    art.source_id,
                    art.local_path,
                    !art.is_read,
                    roots,
                )
            };

            let trashed_file = trash_file && origin == "obsidian";
            if trashed_file {
                let path = local_path.as_deref().filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| anyhow!("缺少本地文章路径，未移除列表记录"))?;
                crate::desktop_files::trash_article(std::path::Path::new(path), &allowed_roots)?;
            }

            let record_tombstone = !trashed_file;
            let (snapshot, sources) = {
                let mut db = state.rss_db.lock();
                let snap = db.delete_article(id, record_tombstone)?;
                let srcs = if origin == "obsidian" {
                    Some(db.list_obsidian_sources()?)
                } else {
                    None
                };
                (snap, srcs)
            };
            let deleted = snapshot.is_some();
            json!({
                "ok": true,
                "deleted": deleted,
                "trashedFile": trashed_file,
                "origin": origin,
                "sourceId": source_id,
                "wasUnread": was_unread,
                "snapshot": snapshot,
                "sources": sources,
            })
        }
        "/article/restore" => {
            let snap_val = payload
                .get("snapshot")
                .cloned()
                .ok_or_else(|| anyhow!("缺少 snapshot"))?;
            let snap: crate::rss_db::DeletedArticleSnapshot = serde_json::from_value(snap_val)?;
            let is_obsidian = snap.origin == "obsidian";
            let (restored, article, sources) = {
                let mut db = state.rss_db.lock();
                let ok = db.restore_article(&snap)?;
                let art = db.get_article(&snap.id)?;
                let srcs = if is_obsidian {
                    Some(db.list_obsidian_sources()?)
                } else {
                    None
                };
                (ok, art, srcs)
            };
            json!({
                "ok": true,
                "restored": restored,
                "article": article,
                "sources": sources,
            })
        }
        "/article/meta" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            let labels: Option<Vec<String>> = payload.get("labels").and_then(Value::as_array).map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            });
            let doc_note = payload.get("docNote").and_then(Value::as_str);
            let triage_status = payload.get("triageStatus").and_then(Value::as_str);
            {
                let db = state.rss_db.lock();
                db.upsert_article_meta(
                    id,
                    None,
                    labels.as_deref(),
                    doc_note,
                    triage_status,
                    None,
                    None,
                )?;
                if let Some(st) = triage_status {
                    match st {
                        "archive" => {
                            let _ = db.set_read(id, true);
                        }
                        "inbox" => {
                            let _ = db.set_read(id, false);
                        }
                        _ => {}
                    }
                }
            }
            let _ = obsidian_source::writeback_article_to_obsidian(&state, id);
            state.update_preview_article_meta(id, labels.as_deref(), doc_note, triage_status);
            let article = state.resolve_article(id)?;
            let all_labels = state.rss_db.lock().list_all_labels();
            json!({ "article": article, "allLabels": all_labels })
        }

        // ── 本地文件夹订阅与导出 ──
        "/obsidian/discover" => {
            let vaults = obsidian_source::discover_obsidian_vaults();
            json!({ "vaults": vaults })
        }
        "/obsidian/pick-folder" => {
            let prompt = payload
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or("选择要挂载为阅读源的 Obsidian 文件夹");
            let path = obsidian_source::pick_local_folder(prompt)?;
            json!({ "path": path })
        }
        "/obsidian/sources" => {
            let sources = state.rss_db.lock().list_obsidian_sources()?;
            json!({
                "sources": sources,
                "revision": obsidian_source::current_vault_revision(),
            })
        }
        "/obsidian/source/update" => {
            let prefs: crate::obsidian_db::FolderPreferences = serde_json::from_value(payload.clone())?;
            let path_changed = {
                let db = state.rss_db.lock();
                db.update_folder_preferences(&prefs)?
            };
            if path_changed {
                let _ = obsidian_source::scan_obsidian_source(&state, &prefs.id);
            }
            obsidian_source::start_or_refresh_watcher(std::sync::Arc::clone(&state));
            let sources = state.rss_db.lock().list_obsidian_sources()?;
            json!({ "sources": sources })
        }
        "/obsidian/source/group" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            let group = payload.get("group").and_then(Value::as_str).unwrap_or("");
            let db = state.rss_db.lock();
            db.set_obsidian_source_group(id, group)?;
            let sources = db.list_obsidian_sources()?;
            let folders = db.list_feed_folders();
            json!({ "sources": sources, "folders": folders })
        }
        "/obsidian/source/add" => {
            let raw_path = payload
                .get("folderPath")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 folderPath"))?
                .trim()
                .trim_end_matches('/');
            let pb = std::path::PathBuf::from(raw_path);
            if !pb.is_dir() {
                return Err(anyhow!("文件夹不存在：{raw_path}"));
            }
            let canon_pb = std::fs::canonicalize(&pb).unwrap_or(pb.clone());
            let canon = obsidian_source::normalize_folder_path(&canon_pb);
            for other in state.rss_db.lock().list_obsidian_sources()? {
                let path = std::path::Path::new(&canon);
                let old = std::path::Path::new(&other.folder_path);
                if path == old || (other.recursive && path.starts_with(old))
                    || (payload.get("recursive").and_then(Value::as_bool).unwrap_or(true) && old.starts_with(path)) {
                    return Err(anyhow!("与已添加的「{}」重复，请选择其他文件夹", other.name));
                }
            }
            let default_name = pb
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("Obsidian 文件夹")
                .to_string();
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&default_name);
            let vault_root = payload
                .get("vaultRoot")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| obsidian_source::detect_vault_root(std::path::Path::new(&canon)));
            let recursive = payload
                .get("recursive")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let writeback_mode = payload
                .get("writebackMode")
                .and_then(Value::as_str)
                .unwrap_or("readonly");
            let source = state.rss_db.lock().upsert_obsidian_source(
                name,
                &canon,
                &vault_root,
                recursive,
                writeback_mode,
            )?;
            let scan = obsidian_source::scan_obsidian_source(&state, &source.id)?;
            obsidian_source::start_or_refresh_watcher(std::sync::Arc::clone(&state));
            let sources = state.rss_db.lock().list_obsidian_sources()?;
            json!({ "source": source, "scan": scan, "sources": sources })
        }
        "/obsidian/source/scan" => {
            let source_id = payload.get("sourceId").and_then(Value::as_str);
            let res = if let Some(sid) = source_id.filter(|s| !s.is_empty()) {
                obsidian_source::scan_obsidian_source(&state, sid)?
            } else {
                let total = obsidian_source::scan_all_obsidian_sources(&state)?;
                json!({ "indexed": total, "revision": obsidian_source::current_vault_revision() })
            };
            let sources = state.rss_db.lock().list_obsidian_sources()?;
            json!({ "scan": res, "sources": sources })
        }
        "/obsidian/source/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            state.rss_db.lock().delete_obsidian_source(id)?;
            obsidian_source::start_or_refresh_watcher(std::sync::Arc::clone(&state));
            let sources = state.rss_db.lock().list_obsidian_sources()?;
            json!({ "sources": sources })
        }
        "/obsidian/export" => {
            let target_dir = payload
                .get("targetDir")
                .and_then(Value::as_str)
                .unwrap_or("");
            let query_dsl = payload
                .get("queryDsl")
                .and_then(Value::as_str)
                .unwrap_or("has:highlights");
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("full");
            obsidian_source::export_to_obsidian_vault(&state, target_dir, query_dsl, mode)?
        }
        "/obsidian/revision" => json!({
            "revision": obsidian_source::current_vault_revision(),
            "pendingClip": if payload["openOnly"] == true {
                crate::web_clipper::take_pending_open()
            } else { crate::web_clipper::take_pending_clip_arrival() },
        }),
        // ── 外部链接抓取为本地图文 Markdown（Obsidian Web Clipper 体验）──
        "/clip/folder/get" => {
            let (dir, is_default) = crate::web_clipper::resolve_clip_folder(&state);
            json!({
                "folderPath": dir.to_string_lossy(),
                "isDefault": is_default,
            })
        }
        "/clip/folder/set" => {
            let folder_path = payload
                .get("folderPath")
                .and_then(Value::as_str)
                .unwrap_or("");
            crate::web_clipper::set_clip_folder(&state, folder_path)?
        }
        "/clip/url-to-folder" => {
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少链接 url"))?;
            state
                .rt
                .block_on(crate::web_clipper::clip_url_to_local_folder(&state, url))?
        }
        "/web/preview-article" => {
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少链接 url"))?;
            state
                .rt
                .block_on(crate::web_clipper::preview_web_article(&state, url))?
        }
        // ── WeRead Dual-Track Sync (Official Agent API + Pluggable Local CLI) ──
        "/weread/mode" => crate::weread_policy::set(&state, &payload)?,
        "/weread/status" => weread_sync::get_weread_status(&state)?,
        "/weread/save-key" => {
            let api_key = payload
                .get("apiKey")
                .and_then(Value::as_str)
                .unwrap_or("");
            weread_sync::save_weread_api_key(&state, api_key)?;
            weread_sync::get_weread_status(&state)?
        }
        "/weread/sync" => {
            let max_books = payload
                .get("maxBooks")
                .and_then(Value::as_u64)
                .unwrap_or(40) as usize;
            state
                .rt
                .block_on(weread_sync::sync_weread_all(&state, max_books))?
        }
        "/weread/info" | "/weread/popular" | "/weread/chapters" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 bookId"))?;
            let uid=payload["chapterUid"].as_u64().unwrap_or_default();
            state.rt.block_on(crate::reading_cache::fetch(state.clone(),route,book_id,uid))?
        }
        "/cache" => crate::reading_cache::manage(&state,payload["clear"].as_str().unwrap_or_default())?,
        "/weread/cli-export-epub" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 bookId"))?;
            weread_sync::export_weread_epub_via_local_cli(&state, book_id)?
        }
        "/weread/import-folder" => {
            let folder_path = payload
                .get("folderPath")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 folderPath"))?;
            weread_sync::import_weread_epub_folder(&state, folder_path)?
        }

        // ── Permanent Single-File Offline Web Archiving ────────────────────────
        "/article/archive" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 id"))?;
            state
                .rt
                .block_on(web_archive::archive_article_offline(&state, id))?
        }
        "/article/archive/status" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 id"))?;
            web_archive::get_archive_status(&state, id)
        }

        "/knowledge/ambient" => {
            let article_id = payload.get("articleId").and_then(Value::as_str);
            let query_text = payload.get("text").and_then(Value::as_str);
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(6) as usize;
            ambient_brain::find_ambient_connections(&state, article_id, query_text, limit)?
        }
        "/knowledge/ambient/refine" => {
            let article_id = payload
                .get("articleId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 articleId"))?;
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(4) as usize;
            let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
            state
                .rt
                .block_on(ambient_brain::refine_ambient_connections_ai(&state, article_id, limit, force))?
        }
        "/knowledge/ambient/dismiss" => {
            let article_id = payload
                .get("articleId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 articleId"))?;
            let target_key = payload
                .get("targetKey")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 targetKey"))?;
            ambient_brain::dismiss_ambient_connection(&state, article_id, target_key)?
        }
        "/knowledge/search" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(20) as usize;
            let types: Option<Vec<String>> = payload.get("sourceTypes").and_then(Value::as_array).map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            });
            ambient_brain::hybrid_search_knowledge(&state, query, types.as_deref(), limit)?
        }
        "/mcp/status" => mcp_server::get_mcp_status_payload(&state),
        "/mcp/self-test" => mcp_server::self_test(&state)?,
        "/diagnostics/window-placement" => {
            // 主窗口位置守护的事件记录：覆盖写入 logs/window-placement.log，排查显示器唤醒后的窗口问题。
            let text = payload.get("text").and_then(Value::as_str).unwrap_or("");
            let text: String = text.chars().take(200_000).collect();
            let dir = state.data_dir.join("logs");
            std::fs::create_dir_all(&dir)?;
            std::fs::write(dir.join("window-placement.log"), text)?;
            serde_json::json!({ "ok": true })
        }
        "/diagnostics/run" => serde_json::to_value(crate::diagnostics::run_diagnostics(&state))?,
        "/diagnostics/rearview" => {
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(20)
                .clamp(1, 200) as usize;
            json!({
                "stats": state.rearview.stats(),
                "recent": state.rearview.recent(limit),
            })
        }
        "/diagnostics/rearview/freeze" => {
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(100)
                .clamp(1, 2000) as usize;
            serde_json::to_value(state.rearview.freeze_snapshot(limit)?)?
        }
        "/capabilities/list" => crate::capabilities::capabilities_catalog_json(),
        "/rss/mark-all-read" => {
            let origin = payload.get("origin").and_then(Value::as_str);
            let source_id = payload.get("sourceId").and_then(Value::as_str);
            let count = state.rss_db.lock().mark_all_read(origin, source_id)?;
            json!({ "count": count })
        }
        "/rss/preview" => {
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 url"))?;
            let title = payload.get("title").and_then(Value::as_str);
            let (feed_url, resolved_title, site_url, articles) = state
                .rt
                .block_on(rss_api::preview_rss_feed(&state, url, title))?;
            json!({
                "feedUrl": feed_url,
                "title": resolved_title,
                "siteUrl": site_url,
                "articles": articles,
            })
        }
        "/rss/article-fulltext" => {
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章链接"))?;
            let article = state.rt.block_on(rss_api::fetch_article_fulltext(&state, url))?;
            if let Some(id) = payload.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                // 仅用请求时的文章地址核对归属。最终落地页允许重定向。
                let _ = state.rss_db.lock().update_article_fulltext(id, url, &article);
                state.update_preview_fulltext(id, url, &article);
            }
            json!({
                "contentHtml": article.content_html,
                "videoUrl": article.video_url,
                "image": article.lead_image,
            })
        }
        "/rss/youtube-summary" => {
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少视频链接"))?;
            let article_id = payload
                .get("articleId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
            let cache_only = payload.get("cacheOnly").and_then(Value::as_bool).unwrap_or(false);
            let summary = state.rt.block_on(hn_discussion::summarize_youtube_url(
                &state, url, article_id, force, cache_only,
            ))?;
            json!({ "summary": summary })
        }
        "/rss/personal/subscribe" => {
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 url"))?;
            let title = payload.get("title").and_then(Value::as_str);
            let group = payload.get("group").and_then(Value::as_str);
            let (feed, count) = state
                .rt
                .block_on(rss_api::subscribe_personal_feed(&state, url, title, group))?;
            let feeds = state.rss_db.lock().list_personal_feeds()?;
            json!({ "feed": feed, "count": count, "personalFeeds": feeds })
        }
        "/rss/personal/refresh" => {
            let feed_id = payload.get("feedId").and_then(Value::as_str);
            let feed_ids: Vec<String> = payload
                .get("feedIds")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            let res = state.rt.block_on(async {
                if !feed_ids.is_empty() {
                    let (ok, items, added) = rss_api::refresh_personal_feed_ids(&state, &feed_ids).await;
                    let feeds = state.rss_read().list_personal_feeds()?;
                    Ok::<Value, anyhow::Error>(json!({ "feeds": ok, "items": items, "added": added, "personalFeeds": feeds }))
                } else if let Some(fid) = feed_id.filter(|s| !s.is_empty()) {
                    let existing = state.rss_db.lock().get_personal_feed(fid)?;
                    let (count, added) = if let Some(ref f) = existing {
                        if f.feed_kind == "social" {
                            social::refresh_social_feed(&state, f).await?
                        } else {
                            rss_api::refresh_personal_feed(&state, fid).await?
                        }
                    } else {
                        rss_api::refresh_personal_feed(&state, fid).await?
                    };
                    let feeds = state.rss_read().list_personal_feeds()?;
                    Ok::<Value, anyhow::Error>(json!({ "count": count, "added": added, "personalFeeds": feeds }))
                } else {
                    let (ok, items, added) = rss_api::refresh_all_personal_feeds(&state).await?;
                    let feeds = state.rss_read().list_personal_feeds()?;
                    Ok::<Value, anyhow::Error>(json!({ "feeds": ok, "items": items, "added": added, "personalFeeds": feeds }))
                }
            });
            state.rearview.record(
                &[crate::rearview::Waypoint::RssRefresh, crate::rearview::Waypoint::Network],
                if res.is_ok() { crate::rearview::Receipt::Ok } else { crate::rearview::Receipt::Fail },
            );
            res?
        }
        "/rss/personal/update" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            let title = payload.get("title").and_then(Value::as_str).unwrap_or("");
            let group = payload.get("group").and_then(Value::as_str).unwrap_or("");
            let db = state.rss_db.lock();
            db.update_personal_feed_meta(id, title, group)?;
            let feeds = db.list_personal_feeds()?;
            let folders = db.list_feed_folders();
            json!({ "personalFeeds": feeds, "folders": folders })
        }
        "/rss/qiaomu/update" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            let name = payload.get("name").and_then(Value::as_str);
            let group = payload.get("group").and_then(Value::as_str);
            let subscribed = payload.get("subscribed").and_then(Value::as_bool);
            let db = state.rss_db.lock();
            db.update_qiaomu_source_meta(id, name, group, subscribed)?;
            let sources = db.list_qiaomu_sources()?;
            let folders = db.list_feed_folders();
            json!({ "qiaomuSources": sources, "folders": folders })
        }
        "/rss/qiaomu/batch" => {
            let ids: Vec<String> = payload
                .get("ids")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let group = payload.get("group").and_then(Value::as_str);
            let subscribed = payload.get("subscribed").and_then(Value::as_bool);
            let db = state.rss_db.lock();
            db.batch_update_qiaomu_sources(&ids, group, subscribed)?;
            let sources = db.list_qiaomu_sources()?;
            let folders = db.list_feed_folders();
            json!({ "qiaomuSources": sources, "folders": folders })
        }
        "/rss/personal/batch" => {
            let ids: Vec<String> = payload
                .get("ids")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let group = payload.get("group").and_then(Value::as_str);
            let delete = payload
                .get("delete")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let db = state.rss_db.lock();
            db.batch_update_personal_feeds(&ids, group, delete)?;
            let feeds = db.list_personal_feeds()?;
            let folders = db.list_feed_folders();
            json!({ "personalFeeds": feeds, "folders": folders })
        }
        "/rss/personal/restore" => {
            let feeds: Vec<crate::rss_db::PersonalFeed> = payload
                .get("feeds")
                .cloned()
                .map(serde_json::from_value)
                .transpose()?
                .unwrap_or_default();
            let db = state.rss_db.lock();
            let restored = db.restore_personal_feeds(&feeds)?;
            let personal_feeds = db.list_personal_feeds()?;
            let folders = db.list_feed_folders();
            json!({
                "restored": restored,
                "personalFeeds": personal_feeds,
                "folders": folders,
            })
        }
        "/rss/sources/batch-read" | "/rss/articles/batch-read" => {
            let by_article = route == "/rss/articles/batch-read";
            let ids: Vec<String> = payload
                .get(if by_article { "articleIds" } else { "sourceIds" })
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            let db = state.rss_db.lock();
            let count = if by_article {
                db.batch_mark_articles_read(&ids)?
            } else {
                db.batch_mark_sources_read(&ids)?
            };
            let personal_feeds = db.list_personal_feeds()?;
            let obsidian_sources = db.list_obsidian_sources().unwrap_or_default();
            let qiaomu_sources = db.list_qiaomu_sources().unwrap_or_default();
            json!({
                "count": count,
                "personalFeeds": personal_feeds,
                "obsidianSources": obsidian_sources,
                "qiaomuSources": qiaomu_sources,
            })
        }
        "/rss/folders/list" => {
            let db = state.rss_db.lock();
            json!({
                "folders": db.list_feed_folders(),
                "folderParents": db.get_feed_folder_parents(),
                "showGroups": db.get_media_show_groups(),
            })
        }
        "/rss/folders/move" => {
            let name = payload.get("name").and_then(Value::as_str).ok_or_else(|| anyhow!("请选择分组"))?;
            let up = payload.get("up").and_then(Value::as_bool).ok_or_else(|| anyhow!("请选择方向"))?;
            let db = state.rss_db.lock();
            let folders = db.move_feed_folder(name, up)?;
            let folder_parents = db.get_feed_folder_parents();
            json!({ "folders": folders, "folderParents": folder_parents })
        }
        "/rss/folders/reorder" => {
            let ordered: Vec<String> = payload
                .get("folders")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(String::from))
                        .collect()
                })
                .ok_or_else(|| anyhow!("缺少分组排序列表"))?;
            let db = state.rss_db.lock();
            let folders = db.reorder_feed_folders(&ordered)?;
            let folder_parents = db.get_feed_folder_parents();
            json!({ "folders": folders, "folderParents": folder_parents })
        }
        "/rss/subscriptions/order" => {
            let db = state.rss_db.lock();
            let subscription_order = if let Some(orders_val) = payload.get("orders").filter(|v| v.is_object()) {
                let orders: std::collections::BTreeMap<String, Vec<String>> =
                    serde_json::from_value(orders_val.clone())?;
                db.set_subscription_order(&orders)?
            } else {
                let bucket = payload
                    .get("bucket")
                    .and_then(Value::as_str)
                    .ok_or_else(|| anyhow!("缺少排序桶名称"))?;
                let keys: Vec<String> = payload
                    .get("keys")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(String::from))
                            .collect()
                    })
                    .ok_or_else(|| anyhow!("缺少排序键值列表"))?;
                db.patch_subscription_order_bucket(bucket, &keys)?
            };
            json!({ "subscriptionOrder": subscription_order })
        }
        "/rss/folders/create" => {
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("请输入分组名称"))?;
            let parent = payload.get("parent").and_then(Value::as_str);
            let (folders, folder_parents) = state
                .rss_db
                .lock()
                .create_feed_folder_with_parent(name, parent)?;
            json!({ "folders": folders, "folderParents": folder_parents })
        }
        "/rss/folders/set-parent" => {
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少分组名称"))?;
            let parent = payload.get("parent").and_then(Value::as_str);
            let (folders, folder_parents) = state
                .rss_db
                .lock()
                .set_feed_folder_parent(name, parent)?;
            json!({ "folders": folders, "folderParents": folder_parents })
        }
        "/rss/folders/rename" => {
            let old_name = payload
                .get("oldName")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少原分组名称"))?;
            let new_name = payload
                .get("newName")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("请输入新分组名称"))?;
            let db = state.rss_db.lock();
            let folders = db.rename_feed_folder(old_name, new_name)?;
            let folder_parents = db.get_feed_folder_parents();
            let feeds = db.list_personal_feeds()?;
            let show_groups = db.get_media_show_groups();
            let qiaomu_sources = db.list_qiaomu_sources()?;
            let obsidian_sources = db.list_obsidian_sources().unwrap_or_default();
            let subscription_order = db.get_subscription_order();
            json!({
                "folders": folders,
                "folderParents": folder_parents,
                "personalFeeds": feeds,
                "showGroups": show_groups,
                "qiaomuSources": qiaomu_sources,
                "obsidianSources": obsidian_sources,
                "subscriptionOrder": subscription_order,
            })
        }
        "/rss/folders/delete" => {
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少分组名称"))?;
            let delete_feeds = payload
                .get("deleteFeeds")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let db = state.rss_db.lock();
            let folders = db.delete_feed_folder(name, delete_feeds)?;
            let folder_parents = db.get_feed_folder_parents();
            let feeds = db.list_personal_feeds()?;
            let show_groups = db.get_media_show_groups();
            let qiaomu_sources = db.list_qiaomu_sources()?;
            let obsidian_sources = db.list_obsidian_sources().unwrap_or_default();
            let subscription_order = db.get_subscription_order();
            json!({
                "folders": folders,
                "folderParents": folder_parents,
                "personalFeeds": feeds,
                "showGroups": show_groups,
                "qiaomuSources": qiaomu_sources,
                "obsidianSources": obsidian_sources,
                "subscriptionOrder": subscription_order,
            })
        }
        "/media/show/group" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少节目 id"))?;
            let group = payload.get("group").and_then(Value::as_str).unwrap_or("");
            let db = state.rss_db.lock();
            let show_groups = db.set_media_show_group(id, group)?;
            let folders = db.list_feed_folders();
            json!({ "showGroups": show_groups, "folders": folders })
        }
        "/media/show/update" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少节目 id"))?;
            let title = payload.get("title").and_then(Value::as_str);
            let group = payload.get("group").and_then(Value::as_str);
            let db = state.rss_db.lock();
            if let Some(t) = title {
                db.set_media_show_name(id, t)?;
            }
            if let Some(g) = group {
                db.set_media_show_group(id, g)?;
            }
            let show_groups = db.get_media_show_groups();
            let folders = db.list_feed_folders();
            let mut shows = subcast_core::db::list_shows(&state.subcast.db.lock())?;
            apply_media_show_names(&db, &mut shows);
            json!({ "shows": shows, "showGroups": show_groups, "folders": folders })
        }
        "/rss/personal/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            state.rss_db.lock().delete_personal_feed(id)?;
            let feeds = state.rss_db.lock().list_personal_feeds()?;
            json!({ "personalFeeds": feeds })
        }
        "/rss/opml/import" => {
            let xml = payload
                .get("xml")
                .or_else(|| payload.get("content"))
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 OPML 或订阅列表内容"))?;
            let report = rss_api::import_opml_detailed(&state, xml)?;
            let db = state.rss_db.lock();
            let feeds = db.list_personal_feeds()?;
            let folders = db.list_feed_folders();
            let folder_parents = db.get_feed_folder_parents();
            json!({
                "added": report.added,
                "skipped": report.skipped,
                "total": report.total,
                "addedFeedIds": report.added_feed_ids,
                "personalFeeds": feeds,
                "folders": folders,
                "folderParents": folder_parents,
            })
        }
        "/rss/opml/import-path" => {
            let raw = payload
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文件路径"))?;
            let path = crate::desktop_files::local_path(raw)?;
            let meta = std::fs::metadata(&path)
                .map_err(|_| anyhow!("找不到要导入的文件"))?;
            if !meta.is_file() {
                return Err(anyhow!("请选择普通文件"));
            }
            if meta.len() > 10 * 1024 * 1024 {
                return Err(anyhow!("文件超过 10 MB 限制"));
            }
            let bytes = std::fs::read(&path)?;
            let content = String::from_utf8(bytes)
                .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
            let report = rss_api::import_opml_detailed(&state, &content)?;
            let db = state.rss_db.lock();
            let feeds = db.list_personal_feeds()?;
            let folders = db.list_feed_folders();
            let folder_parents = db.get_feed_folder_parents();
            json!({
                "added": report.added,
                "skipped": report.skipped,
                "total": report.total,
                "addedFeedIds": report.added_feed_ids,
                "personalFeeds": feeds,
                "folders": folders,
                "folderParents": folder_parents,
            })
        }
        "/rss/opml/export" => {
            let xml = rss_api::export_opml_from_db(&state)?;
            json!({ "xml": xml })
        }
        "/rss/opml/export-file" => {
            let output_dir = payload
                .get("outputDir")
                .and_then(Value::as_str)
                .unwrap_or("");
            let reveal = payload
                .get("reveal")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let (xml, feed_count) = rss_api::export_opml_with_count(&state)?;
            if feed_count == 0 {
                json!({
                    "feedCount": 0,
                    "path": "",
                    "fileName": "",
                    "bytes": 0,
                    "xml": xml,
                })
            } else {
                let dir = crate::desktop_files::export_folder(output_dir, "")?;
                let stem = format!(
                    "sip-subscriptions-{}",
                    chrono::Local::now().format("%Y-%m-%d")
                );
                let dest =
                    crate::desktop_files::save_named(xml.as_bytes(), &dir, &stem, "opml")?;
                if reveal {
                    let _ = crate::desktop_files::reveal(&dest);
                }
                let file_name = dest
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_string();
                json!({
                    "path": dest.to_string_lossy(),
                    "fileName": file_name,
                    "bytes": xml.len(),
                    "feedCount": feed_count,
                    "xml": xml,
                })
            }
        }
        "/rss/article/ask" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 id"))?;
            let question = payload
                .get("question")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("请输入问题"))?;
            let provider_id = payload.get("providerId").and_then(Value::as_str);
            let model = payload.get("model").and_then(Value::as_str);
            let stream_key = payload.get("streamKey").and_then(Value::as_str);
            let history: Vec<subcast_core::llm::Message> = payload
                .get("history")
                .and_then(|v| serde_json::from_value(v.clone()).ok())
                .unwrap_or_default();
            let article_fallback: Option<crate::rss_db::RssArticle> = payload
                .get("article")
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            state.rt.block_on(media::ask_article(
                &state,
                id,
                question,
                history,
                provider_id,
                model,
                stream_key,
                article_fallback,
                payload["deriveImage"].as_bool().unwrap_or(false),
            ))?
        }
        "/rss/article/chat-clear" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 id"))?;
            state.rss_db.lock().clear_article_chat(id)?;
            json!({ "ok": true })
        }

        // ── Discovery Catalog ────────────────────────────────────────────────
        "/discovery/query" => {
            let collection = payload
                .get("collection")
                .and_then(Value::as_str)
                .unwrap_or("featured");
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(60) as usize;
            let offset = payload.get("offset").and_then(Value::as_u64).unwrap_or(0) as usize;
            let (items, total) = discovery::query_discovery_page(collection, query, offset, limit);
            json!({ "items": items, "total": total })
        }

        // ── SubCast Video & Podcast Media Engine ─────────────────────────────
        "/media/search" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let country = payload.get("country").and_then(Value::as_str);
            state
                .rt
                .block_on(media::search_media(&state, query, country))?
        }
        "/media/preview" => {
            let input = payload
                .get("input")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少预览地址"))?;
            let cached_only = payload
                .get("cachedOnly")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            state
                .rt
                .block_on(media::preview_media(&state, input, cached_only))?
        }
        "/media/shows" => media::list_shows(&state)?,
        "/media/episodes" => crate::episode_query::list(&state, serde_json::from_value(payload.clone())?)?,
        "/media/episode/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let delete_managed_file = payload
                .get("deleteManagedFile")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            media::delete_episode(&state, id, delete_managed_file)?
        }
        "/media/episode/rename" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let title = payload
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("");
            media::rename_episode(&state, id, title)?
        }
        "/media/local/import" => {
            let mut paths: Vec<String> = payload
                .get("paths")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            if paths.is_empty() {
                if let Some(p) = payload.get("path").and_then(Value::as_str) {
                    paths.push(p.to_string());
                }
            }
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("managed");
            crate::local_media::import_local_files(state.clone(), paths, mode)?
        }
        "/media/local/relocate" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let path = payload
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少新的本地文件路径"))?;
            crate::local_media::relocate_local_file(&state, id, path)?
        }
        "/media/local/reveal" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            crate::local_media::reveal_local_file(&state, id)?
        }
        "/media/local/pick" => {
            let multiple = payload
                .get("multiple")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            crate::local_media::pick_local_media_files(multiple)?
        }
        "/media/local/stats" => crate::local_media::local_media_stats(&state)?,
        "/media/subscribe" => {
            let input = payload
                .get("input")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少订阅地址或名称"))?;
            let res = state.rt.block_on(media::subscribe_media(&state, input))?;
            if let Some(show_id) = res["show"]["id"].as_str().map(str::to_string) {
                let is_yt = res["show"]["kind"].as_str() == Some("youtube");
                if is_yt && !show_id.is_empty() {
                    let bg_state = std::sync::Arc::clone(&state);
                    state.rt.spawn(async move {
                        let _ = crate::youtube::load_more_show_history(&bg_state, &show_id, 15).await;
                    });
                }
            }
            let mut shows = subcast_core::db::list_shows(&state.subcast.db.lock())?;
            let db = state.rss_db.lock();
            apply_media_show_names(&db, &mut shows);
            let (link_count, local_count) = subcast_core::db::count_single_collections(&state.subcast.db.lock()).unwrap_or((0, 0));
            json!({ "added": res, "shows": shows, "collections": { "linkCount": link_count, "localCount": local_count } })
        }
        "/media/refresh" => {
            let show_id = payload.get("showId").and_then(Value::as_str);
            state.rt.block_on(async {
                if let Some(sid) = show_id.filter(|s| !s.is_empty()) {
                    media::refresh_show(&state, sid).await
                } else {
                    media::refresh_all_shows(&state).await
                }
            })?
        }
        "/media/show/delete" => {
            let show_id = payload
                .get("showId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 showId"))?;
            crate::show_history::cancel_show_history(show_id);
            media::delete_show(&state, show_id)?;
            let mut shows = subcast_core::db::list_shows(&state.subcast.db.lock())?;
            let db = state.rss_db.lock();
            apply_media_show_names(&db, &mut shows);
            json!({ "shows": shows })
        }
        "/media/show/load-more" => {
            let show_id = payload
                .get("showId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 showId"))?;
            let count = payload.get("count").and_then(Value::as_u64).unwrap_or(50) as usize;
            state
                .rt
                .block_on(crate::show_history::load_more_show_history(&state, show_id, count))?
        }
        "/media/show/load-all-history" => {
            let show_id = payload
                .get("showId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 showId"))?
                .to_string();
            crate::show_history::start_load_all_show_history(std::sync::Arc::clone(&state), show_id)?
        }
        "/media/show/cancel-history" => {
            let show_id = payload
                .get("showId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 showId"))?;
            json!({ "cancelled": crate::show_history::cancel_show_history(show_id) })
        }
        "/media/episode" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            media::get_episode_detail(&state, id)?
        }
        "/media/asset/copy-image" => state
            .rt
            .block_on(crate::media_save::copy_image(&state, &payload))?,
        "/media/asset/download" => {
            let kind = payload
                .get("kind")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("image");
            if matches!(kind, "video" | "audio") {
                crate::media_save::start_asset_download(&state, &payload)?
            } else {
                state
                    .rt
                    .block_on(crate::media_save::download_asset(&state, &payload))?
            }
        }
        "/media/download/caption-preview" => state.rt.block_on(crate::media_save::caption_preview(&state, &payload))?,
        "/media/download/cancel" => crate::media_save::cancel_download(&payload)?,
        "/media/episode/download-options" => crate::media_save::video_download_options(&state, &payload)?,
        "/media/episode/export-file" => crate::media_save::start_episode_download(&state, &payload)?,
        "/media/video-stream" => {
            let video_id = payload
                .get("videoId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 videoId"))?;
            let fresh = payload.get("fresh").and_then(Value::as_bool).unwrap_or(false);
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            state
                .rt
                .block_on(media::resolve_video_stream(&state, video_id, mode, fresh))?
        }
        "/media/youtube-auth/status" => {
            let signed_in = state
                .rt
                .block_on(tokio::task::spawn_blocking(crate::wk_cookies::youtube_signed_in))
                .unwrap_or(false);
            json!({ "signedIn": signed_in })
        }
        "/media/youtube-auth/refresh" => {
            let signed_in = state
                .rt
                .block_on(tokio::task::spawn_blocking(crate::wk_cookies::youtube_signed_in))
                .unwrap_or(false);
            if signed_in {
                subcast_core::asr::reset_cookie_hint();
                subcast_core::asr::streams::clear();
            }
            json!({ "ok": true, "signedIn": signed_in })
        }
        "/media/youtube-auth/sign-out" => {
            let cleared = state
                .rt
                .block_on(tokio::task::spawn_blocking(|| {
                    crate::wk_cookies::clear_platform_wk_cookies("youtube")
                }))
                .unwrap_or(0);
            subcast_core::asr::reset_cookie_hint();
            subcast_core::asr::streams::clear();
            json!({ "ok": true, "signedIn": false, "cleared": cleared })
        }
        "/media/youtube/search" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("channel");
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(16) as usize;
            state
                .rt
                .block_on(crate::youtube::search(&state, query, mode, limit))?
        }
        "/media/youtube/subscriptions" => {
            state
                .rt
                .block_on(crate::youtube::list_subscriptions(&state))?
        }
        "/media/bilibili-auth/status" | "/media/bilibili-auth/refresh" => {
            state.rt.block_on(crate::bilibili::auth_status(&state))?
        }
        "/media/bilibili-auth/sign-out" => {
            state
                .rt
                .block_on(tokio::task::spawn_blocking(crate::bilibili::logout))
                .unwrap_or_else(|_| json!({ "ok": true, "signedIn": false }))
        }
        "/media/bilibili/search" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("channel");
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(16) as usize;
            state
                .rt
                .block_on(crate::bilibili::search(&state, query, mode, limit))?
        }
        "/media/bilibili/followings" => {
            let page = payload
                .get("page")
                .and_then(Value::as_u64)
                .unwrap_or(1) as usize;
            let page_size = payload
                .get("pageSize")
                .and_then(Value::as_u64)
                .unwrap_or(50) as usize;
            state
                .rt
                .block_on(crate::bilibili::list_followings(&state, page, page_size))?
        }
        "/media/ted-auth/status" => {
            state.rt.block_on(crate::ted::auth_status(false))?
        }
        "/media/ted-auth/refresh" => {
            state.rt.block_on(crate::ted::auth_status(true))?
        }
        "/media/ted-auth/sign-out" => {
            state
                .rt
                .block_on(tokio::task::spawn_blocking(crate::ted::logout))
                .unwrap_or_else(|_| json!({ "ok": true, "signedIn": false }))
        }
        "/media/ted/search" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(12) as usize;
            state.rt.block_on(crate::ted::search(&state, query, limit))?
        }
        "/media/ted/browse" => {
            let topic = payload.get("topic").and_then(Value::as_str).unwrap_or("newest");
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(16) as usize;
            state.rt.block_on(crate::ted::browse(&state, topic, limit))?
        }
        "/media/ted/my-list" => {
            state.rt.block_on(crate::ted::list_my_list(&state))?
        }
        "/media/ted/ensure-latest" => {
            let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
            state.rt.block_on(crate::ted::ensure_latest_show(&state, force))?
        }
        "/labs/bluesky-filter" => {
            if let Some(enabled) = payload.get("enabled").and_then(Value::as_bool) {
                social::set_bluesky_filter_bypassed(&state, enabled)?;
            }
            json!({ "bypassBlueskyFilter": social::bluesky_filter_bypassed(&state) })
        }
        "/media/seed-starter" => {
            let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
            media::seed_bundled_showcase_episode(&state, force)?
        }
        "/media/transcript/fetch" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            state
                .rt
                .block_on(media::fetch_official_or_shared_transcript(&state, id))?
        }
        "/media/transcribe" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?
                .to_string();
            let engine = payload
                .get("engine")
                .and_then(Value::as_str)
                .unwrap_or("local")
                .to_string();
            let model = payload
                .get("model")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let language = payload
                .get("language")
                .and_then(Value::as_str)
                .unwrap_or("auto")
                .to_string();
            let skip_shared = payload
                .get("skipShared")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let fast_mode = payload.get("fastMode").and_then(Value::as_bool);
            let auto_proofread = payload.get("autoProofread").and_then(Value::as_bool);
            media::start_transcribe_job(state, id, engine, model, language, skip_shared, fast_mode, auto_proofread)?
        }
        "/media/transcribe-local" => {
            let file_path = payload
                .get("filePath")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少本地文件路径"))?
                .to_string();
            let engine = payload
                .get("engine")
                .and_then(Value::as_str)
                .unwrap_or("local")
                .to_string();
            let model = payload
                .get("model")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let language = payload
                .get("language")
                .and_then(Value::as_str)
                .unwrap_or("auto")
                .to_string();
            let fast_mode = payload.get("fastMode").and_then(Value::as_bool);
            let auto_proofread = payload.get("autoProofread").and_then(Value::as_bool);
            media::start_local_file_transcribe(state, file_path, engine, model, language, fast_mode, auto_proofread)?
        }
        "/media/transcript/proofread" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?
                .to_string();
            let provider = payload
                .get("provider")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            let model = payload
                .get("model")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_string);
            media::start_proofread_job(state, id, provider, model)?
        }
        "/media/translate" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?
                .to_string();
            let mode = payload
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("auto")
                .to_string();
            let quality = payload
                .get("quality")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(String::from);
            let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
            media::start_translate_job(state, id, mode, quality, force)?
        }
        "/media/translate-line" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少字幕 episode id"))?;
            let index = payload
                .get("index")
                .and_then(Value::as_u64)
                .ok_or_else(|| anyhow!("缺少字幕行号 index"))? as usize;
            state
                .rt
                .block_on(media::retranslate_line(&state, id, index))?
        }
        "/walk/translate" => state.rt.block_on(crate::walk_translation::translate(&state, &payload)),
        "/article/bilingual-translate" => {
            state.rt.block_on(crate::walk_translation::translate_paragraphs(&state, &payload))
        }
        "/media/translate-titles" => {
            let items: Vec<(String, String)> = payload
                .get("items")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| {
                            let id = v.get("id").and_then(Value::as_str)?;
                            let text = v.get("text").and_then(Value::as_str)?;
                            Some((id.to_string(), text.to_string()))
                        })
                        .collect()
                })
                .unwrap_or_default();
            let force = payload
                .get("force")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            state.rt.block_on(media::translate_titles(&state, items, force))?
        }
        "/media/deep-article" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let regenerate = payload
                .get("regenerate")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let provider_id = payload.get("providerId").and_then(Value::as_str);
            let model = payload.get("model").and_then(Value::as_str);
            let stream_key = payload.get("streamKey").and_then(Value::as_str);
            state.rt.block_on(media::generate_episode_article(
                &state,
                id,
                regenerate,
                provider_id,
                model,
                stream_key,
            ))?
        }
        "/media/xhs-generate" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let regenerate = payload
                .get("regenerate")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let fast = payload
                .get("fast")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let cache_only = payload
                .get("cacheOnly")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let provider_id = payload.get("providerId").and_then(Value::as_str);
            let model = payload.get("model").and_then(Value::as_str);
            let stream_key = payload.get("streamKey").and_then(Value::as_str);
            let target_count = payload
                .get("targetCount")
                .map(|v| v.as_u64().map(|n| n.min(u32::MAX as u64) as u32));
            state.rt.block_on(cards::generate_xhs_slides(
                &state,
                id,
                regenerate,
                fast,
                cache_only,
                provider_id,
                model,
                stream_key,
                target_count,
            ))?
        }
        "/rss/xhs-generate" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 id"))?;
            let regenerate = payload
                .get("regenerate")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let fast = payload
                .get("fast")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let cache_only = payload
                .get("cacheOnly")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let provider_id = payload.get("providerId").and_then(Value::as_str);
            let model = payload.get("model").and_then(Value::as_str);
            let stream_key = payload.get("streamKey").and_then(Value::as_str);
            let target_count = payload
                .get("targetCount")
                .map(|v| v.as_u64().map(|n| n.min(u32::MAX as u64) as u32));
            let article_fallback: Option<crate::rss_db::RssArticle> = payload
                .get("article")
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            state.rt.block_on(cards::generate_article_xhs_slides(
                &state,
                id,
                regenerate,
                fast,
                cache_only,
                provider_id,
                model,
                article_fallback,
                stream_key,
                target_count,
            ))?
        }
        "/media/xhs-render" => state.rt.block_on(cards::render_xhs_slides(&payload))?,
        "/media/xhs-export" => state.rt.block_on(cards::export_xhs_slides(&state, &payload))?,
        "/system/open-path" => {
            let path = payload
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("");
            cards::open_system_path(path)?
        }
        "/media/guide" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let regenerate = payload
                .get("regenerate")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let provider_id = payload.get("providerId").and_then(Value::as_str);
            let model = payload.get("model").and_then(Value::as_str);
            let stream_key = payload.get("streamKey").and_then(Value::as_str);
            state.rt.block_on(media::generate_episode_guide(
                &state,
                id,
                regenerate,
                provider_id,
                model,
                stream_key,
            ))?
        }
        "/media/ask" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let question = payload
                .get("question")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("请输入问题"))?;
            let reset = payload.get("reset").and_then(Value::as_bool).unwrap_or(false);
            let provider_id = payload.get("providerId").and_then(Value::as_str);
            let model = payload.get("model").and_then(Value::as_str);
            let stream_key = payload.get("streamKey").and_then(Value::as_str);
            let allow_notes_fallback = payload
                .get("allowNotesFallback")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            state.rt.block_on(media::ask_episode(
                &state,
                id,
                question,
                reset,
                provider_id,
                model,
                stream_key,
                allow_notes_fallback,
            ))?
        }
        "/media/favorite" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let fav = payload
                .get("favorite")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            media::toggle_episode_favorite(&state, id, fav)?
        }
        "/media/progress" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let seconds = payload
                .get("seconds")
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            let completed = payload
                .get("completed")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let duration = payload.get("duration").and_then(Value::as_f64);
            media::set_episode_progress(&state, id, seconds, completed, duration)?
        }
        "/media/episode/watched" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 episode id"))?;
            let watched = payload.get("watched").and_then(Value::as_str);
            media::set_episode_watched(&state, id, watched)?
        }
        "/media/show/watched" => {
            let show_id = payload
                .get("showId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 showId"))?;
            media::mark_show_watched(&state, show_id)?
        }
        "/media/models" => media::list_asr_models(&state)?,
        "/media/model/download" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少模型 id"))?
                .to_string();
            media::start_model_download(state, id)?
        }

        // ── Knowledge Studio: Highlights, Quote Posters & Vocab SRS ──────────
        "/knowledge/highlights" => {
            let kind = payload.get("kind").and_then(Value::as_str);
            let query = payload.get("query").and_then(Value::as_str);
            let source_id = payload.get("sourceId").and_then(Value::as_str);
            if let Some(sid) = source_id.filter(|s| !s.is_empty()) {
                let items = state.rss_db.lock().list_highlights_for_source(sid)?;
                json!({ "highlights": items })
            } else {
                knowledge::list_highlights(&state, kind, query)?
            }
        }
        "/knowledge/highlight/add" => knowledge::add_highlight(&state, &payload)?,
        "/knowledge/highlight/note" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            let note = payload.get("note").and_then(Value::as_str).unwrap_or("");
            knowledge::update_highlight_note(&state, id, note)?
        }
        "/knowledge/highlight/color" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            let color = payload
                .get("color")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| anyhow!("缺少有效的 color 参数（支持 amber/rose/violet/sky/emerald）"))?;
            knowledge::update_highlight_color(&state, id, color)?
        }
        "/knowledge/highlight/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 id"))?;
            knowledge::delete_highlight(&state, id)?
        }
        "/knowledge/highlights/export" => knowledge::export_highlights_markdown(&state)?,
        "/knowledge/poster" => crate::quote_poster::preview(&payload)?,
        "/knowledge/poster/save" => crate::quote_poster::save(&state, &payload)?,
        "/knowledge/artifact/save-html" => crate::quote_poster::save_artifact_html(&state, &payload)?,
        "/vocab/book" => knowledge::get_vocab_book(&state)?,
        "/vocab/lookup" => {
            let word = payload
                .get("word")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少单词"))?;
            let ctx_text = payload.get("context").and_then(Value::as_str);
            state
                .rt
                .block_on(knowledge::lookup_vocab_word(&state, word, ctx_text))?
        }
        "/vocab/atlas/lookup" => {
            let word = payload
                .get("word")
                .and_then(Value::as_str)
                .unwrap_or("");
            state
                .rt
                .block_on(crate::word_atlas::lookup_word(&state, word))?
        }
        "/vocab/atlas/batch" => {
            let words: Vec<String> = payload
                .get("words")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default();
            state
                .rt
                .block_on(crate::word_atlas::lookup_batch(&state, &words))?
        }
        "/vocab/atlas/audio" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少词条 id"))?;
            let kind = payload
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("us");
            state
                .rt
                .block_on(crate::word_atlas::fetch_audio(&state, id, kind))?
        }
        "/vocab/atlas/sfx" => {
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("key");
            state
                .rt
                .block_on(crate::word_atlas::fetch_sfx(&state, name))?
        }
        "/vocab/add" => knowledge::add_vocab_word(&state, &payload)?,
        "/vocab/rate" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少单词 id"))?;
            let grade = payload.get("grade").and_then(Value::as_u64).unwrap_or(3) as u8;
            knowledge::rate_vocab_word(&state, id, grade)?
        }
        "/vocab/familiarity" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少单词 id"))?;
            let level = payload.get("level").and_then(Value::as_u64).unwrap_or(1) as u8;
            knowledge::update_vocab_familiarity(&state, id, level)?
        }
        "/vocab/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少单词 id"))?;
            knowledge::delete_vocab_word(&state, id)?
        }
        "/vocab/export/anki" => state.rt.block_on(knowledge::export_vocab_anki(&state))?,
        "/vocab/export/csv" => knowledge::export_vocab_csv(&state)?,

        // ── English Study Engine (Offline Difficult Words, Known Words, Sentence Analysis, Word Tips) ──
        "/study/scan-words" => crate::english_study::scan_difficult_words(&state, &payload)?,
        "/study/known-words" => crate::english_study::list_known_words(&state)?,
        "/study/known-words/add" => {
            let word = payload
                .get("word")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少单词"))?;
            crate::english_study::add_known_word(&state, word)?
        }
        "/study/known-words/remove" => {
            let word = payload
                .get("word")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少单词"))?;
            crate::english_study::remove_known_word(&state, word)?
        }
        "/study/analyze-sentence" => state
            .rt
            .block_on(crate::english_study::analyze_sentence(&state, &payload))?,
        "/study/word-tips" => state
            .rt
            .block_on(crate::english_study::word_memory_tips(&state, &payload))?,

        // ── Unified Settings, Local Agents, TTS Preview & Network Check ──────
        "/settings/get" => media::get_unified_settings(&state)?,
        "/settings/save" => media::save_unified_settings(&state, &payload)?,
        "/agents/detect" => {
            let background = payload.get("background").and_then(Value::as_bool).unwrap_or(false);
            state.rt.block_on(media::detect_local_agents(&state, background))?
        }
        "/agents/updates/check" => {
            let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
            state.rt.block_on(media::check_agent_updates(&state, force))?
        }
        "/agents/pick-executable" => {
            let prompt = payload
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or("选择本机 CLI 可执行文件");
            media::pick_agent_executable(prompt)?
        }
        "/agents/updates/run" => {
            let kind = payload
                .get("kind")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 kind"))?;
            state.rt.block_on(media::run_agent_update(&state, kind))?
        }
        "/agents/models" => {
            let kind = payload
                .get("kind")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 kind"))?;
            state.rt.block_on(media::fetch_local_agent_models(&state, kind))?
        }
        "/agents/pool/status" => media::get_agent_pool_status(),
        "/agents/pool/shutdown" => {
            // NSH waits up to 200 ms for all quit listeners. Leave time for IPC
            // and avoid the settings reset path, which also cancels translations.
            let drained = state.rt.block_on(subcast_core::agents::shutdown_pool(
                std::time::Duration::from_millis(150),
            ));
            json!({ "drained": drained })
        }
        "/agents/pool/reset" => {
            let kind = payload.get("kind").and_then(Value::as_str);
            state.rt.block_on(media::reset_agent_pool(&state, kind))?
        }
        "/settings/test-llm" => {
            let provider_id = payload
                .get("providerId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 providerId"))?;
            let model = payload.get("model").and_then(Value::as_str);
            state
                .rt
                .block_on(media::test_llm_connection(&state, provider_id, model))?
        }
        "/settings/fetch-models" => {
            let provider_id = payload
                .get("providerId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 providerId"))?;
            let base_url = payload.get("baseUrl").and_then(Value::as_str);
            let api_key = payload.get("apiKey").and_then(Value::as_str);
            state.rt.block_on(crate::models_catalog::fetch_provider_models(
                &state,
                provider_id,
                base_url,
                api_key,
            ))?
        }
        "/settings/tts-preview" => state.rt.block_on(media::tts_preview(&state, &payload))?,
        "/settings/network-check" => state.rt.block_on(media::run_network_check(&state))?,

        // ── OAuth One-Click Login (ChatGPT SIWC / TokenDance / OpenRouter) ───
        "/oauth/start" => {
            let provider = payload
                .get("provider")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 provider"))?;
            let outcome = state
                .rt
                .block_on(subcast_core::oauth::start_oauth_login(provider))?;
            if !outcome.secret.is_empty() {
                let _ = state.set_local_api_key(&outcome.provider, &outcome.secret);
            }
            json!({
                "ok": true,
                "provider": outcome.provider,
                "label": outcome.label,
                "email": outcome.email,
            })
        }
        "/oauth/cancel" => {
            subcast_core::oauth::cancel_oauth_login();
            json!({ "ok": true })
        }
        "/oauth/status" => {
            let provider = payload
                .get("provider")
                .and_then(Value::as_str)
                .unwrap_or("chatgpt");
            serde_json::to_value(subcast_core::oauth::oauth_status(provider))?
        }
        "/oauth/logout" => {
            let provider = payload
                .get("provider")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 provider"))?;
            let _ = state.set_local_api_key(provider, "");
            let revoked = state
                .rt
                .block_on(subcast_core::oauth::sign_out_oauth(provider))?;
            json!({ "ok": true, "provider": provider, "revoked": revoked })
        }

        // ── Guided AI Reading Memory (MEMORY.md) Generator ───────────────────
        "/ai/memory-generate" => state
            .rt
            .block_on(crate::ai_memory::generate_ai_memory(&state, &payload))?,

        // ── AI Companion Multi-Select Note Refiner ───────────────────────────
        "/ai/refine-note" => state
            .rt
            .block_on(crate::ai_notes::refine_chat_note(&state, &payload))?,

        // ── Conversational Image Generation (Seedream / Jimeng / Codex / Gemini / OpenAI)
        "/ai/image-gen" => state
            .rt
            .block_on(crate::image_gen::generate_chat_image(&state, &payload))?,
        "/ai/image-models" => {
            let provider_id = payload
                .get("providerId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 providerId"))?;
            let base_url = payload.get("baseUrl").and_then(Value::as_str);
            let api_key = payload.get("apiKey").and_then(Value::as_str);
            state.rt.block_on(crate::image_gen::fetch_image_models(
                &state,
                provider_id,
                base_url,
                api_key,
            ))?
        }

        // ── Conversational AI Explainer Video Generation (HTML/SVG + TTS + WKWebView -> MP4)
        "/ai/video-start" => crate::video_gen::start_video_job(&state, payload)?,
        "/ai/video-status" => {
            let job_id = payload
                .get("jobId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 jobId"))?;
            crate::video_gen::get_video_job_status(job_id)?
        }
        "/ai/video-cancel" => {
            let job_id = payload
                .get("jobId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 jobId"))?;
            crate::video_gen::cancel_video_job(&state, job_id)?
        }
        "/ai/video-export" => crate::video_gen::export_video_to_downloads(&payload)?,
        "/ai/video-reveal" => crate::video_gen::reveal_video_in_finder(&payload)?,
        "/ai/card-state/batch" => crate::ai_card_state::batch_get(&state, &payload)?,
        "/ai/card-state/save" => crate::ai_card_state::save_state(&state, &payload)?,
        "/ai/card-binding/add" => crate::ai_card_state::add_binding(&state, &payload)?,
        "/ai/card-evolve" => state
            .rt
            .block_on(crate::ai_card_state::evolve_card(&state, &payload))?,

        // ── Ebook Library, Reader, Bookmarks, AI Companion, Lookup, Anki ─────
        "/books/list" => {
            let mut books = state.book_db.lock().list_books()?;
            crate::book_extract::backfill_missing_covers(&state, &mut books);
            crate::book_source::db::attach_serial_meta(&state.book_db.lock(), &mut books);
            let book_hls = state.rss_db.lock().list_highlights(Some("book"), None).unwrap_or_default();
            for b in &mut books {
                b.highlight_count = book_hls.iter().filter(|h| h.source_id == b.id).count() as i64;
            }
            json!({
                "books": books,
                "bookServer": {
                    "baseUrl": state.book_server.base_url(),
                    "engineUrl": state.book_server.engine_url(),
                    "token": state.book_server.token,
                    "legadoSupported": true,
                }
            })
        }
        "/books/detail" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 book id"))?;
            let mut book = state
                .book_db
                .lock()
                .get_book(id)?
                .ok_or_else(|| anyhow!("书籍不存在：{id}"))?;
            let is_legado = book.format == "legado";
            if !is_legado
                && (book.sync_status == "cloud_only"
                    || (!book.remote_path.is_empty()
                        && (book.file_path.trim().is_empty()
                            || !std::path::Path::new(&book.file_path).is_file())))
            {
                book = state
                    .rt
                    .block_on(book_webdav::ensure_book_downloaded(&state, &book.id))?;
            }
            if is_legado {
                book.serial_meta =
                    crate::book_source::db::get_serial_meta(&state.book_db.lock(), &book.id);
            }
            let effective_id = book.id.clone();
            let bookmarks = state.book_db.lock().list_bookmarks(&effective_id)?;
            let chats = state.book_db.lock().list_chats(&effective_id)?;
            let draft = state.book_db.lock().get_draft(&effective_id);
            let prompts = state.book_db.lock().get_quick_prompts();
            let appearance = state.book_db.lock().get_appearance();
            let audio_state = book_read_along::get_book_audio_state(&state, &book.id)
                .unwrap_or_else(|_| json!({ "attached": false, "cues": [] }));
            let book_url = if is_legado {
                state.book_server.legado_manifest_url(&book.id)
            } else {
                state.book_server.book_url(&book.id)
            };
            json!({
                "book": book,
                "bookUrl": book_url,
                "engineUrl": state.book_server.engine_url(),
                "coverUrl": state.book_server.cover_url(&book.id),
                "audioState": audio_state,
                "bookmarks": bookmarks,
                "chats": chats,
                "draft": draft,
                "prompts": prompts,
                "appearance": appearance,
            })
        }
        "/books/import-base64" => book_tools::import_book_base64(&state, &payload)?,
        "/books/import-path" => {
            let path = payload
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少本地文件路径"))?;
            let link_only = payload
                .get("linkOnly")
                .and_then(Value::as_bool)
                .unwrap_or_else(|| state.book_db.lock().get_appearance().import_mode == "link");
            book_tools::import_book_from_path(&state, path, link_only)?
        }
        "/books/save-cover" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 book id"))?;
            let data_url = payload
                .get("dataUrl")
                .and_then(Value::as_str)
                .unwrap_or("");
            book_tools::save_book_cover_data_url(&state, id, data_url)?
        }
        "/books/progress" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 book id"))?;
            let cfi = payload.get("cfi").and_then(Value::as_str).unwrap_or("");
            let fraction = payload.get("fraction").and_then(Value::as_f64).unwrap_or(0.0);
            let page = payload.get("page").and_then(Value::as_i64).unwrap_or(1);
            let total_pages = payload.get("totalPages").and_then(Value::as_i64).unwrap_or(0);
            let chapter = payload.get("chapter").and_then(Value::as_str).unwrap_or("");
            let add_seconds = payload.get("addSeconds").and_then(Value::as_i64).unwrap_or(0);
            state.book_db.lock().update_book_progress(
                id,
                cfi,
                fraction,
                page,
                total_pages,
                chapter,
                add_seconds,
            )?;
            {
                let parsed_idx = cfi
                    .split_once("/6/")
                    .and_then(|(_, rest)| rest.split('!').next())
                    .and_then(|n| n.parse::<i64>().ok())
                    .and_then(|n| if n >= 2 && n % 2 == 0 { Some(n / 2 - 1) } else { None });
                let db_g = state.book_db.lock();
                if let Some(idx) = parsed_idx {
                    let _ = db_g.conn().execute(
                        "UPDATE legado_books SET current_chapter_idx = ?2, unread_new_chapters = 0 WHERE book_id = ?1",
                        rusqlite::params![id, idx],
                    );
                } else {
                    let _ = db_g.conn().execute(
                        "UPDATE legado_books SET unread_new_chapters = 0 WHERE book_id = ?1",
                        rusqlite::params![id],
                    );
                }
            }
            json!({ "ok": true })
        }
        "/books/meta" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 book id"))?;
            state.book_db.lock().update_book_meta(
                id,
                payload.get("title").and_then(Value::as_str),
                payload.get("author").and_then(Value::as_str),
                payload.get("status").and_then(Value::as_str),
                payload.get("language").and_then(Value::as_str),
                None,
            )?;
            state.book_db.lock().update_book_rich_meta(
                id,
                payload.get("description").and_then(Value::as_str),
                payload.get("tags").and_then(Value::as_str),
                payload.get("publisher").and_then(Value::as_str),
                payload.get("isbn").and_then(Value::as_str),
                payload.get("rating").and_then(Value::as_f64),
            )?;
            let book = state.book_db.lock().get_book(id)?;
            json!({ "book": book })
        }
        "/books/meta/search" => {
            let q = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let source = payload.get("source").and_then(Value::as_str);
            state.rt.block_on(book_meta::search_book_metadata(q, source))?
        }
        "/books/meta/apply" => {
            state.rt.block_on(book_meta::apply_book_metadata(&state, &payload))?
        }
        "/books/watch/scan" => {
            let folder = payload.get("folder").and_then(Value::as_str);
            state.rt.block_on(book_meta::scan_watch_folder(&state, folder))?
        }
        "/books/webdav/status" => {
            let detect_folders = payload
                .get("detectFolders")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            book_webdav::webdav_get_status_with_detect(&state, detect_folders)?
        }
        "/books/webdav/save" => book_webdav::webdav_save_config(&state, &payload)?,
        "/books/webdav/disconnect" => book_webdav::webdav_disconnect(&state)?,
        "/books/webdav/test" => state.rt.block_on(book_webdav::webdav_test_connection(&state, &payload))?,
        "/books/webdav/sync" => {
            let force_scan = payload
                .get("forceScan")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let res = state.rt.block_on(book_webdav::webdav_sync_now(&state, force_scan));
            state.rearview.record(
                &[crate::rearview::Waypoint::Sync, crate::rearview::Waypoint::Webdav],
                if res.is_ok() { crate::rearview::Receipt::Ok } else { crate::rearview::Receipt::Fail },
            );
            res?
        }
        "/books/webdav/download" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 book id"))?;
            let book = state.rt.block_on(book_webdav::ensure_book_downloaded(&state, id))?;
            json!({ "book": book })
        }
        "/books/webdav/browse" => {
            let rel_path = payload
                .get("relPath")
                .and_then(Value::as_str)
                .unwrap_or("");
            state
                .rt
                .block_on(book_webdav::webdav_browse_dir(&state, rel_path))?
        }
        "/books/webdav/import-remote" => {
            let items: Vec<book_webdav::RemotePickItem> = payload
                .get("items")
                .cloned()
                .map(serde_json::from_value)
                .transpose()?
                .unwrap_or_default();
            let download_now = payload
                .get("downloadNow")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            state
                .rt
                .block_on(book_webdav::webdav_import_remote_items(&state, items, download_now))?
        }
        "/books/webdav/release-local" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 book id"))?;
            let book = state.book_db.lock().release_local_book_file(id)?;
            json!({ "book": book })
        }
        "/books/audio/attach" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 bookId"))?;
            let audio_path = payload
                .get("audioPath")
                .and_then(Value::as_str)
                .unwrap_or("");
            book_read_along::attach_book_audio(&state, book_id, audio_path)?
        }
        "/books/audio/detach" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 bookId"))?;
            book_read_along::detach_book_audio(&state, book_id)?
        }
        "/books/audio/state" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 bookId"))?;
            book_read_along::get_book_audio_state(&state, book_id)?
        }
        "/books/reset-timer" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 book id"))?;
            state.book_db.lock().reset_reading_timer(id)?;
            json!({ "ok": true })
        }
        "/books/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 book id"))?;
            let delete_file = payload
                .get("deleteFile")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            state.book_db.lock().delete_book(id, delete_file)?;
            json!({ "ok": true })
        }
        "/books/restore-starters" => {
            let added = state.book_db.lock().seed_starter_books(true)?;
            let books = state.book_db.lock().list_books()?;
            json!({ "added": added, "books": books })
        }
        "/books/appearance/get" => json!({ "appearance": state.book_db.lock().get_appearance() }),
        "/books/appearance/save" => {
            let next: book_db::BookAppearance = serde_json::from_value(payload.clone())?;
            state.book_db.lock().save_appearance(&next)?;
            json!({ "appearance": next })
        }
        "/fonts/system" => {
            let refresh = payload
                .get("refresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            json!({ "fonts": system_fonts::list_system_fonts(refresh) })
        }
        "/fonts/catalog/preview" => {
            let id = payload["id"].as_str().ok_or_else(|| anyhow!("缺少字体编号"))?;
            state.rt.block_on(crate::font_catalog::preview(&state, id))?
        }
        "/fonts/catalog/add" => {
            let id = payload["id"].as_str().ok_or_else(|| anyhow!("缺少字体编号"))?;
            state.rt.block_on(crate::font_catalog::add(&state, id))?
        }
        "/fonts/builtin/status" => {
            json!({ "fonts": crate::font_assets::status_json(&state.data_dir) })
        }
        "/fonts/builtin/ensure" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少字体标识"))?;
            let (path, spec) = state.rt.block_on(crate::font_assets::ensure_font(
                &state.data_dir,
                &state.http(),
                id,
            ))?;
            if spec.is_sfnt {
                crate::card_art::load_cached_font_into_system(&path);
            }
            json!({
                "id": spec.id,
                "url": format!("{}/fonts/{}", state.book_server.base_url(), spec.file_name),
                "cached": true,
            })
        }
        "/books/font/import" => {
            let file_name = payload
                .get("fileName")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少字体文件名"))?;
            let b64 = payload
                .get("base64")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少字体数据"))?;
            let apply_to_book = payload
                .get("applyToBook")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            crate::book_fonts::import(&state.book_db.lock(), file_name, b64, apply_to_book)?
        }
        "/books/font/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少字体 ID"))?;
            let result = crate::book_fonts::delete(&state.book_db.lock(), id)?;
            crate::font_catalog::clear(id);
            result
        }
        "/books/bookmark/add" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 bookId"))?;
            let now = chrono::Utc::now().timestamp_millis();
            let bm = book_db::BookBookmark {
                id: format!("bm:{now}"),
                book_id: book_id.to_string(),
                label: payload
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("位置书签")
                    .trim()
                    .to_string(),
                cfi: payload.get("cfi").and_then(Value::as_str).unwrap_or("").to_string(),
                page: payload.get("page").and_then(Value::as_i64).unwrap_or(1),
                fraction: payload.get("fraction").and_then(Value::as_f64).unwrap_or(0.0),
                chapter: payload.get("chapter").and_then(Value::as_str).unwrap_or("").to_string(),
                created_at: now,
            };
            state.book_db.lock().add_bookmark(&bm)?;
            let bookmarks = state.book_db.lock().list_bookmarks(book_id)?;
            json!({ "bookmark": bm, "bookmarks": bookmarks })
        }
        "/books/bookmark/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 bookmark id"))?;
            state.book_db.lock().delete_bookmark(id)?;
            json!({ "ok": true })
        }
        "/books/ask" => state.rt.block_on(book_ai::ask_book(&state, &payload))?,
        "/books/chat/rename" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 id"))?;
            let title = payload.get("title").and_then(Value::as_str).unwrap_or("");
            state.book_db.lock().rename_chat(id, title)?;
            json!({ "ok": true })
        }
        "/books/chat/delete" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 id"))?;
            state.book_db.lock().delete_chat(id)?;
            json!({ "ok": true })
        }
        "/books/draft/save" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            let draft = payload.get("draft").and_then(Value::as_str).unwrap_or("");
            state.book_db.lock().save_draft(book_id, draft)?;
            json!({ "ok": true })
        }
        "/books/prompts/save" => {
            let restore = payload.get("restoreDefaults").and_then(Value::as_bool).unwrap_or(false);
            let prompts = if restore {
                state.book_db.lock().save_quick_prompts(None)?
            } else {
                let list: Vec<book_db::BookQuickPrompt> = payload
                    .get("prompts")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                state.book_db.lock().save_quick_prompts(Some(list))?
            };
            json!({ "prompts": prompts })
        }
        "/books/lookup" => state.rt.block_on(book_ai::lookup_or_translate(&state, &payload))?,
        "/books/export-note" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 book id"))?;
            book_ai::export_book_reading_note(&state, id)?
        }
        "/books/export-note-file" => book_ai::export_book_reading_note_to_file(&state, &payload)?,
        "/books/export-csv" => crate::pdf_export::save_csv_to_downloads(&payload)?,
        "/books/glossary/get" => {
            let id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            let entries = state.book_db.lock().get_book_glossary(id);
            json!({ "entries": entries })
        }
        "/books/glossary/save" => {
            let id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            let entries: Vec<Value> = payload
                .get("entries")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let saved = state.book_db.lock().save_book_glossary(id, &entries)?;
            json!({ "entries": saved })
        }
        "/books/pdf-markup/get" => {
            let id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            state.book_db.lock().get_pdf_markup(id)
        }
        "/books/pdf-markup/save" => {
            let id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            state.book_db.lock().save_pdf_markup(id, &payload)?
        }
        "/books/smart-annotations" => state.rt.block_on(book_ai::generate_smart_annotations(&state, &payload))?,
        "/books/xhs-generate" => state.rt.block_on(cards::generate_book_xhs_slides(&state, &payload))?,
        "/anki/sync" => state.rt.block_on(book_ai::anki_sync(&state, &payload))?,

        // ── Book Discovery: Hacker Books, Project Gutenberg, Qiaomu Ebook Library ──
        "/books/discovery/hackerbooks" => {
            let kind = payload.get("kind").and_then(Value::as_str).unwrap_or("books");
            let book_id = payload.get("bookId").and_then(Value::as_str);
            let mut response = json!({});
            response["data"] = if kind == "detail" {
                state.rt.block_on(crate::hackerbooks::fetch_detail(&state, book_id))?
            } else {
                crate::hackerbooks::fetch(kind, book_id)?
            };
            response
        }
        "/books/discovery/lists" => book_discovery::hackerbooks_get_lists(&state),
        "/books/discovery/list-toggle" => {
            let work_id = payload.get("workId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 workId"))?;
            let list_kind = payload.get("listKind").and_then(Value::as_str).unwrap_or("want");
            book_discovery::hackerbooks_toggle_list(&state, work_id, list_kind)?
        }
        "/books/discovery/gutenberg-search" => {
            let q = payload.get("query").and_then(Value::as_str).unwrap_or("");
            state.rt.block_on(book_discovery::gutenberg_search(&state, q))?
        }
        "/books/discovery/gutenberg-download" => {
            let gid = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 id"))?;
            let title = payload.get("title").and_then(Value::as_str).unwrap_or("Book");
            let author = payload.get("author").and_then(Value::as_str).unwrap_or("");
            state.rt.block_on(book_discovery::gutenberg_download(&state, gid, title, author))?
        }
        "/books/qiaomu/status" => state.rt.block_on(book_discovery::qiaomu_ebook_status(&state))?,
        "/books/qiaomu/activate" => {
            let code = payload.get("code").and_then(Value::as_str).unwrap_or("");
            state.rt.block_on(book_discovery::qiaomu_ebook_activate(&state, code))?
        }
        "/books/qiaomu/logout" => state.rt.block_on(book_discovery::qiaomu_ebook_logout(&state))?,
        "/books/qiaomu/search" => {
            let q = payload.get("query").and_then(Value::as_str).unwrap_or("");
            state.rt.block_on(book_discovery::qiaomu_ebook_search(&state, q))?
        }
        "/books/qiaomu/download" => state.rt.block_on(book_discovery::qiaomu_ebook_download(&state, &payload))?,

        // ── Desktop Tools: Calibre Importer, Kindle Wireless, Enhanced TTS ───
        "/calibre/detect" => book_tools::calibre_detect(&state, payload.get("path").and_then(Value::as_str)),
        "/calibre/search" => {
            let path = payload.get("path").and_then(Value::as_str).unwrap_or("");
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let recent = payload.get("recent").and_then(Value::as_bool).unwrap_or(false);
            let limit = payload.get("limit").and_then(Value::as_i64).unwrap_or(40);
            book_tools::calibre_search(&state, path, query, recent, limit)?
        }
        "/calibre/import" => book_tools::calibre_import_book(&state, &payload)?,
        "/kindle/config" => book_tools::kindle_get_config(&state),
        "/kindle/config/save" => book_tools::kindle_save_config(&state, &payload)?,
        "/kindle/find-usb" => {
            let mode = payload.get("mode").and_then(Value::as_str).unwrap_or("koreader");
            book_tools::kindle_find_usb(mode)
        }
        "/kindle/pair-usb" => {
            let usb_path = payload.get("usbPath").and_then(Value::as_str).unwrap_or("");
            let mode = payload.get("mode").and_then(Value::as_str).unwrap_or("koreader");
            book_tools::kindle_pair_usb(&state, usb_path, mode)?
        }
        "/kindle/test" => {
            let host = payload.get("host").and_then(Value::as_str).unwrap_or("");
            let mode = payload.get("mode").and_then(Value::as_str).unwrap_or("koreader");
            let port = payload
                .get("port")
                .and_then(Value::as_u64)
                .unwrap_or(if mode == "native" { 22 } else { 2222 }) as u16;
            book_tools::kindle_test_connection(&state, host, port, mode)?
        }
        "/kindle/send" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            book_tools::kindle_send_book(&state, book_id)?
        }
        "/kindle/sync-pull" => kindle_sync::kindle_sync_pull(&state, &payload)?,
        "/kindle/sync-push" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            kindle_sync::kindle_sync_push_progress(&state, book_id)?
        }
        // ── Native Kindle SMTP Send-to-Kindle Push ──────────────────────────
        "/books/kindle/smtp/config" => book_kindle_smtp::kindle_smtp_get_config(&state),
        "/books/kindle/smtp/save" => book_kindle_smtp::kindle_smtp_save_config(&state, &payload)?,
        "/books/kindle/smtp/test" => state.rt.block_on(book_kindle_smtp::kindle_smtp_test(&state, &payload))?,
        "/books/kindle/smtp/check-epub" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            book_kindle_smtp::kindle_smtp_check_epub(&state, book_id)?
        }
        "/books/kindle/smtp/send" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            let skip_check = payload.get("skipCheck").and_then(Value::as_bool).unwrap_or(false);
            state.rt.block_on(book_kindle_smtp::kindle_smtp_send_book(&state, book_id, skip_check))?
        }
        // ── Native WeRead Web QR Login & Personal Book Upload ───────────────
        "/books/weread/upload/status" => {
            let refresh_name = payload.get("refreshName").and_then(Value::as_bool).unwrap_or(false);
            state.rt.block_on(weread_upload::weread_upload_status(&state, refresh_name))
        }
        "/books/weread/upload/qr/start" => state.rt.block_on(weread_upload::weread_upload_qr_start(&state))?,
        "/books/weread/upload/qr/poll" => {
            let session_id = payload.get("sessionId").and_then(Value::as_str).unwrap_or("");
            let otp = payload.get("otp").and_then(Value::as_str).unwrap_or("");
            state.rt.block_on(weread_upload::weread_upload_qr_poll(&state, session_id, otp))?
        }
        "/books/weread/upload/logout" => weread_upload::weread_upload_logout(&state)?,
        "/books/weread/upload/send" => {
            let book_id = payload.get("bookId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 bookId"))?;
            weread_upload::weread_upload_send_book(&state, book_id)?
        }
        "/books/weread/upload/progress" => {
            let task_id = payload.get("taskId").and_then(Value::as_str).unwrap_or("");
            weread_upload::weread_upload_progress(task_id)
        }
        "/books/weread/upload/cancel" => {
            let task_id = payload.get("taskId").and_then(Value::as_str).unwrap_or("");
            weread_upload::weread_upload_cancel(task_id)
        }
        // ── Neutral External Book Plugins (sip-book-plugin/v1) & OPDS 1.2 ───
        "/books/plugins/list" => book_plugins::plugins_list(&state),
        "/books/plugins/preview" => state.rt.block_on(book_plugins::plugin_preview(&state, &payload))?,
        "/books/plugins/install" => state.rt.block_on(book_plugins::plugin_install(&state, &payload))?,
        "/books/plugins/toggle" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少插件 id"))?;
            let enabled = payload.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            book_plugins::plugin_toggle(&state, id, enabled)?
        }
        "/books/plugins/set-binary" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少插件 id"))?;
            let path = payload.get("path").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少程序路径"))?;
            book_plugins::plugin_set_binary(&state, id, path)?
        }
        "/books/plugins/uninstall" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少插件 id"))?;
            let delete_binary = payload.get("deleteBinary").and_then(Value::as_bool).unwrap_or(true);
            book_plugins::plugin_uninstall(&state, id, delete_binary)?
        }
        "/books/plugins/status" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少插件 id"))?;
            state.rt.block_on(book_plugins::plugin_check_status(&state, id))?
        }
        "/books/plugins/open-login" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少插件 id"))?;
            book_plugins::plugin_open_login_terminal(&state, id)?
        }
        "/books/plugins/search" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少插件 id"))?;
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let page = payload.get("page").and_then(Value::as_u64).unwrap_or(1) as u32;
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(20) as u32;
            let format = payload.get("format").and_then(Value::as_str);
            state.rt.block_on(book_plugins::plugin_search(&state, id, query, page, limit, format))?
        }
        "/books/plugins/download" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少插件 id"))?;
            let candidate_id = payload.get("candidateId").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 candidateId"))?;
            state.rt.block_on(book_plugins::plugin_download(&state, id, candidate_id))?
        }
        "/books/opds/save" => book_plugins::opds_save(&state, &payload)?,
        "/books/opds/toggle" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 catalog id"))?;
            let enabled = payload.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            book_plugins::opds_toggle(&state, id, enabled)?
        }
        "/books/opds/delete" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 catalog id"))?;
            book_plugins::opds_delete(&state, id)?
        }
        "/books/opds/test" => state.rt.block_on(book_plugins::opds_test(&state, &payload))?,
        "/books/opds/discover-local" => state.rt.block_on(book_plugins::opds_discover_local()),
        "/books/opds/search" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 catalog id"))?;
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            state.rt.block_on(book_plugins::opds_search(&state, id, query))?
        }
        "/books/opds/download" => {
            let id = payload.get("id").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 catalog id"))?;
            let download_url = payload.get("downloadUrl").and_then(Value::as_str).ok_or_else(|| anyhow!("缺少 downloadUrl"))?;
            let title = payload.get("title").and_then(Value::as_str).unwrap_or("book");
            let format = payload.get("format").and_then(Value::as_str).unwrap_or("epub");
            state.rt.block_on(book_plugins::opds_download(&state, id, download_url, title, format))?
        }
        "/tts/system-voices" | "/tts/macos-voices" => book_tools::list_system_voices(),
        "/tts/now-playing" => book_tools::update_tts_now_playing(&payload),
        "/books/ocr-page" => {
            let book_id = payload
                .get("bookId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 bookId"))?;
            let page = payload.get("page").and_then(Value::as_u64).unwrap_or(1) as usize;
            let prefetch = payload
                .get("prefetch")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            state
                .rt
                .block_on(crate::book_ocr::ocr_pdf_page(&state, book_id, page, prefetch))?
        }
        "/books/tts-synthesize" => state.rt.block_on(book_tools::synthesize_book_tts(&state, &payload))?,
        // ── Legado 3.0 Book Sources (XIU2/Yuedu Compatible) ──────────────────
        "/books/sources/list" => crate::book_source::rpc_list_sources(&state)?,
        "/books/sources/sniff" => crate::book_source::rpc_sniff_json(&payload),
        "/books/sources/import" => state.rt.block_on(crate::book_source::rpc_import_sources(&state, &payload))?,
        "/books/sources/toggle" => crate::book_source::rpc_toggle_source(&state, &payload)?,
        "/books/sources/delete" => crate::book_source::rpc_delete_source(&state, &payload)?,
        "/books/sources/health-check" => state.rt.block_on(crate::book_source::rpc_health_check(&state, &payload))?,
        "/books/sources/verify-open" => state.rt.block_on(crate::book_source::rpc_verify_open(&state, &payload))?,
        "/books/sources/verify-complete" => state.rt.block_on(crate::book_source::rpc_verify_complete(&state, &payload))?,
        "/books/sources/search" => state.rt.block_on(crate::book_source::rpc_search(&state, &payload))?,
        "/books/sources/explore-list" => crate::book_source::rpc_explore_list(&state)?,
        "/books/sources/explore-books" => state.rt.block_on(crate::book_source::rpc_explore_books(&state, &payload))?,
        "/books/sources/add-book" => state.rt.block_on(crate::book_source::rpc_add_book(&state, &payload))?,
        "/books/sources/check-updates" => state.rt.block_on(crate::book_source::rpc_check_updates(&state, &payload))?,
        "/books/sources/switch-candidates" => state.rt.block_on(crate::book_source::rpc_switch_candidates(&state, &payload))?,
        "/books/sources/switch-apply" => state.rt.block_on(crate::book_source::rpc_switch_apply(&state, &payload))?,
        "/books/sources/cache-chapters" => state.rt.block_on(crate::book_source::rpc_cache_chapters(&state, &payload))?,
        "/books/sources/solidify-epub" => state.rt.block_on(crate::book_source::rpc_solidify_epub(&state, &payload))?,
        "/books/sources/purify/list" => crate::book_source::rpc_purify_list(&state, &payload)?,
        "/books/sources/purify/add" => crate::book_source::rpc_purify_add(&state, &payload)?,
        "/books/sources/purify/delete" => crate::book_source::rpc_purify_delete(&state, &payload)?,
        "/books/sources/search-cached" => crate::book_source::rpc_search_cached(&state, &payload)?,
        "/books/sources/recap-context" => crate::book_source::rpc_recap_context(&state, &payload)?,

        // ── For You Local Privacy-First Recommender & Behavior Signals ───────
        "/recommend/feed" => {
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(18) as usize;
            let kind = payload.get("kind").and_then(Value::as_str);
            let seed = payload.get("seed").and_then(Value::as_u64).unwrap_or(0);
            let exclude_ids: std::collections::HashSet<String> = payload
                .get("excludeIds")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            recommender::recommend_for_you(&state, limit, kind, &exclude_ids, seed)?
        }
        "/recommend/event" => {
            let item_id = payload.get("itemId").and_then(Value::as_str).unwrap_or("");
            let item_kind = payload.get("itemKind").and_then(Value::as_str).unwrap_or("article");
            let source_id = payload.get("sourceId").and_then(Value::as_str).unwrap_or("");
            let event_type = payload.get("eventType").and_then(Value::as_str).unwrap_or("");
            let value = payload.get("value").and_then(Value::as_f64).unwrap_or(1.0);
            let meta_text = payload.get("metaText").and_then(Value::as_str).unwrap_or("");
            recommender::record_event(&state, item_id, item_kind, source_id, event_type, value, meta_text)?
        }
        "/recommend/impressions" => {
            let items: Vec<(String, String)> = payload
                .get("items")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| {
                            let id = v.get("id").and_then(Value::as_str)?.trim();
                            if id.is_empty() {
                                return None;
                            }
                            let sid = v.get("sourceId").and_then(Value::as_str).unwrap_or("").trim();
                            Some((id.to_string(), sid.to_string()))
                        })
                        .collect()
                })
                .unwrap_or_default();
            stream_ranker::record_impressions(&state, &items)?
        }
        "/recommend/daily-briefing" => {
            let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
            let use_ai = payload.get("useAi").and_then(Value::as_bool).unwrap_or(false);
            let date = payload
                .get("date")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let defer = payload.get("deferTranslation").and_then(Value::as_bool).unwrap_or(false);
            state.rt.block_on(daily_briefing::load_briefing(&state, force, use_ai, date, !defer))?
        }
        "/recommend/briefing/mark-read" => {
            let ids: Vec<String> = payload
                .get("ids")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            let read = payload.get("read").and_then(Value::as_bool).unwrap_or(true);
            daily_briefing::mark_briefing_items_read(&state, &ids, read)?
        }
        "/recommend/briefing/replace-deep" => {
            let dismissed_id = payload.get("dismissedId").and_then(Value::as_str).unwrap_or("");
            let exclude_ids: Vec<String> = payload
                .get("excludeIds")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default();
            state
                .rt
                .block_on(daily_briefing::replace_briefing_deep_item(
                    &state,
                    dismissed_id,
                    &exclude_ids,
                    payload.get("issueDate").and_then(Value::as_str),
                ))?
        }
        "/recommend/briefing/video-assets" => {
            let date = payload
                .get("date")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
            state
                .rt
                .block_on(briefing_video::prewarm_briefing_assets(&state, date, force))?
        }
        "/recommend/briefing/video-state" => {
            let date = payload
                .get("date")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            briefing_video::get_briefing_video_state(&state, date)?
        }
        "/recommend/briefing/video-start" => {
            briefing_video::start_briefing_video(&state, payload)?
        }
        "/recommend/briefing/video-export-cover" => {
            briefing_video::export_briefing_cover(&payload)?
        }
        "/recommend/briefing/export-audio" => {
            state
                .rt
                .block_on(briefing_audio_export::export_briefing_audio(&state, &payload))?
        }

        // ── Personal Learning Assistant (Personas, Layered Memory & Heartbeat) ─
        "/assistant/state" => crate::learning_assistant::get_state(&state)?,
        "/assistant/highlight-source" => crate::learning_assistant::highlight_source(&state, &payload)?,
        "/assistant/related-passage" => crate::learning_assistant::related_passage(&state, &payload)?,
        "/assistant/next-step" => crate::learning_assistant::get_next_step(&state)?,
        "/assistant/next-step/action" => {
            crate::learning_assistant::record_next_step_action(&state, &payload)?
        }
        "/assistant/update-config" => crate::learning_assistant::update_config(&state, &payload)?,
        "/assistant/mark-seen" => crate::learning_assistant::mark_seen(&state)?,
        "/assistant/ask" => state
            .rt
            .block_on(crate::learning_assistant::ask_assistant(&state, &payload))?,
        "/assistant/enrich-refs" => state
            .rt
            .block_on(crate::learning_assistant::enrich_external_refs(&state, &payload))?,
        "/assistant/search-sessions" => crate::learning_assistant::search_sessions(&state, &payload)?,
        "/assistant/session" => crate::learning_assistant::switch_session(&state, &payload)?,
        "/assistant/clear" => crate::learning_assistant::clear_chat(&state)?,
        "/assistant/append-turn" => crate::learning_assistant::append_turn(&state, &payload)?,
        "/assistant/rewind" => {
            let keep = payload
                .get("keepCount")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            crate::learning_assistant::rewind_chat(&state, keep)?
        }
        "/assistant/heartbeat" => state
            .rt
            .block_on(crate::learning_assistant::run_heartbeat(&state, &payload))?,
        "/assistant/upload-avatar" => crate::learning_assistant::upload_avatar(&state, &payload)?,
        "/assistant/memory-files" => crate::learning_assistant::get_memory_files(&state)?,
        "/assistant/refresh-profile" => state
            .rt
            .block_on(crate::learning_assistant::refresh_user_profile(&state, &payload))?,

        // ── X (Twitter) Bookmarks Sync, Tombstones, Native GraphQL & OAuth 2.0 ─
        "/x/status" => x_bookmarks::get_x_bookmarks_status(&state)?,
        "/x/settings/save" => {
            let saved = x_bookmarks::save_x_sync_settings(&state, &payload)?;
            json!({ "ok": true, "settings": saved })
        }
        "/x/folders" => json!({ "folders": x_bookmarks::list_x_folders(&state)? }),
        "/x/tombstones" => {
            let limit = payload.get("limit").and_then(Value::as_i64).unwrap_or(200);
            json!({ "tombstones": x_bookmarks::list_tombstones(&state, limit)? })
        }
        "/x/tombstone/restore" => {
            let tid = payload
                .get("tweetId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 tweetId"))?;
            x_bookmarks::restore_tombstone(&state, tid)?;
            json!({ "ok": true })
        }
        "/x/pending-unbookmark/cancel" => {
            let tid = payload
                .get("tweetId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 tweetId"))?;
            x_bookmarks::cancel_pending_unbookmark(&state, tid)?;
            json!({ "ok": true })
        }
        "/x/delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少书签 id"))?;
            let also_remote = payload
                .get("alsoUnbookmarkRemote")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            state
                .rt
                .block_on(x_sync_sources::delete_and_maybe_unbookmark(&state, id, also_remote))?
        }
        "/x/sync/native" => {
            let max_pages = payload.get("maxPages").and_then(Value::as_u64).unwrap_or(2) as usize;
            state
                .rt
                .block_on(x_sync_sources::sync_via_native_x(&state, max_pages))?
        }
        "/x/import/json" => {
            if let Some(json_text) = payload.get("jsonText").and_then(Value::as_str) {
                let raw: Value = serde_json::from_str(json_text)
                    .map_err(|e| anyhow!("JSON 解析失败：{e}"))?;
                let items = x_bookmarks::parse_bookmarks_json(&raw, "json_import");
                if items.is_empty() {
                    return Err(anyhow!(
                        "未在 JSON 中识别出可导入的 X 书签（支持 Clipper / twitter-web-exporter / xarchive / qiaomu-x-helper 格式）"
                    ));
                }
                let mut res = x_bookmarks::ingest_bookmarks(&state, &items, "json_import", None)?;
                if let Some(obj) = res.as_object_mut() {
                    obj.insert("parsed".into(), json!(items.len()));
                }
                res
            } else {
                let file_path = payload
                    .get("filePath")
                    .and_then(Value::as_str)
                    .ok_or_else(|| anyhow!("缺少 JSON 文件路径或内容"))?;
                x_sync_sources::import_bookmarks_from_json_file(&state, file_path)?
            }
        }
        "/x/oauth/start" => {
            let client_id = payload
                .get("clientId")
                .and_then(Value::as_str)
                .unwrap_or("");
            x_sync_sources::start_x_oauth_pkce(std::sync::Arc::clone(&state), client_id)?
        }
        "/x/oauth/status" => x_sync_sources::get_oauth_flow_status(),
        "/x/oauth/disconnect" => {
            x_sync_sources::disconnect_x_oauth(&state)?;
            json!({ "ok": true })
        }
        "/x/sync/api" => {
            let max_pages = payload.get("maxPages").and_then(Value::as_u64).unwrap_or(2) as usize;
            state
                .rt
                .block_on(x_sync_sources::sync_via_x_api_v2(&state, max_pages))?
        }
        "/x/enrich-link" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少书签 id"))?;
            state
                .rt
                .block_on(x_sync_sources::enrich_x_bookmark_external_link(&state, id))?
        }

        // ── Social (X / Weibo / Bluesky / Jike / Zhihu / Reddit) ─────────────
        "/social/config" => social::get_social_config(&state),
        "/social/config/save" => social::save_social_config(&state, &payload)?,
        "/social/reset-circuit" => social::reset_x_circuit(&state),
        "/social/capture-cookie" => {
            let platform = payload
                .get("platform")
                .and_then(Value::as_str)
                .unwrap_or("x");
            let token = payload.get("token").and_then(Value::as_str);
            let manual = payload
                .get("manual")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let session = payload.get("nativeSession").and_then(Value::as_u64);
            social::capture_webview_cookie(&state, platform, token, manual, session)?
        }
        "/social/logout-cookie" => {
            let platform = payload
                .get("platform")
                .and_then(Value::as_str)
                .unwrap_or("x");
            social::logout_platform_cookie(&state, platform)?
        }
        "/social/pinterest-search" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let kind = payload.get("kind").and_then(Value::as_str).unwrap_or("pins");
            let bookmark = payload.get("bookmark").and_then(Value::as_str);
            let page_size = payload
                .get("pageSize")
                .and_then(Value::as_u64)
                .unwrap_or(24) as usize;
            state.rt.block_on(crate::pinterest::search_pinterest(
                &state, query, kind, bookmark, page_size,
            ))?
        }
        "/social/pinterest-session" => {
            use crate::wk_cookies as wk;
            let supported = wk::supports_native_cookie_capture();
            let active = payload.get("nativeSession").and_then(Value::as_u64)
                .and_then(|session| wk::with_native_login_session(session, || {
                    wk::native_login_last_error().is_some()
                }));
            json!({
                "supported": supported,
                "hasSession": supported && wk::has_pinterest_session(&wk::read_all_wk_cookies()),
                "windowOpen": active.is_some(),
                "loadFailed": active.unwrap_or(false),
            })
        }
        "/social/clear-webview" => {
            let platform = payload
                .get("platform")
                .and_then(Value::as_str)
                .unwrap_or("x");
            let cleared = crate::wk_cookies::clear_platform_wk_cookies(platform);
            json!({ "ok": cleared >= 0, "clearedCookies": cleared.max(0) })
        }
        "/social/open-native-login" => {
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let title = payload
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("登录账号");
            if !(url.starts_with("https://") || url.starts_with("http://")) {
                return Err(anyhow!("无效的登录链接"));
            }
            let session = crate::wk_cookies::open_native_login_window(url, title);
            json!({ "ok": session.is_some(), "nativeSession": session })
        }
        "/social/close-native-login" => {
            let session = payload.get("nativeSession").and_then(Value::as_u64);
            crate::wk_cookies::close_native_login_window(session);
            json!({ "ok": true })
        }
        "/social/test" => {
            let platform = payload
                .get("platform")
                .and_then(Value::as_str)
                .unwrap_or("weibo");
            state
                .rt
                .block_on(social::test_social_connection(&state, platform))?
        }
        "/wechat/circuit-status" => {
            let (remaining, _) = crate::wechat_mp::wechat_circuit_status();
            json!({ "remainingSecs": remaining })
        }
        "/wechat/search" => {
            let keyword = payload
                .get("keyword")
                .and_then(Value::as_str)
                .unwrap_or("");
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(5);
            let (accounts, cached, remain_money, source) = state
                .rt
                .block_on(crate::wechat_mp::search_wechat_accounts(&state, keyword, limit))?;
            json!({
                "accounts": accounts,
                "cached": cached,
                "remainMoney": remain_money,
                "source": source,
            })
        }
        "/wechat/search-articles" => {
            let keyword = payload
                .get("keyword")
                .and_then(Value::as_str)
                .unwrap_or("");
            let (articles, cached, remain_money) = state
                .rt
                .block_on(crate::wechat_mp::search_wechat_articles(&state, keyword))?;
            json!({
                "articles": articles,
                "cached": cached,
                "remainMoney": remain_money,
            })
        }
        "/wechat/subscribe-by-name" => {
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少公众号名称"))?;
            let biz = payload.get("biz").and_then(Value::as_str);
            let ghid = payload.get("ghid").and_then(Value::as_str);
            let avatar = payload.get("avatar").and_then(Value::as_str);
            let group = payload.get("group").and_then(Value::as_str);
            let (feed, count) = state.rt.block_on(crate::wechat_mp::subscribe_wechat_by_name(
                &state, name, biz, ghid, avatar, group,
            ))?;
            let personal_feeds = state.rss_db.lock().list_personal_feeds()?;
            json!({
                "feed": feed,
                "count": count,
                "personalFeeds": personal_feeds,
            })
        }
        "/social/search" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let platform = payload.get("platform").and_then(Value::as_str);
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n as usize);
            state
                .rt
                .block_on(social::search_people(&state, query, platform, limit))?
        }
        "/social/starter-packs" => crate::social_discover::list_starter_packs(&state),
        "/social/search-content" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let platform = payload.get("platform").and_then(Value::as_str).unwrap_or("all");
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(16) as usize;
            state.rt.block_on(
                crate::social_discover::search_platform_content(&state, platform, query, limit),
            )?
        }
        "/social/readwise-leaderboard" => {
            let mode = payload.get("mode").and_then(Value::as_str).unwrap_or("threads");
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(60) as usize;
            let refresh = payload.get("refresh").and_then(Value::as_bool).unwrap_or(false);
            state
                .rt
                .block_on(social::list_readwise_leaderboard(&state, mode, query, limit, refresh))?
        }
        "/social/jike-following" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let refresh = payload.get("refresh").and_then(Value::as_bool).unwrap_or(false);
            state
                .rt
                .block_on(social::list_jike_following(&state, query, refresh))?
        }
        "/social/jike-video" => {
            let input = payload
                .get("input")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 input"))?;
            let post_type = payload.get("postType").and_then(Value::as_str);
            state
                .rt
                .block_on(social::resolve_jike_video_for_post(&state, input, post_type))?
        }
        "/social/weibo-following" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let refresh = payload.get("refresh").and_then(Value::as_bool).unwrap_or(false);
            state
                .rt
                .block_on(crate::weibo::list_weibo_following(&state, query, refresh))?
        }
        "/social/weibo-video" => {
            let input = payload
                .get("input")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 input"))?;
            state
                .rt
                .block_on(crate::weibo::resolve_weibo_video_for_post(&state, input))?
        }
        "/social/zhihu-following" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let refresh = payload.get("refresh").and_then(Value::as_bool).unwrap_or(false);
            state
                .rt
                .block_on(crate::zhihu::list_zhihu_following(&state, query, refresh))?
        }
        "/social/reddit-following" => {
            let query = payload.get("query").and_then(Value::as_str).unwrap_or("");
            let refresh = payload.get("refresh").and_then(Value::as_bool).unwrap_or(false);
            state
                .rt
                .block_on(social::list_reddit_following(&state, query, refresh))?
        }
        "/social/preview" => {
            let input = payload
                .get("input")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 input"))?;
            let title = payload.get("title").and_then(Value::as_str);
            state
                .rt
                .block_on(social::preview_social(&state, input, title))?
        }
        "/social/clip-url" => {
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 url"))?;
            state
                .rt
                .block_on(social::clip_single_url(&state, url))?
        }
        "/social/xhs-hydrate" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 id"))?;
            let existing = state
                .rss_read()
                .get_article(id)?
                .ok_or_else(|| anyhow!("文章不存在：{id}"))?;
            let hydrated = state
                .rt
                .block_on(crate::xiaohongshu::hydrate_xiaohongshu_article(&state, &existing))?;
            json!({ "article": hydrated })
        }
        "/social/weibo-hydrate" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少文章 id"))?;
            let db_existing = state.rss_read().get_article(id)?;
            let (existing, is_preview) = match db_existing {
                Some(a) => (a, false),
                None => match state.get_preview_article(id) {
                    Some(a) => (a, true),
                    None => return Err(anyhow!("文章不存在：{id}")),
                },
            };
            let (hydrated, expanded) = state
                .rt
                .block_on(crate::weibo::hydrate_weibo_article(&state, &existing, true))?;
            if is_preview {
                state.cache_preview_article(hydrated.clone());
            }
            json!({ "article": hydrated, "expanded": expanded })
        }
        "/social/subscribe" => {
            let input = payload
                .get("input")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 input"))?;
            let title = payload.get("title").and_then(Value::as_str);
            let group = payload.get("group").and_then(Value::as_str);
            let (feed, count) = state
                .rt
                .block_on(social::subscribe_social(&state, input, title, group))?;
            let feeds = state.rss_db.lock().list_personal_feeds()?;
            json!({ "feed": feed, "count": count, "personalFeeds": feeds })
        }
        "/social/refresh" => {
            let feed_id = payload.get("feedId").and_then(Value::as_str);
            state.rt.block_on(async {
                if let Some(fid) = feed_id.filter(|s| !s.is_empty()) {
                    let feed = state
                        .rss_db
                        .lock()
                        .get_personal_feed(fid)?
                        .ok_or_else(|| anyhow!("动态订阅源不存在：{fid}"))?;
                    let (count, added) = if feed.feed_kind == "social" {
                        social::refresh_social_feed(&state, &feed).await?
                    } else {
                        rss_api::refresh_personal_feed(&state, fid).await?
                    };
                    let feeds = state.rss_read().list_personal_feeds()?;
                    Ok::<Value, anyhow::Error>(json!({ "count": count, "added": added, "personalFeeds": feeds }))
                } else {
                    let (ok, items, added) = social::refresh_all_social_feeds(&state).await?;
                    let feeds = state.rss_read().list_personal_feeds()?;
                    Ok::<Value, anyhow::Error>(json!({ "feeds": ok, "items": items, "added": added, "personalFeeds": feeds }))
                }
            })?
        }

        // ── Hacker News Dual-Track Native Endpoints ──────────────────────────
        "/hn/stories" => {
            let topic = payload
                .get("topic")
                .and_then(Value::as_str)
                .unwrap_or("frontpage");
            let feed_id = payload
                .get("feedId")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(String::from)
                .unwrap_or_else(|| format!("hn-topic:{topic}"));
            let (label, _av, _site, mut articles, source_mode) = state
                .rt
                .block_on(hn::fetch_hn_topic_stories(&state, &feed_id, topic))?;
            let hydrated: Vec<crate::rss_db::RssArticle> = {
                let mut db = state.rss_db.lock();
                let _ = db.upsert_articles(&articles);
                articles
                    .drain(..)
                    .map(|a| db.get_article(&a.id).ok().flatten().unwrap_or(a))
                    .collect()
            };
            json!({
                "topic": topic,
                "label": label,
                "sourceMode": source_mode,
                "articles": hydrated,
            })
        }
        "/hn/discussion" => {
            let hn_id = payload
                .get("hnId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 hnId"))?;
            let force_refresh = payload
                .get("forceRefresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let bundle = state
                .rt
                .block_on(hn_discussion::get_hn_discussion(&state, hn_id, None, force_refresh))?;
            serde_json::to_value(bundle)?
        }
        "/hn/discussion/generate" => {
            let hn_id = payload
                .get("hnId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 hnId"))?;
            let force = payload
                .get("force")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let article_id = payload
                .get("articleId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            let stream_key = payload
                .get("streamKey")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            let bundle = state.rt.block_on(hn_discussion::generate_hn_discussion_summary(
                &state, hn_id, force, article_id, stream_key,
            ))?;
            serde_json::to_value(bundle)?
        }
        "/hn/comments/translate" => {
            let hn_id = payload
                .get("hnId")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("缺少 hnId"))?;
            let force = payload
                .get("force")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let bundle = state
                .rt
                .block_on(hn_discussion::translate_hn_comments(&state, hn_id, force))?;
            serde_json::to_value(bundle)?
        }

        // ── Cross-Modal Learning Stats & Analytics ───────────────────────────
        "/stats/heartbeat" => stats::record_heartbeat(&state, &payload)?,
        "/stats/overview" => {
            let range = payload
                .get("range")
                .and_then(Value::as_str)
                .unwrap_or("month");
            stats::get_stats_overview(&state, range)?
        }
        "/stats/portrait" => {
            let range = payload
                .get("range")
                .and_then(Value::as_str)
                .unwrap_or("month");
            let stream_key = payload.get("streamKey").and_then(Value::as_str);
            state
                .rt
                .block_on(stats::generate_portrait(&state, range, stream_key))?
        }

        _ => return Err(anyhow!("未知接口路由：{route}")),
    };

    Ok(serde_json::to_string(&result)?)
}

fn append_chat_turns(state: &SipState, payload: &Value) -> Result<Value> {
    let target_key = payload
        .get("targetKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let Some((scope, raw_id)) = target_key.split_once(':') else {
        return Err(anyhow!("无效的 targetKey：{target_key}"));
    };
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(anyhow!("targetKey 缺少目标 ID"));
    }
    let raw_turns = payload
        .get("turns")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("缺少 turns 数组"))?;
    if raw_turns.is_empty() {
        return Ok(json!({ "ok": true }));
    }

    match scope {
        "media" => {
            let ep_id = media::resolve_episode_id(state, id).unwrap_or_else(|_| id.to_string());
            let db = state.subcast.db.lock();
            let mut history: Vec<subcast_core::ai::ChatTurn> =
                subcast_core::db::get_blob(&db, &ep_id, "chat")?
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default();
            for item in raw_turns {
                let role = item.get("role").and_then(Value::as_str).unwrap_or("assistant");
                let content = item.get("content").and_then(Value::as_str).unwrap_or("");
                if content.trim().is_empty() {
                    continue;
                }
                let model = item
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                history.push(subcast_core::ai::ChatTurn {
                    role: role.to_string(),
                    content: content.to_string(),
                    model,
                });
            }
            if history.len() > 100 {
                let drain_n = history.len() - 100;
                history.drain(0..drain_n);
            }
            subcast_core::db::set_blob(&db, &ep_id, "chat", &serde_json::to_string(&history)?)?;
            Ok(json!({ "ok": true, "chat": history }))
        }
        "article" => {
            let mut persisted = state.rss_db.lock().get_article_chat(id);
            for item in raw_turns {
                let role = item.get("role").and_then(Value::as_str).unwrap_or("assistant");
                let content = item.get("content").and_then(Value::as_str).unwrap_or("");
                if content.trim().is_empty() {
                    continue;
                }
                let mut turn = json!({
                    "role": role,
                    "content": content,
                });
                if let Some(m) = item
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    turn["model"] = json!(m);
                }
                if let Some(ts) = item.get("createdAt").and_then(Value::as_i64) {
                    turn["createdAt"] = json!(ts);
                }
                persisted.push(turn);
            }
            if persisted.len() > 80 {
                let drain_n = persisted.len() - 80;
                persisted.drain(0..drain_n);
            }
            state.rss_db.lock().save_article_chat(id, &persisted)?;
            Ok(json!({ "ok": true, "chat": persisted }))
        }
        "book" => {
            let session_id_hint = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let now = chrono::Utc::now().timestamp_millis();
            let db = state.book_db.lock();
            let sessions = db.list_chats(id)?;
            let mut session = session_id_hint
                .and_then(|sid| sessions.iter().find(|s| s.id == sid).cloned())
                .or_else(|| sessions.into_iter().next())
                .unwrap_or_else(|| {
                    let first_text = raw_turns
                        .first()
                        .and_then(|v| v.get("content"))
                        .and_then(Value::as_str)
                        .unwrap_or("AI 伴读");
                    let title: String = first_text.chars().take(28).collect();
                    crate::book_db::BookChatSession {
                        id: format!("chat-{now}"),
                        book_id: id.to_string(),
                        title: if title.trim().is_empty() {
                            "AI 伴读".to_string()
                        } else {
                            title
                        },
                        turns: Vec::new(),
                        updated_at: now,
                    }
                });
            for item in raw_turns {
                let role = item.get("role").and_then(Value::as_str).unwrap_or("assistant");
                let content = item.get("content").and_then(Value::as_str).unwrap_or("");
                if content.trim().is_empty() {
                    continue;
                }
                let model = item
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string());
                let created_at = item
                    .get("createdAt")
                    .and_then(Value::as_i64)
                    .unwrap_or(now);
                session.turns.push(crate::book_db::BookChatTurn {
                    role: role.to_string(),
                    content: content.to_string(),
                    model,
                    source_quote: None,
                    source_label: None,
                    source_cfi: None,
                    source_page: None,
                    sources: Vec::new(),
                    interrupted: false,
                    created_at,
                });
            }
            session.updated_at = now;
            db.save_chat(&session)?;
            let updated_sessions = db.list_chats(id)?;
            Ok(json!({
                "ok": true,
                "session": session,
                "sessions": updated_sessions,
            }))
        }
        _ => Err(anyhow!("不支持的聊天目标类型：{scope}")),
    }
}

fn truncate_chat_turns(state: &SipState, payload: &Value) -> Result<Value> {
    let target_key = payload
        .get("targetKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let Some((scope, raw_id)) = target_key.split_once(':') else {
        return Err(anyhow!("无效的 targetKey：{target_key}"));
    };
    let id = raw_id.trim();
    if id.is_empty() {
        return Err(anyhow!("targetKey 缺少目标 ID"));
    }
    let keep_count = payload
        .get("keepCount")
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;

    match scope {
        "media" => {
            let ep_id = media::resolve_episode_id(state, id).unwrap_or_else(|_| id.to_string());
            let db = state.subcast.db.lock();
            let mut history: Vec<subcast_core::ai::ChatTurn> =
                subcast_core::db::get_blob(&db, &ep_id, "chat")?
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default();
            history.truncate(keep_count);
            subcast_core::db::set_blob(&db, &ep_id, "chat", &serde_json::to_string(&history)?)?;
            Ok(json!({ "ok": true, "chat": history }))
        }
        "article" => {
            let mut persisted = state.rss_db.lock().get_article_chat(id);
            persisted.truncate(keep_count);
            state.rss_db.lock().save_article_chat(id, &persisted)?;
            Ok(json!({ "ok": true, "chat": persisted }))
        }
        "book" => {
            let session_id_hint = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let now = chrono::Utc::now().timestamp_millis();
            let db = state.book_db.lock();
            let sessions = db.list_chats(id)?;
            let Some(mut session) = session_id_hint
                .and_then(|sid| sessions.iter().find(|s| s.id == sid).cloned())
                .or_else(|| sessions.into_iter().next())
            else {
                return Ok(json!({ "ok": true, "chat": [] }));
            };
            session.turns.truncate(keep_count);
            session.updated_at = now;
            db.save_chat(&session)?;
            let updated_sessions = db.list_chats(id)?;
            Ok(json!({
                "ok": true,
                "sessionId": session.id,
                "chat": session.turns,
                "session": session,
                "sessions": updated_sessions,
            }))
        }
        _ => Err(anyhow!("不支持的聊天目标类型：{scope}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rss_db::{PersonalFeed, RssArticle};

    #[test]
    fn article_batch_read_only_marks_requested_items() -> Result<()> {
        let state = SipState::global()?;
        let ids = ["local:batch-hit", "local:batch-miss"];
        {
            let mut db = state.rss_db.lock();
            db.upsert_articles(&ids.map(|id| RssArticle {
                id: id.into(),
                source_id: "pf-batch-scope".into(),
                origin: "personal".into(),
                title: id.into(),
                ..Default::default()
            }))?;
            for id in ids {
                db.set_read(id, false)?;
            }
        }
        let batch = |payload: Value| -> Result<Value> {
            let raw = dispatch("/rss/articles/batch-read", &payload.to_string())?;
            Ok(serde_json::from_str(&raw)?)
        };
        assert_eq!(batch(json!({ "articleIds": [] }))?["count"], 0);
        assert_eq!(batch(json!({ "sourceIds": ["pf-batch-scope"] }))?["count"], 0);
        let subset = json!({ "articleIds": [ids[0], ids[0], "missing"] });
        assert_eq!(batch(subset.clone())?["count"], 1);
        assert_eq!(batch(subset)?["count"], 0);
        assert!(state.rss_read().get_article(ids[0])?.unwrap().is_read);
        assert!(!state.rss_read().get_article(ids[1])?.unwrap().is_read);
        Ok(())
    }

    #[test]
    fn article_prefetch_preserves_read_state_until_open() -> Result<()> {
        let state = SipState::global()?;
        let id = "local:prefetch-read-state";
        state.rss_db.lock().upsert_articles(&[RssArticle {
            id: id.into(),
            source_id: "pf-prefetch".into(),
            origin: "personal".into(),
            title: "预取测试".into(),
            content_html: Some("<p>下一篇</p>".into()),
            ..Default::default()
        }])?;
        state.rss_db.lock().set_read(id, false)?;
        let read_status = |payload: Value| -> Result<bool> {
            let raw = dispatch("/rss/article", &payload.to_string())?;
            let parsed: Value = serde_json::from_str(&raw)?;
            let stored = state.rss_read().get_article(id)?.unwrap().is_read;
            assert_eq!(parsed["article"]["isRead"], stored);
            Ok(stored)
        };
        assert!(!read_status(json!({ "id": id, "markRead": false }))?);
        assert!(read_status(json!({ "id": id }))?);
        assert!(read_status(json!({ "id": id, "markRead": false }))?);
        Ok(())
    }

    #[test]
    fn opening_short_personal_article_never_blocks_on_remote_feed_refresh() -> Result<()> {
        let state = SipState::global()?;
        {
            let mut db = state.rss_db.lock();
            db.upsert_personal_feed(&PersonalFeed {
                id: "pf-short-nonblock".into(),
                title: "Short Linkblog".into(),
                url: "http://127.0.0.1:9/unreachable-feed.xml".into(),
                ..Default::default()
            })?;
            db.upsert_articles(&[RssArticle {
                id: "art-short-nonblock-1".into(),
                source_id: "pf-short-nonblock".into(),
                source_name: "Short Linkblog".into(),
                origin: "personal".into(),
                title: "Quick status post".into(),
                summary: "A concise 40-char microblog post.".into(),
                link: "http://127.0.0.1:9/post-1".into(),
                published_ts: 1_700_000_100_000,
                content_html: Some("<p>A concise 40-char microblog post.</p>".into()),
                ..Default::default()
            }])?;
        }

        let started = std::time::Instant::now();
        let raw = dispatch("/rss/article", r#"{"id":"art-short-nonblock-1"}"#)?;
        let elapsed = started.elapsed();
        let parsed: Value = serde_json::from_str(&raw)?;

        assert_eq!(parsed["article"]["id"].as_str(), Some("art-short-nonblock-1"));
        assert_eq!(parsed["article"]["isRead"].as_bool(), Some(true));
        assert!(
            elapsed < std::time::Duration::from_millis(120),
            "expected instant local open (<120ms), took {elapsed:?}"
        );
        Ok(())
    }
}
