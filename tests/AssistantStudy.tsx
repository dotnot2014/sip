/**
 * [INPUT]: voiceFixture 按测试步骤返回迟到的听写结果。模拟录音。装载真实的助理视图。用合成引文代替持久书库，拦截模型与反馈请求。
 * [OUTPUT]: 提供历史来源、混合图库及文件操作替身。记录传给绘图接口的素材，模拟两段独立对话。模拟带字幕起点的主动短聊。可手动触发自动提醒，记录启动与暂停。用不同的抽题和指定题检查错配。分开回传预测与正文。对读回执按原句顺序携带两处前后文。按需提供同主题文章的两个落点。用少推回执释放延迟的选读结果。用书库原文核对练习后返回题卡。提供长双语划线和可展开前后文、回到出处的百分比题。模拟流式中断、取消和模型不可用。记录重试的轮次与作答。练习按原划线回查出处。分离模拟列表延迟和正文加载。 追问回传可定位的出处。用带链接和粗体的 Markdown 长文验证主动推荐、长句选读与原文对照。模拟原始偏好主题和反馈重试。可生成单题和相隔多轮的搜索命中。
 * [POS]: 让学习卡片、窄窗和反馈独立于其他测试写入的划线。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import { deliverVoiceReply } from "./voiceFixture";
import "../src/store/briefingVideo";
import { locale, mount, Storage, View, Text } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { LearningAssistantView } from "../src/components/LearningAssistantView";
import { HighlightActions } from "../src/components/HighlightActions";
import { ArticleReader } from "../src/components/ArticleReader";
import { MediaLightbox } from "../src/components/MediaLightbox";
import { activeChannel, sidebarVisible, imageLightbox, setImageLightboxIndex, closeImageLightbox } from "../src/store/appStore";
import { activeAssistantPersona, assistantConfig, assistantMessages, assistantSessions, assistantNextStep, assistantLoaded, triggerAssistantHeartbeat } from "../src/store/assistant";
import type { HighlightItem, AssistantMessage, AssistantNextStep, RssArticle } from "../src/types";
import { applySipUiLanguage } from "../src/utils/i18n";

applySipUiLanguage(locale());
activeChannel.set({ mode: "assistant", label: "学习助理" });
sidebarVisible.set(true);
assistantConfig.set({ ...assistantConfig(), onboarded: true, activePersonaId: "capybara-zen" });
const highlight: AssistantNextStep = {
  key: "highlight:h-demo", mode: "review", signalKind: "highlight_review",
  targetKind: "highlight", targetId: "h-demo", revisitKind: "web", revisitId: "https://demo.invalid/research",
  sourceId: "", sourceName: "Reading Lab", title: "Why we remember the examples we make",
  titleZh: "为什么自己举过的例子更容易记住？",
  reasonCode: "highlight_review", reasonCount: 1, reasonDaysAgo: 3,
  recallAnswer: "In the first week, the class wrote about “active recall” in a journal.",
  recallAnswerZh: "第一周，学生们在日记里写下了对「主动回忆」的理解。", progress: 0, timestamp: 1,
};
const article: AssistantNextStep = {
  key: "article:a1", mode: "read", signalKind: "recent_clipping", targetKind: "article", targetId: "a1",
  sourceId: "s2", sourceName: "Learning Notes", title: "给你读过的文章留一道问题",
  sourceExcerpt: "合上书以后，先写下一个你仍然回答不了的问题。下次再读，就从它开始。",
  reasonCode: "related_saved", reasonDetail: "如何记下一本书", reasonCount: 1, reasonDaysAgo: 0, progress: 0, timestamp: 2,
};

const source: RssArticle = {
  id: "a1", sourceId: "s2", sourceName: "Learning Notes", origin: "obsidian",
  title: "给你读过的文章留一道问题", summary: article.sourceExcerpt ?? "",
  link: "https://demo.invalid/question", publishedTs: 10, isRead: false,
  isBookmarked: false, hasRewrite: false, hasTranslation: false,
  contentHtml: "<p>这是建议链接打开的合成原文。合上书以后，先写下一个你仍然回答不了的问题。</p>",
};

const timedEnding = "因为刚读完时觉得熟悉，并不能说明明天还能独立讲清楚，所以隔一天先别打开笔记，试着用生活中的一个例子，把这段话讲给一位没读过这本书的朋友听，等他说出自己的理解，再翻回书里核对，你们各自漏掉了作者强调的哪些条件，把最容易忽略的那一条改成一道新问题，留给下次练习。";
const timedQuote = "合上书以后，先写下一个你仍然回答不了的问题，" + timedEnding;

// 两类入口各自关联到另一篇文章中的一处原句。原有场景保持无结果。
const related = {
  id: "a3", sourceId: "s3", sourceName: "Field Study", title: "从一道题到一次复测",
  summary: "另一篇的摘要不用于定位。",
};
const dailyFollow = "复测时仍然使用同一道问题，只比较参加过两次测验的学生。";
const timedFollow = "请用生活中的一个例子说明这个概念，再换个场景试一次。";
// 题卡和打开后的长文共用前后文，避免回跳到与回答无关的段落。
const dailyContext = [
  { before: "老师收好所有答卷，按上课时约定的标准评分。", after: "结果表只列出了交卷人数。" },
  { before: "研究者先核对两次测验的名单。", after: "缺席任意一次的学生都不计入分母。" },
] as const;
const timedContext = [
  { before: "这是建议链接打开的合成原文。", after: "下次先看问题，再看答案。" },
  { before: "熟悉原句只是第一步。", after: "换场景以后，还能解释清楚吗？" },
] as const;
let releaseRelated: (() => void) | undefined;
sipApi.getAssistantRelatedPassage = async (id, startQuote) => {
  const mode = await Storage.getItem("assistant.related");
  if (!mode) return { pick: null };
  const waiting = mode === "late" ? new Promise<void>(resolve => { releaseRelated = resolve; }) : null;
  await Storage.setItem("assistant.relatedRequest", JSON.stringify({ id, startQuote }));
  if (waiting) await waiting;
  const daily = await Storage.getItem("assistant.scenario") === "daily";
  const pick = mode === "empty" ? null : {
    ...related, kind: "article", isExternal: false, publishedTs: 11, progress: 0,
    startQuote: daily ? dailyFollow : timedFollow,
    reasonSubject: daily ? "同一道问题" : "生活中的一个例子",
    reasonTag: "", reasonDetail: "",
  };
  await Storage.setItem("assistant.relatedResult", pick?.id ?? "empty");
  return { pick };
};

sipApi.getHighlightSource = async id => {
  await Storage.setItem("assistant.sourceId", id);
  return {
    source: id === "h-demo" ? {
      ...highlight, revisitKind: "article", revisitId: "a2",
      recallAnswer: "我先合上书试着复述，再回头查刚才漏掉了哪些问题。",
    } : null,
    sourceKind: "article",
  };
};
const marked: HighlightItem = {
  id: "web-62", sourceId: source.id, sourceTitle: "The field notebook", sourceKind: "obsidian",
  sourceUrl: "https://demo.invalid/field", sourceAuthor: "Reading Lab", createdAt: 8, timeLabel: "",
  quoteOrig: "After a week many returning readers still remembered the example.",
  quoteZh: "一周后，许多回访读者还记得这个例子。",
  note: "这里没有统计中途退出的读者。",
};
let attempts = 0;
let rejected = false;
sipApi.recordBehaviorEvent = async event => {
  if (event.eventType !== "not_interested" && event.eventType !== "more_like") return { ok: true };
  rejected = ++attempts > 1 && event.eventType === "not_interested";
  await Storage.setItem("assistant.evidence", event.metaText || "");
  await Storage.setItem("assistant.feedback", event.eventType + "/" + attempts);
  if (rejected && releaseRelated) {
    setTimeout(releaseRelated, 0);
    releaseRelated = undefined;
  }
  return { ok: attempts > 1 };
};
sipApi.getAssistantNextStep = async () => ({ nextStep: rejected ? null : assistantNextStep() });
sipApi.getAssistantState = async () => ({
  config: assistantConfig(), activePersona: activeAssistantPersona(), presets: [],
  messages: assistantMessages(), unreadCount: 0, nextStep: assistantNextStep(),
});
sipApi.markAssistantSeen = async () => ({ ok: true, unreadCount: 0 });
sipApi.actAssistantNextStep = async (input) => {
  await Storage.setItem("assistant.lastAction", `${input.key}/${input.action}/${input.snoozeHours ?? 0}`);
  return { ok: true, nextStep: input.key === highlight.key ? article : null };
};
let releaseStream: (() => void) | undefined;
sipApi.readAiStream = async (_key, offset) => {
  const delta = releaseStream && !offset ? '{"reply":"先看答卷人数，再判断这个比例的含义。' : "";
  return { delta, offset: (offset ?? 0) + delta.length };
};
sipApi.cancelAiJob = async () => {
  releaseStream?.();
  releaseStream = undefined;
  return { ok: true };
};
sipApi.askAssistant = async ({ question, composerPrediction, quickRead, compareRead, language, providerId, model, study, studyTurnId, streamKey }) => {
  if (quickRead) {
    await Storage.setItem("assistant.quickRead", [language, providerId, model].join("/"));
  }
  if (compareRead) await Storage.setItem("assistant.compareRead", "true");
  const old = Number(await Storage.getItem("assistant.questionCount")) || 0;
  await Storage.setItem("assistant.language", language ?? "");
  await Storage.setItem("assistant.study", JSON.stringify(study ?? null));
  await Storage.setItem("assistant.question", question);
  await Storage.setItem("assistant.predictionRequested", String(composerPrediction === true));
  const prediction = composerPrediction && !old ? await Storage.getItem("assistant.prediction") : null;
  const interrupt = await Storage.getItem("assistant.interrupt");
  if (interrupt) {
    await Storage.setItem("assistant.request." + old, JSON.stringify({ question, study, studyTurnId, streamKey }));
  }
  await Storage.setItem("assistant.questionCount", String(old + 1));
  if (!old && interrupt === "stop") {
    await new Promise<void>(resolve => { releaseStream = resolve; });
    throw new Error("旧请求的取消回执");
  }
  if (!old && interrupt === "failed") throw new Error("上游响应超时");
  if (!old && interrupt === "setup") throw new Error("当前模型尚未就绪");
  const sourceCards = study?.kind === "pair" ? [study.first, study.second].map(card => ({ ...card, kind: "article" }))
    : study?.kind === "passage" ? [{ ...study, kind: "article" }]
    : study?.material ? [study.material] : [];
  const contexts = study?.kind === "pair" ? (study.first.quote === timedQuote ? timedContext : dailyContext) : null;
  if (study?.kind === "practice" && study.material?.quote.includes("active recall") && study.material.attempt === "主动复述") {
    await Storage.setItem("assistant.usedSource", "yes");
  }
  const answer = prediction ? "62% 只说明复习后有多少人能举例。没有对照组，就不知道不复习会怎样。"
    : compareRead ? "这两处谈到相近的问题，目前还看不出分歧。两位作者各自用了什么证据？"
    : study?.kind === "pair" ? language === "zh-CN"
      ? "第一段报告了 62%，第二段限定了比较范围。要判断这两个结果能否放在一起，先核对第一段有没有算上缺席的学生。"
      : "Both passages ask for an example. The second adds a check: can you use the idea in a new situation?"
    : study?.kind === "passage" && language === "zh-CN"
      ? study.quote.includes("62%")
        ? "62% 指的是能举出例子的学生比例。先看有多少人参加了四周后的测试。缺席的学生也算在内吗？"
        : "刚读完时觉得熟悉，可能只是认得书里的词。隔天合上书，能不能换个例子把道理讲清楚？"
      : "你能举一个自己上周用过的例子吗？";
  const message: AssistantMessage = {
    id: `a-${old}`, model: study ? "Study fixture" : null, content: quickRead ? "先读下面这段就好，全文留到下次。" : answer, role: "assistant", createdAt: Date.now(),
    picks: sourceCards.length ? sourceCards.map((sourceCard, i) => ({
      kind: sourceCard.kind, id: sourceCard.id, title: sourceCard.title, sourceId: sourceCard.sourceId, sourceName: sourceCard.sourceName,
      summary: "", startQuote: sourceCard.quote, actionKind: "study_source",
      sourceContext: contexts ? contexts[i] : sourceCard.quote.includes("finished the study") ? {
        before: "The final survey measured the outcome.", after: "Participants who left early did not complete the survey.",
      } : undefined,
      publishedTs: 0, progress: 0, reasonTag: "", reasonDetail: "", isExternal: false,
    })) : quickRead ? [{
      kind: "article", id: source.id, title: source.title, sourceId: source.sourceId, sourceName: source.sourceName,
      summary: "这是整篇摘要。", startQuote: timedQuote,
      reasonCode: "interest", reasonSubject: "Reading notes", reasonTag: "关注领域", reasonDetail: "你想多看关于阅读笔记的内容", sampleOnly: true,
      publishedTs: 10, progress: 0, isExternal: false,
    }] : compareRead ? [
      {
        kind: "highlight", id: "h-demo", title: "读完一本书后，练习复述", sourceId: "", sourceName: "Reading Lab",
        startQuote: "我先合上书试着复述，再回头查刚才漏掉了哪些问题。", actionKind: "compare_source",
        summary: "", publishedTs: 1, progress: 0, reasonTag: "", reasonDetail: "", isExternal: false,
      },
      {
        kind: "article", id: source.id, title: source.title, sourceId: source.sourceId, sourceName: source.sourceName,
        startQuote: "合上书以后，先写下一个你仍然回答不了的问题。", actionKind: "compare_source",
        summary: "", publishedTs: 2, progress: 0, reasonTag: "", reasonDetail: "", isExternal: false,
      },
    ] : undefined,
  };
  // 与持久化会话一致，服务端问题不携带临时引文。
  const history = assistantMessages().map(({ studyQuote: _, studyTurnId: __, ...row }) => row);
  return { answer, prediction, model: quickRead || compareRead ? "" : "fixture", message, messages: [...history, message], memoryMarkdown: "", heartbeatMarkdown: "" };
};
sipApi.previewWebArticle = async () => { throw new Error("offline"); };
sipApi.listHighlights = async () => ({ highlights: [] });
sipApi.listArticles = async () => {
  if (await Storage.getItem("assistant.slowList")) {
    await Storage.setItem("assistant.listPhase", "loading");
    await new Promise<void>(resolve => setTimeout(resolve, 5000));
    await Storage.setItem("assistant.listPhase", "loaded");
  }
  return { articles: [source] };
};
sipApi.getArticle = async (id) => {
  if (id === related.id) {
    await Storage.setItem("assistant.relatedOpened", id);
    const contentHtml = Array.from({ length: 96 }, (_, n) => {
      if (n === 38) return dailyContext[1].before + dailyFollow.replace("同一道问题", "**同一道问题**") + dailyContext[1].after;
      if (n === 74) return timedContext[1].before + timedFollow.replace("一个例子", "[一个例子](https://demo.invalid/example)") + timedContext[1].after;
      return "观察记录第 " + n + " 段。研究者收集了两次测验的答案，再逐条核对参与者的记录。";
    }).join("\n\n");
    return { article: { ...source, ...related, link: "https://demo.invalid/retest", contentHtml }, chat: [] };
  }
  if (id === "a2") return { article: {
    ...source, id, title: "读完一本书后，练习复述", sourceName: "Reading Lab",
    contentHtml: "<p>从另一篇剪藏打开。我先合上书试着复述，再回头查刚才漏掉了哪些问题。</p>",
  }, chat: [] };
  if (id !== source.id) throw new Error("unexpected fixture article " + id);
  return { article: source, chat: [] };
};

async function start() {
  const scenario = await Storage.getItem("assistant.scenario");
  if (scenario === "gallery") {
    const card = { id: "fig", fileUrl: "file:///tmp/sip-gallery-01a2b0e4/figure%201.jpg", aspectRatio: "16:9", title: "阅读伙伴" };
    const markdown = "![另一位伙伴](file:///tmp/sip-gallery-01a2b0e4/second.jpg)\n\n" +
      ["```sip-image", JSON.stringify(card), "```"].join("\n");
    assistantMessages.set([
      { id: "question", role: "user", content: "帮我画一张图", createdAt: 1 },
      { id: "figure", role: "assistant", content: markdown, createdAt: 2, model: "本机演示" },
    ]);
    sipApi.downloadMediaAsset = async ({ url }) => { await Storage.setItem("downloaded", url); return { ok: true }; };
    sipApi.revealChatVideo = async path => { await Storage.setItem("revealed", path); return { ok: true, path }; };
    sipApi.copyMediaImage = async ({ url }) => {
      await Storage.setItem("copied", url);
      throw new Error("跳过系统剪贴板写入");
    };
  }
  if (scenario === "recall") {
    const title = "怎样让单词记得久一点？";
    const reply = "用间隔重复法，在第二天和第七天各测一次。";
    const at = Date.now() - 86400000;
    assistantSessions.set({ active: "2", others: [{ id: "main", title, summary: reply, updated: at }] });
    assistantMessages.set([
      { id: "q2", role: "user", content: "之前说的复习计划是什么？", createdAt: at + 1 },
      { id: "a2", role: "assistant", content: "上次我们定了两次自测，分别在第二天和第七天。", model: "Sip", createdAt: at + 2,
        memorySources: [{ kind: "past", sessionId: "main", messageId: "q-old", at }, { kind: "memory", version: "before" }] },
    ]);
    sipApi.getAssistantMemoryFiles = async () => ({ memoryMarkdown: "## 学习偏好\n- 每天记十个单词", memoryVersion: "now", dailyLogs: [],
      userProfileMarkdown: "", heartbeatMarkdown: "", assistantMarkdown: "" });
    sipApi.searchAssistantSessions = async query => {
      await Storage.setItem("searched", query);
      return [{ sessionId: "main", messageId: "q-old", at, question: title, reply }];
    };
    sipApi.switchAssistantSession = async (from, target) => {
      await Storage.setItem("selected", from + "/" + target);
      const messages: AssistantMessage[] = [{ id: "q-old", role: "user", content: title, createdAt: at },
        { id: "a-old", role: "assistant", content: reply, createdAt: at + 1 }];
      for (let i = 0; i < 15; ++i) messages.push({ id: "more-" + i, role: i % 2 ? "assistant" : "user", content: "当前消息之后的第 " + i + " 条内容", createdAt: at + i + 2 });
      return { ok: true, sessions: { active: target, others: [] }, messages };
    };
  }
  if (scenario === "session-image") {
    const previous: AssistantMessage[] = [
      { id: "q-original", role: "user", content: "为什么情绪更容易传播？", createdAt: 1 },
      { id: "a-original", role: "assistant", content: "算法筛选了极端样本。把屏幕上的喧嚣和现实里的处境分开看。", createdAt: 2 },
    ];
    assistantMessages.set(previous);
    sipApi.switchAssistantSession = async (from, target) => {
      await Storage.setItem("session.switch", from + "/" + target);
      return target === "main"
        ? { ok: true, sessions: { active: "main", others: [] }, messages: previous }
        : { ok: true, sessions: { active: "2", others: [{ id: "main", title: previous[0].content, updated: Date.now() }] }, messages: [] };
    };
    sipApi.generateChatImage = async request => {
      await Storage.setItem("session.image", request.prompt);
      return { ok: true, prompt: request.prompt, markdown: "", path: "", fileUrl: "", provider: "fixture", model: "fixture", aspectRatio: "1:1", elapsedMs: 1 };
    };
    sipApi.appendAssistantTurn = async request => {
      await Storage.setItem("session.append", request.sessionId + "/" + request.userContent);
      return { ok: true, messages: previous };
    };
  }
  if (scenario === "daily" || scenario === "timed") {
    const today = scenario === "daily";
    const text = today
      ? dailyContext[0].before + "四周后，在同一道问题上能举出例子的学生占 **62%**。" + dailyContext[0].after
      : timedContext[0].before + "**合上书以后**，先写下[一个你仍然回答不了的问题](https://demo.invalid/why)，" + timedEnding + timedContext[0].after;
    if (today) {
      assistantNextStep.set({ ...article, sourceExcerpt: null,
        title: "怎么判断一篇阅读笔记有没有用？",
        startQuote: "四周后，在同一道问题上能举出例子的学生占 62%。",
        reasonCode: "recent_learning_topic", reasonDetail: "阅读笔记" });
      source.title = assistantNextStep()!.title;
    }
    source.contentHtml = Array.from({ length: 96 }, (_, n) => n === 69 ? text
      : "第 " + n + " 段。做读书笔记时，留下一点空白供自己复述。阅读的目的决定你想观察的问题。").join("\n\n");
  }
  if (scenario === "feedback") assistantNextStep.set({ ...article, startQuote: timedQuote });
  if (scenario === "percent-review") {
    highlight.titleZh = "读懂调查中的百分比";
    highlight.title = "How to read a survey";
    highlight.recallAnswer = "The 60% figure refers to those who finished the study, not everyone who enrolled.";
    highlight.recallAnswerZh = "60% 的统计范围是完成研究的人，不能直接推及所有报名者。";
  }
  if (scenario === "review-source" || scenario === "practice-source" || scenario === "percent-review") {
    highlight.revisitKind = "article";
    highlight.revisitId = source.id;
    source.contentHtml = "<p>原文中的练习方法</p><p>" + highlight.recallAnswer + "</p>";
    assistantNextStep.set(scenario === "practice-source" ? article : highlight);
  }
  if (scenario === "long-review") {
    assistantNextStep.set({
      ...highlight, recallNote: "先想想昨天读到的三个要点。",
      recallAnswer: "Close the book and restate an idea in your own words. " +
        "The next morning, write down the steps that you remember before looking back at the page. ".repeat(9) +
        "Compare your explanation with the author's words and check for gaps.",
      recallAnswerZh: "合上书，用自己的话说出一个观点。" +
        "第二天早上，先记下自己还记得的步骤，再回去翻看书页。".repeat(12) + "对照原句，最后再检查遗漏。",
    });
  }
  if (scenario === "review") assistantNextStep.set(highlight);
  const delayedVoice = (await Storage.getItem("voice.mode"))?.startsWith("late");
  const checkReminders = await Storage.getItem("assistant.testReminders") === "yes";
  if (checkReminders) {
    assistantLoaded.set(true);
    assistantConfig.set({ ...assistantConfig(), heartbeatEnabled: true });
    let started = 0;
    let release: (() => void) | undefined;
    sipApi.runAssistantHeartbeat = async req => {
      if (req?.kind === "pause_auto") {
        release?.();
        await Storage.setItem("auto.paused", "yes");
      } else {
        ++started;
        const wait = new Promise<void>(done => { release = done; });
        await Storage.setItem("auto.started", String(started));
        if (started === 1) await wait;
      }
      return { status: "HEARTBEAT_OK", spoke: false, config: assistantConfig(), unreadCount: 0 };
    };
    void triggerAssistantHeartbeat({ kind: "auto" });
  }
  const knowledge = scenario === "knowledge";
  const browser = scenario === "browser";
  if (knowledge || browser) {
    if (knowledge) {
      marked.quoteOrig = "Only 62% of returning readers remembered the example after a week.";
      marked.quoteZh = "一周后，只有 62% 的回访读者记住了这个例子。";
      marked.note = "";
    }
    source.contentHtml = "<p>我们在一周后重新联系了这些读者。</p><p>" + marked.quoteOrig + "</p>";
    if (knowledge) {
      activeChannel.set({ mode: "highlights", label: "知识本" });
      assistantConfig.set({ ...assistantConfig(), onboarded: false });
    }
  }
  if (scenario === "nudge") {
    assistantMessages.set([{
      id: "hb-42", role: "assistant", kind: "heartbeat_nudge", createdAt: 42,
      content: "这期播客把产品分成了三个阶段，正好能用来搭框架。",
      refs: [{
        key: "media:ep1", kind: "media", id: "ep1", sipLink: "sip://open/media/ep1",
        platform: "podcast", aspect: "square", title: "从工具到服务，访谈里的三个阶段",
        subtitle: "技术访谈", progress: 0, durationSec: 3600, url: "https://example.org/ep1",
        isExternal: false, inLibrary: true, playableAudio: true, needsEnrich: false,
        sourceStartSec: 38, sourceExcerpt: "信息行业、软件行业，还有一个就是服务行业。" + timedEnding.repeat(2),
      }],
    }]);
  }
  if (scenario === "history" || scenario === "search" || browser) {
    assistantNextStep.set(article);
    assistantMessages.set(Array.from({ length: 24 }, (_, i) => ({
      id: `history-${i + 1}`, role: i % 2 === 0 ? "user" : "assistant", createdAt: i + 1,
      content: `上次讨论的第 ${i + 1} 个问题。你能举个例子吗？\n\n我们先保留原文中的条件，再想想怎样证明观点。${scenario === "search" && [1, 11, 19].includes(i) ? " 月相样本。" : ""}`,
    })));
  }
  mount(() => (
    <Window id="main" title="Sip" defaultSize={{ width: 900, height: 740 }}>
      <View class="flex-1 bg-background">
        <If when={delayedVoice}>
          <View testID="voice-deliver" focusable={false} onPress={deliverVoiceReply}><Text>返回听写结果</Text></View>
        </If>
        <If when={checkReminders}>
          <View testID="auto-tick" role="button" onPress={() => void triggerAssistantHeartbeat({ kind: "auto" })}>
            <Text>模拟定时提醒</Text>
          </View>
        </If>
        <If when={activeChannel().mode === "highlights"} else={
          <If when={activeChannel().mode === "assistant"} else={<ArticleReader hideSidebarToggle />}>
            <LearningAssistantView />
            <If when={scenario === "gallery"}>
              <MediaLightbox open={() => !!imageLightbox()} images={() => imageLightbox()?.images || []}
                index={() => imageLightbox()?.index ?? 0} onIndexChange={setImageLightboxIndex}
                captions={() => imageLightbox()?.captions ?? []} onClose={closeImageLightbox} />
            </If>
          </If>
        }>
          <View class="p-5 gap-3">
            <Text>{marked.quoteOrig}</Text>
            <Text>{marked.quoteZh}</Text>
            <HighlightActions item={() => marked} isDocument={() => false} note={() => marked.note} onOpen={async () => {}} />
          </View>
        </If>
      </View>
    </Window>
  ));
}
void start();
