//! [INPUT]: EvalPayload 提供文档和节点。dom_query 提供选择器。
//! [OUTPUT]: 解析默认链、CSS 和 XPath。按片段切片并取文本或属性。
//! [POS]: 仅由 rule_engine 的单步规则求值调用。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::*;

// ── Default Legado Jsoup-like Chain ─────────────────────────────────────────

pub(super) fn eval_default_chain(
    payload: &EvalPayload,
    rule: &str,
    prefer_html: bool,
    is_url: bool,
    base_url: &str,
) -> EvalPayload {
    let owned_doc;
    let (doc_arc, mut nodes): (Arc<Document>, Vec<NodeId>) = match payload {
        EvalPayload::Html { doc, nodes } => (Arc::clone(doc), nodes.clone()),
        EvalPayload::Text(s) => {
            owned_doc = Arc::new(Document::from(s.as_str()));
            let n = owned_doc.select("body").nodes().iter().map(|x| x.id).collect();
            (owned_doc, n)
        }
        EvalPayload::Json(v) => return EvalPayload::Text(json_val_to_string(v)),
        EvalPayload::List(items) => {
            let mut out = Vec::new();
            for it in items {
                out.push(eval_default_chain(it, rule, prefer_html, is_url, base_url));
            }
            return EvalPayload::List(out);
        }
    };

    let leading_at = rule.trim_start().starts_with('@');
    let segments: Vec<&str> = rule.split('@').map(str::trim).filter(|s| !s.is_empty()).collect();
    let seg_count = segments.len();
    for (idx, seg) in segments.into_iter().enumerate() {
        let is_last = idx + 1 == seg_count;
        match seg {
            "text" => {
                let txt = nodes
                    .iter()
                    .map(|id| dom_query::NodeRef::new(*id, &doc_arc.tree).text().to_string())
                    .filter(|s| !s.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                return EvalPayload::Text(txt);
            }
            "ownText" => {
                let txt = nodes
                    .iter()
                    .map(|id| {
                        let nr = dom_query::NodeRef::new(*id, &doc_arc.tree);
                        let direct: Vec<String> = nr
                            .children()
                            .into_iter()
                            .filter(|c| c.is_text())
                            .map(|c| c.text().to_string())
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                            .collect();
                        if !direct.is_empty() {
                            direct.join(" ")
                        } else {
                            nr.text().to_string()
                        }
                    })
                    .filter(|s| !s.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                return EvalPayload::Text(txt);
            }
            "textNodes" => {
                let mut parts = Vec::new();
                for id in &nodes {
                    let nr = dom_query::NodeRef::new(*id, &doc_arc.tree);
                    for child in nr.children() {
                        if child.is_text() {
                            let t = child.text().to_string();
                            if !t.trim().is_empty() {
                                parts.push(t.trim().to_string());
                            }
                        }
                    }
                }
                return EvalPayload::Text(parts.join("\n"));
            }
            "html" | "all" => {
                let html = nodes
                    .iter()
                    .map(|id| dom_query::NodeRef::new(*id, &doc_arc.tree).inner_html().to_string())
                    .collect::<Vec<_>>()
                    .join("\n");
                return EvalPayload::Text(html);
            }
            "outerHtml" => {
                let html = nodes
                    .iter()
                    .map(|id| dom_query::NodeRef::new(*id, &doc_arc.tree).html().to_string())
                    .collect::<Vec<_>>()
                    .join("\n");
                return EvalPayload::Text(html);
            }
            "href" | "src" | "alt" | "title" | "content" | "value" | "data-src" | "data-original"
            | "data-lazy" | "onclick" => {
                return EvalPayload::Text(extract_attr_values(&doc_arc, &nodes, seg, is_url, base_url));
            }
            "children" => {
                let mut next = Vec::new();
                for id in &nodes {
                    let nr = dom_query::NodeRef::new(*id, &doc_arc.tree);
                    for c in nr.children() {
                        if c.is_element() {
                            next.push(c.id);
                        }
                    }
                }
                nodes = next;
            }
            _ => {
                let valid_attr_ident = is_valid_attr_name(seg);
                if is_last
                    && valid_attr_ident
                    && (leading_at
                        || seg.starts_with("data-")
                        || seg.starts_with("aria-")
                        || seg.starts_with("on"))
                {
                    return EvalPayload::Text(extract_attr_values(&doc_arc, &nodes, seg, is_url, base_url));
                }
                let prev_nodes = if is_last && valid_attr_ident && seg_count >= 2 {
                    Some(nodes.clone())
                } else {
                    None
                };
                nodes = select_default_segment(&doc_arc, &nodes, seg);
                if nodes.is_empty() {
                    if let Some(prev) = prev_nodes {
                        let attr_val = extract_attr_values(&doc_arc, &prev, seg, is_url, base_url);
                        if !attr_val.trim().is_empty() {
                            return EvalPayload::Text(attr_val);
                        }
                    }
                }
            }
        }
    }

    if prefer_html {
        EvalPayload::Html { doc: doc_arc, nodes }
    } else {
        EvalPayload::Html { doc: doc_arc, nodes }
    }
}

fn is_valid_attr_name(seg: &str) -> bool {
    let mut chars = seg.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphabetic() {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ':' | '-'))
}

fn extract_attr_values(doc: &Document, nodes: &[NodeId], attr_name: &str, is_url: bool, base_url: &str) -> String {
    let mut vals = Vec::new();
    for id in nodes {
        let nr = dom_query::NodeRef::new(*id, &doc.tree);
        if let Some(v) = nr.attr(attr_name) {
            let s = v.to_string();
            if !s.trim().is_empty() {
                vals.push(if is_url || attr_name == "href" || attr_name == "src" {
                    resolve_url(base_url, s.trim())
                } else {
                    s
                });
            }
        }
    }
    vals.join("\n")
}

struct SegmentSlice<'a> {
    core: &'a str,
    excludes: Vec<isize>,
    range: Option<(Option<isize>, Option<isize>)>,
    pick: Option<isize>,
}

