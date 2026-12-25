//! [INPUT]: schema 解析订阅。db 维护书源。wk_cookies 识别当前登录窗口。
//! [OUTPUT]: 导入、检查、启停、删除书源。只接受本次同源 HTTPS 验证。
//! [POS]: 提供书源设置页调用的原生接口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

/// Lists all imported sources + tier counts summary.
pub fn rpc_list_sources(state: &SipState) -> Result<Value> {
    let sources = db::list_sources(&state.book_db.lock())?;
    let mut fast = 0usize;
    let mut stable = 0usize;
    let mut verify = 0usize;
    let mut muted = 0usize;
    for s in &sources {
        match s.health_tier.as_str() {
            "fast" => fast += 1,
            "stable" => stable += 1,
            "verify" => verify += 1,
            _ => muted += 1,
        }
    }
    let items: Vec<Value> = sources
        .iter()
        .map(|s| {
            json!({
                "sourceUrl": s.source_url,
                "name": s.name,
                "group": s.source_group,
                "subscriptionUrl": s.subscription_url,
                "enabled": s.enabled,
                "concurrentRate": s.concurrent_rate,
                "hasExplore": s.has_explore,
                "hasJs": s.has_js,
                "needsVerify": s.needs_verify,
                "healthTier": s.health_tier,
                "healthScore": s.health_score,
                "avgLatencyMs": s.avg_latency_ms,
                "consecutiveFailures": s.consecutive_failures,
                "lastOkAt": s.last_ok_at,
                "lastErrMsg": s.last_err_msg,
            })
        })
        .collect();
    Ok(json!({
        "sources": items,
        "summary": {
            "total": sources.len(),
            "fast": fast,
            "stable": stable,
            "verify": verify,
            "muted": muted,
        }
    }))
}

pub async fn rpc_import_sources(state: &SipState, payload: &Value) -> Result<Value> {
    let mode = payload.get("mode").and_then(Value::as_str).unwrap_or("import");
    let raw_json = if let Some(txt) = payload.get("json").and_then(Value::as_str) {
        txt.to_string()
    } else if let Some(path) = payload.get("path").and_then(Value::as_str) {
        let p = crate::desktop_files::local_path(path)?;
        std::fs::read_to_string(&p).map_err(|e| anyhow!("读取文件失败：{e}"))?
    } else if let Some(url) = payload.get("url").and_then(Value::as_str) {
        net::fetch_subscription_text(url).await?
    } else {
        return Err(anyhow!("请提供书源 JSON、本地文件或订阅链接"));
    };

    let (parsed, skipped) = parse_sources_json(&raw_json)?;
    if mode == "preview" {
        let explore_count = parsed.iter().filter(|s| s.has_explore()).count();
        let js_count = parsed.iter().filter(|s| s.has_js()).count();
        let verify_count = parsed.iter().filter(|s| s.needs_verify_hint()).count();
        let existing_urls: HashSet<String> = db::list_sources(&state.book_db.lock())?
            .into_iter()
            .map(|s| s.source_url)
            .collect();
        let new_count = parsed
            .iter()
            .filter(|s| !existing_urls.contains(&s.book_source_url))
            .count();
        let groups: Vec<String> = parsed
            .iter()
            .filter_map(|s| s.book_source_group.as_deref())
            .map(str::trim)
            .filter(|g| !g.is_empty())
            .collect::<HashSet<_>>()
            .into_iter()
            .map(String::from)
            .collect();
        return Ok(json!({
            "preview": true,
            "total": parsed.len(),
            "newCount": new_count,
            "updateCount": parsed.len().saturating_sub(new_count),
            "skipped": skipped,
            "exploreCount": explore_count,
            "jsCount": js_count,
            "verifyCount": verify_count,
            "groups": groups,
            "rawJson": raw_json,
        }));
    }

    let sub_url = payload.get("url").and_then(Value::as_str).unwrap_or("").trim();
    let (added, updated) = db::upsert_sources(&state.book_db.lock(), &parsed, sub_url)?;
    let list = rpc_list_sources(state)?;
    Ok(json!({
        "added": added,
        "updated": updated,
        "skipped": skipped,
        "sources": list["sources"],
        "summary": list["summary"],
    }))
}

pub fn rpc_sniff_json(payload: &Value) -> Value {
    let raw = payload.get("text").and_then(Value::as_str).unwrap_or("");
    json!({ "isLegadoSource": sniff_is_legado_source_json(raw) })
}

pub fn rpc_toggle_source(state: &SipState, payload: &Value) -> Result<Value> {
    let url = payload
        .get("sourceUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 sourceUrl"))?;
    let enabled = payload.get("enabled").and_then(Value::as_bool).unwrap_or(true);
    db::set_source_enabled(&state.book_db.lock(), url, enabled)?;
    rpc_list_sources(state)
}

pub fn rpc_delete_source(state: &SipState, payload: &Value) -> Result<Value> {
    let url = payload
        .get("sourceUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 sourceUrl"))?;
    db::delete_source(&state.book_db.lock(), url)?;
    rpc_list_sources(state)
}

