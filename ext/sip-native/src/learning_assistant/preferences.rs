//! [INPUT]: 助理状态文件、读者档案、提醒与本机设置。
//! [OUTPUT]: 首次读取时核实旧短聊出处。提供偏好读写（含角色性格覆盖、回复篇幅与表达倾向校验）、消息撤回与已读、头像保存。重算下一步建议。
//! [POS]: 路由的同步入口。关闭跨期回顾时清除旧摘录并取消在途回答。配置变更使主动提醒失效。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    PRESETS, SipState, assistant_activity, assistant_md_path, atomic_write, avatars_dir,
    ensure_heartbeat_md, find_preset, heartbeat_md_path, load_config, load_messages,
    render_assistant_md, resolve_persona, save_config, save_messages, style_trait_directive,
    unread_count, user_md_path,
};
use super::{
    heartbeat::read_recent_daily_logs,
    next_step::compute_next_step,
    profile::{build_reader_dossier, ensure_user_md, merge_user_md, split_user_md},
};
use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn serialize_presets() -> Vec<Value> {
    PRESETS
        .iter()
        .map(|p| {
            json!({
                "id": p.id,
                "defaultName": p.default_name,
                "avatar": p.avatar,
                "tag": p.tag,
                "greeting": p.greeting,
                "defaultPrompt": p.default_style,
            })
        })
        .collect()
}

pub fn get_state(state: &SipState) -> Result<Value> {
    let (cfg, messages) = {
        let activity = assistant_activity(&state.data_dir);
        let _guard = activity.lock();
        let cfg = load_config(&state.data_dir);
        let mut messages = load_messages(&state.data_dir);
        if super::continuity::outreach::restore_latest(state, &cfg, &mut messages) {
            save_messages(&state.data_dir, &messages)?;
        }
        (cfg, messages)
    };
    let unread = unread_count(&messages);
    let active = resolve_persona(&cfg, None);
    let next_step = compute_next_step(state, chrono::Utc::now().timestamp_millis());
    let hydrated_msgs = super::refs::hydrate_messages_for_client(state, &messages);
    Ok(json!({
        "config": cfg,
        "activePersona": {
            "id": active.id,
            "name": active.name,
            "avatar": active.avatar,
            "tag": active.tag,
            "greeting": active.greeting,
        },
        "presets": serialize_presets(),
        "messages": hydrated_msgs,
        "unreadCount": unread,
        "nextStep": next_step,
    }))
}

