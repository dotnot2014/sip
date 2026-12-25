//! [INPUT]: 下一步选编、临时本机三库与合成的剪藏和阅读动作。
//! [OUTPUT]: 复验中文分词边界、初次喜欢前后的剪藏理由、跨语言理由原词、原句偏好、本地日历、主题排序、单条反馈和复习间隔。验证指定划线、短句、失效编号、抽题与回跳。
//! [POS]: next_step 的离线回归。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use crate::test_state::make_test_state;

#[test]
fn yesterday_is_a_local_date_not_a_full_day_of_elapsed_time() {
    use chrono::{Local, TimeZone};
    let time = |d, h, m| {
        Local
            .with_ymd_and_hms(2026, 12, d, h, m, 0)
            .single()
            .unwrap()
            .timestamp_millis()
    };
    let now = time(22, 9, 0);
    let at = time(21, 23, 50);
    assert_eq!(
        AssistantNextStep::new("highlight_review", "highlight", "h", "阅读", at, now)
            .reason_days_ago,
        1
    );
    assert_eq!(days_elapsed(now, at), 0);
    assert_eq!(calendar_days_ago(now, time(22, 0, 1)), 0);
    assert_eq!(calendar_days_ago(now, 0), 0);
}

#[test]
fn next_step_returns_none_on_empty_library_without_fabricating() {
    let dir = tempfile::tempdir().unwrap();
    let state = make_test_state(dir.path());
    let now = chrono::Utc::now().timestamp_millis();
    assert!(compute_next_step(&state, now).is_none());
}

