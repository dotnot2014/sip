#!/usr/bin/env python3
"""
[INPUT]: main 上的已验证提交、候选版本与构建号、两条只读 CI 构建任务。
[OUTPUT]: 本机和云端共用同次 Linux 压缩包与 AppImage 的核验流程。本机按产物编号缓存 AppImage 原始 ZIP。每次复核 GitHub 摘要并重新解包。
[POS]: 自动主干只接收回执内的任务。Windows 打包后先临时下载。检查通过且来源复核一致后才接收文件。此模块不发布 Release。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime
from typing import NamedTuple
from pathlib import Path

from release_api import DESKTOP_ARCHIVES, REPO, ROOT, appimage_names, github, read_github, require

WORKFLOWS = {"win": "build-windows.yml", "linux": "build-linux.yml"}


def git(*args):
    return subprocess.check_output(("git", *args), cwd=ROOT, text=True).strip()


def versioned(config, version, build):
    data = dict(config, version=version, build=int(build))
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


def target(candidate):
    match = re.fullmatch(r"(\d+\.\d+\.\d+)\+([1-9]\d*)", candidate)
    require(match, "候选版本格式应为 0.4.3+23")
    version, build = match.groups()
    base = json.loads(git("show", "HEAD:nsh.json"))
    require(int(build) == base["build"] + (version != base["version"]), "候选构建号与源码不符")
    return versioned(base, version, build)


def stage(candidate):
    require(not os.environ.get("RELEASE_TAG"), "候选构建不能上传到已有版本")
    (ROOT / "nsh.json").write_text(target(candidate), encoding="utf-8")


def preflight(source, candidate, preparing=False):
    require(git("rev-parse", "HEAD") == source, "打包期间切换了提交")
    expected = target(candidate)
    clean = preparing and not git("status", "--porcelain", "--", "nsh.json")
    require(clean or (ROOT / "nsh.json").read_text(encoding="utf-8") == expected,
            "候选版本与本地 nsh.json 不一致")
    require(not git("status", "--porcelain", "--", ".", ":(exclude)nsh.json"),
            "源码有未提交改动，请从干净提交构建")
    require(github("git/ref/heads/main")["object"]["sha"] == source, "远端 main 已变化，请先核对源码")


def check_run(platform, source, run_id):
    require(run_id.isdecimal(), "构建编号无效")
    row = github(f"actions/runs/{run_id}")
    require(row["id"] == int(run_id) and row["head_sha"] == source and
            row["head_branch"] == "main" and row["event"] == "workflow_dispatch" and
            row["head_repository"]["full_name"] == REPO and
            row["path"] == ".github/workflows/" + WORKFLOWS[platform],
            f"{platform} 构建任务与目标提交或工作流不符")
    return row


def receipt(source, candidate, platform):
    return ROOT / ".nsh/desktop-runs" / source / candidate / platform


def start(platform, source, candidate):
    record = receipt(source, candidate, platform)
    if record.is_file():
        run_id = record.read_text().strip()
        row = check_run(platform, source, run_id)
        reusable = row["conclusion"] is None
        if row["conclusion"] == "success":
            artifacts = github(f"actions/runs/{run_id}/artifacts")["artifacts"]
            expected = {f"Sip-{platform}-{candidate}"}
            if platform == "linux":
                expected.add(f"Sip-appimage-{candidate}")
            reusable = expected <= {a["name"] for a in artifacts if not a["expired"]}
        if reusable:
            print(f"复用 {platform} 构建 {row['html_url']}", flush=True)
            return
    require(not os.getenv("SIP_CI_SOURCE"), "自动任务过期或未通过。请重跑本次主干派发，禁止静默替换构建编号")
    record.parent.mkdir(parents=True, exist_ok=True)
    # 派发只执行一次。禁止用「最近一条任务」猜测构建来源。
    response = subprocess.check_output(
        ["gh", "workflow", "run", WORKFLOWS[platform], "--repo", REPO, "--ref", "main",
         "-f", "release_tag=", "-f", "candidate=" + candidate], cwd=ROOT, text=True)
    found = re.search(rf"https://github.com/{re.escape(REPO)}/actions/runs/(\d+)\b", response)
    require(found, "gh 未返回本次任务地址。请核对 Actions，不要重复派发。")
    record.write_text(found[1] + "\n")
    print(f"{platform} 开始构建 {found[0]}", flush=True)


def verify(folder, platform, version):
    name = f"Sip-{version}-{DESKTOP_ARCHIVES[platform]}"
    file, checksum = folder / name, folder / (name + ".sha256")
    require(set(folder.iterdir()) == {file, checksum} and
            all(p.is_file() and not p.is_symlink() for p in (file, checksum)), "候选包文件不符")
    digest = hashlib.sha256(file.read_bytes()).hexdigest()
    require(checksum.read_text().split() == [digest, name], f"{name} 校验失败")
    if platform == "win":
        with zipfile.ZipFile(file) as archive:
            require(archive.testzip() is None, "Windows ZIP 损坏")
            require(archive.getinfo("Sip/Sip.exe").file_size > 0, "Windows 程序为空")
            meta = json.loads(archive.read("Sip/nsh/app.json"))
    else:
        with tarfile.open(file, "r:gz") as archive:
            binary = archive.getmember("Sip/Sip")
            require(binary.isfile() and binary.mode & 0o111, "Linux 程序不可执行")
            meta = json.load(archive.extractfile("Sip/nsh/app.json"))
    require(meta["version"] == version and meta["id"] == "ai.qiaomu.sip", "安装包版本或应用标识不符")
    return file, checksum


class StagedDownload(NamedTuple):
    run_id: str
    asset_id: int
    download: Future


def windows_artifact(source, candidate, run_id):
    rows = github(f"actions/runs/{run_id}/artifacts")["artifacts"]
    matches = [a for a in rows if a["name"] == f"Sip-win-{candidate}" and not a["expired"]]
    if not matches:
        return None
    require(len(matches) == 1, "Windows 候选包出现重名")
    task = matches[0]["workflow_run"]
    require(task["id"] == int(run_id) and task["head_sha"] == source and task["head_branch"] == "main",
            "Windows 候选包来源不符")
    return matches[0]["id"]


def wait_for_builds(source, candidate, prefetch):
    pending = {p: receipt(source, candidate, p).read_text().strip() for p in WORKFLOWS}
    deadline = time.monotonic() + 75 * 60
    next_probe = 0
    while pending:
        early = None
        for platform, run_id in list(pending.items()):
            row = check_run(platform, source, run_id)
            if row["status"] == "completed":
                require(row["conclusion"] == "success", f"桌面构建失败 {row['html_url']}")
                yield platform, (pending.pop(platform), int(row["run_attempt"]))
            elif platform == "win" and row["status"] == "in_progress" and row["run_attempt"] == 1:
                early = run_id
        # Windows 打包和检查分开执行。重跑任务的文件名不变，因此只提前取第一次。
        if early and time.monotonic() >= next_probe:
            next_probe = time.monotonic() + 25
            try:
                asset = windows_artifact(source, candidate, early)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                asset = None
            if asset:
                prefetch(early, asset)
                next_probe = deadline
        if pending:
            require(time.monotonic() < deadline, f"等待构建超时 {pending}")
            time.sleep(8)


def collect(platform, run_id, candidate, dest):
    name = f"Sip-{platform}-{candidate}"

    def download():
        # 每次下载使用空目录，不会把上次中断的文件当成完整构建。
        folder = Path(tempfile.mkdtemp(prefix=platform, dir=dest))
        subprocess.run(["gh", "run", "download", run_id, "--repo", REPO, "--name", name,
                        "--dir", folder], cwd=ROOT, stderr=subprocess.PIPE, check=True, timeout=360)
        return folder

    paths = verify(read_github(download), platform, candidate.split("+")[0])
    print(f"{platform} 文件校验通过，构建编号 {run_id}", flush=True)
    return paths


def checked_candidate(platform, source, candidate, task, dest, staged=None):
    run_id, attempt = task
    # GitHub 的重新运行沿用任务编号。重新运行后必须下载新产物。
    folder = receipt(source, candidate, platform).parent
    cache = folder / f"{platform}-{run_id}-{attempt}"
    fingerprint = cache.with_suffix(".sha256")
    version = candidate.split("+")[0]
    if cache.is_dir() and not cache.is_symlink() and fingerprint.is_file() and not fingerprint.is_symlink():
        try:
            paths = verify(cache, platform, version)
            require(paths[1].read_text().split()[0] == fingerprint.read_text(), "下载记录不符")
            print(f"复验通过，复用 {platform} 任务 {run_id} 第 {attempt} 次的安装包", flush=True)
            return paths
        except (OSError, ValueError, KeyError, zipfile.BadZipFile, tarfile.TarError):
            print(f"{platform} 本地文件失效，从本次任务重新下载", flush=True)
    paths = None
    if staged and platform == "win" and (run_id, attempt) == (staged.run_id, 1):
        try:
            downloaded = staged.download.result()
            require(windows_artifact(source, candidate, run_id) == staged.asset_id, "Windows 临时包已被替换")
            paths = downloaded
            print("Windows 工作流通过，已复核并接收临时包", flush=True)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            print("临时下载未完成，改从成功任务下载", flush=True)
    if paths is None:
        paths = collect(platform, run_id, candidate, dest)
    # 整组替换，防止残留文件使后续重试一直重新下载。记录最后写入。
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as working:
        staged = Path(working)/"new"
        staged.mkdir()
        for file in paths:
            shutil.copy2(file, staged/file.name)
        proof = Path(working)/"checksum"
        proof.write_text(paths[1].read_text().split()[0])
        if cache.exists() or cache.is_symlink():
            cache.rename(Path(working)/"rejected")
        staged.rename(cache)
        proof.replace(fingerprint)
    return paths


def file_digest(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_appimage(folder, version):
    name, checksum = appimage_names(version)
    image, sha = folder / name, folder / checksum
    require(all(path.is_file() and not path.is_symlink() for path in (image, sha)),
            f"缺少 AppImage 候选及校验文件：{name}")
    with image.open("rb") as stream:
        header = stream.read(20)
    require(header[:7] == b"\x7fELF\x02\x01\x01" and header[8:11] == b"AI\x02" and
            header[18:20] == b"\x3e\x00", "候选文件不是 Linux x86-64 Type 2 AppImage")
    require(sha.stat().st_size <= 256 and sha.read_text().split() == [file_digest(image), name],
            f"{name} 校验失败")
    return image, sha


def successful_linux_run(source, task):
    run_id, attempt = task
    row = check_run("linux", source, run_id)
    require(row["status"] == "completed" and row["conclusion"] == "success" and
            row["run_attempt"] == attempt, "Linux 候选任务未通过或已重新运行")


def linux_artifacts(source, candidate, task):
    run_id, attempt = task
    jobs = github(f"actions/runs/{run_id}/attempts/{attempt}/jobs")["jobs"]
    builds = [job for job in jobs if job["name"] == "build"]
    require(len(builds) == 1, "本次 Linux 运行缺少唯一构建作业")
    job = builds[0]
    checks = {"Launch packaged app and verify Clipper", "Verify AppImage without FUSE"}
    require(job["run_id"] == int(run_id) and job["head_sha"] == source and
            job["status"] == "completed" and job["conclusion"] == "success" and
            checks <= {step["name"] for step in job["steps"] if step["conclusion"] == "success"},
            "本次 Linux 作业未通过压缩包和 AppImage 启动验收")

    def timestamp(value):
        return datetime.fromisoformat(value.replace("Z", "+00:00"))

    names = (f"Sip-linux-{candidate}", f"Sip-appimage-{candidate}")
    rows = github(f"actions/runs/{run_id}/artifacts")["artifacts"]
    artifacts = []
    for name in names:
        matches = [row for row in rows if row["name"] == name and not row["expired"]]
        require(len(matches) == 1, f"缺少唯一的 Linux 候选产物：{name}")
        artifact = matches[0]
        run = artifact["workflow_run"]
        require(run["id"] == int(run_id) and run["head_sha"] == source and run["head_branch"] == "main" and
                timestamp(job["started_at"]) <= timestamp(artifact["created_at"]) <= timestamp(job["completed_at"]),
                f"Linux 候选产物来源或运行次数不符：{name}")
        artifacts.append(artifact)
    return tuple(artifacts)


def download_appimage(artifact, version, dest, *, cache=None):
    artifact_id = int(artifact["id"])
    expected = artifact.get("digest") or ""
    require(bool(re.fullmatch(r"sha256:[0-9a-f]{64}", expected)), "AppImage 候选缺少 GitHub 摘要")
    folder = Path(tempfile.mkdtemp(prefix="appimage-", dir=dest))
    package = folder / "artifact.zip"

    def download():
        with package.open("wb") as out:
            subprocess.run(["gh", "api", f"repos/{REPO}/actions/artifacts/{artifact_id}/zip"],
                           cwd=ROOT, stdout=out, stderr=subprocess.PIPE, check=True, timeout=360)

    def matches():
        return package.stat().st_size == artifact["size_in_bytes"] and "sha256:" + file_digest(package) == expected

    # 只复用传输字节。每次都在空目录中校验、解压，并重新检查可执行文件。
    hit = False
    if cache and not cache.is_symlink() and cache.is_file():
        try:
            if cache.stat().st_size == artifact["size_in_bytes"]:
                shutil.copyfile(cache, package)
                hit = matches()
        except OSError:
            pass
    if hit:
        print(f"复验通过，复用 AppImage 产物 {artifact_id} 原始 ZIP", flush=True)
    else:
        read_github(download)
        require(matches(), "AppImage 候选 ZIP 与 GitHub 摘要不符")
    with zipfile.ZipFile(package) as archive:
        names = appimage_names(version)
        members = archive.infolist()
        require(len(members) == len(names) and {item.filename for item in members} == set(names) and
                all(not item.is_dir() and not stat.S_ISLNK(item.external_attr >> 16) for item in members),
                "AppImage 候选文件不符")
        for name in names:
            with archive.open(name) as src, (folder / name).open("xb") as dst:
                shutil.copyfileobj(src, dst)
    paths = verify_appimage(folder, version)
    paths[0].chmod(0o755)
    if cache and not hit:
        cache.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=cache.parent) as tmp:
            prepared = Path(tmp) / "verified.zip"
            shutil.copyfile(package, prepared)
            prepared.replace(cache)
    return paths


def appimage_receipt(source, candidate):
    return receipt(source, candidate, "linux").with_name("linux-appimage.json")


def artifact_identity(artifacts):
    return [[artifact["id"], artifact["digest"]] for artifact in artifacts]


def linux_payload(source, candidate, task, dest, *, reuse_local):
    successful_linux_run(source, task)
    artifacts = linux_artifacts(source, candidate, task)
    if reuse_local:
        linux = checked_candidate("linux", source, candidate, task, dest)
    else:
        linux = collect("linux", task[0], candidate, dest)
    cache = None
    if reuse_local:
        cache = appimage_receipt(source, candidate).with_name(f"appimage-{int(artifacts[1]['id'])}.zip")
    image = download_appimage(artifacts[1], candidate.split("+")[0], dest, cache=cache)
    successful_linux_run(source, task)
    require(linux_artifacts(source, candidate, task) == artifacts, "下载期间 Linux 候选产物已改变")

    return linux, image, artifacts


def checked_linux_candidate(source, candidate, task, dest):
    linux, image, artifacts = linux_payload(source, candidate, task, dest, reuse_local=True)
    record = appimage_receipt(source, candidate)
    evidence = dict(run=task[0], attempt=task[1], artifacts=artifact_identity(artifacts),
                    tar_sha=linux[1].read_text().split()[0], appimage_sha=image[1].read_text().split()[0])
    with tempfile.TemporaryDirectory(dir=record.parent) as tmp:
        prepared = Path(tmp) / record.name
        prepared.write_text(json.dumps(evidence), encoding="utf-8")
        prepared.replace(record)
    print(f"Linux AppImage 校验通过，构建编号 {task[0]}", flush=True)
    return (*linux, *image)


def verify_appimage_receipt(source, candidate, folder):
    record = appimage_receipt(source, candidate)
    require(record.is_file() and not record.is_symlink(), "缺少已验收 AppImage 的候选记录")
    evidence = json.loads(record.read_text(encoding="utf-8"))
    version = candidate.split("+")[0]
    _, checksum = verify_appimage(folder, version)
    archive = folder / f"Sip-{version}-{DESKTOP_ARCHIVES['linux']}"
    tar_checksum = archive.with_suffix(archive.suffix + ".sha256")
    require(all(path.is_file() and not path.is_symlink() for path in (archive, tar_checksum)) and
            tar_checksum.stat().st_size <= 256 and
            tar_checksum.read_text().split() == [evidence["tar_sha"], archive.name] and
            file_digest(archive) == evidence["tar_sha"] and
            checksum.read_text().split()[0] == evidence["appimage_sha"], "本机 Linux 候选与验收记录不符")
    run_id = receipt(source, candidate, "linux").read_text().strip()
    require(run_id == evidence["run"], "Linux 候选的任务编号已改变")
    task = (run_id, evidence["attempt"])
    successful_linux_run(source, task)
    require(artifact_identity(linux_artifacts(source, candidate, task)) == evidence["artifacts"],
            "已验收的 Linux 候选产物已改变")
    return task


def run(mode, source, candidate, option=None):
    require(option in (None, "--prepare"), "未知构建选项")
    preparing = option == "--prepare"
    if mode == "prepare":
        preflight(source, candidate, preparing=True)
        return
    preflight(source, candidate, preparing=preparing)
    if mode == "confirm":
        verify_appimage_receipt(source, candidate, ROOT / ".nsh/release-out")
        return
    if mode == "start":
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda key: start(key, source, candidate), WORKFLOWS))
        return
    require(mode == "collect", "未知操作")
    out = ROOT / ".nsh/release-out"
    with tempfile.TemporaryDirectory(dir=ROOT / ".nsh") as tmp:
        with ThreadPoolExecutor(max_workers=2) as pool:
            staged = None

            def prefetch(run_id, asset):
                nonlocal staged
                print(f"Windows 安装包 {asset} 已生成，检查期间仅下载到临时目录", flush=True)
                staged = StagedDownload(run_id, asset, pool.submit(collect, "win", run_id, candidate, Path(tmp)))

            # 先完成的平台立即下载。只在两个任务都通过后，才将文件交给发布目录。
            jobs = [
                pool.submit(checked_linux_candidate, source, candidate, task, Path(tmp)) if key == "linux"
                else pool.submit(checked_candidate, key, source, candidate, task, Path(tmp), staged)
                for key, task in wait_for_builds(source, candidate, prefetch)
            ]
            pairs = [job.result() for job in jobs]
        preflight(source, candidate, preparing=preparing)
        # 两端均通过后才把安装包放进上传目录。
        out.mkdir(exist_ok=True)
        for pair in pairs:
            for file in pair:
                shutil.copy2(file, out / file.name)


if __name__ == "__main__":
    if sys.argv[1] == "stage":
        stage(os.environ["SIP_CANDIDATE"])
    elif sys.argv[1] == "stamp":
        version, build, path = sys.argv[2:]
        config = json.loads((ROOT / "nsh.json").read_text(encoding="utf-8"))
        Path(path).write_text(versioned(config, version, build), encoding="utf-8")
    else:
        run(*sys.argv[1:])
