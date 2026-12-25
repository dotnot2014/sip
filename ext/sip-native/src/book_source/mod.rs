//! [INPUT]: schema 解析规则。net 按源请求。rule_engine 提取书目。
//! [OUTPUT]: 为 router 及 book_server 导出书源接口。按书名与作者合并搜索结果。
//! [POS]: 连接搜索与发现。将设置、加书和阅读交给各自的子模块。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

mod catalog;
mod reading;
mod sources;
#[cfg(test)]
mod tests;
pub use catalog::rpc_add_book;
pub use reading::*;
pub use sources::*;
pub mod db;
pub mod js_sandbox;
pub mod net;
pub mod rule_engine;
pub mod schema;
pub mod solidify;
pub(crate) mod transport;

pub use db::SerialBookMeta;

use crate::book_db::{BookItem, sha256_bytes};
use crate::book_source::js_sandbox::JsExecEnv;
use crate::book_source::net::{
    ExecutionIntent, SourceError, encode_query_with_charset, fetch_legado_url, resolve_url,
};
use crate::book_source::rule_engine::{
    EvalContext, EvalPayload, eval_rule_html, eval_rule_list, eval_rule_string,
};
use crate::book_source::schema::{
    LegadoBookSource, parse_explore_url, parse_sources_json, parse_url_option, sniff_is_legado_source_json,
};
use crate::state::SipState;
use anyhow::{Result, anyhow};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tokio::sync::Semaphore;

