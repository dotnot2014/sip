"""
[INPUT]: Chrome MV3 生产包、独立 Chromium 和回环语音服务。
[OUTPUT]: 验证未配对时的试听、选文、正文、双语朗读及密钥隔离。
[POS]: 回环服务记录真实 HTTP 请求，返回短 WAV，不调用外部服务。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import wave
from playwright.sync_api import expect, sync_playwright
from reading_e2e import ARTICLE_HTML, PAGE, QUOTE, set_settings
from selection_recovery_e2e import select


def run():
    folder = Path(os.getenv("SIP_EXT_PATH", Path(__file__).resolve().parents[1] / ".output/chrome-mv3"))
    evidence = Path(os.environ["SIP_EXT_EVIDENCE"])
    evidence.mkdir(exist_ok=True, parents=True)
    calls = []
    buf = BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(bytes(16000))

    class Server(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_GET(self):
            if self.path != "/article":
                return self.send_error(404)
            self.reply("text/html; charset=utf-8", PAGE.format(body=ARTICLE_HTML).encode())

        def do_POST(self):
            if self.path != "/v1/audio/speech":
                return self.send_error(404)
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            calls.append((self.headers.get("Authorization"), body))
            self.reply("audio/wav", buf.getvalue())

        def reply(self, mime, data):
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    with ThreadingHTTPServer(("127.0.0.1", 0), Server) as server, TemporaryDirectory() as profile, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}"
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="zh-CN", ignore_default_args=["--disable-extensions"],
            args=[f"--disable-extensions-except={folder}", f"--load-extension={folder}", "--no-proxy-server",
                  "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                  "--autoplay-policy=no-user-gesture-required"],
        )
        context.set_default_timeout(5500)
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            base = worker.url.rsplit("/", 1)[0]
            set_settings(worker, origin, voiceTts="kokoro", voiceRate=1.25)
            options = context.new_page()
            options.goto(base + "/options.html#media")
            service = options.locator("#ttsService")
            expect(service).to_have_value("")
            options.locator("#ttsConfigure").click()
            options.locator("#ttsProvider").select_option("qwen")
            options.locator(".tts-dialog").screenshot(path=evidence / "cloud.png")
            options.locator("#ttsSave").click()
            expect(options.locator("#ttsFeedback")).to_contain_text("API Key")
            options.locator("#ttsProvider").select_option("custom")
            options.locator("#ttsUrl").fill(origin + "/v1")
            options.locator("#ttsKey").fill("tts-fixture-only")
            options.locator("#ttsVoice").select_option("nova")
            options.locator("#ttsPreview").click()
            expect(options.locator("#ttsFeedback")).to_have_text("试听完成")
            assert len(calls) == 1 and calls[0][1]["voice"] == "nova"
            options.locator("#ttsSave").click()
            expect(service).to_have_value("custom")
            options.reload()
            expect(service).to_have_value("custom")
            options.locator(".group").filter(has=service).screenshot(path=evidence / "settings.png")
            assert "tts-fixture-only" not in worker.evaluate("async()=>JSON.stringify(await chrome.storage.local.get(null))")
            options.locator("#ttsConfigure").click()
            expect(options.locator("#ttsKey")).to_have_value("")
            options.locator("#ttsClose").click()
            service.select_option("")
            expect(service).to_have_value("")
            service.select_option("custom")
            expect(service).to_have_value("custom")
            # 终止后台后从弹窗重新唤醒，验证配置独立于进程生命周期。
            browser_session = context.new_cdp_session(options)
            targets = browser_session.send("Target.getTargets")["targetInfos"]
            sw = next(t for t in targets if t["type"] == "service_worker" and t["url"] == worker.url)
            browser_session.send("Target.closeTarget", {"targetId": sw["targetId"]})
            popup = context.new_page()
            page = context.new_page()
            page.goto(origin + "/article")
            expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
            page.bring_to_front()
            popup.goto(base + "/popup.html")
            button = popup.locator('[data-voice-action="page"]')
            expect(button).to_contain_text("自定义")
            popup.locator(".wrap").screenshot(path=evidence / "popup.png")
            button.click()
            worker = next(w for w in context.service_workers if w.url.startswith(base))
            audit = context.new_cdp_session(page)

            def wait_done():
                for _ in range(180):
                    nodes = audit.send("Accessibility.getFullAXTree")["nodes"]
                    names = " ".join(n.get("name", {}).get("value", "") for n in nodes)
                    if "朗读完成" in names:
                        return
                    page.wait_for_timeout(50)
                raise AssertionError(names)

            wait_done()
            assert QUOTE in " ".join(c[1]["input"] for c in calls[1:])
            page.reload()
            expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
            card = select(page, "#quote-second")
            card.get_by_role("button", name="内联朗读选文", exact=True).click()
            expect(card.locator(".tts-bar")).to_contain_text("自定义")
            expect(card.locator(".tts-bar")).to_have_count(0)
            assert calls[-1][1]["input"] == QUOTE
            page.keyboard.press("Escape")
            page.evaluate("""() => { document.querySelector("article").innerHTML =
              '<p>Hello.</p><p class="sip-ext-tr">双语回放。</p>'; }""")
            worker.evaluate("""async () => {
              const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
              await chrome.tabs.sendMessage(tab.id,{type:'LOCAL_VOICE', action:'both',url:tab.url});
            }""")
            wait_done()
            assert calls[-1][1]["input"] == "双语回放。"
            assert all(k == "Bearer tts-fixture-only" and b["voice"] == "nova" for k, b in calls)
            options.bring_to_front()
            options.locator("#ttsConfigure").click()
            options.locator("#ttsUrl").fill(origin + "/other")
            options.locator("#ttsSave").click()
            expect(options.locator("dialog")).to_have_count(0)
            options.locator("#ttsConfigure").click()
            expect(options.locator("#ttsKey")).to_have_attribute("placeholder", "填写此服务的 API Key")
            options.locator("#ttsDelete").click()
            options.locator("#ttsDelete").click()
            expect(service).to_have_value("")
            assert worker.evaluate("async()=> (await chrome.storage.local.get('sip_ext_settings_v1')).sip_ext_settings_v1.voiceTts") == "kokoro"
            print("PASS", base, "preview, persistence, article, selection, bilingual, credential isolation, removal")
        finally:
            context.close()
            server.shutdown()


if __name__ == "__main__":
    run()
