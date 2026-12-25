//! [INPUT]: rusqlite Connection via RssDb, SipState, subcast_core::{llm, ops, settings}
//! [OUTPUT]: ensure_schema for ai_card_states and learning_bindings, batch_get, save_state, add_binding, and evolve_card RPC handlers
//! [POS]: Durable cross-surface SQLite state store and in-place LLM evolution endpoint for Sip Learning UI cards
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::rss_db::RssDb;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::sync::Arc;
use subcast_core::{llm, ops, settings};

pub fn ensure_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS ai_card_states (
            card_key TEXT PRIMARY KEY,
            surface TEXT NOT NULL,
            scope_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            kind TEXT NOT NULL,
            state_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_card_states_scope
            ON ai_card_states(surface, scope_id);
        CREATE TABLE IF NOT EXISTS learning_bindings (
            card_key TEXT NOT NULL,
            item_id TEXT NOT NULL,
            target_kind TEXT NOT NULL,
            target_id TEXT NOT NULL,
            anchor_json TEXT,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (card_key, item_id, target_kind, target_id)
        );
        ",
    )?;
    Ok(())
}

pub fn batch_get(state: &SipState, payload: &Value) -> Result<Value> {
    let surface = payload
        .get("surface")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少 surface"))?;
    let scope_id = payload
        .get("scopeId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default");

    let db = state.rss_read();
    let items = batch_get_in_db(&db, surface, scope_id)?;
    Ok(json!({ "items": items }))
}

pub fn batch_get_in_db(db: &RssDb, surface: &str, scope_id: &str) -> Result<Vec<Value>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT card_key, content_hash, kind, state_json, updated_at
         FROM ai_card_states
         WHERE surface = ?1 AND scope_id = ?2
         ORDER BY updated_at DESC
         LIMIT 500",
    )?;
    let rows = stmt.query_map(params![surface, scope_id], |row| {
        Ok(json!({
            "cardKey": row.get::<_, String>(0)?,
            "contentHash": row.get::<_, String>(1)?,
            "kind": row.get::<_, String>(2)?,
            "stateJson": row.get::<_, String>(3)?,
            "updatedAt": row.get::<_, i64>(4)?,
        }))
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn save_state(state: &SipState, payload: &Value) -> Result<Value> {
    let card_key = payload
        .get("cardKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少 cardKey"))?;
    let surface = payload
        .get("surface")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("assistant");
    let scope_id = payload
        .get("scopeId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default");
    let message_id = payload
        .get("messageId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("anon");
    let content_hash = payload
        .get("contentHash")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let kind = payload
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("digest");
    let state_json = payload
        .get("stateJson")
        .and_then(Value::as_str)
        .unwrap_or("{}");

    if state_json.len() > 256_000 {
        return Err(anyhow!("卡片状态过大"));
    }

    let db = state.rss_db.lock();
    save_state_in_db(
        &db,
        card_key,
        surface,
        scope_id,
        message_id,
        content_hash,
        kind,
        state_json,
    )?;
    Ok(json!({ "ok": true }))
}

#[allow(clippy::too_many_arguments)]
pub fn save_state_in_db(
    db: &RssDb,
    card_key: &str,
    surface: &str,
    scope_id: &str,
    message_id: &str,
    content_hash: &str,
    kind: &str,
    state_json: &str,
) -> Result<()> {
    let conn = db.conn();
    ensure_schema(conn)?;
    let now_ms = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO ai_card_states
            (card_key, surface, scope_id, message_id, content_hash, kind, state_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(card_key) DO UPDATE SET
            content_hash = excluded.content_hash,
            kind = excluded.kind,
            state_json = excluded.state_json,
            updated_at = excluded.updated_at",
        params![
            card_key,
            surface,
            scope_id,
            message_id,
            content_hash,
            kind,
            state_json,
            now_ms
        ],
    )?;
    Ok(())
}

pub fn add_binding(state: &SipState, payload: &Value) -> Result<Value> {
    let card_key = payload
        .get("cardKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少 cardKey"))?;
    let item_id = payload
        .get("itemId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("__card__");
    let target_kind = payload
        .get("targetKind")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少 targetKind"))?;
    let target_id = payload
        .get("targetId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少 targetId"))?;
    let anchor_json = payload.get("anchorJson").and_then(Value::as_str);

    let db = state.rss_db.lock();
    add_binding_in_db(&db, card_key, item_id, target_kind, target_id, anchor_json)?;
    Ok(json!({ "ok": true }))
}

pub fn add_binding_in_db(
    db: &RssDb,
    card_key: &str,
    item_id: &str,
    target_kind: &str,
    target_id: &str,
    anchor_json: Option<&str>,
) -> Result<()> {
    let conn = db.conn();
    ensure_schema(conn)?;
    let now_ms = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT OR REPLACE INTO learning_bindings
            (card_key, item_id, target_kind, target_id, anchor_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![card_key, item_id, target_kind, target_id, anchor_json, now_ms],
    )?;
    Ok(())
}

fn strip_outer_fence(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_header = rest.split_once('\n').map_or(rest, |(_, body)| body);
        let cleaned = after_header.trim_end();
        return cleaned
            .strip_suffix("```")
            .unwrap_or(cleaned)
            .trim()
            .to_string();
    }
    trimmed.to_string()
}

