//! [INPUT]: 限时选读、临时文章、订阅解析器和模拟播放进度。
//! [OUTPUT]: 验证同名文章、原句主题、少推和时间边界。核对续读和试读的先后。
//! [POS]: 只测候选内的选读与用时。跨请求的去重和重排由 tests.rs 验证。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use serde_json::json;
fn article(body: &str) -> RssArticle {
    RssArticle {
        content_html: Some(body.to_string()),
        ..Default::default()
    }
}

fn item(id: &str, kind: &str, source: &str) -> Value {
    json!({"id":id,"title":id,"kind":kind,"sourceId":source,"sourceName":source,"reasonDetail":"延续你的收藏","summary":"<p>来自正文</p>"})
}
#[test]
fn rank_first_then_vary_source_without_starving_one_format() {
    let first = item("bookmarked", "article", "one");
    let second = item("same-source", "article", "one");
    let other = item("different", "article", "two");
    let external = json!({"id":"news","kind":"article","title":"news","sourceId":"n","sourceName":"n","actionUrl":"https://example.org","isExternal":true});
    let cards = select(
        &[first.clone(), second, other, external],
        2,
        None,
        &HashSet::new(),
        |_| panic!("unexpected article read"),
        ("", ""),
    );
    assert_eq!(cards[0].id, "bookmarked");
    assert_eq!(cards[1].id, "different");
    assert_eq!(cards[0].summary, "来自正文");
    assert!(fallback(&cards[..1]).contains("延续你的收藏"));
    assert!(!fallback(&cards[..1]).contains("两条"));
    assert!(
        select(
            &[first],
            2,
            None,
            &HashSet::from(["bookmarked".into()]),
            |_| None,
            ("", ""),
        )
        .is_empty()
    );
}
#[test]
fn respects_a_real_time_budget_and_does_not_infer_from_an_excerpt() {
    for q in [
        "只有五分钟",
        "我有5分鐘",
        "5 分だけ",
        "five minutes",
        "5 mins",
    ] {
        assert_eq!(time_budget(q), Some(5));
    }
    assert_eq!(time_budget("推荐一篇有关时间的文献"), None);
    let long = item("long", "article", "journal");
    let mut audio = item("episode", "media", "lab");
    audio["durationSec"] = json!(1800);
    audio["progress"] = json!(0.9);
    let short = item("short", "article", "blog");
    let select_for = |options: &[Value]| {
        select(
            options,
            1,
            Some(5),
            &HashSet::new(),
            |id| match id {
                "long" => Some(article(&"这里是很长的文章。".repeat(600))),
                "short" => Some(article(&"这是一段话。".repeat(45))),
                _ => None,
            },
            ("", ""),
        )
    };
    let picks = select_for(&[long.clone(), audio, short.clone()]);
    assert_eq!(picks[0].id, "episode");
    assert_eq!(picks[0].estimated_minutes, Some(3));
    let picks = select_for(&[long.clone(), short]);
    assert_eq!(picks[0].id, "short");
    assert!(!picks[0].sample_only);
    let picks = select_for(&[long, item("no-body", "article", "feed")]);
    assert!(picks[0].sample_only);
}

#[test]
fn timed_pick_finds_a_unique_topic_passage_below_the_opening() {
    let title = "河流生态与田野观察记录";
    let quote = "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。";
    let opening: String = (1..=19)
        .map(|i| format!("<p>第{i}组先观察了下午的日常变化，再整理三种现象的数量和差异。</p>"))
        .collect();
    let mut options: Vec<_> = ["title", "code", "repeat", "link", "figure", "deep"]
        .into_iter()
        .map(|id| {
            let mut candidate = item(id, "article", "notes");
            candidate["title"] = json!(title);
            candidate
        })
        .collect();
    let load = |id: &str| {
        let suffix = match id {
            "title" => format!("<h2>{quote}</h2>"),
            "code" => format!("<pre><code>{quote}</code></pre>"),
            "repeat" => format!("<p>{quote}</p><p>{quote}</p>"),
            "link" => "<p>原始数据表需要下载，可<a href=\"https://fixture.invalid/河流生态\">点击表名</a>查看完整的记录和说明。</p>".into(),
            "figure" => format!("<p>{quote}</p><figure><figcaption>{quote}</figcaption></figure>"),
            "deep" => format!("<p>{}</p>", quote.replace("河流", "<strong>河流</strong>")),
            _ => return None,
        };
        Some(RssArticle {
            title: title.into(),
            ..article(&format!("{opening}{suffix}"))
        })
    };
    for _ in 0..options.len() {
        let pick = select(
            &options,
            1,
            Some(5),
            &HashSet::new(),
            load,
            ("- 河流生态", ""),
        )
        .remove(0);
        assert_eq!(pick.id, "deep");
        assert_eq!(pick.estimated_minutes, Some(2));
        assert_eq!(pick.start_quote.as_deref(), Some(quote));
        assert!(!pick.sample_only);
        options.rotate_left(1);
    }
    let reads = std::cell::Cell::new(0);
    let unpersonalized = select(
        &options,
        1,
        Some(5),
        &HashSet::new(),
        |id| {
            reads.set(reads.get() + 1);
            load(id)
        },
        ("", ""),
    );
    assert_eq!(unpersonalized[0].id, "title");
    assert_eq!(reads.get(), 1);
}

