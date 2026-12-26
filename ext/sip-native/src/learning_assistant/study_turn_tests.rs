//! [INPUT]: 本机临时资料库和临时会话。通过生产写入路径保存合成短答。
//! [OUTPUT]: 合成回答显式标明未使用记忆。提供双出处预测用例的临时原文。核对单段、对读和练习的回执。覆盖双出处的证据顺序、材料冲突及历史回退。
//! [POS]: chat 的幂等用例。从本机书库解析原句。使用无法解析的模型配置校验回执早于模型请求。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use crate::{
    learning_assistant::{heartbeat_md_path, messages_path, picks, rewind_chat},
    rss_db::RssArticle,
    test_state::make_test_state,
};

fn passage(turn_id: &str, source: &str) -> Value {
    json!({
        "question": "How many people responded?",
        "language": "en",
        "studyTurnId": turn_id,
        "streamKey": "assistant:initial",
        "providerId": "fixture-provider-missing",
        "study": {
            "kind": "passage", "id": source, "title": "Field notes", "sourceId": "journal",
            "sourceName": "Journal", "quote": "Exactly 100 students answered."
        }
    })
}

fn record_completed(state: &SipState, payload: &Value, answer: &str) -> Result<AssistantMessage> {
    let question = payload["question"].as_str().unwrap();
    let turn = guided::StudyTurn::from_payload(payload, question)?;
    let ModelTurn { sources, .. } = guided::prepare(state, payload, "", question)?.unwrap();
    let request = begin_assistant_chat(state, payload["streamKey"].as_str());
    let _guard = request.activity.lock();
    request.require_active()?;
    let mut history = load_messages(&state.data_dir);
    save_turn(
        state,
        &mut history,
        question,
        CompletedTurn {
            memory_sources: vec![],
            persona: resolve_persona(&load_config(&state.data_dir), None),
            model_label: Some("Initial model".into()),
            clean_answer: answer.into(),
            picks: sources,
            refs: vec![],
            executed_tools: vec![],
            diff_parts: vec![],
        },
        turn.as_ref(),
        None,
    )
}

const FIRST_QUOTE: &str = "Flashcards helped learners remember isolated terms.";
const SECOND_QUOTE: &str = "Students who described an example applied the concept more often.";
const FIRST_BEFORE: &str = "The first group practiced with printed cards.";
const FIRST_AFTER: &str = "The report did not score spontaneous use.";
const SECOND_BEFORE: &str = "The second group worked with their own examples.";
const SECOND_AFTER: &str = "Only one class completed the follow-up test.";

pub(super) fn pair_fixture(state: &SipState) -> Result<Value> {
    state.rss_db.lock().upsert_articles(&[
        RssArticle {
            id: "pair-first".into(),
            source_id: "printed".into(),
            source_name: "Vocabulary Journal".into(),
            title: "Field notes on flashcards".into(),
            link: "https://example.invalid/flashcards".into(),
            origin: "personal".into(),
            content_html: Some(format!(
                "<p>{FIRST_BEFORE}</p><p>{FIRST_QUOTE}</p><p>{FIRST_AFTER}</p>"
            )),
            ..Default::default()
        },
        RssArticle {
            id: "pair-second".into(),
            source_id: "examples".into(),
            source_name: "Classroom Notebook".into(),
            title: "Examples in use".into(),
            link: "https://example.invalid/examples".into(),
            origin: "obsidian".into(),
            content_html: Some(format!(
                "{SECOND_BEFORE}\n\n{SECOND_QUOTE}\n\n{SECOND_AFTER}\n"
            )),
            ..Default::default()
        },
    ])?;
    Ok(json!({
        "question": "這兩段能一起說明什麼？", "language": "zh-TW", "studyTurnId": "pair-round-1",
        "streamKey": "assistant:pair", "providerId": "fixture-provider-missing",
        "study": {
            "kind": "pair",
            "first": {
                "id": "pair-first", "title": "Field notes on flashcards",
                "sourceId": "printed", "sourceName": "Vocabulary Journal", "quote": FIRST_QUOTE
            },
            "second": {
                "id": "pair-second", "title": "Examples in use",
                "sourceId": "examples", "sourceName": "Classroom Notebook", "quote": SECOND_QUOTE
            }
        },
    }))
}

