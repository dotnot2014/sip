/**
 * [INPUT]: test_state 提供隔离数据库。同步测试共用 TEST_SYNC_LOCK，避免争用进程内同步标记。
 * [OUTPUT]: End-to-end offline integration tests covering RFC 4918 WebDAV, Nutstore 429 retry, two-device semantic merge (books/covers/progress/bookmarks/highlights/chats/drafts), on-demand download, manual remote book discovery, deletion tombstones, and 1-request ETag fast path
 * [POS]: Test module included under #[cfg(test)] in book_webdav.rs
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;
use crate::book_db::{BookBookmark, BookChatSession, BookChatTurn};
use crate::test_state::make_test_state;
use parking_lot::Mutex;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[derive(Default)]
struct MockDavStore {
    dirs: BTreeSet<String>,
    files: BTreeMap<String, (Vec<u8>, String)>, // path -> (bytes, etag)
    etag_seq: usize,
    fail_429_once: bool,
    request_count: usize,
}

impl MockDavStore {
    fn next_etag(&mut self) -> String {
        self.etag_seq += 1;
        format!("\"etag-{}\"", self.etag_seq)
    }
}

async fn spawn_mock_webdav(
    expected_user: &str,
    expected_pass: &str,
) -> (String, Arc<Mutex<MockDavStore>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let store = Arc::new(Mutex::new(MockDavStore::default()));
    {
        let mut s = store.lock();
        s.dirs.insert("/dav".to_string());
    }
    let expected_auth = format!(
        "Basic {}",
        base64::Engine::encode(
            &base64::engine::general_purpose::STANDARD,
            format!("{expected_user}:{expected_pass}")
        )
    );

    let store_clone = Arc::clone(&store);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let store = Arc::clone(&store_clone);
            let auth = expected_auth.clone();
            tokio::spawn(async move {
                loop {
                    let mut header_buf = Vec::new();
                    let mut tmp = [0u8; 4096];
                    let header_end = loop {
                        match stream.read(&mut tmp).await {
                            Ok(0) => return,
                            Ok(n) => {
                                header_buf.extend_from_slice(&tmp[..n]);
                                if let Some(pos) =
                                    header_buf.windows(4).position(|w| w == b"\r\n\r\n")
                                {
                                    break pos + 4;
                                }
                            }
                            Err(_) => return,
                        }
                    };
                    let header_str = String::from_utf8_lossy(&header_buf[..header_end]).to_string();
                    let mut lines = header_str.lines();
                    let Some(req_line) = lines.next() else {
                        return;
                    };
                    let mut parts = req_line.split_whitespace();
                    let method = parts.next().unwrap_or("").to_string();
                    let raw_target = parts.next().unwrap_or("/").to_string();

                    let mut content_len = 0usize;
                    let mut req_auth = String::new();
                    let mut depth = "1".to_string();
                    for line in lines {
                        if let Some((k, v)) = line.split_once(':') {
                            match k.trim().to_ascii_lowercase().as_str() {
                                "content-length" => {
                                    content_len = v.trim().parse().unwrap_or(0);
                                }
                                "authorization" => req_auth = v.trim().to_string(),
                                "depth" => depth = v.trim().to_string(),
                                _ => {}
                            }
                        }
                    }

                    let mut body = header_buf[header_end..].to_vec();
                    while body.len() < content_len {
                        match stream.read(&mut tmp).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => body.extend_from_slice(&tmp[..n]),
                        }
                    }
                    body.truncate(content_len);

                    let decoded_path = urlencoding::decode(raw_target.split('?').next().unwrap_or("/"))
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|_| raw_target.clone());
                    let norm_path = {
                        let t = decoded_path.trim_end_matches('/');
                        if t.is_empty() { "/".to_string() } else { t.to_string() }
                    };

                    let (status_line, extra_hdrs, resp_body) = {
                        let mut st = store.lock();
                        st.request_count += 1;
                        if req_auth != auth {
                            ("401 Unauthorized", vec![], Vec::new())
                        } else if st.fail_429_once {
                            st.fail_429_once = false;
                            (
                                "429 Too Many Requests",
                                vec![("Retry-After".to_string(), "1".to_string())],
                                Vec::new(),
                            )
                        } else {
                            match method.as_str() {
                                "MKCOL" => {
                                    if st.dirs.contains(&norm_path) {
                                        ("405 Method Not Allowed", vec![], Vec::new())
                                    } else {
                                        st.dirs.insert(norm_path);
                                        ("201 Created", vec![], Vec::new())
                                    }
                                }
                                "PUT" => {
                                    let etag = st.next_etag();
                                    st.files.insert(norm_path, (body, etag.clone()));
                                    ("201 Created", vec![("ETag".to_string(), etag)], Vec::new())
                                }
                                "GET" => {
                                    // Simulate strict Nutstore behavior: reject dot-prefixed segments & return 409 when parent dir doesn't exist
                                    let parent = norm_path.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
                                    if norm_path.split('/').any(|s| s.starts_with('.')) {
                                        ("409 Conflict", vec![], Vec::new())
                                    } else if let Some((bytes, etag)) = st.files.get(&norm_path) {
                                        (
                                            "200 OK",
                                            vec![("ETag".to_string(), etag.clone())],
                                            bytes.clone(),
                                        )
                                    } else if !parent.is_empty() && !st.dirs.contains(parent) {
                                        ("409 Conflict", vec![], Vec::new())
                                    } else {
                                        ("404 Not Found", vec![], Vec::new())
                                    }
                                }
                                "HEAD" => {
                                    let parent = norm_path.rsplit_once('/').map(|(p, _)| p).unwrap_or("");
                                    if let Some((bytes, etag)) = st.files.get(&norm_path) {
                                        (
                                            "200 OK",
                                            vec![
                                                ("ETag".to_string(), etag.clone()),
                                                (
                                                    "Content-Length".to_string(),
                                                    bytes.len().to_string(),
                                                ),
                                            ],
                                            Vec::new(),
                                        )
                                    } else if !parent.is_empty() && !st.dirs.contains(parent) {
                                        ("409 Conflict", vec![], Vec::new())
                                    } else {
                                        ("404 Not Found", vec![], Vec::new())
                                    }
                                }
                                "DELETE" => {
                                    st.files.remove(&norm_path);
                                    st.dirs.remove(&norm_path);
                                    ("204 No Content", vec![], Vec::new())
                                }
                                "PROPFIND" => {
                                    if !st.dirs.contains(&norm_path) && !st.files.contains_key(&norm_path) {
                                        ("404 Not Found", vec![], Vec::new())
                                    } else {
                                        let mut xml = String::from(
                                            r#"<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">"#,
                                        );
                                        let enc_self = norm_path
                                            .split('/')
                                            .map(|s| urlencoding::encode(s).into_owned())
                                            .collect::<Vec<_>>()
                                            .join("/");
                                        xml.push_str(&format!(
                                            "<D:response><D:href>{enc_self}/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
                                        ));
                                        if depth != "0" {
                                            let prefix = format!("{norm_path}/");
                                            for d in &st.dirs {
                                                if let Some(rest) = d.strip_prefix(&prefix) {
                                                    if !rest.is_empty() && !rest.contains('/') {
                                                        let enc = d
                                                            .split('/')
                                                            .map(|s| urlencoding::encode(s).into_owned())
                                                            .collect::<Vec<_>>()
                                                            .join("/");
                                                        xml.push_str(&format!(
                                                            "<D:response><D:href>{enc}/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>"
                                                        ));
                                                    }
                                                }
                                            }
                                            for (f, (bytes, etag)) in &st.files {
                                                if let Some(rest) = f.strip_prefix(&prefix) {
                                                    if !rest.is_empty() && !rest.contains('/') {
                                                        let enc = f
                                                            .split('/')
                                                            .map(|s| urlencoding::encode(s).into_owned())
                                                            .collect::<Vec<_>>()
                                                            .join("/");
                                                        xml.push_str(&format!(
                                                            "<D:response><D:href>{enc}</D:href><D:propstat><D:prop><D:resourcetype/><D:getcontentlength>{}</D:getcontentlength><D:getetag>{etag}</D:getetag></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>",
                                                            bytes.len()
                                                        ));
                                                    }
                                                }
                                            }
                                        }
                                        xml.push_str("</D:multistatus>");
                                        (
                                            "207 Multi-Status",
                                            vec![(
                                                "Content-Type".to_string(),
                                                "application/xml; charset=utf-8".to_string(),
                                            )],
                                            xml.into_bytes(),
                                        )
                                    }
                                }
                                _ => ("405 Method Not Allowed", vec![], Vec::new()),
                            }
                        }
                    };

                    let mut resp = format!("HTTP/1.1 {status_line}\r\n");
                    let has_len = extra_hdrs
                        .iter()
                        .any(|(k, _)| k.eq_ignore_ascii_case("content-length"));
                    for (k, v) in extra_hdrs {
                        resp.push_str(&format!("{k}: {v}\r\n"));
                    }
                    if !has_len {
                        resp.push_str(&format!("Content-Length: {}\r\n", resp_body.len()));
                    }
                    resp.push_str("Connection: close\r\n\r\n");
                    let _ = stream.write_all(resp.as_bytes()).await;
                    if !resp_body.is_empty() && method != "HEAD" {
                        let _ = stream.write_all(&resp_body).await;
                    }
                    return;
                }
            });
        }
    });

    (format!("http://127.0.0.1:{}/dav", addr.port()), store)
}

static COUNTER: AtomicUsize = AtomicUsize::new(1);

fn add_sample_book(state: &SipState, name: &str, bytes: &[u8]) -> BookItem {
    let db = state.book_db.lock();
    let books_dir = db.books_dir();
    std::fs::create_dir_all(&books_dir).unwrap();
    let file_path = books_dir.join(name);
    std::fs::write(&file_path, bytes).unwrap();
    let hash = sha256_bytes(bytes);
    let now = chrono::Utc::now().timestamp_millis();
    let id = format!("book:test:{}", COUNTER.fetch_add(1, Ordering::SeqCst));
    let cover_path = db.covers_dir().join(format!("{}.jpg", id.replace(':', "_")));
    std::fs::write(&cover_path, b"\xFF\xD8\xFF\xE0FAKEJPGCOVERDATA1234567890").unwrap();
    let book = BookItem {
        id,
        file_path: file_path.to_string_lossy().to_string(),
        file_name: name.to_string(),
        format: "epub".to_string(),
        file_size: bytes.len() as i64,
        file_hash: hash,
        title: "测试书籍".to_string(),
        author: "测试作者".to_string(),
        language: "zh".to_string(),
        cover_path: Some(cover_path.to_string_lossy().to_string()),
        status: "reading".to_string(),
        progress_fraction: 0.42,
        last_cfi: "epubcfi(/6/8!/4/2)".to_string(),
        last_page: 42,
        total_pages: 100,
        current_chapter: "第三章".to_string(),
        reading_seconds: 600,
        is_starter: false,
        starter_id: None,
        linked_only: false,
        source_tag: "local".to_string(),
        added_at: now - 10_000,
        last_read_at: now - 5_000,
        highlight_count: 0,
        description: "一本好书".to_string(),
        tags: "技术".to_string(),
        publisher: String::new(),
        isbn: String::new(),
        rating: 9.0,
        audio_path: String::new(),
        sync_status: "local".to_string(),
        remote_path: String::new(),
        meta_updated_at: now - 5_000,
        serial_meta: None,
    };
    db.upsert_book(&book).unwrap();
    book
}

static TEST_SYNC_LOCK: Mutex<()> = Mutex::new(());

#[test]
fn webdav_end_to_end_two_devices_merge_on_demand_and_discovery() {
    let _serial = TEST_SYNC_LOCK.lock();
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();
    let state_a = make_test_state(dir_a.path());
    let state_b = make_test_state(dir_b.path());

    let (base_url, store) = state_a.rt.block_on(spawn_mock_webdav("alice", "app-secret"));

    // Configure both devices
    for st in [&state_a, &state_b] {
        webdav_save_config(
            st,
            &json!({
                "enabled": true,
                "preset": "nutstore",
                "url": base_url,
                "remoteDir": "/SipBooks",
                "username": "alice",
                "password": "app-secret",
                "autoSync": true,
                "onDemandDownload": true
            }),
        )
        .unwrap();
    }

    // Test 429 retry resilience during connection test
    store.lock().fail_429_once = true;
    let test_res = state_a
        .rt
        .block_on(webdav_test_connection(&state_a, &json!({})))
        .unwrap();
    assert_eq!(test_res["ok"], true);

    // Device A creates a book with bookmark, highlight, AI chat, and draft
    let book_a = add_sample_book(&state_a, "深入理解 系统.epub", b"PK\x03\x04EPUB-CONTENT-BOOK-A");
    state_a
        .book_db
        .lock()
        .add_bookmark(&BookBookmark {
            id: "bm-a".into(),
            book_id: book_a.id.clone(),
            label: "精彩页".into(),
            cfi: "epubcfi(/6/8!/4/2)".into(),
            page: 42,
            fraction: 0.42,
            chapter: "第三章".into(),
            created_at: 1000,
        })
        .unwrap();
    state_a
        .rss_db
        .lock()
        .insert_highlight(&HighlightItem {
            id: "hl-a".into(),
            source_kind: "book".into(),
            source_id: book_a.id.clone(),
            source_title: book_a.title.clone(),
            source_author: book_a.author.clone(),
            source_url: format!("sip://book/{}", book_a.id),
            quote_orig: "简单是复杂度的最高形式".into(),
            quote_zh: String::new(),
            note: "设备A笔记".into(),
            time_label: "第三章".into(),
            timestamp_sec: None,
            created_at: 1000,
            color: "amber".into(),
            tags: vec![],
            anchor_json: "{\"cfi\":\"epubcfi(/6/8!/4/2)\"}".into(),
            position_order: 0.42,
            external_id: String::new(),
            color_updated_at: 0,
        })
        .unwrap();
    state_a
        .book_db
        .lock()
        .save_chat(&BookChatSession {
            id: "chat-a".into(),
            book_id: book_a.id.clone(),
            title: "核心问题".into(),
            turns: vec![BookChatTurn {
                role: "user".into(),
                content: "总结第三章".into(),
                model: None,
                source_quote: None,
                source_label: None,
                source_cfi: None,
                source_page: None,
                sources: Vec::new(),
                interrupted: false,
                created_at: 1000,
            }],
            updated_at: 1000,
        })
        .unwrap();
    state_a
        .book_db
        .lock()
        .save_draft_with_ts(&book_a.id, "设备A草稿", 1000)
        .unwrap();

    // Sync Device A → uploads book, cover, state
    let rep_a = state_a
        .rt
        .block_on(webdav_sync_now(&state_a, true))
        .unwrap();
    assert_eq!(rep_a["report"]["uploadedBooks"], 1);

    // Also drop a manual book directly into WebDAV root (simulating user NAS/Alist folder)
    {
        let mut st = store.lock();
        let etag = st.next_etag();
        st.files.insert(
            "/dav/SipBooks/网盘已有电子书.epub".to_string(),
            (b"PK\x03\x04MANUAL-REMOTE-EPUB".to_vec(), etag),
        );
    }

    // Sync Device B → receives book_a as cloud_only + discovers manually dropped book
    let rep_b = state_b
        .rt
        .block_on(webdav_sync_now(&state_b, true))
        .unwrap();
    assert_eq!(rep_b["report"]["cloudAdded"], 2);
    assert_eq!(rep_b["report"]["discoveredRemote"], 1);

    let book_b = state_b
        .book_db
        .lock()
        .find_by_hash(&book_a.file_hash)
        .unwrap()
        .expect("Device B should have synced book_a");
    assert_eq!(book_b.sync_status, "cloud_only");
    assert!(book_b.cover_path.is_some());
    assert_eq!(state_b.book_db.lock().list_bookmarks(&book_b.id).unwrap().len(), 1);
    assert_eq!(state_b.book_db.lock().list_chats(&book_b.id).unwrap().len(), 1);
    assert_eq!(state_b.book_db.lock().get_draft(&book_b.id), "设备A草稿");
    let b_hls: Vec<_> = state_b
        .rss_db
        .lock()
        .list_highlights(Some("book"), None)
        .unwrap()
        .into_iter()
        .filter(|h| h.source_id == book_b.id)
        .collect();
    assert_eq!(b_hls.len(), 1);
    assert_eq!(b_hls[0].note, "设备A笔记");

    // On-demand download on Device B (both indexed cloud book & manually dropped book)
    let downloaded_b = state_b
        .rt
        .block_on(ensure_book_downloaded(&state_b, &book_b.id))
        .unwrap();
    assert_eq!(downloaded_b.sync_status, "synced");
    assert!(Path::new(&downloaded_b.file_path).is_file());

    let manual_book = state_b
        .book_db
        .lock()
        .find_by_remote_path("网盘已有电子书.epub")
        .unwrap()
        .expect("Manually dropped book should be discovered");
    assert_eq!(manual_book.sync_status, "cloud_only");
    let downloaded_manual = state_b
        .rt
        .block_on(ensure_book_downloaded(&state_b, &manual_book.id))
        .unwrap();
    assert_eq!(downloaded_manual.sync_status, "synced");
    assert!(!downloaded_manual.file_hash.is_empty());

    // Concurrent edits on both A and B (zero-conflict merge)
    state_a
        .rss_db
        .lock()
        .insert_highlight(&HighlightItem {
            id: "hl-a2".into(),
            source_kind: "book".into(),
            source_id: book_a.id.clone(),
            source_title: book_a.title.clone(),
            source_author: book_a.author.clone(),
            source_url: format!("sip://book/{}", book_a.id),
            quote_orig: "设备A新增划线".into(),
            quote_zh: String::new(),
            note: String::new(),
            time_label: "第四章".into(),
            timestamp_sec: None,
            created_at: 2000,
            color: "sky".into(),
            tags: vec![],
            anchor_json: "{\"cfi\":\"a2\"}".into(),
            position_order: 0.5,
            external_id: String::new(),
            color_updated_at: 0,
        })
        .unwrap();
    state_a.book_db.lock().mark_sync_dirty();

    state_b
        .book_db
        .lock()
        .update_book_progress(&book_b.id, "epubcfi(/6/14!/4/2)", 0.78, 78, 100, "第七章", 300)
        .unwrap();
    state_b
        .rss_db
        .lock()
        .insert_highlight(&HighlightItem {
            id: "hl-b1".into(),
            source_kind: "book".into(),
            source_id: book_b.id.clone(),
            source_title: book_b.title.clone(),
            source_author: book_b.author.clone(),
            source_url: format!("sip://book/{}", book_b.id),
            quote_orig: "设备B新增划线".into(),
            quote_zh: String::new(),
            note: "B的想法".into(),
            time_label: "第七章".into(),
            timestamp_sec: None,
            created_at: 2500,
            color: "emerald".into(),
            tags: vec![],
            anchor_json: "{\"cfi\":\"b1\"}".into(),
            position_order: 0.78,
            external_id: String::new(),
            color_updated_at: 0,
        })
        .unwrap();
    state_b
        .book_db
        .lock()
        .save_draft_with_ts(&book_b.id, "设备B更新草稿", 5000)
        .unwrap();
    // Delete bm-a on Device B (tombstone test)
    state_b.book_db.lock().delete_bookmark("bm-a").unwrap();

    // Sync B then A then B
    state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();

    // Verify both A and B converged with ZERO data loss
    let final_a = state_a.book_db.lock().get_book(&book_a.id).unwrap().unwrap();
    assert!((final_a.progress_fraction - 0.78).abs() < 0.001);
    assert_eq!(final_a.reading_seconds, 900); // 600 + 300
    assert_eq!(state_a.book_db.lock().get_draft(&book_a.id), "设备B更新草稿");
    assert_eq!(state_a.book_db.lock().list_bookmarks(&book_a.id).unwrap().len(), 0); // tombstone propagated!
    let final_a_hls: Vec<_> = state_a
        .rss_db
        .lock()
        .list_highlights(Some("book"), None)
        .unwrap()
        .into_iter()
        .filter(|h| h.source_id == book_a.id)
        .collect();
    assert_eq!(final_a_hls.len(), 3); // hl-a + hl-a2 + hl-b1 all preserved!

    // Idle fast-path test: only 1 HEAD request when clean & ETag matches
    let before_reqs = store.lock().request_count;
    let fast_rep = state_a
        .rt
        .block_on(webdav_sync_now(&state_a, false))
        .unwrap();
    assert_eq!(fast_rep["report"]["upToDate"], true);
    assert_eq!(store.lock().request_count - before_reqs, 1);

    // Release local cache test
    let released = state_b.book_db.lock().release_local_book_file(&book_b.id).unwrap();
    assert_eq!(released.sync_status, "cloud_only");
    assert!(released.file_path.is_empty());

    // Manual dropped book downloaded on Device B must NOT be re-uploaded as duplicate on next sync
    let rep_b2 = state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    assert_eq!(rep_b2["report"]["uploadedBooks"], 0);

    // Pasting full URL ending with /SipBooks must not double-append /SipBooks/SipBooks
    let dup_client = WebDavClient::new(&format!("{base_url}/SipBooks"), "/SipBooks", "alice", "app-secret").unwrap();
    let dup_res = state_a.rt.block_on(dup_client.test_connection()).unwrap();
    assert!(!dup_res.entries.is_empty());

    // Disconnect clears config without removing local books
    let disc = webdav_disconnect(&state_b).unwrap();
    assert_eq!(disc["configured"], false);
    assert!(state_b.book_db.lock().get_book(&book_b.id).unwrap().is_some());
}

#[test]
fn local_cloud_folder_sync_zero_password_and_webdav_layout_compatible() {
    let _serial = TEST_SYNC_LOCK.lock();
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();
    let cloud_dir = tempfile::tempdir().unwrap();
    let sync_root = cloud_dir.path().join("SipBooks");

    let state_a = make_test_state(dir_a.path());
    let state_b = make_test_state(dir_b.path());

    for st in [&state_a, &state_b] {
        webdav_save_config(
            st,
            &json!({
                "enabled": true,
                "mode": "folder",
                "localFolder": sync_root.to_string_lossy().to_string(),
                "localFolderLabel": "iCloud 云盘",
                "autoSync": true,
                "onDemandDownload": true
            }),
        )
        .unwrap();
    }

    let test_res = state_a
        .rt
        .block_on(webdav_test_connection(&state_a, &json!({})))
        .unwrap();
    assert_eq!(test_res["ok"], true);
    assert!(sync_root.is_dir());

    let book_a = add_sample_book(&state_a, "iCloud 测试书.epub", b"PK\x03\x04ICLOUD-EPUB");
    let rep_a = state_a
        .rt
        .block_on(webdav_sync_now(&state_a, true))
        .unwrap();
    assert_eq!(rep_a["report"]["uploadedBooks"], 1);
    // Exact same _sip/index.json + readable book file layout as WebDAV (Nutstore-safe, no leading dot)
    assert!(sync_root.join("_sip/index.json").is_file());
    assert!(sync_root.join("iCloud 测试书.epub").is_file());

    // Device B syncs with zero password and gets cloud_only book + cover + progress
    let rep_b = state_b
        .rt
        .block_on(webdav_sync_now(&state_b, true))
        .unwrap();
    assert_eq!(rep_b["report"]["cloudAdded"], 1);

    let book_b = state_b
        .book_db
        .lock()
        .find_by_hash(&book_a.file_hash)
        .unwrap()
        .expect("Device B should receive iCloud folder book");
    assert_eq!(book_b.sync_status, "cloud_only");
    let dl = state_b
        .rt
        .block_on(ensure_book_downloaded(&state_b, &book_b.id))
        .unwrap();
    assert_eq!(dl.sync_status, "synced");
    assert!(Path::new(&dl.file_path).is_file());

    // Browse nested subfolder & pick a single book on demand
    std::fs::create_dir_all(sync_root.join("历史")).unwrap();
    std::fs::write(sync_root.join("历史/资治通鉴.epub"), b"PK\x03\x04HISTORY-BOOK-1").unwrap();
    std::fs::write(sync_root.join("历史/宋史.epub"), b"PK\x03\x04HISTORY-BOOK-2").unwrap();

    let root_listing = state_b.rt.block_on(webdav_browse_dir(&state_b, "")).unwrap();
    let root_items = root_listing["items"].as_array().unwrap();
    assert!(root_items.iter().any(|i| i["name"] == "历史" && i["isDir"] == true));

    let sub_listing = state_b.rt.block_on(webdav_browse_dir(&state_b, "历史")).unwrap();
    let sub_items = sub_listing["items"].as_array().unwrap();
    assert_eq!(sub_items.len(), 2);
    assert_eq!(sub_items[0]["inLibrary"], false);

    // Pick only 资治通鉴.epub and download immediately
    let picked = state_b
        .rt
        .block_on(webdav_import_remote_items(
            &state_b,
            vec![RemotePickItem {
                rel_path: "历史/资治通鉴.epub".to_string(),
                name: "资治通鉴.epub".to_string(),
                size: 18,
            }],
            true,
        ))
        .unwrap();
    assert_eq!(picked["importedCount"], 1);
    assert!(state_b.book_db.lock().find_by_remote_path("历史/资治通鉴.epub").unwrap().is_some());
    assert!(state_b.book_db.lock().find_by_remote_path("历史/宋史.epub").unwrap().is_none());

    // Re-browse marks picked book as inLibrary = true
    let sub_after = state_b.rt.block_on(webdav_browse_dir(&state_b, "历史")).unwrap();
    let zztj = sub_after["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["name"] == "资治通鉴.epub")
        .unwrap();
    assert_eq!(zztj["inLibrary"], true);

    // Enable scanSubfolders -> sync automatically discovers remaining subfolder book 宋史.epub
    webdav_save_config(&state_b, &json!({ "scanSubfolders": true })).unwrap();
    let sub_rep = state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    assert_eq!(sub_rep["report"]["discoveredRemote"], 1);
    assert!(state_b.book_db.lock().find_by_remote_path("历史/宋史.epub").unwrap().is_some());
}

#[test]
fn full_app_two_devices_sync_all_domains_merge_and_tombstones() {
    let _serial = TEST_SYNC_LOCK.lock();
    use crate::rss_db::PersonalFeed;
    use subcast_core::{db as media_db, model::Show, vocab};

    let sync_root = tempfile::tempdir().unwrap();
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();
    let state_a = make_test_state(dir_a.path());
    let state_b = make_test_state(dir_b.path());

    for st in [&state_a, &state_b] {
        webdav_save_config(
            st,
            &json!({
                "enabled": true,
                "mode": "folder",
                "localFolder": sync_root.path().to_string_lossy(),
                "localFolderLabel": "iCloud 云盘",
                "autoSync": true,
                "onDemandDownload": true
            }),
        )
        .unwrap();
    }

    let now = chrono::Utc::now().timestamp_millis();

    // ── Device A seeds all 6 non-book domains ───────────────────────────────
    {
        let rss = state_a.rss_db.lock();
        // 1. Personal RSS feed + folder
        rss.upsert_personal_feed(&PersonalFeed {
            id: "feed-a1".into(),
            title: "乔木博客".into(),
            url: "https://blog.qiaomu.ai/rss.xml".into(),
            group_name: "AI 精选".into(),
            site_url: Some("https://blog.qiaomu.ai".into()),
            updated_at: now - 10_000,
            created_at: now - 10_000,
            feed_kind: "rss".into(),
            ..Default::default()
        })
        .unwrap();
        rss.create_feed_folder("AI 精选").unwrap();

        // 2. Reading state + bookmark
        rss.set_read("art-1", true).unwrap();
        rss.set_bookmark("art-1", true).unwrap();

        // 3. Non-book highlight (article)
        rss.insert_highlight(&HighlightItem {
            id: "hl-art-1".into(),
            source_kind: "article".into(),
            source_id: "art-1".into(),
            source_title: "Agent Architecture".into(),
            source_author: "Joe".into(),
            source_url: "https://blog.qiaomu.ai/agent".into(),
            quote_orig: "Simplicity is the highest form of complexity.".into(),
            quote_zh: "简单是复杂度的最高形式。".into(),
            note: "来自 Mac 的划线笔记".into(),
            time_label: String::new(),
            timestamp_sec: None,
            created_at: now - 8_000,
            color: "amber".into(),
            tags: vec!["AI".into()],
            anchor_json: "{}".into(),
            position_order: 0.1,
            external_id: String::new(),
            color_updated_at: 0,
        })
        .unwrap();

        // 4. Known word + AI Reading Memory
        rss.add_known_word("ubiquitous").unwrap();
        let mut settings = rss.get_sip_settings();
        settings.ai_memory_markdown = "# 我的阅读偏好\n- 关注 AI Agent 架构".into();
        rss.save_sip_settings(&settings).unwrap();
    }

    // 5. Media show on Device A
    {
        let conn = state_a.subcast.db.lock();
        media_db::upsert_show(
            &conn,
            &Show {
                id: "show-a1".into(),
                kind: "podcast".into(),
                title: "Next Token".into(),
                author: Some("Joe".into()),
                cover: None,
                feed_url: "https://nexttoken.tv/feed.xml".into(),
                link: Some("https://nexttoken.tv".into()),
                description: None,
                updated_at: now - 10_000,
                unplayed: 0,
                new_count: 0,
            },
        )
        .unwrap();
    }

    // 6. Vocab word on Device A
    vocab::mutate_book(&state_a.subcast, |book| {
        let mut card = vocab::create_empty_card(now - 20_000);
        card.reps = 1;
        card.last_review = Some(now - 20_000);
        book.words.insert(
            "w-ephemeral".into(),
            vocab::Word {
                id: "w-ephemeral".into(),
                word: "ephemeral".into(),
                ipa: "/ɪˈfem.ər.əl/".into(),
                meaning: "短暂的".into(),
                ctx: None,
                tag: "GRE".into(),
                sentence: "Fame is ephemeral.".into(),
                sentence_zh: Some("名声转瞬即逝。".into()),
                episode_id: String::new(),
                episode_title: String::new(),
                show_title: None,
                start: 0.0,
                end: 0.0,
                added: now - 30_000,
                card,
                contexts: Vec::new(),
                source_url: None,
                forms: Vec::new(),
                familiarity: 0,
            },
        );
        Ok(())
    })
    .unwrap();

    // Sync A -> Cloud -> B
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    assert!(sync_root.path().join("_sip/sync/subscriptions.json").is_file());
    assert!(sync_root.path().join("_sip/sync/media_shows.json").is_file());
    assert!(sync_root.path().join("_sip/sync/reading_state.json").is_file());
    assert!(sync_root.path().join("_sip/sync/highlights.json").is_file());
    assert!(sync_root.path().join("_sip/sync/vocab.json").is_file());
    assert!(sync_root.path().join("_sip/sync/memory.json").is_file());

    let rep_b = state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    assert_eq!(rep_b["report"]["app"]["subscriptionsChangedLocal"], true);
    assert_eq!(rep_b["report"]["app"]["mediaShowsChangedLocal"], true);
    assert_eq!(rep_b["report"]["app"]["readingStateChangedLocal"], true);
    assert_eq!(rep_b["report"]["app"]["highlightsChangedLocal"], true);
    assert_eq!(rep_b["report"]["app"]["vocabChangedLocal"], true);
    assert_eq!(rep_b["report"]["app"]["memoryChangedLocal"], true);

    // Verify Device B received all 6 domains
    {
        let rss_b = state_b.rss_db.lock();
        let feeds_b = rss_b.list_personal_feeds().unwrap();
        assert_eq!(feeds_b.len(), 1);
        assert_eq!(feeds_b[0].url, "https://blog.qiaomu.ai/rss.xml");
        assert!(rss_b.list_feed_folders().contains(&"AI 精选".to_string()));
        assert_eq!(rss_b.list_all_read_state_recent(0, 100).unwrap().len(), 1);
        assert_eq!(rss_b.list_all_bookmarks_raw().unwrap().len(), 1);
        let hls_b = rss_b.list_all_non_book_highlights().unwrap();
        assert_eq!(hls_b.len(), 1);
        assert_eq!(hls_b[0].note, "来自 Mac 的划线笔记");
        assert!(rss_b.list_known_words().unwrap().contains(&"ubiquitous".to_string()));
        assert!(rss_b
            .get_sip_settings()
            .ai_memory_markdown
            .contains("AI Agent 架构"));
    }
    assert_eq!(media_db::list_shows(&state_b.subcast.db.lock()).unwrap().len(), 1);
    assert_eq!(vocab::load_book(&state_b.subcast).unwrap().words.len(), 1);

    // ── Device B mutates: review vocab (higher reps/newer), delete feed, delete highlight, edit memory ──
    vocab::mutate_book(&state_b.subcast, |book| {
        if let Some(w) = book.words.values_mut().next() {
            w.card.reps = 3;
            w.card.last_review = Some(now + 5_000);
        }
        Ok(())
    })
    .unwrap();
    {
        let rss_b = state_b.rss_db.lock();
        rss_b.delete_personal_feed("feed-a1").unwrap();
        rss_b.delete_highlight("hl-art-1").unwrap();
        let mut s_b = rss_b.get_sip_settings();
        s_b.ai_memory_markdown = "# 我的阅读偏好\n- 关注 AI Agent 架构\n- Windows 新增：本地同步".into();
        rss_b.save_sip_settings(&s_b).unwrap();
    }
    // Concurrently Device A ALSO edits MEMORY.md (simulating offline conflict)
    {
        let rss_a = state_a.rss_db.lock();
        let mut s_a = rss_a.get_sip_settings();
        s_a.ai_memory_markdown = "# 我的阅读偏好\n- 关注 AI Agent 架构\n- Mac 离线新增：播客精读".into();
        rss_a.save_sip_settings(&s_a).unwrap();
    }

    // B pushes, then A syncs
    state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();

    // Verify Device A: feed & highlight deleted via tombstones (no resurrection!), vocab has reps=3, MEMORY preserves both edits!
    {
        let rss_a = state_a.rss_db.lock();
        assert!(rss_a.list_personal_feeds().unwrap().is_empty());
        assert!(rss_a.list_all_non_book_highlights().unwrap().is_empty());
        let mem_a = rss_a.get_sip_settings().ai_memory_markdown;
        assert!(mem_a.contains("Windows 新增：本地同步"));
        assert!(mem_a.contains("Mac 离线新增：播客精读"));
    }
    let vbook_a = vocab::load_book(&state_a.subcast).unwrap();
    let w_a = vbook_a.words.values().next().unwrap();
    assert_eq!(w_a.card.reps, 3);

    // Idle sync on A hits fast-path (up_to_date = true)
    let idle = state_a.rt.block_on(webdav_sync_now(&state_a, false)).unwrap();
    assert_eq!(idle["report"]["upToDate"], true);
}

#[test]
fn media_show_resubscribe_clears_tombstone_and_reports_deltas() {
    let _serial = TEST_SYNC_LOCK.lock();
    use subcast_core::{
        db as media_db,
        model::{Episode, Segment, Show, Transcript},
    };

    let sync_root = tempfile::tempdir().unwrap();
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();
    let state_a = make_test_state(dir_a.path());
    let state_b = make_test_state(dir_b.path());

    for st in [&state_a, &state_b] {
        webdav_save_config(
            st,
            &json!({
                "enabled": true,
                "mode": "folder",
                "localFolder": sync_root.path().to_string_lossy(),
                "localFolderLabel": "iCloud 云盘",
                "autoSync": true,
                "onDemandDownload": true
            }),
        )
        .unwrap();
    }

    let now = chrono::Utc::now().timestamp_millis();
    let mixed_url = "https://feeds.simplecast.com/JGE3yC0V";
    let show_id = "show-mixed-1";
    let show = Show {
        id: show_id.into(),
        kind: "podcast".into(),
        title: "Mixed Case Show".into(),
        author: Some("Host".into()),
        cover: Some("https://example.com/show.jpg".into()),
        feed_url: mixed_url.into(),
        link: Some("https://example.com".into()),
        description: None,
        updated_at: now - 10_000,
        unplayed: 0,
        new_count: 0,
    };

    // 1. Device A subscribes mixed-case show with 1 transcribed and 1 untranscribed episode
    {
        let mut conn = state_a.subcast.db.lock();
        media_db::upsert_show(&conn, &show).unwrap();
        media_db::upsert_episodes(
            &mut conn,
            &[
                Episode {
                    id: "ep-tr".into(),
                    show_id: show_id.into(),
                    guid: "g-tr".into(),
                    title: "Transcribed".into(),
                    published: Some(now - 20_000),
                    ..Default::default()
                },
                Episode {
                    id: "ep-plain".into(),
                    show_id: show_id.into(),
                    guid: "g-plain".into(),
                    title: "Plain".into(),
                    published: Some(now - 15_000),
                    ..Default::default()
                },
            ],
        )
        .unwrap();
        media_db::save_transcript(
            &conn,
            &Transcript {
                episode_id: "ep-tr".into(),
                source: "asr".into(),
                language: "zh".into(),
                segments: vec![Segment {
                    speaker: None,
                    start: 0.0,
                    end: 1.0,
                    text: "hello".into(),
                    words: None,
                }],
            },
        )
        .unwrap();
    }
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();

    // 2. Device B syncs -> receives show & reports addedMediaShowIds
    let rep_b1 = state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    assert_eq!(rep_b1["report"]["app"]["mediaShowsChangedLocal"], true);
    assert_eq!(
        rep_b1["report"]["app"]["addedMediaShowIds"],
        json!([show_id])
    );
    assert_eq!(
        media_db::list_shows(&state_b.subcast.db.lock()).unwrap().len(),
        1
    );

    // 3. Device B deletes show and pushes tombstone
    {
        let conn = state_b.subcast.db.lock();
        media_db::delete_show(&conn, show_id, None).unwrap();
    }
    state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();

    // 4. Device A syncs -> removes show, reports removedMediaShowIds, keeps transcribed ep & show-json
    let rep_a1 = state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    assert_eq!(
        rep_a1["report"]["app"]["removedMediaShowIds"],
        json!([show_id])
    );
    {
        let conn = state_a.subcast.db.lock();
        assert!(media_db::list_shows(&conn).unwrap().is_empty());
        assert!(media_db::get_episode(&conn, "ep-tr").unwrap().is_some());
        assert!(media_db::get_episode(&conn, "ep-plain").unwrap().is_none());
        assert!(media_db::get_blob(&conn, show_id, "show-json").unwrap().is_some());
    }

    // 5. Device A re-subscribes the same show with a newer timestamp and syncs
    let resub_ts = now + 5_000;
    {
        let conn = state_a.subcast.db.lock();
        let mut resub = show.clone();
        resub.updated_at = resub_ts;
        media_db::upsert_show(&conn, &resub).unwrap();
    }
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    {
        let conn = state_a.subcast.db.lock();
        let rows = media_db::list_sync_subs(&conn).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].feed_url, mixed_url);
        assert_eq!(rows[0].deleted_at, None);
    }
    let remote_json: Value = serde_json::from_slice(
        &std::fs::read(sync_root.path().join("_sip/sync/media_shows.json")).unwrap(),
    )
    .unwrap();
    let lower_key = mixed_url.to_ascii_lowercase();
    assert!(remote_json["shows"].get(&lower_key).is_some());
    assert!(remote_json["deletedShows"].get(&lower_key).is_none());

    // Follow-up sync on A must NOT delete the show
    let rep_a2 = state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    assert_eq!(rep_a2["report"]["app"]["removedMediaShowIds"], json!([]));
    assert_eq!(
        media_db::list_shows(&state_a.subcast.db.lock()).unwrap().len(),
        1
    );

    // 6. Device B syncs -> receives re-subscribed show, reports addedMediaShowIds, clears local tombstone
    let rep_b2 = state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    assert_eq!(
        rep_b2["report"]["app"]["addedMediaShowIds"],
        json!([show_id])
    );
    {
        let conn = state_b.subcast.db.lock();
        assert_eq!(media_db::list_shows(&conn).unwrap().len(), 1);
        let rows = media_db::list_sync_subs(&conn).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].deleted_at, None);
    }
}

#[test]
fn all_domains_resubscribe_and_recreate_clear_tombstones() {
    let _serial = TEST_SYNC_LOCK.lock();
    use crate::rss_db::{HighlightItem, PersonalFeed};
    use subcast_core::vocab;

    let sync_root = tempfile::tempdir().unwrap();
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();
    let state_a = make_test_state(dir_a.path());
    let state_b = make_test_state(dir_b.path());

    for st in [&state_a, &state_b] {
        webdav_save_config(
            st,
            &json!({
                "enabled": true,
                "mode": "folder",
                "localFolder": sync_root.path().to_string_lossy(),
                "localFolderLabel": "iCloud 云盘",
                "autoSync": true,
                "onDemandDownload": true
            }),
        )
        .unwrap();
    }

    let now = chrono::Utc::now().timestamp_millis();

    // Seed feed, folder, bookmark, highlight, vocab word, and known word on A
    {
        let rss = state_a.rss_db.lock();
        rss.upsert_personal_feed(&PersonalFeed {
            id: "feed-r1".into(),
            title: "Demo Feed".into(),
            url: "https://example.com/demo-feed.xml".into(),
            group_name: "精选".into(),
            site_url: Some("https://example.com".into()),
            updated_at: now - 10_000,
            created_at: now - 10_000,
            last_error: None,
            unread_count: 0,
            article_count: 0,
            latest_published_ts: 0,
            feed_kind: "rss".into(),
            platform: String::new(),
            handle: String::new(),
            avatar_url: None,
        })
        .unwrap();
        rss.create_feed_folder("AI 精选").unwrap();
        let _ = rss.set_kv("subscriptions_org_updated_at", &(now - 10_000).to_string());
        rss.upsert_bookmark_raw("art-bm-1", now - 10_000, None).unwrap();
        rss.insert_highlight(&HighlightItem {
            id: "hl-r1".into(),
            source_kind: "article".into(),
            source_id: "art-bm-1".into(),
            source_title: "Demo".into(),
            source_author: "Author".into(),
            source_url: "https://example.com/a".into(),
            quote_orig: "Hello world".into(),
            quote_zh: "你好世界".into(),
            note: "note 1".into(),
            time_label: String::new(),
            timestamp_sec: Some(0.0),
            created_at: now - 10_000,
            color: "amber".into(),
            tags: vec![],
            anchor_json: "{}".into(),
            position_order: 0.0,
            external_id: String::new(),
            color_updated_at: 0,
        })
        .unwrap();
        rss.upsert_known_word_raw("serendipity", now - 10_000).unwrap();
    }
    vocab::mutate_book(&state_a.subcast, |book| {
        let mut card = vocab::create_empty_card(now - 10_000);
        card.reps = 1;
        card.last_review = Some(now - 10_000);
        book.words.insert(
            "w-lucid".into(),
            vocab::Word {
                id: "w-lucid".into(),
                word: "lucid".into(),
                ipa: "/ˈluː.sɪd/".into(),
                meaning: "清晰的".into(),
                ctx: None,
                tag: String::new(),
                sentence: "A lucid explanation.".into(),
                sentence_zh: None,
                episode_id: String::new(),
                episode_title: String::new(),
                show_title: None,
                start: 0.0,
                end: 0.0,
                added: now - 10_000,
                card,
                contexts: Vec::new(),
                source_url: None,
                forms: Vec::new(),
                familiarity: 0,
            },
        );
        Ok(())
    })
    .unwrap();

    // Sync A -> Cloud -> B
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    let rep_b1 = state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    assert_eq!(rep_b1["report"]["app"]["addedPersonalFeedIds"], json!(["feed-r1"]));

    // Delete all of them on B
    {
        let rss = state_b.rss_db.lock();
        rss.delete_personal_feed("feed-r1").unwrap();
        rss.delete_feed_folder("AI 精选", false).unwrap();
        rss.record_sync_tombstone("folder", "AI 精选", now + 1_000).unwrap();
        rss.delete_bookmark_raw("art-bm-1").unwrap();
        rss.record_sync_tombstone("bookmark", "art-bm-1", now + 1_000).unwrap();
        rss.delete_highlight("hl-r1").unwrap();
        rss.record_sync_tombstone("highlight", "hl-r1", now + 1_000).unwrap();
        rss.remove_known_word_raw("serendipity").unwrap();
        rss.record_sync_tombstone("known_word", "serendipity", now + 1_000).unwrap();
        rss.record_sync_tombstone("vocab", "lucid", now + 1_000).unwrap();
        rss.record_sync_tombstone("vocab", "w-lucid", now + 1_000).unwrap();
    }
    vocab::mutate_book(&state_b.subcast, |book| {
        book.words.clear();
        Ok(())
    })
    .unwrap();
    state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();

    // Sync A -> receives deletions & reports removedPersonalFeedIds
    let rep_a1 = state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    assert_eq!(rep_a1["report"]["app"]["removedPersonalFeedIds"], json!(["feed-r1"]));

    // Re-create everything on A with newer timestamps
    let newer = now + 10_000;
    {
        let rss = state_a.rss_db.lock();
        rss.upsert_personal_feed(&PersonalFeed {
            id: "feed-r1".into(),
            title: "Demo Feed".into(),
            url: "https://example.com/demo-feed.xml".into(),
            group_name: "精选".into(),
            site_url: Some("https://example.com".into()),
            updated_at: newer,
            created_at: newer,
            last_error: None,
            unread_count: 0,
            article_count: 0,
            latest_published_ts: 0,
            feed_kind: "rss".into(),
            platform: String::new(),
            handle: String::new(),
            avatar_url: None,
        })
        .unwrap();
        rss.create_feed_folder("AI 精选").unwrap();
        let _ = rss.set_kv("subscriptions_org_updated_at", &newer.to_string());
        rss.upsert_bookmark_raw("art-bm-1", newer, None).unwrap();
        rss.insert_highlight(&HighlightItem {
            id: "hl-r1".into(),
            source_kind: "article".into(),
            source_id: "art-bm-1".into(),
            source_title: "Demo".into(),
            source_author: "Author".into(),
            source_url: "https://example.com/a".into(),
            quote_orig: "Hello world".into(),
            quote_zh: "你好世界".into(),
            note: "note 2".into(),
            time_label: String::new(),
            timestamp_sec: Some(0.0),
            created_at: newer,
            color: "amber".into(),
            tags: vec![],
            anchor_json: "{}".into(),
            position_order: 0.0,
            external_id: String::new(),
            color_updated_at: 0,
        })
        .unwrap();
        rss.upsert_known_word_raw("serendipity", newer).unwrap();
    }
    vocab::mutate_book(&state_a.subcast, |book| {
        let mut card = vocab::create_empty_card(newer);
        card.reps = 2;
        card.last_review = Some(newer);
        book.words.insert(
            "w-lucid".into(),
            vocab::Word {
                id: "w-lucid".into(),
                word: "lucid".into(),
                ipa: "/ˈluː.sɪd/".into(),
                meaning: "清晰的".into(),
                ctx: None,
                tag: String::new(),
                sentence: "A lucid explanation.".into(),
                sentence_zh: None,
                episode_id: String::new(),
                episode_title: String::new(),
                show_title: None,
                start: 0.0,
                end: 0.0,
                added: newer,
                card,
                contexts: Vec::new(),
                source_url: None,
                forms: Vec::new(),
                familiarity: 0,
            },
        );
        Ok(())
    })
    .unwrap();

    // Push A -> Cloud, verify tombstones cleared in cloud JSON
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    let subs_json: Value = serde_json::from_slice(
        &std::fs::read(sync_root.path().join("_sip/sync/subscriptions.json")).unwrap(),
    )
    .unwrap();
    assert!(subs_json["deletedFeedUrls"].get("https://example.com/demo-feed.xml").is_none());
    assert!(subs_json["deletedFeeds"].get("feed-r1").is_none());
    assert!(subs_json["deletedFolders"].get("AI 精选").is_none());

    let rs_json: Value = serde_json::from_slice(
        &std::fs::read(sync_root.path().join("_sip/sync/reading_state.json")).unwrap(),
    )
    .unwrap();
    assert!(rs_json["deletedBookmarks"].get("art-bm-1").is_none());

    let hl_json: Value = serde_json::from_slice(
        &std::fs::read(sync_root.path().join("_sip/sync/highlights.json")).unwrap(),
    )
    .unwrap();
    assert!(hl_json["deletedHighlights"].get("hl-r1").is_none());

    let vocab_json: Value = serde_json::from_slice(
        &std::fs::read(sync_root.path().join("_sip/sync/vocab.json")).unwrap(),
    )
    .unwrap();
    assert!(vocab_json["deletedWords"].get("lucid").is_none());
    assert!(vocab_json["deletedKnownWords"].get("serendipity").is_none());

    // B syncs -> receives all recreated items and clears local tombstones
    let rep_b2 = state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    assert_eq!(rep_b2["report"]["app"]["addedPersonalFeedIds"], json!(["feed-r1"]));
    {
        let rss = state_b.rss_db.lock();
        assert_eq!(rss.list_personal_feeds().unwrap().len(), 1);
        assert!(rss.list_feed_folders().contains(&"AI 精选".to_string()));
        assert_eq!(rss.list_all_bookmarks_raw().unwrap().len(), 1);
        assert_eq!(rss.list_all_non_book_highlights().unwrap().len(), 1);
        assert!(rss.list_known_words().unwrap().contains(&"serendipity".to_string()));
        assert!(rss.list_sync_tombstones("feed").is_empty());
        assert!(rss.list_sync_tombstones("feed_url").is_empty());
        assert!(rss.list_sync_tombstones("folder").is_empty());
        assert!(rss.list_sync_tombstones("bookmark").is_empty());
        assert!(rss.list_sync_tombstones("highlight").is_empty());
        assert!(rss.list_sync_tombstones("vocab").is_empty());
        assert!(rss.list_sync_tombstones("known_word").is_empty());
    }
    assert_eq!(vocab::load_book(&state_b.subcast).unwrap().words.len(), 1);
}

#[test]
fn two_level_folder_parents_sync_and_unnest_across_devices() {
    let _serial = TEST_SYNC_LOCK.lock();
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();
    let sync_root = tempfile::tempdir().unwrap();
    let state_a = make_test_state(dir_a.path());
    let state_b = make_test_state(dir_b.path());
    for st in [&state_a, &state_b] {
        webdav_save_config(
            st,
            &json!({
                "enabled": true,
                "mode": "folder",
                "localFolder": sync_root.path().to_string_lossy(),
                "localFolderLabel": "iCloud 云盘",
                "autoSync": true,
                "onDemandDownload": true
            }),
        )
        .unwrap();
    }

    // Device A creates AI -> 播客 and syncs
    {
        let rss = state_a.rss_db.lock();
        rss.create_feed_folder("AI").unwrap();
        rss.create_feed_folder_with_parent("播客", Some("AI")).unwrap();
    }
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();

    // Device B syncs and receives the 2-level hierarchy
    state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    {
        let rss = state_b.rss_db.lock();
        assert_eq!(rss.get_feed_folder_parents().get("播客").map(String::as_str), Some("AI"));
    }

    // Device B unnests 播客 with newer org_updated_at and creates a new child 论文 under AI
    {
        let rss = state_b.rss_db.lock();
        rss.set_feed_folder_parent("播客", None).unwrap();
        rss.create_feed_folder_with_parent("论文", Some("AI")).unwrap();
        let newer = chrono::Utc::now().timestamp_millis() + 5_000;
        let _ = rss.set_kv("subscriptions_org_updated_at", &newer.to_string());
    }
    state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();

    // Device A syncs -> 播客 is unnested (not resurrected) and 论文 is nested under AI
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    {
        let rss = state_a.rss_db.lock();
        let parents = rss.get_feed_folder_parents();
        assert!(!parents.contains_key("播客"), "unnested folder must not resurrect");
        assert_eq!(parents.get("论文").map(String::as_str), Some("AI"));
    }
}

#[test]
fn single_side_recolor_survives_cross_device_app_sync_and_book_merge() {
    let _serial = TEST_SYNC_LOCK.lock();
    // 1. book_webdav::merge_book_state: both devices start with amber, A recolors to sky
    let base_hl = HighlightItem {
        id: "hl-book-sync-1".into(),
        source_kind: "book".into(),
        source_id: "book-1".into(),
        source_title: "Book".into(),
        source_author: "Author".into(),
        source_url: "sip://book/book-1?cfi=epubcfi(/6/4)&page=2".into(),
        quote_orig: "Shared quote".into(),
        quote_zh: String::new(),
        note: "Shared thought".into(),
        time_label: "第 2 页".into(),
        timestamp_sec: None,
        created_at: 1000,
        color: "amber".into(),
        tags: vec![],
        anchor_json: "{}".into(),
        position_order: 2.0,
        external_id: String::new(),
        color_updated_at: 0,
    };
    let mut recolored_hl = base_hl.clone();
    recolored_hl.color = "sky".into();
    recolored_hl.color_updated_at = 5000;

    let state_local_old = RemoteBookState {
        file_hash: "hash-1".into(),
        status: "reading".into(),
        progress_fraction: 0.2,
        last_cfi: String::new(),
        last_page: 2,
        total_pages: 100,
        current_chapter: String::new(),
        reading_seconds: 10,
        last_read_at: 1000,
        title: "Book".into(),
        author: "Author".into(),
        language: "zh".into(),
        description: String::new(),
        tags: String::new(),
        publisher: String::new(),
        isbn: String::new(),
        rating: 0.0,
        meta_updated_at: 1000,
        bookmarks: vec![],
        deleted_bookmarks: HashMap::new(),
        highlights: vec![base_hl.clone()],
        deleted_highlights: HashMap::new(),
        chats: vec![],
        deleted_chats: HashMap::new(),
        draft_text: String::new(),
        draft_updated_at: 0,
        updated_at: 1000,
    };
    let state_remote_new = RemoteBookState {
        highlights: vec![recolored_hl.clone()],
        updated_at: 5000,
        ..state_local_old.clone()
    };

    // B (old amber) merges A (recolored sky) -> sky wins
    let merged_b = merge_book_states(&state_local_old, &state_remote_new);
    assert_eq!(merged_b.highlights[0].color, "sky");
    assert_eq!(merged_b.highlights[0].color_updated_at, 5000);

    // A (recolored sky) merges B (old amber) -> sky still wins
    let merged_a = merge_book_states(&state_remote_new, &state_local_old);
    assert_eq!(merged_a.highlights[0].color, "sky");
    assert_eq!(merged_a.highlights[0].color_updated_at, 5000);

    // Same color with newer color_updated_at (e.g. amber -> sky -> amber) must change state_signature
    // so neither the local fast-path nor remote write check skips uploading the newer version.
    let mut same_color_newer_ver = base_hl.clone();
    same_color_newer_ver.color = "amber".into();
    same_color_newer_ver.color_updated_at = 9000;
    let state_same_color_newer = RemoteBookState {
        highlights: vec![same_color_newer_ver],
        ..state_local_old.clone()
    };
    assert_ne!(
        state_signature(&state_local_old),
        state_signature(&state_same_color_newer),
        "state_signature must include color_updated_at for same-color version bumps"
    );

    // 2. app_sync end-to-end two-device folder sync: A & B both have amber; A recolors to sky,
    //    syncs, then B syncs without editing -> B adopts sky and does not overwrite A with amber.
    let dir_a = tempfile::tempdir().unwrap();
    let dir_b = tempfile::tempdir().unwrap();
    let sync_root = tempfile::tempdir().unwrap();
    let state_a = crate::test_state::make_test_state(dir_a.path());
    let state_b = crate::test_state::make_test_state(dir_b.path());
    for st in [&state_a, &state_b] {
        webdav_save_config(
            st,
            &serde_json::json!({
                "enabled": true,
                "mode": "folder",
                "localFolder": sync_root.path().to_string_lossy(),
                "localFolderLabel": "iCloud 云盘",
                "autoSync": true,
                "onDemandDownload": true
            }),
        )
        .unwrap();
    }

    let art_hl = HighlightItem {
        id: "hl-app-sync-1".into(),
        source_kind: "article".into(),
        source_id: "art-1".into(),
        source_title: "Article".into(),
        source_author: "Author".into(),
        source_url: "https://example.invalid/art-1".into(),
        quote_orig: "Sync quote".into(),
        quote_zh: String::new(),
        note: "Keep note".into(),
        time_label: String::new(),
        timestamp_sec: None,
        created_at: 2000,
        color: "amber".into(),
        tags: vec![],
        anchor_json: "{}".into(),
        position_order: 0.0,
        external_id: String::new(),
        color_updated_at: 0,
    };
    state_a.rss_db.lock().insert_highlight(&art_hl).unwrap();
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    assert_eq!(
        state_b.rss_db.lock().get_highlight(&art_hl.id).unwrap().unwrap().color,
        "amber"
    );

    // Device A recolors to sky and syncs
    crate::knowledge::update_highlight_color(&state_a, &art_hl.id, "sky").unwrap();
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();

    // Device B syncs (normal sync, no local edits) -> must adopt sky
    state_b.rt.block_on(webdav_sync_now(&state_b, true)).unwrap();
    assert_eq!(
        state_b.rss_db.lock().get_highlight(&art_hl.id).unwrap().unwrap().color,
        "sky"
    );

    // Device A syncs again -> must still be sky (not reverted to amber by B)
    state_a.rt.block_on(webdav_sync_now(&state_a, true)).unwrap();
    assert_eq!(
        state_a.rss_db.lock().get_highlight(&art_hl.id).unwrap().unwrap().color,
        "sky"
    );
}
