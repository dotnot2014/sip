//! [INPUT]: 各用例独立的临时书库、会话和提醒配置。
//! [OUTPUT]: 核验剪藏出处变更后的退回行为。核验前后文与原句的持久化、缺省兼容和推荐去重。验证首次导入本地笔记即可读到原句。喜欢后保留原卡。核对同名文章换主题、原句反馈、正文证据与历史转载。复验主动推荐和五分钟选读、主动提醒、会话取消、偏好与工具写入。
//! [POS]: 覆盖助理各入口共享的状态约束。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::dialogue::detect_recommend_intent;
use super::heartbeat::{
    begin_heartbeat, finish_heartbeat, heartbeat_kind, read_recent_daily_logs,
    should_heartbeat_speak, write_daily_log,
};
use super::profile::{append_markdown_section, build_reader_dossier, extract_memory_update};
use super::tools::{execute_assistant_tool, extract_tool_calls};
use super::*;
use crate::test_state::make_test_state;
use chrono::Local;
use serde_json::json;

#[test]
fn heartbeat_gatekeeper_respects_disable_quiet_cap_and_backoff() {
    let mut cfg = AssistantConfig::default();
    assert_eq!(
        should_heartbeat_speak(&cfg, 10, "2026-12-22", "2026-W52", false),
        None
    );
    cfg.onboarded = true;
    assert_eq!(
        should_heartbeat_speak(&cfg, 10, "2026-12-22", "2026-W52", false),
        Some("daily_pick")
    );
    // 跨午夜的安静时段。
    assert_eq!(
        should_heartbeat_speak(&cfg, 23, "2026-12-22", "2026-W52", false),
        None
    );
    assert_eq!(
        should_heartbeat_speak(&cfg, 6, "2026-12-22", "2026-W52", false),
        None
    );
    // 关闭提醒。
    cfg.heartbeat_enabled = false;
    assert_eq!(
        should_heartbeat_speak(&cfg, 10, "2026-12-22", "2026-W52", false),
        None
    );
    cfg.heartbeat_enabled = true;
    // 每日上限。
    cfg.proactive_count_date = "2026-12-22".to_string();
    cfg.proactive_count_today = 2;
    assert_eq!(
        should_heartbeat_speak(&cfg, 10, "2026-12-22", "2026-W52", false),
        None
    );
    cfg.proactive_count_today = 0;
    // 连续两次未读后暂停。
    cfg.unread_proactive_streak = 2;
    assert_eq!(
        should_heartbeat_speak(&cfg, 10, "2026-12-22", "2026-W52", false),
        None
    );
    cfg.unread_proactive_streak = 0;
    // 当天已经发送过建议。
    cfg.last_daily_pick_date = "2026-12-22".to_string();
    assert_eq!(
        should_heartbeat_speak(&cfg, 10, "2026-12-22", "2026-W52", false),
        None
    );
    // 周日晚间触发周记。
    assert_eq!(
        should_heartbeat_speak(&cfg, 20, "2026-12-22", "2026-W52", true),
        Some("summary")
    );
}

fn assistant_test_message(id: &str, role: &str, unread: bool) -> AssistantMessage {
    serde_json::from_value(json!({
        "id": id, "role": role, "content": id,
        "createdAt": chrono::Utc::now().timestamp_millis(), "unread": unread
    }))
    .unwrap()
}

#[test]
fn guided_answer_restores_quote_without_marking_a_new_recommendation() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let article = json!({"kind":"passage", "title":"Field notes","sourceId":"site",
        "sourceName":"Research", "id":"survey","quote":"100 students answered."});
    let state = make_test_state(dir.path());
    state
        .rss_db
        .lock()
        .upsert_articles(&[crate::rss_db::RssArticle {
            id: "survey".into(),
            source_id: "site".into(),
            title: "Field notes".into(),
            link: "https://example.org/survey".into(),
            origin: "personal".into(),
            content_html: Some(
                "<p>We invited 200 students. 100 students answered.</p><p>62 used flashcards.</p>"
                    .into(),
            ),
            ..Default::default()
        }])?;
    let turn = guided::prepare(
        &state,
        &json!({"language":"en","study":article}),
        "",
        "Who replied?",
    )?
    .unwrap();
    let evidence: serde_json::Value = serde_json::from_str(&turn.messages[0].content)?;
    assert_eq!(evidence["前文"], "We invited 200 students.");
    assert_eq!(evidence["后文"], "62 used flashcards.");
    let mut answer = assistant_test_message("reply", "assistant", false);
    answer.model = Some("Tutor".into());
    answer.picks = turn.sources;
    save_messages(dir.path(), &[answer])?;
    let mut history = load_messages(dir.path());
    let source = &history[0].picks[0];
    assert_eq!(source.id, "survey");
    let context = source.source_context.as_ref().unwrap();
    assert_eq!(context.before, evidence["前文"]);
    assert_eq!(context.after, evidence["后文"]);
    assert!(picks::evidence(source).contains("100 students answered."));
    assert!(picks::collect_recently_pushed_ids(&history).is_empty());

    // 真正的选读卡仍参与去重。短答不抵消已发生的推荐。
    let mut recommended = history[0].clone();
    recommended.picks[0].action_kind = None;
    history.push(recommended);
    assert!(picks::collect_recently_pushed_ids(&history).contains("survey"));
    Ok(())
}

