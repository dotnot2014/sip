/**
 * [INPUT]: Sip API 提供助理对话、配置与下一步。appStore 提供导航与流式读取。
 * [OUTPUT]: 修改历史前等待已提交的图片消息。传递被点开的记忆来源和纠错基线。按会话隔离快照、卡片与生图回执。学习回顾和主动提醒开关独立。开始输入时取消自动提醒和迟到回执。主动消息沿用界面语言。输入、放弃与历史修改废弃本轮预测。提问保留可见引文和作答。对读在等待、重试和回看时保持两段顺序。出处区分文章、划线和词条。历史消息从相邻短答恢复原句。问答携带界面语言。导读和练习使用当前模型与流式显示。限时选读与观点对照直接走本地选编。文章反馈携带展示的原句。写入阅读偏好后直接采用重排结果。隔离对话、配置、记忆和建议的回执。停止或断线保留已读片段。原句和作答重试沿用学习轮次。清空和回退废弃旧结果。切换助理关闭弹窗后生成本机接班问候与话题按钮（临时展示、原地替换、发送或清空时自动收起）。
 * [POS]: 供助理页面、侧栏和设置弹窗共享。定时心跳独立于主动问答。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Picker, signal, Storage } from "nsh";
import { bumpSettingsWriteEpoch, sipApi } from "../api/client";
import type {
  AssistantConfig,
  AssistantMemoryFiles,
  AssistantMessage,
  AssistantNextStep,
  AssistantStudy,
  AssistantPersonaOverride,
  AssistantPreset,
  AssistantStatePayload,
  AssistantSessions,
} from "../types";
import {
  ASSISTANT_PRESETS,
  ASSISTANT_TEMPLATES,
  resolveActivePersonaDisplay,
} from "../utils/assistantPersonas";
import {
  activeArticle,
  activeChatModel,
  activeChatProviderId,
  activeChannel,
  activeEpisodeDetail,
  highlights,
  selectedArticleId,
  bootstrapApp,
  loadHighlights,
  notify,
  selectChannel,
  reloadSettings,
  startAiStreamPoll,
  unifiedSettings,
} from "./appStore";
import { assistantReplyPreview } from "../utils/assistantNextStep";
import {
  createAssistantHandoverGreeting,
  type AssistantHandoverGreeting,
} from "../utils/assistantHandover";
import { hydrateSipUiStates } from "./sipUiState";
import { resolvedUiLocale, t } from "../utils/i18n";
import { books, reloadBooks } from "./bookStore";
import {
  createThreadLedger,
  markLiveWrite,
  markResetFence,
  reconcileThreadSnapshot,
  sendKeyOf,
} from "../utils/threadLedger";

const DEFAULT_CONFIG: AssistantConfig = {
  onboarded: false,
  activePersonaId: "shiba-editor",
  personas: {},
  heartbeatEnabled: true,
  learningHistoryEnabled: true,
  quietHoursStart: 22,
  quietHoursEnd: 8,
  dailyProactiveCap: 2,
  unreadProactiveStreak: 0,
  lastHeartbeatAt: 0,
  lastDailyPickDate: "",
  lastDailyLogDate: "",
  lastWeeklySummaryWeek: "",
  proactiveCountDate: "",
  proactiveCountToday: 0,
};

export const assistantConfig = signal<AssistantConfig>(DEFAULT_CONFIG);
export const assistantPresets = signal<readonly AssistantPreset[]>(ASSISTANT_PRESETS);
export const assistantTemplates = signal<readonly AssistantPreset[]>(ASSISTANT_TEMPLATES);
export const assistantSessionModelOverride = signal<{
  personaId: string;
  providerId: string;
  model: string;
} | null>(null);
// 聊天视图专用。原句保存在短答的出处卡里，不拼进问题。
type AssistantIntent = "five" | "compare" | AssistantStudy;
interface InterruptedTurn {
  userId: string;
  question: string;
  language: string;
  intent?: AssistantIntent;
  reason: "stopped" | "failed";
  detail?: string;
}
export type AssistantChatRow = AssistantMessage & {
  sendKey?: string;
  studyQuote?: string;
  studyTurnId?: string;
  interruption?: InterruptedTurn;
};
export const assistantMessages = signal<AssistantChatRow[]>([]);
export const assistantUnreadCount = signal(0);
export const assistantLoaded = signal(false);
export const assistantBusy = signal(false);
export const assistantStreamText = signal("");
export const assistantStreamMessageId = signal("");
export const assistantStatusText = signal("");
export const assistantHeartbeatBusy = signal(false);
let assistantWriting = false;
export const assistantProfileRefreshing = signal(false);
export const assistantAvatarPicking = signal(false);
export const assistantMemoryFiles = signal<AssistantMemoryFiles | null>(null);
export const assistantPersonaModalOpen = signal(false);
export const assistantMemoryTarget = signal<import("../types").AssistantMemorySource | null>(null);
export const assistantMemoryModalOpen = signal(false);
export const assistantNextStep = signal<AssistantNextStep | null>(null);
export const assistantNextStepBusy = signal(false);
export const assistantHandoverGreeting = signal<AssistantHandoverGreeting | null>(null);

export function dismissAssistantHandover(): void {
  if (assistantHandoverGreeting() !== null) {
    assistantHandoverGreeting.set(null);
  }
}

export function triggerAssistantHandover(opts?: {
  previousPersonaName?: string;
  previousPersonaId?: string;
}): void {
  const persona = activeAssistantPersona();
  const messages = assistantMessages();
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const art = activeArticle();
  const ep = activeEpisodeDetail();
  const readingBooks = books()
    .filter((b) => (b.status === "reading" || b.progressFraction > 0) && b.status !== "finished")
    .sort((a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0));
  const greeting = createAssistantHandoverGreeting({
    personaId: persona.id,
    templateId: persona.templateId,
    personaName: persona.name,
    personaTag: persona.tag,
    previousPersonaName: opts?.previousPersonaName,
    hasHistory: messages.length > 0,
    lastUserSnippet: lastUser?.content?.trim().slice(0, 60) || undefined,
    nextStep: assistantNextStep(),
    activeArticleTitle: art ? (art.titleZh?.trim() || art.title?.trim() || undefined) : undefined,
    activeEpisodeTitle: ep?.episode?.title?.trim() || undefined,
    readingBookTitle: readingBooks[0]?.title?.trim() || undefined,
    hasHighlights: highlights().length > 0,
    locale: resolvedUiLocale(),
  });
  assistantHandoverGreeting.set(greeting);
}

export const activeAssistantPersona = computed(() =>
  resolveActivePersonaDisplay(assistantConfig())
);

export const resolvedAssistantModel = computed<{
  providerId: string;
  model: string;
  source: "session" | "persona" | "global";
}>(() => {
  const persona = activeAssistantPersona();
  const sess = assistantSessionModelOverride();
  if (sess && sess.personaId === persona.id && sess.providerId) {
    return { providerId: sess.providerId, model: sess.model, source: "session" };
  }
  if (persona.providerId) {
    return { providerId: persona.providerId, model: persona.model || "", source: "persona" };
  }
  return {
    providerId: activeChatProviderId() || "",
    model: activeChatModel() || "",
    source: "global",
  };
});

export function setAssistantSessionModel(providerId: string, model: string): void {
  const pid = providerId.trim();
  if (!pid) {
    assistantSessionModelOverride.set(null);
    return;
  }
  assistantSessionModelOverride.set({
    personaId: activeAssistantPersona().id,
    providerId: pid,
    model: model.trim(),
  });
}

/** Sidebar display label: plain "学习助理" before onboarding, then the persona's name. */
export const assistantSidebarLabel = computed(() => {
  const cfg = assistantConfig();
  return cfg.onboarded ? activeAssistantPersona().name : "学习助理";
});

