/**
 * [INPUT]: depends on serde, serde_json, regex, url
 * [OUTPUT]: exports LegadoBookSource, RuleSearch, RuleExplore, RuleBookInfo, RuleToc, RuleContent, UrlOption, ExploreCategory, parse_sources_json, parse_url_option, parse_explore_url, parse_headers_json
 * [POS]: Legado 3.0 (XIU2/Yuedu) JSON schema and URL/explore descriptor parsers
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Result, anyhow};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LegadoBookSource {
    pub book_source_url: String,
    pub book_source_name: String,
    pub book_source_group: Option<String>,
    pub book_source_type: i32,
    pub book_source_comment: Option<String>,
    pub book_url_pattern: Option<String>,
    pub enabled: bool,
    pub enabled_explore: bool,
    pub enabled_cookie_jar: bool,
    pub custom_order: i64,
    pub weight: i64,
    pub respond_time: i64,
    pub last_update_time: i64,
    pub concurrent_rate: Option<String>,
    pub header: Option<String>,
    pub login_url: Option<String>,
    pub login_ui: Option<String>,
    pub search_url: Option<String>,
    pub explore_url: Option<String>,
    pub variable_comment: Option<String>,
    pub rule_search: Option<RuleBookList>,
    pub rule_explore: Option<RuleBookList>,
    pub rule_book_info: Option<RuleBookInfo>,
    pub rule_toc: Option<RuleToc>,
    pub rule_content: Option<RuleContent>,
}

impl LegadoBookSource {
    pub fn has_js(&self) -> bool {
        let raw = serde_json::to_string(self).unwrap_or_default();
        raw.contains("@js:") || raw.contains("<js>")
    }

    pub fn has_explore(&self) -> bool {
        self.explore_url
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
            && self.rule_explore.is_some()
    }

    pub fn needs_verify_hint(&self) -> bool {
        let grp = self.book_source_group.as_deref().unwrap_or("");
        let cmt = self.book_source_comment.as_deref().unwrap_or("");
        grp.contains("人机验证")
            || grp.contains("验证")
            || cmt.contains("Cookie 验证")
            || cmt.contains("startBrowserAwait")
            || cmt.contains("人机验证")
    }

    pub fn is_likely_broken_hint(&self) -> bool {
        let grp = self.book_source_group.as_deref().unwrap_or("");
        grp.contains("暂不可用")
    }

    pub fn origin(&self) -> String {
        if let Ok(u) = reqwest::Url::parse(self.book_source_url.trim()) {
            let host = u.host_str().unwrap_or("");
            if !host.is_empty() {
                return match u.port() {
                    Some(p) => format!("{}://{host}:{p}", u.scheme()),
                    None => format!("{}://{host}", u.scheme()),
                };
            }
        }
        self.book_source_url.trim().trim_end_matches('/').to_string()
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RuleBookList {
    pub book_list: Option<String>,
    pub name: Option<String>,
    pub author: Option<String>,
    pub intro: Option<String>,
    pub kind: Option<String>,
    pub last_chapter: Option<String>,
    pub word_count: Option<String>,
    pub cover_url: Option<String>,
    pub book_url: Option<String>,
    pub check_key_word: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RuleBookInfo {
    pub init: Option<String>,
    pub name: Option<String>,
    pub author: Option<String>,
    pub intro: Option<String>,
    pub kind: Option<String>,
    pub last_chapter: Option<String>,
    pub word_count: Option<String>,
    pub cover_url: Option<String>,
    pub toc_url: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RuleToc {
    pub pre_update_js: Option<String>,
    pub chapter_list: Option<String>,
    pub chapter_name: Option<String>,
    pub chapter_url: Option<String>,
    pub next_toc_url: Option<String>,
    pub is_volume: Option<String>,
    pub update_time: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RuleContent {
    pub content: Option<String>,
    pub next_content_url: Option<String>,
    pub replace_regex: Option<String>,
    pub web_js: Option<String>,
    pub source_regex: Option<String>,
    pub image_style: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct UrlOption {
    pub method: String,
    pub charset: Option<String>,
    pub body: Option<String>,
    pub headers: HashMap<String, String>,
    #[serde(rename = "webView")]
    pub web_view: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExploreCategory {
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub is_section: bool,
}

fn add_suffix_if_no_at(raw: Option<&str>, suffix: &str) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    if s.contains('@') || s.starts_with("//") || s.starts_with("$.") || s.starts_with("{{") {
        Some(s.to_string())
    } else {
        Some(format!("{s}{suffix}"))
    }
}

fn combine_or_fallback(primary: Option<String>, fallback: &str) -> Option<String> {
    match primary {
        Some(p) if !p.trim().is_empty() => Some(format!("{p}||{fallback}")),
        _ => Some(fallback.to_string()),
    }
}

fn parse_sonovel_kv_body(data: &str) -> String {
    let inner = data
        .trim()
        .strip_prefix('{')
        .and_then(|s| s.strip_suffix('}'))
        .unwrap_or(data.trim());
    let mut pairs = Vec::new();
    for raw_pair in inner.split(',') {
        let p = raw_pair.trim();
        if p.is_empty() {
            continue;
        }
        if let Some((k, v)) = p.split_once(':') {
            let key = k.trim().trim_matches(['\'', '"']);
            let val = v.trim().trim_matches(['\'', '"']).replace("%s", "{{key}}");
            if !key.is_empty() {
                pairs.push(format!("{key}={val}"));
            }
        }
    }
    pairs.join("&")
}

fn parse_sonovel_cookies(raw: &str) -> String {
    let inner = raw
        .trim()
        .strip_prefix('{')
        .and_then(|s| s.strip_suffix('}'))
        .unwrap_or(raw.trim());
    let mut pairs = Vec::new();
    for part in inner.split(';') {
        let p = part.trim();
        if !p.is_empty() && p.contains('=') {
            pairs.push(p.to_string());
        }
    }
    pairs.join("; ")
}

/// Converts a `freeok/so-novel` JSON rule object into a `LegadoBookSource`.
pub fn convert_sonovel_to_legado(v: &Value) -> Option<LegadoBookSource> {
    let obj = v.as_object()?;
    if obj.contains_key("bookSourceUrl") {
        return None;
    }
    let url = obj
        .get("url")
        .and_then(Value::as_str)?
        .trim()
        .trim_end_matches('/')
        .to_string();
    let name = obj.get("name").and_then(Value::as_str)?.trim().to_string();
    if url.is_empty() || name.is_empty() {
        return None;
    }
    if !(obj.get("search").is_some_and(Value::is_object)
        || obj.get("toc").is_some_and(Value::is_object)
        || obj.get("chapter").is_some_and(Value::is_object))
    {
        return None;
    }
    if obj.get("disabled").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }

    let search_obj = obj.get("search").and_then(Value::as_object);
    let book_obj = obj.get("book").and_then(Value::as_object);
    let toc_obj = obj.get("toc").and_then(Value::as_object);
    let chap_obj = obj.get("chapter").and_then(Value::as_object);

    let search_url = search_obj.and_then(|s| {
        if s.get("disabled").and_then(Value::as_bool).unwrap_or(false) {
            return None;
        }
        let u = s.get("url").and_then(Value::as_str)?.trim().replace("%s", "{{key}}");
        if u.is_empty() {
            return None;
        }
        let method = s
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or("GET")
            .trim()
            .to_ascii_uppercase();
        let body = s
            .get("data")
            .and_then(Value::as_str)
            .map(parse_sonovel_kv_body)
            .filter(|b| !b.is_empty());
        let cookie = s
            .get("cookies")
            .and_then(Value::as_str)
            .map(parse_sonovel_cookies)
            .filter(|c| !c.is_empty());
        if method == "POST" || cookie.is_some() {
            let mut opt = serde_json::Map::new();
            opt.insert("method".to_string(), Value::String(method));
            if let Some(b) = body {
                opt.insert("body".to_string(), Value::String(b));
            }
            if let Some(c) = cookie {
                let mut headers = serde_json::Map::new();
                headers.insert("Cookie".to_string(), Value::String(c));
                opt.insert("headers".to_string(), Value::Object(headers));
            }
            Some(format!("{u},{}", Value::Object(opt)))
        } else {
            Some(u)
        }
    });

    let rule_search = search_obj.and_then(|s| {
        let book_list = s
            .get("result")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|x| !x.is_empty())?
            .to_string();
        let book_name_sel = s.get("bookName").and_then(Value::as_str);
        Some(RuleBookList {
            book_list: Some(book_list),
            name: add_suffix_if_no_at(book_name_sel, "@text"),
            book_url: add_suffix_if_no_at(book_name_sel, "@href"),
            author: add_suffix_if_no_at(s.get("author").and_then(Value::as_str), "@text"),
            kind: add_suffix_if_no_at(s.get("category").and_then(Value::as_str), "@text"),
            last_chapter: add_suffix_if_no_at(s.get("latestChapter").and_then(Value::as_str), "@text"),
            word_count: add_suffix_if_no_at(s.get("wordCount").and_then(Value::as_str), "@text"),
            ..Default::default()
        })
    });

    let rule_book_info = Some(RuleBookInfo {
        name: combine_or_fallback(
            add_suffix_if_no_at(
                book_obj.and_then(|b| b.get("bookName").and_then(Value::as_str)),
                "@text",
            ),
            "//meta[@property='og:novel:book_name']/@content",
        ),
        author: combine_or_fallback(
            add_suffix_if_no_at(book_obj.and_then(|b| b.get("author").and_then(Value::as_str)), "@text"),
            "//meta[@property='og:novel:author']/@content",
        ),
        intro: combine_or_fallback(
            add_suffix_if_no_at(book_obj.and_then(|b| b.get("intro").and_then(Value::as_str)), "@text"),
            "//meta[@property='og:description']/@content",
        ),
        cover_url: combine_or_fallback(
            add_suffix_if_no_at(book_obj.and_then(|b| b.get("coverUrl").and_then(Value::as_str)), "@src"),
            "//meta[@property='og:image']/@content",
        ),
        last_chapter: combine_or_fallback(
            add_suffix_if_no_at(
                book_obj.and_then(|b| b.get("latestChapter").and_then(Value::as_str)),
                "@text",
            ),
            "//meta[@property='og:novel:latest_chapter_name']/@content",
        ),
        toc_url: add_suffix_if_no_at(
            book_obj
                .and_then(|b| b.get("url").and_then(Value::as_str))
                .or_else(|| toc_obj.and_then(|t| t.get("url").and_then(Value::as_str))),
            "@href",
        ),
        ..Default::default()
    });

    let rule_toc = toc_obj.and_then(|t| {
        let item = t
            .get("item")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|x| !x.is_empty())?;
        let is_desc = t.get("isDesc").and_then(Value::as_bool).unwrap_or(false);
        Some(RuleToc {
            chapter_list: Some(if is_desc { format!("-{item}") } else { item.to_string() }),
            chapter_name: Some("text".to_string()),
            chapter_url: Some("href".to_string()),
            next_toc_url: add_suffix_if_no_at(t.get("nextPage").and_then(Value::as_str), "@href"),
            ..Default::default()
        })
    });

    let rule_content = chap_obj.and_then(|c| {
        let content = add_suffix_if_no_at(c.get("content").and_then(Value::as_str), "@html")?;
        let filter_txt = c
            .get("filterTxt")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|x| !x.is_empty());
        Some(RuleContent {
            content: Some(content),
            next_content_url: add_suffix_if_no_at(c.get("nextPage").and_then(Value::as_str), "@href"),
            replace_regex: filter_txt.map(|ft| format!("##{ft}")),
            ..Default::default()
        })
    });

    let comment = obj.get("comment").and_then(Value::as_str).map(String::from);
    Some(LegadoBookSource {
        book_source_url: url,
        book_source_name: name,
        book_source_group: Some("So-Novel".to_string()),
        book_source_comment: comment,
        enabled: true,
        search_url,
        rule_search,
        rule_book_info,
        rule_toc,
        rule_content,
        ..Default::default()
    })
}

/// Parses a single source JSON object (Legado 3.0 or So-Novel), an array of sources, or `{ bookSources: [...] }`.
pub fn parse_sources_json(raw: &str) -> Result<(Vec<LegadoBookSource>, usize)> {
    let trimmed = raw.trim().trim_start_matches('\u{feff}');
    if trimmed.is_empty() {
        return Err(anyhow!("书源 JSON 内容为空"));
    }
    let val: Value = serde_json::from_str(trimmed).map_err(|e| anyhow!("书源 JSON 解析失败：{e}"))?;
    let items: Vec<Value> = match val {
        Value::Array(arr) => arr,
        Value::Object(ref map) => {
            if let Some(Value::Array(arr)) = map.get("bookSources") {
                arr.clone()
            } else if map.contains_key("bookSourceUrl") || (map.contains_key("url") && map.contains_key("name")) {
                vec![val]
            } else {
                return Err(anyhow!("未识别到 Legado 3.0 或 So-Novel 书源字段"));
            }
        }
        _ => return Err(anyhow!("书源 JSON 必须是对象或数组")),
    };

    let mut out = Vec::new();
    let mut skipped = 0usize;
    for v in items {
        if let Some(url) = v
            .get("bookSourceUrl")
            .and_then(Value::as_str)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            let Ok(mut src) = serde_json::from_value::<LegadoBookSource>(v) else {
                skipped += 1;
                continue;
            };
            src.book_source_url = url.trim_end_matches('/').to_string();
            if src.book_source_name.trim().is_empty() {
                src.book_source_name = src.book_source_url.clone();
            }
            if src.book_source_type > 2 {
                skipped += 1;
                continue;
            }
            out.push(src);
        } else if let Some(src) = convert_sonovel_to_legado(&v) {
            out.push(src);
        } else {
            skipped += 1;
        }
    }
    if out.is_empty() {
        return Err(anyhow!("未解析出任何有效的 Legado 或 So-Novel 书源"));
    }
    Ok((out, skipped))
}

/// Returns true if raw JSON text looks like Legado 3.0 or So-Novel book source data.
pub fn sniff_is_legado_source_json(raw: &str) -> bool {
    let trimmed = raw.trim().trim_start_matches('\u{feff}');
    if !(trimmed.starts_with('[') || trimmed.starts_with('{')) {
        return false;
    }
    let sample = if trimmed.len() > 24_000 {
        &trimmed[..trimmed
            .char_indices()
            .take_while(|(i, _)| *i < 24_000)
            .last()
            .map(|(i, c)| i + c.len_utf8())
            .unwrap_or(0)]
    } else {
        trimmed
    };
    let is_legado = sample.contains("\"bookSourceUrl\"")
        && (sample.contains("\"ruleSearch\"")
            || sample.contains("\"ruleToc\"")
            || sample.contains("\"ruleContent\"")
            || sample.contains("\"bookSourceName\""));
    let is_sonovel = sample.contains("\"url\"")
        && sample.contains("\"name\"")
        && (sample.contains("\"search\"") || sample.contains("\"toc\"") || sample.contains("\"chapter\""));
    is_legado || is_sonovel
}

/// Splits Legado `url,{"method":"POST","body":"...","charset":"gbk"}` safely.
pub fn parse_url_option(raw: &str) -> (String, UrlOption) {
    let trimmed = raw.trim();
    if let Some(idx) = find_trailing_json_option(trimmed) {
        let url_part = trimmed[..idx].trim().to_string();
        let opt_str = trimmed[idx + 1..].trim();
        if let Ok(v) = serde_json::from_str::<Value>(opt_str) {
            if let Some(obj) = v.as_object() {
                let mut opt = UrlOption::default();
                opt.method = obj
                    .get("method")
                    .and_then(Value::as_str)
                    .unwrap_or("GET")
                    .to_ascii_uppercase();
                opt.charset = obj
                    .get("charset")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                if let Some(b) = obj.get("body") {
                    opt.body = match b {
                        Value::String(s) => Some(s.clone()),
                        Value::Object(_) | Value::Array(_) => Some(b.to_string()),
                        _ => None,
                    };
                }
                if let Some(hdrs) = obj.get("headers") {
                    match hdrs {
                        Value::Object(hmap) => {
                            for (k, hv) in hmap {
                                if let Some(sv) = hv.as_str() {
                                    opt.headers.insert(k.clone(), sv.to_string());
                                }
                            }
                        }
                        Value::String(hs) => {
                            opt.headers = parse_headers_json(hs);
                        }
                        _ => {}
                    }
                }
                opt.web_view = obj.get("webView").and_then(Value::as_bool);
                return (url_part, opt);
            }
        }
    }
    let mut opt = UrlOption::default();
    opt.method = "GET".to_string();
    (trimmed.to_string(), opt)
}

fn find_trailing_json_option(s: &str) -> Option<usize> {
    if !s.ends_with('}') {
        return None;
    }
    let mut depth = 0i32;
    let mut in_str = false;
    let mut escape = false;
    let bytes = s.as_bytes();
    let mut start_brace = None;
    for i in (0..bytes.len()).rev() {
        let b = bytes[i];
        if in_str {
            if escape {
                escape = false;
            } else if b == b'\\' {
                escape = true;
            } else if b == b'"' {
                in_str = false;
            }
            continue;
        }
        match b {
            b'"' => in_str = true,
            b'}' => depth += 1,
            b'{' => {
                depth -= 1;
                if depth == 0 {
                    start_brace = Some(i);
                    break;
                }
            }
            _ => {}
        }
    }
    let brace_pos = start_brace?;
    let before = s[..brace_pos].trim_end();
    if before.ends_with(',') {
        Some(before.len() - 1)
    } else {
        None
    }
}

pub fn parse_headers_json(raw: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return out;
    }
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed) {
        for (k, v) in map {
            if let Some(s) = v.as_str() {
                out.insert(k, s.to_string());
            } else if !v.is_null() {
                out.insert(k, v.to_string());
            }
        }
    }
    out
}

/// Parses Legado `exploreUrl` supporting both JSON flex arrays and `分类::URL` lines.
pub fn parse_explore_url(raw: &str) -> Vec<ExploreCategory> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with("@js:") || trimmed.starts_with("<js>") {
        return Vec::new();
    }
    if trimmed.starts_with('[') {
        if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(trimmed) {
            let mut cats = Vec::new();
            for item in arr {
                let title = item
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let url = item.get("url").and_then(Value::as_str).unwrap_or("").trim().to_string();
                if title.is_empty() {
                    continue;
                }
                cats.push(ExploreCategory {
                    title,
                    is_section: url.is_empty(),
                    url,
                });
            }
            return cats;
        }
    }
    // Line-delimited `title::url` or `&&`-delimited
    let normalized = if trimmed.contains('\n') {
        trimmed.lines().collect::<Vec<_>>()
    } else {
        trimmed.split("&&").collect::<Vec<_>>()
    };
    let mut cats = Vec::new();
    for line in normalized {
        let l = line.trim();
        if l.is_empty() {
            continue;
        }
        if let Some((title, url)) = l.split_once("::") {
            let t = title.trim().to_string();
            let u = url.trim().to_string();
            if !t.is_empty() && !u.is_empty() {
                cats.push(ExploreCategory {
                    title: t,
                    url: u,
                    is_section: false,
                });
            }
        }
    }
    cats
}
