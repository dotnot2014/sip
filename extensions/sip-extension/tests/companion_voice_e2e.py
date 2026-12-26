"""
[INPUT]: 构建后的 Chrome 伴读侧栏。替换识别服务、网页消息与问答流式端口。
[OUTPUT]: 验证可信点击、选区、识别预览、取消、切页与手动提问。
[POS]: 在临时 Chromium 运行真实输入框。禁用真实音频设备和外网。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import re
from argparse import ArgumentParser
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from e2e_harness import install_fast_screenshot_patch


FIXTURE = """
window.questions = [];
window.source = "天空为何是蓝色的";
window.calls = [];
window.browser = {
  storage: { local: { get: async key => ({[key]: {voiceInput:"browser"}}) } },
  tabs: {
    query: async () => [{ id: 1, url: 'https://example.invalid/' + source }],
    sendMessage: async () => ({ title: source, text: '本页内容讲述光的散射。', url: 'https://example.invalid/' + source }),
  },
  runtime: {
    connect: ({name}) => {
      if (name !== "sip-ai-stream") throw new Error(name);
      let receive;
      return {
        onMessage: { addListener: fn => { receive = fn; } },
        onDisconnect: { addListener: () => {} },
        disconnect: () => {},
        postMessage: msg => {
          if (msg.type !== "START") return;
          questions.push(msg.payload.question);
          queueMicrotask(() => receive({type:"DONE", requestId:msg.requestId, answer:"示例回答"}));
        }
      };
    },
    sendMessage: async msg => {
      if (msg.type === "SIP_AI_ASK") questions.push(msg.question);
      return { ok: true, answer: "示例回答" };
    }
  }
};
window.SpeechRecognition = undefined;
window.webkitSpeechRecognition = class {
  start() { calls.push(this); this.onstart(); }
  stop() { this.stopped = true; }
  abort() { this.aborted = true; }
  emit(text, isFinal = true) {
    this.onresult({ results: [{ isFinal, 0: { transcript: text } }] });
  }
};
"""


def exercise(page, evidence):
    field = page.locator("textarea[name=q]")
    mic = page.get_by_role("button", name="语音输入")
    note = page.locator(".cb-voice-note")
    field.fill("解释晦涩的观点")
    field.evaluate("i => i.setSelectionRange(2, 5)")
    mic.evaluate("button => button.click()")
    expect(note).to_be_hidden()
    mic.click()
    expect(note).to_contain_text("识别服务")
    assert page.evaluate("calls.length") == 0
    page.screenshot(path=evidence / "01-before.png")
    page.get_by_role("button", name="开始听写").click()
    expect(field).to_be_focused()
    page.evaluate("calls[0].emit('未定句子', false)")
    expect(note).to_contain_text("未定句子")
    expect(field).to_have_value("解释晦涩的观点")
    page.keyboard.press("Enter")
    page.keyboard.press("Enter")
    assert page.evaluate("calls[0].stopped && questions.length === 0")
    page.evaluate("calls[0].emit('作者的'); calls[0].onend()")
    expect(field).to_have_value("解释作者的观点")
    assert field.evaluate("i => i.selectionStart === 5 && i.selectionEnd === 5")
    expect(field).to_be_focused()

    page.emulate_media(color_scheme="dark")
    mic.click()
    page.evaluate("calls[1].emit('未完成的草稿'.repeat(20), false)")
    assert page.evaluate("document.querySelector('.cb-body').scrollWidth <= document.querySelector('.cb-body').clientWidth")
    page.screenshot(path=evidence / "02-speaking.png")
    page.keyboard.press("Escape")
    assert page.evaluate("calls[1].aborted")
    mic.click()
    page.evaluate("calls[1].emit('取消后迟到'); calls[1].onend()")
    expect(field).to_have_value("解释作者的观点")
    page.get_by_role("button", name="完成", exact=True).click()
    assert page.evaluate("calls[2].stopped")
    page.get_by_role("button", name="取消", exact=True).click()
    assert page.evaluate("calls[2].aborted")

    mic.click()
    page.evaluate("source='甲页'")
    page.get_by_role("button", name="刷新当前页").click()
    expect(field).to_have_value("")
    assert page.evaluate("calls[3].aborted")
    page.evaluate("calls[3].emit('切页后迟到'); calls[3].onend()")
    expect(field).to_have_value("")
    page.evaluate("source='天空为何是蓝色的'")
    page.get_by_role("button", name="刷新当前页").click()
    expect(field).to_have_value("解释作者的观点")

    mic.click()
    page.evaluate("calls[4].onerror({error:'not-allowed'}); calls[4].onend()")
    expect(note).to_contain_text("权限")
    expect(field).to_be_editable()
    mic.click()
    page.evaluate("calls[5].emit('未确认', false); calls[5].onend()")
    expect(note).to_contain_text("没听清")
    mic.click()
    page.evaluate("window.dispatchEvent(new Event('blur'))")
    assert page.evaluate("calls[6].aborted")
    field.evaluate("i => i.dispatchEvent(new CompositionEvent('compositionstart'))")
    mic.click()
    assert page.evaluate("calls.length") == 7
    field.evaluate("i => i.dispatchEvent(new CompositionEvent('compositionend'))")
    field.fill("Explain this")
    field.evaluate("i => i.setSelectionRange(8, 8)")
    mic.click()
    page.evaluate("calls[7].emit('exactly'); calls[7].onend()")
    expect(field).to_have_value("Explain exactly this")
    field.fill("解释作者的观点")
    page.evaluate("window.webkitSpeechRecognition = undefined")
    mic.click()
    expect(note).to_contain_text("听写")
    expect(field).to_have_value("解释作者的观点")
    assert page.evaluate("questions.length") == 0
    field.press("Enter")
    assert page.evaluate("questions") == ["解释作者的观点"]
    print("PASS browser dictation with a simulated speech service")


def run(extension, evidence, executable):
    install_fast_screenshot_patch()
    evidence.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="sip-companion-voice-") as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", executable_path=executable, headless=True,
            viewport={"width": 300, "height": 620}, locale="zh-CN",
            ignore_default_args=["--disable-extensions"],
            args=[
                f"--disable-extensions-except={extension}", f"--load-extension={extension}",
                "--use-fake-device-for-media-stream", "--disable-background-networking",
                "--disable-component-update", "--host-resolver-rules=MAP * ~NOTFOUND",
            ],
        )
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            page = context.pages[0]
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.add_init_script(FIXTURE)
            page.goto(worker.url.rsplit("/", 1)[0] + "/sidepanel.html")
            page.set_default_timeout(4000)
            exercise(page, evidence)
            helper = context.new_page()
            helper.on("pageerror", lambda error: errors.append(str(error)))
            helper.goto(worker.url.rsplit("/", 1)[0] + "/mic-permission.html")
            helper.set_default_timeout(4000)
            expect(helper.locator(".mp-title")).to_have_text(re.compile("开启语音输入|麦克风已开启"))
            helper.close()
            assert not errors, errors
        finally:
            context.close()


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--extension", type=Path, required=True)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--executable")
    args = parser.parse_args()
    run(args.extension.resolve(), args.evidence, args.executable)