const MAX_TOC_PAGES: usize = 120;
const MAX_CONTENT_PAGES: usize = 15;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchCandidateItem {
    pub source_url: String,
    pub source_name: String,
    pub book_url: String,
    pub name: String,
    pub author: String,
    pub cover_url: String,
    pub intro: String,
    pub kind: String,
    pub last_chapter: String,
    pub word_count: String,
    pub latency_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AggregatedSearchGroup {
    pub key: String,
    pub title: String,
    pub author: String,
    pub cover_url: String,
    pub intro: String,
    pub kind: String,
    pub last_chapter: String,
    pub word_count: String,
    pub best_latency_ms: i64,
    pub in_library_book_id: Option<String>,
    pub sources: Vec<SearchCandidateItem>,
}

fn norm_book_key(title: &str, author: &str) -> String {
    let clean = |s: &str| {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(|c| c.to_lowercase())
            .collect::<String>()
    };
    format!("{}::{}", clean(title), clean(author))
}

fn resolve_search_url_template(
    state: &SipState,
    src: &LegadoBookSource,
    key: &str,
    page: i64,
) -> Option<(String, schema::UrlOption)> {
    let raw = src.search_url.as_deref()?.trim();
    if raw.is_empty() {
        return None;
    }
    let resolved_raw = if raw.starts_with("@js:") || raw.starts_with("<js>") {
        let code = if let Some(rest) = raw.strip_prefix("@js:") {
            rest.trim()
        } else {
            let after = raw.strip_prefix("<js>").unwrap_or(raw);
            after.split("</js>").next().unwrap_or(after).trim()
        };
        let js_env = js_env_for(state, src, ExecutionIntent::InteractiveUser);
        let mut ctx = EvalContext {
            base_url: src.book_source_url.clone(),
            key: key.to_string(),
            page,
            book_origin: src.origin(),
            ..Default::default()
        };
        let js_out = js_sandbox::eval_js(&js_env, code, "", "", &mut ctx).ok()?;
        let trimmed = js_out.trim();
        if trimmed.is_empty() {
            return None;
        }
        trimmed.to_string()
    } else {
        raw.to_string()
    };
    let (url_tpl, mut opt) = parse_url_option(&resolved_raw);
    let encoded_key = encode_query_with_charset(key, opt.charset.as_deref());
    let replaced_url = resolve_url(
        &src.book_source_url,
        &url_tpl
            .replace("{{key}}", &encoded_key)
            .replace("{{page}}", &page.to_string()),
    );
    if let Some(ref b) = opt.body {
        opt.body = Some(
            b.replace("{{key}}", &encoded_key)
                .replace("{{page}}", &page.to_string()),
        );
    }
    Some((replaced_url, opt))
}

fn js_env_for(state: &SipState, src: &LegadoBookSource, intent: ExecutionIntent) -> JsExecEnv {
    JsExecEnv::from_state(
        state,
        &src.book_source_url,
        &src.origin(),
        src.concurrent_rate.as_deref().unwrap_or(""),
        src.header.clone(),
        intent,
    )
}

fn parse_book_list_items(
    src: &LegadoBookSource,
    rule: &schema::RuleBookList,
    html: &str,
    final_url: &str,
    key: &str,
    page: i64,
    latency_ms: i64,
    js_env: Option<&JsExecEnv>,
) -> Vec<SearchCandidateItem> {
    let Some(list_rule) = rule.book_list.as_deref().filter(|s| !s.trim().is_empty()) else {
        return Vec::new();
    };
    let payload = EvalPayload::from_source(html);
    let mut ctx = EvalContext {
        base_url: final_url.to_string(),
        key: key.to_string(),
        page,
        book_origin: src.origin(),
        ..Default::default()
    };
    let items = eval_rule_list(&payload, list_rule, &mut ctx, js_env);
    let mut out = Vec::new();
    for item in items.into_iter().take(30) {
        let name = rule
            .name
            .as_deref()
            .map(|r| eval_rule_string(&item, r, &mut ctx, js_env, false))
            .unwrap_or_default()
            .trim()
            .to_string();
        let book_url = rule
            .book_url
            .as_deref()
            .map(|r| eval_rule_string(&item, r, &mut ctx, js_env, true))
            .unwrap_or_default()
            .trim()
            .to_string();
        if name.is_empty() || book_url.is_empty() {
            continue;
        }
        let author = rule
            .author
            .as_deref()
            .map(|r| eval_rule_string(&item, r, &mut ctx, js_env, false))
            .unwrap_or_default()
            .trim()
            .to_string();
        let cover_url = rule
            .cover_url
            .as_deref()
            .map(|r| eval_rule_string(&item, r, &mut ctx, js_env, true))
            .unwrap_or_default()
            .trim()
            .to_string();
        let intro = rule
            .intro
            .as_deref()
            .map(|r| eval_rule_string(&item, r, &mut ctx, js_env, false))
            .unwrap_or_default()
            .trim()
            .to_string();
        let kind = rule
            .kind
            .as_deref()
            .map(|r| eval_rule_string(&item, r, &mut ctx, js_env, false))
            .unwrap_or_default()
            .trim()
            .to_string();
        let last_chapter = rule
            .last_chapter
            .as_deref()
            .map(|r| eval_rule_string(&item, r, &mut ctx, js_env, false))
            .unwrap_or_default()
            .trim()
            .to_string();
        let word_count = rule
            .word_count
            .as_deref()
            .map(|r| eval_rule_string(&item, r, &mut ctx, js_env, false))
            .unwrap_or_default()
            .trim()
            .to_string();
        out.push(SearchCandidateItem {
            source_url: src.book_source_url.clone(),
            source_name: src.book_source_name.clone(),
            book_url,
            name,
            author,
            cover_url,
            intro,
            kind,
            last_chapter,
            word_count,
            latency_ms,
        });
    }
    out
}

pub async fn rpc_search(state: &SipState, payload: &Value) -> Result<Value> {
    let query = payload.get("query").and_then(Value::as_str).unwrap_or("").trim();
    if query.is_empty() {
        return Ok(json!({ "groups": [], "searchedSources": 0, "errors": [] }));
    }
    let max_sources = payload.get("limit").and_then(Value::as_u64).unwrap_or(8) as usize;
    let sources: Vec<LegadoBookSource> = db::list_sources(&state.book_db.lock())?
        .into_iter()
        .filter(|r| r.enabled && r.health_tier != "muted" && r.health_tier != "verify")
        .take(max_sources)
        .filter_map(|r| r.parsed())
        .collect();

    let searched_count = sources.len();
    let existing_books: HashMap<String, String> = state
        .book_db
        .lock()
        .list_books()
        .unwrap_or_default()
        .into_iter()
        .map(|b| (norm_book_key(&b.title, &b.author), b.id))
        .collect();

    let mut groups: HashMap<String, AggregatedSearchGroup> = HashMap::new();
    let mut errors = Vec::new();
    let mut handles = Vec::new();
    let sem = Arc::new(Semaphore::new(8));
    let mut join_set = tokio::task::JoinSet::new();
    let global_state = SipState::global()?;

    for src in sources {
        let Some(rule) = src.rule_search.clone() else {
            continue;
        };
        let q_owned = query.to_string();
        let sem_c = Arc::clone(&sem);
        let st_c = Arc::clone(&global_state);
        join_set.spawn(async move {
            let _permit = sem_c.acquire().await.ok();
            let st_res = Arc::clone(&st_c);
            let src_res = src.clone();
            let q_res = q_owned.clone();
            let resolved_url = tokio::time::timeout(
                std::time::Duration::from_secs(6),
                tokio::task::spawn_blocking(move || resolve_search_url_template(&st_res, &src_res, &q_res, 1)),
            )
            .await;
            let (url, opt) = match resolved_url {
                Ok(Ok(Some(pair))) => pair,
                Ok(Ok(None)) => return (None, None),
                Ok(Err(_)) => {
                    let _ = db::update_source_health(
                        &st_c.book_db.lock(),
                        &src.book_source_url,
                        false,
                        None,
                        false,
                        "搜索规则执行失败",
                    );
                    return (
                        None,
                        Some(json!({ "source": src.book_source_name, "error": "搜索规则执行失败" })),
                    );
                }
                Err(_) => {
                    let _ = db::update_source_health(
                        &st_c.book_db.lock(),
                        &src.book_source_url,
                        false,
                        None,
                        false,
                        "搜索超时",
                    );
                    return (
                        None,
                        Some(json!({ "source": src.book_source_name, "error": "搜索超时" })),
                    );
                }
            };
            let origin = src.origin();
            let fut = fetch_legado_url(
                &st_c,
                &origin,
                src.concurrent_rate.as_deref().unwrap_or(""),
                src.header.as_deref(),
                &url,
                &opt,
                ExecutionIntent::InteractiveUser,
            );
            match tokio::time::timeout(std::time::Duration::from_secs(6), fut).await {
                Ok(Ok((html, final_url, ms))) => {
                    let _ = db::update_source_health(
                        &st_c.book_db.lock(),
                        &src.book_source_url,
                        true,
                        Some(ms),
                        false,
                        "",
                    );
                    let js_env = JsExecEnv {
                        rt_handle: st_c.rt.handle().clone(),
                        state_ref: Some(Arc::clone(&st_c.book_db)),

                        source_origin: origin,
                        source_url: src.book_source_url.clone(),
                        concurrent_rate: src.concurrent_rate.clone().unwrap_or_default(),
                        header_json: src.header.clone(),
                        intent: ExecutionIntent::InteractiveUser,
                    };
                    let parsed = tokio::task::spawn_blocking(move || {
                        parse_book_list_items(&src, &rule, &html, &final_url, &q_owned, 1, ms, Some(&js_env))
                    })
                    .await
                    .unwrap_or_default();
                    (Some(parsed), None)
                }
                Ok(Err(SourceError::NeedsVerification(m))) => {
                    let _ = db::update_source_health(
                        &st_c.book_db.lock(),
                        &src.book_source_url,
                        false,
                        None,
                        true,
                        &m,
                    );
                    (
                        None,
                        Some(json!({ "source": src.book_source_name, "error": m, "needsVerify": true })),
                    )
                }
                Ok(Err(e)) => {
                    let _ = db::update_source_health(
                        &st_c.book_db.lock(),
                        &src.book_source_url,
                        false,
                        None,
                        false,
                        &e.to_string(),
                    );
                    (
                        None,
                        Some(json!({ "source": src.book_source_name, "error": e.to_string() })),
                    )
                }
                Err(_) => {
                    let _ = db::update_source_health(
                        &st_c.book_db.lock(),
                        &src.book_source_url,
                        false,
                        None,
                        false,
                        "搜索超时",
                    );
                    (
                        None,
                        Some(json!({ "source": src.book_source_name, "error": "搜索超时" })),
                    )
                }
            }
        });
    }

    while let Some(joined) = join_set.join_next().await {
        if let Ok((items_opt, err_opt)) = joined {
            if let Some(items) = items_opt {
                handles.push(items);
            }
            if let Some(err) = err_opt {
                errors.push(err);
            }
        }
    }

    for items in handles {
        for it in items {
            let k = norm_book_key(&it.name, &it.author);
            let entry = groups.entry(k.clone()).or_insert_with(|| AggregatedSearchGroup {
                key: k.clone(),
                title: it.name.clone(),
                author: it.author.clone(),
                cover_url: it.cover_url.clone(),
                intro: it.intro.clone(),
                kind: it.kind.clone(),
                last_chapter: it.last_chapter.clone(),
                word_count: it.word_count.clone(),
                best_latency_ms: it.latency_ms,
                in_library_book_id: existing_books.get(&k).cloned(),
                sources: Vec::new(),
            });
            if entry.cover_url.is_empty() && !it.cover_url.is_empty() {
                entry.cover_url = it.cover_url.clone();
            }
            if entry.intro.is_empty() && !it.intro.is_empty() {
                entry.intro = it.intro.clone();
            }
            if it.latency_ms < entry.best_latency_ms {
                entry.best_latency_ms = it.latency_ms;
            }
            if !entry.sources.iter().any(|s| s.source_url == it.source_url) {
                entry.sources.push(it);
            }
        }
    }

    let mut sorted: Vec<AggregatedSearchGroup> = groups.into_values().collect();
    sorted.sort_by(|a, b| {
        b.sources
            .len()
            .cmp(&a.sources.len())
            .then(a.best_latency_ms.cmp(&b.best_latency_ms))
    });
    for g in &mut sorted {
        g.sources.sort_by_key(|s| s.latency_ms);
    }

    Ok(json!({
        "groups": sorted,
        "searchedSources": searched_count,
        "errors": errors,
    }))
}

fn has_nonempty_opt(v: &Option<String>) -> bool {
    v.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false)
}

