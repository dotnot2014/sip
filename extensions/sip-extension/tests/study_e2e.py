"""
[INPUT]: BRIDGE 指向临时 Sip，SUBCAST_DATA_DIR 属于同一隔离进程。SIP_MV3_DIR 指向 Chrome 产物。
[OUTPUT]: 经过真实配对、划线、讲解、追问、对读、定位与出题。只在回环接口模拟模型响应。
[POS]: 专供隔离测试环境。在干净的临时资料中记录模型实际收到的字段。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

QUOTES = ["提取练习要求学习者暂时放下材料，主动回忆刚才读过的内容。",
          "间隔学习把多次复习分散到不同的时间，让记忆更加持久。"]
TITLE = "怎样记住所读的内容"
URL = "https://example.org/learning"
PROMPTS = []


class Model(BaseHTTPRequestHandler):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        prompt = json.dumps(data["messages"], ensure_ascii=False)
        if "当前网页参考资料" in prompt:
            PROMPTS.append(prompt)
        text = ("甲谈复习的时间安排，乙谈回忆的方法。两者可以结合使用。"
                if PROMPTS and all(q in PROMPTS[-1] for q in QUOTES) else "复习时，把练习分开安排。")
        self.send_response(200)
        if data.get("stream"):
            self.send_header("Content-Type", "text/event-stream")
            chunk = {"choices": [{"index": 0, "delta": {"content": text}}]}
            body = "data: " + json.dumps(chunk, ensure_ascii=False) + "\n\ndata: [DONE]\n\n"
        else:
            self.send_header("Content-Type", "application/json")
            body = json.dumps({"choices": [{"message": {"role": "assistant", "content": text}}]}, ensure_ascii=False)
        self.end_headers()
        self.wfile.write(body.encode())


def configure(db, port):
    config = {"defaultProvider":"fixture","defaultModel":"study-test","providers": {"fixture": {"baseUrl": f"http://127.0.0.1:{port}/v1", "protocol": "openai",
                                        "model": "study-test", "needsKey": False, "group": "local"}},
              "chatProvider": "fixture", "bilingualProvider": "fixture", "chatModel": "study-test",
              "bilingualModel": "study-test"}
    with sqlite3.connect(db) as conn:
        conn.execute("INSERT OR REPLACE INTO settings(key,value) VALUES('app',?)", (json.dumps(config),))


def run(ctx, out, port):
    worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker")
    base = worker.url.rsplit("/", 1)[0]
    bridge = os.environ["BRIDGE"]
    worker.evaluate("url=>chrome.storage.local.set({sip_ext_settings_v1:{bridgeUrl:url}})", bridge)
    host = ctx.pages[0]
    html = f"<title>{TITLE}</title><article><p>未选中的正文</p>" + "".join(
        f'<p style="margin-top:1100px">{s}</p>' for s in QUOTES) + "<footer style='height:900px'></footer></article>"
    host.route(URL, lambda r: r.fulfill(content_type="text/html; charset=utf-8", body=html))
    host.goto(URL)
    panel = ctx.new_page()
    panel.set_default_timeout(6000)
    panel.goto(base + "/popup.html")
    host.bring_to_front()
    def send(msg):
        return panel.evaluate("m=>chrome.runtime.sendMessage(m)", msg)
    paired = send({"type": "SIP_AUTO_PAIR", "url": bridge})
    assert paired.get("connected") and paired["bridgeUrl"] == bridge, "请核对隔离端口"
    print("PASS paired", base, worker.evaluate("chrome.runtime.getManifest().version"))
    for i, q in enumerate(QUOTES):
        r = send({"type": "SIP_HIGHLIGHT_ADD", "sourceKind": "article", "sourceUrl": URL,
                  "sourceTitle": TITLE, "quoteOrig": q, "quoteZh": "私密译文", "note": "个人批注",
                  "externalId": f"ext-hl:example-study-{i}", "color": "amber"})
        assert r["ok"] and r["highlight"]["id"], r
    host.reload()
    host.bring_to_front()
    panel.goto(base + "/sidepanel.html")
    panel.locator("[data-tab=study]").click()
    expect(panel.locator("blockquote")).to_have_count(1)
    first = panel.locator("blockquote").inner_text()
    assert first in QUOTES and not PROMPTS, (first, len(PROMPTS))
    panel.locator("[data-locate]").click()
    host.wait_for_function("scrollY>500", timeout=4000)
    # 首次启动会写回桌面偏好。提问前检查本次临时模型，以免走到默认路由。
    def ask(selector="[data-explain]"):
        db = data_dir / "subcast.db"
        with sqlite3.connect(db) as conn:
            row = conn.execute("SELECT value FROM settings WHERE key='app'").fetchone()
        current = json.loads(row[0]) if row else {}
        if current.get("bilingualProvider") != "fixture" or current.get("providers", {}).get("fixture", {}).get("baseUrl") != f"http://127.0.0.1:{port}/v1":
            print("reset isolated provider after startup")
            configure(db, port)
        if selector == "[data-follow]":
            panel.locator(selector).press("Enter")
        else:
            panel.locator(selector).click()
        try:
            expect(panel.locator(".cs-answer")).to_have_count(2 if selector == "[data-follow]" else 1, timeout=10000)
        except AssertionError:
            print(panel.locator(".cs-conversation").inner_text()[:330])
            raise
    ask()
    assert first in PROMPTS[-1] and next(q for q in QUOTES if q != first) not in PROMPTS[-1]
    panel.locator("[data-follow]").fill("能否再说明一下？")
    ask("[data-follow]")
    assert "复习时，把练习分开安排" in PROMPTS[-1]
    panel.locator("[data-follow]").fill("原句草稿")
    panel.locator("[data-pair]").click()
    expect(panel.locator("blockquote")).to_have_count(2)
    ask()
    assert all(q in PROMPTS[-1] for q in QUOTES) and "能否再说明一下" not in PROMPTS[-1]
    assert not any(s in p for s in ["未选中的正文", "私密译文", "个人批注", "原句草稿"] for p in PROMPTS)
    print("PASS jump, explanation, follow-up, comparison, bounded context")
    panel.set_viewport_size({"width": 352, "height": 820})
    panel.screenshot(path=out / "study.png")
    panel.emulate_media(color_scheme="dark")
    panel.set_viewport_size({"width": 280, "height": 640})
    panel.wait_for_timeout(200)
    panel.screenshot(path=out / "narrow.png")
    assert panel.locator(".cb-body").evaluate("el=>el.scrollWidth<=el.clientWidth")
    panel.locator("[data-remove]").click()
    expect(panel.locator("[data-follow]")).to_have_value("原句草稿")
    # 触发后台休眠，再用同一侧栏读取选文、提问与发起练习。
    cdp = ctx.new_cdp_session(host)
    def workers():
        return [t["targetId"] for t in cdp.send("Target.getTargets")["targetInfos"]
                if t["type"] == "service_worker" and t["url"] == worker.url]
    worker.evaluate("globalThis.__studyProbe = true")
    (initial,) = workers()
    assert cdp.send("Target.closeTarget", {"targetId": initial})["success"]
    for _ in range(40):
        if initial not in workers():
            break
        panel.wait_for_timeout(50)
    assert initial not in workers()
    panel.locator("[data-selection]").click()
    expect(panel.locator(".cb-study")).to_contain_text("请先在网页正文")
    host.evaluate("""() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector("article p"));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }""")
    n = len(PROMPTS)
    panel.locator("[data-selection]").click()
    expect(panel.locator("blockquote")).to_have_text("未选中的正文")
    assert not panel.locator("[data-practice]").count() and len(PROMPTS) == n
    ask()
    assert "未选中的正文" in PROMPTS[-1] and not any(q in PROMPTS[-1] for q in QUOTES)
    panel.locator("[data-clear]").click()
    expect(panel.locator("[data-follow]")).to_have_value("原句草稿")
    assert workers()
    resumed = next(w for w in reversed(ctx.service_workers) if w.url == worker.url)
    assert not resumed.evaluate("!!globalThis.__studyProbe")
    cdp.detach()
    print("PASS selection, explicit ask, temporary removal, worker restart")
    panel.locator("[data-practice]").click()
    expect(panel.get_by_role("status").filter(has_text="已发送到 Sip")).to_be_visible()
    print("PASS narrow, draft, desktop practice receipt")


if __name__ == "__main__":
    data_dir = Path(os.environ["SUBCAST_DATA_DIR"]).resolve()
    if not __debug__ or not data_dir.parent.name.startswith("sip052test.") or data_dir.name != "media":
        raise RuntimeError("只允许独立的临时测试目录")
    assert urlparse(os.environ["BRIDGE"]).hostname == "127.0.0.1" and urlparse(os.environ["BRIDGE"]).port != 41937
    extension = Path(os.environ["SIP_MV3_DIR"]).resolve()
    with ThreadingHTTPServer(("127.0.0.1", 0), Model) as server, TemporaryDirectory() as profile, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        configure(data_dir / "subcast.db", server.server_port)
        browser = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="zh-CN", ignore_default_args=["--disable-extensions"],
            args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                  "--disable-background-networking", "--disable-component-update",
                  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"])
        try:
            run(browser, Path(os.environ["Q"]), server.server_port)
        finally:
            browser.close()
            server.shutdown()