// -- 输入框只保存显示偏好。预测随本轮失效，永不写进会话。 --
const predictionKey = "sip.assistant.predictions";
const predictionEnabled = signal(false);
export const assistantPredictionsEnabled = () => predictionEnabled();
const prediction = signal<{ id: string; text: string; persona: string; language: string } | null>(null);
const hideStarter = signal(false);
const preferenceReady = Storage.getItem(predictionKey).then(value => {
  predictionEnabled.set(value !== "off");
}).catch(() => {});

export async function saveAssistantPredictions(enabled: boolean) {
  await preferenceReady;
  try {
    await Storage.setItem(predictionKey, enabled ? "on" : "off");
    predictionEnabled.set(enabled);
    dismissAssistantPrediction();
    if (enabled) hideStarter.set(false);
    return true;
  } catch {
    notify(t("assistantPreferences.predictionError"), "error");
    return false;
  }
}

export function dismissAssistantPrediction() {
  if (activeTurn) activeTurn.predict = false;
  prediction.set(null);
  hideStarter.set(true);
}

export const assistantPrediction = computed(() => {
  if (!predictionEnabled() || assistantBusy() || assistantHeartbeatBusy()) return "";
  const last = assistantMessages().at(-1);
  if (!last) return hideStarter() ? "" : t("assistant.placeholder");
  const next = prediction();
  return next && next.id === last.id && next.persona === activeAssistantPersona().id
    && next.language === resolvedUiLocale() ? next.text : "";
});

interface AssistantTurn {
  predict: boolean;
  key: string;
  assistantMessageId: string;
  user: AssistantChatRow;
  intent?: AssistantIntent;
  language: string;
  previousText?: string;
  stopPoll?: () => void;
}

