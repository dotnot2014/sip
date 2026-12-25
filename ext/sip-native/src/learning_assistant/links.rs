//! [INPUT]: 接收对话及提醒的 Markdown、候选卡和工具返回的站点信息。
//! [OUTPUT]: 生成站内跳转与预览链接。逐项编码 UTF-8 标题、网址和编号。保留普通文章链接、图片和代码。
//! [POS]: 正文、工具与推荐卡共用地址分类。与桌面 assistantLinks 的解码规则一致。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
pub(super) use urlencoding::encode as encode_query_value;

fn parse_url_parts(raw: &str) -> Option<(String, String, String)> {
    let trimmed = raw.trim();
    let lower = trimmed.to_lowercase();
    let rest = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))?;
    let host_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = rest[..host_end]
        .strip_prefix("www.")
        .unwrap_or(&rest[..host_end])
        .to_string();
    let after_host = &rest[host_end..];
    let path_end = after_host.find(['?', '#']).unwrap_or(after_host.len());
    let path = after_host[..path_end].to_string();
    Some((host, path, lower))
}

pub(super) fn is_raw_feed_url(raw_url: &str) -> bool {
    let Some((host, path, lower)) = parse_url_parts(raw_url) else {
        return false;
    };
    if host == "feedburner.com"
        || host.ends_with(".feedburner.com")
        || host.starts_with("feeds.")
        || host.starts_with("feed.")
        || host.starts_with("rss.")
        || host.contains("rsshub")
        || host.contains("anyfeeder")
        || host.contains("xyzrank")
        || host.contains("wechat2rss")
        || host.contains("weread2rss")
        || host.contains("bestblogs")
        || host.contains("feedx.")
    {
        return true;
    }

    path.ends_with(".xml")
        || path.ends_with(".rss")
        || path.ends_with(".atom")
        || path == "/feed"
        || path.starts_with("/feed/")
        || path.ends_with("/feed")
        || path.ends_with("/feed/")
        || path == "/rss"
        || path.starts_with("/rss/")
        || path.ends_with("/rss")
        || path.ends_with("/rss/")
        || path == "/atom"
        || path.ends_with("/atom")
        || path.ends_with("/feed.json")
        || path.ends_with("/rss.json")
        || path.ends_with("/rss.php")
        || path.ends_with("/feed.php")
        || path.contains("/feeds/")
        || lower.contains("format=rss")
        || lower.contains("format=atom")
        || lower.contains("format=xml")
        || lower.contains("feed=rss")
        || lower.contains("feed=atom")
        || lower.contains("type=rss")
        || lower.contains("type=atom")
        || (host.ends_with("substack.com") && path.contains("/feed"))
}

pub(super) fn is_media_url(raw_url: &str) -> bool {
    let Some((host, path, _)) = parse_url_parts(raw_url) else {
        return false;
    };
    if matches!(
        host.as_str(),
        "youtube.com"
            | "m.youtube.com"
            | "youtu.be"
            | "music.youtube.com"
            | "bilibili.com"
            | "m.bilibili.com"
            | "b23.tv"
            | "xiaoyuzhoufm.com"
            | "podcasts.apple.com"
            | "ted.com"
            | "overcast.fm"
            | "pocketcasts.com"
    ) || host.ends_with(".xiaoyuzhoufm.com")
        || host.ends_with(".pocketcasts.com")
    {
        return true;
    }
    host == "open.spotify.com" && (path.starts_with("/show/") || path.starts_with("/episode/"))
}

pub(super) fn is_social_profile_url(raw_url: &str) -> bool {
    let Some((host, path, _)) = parse_url_parts(raw_url) else {
        return false;
    };
    let clean_path = path.trim_end_matches('/');
    if clean_path.is_empty() {
        return false;
    }
    if host == "x.com" || host == "twitter.com" {
        if clean_path.contains("/status/") || clean_path.contains("/i/") {
            return false;
        }
        let segs: Vec<&str> = clean_path.split('/').filter(|s| !s.is_empty()).collect();
        return segs.len() == 1
            && !matches!(
                segs[0],
                "home"
                    | "explore"
                    | "search"
                    | "notifications"
                    | "messages"
                    | "settings"
                    | "compose"
            );
    }
    if host == "weibo.com" || host == "m.weibo.cn" {
        return clean_path.starts_with("/u/") || clean_path.starts_with("/n/");
    }
    if host == "zhihu.com" {
        return clean_path.starts_with("/people/")
            || clean_path.starts_with("/column/")
            || clean_path.starts_with("/org/");
    }
    if host == "web.okjike.com" || host == "okjike.com" {
        return clean_path.starts_with("/u/");
    }
    if host == "bsky.app" {
        return clean_path.starts_with("/profile/") && !clean_path.contains("/post/");
    }
    if host == "xiaohongshu.com" {
        return clean_path.starts_with("/user/profile/");
    }
    if host == "threads.net" || host == "threads.com" {
        let segs: Vec<&str> = clean_path.split('/').filter(|s| !s.is_empty()).collect();
        return segs.len() == 1 && segs[0].starts_with('@');
    }
    if host == "t.me" || host == "telegram.me" {
        let segs: Vec<&str> = clean_path.split('/').filter(|s| !s.is_empty()).collect();
        return segs.len() == 1 || (segs.len() == 2 && segs[0] == "s");
    }
    if host == "medium.com" {
        let segs: Vec<&str> = clean_path.split('/').filter(|s| !s.is_empty()).collect();
        return segs.len() == 1 && segs[0].starts_with('@');
    }
    if host == "reddit.com" {
        return clean_path.starts_with("/r/") && !clean_path.contains("/comments/");
    }
    false
}