#[test]
fn assistant_new_chat_and_stop_invalidate_pending_results() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let first = begin_assistant_chat(&state, Some("assistant:first"));
    let second = begin_assistant_chat(&state, Some("assistant:second"));
    assert!(!first.active());
    drop(first);
    assert!(second.active());

    state.subcast.cancel("assistant:second");
    assert!(second.require_active().is_err());
    drop(second);
    assert!(!state.subcast.running("assistant:second"));
    Ok(())
}

#[test]
fn assistant_clear_and_rewind_invalidate_pending_writes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let activity = assistant_activity(&state.data_dir);
    save_messages(
        &state.data_dir,
        &[
            assistant_test_message("u", "user", false),
            assistant_test_message("a", "assistant", false),
        ],
    )?;

    let chat = begin_assistant_chat(&state, None);
    rewind_chat(&state, 1)?;
    assert!(!chat.active());
    assert_eq!(load_messages(&state.data_dir)[0].id, "u");
    drop(chat);

    let heartbeat = begin_heartbeat(&activity, true).unwrap();
    clear_chat(&state)?;
    let now = Local::now();
    let reply = finish_heartbeat(
        &state,
        &heartbeat,
        true,
        "daily_pick",
        &now,
        &now,
        assistant_test_message("old", "assistant", true),
    )?;
    assert_eq!(reply["spoke"], false);
    assert!(load_messages(&state.data_dir).is_empty());
    Ok(())
}

#[test]
fn assistant_heartbeat_does_not_return_after_reenable_or_during_chat() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let activity = assistant_activity(&state.data_dir);
    let old = begin_heartbeat(&activity, false).unwrap();
    update_config(
        &state,
        &json!({ "onboarded": true, "heartbeatEnabled": false }),
    )?;
    update_config(&state, &json!({ "heartbeatEnabled": true }))?;
    let now = Local::now();
    let reply = finish_heartbeat(
        &state,
        &old,
        false,
        "daily_pick",
        &now,
        &now,
        assistant_test_message("old", "assistant", true),
    )?;
    assert_eq!(reply["spoke"], false);
    assert_eq!(reply["config"]["heartbeatEnabled"], true);
    assert!(load_messages(&state.data_dir).is_empty());

    let next = begin_heartbeat(&activity, false).unwrap();
    drop(old);
    assert!(next.active());
    assert!(begin_heartbeat(&activity, true).is_none());
    let chat = begin_assistant_chat(&state, None);
    assert!(!next.active());
    assert!(begin_heartbeat(&activity, true).is_none());
    drop(chat);
    assert!(begin_heartbeat(&activity, false).is_none());
    Ok(())
}

#[test]
fn assistant_heartbeat_uses_latest_history_and_commits_once() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let activity = assistant_activity(&state.data_dir);
    let cfg = AssistantConfig {
        onboarded: true,
        quiet_hours_start: 0,
        quiet_hours_end: 0,
        ..AssistantConfig::default()
    };
    save_config(&state.data_dir, &cfg)?;
    let request = begin_heartbeat(&activity, false).unwrap();
    save_messages(
        &state.data_dir,
        &[assistant_test_message("seen", "assistant", false)],
    )?;

    let now = Local::now();
    let kind = heartbeat_kind(&cfg, &now).unwrap();
    let reply = finish_heartbeat(
        &state,
        &request,
        false,
        kind,
        &now,
        &now,
        assistant_test_message("new", "assistant", true),
    )?;
    assert_eq!(reply["spoke"], true);
    assert_eq!(reply["messages"][0]["id"], "seen");
    assert_eq!(reply["messages"][1]["id"], "new");
    assert_eq!(reply["config"]["proactiveCountToday"], 1);

    let reply = finish_heartbeat(
        &state,
        &request,
        false,
        kind,
        &now,
        &now,
        assistant_test_message("duplicate", "assistant", true),
    )?;
    assert_eq!(reply["spoke"], false);
    assert_eq!(load_messages(&state.data_dir).len(), 2);
    Ok(())
}

