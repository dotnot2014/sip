//! [INPUT]: RSS 库提供阅读停留、反馈和划线。媒体库提供播放。书库提供仍可打开的书。
//! [OUTPUT]: 按本地日去重的在库记录。播放时长只用于筛选，不能推断听到了哪句。
//! [POS]: 按日期分段取样，防止今天的大批导入挤走上月记录。各库独立上锁。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::super::{SipState, heartbeat::local_start};
use super::{Kind, Trace, clean, local_day};
use crate::reading_preferences::{SOURCE_MUTE_MS, effective_events, is_source_mute};
use chrono::{DateTime, Days, Local, NaiveDate};
use rusqlite::{Connection, params};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct Excluded {
    items: HashSet<(String, String)>,
    sources: HashSet<String>,
}

impl Excluded {
    fn load(state: &SipState, now: i64) -> Self {
        let mut excluded = Self::default();
        let events = state
            .rss_read()
            .list_recent_behavior_events(365, 12_000)
            .unwrap_or_default();
        for event in effective_events(&events) {
            if is_source_mute(event) {
                if now.saturating_sub(event.created_at) < SOURCE_MUTE_MS {
                    excluded.sources.insert(event.source_id.clone());
                }
            } else if event.event_type == "not_interested" {
                excluded
                    .items
                    .insert((event.item_kind.clone(), event.item_id.clone()));
            }
        }
        excluded
    }

    fn skips(&self, kind: &str, id: &str, source: &str) -> bool {
        self.sources.contains(source) || self.items.contains(&(kind.into(), id.into()))
    }
}

struct Window {
    first: NaiveDate,
    last: NaiveDate,
    start: i64,
    end: i64,
}

impl Window {
    fn new(now: &DateTime<Local>, from: u64, to: u64) -> Option<Self> {
        let first = now.date_naive().checked_sub_days(Days::new(to))?;
        let last = now.date_naive().checked_sub_days(Days::new(from))?;
        Some(Self {
            first,
            last,
            start: local_start(first).ok()?,
            end: local_start(last.succ_opt()?)
                .ok()?
                .min(now.timestamp_millis() + 1),
        })
    }
}

fn articles(
    db: &Connection,
    w: &Window,
    skip: &Excluded,
    out: &mut Vec<Trace>,
) -> rusqlite::Result<()> {
    // 批量标为已读、后台抓取和点开即走均不构成阅读。
    let mut stmt = db.prepare_cached(
        "WITH activity(day,id) AS (
            SELECT day,item_id FROM study_pulse
             WHERE day BETWEEN ?1 AND ?2 AND modality IN ('article','social') AND seconds>=12
            UNION
            SELECT date(created_at/1000,'unixepoch','localtime'),item_id FROM behavior_events
             WHERE created_at>=?3 AND created_at<?4 AND item_kind='article'
               AND (event_type='complete' OR (event_type='dwell' AND value>=15))
         )
         SELECT e.day,a.id,substr(COALESCE(NULLIF(trim(a.title_zh),''),a.title),1,240),a.source_id
           FROM activity e JOIN read_state rs ON rs.article_id=e.id JOIN articles a ON a.id=e.id
          ORDER BY e.day DESC,a.id LIMIT 128",
    )?;
    let rows = stmt.query_map(
        params![w.first.to_string(), w.last.to_string(), w.start, w.end],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        },
    )?;
    for (date, id, title, source) in rows.flatten() {
        if !skip.skips("article", &id, &source)
            && let Ok(day) = date.parse()
        {
            out.push(Trace::new(day, Kind::Article, id, &title));
        }
    }
    Ok(())
}

// 与伴读保存端的 AI_NOTE_TAG 一致。旧版保存记录未必有标签，故笔记不归为本人发言。
pub(in super::super) fn skip_mark(label: &str, url: &str) -> bool {
    // 回环地址属于本机临时网页，不能跨次还原同一出处。
    let local = url
        .split_once("://")
        .map(|(_, host)| host.split('/').next().unwrap_or_default())
        .is_some_and(|host| {
            ["localhost", "127.0.0.1", "[::1]"].iter().any(|name| {
                host.eq_ignore_ascii_case(name)
                    || host
                        .strip_prefix(name)
                        .is_some_and(|rest| rest.starts_with(':'))
            })
        });
    local || label.contains("AI 伴读") || label.contains("AI 伴讀")
}