let activeTurn: AssistantTurn | undefined;
let assistantLedger = createThreadLedger();
export const assistantSessions = signal<AssistantSessions>({ active: "main", others: [] });
export const assistantSessionId = () => assistantSessions().active;
export const switchingSession = signal(false);
const pendingAppends = new Set<Promise<boolean>>();

function acceptSession(index: AssistantSessions) {
  if (index.active !== assistantSessionId()) {
    assistantLedger = createThreadLedger();
    assistantSessionModelOverride.set(null);
    setMessages([]);
  }
  assistantSessions.set(index);
}
let turnSequence = 0;
let historyRevision = 0;
let historyEdit: Promise<boolean> | undefined;
let configRevision = 0;
let configWrites = 0;
let configQueue: Promise<unknown> = Promise.resolve();
let memoryRevision = 0;
let memoryReadRevision = 0;
let nextStepRevision = 0;
let stateLoad: Promise<void> | undefined;
let markSeenPending = false;
let heartbeat: { force: boolean } | undefined;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let initialHeartbeatTimer: ReturnType<typeof setTimeout> | null = null;

function setMessages(messages: AssistantChatRow[]) {
  // 落盘和停止碰巧同时发生时，完整历史替换临时的提问与片段。
  const saved = new Set<string>();
  for (const m of messages) {
    const match = /^a-study-([^:]+):/.exec(m.id);
    if (match) saved.add(match[1]!);
  }
  if (saved.size) messages = messages.filter(m => !m.studyTurnId || !saved.has(m.studyTurnId));
  assistantMessages.set(messages.map((row, i) => {
    if (row.role !== "user" || row.studyQuote) return row;
    const answer = messages[i + 1];
    const quote = answer?.role === "assistant"
      ? studyQuote(answer.picks?.filter(card => card.actionKind === "study_source").map(card => card.startQuote))
      : undefined;
    return quote ? { ...row, studyQuote: quote } : row;
  }));
  assistantUnreadCount.set(messages.filter((m) => m.role === "assistant" && m.unread).length);
}

function reconcileMessages(
  incoming: AssistantMessage[],
  requestedAt: number,
  opts?: { replacing?: string; replacementUserId?: string }
) {
  const reconciled = reconcileThreadSnapshot<AssistantChatRow>(
    assistantMessages(),
    incoming as AssistantChatRow[],
    requestedAt,
    assistantLedger,
    {
      activeLocalIds: activeTurn ? new Set([activeTurn.user.id]) : undefined,
      replaceOptimisticId: opts?.replacing,
      replacementUserId: opts?.replacementUserId,
      mergeOnly: true,
    }
  );
  setMessages(reconciled);
}

function mergeMessages(incoming: AssistantMessage[], replacing?: string, requestedAt?: number) {
  const previous = assistantMessages();
  const replacementUserId = replacing
    ? findReplacementUserId(previous, incoming, replacing)
    : undefined;
  const now = requestedAt ?? Date.now();
  for (const message of incoming) {
    if (!previous.some((m) => m.id === message.id)) {
      markLiveWrite(assistantLedger, message.id, now);
    }
  }
  reconcileMessages(incoming, now, { replacing, replacementUserId });
}

function findReplacementUserId(
  previous: readonly AssistantChatRow[],
  incoming: readonly AssistantMessage[],
  optimisticId: string
): string | undefined {
  const prevIds = new Set(previous.map((m) => m.id));
  const optimistic = previous.find((m) => m.id === optimisticId);
  for (let i = incoming.length - 1; i >= 0; i--) {
    const row = incoming[i]!;
    if (row.role === "user" && !prevIds.has(row.id)) {
      if (!optimistic || row.content.trim() === optimistic.content.trim()) {
        return row.id;
      }
    }
  }
  return undefined;
}

function setNextStep(step: AssistantNextStep | null) {
  const previous = assistantNextStep();
  if (previous !== step && JSON.stringify(previous) !== JSON.stringify(step)) {
    assistantNextStep.set(step);
  }
}

function cancelHeartbeatReceipt() {
  heartbeat = undefined;
  assistantHeartbeatBusy.set(false);
}

export function setAssistantWriting(writing: boolean) {
  if (assistantWriting === writing) return;
  assistantWriting = writing;
  if (!writing || !heartbeat || heartbeat.force) return;
  cancelHeartbeatReceipt();
  void sipApi.runAssistantHeartbeat({ kind: "pause_auto" }).catch(() => {});
}

function applyMemoryPatch(patch: Partial<AssistantMemoryFiles>) {
  const settings = unifiedSettings();
  if (typeof patch.memoryMarkdown === "string" && settings &&
      settings.sip.aiMemoryMarkdown !== patch.memoryMarkdown) {
    bumpSettingsWriteEpoch();
    unifiedSettings.set({ ...settings, sip: { ...settings.sip, aiMemoryMarkdown: patch.memoryMarkdown } });
  }
  const files = assistantMemoryFiles();
  if (files) assistantMemoryFiles.set({ ...files, ...patch });
}