#[test]
fn memory_update_directive_strips_cleanly() {
    let raw = "记下来了，以后多找偏工程实现的博客。\n<!--SIP_MEMORY_UPDATE:{\"memoryAppend\":\"优先工程实现博客\",\"heartbeatAppend\":\"安静时段改为 23:00-08:00\"}-->";
    let (clean, mem, hb, _) = extract_memory_update(raw);
    assert_eq!(clean, "记下来了，以后多找偏工程实现的博客。");
    assert_eq!(mem.as_deref(), Some("优先工程实现博客"));
    assert_eq!(hb.as_deref(), Some("安静时段改为 23:00-08:00"));

    let merged = append_markdown_section("# MEMORY\n", "助理对话补充偏好", "优先工程实现博客");
    let merged_again = append_markdown_section(&merged, "助理对话补充偏好", "优先工程实现博客");
    assert_eq!(merged, merged_again);
    assert!(merged.contains("- 优先工程实现博客"));

    let plain = "好的，我记下来了。\n[SIP_MEMORY_ADD] 多找偏底层实现的文章\n[SIP_HEARTBEAT_ADD] 每日 23 点后不发消息\n[SIP_USER_ADD] 独立产品开发者";
    let (clean2, mem2, hb2, usr2) = extract_memory_update(plain);
    assert_eq!(clean2, "好的，我记下来了。");
    assert_eq!(mem2.as_deref(), Some("多找偏底层实现的文章"));
    assert_eq!(hb2.as_deref(), Some("每日 23 点后不发消息"));
    assert_eq!(usr2.as_deref(), Some("独立产品开发者"));
}

#[test]
fn tool_calls_parse_and_update_settings_persists() -> Result<()> {
    let raw = "[SIP_TOOL] sip_update_settings {\"themeId\":\"bone-seal\",\"colorMode\":\"dark\",\"fontSize\":19}\n[SIP_TOOL] sip_list_subscriptions";
    let calls = extract_tool_calls(raw);
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, "sip_update_settings");
    assert_eq!(calls[0].1["themeId"], "bone-seal");
    assert_eq!(calls[1].0, "sip_list_subscriptions");

    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let outcome = execute_assistant_tool(
        &state,
        "sip_update_settings",
        &json!({ "themeId": "bone-seal", "colorMode": "dark", "fontSize": 19 }),
    );
    assert!(outcome.ok);
    let saved = state.rss_db.lock().get_sip_settings();
    assert_eq!(saved.theme_id, "bone-seal");
    assert_eq!(saved.color_mode, "dark");
    assert_eq!(saved.font_size, 19);

    let dossier = build_reader_dossier(&state);
    assert!(dossier.contains("骨瓷朱印"));
    assert!(!dossier.to_lowercase().contains("cookie="));
    Ok(())
}

#[test]
fn unwrap_json_reply_handles_wrapper_and_preserves_markdown() {
    let wrapped = r#"{"reply":"嗨，我在呢。\n\n昨天给你挑了两篇。"}"#;
    assert_eq!(
        unwrap_json_reply(wrapped),
        "嗨，我在呢。\n\n昨天给你挑了两篇。"
    );

    let fenced = "```json\n{\"reply\": \"你好，今天想聊点什么？\"}\n```";
    assert_eq!(unwrap_json_reply(fenced), "你好，今天想聊点什么？");

    let normal = "推荐先看 [测试文章](sip://open/article/abc)。";
    assert_eq!(unwrap_json_reply(normal), normal);
}

#[test]
fn detect_recommend_intent_and_link_encoding() {
    assert_eq!(
        detect_recommend_intent("今天有啥值得看的文章"),
        Some("article")
    );
    assert_eq!(
        detect_recommend_intent("最近有啥好听的播客或视频吗"),
        Some("media")
    );
    assert_eq!(detect_recommend_intent("推荐几本电子书"), Some("book"));
    assert_eq!(detect_recommend_intent("帮我解释下这个概念"), None);
    assert_eq!(
        sip_open_link("episode", "ep 1/2#a?b(c)"),
        "sip://open/media/ep%201%2F2%23a%3Fb%28c%29"
    );
}

#[test]
fn persona_override_and_config_persist() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let _ = update_config(
        &state,
        &json!({
            "onboarded": true,
            "activePersonaId": "capybara-zen",
            "personaOverride": { "id": "capybara-zen", "name": "卡皮巴拉" }
        }),
    )?;
    let st = get_state(&state)?;
    assert_eq!(st["config"]["onboarded"], true);
    assert_eq!(st["activePersona"]["id"], "capybara-zen");
    assert_eq!(st["activePersona"]["name"], "卡皮巴拉");
    assert!(assistant_md_path(&state.data_dir).exists());
    assert!(heartbeat_md_path(&state.data_dir).exists());
    Ok(())
}

