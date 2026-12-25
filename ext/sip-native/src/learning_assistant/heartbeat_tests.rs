//! [INPUT]: 临时三库中的阅读计时、学习心跳、提问和划线。
//! [OUTPUT]: 验证本地日期、已读过滤、近七天复盘、空态与迟到的推荐。
//! [POS]: 主动提醒离线回归。直接验证存盘内容和消息提交，不请求模型。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use crate::{rss_db::RssArticle, test_state::make_test_state};
use rusqlite::params;

fn article(id: &str) -> RssArticle {
    RssArticle {
        id: id.into(),
        title: id.into(),
        source_id: "local".into(),
        source_name: "本地剪藏".into(),
        link: format!("https://example.invalid/{id}"),
        origin: "obsidian".into(),
        published_ts: Local::now().timestamp_millis(),
        ..Default::default()
    }
}

fn message(id: &str, at: i64) -> AssistantMessage {
    serde_json::from_value(json!({
        "id":id, "content":id, "role":"user", "createdAt":at
    }))
    .unwrap()
}

#[test]
fn daily_articles_require_read_state_and_actual_activity_on_local_day() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let day = NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
    let start = local_start(day)?;
    let end = local_start(day.succ_opt().unwrap())?;
    {
        let mut db = state.rss_db.lock();
        for (id, action, at, seconds) in [
            ("当天停留", "dwell", start, 15.),
            ("深度停留", "complete", end - 1, 90.),
            ("前一天", "complete", start - 1, 90.),
            ("次日", "complete", end, 90.),
            ("仅点开", "open", start, 1.),
            ("短暂浏览", "dwell", start, 2.),
            ("已改回未读", "complete", start, 90.),
            ("已收藏", "bookmark", start, 1.),
        ] {
            db.upsert_articles(&[article(id)])?;
            db.set_read(id, true)?;
            db.record_behavior_event(id, "article", "local", action, seconds, id)?;
            db.conn().execute(
                "UPDATE behavior_events SET created_at=?1 WHERE item_id=?2",
                params![at, id],
            )?;
        }
        db.set_read("已改回未读", false)?;
        db.upsert_articles(&[
            article("批量已读"),
            article("尚未阅读"),
            article("学习计时"),
        ])?;
        db.set_read("批量已读", true)?;
        db.set_read("学习计时", true)?;
        for (id, date) in [
            ("学习计时", "2026-12-22"),
            ("当天停留", "2026-12-22"),
            ("批量已读", "2026-12-21"),
        ] {
            db.conn().execute(
                "INSERT INTO study_pulse(day,hour,modality,item_id,seconds) VALUES(?1,8,'article',?2,40)",
                params![date,id])?;
        }
    }
    let log = write_daily_log(&state, "2026-12-22")?;
    assert_eq!(log.matches("当天停留").count(), 1);
    assert!(log.contains("深度停留") && log.contains("学习计时"));
    assert_eq!(log.matches("sip://open/article/").count(), 3);
    for text in [
        "前一天",
        "次日",
        "仅点开",
        "短暂浏览",
        "已改回未读",
        "已收藏",
        "批量已读",
        "尚未阅读",
        "已读完",
    ] {
        assert!(!log.contains(text), "{log}");
    }
    assert_eq!(read_recent_daily_logs(dir.path(), 1)[0].1, log);
    Ok(())
}

#[test]
fn logs_keep_dated_highlights_books_and_questions_separate_from_summary_evidence() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    let day = NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
    let start = local_start(day)?;
    let books = rusqlite::Connection::open(dir.path().join("sip-books.db"))?;
    for (title, at) in [("昨日书籍", start - 1), ("今日书籍", start)] {
        books.execute("INSERT INTO books(id,file_path,file_name,format,title,status,progress_fraction,last_read_at)
                       VALUES(?1,'','book.epub','epub',?1,'reading',0.43,?2)",params![title,at])?;
    }
    for (title, at) in [
        ("昨日划线", start - 1),
        ("当日划线", start),
        ("秒级记录", start / 1000),
    ] {
        let saved = crate::knowledge::add_highlight(
            &state,
            &json!({"sourceTitle":title, "quoteOrig": title}),
        )?;
        state.rss_db.lock().conn().execute(
            "UPDATE highlights SET created_at=?1 WHERE id=?2",
            params![at, saved["highlight"]["id"].as_str().unwrap()],
        )?;
    }
    save_messages(
        dir.path(),
        &[
            message("昨天的问题", start - 1),
            message("今天的问题", start),
        ],
    )?;
    let today = write_daily_log(&state, "2026-12-22")?;
    assert!(today.contains("当日划线") && today.contains("秒级记录"));
    assert!(today.contains("今日书籍") && today.contains("43%"));
    assert!(today.contains("今天的问题"));
    for text in ["昨日书籍", "昨日划线", "昨天的问题"] {
        assert!(!today.contains(text));
    }

    let logs = memory_logs_dir(dir.path());
    fs::write(
        logs.join("2026-12-21.md"),
        "## 近期关注内容\n- [旧版候选](sip://open/article/old)",
    )?;
    fs::write(
        logs.join("2026-12-23.md"),
        format!("{ARTICLE_LOG}\n- [明日文章](sip://open/article/future)"),
    )?;
    fs::write(
        logs.join("2026-12-16.md"),
        format!("{ARTICLE_LOG}\n- [第七天](sip://open/article/oldest)"),
    )?;
    fs::write(
        logs.join("2026-12-15.md"),
        format!("{ARTICLE_LOG}\n- [第八天](sip://open/article/stale)"),
    )?;
    let evidence = summary_evidence(dir.path(), day, &today);
    let copy = fallback_proactive_copy("summary", &[], &evidence);
    assert!(copy.contains("2026-12-16") && copy.contains("第七天"));
    assert!(copy.contains("今日书籍") && copy.contains("当日划线"));
    for text in ["第八天", "旧版候选", "明日文章", "问题"] {
        assert!(!copy.contains(text));
    }
    Ok(())
}