#[test]
fn guided_replay_reuses_receipt_before_provider_resolution() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let mut input = passage("1797981484551-3-f6a2gm1z", "story-one");
    let original = record_completed(&state, &input, "The denominator is 100 students.")?;
    // 单句导读的旧序列化顺序仍决定原回执编号。
    use sha2::{Digest, Sha256};
    let old_bytes = br#"["How many people responded?",{"kind":"passage","id":"story-one","title":"Field notes","sourceName":"Journal","sourceId":"journal","quote":"Exactly 100 students answered."},"English"]"#;
    assert_eq!(
        original.id,
        format!(
            "a-study-1797981484551-3-f6a2gm1z:{:x}",
            Sha256::digest(old_bytes)
        )
    );
    let path = messages_path(dir.path());
    let history = fs::read_to_string(&path)? + "\n\n";
    fs::write(&path, &history)?;
    // 已有回执不应启动另一个模型，也不应取消与它无关的当前会话。
    let active = begin_assistant_chat(&state, Some("assistant:unrelated"));
    input["streamKey"] = json!("assistant:retry");
    input["providerId"] = json!("another-missing-provider");
    input["model"] = json!("another-model");
    input["personaId"] = json!("another-persona");
    let reply = state.rt.block_on(ask_assistant(&state, &input))?;
    assert_eq!(reply["model"], "Initial model");
    assert_eq!(reply["message"], json!(original));
    assert_eq!(reply["messages"].as_array().unwrap().len(), 2);
    let user_id = reply["messages"][0]["id"].as_str().unwrap();
    assert!(user_id.starts_with("u-study-1797981484551-3-f6a2gm1z:"));
    assert!(original.id.starts_with("a-study-1797981484551-3-f6a2gm1z:"));
    assert_eq!(reply["message"]["picks"][0]["id"], "story-one");
    assert_eq!(
        reply["message"]["picks"][0]["startQuote"],
        "Exactly 100 students answered."
    );
    assert_eq!(fs::read_to_string(path)?, history);
    assert!(!heartbeat_md_path(dir.path()).exists());
    assert!(!user_md_path(dir.path()).exists());
    assert!(active.active());
    Ok(())
}

#[test]
fn guided_replay_distinguishes_identical_questions_and_rejects_changed_material() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let first = passage("local-1", "story-one");
    let second = passage("local-12", "story-two");
    let one = record_completed(&state, &first, "First answer.")?;
    let two = record_completed(&state, &second, "Second answer.")?;
    assert_ne!(one.id, two.id);
    for (input, answer) in [(first.clone(), one), (second, two)] {
        let reply = state.rt.block_on(ask_assistant(&state, &input))?;
        assert_eq!(reply["message"], json!(answer));
    }

    let mut changed_quote = first["study"].clone();
    changed_quote["quote"] = json!("Exactly 99 students answered.");
    for (field, value) in [
        ("question", json!("A different question")),
        ("language", json!("ja")),
        ("study", json!({"kind":"practice"})),
        ("study", passage("local-1", "story-two")["study"].clone()),
        ("study", changed_quote),
    ] {
        let mut conflicting = first.clone();
        conflicting[field] = value;
        let error = state
            .rt
            .block_on(ask_assistant(&state, &conflicting))
            .unwrap_err();
        assert!(error.to_string().contains("学习轮次已关联"), "{error}");
    }
    assert_eq!(load_messages(dir.path()).len(), 4);
    Ok(())
}