#[test]
fn daily_log_writes_and_reads_back() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let text = write_daily_log(&state, "2026-12-22")?;
    assert!(text.contains("# 2026-12-22 阅读与学习日志"));
    let logs = read_recent_daily_logs(&state.data_dir, 5);
    assert!(!logs.is_empty());
    assert_eq!(logs[0].0, "2026-12-22");
    Ok(())
}

#[test]
fn preference_labels_use_a_whole_topic_visible_on_the_card() {
    use super::profile::matching_topic;
    let topics = "- AI\n- 河流\n- 河流生态修复";
    assert_eq!(matching_topic(topics, "Brain health", None, ""), None);
    assert_eq!(matching_topic(topics, "Practical AI", None, ""), Some("AI"));
    assert_eq!(
        matching_topic(topics, "River notes", Some("河流生态修复实践"), ""),
        Some("河流生态修复")
    );
    assert_eq!(
        matching_topic(topics, "工程案例", None, "恢复河流湿地"),
        Some("河流")
    );
}

#[test]
fn switching_topics_finds_another_passage_even_when_title_and_summary_match() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let now = chrono::Utc::now().timestamp_millis();
    let practice =
        "Delayed retrieval practice lets the class check what they can remember without looking.";
    let rain =
        "A shallow rain garden keeps runoff from crossing the pavement when the street floods.";
    let summary = "We compared two changes to the same routine and wrote down the results.";
    let rows = [
        (
            "index",
            "    This code mentions retrieval practice and rain garden without covering either.",
        ),
        ("water", rain),
        ("class", practice),
    ]
    .map(|(name, text)| crate::rss_db::RssArticle {
        id: name.into(),
        origin: "obsidian".into(),
        source_id: "field".into(),
        source_name: "剪藏".into(),
        link: format!("https://example.org/{name}"),
        title: "Notes from a small field trial".into(),
        summary: summary.into(),
        published_ts: now - if name == "index" { 0 } else { 3_600_000 },
        content_html: Some(format!("{}{text}", format!("{summary}\n\n").repeat(15))),
        ..Default::default()
    });
    state.rss_db.lock().upsert_articles(&rows)?;
    let input = json!({"question":"我只有五分钟","quickRead":true,"providerId":"unconfigured","language":"zh-CN"});
    for (topic, name, text) in [
        ("retrieval practice", "class", practice),
        ("rain garden", "water", rain),
    ] {
        let settings = json!({"memoryMarkdown":format!("## 想多看\n- {topic}\n")});
        let daily = update_config(&state, &settings)?;
        assert_eq!(daily["nextStep"]["targetId"], name);
        assert_eq!(daily["nextStep"]["reasonDetail"], topic);
        assert_eq!(daily["nextStep"]["startQuote"], text);
        assert!(daily["nextStep"]["sourceExcerpt"].is_null());
        assert_eq!(get_next_step(&state)?["nextStep"], daily["nextStep"]);
        let reply = state.rt.block_on(ask_assistant(&state, &input))?;
        let card = &reply["message"]["picks"][0];
        assert_eq!(card["id"], name);
        assert_eq!(card["reasonSubject"], topic);
        assert_eq!(card["startQuote"], text);
        assert_eq!(card["sampleOnly"], false);
    }
    // 标题相同且正文也一样的转载不得重新出现。即使换 URL 也一样。
    let mut copy = rows[1].clone();
    copy.id = "reprint".into();
    copy.link = "https://example.org/copy".into();
    state.rss_db.lock().upsert_articles(&[copy])?;
    let next = picks::recommend(
        &state,
        &load_messages(&state.data_dir),
        "article",
        1,
        Some(5),
        1,
    );
    assert!(
        !next
            .iter()
            .any(|card| matches!(card.id.as_str(), "water" | "class" | "reprint"))
    );
    Ok(())
}

