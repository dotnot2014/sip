/**
 * [INPUT]: assistant 提供指定划线和当日建议。sipApi 按偏好抽取下一题。
 * [OUTPUT]: 识别明确的练习请求。按轮次识别仍可编辑的作答。记录题卡前的最后一条消息。连续指定题逐题恢复作答。createAssistantStudySession 保留作答、提示和复习状态。useHighlightPractice 让指定题优先于尚未返回的抽题。
 * [POS]: 卡片按轮次读取草稿。打开原文只卸载视图，结束指定练习才恢复之前的题。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, effect, signal } from "nsh";
import { sipApi } from "../api/client";
import { activeChannel } from "../store/appStore";
import { assistantNextStep, assistantNextStepBusy, requestedPractice } from "../store/assistant";
import type { AssistantNextStep } from "../types";
import { t } from "../utils/i18n";

// 只匹配独立请求。「为什么要考考我」等日常问句仍交给助理。
export function localStudyRequest(text: string) {
  const clean = (s: string) => s.trim().replace(/[。.!！?？]+$/, "").trim().toLowerCase();
  const q = clean(text);
  if (q === clean(t("assistant.quickPractice")) || q === clean(t("highlights.quizMe"))) return "practice";
  if (q === clean(t("assistant.quickStudy"))) return "today";
  if (q === clean(t("assistant.quickFive"))) return "five";
  if (q === clean(t("assistant.quickCompare"))) return "compare";
  return undefined;
}

// 练习和对话同寿。看完出处返回时沿用原题，换题时清空上一次的作答。
export function createAssistantStudySession() {
  const afterMessage = signal("");
  const dailyVisible = signal(false);
  const practice = signal<{ step: AssistantNextStep; round: number } | null>(null);
  const revealedAttempt = signal("");
  const translationHintAttempt = signal("");
  const attempt = signal({ id: "", text: "" });
  const reflection = signal({ id: "", text: "" });
  let round = 0;

  function attemptId(step: AssistantNextStep) {
    const current = practice();
    return current ? `practice:${current.round}:${step.key}` : `daily:${step.key}`;
  }

  function hasAnswerDraft(step: AssistantNextStep | null) {
    if (step?.mode !== "review") return false;
    const id = attemptId(step);
    // 核对后原作答仍可回看。只有第二问中尚未写完的想法算草稿。
    const draft = revealedAttempt() === id ? reflection() : attempt();
    return draft.id === id && Boolean(draft.text.trim());
  }

  function clearAnswer() {
    revealedAttempt.set("");
    translationHintAttempt.set("");
    attempt.set({ id: "", text: "" });
    reflection.set({ id: "", text: "" });
  }

  function draw(step: AssistantNextStep) {
    clearAnswer();
    practice.set({ step, round: ++round });
  }

  const hasPrevious = signal(false);
  // 连续从几处原文来练时，返回的是上一道题和当时的作答。
  const history: Array<() => void> = [];

  function showSelected(step: AssistantNextStep) {
    const last = practice();
    if (last && last.step.key === step.key && last.step.recallAnswer === step.recallAnswer) {
      // 重复点击或只改了译文，保留读者刚写的内容。
      practice.set({ ...last, step });
      return;
    }
    if (last || dailyVisible()) {
      const original = attempt(), thought = reflection();
      const revealed = revealedAttempt(), hint = translationHintAttempt();
      history.push(() => {
        practice.set(last);
        attempt.set(original);
        reflection.set(thought);
        revealedAttempt.set(revealed);
        translationHintAttempt.set(hint);
      });
      hasPrevious.set(true);
    }
    draw(step);
  }

  function close() {
    const restore = history.pop();
    hasPrevious.set(history.length > 0);
    if (restore) restore();
    else {
      clearAnswer();
      practice.set(null);
    }
  }

  function showDaily() {
    if (practice()) {
      const original = dailyVisible() ? history[0] : undefined;
      reset();
      original?.();
    }
    dailyVisible.set(true);
  }

  function reset() {
    history.length = 0;
    dailyVisible.set(false);
    afterMessage.set("");
    close();
  }

  return { afterMessage, dailyVisible, showDaily, practice, revealedAttempt, translationHintAttempt, attempt, reflection,
    hasPrevious, attemptId, hasAnswerDraft, clearAnswer, draw, showSelected, close, reset };
}

export type AssistantStudySession = ReturnType<typeof createAssistantStudySession>;

export function useHighlightPractice(session: AssistantStudySession, opening: () => boolean,
  show: (selected: boolean) => void) {
  const practiceLoading = signal(false);
  const practiceNotice = signal("");
  const studyStep = () => session.practice()?.step ?? (session.dailyVisible() ? assistantNextStep() : null);
  let revision = 0;
  cleanup(() => { revision++; });

  effect(() => {
    const chosen = requestedPractice();
    if (!chosen) return;
    // 视图先挂载滚动区。若该帧收到新选择，只呈现最后一次点击。
    const timer = setTimeout(() => {
      if (chosen !== requestedPractice() || activeChannel().mode !== "assistant") return;
      revision++;
      practiceLoading.set(false);
      practiceNotice.set("");
      session.showSelected(chosen);
      requestedPractice.set(null);
      show(true);
    }, 0);
    cleanup(() => clearTimeout(timer));
  });

  async function practiceHighlight() {
    if (practiceLoading() || assistantNextStepBusy() || opening()) return;
    const ticket = ++revision;
    const origin = activeChannel();
    const current = () => ticket === revision && activeChannel() === origin;
    practiceLoading.set(true);
    practiceNotice.set("");
    try {
      const { nextStep } = await sipApi.getHighlightPractice(studyStep()?.key);
      if (!current()) return;
      if (!nextStep) {
        practiceNotice.set(t("assistant.practiceEmpty"));
        show(false);
        return;
      }
      session.draw(nextStep);
      show(false);
    } catch {
      if (current()) {
        practiceNotice.set(t("assistant.practiceFailed"));
        show(false);
      }
    } finally {
      if (ticket === revision) practiceLoading.set(false);
    }
  }

  return { practiceLoading, practiceNotice, studyStep, practiceHighlight };
}
