/**
 * [INPUT]: 输入框用当前会话标识隔离听写。导出沿用阅读或问答字体。MediaWorkspace 提供当前单集、可见标签和播放定位。appStore 提供流式任务与伴读偏好。
 * [OUTPUT]: 问答仅在打开或切换内容时回到底部。保存回执关联发起的单集与勾选消息。逐条保存保留失败项。按媒体类型切换字幕开关。MediaCompanionPanel 展示字幕、精读、问答、卡片或导读。移除顶部 Q1/Q2/Q3 导航条，问答采用独立 `<Scroll>` 与方案 A「提问顶置 + 屏外静默生成 + 悬浮回底胶囊」，支持微信式多选消息（提问/回答独立 checkbox、Shift 连选、右键菜单、`/笔记`、`Cmd+Shift+S`）合并/逐条/AI 提炼存为音视频笔记并自动抓取 `[mm:ss]` 时间锚点。保留草稿、选文、朗读与导出。
 * [POS]: MediaReadingHeader 负责布局入口。MediaReadingScroll 恢复位置并显示精读和导读进度。伴读栏不持有播放器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { DeepReader, readSentences, resumeLine } from "./DeepReader";
import { Popup, popupAnchor } from "./Popup";
import { colorScheme,Overlay,type Bounds } from "nsh";
import {SelectionBar} from "./SelectionTools";
import {companionPassage,type Passage} from "../store/selection";
import {sentenceFor} from "./WordCard";
import { sipButtonTransition, sipColorTransition, sipPressStyle } from "../utils/motion";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { t } from "../utils/i18n";
import { cleanup, Clipboard, computed, effect, keymap, Scroll, signal, Text, untracked, View, type InputRef, type ViewRef } from "nsh";
import { citeTimes,hasCue,playbackTime,showCiteStamps } from "../store/study";
import { sipApi } from "../api/client";
import { exportPdfWithActivity, isExportingPdf } from "../store/activity";
import { pdfSavedMessage, pdfErrorMessage, buildChatPdfHtml, buildEpisodePdfHtml } from "../utils/exportPdfHtml";
import { Input, TextView } from "nsh/base";
import {
  activeEpisodeDetail,
  activeChatModel,
  activeChatProviderId,
  activeTasks,
  askActiveEpisode,
  cancelEpisodeChatPrep,
  cancelMediaAiJob,
  rewindActiveEpisodeChat,
  stopActiveEpisodeChat,
  clipExternalLinkToFolder,
  companionPrefs,
  episodeChatPrep,
  episodeChatStream,
  episodeDeepStream,
  episodeGuideStream,
  escapeDismissTick,
  fallbackEpisodeChatToNotes,
  generateActiveDeepArticle,
  generateActiveGuide,
  getMediaAiJob,
  hasAiReady,
  mediaBusyLabel,
  mediaFullscreen,
  notify,
  notifyFileSaved,
  openAiProviderSettings,
  openEpisode,
  openPosterForQuote,
  openSettingsPage,
  requestChatFocus,
  resetTypographyScope,
  saveHighlight,
  saveIndividualChatNotes,
  sipSettings,
  translatedTitles,
  unifiedSettings,
  updateCompanionPrefs,
  updateSipTypography,
} from "../store/appStore";
import { recognition } from "../store/transcription";
import type { EpisodeDetail } from "../types";
import { openMarkdownImageLightbox } from "../utils/articleImages";
import { resolveFontFamily } from "../utils/fonts";
import { formatDuration } from "../utils/format";
import { classifyAiAssistantFailureTurn } from "../utils/aiErrorAction";
import {
  BookOpen,
  Volume2,
  Check,
  Columns2,
  Copy,
  Download,
  Feather,
  Ico,
  RefreshCw,
  Rows2,
  Send,
} from "./Icons";
import { MEDIA_PROMPTS, AiChatEmptyIntro, AiStreamCaret } from "./AiChatEmptyIntro";
import { AiArtifactMessage } from "./AiArtifactCard";
import { hydrateSipUiStates } from "../store/sipUiState";
import { projectMarkdownWithSipUi } from "../utils/sipUi";
import {
  AiAnswerActionBar,
  AiAnswerSelectionPill,
  AiChatFindBar,
  AiComposerQueueTray,
  AiFollowUpChips,
  AiInterruptedContinueBanner,
  AiMessageNavRail,
  AiMultiSelectActionBar,
  AiNewRowsMarker,
  AiPrevQuestionChip,
  AiScrollToBottomPill,
  AiSelectableMessageRow,
  AiSourceStack,
  AiThinkingPill,
  AiUnifiedComposer,
  buildDiagramPromptFromAnswer,
  createChatAutoScroll,
  extractAnswerSources,
  detectImageIntent,
  parseImageCommand,
  type AiComposerMode,
  type ImageAspectRatio,
} from "./AiChatPrimitives";
import {
  buildMultiSelectPosterDraft,
  composeFinalPrompt,
  CONTINUE_GENERATION_PROMPT,
  createChatDraftStore,
  createChatQueueState,
  dismissInterruptedRecovery,
  estimateChatContextUsage,
  findChatMatches,
  formatCleanCopyText,
  formatQuotedFollowUp,
  getInterruptedRecovery,
  isInterruptedReply,
  type PastedTextBlock,
} from "../utils/chatInteractions";
import {
  AI_NOTE_TAG,
  cleanAiTurnContent,
  createChatNoteSelectionState,
  extractFirstTimestampSec,
  formatIndividualNotePayloads,
  formatMergedChatNote,
  formatSingleTurnPayload,
  type AiSelectableTurn,
} from "../utils/aiChatNotes";
import { AiUserMessageBubble } from "./AiUserMessageBubble";
import { AsrQuickPickerPill } from "./AsrQuickPickerPill";
import { expandSlashQuickPrompt } from "../utils/quickPrompts";
import { useChatImageGen } from "../utils/useChatImageGen";
import { mediaVideoSource } from "../utils/videoSource";
import { useChatVideoGen } from "../utils/useChatVideoGen";
import {
  getImageStylePreset,
  normalizeInfographicStyle,
  type AiImageArtifactData,
  type InfographicStyleId,
} from "../utils/imageArtifacts";
import { ImageGenSetupDialog } from "./ImageGenSetupDialog";
import { type VideoAction, detectVideoIntent, extractPublicTopicHint, shouldSuggestVideoForAnswer, type VideoAspectRatio } from "../utils/videoArtifacts";
import { ImageGenErrorCard, ImageGenProgressBar } from "./AiImageArtifactCard";
import { VideoGenErrorCard, VideoGenProgressBar } from "./VideoGenPopover";
import { VideoGenSetupDialog } from "./VideoGenSetupDialog";
import { FontChipStrip } from "./FontPicker";
import { MediaCardDeckPanel } from "./MediaCardDeckPanel";
import { MediaReadingHeader } from "./MediaReadingHeader";
import { MediaReadingScroll, type ReadingPositions } from "./MediaReadingScroll";
import { type CompanionTab } from "../store/mediaReading";
import { MediaTranscriptBody } from "./MediaTranscriptBody";
import { SipAiCraftStage } from "./SipAiCraftStage";
import { SipPixelFriend } from "./SipPixelFriend";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipSegmentedControl } from "./SipChrome";
import { SipSwitch } from "./SipMotion";

export interface MediaCompanionPanelProps {
  detail: () => EpisodeDetail;
  width: () => number;
  focused: () => boolean;
  transcriptTab: () => boolean;
  reserveWindowButtons: () => boolean;
  onSwap: () => void;
  onFocus: () => void;
  activeTab: () => CompanionTab;
  setActiveTab: (t: CompanionTab) => void;
  activeSegmentIndex: () => number;
  autoFetchingSub: () => boolean;
  enginePickerOpen: () => boolean;
  setEnginePickerOpen: (v: boolean) => void;
  onSeek: (sec: number) => void;
  onCollapse: () => void;
  stopReading:()=>number;
  beforeReading:()=>void;
}

const mediaLinkContextMenu = [
  { id: "openLink", label: "打开链接" },
  { id: "copyLink", label: "复制链接" },
  { id: "clipLink", label: "抓取" },
  { id: "copy" },
];

function handleMediaLinkContextMenu(e: { id: string; url?: string | null }) {
  if (e.id !== "clipLink") return;
  const u = (e.url || "").trim();
  if (u.startsWith("http://") || u.startsWith("https://")) {
    void clipExternalLinkToFolder(u);
  } else {
    notify("请右键点击外部链接进行抓取", "error");
  }
}

export function MediaCompanionPanel(props: MediaCompanionPanelProps) {
  const selected=signal<{passage:Passage;bounds:Bounds}|null>(null);
  const closeSelection=()=>selected.set(null);
  effect(()=>{
    const id = props.detail().episode.id;
    props.activeTab();
    closeSelection();
    if (id) void hydrateSipUiStates("media", id);
  });
  function selectText(section:string,content:string,e:{dragging:boolean;text:string;start?:number|null;pageBounds?:Bounds|null}){
    const text=e.text.trim();
    if(e.dragging||!text||!e.pageBounds)return;
    const sentence=sentenceFor(content,text,e.start);
    selected.set({passage:companionPassage(props.detail(),section,text,sentence,e.start),bounds:e.pageBounds});
  }
  function jumpToCue(e:{url:string}){
    const match=/^#sip-jump-(\d+)$/.exec(e.url);
    const d=props.detail();
    if(match && hasCue(d,Number(match[1]))){
      reading.set(null);
      props.onSeek(playbackTime(Number(match[1]),d.study));
    }
  }
  const aaOpenAnchor = popupAnchor();
  const aaOpen = signal(false);
  const questionInput = signal("");
  const resetNextChat = signal(false);
  const aiChatMode = signal<AiComposerMode>("ask");
  const mediaImageGen = useChatImageGen(() => `media:${props.detail().episode.id}`);
  const mediaVideoGen = useChatVideoGen(() => `media:${props.detail().episode.id}`);

  function appendPersistedMediaTurn(
    epId: string,
    turn: { role: "user" | "assistant"; content: string; model?: string; createdAt?: number }
  ) {
    const createdAt = turn.createdAt ?? Date.now();
    activeEpisodeDetail.update((cur) => {
      if (!cur || cur.episode.id !== epId) return cur;
      return {
        ...cur,
        chat: [...cur.chat, { role: turn.role, content: turn.content, model: turn.model }],
      };
    });
    void sipApi
      .appendChatTurns({
        targetKey: `media:${epId}`,
        turns: [{ role: turn.role, content: turn.content, model: turn.model, createdAt }],
      })
      .catch(() => {});
  }

  async function runMediaVideoGen(
    promptText: string,
    displayUserLabel?: string,
    action?: VideoAction
  ) {
    const ep = props.detail().episode;
    const cleanPrompt =
      promptText.trim() || `请将这期节目《${ep.title}》做成一条有洞见、有创意的讲解短视频`;
    if (mediaVideoGen.busy()) return;
    appendPersistedMediaTurn(ep.id, {
      role: "user",
      content: displayUserLabel || `/视频 ${cleanPrompt}`,
    });
    const images: Array<{ url: string; caption?: string }> = [];
    const cover = ep.cover || props.detail().show?.cover;
    if (cover) images.push({ url: cover, caption: ep.title });
    await mediaVideoGen.start({
      targetKey: `media:${ep.id}`,
      prompt: cleanPrompt,
      title: ep.title,
      source: mediaVideoSource(props.detail()),
      contentKind: "media",
      images,
      action,
      onOpen: () => {
        requestChatFocus(`media:${ep.id}`);
        void openEpisode(ep.id);
      },
      onSuccess: (markdown, modelLabel) => {
        appendPersistedMediaTurn(ep.id, {
          role: "assistant",
          content: markdown,
          model: modelLabel,
        });
      },
      onError: (errMd) => {
        appendPersistedMediaTurn(ep.id, {
          role: "assistant",
          content: errMd,
          model: "VideoGen",
        });
      },
    });
  }
  const aiDrawingTurnIdx = signal<number | null>(null);
  const mediaNoteSelection = createChatNoteSelectionState(mediaNoteScope, buildMediaSelectableTurns);
  const mediaDraftStore = createChatDraftStore();
  const mediaChatQueue = createChatQueueState();
  const mediaAttachedQuote = signal<string | null>(null);
  const mediaPastedBlocks = signal<PastedTextBlock[]>([]);
  const mediaComposerFocused = signal(false);
  const mediaDismissedContinueKey = signal<string | null>(null);
  const mediaAnswerSelection = signal<{ text: string; pageBounds: Bounds } | null>(null);
  const mediaFindOpen = signal(false);
  const mediaFindQuery = signal("");
  const mediaFindIdx = signal(0);
  const highlightedMediaTurnIdx = signal<number | null>(null);
  let mediaComposerInputRef: InputRef | null = null;
  let mediaHighlightTimer: ReturnType<typeof setTimeout> | null = null;
  const localImageTurns = signal<Array<{ episodeId: string; role: "user" | "assistant"; content: string; model?: string; createdAt?: number }>>([]);
  const combinedMediaChat = computed(() => {
    const epId = props.detail().episode.id;
    const extra = localImageTurns().filter((t) => t.episodeId === epId);
    return [...props.detail().chat, ...extra];
  });
  const mediaFindMatches = computed(() =>
    resetNextChat() ? [] : findChatMatches(combinedMediaChat(), mediaFindQuery())
  );
  const mediaNavItems = computed(() =>
    resetNextChat()
      ? []
      : combinedMediaChat()
          .map((t, i) => ({ turnIndex: i, role: t.role, label: t.content }))
          .filter((t) => t.role === "user")
          .map(({ turnIndex, label }) => ({ turnIndex, label }))
  );
  const mediaPromptHistory = computed(() =>
    resetNextChat()
      ? []
      : combinedMediaChat()
          .filter((t) => t.role === "user")
          .map((t) => t.content)
  );
  const mediaContextUsage = computed(() => {
    const d = props.detail();
    const segChars = (d.transcript?.segments ?? []).reduce(
      (sum, s) => sum + (s.text?.length ?? 0),
      0
    );
    const sourceChars = segChars || (d.episode.notes?.length ?? 0);
    return estimateChatContextUsage({
      sourceChars,
      turns: resetNextChat() ? [] : combinedMediaChat(),
      modelName: activeChatModel(),
    });
  });

  function flashMediaTurn(idx: number) {
    highlightedMediaTurnIdx.set(idx);
    mediaChatScroll.scrollToTurn(idx, true);
    if (mediaHighlightTimer) clearTimeout(mediaHighlightTimer);
    mediaHighlightTimer = setTimeout(() => {
      highlightedMediaTurnIdx.set(null);
    }, 1200);
  }

  function stepMediaFind(delta: 1 | -1) {
    const matches = mediaFindMatches();
    if (matches.length === 0) return;
    const next = (mediaFindIdx() + delta + matches.length) % matches.length;
    mediaFindIdx.set(next);
    const hit = matches[next];
    if (hit) flashMediaTurn(hit.turnIndex);
  }

  let prevFindQueryForMedia = "";
  effect(() => {
    const q = mediaFindQuery();
    if (q === prevFindQueryForMedia) return;
    prevFindQueryForMedia = q;
    mediaFindIdx.set(0);
    const first = untracked(() => mediaFindMatches())[0];
    if (first) flashMediaTurn(first.turnIndex);
  });

  cleanup(() => {
    if (mediaHighlightTimer) clearTimeout(mediaHighlightTimer);
  });

  function buildMediaSelectableTurns(): AiSelectableTurn[] {
    if (resetNextChat()) return [];
    return combinedMediaChat().map((t, i) => ({
      index: i,
      role: t.role,
      content: t.content,
      model: t.model ?? null,
    }));
  }

  function mediaNoteScope() {
    return props.detail().episode.id;
  }


  function mediaSourceMeta() {
    const d = props.detail();
    return {
      sourceKind: "media" as const,
      sourceId: d.episode.id,
      sourceTitle: d.episode.title,
      sourceAuthor: d.show?.title || d.episode.showTitle || "播客/视频",
      sourceUrl: d.episode.link || "",
    };
  }

  async function saveMediaSingleTurn(idx: number, mode: "pair" | "answer_only") {
    const scope = mediaNoteScope();
    const turns = buildMediaSelectableTurns();
    const cur = turns[idx];
    if (!cur) return;
    const meta = mediaSourceMeta();
    if (cur.role === "user") {
      const cleaned = cleanAiTurnContent(cur);
      const created = await saveHighlight(
        {
          ...meta,
          quoteOrig: cleaned.slice(0, 90),
          quoteZh: "",
          note: cleaned,
          color: "sky",
          timeLabel: AI_NOTE_TAG,
        },
        "已存为笔记"
      );
      if (created) mediaNoteSelection.markSaved(scope, [cur]);
      return;
    }
    const prevUser = idx > 0 && turns[idx - 1]?.role === "user" ? turns[idx - 1] : null;
    const payload = formatSingleTurnPayload(cur, prevUser, meta.sourceTitle, mode);
    const created = await saveHighlight(
      {
        ...meta,
        quoteOrig: payload.quoteOrig,
        quoteZh: "",
        note: payload.noteMarkdown,
        color: "sky",
        timestampSec: payload.timestamp?.seconds,
        timeLabel: payload.timestamp ? `${payload.timestamp.label} · ${AI_NOTE_TAG}` : AI_NOTE_TAG,
      },
      mode === "answer_only" ? "已存回答为笔记" : "已存本轮问答为笔记"
    );
    if (created) mediaNoteSelection.markSaved(scope, [cur]);
  }

  async function saveMediaTurnsMerged() {
    const meta = mediaSourceMeta();
    await mediaNoteSelection.save("merge", async (selected) => {
      const merged = formatMergedChatNote(selected, meta.sourceTitle);
      if (!merged.noteMarkdown) {
        notify("所选消息没有可保存的正文", "error");
        return [];
      }
      const created = await saveHighlight(
        {
          ...meta,
          quoteOrig: merged.quoteOrig,
          quoteZh: "",
          note: merged.noteMarkdown,
          color: "sky",
          timestampSec: merged.timestamp?.seconds,
          timeLabel: merged.timestamp ? `${merged.timestamp.label} · ${merged.countLabel}` : merged.countLabel,
        },
        `已合并 ${selected.length} 条对话存为笔记`
      );
      return created ? selected : [];
    });
  }

  async function saveMediaTurnsRefined() {
    const meta = mediaSourceMeta();
    await mediaNoteSelection.save("refine", async (selected) => {
      try {
        const refined = await sipApi.refineChatNote({
          sourceTitle: meta.sourceTitle,
          kindLabel: "音视频",
          messages: selected.map((t) => ({ role: t.role, content: t.content })),
          providerId: activeChatProviderId() || undefined,
          model: activeChatModel() || undefined,
        });
        const ts = extractFirstTimestampSec(refined.markdown);
        const created = await saveHighlight(
          {
            ...meta,
            quoteOrig: refined.title,
            quoteZh: "",
            note: refined.markdown,
            color: "sky",
            timestampSec: ts?.seconds,
            timeLabel: ts ? `${ts.label} · ${AI_NOTE_TAG} · AI 提炼` : `${AI_NOTE_TAG} · AI 提炼`,
          },
          "已提炼并存为笔记"
        );
        return created ? selected : [];
      } catch (e) {
        notify(`AI 提炼失败：${String(e)}`, "error");
        return [];
      }
    });
  }

  async function saveMediaTurnsEach() {
    const meta = mediaSourceMeta();
    await mediaNoteSelection.save("each", async (selected) => {
      const payloads = formatIndividualNotePayloads(selected, meta.sourceTitle).map((p) => {
        return {
          turn: p.turn,
          highlight: {
            ...meta,
            quoteOrig: p.quoteOrig,
            quoteZh: "",
            note: p.noteMarkdown,
            color: "sky",
            timestampSec: p.timestamp?.seconds,
            timeLabel: p.timestamp ? `${p.timestamp.label} · ${AI_NOTE_TAG}` : AI_NOTE_TAG,
          },
        };
      });
      return saveIndividualChatNotes(selected.length, payloads);
    });
  }

  let lastEscMediaMs = escapeDismissTick();
  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscMediaMs) {
      lastEscMediaMs = t;
      if (mediaFindOpen()) {
        mediaFindOpen.set(false);
      } else if (mediaAnswerSelection()) {
        mediaAnswerSelection.set(null);
      } else if (mediaNoteSelection.active() && !mediaNoteSelection.savingMode()) {
        mediaNoteSelection.exit();
      }
    }
  });

  effect(() => {
    const canBind = shownTab() === "chat";
    if (!canBind) return;
    return keymap.bind(
      {
        "mod+shift+s": () => {
          if (resetNextChat() || combinedMediaChat().length === 0 || mediaNoteSelection.active()) return;
          mediaNoteSelection.enter(combinedMediaChat().map((_, i) => i));
        },
        "mod+shift+f": () => {
          if (resetNextChat() || combinedMediaChat().length === 0) return;
          mediaFindOpen.set(true);
        },
        "alt+pageup": () => mediaChatScroll.scrollBy(-360, false),
        "alt+pagedown": () => mediaChatScroll.scrollBy(360, false),
        "alt+home": () => mediaChatScroll.scrollToTop(true),
        "alt+end": () => mediaChatScroll.jumpToBottom(true),
      },
      { when: "always" }
    );
  });

  const imageSetupTarget = signal<{
    mode: "create" | "redraw";
    prompt: string;
    rawPrompt: string;
    turnIdx?: number;
    style: InfographicStyleId;
    ratio: ImageAspectRatio;
  } | null>(null);

  async function runMediaImageGen(
    promptText: string,
    displayUserLabel?: string,
    turnIdx?: number,
    overrideRatio?: ImageAspectRatio,
    rawPrompt?: string,
    overrideStyle?: InfographicStyleId,
    opts?: { isInfographic?: boolean; isDrawMode?: boolean; persistRatio?: boolean }
  ) {
    if (!promptText.trim() || mediaImageGen.busy()) return;
    if (overrideRatio && opts?.persistRatio !== false) mediaImageGen.setRatio(overrideRatio);
    const d = props.detail();
    const epId = d.episode.id;
    if (turnIdx !== undefined) aiDrawingTurnIdx.set(turnIdx);
    appendPersistedMediaTurn(epId, {
      role: "user",
      content: displayUserLabel || `/画图 ${promptText}`,
    });
    mediaChatScroll.jumpToBottom(true);
    setTimeout(() => mediaChatScroll.jumpToBottom(true), 80);
    try {
      const transcriptPreview = (d.transcript?.segments ?? [])
        .slice(0, 40)
        .map((c) => c.text)
        .join(" ");
      await mediaImageGen.start({
        targetKey: `media:${epId}`,
        prompt: promptText,
        rawPrompt: rawPrompt || promptText,
        title: d.episode.title,
        body: d.guide || transcriptPreview,
        kindLabel: "节目",
        aspectRatio: overrideRatio,
        style: overrideStyle,
        isInfographic: opts?.isInfographic,
        isDrawMode: opts?.isDrawMode,
        onOpen: () => {
          requestChatFocus(`media:${epId}`);
          void openEpisode(epId);
        },
        onSuccess: (markdown, modelLabel) => {
          appendPersistedMediaTurn(epId, {
            role: "assistant",
            content: markdown,
            model: modelLabel,
          });
        },
        onError: (errMd) => {
          appendPersistedMediaTurn(epId, {
            role: "assistant",
            content: errMd,
            model: "ImageGen",
          });
        },
      });
    } finally {
      aiDrawingTurnIdx.set(null);
    }
  }

  function openMediaImageRedraw(image: AiImageArtifactData) {
    const basePrompt = image.rawPrompt || image.prompt || `《${props.detail().episode.title}》核心视觉图解`;
    const style =
      image.style && image.style !== "auto"
        ? normalizeInfographicStyle(image.style)
        : mediaImageGen.style();
    imageSetupTarget.set({
      mode: "redraw",
      prompt: basePrompt,
      rawPrompt: basePrompt,
      style,
      ratio: image.aspectRatio,
    });
  }

  function openMediaImageCustomize(answer: string, turnIdx?: number) {
    const prompt = buildDiagramPromptFromAnswer(answer, props.detail().episode.title);
    imageSetupTarget.set({
      mode: "create",
      prompt,
      rawPrompt: prompt,
      turnIdx,
      style: mediaImageGen.style(),
      ratio: mediaImageGen.ratio(),
    });
  }

  function handleMediaImageToVideo(image: AiImageArtifactData) {
    const vidRatio: VideoAspectRatio = image.aspectRatio === "4:3" ? "16:9" : image.aspectRatio;
    mediaVideoGen.updateOptions({ aspectRatio: vidRatio });
    void runMediaVideoGen(
      image.rawPrompt || image.prompt || `请基于《${props.detail().episode.title}》生成一条知识讲解短视频`,
      `按 ${vidRatio} 将图解延伸为讲解视频`
    );
  }

  async function submitMediaQuestion(raw?: string) {
    const pasted = raw ? [] : mediaPastedBlocks();
    const rawDraft = (raw ?? questionInput()).trim();
    if (!rawDraft && pasted.length === 0) return;
    const rawQ = raw
      ? rawDraft
      : composeFinalPrompt({ draft: rawDraft, pastedBlocks: pasted });
    if (liveChatStream() || liveChatPrep()) {
      if (!raw) {
        mediaChatQueue.enqueue(rawQ, mediaAttachedQuote() ?? undefined);
        questionInput.set("");
        mediaAttachedQuote.set(null);
        mediaPastedBlocks.set([]);
        mediaDraftStore.clear(props.detail().episode.id);
      }
      return;
    }
    const attached = raw ? null : mediaAttachedQuote();
    const expanded = expandSlashQuickPrompt(rawQ, "media") ?? rawQ;
    const q = attached ? formatQuotedFollowUp(attached, expanded) : expanded;
    if (!raw) {
      questionInput.set("");
      mediaAttachedQuote.set(null);
      mediaPastedBlocks.set([]);
      mediaDraftStore.clear(props.detail().episode.id);
    }
    mediaAnswerSelection.set(null);
    const vidIntent = detectVideoIntent(q);
    if (aiChatMode() === "video" || vidIntent.mode === "direct") {
      const promptText = vidIntent.mode === "direct" ? vidIntent.prompt : q;
      await runMediaVideoGen(promptText, q);
      return;
    }
    const intent = detectImageIntent(q);
    const explicitImageRequest =
      aiChatMode() === "draw" ||
      Boolean(parseImageCommand(q)) ||
      /(?:调用|使用|用)\s*(?:图片|生图|画图|图像|视觉).{0,8}(?:模型|工具|引擎)/i.test(q);
    if (explicitImageRequest) {
      const promptText = intent.mode === "direct" ? intent.prompt : (parseImageCommand(q) || q);
      await runMediaImageGen(promptText, q, undefined, undefined, q, undefined, {
        isDrawMode: aiChatMode() === "draw",
      });
      return;
    }
    const shouldReset = resetNextChat();
    resetNextChat.set(false);
    await askActiveEpisode(props.detail().episode.id, q, shouldReset);
    if (intent.mode === "with_answer") {
      const msgs = props.detail().chat;
      const last = [...msgs].reverse().find((m) => m.role === "assistant" && m.content.trim());
      if (last) {
        await runMediaImageGen(
          buildDiagramPromptFromAnswer(last.content, props.detail().episode.title),
          "自动配图",
          undefined,
          undefined,
          q
        );
      }
    }
  }

  function queueMediaDraft() {
    const pasted = mediaPastedBlocks();
    const rawDraft = questionInput().trim();
    if (!rawDraft && pasted.length === 0) return;
    const rawQ = composeFinalPrompt({ draft: rawDraft, pastedBlocks: pasted });
    mediaChatQueue.enqueue(rawQ, mediaAttachedQuote() ?? undefined);
    questionInput.set("");
    mediaAttachedQuote.set(null);
    mediaPastedBlocks.set([]);
    mediaDraftStore.clear(props.detail().episode.id);
    mediaComposerInputRef?.focus();
  }

  function steerMediaDraft() {
    const pasted = mediaPastedBlocks();
    const rawDraft = questionInput().trim();
    if (!rawDraft && pasted.length === 0) return;
    const rawQ = composeFinalPrompt({ draft: rawDraft, pastedBlocks: pasted });
    const attached = mediaAttachedQuote();
    const epId = props.detail().episode.id;
    if (epId) {
      mediaChatQueue.pause();
      stopActiveEpisodeChat(epId);
      mediaDraftStore.clear(epId);
    }
    questionInput.set("");
    mediaAttachedQuote.set(null);
    mediaPastedBlocks.set([]);
    const prompt = attached ? formatQuotedFollowUp(attached, rawQ) : rawQ;
    void submitMediaQuestion(prompt);
  }

  function handleStopMediaChat() {
    const epId = props.detail().episode.id;
    if (!epId) return;
    mediaChatQueue.pause();
    stopActiveEpisodeChat(epId);
  }

  async function handleRewindMediaTurn(turnIdx: number) {
    const target = combinedMediaChat()[turnIdx];
    const ok = await rewindActiveEpisodeChat(turnIdx);
    if (ok && target?.role === "user") {
      localImageTurns.update((list) =>
        list.filter((t) => t.episodeId !== props.detail().episode.id)
      );
      questionInput.set(target.content);
      mediaComposerInputRef?.focus();
    }
  }

  function handleMediaAnswerSelection(e: { text: string; pageBounds?: Bounds | null; dragging: boolean }) {
    if (e.dragging) return;
    const text = (e.text || "").trim();
    if (text.length < 2 || !e.pageBounds) {
      mediaAnswerSelection.set(null);
      return;
    }
    mediaAnswerSelection.set({ text, pageBounds: e.pageBounds });
  }

  function saveMediaSnippetAsNote(snippet: string) {
    const clean = snippet.trim();
    if (!clean) return;
    const ts = extractFirstTimestampSec(clean);
    void saveHighlight(
      {
        ...mediaSourceMeta(),
        quoteOrig: clean.slice(0, 90),
        quoteZh: "",
        note: clean,
        color: "sky",
        timestampSec: ts?.seconds,
        timeLabel: ts ? `${ts.label} · ${AI_NOTE_TAG}` : AI_NOTE_TAG,
      },
      "已存为笔记"
    );
  }
  const copiedDeep = signal(false);
  const pdfLabels = { deep: "精读", guide: "导读", chat: "问答" };
  type PdfKind = keyof typeof pdfLabels;
  const pdfTitle = (kind: PdfKind) => `${props.detail().episode.title} - ${pdfLabels[kind]}`;
  const pdfTarget = () => `media:${props.detail().episode.id}`;
  const exportingPdf = (kind: PdfKind) => isExportingPdf(pdfTarget(), pdfTitle(kind));
  const lastPdf = signal<{ target: string; kind: PdfKind } | null>(null);
  const exportedPdf = () => lastPdf()?.target === pdfTarget() ? lastPdf()?.kind : null;
  let pdfTimer: ReturnType<typeof setTimeout> | undefined;
  let pdfPanelClosed = false;
  cleanup(() => {
    pdfPanelClosed = true;
    if (pdfTimer !== undefined) clearTimeout(pdfTimer);
  });
  const mediaChatScroll = createChatAutoScroll({
    isStreaming: () => Boolean(liveChatStream() || liveChatPrep() || mediaImageGen.busy() || mediaVideoGen.busy()),
  });
  cleanup(() => {
    mediaChatScroll.dispose();
  });
  const latestMediaUserIdx = computed(() => {
    const list = combinedMediaChat();
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.role === "user") return i;
    }
    return -1;
  });

  let lastDraftEpId = "";
  effect(() => {
    const epId = props.detail().episode.id;
    if (epId === lastDraftEpId) return;
    if (lastDraftEpId) {
      mediaDraftStore.set(lastDraftEpId, untracked(() => questionInput()));
    }
    lastDraftEpId = epId;
    questionInput.set(epId ? mediaDraftStore.get(epId) : "");
    mediaAttachedQuote.set(null);
    mediaAnswerSelection.set(null);
    mediaPastedBlocks.set([]);
    mediaDismissedContinueKey.set(null);
    mediaFindOpen.set(false);
    mediaFindQuery.set("");
  });

  effect(() => {
    mediaChatScroll.syncTurnCount(combinedMediaChat().length);
  });

  let mediaFocusTimer: ReturnType<typeof setTimeout> | null = null;
  let wasMediaChatTab = false;
  effect(() => {
    const isChat = shownTab() === "chat";
    if (isChat && !wasMediaChatTab && !untracked(() => mediaNoteSelection.active() || mediaFindOpen())) {
      if (mediaFocusTimer) clearTimeout(mediaFocusTimer);
      mediaFocusTimer = setTimeout(() => {
        mediaFocusTimer = null;
        if (shownTab() === "chat" && !mediaNoteSelection.active() && !mediaFindOpen()) {
          mediaComposerInputRef?.focus();
        }
      }, 60);
    } else if (!isChat && mediaFocusTimer) {
      clearTimeout(mediaFocusTimer);
      mediaFocusTimer = null;
    }
    wasMediaChatTab = isChat;
  });
  cleanup(() => {
    if (mediaFocusTimer) clearTimeout(mediaFocusTimer);
  });

  let wasMediaBusyForQueue = false;
  effect(() => {
    const busy = Boolean(liveChatStream() || liveChatPrep());
    const epId = props.detail().episode.id;
    if (wasMediaBusyForQueue && !busy && epId) {
      const next = mediaChatQueue.dequeueNext();
      if (next) {
        void submitMediaQuestion(next.quote ? formatQuotedFollowUp(next.quote, next.text) : next.text);
      }
    }
    wasMediaBusyForQueue = busy;
  });

  effect(() => {
    const isChat = shownTab() === "chat";
    const epId = props.detail().episode.id;
    if (!isChat || !epId) return;
    mediaChatScroll.syncScope(`media:${epId}`);
  });

  let prevMediaEpForChat = "";
  let prevMediaTurnCount = 0;
  effect(() => {
    const isChat = shownTab() === "chat";
    const epId = props.detail().episode.id;
    const list = combinedMediaChat();
    const count = list.length;
    if (!isChat) {
      prevMediaEpForChat = epId;
      prevMediaTurnCount = count;
      return;
    }
    if (epId === prevMediaEpForChat && count > prevMediaTurnCount && list[count - 1]?.role === "user") {
      mediaChatScroll.anchorNewTurn();
    }
    prevMediaEpForChat = epId;
    prevMediaTurnCount = count;
  });

  const positions: ReadingPositions = {};
  const reading=signal<{id:string;lines:string[]}|null>(null);

  async function runExportPdf(kind: PdfKind, html: string) {
    if (exportingPdf(kind)) return;
    const target = pdfTarget();
    try {
      const res = await exportPdfWithActivity(pdfTitle(kind), html, target, {
        fontFamily: kind === "chat" ? companionPrefs().chatFont : companionPrefs().readFont,
      });
      notifyFileSaved(pdfSavedMessage(res.path), res.path);
      if (pdfPanelClosed || pdfTarget() !== target) return;
      if (pdfTimer !== undefined) clearTimeout(pdfTimer);
      lastPdf.set({ target, kind });
      pdfTimer = setTimeout(() => lastPdf.set(null), 2200);
    } catch (e) {
      notify(pdfErrorMessage(e), "error");
    }
  }
  let soundTick=props.stopReading();
  let lastEscTick = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      aaOpen.set(false);
    }
  });

  const readFontFamily = computed(() => resolveFontFamily(companionPrefs().readFont));
  const chatFontFamily = computed(() => resolveFontFamily(companionPrefs().chatFont));
  const subMode = computed(() => sipSettings().subtitleMode || "bilingual");
  const zhFirst = computed(() => (sipSettings().subtitleOrder || "zh-first") === "zh-first");
  const isSideLayout = computed(() => (sipSettings().mediaLayout || "side") === "side");
  const readingFontSize = computed(() => sipSettings().fontSize || 17);
  const subFontSize = computed(() => sipSettings().subtitleFontSize || 15);
  const video = () => Boolean(props.detail().episode.videoId);
  const captionsOn = computed(() => video() ? sipSettings().videoSubtitleOverlay !== false : sipSettings().audioSubtitles !== false);
  const captionLabel = () => t(video() ? "media.videoOverlayToggle" : "media.audioSubtitles");

  const activeDeepJob = computed(() => getMediaAiJob("deep", props.detail().episode.id));
  const activeGuideJob = computed(() => getMediaAiJob("guide", props.detail().episode.id));
  const liveDeepStreamText = computed(() => {
    const s = episodeDeepStream();
    return s && s.episodeId === props.detail().episode.id && s.text.length > 0 ? s.text : null;
  });
  const liveGuideStreamText = computed(() => {
    const s = episodeGuideStream();
    return s && s.episodeId === props.detail().episode.id && s.text.length > 0 ? s.text : null;
  });
  const liveChatStream = computed(() => {
    const s = episodeChatStream();
    return s && s.episodeId === props.detail().episode.id ? s : null;
  });
  const liveChatPrep = computed(() => {
    const p = episodeChatPrep();
    return p && p.episodeId === props.detail().episode.id ? p : null;
  });
  const mediaInterruptedBanner = computed(() => {
    if (liveChatStream() || liveChatPrep() || resetNextChat()) return null;
    const epId = props.detail().episode.id;
    if (!epId) return null;
    const scopeKey = `media:${epId}`;
    const recovery = getInterruptedRecovery(scopeKey);
    if (recovery && mediaDismissedContinueKey() !== `${scopeKey}:rec`) {
      return { key: `${scopeKey}:rec`, label: "上次回答在退出前未完成" };
    }
    const turns = combinedMediaChat();
    const last = turns[turns.length - 1];
    if (last && last.role === "assistant" && isInterruptedReply(last.content)) {
      const k = `${scopeKey}:stop:${turns.length}`;
      if (mediaDismissedContinueKey() !== k) {
        return { key: k, label: "回答已停止，可一键接着写" };
      }
    }
    return null;
  });
  const hasTranscript = computed(() => Boolean(props.detail().transcript?.segments?.length));
  const missingTranscriptHint = computed(() => {
    if (hasTranscript()) return null;
    if (props.autoFetchingSub()) return "正在查找官方与共享字幕…";
    const rec = recognition(unifiedSettings());
    if (rec.unavailable) {
      return `尚无逐字稿 · ${rec.requestedName} 未配置密钥，请先配置或切回本机模型`;
    }
    return `尚无逐字稿 · 生成时将自动用 ${rec.shortLabel} 转写`;
  });

  const noteEpisodeId = computed(() => props.detail().episode.id);
  effect(() => {
    noteEpisodeId();
    resetNextChat.set(false);
    mediaNoteSelection.exit();
  });
  effect(mediaNoteSelection.validate);

  function AiStageProgressCard(pProps: {
    kind: "deep" | "guide";
    modelLabel: string;
    compact?: boolean;
    queueStatus?: () => string;
    onCancel?: () => void;
  }) {
    return (
      <SipAiCraftStage
        kind={pProps.kind}
        modelLabel={pProps.modelLabel}
        compact={pProps.compact}
        queueStatus={pProps.queueStatus}
        onCancel={pProps.onCancel}
      />
    );
  }

  /** Publication-grade Chinese editorial styles for Deep Read & AI Guide (SubCast ReadPrefs independent settings). */
  const editorialMarkdownStyles = computed(() => {
    const prefs = companionPrefs();
    const fs = prefs.readFontSize;
    const lh = Math.round(fs * prefs.readLineHeight);
    const ff = readFontFamily();
    const pal = activeThemePalette(colorScheme());
    return {
      root: {
        fontSize: fs,
        lineHeight: lh,
        fontFamily: ff,
        letterSpacing: prefs.readLetterSpacing,
      },
      paragraph: {
        marginBottom: Math.round(fs * prefs.readParaSpacing),
      },
      heading: {
        fontFamily: ff,
        color: pal.ink,
        fontWeight: "600" as const,
        marginTop: Math.round(fs * 1.7),
        marginBottom: Math.round(fs * 0.65),
      },
      heading1: {
        fontSize: Math.round(fs * 1.32),
        lineHeight: Math.round(fs * 1.78),
      },
      heading2: {
        fontSize: Math.round(fs * 1.18),
        lineHeight: Math.round(fs * 1.62),
      },
      heading3: {
        fontSize: Math.round(fs * 1.06),
        lineHeight: Math.round(fs * 1.52),
      },
      blockquote: {
        borderWidth: 0,
        backgroundColor: pal.list,
        color: pal.muted,
        borderRadius: 12,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 13,
        paddingBottom: 13,
        marginTop: 8,
        marginBottom: 18,
      },
      list: {
        marginBottom: 16,
      },
      listItem: {
        marginBottom: 8,
        lineHeight: Math.round(fs * 1.82),
      },
      listMarker: {
        color: SIP_ACCENT.link(colorScheme()),
      },
      link: {
        color: SIP_ACCENT.link(colorScheme()),
      },
      code: {
        backgroundColor: activeThemePalette(colorScheme()).card,
        paddingHorizontal: 5,
        paddingVertical: 1,
        borderRadius: 4,
      },
      codeBlock: {
        backgroundColor: activeThemePalette(colorScheme()).list,
        borderWidth: 1,
        borderColor: activeThemePalette(colorScheme()).border,
        borderRadius: 10,
        padding: 14,
        marginBottom: 16,
      },
      image: {
        maxWidth: "100%" as const,
        objectFit: "contain" as const,
        borderRadius: 10,
        marginTop: 12,
        marginBottom: 12,
        cursor: "zoom-in" as const,
      },
    };
  });

  const chatMarkdownStyles = computed(() => {
    const prefs = companionPrefs();
    const fs = prefs.chatFontSize;
    const pal = activeThemePalette(colorScheme());
    return {
      root: {
        fontSize: fs,
        lineHeight: Math.round(fs * prefs.chatLineHeight),
        fontFamily: chatFontFamily(),
        letterSpacing: prefs.chatLetterSpacing,
      },
      paragraph: {
        marginBottom: Math.round(fs * prefs.chatParaSpacing),
      },
      blockquote: {
        borderWidth: 0,
        backgroundColor: pal.list,
        color: pal.muted,
        borderRadius: 10,
        paddingLeft: 13,
        paddingRight: 13,
        paddingTop: 9,
        paddingBottom: 9,
        marginTop: 6,
        marginBottom: 12,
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
        marginBottom: 10,
      },
    };
  });

  function estimateReadMeta(md: string, streaming = false): string {
    const clean = md.replace(/[#*_`>\-\s]/g, "");
    const chars = clean.length;
    if (streaming) {
      return chars > 0 ? `已写 ${chars.toLocaleString()} 字` : "准备中";
    }
    const mins = Math.max(1, Math.round(chars / 420));
    return `${mins} 分钟 · ${chars.toLocaleString()} 字`;
  }

  /** Strips a redundant leading H1 heading when it duplicates the episode title already shown in our editorial masthead. */
  function cleanLeadingTitle(md: string): string {
    return md.replace(/^\s*#\s+[^\n]+\n+/, "").trimStart();
  }

  const shownTab = props.activeTab;
  effect(()=>{
    const n=props.stopReading();
    if(n!==soundTick || shownTab()!=="deep" || (reading() && reading()?.id!==props.detail().episode.id))reading.set(null);
    soundTick=n;
  });

  // Optional auto-generation when user explicitly enables autoGenerateDeep / autoGenerateGuide in Settings
  const autoDeepTriggered = new Set<string>();
  const autoGuideTriggered = new Set<string>();
  effect(() => {
    const tab = shownTab();
    const det = props.detail();
    const epId = det.episode.id;
    const hasSub = Boolean(det.transcript && det.transcript.segments.length > 0);
    if (!epId || !hasSub || !hasAiReady()) return;

    if (
      tab === "deep" &&
      sipSettings().autoGenerateDeep === true &&
      !det.deepArticle &&
      !liveDeepStreamText() &&
      !activeDeepJob() &&
      !autoDeepTriggered.has(epId)
    ) {
      autoDeepTriggered.add(epId);
      void generateActiveDeepArticle(epId, false);
    } else if (
      tab === "guide" &&
      sipSettings().autoGenerateGuide === true &&
      !det.guide &&
      !liveGuideStreamText() &&
      !activeGuideJob() &&
      !autoGuideTriggered.has(epId)
    ) {
      autoGuideTriggered.add(epId);
      void generateActiveGuide(epId, false);
    }
  });

  const companionBusyTabs = computed<Partial<Record<CompanionTab, boolean>>>(() => {
    const epId = props.detail().episode.id;
    const tasks = activeTasks();
    const subBusy =
      props.autoFetchingSub() ||
      tasks.some(
        (t) =>
          !t.done &&
          (t.id === `transcribe:${epId}` ||
            t.id === `translate:${epId}` ||
            t.id === `proofread:${epId}`)
      );
    return {
      transcript: subBusy,
      deep: Boolean(activeDeepJob() || liveDeepStreamText()),
      guide: Boolean(activeGuideJob() || liveGuideStreamText()),
      chat: Boolean(
        liveChatStream() ||
          liveChatPrep() ||
          mediaImageGen.busy() ||
          mediaVideoGen.busy()
      ),
    };
  });

  return (
    <View
      class="bg-sip-companion flex-col overflow-hidden relative"
      testID="media-companion"
      style={{ width: props.width(), flexShrink: 0, display: mediaFullscreen() ? "none" : "flex" }}
    >
      <If when={selected()}>{sel=>
        <Overlay anchor={sel().bounds} placement="top" offset={8} margin={12} onCancel={closeSelection} onPressOutside={closeSelection}>
          <SelectionBar prefix="companion" passage={()=>sel().passage} close={closeSelection}
            canLookup={/[a-zA-Z]/.test(sel().passage.quote.quoteOrig)}/>
        </Overlay>}
      </If>
      <MediaReadingHeader active={shownTab} busyTabs={companionBusyTabs} choose={props.setActiveTab} transcript={props.transcriptTab}
        width={props.width} focused={props.focused} reserveWindowButtons={props.reserveWindowButtons}
        aaRef={aaOpenAnchor.ref} aaOpen={aaOpen} toggleAa={() => aaOpen.update(v => !v)}
        swap={props.onSwap} toggleFocus={props.onFocus} collapse={props.onCollapse}/>

      {/* SubCast Context-Aware Aa Customization Popover (adapts per active tab: 字幕 / 精读·导读 / 问答) */}
      <If when={aaOpen() && shownTab() !== "cards"}>
        <Popup anchor={aaOpenAnchor} close={()=>aaOpen.set(false)}>
          <View
            class="rounded-xl border border-border bg-card p-3.5 gap-3 shadow-lg"
            style={{ width: 296 }}
          >
            {/* Context 1: 字幕排版 */}
            <If when={shownTab() === "transcript"}>
              <View class="gap-3">
                <View class="flex-row items-center justify-between pb-1 border-b border-border">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      {t("media.subtitleTypography")}
                    </Text>
                    <Text class="text-[10px] text-muted-foreground">{t("media.subtitleOnlyHint")}</Text>
                  </View>
                  <View
                    onPress={() => void resetTypographyScope("subtitle")}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[10.5px] text-sip-accent">恢复默认</Text>
                  </View>
                </View>
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">{captionLabel()}</Text>
                  <View
                    testID="settings-player-subtitles"
                    accessibilityState={{selected: captionsOn()}} accessibilityLabel={captionLabel()}
                    onPress={() => void updateSipTypography(video()
                      ? { videoSubtitleOverlay: !captionsOn() }
                      : { audioSubtitles: !captionsOn() })}
                    role="button"
                    activeStyle={sipPressStyle(false, 0.96)}
                    style={{ cursor: "pointer", ...sipColorTransition(120) }}
                    class="flex-row items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-accent"
                  >
                    <Text class="text-[11px] text-muted-foreground">
                      {captionsOn() ? "已开启" : "已关闭"}
                    </Text>
                    <SipSwitch checked={captionsOn} size="sm" interactive={false} />
                  </View>
                </View>

                <If when={!video() && captionsOn()}>
                  <View class="flex-row items-center justify-between">
                    <Text class="text-[11px] font-medium text-muted-foreground">显示下一句预读</Text>
                    <View
                      testID="settings-player-subtitles-next"
                      accessibilityState={{ selected: sipSettings().audioSubtitlesShowNext !== false }}
                      accessibilityLabel="显示下一句预读"
                      onPress={() =>
                        void updateSipTypography({
                          audioSubtitlesShowNext: !(sipSettings().audioSubtitlesShowNext !== false),
                        })
                      }
                      role="button"
                      activeStyle={sipPressStyle(false, 0.96)}
                      style={{ cursor: "pointer", ...sipColorTransition(120) }}
                      class="flex-row items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-accent"
                    >
                      <Text class="text-[11px] text-muted-foreground">
                        {sipSettings().audioSubtitlesShowNext !== false ? "已开启" : "仅当前句"}
                      </Text>
                      <SipSwitch
                        checked={() => sipSettings().audioSubtitlesShowNext !== false}
                        size="sm"
                        interactive={false}
                      />
                    </View>
                  </View>
                </If>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">{t("media.subtitleLanguage")}</Text>
                  <SipSegmentedControl<"bilingual" | "zh" | "en">
                    size="xs"
                    options={() => [
                      { id: "bilingual", label: t("reader.modeBilingual") },
                      { id: "zh", label: t("reader.modeZh") },
                      { id: "en", label: t("reader.modeOriginal") },
                    ]}
                    value={subMode}
                    onChange={(subtitleMode) => void updateSipTypography({ subtitleMode })}
                  />
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">{t("media.bilingualOrder")}</Text>
                  <SipSegmentedControl<"zh-first" | "orig-first">
                    size="xs"
                    options={() => [
                      { id: "zh-first", label: t("media.zhFirst") },
                      { id: "orig-first", label: t("media.origFirst") },
                    ]}
                    value={() => (zhFirst() ? "zh-first" : "orig-first")}
                    onChange={(subtitleOrder) => void updateSipTypography({ subtitleOrder })}
                  />
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">播放布局</Text>
                  <SipSegmentedControl<"side" | "below">
                    size="xs"
                    options={() => [
                      { id: "side", label: t("media.layoutSide"), icon: Columns2 },
                      { id: "below", label: t("media.layoutBelow"), icon: Rows2 },
                    ]}
                    value={() => (isSideLayout() ? "side" : "below")}
                    onChange={(mediaLayout) => void updateSipTypography({ mediaLayout })}
                  />
                </View>

                <FontChipStrip
                  title="字幕字体"
                  modalTitle="播客与视频字幕字体"
                  compact={true}
                  value={() => companionPrefs().subtitleFont}
                  onChange={(subtitleFont) => void updateCompanionPrefs({ subtitleFont })}
                  onBeforeOpenModal={() => aaOpen.set(false)}
                />

                <View class="flex-row items-center justify-between">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11px] font-medium text-muted-foreground">正文字号</Text>
                    <Text class="text-[10px] text-muted-foreground/80">同步全局</Text>
                  </View>
                  <View class="flex-row items-center gap-2">
                    <View
                      testID="transcript-font-dec"
                      onPress={() =>
                        void updateSipTypography({ fontSize: Math.max(14, readingFontSize() - 1) })
                      }
                      role="button"
                      activeStyle={sipPressStyle(false, 0.94)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A-</Text>
                    </View>
                    <Text
                      testID="transcript-font-value"
                      class="text-[12px] font-mono text-foreground"
                    >
                      {readingFontSize()}px
                    </Text>
                    <View
                      testID="transcript-font-inc"
                      onPress={() =>
                        void updateSipTypography({ fontSize: Math.min(24, readingFontSize() + 1) })
                      }
                      role="button"
                      activeStyle={sipPressStyle(false, 0.94)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A+</Text>
                    </View>
                  </View>
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {video() ? "画面字幕字号" : "随听字幕字号"}
                  </Text>
                  <View class="flex-row items-center gap-2">
                    <View
                      testID="player-sub-font-dec"
                      onPress={() =>
                        void updateSipTypography({ subtitleFontSize: Math.max(12, subFontSize() - 1) })
                      }
                      role="button"
                      activeStyle={sipPressStyle(false, 0.94)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A-</Text>
                    </View>
                    <Text
                      testID="player-sub-font-value"
                      class="text-[12px] font-mono text-foreground"
                    >
                      {subFontSize()}px
                    </Text>
                    <View
                      testID="player-sub-font-inc"
                      onPress={() =>
                        void updateSipTypography({ subtitleFontSize: Math.min(32, subFontSize() + 1) })
                      }
                      role="button"
                      activeStyle={sipPressStyle(false, 0.94)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A+</Text>
                    </View>
                  </View>
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字幕行高</Text>
                  <SipSegmentedControl<string>
                    size="xs"
                    options={[
                      { id: "1.4", label: "紧凑" },
                      { id: "1.6", label: "舒适" },
                      { id: "1.85", label: "舒展" },
                    ]}
                    value={() => {
                      const v = companionPrefs().subtitleLineHeight;
                      return v < 1.5 ? "1.4" : v > 1.75 ? "1.85" : "1.6";
                    }}
                    onChange={(id) => void updateCompanionPrefs({ subtitleLineHeight: Number(id) })}
                  />
                </View>
              </View>
            </If>

            {/* Context 2: 精读与导读独立排版 (SubCast ReadPrefs.tsx) */}
            <If when={shownTab() === "deep" || shownTab() === "guide"}>
              <View class="gap-3">
                <View class="flex-row items-center justify-between pb-1 border-b border-border">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      精读与导读排版
                    </Text>
                    <Text class="text-[10px] text-muted-foreground">独立设置</Text>
                  </View>
                  <View
                    onPress={() => void resetTypographyScope("read")}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[10.5px] text-sip-accent">恢复默认</Text>
                  </View>
                </View>

                <FontChipStrip
                  title="字体"
                  modalTitle="精读与导读字体"
                  compact={true}
                  value={() => companionPrefs().readFont}
                  onChange={(readFont) => void updateCompanionPrefs({ readFont })}
                  onBeforeOpenModal={() => aaOpen.set(false)}
                />

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字号</Text>
                  <View class="flex-row items-center gap-2">
                    <View
                      onPress={() =>
                        void updateCompanionPrefs({
                          readFontSize: Math.max(14, companionPrefs().readFontSize - 1),
                        })
                      }
                      role="button"
                      activeStyle={sipPressStyle(false, 0.94)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A-</Text>
                    </View>
                    <Text class="text-[12px] font-mono text-foreground">
                      {companionPrefs().readFontSize}px
                    </Text>
                    <View
                      onPress={() =>
                        void updateCompanionPrefs({
                          readFontSize: Math.min(22, companionPrefs().readFontSize + 1),
                        })
                      }
                      role="button"
                      activeStyle={sipPressStyle(false, 0.94)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A+</Text>
                    </View>
                  </View>
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">行距</Text>
                  <SipSegmentedControl<string>
                    size="xs"
                    options={[
                      { id: "1.65", label: "紧凑" },
                      { id: "1.88", label: "适中" },
                      { id: "2.08", label: "舒展" },
                    ]}
                    value={() => {
                      const v = companionPrefs().readLineHeight;
                      return v < 1.76 ? "1.65" : v > 1.98 ? "2.08" : "1.88";
                    }}
                    onChange={(id) => void updateCompanionPrefs({ readLineHeight: Number(id) })}
                  />
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">段距</Text>
                  <SipSegmentedControl<string>
                    size="xs"
                    options={[
                      { id: "0.7", label: "紧凑" },
                      { id: "1.1", label: "适中" },
                      { id: "1.5", label: "宽裕" },
                    ]}
                    value={() => {
                      const v = companionPrefs().readParaSpacing;
                      return v < 0.9 ? "0.7" : v > 1.3 ? "1.5" : "1.1";
                    }}
                    onChange={(id) => void updateCompanionPrefs({ readParaSpacing: Number(id) })}
                  />
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字距</Text>
                  <SipSegmentedControl<string>
                    size="xs"
                    options={[
                      { id: "0", label: "标准" },
                      { id: "0.4", label: "微松" },
                      { id: "0.9", label: "舒展" },
                    ]}
                    value={() => {
                      const v = companionPrefs().readLetterSpacing;
                      return v < 0.2 ? "0" : v > 0.65 ? "0.9" : "0.4";
                    }}
                    onChange={(id) => void updateCompanionPrefs({ readLetterSpacing: Number(id) })}
                  />
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">纸面</Text>
                  <SipSegmentedControl<"default" | "paper">
                    size="xs"
                    options={[
                      { id: "default", label: "默认" },
                      { id: "paper", label: "暖纸" },
                    ]}
                    value={() => (companionPrefs().readPaper === "paper" ? "paper" : "default")}
                    onChange={(readPaper) => void updateCompanionPrefs({ readPaper })}
                  />
                </View>

                <View class="flex-row items-center justify-between pt-1 border-t border-border">
                  <Text class="text-[11px] font-medium text-muted-foreground">播放布局</Text>
                  <SipSegmentedControl<"side" | "below">
                    size="xs"
                    options={() => [
                      { id: "side", label: t("media.layoutSide"), icon: Columns2 },
                      { id: "below", label: t("media.layoutBelow"), icon: Rows2 },
                    ]}
                    value={() => (isSideLayout() ? "side" : "below")}
                    onChange={(mediaLayout) => void updateSipTypography({ mediaLayout })}
                  />
                </View>
              </View>
            </If>

            {/* Context 3: AI 问答独立排版 (SubCast chatScale model) */}
            <If when={shownTab() === "chat"}>
              <View class="gap-3">
                <View class="flex-row items-center justify-between pb-1 border-b border-border">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      AI 问答排版
                    </Text>
                    <Text class="text-[10px] text-muted-foreground">独立设置</Text>
                  </View>
                  <View
                    onPress={() => void resetTypographyScope("chat")}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[10.5px] text-sip-accent">恢复默认</Text>
                  </View>
                </View>

                <FontChipStrip
                  title="问答字体"
                  modalTitle="AI 问答字体"
                  compact={true}
                  value={() => companionPrefs().chatFont}
                  onChange={(chatFont) => void updateCompanionPrefs({ chatFont })}
                  onBeforeOpenModal={() => aaOpen.set(false)}
                />

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">问答字号</Text>
                  <View class="flex-row items-center gap-2">
                    <View
                      onPress={() =>
                        void updateCompanionPrefs({
                          chatFontSize: Math.max(12, companionPrefs().chatFontSize - 1),
                        })
                      }
                      role="button"
                      activeStyle={sipPressStyle(false, 0.94)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A-</Text>
                    </View>
                    <Text class="text-[12px] font-mono text-foreground">
                      {companionPrefs().chatFontSize}px
                    </Text>
                    <View
                      onPress={() =>
                        void updateCompanionPrefs({
                          chatFontSize: Math.min(18, companionPrefs().chatFontSize + 1),
                        })
                      }
                      role="button"
                      activeStyle={sipPressStyle(false, 0.94)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A+</Text>
                    </View>
                  </View>
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">行高</Text>
                  <SipSegmentedControl<string>
                    size="xs"
                    options={[
                      { id: "1.48", label: "紧凑" },
                      { id: "1.68", label: "舒适" },
                      { id: "1.92", label: "舒展" },
                    ]}
                    value={() => {
                      const v = companionPrefs().chatLineHeight;
                      return v < 1.58 ? "1.48" : v > 1.8 ? "1.92" : "1.68";
                    }}
                    onChange={(id) => void updateCompanionPrefs({ chatLineHeight: Number(id) })}
                  />
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">段距</Text>
                  <SipSegmentedControl<string>
                    size="xs"
                    options={[
                      { id: "0.5", label: "紧凑" },
                      { id: "0.8", label: "适中" },
                      { id: "1.2", label: "宽裕" },
                    ]}
                    value={() => {
                      const v = companionPrefs().chatParaSpacing;
                      return v < 0.65 ? "0.5" : v > 1.0 ? "1.2" : "0.8";
                    }}
                    onChange={(id) => void updateCompanionPrefs({ chatParaSpacing: Number(id) })}
                  />
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字距</Text>
                  <SipSegmentedControl<string>
                    size="xs"
                    options={[
                      { id: "0", label: "标准" },
                      { id: "0.35", label: "微松" },
                      { id: "0.8", label: "舒展" },
                    ]}
                    value={() => {
                      const v = companionPrefs().chatLetterSpacing;
                      return v < 0.18 ? "0" : v > 0.58 ? "0.8" : "0.35";
                    }}
                    onChange={(id) => void updateCompanionPrefs({ chatLetterSpacing: Number(id) })}
                  />
                </View>
              </View>
            </If>
          </View>
        </Popup>
      </If>

      {/* Tab 1: Synced Bilingual Transcript */}
      <If when={shownTab() === "transcript"}>
        <MediaTranscriptBody
          detail={props.detail}
          activeSegmentIndex={props.activeSegmentIndex}
          autoFetchingSub={props.autoFetchingSub}
          enginePickerOpen={props.enginePickerOpen}
          setEnginePickerOpen={props.setEnginePickerOpen}
          onSeek={props.onSeek}
        />
      </If>

      {/* Tab 2: SubCast Deep Read (精读长文 — supports Qiaomu Deep, Community Shared & AI Generated) */}
      <If when={shownTab() === "deep"}>
        <If when={reading()}>{session=><DeepReader id={session().id} lines={session().lines} close={()=>reading.set(null)}/>}</If>
        <If when={!reading()}>
        <MediaReadingScroll id="deep" positions={positions} episode={props.detail().episode.id}
          paper={companionPrefs().readPaper === "paper"}
          ready={Boolean(props.detail().deepArticle) && !liveDeepStreamText()}>
        <If
            when={liveDeepStreamText() || props.detail().deepArticle}
            else={
              <View class="w-full items-center justify-center py-12 px-4 gap-4">
                <SipPixelFriend kind="deep" />
                <Text class="text-[15px] font-semibold text-foreground text-center">
                  整期深度精读
                </Text>
                <If
                  when={hasAiReady()}
                  else={
                    <View class="w-full items-center gap-3 pt-1">
                      <Text class="w-full text-[12px] text-muted-foreground text-center max-w-[280px] leading-[18px]">
                        配置 AI 模型或本机 Agent 后即可生成
                      </Text>
                      <View class="w-full flex-row flex-wrap items-center justify-center gap-2">
                        <SipButton
                          label="配置 AI"
                          icon={BookOpen}
                          size="sm"
                          variant="primary"
                          onPress={() => openSettingsPage("ai")}
                        />
                        <SipButton
                          label="查看示范"
                          size="sm"
                          variant="secondary"
                          onPress={() =>
                            void import("../store/firstTouch").then((m) =>
                              m.openShowcasePodcast("zhangxiaojun")
                            )
                          }
                        />
                      </View>
                    </View>
                  }
                >
                  <View class="w-full items-center gap-3.5">
                    <If when={!activeDeepJob()}>
                      <SipButton
                        label="生成深度精读"
                        loadingLabel="正在生成精读…"
                        icon={BookOpen}
                        size="md"
                        variant="primary"
                        safetyTimeoutMs={0}
                        loading={() => Boolean(activeDeepJob())}
                        onPress={() => generateActiveDeepArticle(props.detail().episode.id, false)}
                      />
                    </If>
                    <If when={!activeDeepJob() && Boolean(missingTranscriptHint())}>
                      <Text class="text-[11.5px] text-muted-foreground text-center max-w-[300px] leading-[18px]">
                        {missingTranscriptHint()}
                      </Text>
                    </If>
                    <If when={activeDeepJob()}>
                      {(job) => (
                        <AiStageProgressCard
                          kind="deep"
                          modelLabel={job().modelLabel}
                          queueStatus={() => activeDeepJob()?.queueStatus ?? ""}
                          onCancel={() => void cancelMediaAiJob("deep", props.detail().episode.id)}
                        />
                      )}
                    </If>
                  </View>
                </If>
              </View>
            }
          >
            {(article) => {
              const ep = () => props.detail().episode;
              const isStreamingNow = () => Boolean(liveDeepStreamText());
              const lines=computed(()=>isStreamingNow()?[]:readSentences(cleanLeadingTitle(article())));
              const zhTitle = () => {
                const z = translatedTitles()[ep().id];
                return z && z !== ep().title ? z : null;
              };
              return (
                <View class="w-full gap-5" style={{ maxWidth: 640 }}>
                  {/* Editorial Deep Read Masthead */}
                  <View class="gap-2.5 pb-5 border-b border-border">
                    <View class="flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                        <Text
                          class="text-[11.5px] font-semibold text-sip-accent"
                          style={{ flexShrink: 0 }}
                        >
                          {isStreamingNow() ? "撰写中…" : "精读"}
                        </Text>
                        <Text class="text-[11px] text-[#C8C4BC]" style={{ flexShrink: 0 }}>
                          ·
                        </Text>
                        <Text class="flex-1 min-w-0 line-clamp-1 text-[11.5px] text-muted-foreground">
                          {estimateReadMeta(article(), isStreamingNow())}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-0.5" style={{ flexShrink: 0 }}>
                        <If when={Boolean(activeDeepJob())}>
                          <SipButton
                            label="停止"
                            size="xs"
                            variant="ghost"
                            onPress={() => void cancelMediaAiJob("deep", ep().id)}
                          />
                        </If>
                        <SipButton
                          label="复制"
                          doneLabel="已复制"
                          icon={Copy}
                          size="xs"
                          variant="ghost"
                          done={copiedDeep}
                          onPress={() => {
                            void Clipboard.write({ text: article() });
                            copiedDeep.set(true);
                            setTimeout(() => copiedDeep.set(false), 2000);
                            notify("已复制精读长文");
                          }}
                        />
                        <SipButton
                          label="PDF"
                          loadingLabel="导出中…"
                          doneLabel="已导出"
                          icon={Download}
                          size="xs"
                          variant="ghost"
                          loading={() => exportingPdf("deep")}
                          done={() => exportedPdf() === "deep"}
                          onPress={() => {
                            const html = buildEpisodePdfHtml(props.detail(), "deep", article());
                            void runExportPdf("deep", html);
                          }}
                        />
                        <SipButton
                          label="重写"
                          loadingLabel="生成中…"
                          icon={RefreshCw}
                          size="xs"
                          variant="ghost"
                          safetyTimeoutMs={0}
                          loading={() => Boolean(activeDeepJob())}
                          onPress={() => generateActiveDeepArticle(ep().id, true)}
                        />
                      </View>
                    </View>

                    <Text
                      class="text-[21px] leading-[31px] font-semibold tracking-tight text-foreground"
                      style={{ fontFamily: readFontFamily() }}
                    >
                      {zhTitle() || ep().title}
                    </Text>
                    <If when={Boolean(zhTitle())}>
                      <Text class="text-[12.5px] leading-snug text-muted-foreground">
                        {ep().title}
                      </Text>
                    </If>
                    <View class="flex-row items-center gap-1.5">
                      <If when={lines().length>0}>
                        <SipButton testID="deep-read" size="xs" variant="secondary" icon={Volume2}
                          label={()=>resumeLine(ep().id,lines())?"继续朗读":"朗读"}
                          onPress={()=>{props.beforeReading();reading.set({id:ep().id,lines:lines()});}}/>
                      </If>
                      <Text class="flex-1 min-w-0 line-clamp-1 text-[11.5px] text-muted-foreground">
                        {[
                          props.detail().show?.title || ep().showTitle || "",
                          ep().duration ? formatDuration(ep().duration) : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Text>
                    </View>
                  </View>

                  <If when={activeDeepJob() && !isStreamingNow()}>
                    <View class="items-center">
                      <AiStageProgressCard
                        kind="deep"
                        modelLabel={activeDeepJob()?.modelLabel ?? ""}
                        queueStatus={() => activeDeepJob()?.queueStatus ?? ""}
                        onCancel={() => void cancelMediaAiJob("deep", ep().id)}
                      />
                    </View>
                  </If>

                  <TextView
                    onSelectionChange={e=>selectText("AI 精读",article(),e)}
                    markdown={citeTimes(cleanLeadingTitle(article()),props.detail(),showCiteStamps())} onLinkPress={jumpToCue}
                    contextMenu={mediaLinkContextMenu}
                    onContextMenuSelect={handleMediaLinkContextMenu}
                    onImagePress={({ image }) =>
                      openMarkdownImageLightbox(
                        cleanLeadingTitle(article()),
                        image.src
                      )
                    }
                    streamingCaret={isStreamingNow() ? <AiStreamCaret /> : undefined}
                    selectable
                    links="open"
                    styles={editorialMarkdownStyles()}
                    class="text-[#23211E] dark:text-[#EAE6DD]"
                  />
                </View>
              );
            }}
          </If>
        </MediaReadingScroll>
        </If>
      </If>

      {/* Tab 2.5: Inline Joka Xiaohongshu Multi-Card PPT Deck (zero modal overlay!) */}
      <If when={shownTab() === "cards"}>
        <MediaCardDeckPanel episodeId={() => props.detail().episode.id} />
      </If>

      {/* Tab 3: AI Guide */}
      <If when={shownTab() === "guide"}>
        <MediaReadingScroll id="guide" positions={positions} episode={props.detail().episode.id}
          paper={companionPrefs().readPaper === "paper"}
          ready={Boolean(props.detail().guide) && !liveGuideStreamText()}>
        <If
            when={liveGuideStreamText() || props.detail().guide}
            else={
              <View class="w-full items-center justify-center py-12 px-4 gap-4">
                <SipPixelFriend kind="guide" />
                <Text class="text-[15px] font-semibold text-foreground text-center">
                  核心观点与时间线
                </Text>
                <If
                  when={hasAiReady()}
                  else={
                    <View class="w-full items-center gap-3 pt-1">
                      <Text class="w-full text-[12px] text-muted-foreground text-center max-w-[280px] leading-[18px]">
                        配置 AI 模型或本机 Agent 后即可生成
                      </Text>
                      <View class="w-full flex-row flex-wrap items-center justify-center gap-2">
                        <SipButton
                          label="配置 AI"
                          icon={Feather}
                          size="sm"
                          variant="primary"
                          onPress={() => openSettingsPage("ai")}
                        />
                        <SipButton
                          label="查看示范"
                          size="sm"
                          variant="secondary"
                          onPress={() =>
                            void import("../store/firstTouch").then((m) =>
                              m.openShowcasePodcast("zhangxiaojun")
                            )
                          }
                        />
                      </View>
                    </View>
                  }
                >
                  <View class="w-full items-center gap-3.5">
                    <If when={!activeGuideJob()}>
                      <SipButton
                        label="生成 AI 导读"
                        loadingLabel="正在生成 AI 导读…"
                        icon={Feather}
                        size="md"
                        variant="primary"
                        safetyTimeoutMs={0}
                        loading={() => Boolean(activeGuideJob())}
                        onPress={() => generateActiveGuide(props.detail().episode.id, false)}
                      />
                    </If>
                    <If when={!activeGuideJob() && Boolean(missingTranscriptHint())}>
                      <Text class="text-[11.5px] text-muted-foreground text-center max-w-[300px] leading-[18px]">
                        {missingTranscriptHint()}
                      </Text>
                    </If>
                    <If when={activeGuideJob()}>
                      {(job) => (
                        <AiStageProgressCard
                          kind="guide"
                          modelLabel={job().modelLabel}
                          queueStatus={() => activeGuideJob()?.queueStatus ?? ""}
                          onCancel={() => void cancelMediaAiJob("guide", props.detail().episode.id)}
                        />
                      )}
                    </If>
                  </View>
                </If>
              </View>
            }
          >
            {(guide) => {
              const isStreamingGuide = () => Boolean(liveGuideStreamText());
              return (
                <View class="w-full gap-5" style={{ maxWidth: 640 }}>
                  <View class="flex-row items-center justify-between gap-2 pb-3.5 border-b border-border">
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                      <Text
                        class="text-[12px] font-semibold text-sip-accent"
                        style={{ flexShrink: 0 }}
                      >
                        {isStreamingGuide() ? "提炼中…" : "导读"}
                      </Text>
                      <Text class="text-[11px] text-[#C8C4BC]" style={{ flexShrink: 0 }}>
                        ·
                      </Text>
                      <Text class="flex-1 min-w-0 line-clamp-1 text-[11.5px] text-muted-foreground">
                        {estimateReadMeta(guide(), isStreamingGuide())}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-0.5" style={{ flexShrink: 0 }}>
                      <If when={Boolean(activeGuideJob())}>
                        <SipButton
                          label="停止"
                          size="xs"
                          variant="ghost"
                          onPress={() => void cancelMediaAiJob("guide", props.detail().episode.id)}
                        />
                      </If>
                      <SipButton
                        label="PDF"
                        loadingLabel="导出中…"
                        doneLabel="已导出"
                        icon={Download}
                        size="xs"
                        variant="ghost"
                        loading={() => exportingPdf("guide")}
                        done={() => exportedPdf() === "guide"}
                        onPress={() => {
                          const html = buildEpisodePdfHtml(props.detail(), "guide", guide());
                          void runExportPdf("guide", html);
                        }}
                      />
                      <SipButton
                        label="重写"
                        loadingLabel="提炼中…"
                        icon={RefreshCw}
                        size="xs"
                        variant="ghost"
                        safetyTimeoutMs={0}
                        loading={() => Boolean(activeGuideJob())}
                        onPress={() => generateActiveGuide(props.detail().episode.id, true)}
                      />
                    </View>
                  </View>

                  <If when={activeGuideJob() && !isStreamingGuide()}>
                    <View class="items-center">
                      <AiStageProgressCard
                        kind="guide"
                        modelLabel={activeGuideJob()?.modelLabel ?? ""}
                        queueStatus={() => activeGuideJob()?.queueStatus ?? ""}
                        onCancel={() => void cancelMediaAiJob("guide", props.detail().episode.id)}
                      />
                    </View>
                  </If>

                  <TextView
                    onSelectionChange={e=>selectText("AI 导读",guide(),e)}
                    markdown={citeTimes(guide(),props.detail(),showCiteStamps())} onLinkPress={jumpToCue}
                    contextMenu={mediaLinkContextMenu}
                    onContextMenuSelect={handleMediaLinkContextMenu}
                    onImagePress={({ image }) => openMarkdownImageLightbox(guide(), image.src)}
                    streamingCaret={isStreamingGuide() ? <AiStreamCaret /> : undefined}
                    selectable
                    links="open"
                    styles={editorialMarkdownStyles()}
                    class="text-[#23211E] dark:text-[#EAE6DD]"
                  />
                </View>
              );
            }}
          </If>
        </MediaReadingScroll>
      </If>

      {/* Tab 4: AI Q&A (SubCast-style clean intro + real-time streaming answers) */}
      <If when={shownTab() === "chat"}>
        <View
          class="flex-1 flex-col overflow-hidden"
          onKeyDown={(e) => {
            if (
              mediaComposerFocused() ||
              mediaFindOpen() ||
              mediaNoteSelection.active() ||
              e.defaultPrevented ||
              e.isComposing ||
              e.modifiers.platform ||
              e.modifiers.control ||
              e.modifiers.alt ||
              e.key.length !== 1
            ) {
              return;
            }
            mediaComposerInputRef?.focus();
            mediaComposerInputRef?.insertText(e.key);
          }}
        >
          <View class="flex-1 relative overflow-hidden">
          <Scroll
            testID="media-scroll-chat"
            ref={mediaChatScroll.scrollRef}
            class="flex-1"
            smoothWheel
            scrollEventThrottle={32}
            contentClass="px-4 py-4 gap-3"
            onLayout={mediaChatScroll.onViewportLayout}
            onScroll={mediaChatScroll.onScroll}
            onScrollDragStart={mediaChatScroll.onScrollDragStart}
            onWheel={mediaChatScroll.onWheel}
          >
            <If
              when={
                (!resetNextChat() && props.detail().chat.length > 0) ||
                Boolean(liveChatStream()) ||
                Boolean(liveChatPrep())
              }
              else={
                <If
                  when={hasAiReady()}
                  else={
                    <View class="rounded-2xl border border-border bg-card p-4 gap-3 items-start my-2">
                      <View class="gap-1">
                        <Text class="text-[13.5px] font-semibold text-foreground">
                          连接 AI 模型开始问答
                        </Text>
                        <Text class="text-[12px] text-muted-foreground leading-[19px]">
                          配置 DeepSeek / OpenAI / Anthropic 或本机 Coding Agent 后，即可基于完整逐字稿实时对话。
                        </Text>
                      </View>
                      <SipButton
                        label="去配置 AI 模型"
                        size="sm"
                        variant="primary"
                        onPress={() => openSettingsPage("ai")}
                      />
                    </View>
                  }
                >
                  <AiChatEmptyIntro
                    kind="media"
                    disabled={() => Boolean(liveChatStream() || liveChatPrep() || mediaVideoGen.busy())}
                    waitBanner={() =>
                      !hasTranscript() ? (
                        <AsrQuickPickerPill autoFetching={() => props.autoFetchingSub()} />
                      ) : null
                    }
                    onSelect={(prompt) => {
                      const shouldReset = resetNextChat();
                      resetNextChat.set(false);
                      void askActiveEpisode(props.detail().episode.id, prompt, shouldReset);
                    }}
                    onGenerateVideo={() => mediaVideoGen.popoverOpen.set(true)}
                  />
                </If>
              }
            >
              <Each of={combinedMediaChat()}>
                {(turn, idx) => (
                  <View class="gap-2">
                    <If when={mediaChatScroll.unreadStartIndex() === idx()}>
                      <AiNewRowsMarker />
                    </If>
                  <AiSelectableMessageRow
                    rowRef={(r) => {
                      if (idx() === latestMediaUserIdx()) mediaChatScroll.anchorRef(r);
                    }}
                    onLayout={(e) => {
                      mediaChatScroll.onTurnLayout(idx(), e);
                      if (idx() === latestMediaUserIdx()) mediaChatScroll.onAnchorLayout(e);
                    }}
                    selecting={() => mediaNoteSelection.active()}
                    selected={() => mediaNoteSelection.isSelected(idx())}
                    highlighted={() => highlightedMediaTurnIdx() === idx()}
                    onToggle={(shift) =>
                      mediaNoteSelection.toggle(
                        idx(),
                        shift,
                        combinedMediaChat().map((_, i) => i)
                      )
                    }
                    onContextEdit={
                      turn().role === "user"
                        ? () => {
                            questionInput.set(turn().content);
                            mediaComposerInputRef?.focus();
                          }
                        : undefined
                    }
                    onContextRewind={
                      turn().role === "user"
                        ? () => void handleRewindMediaTurn(idx())
                        : undefined
                    }
                    rewindFollowingCount={() => Math.max(0, combinedMediaChat().length - idx() - 1)}
                    onContextSaveSingle={() => void saveMediaSingleTurn(idx(), "pair")}
                    onContextMultiSelect={() => mediaNoteSelection.enter([idx()])}
                    onContextCopy={() => {
                      const cleaned = formatCleanCopyText(cleanAiTurnContent(turn())) || cleanAiTurnContent(turn());
                      void Clipboard.write({ text: cleaned });
                      notify("已复制内容");
                    }}
                    class={
                      turn().role === "user"
                        ? "self-stretch"
                        : "self-stretch px-1 py-1.5 gap-1.5"
                    }
                  >
                    <If
                      when={turn().role === "user"}
                      else={
                        <AiArtifactMessage
                          markdown={() =>
                            citeTimes(turn().content, props.detail(), showCiteStamps())
                          }
                          cardScope={{
                            surface: "media",
                            scopeId: props.detail().episode.id,
                            messageId: `media-${idx()}`,
                            sourceTitle: props.detail().episode.title,
                            sourceAuthor: props.detail().show?.title,
                            sourceUrl: props.detail().episode.link || props.detail().episode.audioUrl || undefined,
                            anchorValidator: {
                              mediaDurationSec: props.detail().episode.duration || undefined,
                            },
                          }}
                          onDiscussItem={(prompt) => void submitMediaQuestion(prompt)}
                          onLinkPress={jumpToCue}
                          onSeekSeconds={props.onSeek}
                          onEditVideo={runMediaVideoGen}
                          onOpenImageRedraw={openMediaImageRedraw}
                          onImageToVideo={handleMediaImageToVideo}
                          onSelectionChange={handleMediaAnswerSelection}
                          onImagePress={({ image }) =>
                            openMarkdownImageLightbox(turn().content, image.src)
                          }
                          styles={chatMarkdownStyles()}
                          class="text-foreground"
                        />
                      }
                    >
                      <AiUserMessageBubble
                        content={() => turn().content}
                        fontSize={() => companionPrefs().chatFontSize}
                        lineHeight={() =>
                          Math.round(
                            companionPrefs().chatFontSize * companionPrefs().chatLineHeight
                          )
                        }
                      />
                    </If>
                    <If when={turn().role === "assistant"}>
                      <If when={classifyAiAssistantFailureTurn(turn().content)}>
                        {(g) => (
                          <View class="flex-row items-center gap-2 pt-1">
                            <SipButton
                              label={g().label}
                              size="xs"
                              variant="primary"
                              onPress={() =>
                                openAiProviderSettings(g().providerId, g().subTab)
                              }
                            />
                          </View>
                        )}
                      </If>
                      <AiSourceStack
                        sources={() =>
                          extractAnswerSources(
                            citeTimes(turn().content, props.detail(), showCiteStamps())
                          )
                        }
                        onOpenSource={(href) => jumpToCue({ url: href })}
                      />
                      <If when={!mediaNoteSelection.active()}>
                        <AiAnswerActionBar
                          modelLabel={() => turn().model || "AI"}
                          content={() => projectMarkdownWithSipUi(turn().content, "markdown")}
                          speechContent={() => projectMarkdownWithSipUi(turn().content, "speech")}
                          drawing={() => aiDrawingTurnIdx() === idx()}
                          imageRatio={() => mediaImageGen.ratio()}
                          imageStyle={() => mediaImageGen.style()}
                          onDrawDiagram={() =>
                            openMediaImageCustomize(turn().content, idx())
                          }
                          videoGenerating={() => mediaVideoGen.busy()}
                          suggestVideo={() => shouldSuggestVideoForAnswer(turn().content)}
                          onGenerateVideo={() => mediaVideoGen.popoverOpen.set(true)}
                          onRegenerate={
                            idx() > 0 && combinedMediaChat()[idx() - 1]?.role === "user"
                              ? () => void submitMediaQuestion(combinedMediaChat()[idx() - 1]!.content)
                              : undefined
                          }
                          saved={() => mediaNoteSelection.wasSaved({ ...turn(), index: idx() })}
                          onSaveNote={() => void saveMediaSingleTurn(idx(), "pair")}
                          onSaveAnswerOnly={() => void saveMediaSingleTurn(idx(), "answer_only")}
                          onEnterMultiSelect={() => mediaNoteSelection.enter([idx()])}
                          readAloudOwnerId={() => `media-chat:${props.detail().episode.id}:${idx()}`}
                          onSaveAllChat={() =>
                            mediaNoteSelection.enter(combinedMediaChat().map((_, i) => i))
                          }
                        />
                      </If>
                    </If>
                  </AiSelectableMessageRow>
                  </View>
                )}
              </Each>
            </If>

            {/* Stage 1/2: Auto-Transcribing before AI Q&A */}
            <If when={liveChatPrep()}>
              {(prep) => {
                const pct = () => Math.max(0, Math.min(100, Math.round((prep().progress ?? 0) * 100)));
                return (
                  <View class="self-start rounded-2xl bg-card border border-border px-3.5 py-3 w-full max-w-[96%] gap-2.5">
                    <View class="flex-row items-center justify-between gap-2">
                      <Text class="text-[12.5px] font-semibold text-foreground flex-1 min-w-0 line-clamp-1">
                        步骤 1/2 · 正在获取逐字稿（{prep().engineLabel}）
                      </Text>
                      <If when={pct() > 0}>
                        <Text class="text-[11.5px] font-medium text-sip-accent">
                          {pct()}%
                        </Text>
                      </If>
                    </View>
                    <Text class="text-[11.5px] text-muted-foreground leading-[17px]">
                      {prep().message || "正在识别音频，完成后将自动继续回答…"}
                    </Text>
                    <View class="h-[4px] w-full rounded-full bg-secondary overflow-hidden">
                      <View
                        class="h-full rounded-full bg-sip-dot"
                        style={{ width: `${Math.max(6, pct())}%` }}
                      />
                    </View>
                    <View class="flex-row items-center gap-2 pt-0.5">
                      <SipButton
                        label="不等转写，先按简介回答"
                        size="xs"
                        variant="secondary"
                        onPress={() => fallbackEpisodeChatToNotes(props.detail().episode.id)}
                      />
                      <SipButton
                        label="取消"
                        size="xs"
                        variant="ghost"
                        onPress={() => void cancelEpisodeChatPrep(props.detail().episode.id)}
                      />
                    </View>
                  </View>
                );
              }}
            </If>

            {/* Live Streaming Episode Q&A Reply */}
            <If when={Boolean(liveChatStream())}>
              <If
                when={Boolean((liveChatStream()?.text.length ?? 0) > 0)}
                else={
                  <AiThinkingPill
                    label={() => mediaBusyLabel() || "AI 正在结合逐字稿思考…"}
                    steps={() => ["检索节目内容", "流式生成回答"]}
                  />
                }
              >
                <View class="self-stretch px-1 py-1.5 gap-1.5">
                  <AiArtifactMessage
                    markdown={() =>
                      citeTimes(liveChatStream()?.text ?? "", props.detail(), showCiteStamps())
                    }
                    streaming={() => true}
                    streamingCaret={<AiStreamCaret />}
                    cardScope={{
                      surface: "media",
                      scopeId: props.detail().episode.id,
                      messageId: `media-${combinedMediaChat().length}`,
                      sourceTitle: props.detail().episode.title,
                      sourceAuthor: props.detail().show?.title,
                      preview: true,
                      anchorValidator: {
                        mediaDurationSec: props.detail().episode.duration || undefined,
                      },
                    }}
                    onDiscussItem={(prompt) => void submitMediaQuestion(prompt)}
                    onLinkPress={jumpToCue}
                    onSeekSeconds={props.onSeek}
                    onImagePress={({ image }) =>
                      openMarkdownImageLightbox(liveChatStream()?.text ?? "", image.src)
                    }
                    styles={chatMarkdownStyles()}
                    class="text-foreground"
                  />
                </View>
              </If>
            </If>

            <If when={mediaImageGen.busy()}>
              <ImageGenProgressBar
                message={() => mediaImageGen.stageMessage()}
                aspectRatio={() => mediaImageGen.currentJob()?.aspectRatio ?? mediaImageGen.ratio()}
              />
            </If>

            <If when={Boolean(mediaImageGen.failedJob())}>
              <ImageGenErrorCard
                message={() => mediaImageGen.failedJob()?.error ?? "生图失败"}
                onRetry={() => void mediaImageGen.retry()}
                onDismiss={() => mediaImageGen.dismissError()}
              />
            </If>

            <If when={mediaVideoGen.busy()}>
              <VideoGenProgressBar
                message={() => mediaVideoGen.stageMessage()}
                progress={mediaVideoGen.progress}
                previewPath={mediaVideoGen.previewPath}
                onCancel={() => void mediaVideoGen.cancel()}
              />
            </If>

            <If when={Boolean(mediaVideoGen.failedJob())}>
              <VideoGenErrorCard
                message={() => mediaVideoGen.failedJob()?.error ?? "视频生成失败"}
                onRetry={() => void mediaVideoGen.retry()}
                onDismiss={() => mediaVideoGen.dismissError()}
              />
            </If>

            <If when={mediaInterruptedBanner()}>
              {(banner) => (
                <AiInterruptedContinueBanner
                  message={() => banner().label}
                  onContinue={() => {
                    const epId = props.detail().episode.id;
                    if (epId) dismissInterruptedRecovery(`media:${epId}`);
                    mediaDismissedContinueKey.set(banner().key);
                    void submitMediaQuestion(CONTINUE_GENERATION_PROMPT);
                  }}
                  onDismiss={() => {
                    const epId = props.detail().episode.id;
                    if (epId) dismissInterruptedRecovery(`media:${epId}`);
                    mediaDismissedContinueKey.set(banner().key);
                  }}
                />
              )}
            </If>

            <If when={!mediaNoteSelection.active() && !resetNextChat() && !liveChatStream() && !liveChatPrep() && combinedMediaChat().length > 0}>
              <AiFollowUpChips
                suggestions={() => ["提炼 3 条可执行建议", "这段观点有哪些局限？", "核心论点背后的依据是什么？"]}
                onPick={(p) => submitMediaQuestion(p)}
              />
            </If>
            <View
              ref={mediaChatScroll.bottomRef}
              onLayout={mediaChatScroll.onBottomLayout}
              style={{ height: 1 }}
            />
            <View style={{ height: mediaChatScroll.spacerHeight() }} />
          </Scroll>
          <AiMessageNavRail
            items={() => mediaNavItems()}
            activeTurnIndex={mediaChatScroll.activeTurnIndex}
            onJump={(turnIdx) => flashMediaTurn(turnIdx)}
          />
          <AiPrevQuestionChip
            target={() =>
              mediaFindOpen() ? null : mediaChatScroll.prevQuestionAbove(combinedMediaChat())
            }
            onJump={(turnIdx) => {
              mediaChatScroll.dismissPrevQuestionForTurn(turnIdx);
              flashMediaTurn(turnIdx);
            }}
          />
          <AiChatFindBar
            open={() => mediaFindOpen()}
            query={() => mediaFindQuery()}
            onQueryChange={(q) => mediaFindQuery.set(q)}
            matchCount={() => mediaFindMatches().length}
            activeIndex={() => mediaFindIdx()}
            onPrev={() => stepMediaFind(-1)}
            onNext={() => stepMediaFind(1)}
            onClose={() => {
              mediaFindOpen.set(false);
              mediaFindQuery.set("");
              mediaComposerInputRef?.focus();
            }}
          />
          <AiScrollToBottomPill
            testID="media-chat-jump-bottom"
            visible={mediaChatScroll.showJumpPill}
            streaming={() => Boolean(liveChatStream() || liveChatPrep())}
            unreadCount={() => mediaChatScroll.unreadCount(combinedMediaChat().length)}
            onPress={() => mediaChatScroll.jumpToBottom(true)}
          />
          <AiAnswerSelectionPill
            selection={() => mediaAnswerSelection()}
            onQuoteAsk={(text) => {
              mediaAttachedQuote.set(text);
              mediaComposerInputRef?.focus();
            }}
            onSaveNote={(text) => saveMediaSnippetAsNote(text)}
            onDismiss={() => mediaAnswerSelection.set(null)}
          />
          </View>

          <ImageGenSetupDialog
            open={() => Boolean(imageSetupTarget())}
            onClose={() => imageSetupTarget.set(null)}
            mode={() => imageSetupTarget()?.mode ?? "create"}
            contentTitle={() => props.detail().episode.title}
            contentKindLabel={() => "音视频"}
            initialStyle={() => imageSetupTarget()?.style ?? mediaImageGen.style()}
            initialRatio={() => imageSetupTarget()?.ratio ?? mediaImageGen.ratio()}
            busy={() => mediaImageGen.busy()}
            onGenerate={({ style, ratio, extraInstruction, saveAsDefault }) => {
              const target = imageSetupTarget();
              if (!target) return;
              imageSetupTarget.set(null);
              if (saveAsDefault) {
                mediaImageGen.setStyle(style);
                mediaImageGen.setRatio(ratio);
              }
              const styleLabel = getImageStylePreset(style).label;
              const finalPrompt = extraInstruction
                ? `${target.prompt}\n\n补充要求：${extraInstruction}`
                : target.prompt;
              const userLabel =
                target.mode === "redraw"
                  ? `按「${styleLabel} · ${ratio}」重画信息图`
                  : `按「${styleLabel} · ${ratio}」将上面的回答画成信息图`;
              void runMediaImageGen(
                finalPrompt,
                userLabel,
                target.turnIdx,
                ratio,
                target.rawPrompt,
                style,
                { isInfographic: true, persistRatio: saveAsDefault }
              );
            }}
          />

          <VideoGenSetupDialog
            open={() => mediaVideoGen.popoverOpen()}
            onClose={() => mediaVideoGen.popoverOpen.set(false)}
            contentTitle={() => props.detail().episode.title}
            contentKindLabel={() => "音视频"}
            sourceLabel={() => hasTranscript() ? "节目字幕" : "现有节目资料（暂无字幕）"}
            suggestedQuery={() => extractPublicTopicHint(props.detail().episode.title)}
            initialTopicPrompt={() => questionInput()}
            options={() => mediaVideoGen.options()}
            onChange={(patch, o) => mediaVideoGen.updateOptions(patch, o)}
            liveJob={() => mediaVideoGen.currentJob()}
            onCancelJob={() => void mediaVideoGen.cancel()}
            busy={() => mediaVideoGen.busy()}
            onGenerate={({ action, topicPrompt }) => {
              const title = props.detail().episode.title;
              const defaultPrompt = `请直接基于《${title}》这期节目的原文与导读核心内容，制作一条通俗、有洞见的知识讲解短视频（聚焦节目核心观点与案例，不要只复述简短对话回复）。`;
              const finalPrompt = topicPrompt
                ? `请基于这期节目《${title}》制作讲解短视频。额外要求：${topicPrompt}`
                : defaultPrompt;
              const label = topicPrompt ? `/视频 ${topicPrompt}` : "根据节目原文生成讲解视频";
              void runMediaVideoGen(finalPrompt, label, action);
              if (questionInput().trim()) questionInput.set("");
              if (aiChatMode() === "video") aiChatMode.set("ask");
            }}
          />

          {/* Unified Composer or In-Place WeChat-Style Multi-Select Bar */}
          <If
            when={mediaNoteSelection.active()}
            else={
              <View class="flex-col">
                <AiComposerQueueTray
                  items={mediaChatQueue.items}
                  paused={mediaChatQueue.paused}
                  onResume={() => {
                    mediaChatQueue.resume();
                    if (!liveChatStream() && !liveChatPrep()) {
                      const next = mediaChatQueue.dequeueNext();
                      if (next) {
                        void submitMediaQuestion(
                          next.quote ? formatQuotedFollowUp(next.quote, next.text) : next.text
                        );
                      }
                    }
                  }}
                  onClear={() => mediaChatQueue.clear()}
                  onMoveUp={(id) => mediaChatQueue.moveUp(id)}
                  onRemove={(id) => mediaChatQueue.remove(id)}
                  onSendNow={(id) => {
                    const entry = mediaChatQueue.pullForEdit(id);
                    if (!entry) return;
                    const epId = props.detail().episode.id;
                    if (epId) {
                      mediaChatQueue.pause();
                      stopActiveEpisodeChat(epId);
                    }
                    void submitMediaQuestion(
                      entry.quote ? formatQuotedFollowUp(entry.quote, entry.text) : entry.text
                    );
                  }}
                  onEdit={(id) => {
                    const entry = mediaChatQueue.pullForEdit(id);
                    if (entry) {
                      questionInput.set(entry.text);
                      mediaAttachedQuote.set(entry.quote ?? null);
                      mediaComposerInputRef?.focus();
                    }
                  }}
                />
                <AiUnifiedComposer
                  voiceTarget={() => mediaFullscreen() || mediaFindOpen() ? "" : props.detail().episode.id}
                  scope="media"
                  value={() => questionInput()}
                  onChange={(v) => questionInput.set(v)}
                  onSubmit={() => void submitMediaQuestion()}
                  onStop={handleStopMediaChat}
                  onQueueSubmit={queueMediaDraft}
                  onSteerSubmit={steerMediaDraft}
                  pastedBlocks={() => mediaPastedBlocks()}
                  onAddPastedBlock={(blk) => mediaPastedBlocks.update((prev) => [...prev, blk])}
                  onRemovePastedBlock={(id) =>
                    mediaPastedBlocks.update((prev) => prev.filter((b) => b.id !== id))
                  }
                  promptHistory={() => mediaPromptHistory()}
                  contextUsage={() => mediaContextUsage()}
                  onFocusedChange={(f) => mediaComposerFocused.set(f)}
                  onUserTyping={() => mediaChatScroll.clearUnread()}
                  placeholder={() => "就这期节目提问，或让 AI 画图解…"}
                  busy={() => Boolean(liveChatStream() || liveChatPrep())}
                  mode={() => aiChatMode()}
                  onModeChange={(m) => { aiChatMode.set(m); if (m !== "video") mediaVideoGen.popoverOpen.set(false); }}
                  ratio={() => mediaImageGen.ratio()}
                  onRatioChange={(r) => mediaImageGen.setRatio(r)}
                  imageStyle={() => mediaImageGen.style()}
                  onImageStyleChange={(s) => mediaImageGen.setStyle(s)}
                  onToggleVideoConfig={() => mediaVideoGen.popoverOpen.update((v) => !v)}
                  videoConfigOpen={() => mediaVideoGen.popoverOpen()}
                  quickPrompts={() => MEDIA_PROMPTS}
                  onPickPrompt={(p) => void submitMediaQuestion(p)}
                  hasTurns={() => !resetNextChat() && combinedMediaChat().length > 0}
                  onOpenFind={() => mediaFindOpen.set(true)}
                  onEnterMultiSelect={() =>
                    mediaNoteSelection.enter(combinedMediaChat().map((_, i) => i))
                  }
                  exportingPdf={() => exportingPdf("chat")}
                  onExportPdf={() => {
                    const d = props.detail();
                    const html = buildChatPdfHtml(
                      d.episode.title,
                      d.show?.title || d.episode.showTitle || "",
                      d.chat,
                      d.episode.link
                    );
                    void runExportPdf("chat", html);
                  }}
                  onClear={() => {
                    mediaNoteSelection.exit();
                    mediaChatQueue.clear();
                    mediaAttachedQuote.set(null);
                    mediaPastedBlocks.set([]);
                    mediaFindOpen.set(false);
                    mediaFindQuery.set("");
                    resetNextChat.set(true);
                    localImageTurns.update((list) =>
                      list.filter((t) => t.episodeId !== props.detail().episode.id)
                    );
                    mediaChatScroll.resetToBottom();
                    notify("下一条消息将开启新对话");
                  }}
                  attachedQuote={() => mediaAttachedQuote()}
                  onClearQuote={() => mediaAttachedQuote.set(null)}
                  inputRef={(r) => {
                    mediaComposerInputRef = r;
                  }}
                />
              </View>
            }
          >
            <AiMultiSelectActionBar
              selectedCount={() => mediaNoteSelection.counts(buildMediaSelectableTurns()).total}
              userCount={() => mediaNoteSelection.counts(buildMediaSelectableTurns()).user}
              assistantCount={() => mediaNoteSelection.counts(buildMediaSelectableTurns()).assistant}
              totalCount={() => buildMediaSelectableTurns().length}
              savingMode={() => mediaNoteSelection.savingMode()}
              onSelectAll={() => mediaNoteSelection.selectAll(buildMediaSelectableTurns())}
              onSelectAnswersOnly={() => mediaNoteSelection.selectAnswersOnly(buildMediaSelectableTurns())}
              onMergeSave={() => void saveMediaTurnsMerged()}
              onAiRefineSave={() => void saveMediaTurnsRefined()}
              onSaveEach={() => void saveMediaTurnsEach()}
              onSharePoster={() => {
                const pickedIds = new Set(mediaNoteSelection.selectedIndices());
                const picked = buildMediaSelectableTurns().filter((t) =>
                  pickedIds.has(t.index)
                );
                if (picked.length === 0) return;
                const d = props.detail();
                openPosterForQuote(
                  buildMultiSelectPosterDraft({
                    turns: picked,
                    sourceTitle: d.episode.title,
                    sourceAuthor: d.show?.title || d.episode.showTitle || "Sip 音视频伴读",
                    shareUrl: d.episode.link ?? undefined,
                  })
                );
                mediaNoteSelection.exit();
              }}
              onClose={() => mediaNoteSelection.exit()}
            />
          </If>
        </View>
      </If>
    </View>
  );
}
