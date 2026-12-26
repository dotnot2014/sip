//! [INPUT]: 读取本机收藏来源、划线颜色和分小时播放时长。
//! [OUTPUT]: 四项挑战独立结算。返回进度并验证图标切换。
//! [POS]: 桌面 IPC。首次启动设置起点。图鉴打开时核对新增记录。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{rss_db::parse_strict_highlight_color, state::SipState};
use anyhow::{Result, ensure};
use chrono::{DateTime, Local, Timelike};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};

// 新挑战使用独立记录。旧版自动解锁的奖励和选择不继承。
const KEY: &str = "desktop_icon_v2";
const DEFAULT: &str = "orange";
const LISTEN_SECONDS: f64 = 300.0;
const GOALS: [(&str, usize); 4] = [
    ("apricot", 3),
    ("porcelain", 5),
    ("straw", 3),
    ("blocks", 7),
];

#[derive(Serialize, Deserialize, PartialEq, Clone)]
struct Collection {
    selected: String,
    earned: Vec<String>,
    started: i64,
    day: String,
    hour: u32,
    // listens 在同一小时内累加。只需扣除启动时这个小时各集已有的秒数。
    baseline: HashMap<String, f64>,
    stamps: BTreeSet<String>,
}

impl Collection {
    fn owns(&self, id: &str) -> bool {
        matches!(id, DEFAULT | "classic")
            || GOALS.iter().any(|&(key, _)| key == id) && self.earned.iter().any(|s| s == id)
    }

    fn start(state: &SipState, now: DateTime<Local>) -> Result<Self> {
        let day = now.date_naive().to_string();
        let hour = now.hour();
        let db = state.subcast.db.lock();
        let mut stmt = db.prepare(
            "SELECT episode_id,seconds FROM listens WHERE day=?1 AND hour=?2 AND seconds>0",
        )?;
        let baseline = stmt
            .query_map((&day, hour), |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Self {
            selected: DEFAULT.into(),
            earned: vec![],
            started: now.timestamp_millis(),
            day,
            hour,
            baseline,
            stamps: BTreeSet::new(),
        })
    }
}

#[derive(Default)]
struct Progress {
    sources: usize,
    colors: BTreeSet<String>,
    tracks: Vec<u32>,
    days: BTreeSet<String>,
}

impl Progress {
    fn measure(state: &SipState, saved: &Collection, now: DateTime<Local>) -> Result<Self> {
        let mut progress = Self::default();
        if !saved.owns("straw") || !saved.owns("blocks") {
            progress.media(state, saved, now)?;
        }
        if !saved.owns("apricot") || !saved.owns("porcelain") || !saved.owns("blocks") {
            progress.reading(state, saved.started, now.timestamp_millis())?;
        }
        Ok(progress)
    }

    fn reading(&mut self, state: &SipState, start: i64, end: i64) -> Result<()> {
        let db = state.rss_read();
        let mut stmt = db.conn().prepare(
            "SELECT DISTINCT a.source_id,date(b.saved_at/1000,'unixepoch','localtime')
             FROM bookmarks b JOIN articles a ON a.id=b.article_id
             WHERE b.saved_at>?1 AND b.saved_at<=?2 AND trim(a.source_id)<>''",
        )?;
        let mut sources = BTreeSet::<String>::new();
        let mut rows = stmt.query((start, end))?;
        while let Some(row) = rows.next()? {
            sources.insert(row.get(0)?);
            self.days.insert(row.get(1)?);
        }
        self.sources = sources.len();
        let mut stmt = db.conn().prepare(
            "SELECT DISTINCT color,date(created_at/1000,'unixepoch','localtime') FROM highlights
             WHERE created_at>?1 AND created_at<=?2 AND deleted_at IS NULL",
        )?;
        let mut rows = stmt.query((start, end))?;
        while let Some(row) = rows.next()? {
            let color: String = row.get(0)?;
            if let Some(name) = parse_strict_highlight_color(color.split(':').next().unwrap_or(""))
            {
                self.colors.insert(name.into());
            }
            self.days.insert(row.get(1)?);
        }
        Ok(())
    }

    fn media(&mut self, state: &SipState, saved: &Collection, now: DateTime<Local>) -> Result<()> {
        let db = state.subcast.db.lock();
        let mut stmt = db.prepare(
            "SELECT day,hour,episode_id,seconds FROM listens
             WHERE (day,hour)>=(?1,?2) AND (day,hour)<=(?3,?4) AND seconds>0 AND episode_id<>''",
        )?;
        let mut rows = stmt.query((
            &saved.day,
            saved.hour,
            now.date_naive().to_string(),
            now.hour(),
        ))?;
        let mut tracks = HashMap::<String, f64>::new();
        let mut daily = HashMap::<String, f64>::new();
        while let Some(row) = rows.next()? {
            let (day, hour, id, mut seconds): (String, u32, String, f64) =
                (row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?);
            if day == saved.day && hour == saved.hour {
                seconds = (seconds - saved.baseline.get(&id).copied().unwrap_or_default()).max(0.0);
            }
            *tracks.entry(id).or_default() += seconds;
            *daily.entry(day).or_default() += seconds;
        }
        self.days.extend(
            daily
                .into_iter()
                .filter_map(|(day, s)| (s >= LISTEN_SECONDS).then_some(day)),
        );
        self.tracks = tracks
            .into_values()
            .map(|seconds| seconds.min(LISTEN_SECONDS) as u32)
            .collect();
        self.tracks.sort_unstable_by(|a, b| b.cmp(a));
        self.tracks.resize(GOALS[2].1, 0);
        Ok(())
    }
}

