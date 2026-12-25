#!/usr/bin/env python3
"""
[INPUT]: sip-native 的 Cargo.lock、SIP_CANDIDATE 目标版本、Git 原生源码、NSH 配置、Rust 版本、target 和 NSH 的 .built 构建记录。
[OUTPUT]: 首次解析时让两个 NSH 工作区共用原生库锁定的 nsh-core。为 CI 计算原生缓存键。核对两个程序的 SHA-256 并记录实际复用量。
[POS]: NSH 仍逐次校验输入指纹。缓存缺失走 Cargo。校验失败拒绝复用。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path


def seed_nsh_locks():
    # 图标库接受 >=0.7。空工作区会选到与宿主并存、Registry 类型不同的 0.11。
    # 从原生库锁文件开始解析，Cargo 会补齐 NSH 的其他依赖。已有同版锁保留。
    versions = re.compile(r'^name = "nsh-core"\r?\nversion = "([^"]+)"', re.MULTILINE)
    source = Path("ext/sip-native/Cargo.lock").read_text(encoding="utf-8")
    expected = versions.findall(source)
    if len(expected) != 1:
        raise ValueError("sip-native 的 Cargo.lock 应只锁定一个 nsh-core 版本")
    for workspace in ("rust", "rust-describe"):
        lock = Path(".nsh", workspace, "Cargo.lock")
        if lock.is_file() and versions.findall(lock.read_text(encoding="utf-8")) == expected:
            continue
        lock.parent.mkdir(parents=True, exist_ok=True)
        temp = lock.with_name(f"Cargo.lock.{os.getpid()}.tmp")
        try:
            temp.write_bytes(source.encode("utf-8"))
            temp.replace(lock)
        finally:
            temp.unlink(missing_ok=True)
        print(f"{lock} 从 sip-native 解析 nsh-core {expected[0]}")


def native_key():
    # build.rs 把版本编入 MCP。Windows 恢复缓存时还没改写 nsh.json。
    config = json.loads(Path("nsh.json").read_text(encoding="utf-8"))
    config.pop("build", None)
    if candidate := os.environ.get("SIP_CANDIDATE"):
        config["version"] = candidate.split("+", 1)[0]
    source = subprocess.check_output([
        "git", "ls-tree", "-r", "HEAD", "--", "ext/sip-native", "ext/subcast-core", "nsh.lock",
        "rust-toolchain.toml", ".cargo", "scripts/pack-hackerbooks.py", "scripts/sample-books.json",
    ])
    digest = hashlib.sha256(source)
    digest.update(json.dumps(config, sort_keys=True).encode())
    digest.update(subprocess.check_output(["rustc", "-vV"]))
    return digest.hexdigest()


def programs():
    # 只校验工作区内两个可执行文件。NSH 负责校验源码、特性和编译环境。
    result = {}
    records = Path(".nsh/rust-describe/.built")
    for profile in ("describe", "runner"):
        for path in records.glob(f"*profile-{profile}.json"):
            record = json.loads(path.read_text(encoding="utf-8"))
            binary = Path(record["binary"])
            folder = Path("target", profile).resolve()
            if binary.parent.resolve() != folder:
                continue
            if not binary.name.startswith("nsh-app-") or binary.is_symlink() or not binary.is_file():
                raise ValueError(f"{profile} 原生程序缺失或路径异常")
            digest = hashlib.sha256(binary.read_bytes()).hexdigest()
            if not binary.stat().st_size or digest != record["hash"]:
                raise ValueError(f"{profile} 原生程序与 NSH 构建记录不符")
            result[profile] = digest
    return result


def libraries(profile):
    # Cargo 为交叉编译额外创建目标平台子目录。
    result = {}
    for path in Path("target").glob(f"**/{profile}/deps/*.rlib"):
        info = path.stat()
        if info.st_size:
            result[str(path)] = [info.st_size, info.st_mtime_ns]
    return result


def report(message):
    print(message, flush=True)
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as output:
        print(message, file=output)


def main(phase, task=None):
    if phase == "seed":
        return seed_nsh_locks()
    if phase == "key":
        with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
            print("key=" + native_key(), file=output)
        return
    profile = {"check": "describe", "package": "runner"}[task]
    state = Path(os.environ["RUNNER_TEMP"]) / f"sip-cache-{profile}.json"
    current = libraries(profile)
    size = sum(pair[0] for pair in current.values())
    exact = os.getenv("NATIVE_CACHE_HIT") == "true"
    verified = programs() if exact or os.getenv("NATIVE_CHECK") else {}
    if exact and len(verified) != 2:
        raise ValueError("原生缓存不完整，请核对 NSH 的 .built 记录和程序路径")
    if phase == "before":
        hit = os.environ.get("CACHE_HIT") == "true"
        report(f"- {profile} 缓存精确命中 {hit}，恢复 {len(current)} 个库，共 {size:,} 字节。")
        state.write_text(json.dumps([time.monotonic(), current, verified]), encoding="utf-8")
        if exact:
            report("- 已校验原生程序和 describe 的 SHA-256，继续由 NSH 校验构建输入。")
        if not hit or current:
            return
        problem = f"{profile} 缓存命中但没有可用的 Rust 库，请检查 target 路径和缓存键。"
    elif phase == "after":
        start, previous, restored = json.loads(state.read_text(encoding="utf-8"))
        kept = sum(current.get(path) == info for path, info in previous.items())
        report(f"- {profile} 构建后有 {len(current)} 个库，共 {size:,} 字节。"
               f"其中 {kept} 个原有库大小和修改时间均未变。间隔 {time.monotonic()-start:.1f} 秒。")
        if os.getenv("NATIVE_CHECK"):
            count = sum(verified.get(k) == v for k, v in restored.items())
            report(f"- NSH 已核对 {len(verified)} 个程序，其中 {count} 个与恢复时的 SHA-256 一致。")
            if len(verified) != 2:
                raise ValueError("缺少 NSH 原生程序指纹，不能保存不完整缓存")
        if exact and not current:
            return
        if current:
            if previous and not kept:
                print(f"::warning::{profile} 中恢复的库全部发生了变化，请检查工具链与缓存键。")
            return
        problem = f"{profile} 未找到编译库，请核对构建日志和 target 路径。"
    else:
        raise ValueError(phase)
    print(f"::warning::{problem}")
    if os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch" and not os.getenv("SIP_CANDIDATE"):
        raise SystemExit(problem)


if __name__ == "__main__":
    main(*sys.argv[1:])
