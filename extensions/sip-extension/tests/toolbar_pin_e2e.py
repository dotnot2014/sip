"""
[INPUT]: Chrome MV3 产物、Playwright Chromium 和空白用户目录。
[OUTPUT]: 实测侧栏注册、备用图解、提醒、双语试读、固定与取消、重载。
[POS]: 只切换隔离配置中本扩展的工具栏开关。阻断外部连接。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def run(extension, evidence):
    evidence.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(prefix="sip-pin-") as profile, sync_playwright() as pw:
        ctx = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="zh-CN",
            viewport={"width": 1260, "height": 750}, color_scheme="light",
            ignore_default_args=["--disable-extensions"],
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                  "--disable-background-networking", "--disable-sync", "--no-first-run",
                  "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=<-loopback>"],
        )
        ctx.set_default_timeout(6500)
        try:
            worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
            ext_id = urlsplit(worker.url).netloc
            base = f"chrome-extension://{ext_id}"
            url = base + "/welcome.html"
            guide = next((p for p in ctx.pages if p.url == url), None)
            if not guide:
                guide = next((p for p in ctx.pages if p.url != "about:blank"), None) or ctx.wait_for_event("page")
            expect(guide).to_have_url(url)
            expect(guide.locator("#app")).to_have_attribute("data-pinned", "false")
            assert len([p for p in ctx.pages if p.url == url]) == 1
            print(ctx.browser.version, ext_id, worker.evaluate("chrome.runtime.getManifest().version"))
            expect(guide.locator("#start")).to_be_enabled()
            options = guide.evaluate("async()=>chrome.sidePanel.getOptions({tabId:(await chrome.tabs.getCurrent()).id})")
            assert options["path"].startswith("welcome.html?panel=")
            assert worker.evaluate("chrome.sidePanel.getOptions({})")["path"] == "sidepanel.html"
            guide.screenshot(path=evidence / "welcome.png")
            guide.locator("#cat").click()
            expect(guide.locator(".smile")).to_be_visible()
            invite = guide
            with ctx.expect_page() as opened:
                invite.locator("#manual").click()
            guide = opened.value
            puzzle = guide.locator(".puzzle")
            menu = guide.locator("#extensions-list")
            pin = guide.locator(".pin")
            expect(pin).to_be_hidden()
            expect(puzzle).to_have_attribute("aria-expanded", "false")
            guide.screenshot(path=evidence / "guide.png")
            puzzle.click()
            expect(menu).to_be_visible()
            expect(pin).to_be_visible()
            guide.screenshot(path=evidence / "menu.png", animations="disabled")
            pin.click()
            expect(guide.locator("#app")).to_have_attribute("data-pinned", "false")
            expect(guide.locator("#caption")).to_contain_text("Chrome")
            guide.keyboard.press("Escape")
            expect(menu).to_be_hidden()
            expect(puzzle).to_be_focused()
            puzzle.press("Enter")
            expect(pin).to_be_visible()
            guide.locator("#close-menu").click()
            expect(pin).to_be_hidden()
            guide.locator("#replay").click()
            expect(menu).to_be_hidden()
            expect(menu).to_be_visible()
            expect(guide.locator("#caption")).to_contain_text("Chrome")
            guide.locator("#replay").click()
            expect(menu).to_be_hidden()
            puzzle.click()
            puzzle.click()
            cat = guide.get_by_role("button", name="摸摸 Sip 小猫")
            guide.mouse.move(25, 210)
            expect(guide.locator(".pupils")).to_have_attribute("style", re.compile("translate"))
            cat.click()
            expect(guide.locator(".smile")).to_be_visible()
            expect(guide.locator("#app")).to_have_attribute("data-pinned", "false")
            expect(guide.locator(".eyes")).to_be_visible()
            expect(menu).to_be_hidden()
            guide.set_viewport_size({"width": 360, "height": 720})
            guide.emulate_media(color_scheme="dark", reduced_motion="reduce")
            expect(guide.locator("#replay")).to_be_hidden()
            puzzle.press("Space")
            expect(pin).to_be_visible()
            assert guide.evaluate("document.documentElement.scrollWidth <= innerWidth")
            guide.screenshot(path=evidence / "narrow.png", full_page=True)
            with guide.expect_event("close"):
                guide.locator("#skip").press("Space")

            with invite.expect_event("close"):
                invite.locator("#skip").click()
            assert worker.evaluate("chrome.storage.local.get('sip_pin_reminder')")["sip_pin_reminder"] == "waiting"
            worker.evaluate("chrome.storage.local.set({sip_pin_reminder:'ready'})")
            popup = ctx.new_page()
            popup.set_viewport_size({"width": 348, "height": 600})
            popup.goto(base + "/popup.html")
            link = popup.get_by_role("link", name="如何固定")
            expect(link).to_be_visible()
            dismiss = popup.get_by_role("button", name="不再提醒")
            expect(dismiss).to_be_visible()
            popup.screenshot(path=evidence / "popup.png", full_page=True)
            dismiss.click()
            popup.reload()
            expect(link).to_be_visible()
            expect(dismiss).to_have_count(0)
            with ctx.expect_page() as opened:
                link.click()
            guide = opened.value
            expect(guide).to_have_url(url)
            with ctx.expect_page() as opened:
                guide.locator("#manual").click()
            manual = opened.value
            with ctx.expect_page() as opened:
                manual.locator("#details").click()
            manual.close()
            details = opened.value
            expect(details).to_have_url(f"chrome://extensions/?id={ext_id}")
            toggle = details.locator("#pin-to-toolbar")
            for value in (True, False, True):
                toggle.click()
                expect(guide.locator("#app")).to_have_attribute("data-pinned", str(value).lower())
                assert worker.evaluate("chrome.action.getUserSettings()")["isOnToolbar"] == value
            details.close()
            guide.emulate_media(color_scheme="dark")
            expect(guide.locator(".smile")).to_be_visible()
            guide.emulate_media(reduced_motion="reduce")
            guide.screenshot(path=evidence / "pinned.png")
            guide.locator("#try").click()
            expect(guide.locator("#lesson [lang=zh]").first).to_be_hidden()
            guide.locator("#translate").click()
            expect(guide.locator("#lesson [lang=zh]").first).to_be_visible()
            with guide.expect_event("close"):
                guide.locator("#finish").click()
            popup.reload()
            expect(popup.locator(".brand img")).to_be_visible()
            expect(link).to_have_count(0)

            # 在未固定状态重载，确保不会因为之前固定过而误通过。
            popup.goto(f"chrome://extensions/?id={ext_id}")
            popup.locator("#pin-to-toolbar").click()
            assert not worker.evaluate("chrome.action.getUserSettings()")["isOnToolbar"]
            # 命令行加载的扩展需要在临时配置中开启开发者模式才能重载。
            popup.goto("chrome://extensions/")
            mode = popup.locator("extensions-toolbar #devMode")
            if not mode.evaluate("el => el.checked"):
                mode.click()
            reload_button = popup.locator(f"extensions-item[id='{ext_id}'] #dev-reload-button")
            session = ctx.new_cdp_session(popup)

            def worker_ids():
                return {t["targetId"] for t in session.send("Target.getTargets")["targetInfos"]
                        if t["type"] == "service_worker" and t["url"].startswith(base + "/")}

            before = worker_ids()
            assert before
            reload_button.click()
            deadline = monotonic() + 6
            while not (worker_ids() - before):
                assert monotonic() < deadline, "扩展后台未重启"
                popup.wait_for_timeout(50)
            popup.wait_for_timeout(800)
            assert not any(p.url == url for p in ctx.pages)
        finally:
            ctx.close()


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--extension", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    run(args.extension.resolve(), args.evidence)
