/**
 * [INPUT]: assistant 提供当日建议。
 * [OUTPUT]: 识别明确的选读/对照请求。按轮次识别仍可编辑的作答。记录建议卡前的最后一条消息。createAssistantStudySession 保留作答、提示和复习状态。
 * [POS]: 卡片按轮次读取草稿。打开原文只卸载视图。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal } from "nsh";
import type { AssistantNextStep } from "../types";
import { t } from "../utils/i18n";

export function localStudyRequest(text: string) {
  const clean = (s: string) => s.trim().replace(/[。.!！?？]+$/, "").trim().toLowerCase();
  const q = clean(text);
  if (q === clean(t("assistant.quickStudy"))) return "today";
  if (q === clean(t("assistant.quickFive"))) return "five";
  if (q === clean(t("assistant.quickCompare"))) return "compare";
  return undefined;
}

// 建议卡和对话同寿。看完出处返回时沿用原卡，关闭时清空作答。
export function createAssistantStudySession() {
  const afterMessage = signal("");
  const dailyVisible = signal(false);
  const revealedAttempt = signal("");
  const translationHintAttempt = signal("");
  const attempt = signal({ id: "", text: "" });
  const reflection = signal({ id: "", text: "" });

  function attemptId(step: AssistantNextStep) {
    return `daily:${step.key}`;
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

  function close() {
    clearAnswer();
  }

  function showDaily() {
    dailyVisible.set(true);
  }

  function reset() {
    dailyVisible.set(false);
    afterMessage.set("");
    clearAnswer();
  }

  return { afterMessage, dailyVisible, showDaily, revealedAttempt, translationHintAttempt, attempt, reflection,
    attemptId, hasAnswerDraft, clearAnswer, close, reset };
}

export type AssistantStudySession = ReturnType<typeof createAssistantStudySession>;
