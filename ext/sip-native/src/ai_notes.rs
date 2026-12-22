/**
 * [INPUT]: depends on state::SipState, subcast_core::{llm, ops, settings}, anyhow, serde_json, chrono
 * [OUTPUT]: refine_chat_note 提炼完整选区。超出输入上限时，在模型调用前提示缩小批次
 * [POS]: Backend handler for `/ai/refine-note` shared by Article, Book, and Media AI companion multi-select note bars
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Result, anyhow};
use serde_json::{Value, json};
use subcast_core::{llm, ops, settings};

use crate::state::SipState;

const MAX_CONTEXT_CHARS: usize = 16_000;
const MESSAGE_SEPARATOR: &str = "\n\n---\n\n";

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

pub(crate) fn strip_thinking_blocks(raw: &str) -> String {
    let mut out = raw.to_string();
    loop {
        let Some(open) = out.find("<think>") else {
            break;
        };
        let after_open = open + "<think>".len();
        if let Some(rel_close) = out[after_open..].find("</think>") {
            let close_end = after_open + rel_close + "</think>".len();
            out.replace_range(open..close_end, "");
        } else {
            out.truncate(open);
            break;
        }
    }
    out.trim().to_string()
}

pub(crate) fn strip_outer_code_fence(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = match rest.find('\n') {
            Some(idx) => &rest[idx + 1..],
            None => return trimmed.to_string(),
        };
        if let Some(body) = after_lang.trim_end().strip_suffix("```") {
            return body.trim().to_string();
        }
    }
    trimmed.to_string()
}

pub(crate) fn extract_title_and_body(raw: &str, fallback_title: &str) -> (String, String) {
    let cleaned = strip_outer_code_fence(&strip_thinking_blocks(raw));
    let mut lines = cleaned.lines();
    let first_non_empty = lines.by_ref().find(|l| !l.trim().is_empty());

    if let Some(first) = first_non_empty {
        let t = first.trim();
        if let Some(heading) = t.strip_prefix("# ") {
            let trimmed_heading = heading.trim();
            let title = trimmed_heading
                .strip_prefix('《')
                .and_then(|s| s.strip_suffix('》'))
                .map(str::trim)
                .unwrap_or(trimmed_heading);
            let rest = lines.collect::<Vec<_>>().join("\n").trim().to_string();
            let final_title = if title.is_empty() {
                fallback_title.to_string()
            } else {
                truncate_chars(title, 36)
            };
            return (final_title, if rest.is_empty() { cleaned } else { rest });
        }
    }

    (truncate_chars(fallback_title, 36), cleaned)
}

fn build_messages_digest(payload: &Value) -> Result<(String, usize)> {
    let arr = payload
        .get("messages")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("缺少要提炼的对话消息"))?;
    let mut parts: Vec<String> = Vec::new();
    let mut total_chars = 0usize;
    for item in arr {
        let role = item
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("assistant");
        let raw_content = item.get("content").and_then(Value::as_str).unwrap_or("");
        let content = strip_thinking_blocks(raw_content);
        let source_quote = item
            .get("sourceQuote")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if content.is_empty() && source_quote.is_empty() {
            return Err(anyhow!("所选消息包含没有正文的条目，请取消勾选该条后重试"));
        }
        let mut block = String::new();
        let role_label = if role == "user" {
            "【用户提问】"
        } else {
            "【AI 回答】"
        };
        block.push_str(role_label);
        if !source_quote.is_empty() {
            block.push_str("\n原文引用：");
            block.push_str(source_quote);
        }
        if !content.is_empty() {
            block.push('\n');
            block.push_str(&content);
        }
        if !parts.is_empty() {
            total_chars += MESSAGE_SEPARATOR.len();
        }
        total_chars += block.chars().count();
        if total_chars > MAX_CONTEXT_CHARS {
            return Err(anyhow!(
                "所选消息超过 AI 提炼输入上限（{MAX_CONTEXT_CHARS} 字符），请减少勾选的消息数量后重试"
            ));
        }
        parts.push(block);
    }
    if parts.is_empty() {
        return Err(anyhow!("所选消息内容为空，无法提炼笔记"));
    }
    let count = parts.len();
    Ok((parts.join(MESSAGE_SEPARATOR), count))
}

pub async fn refine_chat_note(state: &SipState, payload: &Value) -> Result<Value> {
    let source_title = payload
        .get("sourceTitle")
        .or_else(|| payload.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let kind_label = payload
        .get("kindLabel")
        .and_then(Value::as_str)
        .unwrap_or("内容")
        .trim();
    let provider_id = payload
        .get("providerId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let model = payload
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (digest, msg_count) = build_messages_digest(payload)?;

    let resolved = settings::resolve_chat_provider(&state.subcast, provider_id, model)
        .ok()
        .filter(settings::provider_ready)
        .or_else(|| {
            settings::resolve_guide_provider(&state.subcast, None, None)
                .ok()
                .filter(settings::provider_ready)
        })
        .ok_or_else(|| {
            anyhow!("请先在「设置 → AI 模型与本机工具」配置模型 API Key 后再使用 AI 提炼笔记")
        })?;

    let fallback_title = if source_title.is_empty() {
        format!("{kind_label} · AI 伴读笔记")
    } else {
        format!("《{}》伴读笔记", truncate_chars(source_title, 20))
    };

    let source_header = if source_title.is_empty() {
        format!("来源类型：{kind_label}")
    } else {
        format!("来源{kind_label}：《{source_title}》")
    };

    let system = "你是 Sip（细品）的资深阅读笔记编辑。请将用户从 AI 伴读对话中勾选的若干条提问与回答，提炼为一篇干净、高信息密度、日后愿意反复翻阅的中文 Markdown 阅读笔记。\n\n严格遵守以下要求：\n1. 只输出纯 Markdown 正文，不要加任何开场白、寒暄或外层 ```markdown 代码围栏。\n2. 第一行必须是 `# <精炼标题>`（10–28 字，直接点明核心主题或洞见）。\n3. 正文去除来回追问、客套话与重复表述，按内容自然组织为 2–4 个清晰小节（如 `## 核心结论`、`## 关键论据与引用`、`## 启发与行动` 或更贴合主题的标题）。\n4. 忠实保留所选对话里的关键事实、数字、专有名词、原文引用（可用 `> ` 引用）以及 `[mm:ss]` 时间戳（如果存在）。不要编造对话中未出现的结论。\n5. 语气克制、清晰、像成熟编辑整理好的读书卡片。";

    let user_content = format!(
        "{source_header}\n所选片段数量：{msg_count} 条\n\n以下是用户勾选的伴读对话内容：\n\n{digest}"
    );

    let req_id = format!("ai-refine-note:{}", chrono::Utc::now().timestamp_millis());
    let sink = state.stream_sink(None);
    let raw = ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        system,
        &[llm::Message {
            role: "user".to_string(),
            content: user_content,
        }],
        Some(1600),
        None,
        None,
        &sink,
    )
    .await?;

    let (title, markdown) = extract_title_and_body(&raw, &fallback_title);
    if markdown.trim().is_empty() {
        return Err(anyhow!("模型未返回有效笔记内容，请重试"));
    }

    Ok(json!({
        "title": title,
        "markdown": markdown,
        "model": resolved.provider.model,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_thinking_blocks_handles_closed_and_unclosed_tags() {
        let closed = "<think>\n内部推理\n</think>\n\n# 标题\n正文";
        assert_eq!(strip_thinking_blocks(closed), "# 标题\n正文");

        let unclosed = "前置内容<think>未闭合推理";
        assert_eq!(strip_thinking_blocks(unclosed), "前置内容");
    }

    #[test]
    fn strip_outer_code_fence_unwraps_markdown_fence() {
        let fenced = "```markdown\n# 核心结论\n- 要点一\n```";
        assert_eq!(strip_outer_code_fence(fenced), "# 核心结论\n- 要点一");
    }

    #[test]
    fn digest_rejects_selection_when_the_last_message_exceeds_the_limit() {
        let prefix_chars = "【用户提问】\n".chars().count()
            + MESSAGE_SEPARATOR.len()
            + "【AI 回答】\n".chars().count();
        let first = "甲".repeat(MAX_CONTEXT_CHARS - prefix_chars - 2);
        let payload = |last: &str| {
            json!({ "messages": [
                { "role": "user", "content": first },
                { "role": "assistant", "content": last },
            ] })
        };

        let (digest, count) = build_messages_digest(&payload("乙丙")).unwrap();
        assert_eq!(count, 2);
        assert_eq!(digest.chars().count(), MAX_CONTEXT_CHARS);
        assert!(digest.ends_with("乙丙"));
        let error = build_messages_digest(&payload("乙丙丁")).unwrap_err();
        assert!(error.to_string().contains("减少勾选的消息数量"));
    }

    #[test]
    fn digest_preserves_long_quotes_and_rejects_empty_selected_messages() {
        let quote = "正文".repeat(500);
        let payload = json!({ "messages": [
            { "role": "user", "content": "提问", "sourceQuote": quote },
        ] });
        let (digest, count) = build_messages_digest(&payload).unwrap();
        assert_eq!(count, 1);
        assert!(digest.contains(&quote));

        let payload = json!({ "messages": [
            { "role": "user", "content": "提问" },
            { "role": "assistant", "content": "<think>只有分析</think>" },
        ] });
        let error = build_messages_digest(&payload).unwrap_err();
        assert!(error.to_string().contains("没有正文"));
    }

    #[test]
    fn extract_title_and_body_splits_heading_and_falls_back() {
        let (title, body) = extract_title_and_body(
            "<think>x</think>\n```md\n# 《注意力》的本质\n\n## 核心结论\n- 专注是稀缺资源\n```",
            "默认标题",
        );
        assert_eq!(title, "《注意力》的本质");
        assert!(body.starts_with("## 核心结论"));

        let (wrapped_title, _) = extract_title_and_body("# 《深度工作》\n正文", "默认标题");
        assert_eq!(wrapped_title, "深度工作");

        let (fb_title, fb_body) = extract_title_and_body("直接一段正文没有标题。", "默认标题");
        assert_eq!(fb_title, "默认标题");
        assert_eq!(fb_body, "直接一段正文没有标题。");
    }
}