export async function refreshAssistantNextStep(): Promise<void> {
  if (assistantNextStepBusy()) return;
  const request = ++nextStepRevision;
  try {
    const res = await sipApi.getAssistantNextStep();
    if (request === nextStepRevision) setNextStep(res.nextStep ?? null);
  } catch {
    // 读取失败时保留当前建议，允许重新打开页面再试。
  }
}

export async function actOnAssistantNextStep(
  step: AssistantNextStep,
  action: "open" | "recalled" | "snooze" | "skip" | "more_like" | "not_interested",
  snoozeHours?: number
): Promise<boolean> {
  if (assistantNextStepBusy()) return false;
  const request = ++nextStepRevision;
  assistantNextStepBusy.set(true);
  try {
    const res = await sipApi.actAssistantNextStep({
      key: step.key,
      action,
      targetKind: step.targetKind === "highlight" ? step.revisitKind ?? "highlight" : step.targetKind,
      targetId: step.targetKind === "highlight" ? step.revisitId ?? step.targetId : step.targetId,
      sourceId: step.sourceId,
      title: step.titleZh || step.title,
      ...(step.targetKind === "article" && step.startQuote && (action === "more_like" || action === "not_interested")
        ? { startQuote: step.startQuote } : {}),
      snoozeHours,
    });
    if (!res.ok) return false;
    if (request === nextStepRevision && action !== "more_like") {
      setNextStep(res.nextStep ?? null);
    }
    return true;
  } catch (e) {
    notify(String(e), "error");
    return false;
  } finally {
    assistantNextStepBusy.set(false);
  }
}

export function loadAssistantState(): Promise<void> {
  if (stateLoad) return stateLoad;
  const settings = configRevision;
  const history = historyRevision;
  const step = nextStepRevision;
  const requestedAt = Date.now();
  stateLoad = sipApi.getAssistantState().then((res: AssistantStatePayload) => {
    if (settings === configRevision && configWrites === 0) assistantConfig.set(res.config);
    if (Array.isArray(res.presets) && res.presets.length > 0) assistantPresets.set(res.presets);
    if (Array.isArray(res.templates) && res.templates.length > 0) assistantTemplates.set(res.templates);
    if (history === historyRevision && !historyEdit && Array.isArray(res.messages)) {
      if (res.sessions) acceptSession(res.sessions);
      reconcileMessages(res.messages, requestedAt);
    }
    void hydrateSipUiStates("assistant", assistantSessionId());
    if (step === nextStepRevision && !assistantNextStepBusy() && res.nextStep !== undefined) {
      setNextStep(res.nextStep);
    }
    assistantLoaded.set(true);
  }).catch(() => {
    // 启动或早期测试环境未就绪时保留当前可见状态。
  }).finally(() => {
    stateLoad = undefined;
  });
  return stateLoad;
}

export async function markAssistantSeen(): Promise<void> {
  const unread = new Set(assistantMessages().filter((m) => m.unread).map((m) => m.id));
  if (markSeenPending || unread.size === 0 || historyEdit) return;
  const history = historyRevision;
  markSeenPending = true;
  let accepted = false;
  try {
    const res = await sipApi.markAssistantSeen();
    if (res.ok && history === historyRevision) {
      accepted = true;
      setMessages(assistantMessages().map((m) => unread.has(m.id) && m.unread ? { ...m, unread: false } : m));
    }
  } catch {
    // 保留未读标记。再次打开助理时重试。
  } finally {
    markSeenPending = false;
  }
  if (accepted && activeChannel().mode === "assistant" && assistantUnreadCount() > 0) {
    void markAssistantSeen();
  }
}

export async function openLearningAssistant(): Promise<void> {
  const loaded = assistantLoaded() ? refreshAssistantNextStep() : loadAssistantState();
  await selectChannel({ mode: "assistant", label: assistantSidebarLabel() });
  await loaded;
  if (activeChannel().mode === "assistant") void markAssistantSeen();
}

