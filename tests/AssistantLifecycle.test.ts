/**
 * [INPUT]: 助理状态仓库与可控制完成顺序的本地 RPC 替身。
 * [OUTPUT]: 验证清空等待生图写入。编写草稿时取消在途自动提醒。取消迟到预测。验证两段对读的引文与出处顺序、中断片段、同题异源、迟到历史替换、清空、重试、原句偏好、偏好重排与跨请求回执。
 * [POS]: 助理状态的并发回归。无需模型或真实用户数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { assistantReplyPreview } from "../src/utils/assistantNextStep";
import { sipApi } from "../src/api/client";
import {
  actOnAssistantNextStep,
  appendAssistantLocalTurn,
  activeAssistantPersona,
  askLearningAssistant,
  assistantStreamText,
  assistantPrediction, dismissAssistantPrediction, saveAssistantPredictions,
  loadAssistantState,
  retryAssistantStudy,
  assistantBusy,
  assistantConfig,
  assistantHeartbeatBusy,
  setAssistantWriting,
  assistantLoaded,
  assistantMemoryFiles,
  assistantMessages,
  assistantNextStep,
  assistantPresets,
  assistantUnreadCount,
  clearLearningAssistant,
  loadAssistantMemoryFiles,
  markAssistantSeen,
  refreshAssistantNextStep,
  stopLearningAssistant,
  triggerAssistantHeartbeat,
  updateAssistantConfig,
} from "../src/store/assistant";
import type { AssistantMemoryFiles, AssistantMessage, AssistantNextStep, AssistantStatePayload } from "../src/types";

type AskReply = Awaited<ReturnType<typeof sipApi.askAssistant>>;
type HeartbeatReply = Awaited<ReturnType<typeof sipApi.runAssistantHeartbeat>>;

function pending<T>() {
  let finish!: (value: T) => void;
  const done = new Promise<T>((resolve) => { finish = resolve; });
  return { done, finish };
}

function msg(id: string, role: AssistantMessage["role"] = "assistant", unread = false): AssistantMessage {
  return { id, role, content: id, createdAt: Date.now(), unread };
}

function answer(user: string, reply: string): AskReply {
  // 原生端按同一起点依次写入提问与回答。模拟回执也不能先生成回答时间。
  const question = msg(user, "user");
  const message = { ...msg(reply), createdAt: question.createdAt + 1 };
  return {
    messages: [question, message],
    message,
    model: "本地替身",
    answer: reply,
    memoryMarkdown: "已有偏好",
    heartbeatMarkdown: "",
  };
}

function files(memoryMarkdown: string): AssistantMemoryFiles {
  return { assistantMarkdown: "", userProfileMarkdown: "", heartbeatMarkdown: "", dailyLogs: [], memoryMarkdown };
}

function state(heartbeatEnabled: boolean): AssistantStatePayload {
  return {
    config: { ...assistantConfig(), onboarded: true, heartbeatEnabled },
    activePersona: activeAssistantPersona(),
    presets: [...assistantPresets()],
    messages: [msg("旧回执中的对话")],
    unreadCount: 0,
  };
}

function step(key: string): AssistantNextStep {
  return {
    key, mode: "read", signalKind: "recent_clipping", targetKind: "article", targetId: key,
    sourceId: "合成来源", sourceName: "合成来源", title: key, reasonCode: "recent_clipping",
    reasonCount: 1, reasonDaysAgo: 0, progress: 0, timestamp: 0,
  };
}

function isolated(run: () => Promise<void>) {
  return async () => {
    const api = { ...sipApi };
    const before = {
      cfg: assistantConfig(), messages: assistantMessages(), loaded: assistantLoaded(),
      unread: assistantUnreadCount(), next: assistantNextStep(), files: assistantMemoryFiles(),
    };
    try {
      sipApi.cancelAiJob = async () => ({ ok: true });
      assistantConfig.set({ ...before.cfg, onboarded: true, heartbeatEnabled: true });
      assistantMessages.set([]);
      assistantUnreadCount.set(0);
      assistantNextStep.set(null);
      assistantMemoryFiles.set(files("已有偏好"));
      assistantLoaded.set(true);
      await run();
    } finally {
      stopLearningAssistant();
      Object.assign(sipApi, api);
      assistantConfig.set(before.cfg);
      assistantMessages.set(before.messages);
      assistantLoaded.set(before.loaded);
      assistantUnreadCount.set(before.unread);
      assistantNextStep.set(before.next);
      assistantMemoryFiles.set(before.files);
    }
  };
}

test("助理暂缓打断草稿，主动选读按钮仍可使用", isolated(async () => {
  let calls = 0;
  sipApi.runAssistantHeartbeat = async () => {
    ++calls;
    return { status: "HEARTBEAT_OK", spoke: false, config: assistantConfig(), unreadCount: 0 };
  };
  setAssistantWriting(true);
  try {
    await triggerAssistantHeartbeat();
    expect(calls).toBe(0);
    await triggerAssistantHeartbeat({ force: true, kind: "daily_pick" });
    expect(calls).toBe(1);
  } finally {
    setAssistantWriting(false);
  }
  await triggerAssistantHeartbeat();
  expect(calls).toBe(2);
}));

test("开始输入时取消还在生成的自动消息，忽略迟到的内容", isolated(async () => {
  const heart = pending<HeartbeatReply>();
  const calls: string[] = [];
  sipApi.runAssistantHeartbeat = async (req) => {
    calls.push(req?.kind ?? "auto");
    if (req?.kind === "pause_auto") {
      return { status: "HEARTBEAT_OK", spoke: false, config: assistantConfig(), unreadCount: 0 };
    }
    return heart.done;
  };
  const first = triggerAssistantHeartbeat();
  setAssistantWriting(true);
  try {
    setAssistantWriting(true);
    heart.finish({
      status: "SPOKE", spoke: true, message: msg("旧消息", "assistant", true),
      config: state(true).config, unreadCount: 1,
    });
    expect(await first).toBe(false);
    expect(calls).toEqual(["auto", "pause_auto"]);
    expect(assistantMessages().length).toBe(0);
  } finally {
    setAssistantWriting(false);
  }
}));

test("助理后台心跳不占用聊天状态，停止后的迟到数据不覆盖新问答", isolated(async () => {
  expect(await saveAssistantPredictions(true)).toBe(true);
  const heart = pending<HeartbeatReply>();
  const old = pending<AskReply>();
  const fresh = pending<AskReply>();
  const inflight: string[] = [];
  const cancelled: string[] = [];
  sipApi.runAssistantHeartbeat = () => heart.done;
  sipApi.askAssistant = (payload) => {
    inflight.push(payload.streamKey!);
    return inflight.length === 1 ? old.done : fresh.done;
  };
  sipApi.cancelAiJob = async (payload) => {
    if (payload.requestId) cancelled.push(payload.requestId);
    return { ok: true };
  };

  const earlyHeart = triggerAssistantHeartbeat();
  expect(assistantHeartbeatBusy()).toBe(false);
  const earlyAsk = askLearningAssistant("同一问题");
  stopLearningAssistant();
  const newerAsk = askLearningAssistant("同一问题");
  expect(inflight.length).toBe(2);
  expect(inflight[0] === inflight[1]).toBe(false);
  expect(cancelled).toEqual([inflight[0]]);
  expect(assistantMessages().map((m) => m.content)).toEqual(["同一问题"]);

  fresh.finish({ ...answer("新问题", "新回答"), prediction: "能给新问题举个例子吗？" });
  await newerAsk;
  old.finish({ ...answer("旧问题", "旧回答"), prediction: "旧问题还有哪些证据？" });
  await earlyAsk;
  heart.finish({
    status: "SPOKE", spoke: true, message: msg("旧提醒", "assistant", true),
    config: state(false).config, unreadCount: 1,
  });
  expect(await earlyHeart).toBe(false);
  expect(assistantMessages().map((m) => m.id)).toEqual(["新问题", "新回答"]);
  expect(assistantConfig().heartbeatEnabled).toBe(true);
  expect(assistantBusy()).toBe(false);
  expect(assistantPrediction()).toBe("能给新问题举个例子吗？");
}));

test("清空助理对话等已提交的生图消息写完，旧图片不会再次出现", isolated(async () => {
  const image = pending<{ ok: boolean; messages: AssistantMessage[] }>();
  const operations: string[] = [];
  sipApi.appendAssistantTurn = async () => {
    const result = await image.done;
    operations.push("生成图片");
    return result;
  };
  sipApi.clearAssistantChat = async () => {
    operations.push("清空");
    return { ok: true, messages: [] };
  };
  const saving = appendAssistantLocalTurn({ userContent: "画一只猫", assistantContent: "图片" });
  const clearing = clearLearningAssistant();
  image.finish({ ok: true, messages: [msg("图片")] });
  await Promise.all([saving, clearing]);
  expect(operations).toEqual(["生成图片", "清空"]);
  expect(assistantMessages()).toEqual([]);
}));

test("助理清空尚未返回时保留新问题，写入失败后允许重试", isolated(async () => {
  assistantMessages.set([msg("原对话")]);
  sipApi.clearAssistantChat = async () => { throw new Error("暂时无法写入"); };
  await clearLearningAssistant();
  expect(assistantMessages().map((m) => m.id)).toEqual(["原对话"]);

  const clear = pending<{ ok: boolean; messages: AssistantMessage[] }>();
  const asks: string[] = [];
  sipApi.clearAssistantChat = () => clear.done;
  sipApi.askAssistant = async ({ question }) => { asks.push(question); return answer(question, "完成"); };
  const clearing = clearLearningAssistant();
  const asking = askLearningAssistant("清空后提问");
  expect(asks).toEqual([]);
  expect(assistantMessages().at(-1)?.content).toBe("清空后提问");
  clear.finish({ ok: true, messages: [] });
  await Promise.all([clearing, asking]);
  expect(asks).toEqual(["清空后提问"]);
  expect(assistantMessages().map((m) => m.id)).toEqual(["清空后提问", "完成"]);
}));

test("助理设置按用户顺序写入一次，过时回执不替换对话和记忆", isolated(async () => {
  assistantMessages.set([msg("当前对话")]);
  const previous = assistantMessages();
  const read = pending<AssistantMemoryFiles>();
  sipApi.getAssistantMemoryFiles = () => read.done;
  const oldRead = loadAssistantMemoryFiles();

  const order: boolean[] = [];
  let extraWrites = 0;
  sipApi.saveSettings = async () => { extraWrites++; throw new Error("不应重复保存"); };
  sipApi.updateAssistantConfig = async (payload) => {
    order.push(payload.heartbeatEnabled!);
    return state(payload.heartbeatEnabled!);
  };
  await Promise.all([
    updateAssistantConfig({ heartbeatEnabled: false, memoryMarkdown: "新的偏好" }),
    updateAssistantConfig({ heartbeatEnabled: true }),
  ]);
  read.finish(files("旧偏好"));
  expect(await oldRead).toBe(null);
  expect(order).toEqual([false, true]);
  expect(extraWrites).toBe(0);
  expect(assistantConfig().heartbeatEnabled).toBe(true);
  expect(assistantMessages()).toBe(previous);
  expect(assistantMemoryFiles()?.memoryMarkdown).toBe("新的偏好");
}));

test("显式偏好附上原句，普通打开和摘要预览不当成原句", isolated(async () => {
  const quoted = { ...step("同名观察"), startQuote: "湿地修复让更多鸟类回到浅滩。", sourceExcerpt: "无关摘要" };
  const seen: (string | undefined)[] = [];
  sipApi.actAssistantNextStep = async payload => {
    seen.push(payload.startQuote);
    return { ok: true, nextStep: null };
  };
  await actOnAssistantNextStep(quoted, "more_like");
  await actOnAssistantNextStep(quoted, "not_interested");
  await actOnAssistantNextStep(quoted, "open");
  await actOnAssistantNextStep({ ...quoted, startQuote: null }, "more_like");
  expect(seen).toEqual([quoted.startQuote, quoted.startQuote, undefined, undefined]);
}));

test("助理下一步行动忽略旧刷新结果，保持对话和阅读锚点", isolated(async () => {
  assistantMessages.set([msg("当前对话")]);
  const previous = assistantMessages();
  const ignored = pending<{ nextStep: AssistantNextStep | null }>();
  sipApi.getAssistantNextStep = () => ignored.done;
  sipApi.actAssistantNextStep = async () => ({ ok: true, nextStep: step("下一个") });
  const refresh = refreshAssistantNextStep();
  expect(await actOnAssistantNextStep(step("当前"), "skip")).toBe(true);
  ignored.finish({ nextStep: step("过期") });
  await refresh;
  expect(assistantNextStep()?.key).toBe("下一个");
  expect(assistantMessages()).toBe(previous);
}));

test("助理回答和未读标记失败时均可重试", isolated(async () => {
  assistantMessages.set([msg("尚未查看", "assistant", true)]);
  assistantUnreadCount.set(1);
  sipApi.markAssistantSeen = async () => { throw new Error("不可写入"); };
  await markAssistantSeen();
  expect(assistantUnreadCount()).toBe(1);
  sipApi.markAssistantSeen = async () => ({ ok: true, unreadCount: 0 });
  await markAssistantSeen();
  expect(assistantUnreadCount()).toBe(0);

  sipApi.askAssistant = async () => { throw new Error("暂时不可用"); };
  await askLearningAssistant("可重试的问题");
  const failed = assistantMessages().at(-1)!;
  expect(failed.content).toBe("");
  expect(failed.interruption?.reason).toBe("failed");
  expect(failed.interruption?.detail).toBe("暂时不可用");
  expect(failed.interruption?.question).toBe("可重试的问题");
  sipApi.askAssistant = async () => answer("可重试的问题", "重试完成");
  await askLearningAssistant("可重试的问题");
  expect(assistantMessages().map((m) => m.id)).toEqual(["尚未查看", "可重试的问题", "重试完成"]);
}));

test("修改偏好后原地更新建议，迟到的旧刷新与仅改提醒都不能换掉它", isolated(async () => {
  assistantNextStep.set(step("烹饪"));
  const old = pending<{ nextStep: AssistantNextStep | null }>();
  sipApi.getAssistantNextStep = () => old.done;
  const refresh = refreshAssistantNextStep();
  sipApi.updateAssistantConfig = async input => ({
    ...state(Boolean(input.heartbeatEnabled)), nextStep: step(input.memoryMarkdown ? "天文学" : "提醒回执"),
  });
  expect(await updateAssistantConfig({ memoryMarkdown: "## 关注领域\n- 天文学" })).toBe(true);
  expect(assistantNextStep()?.key).toBe("天文学");
  old.finish({ nextStep: step("烹饪") });
  await refresh;
  await updateAssistantConfig({ quietHoursStart: 0 });
  expect(assistantNextStep()?.key).toBe("天文学");
}));

test("保存偏好的同时换一条，保留新建议", isolated(async () => {
  const started = pending<void>();
  const save = pending<AssistantStatePayload>();
  sipApi.updateAssistantConfig = () => { started.finish(); return save.done; };
  sipApi.actAssistantNextStep = async () => ({ ok: true, nextStep: step("星际尘埃") });
  const writing = updateAssistantConfig({ memoryMarkdown: "## 关注领域\n- 天文学" });
  await started.done;
  await actOnAssistantNextStep(step("黑洞"), "skip");
  save.finish({ ...state(true), nextStep: step("黑洞") });
  await writing;
  expect(assistantNextStep()?.key).toBe("星际尘埃");
}));

test("学习中断保留可读文字，隐藏未完成的转义和工具参数", () => {
  expect(assistantReplyPreview('{"rep')).toBe("");
  expect(assistantReplyPreview('{"reply":"第 1 行\\n第 2 行\\u4e')).toBe("第 1 行\n第 2 行");
  expect(assistantReplyPreview('{"reply":"他说\\"再读\\"","next":')).toBe('他说"再读"');
  expect(assistantReplyPreview('{"answer":"一段话"}')).toBe("一段话");
  expect(assistantReplyPreview("已读到这里。\n[SIP_TOOL] sip_save_url {}")).toBe("已读到这里。\n");
  expect(assistantReplyPreview("没有包装的回答")).toBe("没有包装的回答");
});

const original = {
  kind: "passage" as const, id: "a1", sourceId: "s1", title: "读书笔记", sourceName: "观察", quote: "完成调查的学生中有 62% 用记忆卡。",
};

test("学习中断后两篇文章用同一句问题，点哪条就重试哪条", isolated(async () => {
  const calls: Parameters<typeof sipApi.askAssistant>[0][] = [];
  const resumed = pending<AskReply>();
  sipApi.askAssistant = async data => {
    calls.push(data);
    if (calls.length > 2) return resumed.done;
    assistantStreamText.set("先看分母。");
    throw new Error("网络不稳定");
  };
  const next = { ...original, id: "a2", quote: "受邀者中有 31% 表示用过记忆卡。" };
  await askLearningAssistant("分母是什么？", original);
  const first = assistantMessages()[1]!;
  await askLearningAssistant("分母是什么？", next);
  expect(assistantMessages().length).toBe(4);
  expect(first.content).toBe("先看分母。");
  expect(first.picks?.[0]?.id).toBe("a1");
  const trying = retryAssistantStudy(first.id);
  await retryAssistantStudy(first.id);
  expect(calls.length).toBe(3);
  expect(calls[2]!.study).toEqual(original);
  expect(calls[2]!.studyTurnId).toBeTruthy();
  expect(calls[2]!.studyTurnId).toBe(calls[0]!.studyTurnId);
  expect(calls[2]!.streamKey === calls[0]!.streamKey).toBe(false);
  expect(calls[1]!.studyTurnId === calls[0]!.studyTurnId).toBe(false);
  expect(assistantMessages().at(-1)?.studyQuote).toBe(original.quote);
  resumed.finish(answer("已记下问题", "分母是答卷人。"));
  await trying;
  expect(assistantMessages().some(m => m.id === first.id)).toBe(false);
  expect(assistantMessages().some(m => m.studyQuote === next.quote)).toBe(true);
  await retryAssistantStudy(first.id);
  expect(calls.length).toBe(3);
}));

test("对读同名文章，中断、重试和历史回看都保留各自的原句", isolated(async () => {
  const first = { id: "a1", title: "观察日记", sourceId: "s1", sourceName: "甲", quote: "沿海湿地是候鸟休息和过夜的地方。" };
  const second = { id: "a2", title: "观察日记", sourceId: "s2", sourceName: "乙", quote: "沿海湿地退潮后露出泥滩，岸鸟在浅水里觅食。" };
  const study = { kind: "pair" as const, first, second };
  const displayed = "1. " + first.quote + "\n2. " + second.quote;
  const calls: Parameters<typeof sipApi.askAssistant>[0][] = [];
  const saved = pending<AskReply>();
  sipApi.askAssistant = async data => {
    calls.push(data);
    if (calls.length > 1) return saved.done;
    assistantStreamText.set("第二段补充了退潮时的观察。");
    throw new Error("连接中断");
  };
  await askLearningAssistant("第二段补充了什么？", study);
  const interrupted = assistantMessages()[1]!;
  expect(assistantMessages()[0]?.studyQuote).toBe(displayed);
  expect(interrupted.picks?.map(p => [p.id, p.startQuote])).toEqual([
    [first.id, first.quote], [second.id, second.quote],
  ]);
  const attempt = retryAssistantStudy(interrupted.id);
  expect(assistantMessages().at(-1)?.studyQuote).toBe(displayed);
  expect(calls[1]?.studyTurnId).toBe(calls[0]?.studyTurnId);
  expect(calls[1]?.study).toEqual(study);
  const reply = answer("第二段补充了什么？", "第一段谈过夜，第二段补上了觅食时机。");
  reply.message.picks = interrupted.picks;
  saved.finish(reply);
  await attempt;
  expect(assistantMessages().length).toBe(2);
  expect(assistantMessages()[0]?.studyQuote).toBe(displayed);
  const history = [
    { ...msg("saved-q", "user"), createdAt: reply.message.createdAt + 1 },
    { ...reply.message, id: "saved-a", createdAt: reply.message.createdAt + 2 },
  ];
  sipApi.getAssistantState = async () => ({ ...state(false), messages: history });
  await loadAssistantState();
  expect(assistantMessages().find(m => m.id === "saved-q")?.studyQuote).toBe(displayed);
  expect(assistantMessages().at(-1)?.picks?.[1]?.startQuote).toBe(second.quote);
}));

test("学习中断后再次失败仍保留片段，迟到的完整历史替换临时消息", isolated(async () => {
  const incoming = pending<AskReply>();
  let calls = 0;
  sipApi.askAssistant = async () => {
    if (++calls === 1) return incoming.done;
    throw new Error("暂时离线");
  };
  const asking = askLearningAssistant("能再举个例子吗？", original);
  assistantStreamText.set("可以先从这份调查说起。");
  stopLearningAssistant();
  const stopped = assistantMessages()[1]!;
  expect(stopped.interruption?.reason).toBe("stopped");
  await retryAssistantStudy(stopped.id);
  const newer = assistantMessages()[1]!;
  expect(newer.content).toBe("可以先从这份调查说起。");
  expect(newer.interruption?.reason).toBe("failed");
  expect(newer.studyTurnId).toBe(stopped.studyTurnId);
  incoming.finish(answer("迟到的问", "迟到的答"));
  await asking;
  expect(assistantMessages().length).toBe(2);
  const suffix = "-study-" + stopped.studyTurnId + ":saved";
  const full = [msg("u" + suffix, "user"), msg("a" + suffix)];
  sipApi.getAssistantState = async () => ({ ...state(false), messages: full });
  await loadAssistantState();
  expect(assistantMessages().map(m => m.id)).toEqual(full.map(m => m.id));
  await retryAssistantStudy(newer.id);
  expect(calls).toBe(2);
}));

test("学习中断恢复不会重放普通对话，清空后旧入口失效", isolated(async () => {
  let calls = 0;
  sipApi.askAssistant = async () => { ++calls; throw new Error("暂时离线"); };
  sipApi.clearAssistantChat = async () => ({ ok: true, messages: [] });
  await askLearningAssistant("帮我订阅这个来源");
  await retryAssistantStudy(assistantMessages()[1]!.id);
  expect(calls).toBe(1);
  await askLearningAssistant("主动复述", { kind: "practice" });
  const old = assistantMessages().at(-1)!;
  await clearLearningAssistant();
  await retryAssistantStudy(old.id);
  expect(calls).toBe(2);
  expect(assistantMessages()).toEqual([]);
}));

test("回复前已动笔，清空输入框也不再展示迟到的预测", isolated(async () => {
  expect(await saveAssistantPredictions(true)).toBe(true);
  const late = pending<AskReply>();
  sipApi.askAssistant = () => late.done;
  const asking = askLearningAssistant("为什么要看对照组？");
  dismissAssistantPrediction();
  late.finish({ ...answer("为什么要看对照组？", "排除共同因素。"), prediction: "该怎样排除年龄差异？" });
  await asking;
  expect(assistantMessages().at(-1)?.content).toBe("排除共同因素。");
  expect(assistantPrediction()).toBe("");
}));
