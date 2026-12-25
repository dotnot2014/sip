//! [INPUT]: 有播放证据的单集编号和读者的主题词。仅按主键读取已存字幕。
//! [OUTPUT]: 字幕正文与原文定位分开返回。按短聊正文匹配片段内的原句。
//! [POS]: 标题未写出话题时补充依据。限定单集数、总字节数和引文长度。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Kind, SipState, Trace, clean, matching::Terms};
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Deserialize)]
struct Sentence {
    text: String,
    start: f64,
}

#[derive(Clone, Debug)]
pub(super) struct Excerpt {
    pub start_seconds: u64,
    pub text: String,
    cues: Vec<(u64, String)>,
}

impl Excerpt {
    // 只在发给模型的原文内找位置。保留上一句，避免从半句话开始播放。
    pub(super) fn focus(&self, terms: &Terms) -> (u64, String) {
        let mut best = 1;
        let mut index = None;
        for (i, (_, line)) in self.cues.iter().enumerate() {
            let hits = super::matching::terms(line).intersection(terms).count();
            if hits > best {
                best = hits;
                index = Some(i);
            }
        }
        let Some(i) = index else {
            return (self.start_seconds, self.text.clone());
        };
        let from = if i > 0 && self.cues[i].0.saturating_sub(self.cues[i - 1].0) <= 20 {
            i - 1
        } else {
            i
        };
        let text = self.cues[from..=i]
            .iter()
            .map(|(_, line)| line.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        (self.cues[from].0, text)
    }
}

fn excerpt(json: &str, words: &Terms) -> Option<(usize, Excerpt)> {
    let rows: Vec<Sentence> = serde_json::from_str(json).ok()?;
    let mut winner = None;
    let mut best = 0;
    for (i, row) in rows.iter().enumerate() {
        if !row.start.is_finite() || row.start < 0.0 || row.text.len() > 1600 {
            continue;
        }
        let lower = row.text.to_lowercase();
        // 同一处必须有两个不同线索，不能把相隔半小时的两个词拼在一起。
        if !words.iter().any(|w| lower.contains(w)) {
            continue;
        }
        let mut sample = String::new();
        for s in rows[i..].iter().take(5) {
            if s.start - row.start > 30.0 || s.text.len() > 1600 || sample.len() > 440 {
                break;
            }
            sample.push_str(&s.text);
            sample.push(' ');
        }
        let found = super::matching::terms(&sample);
        let count = words.intersection(&found).count();
        if count < 2 {
            continue;
        }
        let score = count * 4 + words.iter().filter(|w| lower.contains(*w)).count();
        if score <= best {
            continue;
        }
        let mut text = String::new();
        for s in rows[i..].iter().take(18) {
            if s.start - row.start > 100.0 || text.chars().count() >= 440 || s.text.len() > 1600 {
                break;
            }
            text.push_str(&s.text);
            text.push(' ');
        }
        let mut body = clean(&text, 440);
        // 预算截断时尽量停在完整句末，保留原句的标点。
        if let Some((i, last)) = body
            .rmatch_indices(['。', '？', '！', '?', '!', '.'])
            .next()
            && i > body.len() * 2 / 3
        {
            body.truncate(i + last.len());
        }
        if body.is_empty() {
            continue;
        }
        let mut cues = Vec::new();
        let mut rest = body.as_str();
        for s in rows[i..].iter().take(18) {
            let line = clean(&s.text, 440);
            if !s.start.is_finite()
                || s.start < row.start
                || s.start - row.start > 100.0
                || line.is_empty()
            {
                break;
            }
            let Some(tail) = rest.trim_start().strip_prefix(&line) else {
                break;
            };
            cues.push((s.start as u64, line));
            rest = tail;
        }
        best = score;
        winner = Some((
            score,
            Excerpt {
                start_seconds: row.start as u64,
                text: body,
                cues,
            },
        ));
    }
    winner
}

pub(super) fn find(
    state: &SipState,
    rows: &[Trace],
    day: chrono::NaiveDate,
    origin: &str,
    terms: &Terms,
) -> Option<Trace> {
    let mut candidates: Vec<_> = rows
        .iter()
        .filter(|t| {
            t.kind == Kind::Play
                && t.seconds >= 120
                && (day - t.day).num_days() >= 7
                && t.origin != origin
        })
        .collect();
    candidates.sort_by_key(|t| std::cmp::Reverse(t.seconds));
    let mut seen = HashSet::new();
    let mut remaining = 3_000_000usize;
    let mut best = 0;
    let mut winner = None;
    for t in candidates
        .into_iter()
        .filter(|t| seen.insert(&t.id))
        .take(20)
    {
        let max_size = remaining.min(550_000);
        if max_size < 500 {
            break;
        }
        let Ok(json) = state.subcast.db.lock().query_row(
            "SELECT segments FROM transcripts WHERE episode_id=?1 AND length(CAST(segments AS BLOB))<=?2",
            rusqlite::params![t.id,max_size as i64],|r| r.get::<_,String>(0)
        ) else {continue};
        remaining = remaining.saturating_sub(json.len());
        let Some((score, quote)) = excerpt(&json, terms) else {
            continue;
        };
        if score > best {
            best = score;
            let mut row = t.clone();
            row.excerpt = Some(quote);
            winner = Some(row);
        }
    }
    winner
}
