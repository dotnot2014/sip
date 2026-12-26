//! [INPUT]: 当前会话目录、聊天窗口和将要移出窗口的消息。dialogue 排除寒暄与临时选择。写入方持有会话锁。
//! [OUTPUT]: 向跨会话检索提供同一问答过滤器。排除偏好写入轮次。带时间与角色的问答摘录。保留一年内最近 480 轮。
//! [POS]: 提供超出可见窗口的原话。只记录读者说过的话和同轮回复，不保存推断。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::super::{atomic_write, sessions};
use super::{AssistantMessage, clean, local_day};
use anyhow::Result;
use chrono::{Local, NaiveDate};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

const LIMIT: usize = 480;
const MAX_FILE: u64 = 3 * 1024 * 1024;

#[derive(Serialize, Deserialize, Debug)]
pub(in super::super) struct Turn {
    pub at: i64,
    pub question: String,
    pub reply: String,
}

fn path(dir: &Path) -> Result<PathBuf> {
    Ok(sessions::current_dir(dir)?.join("learning_turns.json"))
}

pub(in super::super) fn erase(dir: &Path) -> Result<()> {
    match fs::remove_file(path(dir)?) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

fn read(dir: &Path, today: NaiveDate) -> Vec<Turn> {
    let Ok(p) = path(dir) else { return Vec::new() };
    if !fs::metadata(&p).is_ok_and(|m| m.len() <= MAX_FILE) {
        return Vec::new();
    }
    let mut turns: Vec<Turn> = fs::read(p)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    turns.retain(|t| local_day(t.at).is_some_and(|d| (0..365).contains(&(today - d).num_days())));
    turns
}

// 长答优先留下说过的要点。加省略号区隔不连续的片段，不能当作新引语。
fn reminder(raw: &str) -> String {
    let text = clean(raw, 1200);
    let len = text.chars().count();
    if len <= 360 {
        return text;
    }
    let mut quotes = Vec::new();
    for fragment in text.split("**").skip(1).step_by(2).chain(
        text.split(['“', '「'])
            .skip(1)
            .filter_map(|s| s.split_once(['”', '」']).map(|p| p.0)),
    ) {
        if (5..=80).contains(&fragment.chars().count())
            && !quotes.iter().any(|s: &&str| s.contains(fragment))
        {
            quotes.push(fragment);
        }
    }
    if quotes.iter().map(|s| s.chars().count()).sum::<usize>() >= 48 {
        return super::super::truncate_chars(&quotes.join(" … "), 360);
    }
    format!(
        "{} … {}",
        text.chars().take(190).collect::<String>(),
        text.chars().skip(len - 162).collect::<String>()
    )
}

// 只配对相邻的一问一答。跳过自动练习、工具回执和主动消息。
fn pairs(messages: &[AssistantMessage]) -> impl Iterator<Item = Turn> + '_ {
    messages.windows(2).filter_map(|p| pair(&p[0], &p[1]))
}

pub(in super::super) fn pair(ask: &AssistantMessage, reply: &AssistantMessage) -> Option<Turn> {
    if reply.memory_diff.is_some()
        || reply.content.trim_start().starts_with("```sip-image")
        || ask.role != "user"
        || reply.role != "assistant"
        || ask.id.starts_with("u-study")
        || [ask, reply]
            .iter()
            .any(|m| m.kind.as_deref().is_some_and(|k| k != "chat"))
        || !(0..=3_600_000).contains(&reply.created_at.saturating_sub(ask.created_at))
    {
        return None;
    }
    let question = clean(&ask.content, 256);
    if question.chars().count() < 4 || super::super::dialogue::skip_recall(&question) {
        return None;
    }
    Some(Turn {
        at: ask.created_at,
        question,
        reply: if reply.tool_calls.is_empty() {
            reminder(&reply.content)
        } else {
            String::new()
        },
    })
}

pub(in super::super) fn roll_off(
    dir: &Path,
    messages: &[AssistantMessage],
    start: usize,
) -> Result<()> {
    let day = Local::now().date_naive();
    let mut turns = read(dir, day);
    // 滚动边界可能切在问答之间，额外查看一条以保留完整归属。
    turns.extend(
        pairs(&messages[..(start + 1).min(messages.len())])
            .filter(|t| local_day(t.at).is_some_and(|d| (0..365).contains(&(day - d).num_days()))),
    );
    turns.sort_by_key(|t| t.at);
    turns.dedup_by_key(|t| t.at);
    turns.drain(..turns.len().saturating_sub(LIMIT));
    if turns.is_empty() {
        return erase(dir);
    }
    atomic_write(&path(dir)?, &serde_json::to_string(&turns)?)
}

pub(super) fn turns(dir: &Path, messages: &[AssistantMessage], day: NaiveDate) -> Vec<Turn> {
    let mut all = read(dir, day);
    all.extend(pairs(messages));
    all.sort_by_key(|t| t.at);
    all.dedup_by_key(|t| t.at);
    all
}
