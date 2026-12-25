#!/usr/bin/env python3
"""
[INPUT]: 临时安装包、模拟 GitHub 发行记录、版本提交和云端复制回执。
[OUTPUT]: 模拟修改目标提交时缺少标签导致的临时标签。验证预传清单隔离、同版刷新、冲突停止、续传及正式清单上传顺序。
[POS]: 在临时目录演练 ci_draft 与 release_transfer。所有外部调用都由替身接管。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import ci_draft as draft
import release_transfer as transfer

SOURCE, NEW, STAMP = ("a" * 40, "b" * 40, "c" * 40)
VERSION = "0.5.2"
TAG = "v" + VERSION
DATA = dict(source=SOURCE, candidate=VERSION + "+33", win="45", linux="56")
UPLOAD = f"https://uploads.github.com/repos/{transfer.REPO}/releases/90/assets"


class DraftTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        self.out = base / "out"
        self.out.mkdir()
        self.base = base
        self.row = None
        self.writes, self.transfers = [], []
        self.head = SOURCE
        self.tag = ""
        output = redirect_stdout(io.StringIO())
        output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)
        for module, key, value in [(draft, "BASE", base), (draft, "OUT", self.out),
                (transfer, "RECORDS", base / "records"), (transfer, "git", self.git),
                (draft, "github", self.github), (transfer, "github", self.github),
                (transfer, "write_release", self.write_release), (transfer, "dispatch", Mock(return_value="43")),
                (transfer, "wait_for_copy", self.copy), (transfer, "fill_prepared", self.fill),
                (transfer, "upload", self.upload), (subprocess, "run", Mock(side_effect=AssertionError)),
                (subprocess, "check_output", Mock(side_effect=AssertionError))]:
            obj = patch.object(module, key, value)
            obj.start()
            self.addCleanup(obj.stop)
        self.files = transfer.copies(VERSION) | {"notes.en.md", "notes.zh-TW.md", "notes.ja.md", "app.nshpkg"}
        for arch in transfer.MAC:
            for suffix in ("dmg", "tar.gz", "from-0.5.1.patch"):
                self.files.add(f"Sip-{VERSION}-macos-{arch}.{suffix}")
        for name in self.files | transfer.MANIFESTS | {"CHANGES.md", "RELEASE_NOTES.md", "app.nshpkg.map"}:
            (self.out / name).write_text(name)
        self.proof = self.sign()

    def sign(self):
        return dict(files={p.name: transfer.signature(p) for p in self.out.iterdir()},
                    win=["45", 1, 123], linux=["56", 2])

    def git(self, *args):
        if args[0] == "ls-remote":
            return self.tag
        return {("branch", "--show-current"): "main", ("rev-parse", "HEAD"): self.head,
                ("rev-parse", "HEAD^"): SOURCE, ("diff", "--name-only", SOURCE, "HEAD"): "nsh.json",
                ("show", "HEAD:nsh.json"): json.dumps(dict(version=VERSION, build=33))}[args]

    def github(self, path):
        if path.startswith("releases?"):
            return [self.row] if self.row else []
        return {"actions/runs/43": {"status": "completed"}, "releases/90": self.row,
                "git/ref/heads/main": {"object": {"sha": self.head}}}[path]

    def write_release(self, path, method, data):
        self.writes.append((method, data["draft"]))
        if method == "POST":
            self.assertIsNone(self.row)
            self.row = dict(id=90, author={"login": "joeseesun", "id": draft.OWNER_ID}, prerelease=False,
                            assets=[], html_url="mock", upload_url=UPLOAD + "{?name,label}")
        else:
            self.assertEqual(path, "releases/90")
        if method == "PATCH" and data.get("draft") and "target_commitish" in data and "tag_name" not in data:
            self.row["tag_name"] = "untagged-test"
        self.row.update(data)
        return self.row

    def fill(self, plan, paths):
        self.assertTrue(plan["prepared"])
        self.assertTrue(transfer.MANIFESTS.isdisjoint(p.name for p in paths))
        self.upload(TAG, paths)

    def upload(self, tag, paths):
        self.assertEqual(tag, TAG)
        self.assertTrue(self.row["draft"])
        for path in paths:
            size, digest = transfer.signature(path)
            self.row["assets"] = [f for f in self.row["assets"] if f["name"] != path.name]
            self.row["assets"].append(dict(name=path.name, state="uploaded", size=size, digest=digest, id=1))
            self.transfers.append(path.name)

    def copy(self, plan, job):
        self.assertEqual(job, "43")
        self.fill(plan, [self.out / name for name in plan["files"]])

    def test_stage_is_idempotent_and_holds_both_manifests(self):
        for _ in range(2):
            self.assertEqual(draft.stage(DATA, self.proof), 90)
            draft.check(DATA, self.proof, 90)
        self.assertEqual(self.writes, [("POST", True)])
        self.assertEqual(set(self.transfers), self.files)
        self.assertEqual(len(self.transfers), 18)
        self.assertTrue(self.row["draft"])
        self.assertEqual(self.row["target_commitish"], SOURCE)
        self.assertFalse((transfer.RECORDS / "90.json").exists())

    def test_next_commit_replaces_only_our_known_record(self):
        draft.stage(DATA, self.proof)
        self.head = NEW
        (self.out / "notes.en.md").write_text("new")
        data = dict(DATA, source=NEW)
        self.assertEqual(draft.stage(data, self.sign()), 90)
        self.assertEqual(self.row["target_commitish"], NEW)
        self.assertEqual(self.writes, [("POST", True), ("PATCH", True)])
        with self.assertRaises(ValueError):
            draft.check(DATA, self.proof, 90)

    def test_no_touching_user_drafts_or_existing_tags(self):
        self.row = dict(id=91, tag_name=TAG)
        with self.assertRaises(ValueError):
            draft.stage(DATA, self.proof)
        self.row, self.tag = None, STAMP
        with self.assertRaises(ValueError):
            draft.stage(DATA, self.proof)
        self.assertEqual(self.writes, [])

    def test_changed_metadata_and_contents_are_not_clobbered(self):
        draft.stage(DATA, self.proof)
        for key, value in {"name": "edited", "body": "x", "draft": False, "target_commitish": NEW,
                           "author": {"login": "joeseesun", "id": 2}, "assets": self.row["assets"][1:]}.items():
            with patch.dict(self.row, {key: value}), self.assertRaises(ValueError):
                draft.stage(DATA, self.proof)
        for key, value in {"state": "starter", "digest": "unknown", "name": "latest.json"}.items():
            with patch.dict(self.row["assets"][0], {key: value}), self.assertRaises(ValueError):
                draft.stage(DATA, self.proof)
        self.assertEqual(self.writes, [("POST", True)])

    def test_copy_failure_keeps_partial_record_but_cannot_promote(self):
        with patch.object(transfer, "wait_for_copy", side_effect=ValueError), self.assertRaises(ValueError):
            draft.stage(DATA, self.proof)
        with self.assertRaises(ValueError):
            draft.check(DATA, self.proof, 90)
        draft.stage(DATA, self.proof)
        draft.check(DATA, self.proof, 90)
        self.assertTrue(self.row["draft"])

    def test_targeted_upload_blocks_changed_asset_and_unknown_endpoint(self):
        draft.stage(DATA, self.proof)
        plan = draft.check(DATA, self.proof, 90)
        path = self.out / "notes.en.md"
        transfer.put_prepared(plan, path)
        path.write_text("different")
        with self.assertRaises(ValueError):
            transfer.put_prepared(plan, path)
        with patch.dict(self.row, upload_url="https://example.invalid"), self.assertRaises(ValueError):
            transfer.put_prepared(plan, path)
        with self.assertRaises(ValueError):
            transfer.put_prepared(plan, self.out / "latest.json")
        subprocess.run.assert_not_called()
        subprocess.check_output.assert_not_called()

    def test_replacement_uses_numeric_asset_and_release_ids(self):
        draft.stage(DATA, self.proof)
        plan = draft.check(DATA, self.proof, 90)
        path = self.out / "notes.en.md"
        plan["previous"] = {path.name: transfer.signature(path)}
        path.write_text("different")
        size, digest = transfer.signature(path)
        answer = json.dumps(dict(name=path.name, size=size, digest=digest, state="uploaded"))
        with patch.object(subprocess, "run") as delete, \
                patch.object(subprocess, "check_output", return_value=answer) as post:
            transfer.put_prepared(plan, path)
            self.assertEqual(delete.call_args.args[0][-1], "repos/joeseesun/sip/releases/assets/1")
            self.assertIn(UPLOAD + "?name=notes.en.md", post.call_args.args[0])

    def test_only_approved_promotion_stamps_and_sends_manifests_last(self):
        draft.stage(DATA, self.proof)
        (self.base / "candidate.json").write_text(json.dumps(dict(proof=self.proof, dispatch=DATA, draft_id=90)))
        names = sorted(self.files | transfer.MANIFESTS)
        args = [TAG, "33", SOURCE, STAMP, str(self.out / "RELEASE_NOTES.md"), *[str(self.out / n) for n in names]]
        with self.assertRaises(ValueError):
            draft.promote(*args)
        self.head = STAMP
        with self.assertRaises(ValueError):
            draft.promote(*args[:-1])
        draft.promote(*args)
        self.assertEqual(self.writes, [("POST", True), ("PATCH", True), ("PATCH", False)])
        self.assertEqual(self.row["target_commitish"], STAMP)
        self.assertEqual(self.row["tag_name"], TAG)
        self.assertEqual(set(self.transfers[-2:]), transfer.MANIFESTS)
        self.assertEqual(len(self.transfers), 20)
        self.assertTrue((transfer.RECORDS / "90.json").is_file())


if __name__ == "__main__":
    unittest.main()
