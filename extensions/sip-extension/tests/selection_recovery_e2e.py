"""
[INPUT]: 实际 Chrome MV3 构建、Playwright 和合成的 Sip 回环服务。
[OUTPUT]: 验证原文保存与补译、跨标签冲突、断网重试和引擎标签。
[POS]: 测试浏览器选区卡、扩展后台和桥接响应。拒绝所有外部网络访问。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
from tempfile import TemporaryDirectory
from threading import Event, Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from e2e_harness import install_fast_screenshot_patch
from reading_e2e import ARTICLE_HTML, PAGE, PARA_ONE, QUOTE, TOKEN, set_settings

PRIMARY = "清晰的记录有助于理解变化。"
COMPARISON = "清楚记录更便于跟踪变更。"
NEVER_FOUND = "zzzzvfrg"


@contextmanager
def fixture_server():
    bridge = {"mode": "success", "lookups": [], "batches": [], "writes": [], "saved": {}, "pair_attempts": 0}
    bridge["edits"] = []
    body = ARTICLE_HTML + f'<p>Local dictionary: <span id="missing-word">{NEVER_FOUND}</span></p>'

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def send(self, status, data, mime="application/json"):
            raw = data.encode() if isinstance(data, str) else json.dumps(data, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def do_CONNECT(self):
            self.send(403, {"ok": False})

        def route(self):
            url = urlsplit(self.path)
            if f"{url.scheme}://{url.netloc}" != origin:
                self.send(403, {"ok": False})
                return
            if url.path == "/article":
                self.send(200, PAGE.format(body=body), "text/html; charset=utf-8")
                return
            if url.path == "/api/ext/auto-pair" and self.headers.get("X-Sip-Extension") == "1":
                bridge["pair_attempts"] += 1
                self.send(200, {"ok": True, "url": origin, "token": TOKEN})
                return
            if self.headers.get("Authorization") != f"Bearer {TOKEN}":
                self.send(403, {"ok": False})
                return
            raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            payload = json.loads(raw) if raw else {}
            if url.path == "/api/ext/lookup":
                self.lookup(payload)
            elif url.path == "/api/ext/translate":
                bridge["batches"].append(payload)
                self.send(200, {"ok": True, "translations": [PRIMARY for _ in payload["texts"]]})
            elif url.path == "/api/ext/handshake":
                self.send(200, {"ok": True, "app": "回环夹具", "protocolVersion": 4,
                                "capabilities": []})
            elif url.path == "/api/ext/highlights/by-url":
                self.send(200, {"ok": True, "highlights": list(bridge["saved"].values())})
            elif url.path == "/api/ext/highlight/add":
                bridge["writes"].append(payload)
                item = bridge["saved"].setdefault(payload["externalId"], {
                    **payload, "id": str(len(bridge["saved"]) + 1), "createdAt": 1,
                })
                self.send(200, {"ok": True, "highlight": item})
            elif url.path == "/api/ext/highlight/translation":
                bridge["edits"].append(payload)
                item = next(item for item in bridge["saved"].values() if item["id"] == payload["id"])
                if bridge["mode"] == "legacy":
                    self.send(404, {"ok": False})
                elif payload["previousQuoteZh"] != item["quoteZh"]:
                    self.send(409, {"ok": False, "errorCode": "translation_changed"})
                else:
                    item["quoteZh"] = payload["quoteZh"]
                    self.send(200, {"ok": True, "highlight": item})
            elif url.path in ("/api/ext/vocab/index", "/api/ext/atlas/lookup"):
                self.send(200, {"ok": True, "items": [], "found": False})
            else:
                self.send(404, {"ok": False})

        def lookup(self, payload):
            bridge["lookups"].append(payload)
            mode = bridge["mode"]
            if mode == "unreachable":
                self.close_connection = True
                self.connection.shutdown(socket.SHUT_RDWR)
                return
            if mode == "legacy":
                if payload["text"] == NEVER_FOUND:
                    self.send(200, {"ok": True, "mode": "lookup", "engine": "offline", "meaning": ""})
                else:
                    self.send(502, {"ok": False, "error": "旧版翻译接口暂不可达"})
                return
            if payload["text"] == NEVER_FOUND:
                if payload.get("offlineOnly"):
                    self.send(200, {"ok": True, "engine": "offline", "meaning": "", "errorCode": "dictionary_miss"})
                else:
                    self.send(200, {"ok": False, "errorCode": "translation_unavailable", "error": "翻译服务暂不可用"})
                return
            if mode == "success" or (mode == "compare" and payload["engine"] == "google"):
                comparison = payload["engine"] == "google"
                self.send(200, {
                    "ok": True, "mode": "translate",
                    "translation": COMPARISON if comparison else PRIMARY,
                    "engine": "microsoft", "engineLabel": "微软翻译",
                })
                return
            self.send(200, {"ok": False, "errorCode": "translation_unavailable", "error": "翻译服务暂不可用"})

        do_GET = route
        do_POST = route

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        origin = f"http://127.0.0.1:{server.server_port}"
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield origin, bridge
        finally:
            server.shutdown()
            thread.join()


def select(page, selector):
    page.locator(selector).evaluate("""node => {
      node.scrollIntoView({block: "nearest"});
      const range = document.createRange();
      range.selectNodeContents(node);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }""")
    page.keyboard.press("Alt+Enter")
    card = page.get_by_role("dialog", name="Sip 语境查词与高亮")
    expect(card).to_be_focused()
    return card


def open_article(page, origin):
    page.goto(origin + "/article")
    expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()


def reset_session(page, worker, origin):
    worker.evaluate("() => chrome.storage.local.remove('sip_ext_settings_v1')")
    set_settings(worker, origin)
    open_article(page, origin)


def run(extension, evidence):
    install_fast_screenshot_patch()
    evidence.mkdir(parents=True, exist_ok=True)
    with fixture_server() as (origin, bridge), TemporaryDirectory(prefix="sip-recovery-mv3-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="en-US", viewport={"width": 1120, "height": 790},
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
            set_settings(worker, origin)
            open_article(page, origin)
            card = select(page, "#quote-second")
            expect(card.locator("[data-act='toggle-engine-menu']")).to_contain_text("翻译 · 微软翻译")
            card.locator("[data-act='toggle-engine-menu']").click()
            expect(card.get_by_role("menuitemcheckbox", name="智能")).to_have_attribute("aria-checked", "true")
            page.keyboard.press("Escape")
            page.keyboard.press("h")
            expect(card.get_by_text("已高亮保存")).to_be_visible()
            first_save, = bridge["writes"]
            assert first_save["quoteOrig"] == QUOTE and first_save["quoteZh"] == PRIMARY
            page.keyboard.press("Escape")
            expect(card).to_have_count(0)

            bridge["mode"] = "failure"
            reset_session(page, worker, origin)
            card = select(page, "#quote-second")
            expect(card.get_by_role("button", name="重试", exact=True)).to_be_visible()
            expect(card.get_by_role("button", name="重新连接 Sip")).to_have_count(0)
            page.keyboard.press("h")
            expect(card.get_by_text("已高亮保存")).to_be_visible()
            failed_save = bridge["writes"][-1]
            assert failed_save["quoteZh"] == "" and failed_save["externalId"] == first_save["externalId"]
            assert len(bridge["saved"]) == 1 and bridge["saved"][first_save["externalId"]]["quoteZh"] == PRIMARY
            page.keyboard.press("Escape")
            expect(card).to_have_count(0)

            card = select(page, "#para-one")
            original_save = card.get_by_role("button", name="保存原文", exact=True)
            expect(original_save).to_be_enabled()
            page.screenshot(path=evidence / "11-unavailable-save-original.png")
            original_save.click()
            expect(card.get_by_text("原文已保存")).to_be_visible()
            plain = bridge["writes"][-1]
            assert PARA_ONE in plain["quoteOrig"] and plain["quoteZh"] == ""
            assert plain["tags"] == ["原文摘录"]
            page.keyboard.press("Escape")
            expect(card).to_have_count(0)
            print("PASS connected translation failure allows original-only saving without overwriting existing translation")

            # 上次只存了原文。恢复服务后可补译，且不得改写其他窗口的新版本。
            bridge["mode"] = "success"
            page.set_viewport_size({"width": 355, "height": 515})
            card = select(page, "#para-one")
            expect(card.locator(".main-tr")).to_have_text(PRIMARY)
            page.keyboard.press("h")
            insert = card.get_by_role("button", name="补上这版译文", exact=True)
            expect(insert).to_be_enabled()
            saved_plain = bridge["saved"][plain["externalId"]]
            assert not bridge["edits"] and saved_plain["quoteZh"] == ""
            bridge["mode"] = "legacy"
            insert.click()
            expect(card.get_by_text("请更新 Sip 桌面端后再试。", exact=True)).to_be_visible()
            assert saved_plain["quoteZh"] == ""
            bridge["mode"] = "success"
            insert.click()
            expect(card.get_by_text("划线译文已更新", exact=True)).to_be_visible()
            assert saved_plain["quoteZh"] == PRIMARY
            assert bridge["edits"][-1] == {"id": saved_plain["id"], "previousQuoteZh": "", "quoteZh": PRIMARY}
            card.locator("[data-act='toggle-engine-menu']").click()
            card.locator("[data-engine='google']").click()
            expect(card.locator("[data-adopt-engine='google']")).to_be_visible()
            card.locator("[data-adopt-engine='google']").click()
            draft = card.get_by_role("textbox", name="批注", exact=True)
            draft.fill("这里是没有提交的批注")
            saved_plain["quoteZh"] = "另一个窗口里的新版"
            card.get_by_role("button", name="更新划线译文", exact=True).click()
            expect(card.get_by_text("译文已在别处更改，请重新选中原句。", exact=True)).to_be_visible()
            expect(draft).to_have_value("这里是没有提交的批注")
            expect(draft).to_be_focused()
            field = draft.bounding_box()
            area = card.get_by_role("region", name="卡片内容").bounding_box()
            assert area["y"] <= field["y"] and field["y"] + field["height"] <= area["y"] + area["height"]
            assert saved_plain["quoteZh"] == "另一个窗口里的新版"
            assert bridge["edits"][-1] == {"id": saved_plain["id"], "previousQuoteZh": PRIMARY, "quoteZh": COMPARISON}
            page.screenshot(path=evidence / "13-late-translation-keeps-draft.png")
            draft.fill("")
            card.locator("[data-remove-engine='google']").click()
            page.keyboard.press("Escape")
            expect(card).to_have_count(0)
            page.set_viewport_size({"width": 1120, "height": 790})
            print("PASS add translation later, keep draft on old desktop and concurrent change")

            bridge["mode"] = "compare"
            reset_session(page, worker, origin)
            card = select(page, "#quote-second")
            expect(card.get_by_role("button", name="重试", exact=True)).to_be_visible()
            card.locator("[data-act='toggle-engine-menu']").click()
            card.locator("[data-engine='google']").click()
            expect(card.locator("[data-engine-block='google']")).to_contain_text(COMPARISON)
            expect(card.locator("[data-engine-block='google']")).to_contain_text("微软翻译")
            expect(card.get_by_role("menuitemcheckbox", name="智能")).to_have_attribute("aria-checked", "true")
            page.keyboard.press("Escape")
            assert bridge["lookups"][-1]["engine"] == "google"
            page.screenshot(path=evidence / "12-comparison-visible-after-main-failure.png")
            bridge["mode"] = "success"
            card.locator("[data-retry-engine='auto']").first.click()
            expect(card.locator("[data-engine-block='auto']")).to_contain_text(PRIMARY)
            assert bridge["lookups"][-1]["engine"] == "auto" and bridge["pair_attempts"] == 0
            card.locator("[data-remove-engine='google']").click()
            page.keyboard.press("Escape")
            expect(card).to_have_count(0)
            bridge["mode"] = "compare"
            card = select(page, "#quote-first")
            expect(card.get_by_role("button", name="重试", exact=True)).to_be_visible()
            card.locator("[data-act='toggle-engine-menu']").click()
            card.locator("[data-engine='google']").click()
            expect(card.locator("[data-engine-block='google']")).to_contain_text(COMPARISON)
            page.keyboard.press("Escape")
            page.keyboard.press("h")
            expect(card.get_by_text("已高亮保存")).to_be_visible()
            saved_comparison = bridge["writes"][-1]
            assert saved_comparison["quoteZh"] == COMPARISON
            assert saved_comparison["externalId"] != first_save["externalId"]
            card.locator("[data-remove-engine='google']").click()
            page.keyboard.press("Escape")
            expect(card).to_have_count(0)
            print("PASS comparison remains visible after primary error and native source differs from preference")

            bridge["mode"] = "unreachable"
            reset_session(page, worker, origin)
            card = select(page, "#quote-second")
            expect(card.get_by_role("button", name="重新连接 Sip")).to_be_visible()
            expect(card.get_by_role("button", name="保存原文")).to_be_disabled()
            expect(card.get_by_role("button", name="重试", exact=True)).to_have_count(0)
            bridge["mode"] = "success"
            card.get_by_role("button", name="重新连接 Sip").click()
            expect(card.get_by_text(PRIMARY, exact=True)).to_be_visible()
            assert bridge["pair_attempts"] == 1
            page.keyboard.press("Escape")
            expect(card).to_have_count(0)

            for mode in ("failure", "legacy"):
                bridge["mode"] = mode
                card = select(page, "#missing-word")
                expect(card.get_by_text("离线词典未找到这个词")).to_be_visible()
                expect(card.get_by_role("button", name="重试查词")).to_be_visible()
                expect(card.get_by_role("button", name="收藏生词")).to_be_disabled()
                if mode == "failure":
                    fallback = bridge["lookups"][-1]
                    assert fallback["text"] == NEVER_FOUND and fallback["offlineOnly"]
                    assert not fallback.get("sentence") and not fallback.get("passage")
                page.keyboard.press("Escape")
                expect(card).to_have_count(0)
            reset_session(page, worker, origin)
            card = select(page, "#quote-second")
            expect(card.get_by_text("旧版翻译接口暂不可达")).to_be_visible()
            expect(card.get_by_role("button", name="重试", exact=True)).to_be_visible()
            expect(card.get_by_role("button", name="保存原文")).to_be_enabled()
            print("PASS real loopback connection loss, dictionary miss, and legacy bridge responses")
        finally:
            context.close()


if __name__ == "__main__":
    parser = ArgumentParser(description="核验选区卡离线翻译恢复与原文保存")
    parser.add_argument("--extension", type=Path, default=Path(".output/chrome-mv3"))
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    run(args.extension.resolve(), args.evidence.resolve())
