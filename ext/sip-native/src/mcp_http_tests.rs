//! [INPUT]: 独立书库、本地监听器和 HTTP 客户端。
//! [OUTPUT]: 核对长连接、分块消息和扩展操作。验证换译权限、幂等和旧卡冲突。核对已选正文、离线同步、流式问答和快捷指令权限。
//! [POS]: 只在测试构建中装载。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::net::TcpListener;

#[test]
fn mcp_keeps_http_connections_but_not_the_previous_requests_permissions() -> anyhow::Result<()> {
    // 本用例会修改单词熟悉度。重复运行和并行的 UI 测试各自使用独立词库。
    let dir = tempfile::tempdir()?;
    let state = Arc::new(crate::test_state::make_test_state(dir.path()));
    crate::knowledge::add_highlight(
        &state,
        &json!({
            "quoteOrig": "Spaced repetition and ambient recall improve language learning.",
            "sourceTitle": "Learning in Context",
            "sourceUrl": "https://example.invalid/ambient-note"
        }),
    )?;
    let activity = Arc::new(Activity::default());
    let endpoint = Arc::new(Endpoint {
        activity: Arc::clone(&activity),
        state: state.clone(),
        tokens: PersistedMcpTokens {
            write_token: "write".into(),
            read_token: "read".into(),
        },
        legacy_token: String::new(),
        port: AtomicU16::new(0),
    });
    state.rt.block_on(async move {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        endpoint.port.store(port, Ordering::Relaxed);
        let accepted = Arc::new(AtomicUsize::new(0));
        let mut connections = tokio::task::JoinSet::new();
        let checks = timeout(Duration::from_secs(15), run_checks(port, &accepted));
        tokio::pin!(checks);
        let result = loop {
            tokio::select! {
                done = &mut checks => break done,
                incoming = listener.accept() => {
                    let (socket, _) = incoming?;
                    accepted.fetch_add(1, Ordering::Relaxed);
                    connections.spawn(Arc::clone(&endpoint).serve(socket));
                }
            }
        };
        // SipState 持有运行时。先释放连接任务的引用，再由测试线程回收运行时。
        connections.shutdown().await;
        assert_eq!(Arc::strong_count(&endpoint), 1);
        result??;
        assert_eq!(activity.posts.load(Relaxed), 7);
        assert_eq!(activity.initialize.load(Relaxed), 1);
        assert_eq!(activity.tools_list.load(Relaxed), 1);
        assert_eq!(activity.unauthorized.load(Relaxed), 1);
        assert_eq!(activity.incomplete.load(Relaxed), 1);
        assert_eq!(activity.invalid_json.load(Relaxed), 1);
        assert!(!activity.summary().contains("DEMO_PRIVATE"));
        Ok(())
    })
}

