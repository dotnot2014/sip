"""
[INPUT]: 独立目录、模拟的 Rust 工具链、GitHub 任务和 Apple 工具、NSH 编译记录、微型安装包和 macOS 签名工具。
[OUTPUT]: 核对 NSH 的精确版本。隔离不同候选版本的原生程序。核查 macOS 符号工具的动态库路径。验证 NSH 首次解析和热缓存的版本一致。用 Bash 验证制镜、签名和公证失败立即停止。核验麦克风权限与本地化、缓存、临时下载隔离、版本、源码提交和跨进程续跑。
[POS]: 与 test-sync-release.py 分别覆盖公开之前和之后的发布流程。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import hashlib
import io
import json
import os
import plistlib
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import Mock, patch

import desktop_release as desktop
import macos_sign as signing
import notarized_cache as notarized

SOURCE = "a" * 40
CANDIDATE = "1.2.4+13"
BASE = dict(id="ai.qiaomu.sip", version="1.2.3", build=12)
CACHE = runpy.run_path(str(Path(__file__).with_name("check-build-cache.py")))


class NativeCacheTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(tmp.name)
        self.records = Path(".nsh/rust-describe/.built")
        self.records.mkdir(parents=True)
        self.env = patch.dict(os.environ, RUNNER_TEMP=tmp.name, GITHUB_STEP_SUMMARY="summary",
                              NATIVE_CACHE_HIT="true", NATIVE_CHECK="key", CACHE_HIT="")
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_nsh_seeds_both_workspaces_without_resetting_valid_locks(self):
        source = Path("ext/sip-native/Cargo.lock")
        source.parent.mkdir(parents=True)
        core = '[[package]]\nname = "nsh-core"\nversion = "0.10.1"\n'
        source.write_text(core)
        runner = Path(".nsh/rust/Cargo.lock")
        describe = self.records.parent / "Cargo.lock"
        describe.write_text(core + core.replace("0.10.1", "0.11.0"))
        CACHE["main"]("seed")
        self.assertEqual(describe.read_text(), core)
        self.assertEqual(runner.read_text(), core)
        warm = core + '[[package]]\nname = "nsh-icon"\nversion = "0.2.5"\n'
        runner.write_text(warm)
        describe.write_text(core.replace("0.10.1", "0.11.0"))
        CACHE["main"]("seed")
        self.assertEqual(runner.read_text(), warm)
        self.assertEqual(describe.read_text(), core)
        for invalid in ["", core + core.replace("0.10.1", "0.11.0")]:
            source.write_text(invalid)
            with self.assertRaisesRegex(ValueError, "nsh-core"):
                CACHE["main"]("seed")
            self.assertEqual(runner.read_text(), warm)

    def program(self, profile):
        path = Path("target", profile, f"nsh-app-{profile}").resolve()
        path.parent.mkdir(parents=True)
        path.write_bytes(b"verified")
        info = dict(binary=str(path), hash=hashlib.sha256(path.read_bytes()).hexdigest())
        (self.records/f"build-profile-{profile}.json").write_text(json.dumps(info))
        return path

    def test_complete_program_cache_needs_no_rlibs(self):
        for profile in ("runner", "describe"):
            self.program(profile)
        for phase in ("before", "after"):
            CACHE["main"](phase, "package")
        self.assertIn("2 个与恢复时", Path("summary").read_text(encoding="utf-8"))

    def test_incomplete_and_modified_programs_cannot_claim_a_hit(self):
        binary = self.program("runner")
        with self.assertRaisesRegex(ValueError, "不完整"):
            CACHE["main"]("before", "package")
        self.program("describe")
        binary.write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError, "记录不符"):
            CACHE["main"]("before", "package")

    def test_build_number_is_metadata_but_native_sources_invalidate(self):
        def key(sources, **config):
            Path("nsh.json").write_text(json.dumps({**BASE, **config}))
            with patch.object(subprocess, "check_output", side_effect=[sources, b"toolchain"]):
                return CACHE["native_key"]()
        os.environ["SIP_CANDIDATE"] = ""
        initial = key(b"source")
        self.assertEqual(initial, key(b"source", build=31))
        self.assertNotEqual(initial, key(b"source", version="2.0.1"))
        # Windows 在改写清单前取键，Linux 在改写后取键。
        os.environ["SIP_CANDIDATE"] = CANDIDATE
        candidate = key(b"source")
        self.assertNotEqual(initial, candidate)
        self.assertEqual(candidate, key(b"source", version="1.2.4", build=13))
        os.environ["SIP_CANDIDATE"] = ""
        self.assertNotEqual(initial, key(b"new source"))
        self.assertNotEqual(initial, key(b"source", rust=["other"]))

    def test_native_key_scopes_ext_to_native_and_subcast_core(self):
        Path("nsh.json").write_text(json.dumps(BASE))
        with patch.object(subprocess, "check_output", side_effect=[b"source", b"toolchain"]) as mock_out:
            CACHE["native_key"]()
        ls_tree_cmd = mock_out.call_args_list[0].args[0]
        self.assertIn("ext/sip-native", ls_tree_cmd)
        self.assertIn("ext/subcast-core", ls_tree_cmd)
        self.assertNotIn("ext", ls_tree_cmd)


def run_info(platform="win", **changes):
    fields = dict(id=51, run_attempt=1, head_sha=SOURCE, head_branch="main", event="workflow_dispatch",
                  head_repository=dict(full_name=desktop.REPO), status="completed", conclusion="success",
                  path=".github/workflows/" + desktop.WORKFLOWS[platform], html_url="https://example.test/51")
    return {**fields, **changes}


def archive(folder, platform, version="1.2.4"):
    folder.mkdir(exist_ok=True)
    name = "Sip-1.2.4-" + desktop.DESKTOP_ARCHIVES[platform]
    meta = json.dumps(dict(id="ai.qiaomu.sip", version=version)).encode()
    if platform == "win":
        with zipfile.ZipFile(folder/name, "w") as output:
            output.writestr("Sip/nsh/app.json", meta)
            output.writestr("Sip/Sip.exe", b"program")
    else:
        with tarfile.open(folder/name, "w:gz") as output:
            for file, data in [("Sip/nsh/app.json", meta), ("Sip/Sip", b"program")]:
                member = tarfile.TarInfo(file)
                member.mode = 0o755
                member.size = len(data)
                output.addfile(member, io.BytesIO(data))
    sha = hashlib.sha256((folder/name).read_bytes()).hexdigest()
    (folder/(name+".sha256")).write_text(f"{sha}  {name}\n")


class CandidateTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.root = Path(directory.name)
        self.addCleanup(directory.cleanup)
        root = patch.object(desktop, "ROOT", self.root)
        root.start()
        self.addCleanup(root.stop)
        (self.root/".nsh").mkdir()
        self.config = self.root/"nsh.json"
        self.config.write_text(desktop.versioned(BASE, "1.2.4", 13))

    def test_stage_matches_mac_and_rejects_other_versions(self):
        with patch.object(desktop, "git", return_value=json.dumps(BASE)), patch.dict(os.environ, RELEASE_TAG=""):
            desktop.stage(CANDIDATE)
            self.assertEqual(self.config.read_text(), desktop.versioned(BASE, "1.2.4", 13))
            self.assertEqual(json.loads(desktop.target("1.2.3+12")), BASE)
            for bad in ("1.2.4+12", "1.2.3+13", "1.2.4", "1.2.4+13/other"):
                with self.subTest(bad=bad), self.assertRaises(ValueError):
                    desktop.stage(bad)
        with patch.dict(os.environ, RELEASE_TAG="v1.2.3"), self.assertRaises(ValueError):
            desktop.stage(CANDIDATE)

    def test_source_changed_before_dispatch(self):
        for head, dirty, remote in (("other", "", SOURCE), (SOURCE, " M App.tsx", SOURCE),
                                    (SOURCE, "", "other")):
            with patch.object(desktop, "git", side_effect=[head, json.dumps(BASE), dirty]), \
                    patch.object(desktop, "github", return_value={"object": {"sha": remote}}), \
                    patch.object(desktop, "start") as start, self.assertRaises(ValueError):
                desktop.run("start", SOURCE, CANDIDATE)
            start.assert_not_called()

    def test_prepare_rejects_local_configuration_before_writing(self):
        self.config.write_text(json.dumps(dict(BASE, id="local.test")))
        with patch.object(desktop, "git", side_effect=[SOURCE, json.dumps(BASE), " M nsh.json"]), \
                self.assertRaises(ValueError):
            desktop.run("prepare", SOURCE, CANDIDATE)
        self.assertEqual(json.loads(self.config.read_text())["id"], "local.test")

    def test_run_must_come_from_expected_workflow_and_commit(self):
        for change in (dict(id=52), dict(event="release"), dict(head_branch="feature"),
                       dict(head_sha="old"), dict(path=".github/workflows/other.yml"),
                       dict(head_repository={"full_name": "fork/sip"})):
            with self.subTest(change=change), patch.object(desktop, "github", return_value=run_info(**change)), \
                    self.assertRaises(ValueError):
                desktop.check_run("win", SOURCE, "51")

    def test_dispatch_without_tag_and_resume(self):
        api = Mock(side_effect=[run_info(status="in_progress", conclusion=None), run_info(),
                                dict(artifacts=[dict(name="Sip-win-1.2.4+13", expired=False)])])
        with patch.object(desktop, "github", api), patch("subprocess.check_output",
                return_value="https://github.com/joeseesun/sip/actions/runs/51\n") as dispatch:
            for _ in range(3):
                desktop.start("win", SOURCE, CANDIDATE)
        dispatch.assert_called_once()
        self.assertIn("release_tag=", dispatch.call_args.args[0])
        self.assertIn("candidate=" + CANDIDATE, dispatch.call_args.args[0])

    def test_failed_or_expired_run_is_not_reused(self):
        record = desktop.receipt(SOURCE, CANDIDATE, "win")
        record.parent.mkdir(parents=True)
        for replies in ([run_info(conclusion="failure")], [run_info(), dict(artifacts=[])]):
            record.write_text("51")
            with patch.object(desktop, "github", side_effect=replies), patch("subprocess.check_output",
                    return_value="https://github.com/joeseesun/sip/actions/runs/52") as dispatch:
                desktop.start("win", SOURCE, CANDIDATE)
                dispatch.assert_called_once()
                self.assertEqual(record.read_text().strip(), "52")

    def test_failure_stops_before_downloading_even_if_other_runner_is_busy(self):
        for platform in desktop.WORKFLOWS:
            path = desktop.receipt(SOURCE, CANDIDATE, platform)
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text("51")
        rows = [run_info(status="in_progress", conclusion=None), run_info("linux", conclusion="failure")]
        with patch.object(desktop, "preflight"), patch.object(desktop, "github", side_effect=rows), \
                patch("time.sleep") as sleep, patch.object(desktop, "collect") as collect, \
                self.assertRaises(ValueError):
            desktop.run("collect", SOURCE, CANDIDATE)
        sleep.assert_not_called()
        collect.assert_not_called()

    def early_windows(self, result, asset_id=87):
        for platform in desktop.WORKFLOWS:
            path = desktop.receipt(SOURCE, CANDIDATE, platform)
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text("51")
        output = self.root/".nsh/release-out"
        current = run_info(status="in_progress", conclusion=None)
        rows = [current, run_info("linux"), result]

        def receive(key, run_id, candidate, dest):
            folder = dest/(key + "-" + next(index))
            archive(folder, key)
            return desktop.verify(folder, key, "1.2.4")

        def linux(source, candidate, task, dest):
            return receive("linux", task[0], candidate, dest)

        index = iter(str(i) for i in range(4))
        with patch.object(desktop, "preflight"), patch.object(desktop, "check_run", side_effect=rows), \
                patch.object(desktop, "checked_linux_candidate", side_effect=linux), \
                patch.object(desktop, "windows_artifact", side_effect=[87, asset_id]), \
                patch("time.sleep", side_effect=lambda _: self.assertFalse(output.exists())), \
                patch.object(desktop, "collect", side_effect=receive) as download:
            desktop.run("collect", SOURCE, CANDIDATE)
            self.assertEqual(len(list(output.iterdir())), 4)
            return sum(call.args[0] == "win" for call in download.call_args_list)

    def test_early_download_waits_for_success_and_runs_once(self):
        self.assertEqual(self.early_windows(run_info()), 1)

    def test_rerun_discards_early_download(self):
        self.assertEqual(self.early_windows(run_info(run_attempt=2)), 2)

    def test_changed_early_artifact_stops_release(self):
        with self.assertRaisesRegex(ValueError, "临时包已被替换"):
            self.early_windows(run_info(), asset_id=88)
        self.assertFalse((self.root/".nsh/release-out").exists())

    def test_failed_check_never_promotes_early_download(self):
        with self.assertRaisesRegex(ValueError, "桌面构建失败"):
            self.early_windows(run_info(conclusion="failure"))
        self.assertFalse((self.root/".nsh/release-out").exists())
        self.assertFalse(list(self.root.glob(".nsh/desktop-runs/*/*/win-*")))

    def test_artifact_must_belong_to_requested_run(self):
        artifact = dict(name="Sip-win-" + CANDIDATE, expired=False, id=9,
                        workflow_run=dict(id=51, head_sha=SOURCE, head_branch="main"))
        with patch.object(desktop, "github", return_value={"artifacts": [artifact]}):
            self.assertEqual(desktop.windows_artifact(SOURCE, CANDIDATE, "51"), 9)
            with self.assertRaisesRegex(ValueError, "来源不符"):
                desktop.windows_artifact(SOURCE, CANDIDATE, "52")

    def test_archive_checksum_contents_and_unexpected_file(self):
        for platform in desktop.WORKFLOWS:
            folder = self.root/platform
            archive(folder, platform, "1.2.3")
            with self.assertRaises(ValueError):
                desktop.verify(folder, platform, "1.2.4")
            archive(folder, platform)
            _, checksum = desktop.verify(folder, platform, "1.2.4")
            checksum.write_text("bad")
            with self.assertRaises(ValueError):
                desktop.verify(folder, platform, "1.2.4")
            archive(folder, platform)
            (folder/"latest.json").touch()
            with self.assertRaises(ValueError):
                desktop.verify(folder, platform, "1.2.4")

    def test_interrupted_download_retries_in_clean_directory(self):
        attempts = []

        def download(command, **kwargs):
            folder = Path(command[-1])
            self.assertIn("Sip-win-" + CANDIDATE, command)
            self.assertEqual(list(folder.iterdir()), [])
            attempts.append(folder)
            if len(attempts) == 1:
                (folder/"partial").touch()
                raise subprocess.CalledProcessError(1, command, stderr=b"unexpected EOF")
            archive(folder, "win")

        with patch("subprocess.run", side_effect=download), patch("time.sleep") as sleep:
            desktop.collect("win", "51", CANDIDATE, self.root)
        sleep.assert_called_once_with(1)
        self.assertEqual(len(set(attempts)), 2)

    def test_both_packages_or_neither(self):
        def receive(key, run_id, candidate, dest):
            archive(dest/key, key)
            if broken and key == "linux":
                raise ValueError("Linux failed")
            return desktop.verify(dest/key, key, "1.2.4")
        def linux(source, candidate, task, dest):
            paths = receive("linux", task[0], candidate, dest)
            extra = tuple(dest/name for name in desktop.appimage_names("1.2.4"))
            for path in extra:
                path.write_text(path.name)
            return (*paths, *extra)

        output = self.root/".nsh/release-out"
        with patch.object(desktop, "wait_for_builds", return_value=[("win", ("51", 1)), ("linux", ("52", 1))]), \
                patch.object(desktop, "checked_linux_candidate", side_effect=linux), \
                patch.object(desktop, "preflight"), patch.object(desktop, "collect", side_effect=receive):
            broken = True
            with self.assertRaises(ValueError):
                desktop.run("collect", SOURCE, CANDIDATE)
            self.assertFalse(output.exists())
            broken = False
            desktop.run("collect", SOURCE, CANDIDATE)
            self.assertEqual(len(list(output.iterdir())), 6)
            self.assertTrue(all((output / name).is_file() for name in desktop.appimage_names("1.2.4")))

    def test_preparation_preserves_source_configuration(self):
        self.config.write_text(json.dumps(BASE))
        with patch.object(desktop, "git", side_effect=[SOURCE, json.dumps(BASE), "", ""]), \
                patch.object(desktop, "github", return_value={"object": {"sha": SOURCE}}), \
                patch.object(desktop, "start") as start:
            desktop.run("start", SOURCE, CANDIDATE, "--prepare")
        self.assertEqual(start.call_count, 2)
        self.assertEqual(json.loads(self.config.read_text()), BASE)

    def test_offline_copy_is_bound_to_verified_task_attempt(self):
        def receive(platform, run_id, candidate, dest):
            archive(dest/platform, platform)
            return desktop.verify(dest/platform, platform, "1.2.4")
        def get(attempt):
            return desktop.checked_candidate("win", SOURCE, CANDIDATE, ("51", attempt), self.root)
        with patch.object(desktop, "collect", side_effect=receive) as download:
            get(1)
            saved, _ = get(1)
            self.assertEqual(download.call_count, 1)
            saved.write_bytes(b"truncated")
            (saved.parent/".partial").touch()
            get(1)
            self.assertEqual(download.call_count, 2)
            get(1)
            self.assertEqual(download.call_count, 2)
            get(2)
            self.assertEqual(download.call_count, 3)


@unittest.skipUnless(sys.platform == "darwin", "需要 macOS 的 codesign 与 Foundation")
class MicrophoneTests(unittest.TestCase):
    def test_localized_permission_only_for_main_app(self):
        with tempfile.TemporaryDirectory() as tmp:
            app = Path(tmp) / "Sip.app"
            contents = app / "Contents"
            binary = contents / "MacOS/Sip"
            cli = binary.with_name("sip-cli")
            binary.parent.mkdir(parents=True)
            (contents / "Info.plist").write_bytes(plistlib.dumps({
                "CFBundleIdentifier": "ai.qiaomu.sip",
                "CFBundleExecutable": "Sip",
                "CFBundlePackageType": "APPL",
                "CFBundleDevelopmentRegion": "en",
                "CFBundleLocalizations": ["en", "ja", "zh-CN", "zh-TW"],
            }))
            # 仅通过 NSBundle 读文案。测试不访问麦克风。
            probe = b"""
                #import <Foundation/Foundation.h>
                int main(void) { @autoreleasepool {
                    NSString *key = @"NSMicrophoneUsageDescription";
                    puts([[NSBundle.mainBundle objectForInfoDictionaryKey:key] UTF8String] ?: "");
                    return 0;
                }}
            """
            subprocess.run(["clang", "-x", "objective-c", "-", "-framework", "Foundation", "-o", binary],
                           input=probe, check=True)
            cli.write_bytes(binary.read_bytes())
            cli.chmod(0o755)
            signing.sign_app(app, "")
            self.assertEqual(len(notarized.identity(app)), 64)
            for lang, locale in (("zh-Hans", "zh-CN"), ("zh-Hant", "zh-TW"), ("en", "en"), ("ja", "ja")):
                text = subprocess.check_output([binary, "-AppleLanguages", f"({lang})"], text=True)
                self.assertEqual(text.strip(), signing.DESCRIPTIONS[locale])

            # 即使签名仍然有效，也要拒绝 CLI 误用主程序权限。
            permissions = Path(tmp) / "unexpected.plist"
            permissions.write_bytes(plistlib.dumps({"com.apple.security.device.audio-input": True}))
            for target in (cli, app):
                subprocess.run(["codesign", "--force", "--sign", "-", "--entitlements", permissions, target],
                               check=True)
            with self.assertRaisesRegex(ValueError, "sip-cli"):
                notarized.identity(app)


@unittest.skipUnless(Path("/bin/bash").is_file(), "需要 Bash")
class MacRustTests(unittest.TestCase):
    def test_nsh_requires_exact_cli_before_packaging(self):
        script = Path(__file__).resolve().with_name("release-macos.sh")
        shell = 'source "$1"; nsh() { echo "nsh $CLI (test)"; }; sip_check_nsh_version'
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "ext/sip-native/Cargo.toml"
            manifest.parent.mkdir(parents=True)
            for pin, cli, valid in [
                ("=0.11.1", "0.11.1", True),
                ("=0.11.1", "0.11.0", False),
                ("=0.11.1", "0.10.1", False),
                ("0.11.1", "0.11.1", False),
                ("", "", False),
            ]:
                with self.subTest(pin=pin, cli=cli):
                    manifest.write_text(f'nsh-core = "{pin}"\n')
                    result = subprocess.run(
                        ["/bin/bash", "-ec", shell, "test", script],
                        cwd=tmp, env={"PATH": "/bin:/usr/bin", "CLI": cli}, capture_output=True,
                    )
                    self.assertEqual(result.returncode == 0, valid, result.stderr)


    def test_macos_toolchain_uses_host_llvm_only_when_installed(self):
        script = Path(__file__).resolve().with_name("release-macos.sh")
        with tempfile.TemporaryDirectory(prefix="sip rust ") as tmp:
            root = Path(tmp)
            (root / "lib").mkdir()
            shell = r"""
