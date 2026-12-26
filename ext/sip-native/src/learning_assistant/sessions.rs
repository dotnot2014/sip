//! [INPUT]: 会话锁串行化索引切换、消息写入与任务取消。
//! [OUTPUT]: 切换时生成摘要。旧目录按批补齐。switch_session 新建或恢复本机对话。目录只列有内容的历史。
//! [POS]: main 沿用旧文件。消息与摘录按会话隔离。偏好与阅读资料共享。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    AssistantMessage, SipState, assistant_activity, assistant_dir, atomic_write, refs,
    truncate_chars,
};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
pub(super) struct Entry {
    pub id: String,
    pub title: String,
    pub updated: i64,
    #[serde(default)]
    pub summary: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Index {
    pub active: String,
    pub others: Vec<Entry>,
}

fn index_path(dir: &Path) -> PathBuf {
    assistant_dir(dir).join("sessions.json")
}

pub(super) fn folder(dir: &Path, id: &str) -> PathBuf {
    if id == "main" {
        assistant_dir(dir)
    } else {
        assistant_dir(dir).join("sessions").join(id)
    }
}

pub(super) fn read(dir: &Path) -> Result<Index> {
    let index: Index = match fs::read(index_path(dir)) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(e) if e.kind() == ErrorKind::NotFound => Index {
            active: "main".into(),
            others: vec![],
        },
        Err(e) => return Err(e.into()),
    };
    for id in std::iter::once(&index.active).chain(index.others.iter().map(|row| &row.id)) {
        ensure!(
            id == "main" || (1..=32).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit()),
            "Invalid assistant session"
        );
    }
    Ok(index)
}

pub(super) fn current_dir(dir: &Path) -> Result<PathBuf> {
    Ok(folder(dir, &read(dir)?.active))
}

pub(super) fn erase_history(dir: &Path) -> Result<()> {
    let index = read(dir)?;
    for id in std::iter::once(&index.active).chain(index.others.iter().map(|row| &row.id)) {
        match fs::remove_file(folder(dir, id).join("learning_turns.json")) {
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.into()),
            _ => (),
        }
    }
    Ok(())
}

fn entry(id: String, messages: &[AssistantMessage]) -> Option<Entry> {
    let first = messages
        .iter()
        .find(|m| m.role == "user")
        .or_else(|| messages.first())?;
    let title = first
        .content
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("");
    Some(Entry {
        id,
        title: truncate_chars(title.trim(), 64),
        updated: messages.last()?.created_at,
        summary: Some(super::recall::summary(messages)),
    })
}

// 老目录逐次补齐。索引丢失摘要不影响原始聊天。
pub(super) fn catalog(dir: &Path) -> Result<Index> {
    let mut index = read(dir)?;
    let mut changed = false;
    for row in index
        .others
        .iter_mut()
        .filter(|r| r.summary.is_none())
        .take(32)
    {
        if let Ok(messages) = super::read_messages(&folder(dir, &row.id).join("messages.json")) {
            row.summary = Some(super::recall::summary(&messages));
            changed = true;
        }
    }
    if changed {
        atomic_write(&index_path(dir), &serde_json::to_string(&index)?)?;
    }
    Ok(index)
}

pub fn switch_session(state: &SipState, payload: &Value) -> Result<Value> {
    let dir = &state.data_dir;
    let lock = assistant_activity(dir);
    let mut activity = lock.lock();
    let mut index = read(dir)?;
    ensure!(
        payload["from"].as_str() == Some(&index.active),
        "Stale assistant session"
    );
    let target = payload["target"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("Missing session"))?;
    let current = super::read_messages(&folder(dir, &index.active).join("messages.json"))?;
    let previous = entry(index.active.clone(), &current);
    let mut messages = current;
    if target != index.active && !(target.is_empty() && previous.is_none()) {
        if target.is_empty() {
            let id = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)?
                .as_nanos()
                .to_string();
            ensure!(!folder(dir, &id).try_exists()?, "Duplicate session");
            index.active = id;
            messages.clear();
        } else {
            ensure!(
                index.others.iter().any(|row| row.id == target),
                "Unknown session"
            );
            let path = folder(dir, target).join("messages.json");
            ensure!(path.is_file(), "Missing assistant messages");
            messages = super::read_messages(&path)?;
            index.active = target.to_owned();
            index.others.retain(|row| row.id != target);
        }
        if let Some(row) = previous {
            index.others.push(row);
            index
                .others
                .sort_by_key(|row| std::cmp::Reverse(row.updated));
        }
        atomic_write(&index_path(dir), &serde_json::to_string(&index)?)?;
        activity.stop_chat();
        activity.stop_heartbeat();
    }
    drop(activity);
    Ok(
        json!({"ok": true, "sessions": index, "messages": refs::hydrate_messages_for_client(state, &messages)}),
    )
}

