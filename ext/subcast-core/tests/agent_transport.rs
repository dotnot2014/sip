//! [INPUT]: 使用常规请求参数。启动 Python 合成工具并读取进程记录。
//! [OUTPUT]: 验证三种协议的本轮图片、代理入口、Claude 逐轮隔离和其他进程复用、取消、退出清理和生图隔离。
//! [POS]: 在 Unix 上离线测试 Sip 与 OAR 的边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
#![cfg(unix)]

use serde_json::{Value, json};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use subcast_core::agents::{self, Kind, Request};
use tokio::time::timeout;

// Reset and warm-up operate on the process-wide pool.
static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Peer {
    path: PathBuf,
    dir: tempfile::TempDir,
}

impl Peer {
    fn new(mode: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("custom agent");
        fs::write(&path, include_str!("fixtures/agent.py")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(dir.path().join("mode"), mode).unwrap();
        Self { path, dir }
    }

    fn log(&self) -> Vec<Value> {
        fs::read_to_string(self.dir.path().join("wire.jsonl"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    fn params(&self, method: &str) -> Vec<Value> {
        self.log()
            .into_iter()
            .filter(|m| m["method"] == method)
            .map(|m| m["params"].clone())
            .collect()
    }

    async fn ask(&self, kind: Kind, model: &str) -> String {
        let streamed = Mutex::new(String::new());
        let answer = timeout(
            Duration::from_secs(10),
            agents::complete(
                kind,
                &self.path,
                request(model),
                Arc::new(AtomicBool::new(false)),
                |d| streamed.lock().unwrap().push_str(d),
            ),
        )
        .await
        .unwrap()
        .unwrap_or_else(|e| panic!("{kind:?}: {e}"));
        assert_eq!(streamed.into_inner().unwrap(), answer);
        answer
    }
}

fn request(model: &str) -> Request<'_> {
    Request {
        system: "text only",
        user: "中文\n$HOME",
        model: Some(model),
        effort: Some("high"),
        json: true,
        quick: false,
    }
}

#[tokio::test]
async fn all_catalog_entries_use_the_selected_binary_and_a_private_workspace() {
    let _guard = SERIAL.lock().await;
    for kind in Kind::ALL {
        let peer = Peer::new("normal");
        let answer = peer.ask(kind, "sample").await;
        let log = peer.log();
        let cwd = PathBuf::from(log[0]["cwd"].as_str().unwrap());
        assert_eq!(log[0]["cwdExists"], true);
        assert_eq!(cwd.is_dir(), kind != Kind::Claude);
        let args = log[0]["argv"].as_array().unwrap();
        let text = match kind {
            Kind::Claude => {
                assert_eq!(answer, "claude");
                assert!(args.windows(2).any(|p| p == [json!("--tools"), json!("")]));
                assert!(args.contains(&json!("--strict-mcp-config")));
                let pos = args
                    .iter()
                    .position(|v| v == "--system-prompt-file")
                    .unwrap();
                let file = PathBuf::from(args[pos + 1].as_str().unwrap());
                assert_eq!(log[0]["instructions"], "text only");
                assert_eq!(log[0]["sharedPermissions"], 0);
                assert!(!file.exists());
                log[1]["message"]["content"].clone()
            }
            Kind::Codex => {
                assert_eq!(answer, "t1");
                assert!(args.contains(&json!("mcp_servers={}")));
                let thread = &peer.params("thread/start")[0];
                assert_eq!(thread["baseInstructions"], "text only");
                assert_eq!(thread["ephemeral"], true);
                assert_eq!(thread["isolatedDynamicTools"], true);
                assert_eq!(thread["dynamicTools"], json!([]));
                assert_eq!(thread["environments"], json!([]));
                assert_eq!(thread["sandbox"], "read-only");
                assert_eq!(thread["approvalPolicy"], "never");
                let turn = &peer.params("turn/start")[0];
                assert_eq!(turn["effort"], "high");
                turn["input"][0]["text"].clone()
            }
            _ => {
                assert_eq!(answer, "s1好", "{kind:?}");
                let expected: &[&str] = match kind {
                    Kind::Antigravity => &[
                        "acp",
                        "--agent",
                        "subcast",
                        "--include-default-customizations=false",
                        "--disable-telemetry",
                    ],
                    Kind::Kimi
                    | Kind::Opencode
                    | Kind::Kilo
                    | Kind::Mimo
                    | Kind::Goose
                    | Kind::Hermes
                    | Kind::Omp => &["acp"],
                    Kind::Gemini
                    | Kind::Qwen
                    | Kind::Copilot
                    | Kind::Codebuddy
                    | Kind::Auggie
                    | Kind::Cline
                    | Kind::QoderCn => &["--acp"],
                    Kind::Cursor => &["--disable-auto-update", "acp"],
                    Kind::Grok => &["agent", "stdio"],
                    Kind::Dsh => &["--profile", "acp"],
                    Kind::Kiro => &["acp", "--agent-engine", "v3", "--auth-method", "cli"],
                    Kind::Droid => &["exec", "--output-format", "acp"],
                    Kind::Devin => &["acp", "--process-model", "in-process"],
                    Kind::Claude | Kind::Codex => unreachable!(),
                };
                assert_eq!(log[0]["argv"], json!(expected), "{kind:?}");
                if kind == Kind::Antigravity {
                    assert_eq!(log[0]["noUpdate"], "1");
                    let def = log[0]["agent"].as_str().unwrap();
                    assert!(def.contains("tools: []") && def.contains("inheritMcp: false"));
                }
                if kind == Kind::Gemini {
                    assert_eq!(log[0]["noBrowser"], "true");
                }
                assert_eq!(
                    peer.params("initialize")[0]["clientCapabilities"],
                    json!({"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false})
                );
                assert!(
                    log.iter()
                        .any(|m| m["id"] == 42 && m["result"]["outcome"]["outcome"] == "cancelled")
                );
                let settings = peer.params("session/set_config_option");
                assert_eq!(settings[0]["value"], "sample");
                assert_eq!(settings[1]["value"], "high");
                let prompt = peer.params("session/prompt")[0]["prompt"][0]["text"].clone();
                assert!(prompt.as_str().unwrap().starts_with("text only\n\n---\n\n"));
                prompt
            }
        };
        let text = text.as_str().unwrap();
        assert!(text.contains("中文\n$HOME") && text.contains("JSON only"));
        agents::reset_pool(Some(kind)).await;
        assert!(!cwd.exists(), "workspace leaked for {kind:?}");
    }
}

#[tokio::test]
async fn warm_requests_have_new_sessions_and_never_switch_executables_silently() {
    let _guard = SERIAL.lock().await;
    let first = Peer::new("normal");
    let second = Peer::new("normal");
    let kind = Kind::Kimi;
    agents::warm(kind, &first.path).await;
    assert_eq!(first.ask(kind, "a").await, "s1好");
    assert_eq!(first.ask(kind, "b").await, "s2好");
    assert_eq!(second.ask(kind, "b").await, "s1好");
    assert_eq!(first.params("initialize").len(), 1);
    assert_ne!(first.log()[0]["cwd"], second.log()[0]["cwd"]);
    agents::reset_pool(Some(kind)).await;
}

#[tokio::test]
async fn probes_and_model_lists_do_not_send_prompts_or_duplicate_session_creation() {
    let _guard = SERIAL.lock().await;
    let p = Peer::new("legacy");
    assert_eq!(agents::probe(Kind::Gemini, &p.path).await.unwrap(), "ready");
    assert_eq!(
        agents::models(Kind::Gemini, &p.path).await.unwrap()[0].id,
        "sample"
    );
    assert_eq!(p.params("session/new").len(), 2);
    assert!(p.params("session/prompt").is_empty());
    let launches: Vec<_> = p
        .log()
        .into_iter()
        .filter_map(|m| m.get("argv").cloned())
        .collect();
    assert_eq!(
        launches,
        vec![
            json!(["--acp"]),
            json!(["--experimental-acp"]),
            json!(["--experimental-acp"])
        ]
    );
    let p = Peer::new("normal");
    assert_eq!(
        agents::models(Kind::Codex, &p.path).await.unwrap()[0].efforts,
        ["low", "high"]
    );
    assert!(p.params("turn/start").is_empty());
}

#[tokio::test]
async fn antigravity_checks_readback_and_applies_family_before_thought_level() {
    let _guard = SERIAL.lock().await;
    let p = Peer::new("levels");
    p.ask(Kind::Antigravity, "family-high").await;
    let values: Vec<_> = p
        .params("session/set_config_option")
        .into_iter()
        .map(|v| v["value"].clone())
        .collect();
    assert_eq!(values, ["family-high", "family", "high"]);
    agents::reset_pool(Some(Kind::Antigravity)).await;
}

#[tokio::test]
async fn cancellation_and_exit_reclaim_the_slot_and_the_next_request_starts_clean() {
    let _guard = SERIAL.lock().await;
    for mode in ["wait", "exit"] {
        let p = Peer::new(mode);
        let kind = Kind::Opencode;
        let cancel = Arc::new(AtomicBool::new(false));
        let error = timeout(
            Duration::from_secs(6),
            agents::complete(kind, &p.path, request("m"), cancel.clone(), |_| {
                cancel.store(true, Ordering::Relaxed)
            }),
        )
        .await
        .unwrap()
        .unwrap_err();
        if mode == "wait" {
            assert!(error.to_string().contains("取消"));
        } else {
            assert!(error.to_string().contains("fixture disconnected"));
        }
        assert!(
            !agents::pool_status()
                .iter()
                .any(|s| s.kind == kind && (s.active != 0 || s.idle != 0))
        );
        fs::write(p.dir.path().join("mode"), "normal").unwrap();
        assert_eq!(p.ask(kind, "m").await, "s1好");
        assert_eq!(p.params("initialize").len(), 2);
        agents::reset_pool(Some(kind)).await;
    }
}

#[tokio::test]
async fn resetting_during_initialization_or_model_selection_cancels_before_the_prompt() {
    let _guard = SERIAL.lock().await;
    let kind = Kind::Kimi;
    for mode in ["stall-init", "stall-config"] {
        let peer = Peer::new(mode);
        let cancel = Arc::new(AtomicBool::new(false));
        let request = agents::complete(kind, &peer.path, request("sample"), cancel.clone(), |_| {});
        let reset = async {
            while !peer.dir.path().join("stalled").exists() {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
            agents::reset_pool(Some(kind)).await;
        };
        let (result, ()) = timeout(Duration::from_secs(6), async {
            tokio::join!(request, reset)
        })
        .await
        .unwrap();
        assert!(cancel.load(Ordering::Relaxed));
        assert!(result.unwrap_err().to_string().contains("取消"));
        assert!(peer.params("session/prompt").is_empty());
        assert!(
            !agents::pool_status()
                .iter()
                .any(|s| s.kind == kind && (s.active != 0 || s.idle != 0))
        );
        fs::write(peer.dir.path().join("mode"), "normal").unwrap();
        assert_eq!(peer.ask(kind, "sample").await, "s1好");
        agents::reset_pool(Some(kind)).await;
    }
}

#[tokio::test]
async fn claude_isolates_each_turn_and_host_shutdown_drains_other_clients() {
    let _guard = SERIAL.lock().await;
    let peer = Peer::new("normal");
    let kind = Kind::Claude;
    let launches = || {
        peer.log()
            .into_iter()
            .filter_map(|m| m.get("argv").cloned())
            .map(|args| {
                let args = args.as_array().unwrap();
                let value = |flag: &str| {
                    let i = args.iter().position(|arg| arg == flag).unwrap();
                    args[i + 1].as_str().unwrap().to_owned()
                };
                (
                    value("--model"),
                    PathBuf::from(value("--system-prompt-file")),
                )
            })
            .collect::<Vec<_>>()
    };
    for _ in 0..6 {
        peer.ask(kind, "one").await;
    }
    let first = launches();
    assert_eq!(first.len(), 6);
    let paths: std::collections::HashSet<_> = first.iter().map(|(_, path)| path).collect();
    assert_eq!(paths.len(), 6);
    assert!(paths.iter().all(|path| !path.exists()));
    peer.ask(kind, "one").await;
    peer.ask(kind, "two").await;
    let mut changed = request("two");
    changed.system = "different instructions";
    let result = timeout(
        Duration::from_secs(10),
        agents::complete(
            kind,
            &peer.path,
            changed,
            Arc::new(AtomicBool::new(false)),
            |_| {},
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(result, "claude");
    let all = launches();
    assert_eq!(
        all.iter().map(|(m, _)| m.as_str()).collect::<Vec<_>>(),
        [
            "one", "one", "one", "one", "one", "one", "one", "two", "two"
        ]
    );
    assert_eq!(
        peer.log()
            .iter()
            .rev()
            .find(|m| m.get("argv").is_some())
            .unwrap()["instructions"],
        "different instructions"
    );
    let other = Peer::new("normal");
    assert_eq!(other.ask(Kind::Gemini, "sample").await, "s1好");
    let workspace = PathBuf::from(other.log()[0]["cwd"].as_str().unwrap());
    assert!(workspace.is_dir());
    assert!(agents::shutdown_pool(Duration::from_secs(5)).await);
    assert!(all.iter().all(|(_, file)| !file.exists()));
    assert!(!workspace.exists());
    assert!(agents::shutdown_pool(Duration::from_secs(1)).await);
}

#[tokio::test]
async fn a_delayed_eof_does_not_keep_scratch_files_past_the_quit_budget() {
    let _guard = SERIAL.lock().await;
    let peer = Peer::new("stall-close");
    // 用可复用的 Gemini 验证空闲进程退出超时。Claude 每轮结束即回收。
    assert_eq!(peer.ask(Kind::Gemini, "sample").await, "s1好");
    let cwd = PathBuf::from(peer.log()[0]["cwd"].as_str().unwrap());
    assert!(cwd.is_dir());
    let next = Peer::new("normal");
    // Poll shutdown first so we exercise admission while the old peer
    // deliberately holds its end of the pipe open.
    let (drained, listing) = tokio::join!(
        biased;
        agents::shutdown_pool(Duration::from_millis(150)),
        agents::models(Kind::Gemini, &next.path)
    );
    assert!(!drained);
    assert!(listing.unwrap_err().to_string().contains("取消"));
    assert!(!next.dir.path().join("wire.jsonl").exists());
    assert!(!cwd.exists());
    assert_eq!(next.ask(Kind::Gemini, "sample").await, "s1好");
    assert!(agents::shutdown_pool(Duration::from_secs(1)).await);
}

#[tokio::test]
async fn shutdown_waits_for_active_workspaces_before_reporting_success() {
    let _guard = SERIAL.lock().await;
    let active = Peer::new("stall-prompt");
    let warming = Peer::new("stall-init");
    let listing = Peer::new("stall-init");
    let probing = Peer::new("stall-init");
    let cancel = Arc::new(AtomicBool::new(false));
    let ask = agents::complete(
        Kind::Claude,
        &active.path,
        request("sample"),
        cancel.clone(),
        |_| {},
    );
    let warm = agents::warm(Kind::Kimi, &warming.path);
    let models = agents::models(Kind::Gemini, &listing.path);
    let probe = agents::probe(Kind::Qwen, &probing.path);
    let quit = async {
        let peers = [&active, &warming, &listing, &probing];
        while peers.iter().any(|p| !p.dir.path().join("stalled").exists()) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let mut files: Vec<PathBuf> = peers
            .iter()
            .map(|p| PathBuf::from(p.log()[0]["cwd"].as_str().unwrap()))
            .collect();
        let args = active.log()[0]["argv"].as_array().unwrap().clone();
        let i = args
            .iter()
            .position(|a| a == "--system-prompt-file")
            .unwrap();
        files.push(PathBuf::from(args[i + 1].as_str().unwrap()));
        assert!(files.iter().all(|p| p.exists()));
        let drained = agents::shutdown_pool(Duration::from_millis(150)).await;
        let remaining: Vec<_> = files
            .iter()
            .enumerate()
            .filter_map(|(i, p)| p.exists().then_some(i))
            .collect();
        assert!(
            drained && remaining.is_empty(),
            "drained={drained}, remaining={remaining:?}"
        );
    };
    let (answer, (), models, probe, ()) = timeout(Duration::from_secs(6), async {
        tokio::join!(ask, warm, models, probe, quit)
    })
    .await
    .unwrap();
    assert!(cancel.load(Ordering::Relaxed));
    assert!(answer.is_err() && models.is_err() && probe.is_err());
    // A later standalone invocation may reuse the same host runtime.
    let next = Peer::new("normal");
    assert_eq!(next.ask(Kind::Gemini, "sample").await, "s1好");
    assert!(agents::shutdown_pool(Duration::from_secs(1)).await);
}

#[tokio::test]
async fn dropping_an_active_request_wakes_the_fifo_queue_in_order() {
    use futures_util::poll;

    let _guard = SERIAL.lock().await;
    agents::set_max_parallel(0);
    let kind = Kind::Opencode;
    assert_eq!(kind.max_parallel(), 1);
    let first = Peer::new("stall-init");
    let other = Peer::new("normal");
    let mut active = Box::pin(agents::complete(
        kind,
        &first.path,
        request("a"),
        Default::default(),
        |_| {},
    ));
    assert!(poll!(&mut active).is_pending());

    let events = Mutex::new(Vec::new());
    let queued = |id| {
        agents::complete_with_status(
            kind,
            &other.path,
            request("a"),
            Default::default(),
            |_| {},
            {
                let events = &events;
                move |label| events.lock().unwrap().push((id, label.to_owned()))
            },
        )
    };
    let mut second = Box::pin(queued(2));
    let mut third = Box::pin(queued(3));
    assert!(poll!(&mut second).is_pending());
    assert!(poll!(&mut third).is_pending());
    let status = agents::pool_status()
        .into_iter()
        .find(|s| s.kind == kind)
        .unwrap();
    assert_eq!((status.active, status.queued), (1, 2));
    drop(active);
    // Deliberately poll the last arrival first after capacity is released.
    let (last, next) = timeout(Duration::from_secs(10), async {
        tokio::join!(biased; third, second)
    })
    .await
    .unwrap();
    assert_eq!(next.unwrap(), "s1好");
    assert_eq!(last.unwrap(), "s2好");
    let events = events.into_inner().unwrap();
    assert_eq!(events.len(), 4);
    assert!(events[0].1.contains("排队中") && events[0].1.contains("第 1 位"));
    assert!(events[1].1.contains("第 2 位"));
    assert_eq!(&events[2..], &[(2, String::new()), (3, String::new())]);
    agents::reset_pool(Some(kind)).await;
    agents::set_max_parallel(3);
}

#[tokio::test]
async fn resizing_and_resetting_are_visible_to_running_and_queued_callers() {
    use futures_util::poll;

    let _guard = SERIAL.lock().await;
    let kind = Kind::Qwen;
    agents::set_max_parallel(1);
    let blocked = Peer::new("stall-init");
    let flags: [Arc<AtomicBool>; 3] = Default::default();
    let mut jobs = flags.each_ref().map(|flag| {
        Box::pin(agents::complete(
            kind,
            &blocked.path,
            request("m"),
            flag.clone(),
            |_| {},
        ))
    });
    for job in &mut jobs {
        assert!(poll!(job).is_pending());
    }
    agents::set_max_parallel(2);
    assert!(poll!(&mut jobs[1]).is_pending());
    let status = agents::pool_status()
        .into_iter()
        .find(|s| s.kind == kind)
        .unwrap();
    assert_eq!((status.active, status.queued), (2, 1));
    agents::reset_pool(Some(kind)).await;
    assert!(flags.iter().all(|f| f.load(Ordering::Relaxed)));
    let [one, two, three] = jobs;
    let (one, two, three) = timeout(Duration::from_secs(2), async {
        tokio::join!(one, two, three)
    })
    .await
    .unwrap();
    assert!(one.unwrap_err().to_string().contains("取消"));
    assert!(two.unwrap_err().to_string().contains("取消"));
    assert!(three.unwrap_err().to_string().contains("重置"));
    assert!(
        !agents::pool_status()
            .iter()
            .any(|s| s.kind == kind && (s.active + s.queued + s.idle > 0))
    );
    agents::set_max_parallel(12);
    assert_eq!(agents::max_parallel_limit(), 6);
    agents::set_max_parallel(3);
}

#[tokio::test]
async fn older_clis_and_rejected_model_ids_keep_their_upgrade_guidance() {
    let _guard = SERIAL.lock().await;
    for (kind, hint) in [
        (Kind::Gemini, "@google/gemini-cli"),
        (Kind::Qwen, "@qwen-code/qwen-code"),
        (Kind::Antigravity, "agy update"),
    ] {
        let peer = Peer::new("old");
        let err = agents::models(kind, &peer.path)
            .await
            .unwrap_err()
            .to_string();
        assert!(err.contains(hint), "{kind:?}: {err}");
    }
    for id in ["unknown-high", "family-turbo", "family-medium-high"] {
        let peer = Peer::new("reject-model");
        let err = agents::complete(
            Kind::Antigravity,
            &peer.path,
            request(id),
            Default::default(),
            |_| {},
        )
        .await
        .unwrap_err();
        assert!(err.to_string().contains(id));
        assert!(peer.params("session/prompt").is_empty());
    }
}

#[tokio::test]
async fn codex_image_jobs_are_one_shot_and_do_not_relax_text_policy() {
    let _guard = SERIAL.lock().await;
    let peer = Peer::new("image");
    let kind = Kind::Codex;
    agents::reset_pool(Some(kind)).await;
    agents::warm(kind, &peer.path).await;
    let out = tempfile::tempdir().unwrap();
    let image = agents::codex_image(&peer.path, out.path(), "fixture", Some("pick"))
        .await
        .unwrap();
    assert_eq!(image.base64.as_deref(), Some("b2Fy"));
    assert_eq!(image.message, "note");
    assert_eq!(peer.params("initialize").len(), 2);
    let thread = &peer.params("thread/start")[0];
    assert_eq!(thread["model"], "pick");
    assert_eq!(thread["serviceName"], "sip_imagegen");
    assert_eq!(thread["cwd"], out.path().to_str().unwrap());
    assert_eq!(thread["approvalPolicy"], "never");
    assert_eq!(thread["sandbox"], "workspace-write");
    assert_eq!(thread["ephemeral"], true);
    assert_eq!(thread["experimentalRawEvents"], true);
    let status = agents::pool_status()
        .into_iter()
        .find(|s| s.kind == kind)
        .unwrap();
    assert_eq!((status.idle, status.active), (1, 0));
    agents::reset_pool(Some(kind)).await;
}

#[tokio::test]
async fn codex_auto_effort_and_multilingual_claude_instructions_are_preserved() {
    let _guard = SERIAL.lock().await;
    let peer = Peer::new("normal");
    let mut req = request("m");
    req.effort = Some("auto");
    agents::complete(Kind::Codex, &peer.path, req, Default::default(), |_| {})
        .await
        .unwrap();
    assert_eq!(peer.params("turn/start")[0]["effort"], "low");
    let claude = Peer::new("normal");
    let mut req = request("m");
    req.system = "long transcript\n中文测试";
    agents::complete(Kind::Claude, &claude.path, req, Default::default(), |_| {})
        .await
        .unwrap();
    let log = claude.log();
    let args = log[0]["argv"].as_array().unwrap();
    let path = PathBuf::from(
        args.windows(2)
            .find(|pair| pair[0] == "--system-prompt-file")
            .unwrap()[1]
            .as_str()
            .unwrap(),
    );
    assert_eq!(log[0]["instructions"], "long transcript\n中文测试");
    assert!(agents::shutdown_pool(Duration::from_secs(4)).await);
    assert!(!path.exists());
}

#[tokio::test]
async fn article_vision_native_image_blocks_and_capability_refusal() {
    use oar::local::{Pool, Prompt, Target};
    let _guard = SERIAL.lock().await;
    let pool = Pool::default();
    for (kind, mode) in [
        (Kind::Codex, "vision"),
        (Kind::Claude, "vision"),
        (Kind::Gemini, "vision"),
        (Kind::Gemini, "normal"),
    ] {
        let peer = Peer::new(mode);
        let target = Target::new(kind.into(), &peer.path);
        let prompt = Prompt {
            text: "描述画面",
            images: &["YWJj".to_string()],
            ..Default::default()
        };
        let reply = timeout(
            Duration::from_secs(15),
            pool.complete(&target, prompt, Default::default(), |_| {}, |_| {}),
        ).await.unwrap();
        if mode == "normal" {
            assert!(reply.unwrap_err().to_string().contains("does not support image"));
            assert!(peer.params("session/prompt").is_empty());
            continue;
        }
        reply.unwrap();
        match kind {
            Kind::Codex => {
                let parts = &peer.params("turn/start")[0]["input"];
                assert_eq!(parts[1], json!({"type":"image","url":"data:image/jpeg;base64,YWJj"}));
            }
            Kind::Claude => {
                let log = peer.log();
                let msg = log.iter().find(|m| m["type"] == "user").unwrap();
                let part = &msg["message"]["content"][1];
                assert_eq!(part["source"]["media_type"], "image/jpeg");
                assert_eq!(part["source"]["data"], "YWJj");
            }
            _ => {
                let parts = &peer.params("session/prompt")[0]["prompt"];
                assert_eq!(parts[1], json!({"type":"image","mimeType":"image/jpeg","data":"YWJj"}));
            }
        }
    }
    pool.shutdown(Duration::from_secs(2)).await;
}
