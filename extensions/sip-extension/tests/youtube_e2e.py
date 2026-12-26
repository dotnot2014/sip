"""
[INPUT]: Chrome 生产包。临时播放器页面与只接收测试视频的回环服务。
[OUTPUT]: 验证「🐱 双语」品牌胶囊、5 图标极简微岛、Dark Glass 双页控制台（精学/样式）、快慢倍速与视频双向同步、拖动、剪藏与关停恢复。禁止发往日用书库。
[POS]: 在独立 Chromium 通过真实内容脚本和后台验证 YouTube 操作。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
import re
from argparse import ArgumentParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from playwright.sync_api import sync_playwright, expect
from reading_e2e import set_settings, TOKEN

VIDEO = "https://www.youtube.com/watch?v=SiPTest0001"
MEDIA = "/api/ext/media/transcribe-url"
PAGE = """<!doctype html><meta charset="utf-8"><title>Learning by watching - YouTube</title>
<style>body{margin:0;background:#202329}#movie_player{width:100vw;height:100vh;position:relative;
overflow:hidden;background:radial-gradient(ellipse at 40% 35%,#697b8f,#32393c 60%,#101316)}
.ytp-right-controls{position:absolute;bottom:10px;right:32px;display:flex;align-items:center;gap:14px;color:white;font:16px system-ui}
</style><div id="movie_player"><video class="html5-main-video"></video>
<div class="ytp-right-controls"><span>CC</span><span>⚙</span></div></div>
<script>
document.querySelector("video").currentTime=89;
</script>"""


def run(extension, evidence):
    evidence.mkdir(parents=True, exist_ok=True)
    clips = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            self.do_POST()

        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or "{}")
            response = {"ok": True, "protocolVersion": 4, "app": "Sip fixture", "token": TOKEN}
            if self.path == MEDIA or self.path == "/api/clip/ingest":
                clips.append((self.path, data))
                if len(clips) > 1:
                    response["episodeId"] = "fixture-episode"
            if self.path == "/api/ext/translate":
                response.update(engine="fixture", translations=["有时，他们想要更深层的东西。" for _ in data["texts"]])
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(response).encode())

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with TemporaryDirectory() as profile, sync_playwright() as pw:
            context = pw.chromium.launch_persistent_context(
                profile,
                channel="chromium",
                headless=True,
                viewport={"width": 1050, "height": 590},
                ignore_default_args=["--disable-extensions"],
                args=[f"--disable-extensions-except={extension}", f"--load-extension={extension}"],
            )
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            set_settings(worker, "http://127.0.0.1:" + str(server.server_port), webHighlightsEnabled=False)
            page = context.pages[0]
            page.set_default_timeout(4000)
            cdp = context.new_cdp_session(page)

            def ax_click(name, role=None):
                nodes = cdp.send("Accessibility.getFullAXTree")["nodes"]
                matches = [
                    n
                    for n in nodes
                    if n.get("name", {}).get("value") == name
                    and (role is None or n.get("role", {}).get("value") == role)
                    and "backendDOMNodeId" in n
                ]
                assert matches, f"AX node not found: role={role} name={name}"
                box = cdp.send("DOM.getBoxModel", {"backendNodeId": matches[-1]["backendDOMNodeId"]})["model"]["border"]
                page.mouse.click((box[0] + box[4]) / 2, (box[1] + box[5]) / 2)

            page.route("https://www.youtube.com/**", lambda route: route.fulfill(body=PAGE, content_type="text/html"))
            page.goto(VIDEO + "&list=test&t=89s")

            # 1. 验证「🐱 双语」品牌胶囊
            button = page.locator(".sip-yt-entry")
            expect(button).to_be_visible()
            expect(button.locator("svg")).to_have_count(1)
            expect(button).to_contain_text("双语")

            def track(text, lang="lang=en", video="SiPTest0001", duration=4000):
                page.evaluate(
                    """([text,lang,video,duration])=>window.postMessage({source:"sip-yt-hook",
                    type:"TIMEDTEXT",url:"https://www.youtube.com/api/timedtext?v="+video+"&"+lang,
                    body:JSON.stringify({events:[{tStartMs:89000,dDurationMs:duration,segs:[{utf8:text}]}]})},"*")""",
                    [text, lang, video, duration],
                )

            en = page.locator(".sip-yt-en")
            zh = page.locator(".sip-yt-zh")
            track(
                "Sometimes they actually want something a little deeper, you know. And figuring out that thing that they want is fairly hard. So sometimes we miss it, and I think this is a place where competition helps.",
                duration=12000,
            )
            expect(en).to_contain_text("Sometimes")
            assert len(en.inner_text()) <= 56, en.inner_text()
            expect(zh).to_be_visible()

            page.evaluate("document.querySelector('video').currentTime=99.8")
            expect(en).to_contain_text("competition")
            page.evaluate("document.querySelector('video').currentTime=89")
            track("Look for the details.")
            track("注意细节。", "lang=en&tlang=zh-Hans")
            expect(zh).to_have_text("注意细节。")
            track("Wrong video", video="SiPTest0002")
            expect(en).to_have_text("Look for the details.")

            # 2. 验证极简微岛（字幕图标 + AI 伴读按钮，无 10 个文字按钮横幅、无底部黑耳朵）
            # 从宽字幕最左侧斜向移过间隙到拖动手柄与功能按钮，不得丢失 hover / pointer-events
            track("launched Claude Code, engineers were joining the team on the very first day of the sprint.", duration=12000)
            track("推出 Claude Code 六个月之后，新加入团队的工程师。", "lang=en&tlang=zh-Hans", duration=12000)
            expect(en).to_contain_text("launched")
            en_box = en.bounding_box()
            page.mouse.move(en_box["x"] + 8, en_box["y"] + en_box["height"] / 2)
            page.wait_for_timeout(240)
            bar = page.locator(".sip-yt-bar")
            expect(bar).to_be_visible()
            grip_probe = page.locator(".sip-yt-grip")
            gbox = grip_probe.bounding_box()
            page.mouse.move(gbox["x"] + gbox["width"] / 2, gbox["y"] + gbox["height"] / 2, steps=10)
            page.wait_for_timeout(120)
            expect(bar).to_have_css("opacity", "1")
            expect(grip_probe).to_have_css("pointer-events", "auto")
            loop_btn = bar.get_by_role("button", name="单句循环")
            lbox = loop_btn.bounding_box()
            page.mouse.move(lbox["x"] + lbox["width"] / 2, lbox["y"] + lbox["height"] / 2, steps=8)
            loop_btn.click()
            expect(bar.get_by_role("button", name="退出单句循环")).to_be_visible()
            bar.get_by_role("button", name="退出单句循环").click()
            sub_btn = bar.get_by_role("button", name="字幕栏")
            expect(sub_btn).to_be_visible()
            expect(sub_btn.locator("svg rect")).to_have_count(1)
            ai_btn = bar.get_by_role("button", name="AI 伴读")
            expect(ai_btn).to_be_visible()
            expect(bar.get_by_text("本机转写")).to_have_count(0)
            expect(bar.get_by_text("模糊中文")).to_have_count(0)
            expect(bar.get_by_text("字幕设置")).to_have_count(0)
            page.screenshot(path=evidence / "micro-island.png")

            # 2b. 打开字幕弹层，验证「复制字幕（含格式切换）」与「AI 伴读」原生侧栏唤醒（并避免与伴读重叠）
            worker.evaluate("""() => {
              globalThis.__sipOpenCalls = [];
              globalThis.__sipFailSidePanel = false;
              const orig = chrome.sidePanel.open.bind(chrome.sidePanel);
              chrome.sidePanel.open = async (opts) => {
                globalThis.__sipOpenCalls.push(opts);
                if (globalThis.__sipFailSidePanel) throw new Error("fallback-drawer");
                return await orig(opts);
              };
            }""")
            sub_btn.click()
            transcript_host = page.locator("#sip-ext-transcript-panel-host")
            expect(transcript_host).to_be_visible()
            copy_sub_btn = transcript_host.get_by_role("button", name="复制字幕")
            expect(copy_sub_btn).to_be_visible()
            expect(transcript_host.get_by_role("button", name="AI 伴读")).to_be_visible()
            page.screenshot(path=evidence / "transcript-panel.png")
            copy_sub_btn.click()
            expect(transcript_host.get_by_role("button", name="已复制")).to_be_visible()
            transcript_host.get_by_role("button", name="选择复制格式").click()
            expect(transcript_host.get_by_role("menuitemradio", name="双语 + 时间戳")).to_be_visible()
            expect(transcript_host.get_by_role("menuitemradio", name="纯文本（无时间戳）")).to_be_visible()
            transcript_host.get_by_role("menuitemradio", name="仅原文").click()
            expect(transcript_host.get_by_role("menu", name="复制格式")).to_have_count(0)
            transcript_host.get_by_role("button", name="AI 伴读").click()
            expect(transcript_host).to_have_count(0)
            page.wait_for_timeout(250)
            open_calls = worker.evaluate("globalThis.__sipOpenCalls")
            assert len(open_calls) == 1 and "tabId" in open_calls[0], open_calls

            # 2c. 直接从微岛斜向滑入点击「AI 伴读」同样原生调用 chrome.sidePanel.open
            en.hover()
            page.wait_for_timeout(240)
            ai_btn = bar.get_by_role("button", name="AI 伴读")
            abox = ai_btn.bounding_box()
            page.mouse.move(abox["x"] + abox["width"] / 2, abox["y"] + abox["height"] / 2, steps=8)
            ai_btn.click()
            page.wait_for_timeout(250)
            open_calls = worker.evaluate("globalThis.__sipOpenCalls")
            assert len(open_calls) == 2 and "tabId" in open_calls[1], open_calls

            # 2d. 当 sidePanel 不可用时回退网页内伴读抽屉，验证感知视频字幕上下文与快捷提示
            worker.evaluate("globalThis.__sipFailSidePanel = true")
            ai_btn.click()
            companion_host = page.locator("#sip-ext-companion-drawer-host")
            expect(companion_host).to_be_visible()
            page.wait_for_timeout(250)
            ax_nodes = cdp.send("Accessibility.getFullAXTree")["nodes"]
            ax_names = [n.get("name", {}).get("value", "") for n in ax_nodes]
            assert any("按时间点总结" in name for name in ax_names), [n for n in ax_names if n][:40]
            assert any("字幕 · Learning by watching" in name for name in ax_names), [n for n in ax_names if n][:40]
            page.screenshot(path=evidence / "companion-video.png")
            ax_click("关闭", "button")
            expect(companion_host).to_have_count(0)
            worker.evaluate("globalThis.__sipFailSidePanel = false")

            track("Look for the details.")
            track("注意细节。", "lang=en&tlang=zh-Hans")

            # 3. 打开 Dark Glass 控制台，验证默认「精学」分页 + 快慢倍速双向同步
            settings_panel = page.locator(".sip-yt-settings")
            button.click()
            expect(settings_panel).to_be_visible()
            page.screenshot(path=evidence / "settings-study.png")

            ax_click("1.25×", "button")
            assert page.evaluate("document.querySelector('video').playbackRate") == 1.25
            ax_click("加速", "button")
            assert abs(page.evaluate("document.querySelector('video').playbackRate") - 1.3) < 0.001
            ax_click("0.75×", "button")
            assert page.evaluate("document.querySelector('video').playbackRate") == 0.75
            # 模拟 YouTube 原生倍速变更，反向同步
            page.evaluate("document.querySelector('video').playbackRate = 1.5")
            page.wait_for_timeout(120)
            ax_click("模糊中文", "button")

            # 4. 切到「样式」分页，验证真实色点色板与超细滑块
            ax_click("样式", "tab")
            page.wait_for_timeout(120)
            ax_click("薄荷", "button")
            ax_click("文楷", "button")
            expect(en).to_have_css("font-family", re.compile(".*WenKai.*"))
            page.screenshot(path=evidence / "settings-style.png")

            # 键盘调大原文字号
            page.keyboard.press("Tab")
            page.keyboard.press("Tab")
            page.keyboard.press("Tab")
            page.keyboard.press("ArrowRight")
            # 切回精学分页以便检查关闭后的微岛胶囊
            ax_click("精学", "tab")
            page.keyboard.press("Escape")
            expect(settings_panel).to_be_hidden()

            # 5. 状态感知退出胶囊：显示 1.5× 和 模糊 ×，点一下可恢复
            expect(bar.get_by_role("button", name="恢复 1.0 倍速")).to_be_visible()
            expect(bar.get_by_role("button", name="显示中文")).to_be_visible()
            page.screenshot(path=evidence / "active-pill.png")
            bar.get_by_role("button", name="恢复 1.0 倍速").click()
            assert page.evaluate("document.querySelector('video').playbackRate") == 1.0
            bar.get_by_role("button", name="显示中文").click()

            # 6. 通过内嵌在微岛左侧的 ⋮⋮ 手柄拖动字幕并验证位置持久化
            en.hover()
            page.wait_for_timeout(320)
            grip = page.locator(".sip-yt-grip")
            box = grip.bounding_box()
            y = en.bounding_box()["y"]
            page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            page.mouse.down()
            page.mouse.move(box["x"] - 60, box["y"] - 122, steps=16)
            page.mouse.up()
            assert en.bounding_box()["y"] < y - 95, (en.bounding_box()["y"], y)
            page.screenshot(path=evidence / "dragged.png")

            # 7. 通过控制台「剪藏视频」验证剪藏回执与重试
            button.click()
            ax_click("剪藏视频", "button")
            page.wait_for_timeout(300)
            assert clips == [(MEDIA, {"url": VIDEO, "autoTranscribe": False})], clips
            button.click()
            ax_click("剪藏视频", "button")
            page.wait_for_timeout(260)
            assert len(clips) == 2, clips

            # 8. 重载验证样式与位置持久化 + 窄窗检查 + SPA 切集
            page.reload()
            expect(button).to_be_visible()
            track("A new start.")
            expect(en).to_have_css("font-family", re.compile(".*WenKai.*"))
            expect(en).to_be_visible()
            reloaded_box = en.bounding_box()
            assert reloaded_box is not None and reloaded_box["y"] < y - 95, (reloaded_box, y)
            page.set_viewport_size({"width": 510, "height": 340})
            button.click()
            page.screenshot(path=evidence / "small.png")
            page.keyboard.press("Escape")
            expect(settings_panel).to_be_hidden()
            page.evaluate("history.pushState(null,'','/watch?v=SiPTest0002'); window.dispatchEvent(new Event('yt-navigate-finish'))")
            expect(en).to_have_count(0)
            track("New episode", video="SiPTest0002")
            expect(en).to_have_text("New episode")
            context.close()
            print("PASS: branded pill, minimal 5-icon micro-island, Dark Glass dual-tab panel, slow/fast speed sync, drag, clip, navigation")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--extension", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    args = parser.parse_args()
    run(args.extension.resolve(), args.evidence)
