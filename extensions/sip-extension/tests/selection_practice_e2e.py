"""
[INPUT]: Chrome MV3 包和带合成网页及划线的临时回环服务。
[OUTPUT]: 核对用户明确指定的原句、双语摘录与改译。覆盖断线、重复点击、返回原卡重试和过期响应。
[POS]: 浏览器独立验证练习入口。desktop_e2e 另行连到 Rust 测试实例。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from reading_e2e import highlighted_second, mode, open_menu, set_settings, QUOTE
from selection_keyboard_e2e import select_translated_range
from selection_recovery_e2e import fixture_server, PRIMARY, open_article, select


def button(panel):
    return panel.get_by_role("button", name="考考我", exact=True)


def fits(panel):
    assert button(panel).evaluate("""b => {
      const box = b.getBoundingClientRect(), root = b.closest("[role=dialog]");
      const part = b.closest(".body") ?? root, bounds = part.getBoundingClientRect();
      return root.scrollWidth <= root.clientWidth && part.scrollWidth <= part.clientWidth &&
        box.left >= 0 && box.right <= window.innerWidth && box.top >= Math.max(0, bounds.top) - 1 &&
        box.bottom <= Math.min(window.innerHeight, bounds.bottom) + 1;
    }""")


def check_saved(page, bridge, evidence):
    card = select(page, "#quote-second")
    expect(card.locator(".main-tr")).to_have_text(PRIMARY)
    expect(button(card)).to_have_count(0)
    page.keyboard.press("h")
    note = card.get_by_role("textbox", name="批注")
    expect(note).to_be_focused()
    prompt = button(card)
    expect(prompt).to_be_visible()
    note.fill("我想保留这句草稿")
    # 普通按键不能触发练习。网页脚本也不能通过伪造的点击调出桌面。
    prompt.evaluate("button => button.click()")
    assert not bridge["attempts"]
    page.keyboard.press("Shift+Tab")
    expect(prompt).to_be_focused()
    fits(card)
    page.screenshot(path=evidence / "01-after-saving.png")
    bridge["practice"] = "legacy"
    page.keyboard.press("Enter")
    expect(card.get_by_text("请更新 Sip 桌面端后再试。")).to_be_visible()
    expect(note).to_have_value("我想保留这句草稿")
    expect(prompt).to_be_focused()
    assert not bridge["attempts"]
    for state, message in [("missing", "找不到这条划线，请刷新网页。"),
                           ("mismatched", "未能确认这条划线，请重试。"),
                           ("offline", "请打开 Sip 后重试。")]:
        bridge["practice"] = state
        page.keyboard.press("Enter")
        expect(card.get_by_text(message)).to_be_visible()
        expect(note).to_have_value("我想保留这句草稿")
        expect(prompt).to_be_focused()
    page.screenshot(path=evidence / "02-offline-with-draft.png")
    bridge["practice"] = "late"
    page.keyboard.press("Space")
    expect(prompt).to_have_attribute("aria-disabled", "true")
    for _ in range(3):
        page.keyboard.press("Enter")
    bridge["release"].set()
    expect(card.get_by_text("已发送到 Sip", exact=True)).to_be_visible()
    expect(note).to_have_value("我想保留这句草稿")
    expect(prompt).to_be_focused()
    assert bridge["attempts"] == [{"id": "1"}] * 4, bridge["attempts"]
    assert len(bridge["writes"]) == 1 and not bridge["edits"]
    print("PASS deliberate keyboard action, previous desktop, missing, malformed, offline, retry and duplicate suppression")


def check_restored(page, bridge, evidence):
    page.reload()
    highlighted_second(page)
    open_menu(page)
    page.get_by_role("button", name=QUOTE, exact=True).click()
    panel = page.get_by_role("dialog", name="已保存划线批注")
    expect(button(panel)).to_be_visible()
    note = panel.get_by_role("textbox", name="批注", exact=True)
    note.fill("修改译文不会提交这句批注")
    edit = panel.get_by_role("button", name="改译")
    edit.click()
    expect(button(panel)).to_have_count(0)
    translation = panel.get_by_role("textbox", name="划线译文")
    translation.fill("留好记录，变化就有迹可循。")
    page.keyboard.press("Control+Enter")
    expect(panel.get_by_text("划线译文已更新")).to_be_visible()
    expect(edit).to_be_focused()
    for _ in range(6):
        if button(panel).evaluate("b => b === b.getRootNode().activeElement"):
            break
        page.keyboard.press("Tab")
    expect(button(panel)).to_be_focused()
    fits(panel)
    bridge["practice"] = "offline"
    page.keyboard.press("Enter")
    expect(panel.get_by_text("请打开 Sip 后重试。")).to_be_visible()
    expect(note).to_have_value("修改译文不会提交这句批注")
    expect(panel.get_by_text("留好记录，变化就有迹可循。")).to_be_visible()
    bridge["practice"] = "ready"
    button(panel).dblclick()
    expect(panel.get_by_text("已发送到 Sip", exact=True)).to_be_visible()
    expect(note).to_have_value("修改译文不会提交这句批注")
    assert bridge["attempts"] == [{"id": "1"}] * 6, bridge["attempts"]
    assert len(bridge["edits"]) == 1 and not bridge["edits"][0].get("note")
    fits(panel)
    page.screenshot(path=evidence / "03-after-revision.png")
    print("PASS persisted second citation, manual translation, unsaved note, one click and keyboard practice")

    # 离开网页超过连击保护时间，回来继续写，然后在同一张卡片里再练一次。
    other = page.context.new_page()
    other.bring_to_front()
    other.wait_for_timeout(700)
    page.bring_to_front()
    other.close()
    expect(note).to_have_value("修改译文不会提交这句批注")
    note.fill("练完想到的新问题")
    bridge["practice"] = "late"
    bridge["release"].clear()
    button(panel).click()
    expect(button(panel)).to_have_attribute("aria-disabled", "true")
    bridge["release"].set()
    expect(panel.get_by_text("已发送到 Sip", exact=True)).to_be_visible()
    expect(note).to_have_value("练完想到的新问题")
    assert bridge["attempts"] == [{"id": "1"}] * 7, bridge["attempts"]
    assert len(bridge["edits"]) == 1 and len(bridge["writes"]) == 1
    page.screenshot(path=evidence / "03b-return-and-repeat.png")
    page.keyboard.press("Escape")
    expect(panel).to_be_hidden()
    print("PASS same card is reusable on return without automatic save or extra requests")


def check_stale(page, bridge, evidence):
    bridge["mode"] = "failure"
    bridge["practice"] = "late"
    bridge["release"].clear()
    card = select(page, "#quote-first")
    card.get_by_role("button", name="保存原文", exact=True).click()
    expect(card.get_by_text("原文已保存")).to_be_visible()
    button(card).click()
    expect(button(card)).to_have_attribute("aria-disabled", "true")
    page.keyboard.press("Escape")
    expect(card).to_be_hidden()
    bridge["mode"] = "success"
    mode(page, "仅译")
    line = page.locator("#para-one > .sip-ext-tr")
    expect(line).to_have_text(PRIMARY)
    select_translated_range(line, 1, 4)
    card = page.get_by_role("dialog", name="保存双语段落")
    card.get_by_role("button", name="保存整段双语").click()
    expect(card.get_by_text("已保存整段双语")).to_be_visible()
    assert bridge["attempts"][-1] == {"id": "2"}
    with page.context.expect_event("requestfinished", predicate=lambda r: r.url.endswith("/api/ext/highlight/practice")):
        bridge["release"].set()
    bridge["practice"] = "ready"
    page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")
    expect(card.get_by_text("已发送到 Sip", exact=True)).to_have_count(0)
    fits(card)
    button(card).click()
    expect(card.get_by_text("已发送到 Sip", exact=True)).to_be_visible()
    assert bridge["attempts"][7:] == [{"id": "2"}, {"id": "3"}]
    assert len(bridge["writes"]) == 3 and bridge["writes"][-1]["quoteZh"] == PRIMARY
    page.screenshot(path=evidence / "04-bilingual.png")
    print("PASS original-only practice and late response never reaches a different saved bilingual paragraph")


def run(extension, evidence):
    evidence.mkdir(parents=True, exist_ok=True)
    with fixture_server() as (origin, bridge), TemporaryDirectory(prefix="sip-practice-mv3-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="zh-CN", viewport={"width": 320, "height": 495},
            ignore_default_args=["--disable-extensions"],
            args=[
                f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                f"--proxy-server={origin}", "--proxy-bypass-list=<-loopback>",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking", "--disable-component-update",
                "--disable-quic", "--disable-sync", "--no-first-run",
            ],
        )
        page = context.pages[0]
        context.set_default_timeout(6000)
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            set_settings(worker, origin)
            open_article(page, origin)
            check_saved(page, bridge, evidence)
            page.emulate_media(color_scheme="dark")
            check_restored(page, bridge, evidence)
            check_stale(page, bridge, evidence)
        except Exception:
            page.screenshot(path=evidence / "failure.png")
            raise
        finally:
            bridge["release"].set()
            context.close()


if __name__ == "__main__":
    parser = ArgumentParser(description="核验网页划线考考我")
    parser.add_argument("--extension", type=Path, default=Path(".output/chrome-mv3"))
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    run(args.extension.resolve(), args.evidence.resolve())
