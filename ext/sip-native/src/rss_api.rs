/**
 * [INPUT]: html_escape 解码去标签后的文本。article_media 解析附件、视频与响应式图片。wechat_mp 统一公众号链接。rss_xml 仅在标准解析失败时修复常见排版实体与未转义的 &。预览、订阅、刷新和简报共用 FeedBuffer，上限与入库一致。depends on reqwest::Client, roxmltree, sha2, regex, rss_db::{PersonalFeed, QiaomuSource, RssArticle}
 * [OUTPUT]: RSS、Atom 和 JSON Feed 1.0/1.1 保留独立条目编号、音频和首个可用视频。精选目录同步仅写源信息，未读数由路由在文章入库后查询。全文提取保留视频和封面。已读写入由 router 决定。exports Qiaomu RSS public API fetchers, RSS/Atom/JSON Feed parser, OpmlImportReport, bounded batch refresh, and OPML 2.0/URL-list importer/exporter
 * [POS]: 订阅和预览共用解析边界。仅对已知 XML 杂质做一次容错。RSS 预览只回填本机有效收藏，写入交给 rss_bookmarks。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::{default_qiaomu_subscribed, PersonalFeed, QiaomuSource, RssArticle, FEATURED_WECHAT_IDS};
use crate::state::SipState;
use crate::rss_xml::{FeedBuffer, ITEM_LIMIT};
use anyhow::{anyhow, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

const NEWSLETTER_IDS: &[&str] = &[
    "james-clear",
    "bensbites",
    "levelingup",
    "tldrai",
    "importai",
    "nlp-elvis",
    "interconnects",
    "brainfood",
    "oneusefulthing",
    "whytryai",
    "chinai",
    "dankoe",
    "tylerfolkman",
    "superhuman_ai",
    "aibreakfast",
    "garymarcus",
    "dwarkesh",
    "experimental-history",
    "construction-physics",
    "ds-ai-section",
];

fn classify_qiaomu_divider(id: &str, name: &str, category: &str, site_url: Option<&str>) -> String {
    let host = site_url
        .and_then(|u| reqwest::Url::parse(u).ok())
        .and_then(|u| u.host_str().map(|h| h.to_lowercase()))
        .unwrap_or_default();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    if host == "mp.weixin.qq.com" || id.starts_with("wechat-") {
        return "微信公众号".to_string();
    }
    if category == "podcast" || host == "xiaoyuzhoufm.com" {
        return "播客".to_string();
    }
    if NEWSLETTER_IDS.contains(&id)
        || host.ends_with(".substack.com")
        || host.ends_with(".beehiiv.com")
        || host.starts_with("newsletter.")
        || name.to_lowercase().contains("newsletter")
    {
        return "Newsletter".to_string();
    }
    "博客与资讯".to_string()
}

fn clean_origin(origin: &str) -> String {
    let trimmed = origin.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        "https://rss.qiaomu.ai".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn sha256_short(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let out = hex::encode(hasher.finalize());
    out[..16].to_string()
}

fn parse_timestamp_ms(s: Option<&str>) -> i64 {
    let Some(raw) = s.map(str::trim).filter(|v| !v.is_empty()) else {
        return 0;
    };
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(raw) {
        return dt.timestamp_millis();
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc2822(raw) {
        return dt.timestamp_millis();
    }
    // Common YYYY-MM-DD HH:MM:SS or YYYY-MM-DD
    if let Ok(nd) = chrono::NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S") {
        return nd.and_utc().timestamp_millis();
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(raw, "%Y-%m-%d") {
        if let Some(dt) = d.and_hms_opt(0, 0, 0) {
            return dt.and_utc().timestamp_millis();
        }
    }
    0
}

fn strip_html_summary(html: &str, max_chars: usize) -> String {
    use once_cell::sync::Lazy;
    static SCRIPT_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?is)<script[^>]*>.*?</script>").unwrap());
    static STYLE_RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"(?is)<style[^>]*>.*?</style>").unwrap());
    static TAG_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"<[^>]+>").unwrap());

    let no_script = SCRIPT_RE.replace_all(html, " ");
    let no_style = STYLE_RE.replace_all(&no_script, " ");
    let stripped = TAG_RE.replace_all(&no_style, " ");
    let decoded = html_escape::decode_html_entities(&stripped);
    let collapsed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(max_chars).collect()
}

fn extract_first_image(html: &str) -> Option<String> {
    let re = Regex::new(r#"(?i)<img[^>]+src=["'](https?://[^"']+)["']"#).ok()?;
    re.captures(html)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

fn plain_text_to_paragraphs_html(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.contains("<p")
        || trimmed.contains("<div")
        || trimmed.contains("<br")
        || trimmed.contains("<ul")
        || trimmed.contains("<ol")
        || trimmed.contains("<figure")
    {
        return trimmed.to_string();
    }
    trimmed
        .split('\n')
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| {
            let escaped = html_escape::decode_html_entities(line)
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;");
            format!("<p>{escaped}</p>")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Merges `<content:encoded>` / `<content>` with `<description>` / `<summary>` so media-only
/// feeds (e.g., Abduzeedo's `<p><img .../></p>` in `content:encoded` with prose in `description`)
/// never discard their readable text.
fn merge_feed_content_and_description(
    primary: Option<String>,
    fallback: Option<String>,
) -> Option<String> {
    match (primary, fallback) {
        (None, f) => f,
        (p, None) => p,
        (Some(p), Some(f)) => {
            let p_text_len = strip_html_summary(&p, 200).chars().count();
            let f_text_len = strip_html_summary(&f, 200).chars().count();
            if p_text_len < 24 && f_text_len >= 24 {
                let f_html = plain_text_to_paragraphs_html(&f);
                if crate::article_media::has_video(&p) {
                    return Some(format!("{}\n{}", p.trim(), f_html));
                }
                if let Some(img_url) = extract_first_image(&p) {
                    if !f_html.contains(&img_url) {
                        return Some(format!("{}\n{}", p.trim(), f_html));
                    }
                }
                return Some(f_html);
            }
            Some(p)
        }
    }
}

fn parse_qiaomu_entry(v: &Value, source_names: &std::collections::HashMap<String, String>) -> Option<RssArticle> {
    let id = v.get("id")?.as_str()?.to_string();
    let source_id = v
        .get("sourceId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let source_name = v
        .get("sourceName")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| source_names.get(&source_id).cloned())
        .unwrap_or_else(|| source_id.clone());
    let title = v
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("无标题")
        .to_string();
    let title_zh = v
        .get("titleZh")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let summary_raw = v.get("summary").and_then(Value::as_str).unwrap_or("");
    let mut content_html = v
        .get("content")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let summary = if !summary_raw.is_empty() {
        strip_html_summary(summary_raw, 220)
    } else if let Some(ref c) = content_html {
        strip_html_summary(c, 220)
    } else {
        String::new()
    };
    let link = v
        .get("link")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let image = v
        .get("image")
        .and_then(Value::as_str)
        .filter(|s| s.starts_with("http"))
        .map(String::from);
    let audio_url = v
        .get("audio")
        .and_then(Value::as_str)
        .or_else(|| v.get("audioUrl").and_then(Value::as_str))
        .filter(|s| s.starts_with("http"))
        .map(String::from);
    let video_url = v
        .get("videoUrl")
        .and_then(Value::as_str)
        .filter(|s| s.starts_with("http"))
        .map(String::from)
        .or_else(|| {
            if link.contains("youtube.com/watch") || link.contains("youtu.be/") {
                Some(link.clone())
            } else {
                None
            }
        });
    let mut media = crate::article_media::FeedMedia { image, audio_url, video_url };
    media.include_body(reqwest::Url::parse(&link).ok().as_ref(), &mut content_html, Some(summary_raw));
    let published = v
        .get("published")
        .and_then(Value::as_str)
        .map(String::from);
    let published_ts = v
        .get("publishedTs")
        .and_then(Value::as_i64)
        .filter(|ts| *ts > 0)
        .unwrap_or_else(|| parse_timestamp_ms(published.as_deref()));

    let rewrite_title = v
        .get("rewrite")
        .and_then(|r| r.get("title"))
        .and_then(Value::as_str)
        .map(String::from);
    let rewrite_body = v
        .get("rewrite")
        .and_then(|r| r.get("body"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let has_rewrite = rewrite_body.is_some()
        || v.get("hasRewrite").and_then(Value::as_bool).unwrap_or(false);
    let has_translation = v
        .get("hasTranslation")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    Some(RssArticle {
        id,
        source_id,
        source_name,
        origin: "qiaomu".to_string(),
        title,
        title_zh,
        summary,
        link,
        image: media.image,
        audio_url: media.audio_url,
        video_url: media.video_url,
        published,
        published_ts,
        content_html,
        rewrite_title,
        rewrite_body,
        translation_md: None,
        is_read: false,
        is_bookmarked: false,
        has_rewrite,
        has_translation,
        local_path: None,
        labels: Vec::new(),
        doc_note: None,
        triage_status: String::new(),
        reading_minutes: 0,
        highlight_count: 0,
        social_meta_json: None,
    })
}

pub async fn sync_qiaomu_sources(state: &SipState) -> Result<()> {
    let origin = clean_origin(&state.rss_db.lock().get_sip_settings().rss_origin);
    let url = format!("{origin}/api/sources");
    let resp: Value = state
        .http()
        .get(&url)
        .header("X-Rss-List", "reader-v1")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    let mut sources = Vec::new();
    if let Some(arr) = resp.get("sources").and_then(Value::as_array) {
        for item in arr {
            let Some(id) = item.get("id").and_then(Value::as_str) else {
                continue;
            };
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(id)
                .to_string();
            let enabled = item
                .get("enabled")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let category = item
                .get("category")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if category == "community" || !enabled {
                continue;
            }
            let site_url = item
                .get("siteUrl")
                .and_then(Value::as_str)
                .map(String::from);
            let divider = classify_qiaomu_divider(id, &name, &category, site_url.as_deref());
            let description = crate::discovery::lookup_qiaomu_source_description(id, &name);
            sources.push(QiaomuSource {
                id: id.to_string(),
                original_name: name.clone(),
                name,
                custom_name: String::new(),
                group_name: String::new(),
                category,
                description,
                site_url,
                enabled,
                subscribed: default_qiaomu_subscribed(id, &divider),
                divider,
                unread_count: 0,
                latest_published_ts: 0,
            });
        }
    }
    state.rss_db.lock().upsert_qiaomu_sources(&sources)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QiaomuSyncResult {
    pub count: usize,
    pub added: usize,
    pub has_more: bool,
    pub next_cursor: Option<String>,
}

pub async fn sync_qiaomu_entries(
    state: &SipState,
    source_id: Option<&str>,
    cursor: Option<&str>,
    limit: usize,
) -> Result<QiaomuSyncResult> {
    let origin = clean_origin(&state.rss_db.lock().get_sip_settings().rss_origin);
    let source_names = state.rss_read().qiaomu_source_names()?;

    let base_path = match source_id.filter(|s| !s.is_empty()) {
        Some(sid) => format!("{origin}/api/sources/{}/entries", urlencoding::encode(sid)),
        None => format!("{origin}/api/entries"),
    };
    let mut url = format!("{base_path}?limit={limit}");
    if let Some(c) = cursor.filter(|s| !s.is_empty()) {
        url.push_str(&format!("&cursor={}", urlencoding::encode(c)));
    }

    let resp: Value = state
        .http()
        .get(&url)
        .header("X-Rss-List", "reader-v1")
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;

    let mut parsed = Vec::new();
    if let Some(arr) = resp.get("entries").and_then(Value::as_array) {
        for item in arr {
            if let Some(a) = parse_qiaomu_entry(item, &source_names) {
                parsed.push(a);
            }
        }
    }
    let count = parsed.len();
    let added = state.rss_db.lock().upsert_articles(&parsed)?;
    let has_more = resp.get("hasMore").and_then(Value::as_bool).unwrap_or(false);
    let next_cursor = resp
        .get("nextCursor")
        .and_then(Value::as_str)
        .map(String::from);
    Ok(QiaomuSyncResult {
        count,
        added,
        has_more,
        next_cursor,
    })
}

/// Syncs entries across the top sources in a Qiaomu divider (especially `微信公众号`,
/// whose sources are `optIn: true` and omitted from the global `/api/entries` feed).
pub async fn sync_qiaomu_divider_entries(
    state: &SipState,
    divider: &str,
    per_source_limit: usize,
) -> Result<QiaomuSyncResult> {
    let origin = clean_origin(&state.rss_db.lock().get_sip_settings().rss_origin);
    let all_sources = state.rss_db.lock().list_qiaomu_sources().unwrap_or_default();
    let source_names: std::collections::HashMap<String, String> = all_sources
        .iter()
        .map(|s| (s.id.clone(), s.name.clone()))
        .collect();

    let mut matching: Vec<QiaomuSource> = all_sources
        .into_iter()
        .filter(|s| s.divider == divider && s.subscribed)
        .collect();
    if matching.is_empty() {
        return Ok(QiaomuSyncResult {
            count: 0,
            added: 0,
            has_more: false,
            next_cursor: None,
        });
    }

    // Prioritize curated WeChat accounts first so the feed immediately shows high-signal articles
    matching.sort_by_key(|s| {
        FEATURED_WECHAT_IDS
            .iter()
            .position(|&id| id == s.id)
            .unwrap_or(999)
    });
    let target_ids: Vec<String> = matching.into_iter().take(18).map(|s| s.id).collect();
    let limit = per_source_limit.clamp(5, 20);

    let mut join_set = tokio::task::JoinSet::new();
    for sid in target_ids {
        let http = state.http();
        let url = format!(
            "{origin}/api/sources/{}/entries?limit={limit}",
            urlencoding::encode(&sid)
        );
        let names = source_names.clone();
        join_set.spawn(async move {
            let resp = http
                .get(&url)
                .header("X-Rss-List", "reader-v1")
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let json: Value = resp.json().await.ok()?;
            let mut out = Vec::new();
            if let Some(arr) = json.get("entries").and_then(Value::as_array) {
                for item in arr {
                    if let Some(a) = parse_qiaomu_entry(item, &names) {
                        out.push(a);
                    }
                }
            }
            Some(out)
        });
    }

    let mut all_parsed = Vec::new();
    while let Some(res) = join_set.join_next().await {
        if let Ok(Some(list)) = res {
            all_parsed.extend(list);
        }
    }
    let count = all_parsed.len();
    let added = if count > 0 {
        state.rss_db.lock().upsert_articles(&all_parsed)?
    } else {
        0
    };
    Ok(QiaomuSyncResult {
        count,
        added,
        has_more: false,
        next_cursor: None,
    })
}

pub async fn fetch_qiaomu_article_detail(state: &SipState, article_id: &str) -> Result<RssArticle> {
    let origin = clean_origin(&state.rss_db.lock().get_sip_settings().rss_origin);
    let enc_id = urlencoding::encode(article_id);
    let detail_url = format!("{origin}/api/entry/{enc_id}");
    let rw_url = format!("{origin}/api/entry/{enc_id}/rewrite");
    let tr_url = format!("{origin}/api/entry/{enc_id}/translation");

    let (detail_res, rw_res, tr_res) = tokio::join!(
        state.http().get(&detail_url).send(),
        state.http().get(&rw_url).send(),
        state.http().get(&tr_url).send(),
    );

    let mut content_html: Option<String> = None;
    let mut rewrite_title: Option<String> = None;
    let mut rewrite_body: Option<String> = None;
    let mut translation_md: Option<String> = None;

    if let Ok(r) = detail_res {
        if r.status().is_success() {
            if let Ok(v) = r.json::<Value>().await {
                if let Some(entry) = v.get("entry") {
                    content_html = entry
                        .get("content")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(String::from);
                    if let Some(rw) = entry.get("rewrite") {
                        rewrite_title = rw.get("title").and_then(Value::as_str).map(String::from);
                        rewrite_body = rw
                            .get("body")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(String::from);
                    }
                    // Ensure entry exists in DB if opened directly
                    if state.rss_db.lock().get_article(article_id)?.is_none() {
                        let map = std::collections::HashMap::new();
                        if let Some(parsed) = parse_qiaomu_entry(entry, &map) {
                            state.rss_db.lock().upsert_articles(&[parsed])?;
                        }
                    }
                }
            }
        }
    }

    if let Ok(r) = rw_res {
        if r.status().is_success() {
            if let Ok(v) = r.json::<Value>().await {
                if let Some(rw) = v.get("rewrite") {
                    if let Some(t) = rw.get("title").and_then(Value::as_str) {
                        rewrite_title = Some(t.to_string());
                    }
                    if let Some(b) = rw.get("body").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        rewrite_body = Some(b.to_string());
                    }
                }
            }
        }
    }

    if let Ok(r) = tr_res {
        if r.status().is_success() {
            if let Ok(v) = r.json::<Value>().await {
                if let Some(tr) = v.get("translation") {
                    if let Some(blocks) = tr.get("content").and_then(Value::as_array) {
                        let mut parts = Vec::new();
                        for b in blocks {
                            if let Some(html) = b
                                .get("targetHtml")
                                .and_then(Value::as_str)
                                .filter(|s| !s.trim().is_empty())
                            {
                                parts.push(html.to_string());
                            } else if let Some(txt) = b
                                .get("target")
                                .and_then(Value::as_str)
                                .filter(|s| !s.trim().is_empty())
                            {
                                parts.push(format!("<p>{txt}</p>"));
                            }
                        }
                        if !parts.is_empty() {
                            translation_md = Some(parts.join("\n"));
                        }
                    }
                }
            }
        }
    }

    {
        let db = state.rss_db.lock();
        db.update_article_versions(
            article_id,
            content_html.as_deref(),
            rewrite_title.as_deref(),
            rewrite_body.as_deref(),
            translation_md.as_deref(),
        )?;
        db.get_article(article_id)?
            .ok_or_else(|| anyhow!("文章不存在：{article_id}"))
    }
}

fn plain_text_to_html(text: &str) -> String {
    text.split("\n\n")
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| {
            let escaped = html_escape::encode_text(p).replace('\n', "<br/>");
            format!("<p>{escaped}</p>")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Parses JSON Feed v1.0 / v1.1 into feed metadata and normalized articles.
fn parse_json_feed(
    feed_id: &str,
    feed_url: &str,
    fallback_title: &str,
    json_text: &str,
) -> Result<(String, Option<String>, Vec<RssArticle>)> {
    let val: Value =
        serde_json::from_str(json_text).map_err(|e| anyhow!("JSON Feed 解析失败：{e}"))?;
    let obj = val
        .as_object()
        .ok_or_else(|| anyhow!("不是有效的 JSON Feed"))?;
    let version = obj
        .get("version")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !version.starts_with("https://jsonfeed.org/version/")
        && !version.starts_with("http://jsonfeed.org/version/")
    {
        return Err(anyhow!("不是有效的 JSON Feed"));
    }

    let str_non_empty = |v: &Value, key: &str| -> Option<String> {
        v.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
    };
    let http_url = |v: &Value, key: &str| -> Option<String> {
        str_non_empty(v, key)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
    };

    let feed_title = str_non_empty(&val, "title").unwrap_or_else(|| fallback_title.to_string());
    let site_url = str_non_empty(&val, "home_page_url");
    let mut articles = Vec::new();

    if let Some(items) = obj.get("items").and_then(Value::as_array) {
        for item in items.iter().take(ITEM_LIMIT) {
            let link_raw = str_non_empty(item, "url")
                .or_else(|| str_non_empty(item, "external_url"))
                .unwrap_or_default();
            let link = crate::wechat_mp::canonicalize_wechat_article_url(&link_raw);

            let content_raw = str_non_empty(item, "content_html");
            let content_text = str_non_empty(item, "content_text");
            let summary_raw = str_non_empty(item, "summary");

            let title = str_non_empty(item, "title")
                .or_else(|| {
                    summary_raw
                        .as_deref()
                        .or(content_text.as_deref())
                        .and_then(|s| s.lines().map(str::trim).find(|l| !l.is_empty()))
                        .map(|l| l.chars().take(80).collect::<String>())
                })
                .unwrap_or_else(|| "无标题".to_string());

            let raw_guid = match item.get("id") {
                Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
                Some(Value::Number(n)) => n.to_string(),
                _ => {
                    if !link.is_empty() {
                        link.clone()
                    } else {
                        title.clone()
                    }
                }
            };
            let guid = crate::wechat_mp::canonicalize_wechat_article_url(&raw_guid);

            let published = str_non_empty(item, "date_published")
                .or_else(|| str_non_empty(item, "date_modified"));
            let published_ts = parse_timestamp_ms(published.as_deref());

            let content_html = content_raw
                .or_else(|| content_text.as_deref().map(plain_text_to_html))
                .map(|s| s.chars().take(100_000).collect::<String>());
            let summary = summary_raw
                .as_deref()
                .or(content_html.as_deref())
                .map(|s| strip_html_summary(s, 220))
                .unwrap_or_default();

            let mut audio_url: Option<String> = None;
            let mut video_url: Option<String> = None;
            let mut attachment_image: Option<String> = None;
            if let Some(atts) = item.get("attachments").and_then(Value::as_array) {
                for att in atts {
                    let Some(url) = http_url(att, "url") else {
                        continue;
                    };
                    let mime = att
                        .get("mime_type")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_ascii_lowercase();
                    if audio_url.is_none() && mime.starts_with("audio/") {
                        audio_url = Some(url);
                    } else if video_url.is_none() && mime.starts_with("video/") {
                        video_url = Some(url);
                    } else if attachment_image.is_none() && mime.starts_with("image/") {
                        attachment_image = Some(url);
                    }
                }
            }

            let image = http_url(item, "image")
                .or_else(|| http_url(item, "banner_image"))
                .or_else(|| content_html.as_deref().and_then(extract_first_image))
                .or(attachment_image);

            let id = format!("local:{}", sha256_short(&format!("{feed_url}|{guid}")));
            articles.push(RssArticle {
                id,
                source_id: feed_id.to_string(),
                source_name: feed_title.clone(),
                origin: "personal".to_string(),
                title,
                title_zh: None,
                summary,
                link,
                image,
                audio_url,
                video_url,
                published,
                published_ts,
                content_html,
                rewrite_title: None,
                rewrite_body: None,
                translation_md: None,
                is_read: false,
                is_bookmarked: false,
                has_rewrite: false,
                has_translation: false,
                local_path: None,
                labels: Vec::new(),
                doc_note: None,
                triage_status: String::new(),
                reading_minutes: 0,
                highlight_count: 0,
                social_meta_json: None,
            });
        }
    }

    Ok((feed_title, site_url, articles))
}

/// Parses RSS 2.0, Atom 1.0, RSS 1.0/RDF XML, or JSON Feed 1.0/1.1 into feed metadata and normalized articles.
pub fn parse_feed_xml(
    feed_id: &str,
    feed_url: &str,
    fallback_title: &str,
    xml_text: &str,
) -> Result<(String, Option<String>, Vec<RssArticle>)> {
    let trimmed = xml_text.trim_start_matches('\u{feff}').trim_start();
    if trimmed.starts_with('{') {
        return parse_json_feed(feed_id, feed_url, fallback_title, trimmed);
    }
    // 正常订阅直接借用原文。首次失败后，仅对明确的排版与格式问题重试一次。
    let retry;
    let (cleaned, doc) = match roxmltree::Document::parse(trimmed) {
        Ok(doc) => (trimmed, doc),
        Err(e) => {
            let fail = || anyhow!("RSS/Atom XML 解析失败：{e}");
            retry = crate::rss_xml::clean_feed_noise(trimmed).ok_or_else(fail)?;
            let doc = roxmltree::Document::parse(&retry).map_err(|_| fail())?;
            (retry.as_str(), doc)
        }
    };
    let root = doc.root_element();
    let root_name = root.tag_name().name().to_lowercase();

    let child_text = |node: roxmltree::Node, names: &[&str]| -> Option<String> {
        // Respect caller's priority order (e.g. <content> MUST win over <summary> even when <summary> appears first in Atom XML!)
        for &target in names {
            if let Some(el) = node
                .children()
                .find(|c| c.is_element() && c.tag_name().name().eq_ignore_ascii_case(target))
            {
                // Collect ALL direct text/CDATA children so a leading newline before <![CDATA[...]]> never truncates the body!
                let joined: String = el
                    .children()
                    .filter(|n| n.is_text())
                    .filter_map(|n| n.text())
                    .collect();
                let trimmed = joined.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
                // Handle Atom <content type="xhtml"><div>...</div></content> by extracting inner raw XML slice
                let range = el.range();
                if let Some(raw_el) = cleaned.get(range) {
                    if let (Some(open_end), Some(close_start)) = (raw_el.find('>'), raw_el.rfind("</")) {
                        if open_end + 1 < close_start {
                            let inner = raw_el[open_end + 1..close_start].trim();
                            if !inner.is_empty() {
                                return Some(inner.to_string());
                            }
                        }
                    }
                }
            }
        }
        None
    };

    let mut feed_title = fallback_title.to_string();
    let site_url: Option<String>;
    let mut articles = Vec::new();

    if root_name == "feed" {
        // Atom 1.0
        if let Some(t) = child_text(root, &["title"]) {
            feed_title = t;
        }
        site_url = root
            .children()
            .find(|c| {
                c.is_element()
                    && c.tag_name().name().eq_ignore_ascii_case("link")
                    && c.attribute("rel").unwrap_or("alternate") == "alternate"
            })
            .and_then(|c| c.attribute("href"))
            .map(String::from);

        for entry in root
            .children()
            .filter(|c| c.is_element() && c.tag_name().name().eq_ignore_ascii_case("entry"))
            .take(ITEM_LIMIT)
        {
            let title = child_text(entry, &["title"]).unwrap_or_else(|| "无标题".to_string());
            let link = crate::wechat_mp::canonicalize_wechat_article_url(
                entry
                    .children()
                    .find(|c| {
                        c.is_element()
                            && c.tag_name().name().eq_ignore_ascii_case("link")
                            && c.attribute("rel").unwrap_or("alternate") == "alternate"
                    })
                    .or_else(|| {
                        entry
                            .children()
                            .find(|c| c.is_element() && c.tag_name().name().eq_ignore_ascii_case("link"))
                    })
                    .and_then(|c| c.attribute("href"))
                    .unwrap_or(""),
            );
            let raw_guid = child_text(entry, &["id"])
                .unwrap_or_else(|| if !link.is_empty() { link.clone() } else { title.clone() });
            let guid = crate::wechat_mp::canonicalize_wechat_article_url(&raw_guid);
            let published = child_text(entry, &["published", "updated"]);
            let published_ts = parse_timestamp_ms(published.as_deref());
            let content_raw = child_text(entry, &["content"]);
            let summary_raw = child_text(entry, &["summary"]);
            let merged_content = merge_feed_content_and_description(content_raw, summary_raw.clone());
            let mut content_html = merged_content.map(|s| s.chars().take(100_000).collect::<String>());
            let summary = summary_raw
                .as_deref()
                .or(content_html.as_deref())
                .map(|s| strip_html_summary(s, 220))
                .unwrap_or_default();
            let media = crate::article_media::feed_media(entry, feed_url, &link, &mut content_html, summary_raw.as_deref());
            let image = if media.video_url.is_some() {
                media.image
            } else {
                media.image.or_else(|| content_html.as_deref().and_then(extract_first_image))
            };
            let id = format!("local:{}", sha256_short(&format!("{feed_url}|{guid}")));
            articles.push(RssArticle {
                id,
                source_id: feed_id.to_string(),
                source_name: feed_title.clone(),
                origin: "personal".to_string(),
                title,
                title_zh: None,
                summary,
                link,
                image,
                audio_url: media.audio_url,
                video_url: media.video_url,
                published,
                published_ts,
                content_html,
                rewrite_title: None,
                rewrite_body: None,
                translation_md: None,
                is_read: false,
                is_bookmarked: false,
                has_rewrite: false,
                has_translation: false,
                local_path: None,
                labels: Vec::new(),
                doc_note: None,
                triage_status: String::new(),
                reading_minutes: 0,
                highlight_count: 0,
                social_meta_json: None,
            });
        }
    } else {
        // RSS 2.0 or RSS 1.0 / RDF
        let channel = root
            .children()
            .find(|c| c.is_element() && c.tag_name().name().eq_ignore_ascii_case("channel"))
            .unwrap_or(root);
        if let Some(t) = child_text(channel, &["title"]) {
            feed_title = t;
        }
        site_url = child_text(channel, &["link"]);

        let items: Vec<roxmltree::Node> = channel
            .children()
            .filter(|c| c.is_element() && c.tag_name().name().eq_ignore_ascii_case("item"))
            .chain(
                root.children()
                    .filter(|c| c.is_element() && c.tag_name().name().eq_ignore_ascii_case("item")),
            )
            .take(ITEM_LIMIT)
            .collect();

        for item in items {
            let title = child_text(item, &["title"]).unwrap_or_else(|| "无标题".to_string());
            let link = crate::wechat_mp::canonicalize_wechat_article_url(
                &child_text(item, &["link"]).unwrap_or_default(),
            );
            let raw_guid = child_text(item, &["guid"])
                .unwrap_or_else(|| if !link.is_empty() { link.clone() } else { title.clone() });
            let guid = crate::wechat_mp::canonicalize_wechat_article_url(&raw_guid);
            let published = child_text(item, &["pubDate", "date", "published"]);
            let published_ts = parse_timestamp_ms(published.as_deref());
            let content_encoded = child_text(item, &["encoded", "content"]);
            let description = child_text(item, &["description", "summary"]);
            let mut content_html = merge_feed_content_and_description(content_encoded, description.clone())
                .map(|s| s.chars().take(100_000).collect::<String>());
            let summary = description
                .as_deref()
                .or(content_html.as_deref())
                .map(|s| strip_html_summary(s, 220))
                .unwrap_or_default();

            let media = crate::article_media::feed_media(item, feed_url, &link, &mut content_html, description.as_deref());
            let image = if media.video_url.is_some() {
                media.image
            } else {
                media.image.or_else(|| content_html.as_deref().and_then(extract_first_image))
            };

            let id = format!("local:{}", sha256_short(&format!("{feed_url}|{guid}")));
            articles.push(RssArticle {
                id,
                source_id: feed_id.to_string(),
                source_name: feed_title.clone(),
                origin: "personal".to_string(),
                title,
                title_zh: None,
                summary,
                link,
                image,
                audio_url: media.audio_url,
                video_url: media.video_url,
                published,
                published_ts,
                content_html,
                rewrite_title: None,
                rewrite_body: None,
                translation_md: None,
                is_read: false,
                is_bookmarked: false,
                has_rewrite: false,
                has_translation: false,
                local_path: None,
                labels: Vec::new(),
                doc_note: None,
                triage_status: String::new(),
                reading_minutes: 0,
                highlight_count: 0,
                social_meta_json: None,
            });
        }
    }

    Ok((feed_title, site_url, articles))
}

/// Extracts readable article body HTML from a source URL via the unified 3-layer readability engine
/// (site-specific extractors -> pure-Rust HTML5 dom_smoothie -> macOS WKWebView + Defuddle fallback).
pub async fn fetch_readable_article_html(state: &SipState, url: &str) -> Result<String> {
    Ok(fetch_article_fulltext(state, url).await?.content_html)
}

pub(crate) async fn fetch_article_fulltext(
    state: &SipState, url: &str,
) -> Result<crate::readability::ExtractedArticle> {
    let mut extracted = crate::readability::fetch_and_extract_article(state, url, true).await?;
    let trimmed_clean = extracted
        .content_html
        .trim()
        .chars()
        .take(240_000)
        .collect::<String>();
    if trimmed_clean.is_empty() && extracted.video_url.is_none() {
        return Err(anyhow!("未能从原文页提取到正文"));
    }
    extracted.content_html = trimmed_clean;
    Ok(extracted)
}

fn discover_feed_url_from_html(base_url: &str, html: &str) -> Option<String> {
    let re = Regex::new(
        r#"(?is)<link\b[^>]*rel=["'][^"']*alternate[^"']*["'][^>]*>"#,
    )
    .ok()?;
    let type_re = Regex::new(r#"(?i)type=["']application/(?:rss\+xml|atom\+xml|feed\+json)["']"#).ok()?;
    let href_re = Regex::new(r#"(?i)href=["']([^"']+)["']"#).ok()?;
    let base = reqwest::Url::parse(base_url).ok()?;
    for m in re.find_iter(html) {
        let tag = m.as_str();
        if type_re.is_match(tag) {
            if let Some(cap) = href_re.captures(tag).and_then(|c| c.get(1)) {
                if let Ok(resolved) = base.join(cap.as_str().trim()) {
                    return Some(resolved.to_string());
                }
            }
        }
    }
    None
}

pub(crate) async fn fetch_feed_text(state: &SipState, url: &str) -> Result<String> {
    let resp = state
        .http()
        .get(url)
        .header(
            "Accept",
            "application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml;q=0.9, */*;q=0.8",
        )
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(reqwest::Error::without_url)?;
    read_feed_response(resp).await
}

