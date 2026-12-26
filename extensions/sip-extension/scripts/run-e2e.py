"""
[INPUT]: Chrome 生产包。可选 --changed / --only / --evidence / --workers / --all。
[OUTPUT]: 多进程并行运行 11 项隔离 Chromium E2E 回归，默认仅失败截屏，输出耗时汇总表。
[POS]: 全量 Chrome E2E 回归调度器，把串行冷启压缩到 1 轮并行时间。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
from concurrent.futures import ProcessPoolExecutor, as_completed
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time


EXT_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_EXT = EXT_ROOT / ".output/chrome-mv3"

ALL_SUITES = [
    "toolbar_pin",
    "icons",
    "local_voice",
    "cloud_tts",
    "companion_voice",
    "companion_stream",
    "reading",
    "selection_keyboard",
    "selection_recovery",
    "selection_engine",
    "youtube",
]

SUITE_ARGS = {
    "toolbar_pin": ("tests/toolbar_pin_e2e.py", "cli_ext_ev"),
    "icons": ("tests/icons_e2e.py", "cli_ext_ev"),
    "cloud_tts": ("tests/cloud_tts_e2e.py", "env_ev"),
    "local_voice": ("tests/local_voice_e2e.py", "env_ev"),
    "companion_voice": ("tests/companion_voice_e2e.py", "cli_ext_ev"),
    "companion_stream": ("tests/companion_stream_e2e.py", "cli_ext_ev"),
    "reading": ("tests/reading_e2e.py", "cli_ext_ev"),
    "selection_keyboard": ("tests/selection_keyboard_e2e.py", "cli_ext_ev"),
    "selection_recovery": ("tests/selection_recovery_e2e.py", "cli_ext_ev"),
    "selection_engine": ("tests/selection_engine_e2e.py", "cli_ext_ev"),
    "youtube": ("tests/youtube_e2e.py", "cli_ext_ev"),
}

SHARED_CORE_FILES = {
    "wxt.config.ts",
    "package.json",
    "src/entrypoints/background.ts",
    "src/entrypoints/content.ts",
    "src/lib/storage.ts",
    "src/lib/types.ts",
    "src/lib/sipBridge.ts",
}


def detect_changed_suites() -> tuple[list[str], str]:
    try:
        out = subprocess.check_output(
            ["git", "status", "--porcelain", "--", "."],
            cwd=EXT_ROOT,
            text=True,
        )
    except Exception:
        return list(ALL_SUITES), "git status unavailable -> running all"
    files = []
    for line in out.splitlines():
        if len(line) < 4:
            continue
        raw = line[3:].strip()
        if " -> " in raw:
            raw = raw.split(" -> ", 1)[1].strip()
        prefix = "extensions/sip-extension/"
        if raw.startswith(prefix):
            raw = raw[len(prefix):]
        files.append(raw)
    if not files:
        return list(ALL_SUITES), "no uncommitted files under extensions/sip-extension -> running all"
    for f in files:
        if f in SHARED_CORE_FILES or f.startswith("public/icon/") or f == "scripts/build-chrome-fast.mjs":
            return list(ALL_SUITES), f"shared core changed ({f}) -> running all"

    selected = set()
    reasons = []
    for f in files:
        if "tts" in f.lower() or "voice" in f.lower() or "options/" in f or "popup" in f:
            selected.add("cloud_tts")
            reasons.append(f)
        if "toolbarPin" in f or "toolbar_pin" in f or "welcome" in f or "popup" in f:
            selected.add("toolbar_pin")
            reasons.append(f)
        if "selection" in f or "Selection" in f:
            selected.update(["selection_keyboard", "selection_recovery", "selection_engine"])
            reasons.append(f)
        elif "floatingPill" in f or "sipMark" in f or "popup" in f:
            selected.add("icons")
            reasons.append(f)
        elif "voice" in f.lower() or "Voice" in f or "localMic" in f:
            selected.update(["local_voice", "companion_voice"])
            reasons.append(f)
        elif "companion" in f or "sidepanel" in f:
            selected.update(["companion_voice", "companion_stream"])
            reasons.append(f)
        elif "bilingual" in f or "clip" in f or "highlight" in f or "webHighlighter" in f:
            selected.add("reading")
            reasons.append(f)
        elif any(k in f for k in ("youtube", "bilibili", "videoSubtitle", "videoTranscript", "caption")):
            selected.add("youtube")
            reasons.append(f)
        elif f.endswith("_e2e.py"):
            name = Path(f).stem.removesuffix("_e2e")
            if name in ALL_SUITES:
                selected.add(name)
                reasons.append(f)
    if not selected:
        return [], f"no browser E2E impacted by {', '.join(files[:5])}"
    ordered = [s for s in ALL_SUITES if s in selected]
    return ordered, f"impacted by {', '.join(dict.fromkeys(reasons))}"


def run_one(suite: str, extension: str, evidence_root: str | None, failure_only: bool) -> dict:
    script_rel, mode = SUITE_ARGS[suite]
    script = EXT_ROOT / script_rel
    t0 = time.monotonic()
    with TemporaryDirectory(prefix=f"sip-ev-{suite}-") as tmp:
        ev_dir = Path(evidence_root) / suite if evidence_root else Path(tmp)
        ev_dir.mkdir(parents=True, exist_ok=True)
        env = os.environ.copy()
        env["SIP_EXT_FAST_E2E"] = "1"
        env["SIP_EXT_EVIDENCE_MODE"] = "failure-only" if failure_only else "full"
        env["SIP_EXT_EVIDENCE"] = str(ev_dir)
        env["SIP_EXT_PATH"] = extension
        env["PYTHONUNBUFFERED"] = "1"
        if mode == "cli_ext_ev":
            cmd = [sys.executable, str(script), "--extension", extension, "--evidence", str(ev_dir)]
        else:
            cmd = [sys.executable, str(script)]
        proc = subprocess.run(cmd, cwd=EXT_ROOT, env=env, capture_output=True, text=True)
        elapsed = time.monotonic() - t0
        return {
            "suite": suite,
            "ok": proc.returncode == 0,
            "code": proc.returncode,
            "elapsed": elapsed,
            "stdout": proc.stdout,
            "stderr": proc.stderr,
            "evidence": str(ev_dir) if evidence_root else "",
        }


def main() -> int:
    parser = ArgumentParser(description="并行运行 Sip Chrome MV3 E2E 测试")
    parser.add_argument("--extension", type=Path, default=DEFAULT_EXT)
    parser.add_argument("--evidence", type=Path, default=None, help="指定目录时保存完整截图证据；默认仅失败截屏")
    parser.add_argument("--only", type=str, default="", help="逗号分隔的 suite 名称")
    parser.add_argument("--changed", action="store_true", help="根据 git 改动文件精准选择受影响的 E2E")
    parser.add_argument("--all", action="store_true", help="强制运行全部 11 项 E2E")
    parser.add_argument("--workers", type=int, default=min(6, os.cpu_count() or 4))
    args = parser.parse_args()

    ext = args.extension.resolve()
    if not (ext / "manifest.json").is_file():
        print(f"ERROR: 未找到扩展 manifest.json: {ext}", file=sys.stderr)
        return 2

    if args.only:
        suites = [s.strip() for s in args.only.split(",") if s.strip()]
        bad = [s for s in suites if s not in ALL_SUITES]
        if bad:
            print(f"ERROR: 未知 suite: {', '.join(bad)}（可选: {', '.join(ALL_SUITES)}）", file=sys.stderr)
            return 2
        reason = f"--only {args.only}"
    elif args.changed and not args.all:
        suites, reason = detect_changed_suites()
    else:
        suites = list(ALL_SUITES)
        reason = "full suite"

    if not suites:
        print(f"[e2e] skip: {reason}")
        return 0

    failure_only = args.evidence is None
    evidence_root = str(args.evidence.resolve()) if args.evidence else None
    workers = max(1, min(args.workers, len(suites)))
    print(f"[e2e] running {len(suites)} suites on {workers} workers ({reason}, mode={'failure-only' if failure_only else 'full-evidence'})", flush=True)

    wall_start = time.monotonic()
    results = []
    with ProcessPoolExecutor(max_workers=workers) as pool:
        futs = {
            pool.submit(run_one, s, str(ext), evidence_root, failure_only): s
            for s in suites
        }
        for fut in as_completed(futs):
            res = fut.result()
            results.append(res)
            status = "PASS" if res["ok"] else "FAIL"
            print(f"  [{status}] {res['suite']:<20} {res['elapsed']:5.2f}s", flush=True)
            if not res["ok"]:
                if res["stdout"]:
                    print(f"--- {res['suite']} stdout ---\n{res['stdout'].rstrip()}", flush=True)
                if res["stderr"]:
                    print(f"--- {res['suite']} stderr ---\n{res['stderr'].rstrip()}", flush=True)

    wall = time.monotonic() - wall_start
    passed = sum(1 for r in results if r["ok"])
    sum_elapsed = sum(r["elapsed"] for r in results)
    speedup = sum_elapsed / wall if wall > 0 else 1.0
    print(f"[e2e] {passed}/{len(results)} passed · wall {wall:.2f}s · serial-sum {sum_elapsed:.2f}s · parallel speedup {speedup:.2f}x")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