#[test]
fn article_feedback_selects_a_new_passage_without_a_written_profile() -> Result<()> {
    for (action, expected) in [("more_like", "bread"), ("not_interested", "birds")] {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let now = chrono::Utc::now().timestamp_millis();
        let original = "制作酸面团时，野生酵母会利用面粉中的糖分让面团膨胀。";
        let bread = "野生酵母发酵的速度取决于面团温度和面粉中的糖分。";
        let birds = "沿海湿地的消失会影响候鸟迁徙时的停留时间。";
        let lead = "一组研究者在同一个季节里做了多次观察，并把细微的差别一一记了下来。";
        let rows = [("first", original), ("bread", bread), ("birds", birds)].map(|(id, quote)| {
            crate::rss_db::RssArticle {
                id: id.into(),
                title: "本周观察记录与心得".into(),
                origin: "obsidian".into(),
                link: format!("https://example.org/{id}"),
                source_id: "notes".into(),
                published_ts: now - if id == expected { 7_200_000 } else { 3_600_000 },
                summary: lead.into(),
                content_html: Some(format!("{}{quote}", format!("{lead}\n\n").repeat(15))),
                ..Default::default()
            }
        });
        state.rss_db.lock().upsert_articles(&rows)?;
        state.rss_db.lock().set_read("first", true)?;
        let daily = record_next_step_action(
            &state,
            &json!({
                "key":"article:first","action":action,"title":rows[0].title,
                "sourceId":"notes","startQuote":original
            }),
        )?;
        let step = &daily["nextStep"];
        assert_eq!(step["targetId"], expected, "{action} {step}");
        let cards = picks::recommend(&state, &[], "article", 1, Some(5), 1);
        assert_eq!(cards[0].id, expected, "{action}");
        if action == "more_like" {
            assert_eq!(step["startQuote"], bread);
            assert_eq!(step["reasonCode"], "liked_passage");
            assert_eq!(step["reasonDetail"], "野生酵母");
            assert_eq!(cards[0].start_quote.as_deref(), Some(bread));
            assert_eq!(cards[0].reason_code.as_deref(), Some("liked"));
            assert_eq!(cards[0].reason_subject.as_deref(), Some("野生酵母"));
        } else {
            assert_ne!(step["reasonCode"], "liked_passage");
            assert_ne!(cards[0].reason_code.as_deref(), Some("liked"));
        }
    }
    Ok(())
}

#[test]
fn daily_respects_body_only_avoidance_and_does_not_promote_links() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let now = chrono::Utc::now().timestamp_millis();
    let articles = [
        (
            "newest",
            "窗边暖和，酵母发酵的速度随之加快，同一批面团也会有差异。",
        ),
        (
            "other",
            "[阅读材料的索引可在这里按日期和编号查找。](https://example.org/酵母发酵)",
        ),
    ]
    .map(|(id, body)| crate::rss_db::RssArticle {
        id: id.into(),
        origin: "obsidian".into(),
        title: "观察笔记".into(),
        source_id: "journal".into(),
        link: format!("https://example.org/{id}"),
        published_ts: now - if id == "other" { 86_400_000 } else { 0 },
        content_html: Some(body.into()),
        ..Default::default()
    });
    state.rss_db.lock().upsert_articles(&articles)?;
    assert_eq!(get_next_step(&state)?["nextStep"]["targetId"], "newest");
    let daily = update_config(&state, &json!({"memoryMarkdown":"## 想少看\n- 酵母发酵"}))?;
    assert_eq!(daily["nextStep"]["targetId"], "other");
    assert_eq!(daily["nextStep"]["reasonCode"], "recent_clipping");
    assert!(daily["nextStep"]["reasonDetail"].is_null());
    Ok(())
}

#[test]
fn five_minutes_offers_a_real_passage_without_a_chat_provider() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let sentence = "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。";
    let now = chrono::Utc::now().timestamp_millis();
    state
        .rss_db
        .lock()
        .upsert_articles(&[crate::rss_db::RssArticle {
            id: "marsh".into(),
            source_id: "field-notes".into(),
            source_name: "自然观察".into(),
            origin: "personal".into(),
            title: "河流生态与水鸟".into(),
            published_ts: now,
            link: "https://example.org/birds".into(),
            summary: "观察河流生态".into(),
            content_html: Some(format!(
                "<p>清晨，雾气渐渐地散开了。岸边的小径上还没有其他人。</p><p>{sentence}</p>\
                 <p>第一次来这里时，我只记下了几种常见的鸟。后来我把观测地点、当天的水位和天气也写在同一张表里，这样每次回来就有了可以比较的记录。</p>\
                 <p>沿着堤岸向南走，几只白鹭正在浅水里觅食。远一些的沙洲上有成群的野鸭，芦苇丛里则时不时传来短促的鸣叫。等了半个小时，才看见藏在草叶间的小鸟。</p>\
                 <p>傍晚整理笔记时，我把听到却没有看到的种类单独列出。下次还要在同一个时间沿原路走一遍，记录哪些位置的水位变了，哪些地方又长出了新的植物。</p>"
            )),
            ..Default::default()
        }])?;
    let input = json!({"question":"我只有五分钟","quickRead":true,"providerId":"unconfigured","language":"zh-CN"});
    let reply = state.rt.block_on(ask_assistant(&state, &input))?;
    let picks = reply["message"]["picks"].as_array().expect("选读卡");
    assert_eq!(picks.len(), 1);
    assert_eq!(picks[0]["id"], "marsh");
    assert_eq!(picks[0]["startQuote"], sentence);
    assert!(
        picks[0]["estimatedMinutes"]
            .as_i64()
            .is_some_and(|v| (1..=5).contains(&v))
    );
    assert_eq!(picks[0]["sampleOnly"], false);
    assert!(reply["message"]["model"].is_null());
    assert_eq!(load_messages(&state.data_dir).len(), 2);
    let second = state.rt.block_on(ask_assistant(&state, &input))?;
    assert_ne!(second["message"]["picks"][0]["id"], "marsh");
    assert_eq!(load_messages(&state.data_dir).len(), 4);
    Ok(())
}