pub(crate) async fn read_feed_response(mut resp: reqwest::Response) -> Result<String> {
    let mut feed = FeedBuffer::new();
    while let Some(chunk) = resp.chunk().await.map_err(reqwest::Error::without_url)? {
        if let Some(page) = feed.append(&chunk)? {
            return Ok(page);
        }
    }
    Ok(feed.finish())
}

async fn fetch_subscription(state: &SipState, url: &str) -> Result<(String, String)> {
    let body = fetch_feed_text(state, url).await?;
    let head = body.trim_start_matches('\u{feff}').trim_start();
    let is_webpage = ["<!doctype html", "<html"].iter().any(|tag| {
        head.get(..tag.len()).is_some_and(|s| s.eq_ignore_ascii_case(tag))
    });
    if !is_webpage {
        return Ok((url.to_owned(), body));
    }
    let addr = discover_feed_url_from_html(url, &body)
        .filter(|s| s != url && (s.starts_with("http://") || s.starts_with("https://")))
        .ok_or_else(|| anyhow!("该网页没有提供 RSS、Atom 或 JSON Feed 地址，请粘贴订阅链接"))?;
    let feed = fetch_feed_text(state, &addr).await?;
    Ok((addr, feed))
}

pub async fn preview_rss_feed(
    state: &SipState,
    url: &str,
    custom_title: Option<&str>,
) -> Result<(String, String, Option<String>, Vec<RssArticle>)> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(anyhow!("请输入完整的 http(s):// RSS 订阅地址"));
    }
    let (feed_url, body) = fetch_subscription(state, trimmed).await?;
    let feed_id = format!("preview:{}", sha256_short(&feed_url.to_lowercase()));
    let fallback = custom_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&feed_url);
    let (title, site_url, mut articles) = parse_feed_xml(&feed_id, &feed_url, fallback, &body)?;
    articles.truncate(20);
    state.rss_read().hydrate_preview_bookmarks(&mut articles)?;
    state.cache_preview_articles(&articles);
    Ok((feed_url, title, site_url, articles))
}