export async function updateAssistantConfig(payload: {
  onboarded?: boolean;
  activePersonaId?: string;
  personaOverride?: { id?: string } & AssistantPersonaOverride;
  createPersona?: {
    templateId?: string;
    name?: string;
    avatar?: string;
    tag?: string;
    customPrompt?: string;
    replyLength?: AssistantPersonaOverride["replyLength"];
    styleTraits?: AssistantPersonaOverride["styleTraits"];
    providerId?: string;
    model?: string;
    activate?: boolean;
  };
  deletePersonaId?: string;
  heartbeatEnabled?: boolean;
  learningHistoryEnabled?: boolean;
  crossSessionEnabled?: boolean;
  expectedMemoryMarkdown?: string;
  quietHoursStart?: number;
  quietHoursEnd?: number;
  dailyProactiveCap?: number;
  memoryMarkdown?: string;
  heartbeatMarkdown?: string;
  userProfileMarkdown?: string;
}): Promise<boolean> {
  const memory = {
    ...(payload.memoryMarkdown === undefined ? {} : { memoryMarkdown: payload.memoryMarkdown.trim() }),
    ...(payload.heartbeatMarkdown === undefined ? {} : { heartbeatMarkdown: payload.heartbeatMarkdown }),
  };
  const changesMemory = Object.keys(memory).length > 0 || payload.userProfileMarkdown !== undefined;
  ++configRevision;
  if (changesMemory) ++memoryRevision;
  configWrites++;
  cancelHeartbeatReceipt();
  const write = configQueue.then(async () => {
    try {
      const stepBeforeSave = nextStepRevision;
      const res = await sipApi.updateAssistantConfig(payload);
      ++configRevision;
      assistantConfig.set(res.config);
      if (changesMemory) {
        ++memoryRevision;
        applyMemoryPatch(memory);
        // 保存已带回重排结果。按用户最后一次操作为准，不重置刚做完的题。
        if (payload.memoryMarkdown !== undefined && res.nextStep !== undefined &&
            stepBeforeSave === nextStepRevision && !assistantNextStepBusy()) {
          ++nextStepRevision;
          setNextStep(res.nextStep);
        }
        if (payload.userProfileMarkdown !== undefined && assistantMemoryFiles()) {
          void loadAssistantMemoryFiles();
        }
      }
      return true;
    } catch (e) {
      notify(t("assistant.configFailed", { error: String(e) }), "error");
      return false;
    } finally {
      configWrites--;
    }
  });
  configQueue = write;
  return write;
}

export async function switchAssistantPersona(personaId: string): Promise<boolean> {
  assistantSessionModelOverride.set(null);
  const ok = await updateAssistantConfig({
    activePersonaId: personaId,
    onboarded: true,
  });
  if (ok) {
    notify(t("assistant.partnerOnDuty", { name: activeAssistantPersona().name }));
  }
  return ok;
}

export async function createCustomAssistantPersona(payload: {
  templateId?: string;
  name?: string;
  avatar?: string;
  tag?: string;
  customPrompt?: string;
  replyLength?: AssistantPersonaOverride["replyLength"];
  styleTraits?: AssistantPersonaOverride["styleTraits"];
  providerId?: string;
  model?: string;
}): Promise<boolean> {
  assistantSessionModelOverride.set(null);
  const ok = await updateAssistantConfig({
    createPersona: { ...payload, activate: true },
  });
  if (ok) {
    notify(t("assistant.partnerCreated", { name: activeAssistantPersona().name }));
  }
  return ok;
}

export async function deleteCustomAssistantPersona(id: string): Promise<boolean> {
  assistantSessionModelOverride.set(null);
  const ok = await updateAssistantConfig({ deletePersonaId: id });
  if (ok) {
    notify(t("assistant.partnerDeleted"));
  }
  return ok;
}

function clearTurn(turn: AssistantTurn) {
  turn.stopPoll?.();
  if (activeTurn !== turn) return;
  activeTurn = undefined;
  assistantStreamText.set("");
  assistantStreamMessageId.set("");
  assistantStatusText.set("");
  assistantBusy.set(false);
}

function studySources(intent?: AssistantIntent) {
  if (typeof intent !== "object") return [];
  if (intent.kind === "practice") return intent.material ? [intent.material] : [];
  const passages = intent.kind === "pair" ? [intent.first, intent.second] : [intent];
  return passages.map(passage => ({ ...passage, kind: "article" as const }));
}

// 提问与出处共用原文顺序。序号仅用于展示，回跳、重试和前后文仍用完整原句。
function studyQuote(quotes?: (string | null | undefined)[]) {
  const present = quotes?.filter((text): text is string => !!text?.trim());
  if (!present || present.length < 2) return present?.[0];
  return present.map((text, index) => String(index + 1) + ". " + text).join("\n");
}

function keepInterruptedTurn(turn: AssistantTurn, reason: InterruptedTurn["reason"], detail?: string) {
  const persona = activeAssistantPersona();
  const { intent, language, user } = turn;
  if (!assistantMessages().some(m => m.id === user.id)) return;
  const row: AssistantChatRow = {
    id: "a-err-" + turn.key, role: "assistant", createdAt: Date.now(), kind: "chat",
    content: assistantStreamText().trim() || turn.previousText || "",
    personaId: persona.id, personaName: persona.name, personaAvatar: persona.avatar,
    studyTurnId: user.studyTurnId,
    interruption: { userId: user.id, question: user.content, intent, language, reason, detail },
  };
  markLiveWrite(assistantLedger, row.id, row.createdAt);
  const sources = studySources(intent);
  if (sources.length) {
    row.picks = sources.map(source => ({
      kind: source.kind, id: source.id, title: source.title, sourceName: source.sourceName,
      sourceId: source.sourceId, startQuote: source.quote, actionKind: "study_source",
      summary: "", publishedTs: 0, progress: 0, reasonTag: "", reasonDetail: "", isExternal: false,
    }));
  }
  setMessages([...assistantMessages(), row]);
}

