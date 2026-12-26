//! [INPUT]: test_state 提供临时三库。Tokio 回环服务捕获原生模型请求。
//! [OUTPUT]: 核对九位助理的交谈规则、跨月问答、主动短聊与拒答。核对播客问答参数和长段落译文。
//! [POS]: 从学习助理与媒体入口发起请求。仅向回环地址发送合成数据。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{media, test_state::make_test_state, walk_translation};
use serde_json::{Value, json};
use std::time::Duration;
use subcast_core::{
    db,
    model::{Episode, short_hash},
    translate::LineParts,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

async fn capture_chat(server: TcpListener) -> Value {
    capture_reply(server, "节目说九点开馆。").await
}

pub(crate) async fn capture_reply(server: TcpListener, text: &'static str) -> Value {
    let (stream, _) = server.accept().await.unwrap();
    let mut reader = BufReader::new(stream);
    let mut length = None;
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).await.unwrap() > 0);
        if line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = Some(value.trim().parse::<usize>().unwrap());
            }
        }
    }
    let mut body = vec![0; length.unwrap()];
    reader.read_exact(&mut body).await.unwrap();
    let answer =
        json!({"choices":[{"message":{"content":text},"finish_reason":"stop"}]}).to_string();
    let http = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}",
        answer.len()
    );
    reader.get_mut().write_all(http.as_bytes()).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

#[test]
fn podcast_question_uses_selected_model_and_keeps_user_instruction() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    state.rt.block_on(async {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let cfg = json!({
            "providers": {"ollama": {"baseUrl":format!("http://{}/v1",server.local_addr().unwrap()),"model":"unused-default"}},
            "chatPrompt":"先给出时间，再解释。", "chatPromptOn":true, "uiLang":"en"
        });
        {
            let mut conn = state.subcast.db.lock();
            db::set_setting(&conn, "app", &cfg.to_string()).unwrap();
            db::upsert_episodes(&mut conn, &[Episode {
                id:"episode-fixture".into(), guid:"episode-fixture".into(), show_id:"single".into(),
                title:"图书馆".into(), notes:Some("本期提到图书馆九点开馆。".into()),
                ..Default::default()
            }]).unwrap();
        }
        let request = tokio::spawn(capture_chat(server));
        let call = media::ask_episode(&state, "episode-fixture", "几点开馆？", true,
            Some("ollama"), Some("selected-model"), None, true);
        let result = tokio::time::timeout(Duration::from_secs(8), call).await.unwrap().unwrap();
        let sent = request.await.unwrap();
        assert_eq!(sent["model"], "selected-model");
        let system = sent["messages"][0]["content"].as_str().unwrap();
        assert!(system.contains("先给出时间，再解释。"));
        assert!(system.contains("本期提到图书馆九点开馆。"));
        assert_eq!(sent["messages"][1]["content"], "几点开馆？");
        assert_eq!(result["answer"], "节目说九点开馆。");
        assert_eq!(result["chat"].as_array().unwrap().len(), 2);
    });
}

#[test]
fn assistant_personas_share_history_without_unsolicited_picks() -> anyhow::Result<()> {
    use crate::learning_assistant::{ask_assistant, get_state};
    use std::sync::Arc;

    let dir = tempfile::tempdir()?;
    let state = Arc::new(make_test_state(dir.path()));
    let initial = get_state(&state)?;
    let presets = initial["presets"].as_array().unwrap();
    let templates = initial["templates"].as_array().unwrap();
    assert_eq!(presets.len(), 3);
    assert_eq!(templates.len(), 6);
    let all_specs: Vec<&serde_json::Value> = presets.iter().chain(templates.iter()).collect();
    // 预留一集可推荐的播客，避免空库掩盖误推荐。
    let episode = Episode {
        id: "home".into(),
        guid: "home".into(),
        show_id: "single".into(),
        title: "家乡的声音".into(),
        ..Default::default()
    };
    db::upsert_episodes(&mut state.subcast.db.lock(), &[episode])?;
    let profile = dir.path().join("assistant/USER.md");
    let saved_profile =
        "我想听懂外婆的方言。\n<!--SIP_DOSSIER_START-->账号快照占位<!--SIP_DOSSIER_END-->";
    std::fs::create_dir_all(profile.parent().unwrap())?;
    std::fs::write(&profile, saved_profile)?;
    let first = "今天听了播客，有点想家，想起了门口那棵枣树。";
    state.rt.block_on(async {
        for (i, preset) in all_specs.iter().enumerate() {
            let id = preset["id"].as_str().unwrap();
            let name = preset["defaultName"].as_str().unwrap();
            let server = TcpListener::bind("127.0.0.1:0").await?;
            let url = format!("http://{}/v1", server.local_addr()?);
            let cfg = json!({"providers": {"ollama": {"baseUrl": url, "model": "fixture"}}});
            db::set_setting(&state.subcast.db.lock(), "app", &cfg.to_string())?;
            let question = if i == 0 {
                first
            } else {
                "今天听了播客，有点想家"
            };
            let input = json!({
                "providerId": "ollama", "personaId": id, "language": "zh-CN", "question": question
            });
            let request = tokio::spawn(capture_chat(server));
            tokio::time::timeout(Duration::from_secs(8), ask_assistant(&state, &input)).await??;
            let sent = request.await?;
            let messages = sent["messages"].as_array().unwrap();
            let system = messages[0]["content"].as_str().unwrap();
            assert_eq!(messages[0]["role"], "system");
            assert!(system.contains("【这次交谈】"), "{id}");
            assert!(system.contains(name), "{id}");
            assert!(system.contains("我想听懂外婆的方言。"), "{id}");
            assert!(!system.contains("账号快照占位"), "{id}");
            assert!(!system.contains("【阅读候选】"), "{id}");
            let last = messages.last().unwrap();
            assert_eq!(last["role"], "user");
            assert_eq!(last["content"], question);
            if i == 1 {
                assert!(
                    messages
                        .iter()
                        .any(|m| m["role"] == "user" && m["content"] == first)
                );
            }
        }
        Ok::<_, anyhow::Error>(())
    })?;
    assert_eq!(std::fs::read_to_string(&profile)?, saved_profile);
    let saved = get_state(&state)?;
    for (i, preset) in all_specs.iter().enumerate() {
        assert_eq!(saved["messages"][2 * i + 1]["personaId"], preset["id"]);
    }
    Ok(())
}

#[test]
fn long_cached_paragraph_keeps_every_fragment_and_original_slot() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    let input = vec![
        "".into(),
        "The library opens at nine. ".repeat(205),
        "Last paragraph".into(),
    ];
    let split = LineParts::new(&input, 2400);
    assert!(split.texts.len() > 3);
    {
        let conn = state.subcast.db.lock();
        db::set_setting(&conn, "app", r#"{"bilingualTranslateMode":"google"}"#).unwrap();
        for text in &split.texts {
            let key = short_hash(&format!("zh-CN|{text}"), 24);
            let translated = if text == "Last paragraph" {
                "末段"
            } else {
                "开馆。"
            };
            db::tr_put(&conn, &key, translated).unwrap();
        }
    }
    let (out, source) = state.rt.block_on(walk_translation::translate_lines_batch(
        &state, "", "", &input, false,
    ));
    assert_eq!(source, "cache");
    assert_eq!(
        out,
        [
            None,
            Some("开馆。".repeat(split.texts.len() - 1)),
            Some("末段".into())
        ]
    );
}