pub async fn evolve_card(state: &Arc<SipState>, payload: &Value) -> Result<Value> {
    let kind = payload
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("digest");
    let current_code = payload
        .get("currentCode")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少当前卡片内容"))?;
    let directive = payload
        .get("directive")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("请保留原格式，精炼表达并补充 1 条关键细节");
    let provider_id = payload
        .get("providerId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let model = payload
        .get("model")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());

    let resolved = settings::resolve_chat_provider(&state.subcast, provider_id, model)?;
    if !settings::provider_ready(&resolved) {
        return Err(anyhow!("当前模型尚未就绪，请在设置中配置模型或切换本机 Agent"));
    }

    let system = format!(
        "你是 Sip（细品）的结构化学习卡片编辑引擎。请严格按原有的 `sip-ui {kind}` 行式键值格式（记录间用 `---` 分隔）修改卡片。\n硬性要求：\n1. 只输出卡片内部正文（不要寒暄、不要外层 JSON、尽量不要重复说明）。\n2. 保留原有准确出处锚点（如 `[S1]`、`[12:34]`、`sip://...`），禁止编造不存在的引用。\n3. 不要使用 emoji。"
    );
    let user = format!("【当前卡片】\n{current_code}\n\n【修改要求】\n{directive}");
    let messages = vec![llm::Message {
        role: "user".to_string(),
        content: user,
    }];
    let sink = state.stream_sink(None);
    let reply = ops::llm_chat(
        &state.subcast,
        &format!("card-evolve-{}", chrono::Utc::now().timestamp_millis()),
        &resolved.provider,
        &system,
        &messages,
        Some(1200),
        None,
        None,
        &sink,
    )
    .await?;

    let evolved_code = strip_outer_fence(&reply);
    if evolved_code.is_empty() {
        return Err(anyhow!("卡片演进未返回内容"));
    }
    let model_label = resolved.provider.model.clone();
    Ok(json!({
        "evolvedCode": evolved_code,
        "model": model_label,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_roundtrip_card_state_and_bindings() {
        let dir = std::env::temp_dir().join(format!(
            "sip-card-state-test-{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = RssDb::open(&dir.join("rss.db")).unwrap();

        save_state_in_db(
            &db,
            "assistant:main:a-1:0",
            "assistant",
            "main",
            "a-1",
            "deadbeef",
            "recall",
            r#"{"recall":{"r0":{"selectedIndex":1,"revealed":true,"correct":true}}}"#,
        )
        .unwrap();

        let items = batch_get_in_db(&db, "assistant", "main").unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["cardKey"], "assistant:main:a-1:0");
        assert_eq!(items[0]["contentHash"], "deadbeef");
        assert_eq!(items[0]["kind"], "recall");

        // Upsert updates hash and state atomically
        save_state_in_db(
            &db,
            "assistant:main:a-1:0",
            "assistant",
            "main",
            "a-1",
            "cafebabe",
            "recall",
            r#"{"recall":{"r0":{"revealed":false}}}"#,
        )
        .unwrap();
        let updated = batch_get_in_db(&db, "assistant", "main").unwrap();
        assert_eq!(updated.len(), 1);
        assert_eq!(updated[0]["contentHash"], "cafebabe");

        // Binding insert & idempotent replace
        add_binding_in_db(
            &db,
            "assistant:main:a-1:0",
            "l0",
            "vocab",
            "entropy",
            Some(r#"{"anchor":"[S1]"}"#),
        )
        .unwrap();
        add_binding_in_db(
            &db,
            "assistant:main:a-1:0",
            "l0",
            "vocab",
            "entropy",
            Some(r#"{"anchor":"[S2]"}"#),
        )
        .unwrap();
        let count: i64 = db
            .conn()
            .query_row("SELECT COUNT(*) FROM learning_bindings", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn strip_outer_fence_cleans_model_wrapping() {
        let wrapped = "```sip-ui recall\ntitle: 测试\n---\nq: 1+1?\n```";
        assert_eq!(strip_outer_fence(wrapped), "title: 测试\n---\nq: 1+1?");
        assert_eq!(strip_outer_fence("title: 纯文本"), "title: 纯文本");
    }
}
