"""
[INPUT]: 已构建的 Chrome MV3 扩展、Playwright 自带的 Chromium 和本地 SSE 夹具服务。
[OUTPUT]: 在隔离 Chromium 验证输入框自适应、选区和手动展开。验证字号拖动、字体、行距、段距、存储同步和窄栏长文。验证流式输出（思考过程自动展开/收起、实时光标、块级增量输出、中途停止保留部分回答与继续生成、上滚显示回到底部胶囊）。
[POS]: 隔离浏览器验证伴读 AI 流式体验。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from argparse import ArgumentParser
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from e2e_harness import install_fast_screenshot_patch
from reading_e2e import TOKEN, set_settings

LONG_ANSWER_PARAS = [
    "### 核心结论",
    "这篇文章强调：**把反馈闭环压进百毫秒级**，是提升扩展研发效率的关键。",
    "- **零闪烁增量渲染**：流式输出期间只更新变动尾块，不破坏已选文本与输入框焦点。",
    "- **智能滚动跟随**：读者上滚查看前文时立刻脱锚，并弹出克制的「回到底部」胶囊。",
    "- **可控中断**：点击停止按钮或按 `Esc` 可瞬间中断上游请求，保留已生成内容。",
    "```ts\nconst speed = Math.max(55, Math.min(720, backlog * 5.5));\n```",
    "> 读者关注的是一个完整的想法，而非屏幕上不断变化的字数。",
    "| 阅读模式 | 行高 | 示例 |\n| --- | ---: | --- |\n| 舒适 | 1.68 | `a\\|b` |\n| 舒展 | 1.92 | 长文 |",
    "补充说明一：当长回答超出侧栏可视高度时，上滚即可自由回看前文而不会被强制拉回底部。",
    "补充说明二：流式结束后，顶栏会展示模型名、首字延迟（TTFT）、总耗时与输出字数。",
    "补充说明三：已停止的回答支持一键「继续」或「重答」，无需重新输入问题。",
    "补充说明四：即使在狭窄的 360px 侧栏里，全部操作按钮也能保持单行整齐排列。",
    "补充说明五：思考过程在推理阶段自动展开并计时，首字正文抵达后自动优雅折叠。",
    "补充说明六：若读者手动展开或折叠思考卡片，后续增量更新将尊重读者选择。",
    "补充说明七：断连或报错时已生成的正文不会丢失，可直接复制或重试。",
]


@contextmanager
def sse_fixture():
    state = {"release_tail": Event(), "stopped": False, "requests": 0}

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_args):
            pass

        def _cors(self):
            origin = self.headers.get("Origin") or "*"
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Sip-Extension, Accept")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

        def _json(self, code, data):
            raw = json.dumps(data).encode("utf-8")
            self.send_response(code)
            self._cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(raw)

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.end_headers()

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == "/article":
                body = (
                    "<!doctype html><html><head><meta charset='utf-8'><title>Streaming Fixture</title></head>"
                    "<body><article><h1>Fast Streaming Loops</h1>"
                    "<p>Tight feedback cycles and smooth streaming make AI reading feel effortless.</p>"
                    "</article></body></html>"
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(body)
                return
            if path == "/api/ext/handshake":
                return self._json(200, {
                    "ok": True,
                    "protocol": 4,
                    "version": "0.5.5-test",
                    "capabilities": ["aiCompanion", "aiCatalog", "aiStream"],
                })
            if path == "/api/ext/ai/catalog":
                return self._json(200, {
                    "ok": True,
                    "defaultProvider": "fixture",
                    "defaultModel": "stream-pro",
                    "providers": [{"id": "fixture", "name": "Fixture AI", "model": "stream-pro", "models": ["stream-pro"]}],
                })
            return self._json(404, {"ok": False})

        def do_POST(self):
            path = urlsplit(self.path).path
            length = int(self.headers.get("Content-Length", "0"))
            _raw = self.rfile.read(length) if length else b""
            if path == "/api/ext/ambient":
                return self._json(200, {"ok": True, "connections": [], "hits": []})
            if path == "/api/ext/ai/ask/stream":
                state["requests"] += 1
                req_no = state["requests"]
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache, no-store")
                self.send_header("Connection", "close")
                self.end_headers()

                def emit(ev, data):
                    chunk = f"event: {ev}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode("utf-8")
                    self.wfile.write(chunk)
                    self.wfile.flush()

                try:
                    emit("meta", {"engineLabel": "AI · stream-pro", "isCli": False})
                    emit("think", {"delta": "先提取原文关键论点…\n"})
                    time.sleep(0.28)
                    emit("think", {"delta": "按窄侧栏结构整理回复。"})
                    time.sleep(0.25)
                    full = ""
                    for i, para in enumerate(LONG_ANSWER_PARAS):
                        piece = para + "\n\n"
                        full += piece
                        emit("delta", {"delta": piece})
                        if req_no == 1 and i == 3:
                            state["release_tail"].wait(timeout=6)
                        else:
                            time.sleep(0.08)
                    emit("done", {
                        "ok": True,
                        "answer": full.strip(),
                        "engineLabel": "AI · stream-pro",
                        "isCli": False,
                        "durationMs": 1200,
                    })
                except (BrokenPipeError, ConnectionResetError):
                    state["stopped"] = True
                return
            return self._json(404, {"ok": False})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    origin = f"http://127.0.0.1:{server.server_port}"
    t = Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        yield origin, state
    finally:
        state["release_tail"].set()
        server.shutdown()
        t.join(timeout=2)


def check_reading(panel, worker, evidence, article, ext_id):
    panel.set_viewport_size({"width": 360, "height": 780})
    panel.locator("[data-act=open-more]").click()
    slider = panel.locator("#cbFontSize")
    body = panel.locator("[data-stream-md] p").first
    bounds = slider.bounding_box()
    y = bounds["y"] + bounds["height"] / 2
    panel.mouse.move(bounds["x"] + 9, y)
    panel.mouse.down()
    panel.mouse.move(bounds["x"] + bounds["width"] - 1, y, steps=14)
    expect(body).to_have_css("font-size", "20px")
    panel.mouse.up()
    slider.evaluate("""el => {
        window.originalSlider = el;
        el.value = "17.5";
        el.dispatchEvent(new Event("input", {bubbles:true}));
    }""")
    print("reading", body.evaluate("el => getComputedStyle(el).fontSize"), flush=True)
    expect(body).to_have_css("font-size", "17.5px", timeout=1200)
    assert slider.evaluate("el => el === window.originalSlider")
    slider.dispatch_event("change")
    expect(panel.locator("[data-act^=export-], [data-form=glossary]")).to_have_count(0)
    panel.locator("[data-font=wenkai]").click()
    expect(body).to_have_css("font-family", re.compile(".*WenKai.*"))
    panel.locator("[data-leading='1.92']").click()
    panel.locator("[data-spacing='1.2']").click()
    expect(body).to_have_css("line-height", "33.6px")
    expect(panel.locator("[data-stream-md] table")).to_be_visible()
    panel.wait_for_function("""() => Array.from(document.fonts).some(f=>f.family.includes('Sip WenKai') && f.status==='loaded')""", timeout=5000)
    panel.screenshot(path=evidence / "04-settings.png")
    panel.keyboard.press("Escape")
    expect(panel.locator(".cb-popover")).to_have_count(0)
    panel.set_viewport_size({"width": 300, "height": 650})
    assert panel.locator(".cb-body").evaluate("e=>e.scrollWidth<=e.clientWidth+1")
    panel.locator(".cb-body").evaluate("e=>e.scrollTop=0")
    panel.screenshot(path=evidence / "05-narrow.png")
    panel.emulate_media(color_scheme="dark")
    panel.wait_for_timeout(230)
    panel.locator(".cb-md-table-wrap").scroll_into_view_if_needed()
    panel.screenshot(path=evidence / "06-dark.png")
    panel.emulate_media(color_scheme="light")
    panel.set_viewport_size({"width": 390, "height": 800})
    def prefs():
        return worker.evaluate("async()=> (await chrome.storage.local.get('sip_ext_settings_v1')).sip_ext_settings_v1")
    panel.wait_for_function("""async () => (await chrome.storage.local.get('sip_ext_settings_v1'))
      .sip_ext_settings_v1.companionParaSpacing === 1.2""")
    saved = prefs()
    assert saved["companionFontSize"] == 17.5 and saved["companionFont"] == "wenkai"
    assert saved["companionLineHeight"] == 1.92
    worker.evaluate("""async () => {
        const key = 'sip_ext_settings_v1';
        const saved = (await chrome.storage.local.get(key))[key];
        await chrome.storage.local.set({[key]:{...saved,companionFontSize:19,companionFont:'serif'}});
    }""")
    expect(body).to_have_css("font-size", "19px")
    panel.locator("[data-act=open-more]").click()
    panel.locator("[data-reading-reset]").click()
    expect(body).to_have_css("font-size", "15px")
    panel.keyboard.press("Escape")
    panel.locator(".cb-body").evaluate("e=>e.scrollTop=0")
    panel.screenshot(path=evidence / "07-reading.png")
    editor = panel.locator(".cb-ask-ta")
    toggle = panel.locator("[data-act=expand-ask]")
    def height():
        return editor.bounding_box()["height"]
    compact = height()
    assert 48 <= compact <= 53, compact
    editor.fill("用一个例子解释，为什么反馈越快越好？")
    editor.press("Shift+Enter")
    editor.press("End")
    editor.press("Shift+Enter")
    assert height() > compact
    editor.fill("为什么反馈越快越好？")
    editor.focus()
    panel.wait_for_timeout(200)
    panel.screenshot(path=evidence / "09-focus.png")
    draft = "用一个例子解释，为什么反馈越快越好？\n\n" + "\n".join(f"{i}. 对照原文，列出关键依据。" for i in range(1, 11))
    editor.fill(draft)
    full = height()
    assert compact < full <= 150 and editor.evaluate("el=>el.scrollHeight>el.clientHeight")
    editor.evaluate("el=>el.setSelectionRange(2,6)")
    toggle.click()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    expect(editor).to_be_focused()
    assert height() >= 300
    assert editor.evaluate("el=>[el.selectionStart,el.selectionEnd]") == [2,6]
    assert panel.locator(".cb-jump-bottom").evaluate("e=>e.getBoundingClientRect().bottom<document.querySelector('.cb-composer').getBoundingClientRect().top")
    panel.mouse.move(1,1)
    panel.screenshot(path=evidence / "10-expanded.png")
    toggle.click()
    assert height() == full
    expect(editor).to_have_value(draft)
    editor.fill("")
    assert height() == compact
    print("PASS composer", compact, full, "auto height, focus, selection and expand")
    expect(panel.locator(".cb-md .hljs-keyword").first).to_be_visible()
    code = panel.locator(".cb-md pre").first
    expect(code).to_have_css("white-space", "pre-wrap")
    panel.locator("[data-wrap-code]").first.click()
    expect(code).to_have_css("white-space", "pre")
    options = panel.context.new_page()
    options.set_viewport_size({"width": 1060, "height": 850})
    article.bring_to_front()
    options.goto(f"chrome-extension://{ext_id}/options.html#companion")
    options.locator("[data-nav=companion]").click(timeout=4000)
    options.locator("[data-companion-tab=style]").click(timeout=4000)
    size = options.locator("#fontSizeRange")
    expect(size).to_have_value("15")
    size.press("ArrowRight")
    expect(options.locator(".cr-sample")).to_have_css("font-size", "15.5px")
    expect(body).to_have_css("font-size", "15.5px")
    panel.locator("[data-act=open-more]").click()
    panel.locator("[data-step='0.5']").click()
    expect(size).to_have_value("16")
    options.locator(".cr-controls").scroll_into_view_if_needed()
    options.screenshot(path=evidence / "08-options.png")
    panel.keyboard.press("Escape")
    options.close()
    article.bring_to_front()


def run(extension: Path, evidence: Path):
    install_fast_screenshot_patch()
    evidence.mkdir(parents=True, exist_ok=True)
    with sse_fixture() as (origin, state), TemporaryDirectory(prefix="sip-stream-e2e-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile,
            channel="chromium",
            headless=True,
            locale="zh-CN",
            viewport={"width": 360, "height": 540},
            ignore_default_args=["--disable-extensions"],
            args=[
                f"--disable-extensions-except={extension}",
                f"--load-extension={extension}",
                f"--proxy-server={origin}",
                "--proxy-bypass-list=<-loopback>",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-sync",
                "--no-first-run",
            ],
        )
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            set_settings(worker, origin, showFloatingPill=False)
            ext_id = urlsplit(worker.url).netloc

            article = context.pages[0]
            article.goto(origin + "/article")
            expect(article.locator("h1")).to_have_text("Fast Streaming Loops")

            panel = context.new_page()
            panel.set_viewport_size({"width": 360, "height": 540})
            panel.goto(f"chrome-extension://{ext_id}/sidepanel.html")
            # Point panel's active tab query at article page cleanly via storage/page context
            article.bring_to_front()
            panel.goto(f"chrome-extension://{ext_id}/sidepanel.html")
            panel.set_default_timeout(7000)

            textarea = panel.locator("textarea[name='q']")
            expect(textarea).to_be_visible()
            textarea.fill("请总结这篇文章")
            panel.locator("[data-act=expand-ask]").click()
            textarea.press("Enter")
            expect(panel.locator("[data-act=expand-ask]")).to_have_attribute("aria-expanded", "false")

            # 1. Verify thinking block auto-expands during reasoning phase
            think = panel.locator("details.cb-think")
            expect(think).to_be_visible()
            expect(think).to_have_attribute("open", "")

            # 2. Verify live answer + caret appear before completion, and think auto-collapses
            expect(panel.locator(".cb-stream-caret")).to_be_visible()
            expect(think).not_to_have_attribute("open", "")
            panel.screenshot(path=evidence / "01-mid-stream.png")

            # 3. Verify Stop button interrupts mid-stream & preserves partial answer + Continue
            panel.get_by_role("button", name="停止生成").click()
            expect(panel.get_by_text("已停止生成")).to_be_visible()
            expect(panel.get_by_role("button", name="继续")).to_be_visible()
            expect(panel.get_by_role("button", name="重答")).to_be_visible()
            state["release_tail"].set()
            panel.screenshot(path=evidence / "02-stopped.png")
            print("PASS mid-stream thinking auto-collapse, live caret, Stop preserves partial output")

            # 4. Run full stream via Regenerate & verify quiet footer trace + Jump pill on upward scroll
            panel.get_by_role("button", name="重答").click()
            expect(panel.locator(".cb-md")).to_contain_text("补充说明七")
            expect(panel.get_by_role("button", name="发送")).to_be_visible()
            trace_summary = panel.locator(".cb-trace summary")
            expect(trace_summary).to_be_visible()
            expect(trace_summary).not_to_contain_text("首字")
            expect(trace_summary).not_to_contain_text("CLI ·")
            expect(panel.locator(".cb-md pre code")).to_be_visible()
            # Ensure scrollable beyond idle threshold (140px) and past programmatic guard (260ms)
            scrollable = panel.locator(".cb-body").evaluate("el => el.scrollHeight - el.clientHeight > 160")
            assert scrollable, panel.locator(".cb-body").evaluate("el => ({h: el.scrollHeight, ch: el.clientHeight})")
            panel.wait_for_timeout(320)
            panel.locator(".cb-body").evaluate("el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); }")
            expect(panel.locator("[data-act='jump-bottom']")).to_have_class("cb-jump-bottom visible")
            panel.wait_for_timeout(180)
            panel.screenshot(path=evidence / "03-completed.png")
            trace_summary.click()
            expect(panel.locator(".cb-trace-body")).to_contain_text("首字")
            expect(panel.locator(".cb-trace-body")).not_to_contain_text("经 Sip 桥接")
            check_reading(panel, worker, evidence, article, ext_id)
            print("PASS full stream completed with quiet footer trace, code block, and jump-to-bottom pill")
        finally:
            state["release_tail"].set()
            context.close()


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--extension", type=Path, default=Path(__file__).resolve().parents[1] / ".output/chrome-mv3")
    parser.add_argument("--evidence", type=Path, default=Path(os.environ.get("SIP_EXT_EVIDENCE", "/tmp/sip-stream-ev")))
    args = parser.parse_args()
    run(args.extension.resolve(), args.evidence.resolve())