#[test]
fn next_step_ranks_real_signals_supports_recall_and_persists_snooze_skip_and_feedback() -> Result<()>
{
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let now = chrono::Utc::now().timestamp_millis();

    // 到期生词保留自己的复习日程。
    subcast_core::vocab::mutate_book(&state.subcast, |book| {
        book.words.insert(
            "w1".to_string(),
            subcast_core::vocab::Word {
                id: "w1".to_string(),
                word: "serendipity".to_string(),
                ipa: "/ˌserənˈdɪpəti/".to_string(),
                meaning: "意外发现珍宝的运气".to_string(),
                ctx: None,
                tag: String::new(),
                sentence: "Reading widely invites serendipity into daily thinking.".to_string(),
                sentence_zh: Some("广泛阅读会给日常思考带来意外之喜。".to_string()),
                episode_id: String::new(),
                episode_title: String::new(),
                show_title: Some("Sample Podcast".to_string()),
                start: 0.0,
                end: 0.0,
                added: now - 3 * 86_400_000,
                contexts: Vec::new(),
                source_url: None,
                forms: Vec::new(),
                familiarity: 0,
                card: subcast_core::vocab::SavedCard {
                    due: now - 60_000,
                    stability: 2.0,
                    difficulty: 5.0,
                    scheduled_days: 2,
                    learning_steps: 0,
                    reps: 1,
                    lapses: 0,
                    state: 2,
                    last_review: Some(now - 2 * 86_400_000),
                },
            },
        );
        Ok(())
    })?;

    // 未剪藏的网页划线有真实原址。
    state
        .rss_db
        .lock()
        .insert_highlight(&crate::rss_db::HighlightItem {
            id: "hl-1".to_string(),
            source_kind: "article".to_string(),
            source_id: "art-1".to_string(),
            source_title: "Systems Thinking".to_string(),
            source_author: "Meadows".to_string(),
            source_url: "https://example.com/systems".to_string(),
            quote_orig: "Feedback loops govern how complex systems evolve over time.".to_string(),
            quote_zh: "反馈回路决定了复杂系统如何随时间演化。".to_string(),
            note: "想一下产品增长里的正负反馈".to_string(),
            time_label: String::new(),
            timestamp_sec: None,
            created_at: now - 5 * 86_400_000,
            color: "amber".to_string(),
            tags: Vec::new(),
            anchor_json: String::new(),
            position_order: 0.0,
            external_id: String::new(),
            color_updated_at: 0,
        })?;

    // 在读进度可用作候选。
    state
        .book_db
        .lock()
        .upsert_book(&crate::book_db::BookItem {
            id: "bk-1".to_string(),
            file_path: "/tmp/ddia.epub".to_string(),
            file_name: "ddia.epub".to_string(),
            format: "epub".to_string(),
            file_size: 1024,
            file_hash: "hash-ddia".to_string(),
            title: "Designing Data-Intensive Applications".to_string(),
            author: "Martin Kleppmann".to_string(),
            language: "en".to_string(),
            cover_path: None,
            status: "reading".to_string(),
            progress_fraction: 0.38,
            last_cfi: String::new(),
            last_page: 120,
            total_pages: 320,
            current_chapter: "Chapter 5: Replication".to_string(),
            reading_seconds: 1800,
            is_starter: false,
            starter_id: None,
            linked_only: false,
            source_tag: String::new(),
            added_at: now - 10 * 86_400_000,
            last_read_at: now - 86_400_000,
            highlight_count: 2,
            description: String::new(),
            tags: String::new(),
            publisher: String::new(),
            isbn: String::new(),
            rating: 0.0,
            audio_path: String::new(),
            sync_status: String::new(),
            remote_path: String::new(),
            meta_updated_at: 0,
            serial_meta: None,
        })?;

    // 先展示到期生词。
    let s1 = compute_next_step(&state, now).expect("expected due vocab");
    assert_eq!(s1.signal_kind, "due_vocab");
    assert_eq!(s1.mode, "review");
    assert_eq!(s1.title, "serendipity");
    assert!(
        s1.recall_answer
            .as_deref()
            .unwrap_or("")
            .contains("意外发现珍宝")
    );

    // 标记想起来了。卡片休息四天，生词熟悉度和复习日程保持原值。
    let res = record_next_step_action(&state, &json!({ "key": s1.key, "action": "recalled" }))?;
    assert_eq!(res["nextStep"]["signalKind"], "highlight_review");
    assert_eq!(res["nextStep"]["mode"], "review");
    assert_eq!(res["nextStep"]["revisitKind"], "web");
    assert_eq!(res["nextStep"]["revisitId"], "https://example.com/systems");
    assert!(res["nextStep"].get("sourceExcerpt").is_none());
    let book = subcast_core::vocab::load_book(&state.subcast)?;
    assert_eq!(book.words["w1"].familiarity, 0);
    assert_eq!(book.words["w1"].card.due, now - 60_000);
    assert!(
        state
            .rss_read()
            .list_recent_behavior_events(7, 20)?
            .is_empty()
    );
    let prompt = res["nextStep"]["recallPrompt"].as_str().unwrap_or("");
    assert!(!prompt.contains("Feedback loops govern"));
    assert!(prompt.contains("正负反馈"));
    assert!(
        res["nextStep"]["recallAnswer"]
            .as_str()
            .unwrap_or("")
            .contains("Feedback loops govern")
    );

    // 划线反馈使用划线编号。
    let hl_key = res["nextStep"]["key"].as_str().unwrap().to_string();
    let res2 = record_next_step_action(
        &state,
        &json!({
            "key": hl_key,
            "action": "not_interested",
            "targetKind": "article",
            "targetId": "art-1",
            "sourceId": "src-1",
            "title": "Systems Thinking",
        }),
    )?;
    assert_eq!(res2["nextStep"]["signalKind"], "unfinished_book");
    assert_eq!(res2["nextStep"]["reasonCount"], 38);

    // 换掉仅余的书本后暂时没有候选。
    let bk_key = res2["nextStep"]["key"].as_str().unwrap().to_string();
    let res3 = record_next_step_action(
        &state,
        &json!({ "key": bk_key, "action": "skip", "targetKind": "book", "targetId": "bk-1" }),
    )?;
    assert!(res3["nextStep"].is_null());

    let events = state.rss_db.lock().list_recent_behavior_events(7, 20)?;
    assert!(events.iter().any(|e| e.event_type == "not_interested"
        && e.item_kind == "highlight"
        && e.item_id == "hl-1"));

    // 重载仍遵循每条内容各自的偏好。
    let persisted = load_next_step_state(&state.data_dir, now);
    assert!((now + 4 * DAY..now + 4 * DAY + 60_000).contains(&persisted.snoozed_until["vocab:w1"]));
    assert!(persisted.snoozed_until.contains_key("book:bk-1"));
    assert!(persisted.dismissed_keys.contains("highlight:hl-1"));

    Ok(())
}

