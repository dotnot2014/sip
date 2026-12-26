"""
[INPUT]: 构建出的 Chrome MV3 包、reading_e2e 的本地样文与独立配置。
[OUTPUT]: 检查扩展管理页、弹窗分组和图源、悬浮球的默认隐藏、恢复、拖动、键盘与小窗边界。
[POS]: 在真实 Chromium 读安装后的图标。临时用户目录与本机扩展隔离。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
import os

from playwright.sync_api import expect, sync_playwright
from e2e_harness import install_fast_screenshot_patch
from reading_e2e import fixture_server, set_settings


def check_popup(page, base, scale, evidence):
    page.goto(f"{base}/popup.html")
    mark = page.locator(".brand img")
    expect(mark).to_be_visible()
    mark.evaluate("el => el.decode()")
    source = urlsplit(mark.evaluate("el => el.currentSrc")).path
    size = int(Path(source).stem)
    assert size == {1: 24, 1.25: 32, 1.5: 40, 1.75: 48, 2: 48}[scale], source
    box = mark.bounding_box()
    assert box and box["height"] == box["width"] == 24
    assert mark.evaluate("el => getComputedStyle(el).borderRadius") == "0px"
    page.locator(".header").screenshot(path=evidence / f"popup-{scale}.png")
    print(f"PASS {scale}x popup {source}", flush=True)


def check_visibility(page, worker, base, fixture, evidence):
    # 旧版连同其他偏好写入的默认 true 不代表主动开启。
    set_settings(worker, fixture.origin, showFloatingPill=None, floatingPillEnabled=True,
                 floatingPillTop=60, hiddenPillDomains=["keep.example"])
    popup = page.context.new_page()
    popup.set_viewport_size({"width": 348, "height": 560})
    page.goto(fixture.origin + "/article")
    page.bring_to_front()

    def open_popup(max_height=380):
        page.bring_to_front()
        popup.goto(base + "/popup.html")
        expect(popup.locator(".site-host")).to_have_text("127.0.0.1")
        for action in ("bilingual", "companion", "spotlight", "clip"):
            expect(popup.locator("#btn-" + action)).to_be_in_viewport()
        expect(popup.locator("#btn-read-page")).to_have_count(0)
        expect(popup.locator("details")).to_have_count(0)
        assert popup.evaluate("document.body.scrollHeight") <= max_height
        popup.locator(".wrap").screenshot(path=evidence / "popup-collapsed.png")

    def open_hide_options():
        handle.click()
        expect(page.locator("[data-hide=page]")).not_to_be_visible()
        page.locator("#sip-ext-floating-pill-host summary").click()

    options_page = page.context.new_page()
    options_page.goto(base + "/options.html#learning")
    toggle = options_page.locator("[data-toggle='showFloatingPill']")
    handle = page.get_by_role("button", name="Sip 快捷菜单")
    open_popup()
    expect(toggle).not_to_be_checked()
    expect(page.locator("#sip-ext-floating-pill-host")).to_have_count(0)
    toggle.scroll_into_view_if_needed()
    expect(toggle).to_be_in_viewport()
    popup.screenshot(path=evidence / "popup-default.png")
    worker.evaluate("""() => {
      globalThis.restoreTestStorageSet = chrome.storage.local.set;
      chrome.storage.local.set = () => Promise.reject(new Error("synthetic write failure"));
    }""")
    toggle.click()
    expect(options_page.locator("#saveBadge")).to_contain_text("synthetic write failure")
    expect(page.locator("#sip-ext-floating-pill-host")).to_have_count(0)
    expect(handle).to_have_count(0)
    worker.evaluate("() => { chrome.storage.local.set = globalThis.restoreTestStorageSet; }")
    options_page.reload()
    expect(toggle).not_to_be_checked()
    toggle.check()
    expect(handle).to_be_visible()
    assert page.locator("#sip-ext-floating-pill-host").evaluate("el => el.style.top") == "60%"
    other = page.context.new_page()
    other.goto(fixture.origin + "/references")
    second = other.get_by_role("button", name="Sip 快捷菜单")
    expect(second).to_be_visible()
    page.bring_to_front()
    open_hide_options()
    page.get_by_role("button", name="仅本页隐藏，刷新后恢复").click()
    expect(handle).to_have_count(0)
    expect(second).to_be_visible()
    page.reload()
    expect(handle).to_be_visible()
    open_hide_options()
    page.get_by_role("button", name="在此站隐藏悬浮球").click()
    expect(handle).to_have_count(0)
    expect(second).to_have_count(0)
    open_popup(max_height=420)
    expect(popup.locator("#restore-pill")).to_be_visible()
    popup.screenshot(path=evidence / "popup-restore.png")
    popup.locator("#restore-pill").click()
    expect(handle).to_be_visible()
    expect(second).to_be_visible()
    open_hide_options()
    worker.evaluate("""() => {
      chrome.storage.local.set = () => Promise.reject(new Error("synthetic write failure"));
    }""")
    hide_all = page.get_by_role("button", name="在所有网站隐藏悬浮球")
    hide_all.click()
    expect(page.get_by_text("设置未保存，请重试")).to_be_visible()
    expect(second).to_be_visible()
    worker.evaluate("() => { chrome.storage.local.set = globalThis.restoreTestStorageSet; }")
    hide_all.click()
    expect(handle).to_have_count(0)
    expect(second).to_have_count(0)
    options_page.reload()
    expect(toggle).not_to_be_checked()
    toggle.check()
    expect(handle).to_be_visible()
    toggle.uncheck()
    expect(handle).to_have_count(0)
    expect(second).to_have_count(0)
    saved = worker.evaluate("async () => (await chrome.storage.local.get('sip_ext_settings_v1')).sip_ext_settings_v1")
    assert saved["hiddenPillDomains"] == ["keep.example"] and saved["floatingPillTop"] == 60
    assert saved["showFloatingPill"] is False
    open_popup()
    sel_toolbar = popup.locator("[data-selmode=toolbar]")
    expect(sel_toolbar).to_be_in_viewport()
    sel_toolbar.click()
    expect(sel_toolbar).to_have_class("active")
    expect(popup.locator("#sel-mode-demo[data-mode=toolbar]")).to_be_visible()
    popup.locator(".wrap").screenshot(path=evidence / "popup-sel-toolbar.png")
    sel_saved = worker.evaluate("async () => (await chrome.storage.local.get('sip_ext_settings_v1')).sip_ext_settings_v1")
    assert sel_saved["selectionActionMode"] == "toolbar"
    popup.locator("[data-selmode=instant]").click()
    expect(popup.locator("#sel-mode-demo[data-mode=instant]")).to_be_visible()
    popup.locator(".wrap").screenshot(path=evidence / "popup-sel-instant.png")
    sel_toolbar.click()
    popup.locator("#btn-sel-quick").click()
    expect(popup.locator("#sel-quick-panel")).to_be_visible()
    popup.locator("[data-toolbar-item='search-sip']").click()
    expect(popup.locator("#sel-mode-demo")).to_contain_text("搜 Sip")
    tb_saved = worker.evaluate("async () => (await chrome.storage.local.get('sip_ext_settings_v1')).sip_ext_settings_v1")
    assert "search-sip" in tb_saved["selectionToolbarItems"]
    popup.locator("#btn-more-prefs").click()
    expect(popup.locator("#more-prefs-panel")).to_be_visible()
    expect(popup.locator("[data-vocab-style=tint]")).to_be_visible()
    expect(popup.locator("#tog-web-highlights")).to_be_visible()
    expect(popup.locator("#tog-show-pill")).to_be_visible()
    popup.locator(".wrap").screenshot(path=evidence / "popup-more-prefs.png")
    popup.locator("#btn-translate-quick").click()
    expect(popup.locator("#more-prefs-panel")).to_have_count(0)
    expect(popup.locator("[data-persona=tech]")).to_be_visible()
    popup.locator("[data-engine=google]").click()
    expect(popup.locator("[data-persona=tech]")).not_to_be_visible()
    expect(popup.locator("[data-engine=google]")).to_be_visible()
    popup.locator("#tog-site-enabled").uncheck()
    expect(popup.get_by_text("已在此网站停用 Sip")).to_be_visible()
    popup.locator("#btn-enable-site").click()
    expect(popup.locator("#btn-bilingual")).to_be_visible()
    options_page.close()
    other.close()
    popup.close()
    print("PASS upgrade, failed writes and retry, opt-in, page/site/global hide, restore, persistence and cross-tab sync")


def check_pill(page, fixture, evidence):
    page.goto(fixture.origin + "/article")
    handle = page.get_by_role("button", name="Sip 快捷菜单")
    menu = page.get_by_role("menu", name="Sip 快捷控制")
    expect(handle.locator("svg")).to_be_visible()
    for mode in ("light", "dark"):
        page.emulate_media(color_scheme=mode, reduced_motion="reduce")
        handle.screenshot(path=evidence / f"handle-{mode}.png")

    for edge, y in (("high", 0), ("low", 405)):
        box = handle.bounding_box()
        x = box["x"] + box["width"] / 2
        page.mouse.move(x, box["y"] + box["height"] / 2)
        page.mouse.down()
        page.mouse.move(x, y, steps=10)
        page.mouse.up()
        expect(menu).not_to_be_visible()
        handle.focus()
        page.keyboard.press("Enter")
        expect(menu).to_be_visible()
        expect(menu.get_by_role("button", name="原文", exact=True)).to_be_focused()
        for target in (handle, menu):
            rect = target.bounding_box()
            assert rect["x"] >= -0.5 and rect["x"] + rect["width"] <= 320.5, rect
            assert rect["y"] >= -0.5 and rect["y"] + rect["height"] <= 406.5, rect
        page.screenshot(path=evidence / f"edge-{edge}.png")
        menu.locator("summary").click()
        expect(menu.locator("[data-hide=all]")).to_be_in_viewport()
        page.screenshot(path=evidence / f"hide-{edge}.png")
        page.keyboard.press("Escape")
        expect(menu).not_to_be_visible()
        expect(handle).to_be_focused()
    handle.click()
    expect(menu).to_be_visible()
    menu.get_by_role("button", name="双语", exact=True).click()
    expect(handle.locator(".mark.on")).to_be_visible()
    handle.screenshot(path=evidence / "handle-active.png")
    print("PASS compact popup, edge placement, drag, keyboard, focus and active indicator")


def run(extension, evidence):
    install_fast_screenshot_patch()
    manifest = json.loads((extension / "manifest.json").read_text())
    evidence.mkdir(parents=True, exist_ok=True)
    with fixture_server() as fixture, TemporaryDirectory(prefix="sip-icons-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="zh-CN",
            viewport={"width": 880, "height": 660}, device_scale_factor=1,
            ignore_default_args=["--disable-extensions"],
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                  f"--proxy-server={fixture.origin}", "--proxy-bypass-list=<-loopback>",
                  "--disable-background-networking", "--disable-sync", "--no-first-run"],
        )
        context.set_default_timeout(7000)
        page = context.pages[0]
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            set_settings(worker, fixture.origin)
            ext_id = urlsplit(worker.url).netloc
            meta = worker.evaluate("() => chrome.runtime.getManifest()")
            assert meta["version"] == manifest["version"]
            for scale in (1, 1.25, 1.5, 1.75, 2):
                size = int(16 * scale)
                assert meta["action"]["default_icon"][str(size)] == f"icon/{size}.png"

            page.goto(f"chrome://extensions/?id={ext_id}")
            detail = page.locator("extensions-detail-view")
            expect(detail).to_contain_text(manifest["name"])
            mark = detail.locator("img#icon")
            expect(mark).to_be_visible()
            assert mark.evaluate("el => el.naturalWidth") >= 24
            page.screenshot(path=evidence / "detail.png")

            cdp = context.new_cdp_session(page)
            for scale in (1, 1.25, 1.5, 1.75, 2):
                cdp.send("Emulation.setDeviceMetricsOverride", {
                    "width": 880, "height": 660, "deviceScaleFactor": scale, "mobile": False,
                })
                check_popup(page, f"chrome-extension://{ext_id}", scale, evidence)
            cdp.send("Emulation.clearDeviceMetricsOverride")

            check_visibility(page, worker, f"chrome-extension://{ext_id}", fixture, evidence)
            set_settings(worker, fixture.origin)
            page.set_viewport_size({"width": 320, "height": 406})
            check_pill(page, fixture, evidence)
        except Exception:
            page.screenshot(path=evidence / "failure.png")
            raise
        finally:
            context.close()


if __name__ == "__main__":
    default_ext = Path(__file__).resolve().parents[1] / ".output/chrome-mv3"
    parser = ArgumentParser()
    parser.add_argument("--extension", type=Path, default=default_ext)
    parser.add_argument("--evidence", type=Path, default=os.environ.get("SIP_EXT_EVIDENCE", default_ext.parent / "icon-evidence"))
    args = parser.parse_args()
    run(args.extension.resolve(), Path(args.evidence).resolve())