#[test]
fn timed_pick_respects_avoidance_and_direct_intent_within_the_budget() {
    let neutral =
        "<p>附近的居民一起记录了这起罕见的天气变化，并把当时看到的迹象写在纸上。</p>".repeat(8);
    let related = format!("{neutral}<p>河流生态受水位变化影响，水鸟选择了不同的地方停留。</p>");
    let mixed = format!("{related}<p>投机宣传的措辞反复强调短期回报，忽略了居民的调查记录。</p>");
    let load = |id: &str| match id {
        "plain" => Some(article(&neutral)),
        "related" => Some(article(&related)),
        "mixed" => Some(RssArticle {
            is_bookmarked: true,
            ..article(&mixed)
        }),
        "saved" => Some(RssArticle {
            is_bookmarked: true,
            ..article(&neutral)
        }),
        "long" => Some(article(&related.repeat(20))),
        "no-body" => None,
        _ => panic!("不应查找非文章正文"),
    };
    let pick = |options: &[Value]| {
        select(
            options,
            1,
            Some(5),
            &HashSet::new(),
            load,
            ("- 河流生态", "- 投机宣传"),
        )
        .remove(0)
    };
    let plain = item("plain", "article", "field");
    let topical = item("related", "article", "field");
    let saved = item("saved", "article", "field");
    let mut avoided = item("mixed", "article", "field");
    avoided["progress"] = json!(0.4);
    assert_eq!(pick(&[avoided.clone(), plain.clone()]).id, "plain");
    assert_eq!(pick(&[avoided, topical.clone()]).id, "related");
    assert_eq!(pick(&[topical.clone(), saved.clone()]).id, "saved");

    let mut resume = item("episode", "media", "podcasts");
    resume["durationSec"] = json!(600);
    resume["progress"] = json!(0.75);
    assert_eq!(pick(&[topical, saved, resume]).id, "episode");
    let mut incomplete = item("no-body", "article", "field");
    incomplete["summary"] = json!("");
    let result = pick(&[item("long", "article", "field"), incomplete, plain]);
    assert_eq!(result.id, "plain");
    assert!(!result.sample_only);
}

#[test]
fn trial_prefers_a_readable_passage_over_a_book_format_without_losing_a_resume_point() {
    let quote = "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。";
    let body = format!("<p>{quote}</p>{}", "<p>这里是很长的文章。</p>".repeat(600));
    let mut shelf = item("starter", "book", "library");
    shelf["summary"] = json!("作者 · EPUB 格式电子书，随时沉浸精读");
    shelf["reasonCode"] = json!("shelf");
    let mut long = item("field", "article", "journal");
    long["summary"] = json!("");
    let pick = |items: &[Value], seen: &[&str]| {
        select(
            items,
            1,
            Some(5),
            &seen.iter().map(|s| s.to_string()).collect(),
            |id| match id {
                "field" => Some(article(&body)),
                "other" => Some(article(&body.replace(
                    quote,
                    "在谷仓温度一样的条件下，两种酵母的发酵时间仍然不同。",
                ))),
                "short" => Some(article(&"这是一段话。".repeat(45))),
                _ => panic!("不应查询非文章正文"),
            },
            ("- 河流生态", ""),
        )
        .remove(0)
    };
    for pair in [[shelf.clone(), long.clone()], [long.clone(), shelf.clone()]] {
        let first = pick(&pair, &[]);
        assert_eq!(first.start_quote.as_deref(), Some(quote));
        assert!(first.sample_only);
        assert_eq!(pick(&pair, &["field"]).id, "starter");
    }
    let unrelated = item("other", "article", "bread");
    let matched = pick(&[unrelated, long.clone()], &[]);
    assert_eq!(matched.id, "field");
    assert_eq!(quote_topic(&matched, "- 河流生态"), Some("河流生态"));
    let mut short = item("short", "article", "notes");
    short["title"] = long["title"].clone();
    let complete = pick(&[long.clone(), short], &[]);
    assert_eq!(complete.id, "short");
    assert!(!complete.sample_only);
    shelf["progress"] = json!(0.45);
    assert_eq!(pick(&[shelf.clone(), long.clone()], &[]).id, "starter");
    shelf["progress"] = json!(0.0);
    shelf["reasonCode"] = json!("liked");
    assert_eq!(pick(&[shelf, long], &[]).id, "starter");
}