fn clip(id: &str, title: &str, at: i64) -> RssArticle {
    RssArticle {
        id: id.into(),
        source_id: "same-local-vault".into(),
        source_name: "网页剪藏".into(),
        origin: "obsidian".into(),
        title: title.into(),
        link: format!("https://example.com/{id}"),
        published_ts: at,
        ..Default::default()
    }
}

#[test]
fn next_step_keeps_other_clips_from_same_vault() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let now = chrono::Utc::now().timestamp_millis();
    let first = clip("bread", "Sourdough starter fermentation", now);
    let mut second = clip("water", "River restoration ecology", now - DAY);
    second.content_html = Some("<p>Plant native reeds.</p><script>private()</script>".into());
    state.rss_db.lock().upsert_articles(&[first, second])?;

    assert_eq!(get_next_step(&state)?["nextStep"]["key"], "article:bread");
    let changed = record_next_step_action(
        &state,
        &json!({"key": "clipping:bread", "action": "not_interested", "sourceId": "same-local-vault", "title": "Sourdough starter fermentation"}),
    )?;
    assert_eq!(changed["nextStep"]["key"], "article:water");
    assert_eq!(changed["nextStep"]["sourceExcerpt"], "Plant native reeds.");
    assert_eq!(get_next_step(&state)?["nextStep"]["key"], "article:water");
    assert!(load_next_step_state(dir.path(), now).suppresses("article:bread"));
    assert!(
        !ReadingProfile::load(&state, &[], now)
            .muted_sources
            .contains("same-local-vault")
    );
    Ok(())
}

#[test]
fn ranking_bigrams_stay_internal_but_a_readers_own_short_topic_survives() {
    let mut step = AssistantNextStep::new("recent_clipping", "article", "a", "湿地观察笔记", 1, 1);
    step.reason_code = "recent_learning_topic".into();
    step.reason_detail = Some("察笔".into());
    let feedback = super::super::feedback_topics::FeedbackTopics::default();
    explain_article_topic(&mut step, "", &feedback);
    assert!(step.reason_detail.is_none());
    explain_article_topic(&mut step, "- 湿地", &feedback);
    assert_eq!(step.reason_detail.as_deref(), Some("湿地"));
}

