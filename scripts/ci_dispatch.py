#!/usr/bin/env python3
"""
[INPUT]: 所有者推送前后的 Git 提交、nsh.json 和仅能操作 Actions 的 GITHUB_TOKEN。
[OUTPUT]: 按固定版本派发 Windows 与 Linux 候选任务，写入包含准确任务编号的 receipt.json。
[POS]: 只在主干候选工作流调用写接口。按 Git 树决定备包。核验时只重读同一编号，不操作 Release。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re
import subprocess
import sys
import time

from release_api import REPO, ROOT, read_github, require

WORKFLOWS = {"win": "build-windows.yml", "linux": "build-linux.yml"}
ACTORS = {"github-actions[bot]", "github-actions"}
ACTIVE_STATUSES = ("queued", "in_progress", "requested", "waiting", "pending")
SHA = re.compile(r"[0-9a-f]{40}")
STABLE = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)")
RUN_TITLE = "Sip main candidate "


def release_fields(config: dict):
    version = config.get("version")
    build = config.get("build")
    match = STABLE.fullmatch(version) if isinstance(version, str) else None
    if match is None or type(build) is not int or build < 0:
        raise ValueError("nsh.json 须包含稳定版本和非负整数构建号")
    return tuple(map(int, match.groups())), build


def candidate(config: dict) -> str:
    (major, minor, patch), build = release_fields(config)
    return f"{major}.{minor}.{patch + 1}+{build + 1}"


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], cwd=ROOT)


def commit_exists(sha: str) -> bool:
    return subprocess.run(
        ["git", "cat-file", "-e", sha + "^{commit}"], cwd=ROOT,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    ).returncode == 0


def eligible(before: str, after: str) -> bool:
    require(SHA.fullmatch(before) and SHA.fullmatch(after), "推送提交编号无效")
    require(commit_exists(after), "找不到推送后的提交")
    if not commit_exists(before):
        # 新分支或推送前提交不可读时，没有足够证据跳过打包。
        return True
    changes = set(git(
        "diff", "--name-only", "-z", "--no-renames", "--ignore-submodules=none",
        before, after, "--",
    ).split(b"\0")) - {b""}
    if not changes <= {b"README.md", b"nsh.json"}:
        return True
    if b"nsh.json" not in changes:
        return False
    try:
        configs = []
        for sha in (before, after):
            if not git("ls-tree", sha, "--", "nsh.json").startswith(b"100644 blob "):
                return True
            config = json.loads(git("show", sha + ":nsh.json"))
            if not isinstance(config, dict):
                return True
            release_fields(config)
            configs.append(json.dumps(
                {name: value for name, value in config.items() if name not in {"version", "build"}},
                sort_keys=True,
            ))
        return configs[0] != configs[1]
    except ValueError:
        return True


def api(path: str, *, method: str = "GET", body: dict | None = None, paginate: bool = False):
    command = [
        "gh", "api", "--method", method, "-H", "X-GitHub-Api-Version: 2026-03-10",
        f"repos/{REPO}/{path}",
    ]
    if paginate:
        command += ["--paginate", "--slurp"]
    payload = json.dumps(body).encode() if body is not None else None
    if payload is not None:
        command += ["--input", "-"]

    def invoke():
        return subprocess.check_output(command, cwd=ROOT, input=payload, stderr=subprocess.PIPE, timeout=30)

    # 派发不会重试。响应丢失时，服务器可能已经创建任务。
    response = read_github(invoke) if method == "GET" else invoke()
    return json.loads(response) if response else None


def ensure_current(source: str):
    require(api("git/ref/heads/main")["object"]["sha"] == source, "main 已前进，候选派发已过时")


def positive_id(value: object) -> bool:
    return type(value) is int and value > 0


def dispatch(workflow: str, source: str, version: str) -> int:
    response = api(f"actions/workflows/{workflow}/dispatches", method="POST", body={
        "ref": "main",
        "inputs": {"candidate": version, "release_tag": "", "source": source},
    })
    run_id = response.get("workflow_run_id") if isinstance(response, dict) else None
    require(positive_id(run_id), f"{workflow} 未返回本次派发的任务编号")
    return run_id


def mismatches(row: dict, workflow: str, source: str) -> list[str]:
    checks = {
        "head_sha": row.get("head_sha") == source,
        "head_branch": row.get("head_branch") == "main",
        "event": row.get("event") == "workflow_dispatch",
        "head_repository": (row.get("head_repository") or {}).get("full_name") == REPO,
        "path": (row.get("path") or "").split("@", 1)[0] == ".github/workflows/" + workflow,
        "display_title": row.get("display_title") == RUN_TITLE + source,
        "actor": (row.get("actor") or {}).get("login") in ACTORS,
    }
    return [name for name, valid in checks.items() if not valid]


def automatic_run(row: dict, workflow: str, source: str) -> bool:
    return not mismatches(row, workflow, source)


def check_run(workflow: str, source: str, run_id: int):
    # 任务刚创建时，按编号已能读到记录，动态标题等字段仍未就绪。只重读同一编号。
    delays = (0, 1, 2, 4, 8, 12)
    for delay in delays:
        if delay:
            time.sleep(delay)
        try:
            row = api(f"actions/runs/{run_id}")
        except subprocess.CalledProcessError as error:
            if delay == delays[-1] or b"HTTP 404" not in (error.stderr or b""):
                raise
            continue
        require(row.get("id") == run_id, "派发与查询的编号不同")
        require(row.get("status") != "completed" or row.get("conclusion") == "success",
                f"{workflow} 已结束，任务 {run_id} 未通过")
        missing = mismatches(row, workflow, source)
        if not missing:
            print(f"{workflow} 主干任务 {run_id} 已核验")
            return
        detail = f"{workflow} 任务 {run_id} 不匹配字段 {', '.join(missing)}"
        require(delay != delays[-1] and row.get("status") != "completed", detail)
        print(detail + "，等待同一编号的完整记录", flush=True)


def cancel_run(run_id: int):
    try:
        api(f"actions/runs/{run_id}/cancel", method="POST")
    except (subprocess.SubprocessError, ValueError):
        # 任务已退出或取消端点故障时，新提交仍有独立队列。
        print(f"未能取消候选任务 {run_id}", file=sys.stderr)


def obsolete(source: str, workflow: str):
    seen = set()
    for status in ACTIVE_STATUSES:
        try:
            pages = api(
                f"actions/workflows/{workflow}/runs?branch=main&event=workflow_dispatch&status={status}&per_page=100",
                paginate=True,
            )
            rows = [row for page in pages for row in page["workflow_runs"]]
        except (subprocess.SubprocessError, ValueError, KeyError, TypeError):
            print(f"未能读取 {workflow} 的 {status} 任务", file=sys.stderr)
            continue
        for row in rows:
            run_id = row.get("id")
            old = row.get("head_sha", "")
            if (not positive_id(run_id) or run_id in seen or old == source or not SHA.fullmatch(old)
                    or not automatic_run(row, workflow, old)):
                continue
            seen.add(run_id)
            # 仅取消当前提交的祖先。并发或强制推送时，不能误取消新任务。
            earlier = subprocess.run(
                ["git", "merge-base", "--is-ancestor", old, source], cwd=ROOT,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            ).returncode == 0
            if earlier:
                cancel_run(run_id)


def prepare(before: str, source: str) -> dict:
    require(SHA.fullmatch(source) and git("rev-parse", "HEAD").decode().strip() == source,
            "签收的源提交与检出不符")
    ensure_current(source)
    with ThreadPoolExecutor(max_workers=len(WORKFLOWS)) as pool:
        for _ in pool.map(lambda workflow: obsolete(source, workflow), WORKFLOWS.values()):
            pass
        ensure_current(source)
        if not eligible(before, source):
            return {"source": source, "skip": True}
        version = candidate(json.loads(git("show", source + ":nsh.json")))
        tasks = {platform: pool.submit(dispatch, workflow, source, version)
                 for platform, workflow in WORKFLOWS.items()}
        run_ids, errors = {}, []
        for platform, task in tasks.items():
            try:
                run_ids[platform] = task.result()
            except Exception as error:
                errors.append(error)
        try:
            if errors:
                raise errors[0]
            require(len(set(run_ids.values())) == len(WORKFLOWS), "两个工作流返回同一任务编号")
            checks = [pool.submit(check_run, WORKFLOWS[platform], source, run_id)
                      for platform, run_id in run_ids.items()]
            for check in checks:
                check.result()
            ensure_current(source)
        except Exception:
            for run_id in set(run_ids.values()):
                cancel_run(run_id)
            raise
    return {"source": source, "candidate": version,
            **{platform: str(run_id) for platform, run_id in run_ids.items()}}


def main():
    parser = argparse.ArgumentParser(description="派发主干的两项桌面候选构建并生成回执")
    parser.add_argument("before")
    parser.add_argument("source")
    parser.add_argument("receipt", type=Path)
    args = parser.parse_args()
    record = prepare(args.before, args.source)
    args.receipt.parent.mkdir(parents=True, exist_ok=True)
    with args.receipt.open("x", encoding="utf-8") as handle:
        json.dump(record, handle, separators=(",", ":"))
        handle.write("\n")


if __name__ == "__main__":
    main()