fn select_default_segment(doc: &Document, parents: &[NodeId], seg: &str) -> Vec<NodeId> {
    // Handle trailing index, range, or exclusion: e.g. `a.0`, `class.item.0`, `tag.span[0:1]`, `tr!0`
    let slice = parse_segment_slice(seg);
    let core = slice.core;

    let mut matched = Vec::new();
    let css_sel = if let Some(rest) = core.strip_prefix("class.") {
        format!(".{}", rest.trim().replace(' ', "."))
    } else if let Some(rest) = core.strip_prefix("id.") {
        format!("#{}", rest.trim())
    } else if let Some(rest) = core.strip_prefix("tag.") {
        rest.trim().to_string()
    } else if let Some(needle) = core.strip_prefix("text.") {
        // Text substring filter across descendants
        let nd = needle.trim();
        for pid in parents {
            let nr = dom_query::NodeRef::new(*pid, &doc.tree);
            for el in dom_query::Selection::from(nr)
                .select("a,span,p,div,li,h1,h2,h3,h4")
                .nodes()
            {
                if el.text().contains(nd) {
                    matched.push(el.id);
                }
            }
        }
        return apply_slice_spec(matched, &slice);
    } else {
        core.to_string()
    };

    for pid in parents {
        let nr = dom_query::NodeRef::new(*pid, &doc.tree);
        if let Ok(sel) = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            dom_query::Selection::from(nr)
                .select(css_sel.as_str())
                .nodes()
                .iter()
                .map(|n| n.id)
                .collect::<Vec<_>>()
        })) {
            matched.extend(sel);
        }
    }
    apply_slice_spec(matched, &slice)
}

fn parse_exclude_tokens(inner: &str) -> Vec<isize> {
    let mut out = Vec::new();
    for tok in inner.split(',') {
        let t = tok.trim();
        if t.is_empty() {
            continue;
        }
        if let Some((a_s, b_s)) = t.split_once(':') {
            if let (Ok(a), Ok(b)) = (a_s.trim().parse::<isize>(), b_s.trim().parse::<isize>()) {
                if a <= b && (b - a) <= 500 {
                    for i in a..=b {
                        out.push(i);
                    }
                } else if a > b && (a - b) <= 500 {
                    for i in b..=a {
                        out.push(i);
                    }
                }
            }
        } else if let Ok(i) = t.parse::<isize>() {
            out.push(i);
        }
    }
    out
}