#[test]
fn an_avoided_long_read_loses_to_a_neutral_sample() {
    let body = "<p>这里是很长的文章。</p>".repeat(600);
    let picked = select(
        &[item("quiet", "article", "a"), item("other", "article", "b")],
        1,
        Some(5),
        &HashSet::new(),
        |id| {
            let lead = if id == "quiet" {
                "河流生态没有大家想象的那么稳定，过度宣传容易引起误解。"
            } else {
                "比较附近的三张照片，草地附近的树叶已经明显变黄了。"
            };
            Some(article(&format!("<p>{lead}</p>{body}")))
        },
        ("- 河流生态", "- 过度宣传"),
    );
    assert_eq!(picked[0].id, "other");
    assert!(picked[0].sample_only);
}

#[test]
fn exact_five_minutes_left_is_not_rounded_up_to_six() {
    let mut episode = to_card(&item("episode", "media", "lab")).unwrap();
    episode.duration_sec = Some(3600);
    episode.progress = 3300.0 / 3600.0;
    assert_eq!(active_minutes(&episode, None), Some(5));
    episode.progress = 3299.0 / 3600.0;
    assert_eq!(active_minutes(&episode, None), Some(6));
}

#[test]
fn feed_description_is_a_sample_until_the_full_article_is_available() {
    // 走真实订阅解析。未提供正文时，description 也会出现在 content_html 中。
    let xml = r#"<rss version="2.0"><channel><title>Field notes</title>
        <item><title>River restoration</title><link>https://example.org/river</link>
        <description>A river restored after decades of damage is slowly bringing back native plants.</description>
        </item></channel></rss>"#;
    let (_, _, articles) =
        crate::rss_api::parse_feed_xml("field", "https://example.org/rss", "Field notes", xml)
            .unwrap();
    let article = &articles[0];
    let mut teaser = item(&article.id, "article", "field");
    teaser["url"] = json!(article.link);
    teaser["summary"] = json!(article.summary);
    assert_eq!(
        article.content_html.as_deref(),
        Some(article.summary.as_str())
    );
    let pick = |body: &str| {
        select(
            std::slice::from_ref(&teaser),
            1,
            Some(5),
            &HashSet::new(),
            |_| {
                Some(RssArticle {
                    content_html: Some(body.to_string()),
                    ..Default::default()
                })
            },
            ("", ""),
        )
        .remove(0)
    };
    let mut local = to_card(&teaser).unwrap();
    local.id = "obsdoc:short".to_string();
    assert_eq!(
        active_minutes(&local, article.content_html.as_deref()),
        Some(1)
    );
    let sample = pick(article.content_html.as_deref().unwrap());
    assert!(sample.sample_only);
    assert_eq!(sample.estimated_minutes, None);
    let paragraph = "河流周围的植物群落发生了改变。".repeat(20);
    for tail in ["…", "继续阅读", "Read more →", "View full article"] {
        let sample = pick(&format!("<p>{paragraph}</p><a>{tail}</a>"));
        assert!(sample.sample_only);
        assert_eq!(sample.estimated_minutes, None);
    }
    let complete = pick(&format!("<p>{paragraph}</p>"));
    assert!(!complete.sample_only);
    assert_eq!(complete.estimated_minutes, Some(1));
}
