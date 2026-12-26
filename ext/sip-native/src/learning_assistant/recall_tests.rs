//! [INPUT]: 独立数据目录。通过真实会话与配置写入路径构造问答。
//! [OUTPUT]: 核对模型收到的上下文、回执、跨语言召回、撤回与并发纠正。
//! [POS]: 不连接模型提供商。用生产组装逻辑验证边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use crate::{
    learning_assistant::{
        append_turn, clear_chat, get_state, search_sessions, switch_session, update_config,
    },
    test_state::make_test_state,
};

fn ask(state: &SipState, q: &str) -> Result<ModelTurn> {
    let request = begin_assistant_chat(state, None);
    conversation(state, &request, "", "zh-CN", q)
}
fn append(state: &SipState, q: &str, a: &str) -> Result<()> {
    append_turn(state, &json!({"userContent":q,"assistantContent":a}))?;
    Ok(())
}

#[test]
fn recall_finds_paraphrases_and_persists_exact_source() -> Result<()> {
    let root = tempfile::tempdir()?;
    let state = make_test_state(root.path());
    append(
        &state,
        "用间隔重复来背单词有用吗？",
        "在第二天和第七天测试自己。",
    )?;
    let id = load_messages(root.path())[0].id.clone();
    append(&state, "跟读怎么练习？", "先听录音然后模仿语气。")?;
    append(&state, "保存我的联络方式 a@example.org", "不记入摘要。")?;
    append(
        &state,
        "关于练习的图片",
        "\u{60}\u{60}\u{60}sip-image\nprivate_path",
    )?;
    let switched = switch_session(&state, &json!({"from":"main","target":""}))?;
    let active = &switched["sessions"]["active"];
    let summary = switched["sessions"]["others"][0]["summary"]
        .as_str()
        .unwrap();
    assert!(summary.contains("第七天") && summary.contains("模仿语气"));
    assert!(!summary.contains("example.org") && !summary.contains("private_path"));
    let hits = search_sessions(&state, &json!({"query":"spaced repetition"}))?;
    assert_eq!(hits[0]["messageId"], id);
    let q = "还记得之前的遗忘曲线吗？";
    let turn = ask(&state, q)?;
    assert!(turn.system.contains("第七天") && !turn.system.contains("模仿语气"));
    let past = turn
        .memory_sources
        .iter()
        .find(|s| s.kind == "past")
        .unwrap();
    assert_eq!(
        (&past.session_id, &past.message_id),
        (&"main".to_string(), &id)
    );
    let mut messages = vec![];
    save_turn(
        &state,
        &mut messages,
        q,
        CompletedTurn {
            memory_sources: turn.memory_sources,
            persona: resolve_persona(&load_config(root.path()), None),
            model_label: Some("本机模拟".into()),
            clean_answer: "当时讨论了一个复习方案".into(),
            picks: vec![],
            refs: vec![],
            executed_tools: vec![],
            diff_parts: vec![],
        },
        None,
        None,
    )?;
    let saved = get_state(&state)?;
    let receipt = &saved["messages"][1]["memorySources"];
    assert!(
        receipt
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["messageId"] == id)
    );
    assert!(!receipt.to_string().contains("第七天"));
    for query in [
        "你好",
        "不想再提间隔重复",
        "请记住我喜欢间隔重复",
        "台风为什么会形成？",
        "不要引用历史，间隔重复如何使用？",
        "Without memory, explain spaced repetition",
    ] {
        assert!(
            !ask(&state, query)?
                .memory_sources
                .iter()
                .any(|s| s.kind == "past"),
            "{query}"
        );
    }
    assert!(
        ask(&state, "Do you remember spaced repetition?")?
            .system
            .contains("第七天")
    );
    for patch in [
        json!({"crossSessionEnabled":false}),
        json!({"crossSessionEnabled":true,"learningHistoryEnabled":false}),
    ] {
        update_config(&state, &patch)?;
        assert!(!ask(&state, q)?.system.contains("第七天"));
        assert_eq!(
            search_sessions(&state, &json!({"query":"间隔重复"}))?[0]["messageId"],
            id
        );
    }
    switch_session(&state, &json!({"from":active,"target":"main"}))?;
    clear_chat(&state)?;
    switch_session(&state, &json!({"from":"main","target":active}))?;
    assert_eq!(
        search_sessions(&state, &json!({"query":"间隔重复"}))?,
        json!([])
    );
    Ok(())
}

#[test]
fn corrections_invalidate_saved_instructions_and_guard_concurrent_writes() -> Result<()> {
    let root = tempfile::tempdir()?;
    let state = make_test_state(root.path());
    let old = "多读海洋生态";
    update_config(&state, &json!({"memoryMarkdown":old}))?;
    append(&state, "帮我记住多读海洋生态", "已记住多读海洋生态")?;
    let mut messages = load_messages(root.path());
    messages[1].memory_diff = Some("已更新阅读记忆".into());
    save_messages(root.path(), &messages)?;
    let first = ask(&state, "下次读什么？")?;
    assert!(first.system.contains(old));
    let changed = "多读河岸修复";
    update_config(
        &state,
        &json!({"expectedMemoryMarkdown":old,"memoryMarkdown":changed}),
    )?;
    assert!(
        update_config(
            &state,
            &json!({"expectedMemoryMarkdown":old,"memoryMarkdown":"迟到覆盖"})
        )
        .is_err()
    );
    let next = ask(&state, "下次读什么？")?;
    assert!(next.system.contains(changed) && !next.system.contains(old));
    assert!(next.messages.iter().all(|m| !m.content.contains(old)));
    assert!(
        !next
            .memory_sources
            .iter()
            .any(|s| s.kind == "memory" && s.version == Source::memory(old).version)
    );
    update_config(
        &state,
        &json!({"expectedMemoryMarkdown":changed,"memoryMarkdown":""}),
    )?;
    let long = format!(
        "## 关注领域\n- 河岸修复\n{}\n- 语言学习",
        "- 局部材料\n".repeat(1000)
    );
    let selected = recall::preferences(&long, "如何学习河岸修复？", 1400);
    assert!(
        selected.contains("河岸修复")
            && selected.contains("语言学习")
            && selected.chars().count() <= 1400
    );
    let last = ask(&state, "下次读什么？")?;
    assert!(!last.memory_sources.iter().any(|s| s.kind == "memory"));
    assert!(!last.system.contains(changed));
    assert_eq!(load_messages(root.path()).len(), 2);
    Ok(())
}

#[test]
fn active_summary_covers_only_omitted_turns_and_materials_are_local() -> Result<()> {
    let root = tempfile::tempdir()?;
    let state = make_test_state(root.path());
    for i in 0..10 {
        append(
            &state,
            &format!("第{i}轮关于架构的讨论"),
            &format!("第{i}轮做出的决策"),
        )?;
    }
    let turn = ask(&state, "请回顾前面的讨论")?;
    assert!(turn.system.contains("第0轮做出的决策"));
    assert!(!turn.system.contains("第9轮做出的决策"));
    assert_eq!(
        turn.memory_sources
            .iter()
            .filter(|s| s.kind == "summary")
            .count(),
        2
    );
    assert_eq!(turn.messages.len(), 17);
    let s = Source::material(
        "learning",
        "[原文](sip://open/article/123) [外部](https://example.org)",
    );
    assert_eq!(s.links.len(), 1);
    Ok(())
}
