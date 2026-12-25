#!/usr/bin/env python3
"""
[INPUT]: 本轮的 Sip.app、macos_sign.py 签名与权限校验、同架构已公证的归档和镜像。
[OUTPUT]: 只在完整签名摘要、包内容和公证票据一致时恢复两份产物。
[POS]: release.sh 的本地公证缓存。每个架构只保留一组。此模块不提交公证或发布。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from macos_sign import verify_app
from release_api import ROOT, require

CACHE = ROOT / ".nsh" / "notarized"


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def run(*args):
    return subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT).stdout


def identity(app):
    # 时间戳签名每次变化。完整的 CodeDirectory 摘要绑定代码、资源和 Info.plist。
    verify_app(app)
    info = run("codesign", "-d", "--verbose=4", app)
    require("Identifier=ai.qiaomu.sip" in info.splitlines(), "应用标识不符")
    match = re.findall(r"^CandidateCDHashFull sha256=([0-9a-f]{64})$", info, re.M)
    require(len(match) == 1, "需要单架构的完整 SHA-256 签名摘要")
    return match[0]


def verify_notarized(app, dmg, expected, tmp):
    require(identity(app) == expected, "归档和本轮签名程序不同")
    run("xcrun", "stapler", "validate", app)
    run("spctl", "-a", "-t", "exec", "-vv", app)
    run("codesign", "--verify", "--strict", dmg)
    run("xcrun", "stapler", "validate", dmg)
    run("spctl", "-a", "-t", "open", "--context", "context:primary-signature", "-v", dmg)
    mount = tmp / "image"
    mount.mkdir()
    run("hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, dmg)
    try:
        require(identity(mount / "Sip.app") == expected, "镜像中的应用与本轮签名程序不同")
    finally:
        run("hdiutil", "detach", mount)


def save(folder, app, archive, dmg):
    # 只由已完成四项系统验真的分支调用。最后写凭据，避免中断后混用新旧文件。
    folder.mkdir(parents=True, exist_ok=True)
    receipt = {"app": identity(app), "archive": digest(archive), "image": digest(dmg)}
    with tempfile.TemporaryDirectory(dir=folder) as work:
        tmp = Path(work)
        for src, name in ((archive, "Sip.tar.gz"), (dmg, "Sip.dmg")):
            shutil.copyfile(src, tmp/name)
            os.replace(tmp/name, folder/name)
        (tmp/"receipt.json").write_text(json.dumps(receipt), encoding="utf-8")
        os.replace(tmp/"receipt.json", folder/"receipt.json")


def restore(folder, app, archive, dmg):
    receipt = folder / "receipt.json"
    if not receipt.is_file():
        return False
    saved = json.loads(receipt.read_text(encoding="utf-8"))
    expected = identity(app)
    if saved["app"] != expected:
        return False
    # 验证私有副本，避免第二次演练替换检查中的文件。
    with tempfile.TemporaryDirectory(dir=app.parent) as work:
        tmp = Path(work)
        for key, name in (("archive", "Sip.tar.gz"), ("image", "Sip.dmg")):
            shutil.copyfile(folder/name, tmp/name)
            require(digest(tmp/name) == saved[key], f"{name} 缓存校验失败")
        # 归档由本地 tar 生成。只提取应用，保留执行权限和已装订的票据。
        run("tar", "-xzf", tmp/"Sip.tar.gz", "-C", tmp, "Sip.app")
        verify_notarized(tmp/"Sip.app", tmp/"Sip.dmg", expected, tmp)
        os.replace(tmp/"Sip.tar.gz", archive)
        os.replace(tmp/"Sip.dmg", dmg)
        app.rename(tmp/"fresh.app")
        try:
            (tmp/"Sip.app").rename(app)
        except OSError:
            (tmp/"fresh.app").rename(app)
            raise
    return True


def main(action, arch, *paths):
    require(arch in ("arm64", "x86_64"), "未知架构")
    require(action in ("save", "restore"), "未知操作")
    args = (CACHE / arch, *map(Path, paths))
    try:
        if action == "save":
            save(*args)
        elif not restore(*args):
            return 3
    except (OSError, KeyError, ValueError, TypeError, subprocess.CalledProcessError) as exc:
        print(f"[{arch}] 不采用公证缓存，{exc}", file=sys.stderr)
        # 缓存只影响耗时。恢复失败时必须重新走完整公证流程。
        return 3 if action == "restore" else 0
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
