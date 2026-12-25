/**
 * [INPUT]: HighlightDeleteAction 提供划线删除入口。AssistantStudy 在长对话里模拟浏览器的指定练习。知识本使用真实操作栏。
 * [OUTPUT]: 核验题目身份、改译后作答、旧题恢复、空回执、原文往返和首访。
 * [POS]: 不依赖网络和用户书库。Windows 与 macOS 共用真实视图。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { fits, requestStudy, settled, shot, visible } from "./AssistantStudyChecks";

const panel = "id:assistant-next-step-card";
const answer = "id:assistant-next-step-write";
const reveal = "id:assistant-next-step-reveal";
const close = "id:assistant-practice-close";
const hint = "id:assistant-next-step-translation-toggle";
const note = "这里没有统计中途退出的读者。";

test("浏览器点名的划线在最新对话出现，改译重开保留回答，回原文再回来", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", {
    platform: "windows", locale: "zh-CN", width, height: 844, reducedMotion: true,
    storage: { "assistant.scenario": "browser" },
  });
  await app.setViewport(width, 844);
  await app.waitFor("id:assistant-turn-history-24");
  expect(app.shows(panel)).toBe(false);
  await app.type("id:ai-composer-input", "我的聊天草稿留在这里");
  await app.scroll("id:assistant-conversation-scroll", -1700);
  await app.press("id:from-page");
  await settled(app, "assistant-next-step-write");
  const last = app.layout("id:assistant-turn-history-24")!;
  expect(app.layout(panel)!.y).toBeGreaterThanOrEqual(last.y + last.height - 1);
  expect(app.storage()["assistant.selected"]).toBe("web-62");
  expect(app.storage()["assistant.practiceRequests"]).toBeUndefined();
  expect(app.texts().join(" ")).toContain(note);
  expect(app.texts().join(" ")).not.toContain("many returning readers");
  fits(app, "practice-close", width);
  await shot(app, "browser-question");
  await app.press(hint);
  await app.waitFor("id:assistant-next-step-translation-hint");
  expect(app.texts().join(" ")).toContain("回访读者");
  await app.type(answer, "大概六成读者还记得。");
  await app.press("id:from-edited");
  await app.waitUntil(() => app.texts().join(" ").includes("改译后"));
  expect(app.storage()["assistant.revision"]).toBe("1");
  await app.press(reveal);
  await app.waitFor("id:assistant-next-step-attempt");
  expect(app.texts().join(" ")).toContain("大概六成读者还记得。");
  expect(app.texts().join(" ")).toContain(note);
  await shot(app, "browser-review");
  await app.press("id:assistant-next-step-primary");
  await app.waitFor("id:article-document");
  await app.press("id:reader-return-btn");
  await settled(app, "assistant-next-step-attempt");
  expect(app.texts().join(" ")).toContain("大概六成读者还记得。");
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  await app.press(close);
  await app.waitUntil(() => !app.shows(panel));
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.question"] === "我的聊天草稿留在这里");
});

test("错误回执不替换旧题。连续打开三道题，逐题返回核对过的回答和草稿", async () => {
  using app = await open("./AssistantStudy.tsx", {
    platform: "macos", locale: "zh-CN", width: 545, height: 810, reducedMotion: true,
    storage: { "assistant.scenario": "browser" },
  });
  await requestStudy(app, "考考我");
  await settled(app, "assistant-next-step-write");
  await app.type(answer, "自己的复述");
  for (const [action, id] of [["missing", "removed"], ["wrong", "mismatch"]]) {
    await app.press("id:from-" + action);
    await app.waitUntil(() => app.storage()["assistant.selected"] === id);
    expect(app.shows("text:回到上一题")).toBe(false);
  }
  await app.press("id:from-page");
  await app.waitFor("text:回到上一题");
  await app.type(answer, "第2题作答");
  await app.press(reveal);
  await app.waitFor("id:assistant-next-step-answer");
  expect(app.texts().join(" ")).toContain(note);
  expect(app.texts().join(" ")).not.toContain("自己的复述");
  await app.press("id:from-third");
  await app.waitFor("text:另一份学习手记");
  await app.waitFor(reveal);
  expect(app.texts().join(" ")).not.toContain("第2题作答");
  await app.press(close);
  await app.waitFor("id:assistant-next-step-attempt");
  expect(app.texts().join(" ")).toContain("第2题作答");
  expect(app.texts().join(" ")).toContain(note);
  await app.press(close);
  await app.waitFor(reveal);
  await app.press(reveal);
  await app.waitFor("id:assistant-next-step-attempt");
  expect(app.texts().join(" ")).toContain("自己的复述");
  expect(app.texts().join(" ")).toContain("active recall");
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
});

test("知识本窄栏可以用指定题开始首次练习，结束才显示角色选择", async () => {
  using app = await open("./AssistantStudy.tsx", {
    platform: "windows", locale: "zh-CN", width: 440, height: 740, colorScheme: "dark", reducedMotion: true,
    storage: { "assistant.scenario": "knowledge" },
  });
  await app.setViewport(440, 740);
  await settled(app, "quote-practice-web-62");
  for (const name of ["practice", "poster", "copy", "source"]) {
    expect(Boolean(visible(app, "quote-" + name + "-web-62"))).toBe(true);
  }
  expect(Boolean(visible(app, "kv-hl-del-web-62-btn"))).toBe(true);
  await app.press("id:quote-practice-web-62");
  await settled(app, "assistant-next-step-write");
  expect(app.storage()["assistant.selected"]).toBe("web-62");
  expect(app.shows("id:onboard-avatar-pick-btn")).toBe(false);
  await app.type(answer, "62%");
  await app.press(reveal);
  await app.waitFor("text:和原文一致");
  await shot(app, "knowledge-recall");
  await app.press(close);
  await app.waitFor("id:onboard-avatar-pick-btn");
  expect(app.shows(panel)).toBe(false);
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
});