fn parse_segment_slice(seg: &str) -> SegmentSlice<'_> {
    // Trailing bracket forms: `[!0,-1]`, `[!0:2]`, `[0:1]`, `[1:]`, `[:-1]`, `[0]`
    if let Some(trimmed) = seg.strip_suffix(']') {
        if let Some(b_start) = trimmed.rfind('[') {
            let core = trimmed[..b_start].trim();
            let inner = trimmed[b_start + 1..].trim();
            if !core.is_empty() {
                if let Some(ex) = inner.strip_prefix('!') {
                    return SegmentSlice {
                        core,
                        excludes: parse_exclude_tokens(ex),
                        range: None,
                        pick: None,
                    };
                }
                if let Some((start_s, end_s)) = inner.split_once(':') {
                    let s_opt = if start_s.trim().is_empty() {
                        None
                    } else {
                        start_s.trim().parse::<isize>().ok()
                    };
                    let e_opt = if end_s.trim().is_empty() {
                        None
                    } else {
                        end_s.trim().parse::<isize>().ok()
                    };
                    if s_opt.is_some() || e_opt.is_some() {
                        return SegmentSlice {
                            core,
                            excludes: Vec::new(),
                            range: Some((s_opt, e_opt)),
                            pick: None,
                        };
                    }
                }
                if let Ok(idx) = inner.parse::<isize>() {
                    return SegmentSlice {
                        core,
                        excludes: Vec::new(),
                        range: None,
                        pick: Some(idx),
                    };
                }
            }
        }
    }
    // Shorthand exclusion without brackets: e.g. `tr!0`, `tr!0,1`, `li!0:2`
    if let Some(bang) = seg.find('!') {
        let before = seg[..bang].trim();
        let after = seg[bang + 1..].trim();
        if !before.is_empty() && !before.contains('[') && !after.is_empty() {
            let excludes = parse_exclude_tokens(after);
            if !excludes.is_empty() {
                return SegmentSlice {
                    core: before,
                    excludes,
                    range: None,
                    pick: None,
                };
            }
        }
    }
    // Dot numeric suffix e.g. `a.0`, `p.1`, `class.item.0`, `tag.span.-1`
    if let Some(dot) = seg.rfind('.') {
        let suffix = &seg[dot + 1..];
        let prefix = &seg[..dot];
        if !prefix.is_empty() {
            if let Ok(idx) = suffix.parse::<isize>() {
                return SegmentSlice {
                    core: prefix,
                    excludes: Vec::new(),
                    range: None,
                    pick: Some(idx),
                };
            }
        }
    }
    SegmentSlice {
        core: seg,
        excludes: Vec::new(),
        range: None,
        pick: None,
    }
}

fn apply_slice_spec(mut nodes: Vec<NodeId>, slice: &SegmentSlice<'_>) -> Vec<NodeId> {
    let len = nodes.len() as isize;
    if len == 0 {
        return nodes;
    }
    if !slice.excludes.is_empty() {
        let drop_pos: Vec<usize> = slice
            .excludes
            .iter()
            .filter_map(|&i| {
                let p = if i < 0 { len + i } else { i };
                if p >= 0 && p < len { Some(p as usize) } else { None }
            })
            .collect();
        nodes = nodes
            .into_iter()
            .enumerate()
            .filter(|(i, _)| !drop_pos.contains(i))
            .map(|(_, id)| id)
            .collect();
    }
    if let Some((start_opt, end_opt)) = slice.range {
        let l2 = nodes.len() as isize;
        if l2 == 0 {
            return nodes;
        }
        let norm_bound = |v: isize| -> isize {
            let p = if v < 0 { l2 + v } else { v };
            p.clamp(0, l2 - 1)
        };
        let start = start_opt.map(norm_bound).unwrap_or(0) as usize;
        let end = end_opt.map(norm_bound).unwrap_or(l2 - 1) as usize;
        if start <= end {
            return nodes.into_iter().skip(start).take(end - start + 1).collect();
        }
        return Vec::new();
    }
    if let Some(i) = slice.pick {
        let l2 = nodes.len() as isize;
        let pos = if i < 0 { l2 + i } else { i };
        if pos >= 0 && pos < l2 {
            return vec![nodes[pos as usize]];
        }
        return Vec::new();
    }
    nodes
}

fn apply_slice(nodes: Vec<NodeId>, excludes: Vec<isize>, pick: Option<isize>) -> Vec<NodeId> {
    let spec = SegmentSlice {
        core: "",
        excludes,
        range: None,
        pick,
    };
    apply_slice_spec(nodes, &spec)
}

pub(super) fn eval_css_with_attr(
    payload: &EvalPayload,
    raw: &str,
    prefer_html: bool,
    is_url: bool,
    base_url: &str,
) -> EvalPayload {
    if let Some((sel, attr)) = raw.rsplit_once('@') {
        let matched = eval_default_chain(payload, sel.trim(), true, is_url, base_url);
        return eval_default_chain(&matched, attr.trim(), prefer_html, is_url, base_url);
    }
    eval_default_chain(payload, raw, prefer_html, is_url, base_url)
}

// ── HTML5ever-backed XPath Evaluator (zero libxml2 C dependency) ────────────

