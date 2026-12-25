/**
 * [INPUT]: AssistantStudy 拦截模型回执。用本机存储模拟再次打开。
 * [OUTPUT]: 核对窄窗预测自动换行。验证整句采纳、编辑与发送。覆盖取消、输入法、草稿优先和设备偏好。
 * [POS]: 驱动真实助理输入框与偏好窗口。只使用合成会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { assistantReplyPreview } from "../src/utils/assistantNextStep";
import { shot } from "./AssistantStudyChecks";

const input = "id:ai-composer-input";
const tab = "id:ai-composer-tab";
const starter = "这周我读到了哪些相反的观点？";
const question = "62% 的学生能举出例子，这能说明复习有效吗？";
const next = "如果没有对照组，能用复习前的成绩来比较吗？";
const storage = { "assistant.prediction": next };

test("流式预测逐字到达时始终隐藏，正文链接仍然可见", () => {
  const body = "参考 [SIP](https://example.com) 的例子。\n";
  const footer = "[SIP_NEXT] " + next;
  for (let n = 1; n <= footer.length; n++) {
    const content = body + "  " + footer.slice(0, n);
    expect(assistantReplyPreview(content)).toBe(body);
    expect(assistantReplyPreview(JSON.stringify({ reply: content }))).toBe(body);
  }
  expect(assistantReplyPreview(body + "[SIP](https://example.com)")).toBe(body + "[SIP](https://example.com)");
  expect(assistantReplyPreview(body + "[SIP_MEMORY_ADD] 偏好\n" + footer)).toBe(body);
});

test("开场示例只在 Tab 后进入草稿，回车才发送", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 790, height: 730 });
  await app.waitFor(tab);
  await app.type(input, "");
  expect(app.value(input)).toBe("");
  await app.keyboard.press("enter");
  expect(app.storage()["assistant.questionCount"]).toBeUndefined();
  await app.keyboard.press("tab");
  expect(app.value(input)).toBe(starter);
  expect(app.shows(tab)).toBe(false);
  expect(app.storage()["assistant.questionCount"]).toBeUndefined();
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.storage()["assistant.questionCount"] === "1");
  expect(app.storage()["assistant.question"]).toBe(starter);
});

test("预测与正文分开，窄窗 Tab 后在句尾编辑，回车仅发送编辑稿", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width: 440, height: 740,
    colorScheme: "dark", reducedMotion: true, storage });
  await app.setViewport(440, 740);
  await app.waitFor(tab);
  await app.type(input, question);
  expect(app.shows(tab)).toBe(false);
  await app.keyboard.press("enter");
  await app.waitFor(tab);
  expect(app.storage()["assistant.predictionRequested"]).toBe("true");
  expect(app.value(input)).toBe("");
  expect(app.shows("text:" + next)).toBe(true);
  const btn = app.layout(tab)!;
  expect(btn.clipped).toBe(false);
  expect(btn.x + btn.width).toBeLessThanOrEqual(440);
  await shot(app, "prediction");
  await app.setViewport(331, 740);
  expect(app.layout(tab)!.clipped).toBe(false);
  // 无窗口的模拟输入框不测量占位字形。原生宿主按真实换行计算高度。
  if (await shot(app, "prediction-wrapped")) expect(app.layout(input)!.height).toBeGreaterThan(28);
  await app.setViewport(440, 740);
  await app.keyboard.press("tab");
  expect(app.value(input)).toBe(next);
  expect(app.storage()["assistant.questionCount"]).toBe("1");
  await shot(app, "prediction-filled");
  await app.keyboard.press("x");
  expect(app.value(input)).toBe(next + "x");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.storage()["assistant.questionCount"] === "2");
  expect(app.storage()["assistant.question"]).toBe(next + "x");
  await app.waitUntil(() => !app.shows("id:ai-composer-stop"));
  expect(app.shows(tab)).toBe(false);
});

test("Esc 只放弃当前建议，新的回答仍能给出预测，鼠标采纳不发送", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 860, height: 720, storage });
  await app.waitFor(tab);
  await app.type(input, "");
  await app.keyboard.press("escape");
  expect(app.shows(tab)).toBe(false);
  await app.type(input, question);
  await app.keyboard.press("enter");
  await app.waitFor(tab);
  await shot(app, "prediction-wide");
  await app.press(tab);
  expect(app.value(input)).toBe(next);
  expect(app.storage()["assistant.questionCount"]).toBe("1");
});

test("输入法组字和自主输入即放弃建议，删空不复现", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", storage });
  await app.waitFor(tab);
  await app.compose(input, "wo");
  expect(app.shows(tab)).toBe(false);
  await app.compose(input, "");
  await app.type(input, question);
  await app.keyboard.press("enter");
  await app.waitFor(tab);
  await app.type(input, "z");
  expect(app.shows(tab)).toBe(false);
  await app.keyboard.press("backspace");
  expect(app.value(input)).toBe("");
  expect(app.shows(tab)).toBe(false);
  expect(app.storage()["assistant.questionCount"]).toBe("1");
});

test("关闭预测后，新对话不展示也不请求预测", async () => {
  const key = "sip.assistant.predictions";
  using reopened = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN",
    storage: { ...storage, [key]: "off" } });
  await reopened.waitFor(input);
  expect(reopened.shows(tab)).toBe(false);
  await reopened.type(input, question);
  await reopened.keyboard.press("enter");
  await reopened.waitUntil(() => reopened.storage()["assistant.questionCount"] === "1");
  expect(reopened.storage()["assistant.predictionRequested"]).toBe("false");
  expect(reopened.shows(tab)).toBe(false);
});