#[test]
fn preference_follows_the_shown_passage_even_when_headlines_match() -> Result<()> {
    for (quote, preferred) in [
        ("Migrating shorebirds depend on coastal wetlands.", "birds"),
        ("Sourdough starters depend on wild yeast.", "bread"),
    ] {
        let dir = tempfile::tempdir()?;
        let state = make_test_state(dir.path());
        let now = chrono::Utc::now().timestamp_millis();
        let mut shown = clip("daily", "Notebook", now);
        shown.content_html = Some(quote.into());
        let mut birds = clip("birds", "Notebook", now - DAY);
        birds.summary = "Coastal wetlands shelter migrating shorebirds.".into();
        birds.content_html = Some(birds.summary.clone());
        let mut bread = clip("bread", "Notebook", now - 2 * DAY);
        bread.summary = "Wild yeast in sourdough starters.".into();
        bread.content_html = Some(bread.summary.clone());
        state
            .rss_db
            .lock()
            .upsert_articles(&[shown, birds, bread])?;
        let step = get_next_step(&state)?["nextStep"].clone();
        assert_eq!(step["key"], "article:daily");
        assert_eq!(step["startQuote"], quote);
        let liked = record_next_step_action(
            &state,
            &json!({
                "key": step["key"], "action": "more_like", "title": step["title"],
                "sourceId": step["sourceId"], "startQuote": step["startQuote"],
            }),
        )?;
        assert_eq!(liked["nextStep"], step);
        assert_eq!(get_next_step(&state)?["nextStep"], step);
        let next =
            record_next_step_action(&state, &json!({"key":"article:daily", "action":"skip"}))?;
        assert_eq!(next["nextStep"]["targetId"], preferred);
        assert_eq!(next["nextStep"]["reasonCode"], "liked_passage");
        assert_eq!(
            next["nextStep"]["reasonDetail"],
            if preferred == "birds" {
                "Coastal wetlands"
            } else {
                "Wild yeast"
            }
        );
        let events = state.rss_read().list_recent_behavior_events(1, 10)?;
        assert_eq!(events.len(), 1);
        assert!(events[0].meta_text.contains(quote));
        let titles = HashMap::from([("daily".into(), ("source".into(), "Notebook".into()))]);
        let recent = recent_interest(&events, &titles, now);
        assert!(recent.contains_key(if preferred == "birds" {
            "wetlands"
        } else {
            "yeast"
        }));
    }
    Ok(())
}

#[test]
fn next_step_uses_recent_interest_then_rotates_after_the_hold() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let now = chrono::Utc::now().timestamp_millis();
    let new = clip("recent", "Sourdough starter fermentation", now);
    let related = clip(
        "related",
        "River restoration ecology",
        (now - 3 * DAY) / 1000,
    );
    state.rss_db.lock().upsert_articles(&[new, related])?;
    state.rss_db.lock().record_behavior_event(
        "read-river",
        "article",
        "other",
        "complete",
        1.0,
        "River restoration ecology",
    )?;
    let first = get_next_step(&state)?;
    assert_eq!(first["nextStep"]["key"], "article:related");
    assert_eq!(first["nextStep"]["reasonCode"], "recent_learning_topic");
    assert_eq!(first["nextStep"]["reasonDetail"], "ecology");
    let day = now + DAY;
    let current =
        AssistantNextStep::new("recent_clipping", "article", "related", "Rivers", now, now);
    let other = AssistantNextStep::new("recent_clipping", "article", "recent", "Bread", now, now);
    let preferences = load_next_step_state(dir.path(), now + 60_000);
    assert_eq!(preferences.shown.last().unwrap().key, "article:related");
    let rank = |at| Ranking {
        now: at,
        preferences: &preferences,
        profile: ReadingProfile::default(),
        recent: HashMap::new(),
        pushed: HashSet::new(),
        ranked: vec![(87.0, current.clone()), (83.0, other.clone())],
    };
    assert_eq!(rank(now + 60_000).choose().unwrap().key, "article:related");
    assert_eq!(rank(day).choose().unwrap().key, "article:recent");
    Ok(())
}

#[test]
fn next_step_explains_matches_with_current_bookmark_title() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let now = chrono::Utc::now().timestamp_millis();
    let bookmark = clip("saved", "River restoration case studies", now - 2 * DAY);
    let related = clip("related", "River restoration ecology", now - DAY);
    let new = clip("recent", "Sourdough starter fermentation", now);
    {
        let mut db = state.rss_db.lock();
        db.upsert_articles(&[bookmark, related, new])?;
        db.set_bookmark("saved", true)?;
        db.set_read("saved", true)?;
    }
    let with_bookmark = compute_next_step(&state, now).unwrap();
    assert_eq!(with_bookmark.key, "article:related");
    assert_eq!(with_bookmark.reason_code, "related_saved");
    assert_eq!(
        with_bookmark.reason_detail.as_deref(),
        Some("River restoration case studies")
    );

    state.rss_db.lock().set_bookmark("saved", false)?;
    assert_eq!(
        compute_next_step(&state, now).unwrap().key,
        "article:recent"
    );
    Ok(())
}