#[test]
fn practice_checks_the_actual_clip_before_attaching_evidence() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let vault = tempfile::tempdir()?;
    let path = vault.path().to_string_lossy();
    let quote = "The 60% figure refers to those who finished the study.";
    let after = "Participants who left early did not complete the survey.";
    std::fs::write(
        vault.path().join("study.md"),
        format!(
            "# Survey\n\nWe invited 200 students.\n\n{quote}\n\n{after}\n\n\
             <!-- sip:highlights:start -->\n## Sip 划线与批注\n\n\
             - 「{quote}」 <!-- sip-id:hl:1797984848354:2d9a99c885bd41e7 color:amber -->\n\
             <!-- sip:highlights:end -->\n"
        ),
    )?;
    let source =
        state
            .rss_db
            .lock()
            .upsert_obsidian_source("读书笔记", &path, &path, true, "readonly")?;
    crate::obsidian_source::scan_obsidian_source(&state, &source.id)?;
    let h = state.rss_read().list_highlights_limit(2)?.pop().unwrap();
    let mut payload = json!({"language":"zh-TW", "study":{"kind":"practice", "material":{
        "kind":"highlight","id":h.id, "sourceId":source.id, "sourceName":"读书笔记",
        "title":"Survey", "quote":quote, "cue":"60% 的分母是什么？","attempt":"完成研究的人。退出者没填问卷。",
    }}});
    let turn = guided::prepare(&state, &payload, "", "请帮我看一下。")?.unwrap();
    let fields: serde_json::Value = serde_json::from_str(&turn.messages[0].content)?;
    assert_eq!(fields["原句"], quote);
    assert_eq!(fields["后文"], after);
    assert_eq!(
        turn.sources[0].source_context.as_ref().unwrap().after,
        after
    );
    assert_eq!(turn.sources[0].id, h.id);
    for (field, value) in [("id", "missing"), ("quote", after), ("sourceId", "other")] {
        let previous = payload["study"]["material"][field].take();
        payload["study"]["material"][field] = json!(value);
        let turn = guided::prepare(&state, &payload, "", "请帮我看一下。")?.unwrap();
        assert!(turn.sources[0].source_context.is_none());
        assert!(!turn.messages[0].content.contains("We invited"));
        payload["study"]["material"][field] = previous;
    }
    Ok(())
}

#[test]
fn five_minutes_opens_the_rendered_sentence_from_an_imported_note() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let vault = tempfile::tempdir()?;
    let path = vault.path().to_string_lossy();
    let note = "# 河流生态观察\n\n**河流生态**的变化，能从[沿岸水鸟](https://example.org/birds)的种类与数量中看出来。\n\n";
    let detail = "观察员在同一地点留下日期、温度和当天的降水记录。另一组带着记录重新走了一次，查看哪些物种仍在浅滩停留。\n\n";
    std::fs::write(
        vault.path().join("河流.md"),
        format!("{note}{}", detail.repeat(6)),
    )?;
    let source =
        state
            .rss_db
            .lock()
            .upsert_obsidian_source("野外笔记", &path, &path, true, "readonly")?;
    crate::obsidian_source::scan_obsidian_source(&state, &source.id)?;
    let first = get_next_step(&state)?;
    assert_eq!(first["nextStep"]["reasonCode"], "unread_note");
    assert_eq!(
        first["nextStep"]["startQuote"],
        "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。"
    );
    let step = &first["nextStep"];
    let liked = record_next_step_action(
        &state,
        &json!({
            "key":step["key"], "action":"more_like", "title":step["title"],
            "sourceId":step["sourceId"], "startQuote":step["startQuote"],
        }),
    )?;
    assert_eq!(liked, first, "初次喜欢不能反过来成为推荐自己的理由");
    assert_eq!(get_next_step(&state)?, first);
    let mut settings = state.rss_read().get_sip_settings();
    settings.ai_memory_markdown = "## 想多看\n- 河流生态\n".into();
    state.rss_db.lock().save_sip_settings(&settings)?;
    let daily = get_next_step(&state)?;
    assert_eq!(daily["nextStep"]["title"], "河流生态观察");
    assert_eq!(daily["nextStep"]["reasonCode"], "recent_learning_topic");
    assert_eq!(
        daily["nextStep"]["startQuote"],
        "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。"
    );
    assert!(daily["nextStep"]["sourceExcerpt"].is_null());
    let input = json!({"question":"我只有五分钟","quickRead":true,"providerId":"unconfigured","language":"zh-CN"});
    let reply = state.rt.block_on(ask_assistant(&state, &input))?;
    let card = &reply["message"]["picks"][0];
    assert_eq!(card["title"], "河流生态观察");
    assert_eq!(
        card["startQuote"],
        "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。"
    );
    assert_eq!(card["sampleOnly"], false);
    Ok(())
}