#[test]
fn practice_retry_preserves_the_attempt_and_rejects_conflicting_running_turns() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let mut input = json!({
        "question": "My answer was 62 students", "language": "en", "study": {"kind": "practice"},
        "studyTurnId": "practice-1", "providerId": "fixture-provider-missing"
    });
    let turn =
        guided::StudyTurn::from_payload(&input, input["question"].as_str().unwrap())?.unwrap();
    let pending = turn.reserve(dir.path())?;
    let same = turn.reserve(dir.path())?;
    drop(same);
    input["question"] = json!("My answer was 63 students");
    let error = state
        .rt
        .block_on(ask_assistant(&state, &input))
        .unwrap_err();
    assert!(error.to_string().contains("学习轮次已关联"), "{error}");
    drop(pending);

    input["question"] = json!("My answer was 62 students");
    let answer = record_completed(&state, &input, "You identified the correct group.")?;
    // 旧 unit 变体生成的消息编号。新增可选字段后，既有轮次仍命中。
    use sha2::{Digest, Sha256};
    let old_bytes = br#"["My answer was 62 students",{"kind":"practice"},"English"]"#;
    assert_eq!(
        answer.id,
        format!("a-study-practice-1:{:x}", Sha256::digest(old_bytes))
    );
    let reply = state.rt.block_on(ask_assistant(&state, &input))?;
    assert_eq!(reply["message"], json!(answer));
    assert_eq!(reply["messages"][0]["content"], "My answer was 62 students");
    rewind_chat(&state, 1)?;
    let error = state
        .rt
        .block_on(ask_assistant(&state, &input))
        .unwrap_err();
    assert!(error.to_string().contains("历史记录不完整"), "{error}");
    assert_eq!(load_messages(dir.path()).len(), 1);
    Ok(())
}

#[test]
fn structured_practice_persists_short_question_and_reuses_only_the_same_material() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let question = "我的回答『主动复述』\n我理解得准确吗？";
    let mut input = json!({
        "question":question, "language":"zh-CN", "studyTurnId":"highlight-round-2",
        "providerId":"fixture-provider-missing", "study":{"kind":"practice","material":{
            "kind":"highlight", "id":"hl:7", "title":"读书笔记", "sourceId":"reader:32",
            "sourceName":"阅读课程", "quote":"Retrieval helps learners make material their own.",
            "translation":"提取练习能帮助读者内化材料。", "attempt":"主动复述"
        }}
    });
    let answer = record_completed(&state, &input, "主动复述是一个不错的例子。")?;
    input["streamKey"] = json!("assistant:other-attempt");
    let replayed = state.rt.block_on(ask_assistant(&state, &input))?;
    assert_eq!(replayed["message"], json!(answer));
    assert_eq!(replayed["messages"][0]["content"], question);
    assert_eq!(replayed["message"]["picks"][0]["id"], "hl:7");
    assert_eq!(
        replayed["message"]["picks"][0]["actionKind"],
        "study_source"
    );
    assert_eq!(
        replayed["message"]["picks"][0]["startQuote"],
        input["study"]["material"]["quote"]
    );
    assert!(picks::collect_recently_pushed_ids(&load_messages(dir.path())).is_empty());
    for (field, changed) in [
        ("id", "hl:8"),
        ("quote", "A different original passage."),
        ("translation", "另一条翻译"),
        ("attempt", "另一种回答"),
    ] {
        let mut other = input.clone();
        other["study"]["material"][field] = json!(changed);
        let error = state
            .rt
            .block_on(ask_assistant(&state, &other))
            .unwrap_err();
        assert!(error.to_string().contains("学习轮次已关联"), "{error}");
    }
    assert_eq!(load_messages(dir.path()).len(), 2);
    Ok(())
}

