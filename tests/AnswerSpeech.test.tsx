/**
 * [INPUT]: AnswerSpeech 提供合成回答。NSH 测试窗口提供按钮边界和音频事件。
 * [OUTPUT]: 核对朗读换句与停止的位置、延迟反馈、短句合并成段和自然结束。
 * [POS]: 测量真实回答操作栏，独立于系统音色和网络。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { shot } from "./AssistantStudyChecks";

const button = "id:ai-answer-read-aloud";
const more = "id:ai-save-note-more";
const options = { platform: "macos", locale: "zh-CN", width: 360, height: 220, clock: {} } as const;

test("回答朗读从启动到换句和停止，操作栏保持原位", async () => {
  using app = await open("./AnswerSpeech.tsx", options);
  await app.waitFor(button);
  const measure = () => {
    const { x, y, width, height } = app.layout(button)!;
    return [x, y, width, height, app.layout(more)!.x];
  };
  const initial = measure();
  expect(initial.slice(2, 4)).toEqual([26, 26]);
  expect(app.accessibility(button)?.label).toBe("朗读本条回答");
  await app.press(button);
  await app.waitFor("text:assistant:one/loading");
  expect(measure()).toEqual(initial);
  expect(app.accessibility(button)?.label).toBe("停止朗读");
  await app.clock!.runFor(400);
  expect(app.accessibility(button)?.busy).toBe(true);
  expect(measure()).toEqual(initial);
  await shot(app, "speech-loading");
  await app.press("id:playing");
  await app.waitFor("text:assistant:one/playing");
  expect(app.accessibility(button)?.busy).toBe(false);
  expect(measure()).toEqual(initial);
  await app.hover(button);
  await app.clock!.runFor(350);
  expect(measure()).toEqual(initial);
  await shot(app, "speech-playing");
  await app.press("id:loading");
  expect(measure()).toEqual(initial);
  await app.press(button);
  await app.waitFor("text:none/idle");
  expect(measure()).toEqual(initial);
});

test("短等待不闪烁，慢合成可以停止，切到另一回答会撤销等待提示", async () => {
  using app = await open("./AnswerSpeech.tsx", { ...options, reducedMotion: true, colorScheme: "dark" });
  await app.waitFor(button);
  await app.press(button);
  await app.clock!.runFor(80);
  expect(app.accessibility(button)?.busy).toBe(false);
  await app.press("id:playing");
  await app.clock!.runFor(300);
  expect(app.accessibility(button)?.busy).toBe(false);
  await app.press("id:loading");
  await app.clock!.runFor(300);
  expect(app.accessibility(button)?.busy).toBe(true);
  await shot(app, "speech-reduced");
  await app.press(button);
  await app.waitFor("text:none/idle");
  expect(app.accessibility(button)?.busy).toBe(false);
  await app.press(button);
  await app.press("id:other");
  await app.clock!.runFor(300);
  expect(app.accessibility(button)?.label).toBe("朗读本条回答");
  expect(app.accessibility(button)?.busy).toBe(false);
});

// 本地改动：云端音色把相邻短句合并成一段合成，减少段间停顿，两句短回答只播一段。
test("短句合并成一段朗读，逗号不断开，播完自然结束", async () => {
  using app = await open("./AnswerSpeech.tsx", { ...options, locale: "en", storage: { "speech.audio": "1" } });
  await app.waitFor(button);
  const position = app.layout(more)!.x;
  await app.press(button);
  await app.waitFor("text:assistant:one/playing");
  expect(app.accessibility(button)?.label).toBe("Stop");
  expect(app.layout(more)!.x).toBe(position);
  expect(app.accessibility(button)?.busy).toBe(false);
  await app.endAudio();
  await app.waitFor("text:assistant:one/ended");
  expect(app.accessibility(button)?.label).toBe("Read this answer aloud");
  expect(app.layout(more)!.x).toBe(position);
});
