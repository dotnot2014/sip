/**
 * [INPUT]: AssistantStudy 提供两段对话、绘图请求和延迟麦克风回执。
 * [OUTPUT]: 在 macOS 和 Windows 验证原生窗口并截图。覆盖语义检索、来源回跳和图库菜单。验证上文绘图、历史切回、拒绝跨会话取材和首次允许后自动录音。
 * [POS]: 覆盖学习助理的原生输入和请求边界。测试不调用外部模型。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { assistantImageSource } from "../src/utils/assistantImage";
import { requestStudy, shot, fits } from "./AssistantStudyChecks";

const options = { platform: "macos", width: 820, height: 740, locale: "zh-CN", storage: { "assistant.scenario": "session-image" } } as const;
const text = "做成一个图片展示吧";

test("省略的主题只取最近回答，选文优先，长文保留结论", () => {
  const messages = [
    { role: "assistant" as const, id: "a0", content: "不应泄露的旧主题", createdAt: 1 },
    { role: "user" as const, id: "q", content: "讨论的主题", createdAt: 2 },
    { role: "assistant" as const, id: "a", content: "<think>隐私</think>首段" + "中".repeat(3500) + "最后的结论", createdAt: 3 },
  ];
  for (const prompt of [text, "做一个图片展示吧", "把上面的做成图片", "用一张图展示", "做成一張圖", "把这个做成图", "做成一张图，16:9", "画一张信息图", "Turn this into an image", "この内容を画像にして"]) {
    const source = assistantImageSource(prompt, null, messages, false) || "";
    expect(source).toContain("讨论的主题");
    expect(source).toContain("首段");
    expect(source).toContain("最后的结论");
    expect(source.includes("隐私") || source.includes("旧主题")).toBe(false);
    expect(source.length < 2400).toBe(true);
  }
  for (const prompt of ["画一只猫", "画一张这个城市的图片", "Draw an image of this cat", "做一个小狗的图片", "如何把上面的做成图片？", "不要把上面做成图片", "把上面做成流程图", "总结一下"]) {
    expect(assistantImageSource(prompt, null, messages, false)).toBeUndefined();
  }
  expect(assistantImageSource(text, null, [], false)).toBe(null);
  const selection = assistantImageSource(text, "只画选中句子", messages, false)!;
  expect(selection).toContain("只画选中句子");
  expect(selection.includes("最后的结论")).toBe(false);
});

test("原句进入生图接口，气泡沿用用户短句", async () => {
  using app = await open("./AssistantStudy.tsx", options);
  await requestStudy(app, text);
  await app.waitUntil(() => !!app.storage()["session.append"]);
  expect(app.storage()["session.image"]).toContain("算法筛选了极端样本");
  expect(app.storage()["session.image"]).toContain("为什么情绪更容易传播");
  expect(app.storage()["session.append"]).toBe("main/" + text);
  expect(app.storage()["assistant.questionCount"]).toBeUndefined();
});

for (const platform of ["macos", "windows"] as const) {
  test(platform + " 新对话不继承旧主题，恢复历史时找回原草稿", async () => {
    using app = await open("./AssistantStudy.tsx", { ...options, platform });
    await app.waitFor("id:ai-composer-input");
    await app.type("id:ai-composer-input", "先保留");
    await app.press("id:assistant-new-chat");
    await app.waitUntil(() => app.storage()["session.switch"] === "main/" && !app.value("id:ai-composer-input"));
    await app.setViewport(366, 740);
    fits(app, "new-chat", 366);
    fits(app, "chat-history", 366);
    await requestStudy(app, text);
    await app.wait(100);
    expect(app.storage()["session.image"]).toBeUndefined();
    expect(app.value("id:ai-composer-input")).toBe(text);
    await app.clear("id:ai-composer-input");
    expect(app.value("id:ai-composer-input")).toBe("");
    await app.press("id:assistant-chat-history");
    await app.waitFor("id:assistant-session-main");
    await shot(app, "session-history-" + platform);
    await app.press("id:assistant-session-main");
    await app.waitUntil(() => app.value("id:ai-composer-input") === "先保留");
    expect(app.texts().join("")).toContain("算法筛选了极端样本");
  });
}

test("首次授权回执自动衔接录音，点击完成只转写到草稿", async () => {
  using app = await open("./AssistantStudy.tsx", { ...options, storage: { "voice.mode": "late-open" } });
  await app.waitFor("id:ai-voice-mic");
  await app.press("id:ai-voice-mic");
  await app.waitUntil(() => !!app.storage()["voice.token"]);
  await app.waitFor("id:ai-voice-opening");
  await app.press("id:voice-deliver");
  await app.waitFor("id:ai-voice-recording");
  expect(app.shows("id:ai-voice-error")).toBe(false);
  await app.press("id:ai-voice-mic");
  await app.waitUntil(() => app.value("id:ai-composer-input") === "主动复述");
  expect(app.storage()["voice.finished"]).toBe(app.storage()["voice.token"]);
  expect(app.storage()["assistant.questionCount"]).toBeUndefined();
});

test("发送前显示素材来源，取消本次绘图后只走文字问答", async () => {
  using app = await open("./AssistantStudy.tsx", options);
  await app.waitFor("id:ai-composer-input");
  await app.type("id:ai-composer-input", text);
  await app.waitFor("id:ai-composer-opt-in-draw");
  expect(app.texts().join("")).toContain("用上一条回答画图");
  await shot(app, "image-source");
  await app.press("id:ai-composer-opt-in-draw");
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.question"] === text);
  expect(app.storage()["session.image"]).toBeUndefined();
});

const recall = { ...options, storage: { "assistant.scenario": "recall" } };
test("从来源查看记忆版本变化，再回到原会话开头", async () => {
  using app = await open("./AssistantStudy.tsx", recall);
  await app.waitFor("id:memory-sources-a2");
  await app.press("id:memory-sources-a2");
  await app.waitFor("id:memory-source-a2-past");
  await shot(app, "recall-sources");
  await app.press("id:memory-source-a2-memory");
  await app.waitFor("id:memory-edit-1");
  expect(app.texts().join("")).toContain("这份记忆后来已修改");
  await shot(app, "recall-edit");
  await app.press("id:assistant-preferences-cancel");
  await app.press("id:memory-source-a2-past");
  await app.waitUntil(() => app.storage().selected === "2/main");
  await app.wait(400);
  await shot(app, "recall-jump");
  expect(app.texts().join("")).toContain("怎样让单词记得久一点");
});

test("窄窗展示自动摘要，语义查询结果可打开原问答", async () => {
  using app = await open("./AssistantStudy.tsx", { ...recall, width: 366 });
  await app.setViewport(366, 740);
  await app.waitFor("id:assistant-chat-history");
  await app.press("id:assistant-chat-history");
  await app.waitFor("id:assistant-session-main");
  expect(app.texts().join("")).toContain("间隔重复法");
  await app.type("id:assistant-history-search", "spaced repetition");
  await app.waitFor("id:assistant-hit-q-old");
  expect(app.storage().searched).toBe("spaced repetition");
  await shot(app, "recall-search");
  await app.press("id:assistant-hit-q-old");
  await app.waitUntil(() => app.storage().selected === "2/main");
});

const gallery = { ...options, width: 520, height: 920, storage: { "assistant.scenario": "gallery" } };
test("助理历史图卡可预览、缩放和切换同一回答中的配图，下载始终使用当前原图", async () => {
  using app = await open("./AssistantStudy.tsx", gallery);
  await app.waitFor("id:image-card-preview");
  await shot(app, "gallery-card");
  await app.press("id:image-card-preview");
  await app.waitFor("id:media-lightbox-image");
  await app.press("id:media-lightbox-zoom-in");
  expect(app.texts().join("")).toContain("125%");
  await app.press("id:media-lightbox-prev");
  await app.setViewport(366, 740);
  expect(app.texts().join("")).toContain("100%");
  for (const action of ["download", "copy", "close"]) {
    const rect = app.layout("id:media-lightbox-" + action)!;
    expect(rect.clipped).toBe(false);
    expect(rect.x + rect.width).toBeLessThanOrEqual(366.5);
  }
  await shot(app, "gallery-preview");
  await app.press("id:media-lightbox-download");
  await app.waitUntil(() => !!app.storage().downloaded);
  expect(app.storage().downloaded).toContain("second.jpg");
  await app.press("id:media-lightbox-close");
  await app.waitUntil(() => !app.shows("id:media-lightbox-image"));
  await app.press("id:image-card-zoom");
  await app.waitFor("id:media-lightbox-image");
  await app.press("id:media-lightbox-close");
  await app.press("id:image-card-download");
  await app.waitUntil(() => app.storage().downloaded?.includes("figure%201.jpg") === true);
  await app.press("id:image-card-reveal");
  await app.waitUntil(() => !!app.storage().revealed);
  expect(app.storage().revealed).toBe(app.storage().downloaded);
});

test("生成图右键提供复制图片、下载、路径、原图和预览操作", async () => {
  using app = await open("./AssistantStudy.tsx", gallery);
  await app.waitFor("id:image-card-preview");
  await app.rightClick("id:image-card-preview");
  const labels = app.menu()?.map(entry => entry.label) ?? [];
  for (const label of ["复制图片", "下载图片", "复制本地路径", "显示原图文件", "查看大图"]) expect(labels).toContain(label);
  await app.chooseMenuItem("下载图片");
  await app.waitUntil(() => !!app.storage().downloaded);
  expect(app.storage().downloaded).toContain("figure%201.jpg");
  await app.press("id:image-card-copy");
  await app.waitUntil(() => !!app.storage().copied);
  expect(app.storage().copied).toBe(app.storage().downloaded);
});