#[test]
fn preference_editor_updates_held_step_and_local_picks_after_real_reading() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let now = chrono::Utc::now().timestamp_millis();
    let saved = clip("saved", "Sourdough starter fermentation", now - DAY);
    let old = clip("bread", "Sourdough fermentation techniques", now);
    let new = clip("water", "River restoration ecology", now - HOUR);
    {
        let mut db = state.rss_db.lock();
        db.upsert_articles(&[saved, old, new])?;
        db.set_bookmark("saved", true)?;
        db.set_read("saved", true)?;
        db.record_behavior_event("saved", "article", "same-local-vault", "complete", 1., "")?;
    }
    let pick = || super::super::picks::recommend(&state, &[], "article", 1, None, 0).remove(0);
    let initial = get_next_step(&state)?;
    assert_eq!(initial["nextStep"]["targetId"], "bread");
    assert_eq!(initial["nextStep"]["reasonCode"], "related_saved");
    let card = pick();
    assert_eq!(card.id, "bread");
    assert_eq!(card.reason_code.as_deref(), Some("related_saved"));
    assert_eq!(
        card.reason_subject.as_deref(),
        Some("Sourdough starter fermentation")
    );
    assert!(
        card.reason_detail
            .contains("Sourdough starter fermentation")
    );

    // 使用偏好编辑器实际写入的标题。不能因八小时内已经展示过旧卡而忽略新偏好。
    let memory = "## 关注领域\n- River restoration ecology\n\n## 不想看 / 降权方向\n- Sourdough fermentation";
    let updated = super::super::update_config(&state, &json!({"memoryMarkdown": memory}))?;
    let card = pick();
    assert_eq!(card.id, "water");
    assert_eq!(card.reason_code.as_deref(), Some("interest"));
    assert_eq!(
        card.reason_subject.as_deref(),
        Some("River restoration ecology")
    );
    assert!(card.reason_detail.contains("关注领域"));
    assert_eq!(updated["nextStep"]["targetId"], "water");
    assert_eq!(updated["nextStep"]["reasonCode"], "recent_learning_topic");
    assert_eq!(
        updated["nextStep"]["reasonDetail"],
        "River restoration ecology"
    );
    assert_eq!(get_next_step(&state)?["nextStep"]["targetId"], "water");
    Ok(())
}

#[test]
fn preferences_only_change_the_hold_for_reading_topics_and_keep_snoozes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let now = chrono::Utc::now().timestamp_millis();
    state.rss_db.lock().upsert_articles(&[
        clip("other", "酸面包发酵指南", now),
        clip("river", "河流生态修复实践", now - DAY),
        clip("later", "城市绿化设计", now - 2 * DAY),
    ])?;
    record_next_step_action(&state, &json!({"action":"snooze","key":"article:later"}))?;
    let save = |md: &str| super::super::update_config(&state, &json!({"memoryMarkdown":md}));
    let pick = || super::super::picks::recommend(&state, &[], "article", 1, None, 0).remove(0);
    assert_eq!(get_next_step(&state)?["nextStep"]["targetId"], "other");

    // 单独填写「我想多看」即可提升相应内容。理由保留完整主题。
    let positive = "## 关注领域\n- 河流生态修复";
    let response = save(positive)?;
    assert_eq!(response["nextStep"]["targetId"], "river");
    assert_eq!(response["nextStep"]["reasonDetail"], "河流生态修复");
    let card = pick();
    assert_eq!(card.id, "river");
    assert!(card.reason_detail.contains("河流生态修复"));
    assert_eq!(get_next_step(&state)?["nextStep"]["targetId"], "river");

    // 改伴读风格或提醒时段不换卡。阅读偏好写入不解除其他条目的稍后提醒。
    save(&format!("{positive}\n## 伴读与回答风格\n- 酸面包发酵指南"))?;
    super::super::update_config(&state, &json!({"quietHoursStart":21}))?;
    let shown = load_next_step_state(dir.path(), chrono::Utc::now().timestamp_millis());
    assert_eq!(shown.shown.last().unwrap().key, "article:river");
    assert!(shown.suppresses("article:later"));

    // 单独填写「我想少看」也必须有作用。仍有别的文章可选时保留同源候选。
    let negative = "## 不想看 / 降权方向\n- 酸面包发酵";
    let response = save(negative)?;
    assert_eq!(response["nextStep"]["targetId"], "river");
    assert_eq!(response["nextStep"]["reasonCode"], "recent_clipping");
    assert_eq!(pick().id, "river");
    let response = save("## 关注领域\n- 城市绿化设计")?;
    assert_eq!(response["nextStep"]["targetId"], "other");
    Ok(())
}