set -eu
source "$1"
rustup() { [[ "$*" = "which cargo" ]] && echo "$RUST_HOME/bin/cargo"; }
[[ -z "$2" ]] || export DYLD_FALLBACK_LIBRARY_PATH="$2"
sip_use_macos_rust
printf '%s\n' "$PATH" "${DYLD_FALLBACK_LIBRARY_PATH:-}"
"""
            for llvm, prior, expected in [
                (False, "/opt/test", "/opt/test"),
                (True, "", f"{root}/lib:/usr/local/lib:/usr/lib"),
                (True, "/opt/test", f"{root}/lib:/opt/test"),
            ]:
                if llvm:
                    (root / "lib/libLLVM.dylib").touch()
                result = subprocess.run(
                    ["/bin/bash", "--noprofile", "--norc", "-c", shell, "test", script, prior],
                    capture_output=True, check=True, text=True,
                    env={"PATH": "/bin:/usr/bin", "RUST_HOME": tmp},
                )
                self.assertEqual(result.stdout.splitlines(), [f"{root}/bin:/bin:/usr/bin", expected])


@unittest.skipUnless(Path("/bin/bash").is_file(), "需要 Bash")
class MacFinishTests(unittest.TestCase):
    # 仅允许操作临时文件的系统命令。签名、公证、制镜、归档和缓存都只记调用。
    harness = r"""
