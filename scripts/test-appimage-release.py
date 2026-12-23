#!/usr/bin/env python3
"""
[INPUT]: 合成 AppImage、临时 ZIP、模拟的 Actions 作业与线上响应。
[OUTPUT]: 验证候选身份、运行次数、缓存命中与损坏重取、摘要、缺件与线上校验。
[POS]: AppImage 发布采集的离线回归。GitHub 调用均由测试替换。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import hashlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import desktop_release as desktop
from release_api import DESKTOP_ARCHIVES, appimage_names, verify_live

SOURCE = "a" * 40
CANDIDATE = "1.2.3+23"
VERSION = "1.2.3"
TASK = ("51", 2)
ELF_IMAGE = b"\x7fELF\x02\x01\x01\x00AI\x02\x00\x00\x00\x00\x00\x02\x00\x3e\x00" + b"synthetic"


def checksum(data, name):
    return f"{hashlib.sha256(data).hexdigest()}  {name}\n"


def record(name, entry):
    return {
        "name": name,
        "id": entry,
        "expired": False,
        "digest": "sha256:" + "a" * 64,
        "workflow_run": {"id": 51, "head_sha": SOURCE, "head_branch": "main"},
        "created_at": "2026-12-22T10:04:00Z",
    }


def payload(version=VERSION):
    image, sha = appimage_names(version)
    return {image: ELF_IMAGE, sha: checksum(ELF_IMAGE, image)}


class CandidateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.rows = [record("Sip-linux-" + CANDIDATE, 86), record("Sip-appimage-" + CANDIDATE, 87)]
        self.job = {
            "name": "build", "run_id": 51, "head_sha": SOURCE, "status": "completed",
            "conclusion": "success", "started_at": "2026-12-22T10:00:00Z",
            "completed_at": "2026-12-22T10:05:00Z",
            "steps": [
                {"name": "Launch packaged app and verify Clipper", "conclusion": "success"},
                {"name": "Verify AppImage without FUSE", "conclusion": "success"},
            ],
        }

    def api(self, path):
        if path == "actions/runs/51/attempts/2/jobs":
            return {"jobs": [self.job]}
        self.assertEqual(path, "actions/runs/51/artifacts")
        return {"artifacts": self.rows}

    def test_both_artifacts_share_candidate_run_and_build_job(self):
        with patch.object(desktop, "github", side_effect=self.api):
            self.assertEqual(desktop.linux_artifacts(SOURCE, CANDIDATE, TASK), tuple(self.rows))
            self.rows[1]["name"] = "Sip-appimage-1.2.3+22"
            with self.assertRaisesRegex(ValueError, "缺少唯一"):
                desktop.linux_artifacts(SOURCE, CANDIDATE, TASK)

    def test_wrong_run_commit_or_old_attempt_is_rejected(self):
        with patch.object(desktop, "github", side_effect=self.api):
            for change in (
                {"workflow_run": {"id": 50, "head_branch": "main", "head_sha": SOURCE}},
                {"workflow_run": {"id": 51, "head_branch": "main", "head_sha": "b" * 40}},
                {"created_at": "2026-12-22T09:59:59Z"},
            ):
                with self.subTest(change=change):
                    self.rows[1] = {**record("Sip-appimage-" + CANDIDATE, 87), **change}
                    with self.assertRaisesRegex(ValueError, "来源或运行次数"):
                        desktop.linux_artifacts(SOURCE, CANDIDATE, TASK)

    def test_without_appimage_launch_confirmation_no_artifact_is_accepted(self):
        self.job["steps"][1]["conclusion"] = "skipped"
        with patch.object(desktop, "github", side_effect=self.api), self.assertRaisesRegex(ValueError, "启动验收"):
            desktop.linux_artifacts(SOURCE, CANDIDATE, TASK)

    def test_rerun_between_download_and_acceptance_is_rejected(self):
        first = dict(status="completed", conclusion="success", run_attempt=2)
        rerun = dict(status="completed", conclusion="success", run_attempt=3)
        with patch.object(desktop, "github", side_effect=self.api), \
                patch.object(desktop, "check_run", side_effect=[first, rerun]), \
                patch.object(desktop, "checked_candidate", return_value=["tar"]), \
                patch.object(desktop, "download_appimage", return_value=["image"]), \
                self.assertRaisesRegex(ValueError, "重新运行"):
            desktop.checked_linux_candidate(SOURCE, CANDIDATE, TASK, self.root)

    def test_received_appimage_stays_bound_to_its_original_linux_run(self):
        versioned_tar = f"Sip-{VERSION}-{DESKTOP_ARCHIVES['linux']}"
        archive = self.root / versioned_tar
        archive.write_bytes(b"synthetic tar")
        sha = self.root / (versioned_tar + ".sha256")
        sha.write_text(checksum(archive.read_bytes(), versioned_tar))
        for name, content in payload().items():
            (self.root / name).write_bytes(content if isinstance(content, bytes) else content.encode())
        row = dict(status="completed", conclusion="success", run_attempt=2)
        with patch.object(desktop, "ROOT", self.root), patch.object(desktop, "github", side_effect=self.api), \
                patch.object(desktop, "check_run", return_value=row), \
                patch.object(desktop, "checked_candidate", return_value=(archive, sha)), \
                patch.object(desktop, "download_appimage", return_value=tuple(self.root / name for name in appimage_names(VERSION))):
            receipt = desktop.receipt(SOURCE, CANDIDATE, "linux")
            receipt.parent.mkdir(parents=True)
            receipt.write_text("51")
            desktop.checked_linux_candidate(SOURCE, CANDIDATE, TASK, self.root)
            self.assertEqual(desktop.verify_appimage_receipt(SOURCE, CANDIDATE, self.root), TASK)

            self.rows[1]["id"] = 88
            with self.assertRaisesRegex(ValueError, "候选产物已改变"):
                desktop.verify_appimage_receipt(SOURCE, CANDIDATE, self.root)
            self.rows[1]["id"] = 87

            archive.write_bytes(b"changed tar")
            with self.assertRaisesRegex(ValueError, "验收记录不符"):
                desktop.verify_appimage_receipt(SOURCE, CANDIDATE, self.root)

    def stored(self, files, *, wrong_zip_hash=False, cache=None, downloads=1):
        with io.BytesIO() as output:
            with zipfile.ZipFile(output, "w") as archive:
                for name, data in files.items():
                    archive.writestr(zipfile.ZipInfo(name), data)
            raw = output.getvalue()
        artifact = {**self.rows[1], "size_in_bytes": len(raw),
                    "digest": "sha256:" + ("0" * 64 if wrong_zip_hash else hashlib.sha256(raw).hexdigest())}

        def download(command, **kwargs):
            self.assertEqual(command, ["gh", "api", f"repos/{desktop.REPO}/actions/artifacts/87/zip"])
            kwargs["stdout"].write(raw)

        with patch.object(desktop.subprocess, "run", side_effect=download) as run:
            paths = desktop.download_appimage(artifact, VERSION, self.root, cache=cache)
            self.assertEqual(run.call_count, downloads)
            return paths

    def test_cache_hit_verifies_archive_and_extracts_into_a_clean_folder(self):
        cache = self.root / "appimage-87.zip"
        first, _ = self.stored(payload(), cache=cache)
        first.write_bytes(b"changed after acceptance")
        again, _ = self.stored(payload(), cache=cache, downloads=0)
        self.assertNotEqual(first.parent, again.parent)
        self.assertEqual(again.read_bytes(), ELF_IMAGE)
        cache.write_bytes(b"x" * cache.stat().st_size)
        self.stored(payload(), cache=cache)
        self.stored(payload(), cache=cache, downloads=0)
        with self.assertRaisesRegex(ValueError, "GitHub 摘要"):
            self.stored(payload(), cache=cache, wrong_zip_hash=True)
        self.stored(payload(), cache=cache, downloads=0)

    def test_cache_never_follows_a_link_or_retains_a_failed_candidate(self):
        target = self.root / "unrelated"
        target.write_bytes(b"untouched")
        cache = self.root / "appimage-87.zip"
        cache.symlink_to(target)
        self.stored(payload(), cache=cache)
        self.assertEqual(target.read_bytes(), b"untouched")
        self.assertFalse(cache.is_symlink())
        cache.unlink()
        with self.assertRaisesRegex(ValueError, "候选文件不符"):
            self.stored(payload("1.2.4"), cache=cache)
        self.assertFalse(cache.exists())

    def test_downloads_the_exact_immutable_artifact_and_restores_executable_bit(self):
        image, sha = self.stored(payload())
        self.assertEqual((image.name, sha.name), appimage_names(VERSION))
        self.assertEqual(image.read_bytes(), ELF_IMAGE)
        self.assertTrue(image.stat().st_mode & 0o111)

    def test_missing_files_wrong_version_unexpected_member_and_wrong_hash_are_rejected(self):
        image, sha = appimage_names(VERSION)
        for files, error in (
            ({image: ELF_IMAGE}, "候选文件不符"),
            (payload("1.2.4"), "候选文件不符"),
            ({**payload(), "../extra": b"unexpected"}, "候选文件不符"),
            ({**payload(), sha: checksum(b"different", image)}, "校验失败"),
            ({image: b"not appimage", sha: checksum(b"not appimage", image)}, "Type 2"),
        ):
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                self.stored(files)
        with self.assertRaisesRegex(ValueError, "GitHub 摘要"):
            self.stored(payload(), wrong_zip_hash=True)


class LiveChecks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.image, self.checksum = appimage_names(VERSION)
        (self.root / "latest.json").write_text(json.dumps({"version": VERSION}))
        names = {"latest.json.sig", "Sip-macos-arm64.dmg", "Sip-macos-x86_64.dmg",
                 f"Sip-{VERSION}-macos-arm64.dmg", f"Sip-{VERSION}-macos-x86_64.dmg"}
        names |= {f"Sip-{VERSION}-{suffix}{ext}" for suffix in DESKTOP_ARCHIVES.values()
                  for ext in ("", ".sha256")}
        for name in names:
            (self.root / name).write_bytes(b"fixture")

    def verify(self, *, require=False, corrupt_checksum=False):
        requests = {}

        def response(request, timeout):
            name = request.full_url.rsplit("/", 1)[-1]
            requests[name] = request.get_method()
            data = (self.root / name).read_bytes()
            result = io.BytesIO(b"wrong" if corrupt_checksum and name == self.checksum else data)
            result.status = 200
            result.getheader = lambda key: str(len(data))
            return result

        with patch("urllib.request.urlopen", side_effect=response):
            verify_live("app", "0", "joeseesun/sip", True, self.root, require_appimage=require)
        return requests

    def test_online_image_size_and_exact_checksum_bytes(self):
        for name, data in payload().items():
            (self.root / name).write_bytes(data if isinstance(data, bytes) else data.encode())
        requests = self.verify(require=True)
        self.assertEqual(requests[self.image], "HEAD")
        self.assertEqual(requests[self.checksum], "GET")
        with self.assertRaisesRegex(ValueError, "线上内容不符"):
            self.verify(require=True, corrupt_checksum=True)

    def test_legacy_drafts_remain_compatible_but_fresh_releases_cannot_omit_the_pair(self):
        self.assertNotIn(self.image, self.verify())
        with self.assertRaisesRegex(ValueError, "本机缺少"):
            self.verify(require=True)
        (self.root / self.image).write_bytes(ELF_IMAGE)
        with self.assertRaisesRegex(ValueError, "本机缺少"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
