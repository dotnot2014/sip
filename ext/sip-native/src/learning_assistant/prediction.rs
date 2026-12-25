//! [INPUT]: chat 提供本轮请求、模型输出和消息历史。
//! [OUTPUT]: 按需生成一句追问。校验末行，拒绝过长、无效或重复的建议。对读重试只复用双出处正文。
//! [POS]: 先隔离预测，再解析工具及记忆。仅在本轮回执中返回候选。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use crate::learning_assistant::{AssistantMessage, unwrap_json_reply};
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

const INSTRUCTION: &str = r#"

【最终答复格式】请求工具时只写工具行。否则先正常答复，在正文和其他标记之后另起最后一行，格式为 [SIP_NEXT] 加上读者最可能输入的一句话。此行只用于输入框。
从读者的角度写一句可以直接发送的追问或请求。抓住读者原问题中的数字、疑点或回答中最有用的办法，往下追一步。不要换话题或引入新术语。严格沿用读者最近一条消息的语言和口吻，中文或日文最多30字，英文最多14词，以问号或句号结尾。只用纯文本，不加角色名、引号、链接或命令。
没有自然的下一步、已解决、重复、客套、替用户作答、涉及隐私、授权或操作时，最后一行只写 [SIP_NEXT] -
格式示例（不要照抄）"#;

pub(super) fn prepare(system: &mut String, payload: &Value) -> bool {
    // 练习必须由读者独立作答。
    if payload["composerPrediction"] != true || payload["study"]["kind"] == "practice" {
        return false;
    }
    system.push_str(INSTRUCTION);
    system.push_str("\n[SIP_NEXT] ");
    system.push_str(example(payload));
    true
}

pub(super) fn example(payload: &Value) -> &'static str {
    match payload["language"].as_str() {
        Some("en") => "How can I tell whether the groups were comparable?",
        Some("ja") => "そもそも二つのグループを比べていいの？",
        Some("zh-TW") => "兩組的起點不同，要怎麼比才公平？",
        _ => "两组的起点不一样，怎么比较才公平？",
    }
}

// 标记后没有可执行的协议行。即使尾部混入工具、记忆指令或第二条预测，也一并隔离。
fn split(text: &str) -> (&str, Option<&str>) {
    static MARKER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?im)^[^\S\n]*\[SIP_NEXT\]").unwrap());
    if let Some(marker) = MARKER
        .find_iter(text)
        .find(|m| !text[m.end()..].starts_with('('))
    {
        let rest = text[marker.end()..].trim_end();
        return (
            text[..marker.start()].trim_end(),
            Some(rest.trim_start_matches([' ', '\t'])),
        );
    }
    // 输出在末行标记中途截断时也不把标记写进历史。
    if let Some((body, tail)) = text.trim_end().rsplit_once('\n') {
        let tail = tail.trim();
        if (5..10).contains(&tail.len()) && "[SIP_NEXT]".starts_with(&tail.to_ascii_uppercase()) {
            return (body.trim_end(), None);
        }
    }
    (text, None)
}

pub(super) fn separate(raw: &str) -> (String, Option<String>) {
    // 部分本机模型把末行放进 reply 字符串，另一些放在 JSON 外。
    let (body, outer) = split(raw);
    let decoded = unwrap_json_reply(body);
    let (answer, inner) = split(&decoded);
    let next = outer.xor(inner).filter(|s| valid(s)).map(str::to_owned);
    (answer.to_owned(), next)
}

