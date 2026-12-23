//! [INPUT]: test_state 的三个临时库和合成文章，固定排序种子。
//! [OUTPUT]: 核对订阅推荐和跨媒体推荐的反馈。保留独立连载。核对短摘要转载和换批去重。
//! [POS]: 从真实 SQLite 反馈写入走到推荐结果。测试完全离线。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    recommender, rss_db::RssArticle, state::SipState, stream_ranker, test_state::make_test_state,
};
use serde_json::Value;
use std::collections::HashSet;

fn story(id: &str, source: &str, title: &str, ts: i64) -> RssArticle {
    RssArticle {
        id: id.into(),
        title: title.into(),
        origin: "personal".into(),
        source_id: source.into(),
        source_name: format!("刊物 {source}"),
        link: format!("https://news.example.org/{id}"),
        published_ts: ts,
        ..Default::default()
    }
}

const BATTERY: &str = "钠离子电池低温储能技术";

fn sample(state: &SipState) {
    let ts = chrono::Utc::now().timestamp_millis() - 600_000;
    state
        .rss_db
        .lock()
        .upsert_articles(&[
            story("original", "one", BATTERY, ts),
            story("different", "one", "唐宋诗词中的江南春景", ts),
            story("related", "two", "钠离子电池低温储能成本", ts / 1000),
            story("control", "three", "沙漠植物如何抵御干旱", ts),
        ])
        .unwrap();
}

fn choose(state: &SipState, action: &str, value: f64) {
    let response =
        recommender::record_event(state, "original", "article", "one", action, value, BATTERY)
            .unwrap();
    assert_eq!(response["ok"], true);
}

fn feed(state: &SipState) -> Vec<Value> {
    let response =
        recommender::recommend_for_you(state, 16, Some("article"), &HashSet::new(), 0).unwrap();
    response["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["isExternal"] == false)
        .cloned()
        .collect()
}

fn stream(state: &SipState) -> Vec<Value> {
    let response = stream_ranker::rank_article_stream(
        state,
        Some("article"),
        None,
        None,
        None,
        false,
        false,
        None,
        50,
        0,
        None,
        19,
    )
    .unwrap();
    response["articles"].as_array().unwrap().clone()
}

fn score(rows: &[Value], id: &str) -> f64 {
    let row = rows.iter().find(|a| a["id"] == id).unwrap_or_else(|| {
        panic!(
            "missing {id}: {:?}",
            rows.iter().map(|a| &a["id"]).collect::<Vec<_>>()
        )
    });
    row["recommendScore"]
        .as_f64()
        .or_else(|| row["score"].as_f64())
        .unwrap()
}

#[test]
fn topic_feedback_crosses_publishers_without_muting_unrelated_articles() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    sample(&state);
    let first = [stream(&state), feed(&state)];
    choose(&state, "not_interested", 1.);
    for (before, after) in first.iter().zip([stream(&state), feed(&state)]) {
        assert!(!after.iter().any(|row| row["id"] == "original"));
        assert!(score(&after, "different") >= score(before, "different") * 0.95);
        assert!(score(&after, "related") < score(before, "related") * 0.75);
        assert!(score(&after, "different") > score(&after, "related"));
    }
    choose(&state, "more_like", 1.);
    for rows in [stream(&state), feed(&state)] {
        assert!(rows.iter().any(|row| row["id"] == "original"));
        assert!(score(&rows, "related") > score(&rows, "different"));
        let related = rows.iter().find(|a| a["id"] == "related").unwrap();
        assert!(related["reasonDetail"]
            .as_str()
            .or_else(|| related["recommendReason"].as_str())
            .unwrap_or("")
            .contains("多看"));
    }
}

#[test]
fn switching_windows_is_neutral_and_source_choice_does_not_target_a_topic() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    sample(&state);
    let first = [stream(&state), feed(&state)];
    choose(&state, "open", 1.);
    choose(&state, "skip", 3.);
    for (before, after) in first.iter().zip([stream(&state), feed(&state)]) {
        assert!((score(before, "related") - score(&after, "related")).abs() < 0.02);
        assert!((score(before, "different") - score(&after, "different")).abs() < 0.02);
    }
    choose(&state, "not_interested", 2.);
    for (before, after) in first.iter().zip([stream(&state), feed(&state)]) {
        assert!(score(&after, "different") < score(before, "different") * 0.4);
        assert!(score(&after, "related") >= score(before, "related") * 0.95);
    }
}

