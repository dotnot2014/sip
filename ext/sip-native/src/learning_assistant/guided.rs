//! [INPUT]: dialogue 提供共同语气。界面提供短问题、语言、对读原句或练习材料。passages 从本地正文提取前后文。
//! [OUTPUT]: 记录练习材料来源。导读只读材料，禁用工具和记忆写入。对读复用续读去重规则。两个出处各自核对邻句并按顺序保存。练习区分原文、译文、批注和作答。新题单独成段。重试兼容旧回执。
//! [POS]: 为 chat 组装模型输入及识别同轮短答。历史保留读者看到的短问题。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{
    AssistantMessage, AssistantPickCard, SipState, chat::ModelTurn, heartbeat_md_path,
    load_messages, user_md_path,
};
use anyhow::{Result, ensure};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
};
use subcast_core::llm;

pub(super) const SOURCE: &str = "study_source";

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Study {
    Passage {
        id: String,
        title: String,
        source_name: String,
        source_id: String,
        quote: String,
    },
    Pair {
        first: PassageMaterial,
        second: PassageMaterial,
    },
    Practice {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        material: Option<PracticeMaterial>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PassageMaterial {
    id: String,
    title: String,
    source_id: String,
    source_name: String,
    quote: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PracticeMaterial {
    kind: PracticeKind,
    id: String,
    title: String,
    source_id: String,
    source_name: String,
    quote: String,
    note: Option<String>,
    cue: Option<String>,
    translation: Option<String>,
    attempt: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum PracticeKind {
    Highlight,
    Vocab,
}

pub(super) struct StudyTurn {
    id: String,
    fingerprint: String,
}

type PendingKey = (PathBuf, String);
type PendingTurns = HashMap<PendingKey, (String, usize)>;
static PENDING_TURNS: LazyLock<Mutex<PendingTurns>> = LazyLock::new(Mutex::default);

pub(super) struct PendingStudyTurn(PendingKey);

impl Drop for PendingStudyTurn {
    fn drop(&mut self) {
        let mut pending = PENDING_TURNS.lock();
        if let Some((_, count)) = pending.get_mut(&self.0) {
            *count -= 1;
            if *count == 0 {
                pending.remove(&self.0);
            }
        }
    }
}

impl StudyTurn {
    pub(super) fn from_payload(payload: &Value, question: &str) -> Result<Option<Self>> {
        let Some(study) = payload.get("study").filter(|v| !v.is_null()) else {
            return Ok(None);
        };
        let Some(id) = payload.get("studyTurnId").filter(|v| !v.is_null()) else {
            return Ok(None);
        };
        let id = id.as_str().unwrap_or_default();
        ensure!(
            !id.is_empty()
                && id.len() <= 80
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
            "学习轮次编号无效"
        );
        let study = serde_json::from_value::<Study>(study.clone())?;
        if let Study::Pair { first, second } = &study {
            validate_pair(first, second)?;
        }
        let material = serde_json::to_vec(&(question, study, language(payload)))?;
        let fingerprint = format!("{:x}", Sha256::digest(material));
        Ok(Some(Self {
            id: id.to_owned(),
            fingerprint,
        }))
    }

    pub(super) fn user_id(&self) -> String {
        format!("u-study-{}:{}", self.id, self.fingerprint)
    }

    pub(super) fn answer_id(&self) -> String {
        format!("a-study-{}:{}", self.id, self.fingerprint)
    }

    pub(super) fn reserve(&self, data_dir: &Path) -> Result<PendingStudyTurn> {
        let key = (data_dir.to_path_buf(), self.id.clone());
        let mut pending = PENDING_TURNS.lock();
        let (fingerprint, count) = pending
            .entry(key.clone())
            .or_insert_with(|| (self.fingerprint.clone(), 0));
        ensure!(
            *fingerprint == self.fingerprint,
            "学习轮次已关联另一道问题或出处"
        );
        *count += 1;
        Ok(PendingStudyTurn(key))
    }

    fn saved_answer<'a>(
        &self,
        messages: &'a [AssistantMessage],
    ) -> Result<Option<&'a AssistantMessage>> {
        let user_prefix = format!("u-study-{}:", self.id);
        let answer_prefix = format!("a-study-{}:", self.id);
        let user = messages.iter().find(|m| m.id.starts_with(&user_prefix));
        let answer = messages.iter().find(|m| m.id.starts_with(&answer_prefix));
        ensure!(
            user.is_none_or(|m| m.id == self.user_id())
                && answer.is_none_or(|m| m.id == self.answer_id()),
            "学习轮次已关联另一道问题或出处"
        );
        // 历史回退可能只留下问题，不能为它补写重复编号。
        ensure!(
            user.is_some() == answer.is_some(),
            "学习轮次的历史记录不完整，请从原卡片重新发起"
        );
        Ok(answer)
    }

    // 回执只读取当前记忆，模型、回答和出处来自已保存的消息。
    pub(super) fn saved_receipt(&self, state: &SipState) -> Result<Option<Value>> {
        let messages = load_messages(&state.data_dir);
        let Some(answer) = self.saved_answer(&messages)? else {
            return Ok(None);
        };
        let mut reply = json!({
            "answer": answer.content, "model": answer.model.as_deref().unwrap_or_default(),
            "message": answer, "messages": messages,
            "memoryMarkdown": state.rss_read().get_sip_settings().ai_memory_markdown,
            "heartbeatMarkdown": fs::read_to_string(heartbeat_md_path(&state.data_dir))
                .unwrap_or_else(|_| super::DEFAULT_HEARTBEAT_MD.to_string()),
        });
        if let Ok(profile) = fs::read_to_string(user_md_path(&state.data_dir)) {
            reply["userProfileMarkdown"] = json!(profile);
        }
        Ok(Some(reply))
    }
}

pub(super) fn language(payload: &Value) -> &'static str {
    match payload["language"].as_str().unwrap_or_default() {
        "en" => "English",
        "ja" => "日本語",
        "zh-TW" => "繁體中文",
        _ => "简体中文",
    }
}

fn context_for(state: &SipState, card: &AssistantPickCard) -> Option<super::SourceContext> {
    let quote = card.start_quote.as_deref()?;
    let article = {
        let db = state.rss_read();
        let article_id = match card.kind.as_str() {
            "article" => card.id.clone(),
            "highlight" => {
                let h = db.get_highlight(&card.id).ok()??;
                if h.quote_orig.trim() != quote.trim()
                    || !matches!(h.source_kind.as_str(), "article" | "obsidian" | "web_clip")
                {
                    return None;
                }
                h.source_id
            }
            _ => return None,
        };
        db.get_article(&article_id).ok()??
    };
    if !card.source_id.is_empty() && article.source_id != card.source_id {
        return None;
    }
    super::passages::context(&article, quote)
}

// 回答和出处卡使用同一份邻句。后来修改正文不会改变已经保存的回答依据。
fn attach_context(state: &SipState, card: &mut AssistantPickCard, content: &mut Value) -> bool {
    let Some(context) = context_for(state, card) else {
        return false;
    };
    for (name, text) in [("前文", &context.before), ("后文", &context.after)] {
        if !text.is_empty() {
            content[name] = json!(text);
        }
    }
    card.source_context = Some(context);
    true
}

fn validate_pair(first: &PassageMaterial, second: &PassageMaterial) -> Result<()> {
    let first_quote = super::passages::quote_key(&first.quote);
    let second_quote = super::passages::quote_key(&second.quote);
    let (first_id, second_id) = (first.id.trim(), second.id.trim());
    ensure!(
        !first_id.is_empty()
            && !second_id.is_empty()
            && !first_quote.is_empty()
            && !second_quote.is_empty(),
        "对读需要两篇文章的编号和原句"
    );
    ensure!(first_id != second_id, "请选择两篇不同的文章对读");
    ensure!(first_quote != second_quote, "请选择两句不同的原文对读");
    Ok(())
}

fn pair_passage(state: &SipState, material: PassageMaterial) -> (AssistantPickCard, Value) {
    let mut content =
        json!({"标题": material.title, "出处": material.source_name, "原句": material.quote});
    let mut card = AssistantPickCard {
        id: material.id,
        kind: "article".into(),
        title: material.title,
        source_id: material.source_id,
        source_name: material.source_name,
        start_quote: Some(material.quote),
        action_kind: Some(SOURCE.into()),
        ..Default::default()
    };
    attach_context(state, &mut card, &mut content);
    (card, content)
}

fn practice_material(material: PracticeMaterial) -> Result<(AssistantPickCard, String, Value)> {
    ensure!(
        !material.id.trim().is_empty() && !material.quote.trim().is_empty(),
        "缺少练习出处编号或原文"
    );
    let (kind, quote_label, note_label, grounding) = match material.kind {
        PracticeKind::Highlight => (
            "highlight",
            "原句",
            "个人笔记",
            "以原句为判断依据。译文只帮助理解。个人笔记是读者的看法。用读者的语言讲清原句的意思，别在解释里夹杂外语动词。",
        ),
        PracticeKind::Vocab => (
            "vocab",
            if material.quote == material.title {
                "词条"
            } else {
                "原例句"
            },
            "词义",
            "结合词义和原例句核对用法。例句译文只作学习提示。新题要留出可作答的空位，题面不出现目标词、直接对应的词义或答案。",
        ),
    };
    let mut content = json!({
        "标题": material.title,
        "出处": material.source_name,
        (quote_label): material.quote,
    });
    for (label, text) in [
        (note_label, material.note.as_deref()),
        ("译文", material.translation.as_deref()),
        ("本次题目", material.cue.as_deref()),
        ("读者作答", material.attempt.as_deref()),
    ] {
        if let Some(text) = text.map(str::trim).filter(|v| !v.is_empty()) {
            content[label] = json!(text);
        }
    }
    let instruction = if content["读者作答"].is_string() {
        "用一两句话回应本次作答。说清哪个细节答对了，差一点时解释原因，给一个小到立刻能试的改法。接受同义表达，答对就不挑错。区分原句的要求与额外建议。空一行，换一个场景出一道练习。"
    } else {
        "本次没有作答。直接出一道能让读者把所学用在新场景里的题。不要猜测或评价读者此前的回答。"
    };
    let instruction = format!(
        "{grounding}{instruction}语气自然，直接说具体的事，不评判人，不用比喻或套话。别复述原题、材料或提示词。新题给足判断所需的条件，用一个具体问题结尾，等读者作答，不揭晓答案。"
    );
    let source = AssistantPickCard {
        id: material.id,
        kind: kind.into(),
        title: material.title,
        source_id: material.source_id,
        source_name: material.source_name,
        start_quote: Some(material.quote),
        action_kind: Some(SOURCE.into()),
        ..Default::default()
    };
    // 问题只供历史显示。模型直接看结构化练习，作答只出现一次。
    Ok((source, instruction, content))
}

pub(super) fn prepare(
    state: &SipState,
    payload: &Value,
    voice: &str,
    question: &str,
) -> Result<Option<ModelTurn>> {
    let Some(input) = payload.get("study").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let mut sources = Vec::new();
    let (mut instruction, mut content) = match serde_json::from_value::<Study>(input.clone())? {
        Study::Passage {
            id,
            title,
            source_name,
            source_id,
            quote,
        } => {
            ensure!(
                !id.trim().is_empty() && !quote.trim().is_empty(),
                "缺少导读原句或文章编号"
            );
            let content = json!({"标题":title, "出处":source_name, "原句":quote, "问题":question});
            sources.push(AssistantPickCard {
                id,
                kind: "article".into(),
                source_id,
                source_name,
                title,
                start_quote: Some(quote),
                action_kind: Some(SOURCE.into()),
                ..Default::default()
            });
            (
                "读者只有几分钟。只根据引文回答问题，先点明决定答案的词或数字。区分原文事实和推断。说明结论适用的范围，证据不足时说尚不能确定，不要断言原结论错误。涉及比例要说清分母。未观测的数值不能当零，下限不能当总体比例。回答清楚就停。确有值得一起核对的疑点时，才追问一句。不要重抄整句。界面自带出处，无需再附链接。".to_owned(),
                content,
            )
        }
        Study::Pair { first, second } => {
            validate_pair(&first, &second)?;
            let (first_card, first_excerpt) = pair_passage(state, first);
            let (second_card, second_excerpt) = pair_passage(state, second);
            sources.extend([first_card, second_card]);
            (
                "像一起读书的同伴，用自然的短句回答。先用第二段的具体细节说清它给第一段添了什么，或哪一点需要修正。分清研究对象和条件，各段的前后文仅作该段的证据。没有说明是同一对象，就别当成同一个。有影响结论的缺口才说最重要的一处，别硬找分歧。确有值得一起核对的细节时，才问一个能从眼前原文找到证据的问题。别重复原句、标题、来源或链接。".to_owned(),
                json!({"两段": [first_excerpt, second_excerpt], "问题": question}),
            )
        }
        Study::Practice { material: None } => (
            "针对这一次练习给反馈。接受意思相同的表达。若有作答，就指出说对的一点和最值得改进的一点，已经答对就别硬挑错。最后只出一道换情境的练习，等读者回答，别揭晓答案。".to_owned(),
            Value::String(question.to_owned()),
        ),
        Study::Practice { material: Some(material) } => {
            let (source, instruction, content) = practice_material(material)?;
            sources.push(source);
            (instruction, content)
        }
    };
    if let [card] = sources.as_mut_slice()
        && attach_context(state, card, &mut content)
    {
        instruction.push_str("前文和后文也是同一篇原文的证据。用它们核实读者的补充，说明依据出自哪一句。材料没有交代的细节再标为推测。");
    }
    let content = match content {
        Value::String(text) => text,
        fields => serde_json::to_string_pretty(&fields)?,
    };
    let locale = language(payload);
    let system = format!(
        "{}\n{voice}\n{instruction}\n用{locale}回答，保留必要的原文词语。尽量用两三句短句讲清。省略标题、寒暄和工具调用。",
        super::dialogue::COMPANION
    );
    let max_picks = sources.len();
    Ok(Some(ModelTurn {
        memory_sources:vec![super::recall::Source::section("study")],
        allow_actions: false,
        system,
        sources,
        messages: vec![llm::Message {
            role: "user".into(),
            content,
        }],
        max_picks,
        ledger: super::refs::RefLedger::default(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn prepare(payload: &Value, voice: &str, question: &str) -> Result<Option<ModelTurn>> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        super::prepare(&state, payload, voice, question)
    }

    #[test]
    fn study_only_uses_the_selected_passage_and_keeps_its_target() -> Result<()> {
        let quote = "Of the 100 respondents, 62% used flashcards.";
        for (lc, name) in [
            ("en", "English"),
            ("ja", "日本語"),
            ("zh-TW", "繁體中文"),
            ("zh-CN", "简体中文"),
        ] {
            let payload = json!({"language":lc,"study":{
                "kind":"passage","id":"file:1","title":"Survey","sourceName":"Lab","sourceId":"one","quote":quote
            }});
            let turn = prepare(&payload, "voice", "Which group?")?.unwrap();
            assert!(turn.system.contains(name) && !turn.system.contains(quote));
            assert!(turn.messages[0].content.contains("Which group?"));
            assert_eq!(turn.messages[0].content.matches(quote).count(), 1);
            let card = serde_json::to_value(&turn.sources[0])?;
            assert_eq!(card["actionKind"], "study_source");
            assert_eq!(card["id"], "file:1");
            assert_eq!(card["startQuote"], quote);
            assert_eq!(card["sourceId"], "one");
        }
        Ok(())
    }

    #[test]
    fn practice_does_not_turn_into_a_recommendation() -> Result<()> {
        let task = json!({"language":"en","study":{"kind":"practice"}});
        let practice = prepare(&task, "", "I answered A")?.unwrap();
        assert!(practice.sources.is_empty());
        assert_eq!(practice.messages[0].content, "I answered A");
        assert!(prepare(&json!({}), "", "ordinary chat")?.is_none());
        assert!(prepare(&json!({"study":{"kind":"passage"}}), "", "missing").is_err());
        Ok(())
    }

    #[test]
    fn highlight_practice_keeps_the_question_out_of_the_model_material() -> Result<()> {
        let payload = json!({"language":"zh-TW","study":{"kind":"practice","material":{
            "kind":"highlight","id":"hl:013","title":"學習筆記","sourceId":"paper:1","sourceName":"期刊",
            "quote":"Recalling an idea helps a learner use it later.",
            "note":"等一天再練習。","translation":"回想概念能幫助讀者以後運用它。",
            "cue":"___ 能幫助讀者活用概念。","attempt":"主動復述"
        }}});
        let question = "我的回答『主動復述』\n我理解得準確嗎？";
        let turn = prepare(&payload, "", question)?.unwrap();
        let content = &turn.messages[0].content;
        let fields: Value = serde_json::from_str(content)?;
        assert_eq!(fields["原句"], payload["study"]["material"]["quote"]);
        assert_eq!(fields["译文"], "回想概念能幫助讀者以後運用它。");
        assert_eq!(fields["个人笔记"], "等一天再練習。");
        assert_eq!(fields["本次题目"], "___ 能幫助讀者活用概念。");
        assert_eq!(fields["读者作答"], "主動復述");
        assert_eq!(content.matches("主動復述").count(), 1);
        assert!(!content.contains("我理解得準確嗎？"));
        assert!(turn.system.contains("繁體中文") && turn.system.contains("以原句为判断依据"));
        assert!(turn.system.contains("换一个场景") && turn.system.contains("不揭晓答案"));
        let [source] = &turn.sources[..] else {
            panic!("练习需要恰好一个出处");
        };
        assert_eq!(source.id, "hl:013");
        assert_eq!(source.kind, "highlight");
        assert_eq!(source.source_id, "paper:1");
        assert_eq!(source.source_name, "期刊");
        assert_eq!(source.action_kind.as_deref(), Some(SOURCE));
        assert_eq!(source.start_quote.as_deref(), fields["原句"].as_str());
        Ok(())
    }

    #[test]
    fn vocabulary_practice_without_an_attempt_waits_for_an_answer() -> Result<()> {
        let mut payload = json!({"language":"en","study":{"kind":"practice","material":{
            "kind":"vocab","id":"vocab:redeem","title":"redeem","sourceId":"","sourceName":"Vocabulary",
            "quote":"I will redeem the voucher at the airport.","note":"兑换",
            "translation":"我会在机场兑换这张券。","attempt":" "
        }}});
        let turn = prepare(&payload, "", "Give me a new scenario.")?.unwrap();
        let fields: Value = serde_json::from_str(&turn.messages[0].content)?;
        assert_eq!(
            fields["原例句"],
            "I will redeem the voucher at the airport."
        );
        assert_eq!(fields["词义"], "兑换");
        assert_eq!(fields["译文"], "我会在机场兑换这张券。");
        assert!(fields.get("本次题目").is_none() && fields.get("读者作答").is_none());
        assert!(turn.system.contains("English") && turn.system.contains("本次没有作答"));
        assert!(
            turn.system
                .contains("题面不出现目标词、直接对应的词义或答案")
        );
        assert_eq!(turn.sources.len(), 1);
        assert_eq!(turn.sources[0].id, "vocab:redeem");
        assert_eq!(turn.sources[0].kind, "vocab");
        assert_eq!(turn.sources[0].action_kind.as_deref(), Some(SOURCE));
        assert_eq!(
            turn.sources[0].start_quote.as_deref(),
            fields["原例句"].as_str()
        );

        payload["study"]["material"]["quote"] = json!("redeem");
        let word_only = prepare(&payload, "", "Give me a new scenario.")?.unwrap();
        let fields: Value = serde_json::from_str(&word_only.messages[0].content)?;
        assert_eq!(fields["词条"], "redeem");
        assert!(fields.get("原例句").is_none());
        Ok(())
    }
}