pub async fn subscribe_personal_feed(
    state: &SipState,
    url: &str,
    custom_title: Option<&str>,
    group_name: Option<&str>,
) -> Result<(PersonalFeed, usize)> {
    let trimmed = url.trim();
    if crate::wechat_mp::is_wechat_article_url(trimmed) {
        return crate::wechat_mp::subscribe_wechat_url(state, trimmed, custom_title, group_name)
            .await;
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(anyhow!("请输入完整的 http(s):// 订阅地址"));
    }
    let (feed_url, body) = fetch_subscription(state, trimmed).await?;
    let feed_id = format!("feed:{}", sha256_short(&feed_url.to_lowercase()));
    let fallback = custom_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&feed_url);
    let (parsed_title, site_url, articles) = parse_feed_xml(&feed_id, &feed_url, fallback, &body)?;
    let final_title = custom_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or(parsed_title);
    let now = chrono::Utc::now().timestamp_millis();
    let feed = PersonalFeed {
        id: feed_id.clone(),
        title: final_title,
        url: feed_url,
        group_name: group_name.unwrap_or("").trim().to_string(),
        site_url,
        updated_at: now,
        last_error: None,
        unread_count: articles.len() as i64,
        feed_kind: "rss".to_string(),
        platform: String::new(),
        handle: String::new(),
        avatar_url: None,
        created_at: now,
        article_count: articles.len() as i64,
        latest_published_ts: articles.iter().map(|a| a.published_ts).max().unwrap_or(0),
    };
    let count = articles.len();
    {
        let mut db = state.rss_db.lock();
        db.upsert_personal_feed(&feed)?;
        db.upsert_articles(&articles)?;
    }
    Ok((feed, count))
}

