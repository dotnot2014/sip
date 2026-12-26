/**
 * [INPUT]: appStore 提供排版偏好。voiceInputActive 标明听写占用。输入框用当前会话标识隔离听写。assistantStudySession 提供建议卡和草稿。对话与选读共用原文导航和滚动控制器。
 * [OUTPUT]: 按原消息定位。绘图完成后提交素材来源。新建和恢复独立对话。绘图追问优先取选文或上一条回答。顶栏可调整字体、字号和宽度。支持 /画图、画图模式、自然语言直出生图与内联进度/重画弹窗。切换助理关闭弹窗后在对话流底部呈现接班问候与 2 个可点话题按钮。支持选中 AI 回复弹出引用追问 / 存笔记 / 复制浮条。仅在读者发起后插入练习。听写、编辑和题卡作答时取消在途自动提醒。原文往返恢复聊天位置和作答。Tab 填入建议，发送前可编辑。用户气泡支持复制、填回输入框和重新发送。
 * [POS]: SipShell 的学习助理页面。角色、偏好和输入框独立于对话滚动区。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Clipboard, computed, effect, Image, openUrl, Scroll, signal, Text, View, type InputRef, type ScrollRef, type ViewRef } from "nsh";
import { sipApi } from "../api/client";
import {
  activeAssistantPersona, actOnAssistantNextStep, assistantNextStep, refreshAssistantNextStep,
  appendAssistantLocalTurn, assistantSessionId, switchAssistantSession, switchingSession,
  askLearningAssistant, assistantPrediction, dismissAssistantPrediction,
  type AssistantChatRow,
  retryAssistantStudy,
  assistantBusy,
  assistantConfig,
  assistantHandoverGreeting,
  assistantHeartbeatBusy,
  dismissAssistantHandover,
  setAssistantWriting,
  assistantMemoryModalOpen,
  assistantMessages,
  assistantPersonaModalOpen,
  clearLearningAssistant,
  markAssistantSeen,
  stopLearningAssistant,
} from "../store/assistant";
import {
  escapeDismissTick,
  focusArticlePassage,
  highlights,
  openHighlightFromCommand,
  notify,
  openDiscoverBookFromCommand,
  activeChannel,
  activeArticle,
  activeEpisodeDetail,
  companionPrefs,
  openEpisodeFromCommand,
  openPreviewArticle,
  openRecommendationDetail,
  pendingAssistantPreview,
  pushReaderReturn,
  resetTypographyScope,
  saveHighlight,
  selectChannel,
  sidebarVisible,
  updateCompanionPrefs,
  type AssistantDensity,
} from "../store/appStore";
import { openBookReader, parseBookDeepLink } from "../store/bookStore";
import { playEpisodeInMiniPlayer } from "../store/globalAudio";
import type { AssistantNextStep, AssistantStudy, AssistantPickCard, AssistantResourceRef, DiscoverPreviewTarget } from "../types";
import { localizedPick } from "../utils/assistantPickReason";
import { classifyAssistantLink } from "../utils/assistantLinks";
import { AssistantConversation } from "./AssistantConversation";
import { createAssistantRelatedPassageSession } from "./AssistantRelatedPassage";
import { AssistantOnboarding } from "./AssistantOnboarding";
import { AssistantStudyCard } from "./AssistantStudyCard";
import { voiceInputActive } from "./voiceInput";
import { createAssistantStudySession, localStudyRequest } from "./assistantStudySession";
import { resolveAssistantAvatarSource } from "../utils/assistantPersonas";
import type { AssistantHandoverTopic } from "../utils/assistantHandover";
import { resolveFontFamily } from "../utils/fonts";
import { t } from "../utils/i18n";
import { SIP_LAYOUT } from "../utils/tokens";
import { TOP_ANCHOR_PADDING_PX } from "../utils/scrollFollowIntent";
import {
  AiAnswerSelectionPill,
  AiChatFindBar,
  AiScrollToBottomPill,
  AiUnifiedComposer,
  createAiAnswerSelectionState,
  createChatAutoScroll,
  detectImageIntent,
  parseImageCommand,
  type AiComposerMode,
  type ChatAutoScrollController,
} from "./AiChatPrimitives";
import { formatQuotedFollowUp } from "../utils/chatInteractions";
import { ImageGenErrorCard, ImageGenProgressBar } from "./AiImageArtifactCard";
import { ImageGenSetupDialog } from "./ImageGenSetupDialog";
import { useChatImageGen } from "../utils/useChatImageGen";
import { getImageStylePreset, normalizeInfographicStyle, type AiImageArtifactData } from "../utils/imageArtifacts";
import { AssistantMemoryModal } from "./AssistantMemoryModal";
import { AssistantPersonaModal } from "./AssistantPersonaModal";
import { FontChipStrip } from "./FontPicker";
import { Popup, popupAnchor } from "./Popup";
import { sipButtonTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import {
  BookOpen,
  ChevronDown,
  Compass,
  Feather,
  Headphones,
  Highlighter,
  Ico,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  X,
} from "./Icons";
import { assistantImageSource } from "../utils/assistantImage";
import { AssistantSessionsMenu } from "./AssistantSessionsMenu";
import { SipButton } from "./SipButton";
import { SipSegmentedControl } from "./SipChrome";
import { SipTooltip } from "./SipTooltip";
import { PreviewDrawer } from "./PreviewDrawer";

type StudyPosition = { messageId: string; offset: number };
let pendingStudyPosition: StudyPosition | null = null;
let retainedDraft = "";
const sessionDrafts = new Map<string, string>();
const studySession = createAssistantStudySession();
const relatedSession = createAssistantRelatedPassageSession();

let singletonAssistantScroll: ChatAutoScrollController | null = null;

/** Shared module-level scroll controller so returning to the assistant restores exact conversation offset. */
export function getAssistantChatScroll(): ChatAutoScrollController {
  if (!singletonAssistantScroll) {
    singletonAssistantScroll = createChatAutoScroll({
      isStreaming: () => assistantBusy() || assistantHeartbeatBusy(),
    });
  }
  return singletonAssistantScroll;
}

export function resetAssistantChatScrollForTest(): void {
  singletonAssistantScroll?.dispose();
  singletonAssistantScroll = null;
  pendingStudyPosition = null;
  retainedDraft = "";
  sessionDrafts.clear();
  studySession.reset();
  relatedSession.reset();
}

