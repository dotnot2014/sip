"""
[INPUT]: 构建后的 Chrome MV3、Playwright 和翻译失败回环夹具。
[OUTPUT]: 展开翻译设置。验证对比避开相同服务、交换结果、划词引擎偏好、实际结果来源、刷新、跟随网页与设置写入失败。
[POS]: 从扩展界面操作实际浏览器存储。隔离用户配置、桌面端和外部请求。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from reading_e2e import mode, set_settings
from selection_recovery_e2e import COMPARISON, PRIMARY, fixture_server, open_article, select

KEY = "sip_ext_settings_v1"


def read_settings(worker):
    return worker.evaluate("(key) => chrome.storage.local.get(key).then(all => all[key])", KEY)


def choose(page, card, engine):
    button = card.locator(f"[data-engine='{engine}']")
    button.focus()
    page.keyboard.press("Enter")
    expect(button).to_have_attribute("aria-pressed", "true")
    expect(button).to_be_focused()


def close(page, card):
    page.keyboard.press("Escape")
    expect(card).to_have_count(0)


def run(extension, evidence):
    evidence.mkdir(parents=True, exist_ok=True)
    with fixture_server() as (origin, bridge), TemporaryDirectory(prefix="sip-selection-engine-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="en-US", viewport={"width": 845, "height": 680},
            ignore_default_args=["--disable-extensions"],
            args=[
                f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                f"--proxy-server={origin}", "--proxy-bypass-list=<-loopback>",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking", "--disable-component-update",
                "--disable-quic", "--disable-sync", "--no-first-run",
            ],
        )
        try:
            page = context.pages[0]
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            set_settings(worker, origin, translateEngine="microsoft", inputTranslateEnabled=True, youtubeDualSubEnabled=True)
            initial = read_settings(worker)
            open_article(page, origin)
            card = select(page, "#quote-second")
            expect(card.get_by_text("划词默认 · 跟随网页")).to_be_visible()
            expect(card.get_by_text(PRIMARY, exact=True)).to_be_visible()
            assert bridge["lookups"][-1]["engine"] == "microsoft"

            choose(page, card, "google")
            expect(card.get_by_text(COMPARISON, exact=True)).to_be_visible()
            expect(card.get_by_role("button", name="谷歌", exact=True)).to_be_visible()
            expect(card.get_by_role("button", name="微软", exact=True)).to_be_visible()
            expect(card.get_by_text("结果来源 · 微软翻译", exact=True)).to_be_visible()
            assert read_settings(worker) == initial
            close(page, card)

            card = select(page, "#quote-first")
            expect(card.get_by_text(PRIMARY, exact=True)).to_be_visible()
            assert bridge["lookups"][-1]["engine"] == "microsoft"
            choose(page, card, "google")
            expect(card.get_by_text(COMPARISON, exact=True)).to_be_visible()
            pin = card.get_by_role("button", name="设为默认", exact=True)
            pin.focus()
            page.keyboard.press("Enter")
            expect(card.get_by_text("划词默认 · 谷歌", exact=True)).to_be_visible()
            expect(pin).to_be_focused()
            saved = read_settings(worker)
            assert saved["selectionTranslateEngine"] == "google"
            assert {key: saved[key] for key in initial} == initial
            page.screenshot(path=evidence / "01-google-preference-microsoft-result.png")
            close(page, card)

            page.reload()
            expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
            card = select(page, "#quote-second")
            expect(card.get_by_text(COMPARISON, exact=True)).to_be_visible()
            expect(card.get_by_text("划词默认 · 谷歌", exact=True)).to_be_visible()
            assert bridge["lookups"][-1]["engine"] == "google"
            # 请求谷歌，实际返回微软。用第三家对比，不重复请求前两家。
            card.get_by_role("button", name="对比", exact=True).click()
            adopt = card.get_by_role("button", name="用这版", exact=True)
            expect(adopt).to_be_visible()
            assert bridge["lookups"][-1]["engine"] == "bilibili"
            queries = len(bridge["lookups"])
            adopt.focus()
            page.keyboard.press("Enter")
            expect(card.locator(".main-tr")).to_have_text(PRIMARY)
            expect(adopt).to_be_focused()
            expect(card.get_by_role("button", name="复制", exact=True)).to_be_enabled()
            expect(card.get_by_role("button", name="B 站", exact=True)).to_have_attribute("aria-pressed", "true")
            expect(card.get_by_text("划词默认 · 谷歌", exact=True)).to_be_visible()
            adopt.click()
            expect(card.locator(".main-tr")).to_have_text(COMPARISON)
            assert len(bridge["lookups"]) == queries
            assert read_settings(worker)["selectionTranslateEngine"] == "google"
            print("PASS two-way swap chooses another source without a third lookup or changing the default")
            choose(page, card, "ai")
            expect(adopt).to_have_count(0)
            card.get_by_role("button", name="对比", exact=True).click()
            expect(card.get_by_text("对比 · 微软翻译", exact=True)).to_be_visible()
            expect(card.get_by_text(COMPARISON, exact=True)).to_be_visible()
            assert read_settings(worker)["selectionTranslateEngine"] == "google"
            close(page, card)

            mode(page, "仅译")
            expect(page.locator("#para-one > .sip-ext-tr")).to_have_text(PRIMARY)
            assert bridge["batches"] and all(batch["engine"] == "microsoft" for batch in bridge["batches"])
            mode(page, "原文")
            input_box = page.get_by_role("textbox", name="Reading note field")
            input_box.fill("Synthetic input for a private loopback test")
            page.keyboard.press("End")
            for _ in range(3):
                page.keyboard.press("Space")
            expect(input_box).to_have_value(PRIMARY)
            assert bridge["lookups"][-1]["engine"] == "microsoft"
            print("PASS temporary choice, fallback labels, explicit save, reload, compare, page translation and input")

            popup = context.new_page()
            extension_id = urlsplit(worker.url).netloc
            popup.goto(f"chrome-extension://{extension_id}/popup.html")
            popup.locator("#translation summary").click()
            popup.locator("[data-engine='bilibili']").click()
            expect(popup.locator("[data-engine='bilibili']")).to_have_class("active")
            popup.close()
            page.bring_to_front()
            open_article(page, origin)
            card = select(page, "#para-two")
            expect(card.get_by_text(COMPARISON, exact=True)).to_be_visible()
            assert bridge["lookups"][-1]["engine"] == "google"
            follow = card.get_by_role("button", name="跟随网页", exact=True)
            follow.focus()
            page.keyboard.press("Enter")
            expect(card.get_by_text("划词默认 · 跟随网页", exact=True)).to_be_visible()
            expect(card.get_by_text(PRIMARY, exact=True)).to_be_visible()
            expect(follow).to_be_focused()
            assert bridge["lookups"][-1]["engine"] == "bilibili"
            settled = read_settings(worker)
            assert settled["selectionTranslateEngine"] is None and settled["translateEngine"] == "bilibili"
            page.screenshot(path=evidence / "02-follow-web-engine.png")
            close(page, card)

            bridge["mode"] = "failure"
            card = select(page, "#quote-second")
            expect(card.get_by_role("button", name="重试翻译", exact=True)).to_be_visible()
            choose(page, card, "ai")
            expect(card.get_by_role("button", name="重试翻译", exact=True)).to_be_visible()
            worker.evaluate("""() => {
              globalThis.restoreTestStorageSet = chrome.storage.local.set;
              chrome.storage.local.set = () => Promise.reject(new Error("synthetic write failure"));
            }""")
            pin = card.get_by_role("button", name="设为默认", exact=True)
            pin.click()
            expect(card.get_by_text("划词默认 · 跟随网页 · 保存失败，请重试", exact=True)).to_be_visible()
            assert read_settings(worker)["selectionTranslateEngine"] is None
            page.screenshot(path=evidence / "03-error-no-false-preference.png")
            worker.evaluate("() => { chrome.storage.local.set = globalThis.restoreTestStorageSet; }")
            pin.click()
            expect(card.get_by_text("划词默认 · AI", exact=True)).to_be_visible()
            assert read_settings(worker)["selectionTranslateEngine"] == "ai"
            expect(card.get_by_role("button", name="重试翻译", exact=True)).to_be_visible()
            close(page, card)
            page.reload()
            expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
            card = select(page, "#quote-second")
            expect(card.get_by_role("button", name="重试翻译", exact=True)).to_be_visible()
            assert bridge["lookups"][-1]["engine"] == "ai" and read_settings(worker)["translateEngine"] == "bilibili"
            print("PASS toolbar changes, one-click follow, and real settings failure/retry without changing the page engine")
            close(page, card)

            page.set_viewport_size({"width": 320, "height": 270})
            card = select(page, "#quote-second")
            card.get_by_role("button", name="保存原文", exact=True).click()
            expect(card.get_by_text("原文已保存", exact=True)).to_be_visible()
            note = card.get_by_role("textbox", name="批注")
            note.fill("窄窗中的批注草稿")
            choose(page, card, "google")
            expect(card.get_by_role("button", name="重试翻译", exact=True)).to_be_visible()
            content = card.get_by_role("region", name="卡片内容")
            offset = content.evaluate("node => { node.scrollTop = 38; return node.scrollTop; }")
            assert offset > 0
            pin = card.get_by_role("button", name="设为默认", exact=True)
            pin.focus()
            page.keyboard.press("Enter")
            expect(card.get_by_text("划词默认 · 谷歌", exact=True)).to_be_visible()
            expect(pin).to_be_focused()
            expect(note).to_have_value("窄窗中的批注草稿")
            assert content.evaluate("node => node.scrollTop") == offset
            boxes = [card.bounding_box(), content.bounding_box(), pin.bounding_box()]
            assert all(box and box["x"] >= 0 and box["x"] + box["width"] <= 320
                       and box["y"] >= 0 and box["y"] + box["height"] <= 270 for box in boxes)
            note.focus()
            note.scroll_into_view_if_needed()
            page.screenshot(path=evidence / "04-narrow-card-preserves-note.png")
            print("PASS narrow viewport preserves page selection, card scroll, focus and editable draft")
        finally:
            context.close()


if __name__ == "__main__":
    parser = ArgumentParser(description="核验扩展划词引擎默认与跟随网页")
    parser.add_argument("--extension", type=Path, default=Path(".output/chrome-mv3"))
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    run(args.extension.resolve(), args.evidence.resolve())
