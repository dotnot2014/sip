/**
 * [INPUT]: formatClock 格式化字幕起点。原生建议提供原文、笔记、来源及行为依据。词典提供四语文案。
 * [OUTPUT]: 复制短聊时附上原句、时间和链接。朗读只补标题和节目名。流式和中断正文隐藏预测与未收全的标记。短划线先回忆原词。为单篇导读和两段对读提供原句与出处。按并列作用和适用条件追问。本地笔记独立说明阅读理由。练习将题面、原句、批注和作答与短问题分开传递。回忆题支持挖空、译文提示和核对。带符号小数按完整数值核对。命中后用原句出追问。只点评当前问题的作答。提取流式回复中已可读的正文。复制和朗读保留出处与试读问题。
 * [POS]: 助理卡片与测试共享纯函数。只从保存内容取材。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AssistantMessage, AssistantNextStep, AssistantPracticeMaterial, AssistantStudy } from "../types";
import { formatClock } from "./format";
import { projectMarkdownWithSipUi } from "./sipUi";

export type NextStepTranslate = (key: string, params?: Record<string, string | number>) => string;

// 流式与中断时展示同一段正文。未收全的转义字符等下一片，工具指令不算回答。
export function assistantReplyPreview(input: string): string {
  return visibleReply(unwrapReply(visibleReply(input)));
}

const SIP_DIRECTIVE_TAGS = [
  "[SIP_TOOL]",
  "[SIP_NEXT]",
  "[SIP_MEMORY_ADD]",
  "[SIP_HEARTBEAT_ADD]",
  "[SIP_USER_ADD]",
] as const;

// 标记可以被任意切片。保留正文里的 Markdown 链接，等下一片再判定行尾的前缀。
function visibleReply(input: string): string {
  const text = input.split(/^[^\S\n]*\[SIP_(?:TOOL|NEXT|MEMORY_ADD|HEARTBEAT_ADD|USER_ADD)\](?!\()/im, 1)[0] ?? "";
  const start = text.lastIndexOf("\n") + 1;
  const tail = text.slice(start).trimStart().toUpperCase();
  return tail && SIP_DIRECTIVE_TAGS.some((tag) => tag.startsWith(tail)) ? text.slice(0, start) : text;
}

function unwrapReply(text: string): string {
  const raw = text.trimStart();
  if (!raw.startsWith("{")) return text;
  const keys = ["reply", "answer", "response", "content", "message", "text"];
  if (raw.trimEnd().endsWith("}")) {
    try {
      const value = JSON.parse(raw) as Record<string, unknown>;
      for (const key of keys) {
        const answer = value[key];
        if (typeof answer === "string") return answer;
      }
      return text;
    } catch {
      // 最后一个右括号也可能是正文的一部分。
    }
  }
  const prefix = raw.match(/^\{\s*"([^"]*)"\s*:\s*"/);
  if (!prefix) return /^\{\s*"?\w*"?\s*:?\s*$/.test(raw) ? "" : text;
  if (!keys.includes(prefix[1]!)) return text;
  const tail = raw.slice(prefix[0].length);
  const complete = tail.match(/^(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/)?.[0] ?? "";
  try {
    return JSON.parse('"' + complete + '"') as string;
  } catch {
    return complete;
  }
}

// 复制和朗读不能只留下“先看这一段”。同一段已经出现在回复正文时不重复念。
export function assistantAnswerText(
  message: Pick<AssistantMessage, "content" | "picks" | "kind" | "refs">,
  question = "",
  mode: "markdown" | "speech" = "markdown"
): string {
  const projected = projectMarkdownWithSipUi(message.content, mode);
  const parts = [projected];
  if (message.kind === "heartbeat_nudge") {
    for (const ref of message.refs ?? []) {
      const heading = [ref.titleZh || ref.title, ref.subtitle].filter(Boolean).join(" · ");
      const time = ref.sourceStartSec == null ? "" : formatClock(ref.sourceStartSec);
      const quote = [time, ref.sourceExcerpt].filter(Boolean).join(" ");
      parts.push(mode === "speech" ? heading : [heading, quote, ref.url || ref.sipLink].filter(Boolean).join("\n"));
    }
  }
  for (const card of message.picks ?? []) {
    const quote = card.startQuote?.trim();
    const title = card.titleZh?.trim() || card.title.trim();
    const source = [title, card.sourceName?.trim()].filter(Boolean).join(" · ");
    if (card.actionKind === "study_source") {
      if (source && !message.content.includes(source)) parts.push(source);
    } else if (quote) {
      if (!message.content.includes(quote)) parts.push([source, quote].filter(Boolean).join("\n"));
      else if (title && !message.content.includes(title)) parts.push(source);
    } else if (title && !message.content.includes(title)) {
      const sample = card.kind === "book" && card.sampleOnly && !card.progress;
      parts.push([source, (sample && card.summary?.trim()) || card.reasonDetail?.trim() || card.summary?.trim()].filter(Boolean).join("\n"));
    }
  }
  if (question && !message.content.includes(question)) parts.push(question);
  return parts.filter(Boolean).join("\n\n");
}

export function formatNextStepLabel(
  step: AssistantNextStep,
  tr: NextStepTranslate
): string {
  return step.mode === "review"
    ? tr("assistant.nextStepReviewLabel")
    : tr("assistant.nextStepReadLabel");
}

export function formatNextStepSource(
  step: AssistantNextStep,
  tr: NextStepTranslate
): string {
  const raw = (step.sourceName || "").trim();
  if (raw) return raw;
  switch (step.signalKind) {
    case "due_vocab":
      return tr("assistant.nextStepSourceVocab");
    case "highlight_review":
      return tr("assistant.nextStepSourceHighlight");
    case "unfinished_media":
      return tr("assistant.nextStepSourceMedia");
    case "unfinished_book":
      return tr("assistant.nextStepSourceBook");
    case "unread_note":
      return tr("assistant.nextStepSourceNote");
    case "recent_clipping":
      return tr("assistant.nextStepSourceClipping");
    default:
      return tr("assistant.nextStepSourceArticle");
  }
}

export function formatNextStepTitle(
  step: AssistantNextStep,
  tr: NextStepTranslate
): string {
  const t = (step.titleZh || step.title || "").trim();
  if (t) return t;
  return step.signalKind === "highlight_review"
    ? tr("assistant.nextStepUntitledHighlight")
    : tr("assistant.nextStepSourceArticle");
}

export function formatNextStepReason(
  step: AssistantNextStep,
  tr: NextStepTranslate
): string {
  const count = Math.max(0, Math.round(step.reasonCount || 0));
  const days = Math.max(0, Math.round(step.reasonDaysAgo || 0));
  const detail = (step.reasonDetail || "").trim();

  if (step.reasonCode === "liked_passage" && detail) return tr("assistant.nextStepReasonLikedTopic", { topic: detail });
  if (step.reasonCode === "new_vocab") return tr("assistant.nextStepReasonNewWord");
  if (step.reasonCode === "related_saved" && detail) return tr("assistant.nextStepReasonSavedTitle", { title: detail });
  if (step.reasonCode === "recent_learning_topic") return detail
    ? tr("assistant.nextStepReasonMatchTopic", { topic: detail })
    : tr("assistant.nextStepReasonMatch");

  switch (step.signalKind) {
    case "due_vocab":
      return tr("assistant.nextStepReasonDueVocab", { count });
    case "unfinished_media":
      return tr("assistant.nextStepReasonUnfinishedMedia", { percent: count });
    case "unfinished_book":
      return detail
        ? tr("assistant.nextStepReasonUnfinishedBookChapter", { percent: count, chapter: detail })
        : tr("assistant.nextStepReasonUnfinishedBook", { percent: count });
    case "highlight_review":
      return days <= 0
        ? tr("assistant.nextStepReasonHighlightToday")
        : tr("assistant.nextStepReasonHighlightDays", { days });
    case "unread_note":
      return tr("assistant.nextStepReasonNote");
    case "recent_clipping":
      return days <= 0
        ? tr("assistant.nextStepReasonClippingToday")
        : tr("assistant.nextStepReasonClippingDays", { days });
    case "saved_unread":
      return tr("assistant.nextStepReasonSavedUnread");
    case "recent_highlight_match":
      return detail
        ? tr("assistant.nextStepReasonMatchTopic", { topic: detail })
        : tr("assistant.nextStepReasonMatch");
    default:
      return tr("assistant.nextStepReasonSavedUnread");
  }
}

export type RecallCue = { kind: "note" | "sentence" | "cloze"; text: string; missing?: string };

// 整段保留小数、符号和数位分隔符。把 .5% 挖成 .____ 会把分值放大十倍。
const recallQuantity = /[+＋−－-]?(?:[.．][\d０-９]+|[\d０-９]+(?:[.,．，][\d０-９]+)*)(?:[eE][+−-]?\d+)?\s*(?:[%％]|倍|个月|分钟|小时|年|天|周|秒|亿|万)/g;

function quantityDetail(answer: string) {
  const mark = answer.match(recallQuantity)?.[0];
  if (!mark) return undefined;
  // 10-20% 的连接号属于区间，不能作为负号读入。区间保留在原句中。
  if (/^[-−－]/.test(mark) && /[\d０-９]\s*$/.test(answer.slice(0, answer.indexOf(mark)))) return undefined;
  return mark;
}

function clozeDetail(answer: string): string | undefined {
  return answer.match(/[“「『"]([^”」』"\n]{2,32})[”」』"]/)?.[1]
    || quantityDetail(answer)
    || answer.match(/(?:因为|在于|意味着|取决于|关键是|也就是说|because |depends on |means |requires )([^，。？！,.!?]{3,58})[。.!！]?$/i)?.[1];
}

// 只挖掉一个能从上下文推断的细节。没有足够的提示时，改问读者当时的想法。
export function recallCue(step: AssistantNextStep): RecallCue | null {
  if (step.mode !== "review") return null;
  const normal = (value?: string | null) => (value ?? "").replace(/\s+/g, " ").trim();
  const answer = normal(step.recallAnswer);
  const hint = normal(step.recallPrompt || step.recallNote);
  if (step.signalKind === "due_vocab") {
    return hint && !hint.includes(answer) ? { kind: "sentence", text: hint } : null;
  }
  if (step.signalKind !== "highlight_review" || !answer) return null;
  if (hint && !hint.toLowerCase().includes(answer.toLowerCase()) &&
      !(step.recallAnswerZh && hint.includes(normal(step.recallAnswerZh)))) {
    return { kind: "note", text: hint };
  }
  if (answer.length < 14 || answer.length > 320) return null;
  const mark = clozeDetail(answer);
  if (!mark || answer.length - mark.length < 10 || answer.indexOf(mark) !== answer.lastIndexOf(mark)) return null;
  if (formatNextStepTitle(step, () => "").toLowerCase().includes(mark.toLowerCase())) return null;
  return { kind: "cloze", text: answer.replace(mark, "____"), missing: mark };
}

export function recallTranslationHint(step: AssistantNextStep): string | null {
  if (step.mode !== "review" || step.signalKind !== "highlight_review") return null;
  const answer = step.recallAnswer?.trim();
  const translation = step.recallAnswerZh?.trim();
  if (!answer || !translation) return null;

  // 只用保存的整段译文。遇到原句、挖空词或原文数字时，省略整条提示。
  const fingerprint = (raw: string) => raw.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const hint = fingerprint(translation);
  if (!hint || hint.includes(fingerprint(answer))) return null;
  const detail = clozeDetail(answer);
  if (detail && hint.includes(fingerprint(detail))) return null;
  const latinWords = (raw: string) => raw.normalize("NFKC").toLowerCase().match(/[a-z]{2,}/g) ?? [];
  const sourceWords = new Set(latinWords(answer));
  if (latinWords(translation).some((word) => sourceWords.has(word))) return null;
  const numbers = answer.normalize("NFKC").match(/\d+(?:[.,]\d+)?/g) ?? [];
  return numbers.some((number) => hint.includes(fingerprint(number))) ? null : translation;
}

// 同时带百分号才能比较。只认明确的小数点，不猜千位分隔符或省略的单位。
function percentValue(raw?: string): number | null {
  const match = raw?.normalize("NFKC").replace(/−/g, "-").trim()
    .match(/^([+-]?(?:\d{1,6}(?:\.\d{1,4})?|\.\d{1,4}))\s*%$/);
  return match ? Number(match[1]) : null;
}

function recallRate(step: AssistantNextStep) {
  const cue = recallCue(step);
  if (!cue?.missing || /[-−－]\s*____/.test(cue.text)) return null;
  const value = percentValue(cue.missing);
  return value === null ? null : { label: cue.missing, value };
}

export function matchesRecall(step: AssistantNextStep, response: string): boolean {
  const clean = (raw: string) => raw.normalize("NFKC").toLowerCase().trim()
    .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ").replace(/\s+%/g, "%");
  const actual = clean(response);
  if (!actual) return false;
  const missing = recallCue(step)?.missing;
  const value = percentValue(actual);
  if (value !== null && value === percentValue(missing)) return true;
  return [missing, step.recallAnswer].some((expected) => Boolean(expected && clean(expected) === actual));
}

// 仅提示能直接从原文核实的差距。对复述和近义词保留读者的原话。
export function recallComparison(step: AssistantNextStep, tr: NextStepTranslate, response: string): string {
  if (matchesRecall(step, response)) return tr("assistant.nextStepAnswerMatch");
  const expected = recallRate(step);
  const actual = percentValue(response);
  if (expected && actual !== null) {
    return tr("assistant.nextStepPointGap", {
      answer: response.trim(), expected: expected.label, gap: Number(Math.abs(expected.value - actual).toFixed(4)),
    });
  }
  return tr("assistant.nextStepAnswerCompare", { text: response.trim() });
}

export function passageStudy(id: string, material: Pick<AssistantNextStep, "title" | "titleZh" | "sourceId" | "sourceName" | "startQuote">): Extract<AssistantStudy, { kind: "passage" }> | undefined {
  const quote = material.startQuote?.trim();
  if (!id.trim() || !quote) return undefined;
  return {
    kind: "passage", id, title: material.titleZh?.trim() || material.title.trim(),
    sourceId: material.sourceId, sourceName: material.sourceName, quote,
  };
}

export function nextStepDiscussion(
  step: AssistantNextStep,
  tr: NextStepTranslate,
  response = "",
  reflection = "",
): [prompt: string, study?: AssistantStudy] {
  if (step.mode === "read" && step.targetKind === "article") {
    const study = passageStudy(step.targetId, step);
    if (study) return [formatNextStepQuestion(step, tr), study];
  }
  const title = formatNextStepTitle(step, tr);
  const source = formatNextStepSource(step, tr);
  const body = (step.recallAnswer || step.startQuote || step.sourceExcerpt || "").trim();
  if (step.mode === "review" && (step.targetKind === "highlight" || step.targetKind === "vocab")) {
    const vocab = step.targetKind === "vocab";
    const quote = vocab ? step.recallPrompt?.trim() || title : body;
    // 已核对的答案留在题卡。追问只携带新问题和新作答，空白时直接换场景。
    const matched = matchesRecall(step, response);
    const attempt = (matched ? reflection : response).trim().slice(0, 500);
    const note = (vocab ? body : step.recallNote || step.recallPrompt)?.trim();
    const translation = step.recallAnswerZh?.trim();
    const original = recallCue(step);
    const followUp = matched && attempt ? formatNextStepQuestion(step, tr, true) : "";
    const cue = matched ? followUp : original?.kind === "cloze" ? original.text : "";
    const material: AssistantPracticeMaterial = {
      kind: vocab ? "vocab" : "highlight", id: step.targetId, title,
      sourceId: step.sourceId, sourceName: source, quote,
      ...(note && note !== quote ? { note } : {}),
      ...(translation && translation !== quote ? { translation } : {}),
      ...(cue ? { cue } : {}),
      ...(attempt ? { attempt } : {}),
    };
    const question = attempt
      ? [followUp, tr("assistant.nextStepAnswerCompare", { text: attempt }), tr("assistant.nextStepAskCoach")].filter(Boolean).join("\n")
      : vocab ? tr("assistant.nextStepAskVocab", { word: title }) : tr("assistant.nextStepAskQuote");
    return [question, { kind: "practice", material }];
  }
  const note = (step.recallNote || step.recallPrompt || "").trim();
  const prompt = [
    title === source ? title : tr("assistant.nextStepDiscussionSource", { title, source }),
    body ? "“" + (body.length > 600 ? body.slice(0, 599) + "…" : body) + "”" : "",
    note && note !== body ? tr("assistant.nextStepMyNote", { text: note.slice(0, 240) }) : "",
    tr(body ? "assistant.nextStepAskRead" : "assistant.nextStepAskPreview"),
  ].filter(Boolean).join("\n");
  return [prompt];
}

// 只问原句能引出的具体问题。没有明显线索时沿用收藏和阅读经历。
function passageQuestionKey(quote: string) {
  if (/\d\s*[%％]|\b\d+(?:\.\d+)?\s+percent\b|百分之[一二三四五六七八九十百零\d]/i.test(quote)) {
    return "assistant.nextStepReadPercent" as const;
  }
  if (/因为|因為|导致|導致|之所以|原因是|原因在于|原因在於|原因で|によって生じ|\b(because|causes?|caused by|leads? to|results? in|due to)\b/i.test(quote)) {
    return "assistant.nextStepReadCause" as const;
  }
  if (/无法|無法|不能|不适用|不適用|できない|できません|には使えず|\b(cannot|can['’]t|unable to|does(n['’]t| not) (apply|support|work))\b/i.test(quote)) {
    return "assistant.nextStepReadLimit" as const;
  }
  if (/相比|相较|相較|对比|對比|と比べ|に比べ|\b(compared (to|with)|more than|less than|in contrast to|versus)\b/i.test(quote)) {
    return "assistant.nextStepReadContrast" as const;
  }
  if (/只有[^。！？\n]{1,72}才|只要[^。！？\n]{1,72}就|除非|場合に限|ときに限|\b(only (if|when)|unless|provided that)\b/i.test(quote)) {
    return "assistant.nextStepReadCondition" as const;
  }
  if (/(?:可以|能够|能夠|能)[^，。！？\n]{1,48}，?(?:还|還|也|又)(?:能|可以)|できるだけでなく[^。！？\n]{1,48}もでき|\bcan\b[^.!?\n]{1,80}\band (?:can also|also can)\b/i.test(quote)) {
    return "assistant.nextStepReadRoles" as const;
  }
  return null;
}

// 只给单篇本地选读配追问。出处卡用于跳回已有原句。
export function singlePickQuestionKey(picks?: AssistantMessage["picks"]) {
  const card = picks?.length === 1 ? picks[0] : null;
  const quote = card?.startQuote?.trim();
  if (!quote || !card || card.isExternal || card.kind !== "article") return null;
  if (card.actionKind === "compare_source" || card.actionKind === "study_source") return null;
  return passageQuestionKey(quote) ?? "assistant.nextStepApplyQuote" as const;
}

export function formatNextStepQuestion(
  step: AssistantNextStep,
  tr: NextStepTranslate,
  revealed = false
): string {
  if (step.targetKind === "article" && step.startQuote?.trim()) {
    const key = passageQuestionKey(step.startQuote);
    if (key) return tr(key);
    if (step.reasonCode === "liked_passage" && step.reasonDetail?.trim()) {
      return tr("assistant.nextStepReadLikedTopic", { topic: step.reasonDetail.trim() });
    }
    if (step.reasonCode === "related_saved") return tr("assistant.nextStepReadSaved");
  }
  const title = formatNextStepTitle(step, tr);
  const detail = (step.reasonDetail || "").trim();

  switch (step.signalKind) {
    case "due_vocab":
      if (revealed) return tr("assistant.nextStepApplyVocab", { word: title });
      return tr(recallCue(step) ? "assistant.nextStepQuestionDueVocab" : "assistant.nextStepRecallWord", { word: title });
    case "highlight_review":
      if (revealed) {
        const rate = recallRate(step);
        if (rate) return tr("assistant.nextStepPercentBase", { rate: rate.label });
        return tr(passageQuestionKey(step.recallAnswer ?? "") ?? "assistant.nextStepApplyQuote");
      }
      switch (recallCue(step)?.kind) {
        case "cloze": return tr("assistant.nextStepComplete");
        case "note": return tr("assistant.nextStepQuestionHighlightWithNote");
        default: {
          const quote = step.recallAnswer?.trim();
          if (quote && Array.from(quote).length < 14 && !/[。！？.!?]/.test(quote)) return tr("assistant.practiceTerm");
          return tr(recallTranslationHint(step) ? "assistant.nextStepTryRecall" : "assistant.nextStepQuestionHighlight");
        }
      }
    case "unfinished_media":
      return tr("assistant.nextStepQuestionUnfinishedMedia");
    case "unfinished_book":
      return detail
        ? tr("assistant.nextStepQuestionUnfinishedBookChapter", { chapter: detail })
        : tr("assistant.nextStepQuestionUnfinishedBook");
    case "unread_note":
      return tr("assistant.nextStepApplyQuote");
    case "recent_clipping":
      return tr(step.startQuote || step.sourceExcerpt ? "assistant.nextStepQuestionExcerpt" : "assistant.nextStepQuestionClipping");
    case "saved_unread":
      return tr("assistant.nextStepQuestionSavedUnread");
    case "recent_highlight_match":
      return detail
        ? tr("assistant.nextStepQuestionMatchTopic", { topic: detail })
        : tr("assistant.nextStepQuestionMatch");
    default:
      return tr("assistant.nextStepQuestionSavedUnread");
  }
}

export function formatNextStepPrimaryAction(
  step: AssistantNextStep,
  revealed: boolean,
  tr: NextStepTranslate
): string {
  if (step.mode === "review") {
    if (!revealed) {
      return step.signalKind === "due_vocab"
        ? tr("assistant.nextStepRevealMeaning")
        : tr("assistant.nextStepRevealQuote");
    }
    if (step.revisitKind === "web") return tr("assistant.nextStepOpenWeb");
    if (step.revisitKind === "highlight") return tr("assistant.nextStepOpenNote");
    return tr("assistant.nextStepRevisitSource");
  }
  switch (step.signalKind) {
    case "unfinished_media":
      return tr("assistant.nextStepContinueMedia");
    case "unfinished_book":
      return tr("assistant.nextStepContinueBook");
    default:
      return tr(step.startQuote ? "assistant.pickStart" : "assistant.nextStepOpenRead");
  }
}