#[test]
fn persona_style_override_replaces_default_tone_and_resets_cleanly() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());

    // Custom name, prompt override, reply length, and deduplicated whitelisted traits.
    let updated = update_config(
        &state,
        &json!({
            "onboarded": true,
            "activePersonaId": "shiba-editor",
            "personaOverride": {
                "id": "shiba-editor",
                "name": "老周",
                "customPrompt": "语气平和耐心，多打生活化的比方。",
                "replyLength": "concise",
                "styleTraits": ["counter_view", "unknown_trait", "counter_view", "link_notes"]
            }
        }),
    )?;
    assert!(
        updated["presets"]
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["defaultPrompt"].as_str().is_some_and(|s| !s.is_empty()))
    );

    let cfg = load_config(&state.data_dir);
    let resolved = resolve_persona(&cfg, None);
    assert_eq!(resolved.name, "老周");
    assert!(resolved.voice_prompt.contains("「老周」"));
    assert!(!resolved.voice_prompt.contains("柴主编"));
    assert!(
        resolved
            .voice_prompt
            .contains("语气平和耐心，多打生活化的比方。")
    );
    // 自定义语气覆盖默认风格，避免两种相反的口吻同时生效。
    assert!(!resolved.voice_prompt.contains("偶尔一针见血"));
    assert!(resolved.voice_prompt.contains("精炼结论"));
    assert!(resolved.voice_prompt.contains("主动补充反方视角或边界条件"));
    assert!(resolved.voice_prompt.contains("优先联想并串联用户过往划线"));
    assert!(resolved.voice_prompt.contains("禁止使用 emoji"));

    let ov = cfg.personas.get("shiba-editor").unwrap();
    assert_eq!(ov.reply_length.as_deref(), Some("concise"));
    assert_eq!(
        ov.style_traits,
        vec!["counter_view".to_string(), "link_notes".to_string()]
    );

    let assistant_md = fs::read_to_string(assistant_md_path(&state.data_dir))?;
    assert!(assistant_md.contains("老周"));
    assert!(assistant_md.contains("语气平和耐心"));

    // Resetting all fields removes the override entry and restores preset defaults.
    let default_style = find_preset("shiba-editor").default_style;
    update_config(
        &state,
        &json!({
            "personaOverride": {
                "id": "shiba-editor",
                "name": "",
                "customPrompt": default_style,
                "replyLength": "balanced",
                "styleTraits": []
            }
        }),
    )?;
    let reset_cfg = load_config(&state.data_dir);
    assert!(!reset_cfg.personas.contains_key("shiba-editor"));
    let reset_resolved = resolve_persona(&reset_cfg, None);
    assert_eq!(reset_resolved.name, "柴主编");
    assert!(reset_resolved.voice_prompt.contains(default_style));
    assert!(!reset_resolved.voice_prompt.contains("精炼结论"));
    Ok(())
}

