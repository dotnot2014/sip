//! [INPUT]: wk_cookies 读取个人页和画板。social 解析外部链接。urlencoding 解码画板名。
//! [OUTPUT]: my_boards 返回待勾选的画板。target 统一公开主页、画板和 RSS 地址。large_image 提供大图。
//! [POS]: 画板读取不写库。预览与订阅共用社交 RSS 请求。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{social::SocialTarget, wk_cookies};
use anyhow::{Result, bail};
use serde_json::{Value, json};
use std::collections::HashSet;

pub(crate) fn target(parts: &[&str]) -> Option<SocialTarget> {
    let user = parts.first()?.to_ascii_lowercase();
    if user.is_empty()
        || !user.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        || matches!(
            user.as_str(),
            "pin"
                | "ideas"
                | "search"
                | "today"
                | "explore"
                | "settings"
                | "login"
                | "business"
                | "categories"
                | "shopping"
                | "videos"
                | "home"
                | "signup"
                | "boards"
                | "topics"
                | "discover"
        )
    {
        return None;
    }
    let (path, handle) = match parts {
        [_] | [_, "feed.rss"] => ("feed".to_string(), format!("@{user}")),
        [_, slug] => {
            let raw = slug.strip_suffix(".rss").unwrap_or(slug);
            let board = urlencoding::decode(raw).ok()?.to_lowercase();
            if board.is_empty()
                || board.starts_with('_')
                || board == "feed"
                || !board
                    .chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
            {
                return None;
            }
            (
                urlencoding::encode(&board).into_owned(),
                format!("@{user}/{board}"),
            )
        }
        _ => return None,
    };
    Some(SocialTarget::DirectFeed {
        url: format!("https://www.pinterest.com/{user}/{path}.rss"),
        platform: "pinterest".into(),
        handle,
    })
}

pub(crate) fn large_image(url: &str) -> String {
    url.strip_prefix("https://i.pinimg.com/236x/")
        .map(|path| format!("https://i.pinimg.com/736x/{path}"))
        .unwrap_or_else(|| url.to_owned())
}

// -- 仅桌面请求。网页会话不进入订阅客户端。 --
const PAGE: &str = include_str!("pinterest_boards.js");

fn scan(path: &str, owner: &str) -> Option<Value> {
    let script = PAGE.replace("BOARD_OWNER", &serde_json::to_string(owner).ok()?);
    let url = format!("https://www.pinterest.com/{path}");
    wk_cookies::fetch_page_via_wkwebview(&url, &script, 18_000)
}

fn account_from(page: &Value) -> Option<String> {
    let user = page["account"].as_str()?.to_ascii_lowercase();
    if user.len() > 80 || user == "me" || user.starts_with('_') {
        return None;
    }
    target(&[&user])?;
    Some(user)
}