async fn run_checks(port: u16, accepted: &AtomicUsize) -> anyhow::Result<()> {
    assert!(probe(port, "read").await? > 0);
    assert!(probe(port, "write").await? > 0);
    let base = format!("http://127.0.0.1:{port}");
    let client = reqwest::Client::builder().no_proxy().build()?;
    let request = || {
        client
            .post(format!("{base}/mcp"))
            .json(&json!({"id":3,"jsonrpc":"2.0","method":"ping"}))
    };
    let ok = request().bearer_auth("write").send().await?;
    let connection = accepted.load(Ordering::Relaxed);
    assert_eq!(ok.status(), StatusCode::OK);
    assert_eq!(ok.json::<Value>().await?["id"], 3);
    let unauthed = request().send().await?;
    assert_eq!(unauthed.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(connection, accepted.load(Ordering::Relaxed));
    assert!(unauthed.json::<Value>().await?["error"].is_string());
    let clip = client
        .get(format!("{base}/api/clip/handshake"))
        .bearer_auth("read")
        .send()
        .await?;
    assert_eq!(clip.status(), StatusCode::FORBIDDEN);
    let options = client
        .request(reqwest::Method::OPTIONS, format!("{base}/mcp"))
        .send()
        .await?;
    assert_eq!(options.status(), StatusCode::NO_CONTENT);
    assert!(
        options.headers()[header::ACCESS_CONTROL_ALLOW_HEADERS]
            .to_str()?
            .contains("MCP-Protocol-Version")
    );
    let get = client.get(format!("{base}/mcp?token=read")).send().await?;
    assert_eq!(get.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_eq!(get.headers()[header::ALLOW], "POST, OPTIONS");
    let too_large = client
        .post(format!("{base}/mcp"))
        .bearer_auth("write")
        .body(reqwest::Body::wrap_stream(
            Full::new(Bytes::from(vec![b' '; MAX_BODY + 1])).into_data_stream(),
        ))
        .send()
        .await?;
    assert_eq!(too_large.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let invalid = client
        .post(format!("{base}/mcp"))
        .bearer_auth("read")
        .body("DEMO_PRIVATE")
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(invalid["error"]["code"], -32700);
    for method in ["initialize", "tools/list"] {
        let response = client
            .post(format!("{base}/mcp"))
            .bearer_auth("read")
            .json(&json!({"id":4,"jsonrpc":"2.0","method":method}))
            .send()
            .await?;
        assert_eq!(response.status(), StatusCode::OK);
    }
    assert_eq!(
        request().bearer_auth("read").send().await?.status(),
        StatusCode::OK
    );

    // Extension auto-pair origin guard & full vocab/lookup workflow
    let bad_pair = client
        .post(format!("{base}/api/ext/auto-pair"))
        .header("Origin", "https://evil.example.com")
        .header("X-Sip-Extension", "1")
        .send()
        .await?;
    assert_eq!(bad_pair.status(), StatusCode::FORBIDDEN);

    let good_pair = client
        .post(format!("{base}/api/ext/auto-pair"))
        .header("Origin", "safari-web-extension://test-uuid")
        .header("X-Sip-Extension", "1")
        .send()
        .await?;
    assert_eq!(good_pair.status(), StatusCode::OK);
    let pair_json = good_pair.json::<Value>().await?;
    assert_eq!(pair_json["ok"], true);
    assert_eq!(pair_json["token"], "write");

    let handshake = client
        .get(format!("{base}/api/ext/handshake"))
        .bearer_auth("read")
        .send()
        .await?;
    assert_eq!(handshake.status(), StatusCode::OK);
    let hs_json = handshake.json::<Value>().await?;
    assert_eq!(hs_json["protocolVersion"], 4);
    assert_eq!(pair_json["protocolVersion"], hs_json["protocolVersion"]);
    assert_eq!(pair_json["capabilities"], hs_json["capabilities"]);
    let capabilities = hs_json["capabilities"].as_array().unwrap();
    assert!(capabilities.contains(&json!("highlightTranslation")));
    assert!(capabilities.contains(&json!("scopedClipV1")));

    let read_denied = client
        .post(format!("{base}/api/ext/vocab/add"))
        .bearer_auth("read")
        .json(&json!({ "word": "running" }))
        .send()
        .await?;
    assert_eq!(read_denied.status(), StatusCode::FORBIDDEN);

    let add1 = client
        .post(format!("{base}/api/ext/vocab/add"))
        .bearer_auth("write")
        .json(&json!({
            "word": "running",
            "sentence": "She was running fast.",
            "sourceKind": "web",
            "episodeTitle": "Demo Web",
            "sourceUrl": "https://example.com/1"
        }))
        .send()
        .await?;
    assert_eq!(add1.status(), StatusCode::OK);

    let add2 = client
        .post(format!("{base}/api/ext/vocab/add"))
        .bearer_auth("write")
        .json(&json!({
            "word": "ran",
            "sentence": "He ran across the field.",
            "sourceKind": "youtube",
            "episodeTitle": "Demo Video",
            "sourceUrl": "https://www.youtube.com/watch?v=abc&t=12s",
            "thumbnail": "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="
        }))
        .send()
        .await?;
    assert_eq!(add2.status(), StatusCode::OK);

    let idx_res = client
        .get(format!("{base}/api/ext/vocab/index"))
        .bearer_auth("read")
        .send()
        .await?
        .json::<Value>()
        .await?;
    let items = idx_res["items"].as_array().expect("items array");
    let run_item = items
        .iter()
        .find(|it| it["word"].as_str() == Some("run"))
        .expect("lemmatized run item");
    assert!(run_item["contextsCount"].as_u64().unwrap_or(0) >= 2);
    let run_id = run_item["id"].as_str().unwrap().to_string();

    let lookup_res = client
        .post(format!("{base}/api/ext/lookup"))
        .bearer_auth("read")
        .json(&json!({ "text": "running", "offlineOnly": true }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(lookup_res["ok"], true);
    assert_eq!(lookup_res["dict"]["lemma"], "run");
    assert_eq!(lookup_res["vocab"]["word"], "run");
    let ctxs = lookup_res["vocab"]["contexts"]
        .as_array()
        .expect("contexts array");
    assert!(ctxs.iter().any(|c| {
        c["thumbnail"]
            .as_str()
            .is_some_and(|t| t.starts_with("data:image/webp;base64,"))
    }));

    let fam_res = client
        .post(format!("{base}/api/ext/vocab/familiarity"))
        .bearer_auth("write")
        .json(&json!({ "id": run_id, "level": 5 }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(fam_res["ok"], true);
    assert_eq!(fam_res["updated"]["familiarity"], 5);

    let idx_after = client
        .get(format!("{base}/api/ext/vocab/index"))
        .bearer_auth("read")
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert!(
        !idx_after["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|it| it["word"].as_str() == Some("run"))
    );

    let idx_all = client
        .get(format!("{base}/api/ext/vocab/index?includeMastered=1"))
        .bearer_auth("read")
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert!(
        idx_all["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|it| it["word"].as_str() == Some("run"))
    );

    let scan_res = client
        .post(format!("{base}/api/ext/study/scan-words"))
        .bearer_auth("read")
        .json(&json!({
            "text": "Pure serendipity and ubiquitous heuristics.",
            "level": "cet4"
        }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(scan_res["ok"], true);
    let scanned_words = scan_res["words"].as_array().expect("words array");
    assert!(scanned_words.iter().any(|w| {
        w["lemma"]
            .as_str()
            .is_some_and(|l| l.eq_ignore_ascii_case("serendipity"))
    }));

    let amb_res = client
        .post(format!("{base}/api/ext/ambient"))
        .bearer_auth("read")
        .json(&json!({
            "title": "Learning in Context",
            "text": "Spaced repetition and ambient recall improve language learning."
        }))
        .send()
        .await?;
    assert_eq!(amb_res.status(), StatusCode::OK);
    let amb_json = amb_res.json::<Value>().await?;
    assert_eq!(amb_json["ok"], true);
    assert_eq!(
        amb_json["connections"][0]["sourceUrl"],
        "https://example.invalid/ambient-note"
    );
    assert!(amb_json["hits"].is_array());

    let bad_pdf = client
        .post(format!("{base}/api/ext/pdf/import-url"))
        .bearer_auth("write")
        .json(&json!({ "url": "file:///etc/passwd" }))
        .send()
        .await?;
    assert_eq!(bad_pdf.status(), StatusCode::BAD_REQUEST);

    check_translation(&client, &base).await?;

    // Highlights sync roundtrip (add -> by-url -> update -> delete)
    let hl_add = client
        .post(format!("{base}/api/ext/highlight/add"))
        .bearer_auth("write")
        .json(&json!({
            "quoteOrig": "Context turns reading into intuition.",
            "sourceUrl": "https://example.com/essay#top",
            "sourceTitle": "Essay",
            "color": "green"
        }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(hl_add["ok"], true);
    let hl_id = hl_add["highlight"]["id"].as_str().unwrap().to_string();

    let non_browser = client
        .post(format!("{base}/api/ext/highlight/translation"))
        .bearer_auth("write")
        .json(&json!({"id":hl_id,"previousQuoteZh":"","quoteZh":"不应写入"}))
        .send()
        .await?;
    assert_eq!(non_browser.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        non_browser.json::<Value>().await?["errorCode"],
        "highlight_missing"
    );

    let hl_list = client
        .get(format!(
            "{base}/api/ext/highlights/by-url?url=https%3A%2F%2Fexample.com%2Fessay%2F"
        ))
        .bearer_auth("read")
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(hl_list["ok"], true);
    assert!(
        hl_list["highlights"]
            .as_array()
            .unwrap()
            .iter()
            .any(|h| h["id"].as_str() == Some(hl_id.as_str()))
    );

    let hl_upd = client
        .post(format!("{base}/api/ext/highlight/update"))
        .bearer_auth("write")
        .json(&json!({ "id": hl_id, "note": "Updated note" }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(hl_upd["ok"], true);

    let hl_del = client
        .post(format!("{base}/api/ext/highlight/delete"))
        .bearer_auth("write")
        .json(&json!({ "id": hl_id }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(hl_del["ok"], true);

    // Spotlight search
    let search_res = client
        .post(format!("{base}/api/ext/search"))
        .bearer_auth("read")
        .json(&json!({ "query": "Context", "limit": 5 }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(search_res["ok"], true);
    assert!(search_res["hits"].is_array());

    // EPUB export
    let epub_res = client
        .post(format!("{base}/api/ext/export/epub"))
        .bearer_auth("write")
        .json(&json!({
            "title": "Sip Test Bilingual Essay",
            "author": "Test",
            "url": "https://example.com/essay",
            "html": "<p>Original paragraph.</p><p class=\"sip-ext-tr\">中文译文段落。</p>",
            "addToBookshelf": false
        }))
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(epub_res["ok"], true);
    let epub_path = epub_res["path"].as_str().expect("epub path");
    assert!(std::path::Path::new(epub_path).is_file());
    let _ = std::fs::remove_file(epub_path);

    Ok(())
}

// 从只选原文开始。旧卡片不能覆盖已保存的新译文，也不能借批注接口清空笔记。
async fn check_translation(client: &reqwest::Client, base: &str) -> anyhow::Result<()> {
    let post = |action: &str, body: &Value| {
        client
            .post(format!("{base}/api/ext/highlight/{action}"))
            .bearer_auth("write")
            .json(body)
    };
    let add = json!({
        "quoteOrig":"This passage needs a careful second reading.",
        "sourceUrl":"https://example.invalid/second-reading",
        "sourceTitle":"Reading twice", "externalId":"ext-hl:translate",
        "anchorJson":r#"{"quote":{"prefix":"example"}}"#,
        "tags":["原文摘录","手动标签"], "color":"green", "note":"对照前文"
    });
    let mut item = post("add", &add).send().await?.json::<Value>().await?["highlight"].clone();
    let id = item["id"].as_str().unwrap().to_owned();
    let first = json!({"id":id,"previousQuoteZh":"","quoteZh":"这段话值得细读。"});
    let denied = client
        .post(format!("{base}/api/ext/highlight/translation"))
        .bearer_auth("read")
        .json(&first)
        .send()
        .await?;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        post("update", &first).send().await?.status(),
        StatusCode::BAD_REQUEST
    );
    for bad in [
        json!([id, "", "不能按数组位置更新"]),
        json!({"id":id,"quoteZh":"缺少旧译"}),
        json!({"id":id,"previousQuoteZh":null,"quoteZh":"旧译非字符串"}),
        json!({"id":id,"previousQuoteZh":"","quoteZh":"  "}),
    ] {
        assert_eq!(
            post("translation", &bad).send().await?.status(),
            StatusCode::BAD_REQUEST
        );
    }

    item["quoteZh"] = first["quoteZh"].clone();
    for _ in 0..2 {
        let response = post("translation", &first).send().await?;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.json::<Value>().await?,
            json!({"ok":true,"highlight":item})
        );
    }
    for previous in ["", "这段话值得细读。 "] {
        let stale = json!({"id":id,"previousQuoteZh":previous,"quoteZh":"过期的备选译文"});
        let conflict = post("translation", &stale).send().await?;
        assert_eq!(conflict.status(), StatusCode::CONFLICT);
        let body = conflict.json::<Value>().await?;
        assert_eq!(body["ok"], false);
        assert_eq!(body["errorCode"], "translation_changed");
        assert!(body["error"].as_str().unwrap().contains("重新选中"));
    }
    let list = client
        .get(format!("{base}/api/ext/highlights/by-url"))
        .bearer_auth("read")
        .query(&[("url", add["sourceUrl"].as_str().unwrap())])
        .send()
        .await?
        .json::<Value>()
        .await?;
    assert_eq!(list["highlights"], json!([item]));
    assert_eq!(
        post("delete", &json!({"id":id})).send().await?.status(),
        StatusCode::OK
    );
    let missing = post("translation", &first).send().await?;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        missing.json::<Value>().await?["errorCode"],
        "highlight_missing"
    );
    Ok(())
}

#[test]
fn mcp_origin_guard_blocks_dns_rebinding_cross_port_and_extension_mcp() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(crate::test_state::make_test_state(dir.path()));
    let activity = Arc::new(Activity::default());
    let endpoint = Arc::new(Endpoint {
        activity: Arc::clone(&activity),
        state: state.clone(),
        tokens: PersistedMcpTokens {
            write_token: "write".into(),
            read_token: "read".into(),
        },
        legacy_token: String::new(),
        port: AtomicU16::new(0),
    });
    state.rt.block_on(async move {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        endpoint.port.store(port, Ordering::Relaxed);
        let mut connections = tokio::task::JoinSet::new();
        let checks = timeout(Duration::from_secs(10), async {
            let base = format!("http://127.0.0.1:{port}");
            let client = reqwest::Client::builder().no_proxy().build()?;

            // Evil origin rejected with 403 and no ACAO header
            let evil = client
                .post(format!("{base}/mcp"))
                .bearer_auth("write")
                .header("Origin", "https://evil.example")
                .json(&json!({"id":1,"jsonrpc":"2.0","method":"ping"}))
                .send()
                .await?;
            assert_eq!(evil.status(), StatusCode::FORBIDDEN);
            assert!(evil.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());

            // Other local port rejected
            let other_port = client
                .get(format!("{base}/health"))
                .header("Origin", "http://127.0.0.1:3000")
                .send()
                .await?;
            assert_eq!(other_port.status(), StatusCode::FORBIDDEN);

            // DNS rebinding Host rejected
            let rebind = client
                .get(format!("{base}/health"))
                .header("Host", format!("attacker.example:{port}"))
                .send()
                .await?;
            assert_eq!(rebind.status(), StatusCode::FORBIDDEN);

            // Extension origin forbidden on /mcp but allowed on /api/ext/handshake
            let ext_mcp = client
                .post(format!("{base}/mcp"))
                .bearer_auth("write")
                .header("Origin", "chrome-extension://jniolfihillilkoajpnonlbkhfkiicoo")
                .json(&json!({"id":2,"jsonrpc":"2.0","method":"ping"}))
                .send()
                .await?;
            assert_eq!(ext_mcp.status(), StatusCode::FORBIDDEN);

            let ext_ok = client
                .get(format!("{base}/api/ext/handshake"))
                .bearer_auth("read")
                .header("Origin", "chrome-extension://jniolfihillilkoajpnonlbkhfkiicoo")
                .send()
                .await?;
            assert_eq!(ext_ok.status(), StatusCode::OK);
            assert_eq!(
                ext_ok.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
                "chrome-extension://jniolfihillilkoajpnonlbkhfkiicoo"
            );

            // Cross-site Sec-Fetch-Site without Origin blocked
            let cross = client
                .post(format!("{base}/mcp"))
                .bearer_auth("write")
                .header("Sec-Fetch-Site", "cross-site")
                .json(&json!({"id":3,"jsonrpc":"2.0","method":"ping"}))
                .send()
                .await?;
            assert_eq!(cross.status(), StatusCode::FORBIDDEN);

            // CLI/no-origin allowed without ACAO header
            let cli = client.get(format!("{base}/health")).send().await?;
            assert_eq!(cli.status(), StatusCode::OK);
            assert!(cli.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN).is_none());

            // Same-origin reflected accurately
            let same = client
                .get(format!("{base}/health"))
                .header("Origin", &base)
                .send()
                .await?;
            assert_eq!(same.status(), StatusCode::OK);
            assert_eq!(same.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], base.as_str());

            // Activity counter must NOT increment on rejected requests
            assert_eq!(activity.posts.load(Relaxed), 0);
            Ok::<(), anyhow::Error>(())
        });
        tokio::pin!(checks);
        let result = loop {
            tokio::select! {
                done = &mut checks => break done,
                incoming = listener.accept() => {
                    let (socket, _) = incoming?;
                    connections.spawn(Arc::clone(&endpoint).serve(socket));
                }
            }
        };
        connections.shutdown().await;
        result??;
        Ok(())
    })
}

#[test]
fn ext_offline_sync_push_and_pull_roundtrip() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(crate::test_state::make_test_state(dir.path()));
    let endpoint = Arc::new(Endpoint {
        activity: Arc::new(Activity::default()),
        state: state.clone(),
        tokens: PersistedMcpTokens {
            write_token: "write".into(),
            read_token: "read".into(),
        },
        legacy_token: String::new(),
        port: AtomicU16::new(0),
    });
    state.rt.block_on(async move {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        endpoint.port.store(port, Ordering::Relaxed);
        let mut connections = tokio::task::JoinSet::new();
        let checks = timeout(Duration::from_secs(15), async {
            let base = format!("http://127.0.0.1:{port}");
            let client = reqwest::Client::builder().no_proxy().build()?;

            // 1. 握手包含 offlineSync 能力
            let hs = client
                .get(format!("{base}/api/ext/handshake"))
                .bearer_auth("read")
                .send()
                .await?
                .json::<Value>()
                .await?;
            let caps = hs["capabilities"].as_array().cloned().unwrap_or_default();
            assert!(caps.iter().any(|c| c.as_str() == Some("offlineSync")));

            // 2. 写权限校验：read token 不能 push
            let denied = client
                .post(format!("{base}/api/ext/sync/push"))
                .bearer_auth("read")
                .json(&json!({"highlights": []}))
                .send()
                .await?;
            assert_eq!(denied.status(), StatusCode::FORBIDDEN);

            // 3. 首次推送离线划线与生词
            let body = json!({
                "highlights": [{
                    "id": "hl_client_1",
                    "externalId": "ext_hl_1",
                    "quoteOrig": "Idempotent sync preserves reader notes.",
                    "quoteZh": "幂等同步能保留读者笔记。",
                    "note": "Offline thought",
                    "sourceTitle": "Sync Spec",
                    "sourceUrl": "https://example.com/sync-spec",
                    "color": "amber"
                }],
                "vocab": [{
                    "id": "vb_client_1",
                    "word": "idempotent",
                    "ipa": "/ˌaɪdəmˈpəʊtənt/",
                    "meaning": "幂等的",
                    "sentence": "Idempotent sync preserves reader notes.",
                    "sourceUrl": "https://example.com/sync-spec",
                    "familiarity": 2
                }],
                "clips": []
            });
            let push1 = client
                .post(format!("{base}/api/ext/sync/push"))
                .bearer_auth("write")
                .json(&body)
                .send()
                .await?
                .json::<Value>()
                .await?;
            assert_eq!(push1["ok"], true);
            assert_eq!(push1["pushed"]["highlights"], 1);
            assert_eq!(push1["pushed"]["vocab"], 1);
            let server_id = push1["highlightIdMap"]["hl_client_1"]
                .as_str()
                .unwrap_or("")
                .to_string();
            assert!(!server_id.is_empty());

            // 4. 重复推送保持幂等，不产生重复划线
            let push2 = client
                .post(format!("{base}/api/ext/sync/push"))
                .bearer_auth("write")
                .json(&body)
                .send()
                .await?
                .json::<Value>()
                .await?;
            assert_eq!(push2["ok"], true);
            assert_eq!(
                push2["highlightIdMap"]["hl_client_1"].as_str(),
                Some(server_id.as_str())
            );

            // 5. sync/pull 返回游标与该 URL 的唯一划线
            let pulled = client
                .get(format!("{base}/api/ext/sync/pull?url=https%3A%2F%2Fexample.com%2Fsync-spec"))
                .bearer_auth("read")
                .send()
                .await?
                .json::<Value>()
                .await?;
            assert_eq!(pulled["ok"], true);
            assert!(pulled["cursor"].as_i64().unwrap_or(0) > 0);
            assert_eq!(pulled["highlights"].as_array().map(Vec::len), Some(1));

            // 6. 删除墓碑生效
            let del = client
                .post(format!("{base}/api/ext/sync/push"))
                .bearer_auth("write")
                .json(&json!({
                    "highlights": [{
                        "id": "hl_client_1",
                        "serverId": server_id,
                        "deletedAt": 1700000000000i64
                    }]
                }))
                .send()
                .await?
                .json::<Value>()
                .await?;
            assert_eq!(del["ok"], true);
            let pulled_after = client
                .get(format!("{base}/api/ext/sync/pull?url=https%3A%2F%2Fexample.com%2Fsync-spec"))
                .bearer_auth("read")
                .send()
                .await?
                .json::<Value>()
                .await?;
            assert_eq!(pulled_after["highlights"].as_array().map(Vec::len), Some(0));

            Ok::<(), anyhow::Error>(())
        });
        tokio::pin!(checks);
        let result = loop {
            tokio::select! {
                done = &mut checks => break done,
                incoming = listener.accept() => {
                    let (socket, _) = incoming?;
                    connections.spawn(Arc::clone(&endpoint).serve(socket));
                }
            }
        };
        connections.shutdown().await;
        result??;
        Ok(())
    })
}

#[test]
fn sse_reply_streams_frames_advertises_ai_stream_and_cancels_on_drop() {
    assert!(EXT_CAPABILITIES.contains(&"aiStream"));
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let cancel = Arc::new(std::sync::atomic::AtomicBool::new(false));
        tx.send(Bytes::from_static(b"event: delta\ndata: {\"delta\":\"hi\"}\n\n"))
            .unwrap();
        drop(tx);
        let reply = sse_reply(rx, Arc::clone(&cancel));
        assert_eq!(reply.status(), StatusCode::OK);
        assert_eq!(
            reply.headers()[header::CONTENT_TYPE],
            "text/event-stream; charset=utf-8"
        );
        let collected = reply.into_body().collect().await.unwrap().to_bytes();
        assert!(String::from_utf8_lossy(&collected).contains("\"delta\":\"hi\""));
        assert!(cancel.load(Relaxed));
    });
}

#[test]
fn ext_quick_prompts_read_write_and_permissions() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let state = Arc::new(crate::test_state::make_test_state(dir.path()));
    let endpoint = Arc::new(Endpoint {
        activity: Arc::new(Activity::default()),
        state: state.clone(),
        tokens: PersistedMcpTokens {
            write_token: "write".into(),
            read_token: "read".into(),
        },
        legacy_token: String::new(),
        port: AtomicU16::new(0),
    });
    state.rt.block_on(async move {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let port = listener.local_addr()?.port();
        endpoint.port.store(port, Ordering::Relaxed);
        let mut connections = tokio::task::JoinSet::new();
        let checks = timeout(Duration::from_secs(15), async {
            let base = format!("http://127.0.0.1:{port}");
            let client = reqwest::Client::builder().no_proxy().build()?;

            // 1. Handshake advertises quickPrompts capability
            let hs = client
                .get(format!("{base}/api/ext/handshake"))
                .bearer_auth("read")
                .send()
                .await?
                .json::<Value>()
                .await?;
            assert_eq!(hs["ok"], true);
            assert!(
                hs["capabilities"]
                    .as_array()
                    .is_some_and(|arr| arr.iter().any(|v| v == "quickPrompts"))
            );

            // 2. Initial read returns initialized: false, prompts: null
            let initial = client
                .get(format!("{base}/api/ext/quick-prompts"))
                .bearer_auth("read")
                .send()
                .await?;
            assert_eq!(initial.status(), StatusCode::OK);
            let initial_json = initial.json::<Value>().await?;
            assert_eq!(initial_json["ok"], true);
            assert_eq!(initial_json["initialized"], false);
            assert!(initial_json["prompts"].is_null());

            // 3. Save with read-only token is forbidden
            let forbidden = client
                .post(format!("{base}/api/ext/quick-prompts/save"))
                .bearer_auth("read")
                .json(&json!({ "prompts": [] }))
                .send()
                .await?;
            assert_eq!(forbidden.status(), StatusCode::FORBIDDEN);

            // 4. Save with write token sanitizes and persists
            let saved = client
                .post(format!("{base}/api/ext/quick-prompts/save"))
                .bearer_auth("write")
                .json(&json!({
                    "prompts": [
                        {
                            "id": " p1 ",
                            "title": " 费曼讲透 ",
                            "slash": " /Feynman ",
                            "category": "understand",
                            "scope": "invalid_scope",
                            "body": " 用大白话讲透 "
                        },
                        {
                            "id": "p2",
                            "title": "商业拆解",
                            "category": "写作",
                            "scope": "article",
                            "prompt": "拆解商业模式",
                            "builtin": false
                        },
                        { "id": "", "title": "丢弃", "body": "无 ID" },
                        { "id": "p1", "title": "重复 ID", "body": "会被去重" }
                    ]
                }))
                .send()
                .await?;
            assert_eq!(saved.status(), StatusCode::OK);
            let saved_json = saved.json::<Value>().await?;
            assert_eq!(saved_json["ok"], true);
            let prompts = saved_json["prompts"].as_array().unwrap();
            assert_eq!(prompts.len(), 2);
            assert_eq!(prompts[0]["id"], "p1");
            assert_eq!(prompts[0]["title"], "费曼讲透");
            assert_eq!(prompts[0]["slash"], "feynman");
            assert!(prompts[0].get("category").is_none());
            assert_eq!(prompts[0]["scope"], "all");
            assert_eq!(prompts[0]["body"], "用大白话讲透");
            assert_eq!(prompts[0]["builtin"], false);
            assert_eq!(prompts[1]["id"], "p2");
            assert_eq!(prompts[1]["category"], "写作");
            assert_eq!(prompts[1]["scope"], "article");
            assert_eq!(prompts[1]["body"], "拆解商业模式");

            // 5. Subsequent read returns initialized: true and exact sanitized prompts
            let fetched = client
                .get(format!("{base}/api/ext/quick-prompts"))
                .bearer_auth("read")
                .send()
                .await?
                .json::<Value>()
                .await?;
            assert_eq!(fetched["ok"], true);
            assert_eq!(fetched["initialized"], true);
            assert_eq!(fetched["prompts"], saved_json["prompts"]);

            Ok::<(), anyhow::Error>(())
        });
        tokio::pin!(checks);
        let result = loop {
            tokio::select! {
                done = &mut checks => break done,
                incoming = listener.accept() => {
                    let (socket, _) = incoming?;
                    connections.spawn(Arc::clone(&endpoint).serve(socket));
                }
            }
        };
        connections.shutdown().await;
        result??;
        Ok(())
    })
}
