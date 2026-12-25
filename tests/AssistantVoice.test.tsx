/**
 * [INPUT]: AssistantStudy 中的原生输入框和按键放行的听写结果。
 * [OUTPUT]: 验证点按、长按、编辑、取消、权限、切换以及题卡听写。听写和作答期间暂停自动提醒。窄窗核对确认与听写两种状态。
 * [POS]: 学习助理和伴读输入框共用的听写交互回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { requestStudy, shot } from "./AssistantStudyChecks";

const input = "id:ai-composer-input";
const mic = "id:ai-voice-mic";
const recording = "id:ai-voice-recording";
const cancel = "id:ai-voice-cancel";
const send = "id:ai-composer-send";
const options = { platform: "macos", width: 740, height: 770, locale: "zh-CN" } as const;

test("点按开始时让出 Tab 预测，回车只结束录音，下一次回车发送修改稿", async () => {
  using app = await open("./AssistantStudy.tsx", options);
  await app.waitFor("id:ai-composer-tab");
  await app.press(mic);
  await app.waitFor(recording);
  expect(app.shows("id:ai-composer-tab")).toBe(false);
  expect(app.shows(send)).toBe(false);
  await app.wait(650);
  await shot(app, "voice-listening");
  await app.keyboard.press("enter");
  await app.waitFor(send);
  expect(app.value(input)).toBe("主动复述");
  expect(app.storage()["voice.finished"]).toBe(app.storage()["voice.token"]);
  expect(app.storage()["assistant.questionCount"]).toBeUndefined();
  await app.keyboard.press("x");
  expect(app.value(input)).toBe("主动复述x");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.storage()["assistant.questionCount"] === "1");
  expect(app.storage()["assistant.question"]).toBe("主动复述x");
});

test("选区听写只替换选中内容，并能继续在光标后编辑", async () => {
  using app = await open("./AssistantStudy.tsx", options);
  await app.waitFor(input);
  await app.type(input, "想学这个");
  // -- NSH 无窗口宿主只实现全选。原生窗口用 Shift + 左箭头选中末尾两字。 --
  const native = await shot(app, "voice-before-selection");
  if (native) {
    await app.keyboard.press("shift+left");
    await app.keyboard.press("shift+left");
  } else {
    await app.keyboard.press("mod+a");
  }
  await app.press(mic);
  await app.waitFor(recording);
  await app.press(mic);
  await app.waitFor(send);
  expect(app.value(input)).toBe(native ? "想学主动复述" : "主动复述");
  expect(app.storage()["assistant.questionCount"]).toBeUndefined();
  await shot(app, "voice-edited");
});

test("快捷键只在输入框生效，组字时不启动，Esc 取消并保留草稿", async () => {
  using app = await open("./AssistantStudy.tsx", { ...options, platform: "windows" });
  await app.waitFor(input);
  await app.type(input, "先保留");
  await app.compose(input, "pin");
  await app.keyboard.press("mod+shift+m");
  expect(app.storage()["voice.token"]).toBeUndefined();
  await app.compose(input, "");
  await app.keyboard.press("mod+shift+m");
  await app.waitFor(recording);
  await app.keyboard.press("escape");
  await app.waitFor(send);
  await app.waitUntil(() => !!app.storage()["voice.cancelled"]);
  expect(app.storage()["voice.cancelled"]).toBe(app.storage()["voice.token"]);
  expect(app.storage()["voice.finished"]).toBeUndefined();
  expect(app.value(input)).toBe("先保留");
});

test("长按从按下开始收音，松手完成且不触发第二次点击", async () => {
  using app = await open("./AssistantStudy.tsx", options);
  await app.waitFor(mic);
  await app.longPress(mic);
  await app.waitFor(send);
  expect(app.value(input)).toBe("主动复述");
  expect(app.storage()["voice.finished"]).toBe(app.storage()["voice.token"]);
});

test("云端需明确同意，结束前不转写，窄窗保留按钮", async () => {
  using app = await open("./AssistantStudy.tsx", { ...options, width: 366, locale: "en", colorScheme: "dark",
    storage: { "voice.mode": "cloud" } });
  await app.setViewport(366, 770);
  await app.waitFor(mic);
  await app.press(mic);
  await app.waitFor("id:ai-voice-approve");
  expect(app.storage()["voice.token"]).toBeUndefined();
  expect(app.texts().join("")).toContain("Test ASR");
  const checkActions = () => {
    const boxes = [mic, cancel].map(button => app.layout(button)!);
    for (const box of boxes) {
      expect(box.hidden || box.clipped).toBe(false);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(366);
      expect(box.y + box.height).toBeLessThanOrEqual(770);
    }
    const [left, right] = boxes.sort((a, b) => a.x - b.x);
    expect(left.x + left.width).toBeLessThanOrEqual(right.x);
  };
  checkActions();
  await shot(app, "voice-approve");
  await app.press(mic);
  await app.waitFor(recording);
  expect(app.storage()["voice.source"]).toBe("cloud");
  checkActions();
  await shot(app, "voice-narrow");
  await app.press(cancel);
  await app.waitFor(send);
  expect(app.storage()["voice.finished"]).toBeUndefined();
});

test("转写期间改动原草稿，确认后才在新光标处插入", async () => {
  using app = await open("./AssistantStudy.tsx", { ...options, storage: { "voice.mode": "late" } });
  await app.waitFor(input);
  await app.type(input, "先想");
  await app.press(mic);
  await app.waitFor(recording);
  await app.press(mic);
  await app.waitFor("id:ai-voice-transcribing");
  await app.keyboard.press("enter");
  await app.keyboard.press("x");
  expect(app.value(input)).toBe("先想x");
  await app.press("id:voice-deliver");
  await app.waitFor("id:ai-voice-review");
  expect(app.value(input)).toBe("先想x");
  await app.press(mic);
  expect(app.value(input)).toBe("先想x主动复述");
  expect(app.storage()["assistant.questionCount"]).toBeUndefined();
});

for (const mode of ["late", "late-open"]) {
  test("取消后忽略迟到的录音和转写 " + mode, async () => {
    using app = await open("./AssistantStudy.tsx", { ...options, storage: { "voice.mode": mode } });
    await app.waitFor(input);
    await app.type(input, "草稿");
    await app.press(mic);
    if (mode === "late") {
      await app.waitFor(recording);
      await app.press(mic);
      await app.waitFor("id:ai-voice-transcribing");
    } else {
      await app.waitUntil(() => !!app.storage()["voice.token"]);
    }
    await app.press(cancel);
    await app.waitFor(send);
    await app.press("id:voice-deliver");
    await app.waitUntil(() => app.storage()["voice.delivered"] === app.storage()["voice.token"]);
    expect(app.storage()["voice.cancelled"]).toBe(app.storage()["voice.token"]);
    expect(app.value(input)).toBe("草稿");
    expect(app.shows(recording)).toBe(false);
  });
}

for (const mode of ["denied", "none", "empty", "failed"]) {
  test("录音失败可直接继续打字 " + mode, async () => {
    using app = await open("./AssistantStudy.tsx", { ...options, storage: { "voice.mode": mode } });
    await app.waitFor(input);
    await app.type(input, "保留");
    await app.press(mic);
    if (mode === "empty" || mode === "failed") {
      await app.waitFor(recording);
      await app.press(mic);
    }
    await app.waitFor("id:ai-voice-error");
    if (mode === "none") expect(app.storage()["voice.token"]).toBeUndefined();
    expect(app.value(input)).toBe("保留");
    await app.keyboard.press("b");
    await app.waitFor(send);
    expect(app.value(input)).toBe("保留b");
  });
}

test("空框开始听写就暂停自动提醒，取消后恢复，题卡作答也不插话", async () => {
  using app = await open("./AssistantStudy.tsx", {
    ...options, storage: { "assistant.scenario": "review", "assistant.testReminders": "yes" },
  });
  await app.waitFor(mic);
  await app.waitUntil(() => app.storage()["auto.started"] === "1");
  await app.press(mic);
  await app.waitFor(recording);
  expect(app.value(input)).toBe("");
  expect(app.storage()["auto.paused"]).toBe("yes");
  await app.press("id:auto-tick");
  expect(app.storage()["auto.started"]).toBe("1");
  await app.press(cancel);
  await app.waitFor(mic);
  await app.press("id:auto-tick");
  await app.waitUntil(() => app.storage()["auto.started"] === "2");
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-write");
  await app.type("id:assistant-next-step-write", "先想想原句中的条件");
  await app.press("id:auto-tick");
  expect(app.storage()["auto.started"]).toBe("2");
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("id:assistant-next-step-write", { state: "gone" });
  await app.press("id:auto-tick");
  expect(app.storage()["auto.started"]).toBe("3");
});

test("到达录音上限时自动收尾，不会直接提交", async () => {
  using app = await open("./AssistantStudy.tsx", { ...options, storage: { "voice.mode": "limit" } });
  await app.waitFor(mic);
  await app.press(mic);
  await app.waitUntil(() => app.value(input) === "主动复述");
  expect(app.storage()["assistant.questionCount"]).toBeUndefined();
});

test("题卡的语音答案不会覆盖助理草稿，回车不提前核对", async () => {
  using app = await open("./AssistantStudy.tsx", { ...options, storage: { "assistant.scenario": "review" } });
  await requestStudy(app);
  await app.waitFor("id:study-voice-mic");
  await app.type(input, "另一个问题");
  await app.press("id:study-voice-mic");
  await app.waitFor("id:study-voice-recording");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.value("id:assistant-next-step-write") === "主动复述");
  expect(app.value(input)).toBe("另一个问题");
  expect(app.shows("id:assistant-next-step-reveal")).toBe(true);
});
