//! [INPUT]: 使用常规请求参数。Claude 模拟版本与登录查询。用 npm 启动实际 Node。Python 观察窗口并模拟两种协议。
//! [OUTPUT]: 只枚举安装位置不启动助手。手动查询也不显示终端。验证 Windows 路径、参数和 Codex、dsh 预热与重启时的窗口。
//! [POS]: 在独立进程中覆盖 Sip 与 OAR 在 Windows 上的调用边界。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
#![cfg(windows)]

use oar::local::SearchPath;
use std::{env, fs};
use subcast_core::agents::{self, Kind};

#[tokio::test]
#[ignore = "需要 Node.js，在 Windows 构建任务中运行"]
async fn launches_npm_agent_from_a_unicode_folder() {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("测试工具 #1");
    fs::create_dir(&bin).unwrap();
    let shim = bin.join("codex.cmd");
    fs::write(&shim, "@node \"%~dp0agent.cjs\" %*\r\n").unwrap();
    fs::write(
        bin.join("agent.cjs"),
        "console.log(JSON.stringify(process.argv.slice(2)))",
    )
    .unwrap();

    let path = env::var_os("PATH").unwrap();
    let joined = env::join_paths(std::iter::once(bin).chain(env::split_paths(&path))).unwrap();
    let mut environment = oar::Environment::new();
    environment.insert("PATH".into(), Some(joined.into_string().unwrap()));
    let found = SearchPath::new(&environment).find(Kind::Codex.into());
    assert_eq!(found.as_ref(), Some(&shim));

    agents::set_path_overrides([(Kind::Codex, shim.clone())].into());
    let selected = agents::path_of(Kind::Codex).unwrap();
    assert_eq!(selected, shim);
    let args = ["--model", "测试模型 & 100% (beta)", "C:\\字幕 文件\\a.srt"];
    let (ok, output) = agents::run_cli(&selected, &args, 10).await.unwrap();
    assert!(ok, "{output}");
    assert_eq!(serde_json::from_str::<Vec<String>>(&output).unwrap(), args);
}

// 与图形版 Sip 一样，启动代理时宿主不提供可继承的控制台。
// 观察进程先脱离自身控制台，再用实际 node.exe 的 PID 查询窗口。
const OBSERVE: &str = r#"
import ctypes as c
import json, sys
from pathlib import Path

kernel = c.WinDLL("kernel32", use_last_error=True)
user = c.WinDLL("user32", use_last_error=True)
kernel.GetConsoleWindow.restype = c.c_void_p
user.IsWindowVisible.argtypes = [c.c_void_p]
kernel.FreeConsole()
pid = int(sys.argv[1])
attached = kernel.AttachConsole(pid)
error = 0 if attached else c.get_last_error()
hwnd = kernel.GetConsoleWindow() if attached else None
visible = bool(hwnd and user.IsWindowVisible(hwnd))
with Path(__file__).with_name("windows.jsonl").open("a", encoding="utf8") as log:
    print(json.dumps(dict(pid=pid, exe=Path(sys.argv[2]).name, args=sys.argv[3:],
        error=error, visible=visible, hasWindow=bool(hwnd))), file=log)
"#;

// windowsHide 仅应用于观察器与协议替身。被观察的 Node 由 Sip 的真实启动链创建。
const NODE_PEER: &str = r#"
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const args = process.argv.slice(2);
function run(file, params, stdio) {
    const p = spawnSync("python", ["-X", "utf8", join(__dirname, file), ...params],
            { windowsHide: true, stdio });
    if (p.error) throw p.error;
    if (p.status !== 0) process.exit(p.status || 1);
}
run("observe.py", [String(process.pid), process.execPath, ...args], "ignore");
if (args.join(" ") === "--version") console.log("2.0.1");
else if (args.join(" ") === "auth status --json") console.log('{"loggedIn":true}');
else run("agent.py", args, "inherit");
"#;

fn detach_console() {
    // 只影响这个测试进程。CI 的控制台不能替代桌面程序的启动环境。
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn FreeConsole() -> i32;
    }
    // SAFETY: FreeConsole 不接收指针。已无控制台时调用无副作用。
    unsafe { FreeConsole() };
}

