/**
 * [INPUT]: SubCast 的 SQLite 译文缓存、分片工具、免费翻译和指定模型。
 * [OUTPUT]: 按本书术语表翻译段落。简报复用免费翻译的缓存键。 translate 按需返回漫步标题和摘要的中文译文；translate_lines_batch、translate_paragraphs 与 translate_titles_with_llm 提供 AI 优先+Google 兜底的批量翻译（适配本机 CLI Agent 冷启动与推理超时预算），允许单项成功。
 * [POS]: 漫步、文章和评论共用。逐片缓存，齐全后按原段落交付。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use serde_json::{Value, json};
use std::time::Duration;
use subcast_core::{
    ai,
    ctx::{CoreCtx, NoopSink},
    db, llm,
    model::{Segment, short_hash},
    ops, settings, translate::{self as core_translate, LineParts, request_groups},
};
use tokio::time::timeout;

fn usable(text: &str, original: &str) -> bool {
    text.trim() != original.trim() && text.chars().any(|c| ('一'..='鿿').contains(&c))
}

pub(crate) fn cache_key(text: &str) -> String {
    // 与 ops::translate_texts 及共享字幕缓存保持相同的键。
    short_hash(&format!("zh-CN|{text}"), 24)
}

fn ai_cache_key(text: &str, precision: bool) -> String {
    // 独立的 AI 语境高质量译文缓存键，精翻模式与标准模式分桶缓存，避免互污染。
    if precision {
        short_hash(&format!("bilingual-ai-v3-precision|zh-CN|{text}"), 24)
    } else {
        short_hash(&format!("bilingual-ai-v2|zh-CN|{text}"), 24)
    }
}

fn glossary_hash(glossary: &[(String, String)]) -> String {
    if glossary.is_empty() {
        return String::new();
    }
    let mut pairs: Vec<String> = glossary
        .iter()
        .map(|(en, zh)| format!("{}={}", en.trim().to_ascii_lowercase(), zh.trim()))
        .collect();
    pairs.sort();
    short_hash(&pairs.join("|"), 10)
}

fn ai_cache_key_with_glossary(text: &str, precision: bool, g_hash: &str) -> String {
    if g_hash.is_empty() {
        ai_cache_key(text, precision)
    } else if precision {
        short_hash(&format!("bilingual-ai-v3-precision|g:{g_hash}|zh-CN|{text}"), 24)
    } else {
        short_hash(&format!("bilingual-ai-v2|g:{g_hash}|zh-CN|{text}"), 24)
    }
}

fn format_glossary_prompt(glossary: &[(String, String)]) -> String {
    if glossary.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = glossary
        .iter()
        .take(60)
        .map(|(en, zh)| format!("- {en} -> {zh}"))
        .collect();
    format!("术语对照表（翻译时请严格保持译法一致）：\n{}\n", lines.join("\n"))
}

fn apply_glossary_fallback(text: &str, glossary: &[(String, String)]) -> String {
    let mut out = text.to_string();
    for (en, zh) in glossary {
        let term = en.trim();
        let repl = zh.trim();
        if term.len() < 2 || repl.is_empty() {
            continue;
        }
        let pat = format!(r"(?i)\b{}\b", regex::escape(term));
        if let Ok(re) = regex::Regex::new(&pat) {
            out = re.replace_all(&out, repl).into_owned();
        }
    }
    out
}

#[derive(Debug, PartialEq, Clone, Copy)]
enum Engine {
    Google,
    Model,
}
use Engine::{Google, Model};

fn bilingual_engines(cfg: &Value) -> &'static [Engine] {
    match cfg["bilingualTranslateMode"].as_str() {
        Some("google") => &[Google],
        Some("llm" | "ai") => &[Model, Google],
        Some("auto") => &[Model, Google],
        _ => match cfg["translateMode"].as_str() {
            Some("google")
                if cfg["bilingualProvider"]
                    .as_str()
                    .map(str::trim)
                    .unwrap_or("")
                    .is_empty() =>
            {
                &[Google]
            }
            Some("llm" | "ai") => &[Model, Google],
            _ if cfg["bilingualProvider"]
                .as_str()
                .is_some_and(|p| !p.trim().is_empty())
                || cfg["translateProvider"]
                    .as_str()
                    .is_some_and(|p| !p.trim().is_empty()) =>
            {
                &[Model, Google]
            }
            _ => &[Google, Model],
        },
    }
}

async fn model_lines(state: &SipState, lines: &[String]) -> Option<Vec<String>> {
    let ctx = &state.subcast;
    let provider = resolve_bilingual_ai_provider(ctx)?;
    let segments: Vec<_> = lines
        .iter()
        .map(|text| Segment {
            text: text.clone(),
            start: 0.,
            end: 0.,
            words: None,
            speaker: None,
        })
        .collect();
    let batch = ai::Batch {
        ids: (0..lines.len()).collect(),
    };
    let mut translated = ai::translate_batch(
        ctx, &provider, &segments, &batch, "", "", None, "zh-CN", false, &NoopSink,
    )
    .await
    .ok()?;
    Some(
        batch
            .ids
            .iter()
            .map(|id| translated.remove(id).unwrap_or_default())
            .collect(),
    )
}

pub async fn translate(state: &SipState, payload: &Value) -> Value {
    let ctx = &state.subcast;
    let id = payload["id"].as_str().unwrap_or("");
    let fields = ["title", "summary"];
    let mut out = json!({});
    let mut pending = Vec::new();
    {
        let conn = ctx.db.lock();
        for key in fields {
            let text = payload[key].as_str().unwrap_or("").trim();
            if text.is_empty() || text.chars().count() > 1000 {
                continue;
            }
            let cached = db::tr_get(&conn, &cache_key(text))
                .ok()
                .flatten()
                .or_else(|| {
                    if key == "title" && !id.is_empty() {
                        db::get_blob(&conn, id, "title-zh").ok().flatten()
                    } else {
                        None
                    }
                });
            if let Some(zh) = cached.filter(|s| usable(s, text)) {
                out[key] = Value::String(zh);
            } else {
                pending.push((key, text));
            }
        }
    }
    if pending.is_empty() {
        return out;
    }
    let cfg = settings::load_effective(ctx).unwrap_or_default();
    let ai_is_cli = resolve_bilingual_ai_provider(ctx)
        .is_some_and(|p| p.provider.protocol == "cli");
    for &engine in bilingual_engines(&cfg) {
        let lines: Vec<_> = pending.iter().map(|(_, s)| s.to_string()).collect();
        let limit = if engine == Google {
            17
        } else if ai_is_cli {
            45
        } else {
            20
        };
        let result = timeout(Duration::from_secs(limit), async {
            if engine == Model {
                model_lines(state, &lines).await
            } else {
                ops::translate_texts(ctx, &lines, Some("zh-CN")).await.ok()
            }
        })
        .await;
        let Ok(Some(translated)) = result else {
            continue;
        };
        let conn = ctx.db.lock();
        for (&(key, original), zh) in pending.iter().zip(translated) {
            let zh = zh.trim();
            if !usable(zh, original) {
                continue;
            }
            if engine == Model {
                let _ = db::tr_put(&conn, &cache_key(original), zh);
            }
            if key == "title" && !id.is_empty() {
                let _ = db::set_blob(&conn, id, "title-zh", zh);
            }
            out[key] = Value::String(zh.into());
        }
        pending.retain(|(key, _)| out[*key].is_null());
        if pending.is_empty() {
            break;
        }
    }
    out
}

#[allow(dead_code)]
pub fn has_cjk_chars(s: &str) -> bool {
    s.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
}

fn resolve_bilingual_ai_provider(ctx: &CoreCtx) -> Option<settings::ResolvedProvider> {
    let s = settings::load_effective(ctx).ok()?;
    let has_bilingual = s["bilingualProvider"]
        .as_str()
        .is_some_and(|p| !p.trim().is_empty())
        || s["bilingualModel"]
            .as_str()
            .is_some_and(|m| !m.trim().is_empty());
    if has_bilingual {
        if let Ok(p) = crate::media::resolve_scenario_provider(
            ctx,
            "bilingualProvider",
            "bilingualModel",
            None,
            None,
        ) {
            if settings::provider_ready(&p) {
                return Some(p);
            }
        }
    }
    settings::resolve_translate_provider(ctx, None, None)
        .filter(settings::provider_ready)
        .or_else(|| {
            settings::resolve_default_provider(ctx, None, None)
                .ok()
                .filter(settings::provider_ready)
        })
        .or_else(|| {
            settings::resolve_chat_provider(ctx, None, None)
                .ok()
                .filter(settings::provider_ready)
        })
}

fn strip_markdown_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(after_open) = trimmed.strip_prefix("```") {
        let body = after_open
            .split_once('\n')
            .map(|(_, rest)| rest)
            .unwrap_or(after_open);
        body.strip_suffix("```").unwrap_or(body).trim()
    } else {
        trimmed
    }
}

pub(crate) fn parse_llm_translation_array(raw: &str, expected: usize) -> Option<Vec<String>> {
    if expected == 0 {
        return Some(Vec::new());
    }
    let clean = strip_markdown_fence(raw);
    let val: Value = serde_json::from_str(clean)
        .or_else(|_| {
            // 容错：模型可能在 JSON 前后附带说明文字，提取最外层对象或数组
            let obj_slice = clean
                .find('{')
                .and_then(|s| clean.rfind('}').map(|e| &clean[s..=e]));
            let arr_slice = clean
                .find('[')
                .and_then(|s| clean.rfind(']').map(|e| &clean[s..=e]));
            obj_slice
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .or_else(|| arr_slice.and_then(|s| serde_json::from_str::<Value>(s).ok()))
                .ok_or(())
        })
        .ok()?;
    let arr = val
        .get("translations")
        .and_then(Value::as_array)
        .or_else(|| val.as_array())?;
    if arr.len() != expected {
        return None;
    }
    Some(
        arr.iter()
            .map(|v| v.as_str().unwrap_or("").trim().to_string())
            .collect(),
    )
}

async fn translate_paragraphs_with_llm(
    ctx: &CoreCtx,
    provider: &settings::ResolvedProvider,
    title: &str,
    author: &str,
    lines: &[String],
    precision: bool,
    glossary: &[(String, String)],
) -> Option<Vec<String>> {
    if lines.is_empty() {
        return Some(Vec::new());
    }
    if llm::needs_numbered_translation(&provider.provider) {
        return core_translate::translate_numbered(ctx, &provider.provider, lines, "zh-CN", &NoopSink).await.ok();
    }
    let req_id = format!("bilingual-{}", short_hash(&lines.join("|"), 12));
    let ctx_header = match (author.trim().is_empty(), title.trim().is_empty()) {
        (false, false) => format!("上下文参考：作者 {author} · 标题「{title}」\n"),
        (false, true) => format!("上下文参考：作者 {author}\n"),
        (true, false) => format!("上下文参考：标题「{title}」\n"),
        (true, true) => String::new(),
    };
    let glossary_header = format_glossary_prompt(glossary);
    let system_prompt = if precision {
        "你是秉持「翻译即改写」理念的资深中文出版主译，将输入数组中的每一项外文重铸为地道、利落、无翻译腔的简体中文：\n\
        1. 意合优先：彻底摆脱英语被动语态、冗长定语和抽象名词堆砌，按母语中文的逻辑和语序重构句式；\n\
        2. 术语精准：技术/学术术语用行业通行译法；无公认译法的专有名词、产品名、代码、URL、@handle 保留原文不加注释；\n\
        3. 静默校对：在内部完成「理解→初译→去翻译腔与漏译校对」，严禁输出任何思考过程或解释；\n\
        4. 严格保持输入数组 1:1 逐项对应，不得合并或拆分，仅返回合法 JSON 对象：{\"translations\": [\"中文1\", \"中文2\", ...]}。"
    } else {
        "你是面向中文知识工作者的双语出版编辑，请结合文章或推文上下文，将输入数组中的每一项外文自然、准确、信达雅地翻译成简体中文：\n\
        1. 拒绝机械逐字直译，保持术语、人名、产品名与代码标识准确，URL、@handle 与符号保留原样；\n\
        2. 严格保持输入数组的逐项 1:1 对应关系，不得合并或拆分数目；\n\
        3. 仅返回合法 JSON 对象：{\"translations\": [\"中文1\", \"中文2\", ...]}，数组长度必须与输入完全一致。"
    };
    let numbered: Vec<Value> = lines
        .iter()
        .enumerate()
        .map(|(i, s)| json!({ "i": i, "text": s }))
        .collect();
    let user_prompt = format!(
        "{ctx_header}{glossary_header}请逐项翻译以下 {} 条内容，严格输出 {{\"translations\": [...]}}：\n{}",
        lines.len(),
        serde_json::to_string_pretty(&numbered).unwrap_or_default()
    );
    let raw = ops::llm_chat(
        ctx,
        &req_id,
        &provider.provider,
        system_prompt,
        &[llm::Message {
            role: "user".into(),
            content: user_prompt,
        }],
        Some(4096),
        Some(provider.provider.protocol == "openai" || provider.provider.protocol == "cli"),
        Some(true),
        &NoopSink,
    )
    .await
    .ok();

    if let Some(ans) = raw.as_deref() {
        if let Some(parsed) = parse_llm_translation_array(ans, lines.len()) {
            return Some(parsed);
        }
    }

    // 兜底：若模型未遵循 JSON 数组长度要求，回退到 batch 分段对齐引擎
    let segments: Vec<_> = lines
        .iter()
        .map(|text| Segment {
            text: text.clone(),
            start: 0.,
            end: 0.,
            words: None,
            speaker: None,
        })
        .collect();
    let batch = ai::Batch {
        ids: (0..lines.len()).collect(),
    };
    let mut translated = ai::translate_batch(
        ctx,
        provider,
        &segments,
        &batch,
        title,
        "",
        None,
        "zh-CN",
        false,
        &NoopSink,
    )
    .await
    .ok()?;
    Some(
        batch
            .ids
            .iter()
            .map(|id| translated.remove(id).unwrap_or_default())
            .collect(),
    )
}

/// 批量翻译播客/视频/文章列表标题：保留品牌与人名专有名词、规范中英文及竖线空格，严格 1:1 对齐。
pub(crate) async fn translate_titles_with_llm(
    ctx: &CoreCtx,
    provider: &settings::ResolvedProvider,
    titles: &[String],
) -> Option<Vec<String>> {
    if titles.is_empty() {
        return Some(Vec::new());
    }
    if llm::needs_numbered_translation(&provider.provider)
        || (llm::is_hosted_index_translate(&provider.provider)
            && (titles.len() > core_translate::INDEX_TRANSLATE_BATCH_ITEMS
                || titles.iter().map(|s| s.chars().count()).sum::<usize>() > core_translate::INDEX_TRANSLATE_BATCH_CHARS))
    {
        return core_translate::translate_numbered(ctx, &provider.provider, titles, "zh-CN", &NoopSink).await.ok();
    }
    let req_id = format!("titles-{}", short_hash(&titles.join("|"), 12));
    let system_prompt = "你是资深科技与人文媒体双语编辑，请将输入数组中的每一条外文播客/视频/文章标题翻译为自然、准确、简洁的简体中文标题：\n\
        1. 保留行业公认或无通译的公司名、产品名、播客名、人名及缩写（如 a16z、Databricks、Prime Intellect、Amca、Tacit Labs 等），不要生硬音译或字面直译；\n\
        2. 保留并规范分隔符排版（如 ` | ` 两侧留空格），不要加引号、书名号或多余解释；\n\
        3. 严格保持输入数组的逐项 1:1 对应关系，不得合并、拆分或遗漏；\n\
        4. 仅返回合法 JSON 对象：{\"translations\": [\"中文标题1\", \"中文标题2\", ...]}，数组长度必须与输入完全一致。";
    let numbered: Vec<Value> = titles
        .iter()
        .enumerate()
        .map(|(i, s)| json!({ "i": i, "text": s }))
        .collect();
    let user_prompt = format!(
        "请逐项翻译以下 {} 条列表标题，严格输出 {{\"translations\": [...]}}：\n{}",
        titles.len(),
        serde_json::to_string_pretty(&numbered).unwrap_or_default()
    );
    let raw = ops::llm_chat(
        ctx,
        &req_id,
        &provider.provider,
        system_prompt,
        &[llm::Message {
            role: "user".into(),
            content: user_prompt,
        }],
        Some(4096),
        Some(provider.provider.protocol == "openai" || provider.provider.protocol == "cli"),
        Some(true),
        &NoopSink,
    )
    .await
    .ok();

    if let Some(ans) = raw.as_deref() {
        if let Some(parsed) = parse_llm_translation_array(ans, titles.len()) {
            return Some(parsed);
        }
    }

    let segments: Vec<_> = titles
        .iter()
        .map(|text| Segment {
            text: text.clone(),
            start: 0.,
            end: 0.,
            words: None,
            speaker: None,
        })
        .collect();
    let batch = ai::Batch {
        ids: (0..titles.len()).collect(),
    };
    let mut translated = ai::translate_batch(
        ctx,
        provider,
        &segments,
        &batch,
        "",
        "",
        None,
        "zh-CN",
        false,
        &NoopSink,
    )
    .await
    .ok()?;
    Some(
        batch
            .ids
            .iter()
            .map(|id| translated.remove(id).unwrap_or_default())
            .collect(),
    )
}

/// Shared AI-first + Google Translate fallback batch translator (with `bilingual-ai-v2` cache).
pub(crate) async fn translate_lines_batch(
    state: &SipState,
    title: &str,
    author: &str,
    raw_list: &[String],
    force: bool,
) -> (Vec<Option<String>>, String) {
    translate_lines_batch_with_glossary(state, title, author, raw_list, force, &[]).await
}

pub(crate) async fn translate_lines_batch_with_glossary(
    state: &SipState,
    title: &str,
    author: &str,
    raw_list: &[String],
    force: bool,
    glossary: &[(String, String)],
) -> (Vec<Option<String>>, String) {
    let ctx = &state.subcast;
    let cfg = settings::load_effective(ctx).unwrap_or_default();
    let force_google = cfg["bilingualTranslateMode"].as_str() == Some("google")
        || (cfg["bilingualTranslateMode"].as_str().is_none()
            && cfg["bilingualProvider"]
                .as_str()
                .map(str::trim)
                .unwrap_or("")
                .is_empty()
            && cfg["translateMode"].as_str() == Some("google"));
    let ai_provider = if force_google {
        None
    } else {
        resolve_bilingual_ai_provider(ctx)
    };
    let plan: &[Engine] = if ai_provider.is_some() {
        &[Model, Google]
    } else {
        &[Google]
    };
    let prefer_ai = ai_provider.is_some();
    let precision = state.rss_read().get_sip_settings().bilingual_translate_style == "precision";
    let g_hash = glossary_hash(glossary);

    let hosted = ai_provider.as_ref().is_some_and(|p| llm::is_hosted_index_translate(&p.provider));
    let chars = if hosted { core_translate::INDEX_TRANSLATE_BATCH_CHARS } else { 2400 };
    let parts = LineParts::new(raw_list, chars);
    let mut results: Vec<Option<String>> = vec![None; parts.texts.len()];
    let mut pending: Vec<(usize, String)> = Vec::new();
    let mut used_engine = "cache".to_string();

    {
        let conn = ctx.db.lock();
        for (idx, text) in parts.texts.iter().enumerate() {
            let trimmed = text.as_str();
            if !force {
                let hit = if prefer_ai {
                    db::tr_get(&conn, &ai_cache_key_with_glossary(trimmed, precision, &g_hash))
                        .ok()
                        .flatten()
                        .filter(|s| usable(s, trimmed))
                } else {
                    db::tr_get(&conn, &ai_cache_key_with_glossary(trimmed, precision, &g_hash))
                        .ok()
                        .flatten()
                        .or_else(|| db::tr_get(&conn, &cache_key(trimmed)).ok().flatten())
                        .filter(|s| usable(s, trimmed))
                };
                if let Some(cached) = hit {
                    results[idx] = Some(cached);
                    continue;
                }
            }
            pending.push((idx, trimmed.to_string()));
        }
    }

    if !pending.is_empty() {
        for &engine in plan {
            if pending.is_empty() {
                break;
            }
            let ai_is_cli = ai_provider
                .as_ref()
                .is_some_and(|p| p.provider.protocol == "cli");
            let texts: Vec<String> = pending.iter().map(|(_, text)| text.clone()).collect();
            let batch_chars = if engine == Model { chars } else { 10 * chars };
            let mut offset = 0;
            for lines in request_groups(&texts, 10, batch_chars) {
                let chunk = &pending[offset..offset + lines.len()];
                offset += lines.len();
                let limit = if engine == Google {
                    20
                } else if hosted {
                    15
                } else if ai_is_cli {
                    95
                } else {
                    42
                };
                let result = timeout(Duration::from_secs(limit), async {
                    if engine == Model {
                        if let Some(ref prov) = ai_provider {
                            translate_paragraphs_with_llm(ctx, prov, title, author, lines, precision, glossary).await
                        } else {
                            None
                        }
                    } else {
                        ops::translate_texts(ctx, lines, Some("zh-CN")).await.ok()
                    }
                })
                .await;
                let Ok(Some(translated)) = result else {
                    continue;
                };
                used_engine = if engine == Model { "model" } else { "free" }.to_string();
                let conn = ctx.db.lock();
                for ((idx, original), zh) in chunk.iter().zip(translated) {
                    let raw_zh = zh.trim();
                    let adjusted = if engine == Google && !glossary.is_empty() {
                        apply_glossary_fallback(raw_zh, glossary)
                    } else {
                        raw_zh.to_string()
                    };
                    let clean_zh = adjusted.trim();
                    if usable(clean_zh, original) {
                        let key = if engine == Model {
                            ai_cache_key_with_glossary(original, precision, &g_hash)
                        } else {
                            cache_key(original)
                        };
                        let _ = db::tr_put(&conn, &key, clean_zh);
                        results[*idx] = Some(clean_zh.to_string());
                    }
                }
            }
            pending.retain(|(idx, _)| results[*idx].is_none());
        }
    }

    (parts.restore(&results, "zh-CN"), used_engine)
}

/// Batch paragraph translation endpoint for automatic immersive bilingual reading.
/// Prefers context-aware LLM translation when any AI provider is ready (separate `bilingual-ai-v2` cache key), falling back cleanly to Google Translate.
pub async fn translate_paragraphs(state: &SipState, payload: &Value) -> Value {
    let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
    let title = payload.get("title").and_then(Value::as_str).unwrap_or("");
    let author = payload.get("author").and_then(Value::as_str).unwrap_or("");
    let raw_list: Vec<String> = payload
        .get("paragraphs")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .take(48)
                .collect()
        })
        .unwrap_or_default();
    let glossary: Vec<(String, String)> = payload
        .get("glossary")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| {
                    let en = v.get("en").and_then(Value::as_str)?.trim();
                    let zh = v.get("zh").and_then(Value::as_str)?.trim();
                    if en.is_empty() || zh.is_empty() {
                        None
                    } else {
                        Some((en.to_string(), zh.to_string()))
                    }
                })
                .take(60)
                .collect()
        })
        .unwrap_or_default();

    let (results, used_engine) =
        translate_lines_batch_with_glossary(state, title, author, &raw_list, force, &glossary)
            .await;

    json!({
        "translations": results,
        "engine": used_engine,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn respects_engine_preference_and_rejects_echoes() {
        assert_eq!(
            bilingual_engines(&json!({"translateMode":"google","translateProvider":"model"})),
            &[Google]
        );
        assert_eq!(
            bilingual_engines(&json!({"bilingualTranslateMode":"google","bilingualProvider":"deepseek"})),
            &[Google]
        );
        assert_eq!(
            bilingual_engines(&json!({"bilingualTranslateMode":"auto","translateMode":"google","bilingualProvider":"deepseek"})),
            &[Model, Google]
        );
        assert_eq!(
            bilingual_engines(&json!({"translateMode":"auto","translateProvider":"model"})),
            &[Model, Google]
        );
        assert_eq!(bilingual_engines(&json!({})), &[Google, Model]);
        assert!(usable("走进 Canva", "Inside Canva"));
        assert!(!usable("Inside Canva", "Inside Canva"));
        assert!(!usable("other English", "Inside Canva"));
        assert_ne!(cache_key("First summary"), cache_key("Revised summary"));
        assert_ne!(ai_cache_key("Inside Canva", false), cache_key("Inside Canva"));
        assert_ne!(ai_cache_key("Inside Canva", true), ai_cache_key("Inside Canva", false));
        assert!(!has_cjk_chars("OpenAI"));
        assert!(has_cjk_chars("OpenAI 发布"));
    }

    #[test]
    fn parses_llm_bilingual_json_object_and_fenced_array() {
        let obj = r#"{"translations": ["第一句。", "第二句。"]}"#;
        assert_eq!(
            parse_llm_translation_array(obj, 2),
            Some(vec!["第一句。".into(), "第二句。".into()])
        );
        let fenced = "```json\n[\"第一段\", \"第二段\"]\n```";
        assert_eq!(
            parse_llm_translation_array(fenced, 2),
            Some(vec!["第一段".into(), "第二段".into()])
        );
        assert_eq!(parse_llm_translation_array(obj, 3), None);
    }

    #[test]
    fn glossary_cache_key_isolated_and_fallback_applies() {
        let g = vec![("Attention".to_string(), "注意力机制".to_string())];
        let gh = glossary_hash(&g);
        assert!(!gh.is_empty());
        assert_eq!(
            ai_cache_key_with_glossary("Hello", false, ""),
            ai_cache_key("Hello", false)
        );
        assert_ne!(
            ai_cache_key_with_glossary("Hello", false, &gh),
            ai_cache_key("Hello", false)
        );
        assert_eq!(
            apply_glossary_fallback("使用 attention 模型", &g),
            "使用 注意力机制 模型"
        );
    }
}