#[derive(Serialize)]
struct Entry {
    id: &'static str,
    value: usize,
    goal: usize,
    unlocked: bool,
}

#[derive(Serialize)]
struct Shelf {
    selected: String,
    items: Vec<Entry>,
    newly: Vec<String>,
    colors: BTreeSet<String>,
    tracks: Vec<u32>,
    today: bool,
}

fn update(state: &SipState, refresh: bool, choice: Option<&str>) -> Result<Shelf> {
    update_at(state, refresh, choice, Local::now())
}

fn update_at(
    state: &SipState,
    refresh: bool,
    choice: Option<&str>,
    now: DateTime<Local>,
) -> Result<Shelf> {
    // 各库分别持锁。首次读写再检查一次，避免并发打开时重置起点。
    let stored = state.rss_db.lock().get_kv(KEY);
    let initial = match stored {
        Some(raw) => serde_json::from_str(&raw)?,
        None => {
            let first = Collection::start(state, now)?;
            let db = state.rss_db.lock();
            if let Some(raw) = db.get_kv(KEY) {
                serde_json::from_str(&raw)?
            } else {
                db.set_kv(KEY, &serde_json::to_string(&first)?)?;
                first
            }
        }
    };
    let p = if refresh {
        Progress::measure(state, &initial, now)?
    } else {
        Progress::default()
    };
    let db = state.rss_db.lock();
    let mut saved: Collection = if refresh {
        serde_json::from_str(
            &db.get_kv(KEY)
                .ok_or_else(|| anyhow::anyhow!("missing icon collection"))?,
        )?
    } else {
        initial
    };
    let before = saved.clone();
    if !saved.owns(&saved.selected) {
        saved.selected = DEFAULT.into();
    }
    if !saved.owns("blocks") {
        saved.stamps.extend(p.days.into_iter().take(GOALS[3].1));
    }
    let values = [
        p.sources,
        p.colors.len(),
        p.tracks
            .iter()
            .filter(|&&s| s >= LISTEN_SECONDS as u32)
            .count(),
        saved.stamps.len(),
    ];
    let mut newly = vec![];
    let mut items = vec![];
    for ((id, goal), value) in GOALS.into_iter().zip(values) {
        if value >= goal && !saved.owns(id) {
            saved.earned.push(id.into());
            newly.push(id.into());
        }
        let unlocked = saved.owns(id);
        items.push(Entry {
            id,
            value: if unlocked { goal } else { value },
            goal,
            unlocked,
        });
    }
    if let Some(id) = choice {
        ensure!(saved.owns(id), "icon unavailable");
        saved.selected = id.into();
    }
    if saved != before {
        db.set_kv(KEY, &serde_json::to_string(&saved)?)?;
    }
    drop(db);
    if !refresh || choice.is_some() {
        apply_dock(&saved.selected);
    }
    Ok(Shelf {
        selected: saved.selected,
        items,
        newly,
        colors: p.colors,
        tracks: p.tracks,
        today: saved.stamps.contains(&now.date_naive().to_string()),
    })
}

#[cfg(all(target_os = "macos", not(test)))]
fn apply_dock(id: &str) {
    unsafe extern "C" {
        fn sip_set_dock_icon(bytes: *const u8, len: usize);
    }
    let bytes: &[u8] = match id {
        "classic" => include_bytes!("../../../assets/app-icons/classic.png"),
        "apricot" => include_bytes!("../../../assets/app-icons/apricot.png"),
        "porcelain" => include_bytes!("../../../assets/app-icons/porcelain.png"),
        "straw" => include_bytes!("../../../assets/app-icons/straw.png"),
        "blocks" => include_bytes!("../../../assets/app-icons/blocks.png"),
        _ => &[],
    };
    // 数据是静态编译的 PNG。空缓冲区恢复应用包图标。
    unsafe { sip_set_dock_icon(bytes.as_ptr(), bytes.len()) };
}
#[cfg(any(not(target_os = "macos"), test))]
fn apply_dock(_: &str) {}

