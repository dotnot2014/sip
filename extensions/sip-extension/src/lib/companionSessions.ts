/**
 * [INPUT]: 伴读面板传入当前网页上下文，后台返回回答和笔记回执。
 * [OUTPUT]: 按网页地址保留草稿、译文卡片与问答。追问时将已带入的译文轮次作为历史上下文。按原问题重试，并用提问时的来源保存。
 * [POS]: 侧栏和网页抽屉共用会话逻辑。页面离开后，回包只更新它原属的会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { connectBgPort, sendBgMessage, type BgStreamPort } from "./storage.ts";
import type { PageAskResponse, PageContext, PageSummaryResponse } from "./types.ts";

export interface CompanionQuestion {
  kind?: "ask" | "translation";
  quote?: string;
  question: string;
  source: { url: string; title: string; kind: "article" | "media" };
  answer?: string;
  error?: string;
  pending: boolean;
  saveState: "idle" | "saving" | "saved";
  saveError?: string;
  engineLabel?: string;
  isCli?: boolean;
  durationMs?: number;
  streaming?: boolean;
  streamStage?: "connecting" | "thinking" | "answering";
  thinking?: string;
  thinkingDone?: boolean;
  thinkStartedAt?: number;
  thinkDurationMs?: number;
  ttftMs?: number;
  cached?: boolean;
  stopped?: boolean;
  lastOptions?: CompanionAskOptions;
}

export interface CompanionAskOptions {
  providerId?: string;
  model?: string;
  effort?: string;
  personaPrompt?: string;
  globalPrompt?: string;
  extraContexts?: Array<{ label: string; quote: string }>;
  images?: Array<{ label: string; dataUrl: string }>;
  includePage?: boolean;
  quote?: string;
}

export interface CompanionSession {
  draft: string;
  questions: CompanionQuestion[];
  summary?: PageSummaryResponse;
  summarySource?: CompanionQuestion["source"];
  summaryPending: boolean;
  summaryError?: string;
  summarySaveState: "idle" | "saving" | "saved";
  summarySaveError?: string;
}

export function companionSourceKey(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    // 保留以片段作为路由的 SPA。普通页内跳转仍属于同一篇。
    if (!/^#!?\//.test(url.hash)) url.hash = "";
    return url.href;
  } catch {
    return rawUrl;
  }
}

export function pageReadingText(page: PageContext): string {
  return page.isVideo && page.transcript ? page.transcript : page.text;
}

export type CompanionStreamTick = (session: CompanionSession, item: CompanionQuestion) => void;

export function createCompanionSessions(
  send = sendBgMessage,
  connect: (name: string) => BgStreamPort | null = connectBgPort,
) {
  const pages = new Map<string, CompanionSession>();
  const activeStreams = new Map<string, { requestId: string; port: BgStreamPort; finish: () => void }>();
  let streamSeq = 0;

  function forPage(url: string): CompanionSession {
    const key = companionSourceKey(url);
    let session = pages.get(key);
    if (!session) {
      session = {
        draft: "",
        questions: [],
        summaryPending: false,
        summarySaveState: "idle",
      };
      pages.set(key, session);
    }
    return session;
  }

  function stop(url: string): boolean {
    const key = companionSourceKey(url);
    const active = activeStreams.get(key);
    if (!active) return false;
    activeStreams.delete(key);
    try {
      active.port.postMessage({ type: "STOP", requestId: active.requestId });
    } catch {
      // ignore if port already closed
    }
    try {
      active.port.disconnect();
    } catch {
      // ignore
    }
    active.finish();
    return true;
  }

  async function ask(
    page: PageContext,
    question: string,
    changed: (session: CompanionSession) => void,
    retry?: CompanionQuestion,
    options?: CompanionAskOptions,
    onStreamTick?: CompanionStreamTick,
  ): Promise<void> {
    const key = companionSourceKey(page.url);
    const session = forPage(page.url);
    const q = question.trim();
    const effectiveOpts = options ?? retry?.lastOptions;
    const pageText = effectiveOpts?.includePage === false ? "" : pageReadingText(page);
    const hasExtra = Boolean(effectiveOpts?.extraContexts?.length);
    if (!q || (!pageText.trim() && !hasExtra) || session.questions.some((item) => item.pending)) return;
    if (retry && (!session.questions.includes(retry) || retry.answer || !retry.error)) return;
    const item: CompanionQuestion = retry ?? {
      question: q,
      ...(effectiveOpts?.quote?.trim() ? { quote: effectiveOpts.quote.trim() } : {}),
      source: { url: page.url, title: page.title, kind: page.isVideo ? "media" : "article" },
      pending: false,
      saveState: "idle",
      lastOptions: effectiveOpts,
    };
    if (!retry) {
      session.questions.push(item);
      if (session.draft.trim() === q) session.draft = "";
    } else if (effectiveOpts) {
      item.lastOptions = effectiveOpts;
    }
    const history: Array<{ role: "user" | "assistant"; content: string }> = [];
    for (const past of session.questions) {
      if (past === item) break;
      if (past.answer) {
        const userText = past.kind === "translation" && past.quote
          ? `请翻译这段内容：\n${past.quote}`
          : past.question;
        history.push({ role: "user", content: userText }, { role: "assistant", content: past.answer });
      }
    }
    const requestPayload: Record<string, unknown> = {
      title: item.source.title,
      url: item.source.url,
      text: pageText,
      question: item.question,
      history: history.slice(-6),
      ...(effectiveOpts?.providerId ? { providerId: effectiveOpts.providerId } : {}),
      ...(effectiveOpts?.model ? { model: effectiveOpts.model } : {}),
      ...(effectiveOpts?.effort ? { effort: effectiveOpts.effort } : {}),
      ...(effectiveOpts?.personaPrompt ? { personaPrompt: effectiveOpts.personaPrompt } : {}),
      ...(effectiveOpts?.globalPrompt ? { globalPrompt: effectiveOpts.globalPrompt } : {}),
      ...(effectiveOpts?.extraContexts?.length ? { extraContexts: effectiveOpts.extraContexts } : {}),
      ...(effectiveOpts?.images?.length ? { images: effectiveOpts.images } : {}),
    };

    const startedAt = Date.now();
    item.pending = true;
    item.streaming = true;
    item.streamStage = "connecting";
    item.stopped = false;
    item.error = undefined;
    item.ttftMs = undefined;
    item.thinkStartedAt = undefined;
    item.thinkDurationMs = undefined;
    item.thinkingDone = false;
    item.thinking = undefined;
    if (!retry) item.answer = "";
    changed(session);

    const port = connect("sip-ai-stream");
    if (port) {
      const requestId = `stream-${++streamSeq}-${startedAt}`;
      await new Promise<void>((resolve) => {
        let settled = false;
        const finishAborted = () => {
          if (settled) return;
          settled = true;
          activeStreams.delete(key);
          item.pending = false;
          item.streaming = false;
          item.stopped = true;
          if (item.thinkStartedAt && !item.thinkingDone) {
            item.thinkDurationMs = Math.max(100, Date.now() - item.thinkStartedAt);
            item.thinkingDone = true;
          }
          if (!item.answer?.trim()) item.answer = undefined;
          changed(session);
          resolve();
        };
        const finalize = () => {
          if (settled) return;
          settled = true;
          activeStreams.delete(key);
          try {
            port.disconnect();
          } catch {
            // ignore
          }
          item.pending = false;
          item.streaming = false;
          if (item.thinkStartedAt && !item.thinkingDone) {
            item.thinkDurationMs = Math.max(100, Date.now() - item.thinkStartedAt);
            item.thinkingDone = true;
          }
          changed(session);
          resolve();
        };

        activeStreams.set(key, { requestId, port, finish: finishAborted });

        port.onMessage.addListener((raw) => {
          if (settled) return;
          const msg = (raw ?? {}) as Record<string, unknown>;
          if (msg.requestId !== requestId) return;
          const type = String(msg.type || "");
          if (type === "META") {
            if (typeof msg.engineLabel === "string") item.engineLabel = msg.engineLabel;
            if (typeof msg.isCli === "boolean") item.isCli = msg.isCli;
            onStreamTick?.(session, item);
          } else if (type === "THINK") {
            const delta = typeof msg.delta === "string" ? msg.delta : "";
            if (!delta) return;
            if (!item.thinkStartedAt) item.thinkStartedAt = Date.now();
            item.streamStage = "thinking";
            item.thinking = (item.thinking ?? "") + delta;
            onStreamTick?.(session, item);
          } else if (type === "DELTA") {
            const delta = typeof msg.delta === "string" ? msg.delta : "";
            if (!delta) return;
            if (item.ttftMs === undefined) {
              item.ttftMs = Math.max(1, Date.now() - startedAt);
            }
            if (item.thinkStartedAt && !item.thinkingDone) {
              item.thinkDurationMs = Math.max(100, Date.now() - item.thinkStartedAt);
              item.thinkingDone = true;
            }
            item.streamStage = "answering";
            item.answer = (item.answer ?? "") + delta;
            onStreamTick?.(session, item);
          } else if (type === "DONE") {
            const finalAns = typeof msg.answer === "string" && msg.answer.trim()
              ? msg.answer
              : (item.answer ?? "");
            item.answer = finalAns.trim() ? finalAns : undefined;
            if (typeof msg.engineLabel === "string") item.engineLabel = msg.engineLabel;
            if (typeof msg.isCli === "boolean") item.isCli = msg.isCli;
            if (typeof msg.cached === "boolean") item.cached = msg.cached;
            if (typeof msg.ttftMs === "number" && msg.ttftMs > 0) item.ttftMs = msg.ttftMs;
            item.durationMs = typeof msg.durationMs === "number" ? msg.durationMs : Date.now() - startedAt;
            if (!item.answer) {
              item.error = "未收到有效回答，请重试";
            }
            finalize();
          } else if (type === "ABORTED") {
            finishAborted();
          } else if (type === "ERROR") {
            const partial = (typeof msg.answer === "string" && msg.answer.trim()) || item.answer?.trim() || "";
            if (partial) item.answer = partial;
            else item.answer = undefined;
            const rawErr = typeof msg.error === "string" ? msg.error : "";
            item.error =
              rawErr === "provider_required"
                ? "未连接 Sip，也尚未配置独立模型。请在扩展设置中一键登录 ChatGPT，或填写 DeepSeek / Gemini API Key。"
                : rawErr || "问答失败，请检查 Sip 连接与模型配置";
            finalize();
          }
        });

        port.onDisconnect.addListener(() => {
          if (settled) return;
          if (item.answer?.trim()) {
            item.stopped = true;
          } else {
            item.error = "连接中断，请重试";
          }
          finalize();
        });

        try {
          port.postMessage({ type: "START", requestId, payload: requestPayload });
        } catch (err) {
          item.error = err instanceof Error ? err.message : "无法建立流式连接";
          finalize();
        }
      });
      return;
    }

    // Fallback for unit-test mocks or runtimes without runtime.connect
    try {
      const result = await send<PageAskResponse>({
        type: "SIP_AI_ASK",
        ...requestPayload,
      });
      if (result?.ok && result.answer?.trim()) {
        item.answer = result.answer;
        item.engineLabel = result.engineLabel;
        item.isCli = result.isCli;
        if (typeof result.ttftMs === "number" && result.ttftMs > 0) item.ttftMs = result.ttftMs;
        if (typeof result.cached === "boolean") item.cached = result.cached;
        item.durationMs = result.durationMs;
      } else {
        item.answer = undefined;
        item.error =
          result?.error === "provider_required"
            ? "未连接 Sip，也尚未配置独立模型。请在扩展设置中一键登录 ChatGPT，或填写 DeepSeek / Gemini API Key。"
            : result?.error || "问答失败，请检查 Sip 连接与模型配置";
      }
    } catch (error) {
      item.answer = undefined;
      item.error = error instanceof Error ? error.message : "问答失败";
    } finally {
      item.pending = false;
      item.streaming = false;
      changed(session);
    }
  }

  async function regenerate(
    page: PageContext,
    item: CompanionQuestion,
    changed: (session: CompanionSession) => void,
    onStreamTick?: CompanionStreamTick,
  ): Promise<void> {
    const session = forPage(page.url);
    if (!session.questions.includes(item) || session.questions.some((q) => q.pending)) return;
    item.answer = undefined;
    item.error = "pending-regenerate";
    item.stopped = false;
    item.saveState = "idle";
    item.saveError = undefined;
    await ask(page, item.question, changed, item, item.lastOptions, onStreamTick);
  }

  async function continueAnswer(
    page: PageContext,
    item: CompanionQuestion,
    changed: (session: CompanionSession) => void,
    onStreamTick?: CompanionStreamTick,
  ): Promise<void> {
    const session = forPage(page.url);
    if (!session.questions.includes(item) || session.questions.some((q) => q.pending) || !item.answer?.trim()) return;
    await ask(
      page,
      "请紧接上面的内容继续输出，不要重复已经写过的部分。",
      changed,
      undefined,
      item.lastOptions,
      onStreamTick,
    );
  }

  async function saveAnswer(item: CompanionQuestion, changed: (session: CompanionSession) => void): Promise<void> {
    const session = forPage(item.source.url);
    if (!session.questions.includes(item) || !item.answer || item.saveState !== "idle") return;
    item.saveState = "saving";
    item.saveError = undefined;
    changed(session);
    try {
      const result = await send<{ ok?: boolean; error?: string }>({
        type: "SIP_HIGHLIGHT_ADD",
        quoteOrig: item.kind === "translation" && item.quote ? item.quote : item.question,
        quoteZh: item.answer,
        sourceKind: item.source.kind,
        sourceTitle: item.source.title,
        sourceUrl: item.source.url,
        color: "amber",
        tags: [item.kind === "translation" ? "双语摘录" : "伴读问答"],
      });
      if (!result?.ok) throw new Error(result?.error || "保存失败，请重试");
      item.saveState = "saved";
    } catch (error) {
      item.saveState = "idle";
      item.saveError = error instanceof Error ? error.message : "保存失败，请重试";
    } finally {
      changed(session);
    }
  }

  async function summarize(
    page: PageContext,
    changed: (session: CompanionSession) => void,
    modelOpts?: { providerId?: string; model?: string; effort?: string },
  ): Promise<void> {
    const session = forPage(page.url);
    if (session.summaryPending || session.summarySaveState === "saving") return;
    session.summaryPending = true;
    session.summaryError = undefined;
    changed(session);
    try {
      const res = await send<PageSummaryResponse>({
        type: "SIP_AI_SUMMARIZE",
        title: page.title,
        url: page.url,
        text: pageReadingText(page),
        kind: page.isVideo ? page.videoPlatform || "video" : "web",
        force: Boolean(session.summary?.ok),
        ...(modelOpts?.providerId ? { providerId: modelOpts.providerId } : {}),
        ...(modelOpts?.model ? { model: modelOpts.model } : {}),
        ...(modelOpts?.effort ? { effort: modelOpts.effort } : {}),
      });
      if (res?.ok) {
        session.summary = res;
        session.summarySource = { url: page.url, title: page.title, kind: page.isVideo ? "media" : "article" };
        session.summarySaveState = "idle";
        session.summarySaveError = undefined;
      } else {
        session.summaryError =
          res?.error === "provider_required"
            ? "未连接 Sip，也尚未配置独立模型。请在扩展设置中一键登录 ChatGPT，或填写 DeepSeek / Gemini API Key。"
            : res?.error || "生成失败，请确认 Sip 已启动且已配置 AI 模型";
      }
    } catch (error) {
      session.summaryError = error instanceof Error ? error.message : "生成失败";
    } finally {
      session.summaryPending = false;
      changed(session);
    }
  }

  async function saveSummary(session: CompanionSession, changed: (session: CompanionSession) => void): Promise<void> {
    const { summary, summarySource: source } = session;
    if (!summary?.ok || !source || session.summaryPending || session.summarySaveState !== "idle") return;
    const text = [
      summary.oneLiner ? `核心结论：${summary.oneLiner}` : "",
      ...(summary.takeaways ?? []).map((takeaway) => `- ${takeaway}`),
    ].filter(Boolean).join("\n");
    if (!text) return;
    session.summarySaveState = "saving";
    session.summarySaveError = undefined;
    changed(session);
    try {
      const result = await send<{ ok?: boolean; error?: string }>({
        type: "SIP_HIGHLIGHT_ADD",
        quoteOrig: source.title,
        quoteZh: text,
        sourceKind: source.kind,
        sourceTitle: source.title,
        sourceUrl: source.url,
        color: "amber",
        tags: ["AI导读"],
      });
      if (!result?.ok) throw new Error(result?.error || "保存失败，请重试");
      session.summarySaveState = "saved";
    } catch (error) {
      session.summarySaveState = "idle";
      session.summarySaveError = error instanceof Error ? error.message : "保存失败，请重试";
    } finally {
      changed(session);
    }
  }

  function seedTranslation(
    page: PageContext,
    params: { quote: string; translation: string; engineLabel?: string },
    changed: (session: CompanionSession) => void,
  ): void {
    const quote = params.quote.trim();
    const translation = params.translation.trim();
    if (!quote || !translation) return;
    const session = forPage(page.url);
    const last = session.questions.at(-1);
    if (last?.kind === "translation" && last.quote === quote && last.answer === translation) return;
    session.questions.push({
      kind: "translation",
      question: "翻译",
      quote,
      answer: translation,
      ...(params.engineLabel?.trim() ? { engineLabel: params.engineLabel.trim() } : {}),
      source: { url: page.url, title: page.title, kind: page.isVideo ? "media" : "article" },
      pending: false,
      saveState: "idle",
    });
    changed(session);
  }

  function clear(url: string): CompanionSession {
    stop(url);
    const session = forPage(url);
    session.questions = [];
    session.draft = "";
    return session;
  }

  return { forPage, ask, stop, regenerate, continueAnswer, seedTranslation, saveAnswer, summarize, saveSummary, clear };
}

export type CompanionSessions = ReturnType<typeof createCompanionSessions>;

// 获取页面上下文和后台回包分开。只有最后一次读取可以切换显示的来源。
export function createCompanionContext() {
  let sequence = 0;
  return {
    async refresh<T>(read: () => Promise<T>, apply: (value: T) => void): Promise<void> {
      const current = ++sequence;
      const value = await read();
      if (current === sequence) apply(value);
    },
    invalidate(): void {
      sequence += 1;
    },
  };
}
