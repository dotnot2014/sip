"""
[INPUT]: 真实 Sip 入口、NSH 无界面引擎和独立目录的模拟 ACP 程序。
[OUTPUT]: 用模拟程序的版本回执确认 ACP 初始化。校验退出顺序和子进程清理。
[POS]: NSH 释放应用时触发退出回调。此测试与常规用例分开运行。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]

# -- 测试目录以外的程序不应出现在本机助手列表。 --
DISCOVERY = """
import { mount, signal, Text } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../../src/api/client";

const status = signal("pending");
mount(() => <Window id="main" title="CI"><Text>{status()}</Text></Window>);
void sipApi.detectAgents(true).then(({ agents }) => status.set(agents.length ? "unexpected" : "isolated"));
"""

# -- 由模拟程序报告握手状态。App 沿用自身的文件访问范围。 --
PEER = """#!/bin/sh
base=$(dirname "$0")
if [ "$1" = "--version" ]; then
    if [ -f "$base/stalled" ]; then echo sip-acp-ready; else echo sip-acp-starting; fi
    exit 0
fi
exec python3 "$base/agent.py" "$@"
"""

# -- 观察退出调用。由 NSH 释放应用，保持原始退出路径。 --
ENTRY = """
import "../../App";
import { Storage } from "nsh";
import { sipApi } from "../../src/api/client";

const phaseKey = "ci.agentShutdown.phase";
let initialized = false;
let modelPending = true;
let quitting = false;

async function observeHandshake() {
  while (modelPending && !quitting) {
    const { agents } = await sipApi.detectAgents(false);
    if (agents.some(agent => agent.kind === "qoder-cn" && agent.version === "sip-acp-ready")) {
      if (!modelPending || quitting) return;
      initialized = true;
      console.log("sip-agent-initialize:observed");
      await Storage.setItem(phaseKey, "initialized");
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

async function modelFinished(phase: string, detail: string) {
  modelPending = false;
  if (quitting) return;
  console.log("sip-agent-model:" + phase + ": " + detail);
  await Storage.setItem(phaseKey, phase);
}

const shutdown = sipApi.shutdownAgentPool;
sipApi.shutdownAgentPool = async () => {
  quitting = true;
  console.log("sip-agent-quit:" + (initialized && modelPending ? "in-flight" : "not-in-flight"));
  const result = await shutdown();
  console.log("sip-agent-shutdown:" + result.drained);
  return result;
};

void sipApi.fetchAgentModels("cli-qoder-cn").then(
  () => modelFinished("finished", "模型查询在退出前结束"),
  error => modelFinished("failed", String(error)),
).catch(error => console.log("sip-agent-observer-error:" + String(error)));
void observeHandshake().catch(error => {
  console.log("sip-agent-observer-error:" + String(error));
  return Storage.setItem(phaseKey, "observer-failed").catch(storageError => {
    console.log("sip-agent-observer-error:" + String(storageError));
  });
});
"""

WAIT_FOR_INITIALIZE = """
const phase = () => app.storage()["ci.agentShutdown.phase"];
await app.waitUntil(() => Boolean(phase()), { timeout: 15000 });
expect(phase()).toBe("initialized");
"""


class AgentShutdown(unittest.TestCase):
    def test_no_discovery_outside_fixture_directory(self):
        (ROOT / "target").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT / "target") as tmp:
            base = Path(tmp)
            entry = base / "discover.tsx"
            entry.write_text(DISCOVERY, encoding="utf8")
            isolated = base / "empty"
            isolated.mkdir()
            # PATH 中明确放置一个能运行的工具。即使构建机没有安装助手，也能验证隔离。
            decoy = base / "qoderclicn"
            decoy.write_text('#!/bin/sh\ntouch "$0.invoked"\n', encoding="utf8")
            decoy.chmod(0o700)
            env = dict(os.environ, PATH=str(base) + os.pathsep + os.environ["PATH"],
                       SUBCAST_TEST_AGENT_DIR=str(isolated), SIP_DATA_DIR=str(base / "sip"),
                       SUBCAST_DATA_DIR=str(base / "subcast"), SIP_USE_KEYCHAIN="false")
            result = subprocess.run(
                ["nsh", "test", str(entry)], cwd=ROOT, env=env, text=True,
                input='await app.waitFor("text:isolated")\n', stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            )
            self.assertEqual(result.returncode, 0, result.stdout[-1600:])
            self.assertFalse((base / "qoderclicn.invoked").exists())

    def test_quit_during_model_discovery(self):
        (ROOT / "target").mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT / "target") as tmp:
            base = Path(tmp)
            entry = base / "quit.tsx"
            marker = base / "stalled"
            wire = base / "wire.jsonl"
            entry.write_text(ENTRY, encoding="utf8")
            peer = base / "qoderclicn"
            shutil.copyfile(ROOT / "ext/subcast-core/tests/fixtures/agent.py", base / "agent.py")
            peer.write_text(PEER, encoding="utf8")
            peer.chmod(0o700)
            (base / "mode").write_text("stall-init", encoding="utf8")
            scratch = base / "tmp"
            scratch.mkdir()
            env = dict(
                os.environ,
                SUBCAST_TEST_AGENT_DIR=str(base),
                TMPDIR=str(scratch),
                SIP_DATA_DIR=str(base / "sip"),
                SUBCAST_DATA_DIR=str(base / "subcast"),
                SIP_USE_KEYCHAIN="false",
            )
            result = subprocess.run(
                ["nsh", "test", str(entry)],
                cwd=ROOT,
                env=env,
                text=True,
                input=WAIT_FOR_INITIALIZE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
            )
            trace = wire.read_text(encoding="utf8") if wire.is_file() else "(未生成)"
            diagnostic = f"ACP marker={marker.is_file()}\nACP trace:\n{trace[-2000:]}\nNSH:\n{result.stdout[-3000:]}"
            self.assertEqual(result.returncode, 0, diagnostic)
            self.assertTrue(marker.is_file(), diagnostic)
            milestones = ["sip-agent-initialize:observed", "sip-agent-quit:in-flight", "sip-agent-shutdown:true"]
            phases = ("sip-agent-initialize:", "sip-agent-quit:", "sip-agent-shutdown:")
            self.assertTrue(all(result.stdout.count(phase) == 1 for phase in phases), diagnostic)
            self.assertTrue(all(step in result.stdout for step in milestones), diagnostic)
            order = [result.stdout.index(step) for step in milestones]
            self.assertEqual(order, sorted(order), diagnostic)
            self.assertTrue(wire.is_file(), diagnostic)
            events = [json.loads(line) for line in trace.splitlines()]
            methods = [event.get("method") for event in events if "method" in event]
            self.assertEqual(methods.count("initialize"), 1, diagnostic)
            self.assertNotIn("session/new", methods, diagnostic)
            self.assertNotIn("model/list", methods, diagnostic)
            launch = events[0]
            workspace = Path(launch["cwd"])
            self.assertEqual(workspace.parent, scratch.resolve())
            self.assertFalse(workspace.exists())
            deadline = time.monotonic() + 4
            while time.monotonic() < deadline:
                try:
                    os.kill(launch["pid"], 0)
                except ProcessLookupError:
                    return
                time.sleep(0.05)
            self.fail(f"ACP process survived the host\n{diagnostic}")


if __name__ == "__main__":
    unittest.main()