fn effective_explore_rule(src: &LegadoBookSource) -> Option<schema::RuleBookList> {
    let explore = src.rule_explore.as_ref();
    let search = src.rule_search.as_ref();
    let explore_has_list = explore.map(|r| has_nonempty_opt(&r.book_list)).unwrap_or(false);
    if !explore_has_list {
        return search.cloned().filter(|r| has_nonempty_opt(&r.book_list));
    }
    let mut merged = explore.cloned().unwrap_or_default();
    if let Some(s) = search {
        macro_rules! fill {
            ($field:ident) => {
                if !has_nonempty_opt(&merged.$field) && has_nonempty_opt(&s.$field) {
                    merged.$field = s.$field.clone();
                }
            };
        }
        fill!(name);
        fill!(author);
        fill!(intro);
        fill!(kind);
        fill!(last_chapter);
        fill!(word_count);
        fill!(cover_url);
        fill!(book_url);
    }
    Some(merged)
}

pub fn rpc_explore_list(state: &SipState) -> Result<Value> {
    let sources = db::list_sources(&state.book_db.lock())?;
    let mut ranked: Vec<((u8, bool, i64, std::cmp::Reverse<i64>), Value)> = Vec::new();
    let mut hidden_verify_count = 0usize;
    let mut hidden_broken_count = 0usize;
    for r in sources {
        if !r.has_explore || !r.enabled {
            continue;
        }
        if r.health_tier == "verify" {
            hidden_verify_count += 1;
            continue;
        }
        if r.health_tier == "muted" || r.consecutive_failures > 0 {
            hidden_broken_count += 1;
            continue;
        }
        if r.health_tier != "fast" && r.health_tier != "stable" {
            hidden_broken_count += 1;
            continue;
        }
        let Some(src) = r.parsed() else {
            hidden_broken_count += 1;
            continue;
        };
        if effective_explore_rule(&src).is_none() {
            hidden_broken_count += 1;
            continue;
        }
        let cats = src
            .explore_url
            .as_deref()
            .map(parse_explore_url)
            .unwrap_or_default()
            .into_iter()
            .filter(|c| !c.is_section)
            .collect::<Vec<_>>();
        if cats.is_empty() {
            continue;
        }
        let tier_rank = match r.health_tier.as_str() {
            "fast" => 0u8,
            _ => 1u8,
        };
        let has_latency = r.avg_latency_ms.is_some();
        let latency_sort = r.avg_latency_ms.unwrap_or(i64::MAX);
        let sort_key = (
            tier_rank,
            !has_latency,
            latency_sort,
            std::cmp::Reverse((r.health_score * 100.0) as i64),
        );
        ranked.push((
            sort_key,
            json!({
                "sourceUrl": r.source_url,
                "name": r.name,
                "needsVerify": false,
                "healthTier": r.health_tier,
                "avgLatencyMs": r.avg_latency_ms,
                "categories": cats,
            }),
        ));
    }
    ranked.sort_by_key(|(k, _)| *k);
    let out: Vec<Value> = ranked.into_iter().map(|(_, v)| v).collect();
    Ok(json!({
        "sources": out,
        "hiddenVerifyCount": hidden_verify_count,
        "hiddenBrokenCount": hidden_broken_count,
    }))
}

