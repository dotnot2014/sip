/**
 * [INPUT]: requestStudy 从输入框发起选读。AssistantStudy 装载真实卡片和阅读器。合成书库按反馈顺序回传同主题原句。
 * [OUTPUT]: 检查对读重试、草稿保留和双出处各自展开、回跳与位置恢复。验证主动导读和五分钟选读的请求、原卡保留与跨文定位。覆盖同文跨卡改选、写入失败、迟到和无结果。
 * [POS]: 通过 NSH 操作 macOS 和 Windows 窗口。独立于模型和本机书库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { fits, requestStudy, settled, shot, visible } from "./AssistantStudyChecks";

type App = Awaited<ReturnType<typeof open>>;

async function retryPickLike(app: App, title = "给你读过的文章留一道问题", en = false) {
  await requestStudy(app, en ? "I have five minutes" : "我只有五分钟");
  await app.waitFor("id:assistant-pick-like-a1");
  await app.press("id:assistant-pick-like-a1");
  await app.waitUntil(() => app.storage()["assistant.feedback"] === "more_like/1");
  expect(app.storage()["assistant.relatedRequest"]).toBeUndefined();
  await app.press("id:assistant-pick-like-a1");
  await app.waitUntil(() => Boolean(app.storage()["assistant.relatedRequest"]));
  expect(app.storage()["assistant.feedback"]).toBe("more_like/2");
  const request = JSON.parse(app.storage()["assistant.relatedRequest"]!);
  expect(request.id).toBe("a1");
  expect(request.startQuote).toContain("合上书以后，先写下一个你仍然回答不了的问题");
  expect(request.startQuote).toContain("留给下次练习。");
  expect(app.storage()["assistant.evidence"]).toBe(title + " " + request.startQuote);
}

async function showRelated(app: App, owner: "daily" | "pick", width: number) {
  const name = "related-" + owner + "-a1";
  const id = "assistant-" + name;
  await app.waitUntil(() => Boolean(app.layout("id:" + id)));
  if (!visible(app, id)) await app.scroll("id:assistant-conversation-scroll", 260);
  await settled(app, id);
  fits(app, name, width);
  const text = app.texts().join(" ");
  expect(text).toContain("从一道题到一次复测");
  expect(text).not.toContain("另一篇的摘要不用于定位");
  expect(app.storage()["assistant.relatedOpened"]).toBeUndefined();
  return text;
}

// 同篇长文中有两个相距 36 段的落点。只打开文章或总跳到第一处均不合格。
async function checkPassage(app: App, lower: number, upper: number) {
  await app.waitFor("id:article-document");
  await app.wait(350);
  const doc = app.layout("id:article-document")!;
  const position = (app.layout("id:article-scroll")!.y - doc.y) / doc.height;
  expect(position).toBeGreaterThan(lower);
  expect(position).toBeLessThan(upper);
}

test("zh-CN 主动导读喜欢后保留原卡，点同主题原句直达另一篇的粗体段", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 720, height: 890,
    storage: { "assistant.scenario": "daily", "assistant.related": "ready" }, reducedMotion: true });
  await app.setViewport(720, 890);
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-like");
  expect(app.storage()["assistant.relatedRequest"]).toBeUndefined();
  await app.press("id:assistant-next-step-like");
  const text = await showRelated(app, "daily", 720);
  expect(JSON.parse(app.storage()["assistant.relatedRequest"]!)).toEqual({
    id: "a1", startQuote: "四周后，在同一道问题上能举出例子的学生占 62%。",
  });
  expect(text).toContain("接着读「同一道问题」");
  expect(text).toContain("复测时仍然使用同一道问题，只比较参加过两次测验的学生。");
  expect(text).toContain("学生占 62%");
  fits(app, "next-step-primary", 720);
  await shot(app, "related-daily-zh-CN");
  await app.press("id:assistant-related-daily-a1");
  await checkPassage(app, 0.22, 0.48);
  expect(app.storage()["assistant.relatedOpened"]).toBe("a3");
  await app.press("id:reader-return-btn");
  await app.waitFor("id:assistant-next-step-primary");
  expect(app.texts().join(" ")).toContain("学生占 62%");
  await app.waitFor("id:assistant-related-daily-a1");
  expect(app.storage()["assistant.lastAction"]).toBe("article:a1/more_like/0");
  expect(app.storage()["assistant.questionCount"]).toBeUndefined();
});

test("en Windows 440px 五分钟选读重试成功才取同主题段，点入另一篇的链接段", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "en", width: 440, height: 880,
    storage: { "assistant.scenario": "timed", "assistant.related": "ready" }, reducedMotion: true });
  await app.setViewport(440, 880);
  await retryPickLike(app, undefined, true);
  const text = await showRelated(app, "pick", 440);
  expect(text).toContain("Keep reading about “生活中的一个例子”");
  expect(text).toContain("请用生活中的一个例子说明这个概念，再换个场景试一次。");
  fits(app, "pick-open-a1", 440);
  fits(app, "related-pick-a1-discuss", 440);
  await shot(app, "related-pick-en");
  await app.press("id:assistant-related-pick-a1");
  await checkPassage(app, 0.59, 0.85);
  expect(app.storage()["assistant.relatedOpened"]).toBe("a3");
  await app.press("id:reader-return-btn");
  await app.waitFor("id:assistant-pick-open-a1");
  expect(app.texts().join(" ")).toContain("留给下次练习。");
  await app.waitFor("id:assistant-related-pick-a1");
  expect(app.storage()["assistant.quickRead"]).toBe("en//");
  expect(app.storage()["assistant.questionCount"]).toBe("1");
});

test("同一篇在两张卡上展示不同段落，今日卡少推后聊天不再保留原有续读", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 850, height: 1320,
    storage: { "assistant.scenario": "daily", "assistant.related": "ready" }, reducedMotion: true });
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-like");
  await retryPickLike(app, "怎么判断一篇阅读笔记有没有用？");
  await app.waitFor("id:assistant-related-pick-a1");
  expect(app.shows("id:assistant-related-daily-a1")).toBe(false);
  await app.press("id:assistant-next-step-less");
  await app.waitUntil(() => app.storage()["assistant.lastAction"] === "article:a1/not_interested/0");
  await app.waitUntil(() => !app.shows("id:assistant-next-step-card"));
  await app.wait(160);
  expect(app.shows("id:assistant-related-pick-a1")).toBe(false);
  expect(app.shows("id:assistant-pick-open-a1")).toBe(false);
  expect(app.texts().join(" ")).not.toContain("从一道题到一次复测");
});

test("选读改为少推后，迟到的同主题原句不再出现", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 740, height: 890,
    storage: { "assistant.scenario": "timed", "assistant.related": "late" }, reducedMotion: true });
  await retryPickLike(app);
  expect(app.storage()["assistant.relatedResult"]).toBeUndefined();
  await app.press("id:assistant-pick-less-a1");
  await app.waitUntil(() => app.storage()["assistant.relatedResult"] === "a3");
  await app.waitUntil(() => !app.shows("id:assistant-pick-open-a1"));
  expect(app.storage()["assistant.feedback"]).toBe("not_interested/3");
  expect(app.shows("id:assistant-related-pick-a1")).toBe(false);
  expect(app.texts().join(" ")).not.toContain("从一道题到一次复测");
  expect(app.storage()["assistant.relatedOpened"]).toBeUndefined();
});

test("主动导读没有同主题结果时不占空行，仍能从原段读起", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 500, height: 820,
    storage: { "assistant.scenario": "daily", "assistant.related": "empty" }, reducedMotion: true });
  await requestStudy(app);
  await settled(app, "assistant-next-step-card");
  const height = app.layout("id:assistant-next-step-card")!.height;
  await app.press("id:assistant-next-step-like");
  await app.waitUntil(() => app.storage()["assistant.relatedResult"] === "empty");
  await settled(app, "assistant-next-step-card");
  expect(app.shows("id:assistant-related-daily-a1")).toBe(false);
  expect(app.layout("id:assistant-next-step-card")!.height).toBe(height);
  await app.press("id:assistant-next-step-primary");
  await checkPassage(app, 0.54, 0.77);
  expect(app.storage()["assistant.lastAction"]).toBe("article:a1/open/0");
  expect(app.storage()["assistant.relatedOpened"]).toBeUndefined();
});

async function discussPair(app: App, owner: "daily" | "pick", width: number) {
  await showRelated(app, owner, width);
  const id = "related-" + owner + "-a1-discuss";
  if (!visible(app, "assistant-" + id)) await app.scroll("id:assistant-conversation-scroll", 160);
  await settled(app, "assistant-" + id);
  fits(app, id, width);
  const daily = owner === "daily";
  expect(app.texts().join(" ")).toContain(daily ? "对读两段" : "Compare passages");
  await app.press("id:assistant-" + id);
  await app.waitUntil(() => app.storage()["assistant.questionCount"] === (daily ? "1" : "2"));
  const first = {
    id: "a1", title: daily ? "怎么判断一篇阅读笔记有没有用？" : "给你读过的文章留一道问题",
    sourceId: "s2", sourceName: "Learning Notes",
    quote: daily ? "四周后，在同一道问题上能举出例子的学生占 62%。"
      : JSON.parse(app.storage()["assistant.relatedRequest"]!).startQuote,
  };
  const second = {
    id: "a3", title: "从一道题到一次复测", sourceId: "s3", sourceName: "Field Study",
    quote: daily ? "复测时仍然使用同一道问题，只比较参加过两次测验的学生。"
      : "请用生活中的一个例子说明这个概念，再换个场景试一次。",
  };
  expect(JSON.parse(app.storage()["assistant.study"]!)).toEqual({ kind: "pair", first, second });
  const question = app.storage()["assistant.question"]!;
  expect(question).toContain(daily ? "同一道问题" : "生活中的一个例子");
  expect(question).not.toContain(first.quote);
  expect(question).not.toContain(second.quote);
  expect(app.storage()["assistant.relatedOpened"]).toBeUndefined();
  return "1. " + first.quote + "\n2. " + second.quote;
}

test("zh-CN 主动导读对读两段，失败重试仍带双原句，前后文和回跳各归原文", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 720, height: 1020,
    storage: { "assistant.scenario": "daily", "assistant.related": "ready", "assistant.interrupt": "failed" },
    reducedMotion: true });
  await app.setViewport(720, 1020);
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-like");
  const draft = "第一次测验有多少人参加？";
  await app.type("id:ai-composer-input", draft);
  await app.press("id:assistant-next-step-like");
  const quotes = await discussPair(app, "daily", 720);
  await app.waitFor("text:重新回答");
  expect(app.texts().join(" ")).toContain(quotes);
  expect(app.shows("id:assistant-study-open-a1")).toBe(true);
  expect(app.shows("id:assistant-study-open-a3")).toBe(true);
  await app.press("text:重新回答");
  await settled(app, "assistant-context-a3");
  const first = JSON.parse(app.storage()["assistant.request.0"]!);
  const retry = JSON.parse(app.storage()["assistant.request.1"]!);
  expect(first.studyTurnId).toBeTruthy();
  expect(retry.studyTurnId).toBe(first.studyTurnId);
  expect(retry.study).toEqual(first.study);
  expect(retry.question).toBe(first.question);
  expect(app.texts().filter(text => text.includes(quotes)).length).toBe(1);
  expect(app.texts().join(" ")).toContain("1. 怎么判断一篇阅读笔记有没有用？");
  expect(app.texts().join(" ")).toContain("2. 从一道题到一次复测");
  await app.press("id:assistant-context-a1");
  await settled(app, "assistant-evidence-a1");
  expect(app.texts().join(" ")).toContain("结果表只列出了交卷人数。");
  expect(app.shows("id:assistant-evidence-a3")).toBe(false);
  await app.press("id:assistant-context-a3");
  await settled(app, "assistant-evidence-a3");
  expect(app.texts().join(" ")).toContain("缺席任意一次的学生都不计入分母。");
  fits(app, "evidence-a1", 720);
  fits(app, "evidence-a3", 720);
  await shot(app, "related-pair-zh-CN");
  await app.press("id:assistant-context-a1");
  await app.waitFor("id:assistant-evidence-a1", { state: "gone" });
  expect(app.shows("id:assistant-evidence-a3")).toBe(true);
  const evidenceY = app.layout("id:assistant-evidence-a3")!.y;
  await app.press("id:assistant-study-open-a1");
  await checkPassage(app, 0.54, 0.77);
  expect(app.storage()["assistant.relatedOpened"]).toBeUndefined();
  await app.press("id:reader-return-btn");
  await settled(app, "assistant-study-open-a3");
  expect(app.shows("id:assistant-evidence-a1")).toBe(false);
  expect(app.shows("id:assistant-evidence-a3")).toBe(true);
  await app.waitUntil(() => Math.abs((visible(app, "assistant-evidence-a3")?.y ?? -999) - evidenceY) < 7);
  await settled(app, "assistant-evidence-a3");
  await app.press("id:assistant-study-open-a3");
  await checkPassage(app, 0.22, 0.48);
  expect(app.storage()["assistant.relatedOpened"]).toBe("a3");
  await app.press("id:reader-return-btn");
  await app.waitFor("id:assistant-study-open-a1");
  await app.waitUntil(() => Math.abs((visible(app, "assistant-evidence-a3")?.y ?? -999) - evidenceY) < 7);
  await settled(app, "assistant-evidence-a3");
  expect(app.texts().join(" ")).toContain(quotes);
  expect(app.storage()["assistant.lastAction"]).toBe("article:a1/more_like/0");
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.question"] === draft);
  expect(app.storage()["assistant.study"]).toBe("null");
});

test("en Windows 440px 五分钟选读对读保留第一段末尾和第二段原句", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "en", width: 440, height: 920,
    storage: { "assistant.scenario": "timed", "assistant.related": "ready" }, reducedMotion: true });
  await app.setViewport(440, 920);
  await retryPickLike(app, undefined, true);
  const quotes = await discussPair(app, "pick", 440);
  await settled(app, "assistant-context-a3");
  expect(app.storage()["assistant.language"]).toBe("en");
  expect(app.storage()["assistant.questionCount"]).toBe("2");
  expect(app.texts().join(" ")).toContain(quotes);
  for (const id of ["study-open-a1", "study-open-a3", "context-a1", "context-a3"]) fits(app, id, 440);
  await app.press("id:assistant-study-open-a3");
  await checkPassage(app, 0.59, 0.85);
  expect(app.storage()["assistant.relatedOpened"]).toBe("a3");
});
