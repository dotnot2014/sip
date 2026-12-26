"""
[INPUT]: 已构建的 Chrome MV3 扩展和 Playwright 自带的 Chromium。
[OUTPUT]: 显式打开悬浮球，核对划线的批注框、译文摘录、逐段翻译、连接重试和剪藏回执。
[POS]: 使用临时浏览器配置和不转发请求的测试代理，完全隔离真实 Sip 与用户浏览器。
[PROTOCOL]: Update this header on change, then check AGENTS.md

运行示例：
  "$(head -1 "$(command -v playwright)" | cut -c3-)" tests/reading_e2e.py \
    --extension .output/chrome-mv3 --evidence "$SIP_EXT_EVIDENCE"
"""
from argparse import ArgumentParser
from collections import Counter
from contextlib import contextmanager
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Lock, Thread
from urllib.parse import parse_qs, urljoin, urlsplit

from playwright.sync_api import expect, sync_playwright

from e2e_harness import install_fast_screenshot_patch, is_fast_mode


TOKEN = "sip-reading-fixture-only"
QUOTE = "A clear record makes the change easier to follow"
FIRST = "The first source introduction"
SECOND = "The second source introduction"
PARA_ONE = "This article preserves its native reference link and a complete English opening paragraph."
PARA_TWO = "A short downstream paragraph remains readable when its machine translation is unavailable."
OLD = "Old harbor route observation waits on a delayed machine translation result."
NEW = "New garden route observation replaces the recycled paragraph without preserving the old text."
REPLACED = "Same route paragraph replacement contains fresh measurements from a different instrument."
OLD_ZH = "迟到的旧码头译文"
NEW_ZH = "花园新页面译文"
REPLACED_ZH = "同页换段后的译文"
ONE_ZH = "首段完成，原链接保留。"
TWO_ZH = "重试成功，第二段翻译完成。"
CLIP_ID = "fixture-article-001"
LONG_ORIG = "The source paragraph is short. The returned translation is intentionally much longer than the notes limit."
LONG_ZH = "超长译文示例，仍可选中复制这一小段。" * 600
SHIFT_TEXT = "A solitary Shift press should translate the current paragraph without moving the pointer."
SHIFT_HTML = f"""
<article><p id="shift-paragraph">{SHIFT_TEXT}</p></article>
<input id="typing" aria-label="Input with focus">
<button id="other-focus">Another focused control</button>
"""
ARTICLE_HTML = f"""
<article>
  <p id="quote-block">
    {FIRST} is about the early report: <span id="quote-first">{QUOTE}</span> when revising the early report.
    <br>
    {SECOND} is about the independent result: <span id="quote-second">{QUOTE}</span> when revising the independent result.
  </p>
  <p id="para-one">{PARA_ONE} <a id="original-link" href="/references">Reference table</a></p>
  <p id="para-two">{PARA_TWO}</p>
</article>
<input id="fixture-input" aria-label="Reading note field">
"""
DYNAMIC_HTML = f"""
<article><p id="recycled">{OLD}</p></article>
<button id="navigate">Next route</button><button id="replace">Replace paragraph</button>
<script>
const target = document.querySelector("#recycled");
document.querySelector("#navigate").onclick = () => {{
  history.pushState({{}}, "", "/dynamic-b");
  target.firstChild.textContent = {json.dumps(NEW)};
}};
document.querySelector("#replace").onclick = () => {{
  const original = target.querySelector(".sip-ext-orig") ?? target;
  original.firstChild.textContent = {json.dumps(REPLACED)};
}};
</script>"""
PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Reading integration fixture</title>
<meta name="author" content="Fixture author">
<meta property="og:site_name" content="Fixture journal">
<meta name="description" content="Fixture description">
<style>
body {{margin:24px 44px;font:18px/1.65 system-ui;background:#fffdf8;color:#272520}}
article {{max-width:1080px}} p {{margin:24px 0}} a {{color:#194ba0}}
</style></head><body><main>{body}</main></body></html>"""


class Fixture:
    def __init__(self):
        self.origin = ""
        self.lock = Lock()
        self.calls = []
        self.blocked = []
        self.highlights = []
        self.translations = Counter()
        self.old_started = Event()
        self.release_old = Event()
        self.old_sent = Event()
        self.clip_opened = Event()
        self.bridge_disconnected = Event()

    def capture(self, method, path, body):
        with self.lock:
            self.calls.append((method, path, body))
            return sum(1 for verb, endpoint, _ in self.calls if verb == method and endpoint == path)

    def bodies(self, path):
        with self.lock:
            return [body for method, endpoint, body in self.calls if method == "POST" and path == endpoint]

    def translation(self, text):
        with self.lock:
            self.translations[text] += 1
            attempt = self.translations[text]
        if text == LONG_ORIG:
            return LONG_ZH
        if text == OLD:
            self.old_started.set()
            if not self.release_old.wait(12):
                raise RuntimeError("页面切换测试没有释放旧译文")
            return OLD_ZH
        if text == NEW:
            return NEW_ZH
        if text == REPLACED:
            return REPLACED_ZH
        if PARA_ONE in text:
            return ONE_ZH
        if PARA_TWO in text:
            return None if attempt == 1 else TWO_ZH
        return "合成段落译文。"


@contextmanager
def fixture_server():
    fixture = Fixture()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def response(self, status, data, mime="application/json; charset=utf-8"):
            raw = data.encode() if isinstance(data, str) else json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Sip-Extension")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def do_CONNECT(self):
            # 绝不建立隧道或转发流量。此测试进程只接收 Chromium 发来的回环请求。
            with fixture.lock:
                fixture.blocked.append(self.path)
            self.response(403, {"error": "isolated fixture"})

        def route(self):
            # Chromium 以 HTTP 代理方式发来绝对 URL。只允许自己的随机端口。
            url = urlsplit(self.path)
            if url.scheme != "http" or f"http://{url.netloc}" != fixture.origin:
                with fixture.lock:
                    fixture.blocked.append(url.netloc or self.path.split("?", 1)[0])
                self.response(403, {"error": "isolated fixture"})
                return
            path = url.path
            if self.command == "OPTIONS":
                self.response(200, {})
                return
            if not path.startswith("/api/"):
                if path in ("/article", "/dynamic-a", "/dynamic-b", "/references", "/long", "/shift"):
                    if path == "/long":
                        body = f'<article><p id="long-paragraph">{LONG_ORIG}</p></article>'
                    elif path == "/shift":
                        body = SHIFT_HTML
                    else:
                        body = DYNAMIC_HTML if path.startswith("/dynamic") else ARTICLE_HTML
                    self.response(200, PAGE.format(body=body), "text/html; charset=utf-8")
                else:
                    self.response(404, {})
                return

            if path == "/api/ext/auto-pair" and self.headers.get("X-Sip-Extension") == "1":
                fixture.capture(self.command, path, {})
                self.response(200, {"ok": True, "token": TOKEN, "url": fixture.origin})
                return
            if self.headers.get("Authorization") != f"Bearer {TOKEN}":
                self.response(403, {"error": "test pairing required"})
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length)) if length else {}
            count = fixture.capture(self.command, path, body)
            if path == "/api/ext/handshake":
                if fixture.bridge_disconnected.is_set():
                    self.response(503, {"ok": False, "error": "fixture unavailable"})
                    return
                reply = {"ok": True, "app": "Sip fixture", "protocolVersion": 4}
            elif path == "/api/ext/lookup":
                reply = {"ok": True, "mode": "translate", "translation": "第二处引文的语境译文。"}
            elif path == "/api/ext/vocab/index":
                reply = {"ok": True, "items": []}
            elif path == "/api/ext/highlights/by-url":
                source = parse_qs(url.query).get("url", [""])[0]
                with fixture.lock:
                    items = [highlight for highlight in fixture.highlights if highlight["sourceUrl"] == source]
                reply = {"ok": True, "highlights": items}
            elif path == "/api/ext/highlight/add":
                item = {**body, "id": f"fixture-highlight-{count}", "createdAt": count}
                with fixture.lock:
                    fixture.highlights.append(item)
                reply = {"ok": True, "highlight": item}
            elif path == "/api/ext/highlight/update":
                with fixture.lock:
                    item = next(h for h in fixture.highlights if h["id"] == body["id"])
                    item["note"] = body["note"]
                reply = {"ok": True}
            elif path == "/api/ext/translate":
                texts = body["texts"]
                reply = {"ok": True, "engine": "fixture", "translations": [fixture.translation(text) for text in texts]}
            elif path == "/api/clip/ingest":
                reply = {"ok": True, "articleId": CLIP_ID}
            elif path == "/api/ext/clip/open":
                if count == 1:
                    self.response(409, {"ok": False, "error": "fixture asks for open retry"})
                    return
                reply = {"ok": True, "articleId": CLIP_ID}
            else:
                self.response(404, {"error": f"unexpected fixture path {path}"})
                return
            self.response(200, reply)
            if path == "/api/ext/translate" and OLD in body["texts"]:
                fixture.old_sent.set()
            if path == "/api/ext/clip/open":
                fixture.clip_opened.set()

        do_GET = route
        do_POST = route
        do_OPTIONS = route

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        fixture.origin = f"http://127.0.0.1:{server.server_port}"
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield fixture
        finally:
            fixture.release_old.set()
            server.shutdown()
            thread.join()


def set_settings(worker, origin, **options):
    worker.evaluate(
        """([origin, token, options]) => chrome.storage.local.set({
          sip_ext_settings_v1: {
            bridgeUrl: origin, token, enabled: true, offlineFallbackEnabled: false,
            vocabHighlightEnabled: false, webHighlightsEnabled: true,
            showFloatingPill: true, imageTranslateHover: false, selectionActionMode: "instant", ...options,
          },
        })""",
        [origin, TOKEN, options],
    )


def open_menu(page):
    page.get_by_role("button", name="Sip 快捷菜单").click()
    expect(page.get_by_role("menu", name="Sip 快捷控制")).to_be_visible()


def mode(page, label):
    open_menu(page)
    page.get_by_role("button", name=label, exact=True).click()


def drag_text(page, target, text, offset=0):
    target.evaluate("el => el.scrollIntoView({block: 'start', inline: 'nearest', behavior: 'instant'})")
    ends = target.evaluate("""(el, bounds) => {
      const leaf = el.firstChild, range = document.createRange();
      const at = i => {
        range.setStart(leaf, i);
        range.setEnd(leaf, i + 1);
        return range.getBoundingClientRect().toJSON();
      };
      return [at(bounds[0]), at(bounds[1])];
    }""", [offset, offset + len(text) - 1])
    start, end = ends
    x, y = start["left"] + 0.3, start["top"] + start["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(end["right"] - 0.25, end["top"] + end["height"] / 2, steps=2 if is_fast_mode() else 16)
    page.mouse.up()
    actual = page.evaluate("getSelection().toString().trim()")
    assert actual == text, (text, actual)


def highlighted_second(page):
    page.wait_for_function(
        """quote => {
          const range = [...(CSS.highlights.get("sip-hl-amber") ?? [])][0];
          if (!range || range.toString() !== quote) return false;
          const mark = range.getBoundingClientRect();
          const second = document.querySelector("#quote-second").getBoundingClientRect();
          return Math.abs(mark.top - second.top) < 3 && Math.abs(mark.left - second.left) < 3;
        }""",
        arg=QUOTE,
    )


def test_highlight(page, fixture, evidence):
    page.goto(fixture.origin + "/article")
    expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
    drag_text(page, page.locator("#quote-second"), QUOTE)
    card = page.get_by_role("dialog", name="Sip 语境查词与高亮")
    expect(card.get_by_role("button", name="高亮保存")).to_be_enabled()
    lookup = fixture.bodies("/api/ext/lookup")[-1]
    assert lookup["text"] == QUOTE
    assert SECOND in lookup["sentence"] and FIRST not in lookup["sentence"], lookup
    field = page.get_by_role("textbox", name="Reading note field")
    field.focus()
    page.keyboard.press("h")
    expect(field).to_have_value("h")
    assert fixture.bodies("/api/ext/highlight/add") == [], "输入框里不应触发高亮快捷键"
    expect(card).to_be_visible()
    field.blur()
    page.keyboard.press("h")
    expect(card.get_by_role("button", name="定位原文")).to_be_visible()
    saved, = fixture.bodies("/api/ext/highlight/add")
    assert saved["sourceUrl"] == page.url and saved["quoteOrig"] == QUOTE
    anchor = json.loads(saved["anchorJson"])
    assert anchor["quote"]["exact"] == QUOTE and SECOND in anchor["sentence"], anchor
    highlighted_second(page)
    page.screenshot(path=evidence / "01-second-quote-saved.png")

    page.reload()
    highlighted_second(page)
    open_menu(page)
    page.get_by_role("button", name=QUOTE, exact=True).click()
    highlighted_second(page)
    note = page.get_by_role("dialog", name="已保存划线批注")
    expect(note).to_be_visible()
    page.screenshot(path=evidence / "02-second-quote-restored.png")
    page.keyboard.press("Escape")
    expect(note).to_be_hidden()
    expect(page.locator("#sip-ext-hl-pulse")).to_have_count(0)


def test_highlight_geometry(page, fixture, evidence):
    def jump():
        open_menu(page)
        page.get_by_role("button", name=QUOTE, exact=True).click()

    pulse = page.locator("#sip-ext-hl-pulse")
    note = page.get_by_role("dialog", name="已保存划线批注")
    jump()
    expect(pulse).to_be_visible()
    initial = pulse.bounding_box()
    assert initial
    page.locator("#quote-block").evaluate("p => p.style.marginTop = '145px'")
    page.wait_for_function("""initialTop => {
      const ring = document.querySelector("#sip-ext-hl-pulse")?.getBoundingClientRect();
      const quote = document.querySelector("#quote-second").getBoundingClientRect();
      return ring && Math.abs(quote.top - ring.top - 3) < 3 && ring.top > initialTop + 60;
    }""", arg=initial["y"])
    page.screenshot(path=evidence / "02b-highlight-follows-reflow.png")
    page.evaluate("""() => {
      document.body.style.minHeight = '2200px';
      window.scrollTo(0, 700);
    }""")
    expect(pulse).to_have_count(0)
    expect(note).to_be_hidden()
    page.evaluate("window.scrollTo(0, 0)")
    highlighted_second(page)

    jump()
    expect(pulse).to_be_visible()
    page.evaluate("history.pushState({}, '', '/article-next')")
    expect(pulse).to_have_count(0)
    expect(note).to_be_hidden()
    page.wait_for_function("""() => !CSS.highlights.has("sip-hl-amber")""")
    page.goto(fixture.origin + "/article")
    highlighted_second(page)


def test_shift_translation(page, fixture, evidence):
    page.bring_to_front()
    page.goto(fixture.origin + "/shift")
    expect(page.locator(".sip-ext-root").first).to_be_attached()
    paragraph = page.locator("#shift-paragraph")
    paragraph.hover()

    page.locator("#typing").focus()
    page.keyboard.press("Shift+A")
    expect(page.locator("#typing")).to_have_value("A")
    page.locator("#other-focus").focus()
    page.keyboard.press("Shift")
    page.locator("#other-focus").evaluate("(button) => button.blur()")
    page.keyboard.press("Control+Shift+ArrowRight")
    page.keyboard.press("Shift+Control+ArrowRight")
    page.evaluate("getSelection().removeAllRanges()")
    assert fixture.translations[SHIFT_TEXT] == 0

    # 键盘按下后保持鼠标静止。译文必须在松开 Shift 前出现。
    page.keyboard.down("Shift")
    try:
        expect(paragraph.locator(".sip-ext-tr")).to_have_text("合成段落译文。")
        paragraph.hover(position={"x": 5, "y": 4})
        page.wait_for_timeout(300)
        expect(paragraph.locator(".sip-ext-tr")).to_have_text("合成段落译文。")
        assert fixture.translations[SHIFT_TEXT] == 1
    finally:
        page.keyboard.up("Shift")
    page.screenshot(path=evidence / "02d-shift-paragraph.png")


def test_popup_reconnect(context, worker, manifest, fixture, evidence):
    popup = context.new_page()
    fixture.bridge_disconnected.set()
    try:
        extension_id = urlsplit(worker.url).netloc
        popup.goto(f"chrome-extension://{extension_id}/{manifest['action']['default_popup']}")
        expect(popup.locator(".conn-dot.off")).to_be_visible()
        expect(popup.get_by_role("button", name="连接本机 Sip")).to_be_visible()
        popup.screenshot(path=evidence / "02e-popup-disconnected.png")
        fixture.bridge_disconnected.clear()
        popup.get_by_role("button", name="连接本机 Sip").click()
        expect(popup.locator(".conn-dot.ok")).to_be_visible()
        expect(popup.get_by_role("button", name="连接本机 Sip")).to_have_count(0)
        assert fixture.bodies("/api/ext/auto-pair") == [{}]
    finally:
        fixture.bridge_disconnected.clear()
        popup.close()


def test_translation(page, evidence):
    open_menu(page)
    page.get_by_role("button", name=QUOTE, exact=True).click()
    pulse = page.locator("#sip-ext-hl-pulse")
    expect(pulse).to_be_visible()
    mode(page, "仅译")
    first = page.locator("#para-one")
    second = page.locator("#para-two")
    link = page.locator("#original-link")
    expect(first.get_by_text(ONE_ZH, exact=True)).to_be_visible()
    expect(link).to_be_hidden()
    expect(page.locator("#quote-second")).to_be_hidden()
    expect(pulse).to_have_count(0)
    compare_quote = page.locator("#quote-block > .sip-ext-tr")
    compare_quote.click()
    expect(page.locator("#quote-second")).to_be_visible()
    highlighted_second(page)
    compare_quote.click()
    expect(page.locator("#quote-second")).to_be_hidden()
    retry = second.get_by_role("button", name="重试本段")
    expect(retry).to_be_visible()
    expect(second).to_contain_text(PARA_TWO, use_inner_text=True)
    page.screenshot(path=evidence / "03-partial-translation-keeps-original.png")
    retry.click()
    expect(second.get_by_text(TWO_ZH, exact=True)).to_be_visible()
    expect(second).not_to_contain_text(PARA_TWO, use_inner_text=True)
    first.get_by_text(ONE_ZH, exact=True).click()
    expect(link).to_be_visible()
    expect(link).to_have_attribute("href", "/references")
    page.screenshot(path=evidence / "04-compare-original-link.png")
    first.get_by_text(ONE_ZH, exact=True).click()
    expect(link).to_be_hidden()
    mode(page, "原文")
    expect(link).to_be_visible()
    expect(link).to_have_attribute("href", "/references")
    expect(first.get_by_text(ONE_ZH, exact=True)).to_have_count(0)


def test_translated_excerpt(page, fixture, evidence):
    mode(page, "仅译")
    translation = page.locator("#para-one > .sip-ext-tr")
    expect(translation).to_have_text(ONE_ZH)
    expect(page.locator("#para-two").get_by_text(TWO_ZH, exact=True)).to_be_visible()
    prior_lookup = len(fixture.bodies("/api/ext/lookup"))
    prior_translate = len(fixture.bodies("/api/ext/translate"))
    selected = "原链接保留"
    drag_text(page, translation, selected, ONE_ZH.index(selected))
    card = page.get_by_role("dialog", name="保存双语段落")
    expect(card.get_by_text(selected, exact=True)).to_be_visible()
    expect(card.get_by_text("保存本段的完整原文和现有译文。", exact=True)).to_be_visible()
    expect(page.locator("#original-link")).to_be_hidden()
    page.screenshot(path=evidence / "04b-select-translated-text.png")

    card.get_by_role("button", name="保存整段双语").click()
    expect(card.get_by_text("已保存整段双语", exact=True)).to_have_count(1)
    expect(card.get_by_role("button", name="保存整段双语")).to_have_count(0)
    assert len(fixture.bodies("/api/ext/lookup")) == prior_lookup
    assert len(fixture.bodies("/api/ext/translate")) == prior_translate
    saved = fixture.bodies("/api/ext/highlight/add")[-1]
    assert saved["sourceUrl"] == page.url and saved["sourceKind"] == "article"
    assert saved["quoteOrig"] == f"{PARA_ONE} Reference table" and saved["quoteZh"] == ONE_ZH
    anchor = json.loads(saved["anchorJson"])
    assert anchor["quote"]["exact"] == saved["quoteOrig"]
    assert anchor["excerptScope"] == "paragraph"
    assert anchor["sourceLanguage"] == "en" and anchor["translationLanguage"] == "zh-CN"
    assert selected != saved["quoteZh"]

    note_text = "将这一段与参考表对读"
    card.get_by_role("textbox", name="批注").fill(note_text)
    card.get_by_role("button", name="保存批注", exact=True).click()
    expect(card.get_by_text("批注已保存", exact=True)).to_be_visible()
    update, = fixture.bodies("/api/ext/highlight/update")
    assert update == {"id": "fixture-highlight-2", "note": note_text}
    page.screenshot(path=evidence / "04c-bilingual-paragraph-note.png")
    card.get_by_role("button", name="继续阅读").click()
    expect(card).to_be_hidden()

    page.reload()
    page.wait_for_function("""text => [...(CSS.highlights.get("sip-hl-amber") ?? [])]
      .some(range => range.toString().trim() === text)""", arg=saved["quoteOrig"])
    expect(page.locator("#original-link")).to_be_visible()
    open_menu(page)
    page.get_by_role("button", name=saved["quoteOrig"][:48], exact=True).click()
    note = page.get_by_role("dialog", name="已保存划线批注")
    expect(note.get_by_role("textbox", name="批注", exact=True)).to_have_value(note_text)
    expect(note.get_by_text(ONE_ZH, exact=True)).to_be_visible()
    page.screenshot(path=evidence / "04d-bilingual-note-restored.png")
    page.keyboard.press("Escape")

    page.goto(fixture.origin + "/long")
    mode(page, "仅译")
    long_line = page.locator("#long-paragraph > .sip-ext-tr")
    expect(long_line).to_contain_text("超长译文示例")
    before = len(fixture.bodies("/api/ext/highlight/add"))
    # 超高段落直接创建浏览器选区，避免鼠标拖动时产生自动滚动。
    long_line.evaluate("""node => {
      const text = node.firstChild;
      const range = document.createRange();
      const start = text.data.indexOf("仍可选中");
      range.setStart(text, start);
      range.setEnd(text, start + 4);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    }""")
    expect(card.get_by_text("这段过长，无法保存整段。可复制选中文字，或对照原文后选一小段保存。")).to_be_visible()
    expect(card.get_by_role("button", name="复制所选文字")).to_be_visible()
    expect(card.get_by_role("button", name="保存整段双语")).to_have_count(0)
    assert len(fixture.bodies("/api/ext/highlight/add")) == before
    page.screenshot(path=evidence / "04e-oversized-translation-copy.png")


def test_dynamic(page, worker, fixture, evidence):
    set_settings(worker, fixture.origin, autoBilingualDomains=["127.0.0.1"], bilingualDisplayMode="translation-only")
    page.goto(fixture.origin + "/dynamic-a")
    assert fixture.old_started.wait(8), "旧译文请求未发出"
    page.get_by_role("button", name="Next route").click()
    paragraph = page.locator("#recycled")
    expect(paragraph.get_by_text(NEW_ZH, exact=True)).to_be_visible()
    fixture.release_old.set()
    assert fixture.old_sent.wait(3), "旧译文未回包"
    # 等旧请求经后台服务和内容脚本回到页面，确保新段没有被覆盖。
    expect(paragraph.locator(".sip-ext-tr")).to_have_count(1)
    page.wait_for_timeout(250)
    expect(paragraph).not_to_contain_text(OLD_ZH)
    expect(paragraph.get_by_text(NEW_ZH, exact=True)).to_be_visible()

    page.get_by_role("button", name="Replace paragraph").click()
    expect(paragraph.get_by_text(REPLACED_ZH, exact=True)).to_be_visible()
    expect(paragraph).not_to_contain_text(NEW_ZH)
    page.screenshot(path=evidence / "05-dynamic-recycled-paragraph.png")


def click_receipt(page, cdp, label, screenshot=None):
    # 闭合 Shadow DOM 的回执通过 Chromium 无障碍树定位，随后发送真实鼠标点击。
    page.wait_for_function("""() => Array.from(document.querySelectorAll("html > .sip-ext-root"))
      .some(node => node.style.pointerEvents === "none" && node.shadowRoot === null)""")
    for _ in range(24):
        nodes = cdp.send("Accessibility.getFullAXTree")["nodes"]
        button = next((node for node in nodes if not node.get("ignored")
                       and node.get("role", {}).get("value") == "button"
                       and node.get("name", {}).get("value") == label), None)
        if button:
            border = cdp.send("DOM.getBoxModel", {"backendNodeId": button["backendDOMNodeId"]})["model"]["border"]
            if screenshot:
                page.screenshot(path=screenshot)
            page.mouse.click(sum(border[0::2]) / 4, sum(border[1::2]) / 4)
            return
        page.wait_for_timeout(100)
    raise AssertionError(f"未在回执中找到按钮 {label!r}")


def test_clip(page, cdp, fixture, evidence):
    page.goto(fixture.origin + "/article")
    expect(page.get_by_text(ONE_ZH, exact=True)).to_be_visible()
    open_menu(page)
    page.get_by_role("button", name="剪藏到 Sip", exact=True).click()
    click_receipt(page, cdp, "在 Sip 中读", evidence / "06-clip-read-receipt.png")
    click_receipt(page, cdp, "重试", evidence / "07-retry-open-only.png")
    assert fixture.clip_opened.wait(5), "重试未打开已有文章编号"
    page.wait_for_function("""() => !Array.from(document.querySelectorAll("html > .sip-ext-root"))
      .some(node => node.style.pointerEvents === "none" && node.shadowRoot === null)""")
    assert fixture.bodies("/api/ext/clip/open") == [{"articleId": CLIP_ID}, {"articleId": CLIP_ID}]
    clipped, = fixture.bodies("/api/clip/ingest")
    assert clipped["url"] == fixture.origin + "/article" and clipped["openInSip"] is False
    assert clipped.get("siteName") == "Fixture journal" and clipped.get("excerpt") == "Fixture description"
    html = clipped["html"]
    for text in (PARA_ONE, PARA_TWO, QUOTE):
        assert text in html, text

    class Links(HTMLParser):
        def __init__(self):
            super().__init__()
            self.urls = []

        def handle_starttag(self, tag, attrs):
            href = dict(attrs).get("href")
            if tag == "a" and href:
                self.urls.append(urljoin(clipped["url"], href))

    links = Links()
    links.feed(html)
    assert fixture.origin + "/references" in links.urls, links.urls
    for injected in (ONE_ZH, TWO_ZH, "sip-ext-tr", "sip-ext-orig", "重试本段"):
        assert injected not in html, injected


def run(extension, evidence):
    install_fast_screenshot_patch()
    manifest = json.loads((extension / "manifest.json").read_text())
    assert manifest["manifest_version"] == 3 and manifest["background"]["service_worker"]
    evidence.mkdir(parents=True, exist_ok=True)
    with fixture_server() as fixture, TemporaryDirectory(prefix="sip-mv3-reading-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile,
            channel="chromium",
            headless=True,
            locale="en-US",
            viewport={"width": 1240, "height": 840},
            ignore_default_args=["--disable-extensions"],
            args=[
                f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                f"--proxy-server={fixture.origin}", "--proxy-bypass-list=<-loopback>",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking", "--disable-component-update",
                "--disable-quic", "--disable-sync", "--no-first-run",
            ],
        )
        context.set_default_timeout(7000)
        page = context.pages[0]
        stage = "temporary profile and fixture network"
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            assert worker.url.startswith("chrome-extension://")
            # 只向这次新建的扩展配置写入随机端口和合成令牌。跳过真实端口的自动发现。
            set_settings(worker, fixture.origin)
            cdp = context.new_cdp_session(page)
            for stage, test in (
                ("second occurrence, input shortcut guard, and persisted highlight", lambda: test_highlight(page, fixture, evidence)),
                ("highlight follows reflow and clears on scroll or SPA navigation", lambda: test_highlight_geometry(page, fixture, evidence)),
                ("partial translation retry and original link", lambda: test_translation(page, evidence)),
                ("translated selection saves full bilingual paragraph without a second lookup", lambda: test_translated_excerpt(page, fixture, evidence)),
                ("Shift translates only the hovered paragraph outside inputs and shortcuts", lambda: test_shift_translation(page, fixture, evidence)),
                ("late reply and dynamic source replacement", lambda: test_dynamic(page, worker, fixture, evidence)),
                ("original-only clipping and articleId-only receipt", lambda: test_clip(page, cdp, fixture, evidence)),
                ("popup reports disconnection and reconnects from its existing button", lambda: test_popup_reconnect(context, worker, manifest, fixture, evidence)),
            ):
                test()
                print(f"PASS {stage}", flush=True)
            assert not any(":41937" in target for target in fixture.blocked), "extension attempted real Sip discovery"
        except Exception:
            print(f"FAIL {stage}", flush=True)
            page.screenshot(path=evidence / "failure.png")
            raise
        finally:
            context.close()


def main():
    parser = ArgumentParser(description="用隔离 Chromium 和合成测试桩验收 Sip 的阅读链路")
    parser.add_argument("--extension", type=Path, default=Path(__file__).resolve().parents[1] / ".output/chrome-mv3")
    parser.add_argument("--evidence", type=Path, default=os.environ.get("SIP_EXT_EVIDENCE"))
    args = parser.parse_args()
    if args.evidence is None:
        parser.error("请用 --evidence 或 SIP_EXT_EVIDENCE 指定截图目录。")
    run(args.extension.resolve(), args.evidence.resolve())


if __name__ == "__main__":
    main()