pub fn update_config(state: &SipState, payload: &Value) -> Result<Value> {
    let activity = assistant_activity(&state.data_dir);
    let mut activity = activity.lock();
    let mut cfg = load_config(&state.data_dir);
    if let Some(v) = payload.get("onboarded").and_then(Value::as_bool) {
        cfg.onboarded = v;
    }
    if let Some(pid) = payload.get("activePersonaId").and_then(Value::as_str) {
        let spec = find_preset(pid.trim());
        cfg.active_persona_id = spec.id.to_string();
    }
    if let Some(v) = payload.get("heartbeatEnabled").and_then(Value::as_bool) {
        cfg.heartbeat_enabled = v;
    }
    if let Some(enabled) = payload
        .get("learningHistoryEnabled")
        .and_then(Value::as_bool)
    {
        if !enabled {
            super::continuity::erase(&state.data_dir)?;
            cfg.last_learning_attempt_date.clear();
            cfg.last_learning_attempt_key.clear();
            activity.stop_chat();
        }
        cfg.learning_history_enabled = enabled;
    }
    if let Some(v) = payload.get("quietHoursStart").and_then(Value::as_u64) {
        cfg.quiet_hours_start = (v as u8).min(23);
    }
    if let Some(v) = payload.get("quietHoursEnd").and_then(Value::as_u64) {
        cfg.quiet_hours_end = (v as u8).min(23);
    }
    if let Some(v) = payload.get("dailyProactiveCap").and_then(Value::as_u64) {
        cfg.daily_proactive_cap = (v as u8).clamp(1, 6);
    }

    // 本次只覆盖指定角色的字段。
    if let Some(ov_obj) = payload.get("personaOverride").and_then(Value::as_object) {
        let spec = ov_obj
            .get("id")
            .and_then(Value::as_str)
            .map(|s| find_preset(s.trim()))
            .unwrap_or_else(|| find_preset(&cfg.active_persona_id));
        let target_id = spec.id.to_string();
        let entry = cfg.personas.entry(target_id.clone()).or_default();
        if let Some(name) = ov_obj.get("name").and_then(Value::as_str) {
            let trimmed = name.trim();
            entry.name = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.chars().take(16).collect())
            };
        }
        if let Some(avatar) = ov_obj.get("avatar").and_then(Value::as_str) {
            let trimmed = avatar.trim();
            entry.avatar = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
        if let Some(prompt) = ov_obj.get("customPrompt").and_then(Value::as_str) {
            let trimmed = prompt.trim();
            entry.custom_prompt = if trimmed.is_empty() || trimmed == spec.default_style {
                None
            } else {
                Some(trimmed.chars().take(600).collect())
            };
        }
        if let Some(reply_len) = ov_obj.get("replyLength").and_then(Value::as_str) {
            match reply_len.trim() {
                "concise" | "detailed" => entry.reply_length = Some(reply_len.trim().to_string()),
                "balanced" | "" => entry.reply_length = None,
                _ => {}
            }
        }
        if let Some(traits_arr) = ov_obj.get("styleTraits").and_then(Value::as_array) {
            let mut cleaned: Vec<String> = Vec::new();
            for item in traits_arr {
                if let Some(key) = item.as_str().map(str::trim)
                    && style_trait_directive(key).is_some()
                    && !cleaned.iter().any(|existing| existing == key)
                {
                    cleaned.push(key.to_string());
                }
            }
            entry.style_traits = cleaned;
        }
        if entry.is_empty() {
            cfg.personas.remove(&target_id);
        }
    }

    if let Some(hb_md) = payload.get("heartbeatMarkdown").and_then(Value::as_str) {
        atomic_write(&heartbeat_md_path(&state.data_dir), hb_md)?;
    }
    if let Some(mem_md) = payload.get("memoryMarkdown").and_then(Value::as_str) {
        super::profile::edit_memory(state, |_| mem_md.trim().to_string())?;
    }
    if let Some(user_md) = payload.get("userProfileMarkdown").and_then(Value::as_str) {
        let (head, _) = split_user_md(user_md);
        let dossier = build_reader_dossier(state);
        atomic_write(
            &user_md_path(&state.data_dir),
            &merge_user_md(&head, &dossier),
        )?;
    }

    save_config(&state.data_dir, &cfg)?;
    let _ = ensure_heartbeat_md(&state.data_dir);
    activity.stop_heartbeat();
    drop(activity);
    get_state(state)
}

pub fn mark_seen(state: &SipState) -> Result<Value> {
    let activity = assistant_activity(&state.data_dir);
    let _guard = activity.lock();
    let mut cfg = load_config(&state.data_dir);
    let mut messages = load_messages(&state.data_dir);
    let mut changed = false;
    for m in &mut messages {
        if m.unread {
            m.unread = false;
            changed = true;
        }
    }
    if changed {
        save_messages(&state.data_dir, &messages)?;
    }
    if cfg.unread_proactive_streak != 0 {
        cfg.unread_proactive_streak = 0;
        save_config(&state.data_dir, &cfg)?;
    }
    Ok(json!({ "ok": true, "unreadCount": 0 }))
}

pub fn clear_chat(state: &SipState) -> Result<Value> {
    let activity = assistant_activity(&state.data_dir);
    let mut activity = activity.lock();
    save_messages(&state.data_dir, &[])?;
    activity.stop_chat();
    activity.stop_heartbeat();
    let mut cfg = load_config(&state.data_dir);
    cfg.unread_proactive_streak = 0;
    save_config(&state.data_dir, &cfg)?;
    Ok(json!({ "ok": true, "messages": [] }))
}