pub async fn refresh_personal_feed(state: &SipState, feed_id: &str) -> Result<(usize, usize)> {
    let feed = state
        .rss_db
        .lock()
        .get_personal_feed(feed_id)?
        .ok_or_else(|| anyhow!("订阅源不存在：{feed_id}"))?;
    if crate::wechat_mp::is_wechat_mp_feed_url(&feed.url) {
        return crate::wechat_mp::refresh_wechat_feed(state, &feed).await;
    }
    let fetched = fetch_feed_text(state, &feed.url).await
        .and_then(|text| parse_feed_xml(&feed.id, &feed.url, &feed.title, &text));
    let articles = match fetched {
        Ok((_, _, articles)) => articles,
        Err(e) => {
            let msg = e.to_string();
            let _ = state.rss_db.lock().set_personal_feed_error(&feed.id, Some(&msg));
            return Err(anyhow!("刷新失败：{msg}"));
        }
    };
    let mut db = state.rss_db.lock();
    let added = db.upsert_articles(&articles)?;
    db.set_personal_feed_error(&feed.id, None)?;
    Ok((articles.len(), added))
}

pub async fn refresh_all_personal_feeds(state: &SipState) -> Result<(usize, usize, usize)> {
    let feeds: Vec<PersonalFeed> = state
        .rss_db
        .lock()
        .list_personal_feeds()?
        .into_iter()
        .filter(|f| f.feed_kind != "social")
        .collect();
    let mut ok = 0usize;
    let mut total_items = 0usize;
    let mut total_added = 0usize;
    let now_ms = chrono::Utc::now().timestamp_millis();
    for feed in feeds {
        // Protect paid Dajiala balance during bulk "refresh all": skip wechat-mp:// feeds refreshed < 4h ago
        if crate::wechat_mp::is_wechat_mp_feed_url(&feed.url)
            && crate::wechat_mp::get_dajiala_credentials(state).is_some()
            && now_ms.saturating_sub(feed.updated_at) < 4 * 3600 * 1000
        {
            continue;
        }
        if let Ok((n, added)) = refresh_personal_feed(state, &feed.id).await {
            ok += 1;
            total_items += n;
            total_added += added;
        }
    }
    Ok((ok, total_items, total_added))
}

