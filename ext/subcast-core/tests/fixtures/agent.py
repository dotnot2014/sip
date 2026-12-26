#!/usr/bin/env python3
"""
[INPUT]: 通过标准输入和启动参数接收合成请求。
[OUTPUT]: 在进程启动时读取合成提示词和权限。按模式声明图片能力，返回测试事件并在临时目录记录合成数据。
[POS]: 为 agent_transport.rs 模拟本机工具。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
import os
from pathlib import Path
import sys

base = Path(__file__).parent
args = sys.argv[1:]
mode = (base / "mode").read_text()
if args == ["acp", "--help"]:
    if mode == "old":
        print("Usage: agy")
        sys.exit()
    print("Agent Client Protocol --agent --disable-telemetry --include-default-customizations")
    sys.exit()
trace = (base / "wire.jsonl").open("a", encoding="utf8")

def log(value):
    print(json.dumps(value), file=trace, flush=True)

def send(*messages):
    print("\n".join(json.dumps(m) for m in messages), flush=True)

def update(session, text):
    return {"method": "session/update", "params": {"sessionId": session, "update": {
        "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}}}

config = Path(".agents/agents/subcast/agent.md")
prompt = Path(args[args.index("--system-prompt-file") + 1]) if "--system-prompt-file" in args else None
log({"argv": args, "cwd": str(Path.cwd()), "pid": os.getpid(),
     "cwdExists": Path.cwd().is_dir(),
     "instructions": prompt.read_text(encoding="utf8") if prompt else None,
     "sharedPermissions": prompt.stat().st_mode & 0o077 if prompt else None,
     "agent": config.read_text() if config.exists() else "",
     "noBrowser": os.getenv("NO_BROWSER"), "noUpdate": os.getenv("AGY_CLI_DISABLE_AUTO_UPDATE")})
if mode == "old" and args[0] in ("--acp", "--experimental-acp"):
    sys.exit(f"Unknown argument: {args[0]}")
if mode == "legacy" and args == ["--acp"]:
    sys.exit("Unknown argument: acp")

count = 0
pending = None
for line in sys.stdin:
    m = json.loads(line)
    log(m)
    method, params = m.get("method"), m.get("params", {})
    answer = {"id": m.get("id"), "result": {}}
    if method == "initialize":
        if mode == "vision":
            answer["result"] = {"agentCapabilities": {"promptCapabilities": {"image": True}}}
        if mode == "stall-init":
            (base / "stalled").touch()
        else:
            send(answer)
    elif method == "model/list":
        answer["result"] = {"data": [{"id": "sample", "supportedReasoningEfforts": ["low", "high"]}]}
        send(answer)
    elif method == "thread/start":
        count += 1
        answer["result"] = {"thread": {"id": f"t{count}"}}
        send(answer)
    elif method == "turn/start":
        thread = params["threadId"]
        answer["result"] = {"turn": {"id": "turn"}}
        if mode == "image":
            send(answer, {"method": "rawResponseItem/completed", "params": {
                    "threadId": thread, "turnId": "turn",
                    "item": {"type": "image_generation_call", "result": "b2Fy"}}},
                 {"method": "item/agentMessage/delta", "params": {"threadId": thread, "delta": "note"}},
                 {"method": "turn/completed", "params": {"threadId": thread, "turn": {"id": "turn", "status": "completed"}}})
            continue
        send(answer, {"method": "item/agentMessage/delta", "params": {"threadId": thread, "delta": thread}},
             {"method": "turn/completed", "params": {"threadId": thread, "turn": {"id": "turn", "status": "completed"}}})
    elif method == "session/new":
        count += 1
        answer["result"] = {"sessionId": f"s{count}", "models": {"availableModels": [{"modelId": "sample"}]}}
        send(answer)
    elif method == "session/set_config_option":
        if mode == "stall-config":
            (base / "stalled").touch()
            continue
        if mode == "reject-model" or (mode == "levels" and params["value"] == "family-high"):
            answer["result"] = {"configOptions": [{"id": "model", "currentValue": "other", "options": [{"value": "family"}]}]}
        send(answer)
    elif method == "session/set_model":
        send({"id": m["id"], "error": {"message": "legacy method unavailable"}})
    elif method == "session/prompt":
        session = params["sessionId"]
        if mode == "wait":
            send(update(session, "waiting"))
        elif mode == "exit":
            sys.exit("fixture disconnected")
        else:
            # The prompt cannot complete until the client has denied permission.
            pending = (session, answer)
            send({"id": 42, "method": "session/request_permission", "params": {"sessionId": session}})
    elif not method and m.get("id") == 42 and pending is not None:
        session, original = pending
        pending = None
        if m["result"]["outcome"]["outcome"] != "cancelled":
            sys.exit("unexpected permission grant")
        send(update("other", "wrong answer"), update(session, session), update(session, "好"),
             original, update(session, "too late"))
    elif m.get("type") == "user":
        if mode == "stall-prompt":
            (base / "stalled").touch()
            continue
        send({"type": "result", "result": "claude"})

# An uncooperative peer must not keep the host's quit listener waiting.
if mode == "stall-close":
    import time
    time.sleep(5)