export function LearningAssistantView() {
  const draft = signal(retainedDraft);
  const available = signal(680);
  const compact = () => available() < 630;
  const tiny = () => available() < 395;
  const composerMode = signal<AiComposerMode>("ask");
  const assistantAnswerSelection = createAiAnswerSelectionState();
  const assistantAttachedQuote = signal<string | null>(null);
  let composerInputRef: InputRef | null = null;
  const assistantImageGen = useChatImageGen(() => "assistant:" + assistantSessionId());
  const textOnly = signal(false);
  function imagePlan(raw: string, quote: string | null) {
    const direct = detectImageIntent(raw);
    const drawing = composerMode() === "draw";
    const source = assistantImageSource(parseImageCommand(raw) || raw, quote, assistantMessages(), drawing);
    if (source === null) return null;
    if (!source && !drawing && direct.mode !== "direct") return;
    return {
      prompt: source || (direct.mode === "direct" ? direct.prompt : raw),
      label: source ? (quote ? t("assistant.drawQuote") : t("assistant.drawLast")) : t("assistant.drawPrompt"),
      contextual: Boolean(source),
    };
  }
  const imageLabel = computed(() => imagePlan(draft().trim(), assistantAttachedQuote())?.label || "");
  const redrawImageTarget = signal<AiImageArtifactData | null>(null);
  const findOpen = signal(false);
  const aaAnchor = popupAnchor();
  const aaOpen = signal(false);
  const maxWidth = () => companionPrefs().assistantMaxWidth;
  const surface = () =>
    companionPrefs().assistantPaper === "paper"
      ? "bg-[#FBF8F1] dark:bg-[#141311]"
      : companionPrefs().assistantPaper === "mist"
        ? "bg-muted"
        : "bg-background";
  const findQuery = signal("");
  const findMessageId = signal<string | null>(null);
  const findMatches = computed(() => {
    const query = findQuery().trim().toLowerCase();
    if (!query) return [];
    return assistantMessages().flatMap((message, index) => {
      const cards = (message.picks ?? []).map(localizedPick).flatMap((pick) => [
        pick.titleZh || pick.title, pick.sourceName, pick.startQuote || pick.summary, pick.reasonTag, pick.reasonDetail,
      ]);
      return [message.content, ...cards].some((text) => text?.toLowerCase().includes(query))
        ? [{ id: message.id, index }] : [];
    });
  });
  const findIndex = () => findMatches().findIndex((match) => match.id === findMessageId());
  const previewTarget = signal<DiscoverPreviewTarget | null>(null);
  const previewingUrl = signal(false);
  const openingStep = signal<string | null>(null);
  let mounted = true;
  cleanup(() => {
    setAssistantWriting(false);
    mounted = false;
    retainedDraft = draft();
  });

  const chatScroll = getAssistantChatScroll();
  effect(() => chatScroll.syncScope("assistant:" + assistantSessionId()));
  let viewport: ScrollRef | null = null;
  let offsetY = 0;
  const messagePositions = new Map<string, number>();
  let resumePosition = pendingStudyPosition;
  pendingStudyPosition = null;
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { if (resumeTimer !== undefined) clearTimeout(resumeTimer); });

  function jumpToFindMatch(position: number, animated: boolean) {
    const match = findMatches()[position];
    if (!match) return;
    findMessageId.set(match.id);
    resumePosition = null;
    chatScroll.scrollToTurn(match.index, animated);
  }

  function changeFindQuery(query: string) {
    findQuery.set(query);
    findMessageId.set(null);
    jumpToFindMatch(0, false);
  }

  function stepFind(delta: -1 | 1) {
    const count = findMatches().length;
    if (!count) return;
    const index = findIndex();
    const next = index < 0 ? (delta > 0 ? 0 : count - 1) : (index + delta + count) % count;
    jumpToFindMatch(next, true);
  }

  function conversationPosition(): StudyPosition | null {
    // 第一轮问题会停在顶部留白下方。以同一留白找回它，保留像素取整的余量。
    const edge = offsetY + TOP_ANCHOR_PADDING_PX + 1;
    const message = assistantMessages().findLast((entry) => (messagePositions.get(entry.id) ?? Infinity) <= edge);
    return message ? { messageId: message.id, offset: offsetY - messagePositions.get(message.id)! } : null;
  }

  function rememberMessagePosition(id: string, y: number) {
    messagePositions.set(id, y);
    if (resumePosition?.messageId !== id) return;
    if (resumeTimer !== undefined) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
      const next = resumePosition;
      if (!next || !viewport) return;
      resumePosition = null;
      chatScroll.pauseForJump();
      viewport.scrollTo({ y: Math.max(0, (messagePositions.get(id) ?? y) + next.offset), animated: false });
    }, 100);
  }

  effect(() => {
    chatScroll.syncTurnCount(assistantMessages().length);
  });

  effect(() => {
    const pending = pendingAssistantPreview();
    if (pending) {
      previewTarget.set(pending);
      pendingAssistantPreview.set(null);
    }
  });

  function pushAssistantReturn() {
    const name = activeAssistantPersona().name || "学习助理";
    pushReaderReturn({
      articleId: "__assistant__",
      title: name,
      channel: { mode: "assistant", label: name },
    });
  }

  let lastAssistantEsc = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick !== lastAssistantEsc) {
      lastAssistantEsc = tick;
      assistantAnswerSelection.dismiss();
      if (previewTarget()) {
        previewTarget.set(null);
      } else if (aaOpen()) {
        aaOpen.set(false);
      }
    }
  });

  effect(() => {
    void markAssistantSeen();
  });

  const needsOnboarding = computed(() => !assistantConfig().onboarded);
  let studyPanel: ViewRef | null = null;
  let revealStudy = false;
  let revealTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { if (revealTimer !== undefined) clearTimeout(revealTimer); });

  let lastHandoverId = "";
  let handoverScrollTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => { if (handoverScrollTimer !== undefined) clearTimeout(handoverScrollTimer); });
  effect(() => {
    const greeting = assistantHandoverGreeting();
    if (!greeting || greeting.id === lastHandoverId) return;
    lastHandoverId = greeting.id;
    if (handoverScrollTimer !== undefined) clearTimeout(handoverScrollTimer);
    handoverScrollTimer = setTimeout(() => {
      if (mounted) chatScroll.jumpToBottom(true);
    }, 40);
  });

  function handoverTopicIcon(icon: AssistantHandoverTopic["icon"]) {
    switch (icon) {
      case "book": return BookOpen;
      case "highlight": return Highlighter;
      case "media": return Headphones;
      case "compass": return Compass;
      default: return MessageSquare;
    }
  }

  async function handleHandoverTopic(topic: AssistantHandoverTopic) {
    if (assistantBusy()) return;
    dismissAssistantHandover();
    if (topic.kind === "daily") {
      if (!assistantNextStep()) await refreshAssistantNextStep();
      if (!mounted) return;
      if (assistantNextStep()) {
        studySession.showDaily();
        showStudy(false);
        return;
      }
    }
    await submitPrompt(topic.prompt);
  }

  function showStudy(selected: boolean) {
    dismissAssistantHandover();
    resumePosition = null;
    if (selected) {
      previewTarget.set(null);
      findOpen.set(false);
    }
    dismissAssistantPrediction();
    revealStudy = true;
    studySession.afterMessage.set(assistantMessages().at(-1)?.id ?? "");
    chatScroll.jumpToBottom(false);
    // 同一条划线只更新了译文时不会重复触发布局。
    if (revealTimer !== undefined) clearTimeout(revealTimer);
    revealTimer = setTimeout(focusStudy, 90);
  }

  function focusStudy() {
    if (!revealStudy || !studyPanel || !mounted) return;
    revealStudy = false;
    chatScroll.pauseForJump();
    studyPanel.reveal({ vertical: "start", animated: false });
  }

  const studyNotice = signal("");
  const studyStep = () => (studySession.dailyVisible() ? assistantNextStep() : null);

  // -- 听写尚未转成文字时，助理也要等读者说完。只看当前题，忽略已收起的作答。 --
  effect(() => {
    setAssistantWriting(voiceInputActive() || Boolean(draft().trim()) || studySession.hasAnswerDraft(studyStep()));
  });

  const studyAfter = computed(() => {
    if (needsOnboarding() || (!studyStep() && !studyNotice())) return null;
    const id = studySession.afterMessage();
    return id && assistantMessages().some(msg => msg.id === id) ? id : "";
  });

  function renderStudy() {
    return (
      <View class="w-full" style={{ maxWidth: maxWidth() }} ref={ref => { studyPanel = ref; }}
        onLayout={focusStudy}>
        <If when={Boolean(studyStep())}>
          <AssistantStudyCard
            getStep={() => studyStep()!}
            session={studySession}
            opening={() => Boolean(openingStep())}
            onOpen={openNextStepTarget}
            onOpenPick={openPickCard} relatedSession={relatedSession}
            onDiscuss={submitPrompt}
          />
        </If>
        <If when={Boolean(studyNotice())}>
          <Text testID="assistant-practice-notice" class="text-[13px] leading-[20px] text-muted-foreground">{studyNotice()}</Text>
        </If>
      </View>
    );
  }

  function saveAssistantSnippetAsNote(text: string) {
    const snippet = text.trim();
    if (!snippet) return;
    const personaName = activeAssistantPersona().name || "学习助理";
    void saveHighlight(
      {
        sourceKind: "article",
        sourceId: "",
        sourceTitle: `${personaName} · 学习助理笔记`,
        sourceAuthor: personaName,
        sourceUrl: "",
        quoteOrig: snippet,
        note: "",
      },
      "已存为笔记"
    );
  }

  async function selectSession(target: string, messageId?: string) {
    if (target === assistantSessionId() && messageId) {
      const index = assistantMessages().findIndex(m => m.id === messageId);
      if (index < 0) notify(t("recall.unavailable"));
      else chatScroll.scrollToTurn(index, true);
      return;
    }
    if (voiceInputActive() || assistantImageGen.busy() || openingStep()
        || studySession.hasAnswerDraft(studyStep()) || (!assistantMessages().length && draft().trim())) {
      notify(t("assistant.sessionBusy"));
      return;
    }
    const from = assistantSessionId();
    if (!await switchAssistantSession(target) || from === assistantSessionId()) return;
    if (draft()) sessionDrafts.set(from, draft());
    else sessionDrafts.delete(from);
    retainedDraft = sessionDrafts.get(assistantSessionId()) ?? "";
    draft.set(retainedDraft);
    assistantAttachedQuote.set(null);
    assistantAnswerSelection.dismiss();
    studySession.reset();
    relatedSession.reset();
    studyNotice.set("");
    findOpen.set(false);
    findQuery.set("");
    findMessageId.set(null);
    resumePosition = null;
    messagePositions.clear();
    composerMode.set("ask");
    textOnly.set(false);
    const match = messageId && assistantMessages().find(m => m.id === messageId);
    if (mounted && match) {
      chatScroll.pauseForJump();
      resumePosition = { messageId: match.id, offset: -TOP_ANCHOR_PADDING_PX };
      chatScroll.scrollToTurn(assistantMessages().indexOf(match), false);
    } else if (mounted) {
      if (messageId) notify(t("recall.unavailable"));
      chatScroll.jumpToBottom(false);
    }
  }

  async function submitPrompt(override?: string, intent?: "five" | "compare" | AssistantStudy) {
    const rawQ = (override ?? draft()).trim();
    if (!rawQ || assistantBusy() || switchingSession()) return;
    const attached = override ? null : assistantAttachedQuote();
    const q = attached ? formatQuotedFollowUp(attached, rawQ) : rawQ;
    const image = intent || (!override && textOnly() && composerMode() === "ask")
      ? undefined : imagePlan(rawQ, attached);
    if (image === null) {
      notify(t("assistant.imageNeedsSource"));
      return;
    }
    if (image && assistantImageGen.busy()) {
      notify(t("assistant.sessionBusy"));
      return;
    }
    if (!override) {
      textOnly.set(false);
      const request = attached || image ? undefined : localStudyRequest(rawQ);
      if (request && openingStep()) return;
      draft.set("");
      assistantAttachedQuote.set(null);
      studyNotice.set("");
      if (request === "today") {
        if (!assistantNextStep()) await refreshAssistantNextStep();
        if (!mounted) return;
        if (assistantNextStep()) studySession.showDaily();
        else studyNotice.set(t("assistant.noDaily"));
        showStudy(false);
        return;
      }
      intent = request;
    }
    if (image) {
      const sessionId = assistantSessionId();
      dismissAssistantPrediction();
      revealStudy = false;
      chatScroll.anchorNewTurn();
      const sourceMessageId = image.contextual && !attached ? assistantMessages().at(-1)?.id : undefined;
      void assistantImageGen.start({
        prompt: image.prompt,
        rawPrompt: rawQ,
        isInfographic: image.contextual,
        title: activeAssistantPersona().name,
        isDrawMode: composerMode() === "draw",
        skipContextEnrich: true,
        onOpen: () => void selectChannel({ mode: "assistant", label: activeAssistantPersona().name }),
        onSuccess: (markdown, modelLabel) => {
          void appendAssistantLocalTurn({
            sessionId, userContent: q, sourceMessageId, sourceQuote: image.contextual && !!attached,
            assistantContent: markdown,
            model: modelLabel,
          }).then(() => chatScroll.jumpToBottom(true));
        },
        onError: (errorMarkdown) => {
          void appendAssistantLocalTurn({
            sessionId, userContent: q,
            assistantContent: errorMarkdown,
          }).then(() => chatScroll.jumpToBottom(true));
        },
      });
      return;
    }
    revealStudy = false;
    chatScroll.anchorNewTurn();
    await askLearningAssistant(q, intent);
  }

  async function recoverReply(row: AssistantChatRow) {
    const pending = row.interruption;
    if (!pending || assistantBusy()) return;
    if (pending.intent) {
      chatScroll.anchorNewTurn();
      await retryAssistantStudy(row.id);
    } else if (draft()) {
      try {
        await Clipboard.write({ text: pending.question });
        notify(t("common.copied"));
      } catch {
        notify(t("common.copyFailed"), "error");
      }
    } else {
      dismissAssistantPrediction();
      draft.set(pending.question);
    }
  }

  async function handleAssistantLinkPress(rawUrl: string, fallbackTitle?: string) {
    const classified = classifyAssistantLink(rawUrl, fallbackTitle);
    if (classified.type === "ignore") return;
    if (classified.type === "play_media") {
      await playEpisodeInMiniPlayer(classified.id, {
        startSec: classified.seconds,
        onFallbackOpenVideo: async (detail, seconds) => {
          pushAssistantReturn();
          await openEpisodeFromCommand(detail.episode.id, {
            keepReturnStack: true,
            detail: { ...detail, episode: { ...detail.episode, progress: seconds } },
          });
        },
      });
      return;
    }
    if (classified.type === "open") {
      if (classified.kind === "article") {
        pushAssistantReturn();
        await openRecommendationDetail(classified.id, "article", { keepReturnStack: true });
      } else if (classified.kind === "media") {
        pushAssistantReturn();
        await openRecommendationDetail(classified.id, "media", { keepReturnStack: true });
      } else if (classified.kind === "book") {
        pushAssistantReturn();
        await openBookReader(classified.id, { keepReturnStack: true });
      } else if (classified.kind === "highlight") {
        await openNextStepTarget(classified.id);
      }
      return;
    }
    if (classified.type === "preview") {
      const target = classified.target;
      if (target.kind === "rss" || target.kind === "media") {
        const rawTargetUrl = target.kind === "rss" ? target.url : target.input;
        const normTarget = rawTargetUrl.trim().replace(/\/+$/, "").toLowerCase();
        for (const msg of assistantMessages()) {
          for (const pick of msg.picks ?? []) {
            if (!pick.isExternal) continue;
            const pickUrl = (pick.actionUrl || pick.url || "").trim().replace(/\/+$/, "").toLowerCase();
            if (pickUrl && pickUrl === normTarget) {
              if (target.kind === "rss") {
                previewTarget.set({
                  kind: "rss",
                  url: target.url,
                  title: pick.titleZh || pick.title || target.title,
                  subtitle: pick.sourceName,
                  description: pick.summary,
                });
              } else {
                previewTarget.set({
                  kind: "media",
                  input: target.input,
                  title: pick.titleZh || pick.title || target.title,
                  subtitle: pick.sourceName,
                  intro: pick.summary,
                  cover: pick.cover ?? undefined,
                });
              }
              return;
            }
          }
          if (target.kind === "media") {
            for (const ref of msg.refs ?? []) {
              const refUrl = (ref.url || "").trim().replace(/\/+$/, "").toLowerCase();
              if (refUrl && refUrl === normTarget) {
                previewTarget.set({
                  kind: "media",
                  input: target.input,
                  title: ref.titleZh || ref.title || target.title,
                  subtitle: ref.subtitle || undefined,
                  cover: ref.cover ?? undefined,
                });
                return;
              }
            }
          }
        }
      }
      previewTarget.set(target);
      return;
    }
    if (classified.type === "discover_book") {
      openDiscoverBookFromCommand(classified.query);
      return;
    }
    // Check if any recent non-external recommendation card matches this URL
    const norm = classified.url.trim().replace(/\/+$/, "").toLowerCase();
    for (const msg of assistantMessages()) {
      for (const pick of msg.picks ?? []) {
        if (pick.isExternal) continue;
        const pickUrl = (pick.url || pick.actionUrl || "").trim().replace(/\/+$/, "").toLowerCase();
        if (pickUrl && pickUrl === norm) {
          await openPickCard(pick);
          return;
        }
      }
    }
    if (previewingUrl()) return;
    previewingUrl.set(true);
    notify("正在提取文章预览…");
    try {
      const resp = await sipApi.previewWebArticle(classified.url);
      if (resp?.article) {
        await openPreviewArticle(
          resp.article,
          [resp.article],
          resp.article.sourceName || classified.title || "网页预览",
          classified.url
        );
        return;
      }
      notify("未能提取正文，已尝试打开原网页");
      await openUrl(classified.url);
    } catch {
      notify("未能提取正文，已尝试打开原网页");
      await openUrl(classified.url);
    } finally {
      previewingUrl.set(false);
    }
  }

  async function openResourceRef(ref: AssistantResourceRef) {
    if (ref.kind === "media" && ref.inLibrary && ref.id) {
      pushAssistantReturn();
      await openRecommendationDetail(ref.id, "media", { keepReturnStack: true });
      return;
    }
    if (ref.kind === "book" && ref.inLibrary && ref.id) {
      pushAssistantReturn();
      await openBookReader(ref.id, { keepReturnStack: true });
      return;
    }
    if (ref.url) {
      previewTarget.set({
        kind: "media",
        input: ref.url,
        title: ref.titleZh || ref.title,
        subtitle: ref.subtitle || undefined,
        cover: ref.cover ?? undefined,
      });
    }
  }

  async function playResourceRef(ref: AssistantResourceRef) {
    if (ref.kind === "media" && ref.inLibrary && ref.id) {
      await playEpisodeInMiniPlayer(ref.id);
      return;
    }
    await openResourceRef(ref);
  }

  async function openPickCard(card: AssistantPickCard) {
    if (card.actionKind === "study_source" && card.kind === "vocab") {
      pendingStudyPosition = conversationPosition();
      pushAssistantReturn();
      await selectChannel({ mode: "vocab", wordId: card.id, label: t("nav.vocabFull") }, { keepReturnStack: true });
      return;
    }
    if ((card.actionKind === "compare_source" || card.actionKind === "study_source") && card.kind === "highlight") {
      await openNextStepTarget(card.id);
      return;
    }
    const extUrl = card.actionUrl || card.url || "";
    if (card.isExternal && card.actionKind === "preview_rss" && extUrl) {
      previewTarget.set({
        kind: "rss",
        url: extUrl,
        title: card.titleZh || card.title,
        subtitle: card.sourceName,
        description: card.summary,
      });
      return;
    }
    if (card.isExternal && card.actionKind === "preview_media" && extUrl) {
      previewTarget.set({
        kind: "media",
        input: extUrl,
        title: card.titleZh || card.title,
        subtitle: card.sourceName,
        intro: card.summary,
        cover: card.cover ?? undefined,
      });
      return;
    }
    if (card.isExternal && card.actionKind === "discover_book") {
      openDiscoverBookFromCommand(card.title || "");
      return;
    }
    if (card.isExternal && extUrl) {
      await handleAssistantLinkPress(extUrl, card.titleZh || card.title);
      return;
    }
    if (card.kind === "book") {
      pushAssistantReturn();
      await openBookReader(card.id, { keepReturnStack: true });
      return;
    }
    pendingStudyPosition = conversationPosition();
    pushAssistantReturn();
    const opened = await openRecommendationDetail(card.id, card.kind === "media" ? "media" : "article", {
      keepReturnStack: true,
    });
    if (opened && card.kind === "article" && card.startQuote) {
      await focusArticlePassage(card.id, "", card.startQuote);
    }
  }

  // 历史链接只读出处。打开它不算完成今日练习，也不改变下一次复习时间。
  async function openNextStepTarget(target: AssistantNextStep | string) {
    if (openingStep()) return;
    const origin = activeChannel();
    const current = () => mounted && activeChannel() === origin && (typeof target === "string" || studyStep()?.key === target.key);
    const keep = { keepReturnStack: true };
    const leaveStudy = () => {
      pendingStudyPosition = conversationPosition();
    };
    openingStep.set(typeof target === "string" ? "highlight:" + target : target.key);
    try {
      const lookup = typeof target === "string" ? await sipApi.getHighlightSource(target) : null;
      if (!current()) return;
      const step = typeof target === "string" ? lookup?.source : target;
      if (!step) {
        notify(t("assistant.sourceRemoved"));
        return;
      }
      const kind = step.revisitKind || step.targetKind;
      const id = step.revisitId || step.targetId;
      const known = lookup ?? highlights().find(h => step.signalKind === "highlight_review" && h.id === step.targetId);
      if (kind === "web" && /^https?:\/\//i.test(id)) {
        // 网页可能尚未剪藏。预览失败时，笔记本仍能显示当时保存的原句。
        const result = await sipApi.previewWebArticle(id).catch(() => null);
        if (!current()) return;
        const article = result?.article;
        if (article) {
          leaveStudy();
          await openPreviewArticle(article, [article], article.sourceName || step.sourceName || step.title, id);
          if (activeArticle()?.id !== article.id) return;
          await focusArticlePassage(article.id, step.targetId, step.recallAnswer ?? "", known?.anchorJson);
        } else {
          notify(t("assistant.nextStepWebFallback"));
          leaveStudy();
          pushAssistantReturn();
          await openHighlightFromCommand(step.targetId, "", keep);
          return;
        }
      } else if (kind === "media" && step.revisitTimestampSec != null) {
        const detail = await sipApi.getEpisodeDetail(id);
        if (!current()) return;
        leaveStudy();
        pushAssistantReturn();
        const episode = { ...detail.episode, progress: Math.max(0, step.revisitTimestampSec) };
        await openEpisodeFromCommand(id, { ...keep, detail: { ...detail, episode } });
        if (activeEpisodeDetail()?.episode.id !== id) return;
      } else if (kind === "book") {
        const link = parseBookDeepLink(step.url || "");
        const position = link?.bookId === id ? link : undefined;
        const opened = await openBookReader(id, {
          ...keep,
          ...position,
          beforeNavigate: () => {
            if (!current()) return false;
            leaveStudy();
            pushAssistantReturn();
            return true;
          },
        });
        if (!opened) return;
      } else {
        leaveStudy();
        pushAssistantReturn();
        if (kind === "vocab") {
          await selectChannel({ mode: "vocab", wordId: id, label: t("nav.vocabFull") }, keep);
          if (activeChannel().mode !== "vocab") return;
        } else if (kind === "highlight" || kind === "web") {
          await openHighlightFromCommand(step.targetId, "", keep);
          if (activeChannel().mode !== "highlights") return;
        } else if (kind === "media") {
          if (!await openRecommendationDetail(id, "media", keep)) return;
        } else {
          const sourceKind = (step.signalKind === "recent_clipping" || step.signalKind === "unread_note") ? "obsidian" : known?.sourceKind;
          if (!await openRecommendationDetail(id, "article", { ...keep, sourceKind })) return;
          if (step.signalKind === "highlight_review") {
            await focusArticlePassage(id, step.targetId, step.recallAnswer ?? "", known?.anchorJson);
          } else if (step.startQuote) {
            await focusArticlePassage(id, "", step.startQuote);
          }
        }
      }
      // 核对出处不算一次复习。回到题卡后由读者选择下一次练习时间。
      if (typeof target !== "string" && step.mode !== "review") void actOnAssistantNextStep(step, "open");
    } catch (error) {
      if (current()) notify(String(error), "error");
    } finally {
      openingStep.set(null);
    }
  }

  return (
    <If
      when={!previewTarget()}
      else={
        <PreviewDrawer
          target={() => previewTarget()}
          onBack={() => previewTarget.set(null)}
          backLabel="返回学习助理"
        />
      }
    >
    <View testID="learning-assistant-view" class={`flex-1 flex-col overflow-hidden ${surface()}`}
      onLayout={(e) => available.set(e.bounds.size.width)}>
      {/* Top Bar */}
      <View
        desktop={{ windowDrag: true }}
        class={`flex-row items-center justify-between px-5 border-b border-border ${surface()}`}
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: sidebarVisible() ? (compact() ? 8 : 20) : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
          paddingRight: compact() ? 8 : 20,
        }}
      >
        <View class="flex-row items-center gap-2 min-w-0">
          <View
            onPress={() => sidebarVisible.update((v) => !v)}
            role="button"
            accessibilityLabel={sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
            tooltip={<SipTooltip label={() => (sidebarVisible() ? t("common.collapseSidebar") : t("common.expandSidebar"))} />}
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
              size={15}
              class="text-muted-foreground"
            />
          </View>

          <View
            testID="assistant-header-persona-btn"
            onPress={() => assistantPersonaModalOpen.set(true)}
            role="button"
            accessibilityLabel={t("assistant.switchPersona")}
            tooltip={<SipTooltip label={() => t("assistant.switchPersona")} />}
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-2 rounded-lg px-2 py-1 hover:bg-accent active:opacity-75"
          >
            <View
              style={{ width: 26, height: 26, flexShrink: 0 }}
              class="rounded-full overflow-hidden border border-border/80 bg-muted"
            >
              <Image
                src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                style={{ width: 26, height: 26 }}
                class="object-cover"
              />
            </View>
            <If when={!tiny()}>
              <View style={{ maxWidth: compact() ? 75 : 140 }}>
                <Text class="text-[14px] font-semibold text-foreground line-clamp-1">{activeAssistantPersona().name}</Text>
              </View>
            </If>
            <If when={available() > 775}>
              <Text class="text-[11.5px] text-muted-foreground line-clamp-1">{activeAssistantPersona().tag}</Text>
            </If>
            <Ico icon={ChevronDown} size={13} class="text-muted-foreground" />
          </View>
        </View>

        <View class="flex-row items-center gap-1.5">
          <AssistantSessionsMenu compact={compact} select={selectSession} />
          <View
            ref={aaAnchor.ref}
            testID="assistant-typography-btn"
            role="button"
            accessibilityLabel={t("assistant.typographyTooltip")}
            accessibilityState={{ selected: aaOpen() }}
            tooltip={<SipTooltip label={() => t("assistant.typographyTooltip")} disabled={aaOpen} />}
            onPress={() => aaOpen.update((v) => !v)}
            activeStyle={sipIconPressStyle(false)}
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, minWidth: 30, ...sipButtonTransition() }}
            class={
              aaOpen()
                ? "items-center justify-center rounded-md border border-border/60 bg-card px-1.5"
                : "items-center justify-center rounded-md border border-transparent hover:bg-accent px-1.5"
            }
          >
            <Text class={aaOpen() ? "text-[12px] font-semibold text-foreground" : "text-[12px] font-semibold text-muted-foreground"}>Aa</Text>
          </View>
          <SipButton
            testID="assistant-memory-btn"
            label={() => tiny() ? "" : compact() ? t("assistant.memoryShort") : t("assistant.memoryAndHeartbeat")}
            accessibilityLabel={() => t("assistant.memoryAndHeartbeat")}
            tooltip={() => t("assistant.memoryAndHeartbeat")}
            size="sm"
            icon={tiny() || !compact() ? Feather : undefined}
            variant="secondary"
            onPress={() => assistantMemoryModalOpen.set(true)}
          />
        </View>
      </View>

      <If when={aaOpen()}>
        <Popup anchor={aaAnchor} close={() => aaOpen.set(false)}>
          <View
            testID="assistant-typography-popover"
            class="rounded-2xl border border-border bg-card p-3.5 gap-3 shadow-lg"
            style={{ width: 288 }}
          >
            <View class="flex-row items-center justify-between pb-1 border-b border-border">
              <View class="flex-row items-center gap-1.5">
                <Text class="text-[12px] font-semibold text-foreground">{t("assistant.typographyTitle")}</Text>
                <Text class="text-[10px] text-muted-foreground">{t("assistant.typographyIndependent")}</Text>
              </View>
              <View
                testID="assistant-typography-reset"
                onPress={() => void resetTypographyScope("assistant")}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
              >
                <Text class="text-[10.5px] text-sip-accent">{t("assistant.typographyReset")}</Text>
              </View>
            </View>

            <FontChipStrip
              title={t("assistant.typographyFont")}
              modalTitle={t("assistant.typographyFontModal")}
              compact={true}
              value={() => companionPrefs().assistantFont}
              onChange={(assistantFont) => void updateCompanionPrefs({ assistantFont })}
              onBeforeOpenModal={() => aaOpen.set(false)}
            />

            <View class="flex-row items-center justify-between">
              <Text class="text-[11px] font-medium text-muted-foreground">{t("assistant.typographySize")}</Text>
              <View class="flex-row items-center gap-2">
                <View
                  testID="assistant-font-dec"
                  onPress={() => {
                    const next = Math.max(13, companionPrefs().assistantFontSize - 1);
                    if (next !== companionPrefs().assistantFontSize) void updateCompanionPrefs({ assistantFontSize: next });
                  }}
                  role="button"
                  activeStyle={sipPressStyle(false, 0.94)}
                  style={{ cursor: companionPrefs().assistantFontSize <= 13 ? "not-allowed" : "pointer", ...sipButtonTransition() }}
                  class={
                    companionPrefs().assistantFontSize <= 13
                      ? "rounded-md border border-border px-2.5 py-0.5 items-center justify-center opacity-40"
                      : "rounded-md border border-border hover:bg-accent px-2.5 py-0.5 items-center justify-center"
                  }
                >
                  <Text class="text-[12px] font-medium text-foreground">A-</Text>
                </View>
                <Text
                  testID="assistant-font-value"
                  class="text-[12px] font-mono text-foreground"
                  style={{ fontVariant: ["tabular-nums"] }}
                >
                  {companionPrefs().assistantFontSize}px
                </Text>
                <View
                  testID="assistant-font-inc"
                  onPress={() => {
                    const next = Math.min(22, companionPrefs().assistantFontSize + 1);
                    if (next !== companionPrefs().assistantFontSize) void updateCompanionPrefs({ assistantFontSize: next });
                  }}
                  role="button"
                  activeStyle={sipPressStyle(false, 0.94)}
                  style={{ cursor: companionPrefs().assistantFontSize >= 22 ? "not-allowed" : "pointer", ...sipButtonTransition() }}
                  class={
                    companionPrefs().assistantFontSize >= 22
                      ? "rounded-md border border-border px-2.5 py-0.5 items-center justify-center opacity-40"
                      : "rounded-md border border-border hover:bg-accent px-2.5 py-0.5 items-center justify-center"
                  }
                >
                  <Text class="text-[12px] font-medium text-foreground">A+</Text>
                </View>
              </View>
            </View>

            <View class="flex-row items-center justify-between">
              <Text class="text-[11px] font-medium text-muted-foreground">{t("assistant.typographyDensity")}</Text>
              <SipSegmentedControl<AssistantDensity>
                size="xs"
                options={() => [
                  { id: "compact", label: t("assistant.typographyDensityCompact"), testID: "assistant-density-compact" },
                  { id: "comfortable", label: t("assistant.typographyDensityComfortable"), testID: "assistant-density-comfortable" },
                  { id: "relaxed", label: t("assistant.typographyDensityRelaxed"), testID: "assistant-density-relaxed" },
                ]}
                value={() => companionPrefs().assistantDensity}
                onChange={(assistantDensity) => void updateCompanionPrefs({ assistantDensity })}
              />
            </View>

            <View class="flex-row items-center justify-between">
              <Text class="text-[11px] font-medium text-muted-foreground">{t("assistant.typographyWidth")}</Text>
              <SipSegmentedControl<string>
                size="xs"
                options={() => [
                  { id: "680", label: t("assistant.typographyWidthNarrow"), testID: "assistant-width-680" },
                  { id: "800", label: t("assistant.typographyWidthStandard"), testID: "assistant-width-800" },
                  { id: "940", label: t("assistant.typographyWidthWide"), testID: "assistant-width-940" },
                ]}
                value={() => String(companionPrefs().assistantMaxWidth)}
                onChange={(id) => void updateCompanionPrefs({ assistantMaxWidth: Number(id) })}
              />
            </View>

            <View class="flex-row items-center justify-between">
              <Text class="text-[11px] font-medium text-muted-foreground">{t("assistant.typographyPaper")}</Text>
              <SipSegmentedControl<"default" | "paper" | "mist">
                size="xs"
                options={() => [
                  { id: "default", label: t("assistant.typographyPaperDefault"), testID: "assistant-paper-default" },
                  { id: "paper", label: t("assistant.typographyPaperPaper"), testID: "assistant-paper-paper" },
                  { id: "mist", label: t("assistant.typographyPaperMist"), testID: "assistant-paper-mist" },
                ]}
                value={() => companionPrefs().assistantPaper}
                onChange={(assistantPaper) => void updateCompanionPrefs({ assistantPaper })}
              />
            </View>
          </View>
        </Popup>
      </If>

      <If when={findOpen()}>
        <View class="relative shrink-0 z-10" style={{ height: 46 }}>
          <AiChatFindBar
            testID="assistant-find-bar"
            open={() => findOpen()}
            query={() => findQuery()}
            matchCount={() => findMatches().length}
            activeIndex={() => Math.max(0, findIndex())}
            onPrev={() => stepFind(-1)}
            onNext={() => stepFind(1)}
            onQueryChange={changeFindQuery}
            onClose={() => {
              findOpen.set(false);
              findQuery.set("");
              findMessageId.set(null);
            }}
          />
        </View>
      </If>

      {/* Scrollable Centered Conversation Stream */}
      <View class="flex-1 min-h-0 relative">
        <Scroll
          testID="assistant-conversation-scroll"
          ref={(ref) => {
            viewport = ref;
            chatScroll.scrollRef(ref);
          }}
          onLayout={chatScroll.onViewportLayout}
          onScroll={(event) => {
            offsetY = event.offset.y;
            chatScroll.onScroll(event);
          }}
          onScrollDragStart={() => { resumePosition = null; chatScroll.onScrollDragStart(); }}
          onWheel={(event) => { resumePosition = null; chatScroll.onWheel(event); }}
          scrollEventThrottle={32}
          smoothWheel
          class="flex-1"
          contentClass="items-center px-5 pt-6 pb-8 gap-5"
        >
          <If when={needsOnboarding()}>
            <AssistantOnboarding compact={compact} />
          </If>

          {/* Quiet intro when timeline is empty */}
          <If when={!needsOnboarding() && !studyStep() && !studyNotice() && assistantMessages().length === 0 && !assistantBusy() && !assistantHeartbeatBusy() && !assistantHandoverGreeting()}>
            <View class="w-full items-center py-8 gap-4" style={{ maxWidth: maxWidth() }}>
              <View
                style={{ width: 64, height: 64 }}
                class="rounded-full overflow-hidden border border-border bg-card"
              >
                <Image
                  src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                  style={{ width: 64, height: 64 }}
                  class="object-cover"
                />
              </View>
              <View class="items-center gap-1 max-w-[460px]">
                <Text class="text-[15px] font-semibold text-foreground">
                  {activeAssistantPersona().name}
                </Text>
                <Text class="text-[13px] leading-[21px] text-muted-foreground text-center">
                  {activeAssistantPersona().greeting}
                </Text>
              </View>
            </View>
          </If>

          <AssistantConversation selectSource={selectSession} studyAfter={studyAfter} renderStudy={renderStudy} chatScroll={chatScroll} onLink={handleAssistantLinkPress} relatedSession={relatedSession}
            hasDraft={() => Boolean(draft())} onRecover={recoverReply}
            onReusePrompt={(text) => { dismissAssistantPrediction(); draft.set(text); }}
            onRetryPrompt={(text) => { void submitPrompt(text); }}
            onOpenImageRedraw={(img) => redrawImageTarget.set(img)}
            onSelectionChange={assistantAnswerSelection.onSelectionChange}
            onOpenPick={openPickCard} onOpenRef={openResourceRef} onPlayRef={playResourceRef}
            onDiscuss={submitPrompt} onMessageLayout={rememberMessagePosition} />

          {/* Transient handover greeting when switching to a different assistant */}
          <If when={!needsOnboarding() && Boolean(assistantHandoverGreeting()) && !assistantBusy() && !assistantHeartbeatBusy()}>
            <View testID="assistant-handover-card" class="w-full" style={{ maxWidth: maxWidth() }}>
              <View class="self-stretch gap-2 py-1">
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 min-w-0">
                    <View
                      style={{ width: 24, height: 24, flexShrink: 0 }}
                      class="rounded-full overflow-hidden border border-border/70 bg-muted"
                    >
                      <Image
                        src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                        style={{ width: 24, height: 24 }}
                        class="object-cover"
                      />
                    </View>
                    <Text class="text-[12.5px] font-semibold text-foreground line-clamp-1">
                      {activeAssistantPersona().name}
                    </Text>
                    <View class="rounded-md bg-secondary border border-border px-1.5 py-0.5">
                      <Text class="text-[10.5px] text-muted-foreground">
                        {t("assistant.handoverBadge")}
                      </Text>
                    </View>
                  </View>
                  <View
                    testID="assistant-handover-dismiss"
                    role="button"
                    accessibilityLabel={t("assistant.handoverDismiss")}
                    tooltip={<SipTooltip label={() => t("assistant.handoverDismiss")} />}
                    onPress={() => dismissAssistantHandover()}
                    style={{ cursor: "pointer", flexShrink: 0 }}
                    class="items-center justify-center rounded-md p-1 hover:bg-accent active:opacity-75"
                  >
                    <Ico icon={X} size={13} class="text-muted-foreground" />
                  </View>
                </View>

                <View class="pl-8 gap-2.5">
                  <View selectable>
                    <Text
                      testID="assistant-handover-text"
                      class="text-foreground"
                      style={{
                        fontFamily: resolveFontFamily(companionPrefs().assistantFont),
                        fontSize: companionPrefs().assistantFontSize,
                        lineHeight: Math.round(companionPrefs().assistantFontSize * 1.7),
                      }}
                    >
                      {assistantHandoverGreeting()?.text ?? ""}
                    </Text>
                  </View>
                  <View class="flex-row flex-wrap gap-2 pt-0.5">
                    {(assistantHandoverGreeting()?.topics ?? []).map((topic, idx) => (
                      <View
                        testID={`assistant-handover-topic-${idx}`}
                        role="button"
                        accessibilityLabel={topic.label}
                        accessibilityState={{ disabled: assistantBusy() }}
                        onPress={() => void handleHandoverTopic(topic)}
                        style={{ cursor: "pointer" }}
                        class="flex-row items-center gap-1.5 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75 px-3 py-1.5"
                      >
                        <View style={{ flexShrink: 0 }}>
                          <Ico icon={handoverTopicIcon(topic.icon)} size={13} class="text-sip-accent" />
                        </View>
                        <Text class="text-[12.5px] font-medium text-foreground">{topic.label}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              </View>
            </View>
          </If>

          <If when={assistantImageGen.busy()}>
            <View class="w-full" style={{ maxWidth: maxWidth() }}>
              <ImageGenProgressBar
                message={() => assistantImageGen.stageMessage()}
                aspectRatio={() => assistantImageGen.currentJob()?.aspectRatio ?? assistantImageGen.ratio()}
              />
            </View>
          </If>

          <If when={Boolean(assistantImageGen.failedJob())}>
            <View class="w-full" style={{ maxWidth: maxWidth() }}>
              <ImageGenErrorCard
                message={() => assistantImageGen.failedJob()?.error ?? "生图失败"}
                onRetry={() => void assistantImageGen.retry()}
                onDismiss={() => assistantImageGen.dismissError()}
              />
            </View>
          </If>

          <View
            ref={chatScroll.bottomRef}
            onLayout={chatScroll.onBottomLayout}
            style={{ height: 1 }}
          />
          <View style={{ height: chatScroll.spacerHeight() }} />
        </Scroll>
        <AiScrollToBottomPill
          testID="assistant-scroll-bottom-pill"
          visible={() => !needsOnboarding() && chatScroll.showJumpPill()}
          streaming={() => assistantBusy() || assistantHeartbeatBusy()}
          unreadCount={() => chatScroll.unreadCount(assistantMessages().length)}
          onPress={() => chatScroll.jumpToBottom(true)}
        />
        <AiAnswerSelectionPill
          state={assistantAnswerSelection}
          onQuoteAsk={(text) => {
            dismissAssistantPrediction();
            assistantAttachedQuote.set(text);
            composerInputRef?.focus?.();
          }}
          onSaveNote={(text) => saveAssistantSnippetAsNote(text)}
        />
      </View>

      {/* Bottom Centered Composer (Reusing AiUnifiedComposer) */}
      <View class={`items-center px-5 pb-4 pt-2 border-t border-border/60 ${surface()}`}>
        <View class="w-full" style={{ maxWidth: maxWidth() }}>
          <AiUnifiedComposer
            inputRef={(r) => { composerInputRef = r; }}
            imageChoice={{ label: imageLabel, disabled: textOnly, toggle: () => textOnly.update(v => !v) }}
            attachedQuote={() => assistantAttachedQuote()}
            onClearQuote={() => assistantAttachedQuote.set(null)}
            voiceTarget={() => needsOnboarding() || findOpen() || assistantMemoryModalOpen() || assistantPersonaModalOpen() || previewTarget() ? "" : assistantSessionId() + ":" + activeAssistantPersona().id}
            scope="all"
            value={() => draft()}
            onChange={(v) => {
              if (v && v !== draft()) dismissAssistantPrediction();
              if (!v.trim()) textOnly.set(false);
              draft.set(v);
              chatScroll.clearUnread();
            }}
            onSubmit={() => void submitPrompt()}
            onStop={stopLearningAssistant}
            placeholder={() => t("assistant.compose")}
            prediction={{
              text: () => needsOnboarding() || findOpen() || aaOpen() || assistantMemoryModalOpen() || assistantPersonaModalOpen()
                || previewTarget() ? "" : assistantPrediction(),
              dismiss: dismissAssistantPrediction,
            }}
            busy={() => assistantBusy() || switchingSession()}
            mode={() => composerMode()}
            onModeChange={(m) => composerMode.set(m)}
            ratio={() => assistantImageGen.ratio()}
            onRatioChange={(r) => assistantImageGen.setRatio(r)}
            hasTurns={() => assistantMessages().length > 0}
            onOpenFind={() => findOpen.set(true)}
            onClear={async () => {
              if (switchingSession()) return;
              await assistantImageGen.cancel();
              assistantImageGen.dismissError();
              assistantAttachedQuote.set(null);
              assistantAnswerSelection.dismiss();
              await clearLearningAssistant();
              if (!assistantMessages().length) {
                studySession.reset();
                relatedSession.reset();
                studyNotice.set("");
              }
            }}
          />
        </View>
      </View>

      <ImageGenSetupDialog
        open={() => Boolean(redrawImageTarget())}
        onClose={() => redrawImageTarget.set(null)}
        mode={() => "redraw"}
        contentTitle={() => activeAssistantPersona().name}
        contentKindLabel={() => "学习助理"}
        initialStyle={() => normalizeInfographicStyle(redrawImageTarget()?.style ?? assistantImageGen.style())}
        initialRatio={() => redrawImageTarget()?.aspectRatio ?? assistantImageGen.ratio()}
        busy={() => assistantImageGen.busy()}
        onGenerate={({ style, ratio, extraInstruction, saveAsDefault }) => {
          const target = redrawImageTarget();
          if (!target) return;
          redrawImageTarget.set(null);
          if (saveAsDefault) {
            assistantImageGen.setStyle(style);
            assistantImageGen.setRatio(ratio);
          }
          const styleLabel = getImageStylePreset(style).label;
          const sessionId = assistantSessionId();
          const basePrompt = target.prompt || target.rawPrompt || "";
          const finalPrompt = extraInstruction
            ? `${basePrompt}\n\n补充要求：${extraInstruction}`
            : basePrompt;
          const userLabel = `按「${styleLabel} · ${ratio}」重画图片`;
          chatScroll.anchorNewTurn();
          void assistantImageGen.start({
            prompt: finalPrompt,
            rawPrompt: basePrompt,
            title: activeAssistantPersona().name,
            aspectRatio: ratio,
            style,
            skipContextEnrich: true,
            onOpen: () => void selectChannel({ mode: "assistant", label: activeAssistantPersona().name }),
            onSuccess: (markdown, modelLabel) => {
              void appendAssistantLocalTurn({
                sessionId, userContent: userLabel,
                assistantContent: markdown,
                model: modelLabel,
              }).then(() => chatScroll.jumpToBottom(true));
            },
            onError: (errorMarkdown) => {
              void appendAssistantLocalTurn({
                sessionId, userContent: userLabel,
                assistantContent: errorMarkdown,
              }).then(() => chatScroll.jumpToBottom(true));
            },
          });
        }}
      />

      <AssistantPersonaModal />
      <AssistantMemoryModal />
    </View>
    </If>
  );
}
