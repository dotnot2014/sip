"""
[INPUT]: Rust 隔离剪藏用例通过标准输入发来临时回环端口和令牌。复用 reading_e2e 的合成文章和鼠标操作。
[OUTPUT]: 可选回放公开快照。验证正文范围握手和公式去重。轻按 Shift、对比、改译、剪藏后练同一句。Rust 对照 SQLite、Markdown 和待打开队列。
[POS]: 仅显式验收时加载已构建的 MV3 包。只模拟段落和选文译文，禁用自动配对和外部网络。
[PROTOCOL]: Update this header on change, then check AGENTS.md

在仓库根目录设置 SIP_EXT_EVIDENCE 为截图输出目录后运行：
  SIP_MV3_E2E_PYTHON="$(head -1 "$(command -v playwright)" | cut -c3-)" \
    cargo test --manifest-path ext/sip-native/Cargo.toml --locked --lib -- \
    --exact browser_reading::integration::extension_clip_roundtrip --nocapture
使用 SIP_MV3_DIR 可指定另一份已构建的 chrome-mv3 目录。
"""
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import time
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from reading_e2e import (
    ARTICLE_HTML, PAGE, QUOTE, SECOND, click_receipt, drag_text, highlighted_second,
    open_menu, set_settings,
)

FORMULA = ('<p>Formula <math><semantics><msup><mi>x</mi><mn>2</mn></msup><mo>+</mo><mn>1</mn>'
           '<annotation encoding="application/x-tex">x^2+1</annotation></semantics></math></p>')
NOTE = "核对第二处引文所说的独立结果"
ADD, UPDATE = "/api/ext/highlight/add", "/api/ext/highlight/update"
CLIP, OPEN = "/api/clip/ingest", "/api/ext/clip/open"
LIST = "/api/ext/highlights/by-url"
TRANSLATION = "/api/ext/highlight/translation"
PRACTICE = "/api/ext/highlight/practice"
SHIFT_RESULT = "初版报告和独立复核都提到，清晰的记录有助于理解变化。"
CHOSEN = "清楚的记录让变化更易于理解。"
ALTERNATIVE = "记录清晰，回看变化就容易了。"
ALLOWED = {ADD, UPDATE, TRANSLATION, PRACTICE, LIST, CLIP, OPEN, "/api/ext/handshake", "/api/ext/vocab/index"}


@contextmanager
def isolated_proxy(port, token, replay=False):
    """只向这个测试进程刚启动的 Sip 转发白名单请求，忽略系统代理。"""
    if not (1024 < port <= 65535 and port != 41937 and token):
        raise ValueError("必须使用临时 Sip 端口和令牌")
    bridge = f"http://127.0.0.1:{port}"
    events, denied = [], []
    committed, opened = Event(), Event()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def reply(self, status, raw=b"", mime="application/json"):
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def do_CONNECT(self):
            self.reply(403)

        def route(self):
            url = urlsplit(self.path)
            path = url.path
            if self.command == "GET" and self.path == article:
                return self.reply(200, PAGE.format(
                    body=ARTICLE_HTML.replace("</article>", FORMULA + "</article>")
                ).encode(), "text/html; charset=utf-8")
            if f"{url.scheme}://{url.netloc}" != bridge or path == "/api/ext/auto-pair":
                if path.startswith("/api/") or url.netloc.endswith(":41937"):
                    denied.append(path)
                return self.reply(403)
            if path not in ALLOWED and path not in ("/api/ext/lookup", "/api/ext/translate"):
                denied.append(path)
                return self.reply(403)
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            body = json.loads(raw) if raw else {}
            if path == "/api/ext/translate":
                paragraph, = body["texts"]
                assert paragraph.count(QUOTE) == 2 and SECOND in paragraph
                return self.reply(200, json.dumps({"ok": True, "translations": [SHIFT_RESULT]}).encode())
            if path == "/api/ext/lookup":
                assert body["text"] == QUOTE and SECOND in body["sentence"]
                return self.reply(200, json.dumps({
                    "ok": True, "mode": "translate", "engine": body["engine"],
                    "translation": ALTERNATIVE if body["engine"] == "google" else CHOSEN,
                }).encode())
            if path == CLIP and replay:
                assert body["html"] and body["openInSip"] is False
            elif path == CLIP:
                assert body["url"] == article and body["openInSip"] is False
                assert QUOTE in body["html"] and "<img" not in body["html"]
                assert body.get("clipScope") == "article"
                assert body["html"].count("x^2+1") == 1 and "<msup" not in body["html"]
                assert not body.get("image") and not body.get("markdown")
            headers = {k: v for k, v in self.headers.items()
                       if k.lower() in {"authorization", "content-type", "origin", "x-sip-extension"}}
            remote = HTTPConnection("127.0.0.1", port, timeout=8)
            try:
                remote.request(self.command, path + ("?" + url.query if url.query else ""), raw, headers)
                response = remote.getresponse()
                data = response.read()
                events.append((path, body, response.status, json.loads(data)))
                self.reply(response.status, data)
                if path == CLIP and response.status == 200:
                    committed.set()
                if path == OPEN and response.status == 200:
                    opened.set()
            finally:
                remote.close()

        do_GET = route
        do_POST = route

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        origin = f"http://127.0.0.1:{server.server_port}"
        article = origin + "/article"
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield origin, bridge, events, committed, opened
        finally:
            server.shutdown()
            thread.join()
    assert not denied, denied


