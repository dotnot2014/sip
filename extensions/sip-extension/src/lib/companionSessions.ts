/**
 * [INPUT]: 伴读面板传入当前网页上下文，后台返回回答和笔记回执。
 * [OUTPUT]: 按网页地址保留草稿和问答。按原问题重试，并用提问时的来源保存。
 * [POS]: 侧栏和网页抽屉共用会话逻辑。页面离开后，回包只更新它原属的会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sendBgMessage } from "./storage.ts";
import type { PageAskResponse, PageContext, PageSummaryResponse } from "./types.ts";

export interface CompanionQuestion {
  question: string;
  source: { url: string; title: string; kind: "article" | "media" };
  answer?: string;
  error?: string;
  pending: boolean;
  saveState: "idle" | "saving" | "saved";
  saveError?: string;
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

export function createCompanionSessions(send = sendBgMessage) {
  const pages = new Map<string, CompanionSession>();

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

  async function ask(
    page: PageContext,
    question: string,
    changed: (session: CompanionSession) => void,
    retry?: CompanionQuestion,
  ): Promise<void> {
    const session = forPage(page.url);
    const q = question.trim();
    if (!q || !pageReadingText(page).trim() || session.questions.some((item) => item.pending)) return;
    if (retry && (!session.questions.includes(retry) || retry.answer || !retry.error)) return;
    const item: CompanionQuestion = retry ?? {
      question: q,
      source: { url: page.url, title: page.title, kind: page.isVideo ? "media" : "article" },
      pending: false,
      saveState: "idle",
    };
    if (!retry) {
      session.questions.push(item);
      if (session.draft.trim() === q) session.draft = "";
    }
    const history: Array<{ role: "user" | "assistant"; content: string }> = [];
    for (const past of session.questions) {
      if (past === item) break;
      if (past.answer) {
        history.push({ role: "user", content: past.question }, { role: "assistant", content: past.answer });
      }
    }
    item.pending = true;
    item.error = undefined;
    changed(session);
    try {
      const result = await send<PageAskResponse>({
        type: "SIP_AI_ASK",
        title: item.source.title,
        url: item.source.url,
        text: pageReadingText(page),
        question: item.question,
        history: history.slice(-6),
      });
      if (result?.ok && result.answer?.trim()) {
        item.answer = result.answer;
      } else {
        item.error = result?.error || "问答失败，请检查 Sip 连接与模型配置";
      }
    } catch (error) {
      item.error = error instanceof Error ? error.message : "问答失败";
    } finally {
      item.pending = false;
      changed(session);
    }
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
        quoteOrig: item.question,
        quoteZh: item.answer,
        sourceKind: item.source.kind,
        sourceTitle: item.source.title,
        sourceUrl: item.source.url,
        color: "amber",
        tags: ["伴读问答"],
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

  async function summarize(page: PageContext, changed: (session: CompanionSession) => void): Promise<void> {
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
      });
      if (res?.ok) {
        session.summary = res;
        session.summarySource = { url: page.url, title: page.title, kind: page.isVideo ? "media" : "article" };
        session.summarySaveState = "idle";
        session.summarySaveError = undefined;
      } else {
        session.summaryError = res?.error || "生成失败，请确认 Sip 已启动且已配置 AI 模型";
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

  return { forPage, ask, saveAnswer, summarize, saveSummary };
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
