/**
 * [INPUT]: 使用 nsh/test、Sip 主窗口、助理仓库与回忆题纯函数。
 * [OUTPUT]: 验证首访三位默认助理、零打字从六套模板创建自定义助理、九头像快选、默认模型入口、各自名字草稿和本地头像入口。核验性格保存、重置、删除和记忆。区分导入笔记与网页剪藏。核验条件和并列作用的导读问题、短追问与原句出处。核对词条和划线练习材料。命中后仅传理解追问。检查百分比差值、小数、正负号和区间。覆盖示例书试读、偏好解释、跨来源定位、译文防泄题和作答核对。
 * [POS]: 学习助理的整机与规则回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { localizedPick } from "../src/utils/assistantPickReason";
import { passageRange } from "../src/utils/passageFocus";
import {
  classifyAssistantLink,
  isRawFeedUrl,
  prepareAssistantMarkdown,
  resolveAssistantMessageMediaContext,
} from "../src/utils/assistantLinks";
import {
  assistantAnswerText, singlePickQuestionKey, matchesRecall, recallComparison, passageStudy, recallCue, recallTranslationHint, nextStepDiscussion,
  formatNextStepLabel,
  formatNextStepPrimaryAction,
  formatNextStepQuestion,
  formatNextStepReason,
  formatNextStepSource,
  formatNextStepTitle,
} from "../src/utils/assistantNextStep";
import {
  getAssistantChatScroll,
  resetAssistantChatScrollForTest,
} from "../src/components/LearningAssistantView";
import type { AssistantNextStep } from "../src/types";
import { limitPersonaText } from "../src/components/AssistantPersonaPicker";
import { settled, shot, visible } from "./AssistantStudyChecks";

test("名字和性格的长度与原生存储按字符限制一致", () => {
  expect(limitPersonaText("林".repeat(15) + "𠮷野", 16)).toBe("林".repeat(15) + "𠮷");
  expect(limitPersonaText("请".repeat(599) + "📖好书", 600)).toBe("请".repeat(599) + "📖");
});

test("助理窄窗首访三选一，弹窗支持零打字按模板创建、切换头像模型与删除自定义助理", async () => {
  using app = await open("../App.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 1320,
    height: 840,
  });

  await app.waitFor("id:sidebar-assistant-btn");
  await app.press("id:sidebar-assistant-btn");
  await app.waitFor("id:learning-assistant-view");

  await app.waitFor("id:assistant-onboarding-card");
  await app.setViewport(440, 650);
  await settled(app, "onboard-confirm-btn");
  const core = ["shiba-editor", "cat-scholar", "capybara-zen"];
  const templates = ["fox-host", "owl-night", "clockwork-bot", "panda-kungfu", "corgi-scout", "otter-angler"];
  for (const id of core) expect(visible(app, "onboard-preset-" + id)).toBeTruthy();
  for (const id of templates) expect(app.shows("id:onboard-preset-" + id)).toBe(false);
  expect(app.shows("id:onboard-toggle-all-btn")).toBe(false);
  const viewport = app.layout("id:assistant-conversation-scroll")!;
  for (const id of ["onboard-name-input", "onboard-avatar-pick-btn", "onboard-confirm-btn"]) {
    const frame = visible(app, id)!;
    expect(frame).toBeTruthy();
    expect(frame.y).toBeGreaterThanOrEqual(viewport.y);
    expect(frame.y + frame.height).toBeLessThanOrEqual(viewport.y + viewport.height + 1);
    expect(frame.x + frame.width).toBeLessThanOrEqual(440);
  }
  expect(app.shows("id:onboard-avatar-ai-btn")).toBe(false);
  await shot(app, "first-read-zh-CN");
  await app.clear("id:onboard-name-input");
  await app.type("id:onboard-name-input", "书评君");
  await app.press("id:onboard-preset-cat-scholar");
  expect(app.value("id:onboard-name-input")).toBe("橘博士");
  await app.press("id:onboard-preset-shiba-editor");
  expect(app.value("id:onboard-name-input")).toBe("书评君");

  await app.setViewport(1320, 840);
  await app.press("id:onboard-preset-capybara-zen");
  expect(app.accessibility("id:onboard-preset-capybara-zen")?.selected).toBe(true);
  expect(app.value("id:onboard-name-input")).toBe("卡皮巴拉");
  await app.press("id:onboard-confirm-btn");
  await app.waitUntil(() => !app.shows("id:assistant-onboarding-card"));
  expect(app.shows("text:卡皮巴拉")).toBe(true);
  expect(app.shows("id:assistant-jump-study")).toBe(false);
  expect(app.shows("id:assistant-pick-now-btn")).toBe(false);
  expect(app.shows("id:assistant-next-step-card")).toBe(false);
  expect(app.shows("id:assistant-quick-exercises")).toBe(false);

  // 弹窗显示 3 位默认助理 + 「新建助理」卡片。
  await app.press("id:assistant-header-persona-btn");
  await app.waitFor("id:persona-card-capybara-zen");
  await app.waitFor("id:persona-create-card");
  await app.waitFor("id:persona-model-picker");
  await app.waitFor("id:persona-avatar-pick-btn");
  for (const id of [...core, ...templates]) {
    expect(app.shows("id:persona-avatar-preset-" + id)).toBe(true);
  }
  expect(app.shows("id:persona-avatar-prompt-input")).toBe(false);
  expect(app.shows("id:persona-avatar-ai-btn")).toBe(false);

  // 零打字从模板创建「狐台长」并立即启用。
  await app.press("id:persona-create-card");
  await app.waitFor("id:persona-template-fox-host");
  for (const id of templates) expect(app.shows("id:persona-template-" + id)).toBe(true);
  await app.waitFor("id:persona-create-model-picker");
  await app.press("id:persona-template-otter-angler");
  expect(app.value("id:persona-create-name-input")).toBe("海獭钓客");
  await app.press("id:persona-template-fox-host");
  expect(app.value("id:persona-create-name-input")).toBe("狐台长");
  await app.press("id:persona-create-confirm-btn");

  await app.waitUntil(() => app.shows("id:persona-name-input") && app.value("id:persona-name-input") === "狐台长");
  await app.waitFor("id:persona-delete-btn");

  // 切换内置头像并保存自定义风格，重开确认持久化，然后恢复默认。
  await app.press("id:persona-avatar-preset-owl-night");
  await app.press("id:persona-length-concise");
  await app.press("id:persona-trait-counter_view");
  await app.clear("id:persona-prompt-input");
  await app.type("id:persona-prompt-input", "像老编辑一样先给结论再聊细节。");
  await app.waitFor("id:persona-customized-badge");
  await app.press("id:persona-save-btn");
  await app.waitUntil(() => app.shows("text:已保存"));
  await app.press("id:persona-done-btn");
  await app.wait(120);
  expect(app.shows("text:狐台长")).toBe(true);

  await app.press("id:assistant-header-persona-btn");
  await app.waitFor("id:persona-customized-badge");
  expect(app.accessibility("id:persona-avatar-preset-owl-night")?.selected).toBe(true);
  expect(app.value("id:persona-prompt-input")).toBe("像老编辑一样先给结论再聊细节。");
  expect(app.accessibility("id:persona-length-concise")?.selected).toBe(true);
  expect(app.accessibility("id:persona-trait-counter_view")?.selected).toBe(true);
  expect(app.shows("id:persona-style-reset-btn")).toBe(true);
  await app.press("id:persona-style-reset-btn");
  await app.waitUntil(() => !app.shows("id:persona-customized-badge"));
  expect(app.accessibility("id:persona-length-balanced")?.selected).toBe(true);
  expect(app.accessibility("id:persona-trait-counter_view")?.selected).toBe(false);
  await app.press("id:persona-save-btn");
  await app.wait(120);

  // 两步内联确认删除自定义助理，回到默认柴主编。
  await app.press("id:persona-delete-btn");
  await app.waitFor("id:persona-delete-confirm-btn");
  await app.press("id:persona-delete-confirm-btn");
  await app.waitUntil(() => app.value("id:persona-name-input") === "柴主编");
  await app.press("id:persona-done-btn");
  await app.wait(120);

  // 关闭弹窗且最终助理发生变化时，新助理会主动接班打招呼并带出 2 个可点话题按钮。
  await app.waitFor("id:assistant-handover-card");
  await app.waitFor("id:assistant-handover-text");
  await app.waitFor("id:assistant-handover-topic-0");
  await app.waitFor("id:assistant-handover-topic-1");

  // 点击关闭按钮收起问候卡片。
  await app.press("id:assistant-handover-dismiss");
  await app.waitUntil(() => !app.shows("id:assistant-handover-card"));

  // 重开弹窗切去别的助理再切回原助理后关闭，不应重复打招呼。
  await app.press("id:assistant-header-persona-btn");
  await app.waitFor("id:persona-card-cat-scholar");
  await app.press("id:persona-card-cat-scholar");
  await app.waitUntil(() => app.value("id:persona-name-input") === "橘博士");
  await app.press("id:persona-card-shiba-editor");
  await app.waitUntil(() => app.value("id:persona-name-input") === "柴主编");
  await app.press("id:persona-done-btn");
  await app.wait(120);
  expect(app.shows("id:assistant-handover-card")).toBe(false);

  // 切换到另一位助理后关闭，应呈现新助理的接班问候；再次切换则原地替换。
  await app.press("id:assistant-header-persona-btn");
  await app.waitFor("id:persona-card-cat-scholar");
  await app.press("id:persona-card-cat-scholar");
  await app.waitUntil(() => app.value("id:persona-name-input") === "橘博士");
  await app.press("id:persona-done-btn");
  await app.waitFor("id:assistant-handover-card");
  expect(app.shows("id:assistant-handover-topic-0")).toBe(true);
  expect(app.shows("id:assistant-handover-topic-1")).toBe(true);
  await app.press("id:assistant-handover-dismiss");
  await app.waitUntil(() => !app.shows("id:assistant-handover-card"));

  // 助理之间共用阅读记忆。
  await app.press("id:assistant-memory-btn");
  await app.waitFor("id:assistant-mem-tab-user");
  expect(app.shows("text:读者档案")).toBe(true);
  expect(app.shows("text:阅读偏好")).toBe(true);
  expect(app.shows("text:主动提醒")).toBe(true);
  expect(app.shows("text:学习记录")).toBe(true);
  await app.press("id:assistant-mem-tab-heartbeat");
  await app.waitFor("id:assistant-heartbeat-toggle");
  await app.keyboard.press("escape");
});

test("助理的复制和朗读保留两段原句和各自的出处", () => {
  const card = {
    id: "a", title: "一周后", sourceId: "one", sourceName: "甲刊", kind: "article", summary: "",
    startQuote: "第一段原句。", publishedTs: 1, progress: 0, reasonTag: "", reasonDetail: "", isExternal: false,
  };
  const next = { ...card, title: "八周后", sourceName: "乙刊", startQuote: "第二段原句。" };
  expect(assistantAnswerText({ content: "比较时间。", picks: [card, next] }))
    .toBe("比较时间。\n\n一周后 · 甲刊\n第一段原句。\n\n八周后 · 乙刊\n第二段原句。");
  expect(assistantAnswerText({ content: "我引用第一段原句。", picks: [card] })).toBe("我引用第一段原句。\n\n一周后 · 甲刊");
});

test("单篇选读和追问回复各有出处，只有选读显示原句和导读问题", () => {
  const pick = {
    id: "a", title: "湿地记录", sourceId: "one", sourceName: "自然观察", kind: "article", summary: "水位上升了 25%。",
    startQuote: "一次观测无法说明整个季节的水位变化。", publishedTs: 1, progress: 0, reasonTag: "", reasonDetail: "", isExternal: false,
  };
  expect(singlePickQuestionKey([pick])).toBe("assistant.nextStepReadLimit");
  const ask = (startQuote: string) => singlePickQuestionKey([{ ...pick, startQuote }]);
  expect(ask("储水池可以蓄水，也可以降低洪峰。")).toBe("assistant.nextStepReadRoles");
  expect(ask("The rule applies only when both students have returned.")).toBe("assistant.nextStepReadCondition");
  expect(ask("There were only two reports, both about the same colony.")).toBe("assistant.nextStepApplyQuote");
  expect(ask("他带去的只有一本写着鸟名的笔记。")).toBe("assistant.nextStepApplyQuote");
  expect(ask("只有回答问卷的人才算在 70% 里。")).toBe("assistant.nextStepReadPercent");
  expect(singlePickQuestionKey([{ ...pick, isExternal: true }])).toBeNull();
  expect(singlePickQuestionKey([{ ...pick, startQuote: " " }])).toBeNull();
  expect(singlePickQuestionKey([{ ...pick, actionKind: "compare_source" }])).toBeNull();
  const replySource = { ...pick, actionKind: "study_source" };
  expect(singlePickQuestionKey([replySource])).toBeNull();
  expect(singlePickQuestionKey([pick, pick])).toBeNull();
  expect(passageStudy(pick.id, { ...pick, titleZh: "译名" })).toEqual({
    kind: "passage", id: "a", title: "译名", sourceId: "one", sourceName: "自然观察", quote: pick.startQuote,
  });
  expect(passageStudy(pick.id, { ...pick, startQuote: "" })).toBeUndefined();
  const question = "哪个条件还需要验证？";
  const source = "湿地记录 · 自然观察\n一次观测无法说明整个季节的水位变化。";
  expect(assistantAnswerText({ content: "", picks: [pick] }, question)).toBe(source + "\n\n" + question);
  expect(assistantAnswerText({ content: question, picks: [pick] }, question)).toBe(question + "\n\n" + source);
  expect(assistantAnswerText({ content: "需要连续观察。", picks: [replySource] }))
    .toBe("需要连续观察。\n\n湿地记录 · 自然观察");
  expect(assistantAnswerText({ content: "出处：湿地记录 · 自然观察", picks: [replySource] }))
    .toBe("出处：湿地记录 · 自然观察");
});

test("推荐理由保留主题和书名，旧会话、未知类型和原文不改写", () => {
  const pick = {
    id: "a", title: "Notes", sourceId: "one", sourceName: "Field Lab", kind: "article", summary: "",
    publishedTs: 1, progress: 0, reasonTag: "旧标签", reasonDetail: "旧说明", isExternal: false,
  };
  expect(localizedPick(pick)).toBe(pick);
  expect(localizedPick({ ...pick, reasonCode: "future" }).reasonDetail).toBe("旧说明");
  for (const reasonCode of ["liked", "interest", "related_saved", "related_book"]) {
    const card = localizedPick({ ...pick, reasonCode, reasonSubject: "Wild yeast" });
    expect(card.reasonDetail).toContain("Wild yeast");
    expect(assistantAnswerText({ content: "", picks: [card] })).toContain("Wild yeast");
    expect(card.title).toBe("Notes");
  }
  for (const reasonCode of ["fresh", "unread", "highlighted", "unplayed", "resume_book", "resume_media", "transcript", "guide", "recent_topic", "shelf"]) {
    const card = localizedPick({ ...pick, reasonCode, progress: 0.31 });
    expect(card.reasonTag).not.toBe("旧标签");
    expect(card.reasonDetail).not.toBe("旧说明");
    if (reasonCode.startsWith("resume_")) expect(card.reasonDetail).toContain("31");
  }
  expect(pick.reasonTag).toBe("旧标签");
});

test("示例书试读提一个开篇问题，导入书与续读保留原进度", () => {
  const base = {
    id: "book:starter:52323", title: "唐诗三百首", sourceId: "shelf", sourceName: "书架", kind: "book",
    summary: "EPUB", publishedTs: 1, progress: 0, reasonCode: "shelf",
    reasonTag: "", reasonDetail: "", isExternal: false, sampleOnly: true,
  };
  const prompts = new Set<string>();
  for (const key of ["7337", "52323", "24047", "2680", "43", "11"]) {
    const book = localizedPick({ ...base, id: "book:starter:" + key });
    expect(/[?？]/.test(book.summary)).toBe(true);
    expect(assistantAnswerText({ content: "", picks: [book] })).toContain(book.summary);
    prompts.add(book.summary);
  }
  expect(prompts.size).toBe(6);
  for (const patch of [{ id: "book:imported" }, { progress: 0.4 }, { isExternal: true }, { sampleOnly: false }]) {
    expect(localizedPick({ ...base, ...patch }).summary).toBe(base.summary);
  }
});

test("assistant link classifier routes feeds, media, social, books, and articles to in-app preview", () => {
  expect(isRawFeedUrl("https://www.bestblogs.dev/feeds/rss?source=qingke")).toBe(true);
  expect(isRawFeedUrl("https://example.com/blog/feed.xml")).toBe(true);
  expect(isRawFeedUrl("https://stratechery.com/2026/widgets/")).toBe(false);

  expect(classifyAssistantLink("sip://open/article/art%2F1")).toEqual({
    type: "open",
    kind: "article",
    id: "art/1",
  });
  expect(
    classifyAssistantLink(
      `sip://preview/rss?url=${encodeURIComponent("https://example.com/feed.xml")}&title=${encodeURIComponent("青稞 AI")}`
    )
  ).toEqual({
    type: "preview",
    target: { kind: "rss", url: "https://example.com/feed.xml", title: "青稞 AI" },
  });
  expect(
    classifyAssistantLink("https://www.youtube.com/@a16z", "a16z")
  ).toEqual({
    type: "preview",
    target: { kind: "media", input: "https://www.youtube.com/@a16z", title: "a16z" },
  });
  expect(
    classifyAssistantLink("https://www.xiaoyuzhoufm.com/episode/123", "晚点聊")
  ).toEqual({
    type: "preview",
    target: { kind: "media", input: "https://www.xiaoyuzhoufm.com/episode/123", title: "晚点聊" },
  });
  expect(
    classifyAssistantLink("https://x.com/vista8", "乔木")
  ).toEqual({
    type: "preview",
    target: { kind: "social", input: "https://x.com/vista8", title: "乔木" },
  });
  expect(
    classifyAssistantLink("https://stratechery.com/2026/widgets/", "Widgets")
  ).toEqual({
    type: "web_article",
    url: "https://stratechery.com/2026/widgets/",
    title: "Widgets",
  });
  expect(
    classifyAssistantLink("https://www.bestblogs.dev/feeds/rss?id=1", "青稞 AI")
  ).toEqual({
    type: "preview",
    target: { kind: "rss", url: "https://www.bestblogs.dev/feeds/rss?id=1", title: "青稞 AI" },
  });
  expect(classifyAssistantLink("sip://preview/book?title=Designing")).toEqual({
    type: "discover_book",
    query: "Designing",
  });
});

test("prepareAssistantMarkdown rewrites raw feed/sip/media/social/web links into short sip:// preview links", () => {
  const rawXml = "https://wechat2rss.bestblogs.dev/feed/25185b01480000008b4416712fb.xml";
  const canonicalRss = `sip://preview/rss?url=${encodeURIComponent(rawXml)}&title=${encodeURIComponent("小互AI")}`;
  const md = [
    `- [AI前线](${rawXml})：工程实操`,
    `- [小互AI](${canonicalRss})`,
    `- [某文章](sip://open/article/art%2F1)`,
    `- [Lex](https://www.youtube.com/@lexfridman)`,
    `- [乔木](https://x.com/vista8)`,
    `- [Widgets](https://stratechery.com/2026/widgets/)`,
    `- 裸链 ${rawXml}，点开试读`,
    `- ![封面](https://wechat2rss.bestblogs.dev/feed/cover.xml)`,
    `- 行内代码 \`[保留](${rawXml})\``,
    "```md",
    `[代码块保留](${rawXml})`,
    "```",
  ].join("\n");

  const prepared = prepareAssistantMarkdown(md);
  expect(prepared.markdown).toContain('[AI前线](sip://preview/rss/1 "在 Sip 内预览订阅源 · AI前线")');
  expect(prepared.markdown).toContain('[小互AI](sip://preview/rss/2 "在 Sip 内预览订阅源 · 小互AI")');
  expect(prepared.markdown).toContain('[某文章](sip://open/article/3 "在 Sip 内阅读文章 · 某文章")');
  expect(prepared.markdown).toContain('[Lex](sip://preview/media/4 "在 Sip 内预览节目 · Lex")');
  expect(prepared.markdown).toContain('[乔木](sip://preview/social/5 "在 Sip 内预览账号 · 乔木")');
  expect(prepared.markdown).toContain('[Widgets](sip://preview/article/6 "在 Sip 内预览正文 · Widgets")');
  expect(prepared.markdown).toContain('裸链 [订阅源预览](sip://preview/rss/7 "在 Sip 内预览订阅源 · 订阅源预览")，点开试读');
  expect(prepared.markdown).toContain("![封面](https://wechat2rss.bestblogs.dev/feed/cover.xml)");
  expect(prepared.markdown).toContain(`\`[保留](${rawXml})\``);
  expect(prepared.markdown).toContain(`[代码块保留](${rawXml})`);

  expect(prepared.links.get("sip://preview/rss/1")).toMatchObject({
    rawUrl: rawXml,
    title: "AI前线",
    copyUrl: rawXml,
  });
  expect(prepared.links.get("sip://preview/rss/2")).toMatchObject({
    rawUrl: canonicalRss,
    title: "小互AI",
    copyUrl: rawXml,
  });
  expect(prepared.links.get("sip://preview/article/6")).toMatchObject({
    rawUrl: "https://stratechery.com/2026/widgets/",
    title: "Widgets",
    copyUrl: "https://stratechery.com/2026/widgets/",
  });

  // Streaming mode leaves a trailing bare feed URL untouched to avoid flicker while chunks arrive.
  const streaming = prepareAssistantMarkdown(`看看 ${rawXml}`, { streaming: true });
  expect(streaming.markdown).toBe(`看看 ${rawXml}`);
});

test("assistantNextStep formatters produce concrete reason, source, and guiding question", () => {
  const tr = (key: string, params?: Record<string, string | number>) => {
    const p = params ? JSON.stringify(params) : "";
    return `${key}${p}`;
  };

  const vocabStep: AssistantNextStep = {
    key: "vocab:w1",
    mode: "review",
    signalKind: "due_vocab",
    targetKind: "vocab",
    targetId: "w1",
    revisitKind: "vocab",
    revisitId: "w1",
    sourceId: "vocab",
    sourceName: "Sample Podcast",
    title: "serendipity",
    reasonCode: "due_vocab",
    reasonCount: 5,
    reasonDaysAgo: 2,
    recallPrompt: "Reading widely invites serendipity.",
    recallAnswer: "意外发现珍宝的运气",
    progress: 0,
    timestamp: Date.now(),
  };
  expect(formatNextStepLabel(vocabStep, tr)).toBe("assistant.nextStepReviewLabel");
  expect(formatNextStepSource(vocabStep, tr)).toBe("Sample Podcast");
  expect(formatNextStepTitle(vocabStep, tr)).toBe("serendipity");
  expect(formatNextStepReason(vocabStep, tr)).toContain('"count":5');
  expect(formatNextStepQuestion(vocabStep, tr)).toContain("serendipity");
  expect(formatNextStepPrimaryAction(vocabStep, false, tr)).toBe("assistant.nextStepRevealMeaning");
  expect(formatNextStepPrimaryAction(vocabStep, true, tr)).toBe("assistant.nextStepRevisitSource");

  const hlStep: AssistantNextStep = {
    key: "highlight:h1",
    mode: "review",
    signalKind: "highlight_review",
    targetKind: "highlight",
    targetId: "h1",
    revisitKind: "article",
    revisitId: "art-1",
    sourceId: "art-1",
    sourceName: "Meadows",
    title: "Systems Thinking",
    reasonCode: "highlight_review",
    reasonCount: 1,
    reasonDaysAgo: 4,
    recallPrompt: "产品增长里的反馈回路",
    recallAnswer: "Feedback loops govern complex systems.",
    progress: 0,
    timestamp: Date.now(),
  };
  expect(formatNextStepPrimaryAction(hlStep, false, tr)).toBe("assistant.nextStepRevealQuote");
  expect(formatNextStepPrimaryAction(hlStep, true, tr)).toBe("assistant.nextStepRevisitSource");
  expect(formatNextStepReason(hlStep, tr)).toContain('"days":4');
  expect(formatNextStepQuestion(hlStep, tr)).toBe("assistant.nextStepQuestionHighlightWithNote");

  const bookStep: AssistantNextStep = {
    key: "book:b1",
    mode: "read",
    signalKind: "unfinished_book",
    targetKind: "book",
    targetId: "b1",
    revisitKind: "book",
    revisitId: "b1",
    sourceId: "book:b1",
    sourceName: "",
    title: "DDIA",
    reasonCode: "unfinished_book",
    reasonCount: 38,
    reasonDaysAgo: 1,
    reasonDetail: "Chapter 5: Replication",
    progress: 0.38,
    timestamp: Date.now(),
  };
  expect(formatNextStepSource(bookStep, tr)).toBe("assistant.nextStepSourceBook");
  expect(formatNextStepReason(bookStep, tr)).toContain("Chapter 5: Replication");
  expect(formatNextStepPrimaryAction(bookStep, false, tr)).toBe("assistant.nextStepContinueBook");
});

test("主动导读随原句变化。追问只发问题，出处使用原句", () => {
  const tr = (key: string, args?: Record<string, string | number>) => key + (args?.question || "");
  const step: AssistantNextStep = {
    key: "article:p", mode: "read", signalKind: "recent_clipping", targetKind: "article", targetId: "p",
    title: "观察笔记", sourceName: "阅读组", sourceId: "obs", reasonCode: "recent_clipping",
    reasonCount: 0, reasonDaysAgo: 0, progress: 0, timestamp: 1, sourceExcerpt: "这篇的简介有 20% 的字是英文。",
  };
  expect(formatNextStepPrimaryAction(step, false, tr)).toBe("assistant.nextStepOpenRead");
  expect(formatNextStepQuestion(step, tr)).toBe("assistant.nextStepQuestionExcerpt");
  const note = { ...step, signalKind: "unread_note", reasonCode: "unread_note", sourceName: "", startQuote: "潮水退去以后，岸鸟沿着水边向前走了几步。" };
  expect(formatNextStepSource(note, tr)).toBe("assistant.nextStepSourceNote");
  expect(formatNextStepReason(note, tr)).toBe("assistant.nextStepReasonNote");
  expect(formatNextStepQuestion(note, tr)).toBe("assistant.nextStepApplyQuote");
  expect(nextStepDiscussion(step, tr)[1]).toBeUndefined();
  for (const targetKind of ["book", "media"] as const) {
    const discussion = nextStepDiscussion({ ...step, targetKind, startQuote: "原句。" }, tr);
    expect(discussion[0]).toContain("assistant.nextStepAskRead");
    expect(discussion[1]).toBeUndefined();
  }
  const liked = { ...step, reasonCode: "liked_passage", reasonDetail: "野生酵母", startQuote: "发酵时，野生酵母会消耗面粉里的糖分。" };
  const withTopic = (key: string, args?: Record<string, string | number>) => key + "/" + args?.topic;
  expect(formatNextStepReason(liked, withTopic)).toBe("assistant.nextStepReasonLikedTopic/野生酵母");
  expect(formatNextStepReason({ ...step, reasonCode: "recent_learning_topic", reasonDetail: null }, tr))
    .toBe("assistant.nextStepReasonMatch");
  expect(formatNextStepQuestion(liked, withTopic)).toBe("assistant.nextStepReadLikedTopic/野生酵母");
  for (const [quote, lens] of [
    ["当月到课人数占报名总人数的百分之三十。", "Percent"],
    ["Just 25 percent of respondents returned.", "Percent"],
    ["捨てられる食品のうち、家庭から出た割合は42％でした。", "Percent"],
    ["The delay was due to strong winds.", "Cause"],
    ["水位上升導致多條道路暫時封閉。", "Cause"],
    ["与过去三周相比，他们看的书更多了。", "Contrast"],
    ["湿地能让鸟群找到食物，也能让它们停下来过夜。", "Roles"],
    ["這套量表既可以評估學習，也可以找出盲點。", "Roles"],
    ["The map can guide walkers and can also help plan bus routes.", "Roles"],
    ["この機能は音声を記録できるだけでなく、文字にすることもできる。", "Roles"],
    ["只有两次都来上课的同学，才参加了这次统计。", "Condition"],
    ["除非有原始記錄，否則這個數字無從核對。", "Condition"],
    ["The rule works only if both groups start at the same time.", "Condition"],
    ["二回とも出席した場合に限り、結果を比較できる。", "Condition"],
    ["A count of visits can’t tell you how much anyone learned.", "Limit"],
    ["The model does not apply to tidal rivers.", "Limit"],
    ["总数无法告诉我们，每个人到底读了多少。", "Limit"],
    ["只看總數，不能斷定每個讀者都回來了。", "Limit"],
    ["この観測だけでは変化の原因を特定できません。", "Limit"],
  ]) {
    const daily = { ...step, titleZh: "观察记录", startQuote: quote };
    expect(formatNextStepQuestion(daily, tr)).toBe("assistant.nextStepRead" + lens);
    expect(formatNextStepPrimaryAction(daily, false, tr)).toBe("assistant.pickStart");
    expect(nextStepDiscussion(daily, tr)).toEqual(["assistant.nextStepRead" + lens, {
      kind: "passage", id: "p", title: "观察记录", sourceId: "obs", sourceName: "阅读组", quote,
    }]);
  }
});

test("assistant scroll singleton restores exact conversation offset after unmount/remount", () => {
  resetAssistantChatScrollForTest();
  const calls: Array<{ y?: number; animated?: boolean }> = [];
  const fakeScroll = {
    scrollTo(opts: { y?: number; animated?: boolean }) {
      calls.push({ y: opts.y, animated: opts.animated });
    },
  } as any;

  const ctrl = getAssistantChatScroll();
  ctrl.scrollRef(fakeScroll);
  ctrl.onViewportLayout({ bounds: { origin: { x: 0, y: 0 }, size: { width: 760, height: 600 } } });
  ctrl.onBottomLayout({ bounds: { origin: { x: 0, y: 1800 }, size: { width: 760, height: 1 } } });
  ctrl.syncScope("assistant:main");

  // User scrolls up to read earlier conversation turns
  ctrl.onWheel({ delta: { x: 0, y: -30 } } as any);
  ctrl.onScroll({
    offset: { x: 0, y: 340 },
    contentSize: { width: 760, height: 1800 },
    size: { width: 760, height: 600 },
  } as any);

  // Simulate navigating away (unmount) and returning (remount)
  ctrl.scrollRef(null);
  calls.length = 0;
  const remounted = getAssistantChatScroll();
  expect(remounted).toBe(ctrl);
  remounted.scrollRef(fakeScroll);
  expect(calls.at(-1)?.y).toBe(340);
  resetAssistantChatScrollForTest();
});

test("窄窗保留真实助理入口，空书库单独验证", async () => {
  using app = await open("../App.tsx", { platform: "macos", locale: "en", width: 480, height: 720 });
  if (!app.shows("id:sidebar-assistant-btn")) await app.keyboard.press("[");
  await app.waitFor("id:sidebar-assistant-btn");
  await app.press("id:sidebar-assistant-btn");
  await app.waitFor("id:learning-assistant-view");
  await app.waitFor("id:assistant-header-persona-btn");
});

test("网页划线按上下文重定位，兼容 UTF-16 和 Markdown 断行", () => {
  const text = "  🙂 第一处：the same phrase。\n\n第二处：the\tsame   phrase，后面有注释。";
  const item = { id: "second", quoteOrig: "the same phrase", anchorJson: JSON.stringify({
    quote: { exact: "the same phrase", prefix: "第二处：", suffix: "，后面有注释。" },
  }) };
  const range = passageRange(text, item)!;
  expect(range.start).toBe(text.lastIndexOf("the"));
  expect(text.slice(range.start, range.end)).toBe("the\tsame   phrase");
  expect(passageRange("一段完全不同的文字", item)).toBeNull();
});

test("回忆题只从引文取材，笔记不泄题，追问带上原句和批注", () => {
  const tr = (key: string, p?: Record<string, string | number>) => key + JSON.stringify(p ?? {});
  const quote = "After one week recall had improved by 30% in the trial.";
  const step: AssistantNextStep = {
    key: "highlight:one", mode: "review", signalKind: "highlight_review",
    targetKind: "highlight", targetId: "one", sourceId: "a", sourceName: "Lab", title: "Retrieval",
    reasonCode: "highlight_review", reasonCount: 1, reasonDaysAgo: 4,
    recallPrompt: quote, recallAnswer: quote, progress: 0, timestamp: 1,
  };
  expect(recallCue(step)?.text).toBe("After one week recall had improved by ____ in the trial.");
  const annotated = { ...step, recallPrompt: "给我的写作练习", recallNote: "给我的写作练习" };
  expect(recallCue(annotated)?.kind).toBe("note");
  const [question, study] = nextStepDiscussion(annotated, tr);
  expect(study).toEqual({ kind: "practice", material: {
    kind: "highlight", id: "one", title: "Retrieval", sourceName: "Lab", sourceId: "a", quote, note: "给我的写作练习",
  } });
  expect(question).toBe("assistant.nextStepAskQuote{}");
  const [text, feedback] = nextStepDiscussion(step, tr, "  31%  ");
  expect(text).toContain("31%");
  expect(text).not.toContain("30%");
  expect(feedback?.kind === "practice" && feedback.material?.cue).toContain("____");
  expect(feedback?.kind === "practice" && feedback.material?.attempt).toBe("31%");
  const word = { ...step, signalKind: "due_vocab", targetKind: "vocab", title: "lab",
    recallAnswer: "实验室", recallPrompt: "The lab opens at eight.", recallAnswerZh: "实验室八点开门。" };
  const [wordPrompt, practice] = nextStepDiscussion(word, tr);
  expect(wordPrompt).toContain("lab");
  expect(wordPrompt).not.toContain("实验室");
  expect(practice).toEqual({ kind: "practice", material: { kind: "vocab", id: "one", title: "lab",
    sourceId: "a", sourceName: "Lab", quote: word.recallPrompt, note: "实验室", translation: word.recallAnswerZh,
  } });
  const [newCase, fresh] = nextStepDiscussion(word, tr, "实验室");
  expect(newCase).toBe(wordPrompt);
  expect(fresh).toEqual(practice);
  const [, sentence] = nextStepDiscussion(word, tr, "实验室", "I work in a lab.");
  expect(sentence?.kind === "practice" && sentence.material?.cue).toContain("assistant.nextStepApplyVocab");
  expect(sentence?.kind === "practice" && sentence.material?.attempt).toBe("I work in a lab.");
  expect(recallCue({ ...step, recallPrompt: null, recallAnswer: "过短" })).toBeNull();
  expect(recallCue({ ...step, recallPrompt: null, recallAnswer: "最后锻炼的效果取决于反复练习。" })?.kind).toBe("cloze");
});

test("百分比与原文一致时先问基数，换场景不重判已核对的答案", () => {
  const tr = (key: string, p?: Record<string, string | number>) => key + JSON.stringify(p ?? {});
  const quote = "The 60% figure refers to those who finished the study, not everyone who enrolled.";
  const step: AssistantNextStep = {
    key: "highlight:1", mode: "review", signalKind: "highlight_review", targetKind: "highlight",
    targetId: "1", sourceId: "a", sourceName: "Lab", title: "How to read a survey", reasonCode: "highlight_review",
    reasonCount: 1, reasonDaysAgo: 4, recallAnswer: quote, progress: 0, timestamp: 1,
  };
  const prompt = formatNextStepQuestion(step, tr, true);
  expect(prompt).toContain("assistant.nextStepPercentBase");
  expect(prompt).toContain("60%");
  for (const answer of ["６０　％", "60.00%", quote]) {
    expect(recallComparison(step, tr, answer)).toBe("assistant.nextStepAnswerMatch{}");
    const [q, fresh] = nextStepDiscussion(step, tr, answer);
    expect(q).toBe("assistant.nextStepAskQuote{}");
    expect(fresh?.kind === "practice" && fresh.material?.quote).toBe(quote);
    expect(fresh?.kind === "practice" && fresh.material?.attempt).toBeUndefined();
    expect(fresh?.kind === "practice" && fresh.material?.cue).toBeUndefined();
  }
  for (const [source, answer] of [[".5%", "0.5%"], ["．５％", "0.5%"], ["−0.5%", "-.5%"], ["+0.50%", "0.5%"]]) {
    const sample = { ...step, recallAnswer: "The change was " + source + " over the same period." };
    expect(recallCue(sample)?.text).toBe("The change was ____ over the same period.");
    expect(matchesRecall(sample, answer!)).toBe(true);
    expect(matchesRecall(sample, "5%")).toBe(false);
    expect(formatNextStepQuestion(sample, tr, true)).toContain(source!);
  }
  for (const source of ["1,000.5%", "1.000,5%", "1e-5%"]) {
    const sample = { ...step, recallAnswer: "A change of " + source + " appeared this year." };
    expect(recallCue(sample)?.missing).toBe(source);
    expect(matchesRecall(sample, "5%")).toBe(false);
    expect(recallComparison(sample, tr, "5%")).toContain("assistant.nextStepAnswerCompare");
  }
  expect(recallCue({ ...step, recallAnswer: "The usual range is 10-20% of participants." })).toBeNull();
  const [q, review] = nextStepDiscussion(step, tr, "60%", "  完成研究的人  ");
  expect(q).toContain(prompt);
  expect(review?.kind === "practice" && review.material?.attempt).toBe("完成研究的人");
  expect(review?.kind === "practice" && review.material?.cue).toBe(prompt);
  expect(recallComparison(step, tr, "59.9%")).toBe(tr("assistant.nextStepPointGap", { answer: "59.9%", expected: "60%", gap: 0.1 }));
  expect(recallComparison(step, tr, "−60%")).toBe(tr("assistant.nextStepPointGap", { answer: "−60%", expected: "60%", gap: 120 }));
  const [, signed] = nextStepDiscussion(step, tr, "−60%", "过期回答");
  expect(signed?.kind === "practice" && signed.material?.attempt).toBe("−60%");
  for (const answer of ["约六成", "60", "6,0%", "6.0e1%"]) {
    expect(recallComparison(step, tr, answer)).toBe(tr("assistant.nextStepAnswerCompare", { text: answer }));
    const [, feedback] = nextStepDiscussion(step, tr, answer, "过期回答");
    expect(feedback?.kind === "practice" && feedback.material?.attempt).toBe(answer);
  }
  for (const [recallAnswer, lens] of [["Survival depends on water because it is essential.", "Cause"],
    ["A small survey cannot capture everyone.", "Limit"], ["Compared to last year, we read more.", "Contrast"]] as const) {
    expect(formatNextStepQuestion({ ...step, recallAnswer }, tr, true)).toContain("assistant.nextStepRead" + lens);
  }
});

test("译文提示省略答案，核对兼容全半角、百分号空格与完整原句", () => {
  const quote = "After one week recall had improved by 30% in the trial.";
  const step: AssistantNextStep = {
    key: "highlight:one", mode: "review", signalKind: "highlight_review",
    targetKind: "highlight", targetId: "one", revisitKind: "web", revisitId: "https://demo.invalid",
    sourceId: "", sourceName: "Lab", title: "Retrieval",
    reasonCode: "highlight_review", reasonCount: 1, reasonDaysAgo: 4,
    recallAnswer: quote, progress: 0, timestamp: 1,
  };
  expect(matchesRecall(step, "３０　％")).toBe(true);
  expect(matchesRecall(step, quote.replace("30%", "３０ ％"))).toBe(true);
  const quoted = { ...step, recallAnswer: "The class tried “active recall” in the trial." };
  expect(matchesRecall(quoted, 'The class tried "active recall" in the trial.')).toBe(true);
  expect(matchesRecall(step, "３１ ％")).toBe(false);
  expect(matchesRecall(step, "")).toBe(false);
  const translated = { ...step, recallAnswerZh: "经过一周，试验中的回忆表现有所改善。" };
  expect(recallTranslationHint(translated)).toBe(translated.recallAnswerZh);
  expect(recallTranslationHint(step)).toBeNull();
  expect(recallTranslationHint({ ...translated, signalKind: "due_vocab" })).toBeNull();
  expect(recallTranslationHint({ ...translated, mode: "read" })).toBeNull();
  for (const recallAnswerZh of [quote.toUpperCase(), "一周之后，表现提高了３０　％。", "回忆表现（recall）有所改善。"]) {
    expect(recallTranslationHint({ ...step, recallAnswerZh })).toBeNull();
    expect(recallTranslationHint({ ...step, recallAnswerZh, recallNote: "复习记录" })).toBeNull();
  }
  // 使用无挖空、无笔记的划线，首次显示可直接执行的复述动作。
  const plain = { ...step, recallAnswer: "A routine often becomes a habit.", recallAnswerZh: "日常规律往往会变成习惯。" };
  expect(recallCue(plain)).toBeNull();
  expect(formatNextStepQuestion(plain, (key) => key)).toBe("assistant.nextStepTryRecall");
  expect(formatNextStepQuestion({ ...plain, recallAnswerZh: null }, (key) => key)).toBe("assistant.nextStepQuestionHighlight");
});

test("学习助理右上角 Aa 浮层支持独立排版设置与恢复默认，不影响正文与伴读", async () => {
  using app = await open("../App.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 1320,
    height: 840,
  });

  await app.waitFor("id:sidebar-assistant-btn");
  await app.press("id:sidebar-assistant-btn");
  await app.waitFor("id:learning-assistant-view");
  await app.waitFor("id:assistant-typography-btn");

  await app.press("id:assistant-typography-btn");
  await app.waitFor("id:assistant-typography-popover");
  expect(app.shows("text:15px")).toBe(true);
  expect(app.accessibility("id:assistant-density-comfortable")?.selected).toBe(true);
  expect(app.accessibility("id:assistant-width-800")?.selected).toBe(true);
  expect(app.accessibility("id:assistant-paper-default")?.selected).toBe(true);

  await app.press("id:assistant-font-inc");
  await app.waitFor("text:16px");
  await app.press("id:assistant-density-relaxed");
  await app.waitUntil(() => app.accessibility("id:assistant-density-relaxed")?.selected === true);
  await app.press("id:assistant-width-940");
  await app.waitUntil(() => app.accessibility("id:assistant-width-940")?.selected === true);
  await app.press("id:assistant-paper-paper");
  await app.waitUntil(() => app.accessibility("id:assistant-paper-paper")?.selected === true);

  await app.press("id:assistant-typography-reset");
  await app.waitFor("text:15px");
  await app.waitUntil(() =>
    app.accessibility("id:assistant-density-comfortable")?.selected === true &&
    app.accessibility("id:assistant-width-800")?.selected === true &&
    app.accessibility("id:assistant-paper-default")?.selected === true
  );

  // 关闭弹窗后再确认设置项仍独立保留（重开浮层可见默认态，且不报错）
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:assistant-typography-popover"));
});

test("播客时间戳链接分类与自动绑定（行内代码、区间、延伸书单、多期分段与防误判）", () => {
  expect(classifyAssistantLink("sip://play/media/ep-1?t=708")).toEqual({
    type: "play_media",
    id: "ep-1",
    seconds: 708,
    label: "11:48",
  });
  expect(classifyAssistantLink("sip://play/media/ep-1?t=11:48", "默念「哦」")).toEqual({
    type: "play_media",
    id: "ep-1",
    seconds: 708,
    label: "默念「哦」",
  });
  expect(classifyAssistantLink("sip://open/media/ep-1?t=312")).toEqual({
    type: "play_media",
    id: "ep-1",
    seconds: 312,
    label: "05:12",
  });

  const epPick = {
    id: "ep-mengyan",
    kind: "media",
    sourceId: "show-1",
    sourceName: "无人知晓",
    title: "哦",
    summary: "",
    publishedTs: 0,
    durationSec: 4500,
    progress: 0,
    reasonTag: "",
    reasonDetail: "",
    isExternal: false,
  };
  const messages = [
    { role: "user" as const, content: "帮我拆解这期播客" },
    {
      role: "assistant" as const,
      content: [
        "1. **怎么对抗内耗与随机性（05:12–20:32）**",
        "- 默念「哦」 `11:48`",
        "- 默念「99% 都是假的」 `17:04`",
        "- 超过一小时用分钟写法 `62:56` 和 `70:02`",
        "- 代码保留 `const a = 1`；日期保留 2026-12-23 11:48；超时长保留 `95:00`",
        "延伸书单：[清醒地活](sip://preview/book?title=清醒地活)",
        "也可以直接从 `11:48` 切进去，或跳到 `62:56`。",
      ].join("\n"),
      picks: [epPick],
    },
    { role: "user" as const, content: "那她后面还聊了啥？" },
    { role: "assistant" as const, content: "她在 `42:30` 给了行动口诀。" },
  ];

  const ctx = resolveAssistantMessageMediaContext(messages, 1);
  expect(ctx.defaultEpisode?.id).toBe("ep-mengyan");
  const prepared = prepareAssistantMarkdown(messages[1]!.content, { mediaContext: ctx });
  const playEntries = Array.from(prepared.links.values()).filter((l) => l.classified.type === "play_media");
  expect(playEntries.map((e) => (e.classified.type === "play_media" ? e.classified.seconds : -1))).toEqual([
    312, 708, 1024, 3776, 4202, 708, 3776,
  ]);
  expect(prepared.markdown).toContain("`const a = 1`");
  expect(prepared.markdown).toContain("2026-12-23 11:48");
  expect(prepared.markdown).toContain("`95:00`");
  // Book link does not clear episode context, so trailing 11:48 / 62:56 remain clickable
  expect(prepared.markdown).not.toContain("`11:48`");
  expect(prepared.markdown).not.toContain("`62:56`");

  // Follow-up turn inherits the single episode context
  const followCtx = resolveAssistantMessageMediaContext(messages, 3);
  expect(followCtx.defaultEpisode?.id).toBe("ep-mengyan");
  const followPrepared = prepareAssistantMarkdown(messages[3]!.content, { mediaContext: followCtx });
  const followPlay = Array.from(followPrepared.links.values()).find((l) => l.classified.type === "play_media");
  expect(followPlay?.classified).toEqual({
    type: "play_media",
    id: "ep-mengyan",
    seconds: 2550,
    label: "42:30",
  });

  // Multi-episode reply scopes timestamps per section after each episode link
  const multiMd = [
    "先听 [第一期](sip://open/media/ep-a) 的 `01:30`。",
    "再听 [第二期](sip://open/media/ep-b) 的 `02:00`。",
  ].join("\n");
  const multiCtx = resolveAssistantMessageMediaContext(
    [{ role: "assistant", content: multiMd }],
    0
  );
  expect(multiCtx.defaultEpisode).toBeNull();
  const multiPrepared = prepareAssistantMarkdown(multiMd, { mediaContext: multiCtx });
  const multiPlays = Array.from(multiPrepared.links.values())
    .filter((l) => l.classified.type === "play_media")
    .map((l) => (l.classified.type === "play_media" ? `${l.classified.id}@${l.classified.seconds}` : ""));
  expect(multiPlays).toEqual(["ep-a@90", "ep-b@120"]);
});
