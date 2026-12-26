"""
[INPUT]: 已构建的 Chrome 插件、本地网页和隔离的模拟任务回执。
[OUTPUT]: 验证无字幕启动、停止、重试、字幕回填与模型偏好。
[POS]: 用临时资料运行真实扩展。浏览器不会访问外部站点或日用 Sip。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from pathlib import Path
import os
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from e2e_harness import install_fast_screenshot_patch
from reading_e2e import fixture_server, set_settings


FIXTURE = """() => {
  const before = globalThis.fetch;
  globalThis.requests = [];
  globalThis.scenario = 'idle';
  globalThis.fetch = async (input, init) => {
    const path = new URL(input).pathname;
    if (path === '/api/ext/handshake') return Response.json({ok:true, app:'Sip fixture', protocolVersion:4});
    if (!path.startsWith('/api/ext/voice/')) return before(input,init);
    const data = JSON.parse(init.body);
    const action = path.split('/').pop();
    requests.push({action, ...data});
    let reply = {ok:true};
    if(action==='models') reply={...reply, asr:[{id:'qwen3-asr',name:'Qwen3-ASR',installed:true},
      {id:'base',name:'Whisper',installed:true}],tts:{supported:true,models:[{id:'melo',installed:true},
      {id:'kokoro',installed:true}]},downloads:[]};
    if(action==='start') reply={...reply,episodeId:'test',transcribing:scenario!=='idle'};
    if(action==='progress') reply=scenario==='run'?{...reply,progress:.4,message:'正在本机识别'}:
      {...reply,done:true,stage:'done',segments:[{start:0,end:10,text:'这是本机转写字幕'}]};
    return Response.json(reply);
  }
}"""


def check():
    install_fast_screenshot_patch()
    folder = Path(__file__).resolve().parents[1] / ".output/chrome-mv3"
    evidence = Path(os.environ["SIP_EXT_EVIDENCE"])
    evidence.mkdir(exist_ok=True, parents=True)
    with fixture_server() as local, TemporaryDirectory() as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", executable_path=os.getenv("CHROME"), headless=True,
            ignore_default_args=["--disable-extensions"], locale="zh-CN",
            args=[f"--disable-extensions-except={folder}", f"--load-extension={folder}",
                  "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
        )
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            base = worker.url.rsplit("/", 1)[0]
            set_settings(worker, local.origin, showFloatingPill=False)
            worker.evaluate(FIXTURE)
            page = context.pages[0]
            popup = context.new_page()
            popup.set_viewport_size({"width": 348, "height": 578})
            page.route("https://www.youtube.com/**",lambda route:route.fulfill(
                content_type="text/html",body='<div id="movie_player"><video class="html5-main-video"></video></div>'))
            page.goto("https://www.youtube.com/watch?v=testfixture")
            page.bring_to_front()
            page.set_default_timeout(5000)
            popup.set_default_timeout(4500)
            options = context.new_page()
            options.goto(base + "/options.html#media")
            options.locator("#asrDefaultSelect").select_option("local:base")
            expect(options.locator("#asrDefaultSelect")).to_have_value("local:base")
            options.get_by_label("朗读", exact=True).select_option("kokoro")
            expect(options.get_by_label("音色", exact=True)).to_be_visible()
            options.close()
            page.bring_to_front()
            popup.goto(base+"/popup.html")
            expect(popup.locator(".site-host")).to_have_text("youtube.com")
            expect(popup.locator("button[data-voice-action=media]")).to_be_visible()
            popup.locator(".wrap").screenshot(path=evidence / "voice.png")
            popup.locator("button[data-voice-action=media]").click()
            # 屏幕阅读器可见的控件来自封闭影子树。
            audit=context.new_cdp_session(page)
            def nodes():
                return audit.send("Accessibility.getFullAXTree")["nodes"]
            def tree():
                return " ".join(n.get("name",{}).get("value","") for n in nodes())
            def wait_for(needle):
                for _ in range(200):
                    if needle in tree():
                        return
                    page.wait_for_timeout(30)
                raise AssertionError((needle,tree(),worker.evaluate("requests")))
            wait_for("识别任务未启动")
            assert worker.evaluate("requests.find(r=>r.action==='start').model")=="base"
            def click_action(name):
                btn=next(n for n in nodes() if n["role"]["value"]=="button" and n["name"]["value"]==name)
                box=audit.send("DOM.getBoxModel", {"backendNodeId":btn["backendDOMNodeId"]})["model"]["border"]
                page.mouse.click((box[0]+box[4])/2,(box[1]+box[5])/2)
            worker.evaluate("scenario='run'")
            click_action("重试")
            wait_for("正在本机识别")
            click_action("取消")
            page.wait_for_timeout(200)
            assert worker.evaluate("requests.some(r=>r.action==='stop')")
            worker.evaluate("scenario='done'")
            worker.evaluate("""async()=>{const [t]=await chrome.tabs.query({active:true,currentWindow:true});
              await chrome.tabs.sendMessage(t.id,{type:'LOCAL_VOICE',action:'media',url:t.url});}""")
            wait_for("已生成 1 条字幕")
            assert "这是本机转写字幕" in worker.evaluate("""async()=>{const [t]=await chrome.tabs.query({active:true,currentWindow:true});
              return (await chrome.tabs.sendMessage(t.id,{type:'EXTRACT_PAGE_CONTEXT'})).transcript;}""")
            assert not worker.evaluate("requests.some(r=>r.action==='install')")
            page.screenshot(path=evidence / "video.png")
            print("PASS empty captions, model selection, rejection, retry, stop, caption return")
        finally:
            context.close()


if __name__ == "__main__":
    check()
