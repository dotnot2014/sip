"""
[INPUT]: 构建后的 Chrome MV3、Playwright 和翻译失败回环夹具。
[OUTPUT]: 验证选区卡无蓝框、单行可折叠原文、Bob 式多引擎勾选并行对照与持久化、选用结果不重查、卡片内联朗读不弹新悬浮窗，以及快速追问交接。
[POS]: 从扩展界面操作实际浏览器存储。隔离用户配置、桌面端和外部请求。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from e2e_harness import install_fast_screenshot_patch
from reading_e2e import mode, set_settings
from selection_recovery_e2e import COMPARISON, PRIMARY, fixture_server, open_article, select

KEY = "sip_ext_settings_v1"


def read_settings(worker):
    return worker.evaluate("(key) => chrome.storage.local.get(key).then(all => all[key])", KEY)


def open_engine_menu(card):
    trigger = card.locator("[data-act='toggle-engine-menu']")
    if trigger.get_attribute("aria-expanded") != "true":
        trigger.click()
    menu = card.get_by_role("menu", name="选择翻译引擎")
    expect(menu).to_be_visible()
    return menu


def toggle_engine(card, engine):
    menu = open_engine_menu(card)
    button = menu.locator(f"[data-engine='{engine}']")
    button.click()
    return menu


def close(page, card):
    page.keyboard.press("Escape")
    expect(card).to_have_count(0)


def run(extension, evidence):
    install_fast_screenshot_patch()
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
            open_article(page, origin)
            card = select(page, "#quote-second")
            expect(card).to_be_focused()
            assert card.evaluate("el => getComputedStyle(el).outlineStyle") == "none"
            expect(card.get_by_text("划词默认")).to_have_count(0)
            expect(card.get_by_text("设为默认")).to_have_count(0)
            expect(card.get_by_text("跟随网页")).to_have_count(0)
            expect(card.get_by_role("button", name="对比", exact=True)).to_have_count(0)
            # 原文默认单行折叠，点击可展开再收起
            orig = card.locator("[data-act='toggle-orig']")
            expect(orig).to_be_visible()
            expect(orig).to_have_attribute("aria-expanded", "false")
            orig.click()
            expect(orig).to_have_attribute("aria-expanded", "true")
            page.screenshot(path=evidence / "01-expanded-orig.png")
            orig.click()
            expect(orig).to_have_attribute("aria-expanded", "false")

            expect(card.get_by_text(PRIMARY, exact=True)).to_be_visible()
            expect(card.locator("[data-act='toggle-engine-menu']")).to_contain_text("翻译 · 微软翻译")
            assert bridge["lookups"][-1]["engine"] == "microsoft"
            page.screenshot(path=evidence / "01-clean-popover-no-blue-ring.png")

            # 点击内联朗读：在同卡片内出现朗读条，不创建第二个 .sip-ext-root 浮层
            roots_before = page.locator("aside.sip-ext-root").count()
            card.get_by_role("button", name="内联朗读选文", exact=True).click()
            expect(card.locator(".tts-bar")).to_be_visible()
            assert page.locator("aside.sip-ext-root").count() == roots_before
            page.screenshot(path=evidence / "02-inline-tts.png")
            card.get_by_role("button", name="停止朗读").first.click()
            expect(card.locator(".tts-bar")).to_have_count(0)

            # Bob 式多引擎勾选：勾选谷歌立即并行翻译，显示两张堆叠卡片
            menu = open_engine_menu(card)
            expect(menu.get_by_role("menuitemcheckbox", name="微软")).to_have_attribute("aria-checked", "true")
            expect(menu.get_by_role("menuitemcheckbox", name="谷歌")).to_have_attribute("aria-checked", "false")
            menu.locator("[data-engine='google']").click()
            expect(menu.locator("[data-engine='google']")).to_have_attribute("aria-checked", "true")
            expect(card.locator("[data-engine-block='microsoft']")).to_be_visible()
            expect(card.locator("[data-engine-block='google']")).to_be_visible()
            expect(card.locator("[data-engine-block='microsoft']").get_by_text(PRIMARY, exact=True)).to_be_visible()
            expect(card.locator("[data-engine-block='google']").get_by_text(COMPARISON, exact=True)).to_be_visible()
            page.screenshot(path=evidence / "02-multi-engine-bob.png")
            # Esc 先收起菜单而不关闭卡片
            page.keyboard.press("Escape")
            expect(menu).to_have_count(0)
            expect(card).to_be_visible()
            expect(card.locator("[data-act='toggle-engine-menu']")).to_be_focused()
            expect(card.locator("[data-act='toggle-engine-menu']")).to_contain_text("已选 2 个引擎")

            # 选用第二版不重新请求
            queries = len(bridge["lookups"])
            adopt = card.locator("[data-adopt-engine='google']")
            expect(adopt).to_be_visible()
            adopt.click()
            expect(card.locator("[data-engine-block='google'] .main-tr")).to_have_text(COMPARISON)
            expect(card.locator("[data-engine-block='microsoft'] .tr-adopt")).to_be_visible()
            assert len(bridge["lookups"]) == queries
            assert read_settings(worker)["selectionEngines"] == ["microsoft", "google"]
            close(page, card)

            # 新开选区自动按已勾选的两引擎并行翻译
            before_reopen = len(bridge["lookups"])
            card = select(page, "#para-two")
            expect(card.locator("[data-engine-block='microsoft']")).to_be_visible()
            expect(card.locator("[data-engine-block='google']")).to_be_visible()
            expect(card.locator("[data-engine-block='google']")).to_contain_text(COMPARISON)
            recent_engines = {r["engine"] for r in bridge["lookups"][before_reopen:]}
            assert {"microsoft", "google"}.issubset(recent_engines), recent_engines
            # 从块头直接移除谷歌，恢复单引擎视图并更新持久化
            card.locator("[data-remove-engine='google']").click()
            expect(card.locator("[data-engine-block]")).to_have_count(0)
            expect(card.locator(".main-tr")).to_have_text(PRIMARY)
            expect(card.locator("[data-act='toggle-engine-menu']")).to_contain_text("翻译 · 微软翻译")
            assert read_settings(worker)["selectionEngines"] is None
            close(page, card)

            print("PASS 1-line collapsible original, inline TTS, Bob multi-engine parallel & persistence")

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

            popup = context.new_page()
            extension_id = urlsplit(worker.url).netloc
            popup.goto(f"chrome-extension://{extension_id}/popup.html")
            popup.locator("#btn-translate-quick").click()
            popup.locator("[data-engine='bilibili']").click()
            expect(popup.locator("[data-engine='bilibili']")).to_have_class("active")
            popup.close()
            page.bring_to_front()
            worker.evaluate("""async ([key, engine]) => {
              const all = await chrome.storage.local.get(key);
              await chrome.storage.local.set({ [key]: { ...all[key], selectionTranslateEngine: engine, selectionEngines: null } });
            }""", [KEY, None])
            open_article(page, origin)
            card = select(page, "#para-two")
            expect(card.get_by_text(PRIMARY, exact=True)).to_be_visible()
            assert bridge["lookups"][-1]["engine"] == "bilibili"

            # 固定弹窗、点击外部不关闭、拖动头部保持位置、一键重新翻译
            pin = card.get_by_role("button", name="固定弹窗", exact=True)
            pin.click()
            expect(card.get_by_role("button", name="取消固定", exact=True)).to_have_attribute("aria-pressed", "true")
            page.mouse.click(5, 5)
            expect(card).to_be_visible()
            before_box = card.bounding_box()
            head = card.locator(".head")
            hbox = head.bounding_box()
            page.mouse.move(hbox["x"] + hbox["width"] * 0.5, hbox["y"] + hbox["height"] * 0.5)
            page.mouse.down()
            page.mouse.move(hbox["x"] + hbox["width"] * 0.5 + 80, hbox["y"] + hbox["height"] * 0.5 + 40)
            page.mouse.up()
            after_box = card.bounding_box()
            assert after_box["x"] > before_box["x"] + 50 and after_box["y"] > before_box["y"] + 20
            page.screenshot(path=evidence / "03-pinned-and-dragged.png")
            before_lookups = len(bridge["lookups"])
            card.get_by_role("button", name="重新翻译", exact=True).click()
            expect(card.get_by_text(PRIMARY, exact=True)).to_be_visible()
            assert len(bridge["lookups"]) == before_lookups + 1
            print("PASS pin keeps open on outside click, drag repositions, regenerate retries lookup")

            # 快速追问：Enter 关闭选区卡并把原文、译文和问题交给伴读
            followup = card.get_by_role("textbox", name="快速追问", exact=True)
            followup.fill("啥意思")
            followup.press("Enter")
            expect(card).to_have_count(0)
            page.wait_for_timeout(200)
            print("PASS quick followup handoff closes popover cleanly")
        finally:
            context.close()


if __name__ == "__main__":
    parser = ArgumentParser(description="核验精简选区卡、Bob 多引擎并行与内联朗读")
    parser.add_argument("--extension", type=Path, default=Path(".output/chrome-mv3"))
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    run(args.extension.resolve(), args.evidence.resolve())