def check_article(page, cdp, url, committed, opened, evidence):
    page.goto(url)
    expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
    paragraph = page.locator("#quote-block")
    paragraph.hover()
    page.keyboard.press("Shift")
    expect(paragraph.locator(".sip-ext-tr")).to_have_text(SHIFT_RESULT)
    page.screenshot(path=evidence / "00-shift.png")
    drag_text(page, page.locator("#quote-second"), QUOTE)
    card = page.get_by_role("dialog", name="Sip 语境查词与高亮")
    expect(card.locator(".main-tr")).to_have_text(CHOSEN)
    card.get_by_role("button", name="对比", exact=True).click()
    adopt = card.get_by_role("button", name="用这版", exact=True)
    page.screenshot(path=evidence / "00b-compare.png")
    adopt.click()
    expect(card.locator(".main-tr")).to_have_text(ALTERNATIVE)
    page.keyboard.press("h")
    note = card.get_by_role("textbox", name="批注", exact=True)
    note.fill(NOTE)
    adopt.click()
    expect(card.locator(".main-tr")).to_have_text(CHOSEN)
    expect(card.get_by_text(f"已存译文 · {ALTERNATIVE}", exact=True)).to_be_visible()
    card.get_by_role("button", name="更新划线译文", exact=True).click()
    expect(card.get_by_text("划线译文已更新", exact=True)).to_be_visible()
    expect(note).to_have_value(NOTE)
    card.get_by_role("button", name="保存批注", exact=True).click()
    expect(card.get_by_text("批注已保存", exact=True)).to_be_visible()
    highlighted_second(page)
    page.screenshot(path=evidence / "01-saved-note.png")

    def practice(panel, screenshot):
        panel.get_by_role("button", name="考考我", exact=True).click()
        expect(panel.get_by_text("已发送到 Sip", exact=True)).to_be_visible()
        page.screenshot(path=evidence / screenshot)

    practice(card, "01b-targeted-practice.png")
    expect(note).to_have_value(NOTE)

    def restored(screenshot):
        page.reload()
        highlighted_second(page)
        open_menu(page)
        page.get_by_role("button", name=QUOTE, exact=True).click()
        dialog = page.get_by_role("dialog", name="已保存划线批注")
        note = dialog.get_by_role("textbox", name="批注", exact=True)
        expect(note).to_have_value(NOTE)
        expect(dialog.get_by_text(CHOSEN, exact=True)).to_be_visible()
        if screenshot.startswith("02"):
            draft = NOTE + "，未提交的修改"
            note.fill(draft)
            edit = dialog.get_by_role("button", name="改译", exact=True)
            edit.click()
            field = dialog.get_by_role("textbox", name="划线译文", exact=True)
            expect(field).to_have_value(CHOSEN)
            field.fill("取消这次修改")
            field.press("Escape")
            expect(note).to_have_value(draft)
            for new_text in ("清楚的记录，让变化有迹可循。", CHOSEN):
                edit.click()
                field.fill(new_text)
                dialog.get_by_role("button", name="保存译文", exact=True).click()
                expect(dialog.get_by_text("划线译文已更新", exact=True)).to_be_visible()
                expect(dialog.get_by_text(new_text, exact=True)).to_be_visible()
                expect(note).to_have_value(draft)
        page.screenshot(path=evidence / screenshot)
        if screenshot.startswith("02"):
            practice(dialog, "02b-revised-practice.png")
            # 切离后再回来，未提交的批注仍然可以修改。
            other = page.context.new_page()
            other.bring_to_front()
            page.bring_to_front()
            other.close()
            expect(note).to_have_value(draft)
            note.fill(draft + "，再读一次")
            expect(note).to_have_value(draft + "，再读一次")
        elif screenshot.startswith("03"):
            practice(dialog, "03b-clipped-practice.png")
            expect(note).to_have_value(NOTE)
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()

    restored("02-restored-note.png")
    for attempt in range(2):
        if attempt:
            restored("03-linked-note.png")
        open_menu(page)
        page.get_by_role("button", name="剪藏到 Sip", exact=True).click()
        if not attempt:
            assert committed.wait(8), "首次剪藏未返回成功"
            page.wait_for_function("""() => Array.from(document.querySelectorAll("html > .sip-ext-root"))
                .some(node => node.style.pointerEvents === "none" && node.shadowRoot === null)""")
        else:
            click_receipt(page, cdp, "在 Sip 中读", evidence / "03-open-receipt.png")
            assert opened.wait(5)
    restored("04-linked-note.png")
    return [ALTERNATIVE, CHOSEN, "清楚的记录，让变化有迹可循。", CHOSEN]