function stopActiveTurn() {
  const turn = activeTurn;
  if (!turn) return;
  keepInterruptedTurn(turn, "stopped");
  clearTurn(turn);
  void sipApi.cancelAiJob({ requestId: turn.key }).catch(() => {});
}

// 普通问答能执行工具，保留问题供读者重新编辑。学习动作只重发选中的那一轮。
export async function retryAssistantStudy(id: string): Promise<void> {
  const row = assistantMessages().find(m => m.id === id);
  const request = row?.interruption;
  if (!request?.intent || historyEdit || activeTurn) return;
  await sendAssistantTurn(request.question, request.intent, row);
}

export async function askLearningAssistant(question: string, intent?: AssistantIntent): Promise<void> {
  const q = question.trim();
  if (!q || activeTurn || switchingSession()) return;
  const last = assistantMessages().at(-1);
  const sameChat = !intent && !last?.interruption?.intent && last?.interruption?.question === q;
  await sendAssistantTurn(q, intent, sameChat ? last : undefined);
}

async function sendAssistantTurn(q: string, intent?: AssistantIntent, previous?: AssistantChatRow) {
  dismissAssistantHandover();
  cancelHeartbeatReceipt();
  const now = Date.now();
  const id = `${now}-${++turnSequence}`;
  const studyTurnId = typeof intent === "object"
    ? previous?.studyTurnId || id + "-" + Math.random().toString(36).slice(2, 10)
    : undefined;
  prediction.set(null);
  const assistantMessageId = `a-${id}`;
  const turn: AssistantTurn = {
    predict: intent !== "five" && intent !== "compare" && !(typeof intent === "object" && intent.kind === "practice"),
    intent, language: previous?.interruption?.language ?? resolvedUiLocale(),
    previousText: previous?.content,
    key: `assistant:${id}`,
    assistantMessageId,
    user: {
      id: `u-tmp-${id}`, sendKey: `u-tmp-${id}`, role: "user", content: q, createdAt: now, kind: "chat",
      studyTurnId,
      studyQuote: studyQuote(studySources(intent).map(source => source.quote)),
    },
  };
  ++historyRevision;
  markLiveWrite(assistantLedger, turn.user.id, now);
  activeTurn = turn;
  assistantBusy.set(true);
  assistantStreamText.set("");
  assistantStreamMessageId.set(assistantMessageId);
  assistantStatusText.set("");
  const rows = assistantMessages().filter(m => m.id !== previous?.id && m.id !== previous?.interruption?.userId);
  setMessages([...rows, turn.user]);

  try {
    if (historyEdit) await historyEdit;
    if (activeTurn !== turn) return;
    const memory = memoryRevision;
    const persona = activeAssistantPersona();
    const offline = intent === "five" || intent === "compare";
    if (!offline) turn.stopPoll = startAiStreamPoll(turn.key, (text) => {
      if (activeTurn === turn) assistantStreamText.set(assistantReplyPreview(text));
    }, (status) => {
      if (activeTurn === turn) assistantStatusText.set(status);
    });

    const res = await sipApi.askAssistant({
      question: q,
      language: turn.language,
      clientMessageId: turn.assistantMessageId,
      ...(offline ? (intent === "five" ? { quickRead: true } : { compareRead: true }) : {
        study: intent, studyTurnId,
        composerPrediction: turn.predict && predictionEnabled(),
        providerId: resolvedAssistantModel().providerId || undefined,
        model: resolvedAssistantModel().model || undefined,
      }),
      streamKey: turn.key,
      personaId: persona.id,
    });
    if (activeTurn !== turn) return;
    ++historyRevision;
    mergeMessages(res.messages, turn.user.id, Date.now());
    const text = res.prediction?.trim();
    if (turn.predict && predictionEnabled() && text && res.message?.id === assistantMessages().at(-1)?.id
      && !res.message.toolCalls?.some(call => !call.ok) && res.message.content.trim()
      && !assistantMessages().slice(-16).some(row => row.content.trim() === text)) {
      prediction.set({ id: res.message.id, text, persona: persona.id, language: turn.language });
    }
    if (memory === memoryRevision) {
      ++memoryRevision;
      applyMemoryPatch({
        memoryMarkdown: res.memoryMarkdown,
        heartbeatMarkdown: res.heartbeatMarkdown,
        ...(res.userProfileMarkdown === undefined ? {} : { userProfileMarkdown: res.userProfileMarkdown }),
      });
    }
    if (res.effects) {
      // 工具已在原生端保存设置，读取其结果即可。
      if (res.effects.settingsPatch) void reloadSettings();
      if (res.effects.refreshSubscriptions) void bootstrapApp();
      if (res.effects.refreshBooks) void reloadBooks();
      if (res.effects.refreshHighlights) void loadHighlights();
    }
    if (res.message?.memoryDiff) notify(res.message.memoryDiff);
  } catch (e) {
    if (activeTurn !== turn) return;
    keepInterruptedTurn(turn, "failed", e instanceof Error ? e.message : String(e));
  } finally {
    clearTurn(turn);
  }
}