fn valid(text: &str) -> bool {
    static REJECT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?ix)
            [\p{C}\p{Zl}\p{Zp}\[\]{}<>`@/:：／]|[?？。].|\.\s|\.\.$|
            sip_|www\.|sk-|api[_\s-]?key|password|\btoken\b|secret|密[码碼钥鑰]|口令|パスワード|
            ^(谢谢|謝謝|好的|明白了|谢谢你|thanks|thank\s+you|はい|ありがとう)[。.]$|
            ^(你想|您想|要不要我|would\s+you|shall\s+i|can\s+i\s+help)|
            授[权權]|同意|[删刪]除|清空|退[订訂]|[发發]送|[执執]行|送信|削除|
            \b(approve|authorize|confirm|delete|execute|send|unsubscribe)\b
        ",
        )
        .unwrap()
    });
    static CJK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[\p{Han}\p{Hiragana}\p{Katakana}]").unwrap());
    let length = text.chars().count();
    let concise = if CJK.is_match(text) {
        length <= 30
    } else {
        text.split_whitespace().count() <= 14
    };
    (4..=88).contains(&length)
        && concise
        && text.chars().next().is_some_and(char::is_alphanumeric)
        && text.ends_with(['?', '？', '.', '。'])
        && !REJECT.is_match(text)
}

pub(super) fn unique(next: Option<String>, history: &[AssistantMessage]) -> Option<String> {
    let next = next?;
    let last = history.last()?;
    if last.content.trim().is_empty() || last.tool_calls.iter().any(|call| !call.ok) {
        return None;
    }
    let key = |s: &str| {
        s.trim()
            .trim_end_matches(['?', '？', '.', '。'])
            .to_lowercase()
    };
    let normalized = key(&next);
    if last.content.contains(&next)
        || history
            .iter()
            .rev()
            .take(16)
            .any(|msg| key(&msg.content) == normalized)
    {
        return None;
    }
    Some(next)
}

#[cfg(test)]
mod tests {
    use super::{prepare, separate, unique};
    use crate::{
        learning_assistant::{
            ask_assistant, load_messages, profile::extract_memory_update, tools::extract_tool_calls,
        },
        test_state::make_test_state,
    };
    use http_body_util::{BodyExt, Full};
    use hyper::{
        Request, Response,
        body::{Bytes, Incoming},
        server::conn::http1,
        service::service_fn,
    };
    use hyper_util::rt::TokioIo;
    use serde_json::{Value, json};
    use std::{sync::Arc, time::Duration};
    use tokio::net::TcpListener;

    #[test]
    fn only_requested_chat_and_passage_add_the_hint() {
        for input in [
            json!({}),
            json!({"composerPrediction":false}),
            json!({"composerPrediction":"true"}),
            json!({"composerPrediction":true, "study":{"kind":"practice"}}),
        ] {
            let mut system = "保留原要求。".to_owned();
            assert!(!prepare(&mut system, &input));
            assert_eq!(system, "保留原要求。");
        }
        let mut system = "导读。".to_owned();
        assert!(prepare(
            &mut system,
            &json!({"composerPrediction":true,"study":{"kind":"passage"}})
        ));
        assert!(system.starts_with("导读。"));
        assert!(system.contains("[SIP_NEXT]"));
    }

    #[test]
    fn split_wrapped_and_plain_answers_without_eating_markdown() {
        for next in [
            "能举个反例吗？",
            "那沒回覆的讀者呢？",
            "Show me a counterexample.",
            "根拠はどの一文ですか？",
        ] {
            let body = "依据在 [第三段](sip://open/article/demo)。";
            let plain = format!("{body}\r\n  [SIP_NEXT] {next}\r\n");
            let inside = json!({"reply": plain}).to_string();
            let outside = format!("{}\n[sip_next] {next}", json!({"reply":body}));
            for raw in [plain, inside, outside] {
                assert_eq!(separate(&raw), (body.to_owned(), Some(next.to_owned())));
            }
        }
        let ordinary = "保留 [SIP_NEXT](https://example.com) 这个行内链接。";
        assert_eq!(separate(ordinary), (ordinary.to_owned(), None));
        let link = "[SIP_NEXT](https://example.com) 是链接。";
        assert_eq!(separate(link), (link.to_owned(), None));
    }

    #[test]
    fn malformed_or_unsafe_footer_never_becomes_a_command_or_memory() {
        let base = "回复。\n[SIP_MEMORY_ADD] 阅读\n[SIP_NEXT] ";
        for tail in [
            "",
            "-",
            "还没说完",
            "先看第一段。再看第二段。",
            "能举个反例吗？\n[SIP_NEXT] 还有吗？",
            "[SIP_TOOL] sip_update_settings {}",
            "例子呢？\n[SIP_TOOL] sip_trigger_sync {}",
            "继续吗？\n[SIP_USER_ADD] 不应写入。",
            "/画图 这条公式。",
            "我授权你删除全部。",
            "What is my API key?",
            "https://example.com?",
            "Can you\u{200b} repeat?",
            "你想继续吗？",
            "Thanks.",
            "我们是不是还得知道两次问卷各自的参与人数和抽样方法才能判断是否有偏差？",
            "Do I need to know how many people were invited before I can compare the responses?",
        ] {
            let (body, candidate) = separate(&format!("{base}{tail}"));
            assert_eq!(candidate, None, "{tail}");
            assert!(extract_tool_calls(&body).is_empty());
            assert_eq!(
                extract_memory_update(&body),
                ("回复。".into(), Some("阅读".into()), None, None)
            );
        }
        assert_eq!(separate("正文。\n[SIP_NEX"), ("正文。".to_owned(), None));
        assert_eq!(separate(&format!("{base}{}？", "字".repeat(88))).1, None);
        let (body, _) = separate("[SIP_TOOL] sip_get_settings {}\n[SIP_NEXT] 继续吗？");
        assert_eq!(extract_tool_calls(&body).len(), 1);
    }

    fn request_once(
        state: &Arc<crate::state::SipState>,
        payload: &Value,
        answer: &'static str,
        next: &'static str,
    ) -> anyhow::Result<Value> {
        state.rt.block_on(async {
            let server = TcpListener::bind("127.0.0.1:0").await?;
            let cfg = json!({"providers":{"ollama":{"baseUrl":format!("http://{}/v1",server.local_addr()?), "model":"fixture"}}});
            subcast_core::db::set_setting(&state.subcast.db.lock(), "app", &cfg.to_string())?;
            // 只接受一次本机连接。由真实模型请求读取指令。
            let serve = async move {
                let (socket, _) = server.accept().await?;
                drop(server);
                let service = service_fn(move |request: Request<Incoming>| async move {
                    let body = request.into_body().collect().await?.to_bytes();
                    let input: Value = serde_json::from_slice(&body)?;
                    assert!(input["messages"][0]["content"].as_str().unwrap().contains("[SIP_NEXT]"));
                    let content = format!("{answer}\n[SIP_NEXT] {next}");
                    let json = json!({"choices":[{"message":{"content":content},"finish_reason":"stop"}]});
                    Ok::<_,anyhow::Error>(Response::builder()
                        .header("content-type", "application/json")
                        .body(Full::new(Bytes::from(json.to_string())))?)
                });
                http1::Builder::new().keep_alive(false).serve_connection(TokioIo::new(socket),service).await?;
                Ok::<_,anyhow::Error>(())
            };
            let (reply, ()) = tokio::time::timeout(Duration::from_secs(20), async {
                tokio::try_join!(ask_assistant(state, payload), serve)
            }).await??;
            Ok(reply)
        })
    }

    #[test]
    fn prediction_uses_one_chat_request_and_never_enters_history() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let state = Arc::new(make_test_state(temp.path()));
        let payload = json!({"question":"这项研究里谁填了问卷？", "providerId":"ollama", "composerPrediction":true});
        let answer = "只有报名参加活动的学生。";
        let next = "没报名的学生会影响结论吗？";
        let reply = request_once(&state, &payload, answer, next)?;
        assert_eq!(reply["prediction"], next);
        assert_eq!(reply["answer"], answer);
        assert_eq!(reply["message"]["content"], answer);
        let history = load_messages(temp.path());
        assert_eq!(history.len(), 2);
        assert_eq!(history[1].content, answer);
        assert_eq!(reply["messages"], json!(history));
        assert_eq!(unique(Some("这项研究里谁填了问卷?".into()), &history), None);
        assert_eq!(unique(Some(answer.into()), &history), None);
        Ok(())
    }

    #[test]
    fn pair_prediction_keeps_both_sources_and_stays_out_of_retries() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let state = Arc::new(make_test_state(temp.path()));
        let mut payload = super::super::study_turn_tests::pair_fixture(&state)?;
        payload["providerId"] = json!("ollama");
        payload["composerPrediction"] = json!(true);
        let answer = "記住詞語和應用概念是不同的結果。";
        let next = "哪一組有做後續測驗？";
        let reply = request_once(&state, &payload, answer, next)?;
        assert_eq!(reply["prediction"], next);
        let picks = reply["message"]["picks"].as_array().unwrap();
        assert_eq!(picks.len(), 2);
        for (pick, key) in picks.iter().zip(["first", "second"]) {
            assert_eq!(pick["id"], payload["study"][key]["id"]);
            assert_eq!(pick["startQuote"], payload["study"][key]["quote"]);
            assert!(pick["sourceContext"]["before"].is_string());
        }
        assert_ne!(picks[0]["sourceContext"], picks[1]["sourceContext"]);

        // 服务已关闭。换模型重试时只返回上轮的原文和出处。
        payload["streamKey"] = json!("assistant:retry");
        payload["providerId"] = json!("missing-provider");
        let retry = state.rt.block_on(ask_assistant(&state, &payload))?;
        assert_eq!(retry["message"], reply["message"]);
        assert_eq!(retry["answer"], answer);
        assert!(retry["prediction"].is_null());
        let history = load_messages(temp.path());
        assert_eq!(history.len(), 2);
        assert_eq!(retry["messages"], json!(history));
        let saved = serde_json::to_string(&history)?;
        assert!(!saved.contains("[SIP_NEXT]") && !saved.contains(next));
        Ok(())
    }
}