fn browser_note(
    state: &SipState,
    external_id: &str,
    quote: &str,
    zh: &str,
    note: &str,
) -> Result<String> {
    let result = crate::knowledge::add_highlight(
        state,
        &json!({
            "sourceKind": "article", "sourceUrl": "https://example.com/notes#passage",
            "sourceTitle": "Field notes", "sourceAuthor": "example.com",
            "quoteOrig": quote, "quoteZh": zh, "note": note, "color": "green",
            "externalId": format!("ext-hl:{external_id}"),
            "anchorJson": json!({"quote": {"exact": quote, "prefix": "", "suffix": ""}}).to_string()
        }),
    )?;
    Ok(result["highlight"]["id"].as_str().unwrap().to_owned())
}

#[test]
fn practice_uses_browser_note_without_replacing_held_article_and_follows_clip() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let now = chrono::Utc::now().timestamp_millis();
    state
        .rss_db
        .lock()
        .upsert_articles(&[clip("today", "Reading for today", now)])?;
    let daily = get_next_step(&state)?;
    assert_eq!(daily["nextStep"]["key"], "article:today");
    let before = fs::read(next_step_state_path(dir.path()))?;

    let quote = "A precise observation makes a better reading note.";
    let zh = "细致的观察让阅读笔记更有用。";
    let note = "怎样让读书笔记更有用？";
    let id = browser_note(&state, "first", quote, zh, note)?;
    let key = format!("highlight:{id}");
    let card = &highlight_practice(&state, &json!({"excludeKey": key}))?["nextStep"];
    assert_eq!(card["mode"], "review");
    assert_eq!(card["signalKind"], "highlight_review");
    assert_eq!(card["key"], key);
    assert_eq!(card["targetId"], id);
    assert_eq!(card["revisitKind"], "web");
    assert_eq!(card["revisitId"], "https://example.com/notes#passage");
    assert_eq!(card["url"], card["revisitId"]);
    assert_eq!(card["recallPrompt"], note);
    assert_eq!(card["recallAnswer"], quote);
    assert_eq!(card["recallAnswerZh"], zh);
    assert_eq!(card["recallNote"], note);
    assert!(card.get("sourceExcerpt").is_none());

    let first_link = highlight_source(&state, &json!({"id":id}))?;
    assert_eq!(first_link["source"]["revisitKind"], "web");
    assert!(highlight_source(&state, &json!({"id":"not-found"}))?["source"].is_null());
    let another = browser_note(
        &state,
        "second",
        "A simple reading note records the source.",
        "",
        "",
    )?;
    assert_eq!(
        highlight_practice(&state, &json!({}))?["nextStep"]["targetId"],
        id
    );
    assert_eq!(
        highlight_practice(&state, &json!({"excludeKey": key}))?["nextStep"]["targetId"],
        another
    );
    {
        let mut db = state.rss_db.lock();
        db.upsert_articles(&[clip("notes", "Field notes", now)])?;
        assert_eq!(
            crate::browser_reading::attach_saved_highlights(
                &db,
                "https://example.com/notes",
                "notes"
            )?,
            2
        );
    }
    let reopened = highlight_source(&state, &json!({"id":id}))?;
    assert_eq!(reopened["source"]["revisitKind"], "article");
    assert_eq!(reopened["source"]["revisitId"], "notes");
    assert_eq!(reopened["source"]["recallAnswer"], quote);
    assert!(reopened["anchorJson"].as_str().unwrap().contains(quote));
    let linked = &highlight_practice(&state, &json!({}))?["nextStep"];
    assert_eq!(linked["targetId"], id);
    assert_eq!(linked["revisitKind"], "article");
    assert_eq!(linked["revisitId"], "notes");
    assert_eq!(linked["sourceId"], "same-local-vault");
    assert_eq!(linked["recallNote"], note);
    assert_eq!(fs::read(next_step_state_path(dir.path()))?, before);
    assert_eq!(get_next_step(&state)?["nextStep"]["key"], "article:today");

    state.rss_db.lock().record_behavior_event(
        "notes",
        "article",
        "same-local-vault",
        "not_interested",
        1.,
        "Field notes",
    )?;
    assert_eq!(
        highlight_practice(&state, &json!({}))?,
        json!({"nextStep":null})
    );
    Ok(())
}