pub async fn refresh_personal_feed_ids(
    state: &std::sync::Arc<SipState>,
    feed_ids: &[String],
) -> (usize, usize, usize) {
    let mut seen = std::collections::HashSet::new();
    let unique_ids: Vec<String> = feed_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && seen.insert(s.to_string()))
        .map(String::from)
        .collect();
    if unique_ids.is_empty() {
        return (0, 0, 0);
    }
    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(5));
    let mut handles = tokio::task::JoinSet::new();
    for fid in unique_ids {
        let st = std::sync::Arc::clone(state);
        let permit_sem = sem.clone();
        handles.spawn(async move {
            let Ok(_permit) = permit_sem.acquire_owned().await else {
                return None;
            };
            refresh_personal_feed(&st, &fid).await.ok()
        });
    }
    let mut ok = 0usize;
    let mut total_items = 0usize;
    let mut total_added = 0usize;
    while let Some(res) = handles.join_next().await {
        if let Ok(Some((n, added))) = res {
            ok += 1;
            total_items += n;
            total_added += added;
        }
    }
    (ok, total_items, total_added)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpmlEntry {
    pub title: String,
    pub url: String,
    pub group_name: String,
    #[serde(default)]
    pub parent_group: Option<String>,
    pub site_url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpmlImportReport {
    pub added: usize,
    pub skipped: usize,
    pub total: usize,
    pub added_feed_ids: Vec<String>,
}

fn parse_plain_feed_list(text: &str) -> Vec<OpmlEntry> {
    let md_re = Regex::new(r#"\[([^\]]+)\]\((https?://[^\s)]+)\)"#).ok();
    let url_re = Regex::new(r#"https?://[^\s<>'")\],;]+"#).ok();
    let mut out = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            continue;
        }
        if let Some(cap) = md_re.as_ref().and_then(|re| re.captures(line)) {
            let title = cap.get(1).map(|m| m.as_str().trim()).unwrap_or("");
            let url = cap
                .get(2)
                .map(|m| m.as_str().trim_end_matches([')', '>', ',', ';', '.']))
                .unwrap_or("");
            if !url.is_empty() {
                out.push(OpmlEntry {
                    title: if title.is_empty() { url.to_string() } else { title.to_string() },
                    url: url.to_string(),
                    group_name: String::new(),
                    parent_group: None,
                    site_url: None,
                });
                continue;
            }
        }
        let Some(m) = url_re.as_ref().and_then(|re| re.find(line)) else {
            continue;
        };
        let url = m.as_str().trim_end_matches([')', '>', ',', ';']);
        let before = line[..m.start()].trim().trim_end_matches(['|', '\t', ',', ':', '-', '—']).trim();
        let after = line[m.end()..].trim().trim_start_matches(['|', '\t', ',', ':', '-', '—']).trim();
        let title = if !before.is_empty() {
            before.to_string()
        } else if !after.is_empty() {
            after.to_string()
        } else {
            url.to_string()
        };
        out.push(OpmlEntry {
            title,
            url: url.to_string(),
            group_name: String::new(),
            parent_group: None,
            site_url: None,
        });
    }
    out
}

pub fn parse_opml(xml: &str) -> Result<Vec<OpmlEntry>> {
    let trimmed = xml.trim_start_matches('\u{feff}').trim_start();
    if trimmed.is_empty() {
        return Err(anyhow!("文件内容为空"));
    }

    let retry;
    let parsed_doc = if trimmed.starts_with('<') {
        match roxmltree::Document::parse(trimmed) {
            Ok(doc) => Some(doc),
            Err(_) => {
                if let Some(cleaned) = crate::rss_xml::clean_feed_noise(trimmed) {
                    retry = cleaned;
                    roxmltree::Document::parse(&retry).ok()
                } else {
                    None
                }
            }
        }
    } else {
        None
    };

    if let Some(doc) = parsed_doc {
        let mut out = Vec::new();
        fn walk(node: roxmltree::Node, group_path: &[String], out: &mut Vec<OpmlEntry>) {
            for child in node.children().filter(|c| c.is_element()) {
                if child.tag_name().name().eq_ignore_ascii_case("outline") {
                    let has_child_outlines = child
                        .children()
                        .any(|c| c.is_element() && c.tag_name().name().eq_ignore_ascii_case("outline"));
                    let feed_url = child
                        .attribute("xmlUrl")
                        .or_else(|| child.attribute("xmlurl"))
                        .or_else(|| child.attribute("xml_url"))
                        .or_else(|| if !has_child_outlines { child.attribute("url") } else { None })
                        .map(str::trim)
                        .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
                    if let Some(url) = feed_url {
                        let title = child
                            .attribute("title")
                            .or_else(|| child.attribute("text"))
                            .unwrap_or(url)
                            .trim()
                            .to_string();
                        let site_url = child
                            .attribute("htmlUrl")
                            .or_else(|| child.attribute("htmlurl"))
                            .map(String::from);
                        let (parent_group, group_name) = if group_path.len() >= 2 {
                            (Some(group_path[0].clone()), group_path[1..].join(" / "))
                        } else if group_path.len() == 1 {
                            (None, group_path[0].clone())
                        } else {
                            (None, String::new())
                        };
                        out.push(OpmlEntry {
                            title,
                            url: url.to_string(),
                            group_name,
                            parent_group,
                            site_url,
                        });
                    } else {
                        let label = child
                            .attribute("title")
                            .or_else(|| child.attribute("text"))
                            .unwrap_or("")
                            .trim();
                        let mut next = group_path.to_vec();
                        if !label.is_empty() {
                            next.push(label.to_string());
                        }
                        walk(child, &next, out);
                    }
                } else {
                    walk(child, group_path, out);
                }
            }
        }
        walk(doc.root_element(), &[], &mut out);
        if !out.is_empty() || trimmed.to_ascii_lowercase().contains("<opml") {
            return Ok(out);
        }
        let plain = parse_plain_feed_list(trimmed);
        if !plain.is_empty() {
            return Ok(plain);
        }
        return Ok(out);
    }

    let plain = parse_plain_feed_list(trimmed);
    if !plain.is_empty() {
        return Ok(plain);
    }
    Err(anyhow!("OPML 或订阅列表解析失败，请确认文件内容有效"))
}

pub fn import_opml_detailed(state: &SipState, xml: &str) -> Result<OpmlImportReport> {
    let entries = parse_opml(xml)?;
    let total = entries.len();
    let mut existing: std::collections::HashSet<String> = state
        .rss_db
        .lock()
        .list_personal_feeds()?
        .into_iter()
        .map(|f| f.url.trim().to_lowercase())
        .collect();
    let now = chrono::Utc::now().timestamp_millis();
    let db = state.rss_db.lock();
    let mut added = 0usize;
    let mut skipped = 0usize;
    let mut added_feed_ids = Vec::new();
    for e in entries {
        let key = e.url.trim().to_lowercase();
        if !existing.insert(key.clone()) {
            skipped += 1;
            continue;
        }
        let effective_group = if let Some(parent) = e.parent_group.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let child = e.group_name.trim();
            let folders = db.list_feed_folders();
            let parents = db.get_feed_folder_parents();
            let collides = !child.is_empty()
                && (child == parent
                    || parents.values().any(|pv| pv == child)
                    || (folders.iter().any(|f| f == child)
                        && parents.get(child).map(String::as_str) != Some(parent)));
            let target_child = if child.is_empty() {
                parent.to_string()
            } else if collides {
                format!("{parent} · {child}")
            } else {
                child.to_string()
            };
            if target_child == parent {
                let _ = db.create_feed_folder(parent);
            } else {
                let _ = db.create_feed_folder_with_parent(&target_child, Some(parent));
            }
            target_child
        } else {
            e.group_name
        };
        let feed_id = format!("feed:{}", sha256_short(&key));
        let feed = PersonalFeed {
            id: feed_id.clone(),
            title: e.title,
            url: e.url,
            group_name: effective_group,
            site_url: e.site_url,
            updated_at: 0,
            last_error: None,
            unread_count: 0,
            feed_kind: "rss".to_string(),
            platform: String::new(),
            handle: String::new(),
            avatar_url: None,
            created_at: now,
            article_count: 0,
            latest_published_ts: 0,
        };
        if db.upsert_personal_feed(&feed).is_ok() {
            added += 1;
            added_feed_ids.push(feed_id);
        }
    }
    Ok(OpmlImportReport {
        added,
        skipped,
        total,
        added_feed_ids,
    })
}

