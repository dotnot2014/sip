#!/usr/bin/env python3
"""
[INPUT]: 独立测试目录、合成四语词典和模拟的构建回执。
[OUTPUT]: 验证本机助手隔离、引擎并发、全量测试、失败隔离、四语说明、验收记录与只读复核。
[POS]: 不调用打包器、签名服务或 GitHub。配合 test-ci-draft.py 覆盖预传前的本机流程。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import io
import json
from contextlib import redirect_stdout
from pathlib import Path
import tempfile
from threading import Barrier
import unittest
from unittest.mock import Mock, patch

import ci_candidate as ci
import ci_verify
import desktop_release as desktop

SHA = "a" * 40
DATA = dict(source=SHA, candidate="0.5.2+33", win="45", linux="56")
TESTS = {"passed": 3, "skipped": 2, "failed": 0}
NOTES = {"CHANGES.md": "已修复\n"}
PROOF = {"files": {"file": [1, "sha256:digest"]}}


class Candidate(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.record = self.base / "candidate.json"
        output = redirect_stdout(io.StringIO())
        output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)
        for module, key, value in [(ci, "BASE", self.base), (ci, "clean", Mock()),
                (ci, "validate_dispatch", Mock()), (desktop, "preflight", Mock()),
                (ci.subprocess, "run", Mock()), (ci, "verify_inputs", Mock()),
                (ci.ci_draft, "stage", Mock(return_value=13)), (ci.ci_draft, "check", Mock())]:
            obj = patch.object(module, key, value)
            obj.start()
            self.addCleanup(obj.stop)

    def test_notes_follow_the_order_in_the_app(self):
        first = self.base / "src/utils/whatsNew.ts"
        first.parent.mkdir(parents=True)
        first.write_text('ver: "v0.5.2", t("release052.a"), t("release052.b"), t("release052.c")')
        folder = self.base / "locales"
        folder.mkdir()
        for lang in ci.LANGUAGES:
            (folder / (lang + ".json")).write_text(json.dumps({"release052": dict(b="B", c="C", a=lang)}))
        self.assertEqual(ci.release_notes(self.base, "0.5.3"), {})
        notes = ci.release_notes(self.base, "0.5.2")
        self.assertEqual(notes, {f: f"- {lang}\n- B\n- C\n" for lang, f in ci.LANGUAGES.items()})
        for bad in (dict(a="a", b="b"), dict(a="a", b="b", c="c\nC"), dict(a="a", b="b", c="<!-- flag -->")):
            (folder / "ja.json").write_text(json.dumps({"release052": bad}))
            with self.assertRaises(ValueError):
                ci.release_notes(self.base, "0.5.2")

    def test_full_suite_uses_four_engines_and_empty_agent_directory(self):
        (self.base / "logs").mkdir()
        calls = []
        def record(args, **kw):
            calls.append(args)
            if args[:2] == ("nsh", "test"):
                agents = Path(kw["env"]["SUBCAST_TEST_AGENT_DIR"])
                self.assertEqual(agents.parent, Path(kw["env"]["SIP_DATA_DIR"]).parent)
                self.assertEqual(list(agents.iterdir()), [])
                self.assertEqual(kw["env"]["RUST_TEST_THREADS"], "1")
                kw["stdout"].write(b"3 tests: 2 passed, 0 failed, 1 skipped")
        ci.subprocess.run.side_effect = record
        self.assertEqual(ci.check(SHA, {})["passed"], 2)
        self.assertIn(("nsh", "check"), calls)
        self.assertEqual(calls[-1], ("nsh", "test", "--jobs", "4"))

    def test_summary_must_be_unambiguous_and_successful(self):
        good = "✓ 5 tests: 3 passed, 0 failed, 2 skipped"
        self.assertEqual(ci.test_summary(good), TESTS)
        for text in ("missing", good + good, good.replace("3 passed", "4 passed"),
                     good.replace("0 failed", "1 failed"), "2 tests: 0 passed, 0 failed, 2 skipped"):
            with self.assertRaises(ValueError):
                ci.test_summary(text)

    def prepare(self, failed=None, notes=NOTES):
        joined = Barrier(2, timeout=3)
        def test(sha, env):
            self.assertEqual(sha, SHA)
            joined.wait()
            if failed == "tests":
                raise RuntimeError("tests")
            return TESTS
        def package(data, received, env):
            self.assertEqual(data, DATA)
            self.assertEqual(received, notes)
            joined.wait()
            if failed == "packages":
                raise RuntimeError("packages")
            return PROOF
        with patch.object(ci, "check", test), patch.object(ci, "package", package), \
                patch.object(ci, "release_notes", return_value=notes):
            ci.prepare(DATA, {})

    def test_prepare_in_parallel_then_only_stage(self):
        self.prepare()
        self.assertEqual(json.loads(self.record.read_bytes()), dict(dispatch=DATA, tests=TESTS,
                         proof=PROOF, notes_ready=True))
        self.assertEqual(ci.subprocess.run.call_args.args[0],
                         ["./scripts/release.sh", "app", "0.5.2", "--stage-ci", SHA])
        with patch.object(ci, "release_notes", return_value=NOTES):
            ci.verify(DATA, stage=True)
            ci.verify(DATA)
        ci.ci_draft.stage.assert_called_once_with(DATA, PROOF)
        ci.ci_draft.check.assert_called_once_with(DATA, PROOF, 13)
        self.assertEqual(ci.verify_inputs.call_count, 2)

    def test_failed_work_cannot_reach_upload(self):
        for component in ("tests", "packages"):
            with self.assertRaisesRegex(RuntimeError, component):
                self.prepare(component)
            self.assertFalse(self.record.exists())
            self.assertEqual(ci.subprocess.run.call_args.args[0][-1], "--verify")
            ci.ci_draft.stage.assert_not_called()

    def test_missing_notes_allow_draft_only(self):
        self.prepare(notes={})
        with patch.object(ci, "release_notes", return_value={}):
            ci.verify(DATA, stage=True)
            with self.assertRaises(ValueError):
                ci.verify(DATA)
        self.assertFalse(json.loads(self.record.read_bytes())["notes_ready"])
        ci.ci_draft.stage.assert_called_once()
        ci.ci_draft.check.assert_not_called()

    def test_stale_inputs_or_results_block_upload(self):
        self.prepare()
        with patch.object(ci, "release_notes", return_value=NOTES):
            with self.assertRaises(ValueError):
                ci.verify(dict(DATA, win="99"), stage=True)
            ci.verify_inputs.side_effect = ValueError("stale")
            with self.assertRaisesRegex(ValueError, "stale"):
                ci.verify(DATA, stage=True)
            original = json.loads(self.record.read_bytes())
            for result in (dict(TESTS, failed=1), dict(TESTS, passed=0)):
                self.record.write_text(json.dumps(dict(original, tests=result)))
                with self.assertRaises(ValueError):
                    ci.verify(DATA, stage=True)
        ci.ci_draft.stage.assert_not_called()

    def test_auto_job_does_not_dispatch_if_prior_receipt_invalid(self):
        file = self.base / "receipt"
        with patch.dict(ci.os.environ, SIP_CI_SOURCE=SHA), patch.object(desktop, "receipt", return_value=file), \
                patch.object(desktop, "check_run", return_value={"conclusion": "failure"}), \
                patch.object(desktop.subprocess, "check_output") as command:
            for exists in (False, True):
                if exists:
                    file.write_text("45")
                with self.assertRaises(ValueError):
                    desktop.start("win", SHA, DATA["candidate"])
            command.assert_not_called()

    def test_changed_proof_rejected_even_for_same_version(self):
        with patch.object(ci_verify, "inspect_files", return_value=dict(PROOF, win=["45", 2, 1])):
            with self.assertRaises(ValueError):
                ci_verify.verify_inputs(DATA, PROOF, NOTES)


if __name__ == "__main__":
    unittest.main()