#[test]
fn practice_exact_id_keeps_schedule_and_never_substitutes_another_highlight() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let other = browser_note(&state, "other", "A different note is due.", "", "")?;
    // 两条原句相同。手选短句即使已排期，仍使用它自己的译文和笔记。
    let id = browser_note(&state, "short", "Low tide.", "潮退了。", "什么时候？")?;
    browser_note(&state, "same", "Low tide.", "另一个译法", "另一段")?;
    let key = format!("highlight:{id}");
    record_next_step_action(&state, &json!({"key":key,"action":"recalled"}))?;
    let before = fs::read(next_step_state_path(dir.path()))?;
    let explicit = |target: Value| -> Result<Value> {
        highlight_practice(&state, &json!({"highlightId":target,"excludeKey":key}))
    };
    let step = &explicit(json!(id))?["nextStep"];
    assert_eq!(step["key"], key);
    assert_eq!(step["targetId"], id);
    assert_eq!(step["revisitKind"], "web");
    assert_eq!(step["recallPrompt"], "什么时候？");
    assert_eq!(step["recallAnswer"], "Low tide.");
    assert_eq!(step["recallAnswerZh"], "潮退了。");
    assert_eq!(step["recallNote"], "什么时候？");
    crate::browser_reading::update_translation(&state, &id, "潮退了。", "低潮。")?;
    assert_eq!(explicit(json!(id))?["nextStep"]["recallAnswerZh"], "低潮。");

    let local = crate::knowledge::add_highlight(
        &state,
        &json!({"quoteOrig":"短句", "quoteZh":"短句", "note":"批注里含有短句"}),
    )?;
    let local_card = explicit(local["highlight"]["id"].clone())?;
    assert_eq!(local_card["nextStep"]["recallAnswer"], "短句");
    assert!(local_card["nextStep"].get("recallPrompt").is_none());
    assert!(local_card["nextStep"].get("recallAnswerZh").is_none());

    state
        .rss_db
        .lock()
        .conn()
        .execute("UPDATE highlights SET deleted_at=1 WHERE id=?1", [&id])?;
    for missing in [
        json!(id),
        json!(""),
        json!(" "),
        json!("unknown"),
        json!(null),
        json!(3),
    ] {
        assert_eq!(explicit(missing)?, json!({"nextStep":null}));
    }
    assert_eq!(
        highlight_practice(&state, &json!({}))?["nextStep"]["targetId"],
        other
    );
    assert_eq!(fs::read(next_step_state_path(dir.path()))?, before);
    Ok(())
}