pub fn import_opml_into_db(state: &SipState, xml: &str) -> Result<usize> {
    Ok(import_opml_detailed(state, xml)?.added)
}

pub fn export_opml_with_count(state: &SipState) -> Result<(String, usize)> {
    let (all_feeds, folders, parents) = {
        let db = state.rss_db.lock();
        (
            db.list_personal_feeds()?,
            db.list_feed_folders(),
            db.get_feed_folder_parents(),
        )
    };
    let feeds: Vec<PersonalFeed> = all_feeds
        .into_iter()
        .filter(|f| {
            let u = f.url.trim();
            u.starts_with("http://") || u.starts_with("https://")
        })
        .collect();
    let feed_count = feeds.len();
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };
    let write_feed = |xml: &mut String, indent: &str, f: &PersonalFeed| {
        let html_attr = f
            .site_url
            .as_deref()
            .map(|u| format!(" htmlUrl=\"{}\"", esc(u)))
            .unwrap_or_default();
        xml.push_str(&format!(
            "{indent}<outline type=\"rss\" text=\"{}\" title=\"{}\" xmlUrl=\"{}\"{}/>\n",
            esc(&f.title),
            esc(&f.title),
            esc(&f.url),
            html_attr
        ));
    };

    let mut by_group: std::collections::BTreeMap<String, Vec<PersonalFeed>> =
        std::collections::BTreeMap::new();
    let mut ungrouped: Vec<PersonalFeed> = Vec::new();
    for f in feeds {
        let g = f.group_name.trim().to_string();
        if g.is_empty() {
            ungrouped.push(f);
        } else {
            by_group.entry(g).or_default().push(f);
        }
    }

    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<opml version=\"2.0\">\n  <head><title>Sip · 细品 RSS 订阅</title></head>\n  <body>\n",
    );
    let mut emitted_groups: std::collections::HashSet<String> = std::collections::HashSet::new();
    for folder in &folders {
        if parents.contains_key(folder) {
            continue;
        }
        let direct = by_group.get(folder);
        let child_folders: Vec<&String> = folders
            .iter()
            .filter(|c| parents.get(*c).map(String::as_str) == Some(folder.as_str()))
            .filter(|c| by_group.get(*c).is_some_and(|v| !v.is_empty()))
            .collect();
        if direct.is_none_or(Vec::is_empty) && child_folders.is_empty() {
            continue;
        }
        emitted_groups.insert(folder.clone());
        xml.push_str(&format!(
            "    <outline text=\"{}\" title=\"{}\">\n",
            esc(folder),
            esc(folder)
        ));
        if let Some(list) = direct {
            for f in list {
                write_feed(&mut xml, "      ", f);
            }
        }
        for child in child_folders {
            emitted_groups.insert(child.clone());
            xml.push_str(&format!(
                "      <outline text=\"{}\" title=\"{}\">\n",
                esc(child),
                esc(child)
            ));
            if let Some(list) = by_group.get(child) {
                for f in list {
                    write_feed(&mut xml, "        ", f);
                }
            }
            xml.push_str("      </outline>\n");
        }
        xml.push_str("    </outline>\n");
    }
    for (g, list) in &by_group {
        if emitted_groups.contains(g) || list.is_empty() {
            continue;
        }
        xml.push_str(&format!(
            "    <outline text=\"{}\" title=\"{}\">\n",
            esc(g),
            esc(g)
        ));
        for f in list {
            write_feed(&mut xml, "      ", f);
        }
        xml.push_str("    </outline>\n");
    }
    for f in &ungrouped {
        write_feed(&mut xml, "    ", f);
    }
    xml.push_str("  </body>\n</opml>\n");
    Ok((xml, feed_count))
}

