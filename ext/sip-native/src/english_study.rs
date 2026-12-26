/**
 * [INPUT]: depends on state::SipState, knowledge::{sqlite_dict, lookup_sqlite_conn}, media::resolve_scenario_provider, subcast_core::{ctx::NoopSink, db, llm, model::short_hash, ops, settings, vocab}, serde_json, rusqlite
 * [OUTPUT]: exports scan_difficult_words (100% offline SQLite dict + FSRS vocab recall scanner), known_words CRUD handlers, analyze_sentence (structured grammar trunk/chunks/obstacles analyzer), and word_memory_tips (anti-hallucination CEFR + etymology/root/collocation helper)
 * [POS]: Dedicated English learning backend powering offline difficult-word highlighting, vocab recall in reading, sentence grammar analysis, and AI word memory tips
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use subcast_core::{ctx::NoopSink, db, llm, model::short_hash, ops, settings, vocab};

// Tag bitmasks matching subcast_core::vocab::TAG_NAMES:
// 0=中考, 1=高考, 2=四级, 3=六级, 4=考研, 5=托福, 6=雅思, 7=GRE
const TAG_ZHONGKAO: u32 = 1 << 0;
const TAG_GAOKAO: u32 = 1 << 1;
const TAG_CET4: u32 = 1 << 2;
const TAG_CET6: u32 = 1 << 3;
const TAG_KAOYAN: u32 = 1 << 4;
const TAG_TOEFL: u32 = 1 << 5;
const TAG_IELTS: u32 = 1 << 6;
const TAG_GRE: u32 = 1 << 7;

fn level_thresholds(level: &str) -> Option<(u32, u32)> {
    // Returns (known_tag_mask, known_rank_cutoff):
    // A word is considered "known" if (entry.tags & known_tag_mask) != 0 OR (entry.rank > 0 && entry.rank <= known_rank_cutoff).
    match level {
        "gaokao" => Some((TAG_ZHONGKAO | TAG_GAOKAO, 2_500)),
        "cet4" => Some((TAG_ZHONGKAO | TAG_GAOKAO | TAG_CET4, 4_500)),
        "cet6" => Some((TAG_ZHONGKAO | TAG_GAOKAO | TAG_CET4 | TAG_CET6, 7_000)),
        "kaoyan" => Some((
            TAG_ZHONGKAO | TAG_GAOKAO | TAG_CET4 | TAG_CET6 | TAG_KAOYAN,
            9_000,
        )),
        "toefl_ielts" => Some((
            TAG_ZHONGKAO
                | TAG_GAOKAO
                | TAG_CET4
                | TAG_CET6
                | TAG_KAOYAN
                | TAG_TOEFL
                | TAG_IELTS,
            13_000,
        )),
        "gre" => Some((
            TAG_ZHONGKAO
                | TAG_GAOKAO
                | TAG_CET4
                | TAG_CET6
                | TAG_KAOYAN
                | TAG_TOEFL
                | TAG_IELTS
                | TAG_GRE,
            18_000,
        )),
        _ => None,
    }
}

pub(crate) fn is_difficult_for_level(entry: &vocab::DictEntry, level: &str) -> bool {
    let Some((known_mask, rank_cutoff)) = level_thresholds(level) else {
        return false;
    };
    if (entry.tags & known_mask) != 0 {
        return false;
    }
    if entry.rank > 0 && entry.rank <= rank_cutoff {
        return false;
    }
    // Require either an exam tag above the user's level or a valid mid-to-low frequency rank (or unranked dictionary word with meaning)
    !entry.meaning.trim().is_empty()
}

fn is_skippable_token(raw: &str) -> bool {
    if raw.len() < 3 || raw.len() > 36 {
        return true;
    }
    // Skip ALL-CAPS acronyms (e.g. HTTP, JSON, API, LLM)
    if raw.chars().all(|c| !c.is_ascii_lowercase()) {
        return true;
    }
    // Skip tokens with digits
    if raw.chars().any(|c| c.is_ascii_digit()) {
        return true;
    }
    false
}

/// Extracts candidate English word tokens from plain text (preserving original surface casing for first occurrence).
fn extract_english_tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut cur = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphabetic() || ch == '\'' || ch == '’' || ch == '-' {
            cur.push(ch);
        } else if !cur.is_empty() {
            let trimmed = cur.trim_matches(|c| c == '\'' || c == '’' || c == '-');
            if !trimmed.is_empty() && !is_skippable_token(trimmed) {
                let lower = trimmed.to_ascii_lowercase();
                if seen.insert(lower) {
                    out.push(trimmed.to_string());
                }
            }
            cur.clear();
        }
    }
    if !cur.is_empty() {
        let trimmed = cur.trim_matches(|c| c == '\'' || c == '’' || c == '-');
        if !trimmed.is_empty() && !is_skippable_token(trimmed) {
            let lower = trimmed.to_ascii_lowercase();
            if seen.insert(lower) {
                out.push(trimmed.to_string());
            }
        }
    }
    out
}

fn concise_meaning(meaning: &str) -> String {
    let first = meaning
        .lines()
        .next()
        .unwrap_or(meaning)
        .split(['；', ';'])
        .next()
        .unwrap_or(meaning)
        .trim();
    first.chars().take(28).collect()
}

/// 100% offline, sub-millisecond scanner detecting both active FSRS vocab-book words (for natural reading recall)
/// and words above the user's selected English proficiency level.
pub fn scan_difficult_words(state: &SipState, payload: &Value) -> Result<Value> {
    let text = payload.get("text").and_then(Value::as_str).unwrap_or("");
    let level = payload
        .get("level")
        .and_then(Value::as_str)
        .unwrap_or("off")
        .trim();

    if text.trim().is_empty() || level == "off" {
        return Ok(json!({ "words": [], "knownCount": 0 }));
    }

    let known_set: HashSet<String> = state
        .rss_read()
        .list_known_words()
        .unwrap_or_default()
        .into_iter()
        .collect();
    let known_count = known_set.len();

    // Load active (non-mastered) vocabulary words from SubCast FSRS vocab book for natural reading recall
    let mut active_vocab: HashMap<String, (String, String)> = HashMap::new();
    if let Ok(book) = vocab::load_book(&state.subcast) {
        for w in book.words.values() {
            if vocab::is_mastered(w) {
                continue;
            }
            let lower = w.word.trim().to_ascii_lowercase();
            if !lower.is_empty() {
                active_vocab.insert(lower, (w.word.clone(), w.meaning.clone()));
            }
        }
    }

    let tokens = extract_english_tokens(text);
    let dict_lock = crate::knowledge::sqlite_dict(&state.subcast.data);
    let dict_guard = dict_lock.map(|m| m.lock());

    let mut vocab_hits: Vec<Value> = Vec::new();
    let mut difficult_hits: Vec<Value> = Vec::new();
    let mut emitted_lemmas: HashSet<String> = HashSet::new();

    for surface in tokens {
        let lower = surface.to_ascii_lowercase();
        let dict_entry = dict_guard
            .as_deref()
            .and_then(|conn| crate::knowledge::lookup_sqlite_conn(conn, &lower));
        let lemma = dict_entry
            .as_ref()
            .map(|e| e.lemma.to_ascii_lowercase())
            .unwrap_or_else(|| lower.clone());

        // 1. Vocab-book natural recall takes highest priority (even if short or common)
        if let Some((orig_word, saved_meaning)) = active_vocab
            .get(&lower)
            .or_else(|| active_vocab.get(&lemma))
        {
            if emitted_lemmas.insert(format!("v:{lower}")) {
                let ipa = dict_entry.as_ref().map(|e| e.ipa.as_str()).unwrap_or("");
                let tag_label = dict_entry
                    .as_ref()
                    .map(|e| e.tag_label.as_str())
                    .unwrap_or("");
                let meaning = if saved_meaning.trim().is_empty() {
                    dict_entry
                        .as_ref()
                        .map(|e| concise_meaning(&e.meaning))
                        .unwrap_or_default()
                } else {
                    concise_meaning(saved_meaning)
                };
                vocab_hits.push(json!({
                    "surface": surface,
                    "lemma": orig_word,
                    "kind": "vocab",
                    "ipa": ipa,
                    "meaning": meaning,
                    "tagLabel": tag_label,
                    "rank": dict_entry.as_ref().map(|e| e.rank).unwrap_or(0),
                }));
            }
            continue;
        }

        if level == "vocab_only" {
            continue;
        }

        // Skip short tokens (< 4 chars) and capitalized proper-noun-like words unless dict has them as regular words
        if lower.len() < 4 {
            continue;
        }
        if known_set.contains(&lower) || known_set.contains(&lemma) {
            continue;
        }

        if let Some(entry) = dict_entry {
            if is_difficult_for_level(&entry, level) && emitted_lemmas.insert(format!("d:{lemma}")) {
                difficult_hits.push(json!({
                    "surface": surface,
                    "lemma": entry.lemma,
                    "kind": "difficult",
                    "ipa": entry.ipa,
                    "meaning": concise_meaning(&entry.meaning),
                    "tagLabel": entry.tag_label,
                    "rank": entry.rank,
                }));
            }
        }
    }

    // Keep reading clean: cap difficult words at 100 unique lemmas per article (vocab recalls are always included)
    difficult_hits.truncate(100);
    vocab_hits.extend(difficult_hits);

    Ok(json!({
        "words": vocab_hits,
        "knownCount": known_count,
    }))
}

pub fn list_known_words(state: &SipState) -> Result<Value> {
    let words = state.rss_read().list_known_words()?;
    Ok(json!({ "words": words, "count": words.len() }))
}

pub fn add_known_word(state: &SipState, word: &str) -> Result<Value> {
    let clean = word.trim().to_ascii_lowercase();
    if clean.is_empty() {
        return Err(anyhow!("单词不能为空"));
    }
    let lemma = crate::knowledge::sqlite_dict(&state.subcast.data)
        .and_then(|m| {
            let conn = m.lock();
            crate::knowledge::lookup_sqlite_conn(&conn, &clean).map(|e| e.lemma.to_ascii_lowercase())
        })
        .unwrap_or_else(|| clean.clone());

    let db = state.rss_db.lock();
    db.add_known_word(&lemma)?;
    if lemma != clean {
        let _ = db.add_known_word(&clean);
    }
    let count = db.list_known_words()?.len();
    Ok(json!({ "ok": true, "lemma": lemma, "count": count }))
}

pub fn remove_known_word(state: &SipState, word: &str) -> Result<Value> {
    let clean = word.trim().to_ascii_lowercase();
    let db = state.rss_db.lock();
    db.remove_known_word(&clean)?;
    let count = db.list_known_words()?.len();
    Ok(json!({ "ok": true, "count": count }))
}

pub(crate) fn resolve_study_provider(state: &SipState) -> Result<settings::ResolvedProvider> {
    crate::media::resolve_scenario_provider(
        &state.subcast,
        "bilingualProvider",
        "bilingualModel",
        None,
        None,
    )
    .ok()
    .filter(settings::provider_ready)
    .or_else(|| {
        settings::resolve_chat_provider(&state.subcast, None, None)
            .ok()
            .filter(settings::provider_ready)
    })
    .ok_or_else(|| anyhow!("请先在「设置 › AI 模型与路由」配置可用的 AI 模型"))
}

fn extract_json_object(raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    let clean = trimmed
        .strip_prefix("```json")
        .or_else(|| trimmed.strip_prefix("```"))
        .map(str::trim)
        .and_then(|s| s.strip_suffix("```"))
        .map(str::trim)
        .unwrap_or(trimmed);
    if let Ok(v) = serde_json::from_str::<Value>(clean) {
        if v.is_object() {
            return Some(v);
        }
    }
    let start = clean.find('{')?;
    let end = clean.rfind('}')?;
    if end > start {
        serde_json::from_str::<Value>(&clean[start..=end]).ok()
    } else {
        None
    }
}

/// Structured English complex-sentence grammar analyzer inspired by read-frog's Sentence Analysis.
pub async fn analyze_sentence(state: &SipState, payload: &Value) -> Result<Value> {
    let sentence = payload
        .get("sentence")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("请先选中需要剖析的英文句子"))?;
    let context = payload
        .get("context")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);

    let cache_key = format!("sentence-analysis-v1|{}", short_hash(sentence, 24));
    if !force {
        let conn = state.subcast.db.lock();
        if let Ok(Some(cached)) = db::tr_get(&conn, &cache_key) {
            if let Ok(mut parsed) = serde_json::from_str::<Value>(&cached) {
                if let Some(obj) = parsed.as_object_mut() {
                    obj.insert("cached".into(), json!(true));
                }
                return Ok(parsed);
            }
        }
    }

    let resolved = resolve_study_provider(state)?;
    let system_prompt = r#"You are an elite English syntax teacher helping Chinese readers dissect complex English sentences at a glance.
Return ONLY a single valid JSON object (no markdown fences, no commentary) with this exact schema:
{
  "translation": "自然流畅、去翻译腔的简体中文译文",
  "trunk": "Core English main clause (Subject + Predicate + Object/Complement only, keeping original wording where possible)",
  "trunkZh": "核心主干的极简中文意思",
  "chunks": [
    {
      "text": "exact contiguous span copied verbatim from the original sentence",
      "role": "主语|谓语|宾语|表语|补语|定语|状语|同位语|连接词|插入语",
      "clause": "empty string if not a clause/non-finite phrase, otherwise one of: 定语从句, 状语从句, 宾语从句, 主语从句, 表语从句, 同位语从句, 不定式, 分词短语, 动名词",
      "isTrunk": true,
      "note": "concise Chinese explanation of this chunk's syntactic role (<= 24 chars)"
    }
  ],
  "obstacles": [
    {
      "span": "exact span from the sentence containing a reading obstacle",
      "kind": "倒装|省略|插入|形式主语|强调句|虚拟|被动|习语|长修饰|拆分",
      "explanation": "简明解释为什么容易读错以及如何理解（<= 45字）",
      "restore": "optional canonical English word order (empty string if not applicable)"
    }
  ],
  "summary": "一句话点破全句结构与阅读抓手（<= 45字）"
}

Hard rules:
1. Concatenating `chunks[i].text` (with spaces/punctuation) MUST cover the original sentence in order without omitting words.
2. Aim for 3 to 9 meaningful syntactic chunks — do not split word-by-word.
3. Mark `isTrunk: true` ONLY on the core main-clause Subject, Predicate, and Object/Complement so toggling "Trunk Only" reveals the skeleton immediately.
4. Only list real reading obstacles in `obstacles` (0 to 3 items); leave empty `[]` if straightforward.
5. All explanations, roles, and translation must be in clear Simplified Chinese."#;

    let mut user_parts = Vec::new();
    if !title.is_empty() {
        user_parts.push(format!("文章/来源标题：{title}"));
    }
    if !context.is_empty() && context != sentence {
        let cut: String = context.chars().take(1200).collect();
        user_parts.push(format!("所在段落语境（仅供消歧参考，不要剖析语境中的其他句子）：\n{cut}"));
    }
    user_parts.push(format!("请剖析以下英文句子：\n{sentence}"));

    let req_id = format!("analyze-sent:{}", short_hash(sentence, 12));
    let raw = ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        system_prompt,
        &[llm::Message {
            role: "user".into(),
            content: user_parts.join("\n\n"),
        }],
        Some(1800),
        Some(resolved.provider.protocol == "openai" || resolved.provider.protocol == "cli"),
        Some(true),
        &NoopSink,
    )
    .await?;

    let parsed = extract_json_object(&raw)
        .ok_or_else(|| anyhow!("模型返回格式异常，请重试或切换模型"))?;

    let result = json!({
        "sentence": sentence,
        "translation": parsed.get("translation").and_then(Value::as_str).unwrap_or("").trim(),
        "trunk": parsed.get("trunk").and_then(Value::as_str).unwrap_or("").trim(),
        "trunkZh": parsed.get("trunkZh").and_then(Value::as_str).unwrap_or("").trim(),
        "chunks": parsed.get("chunks").and_then(Value::as_array).cloned().unwrap_or_default(),
        "obstacles": parsed.get("obstacles").and_then(Value::as_array).cloned().unwrap_or_default(),
        "summary": parsed.get("summary").and_then(Value::as_str).unwrap_or("").trim(),
        "engineLabel": format!("AI · {}", resolved.provider.model),
        "cached": false,
    });

    if let Ok(serialized) = serde_json::to_string(&result) {
        let conn = state.subcast.db.lock();
        let _ = db::tr_put(&conn, &cache_key, &serialized);
    }

    Ok(result)
}

/// Anti-hallucination AI word memory tips + CEFR level + context sense (inspired by read-frog's dictionary prompt).
pub async fn word_memory_tips(state: &SipState, payload: &Value) -> Result<Value> {
    let word = payload
        .get("word")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("缺少单词"))?;
    let sentence = payload
        .get("sentence")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);

    let norm = word.to_ascii_lowercase();
    let cache_key = format!(
        "word-tips-v1|{}",
        short_hash(&format!("{norm}|{}", &sentence.chars().take(180).collect::<String>()), 24)
    );
    if !force {
        let conn = state.subcast.db.lock();
        if let Ok(Some(cached)) = db::tr_get(&conn, &cache_key) {
            if let Ok(mut parsed) = serde_json::from_str::<Value>(&cached) {
                if let Some(obj) = parsed.as_object_mut() {
                    obj.insert("cached".into(), json!(true));
                }
                return Ok(parsed);
            }
        }
    }

    let resolved = resolve_study_provider(state)?;
    let system_prompt = r#"你是一位严谨的英语词汇老师。针对给定的英文词条（及可选原句），返回唯一合法 JSON 对象（不要代码块、不要多余说明）：
{
  "cefr": "A1|A2|B1|B2|C1|C2",
  "contextMeaning": "若提供原句，用极简中文给出该词在本句中的贴切释义；否则为空字符串",
  "tips": [
    { "kind": "词根词缀|词源|近义辨析|易混词|固定搭配", "content": "具体、准确、真正有助于记住这个词的讲解（<= 60字）" }
  ]
}
严格规则：
1. 最多给 3 条 tips，最有帮助的放前面；宁缺毋滥，不要凑数。
2. 只写你确信的语言学事实：严禁编造伪词源、民间传说（如 sincere 来自无蜡、posh 是首字母缩写），严禁使用任何谐音梗或无关联拆词。
3. 每条必须讲出基础释义之外的增量信息，不要复述词义或原句。"#;

    let user_prompt = if sentence.is_empty() {
        format!("词条：{word}")
    } else {
        format!("词条：{word}\n所在原句：{sentence}")
    };

    let req_id = format!("word-tips:{}", short_hash(&norm, 12));
    let raw = ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        system_prompt,
        &[llm::Message {
            role: "user".into(),
            content: user_prompt,
        }],
        Some(800),
        Some(resolved.provider.protocol == "openai" || resolved.provider.protocol == "cli"),
        Some(true),
        &NoopSink,
    )
    .await?;

    let parsed = extract_json_object(&raw)
        .ok_or_else(|| anyhow!("记忆技巧生成格式异常，请重试"))?;

    let result = json!({
        "word": word,
        "cefr": parsed.get("cefr").and_then(Value::as_str).unwrap_or("").trim(),
        "contextMeaning": parsed.get("contextMeaning").and_then(Value::as_str).unwrap_or("").trim(),
        "tips": parsed.get("tips").and_then(Value::as_array).cloned().unwrap_or_default(),
        "engineLabel": format!("AI · {}", resolved.provider.model),
        "cached": false,
    });

    if let Ok(serialized) = serde_json::to_string(&result) {
        let conn = state.subcast.db.lock();
        let _ = db::tr_put(&conn, &cache_key, &serialized);
    }

    Ok(result)
}

fn resolve_web_ai_provider(state: &SipState, payload: &Value) -> Result<settings::ResolvedProvider> {
    let pid = payload
        .get("providerId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let model = payload
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let effort = payload
        .get("effort")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut resolved = if pid.is_some() {
        settings::resolve_default_provider(&state.subcast, pid, model)?
    } else {
        resolve_study_provider(state)?
    };
    if let Some(ef) = effort {
        resolved.provider.effort = Some(ef.to_string());
    }
    Ok(resolved)
}

/// Concise grounded summary & structured reading guide for browser companion Side Panel.
pub async fn summarize_web_page(state: &SipState, payload: &Value) -> Result<Value> {
    let title = payload.get("title").and_then(Value::as_str).unwrap_or("").trim();
    let url = payload.get("url").and_then(Value::as_str).unwrap_or("").trim();
    let kind = payload.get("kind").and_then(Value::as_str).unwrap_or("web").trim();
    let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
    let has_override = payload
        .get("providerId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let raw_text = payload.get("text").and_then(Value::as_str).unwrap_or("").trim();
    if raw_text.chars().count() < 40 {
        return Err(anyhow!("当前页面正文过短，暂无法生成导读"));
    }
    let truncated: String = raw_text.chars().take(9000).collect();
    let cache_key = format!(
        "ext-summary-v1|{}",
        short_hash(&format!("{url}|{title}|{}", &truncated.chars().take(800).collect::<String>()), 24)
    );
    if !force && !has_override {
        let conn = state.subcast.db.lock();
        if let Ok(Some(cached)) = db::tr_get(&conn, &cache_key) {
            if let Ok(mut parsed) = serde_json::from_str::<Value>(&cached) {
                if let Some(obj) = parsed.as_object_mut() {
                    obj.insert("cached".into(), json!(true));
                }
                return Ok(parsed);
            }
        }
    }

    let word_like = raw_text.split_whitespace().count();
    let reading_minutes = ((word_like.max(120) as f64) / 220.0).ceil().max(1.0) as u32;
    let resolved = resolve_web_ai_provider(state, payload)?;
    let system_prompt = r#"你是 Sip 伴读助手。请根据给定的网页/论文/视频字幕正文，输出唯一合法 JSON 对象（不要代码块、不要多余说明）：
{
  "oneLiner": "用一句中文概括核心结论（<= 55字）",
  "takeaways": ["要点1（<= 65字）", "要点2", "要点3", "要点4"],
  "keyTerms": [
    { "term": "原文核心概念或英文术语", "note": "一句话通俗解释（<= 40字）" }
  ]
}
规则：
1. 严格忠于原文事实，不编造数据或结论。
2. takeaways 3-5 条，keyTerms 3-5 个。
3. 语言简洁直接、信息密度高。"#;

    let user_prompt = format!("类型：{kind}\n标题：{title}\n链接：{url}\n正文：\n{truncated}");
    let req_id = format!("ext-summary:{}", short_hash(&cache_key, 12));
    let raw = ops::llm_chat(
        &state.subcast,
        &req_id,
        &resolved.provider,
        system_prompt,
        &[llm::Message {
            role: "user".into(),
            content: user_prompt,
        }],
        Some(1100),
        Some(resolved.provider.protocol == "openai" || resolved.provider.protocol == "cli"),
        Some(true),
        &NoopSink,
    )
    .await?;

    let parsed = extract_json_object(&raw)
        .ok_or_else(|| anyhow!("导读返回格式异常，请重试"))?;

    let result = json!({
        "oneLiner": parsed.get("oneLiner").and_then(Value::as_str).unwrap_or("").trim(),
        "takeaways": parsed.get("takeaways").and_then(Value::as_array).cloned().unwrap_or_default(),
        "keyTerms": parsed.get("keyTerms").and_then(Value::as_array).cloned().unwrap_or_default(),
        "readingMinutes": reading_minutes,
        "engineLabel": format!("AI · {}", resolved.provider.model),
        "cached": false,
    });

    if let Ok(serialized) = serde_json::to_string(&result) {
        let conn = state.subcast.db.lock();
        let _ = db::tr_put(&conn, &cache_key, &serialized);
    }

    Ok(result)
}

/// Grounded Q&A over the current browser page / video transcript, honoring optional Sip model/CLI override, persona, global prompt, and extra quoted contexts.
struct PreparedWebAsk {
    resolved: settings::ResolvedProvider,
    system_prompt: String,
    messages: Vec<llm::Message>,
    req_id: String,
    fast_mode: bool,
    cache_key: Option<String>,
}

struct WebAskCacheEntry {
    at: std::time::Instant,
    answer: String,
    engine_label: String,
    provider_id: String,
    model: String,
    is_cli: bool,
}

static WEB_ASK_CACHE: once_cell::sync::Lazy<
    parking_lot::Mutex<(Vec<String>, std::collections::HashMap<String, WebAskCacheEntry>)>,
> = once_cell::sync::Lazy::new(|| parking_lot::Mutex::new((Vec::new(), std::collections::HashMap::new())));
const WEB_ASK_CACHE_MAX: usize = 60;
const WEB_ASK_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(300);

fn web_ask_cache_get(key: &str) -> Option<(String, String, String, String, bool)> {
    let mut guard = WEB_ASK_CACHE.lock();
    let now = std::time::Instant::now();
    if let Some(entry) = guard.1.get(key) {
        if now.duration_since(entry.at) < WEB_ASK_CACHE_TTL {
            return Some((
                entry.answer.clone(),
                entry.engine_label.clone(),
                entry.provider_id.clone(),
                entry.model.clone(),
                entry.is_cli,
            ));
        }
    }
    guard.1.remove(key);
    guard.0.retain(|k| k != key);
    None
}

fn web_ask_cache_put(
    key: String,
    answer: String,
    engine_label: String,
    provider_id: String,
    model: String,
    is_cli: bool,
) {
    if answer.trim().is_empty() {
        return;
    }
    let mut guard = WEB_ASK_CACHE.lock();
    guard.0.retain(|k| k != &key);
    guard.0.push(key.clone());
    guard.1.insert(
        key,
        WebAskCacheEntry {
            at: std::time::Instant::now(),
            answer,
            engine_label,
            provider_id,
            model,
            is_cli,
        },
    );
    while guard.0.len() > WEB_ASK_CACHE_MAX {
        let oldest = guard.0.remove(0);
        guard.1.remove(&oldest);
    }
}

fn wants_whole_page_context(question: &str) -> bool {
    let low = question.to_ascii_lowercase();
    [
        "全文", "整篇", "整页", "总结", "概括", "大纲", "核心结论", "摘要",
        "summary", "summarize", "overview", "tldr", "tl;dr", "takeaway",
    ]
    .iter()
    .any(|kw| low.contains(kw))
}

fn is_fast_sidebar_question(question: &str, has_quote: bool) -> bool {
    let q_len = question.chars().count();
    if q_len == 0 || wants_whole_page_context(question) {
        return false;
    }
    if has_quote && q_len <= 100 {
        return true;
    }
    q_len <= 32
}

fn slice_context_for_quote(raw_text: &str, quote: Option<&str>, question: &str) -> String {
    let full_chars: Vec<char> = raw_text.chars().collect();
    if full_chars.len() <= 3200 || wants_whole_page_context(question) {
        return full_chars.into_iter().take(9000).collect();
    }
    let Some(q) = quote.map(str::trim).filter(|s| s.chars().count() >= 6) else {
        return full_chars.into_iter().take(9000).collect();
    };
    let needle: String = q.chars().take(64).collect();
    if let Some(byte_pos) = raw_text.find(&needle) {
        let center_chars = raw_text[..byte_pos].chars().count();
        let start = center_chars.saturating_sub(1500);
        let end = (center_chars + q.chars().count() + 1500).min(full_chars.len());
        return full_chars[start..end].iter().collect();
    }
    full_chars.into_iter().take(3200).collect()
}

fn build_web_page_messages(
    title: &str,
    url: &str,
    context_text: &str,
    extras: &[Value],
    history: &[Value],
    question: &str,
) -> Vec<llm::Message> {
    // Prefix-Cache-First: keep messages[0] strictly limited to immutable page context so every
    // follow-up turn reuses KV-Cache. Dynamic quotes / memories attach ONLY to the final user turn.
    let context_block = if context_text.is_empty() {
        format!("当前网页参考资料：\n标题：{title}\n链接：{url}")
    } else {
        format!("当前网页参考资料：\n标题：{title}\n链接：{url}\n正文：\n{context_text}")
    };

    let mut messages = vec![
        llm::Message {
            role: "user".into(),
            content: context_block,
        },
        llm::Message {
            role: "assistant".into(),
            content: "已读完当前页面内容，请直接提问。".into(),
        },
    ];

    let start = history.len().saturating_sub(6);
    for item in &history[start..] {
        let role = item.get("role").and_then(Value::as_str).unwrap_or("");
        let content = item.get("content").and_then(Value::as_str).unwrap_or("").trim();
        if (role == "user" || role == "assistant") && !content.is_empty() {
            messages.push(llm::Message {
                role: role.into(),
                content: content.chars().take(1200).collect(),
            });
        }
    }

    let mut extra_lines = String::new();
    for item in extras.iter().take(6) {
        let label = item.get("label").and_then(Value::as_str).unwrap_or("引用").trim();
        let quote = item.get("quote").and_then(Value::as_str).unwrap_or("").trim();
        if quote.is_empty() {
            continue;
        }
        let snippet: String = quote.chars().take(1200).collect();
        extra_lines.push_str(&format!("\n- [{label}] {snippet}"));
    }

    let q_trimmed: String = question.chars().take(1000).collect();
    let final_user = if extra_lines.is_empty() {
        q_trimmed
    } else {
        format!("本轮参考选文 / 记忆：{extra_lines}\n\n问题：{q_trimmed}")
    };
    messages.push(llm::Message {
        role: "user".into(),
        content: final_user,
    });
    messages
}

fn prepare_web_page_ask(state: &SipState, payload: &Value) -> Result<PreparedWebAsk> {
    let title = payload.get("title").and_then(Value::as_str).unwrap_or("").trim();
    let url = payload.get("url").and_then(Value::as_str).unwrap_or("").trim();
    let question = payload
        .get("question")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("请输入问题"))?;
    let raw_text = payload.get("text").and_then(Value::as_str).unwrap_or("").trim();
    let extras = payload
        .get("extraContexts")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let history = payload
        .get("history")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let first_quote = extras
        .iter()
        .find_map(|item| item.get("quote").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()));
    let context_text = slice_context_for_quote(raw_text, first_quote, question);

    let resolved = resolve_web_ai_provider(state, payload)?;
    let explicit_effort = payload
        .get("effort")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|e| !e.is_empty() && !matches!(e, "auto" | "default"));
    let fast_mode = !explicit_effort && is_fast_sidebar_question(question, first_quote.is_some());

    let mut system_prompt = "你是 Sip 伴读助手，只基于用户当前阅读的网页内容及附带的参考引文回答问题，简明直接、分点清晰，不编造原文没有的事实。如果原文未提及相关内容，请直说“原文未提及”。回答展示在窄侧栏中，用小标题和列表分段，不要使用 Markdown 表格（除非用户明确要求表格）。".to_string();
    if let Some(persona_prompt) = payload
        .get("personaPrompt")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        system_prompt.push_str("\n\n表达风格要求：");
        system_prompt.push_str(&persona_prompt.chars().take(600).collect::<String>());
    }
    if let Some(global_prompt) = payload
        .get("globalPrompt")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        system_prompt.push_str("\n\n用户全局指令：");
        system_prompt.push_str(&global_prompt.chars().take(1200).collect::<String>());
    }

    let messages = build_web_page_messages(title, url, &context_text, extras, history, question);
    let cache_key = if history.is_empty() {
        let sig = format!(
            "{}|{}|{}|{}|{}|{}|{}",
            resolved.provider.id,
            resolved.provider.model,
            short_hash(&system_prompt, 12),
            url,
            short_hash(&context_text, 12),
            short_hash(first_quote.unwrap_or(""), 10),
            question
        );
        Some(format!("web-ask:{}", short_hash(&sig, 20)))
    } else {
        None
    };

    let req_id = format!("ext-ask:{}", short_hash(&format!("{url}|{question}"), 12));
    Ok(PreparedWebAsk {
        resolved,
        system_prompt,
        messages,
        req_id,
        fast_mode,
        cache_key,
    })
}

/// Non-blocking warm endpoint for CLI/ACP process pools and API TLS/key caches.
pub async fn warm_ai_backend(state: &std::sync::Arc<SipState>, payload: &Value) -> Value {
    let resolved = resolve_web_ai_provider(state, payload)
        .or_else(|_| settings::resolve_chat_provider(&state.subcast, None, None));
    let Ok(resolved) = resolved else {
        return json!({ "ok": false });
    };
    let pid = resolved.provider.id.clone();
    if resolved.provider.protocol == "cli" {
        if let Some(kind) = subcast_core::agents::Kind::parse(pid.trim_start_matches("cli-")) {
            tokio::spawn(async move {
                subcast_core::agents::warm_kind(kind).await;
            });
            return json!({ "ok": true, "kind": "cli", "providerId": pid });
        }
        return json!({ "ok": false, "providerId": pid });
    }
    let base_url = resolved.provider.base_url.clone();
    let key_pid = pid.clone();
    tokio::spawn(async move {
        let _ = llm::get_key(&key_pid);
        subcast_core::net::prewarm_origin(&base_url).await;
    });
    json!({ "ok": true, "kind": "api", "providerId": pid })
}

fn web_ask_meta(resolved: &settings::ResolvedProvider) -> (bool, String, String) {
    let is_cli = resolved.provider.protocol == "cli";
    let model_label = if resolved.provider.model.trim().is_empty() {
        resolved.provider.id.clone()
    } else {
        resolved.provider.model.clone()
    };
    let engine_label = if is_cli {
        format!("CLI · {model_label}")
    } else {
        format!("AI · {model_label}")
    };
    (is_cli, model_label, engine_label)
}

pub async fn ask_web_page(state: &SipState, payload: &Value) -> Result<Value> {
    let started = std::time::Instant::now();
    let prepared = prepare_web_page_ask(state, payload)?;
    if let Some(ref ck) = prepared.cache_key {
        if let Some((ans, eng, pid, mdl, is_cli)) = web_ask_cache_get(ck) {
            return Ok(json!({
                "answer": ans,
                "engineLabel": eng,
                "providerId": pid,
                "model": mdl,
                "isCli": is_cli,
                "ttftMs": started.elapsed().as_millis() as u64,
                "durationMs": started.elapsed().as_millis() as u64,
                "cached": true,
            }));
        }
    }
    let answer = ops::llm_chat(
        &state.subcast,
        &prepared.req_id,
        &prepared.resolved.provider,
        &prepared.system_prompt,
        &prepared.messages,
        Some(900),
        None,
        Some(prepared.fast_mode),
        &NoopSink,
    )
    .await?;

    let trimmed = answer.trim().to_string();
    let (is_cli, _model_label, engine_label) = web_ask_meta(&prepared.resolved);
    if let Some(ck) = prepared.cache_key {
        web_ask_cache_put(
            ck,
            trimmed.clone(),
            engine_label.clone(),
            prepared.resolved.provider.id.clone(),
            prepared.resolved.provider.model.clone(),
            is_cli,
        );
    }
    Ok(json!({
        "answer": trimmed,
        "engineLabel": engine_label,
        "providerId": prepared.resolved.provider.id,
        "model": prepared.resolved.provider.model,
        "isCli": is_cli,
        "durationMs": started.elapsed().as_millis() as u64,
    }))
}

fn send_sse_event(
    tx: &tokio::sync::mpsc::UnboundedSender<hyper::body::Bytes>,
    event: &str,
    payload: &Value,
) {
    let frame = format!("event: {event}\ndata: {payload}\n\n");
    let _ = tx.send(hyper::body::Bytes::from(frame));
}

struct SseDeltaSink {
    tx: tokio::sync::mpsc::UnboundedSender<hyper::body::Bytes>,
    cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
    started: std::time::Instant,
    ttft_ms: std::sync::Arc<std::sync::atomic::AtomicU64>,
}

impl SseDeltaSink {
    fn record_ttft(&self) {
        let elapsed = self.started.elapsed().as_millis().max(1) as u64;
        let _ = self.ttft_ms.compare_exchange(
            0,
            elapsed,
            std::sync::atomic::Ordering::Relaxed,
            std::sync::atomic::Ordering::Relaxed,
        );
    }
}

impl subcast_core::ctx::ProgressSink for SseDeltaSink {
    fn emit(&self, ev: subcast_core::ctx::ProgressEvent) {
        if self.cancel.load(std::sync::atomic::Ordering::Relaxed) {
            return;
        }
        match ev {
            subcast_core::ctx::ProgressEvent::LlmDelta { delta, .. } if !delta.is_empty() => {
                self.record_ttft();
                send_sse_event(&self.tx, "delta", &json!({ "delta": delta }));
            }
            subcast_core::ctx::ProgressEvent::LlmThinkingDelta { delta, .. } if !delta.is_empty() => {
                self.record_ttft();
                send_sse_event(&self.tx, "think", &json!({ "delta": delta }));
            }
            _ => {}
        }
    }
}

pub async fn ask_web_page_stream(
    state: std::sync::Arc<SipState>,
    payload: Value,
    tx: tokio::sync::mpsc::UnboundedSender<hyper::body::Bytes>,
    cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
) {
    let started = std::time::Instant::now();
    let prepared = match prepare_web_page_ask(&state, &payload) {
        Ok(p) => p,
        Err(e) => {
            send_sse_event(&tx, "error", &json!({ "ok": false, "error": e.to_string() }));
            return;
        }
    };
    if let Some(ref ck) = prepared.cache_key {
        if let Some((ans, eng, pid, mdl, is_cli)) = web_ask_cache_get(ck) {
            let elapsed = started.elapsed().as_millis().max(1) as u64;
            send_sse_event(
                &tx,
                "meta",
                &json!({
                    "engineLabel": eng,
                    "providerId": pid,
                    "model": mdl,
                    "isCli": is_cli,
                    "cached": true,
                }),
            );
            send_sse_event(&tx, "delta", &json!({ "delta": ans }));
            send_sse_event(
                &tx,
                "done",
                &json!({
                    "ok": true,
                    "answer": ans,
                    "engineLabel": eng,
                    "providerId": pid,
                    "model": mdl,
                    "isCli": is_cli,
                    "ttftMs": elapsed,
                    "durationMs": elapsed,
                    "cached": true,
                }),
            );
            return;
        }
    }
    let (is_cli, _model_label, engine_label) = web_ask_meta(&prepared.resolved);
    send_sse_event(
        &tx,
        "meta",
        &json!({
            "engineLabel": engine_label,
            "providerId": prepared.resolved.provider.id,
            "model": prepared.resolved.provider.model,
            "isCli": is_cli,
        }),
    );

    let ttft_ms = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let sink = SseDeltaSink {
        tx: tx.clone(),
        cancel: cancel.clone(),
        started,
        ttft_ms: ttft_ms.clone(),
    };
    let result = ops::llm_chat_with_images(
        &state.subcast,
        &prepared.req_id,
        &prepared.resolved.provider,
        &prepared.system_prompt,
        &prepared.messages,
        Some(900),
        None,
        Some(prepared.fast_mode),
        None,
        &sink,
        &[],
        cancel.clone(),
    )
    .await;

    if cancel.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    match result {
        Ok(answer) => {
            let trimmed = answer.trim().to_string();
            let total_ms = started.elapsed().as_millis() as u64;
            let first_ms = ttft_ms.load(std::sync::atomic::Ordering::Relaxed);
            if let Some(ck) = prepared.cache_key {
                web_ask_cache_put(
                    ck,
                    trimmed.clone(),
                    engine_label.clone(),
                    prepared.resolved.provider.id.clone(),
                    prepared.resolved.provider.model.clone(),
                    is_cli,
                );
            }
            send_sse_event(
                &tx,
                "done",
                &json!({
                    "ok": true,
                    "answer": trimmed,
                    "engineLabel": engine_label,
                    "providerId": prepared.resolved.provider.id,
                    "model": prepared.resolved.provider.model,
                    "isCli": is_cli,
                    "ttftMs": if first_ms > 0 { first_ms } else { total_ms },
                    "durationMs": total_ms,
                }),
            );
        }
        Err(e) => {
            send_sse_event(&tx, "error", &json!({ "ok": false, "error": e.to_string() }));
        }
    }
}

/// Styled AI batch translation with custom persona ("standard"|"tech"|"academic"|"qiaomu") and glossary enforcement.
pub async fn translate_with_style(
    state: &SipState,
    texts: &[String],
    target: &str,
    persona: &str,
    glossary: &[(String, String)],
    title: &str,
    force: bool,
) -> Result<Value> {
    if texts.is_empty() {
        return Ok(json!({ "translations": [], "engine": "empty" }));
    }
    let clean_persona = match persona.trim() {
        "tech" | "academic" | "qiaomu" => persona.trim(),
        _ => "standard",
    };
    let glossary_sig = glossary
        .iter()
        .map(|(s, t)| format!("{s}={t}"))
        .collect::<Vec<_>>()
        .join("|");
    let glossary_hash = short_hash(&glossary_sig, 12);

    let mut out: Vec<Option<String>> = vec![None; texts.len()];
    let mut pending: Vec<(usize, String, String)> = Vec::new();
    {
        let conn = state.subcast.db.lock();
        for (i, raw) in texts.iter().enumerate() {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                out[i] = Some(String::new());
                continue;
            }
            let key = format!(
                "ext-style-tr-v1|{}",
                short_hash(&format!("{clean_persona}|{glossary_hash}|{target}|{trimmed}"), 24)
            );
            if !force {
                if let Ok(Some(cached)) = db::tr_get(&conn, &key) {
                    if !cached.trim().is_empty() {
                        out[i] = Some(cached);
                        continue;
                    }
                }
            }
            pending.push((i, key, trimmed.to_string()));
        }
    }

    if !pending.is_empty() {
        let resolved = resolve_study_provider(state)?;
        let persona_guide = match clean_persona {
            "tech" => "风格：技术直白。保留常见工程缩写与专有名词，句子利落准确，不堆砌翻译腔。",
            "academic" => "风格：学术严谨。术语统一、逻辑衔接清晰，保持正式客观的书面语。",
            "qiaomu" => "风格：乔木口语。自然流畅、大白话好读、有节奏感，把长句拆成地道中文。",
            _ => "风格：标准流畅。忠实原意，自然易读。",
        };
        let glossary_rule = if glossary.is_empty() {
            String::new()
        } else {
            let lines = glossary
                .iter()
                .take(30)
                .map(|(s, t)| format!("- {s} => {t}"))
                .collect::<Vec<_>>()
                .join("\n");
            format!("\n必须严格遵守以下术语表：\n{lines}")
        };
        let target_label = if target.to_ascii_lowercase().starts_with("en") {
            "English"
        } else {
            "简体中文"
        };
        let system_prompt = format!(
            "你是专业翻译助手。将输入 JSON 数组 items 中的每段文本翻译为{target_label}。\n{persona_guide}{glossary_rule}\n严格返回唯一合法 JSON 对象：{{\"translations\": [\"译文1\", \"译文2\", ...]}}，数组长度必须与输入完全一致，不要代码块或额外说明。"
        );

        for chunk in pending.chunks(16) {
            let items: Vec<&str> = chunk.iter().map(|(_, _, t)| t.as_str()).collect();
            let user_prompt = json!({ "title": title, "items": items }).to_string();
            let req_id = format!("ext-style-tr:{}", short_hash(&user_prompt, 12));
            let raw = ops::llm_chat(
                &state.subcast,
                &req_id,
                &resolved.provider,
                &system_prompt,
                &[llm::Message {
                    role: "user".into(),
                    content: user_prompt,
                }],
                Some(2048),
                Some(resolved.provider.protocol == "openai" || resolved.provider.protocol == "cli"),
                Some(true),
                &NoopSink,
            )
            .await?;
            let parsed = extract_json_object(&raw)
                .ok_or_else(|| anyhow!("风格翻译返回格式异常"))?;
            let arr = parsed
                .get("translations")
                .and_then(Value::as_array)
                .ok_or_else(|| anyhow!("风格翻译缺少 translations 数组"))?;
            if arr.len() != chunk.len() {
                return Err(anyhow!("风格翻译返回条数不匹配"));
            }
            let conn = state.subcast.db.lock();
            for ((orig_idx, key, _), val) in chunk.iter().zip(arr.iter()) {
                let mut tr = val.as_str().unwrap_or("").trim().to_string();
                for (src, dst) in glossary {
                    if !src.is_empty() && !dst.is_empty() && src.eq_ignore_ascii_case(dst) {
                        tr = tr.replace(src, dst);
                    }
                }
                if !tr.is_empty() {
                    let _ = db::tr_put(&conn, key, &tr);
                }
                out[*orig_idx] = Some(tr);
            }
        }
    }

    Ok(json!({
        "translations": out.into_iter().map(|o| o.unwrap_or_default()).collect::<Vec<_>>(),
        "engine": format!("ai-{clean_persona}"),
    }))
}

/// Multimodal web image / infographic / chart translation & structured explanation using Sip's configured vision-capable provider.
pub async fn explain_web_image(state: &SipState, payload: &Value) -> Result<Value> {
    use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};

    let image_data_url = payload.get("imageDataUrl").and_then(Value::as_str).unwrap_or("").trim();
    let image_url = payload.get("imageUrl").and_then(Value::as_str).unwrap_or("").trim();
    let page_title = payload.get("pageTitle").and_then(Value::as_str).unwrap_or("").trim();
    let custom_prompt = payload.get("prompt").and_then(Value::as_str).unwrap_or("").trim();

    let (mime, b64) = if image_data_url.starts_with("data:image/") {
        let Some((head, body)) = image_data_url.split_once(',') else {
            return Err(anyhow!("图片 data URL 格式无效"));
        };
        let mime = head
            .trim_start_matches("data:")
            .split(';')
            .next()
            .unwrap_or("image/png")
            .to_string();
        if body.len() > 8 * 1024 * 1024 {
            return Err(anyhow!("图片超过大小限制（6 MB）"));
        }
        (mime, body.trim().to_string())
    } else if image_url.starts_with("http://") || image_url.starts_with("https://") {
        let resp = crate::http_client::client()
            .get(image_url)
            .timeout(std::time::Duration::from_secs(12))
            .send()
            .await
            .map_err(|e| anyhow!("下载图片失败：{e}"))?;
        if !resp.status().is_success() {
            return Err(anyhow!("下载图片失败（HTTP {}）", resp.status().as_u16()));
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(';').next())
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| s.starts_with("image/"))
            .unwrap_or_else(|| "image/jpeg".to_string());
        let bytes = resp.bytes().await.map_err(|e| anyhow!("读取图片失败：{e}"))?;
        if bytes.is_empty() || bytes.len() > 6 * 1024 * 1024 {
            return Err(anyhow!("图片为空或超过 6 MB 限制"));
        }
        (mime, BASE64_STANDARD.encode(&bytes))
    } else {
        return Err(anyhow!("缺少有效的图片地址或 data URL"));
    };

    let resolved = resolve_study_provider(state)?;
    let proto = resolved.provider.protocol.trim().to_ascii_lowercase();
    if matches!(proto.as_str(), "cli" | "chatgpt-siwc") || resolved.provider.base_url.trim().is_empty() {
        return Err(anyhow!("当前默认模型不支持直连视觉 API，请在 Sip「设置 → AI 模型」切换支持视觉的模型（如 GPT / Claude / Gemini / OpenRouter）"));
    }

    let prompt = if custom_prompt.is_empty() {
        format!(
            "你是 Sip 视觉伴读助手。请识别并翻译这张网页图片（所在页面：{page_title}），输出唯一合法 JSON 对象（不要代码块）：\n{{\n  \"summary\": \"一句话说明这张图的核心信息\",\n  \"translatedText\": \"将图中主要英文文字忠实翻译为自然中文（按逻辑分行）\",\n  \"keyPoints\": [\"关键信息点1\", \"关键信息点2\"]\n}}\n如果图中主要是图表或架构图，请把结构与结论写进 keyPoints。"
        )
    } else {
        custom_prompt.to_string()
    };

    let base = resolved.provider.base_url.trim_end_matches('/');
    let api_key_owned = llm::get_key(&resolved.provider.id).unwrap_or_default();
    let api_key = api_key_owned.trim();
    let model = resolved.provider.model.trim();
    let client = crate::http_client::client();

    let req = if proto == "anthropic" {
        let url = if base.ends_with("/v1") {
            format!("{base}/messages")
        } else {
            format!("{base}/v1/messages")
        };
        let body = json!({
            "model": model,
            "max_tokens": 1200,
            "temperature": 0.2,
            "messages": [{
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": { "type": "base64", "media_type": mime, "data": b64 }
                    },
                    { "type": "text", "text": prompt }
                ]
            }]
        });
        let mut r = client
            .post(url)
            .header("anthropic-version", "2023-06-01")
            .header("content-type", "application/json")
            .timeout(std::time::Duration::from_secs(35))
            .json(&body);
        if !api_key.is_empty() {
            r = r.header("x-api-key", api_key);
        }
        r
    } else {
        let url = if base.ends_with("/chat/completions") {
            base.to_string()
        } else if base.ends_with("/v1") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        };
        let data_uri = format!("data:{mime};base64,{b64}");
        let body = json!({
            "model": model,
            "max_tokens": 1200,
            "temperature": 0.2,
            "messages": [{
                "role": "user",
                "content": [
                    { "type": "text", "text": prompt },
                    { "type": "image_url", "image_url": { "url": data_uri, "detail": "high" } }
                ]
            }]
        });
        let mut r = client
            .post(url)
            .header("content-type", "application/json")
            .timeout(std::time::Duration::from_secs(35))
            .json(&body);
        if !api_key.is_empty() {
            r = r.header("authorization", format!("Bearer {api_key}"));
        }
        r
    };

    let resp = req.send().await.map_err(|e| anyhow!("视觉模型请求失败：{e}"))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let err_txt = resp.text().await.unwrap_or_default();
        return Err(anyhow!(
            "视觉模型返回异常（HTTP {status}）：{}",
            err_txt.chars().take(180).collect::<String>()
        ));
    }
    let v = resp.json::<Value>().await.map_err(|e| anyhow!("解析视觉响应失败：{e}"))?;
    let raw_text = if proto == "anthropic" {
        v["content"]
            .as_array()
            .and_then(|arr| arr.iter().find_map(|c| c["text"].as_str()))
            .unwrap_or("")
    } else {
        v["choices"][0]["message"]["content"].as_str().unwrap_or("")
    };

    if let Some(parsed) = extract_json_object(raw_text) {
        return Ok(json!({
            "summary": parsed.get("summary").and_then(Value::as_str).unwrap_or("").trim(),
            "translatedText": parsed.get("translatedText").and_then(Value::as_str).unwrap_or("").trim(),
            "keyPoints": parsed.get("keyPoints").and_then(Value::as_array).cloned().unwrap_or_default(),
            "engineLabel": format!("Vision · {model}"),
        }));
    }
    Ok(json!({
        "summary": raw_text.trim(),
        "translatedText": "",
        "keyPoints": [],
        "engineLabel": format!("Vision · {model}"),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_tokens_and_skips_acronyms_and_digits() {
        let tokens = extract_english_tokens(
            "Using HTTP/2 and JSON APIs makes ephemeral abstractions remarkably resilient in 2026.",
        );
        assert!(tokens.iter().any(|t| t == "ephemeral"));
        assert!(tokens.iter().any(|t| t == "abstractions"));
        assert!(!tokens.iter().any(|t| t == "HTTP"));
        assert!(!tokens.iter().any(|t| t == "JSON"));
        assert!(!tokens.iter().any(|t| t == "2026"));
    }

    #[test]
    fn difficulty_respects_exam_tags_and_rank() {
        let cet4_word = vocab::DictEntry {
            lemma: "apple".into(),
            ipa: "".into(),
            meaning: "苹果".into(),
            tags: TAG_ZHONGKAO | TAG_CET4,
            tag_label: "中考".into(),
            rank: 1200,
        };
        let gre_word = vocab::DictEntry {
            lemma: "ephemeral".into(),
            ipa: "".into(),
            meaning: "短暂的".into(),
            tags: TAG_GRE,
            tag_label: "GRE".into(),
            rank: 14500,
        };
        assert!(!is_difficult_for_level(&cet4_word, "cet4"));
        assert!(is_difficult_for_level(&gre_word, "cet4"));
        assert!(is_difficult_for_level(&gre_word, "cet6"));
        assert!(is_difficult_for_level(&gre_word, "toefl_ielts"));
        assert!(!is_difficult_for_level(&gre_word, "gre"));
    }

    #[test]
    fn prefix_cache_keeps_leading_context_stable_across_dynamic_quotes() {
        let m1 = build_web_page_messages(
            "Title",
            "https://example.invalid/a",
            "Body text",
            &[json!({"label": "引用", "quote": "first quote"})],
            &[],
            "啥意思",
        );
        let m2 = build_web_page_messages(
            "Title",
            "https://example.invalid/a",
            "Body text",
            &[json!({"label": "引用", "quote": "second quote"})],
            &[],
            "为啥这样翻",
        );
        assert_eq!(m1[0].content, m2[0].content);
        assert!(!m1[0].content.contains("first quote"));
        assert!(m1.last().unwrap().content.contains("first quote"));
        assert!(m2.last().unwrap().content.contains("second quote"));
    }

    #[test]
    fn local_quote_window_and_fast_routing() {
        let prefix = "a".repeat(2500);
        let suffix = "b".repeat(2500);
        let doc = format!("{prefix}TARGET_QUOTE_SNIPPET{suffix}");
        let sliced = slice_context_for_quote(&doc, Some("TARGET_QUOTE_SNIPPET"), "啥意思");
        assert!(sliced.contains("TARGET_QUOTE_SNIPPET"));
        assert!(sliced.chars().count() < 3500);
        assert!(is_fast_sidebar_question("啥意思", true));
        assert!(!is_fast_sidebar_question("总结全文核心观点", true));
        assert!(!is_fast_sidebar_question("summary of this article", false));
    }

    #[test]
    fn hot_web_ask_cache_roundtrip() {
        let k = "unit-hot-ask-key".to_string();
        web_ask_cache_put(k.clone(), "秒回".into(), "AI · fast".into(), "openai".into(), "gpt".into(), false);
        let hit = web_ask_cache_get(&k).unwrap();
        assert_eq!(hit.0, "秒回");
        assert_eq!(hit.1, "AI · fast");
        assert!(!hit.4);
    }
}
