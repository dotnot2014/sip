#!/usr/bin/env python3
"""
[INPUT]: release.sh 的正式版文件、固定提交和两个已通过的候选任务。
[OUTPUT]: 云端复制两个镜像别名与六个桌面文件。本机优先上传镜像和大文件，核对草稿后上传签名清单。
[POS]: 本机独占正式发布。预传草稿只替换已记账的旧附件。云端只写入指定草稿，不收签名密钥。audit 只读。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from desktop_release import check_run, collect, git, linux_payload, receipt, verify_appimage_receipt
from release_api import DESKTOP_ARCHIVES, REPO, ROOT, appimage_names, github, read_github, require

RECORDS = ROOT / ".nsh/release-drafts"
WORKFLOW = "copy-release-assets.yml"
MAC = ("arm64", "x86_64")
MANIFESTS = {"latest.json", "latest.json.sig"}


def copies(version):
    return {f"Sip-{version}-{suffix}{ext}" for suffix in DESKTOP_ARCHIVES.values()
            for ext in ("", ".sha256")} | {f"Sip-macos-{a}.dmg" for a in MAC} | set(appimage_names(version))


def signature(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size, f"无效文件 {path}")
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return [path.stat().st_size, "sha256:" + h.hexdigest()]


def draft(plan, audit=False):
    row = github(f"releases/{int(plan['id'])}")
    require(row["id"] == plan["id"] and row["tag_name"] == "v" + plan["version"] and
            not row["prerelease"] and row["draft"] is (not audit), "版本、草稿编号或公开状态不符")
    if not audit:
        body = row["body"].replace("\r\n", "\n").strip()
        require(hashlib.sha256(body.encode()).hexdigest() == plan["notes_sha"], "草稿说明已改变")
        require(row["target_commitish"] == plan["commit"], "草稿目标提交已改变")
    return row


def compare(row, expected):
    actual = {a["name"]: [a["size"], a["digest"]] for a in row["assets"] if a["state"] == "uploaded"}
    require(len(actual) == len(row["assets"]) and actual == expected,
            "GitHub 草稿的文件、大小或 SHA-256 不符，已停止公开")


TRANSIENT_UPLOAD = ("EOF", "timeout", "timed out", "connection reset", "broken pipe",
                    "HTTP 500", "HTTP 502", "HTTP 503", "HTTP 504", "Bad Gateway",
                    "Service Unavailable", "Gateway Timeout")


def _is_transient_upload_error(exc):
    if isinstance(exc, subprocess.TimeoutExpired):
        return True
    if not isinstance(exc, subprocess.CalledProcessError):
        return False
    detail = f"{exc.stderr or ''}\n{exc.stdout or ''}".lower()
    return any(marker.lower() in detail for marker in TRANSIENT_UPLOAD)


def _upload_one(tag, path, repo=REPO, clobber=False):
    file_arg = str(path)
    for attempt in range(3):
        cmd = ["gh", "release", "upload", tag, file_arg, "--repo", repo]
        if clobber or attempt > 0:
            cmd.append("--clobber")
        try:
            subprocess.run(cmd, check=True, text=True, stdout=subprocess.PIPE,
                           stderr=subprocess.PIPE, timeout=600)
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
            if attempt >= 2 or not _is_transient_upload_error(exc):
                if isinstance(exc, subprocess.CalledProcessError) and exc.stderr:
                    print(exc.stderr, file=sys.stderr, end="")
                raise
            delay = 2 ** attempt
            print(f"上传 {Path(path).name} 遇到临时错误，{delay} 秒后使用 --clobber 重试...", flush=True)
            time.sleep(delay)


def upload(tag, files, repo=REPO, clobber=False):
    items = list(files)
    if not items:
        return
    if len(items) == 1:
        _upload_one(tag, items[0], repo=repo, clobber=clobber)
        return
    default_workers = "6" if os.environ.get("GITHUB_ACTIONS") else "4"
    workers = max(1, int(os.environ.get("SIP_UPLOAD_CONCURRENCY", default_workers)))
    with ThreadPoolExecutor(max_workers=min(len(items), workers)) as pool:
        futures = [pool.submit(_upload_one, tag, path, repo, clobber) for path in items]
        for future in futures:
            future.result()


def prepared_row(plan):
    require(plan.get("prepared") is True and plan["source"] == plan["commit"], "缺少预传标记")
    row = draft(plan)
    require(row["name"] == f"Sip · 细品 v{plan['version']} · CI 候选"
            and row["author"]["login"] == REPO.split("/")[0], "未知草稿来源")
    require(not MANIFESTS.intersection(a["name"] for a in row["assets"]), "预传时不应已有签名清单")
    return row


def put_prepared(plan, path):
    # 只按编号修改本机登记的未公开草稿。重试前重读附件，不按标签覆盖同名文件。
    require(path.name not in MANIFESTS and re.fullmatch(r"[A-Za-z0-9_.+-]+", path.name), "禁止预传此文件")
    expected = signature(path)
    endpoint = f"https://uploads.github.com/repos/{REPO}/releases/{plan['id']}/assets"
    for attempt in range(3):
        row = prepared_row(plan)
        require(row["upload_url"].split("{")[0] == endpoint, "草稿上传地址不符")
        matched = [a for a in row["assets"] if a["name"] == path.name]
        require(len(matched) <= 1, "草稿附件重名")
        if matched:
            old = matched[0]
            current = [old["size"], old["digest"]]
            require(old["state"] == "uploaded", "草稿已有同名未完成附件")
            if current == expected:
                return
            require(current == plan["previous"].get(path.name), "拒绝替换未知来源的附件")
            subprocess.run(["gh", "api", "-X", "DELETE", f"repos/{REPO}/releases/assets/{int(old['id'])}"],
                           check=True, timeout=45, stderr=subprocess.PIPE)
        try:
            response = subprocess.check_output(["gh", "api", "-X", "POST", endpoint + "?name=" + path.name,
                "-H", "Content-Type: application/octet-stream", "-H", f"Content-Length: {expected[0]}",
                "--input", str(path)], timeout=600, stderr=subprocess.PIPE)
            result = json.loads(response)
            require(result["name"] == path.name and result["state"] == "uploaded"
                    and [result["size"], result["digest"]] == expected, "预传文件与本机摘要不同")
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
            if attempt >= 2 or not _is_transient_upload_error(exc):
                if exc.stderr:
                    print(exc.stderr, file=sys.stderr)
                raise
            time.sleep(2 ** attempt)


def fill_prepared(plan, files):
    with ThreadPoolExecutor(max_workers=6 if os.getenv("GITHUB_ACTIONS") else 4) as pool:
        list(pool.map(lambda path: put_prepared(plan, path), files))


def verified_run(platform, source, run_id, attempt=None):
    row = check_run(platform, source, run_id)
    require(row["status"] == "completed" and row["conclusion"] == "success",
            "候选任务已重跑或未通过")
    if attempt is not None:
        require(row["run_attempt"] == attempt, "候选任务重跑次数不符")
    return row["run_attempt"]


def receive(plan, audit):
    version, source = plan["version"], plan["source"]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version) and
            re.fullmatch(r"[0-9a-f]{40}", source) and
            re.fullmatch(r"[1-9][0-9]*", str(plan["build"])), "候选版本或源码提交不符")
    expected = plan["files"]
    # 旧版计划没有 AppImage。只读复验仍按当时的六份摘要进行。
    legacy_audit = audit and set(expected) == copies(version) - set(appimage_names(version))
    require(legacy_audit or set(expected) == copies(version), "只允许复制两个镜像别名和六个桌面文件")
    if not audit:
        require(os.environ.get("GITHUB_REPOSITORY") == REPO and
                os.environ.get("GITHUB_REF") == "refs/heads/main" and
                os.environ.get("GITHUB_ACTOR") == REPO.split("/")[0] and
                os.environ.get("GITHUB_SHA") == plan["commit"] == git("rev-parse", "HEAD"),
                "仅允许仓库所有者从指定的 main 提交复制草稿文件")
        if source != plan["commit"]:
            require(git("rev-parse", "HEAD^") == source and
                    git("diff", "--name-only", source, "HEAD") == "nsh.json", "版本提交与原始提交不符")
        config = json.loads(git("show", "HEAD:nsh.json"))
        if plan.get("prepared") is True:
            from ci_dispatch import candidate as next_candidate
            require(source == plan["commit"] and next_candidate(config) == f"{version}+{plan['build']}",
                    "预传仅接受同一主干的下个候选版本")
        else:
            require((config["version"], config["build"]) == (version, plan["build"]), "版本配置不符")
    draft(plan, audit)

    def desktop(platform):
        run_id, attempt = plan["runs"][platform]
        candidate = f"{version}+{plan['build']}"
        if platform == "linux" and not legacy_audit:
            linux, image, _ = linux_payload(source, candidate, (run_id, attempt), folder, reuse_local=False)
            return (*linux, *image)
        verified_run(platform, source, run_id, attempt)
        return collect(platform, run_id, candidate, folder)

    def images():
        # 版本镜像由本机直接上传。只等待这两份文件，其他文件可同时传输。
        names = {f"Sip-{version}-macos-{a}.dmg": f"Sip-macos-{a}.dmg" for a in MAC}
        deadline = time.monotonic() + 900
        while True:
            items = {a["name"]: a for a in draft(plan, audit)["assets"] if a["state"] == "uploaded"}
            if names.keys() <= items.keys():
                if not plan.get("prepared") or all(
                        [items[name]["size"], items[name]["digest"]] == expected[alias]
                        for name, alias in names.items()):
                    break
            require(not audit and time.monotonic() < deadline, "等待双架构镜像超时")
            time.sleep(5)
        def download_alias(pair):
            name, alias = pair
            asset = items[name]
            require([asset["size"], asset["digest"]] == expected[alias], "版本镜像与别名不符")
            path = folder/alias
            def download():
                with path.open("wb") as out:
                    subprocess.run(["gh", "api", f"repos/{REPO}/releases/assets/{int(asset['id'])}",
                                    "-H", "Accept: application/octet-stream"], stdout=out,
                                   check=True, timeout=180, stderr=subprocess.PIPE)
            read_github(download)
            return path

        with ThreadPoolExecutor(max_workers=2) as alias_pool:
            return list(alias_pool.map(download_alias, names.items()))

    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(max_workers=3) as pool:
        folder = Path(tmp)
        tasks = [pool.submit(desktop, p) for p in DESKTOP_ARCHIVES] + [pool.submit(images)]
        files = [p for task in tasks for p in task.result()]
        require({p.name: signature(p) for p in files} == expected, "云端副本与本地验收文件不符")
        print(f"已核对 {len(files)} 个副本，共 {sum(p.stat().st_size for p in files):,} 字节", flush=True)
        if not audit:
            if plan.get("prepared") is True:
                fill_prepared(plan, files)
                return
            row = draft(plan)
            require(not ((MANIFESTS | set(expected)) & {a["name"] for a in row["assets"]}),
                    "草稿已有同名文件或签名清单，停止复制")
            upload(row["tag_name"], files)


def write_release(path, method, data):
    # 创建和公开各发送一次。网络中断时保留草稿，不自动重复写入。
    return json.loads(subprocess.check_output(["gh", "api", "-X", method,
                      f"repos/{REPO}/{path}", "--input", "-"], input=json.dumps(data).encode()))


def dispatch(plan):
    reply = subprocess.check_output(["gh", "workflow", "run", WORKFLOW, "--repo", REPO,
              "--ref", "main", "-f", "mode=copy", "-f", "plan=" + json.dumps(plan)], text=True)
    link = re.search(rf"https://github.com/{re.escape(REPO)}/actions/runs/(\d+)\b", reply)
    require(link, "没有返回草稿复制任务，停止公开")
    print("云端复制", link[0], flush=True)
    return link[1]


def wait_for_copy(plan, run_id):
    deadline = time.monotonic() + 1200
    while True:
        job = github(f"actions/runs/{run_id}")
        require(job["id"] == int(run_id) and job["head_sha"] == plan["commit"] and
                job["head_branch"] == "main" and job["event"] == "workflow_dispatch" and
                job["head_repository"]["full_name"] == REPO and
                job["path"] == ".github/workflows/" + WORKFLOW, "云端复制任务来源不符")
        if job["status"] == "completed":
            require(job["conclusion"] == "success", "云端复制失败，保留草稿")
            return
        require(time.monotonic() < deadline, "等待草稿复制超时")
        time.sleep(4)


def ensure_main(tag, commit):
    require(not os.environ.get("GITHUB_ACTIONS"), "仅允许从本机 release.sh 公开")
    require(re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag) and
            git("branch", "--show-current") == "main" and git("rev-parse", "HEAD") == commit and
            github("git/ref/heads/main")["object"]["sha"] == commit, "正式发布必须固定 main 提交")


def finish(plan, files, expected, resuming=False):
    tag = "v" + plan["version"]
    row = draft(plan)
    present = {a["name"] for a in row["assets"]}
    require(resuming or present.isdisjoint(MANIFESTS), "清单提前出现，拒绝公开")
    require(expected.keys() - MANIFESTS <= present <= expected.keys(), "安装包不全或出现计划外文件")
    compare(row, {k: expected[k] for k in present})
    upload(tag, [files[name] for name in sorted(MANIFESTS - present)])
    compare(draft(plan), expected)
    ensure_main(tag, plan["commit"])
    result = write_release(f"releases/{plan['id']}", "PATCH", dict(draft=False, make_latest="true"))
    require(result["id"] == plan["id"] and not result["draft"] and result["tag_name"] == tag,
            "未确认成功公开，先核查 GitHub 状态")
    print(result["html_url"])


def resume(number, tag, build, out):
    require(re.fullmatch(r"[1-9][0-9]*", number), "草稿编号无效")
    record = json.loads((RECORDS/(number + ".json")).read_text(encoding="utf-8"))
    plan, expected = record["plan"], record["expected"]
    require(not plan.get("prepared"), "预传草稿不能直接续传为正式版")
    require((str(plan["id"]), "v" + plan["version"], str(plan["build"])) == (number, tag, build),
            "本机草稿编号或版本不符")
    ensure_main(tag, plan["commit"])
    if record.get("job"):
        job = github("actions/runs/" + record["job"])
        require(job["status"] == "completed", "复制任务尚未结束，请勿重复上传")
    row = draft(plan)
    require(all(name == Path(name).name and not name.startswith(".") for name in expected), "文件名无效")
    files = {name: Path(out)/name for name in expected}
    require({k: signature(v) for k, v in files.items()} == expected, "本机候选文件已改变")
    present = {a["name"] for a in row["assets"]}
    require(present <= files.keys() and (not present & MANIFESTS or files.keys() - MANIFESTS <= present),
            "草稿内容或清单上传顺序不符")
    compare(row, {k: expected[k] for k in present})
    missing = sorted(files.keys() - MANIFESTS - present)
    if missing:
        print("只补传", ", ".join(missing))
        upload(tag, [files[k] for k in missing])
    finish(plan, files, expected, resuming=True)


def publish(tag, build, source, commit, body, *paths):
    ensure_main(tag, commit)
    version = tag[1:]
    files = {Path(p).name: Path(p) for p in paths}
    required = copies(version) | MANIFESTS
    require(len(files) == len(paths) and required <= files.keys(), "正式文件不全")
    expected = {name: signature(p) for name, p in files.items()}
    first = [f"Sip-{version}-macos-{a}.dmg" for a in MAC]
    for arch, name in zip(MAC, first):
        require(expected[name] == expected[f"Sip-macos-{arch}.dmg"], "镜像别名与版本文件不同")
    candidate = f"{version}+{build}"
    linux_run = verify_appimage_receipt(source, candidate, files[appimage_names(version)[0]].parent)
    win_run = receipt(source, candidate, "win").read_text().strip()
    runs = dict(win=[win_run, verified_run("win", source, win_run)], linux=list(linux_run))
    notes = Path(body).read_text(encoding="utf-8")
    require("<!-- sip:desktop-bundled -->" in notes, "缺少桌面端标记")
    require(not any(r["tag_name"] == tag for r in github("releases?per_page=100")),
            "已有相同版本或草稿，请先核对，不覆盖")
    created = write_release("releases", "POST", dict(tag_name=tag, name="Sip · 细品 " + tag,
                            target_commitish=commit, draft=True, body=notes))
    plan = dict(id=created["id"], version=version, build=int(build), source=source, commit=commit,
                notes_sha=hashlib.sha256(notes.strip().encode()).hexdigest(),
                runs=runs, files={name: expected[name] for name in copies(version)})
    print(f"草稿 {created['id']}，本机上传 {sum(size for name, (size, _) in expected.items() if name not in plan['files']):,} 字节", flush=True)
    compare(draft(plan), {})
    RECORDS.mkdir(parents=True, exist_ok=True)
    saved = RECORDS / f"{plan['id']}.json"
    proof = dict(plan=plan, expected=expected)
    with saved.open("x", encoding="utf-8") as f:
        json.dump(proof, f)
    job = dispatch(plan)
    tmp = saved.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(proof, job=job)), encoding="utf-8")
    tmp.replace(saved)
    # 镜像先行以便云端生成别名。其余大文件先传，避免最后只剩一个归档占用上行。
    others = sorted(files.keys() - copies(version) - MANIFESTS - set(first),
                    key=lambda name: (-expected[name][0], name))
    upload(tag, [files[name] for name in first + others])
    wait_for_copy(plan, job)
    finish(plan, files, expected)


if __name__ == "__main__":
    if sys.argv[1] == "promote":
        from ci_draft import promote
        promote(*sys.argv[2:])
    elif sys.argv[1] == "publish":
        publish(*sys.argv[2:])
    elif sys.argv[1] == "resume":
        resume(*sys.argv[2:])
    elif sys.argv[1] == "upload-files":
        tag, repo = sys.argv[2], sys.argv[3]
        rest = sys.argv[4:]
        clobber = False
        if rest and rest[0] == "--clobber":
            clobber = True
            rest = rest[1:]
        upload(tag, [Path(p) for p in rest], repo=repo, clobber=clobber)
    else:
        require(sys.argv[1] in ("audit", "copy"), "未知复制模式")
        receive(json.loads(os.environ["SIP_TRANSFER_PLAN"]), sys.argv[1] == "audit")