#[test]
fn local_reading_survives_discovery_with_only_one_active_subscription() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    let ts = chrono::Utc::now().timestamp_millis();
    let titles = [
        "深海热泉附近的生物群落",
        "江南水乡的建筑结构",
        "天文望远镜与超新星爆发",
        "文学翻译的修辞策略",
        "长跑中的配速训练",
        "围棋中古典定式的演变",
        "中国民间戏曲声腔",
        "禾本科植物与气候",
    ];
    let mut rows: Vec<_> = titles
        .iter()
        .enumerate()
        .map(|(i, t)| story(&format!("local-{i}"), "only", t, ts))
        .collect();
    rows.push(story("copy", "syndication", titles[0], ts));
    state.rss_db.lock().upsert_articles(&rows).unwrap();
    let result =
        recommender::recommend_for_you(&state, 9, Some("article"), &HashSet::new(), 0).unwrap();
    let items = result["items"].as_array().unwrap();
    assert_eq!(items.len(), 9);
    assert!(items.iter().filter(|r| r["isExternal"] == false).count() >= 6);
    assert!(items.iter().filter(|r| r["title"] == titles[0]).count() <= 1);
    assert_eq!(items[0]["isExternal"], false);
}

#[test]
fn short_identical_leads_match_only_the_same_headline_and_not_a_new_issue() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    let ts = chrono::Utc::now().timestamp_millis();
    let intro = "A coastal field journal with notes from the restoration team.";
    let title = "Restoring the old tidal clock at the bay";
    let rows = [
        ("first", title, intro),
        (
            "copy",
            "Wire | Restoring the old tidal clock at the bay",
            intro,
        ),
        (
            "other",
            "Wire | A first look at the eastern floodgates",
            intro,
        ),
        (
            "next",
            "Wire | Restoring the old tidal clock at the bay, Part 2",
            intro,
        ),
        (
            "different",
            "Journal | Restoring the old tidal clock at the bay",
            "An interview with a local historian about the original design.",
        ),
    ]
    .map(|(id, headline, summary)| RssArticle {
        summary: summary.into(),
        ..story(id, id, headline, ts)
    });
    state.rss_db.lock().upsert_articles(&rows).unwrap();
    let items = feed(&state);
    let ids: HashSet<_> = items
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains("other") && ids.contains("next") && ids.contains("different"));
    assert_ne!(ids.contains("first"), ids.contains("copy"));

    let seen = HashSet::from(["first".to_owned()]);
    let next = recommender::recommend_for_you(&state, 12, Some("article"), &seen, 1).unwrap();
    assert!(!next["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["id"] == "copy"));
}

#[test]
fn numbered_installments_with_the_same_intro_survive_syndication_filter() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    let ts = chrono::Utc::now().timestamp_millis();
    let series = [
        ("wet-one", "湿地保护与河口修复观察日记第1篇"),
        ("wet-two", "湿地保护与河口修复观察日记第2篇"),
        ("wet-copy", "读本｜湿地保护与河口修复观察日记第1篇"),
        ("field-a", "Birdwatching field journal, Part 3"),
        ("field-b", "Birdwatching field journal, Part 4"),
    ];
    let rows = series.map(|(id, title)| RssArticle {
        summary: "一线记录与研究方法。湿地保护与河口修复，比较过去十年的变化及可能的影响。".into(),
        ..story(id, "one", title, ts)
    });
    state.rss_db.lock().upsert_articles(&rows).unwrap();
    let local = feed(&state);
    let ids: HashSet<_> = local
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    assert!(ids.contains("wet-two") && ids.contains("field-a") && ids.contains("field-b"));
    assert_ne!(ids.contains("wet-one"), ids.contains("wet-copy"));
}