def check_snapshots(page, events, committed, directory):
    """在同一个浏览器中点击剪藏。快照不运行站点脚本。"""
    ids = set(("js-00 js-01 py-00 py-01 vue-00 client-0 rust-00 mdn-00 webdev-00 go-00 redis-00 "
               "k8s-00 cnblog-00 ghblog-00 wp-00 index-00 index-03 django-00 next-00 docker-00 book-00 sql-00").split())
    manifest = Path(__file__).parent / "clip-benchmark/corpus.json"
    reports = []
    for item in json.loads(manifest.read_text()):
        if item["id"] not in ids:
            continue
        url = item["url"]
        raw = (directory / "pages" / (item["id"] + ".html")).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == item["sha256"]
        html = raw.decode(item.get("encoding", "utf-8"))

        def render(route):
            route.fulfill(body=html, content_type="text/html; charset=UTF-8",
                          headers={"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'self'"})

        page.route(url, render)
        page.goto(url, wait_until="domcontentloaded", timeout=12000)
        open_menu(page)
        committed.clear()
        start = time.monotonic()
        page.get_by_role("button", name="剪藏到 Sip", exact=True).click()
        assert committed.wait(15), item["id"]
        elapsed = (time.monotonic() - start) * 1000
        _, body, status, reply = [e for e in events if e[0] == CLIP][-1]
        assert body["url"] == url and status == 200 and reply["ok"] and reply["articleId"]
        reports.append(dict(id=item["id"], url=url, articleId=reply["articleId"],
                            ms=round(elapsed, 1), scope=body.get("clipScope", "full"), status=status))
        page.unroute(url, render)
    assert len(reports) == len(ids) == sum(path == CLIP for path, *_ in events)
    (directory / "clicks.json").write_text(json.dumps(reports, indent=2))
    return reports


