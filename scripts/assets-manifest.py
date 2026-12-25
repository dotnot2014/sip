#!/usr/bin/env python3
"""
[INPUT]: 读取内嵌资源和摘要清单。仅在开发模式允许 pack-hackerbooks.py 重建示例核对。
[OUTPUT]: 生成或校验 SHA-256 和字节数。--verify 默认严格匹配正式快照。
[POS]: 为源码构建和发布前检查提供资源校验。禁止替换现有书目。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = ROOT / "ext" / "sip-native" / "assets"
MANIFEST_PATH = ASSETS_DIR / "assets-manifest.json"

TRACKED_ASSETS = [
    "dict/en.sqlite.gz",
    "hackerbooks.bin",
    "independent-blogs.json.gz",
    "bestblogs-wechat.json",
    "bestblogs-social.json",
    "qiaomu-source-descriptions.json",
    "infographic.min.js.gz",
    "sip-defuddle.js.gz",
    "sip-joka.js.gz",
    "book-engine/index.html",
    "book-engine/book-engine.css",
    "book-engine/book-engine.js.gz",
    "book-engine/kindle-converter.cjs.gz",
]


def sha256_file(path: Path) -> tuple[str, int]:
    h = hashlib.sha256()
    size = 0
    with path.open("rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
            size += len(chunk)
    return h.hexdigest(), size


def build_manifest() -> dict:
    entries = []
    missing = []
    for rel in TRACKED_ASSETS:
        full = ASSETS_DIR / rel
        if not full.is_file():
            missing.append(rel)
            continue
        digest, size = sha256_file(full)
        entries.append({"path": rel, "sha256": digest, "bytes": size})
    if missing:
        print(f"Missing required assets: {', '.join(missing)}", file=sys.stderr)
        sys.exit(1)
    return {"version": 1, "assets": entries}


def cmd_generate() -> int:
    manifest = build_manifest()
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"✓ Generated {MANIFEST_PATH.relative_to(ROOT)} ({len(manifest['assets'])} assets)")
    return 0


def cmd_verify(*, allow_sample: bool = False) -> int:
    if not MANIFEST_PATH.is_file():
        print(
            f"Missing {MANIFEST_PATH.relative_to(ROOT)}. Run `python3 scripts/assets-manifest.py --generate`.",
            file=sys.stderr,
        )
        return 1
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    failures = []
    for item in manifest.get("assets", []):
        rel = item["path"]
        full = ASSETS_DIR / rel
        if not full.is_file():
            failures.append(f"{rel}: missing")
            continue
        digest, size = sha256_file(full)
        if size != item["bytes"] or digest != item["sha256"]:
            if allow_sample and rel == "hackerbooks.bin":
                checker = Path(__file__).with_name("pack-hackerbooks.py")
                result = subprocess.run(
                    [sys.executable, checker, "--verify-sample"], stdout=subprocess.DEVNULL
                )
                if result.returncode == 0:
                    print("✓ 书目与仓库的六本示例逐字节一致")
                    continue
            failures.append(
                f"{rel}: mismatch (expected {item['sha256'][:12]} / {item['bytes']}B, got {digest[:12]} / {size}B)"
            )
    if failures:
        print("Asset manifest verification failed:", file=sys.stderr)
        for line in failures:
            print(f"  - {line}", file=sys.stderr)
        return 1
    print(f"✓ Asset manifest verified ({len(manifest.get('assets', []))} assets intact)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate or verify Sip bundled asset SHA-256 manifest")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--generate", action="store_true")
    group.add_argument("--verify", action="store_true")
    parser.add_argument("--allow-sample", action="store_true", help="源码构建允许使用可重建的示例书目")
    args = parser.parse_args()
    if args.allow_sample and not args.verify:
        parser.error("--allow-sample 仅与 --verify 一起使用")
    return cmd_generate() if args.generate else cmd_verify(allow_sample=args.allow_sample)


if __name__ == "__main__":
    sys.exit(main())