#[test]
fn manual_summary_without_evidence_does_not_create_a_message_or_consume_a_slot() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    state
        .rss_db
        .lock()
        .upsert_articles(&[article("未读候选")])?;
    save_messages(
        dir.path(),
        &[message("只有问题", Local::now().timestamp_millis())],
    )?;
    for _ in 0..2 {
        let res = state.rt.block_on(run_heartbeat(
            &state,
            &json!({"force": true, "kind":"summary"}),
        ))?;
        assert_eq!(res["spoke"], false);
        assert_eq!(res["status"], "NO_EVIDENCE");
        assert_eq!(res["unreadCount"], 0);
        assert!(res["config"].is_object());
        assert!(res.get("message").is_none() && res.get("messages").is_none());
    }
    let cfg = load_config(dir.path());
    assert!(cfg.last_weekly_summary_week.is_empty());
    assert!(cfg.last_daily_pick_date.is_empty());
    assert_eq!(cfg.proactive_count_today, 0);
    assert_eq!(cfg.unread_proactive_streak, 0);
    assert_eq!(load_messages(dir.path()).len(), 1);
    Ok(())
}

#[test]
fn daily_pick_without_past_reads_can_run_but_rechecks_read_state_and_duplicates() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let state = make_test_state(dir.path());
    state
        .rss_db
        .lock()
        .upsert_articles(&[article("available")])?;
    let now = Local::now();
    let body = write_daily_log(&state, &heartbeat_day(&now))?;
    assert!(summary_evidence(dir.path(), now.date_naive(), &body).is_empty());
    let mut reply = message("candidate", now.timestamp_millis());
    reply.role = "assistant".into();
    reply.picks = picks::recommend(&state, &[], "article", 1, None, 0);
    assert_eq!(reply.picks[0].id, "available");
    let activity = assistant_activity(dir.path());
    let request = begin_heartbeat(&activity, true).unwrap();
    let commit = || {
        finish_heartbeat(
            &state,
            &request,
            true,
            "daily_pick",
            &now,
            &now,
            reply.clone(),
        )
    };
    state.rss_db.lock().set_read("available", true)?;
    assert_eq!(commit()?["spoke"], false);
    assert!(load_messages(dir.path()).is_empty());
    state.rss_db.lock().set_read("available", false)?;
    assert_eq!(commit()?["spoke"], true);
    assert_eq!(commit()?["spoke"], false);
    assert_eq!(load_messages(dir.path()).len(), 1);
    Ok(())
}

#[test]
fn sunday_without_evidence_can_offer_only_a_due_pick() {
    let mut cfg = AssistantConfig {
        onboarded: true,
        quiet_hours_start: 0,
        quiet_hours_end: 0,
        ..AssistantConfig::default()
    };
    let now = Local
        .with_ymd_and_hms(2026, 12, 20, 20, 0, 0)
        .earliest()
        .unwrap();
    let kind = heartbeat_kind(&cfg, &now).unwrap();
    assert_eq!(kind, "summary");
    assert_eq!(
        grounded_kind(kind, false, true, &cfg, &now),
        Some("summary")
    );
    assert_eq!(grounded_kind(kind, true, false, &cfg, &now), None);
    assert_eq!(
        grounded_kind(kind, false, false, &cfg, &now),
        Some("daily_pick")
    );
    cfg.last_daily_pick_date = heartbeat_day(&now);
    assert_eq!(grounded_kind(kind, false, false, &cfg, &now), None);
    let silent = no_evidence(&cfg, &[], false);
    assert_eq!(silent["spoke"], false);
    assert_eq!(silent["status"], "HEARTBEAT_OK");
}