pub(crate) fn dispatch(route: &str, body: &str) -> Result<String> {
    let state = SipState::global()?;
    let result = match route {
        "/app-icons/restore" => update(&state, false, None)?,
        "/app-icons/collection" => update(&state, true, None)?,
        "/app-icons/select" => {
            #[derive(Deserialize)]
            struct Pick {
                id: String,
            }
            let pick: Pick = serde_json::from_str(body)?;
            update(&state, true, Some(&pick.id))?
        }
        _ => anyhow::bail!("unknown icon route"),
    };
    Ok(serde_json::to_string(&result)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{Duration, TimeZone};

    #[test]
    fn old_activity_cannot_unlock_and_reopening_keeps_new_rewards() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = crate::test_state::make_test_state(dir.path());
        let start = Local.with_ymd_and_hms(2026, 2, 1, 10, 15, 0).unwrap();
        let t = start.timestamp_millis();
        {
            let db = state.rss_db.lock();
            db.set_kv(
                "desktop_icon_v1",
                r#"{"selected":"blocks","earned":["apricot","porcelain","straw"]}"#,
            )?;
            db.conn().execute_batch(&format!("INSERT INTO articles(id,source_id,origin,title) VALUES ('old','z','rss','z'),('a','a','rss','a'),('b','a','rss','b'),('c','c','rss','c'),('d','d','rss','d');
                INSERT INTO bookmarks(article_id,saved_at) VALUES ('old',{t}-1);
                INSERT INTO highlights(id,source_kind,created_at,color) VALUES ('old','article',{t}-1,'sky');"))?;
        }
        state.subcast.db.lock().execute_batch(
            "INSERT INTO listens(day,hour,episode_id,show_id,seconds) VALUES
            ('2026-02-01',9,'old','s',3600),('2026-02-01',10,'a','s',800)",
        )?;
        let read = |days| {
            update_at(
                &state,
                true,
                None,
                start + Duration::days(days) + Duration::minutes(1),
            )
        };
        assert_eq!(update_at(&state, false, None, start)?.selected, "orange");
        let zero = read(0)?;
        assert!(
            zero.items
                .iter()
                .all(|item| !item.unlocked && item.value == 0)
        );
        for id in ["apricot", "straw", "porcelain", "blocks", "unknown"] {
            assert!(update_at(&state, true, Some(id), start).is_err());
        }
        state.rss_db.lock().conn().execute_batch(&format!(
            "INSERT INTO bookmarks(article_id,saved_at) VALUES ('a',{t}+1),('b',{t}+1),('c',{t}+1),('missing',{t}+1);
            INSERT INTO highlights(id,source_kind,created_at,color,deleted_at) VALUES
            ('a','article',{t}+1,'amber',NULL),('b','article',{t}+1,'amber:wavy',NULL),
            ('c','article',{t}+1,'rose:underline',NULL),('d','article',{t}+1,'emerald',NULL),
            ('e','article',{t}+1,'violet',NULL),('f','article',{t}+1,'sky',1);"))?;
        state.subcast.db.lock().execute_batch(
            "UPDATE listens SET seconds=1099.9 WHERE episode_id='a';
            INSERT INTO listens(day,hour,episode_id,show_id,seconds) VALUES
            ('2026-02-01',10,'b','s',310),('2026-02-01',10,'c','s',310)",
        )?;
        let partial = read(0)?;
        assert_eq!(partial.tracks, [300, 300, 299]);
        assert!(partial.today);
        assert_eq!(
            partial.items.iter().map(|i| i.value).collect::<Vec<_>>(),
            [2, 4, 2, 1]
        );
        state.rss_db.lock().conn().execute_batch(&format!(
            "INSERT INTO bookmarks(article_id,saved_at) VALUES ('d',{t}+2);
             UPDATE highlights SET deleted_at=NULL WHERE id='f';"
        ))?;
        assert_eq!(read(0)?.newly, ["apricot", "porcelain"]);
        state.subcast.db.lock().execute_batch("INSERT INTO listens(day,hour,episode_id,show_id,seconds) VALUES ('2026-02-03',10,'a','s',1)")?;
        let day3 = read(2)?;
        assert_eq!(day3.newly, ["straw"]);
        assert!(!day3.today);
        assert_eq!(day3.items[3].value, 1);
        for n in [4, 5, 6, 8, 9, 10] {
            state.subcast.db.lock().execute("INSERT INTO listens(day,hour,episode_id,show_id,seconds) VALUES (?1,8,'a','s',300)",[format!("2026-02-{n:02}")])?;
        }
        assert_eq!(read(8)?.items[3].value, 6);
        assert_eq!(read(9)?.newly, ["blocks"]);
        let now = start + Duration::days(10);
        assert_eq!(
            update_at(&state, true, Some("blocks"), now)?.selected,
            "blocks"
        );
        state
            .rss_db
            .lock()
            .conn()
            .execute_batch("DELETE FROM bookmarks; DELETE FROM highlights;")?;
        state
            .subcast
            .db
            .lock()
            .execute_batch("DELETE FROM listens")?;
        assert_eq!(update_at(&state, false, None, now)?.selected, "blocks");
        assert!(read(11)?.items.iter().all(|i| i.unlocked));
        assert_eq!(
            update_at(&state, true, Some("classic"), now)?.selected,
            "classic"
        );
        Ok(())
    }
}
