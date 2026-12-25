#!/usr/bin/env python3
"""
[INPUT]: GitHub 主干推送工作流的回执、仓库所有者身份、登录用户的独立编译目录。
[OUTPUT]: 安装、停用和查询本机 CI。更新时等待旧服务退出并复查新服务。仅显式 publish 命令可以进入正式发布流程。
[POS]: 安装时复制到源码目录外。短暂网络故障只重试读取。核实主干推送与产物后才允许检出主干。没有入站端口。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import argparse
import contextlib
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import zipfile

REPO = "joeseesun/sip"
REPO_ID = 1492415851
OWNER_ID = 3236682
FLOW = "prepare-main.yml"
BASE = Path.home() / ".local/share/sip-ci"
LABEL = "ai.qiaomu.sip.ci"
PLIST = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
DOMAIN = f"gui/{os.getuid()}"
CATALOG = Path("ext/sip-native/assets/hackerbooks.bin")
INTERVAL = 45
SERVICE_DELAYS = (0.25, 0.5, 1, 2, 4, None)
RUNS = f"actions/workflows/{FLOW}/runs?branch=main&event=push&per_page=5"
FINAL = {"ready", "notes_required", "skipped", "failed", "published", "blocked"}
PUBLISH_LOCK = {"publishing", "publish_interrupted"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def command(*args, cwd=None, timeout=90):
    return subprocess.check_output(args, cwd=cwd, timeout=timeout, text=True).strip()


def git(folder, *args):
    return command("git", "-c", "core.hooksPath=/dev/null", *args, cwd=folder)


def api(path, binary=False):
    # 安装后的独立客户端不加载工作区模块。此入口只能读取，不能重试派发或写请求。
    args = ["gh", "api", f"repos/{REPO}/{path}"]
    for delay in (1, 2, 4, None):
        try:
            data = subprocess.check_output(args, timeout=45, stderr=subprocess.PIPE)
            return data if binary else json.loads(data)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
            message = (exc.stderr or b"").decode(errors="replace").strip()
            transient = isinstance(exc, subprocess.TimeoutExpired) or re.search(
                r"HTTP (?:408|429|50[0234])\b|timeout|timed out|reset by peer|temporary failure|EOF", message, re.I)
            if delay is None or not transient:
                raise RuntimeError(f"读取 {path} 失败 {message or str(exc)}") from exc
            time.sleep(delay)


def main_sha():
    sha = api("git/ref/heads/main")["object"]["sha"]
    require(re.fullmatch("[a-f0-9]{40}", sha), "远端主干编号格式错误")
    return sha


def pushes(etag=None):
    # 运行机只向 GitHub 读取任务。无变更时使用 304，避免重复消耗 API 配额。
    args = ["gh", "api", "--include", f"repos/{REPO}/{RUNS}"]
    if etag:
        args.extend(["-H", "If-None-Match: " + etag])
    response = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=45)
    headers, _, body = response.stdout.replace(b"\r\n", b"\n").partition(b"\n\n")
    if re.match(rb"HTTP/[\d.]+ 304\b", headers) and etag:
        return etag, None
    require(response.returncode == 0 and body, "无法读取主干派发任务，请检查 gh 账号和工作流")
    marker = re.search(rb"(?im)^etag:\s*(.+)$", headers)
    return (marker[1].decode() if marker else None), json.loads(body)["workflow_runs"]


def authority(row, sha):
    # 仓库名、不可变编号和重跑人同时匹配。PR、分支任务、外仓同名工作流均不接收。
    require(row["head_sha"] == sha and row["head_branch"] == "main" and row["event"] == "push"
            and row["path"] == ".github/workflows/" + FLOW and row["status"] == "completed"
            and row["conclusion"] == "success" and row["actor"]["id"] == OWNER_ID
            and row["triggering_actor"]["id"] == OWNER_ID
            and all(row[key]["id"] == REPO_ID and row[key]["full_name"] == REPO
                    for key in ("repository", "head_repository")), "只接收仓库所有者在 main 的成功推送任务")


def receipt(row, sha):
    authority(row, sha)
    job = row["id"]
    name = f"sip-main-{sha}-{row['run_attempt']}"
    artifacts = api(f"actions/runs/{job}/artifacts?name={name}")["artifacts"]
    matches = [a for a in artifacts if a["name"] == name and not a["expired"]]
    require(len(matches) == 1, "主干回执缺失或已过期，请重跑本次主干派发")
    item = matches[0]
    ref = item["workflow_run"]
    require(ref["id"] == job and ref["head_sha"] == sha and ref["head_branch"] == "main"
            and ref["repository_id"] == ref["head_repository_id"] == REPO_ID
            and 0 < item["size_in_bytes"] <= 16384, "主干回执来源或大小不符")
    blob = api(f"actions/artifacts/{item['id']}/zip", binary=True)
    require(len(blob) == item["size_in_bytes"] and "sha256:" + hashlib.sha256(blob).hexdigest()
            == item["digest"], "主干回执摘要不符")
    with zipfile.ZipFile(io.BytesIO(blob)) as archive:
        require(archive.namelist() == ["receipt.json"]
                and archive.getinfo("receipt.json").file_size <= 4096, "主干回执结构不符")
        data = json.loads(archive.read("receipt.json"))
    require(data["source"] == sha, "主干回执指向另一提交")
    if set(data) == {"source", "skip"} and data["skip"] is True:
        return data
    require(set(data) == {"source", "candidate", "win", "linux"}
            and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+\+[1-9][0-9]*", data["candidate"])
            and all(re.fullmatch("[1-9][0-9]*", data[k]) for k in ("win", "linux"))
            and data["win"] != data["linux"], "平台任务或候选版本格式错误")
    return data


def safe_dir(folder):
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(not folder.is_symlink() and folder.stat().st_uid == os.getuid()
            and not folder.stat().st_mode & 0o022, f"目录归属或权限异常 {folder}")


def write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
    os.replace(f.name, path)


def state():
    path = BASE / "state.json"
    return json.loads(path.read_bytes()) if path.is_file() else {"phase": "new"}


def update(job, phase, **values):
    changed = dict(job, phase=phase, updated=int(time.time()), **values)
    write(BASE / "state.json", json.dumps(changed, ensure_ascii=False, indent=2).encode())
    print(time.strftime("%F %T"), phase, changed.get("source", "")[:10], values.get("error", ""), flush=True)
    return changed


@contextlib.contextmanager
def lock():
    with (BASE / "worker.lock").open("a") as file:
        try:
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as e:
            raise RuntimeError("本机正在备包或发布。使用 status 核对当前任务") from e
        yield


def checkout(name, sha=None):
    folder = BASE / name
    repo = "joeseesun/sip-website" if name == "sip-website" else REPO
    url = "https://github.com/" + repo + ".git"
    if not folder.exists():
        command("git", "clone", "--single-branch", "--branch", "main", url, folder, timeout=300)
    safe_dir(folder)
    require(git(folder, "rev-parse", "--show-toplevel") == str(folder.resolve())
            and git(folder, "branch", "--show-current") == "main"
            and git(folder, "remote", "get-url", "origin") == url
            and git(folder, "remote", "get-url", "--push", "origin") == url, f"{name} 仓库身份或分支有变化")
    require(not git(folder, "status", "--porcelain", "-uall"), f"{name} 非干净目录，保留现场")
    git(folder, "fetch", "-q", "origin", "main")
    remote = git(folder, "rev-parse", "origin/main")
    require(not sha or remote == sha, "主干已前移，等待新回执")
    git(folder, "merge", "-q", "--ff-only", remote)
    require(git(folder, "rev-parse", "HEAD") == remote, f"{name} 存在未推送提交，保留现场")
    return folder


def sync_sources(sha):
    for name in ("package", "test"):
        folder = checkout(name, sha)
        source = BASE / CATALOG.name
        expected = json.loads((folder / CATALOG.parent / "assets-manifest.json").read_bytes())["assets"]
        catalog = next(asset for asset in expected if asset["path"] == CATALOG.name)
        raw = source.read_bytes()
        require(hashlib.sha256(raw).hexdigest() == catalog["sha256"], "正式书目已变化，请重新导入核验过的完整书目")
        path = folder / CATALOG
        require(path.resolve().is_relative_to(folder.resolve()) and not path.is_symlink(), "书目路径越界")
        if not path.exists() or path.read_bytes() != raw:
            write(path, raw)


def pipeline(action, job):
    # 只传递已验证的结构化参数。签名凭证由 release.sh 从本机查找。
    folder = BASE / "package"
    if action == "recover":
        require(git(folder, "merge-base", job["source"], "HEAD") == job["source"]
                and not git(folder, "status", "--porcelain", "-uall"), "恢复目录的提交或文件已变动")
    else:
        require(git(folder, "rev-parse", "HEAD") == job["source"], "待运行提交已变化")
    args = [sys.executable, "-B", "scripts/ci_candidate.py", action, job["source"]]
    with open(job["log"], "ab", buffering=0) as log:
        child = subprocess.Popen(args, cwd=folder, stdin=subprocess.DEVNULL, stdout=log,
                                 stderr=subprocess.STDOUT, start_new_session=True)
        try:
            while True:
                try:
                    rc = child.wait(timeout=INTERVAL)
                    require(rc == 0, f"{action} 未通过，请查看 {job['log']}")
                    return
                except subprocess.TimeoutExpired:
                    if action == "prepare" and state()["phase"] != "uploading":
                        try:
                            current = main_sha()
                        except (subprocess.SubprocessError, OSError, RuntimeError):
                            continue
                        require(current == job["source"], "主干已更新，停止旧候选")
        finally:
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=12)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()


def run_job(row, sha, retry=False):
    with lock():
        old = state()
        require(old["phase"] not in PUBLISH_LOCK, "上次公开尚未收尾，已保留输出目录与草稿记录")
        key = f"{row['id']}-{row['run_attempt']}"
        if not retry and old.get("key") == key and old["phase"] in FINAL:
            return
        job = dict(source=sha, key=key, workflow=row["html_url"], started=int(time.time()),
                   log=str(BASE / "logs" / f"{sha}-{key}.log"))
        try:
            data = receipt(row, sha)
            if data.get("skip"):
                update(job, "skipped")
                return
            job = update(dict(job, **data), "syncing")
            sync_sources(sha)
            require(main_sha() == sha, "同步期间主干已更新")
            write(BASE / "dispatch.json", json.dumps(data).encode())
            update(job, "testing_and_packaging")
            pipeline("prepare", job)
            result = json.loads((BASE / "candidate.json").read_bytes())
            require(result["dispatch"] == data and main_sha() == sha, "结束验收时主干或派发回执已变化")
            draft_id = result.get("draft_id")
            require(type(draft_id) is int and draft_id > 0, "缺少已上传并验收的草稿")
            update(job, "ready" if result["notes_ready"] else "notes_required",
                   seconds=int(time.time()) - job["started"], tests=result["tests"], draft_id=draft_id)
        except Exception as exc:
            update(job, "failed", error=str(exc))
            raise


def process(rows, retry=False):
    sha = main_sha()
    row = next((item for item in rows if item["head_sha"] == sha), None)
    if not row or row["status"] != "completed":
        if retry:
            raise RuntimeError("当前主干没有完成派发")
        return False
    if row["conclusion"] != "success":
        with lock():
            require(state()["phase"] not in PUBLISH_LOCK, "仍有未完成的正式发布")
            update({"source": sha, "workflow": row["html_url"]}, "blocked", error="主干派发未成功")
        return True
    run_job(row, sha, retry)
    return True


def watch():
    # 新任务以工作流回执为准。断网和睡眠恢复后重新读取，不接受远程命令。
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    etag = None
    while True:
        try:
            marker, rows = pushes(etag)
            if rows is not None:
                etag = marker if process(rows) else None
        except Exception as exc:
            etag = None
            print(time.strftime("%F %T"), str(exc), flush=True)
        time.sleep(INTERVAL)


def inspected_job(expected):
    job = state()
    require(job["phase"] == "ready" and job["source"] == expected == main_sha(),
            "仅能使用当前主干已通过验收且四语说明齐备的候选")
    row = api("actions/runs/" + job["key"].split("-")[0])
    require(job["key"] == f"{row['id']}-{row['run_attempt']}", "主干任务已重跑")
    data = receipt(row, expected)
    record = json.loads((BASE / "candidate.json").read_bytes())
    require(not data.get("skip") and data == record["dispatch"]
            and all(job.get(k) == v for k, v in data.items())
            and job["tests"] == record["tests"] and job["draft_id"] == record["draft_id"],
            "主干回执、验收记录或草稿编号不一致")
    return job


def verify(expected):
    with lock():
        started = time.monotonic()
        job = inspected_job(expected)
        pipeline("verify", job)
        require(main_sha() == expected, "复核期间主干已前移")
        print(f"已复验草稿 {job['draft_id']}，用时 {time.monotonic() - started:.1f} 秒，未公开")


def publish(expected):
    with lock():
        job = inspected_job(expected)
        checkout("sip-website")
        require(main_sha() == expected, "主干已改变，停止发布")
        update(job, "publishing")
        try:
            pipeline("publish", job)
        except BaseException as exc:
            folder = BASE / "package"
            unchanged = (git(folder, "rev-parse", "HEAD") == expected
                         and not git(folder, "status", "--porcelain", "-uall"))
            update(job, "ready" if unchanged else "publish_interrupted", error=str(exc))
            raise
        update(job, "published")


def recover(expected):
    # 只能在已经公开且全部渠道复验通过后，释放上次操作的保护锁。
    with lock():
        job = state()
        require(job["phase"] in PUBLISH_LOCK and job["source"] == expected, "没有该提交的中断发布")
        pipeline("recover", job)
        update(job, "published", error="")


def loaded():
    return subprocess.run(["launchctl", "print", f"{DOMAIN}/{LABEL}"], stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL).returncode == 0


def installed():
    return BASE / "bin" / "sip-ci"


def remove_service():
    if PLIST.exists():
        config = plistlib.loads(PLIST.read_bytes())
        require(config["Label"] == LABEL and config["ProgramArguments"][-2:] == [str(installed()), "watch"],
                "已有同名的其他服务，拒绝替换")
        if loaded():
            command("launchctl", "bootout", f"{DOMAIN}/{LABEL}")
            # bootout 返回后，旧服务有时仍在退出。保留原配置直到系统释放服务名。
            for delay in SERVICE_DELAYS:
                if not loaded():
                    break
                require(delay is not None, "旧服务仍在退出，已保留启动配置")
                time.sleep(delay)
        PLIST.unlink()
    else:
        require(not loaded(), "同名服务的配置不在本目录")


def start_service():
    # 实测同名服务更新后首次 bootstrap 返回 5。只对未注册的同一份配置短暂重试。
    for delay in SERVICE_DELAYS:
        result = subprocess.run(["launchctl", "bootstrap", DOMAIN, PLIST], timeout=30,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if result.returncode == 0:
            require(loaded(), "启动后未找到本机 CI 服务")
            return
        if result.returncode != 5 or delay is None or loaded():
            raise RuntimeError(f"本机 CI 启动失败 ({result.returncode}) {result.stdout.strip()}")
        time.sleep(delay)


def install():
    source = Path(__file__).resolve()
    project = source.parents[1]
    require(sys.platform == "darwin" and sys.version_info >= (3, 9), "需要 macOS 与 Python 3.9+")
    require(command("gh", "api", "user", "--jq", ".id") == str(OWNER_ID), "请先登录发布账号")
    trusted = git(project, "rev-parse", "origin/main")
    require(main_sha() == trusted and git(project, "rev-parse", "origin/main:scripts/ci_runner.py")
            == git(project, "hash-object", source), "请只安装已合入并同步到远端 main 的版本")
    wanted = json.loads(git(project, "show", "origin/main:ext/sip-native/assets/assets-manifest.json"))
    catalog = (project / CATALOG).read_bytes()
    require(any(a["path"] == CATALOG.name and a["sha256"] == hashlib.sha256(catalog).hexdigest()
                for a in wanted["assets"]), "本机缺少完整书目或摘要不符")
    binaries = [shutil.which(key) for key in ("nsh", "gh", "node", "npm", "rustup", "ffmpeg", "ffprobe")]
    require(all(binaries), "请检查 NSH、gh、Node、npm、rustup、FFmpeg 和 ffprobe")
    paths = [str(Path(b).parent) for b in binaries] + [
        "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    env = {"PATH": ":".join(dict.fromkeys(paths)), "RUSTUP_TOOLCHAIN": "1.99.1", "LANG": "en_US.UTF-8",
           "PYTHONUNBUFFERED": "1", "GIT_TERMINAL_PROMPT": "0", "GH_PROMPT_DISABLED": "1"}
    require(command("rustup", "which", "cargo"), "没有可用的 Cargo")
    for child in ("bin", "logs"):
        safe_dir(BASE / child)
    config = {
        "Label": LABEL, "RunAtLoad": True, "KeepAlive": {"SuccessfulExit": False}, "ThrottleInterval": 30,
        "WorkingDirectory": str(BASE), "EnvironmentVariables": env,
        "ProgramArguments": [sys.executable, "-I", "-B", str(installed()), "watch"],
        "StandardOutPath": str(BASE / "logs/service.log"), "StandardErrorPath": str(BASE / "logs/service.log"),
        "LimitLoadToSessionType": "Aqua", "Umask": 0o077, "Nice": 5,
    }
    link = Path.home() / ".local/bin/sip-ci"
    require(not os.path.lexists(link) or (link.is_symlink() and link.resolve() == installed()),
            f"已有其他命令 {link}")
    with lock():
        remove_service()
        write(BASE / CATALOG.name, catalog)
        write(installed(), source.read_bytes())
        installed().chmod(0o700)
        link.parent.mkdir(exist_ok=True, parents=True)
        if not link.is_symlink():
            link.symlink_to(installed())
        PLIST.parent.mkdir(exist_ok=True, parents=True)
        write(PLIST, plistlib.dumps(config))
        start_service()
    print("已接入主干 CI。使用 sip-ci status 查看进度")


def status():
    current = state()
    print(f"本机 CI {'在线' if loaded() else '未加载'} · {BASE}")
    print(json.dumps(current, ensure_ascii=False, indent=2))
    head = main_sha()
    if current.get("source") != head:
        print("远端 main 已前移，当前记录不能发布", head)
    elif current["phase"] == "ready":
        print(f"仅收到发布指令后运行 sip-ci publish {head}")


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description="Sip 主干 CI，候选准备与公开发布分离")
    parser.add_argument("action", choices=("install", "uninstall", "watch", "status", "retry", "verify", "publish", "recover"))
    parser.add_argument("source", nargs="?")
    args = parser.parse_args()
    require((args.action in ("verify", "publish", "recover")) == bool(args.source),
            "仅 verify、publish 和 recover 需要完整主干提交")
    safe_dir(BASE)
    if args.action == "install":
        install()
    elif args.action == "uninstall":
        with lock():
            remove_service()
            print("本机 CI 已停用。保留签名包、编译缓存、日志和手动命令")
    elif args.action == "watch":
        watch()
    elif args.action == "status":
        status()
    elif args.action == "retry":
        process(pushes()[1], retry=True)
    elif args.action == "recover":
        recover(args.source)
    elif args.action == "verify":
        verify(args.source)
    elif args.action == "publish":
        publish(args.source)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, KeyError, zipfile.BadZipFile) as err:
        sys.exit(str(err))
