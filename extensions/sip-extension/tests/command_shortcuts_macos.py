"""
[INPUT]: Chrome MV3 产物、Playwright Chromium 与 macOS 键盘事件权限。
[OUTPUT]: 验证 Option+Shift+S 回执和 Option+Shift+B 侧栏。侧栏失败时，抽屉留在触发页。
[POS]: 原生按键仅发给独立的 Chromium 进程。回环夹具禁止转发请求。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
from contextlib import contextmanager
from ctypes import CDLL, c_bool, c_int, c_uint16, c_uint64, c_void_p
from pathlib import Path
from subprocess import DEVNULL, Popen
from sys import platform
from tempfile import TemporaryDirectory
from time import monotonic, sleep

from playwright.sync_api import expect, sync_playwright

from reading_e2e import CLIP_ID, click_receipt, fixture_server, set_settings


DRAWER = "#sip-ext-companion-drawer-host"


def native_keys():
    quartz = CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")
    foundation = CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    quartz.CGPreflightPostEventAccess.restype = c_bool
    assert quartz.CGPreflightPostEventAccess(), "运行测试的进程需要 macOS 键盘事件权限"
    quartz.CGEventCreateKeyboardEvent.argtypes = [c_void_p, c_uint16, c_bool]
    quartz.CGEventCreateKeyboardEvent.restype = c_void_p
    quartz.CGEventSetFlags.argtypes = [c_void_p, c_uint64]
    quartz.CGEventPostToPid.argtypes = [c_int, c_void_p]
    foundation.CFRelease.argtypes = [c_void_p]

    def option(pid, ansi_key):
        opt_mask = 1 << 19
        both_mask = opt_mask | (1 << 17)
        steps = [
            (58, True, opt_mask),
            (56, True, both_mask),
            (ansi_key, True, both_mask),
            (ansi_key, False, both_mask),
            (56, False, opt_mask),
            (58, False, 0),
        ]
        for key, down, flags in steps:
            event = quartz.CGEventCreateKeyboardEvent(None, key, down)
            assert event, "无法创建 macOS 键盘事件"
            quartz.CGEventSetFlags(event, flags)
            quartz.CGEventPostToPid(pid, event)
            foundation.CFRelease(event)
            sleep(0.03)

    return option


def wait_until(read):
    deadline = monotonic() + 5
    while monotonic() < deadline:
        value = read()
        if value:
            return value
        sleep(0.05)
    raise AssertionError("未收到 Chromium 快捷键或侧栏事件")


@contextmanager
def isolated_chromium(pw, extension, origin):
    with TemporaryDirectory(prefix="sip-macos-command-") as profile:
        args = [
            f"--user-data-dir={profile}", "--remote-debugging-port=0",
            f"--disable-extensions-except={extension}", f"--load-extension={extension}",
            f"--proxy-server={origin}", "--proxy-bypass-list=<-loopback>",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            "--disable-background-networking", "--disable-component-update",
            "--disable-quic", "--disable-sync", "--no-first-run", "--no-default-browser-check",
            "--disable-default-apps", "--disable-component-extensions-with-background-pages",
            "--password-store=basic", "--use-mock-keychain", "about:blank",
        ]
        process = Popen([pw.chromium.executable_path, *args], stdout=DEVNULL, stderr=DEVNULL)
        try:
            port_file = Path(profile, "DevToolsActivePort")

            def debug_port():
                assert process.poll() is None, "临时 Chromium 提前退出"
                return port_file.read_text().splitlines() if port_file.exists() else None

            port, *_ = wait_until(debug_port)
            browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
            try:
                yield process.pid, browser.contexts[0]
            finally:
                browser.close()
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=10)


def test_shortcuts(extension):
    option = native_keys()
    with fixture_server() as fixture, sync_playwright() as pw:
        with isolated_chromium(pw, extension, fixture.origin) as (pid, context):
            def is_sip(worker):
                return worker.url.startswith("chrome-extension://") and worker.url.endswith("/background.js")

            context.set_default_timeout(5000)
            worker = next((w for w in context.service_workers if is_sip(w)), None)
            if not worker:
                worker = context.wait_for_event("serviceworker", predicate=is_sip)
            set_settings(worker, fixture.origin)
            commands = worker.evaluate("() => chrome.commands.getAll()")
            shortcuts = {command["name"]: command["shortcut"] for command in commands}
            assert shortcuts["clip-page"] == "⌥⇧S" and shortcuts["open-companion"] == "⌥⇧B"
            worker.evaluate("""() => {
              globalThis.openedPanels = [];
              chrome.sidePanel.onOpened.addListener(({path}) => openedPanels.push(path));
            }""")
            origin_tab = context.pages[0]
            origin_tab.goto(fixture.origin + "/article")
            origin_tab.bring_to_front()
            origin_tab.get_by_role("button", name="Sip 快捷菜单").wait_for()

            option(pid, 1)  # ANSI S
            cdp = context.new_cdp_session(origin_tab)
            click_receipt(origin_tab, cdp, "在 Sip 中读")
            click_receipt(origin_tab, cdp, "重试")
            assert fixture.clip_opened.wait(5)
            clipped, = fixture.bodies("/api/clip/ingest")
            assert clipped["url"] == origin_tab.url and clipped["openInSip"] is False
            assert fixture.bodies("/api/ext/clip/open") == [{"articleId": CLIP_ID}] * 2
            print("PASS native Option+Shift+S saves once and opens by article ID")

            option(pid, 11)  # ANSI B
            wait_until(lambda: worker.evaluate("openedPanels.includes('/sidepanel.html')"))
            expect(origin_tab.locator(DRAWER)).to_have_count(0)
            print("PASS native Option+Shift+B opens the Chrome side panel")

            other_tab = context.new_page()
            other_tab.goto(fixture.origin + "/references")
            origin_tab.bring_to_front()
            origin_tab.locator("#fixture-input").click()
            worker.evaluate("""() => {
              chrome.sidePanel.open = ({tabId}) => new Promise((_, reject) => {
                globalThis.rejectTestPanel = () => reject(new Error("test side panel unavailable"));
                globalThis.testPanelTabId = tabId;
              });
            }""")
            option(pid, 11)
            assert wait_until(lambda: worker.evaluate("globalThis.testPanelTabId"))
            other_tab.bring_to_front()
            worker.evaluate("globalThis.rejectTestPanel()")
            expect(origin_tab.locator(DRAWER)).to_have_count(1)
            expect(other_tab.locator(DRAWER)).to_have_count(0)
            print("PASS rejected side panel opens the drawer only on the original tab")
            assert "127.0.0.1:41937" not in fixture.blocked


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--extension", type=Path, required=True)
    args = parser.parse_args()
    if platform != "darwin":
        parser.error("此测试需要 macOS")
    extension = args.extension.resolve()
    if not (extension / "manifest.json").is_file():
        parser.error("--extension 必须是已解压的 Chrome MV3 目录")
    test_shortcuts(extension)