pub fn rewind_chat(state: &SipState, keep_count: usize) -> Result<Value> {
    let activity = assistant_activity(&state.data_dir);
    let mut activity = activity.lock();
    let mut messages = load_messages(&state.data_dir);
    messages.truncate(keep_count.min(messages.len()));
    save_messages(&state.data_dir, &messages)?;
    activity.stop_chat();
    activity.stop_heartbeat();
    let hydrated_msgs = super::refs::hydrate_messages_for_client(state, &messages);
    Ok(json!({ "ok": true, "messages": hydrated_msgs }))
}

pub fn get_memory_files(state: &SipState) -> Result<Value> {
    let cfg = load_config(&state.data_dir);
    let assistant_md = fs::read_to_string(assistant_md_path(&state.data_dir))
        .unwrap_or_else(|_| render_assistant_md(&cfg));
    let memory_md = state.rss_db.lock().get_sip_settings().ai_memory_markdown;
    let heartbeat_md = ensure_heartbeat_md(&state.data_dir);
    let user_md = ensure_user_md(state);
    let logs: Vec<Value> = read_recent_daily_logs(&state.data_dir, 14)
        .into_iter()
        .map(|(date, content)| json!({ "date": date, "content": content }))
        .collect();
    Ok(json!({
        "assistantMarkdown": assistant_md,
        "userProfileMarkdown": user_md,
        "memoryMarkdown": memory_md,
        "heartbeatMarkdown": heartbeat_md,
        "dailyLogs": logs,
    }))
}

pub fn upload_avatar(state: &SipState, payload: &Value) -> Result<Value> {
    let dir = avatars_dir(&state.data_dir);
    fs::create_dir_all(&dir)?;

    if let Some(b64) = payload
        .get("base64")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        use base64::Engine;
        let file_name = payload
            .get("fileName")
            .and_then(Value::as_str)
            .unwrap_or("avatar.png");
        let ext = Path::new(file_name)
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_else(|| "png".to_string());
        if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
            return Err(anyhow!("仅支持 PNG / JPG / WebP 图片作为头像"));
        }
        let pure = b64.split_once(',').map(|(_, r)| r).unwrap_or(b64);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(pure)
            .context("头像图片数据解码失败")?;
        if bytes.len() > 8 * 1024 * 1024 {
            return Err(anyhow!("头像图片不能超过 8 MB"));
        }
        let dst = dir.join(format!(
            "avatar-{}.{ext}",
            chrono::Utc::now().timestamp_millis()
        ));
        fs::write(&dst, &bytes).with_context(|| format!("写入头像失败：{}", dst.display()))?;
        let url = crate::desktop_files::file_url(&dst);
        return Ok(json!({
            "ok": true,
            "path": dst.to_string_lossy(),
            "fileUrl": url,
        }));
    }

    let raw_src = payload
        .get("sourcePath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少头像文件路径"))?;
    let src = crate::desktop_files::local_path(raw_src).unwrap_or_else(|_| PathBuf::from(raw_src));
    if !src.exists() || !src.is_file() {
        return Err(anyhow!("头像文件不存在：{}", src.display()));
    }
    let ext = src
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_else(|| "png".to_string());
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        return Err(anyhow!("仅支持 PNG / JPG / WebP 图片作为头像"));
    }
    let dst = dir.join(format!(
        "avatar-{}.{ext}",
        chrono::Utc::now().timestamp_millis()
    ));
    fs::copy(&src, &dst).with_context(|| format!("复制头像失败：{}", dst.display()))?;
    let url = crate::desktop_files::file_url(&dst);
    Ok(json!({
        "ok": true,
        "path": dst.to_string_lossy(),
        "fileUrl": url,
    }))
}