pub async fn rpc_explore_books(state: &SipState, payload: &Value) -> Result<Value> {
    let source_url = payload
        .get("sourceUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 sourceUrl"))?;
    let cat_url = payload
        .get("categoryUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("缺少 categoryUrl"))?;
    let page = payload.get("page").and_then(Value::as_i64).unwrap_or(1).max(1);
    let row = db::get_source(&state.book_db.lock(), source_url)?.ok_or_else(|| anyhow!("书源不存在"))?;
    let src = row.parsed().ok_or_else(|| anyhow!("书源规则无效"))?;
    let rule = effective_explore_rule(&src).ok_or_else(|| anyhow!("该书源未配置发现规则"))?;

    let (u_tpl, opt) = parse_url_option(cat_url);
    let final_req_url = resolve_url(&src.book_source_url, &u_tpl.replace("{{page}}", &page.to_string()));
    let (html, final_url, ms) = match fetch_legado_url(
        state,
        &src.origin(),
        src.concurrent_rate.as_deref().unwrap_or(""),
        src.header.as_deref(),
        &final_req_url,
        &opt,
        ExecutionIntent::InteractiveUser,
    )
    .await
    {
        Ok(res) => res,
        Err(e) => {
            let needs_verify = matches!(e, SourceError::NeedsVerification(_));
            let _ = db::update_source_health(
                &state.book_db.lock(),
                &src.book_source_url,
                false,
                None,
                needs_verify,
                &e.to_string(),
            );
            return Err(anyhow!("{e}"));
        }
    };
    let _ = db::update_source_health(&state.book_db.lock(), &src.book_source_url, true, Some(ms), false, "");
    let js_env = js_env_for(state, &src, ExecutionIntent::InteractiveUser);
    let src_clone = src.clone();
    let items = tokio::task::spawn_blocking(move || {
        parse_book_list_items(&src_clone, &rule, &html, &final_url, "", page, ms, Some(&js_env))
    })
    .await
    .unwrap_or_default();
    Ok(json!({ "books": items, "latencyMs": ms }))
}