pub(super) fn sip_open_link(kind: &str, id: &str) -> String {
    let norm = match kind {
        "episode" => "media",
        other => other,
    };
    format!("sip://open/{norm}/{}", urlencoding::encode(id.trim()))
}

pub(super) fn sip_preview_link(kind: &str, url: &str, title: &str) -> String {
    format!(
        "sip://preview/{kind}?url={}&title={}",
        encode_query_value(url.trim()),
        encode_query_value(title.trim())
    )
}

fn clean_markdown_link_label(label: &str) -> String {
    let mut s = label.trim();
    loop {
        let next = if let Some(inner) = s.strip_prefix("**").and_then(|v| v.strip_suffix("**")) {
            inner.trim()
        } else if let Some(inner) = s.strip_prefix('*').and_then(|v| v.strip_suffix('*')) {
            inner.trim()
        } else if let Some(inner) = s.strip_prefix('`').and_then(|v| v.strip_suffix('`')) {
            inner.trim()
        } else {
            break;
        };
        s = next;
    }
    s.to_string()
}

fn rewrite_markdown_links_in_line(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;

    while i < bytes.len() {
        // 保留行内代码及原始反引号数量。
        if bytes[i] == b'`' && (i == 0 || bytes[i - 1] != b'\\') {
            let tick_start = i;
            while i < bytes.len() && bytes[i] == b'`' {
                i += 1;
            }
            let tick_len = i - tick_start;
            let mut end = i;
            let mut closed = false;
            while end < bytes.len() {
                if bytes[end] == b'`' {
                    let run_start = end;
                    while end < bytes.len() && bytes[end] == b'`' {
                        end += 1;
                    }
                    if end - run_start == tick_len {
                        out.push_str(&line[tick_start..end]);
                        i = end;
                        closed = true;
                        break;
                    }
                } else {
                    end += 1;
                }
            }
            if !closed {
                out.push_str(&line[tick_start..]);
                break;
            }
            continue;
        }

        // 仅改写正文链接，图片沿用原地址。
        if bytes[i] == b'[' && (i == 0 || (bytes[i - 1] != b'\\' && bytes[i - 1] != b'!')) {
            let label_start = i + 1;
            let mut depth = 1usize;
            let mut j = label_start;
            while j < bytes.len() && depth > 0 {
                if bytes[j] == b'\\' && j + 1 < bytes.len() {
                    j += 2;
                    continue;
                }
                if bytes[j] == b'[' {
                    depth += 1;
                } else if bytes[j] == b']' {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                j += 1;
            }
            if depth == 0 && j + 1 < bytes.len() && bytes[j + 1] == b'(' {
                let label_end = j;
                let dest_start = j + 2;
                let mut paren_depth = 1usize;
                let mut k = dest_start;
                while k < bytes.len() && paren_depth > 0 {
                    if bytes[k] == b'\\' && k + 1 < bytes.len() {
                        k += 2;
                        continue;
                    }
                    if bytes[k] == b'(' {
                        paren_depth += 1;
                    } else if bytes[k] == b')' {
                        paren_depth -= 1;
                        if paren_depth == 0 {
                            break;
                        }
                    }
                    k += 1;
                }
                if paren_depth == 0 {
                    let label = &line[label_start..label_end];
                    let raw_dest = &line[dest_start..k];
                    let trimmed_dest = raw_dest.trim();
                    let (url_part, tail_part) =
                        if let Some(after_lt) = trimmed_dest.strip_prefix('<') {
                            if let Some(gt_idx) = after_lt.find('>') {
                                (&after_lt[..gt_idx], &after_lt[gt_idx + 1..])
                            } else {
                                (trimmed_dest, "")
                            }
                        } else if let Some(ws_idx) = trimmed_dest.find(char::is_whitespace) {
                            (&trimmed_dest[..ws_idx], &trimmed_dest[ws_idx..])
                        } else {
                            (trimmed_dest, "")
                        };
                    let url_clean = url_part.trim();
                    if url_clean.starts_with("http://") || url_clean.starts_with("https://") {
                        let clean_title = clean_markdown_link_label(label);
                        let rewritten = if is_media_url(url_clean) {
                            Some(sip_preview_link("media", url_clean, &clean_title))
                        } else if is_raw_feed_url(url_clean) {
                            Some(sip_preview_link("rss", url_clean, &clean_title))
                        } else if is_social_profile_url(url_clean) {
                            Some(sip_preview_link("social", url_clean, &clean_title))
                        } else {
                            None
                        };
                        if let Some(new_url) = rewritten {
                            out.push('[');
                            out.push_str(label);
                            out.push_str("](");
                            out.push_str(&new_url);
                            out.push_str(tail_part);
                            out.push(')');
                            i = k + 1;
                            continue;
                        }
                    }
                    out.push_str(&line[i..=k]);
                    i = k + 1;
                    continue;
                }
            }
        }

        let ch = line[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub(super) fn normalize_assistant_markdown_links(markdown: &str) -> String {
    if !markdown.contains("http://") && !markdown.contains("https://") {
        return markdown.to_string();
    }
    let mut in_fence = false;
    let mut fence_char = '\0';
    let mut fence_len = 0usize;
    let mut out_lines: Vec<String> = Vec::new();

    for segment in markdown.split_inclusive('\n') {
        let (line, nl) = match segment.strip_suffix('\n') {
            Some(l) => (l, "\n"),
            None => (segment, ""),
        };
        let trimmed = line.trim_start();
        let fence_prefix = if trimmed.starts_with("```") {
            Some(('`', trimmed.bytes().take_while(|&b| b == b'`').count()))
        } else if trimmed.starts_with("~~~") {
            Some(('~', trimmed.bytes().take_while(|&b| b == b'~').count()))
        } else {
            None
        };
        if let Some((ch, len)) = fence_prefix {
            if !in_fence {
                in_fence = true;
                fence_char = ch;
                fence_len = len;
            } else if ch == fence_char && len >= fence_len && trimmed[len..].trim().is_empty() {
                in_fence = false;
                fence_char = '\0';
                fence_len = 0;
            }
            out_lines.push(format!("{line}{nl}"));
            continue;
        }
        if in_fence {
            out_lines.push(format!("{line}{nl}"));
        } else {
            let rewritten = rewrite_markdown_links_in_line(line);
            out_lines.push(format!("{rewritten}{nl}"));
        }
    }
    out_lines.concat()
}

pub(super) fn best_markdown_link(
    kind: &str,
    id: &str,
    url: Option<&str>,
    is_external: bool,
    action_kind: Option<&str>,
    title: &str,
) -> String {
    if is_external {
        let valid_url = url
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
        match action_kind.unwrap_or("") {
            "preview_rss" => {
                if let Some(u) = valid_url {
                    return sip_preview_link("rss", u, title);
                }
            }
            "preview_media" => {
                if let Some(u) = valid_url {
                    return sip_preview_link("media", u, title);
                }
            }
            "discover_book" => {
                return format!(
                    "sip://preview/book?title={}",
                    encode_query_value(title.trim())
                );
            }
            _ => {
                if let Some(u) = valid_url {
                    if is_media_url(u) {
                        return sip_preview_link("media", u, title);
                    }
                    if is_raw_feed_url(u) {
                        return sip_preview_link("rss", u, title);
                    }
                    if is_social_profile_url(u) {
                        return sip_preview_link("social", u, title);
                    }
                    return u.to_string();
                }
            }
        }
    }
    sip_open_link(kind, id)
}

#[cfg(test)]
mod tests {
    use super::super::tools;
    use super::*;
    use serde_json::json;

    #[test]
    fn preview_and_open_links_preserve_multilingual_titles_urls_and_ids() {
        let source = "https://feeds.example.org/专题/細品.xml?a=1&x=+%20#注釈";
        let title = "青稞 AI + 进阶(篇) 📚";
        let link = sip_preview_link("rss", source, title);
        let parsed = reqwest::Url::parse(&link).unwrap();
        let values: Vec<_> = parsed
            .query_pairs()
            .map(|(_, value)| value.into_owned())
            .collect();
        assert_eq!(values, [source, title]);
        let book = best_markdown_link("book", "", None, true, Some("discover_book"), title);
        let parsed = reqwest::Url::parse(&book).unwrap();
        assert_eq!(parsed.query_pairs().next().unwrap().1, title);
        let id = "文章:事例/1?#(它)";
        let open = sip_open_link("article", id);
        let decoded =
            urlencoding::decode(open.strip_prefix("sip://open/article/").unwrap()).unwrap();
        assert_eq!(decoded, id);
    }

    #[test]
    fn normalize_assistant_markdown_links_rewrites_feeds_media_social_and_skips_code_and_images() {
        let raw_wechat = "https://wechat2rss.bestblogs.dev/feed/25185b01480000008b4416712fb.xml";
        let md = format!(
            "推荐：\n\
         - [AI前线]({raw_wechat})：偏工程。\n\
         - [Lex](https://www.youtube.com/@lexfridman)\n\
         - [乔木](https://x.com/vista8)\n\
         - [Stratechery](https://stratechery.com/2026/widgets/)\n\
         - ![封面](https://wechat2rss.bestblogs.dev/feed/cover.xml)\n\
         - 行内代码 `[保留]({raw_wechat})`\n\
         ```md\n\
         [代码块保留]({raw_wechat})\n\
         ```"
        );
        let out = normalize_assistant_markdown_links(&md);
        assert!(out.contains(&format!(
            "[AI前线]({})",
            sip_preview_link("rss", raw_wechat, "AI前线")
        )));
        assert!(out.contains(&sip_preview_link(
            "media",
            "https://www.youtube.com/@lexfridman",
            "Lex"
        )));
        assert!(out.contains(&sip_preview_link("social", "https://x.com/vista8", "乔木")));
        assert!(out.contains("[Stratechery](https://stratechery.com/2026/widgets/)"));
        assert!(out.contains("![封面](https://wechat2rss.bestblogs.dev/feed/cover.xml)"));
        assert!(out.contains(&format!("`[保留]({raw_wechat})`")));
        assert!(out.contains(&format!("[代码块保留]({raw_wechat})")));

        // 内层查询参数解码后保留 & 和 =。
        let with_query = "https://www.bestblogs.dev/feeds/rss?source=qingke&lang=zh";
        let encoded = sip_preview_link("rss", with_query, "青稞 AI");
        assert!(encoded.contains("source%3Dqingke%26lang%3Dzh"));
    }

    #[test]
    fn annotate_tool_output_sip_links_adds_preview_and_open_links() {
        let mut payload = json!({
            "items": [
                {
                    "name": "小互AI",
                    "kind": "feed",
                    "url": "https://wechat2rss.bestblogs.dev/feed/demo.xml"
                },
                {
                    "title": "Lex Fridman",
                    "actionKind": "preview_media",
                    "actionUrl": "https://www.youtube.com/@lexfridman"
                },
                {
                    "id": "art-42",
                    "kind": "article",
                    "title": "Local notes"
                },
                {
                    "title": "Designing Data-Intensive Applications",
                    "actionKind": "discover_book",
                    "isExternal": true
                }
            ]
        });
        tools::annotate_tool_output_sip_links(&mut payload);
        let items = payload["items"].as_array().unwrap();
        assert!(
            items[0]["sipLink"]
                .as_str()
                .unwrap()
                .starts_with("sip://preview/rss?url=")
        );
        assert!(
            items[1]["sipLink"]
                .as_str()
                .unwrap()
                .starts_with("sip://preview/media?url=")
        );
        assert_eq!(items[2]["sipLink"], "sip://open/article/art-42");
        assert!(
            items[3]["sipLink"]
                .as_str()
                .unwrap()
                .starts_with("sip://preview/book?title=")
        );
    }

    #[test]
    fn play_media_links_are_preserved_and_local_episodes_prefer_open_link() {
        let md = "重点在 [11:48](sip://play/media/ep-1?t=708)，以及区间 [05:12–20:32](sip://play/media/ep-1?t=312)。";
        assert_eq!(normalize_assistant_markdown_links(md), md);

        let mut payload = json!({
            "items": [
                {
                    "kind": "episode",
                    "id": "ep-1",
                    "url": "https://www.xiaoyuzhoufm.com/episode/123"
                },
                {
                    "id": "ep-2",
                    "showId": "show-1",
                    "title": "哦",
                    "link": "https://www.xiaoyuzhoufm.com/episode/456"
                },
                {
                    "kind": "episode",
                    "id": "ext-1",
                    "isExternal": true,
                    "url": "https://www.xiaoyuzhoufm.com/episode/789",
                    "title": "External Podcast"
                }
            ]
        });
        tools::annotate_tool_output_sip_links(&mut payload);
        let items = payload["items"].as_array().unwrap();
        assert_eq!(items[0]["sipLink"], "sip://open/media/ep-1");
        assert_eq!(items[1]["sipLink"], "sip://open/media/ep-2");
        assert!(
            items[2]["sipLink"]
                .as_str()
                .unwrap()
                .starts_with("sip://preview/media?url=")
        );
    }
}
