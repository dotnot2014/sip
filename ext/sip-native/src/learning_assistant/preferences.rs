//! [INPUT]: 助理状态文件、读者档案、提醒与本机设置。
//! [OUTPUT]: 检查记忆版本。登记生图引用。取消过期回答。返回当前会话及历史标题。首次读取时核实旧短聊出处。提供偏好读写（含角色性格覆盖、自定义助理增删、模板创建、回复篇幅、表达倾向与默认模型校验）、消息撤回与已读、头像保存。重算下一步建议。
//! [POS]: 路由的同步入口。关闭跨期回顾时清除旧摘录并取消在途回答。配置变更使主动提醒失效。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    CustomPersona, MAX_CUSTOM_PERSONAS, PRESETS, PresetSpec, SipState, TEMPLATES,
    assistant_activity, assistant_md_path, atomic_write, avatars_dir, ensure_heartbeat_md,
    find_core_preset, find_preset, find_template, heartbeat_md_path, load_config, load_messages,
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

fn serialize_specs(specs: &[PresetSpec]) -> Vec<Value> {
    specs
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

fn clean_style_traits(arr: &[Value]) -> Vec<String> {
    let mut cleaned: Vec<String> = Vec::new();
    for item in arr {
        if let Some(key) = item.as_str().map(str::trim)
            && style_trait_directive(key).is_some()
            && !cleaned.iter().any(|existing| existing == key)
        {
            cleaned.push(key.to_string());
        }
    }
    cleaned
}

fn active_persona_json(active: &super::ResolvedPersona) -> Value {
    let mut obj = json!({
        "id": active.id,
        "name": active.name,
        "avatar": active.avatar,
        "tag": active.tag,
        "greeting": active.greeting,
    });
    if let Some(map) = obj.as_object_mut() {
        if let Some(tid) = active.template_id.as_deref() {
            map.insert("templateId".into(), json!(tid));
        }
        if let Some(pid) = active.provider_id.as_deref() {
            map.insert("providerId".into(), json!(pid));
        }
        if let Some(m) = active.model.as_deref() {
            map.insert("model".into(), json!(m));
        }
    }
    obj
}

pub fn get_state(state: &SipState) -> Result<Value> {
    let (cfg, messages, sessions) = {
        let activity = assistant_activity(&state.data_dir);
        let _guard = activity.lock();
        let cfg = load_config(&state.data_dir);
        let mut messages = load_messages(&state.data_dir);
        if super::continuity::outreach::restore_latest(state, &cfg, &mut messages) {
            save_messages(&state.data_dir, &messages)?;
        }
        (cfg, messages, super::sessions::catalog(&state.data_dir)?)
    };
    let unread = unread_count(&messages);
    let active = resolve_persona(&cfg, None);
    let next_step = compute_next_step(state, chrono::Utc::now().timestamp_millis());
    let hydrated_msgs = super::refs::hydrate_messages_for_client(state, &messages);
    Ok(json!({
        "config": cfg,
        "activePersona": active_persona_json(&active),
        "presets": serialize_specs(PRESETS),
        "templates": serialize_specs(TEMPLATES),
        "sessions": sessions,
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
    if let Some(del_id) = payload
        .get("deletePersonaId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        cfg.custom_personas.retain(|c| c.id != del_id);
        cfg.personas.remove(del_id);
        if cfg.active_persona_id == del_id {
            cfg.active_persona_id = PRESETS[0].id.to_string();
        }
    }
    if let Some(create_obj) = payload.get("createPersona").and_then(Value::as_object) {
        if cfg.custom_personas.len() >= MAX_CUSTOM_PERSONAS {
            return Err(anyhow!("最多可创建 {MAX_CUSTOM_PERSONAS} 位自定义助理"));
        }
        let tpl = create_obj
            .get("templateId")
            .and_then(Value::as_str)
            .map(str::trim)
            .and_then(find_template);
        let base_id = format!("custom-{}", chrono::Utc::now().timestamp_millis());
        let mut new_id = base_id.clone();
        let mut suffix = 1usize;
        while cfg.custom_personas.iter().any(|c| c.id == new_id) {
            new_id = format!("{base_id}-{suffix}");
            suffix += 1;
        }
        let name = create_obj
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(16).collect::<String>())
            .unwrap_or_else(|| {
                tpl.map(|t| t.default_name)
                    .unwrap_or("自定义助理")
                    .to_string()
            });
        let avatar = create_obj
            .get("avatar")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| tpl.map(|t| t.avatar).unwrap_or(PRESETS[0].avatar))
            .to_string();
        let tag = create_obj
            .get("tag")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| tpl.map(|t| t.tag).unwrap_or("自定义助理"))
            .to_string();
        let custom_prompt = create_obj
            .get("customPrompt")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(600).collect::<String>())
            .unwrap_or_else(|| tpl.map(|t| t.default_style).unwrap_or("").to_string());
        let reply_length = create_obj
            .get("replyLength")
            .and_then(Value::as_str)
            .map(str::trim)
            .and_then(|s| match s {
                "concise" | "detailed" => Some(s.to_string()),
                _ => None,
            });
        let style_traits = create_obj
            .get("styleTraits")
            .and_then(Value::as_array)
            .map(|arr| clean_style_traits(arr))
            .unwrap_or_default();
        let provider_id = create_obj
            .get("providerId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let model = if provider_id.is_some() {
            create_obj
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        } else {
            None
        };
        cfg.custom_personas.push(CustomPersona {
            id: new_id.clone(),
            name,
            avatar,
            template_id: tpl.map(|t| t.id.to_string()),
            tag,
            custom_prompt,
            reply_length,
            style_traits,
            provider_id,
            model,
        });
        if create_obj.get("activate").and_then(Value::as_bool) != Some(false) {
            cfg.active_persona_id = new_id;
            cfg.onboarded = true;
        }
    }
    if let Some(pid) = payload.get("activePersonaId").and_then(Value::as_str) {
        let trimmed = pid.trim();
        if find_core_preset(trimmed).is_some()
            || cfg.custom_personas.iter().any(|c| c.id == trimmed)
        {
            cfg.active_persona_id = trimmed.to_string();
        } else if let Some(tpl) = find_template(trimmed) {
            if !cfg.custom_personas.iter().any(|c| c.id == tpl.id)
                && cfg.custom_personas.len() < MAX_CUSTOM_PERSONAS
            {
                let ov = cfg.personas.remove(tpl.id).unwrap_or_default();
                cfg.custom_personas.push(CustomPersona {
                    id: tpl.id.to_string(),
                    name: ov
                        .name
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| tpl.default_name.to_string()),
                    avatar: ov
                        .avatar
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| tpl.avatar.to_string()),
                    template_id: Some(tpl.id.to_string()),
                    tag: tpl.tag.to_string(),
                    custom_prompt: ov
                        .custom_prompt
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| tpl.default_style.to_string()),
                    reply_length: ov.reply_length,
                    style_traits: ov.style_traits,
                    provider_id: ov.provider_id,
                    model: ov.model,
                });
                cfg.active_persona_id = tpl.id.to_string();
            } else if cfg.custom_personas.iter().any(|c| c.id == tpl.id) {
                cfg.active_persona_id = tpl.id.to_string();
            } else {
                cfg.active_persona_id = PRESETS[0].id.to_string();
            }
        } else {
            cfg.active_persona_id = PRESETS[0].id.to_string();
        }
    }
    if let Some(v) = payload.get("heartbeatEnabled").and_then(Value::as_bool) {
        cfg.heartbeat_enabled = v;
    }
    if let Some(enabled) = payload
        .get("learningHistoryEnabled")
        .and_then(Value::as_bool)
    {
        if !enabled {
            super::sessions::erase_history(&state.data_dir)?;
            cfg.last_learning_attempt_date.clear();
            cfg.last_learning_attempt_key.clear();
            activity.stop_chat();
        }
        cfg.learning_history_enabled = enabled;
    }
    if let Some(enabled) = payload["crossSessionEnabled"].as_bool() {
        if !enabled { activity.stop_chat(); }
        cfg.cross_session_enabled = enabled;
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
        let target_raw = ov_obj
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&cfg.active_persona_id)
            .to_string();

        if let Some(custom) = cfg.custom_personas.iter_mut().find(|c| c.id == target_raw) {
            let tpl = custom.template_id.as_deref().and_then(find_template);
            if let Some(name) = ov_obj.get("name").and_then(Value::as_str) {
                let trimmed = name.trim();
                custom.name = if trimmed.is_empty() {
                    tpl.map(|t| t.default_name)
                        .unwrap_or("自定义助理")
                        .to_string()
                } else {
                    trimmed.chars().take(16).collect()
                };
            }
            if let Some(avatar) = ov_obj.get("avatar").and_then(Value::as_str) {
                let trimmed = avatar.trim();
                custom.avatar = if trimmed.is_empty() {
                    tpl.map(|t| t.avatar)
                        .unwrap_or(PRESETS[0].avatar)
                        .to_string()
                } else {
                    trimmed.to_string()
                };
            }
            if let Some(prompt) = ov_obj.get("customPrompt").and_then(Value::as_str) {
                let trimmed = prompt.trim();
                custom.custom_prompt = if trimmed.is_empty() {
                    tpl.map(|t| t.default_style).unwrap_or("").to_string()
                } else {
                    trimmed.chars().take(600).collect()
                };
            }
            if let Some(reply_len) = ov_obj.get("replyLength").and_then(Value::as_str) {
                match reply_len.trim() {
                    "concise" | "detailed" => {
                        custom.reply_length = Some(reply_len.trim().to_string())
                    }
                    "balanced" | "" => custom.reply_length = None,
                    _ => {}
                }
            }
            if let Some(traits_arr) = ov_obj.get("styleTraits").and_then(Value::as_array) {
                custom.style_traits = clean_style_traits(traits_arr);
            }
            if let Some(pid_val) = ov_obj.get("providerId").and_then(Value::as_str) {
                let pid = pid_val.trim();
                if pid.is_empty() {
                    custom.provider_id = None;
                    custom.model = None;
                } else {
                    custom.provider_id = Some(pid.to_string());
                    if let Some(m_val) = ov_obj.get("model").and_then(Value::as_str) {
                        let m = m_val.trim();
                        custom.model = if m.is_empty() {
                            None
                        } else {
                            Some(m.to_string())
                        };
                    } else {
                        custom.model = None;
                    }
                }
            }
        } else {
            let spec = find_preset(&target_raw);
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
                    "concise" | "detailed" => {
                        entry.reply_length = Some(reply_len.trim().to_string())
                    }
                    "balanced" | "" => entry.reply_length = None,
                    _ => {}
                }
            }
            if let Some(traits_arr) = ov_obj.get("styleTraits").and_then(Value::as_array) {
                entry.style_traits = clean_style_traits(traits_arr);
            }
            if let Some(pid_val) = ov_obj.get("providerId").and_then(Value::as_str) {
                let pid = pid_val.trim();
                if pid.is_empty() {
                    entry.provider_id = None;
                    entry.model = None;
                } else {
                    entry.provider_id = Some(pid.to_string());
                    if let Some(m_val) = ov_obj.get("model").and_then(Value::as_str) {
                        let m = m_val.trim();
                        entry.model = if m.is_empty() {
                            None
                        } else {
                            Some(m.to_string())
                        };
                    } else {
                        entry.model = None;
                    }
                }
            }
            if entry.is_empty() {
                cfg.personas.remove(&target_id);
            }
        }
    }

    if let Some(hb_md) = payload.get("heartbeatMarkdown").and_then(Value::as_str) {
        atomic_write(&heartbeat_md_path(&state.data_dir), hb_md)?;
    }
    if let Some(mem_md) = payload.get("memoryMarkdown").and_then(Value::as_str) {
        let (_,changed)=super::profile::edit_memory(state,payload["expectedMemoryMarkdown"].as_str(), |_| mem_md.trim().to_string())?;
        if changed { activity.stop_chat(); }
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

pub fn append_turn(state: &SipState, payload: &Value) -> Result<Value> {
    let user_content = payload
        .get("userContent")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少用户提问内容"))?;
    let assistant_content = payload
        .get("assistantContent")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少助理回复内容"))?;
    let model = payload
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let tool_calls: Vec<super::AssistantToolCall> = payload
        .get("toolCalls")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();

    let activity = assistant_activity(&state.data_dir);
    let _guard = activity.lock();
    if let Some(session) = payload["sessionId"].as_str() {
        anyhow::ensure!(session == super::sessions::read(&state.data_dir)?.active, "Stale assistant session");
    }
    let cfg = load_config(&state.data_dir);
    let persona = super::resolve_persona(&cfg, None);
    let mut messages = load_messages(&state.data_dir);
    let now_ms = chrono::Utc::now().timestamp_millis().max(
        messages
            .last()
            .map_or(0, |last| last.created_at.saturating_add(1)),
    );
    let mut memory_sources=Vec::new();
    if payload["sourceQuote"]==true {memory_sources.push(super::recall::Source::section("quote"));}
    else if let Some(id)=payload["sourceMessageId"].as_str()
        && let Some(source)=messages.iter().find(|m|m.role=="assistant" && m.id==id) {
        memory_sources.push(super::recall::Source::message("recent","",source));
    }
    messages.push(super::AssistantMessage {
        id: format!("u-{now_ms}"),
        role: "user".to_string(),
        content: user_content.to_string(),
        created_at: now_ms,
        model: None,
        persona_id: None,
        persona_name: None,
        persona_avatar: None,
        kind: Some("chat".to_string()),
        picks: Vec::new(),
        refs: Vec::new(),
        tool_calls: Vec::new(),
        memory_diff: None,
        memory_sources: None,
        unread: false,
    });
    messages.push(super::AssistantMessage {
        id: format!("a-{}", now_ms + 1),
        role: "assistant".to_string(),
        content: assistant_content.to_string(),
        created_at: now_ms + 1,
        model,
        persona_id: Some(persona.id),
        persona_name: Some(persona.name),
        persona_avatar: Some(persona.avatar),
        kind: Some("chat".to_string()),
        picks: Vec::new(),
        refs: Vec::new(),
        tool_calls,
        memory_diff: None,
        memory_sources: Some(memory_sources),
        unread: false,
    });
    save_messages(&state.data_dir, &messages)?;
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
        "memoryVersion": super::recall::Source::memory(&memory_md).version,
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
