/**
 * [INPUT]: knowledge 按当前来源提供划线。输入框用当前会话标识隔离听写。工作区指定目录或搜索。i18n 提供导航文案。desktopFiles 提供本机路径或文件操作文案。videoSource 提供原文。useChatVideoGen 隔离单次联网与视频编辑。SIP_ACCENT 提供品牌橙。MarkdownNoteView 负责多行 Markdown 批注渲染。depends on nsh primitives, Input/TextView from "nsh/base", sipApi, appStore, bookStore.bookNotes, fonts, ChatModelPicker, AiChatEmptyIntro, textHighlights, Icons, SipButton
 * [OUTPUT]: 问答仅在打开或切换内容时回到底部。编辑本书术语，切换问答风格与多书对照。会话栏放置回底与问题跳转。首答沿用请求时的会话编号。手动翻阅后保存不触发回底。目录保留分组。带链接的章节回传跳转目标。保存前冻结书籍、会话及逐条回跳位置。迟到回执不改当前会话。区分尚未搜索与搜索无结果。本书笔记支持多行 Markdown 编辑、回车换行、自适应高度、WeRead 与本地批注富排版渲染。移除 AI 伴读顶部 Q1/Q2/Q3 导航条，采用方案 A「提问顶置（发送瞬间乐观展示提问气泡）+ 屏外静默生成 + 会话栏回底」，问答选区浮条复用 `createAiAnswerSelectionState` 并补齐「存笔记」动作，升级为零弹窗瞬存笔记 + 微信式多选消息（提问/回答独立 checkbox、Shift 连选、右键菜单、`/笔记`、`Cmd+Shift+S`）合并/逐条/AI 提炼并保留页码/CFI 原文回跳。exports BookReaderInspector 4-tab right reading companion (AI 伴读 with full Markdown TextView rendering + 20 custom prompts + slash menu + drafts + multi-select save-as-note | 目录与书签与书内搜索 | 本书笔记 | 遵循 `cardsProvider`/`defaultProvider` 场景路由与张数设置的知识卡片)
 * [POS]: Right resizable inspector column paired with BookReaderWorkspace
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { highlightsForSource } from "../store/knowledge";
import { t } from "../utils/i18n";
import { isNetBookSourcesEnabled } from "../utils/labs";
import { toFileUrl } from "../utils/desktopFiles";
import { colorScheme } from "nsh";
import { sipButtonTransition, sipColorTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { cleanup, Clipboard, computed, effect, keymap, openUrl, Scroll, signal, Text, untracked, View, type InputRef, type ViewRef } from "nsh";
import { Input, TextView } from "nsh/base";
import { sipApi } from "../api/client";
import {
  activeChatModel,
  activeChatProviderId,
  companionPrefs,
  deleteHighlightById,
  escapeDismissTick,
  notify,
  openKnowledgeHub,
  openPosterForQuote,
  requestChatFocus,
  saveHighlight,
  saveIndividualChatNotes,
  sipSettings,
  startAiStreamPoll,
  openAiProviderSettings,
  updateHighlightNoteById,
  vocabBook,
} from "../store/appStore";
import { openWordCard } from "./WordCard";
import { resolveFontFamily } from "../utils/fonts";
import {
  bookNotes, books, openBookReader, weReadStatus, bookQuickPrompts,
  saveQuickPromptsList,
} from "../store/bookStore";
import { Popup, popupAnchor } from "./Popup";
import type {
  BookAnswerStyle,
  BookBookmark,
  BookChatSession,
  BookItem,
  BookQuickPrompt,
  BookTocItem,
  HighlightItem,
  SmartAnnotationCandidate,
} from "../types";
import { HIGHLIGHT_PALETTE, parseHighlightColor, stripHighlightColorTag } from "../utils/textHighlights";
import { AiChatEmptyIntro, AiStreamCaret } from "./AiChatEmptyIntro";
import { AiArtifactMessage } from "./AiArtifactCard";
import { hydrateSipUiStates } from "../store/sipUiState";
import { projectMarkdownWithSipUi } from "../utils/sipUi";
import { bookVideoSource } from "../utils/videoSource";
import { useChatVideoGen } from "../utils/useChatVideoGen";
import { type VideoAction, detectVideoIntent, extractPublicTopicHint, shouldSuggestVideoForAnswer } from "../utils/videoArtifacts";
import { VideoGenErrorCard, VideoGenProgressBar } from "./VideoGenPopover";
import { VideoGenSetupDialog } from "./VideoGenSetupDialog";
import {
  buildMindMapPrompt,
  buildVisualArtifactPrompt,
} from "../utils/aiArtifacts";
import {
  AiAnswerActionBar,
  AiAnswerSelectionPill,
  createAiAnswerSelectionState,
  AiChatFindBar,
  AiComposerQueueTray,
  AiFollowUpChips,
  AiInterruptedContinueBanner,
  AiMessageNavRail,
  AiMultiSelectActionBar,
  AiNewRowsMarker,
  AiPrevQuestionChip,
  AiReasoningTrace,
  AiScrollToBottomPill,
  AiSelectableMessageRow,
  AiSourceStack,
  AiThinkingPill,
  AiUnifiedComposer,
  buildClientGroundedSources,
  buildDiagramPromptFromAnswer,
  createChatAutoScroll,
  extractAnswerSources,
  detectImageIntent,
  parseImageCommand,
  splitThinkingAndBody,
  type AiComposerMode,
  type ImageAspectRatio,
  type VerifiedSourceAnchor,
} from "./AiChatPrimitives";
import {
  buildInterruptedReplyMarkdown,
  buildMultiSelectPosterDraft,
  clearChatInFlight,
  composeFinalPrompt,
  CONTINUE_GENERATION_PROMPT,
  createChatQueueState,
  dismissInterruptedRecovery,
  estimateChatContextUsage,
  findChatMatches,
  formatCleanCopyText,
  formatQuotedFollowUp,
  getInterruptedRecovery,
  isInterruptedReply,
  markChatInFlight,
  type PastedTextBlock,
} from "../utils/chatInteractions";
import {
  AI_NOTE_TAG,
  cleanAiTurnContent,
  createChatNoteSelectionState,
  formatIndividualNotePayloads,
  formatMergedChatNote,
  formatSingleTurnPayload,
  type AiSelectableTurn,
} from "../utils/aiChatNotes";
import { AiUserMessageBubble } from "./AiUserMessageBubble";
import { expandSlashQuickPrompt } from "../utils/quickPrompts";
import { classifyAiAssistantFailureTurn } from "../utils/aiErrorAction";
import { useChatImageGen } from "../utils/useChatImageGen";
import {
  getImageStylePreset,
  normalizeInfographicStyle,
  type AiImageArtifactData,
  type InfographicStyleId,
} from "../utils/imageArtifacts";
import { ImageGenSetupDialog } from "./ImageGenSetupDialog";
import type { VideoAspectRatio } from "../utils/videoArtifacts";
import { ImageGenErrorCard, ImageGenProgressBar } from "./AiImageArtifactCard";
import { MarkdownNoteView } from "./MarkdownNoteView";
import { HighlightColorDotPicker, HighlightDeleteAction } from "./HighlightManageControls";
import { openMarkdownImageLightbox } from "../utils/articleImages";
import {
  Bookmark,
  BookOpen,
  Check,
  Clock,
  Copy,
  Feather,
  Highlighter,
  Ico,
  ImageIcon,
  Layers,
  PenLine,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
  X,
} from "./Icons";
import {
  CARD_COUNT_MAX,
  CARD_COUNT_MIN,
  CARD_COUNT_PRESETS,
  isPresetCardCount,
  normalizeCardTargetCount,
} from "./ArtControls";
import { SipButton } from "./SipButton";
import { SipSpinner } from "./SipArt";

export interface BookAiContextState {
  kind: "selection" | "page" | "pdfFull" | "pdfFullTrimmed";
  label: string;
  text: string;
  sourceChars: number;
  cfi?: string;
  page?: number;
  imageDataUrl?: string;
  imageBase64?: string;
}

export interface BookSearchHit {
  cfi: string;
  page: number;
  chapter: string;
  excerpt: string;
}

export interface BookReaderInspectorProps {
  book: () => BookItem;
  tab: () => "ai" | "toc" | "notes" | "cards";
  requestedNavSubTab?: () => { tab: "toc" | "bookmarks" | "search"; n: number } | null;
  onTabChange: (t: "ai" | "toc" | "notes" | "cards") => void;
  width: () => number;
  toc: () => BookTocItem[];
  bookmarks: () => BookBookmark[];
  chats: () => BookChatSession[];
  initialDraft: () => string;
  currentCfi: () => string;
  currentPage: () => number;
  currentFraction: () => number;
  currentChapter: () => string;
  aiContext: () => BookAiContextState | null;
  onDetachAiContext: () => void;
  searchHits: () => BookSearchHit[];
  searchBusy: () => boolean;
  onRunSearch: (q: string) => void;
  onJumpTo: (opts: { cfi?: string; href?: string; page?: number; quote?: string; saveReturnPoint?: boolean }) => void;
  onBookmarksChanged: (list: BookBookmark[]) => void;
  onChatsChanged: (list: BookChatSession[]) => void;
  onRequestVideoChapter: () => Promise<string>;
  onRequestChapterText: () => Promise<string>;
  smartCandidates?: () => SmartAnnotationCandidate[];
  smartAnnotBusy?: () => boolean;
  smartAnnotIntensity?: () => "concise" | "standard" | "detailed";
  onSmartIntensityChange?: (next: "concise" | "standard" | "detailed") => void;
  onRunSmartAnnotations?: () => void;
  onAcceptSmartCandidate?: (cand: SmartAnnotationCandidate) => void;
  onDismissSmartCandidate?: (id: string) => void;
  onAcceptAllSmartCandidates?: () => void;
  onClearSmartCandidates?: () => void;
  onExportBookNoteToFolder?: () => void;
}

export function BookReaderInspector(props: BookReaderInspectorProps) {
  // ── AI Companion State ─────────────────────────────────────────────────────
  // 初次打开跟随载入的首个会话。点「新对话」后保持空白。
  const selectedSessionId = signal<string | null>(null);
  const activeSessionId = computed(() => selectedSessionId() ?? props.chats()[0]?.id ?? "");
  effect(() => {
    const bookId = props.book().id;
    const sessId = activeSessionId() || "default";
    if (bookId) void hydrateSipUiStates("book", `${bookId}:${sessId}`);
  });
  const draft = signal("");
  const sending = signal(false);
  const streamText = signal("");
  const liveSources = signal<VerifiedSourceAnchor[]>([]);
  const contextExpanded = signal(false);
  const promptManagerOpen = signal(false);
  const morePromptsOpen = signal(false);
  const editPrompts = signal<BookQuickPrompt[]>([]);
  const answerStyle = signal<BookAnswerStyle>("standard");
  const extraBookIds = signal<string[]>([]);
  const scopePickerOpen = signal(false);
  const scopePickerAnchor = popupAnchor();
  const scopeSearch = signal("");
  const otherBooks = computed(() => {
    const q = scopeSearch().trim().toLowerCase();
    return books().filter((b) => {
      if (b.id === props.book().id) return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        (b.author || "").toLowerCase().includes(q)
      );
    });
  });
  const bookNoteSelection = createChatNoteSelectionState(bookNoteScope, buildBookSelectableTurns);
  const bookChatQueue = createChatQueueState();
  const bookAttachedQuote = signal<string | null>(null);
  const bookPastedBlocks = signal<PastedTextBlock[]>([]);
  const bookComposerFocused = signal(false);
  const bookDismissedContinueKey = signal<string | null>(null);
  const bookAnswerSelection = createAiAnswerSelectionState();
  const bookFindOpen = signal(false);
  const bookFindQuery = signal("");
  const bookFindIdx = signal(0);
  const highlightedBookTurnIdx = signal<number | null>(null);
  let bookComposerInputRef: InputRef | null = null;
  let bookHighlightTimer: ReturnType<typeof setTimeout> | null = null;
  let activeBookStreamKey: string | null = null;
  const cancelledBookStreamKeys = new Set<string>();
  const confirmDeleteChatId = signal<string | null>(null);
  const aiChatMode = signal<AiComposerMode>("ask");
  const aiDrawingTurnIdx = signal<number | null>(null);
  const pendingUserQuestion = signal<{ content: string; sourceQuote?: string } | null>(null);
  const chatScroll = createChatAutoScroll({
    isStreaming: () => sending() || bookImageGen.busy() || bookVideoGen.busy(),
  });
  cleanup(() => {
    chatScroll.dispose();
  });
  const localBookImageTurns = signal<Array<{ bookId: string; role: "user" | "assistant"; content: string; model?: string; createdAt?: number }>>([]);
  const bookImageGen = useChatImageGen(() => `book:${props.book().id}`);
  const bookVideoGen = useChatVideoGen(() => `book:${props.book().id}`);

  function appendPersistedBookTurn(
    bookId: string,
    turn: { role: "user" | "assistant"; content: string; model?: string; createdAt?: number },
    sessionIdHint?: string
  ) {
    const createdAt = turn.createdAt ?? Date.now();
    void sipApi
      .appendChatTurns({
        targetKey: `book:${bookId}`,
        sessionId: sessionIdHint || activeSessionId() || undefined,
        turns: [{ role: turn.role, content: turn.content, model: turn.model, createdAt }],
      })
      .then((res) => {
        if (props.book().id !== bookId) return;
        if (Array.isArray(res?.sessions)) {
          props.onChatsChanged(res.sessions);
        }
        if (res?.session?.id && !activeSessionId()) {
          selectedSessionId.set(res.session.id);
        }
      })
      .catch(() => {
        // Fallback to local turns only if native bridge is unavailable
        localBookImageTurns.update((list) => [
          ...list,
          { bookId, role: turn.role, content: turn.content, model: turn.model, createdAt },
        ]);
      });
  }

  async function runBookVideoGen(
    promptText: string,
    displayUserLabel?: string,
    action?: VideoAction
  ) {
    const book = props.book();
    const originSessionId = activeSessionId() || undefined;
    const cleanPrompt =
      promptText.trim() || `请将《${book.title}》核心洞见做成一条有创意的讲解短视频`;
    if (bookVideoGen.busy()) return;
    appendPersistedBookTurn(
      book.id,
      {
        role: "user",
        content: displayUserLabel || `/视频 ${cleanPrompt}`,
      },
      originSessionId
    );
    const images: Array<{ url: string; caption?: string }> = [];
    if (book.coverPath) {
      images.push({
        url: toFileUrl(book.coverPath),
        caption: book.title,
      });
    }
    const ctx = props.aiContext();
    const isPdf = book.format.toLowerCase() === "pdf";
    const attached = ctx?.kind === "page" && !isPdf ? undefined : ctx?.text;
    const readChapter = isPdf ? props.onRequestChapterText : props.onRequestVideoChapter;
    await bookVideoGen.start({
      targetKey: `book:${book.id}`,
      prompt: cleanPrompt,
      title: `${book.title}${props.currentChapter() ? ` · ${props.currentChapter()}` : ""}`,
      source: async () => {
        if (props.book().id !== book.id) throw new Error("请返回原书再生成视频");
        const source = await bookVideoSource(attached, readChapter);
        if (props.book().id !== book.id) throw new Error("阅读位置已变更，请回原书重试");
        return source;
      },
      contentKind: "book",
      images,
      action,
      onOpen: () => {
        requestChatFocus(`book:${book.id}`);
        void openBookReader(book.id);
      },
      onSuccess: (markdown, modelLabel) => {
        appendPersistedBookTurn(
          book.id,
          {
            role: "assistant",
            content: markdown,
            model: modelLabel,
          },
          originSessionId
        );
      },
      onError: (errMd) => {
        appendPersistedBookTurn(
          book.id,
          {
            role: "assistant",
            content: errMd,
            model: "VideoGen",
          },
          originSessionId
        );
      },
    });
  }

  const imageSetupTarget = signal<{
    mode: "create" | "redraw";
    prompt: string;
    rawPrompt: string;
    turnIdx?: number;
    style: InfographicStyleId;
    ratio: ImageAspectRatio;
  } | null>(null);

  async function runBookImageGen(
    promptText: string,
    displayUserLabel?: string,
    turnIdx?: number,
    overrideRatio?: ImageAspectRatio,
    rawPrompt?: string,
    overrideStyle?: InfographicStyleId,
    opts?: { isInfographic?: boolean; isDrawMode?: boolean; persistRatio?: boolean }
  ) {
    if (!promptText.trim() || bookImageGen.busy()) return;
    if (overrideRatio && opts?.persistRatio !== false) bookImageGen.setRatio(overrideRatio);
    const book = props.book();
    const bookId = book.id;
    const originSessionId = activeSessionId() || undefined;
    if (turnIdx !== undefined) aiDrawingTurnIdx.set(turnIdx);
    appendPersistedBookTurn(
      bookId,
      { role: "user", content: displayUserLabel || `/画图 ${promptText}` },
      originSessionId
    );
    chatScroll.jumpToBottom(true);
    setTimeout(() => chatScroll.jumpToBottom(true), 80);
    try {
      const ctx = props.aiContext();
      await bookImageGen.start({
        targetKey: `book:${bookId}`,
        prompt: promptText,
        rawPrompt: rawPrompt || promptText,
        title: `${book.title}${props.currentChapter() ? ` · ${props.currentChapter()}` : ""}`,
        body: ctx?.text || "",
        kindLabel: "电子书",
        aspectRatio: overrideRatio,
        style: overrideStyle,
        isInfographic: opts?.isInfographic,
        isDrawMode: opts?.isDrawMode,
        onOpen: () => {
          requestChatFocus(`book:${bookId}`);
          void openBookReader(bookId);
        },
        onSuccess: (markdown, modelLabel) => {
          appendPersistedBookTurn(
            bookId,
            {
              role: "assistant",
              content: markdown,
              model: modelLabel,
            },
            originSessionId
          );
        },
        onError: (errMd) => {
          appendPersistedBookTurn(
            bookId,
            {
              role: "assistant",
              content: errMd,
              model: "ImageGen",
            },
            originSessionId
          );
        },
      });
    } finally {
      aiDrawingTurnIdx.set(null);
    }
  }

  function openBookImageRedraw(image: AiImageArtifactData) {
    const basePrompt = image.rawPrompt || image.prompt || `《${props.book().title}》核心视觉图解`;
    const style =
      image.style && image.style !== "auto"
        ? normalizeInfographicStyle(image.style)
        : bookImageGen.style();
    imageSetupTarget.set({
      mode: "redraw",
      prompt: basePrompt,
      rawPrompt: basePrompt,
      style,
      ratio: image.aspectRatio,
    });
  }

  function openBookImageCustomize(answer: string, turnIdx?: number) {
    const prompt = buildDiagramPromptFromAnswer(answer, props.book().title);
    imageSetupTarget.set({
      mode: "create",
      prompt,
      rawPrompt: prompt,
      turnIdx,
      style: bookImageGen.style(),
      ratio: bookImageGen.ratio(),
    });
  }

  function handleBookImageToVideo(image: AiImageArtifactData) {
    const vidRatio: VideoAspectRatio = image.aspectRatio === "4:3" ? "16:9" : image.aspectRatio;
    bookVideoGen.updateOptions({ aspectRatio: vidRatio });
    void runBookVideoGen(
      image.rawPrompt || image.prompt || `请基于《${props.book().title}》生成一条知识讲解短视频`,
      `按 ${vidRatio} 将图解延伸为讲解视频`
    );
  }

  // ── TOC / Bookmarks / Search Sub-tabs ──────────────────────────────────────
  const navSubTab = signal<"toc" | "bookmarks" | "search">("toc");
  const bookmarkInput = signal("");
  const searchQuery = signal("");
  const searchExecuted = signal(false);
  let lastReqNavN = 0;
  effect(() => {
    const req = props.requestedNavSubTab?.();
    if (req && req.n !== lastReqNavN) {
      lastReqNavN = req.n;
      navSubTab.set(req.tab);
    }
  });

  // ── Notes Sub-state ────────────────────────────────────────────────────────
  const colorFilter = signal<string>("all");
  const notesSubTab = signal<"highlights" | "vocab">("highlights");
  const bookVocabWords = computed(() => {
    const b = props.book();
    if (!b) return [];
    const bookKey = `book:${b.id}`;
    return (vocabBook()?.words ?? []).filter((w) => w.episodeId === bookKey || w.episodeTitle === b.title);
  });
  const editingNoteId = signal<string | null>(null);
  const editingNoteVal = signal("");
  const editingNoteHeight = signal(124);
  const savingNoteId = signal<string | null>(null);
  function openNoteEditor(id: string, currentText: string) {
    editingNoteHeight.set(124);
    editingNoteVal.set(currentText);
    editingNoteId.set(id);
  }

  // ── Book Knowledge Cards Sub-state ─────────────────────────────────────────
  const cardsLoading = signal(false);
  const cardsSlides = signal<
    { kind: string; kicker: string; title: string; subtitle: string; body: string; bullets: string[]; quote: string }[]
  >([]);
  const cardsSource = signal("");
  const cardIndex = signal(0);
  const bookCountOverride = signal<number | null | undefined>(undefined);
  const activeBookTargetCount = computed<number | null>(() =>
    bookCountOverride() !== undefined
      ? normalizeCardTargetCount(bookCountOverride()!)
      : normalizeCardTargetCount(sipSettings().cardTargetCount)
  );
  const loadedBookTargetCount = signal<number | null>(null);
  const bookCustomCountOpen = signal(false);
  const bookCustomCountInput = signal("");
  const isBookCustomCountActive = computed(
    () =>
      bookCustomCountOpen() ||
      (activeBookTargetCount() !== null && !isPresetCardCount(activeBookTargetCount()))
  );

  let lastBookId = "";
  let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let activeStopPoll: (() => void) | null = null;
  const autoCardsBooks = new Set<string>();

  cleanup(() => {
    if (draftSaveTimer) {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = null;
    }
    activeStopPoll?.();
    activeStopPoll = null;
  });

  effect(() => {
    const b = props.book();
    if (b.id !== lastBookId) {
      lastBookId = b.id;
      draft.set(props.initialDraft() || "");
      selectedSessionId.set(null);
      cardsSlides.set([]);
      cardIndex.set(0);
      bookCountOverride.set(undefined);
      loadedBookTargetCount.set(null);
      bookCustomCountOpen.set(false);
    }
  });

  effect(() => {
    const bId = props.book().id;
    if (
      props.tab() === "cards" &&
      sipSettings().autoGenerateCards === true &&
      cardsSlides().length === 0 &&
      !cardsLoading() &&
      !autoCardsBooks.has(bId)
    ) {
      autoCardsBooks.add(bId);
      void handleGenerateBookCards(false);
    }
  });

  const activeSession = computed<BookChatSession | null>(() => {
    const id = activeSessionId();
    const list = props.chats();
    return list.find((s) => s.id === id) ?? null;
  });

  const bookLocalTurns = computed(() =>
    localBookImageTurns().filter((t) => t.bookId === props.book().id)
  );
  const latestPersistedBookUserIdx = computed(() => {
    const turns = activeSession()?.turns ?? [];
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i]?.role === "user") return i;
    }
    return -1;
  });
  const latestLocalBookUserIdx = computed(() => {
    const turns = bookLocalTurns();
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i]?.role === "user") return i;
    }
    return -1;
  });
  const bookFindMatches = computed(() =>
    findChatMatches(activeSession()?.turns ?? [], bookFindQuery())
  );
  const bookNavItems = computed(() =>
    (activeSession()?.turns ?? [])
      .map((t, i) => ({ turnIndex: i, role: t.role, label: t.content }))
      .filter((t) => t.role === "user")
      .map(({ turnIndex, label }) => ({ turnIndex, label }))
  );
  const bookPromptHistory = computed(() =>
    (activeSession()?.turns ?? [])
      .filter((t) => t.role === "user")
      .map((t) => t.content)
  );
  const bookContextUsage = computed(() =>
    estimateChatContextUsage({
      sourceChars: props.aiContext()?.text?.length ?? 0,
      turns: activeSession()?.turns ?? [],
      modelName: activeChatModel(),
    })
  );
  const bookInterruptedBanner = computed(() => {
    if (sending()) return null;
    const bid = props.book().id;
    const sid = activeSession()?.id ?? "";
    if (!bid) return null;
    const scopeKey = `book:${bid}:${sid}`;
    const recovery = getInterruptedRecovery(scopeKey);
    if (recovery && bookDismissedContinueKey() !== `${scopeKey}:rec`) {
      return { key: `${scopeKey}:rec`, label: "上次回答在退出前未完成" };
    }
    const turns = activeSession()?.turns ?? [];
    const last = turns[turns.length - 1];
    if (last && last.role === "assistant" && isInterruptedReply(last.content)) {
      const k = `${scopeKey}:stop:${turns.length}`;
      if (bookDismissedContinueKey() !== k) {
        return { key: k, label: "回答已停止，可一键接着写" };
      }
    }
    return null;
  });

  function flashBookTurn(idx: number) {
    highlightedBookTurnIdx.set(idx);
    chatScroll.scrollToTurn(idx, true);
    if (bookHighlightTimer) clearTimeout(bookHighlightTimer);
    bookHighlightTimer = setTimeout(() => {
      highlightedBookTurnIdx.set(null);
    }, 1200);
  }

  function stepBookFind(delta: 1 | -1) {
    const matches = bookFindMatches();
    if (matches.length === 0) return;
    const next = (bookFindIdx() + delta + matches.length) % matches.length;
    bookFindIdx.set(next);
    const hit = matches[next];
    if (hit) flashBookTurn(hit.turnIndex);
  }

  let prevFindQueryForBook = "";
  effect(() => {
    const q = bookFindQuery();
    if (q === prevFindQueryForBook) return;
    prevFindQueryForBook = q;
    bookFindIdx.set(0);
    const first = untracked(() => bookFindMatches())[0];
    if (first) flashBookTurn(first.turnIndex);
  });

  cleanup(() => {
    if (bookHighlightTimer) clearTimeout(bookHighlightTimer);
  });

  // Restore saved reading offset or snap to bottom when opening AI tab or switching book/session
  let lastBookIdForReset = "";
  effect(() => {
    const isAi = props.tab() === "ai";
    const bid = props.book().id;
    const sid = activeSessionId();
    if (!isAi || !bid) return;
    if (lastBookIdForReset && lastBookIdForReset !== bid) {
      pendingUserQuestion.set(null);
      bookAttachedQuote.set(null);
      bookPastedBlocks.set([]);
      bookDismissedContinueKey.set(null);
      bookAnswerSelection.dismiss();
      bookFindOpen.set(false);
      bookFindQuery.set("");
    }
    lastBookIdForReset = bid;
    chatScroll.syncScope(`book:${bid}:${sid}`);
  });

  effect(() => {
    chatScroll.syncTurnCount(activeSession()?.turns?.length ?? 0);
  });

  let bookFocusTimer: ReturnType<typeof setTimeout> | null = null;
  let wasBookAiTab = false;
  effect(() => {
    const isAi = props.tab() === "ai";
    if (isAi && !wasBookAiTab && !untracked(() => bookNoteSelection.active() || bookFindOpen())) {
      if (bookFocusTimer) clearTimeout(bookFocusTimer);
      bookFocusTimer = setTimeout(() => {
        bookFocusTimer = null;
        if (props.tab() === "ai" && !bookNoteSelection.active() && !bookFindOpen()) {
          bookComposerInputRef?.focus();
        }
      }, 60);
    } else if (!isAi && bookFocusTimer) {
      clearTimeout(bookFocusTimer);
      bookFocusTimer = null;
    }
    wasBookAiTab = isAi;
  });
  cleanup(() => {
    if (bookFocusTimer) clearTimeout(bookFocusTimer);
  });

  let wasBookSendingForQueue = false;
  effect(() => {
    const isSending = sending();
    const bid = props.book().id;
    if (wasBookSendingForQueue && !isSending && bid) {
      const next = bookChatQueue.dequeueNext();
      if (next) {
        void sendQuestion(next.quote ? formatQuotedFollowUp(next.quote, next.text) : next.text);
      }
    }
    wasBookSendingForQueue = isSending;
  });

  let prevBookScopeKey = "";
  let wasSending = false;
  let prevLocalTurnCount = 0;
  effect(() => {
    const isAi = props.tab() === "ai";
    const scopeKey = `${props.book().id}:${activeSession()?.id ?? ""}`;
    const localList = bookLocalTurns();
    const localCount = localList.length;
    const isSending = sending();
    if (!isAi || scopeKey !== prevBookScopeKey) {
      prevBookScopeKey = scopeKey;
      wasSending = isSending;
      prevLocalTurnCount = localCount;
      return;
    }
    const startedSending = isSending && !wasSending;
    const appendedLocalUser =
      localCount > prevLocalTurnCount && localList[localCount - 1]?.role === "user";
    if (startedSending || appendedLocalUser) {
      chatScroll.anchorNewTurn();
    }
    wasSending = isSending;
    prevLocalTurnCount = localCount;
  });

  const allNotes=signal<HighlightItem[]>([]);
  let loadId=0;
  effect(()=>{
    const id=props.book().id;
    const local=highlightsForSource(id).filter(h => h.sourceKind === "book");
    weReadStatus();
    const ticket=++loadId;
    allNotes.set(local);
    void bookNotes(id).then(items=>{if(ticket===loadId)allNotes.set(items);}).catch(()=>{});
  });
  const bookHighlights = computed<HighlightItem[]>(() => {
    const cf = colorFilter();
    return allNotes().filter((h) => {
      if (cf !== "all" && parseHighlightColor(h.color, h.note).id !== cf) return false;
      return true;
    });
  });

  const chatMarkdownStyles = computed(() => {
    const cp = companionPrefs();
    const scheme = colorScheme();
    const pal = activeThemePalette(scheme);
    const fs = Math.max(12.5, Math.min(18, cp.chatFontSize || 13.5));
    const lh = Math.round(fs * (cp.chatLineHeight || 1.65));
    const ff = resolveFontFamily(cp.chatFont);
    return {
      root: {
        fontSize: fs,
        lineHeight: lh,
        fontFamily: ff,
        letterSpacing: cp.chatLetterSpacing ?? 0.2,
      },
      paragraph: {
        marginBottom: Math.round(fs * (cp.chatParaSpacing || 0.55)),
      },
      heading: {
        fontFamily: ff,
        marginTop: 10,
        marginBottom: 4,
      },
      heading1: { fontSize: Math.round(fs * 1.24), lineHeight: Math.round(fs * 1.6) },
      heading2: { fontSize: Math.round(fs * 1.15), lineHeight: Math.round(fs * 1.5) },
      heading3: { fontSize: Math.round(fs * 1.07), lineHeight: Math.round(fs * 1.45) },
      blockquote: {
        borderLeftWidth: 0,
        borderWidth: 0,
        backgroundColor: pal.list,
        borderRadius: 10,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 8,
        paddingBottom: 8,
        marginTop: 6,
        marginBottom: 8,
      },
      link: { color: SIP_ACCENT.link(scheme) },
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
        marginBottom: 8,
      },
      rule: {
        borderTopColor: pal.border,
        marginTop: 12,
        marginBottom: 12,
      },
    };
  });

  function onDraftChange(next: string) {
    draft.set(next);
    if (draftSaveTimer) clearTimeout(draftSaveTimer);
    const bid = props.book().id;
    draftSaveTimer = setTimeout(() => {
      void sipApi.saveBookDraft(bid, next);
    }, 500);
  }

  async function sendQuestion(explicitPrompt?: string) {
    const pasted = explicitPrompt ? [] : bookPastedBlocks();
    const rawDraft = (explicitPrompt ?? draft()).trim();
    if (!rawDraft && pasted.length === 0) return;
    const rawQ = explicitPrompt
      ? rawDraft
      : composeFinalPrompt({ draft: rawDraft, pastedBlocks: pasted });
    if (sending()) {
      if (!explicitPrompt) {
        bookChatQueue.enqueue(rawQ, bookAttachedQuote() ?? undefined);
        onDraftChange("");
        bookAttachedQuote.set(null);
        bookPastedBlocks.set([]);
      }
      return;
    }
    const attached = explicitPrompt ? null : bookAttachedQuote();
    const expanded = expandSlashQuickPrompt(rawQ, "book") ?? rawQ;
    const q = attached ? formatQuotedFollowUp(attached, expanded) : expanded;
    bookAnswerSelection.dismiss();
    const vidIntent = detectVideoIntent(q);
    if (aiChatMode() === "video" || vidIntent.mode === "direct") {
      draft.set("");
      bookAttachedQuote.set(null);
      bookPastedBlocks.set([]);
      morePromptsOpen.set(false);
      const promptText = vidIntent.mode === "direct" ? vidIntent.prompt : q;
      await runBookVideoGen(promptText, q);
      return;
    }
    const intent = detectImageIntent(q);
    const explicitImageRequest =
      aiChatMode() === "draw" ||
      intent.mode === "direct" ||
      Boolean(parseImageCommand(q));
    if (explicitImageRequest) {
      draft.set("");
      bookAttachedQuote.set(null);
      bookPastedBlocks.set([]);
      morePromptsOpen.set(false);
      const promptText = intent.mode === "direct" ? intent.prompt : (parseImageCommand(q) || q);
      await runBookImageGen(promptText, q, undefined, undefined, q, undefined, {
        isDrawMode: aiChatMode() === "draw",
      });
      return;
    }
    const reqBookId = props.book().id;
    // 首问沿用 book_ai::ask_book 的编号格式。首答落库时保持同一滚动范围。
    const reqSessionId = activeSessionId() || `bchat:${reqBookId}:${Date.now()}`;
    selectedSessionId.set(reqSessionId);
    if (!explicitPrompt) {
      draft.set("");
      bookAttachedQuote.set(null);
      bookPastedBlocks.set([]);
      void sipApi.saveBookDraft(reqBookId, "");
    }
    morePromptsOpen.set(false);
    const ctxSnapshot = props.aiContext();
    pendingUserQuestion.set({
      content: q,
      sourceQuote: ctxSnapshot?.kind === "selection" ? ctxSnapshot.text : undefined,
    });
    sending.set(true);
    streamText.set("");
    liveSources.set(
      buildClientGroundedSources(
        ctxSnapshot?.text ?? "",
        ctxSnapshot?.page ?? props.currentPage()
      )
    );

    const streamKey = `book:${reqBookId}:${Date.now()}`;
    // 退出恢复只能依赖已入库的会话。未保存的首问仍归入新对话。
    const inflightScope = `book:${reqBookId}:${activeSession()?.id ?? ""}`;
    activeBookStreamKey = streamKey;
    markChatInFlight(inflightScope, q);
    activeStopPoll?.();
    const stopPoll = startAiStreamPoll(
      streamKey,
      (text) => {
        if (cancelledBookStreamKeys.has(streamKey)) return;
        if (props.book().id === reqBookId) streamText.set(text);
      },
      undefined,
      120
    );
    activeStopPoll = stopPoll;

    try {
      const ctx = props.aiContext();
      const res = await sipApi.askBook({
        bookId: reqBookId,
        sessionId: reqSessionId,
        question: q,
        contextText: ctx?.text ?? "",
        sourceQuote: ctx?.kind === "selection" ? ctx.text : undefined,
        sourceLabel: ctx?.label,
        sourceCfi: ctx?.cfi ?? props.currentCfi(),
        sourcePage: ctx?.page ?? props.currentPage(),
        images: ctx?.imageBase64 ? [ctx.imageBase64] : undefined,
        answerStyle: answerStyle(),
        extraBookIds: extraBookIds().length ? extraBookIds() : undefined,
        providerId: activeChatProviderId() || undefined,
        model: activeChatModel() || undefined,
        streamKey,
      });
      if (cancelledBookStreamKeys.has(streamKey)) return;
      if (props.book().id === reqBookId) {
        props.onChatsChanged(res.sessions);
      }
      if (intent.mode === "with_answer" && props.book().id === reqBookId) {
        const last = [...(res.session.turns ?? [])]
          .reverse()
          .find((m) => m.role === "assistant" && m.content.trim());
        if (last) {
          sending.set(false);
          streamText.set("");
          await runBookImageGen(
            buildDiagramPromptFromAnswer(last.content, props.book().title),
            "自动配图",
            undefined,
            undefined,
            q
          );
        }
      }
    } catch (e) {
      if (cancelledBookStreamKeys.has(streamKey)) return;
      if (props.book().id === reqBookId) {
        notify(`AI 伴读失败：${String(e)}`, "error");
      }
    } finally {
      stopPoll();
      clearChatInFlight(inflightScope);
      if (activeStopPoll === stopPoll) activeStopPoll = null;
      if (activeBookStreamKey === streamKey) {
        activeBookStreamKey = null;
        sending.set(false);
        pendingUserQuestion.set(null);
        streamText.set("");
        liveSources.set([]);
      }
      cancelledBookStreamKeys.delete(streamKey);
    }
  }

  function queueBookDraft() {
    const pasted = bookPastedBlocks();
    const rawDraft = draft().trim();
    if (!rawDraft && pasted.length === 0) return;
    const rawQ = composeFinalPrompt({ draft: rawDraft, pastedBlocks: pasted });
    bookChatQueue.enqueue(rawQ, bookAttachedQuote() ?? undefined);
    onDraftChange("");
    bookAttachedQuote.set(null);
    bookPastedBlocks.set([]);
    bookComposerInputRef?.focus();
  }

  function steerBookDraft() {
    const pasted = bookPastedBlocks();
    const rawDraft = draft().trim();
    if (!rawDraft && pasted.length === 0) return;
    const rawQ = composeFinalPrompt({ draft: rawDraft, pastedBlocks: pasted });
    const attached = bookAttachedQuote();
    bookChatQueue.pause();
    stopBookQuestion();
    onDraftChange("");
    bookAttachedQuote.set(null);
    bookPastedBlocks.set([]);
    const prompt = attached ? formatQuotedFollowUp(attached, rawQ) : rawQ;
    void sendQuestion(prompt);
  }

  function stopBookQuestion() {
    const key = activeBookStreamKey;
    if (!key) return;
    bookChatQueue.pause();
    cancelledBookStreamKeys.add(key);
    activeBookStreamKey = null;
    const partial = streamText();
    const pq = pendingUserQuestion();
    const bid = props.book().id;
    const sid = activeSessionId() || undefined;
    clearChatInFlight(`book:${bid}:${activeSession()?.id ?? ""}`);
    activeStopPoll?.();
    activeStopPoll = null;
    sending.set(false);
    pendingUserQuestion.set(null);
    streamText.set("");
    liveSources.set([]);
    void sipApi.cancelAiJob({ requestId: key }).catch(() => {});
    const savedPartial = buildInterruptedReplyMarkdown(partial);
    if (savedPartial && bid) {
      const modelLabel = activeChatModel() || "AI";
      if (pq?.content) {
        appendPersistedBookTurn(bid, { role: "user", content: pq.content }, sid);
      }
      appendPersistedBookTurn(bid, { role: "assistant", content: savedPartial, model: modelLabel }, sid);
    }
    notify(savedPartial ? "已停止生成，保留当前内容" : "已停止生成");
  }

  async function handleRewindBookTurn(turnIdx: number) {
    const bid = props.book().id;
    const sid = activeSessionId() || undefined;
    const target = activeSession()?.turns?.[turnIdx];
    if (!bid || !sid) return;
    if (activeBookStreamKey) {
      const key = activeBookStreamKey;
      cancelledBookStreamKeys.add(key);
      activeBookStreamKey = null;
      activeStopPoll?.();
      activeStopPoll = null;
      sending.set(false);
      pendingUserQuestion.set(null);
      streamText.set("");
      liveSources.set([]);
      clearChatInFlight(`book:${bid}:${sid}`);
      void sipApi.cancelAiJob({ requestId: key }).catch(() => {});
    }
    try {
      const res = await sipApi.truncateChatTurns({
        targetKey: `book:${bid}`,
        sessionId: sid,
        keepCount: turnIdx,
      });
      if (props.book().id === bid && Array.isArray(res.sessions)) {
        props.onChatsChanged(res.sessions);
      }
      if (target?.role === "user") {
        onDraftChange(target.content);
        bookComposerInputRef?.focus();
      }
    } catch (e) {
      notify(`回溯失败：${String(e)}`, "error");
    }
  }

  async function handleAddBookmark() {
    const label = bookmarkInput().trim() || props.currentChapter() || `第 ${props.currentPage()} 页`;
    try {
      const res = await sipApi.addBookBookmark({
        bookId: props.book().id,
        label,
        cfi: props.currentCfi(),
        page: props.currentPage(),
        fraction: props.currentFraction(),
        chapter: props.currentChapter(),
      });
      props.onBookmarksChanged(res.bookmarks);
      bookmarkInput.set("");
      notify(`已添加书签「${label}」`);
    } catch (e) {
      notify(`添加书签失败：${String(e)}`, "error");
    }
  }

  async function handleDeleteBookmark(id: string) {
    try {
      await sipApi.deleteBookBookmark(id);
      props.onBookmarksChanged(props.bookmarks().filter((b) => b.id !== id));
    } catch (e) {
      notify(`删除书签失败：${String(e)}`, "error");
    }
  }

  async function handleExportBookNote() {
    try {
      const res = await sipApi.exportBookReadingNote(props.book().id);
      await Clipboard.write({ text: res.markdown });
      notify(`已复制《${props.book().title}》Markdown 阅读笔记`);
    } catch (e) {
      notify(`导出失败：${String(e)}`, "error");
    }
  }

  function buildBookSelectableTurns(): AiSelectableTurn[] {
    return (activeSession()?.turns ?? []).map((t, i) => ({
      index: i,
      role: t.role,
      content: t.content,
      model: t.model ?? null,
      sourceQuote: t.sourceQuote ?? null,
      sourceCfi: t.sourceCfi ?? null,
      sourcePage: t.sourcePage ?? null,
    }));
  }

  function bookNoteScope() {
    return JSON.stringify([props.book().id, activeSession()?.id ?? ""]);
  }


  function resolveBookDeepLink(turns: readonly AiSelectableTurn[]) {
    const anchor = turns.find((t) => t.sourceCfi || t.sourcePage);
    const cfi = anchor?.sourceCfi || props.currentCfi() || "";
    const page = anchor?.sourcePage || props.currentPage() || 1;
    const b = props.book();
    return {
      cfi,
      page,
      deepLink: `sip://book/${encodeURIComponent(b.id)}?cfi=${encodeURIComponent(cfi)}&page=${page}`,
      chapterLabel: props.currentChapter() || `第 ${page} 页`,
    };
  }

  function saveBookSnippetAsNote(snippet: string) {
    const clean = snippet.trim();
    if (!clean) return;
    const b = props.book();
    const link = resolveBookDeepLink([]);
    void saveHighlight(
      {
        sourceKind: "book",
        sourceId: b.id,
        sourceTitle: b.title,
        sourceAuthor: b.author || "电子书",
        sourceUrl: link.deepLink,
        quoteOrig: clean.slice(0, 90),
        quoteZh: "",
        note: clean,
        color: "sky",
        timeLabel: `${link.chapterLabel} · ${AI_NOTE_TAG}`,
      },
      `已存到「${b.title}」的笔记`
    );
  }

  async function saveBookSingleTurn(idx: number, mode: "pair" | "answer_only") {
    const scope = bookNoteScope();
    const b = props.book();
    const turns = buildBookSelectableTurns();
    const cur = turns[idx];
    if (!cur) return;
    const prevUser = idx > 0 && turns[idx - 1]?.role === "user" ? turns[idx - 1] : null;
    const anchorSet = prevUser ? [prevUser, cur] : [cur];
    const link = resolveBookDeepLink(anchorSet);

    if (cur.role === "user") {
      const cleaned = cleanAiTurnContent(cur);
      const created = await saveHighlight(
        {
          sourceKind: "book",
          sourceId: b.id,
          sourceTitle: b.title,
          sourceAuthor: b.author || "电子书",
          sourceUrl: link.deepLink,
          quoteOrig: cur.sourceQuote?.trim() || cleaned.slice(0, 90),
          quoteZh: "",
          note: cleaned,
          color: "sky",
          timeLabel: `${link.chapterLabel} · ${AI_NOTE_TAG}`,
        },
        `已存到「${b.title}」的笔记`
      );
      if (created) bookNoteSelection.markSaved(scope, [cur]);
      return;
    }

    const payload = formatSingleTurnPayload(cur, prevUser, b.title, mode);
    const created = await saveHighlight(
      {
        sourceKind: "book",
        sourceId: b.id,
        sourceTitle: b.title,
        sourceAuthor: b.author || "电子书",
        sourceUrl: link.deepLink,
        quoteOrig: payload.quoteOrig,
        quoteZh: "",
        note: payload.noteMarkdown,
        color: "sky",
        timeLabel: `${link.chapterLabel} · ${AI_NOTE_TAG}`,
      },
      mode === "answer_only" ? `已存回答到「${b.title}」的笔记` : `已存本轮问答到「${b.title}」的笔记`
    );
    if (created) bookNoteSelection.markSaved(scope, [cur]);
  }

  async function saveBookTurnsMerged() {
    const b = props.book();
    await bookNoteSelection.save("merge", async (selected) => {
      const link = resolveBookDeepLink(selected);
      const merged = formatMergedChatNote(selected, b.title);
      if (!merged.noteMarkdown) {
        notify("所选消息没有可保存的正文", "error");
        return [];
      }
      const created = await saveHighlight(
        {
          sourceKind: "book",
          sourceId: b.id,
          sourceTitle: b.title,
          sourceAuthor: b.author || "电子书",
          sourceUrl: link.deepLink,
          quoteOrig: merged.quoteOrig,
          quoteZh: "",
          note: merged.noteMarkdown,
          color: "sky",
          timeLabel: `${link.chapterLabel} · ${merged.countLabel}`,
        },
        `已合并 ${selected.length} 条对话到「${b.title}」的笔记`
      );
      return created ? selected : [];
    });
  }

  async function saveBookTurnsRefined() {
    const b = props.book();
    await bookNoteSelection.save("refine", async (selected) => {
      try {
        const link = resolveBookDeepLink(selected);
        const refined = await sipApi.refineChatNote({
          sourceTitle: b.title,
          kindLabel: "电子书",
          messages: selected.map((t) => ({
            role: t.role,
            content: t.content,
            sourceQuote: t.sourceQuote ?? undefined,
          })),
          providerId: activeChatProviderId() || undefined,
          model: activeChatModel() || undefined,
        });
        const created = await saveHighlight(
          {
            sourceKind: "book",
            sourceId: b.id,
            sourceTitle: b.title,
            sourceAuthor: b.author || "电子书",
            sourceUrl: link.deepLink,
            quoteOrig: refined.title,
            quoteZh: "",
            note: refined.markdown,
            color: "sky",
            timeLabel: `${link.chapterLabel} · ${AI_NOTE_TAG} · AI 提炼`,
          },
          `已提炼并存到「${b.title}」的笔记`
        );
        return created ? selected : [];
      } catch (e) {
        notify(`AI 提炼失败：${String(e)}`, "error");
        return [];
      }
    });
  }

  async function saveBookTurnsEach() {
    const b = props.book();
    await bookNoteSelection.save("each", async (selected) => {
      const payloads = formatIndividualNotePayloads(selected, b.title).map((p) => {
        const link = resolveBookDeepLink([p.turn]);
        return {
          turn: p.turn,
          highlight: {
            sourceKind: "book" as const,
            sourceId: b.id,
            sourceTitle: b.title,
            sourceAuthor: b.author || "电子书",
            sourceUrl: link.deepLink,
            quoteOrig: p.quoteOrig,
            quoteZh: "",
            note: p.noteMarkdown,
            color: "sky",
            timeLabel: `${link.chapterLabel} · ${AI_NOTE_TAG}`,
          },
        };
      });
      return saveIndividualChatNotes(selected.length, payloads);
    });
  }

  effect(bookNoteSelection.validate);

  let lastEscBookMs = escapeDismissTick();
  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscBookMs) {
      lastEscBookMs = t;
      if (bookFindOpen()) {
        bookFindOpen.set(false);
      } else if (bookAnswerSelection.selection()) {
        bookAnswerSelection.dismiss();
      } else if (bookNoteSelection.active() && !bookNoteSelection.savingMode()) {
        bookNoteSelection.exit();
      }
    }
  });

  effect(() => {
    const canBind = props.tab() === "ai";
    if (!canBind) return;
    return keymap.bind(
      {
        "mod+shift+s": () => {
          const len = activeSession()?.turns?.length ?? 0;
          if (len === 0 || bookNoteSelection.active()) return;
          bookNoteSelection.enter(Array.from({ length: len }, (_, i) => i));
        },
        "mod+shift+f": () => {
          if ((activeSession()?.turns?.length ?? 0) === 0) return;
          bookFindOpen.set(true);
        },
        "alt+pageup": () => chatScroll.scrollBy(-360, false),
        "alt+pagedown": () => chatScroll.scrollBy(360, false),
        "alt+home": () => chatScroll.scrollToTop(true),
        "alt+end": () => chatScroll.jumpToBottom(true),
      },
      { when: "always" }
    );
  });

  async function handleGenerateBookCards(regenerate = false) {
    if (cardsLoading()) return;
    const reqBookId = props.book().id;
    const reqCount = activeBookTargetCount();
    cardsLoading.set(true);
    try {
      const chText = await props.onRequestChapterText();
      if (props.book().id !== reqBookId) return;
      const res = await sipApi.generateBookXhsSlides({
        id: reqBookId,
        chapterText: chText,
        regenerate,
        targetCount: reqCount,
      });
      if (props.book().id !== reqBookId) return;
      cardsSlides.set(res.slides);
      cardsSource.set(res.source);
      loadedBookTargetCount.set(reqCount);
      cardIndex.set(0);
      if (res.aiWarning) {
        notify(res.aiWarning, "error");
      }
    } catch (e) {
      if (props.book().id === reqBookId) {
        notify(`生成读书卡片失败：${String(e)}`, "error");
      }
    } finally {
      cardsLoading.set(false);
    }
  }

  // PDF 没有大纲时，引擎使用页码作目录。自带章节名原样显示。
  function tocLabel(item: BookTocItem) {
    const page = /^pdf-page:(\d+)$/.exec(item.href)?.[1];
    return page && item.label === `第 ${page} 页` ? t("bookNav.page", { page: Number(page) }) : item.label;
  }

  function renderTocList(items: BookTocItem[], depth = 0) {
    return (
      <Each of={items}>
        {(item) => (
          <View>
            <View
              onPress={item().href ? () => props.onJumpTo({ href: item().href, saveReturnPoint: true }) : undefined}
              role={item().href ? "button" : undefined}
              style={{ paddingLeft: 10 + depth * 14, cursor: item().href ? "pointer" : "default" }}
              class={`py-2 pr-2.5 rounded-lg ${item().href ? "hover:bg-accent active:opacity-75" : ""}`}
            >
              <Text class="line-clamp-1 text-[12.5px] text-foreground">
                {tocLabel(item())}
              </Text>
            </View>
            <If when={item().subitems.length > 0}>{renderTocList(item().subitems, depth + 1)}</If>
          </View>
        )}
      </Each>
    );
  }

  return (
    <View
      class="border-l border-border bg-sip-companion flex-col overflow-hidden"
      style={{ width: props.width(), flexShrink: 0 }}
    >
      {/* 4 Clean Text-Only Pill Tabs (aligned with article & media companion panels) */}
      <View class="flex-row items-center gap-1 border-b border-border px-2 bg-sip-companion" style={{ height: 44 }}>
        {(
          [
            ["ai", "AI 伴读"],
            ["toc", t("bookNav.contents")],
            ["notes", "笔记"],
            ["cards", "卡片"],
          ] as const
        ).map(([key, label]) => (
          <View
            onPress={() => props.onTabChange(key)}
            role="button"
            style={{ cursor: "pointer", height: 28 }}
            class={
              props.tab() === key
                ? "flex-1 items-center justify-center rounded-md border border-border bg-card active:opacity-75"
                : "flex-1 items-center justify-center rounded-md border border-transparent hover:bg-accent active:opacity-75"
            }
          >
            <Text
              class={
                props.tab() === key
                  ? "text-[12px] font-semibold text-foreground"
                  : "text-[12px] font-medium text-muted-foreground"
              }
            >
              {label}
              {key === "notes" && bookHighlights().length > 0 ? ` ${bookHighlights().length}` : ""}
            </Text>
          </View>
        ))}
      </View>

      {/* ── TAB 1: AI 伴读 ───────────────────────────────────────────────────── */}
      <If when={props.tab() === "ai"}>
        <View
          class="flex-1 flex-col overflow-hidden"
          onKeyDown={(e) => {
            if (
              bookComposerFocused() ||
              bookFindOpen() ||
              bookNoteSelection.active() ||
              e.defaultPrevented ||
              e.isComposing ||
              e.modifiers.platform ||
              e.modifiers.control ||
              e.modifiers.alt ||
              e.key.length !== 1
            ) {
              return;
            }
            bookComposerInputRef?.focus();
            bookComposerInputRef?.insertText(e.key);
          }}
        >
          {/* Spoiler-Safe Companion Strip for Legado 3.0 Serialized Books */}
          <If when={isNetBookSourcesEnabled() && props.book().format === "legado"}>
            <View class="mx-3 mt-2 rounded-xl border border-sip-dot/25 bg-sip-dot/[0.06] px-2.5 py-2 flex-row items-center justify-between gap-2 flex-wrap">
              <View class="flex-row items-center gap-1.5">
                <Ico icon={Check} size={12.5} class="text-sip-accent" />
                <Text class="text-[11px] font-medium text-sip-accent">
                  零剧透围栏 · 仅检索第 1–{(() => {
                    const m = props.currentCfi().match(/\/6\/(\d+)!/);
                    const idx = m ? Math.max(0, Math.floor(Number(m[1]) / 2) - 1) : (props.book().serialMeta?.currentChapterIdx ?? 0);
                    return idx + 1;
                  })()} 章
                </Text>
              </View>
              <View class="flex-row items-center gap-1">
                <SipButton
                  label="前情提要"
                  size="xs"
                  variant="secondary"
                  icon={Clock}
                  onPress={() => {
                    const b = props.book();
                    const m = props.currentCfi().match(/\/6\/(\d+)!/);
                    const idx = m ? Math.max(0, Math.floor(Number(m[1]) / 2) - 1) : (b.serialMeta?.currentChapterIdx ?? 0);
                    void sipApi.getLegadoRecapContext(b.id, idx, "recap").then((res) => {
                      if (!res.includedChapters) {
                        notify("暂无已缓存章节正文可供回顾", "error");
                        return;
                      }
                      void sendQuestion(`${res.prompt}\n${res.contextText}`);
                    }).catch((e) => notify(`生成前情提要失败：${String(e)}`, "error"));
                  }}
                />
                <SipButton
                  label="人物谱"
                  size="xs"
                  variant="secondary"
                  icon={Feather}
                  onPress={() => {
                    const b = props.book();
                    const m = props.currentCfi().match(/\/6\/(\d+)!/);
                    const idx = m ? Math.max(0, Math.floor(Number(m[1]) / 2) - 1) : (b.serialMeta?.currentChapterIdx ?? 0);
                    void sipApi.getLegadoRecapContext(b.id, idx, "characters").then((res) => {
                      if (!res.includedChapters) {
                        notify("暂无已缓存章节正文可供分析", "error");
                        return;
                      }
                      void sendQuestion(`${res.prompt}\n${res.contextText}`);
                    }).catch((e) => notify(`整理人物谱失败：${String(e)}`, "error"));
                  }}
                />
              </View>
            </View>
          </If>
          {/* Session Bar */}
          <View class="px-3 pt-2.5 pb-1 flex-row items-center justify-between gap-1.5" style={{ minHeight: 40 }}>
            <Scroll horizontal class="flex-1" contentStyle={{ gap: 6, flexDirection: "row", alignItems: "center" }}>
              <View
                onPress={() => selectedSessionId.set("")}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  !activeSessionId()
                    ? "rounded-md border border-border bg-card px-2 py-1 active:opacity-75"
                    : "rounded-md border border-transparent px-2 py-1 hover:bg-accent active:opacity-75"
                }
              >
                <Text
                  class={
                    !activeSessionId()
                      ? "text-[11px] font-medium text-foreground"
                      : "text-[11px] text-muted-foreground"
                  }
                >
                  + 新对话
                </Text>
              </View>
              <Each of={props.chats()}>
                {(s) => (
                  <View
                    onPress={() => selectedSessionId.set(s().id)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      activeSession()?.id === s().id
                        ? "rounded-md bg-card border border-[#D8D3C8] dark:border-[#3A3834] px-2 py-1 flex-row items-center gap-1"
                        : "rounded-md border border-transparent hover:bg-accent px-2 py-1 flex-row items-center gap-1"
                    }
                  >
                    <Text class="line-clamp-1 text-[11px] text-foreground" style={{ maxWidth: 100 }}>
                      {s().title}
                    </Text>
                    <View
                      onPress={() => {
                        confirmDeleteChatId.set(s().id);
                      }}
                      role="button"
                      accessibilityLabel="删除对话"
                      style={{ cursor: "pointer" }}
                      class="p-0.5 rounded opacity-55 hover:opacity-100 hover:bg-accent active:opacity-75"
                    >
                      <Ico icon={X} size={10} class="text-muted-foreground" />
                    </View>
                  </View>
                )}
              </Each>
            </Scroll>
            <AiPrevQuestionChip inline
              target={() =>
                bookFindOpen() ? null : chatScroll.prevQuestionAbove(activeSession()?.turns ?? [])
              }
              onJump={(turnIdx) => {
                chatScroll.dismissPrevQuestionForTurn(turnIdx);
                flashBookTurn(turnIdx);
              }}
            />
            <AiScrollToBottomPill inline
              testID="book-chat-jump-bottom"
              visible={chatScroll.showJumpPill}
              streaming={() => sending()}
              unreadCount={() => chatScroll.unreadCount(activeSession()?.turns?.length ?? 0)}
              onPress={() => chatScroll.jumpToBottom(true)}
            />
          </View>

          {/* Chat Feed */}
          <View class="flex-1 relative overflow-hidden">
          <Scroll
            testID="book-chat-scroll"
            ref={chatScroll.scrollRef}
            class="flex-1"
            smoothWheel
            scrollEventThrottle={32}
            contentStyle={{ padding: 12, gap: 12 }}
            onLayout={chatScroll.onViewportLayout}
            onScroll={chatScroll.onScroll}
            onScrollDragStart={chatScroll.onScrollDragStart}
            onWheel={chatScroll.onWheel}
          >
            <If when={(!activeSession() || activeSession()!.turns.length === 0) && !pendingUserQuestion() && !sending() && bookLocalTurns().length === 0}>
              <AiChatEmptyIntro
                kind="book"
                title={() => `《${props.book().title}》AI 伴读`}
                disabled={() => Boolean(sending() || bookVideoGen.busy())}
                onSelect={(prompt) => void sendQuestion(prompt)}
                onGenerateVideo={() => bookVideoGen.popoverOpen.set(true)}
              />
            </If>

            <Each of={activeSession()?.turns ?? []}>
              {(turn, idx) => {
                const isUser = () => turn().role === "user";
                return (
                  <View class="gap-2">
                    <If when={chatScroll.unreadStartIndex() === idx()}>
                      <AiNewRowsMarker />
                    </If>
                  <AiSelectableMessageRow
                    rowRef={(r) => {
                      if (!pendingUserQuestion() && latestLocalBookUserIdx() === -1 && idx() === latestPersistedBookUserIdx()) {
                        chatScroll.anchorRef(r);
                      }
                    }}
                    onLayout={(e) => {
                      chatScroll.onTurnLayout(idx(), e);
                      if (!pendingUserQuestion() && latestLocalBookUserIdx() === -1 && idx() === latestPersistedBookUserIdx()) {
                        chatScroll.onAnchorLayout(e);
                      }
                    }}
                    selecting={() => bookNoteSelection.active()}
                    selected={() => bookNoteSelection.isSelected(idx())}
                    highlighted={() => highlightedBookTurnIdx() === idx()}
                    onToggle={(shift) =>
                      bookNoteSelection.toggle(
                        idx(),
                        shift,
                        (activeSession()?.turns ?? []).map((_, i) => i)
                      )
                    }
                    onContextEdit={
                      isUser()
                        ? () => {
                            onDraftChange(turn().content);
                            bookComposerInputRef?.focus();
                          }
                        : undefined
                    }
                    onContextRewind={
                      isUser()
                        ? () => void handleRewindBookTurn(idx())
                        : undefined
                    }
                    rewindFollowingCount={() =>
                      Math.max(0, (activeSession()?.turns?.length ?? 0) - idx() - 1)
                    }
                    onContextSaveSingle={() => void saveBookSingleTurn(idx(), "pair")}
                    onContextMultiSelect={() => bookNoteSelection.enter([idx()])}
                    onContextCopy={() => {
                      const cleaned = formatCleanCopyText(cleanAiTurnContent(turn())) || cleanAiTurnContent(turn());
                      void Clipboard.write({ text: cleaned });
                      notify("已复制内容");
                    }}
                    class={
                      isUser()
                        ? "self-stretch"
                        : "self-stretch px-1 py-1.5 gap-2"
                    }
                  >
                    <If
                      when={isUser()}
                      else={
                        <View class="gap-1.5">
                          <AiReasoningTrace
                            thinking={() => splitThinkingAndBody(turn().content).thinking}
                          />
                          <AiArtifactMessage
                            markdown={() => splitThinkingAndBody(turn().content).body || turn().content}
                            cardScope={{
                              surface: "book",
                              scopeId: `${props.book().id}:${activeSession()?.id ?? "default"}`,
                              messageId: `book-${idx()}`,
                              sourceTitle: props.book().title,
                              sourceAuthor: props.book().author,
                              anchorValidator: {
                                maxSourceIndex: turn().sources?.length || undefined,
                              },
                            }}
                            onOpenSourceIndex={(sourceIdx) => {
                              const hit = turn().sources?.[sourceIdx - 1];
                              if (hit) {
                                props.onJumpTo({
                                  page: hit.page ?? undefined,
                                  quote: hit.quote,
                                  saveReturnPoint: true,
                                });
                              }
                            }}
                            onDiscussItem={(prompt) => void sendQuestion(prompt)}
                            onEditVideo={runBookVideoGen}
                            onOpenImageRedraw={openBookImageRedraw}
                            onImageToVideo={handleBookImageToVideo}
                            onSelectionChange={bookAnswerSelection.onSelectionChange}
                            onImagePress={({ image }) =>
                              openMarkdownImageLightbox(turn().content, image.src)
                            }
                            styles={chatMarkdownStyles()}
                            class="text-foreground"
                          />
                        </View>
                      }
                    >
                      <AiUserMessageBubble
                        content={() => turn().content}
                        sourceQuote={() => turn().sourceQuote}
                        canJumpSource={() => Boolean(turn().sourceCfi || turn().sourcePage)}
                        onJumpSource={() =>
                          props.onJumpTo({
                            cfi: turn().sourceCfi ?? undefined,
                            page: turn().sourcePage ?? undefined,
                            saveReturnPoint: true,
                          })
                        }
                        onReuse={(text) => {
                          onDraftChange(text);
                          bookComposerInputRef?.focus();
                        }}
                        onRetry={(text) => void sendQuestion(text)}
                        retryDisabled={() => Boolean(sending())}
                        fontSize={() => companionPrefs().chatFontSize}
                        lineHeight={() =>
                          Math.round(
                            companionPrefs().chatFontSize * companionPrefs().chatLineHeight
                          )
                        }
                      />
                    </If>

                    <If when={!isUser()}>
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
                            splitThinkingAndBody(turn().content).body,
                            turn().sources
                          )
                        }
                        onOpenSource={(target) => {
                          try {
                            const parsed = JSON.parse(target);
                            if (parsed?.kind === "book-citation") {
                              props.onJumpTo({
                                page: parsed.page,
                                quote: parsed.quote,
                                saveReturnPoint: true,
                              });
                              return;
                            }
                          } catch {}
                          if (/^https?:\/\//i.test(target)) {
                            void openUrl(target).catch(() => {});
                          }
                        }}
                      />
                      <If when={!bookNoteSelection.active()}>
                        <AiAnswerActionBar
                          modelLabel={() =>
                            `${turn().interrupted ? "已中断 · " : ""}${turn().model || "AI"}`
                          }
                          content={() =>
                            projectMarkdownWithSipUi(
                              splitThinkingAndBody(turn().content).body || turn().content,
                              "markdown"
                            )
                          }
                          speechContent={() =>
                            projectMarkdownWithSipUi(
                              splitThinkingAndBody(turn().content).body || turn().content,
                              "speech"
                            )
                          }
                          drawing={() => aiDrawingTurnIdx() === idx()}
                          imageRatio={() => bookImageGen.ratio()}
                          imageStyle={() => bookImageGen.style()}
                          onDrawDiagram={() =>
                            openBookImageCustomize(turn().content, idx())
                          }
                          videoGenerating={() => bookVideoGen.busy()}
                          suggestVideo={() => shouldSuggestVideoForAnswer(turn().content)}
                          onGenerateVideo={() => bookVideoGen.popoverOpen.set(true)}
                          onRegenerate={
                            idx() > 0 && (activeSession()?.turns?.[idx() - 1]?.role === "user")
                              ? () => void sendQuestion(activeSession()!.turns[idx() - 1]!.content)
                              : undefined
                          }
                          saved={() => bookNoteSelection.wasSaved({ ...turn(), index: idx() })}
                          onSaveNote={() => void saveBookSingleTurn(idx(), "pair")}
                          onSaveAnswerOnly={() => void saveBookSingleTurn(idx(), "answer_only")}
                          onEnterMultiSelect={() => bookNoteSelection.enter([idx()])}
                          readAloudOwnerId={() => `book-chat:${props.book().id}:${activeSession()?.id ?? ""}:${idx()}`}
                          onSaveAllChat={() =>
                            bookNoteSelection.enter(
                              (activeSession()?.turns ?? []).map((_, i) => i)
                            )
                          }
                        />
                      </If>
                    </If>
                  </AiSelectableMessageRow>
                  </View>
                );
              }}
            </Each>

            {/* Local Book Generated Image Turns */}
            <Each of={bookLocalTurns()}>
              {(imgTurn, localIdx) => (
                <View
                  ref={(r) => {
                    if (!pendingUserQuestion() && localIdx() === latestLocalBookUserIdx()) {
                      chatScroll.anchorRef(r);
                    }
                  }}
                  onLayout={(e) => {
                    if (!pendingUserQuestion() && localIdx() === latestLocalBookUserIdx()) {
                      chatScroll.onAnchorLayout(e);
                    }
                  }}
                  class={
                    imgTurn().role === "user"
                      ? "self-stretch"
                      : "self-stretch px-1 py-1.5 gap-1.5"
                  }
                >
                  <If
                    when={imgTurn().role === "user"}
                    else={
                      <View class="gap-1.5">
                        <AiArtifactMessage
                          markdown={() => imgTurn().content}
                          onEditVideo={runBookVideoGen}
                          onOpenImageRedraw={openBookImageRedraw}
                          onImageToVideo={handleBookImageToVideo}
                          onImagePress={({ image }) =>
                            openMarkdownImageLightbox(imgTurn().content, image.src)
                          }
                          styles={chatMarkdownStyles()}
                          class="text-foreground"
                        />
                        <AiAnswerActionBar
                          modelLabel={() => imgTurn().model || "ImageGen"}
                          content={() => imgTurn().content}
                        />
                      </View>
                    }
                  >
                    <AiUserMessageBubble
                      content={() => imgTurn().content}
                      onReuse={(text) => {
                        onDraftChange(text);
                        bookComposerInputRef?.focus();
                      }}
                      onRetry={(text) => void sendQuestion(text)}
                      retryDisabled={() => Boolean(sending() || bookImageGen.busy())}
                      fontSize={() => companionPrefs().chatFontSize}
                      lineHeight={() =>
                        Math.round(
                          companionPrefs().chatFontSize * companionPrefs().chatLineHeight
                        )
                      }
                    />
                  </If>
                </View>
              )}
            </Each>

            <If when={pendingUserQuestion()}>
              {(pq) => (
                <View
                  ref={chatScroll.anchorRef}
                  onLayout={chatScroll.onAnchorLayout}
                  class="self-stretch"
                >
                  <AiUserMessageBubble
                    content={() => pq()?.content ?? ""}
                    sourceQuote={() => pq()?.sourceQuote}
                    onReuse={(text) => {
                      onDraftChange(text);
                      bookComposerInputRef?.focus();
                    }}
                    fontSize={() => companionPrefs().chatFontSize}
                    lineHeight={() =>
                      Math.round(
                        companionPrefs().chatFontSize * companionPrefs().chatLineHeight
                      )
                    }
                  />
                </View>
              )}
            </If>

            <If when={sending()}>
              <If
                when={streamText().length > 0}
                else={
                  <AiThinkingPill
                    label={() => "AI 正在结合书中语境思考…"}
                    steps={() => ["读取当前章节与选中段落", "流式生成伴读回答"]}
                  />
                }
              >
                <View testID="book-chat-stream" class="self-stretch px-1 py-1.5 gap-1.5">
                  <AiReasoningTrace
                    thinking={() => splitThinkingAndBody(streamText()).thinking}
                    active={() => splitThinkingAndBody(streamText()).thinkingActive}
                  />
                  <If when={splitThinkingAndBody(streamText()).body.length > 0}>
                    <AiArtifactMessage
                      markdown={() => splitThinkingAndBody(streamText()).body}
                      streaming={() => true}
                      streamingCaret={<AiStreamCaret />}
                      cardScope={{
                        surface: "book",
                        scopeId: `${props.book().id}:${activeSession()?.id ?? "default"}`,
                        messageId: `book-${activeSession()?.turns?.length ?? 0}`,
                        sourceTitle: props.book().title,
                        sourceAuthor: props.book().author,
                        preview: true,
                        anchorValidator: {
                          maxSourceIndex: liveSources().length || undefined,
                        },
                      }}
                      onOpenSourceIndex={(sourceIdx) => {
                        const hit = liveSources()[sourceIdx - 1];
                        if (hit) {
                          props.onJumpTo({
                            page: hit.page ?? undefined,
                            quote: hit.quote,
                            saveReturnPoint: true,
                          });
                        }
                      }}
                      styles={chatMarkdownStyles()}
                      class="text-foreground"
                    />
                  </If>
                  <AiSourceStack
                    sources={() =>
                      extractAnswerSources(
                        splitThinkingAndBody(streamText()).body,
                        liveSources()
                      )
                    }
                    onOpenSource={(target) => {
                      try {
                        const parsed = JSON.parse(target);
                        if (parsed?.kind === "book-citation") {
                          props.onJumpTo({
                            page: parsed.page,
                            quote: parsed.quote,
                            saveReturnPoint: true,
                          });
                        }
                      } catch {}
                    }}
                  />
                </View>
              </If>
            </If>

            <If when={bookInterruptedBanner()}>
              {(banner) => (
                <AiInterruptedContinueBanner
                  message={() => banner().label}
                  onContinue={() => {
                    const bid = props.book().id;
                    const sid = activeSession()?.id ?? "";
                    if (bid) dismissInterruptedRecovery(`book:${bid}:${sid}`);
                    bookDismissedContinueKey.set(banner().key);
                    void sendQuestion(CONTINUE_GENERATION_PROMPT);
                  }}
                  onDismiss={() => {
                    const bid = props.book().id;
                    const sid = activeSession()?.id ?? "";
                    if (bid) dismissInterruptedRecovery(`book:${bid}:${sid}`);
                    bookDismissedContinueKey.set(banner().key);
                  }}
                />
              )}
            </If>

            <If when={!bookNoteSelection.active() && !sending() && (activeSession()?.turns?.length ?? 0) > 0}>
              <AiFollowUpChips
                suggestions={() => ["用现实案例类比解释", "本章有哪些反直觉观点？", "/画图 把这一章核心概念画成结构图解"]}
                onPick={(p) => void sendQuestion(p)}
              />
            </If>
            <View
              testID="book-chat-bottom"
              ref={chatScroll.bottomRef}
              onLayout={chatScroll.onBottomLayout}
              style={{ height: 1 }}
            />
            <View style={{ height: chatScroll.spacerHeight() }} />
          </Scroll>
          <AiMessageNavRail
            items={() => bookNavItems()}
            activeTurnIndex={chatScroll.activeTurnIndex}
            onJump={(turnIdx) => flashBookTurn(turnIdx)}
          />
          <AiChatFindBar
            open={() => bookFindOpen()}
            query={() => bookFindQuery()}
            onQueryChange={(q) => bookFindQuery.set(q)}
            matchCount={() => bookFindMatches().length}
            activeIndex={() => bookFindIdx()}
            onPrev={() => stepBookFind(-1)}
            onNext={() => stepBookFind(1)}
            onClose={() => {
              bookFindOpen.set(false);
              bookFindQuery.set("");
              bookComposerInputRef?.focus();
            }}
          />
          <AiAnswerSelectionPill
            state={bookAnswerSelection}
            onQuoteAsk={(text) => {
              bookAttachedQuote.set(text);
              bookComposerInputRef?.focus();
            }}
            onSaveNote={(text) => saveBookSnippetAsNote(text)}
          />
          </View>

          {/* Attached Source Context Card */}
          <If when={props.aiContext()}>
            {(ctx) => (
              <View class="mx-3 mb-2 rounded-xl border border-border bg-card p-2.5 gap-1">
                <View class="flex-row items-center justify-between">
                  <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
                    <If when={Boolean(ctx()?.imageDataUrl)}>
                      <Ico icon={ImageIcon} size={12} class={SIP_ACCENT.text} />
                    </If>
                    <Text class="text-[11px] font-semibold text-muted-foreground line-clamp-1">
                      {ctx()?.label ?? ""} · {ctx()?.sourceChars ?? 0} 字
                      {ctx()?.imageDataUrl ? " · 已附截图" : ""}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-2">
                    <If when={Boolean(ctx()?.imageDataUrl)}>
                      <View
                        onPress={() => {
                          const url = ctx()?.imageDataUrl || "";
                          if (!url) return;
                          void sipApi
                            .savePoster(url)
                            .then((saved) => notify(`已保存截图至 ${saved.filePath}`))
                            .catch((e) => notify(`保存截图失败：${String(e)}`, "error"));
                        }}
                        role="button"
                        activeStyle={sipPressStyle(false, 0.95)}
                        style={{ cursor: "pointer", ...sipColorTransition(120) }}
                        class="rounded px-1.5 py-0.5 bg-secondary hover:bg-accent"
                      >
                        <Text class="text-[10.5px] text-foreground">保存 PNG</Text>
                      </View>
                    </If>
                    <If when={ctx()?.kind === "selection" && (ctx()?.text.length ?? 0) > 120}>
                      <View
                        onPress={() => contextExpanded.update((v) => !v)}
                        role="button"
                        activeStyle={sipPressStyle(false, 0.95)}
                        style={{ cursor: "pointer", ...sipColorTransition(120) }}
                        class="rounded px-1 py-0.5 hover:bg-accent"
                      >
                        <Text class="text-[10.5px] text-muted-foreground">
                          {contextExpanded() ? "收起" : "展开"}
                        </Text>
                      </View>
                    </If>
                    <View
                      onPress={props.onDetachAiContext}
                      role="button"
                      activeStyle={sipIconPressStyle(false)}
                      style={{ cursor: "pointer", ...sipButtonTransition() }}
                      class="rounded p-0.5 hover:bg-accent"
                    >
                      <Ico icon={X} size={12} class="text-muted-foreground" />
                    </View>
                  </View>
                </View>
                <If when={ctx()?.kind === "selection" || ctx()?.kind === "page"}>
                  <Text
                    class={
                      contextExpanded()
                        ? "text-[11.5px] leading-[17px] text-muted-foreground"
                        : "line-clamp-3 text-[11.5px] leading-[17px] text-muted-foreground"
                    }
                  >
                    {(ctx()?.text ?? "").slice(0, contextExpanded() ? 1200 : 260)}
                  </Text>
                </If>
              </View>
            )}
          </If>

          {/* Answer Depth Style (4-mode) & Cross-Book Reference Scope */}
          <View class="px-3 pb-1.5 flex-row flex-wrap items-center justify-between gap-1.5">
            <View class="flex-row items-center rounded-lg bg-secondary p-0.5">
              {(
                [
                  { id: "concise", label: "简明" },
                  { id: "standard", label: "标准" },
                  { id: "deep", label: "精读" },
                  { id: "audit", label: "剖析" },
                ] as const
              ).map((mode) => (
                <View
                  onPress={() => answerStyle.set(mode.id)}
                  role="button"
                  activeStyle={sipPressStyle(false, 0.96)}
                  style={{ cursor: "pointer", ...sipColorTransition(120) }}
                  class={
                    answerStyle() === mode.id
                      ? "rounded-md bg-card px-2 py-0.5"
                      : "rounded-md px-2 py-0.5 hover:bg-muted/60"
                  }
                >
                  <Text
                    class={
                      answerStyle() === mode.id
                        ? "text-[11px] font-semibold text-foreground"
                        : "text-[11px] text-muted-foreground"
                    }
                  >
                    {mode.label}
                  </Text>
                </View>
              ))}
            </View>
            <View
              ref={scopePickerAnchor.ref}
              onPress={() => scopePickerOpen.update((v) => !v)}
              role="button"
              activeStyle={sipPressStyle(false, 0.96)}
              style={{ cursor: "pointer", ...sipColorTransition(120) }}
              class={
                extraBookIds().length > 0
                  ? "flex-row items-center gap-1 rounded-lg border border-[#E96F1A]/40 bg-[#E96F1A]/10 px-2 py-0.5"
                  : "flex-row items-center gap-1 rounded-lg border border-border bg-white dark:bg-[#1B1A18] px-2 py-0.5 hover:bg-accent"
              }
            >
              <Ico icon={BookOpen} size={11} class={extraBookIds().length > 0 ? SIP_ACCENT.text : "text-muted-foreground"} />
              <Text class={extraBookIds().length > 0 ? "text-[11px] font-medium text-sip-accent" : "text-[11px] text-muted-foreground"}>
                {extraBookIds().length > 0 ? `+${extraBookIds().length} 本参考` : "参考范围"}
              </Text>
            </View>
          </View>

          <If when={scopePickerOpen()}>
            <Popup anchor={scopePickerAnchor} above align="end" close={() => scopePickerOpen.set(false)}>
              <View
                class="w-[260px] max-h-[300px] rounded-xl border border-border bg-white dark:bg-[#1E1D1B] shadow-xl p-2.5 gap-2 overflow-hidden"
                style={{ borderCurve: "continuous" }}
              >
                <View class="flex-row items-center justify-between">
                  <Text class="text-[12px] font-semibold text-foreground">跨书参考范围（最多 5 本）</Text>
                  <If when={extraBookIds().length > 0}>
                    <View
                      onPress={() => extraBookIds.set([])}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded px-1.5 py-0.5 hover:bg-accent"
                    >
                      <Text class="text-[11px] text-muted-foreground">清空</Text>
                    </View>
                  </If>
                </View>
                <Input
                  value={scopeSearch()}
                  onChange={(e) => scopeSearch.set(e.value)}
                  placeholder="搜索书库书名或作者…"
                  class="h-7 rounded-lg border border-border bg-secondary/50 px-2 text-[12px]"
                />
                <Scroll smoothWheel class="max-h-[200px]" contentStyle={{ gap: 2 }}>
                  <If when={otherBooks().length === 0}>
                    <View class="py-3 items-center">
                      <Text class="text-[11.5px] text-muted-foreground">
                        {scopeSearch().trim() ? "没有匹配的参考书籍" : "书库中暂无其他书籍"}
                      </Text>
                    </View>
                  </If>
                  <Each of={otherBooks().slice(0, 30)}>
                    {(item) => {
                      const picked = () => extraBookIds().includes(item().id);
                      return (
                        <View
                          onPress={() => {
                            const id = item().id;
                            extraBookIds.update((prev) => {
                              if (prev.includes(id)) return prev.filter((x) => x !== id);
                              if (prev.length >= 5) {
                                notify("最多同时附加 5 本参考书籍");
                                return prev;
                              }
                              return [...prev, id];
                            });
                          }}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            picked()
                              ? "flex-row items-center justify-between rounded-lg bg-secondary px-2 py-1.5"
                              : "flex-row items-center justify-between rounded-lg px-2 py-1.5 hover:bg-accent"
                          }
                        >
                          <View class="flex-1 min-w-0 pr-2">
                            <Text class="text-[12px] text-foreground line-clamp-1">{item().title}</Text>
                            <If when={Boolean(item().author)}>
                              <Text class="text-[10.5px] text-muted-foreground line-clamp-1">{item().author}</Text>
                            </If>
                          </View>
                          <If when={picked()}>
                            <Ico icon={Check} size={13} class={SIP_ACCENT.text} />
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </Scroll>
              </View>
            </Popup>
          </If>

          {/* Custom Quick Prompts Strip (Top 3 + More + Manage) */}
          <View class="px-3 pb-1.5 flex-row flex-wrap items-center gap-1.5">
            <Each of={bookQuickPrompts().slice(0, 3)}>
              {(qp) => (
                <View
                  onPress={() => void sendQuestion(qp().prompt)}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-lg border border-border bg-white dark:bg-[#1B1A18] hover:bg-accent px-2.5 py-1 active:opacity-75"
                >
                  <Text class="text-[11.5px] text-foreground">{qp().name}</Text>
                </View>
              )}
            </Each>
            <If when={bookQuickPrompts().length > 3}>
              <View
                onPress={() => morePromptsOpen.update((v) => !v)}
                role="button"
                activeStyle={sipPressStyle(false, 0.96)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class="rounded-lg border border-border bg-white dark:bg-[#1B1A18] hover:bg-accent px-2 py-1"
              >
                <Text class="text-[11.5px] text-muted-foreground">更多 ({bookQuickPrompts().length - 3})</Text>
              </View>
            </If>
            <View
              onPress={() => {
                editPrompts.set(bookQuickPrompts().map((p) => ({ ...p })));
                promptManagerOpen.set(true);
              }}
              role="button"
              activeStyle={sipPressStyle(false, 0.96)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class="rounded-lg px-2 py-1 hover:bg-accent"
            >
              <Text class="text-[11.5px] text-muted-foreground">管理</Text>
            </View>
          </View>

          {/* More Prompts Popover */}
          <If when={morePromptsOpen()}>
            <View class="mx-3 mb-2 rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-lg">
              <Each of={bookQuickPrompts().slice(3)}>
                {(qp) => (
                  <View
                    onPress={() => {
                      morePromptsOpen.set(false);
                      draft.set("");
                      void sendQuestion(qp().prompt);
                    }}
                    role="button"
                    activeStyle={sipPressStyle(false, 0.985)}
                    style={{ cursor: "pointer", ...sipColorTransition(120) }}
                    class="rounded-lg px-2.5 py-1.5 hover:bg-accent"
                  >
                    <Text class="text-[12px] font-medium text-foreground">{qp().name}</Text>
                    <Text class="line-clamp-1 text-[11px] text-muted-foreground">{qp().prompt}</Text>
                  </View>
                )}
              </Each>
            </View>
          </If>

          <If when={bookImageGen.busy()}>
            <View class="px-3">
              <ImageGenProgressBar
                message={() => bookImageGen.stageMessage()}
                aspectRatio={() => bookImageGen.currentJob()?.aspectRatio ?? bookImageGen.ratio()}
              />
            </View>
          </If>

          <If when={Boolean(bookImageGen.failedJob())}>
            <View class="px-3">
              <ImageGenErrorCard
                message={() => bookImageGen.failedJob()?.error ?? "生图失败"}
                onRetry={() => void bookImageGen.retry()}
                onDismiss={() => bookImageGen.dismissError()}
              />
            </View>
          </If>

          <If when={bookVideoGen.busy()}>
            <View class="px-3">
              <VideoGenProgressBar
                message={() => bookVideoGen.stageMessage()}
                progress={bookVideoGen.progress}
                previewPath={bookVideoGen.previewPath}
                onCancel={() => void bookVideoGen.cancel()}
              />
            </View>
          </If>

          <If when={Boolean(bookVideoGen.failedJob())}>
            <View class="px-3">
              <VideoGenErrorCard
                message={() => bookVideoGen.failedJob()?.error ?? "视频生成失败"}
                onRetry={() => void bookVideoGen.retry()}
                onDismiss={() => bookVideoGen.dismissError()}
              />
            </View>
          </If>

          <ImageGenSetupDialog
            open={() => Boolean(imageSetupTarget())}
            onClose={() => imageSetupTarget.set(null)}
            mode={() => imageSetupTarget()?.mode ?? "create"}
            contentTitle={() => props.book().title}
            contentKindLabel={() => "电子书"}
            initialStyle={() => imageSetupTarget()?.style ?? bookImageGen.style()}
            initialRatio={() => imageSetupTarget()?.ratio ?? bookImageGen.ratio()}
            busy={() => bookImageGen.busy()}
            onGenerate={({ style, ratio, extraInstruction, saveAsDefault }) => {
              const target = imageSetupTarget();
              if (!target) return;
              imageSetupTarget.set(null);
              if (saveAsDefault) {
                bookImageGen.setStyle(style);
                bookImageGen.setRatio(ratio);
              }
              const styleLabel = getImageStylePreset(style).label;
              const finalPrompt = extraInstruction
                ? `${target.prompt}\n\n补充要求：${extraInstruction}`
                : target.prompt;
              const userLabel =
                target.mode === "redraw"
                  ? `按「${styleLabel} · ${ratio}」重画信息图`
                  : `按「${styleLabel} · ${ratio}」将上面的回答画成信息图`;
              void runBookImageGen(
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
            open={() => bookVideoGen.popoverOpen()}
            onClose={() => bookVideoGen.popoverOpen.set(false)}
            contentTitle={() => props.book().title}
            contentKindLabel={() => "电子书"}
            sourceLabel={() => props.aiContext()?.label || "当前章或书页"}
            suggestedQuery={() => extractPublicTopicHint(props.book().title)}
            initialTopicPrompt={() => draft()}
            options={() => bookVideoGen.options()}
            onChange={(patch, o) => bookVideoGen.updateOptions(patch, o)}
            liveJob={() => bookVideoGen.currentJob()}
            onCancelJob={() => void bookVideoGen.cancel()}
            busy={() => bookVideoGen.busy()}
            onGenerate={({ action, topicPrompt }) => {
              const title = props.book().title;
              const defaultPrompt = `请直接基于《${title}》当前章节的原文核心内容，制作一条通俗、有洞见的知识讲解短视频（聚焦书中核心概念与论证，不要只复述简短对话回复）。`;
              const finalPrompt = topicPrompt
                ? `请基于《${title}》当前章节制作讲解短视频。额外要求：${topicPrompt}`
                : defaultPrompt;
              const label = topicPrompt ? `/视频 ${topicPrompt}` : "根据本章原文生成讲解视频";
              void runBookVideoGen(finalPrompt, label, action);
              if (draft().trim()) onDraftChange("");
              if (aiChatMode() === "video") aiChatMode.set("ask");
            }}
          />

          {/* Unified Composer or In-Place WeChat-Style Multi-Select Bar */}
          <If
            when={bookNoteSelection.active()}
            else={
              <View class="flex-col">
                <AiComposerQueueTray
                  items={bookChatQueue.items}
                  paused={bookChatQueue.paused}
                  onResume={() => {
                    bookChatQueue.resume();
                    if (!sending()) {
                      const next = bookChatQueue.dequeueNext();
                      if (next) {
                        void sendQuestion(
                          next.quote ? formatQuotedFollowUp(next.quote, next.text) : next.text
                        );
                      }
                    }
                  }}
                  onClear={() => bookChatQueue.clear()}
                  onMoveUp={(id) => bookChatQueue.moveUp(id)}
                  onRemove={(id) => bookChatQueue.remove(id)}
                  onSendNow={(id) => {
                    const entry = bookChatQueue.pullForEdit(id);
                    if (!entry) return;
                    bookChatQueue.pause();
                    stopBookQuestion();
                    void sendQuestion(
                      entry.quote ? formatQuotedFollowUp(entry.quote, entry.text) : entry.text
                    );
                  }}
                  onEdit={(id) => {
                    const entry = bookChatQueue.pullForEdit(id);
                    if (entry) {
                      onDraftChange(entry.text);
                      bookAttachedQuote.set(entry.quote ?? null);
                      bookComposerInputRef?.focus();
                    }
                  }}
                />
                <AiUnifiedComposer
                  voiceTarget={() => JSON.stringify([props.book().id, activeSessionId()])}
                  scope="book"
                  value={() => draft()}
                  onChange={(v) => onDraftChange(v)}
                  onSubmit={() => void sendQuestion()}
                  onStop={stopBookQuestion}
                  onQueueSubmit={queueBookDraft}
                  onSteerSubmit={steerBookDraft}
                  pastedBlocks={() => bookPastedBlocks()}
                  onAddPastedBlock={(blk) => bookPastedBlocks.update((prev) => [...prev, blk])}
                  onRemovePastedBlock={(id) =>
                    bookPastedBlocks.update((prev) => prev.filter((b) => b.id !== id))
                  }
                  promptHistory={() => bookPromptHistory()}
                  contextUsage={() => bookContextUsage()}
                  onFocusedChange={(f) => bookComposerFocused.set(f)}
                  onUserTyping={() => chatScroll.clearUnread()}
                  placeholder={() => "围绕本书提问，或让 AI 画图解…"}
                  busy={() => sending()}
                  mode={() => aiChatMode()}
                  onModeChange={(m) => { aiChatMode.set(m); if (m !== "video") bookVideoGen.popoverOpen.set(false); }}
                  ratio={() => bookImageGen.ratio()}
                  onRatioChange={(r) => bookImageGen.setRatio(r)}
                  imageStyle={() => bookImageGen.style()}
                  onImageStyleChange={(s) => bookImageGen.setStyle(s)}
                  onToggleVideoConfig={() => bookVideoGen.popoverOpen.update((v) => !v)}
                  videoConfigOpen={() => bookVideoGen.popoverOpen()}
                  quickPrompts={() =>
                    bookQuickPrompts().map((qp) => ({ id: qp.id, title: qp.name, prompt: qp.prompt }))
                  }
                  hasTurns={() => (activeSession()?.turns?.length ?? 0) > 0}
                  onOpenFind={() => bookFindOpen.set(true)}
                  onEnterMultiSelect={() =>
                    bookNoteSelection.enter((activeSession()?.turns ?? []).map((_, i) => i))
                  }
                  onPickPrompt={(p) => void sendQuestion(p)}
                  attachedQuote={() => bookAttachedQuote()}
                  onClearQuote={() => bookAttachedQuote.set(null)}
                  inputRef={(r) => {
                    bookComposerInputRef = r;
                  }}
                />
              </View>
            }
          >
            <AiMultiSelectActionBar
              selectedCount={() => bookNoteSelection.counts(buildBookSelectableTurns()).total}
              userCount={() => bookNoteSelection.counts(buildBookSelectableTurns()).user}
              assistantCount={() => bookNoteSelection.counts(buildBookSelectableTurns()).assistant}
              totalCount={() => buildBookSelectableTurns().length}
              savingMode={() => bookNoteSelection.savingMode()}
              onSelectAll={() => bookNoteSelection.selectAll(buildBookSelectableTurns())}
              onSelectAnswersOnly={() => bookNoteSelection.selectAnswersOnly(buildBookSelectableTurns())}
              onMergeSave={() => void saveBookTurnsMerged()}
              onAiRefineSave={() => void saveBookTurnsRefined()}
              onSaveEach={() => void saveBookTurnsEach()}
              onSharePoster={() => {
                const pickedIds = new Set(bookNoteSelection.selectedIndices());
                const picked = buildBookSelectableTurns().filter((t) =>
                  pickedIds.has(t.index)
                );
                if (picked.length === 0) return;
                openPosterForQuote(
                  buildMultiSelectPosterDraft({
                    turns: picked,
                    sourceTitle: props.book().title,
                    sourceAuthor: props.book().author || "Sip 书籍伴读",
                  })
                );
                bookNoteSelection.exit();
              }}
              onClose={() => bookNoteSelection.exit()}
            />
          </If>
        </View>
      </If>

      {/* ── TAB 2: 目录 / 书签 / 书内搜索 ────────────────────────────────────── */}
      <If when={props.tab() === "toc"}>
        <View class="flex-1 flex-col overflow-hidden">
          <View class="p-2.5 border-b border-border flex-row gap-1 bg-white/70 dark:bg-[#161514]">
            {(
              [
                ["toc", t("bookNav.contents")],
                ["bookmarks", t("bookNav.bookmarks", { count: props.bookmarks().length })],
                ["search", t("bookNav.search")],
              ] as const
            ).map(([k, lbl]) => (
              <View
                onPress={() => navSubTab.set(k)}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  navSubTab() === k
                    ? "flex-1 items-center rounded-lg bg-primary py-1.5"
                    : "flex-1 items-center rounded-lg hover:bg-accent py-1.5"
                }
              >
                <Text
                  class={
                    navSubTab() === k
                      ? "text-[11.5px] font-medium text-primary-foreground"
                      : "text-[11.5px] text-muted-foreground"
                  }
                >
                  {lbl}
                </Text>
              </View>
            ))}
          </View>

          <If when={navSubTab() === "toc"}>
            <Scroll smoothWheel class="flex-1" contentStyle={{ padding: 8, gap: 2 }}>
              <If when={props.toc().length === 0}>
                <Text class="p-4 text-[12px] text-muted-foreground">{t("bookNav.empty")}</Text>
              </If>
              {renderTocList(props.toc())}
            </Scroll>
          </If>

          <If when={navSubTab() === "bookmarks"}>
            <View class="p-3 border-b border-border flex-row gap-2">
              <View class="flex-1">
                <Input
                  value={bookmarkInput()}
                  onChange={(e) => { const v = e.value; bookmarkInput.set(v) }}
                  onSubmit={() => void handleAddBookmark()}
                  placeholder="命名当前位置书签…"
                  class="h-8 rounded-lg border border-border bg-card px-2.5 text-[12px] text-foreground"
                />
              </View>
              <SipButton label="添加" icon={Plus} variant="primary" onPress={() => void handleAddBookmark()} />
            </View>
            <Scroll smoothWheel class="flex-1" contentStyle={{ padding: 10, gap: 8 }}>
              <If when={props.bookmarks().length === 0}>
                <Text class="p-3 text-[12px] text-muted-foreground">暂无书签，点击上方添加当前页</Text>
              </If>
              <Each of={props.bookmarks()}>
                {(bm) => (
                  <View
                    onPress={() =>
                      props.onJumpTo({ cfi: bm().cfi || undefined, page: bm().page, saveReturnPoint: true })
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-xl border border-border bg-card p-3 flex-row items-center justify-between gap-2 hover:bg-accent active:opacity-80"
                  >
                    <View class="flex-1 min-w-0 gap-0.5">
                      <Text class="line-clamp-1 text-[12.5px] font-medium text-foreground">
                        {bm().label}
                      </Text>
                      <Text class="text-[11px] text-muted-foreground">
                        {bm().chapter || `第 ${bm().page} 页`} · {Math.round(bm().fraction * 100)}%
                      </Text>
                    </View>
                    <View
                      onPress={() => {
                        void handleDeleteBookmark(bm().id);
                      }}
                      role="button"
                      accessibilityLabel="删除书签"
                      style={{ cursor: "pointer" }}
                      class="p-1.5 rounded hover:bg-muted active:opacity-75"
                    >
                      <Ico icon={Trash2} size={12} class="text-muted-foreground" />
                    </View>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>

          <If when={navSubTab() === "search"}>
            <View class="p-3 border-b border-border flex-row gap-2">
              <View class="flex-1">
                <Input
                  value={searchQuery()}
                  autoFocus
                  onChange={(e) => { const v = e.value; searchQuery.set(v); if (!v.trim()) searchExecuted.set(false); }}
                  onSubmit={() => { if (searchQuery().trim()) { searchExecuted.set(true); props.onRunSearch(searchQuery()); } }}
                  placeholder="搜索全书内容（支持中文单字）…"
                  class="h-8 rounded-lg border border-border bg-card px-2.5 text-[12px] text-foreground"
                />
              </View>
              <SipButton
                label="搜"
                loading={() => props.searchBusy()}
                icon={Search}
                variant="primary"
                onPress={() => { if (searchQuery().trim()) { searchExecuted.set(true); props.onRunSearch(searchQuery()); } }}
              />
            </View>
            <Scroll smoothWheel class="flex-1" contentStyle={{ padding: 10, gap: 8 }}>
              <If when={props.searchHits().length === 0 && !props.searchBusy()}>
                <Text class="p-3 text-[12px] text-muted-foreground">
                  {searchExecuted() && searchQuery().trim()
                    ? `未找到与「${searchQuery().trim()}」匹配的内容`
                    : "输入关键词回车搜全书，跳转后可一键返回"}
                </Text>
              </If>
              <Each of={props.searchHits()}>
                {(hit) => (
                  <View
                    onPress={() =>
                      props.onJumpTo({
                        cfi: hit().cfi || undefined,
                        page: hit().page || undefined,
                        saveReturnPoint: true,
                      })
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-xl border border-border bg-card p-3 gap-1 hover:bg-accent active:opacity-80"
                  >
                    <Text class="text-[11px] font-medium text-sip-accent">
                      {hit().chapter || (hit().page ? `第 ${hit().page} 页` : "匹配位置")}
                    </Text>
                    <Text class="line-clamp-3 text-[12px] leading-[18px] text-foreground">
                      {hit().excerpt}
                    </Text>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>
        </View>
      </If>

      {/* ── TAB 3: 本书笔记（划线批注 | 本书生词） ─── */}
      <If when={props.tab() === "notes"}>
        <View class="flex-1 flex-col overflow-hidden">
          <View class="px-3 py-2 border-b border-border flex-row items-center justify-between bg-white/70 dark:bg-[#161514]">
            <View class="flex-row items-center rounded-lg bg-secondary p-0.5">
              <View
                onPress={() => notesSubTab.set("highlights")}
                role="button"
                style={{ cursor: "pointer" }}
                class={notesSubTab() === "highlights" ? "rounded-md bg-card px-2 py-0.5" : "rounded-md px-2 py-0.5 hover:bg-muted/60 active:opacity-75"}
              >
                <Text class={notesSubTab() === "highlights" ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                  划线笔记 {bookHighlights().length > 0 ? `(${bookHighlights().length})` : ""}
                </Text>
              </View>
              <View
                onPress={() => notesSubTab.set("vocab")}
                role="button"
                style={{ cursor: "pointer" }}
                class={notesSubTab() === "vocab" ? "rounded-md bg-card px-2 py-0.5" : "rounded-md px-2 py-0.5 hover:bg-muted/60 active:opacity-75"}
              >
                <Text class={notesSubTab() === "vocab" ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                  本书生词 {bookVocabWords().length > 0 ? `(${bookVocabWords().length})` : ""}
                </Text>
              </View>
            </View>
            <If
              when={notesSubTab() === "highlights"}
              else={
                <SipButton
                  label="闪卡复习"
                  size="xs"
                  variant="secondary"
                  onPress={() => void openKnowledgeHub("vocab")}
                />
              }
            >
              <View class="flex-row items-center gap-1.5">
                <SipButton label="导出 MD" icon={Copy} variant="secondary" onPress={() => void handleExportBookNote()} />
                <If when={Boolean(props.onExportBookNoteToFolder)}>
                  <SipButton
                    label="同步文件"
                    size="xs"
                    variant="secondary"
                    onPress={() => props.onExportBookNoteToFolder?.()}
                  />
                </If>
              </View>
            </If>
          </View>

          <If when={notesSubTab() === "vocab"}>
            <Scroll smoothWheel class="flex-1" contentStyle={{ padding: 12, gap: 8 }}>
              <If when={bookVocabWords().length === 0}>
                <View class="rounded-xl border border-border bg-card p-4 gap-1.5">
                  <Text class="text-[12.5px] font-semibold text-foreground">暂无本书生词</Text>
                  <Text class="text-[12px] text-muted-foreground">
                    双击英文单词或划词查词即可收藏
                  </Text>
                </View>
              </If>
              <Each of={bookVocabWords()}>
                {(w) => (
                  <View
                    onPress={() =>
                      openWordCard(
                        {
                          episodeId: w().episodeId,
                          episodeTitle: w().episodeTitle,
                          showTitle: w().showTitle || undefined,
                          sentence: w().sentence,
                          start: w().start,
                          end: w().end,
                        },
                        w().word,
                      )
                    }
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-xl border border-border bg-card p-3 gap-1.5 hover:bg-secondary/35 active:opacity-85"
                  >
                    <View class="flex-row items-baseline justify-between gap-2">
                      <View class="flex-row items-baseline gap-2 flex-1 min-w-0">
                        <Text class="text-[13.5px] font-semibold text-foreground">{w().word}</Text>
                        <If when={Boolean(w().ipa)}>
                          <Text class="text-[11px] font-mono text-muted-foreground">{w().ipa}</Text>
                        </If>
                      </View>
                      <If when={Boolean(w().tag)}>
                        <Text class="text-[10px] text-muted-foreground">{w().tag}</Text>
                      </If>
                    </View>
                    <Text class="text-[12px] leading-[18px] text-foreground/85 line-clamp-2">{w().meaning}</Text>
                    <If when={Boolean(w().sentence)}>
                      <Text class="text-[11px] leading-[16px] text-muted-foreground line-clamp-2">{w().sentence}</Text>
                    </If>
                  </View>
                )}
              </Each>
            </Scroll>
          </If>

          <If when={notesSubTab() === "highlights"}>
          <View class="px-3 py-1.5 border-b border-border/70 flex-row items-center gap-1.5 bg-white/50 dark:bg-[#161514]">
            <View
              onPress={() => colorFilter.set("all")}
              role="button"
              activeStyle={sipPressStyle(false, 0.94)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class={
                colorFilter() === "all"
                  ? "rounded-md bg-primary px-2 py-0.5"
                  : "rounded-md px-2 py-0.5 hover:bg-accent"
              }
            >
              <Text class={colorFilter() === "all" ? "text-[11px] text-primary-foreground" : "text-[11px] text-muted-foreground"}>
                全部
              </Text>
            </View>
            {HIGHLIGHT_PALETTE.map((c) => (
              <View
                onPress={() => colorFilter.set(c.id)}
                role="button"
                activeStyle={sipPressStyle(false, 0.88)}
                style={{
                  cursor: "pointer",
                  width: 16,
                  height: 16,
                  borderRadius: 99,
                  backgroundColor: c.dot,
                  borderWidth: 2,
                  borderColor:
                    colorFilter() === c.id
                      ? activeThemePalette(colorScheme()).ink
                      : "transparent",
                  ...sipButtonTransition(),
                }}
              />
            ))}
          </View>

          <Scroll smoothWheel class="flex-1" contentStyle={{ padding: 12, gap: 10 }}>
            {/* AI Smart Annotation Candidates Review Tray */}
            <If when={Boolean(props.onRunSmartAnnotations)}>
              <View class="rounded-xl border border-border bg-card p-3 gap-2.5">
                <View class="flex-row flex-wrap items-center justify-between gap-2">
                  <View class="flex-row items-center gap-1.5">
                    <Ico icon={Highlighter} size={13} class={SIP_ACCENT.text} />
                    <Text class="text-[12px] font-semibold text-foreground">AI 预读标重点</Text>
                  </View>
                  <View class="flex-row items-center gap-1.5">
                    <View class="flex-row items-center rounded-md bg-secondary p-0.5">
                      {(
                        [
                          { id: "concise", label: "精简" },
                          { id: "standard", label: "标准" },
                          { id: "detailed", label: "详细" },
                        ] as const
                      ).map((lvl) => (
                        <View
                          onPress={() => props.onSmartIntensityChange?.(lvl.id)}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            (props.smartAnnotIntensity?.() ?? "standard") === lvl.id
                              ? "rounded bg-card px-1.5 py-0.5"
                              : "rounded px-1.5 py-0.5 hover:bg-muted/60"
                          }
                        >
                          <Text class="text-[10.5px] text-foreground">{lvl.label}</Text>
                        </View>
                      ))}
                    </View>
                    <View
                      onPress={() => {
                        if (!props.smartAnnotBusy?.()) props.onRunSmartAnnotations?.();
                      }}
                      role="button"
                      style={{ cursor: props.smartAnnotBusy?.() ? "default" : "pointer" }}
                      class="flex-row items-center gap-1 rounded-md bg-[#E96F1A]/12 px-2 py-1 hover:bg-[#E96F1A]/20 active:opacity-75"
                    >
                      <If when={Boolean(props.smartAnnotBusy?.())}>
                        <SipSpinner size={10} color={SIP_ACCENT.mark} />
                      </If>
                      <Text class="text-[11px] font-medium text-sip-accent">
                        {props.smartAnnotBusy?.() ? "分析中…" : "分析本页"}
                      </Text>
                    </View>
                  </View>
                </View>

                <If when={(props.smartCandidates?.()?.length ?? 0) > 0}>
                  <View class="gap-2">
                    <View class="flex-row flex-wrap gap-1">
                      {[
                        { label: "核心主张", bg: "bg-amber-500/12", fg: "text-amber-700 dark:text-amber-300" },
                        { label: "方法证据", bg: "bg-emerald-500/12", fg: "text-emerald-700 dark:text-emerald-300" },
                        { label: "背景知识", bg: "bg-blue-500/12", fg: "text-blue-700 dark:text-blue-300" },
                        { label: "研究限制", bg: "bg-red-500/12", fg: "text-red-700 dark:text-red-300" },
                      ].map((chip) => (
                        <View class={`rounded-full px-2 py-0.5 ${chip.bg}`}>
                          <Text class={`text-[10px] font-medium ${chip.fg}`}>{chip.label}</Text>
                        </View>
                      ))}
                    </View>
                    <View class="flex-row items-center justify-between">
                      <Text class="text-[11px] text-muted-foreground">
                        待审核候选 {props.smartCandidates?.()?.length ?? 0} 条（采纳后写入本书笔记）
                      </Text>
                      <View class="flex-row items-center gap-1.5">
                        <View
                          onPress={() => props.onAcceptAllSmartCandidates?.()}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded px-2 py-0.5 bg-secondary hover:bg-accent"
                        >
                          <Text class="text-[11px] font-medium text-foreground">全部采纳</Text>
                        </View>
                        <View
                          onPress={() => props.onClearSmartCandidates?.()}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="rounded px-1.5 py-0.5 hover:bg-accent"
                        >
                          <Text class="text-[11px] text-muted-foreground">清空</Text>
                        </View>
                      </View>
                    </View>
                    <Each of={props.smartCandidates?.() ?? []}>
                      {(c) => (
                        <View class="rounded-lg border border-border/80 bg-secondary/40 p-2.5 gap-1.5">
                          <View class="flex-row items-center justify-between gap-2">
                            <View class="flex-row items-center gap-1.5">
                              <View class="rounded-full bg-card px-2 py-0.5 border border-border/60">
                                <Text class="text-[10px] font-medium text-foreground">
                                  {c().type === "underline" ? "下划线" : "荧光笔"} · {c().category}
                                </Text>
                              </View>
                              <If when={Boolean(c().page)}>
                                <Text class="text-[10.5px] text-muted-foreground">P{c().page}</Text>
                              </If>
                            </View>
                            <View class="flex-row items-center gap-1">
                              <View
                                onPress={() =>
                                  props.onJumpTo({
                                    page: c().page,
                                    quote: c().quote,
                                    saveReturnPoint: true,
                                  })
                                }
                                role="button"
                                style={{ cursor: "pointer" }}
                                class="rounded px-1.5 py-0.5 hover:bg-accent"
                              >
                                <Text class="text-[10.5px] text-muted-foreground">定位</Text>
                              </View>
                              <View
                                onPress={() => props.onAcceptSmartCandidate?.(c())}
                                role="button"
                                style={{ cursor: "pointer" }}
                                class="rounded px-1.5 py-0.5 bg-[#E96F1A]/12 hover:bg-[#E96F1A]/20"
                              >
                                <Text class="text-[10.5px] font-medium text-sip-accent">采纳</Text>
                              </View>
                              <View
                                onPress={() => props.onDismissSmartCandidate?.(c().id)}
                                role="button"
                                style={{ cursor: "pointer" }}
                                class="rounded px-1.5 py-0.5 hover:bg-accent"
                              >
                                <Text class="text-[10.5px] text-muted-foreground">忽略</Text>
                              </View>
                            </View>
                          </View>
                          <Text class="text-[11.5px] leading-[17px] text-foreground line-clamp-3">
                            {c().quote}
                          </Text>
                          <If when={Boolean(c().reason)}>
                            <Text class="text-[10.5px] text-muted-foreground">{c().reason}</Text>
                          </If>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            </If>

            <If when={bookHighlights().length === 0}>
              <View class="rounded-xl border border-border bg-card p-4 gap-2">
                <Text class="text-[12.5px] font-semibold text-foreground">
                  {colorFilter() !== "all" ? "该颜色暂无划线" : "暂无本书笔记"}
                </Text>
                <Text class="text-[12px] text-muted-foreground">
                  {colorFilter() !== "all"
                    ? "切换到全部颜色查看"
                    : "划选书页文字即可高亮、批注或翻译"}
                </Text>
                <If when={colorFilter() !== "all"}>
                  <SipButton
                    label="查看全部颜色"
                    size="xs"
                    variant="secondary"
                    onPress={() => colorFilter.set("all")}
                  />
                </If>
              </View>
            </If>
            <Each of={bookHighlights()}>
              {(hl) => {
                const cleanNote = () => stripHighlightColorTag(hl().note);
                const pal = () => parseHighlightColor(hl().color, hl().note);
                return (
                  <View class="rounded-xl border border-border bg-card p-3.5 gap-2">
                    <View class="flex-row items-center justify-between">
                      <View class="flex-row items-center gap-1.5">
                        <HighlightColorDotPicker
                          highlight={hl}
                          size={10}
                          testIDPrefix={`book-note-color-${hl().id}`}
                        />
                        <Text class="text-[11px] text-muted-foreground">{hl().timeLabel || "书内摘录"}</Text>
                      </View>
                      <View class="flex-row items-center gap-1.5">
                        <If when={hl().sourceKind==="book"}>
                        <View
                          onPress={() => {
                            const url = hl().sourceUrl;
                            if (url.startsWith("sip://book/")) {
                              const qs = url.split("?")[1] || "";
                              const params = new URLSearchParams(qs);
                              props.onJumpTo({
                                cfi: params.get("cfi") || undefined,
                                page: Number(params.get("page")) || undefined,
                                saveReturnPoint: true,
                              });
                            }
                          }}
                          role="button"
                          activeStyle={sipPressStyle(false, 0.94)}
                          style={{ cursor: "pointer", ...sipButtonTransition() }}
                          class="rounded px-1.5 py-0.5 hover:bg-accent"
                        >
                          <Text class="text-[11px] font-medium text-sip-accent">↩ 原文</Text>
                        </View>
                        </If>
                        <If when={hl().sourceKind === "book" && editingNoteId() !== hl().id}>
                          <View
                            testID={`book-note-edit-${hl().id}`}
                            accessibilityLabel="编辑批注"
                            onPress={() => openNoteEditor(hl().id, cleanNote())}
                            role="button"
                            activeStyle={sipIconPressStyle(false)}
                            style={{ cursor: "pointer", ...sipButtonTransition() }}
                            class="p-1 rounded hover:bg-accent"
                          >
                            <Ico icon={PenLine} size={11.5} class="text-muted-foreground" />
                          </View>
                        </If>
                        <View
                          onPress={() =>
                            openPosterForQuote({
                              quoteOrig: hl().quoteOrig,
                              quoteZh: hl().quoteZh || cleanNote(),
                              showTitle: props.book().author || "Sip · 细品",
                              episodeTitle: `《${props.book().title}》`,
                              timeLabel: hl().timeLabel,
                              shareUrl: "",
                            })
                          }
                          role="button"
                          activeStyle={sipIconPressStyle(false)}
                          style={{ cursor: "pointer", ...sipButtonTransition() }}
                          class="p-1 rounded hover:bg-accent"
                        >
                          <Ico icon={ImageIcon} size={11.5} class="text-muted-foreground" />
                        </View>
                        <If when={hl().sourceKind==="book"}>
                          <HighlightDeleteAction
                            highlight={hl}
                            iconSize={11.5}
                            buttonClass="p-1 rounded hover:bg-accent"
                            testIDPrefix={`book-note-del-${hl().id}`}
                          />
                        </If>
                      </View>
                    </View>

                    {/* Soft rounded quote block without left vertical accent bar */}
                    <View class={`rounded-lg px-3 py-2 ${pal().cardClass}`}>
                      <Text class="text-[12.5px] leading-[19px] text-[#24231F] dark:text-[#F0EDE6]">
                        {hl().quoteOrig}
                      </Text>
                    </View>

                    <If when={editingNoteId() === hl().id}>
                      <View class="rounded-lg border border-sip-dot/30 bg-background px-3 py-2 gap-2">
                        <Input
                          testID={`book-note-editor-${hl().id}`}
                          multiline
                          autoFocus
                          value={editingNoteVal()}
                          placeholder="写下批注，支持多行 Markdown…"
                          onChange={(e) => {
                            const v = e.value;
                            editingNoteVal.set(v);
                          }}
                          onContentSizeChange={(e) => {
                            editingNoteHeight.set(Math.max(124, Math.min(320, Math.ceil(e.size.height) + 18)));
                          }}
                          style={{
                            height: editingNoteHeight(),
                            fontSize: 13,
                            lineHeight: 21,
                            fontFamily: resolveFontFamily(companionPrefs().chatFont),
                          }}
                          class="w-full text-foreground"
                        />
                        <View class="flex-row items-center justify-between gap-2 pt-1.5 border-t border-border/60">
                          <Text class="text-[11px] text-muted-foreground">
                            支持多行 Markdown · 回车换行
                          </Text>
                          <View class="flex-row items-center gap-1.5">
                            <SipButton
                              testID={`book-note-cancel-${hl().id}`}
                              label="取消"
                              size="xs"
                              variant="secondary"
                              disabled={() => savingNoteId() === hl().id}
                              onPress={() => editingNoteId.set(null)}
                            />
                            <SipButton
                              testID={`book-note-save-${hl().id}`}
                              label="保存批注"
                              loadingLabel="保存中…"
                              size="xs"
                              variant="primary"
                              loading={() => savingNoteId() === hl().id}
                              onPress={async () => {
                                savingNoteId.set(hl().id);
                                try {
                                  const ok = await updateHighlightNoteById(hl().id, editingNoteVal());
                                  if (ok) editingNoteId.set(null);
                                } finally {
                                  savingNoteId.set(null);
                                }
                              }}
                            />
                          </View>
                        </View>
                      </View>
                    </If>

                    <If when={hl().sourceKind==="weread" && !!cleanNote()}>
                      <View class="px-1 py-0.5">
                        <MarkdownNoteView
                          markdown={cleanNote}
                          selectable
                          fontSize={() => 13}
                          lineHeight={() => 22}
                          fontFamily={() => resolveFontFamily(companionPrefs().chatFont)}
                        />
                      </View>
                    </If>
                    <If when={hl().sourceKind==="book" && editingNoteId() !== hl().id}>
                      <View
                        onPress={() => openNoteEditor(hl().id, cleanNote())}
                        role="button"
                        activeStyle={sipPressStyle(false, 0.985)}
                        style={{ cursor: "pointer", ...sipColorTransition(120) }}
                        class="rounded-md px-1.5 py-1 hover:bg-accent/60"
                      >
                        <If
                          when={Boolean(cleanNote())}
                          else={
                            <Text class="text-[12px] leading-[18px] text-muted-foreground">
                              点击添加批注…
                            </Text>
                          }
                        >
                          <MarkdownNoteView
                            markdown={cleanNote}
                            fontSize={() => 13}
                            lineHeight={() => 22}
                            fontFamily={() => resolveFontFamily(companionPrefs().chatFont)}
                          />
                        </If>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </Scroll>
          </If>
        </View>
      </If>

      {/* ── TAB 4: 知识卡片（读书卡片组） ──────────────────────────────────── */}
      <If when={props.tab() === "cards"}>
        <View class="flex-1 flex-col overflow-hidden p-3.5 gap-3">
          <View class="flex-row items-center justify-between">
            <Text class="text-[12.5px] font-semibold text-foreground">
              知识卡片 {cardsSlides().length > 0 ? `· ${cardIndex() + 1} / ${cardsSlides().length}` : ""}
            </Text>
            <SipButton
              label={
                cardsSlides().length > 0
                  ? activeBookTargetCount() !== loadedBookTargetCount()
                    ? activeBookTargetCount() !== null
                      ? `按 ${activeBookTargetCount()} 张重绘`
                      : "按不限重绘"
                    : "重绘"
                  : activeBookTargetCount() !== null
                    ? `生成 ${activeBookTargetCount()} 张卡片`
                    : "生成卡片"
              }
              loadingLabel="提炼中…"
              loading={() => cardsLoading()}
              icon={RefreshCw}
              size="xs"
              variant={
                cardsSlides().length === 0 || activeBookTargetCount() !== loadedBookTargetCount()
                  ? "primary"
                  : "ghost"
              }
              onPress={() => void handleGenerateBookCards(cardsSlides().length > 0)}
            />
          </View>
          <View class="gap-1.5">
            <View class="flex-row flex-wrap items-center gap-1">
              <Text class="text-[11px] text-muted-foreground mr-1">张数</Text>
              {CARD_COUNT_PRESETS.map((opt) => {
                const active = () =>
                  !bookCustomCountOpen() && activeBookTargetCount() === opt.value;
                return (
                  <View
                    testID={`book-card-count-${opt.id}`}
                    onPress={() => {
                      bookCustomCountOpen.set(false);
                      bookCountOverride.set(opt.value);
                    }}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "rounded-md bg-primary border border-transparent px-2 py-0.5 active:opacity-75"
                        : "rounded-md border border-border bg-card hover:bg-accent px-2 py-0.5 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[10.5px] font-medium text-primary-foreground"
                          : "text-[10.5px] text-muted-foreground"
                      }
                    >
                      {opt.label}
                    </Text>
                  </View>
                );
              })}
              <View
                testID="book-card-count-custom"
                onPress={() => {
                  const cur = activeBookTargetCount();
                  if (cur !== null) bookCustomCountInput.set(String(cur));
                  bookCustomCountOpen.set(true);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  isBookCustomCountActive()
                    ? "rounded-md bg-primary border border-transparent px-2 py-0.5 active:opacity-75"
                    : "rounded-md border border-border bg-card hover:bg-accent px-2 py-0.5 active:opacity-75"
                }
              >
                <Text
                  class={
                    isBookCustomCountActive()
                      ? "text-[10.5px] font-medium text-primary-foreground"
                      : "text-[10.5px] text-muted-foreground"
                  }
                >
                  {activeBookTargetCount() !== null &&
                  !isPresetCardCount(activeBookTargetCount())
                    ? `${activeBookTargetCount()} 张`
                    : "自定义"}
                </Text>
              </View>
            </View>
            <If when={isBookCustomCountActive()}>
              <View class="flex-row items-center gap-1.5">
                <View class="flex-1 rounded-lg border border-border bg-card px-2 py-1">
                  <Input
                    testID="book-card-count-input"
                    value={bookCustomCountInput()}
                    placeholder={`输入 ${CARD_COUNT_MIN}–${CARD_COUNT_MAX} 张`}
                    onChange={(e) => bookCustomCountInput.set(e.value)}
                    class="text-[11px] text-foreground"
                  />
                </View>
                <SipButton
                  label="确定"
                  size="xs"
                  variant="secondary"
                  onPress={() => {
                    const parsed = parseInt(bookCustomCountInput().trim(), 10);
                    const clamped = Number.isFinite(parsed)
                      ? normalizeCardTargetCount(parsed)
                      : null;
                    if (clamped === null) {
                      notify(`请输入 ${CARD_COUNT_MIN} 到 ${CARD_COUNT_MAX} 之间的整数`, "error");
                      return;
                    }
                    bookCustomCountInput.set(String(clamped));
                    bookCustomCountOpen.set(false);
                    bookCountOverride.set(clamped);
                  }}
                />
              </View>
            </If>
          </View>
          <If when={cardsSlides().length === 0 && !cardsLoading()}>
            <View class="rounded-xl border border-border bg-card p-4 gap-1.5">
              <Text class="text-[12.5px] font-medium text-foreground">提炼本书核心卡片</Text>
              <Text class="text-[12px] leading-[19px] text-muted-foreground">
                结合本书划线与当前章节，生成结构化精读卡片，可随时导出海报分享。
              </Text>
            </View>
          </If>
          <If when={cardsSlides().length > 0}>
            {() => {
              const slide = () => cardsSlides()[cardIndex()] ?? cardsSlides()[0];
              return (
                <View class="flex-1 flex-col gap-3">
                  <Scroll smoothWheel class="flex-1 rounded-2xl border border-[#E6E1D7] dark:border-[#2E2C28] bg-[#FAF8F2] dark:bg-[#1A1917]" contentStyle={{ padding: 18, gap: 10 }}>
                    <Text class="text-[10.5px] font-semibold text-sip-accent uppercase">
                      {slide().kicker || `《${props.book().title}》`}
                    </Text>
                    <Text class="text-[17px] font-bold leading-[24px] text-foreground">
                      {slide().title}
                    </Text>
                    <If when={Boolean(slide().subtitle)}>
                      <Text class="text-[12.5px] text-muted-foreground">{slide().subtitle}</Text>
                    </If>
                    <If when={Boolean(slide().body)}>
                      <Text class="text-[13px] leading-[21px] text-foreground">
                        {slide().body}
                      </Text>
                    </If>
                    <Each of={slide().bullets || []}>
                      {(b) => (
                        <View class="flex-row gap-2">
                          <Text class="text-[12px] text-sip-accent">•</Text>
                          <Text class="flex-1 text-[12.5px] leading-[19px] text-foreground">
                            {b()}
                          </Text>
                        </View>
                      )}
                    </Each>
                    <If when={Boolean(slide().quote)}>
                      <View class="rounded-xl bg-[#F0ECE2] dark:bg-[#23221F] p-3">
                        <Text class="text-[12.5px] leading-[19px] text-[#2B2822] dark:text-[#E5E0D6]">
                          “{slide().quote}”
                        </Text>
                      </View>
                    </If>
                  </Scroll>
                  <View class="flex-row items-center justify-between">
                    <SipButton
                      label="上一张"
                      variant="secondary"
                      disabled={() => cardIndex() <= 0}
                      onPress={() => cardIndex.update((i) => Math.max(0, i - 1))}
                    />
                    <SipButton
                      label="生成海报"
                      icon={ImageIcon}
                      variant="secondary"
                      onPress={() =>
                        openPosterForQuote({
                          quoteOrig: slide().quote || slide().title,
                          quoteZh: slide().body || slide().bullets.join("；"),
                          showTitle: props.book().author || "读书笔记",
                          episodeTitle: `《${props.book().title}》`,
                          timeLabel: cardsSource(),
                          shareUrl: "",
                        })
                      }
                    />
                    <SipButton
                      label="下一张"
                      variant="secondary"
                      disabled={() => cardIndex() >= cardsSlides().length - 1}
                      onPress={() => cardIndex.update((i) => Math.min(cardsSlides().length - 1, i + 1))}
                    />
                  </View>
                </View>
              );
            }}
          </If>
        </View>
      </If>

      {/* Custom Modal: Confirm Delete Chat */}
      <If when={Boolean(confirmDeleteChatId())}>
        <View class="absolute inset-0 bg-black/35 items-center justify-center p-4">
          <View class="w-full rounded-2xl border border-border bg-card p-4 gap-3 shadow-xl">
            <Text class="text-[14px] font-semibold text-foreground">
              删除这条阅读对话？
            </Text>
            <Text class="text-[12px] text-muted-foreground">删除后无法恢复。</Text>
            <View class="flex-row justify-end gap-2">
              <SipButton label="取消" variant="secondary" onPress={() => confirmDeleteChatId.set(null)} />
              <SipButton
                label="确认删除"
                variant="accent"
                onPress={async () => {
                  const id = confirmDeleteChatId();
                  confirmDeleteChatId.set(null);
                  if (!id) return;
                  await sipApi.deleteBookChat(id);
                  const remaining = props.chats().filter((c) => c.id !== id);
                  props.onChatsChanged(remaining);
                  if (activeSessionId() === id) selectedSessionId.set(remaining[0]?.id ?? "");
                }}
              />
            </View>
          </View>
        </View>
      </If>

      {/* Custom Modal: Manage Up to 20 Custom Quick Prompts */}
      <If when={promptManagerOpen()}>
        <View class="absolute inset-0 bg-black/40 items-center justify-center p-3">
          <View class="w-full max-h-[85%] rounded-2xl border border-border bg-card p-4 gap-3 shadow-2xl flex-col">
            <View class="flex-row items-center justify-between">
              <Text class="text-[14px] font-semibold text-foreground">
                自定义伴读提示词 ({editPrompts().length}/20)
              </Text>
              <View onPress={() => promptManagerOpen.set(false)} role="button" style={{ cursor: "pointer" }}>
                <Ico icon={X} size={14} class="text-muted-foreground" />
              </View>
            </View>
            <Scroll smoothWheel class="flex-1" contentStyle={{ gap: 8 }}>
              <Each of={editPrompts()}>
                {(item, idx) => (
                  <View class="rounded-xl border border-border p-2.5 gap-1.5">
                    <View class="flex-row items-center gap-2">
                      <View class="flex-1">
                        <Input
                          value={item().name}
                          onChange={(e) => {
                            const v = e.value;
                            editPrompts.update((arr) =>
                              arr.map((p, i) => (i === idx() ? { ...p, name: v } : p))
                            );
                          }}
                          placeholder="按钮名称"
                          class="h-7 rounded border border-border px-2 text-[12px] text-foreground"
                        />
                      </View>
                      <View
                        onPress={() =>
                          editPrompts.update((arr) => arr.filter((_, i) => i !== idx()))
                        }
                        role="button"
                        style={{ cursor: "pointer" }}
                        class="p-1"
                      >
                        <Ico icon={Trash2} size={12} class="text-[#B91C1C]" />
                      </View>
                    </View>
                    <Input
                      value={item().prompt}
                      onChange={(e) => {
                        const v = e.value;
                        editPrompts.update((arr) =>
                          arr.map((p, i) => (i === idx() ? { ...p, prompt: v } : p))
                        );
                      }}
                      placeholder="实际发送给 AI 的完整 Prompt"
                      class="min-h-[44px] rounded border border-border px-2 py-1 text-[11.5px] text-foreground"
                    />
                  </View>
                )}
              </Each>
            </Scroll>
            <View class="flex-row items-center justify-between pt-2 border-t border-border">
              <View class="flex-row gap-1.5">
                <SipButton
                  label="新增"
                  icon={Plus}
                  variant="secondary"
                  disabled={() => editPrompts().length >= 20}
                  onPress={() =>
                    editPrompts.update((arr) => [
                      ...arr,
                      { id: `custom-${Date.now()}`, name: "", prompt: "" },
                    ])
                  }
                />
                <SipButton
                  label="恢复默认"
                  icon={RotateCcw}
                  variant="secondary"
                  onPress={async () => {
                    await saveQuickPromptsList(null, true);
                    promptManagerOpen.set(false);
                  }}
                />
              </View>
              <SipButton
                label="保存"
                variant="primary"
                onPress={async () => {
                  await saveQuickPromptsList(editPrompts(), false);
                  promptManagerOpen.set(false);
                }}
              />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
