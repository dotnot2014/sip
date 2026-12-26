/**
 * [INPUT]: assistantSessionId 隔离交互卡片。assistantLinks 生成站内预览地址。assistantThinking 提供等待文案。aiErrorAction 识别登录与配置问题。AssistantChatRow 为问题带回原句。assistantNextStep 选择原句追问。assistantPickReason 为展示、复制和朗读提供推荐理由。助理聊天记录、流式回复、推荐反馈和会话滚动控制器。
 * [OUTPUT]: 回答末尾显示可展开的来源。显示工具调用的实际结果摘要。主动短聊从本机资料卡打开出处和字幕起点。练习只插在指定消息之后。推荐反馈使用卡片右上角图标。问题上方保留完整引文。收起引文后回到问题。出处可展开答题时使用的前后文。回到对话时保留各段的展开状态。已完成与流式回复、提问气泡与原句引用统一跟随独立助理排版与主题样式，消除流式结束跳变。转发用户气泡复制/填回/重试与内联图片重画回调。展示回复、选读、观点对照和生成状态。原卡展示续读原句和对读问题。双出处按原段顺序编号。中断时保留可读片段、原文入口和恢复动作。朗读和复制带上出处。
 * [POS]: 学习助理的聊天内容，独立于导航、首访及学习卡。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, colorScheme, computed, Image, openUrl, signal, Text, View, type JSX, type ViewRef } from "nsh";
import type { TextViewSelectionEvent } from "nsh/base";
import { type AssistantChatRow, assistantSessionId, activeAssistantPersona, assistantBusy, assistantHeartbeatBusy, assistantMessages, assistantNextStep, assistantStatusText, assistantStreamMessageId, assistantStreamText, refreshAssistantNextStep } from "../store/assistant";
import { companionPrefs, episodes, notify, openAiProviderSettings, sipSettings, type AssistantDensity } from "../store/appStore";
import { classifyAiError } from "../utils/aiErrorAction";
import { recommendationKey, savePreference, savingPreference } from "../store/recommendation";
import type { AssistantPickCard, AssistantResourceRef, AssistantStudy } from "../types";
import { assistantAnswerText, passageStudy, singlePickQuestionKey } from "../utils/assistantNextStep";
import { localizedPick } from "../utils/assistantPickReason";
import {
  type AssistantMediaTimestampContext,
  isRawFeedUrl,
  prepareAssistantMarkdown,
  resolveAssistantMessageMediaContext,
} from "../utils/assistantLinks";
import { resolveAssistantAvatarSource } from "../utils/assistantPersonas";
import { pickAssistantThinkingLine } from "../utils/assistantThinking";
import { resolveFontFamily } from "../utils/fonts";
import { formatClock, formatDuration } from "../utils/format";
import { resolvedUiLocale, t } from "../utils/i18n";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";
import { createStudyExcerpt, StudyExcerptToggle } from "./AssistantExcerpt";
import { AssistantRelatedPassage, type AssistantRelatedPassageSession, createAssistantRelatedPassage } from "./AssistantRelatedPassage";
import { AssistantMemorySources } from "./AssistantMemorySources";
import { AssistantResourceCards } from "./AssistantResourceCards";
import { AiArtifactMessage } from "./AiArtifactCard";
import { AiStreamCaret } from "./AiChatEmptyIntro";
import { AiAnswerActionBar, AiThinkingPill, type ChatAutoScrollController } from "./AiChatPrimitives";
import { AiUserMessageBubble } from "./AiUserMessageBubble";
import type { AiImageArtifactData } from "../utils/imageArtifacts";
import { BookOpen, Check, EyeOff, Heart, Ico, RotateCcw, Rss, Tv } from "./Icons";

// 记住本轮的证据对象。相同文章在不同回答中可独立展开，清空历史后自动释放。
const openContexts = new WeakSet<NonNullable<AssistantPickCard["sourceContext"]>>();
const brokenPickCovers = signal<Record<string, boolean>>({});

const ASSISTANT_DENSITY_PRESETS: Record<AssistantDensity, { lineHeight: number; paraSpacing: number; letterSpacing: number }> = {
  compact: { lineHeight: 1.58, paraSpacing: 0.55, letterSpacing: 0 },
  comfortable: { lineHeight: 1.74, paraSpacing: 0.85, letterSpacing: 0 },
  relaxed: { lineHeight: 1.92, paraSpacing: 1.15, letterSpacing: 0.35 },
};

// 展开的是这次回答采用的前后文。右侧入口仍然打开书库中的当前版本。
function StudySource(props: { card: AssistantPickCard; open: () => void; number?: number }) {
  const { card } = props;
  const title = card.titleZh?.trim() || card.title.trim();
  const heading = props.number === undefined ? title : `${props.number}. ${title}`;
  const label = card.kind === "vocab" ? t("assistant.nextStepSourceVocab") : t("assistant.compareOpen");
  const context = card.sourceContext;
  const expanded = signal(Boolean(context && openContexts.has(context)));
  const quote = createStudyExcerpt(() => card.startQuote || "");
  let panel: ViewRef | null = null;
  let reveal = false;
  return (
    <View class="gap-1.5">
      <View class="flex-row items-center gap-1">
        <View testID={`assistant-study-open-${card.id}`} role="button" accessibilityLabel={[label, heading].filter(Boolean).join(" · ")}
          onPress={props.open} style={{ cursor: "pointer" }}
          class="flex-1 min-w-0 flex-row items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 hover:bg-accent active:opacity-75">
          <View style={{ flexShrink: 0 }}><Ico icon={BookOpen} size={13} class="text-sip-accent" /></View>
          <Text class="flex-1 min-w-0 text-[12px] text-muted-foreground line-clamp-1">{heading}</Text>
          <Text style={{ flexShrink: 0 }} class="text-[12px] font-medium text-sip-accent">{label}</Text>
        </View>
        <If when={Boolean(context?.before || context?.after)}>
          <SipButton testID={"assistant-context-" + card.id} variant="secondary" size="sm"
            label={() => expanded() ? t("assistant.foldContext") : t("assistant.showContext")}
            onPress={() => {
              if (!context) return;
              reveal = !expanded();
              if (reveal) openContexts.add(context);
              else openContexts.delete(context);
              expanded.set(reveal);
            }} />
        </If>
      </View>
      <If when={expanded()}>
        <View selectable testID={"assistant-evidence-" + card.id} class="rounded-lg bg-secondary/45 px-3 py-2.5 gap-1.5"
          ref={(r) => { panel = r; }}
          onLayout={(event) => {
            if (!reveal || !panel || event.bounds.size.height <= 0) return;
            reveal = false;
            panel.reveal({ vertical: event.bounds.size.height > 360 ? "start" : "nearest", animated: false });
          }}>
          <If when={Boolean(context?.before)}>
            <Text class="text-[13px] leading-[20px] text-muted-foreground">{context?.before}</Text>
          </If>
          <StudyExcerptToggle excerpt={quote} testID={"assistant-evidence-expand-" + card.id} />
          <Text
            class={quote.collapsed() ? "line-clamp-4 font-medium text-foreground" : "font-medium text-foreground"}
            style={{
              fontFamily: resolveFontFamily(companionPrefs().assistantFont),
              fontSize: Math.max(13, companionPrefs().assistantFontSize - 0.5),
              lineHeight: Math.round(Math.max(13, companionPrefs().assistantFontSize - 0.5) * 1.6),
            }}
          >
            {card.startQuote}
          </Text>
          <If when={Boolean(context?.after)}>
            <Text class="text-[13px] leading-[20px] text-muted-foreground">{context?.after}</Text>
          </If>
        </View>
      </If>
    </View>
  );
}

export function AssistantConversation(props: {
  chatScroll: ChatAutoScrollController;
  selectSource?: (target: string, messageId?: string) => Promise<void>;
  onLink: (url: string, title?: string) => unknown;
  onOpenPick: (card: AssistantPickCard) => unknown;
  onOpenRef?: (ref: AssistantResourceRef) => unknown;
  onPlayRef?: (ref: AssistantResourceRef) => unknown;
  relatedSession: AssistantRelatedPassageSession;
  onDiscuss: (prompt: string, study?: AssistantStudy) => unknown;
  hasDraft: () => boolean;
  onRecover: (row: AssistantChatRow) => unknown;
  onReusePrompt?: (text: string) => void;
  onRetryPrompt?: (text: string) => void;
  onOpenImageRedraw?: (image: AiImageArtifactData) => void;
  onSelectionChange?: (event: TextViewSelectionEvent) => void;
  onMessageLayout: (id: string, y: number) => void;
  studyAfter: () => string | null;
  renderStudy: () => JSX.Element;
}) {
  const chatScroll = props.chatScroll;
  const choices = props.relatedSession;
  const related = createAssistantRelatedPassage(props.relatedSession);
  const latestUserIdx = computed(() => {
    const list = assistantMessages();
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.role === "user") return i;
    }
    return -1;
  });

  const assistantMarkdownStyles = computed(() => {
    const prefs = companionPrefs();
    const d = ASSISTANT_DENSITY_PRESETS[prefs.assistantDensity];
    const fs = prefs.assistantFontSize;
    const ff = resolveFontFamily(prefs.assistantFont);
    const pal = activeThemePalette(colorScheme());
    return {
      root: {
        fontSize: fs,
        lineHeight: Math.round(fs * d.lineHeight),
        fontFamily: ff,
        letterSpacing: d.letterSpacing,
      },
      paragraph: {
        marginBottom: Math.round(fs * d.paraSpacing),
      },
      heading: {
        fontFamily: ff,
        marginTop: Math.round(fs * 0.9),
        marginBottom: Math.round(fs * 0.35),
      },
      heading1: { fontSize: Math.round(fs * 1.28), lineHeight: Math.round(fs * 1.68) },
      heading2: { fontSize: Math.round(fs * 1.16), lineHeight: Math.round(fs * 1.55) },
      heading3: { fontSize: Math.round(fs * 1.07), lineHeight: Math.round(fs * 1.46) },
      blockquote: {
        borderLeftWidth: 0,
        borderWidth: 0,
        backgroundColor: pal.list,
        color: pal.muted,
        borderRadius: 10,
        paddingLeft: 13,
        paddingRight: 13,
        paddingTop: 9,
        paddingBottom: 9,
        marginTop: 6,
        marginBottom: Math.round(fs * d.paraSpacing),
      },
      link: {
        color: SIP_ACCENT.link(colorScheme()),
      },
      code: {
        backgroundColor: pal.card,
        paddingHorizontal: 4,
        paddingVertical: 1,
        borderRadius: 4,
      },
      codeBlock: {
        backgroundColor: pal.list,
        borderWidth: 1,
        borderColor: pal.border,
        borderRadius: 8,
        padding: 10,
        marginTop: 6,
        marginBottom: Math.round(fs * d.paraSpacing),
      },
      rule: {
        borderTopColor: pal.border,
        marginTop: 12,
        marginBottom: 12,
      },
    };
  });

  function asRec(card: AssistantPickCard) {
    return {
      id: card.id,
      kind: (card.kind === "book" || card.kind === "media" ? card.kind : "article") as "article" | "media" | "book",
      sourceId: card.sourceId,
      title: card.titleZh || card.title,
      summary: card.summary,
      startQuote: card.startQuote,
    };
  }

  function relatedOwner(messageId: string, card: AssistantPickCard) {
    return JSON.stringify([messageId, card.startQuote]);
  }

  async function feedbackPick(
    card: AssistantPickCard, eventType: "more_like" | "not_interested", messageId: string, canSuggest: boolean,
  ) {
    const rec = asRec(card);
    const key = recommendationKey(rec);
    const more = eventType === "more_like";
    if (savingPreference(rec) || (more && choices.liked(key, card.startQuote))) return;
    const quote = card.startQuote?.trim() || "";
    const saved = await choices.save(key, more ? quote : null, async () => {
      const res = await savePreference(rec, eventType);
      if (res === "failed") notify(t("briefing.savedMuteError"), "error");
      return res === "saved";
    });
    if (!saved) return;
    if (!more) {
      notify(t("assistant.pickFew"));
      const step = assistantNextStep();
      if (step?.targetKind === rec.kind && step.targetId === rec.id) void refreshAssistantNextStep();
    } else if (canSuggest && !card.isExternal && card.kind === "article" && quote) {
      void related.load(key, relatedOwner(messageId, card), card.id, quote,
        () => assistantMessages().some((m) => m.id === messageId
          && m.picks?.some((item) => item.id === card.id && item.startQuote === card.startQuote)),
        () => notify(t("assistant.pickMany")));
    } else notify(t("assistant.pickMany"));
  }

  function renderPickCard(card: AssistantPickCard, question: string, messageId: string, canSuggest: boolean, sourceNumber?: number) {
    if (card.actionKind === "study_source") {
      return <StudySource card={card} open={() => void props.onOpenPick(card)} number={sourceNumber} />;
    }
    if (card.actionKind === "compare_source") {
      return (
        <View testID={`assistant-compare-open-${card.id}`} role="button"
          onPress={() => void props.onOpenPick(card)}
          style={{ cursor: "pointer" }} class="rounded-xl border border-border bg-card p-3 gap-1.5 active:opacity-80">
          <Text class="text-[12px] leading-[18px] font-medium text-muted-foreground line-clamp-2">{card.titleZh || card.title}</Text>
          <Text
            class="text-foreground"
            style={{
              fontFamily: resolveFontFamily(companionPrefs().assistantFont),
              fontSize: Math.max(13, companionPrefs().assistantFontSize - 0.5),
              lineHeight: Math.round(Math.max(13, companionPrefs().assistantFontSize - 0.5) * 1.6),
            }}
          >
            {card.startQuote}
          </Text>
          <View class="flex-row flex-wrap gap-2 items-center justify-between">
            <Text class="text-[11px] leading-[16px] text-muted-foreground line-clamp-1">{card.sourceName}</Text>
            <Text class="text-[12px] leading-[17px] font-medium text-sip-accent">{t("assistant.compareOpen")}</Text>
          </View>
        </View>
      );
    }
    const rec = asRec(card);
    const key = recommendationKey(rec);
    const saved = () => choices.liked(key, card.startQuote);
    const badge =
      card.kind === "book"
        ? { label: t("foryou.filterBook"), icon: BookOpen }
        : card.kind === "media"
          ? { label: t("foryou.filterMedia"), icon: Tv }
          : { label: t("foryou.filterArticle"), icon: Rss };

    return (
      <If when={!choices.hidden(key)}>
        <View class="rounded-xl border border-border/80 bg-card/90 px-3 py-2.5 gap-1.5">
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-1 min-w-0 flex-row items-center flex-wrap gap-1.5">
              <View class="flex-row items-center gap-1 rounded-md bg-muted px-1.5 py-0.5">
                <Ico icon={badge.icon} size={11} class="text-muted-foreground" />
                <Text class="text-[10.5px] font-medium text-muted-foreground">
                  {badge.label}
                </Text>
              </View>
              <If when={Boolean(card.isExternal || card.reasonTag)}>
                <View class="rounded-md bg-sip-dot/10 px-1.5 py-0.5">
                  <Text class="text-[10.5px] font-medium text-sip-accent">
                    {card.isExternal ? t("assistant.pickOther") : card.reasonTag}
                  </Text>
                </View>
              </If>
              <If when={Boolean(card.sampleOnly || card.estimatedMinutes)}>
                <Text class="text-[11px] text-muted-foreground">
                  {card.sampleOnly ? t("assistant.pickSample")
                    : card.kind === "media" && card.progress > 0
                      ? t("assistant.pickLeft", { minutes: card.estimatedMinutes || 1 })
                      : t("assistant.pickMinutes", { minutes: card.estimatedMinutes || 1 })}
                </Text>
              </If>
              <Text class="text-[11px] text-muted-foreground line-clamp-1">
                {card.sourceName}
                {card.durationSec ? ` · ${formatDuration(card.durationSec)}` : ""}
              </Text>
            </View>
            <View class="flex-row items-center gap-0.5" style={{ flexShrink: 0 }}>
              <View
                testID={"assistant-pick-like-" + card.id}
                onPress={() => void feedbackPick(card, "more_like", messageId, canSuggest)}
                role="button"
                accessibilityLabel={saved() ? t("assistant.nextStepMoreLikeDone") : t("assistant.nextStepMoreLike")}
                accessibilityState={{ disabled: savingPreference(rec) || choices.saving(key) || saved() }}
                tooltip={<SipTooltip label={() => saved() ? t("assistant.nextStepMoreLikeDone") : t("assistant.nextStepMoreLike")} />}
                style={{ cursor: "pointer", width: 24, height: 24 }}
                class={
                  saved()
                    ? "rounded-md items-center justify-center bg-sip-dot/10"
                    : "rounded-md items-center justify-center hover:bg-accent active:opacity-75"
                }
              >
                <Ico
                  icon={Heart}
                  size={12.5}
                  class={saved() ? SIP_ACCENT.text : "text-muted-foreground"}
                />
              </View>
              <View
                testID={"assistant-pick-less-" + card.id}
                onPress={() => void feedbackPick(card, "not_interested", messageId, canSuggest)}
                role="button"
                accessibilityLabel={t("assistant.nextStepLessLike")}
                accessibilityState={{ disabled: savingPreference(rec) || choices.saving(key) }}
                tooltip={<SipTooltip label={() => t("assistant.nextStepLessLike")} />}
                style={{ cursor: "pointer", width: 24, height: 24 }}
                class="rounded-md items-center justify-center hover:bg-accent active:opacity-75"
              >
                <Ico icon={EyeOff} size={12.5} class="text-muted-foreground" />
              </View>
            </View>
          </View>

          <View
            onPress={() => void props.onOpenPick(card)}
            role="button"
            style={{ cursor: "pointer" }}
            class="flex-row items-start gap-2.5 active:opacity-80"
          >
            <If
              when={Boolean(
                sipSettings().showThumbnails !== false &&
                card.cover?.trim() &&
                !brokenPickCovers()[card.cover.trim()]
              )}
            >
              <View
                style={{
                  width: card.kind === "book" ? 36 : 48,
                  height: card.kind === "book" ? 50 : 48,
                  borderRadius: card.kind === "book" ? 6 : 8,
                  flexShrink: 0,
                  overflow: "hidden",
                }}
                class="bg-muted border border-border/45"
              >
                <Image
                  src={card.cover!.trim()}
                  onError={() => {
                    const src = card.cover?.trim();
                    if (src) brokenPickCovers.set({ ...brokenPickCovers(), [src]: true });
                  }}
                  style={{
                    width: card.kind === "book" ? 36 : 48,
                    height: card.kind === "book" ? 50 : 48,
                    objectFit: "cover",
                  }}
                />
              </View>
            </If>
            <View class="flex-1 min-w-0 gap-1">
              <Text class="text-[13.5px] font-semibold leading-[20px] text-foreground line-clamp-2">
                {card.titleZh || card.title}
              </Text>
              <If when={Boolean(card.startQuote || (card.summary && card.summary !== card.reasonDetail))}>
                <Text testID={"assistant-pick-text-" + card.id}
                  class={question ? "text-[13px] leading-[20px] text-foreground/85" : "text-[12.5px] leading-[19px] text-muted-foreground line-clamp-2"}>
                  {card.startQuote || card.summary}
                </Text>
              </If>
              <If when={Boolean(card.reasonDetail && card.reasonDetail !== card.reasonTag)}>
                <Text class="text-[11.5px] leading-[17px] text-muted-foreground line-clamp-1">{card.reasonDetail}</Text>
              </If>
            </View>
          </View>

          <If when={Boolean(question)}>
            <View class="flex-row items-center gap-2">
              <Text class="flex-1 text-[12.5px] leading-[19px] text-foreground">{question}</Text>
              <SipButton testID={"assistant-pick-discuss-" + card.id}
                size="xs" variant="ghost" label={() => t("assistant.nextStepDiscuss")}
                disabled={assistantBusy}
                onPress={() => props.onDiscuss(question, passageStudy(card.id, card))} />
            </View>
          </If>
          <View class="flex-row items-center gap-1.5 pt-0.5">
            <View
              testID={`assistant-pick-open-${card.id}`}
              onPress={() => void props.onOpenPick(card)}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-1 rounded-md bg-secondary hover:bg-accent px-2.5 py-1 active:opacity-75"
            >
              <Text class="text-[11px] font-medium text-foreground">
                {card.isExternal ? t("assistant.pickPreview") : card.startQuote ? t("assistant.pickStart") : t("assistant.nextStepOpenRead")}
              </Text>
            </View>
            <If
              when={Boolean(
                (card.url || card.actionUrl)?.startsWith("http") &&
                  !card.isExternal &&
                  !isRawFeedUrl(card.url || card.actionUrl || "")
              )}
            >
              <View
                onPress={() => void openUrl((card.url || card.actionUrl)!)}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1 rounded-md hover:bg-accent px-2 py-1 active:opacity-75"
              >
                <Text class="text-[11px] text-muted-foreground">{t("assistant.pickLink")}</Text>
              </View>
            </If>
          </View>
          <AssistantRelatedPassage pick={() => related.get(key, relatedOwner(messageId, card))}
            original={() => !card.isExternal && card.kind === "article" ? passageStudy(card.id, card) : undefined}
            testID={() => "assistant-related-pick-" + card.id} onOpen={props.onOpenPick}
            onDiscuss={props.onDiscuss} discussionBusy={() => assistantBusy() || savingPreference(rec) || choices.saving(key)} />
        </View>
      </If>
    );
  }

  function interruptionControls(msg: AssistantChatRow) {
    const pending = msg.interruption;
    if (!pending) return null;
    const details = signal(false);
    const guidance = classifyAiError(pending.detail);
    const action = () => {
      if (pending.intent) return t("assistant.retryAnswer");
      return props.hasDraft() ? t("assistant.copyQuestion") : t("assistant.editQuestion");
    };
    const status = () => {
      if (pending.reason === "stopped") return t("assistant.replyStopped");
      return msg.content ? t("assistant.replyInterrupted") : t("assistant.replyMissing");
    };
    return (
      <View class="gap-1">
        <View class="flex-row items-center flex-wrap gap-2">
          <Text class="text-[12px] text-muted-foreground">{status()}</Text>
          <SipButton testID={"assistant-recover-" + msg.id} size="xs" variant="secondary"
            label={action} icon={pending.intent ? RotateCcw : undefined} disabled={assistantBusy}
            onPress={() => props.onRecover(msg)} />
          <If when={!!guidance}>
            <SipButton size="xs" variant="ghost"
              label={() => guidance?.kind === "relogin" ? t("assistant.reconnect") : t("assistant.configureModel")}
              onPress={() => guidance && openAiProviderSettings(guidance.providerId, guidance.subTab)} />
          </If>
          <If when={!!pending.detail}>
            <SipButton testID={"assistant-info-" + msg.id} size="xs" variant="ghost"
              label={() => details() ? t("assistant.hideReason") : t("assistant.showReason")}
              onPress={() => details.set(!details())} />
          </If>
        </View>
        <If when={details()}>
          <Text class="text-[12px] leading-[18px] text-muted-foreground">{pending.detail || ""}</Text>
        </If>
      </View>
    );
  }

  const assistantLinkContextMenu = computed(() => [
    { id: "openLink", label: t("assistant.linkOpenInSip") },
    { id: "copyLink", label: t("assistant.linkCopyOriginal") },
    { id: "copy" },
  ]);

  function prepareMessageLinks(
    raw: string,
    streaming: boolean,
    mediaContext?: AssistantMediaTimestampContext
  ) {
    return prepareAssistantMarkdown(raw, {
      streaming,
      mediaContext,
      bareFeedLabel: t("assistant.linkBareFeedLabel"),
      formatHint: (classified, title) => {
        if (classified.type === "preview") {
          if (classified.target.kind === "media") return t("assistant.linkHintPreviewMedia", { title });
          if (classified.target.kind === "social") return t("assistant.linkHintPreviewSocial", { title });
          return t("assistant.linkHintPreviewRss", { title });
        }
        if (classified.type === "discover_book") {
          return t("assistant.linkHintDiscoverBook", { title });
        }
        if (classified.type === "play_media") {
          return t("assistant.linkHintPlayMedia", {
            time: formatClock(classified.seconds),
            title: title || "",
          });
        }
        if (classified.type === "open") {
          if (classified.kind === "media") return t("assistant.linkHintOpenMedia", { title });
          if (classified.kind === "book") return t("assistant.linkHintOpenBook", { title });
          if (classified.kind === "highlight") return t("assistant.linkHintOpenHighlight", { title });
          return t("assistant.linkHintOpenArticle", { title });
        }
        return t("assistant.linkHintPreviewArticle", { title });
      },
    });
  }

  const preparedStream = computed(() => {
    if (!assistantBusy()) return null;
    const text = assistantStreamText();
    const msgs = assistantMessages();
    const mediaContext = resolveAssistantMessageMediaContext(
      msgs,
      msgs.length,
      episodes(),
      text
    );
    return prepareMessageLinks(text, true, mediaContext);
  });

  function renderMessage(msg: AssistantChatRow, index: () => number) {
    if (msg.role === "user") {
      return <AiUserMessageBubble
        content={() => msg.content}
        sourceQuote={() => msg.studyQuote}
        fullSourceQuote
        onReuse={props.onReusePrompt}
        onRetry={props.onRetryPrompt}
        retryDisabled={assistantBusy}
        fontSize={() => Math.max(13, companionPrefs().assistantFontSize - 1)}
        lineHeight={() => Math.round(Math.max(13, companionPrefs().assistantFontSize - 1) * 1.6)}
        fontFamily={() => resolveFontFamily(companionPrefs().assistantFont)}
        onSourceToggle={() => chatScroll.pauseForJump()}
        onSourceFold={() => chatScroll.scrollToTurn(index(), false)}
      />;
    }
    const preparedMsg = computed(() => {
      const msgs = assistantMessages();
      const mediaContext = resolveAssistantMessageMediaContext(msgs, index(), episodes());
      return prepareMessageLinks(msg.content, false, mediaContext);
    });
    const picks = msg.picks?.map(localizedPick);
    const pairedSources = picks?.length === 2 && picks.every((card) => card.actionKind === "study_source");
    const key = singlePickQuestionKey(picks);
    const question = key ? t(key) : "";
    const avatarSrc = resolveAssistantAvatarSource(
      msg.personaAvatar || activeAssistantPersona().avatar
    );
    const speakerName = msg.personaName || activeAssistantPersona().name;
    const showBadge = msg.kind === "heartbeat_pick" || msg.kind === "heartbeat_summary";

    return (
      <View class="self-stretch gap-2 py-1">
        <View class="flex-row items-center gap-2">
          <View
            style={{ width: 24, height: 24, flexShrink: 0 }}
            class="rounded-full overflow-hidden border border-border/70 bg-muted"
          >
            <Image src={avatarSrc} style={{ width: 24, height: 24 }} class="object-cover" />
          </View>
          <Text class="text-[12.5px] font-semibold text-foreground">{speakerName}</Text>
          <If when={showBadge}>
            <View class="rounded-md bg-secondary border border-border px-1.5 py-0.5">
              <Text class="text-[10.5px] text-muted-foreground">
                {msg.kind === "heartbeat_summary" ? t("assistant.summaryBadge") : t("assistant.pickBadge")}
              </Text>
            </View>
          </If>
          <If when={Boolean(msg.memoryDiff)}>
            <View class="rounded-md bg-sip-dot/10 px-1.5 py-0.5">
              <Text class="text-[10.5px] font-medium text-sip-accent">
                {msg.memoryDiff}
              </Text>
            </View>
          </If>
        </View>

        <View class="pl-8 gap-2.5">
          <If when={Boolean(msg.toolCalls && msg.toolCalls.length > 0)}>
            <View class="flex-row flex-wrap gap-1.5">
              {(msg.toolCalls ?? []).map((tc) => (
                <View class="flex-row items-center gap-1 rounded-md border border-border bg-secondary/60 px-2 py-0.5">
                  <Ico
                    icon={Check}
                    size={10.5}
                    class={tc.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-500"}
                  />
                  <Text class="text-[11px] text-muted-foreground">
                    {tc.summary && tc.summary !== tc.label
                      ? `${tc.label} · ${tc.summary}`
                      : tc.label}
                  </Text>
                </View>
              ))}
            </View>
          </If>

          <If when={Boolean(msg.content)}>
            <AiArtifactMessage
              markdown={() => preparedMsg().markdown}
              selectable
              cardScope={{
                surface: "assistant",
                scopeId: assistantSessionId(),
                messageId: msg.id,
                sourceTitle: speakerName,
                preview: Boolean(msg.interruption),
              }}
              onDiscussItem={(prompt) => props.onDiscuss(prompt)}
              onOpenImageRedraw={props.onOpenImageRedraw}
              onSelectionChange={props.onSelectionChange}
              onLinkPress={({ url }) => {
                const entry = preparedMsg().links.get(url);
                void props.onLink(entry?.rawUrl ?? url, entry?.title);
              }}
              contextMenu={assistantLinkContextMenu()}
              onContextMenuSelect={(e) => {
                if (e.id === "copyLink" && e.url) {
                  const entry = preparedMsg().links.get(e.url);
                  if (entry) {
                    void Clipboard.writeText(entry.copyUrl).catch(() => {});
                  }
                }
              }}
              fontFamily={() => companionPrefs().assistantFont}
              styles={assistantMarkdownStyles()}
              class="text-foreground"
            />
          </If>
          <If when={Boolean(msg.refs?.length && props.onOpenRef)}>
            <AssistantResourceCards
              refs={() => msg.refs ?? []}
              onSourceLink={msg.kind === "heartbeat_nudge" ? props.onLink : undefined}
              onOpenRef={(ref) => props.onOpenRef?.(ref)}
              onPlayRef={(ref) => props.onPlayRef?.(ref)}
            />
          </If>
          <If when={Boolean(picks?.length)}>
            <View class="gap-2 pt-0.5">
              {(picks ?? []).map((card, i) => renderPickCard(
                card, question, msg.id, msg.kind === "heartbeat_pick" || (!msg.model && Boolean(question)),
                pairedSources ? i + 1 : undefined,
              ))}
            </View>
          </If>

          <If when={!!msg.memorySources && !msg.interruption}>
            <AssistantMemorySources onLink={props.onLink} id={msg.id} sources={msg.memorySources ?? []} select={props.selectSource} />
          </If>
          <If when={!msg.interruption} else={interruptionControls(msg)}>
            <AiAnswerActionBar
              modelLabel={() => msg.model || (msg.kind === "heartbeat_summary" ? t("assistant.localReview") : t("assistant.localSelection"))}
              content={() => assistantAnswerText({ content: msg.content, picks, refs: msg.refs, kind: msg.kind }, question, "markdown")}
              speechContent={() => assistantAnswerText({ content: msg.content, picks, refs: msg.refs, kind: msg.kind }, question, "speech")}
              readAloudOwnerId={() => `assistant:${msg.id}`}
            />
          </If>
        </View>
      </View>
    );
  }

  return (
    <>
    <If when={props.studyAfter() === ""}>{props.renderStudy()}</If>
    <Each of={assistantMessages()}>
      {(msg, idx) => (
        <>
        <View
          testID={`assistant-turn-${msg().id}`}
          class="w-full"
          style={{ maxWidth: companionPrefs().assistantMaxWidth }}
          ref={(r) => {
            if (idx() === latestUserIdx()) chatScroll.anchorRef(r);
          }}
          onLayout={(e) => {
            chatScroll.onTurnLayout(idx(), e);
            props.onMessageLayout(msg().sendKey || msg().id, e.bounds.origin.y);
            if (idx() === latestUserIdx()) chatScroll.onAnchorLayout(e);
          }}
        >
          {renderMessage(msg(), idx)}
        </View>
        <If when={props.studyAfter() === msg().id}>{props.renderStudy()}</If>
        </>
      )}
    </Each>

    {/* Streaming Response */}
    <If when={assistantBusy()}>
      <View class="w-full" style={{ maxWidth: companionPrefs().assistantMaxWidth }}>
        <If
          when={assistantStreamText().length > 0}
          else={
            <AiThinkingPill
              testID="assistant-thinking-pill"
              label={(sec, seed) => {
                const live = assistantStatusText().trim();
                if (live) return live;
                return pickAssistantThinkingLine({
                  personaId: activeAssistantPersona().templateId || activeAssistantPersona().id,
                  mode: "chat",
                  elapsedSec: sec,
                  seed,
                  locale: resolvedUiLocale(),
                });
              }}
              steps={() => {
                const live = assistantStatusText().trim();
                const base = [t("assistant.readingProgress"), t("assistant.lookingForLinks")];
                return live ? [live, ...base] : base;
              }}
            />
          }
        >
          <View class="self-stretch gap-2 py-1">
            <View class="flex-row items-center gap-2">
              <View
                style={{ width: 24, height: 24 }}
                class="rounded-full overflow-hidden border border-border/70"
              >
                <Image
                  src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                  style={{ width: 24, height: 24 }}
                  class="object-cover"
                />
              </View>
              <Text class="text-[12.5px] font-semibold text-foreground">
                {activeAssistantPersona().name}
              </Text>
            </View>
            <View class="pl-8">
              <AiArtifactMessage
                markdown={() => preparedStream()?.markdown ?? assistantStreamText()}
                streaming={() => true}
                streamingCaret={<AiStreamCaret />}
                selectable
                cardScope={{
                  surface: "assistant",
                  scopeId: assistantSessionId(),
                  messageId: assistantStreamMessageId() || "stream",
                  sourceTitle: activeAssistantPersona().name,
                  preview: true,
                }}
                onDiscussItem={(prompt) => props.onDiscuss(prompt)}
                onOpenImageRedraw={props.onOpenImageRedraw}
                onLinkPress={({ url }) => {
                  const entry = preparedStream()?.links.get(url);
                  void props.onLink(entry?.rawUrl ?? url, entry?.title);
                }}
                contextMenu={assistantLinkContextMenu()}
                onContextMenuSelect={(e) => {
                  if (e.id === "copyLink" && e.url) {
                    const entry = preparedStream()?.links.get(e.url);
                    if (entry) {
                      void Clipboard.writeText(entry.copyUrl).catch(() => {});
                    }
                  }
                }}
                fontFamily={() => companionPrefs().assistantFont}
                styles={assistantMarkdownStyles()}
                class="text-foreground"
              />
            </View>
          </View>
        </If>
      </View>
    </If>

    {/* Inline Heartbeat Picking Status */}
    <If when={assistantHeartbeatBusy() && !assistantBusy()}>
      <View class="w-full" style={{ maxWidth: companionPrefs().assistantMaxWidth }}>
        <AiThinkingPill
          testID="assistant-picking-pill"
          label={(sec, seed) =>
            pickAssistantThinkingLine({
              personaId: activeAssistantPersona().templateId || activeAssistantPersona().id,
              mode: "picks",
              elapsedSec: sec,
              seed,
              locale: resolvedUiLocale(),
            })
          }
          steps={() => [t("assistant.readingProgress"), t("assistant.screening")]}
        />
      </View>
    </If>

    </>
  );
}