fn marks(
    db: &Connection,
    w: &Window,
    skip: &Excluded,
    out: &mut Vec<Trace>,
) -> rusqlite::Result<()> {
    let mut stmt = db.prepare_cached(
        "SELECT id,created_at,source_kind,source_id,substr(source_title,1,180),
                substr(COALESCE(NULLIF(trim(quote_orig),''),quote_zh,''),1,480),
                substr(COALESCE(note,''),1,400),COALESCE(time_label,''),
                CASE WHEN json_valid(anchor_json) THEN json_extract(anchor_json,'$.version')='rewrite' END,COALESCE(source_url,'')
         FROM highlights WHERE deleted_at IS NULL AND
         ((created_at>=?1 AND created_at<?2) OR (created_at>=?1/1000 AND created_at<(?2+999)/1000))
         ORDER BY CASE WHEN created_at<10000000000 THEN created_at*1000 ELSE created_at END DESC,id LIMIT 192")?;
    let rows = stmt.query_map([w.start, w.end], |r| {
        let kind: String = r.get(2)?;
        let source: String = r.get(3)?;
        let title: String = r.get(4)?;
        let quote: String = r.get(5)?;
        let note: String = r.get(6)?;
        let label: String = r.get(7)?;
        let rewritten: Option<bool> = r.get(8)?;
        let Some(day) = local_day(r.get(1)?) else {
            return Ok(None);
        };
        if skip_mark(&label, &r.get::<_, String>(9)?) || skip.skips(&kind, &source, &source) {
            return Ok(None);
        }
        let quote = clean(&quote, 180);
        let note = clean(&note, 160);
        if quote.is_empty() && note.is_empty() {
            return Ok(None);
        }
        let mut mark = Trace::new(
            day,
            if note.is_empty() {
                Kind::Highlight
            } else {
                Kind::Note
            },
            r.get(0)?,
            &title,
        );
        if !source.is_empty() {
            mark.origin = format!("{kind}/{source}");
        }
        let label = if rewritten.unwrap_or(false) {
            "改写版划线"
        } else {
            "划线"
        };
        if !quote.is_empty() {
            mark.detail = format!("{label}「{quote}」");
        }
        if !note.is_empty() {
            mark.detail
                .push_str(&format!(" 附注（作者未核实）「{note}」"));
        }
        Ok(Some(mark))
    })?;
    out.extend(rows.flatten().flatten());
    Ok(())
}

fn plays(
    db: &Connection,
    w: &Window,
    skip: &Excluded,
    out: &mut Vec<Trace>,
) -> rusqlite::Result<()> {
    let mut stmt = db.prepare_cached(
        "WITH played AS (
           SELECT day,episode_id,SUM(seconds) AS duration FROM listens
           WHERE day BETWEEN ?1 AND ?2 AND seconds>0
           GROUP BY day,episode_id HAVING SUM(seconds)>=60
         ) SELECT p.day,e.id,e.show_id,substr(COALESCE(NULLIF(e.user_title,''),e.title),1,200),
                  substr(COALESCE(s.title,''),1,80),p.duration
           FROM played p JOIN episodes e ON e.id=p.episode_id LEFT JOIN shows s ON s.id=e.show_id
           ORDER BY p.day DESC,p.duration DESC,e.id LIMIT 96",
    )?;
    let rows = stmt.query_map([w.first.to_string(), w.last.to_string()], |r| {
        let id: String = r.get(1)?;
        let show: String = r.get(2)?;
        let title: String = r.get(3)?;
        let name: String = r.get(4)?;
        let Ok(day) = r.get::<_, String>(0)?.parse() else {
            return Ok(None);
        };
        if skip.skips("media", &id, &show) || skip.skips("episode", &id, &show) {
            return Ok(None);
        }
        let mut play = Trace::new(day, Kind::Play, id, &title);
        play.detail = clean(&name, 60);
        play.seconds = r.get::<_, f64>(5)? as i64;
        Ok(Some(play))
    })?;
    out.extend(rows.flatten().flatten());
    Ok(())
}

fn books(
    state: &SipState,
    first: NaiveDate,
    today: NaiveDate,
    skip: &Excluded,
    out: &mut Vec<Trace>,
) {
    let mut titles = HashMap::new();
    let items = state.book_db.lock().list_books().unwrap_or_default();
    for b in items {
        if skip.skips("book", &b.id, "") {
            continue;
        }
        if b.progress_fraction > 0.0
            && let Some(day) = local_day(b.last_read_at)
            && (first..=today).contains(&day)
        {
            out.push(Trace::new(day, Kind::Book, b.id.clone(), &b.title));
        }
        titles.insert(b.id, b.title);
    }
    let db = state.rss_read();
    let Ok(mut stmt) = db.conn().prepare_cached(
        "SELECT DISTINCT day,item_id FROM study_pulse WHERE day BETWEEN ?1 AND ?2
         AND modality='book' AND seconds>=12 ORDER BY day DESC,item_id LIMIT 256",
    ) else {
        return;
    };
    if let Ok(rows) = stmt.query_map([first.to_string(), today.to_string()], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    }) {
        for (date, id) in rows.flatten() {
            if let (Ok(day), Some(title)) = (date.parse(), titles.get(&id)) {
                out.push(Trace::new(day, Kind::Book, id, title));
            }
        }
    }
}

pub(super) fn collect(state: &SipState, now: &DateTime<Local>, weekly: bool) -> Vec<Trace> {
    let skip = Excluded::load(state, now.timestamp_millis());
    let mut out = Vec::new();
    let mut first = now.date_naive();
    for (from, to) in [(0, 6), (7, 29), (30, 89), (90, 364)] {
        if weekly && from > 0 {
            break;
        }
        let Some(w) = Window::new(now, from, to) else {
            continue;
        };
        first = w.first;
        {
            let db = state.rss_read();
            let _ = articles(db.conn(), &w, &skip, &mut out);
            let _ = marks(db.conn(), &w, &skip, &mut out);
        }
        let _ = plays(&state.subcast.db.lock(), &w, &skip, &mut out);
    }
    books(state, first, now.date_naive(), &skip, &mut out);
    let mut seen = HashSet::new();
    out.retain(|t| {
        !t.title.is_empty()
            && !t.id.is_empty()
            && (first..=now.date_naive()).contains(&t.day)
            && seen.insert((t.day, t.kind, t.title.clone(), t.detail.clone()))
    });
    out
}