#[cfg(test)]
mod tests {
    use super::super::{append_turn, begin_assistant_chat, clear_chat, get_state, update_config};
    use super::*;
    use crate::test_state::make_test_state;

    #[test]
    fn switch_isolates_messages_history_and_pending_turns() -> Result<()> {
        let root = tempfile::tempdir()?;
        let dir = root.path();
        let state = make_test_state(dir);
        let switch =
            |from: &str, to: &str| switch_session(&state, &json!({"from":from,"target":to}));
        assert_eq!(switch("main", "")?["sessions"]["active"], "main");
        append_turn(
            &state,
            &json!({"userContent":"旧问题","assistantContent":"旧答案"}),
        )?;
        let old = assistant_dir(dir).join("learning_turns.json");
        fs::write(&old, "[]")?;
        let request = begin_assistant_chat(&state, None);
        let fresh = switch("main", "")?;
        assert!(!request.active());
        assert_eq!(fresh["messages"], json!([]));
        assert_eq!(fresh["sessions"]["others"][0]["title"], "旧问题");
        let id = fresh["sessions"]["active"].as_str().unwrap();
        assert_eq!(get_state(&state)?["sessions"]["active"], id);
        assert!(switch("main", "").is_err());
        assert!(
            append_turn(
                &state,
                &json!({
                    "sessionId": "main", "userContent": "迟到的请求", "assistantContent": "旧图片"
                })
            )
            .is_err()
        );
        assert!(super::super::load_messages(dir).is_empty());
        assert!(switch(id, "../main").is_err());
        assert!(!current_dir(dir)?.join("learning_turns.json").exists());
        append_turn(
            &state,
            &json!({"userContent":"新问题","assistantContent":"新答案"}),
        )?;
        assert_eq!(switch(id, "main")?["messages"][1]["content"], "旧答案");
        assert_eq!(switch("main", id)?["messages"][1]["content"], "新答案");
        clear_chat(&state)?;
        assert!(old.exists());
        update_config(&state, &json!({"learningHistoryEnabled":false}))?;
        assert!(!old.exists());
        assert_eq!(switch(id, "main")?["messages"][1]["content"], "旧答案");
        Ok(())
    }
}

// 先给最近的回答留足空间。保留长答结论，明确标记断句，避免模型把省略处当成原话。
pub(super) fn bound_history(history: &mut Vec<subcast_core::llm::Message>) {
    const MARK: &str = "\n[…中间省略…]\n";
    let mut budget: usize = 24_000;
    let mut kept = 0;
    for (offset, turn) in history.iter_mut().rev().enumerate() {
        if budget < 256 {
            break;
        }
        let limit = budget.min(if offset == 0 { 10_000 } else { 4_000 });
        let len = turn.content.chars().count();
        if len > limit {
            let room = limit - MARK.chars().count();
            let mut text: String = turn.content.chars().take(room * 2 / 3).collect();
            text.push_str(MARK);
            text.extend(turn.content.chars().skip(len - (room - room * 2 / 3)));
            turn.content = text;
        }
        budget -= limit.min(len);
        kept += 1;
    }
    history.drain(..history.len() - kept);
    if history.len() > 1 && history[0].role == "assistant" && history[1].role == "user" {
        history.remove(0);
    }
}

#[test]
fn history_keeps_conclusions_without_image_paths() {
    let mut turns: Vec<_> = (0..16)
        .map(|i| subcast_core::llm::Message {
            role: if i % 2 == 0 { "user" } else { "assistant" }.into(),
            content: format!("论点{i}{}结论{i}", "字".repeat(14000)),
        })
        .collect();
    bound_history(&mut turns);
    assert!(
        turns
            .iter()
            .map(|m| m.content.chars().count())
            .sum::<usize>()
            <= 24000
    );
    assert_eq!(turns.first().unwrap().role, "user");
    assert!(turns.last().unwrap().content.ends_with("结论15"));
    let image = super::structured_ui::compact_sip_ui_for_context(
        "```sip-image\nprivate-path\n```\ncaption",
    );
    assert_eq!(image, "（已生成图片）\ncaption");
}
