/**
 * [INPUT]: chrono 提供分钟级 UTC 时间戳；parking_lot 保护内存环形缓存；std::fs 持久化至 <data_dir>/rearview/。
 * [OUTPUT]: exports Waypoint, Receipt, RearviewEntry, RearviewStats, RearviewSnapshot, RearviewLedger
 * [POS]: Privacy-first, closed-vocabulary local footprint ledger (modeled on Alma Rearview) — zero private payloads, honest receipt monotonic downgrade, zero upload channel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::Result;
use chrono::Utc;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const MAX_ENTRIES: usize = 2000;
const COMPACT_THRESHOLD: usize = 2500;
static ID_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Waypoint {
    Assistant,
    ArticleChat,
    BookChat,
    MediaChat,
    Mcp,
    Clip,
    Sync,
    RssRefresh,
    Transcribe,
    Diagnostics,
    BookImport,
    Export,
    Db,
    Fts,
    Provider,
    Stream,
    Tool,
    Network,
    Proxy,
    Storage,
    Auth,
    Webdav,
    Extension,
    Cache,
}

impl Waypoint {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Assistant => "assistant",
            Self::ArticleChat => "article_chat",
            Self::BookChat => "book_chat",
            Self::MediaChat => "media_chat",
            Self::Mcp => "mcp",
            Self::Clip => "clip",
            Self::Sync => "sync",
            Self::RssRefresh => "rss_refresh",
            Self::Transcribe => "transcribe",
            Self::Diagnostics => "diagnostics",
            Self::BookImport => "book_import",
            Self::Export => "export",
            Self::Db => "db",
            Self::Fts => "fts",
            Self::Provider => "provider",
            Self::Stream => "stream",
            Self::Tool => "tool",
            Self::Network => "network",
            Self::Proxy => "proxy",
            Self::Storage => "storage",
            Self::Auth => "auth",
            Self::Webdav => "webdav",
            Self::Extension => "extension",
            Self::Cache => "cache",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Receipt {
    Ok,
    Unknown,
    Fail,
}

impl Receipt {
    pub fn symbol(self) -> &'static str {
        match self {
            Self::Ok => "✓",
            Self::Unknown => "?",
            Self::Fail => "!",
        }
    }

    /// Monotonic downgrade only: ✓ -> ? -> !. A retry never erases an observed failure.
    pub fn downgrade(self, next: Receipt) -> Receipt {
        let rank = |r: Receipt| match r {
            Receipt::Ok => 0u8,
            Receipt::Unknown => 1u8,
            Receipt::Fail => 2u8,
        };
        if rank(next) > rank(self) {
            next
        } else {
            self
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RearviewEntry {
    pub id: String,
    pub ts: String,
    pub chain: String,
    pub receipt: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RearviewStats {
    pub total: usize,
    pub ok: usize,
    pub fail: usize,
    pub unknown: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RearviewSnapshot {
    pub ok: bool,
    pub count: usize,
    pub stats: RearviewStats,
    pub snapshot_text: String,
    pub file_path: String,
}

struct LedgerInner {
    entries: VecDeque<RearviewEntry>,
    lines_on_disk: usize,
}

pub struct RearviewLedger {
    dir: PathBuf,
    file: PathBuf,
    inner: Mutex<LedgerInner>,
}

impl RearviewLedger {
    pub fn new(data_dir: &Path) -> Self {
        let dir = data_dir.join("rearview");
        let file = dir.join("ledger.jsonl");
        let (entries, lines_on_disk) = load_tail(&file);
        Self {
            dir,
            file,
            inner: Mutex::new(LedgerInner {
                entries,
                lines_on_disk,
            }),
        }
    }

    /// Records a closed-vocabulary waypoint chain and honest receipt.
    /// Empty chains are silently dropped (fail-closed).
    pub fn record(&self, chain: &[Waypoint], receipt: Receipt) -> Option<RearviewEntry> {
        if chain.is_empty() {
            return None;
        }
        let entry = RearviewEntry {
            id: next_entry_id(),
            ts: minute_utc_timestamp(),
            chain: chain
                .iter()
                .map(|w| w.as_str())
                .collect::<Vec<_>>()
                .join(">"),
            receipt: receipt.symbol().to_string(),
        };
        let line = serde_json::to_string(&entry).ok()?;

        let mut guard = self.inner.lock();
        guard.entries.push_back(entry.clone());
        while guard.entries.len() > MAX_ENTRIES {
            guard.entries.pop_front();
        }
        guard.lines_on_disk += 1;

        if fs::create_dir_all(&self.dir).is_ok() {
            if guard.lines_on_disk >= COMPACT_THRESHOLD {
                if compact_file(&self.file, &guard.entries).is_ok() {
                    guard.lines_on_disk = guard.entries.len();
                }
            } else if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&self.file) {
                let _ = writeln!(f, "{line}");
            }
        }
        Some(entry)
    }

    pub fn recent(&self, limit: usize) -> Vec<RearviewEntry> {
        let guard = self.inner.lock();
        if limit == 0 {
            return Vec::new();
        }
        let len = guard.entries.len();
        let skip = len.saturating_sub(limit);
        guard.entries.iter().skip(skip).cloned().collect()
    }

    pub fn stats(&self) -> RearviewStats {
        let guard = self.inner.lock();
        compute_stats(guard.entries.iter())
    }

    pub fn format_line(entry: &RearviewEntry) -> String {
        format!("{}  {}  {} {}", entry.ts, entry.id, entry.chain, entry.receipt)
    }

    /// Exports public-only columns to a local text file for manual user review and sharing.
    /// Zero network upload path exists by design.
    pub fn freeze_snapshot(&self, limit: usize) -> Result<RearviewSnapshot> {
        fs::create_dir_all(&self.dir)?;
        let (entries, stats) = {
            let guard = self.inner.lock();
            let stats = compute_stats(guard.entries.iter());
            let cap = limit.max(1).min(MAX_ENTRIES);
            let skip = guard.entries.len().saturating_sub(cap);
            let slice: Vec<RearviewEntry> = guard.entries.iter().skip(skip).cloned().collect();
            (slice, stats)
        };
        let mut text = String::new();
        text.push_str("# Sip Rearview Footprint Snapshot (Zero-Leak / Closed Vocabulary)\n");
        text.push_str(&format!(
            "# App: Sip {} ({}/{})\n# Exported: {}\n# Summary: total={} ok={} fail={} unknown={}\n\n",
            crate::APP_VERSION,
            std::env::consts::OS,
            std::env::consts::ARCH,
            minute_utc_timestamp(),
            stats.total,
            stats.ok,
            stats.fail,
            stats.unknown
        ));
        for e in &entries {
            text.push_str(&Self::format_line(e));
            text.push('\n');
        }
        let stamp = Utc::now().format("%Y%m%d-%H%MZ");
        let path = self.dir.join(format!("snapshot-{stamp}.txt"));
        fs::write(&path, text.as_bytes())?;
        Ok(RearviewSnapshot {
            ok: true,
            count: entries.len(),
            stats,
            snapshot_text: text,
            file_path: path.to_string_lossy().into_owned(),
        })
    }
}

fn minute_utc_timestamp() -> String {
    Utc::now().format("%Y-%m-%dT%H:%MZ").to_string()
}

fn next_entry_id() -> String {
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = Utc::now().timestamp_nanos_opt().unwrap_or(1) as u64;
    let mixed = nanos ^ seq.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (std::process::id() as u64);
    format!("rv_{:08x}", mixed as u32)
}

fn compute_stats<'a>(iter: impl Iterator<Item = &'a RearviewEntry>) -> RearviewStats {
    let mut stats = RearviewStats::default();
    for e in iter {
        stats.total += 1;
        match e.receipt.as_str() {
            "✓" => stats.ok += 1,
            "!" => stats.fail += 1,
            _ => stats.unknown += 1,
        }
    }
    stats
}

fn load_tail(file: &Path) -> (VecDeque<RearviewEntry>, usize) {
    let Ok(f) = fs::File::open(file) else {
        return (VecDeque::new(), 0);
    };
    let reader = BufReader::new(f);
    let mut entries = VecDeque::new();
    let mut total_lines = 0usize;
    for line in reader.lines().map_while(Result::ok) {
        total_lines += 1;
        if let Ok(entry) = serde_json::from_str::<RearviewEntry>(&line)
            && entry.id.starts_with("rv_")
            && matches!(entry.receipt.as_str(), "✓" | "!" | "?")
        {
            entries.push_back(entry);
            while entries.len() > MAX_ENTRIES {
                entries.pop_front();
            }
        }
    }
    (entries, total_lines)
}

fn compact_file(file: &Path, entries: &VecDeque<RearviewEntry>) -> Result<()> {
    let tmp = file.with_extension("jsonl.tmp");
    {
        let mut f = fs::File::create(&tmp)?;
        for entry in entries {
            let line = serde_json::to_string(entry)?;
            writeln!(f, "{line}")?;
        }
        f.flush()?;
    }
    fs::rename(&tmp, file)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn receipt_downgrade_is_monotonic() {
        assert_eq!(Receipt::Ok.downgrade(Receipt::Unknown), Receipt::Unknown);
        assert_eq!(Receipt::Ok.downgrade(Receipt::Fail), Receipt::Fail);
        assert_eq!(Receipt::Unknown.downgrade(Receipt::Ok), Receipt::Unknown);
        assert_eq!(Receipt::Fail.downgrade(Receipt::Ok), Receipt::Fail);
        assert_eq!(Receipt::Fail.downgrade(Receipt::Unknown), Receipt::Fail);
    }

    #[test]
    fn timestamp_is_minute_granularity_utc() {
        let ts = minute_utc_timestamp();
        assert_eq!(ts.len(), 17, "expected YYYY-MM-DDTHH:MMZ, got {ts}");
        assert!(ts.ends_with('Z'));
        assert_eq!(&ts[10..11], "T");
        assert_eq!(&ts[13..14], ":");
    }

    #[test]
    fn ledger_persists_reloads_and_freezes_public_columns_only() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let ledger = RearviewLedger::new(dir.path());
        assert!(ledger.record(&[], Receipt::Ok).is_none());
        let e1 = ledger
            .record(&[Waypoint::Assistant, Waypoint::Provider], Receipt::Ok)
            .unwrap();
        let e2 = ledger
            .record(&[Waypoint::Mcp, Waypoint::Auth], Receipt::Fail)
            .unwrap();
        let _e3 = ledger
            .record(&[Waypoint::Sync, Waypoint::Webdav], Receipt::Unknown)
            .unwrap();

        assert_eq!(e1.chain, "assistant>provider");
        assert_eq!(e2.receipt, "!");

        let reloaded = RearviewLedger::new(dir.path());
        let stats = reloaded.stats();
        assert_eq!(
            stats,
            RearviewStats {
                total: 3,
                ok: 1,
                fail: 1,
                unknown: 1,
            }
        );

        let snap = reloaded.freeze_snapshot(10)?;
        assert!(snap.ok);
        assert_eq!(snap.count, 3);
        assert!(snap.snapshot_text.contains("assistant>provider ✓"));
        assert!(snap.snapshot_text.contains("mcp>auth !"));
        assert!(snap.snapshot_text.contains("sync>webdav ?"));
        assert!(Path::new(&snap.file_path).is_file());
        Ok(())
    }
}