pub async fn rpc_health_check(state: &SipState, payload: &Value) -> Result<Value> {
    let target_url = payload
        .get("sourceUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let rows = db::list_sources(&state.book_db.lock())?;
    let targets: Vec<_> = rows
        .into_iter()
        .filter(|r| match target_url {
            Some(u) => r.source_url == u.trim_end_matches('/'),
            None => r.enabled,
        })
        .collect();

    let sem = Arc::new(Semaphore::new(6));
    let mut join_set = tokio::task::JoinSet::new();
    let global_state = SipState::global()?;
    for row in targets {
        let Some(src) = row.parsed() else {
            continue;
        };
        let sem_c = Arc::clone(&sem);
        let st_c = Arc::clone(&global_state);
        let source_url = row.source_url.clone();
        join_set.spawn(async move {
            let _permit = sem_c.acquire().await.ok();
            let opt = schema::UrlOption {
                method: "GET".to_string(),
                ..Default::default()
            };
            let origin = src.origin();
            let fut = fetch_legado_url(
                &st_c,
                &origin,
                src.concurrent_rate.as_deref().unwrap_or(""),
                src.header.as_deref(),
                &src.book_source_url,
                &opt,
                ExecutionIntent::InteractiveUser,
            );
            match tokio::time::timeout(std::time::Duration::from_secs(6), fut).await {
                Ok(Ok((_, _, ms))) => {
                    let _ = db::update_source_health(&st_c.book_db.lock(), &source_url, true, Some(ms), false, "");
                    json!({ "sourceUrl": source_url, "ok": true, "latencyMs": ms })
                }
                Ok(Err(SourceError::NeedsVerification(msg))) => {
                    let _ = db::update_source_health(&st_c.book_db.lock(), &source_url, false, None, true, &msg);
                    json!({ "sourceUrl": source_url, "ok": false, "needsVerify": true, "error": msg })
                }
                Ok(Err(err)) => {
                    let _ = db::update_source_health(
                        &st_c.book_db.lock(),
                        &source_url,
                        false,
                        None,
                        false,
                        &err.to_string(),
                    );
                    json!({ "sourceUrl": source_url, "ok": false, "error": err.to_string() })
                }
                Err(_) => {
                    let _ = db::update_source_health(
                        &st_c.book_db.lock(),
                        &source_url,
                        false,
                        None,
                        false,
                        "连接超时",
                    );
                    json!({ "sourceUrl": source_url, "ok": false, "error": "连接超时" })
                }
            }
        });
    }
    let mut results = Vec::new();
    while let Some(joined) = join_set.join_next().await {
        if let Ok(v) = joined {
            results.push(v);
        }
    }
    let list = rpc_list_sources(state)?;
    Ok(json!({
        "results": results,
        "sources": list["sources"],
        "summary": list["summary"],
    }))
}

// -- 登录窗口由多种平台共用。只有发起验证的书源能读取本轮结果。 --
static LOGIN: parking_lot::Mutex<Option<(String, u64)>> = parking_lot::Mutex::new(None);

pub(super) fn login_target(src: &LegadoBookSource) -> Result<reqwest::Url> {
    let target = src
        .login_url
        .as_deref()
        .filter(|s| s.starts_with("http"))
        .unwrap_or(&src.book_source_url);
    let url = net::validate_safe_url(target)?;
    anyhow::ensure!(
        url.scheme() == "https" && transport::same_origin(&src.book_source_url, &url),
        "请使用书源同站点的 HTTPS 登录页"
    );
    Ok(url)
}

pub async fn rpc_verify_open(state: &SipState, payload: &Value) -> Result<Value> {
    let source_url = payload
        .get("sourceUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 sourceUrl"))?;
    let row = db::get_source(&state.book_db.lock(), source_url)?.ok_or_else(|| anyhow!("书源不存在"))?;
    let src = row.parsed().ok_or_else(|| anyhow!("书源规则解析失败"))?;
    let target = login_target(&src)?;
    transport::client_for(&target).await?;
    let title = format!("{} · 站点验证与登录", target.host_str().unwrap_or_default());
    let mut login = LOGIN.lock();
    let opened = crate::wk_cookies::open_native_login_window(target.as_str(), &title);
    *login = opened.map(|id| (source_url.to_owned(), id));
    Ok(json!({ "opened": opened.is_some(), "url": target.as_str(), "name": src.book_source_name }))
}

fn complete_login(state: &SipState, source_url: &str) -> Result<usize> {
    let row = db::get_source(&state.book_db.lock(), source_url)?.ok_or_else(|| anyhow!("书源不存在"))?;
    let src = row.parsed().ok_or_else(|| anyhow!("书源规则解析失败"))?;
    let target = login_target(&src)?;
    let origin = src.origin();
    let host = target.host_str().ok_or_else(|| anyhow!("缺少书源域名"))?;
    let mut login = LOGIN.lock();
    let id = login
        .as_ref()
        .filter(|(url, _)| url == source_url)
        .map(|(_, id)| *id)
        .ok_or_else(|| anyhow!("请先打开此书源的登录页"))?;
    let cookies = crate::wk_cookies::with_native_login_session(id, crate::wk_cookies::read_all_wk_cookies)
        .ok_or_else(|| anyhow!("书源登录窗口已关闭或切换"))?;
    *login = None;
    crate::wk_cookies::close_native_login_window(Some(id));
    drop(login);

    let mut synced = 0;
    let db_g = state.book_db.lock();
    db::clear_cookies(&db_g, &origin)?;
    for c in cookies {
        if c.domain.trim_start_matches('.').eq_ignore_ascii_case(host) {
            db::save_cookie_pair(&db_g, &origin, host, &c.path, &c.name, &c.value, c.expires)?;
            synced += 1;
        }
    }
    Ok(synced)
}

pub async fn rpc_verify_complete(state: &SipState, payload: &Value) -> Result<Value> {
    let source_url = payload
        .get("sourceUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 sourceUrl"))?;
    let synced = complete_login(state, source_url)?;
    let check = rpc_health_check(state, &json!({ "sourceUrl": source_url })).await?;
    Ok(json!({
        "syncedCookies": synced,
        "check": check["results"],
        "sources": check["sources"],
        "summary": check["summary"],
    }))
}
