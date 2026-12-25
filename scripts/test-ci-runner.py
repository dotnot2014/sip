#!/usr/bin/env python3
"""
[INPUT]: 合成 GitHub 工作流、压缩回执、临时状态文件和替代的子进程。
[OUTPUT]: 验证登录服务切换、短暂故障重读、主干身份、过时任务、互斥、发布隔离与中断恢复。
[POS]: 离线测试 ci_runner。禁止派发、登录服务、访问签名密钥或公开版本。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from contextlib import redirect_stdout
import hashlib
import io
import json
import plistlib
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

import ci_runner as runner

SHA = "a" * 40
NEXT = "b" * 40
REPO = {"id": runner.REPO_ID, "full_name": runner.REPO}
USER = {"id": runner.OWNER_ID}
RUN = dict(id=123, event="push", actor=USER, triggering_actor=USER, head_sha=SHA,
           head_branch="main", path=".github/workflows/prepare-main.yml", repository=REPO,
           head_repository=REPO, html_url="https://example.invalid/123", run_attempt=2,
           status="completed", conclusion="success")
DATA = dict(source=SHA, candidate="0.5.2+33", win="54", linux="65")


def artifact(payload, filename="receipt.json"):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(filename, json.dumps(payload))
    blob = buf.getvalue()
    ref = dict(id=123, head_branch="main", head_sha=SHA, repository_id=runner.REPO_ID,
               head_repository_id=runner.REPO_ID)
    row = dict(name=f"sip-main-{SHA}-2", workflow_run=ref, id=44, expired=False,
               size_in_bytes=len(blob), digest="sha256:" + hashlib.sha256(blob).hexdigest())
    return row, blob


class WorkerTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        (self.base / "logs").mkdir()
        ctx = redirect_stdout(io.StringIO())
        ctx.__enter__()
        self.addCleanup(ctx.__exit__, None, None, None)
        for key, mock in {"BASE": self.base, "api": Mock(), "main_sha": Mock(return_value=SHA),
                          "pipeline": Mock(), "sync_sources": Mock(), "checkout": Mock()}.items():
            f = patch.object(runner, key, mock)
            f.start()
            self.addCleanup(f.stop)

    def api(self, data=DATA):
        row, zip_data = artifact(data)
        runner.api.side_effect = [{"artifacts": [row]}, zip_data]
        return row

    def test_waits_for_previous_service_before_removing_its_plist(self):
        path = self.base / "worker.plist"
        config = {"Label": runner.LABEL, "ProgramArguments": [str(runner.installed()), "watch"]}
        path.write_bytes(plistlib.dumps(config))
        with patch.object(runner, "PLIST", path), patch.object(runner, "command") as cmd, \
                patch.object(runner, "loaded", side_effect=[True, True, False]), \
                patch.object(runner.time, "sleep") as pause:
            runner.remove_service()
        cmd.assert_called_once_with("launchctl", "bootout", f"{runner.DOMAIN}/{runner.LABEL}")
        pause.assert_called_once_with(runner.SERVICE_DELAYS[0])
        self.assertFalse(path.exists())

    def test_unload_timeout_keeps_original_plist(self):
        path = self.base / "worker.plist"
        old = plistlib.dumps({"Label": runner.LABEL, "ProgramArguments": [str(runner.installed()), "watch"]})
        path.write_bytes(old)
        with patch.object(runner, "PLIST", path), patch.object(runner, "command"), \
                patch.object(runner, "loaded", return_value=True), patch.object(runner.time, "sleep"), \
                self.assertRaisesRegex(ValueError, "旧服务"):
            runner.remove_service()
        self.assertEqual(path.read_bytes(), old)

    def test_bootstrap_retries_temporary_failure_then_confirms_registration(self):
        with patch.object(subprocess, "run", side_effect=[Mock(returncode=5), Mock(returncode=0)]) as invoke, \
                patch.object(runner, "loaded", side_effect=[False, True]) as check, \
                patch.object(runner.time, "sleep") as pause:
            runner.start_service()
        self.assertEqual(invoke.call_count, 2)
        self.assertEqual(invoke.call_args_list[0], invoke.call_args_list[1])
        self.assertEqual(invoke.call_args.args[0], ["launchctl", "bootstrap", runner.DOMAIN, runner.PLIST])
        self.assertEqual(check.call_count, 2)
        pause.assert_called_once_with(runner.SERVICE_DELAYS[0])

    def test_bootstrap_does_not_retry_foreign_services_or_hide_errors(self):
        for code, registered, attempts in [(5, True, 1), (1, False, 1), (5, False, len(runner.SERVICE_DELAYS))]:
            with self.subTest(code=code, registered=registered), patch.object(runner.time, "sleep"), \
                    patch.object(subprocess, "run", return_value=Mock(returncode=code, stdout="failed")) as invoke, \
                    patch.object(runner, "loaded", return_value=registered), self.assertRaisesRegex(RuntimeError, "failed"):
                runner.start_service()
            self.assertEqual(invoke.call_count, attempts)
        with patch.object(subprocess, "run", return_value=Mock(returncode=0)), \
                patch.object(runner, "loaded", return_value=False), self.assertRaisesRegex(ValueError, "未找到"):
            runner.start_service()

    def test_only_an_owner_push_on_the_exact_repo_and_branch(self):
        for key, value in {"event": "pull_request", "actor": {"id": 1}, "triggering_actor": {"id": 2},
                           "path": ".github/workflows/unrelated.yml", "head_sha": NEXT,
                           "head_branch": "topic", "conclusion": "cancelled", "status": "queued",
                           "head_repository": dict(REPO, id=3), "repository": dict(REPO, full_name="a/b")}.items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                runner.receipt(dict(RUN, **{key: value}), SHA)
        runner.api.assert_not_called()

    def test_single_verified_artifact_or_skip(self):
        for data in [DATA, dict(source=SHA, skip=True)]:
            self.api(data)
            self.assertEqual(runner.receipt(RUN, SHA), data)

    def test_stale_or_replaced_archive_rejected(self):
        for key, value in {"digest": "sha256:bad", "expired": True, "size_in_bytes": 1234567,
                           "name": f"sip-main-{SHA}-1"}.items():
            row = self.api()
            row[key] = value
            with self.assertRaises(ValueError):
                runner.receipt(RUN, SHA)
        row, blob = artifact(DATA)
        for rows in ([], [row, row], [dict(row, workflow_run=dict(row["workflow_run"], id=9))]):
            runner.api.side_effect = [{"artifacts": rows}, blob]
            with self.assertRaises(ValueError):
                runner.receipt(RUN, SHA)

    def test_no_arbitrary_files_or_commands(self):
        for payload in [dict(DATA, source=NEXT), dict(DATA, skip=True), dict(DATA, win="9;echo a"),
                        dict(DATA, win=DATA["linux"]), dict(DATA, candidate="../other"), dict(DATA, run="go")]:
            self.api(payload)
            with self.assertRaises(ValueError):
                runner.receipt(RUN, SHA)
        row, data = artifact(DATA, "../receipt.json")
        runner.api.side_effect = [{"artifacts": [row]}, data]
        with self.assertRaises(ValueError):
            runner.receipt(RUN, SHA)

    read_original = staticmethod(runner.api)

    def test_read_retries_503_but_not_forbidden(self):
        unavailable = subprocess.CalledProcessError(1, "gh", stderr=b"HTTP 503")
        forbidden = subprocess.CalledProcessError(1, "gh", stderr=b"HTTP 403")
        with patch.object(subprocess, "check_output", side_effect=[unavailable, b'{"ok": true}', forbidden]) as call, \
                patch.object(runner.time, "sleep") as delay:
            self.assertEqual(self.read_original("actions/runs/123"), {"ok": True})
            with self.assertRaisesRegex(RuntimeError, "HTTP 403"):
                self.read_original("actions/runs/123")
            delay.assert_called_once_with(1)
            self.assertEqual(call.call_count, 3)

    def test_conditional_http_304_is_idle_not_a_failed_job(self):
        idle = Mock(returncode=1, stdout=b"HTTP/2.0 304 Not Modified\r\n\r\n")
        with patch.object(subprocess, "run", return_value=idle) as get:
            self.assertEqual(runner.pushes('W/"ok"'), ('W/"ok"', None))
            self.assertIn('If-None-Match: W/"ok"', get.call_args.args[0])
        updated = Mock(returncode=0, stdout=b'HTTP/2.0 200 OK\r\nETag: "new"\r\n\r\n{"workflow_runs":[]}')
        with patch.object(subprocess, "run", return_value=updated):
            self.assertEqual(runner.pushes(), ('"new"', []))

    def test_old_and_pending_tasks_do_not_execute(self):
        self.assertFalse(runner.process([dict(RUN, head_sha=NEXT)]))
        self.assertFalse(runner.process([dict(RUN, status="in_progress")]))
        self.assertTrue(runner.process([dict(RUN, conclusion="failure")]))
        self.assertEqual(runner.state()["phase"], "blocked")
        runner.pipeline.assert_not_called()

    def test_no_checkout_for_skipped_push(self):
        self.api(dict(source=SHA, skip=True))
        runner.process([RUN])
        self.assertEqual(runner.state()["phase"], "skipped")
        runner.sync_sources.assert_not_called()
        runner.pipeline.assert_not_called()

    def test_exactly_one_preparation_no_publication(self):
        self.api()
        (self.base / "candidate.json").write_text(json.dumps(dict(dispatch=DATA, tests={}, notes_ready=True, draft_id=234)))
        runner.process([RUN])
        runner.process([RUN])
        self.assertEqual(runner.state()["phase"], "ready")
        self.assertEqual(runner.pipeline.call_count, 1)
        self.assertEqual(runner.pipeline.call_args.args[0], "prepare")
        self.assertEqual(json.loads((self.base / "dispatch.json").read_bytes()), DATA)

    def test_failures_do_not_spin_or_reuse_old_receipts(self):
        self.api()
        runner.pipeline.side_effect = ValueError("test failed")
        with self.assertRaises(ValueError):
            runner.process([RUN])
        self.assertEqual(runner.state()["phase"], "failed")
        runner.process([RUN])
        self.assertEqual(runner.pipeline.call_count, 1)
        self.api()
        runner.pipeline.side_effect = None
        (self.base / "candidate.json").write_text(json.dumps(dict(dispatch=dict(DATA, source=NEXT))))
        with self.assertRaises(ValueError):
            runner.process([RUN], retry=True)

    def test_branch_moved_during_tests(self):
        self.api()
        (self.base / "candidate.json").write_text(json.dumps(dict(dispatch=DATA)))
        runner.main_sha.side_effect = [SHA, SHA, NEXT]
        with self.assertRaises(ValueError):
            runner.process([RUN])
        self.assertEqual(runner.state()["phase"], "failed")

    def test_busy_and_interrupted_publisher_protect_original_output(self):
        with runner.lock():
            with self.assertRaises(RuntimeError):
                runner.process([RUN])
        for phase in ("publish_interrupted", "publishing"):
            runner.update(DATA, phase)
            with self.assertRaises(ValueError):
                runner.process([RUN], retry=True)
            self.assertEqual(runner.state()["phase"], phase)
        runner.sync_sources.assert_not_called()

    def test_manual_publish_rejects_unready_stale_or_wrong_commit(self):
        for phase in ("failed", "skipped", "notes_required", "testing_and_packaging", "published"):
            runner.update(DATA, phase)
            with self.assertRaises(ValueError):
                runner.publish(SHA)
        runner.update(DATA, "ready")
        with self.assertRaises(ValueError):
            runner.publish(NEXT)
        runner.main_sha.return_value = NEXT
        with self.assertRaises(ValueError):
            runner.publish(SHA)
        runner.pipeline.assert_not_called()

    def ready(self):
        self.api()
        record = dict(dispatch=DATA, tests={"failed": 0, "passed": 5}, notes_ready=True, draft_id=19)
        (self.base / "candidate.json").write_text(json.dumps(record))
        runner.process([RUN])
        row, blob = artifact(DATA)
        runner.api.side_effect = [RUN, {"artifacts": [row]}, blob]
        runner.pipeline.reset_mock()
        return record

    def test_must_have_private_draft_to_be_ready(self):
        self.api()
        (self.base / "candidate.json").write_text(json.dumps(dict(dispatch=DATA, tests={}, notes_ready=True)))
        with self.assertRaises(ValueError):
            runner.process([RUN])
        self.assertEqual(runner.state()["phase"], "failed")

    def test_read_only_verification_never_enters_publishing(self):
        self.ready()
        runner.verify(SHA)
        self.assertEqual(runner.state()["phase"], "ready")
        self.assertEqual(runner.pipeline.call_args.args[0], "verify")
        runner.checkout.assert_not_called()

    def test_approval_cannot_be_replayed_across_reruns_or_draft_ids(self):
        record = self.ready()
        runner.api.side_effect = [dict(RUN, run_attempt=3)]
        with self.assertRaises(ValueError):
            runner.publish(SHA)
        row, blob = artifact(DATA)
        runner.api.side_effect = [RUN, {"artifacts": [row]}, blob]
        (self.base / "candidate.json").write_text(json.dumps(dict(record, draft_id=20)))
        with self.assertRaises(ValueError):
            runner.publish(SHA)
        runner.pipeline.assert_not_called()

    def test_publish_requires_explicit_invocation_and_rechecks_main(self):
        self.ready()
        runner.publish(SHA)
        runner.checkout.assert_called_once_with("sip-website")
        self.assertEqual(runner.pipeline.call_args.args[0], "publish")
        self.assertEqual(runner.state()["phase"], "published")

    def test_interrupted_publish_keeps_version_commit_for_recovery(self):
        self.ready()
        runner.pipeline.side_effect = ValueError("test")
        with patch.object(runner, "git", return_value=NEXT), self.assertRaises(ValueError):
            runner.publish(SHA)
        self.assertEqual(runner.state()["phase"], "publish_interrupted")

    def test_recovery_requires_verified_publication_and_same_source(self):
        runner.update(DATA, "publish_interrupted")
        with self.assertRaises(ValueError):
            runner.recover(NEXT)
        runner.pipeline.side_effect = ValueError("private")
        with self.assertRaises(ValueError):
            runner.recover(SHA)
        self.assertEqual(runner.state()["phase"], "publish_interrupted")
        runner.pipeline.side_effect = None
        runner.recover(SHA)
        self.assertEqual(runner.pipeline.call_args.args[0], "recover")
        self.assertEqual(runner.state()["phase"], "published")

    def test_clean_source_sync_only_fast_forwards(self):
        for dirty in [" M App.tsx", "?? ext/extra.rs"]:
            (self.base / "package").mkdir(exist_ok=True)
            with patch.object(runner, "git", side_effect=[str((self.base / "package").resolve()), "main",
                      "https://github.com/joeseesun/sip.git", "https://github.com/joeseesun/sip.git", dirty]) as git:
                with self.assertRaises(ValueError):
                    self.checkout_original("package", SHA)
                self.assertEqual(git.call_count, 5)

    checkout_original = staticmethod(runner.checkout)


if __name__ == "__main__":
    unittest.main()
