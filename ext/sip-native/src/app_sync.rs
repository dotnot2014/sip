/**
 * [INPUT]: rss_unsubscribe 按本机源 ID 应用远端删除时间。depends on state::SipState, rss_db::{RssDb, PersonalFeed, HighlightItem, SyncedQiaomuOverride, SyncedArticleMeta}, webdav_client::SyncTransport, book_db::sha256_bytes, subcast_core::{db, model::Show, vocab}, rusqlite, serde_json, chrono
 * [OUTPUT]: 同步音频随听字幕开关。exports AppSyncScopes, AppSyncReport, sync_all_domains, clear_app_sync_marks, synced_settings_changed
 * [POS]: Full-app multi-device synchronization engine in ext/sip-native syncing subscriptions, media shows, reading state/bookmarks, cross-modal highlights, FSRS vocabulary + known words, and AI reading memory (MEMORY.md) over zero-server SyncTransport (local cloud folder or WebDAV) with per-domain ETag fast-paths and conflict-free semantic merging
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_db::sha256_bytes;
use crate::rss_db::{HighlightItem, PersonalFeed, SyncedArticleMeta, SyncedQiaomuOverride};
use crate::state::SipState;
use crate::webdav_client::SyncTransport;
use anyhow::Result;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use subcast_core::{db as media_db, model::Show, vocab};

const APP_SYNC_MARKS_KEY: &str = "app_sync_marks_v1";
const SYNC_DIR: &str = "_sip/sync";
const PATH_SUBSCRIPTIONS: &str = "_sip/sync/subscriptions.json";
const PATH_MEDIA_SHOWS: &str = "_sip/sync/media_shows.json";
const PATH_READING_STATE: &str = "_sip/sync/reading_state.json";
const PATH_HIGHLIGHTS: &str = "_sip/sync/highlights.json";
const PATH_VOCAB: &str = "_sip/sync/vocab.json";
const PATH_MEMORY: &str = "_sip/sync/memory.json";
const PATH_SETTINGS: &str = "_sip/sync/settings.json";

const READ_STATE_WINDOW_MS: i64 = 180 * 24 * 60 * 60 * 1000;
const READ_STATE_MAX_ITEMS: usize = 50_000;

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppSyncScopes {
    #[serde(default = "default_true")]
    pub books: bool,
    #[serde(default = "default_true")]
    pub subscriptions: bool,
    #[serde(default = "default_true")]
    pub media_shows: bool,
    #[serde(default = "default_true")]
    pub reading_state: bool,
    #[serde(default = "default_true")]
    pub highlights: bool,
    #[serde(default = "default_true")]
    pub vocab: bool,
    #[serde(default = "default_true")]
    pub memory: bool,
    #[serde(default = "default_true")]
    pub settings: bool,
}

impl Default for AppSyncScopes {
    fn default() -> Self {
        Self {
            books: true,
            subscriptions: true,
            media_shows: true,
            reading_state: true,
            highlights: true,
            vocab: true,
            memory: true,
            settings: true,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSyncReport {
    pub subscriptions_synced: usize,
    pub media_shows_synced: usize,
    pub reading_state_synced: usize,
    pub highlights_synced: usize,
    pub vocab_synced: usize,
    pub memory_synced: bool,
    #[serde(default)]
    pub settings_synced: bool,
    pub subscriptions_changed_local: bool,
    pub media_shows_changed_local: bool,
    pub reading_state_changed_local: bool,
    pub highlights_changed_local: bool,
    pub vocab_changed_local: bool,
    pub memory_changed_local: bool,
    #[serde(default)]
    pub settings_changed_local: bool,
    #[serde(default)]
    pub any_pushed: bool,
    #[serde(default)]
    pub added_media_show_ids: Vec<String>,
    #[serde(default)]
    pub removed_media_show_ids: Vec<String>,
    #[serde(default)]
    pub added_personal_feed_ids: Vec<String>,
    #[serde(default)]
    pub removed_personal_feed_ids: Vec<String>,
}

impl AppSyncReport {
    pub fn any_activity(&self) -> bool {
        self.subscriptions_synced > 0
            || self.media_shows_synced > 0
            || self.reading_state_synced > 0
            || self.highlights_synced > 0
            || self.vocab_synced > 0
            || self.memory_synced
            || self.settings_synced
    }

    pub fn format_parts(&self) -> Vec<String> {
        let mut parts = Vec::new();
        if self.subscriptions_synced > 0 {
            parts.push(format!("订阅 {} 项", self.subscriptions_synced));
        }
        if self.media_shows_synced > 0 {
            parts.push(format!("视听节目 {} 个", self.media_shows_synced));
        }
        if self.reading_state_synced > 0 {
            parts.push(format!("阅读状态 {} 条", self.reading_state_synced));
        }
        if self.highlights_synced > 0 {
            parts.push(format!("金句 {} 条", self.highlights_synced));
        }
        if self.vocab_synced > 0 {
            parts.push(format!("生词 {} 个", self.vocab_synced));
        }
        if self.memory_synced {
            parts.push("阅读记忆已更新".to_string());
        }
        if self.settings_synced {
            parts.push("阅读设置已同步".to_string());
        }
        parts
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct DomainSyncMark {
    #[serde(default)]
    local_sig: String,
    #[serde(default)]
    remote_etag: String,
    #[serde(default)]
    last_hash: String,
}

fn load_marks(state: &SipState) -> HashMap<String, DomainSyncMark> {
    state
        .rss_db
        .lock()
        .get_kv(APP_SYNC_MARKS_KEY)
        .and_then(|raw| serde_json::from_str::<HashMap<String, DomainSyncMark>>(&raw).ok())
        .unwrap_or_default()
}

fn save_marks(state: &SipState, marks: &HashMap<String, DomainSyncMark>) {
    if let Ok(raw) = serde_json::to_string(marks) {
        let _ = state.rss_db.lock().set_kv(APP_SYNC_MARKS_KEY, &raw);
    }
}

pub fn clear_app_sync_marks(state: &SipState) {
    let _ = state.rss_db.lock().set_kv(APP_SYNC_MARKS_KEY, "{}");
}

pub fn local_app_dirty(state: &SipState, scopes: &AppSyncScopes) -> bool {
    let marks = load_marks(state);
    let check = |key: &str, sig: String| -> bool {
        match marks.get(key) {
            Some(m) => m.local_sig != sig,
            None => true,
        }
    };
    if scopes.subscriptions {
        if let Ok(v) = collect_local_subscriptions(state) {
            if check("subscriptions", json_sig(&v)) {
                return true;
            }
        }
    }
    if scopes.media_shows {
        if let Ok(v) = collect_local_media_shows(state) {
            if check("media_shows", json_sig(&v)) {
                return true;
            }
        }
    }
    if scopes.reading_state {
        if let Ok(v) = collect_local_reading_state(state) {
            if check("reading_state", json_sig(&v)) {
                return true;
            }
        }
    }
    if scopes.highlights {
        if let Ok(v) = collect_local_highlights(state) {
            if check("highlights", json_sig(&v)) {
                return true;
            }
        }
    }
    if scopes.vocab {
        if let Ok(v) = collect_local_vocab(state) {
            if check("vocab", json_sig(&v)) {
                return true;
            }
        }
    }
    if scopes.memory {
        let v = collect_local_memory(state);
        if check("memory", json_sig(&v)) {
            return true;
        }
    }
    if scopes.settings {
        let v = collect_local_settings(state);
        if check("settings", json_sig(&v)) {
            return true;
        }
    }
    false
}

fn json_sig<T: Serialize>(v: &T) -> String {
    serde_json::to_vec(v)
        .map(|b| sha256_bytes(&b))
        .unwrap_or_default()
}

async fn fast_path_unchanged(
    client: &SyncTransport,
    remote_path: &str,
    local_sig: &str,
    mark: Option<&DomainSyncMark>,
    force: bool,
) -> bool {
    if force {
        return false;
    }
    let Some(m) = mark else {
        return false;
    };
    if m.local_sig != local_sig || m.remote_etag.is_empty() {
        return false;
    }
    if let Ok(Some(head)) = client.head(remote_path).await {
        if head.etag.as_deref() == Some(m.remote_etag.as_str()) {
            return true;
        }
    }
    false
}

pub async fn sync_all_domains(
    state: &SipState,
    client: &SyncTransport,
    scopes: &AppSyncScopes,
    force: bool,
) -> Result<AppSyncReport> {
    let any_enabled = scopes.subscriptions
        || scopes.media_shows
        || scopes.reading_state
        || scopes.highlights
        || scopes.vocab
        || scopes.memory
        || scopes.settings;
    if !any_enabled {
        return Ok(AppSyncReport::default());
    }

    let mut marks = load_marks(state);
    let mut dir_ensured = false;
    let mut report = AppSyncReport::default();

    if scopes.subscriptions {
        if !dir_ensured {
            ensure_sync_dir(client).await?;
            dir_ensured = true;
        }
        sync_subscriptions(state, client, &mut marks, force, &mut report).await?;
    }
    if scopes.media_shows {
        if !dir_ensured {
            ensure_sync_dir(client).await?;
            dir_ensured = true;
        }
        sync_media_shows(state, client, &mut marks, force, &mut report).await?;
    }
    if scopes.reading_state {
        if !dir_ensured {
            ensure_sync_dir(client).await?;
            dir_ensured = true;
        }
        sync_reading_state(state, client, &mut marks, force, &mut report).await?;
    }
    if scopes.highlights {
        if !dir_ensured {
            ensure_sync_dir(client).await?;
            dir_ensured = true;
        }
        sync_highlights(state, client, &mut marks, force, &mut report).await?;
    }
    if scopes.vocab {
        if !dir_ensured {
            ensure_sync_dir(client).await?;
            dir_ensured = true;
        }
        sync_vocab(state, client, &mut marks, force, &mut report).await?;
    }
    if scopes.memory {
        if !dir_ensured {
            ensure_sync_dir(client).await?;
            dir_ensured = true;
        }
        sync_memory(state, client, &mut marks, force, &mut report).await?;
    }
    if scopes.settings {
        if !dir_ensured {
            ensure_sync_dir(client).await?;
        }
        sync_settings(state, client, &mut marks, force, &mut report).await?;
    }

    save_marks(state, &marks);
    Ok(report)
}

async fn ensure_sync_dir(client: &SyncTransport) -> Result<()> {
    let _ = client.ensure_root_dir().await?;
    client.ensure_dir("_sip").await?;
    client.ensure_dir(SYNC_DIR).await?;
    Ok(())
}

// ── 1. Subscriptions & Folders ───────────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SubscriptionsPayload {
    #[serde(default = "default_v1")]
    version: u32,
    #[serde(default)]
    updated_at: i64,
    #[serde(default)]
    personal_feeds: BTreeMap<String, PersonalFeed>,
    #[serde(default)]
    deleted_feeds: BTreeMap<String, i64>,
    #[serde(default)]
    deleted_feed_urls: BTreeMap<String, i64>,
    #[serde(default)]
    qiaomu_overrides: BTreeMap<String, SyncedQiaomuOverride>,
    #[serde(default)]
    feed_folders: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    folder_parents: BTreeMap<String, String>,
    #[serde(default)]
    deleted_folders: BTreeMap<String, i64>,
    #[serde(default)]
    media_show_groups: BTreeMap<String, String>,
    #[serde(default)]
    media_show_names: BTreeMap<String, String>,
    #[serde(default)]
    subscription_order: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    org_updated_at: i64,
}

fn default_v1() -> u32 {
    1
}

fn norm_url(url: &str) -> String {
    url.trim().to_ascii_lowercase()
}

fn collect_local_subscriptions(state: &SipState) -> Result<SubscriptionsPayload> {
    let db = state.rss_db.lock();
    let feeds = db.list_personal_feeds()?;
    let mut feed_map = BTreeMap::new();
    for mut f in feeds {
        // Strip volatile per-device counters/errors from sync signature
        f.unread_count = 0;
        f.article_count = 0;
        f.latest_published_ts = 0;
        f.last_error = None;
        feed_map.insert(norm_url(&f.url), f);
    }
    let active_ids: HashSet<String> = feed_map.values().map(|f| f.id.clone()).collect();
    let deleted_feeds: BTreeMap<String, i64> = db
        .list_sync_tombstones("feed")
        .into_iter()
        .filter(|(id, ts)| {
            !active_ids.contains(id)
                || feed_map
                    .values()
                    .find(|f| &f.id == id)
                    .is_none_or(|f| f.updated_at.max(f.created_at) < *ts)
        })
        .collect();
    let deleted_feed_urls: BTreeMap<String, i64> = db
        .list_sync_tombstones("feed_url")
        .into_iter()
        .filter(|(url, ts)| {
            let k = norm_url(url);
            feed_map
                .get(&k)
                .is_none_or(|f| f.updated_at.max(f.created_at) < *ts)
        })
        .collect();
    let qiaomu_overrides: BTreeMap<String, SyncedQiaomuOverride> = db
        .list_qiaomu_source_overrides()?
        .into_iter()
        .map(|o| (o.id.clone(), o))
        .collect();
    let feed_folders = db.list_feed_folders();
    let folder_parents = db.get_feed_folder_parents();
    let deleted_folders: BTreeMap<String, i64> = db
        .list_sync_tombstones("folder")
        .into_iter()
        .filter(|(name, _)| !feed_folders.contains(name))
        .collect();
    let media_show_groups = db.get_media_show_groups();
    let media_show_names = db.get_media_show_names();
    let subscription_order = db.get_subscription_order();
    let org_updated_at = db
        .get_kv("subscriptions_org_updated_at")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or_else(|| {
            feed_map
                .values()
                .map(|f| f.updated_at.max(f.created_at))
                .max()
                .unwrap_or(0)
        });
    Ok(SubscriptionsPayload {
        version: 1,
        updated_at: org_updated_at,
        personal_feeds: feed_map,
        deleted_feeds,
        deleted_feed_urls,
        qiaomu_overrides,
        feed_folders,
        folder_parents,
        deleted_folders,
        media_show_groups,
        media_show_names,
        subscription_order,
        org_updated_at,
    })
}

async fn sync_subscriptions(
    state: &SipState,
    client: &SyncTransport,
    marks: &mut HashMap<String, DomainSyncMark>,
    force: bool,
    report: &mut AppSyncReport,
) -> Result<()> {
    let local = collect_local_subscriptions(state)?;
    let local_sig = json_sig(&local);
    if fast_path_unchanged(
        client,
        PATH_SUBSCRIPTIONS,
        &local_sig,
        marks.get("subscriptions"),
        force,
    )
    .await
    {
        return Ok(());
    }

    let remote_opt = client.get_bytes(PATH_SUBSCRIPTIONS).await?;
    let (remote, remote_etag) = match remote_opt {
        Some((bytes, etag)) if !bytes.is_empty() => (
            serde_json::from_slice::<SubscriptionsPayload>(&bytes).unwrap_or_default(),
            etag.unwrap_or_default(),
        ),
        Some((_, etag)) => (SubscriptionsPayload::default(), etag.unwrap_or_default()),
        None => (SubscriptionsPayload::default(), String::new()),
    };
    let remote_sig = json_sig(&remote);

    // Merge tombstones
    let mut del_ids = local.deleted_feeds.clone();
    for (k, v) in &remote.deleted_feeds {
        let e = del_ids.entry(k.clone()).or_insert(0);
        if *v > *e {
            *e = *v;
        }
    }
    let mut del_urls = local.deleted_feed_urls.clone();
    for (k, v) in &remote.deleted_feed_urls {
        let e = del_urls.entry(k.clone()).or_insert(0);
        if *v > *e {
            *e = *v;
        }
    }

    // Merge personal feeds keyed by normalized URL
    let mut merged_feeds = BTreeMap::<String, PersonalFeed>::new();
    let all_url_keys: HashSet<String> = local
        .personal_feeds
        .keys()
        .chain(remote.personal_feeds.keys())
        .cloned()
        .collect();
    let mut local_upserts = Vec::new();
    let mut local_deletes = Vec::new();
    let mut newly_added_feed_ids: Vec<String> = Vec::new();

    for url_key in all_url_keys {
        let l = local.personal_feeds.get(&url_key);
        let r = remote.personal_feeds.get(&url_key);
        let winner = match (l, r) {
            (Some(lf), Some(rf)) => {
                let l_ts = lf.updated_at.max(lf.created_at);
                let r_ts = rf.updated_at.max(rf.created_at);
                if r_ts > l_ts {
                    rf.clone()
                } else {
                    lf.clone()
                }
            }
            (Some(lf), None) => lf.clone(),
            (None, Some(rf)) => rf.clone(),
            (None, None) => continue,
        };
        let feed_ts = winner.updated_at.max(winner.created_at);
        let del_ts = del_urls
            .get(&url_key)
            .copied()
            .unwrap_or(0)
            .max(del_ids.get(&winner.id).copied().unwrap_or(0));
        if del_ts > feed_ts {
            if let Some(lf) = l {
                local_deletes.push((lf.id.clone(), del_ts));
            }
            continue;
        }
        del_urls.remove(&url_key);
        del_ids.remove(&winner.id);
        let need_local_write = match l {
            None => {
                newly_added_feed_ids.push(winner.id.clone());
                true
            }
            Some(lf) => {
                lf.title != winner.title
                    || lf.group_name != winner.group_name
                    || lf.platform != winner.platform
                    || lf.handle != winner.handle
            }
        };
        if need_local_write {
            local_upserts.push(winner.clone());
        }
        merged_feeds.insert(url_key, winner);
    }

    // Merge Qiaomu overrides
    let mut merged_qm = BTreeMap::<String, SyncedQiaomuOverride>::new();
    let all_qm: HashSet<String> = local
        .qiaomu_overrides
        .keys()
        .chain(remote.qiaomu_overrides.keys())
        .cloned()
        .collect();
    let mut qm_apply = Vec::new();
    for id in all_qm {
        let l = local.qiaomu_overrides.get(&id);
        let r = remote.qiaomu_overrides.get(&id);
        let winner = match (l, r) {
            (Some(lo), Some(ro)) => {
                if ro.updated_at > lo.updated_at {
                    ro.clone()
                } else {
                    lo.clone()
                }
            }
            (Some(lo), None) => lo.clone(),
            (None, Some(ro)) => ro.clone(),
            (None, None) => continue,
        };
        if match l {
            None => true,
            Some(lo) => {
                lo.subscribed != winner.subscribed
                    || lo.custom_name != winner.custom_name
                    || lo.group_name != winner.group_name
            }
        } {
            qm_apply.push(winner.clone());
        }
        merged_qm.insert(id, winner);
    }

    // Merge folder tombstones so deleted/renamed folders never resurrect across devices,
    // while allowing a genuinely recreated folder (newer org_updated_at) to clear its old tombstone.
    let mut del_folders = local.deleted_folders.clone();
    for (name, ts) in &remote.deleted_folders {
        let entry = del_folders.entry(name.clone()).or_insert(*ts);
        if *ts > *entry {
            *entry = *ts;
        }
    }
    del_folders.retain(|name, &mut del_ts| {
        let local_recreated = local.feed_folders.contains(name)
            && !local.deleted_folders.contains_key(name)
            && local.org_updated_at > del_ts;
        let remote_recreated = remote.feed_folders.contains(name)
            && !remote.deleted_folders.contains_key(name)
            && remote.org_updated_at > del_ts;
        !(local_recreated || remote_recreated)
    });

    // Merge folders (union preserving order, minus deleted tombstones) + show groups/names + subscription order
    let mut merged_folders: Vec<String> = Vec::new();
    for f in local.feed_folders.iter().chain(remote.feed_folders.iter()) {
        if del_folders.contains_key(f) {
            continue;
        }
        if !merged_folders.contains(f) {
            merged_folders.push(f.clone());
        }
    }
    let remote_org_newer = remote.org_updated_at > local.org_updated_at;
    let (mut merged_folder_parents, loser_parents, winner_folders) = if remote_org_newer {
        (
            remote.folder_parents.clone(),
            &local.folder_parents,
            &remote.feed_folders,
        )
    } else {
        (
            local.folder_parents.clone(),
            &remote.folder_parents,
            &local.feed_folders,
        )
    };
    for (child, parent) in loser_parents {
        if !merged_folder_parents.contains_key(child) && !winner_folders.contains(child) {
            merged_folder_parents.insert(child.clone(), parent.clone());
        }
    }
    merged_folder_parents =
        crate::rss_db::sanitize_folder_parents(&merged_folders, merged_folder_parents);
    let mut merged_show_groups = local.media_show_groups.clone();
    for (k, v) in &remote.media_show_groups {
        if remote_org_newer || !merged_show_groups.contains_key(k) {
            merged_show_groups.insert(k.clone(), v.clone());
        }
    }
    let mut merged_show_names = local.media_show_names.clone();
    for (k, v) in &remote.media_show_names {
        if remote_org_newer || !merged_show_names.contains_key(k) {
            merged_show_names.insert(k.clone(), v.clone());
        }
    }
    let merged_order = if remote_org_newer && !remote.subscription_order.is_empty() {
        remote.subscription_order.clone()
    } else if !local.subscription_order.is_empty() {
        local.subscription_order.clone()
    } else {
        remote.subscription_order.clone()
    };

    let merged = SubscriptionsPayload {
        version: 1,
        updated_at: local.updated_at.max(remote.updated_at),
        personal_feeds: merged_feeds,
        deleted_feeds: del_ids.clone(),
        deleted_feed_urls: del_urls.clone(),
        qiaomu_overrides: merged_qm,
        feed_folders: merged_folders.clone(),
        folder_parents: merged_folder_parents.clone(),
        deleted_folders: del_folders.clone(),
        media_show_groups: merged_show_groups.clone(),
        media_show_names: merged_show_names.clone(),
        subscription_order: merged_order.clone(),
        org_updated_at: local.org_updated_at.max(remote.org_updated_at),
    };

    let mut local_changes = local_upserts.len() + local_deletes.len() + qm_apply.len();
    let removed_feed_ids: Vec<String> = local_deletes.iter().map(|(id, _)| id.clone()).collect();
    {
        let db = state.rss_db.lock();
        let _ = db.merge_sync_tombstones("feed", &del_ids.into_iter().collect());
        let _ = db.merge_sync_tombstones("feed_url", &del_urls.into_iter().collect());
        let _ = db.merge_sync_tombstones("folder", &del_folders.into_iter().collect());
        for (url_key, winner) in &merged.personal_feeds {
            let _ = db.clear_sync_tombstone("feed", &winner.id);
            let _ = db.clear_sync_tombstone("feed_url", url_key);
        }
        for folder in &merged_folders {
            let _ = db.clear_sync_tombstone("folder", folder);
        }
        for (fid, deleted_at) in &local_deletes {
            db.unsubscribe_synced(fid, *deleted_at)?;
        }
        for feed in &local_upserts {
            let _ = db.upsert_personal_feed_raw(feed);
        }
        for o in &qm_apply {
            let _ = db.apply_qiaomu_source_override(o);
        }
        if merged_folders != local.feed_folders {
            let _ = db.set_kv("feed_folders", &serde_json::to_string(&merged_folders)?);
            local_changes += 1;
        }
        if merged_folder_parents != local.folder_parents {
            let _ = db.set_kv(
                "feed_folder_parents",
                &serde_json::to_string(&merged_folder_parents)?,
            );
            local_changes += 1;
        }
        if merged_show_groups != local.media_show_groups {
            let _ = db.set_kv(
                "media_show_groups",
                &serde_json::to_string(&merged_show_groups)?,
            );
            local_changes += 1;
        }
        if merged_show_names != local.media_show_names {
            let _ = db.set_kv(
                "media_show_names",
                &serde_json::to_string(&merged_show_names)?,
            );
            local_changes += 1;
        }
        if merged_order != local.subscription_order {
            let _ = db.set_subscription_order(&merged_order);
            local_changes += 1;
        }
    }

    report.added_personal_feed_ids = newly_added_feed_ids;
    report.removed_personal_feed_ids = removed_feed_ids;

    let merged_sig = json_sig(&merged);
    let mut final_etag = remote_etag;
    let mut pushed = false;
    if merged_sig != remote_sig || final_etag.is_empty() {
        let bytes = serde_json::to_vec(&merged)?;
        if let Some(et) = client
            .put_bytes(PATH_SUBSCRIPTIONS, bytes, "application/json")
            .await?
        {
            final_etag = et;
        }
        pushed = true;
        report.any_pushed = true;
    }

    if local_changes > 0 {
        report.subscriptions_changed_local = true;
        report.subscriptions_synced += local_changes;
    } else if pushed && !remote_sig.is_empty() && merged_sig != remote_sig {
        report.subscriptions_synced += merged.personal_feeds.len().max(1);
    }

    let post_sig = json_sig(&collect_local_subscriptions(state)?);
    marks.insert(
        "subscriptions".to_string(),
        DomainSyncMark {
            local_sig: post_sig,
            remote_etag: final_etag,
            last_hash: merged_sig,
        },
    );
    Ok(())
}

// ── 2. Media Shows (Podcast / YouTube / Bilibili) ────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncedMediaShow {
    id: String,
    kind: String,
    title: String,
    #[serde(default)]
    author: Option<String>,
    #[serde(default)]
    cover: Option<String>,
    feed_url: String,
    #[serde(default)]
    link: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    updated_at: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaShowsPayload {
    #[serde(default = "default_v1")]
    version: u32,
    #[serde(default)]
    shows: BTreeMap<String, SyncedMediaShow>,
    #[serde(default)]
    deleted_shows: BTreeMap<String, i64>,
}

fn collect_local_media_shows(state: &SipState) -> Result<MediaShowsPayload> {
    let conn = state.subcast.db.lock();
    let shows = media_db::list_shows(&conn)?;
    let mut alive_ts_map: HashMap<String, i64> = HashMap::new();
    if let Ok(mut stmt) =
        conn.prepare("SELECT feed_url, updated_at FROM sync_subs WHERE deleted_at IS NULL")
    {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for (url, ts) in rows.flatten() {
                let k = norm_url(&url);
                if !k.is_empty() {
                    let e = alive_ts_map.entry(k).or_insert(0);
                    if ts > *e {
                        *e = ts;
                    }
                }
            }
        }
    }
    let mut map = BTreeMap::new();
    for s in shows {
        if s.kind == "single" || s.feed_url.trim().is_empty() {
            continue;
        }
        let key = norm_url(&s.feed_url);
        let updated_at = s
            .updated_at
            .max(alive_ts_map.get(&key).copied().unwrap_or(0));
        map.insert(
            key,
            SyncedMediaShow {
                id: s.id,
                kind: s.kind,
                title: s.title,
                author: s.author,
                cover: s.cover,
                feed_url: s.feed_url,
                link: s.link,
                description: s.description,
                updated_at,
            },
        );
    }
    let mut deleted = BTreeMap::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT feed_url, deleted_at FROM sync_subs WHERE deleted_at IS NOT NULL",
    ) {
        if let Ok(rows) = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        }) {
            for (url, ts) in rows.flatten() {
                let k = norm_url(&url);
                if k.is_empty() {
                    continue;
                }
                if map.get(&k).is_some_and(|show| show.updated_at >= ts) {
                    continue;
                }
                let e = deleted.entry(k).or_insert(0);
                if ts > *e {
                    *e = ts;
                }
            }
        }
    }
    Ok(MediaShowsPayload {
        version: 1,
        shows: map,
        deleted_shows: deleted,
    })
}

async fn sync_media_shows(
    state: &SipState,
    client: &SyncTransport,
    marks: &mut HashMap<String, DomainSyncMark>,
    force: bool,
    report: &mut AppSyncReport,
) -> Result<()> {
    let local = collect_local_media_shows(state)?;
    let local_sig = json_sig(&local);
    if fast_path_unchanged(
        client,
        PATH_MEDIA_SHOWS,
        &local_sig,
        marks.get("media_shows"),
        force,
    )
    .await
    {
        return Ok(());
    }

    let remote_opt = client.get_bytes(PATH_MEDIA_SHOWS).await?;
    let (remote, remote_etag) = match remote_opt {
        Some((bytes, etag)) if !bytes.is_empty() => (
            serde_json::from_slice::<MediaShowsPayload>(&bytes).unwrap_or_default(),
            etag.unwrap_or_default(),
        ),
        Some((_, etag)) => (MediaShowsPayload::default(), etag.unwrap_or_default()),
        None => (MediaShowsPayload::default(), String::new()),
    };
    let remote_sig = json_sig(&remote);

    let mut del_map = local.deleted_shows.clone();
    for (k, v) in &remote.deleted_shows {
        let e = del_map.entry(k.clone()).or_insert(0);
        if *v > *e {
            *e = *v;
        }
    }

    let all_keys: HashSet<String> = local
        .shows
        .keys()
        .chain(remote.shows.keys())
        .cloned()
        .collect();
    let mut merged_shows = BTreeMap::new();
    let mut to_upsert = Vec::new();
    let mut to_delete_ids = Vec::new();
    let mut newly_added_ids: Vec<String> = Vec::new();

    for key in all_keys {
        let l = local.shows.get(&key);
        let r = remote.shows.get(&key);
        let winner = match (l, r) {
            (Some(ls), Some(rs)) => {
                if rs.updated_at > ls.updated_at {
                    rs.clone()
                } else {
                    ls.clone()
                }
            }
            (Some(ls), None) => ls.clone(),
            (None, Some(rs)) => rs.clone(),
            (None, None) => continue,
        };
        let del_ts = del_map.get(&key).copied().unwrap_or(0);
        if del_ts > winner.updated_at {
            if let Some(ls) = l {
                to_delete_ids.push((ls.id.clone(), ls.feed_url.clone(), del_ts));
            }
            continue;
        }
        del_map.remove(&key);
        if l.is_none() {
            newly_added_ids.push(winner.id.clone());
            to_upsert.push(winner.clone());
        } else if l.map(|ls| ls.title != winner.title).unwrap_or(false) {
            to_upsert.push(winner.clone());
        }
        merged_shows.insert(key, winner);
    }

    let local_changes = to_upsert.len() + to_delete_ids.len();
    {
        let conn = state.subcast.db.lock();
        for (key, winner) in &merged_shows {
            let feed = winner.feed_url.trim();
            if feed.is_empty() {
                continue;
            }
            let _ = conn.execute(
                "DELETE FROM sync_subs WHERE LOWER(TRIM(feed_url)) = ?1 AND feed_url != ?2",
                params![key, feed],
            );
            let _ = conn.execute(
                "INSERT INTO sync_subs(feed_url, deleted_at, updated_at) VALUES(?1, NULL, ?2)
                 ON CONFLICT(feed_url) DO UPDATE SET deleted_at = NULL, updated_at = MAX(updated_at, excluded.updated_at)
                 WHERE sync_subs.deleted_at IS NOT NULL",
                params![feed, winner.updated_at],
            );
        }
        for (key, del_ts) in &del_map {
            let _ = conn.execute(
                "DELETE FROM sync_subs WHERE LOWER(TRIM(feed_url)) = ?1 AND feed_url != ?1",
                params![key],
            );
            let _ = conn.execute(
                "INSERT INTO sync_subs(feed_url, deleted_at, updated_at) VALUES(?1, ?2, ?2)
                 ON CONFLICT(feed_url) DO UPDATE SET deleted_at = MAX(COALESCE(deleted_at, 0), excluded.deleted_at), updated_at = MAX(updated_at, excluded.updated_at)",
                params![key, del_ts],
            );
        }
        for (show_id, feed_url, del_ts) in &to_delete_ids {
            let feed = feed_url.trim();
            let _ = media_db::delete_show(&conn, show_id, None);
            let _ = conn.execute(
                "DELETE FROM sync_subs WHERE LOWER(TRIM(feed_url)) = LOWER(?1) AND feed_url != ?1",
                params![feed],
            );
            let _ = conn.execute(
                "INSERT OR REPLACE INTO sync_subs(feed_url, deleted_at, updated_at) VALUES(?1, ?2, ?2)",
                params![feed, del_ts],
            );
        }
        for s in &to_upsert {
            let show = Show {
                id: s.id.clone(),
                kind: s.kind.clone(),
                title: s.title.clone(),
                author: s.author.clone(),
                cover: s.cover.clone(),
                feed_url: s.feed_url.clone(),
                link: s.link.clone(),
                description: s.description.clone(),
                updated_at: s.updated_at,
                unplayed: 0,
                new_count: 0,
            };
            let _ = media_db::upsert_show(&conn, &show);
        }
    }

    report.added_media_show_ids = newly_added_ids;
    report.removed_media_show_ids = to_delete_ids
        .iter()
        .map(|(id, _, _)| id.clone())
        .collect();

    let merged = MediaShowsPayload {
        version: 1,
        shows: merged_shows,
        deleted_shows: del_map,
    };
    let merged_sig = json_sig(&merged);
    let mut final_etag = remote_etag;
    let mut pushed = false;
    if merged_sig != remote_sig || final_etag.is_empty() {
        let bytes = serde_json::to_vec(&merged)?;
        if let Some(et) = client
            .put_bytes(PATH_MEDIA_SHOWS, bytes, "application/json")
            .await?
        {
            final_etag = et;
        }
        pushed = true;
        report.any_pushed = true;
    }

    if local_changes > 0 {
        report.media_shows_changed_local = true;
        report.media_shows_synced += local_changes;
    } else if pushed && !remote_sig.is_empty() && merged_sig != remote_sig {
        report.media_shows_synced += merged.shows.len().max(1);
    }

    let post_sig = json_sig(&collect_local_media_shows(state)?);
    marks.insert(
        "media_shows".to_string(),
        DomainSyncMark {
            local_sig: post_sig,
            remote_etag: final_etag,
            last_hash: merged_sig,
        },
    );
    Ok(())
}

// ── 3. Reading State, Bookmarks & Article Meta ───────────────────────────────

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct SyncedBookmark {
    saved_at: i64,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadingStatePayload {
    #[serde(default = "default_v1")]
    version: u32,
    #[serde(default)]
    read_state: BTreeMap<String, i64>,
    #[serde(default)]
    bookmarks: BTreeMap<String, SyncedBookmark>,
    #[serde(default)]
    deleted_bookmarks: BTreeMap<String, i64>,
    #[serde(default)]
    article_meta: BTreeMap<String, SyncedArticleMeta>,
}

fn collect_local_reading_state(state: &SipState) -> Result<ReadingStatePayload> {
    let now = chrono::Utc::now().timestamp_millis();
    let min_ts = now - READ_STATE_WINDOW_MS;
    let db = state.rss_db.lock();
    let read_state: BTreeMap<String, i64> = db
        .list_all_read_state_recent(min_ts, READ_STATE_MAX_ITEMS)?
        .into_iter()
        .collect();
    let bookmarks: BTreeMap<String, SyncedBookmark> = db
        .list_all_bookmarks_raw()?
        .into_iter()
        .map(|(id, saved_at, note)| (id, SyncedBookmark { saved_at, note }))
        .collect();
    let deleted_bookmarks: BTreeMap<String, i64> = db
        .list_sync_tombstones("bookmark")
        .into_iter()
        .filter(|(id, ts)| bookmarks.get(id).is_none_or(|b| b.saved_at < *ts))
        .collect();
    let article_meta: BTreeMap<String, SyncedArticleMeta> = db
        .list_all_article_meta_raw()?
        .into_iter()
        .map(|m| (m.article_id.clone(), m))
        .collect();
    Ok(ReadingStatePayload {
        version: 1,
        read_state,
        bookmarks,
        deleted_bookmarks,
        article_meta,
    })
}

async fn sync_reading_state(
    state: &SipState,
    client: &SyncTransport,
    marks: &mut HashMap<String, DomainSyncMark>,
    force: bool,
    report: &mut AppSyncReport,
) -> Result<()> {
    let local = collect_local_reading_state(state)?;
    let local_sig = json_sig(&local);
    if fast_path_unchanged(
        client,
        PATH_READING_STATE,
        &local_sig,
        marks.get("reading_state"),
        force,
    )
    .await
    {
        return Ok(());
    }

    let remote_opt = client.get_bytes(PATH_READING_STATE).await?;
    let (remote, remote_etag) = match remote_opt {
        Some((bytes, etag)) if !bytes.is_empty() => (
            serde_json::from_slice::<ReadingStatePayload>(&bytes).unwrap_or_default(),
            etag.unwrap_or_default(),
        ),
        Some((_, etag)) => (ReadingStatePayload::default(), etag.unwrap_or_default()),
        None => (ReadingStatePayload::default(), String::new()),
    };
    let remote_sig = json_sig(&remote);

    // Merge read_state (monotonic union taking max read_at, bounded to window)
    let min_ts = chrono::Utc::now().timestamp_millis() - READ_STATE_WINDOW_MS;
    let mut merged_reads = local.read_state.clone();
    let mut reads_to_apply = Vec::new();
    for (id, &rts) in &remote.read_state {
        if rts < min_ts {
            continue;
        }
        let lts = merged_reads.get(id).copied().unwrap_or(0);
        if rts > lts {
            merged_reads.insert(id.clone(), rts);
            reads_to_apply.push((id.clone(), rts));
        }
    }
    if merged_reads.len() > READ_STATE_MAX_ITEMS {
        let mut pairs: Vec<(String, i64)> = merged_reads.into_iter().collect();
        pairs.sort_by(|a, b| b.1.cmp(&a.1));
        pairs.truncate(READ_STATE_MAX_ITEMS);
        merged_reads = pairs.into_iter().collect();
    }

    // Merge bookmarks + tombstones
    let mut del_bm = local.deleted_bookmarks.clone();
    for (k, &v) in &remote.deleted_bookmarks {
        let e = del_bm.entry(k.clone()).or_insert(0);
        if v > *e {
            *e = v;
        }
    }
    let all_bm_keys: HashSet<String> = local
        .bookmarks
        .keys()
        .chain(remote.bookmarks.keys())
        .cloned()
        .collect();
    let mut merged_bm = BTreeMap::new();
    let mut bm_upserts = Vec::new();
    let mut bm_deletes = Vec::new();
    for id in all_bm_keys {
        let l = local.bookmarks.get(&id);
        let r = remote.bookmarks.get(&id);
        let winner = match (l, r) {
            (Some(lb), Some(rb)) => {
                if rb.saved_at > lb.saved_at {
                    rb.clone()
                } else {
                    lb.clone()
                }
            }
            (Some(lb), None) => lb.clone(),
            (None, Some(rb)) => rb.clone(),
            (None, None) => continue,
        };
        let del_ts = del_bm.get(&id).copied().unwrap_or(0);
        if del_ts > winner.saved_at {
            if l.is_some() {
                bm_deletes.push(id);
            }
            continue;
        }
        del_bm.remove(&id);
        if l != Some(&winner) {
            bm_upserts.push((id.clone(), winner.clone()));
        }
        merged_bm.insert(id, winner);
    }

    // Merge article_meta
    let all_meta: HashSet<String> = local
        .article_meta
        .keys()
        .chain(remote.article_meta.keys())
        .cloned()
        .collect();
    let mut merged_meta = BTreeMap::new();
    let mut meta_upserts = Vec::new();
    for id in all_meta {
        let l = local.article_meta.get(&id);
        let r = remote.article_meta.get(&id);
        let winner = match (l, r) {
            (Some(lm), Some(rm)) => {
                if rm.updated_at > lm.updated_at {
                    rm.clone()
                } else {
                    lm.clone()
                }
            }
            (Some(lm), None) => lm.clone(),
            (None, Some(rm)) => rm.clone(),
            (None, None) => continue,
        };
        if l.map(|lm| {
            lm.labels != winner.labels
                || lm.doc_note != winner.doc_note
                || lm.triage_status != winner.triage_status
        })
        .unwrap_or(true)
        {
            meta_upserts.push(winner.clone());
        }
        merged_meta.insert(id, winner);
    }

    let local_changes = {
        let db = state.rss_db.lock();
        let _ = db.merge_sync_tombstones("bookmark", &del_bm.clone().into_iter().collect());
        for id in merged_bm.keys() {
            let _ = db.clear_sync_tombstone("bookmark", id);
        }
        let r_cnt = db.upsert_read_state_batch(&reads_to_apply)?;
        for (id, bm) in &bm_upserts {
            let _ = db.upsert_bookmark_raw(id, bm.saved_at, bm.note.as_deref());
        }
        for id in &bm_deletes {
            let _ = db.delete_bookmark_raw(id);
        }
        for m in &meta_upserts {
            let _ = db.upsert_article_meta_raw(m);
        }
        r_cnt + bm_upserts.len() + bm_deletes.len() + meta_upserts.len()
    };

    let merged = ReadingStatePayload {
        version: 1,
        read_state: merged_reads,
        bookmarks: merged_bm,
        deleted_bookmarks: del_bm,
        article_meta: merged_meta,
    };
    let merged_sig = json_sig(&merged);
    let mut final_etag = remote_etag;
    let mut pushed = false;
    if merged_sig != remote_sig || final_etag.is_empty() {
        let bytes = serde_json::to_vec(&merged)?;
        if let Some(et) = client
            .put_bytes(PATH_READING_STATE, bytes, "application/json")
            .await?
        {
            final_etag = et;
        }
        pushed = true;
        report.any_pushed = true;
    }

    if local_changes > 0 {
        report.reading_state_changed_local = true;
        report.reading_state_synced += local_changes;
    } else if pushed && !remote_sig.is_empty() && merged_sig != remote_sig {
        report.reading_state_synced += 1;
    }

    let post_sig = json_sig(&collect_local_reading_state(state)?);
    marks.insert(
        "reading_state".to_string(),
        DomainSyncMark {
            local_sig: post_sig,
            remote_etag: final_etag,
            last_hash: merged_sig,
        },
    );
    Ok(())
}

// ── 4. Cross-Modal Highlights (non-book) ─────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HighlightsPayload {
    #[serde(default = "default_v1")]
    version: u32,
    #[serde(default)]
    highlights: BTreeMap<String, HighlightItem>,
    #[serde(default)]
    deleted_highlights: BTreeMap<String, i64>,
}

fn collect_local_highlights(state: &SipState) -> Result<HighlightsPayload> {
    let db = state.rss_db.lock();
    let highlights: BTreeMap<String, HighlightItem> = db
        .list_all_non_book_highlights()?
        .into_iter()
        .map(|h| (h.id.clone(), h))
        .collect();
    let deleted_highlights: BTreeMap<String, i64> = db
        .list_sync_tombstones("highlight")
        .into_iter()
        .filter(|(id, ts)| highlights.get(id).is_none_or(|h| h.created_at < *ts))
        .collect();
    Ok(HighlightsPayload {
        version: 1,
        highlights,
        deleted_highlights,
    })
}

async fn sync_highlights(
    state: &SipState,
    client: &SyncTransport,
    marks: &mut HashMap<String, DomainSyncMark>,
    force: bool,
    report: &mut AppSyncReport,
) -> Result<()> {
    let local = collect_local_highlights(state)?;
    let local_sig = json_sig(&local);
    if fast_path_unchanged(
        client,
        PATH_HIGHLIGHTS,
        &local_sig,
        marks.get("highlights"),
        force,
    )
    .await
    {
        return Ok(());
    }

    let remote_opt = client.get_bytes(PATH_HIGHLIGHTS).await?;
    let (remote, remote_etag) = match remote_opt {
        Some((bytes, etag)) if !bytes.is_empty() => (
            serde_json::from_slice::<HighlightsPayload>(&bytes).unwrap_or_default(),
            etag.unwrap_or_default(),
        ),
        Some((_, etag)) => (HighlightsPayload::default(), etag.unwrap_or_default()),
        None => (HighlightsPayload::default(), String::new()),
    };
    let remote_sig = json_sig(&remote);

    let mut del_hl = local.deleted_highlights.clone();
    for (k, &v) in &remote.deleted_highlights {
        let e = del_hl.entry(k.clone()).or_insert(0);
        if v > *e {
            *e = v;
        }
    }

    let all_ids: HashSet<String> = local
        .highlights
        .keys()
        .chain(remote.highlights.keys())
        .cloned()
        .collect();
    let mut merged_hl = BTreeMap::new();
    let mut to_upsert = Vec::new();
    let mut to_delete = Vec::new();

    for id in all_ids {
        let l = local.highlights.get(&id);
        let r = remote.highlights.get(&id);
        let winner = match (l, r) {
            (Some(lh), Some(rh)) => {
                let mut m = lh.clone();
                if rh.note.len() > m.note.len() || (m.note.is_empty() && !rh.note.is_empty()) {
                    m.note = rh.note.clone();
                }
                if m.quote_zh.is_empty() && !rh.quote_zh.is_empty() {
                    m.quote_zh = rh.quote_zh.clone();
                }
                for tag in &rh.tags {
                    if !m.tags.contains(tag) {
                        m.tags.push(tag.clone());
                    }
                }
                if rh.color_updated_at > m.color_updated_at
                    || (rh.color_updated_at == m.color_updated_at && rh.created_at > m.created_at)
                {
                    m.color = rh.color.clone();
                    m.color_updated_at = rh.color_updated_at;
                }
                m
            }
            (Some(lh), None) => lh.clone(),
            (None, Some(rh)) => rh.clone(),
            (None, None) => continue,
        };
        let del_ts = del_hl.get(&id).copied().unwrap_or(0);
        if del_ts > winner.created_at {
            if l.is_some() {
                to_delete.push(id);
            }
            continue;
        }
        del_hl.remove(&id);
        let changed = match l {
            None => true,
            Some(lh) => {
                lh.note != winner.note
                    || lh.color != winner.color
                    || lh.color_updated_at != winner.color_updated_at
                    || lh.tags != winner.tags
                    || lh.quote_zh != winner.quote_zh
            }
        };
        if changed {
            to_upsert.push(winner.clone());
        }
        merged_hl.insert(id, winner);
    }

    let local_changes = to_upsert.len() + to_delete.len();
    {
        let db = state.rss_db.lock();
        let _ = db.merge_sync_tombstones("highlight", &del_hl.clone().into_iter().collect());
        for id in merged_hl.keys() {
            let _ = db.clear_sync_tombstone("highlight", id);
        }
        for id in &to_delete {
            let _ = db.delete_highlight_raw(id);
        }
        for h in &to_upsert {
            let _ = db.insert_highlight(h);
        }
    }

    let merged = HighlightsPayload {
        version: 1,
        highlights: merged_hl,
        deleted_highlights: del_hl,
    };
    let merged_sig = json_sig(&merged);
    let mut final_etag = remote_etag;
    let mut pushed = false;
    if merged_sig != remote_sig || final_etag.is_empty() {
        let bytes = serde_json::to_vec(&merged)?;
        if let Some(et) = client
            .put_bytes(PATH_HIGHLIGHTS, bytes, "application/json")
            .await?
        {
            final_etag = et;
        }
        pushed = true;
        report.any_pushed = true;
    }

    if local_changes > 0 {
        report.highlights_changed_local = true;
        report.highlights_synced += local_changes;
    } else if pushed && !remote_sig.is_empty() && merged_sig != remote_sig {
        report.highlights_synced += merged.highlights.len().max(1);
    }

    let post_sig = json_sig(&collect_local_highlights(state)?);
    marks.insert(
        "highlights".to_string(),
        DomainSyncMark {
            local_sig: post_sig,
            remote_etag: final_etag,
            last_hash: merged_sig,
        },
    );
    Ok(())
}

// ── 5. Vocabulary (FSRS Book + Known Words) ──────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VocabPayload {
    #[serde(default = "default_v1")]
    version: u32,
    #[serde(default)]
    words: BTreeMap<String, vocab::Word>,
    #[serde(default)]
    deleted_words: BTreeMap<String, i64>,
    #[serde(default)]
    log: BTreeMap<String, vocab::DayLog>,
    #[serde(default)]
    known: BTreeMap<String, i64>,
    #[serde(default)]
    known_words: BTreeMap<String, i64>,
    #[serde(default)]
    deleted_known_words: BTreeMap<String, i64>,
}

fn word_activity_ts(w: &vocab::Word) -> i64 {
    w.card.last_review.unwrap_or(0).max(w.added)
}

fn merge_two_words(a: &vocab::Word, b: &vocab::Word) -> vocab::Word {
    let a_rev = a.card.last_review.unwrap_or(0);
    let b_rev = b.card.last_review.unwrap_or(0);
    let b_wins_card = (b_rev, b.card.reps, b.added) > (a_rev, a.card.reps, a.added);
    let mut out = if b_wins_card { b.clone() } else { a.clone() };
    let other = if b_wins_card { a } else { b };
    if out.ipa.is_empty() && !other.ipa.is_empty() {
        out.ipa = other.ipa.clone();
    }
    if out.meaning.is_empty() && !other.meaning.is_empty() {
        out.meaning = other.meaning.clone();
    }
    if out.sentence.is_empty() && !other.sentence.is_empty() {
        out.sentence = other.sentence.clone();
        out.sentence_zh = other.sentence_zh.clone();
        out.episode_id = other.episode_id.clone();
        out.episode_title = other.episode_title.clone();
        out.show_title = other.show_title.clone();
        out.start = other.start;
        out.end = other.end;
    }
    if out.sentence_zh.is_none() && other.sentence_zh.is_some() {
        out.sentence_zh = other.sentence_zh.clone();
    }
    if out.source_url.is_none() && other.source_url.is_some() {
        out.source_url = other.source_url.clone();
    }
    if out.familiarity == 0 && other.familiarity > 0 {
        out.familiarity = other.familiarity;
    } else if other.familiarity > out.familiarity && b_wins_card {
        out.familiarity = other.familiarity;
    }
    for f in &other.forms {
        vocab::record_form(&mut out, f);
    }
    if !other.contexts.is_empty() {
        for c in other.contexts.iter().rev() {
            vocab::append_context(&mut out, c.clone());
        }
    } else if !other.sentence.trim().is_empty() {
        vocab::append_context(
            &mut out,
            vocab::WordContext {
                sentence: other.sentence.clone(),
                sentence_zh: other.sentence_zh.clone(),
                source_kind: vocab::infer_source_kind(
                    &other.episode_id,
                    other.show_title.as_deref(),
                    other.source_url.as_deref(),
                ),
                episode_id: other.episode_id.clone(),
                episode_title: other.episode_title.clone(),
                show_title: other.show_title.clone(),
                source_url: other.source_url.clone(),
                start: other.start,
                end: other.end,
                added: other.added,
                thumbnail: None,
            },
        );
    }
    out
}

fn collect_local_vocab(state: &SipState) -> Result<VocabPayload> {
    let vbook = vocab::load_book(&state.subcast).unwrap_or_default();
    let words: BTreeMap<String, vocab::Word> = vbook
        .words
        .into_values()
        .map(|w| (w.word.trim().to_ascii_lowercase(), w))
        .collect();
    let log: BTreeMap<String, vocab::DayLog> = vbook.log.into_iter().collect();
    let known: BTreeMap<String, i64> = vbook.known.into_iter().collect();
    let db = state.rss_db.lock();
    let known_words: BTreeMap<String, i64> = db.list_all_known_words_raw()?.into_iter().collect();
    let deleted_words: BTreeMap<String, i64> = db
        .list_sync_tombstones("vocab")
        .into_iter()
        .filter(|(k, ts)| {
            let by_key = words.get(k).is_some_and(|w| word_activity_ts(w) >= *ts);
            let by_id = words
                .values()
                .find(|w| &w.id == k)
                .is_some_and(|w| word_activity_ts(w) >= *ts);
            !(by_key || by_id)
        })
        .collect();
    let deleted_known_words: BTreeMap<String, i64> = db
        .list_sync_tombstones("known_word")
        .into_iter()
        .filter(|(k, ts)| known_words.get(k).copied().unwrap_or(0) < *ts)
        .collect();
    Ok(VocabPayload {
        version: 1,
        words,
        deleted_words,
        log,
        known,
        known_words,
        deleted_known_words,
    })
}

async fn sync_vocab(
    state: &SipState,
    client: &SyncTransport,
    marks: &mut HashMap<String, DomainSyncMark>,
    force: bool,
    report: &mut AppSyncReport,
) -> Result<()> {
    let local = collect_local_vocab(state)?;
    let local_sig = json_sig(&local);
    if fast_path_unchanged(client, PATH_VOCAB, &local_sig, marks.get("vocab"), force).await {
        return Ok(());
    }

    let remote_opt = client.get_bytes(PATH_VOCAB).await?;
    let (remote, remote_etag) = match remote_opt {
        Some((bytes, etag)) if !bytes.is_empty() => (
            serde_json::from_slice::<VocabPayload>(&bytes).unwrap_or_default(),
            etag.unwrap_or_default(),
        ),
        Some((_, etag)) => (VocabPayload::default(), etag.unwrap_or_default()),
        None => (VocabPayload::default(), String::new()),
    };
    let remote_sig = json_sig(&remote);

    // Merge tombstones
    let mut del_words = local.deleted_words.clone();
    for (k, &v) in &remote.deleted_words {
        let e = del_words.entry(k.clone()).or_insert(0);
        if v > *e {
            *e = v;
        }
    }
    let mut del_kw = local.deleted_known_words.clone();
    for (k, &v) in &remote.deleted_known_words {
        let e = del_kw.entry(k.clone()).or_insert(0);
        if v > *e {
            *e = v;
        }
    }

    // Merge words
    let all_word_keys: HashSet<String> = local
        .words
        .keys()
        .chain(remote.words.keys())
        .cloned()
        .collect();
    let mut merged_words = BTreeMap::new();
    let mut word_local_changes = 0usize;
    for key in all_word_keys {
        let l = local.words.get(&key);
        let r = remote.words.get(&key);
        let winner = match (l, r) {
            (Some(lw), Some(rw)) => merge_two_words(lw, rw),
            (Some(lw), None) => lw.clone(),
            (None, Some(rw)) => rw.clone(),
            (None, None) => continue,
        };
        let del_ts = del_words
            .get(&key)
            .copied()
            .unwrap_or(0)
            .max(del_words.get(&winner.id).copied().unwrap_or(0));
        if del_ts > word_activity_ts(&winner) {
            if l.is_some() {
                word_local_changes += 1;
            }
            continue;
        }
        del_words.remove(&key);
        del_words.remove(&winner.id);
        if l.map(|lw| json_sig(lw) != json_sig(&winner)).unwrap_or(true) {
            word_local_changes += 1;
        }
        merged_words.insert(key, winner);
    }

    // Merge review logs
    let mut merged_log = local.log.clone();
    for (day, rlog) in &remote.log {
        let entry = merged_log.entry(day.clone()).or_default();
        entry.r = entry.r.max(rlog.r);
        entry.a = entry.a.max(rlog.a);
        for id in &rlog.ids {
            if !entry.ids.contains(id) {
                entry.ids.push(id.clone());
            }
        }
    }

    // Merge known (subcast) + known_words (rss_db)
    let mut merged_known = local.known.clone();
    for (k, &v) in &remote.known {
        let e = merged_known.entry(k.clone()).or_insert(0);
        if v > *e {
            *e = v;
        }
    }
    let all_kw: HashSet<String> = local
        .known_words
        .keys()
        .chain(remote.known_words.keys())
        .cloned()
        .collect();
    let mut merged_kw = BTreeMap::new();
    let mut kw_upserts = Vec::new();
    let mut kw_deletes = Vec::new();
    for lemma in all_kw {
        let l = local.known_words.get(&lemma).copied();
        let r = remote.known_words.get(&lemma).copied();
        let ts = l.unwrap_or(0).max(r.unwrap_or(0));
        let del_ts = del_kw.get(&lemma).copied().unwrap_or(0);
        if del_ts > ts {
            if l.is_some() {
                kw_deletes.push(lemma);
            }
            continue;
        }
        del_kw.remove(&lemma);
        if l != Some(ts) {
            kw_upserts.push((lemma.clone(), ts));
        }
        merged_kw.insert(lemma, ts);
    }

    let local_changes = word_local_changes + kw_upserts.len() + kw_deletes.len();
    if word_local_changes > 0 || json_sig(&merged_log) != json_sig(&local.log) || merged_known != local.known {
        vocab::mutate_book(&state.subcast, |book| {
            book.words = merged_words
                .values()
                .map(|w| (w.id.clone(), w.clone()))
                .collect();
            book.log = merged_log.clone().into_iter().collect();
            book.known = merged_known.clone().into_iter().collect();
            Ok(())
        })?;
    }
    {
        let db = state.rss_db.lock();
        let _ = db.merge_sync_tombstones("vocab", &del_words.clone().into_iter().collect());
        let _ = db.merge_sync_tombstones("known_word", &del_kw.clone().into_iter().collect());
        for (k, w) in &merged_words {
            let _ = db.clear_sync_tombstone("vocab", k);
            let _ = db.clear_sync_tombstone("vocab", &w.id);
        }
        for lemma in merged_kw.keys() {
            let _ = db.clear_sync_tombstone("known_word", lemma);
        }
        for (lemma, ts) in &kw_upserts {
            let _ = db.upsert_known_word_raw(lemma, *ts);
        }
        for lemma in &kw_deletes {
            let _ = db.remove_known_word_raw(lemma);
        }
    }

    let merged = VocabPayload {
        version: 1,
        words: merged_words,
        deleted_words: del_words,
        log: merged_log,
        known: merged_known,
        known_words: merged_kw,
        deleted_known_words: del_kw,
    };
    let merged_sig = json_sig(&merged);
    let mut final_etag = remote_etag;
    let mut pushed = false;
    if merged_sig != remote_sig || final_etag.is_empty() {
        let bytes = serde_json::to_vec(&merged)?;
        if let Some(et) = client
            .put_bytes(PATH_VOCAB, bytes, "application/json")
            .await?
        {
            final_etag = et;
        }
        pushed = true;
        report.any_pushed = true;
    }

    if local_changes > 0 {
        report.vocab_changed_local = true;
        report.vocab_synced += local_changes;
    } else if pushed && !remote_sig.is_empty() && merged_sig != remote_sig {
        report.vocab_synced += merged.words.len().max(1);
    }

    let post_sig = json_sig(&collect_local_vocab(state)?);
    marks.insert(
        "vocab".to_string(),
        DomainSyncMark {
            local_sig: post_sig,
            remote_etag: final_etag,
            last_hash: merged_sig,
        },
    );
    Ok(())
}

// ── 6. AI Reading Memory (MEMORY.md) ─────────────────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MemoryPayload {
    #[serde(default = "default_v1")]
    version: u32,
    #[serde(default)]
    markdown: String,
    #[serde(default)]
    updated_at: i64,
}

fn collect_local_memory(state: &SipState) -> MemoryPayload {
    let db = state.rss_db.lock();
    let markdown = db.get_sip_settings().ai_memory_markdown;
    let updated_at = db
        .get_kv("ai_memory_updated_at")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or_else(|| if markdown.trim().is_empty() { 0 } else { 1 });
    MemoryPayload {
        version: 1,
        markdown,
        updated_at,
    }
}

async fn sync_memory(
    state: &SipState,
    client: &SyncTransport,
    marks: &mut HashMap<String, DomainSyncMark>,
    force: bool,
    report: &mut AppSyncReport,
) -> Result<()> {
    let local = collect_local_memory(state);
    let local_sig = json_sig(&local);
    if fast_path_unchanged(client, PATH_MEMORY, &local_sig, marks.get("memory"), force).await {
        return Ok(());
    }

    let remote_opt = client.get_bytes(PATH_MEMORY).await?;
    let (remote, remote_etag) = match remote_opt {
        Some((bytes, etag)) if !bytes.is_empty() => (
            serde_json::from_slice::<MemoryPayload>(&bytes).unwrap_or_default(),
            etag.unwrap_or_default(),
        ),
        Some((_, etag)) => (MemoryPayload::default(), etag.unwrap_or_default()),
        None => (MemoryPayload::default(), String::new()),
    };
    let remote_sig = json_sig(&remote);

    let local_hash = sha256_bytes(local.markdown.as_bytes());
    let remote_hash = sha256_bytes(remote.markdown.as_bytes());
    let base_hash = marks
        .get("memory")
        .map(|m| m.last_hash.as_str())
        .unwrap_or("");

    let (merged_md, merged_ts) = if local.markdown == remote.markdown {
        (local.markdown.clone(), local.updated_at.max(remote.updated_at))
    } else if remote.markdown.trim().is_empty() && remote.updated_at == 0 {
        (local.markdown.clone(), local.updated_at)
    } else if local.markdown.trim().is_empty() && local.updated_at == 0 {
        (remote.markdown.clone(), remote.updated_at)
    } else if !base_hash.is_empty() && local_hash == base_hash {
        // Only remote changed since last sync
        (remote.markdown.clone(), remote.updated_at)
    } else if !base_hash.is_empty() && remote_hash == base_hash {
        // Only local changed since last sync
        (local.markdown.clone(), local.updated_at)
    } else {
        // Both sides modified concurrently: keep newer as primary and preserve older cleanly
        let (primary, secondary) = if remote.updated_at > local.updated_at {
            (&remote.markdown, &local.markdown)
        } else {
            (&local.markdown, &remote.markdown)
        };
        let combined = if secondary.trim().is_empty() || primary.contains(secondary.trim()) {
            primary.clone()
        } else {
            format!(
                "{}\n\n---\n<!-- 另一设备同步冲突备份 -->\n{}",
                primary.trim_end(),
                secondary.trim()
            )
        };
        (
            combined,
            chrono::Utc::now()
                .timestamp_millis()
                .max(local.updated_at)
                .max(remote.updated_at),
        )
    };

    let local_changed = merged_md != local.markdown;
    if local_changed {
        let db = state.rss_db.lock();
        let mut settings = db.get_sip_settings();
        settings.ai_memory_markdown = merged_md.clone();
        db.save_sip_settings(&settings)?;
        let _ = db.set_kv("ai_memory_updated_at", &merged_ts.to_string());
    }

    let merged = MemoryPayload {
        version: 1,
        markdown: merged_md,
        updated_at: merged_ts,
    };
    let merged_sig = json_sig(&merged);
    let mut final_etag = remote_etag;
    let mut pushed = false;
    if merged_sig != remote_sig || final_etag.is_empty() {
        let bytes = serde_json::to_vec(&merged)?;
        if let Some(et) = client
            .put_bytes(PATH_MEMORY, bytes, "application/json")
            .await?
        {
            final_etag = et;
        }
        pushed = true;
        report.any_pushed = true;
    }

    if local_changed {
        report.memory_changed_local = true;
        report.memory_synced = true;
    } else if pushed && !remote_sig.is_empty() && merged_sig != remote_sig {
        report.memory_synced = true;
    }

    let post_local = collect_local_memory(state);
    let post_md_hash = sha256_bytes(post_local.markdown.as_bytes());
    marks.insert(
        "memory".to_string(),
        DomainSyncMark {
            local_sig: json_sig(&post_local),
            remote_etag: final_etag,
            last_hash: post_md_hash,
        },
    );
    Ok(())
}

// ── 7. Whitelisted Reading & UI Settings ─────────────────────────────────────

/// Explicit allowlist of portable SipSettings fields synced across devices.
/// Machine-local paths (posterDirectory, clipFolderPath), private bridges,
/// viewport pane widths, API keys, and AI memory (synced separately) are excluded.
const SYNCED_SETTINGS_ALLOWLIST: &[&str] = &[
    "fontFamily",
    "englishFontFamily",
    "englishFontSizeOffset",
    "fontSize",
    "lineHeight",
    "maxWidth",
    "showImages",
    "showDiscover",
    "showForYou",
    "showWalk",
    "showFeatured",
    "showBookshelf",
    "showClips",
    "showSaved",
    "showHighlights",
    "showVocab",
    "showSocial",
    "showStats",
    "showXBookmarks",
    "showAllSubs",
    "showLinkImports",
    "showLocalFiles",
    "showQiaomuCollection",
    "showHn",
    "socialViewMode",
    "listDensity",
    "showThumbnails",
    "showSummary",
    "subtitleMode",
    "subtitleOrder",
    "mediaLayout",
    "subtitleFontSize",
    "videoSubtitleOverlay",
    "audioSubtitles",
    "audioSubtitlesShowNext",
    "uiFontPreset",
    "uiFontZh",
    "uiFontEn",
    "uiFontMono",
    "uiFontScale",
    "autoGenerateCards",
    "autoGenerateDeep",
    "autoGenerateGuide",
    "autoTranslateSubtitles",
    "autoTranslateTitles",
    "autoBilingual",
    "bilingualDefaultMode",
    "bilingualOrder",
    "bilingualStyle",
    "bilingualTranslateStyle",
    "englishLevel",
    "autoFetchSubtitles",
    "posterAutoSave",
    "posterShowLogo",
    "posterRatio",
    "showRates",
    "readRate",
    "socialSidebarView",
    "socialOriginalOnly",
    "mutedSocialFeedIds",
    "sidebarSortMode",
    "streamSortMode",
    "sidebarPinnedKeys",
    "sidebarHiddenKeys",
    "sidebarSubGrouping",
    "cardAspectRatio",
    "cardTargetCount",
    "cardBrandMode",
    "cardBrandText",
    "dismissedTips",
];

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsSyncPayload {
    #[serde(default = "default_v1")]
    version: u32,
    #[serde(default)]
    values: BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    updated_at: i64,
}

fn extract_synced_settings(settings: &crate::rss_db::SipSettings) -> BTreeMap<String, serde_json::Value> {
    let mut out = BTreeMap::new();
    let Ok(serde_json::Value::Object(map)) = serde_json::to_value(settings) else {
        return out;
    };
    for &key in SYNCED_SETTINGS_ALLOWLIST {
        if let Some(val) = map.get(key) {
            out.insert(key.to_string(), val.clone());
        }
    }
    out
}

pub fn synced_settings_changed(
    prev: &crate::rss_db::SipSettings,
    next: &crate::rss_db::SipSettings,
) -> bool {
    extract_synced_settings(prev) != extract_synced_settings(next)
}

fn apply_synced_settings(
    base: &crate::rss_db::SipSettings,
    incoming: &BTreeMap<String, serde_json::Value>,
) -> Option<crate::rss_db::SipSettings> {
    let Ok(serde_json::Value::Object(mut map)) = serde_json::to_value(base) else {
        return None;
    };
    for &key in SYNCED_SETTINGS_ALLOWLIST {
        if let Some(val) = incoming.get(key) {
            map.insert(key.to_string(), val.clone());
        }
    }
    serde_json::from_value(serde_json::Value::Object(map)).ok()
}

fn collect_local_settings(state: &SipState) -> SettingsSyncPayload {
    let db = state.rss_db.lock();
    let settings = db.get_sip_settings();
    let updated_at = db
        .get_kv("sip_settings_updated_at")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(0);
    SettingsSyncPayload {
        version: 1,
        values: extract_synced_settings(&settings),
        updated_at,
    }
}

async fn sync_settings(
    state: &SipState,
    client: &SyncTransport,
    marks: &mut HashMap<String, DomainSyncMark>,
    force: bool,
    report: &mut AppSyncReport,
) -> Result<()> {
    let local = collect_local_settings(state);
    let local_sig = json_sig(&local);
    if fast_path_unchanged(client, PATH_SETTINGS, &local_sig, marks.get("settings"), force).await {
        return Ok(());
    }

    let remote_opt = client.get_bytes(PATH_SETTINGS).await?;
    let (remote, remote_etag) = match remote_opt {
        Some((bytes, etag)) if !bytes.is_empty() => (
            serde_json::from_slice::<SettingsSyncPayload>(&bytes).unwrap_or_default(),
            etag.unwrap_or_default(),
        ),
        Some((_, etag)) => (SettingsSyncPayload::default(), etag.unwrap_or_default()),
        None => (SettingsSyncPayload::default(), String::new()),
    };
    let remote_sig = json_sig(&remote);

    let local_val_hash = json_sig(&local.values);
    let remote_val_hash = json_sig(&remote.values);
    let base_hash = marks
        .get("settings")
        .map(|m| m.last_hash.as_str())
        .unwrap_or("");

    let (merged_vals, merged_ts) = if local.values == remote.values {
        (local.values.clone(), local.updated_at.max(remote.updated_at))
    } else if remote.values.is_empty() && remote.updated_at == 0 {
        (local.values.clone(), local.updated_at)
    } else if !base_hash.is_empty() && local_val_hash == base_hash {
        (remote.values.clone(), remote.updated_at)
    } else if !base_hash.is_empty() && remote_val_hash == base_hash {
        (local.values.clone(), local.updated_at)
    } else if remote.updated_at > local.updated_at {
        (remote.values.clone(), remote.updated_at)
    } else {
        (local.values.clone(), local.updated_at)
    };

    let local_changed = merged_vals != local.values;
    if local_changed {
        let db = state.rss_db.lock();
        let current = db.get_sip_settings();
        if let Some(updated) = apply_synced_settings(&current, &merged_vals) {
            db.save_sip_settings(&updated)?;
            let _ = db.set_kv("sip_settings_updated_at", &merged_ts.to_string());
        }
    }

    let merged = SettingsSyncPayload {
        version: 1,
        values: merged_vals,
        updated_at: merged_ts,
    };
    let merged_sig = json_sig(&merged);
    let mut final_etag = remote_etag;
    let mut pushed = false;
    if merged_sig != remote_sig || final_etag.is_empty() {
        let bytes = serde_json::to_vec(&merged)?;
        if let Some(et) = client
            .put_bytes(PATH_SETTINGS, bytes, "application/json")
            .await?
        {
            final_etag = et;
        }
        pushed = true;
        report.any_pushed = true;
    }

    if local_changed {
        report.settings_changed_local = true;
        report.settings_synced = true;
    } else if pushed && !remote_sig.is_empty() && merged_sig != remote_sig {
        report.settings_synced = true;
    }

    let post_local = collect_local_settings(state);
    marks.insert(
        "settings".to_string(),
        DomainSyncMark {
            local_sig: json_sig(&post_local),
            remote_etag: final_etag,
            last_hash: json_sig(&post_local.values),
        },
    );
    Ok(())
}

#[cfg(test)]
mod settings_sync_tests {
    use super::*;

    #[test]
    fn settings_allowlist_excludes_machine_local_paths_and_secrets() {
        let mut s = crate::rss_db::SipSettings::default();
        s.poster_directory = "/Users/secret/posters".into();
        s.clip_folder_path = "/Users/secret/clips".into();
        s.wechat_bridge_base_url = "http://127.0.0.1:9999".into();
        s.theme_id = "celadon-rain".into();
        s.color_mode = "light".into();
        s.card_aspect_ratio = Some("4:5".into());
        s.card_target_count = Some(6);

        let exported = extract_synced_settings(&s);
        assert!(!exported.contains_key("posterDirectory"));
        assert!(!exported.contains_key("clipFolderPath"));
        assert!(!exported.contains_key("wechatBridgeBaseUrl"));
        assert!(!exported.contains_key("aiMemoryMarkdown"));
        // 主题与深浅色属于设备本机外观偏好，不跨设备整包覆盖
        assert!(!exported.contains_key("themeId"));
        assert!(!exported.contains_key("colorMode"));
        assert_eq!(exported.get("cardAspectRatio").and_then(|v| v.as_str()), Some("4:5"));
        assert_eq!(exported.get("cardTargetCount").and_then(|v| v.as_u64()), Some(6));

        let mut target = crate::rss_db::SipSettings::default();
        target.poster_directory = "/Local/KeepMe".into();
        target.theme_id = "frost-amber".into();
        target.color_mode = "system".into();
        let applied = apply_synced_settings(&target, &exported).unwrap();
        assert_eq!(applied.poster_directory, "/Local/KeepMe");
        assert_eq!(applied.theme_id, "frost-amber");
        assert_eq!(applied.color_mode, "system");
        assert_eq!(applied.card_aspect_ratio.as_deref(), Some("4:5"));
        assert_eq!(applied.card_target_count, Some(6));

        // 纯本机字段变更不应触发云同步时间戳刷新
        let mut local_only = target.clone();
        local_only.theme_id = "pure-ink".into();
        local_only.color_mode = "dark".into();
        local_only.sidebar_width = 280;
        assert!(!synced_settings_changed(&target, &local_only));
        let mut synced_change = local_only.clone();
        synced_change.card_aspect_ratio = Some("16:9".into());
        assert!(synced_settings_changed(&local_only, &synced_change));
    }
}
