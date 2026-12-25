"""
[INPUT]: 临时 Git 仓库、模拟的 GitHub 派发与任务元数据。
[OUTPUT]: 验证版本计算、实际文件差异、并行派发、过时取消与回执约定。
[POS]: 只在本地运行。不调用真实 GitHub、打包或发布命令。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Barrier
import unittest
from unittest.mock import call, patch

import ci_dispatch as ci

CONFIG = {"version": "0.5.1", "build": 32, "window": {"fullscreen": True}}


def run_row(workflow, source, run_id=210, **overrides):
    return {
        "id": run_id,
        "head_sha": source,
        "head_branch": "main",
        "event": "workflow_dispatch",
        "head_repository": {"full_name": ci.REPO},
        "path": ".github/workflows/" + workflow,
        "display_title": ci.RUN_TITLE + source,
        "actor": {"login": "github-actions[bot]"},
        "status": "queued",
        **overrides,
    }


class CandidateTest(unittest.TestCase):
    def test_next_stable_patch_and_build(self):
        self.assertEqual(ci.candidate(CONFIG), "0.5.2+33")
        self.assertEqual(ci.candidate({"version": "7.10.99", "build": 0}), "7.10.100+1")
        self.assertEqual((CONFIG["version"], CONFIG["build"]), ("0.5.1", 32))

    def test_rejects_unstable_versions_and_invalid_builds(self):
        for version, build in (
            ("0.5.1-beta", 32), ("0.5.01", 32), ("v0.5.1", 32), ("0.5.1", True),
            ("0.5.1", "32"), ("0.5.1", -1), (None, 32),
        ):
            with self.subTest(version=version, build=build), self.assertRaises(ValueError):
                ci.candidate({"version": version, "build": build})


class DispatchTest(unittest.TestCase):
    def test_api_version_requests_run_id_and_artifact_only_mode(self):
        source = "1" * 40
        with patch.object(ci.subprocess, "check_output", return_value=b'{"workflow_run_id":23}') as gh:
            self.assertEqual(ci.dispatch("build-windows.yml", source, "0.5.2+33"), 23)
        args, kwargs = gh.call_args
        self.assertEqual(args[0], [
            "gh", "api", "--method", "POST", "-H", "X-GitHub-Api-Version: 2026-03-10",
            f"repos/{ci.REPO}/actions/workflows/build-windows.yml/dispatches", "--input", "-",
        ])
        self.assertEqual(json.loads(kwargs["input"]), {
            "ref": "main", "inputs": {"source": source, "candidate": "0.5.2+33", "release_tag": ""},
        })

    def test_failed_dispatch_never_guesses_a_run_id_or_retries(self):
        for response in (None, {"id": 23}, {"workflow_run_id": "23"}, {"workflow_run_id": True}):
            with self.subTest(response=response), patch.object(ci, "api", return_value=response) as api:
                with self.assertRaises(ValueError):
                    ci.dispatch("build-linux.yml", "1" * 40, "0.5.2+33")
                api.assert_called_once()

    def test_initial_title_is_pending_and_later_populated(self):
        workflow = "build-windows.yml"
        source = "1" * 40
        row = run_row(workflow, source, status="queued")
        with patch.object(ci, "api", side_effect=[row | {"display_title": "Build Windows Release"},
                                                  row | {"path": None}, row]) as api, \
                patch.object(ci.time, "sleep"):
            ci.check_run(workflow, source, row["id"])
        self.assertEqual(api.call_args_list, 3 * [call("actions/runs/210")])

    def test_checks_exact_source_and_bot_and_retries_a_new_run_read(self):
        workflow = "build-linux.yml"
        source = "1" * 40
        row = run_row(workflow, source, path=".github/workflows/build-linux.yml@main")
        absent = subprocess.CalledProcessError(1, "gh", stderr=b"gh: Not Found (HTTP 404)")
        with patch.object(ci, "api", side_effect=[absent, row]) as api, patch.object(ci.time, "sleep"):
            ci.check_run(workflow, source, row["id"])
        self.assertEqual(api.call_args_list, [call("actions/runs/210"), call("actions/runs/210")])
        for invalid in (
            {"head_sha": "2" * 40}, {"actor": {"login": "owner"}}, {"id": 222},
            {"event": "push"}, {"head_repository": {"full_name": "fork/sip"}},
            {"path": ".github/workflows/build-windows.yml"}, {"status": "completed", "conclusion": "cancelled"},
        ):
            with self.subTest(invalid=invalid), patch.object(ci, "api", return_value=row | invalid), \
                    patch.object(ci.time, "sleep"):
                with self.assertRaises(ValueError):
                    ci.check_run(workflow, source, row["id"])


class GitTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.repo = Path(temporary.name)
        root = patch.object(ci, "ROOT", self.repo)
        root.start()
        self.addCleanup(root.stop)
        ci.git("init", "-q")
        ci.git("config", "user.name", "Sip Tests")
        ci.git("config", "user.email", "sip@example.invalid")
        ci.git("config", "commit.gpgsign", "false")
        self.write("README.md", "base\n")
        self.write("App.tsx", "base\n")
        self.config(CONFIG)
        self.base = self.commit()

    def write(self, name, content):
        path = self.repo / name
        path.write_text(content, encoding="utf-8")

    def config(self, value):
        self.write("nsh.json", json.dumps(value))

    def commit(self):
        ci.git("add", "-A")
        ci.git("commit", "--allow-empty", "-qm", "test")
        return ci.git("rev-parse", "HEAD").decode().strip()

    def test_uses_the_pushed_trees_for_empty_readme_and_release_updates(self):
        self.assertFalse(ci.eligible(self.base, self.commit()))
        self.write("README.md", "manual edit\n")
        readme = self.commit()
        self.assertFalse(ci.eligible(self.base, readme))
        self.config(CONFIG | {"version": "0.5.2", "build": 33})
        bump = self.commit()
        self.assertFalse(ci.eligible(self.base, bump))
        self.write("App.tsx", "feature\n")
        self.commit()
        self.write("README.md", "release sync\n")
        head = self.commit()
        self.assertTrue(ci.eligible(bump, head))
        self.assertTrue(ci.eligible("0" * 40, head))

    def test_never_skips_other_config_changes_or_nonregular_metadata(self):
        self.config(CONFIG | {"window": {"fullscreen": 1}})
        self.assertTrue(ci.eligible(self.base, self.commit()))
        self.config(CONFIG | {"version": "0.5.2", "build": 33})
        (self.repo / "nsh.json").chmod(0o755)
        self.assertTrue(ci.eligible(self.base, self.commit()))

    def test_skip_emits_only_the_source_and_skip_marker(self):
        self.write("README.md", "documentation only\n")
        source = self.commit()
        with patch.object(ci, "obsolete") as obsolete, patch.object(ci, "ensure_current"), patch.object(ci, "dispatch") as send:
            self.assertEqual(ci.prepare(self.base, source), {"source": source, "skip": True})
        self.assertEqual(obsolete.call_count, 2)
        send.assert_not_called()

    def test_old_push_never_dispatches_or_cancels_current_work(self):
        self.write("App.tsx", "feature\n")
        source = self.commit()
        with (patch.object(ci, "ensure_current", side_effect=ValueError("moved")),
              patch.object(ci, "obsolete") as obsolete, patch.object(ci, "dispatch") as send):
            with self.assertRaisesRegex(ValueError, "moved"):
                ci.prepare(self.base, source)
        obsolete.assert_not_called()
        send.assert_not_called()

    def test_parallel_dispatch_writes_the_exact_string_receipt(self):
        self.write("App.tsx", "feature\n")
        source = self.commit()
        output = self.repo / "receipt.json"
        barrier = Barrier(2, timeout=3)

        def dispatch(workflow, sha, version):
            self.assertEqual((sha, version), (source, "0.5.2+33"))
            barrier.wait()
            return 34 if workflow == "build-windows.yml" else 35

        with (patch.object(ci, "obsolete"), patch.object(ci, "ensure_current"),
              patch.object(ci, "dispatch", side_effect=dispatch), patch.object(ci, "check_run") as check,
              patch.object(sys, "argv", ["ci_dispatch.py", self.base, source, str(output)])):
            ci.main()
        self.assertEqual(json.loads(output.read_bytes()), {
            "source": source, "candidate": "0.5.2+33", "win": "34", "linux": "35",
        })
        check.assert_has_calls([
            call("build-windows.yml", source, 34),
            call("build-linux.yml", source, 35),
        ], any_order=True)

    def test_new_push_after_dispatch_cancels_only_returned_ids_and_has_no_receipt(self):
        self.write("App.tsx", "feature\n")
        source = self.commit()
        output = self.repo / "receipt.json"
        with (patch.object(ci, "obsolete"),
              patch.object(ci, "ensure_current", side_effect=[None, None, ValueError("moved")]),
              patch.object(ci, "dispatch", side_effect=[34, 35]), patch.object(ci, "check_run"),
              patch.object(ci, "cancel_run") as cancel,
              patch.object(sys, "argv", ["ci_dispatch.py", self.base, source, str(output)])):
            with self.assertRaisesRegex(ValueError, "moved"):
                ci.main()
        self.assertFalse(output.exists())
        cancel.assert_has_calls([call(34), call(35)], any_order=True)

    def test_partial_dispatch_preserves_the_error_and_cancels_the_known_run(self):
        self.write("App.tsx", "feature\n")
        source = self.commit()

        def dispatch(workflow, *_):
            if workflow == "build-windows.yml":
                return 34
            raise ValueError("missing ID")

        with (patch.object(ci, "obsolete"), patch.object(ci, "ensure_current"),
              patch.object(ci, "dispatch", side_effect=dispatch), patch.object(ci, "cancel_run") as cancel):
            with self.assertRaisesRegex(ValueError, "missing ID"):
                ci.prepare(self.base, source)
        cancel.assert_called_once_with(34)

    def test_cancels_only_marked_automatic_ancestor_runs(self):
        head = self.commit()
        ahead = self.commit()
        win = "build-windows.yml"
        rows = [
            run_row(win, self.base, 21),
            run_row(win, self.base, 22, actor={"login": "owner"}),
            run_row(win, self.base, 23, display_title="Build Windows Release"),
            run_row(win, self.base, 24, event="release"),
            run_row(win, self.base, 25, head_branch="feature"),
            run_row(win, "4" * 40, 26),
            run_row(win, head, 27),
            run_row(win, ahead, 28),
            run_row(win, self.base, 21),
        ]
        with (patch.object(ci, "api", return_value=[{"workflow_runs": rows}]),
              patch.object(ci, "cancel_run") as cancel):
            ci.obsolete(head, win)
        cancel.assert_called_once_with(21)


if __name__ == "__main__":
    unittest.main()
