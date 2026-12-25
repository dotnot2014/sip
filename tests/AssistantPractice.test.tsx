/**
 * [INPUT]: 学习助理独立窗口与四种语言。AssistantStudyChecks 提供可见性和定位断言。
 * [OUTPUT]: 从输入框发起选读、对照和练习。检查题卡顺序、短答重试、出处定位、译文提示、长引文、四语作答及草稿保留。
 * [POS]: 真实卡片和状态仓库共同执行。阅读数据全部由夹具提供。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

import { fits, requestStudy, settled, shot, visible } from "./AssistantStudyChecks";

const today = (locale: string) => locale === "zh-TW" ? "今日建議"
  : locale === "en" ? "Today's suggestion" : locale === "ja" ? "今日の提案" : "今日建议";
const five = (locale: string) => locale === "zh-TW" ? "我只有五分鐘"
  : locale === "en" ? "I have five minutes" : "5 分だけ読める";

test("zh-CN 学习中断后带着原段重试，保留读到的半段和输入框草稿", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width, height: 820,
    storage: { "assistant.scenario": "daily", "assistant.interrupt": "stop" }, reducedMotion: true });
  await app.setViewport(width, 820);
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-discuss");
  await app.type("id:ai-composer-input", "我还想问的问题");
  await app.press("id:assistant-next-step-discuss");
  const partial = "先看答卷人数，再判断这个比例的含义。";
  await app.waitUntil(() => app.texts().join("").includes(partial));
  await app.press("id:ai-composer-stop");
  await app.waitFor("text:已停止回答");
  await app.waitFor("text:重新回答");
  expect(app.texts().join("")).toContain(partial);
  expect(app.texts().join("")).not.toContain('"reply"');
  expect(app.texts().join("")).not.toContain("旧请求的取消回执");
  await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-a1")));
  fits(app, "study-open-a1", width);
  await shot(app, "study-interrupted");
  await app.press("id:assistant-study-open-a1");
  await app.waitFor("id:article-document");
  await app.waitFor("id:reader-return-btn");
  await app.press("id:reader-return-btn");
  await app.waitFor("text:重新回答");
  expect(app.texts().join("")).toContain(partial);
  await app.press("text:重新回答");
  await app.waitFor("text:Study fixture");
  const first = JSON.parse(app.storage()["assistant.request.0"]!);
  const next = JSON.parse(app.storage()["assistant.request.1"]!);
  expect(first.studyTurnId).toBeTruthy();
  expect(next.studyTurnId).toBe(first.studyTurnId);
  expect(next.streamKey === first.streamKey).toBe(false);
  expect(next.study.quote).toContain("学生占 62%");
  expect(next.study).toEqual(first.study);
  expect(next.question).toBe(first.question);
  expect(app.texts().join("")).not.toContain(partial);
  expect(app.shows("text:重新回答")).toBe(false);
  // 今日建议保留一份问题，对话中只有一条同名提问。
  expect(app.texts().filter(s => s.includes(first.question)).length).toBe(2);
  expect(app.texts().filter(s => s.includes("“" + first.study.quote + "”")).length).toBe(1);
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.question"] === "我还想问的问题");
});

test("学习中断后重试带原答案，核对和复习时间不重复写入", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 530, height: 820,
    storage: { "assistant.scenario": "review", "assistant.interrupt": "failed" }, reducedMotion: true });
  await app.setViewport(530, 820);
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-write");
  await app.type("id:assistant-next-step-write", "主动复述");
  await app.press("id:assistant-next-step-reveal");
  await app.press("id:assistant-next-step-discuss");
  await app.waitFor("text:暂时没收到回答");
  expect(app.shows("text:上游响应超时")).toBe(false);
  await app.press("text:查看原因");
  await app.waitFor("text:上游响应超时");
  await app.press("text:收起原因");
  await app.waitFor("id:assistant-study-open-h-demo");
  expect(app.shows("id:ai-user-source-quote")).toBe(true);
  expect(app.storage()["assistant.question"]).toBe("我的回答「主动复述」\n我理解得准确吗？");
  await shot(app, "practice-interrupted");
  await app.press("text:重新回答");
  await app.waitFor("text:Study fixture");
  const first = JSON.parse(app.storage()["assistant.request.0"]!);
  const next = JSON.parse(app.storage()["assistant.request.1"]!);
  expect(next.study.kind).toBe("practice");
  expect(next.study.material).toEqual(first.study.material);
  expect(next.study.material.quote).toContain("active recall");
  expect(next.study.material.cue).toContain("____");
  expect(next.study.material.attempt).toBe("主动复述");
  expect(next.study.material.translation).toContain("主动回忆");
  expect(next.question).not.toContain("active recall");
  expect(next.question).toContain("主动复述");
  expect(next.question).toBe(first.question);
  expect(next.studyTurnId).toBeTruthy();
  expect(next.studyTurnId).toBe(first.studyTurnId);
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
});

for (const kind of ["review-source", "practice-source"]) {
  test("复习看完出处仍能带着原作答追问，再由自己安排复习 " + kind, async () => {
    const manual = kind === "practice-source";
    using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 525, height: 860,
      storage: { "assistant.scenario": kind }, reducedMotion: true });
    await app.setViewport(525, 860);
    await requestStudy(app, manual ? "拿划线考考我" : "今日建议");
    await app.waitFor("id:assistant-next-step-write");
    await app.type("id:assistant-next-step-write", "主动复述");
    await app.press("id:assistant-next-step-reveal");
    await app.waitFor("id:assistant-next-step-attempt");
    await app.press("id:assistant-next-step-primary");
    await app.waitFor("id:article-document");
    await app.waitFor("id:reader-return-btn");
    await app.press("id:reader-return-btn");
    await app.waitFor("id:learning-assistant-view");
    expect(app.storage()["assistant.lastAction"]).toBeUndefined();
    await app.waitFor("id:assistant-next-step-answer");
    await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-attempt")));
    expect(app.texts().join(" ")).toContain("我的回答「主动复述」");
    expect(app.shows("id:assistant-practice-close")).toBe(manual);
    expect(app.storage()["assistant.practiceRequests"]).toBe(manual ? "1" : undefined);
    if (manual) await shot(app, "practice-return");
    await app.press("id:assistant-next-step-discuss");
    await app.waitUntil(() => app.storage()["assistant.usedSource"] === "yes");
    if (!visible(app, "assistant-next-step-practice")) await app.scroll("id:assistant-conversation-scroll", -1500);
    await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-practice")));
    await app.press("id:assistant-next-step-practice");
    await app.waitUntil(() => app.storage()["assistant.lastAction"] === "highlight:h-demo/snooze/24");
    await app.waitUntil(() => !app.shows("id:assistant-next-step-answer"));
  });
}

for (const [locale, topic, text] of [
  ["zh-CN", "基数", "这里算的是完成研究的人。"], ["zh-TW", "基準", "只計入完成研究的人。"],
  ["en", "based on", "Those who finished the study."], ["ja", "何を基準", "研究を終えた人です。"],
] as const) {
  test(locale + " 百分比重答后带着自己的理解回读，第二问单独点评", async () => {
    const width = 440, height = 844;
    using app = await open("./AssistantStudy.tsx", { platform: "windows", locale, width, height,
      storage: { "assistant.scenario": "percent-review" }, reducedMotion: true });
    await app.setViewport(width, height);
    await requestStudy(app, today(locale));
    const input = "id:assistant-next-step-write", reveal = "id:assistant-next-step-reveal";
    await app.waitFor(input);
    await app.type(input, "58.5%");
    await app.press(reveal);
    await app.waitFor("id:assistant-recall-retry");
    expect(app.texts().join(" ")).toContain("1.5");
    expect(app.shows("id:assistant-reflection")).toBe(false);
    expect(app.shows("id:assistant-study-question")).toBe(false);
    const insideCard = () => {
      const card = app.layout("id:assistant-next-step-card")!;
      for (const name of ["next-step-next", "next-step-practice", "next-step-primary", "next-step-discuss"]) {
        fits(app, name, width);
        const box = app.layout("id:assistant-" + name)!;
        expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width - 12);
      }
    };
    insideCard();
    await shot(app, "retry-" + locale);
    await app.press("id:assistant-recall-retry");
    await app.waitFor(input);
    expect(app.texts().join(" ")).not.toContain("60%");
    await app.type(input, "６０　％");
    await app.press(reveal);
    await app.waitFor("id:assistant-reflection");
    expect(app.texts().join(" ")).toContain(topic);
    fits(app, "reflection", width);
    insideCard();
    expect(app.storage()["assistant.question"]).toBeUndefined();
    await app.type("id:assistant-reflection", text);
    await app.press("id:assistant-next-step-primary");
    await app.waitFor("id:reader-return-btn");
    await app.press("id:reader-return-btn");
    await app.waitFor("id:assistant-reflection");
    expect(app.storage()["assistant.lastAction"]).toBeUndefined();
    expect(app.storage()["assistant.question"]).toBeUndefined();
    insideCard();
    await shot(app, "reflection-" + locale);
    if (locale === "ja") await app.submit("id:assistant-reflection");
    else await app.press("id:assistant-next-step-discuss");
    await app.waitFor("id:assistant-study-open-h-demo");
    await settled(app, "assistant-context-h-demo");
    expect(app.shows("id:assistant-evidence-h-demo")).toBe(false);
    fits(app, "context-h-demo", width);
    await app.press("id:assistant-context-h-demo");
    await app.waitFor("id:assistant-evidence-h-demo");
    expect(app.texts().join(" ")).toContain("The final survey");
    expect(app.texts().join(" ")).toContain("did not complete the survey.");
    await settled(app, "assistant-evidence-h-demo");
    await shot(app, "context-" + locale);
    await app.press("id:assistant-context-h-demo");
    await app.waitFor("id:assistant-evidence-h-demo", { state: "gone" });
    await app.press("id:assistant-study-open-h-demo");
    await app.waitFor("id:reader-return-btn");
    const material = JSON.parse(app.storage()["assistant.study"]!).material;
    expect(material.cue).toContain(topic);
    expect(material.cue).not.toContain("____");
    expect(material.attempt).toBe(text);
    expect(material.quote).toContain("not everyone");
    expect(app.storage()["assistant.question"]).toContain(text);
    expect(app.storage()["assistant.questionCount"]).toBe("1");
  });
}

test("zh-CN 长划线在核对和追问时可按需展开，保留末尾和完整作答", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width, height: 844,
    storage: { "assistant.scenario": "long-review" }, reducedMotion: true });
  await app.setViewport(width, 844);
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-write");
  await app.type("id:assistant-next-step-write", "先回想，再对照");
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("id:assistant-next-step-answer");
  await shot(app, "long-review");
  const compact = app.layout("id:assistant-next-step-answer")!;
  expect(compact.height).toBeLessThan(288);
  fits(app, "next-step-discuss", width);
  await app.press("id:assistant-review-expand");
  await app.waitUntil(() => app.layout("id:assistant-next-step-answer")!.height > compact.height + 180);
  expect(app.texts().join(" ")).toContain("最后再检查遗漏。");
  await app.press("id:assistant-review-expand");
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-discuss")));
  await app.press("id:assistant-next-step-discuss");
  await app.waitFor("id:assistant-study-open-h-demo");
  await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-h-demo")));
  const material = JSON.parse(app.storage()["assistant.study"]!).material;
  expect(material.quote.length).toBeGreaterThan(600);
  expect(material.quote.endsWith("check for gaps.")).toBe(true);
  expect(material.translation.endsWith("最后再检查遗漏。")).toBe(true);
  expect(material.attempt).toBe("先回想，再对照");
  const small = app.layout("id:ai-user-source-quote")!.height;
  expect(small).toBeLessThan(115);
  expect(app.shows("id:assistant-context-h-demo")).toBe(false);
  await settled(app, "assistant-quote-expand");
  await shot(app, "long-reply");
  await app.press("id:assistant-quote-expand");
  await app.waitFor("text:收起摘录");
  await app.waitUntil(() => app.layout("id:ai-user-source-quote")!.height > small + 160);
  await settled(app, "assistant-quote-expand");
  await shot(app, "long-open");
  await app.press("id:assistant-quote-expand");
  await app.waitFor("text:收起摘录", { state: "gone" });
  await app.waitUntil(() => app.layout("id:ai-user-source-quote")!.height <= small + 1);
  await shot(app, "long-fold");
  await settled(app, "assistant-study-open-h-demo");
  await app.press("id:assistant-study-open-h-demo");
  await app.waitFor("id:reader-return-btn");
});

test("空书库没有伪造内容", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 860, height: 740 });
  await app.waitFor("id:learning-assistant-view");
  expect(app.shows("id:assistant-next-step-card")).toBe(false);
  await requestStudy(app, "拿划线考考我");
  await app.waitFor("id:assistant-practice-notice");
  expect(app.storage()["assistant.question"]).toBeUndefined();
  expect(app.shows("id:assistant-next-step-card")).toBe(false);
});

test("核对后明天练，下一项不泄露上一项的状态", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 860, height: 740, storage: { "assistant.scenario": "review" } });
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-reveal");
  expect(app.texts().join(" ")).toContain("____");
  expect(app.texts().join(" ").includes("active recall")).toBe(false);
  expect(app.shows("id:assistant-next-step-answer")).toBe(false);
  await shot(app, "cue");
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("id:assistant-next-step-answer");
  expect(app.texts().join(" ")).toContain("active recall");
  expect(app.shows("id:assistant-next-step-reveal")).toBe(false);
  expect(app.shows("id:assistant-study-question")).toBe(false);
  await shot(app, "answer");
  await app.press("id:assistant-next-step-practice");
  await app.waitUntil(() => app.storage()["assistant.lastAction"] === "highlight:h-demo/snooze/24");
  await app.waitFor("text:给你读过的文章留一道问题");
  expect(app.shows("id:assistant-next-step-answer")).toBe(false);
  expect(app.shows("id:assistant-next-step-translation-toggle")).toBe(false);
  expect(app.texts().join(" ")).toContain("如何记下一本书");
  expect(app.texts().join(" ")).toContain("合上书以后");
  await shot(app, "reading");
  await app.press("id:assistant-next-step-swap");
  await app.waitUntil(() => !app.shows("id:assistant-next-step-card"));
});

test("想起来了只记录回忆", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 765, height: 730, storage: { "assistant.scenario": "review" } });
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-write");
  await app.type("id:assistant-next-step-write", "Active recall");
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("text:和原文一致");
  await app.press("text:换个场景");
  await app.waitFor("id:assistant-study-open-h-demo");
  const material = JSON.parse(app.storage()["assistant.study"]!).material;
  expect(material.cue).toBeUndefined();
  expect(material.attempt).toBeUndefined();
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  await app.scroll("id:assistant-conversation-scroll", -1500);
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-next")));
  await app.press("id:assistant-next-step-next");
  await app.waitUntil(() => app.storage()["assistant.lastAction"] === "highlight:h-demo/recalled/0");
});

test("追问接着原句和本次作答练习", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 765, height: 730, storage: { "assistant.scenario": "review" } });
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-write");
  expect(app.texts().join(" ").includes("Active recall")).toBe(false);
  await app.type("id:assistant-next-step-write", "主动复述");
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("text:帮我看看");
  await app.press("id:assistant-next-step-discuss");
  await app.waitUntil(() => app.storage()["assistant.usedSource"] === "yes");
  expect(JSON.parse(app.storage()["assistant.study"]!).kind).toBe("practice");
  expect(app.storage()["assistant.language"]).toBe("zh-CN");
  await app.waitFor("id:assistant-study-open-h-demo");
  expect(app.shows("id:assistant-pick-discuss-h-demo")).toBe(false);
  await app.press("id:assistant-study-open-h-demo");
  await app.waitFor("id:article-document");
  expect(app.storage()["assistant.sourceId"]).toBe("h-demo");
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  await app.press("id:reader-return-btn");
  await app.waitFor("id:assistant-study-open-h-demo");
  expect(app.texts().join(" ")).toContain("我的回答「主动复述」");
});

for (const locale of ["zh-CN", "zh-TW", "en", "ja"]) {
  test("助理窄窗操作可见 · " + locale, async () => {
    const width = 440;
    using app = await open("./AssistantStudy.tsx", { platform: "windows", locale, width, height: 790, colorScheme: "dark", storage: { "assistant.scenario": "review" } });
    await app.setViewport(width, 790);
    await requestStudy(app, today(locale));
    await app.waitFor("id:assistant-next-step-reveal");
    for (const name of ["header-persona-btn","memory-btn","next-step-reveal","next-step-defer","next-step-swap","next-step-translation-toggle"]) fits(app, name, width);
    await app.press("id:assistant-next-step-translation-toggle");
    await app.waitFor("id:assistant-next-step-translation-hint");
    fits(app, "next-step-translation-hint", width);
    fits(app, "next-step-write", width);
    fits(app, "next-step-reveal", width);
    await shot(app, "hint-" + locale);
    await app.press("id:assistant-next-step-reveal");
    await app.waitFor("id:assistant-next-step-answer");
    await shot(app, "narrow-" + locale);
    for (const name of ["next-step-next","next-step-practice","next-step-primary","next-step-discuss"]) fits(app, name, width);
  });
}

test("长聊天的练习在末尾出现，原文返回保留未发送的草稿", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 900, height: 720,
    storage: { "assistant.scenario": "history" }, reducedMotion: true });
  await app.waitFor("id:assistant-turn-history-24");
  expect(app.shows("id:assistant-next-step-card")).toBe(false);
  await requestStudy(app);
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-card")));
  const last = app.layout("id:assistant-turn-history-24")!;
  expect(app.layout("id:assistant-next-step-card")!.y).toBeGreaterThanOrEqual(last.y + last.height - 1);
  await app.type("id:ai-composer-input", "未发送的自己的问题");
  await shot(app, "from-history");
  await app.press("id:assistant-next-step-primary");
  await app.waitFor("id:article-scroll");
  expect(app.texts().join(" ")).toContain("这是建议链接打开的合成原文。");
  await app.waitUntil(() => app.storage()["assistant.lastAction"] === "article:a1/open/0");
  await app.press("id:reader-return-btn");
  await app.waitFor("id:learning-assistant-view");
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.question"] === "未发送的自己的问题");
});

test("长聊天输入明确请求，依次练习、选读和对照", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 540, height: 780,
    storage: { "assistant.scenario": "history" }, reducedMotion: true });
  await requestStudy(app, "拿划线考考我");
  await app.waitFor("id:assistant-practice-close");
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-write")));
  expect(app.storage()["assistant.excluded"]).toBe("empty");
  expect(app.storage()["assistant.question"]).toBeUndefined();
  expect(app.texts().join(" ").includes("active recall")).toBe(false);
  await app.press("id:assistant-next-step-reveal");
  await app.waitFor("id:assistant-next-step-answer");
  expect(app.texts().join(" ")).toContain("主动回忆");
  expect(app.texts().join(" ")).toContain("active recall");
  await shot(app, "practice-from-history");
  await app.press("id:assistant-practice-close");
  await app.waitUntil(() => !app.shows("id:assistant-next-step-card"));
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  const actions = [["five", "我只有五分钟"], ["compare", "找个不同观点"]] as const;
  for (const [index, [id, sample]] of actions.entries()) {
    await requestStudy(app, sample);
    await app.waitUntil(() => app.storage()["assistant.questionCount"] === String(index + 1));
    expect(app.storage()["assistant.question"]).toBe(sample);
    if (id === "compare") expect(app.storage()["assistant.compareRead"]).toBe("true");
    await app.waitFor(`id:assistant-turn-a-${index}`);
  }
});

test("临时练习的明天再练写给网页划线，保留当天的阅读建议", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width: 440, height: 790,
    storage: { "assistant.scenario": "history" }, reducedMotion: true });
  await app.setViewport(440, 790);
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-primary");
  await requestStudy(app, "拿划线考考我");
  await app.waitFor("id:assistant-practice-close");
  await app.waitUntil(() => Boolean(visible(app, "assistant-next-step-reveal")));
  fits(app, "practice-close", 440);
  await app.press("id:assistant-next-step-reveal");
  await app.press("id:assistant-next-step-practice");
  await app.waitFor("text:给你读过的文章留一道问题");
  expect(app.storage()["assistant.lastAction"]).toBe("highlight:h-demo/snooze/24");
  expect(app.shows("id:assistant-practice-close")).toBe(false);
  expect(app.storage()["assistant.question"]).toBeUndefined();
});

test("zh-CN 主动推荐用原句提问，打开的是刚才看到的那一段", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 500, height: 820,
    storage: { "assistant.scenario": "daily" }, reducedMotion: true });
  await app.setViewport(500, 820);
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-primary");
  const texts = app.texts().join(" ");
  expect(texts).toContain("学生占 62%");
  expect(texts).toContain("基数");
  expect(texts).toContain("阅读笔记");
  expect(texts).toContain("从这段读起");
  fits(app, "next-step-primary", 500);
  await shot(app, "daily-zh-CN");
  await app.press("id:assistant-next-step-primary");
  await app.waitFor("id:article-document");
  await app.wait(350);
  const doc = app.layout("id:article-document")!;
  const position = (app.layout("id:article-scroll")!.y - doc.y) / doc.height;
  expect(position).toBeGreaterThan(0.54);
  expect(position).toBeLessThan(0.77);
  expect(app.storage()["assistant.lastAction"]).toBe("article:a1/open/0");
  await shot(app, "daily-article-zh-CN");
});

test("zh-CN 从主动导读的短答回到原句，保留本轮阅读进度", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width, height: 820,
    storage: { "assistant.scenario": "daily", "assistant.slowList": "1" }, reducedMotion: true });
  await app.setViewport(width, 820);
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-discuss");
  await app.press("id:assistant-next-step-discuss");
  await app.waitFor("id:assistant-study-open-a1");
  const material = JSON.parse(app.storage()["assistant.study"]!);
  expect(material.id).toBe("a1");
  expect(material.quote).toBe("四周后，在同一道问题上能举出例子的学生占 62%。");
  expect(app.storage()["assistant.question"]).toBe("基数是什么？换个基数，结论还成立吗？");
  await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-a1")));
  fits(app, "study-open-a1", width);
  expect(app.shows("id:assistant-pick-discuss-a1")).toBe(false);
  await app.press("id:assistant-study-open-a1");
  await app.waitFor("id:article-document");
  await app.wait(350);
  const doc = app.layout("id:article-document")!;
  const position = (app.layout("id:article-scroll")!.y - doc.y) / doc.height;
  expect(position).toBeGreaterThan(0.54);
  expect(position).toBeLessThan(0.77);
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  expect(app.storage()["assistant.listPhase"]).toBe("loading");
});

test("选读反馈跟随原句，写入失败能重试，少推后移走重复的主动建议", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 810, height: 1120,
    storage: { "assistant.scenario": "feedback" }, reducedMotion: true });
  await requestStudy(app);
  await app.waitFor("id:assistant-next-step-card");
  await requestStudy(app, "我只有五分钟");
  await app.waitFor("id:assistant-pick-like-a1");
  await app.press("id:assistant-pick-like-a1");
  await app.waitUntil(() => app.storage()["assistant.feedback"] === "more_like/1");
  expect(app.texts().join(" ")).not.toContain("已记住偏好");
  await app.press("id:assistant-pick-like-a1");
  await app.waitUntil(() => app.storage()["assistant.feedback"] === "more_like/2");
  expect(app.storage()["assistant.feedback"]).toBe("more_like/2");
  expect(app.storage()["assistant.evidence"]).toContain("留给下次练习。");
  expect(app.storage()["assistant.evidence"]).not.toContain("这是整篇摘要");
  await app.press("id:assistant-pick-less-a1");
  await app.waitUntil(() => app.storage()["assistant.feedback"] === "not_interested/3");
  await app.waitUntil(() => !app.shows("id:assistant-pick-open-a1") && !app.shows("id:assistant-next-step-card"));
});

test("zh-CN 五分钟单篇选读在窄窗展示三行以后的关键条件", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width, height: 820,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await app.setViewport(width, 820);
  await requestStudy(app, "我只有五分钟");
  await app.waitFor("id:assistant-pick-open-a1");
  await app.waitUntil(() => Boolean(visible(app, "assistant-pick-text-a1")));
  fits(app, "pick-text-a1", width);
  fits(app, "pick-open-a1", width);
  expect(app.layout("id:assistant-pick-text-a1")!.height).toBeGreaterThan(65);
  expect(app.texts().join(" ")).toContain("留给下次练习。");
  fits(app, "pick-discuss-a1", width);
  expect(app.texts().join(" ")).toContain("作者给了什么证据");
  await shot(app, "five-narrow");
  await app.type("id:ai-composer-input", "我的问题先留在这里");
  await app.press("id:assistant-pick-discuss-a1");
  await app.waitUntil(() => app.storage()["assistant.questionCount"] === "2");
  const prompt = app.storage()["assistant.question"]!;
  const material = JSON.parse(app.storage()["assistant.study"]!);
  expect(material.kind).toBe("passage");
  expect(material.title).toBe("给你读过的文章留一道问题");
  expect(material.sourceName).toBe("Learning Notes");
  expect(material.quote).toContain("留给下次练习。");
  expect(material.quote).not.toContain("这是整篇摘要");
  expect(prompt).toBe("作者给了什么证据？还有别的解释吗？");
  await app.waitFor("id:assistant-study-open-a1");
  await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-a1")));
  fits(app, "study-open-a1", width);
  expect(app.texts().join(" ")).toContain("Study fixture");
  const quote = app.layout("id:ai-user-source-quote")!;
  expect(quote.height).toBeGreaterThan(65);
  expect(quote.x + quote.width).toBeLessThanOrEqual(width + 0.5);
  await shot(app, "study-answer");
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.question"] === "我的问题先留在这里");
  expect(app.storage()["assistant.study"]).toBe("null");
  expect(app.storage()["assistant.language"]).toBe("zh-CN");
});

for (const locale of ["zh-TW", "en", "ja"]) {
  test("五分钟选读的原句和追问可操作 · " + locale, async () => {
    const width = 440;
    using app = await open("./AssistantStudy.tsx", { platform: "windows", locale, width, height: 820,
      storage: { "assistant.scenario": "timed" }, reducedMotion: true });
    await app.setViewport(width, 820);
    await requestStudy(app, five(locale));
    await app.waitFor("id:assistant-pick-discuss-a1");
    await app.waitUntil(() => Boolean(visible(app, "assistant-pick-open-a1")));
    for (const name of ["pick-text-a1", "pick-discuss-a1", "pick-open-a1"]) fits(app, name, width);
    const texts = app.texts().join(" ");
    expect(texts).toContain(locale === "ja" ? "関心のある話題" : locale === "en" ? "Your interests" : "關注領域");
    expect(texts).toContain("Reading notes");
    expect(texts).not.toContain("你想多看关于阅读笔记的内容");
    await shot(app, "five-narrow-" + locale);
    await app.press("id:assistant-pick-discuss-a1");
    await app.waitUntil(() => app.storage()["assistant.questionCount"] === "2");
    expect(app.storage()["assistant.language"]).toBe(locale);
    expect(JSON.parse(app.storage()["assistant.study"]!).quote).toContain("留给下次练习。");
    expect(app.storage()["assistant.question"]).not.toContain("留给下次练习。");
    expect(app.storage()["assistant.question"]).not.toContain("作者给了什么证据");
    await app.waitFor("id:assistant-study-open-a1");
    await app.waitUntil(() => Boolean(visible(app, "assistant-study-open-a1")));
    fits(app, "study-open-a1", width);
  });
}

test("zh-CN 五分钟选读识别跨粗体和链接的原句，打开 Markdown 长文后滚到该段", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 770, height: 770,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await requestStudy(app, "我只有五分钟");
  await app.waitFor("id:assistant-pick-open-a1");
  expect(app.storage()["assistant.quickRead"]).toBe("zh-CN//");
  expect(app.texts().join(" ")).toContain("一个你仍然回答不了的问题");
  expect(app.texts().join(" ")).toContain("从这段读起");
  await shot(app, "five-minutes");
  await app.press("id:assistant-pick-open-a1");
  await app.waitFor("id:article-document");
  await app.wait(350);
  const doc = app.layout("id:article-document")!;
  const position = (app.layout("id:article-scroll")!.y - doc.y) / doc.height;
  expect(position).toBeGreaterThan(0.54);
  expect(position).toBeLessThan(0.77);
  await shot(app, "five-minutes-article");
});

test("zh-CN 两段对照原句在窄窗可读，第二段能直接打开到原文位置", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 480, height: 810,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await app.setViewport(480, 810);
  await requestStudy(app, "找个不同观点");
  await app.waitFor("id:assistant-compare-open-a1");
  expect(app.storage()["assistant.compareRead"]).toBe("true");
  const texts = app.texts().join(" ");
  expect(texts).toContain("哪些问题");
  expect(texts).toContain("一个你仍然回答不了的问题");
  expect(texts).toContain("看不出分歧");
  expect(texts).toContain("本地选读");
  expect(app.shows("id:assistant-pick-open-a1")).toBe(false);
  fits(app, "compare-open-h-demo", 480);
  fits(app, "compare-open-a1", 480);
  await shot(app, "compare-zh-CN");
  await app.press("id:assistant-compare-open-a1");
  await app.waitFor("id:article-document");
  await app.wait(350);
  const position = (app.layout("id:article-scroll")!.y - app.layout("id:article-document")!.y)
    / app.layout("id:article-document")!.height;
  expect(position).toBeGreaterThan(0.54);
  expect(position).toBeLessThan(0.77);
});

test("点旧对话的第一段重查后来剪藏的原文，不写复习反馈", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 640, height: 800,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await requestStudy(app, "找个不同观点");
  await app.waitFor("id:assistant-compare-open-h-demo");
  await app.press("id:assistant-compare-open-h-demo");
  await app.waitFor("id:article-document");
  expect(app.storage()["assistant.sourceId"]).toBe("h-demo");
  expect(app.texts().join(" ")).toContain("从另一篇剪藏打开");
  expect(app.storage()["assistant.lastAction"]).toBeUndefined();
  await app.press("id:reader-return-btn");
  await app.waitFor("id:assistant-compare-open-a1");
});

test("只有一道划线时可重抽，同题不沿用上次揭晓与草稿", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 760, height: 740,
    storage: { "assistant.scenario": "review" }, reducedMotion: true });
  const input = "id:assistant-next-step-write";
  const button = "id:assistant-next-step-reveal";
  const revealed = "id:assistant-next-step-answer";
  const answer = "id:assistant-next-step-attempt";
  const toggle = "id:assistant-next-step-translation-toggle";
  const hint = "id:assistant-next-step-translation-hint";
  await requestStudy(app, "考考我");
  await app.waitUntil(() => app.storage()["assistant.practiceRequests"] === "1");
  await app.waitFor("id:assistant-practice-close");
  expect(app.shows(hint)).toBe(false);
  expect(app.texts().join(" ")).not.toContain("第一周，学生们在日记里写下了");
  await app.type(input, "上一轮没有提交的笔记");
  await app.press(toggle);
  await app.waitFor(hint);
  expect(app.texts().join(" ")).toContain("第一周，学生们在日记里写下了");
  expect(app.texts().join(" ")).not.toContain("active recall");
  expect(app.shows(revealed)).toBe(false);

  await requestStudy(app, "考考我");
  await app.waitUntil(() => app.storage()["assistant.practiceRequests"] === "2");
  await app.waitFor(input);
  expect(app.storage()["assistant.excluded"]).toBe("highlight:h-demo");
  expect(app.shows(hint)).toBe(false);
  expect(app.texts().join(" ")).not.toContain("active recall");
  await app.type(input, "Active recall");
  await app.press(toggle);
  await app.waitFor("text:收起译文");
  await app.press(toggle);
  await app.waitFor("text:看译文提示");
  expect(app.shows(hint)).toBe(false);
  await app.press(button);
  await app.waitFor("text:和原文一致");
  await app.type("id:assistant-reflection", "只留在这一轮的理解");
  await requestStudy(app, "考考我");
  await app.waitUntil(() => app.storage()["assistant.practiceRequests"] === "3");
  await app.waitFor(input);
  expect(app.shows(revealed)).toBe(false);
  expect(app.texts().join(" ")).not.toContain("active recall");
  await app.press(button);
  await app.waitFor(revealed);
  expect(app.shows(answer)).toBe(false);
});

test("用卡片上显示的主题能找到选读，不匹配被替换的旧理由", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 720, height: 760,
    storage: { "assistant.scenario": "timed" }, reducedMotion: true });
  await requestStudy(app, "我只有五分钟");
  await app.waitFor("id:assistant-pick-open-a1");
  await app.press("id:ai-composer-tools");
  await app.press("text:搜索对话内容（⌘⇧F）");
  await app.waitFor("id:assistant-find-bar");
  await app.type("id:assistant-find-bar", "Reading notes");
  await app.waitFor("text:1/1");
  await app.clear("id:assistant-find-bar");
  await app.type("id:assistant-find-bar", "你想多看关于阅读笔记的内容");
  await app.waitFor("text:无匹配");
});