pub fn export_opml_from_db(state: &SipState) -> Result<String> {
    Ok(export_opml_with_count(state)?.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn substack_entities_decode_before_summary_limit_and_media_fallback() -> Result<()> {
        let body = "&#20013;&#x6587;".repeat(120);
        let feed = format!(
            r#"<rss xmlns:content="http://purl.org/rss/1.0/modules/content/">
                <channel><title>测试</title><item><title>文章</title>
                <description><![CDATA[{body}]]></description>
                <content:encoded><![CDATA[<p><img src="https://example.org/a.jpg"></p>]]></content:encoded>
                </item></channel></rss>"#
        );
        let article = parse_feed_xml("blog", "https://example.org/feed", "", &feed)?.2.remove(0);
        assert_eq!(article.summary, "中文".repeat(110));
        let html = article.content_html.unwrap();
        assert!(html.contains("https://example.org/a.jpg"));
        assert_eq!(strip_html_summary(&html, 280), "中文".repeat(120));
        Ok(())
    }

    #[test]
    fn feed_recovers_known_xml_noise_without_rewriting_article_html() -> Result<()> {
        let feed = "<rss><channel><title>测试</title><item><title>文章</title><link>https://example.org/post</link><description><![CDATA[<p>one&nbsp;two</p>]]></description></item></channel></rss>";
        let parse = |xml: &str| parse_feed_xml("blog", "https://example.org/feed", "", xml);
        let expected = parse(feed)?.2.remove(0);
        let dirty = format!("{}<script>ignored()</script>", feed.replace("文章", "文\0章"));
        let actual = parse(&dirty)?.2.remove(0);
        assert_eq!(actual.title, "文章");
        assert_eq!(actual.id, expected.id);
        assert_eq!(actual.content_html, expected.content_html);
        assert!(parse(&feed.replace("</item>", "")).is_err());
        assert!(parse(&format!("{feed}<rss/>")).is_err());
        assert!(parse(&feed.replace("文章", "&external;")).is_err());
        Ok(())
    }

    #[test]
    fn rss_merges_image_only_content_encoded_with_description() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Abduzeedo</title>
    <link>https://abduzeedo.com</link>
    <item>
      <title>Duo Kitchen: Playful Packaging Design by Aupe Design</title>
      <link>https://abduzeedo.com/duo-kitchen-playful-packaging-design-aupe-design/</link>
      <description>Aupe Design gives Duo Kitchen's packaging design a wraparound rounded wordmark, bright colorways, and hand-drawn characters.
Convenience food rarely invites a second look once it leaves the freezer aisle.</description>
      <content:encoded><![CDATA[<p><img src="https://cms.abduzeedo.com/sites/default/files/originals/hero_duo-kitchen-packaging-world.jpg" alt="Duo Kitchen" /></p>]]></content:encoded>
    </item>
  </channel>
</rss>"#;
        let (_title, _site, items) =
            parse_feed_xml("nl:abduzeedo", "https://abduzeedo.com/rss.xml", "Abduzeedo", xml)
                .expect("should parse rss");
        assert_eq!(items.len(), 1);
        let html = items[0].content_html.as_deref().unwrap_or("");
        assert!(html.contains("hero_duo-kitchen-packaging-world.jpg"), "keeps hero image");
        assert!(html.contains("Aupe Design gives Duo Kitchen"), "merges description text");
        assert!(html.contains("Convenience food rarely invites"), "preserves second paragraph");
    }

    #[test]
    fn rss_keeps_rich_content_encoded_without_duplicating_description() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Test Blog</title>
    <item>
      <title>Full Post</title>
      <link>https://example.com/post</link>
      <description>Short excerpt only.</description>
      <content:encoded><![CDATA[<p>This is a full-length article body with plenty of prose paragraphs that should remain untouched.</p>]]></content:encoded>
    </item>
  </channel>
</rss>"#;
        let (_t, _s, items) = parse_feed_xml("feed:1", "https://example.com/rss.xml", "Test", xml)
            .expect("should parse rss");
        let html = items[0].content_html.as_deref().unwrap_or("");
        assert!(html.contains("full-length article body"));
        assert!(!html.contains("Short excerpt only."));
    }

    #[test]
    fn parse_feed_xml_canonicalizes_wechat_links_without_churning_opaque_guids() {
        let base = "https://mp.weixin.qq.com/s?__biz=MzkzNDQxOTU2MQ==&mid=2247520812&idx=1&sn=502fb89a944d2a89c06bfc9da539a249";
        let xml_v1 = format!(
            r#"<rss version="2.0"><channel><title>WeChat</title><item><title>A</title><link>{base}&amp;chksm=aaa&amp;sessionid=1#rd</link><guid>{base}&amp;chksm=aaa&amp;sessionid=1#rd</guid></item></channel></rss>"#
        );
        let xml_v2 = format!(
            r#"<rss version="2.0"><channel><title>WeChat</title><item><title>A</title><link>{base}&amp;chksm=bbb&amp;sessionid=2</link><guid>{base}&amp;chksm=bbb&amp;sessionid=2</guid></item></channel></rss>"#
        );
        let i1 = parse_feed_xml("feed:wx", "https://bridge.example/wx.xml", "WeChat", &xml_v1)
            .unwrap()
            .2
            .remove(0);
        let i2 = parse_feed_xml("feed:wx", "https://bridge.example/wx.xml", "WeChat", &xml_v2)
            .unwrap()
            .2
            .remove(0);
        assert_eq!(i1.link, base);
        assert_eq!(i2.link, base);
        assert_eq!(i1.id, i2.id);

        // Opaque non-URL guid stays untouched so existing BestBlogs/t5t6 article IDs don't churn
        let opaque_guid = "bestblogs-opaque-12345";
        let feed_url = "https://wechat2rss.bestblogs.dev/feed/demo.xml";
        let xml_opaque = format!(
            r#"<rss version="2.0"><channel><title>BB</title><item><title>B</title><link>{base}&amp;chksm=ccc#rd</link><guid>{opaque_guid}</guid></item></channel></rss>"#
        );
        let item_opaque = parse_feed_xml("feed:bb", feed_url, "BB", &xml_opaque)
            .unwrap()
            .2
            .remove(0);
        assert_eq!(item_opaque.link, base);
        assert_eq!(
            item_opaque.id,
            format!("local:{}", sha256_short(&format!("{feed_url}|{opaque_guid}")))
        );
    }

    #[test]
    fn parse_opml_preserves_two_level_parent_and_child_groups() -> Result<()> {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <body>
    <outline text="AI">
      <outline type="rss" text="Direct" xmlUrl="https://example.com/direct.xml"/>
      <outline text="播客">
        <outline type="rss" text="Pod" xmlUrl="https://example.com/pod.xml"/>
      </outline>
      <outline text="论文">
        <outline text="精读">
          <outline type="rss" text="Deep" xmlUrl="https://example.com/deep.xml"/>
        </outline>
      </outline>
    </outline>
    <outline type="rss" text="Top" xmlUrl="https://example.com/top.xml"/>
  </body>
</opml>"#;
        let entries = parse_opml(xml)?;
        assert_eq!(entries.len(), 4);
        assert_eq!(entries[0].parent_group, None);
        assert_eq!(entries[0].group_name, "AI");
        assert_eq!(entries[1].parent_group.as_deref(), Some("AI"));
        assert_eq!(entries[1].group_name, "播客");
        assert_eq!(entries[2].parent_group.as_deref(), Some("AI"));
        assert_eq!(entries[2].group_name, "论文 / 精读");
        assert_eq!(entries[3].parent_group, None);
        assert_eq!(entries[3].group_name, "");
        Ok(())
    }

    #[test]
    fn parse_json_feed_v11_supports_html_text_media_and_stable_ids() -> Result<()> {
        let json = r#"{
            "version": "https://jsonfeed.org/version/1.1",
            "title": "Demo JSON Feed",
            "home_page_url": "https://example.org",
            "items": [
                {
                    "id": "post-1",
                    "url": "https://example.org/post-1",
                    "title": "First JSON Entry",
                    "content_html": "<p>Rich <strong>HTML</strong> body</p>",
                    "summary": "Short summary",
                    "banner_image": "https://example.org/banner.jpg",
                    "date_published": "2025-12-01T10:00:00Z",
                    "attachments": [
                        { "url": "https://example.org/ep1.mp3", "mime_type": "audio/mpeg" },
                        { "url": "https://example.org/clip1.mp4", "mime_type": "video/mp4" }
                    ]
                },
                {
                    "id": 42,
                    "external_url": "https://other.org/note",
                    "content_text": "Line one\nLine two\n\nSecond paragraph",
                    "date_modified": "2025-12-02T12:00:00Z"
                }
            ]
        }"#;
        let (title, site, items) =
            parse_feed_xml("feed:j", "https://example.org/feed.json", "Fallback", json)?;
        assert_eq!(title, "Demo JSON Feed");
        assert_eq!(site.as_deref(), Some("https://example.org"));
        assert_eq!(items.len(), 2);

        assert_eq!(items[0].title, "First JSON Entry");
        assert_eq!(items[0].link, "https://example.org/post-1");
        assert_eq!(items[0].image.as_deref(), Some("https://example.org/banner.jpg"));
        assert_eq!(items[0].audio_url.as_deref(), Some("https://example.org/ep1.mp3"));
        assert_eq!(items[0].video_url.as_deref(), Some("https://example.org/clip1.mp4"));
        assert!(items[0].published_ts > 0);
        assert_eq!(
            items[0].id,
            format!("local:{}", sha256_short("https://example.org/feed.json|post-1"))
        );

        assert_eq!(items[1].title, "Line one");
        assert_eq!(items[1].link, "https://other.org/note");
        let html2 = items[1].content_html.as_deref().unwrap_or("");
        assert!(html2.contains("<p>Line one<br/>Line two</p>"));
        assert!(html2.contains("<p>Second paragraph</p>"));
        assert_eq!(
            items[1].id,
            format!("local:{}", sha256_short("https://example.org/feed.json|42"))
        );

        assert!(parse_feed_xml("feed:j", "https://example.org/a.json", "F", r#"{"hello":"world"}"#).is_err());
        Ok(())
    }

    #[test]
    fn discover_feed_url_recognizes_json_feed_alternate_link() {
        let html = r#"<html><head><link rel="alternate" type="application/feed+json" href="/feed.json"></head></html>"#;
        assert_eq!(
            discover_feed_url_from_html("https://example.org/blog/", html).as_deref(),
            Some("https://example.org/feed.json")
        );
    }

    #[test]
    fn parse_opml_tolerates_bom_unescaped_amp_url_attr_and_plain_list() -> Result<()> {
        let dirty_opml = "\u{feff}<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<opml version=\"2.0\">
  <body>
    <outline text=\"News & Tech\">
      <outline text=\"Feed A\" xmlUrl=\"https://example.com/feed?a=1&b=2\"/>
      <outline text=\"Feed B\" url=\"https://example.org/feed.json\"/>
    </outline>
  </body>
</opml>";
        let entries = parse_opml(dirty_opml)?;
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].group_name, "News & Tech");
        assert_eq!(entries[0].url, "https://example.com/feed?a=1&b=2");
        assert_eq!(entries[1].url, "https://example.org/feed.json");

        let plain = "# My feeds\nhttps://example.com/rss.xml\nBlog B | https://example.org/atom.xml\n[Feed C](https://example.net/feed.json)\n";
        let plain_entries = parse_opml(plain)?;
        assert_eq!(plain_entries.len(), 3);
        assert_eq!(plain_entries[0].url, "https://example.com/rss.xml");
        assert_eq!(plain_entries[1].title, "Blog B");
        assert_eq!(plain_entries[1].url, "https://example.org/atom.xml");
        assert_eq!(plain_entries[2].title, "Feed C");
        assert_eq!(plain_entries[2].url, "https://example.net/feed.json");
        Ok(())
    }

    #[test]
    fn import_opml_detailed_and_export_opml_with_count_filter_pseudo_schemes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        // Seed one non-HTTP pseudo feed that must be omitted from portable OPML export
        state.rss_db.lock().upsert_personal_feed(&PersonalFeed {
            id: "feed:wx-internal".to_string(),
            title: "内部公众号".to_string(),
            url: "wechat-mp://gh_abc123".to_string(),
            group_name: "公众号".to_string(),
            site_url: None,
            updated_at: 0,
            last_error: None,
            unread_count: 0,
            feed_kind: "rss".to_string(),
            platform: String::new(),
            handle: String::new(),
            avatar_url: None,
            created_at: 0,
            article_count: 0,
            latest_published_ts: 0,
        })?;

        let xml = r#"<opml version="2.0"><body>
            <outline text="Tech">
              <outline text="Blog One" xmlUrl="https://example.com/one.xml"/>
              <outline text="Blog One Dup" xmlUrl="https://EXAMPLE.COM/one.xml"/>
              <outline text="Blog Two" xmlUrl="https://example.org/feed.json"/>
            </outline>
        </body></opml>"#;
        let first = import_opml_detailed(&state, xml)?;
        assert_eq!(first.total, 3);
        assert_eq!(first.added, 2);
        assert_eq!(first.skipped, 1);
        assert_eq!(first.added_feed_ids.len(), 2);

        let second = import_opml_detailed(&state, xml)?;
        assert_eq!(second.added, 0);
        assert_eq!(second.skipped, 3);
        assert!(second.added_feed_ids.is_empty());

        let (exported, count) = export_opml_with_count(&state)?;
        assert_eq!(count, 2);
        assert!(exported.contains("https://example.com/one.xml"));
        assert!(exported.contains("https://example.org/feed.json"));
        assert!(!exported.contains("wechat-mp://"));
        Ok(())
    }
}