#[test]
fn practice_requires_valid_material_and_honors_feedback_until_due() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let empty = json!({"nextStep": null});
    assert_eq!(highlight_practice(&state, &json!({}))?, empty);
    browser_note(&state, "short", "Too short", "", "")?;
    assert_eq!(highlight_practice(&state, &json!({}))?, empty);
    let zh = "批注中有完整的译文。";
    let id = browser_note(&state, "review", "The note contains a translation.", zh, zh)?;
    let key = format!("highlight:{id}");
    let practice = highlight_practice(&state, &json!({}))?;
    assert_eq!(practice["nextStep"]["recallNote"], zh);
    assert!(practice["nextStep"].get("recallPrompt").is_none());
    for (action, delay) in [("snooze", DAY), ("recalled", 4 * DAY)] {
        let before = chrono::Utc::now().timestamp_millis();
        record_next_step_action(&state, &json!({"key": key, "action": action}))?;
        assert_eq!(
            highlight_practice(&state, &json!({"excludeKey":key}))?,
            empty
        );
        let after = chrono::Utc::now().timestamp_millis();
        assert!(practice::select_practice(&state, "", before + delay - 1)?.is_none());
        assert_eq!(
            practice::select_practice(&state, "", after + delay)?
                .unwrap()
                .key,
            key
        );
    }
    record_next_step_action(&state, &json!({"key":key,"action":"not_interested"}))?;
    assert!(
        practice::select_practice(&state, "", chrono::Utc::now().timestamp_millis() + 5 * DAY)?
            .is_none()
    );
    Ok(())
}

#[test]
fn practice_finds_older_alternative_behind_short_highlights() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let id = browser_note(
        &state,
        "older",
        "This long passage is still available to practice.",
        "",
        "",
    )?;
    let current = browser_note(
        &state,
        "current",
        "This passage is already displayed on screen.",
        "",
        "",
    )?;
    let now = chrono::Utc::now().timestamp_millis();
    {
        let db = state.rss_db.lock();
        let mut item = db.get_highlight(&current)?.unwrap();
        item.created_at = now + 121;
        db.conn().execute(
            "UPDATE highlights SET created_at=?1 WHERE id=?2",
            rusqlite::params![item.created_at, current],
        )?;
        item.quote_orig = "短语".into();
        for i in 1..=120 {
            item.id = format!("tiny-{i}");
            item.external_id.clear();
            item.created_at = now + i;
            db.insert_highlight(&item)?;
        }
    }
    let card = highlight_practice(
        &state,
        &json!({"excludeKey":format!("highlight:{current}")}),
    )?;
    assert_eq!(card["nextStep"]["targetId"], id);
    state.rss_db.lock().delete_highlight(&id)?;
    assert_eq!(
        highlight_practice(
            &state,
            &json!({"excludeKey":format!("highlight:{current}")})
        )?["nextStep"]["targetId"],
        current
    );
    Ok(())
}

#[test]
fn practice_respects_updated_topics_over_bilingual_bonus() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let bread = browser_note(
        &state,
        "bread",
        "Sourdough starter fermentation techniques",
        "酸面包酵种发酵技巧",
        "怎样做？",
    )?;
    let river = browser_note(
        &state,
        "river",
        "River restoration ecology and biodiversity",
        "",
        "",
    )?;
    let practice = || -> Result<Value> {
        Ok(highlight_practice(&state, &json!({}))?["nextStep"]["targetId"].clone())
    };
    assert_eq!(practice()?, bread);
    // 两条外文题中，中文主题仅存在于原先保存的译文。
    super::super::update_config(
        &state,
        &json!({"memoryMarkdown": "## 不想看\n- 酸面包酵种发酵技巧"}),
    )?;
    assert_eq!(practice()?, river);
    let memory = "## 关注领域\n- River restoration ecology\n## 不想看 / 降权方向\n- Sourdough starter fermentation";
    super::super::update_config(&state, &json!({"memoryMarkdown": memory}))?;
    assert_eq!(practice()?, river);
    Ok(())
}