#[test]
fn liked_story_does_not_repeat_across_batches_or_hide_other_topics() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    let ts = chrono::Utc::now().timestamp_millis();
    let anchor = "城市切面｜青禾河石桥因桥脚沉降临时封闭";
    let bulletin = "青禾河石桥的桥脚出现沉降。六月十七日，市政部门封闭行人通道，测绘人员在北岸安装观测点，行人请改走南堤。";
    let reports = [
        (anchor, bulletin),
        ("本地新闻｜青禾河石桥桥脚沉降，行人改走南堤", bulletin),
        ("青禾河石桥停止通行：桥脚沉降引发新一轮测绘", bulletin),
        (
            "青禾河石桥桥脚沉降，北岸架设观测点",
            "市政部门六月十七日封闭青禾河石桥行人通道。测绘人员在北岸安装观测点，跟踪桥脚沉降的变化。行人请改走南堤。",
        ),
        (anchor, ""),
    ];
    let mut rows: Vec<_> = reports
        .iter()
        .enumerate()
        .map(|(i, (title, summary))| RssArticle {
            summary: (*summary).into(),
            ..story(&format!("report-{i}"), &format!("outlet-{i}"), title, ts)
        })
        .collect();

    // 同一栏目和页脚下的不同报道都应保留。
    let series = [
        (
            "related",
            "城市切面｜雨后复查三座石桥的桥脚沉降记录",
            "新港石桥、兴安石桥与铜陵石桥分设水位标尺。三年的雷达数据揭示了桥脚沉降速度随抽水季节改变的规律。",
        ),
        (
            "cinema",
            "城市切面｜保留潮信电影院的石阶与水磨石",
            "工人将松动的石阶逐块编号，先修好排水沟，再铺回售票厅的蓝灰色水磨石。",
        ),
        (
            "station",
            "城市切面｜老电车站的风塔怎样降温",
            "从旧工厂调来的风塔利用压差换气。叶轮转动后，候车区顶部和台阶的温差下降了四度。",
        ),
        (
            "print",
            "城市切面｜木版年画的靛蓝为什么容易褪色",
            "纸本修复师用三种照明记录印层的颜色差异，通过纤维样本判断作坊改用粗棉纸的年份。",
        ),
    ];
    let footer = "订阅城市切面周报，每周与街道居民合作记录公共空间的发展历程。欢迎在通讯主页查阅原始访谈及图片资料，查找往期报道请登录城市档案馆。";
    rows.extend(series.iter().map(|(id, title, intro)| RssArticle {
        summary: format!("{intro} {footer}"),
        ..story(id, "series", title, ts)
    }));
    rows.push(story(
        "astronomy",
        "observatory",
        "深空望远镜寻找系外行星",
        ts,
    ));
    state.rss_db.lock().upsert_articles(&rows).unwrap();
    recommender::record_event(
        &state,
        "report-0",
        "article",
        "outlet-0",
        "more_like",
        1.,
        anchor,
    )
    .unwrap();

    let first =
        recommender::recommend_for_you(&state, 6, Some("article"), &HashSet::new(), 8).unwrap();
    let first = first["items"].as_array().unwrap();
    let seen: HashSet<_> = first
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect();
    let selected_report: Vec<_> = seen.iter().filter(|id| id.starts_with("report-")).collect();
    assert_eq!(selected_report.len(), 1, "{seen:?}");
    assert_ne!(
        selected_report[0], "report-4",
        "retain the copy with an actual summary"
    );
    assert!(seen.contains("related"), "{seen:?}");
    assert!(first.iter().any(|item| item["serendipity"] == true));
    state
        .rss_db
        .lock()
        .set_read(selected_report[0], true)
        .unwrap();

    let second = recommender::recommend_for_you(&state, 6, Some("article"), &seen, 9).unwrap();
    assert_eq!(second["cycled"], false);
    let next: HashSet<_> = second["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect();
    assert!(next.is_disjoint(&seen));
    assert!(next.iter().all(|id| !id.starts_with("report-")));
    for (id, _, _) in series {
        assert!(seen.contains(id) || next.contains(id), "missing {id}");
    }
}

#[test]
fn bookmarked_read_story_explains_a_followup_without_repeating_itself() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    sample(&state);
    state.rss_db.lock().set_read("original", true).unwrap();
    let before = stream(&state);
    state.set_article_bookmark("original", true).unwrap();
    assert!(score(&stream(&state), "related") > score(&before, "related"));
    let after = feed(&state);
    assert!(!after.iter().any(|a| a["id"] == "original"));
    assert!(after
        .iter()
        .any(|a| a["id"] == "related" && a["reasonDetail"].as_str().unwrap().contains(BATTERY)));
    state.set_article_bookmark("original", false).unwrap();
    assert!((score(&stream(&state), "related") - score(&before, "related")).abs() < 0.01);
    assert!(!feed(&state).iter().any(|a| a["reasonTag"] == "延伸阅读"));
}

#[test]
fn previously_unplayed_episodes_are_eligible_but_finished_episodes_are_not() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    state.subcast.db.lock().execute_batch(
        "INSERT INTO shows(id, kind, title, feed_url) VALUES ('fresh','podcast','岛屿电台','test:fresh');
        INSERT INTO episodes(id, show_id, guid, title, published, progress, duration, watched_override) VALUES
        ('brand-new', 'fresh', 'a', '后院观鸟的方法', 1750000000000, 0, 600, NULL),
        ('complete', 'fresh', 'b', '已播完', 1750000000, 599, 600, NULL),
        ('manual', 'fresh', 'c', '标记未听', 1750000000, 599, 600, 'unseen'),
        ('hidden', 'fresh', 'd', '标记已听', 1750000000, 0, 600, 'done');
        INSERT INTO transcripts(episode_id,source,language,segments,created_at)
        VALUES('manual','test','en','[]',1750000000);"
    ).unwrap();
    let result =
        recommender::recommend_for_you(&state, 12, Some("media"), &HashSet::new(), 0).unwrap();
    let rows: Vec<_> = result["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|it| it["isExternal"] == false)
        .collect();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|it| it["publishedTs"] == 1750000000000_i64));
    assert!(rows.iter().any(|it| it["id"] == "brand-new"));
    assert!(rows.iter().any(|it| it["id"] == "manual"
        && it["hasTranslation"] == false
        && it["reasonTag"] == "已有字幕"));
}

#[test]
fn vocabulary_and_avoided_concepts_never_become_positive_interests() {
    let (positive, negative) = crate::reading_profile::parse_memory_vectors(
        "## 关注领域\n文学\n## 不想看\n人工智能大模型\n## 翻译与生词偏好\nRust 术语保留原文\n",
    );
    assert!(negative.contains_key("concept:llm"));
    assert!(!positive.contains_key("concept:llm"));
    assert!(!positive.contains_key("rust"));
    assert!(positive.contains_key("文学"));
}