#[test]
fn custom_persona_crud_default_model_and_limit() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());

    // Create from template with default model bound.
    let created = update_config(
        &state,
        &json!({
            "createPersona": {
                "templateId": "fox-host",
                "providerId": "ollama",
                "model": "qwen2.5:7b"
            }
        }),
    )?;
    assert_eq!(created["presets"].as_array().unwrap().len(), 3);
    assert_eq!(created["templates"].as_array().unwrap().len(), 6);
    assert_eq!(created["activePersona"]["name"], "狐台长");
    assert_eq!(created["activePersona"]["templateId"], "fox-host");
    assert_eq!(created["activePersona"]["providerId"], "ollama");
    assert_eq!(created["activePersona"]["model"], "qwen2.5:7b");
    let new_id = created["activePersona"]["id"].as_str().unwrap().to_string();
    assert!(new_id.starts_with("custom-"));

    let assistant_md = fs::read_to_string(assistant_md_path(&state.data_dir))?;
    assert!(assistant_md.contains("狐台长"));
    assert!(assistant_md.contains("默认模型：ollama / qwen2.5:7b"));

    // Update name, avatar, and clear default model back to following global default.
    let updated = update_config(
        &state,
        &json!({
            "personaOverride": {
                "id": new_id,
                "name": "播客搭子",
                "avatar": "preset:otter-angler",
                "replyLength": "concise",
                "styleTraits": ["conclusion_first"],
                "providerId": "",
                "model": ""
            }
        }),
    )?;
    assert_eq!(updated["activePersona"]["name"], "播客搭子");
    assert_eq!(updated["activePersona"]["avatar"], "preset:otter-angler");
    assert!(updated["activePersona"].get("providerId").is_none());

    // Enforce MAX_CUSTOM_PERSONAS (5).
    for i in 0..4 {
        update_config(
            &state,
            &json!({
                "createPersona": {
                    "templateId": "owl-night",
                    "name": format!("夜读-{i}"),
                    "activate": false
                }
            }),
        )?;
    }
    let overflow = update_config(
        &state,
        &json!({
            "createPersona": { "templateId": "corgi-scout" }
        }),
    );
    assert!(overflow.is_err());

    // Deleting active custom persona falls back cleanly to shiba-editor.
    let after_del = update_config(&state, &json!({ "deletePersonaId": new_id }))?;
    assert_eq!(after_del["activePersona"]["id"], "shiba-editor");
    assert_eq!(
        after_del["config"]["customPersonas"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    Ok(())
}

#[test]
fn legacy_retired_presets_migrate_into_custom_personas() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let state_file = dir.path().join("assistant/state.json");
    fs::create_dir_all(state_file.parent().unwrap())?;
    fs::write(
        &state_file,
        serde_json::to_string_pretty(&json!({
            "onboarded": true,
            "activePersonaId": "fox-host",
            "personas": {
                "otter-angler": {
                    "name": "老钓客",
                    "customPrompt": "只聊耐看的深度文章。",
                    "replyLength": "detailed"
                }
            }
        }))?,
    )?;

    let loaded = get_state(&state)?;
    assert_eq!(loaded["activePersona"]["id"], "fox-host");
    assert_eq!(loaded["activePersona"]["name"], "狐台长");
    assert_eq!(loaded["activePersona"]["templateId"], "fox-host");
    let customs = loaded["config"]["customPersonas"].as_array().unwrap();
    assert_eq!(customs.len(), 2);
    let otter = customs.iter().find(|c| c["id"] == "otter-angler").unwrap();
    assert_eq!(otter["name"], "老钓客");
    assert_eq!(otter["customPrompt"], "只聊耐看的深度文章。");
    assert_eq!(otter["replyLength"], "detailed");
    Ok(())
}

#[test]
fn ask_assistant_uses_persona_default_model_when_request_omits_provider() -> Result<()> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    update_config(
        &state,
        &json!({
            "createPersona": {
                "templateId": "clockwork-bot",
                "providerId": "ollama",
                "model": "persona-model"
            }
        }),
    )?;

    state.rt.block_on(async {
        let server = TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}/v1", server.local_addr()?);
        let cfg = json!({
            "providers": {
                "ollama": { "baseUrl": url, "model": "global-model" }
            }
        });
        subcast_core::db::set_setting(&state.subcast.db.lock(), "app", &cfg.to_string())?;

        let capture = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await?;
            let mut buf = vec![0u8; 64 * 1024];
            let mut data = Vec::new();
            let header_end = loop {
                let n = socket.read(&mut buf).await?;
                if n == 0 {
                    break data.len();
                }
                data.extend_from_slice(&buf[..n]);
                if let Some(pos) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let headers = String::from_utf8_lossy(&data[..header_end]).to_string();
            let content_len = headers
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    k.eq_ignore_ascii_case("content-length")
                        .then(|| v.trim().parse::<usize>().ok())
                        .flatten()
                })
                .unwrap_or(0);
            while data.len() - header_end < content_len {
                let n = socket.read(&mut buf).await?;
                if n == 0 {
                    break;
                }
                data.extend_from_slice(&buf[..n]);
            }
            let body: Value = serde_json::from_slice(&data[header_end..])?;
            let reply = json!({
                "choices": [{ "message": { "role": "assistant", "content": "好的，已记录。" } }]
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                reply.len()
            );
            socket.write_all(resp.as_bytes()).await?;
            Ok::<Value, anyhow::Error>(body)
        });

        let out = ask_assistant(
            &state,
            &json!({ "question": "帮我记一下今天读完了第一章", "language": "zh-CN" }),
        )
        .await?;
        let sent = capture.await??;
        assert_eq!(sent["model"], "persona-model");
        assert_eq!(out["model"], "persona-model");
        Ok::<(), anyhow::Error>(())
    })
}