#[test]
fn pair_uses_ordered_local_evidence_and_preserves_only_the_visible_stale_quote() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let input = pair_fixture(&state)?;
    let question = input["question"].as_str().unwrap();
    let turn = guided::prepare(&state, &input, "voice", question)?.unwrap();
    assert!(turn.system.contains("用繁體中文回答") && turn.system.contains("研究对象"));
    let fields: Value = serde_json::from_str(&turn.messages[0].content)?;
    assert_eq!(fields["问题"], question);
    let paragraphs = fields["两段"].as_array().unwrap();
    assert_eq!(paragraphs.len(), 2);
    let [first, second] = &turn.sources[..] else {
        panic!("对读短答需要两个出处");
    };
    for (card, evidence, material, before, after) in [
        (
            first,
            &paragraphs[0],
            &input["study"]["first"],
            FIRST_BEFORE,
            FIRST_AFTER,
        ),
        (
            second,
            &paragraphs[1],
            &input["study"]["second"],
            SECOND_BEFORE,
            SECOND_AFTER,
        ),
    ] {
        assert_eq!(card.kind, "article");
        assert_eq!(card.action_kind.as_deref(), Some(guided::SOURCE));
        assert_eq!(Some(card.id.as_str()), material["id"].as_str());
        assert_eq!(Some(card.source_id.as_str()), material["sourceId"].as_str());
        assert_eq!(
            Some(card.source_name.as_str()),
            material["sourceName"].as_str()
        );
        assert_eq!(Some(card.title.as_str()), material["title"].as_str());
        assert_eq!(card.start_quote.as_deref(), material["quote"].as_str());
        assert_eq!(evidence["标题"], material["title"]);
        assert_eq!(evidence["出处"], material["sourceName"]);
        assert_eq!(evidence["原句"], material["quote"]);
        assert_eq!(evidence["前文"], before);
        assert_eq!(evidence["后文"], after);
        let context = card.source_context.as_ref().unwrap();
        assert_eq!(context.before, before);
        assert_eq!(context.after, after);
    }

    // 修改第二篇当前正文，已在屏幕上的引文仍可对读。
    state.rss_db.lock().conn().execute(
        "UPDATE articles SET content_html = ?1 WHERE id = 'pair-second'",
        ["Unrelated text introduced after the reader opened the card."],
    )?;
    let revised = guided::prepare(&state, &input, "voice", question)?.unwrap();
    let fields: Value = serde_json::from_str(&revised.messages[0].content)?;
    assert_eq!(fields["两段"][0], paragraphs[0]);
    assert_eq!(
        fields["两段"][1],
        json!({"标题": "Examples in use", "出处": "Classroom Notebook", "原句": SECOND_QUOTE})
    );
    assert!(revised.sources[0].source_context.is_some());
    assert!(revised.sources[1].source_context.is_none());
    assert_eq!(
        revised.sources[1].start_quote.as_deref(),
        Some(SECOND_QUOTE)
    );
    Ok(())
}

#[test]
fn pair_retry_preserves_receipt_and_rejects_changed_order_or_values() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let mut input = pair_fixture(&state)?;
    let answer = record_completed(&state, &input, "The studies measured different outcomes.")?;
    input["streamKey"] = json!("assistant:retry-pair");
    input["providerId"] = json!("another-missing-provider");
    state.rss_db.lock().conn().execute(
        "UPDATE articles SET content_html = NULL WHERE id = 'pair-second'",
        [],
    )?;
    let replay = state.rt.block_on(ask_assistant(&state, &input))?;
    assert_eq!(replay["message"], json!(answer));
    assert_eq!(replay["messages"][0]["content"], input["question"]);
    assert_eq!(replay["messages"].as_array().unwrap().len(), 2);
    assert!(picks::collect_recently_pushed_ids(&load_messages(dir.path())).is_empty());

    let mut swapped = input.clone();
    swapped["study"]["first"] = input["study"]["second"].clone();
    swapped["study"]["second"] = input["study"]["first"].clone();
    let mut changed = input.clone();
    changed["study"]["second"]["title"] = json!("Another displayed title");
    for conflict in [swapped, changed] {
        let error = state
            .rt
            .block_on(ask_assistant(&state, &conflict))
            .unwrap_err();
        assert!(error.to_string().contains("学习轮次已关联"), "{error}");
    }
    for (field, value) in [
        ("id", json!(" ")),
        ("quote", json!("\n")),
        ("id", json!("pair-first")),
        (
            "quote",
            json!(FIRST_QUOTE.to_uppercase().replace('.', "！")),
        ),
    ] {
        let mut invalid = input.clone();
        invalid["study"]["second"][field] = value;
        let question = input["question"].as_str().unwrap();
        assert!(guided::prepare(&state, &invalid, "", question).is_err());
    }
    assert_eq!(load_messages(dir.path()).len(), 2);
    Ok(())
}
