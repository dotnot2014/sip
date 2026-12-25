"""
[INPUT]: 本地 README 和模拟的 GitHub Release。
[OUTPUT]: 验证双架构 Homebrew 更新。用真实 README 标记验证完整版与 OTA 的 AppImage 选择、下载页校验及原有同步边界。
[POS]: 发版后同步脚本的离线回归测试。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import hashlib
import io
import json
import tempfile

from release_api import appimage_names, verify_live
import runpy
import subprocess
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch

sync = runpy.run_path(str(Path(__file__).with_name("sync-release.py")))
metadata = sync["metadata"]
readme = sync["readme"]
current_release = sync["current_release"]
source = (sync["ROOT"]/"README.md").read_text()


def fixture(ota=False):
    files = ["latest.json","latest.json.sig",f"ai.qiaomu.sip-{22 if ota else 21}.nshpkg"]
    if not ota:
        files.append("Sip-1.2.3-macos-aarch64.tar.gz")
        for arch in ["arm64","x86_64"]:
            files.extend([f"Sip-1.2.3-macos-{arch}.dmg",f"Sip-macos-{arch}.dmg"])
    return dict(tag_name="v1.2.3-ota.22" if ota else "v1.2.3",draft=False,prerelease=False,
                published_at="2026-12-15T00:00:00Z",
                assets=[dict(name=n,state="uploaded",digest="sha256:"+"a"*64,size=18000000) for n in files])


IMAGE, CHECKSUM = appimage_names("1.2.3")
APPIMAGE_SHA = "b" * 64
MARKERS = "<!-- sip:appimage -->\n\n<!-- /sip:appimage -->"


def with_appimage(release, sha=APPIMAGE_SHA):
    line = f"{sha}  {IMAGE}\n".encode()
    release["assets"].extend([
        dict(name=IMAGE, state="uploaded", digest="sha256:" + sha, size=42000000),
        dict(name=CHECKSUM, state="uploaded", digest="sha256:" + hashlib.sha256(line).hexdigest(), size=len(line)),
    ])
    return release


class SyncTests(unittest.TestCase):
    def test_github_transient_read_recovers(self):
        errors = [subprocess.CalledProcessError(1, "gh", stderr=msg)
                  for msg in (b'Get "https://api.github.com/repos/joeseesun/sip/releases/latest": EOF',
                              b"gh: Bad Gateway (HTTP 502)")]
        with patch("subprocess.check_output", side_effect=errors + [b'{"tag_name":"v1.2.3"}']) as get, \
                patch("time.sleep") as wait:
            self.assertEqual(sync["github"]("releases/latest")["tag_name"], "v1.2.3")
        self.assertEqual(wait.call_args_list, [call(1), call(2)])
        self.assertEqual(get.call_count, 3)
        self.assertEqual(get.call_args.args[0], ("gh", "api", "repos/joeseesun/sip/releases/latest"))

    def test_github_timeout_has_a_limit(self):
        with patch("subprocess.check_output", side_effect=subprocess.TimeoutExpired("gh", 30)) as get, \
                patch("time.sleep") as wait, self.assertRaises(subprocess.TimeoutExpired):
            sync["github"]("readme")
        self.assertEqual(wait.call_args_list, [call(1), call(2), call(4)])
        self.assertEqual(get.call_count, 4)
        self.assertEqual(get.call_args.kwargs["timeout"], 30)

    def test_github_rejects_forbidden_and_invalid_response_without_retry(self):
        forbidden = subprocess.CalledProcessError(1, "gh", stderr=b"gh: Forbidden (HTTP 403)")
        for result, error in [(forbidden, subprocess.CalledProcessError), (b"{", json.JSONDecodeError)]:
            with self.subTest(error=error), patch("subprocess.check_output", side_effect=[result]), \
                    patch("time.sleep") as wait, self.assertRaises(error):
                sync["github"]("readme")
            wait.assert_not_called()

    def test_wait_for_uploaded_archives_and_checksums(self):
        partial, full = fixture(), fixture()
        for suffix in ("linux-x86_64.tar.gz", "windows-x86_64.zip"):
            for ext in ("", ".sha256"):
                file = dict(full["assets"][0], name="Sip-1.2.3-" + suffix + ext)
                full["assets"].append(file)
                partial["assets"].append(dict(file))
        partial["assets"][-1]["state"] = "new"
        api = Mock(side_effect=[fixture(), partial, full])
        with patch.dict(current_release.__globals__, github=api), patch("time.sleep") as wait:
            self.assertIs(current_release("v1.2.3", True), full)
            self.assertEqual(wait.call_count, 2)

    def test_wait_stops_for_newer_release_or_timeout(self):
        api = Mock(side_effect=[fixture(), fixture(True), fixture()])
        with patch.dict(current_release.__globals__, github=api), patch("time.sleep"):
            with self.assertRaisesRegex(ValueError, "当前正式版"):
                current_release("v1.2.3", True)
            with patch("time.monotonic", side_effect=[0, 75 * 60]):
                with self.assertRaisesRegex(ValueError, "超时"):
                    current_release("v1.2.3", True)

    def test_normal_sync_and_ota_do_not_wait(self):
        api = Mock(side_effect=[fixture(), fixture(True)])
        with patch.dict(current_release.__globals__, github=api), patch("time.sleep") as wait:
            self.assertEqual(current_release("v1.2.3"), fixture())
            self.assertEqual(current_release("v1.2.3-ota.22", True), fixture(True))
            wait.assert_not_called()

    def test_app(self):
        d = metadata(fixture(),fixture(),False)
        result = readme(source,d)
        self.assertEqual(result.count("/download/v1.2.3/"),6)
        self.assertEqual(readme(result,d),result)
        self.assertEqual(d["dmgSize"],"18.0 MB")

    def test_ota(self):
        d = metadata(fixture(True),fixture(),False)
        result = readme(source,d)
        self.assertEqual((d["installerBuild"],d["build"]),(21,22))
        self.assertIn("tag/v1.2.3-ota.22", result)
        self.assertEqual(result.count("/download/v1.2.3/"),6)
        self.assertNotIn("/download/v1.2.3-ota",result)

    def test_desktop_archives(self):
        full = fixture()
        for suffix in ("linux-x86_64.tar.gz", "windows-x86_64.zip"):
            full["assets"].append(dict(full["assets"][0],name="Sip-1.2.3-"+suffix))
        for current in (full,fixture(True)):
            data = metadata(current,full,False)
            self.assertEqual(data["linuxSha"], "a"*64)
            self.assertEqual(data["winSize"], "18.0 MB")
        self.assertNotIn("linuxSha",metadata(fixture(),fixture(),False))
        full["assets"][-1]["digest"] = ""
        with self.assertRaises(ValueError):
            metadata(full,full,False)

    def test_appimage_is_optional_and_added_to_readme_with_versioned_links(self):
        old = metadata(fixture(), fixture(), False)
        self.assertNotIn("appImageAsset", old)
        text = source
        self.assertEqual(readme(readme(text, old), old), readme(text, old))

        full = with_appimage(fixture())
        data = metadata(full, full, False)
        self.assertEqual(data["appImageAsset"], IMAGE)
        self.assertEqual(data["appImageSha"], APPIMAGE_SHA)
        self.assertEqual(data["appImageSize"], "42.0 MB")
        result = readme(text, data)
        url = sync["BASE"] + "/download/v1.2.3/" + IMAGE
        self.assertIn(f"]({url})", result)
        self.assertIn(f"]({url}.sha256)", result)
        self.assertEqual(readme(result, data), result)
        self.assertNotIn(IMAGE, readme(result, old))

    def test_appimage_needs_one_download_section_in_the_repository(self):
        self.assertEqual(source.count("<!-- sip:appimage -->"), 1)
        self.assertEqual(source.count("<!-- /sip:appimage -->"), 1)
        full = with_appimage(fixture())
        data = metadata(full, full, False)
        with self.assertRaisesRegex(ValueError, "README 标记数量异常"):
            readme(source + "\n" + MARKERS, data)
        with self.assertRaisesRegex(ValueError, "README 标记数量异常"):
            readme(source.replace("<!-- sip:appimage -->", ""), data)

    def test_ota_uses_only_the_appimage_from_its_public_full_release(self):
        current = with_appimage(fixture(True), sha="c" * 64)
        full = with_appimage(fixture())
        data = metadata(current, full, False)
        self.assertEqual(data["appImageSha"], APPIMAGE_SHA)
        result = readme(source, data)
        self.assertIn(f"/download/v1.2.3/{IMAGE}", result)
        self.assertNotIn(f"/download/{current['tag_name']}/{IMAGE}", result)

        self.assertNotIn("appImageAsset", metadata(current, fixture(), False))
        for flag in ("draft", "prerelease"):
            with self.subTest(flag=flag), self.assertRaisesRegex(ValueError, "只同步公开正式版"):
                metadata(current, {**full, flag: True}, False)

    def test_incomplete_or_wrong_checksum_does_not_expose_any_appimage_field(self):
        incomplete = [
            [{"name": IMAGE}, None],
            [None, {"name": CHECKSUM}],
            [{"name": IMAGE}, {"state": "starter"}],
            [{"name": IMAGE}, {"digest": "sha256:" + "e" * 64}],
            [{"name": "Sip-1.2.4-linux-x86_64.AppImage"}, {"name": CHECKSUM}],
        ]
        for image, checksum in incomplete:
            with self.subTest(image=image, checksum=checksum):
                full = with_appimage(fixture())
                pair = [dict(asset, **changes) for asset, changes in zip(full["assets"][-2:], (image, checksum))
                        if changes is not None]
                full["assets"][-2:] = pair
                data = metadata(full, full, False)
                self.assertTrue({"appImageAsset", "appImageSha", "appImageSize"}.isdisjoint(data))
                self.assertNotIn(IMAGE, readme(source, data))

    def test_incomplete_appimage_does_not_block_local_verification_of_legacy_files(self):
        full = fixture()
        raw = b"synthetic installer"
        sha = "sha256:" + hashlib.sha256(raw).hexdigest()
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for asset in full["assets"]:
                (root / asset["name"]).write_bytes(raw)
                asset["digest"] = sha
            full["assets"].append(dict(name=IMAGE, state="uploaded", digest=None, size=42000000))
            with patch.dict(metadata.__globals__, OUT=root):
                self.assertNotIn("appImageAsset", metadata(full, full))

    def test_live_waits_for_the_appimage_sha_on_both_download_pages(self):
        full = with_appimage(fixture())
        data = metadata(full, full, False)
        live = sync["live"]
        tag = sync["BASE"] + "/tag/" + data["tag"]

        def page(*args):
            path = args[-1].removeprefix(sync["WEB"])
            if path in ("/", "/en/", "/llms.txt"):
                return tag + '"'
            if path == "/en/download/" and wait.call_count == 0:
                return data["dmgSha256"]
            return data["dmgSha256"] + " " + data["appImageSha"]

        with patch.dict(live.__globals__, run=page), patch("time.sleep") as wait:
            live(data)
            wait.assert_called_once_with(3)

    def test_live_without_appimage_waits_for_stale_download_link_to_disappear(self):
        data = metadata(fixture(), fixture(), False)
        live = sync["live"]
        tag = sync["BASE"] + "/tag/" + data["tag"]
        stale = sync["BASE"] + "/download/v1.2.3/" + IMAGE

        def page(*args):
            path = args[-1].removeprefix(sync["WEB"])
            if path in ("/", "/en/", "/llms.txt"):
                return tag + '"'
            return data["dmgSha256"] + (" " + stale if wait.call_count == 0 else "")

        with patch.dict(live.__globals__, run=page), patch("time.sleep") as wait:
            live(data)
            wait.assert_called_once_with(3)

    def test_missing_signature(self):
        r = fixture(True)
        del r["assets"][1]
        with self.assertRaises(KeyError):
            metadata(r,fixture(),False)

    def test_wrong_installer(self):
        r = fixture()
        r["assets"][-1]["digest"] = "sha256:"+"b"*64
        with self.assertRaises(ValueError):
            metadata(r,r,False)

    def test_missing_marker(self):
        with self.assertRaises(ValueError):
            readme(source.replace("sip:version","other"),metadata(fixture(),fixture(),False))

    def test_ensure_site_deps_skips_npm_ci_when_lockfile_matches(self):
        ensure = sync["ensure_site_deps"]
        with tempfile.TemporaryDirectory() as temp:
            site = Path(temp)
            (site / "package-lock.json").write_bytes(b'{"lockfileVersion":3}')
            fake_run = Mock(side_effect=lambda *args, **kwargs: (site / "node_modules").mkdir(exist_ok=True))
            with patch.dict(ensure.__globals__, run=fake_run):
                self.assertTrue(ensure(site))
                fake_run.assert_called_once_with("npm", "ci", "--no-audit", "--no-fund", cwd=site)
                fake_run.reset_mock()
                self.assertFalse(ensure(site))
                fake_run.assert_not_called()
                (site / "package-lock.json").write_bytes(b'{"lockfileVersion":4}')
                self.assertTrue(ensure(site))
                fake_run.assert_called_once()


class TapChecks(unittest.TestCase):
    data = dict(version="1.2.3", tag="v1.2.3", dmgSha256="a" * 64, intelSha="b" * 64)

    def test_both_release_checksums_are_required(self):
        body = f'version "1.2.3"\nsha256 arm:   "{"a" * 64}",\n       intel: "{"b" * 64}"'
        with patch.object(subprocess, "check_output", return_value=body.encode()):
            self.assertTrue(sync["cask_matches"](self.data))
            self.assertFalse(sync["cask_matches"](dict(self.data, intelSha="c"*64)))
            self.assertFalse(sync["cask_matches"](dict(self.data, dmgSha256="d"*64)))
            self.assertFalse(sync["cask_matches"](dict(self.data, version="1.2.4")))

    def test_read_only_never_dispatches(self):
        fn = sync["sync_cask"]
        run = Mock()
        with patch.dict(fn.__globals__, cask_matches=Mock(return_value=False), run=run):
            with self.assertRaises(ValueError):
                fn(self.data, True)
            with self.assertRaises(ValueError):
                fn(dict(self.data, tag="v1.2.3-ota.22"), False)
        run.assert_not_called()

    def test_dispatch_only_sip_and_recheck(self):
        fn = sync["sync_cask"]
        repo = sync["TAP"]
        run = Mock(return_value=f"https://github.com/{repo}/actions/runs/123")
        matches = Mock(side_effect=[False, True])
        task = dict(id=123, head_branch="main", event="workflow_dispatch",
                    path=".github/workflows/sync-casks.yml", head_repository={"full_name": repo},
                    status="completed", conclusion="success")
        with patch.dict(fn.__globals__, github=Mock(return_value=dict(tag_name="v1.2.3")),
                        cask_matches=matches, run=run), \
                patch.object(subprocess, "check_output", return_value=json.dumps(task).encode()):
            fn(self.data, False)
        run.assert_called_once_with("gh", "workflow", "run", "sync-casks.yml",
                                    "--repo", repo, "--ref", "main", "-f", "app=sip")
        self.assertEqual(matches.call_count, 2)


class LiveChecks(unittest.TestCase):
    def test_manifest_bytes_and_content_length_required(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            url = "https://github.com/joeseesun/sip/releases/download/beta/demo.nshpkg"
            raw = json.dumps(dict(version="1.2.3", package=dict(url=url, size=3))).encode()
            (root/"latest.json").write_bytes(raw)
            (root/"latest.json.sig").write_bytes(b"sig")
            (root/"demo.nshpkg").write_bytes(b"pkg")

            def response(request, timeout):
                body = {"latest.json": raw, "latest.json.sig": sig}.get(request.full_url.split("/")[-1], b"")
                stream = io.BytesIO(body)
                stream.status = 200
                stream.getheader = lambda key: length
                return stream

            for sig, length, error in ((b"sig", "3", None), (b"bad", "3", "线上内容"),
                                       (b"sig", None, "线上大小"), (b"sig", "2", "线上大小")):
                with self.subTest(sig=sig, length=length), patch("urllib.request.urlopen", side_effect=response):
                    if error:
                        with self.assertRaisesRegex(ValueError, error):
                            verify_live("ota", "1", "joeseesun/sip", "", root)
                    else:
                        verify_live("ota", "1", "joeseesun/sip", "", root)


if __name__ == "__main__":
    unittest.main()