def run(port, token, expected_practices=None, directory=None):
    extension = Path(os.getenv("SIP_MV3_DIR", Path(__file__).resolve().parents[1] / ".output/chrome-mv3")).resolve()
    manifest = json.loads((extension / "manifest.json").read_text())
    assert manifest["manifest_version"] == 3 and manifest["background"]["service_worker"]
    evidence = Path(os.environ["SIP_EXT_EVIDENCE"]).resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    with isolated_proxy(port, token, directory is not None) as (origin, bridge, events, committed, opened), \
            TemporaryDirectory(prefix="sip-mv3-desktop-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="en-US",
            viewport={"width": 1240, "height": 840}, ignore_default_args=["--disable-extensions"],
            args=[
                f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                f"--proxy-server={origin}", "--proxy-bypass-list=<-loopback>",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking", "--disable-component-update",
                "--disable-quic", "--disable-sync", "--no-first-run",
            ],
        )
        context.set_default_timeout(7000)
        page = context.pages[0]
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            assert worker.url.startswith("chrome-extension://")
            set_settings(worker, bridge, token=token)
            if directory is not None:
                return check_snapshots(page, events, committed, directory)
            expected_versions = check_article(page, context.new_cdp_session(page), origin + "/article", committed, opened, evidence)
        except Exception:
            page.screenshot(path=evidence / "failure.png")
            raise
        finally:
            context.close()
            (evidence / "requests.json").write_text(json.dumps(
                [{"path": path, "status": status} for path, _, status, _ in events], indent=2))
    assert all(status == 200 and reply["ok"] for _, _, status, reply in events)
    assert sum(path == LIST for path, *_ in events) >= 4

    def exchanges(path):
        return [(body, reply) for route, body, _, reply in events if path == route]

    (payload, added), = exchanges(ADD)
    saved = added["highlight"]
    (updated, _), = exchanges(UPDATE)
    assert updated == {"id": saved["id"], "note": NOTE}
    attempts = exchanges(PRACTICE)
    if expected_practices is not None:
        assert len(attempts) == expected_practices
        handshakes = exchanges("/api/ext/handshake")
        assert len(handshakes) == len(attempts) + len(exchanges(CLIP))
        assert all(reply["protocolVersion"] == 4 and "highlightPractice" in reply["capabilities"]
                   for _, reply in handshakes)
    for request, receipt in attempts:
        assert request == {"id": saved["id"]} and receipt["highlightId"] == saved["id"]
    anchor = json.loads(payload["anchorJson"])
    assert anchor["quote"]["exact"] == QUOTE and SECOND in anchor["sentence"]
    first, second = exchanges(CLIP)
    article_id = first[1]["articleId"]
    assert second[1]["articleId"] == article_id
    assert first[1]["highlightsImported"] == 1 and second[1]["highlightsImported"] == 0
    (request, _), = exchanges(OPEN)
    assert request == {"articleId": article_id}
    restored, = exchanges(LIST)[-1][1]["highlights"]
    assert restored["id"] == saved["id"] and restored["sourceId"] == article_id
    assert restored["note"] == NOTE and restored["anchorJson"] == payload["anchorJson"]
    assert restored["quoteZh"] == CHOSEN
    versions = [saved["quoteZh"]]
    for change, response in exchanges(TRANSLATION):
        assert set(change) == {"id", "previousQuoteZh", "quoteZh"} and change["id"] == saved["id"]
        assert change["previousQuoteZh"] == versions[-1]
        item = response["highlight"]
        assert item["quoteZh"] == change["quoteZh"] and item["id"] == saved["id"]
        assert item["quoteOrig"] == QUOTE and item["anchorJson"] == payload["anchorJson"]
        versions.append(item["quoteZh"])
    assert versions == (expected_versions or [CHOSEN])
    return {"articleId": article_id, "highlightId": saved["id"], "note": NOTE,
            "quoteOrig": QUOTE, "sourceUrl": origin + "/article", "anchorJson": payload["anchorJson"]}


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("请使用启用断言的 Python 运行验收")
    server = json.load(sys.stdin)
    folder = os.getenv("SIP_CLIP_REPLAY")
    batch = run(**server, directory=Path(folder)) if folder else []
    result = run(**server, expected_practices=3)
    json.dump(dict(result, batch=batch), sys.stdout)