#[tokio::test]
#[ignore = "需要 Windows、Node.js 和 Python，在隔离的 Windows 验收任务中运行"]
async fn passive_discovery_never_launches_claude_and_explicit_queries_stay_hidden() {
    use serde_json::{Value, json};
    detach_console();
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("本机助手 claude");
    fs::create_dir(&bin).unwrap();
    let shim = bin.join("claude.cmd");
    fs::write(&shim, "@node \"%~dp0cli.js\" %*\r\n").unwrap();
    fs::write(bin.join("cli.js"), NODE_PEER).unwrap();
    fs::write(bin.join("observe.py"), OBSERVE).unwrap();
    let log = bin.join("windows.jsonl");
    let prior = agents::path_overrides();
    agents::set_path_overrides([(Kind::Claude, shim.clone())].into());
    for _ in 0..2 {
        let found = agents::installed()
            .into_iter()
            .find(|a| a.kind == Kind::Claude)
            .unwrap();
        assert_eq!(std::path::Path::new(&found.path), shim.as_path());
        assert!(found.version.is_empty());
        assert_eq!(found.login, "unknown");
        assert!(!log.exists());
    }
    let (ok, version) = agents::run_cli(&shim, &["--version"], 10).await.unwrap();
    assert!(ok && version.contains("2.0.1"));
    assert_eq!(agents::probe(Kind::Claude, &shim).await.unwrap(), "ready");
    agents::set_path_overrides(prior);
    let launches: Vec<Value> = fs::read_to_string(log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(launches.len(), 2);
    assert_eq!(launches[0]["args"], json!(["--version"]));
    assert_eq!(launches[1]["args"], json!(["auth", "status", "--json"]));
    for event in launches {
        println!("claude {event}");
        assert!(matches!(event["error"].as_i64(), Some(0 | 6)));
        assert_eq!(event["visible"], false);
    }
}

#[tokio::test]
#[ignore = "需要 Windows、Node.js 和 Python，在隔离的 Windows 验收任务中运行"]
async fn codex_and_dsh_start_and_restart_without_a_visible_node_console() {
    use serde_json::{Value, json};
    use std::time::Duration;

    detach_console();
    let dir = tempfile::tempdir().unwrap();
    let mut visible = Vec::new();
    for (kind, name, entry, expected) in [
        (Kind::Codex, "codex", "codex.js", "t1"),
        (Kind::Dsh, "dsh", "bin.js", "s1好"),
    ] {
        let bin = dir.path().join(format!("本机助手 {name}"));
        fs::create_dir(&bin).unwrap();
        let shim = bin.join(format!("{name}.cmd"));
        fs::write(&shim, format!("@node \"%~dp0{entry}\" %*\r\n")).unwrap();
        fs::write(bin.join(entry), NODE_PEER).unwrap();
        fs::write(bin.join("mode"), "normal").unwrap();
        fs::write(bin.join("observe.py"), OBSERVE).unwrap();
        fs::write(bin.join("agent.py"), include_str!("fixtures/agent.py")).unwrap();

        for _ in 0..2 {
            let answer = tokio::time::timeout(Duration::from_secs(25), async {
                agents::warm(kind, &shim).await;
                let request = agents::Request {
                    system: "text only",
                    user: "hi",
                    model: Some("sample"),
                    effort: None,
                    json: false,
                    quick: false,
                };
                agents::complete(kind, &shim, request, Default::default(), |_| {}).await
            })
            .await;
            agents::reset_pool(Some(kind)).await;
            assert_eq!(answer.expect("助手启动超时").unwrap(), expected);
        }

        let log = fs::read_to_string(bin.join("windows.jsonl")).unwrap();
        let launches: Vec<Value> = log
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(launches.len(), 2, "{log}");
        for launch in launches {
            println!("{name} {launch}");
            assert!(
                launch["exe"]
                    .as_str()
                    .unwrap()
                    .eq_ignore_ascii_case("node.exe")
            );
            if kind == Kind::Codex {
                assert_eq!(launch["args"][0], "app-server");
            } else {
                assert_eq!(launch["args"], json!(["--profile", "acp"]));
            }
            // AttachConsole 返回 ERROR_INVALID_HANDLE 表示目标没有控制台。
            assert!(matches!(launch["error"].as_i64(), Some(0 | 6)), "{launch}");
            if launch["visible"] != false {
                visible.push(launch);
            }
        }
    }
    assert!(visible.is_empty(), "发现可见控制台 {visible:?}");
}