set -euo pipefail
source "$1"
ROOT_DIR="$PWD"
OUT_DIR="$PWD/out"
NEW_VER=1.0
NOTARY_PROFILE=mock
SIGN_ID=mock
DO_NOTARIZE=1
SIP_REUSE_NOTARIZED=0
SIP_MACOS_ARCHES=x86_64
MAC_ARCHES=(x86_64)
mkdir -p .nsh/out-x86_64/Sip.app "$OUT_DIR"
elapsed() { :; }
step() { echo "$1" >> "$ROOT_DIR/steps"; [[ "$1" != "$FAIL" ]]; }
ditto() { : > "${!#}"; step zip; }
tar() { for f in "$@"; do if [[ "$f" == *.part ]]; then echo mock > "$f"; [[ "$FAIL" != archive ]]; return; fi; done; return 2; }
hdiutil() { echo mock > "${!#}"; step create; }
codesign() { step sign; }
spctl() { if [[ "${!#}" == *.dmg ]]; then step assess-dmg; else step assess-app; fi; }
python3() { [[ "$3" == save ]] && step cache; }
xcrun() {
  local kind=app
  if [[ "$3" == *.dmg ]]; then kind=dmg; fi
  case "$1 $2" in
    "notarytool submit")
      if ! step "submit-$kind"; then
        echo "Error: No Keychain password item found for profile: mock" >&2
        return 69
      fi
      if [[ "$kind" == dmg && "$FAIL" == invalid ]]; then echo "status: Invalid"; return 0; fi
      echo "status: Accepted"
      [[ "$kind" != dmg || "$FAIL" != nonzero ]] ;;
    "stapler staple"|"stapler validate") step "$2-$kind" ;;
    *) step unexpected; return 2 ;;
  esac
}
finish_macos_arch x86_64 "$OUT_DIR/Sip.tar.gz" &
MAC_WORKERS=("$!")
finish_macos_packages
step handoff
"""
    steps = ("zip submit-app staple-app validate-app assess-app create sign submit-dmg "
             "staple-dmg validate-dmg assess-dmg cache handoff").split()

    def finish(self, fail=""):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tools = root / "bin"
            tools.mkdir()
            for name in "awk cp dirname du grep ln mkdir mktemp mv rm rmdir".split():
                (tools / name).symlink_to(shutil.which(name, path="/bin:/usr/bin"))
            script = Path(__file__).resolve().with_name("release-macos.sh")
            result = subprocess.run(
                ["/bin/bash", "--noprofile", "--norc", "-c", self.harness, "test", script],
                cwd=root, capture_output=True, text=True, timeout=10,
                env={"PATH": str(tools), "HOME": tmp, "TMPDIR": tmp, "FAIL": fail},
            )
            trace = (root / "steps").read_text().splitlines()
            self.assertEqual(result.returncode, 1 if fail else 0, (trace, result.stderr))
            self.assertFalse((root / "out/dmg-stage-x86_64").exists())
            self.assertFalse((root / "out/Sip.tar.gz.part").exists())
            if fail == "archive":
                self.assertFalse((root / "out/Sip.tar.gz").exists())
            self.assertEqual((root / "out/Sip-macos-x86_64.dmg").exists(), not fail)
            self.assertEqual((root / "out/Sip-1.0-macos-x86_64.dmg").exists(), not fail)
            return trace, result.stderr

    def test_locked_keychain_stops_before_stapling(self):
        trace, error = self.finish("submit-dmg")
        self.assertEqual(trace, self.steps[:self.steps.index("submit-dmg") + 1])
        self.assertIn("No Keychain password", error)
        self.assertIn("解锁", error)
        self.assertIn("sip-ci retry", error)

    def test_first_error_stops_worker_and_blocks_handoff(self):
        for stage in [*self.steps[:-2], "nonzero", "invalid"]:
            with self.subTest(stage=stage):
                trace, _ = self.finish(stage)
                failed = "submit-dmg" if stage in ("nonzero", "invalid") else stage
                self.assertEqual(trace, self.steps[:self.steps.index(failed) + 1])

    def test_broken_archive_blocks_cache_and_handoff(self):
        trace, _ = self.finish("archive")
        self.assertNotIn("cache", trace)
        self.assertNotIn("handoff", trace)

    def test_success_keeps_order_and_handoff(self):
        trace, _ = self.finish()
        self.assertEqual(trace, self.steps)


class NotarizedTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.app = self.root / "Sip.app"
        self.app.mkdir()
        self.cache = self.root / "saved"
        self.args = (self.cache, self.app, self.root/"archive", self.root/"image")
        for f in self.args[2:]:
            f.write_text(f.name)
        with patch.object(notarized, "identity", return_value="signed"):
            notarized.save(*self.args)
        for f in self.args[2:]:
            f.unlink()

    def test_new_code_or_changed_archive_never_reused(self):
        with patch.object(notarized, "identity", return_value="changed"):
            self.assertFalse(notarized.restore(*self.args))
        (self.cache/"Sip.tar.gz").write_bytes(b"stale")
        with patch.object(notarized, "identity", return_value="signed"), \
                patch.object(notarized, "run") as system:
            with self.assertRaisesRegex(ValueError, "缓存校验失败"):
                notarized.restore(*self.args)
        system.assert_not_called()
        self.assertFalse(any(path.exists() for path in self.args[2:]))

    def test_rejected_ticket_never_overwrites_new_bundle(self):
        (self.app/"original").touch()
        with patch.object(notarized, "identity", return_value="signed"), \
                patch.object(notarized, "run"), \
                patch.object(notarized, "verify_notarized", side_effect=ValueError("拒绝")):
            with self.assertRaisesRegex(ValueError, "拒绝"):
                notarized.restore(*self.args)
        self.assertTrue((self.app/"original").is_file())
        self.assertFalse(any(path.exists() for path in self.args[2:]))

    def test_mounted_app_must_match_and_detach_on_failure(self):
        with patch.object(notarized, "identity", side_effect=["signed", "changed"]), \
                patch.object(notarized, "run") as system:
            with self.assertRaisesRegex(ValueError, "镜像中的应用"):
                notarized.verify_notarized(self.app, self.args[-1], "signed", self.root)
        self.assertEqual(system.call_args.args[:2], ("hdiutil", "detach"))


if __name__ == "__main__":
    unittest.main()