pub(super) fn eval_xpath(payload: &EvalPayload, expr: &str, is_url: bool, base_url: &str) -> EvalPayload {
    let (doc_arc, parents): (Arc<Document>, Vec<NodeId>) = match payload {
        EvalPayload::Html { doc, nodes } => (Arc::clone(doc), nodes.clone()),
        EvalPayload::Text(s) => {
            let d = Arc::new(Document::from(s.as_str()));
            let n = d.select("html").nodes().iter().map(|x| x.id).collect();
            (d, n)
        }
        _ => return EvalPayload::Text(String::new()),
    };

    let xp = expr.trim();
    // Handle trailing /@attr or /text()
    let (path_part, terminal) = if let Some(rest) = xp.strip_suffix("/text()") {
        (rest, Some("@text"))
    } else if let Some(pos) = xp.rfind("/@") {
        (&xp[..pos], Some(&xp[pos + 1..]))
    } else {
        (xp, None)
    };

    let mut css = String::new();
    let mut text_contains: Option<String> = None;
    let mut index_pick: Option<isize> = None;
    let raw_steps: Vec<&str> = path_part.split('/').filter(|s| !s.is_empty() && *s != ".").collect();
    let last_step_idx = raw_steps.len().saturating_sub(1);

    for (step_idx, raw_step) in raw_steps.iter().enumerate() {
        let (raw_tag, pred) = match raw_step.split_once('[') {
            Some((t, p)) => (t.trim(), Some(p.trim_end_matches(']').trim())),
            None => (raw_step.trim(), None),
        };
        let (sep, tag) = if let Some(sib) = raw_tag.strip_prefix("following-sibling::") {
            (" ~ ", sib.trim())
        } else {
            (" ", raw_tag)
        };
        if !css.is_empty() {
            css.push_str(sep);
        }
        css.push_str(if tag == "*" || tag.is_empty() { "*" } else { tag });
        if let Some(p) = pred {
            if let Ok(idx) = p.parse::<isize>() {
                if step_idx == last_step_idx {
                    index_pick = Some(idx - 1);
                }
            } else if p == "last()" {
                if step_idx == last_step_idx {
                    index_pick = Some(-1);
                }
            } else if let Some(cap) = Regex::new(r#"^@([a-zA-Z0-9_:\-]+)\s*=\s*['"]([^'"]*)['"]$"#)
                .ok()
                .and_then(|re| re.captures(p))
            {
                css.push_str(&format!("[{}=\"{}\"]", &cap[1], &cap[2]));
            } else if let Some(cap) =
                Regex::new(r#"^contains\(\s*@([a-zA-Z0-9_:\-]+)\s*,\s*['"]([^'"]*)['"]\s*\)$"#)
                    .ok()
                    .and_then(|re| re.captures(p))
            {
                css.push_str(&format!("[{}*=\"{}\"]", &cap[1], &cap[2]));
            } else if let Some(cap) = Regex::new(r#"^text\(\)\s*=\s*['"]([^'"]*)['"]$"#)
                .ok()
                .and_then(|re| re.captures(p))
            {
                text_contains = Some(cap[1].to_string());
            }
        }
    }

    if css.is_empty() {
        css = "*".to_string();
    }
    let mut nodes = Vec::new();
    for pid in &parents {
        let nr = dom_query::NodeRef::new(*pid, &doc_arc.tree);
        for el in dom_query::Selection::from(nr).select(css.as_str()).nodes() {
            if let Some(ref tc) = text_contains {
                if el.text().trim() != tc.as_str() {
                    continue;
                }
            }
            nodes.push(el.id);
        }
    }
    if let Some(i) = index_pick {
        nodes = apply_slice(nodes, Vec::new(), Some(i));
    }

    match terminal {
        Some("@text") => {
            let txt = nodes
                .iter()
                .map(|id| dom_query::NodeRef::new(*id, &doc_arc.tree).text().to_string())
                .filter(|s| !s.trim().is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            EvalPayload::Text(txt)
        }
        Some(attr) if attr.starts_with('@') => {
            let key = &attr[1..];
            let vals: Vec<String> = nodes
                .iter()
                .filter_map(|id| {
                    dom_query::NodeRef::new(*id, &doc_arc.tree).attr(key).map(|v| {
                        let s = v.to_string();
                        if is_url || key == "href" || key == "src" {
                            resolve_url(base_url, s.trim())
                        } else {
                            s
                        }
                    })
                })
                .filter(|s| !s.trim().is_empty())
                .collect();
            EvalPayload::Text(vals.join("\n"))
        }
        _ => EvalPayload::Html { doc: doc_arc, nodes },
    }
}