export function stopLearningAssistant(): void {
  stopActiveTurn();
}

function changeHistory(write: () => Promise<{ ok: boolean; messages: AssistantMessage[]; sessions?: AssistantSessions }>, errorLabel: string) {
  if (historyEdit) return historyEdit;
  ++historyRevision;
  dismissAssistantHandover();
  dismissAssistantPrediction();
  stopActiveTurn();
  cancelHeartbeatReceipt();
  historyEdit = (async () => {
    try {
      if (pendingAppends.size) await Promise.allSettled([...pendingAppends]);
      const res = await write();
      if (!res.ok) throw new Error("历史记录未写入");
      if (res.sessions) {
        ++historyRevision;
        acceptSession(res.sessions);
        void hydrateSipUiStates("assistant", assistantSessionId());
      }
      // 新问题等待这次操作后发送。旧对话清除时，保留新问题的气泡。
      const pending = activeTurn?.user;
      const keptIds = new Set(res.messages.map((m) => m.id));
      const removedKeys: string[] = [];
      for (const old of assistantMessages()) {
        if (!keptIds.has(old.id) && old.id !== pending?.id) {
          removedKeys.push(old.id, sendKeyOf(old));
        }
      }
      const fenceAt = Date.now();
      markResetFence(assistantLedger, removedKeys, fenceAt);
      for (const m of res.messages) {
        markLiveWrite(assistantLedger, m.id, fenceAt);
      }
      if (pending) markLiveWrite(assistantLedger, pending.id, fenceAt);
      setMessages(pending ? [...res.messages, pending] : res.messages);
      if (!pending && !res.messages.length) hideStarter.set(false);
      return true;
    } catch (e) {
      notify(`${errorLabel}：${String(e)}`, "error");
      return false;
    } finally {
      historyEdit = undefined;
    }
  })();
  return historyEdit;
}

export async function switchAssistantSession(target = "") {
  if (historyEdit || activeTurn || pendingAppends.size || switchingSession()) {
    notify(t("assistant.sessionBusy"));
    return false;
  }
  const from = assistantSessionId();
  switchingSession.set(true);
  try {
    return await changeHistory(() => sipApi.switchAssistantSession(from, target), t("assistant.sessionFailed"));
  } finally {
    switchingSession.set(false);
  }
}

type LocalTurn = Parameters<typeof sipApi.appendAssistantTurn>[0];

export async function appendAssistantLocalTurn(payload: LocalTurn): Promise<boolean> {
  const sessionId = payload.sessionId ?? assistantSessionId();
  if (historyEdit) await historyEdit;
  const write = saveLocalTurn(payload, sessionId);
  pendingAppends.add(write);
  try {
    return await write;
  } finally {
    pendingAppends.delete(write);
  }
}

async function saveLocalTurn(payload: LocalTurn, sessionId: string): Promise<boolean> {
  const requestedAt = Date.now();
  try {
    const res = await sipApi.appendAssistantTurn({ ...payload, sessionId });
    if (res?.messages && sessionId === assistantSessionId()) {
      mergeMessages(res.messages, undefined, requestedAt);
    }
    return true;
  } catch (e) {
    notify(String(e), "error");
    return false;
  }
}

export async function clearLearningAssistant(): Promise<void> {
  if (await changeHistory(() => sipApi.clearAssistantChat(), "清空失败")) notify("已清空助理对话");
}

export function rewindLearningAssistant(keepCount: number): Promise<boolean> {
  const persistedCount = assistantMessages().slice(0, keepCount)
    .filter((m) => !m.id.startsWith("u-tmp-") && !m.id.startsWith("a-err-")).length;
  return changeHistory(() => sipApi.rewindAssistantChat(persistedCount), "回溯失败");
}

export async function loadAssistantMemoryFiles(): Promise<AssistantMemoryFiles | null> {
  const request = ++memoryReadRevision;
  const write = memoryRevision;
  const current = () => request === memoryReadRevision && write === memoryRevision;
  try {
    const files = await sipApi.getAssistantMemoryFiles();
    if (!current()) return null;
    assistantMemoryFiles.set(files);
    return files;
  } catch (e) {
    if (current()) notify(`读取记忆文件失败：${String(e)}`, "error");
    return null;
  }
}

