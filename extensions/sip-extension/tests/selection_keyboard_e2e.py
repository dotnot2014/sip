"""
[INPUT]: 已构建的 Chrome MV3、合成网页和回环测试服务。
[OUTPUT]: 核对窄窗选区卡的键盘导航、快捷键和批注草稿。
[POS]: 复用阅读测试服务和窗口隔离，执行真实扩展的选区流程。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
from pathlib import Path
from tempfile import TemporaryDirectory
import time

from playwright.sync_api import expect, sync_playwright

from e2e_harness import install_fast_screenshot_patch
from reading_e2e import LONG_ZH, ONE_ZH, QUOTE, fixture_server, mode, set_settings


def select_translated_range(translation, start, length):
    translation.evaluate("""(node, [offset, length]) => {
      node.scrollIntoView({block: "end"});
      const range = document.createRange();
      range.setStart(node.firstChild, offset);
      range.setEnd(node.firstChild, offset + length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      node.dispatchEvent(new MouseEvent("mouseup", {bubbles: true, button: 0}));
    }""", [start, length])


def test_keyboard_entry(page, fixture, evidence):
    page.set_viewport_size({"width": 760, "height": 620})
    page.goto(fixture.origin + "/article")
    expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
    dialog = page.get_by_role("dialog", name="Sip 语境查词与高亮")
    page.locator("#quote-second").evaluate("node => getSelection().collapse(node.firstChild, 0)")
    for _ in range(33):
        page.keyboard.press("Shift+ArrowRight")
    expect(dialog).to_have_count(0)
    assert page.evaluate("getSelection().toString()") == QUOTE[:33]
    page.keyboard.press("Alt+Enter")
    expect(dialog).to_be_focused()
    expect(dialog.get_by_role("button", name="高亮保存")).to_be_enabled()
    assert fixture.bodies("/api/ext/lookup")[-1]["text"] == QUOTE[:33].strip()
    page.screenshot(path=evidence / "10-selection-keyboard-entry.png")
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)

    for control in ("#fixture-input", "#fixture-editor"):
        if control == "#fixture-editor":
            page.evaluate("""() => {
              const editor = document.createElement("div");
              editor.id = "fixture-editor";
              editor.contentEditable = "plaintext-only";
              document.querySelector("main").append(editor);
            }""")
        field = page.locator(control)
        field.fill("Native keyboard input")
        field.press("Home")
        field.press("Shift+ArrowRight")
        field.evaluate("""el => {
          el.addEventListener("keydown", ev => {
            if (ev.altKey && ev.key === "Enter") el.dataset.nativeShortcut = String(!ev.defaultPrevented);
          });
        }""")
        field.press("Alt+Enter")
        expect(field).to_have_attribute("data-native-shortcut", "true")
        expect(dialog).to_have_count(0)

    mode(page, "仅译")
    translation = page.locator("#para-one > .sip-ext-tr")
    expect(translation).to_have_text(ONE_ZH)
    translation.evaluate("""node => {
      document.activeElement.blur();
      getSelection().collapse(node.firstChild, 0);
    }""")
    for _ in range(4):
        page.keyboard.press("Shift+ArrowRight")
    assert page.evaluate("getSelection().toString()") == ONE_ZH[:4]
    translated_card = page.get_by_role("dialog", name="保存双语段落")
    expect(translated_card).to_have_count(0)
    page.keyboard.press("Alt+Enter")
    expect(translated_card).to_be_focused()
    expect(translated_card.get_by_role("button", name="保存整段双语")).to_be_enabled()
    print("PASS native selection grows with Shift+Arrow and Alt+Enter opens on original or translated reading text")


def expect_companion_opened(page, worker, timeout_ms=5000):
    deadline = time.monotonic() + timeout_ms / 1000.0
    while time.monotonic() < deadline:
        if page.locator("#sip-ext-companion-drawer-host").count() == 1:
            return
        panel_count = worker.evaluate(
            "() => chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] }).then(xs => xs.length)"
        )
        if panel_count >= 1:
            return
        page.wait_for_timeout(100)
    raise AssertionError("Timed out waiting for Sip companion drawer or native side panel to open")


def test_selection_action_modes(extension, evidence, shared_context=None, shared_worker=None):
    def _exec(context, worker, fixture):
        set_settings(worker, fixture.origin, selectionActionMode="off")
        page = context.pages[0]
        page.set_viewport_size({"width": 960, "height": 720})
        page.goto(fixture.origin + "/article")
        expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
        # 默认关闭：鼠标拖选不弹操作条或词卡，也不发送 lookup
        select_translated_range(page.locator("#quote-second"), 0, 20)
        page.wait_for_timeout(200)
        expect(page.locator("#sip-ext-popover-host")).to_have_count(0)
        assert len(fixture.bodies("/api/ext/lookup")) == 0
        # Alt+T 直接翻译选中文本
        page.keyboard.press("Alt+T")
        dialog = page.get_by_role("dialog", name="Sip 语境查词与高亮")
        expect(dialog).to_be_visible()
        assert len(fixture.bodies("/api/ext/lookup")) == 1
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        # Alt+Q 引用选中文本打开伴读抽屉或原生侧栏
        select_translated_range(page.locator("#quote-second"), 0, 20)
        page.keyboard.press("Alt+Q")
        expect_companion_opened(page, worker)
        print("PASS selectionActionMode=off blocks popup/lookup and Alt+T/Alt+Q work")

        # 开启操作条：先显示 [划线 | 翻译 | AI 问答]，点击再划线、翻译或问 AI
        set_settings(worker, fixture.origin, selectionActionMode="toolbar")
        page.reload()
        expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
        before = len(fixture.bodies("/api/ext/lookup"))
        select_translated_range(page.locator("#quote-second"), 8, 22)
        toolbar = page.get_by_role("toolbar", name="选区操作")
        expect(toolbar).to_be_visible()
        expect(toolbar.get_by_role("button", name="划线")).to_be_visible()
        expect(toolbar.get_by_role("button", name="AI 问答")).to_be_visible()
        expect(toolbar.get_by_role("button", name="翻译")).to_be_visible()
        assert len(fixture.bodies("/api/ext/lookup")) == before
        page.screenshot(path=evidence / "11-selection-action-toolbar.png")
        toolbar.get_by_role("button", name="翻译").click()
        expect(dialog).to_be_visible()
        assert len(fixture.bodies("/api/ext/lookup")) == before + 1
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        # 快捷划线 + 写点想法
        select_translated_range(page.locator("#quote-second"), 0, 20)
        expect(toolbar).to_be_visible()
        toolbar.get_by_role("button", name="划线").click()
        hl_host = page.locator("#sip-ext-popover-host")
        expect(hl_host.get_by_text("已划线")).to_be_visible()
        expect(hl_host.get_by_role("button", name="写点想法")).to_be_visible()
        hl_host.get_by_role("button", name="写点想法").click()
        note_input = hl_host.get_by_role("textbox", name="想法与批注")
        expect(note_input).to_be_visible()
        note_input.fill("快捷想法")
        note_input.press("Enter")
        expect(hl_host.get_by_text("已存入 Sip 笔记")).to_be_visible()
        assert fixture.bodies("/api/ext/highlight/update")[-1]["note"] == "快捷想法"
        page.keyboard.press("Escape")
        expect(hl_host).to_have_count(0)
        select_translated_range(page.locator("#quote-second"), 0, 20)
        expect(toolbar).to_be_visible()
        toolbar.get_by_role("button", name="AI 问答").click()
        expect(toolbar).to_have_count(0)
        expect_companion_opened(page, worker)
        print("PASS selectionActionMode=toolbar defers lookup until click and quotes into AI")

    if shared_context is not None and shared_worker is not None:
        fixture = shared_context._sip_fixture
        _exec(shared_context, shared_worker, fixture)
        return
    with fixture_server() as fixture, TemporaryDirectory(prefix="sip-selection-modes-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="en-US",
            viewport={"width": 960, "height": 720},
            ignore_default_args=["--disable-extensions"],
            args=[
                f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                f"--proxy-server={fixture.origin}", "--proxy-bypass-list=<-loopback>",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking", "--disable-component-update",
                "--disable-quic", "--disable-sync", "--no-first-run",
            ],
        )
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            _exec(context, worker, fixture)
        finally:
            context.close()


def run(extension, evidence, include_action_modes=False):
    install_fast_screenshot_patch()
    evidence.mkdir(parents=True, exist_ok=True)
    with fixture_server() as fixture, TemporaryDirectory(prefix="sip-selection-keyboard-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="en-US",
            viewport={"width": 390, "height": 500},
            ignore_default_args=["--disable-extensions"],
            args=[
                f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                f"--proxy-server={fixture.origin}", "--proxy-bypass-list=<-loopback>",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking", "--disable-component-update",
                "--disable-quic", "--disable-sync", "--no-first-run", "--enable-caret-browsing",
            ],
        )
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            set_settings(worker, fixture.origin)
            page = context.pages[0]
            page.goto(fixture.origin + "/article")
            mode(page, "仅译")
            translation = page.locator("#para-one > .sip-ext-tr")
            expect(translation).to_have_text(ONE_ZH)

            # 窄视口靠底部打开卡片，验证真实 Tab 顺序和控件可见性。
            translation.evaluate("""node => {
              const padding = document.createElement("div");
              padding.style.height = "650px";
              node.closest("article").prepend(padding);
              document.body.style.paddingBottom = "600px";
            }""")
            selected = "原链接保留"
            select_translated_range(translation, ONE_ZH.index(selected), len(selected))
            card = page.get_by_role("dialog", name="保存双语段落")
            expect(card).to_be_visible()
            page.keyboard.press("Tab")
            expect(card.get_by_role("button", name="关闭 (Esc)")).to_be_focused()
            page.keyboard.press("Tab")
            expect(card.get_by_role("button", name="复制所选文字")).to_be_focused()
            page.keyboard.press("Tab")
            save_excerpt = card.get_by_role("button", name="保存整段双语")
            expect(save_excerpt).to_be_focused()
            bounds = save_excerpt.bounding_box()
            assert bounds and bounds["y"] + bounds["height"] <= 500

            # 页面可在捕获阶段抢键。扩展对自己的已识别快捷键应先处理。
            page.evaluate("""() => {
              window.siteKeys = [];
              document.addEventListener("keydown", event => {
                if (event.key === "h" || event.key === "Escape") {
                  window.siteKeys.push(event.key);
                  event.stopImmediatePropagation();
                }
              }, true);
            }""")
            page.keyboard.press("h")
            expect(card.get_by_text("已保存整段双语")).to_be_visible()
            note = card.get_by_role("textbox", name="批注")
            expect(note).to_be_focused()
            page.keyboard.type("hold this draft")
            expect(note).to_have_value("hold this draft")
            page.keyboard.press("Escape")
            expect(note).to_be_focused()
            expect(note).to_have_value("hold this draft")
            assert not fixture.bodies("/api/ext/highlight/update")

            page.keyboard.press("Enter")
            expect(card.get_by_text("批注已保存")).to_be_visible()
            expect(note).to_be_focused()
            assert fixture.bodies("/api/ext/highlight/update") == [{"id": "fixture-highlight-1", "note": "hold this draft"}]
            page.screenshot(path=evidence / "08-selection-keyboard-note.png")
            page.keyboard.press("Escape")
            expect(card).to_have_count(0)
            assert page.evaluate("window.siteKeys") == []
            print("PASS keyboard focus, shortcut ownership and note draft in narrow viewport")

            page.set_viewport_size({"width": 320, "height": 290})
            page.goto(fixture.origin + "/long")
            mode(page, "仅译")
            translation = page.locator("#long-paragraph > .sip-ext-tr")
            expect(translation).to_have_text(LONG_ZH)
            select_translated_range(translation, len(LONG_ZH) - 240, 240)
            expect(card).to_be_visible()
            page.keyboard.press("Tab")
            expect(card.get_by_role("button", name="关闭 (Esc)")).to_be_focused()
            page.keyboard.press("Tab")
            content = card.get_by_role("region", name="卡片内容")
            expect(content).to_be_focused()
            assert content.evaluate("el => el.scrollHeight > el.clientHeight && el.scrollWidth === el.clientWidth")
            page.keyboard.press("PageDown")
            page.wait_for_function("document.querySelector('#sip-ext-popover-host').shadowRoot.querySelector('.body').scrollTop > 0")
            page.keyboard.press("Tab")
            copy = card.get_by_role("button", name="复制所选文字")
            expect(copy).to_be_focused()
            bounds = copy.bounding_box()
            assert bounds and bounds["y"] + bounds["height"] <= 290
            page.screenshot(path=evidence / "09-selection-keyboard-scroll.png")
            print("PASS long excerpt scrolls with Page Down and retains visible footer actions")
            test_keyboard_entry(page, fixture, evidence)
            assert not any(":41937" in target for target in fixture.blocked)
            if include_action_modes:
                fixture.calls.clear()
                context._sip_fixture = fixture
                test_selection_action_modes(extension, evidence, shared_context=context, shared_worker=worker)
        finally:
            context.close()


if __name__ == "__main__":
    parser = ArgumentParser(description="核对扩展选区卡的真实键盘交互")
    parser.add_argument("--extension", type=Path, default=Path(".output/chrome-mv3"))
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    run(args.extension.resolve(), args.evidence.resolve(), include_action_modes=True)