fn board_list(account: &str, page: &Value) -> Result<Value> {
    if account_from(page).as_deref() != Some(account) || page["present"] != true {
        bail!("无法确认 Pinterest 画板列表");
    }
    let mut seen = HashSet::new();
    let mut boards = Vec::new();
    for item in page["boards"].as_array().into_iter().flatten() {
        let Some(path) = item["path"].as_str() else {
            continue;
        };
        let parts: Vec<_> = path.trim_matches('/').split('/').collect();
        let [owner, slug] = parts.as_slice() else {
            continue;
        };
        if !owner.eq_ignore_ascii_case(account) || slug.ends_with(".rss") {
            continue;
        }
        let Some(board) = target(&parts) else {
            continue;
        };
        let url = board.canonical_url();
        if seen.insert(url.clone()) {
            let title = item["title"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(slug);
            boards.push(json!({"title":title.chars().take(180).collect::<String>(), "url":url}));
        }
    }
    Ok(json!({
        "account": account, "boards": boards, "partial": page["ready"] != true,
        "hidden": page["hidden"] == true,
    }))
}

pub(crate) fn my_boards() -> Result<String> {
    let signed_in = || wk_cookies::has_pinterest_session(&wk_cookies::read_all_wk_cookies());
    if !signed_in() {
        bail!("Pinterest 登录已失效");
    }
    let account = ["me/", "", "settings/edit-profile/"]
        .into_iter()
        .find_map(|path| account_from(&scan(path, "")?))
        .ok_or_else(|| anyhow::anyhow!("无法识别 Pinterest 登录账号"))?;
    for path in [format!("{account}/_saved/"), format!("{account}/")] {
        let Some(page) = scan(&path, &account) else {
            continue;
        };
        if page["blocked"] == true || !signed_in() {
            bail!("请检查 Pinterest 登录状态");
        }
        if let Ok(mut result) = board_list(&account, &page) {
            // -- 个人主页有时只列出一部分画板，不能将它标为全量。 --
            if !path.ends_with("/_saved/") {
                result["partial"] = json!(true);
            }
            return Ok(result.to_string());
        }
    }
    bail!("画板暂时无法读取")
}

#[cfg(test)]
mod tests {
    use crate::social::{preview_social, resolve_social_target, subscribe_social};

    #[test]
    fn pinterest_boards_only_keep_distinct_owner_feeds() {
        let page = serde_json::json!({
            "account":"Joe", "present":true, "ready":false, "hidden":true, "boards":[
                {"title":"  色彩 ", "path":"/Joe/设计/"},
                {"title":"重复", "path":"/joe/%E8%AE%BE%E8%AE%A1/"},
                {"title":"另一个账号", "path":"/other/board/"},
                {"path":"/joe/_saved/"}, {"path":"/joe/feed.rss"}, {"path":"/joe/one/two/"},
                {"path":"/joe/test%2Fbad/"}, {"path":"https://example.org/joe/board/"},
                {"title":"Photography", "path":"/joe/winter/"}
            ]
        });
        let result = super::board_list("joe", &page).unwrap();
        assert_eq!(result["boards"].as_array().unwrap().len(), 2);
        assert_eq!(result["boards"][0]["title"], "色彩");
        assert_eq!(
            result["boards"][0]["url"],
            "https://www.pinterest.com/joe/%E8%AE%BE%E8%AE%A1.rss"
        );
        assert_eq!(result["partial"], true);
        assert_eq!(result["hidden"], true);
        assert!(super::board_list("other", &page).is_err());
        assert!(super::account_from(&serde_json::json!({"account":"me"})).is_none());
        assert!(super::account_from(&serde_json::json!({"account":"joe/blog"})).is_none());
    }

    #[test]
    fn pinterest_addresses_round_trip() {
        for (url, path) in [
            ("pinterest.com/Unsplash/?ref=home", "unsplash/feed.rss"),
            (
                "https://www.pinterest.com/Contemporist/Architecture/",
                "contemporist/architecture.rss",
            ),
            (
                "https://www.pinterest.com/joe/设计/",
                "joe/%E8%AE%BE%E8%AE%A1.rss",
            ),
        ] {
            let target = resolve_social_target(url).unwrap();
            assert_eq!(target.platform(), "pinterest");
            let canonical = format!("https://www.pinterest.com/{path}");
            assert_eq!(target.canonical_url(), canonical);
            assert_eq!(
                target.feed_identity(),
                resolve_social_target(&canonical).unwrap().feed_identity()
            );
        }
        for path in [
            "",
            "search/pins",
            "pin/12345",
            "ideas/art/123",
            "joe/_saved",
            "joe/a%2Fb",
        ] {
            assert!(resolve_social_target(&format!("https://pinterest.com/{path}")).is_none());
        }
        assert!(resolve_social_target("https://pinterest.com.example.org/user/").is_none());
        assert_eq!(
            super::large_image("https://i.pinimg.com/236x/a.jpg"),
            "https://i.pinimg.com/736x/a.jpg"
        );
    }

    #[test]
    #[ignore = "手动验收 Pinterest 公开源，需要联网"]
    fn pinterest_live_preview_and_subscription() {
        let dir = tempfile::tempdir().unwrap();
        let state = crate::test_state::make_test_state(dir.path());
        state.rt.block_on(async {
            let url = "https://www.pinterest.com/contemporist/architecture/";
            let preview = preview_social(&state, url, None).await.unwrap();
            assert_eq!(preview["platform"], "pinterest");
            let articles = preview["articles"].as_array().unwrap();
            assert!(!articles.is_empty());
            let first = &articles[0];
            assert!(
                first["link"]
                    .as_str()
                    .unwrap()
                    .starts_with("https://www.pinterest.com/pin/")
            );
            let meta: serde_json::Value =
                serde_json::from_str(first["socialMetaJson"].as_str().unwrap()).unwrap();
            let src = meta["images"][0].as_str().unwrap();
            assert!(src.starts_with("https://i.pinimg.com/736x/"));
            let image = state
                .http()
                .get(src)
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap();
            assert!(
                image.headers()["content-type"]
                    .to_str()
                    .unwrap()
                    .starts_with("image/")
            );
            let (feed, count) = subscribe_social(&state, url, None, None).await.unwrap();
            assert_eq!(feed.platform, "pinterest");
            assert_eq!(preview["feedUrl"], feed.url);
            assert!(count > 0);
            println!("Pinterest preview={} subscribed={count}", articles.len());
        });
    }
}