export async function refreshAssistantProfile(useAi = true): Promise<string | null> {
  if (assistantProfileRefreshing()) return null;
  assistantProfileRefreshing.set(true);
  const request = ++memoryRevision;
  try {
    const res = await sipApi.refreshAssistantProfile(useAi);
    if (request !== memoryRevision) return null;
    ++memoryRevision;
    applyMemoryPatch({ userProfileMarkdown: res.userProfileMarkdown });
    notify(useAi ? "已根据本机账号与阅读记录生成读者画像" : "已刷新账号与订阅快照");
    return res.userProfileMarkdown;
  } catch (e) {
    if (request === memoryRevision) notify(`更新读者画像失败：${String(e)}`, "error");
    return null;
  } finally {
    assistantProfileRefreshing.set(false);
  }
}

export async function triggerAssistantHeartbeat(opts?: {
  force?: boolean;
  kind?: "auto" | "daily_pick" | "summary";
}): Promise<boolean> {
  if (heartbeat || activeTurn || historyEdit || configWrites > 0) return false;
  const cfg = assistantConfig();
  if (!opts?.force && (!assistantLoaded() || !cfg.onboarded || !cfg.heartbeatEnabled ||
      assistantWriting || assistantMemoryModalOpen() || assistantPersonaModalOpen())) return false;
  const request = { force: Boolean(opts?.force) };
  heartbeat = request;
  if (opts?.force) assistantHeartbeatBusy.set(true);
  try {
    const res = await sipApi.runAssistantHeartbeat({ ...opts, language: resolvedUiLocale() });
    if (heartbeat !== request) return false;
    if (res.spoke && res.message) {
      dismissAssistantHandover();
      ++historyRevision;
      markLiveWrite(assistantLedger, res.message.id, Date.now());
      mergeMessages([res.message], undefined, Date.now());
    }
    if (opts?.force && res.spoke) {
      notify(opts.kind === "summary" ? t("assistant.summaryReady") : t("assistant.picksReady"));
    } else if (opts?.force && res.status === "NO_EVIDENCE") {
      notify(opts.kind === "summary" ? t("assistant.noSummaryEvidence") : t("assistant.noNewPicks"));
    }
    return res.spoke;
  } catch (e) {
    if (heartbeat === request && opts?.force) notify(`运行失败：${String(e)}`, "error");
    return false;
  } finally {
    if (heartbeat === request) cancelHeartbeatReceipt();
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function uploadLocalAssistantAvatarFile(): Promise<string | null> {
  if (assistantAvatarPicking()) return null;
  assistantAvatarPicking.set(true);
  try {
    const picked = await Picker.pickFiles({
      multiple: false,
      maxSize: 8 * 1024 * 1024,
      filters: [{ name: t("assistant.avatarImage"), extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    const item = picked[0];
    if (!item || item.status !== "read" || !item.file) return null;
    const bytes = new Uint8Array(await item.file.arrayBuffer());
    const base64 = bytesToBase64(bytes);
    const uploaded = await sipApi.uploadAssistantAvatar({
      fileName: item.file.name,
      base64,
    });
    return uploaded.fileUrl;
  } catch (e) {
    notify(t("assistant.avatarFailed", { error: String(e) }), "error");
    return null;
  } finally {
    assistantAvatarPicking.set(false);
  }
}

export async function pickLocalAssistantAvatar(personaId?: string): Promise<string | null> {
  const fileUrl = await uploadLocalAssistantAvatarFile();
  if (!fileUrl) return null;
  const targetId = personaId || assistantConfig().activePersonaId;
  if (!await updateAssistantConfig({
    personaOverride: { id: targetId, avatar: fileUrl },
  })) return null;
  notify(t("assistant.avatarChanged"));
  return fileUrl;
}

export async function resetLocalAssistantAvatar(personaId?: string): Promise<boolean> {
  const targetId = personaId || assistantConfig().activePersonaId;
  const ok = await updateAssistantConfig({
    personaOverride: { id: targetId, avatar: "" },
  });
  if (ok) notify(t("assistant.avatarRestored"));
  return ok;
}

export function startAssistantHeartbeatLoop(): () => void {
  if (heartbeatTimer || initialHeartbeatTimer) {
    return () => {};
  }
  // Wait gently after startup so we never contend with first-frame rendering
  initialHeartbeatTimer = setTimeout(() => {
    initialHeartbeatTimer = null;
    void triggerAssistantHeartbeat({ force: false, kind: "auto" });
  }, 15_000);
  heartbeatTimer = setInterval(() => {
    void triggerAssistantHeartbeat({ force: false, kind: "auto" });
  }, 30 * 60 * 1000);
  return () => {
    cancelHeartbeatReceipt();
    if (initialHeartbeatTimer) {
      clearTimeout(initialHeartbeatTimer);
      initialHeartbeatTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };
}
