#!/usr/bin/env python3
"""
[INPUT]: check-build-cache.py 统一 NSH 和图标依赖。ci_runner.py 核验的主干回执、四语词典、两份相同提交的干净副本。
[OUTPUT]: 并行进行三端备包与本机回归。限制 NSH 并发。测试仅发现隔离目录的工具。只在全部通过后记录可复验的清单。
[POS]: 预备和发布均调用 release.sh。verify 只读复核，不能自行写入版本或公开。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor

import ci_dispatch
import ci_draft
from ci_runner import update, write
import desktop_release as desktop
from release_api import ROOT, REPO, github, require, verify_live
from ci_verify import inspect_files, verify_inputs, verify_deltas

BASE = ROOT.parent
TEST = BASE / "test"
OUT = ROOT / ".nsh/release-out"
LANGUAGES = {"zh-CN": "CHANGES.md", "en": "CHANGES.en.md",
             "zh-TW": "CHANGES.zh-TW.md", "ja": "CHANGES.ja.md"}


def log(*data):
    print(time.strftime("%F %T"), *data, flush=True)


def release_notes(folder, version):
    # 读取客户端第一条离线说明的键顺序。只取字面量，不执行 TS 或提交消息。
    changelog = (folder / "src/utils/whatsNew.ts").read_text(encoding="utf-8")
    entry = re.search(r'\bver:\s*"v([^"]+)"(.*?)(?=\bver:\s*"v|\Z)', changelog, re.S)
    if not entry or entry[1] != version:
        return {}
    group = "release" + version.replace(".", "")
    keys = re.findall(r'\bt\("' + group + r'\.([a-zA-Z0-9_]+)"\)', entry[2])
    require(3 <= len(keys) <= 5 and len(set(keys)) == len(keys), "候选说明需要 3 到 5 个不同的翻译键")
    result = {}
    for lang, filename in LANGUAGES.items():
        lines = json.loads((folder / "locales" / (lang + ".json")).read_bytes())[group]
        require(set(lines) == set(keys), f"{lang} 的说明与离线卡片不一致")
        for value in lines.values():
            require(isinstance(value, str) and value.strip() == value and value
                    and len(value.splitlines()) == 1 and "<!--" not in value, f"{lang} 说明无效")
        result[filename] = "".join("- " + lines[key] + "\n" for key in keys)
    return result


def environment():
    # 终端和登录服务共用工具链。排除用户当前会话的演练、数据目录和其他仓库设置。
    allowed = ("HOME", "USER", "LOGNAME", "TMPDIR", "PATH", "SSH_AUTH_SOCK", "LANG", "LC_ALL")
    env = {k: os.environ[k] for k in allowed if k in os.environ}
    env.update(RUSTUP_TOOLCHAIN="1.99.1", SIP_USE_KEYCHAIN="false", SIP_WAIT_FOR_DESKTOP="1",
               SIP_PARALLEL_DESKTOP="1", SIP_GITHUB_COPIES="1", SIP_SKIP_NOTARIZE="0", NOTARY_PROFILE="notary",
               GIT_TERMINAL_PROMPT="0", GH_PROMPT_DISABLED="1", PYTHONDONTWRITEBYTECODE="1")
    cargo = subprocess.check_output(["rustup", "which", "cargo"], env=env, text=True).strip()
    env["PATH"] = str(Path(cargo).parent) + ":" + env["PATH"]
    env["DYLD_FALLBACK_LIBRARY_PATH"] = str(Path(cargo).parents[1] / "lib") + ":/usr/local/lib:/usr/lib"
    return env


def clean(folder, sha):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=folder, text=True).strip()
    require(git("rev-parse", "HEAD") == sha and git("branch", "--show-current") == "main"
            and not git("status", "--porcelain", "-uall"), f"{folder.name} 提交或工作区变化")


def validate_dispatch(data, sha):
    require(data["source"] == sha and data["candidate"] == ci_dispatch.candidate(
            json.loads((ROOT / "nsh.json").read_bytes())), "云端候选与源码不一致")
    for key, workflow in desktop.WORKFLOWS.items():
        run = desktop.check_run(key, sha, data[key])
        require(ci_dispatch.automatic_run(run, workflow, sha)
                and run["conclusion"] in (None, "success"), f"{key} 非本次主干自动任务或未通过")


def test_summary(output):
    matches = re.findall(r"(\d+) tests: (\d+) passed, (\d+) failed, (\d+) skipped", output)
    require(len(matches) == 1, "未取得完整 NSH 测试汇总")
    total, passed, failed, skipped = map(int, matches[0])
    require(passed > 0 and failed == 0 and total == passed + skipped, "NSH 测试结果异常")
    return {"passed": passed, "skipped": skipped, "failed": failed}


def check(sha, env):
    start = time.monotonic()
    target = BASE / "logs" / f"{sha}-test.log"
    log("开始本机测试", target)
    with tempfile.TemporaryDirectory(prefix="sip-ci-test-") as tmp, target.open("wb") as output:
        # 仅测试进程限制本机助手发现。打包和签名保留正常环境。
        agents = Path(tmp) / "agents"
        agents.mkdir()
        current = dict(env, SIP_DATA_DIR=tmp + "/sip", SUBCAST_DATA_DIR=tmp + "/subcast",
                       SUBCAST_TEST_AGENT_DIR=str(agents), CARGO_BUILD_JOBS="4", RUST_TEST_THREADS="1")
        def run(*args):
            print("+", *args, file=sys.stdout, flush=True)
            subprocess.run(args, cwd=TEST, stdout=output, stderr=subprocess.STDOUT, env=current, check=True)
        run(sys.executable, "-B", "scripts/assets-manifest.py", "--verify")
        run("node", "scripts/check-sip-guards.mjs")
        run("node", "--test", "tests/VideoStage.test.mjs")
        # 文件名有连字符，unittest discover 不会收集，必须逐个执行。
        for name in ("appimage-release", "desktop-release", "release-transfer", "sync-release",
                     "video-pair", "ci-dispatch", "ci-runner", "ci-candidate", "ci-draft"):
            run(sys.executable, "-B", f"scripts/test-{name}.py")
        run(sys.executable, "-B", "scripts/check-build-cache.py", "seed")
        run("nsh", "check")
        run(sys.executable, "-B", "scripts/test-agent-shutdown.py")
        offset = output.tell()
        # 限制并行引擎数，给后台逐帧滚动和同时进行的打包留出资源。
        run("nsh", "test", "--jobs", "4")
    clean(TEST, sha)
    result = test_summary(target.read_bytes()[offset:].decode(errors="replace"))
    log("测试完成", result, "用时", round(time.monotonic() - start), "秒")
    return result


def package(data, notes, env):
    sha, candidate = data["source"], data["candidate"]
    version = candidate.split("+")[0]
    for key in desktop.WORKFLOWS:
        file = desktop.receipt(sha, candidate, key)
        file.parent.mkdir(parents=True, exist_ok=True)
        write(file, (data[key] + "\n").encode())
    with tempfile.TemporaryDirectory(prefix="sip-ci-package-") as tmp:
        # 未定稿时仍预热两端、原生应用、公证和编译缓存。临时说明不得用于发布。
        current = dict(env, SIP_CI_SOURCE=sha, SIP_DATA_DIR=tmp + "/sip", SUBCAST_DATA_DIR=tmp + "/subcast",
                       CARGO_BUILD_JOBS="6")
        args = ["./scripts/release.sh", "app", version]
        if notes:
            for lang, flag in zip(LANGUAGES, ("", "--notes-en", "--notes-zh-tw", "--notes-ja")):
                file = Path(tmp) / LANGUAGES[lang]
                file.write_text(notes[file.name], encoding="utf-8")
                if flag:
                    args.append(flag)
                args.append(str(file))
        else:
            args.append("候选备包，等待四语更新说明。禁止公开。")
        log("开始备包", candidate, "主干", sha)
        subprocess.run([*args, "--prepare"], env=current, cwd=ROOT, check=True)
    clean(ROOT, sha)
    result = inspect_files(data, notes)
    verify_deltas(version)
    return result


def prepare(data, env):
    sha = data["source"]
    clean(TEST, sha)
    validate_dispatch(data, sha)
    subprocess.run([sys.executable, "-B", "scripts/assets-manifest.py", "--verify"], cwd=ROOT, check=True)
    notes = release_notes(ROOT, data["candidate"].split("+")[0])
    with ThreadPoolExecutor(max_workers=2) as pool:
        tests = pool.submit(check, sha, env)
        packages = pool.submit(package, data, notes, env)
        result = tests.result()
        proof = packages.result()
    desktop.preflight(sha, data["candidate"], preparing=True)
    clean(TEST, sha)
    summary = dict(dispatch=data, notes_ready=bool(notes), tests=result, proof=proof)
    write(BASE / "candidate.json", json.dumps(summary, indent=2).encode())
    log("验收通过" if notes else "已备包，缺少离线说明，禁止发布", sha)
    subprocess.run(["./scripts/release.sh", "app", data["candidate"].split("+")[0],
                    "--stage-ci", sha], cwd=ROOT, env=env, check=True)


def verify(data, stage=False):
    record = json.loads((BASE / "candidate.json").read_bytes())
    version = data["candidate"].split("+")[0]
    notes = release_notes(ROOT, version)
    require(record["dispatch"] == data and record["notes_ready"] == bool(notes) and (stage or notes)
            and record["tests"]["passed"] > 0 and record["tests"]["failed"] == 0, "没有可发布的验收记录")
    desktop.preflight(data["source"], data["candidate"], preparing=True)
    verify_inputs(data, record["proof"], notes)
    if stage:
        draft_id = ci_draft.stage(data, record["proof"])
        write(BASE / "candidate.json", json.dumps(dict(record, draft_id=draft_id), indent=2).encode())
        log("未公开草稿预传完成", draft_id)
    else:
        ci_draft.check(data, record["proof"], record["draft_id"])
        log("候选与草稿复验通过。未改动版本、标签和公开状态", data["source"])


def recover(sha, env):
    state = json.loads((BASE / "state.json").read_bytes())
    record = json.loads((BASE / "candidate.json").read_bytes())
    version = record["dispatch"]["candidate"].split("+")[0]
    tag = "v" + version
    row = github("releases/latest")
    require(state["source"] == record["dispatch"]["source"] == sha
            and row["id"] == record["draft_id"] == state["draft_id"] and row["tag_name"] == tag
            and not row["draft"] and not row["prerelease"], "尚未确认同一份草稿已正式公开")
    files = record["proof"]["files"]
    ci_draft.transfer.compare(row, {**ci_draft.upload_set(files),
                                    **{n: files[n] for n in ci_draft.transfer.MANIFESTS}})
    verify_live("app", "0", REPO, sha, require_appimage=True)
    subprocess.run([sys.executable, "-B", "scripts/sync-release.py", tag, "--check", "--with-cask"],
                   env=env, cwd=ROOT, check=True)


def main(action, sha, target=None):
    require(ROOT.name == "package" and BASE == Path.home() / ".local/share/sip-ci"
            and "GITHUB_ACTIONS" not in os.environ, "仅支持本机独立 CI 目录")
    if action == "recover":
        return recover(sha, environment())
    clean(ROOT, sha)
    data = json.loads((BASE / "dispatch.json").read_bytes())
    require(data["source"] == sha and ci_dispatch.candidate(json.loads((ROOT/"nsh.json").read_bytes()))
            == data["candidate"], "提交或版本与派发记录不符")
    env = environment()
    if action == "prepare":
        prepare(data, env)
    elif action == "verify":
        verify(data)
    elif action == "stage":
        state = json.loads((BASE / "state.json").read_bytes())
        require(state["phase"] == "testing_and_packaging" and state["source"] == sha
                and target == data["candidate"], "仅允许预传当前验收过的主干")
        update(state, "uploading")
        verify(data, stage=True)
    elif action in ("authorize", "publish"):
        job = json.loads((BASE / "state.json").read_bytes())
        require(job["phase"] == "publishing" and job["source"] == sha, "需要在 sip-ci 中显式发布")
        if action == "authorize":
            require(target == data["candidate"], "不能在取用候选时修改版本")
            verify(data)
            return
        subprocess.run(["./scripts/release.sh", "app", data["candidate"].split("+")[0],
                        "--from-ci", sha], cwd=ROOT, env=env, check=True)
    else:
        raise ValueError("未知候选操作")


if __name__ == "__main__":
    main(*sys.argv[1:])
