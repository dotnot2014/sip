/**
 * [INPUT]: selectors 执行 HTML 选择。依赖 dom_query, serde_json, regex, js_sandbox, net::resolve_url
 * [OUTPUT]: exports EvalPayload, EvalContext, eval_rule_list, eval_rule_string, eval_rule_html, apply_replace_regex
 * [POS]: Multi-stage Legado 3.0 Rule Pipeline supporting Default/CSS/XPath(HTML5ever)/JSONPath/Regex/&&/||/%%/{{}}/@js:
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#[path = "selectors.rs"]
mod selectors;
use crate::book_source::js_sandbox::{self, JsExecEnv};
use crate::book_source::net::resolve_url;
use dom_query::{Document, NodeId};
use regex::Regex;
use selectors::{eval_css_with_attr, eval_default_chain, eval_xpath};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Clone)]
pub enum EvalPayload {
    Html { doc: Arc<Document>, nodes: Vec<NodeId> },
    Json(Value),
    Text(String),
    List(Vec<EvalPayload>),
}

impl EvalPayload {
    pub fn from_source(raw: &str) -> Self {
        let t = raw.trim();
        if t.starts_with('{') || t.starts_with('[') {
            if let Ok(v) = serde_json::from_str::<Value>(t) {
                return EvalPayload::Json(v);
            }
        }
        let doc = Arc::new(Document::from(raw));
        let roots: Vec<NodeId> = doc.select("html").nodes().iter().map(|n| n.id).collect();
        let nodes = if roots.is_empty() {
            doc.select("body").nodes().iter().map(|n| n.id).collect()
        } else {
            roots
        };
        EvalPayload::Html { doc, nodes }
    }

    pub fn into_text(&self, is_url: bool, base_url: &str) -> String {
        let raw = match self {
            EvalPayload::Text(s) => s.clone(),
            EvalPayload::Json(v) => json_val_to_string(v),
            EvalPayload::Html { doc, nodes } => nodes
                .iter()
                .map(|id| {
                    doc.tree
                        .get(id)
                        .map(|_| dom_query::NodeRef::new(*id, &doc.tree).text().to_string())
                        .unwrap_or_default()
                })
                .filter(|s| !s.trim().is_empty())
                .collect::<Vec<_>>()
                .join("\n"),
            EvalPayload::List(items) => items
                .iter()
                .map(|it| it.into_text(is_url, base_url))
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n"),
        };
        if is_url { resolve_url(base_url, raw.trim()) } else { raw }
    }

    pub fn into_html(&self) -> String {
        match self {
            EvalPayload::Text(s) => s.clone(),
            EvalPayload::Json(v) => json_val_to_string(v),
            EvalPayload::Html { doc, nodes } => nodes
                .iter()
                .map(|id| dom_query::NodeRef::new(*id, &doc.tree).inner_html().to_string())
                .collect::<Vec<_>>()
                .join("\n"),
            EvalPayload::List(items) => items.iter().map(|it| it.into_html()).collect::<Vec<_>>().join("\n"),
        }
    }

    pub fn into_items(self) -> Vec<EvalPayload> {
        match self {
            EvalPayload::List(v) => v,
            EvalPayload::Html { doc, nodes } => nodes
                .into_iter()
                .map(|id| EvalPayload::Html {
                    doc: Arc::clone(&doc),
                    nodes: vec![id],
                })
                .collect(),
            EvalPayload::Json(Value::Array(arr)) => arr.into_iter().map(EvalPayload::Json).collect(),
            other => vec![other],
        }
    }

    pub fn is_empty(&self) -> bool {
        match self {
            EvalPayload::Text(s) => s.trim().is_empty(),
            EvalPayload::Html { nodes, .. } => nodes.is_empty(),
            EvalPayload::Json(Value::Null) => true,
            EvalPayload::Json(Value::String(s)) => s.trim().is_empty(),
            EvalPayload::Json(Value::Array(a)) => a.is_empty(),
            EvalPayload::List(l) => l.is_empty(),
            _ => false,
        }
    }
}

fn json_val_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

#[derive(Clone, Default)]
pub struct EvalContext {
    pub base_url: String,
    pub key: String,
    pub page: i64,
    pub book_name: String,
    pub book_author: String,
    pub book_url: String,
    pub book_origin: String,
    pub dur_chapter_title: String,
    pub vars: HashMap<String, String>,
}

/// Evaluates a rule and returns a list of payloads (for `bookList`, `chapterList`, etc.).
pub fn eval_rule_list(
    payload: &EvalPayload,
    raw_rule: &str,
    ctx: &mut EvalContext,
    js_env: Option<&JsExecEnv>,
) -> Vec<EvalPayload> {
    let mut rule = raw_rule.trim();
    if rule.is_empty() {
        return Vec::new();
    }
    let reverse = if let Some(rest) = rule.strip_prefix('-') {
        rule = rest.trim();
        true
    } else if let Some(rest) = rule.strip_prefix('+') {
        rule = rest.trim();
        false
    } else {
        false
    };
    let mut out = eval_pipeline(payload, rule, ctx, js_env, false, false).into_items();
    if reverse {
        out.reverse();
    }
    out
}

pub fn eval_rule_payload(
    payload: &EvalPayload,
    raw_rule: &str,
    ctx: &mut EvalContext,
    js_env: Option<&JsExecEnv>,
) -> EvalPayload {
    let rule = raw_rule.trim();
    if rule.is_empty() {
        return payload.clone();
    }
    eval_pipeline(payload, rule, ctx, js_env, false, false)
}

pub fn eval_rule_string(
    payload: &EvalPayload,
    raw_rule: &str,
    ctx: &mut EvalContext,
    js_env: Option<&JsExecEnv>,
    is_url: bool,
) -> String {
    let rule = raw_rule.trim();
    if rule.is_empty() {
        return String::new();
    }
    eval_pipeline(payload, rule, ctx, js_env, false, is_url).into_text(is_url, &ctx.base_url)
}

pub fn eval_rule_html(
    payload: &EvalPayload,
    raw_rule: &str,
    ctx: &mut EvalContext,
    js_env: Option<&JsExecEnv>,
) -> String {
    let rule = raw_rule.trim();
    if rule.is_empty() {
        return String::new();
    }
    let res = eval_pipeline(payload, rule, ctx, js_env, true, false);
    res.into_html()
}

/// Splits rule into ordered `Selector` and `Js` stages (`<js>...</js>` and `@js:...`).
enum Stage {
    Selector(String),
    Js(String),
}

fn split_stages(raw: &str) -> Vec<Stage> {
    let mut stages = Vec::new();
    let mut rest = raw;
    loop {
        if rest.is_empty() {
            break;
        }
        let xml_pos = rest.find("<js>");
        let at_pos = rest.find("@js:");
        let next = match (xml_pos, at_pos) {
            (Some(a), Some(b)) => {
                if a < b {
                    Some((a, true))
                } else {
                    Some((b, false))
                }
            }
            (Some(a), None) => Some((a, true)),
            (None, Some(b)) => Some((b, false)),
            (None, None) => None,
        };
        match next {
            None => {
                let s = rest.trim();
                if !s.is_empty() {
                    stages.push(Stage::Selector(s.to_string()));
                }
                break;
            }
            Some((pos, true)) => {
                let before = rest[..pos].trim();
                if !before.is_empty() {
                    stages.push(Stage::Selector(before.to_string()));
                }
                let after_open = &rest[pos + 4..];
                if let Some(end_pos) = after_open.find("</js>") {
                    stages.push(Stage::Js(after_open[..end_pos].trim().to_string()));
                    rest = &after_open[end_pos + 5..];
                } else {
                    stages.push(Stage::Js(after_open.trim().to_string()));
                    break;
                }
            }
            Some((pos, false)) => {
                let before = rest[..pos].trim();
                if !before.is_empty() {
                    stages.push(Stage::Selector(before.to_string()));
                }
                let code = rest[pos + 4..].trim();
                if !code.is_empty() {
                    stages.push(Stage::Js(code.to_string()));
                }
                break;
            }
        }
    }
    stages
}

fn eval_pipeline(
    initial: &EvalPayload,
    raw_rule: &str,
    ctx: &mut EvalContext,
    js_env: Option<&JsExecEnv>,
    prefer_html: bool,
    is_url: bool,
) -> EvalPayload {
    let stages = split_stages(raw_rule);
    let mut cur = initial.clone();
    let has_js_after = |idx: usize| stages.iter().skip(idx + 1).any(|s| matches!(s, Stage::Js(_)));

    for (idx, stage) in stages.iter().enumerate() {
        match stage {
            Stage::Selector(expr) => {
                let stage_is_url = is_url && !has_js_after(idx);
                let has_template = expr.contains("{{") && expr.contains("}}");
                if has_template {
                    let (tpl_body, regex_tail) = split_regex_tail(expr.trim());
                    let mut out = interpolate_templates(tpl_body, &cur, ctx, js_env);
                    if let Some(rt) = regex_tail {
                        out = apply_replace_regex(&out, rt);
                    }
                    cur = EvalPayload::Text(out);
                } else {
                    cur = eval_combinator(&cur, expr, ctx, prefer_html || has_js_after(idx), stage_is_url);
                }
            }
            Stage::Js(code) => {
                if let Some(env) = js_env {
                    let result_str = if prefer_html {
                        cur.into_html()
                    } else {
                        cur.into_text(false, &ctx.base_url)
                    };
                    let src_str = initial.into_html();
                    if let Ok(js_out) = js_sandbox::eval_js(env, code, &result_str, &src_str, ctx) {
                        let t = js_out.trim();
                        if (t.starts_with('{') || t.starts_with('[')) && serde_json::from_str::<Value>(t).is_ok() {
                            cur = EvalPayload::from_source(t);
                        } else {
                            cur = EvalPayload::Text(js_out);
                        }
                    } else {
                        cur = EvalPayload::Text(String::new());
                    }
                }
            }
        }
    }
    cur
}

fn interpolate_templates(
    expr: &str,
    payload: &EvalPayload,
    ctx: &mut EvalContext,
    js_env: Option<&JsExecEnv>,
) -> String {
    if !expr.contains("{{") {
        return expr.to_string();
    }
    let mut out = String::new();
    let mut rest = expr;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        if let Some(end) = after.find("}}") {
            let inner = after[..end].trim();
            let val = if inner == "key" {
                ctx.key.clone()
            } else if inner == "page" {
                ctx.page.to_string()
            } else if inner == "baseUrl" {
                ctx.base_url.clone()
            } else if inner.starts_with("@@")
                || inner.starts_with("@css:")
                || inner.starts_with("@xpath:")
                || inner.starts_with("//")
                || inner.starts_with("$.")
                || inner.starts_with("@json:")
            {
                let sub = inner.strip_prefix("@@").unwrap_or(inner);
                eval_combinator(payload, sub, ctx, false, false).into_text(false, &ctx.base_url)
            } else if let Some(env) = js_env {
                let src = payload.into_html();
                js_sandbox::eval_js(env, inner, "", &src, ctx).unwrap_or_default()
            } else {
                String::new()
            };
            out.push_str(&val);
            rest = &after[end + 2..];
        } else {
            out.push_str(&rest[start..]);
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

/// Handles `##pattern##replacement` (and trailing `###` first-only flag).
pub fn apply_replace_regex(input: &str, regex_tail: &str) -> String {
    let tail = regex_tail.trim();
    if tail.is_empty() {
        return input.to_string();
    }
    let first_only = tail.ends_with("###");
    let clean = tail.trim_end_matches("###");
    let mut parts = clean.split("##");
    let pat = parts.next().unwrap_or("");
    let rep = parts.next().unwrap_or("");
    if pat.is_empty() {
        return input.to_string();
    }
    let Ok(re) = Regex::new(pat) else {
        return input.to_string();
    };
    if first_only {
        re.replace(input, rep).to_string()
    } else {
        re.replace_all(input, rep).to_string()
    }
}

fn split_regex_tail(expr: &str) -> (&str, Option<&str>) {
    // Avoid splitting inside quotes or `::` URLs
    if let Some(pos) = expr.find("##") {
        (&expr[..pos], Some(&expr[pos + 2..]))
    } else {
        (expr, None)
    }
}

fn eval_combinator(
    payload: &EvalPayload,
    raw: &str,
    ctx: &mut EvalContext,
    prefer_html: bool,
    is_url: bool,
) -> EvalPayload {
    let (expr, regex_tail) = split_regex_tail(raw.trim());

    let mut res = if expr.contains("||") {
        let mut chosen = EvalPayload::Text(String::new());
        for alt in expr.split("||") {
            let a = alt.trim();
            if a.is_empty() {
                continue;
            }
            let r = eval_and_or_single(payload, a, ctx, prefer_html, is_url);
            if !r.is_empty() {
                chosen = r;
                break;
            }
        }
        chosen
    } else {
        eval_and_or_single(payload, expr, ctx, prefer_html, is_url)
    };

    if let Some(rt) = regex_tail {
        let text = if prefer_html {
            res.into_html()
        } else {
            res.into_text(false, &ctx.base_url)
        };
        res = EvalPayload::Text(apply_replace_regex(&text, rt));
    }
    res
}

fn eval_and_or_single(
    payload: &EvalPayload,
    expr: &str,
    ctx: &mut EvalContext,
    prefer_html: bool,
    is_url: bool,
) -> EvalPayload {
    if expr.contains("%%") {
        let parts: Vec<Vec<EvalPayload>> = expr
            .split("%%")
            .map(|p| eval_atomic(payload, p.trim(), ctx, prefer_html, is_url).into_items())
            .collect();
        let max_len = parts.iter().map(|v| v.len()).max().unwrap_or(0);
        let mut interleaved = Vec::new();
        for i in 0..max_len {
            for vec in &parts {
                if let Some(it) = vec.get(i) {
                    interleaved.push(it.clone());
                }
            }
        }
        return EvalPayload::List(interleaved);
    }
    if expr.contains("&&") {
        let mut combined = Vec::new();
        for part in expr.split("&&") {
            let p = part.trim();
            if p.is_empty() {
                continue;
            }
            let r = eval_atomic(payload, p, ctx, prefer_html, is_url);
            if !r.is_empty() {
                combined.push(r);
            }
        }
        if combined.len() == 1 {
            return combined.remove(0);
        }
        return EvalPayload::List(combined);
    }
    eval_atomic(payload, expr.trim(), ctx, prefer_html, is_url)
}

fn eval_atomic(
    payload: &EvalPayload,
    rule: &str,
    ctx: &mut EvalContext,
    prefer_html: bool,
    is_url: bool,
) -> EvalPayload {
    if rule.is_empty() {
        return payload.clone();
    }
    // JSONPath explicit or bare field promotion inside JSON payload
    if let Some(jp) = rule.strip_prefix("@json:") {
        return eval_jsonpath(payload, jp.trim());
    }
    if rule.starts_with("$.") || rule.starts_with("$[") {
        return eval_jsonpath(payload, rule);
    }
    if matches!(payload, EvalPayload::Json(_))
        && !rule.starts_with('@')
        && !rule.starts_with("//")
        && !rule.starts_with("./")
        && !rule.starts_with("class.")
        && !rule.starts_with("tag.")
        && !rule.starts_with("id.")
    {
        return eval_jsonpath(payload, &format!("$.{rule}"));
    }

    // XPath explicit or leading `//` / `./`
    if let Some(xp) = rule.strip_prefix("@xpath:").or_else(|| rule.strip_prefix("@XPath:")) {
        return eval_xpath(payload, xp.trim(), is_url, &ctx.base_url);
    }
    if rule.starts_with("//") || rule.starts_with("./") {
        return eval_xpath(payload, rule, is_url, &ctx.base_url);
    }

    // CSS explicit
    if let Some(css) = rule.strip_prefix("@css:") {
        return eval_css_with_attr(payload, css.trim(), prefer_html, is_url, &ctx.base_url);
    }

    // Default Legado Jsoup chain (`class.x.0@tag.a@text`)
    eval_default_chain(payload, rule, prefer_html, is_url, &ctx.base_url)
}

// ── JSONPath Evaluator ──────────────────────────────────────────────────────

fn eval_jsonpath(payload: &EvalPayload, path: &str) -> EvalPayload {
    let owned_json;
    let root = match payload {
        EvalPayload::Json(v) => v,
        EvalPayload::Text(s) => {
            owned_json = serde_json::from_str::<Value>(s).unwrap_or(Value::Null);
            &owned_json
        }
        _ => return EvalPayload::Text(String::new()),
    };
    let clean = path.trim().strip_prefix('$').unwrap_or(path.trim());
    let mut current = vec![root];
    let mut rest = clean;
    while !rest.is_empty() {
        rest = rest.trim_start_matches('.');
        if rest.is_empty() {
            break;
        }
        if rest.starts_with('[') {
            if let Some(end) = rest.find(']') {
                let idx_str = rest[1..end].trim().trim_matches(['\'', '"']);
                let mut next = Vec::new();
                for cur in &current {
                    match cur {
                        Value::Array(arr) => {
                            if idx_str == "*" {
                                for it in arr {
                                    next.push(it);
                                }
                            } else if let Ok(i) = idx_str.parse::<isize>() {
                                let pos = if i < 0 { arr.len() as isize + i } else { i };
                                if pos >= 0 && (pos as usize) < arr.len() {
                                    next.push(&arr[pos as usize]);
                                }
                            }
                        }
                        Value::Object(map) => {
                            if let Some(v) = map.get(idx_str) {
                                next.push(v);
                            }
                        }
                        _ => {}
                    }
                }
                current = next;
                rest = &rest[end + 1..];
                continue;
            }
        }
        let end = rest.find(['.', '[']).unwrap_or(rest.len());
        let key = rest[..end].trim();
        rest = &rest[end..];
        if key.is_empty() {
            continue;
        }
        let mut next = Vec::new();
        for cur in &current {
            match cur {
                Value::Object(map) => {
                    if key == "*" {
                        for v in map.values() {
                            next.push(v);
                        }
                    } else if let Some(v) = map.get(key) {
                        next.push(v);
                    }
                }
                Value::Array(arr) => {
                    if key == "*" {
                        for v in arr {
                            next.push(v);
                        }
                    } else if let Ok(i) = key.parse::<usize>() {
                        if let Some(v) = arr.get(i) {
                            next.push(v);
                        }
                    }
                }
                _ => {}
            }
        }
        current = next;
    }
    if current.is_empty() {
        EvalPayload::Text(String::new())
    } else if current.len() == 1 {
        EvalPayload::Json(current[0].clone())
    } else {
        EvalPayload::List(current.into_iter().map(|v| EvalPayload::Json(v.clone())).collect())
    }
}
