/**
 * [INPUT]: AssistantPreferences 隔离窗口、模拟阅读记忆和设置回执。
 * [OUTPUT]: 验证逐行纠错、移除和跨会话开关。学习回顾可独立开关。核实预测开关仅在本机保存。验证窄窗、午夜、仅写改动字段、快捷主题合并及保护高级草稿。
 * [POS]: 学习助理偏好与提醒的交互回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test, type App } from "nsh/test";

const saved = (app: App) => JSON.parse(app.texts().find((text) => text.startsWith("SAVED:"))?.slice(6) || "{}");

async function replaceText(app: App, selector: string, text: string) {
  await app.press(selector);
  await app.keyboard.press("mod+a");
  await app.type(selector, text);
}

async function openDialog(app: App) {
  await app.press("id:prefs-open");
  await app.waitFor("id:assistant-topic-more");
}

async function save(app: App) {
  await app.press("id:assistant-memory-save-btn");
  await app.waitUntil(() => !app.shows("id:assistant-preferences-dialog"));
  return saved(app);
}

test("偏好与提醒在窄窗可操作，午夜两个字段各自按 0 写入", async () => {
  using app = await open("./AssistantPreferences.tsx", { locale: "zh-CN", platform: "macos", width: 325, height: 500 });
  await openDialog(app);
  const card = app.layout("id:assistant-preferences-dialog")!;
  for (const tab of ["memory", "heartbeat", "user", "logs"]) {
    const box = app.layout(`id:assistant-mem-tab-${tab}`)!;
    expect(box.clipped).toBe(false);
    expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
  }
  await app.press("id:assistant-mem-tab-heartbeat");
  await app.waitFor("id:assistant-quiet-start");
  await replaceText(app, "id:assistant-quiet-start", "0");
  await replaceText(app, "id:assistant-quiet-end", "0");
  await app.press("id:assistant-heartbeat-toggle");
  const patch = await save(app);
  expect(patch.quietHoursStart).toBe(0);
  expect(patch.quietHoursEnd).toBe(0);
  expect(typeof patch.heartbeatEnabled).toBe("boolean");
  expect(patch.memoryMarkdown).toBeUndefined();
  expect(patch.userProfileMarkdown).toBeUndefined();
});

test("添加主题可跨标签保留，并合并保存前更新的 Markdown 正文", async () => {
  using app = await open("./AssistantPreferences.tsx", { locale: "zh-CN", platform: "macos", width: 640, height: 560 });
  await openDialog(app);
  expect(app.shows("id:assistant-memory-md-input")).toBe(false);
  await app.type("id:assistant-topic-more", "河岸修复");
  await app.press("id:assistant-topic-add-more");
  await app.type("id:assistant-topic-less", "营销文章");
  await app.press("id:assistant-mem-tab-heartbeat");
  await app.press("id:assistant-mem-tab-memory");
  await app.press("id:assistant-advanced-memory");
  await app.waitFor("id:assistant-memory-md-input");
  const patch = await save(app);
  expect(patch.memoryMarkdown).toContain("- 河岸修复");
  expect(patch.memoryMarkdown).toContain("## 不想看 / 降权方向\n- 营销文章");
  expect(patch.memoryMarkdown).toContain("保留这一段正文。");
  expect(patch.memoryMarkdown).toContain("其他窗口刚添加的正文。");
  expect(patch.heartbeatEnabled).toBeUndefined();
});

test("已改高级记忆遇到并发更新时保留草稿并阻止覆盖", async () => {
  using app = await open("./AssistantPreferences.tsx", { locale: "zh-CN", platform: "macos", width: 640, height: 560 });
  await openDialog(app);
  await app.press("id:assistant-advanced-memory");
  await app.type("id:assistant-memory-md-input", "我的未存草稿");
  await app.press("id:assistant-memory-save-btn");
  await app.waitFor("id:assistant-preferences-conflict");
  expect(app.shows("id:assistant-memory-md-input")).toBe(true);
  expect(saved(app)).toEqual({});
});

test("超出范围的提醒输入保留在原处，取消不会写设置", async () => {
  using app = await open("./AssistantPreferences.tsx", { locale: "zh-CN", platform: "macos", width: 640, height: 560 });
  await openDialog(app);
  await app.press("id:assistant-mem-tab-heartbeat");
  await replaceText(app, "id:assistant-quiet-start", "24");
  await app.press("id:assistant-memory-save-btn");
  await app.waitFor("id:assistant-reminder-invalid");
  expect(saved(app)).toEqual({});
  await app.press("id:assistant-preferences-cancel");
  await app.waitUntil(() => !app.shows("id:assistant-preferences-dialog"));
  expect(saved(app)).toEqual({});
});

test("预测开关可关闭再开启，状态只写在这台设备", async () => {
  using app = await open("./AssistantPreferences.tsx", { locale: "zh-CN", platform: "macos", width: 640, height: 560 });
  const key = "sip.assistant.predictions";
  for (const expected of ["off", "on"]) {
    await openDialog(app);
    await app.press("id:assistant-prediction-toggle");
    await app.press("id:assistant-memory-save-btn");
    await app.waitUntil(() => !app.shows("id:assistant-preferences-dialog"));
    expect(app.storage()[key]).toBe(expected);
    expect(app.texts().find(text => text.startsWith("SAVED:"))).toBe("SAVED:");
  }
});

test("跨月学习回顾可独立保存，切换标签不重置草稿", async () => {
  using app = await open("./AssistantPreferences.tsx", { locale: "zh-CN", platform: "macos", width: 420, height: 540 });
  for (const enabled of [false, true]) {
    await openDialog(app);
    await app.press("id:assistant-history-toggle");
    await app.press("id:assistant-mem-tab-heartbeat");
    expect(await save(app)).toEqual({ learningHistoryEnabled: enabled });
  }
});

test("逐条改正和移除只修改目标行，带原版本保存并独立关闭跨对话引用", async () => {
  using app = await open("./AssistantPreferences.tsx", {
    locale: "zh-CN", platform: "macos", width: 670, height: 820, storage: { "memory.stable": "yes" },
  });
  await openDialog(app);
  await app.press("id:assistant-cross-toggle");
  await app.press("id:memory-edit-3");
  await app.clear("id:memory-entry-input");
  await app.type("id:memory-entry-input", "河流生态");
  await app.press("id:memory-remove-6");
  const patch = await save(app);
  expect(patch.crossSessionEnabled).toBe(false);
  expect(patch.expectedMemoryMarkdown).toContain("- 水生态");
  expect(patch.memoryMarkdown).toContain("## 关注领域\n- 河流生态");
  expect(patch.memoryMarkdown.includes("保留这一段正文")).toBe(false);
});
