/**
 * [INPUT]: wantsDerivedImage 识别读图后创作。输入框用当前会话标识隔离听写。companionPrefs.articleTabs 决定文章伴读栏的可选标签。inspectorTab 接收快捷键与笔记跳转。ReadingProgress 提供页脚与右侧位置。导出 PDF 取当前中文与英文阅读字体。articleImages 依据阅读主题调整原文字色。activity 记录 A4 导出与文件位置。globalShortcuts 显示本机组合键。desktopFiles 提供本机路径或文件操作文案。exportPdfHtml 生成 A4 排版和导出提示。外链正文统一通过 applyHydratedArticle 回填，保留阅读器收藏状态。空划线列表直接复用正文。ArticleFlow 提供标题、阅读估时和相邻文章。navigation 按文章 ID 接收当前阅读偏移。Scroll 与正文上报布局。SipShell 提供专注状态及切换操作。workspaceLayout 提供正文最小宽度。videoSource 提供原文。useChatVideoGen 隔离单次联网与视频编辑。Popup 在根层显示菜单。SelectionBar 传递原始文章、上下文和选区起点。MarkdownNoteView 渲染多行 Markdown 批注。WordCard 提供选词与语境收藏。WalkView 提供漫步返回按钮。SipTooltip 提供自定义图标悬停提示。SIP_ACCENT 提供品牌橙。bilingual 分批翻译长文。articlePrefetch 按文章缓存成功译文，articleImages 提供文档内联图片归一化与全屏灯箱入口，AdaptiveMediaGrid 提供自适应自然比例画廊，SocialVideoPlayer 提供行内视频播放，HnReaderPane 提供 Hacker News 原文×速读×评论双核阅读。depends on nsh primitives (AudioPlayer, Clipboard, openUrl, Overlay), TextView/Input from "nsh/base", appStore, fonts, socialMeta (incl. formatDisplaySocialHandle), textHighlights, Icons, MediaCardDeckPanel, SipPixelFriend, ReadingType
 * [OUTPUT]: 问答仅在打开或切换内容时回到底部。从助理或扩展回看时，定位当前正文中的原句。文章伴读保存锁定来源和消息。追加笔记写入按文章串行。过期回执不改当前草稿。文章伴读栏采用极淡 `bg-sip-companion` 底色（与音视频、电子书伴读栏统一）并保持方案 A 纯文字轻胶囊标签与齐平右侧工具栏，支持 `articlePanelLeft` 左右互换与专注模式平滑动效。网页剪藏 / 本地 Markdown 外文文章通过 `format="markdown"` 接入逐段双语对照。AI 对话常驻，移除顶部 Q1/Q2/Q3 导航条，采用方案 A「提问顶置 + 屏外静默生成 + 悬浮回底胶囊」，支持微信式多选消息（提问/回答独立 checkbox、Shift 连选、右键菜单、`/笔记`、`Cmd+Shift+S`）合并/逐条/AI 提炼/追加本篇笔记并排除 AI 伴读笔记于正文孤立检测外。卡片和笔记独立显示。隐藏笔记时，明确跳转只临时打开本篇笔记。只在正文、解析方式或基准网址变化时重建文档。长文从进度回顶后可返回原处。正文宽度变化时保留阅读位置。专注模式为系统窗口控件保留空间。按实际正文宽度换行语言选项、调整页边距和限制伴读栏。按文章 ID 区分问答忙碌状态。防止重复保存和导出。用收藏夹保存文章，非中文文章、动态与引用分批显示译文。重试只补缺段（失败或空返回时就近展示行内重试/AI 设置/仅看原文恢复条，零静默吞错），支持微博截断长文与引用按需展开（`/social/weibo-hydrate`）、行内视频播放、外链抓全文与 Hacker News 双核精读，正文/外链/问答图片点击直达全局 MediaLightbox。 exports ArticleReader with Readwise-style header, custom toolbar tooltips, persistent in-article TextView highlights, anchored selection pill, and configurable article inspector
 * [POS]: 信息流或正文加载时先显示骨架。加载结束仍未选文时显示阅读提示。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { formatGlobalShortcutLabel, resolveReadingFocusShortcut } from "../utils/globalShortcuts";
import { desktopFiles } from "../utils/desktopFiles";
import { createReadingPosition, ReadingProgress } from "./ReadingProgress";
import { readingProgressMode } from "../store/readingProgress";
import { ArticleHeading, ArticleEnd } from "./ArticleFlow";
import { noteReadingPosition } from "../store/navigation";
import { sipButtonTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { Popup, popupAnchor } from "./Popup";
import {
  AudioPlayer,
  type Bounds,
  cleanup,
  Clipboard,
  computed,
  createMotion,
  Easing,
  effect,
  Image,
  type InputRef,
  keymap,
  openUrl,
  Overlay,
  Scroll,
  type ScrollRef,
  signal,
  Text,
  untracked,
  View,
  type ViewRef,
} from "nsh";
import { colorScheme } from "nsh";
import { Menu } from "nsh/desktop";
import { SelectionBar,selectionAction } from "./SelectionTools";
import { HighlightColorDotPicker, HighlightDeleteAction } from "./HighlightManageControls";
import { findOverlappingHighlight } from "../utils/highlightOverlap";
import { MarkdownNoteView } from "./MarkdownNoteView";
import { FirstTouchQuickBar } from "./FirstTouchShowcase";
import { TtsTransportBar } from "./TtsTransportBar";
import {
  ARTICLE_TTS_OWNER,
  articleSpeechActive,
  autoNextRewrite,
  playNextRewriteNow,
  readingArticle,
  setAutoNextRewrite,
  setInlineTtsHost,
  startArticleSpeech,
  stopArticleSpeech,
} from "../store/readAloud";
import { t } from "../utils/i18n";
import { resolveActiveTtsProfile } from "../utils/ttsCatalog";
import { sipTts } from "../utils/ttsController";
import {
  extractArticleSpeechSentences,
  getSavedTtsIndex,
  speechFingerprint,
  splitSpeechSentences,
  chunkingForEngine,
} from "../utils/ttsText";
import {articlePassage,prefs,tools,names,type Tool} from "../store/selection";
import { sentenceFor } from "./WordCard";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { Input, TextView, type TextViewRef } from "nsh/base";
import { passageRange } from "../utils/passageFocus";
import { exportPdfWithActivity, isExportingPdf, openActivityCenter } from "../store/activity";
import { pdfSavedMessage, pdfErrorMessage, buildArticlePdfHtml } from "../utils/exportPdfHtml";
import { sipApi } from "../api/client";
import type { AmbientConnection } from "../types";
import { xDeleteDialogTarget } from "../store/xBookmarks";
import { openBookReader } from "../store/bookStore";
import {
  activeArticle,
  activeChatModel,
  activeChatProviderId,
  allLabels,
  applyHydratedArticle,
  clipExternalLinkToFolder,
  finishAndAdvance,
  articleChat,
  articleChatBusyId,
  articleChatStream,
  articleError,
  articleLoading,
  streamLoading,
  articleReadAloudTick,
  articleVersion,
  askActiveArticle,
  clearActiveArticleChat,
  rewindActiveArticleChat,
  stopActiveArticleChat,
  companionPrefs,
  deleteHighlightById,
  escapeDismissTick,
  fulltextErrorById,
  fulltextLoadingArticleId,
  hasAiReady,
  articleSequence,
  highlights,
  hydrateArticleFulltext,
  INSPECTOR_DEFAULT_WIDTH,
  INSPECTOR_MIN_WIDTH,
  inspectorTab,
  inspectorVisible,
  inspectorWidth,
  notify,
  dismissToast,
  notifyFileSaved,
  openArticle,
  openImageLightbox,
  openPosterForQuote,
  openAiProviderSettings,
  openSettingsPage,
  findSubscribedChannelForPreview,
  previewSession,
  activeChannel,
  selectChannel,
  selectedArticleId,
  resetTypographyScope,
  requestDeleteArticle,
  returnFromPreview,
  articleDocNoteForEdit,
  saveArticleDocNote,
  saveArticleMeta,
  saveHighlight,
  saveIndividualChatNotes,
  updateHighlightNoteById,
  sidebarVisible,
  sipSettings,
  openArticleFromCommand,
  openAmbientArticle,
  openEpisodeFromCommand,
  openHighlightFromCommand,
  activeForYouReadingTarget,
  pendingArticleScrollRestore,
  pendingPassage,
  pendingChatFocus,
  pushReaderReturn,
  readerReturnStack,
  requestChatFocus,
  returnToPreviousArticle,
  type ReaderReturnEntry,
  subscribeSmart,
  tryPromptSocialLogin,
  toggleArticleBookmark,
  toggleArticleRead,
  translatedTitles,
  unifiedSettings,
  updateCompanionPrefs,
  updateSipTypography,
  vocabBook,
} from "../store/appStore";
import {
  resolveEnglishFontFamily,
  resolveEnglishFontSize,
  resolveFontFamily,
} from "../utils/fonts";
import {
  isWebArticleEligibleForFulltext,
  needsFulltextEnrichment,
  visibleArticleTextLength,
} from "../utils/articleFulltext";
import {
  getPrefetchedArticle,
  getPrefetchedBilingual,
  mergePrefetchedBilingual,
} from "../utils/articlePrefetch";
import { formatDuration, formatRelativeTime } from "../utils/format";
import {
  type BilingualMode,
  type BilingualSourceFormat,
  bilingualToggleTick,
  extractTranslatableBlocks,
  translateArticleBatches,
  isNonChineseText,
  isPredominantlyForeignArticle,
  stripMarkdownToPlain,
} from "../utils/bilingual";
import {
  extractHtmlImageUrls,
  formatDisplaySocialHandle,
  parseSocialMeta,
  platformBadgeMeta,
  prepareSocialArticleView,
  resolveSocialMediaUrl,
  stripHtmlImages,
} from "../utils/socialMeta";
import {
  openDocumentImageLightbox,
  openMarkdownImageLightbox,
  prepareDocumentImages,
} from "../utils/articleImages";
import { BilingualArticleBody } from "./BilingualArticleBody";
import { HnReaderPane } from "./HnReaderPane";
import { ReadingType } from "./ReadingType";
import { FontChipStrip } from "./FontPicker";
import { SocialAvatar } from "./SocialAvatar";
import { SIP_BACKDROP, SIP_LAYOUT } from "../utils/tokens";
import { READING_MIN } from "../utils/workspaceLayout";
import {
  applyDifficultWordsToDocument,
  knownWordsTick,
} from "../utils/difficultWords";
import {
  applyHighlightsWithReport,
  extractDocumentPlainText,
  HIGHLIGHT_PALETTE,
  parseHighlightColor,
  stripHighlightColorTag,
} from "../utils/textHighlights";
import { createHighlightAnchor } from "../utils/highlightAnchor";
import {
  filterExistingTags,
  hasExactTagMatch,
  isDocNoteHighlight,
  suggestArticleTags,
} from "../utils/tagSuggestions";
import { ARTICLE_PROMPTS, AiChatEmptyIntro, AiStreamCaret } from "./AiChatEmptyIntro";
import {
  AmbientRecallEndSection,
  AmbientRecallSection,
  ReaderReturnButton,
} from "./AmbientRecallCards";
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
  formatIndividualNotePayloads,
  formatMergedChatNote,
  formatSingleTurnPayload,
  isAiCompanionNoteHighlight,
  type AiSelectableTurn,
} from "../utils/aiChatNotes";
import { AiUserMessageBubble } from "./AiUserMessageBubble";
import { expandSlashQuickPrompt } from "../utils/quickPrompts";
import { classifyAiAssistantFailureTurn } from "../utils/aiErrorAction";
import { wantsDerivedImage } from "../utils/imageArtifacts";
import { useChatImageGen } from "../utils/useChatImageGen";
import { articleVideoSource } from "../utils/videoSource";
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
import { auxiliaryModelHealth } from "../utils/auxiliaryModelHealth";
import {
  ArrowLeftRight,
  ChevronRight,
  Bookmark,
  BookMarked,
  Check,
  CheckCircle2,
  ChevronUp,
  Circle,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  Feather,
  FileText,
  FolderOpen,
  FolderSync,
  Headphones,
  Highlighter,
  Ico,
  ImageIcon,
  Languages,
  Layers,
  Link2,
  Maximize2,
  MessageSquare,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  PenLine,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
  Subtitles,
  Tag,
  Trash2,
  BookOpen,
  Volume2,
  X,
} from "./Icons";
import { MediaCardDeckPanel } from "./MediaCardDeckPanel";
import { SocialVideoPlayer } from "./SocialVideoPlayer";
import { AdaptiveMediaGrid } from "./AdaptiveMediaGrid";
import { SipEmptyState } from "./SipEmptyState";
import { SipArticleSkeleton, SipLiveEq, SipSpinner, SipWorkingDot } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";
import { Splitter } from "./Splitter";
import { isFromWalk, WalkReturn } from "./WalkView";

const articleContextMenu = () => [
  { id: "openLink", label: "打开链接" },
  { id: "copyLink", label: "复制链接" },
  { id: "clipLink", label: "抓取" },
  ...tools.filter(id=>id!=="read"&&prefs[id].enabled()).map(id=>({id,label:t(`selection.${id}`)})),
];

export function ArticleReader(props: {
  hideSidebarToggle?: boolean;
  sidebarInline?: boolean;
  onToggleNavigation?: () => void;
  focused?: boolean;
  onToggleFocus?: () => void;
} = {}) {
  const navigationVisible = () => props.sidebarInline ?? sidebarVisible();
  const focusLabel = () => t(props.focused ? "command.leaveFocus" : "command.focusReading");
  const toggleNavigation = () => {
    if (props.onToggleNavigation) props.onToggleNavigation();
    else sidebarVisible.update(v => !v);
  };
  const inspectorLeft = () => companionPrefs().articlePanelLeft;
  const needsTrafficLightInset = () => Boolean(props.focused) || (isFromWalk() && !sidebarVisible());
  const inspectorHasTrafficLights = () =>
    needsTrafficLightInset() && inspectorVisible() && Boolean(activeArticle()) && inspectorLeft();
  effect(() => {
    const id = activeArticle()?.id;
    if (id) void hydrateSipUiStates("article", id);
  });
  const workspaceMotion = createMotion();
  let prevFocusedState = Boolean(props.focused);
  effect(() => {
    const nextFocused = Boolean(props.focused);
    if (nextFocused === prevFocusedState) return;
    prevFocusedState = nextFocused;
    if (nextFocused) {
      void workspaceMotion.play({
        keyframes: { opacity: [0.82, 1], scale: [0.988, 1] },
        duration: 230,
        easing: Easing.out(Easing.cubic),
      });
    } else {
      void workspaceMotion.play({
        keyframes: { opacity: [0.85, 1], scale: [1.006, 1] },
        duration: 190,
        easing: Easing.out(Easing.cubic),
      });
    }
  });
  function playSwapMotion() {
    void workspaceMotion.play({
      keyframes: { opacity: [0.76, 1] },
      duration: 180,
      easing: Easing.out(Easing.cubic),
    });
  }
  const workspaceWidth = signal(0);
  const readerWidth = signal(0);
  const maxInspector = computed(() => {
    const width = workspaceWidth();
    return width > 0 ? Math.max(INSPECTOR_MIN_WIDTH, Math.min(520, width - READING_MIN - 1)) : 520;
  });
  const fittedInspector = () => Math.min(maxInspector(), Math.max(INSPECTOR_MIN_WIDTH, inspectorWidth()));
  const narrow = () => readerWidth() > 0 && readerWidth() < 480;
  const typoOpenAnchor = popupAnchor();
  const typoOpen = signal(false);
  const moreOpenAnchor = popupAnchor();
  const moreOpen = signal(false);
  const inspectorAaOpenAnchor = popupAnchor();
  const inspectorAaOpen = signal(false);
  const cardsEnabled = () => companionPrefs().articleTabs.includes("cards");
  const notesEnabled = () => companionPrefs().articleTabs.includes("notes");
  const inspectorPage = computed(() => {
    const tab = inspectorTab();
    return tab === "cards" && !cardsEnabled() ? "ai" : tab;
  });
  // H、知识本和“打开原笔记”只临时打开本篇笔记。换篇、收栏或离开阅读器时结束。
  function leaveTemporaryNotes() {
    if (inspectorTab() === "notes" && !notesEnabled()) inspectorTab.set("ai");
  }
  effect(() => {
    if (inspectorVisible()) cleanup(() => untracked(leaveTemporaryNotes));
  });
  const noteComposerOpen = signal(false);
  const exportingPdf = computed(() => isExportingPdf(`article:${activeArticle()?.id}`));
  const exportingEpub = signal(false);
  const sendingEpubKindle = signal(false);
  const savingManualHighlight = signal(false);
  let articleScrollRef: ScrollRef | null = null;
  let currentArticleScrollY = 0;
  let lastArticleScrollMaxY = 0;
  let scrollRestoreTimer: ReturnType<typeof setTimeout> | null = null;
  function clearScrollRestoreTimer() {
    if (scrollRestoreTimer) {
      clearTimeout(scrollRestoreTimer);
      scrollRestoreTimer = null;
    }
  }
  function scheduleScrollRestore(targetId: string, targetY: number) {
    clearScrollRestoreTimer();
    currentArticleScrollY = targetY;
    scrollRestoreTimer = setTimeout(() => {
      scrollRestoreTimer = null;
      if (activeArticle()?.id === targetId && articleScrollRef) {
        articleScrollRef.scrollTo({ y: targetY, animated: false });
        currentArticleScrollY = targetY;
        const p = pendingArticleScrollRestore();
        if (p && p.articleId === targetId) {
          pendingArticleScrollRestore.set(null);
        }
      }
    }, 60);
  }
  cleanup(() => {
    clearScrollRestoreTimer();
  });
  const isThisArticleChatBusy = () => {
    const id = activeArticle()?.id;
    return Boolean(id && articleChatBusyId() === id);
  };
  const aiQuestion = signal("");
  const quoteInput = signal("");
  const noteInput = signal("");
  // Qiaomu-Reader / Apple Books anchored text-selection floating pill state
  const selectedText = signal("");
  let wordStart: number | undefined;
  const selectionAnchor = signal<Bounds | null>(null);
  const selectionNoteOpen = signal(false);
  const savingSelection = signal(false);
  const articleNoteSelection = createChatNoteSelectionState(articleNoteScope, buildArticleSelectableTurns);
  const articleDraftStore = createChatDraftStore();
  const articleChatQueue = createChatQueueState();
  const articleAttachedQuote = signal<string | null>(null);
  const articlePastedBlocks = signal<PastedTextBlock[]>([]);
  const articleComposerFocused = signal(false);
  const articleDismissedContinueKey = signal<string | null>(null);
  const articleAnswerSelection = signal<{ text: string; pageBounds: Bounds } | null>(null);
  const articleFindOpen = signal(false);
  const articleFindQuery = signal("");
  const articleFindIdx = signal(0);
  const highlightedArticleTurnIdx = signal<number | null>(null);
  let articleComposerInputRef: InputRef | null = null;
  let articleHighlightTimer: ReturnType<typeof setTimeout> | null = null;

  const articleFindMatches = computed(() =>
    findChatMatches(articleChat(), articleFindQuery())
  );
  const articleNavItems = computed(() =>
    articleChat()
      .map((t, i) => ({ turnIndex: i, role: t.role, label: t.content }))
      .filter((t) => t.role === "user")
      .map(({ turnIndex, label }) => ({ turnIndex, label }))
  );
  const articlePromptHistory = computed(() =>
    articleChat()
      .filter((t) => t.role === "user")
      .map((t) => t.content)
  );
  const articleContextUsage = computed(() => {
    const art = activeArticle();
    const sourceChars =
      (art?.contentHtml?.length || art?.summary?.length || 0);
    return estimateChatContextUsage({
      sourceChars,
      turns: articleChat(),
      modelName: activeChatModel(),
    });
  });
  const articleInterruptedBanner = computed(() => {
    if (isThisArticleChatBusy()) return null;
    const aid = activeArticle()?.id ?? "";
    if (!aid) return null;
    const scopeKey = `article:${aid}`;
    const recovery = getInterruptedRecovery(scopeKey);
    if (recovery && articleDismissedContinueKey() !== `${scopeKey}:rec`) {
      return { key: `${scopeKey}:rec`, label: "上次回答在退出前未完成", isRecovery: true };
    }
    const turns = articleChat();
    const last = turns[turns.length - 1];
    if (last && last.role === "assistant" && isInterruptedReply(last.content)) {
      const k = `${scopeKey}:stop:${turns.length}`;
      if (articleDismissedContinueKey() !== k) {
        return { key: k, label: "回答已停止，可一键接着写", isRecovery: false };
      }
    }
    return null;
  });

  function flashArticleTurn(idx: number) {
    highlightedArticleTurnIdx.set(idx);
    articleChatScroll.scrollToTurn(idx, true);
    if (articleHighlightTimer) clearTimeout(articleHighlightTimer);
    articleHighlightTimer = setTimeout(() => {
      highlightedArticleTurnIdx.set(null);
    }, 1200);
  }

  function stepArticleFind(delta: 1 | -1) {
    const matches = articleFindMatches();
    if (matches.length === 0) return;
    const next = (articleFindIdx() + delta + matches.length) % matches.length;
    articleFindIdx.set(next);
    const hit = matches[next];
    if (hit) flashArticleTurn(hit.turnIndex);
  }

  let prevFindQueryForArticle = "";
  effect(() => {
    const q = articleFindQuery();
    if (q === prevFindQueryForArticle) return;
    prevFindQueryForArticle = q;
    articleFindIdx.set(0);
    const first = untracked(() => articleFindMatches())[0];
    if (first) flashArticleTurn(first.turnIndex);
  });

  cleanup(() => {
    if (articleHighlightTimer) clearTimeout(articleHighlightTimer);
  });

  let lastDraftArticleId = "";
  effect(() => {
    const aid = activeArticle()?.id ?? "";
    if (aid === lastDraftArticleId) return;
    if (lastDraftArticleId) {
      articleDraftStore.set(lastDraftArticleId, untracked(() => aiQuestion()));
    }
    lastDraftArticleId = aid;
    aiQuestion.set(aid ? articleDraftStore.get(aid) : "");
    articleAttachedQuote.set(null);
    articlePastedBlocks.set([]);
    articleDismissedContinueKey.set(null);
    articleAnswerSelection.set(null);
    articleFindOpen.set(false);
    articleFindQuery.set("");
  });

  // Track unread newly arrived turns while reader is scrolled up browsing history.
  effect(() => {
    articleChatScroll.syncTurnCount(articleChat().length);
  });

  // Gentle composer focus when entering the AI chat tab so typing works immediately.
  let articleFocusTimer: ReturnType<typeof setTimeout> | null = null;
  let wasArticleAiTab = false;
  effect(() => {
    const isAi = inspectorPage() === "ai";
    if (isAi && !wasArticleAiTab && !untracked(() => articleNoteSelection.active() || articleFindOpen())) {
      if (articleFocusTimer) clearTimeout(articleFocusTimer);
      articleFocusTimer = setTimeout(() => {
        articleFocusTimer = null;
        if (inspectorPage() === "ai" && !articleNoteSelection.active() && !articleFindOpen()) {
          articleComposerInputRef?.focus();
        }
      }, 60);
    } else if (!isAi && articleFocusTimer) {
      clearTimeout(articleFocusTimer);
      articleFocusTimer = null;
    }
    wasArticleAiTab = isAi;
  });
  cleanup(() => {
    if (articleFocusTimer) clearTimeout(articleFocusTimer);
  });

  // Drain queued follow-up prompts automatically when the current reply finishes cleanly.
  let wasArticleBusyForQueue = false;
  effect(() => {
    const busy = isThisArticleChatBusy();
    const aid = activeArticle()?.id ?? "";
    if (wasArticleBusyForQueue && !busy && aid) {
      const next = articleChatQueue.dequeueNext();
      if (next) {
        const prompt = next.quote ? formatQuotedFollowUp(next.quote, next.text) : next.text;
        void submitAiQuestion(prompt);
      }
    }
    wasArticleBusyForQueue = busy;
  });
  const docNoteDraft = signal("");
  const docNoteEditing = signal(false);
  const docNoteSavedAt = signal<number>(0);
  const docNoteAutoState = signal<"idle" | "saving" | "saved">("idle");
  const savingDocNote = signal(false);
  const tagPickerOpen = signal(false);
  const tagPickerAnchor = popupAnchor();
  const tagQuery = signal("");
  const editingHighlightId = signal<string | null>(null);
  const editingHighlightDraft = signal("");
  const editingHighlightHeight = signal(84);
  const savingHighlightNoteId = signal<string | null>(null);
  let docNoteAutoTimer: ReturnType<typeof setTimeout> | null = null;
  let docNoteDirtyArticleId: string | null = null;
  let docNoteDirtyText = "";
  let docNoteScopeEpoch = 0;

  function clearDocNoteTimer() {
    if (docNoteAutoTimer) {
      clearTimeout(docNoteAutoTimer);
      docNoteAutoTimer = null;
    }
  }

  function scheduleDocNoteAutoSave(articleId: string, nextValue: string) {
    clearDocNoteTimer();
    docNoteDirtyArticleId = articleId;
    docNoteDirtyText = nextValue;
    docNoteAutoState.set("saving");
    docNoteAutoTimer = setTimeout(() => {
      docNoteAutoTimer = null;
      const targetId = docNoteDirtyArticleId;
      const payload = docNoteDirtyText.trim();
      if (!targetId) return;
      void saveArticleDocNote(targetId, payload).then((res) => {
        if (res && docNoteDirtyArticleId === targetId && docNoteDirtyText.trim() === payload) {
          docNoteDirtyArticleId = null;
          docNoteAutoState.set("saved");
          if (payload) docNoteSavedAt.set(Date.now());
        } else if (activeArticle()?.id === targetId) {
          docNoteAutoState.set("idle");
        }
      });
    }, 800);
  }

  async function toggleArticleTag(articleId: string, currentLabels: string[], rawTag: string) {
    const clean = rawTag.trim().replace(/^#/, "");
    if (!clean) return;
    const exists = currentLabels.some((t) => t.toLowerCase() === clean.toLowerCase());
    const next = exists
      ? currentLabels.filter((t) => t.toLowerCase() !== clean.toLowerCase())
      : Array.from(new Set([...currentLabels, clean]));
    await saveArticleMeta(articleId, { labels: next });
  }

  cleanup(() => {
    clearDocNoteTimer();
    if (docNoteDirtyArticleId) {
      const targetId = docNoteDirtyArticleId;
      const payload = docNoteDirtyText.trim();
      docNoteDirtyArticleId = null;
      void saveArticleDocNote(targetId, payload);
    }
  });
  const mediaBridgeBusy = signal(false);
  const previewSubBusy = signal(false);
  const bilingualMode = signal<BilingualMode>("bilingual");
  const bilingualMap = signal<Record<string, string>>({});
  const bilingualBusy = signal(false);
  const bilingualProgress = signal<{ done: number; total: number } | null>(null);
  const bilingualError = signal<string | null>(null);
  const quotedZhMap = signal<Record<string, string>>({});
  const expandedLinkUrl = signal<string | null>(null);
  const expandedLinkHtml = signal<string>("");
  const fetchingLinkUrl = signal<string | null>(null);
  const hydratingWeibo = signal(false);
  const weiboHydrateError = signal<string | null>(null);
  let bilingualJob: { id: string; html: string; quote: string; pending: Set<string> } | null = null;
  cleanup(() => { bilingualJob = null; });

  async function handleHydrateWeibo(retried = false) {
    const art = activeArticle();
    if (!art || hydratingWeibo()) return;
    const targetId = art.id;
    hydratingWeibo.set(true);
    weiboHydrateError.set(null);
    try {
      const res = await sipApi.hydrateWeiboArticle(targetId);
      applyHydratedArticle(res.article);
      if (activeArticle()?.id === targetId) {
        notify(res.expanded ? "已展开完整微博正文" : "当前已是完整内容");
      }
    } catch (e) {
      if (activeArticle()?.id !== targetId) return;
      const msg = String(e).replace(/^Error:\s*/i, "");
      weiboHydrateError.set(msg);
      if (
        await tryPromptSocialLogin(e, {
          url: art.link || "https://weibo.com/",
          label: art.sourceName || "微博长文",
          retried,
          onRetry: () => handleHydrateWeibo(true),
        })
      ) {
        return;
      }
      notify(`展开微博长文失败：${msg}`, "error");
    } finally {
      hydratingWeibo.set(false);
    }
  }

  async function openInMediaBridge(url: string) {
    if (!url || mediaBridgeBusy()) return;
    mediaBridgeBusy.set(true);
    try {
      await subscribeSmart(url, "media");
    } catch (e) {
      notify(`无法在音视频页打开：${String(e)}`, "error");
    } finally {
      mediaBridgeBusy.set(false);
    }
  }

  async function subscribeFromPreview(retried = false) {
    const sess = previewSession();
    if (!sess || !sess.url || previewSubBusy()) return;
    previewSubBusy.set(true);
    try {
      await subscribeSmart(sess.url, sess.kind === "social" ? "social" : "rss", undefined, true);
    } catch (e) {
      if (
        await tryPromptSocialLogin(e, {
          url: sess.url,
          label: sess.title || sess.url,
          retried,
          onRetry: () => subscribeFromPreview(true),
        })
      ) {
        return;
      }
      notify(`订阅失败：${String(e)}`, "error");
    } finally {
      previewSubBusy.set(false);
    }
  }
  const archivingOffline = signal(false);
  const enrichingXLink = signal(false);
  const offlineArchiveUrl = signal<string | null>(null);
  const ambientConnections = signal<AmbientConnection[]>([]);
  const ambientRefining = signal(false);
  const ambientEngine = signal<"cache" | "ai" | "local">("local");
  const ambientAiReady = signal(false);
  const openingAmbientKey = signal<string | null>(null);
  const expandedQuoteId = signal<string | null>(null);
  let pillHovered = false;
  let dismissTimer: ReturnType<typeof setTimeout> | null = null;

  const audioWantPlaying = signal(false);
  const audioBuffering = signal(false);
  const audioTime = signal(0);
  const audioDur = signal(0);
  const progress = createReadingPosition(y => {
    clearScrollRestoreTimer();
    currentArticleScrollY = y;
    articleScrollRef?.scrollTo({ y, animated:false });
  });
  const surface = () => companionPrefs().articlePaper === "paper"
    ? "bg-[#FBF8F1] dark:bg-[#141311]"
    : companionPrefs().articlePaper === "mist" ? "bg-muted" : "bg-background";
  const scrollToTop = () => {
    clearScrollRestoreTimer();
    articleScrollRef?.scrollTo({ y: 0, animated: false });
  };
  let viewportHeight = 0;
  let articleBox: Bounds | null = null;
  const laidOutHeight = (box: Bounds) => box.size.height + 2 * box.origin.y;
  function recordScroll(y: number, maxY: number) {
    currentArticleScrollY = y;
    noteReadingPosition(activeArticle()?.id ?? null, y);
    lastArticleScrollMaxY = Math.max(0, maxY);
    progress.record(y, lastArticleScrollMaxY);
  }

  function layoutArticle(id: string, next: Bounds) {
    if (id !== activeArticle()?.id || next.size.height <= 0) return;
    const prev = articleBox;
    articleBox = next;
    const contentHeight = laidOutHeight(next);
    progress.measure(contentHeight);
    if (viewportHeight > 0) progress.record(currentArticleScrollY, contentHeight - viewportHeight, false);
    if (!prev || prev.size.width === next.size.width || !articleScrollRef || !viewportHeight ||
        currentArticleScrollY <= 0 || articleLoading() || pendingArticleScrollRestore()?.articleId === id) return;
    // 以视口上方的正文为参照。忽略图片载入等只改变高度的事件。
    const anchor = Math.min(100, viewportHeight / 4);
    const ratio = (currentArticleScrollY - prev.origin.y + anchor) / prev.size.height;
    const atEnd = lastArticleScrollMaxY > 0 && currentArticleScrollY >= lastArticleScrollMaxY - 1;
    // Scroll 上下留白对称。重新排版后，已读到末尾的文章仍贴在底部。
    const maxY = Math.max(0, contentHeight - viewportHeight);
    const target = next.origin.y + ratio * next.size.height - anchor;
    const y = atEnd ? maxY : Math.max(0, Math.min(maxY, target));
    recordScroll(y, maxY);
    articleScrollRef.scrollTo({ y, animated: false });
  }
  // 文章朗读由全局会话持有：切换文章或离开阅读页后继续后台播放，读完随机续播下一篇大白话讲解。
  const ttsOpen = articleSpeechActive;
  const readingThis = () => readingArticle()?.id === activeArticle()?.id;
  const ttsLoading = computed(() => ttsOpen() && readingThis() && sipTts.state() === "loading");
  const ttsPlaying = computed(() => ttsOpen() && readingThis() && sipTts.state() === "playing");
  setInlineTtsHost(ARTICLE_TTS_OWNER, true);
  cleanup(() => setInlineTtsHost(ARTICLE_TTS_OWNER, false));
  let player: AudioPlayer | null = null;
  let loadedAudioUrl = "";
  let audioAnchorSec = 0;
  let audioReqId = 0;
  let readerMounted = true;
  let lastReadAloudTick = articleReadAloudTick();

  cleanup(() => {
    readerMounted = false;
    cancelDismissTimer();
    if (player) {
      try {
        player.pause();
        player.dispose();
      } catch {
        // ignore
      }
      player = null;
    }
  });
  let lastBilingualTick = bilingualToggleTick();
  let lastEscTick = escapeDismissTick();

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      typoOpen.set(false);
      moreOpen.set(false);
      inspectorAaOpen.set(false);
      if (selectedText()) dismissSelection();
    }
  });

  const audioLoadingState = computed(() => audioWantPlaying() && audioBuffering());
  const audioActuallyPlaying = computed(() => audioWantPlaying() && !audioBuffering());

  effect(() => {
    const tick = articleReadAloudTick();
    if (tick !== lastReadAloudTick) {
      lastReadAloudTick = tick;
      void toggleReadAloud();
    }
  });

  effect(() => {
    const tick = bilingualToggleTick();
    if (tick !== lastBilingualTick) {
      lastBilingualTick = tick;
      if (!isForeignBody()) return;
      bilingualMode.update((m) => (m === "bilingual" ? "zh" : m === "zh" ? "orig" : "bilingual"));
    }
  });

  function stopTts() {
    stopArticleSpeech();
  }

  let lastResetArticleId: string | null = null;
  effect(() => {
    const art = activeArticle();
    const nextId = art?.id ?? null;
    if (nextId === lastResetArticleId) return;
    if (lastResetArticleId) untracked(leaveTemporaryNotes);
    clearDocNoteTimer();
    if (docNoteDirtyArticleId && docNoteDirtyArticleId !== nextId) {
      const flushId = docNoteDirtyArticleId;
      const flushText = docNoteDirtyText.trim();
      docNoteDirtyArticleId = null;
      void saveArticleDocNote(flushId, flushText);
    }
    lastResetArticleId = nextId;
    articleBox = null;
    progress.reset();
    const pendingScroll = nextId ? pendingArticleScrollRestore() : null;
    if (pendingScroll && pendingScroll.articleId === nextId) {
      if (!articleLoading()) {
        scheduleScrollRestore(nextId, pendingScroll.y);
      }
    } else {
      clearScrollRestoreTimer();
      recordScroll(0, 0);
      articleScrollRef?.scrollTo({ y: 0, animated: false });
    }
    selectedText.set("");
    selectionAnchor.set(null);
    selectionNoteOpen.set(false);
    savingSelection.set(false);
    docNoteScopeEpoch += 1;
    docNoteDraft.set(art ? articleDocNoteForEdit(art) : "");
    docNoteEditing.set(false);
    savingDocNote.set(false);
    docNoteSavedAt.set(0);
    docNoteAutoState.set("idle");
    articleNoteSelection.exit();
    tagPickerOpen.set(false);
    tagQuery.set("");
    editingHighlightId.set(null);
    editingHighlightDraft.set("");
    savingHighlightNoteId.set(null);
    offlineArchiveUrl.set(null);
    ambientConnections.set([]);
    ambientRefining.set(false);
    ambientEngine.set("local");
    expandedQuoteId.set(null);
    if (bilingualJob?.id !== nextId) {
      bilingualJob = null;
      bilingualBusy.set(false);
      bilingualProgress.set(null);
    }
    bilingualMap.set(art?.id ? (getPrefetchedBilingual(art.id) ?? {}) : {});
    bilingualError.set(null);
    quotedZhMap.set({});
    expandedLinkUrl.set(null);
    expandedLinkHtml.set("");
    fetchingLinkUrl.set(null);
    hydratingWeibo.set(false);
    weiboHydrateError.set(null);
    const s = untracked(() => sipSettings());
    const defMode = s.bilingualDefaultMode ?? (s.autoBilingual === false ? "orig" : "bilingual");
    bilingualMode.set(defMode);
    if (art?.id) {
      const targetId = art.id;
      void sipApi
        .getArticleArchiveStatus(targetId)
        .then((st) => {
          if (activeArticle()?.id === targetId && st.archived && st.archiveUrl) {
            offlineArchiveUrl.set(st.archiveUrl);
          }
        })
        .catch(() => {});
    }
    const url = art?.audioUrl ?? "";
    if (url !== loadedAudioUrl) {
      if (player) {
        player.pause();
        player.dispose();
        player = null;
      }
      loadedAudioUrl = url;
      audioReqId++;
      audioWantPlaying.set(false);
      audioBuffering.set(false);
      audioTime.set(0);
      audioDur.set(0);
    }
  });

  // Re-query Ambient Recall both when opening an article and once its full text hydrates
  // (rewriteBody / translationMd / contentHtml). Instant path reads SQLite cache or fast local
  // multi-source recall; if uncached and AI is ready, schedules a 1.5s dwell-gated async refine.
  let ambientReqId = 0;
  let lastAmbientKey = "";
  let ambientDwellTimer: ReturnType<typeof setTimeout> | null = null;
  function clearAmbientDwellTimer() {
    if (ambientDwellTimer) {
      clearTimeout(ambientDwellTimer);
      ambientDwellTimer = null;
    }
  }
  cleanup(() => {
    clearAmbientDwellTimer();
  });

  function runAmbientRefine(id: string, reqId: number, force: boolean) {
    if (!id || activeArticle()?.id !== id) return;
    ambientRefining.set(true);
    void sipApi
      .refineAmbientConnections({ articleId: id, limit: 4, force })
      .then((res) => {
        if (reqId === ambientReqId && activeArticle()?.id === id) {
          ambientConnections.set(res.connections ?? []);
          if (res.engine) ambientEngine.set(res.engine);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (reqId === ambientReqId && activeArticle()?.id === id) {
          ambientRefining.set(false);
        }
      });
  }

  function refreshAmbientConnections() {
    const id = activeArticle()?.id ?? "";
    if (!id || ambientRefining()) return;
    clearAmbientDwellTimer();
    const reqId = ++ambientReqId;
    runAmbientRefine(id, reqId, true);
  }

  function dismissAmbientItem(conn: AmbientConnection) {
    const id = activeArticle()?.id ?? "";
    const tk = conn.targetKey ?? "";
    if (!id || !tk) return;
    ambientConnections.update((list) => list.filter((item) => item.targetKey !== tk));
    void sipApi.dismissAmbientConnection({ articleId: id, targetKey: tk }).catch(() => {});
  }

  effect(() => {
    const art = activeArticle();
    const id = art?.id ?? "";
    if (!id) {
      lastAmbientKey = "";
      ambientReqId++;
      clearAmbientDwellTimer();
      ambientConnections.set([]);
      ambientRefining.set(false);
      ambientEngine.set("local");
      return;
    }
    const hydrated = Boolean(
      art?.rewriteBody?.trim() ||
        art?.translationMd?.trim() ||
        (art?.contentHtml && art.contentHtml.length > 120),
    );
    const key = `${id}|${hydrated ? 1 : 0}`;
    if (key === lastAmbientKey) return;
    lastAmbientKey = key;
    clearAmbientDwellTimer();
    ambientRefining.set(false);
    const reqId = ++ambientReqId;
    void sipApi
      .getAmbientConnections({ articleId: id, limit: 4 })
      .then((res) => {
        if (reqId !== ambientReqId || activeArticle()?.id !== id) return;
        ambientConnections.set(res.connections ?? []);
        ambientEngine.set(res.engine ?? "local");
        const aiReady = Boolean(res.aiReady);
        ambientAiReady.set(aiReady);
        if (!res.cached && aiReady) {
          ambientDwellTimer = setTimeout(() => {
            ambientDwellTimer = null;
            if (reqId === ambientReqId && activeArticle()?.id === id) {
              runAmbientRefine(id, reqId, false);
            }
          }, 1500);
        }
      })
      .catch(() => {});
  });

  function startArticleReadAloud(opts: { selectionText?: string; fromStart?: boolean } = {}) {
    const art = activeArticle();
    if (!art) return;
    const prof = resolveActiveTtsProfile();
    let sentences: string[];
    let selectionOnly = false;
    let progressKey: string | undefined;
    let fingerprint: string | undefined;
    let startIdx = 0;

    if (opts.selectionText && opts.selectionText.trim()) {
      const { maxLength, clauses } = chunkingForEngine(prof.engine);
      sentences = splitSpeechSentences(opts.selectionText.trim(), { maxLength, clauses });
      selectionOnly = true;
    } else {
      const isRewrite = articleVersion() === "rewrite" && Boolean(art.rewriteBody);
      const isTranslation = articleVersion() === "translation" && Boolean(art.translationMd);
      const isHtml = !isRewrite && !isTranslation && !isSocialArticle() && Boolean(art.contentHtml);
      const raw = isRewrite
        ? art.rewriteBody!
        : isTranslation
          ? art.translationMd!
          : isSocialArticle()
            ? socialPrepared()?.plainBody || art.summary
            : art.contentHtml || art.summary;
      const title = isSocialArticle()
        ? socialPrepared()?.hasDistinctHeadline
          ? displayTitle()
          : ""
        : displayTitle();
      sentences = extractArticleSpeechSentences(raw || "", {
        isHtml,
        title,
        engine: prof.engine,
      });
      progressKey = `article:${art.id}:${articleVersion()}`;
      fingerprint = speechFingerprint(sentences.join("\n"));
      if (!opts.fromStart) {
        startIdx = getSavedTtsIndex(progressKey, fingerprint, sentences.length);
      }
    }

    if (!sentences.length) {
      notify("当前文章没有可朗读的文字内容");
      return;
    }

    startArticleSpeech({
      article: art,
      sentences,
      index: startIdx,
      profile: prof,
      progressKey,
      fingerprint,
      selectionOnly,
    });
  }

  function toggleReadAloud() {
    if (ttsOpen() && readingThis()) {
      stopTts();
      return;
    }
    const sel = selectedText().trim();
    if (sel) {
      dismissSelection();
      startArticleReadAloud({ selectionText: sel });
      return;
    }
    startArticleReadAloud();
  }

  function toggleInlineAudio(url: string) {
    if (!player) {
      player = new AudioPlayer(url);
      const owner = player;
      player.on("load", (l) => {
        if (owner !== player) return;
        if (Number.isFinite(l.duration) && l.duration > 0) audioDur.set(l.duration);
      });
      player.on("buffer", (b) => {
        if (owner !== player) return;
        if (!audioWantPlaying()) {
          audioBuffering.set(false);
          if (owner.state === "playing") owner.pause();
          return;
        }
        audioBuffering.set(b.buffering);
      });
      player.on("progress", (p) => {
        if (owner !== player) return;
        if (!audioWantPlaying()) {
          audioBuffering.set(false);
          if (owner.state === "playing") owner.pause();
          return;
        }
        const prev = audioTime();
        audioTime.set(p.currentTime);
        if (Number.isFinite(p.duration) && p.duration > 0) audioDur.set(p.duration);
        if (
          Math.abs(p.currentTime - audioAnchorSec) >= 0.04 ||
          p.currentTime > prev + 0.01 ||
          player?.state === "playing"
        ) {
          audioBuffering.set(false);
        }
      });
      player.on("end", () => {
        if (owner !== player) return;
        audioWantPlaying.set(false);
        audioBuffering.set(false);
      });
      player.on("error", (err) => {
        if (owner !== player) return;
        audioWantPlaying.set(false);
        audioBuffering.set(false);
        notify(`音频播放失败：${err.message ?? err.code}`, "error");
      });
    }
    if (audioWantPlaying()) {
      audioReqId++;
      player.pause();
      audioWantPlaying.set(false);
      audioBuffering.set(false);
    } else {
      const req = ++audioReqId;
      const target = player;
      audioAnchorSec = audioTime();
      audioWantPlaying.set(true);
      audioBuffering.set(true);
      void target
        .play()
        .then(() => {
          if (req !== audioReqId || !audioWantPlaying()) {
            if (target === player) target.pause();
            return;
          }
          if (target.state === "playing" && audioTime() > audioAnchorSec + 0.02) {
            audioBuffering.set(false);
          }
        })
        .catch(() => {
          if (req === audioReqId) {
            audioWantPlaying.set(false);
            audioBuffering.set(false);
          }
        });
    }
  }

  const displayTitle = computed(() => {
    const art = activeArticle();
    if (!art) return "";
    if (articleVersion() === "rewrite" && art.rewriteTitle) return art.rewriteTitle;
    return art.titleZh || translatedTitles()[art.id] || art.title;
  });

  // Progressive disclosure: only show version switcher when >= 2 real versions exist
  const hasMultipleVersions = computed(() => {
    const art = activeArticle();
    if (!art) return false;
    return Boolean(art.rewriteBody) || Boolean(art.translationMd);
  });

  const activeFontFamily = computed(() => resolveFontFamily(sipSettings().fontFamily));
  const activeEnglishFontFamily = computed(() =>
    resolveEnglishFontFamily(sipSettings().englishFontFamily, sipSettings().fontFamily)
  );

  const articleHighlights = computed(() => {
    const art = activeArticle();
    if (!art) return [];
    return highlights().filter((h) => h.sourceId === art.id && !isDocNoteHighlight(h));
  });

  const articleNoteCount = computed(
    () => articleHighlights().length + (activeArticle()?.docNote?.trim() ? 1 : 0)
  );

  const socialMeta = computed(() => parseSocialMeta(activeArticle()?.socialMetaJson));
  const isSocialArticle = computed(
    () => activeArticle()?.origin === "social" || Boolean(socialMeta())
  );
  const isHnArticle = computed(() => socialMeta()?.platform === "hn");
  const socialPrepared = computed(() => {
    const art = activeArticle();
    if (!art || !isSocialArticle()) return null;
    const resolvedTitle = art.titleZh || translatedTitles()[art.id] || art.title;
    return prepareSocialArticleView(art, socialMeta(), resolvedTitle);
  });

  const xBookmarkFallbackImages = computed(() => {
    const art = activeArticle();
    if (!art || art.origin !== "x_bookmark" || Boolean(socialMeta())) return [];
    const urls = extractHtmlImageUrls(art.contentHtml)
      .map((u) => resolveSocialMediaUrl(u, "image"))
      .filter(Boolean);
    if (urls.length > 0) return urls;
    if (art.image && !art.image.includes("profile_images/")) {
      const resolved = resolveSocialMediaUrl(art.image, "image");
      return resolved ? [resolved] : [];
    }
    return [];
  });

  const rawOriginalHtml = computed(() => {
    const art = activeArticle();
    if (!art) return "";
    if (isHnArticle()) {
      return art.contentHtml || "";
    }
    if (isSocialArticle() && socialPrepared()) {
      return socialPrepared()!.bodyForTextView;
    }
    const raw =
      art.contentHtml ||
      `<p>${art.summary || "暂无正文内容，可在右上角「⋯」打开原文。"}</p>`;
    return art.origin === "x_bookmark" ? stripHtmlImages(raw) : raw;
  });

  const rawBodyFormat = computed<BilingualSourceFormat>(() =>
    activeArticle()?.origin === "obsidian" ? "markdown" : "html"
  );

  const isForeignBody = computed(() => {
    const art = activeArticle();
    if (!art) return false;
    if (articleVersion() !== "original") return false;
    if (art.translationMd) return false;
    const raw = rawOriginalHtml();
    const fmt = rawBodyFormat();
    const qText = socialMeta()?.quoted?.text ?? "";
    const hasForeignQuote = qText.length >= 8 && isNonChineseText(qText);
    if (!isPredominantlyForeignArticle(raw, art.title, fmt)) {
      return hasForeignQuote;
    }
    const { translatableTexts } = extractTranslatableBlocks(raw, fmt);
    return translatableTexts.length > 0 || hasForeignQuote;
  });

  function runBilingualTranslation(action: "auto" | "refresh" | "retry") {
    const art = activeArticle();
    if (!art || !isForeignBody()) return;
    const rawHtml = rawOriginalHtml();
    const fmt = rawBodyFormat();
    const qText = socialMeta()?.quoted?.text?.trim() ?? "";
    const previous = bilingualJob;
    const sameBody = previous?.id === art.id && previous.html === rawHtml && previous.quote === qText;
    // 切换双语和译文视图时，沿用同一任务。重试只发未完成的段落。
    if (action === "auto" && sameBody) return;
    const force = action !== "auto";
    // 切文时界面信号仍可指向上篇，按文章 ID 读取已完成的译文。
    const existing = force ? {} : (getPrefetchedBilingual(art.id) ?? {});
    const needQuote = qText.length >= 4 && isNonChineseText(qText);
    const allTexts = extractTranslatableBlocks(rawHtml, fmt).translatableTexts;
    const allTargets = new Set(allTexts);
    if (needQuote) allTargets.add(qText);
    const pending = action === "retry" && sameBody
      ? new Set(previous.pending)
      : new Set(allTexts.filter((t) => !existing[t]));
    if (needQuote && action !== "retry") {
      if (existing[qText]) quotedZhMap.update((prev) => ({ ...prev, [qText]: existing[qText] }));
      else pending.add(qText);
    }
    const alreadyTranslatedCount = Math.max(0, allTargets.size - pending.size);
    const job = { id: art.id, html: rawHtml, quote: qText, pending };
    bilingualJob = job;
    const targetId = art.id;
    const missing = [...pending];
    if (!missing.length) {
      bilingualBusy.set(false);
      bilingualProgress.set(null);
      bilingualError.set(null);
      return;
    }
    bilingualBusy.set(true);
    bilingualProgress.set({ done: alreadyTranslatedCount, total: allTargets.size });
    bilingualError.set(null);
    const isCurrent = () => bilingualJob === job && activeArticle()?.id === targetId
      && bilingualMode() !== "orig" && isForeignBody();
    const options = { force, title: displayTitle(), author: socialMeta()?.author || art.sourceName };
    void translateArticleBatches(
      missing,
      (batch) => sipApi.translateBilingualParagraphs(batch, options),
      isCurrent,
      (nextMap) => {
        for (const text of Object.keys(nextMap)) pending.delete(text);
        bilingualProgress.set({ done: Math.max(0, allTargets.size - pending.size), total: allTargets.size });
        mergePrefetchedBilingual(targetId, nextMap);
        bilingualMap.update((prev) => ({ ...prev, ...nextMap }));
        if (needQuote && nextMap[qText]) {
          quotedZhMap.update((prev) => ({ ...prev, [qText]: nextMap[qText] }));
        }
      },
    )
      .then((translatedCount) => {
        if (!isCurrent()) return;
        const remainingCount = Math.max(0, missing.length - translatedCount);
        const totalTranslated = alreadyTranslatedCount + translatedCount;
        if (remainingCount === 0) {
          auxiliaryModelHealth.reportSuccess("bilingualArticle");
          bilingualError.set(null);
          if (force) {
            notify("已更新全文双语对照");
          }
        } else if (totalTranslated === 0) {
          const msg = "未能获取双语译文，请检查网络代理或 AI 模型配置";
          auxiliaryModelHealth.reportFailure("bilingualArticle", msg);
          bilingualError.set(msg);
          if (force) {
            notify(msg, "error", {
              label: "AI 设置",
              onPress: () => openSettingsPage("ai"),
            });
          }
        } else {
          const msg = `有 ${remainingCount} 段未获得译文，请重试`;
          bilingualError.set(msg);
          if (force && translatedCount === 0) {
            notify(msg, "error");
          }
        }
      })
      .catch((err) => {
        if (!isCurrent()) return;
        const msg = String(err).replace(/^Error:\s*/i, "") || "双语翻译请求失败";
        auxiliaryModelHealth.reportFailure("bilingualArticle", msg);
        bilingualError.set(msg);
        if (force) {
          notify(`重新翻译失败：${msg}`, "error", {
            label: "AI 设置",
            onPress: () => openSettingsPage("ai"),
          });
        }
      })
      .finally(() => {
        if (bilingualJob === job) {
          bilingualBusy.set(false);
          bilingualProgress.set(null);
        }
      });
  }

  let lastScrollVersion = articleVersion();
  effect(() => {
    const v = articleVersion();
    if (v !== lastScrollVersion) {
      lastScrollVersion = v;
      articleBox = null;
      progress.reset();
      const curId = activeArticle()?.id;
      const pending = pendingArticleScrollRestore();
      if (pending && curId && pending.articleId === curId) {
        return;
      }
      recordScroll(0, 0);
      articleScrollRef?.scrollTo({ y: 0, animated: false });
    }
  });

  effect(() => {
    const loading = articleLoading();
    const curId = activeArticle()?.id;
    const pending = pendingArticleScrollRestore();
    if (!loading && curId && pending && pending.articleId === curId) {
      scheduleScrollRestore(curId, pending.y);
    }
  });

  effect(() => {
    const art = activeArticle();
    if (!art) return;
    const mode = bilingualMode();
    void rawOriginalHtml();
    if (mode === "orig" || !isForeignBody()) {
      bilingualJob = null;
      bilingualBusy.set(false);
      bilingualProgress.set(null);
      return;
    }
    untracked(() => runBilingualTranslation("auto"));
  });

  // == 只复用当前文章的正文。收藏、已读和侧栏变化不重新解析。 ==
  let lastDoc: {
    id: string; link: string; body: string; html: boolean;
    parsed: ReturnType<typeof TextView.parseHtml>;
  } | null = null;
  const parsedArticle = computed(() => {
    const art = activeArticle();
    if (!art) { lastDoc = null; return null; }
    const ver = articleVersion();
    const rewrite = ver === "rewrite" && art.rewriteBody;
    const translation = ver === "translation" && art.translationMd;
    const social = !rewrite && !translation && !isHnArticle() && isSocialArticle() ? socialPrepared() : null;
    const body = rewrite || translation || (social ? social.bodyForTextView : rawOriginalHtml());
    const html = !rewrite && (Boolean(translation || social) || isHnArticle() || art.origin !== "obsidian")
      && /<[a-z][\s\S]*>/i.test(body);
    const link = art.link || "";
    if (lastDoc && lastDoc.id === art.id && lastDoc.link === link && lastDoc.body === body && lastDoc.html === html) {
      return lastDoc;
    }
    const parsed = html ? TextView.parseHtml(body) : TextView.parse(body);
    lastDoc = { id:art.id, link, body, html, parsed };
    return lastDoc;
  });

  // 换肤只重算显示层。解析结果、原始 HTML 和划线锚点保持不变。
  const preparedArticleDoc = computed(() => {
    const article = parsedArticle();
    return article && prepareDocumentImages(article.parsed, {
      baseUrl: article.link, colors: activeThemePalette(),
    });
  });

  // Offline difficult-word & vocab-book recall scanner (zero-latency local SQLite dict)
  const scannedWords = signal<import("../types").ScannedWordItem[]>([]);
  let scanWordsTicket = 0;

  effect(() => {
    const art = activeArticle();
    const level = sipSettings().englishLevel ?? "off";
    const _tick = knownWordsTick();
    const _vocab = vocabBook()?.words?.length ?? 0;
    const html = rawOriginalHtml();
    const fmt = rawBodyFormat();
    if (!art || level === "off" || !html || !isPredominantlyForeignArticle(html, art.title, fmt)) {
      scannedWords.set([]);
      return;
    }
    const plain = fmt === "markdown"
      ? stripMarkdownToPlain(html)
      : html
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
    if (!plain) {
      scannedWords.set([]);
      return;
    }
    const ticket = ++scanWordsTicket;
    void sipApi
      .scanDifficultWords(plain.slice(0, 60_000), level)
      .then((res) => {
        if (ticket === scanWordsTicket) {
          scannedWords.set(res.words ?? []);
        }
      })
      .catch(() => {
        if (ticket === scanWordsTicket) scannedWords.set([]);
      });
  });

  // Reactive TextViewDocument with 4-level anchored colored highlights + orphaned tracking + offline difficult words
  const highlightRenderState = computed(() => {
    const prepared = preparedArticleDoc();
    if (!prepared) return null;
    const items = articleHighlights().filter((h) => !isAiCompanionNoteHighlight(h));
    if (!items.length) return { doc:prepared.doc, orphanedIds:new Set<string>() };
    return applyHighlightsWithReport(prepared.doc, items, colorScheme());
  });

  const orphanedHighlightIds = computed(
    () => highlightRenderState()?.orphanedIds ?? new Set<string>()
  );

  const highlightedDoc = computed(() => {
    const state = highlightRenderState();
    if (!state) return null;
    const dw = scannedWords();
    return dw.length > 0 ? applyDifficultWordsToDocument(state.doc, dw, colorScheme()) : state.doc;
  });

  // 临时查看原文，不改全局双语偏好。等 TextView 挂载后让原句落在视口中央。
  let passageRef: TextViewRef | null = null;
  const passageMatch = signal<{ articleId: string; start: number; end: number } | null>(null);
  effect(() => {
    const target = pendingPassage();
    const id = activeArticle()?.id;
    if (!target || target.articleId !== id || articleLoading()) return;
    clearScrollRestoreTimer();
    if (articleVersion() !== "original") articleVersion.set("original");
    if (bilingualMode() !== "orig") bilingualMode.set("orig");
    const doc = highlightedDoc();
    if (!doc) return;
    const timer = setTimeout(() => {
      if (activeArticle()?.id !== id || pendingPassage() !== target) return;
      const range = passageRange(TextView.plainText(doc), target);
      pendingPassage.set(null);
      if (range && passageRef) {
        passageMatch.set({ articleId: target.articleId, ...range });
        passageRef.revealRange(range);
      } else {
        notify(t("assistant.passageMoved"));
      }
    }, 35);
    cleanup(() => clearTimeout(timer));
  });
  effect(() => {
    const match = passageMatch();
    if (!match) return;
    if (match.articleId !== activeArticle()?.id || articleVersion() !== "original") {
      passageMatch.set(null);
      return;
    }
    const timer = setTimeout(() => passageMatch.set(null), 3500);
    cleanup(() => clearTimeout(timer));
  });

  function copyCurrentMarkdown() {
    const art = activeArticle();
    if (!art) return;
    const body =
      articleVersion() === "rewrite" && art.rewriteBody
        ? art.rewriteBody
        : articleVersion() === "translation" && art.translationMd
          ? art.translationMd
          : art.contentHtml || art.summary;
    const text = `# ${displayTitle()}\n\n来源：${art.sourceName}\n原文：${art.link}\n\n${body}`;
    void Clipboard.write({ text });
    notify("已复制文章 Markdown 到剪贴板");
  }

  const aiChatMode = signal<AiComposerMode>("ask");
  const articleChatScroll = createChatAutoScroll({
    isStreaming: () => isThisArticleChatBusy() || articleImageGen.busy() || articleVideoGen.busy(),
  });
  cleanup(() => {
    articleChatScroll.dispose();
  });
  const latestArticleUserIdx = computed(() => {
    const list = articleChat();
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.role === "user") return i;
    }
    return -1;
  });

  function buildArticleSelectableTurns(): AiSelectableTurn[] {
    return articleChat().map((t, i) => ({
      index: i,
      role: t.role,
      content: t.content,
      model: t.model ?? null,
    }));
  }

  function articleSourceKind(art: { origin?: string | null }): "obsidian" | "article" {
    return art.origin === "obsidian" ? "obsidian" : "article";
  }

  function articleNoteScope() {
    return activeArticle()?.id ?? "";
  }


  async function saveArticleSingleTurn(idx: number, mode: "pair" | "answer_only") {
    const scope = articleNoteScope();
    const art = activeArticle();
    if (!art) return;
    const turns = buildArticleSelectableTurns();
    const cur = turns[idx];
    if (!cur) return;
    if (cur.role === "user") {
      const cleaned = cleanAiTurnContent(cur);
      const created = await saveHighlight(
        {
          sourceKind: articleSourceKind(art),
          sourceId: art.id,
          sourceTitle: displayTitle(),
          sourceAuthor: art.sourceName || "文章",
          sourceUrl: art.link || "",
          quoteOrig: cleaned.slice(0, 90),
          quoteZh: "",
          note: cleaned,
          color: "sky",
          timeLabel: AI_NOTE_TAG,
        },
        "已存为笔记"
      );
      if (created) articleNoteSelection.markSaved(scope, [cur]);
      return;
    }
    const prevUser = idx > 0 && turns[idx - 1]?.role === "user" ? turns[idx - 1] : null;
    const payload = formatSingleTurnPayload(cur, prevUser, displayTitle(), mode);
    const created = await saveHighlight(
      {
        sourceKind: articleSourceKind(art),
        sourceId: art.id,
        sourceTitle: displayTitle(),
        sourceAuthor: art.sourceName || "文章",
        sourceUrl: art.link || "",
        quoteOrig: payload.quoteOrig,
        quoteZh: "",
        note: payload.noteMarkdown,
        color: "sky",
        timeLabel: AI_NOTE_TAG,
      },
      mode === "answer_only" ? "已存回答为笔记" : "已存本轮问答为笔记"
    );
    if (created) articleNoteSelection.markSaved(scope, [cur]);
  }

  async function saveArticleTurnsMerged() {
    const art = activeArticle();
    if (!art) return;
    const title = displayTitle();
    await articleNoteSelection.save("merge", async (selected) => {
      const merged = formatMergedChatNote(selected, title);
      if (!merged.noteMarkdown) {
        notify("所选消息没有可保存的正文", "error");
        return [];
      }
      const created = await saveHighlight(
        {
          sourceKind: articleSourceKind(art),
          sourceId: art.id,
          sourceTitle: title,
          sourceAuthor: art.sourceName || "文章",
          sourceUrl: art.link || "",
          quoteOrig: merged.quoteOrig,
          quoteZh: "",
          note: merged.noteMarkdown,
          color: "sky",
          timeLabel: merged.countLabel,
        },
        `已合并 ${selected.length} 条对话存为笔记`
      );
      return created ? selected : [];
    });
  }

  async function saveArticleTurnsRefined() {
    const art = activeArticle();
    if (!art) return;
    const title = displayTitle();
    await articleNoteSelection.save("refine", async (selected) => {
      try {
        const refined = await sipApi.refineChatNote({
          sourceTitle: title,
          kindLabel: "文章",
          messages: selected.map((t) => ({ role: t.role, content: t.content })),
          providerId: activeChatProviderId() || undefined,
          model: activeChatModel() || undefined,
        });
        const created = await saveHighlight(
          {
            sourceKind: articleSourceKind(art),
            sourceId: art.id,
            sourceTitle: title,
            sourceAuthor: art.sourceName || "文章",
            sourceUrl: art.link || "",
            quoteOrig: refined.title,
            quoteZh: "",
            note: refined.markdown,
            color: "sky",
            timeLabel: `${AI_NOTE_TAG} · AI 提炼`,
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

  async function saveArticleTurnsEach() {
    const art = activeArticle();
    if (!art) return;
    const title = displayTitle();
    await articleNoteSelection.save("each", async (selected) => {
      const payloads = formatIndividualNotePayloads(selected, title).map((p) => {
        return {
          turn: p.turn,
          highlight: {
            sourceKind: articleSourceKind(art),
            sourceId: art.id,
            sourceTitle: title,
            sourceAuthor: art.sourceName || "文章",
            sourceUrl: art.link || "",
            quoteOrig: p.quoteOrig,
            quoteZh: "",
            note: p.noteMarkdown,
            color: "sky",
            timeLabel: AI_NOTE_TAG,
          },
        };
      });
      return saveIndividualChatNotes(selected.length, payloads);
    });
  }

  async function appendArticleTurnsToDocNote(overrideTurns?: AiSelectableTurn[]) {
    const art = activeArticle();
    if (!art) return;
    const title = displayTitle();
    const scopeEpoch = docNoteScopeEpoch;
    await articleNoteSelection.save("append", async (selected) => {
      const merged = formatMergedChatNote(selected, title);
      if (!merged.noteMarkdown) {
        notify("所选消息没有可保存的正文", "error");
        return [];
      }

      const dirty = docNoteDirtyArticleId === art.id;
      const before = dirty ? docNoteDirtyText.trim() : articleDocNoteForEdit(art).trim();
      if (dirty) {
        clearDocNoteTimer();
        docNoteDirtyArticleId = null;
        // 独立保存已有草稿，追加失败时仍可恢复用户编辑。
        void saveArticleDocNote(art.id, before);
      }
      const next = before ? `${before}\n\n---\n\n${merged.noteMarkdown}` : merged.noteMarkdown;
      docNoteDraft.set(next);
      const saved = await saveArticleDocNote(art.id, next);
      if (docNoteScopeEpoch === scopeEpoch && activeArticle()?.id === art.id && docNoteDraft() === next) {
        if (saved) {
          docNoteSavedAt.set(Date.now());
          docNoteAutoState.set("saved");
        } else {
          docNoteDraft.set(before);
          docNoteAutoState.set("idle");
        }
      }
      if (!saved) return [];
      notify(`已追加到「${title}」的笔记`);
      return selected;
    }, overrideTurns);
  }

  effect(articleNoteSelection.validate);

  let lastEscArticleMs = escapeDismissTick();
  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscArticleMs) {
      lastEscArticleMs = t;
      if (articleFindOpen()) {
        articleFindOpen.set(false);
      } else if (articleAnswerSelection()) {
        articleAnswerSelection.set(null);
      } else if (articleNoteSelection.active() && !articleNoteSelection.savingMode()) {
        articleNoteSelection.exit();
      }
    }
  });

  effect(() => {
    const canBind = inspectorVisible() && inspectorPage() === "ai";
    if (!canBind) return;
    return keymap.bind(
      {
        "mod+shift+s": () => {
          if (articleChat().length === 0 || articleNoteSelection.active()) return;
          articleNoteSelection.enter(articleChat().map((_, i) => i));
        },
        "mod+shift+f": () => {
          if (articleChat().length === 0) return;
          articleFindOpen.set(true);
        },
        "alt+pageup": () => articleChatScroll.scrollBy(-360, false),
        "alt+pagedown": () => articleChatScroll.scrollBy(360, false),
        "alt+home": () => articleChatScroll.scrollToTop(true),
        "alt+end": () => articleChatScroll.jumpToBottom(true),
      },
      { when: "always" }
    );
  });

  effect(() => {
    const visible = inspectorVisible() && inspectorPage() === "ai";
    const aid = activeArticle()?.id ?? "";
    if (!visible || !aid) return;
    articleChatScroll.syncScope(`article:${aid}`);
  });

  let prevArticleIdForChat = "";
  let prevArticleTurnCount = 0;
  effect(() => {
    const visible = inspectorVisible() && inspectorPage() === "ai";
    const aid = activeArticle()?.id ?? "";
    const list = articleChat();
    const count = list.length;
    if (!visible) {
      prevArticleIdForChat = aid;
      prevArticleTurnCount = count;
      return;
    }
    if (aid === prevArticleIdForChat && count > prevArticleTurnCount && list[count - 1]?.role === "user") {
      articleChatScroll.anchorNewTurn();
    }
    prevArticleIdForChat = aid;
    prevArticleTurnCount = count;
  });
  const aiDrawingTurnIdx = signal<number | null>(null);
  const articleImageGen = useChatImageGen(() => `article:${activeArticle()?.id ?? ""}`);
  const articleVideoGen = useChatVideoGen(() => `article:${activeArticle()?.id ?? ""}`);

  effect(() => {
    const aid = activeArticle()?.id;
    const focus = pendingChatFocus();
    if (!aid || !focus) return;
    if (focus === `article:${aid}`) {
      inspectorVisible.set(true);
      inspectorTab.set("ai");
      pendingChatFocus.set(null);
    }
  });

  function appendPersistedArticleTurn(
    originArticleId: string,
    turn: { role: "user" | "assistant"; content: string; model?: string; createdAt?: number }
  ) {
    const createdAt = turn.createdAt ?? Date.now();
    const fullTurn = { ...turn, createdAt };
    if (activeArticle()?.id === originArticleId) {
      articleChat.update((list) => [...list, fullTurn]);
    }
    if (originArticleId) {
      void sipApi
        .appendChatTurns({
          targetKey: `article:${originArticleId}`,
          turns: [fullTurn],
        })
        .catch(() => {});
    }
  }

  async function runArticleVideoGen(
    promptText: string,
    displayUserLabel?: string,
    action?: VideoAction
  ) {
    const cleanPrompt = promptText.trim() || `请将《${displayTitle()}》做成一条通俗有洞见的知识讲解短视频`;
    if (articleVideoGen.busy()) return;
    const art = activeArticle();
    if (!art) return;
    const originArticleId = art.id;
    const targetKey = `article:${originArticleId}`;
    appendPersistedArticleTurn(originArticleId, {
      role: "user",
      content: displayUserLabel || `/视频 ${cleanPrompt}`,
    });
    const images: Array<{ url: string; caption?: string }> = [];
    if (art.image) images.push({ url: art.image, caption: displayTitle() });
    const socialBody = isSocialArticle() ? socialPrepared()?.plainBody : undefined;
    await articleVideoGen.start({
      targetKey,
      prompt: cleanPrompt,
      title: displayTitle(),
      source: async () => {
        // 复用阅读页已经发出的全文请求，避免把刚打开时的占位摘要当作正文。
        const until = Date.now() + 5000;
        while (fulltextLoadingArticleId() === originArticleId && Date.now() < until) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const current = activeArticle();
        const latest = current?.id === originArticleId ? current : getPrefetchedArticle(originArticleId)?.article;
        return articleVideoSource(latest ?? art, socialBody);
      },
      contentKind: "article",
      images,
      action,
      onOpen: () => {
        if (originArticleId) requestChatFocus(`article:${originArticleId}`);
        inspectorVisible.set(true);
        inspectorTab.set("ai");
        if (originArticleId && activeArticle()?.id !== originArticleId) {
          void openArticleFromCommand(originArticleId);
        }
      },
      onSuccess: (markdown, modelLabel) => {
        appendPersistedArticleTurn(originArticleId, {
          role: "assistant",
          content: markdown,
          model: modelLabel,
        });
      },
      onError: (errMd) => {
        appendPersistedArticleTurn(originArticleId, {
          role: "assistant",
          content: errMd,
          model: "VideoGen",
        });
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

  async function runArticleImageGen(
    promptText: string,
    displayUserLabel?: string,
    turnIdx?: number,
    overrideRatio?: ImageAspectRatio,
    rawPrompt?: string,
    overrideStyle?: InfographicStyleId,
    opts?: { isInfographic?: boolean; isDrawMode?: boolean; persistRatio?: boolean; visualBrief?: boolean }
  ) {
    if (!promptText.trim() || articleImageGen.busy()) return;
    if (overrideRatio && opts?.persistRatio !== false) articleImageGen.setRatio(overrideRatio);
    const art = activeArticle();
    const originArticleId = art?.id ?? "";
    const targetKey = `article:${originArticleId}`;
    if (turnIdx !== undefined) aiDrawingTurnIdx.set(turnIdx);
    if (!opts?.visualBrief) {
      appendPersistedArticleTurn(originArticleId, {
        role: "user",
        content: displayUserLabel || `/画图 ${promptText}`,
      });
    }
    articleChatScroll.jumpToBottom(true);
    setTimeout(() => articleChatScroll.jumpToBottom(true), 80);
    try {
      await articleImageGen.start({
        targetKey,
        prompt: promptText,
        rawPrompt: rawPrompt || promptText,
        title: displayTitle() || art?.title || "",
        body: art?.contentHtml || art?.summary || "",
        kindLabel: "文章",
        aspectRatio: overrideRatio,
        style: overrideStyle,
        visualBrief: opts?.visualBrief,
        isInfographic: opts?.isInfographic,
        isDrawMode: opts?.isDrawMode,
        onOpen: () => {
          if (originArticleId) requestChatFocus(`article:${originArticleId}`);
          inspectorVisible.set(true);
          inspectorTab.set("ai");
          if (originArticleId && activeArticle()?.id !== originArticleId) {
            void openArticleFromCommand(originArticleId);
          }
        },
        onSuccess: (markdown, modelLabel) => {
          appendPersistedArticleTurn(originArticleId, {
            role: "assistant",
            content: markdown,
            model: modelLabel,
          });
        },
        onError: (errMd) => {
          appendPersistedArticleTurn(originArticleId, {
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

  function openArticleImageRedraw(image: AiImageArtifactData) {
    const basePrompt = image.rawPrompt || image.prompt || `《${displayTitle()}》核心视觉图解`;
    const style =
      image.style && image.style !== "auto"
        ? normalizeInfographicStyle(image.style)
        : articleImageGen.style();
    imageSetupTarget.set({
      mode: "redraw",
      prompt: basePrompt,
      rawPrompt: basePrompt,
      style,
      ratio: image.aspectRatio,
    });
  }

  function openArticleImageCustomize(answer: string, turnIdx?: number) {
    const prompt = buildDiagramPromptFromAnswer(answer, displayTitle());
    imageSetupTarget.set({
      mode: "create",
      prompt,
      rawPrompt: prompt,
      turnIdx,
      style: articleImageGen.style(),
      ratio: articleImageGen.ratio(),
    });
  }

  function handleArticleImageToVideo(image: AiImageArtifactData) {
    const vidRatio: VideoAspectRatio = image.aspectRatio === "4:3" ? "16:9" : image.aspectRatio;
    articleVideoGen.updateOptions({ aspectRatio: vidRatio });
    void runArticleVideoGen(
      image.rawPrompt || image.prompt || `请基于《${displayTitle()}》生成一条知识讲解短视频`,
      `按 ${vidRatio} 将图解延伸为讲解视频`
    );
  }

  async function submitAiQuestion(preset?: string) {
    const pasted = preset ? [] : articlePastedBlocks();
    const rawDraft = (preset ?? aiQuestion()).trim();
    if (!rawDraft && pasted.length === 0) return;
    const rawQ = preset
      ? rawDraft
      : composeFinalPrompt({ draft: rawDraft, pastedBlocks: pasted });
    if (isThisArticleChatBusy()) {
      if (!preset) {
        const quote = articleAttachedQuote() ?? undefined;
        articleChatQueue.enqueue(rawQ, quote);
        aiQuestion.set("");
        articleAttachedQuote.set(null);
        articlePastedBlocks.set([]);
        const aid = activeArticle()?.id ?? "";
        if (aid) articleDraftStore.clear(aid);
      }
      return;
    }
    const attached = preset ? null : articleAttachedQuote();
    const expanded = expandSlashQuickPrompt(rawQ, "article") ?? rawQ;
    const q = attached ? formatQuotedFollowUp(attached, expanded) : expanded;
    if (!preset) {
      aiQuestion.set("");
      articleAttachedQuote.set(null);
      articlePastedBlocks.set([]);
      const aid = activeArticle()?.id ?? "";
      if (aid) articleDraftStore.clear(aid);
    }
    articleAnswerSelection.set(null);
    const vidIntent = detectVideoIntent(q);
    if (aiChatMode() === "video" || vidIntent.mode === "direct") {
      const promptText = vidIntent.mode === "direct" ? vidIntent.prompt : q;
      await runArticleVideoGen(promptText, q);
      return;
    }
    const intent = detectImageIntent(q);
    const explicitImageRequest =
      aiChatMode() === "draw" ||
      Boolean(parseImageCommand(q)) ||
      /(?:调用|使用|用)\s*(?:图片|生图|画图|图像|视觉).{0,8}(?:模型|工具|引擎)/i.test(q);
    const art = activeArticle();
    const hasPictures = Boolean(
      socialMeta()?.images.length || socialMeta()?.quoted?.images.length ||
      art?.image || /<img\b|!\[[^\]]*\]\(/i.test(art?.contentHtml ?? "")
    );
    const derive = hasPictures && (wantsDerivedImage(rawDraft) ||
      (explicitImageRequest && /原图|原圖|这张|這張|参考|參考|配图|配圖|图中|圖中|第\s*\d+\s*张|this (?:image|picture)/i.test(rawDraft)));
    if (derive) {
      const result = await askActiveArticle(q, true);
      if (result?.imageBrief && result.imageNumbers?.length && activeArticle()?.id === art?.id) {
        await runArticleImageGen(result.imageBrief, q, undefined, undefined, q, undefined, { visualBrief: true });
      }
      return;
    }
    if (explicitImageRequest) {
      const promptText = intent.mode === "direct" ? intent.prompt : (parseImageCommand(q) || q);
      await runArticleImageGen(promptText, q, undefined, undefined, q, undefined, {
        isDrawMode: aiChatMode() === "draw",
      });
      return;
    }
    const result = await askActiveArticle(q);
    if (intent.mode === "with_answer" && result?.answer && activeArticle()?.id === art?.id) {
      await runArticleImageGen(
        buildDiagramPromptFromAnswer(result.answer, displayTitle()), "自动配图", undefined, undefined, q
      );
    }
  }

  function queueArticleDraft() {
    const pasted = articlePastedBlocks();
    const rawDraft = aiQuestion().trim();
    if (!rawDraft && pasted.length === 0) return;
    const rawQ = composeFinalPrompt({ draft: rawDraft, pastedBlocks: pasted });
    articleChatQueue.enqueue(rawQ, articleAttachedQuote() ?? undefined);
    aiQuestion.set("");
    articleAttachedQuote.set(null);
    articlePastedBlocks.set([]);
    const aid = activeArticle()?.id ?? "";
    if (aid) articleDraftStore.clear(aid);
    articleComposerInputRef?.focus();
  }

  function steerArticleDraft() {
    const pasted = articlePastedBlocks();
    const rawDraft = aiQuestion().trim();
    if (!rawDraft && pasted.length === 0) return;
    const rawQ = composeFinalPrompt({ draft: rawDraft, pastedBlocks: pasted });
    const attached = articleAttachedQuote();
    const aid = activeArticle()?.id ?? "";
    if (aid) {
      articleChatQueue.pause();
      stopActiveArticleChat(aid);
      articleDraftStore.clear(aid);
    }
    aiQuestion.set("");
    articleAttachedQuote.set(null);
    articlePastedBlocks.set([]);
    const prompt = attached ? formatQuotedFollowUp(attached, rawQ) : rawQ;
    void submitAiQuestion(prompt);
  }

  function handleStopArticleChat() {
    const aid = activeArticle()?.id ?? "";
    if (!aid) return;
    articleChatQueue.pause();
    stopActiveArticleChat(aid);
  }

  async function handleRewindArticleTurn(turnIdx: number) {
    const target = articleChat()[turnIdx];
    const ok = await rewindActiveArticleChat(turnIdx);
    if (ok && target?.role === "user") {
      aiQuestion.set(target.content);
      articleComposerInputRef?.focus();
    }
  }

  function handleArticleAnswerSelection(e: { text: string; pageBounds?: Bounds | null; dragging: boolean }) {
    if (e.dragging) return;
    const text = (e.text || "").trim();
    if (text.length < 2 || !e.pageBounds) {
      articleAnswerSelection.set(null);
      return;
    }
    articleAnswerSelection.set({ text, pageBounds: e.pageBounds });
  }

  function saveArticleSnippetAsNote(snippet: string) {
    const art = activeArticle();
    if (!art || !snippet.trim()) return;
    void saveHighlight(
      {
        sourceKind: articleSourceKind(art),
        sourceId: art.id,
        sourceTitle: displayTitle(),
        sourceAuthor: art.sourceName || "文章",
        sourceUrl: art.link || "",
        quoteOrig: snippet.trim().slice(0, 90),
        quoteZh: "",
        note: snippet.trim(),
        color: "sky",
        timeLabel: AI_NOTE_TAG,
      },
      "已存为笔记"
    );
  }

  async function handleSaveArticleHighlight() {
    if (savingManualHighlight()) return;
    const art = activeArticle();
    const q = quoteInput().trim();
    if (!art || !q) {
      notify("请先粘贴或输入要摘录的金句段落");
      return;
    }
    savingManualHighlight.set(true);
    try {
      const prepared = preparedArticleDoc();
      const plainText = prepared
        ? extractDocumentPlainText(prepared.doc)
        : (art.contentHtml || art.summary || "").replace(/<[^>]+>/g, " ");
      const anchored = createHighlightAnchor(plainText, q, undefined, {
        version: articleVersion(),
        title: displayTitle(),
      });
      const pos = anchored.start >= 0 ? anchored.start : Math.max(0, plainText.indexOf(q));
      const created = await saveHighlight({
        sourceKind: art.origin === "obsidian" ? "obsidian" : "article",
        sourceId: art.id,
        sourceTitle: displayTitle(),
        sourceAuthor: art.sourceName,
        sourceUrl: art.link,
        quoteOrig: q,
        note: noteInput().trim(),
        color: "amber",
        anchorJson: anchored.anchorJson,
        positionOrder: pos,
      });
      if (created) {
        quoteInput.set("");
        noteInput.set("");
        noteComposerOpen.set(false);
      }
    } finally {
      savingManualHighlight.set(false);
    }
  }

  function VersionChip(props: { id: "rewrite" | "translation" | "original"; label: string }) {
    const active = () => articleVersion() === props.id;
    return (
      <View
        onPress={() => articleVersion.set(props.id)}
        role="button"
        style={{ cursor: "pointer", height: 24 }}
        class={
          active()
            ? "justify-center rounded-md bg-background px-2.5 shadow-xs"
            : "justify-center rounded-md px-2.5 hover:bg-background/50 active:opacity-75"
        }
      >
        <Text
          class={
            active()
              ? "text-[12px] font-medium text-foreground"
              : "text-[12px] font-medium text-muted-foreground"
          }
        >
          {props.label}
        </Text>
      </View>
    );
  }

  function InspectorTabBtn(props: {
    id: "ai" | "cards" | "notes";
    label: string;
    icon: string;
    badge?: () => number;
    busy?: () => boolean;
  }) {
    const active = () => inspectorPage() === props.id;
    return (
      <View
        testID={props.id === "ai" ? "article-tab-chat" : "article-tab-" + props.id}
        onPress={() => inspectorTab.set(props.id)}
        role="tab"
        accessibilityLabel={props.label}
        accessibilityState={{ selected: active() }}
        style={{ height: 28, paddingLeft: 10, paddingRight: 10, cursor: "pointer", flexShrink: 0 }}
        class={
          active()
            ? "flex-row items-center justify-center gap-1 rounded-md border border-border bg-card active:opacity-75"
            : "flex-row items-center justify-center gap-1 rounded-md border border-transparent hover:bg-accent active:opacity-75"
        }
      >
        <Text
          class={
            active()
              ? "text-[12px] font-semibold text-foreground"
              : "text-[12px] font-medium text-muted-foreground"
          }
        >
          {props.label}
        </Text>
        <If when={Boolean(props.busy?.())}>
          <SipWorkingDot size={9} />
        </If>
        <If when={(props.badge?.() ?? 0) > 0}>
          <Text class="text-[10.5px] tabular-nums text-muted-foreground/85">
            {props.badge?.()}
          </Text>
        </If>
      </View>
    );
  }

  function cancelDismissTimer() {
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
    }
  }

  function dismissSelection() {
    cancelDismissTimer();
    pillHovered = false;
    selectedText.set("");
    selectionAnchor.set(null);
    selectionNoteOpen.set(false);
    savingSelection.set(false);
  }

  function passage(){
    const doc=highlightedDoc(),value=selectedText();
    const plain=doc?TextView.plainText(doc):"";
    const sentence=doc?sentenceFor(plain,value,wordStart):value;
    const prepared=preparedArticleDoc();
    const normPlain=prepared?extractDocumentPlainText(prepared.doc):plain;
    return articlePassage(activeArticle()!,displayTitle(),value,sentence,wordStart,articleVersion(),normPlain);
  }

  const matchedArticleHighlight = computed(() => {
    if (!selectedText().trim() || !activeArticle()) return null;
    const state = highlightRenderState();
    const anchorResults = state && "results" in state ? state.results : undefined;
    return findOverlappingHighlight(passage(), articleHighlights(), { anchorResults });
  });

  function askSelectedText() {
    cancelDismissTimer();
    const quote = selectedText().trim();
    if (!quote) return;
    dismissSelection();
    inspectorVisible.set(true);
    inspectorTab.set("ai");
    void submitAiQuestion(`请帮我深入解读并延伸这段原文：\n「${quote.slice(0, 600)}」`);
  }

  async function openAmbientSource(conn: AmbientConnection) {
    const key = conn.targetKey || conn.sourceId || conn.highlightId || conn.sourceUrl || "";
    if (key && openingAmbientKey() === key) return;
    if (key) openingAmbientKey.set(key);

    try {
      const mk = (conn.memoryKind || "").toLowerCase();
      const kind = (conn.sourceKind || "").toLowerCase();
      const curArt = activeArticle();
      const curCh = activeChannel();
      const returnEntry: ReaderReturnEntry | undefined = curArt?.id
        ? {
            articleId: curArt.id,
            title: (curArt.rewriteTitle || curArt.titleZh || curArt.title || "").trim(),
            channel: curCh,
            scrollY: currentArticleScrollY,
            forYouTarget: curCh.mode === "recommend" ? activeForYouReadingTarget() : null,
          }
        : undefined;

      // 1. Ebooks / WeRead books
      if (
        (mk === "book" ||
          ((kind === "book" || kind === "ebook" || kind === "weread") && !conn.highlightId)) &&
        conn.sourceId
      ) {
        if (returnEntry) pushReaderReturn(returnEntry);
        await openBookReader(conn.sourceId);
        return;
      }

      // 2. Podcast / Video episodes
      if (
        (mk === "episode" ||
          mk === "extension_episode" ||
          kind === "media" ||
          kind === "episode" ||
          kind === "podcast" ||
          kind === "video") &&
        conn.sourceId
      ) {
        if (returnEntry) pushReaderReturn(returnEntry);
        await openEpisodeFromCommand(conn.sourceId, { keepReturnStack: true });
        return;
      }

      // 3. Whole-document notes -> open article in-place & focus Notes tab
      if ((mk === "doc_note" || conn.highlightId?.startsWith("docnote:")) && conn.sourceId) {
        await openAmbientArticle(conn.sourceId, kind, returnEntry);
        inspectorVisible.set(true);
        inspectorTab.set("notes");
        return;
      }

      // 4. Articles, Clips, Bookmarks, Social, Obsidian, Extensions
      if (
        mk === "clip" ||
        mk === "bookmark" ||
        mk === "read_article" ||
        mk === "extension_article" ||
        kind === "article" ||
        kind === "rss" ||
        kind === "social" ||
        kind === "obsidian" ||
        kind === "web_clip" ||
        kind === "x_bookmark"
      ) {
        if (!conn.highlightId && conn.sourceId) {
          await openAmbientArticle(conn.sourceId, kind, returnEntry);
          return;
        }
        if (conn.highlightId) {
          if (returnEntry) pushReaderReturn(returnEntry);
          await openHighlightFromCommand(conn.highlightId, conn.sourceTitle || "", {
            keepReturnStack: true,
          });
          return;
        }
        if (conn.sourceId) {
          await openAmbientArticle(conn.sourceId, kind, returnEntry);
          return;
        }
      }

      // 5. Fallbacks
      if (conn.sourceId) {
        await openAmbientArticle(conn.sourceId, kind, returnEntry);
        return;
      }
      if (conn.highlightId) {
        if (returnEntry) pushReaderReturn(returnEntry);
        await openHighlightFromCommand(conn.highlightId, conn.sourceTitle || "", {
          keepReturnStack: true,
        });
        return;
      }
      if (conn.sourceUrl) {
        await openUrl(conn.sourceUrl);
        return;
      }
      notify("未找到可打开的原内容", "error");
    } catch (e) {
      notify(`打开关联内容失败：${String(e)}`, "error");
    } finally {
      if (!key || openingAmbientKey() === key) {
        openingAmbientKey.set(null);
      }
    }
  }

  function compareAmbientWithAi(conn: AmbientConnection) {
    const quote = (conn.quoteOrig || conn.quoteZh || "").trim().slice(0, 420);
    const notePart = conn.note?.trim() ? `\n我当时的想法：「${conn.note.trim().slice(0, 200)}」` : "";
    const reasonPart = conn.connectionReason?.trim()
      ? `\n初步关联线索：「${conn.connectionReason.trim()}」`
      : "";
    const timePart = conn.timeLabel?.trim() ? `（${conn.timeLabel.trim()}）` : "";
    const kindLabel =
      conn.memoryKind === "clip"
        ? "剪藏文章"
        : conn.memoryKind === "bookmark"
          ? "收藏文章"
          : conn.memoryKind === "read_article"
            ? "之前读过的文章"
            : conn.memoryKind === "episode"
              ? "听过/转写过的播客"
              : conn.memoryKind === "book"
                ? "读过的电子书"
                : conn.memoryKind === "extension_article" || conn.memoryKind === "extension_episode"
                  ? "库内相关延伸"
                  : "留下的历史摘录";
    inspectorVisible.set(true);
    inspectorTab.set("ai");
    void submitAiQuestion(
      `结合我${kindLabel}《${conn.sourceTitle || "历史记录"}》${timePart}的内容：\n「${quote}」${notePart}${reasonPart}\n\n请对比它与当前这篇文章的观点：有哪些呼应、补充或分歧？给我 2-3 条有启发性的洞察。`
    );
  }

  function handleSelectionChange(e: { text: string; start?: number | null; dragging: boolean; pageBounds?: Bounds | null }) {
    if (e.dragging) return;
    const clean = e.text.trim();
    if (clean) {
      cancelDismissTimer();
      wordStart = e.start == null ? undefined : e.start + e.text.indexOf(clean);
      selectedText.set(clean);
      selectionAnchor.set(e.pageBounds ?? null);
    } else if (!pillHovered && !selectionNoteOpen() && !savingSelection()) {
      // Delay clearing so clicking a button inside <Overlay> never races with TextView losing focus on mouseDown
      cancelDismissTimer();
      dismissTimer = setTimeout(() => {
        if (!pillHovered && !selectionNoteOpen() && !savingSelection()) {
          dismissSelection();
        }
      }, 260);
    }
  }

  function handleTextContextMenu(e: { id: string; url?: string | null }) {
    if (e.id === "clipLink") {
      const candidate = (e.url || "").trim() || selectedText().trim();
      if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
        void clipExternalLinkToFolder(candidate);
      } else {
        notify("请右键点击文章中的外部链接进行抓取", "error");
      }
      return;
    }
    if(!activeArticle()||!selectedText()||!tools.includes(e.id as Tool))return;
    if(e.id==="note"){selectionNoteOpen.set(true);return;}
    selectionAction(e.id as Tool,{passage,close:dismissSelection,ask:askSelectedText});
  }

  const useEnglishEditorial = () => articleVersion() === "original" && isForeignBody();

  const editorialTextStyles = () => {
    const isEn = useEnglishEditorial();
    const fs = isEn
      ? resolveEnglishFontSize(sipSettings().fontSize, sipSettings().englishFontSizeOffset)
      : sipSettings().fontSize;
    const lh = Math.round(fs * sipSettings().lineHeight);
    const ff = isEn ? activeEnglishFontFamily() : activeFontFamily();
    const cp = companionPrefs();
    return {
      root: {
        fontSize: fs,
        lineHeight: lh,
        fontFamily: ff,
        letterSpacing: cp.articleLetterSpacing,
      },
      paragraph: {
        marginBottom: Math.round(fs * cp.articleParaSpacing),
      },
      heading: {
        fontFamily: ff,
        color: activeThemePalette(colorScheme()).ink,
        marginTop: Math.round(fs * 1.45),
        marginBottom: Math.round(fs * 0.55),
      },
      heading1: {
        fontSize: Math.round(fs * 1.38),
        lineHeight: Math.round(fs * 1.85),
      },
      heading2: {
        fontSize: Math.round(fs * 1.22),
        lineHeight: Math.round(fs * 1.65),
      },
      heading3: {
        fontSize: Math.round(fs * 1.1),
        lineHeight: Math.round(fs * 1.5),
      },
      blockquote: (() => {
        const pal = activeThemePalette(colorScheme());
        return {
          borderWidth: 0,
          backgroundColor: pal.list,
          color: pal.muted,
          paddingLeft: 16,
          paddingRight: 16,
          paddingTop: 12,
          paddingBottom: 12,
          borderRadius: 12,
          marginTop: 12,
          marginBottom: 16,
        };
      })(),
      link: {
        color: SIP_ACCENT.link(colorScheme()),
      },
      highlight: {
        backgroundColor: colorScheme() === "dark" ? "#4A3B12" : "#FEF08A",
        color: activeThemePalette(colorScheme()).ink,
        borderRadius: 3,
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
        marginTop: 12,
        marginBottom: 16,
      },
      image: {
        maxWidth: "100%" as const,
        objectFit: "contain" as const,
        borderRadius: 10,
        marginTop: 14,
        marginBottom: 14,
        cursor: "zoom-in" as const,
      },
      rule: {
        borderTopColor: activeThemePalette(colorScheme()).border,
        marginTop: 22,
        marginBottom: 22,
      },
    };
  };

  const hasModes = () => hasMultipleVersions() || isForeignBody();
  const separateModes = () => {
    const width = readerWidth();
    const modeWidth = (hasMultipleVersions() ? 210 : 0) + (isForeignBody() ? 210 : 0);
    const navigation = (isFromWalk() ? 105 : 0) + (readerReturnStack().length ? 125 : 0)
      + (props.onToggleFocus ? 36 : 0) + (props.focused ? SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT : 0);
    return width > 0 && width < 410 + modeWidth + navigation;
  };
  function ReadingModes() {
    return (
      <View class="flex-row flex-wrap items-center gap-2">
          {/* Conditional Version Switcher: only rendered when >= 2 versions actually exist */}
          <If when={hasMultipleVersions()}>
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
              <If when={Boolean(activeArticle()?.rewriteBody)}>
                <VersionChip id="rewrite" label={t("reader.versionRewrite")} />
              </If>
              <If when={Boolean(activeArticle()?.translationMd)}>
                <VersionChip id="translation" label={t("reader.versionTranslation")} />
              </If>
              <VersionChip id="original" label={t("reader.versionOriginal")} />
            </View>
          </If>

          {/* Automatic Bilingual Comparison Bar for Foreign Content (Shortcut: T) */}
          <If when={isForeignBody()}>
            <View
              testID="article-bilingual-bar"
              class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5"
            >
              {(["bilingual", "zh", "orig"] as BilingualMode[]).map((mode) => {
                const active = () => bilingualMode() === mode;
                const workingHere = () => bilingualBusy() && active() && mode !== "orig";
                const progressText = () => {
                  const p = bilingualProgress();
                  return p && p.total > 1 ? `${p.done}/${p.total}` : "";
                };
                const label = () =>
                  mode === "bilingual"
                    ? t("reader.modeBilingual")
                    : mode === "zh"
                      ? t("reader.modeZh")
                      : t("reader.modeOriginal");
                return (
                  <View
                    testID={`bilingual-mode-${mode}`}
                    accessibilityLabel={label()}
                    accessibilityState={{ selected: active() }}
                    onPress={() => bilingualMode.set(mode)}
                    role="button"
                    tooltip={
                      <SipTooltip
                        label={() => {
                          const p = bilingualProgress();
                          return p && p.total > 1
                            ? `AI 正在翻译双语对照 (${p.done}/${p.total})…`
                            : "AI 正在翻译双语对照…";
                        }}
                        disabled={() => !workingHere()}
                      />
                    }
                    style={{ cursor: "pointer", height: 24 }}
                    class={
                      active()
                        ? workingHere()
                          ? "flex-row items-center gap-1 rounded-md bg-white dark:bg-[#2B2926] border border-sip-dot/28 px-2"
                          : "flex-row items-center gap-1 rounded-md bg-white dark:bg-[#2B2926] border border-[#E5E3DD] dark:border-[#393631] px-2"
                        : "flex-row items-center gap-1 rounded-md border border-transparent px-2 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                    }
                  >
                    <If when={workingHere()}>
                      <SipSpinner size={10} color={SIP_ACCENT.mark} strokeWidth={1.6} />
                    </If>
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-foreground"
                          : "text-[11.5px] text-muted-foreground"
                      }
                    >
                      {label()}
                    </Text>
                    <If when={workingHere() && progressText() !== ""}>
                      <Text class="text-[10px] tabular-nums text-sip-accent/85">
                        {progressText()}
                      </Text>
                    </If>
                  </View>
                );
              })}
              <View
                testID="bilingual-retranslate-btn"
                onPress={() => {
                  if (bilingualBusy()) return;
                  if (bilingualMode() === "orig") bilingualMode.set("bilingual");
                  runBilingualTranslation("refresh");
                }}
                role="button"
                tooltip={
                  <SipTooltip
                    label={() => {
                      if (!bilingualBusy()) return "重新翻译全文";
                      const p = bilingualProgress();
                      return p && p.total > 1
                        ? `AI 正在翻译双语对照 (${p.done}/${p.total})…`
                        : "AI 正在翻译双语对照…";
                    }}
                  />
                }
                style={{ cursor: bilingualBusy() ? "default" : "pointer", height: 24, width: 24 }}
                class="items-center justify-center rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.07] active:opacity-75"
              >
                <If
                  when={bilingualBusy()}
                  else={<Ico icon={RefreshCw} size={11} class="text-muted-foreground" />}
                >
                  <SipSpinner size={11} color={SIP_ACCENT.mark} strokeWidth={1.7} />
                </If>
              </View>
            </View>
          </If>
      </View>
    );
  }

  return (
    <View
      testID="article-workspace"
      onLayout={e => workspaceWidth.set(Math.round(e.bounds.size.width))}
      style={workspaceMotion.style}
      class={
        inspectorLeft()
          ? "flex-1 min-w-0 bg-background flex-row-reverse overflow-hidden relative"
          : "flex-1 min-w-0 bg-background flex-row overflow-hidden relative"
      }
    >
      <View
        testID="article-column"
        onLayout={e => readerWidth.set(Math.round(e.bounds.size.width))}
        class="flex-1 min-w-0 flex-col relative overflow-hidden bg-background"
      >
        {/* Unified 48px Article Header with 28px baseline-locked controls */}
        <View
          desktop={{ windowDrag: true }}
          class="flex-row items-center justify-between gap-2 pr-4 border-b border-border bg-background"
          style={{
            height: SIP_LAYOUT.TOP_BAR_H,
            paddingLeft: needsTrafficLightInset() && !inspectorHasTrafficLights() ? SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT : 16,
          }}
        >
        <View class="flex-row items-center gap-2 min-w-0">
          <If when={!props.hideSidebarToggle}>
            <View
              testID="article-navigation"
              onPress={toggleNavigation}
              accessibilityLabel={navigationVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")}
              role="button"
              tooltip={<SipTooltip label={() => navigationVisible() ? t("common.collapseSidebar") : t("common.expandSidebar")} shortcut="[" />}
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H, flexShrink: 0 }}
              class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={navigationVisible() ? PanelLeftClose : PanelLeftOpen}
                size={15}
                class="text-muted-foreground"
              />
            </View>
          </If>

          <If when={Boolean(props.onToggleFocus) && Boolean(activeArticle() || props.focused)}>
            <View
              testID="article-focus"
              onPress={() => props.onToggleFocus?.()}
              accessibilityLabel={focusLabel()}
              accessibilityState={{ selected: Boolean(props.focused) }}
              role="button"
              tooltip={
                <SipTooltip
                  label={focusLabel}
                  shortcut={() => {
                    if (props.focused) return "Esc";
                    const combo = resolveReadingFocusShortcut(sipSettings());
                    return combo ? formatGlobalShortcutLabel(combo) : "F";
                  }}
                />
              }
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, flexShrink: 0, minWidth: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class={props.focused
                ? "flex-row items-center gap-1.5 px-2 rounded-md hover:bg-accent active:opacity-75"
                : "items-center justify-center rounded-md hover:bg-accent active:opacity-75"}
            >
              <Ico icon={props.focused ? Minimize2 : Maximize2} size={15} class="text-muted-foreground" />
              <If when={props.focused && readerWidth() >= 760 && !hasModes() && !readerReturnStack().length}>
                <Text class="text-[12px] text-muted-foreground">{focusLabel()}</Text>
              </If>
            </View>
          </If>

          <If when={isFromWalk()}>
            <WalkReturn />
          </If>

          <If when={readerReturnStack().length > 0}>
            <ReaderReturnButton
              title={() => {
                const s = readerReturnStack();
                return s.length > 0 ? s[s.length - 1].title : "";
              }}
              depth={() => readerReturnStack().length}
              onPress={() => void returnToPreviousArticle()}
            />
          </If>

          <If when={!separateModes() && hasModes()}><ReadingModes /></If>
        </View>

        <If when={!progress.atTop() && readerWidth() >= (props.focused ? 810 : 670) &&
            !isFromWalk() && !readerReturnStack().length && (!hasModes() || separateModes())}>
          <View testID="article-title-top" role="button" onPress={scrollToTop}
            accessibilityLabel={t("reader.top")}
            tooltip={<SipTooltip label={() => t("reader.top")} />}
            activeStyle={sipPressStyle(false, 0.985)}
            style={{ height: 28, cursor: "pointer", ...sipButtonTransition() }}
            class="flex-row items-center justify-center gap-2 rounded-md px-2 flex-1 min-w-0 hover:bg-accent">
            <Text class="text-[12px] text-muted-foreground line-clamp-1">{displayTitle()}</Text>
            <Ico icon={ChevronUp} size={12} class="text-muted-foreground" />
          </View>
        </If>
        <If when={activeArticle()}>
          {(art) => (
            <View class="flex-row items-center gap-1">
              {/* Control 0: One-Click Article Read-Aloud (TTS with live waveform) */}
              <View
                testID="article-read-aloud"
                accessibilityLabel={ttsLoading() ? t("reader.synthesizing") : ttsPlaying() ? t("reader.stopReadAloud") : t("reader.readAloud")}
                onPress={() => void toggleReadAloud()}
                role="button"
                tooltip={<SipTooltip label={() => (ttsPlaying() ? t("reader.stopReadAloud") : t("reader.readAloudTooltip"))} shortcut="R" />}
                activeStyle={sipPressStyle(false, 0.96)}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, minWidth: narrow() ? 32 : 74, ...sipButtonTransition() }}
                class={
                  ttsPlaying() || ttsLoading()
                    ? "flex-row items-center justify-center gap-1.5 rounded-md bg-sip-dot/10 border border-sip-dot/30 px-2.5"
                    : "flex-row items-center justify-center gap-1.5 rounded-md border border-transparent px-2.5 hover:bg-accent"
                }
              >
                <If
                  when={ttsLoading()}
                  else={
                    <If
                      when={ttsPlaying()}
                      else={
                        <Ico
                          icon={Volume2}
                          size={14}
                          class="text-muted-foreground"
                        />
                      }
                    >
                      <SipLiveEq playing={ttsPlaying} />
                    </If>
                  }
                >
                  <SipSpinner size={13} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
                </If>
                <If when={!narrow()}>
                  <Text
                    class={
                      ttsPlaying() || ttsLoading()
                        ? "text-[11.5px] font-medium text-sip-accent"
                        : "text-[11.5px] text-muted-foreground"
                    }
                  >
                    {ttsLoading() ? t("reader.synthesizing") : ttsPlaying() ? t("reader.stopReadAloud") : t("reader.readAloud")}
                  </Text>
                </If>
              </View>

              {/* Control 1: Typography Aa Popover */}
              <View ref={typoOpenAnchor.ref}
                testID="article-typography"
                accessibilityLabel={t("reader.typographyTooltip")}
                onPress={() => {
                  moreOpen.set(false);
                  typoOpen.update((v) => !v);
                }}
                role="button"
                tooltip={<SipTooltip label={() => t("reader.typographyTooltip")} disabled={typoOpen} />}
                activeStyle={sipIconPressStyle(false)}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, ...sipButtonTransition() }}
                class={
                  typoOpen()
                    ? "items-center justify-center rounded-md bg-[#F2F1EE] dark:bg-[#252421] px-2"
                    : "items-center justify-center rounded-md px-2 hover:bg-accent"
                }
              >
                <Text class="text-[12px] font-semibold text-muted-foreground">Aa</Text>
              </View>

              {/* Control 2: Bookmark */}
              <View
                testID="article-bookmark"
                accessibilityLabel={t(art().isBookmarked ? "reader.unsave" : "reader.save")}
                accessibilityState={{ selected: art().isBookmarked }}
                onPress={() => void toggleArticleBookmark(art())}
                role="button"
                tooltip={<SipTooltip label={() => (t(art().isBookmarked ? "reader.unsave" : "reader.save"))} shortcut="S" />}
                activeStyle={sipIconPressStyle(false)}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H, ...sipButtonTransition() }}
                class="items-center justify-center rounded-md hover:bg-accent"
              >
                <Ico
                  icon={Bookmark}
                  size={15}
                  class={
                    art().isBookmarked
                      ? SIP_ACCENT.text
                      : "text-muted-foreground"
                  }
                />
              </View>

              {/* X Bookmark Dedicated Quick Delete / Unbookmark Button */}
              <If when={art().origin === "x_bookmark"}>
                <View
                  testID="x-bookmark-delete-btn"
                  onPress={() => xDeleteDialogTarget.set(art())}
                  role="button"
                  tooltip={<SipTooltip label="移除或取消 X 书签" />}
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H, ...sipButtonTransition() }}
                  class="items-center justify-center rounded-md hover:bg-accent"
                >
                  <Ico icon={Trash2} size={14} class="text-muted-foreground" />
                </View>
              </If>

              {/* Control 3: Overflow More Menu (Archive / Read / Copy / Open URL) */}
              <View ref={moreOpenAnchor.ref}
                testID="article-more"
                accessibilityLabel={fulltextLoadingArticleId() === art().id ? "正在抓取原文全文…" : "更多操作"}
                onPress={() => {
                  typoOpen.set(false);
                  moreOpen.update((v) => !v);
                }}
                role="button"
                tooltip={
                  <SipTooltip
                    label={() => (fulltextLoadingArticleId() === art().id ? "正在抓取原文全文…" : "更多操作")}
                    disabled={moreOpen}
                  />
                }
                activeStyle={sipIconPressStyle(false)}
                style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H, ...sipButtonTransition() }}
                class={
                  moreOpen()
                    ? "items-center justify-center rounded-md bg-[#F2F1EE] dark:bg-[#252421]"
                    : "items-center justify-center rounded-md hover:bg-accent"
                }
              >
                <If
                  when={fulltextLoadingArticleId() === art().id}
                  else={<Ico icon={Ellipsis} size={15} class="text-muted-foreground" />}
                >
                  <SipSpinner size={13} color={SIP_ACCENT.mark} />
                </If>
              </View>

              {/* Control 4: Expand Right AI Assistant (shown ONLY when right column is collapsed; close button lives inside right column!) */}
              <If when={!inspectorVisible()}>
                <View
                  testID="article-inspector-open"
                  accessibilityLabel={isThisArticleChatBusy() ? "AI 思考中" : "展开 AI 伴读助手"}
                  onPress={() => inspectorVisible.set(true)}
                  role="button"
                  tooltip={<SipTooltip label={() => (isThisArticleChatBusy() ? "AI 正在回复，点击展开查看" : "展开 AI 伴读助手")} />}
                  activeStyle={sipPressStyle(false, 0.96)}
                  style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, ...sipButtonTransition() }}
                  class={
                    isThisArticleChatBusy()
                      ? "flex-row items-center gap-1.5 rounded-md border border-sip-dot/28 bg-sip-dot/[0.06] hover:bg-sip-dot/[0.11] px-2.5 ml-0.5"
                      : "flex-row items-center gap-1.5 rounded-md border border-border hover:bg-accent px-2.5 ml-0.5"
                  }
                >
                  <If
                    when={isThisArticleChatBusy()}
                    else={
                      <Ico
                        icon={inspectorLeft() ? PanelLeftOpen : PanelRightOpen}
                        size={13}
                        class="text-muted-foreground"
                      />
                    }
                  >
                    <SipSpinner size={12} color={SIP_ACCENT.mark} />
                  </If>
                  <If when={!narrow()}>
                    <Text
                      class={
                        isThisArticleChatBusy()
                          ? "text-[12px] font-medium text-sip-accent"
                          : "text-[12px] font-medium text-muted-foreground"
                      }
                    >
                      {isThisArticleChatBusy() ? "AI 思考中" : "AI 助手"}
                    </Text>
                  </If>
                </View>
              </If>
            </View>
          )}
        </If>
      </View>

      <If when={separateModes() && hasModes()}>
        <View testID="article-mode-row" class="px-4 py-2 border-b border-border bg-background">
          <ReadingModes />
        </View>
      </If>

      {/* Floating Article Typography Card Popover (Native Popover Vibrancy) */}
      <If when={typoOpen()}>
        <Popup anchor={typoOpenAnchor} close={()=>typoOpen.set(false)}>
          <ReadingType title="文章阅读排版" hint="仅作用于正文"
            type={sipSettings} spacing={companionPrefs} onType={updateSipTypography}
            onSpacing={updateCompanionPrefs}
            bilingual={() => ({
              bilingualOrder: sipSettings().bilingualOrder ?? "orig-first",
              bilingualStyle: sipSettings().bilingualStyle ?? "subtle",
            })}
            onBilingual={(patch) => void updateSipTypography(patch)}
            english={() => ({
              englishFontFamily: sipSettings().englishFontFamily ?? "",
              englishFontSizeOffset: sipSettings().englishFontSizeOffset ?? 0,
            })}
            onEnglish={(patch) => void updateSipTypography(patch)}
            onBeforeOpenFontPicker={() => typoOpen.set(false)}
            reset={() => void resetTypographyScope("article")} />
        </Popup>
      </If>

      {/* Self-Evident Overflow Actions Menu */}
      <If when={moreOpen() && Boolean(activeArticle())}>
        <Popup anchor={moreOpenAnchor} close={()=>moreOpen.set(false)}>
          <View
            class="rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-lg"
            style={{ width: 224 }}
          >
            <If when={Boolean(articleSequence().next || articleSequence().more)}>
              <View
                onPress={() => {
                  moreOpen.set(false);
                  void finishAndAdvance();
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center justify-between rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <View class="flex-row items-center gap-2">
                  <Ico icon={ChevronRight} size={13} class="text-muted-foreground" />
                  <Text class="text-[12px] text-foreground">{t(articleSequence().more ? "reader.retryNext" : "reader.finishNext")}</Text>
                </View>
                <Text class="text-[10px] font-mono text-muted-foreground">E</Text>
              </View>
            </If>
            <View
              onPress={() => {
                moreOpen.set(false);
                const art = activeArticle();
                if (art) void toggleArticleRead(art);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={activeArticle()?.isRead ? Circle : CheckCircle2}
                size={13}
                class="text-muted-foreground"
              />
              <Text class="text-[12px] text-foreground">
                {activeArticle()?.isRead ? "标为未读" : "标为已读"}
              </Text>
            </View>
            <View class="my-1 border-t border-border" />
            <If when={isWebArticleEligibleForFulltext(activeArticle())}>
              <View
                testID="article-menu-fetch-fulltext"
                onPress={async () => {
                  const art = activeArticle();
                  if (!art || fulltextLoadingArticleId() === art.id) return;
                  moreOpen.set(false);
                  articleVersion.set("original");
                  await hydrateArticleFulltext(art, { force: true });
                }}
                role="button"
                style={{
                  cursor: fulltextLoadingArticleId() === activeArticle()?.id ? "default" : "pointer",
                }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <If
                  when={fulltextLoadingArticleId() === activeArticle()?.id}
                  else={<Ico icon={RefreshCw} size={13} class="text-muted-foreground" />}
                >
                  <SipSpinner size={13} color={SIP_ACCENT.mark} />
                </If>
                <Text class="text-[12px] text-foreground">
                  {fulltextLoadingArticleId() === activeArticle()?.id
                    ? "正在抓取原文全文…"
                    : "抓取原文全文"}
                </Text>
              </View>
            </If>
            <View
              onPress={() => {
                moreOpen.set(false);
                copyCurrentMarkdown();
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
            >
              <Ico icon={Copy} size={13} class="text-muted-foreground" />
              <Text class="text-[12px] text-foreground">复制为 Markdown</Text>
            </View>
            <View
              onPress={async () => {
                moreOpen.set(false);
                const art = activeArticle();
                if (!art || exportingPdf()) return;
                notify("正在生成 A4 PDF…", "info", {
                  label: "查看任务",
                  onPress: () => { dismissToast(); openActivityCenter("tasks"); },
                });
                try {
                  const zhMd =
                    articleVersion() === "rewrite" && art.rewriteBody
                      ? art.rewriteBody
                      : articleVersion() === "translation" && art.translationMd
                        ? art.translationMd
                        : null;
                  const html = buildArticlePdfHtml(art, { zhMarkdown: zhMd });
                  const res = await exportPdfWithActivity(displayTitle(), html, `article:${art.id}`, {
                    fontFamily: sipSettings().fontFamily,
                    englishFontFamily: sipSettings().englishFontFamily,
                  });
                  notifyFileSaved(pdfSavedMessage(res.path), res.path);
                } catch (e) {
                  notify(pdfErrorMessage(e), "error");
                }
              }}
              role="button"
              style={{ cursor: exportingPdf() ? "not-allowed" : "pointer" }}
              class={
                exportingPdf()
                  ? "flex-row items-center gap-2 rounded-lg px-2.5 py-2 opacity-60"
                  : "flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              }
            >
              <If when={exportingPdf()} else={<Ico icon={FileText} size={13} class="text-muted-foreground" />}>
                <SipSpinner size={12} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
              </If>
              <Text class="text-[12px] text-foreground">{exportingPdf() ? "正在导出 PDF…" : "导出为 A4 PDF"}</Text>
            </View>
            <View
              onPress={async () => {
                moreOpen.set(false);
                const art = activeArticle();
                if (!art || exportingEpub()) return;
                exportingEpub.set(true);
                const resolvedMode =
                  articleVersion() === "rewrite" && art.rewriteBody
                    ? "rewrite"
                    : articleVersion() === "translation" && art.translationMd
                      ? "translation"
                      : isForeignBody() && bilingualMode() === "zh"
                        ? "translation"
                        : isForeignBody() && bilingualMode() === "bilingual"
                          ? "bilingual"
                          : "original";
                notify(
                  resolvedMode === "original"
                    ? "正在生成 EPUB 电子书…"
                    : "正在翻译并生成 EPUB 电子书…"
                );
                try {
                  const res = await sipApi.exportArticlesEpub({
                    items: [{ kind: "article", id: art.id }],
                    title: displayTitle(),
                    author: art.sourceName || "Sip 精选",
                    coverTheme: "paper",
                    contentMode: resolvedMode,
                    fetchFulltext: true,
                    includeHighlights: true,
                  });
                  notifyFileSaved(`已导出 EPUB：${res.fileName}`, res.path);
                } catch (e) {
                  notify(`导出 EPUB 失败：${String(e)}`, "error");
                } finally {
                  exportingEpub.set(false);
                }
              }}
              role="button"
              style={{ cursor: exportingEpub() ? "not-allowed" : "pointer" }}
              class={
                exportingEpub()
                  ? "flex-row items-center gap-2 rounded-lg px-2.5 py-2 opacity-60"
                  : "flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              }
            >
              <If when={exportingEpub()} else={<Ico icon={BookOpen} size={13} class="text-muted-foreground" />}>
                <SipSpinner size={12} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
              </If>
              <Text class="text-[12px] text-foreground">{exportingEpub() ? "正在导出 EPUB…" : "导出为 EPUB 电子书"}</Text>
            </View>
            <View
              onPress={async () => {
                moreOpen.set(false);
                const art = activeArticle();
                if (!art || sendingEpubKindle()) return;
                sendingEpubKindle.set(true);
                const resolvedMode =
                  articleVersion() === "rewrite" && art.rewriteBody
                    ? "rewrite"
                    : articleVersion() === "translation" && art.translationMd
                      ? "translation"
                      : isForeignBody() && bilingualMode() === "zh"
                        ? "translation"
                        : isForeignBody() && bilingualMode() === "bilingual"
                          ? "bilingual"
                          : "original";
                notify("正在打包并推送到 Kindle…");
                try {
                  const res = await sipApi.sendArticlesEpubToKindle({
                    items: [{ kind: "article", id: art.id }],
                    title: displayTitle(),
                    author: art.sourceName || "Sip 精选",
                    coverTheme: "paper",
                    contentMode: resolvedMode,
                    fetchFulltext: true,
                  });
                  notify(`已推送到 Kindle：${res.fileName}`);
                } catch (e) {
                  notify(`推送 Kindle 失败：${String(e)}`, "error");
                } finally {
                  sendingEpubKindle.set(false);
                }
              }}
              role="button"
              style={{ cursor: sendingEpubKindle() ? "not-allowed" : "pointer" }}
              class={
                sendingEpubKindle()
                  ? "flex-row items-center gap-2 rounded-lg px-2.5 py-2 opacity-60"
                  : "flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              }
            >
              <If when={sendingEpubKindle()} else={<Ico icon={Send} size={13} class="text-muted-foreground" />}>
                <SipSpinner size={12} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.2)" />
              </If>
              <Text class="text-[12px] text-foreground">{sendingEpubKindle() ? "正在推送 Kindle…" : "发送到 Kindle（EPUB）"}</Text>
            </View>
            <View
              onPress={async () => {
                const art = activeArticle();
                if (!art || archivingOffline()) return;
                if (offlineArchiveUrl()) {
                  moreOpen.set(false);
                  void openUrl(offlineArchiveUrl()!);
                  return;
                }
                const targetId = art.id;
                archivingOffline.set(true);
                try {
                  const res = await sipApi.archiveArticleOffline(targetId);
                  if (res.archiveUrl) {
                    if (activeArticle()?.id === targetId) {
                      offlineArchiveUrl.set(res.archiveUrl);
                    }
                    moreOpen.set(false);
                    notify(
                      `已生成永久离线快照（内嵌 ${res.inlinedImages ?? 0} 张图片 · ${Math.round(res.bytes / 1024)} KB）`,
                      "info",
                      { label: "打开快照", onPress: () => void openUrl(res.archiveUrl!) }
                    );
                  }
                } catch (e) {
                  notify(`离线归档失败：${String(e)}`, "error");
                } finally {
                  archivingOffline.set(false);
                }
              }}
              role="button"
              style={{ cursor: archivingOffline() ? "default" : "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
            >
              <If
                when={archivingOffline()}
                else={<Ico icon={Download} size={13} class="text-muted-foreground" />}
              >
                <SipSpinner size={13} color={SIP_ACCENT.mark} />
              </If>
              <Text class="text-[12px] text-foreground">
                {archivingOffline()
                  ? "正在生成离线快照…"
                  : offlineArchiveUrl()
                    ? "打开离线永久快照"
                    : "永久离线归档（防死链）"}
              </Text>
            </View>
            <If when={activeArticle()?.origin === "x_bookmark"}>
              <View
                onPress={async () => {
                  const art = activeArticle();
                  if (!art || enrichingXLink()) return;
                  const targetId = art.id;
                  enrichingXLink.set(true);
                  try {
                    const res = await sipApi.enrichXBookmarkLink(targetId);
                    if (res.article) {
                      applyHydratedArticle(res.article);
                    }
                    moreOpen.set(false);
                    notify(`已抓取关联外链全文并离线归档：${res.pageTitle}`);
                  } catch (e) {
                    notify(`外链抓取失败：${String(e)}`, "error");
                  } finally {
                    enrichingXLink.set(false);
                  }
                }}
                role="button"
                style={{ cursor: enrichingXLink() ? "default" : "pointer" }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <If
                  when={enrichingXLink()}
                  else={<Ico icon={Link2} size={13} class="text-muted-foreground" />}
                >
                  <SipSpinner size={13} color={SIP_ACCENT.mark} />
                </If>
                <Text class="text-[12px] text-foreground">
                  {enrichingXLink() ? "正在抓取外链全文…" : "抓取关联外链全文并归档"}
                </Text>
              </View>
            </If>
            <If when={activeArticle()?.origin === "obsidian" && Boolean(activeArticle()?.localPath)}>
              <View
                onPress={() => {
                  moreOpen.set(false);
                  const path = activeArticle()?.localPath;
                  if (path) void sipApi.revealPath(path);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <Ico icon={FolderOpen} size={13} class="text-muted-foreground" />
                <Text class="text-[12px] text-foreground">{desktopFiles.reveal}文件</Text>
              </View>
            </If>
            <If when={Boolean(activeArticle()?.link)}>
              <View
                onPress={() => {
                  moreOpen.set(false);
                  const url = activeArticle()?.link;
                  if (url) void openUrl(url);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <Ico icon={ExternalLink} size={13} class="text-muted-foreground" />
                <Text class="text-[12px] text-foreground">在浏览器打开原文</Text>
              </View>
            </If>
            <If when={!previewSession() && Boolean(activeArticle())}>
              <View class="my-1 border-t border-border" />
              <View
                testID="article-menu-delete"
                onPress={() => {
                  const art = activeArticle();
                  moreOpen.set(false);
                  if (art) requestDeleteArticle(art);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Trash2} size={13} class="text-[#DC2626]" />
                <Text class="text-[12px] text-[#DC2626] dark:text-[#F87171]">
                  {activeArticle()?.origin === "x_bookmark"
                    ? "移除 / 取消 X 书签…"
                    : activeArticle()?.origin === "obsidian"
                      ? "删除文章…"
                      : "删除文章"}
                </Text>
              </View>
            </If>
          </View>
        </Popup>
      </If>

      {/* Calm Preview Return & Subscribe Banner when reading a Discover preview item */}
      <If when={Boolean(previewSession())}>
        {() => {
          const subscribedChannel = () => findSubscribedChannelForPreview();
          return (
            <View
              testID="article-preview-banner"
              class="flex-row items-center justify-between gap-3 px-6 py-2 bg-secondary border-b border-border"
            >
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <View
                  onPress={() => returnFromPreview()}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-md border border-border bg-background px-2.5 py-1 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11.5px] font-medium text-foreground">
                    {previewSession()?.returnLabel ? `← ${previewSession()!.returnLabel}` : "← 返回探索发现"}
                  </Text>
                </View>
                <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                  {subscribedChannel()
                    ? `已订阅「${previewSession()?.title ?? ""}」`
                    : `正在预览「${previewSession()?.title ?? ""}」`}
                </Text>
              </View>
              <If
                when={Boolean(subscribedChannel())}
                else={
                  <View
                    onPress={() => void subscribeFromPreview()}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-row items-center gap-1.5 rounded-lg bg-primary px-3 py-1 hover:opacity-90 active:opacity-75"
                  >
                    <If when={previewSubBusy()}>
                      <SipSpinner size={11} color={activeThemePalette(colorScheme()).btnFg} />
                    </If>
                    <Text class="text-[11.5px] font-medium text-primary-foreground">
                      {previewSubBusy() ? "订阅中…" : "订阅此源"}
                    </Text>
                  </View>
                }
              >
                <View
                  onPress={() => {
                    const ch = subscribedChannel();
                    if (ch) void selectChannel(ch);
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 hover:bg-emerald-500/15 active:opacity-75"
                >
                  <Text class="text-[11.5px] font-medium text-emerald-700 dark:text-emerald-300">
                    ✓ 已订阅 · 进入频道
                  </Text>
                </View>
              </If>
            </View>
          );
        }}
      </If>

      {/* Quiet dismissible first-touch showcase bar on the default curated stream */}
      <If when={activeChannel().mode === "qiaomu" && !previewSession() && !props.hideSidebarToggle}>
        <FirstTouchQuickBar />
      </If>

      {/* Unified Zero-Jitter Article Read-Aloud Bar */}
      <If when={ttsOpen() && Boolean(activeArticle())}>
        <TtsTransportBar
          onClose={stopTts}
          onRestart={() => (readingThis() ? startArticleReadAloud({ fromStart: true }) : undefined)}
          onLocate={() => {
            const id = readingArticle()?.id;
            if (id && !readingThis()) void openArticle(id);
          }}
          statusHint={readingThis() ? undefined : `正在读：${readingArticle()?.title ?? ""}`}
          autoNext={autoNextRewrite}
          onToggleAutoNext={() => setAutoNextRewrite(!autoNextRewrite())}
          onNextItem={playNextRewriteNow}
        />
      </If>

      <View class="flex-1 relative overflow-hidden" onLayout={e => progress.height.set(e.bounds.size.height)}>
      <Scroll
        testID="article-scroll"
        onLayout={e => {
          viewportHeight = e.bounds.size.height;
          if (articleBox && viewportHeight > 0) {
            const content = laidOutHeight(articleBox);
            progress.measure(content);
            progress.record(currentArticleScrollY, content - viewportHeight, false);
          }
        }}
        ref={(r) => { articleScrollRef = r; }}
        smoothWheel
        scrollEventThrottle={48}
        class={"flex-1 " + surface()}
        contentClass={
          narrow() ? (readingProgressMode() === "scroll" ? "pl-3 pr-11 py-7 items-center" : "px-6 py-7 items-center")
            : readerWidth() < 640 ? (readingProgressMode() === "scroll" ? "pl-4 pr-12 py-8 items-center" : "px-8 py-8 items-center")
            : "px-12 py-10 items-center"
        }
        onScroll={e => {
          // 节流的滚动回调可能晚于新布局。避免用旧尺寸覆盖重排结果。
          const content = articleBox ? laidOutHeight(articleBox) : e.contentSize.height;
          progress.measure(content);
          recordScroll(e.offset.y, content - (viewportHeight || e.size.height));
        }}
        onScrollEnd={e => recordScroll(e.offset.y, lastArticleScrollMaxY)}
      >
          <If
            when={activeArticle()}
            else={
              <If
                when={streamLoading() || articleLoading()}
                else={
                  <If
                    when={Boolean(articleError())}
                    else={
                      <View class="w-full py-12 items-center">
                        <SipEmptyState
                          kind="read"
                          title="选一篇文章开始阅读"
                          hint={`从左侧选择，或按 ${formatGlobalShortcutLabel("mod+k")} 快速查找`}
                        />
                      </View>
                    }
                  >
                    <View class="w-full py-12 items-center">
                      <SipEmptyState
                        kind="read"
                        title="正文加载失败"
                        hint={articleError() || undefined}
                        primaryAction={{
                          label: "重试",
                          icon: RefreshCw,
                          onPress: () => {
                            const artId = selectedArticleId() || lastResetArticleId;
                            if (artId) void openArticle(artId);
                          },
                        }}
                      />
                    </View>
                  </If>
                }
              >
                <View class="w-full" style={{ maxWidth: sipSettings().maxWidth }}>
                  <SipArticleSkeleton includeHeader />
                </View>
              </If>
            }
          >
            {(art) => (
              <View
                testID="article-document"
                onLayout={e => layoutArticle(art().id, e.bounds)}
                class="w-full gap-7"
                style={{ maxWidth: sipSettings().maxWidth }}
              >
                {/* Masthead: Social Author Card for social posts vs Editorial Masthead for long-form articles */}
                <If
                  when={isSocialArticle() && Boolean(socialMeta()) && !isHnArticle()}
                  else={
                    <If
                      when={isHnArticle()}
                      else={
                        <ArticleHeading article={art} title={displayTitle} narrow={narrow}
                          family={() => isNonChineseText(displayTitle()) ? activeEnglishFontFamily() : activeFontFamily()}
                          system={() => (isNonChineseText(displayTitle()) ? activeEnglishFontFamily() : sipSettings().fontFamily) === "PingFang SC"} />
                      }
                    >
                      {(() => {
                        const hm = socialMeta();
                        const hnIdVal =
                          hm?.hn?.hnId ||
                          (art().id.includes(":hn:")
                            ? art().id.slice(art().id.lastIndexOf(":hn:") + 4)
                            : "");
                        const hnCommentsUrl =
                          hm?.hn?.commentsUrl ||
                          (hnIdVal
                            ? `https://news.ycombinator.com/item?id=${hnIdVal}`
                            : art().link);
                        const hnDomain = hm?.hn?.domain || hm?.linkCard?.domain || "";
                        return (
                          <View class="gap-2">
                            <View
                              testID="hn-title-discussion-link"
                              role="button"
                              tooltip={<SipTooltip label="打开 Hacker News 原始讨论" placement="top" />}
                              style={{ cursor: "pointer", alignSelf: "flex-start" }}
                              onPress={() => {
                                if (hnCommentsUrl) void openUrl(hnCommentsUrl);
                              }}
                              class="gap-1 hover:opacity-80 active:opacity-70"
                            >
                              <Text
                                class={
                                  (isNonChineseText(displayTitle())
                                    ? activeEnglishFontFamily()
                                    : sipSettings().fontFamily) === "PingFang SC"
                                    ? "text-[25px] leading-[35px] font-semibold tracking-tight text-foreground"
                                    : "text-[27px] leading-[38px] tracking-tight text-foreground"
                                }
                                style={{
                                  fontFamily: isNonChineseText(displayTitle())
                                    ? activeEnglishFontFamily()
                                    : activeFontFamily(),
                                }}
                              >
                                {displayTitle()}
                              </Text>
                              <If
                                when={
                                  Boolean(art().title) &&
                                  art().title.trim() !== displayTitle().trim()
                                }
                              >
                                <Text class="text-[13px] leading-snug text-muted-foreground">
                                  {art().title}
                                </Text>
                              </If>
                            </View>

                            <View class="flex-row flex-wrap items-center gap-3 pt-0.5">
                              <View class="flex-row items-center gap-1">
                                <Ico icon={ChevronUp} size={13.5} class={SIP_ACCENT.icon} />
                                <Text class="text-[12px] tabular-nums font-medium text-foreground/85">
                                  {`${hm?.likes ?? 0}`}
                                </Text>
                              </View>
                              <View class="flex-row items-center gap-1">
                                <Ico icon={MessageSquare} size={12} class="text-muted-foreground" />
                                <Text class="text-[12px] tabular-nums text-muted-foreground">
                                  {`${hm?.replies ?? 0}`}
                                </Text>
                              </View>
                              <If when={Boolean(hnDomain)}>
                                <View
                                  role="button"
                                  tooltip={<SipTooltip label="在浏览器打开原文链接" placement="top" />}
                                  style={{ cursor: "pointer" }}
                                  onPress={() => {
                                    if (art().link) void openUrl(art().link);
                                  }}
                                  class="flex-row items-center gap-1 hover:opacity-80 active:opacity-70"
                                >
                                  <Ico icon={Link2} size={11.5} class="text-muted-foreground" />
                                  <Text class="text-[12px] text-muted-foreground">{hnDomain}</Text>
                                </View>
                              </If>
                              <Text class="text-[12px] text-muted-foreground">
                                {formatRelativeTime(art().publishedTs)}
                              </Text>
                            </View>
                          </View>
                        );
                      })()}
                    </If>
                  }
                >
                  {(() => {
                    const m = socialMeta()!;
                    const badge = platformBadgeMeta(m.platform);
                    const prep = socialPrepared();
                    const displayHandle = formatDisplaySocialHandle(m.handle, m.author);
                    return (
                      <View
                        testID="article-social-masthead"
                        class="gap-4 pb-5 border-b border-border"
                      >
                        <If when={m.isRepost}>
                          <Text class="text-[11.5px] text-muted-foreground">
                            {m.repostBy ? `↻ ${m.repostBy} 转发` : "↻ 转发动态"}
                          </Text>
                        </If>
                        <View class="flex-row items-center justify-between gap-3">
                          <View class="flex-row items-center gap-3 flex-1 min-w-0">
                            <SocialAvatar
                              avatar={m.avatar}
                              author={m.author}
                              platform={m.platform}
                              size={40}
                              ringBgClass="border-white dark:border-[#111110]"
                            />
                            <View class="flex-1 min-w-0 gap-0.5">
                              <View class="flex-row items-center gap-2">
                                <Text class="line-clamp-1 text-[15px] font-semibold text-foreground">
                                  {m.author}
                                </Text>
                                <View class={`rounded-md px-1.5 py-0.5 ${badge.pillClass}`}>
                                  <Text class={`text-[10.5px] font-medium ${badge.textClass}`}>
                                    {badge.label}
                                  </Text>
                                </View>
                              </View>
                              <If when={displayHandle !== "" || art().publishedTs > 0}>
                                <View class="flex-row items-center gap-1.5">
                                  <If when={displayHandle !== ""}>
                                    <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                                      {displayHandle}
                                    </Text>
                                  </If>
                                  <If when={art().publishedTs > 0}>
                                    <Text class="text-[12px] text-muted-foreground">
                                      {displayHandle ? `· ${formatRelativeTime(art().publishedTs)}` : formatRelativeTime(art().publishedTs)}
                                    </Text>
                                  </If>
                                </View>
                              </If>
                            </View>
                          </View>
                          <If when={Boolean(art().link)}>
                            <View
                              onPress={() => void openUrl(art().link)}
                              role="button"
                              style={{ cursor: "pointer", flexShrink: 0 }}
                              class="flex-row items-center gap-1 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75 px-2.5 py-1.5"
                            >
                              <Ico icon={ExternalLink} size={11.5} class="text-muted-foreground" />
                              <Text class="text-[11.5px] text-muted-foreground">查看原帖</Text>
                            </View>
                          </If>
                        </View>

                        <If when={Boolean(prep?.hasDistinctHeadline && prep.headline)}>
                          <Text
                            class="text-[22px] leading-[32px] font-semibold tracking-tight text-foreground"
                            style={{ fontFamily: activeFontFamily() }}
                          >
                            {prep!.headline}
                          </Text>
                        </If>
                      </View>
                    );
                  })()}
                </If>

                {/* Inline Podcast Audio Bar */}
                <If when={Boolean(art().audioUrl)}>
                  <View class="flex-row items-center justify-between rounded-xl border border-border bg-muted px-4 py-3 gap-3">
                    <View class="flex-row items-center gap-3 flex-1">
                      <View
                        onPress={() => toggleInlineAudio(art().audioUrl!)}
                        role="button"
                        accessibilityLabel={audioActuallyPlaying() ? "暂停音频" : "播放音频"}
                        style={{ cursor: "pointer" }}
                        class="w-8 h-8 rounded-full bg-primary hover:opacity-90 active:opacity-75 items-center justify-center"
                      >
                        <If
                          when={audioLoadingState()}
                          else={
                            <Ico
                              icon={audioActuallyPlaying() ? Pause : Play}
                              size={14}
                              class="text-primary-foreground"
                            />
                          }
                        >
                          <SipSpinner
                            size={14}
                            color={activeThemePalette(colorScheme()).btnFg}
                            trackColor="rgba(128,128,128,0.28)"
                          />
                        </If>
                      </View>
                      <View class="flex-1 gap-0.5">
                        <View class="flex-row items-center gap-1.5">
                          <Ico icon={Headphones} size={12} class="text-muted-foreground" />
                          <Text class="text-[12px] font-medium text-foreground">
                            {audioLoadingState() ? "正在缓冲音频…" : "收听本期音频"}
                          </Text>
                        </View>
                        <Text
                          class="text-[11px] text-muted-foreground"
                          style={{ fontVariant: ["tabular-nums"] }}
                        >
                          {audioDur() > 0
                            ? `${formatDuration(audioTime())} / ${formatDuration(audioDur())}`
                            : "点击直接收听"}
                        </Text>
                      </View>
                    </View>
                    <View
                      onPress={() => void openInMediaBridge(art().link || art().audioUrl!)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg border border-border bg-background hover:bg-accent active:opacity-75 px-3 py-1.5"
                    >
                      <If
                        when={mediaBridgeBusy()}
                        else={<Ico icon={Subtitles} size={13} class={SIP_ACCENT.icon} />}
                      >
                        <SipSpinner size={12} color={SIP_ACCENT.mark} />
                      </If>
                      <Text class="text-[12px] font-medium text-foreground">
                        {mediaBridgeBusy() ? "打开中…" : "在播客页听并转写"}
                      </Text>
                    </View>
                  </View>
                </If>

                {/* Xiaoyuzhou Episode Link Bridge when RSS entry links to xiaoyuzhoufm.com/episode/ without enclosure */}
                <If
                  when={
                    !art().audioUrl &&
                    art().link.toLowerCase().includes("xiaoyuzhoufm.com/episode/")
                  }
                >
                  <View class="flex-row items-center justify-between rounded-xl border border-border bg-muted px-4 py-3 gap-3">
                    <View class="flex-1 gap-0.5">
                      <Text class="text-[13px] font-medium text-foreground">
                        小宇宙播客单集
                      </Text>
                      <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                        点击可在 Sip 音视频工作台直接播放、转写字幕与精读
                      </Text>
                    </View>
                    <View
                      onPress={() => void openInMediaBridge(art().link)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg bg-primary hover:opacity-90 active:opacity-75 px-3 py-1.5"
                    >
                      <If when={mediaBridgeBusy()}>
                        <SipSpinner size={12} color={activeThemePalette(colorScheme()).btnFg} />
                      </If>
                      <Text class="text-[12px] font-medium text-primary-foreground">
                        {mediaBridgeBusy() ? "解析中…" : "打开单集播放"}
                      </Text>
                    </View>
                  </View>
                </If>

                {/* Inline Video Player for clipped/local/direct MP4 videos */}
                <If
                  when={
                    Boolean(art().videoUrl) &&
                    !isSocialArticle() &&
                    art().origin !== "x_bookmark" &&
                    (art().origin === "obsidian" ||
                      /\/vault-asset\b|video\.twimg\.com|\.(?:mp4|m4v|webm|mov|m3u8)(?:$|\?)/i.test(
                        art().videoUrl!
                      ))
                  }
                >
                  <SocialVideoPlayer
                    video={{
                      url: art().videoUrl!,
                      poster: art().image || null,
                    }}
                    originUrl={art().link}
                    title={displayTitle()}
                  />
                </If>

                {/* Inline Video Bridge (Podcast/YouTube only; Social & clipped inline videos use SocialVideoPlayer) */}
                <If
                  when={
                    Boolean(art().videoUrl) &&
                    !isSocialArticle() &&
                    art().origin !== "x_bookmark" &&
                    !(
                      art().origin === "obsidian" ||
                      /\/vault-asset\b|video\.twimg\.com|\.(?:mp4|m4v|webm|mov|m3u8)(?:$|\?)/i.test(
                        art().videoUrl!
                      )
                    )
                  }
                >
                  <View class="flex-row items-center justify-between rounded-xl border border-border bg-muted px-4 py-3 gap-3">
                    <View class="flex-1 gap-0.5">
                      <Text class="text-[13px] font-medium text-foreground">
                        本期包含关联视频
                      </Text>
                      <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                        {art().videoUrl}
                      </Text>
                    </View>
                    <View
                      onPress={() => void openInMediaBridge(art().videoUrl!)}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center gap-1.5 rounded-lg bg-primary hover:opacity-90 active:opacity-75 px-3 py-1.5"
                    >
                      <If
                        when={mediaBridgeBusy()}
                        else={<Ico icon={Subtitles} size={13} class="text-primary-foreground" />}
                      >
                        <SipSpinner size={12} color={activeThemePalette(colorScheme()).btnFg} />
                      </If>
                      <Text class="text-[12px] font-medium text-primary-foreground">
                        {mediaBridgeBusy() ? "解析中…" : "在视频页观看并转写"}
                      </Text>
                    </View>
                  </View>
                </If>

                {/* Visual-first Gallery when platform displayHint is visual (e.g. Xiaohongshu) */}
                <If
                  when={(() => {
                    const m = socialMeta();
                    return (
                      isSocialArticle() &&
                      Boolean(m) &&
                      platformBadgeMeta(m!.platform).displayHint === "visual" &&
                      sipSettings().showImages &&
                      m!.images.length > 0
                    );
                  })()}
                >
                  {(() => {
                    const m = socialMeta()!;
                    return (
                      <AdaptiveMediaGrid
                        images={m.images}
                        title={displayTitle()}
                        originUrl={art().link}
                        maxCount={9}
                        maxSingleHeight={500}
                        testID="social-image-item"
                        onOpen={(idx) => openImageLightbox(m.images, idx, { originUrl: art().link })}
                      />
                    );
                  })()}
                </If>

                {/* Dedicated Dual-Core HN Reader (原文正文 默认 | 讨论速读 | 评论区) */}
                <If
                  when={isHnArticle() && Boolean(socialMeta())}
                  else={
                    <>
                {/* Native TextView / Bilingual Line-by-Line Body with persistent colored highlights */}
                <If
                  when={
                    articleLoading() &&
                    !art().rewriteBody &&
                    !art().translationMd &&
                    visibleArticleTextLength(art().contentHtml) < 120
                  }
                  else={
                    <If
                      when={
                        isForeignBody() &&
                        bilingualMode() !== "orig" &&
                        articleVersion() === "original"
                      }
                      else={
                        <TextView
                          document={highlightedDoc()}
                          ref={(ref: TextViewRef) => { passageRef = ref; }}
                          searchMatches={passageMatch() ? [{ start: passageMatch()!.start, end: passageMatch()!.end }] : []}
                          currentSearchMatch={passageMatch() ? 0 : null}
                          selectable
                          links="open"
                          contextMenu={articleContextMenu()}
                          onSelectionChange={handleSelectionChange}
                          onContextMenuSelect={handleTextContextMenu}
                          onImagePress={({ image }) =>
                            openDocumentImageLightbox(
                              preparedArticleDoc()?.images ?? [],
                              image.src,
                              activeArticle()?.link
                            )
                          }
                          styles={editorialTextStyles()}
                          class="text-foreground"
                        />
                      }
                    >
                      <If when={Boolean(bilingualError()) && !bilingualBusy()}>
                        <View
                          testID="bilingual-error-banner"
                          class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-muted/65 px-3.5 py-2.5 mb-3"
                        >
                          <Text class="text-[12px] text-muted-foreground flex-1">
                            {bilingualError()!}
                          </Text>
                          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                            <SipButton
                              size="xs"
                              variant="primary"
                              icon={RefreshCw}
                              label="重试"
                              testID="bilingual-error-retry-btn"
                              onPress={() => runBilingualTranslation("retry")}
                            />
                            <SipButton
                              size="xs"
                              variant="secondary"
                              label="AI 设置"
                              onPress={() => openSettingsPage("ai")}
                            />
                            <SipButton
                              size="xs"
                              variant="ghost"
                              label="仅看原文"
                              onPress={() => bilingualMode.set("orig")}
                            />
                          </View>
                        </View>
                      </If>
                      <BilingualArticleBody
                        rawHtml={rawOriginalHtml}
                        format={rawBodyFormat}
                        baseUrl={() => art().link}
                        origPlainText={() => {
                          const prepared = preparedArticleDoc();
                          return prepared ? extractDocumentPlainText(prepared.doc) : "";
                        }}
                        translations={bilingualMap}
                        mode={bilingualMode}
                        order={() => sipSettings().bilingualOrder ?? "orig-first"}
                        style={() => sipSettings().bilingualStyle ?? "subtle"}
                        busy={bilingualBusy}
                        difficultWords={scannedWords}
                        fontFamily={activeFontFamily}
                        fontSize={() => sipSettings().fontSize}
                        lineHeight={() => sipSettings().lineHeight}
                        highlights={articleHighlights}
                        textStyles={editorialTextStyles}
                        contextMenu={articleContextMenu}
                        onSelectionChange={handleSelectionChange}
                        onContextMenuSelect={handleTextContextMenu}
                      />
                    </If>
                  }
                >
                  <SipArticleSkeleton />
                </If>

                {/* Auto-Fulltext Hydration Progress & Manual Recovery Strip (RSS / Briefing / Qiaomu) */}
                <If
                  when={
                    articleVersion() === "original" &&
                    fulltextLoadingArticleId() === art().id
                  }
                >
                  <View
                    testID="article-fulltext-loading-banner"
                    class="flex-row items-center gap-2.5 rounded-xl border border-border bg-muted/60 px-4 py-2.5"
                  >
                    <SipSpinner size={13} color={SIP_ACCENT.mark} />
                    <Text class="text-[12.5px] text-muted-foreground">
                      正在从原网页提取完整正文…
                    </Text>
                  </View>
                </If>
                <If
                  when={
                    articleVersion() === "original" &&
                    fulltextLoadingArticleId() !== art().id &&
                    isWebArticleEligibleForFulltext(art()) &&
                    (needsFulltextEnrichment(art()) || Boolean(fulltextErrorById()[art().id]))
                  }
                >
                  <View
                    testID="article-fulltext-banner"
                    class="flex-row items-center justify-between gap-3 rounded-xl border border-border bg-muted/60 px-4 py-3"
                  >
                    <Text class="text-[12.5px] text-muted-foreground flex-1">
                      {fulltextErrorById()[art().id] ||
                        "当前订阅源仅提供了封面图或简短摘要，可尝试提取原网页完整正文。"}
                    </Text>
                    <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                      <SipButton
                        size="xs"
                        variant="primary"
                        icon={RefreshCw}
                        label={fulltextErrorById()[art().id] ? "重试提取" : "抓取原文全文"}
                        testID="article-fetch-fulltext-btn"
                        onPress={() => void hydrateArticleFulltext(art(), { force: true })}
                      />
                      <SipButton
                        size="xs"
                        variant="secondary"
                        icon={ExternalLink}
                        label="打开原文"
                        onPress={() => void openUrl(art().link)}
                      />
                    </View>
                  </View>
                </If>

                {/* Weibo Truncated Longtext Expand Card (when auto-hydration failed or needs login) */}
                <If
                  when={
                    isSocialArticle() &&
                    socialMeta()?.platform === "weibo" &&
                    Boolean(socialMeta()?.truncated) &&
                    articleVersion() === "original"
                  }
                >
                  <View
                    testID="weibo-truncated-banner"
                    class="rounded-xl border border-border bg-muted/60 px-4 py-3 gap-2"
                  >
                    <View class="flex-row items-center justify-between gap-3">
                      <Text class="text-[12.5px] text-muted-foreground flex-1">
                        该条微博为长文，当前仅展示前段摘要
                      </Text>
                      <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
                        <View
                          testID="weibo-expand-fulltext-btn"
                          onPress={() => void handleHydrateWeibo()}
                          role="button"
                          style={{
                            cursor: hydratingWeibo() ? "default" : "pointer",
                            opacity: hydratingWeibo() ? 0.72 : 1,
                          }}
                          class="flex-row items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 hover:opacity-90 active:opacity-75"
                        >
                          <If
                            when={hydratingWeibo()}
                            else={
                              <Ico
                                icon={RefreshCw}
                                size={12}
                                class="text-primary-foreground"
                              />
                            }
                          >
                            <SipSpinner
                              size={12}
                              color={activeThemePalette(colorScheme()).btnFg}
                            />
                          </If>
                          <Text class="text-[12px] font-medium text-primary-foreground">
                            {hydratingWeibo() ? "正在加载全文…" : "展开完整微博"}
                          </Text>
                        </View>
                        <If when={Boolean(art().link)}>
                          <View
                            onPress={() => void openUrl(art().link)}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="flex-row items-center gap-1 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75 px-2.5 py-1.5"
                          >
                            <Ico icon={ExternalLink} size={11.5} class="text-muted-foreground" />
                            <Text class="text-[12px] text-muted-foreground">查看原帖</Text>
                          </View>
                        </If>
                      </View>
                    </View>
                    <If when={Boolean(weiboHydrateError())}>
                      <Text class="text-[11.5px] text-destructive">
                        {weiboHydrateError()!}
                      </Text>
                    </If>
                  </View>
                </If>

                {/* Social Media Video, Gallery, Link Cards & Collapsible Quoted Post (Zero left vertical bars!) */}
                <If when={isSocialArticle() && Boolean(socialMeta())}>
                  {(() => {
                    const m = socialMeta()!;
                    const q = m.quoted;
                    const resolvedVideo =
                      m.video ??
                      (art().videoUrl
                        ? { url: art().videoUrl!, poster: m.images[0] || art().image || null }
                        : null);
                    const allLinks =
                      m.links && m.links.length > 0
                        ? m.links
                        : m.linkCard
                          ? [m.linkCard]
                          : [];
                    const qLong = Boolean(q && (q.text.length > 120 || q.images.length > 0 || Boolean(q.video)));
                    const qExpanded = expandedQuoteId() === art().id;
                    const qZh = q?.text ? quotedZhMap()[q.text.trim()] : undefined;
                    return (
                      <View class="gap-4">
                        {/* Native Inline Video / GIF Player */}
                        <If when={Boolean(resolvedVideo)}>
                          <SocialVideoPlayer video={resolvedVideo!} originUrl={art().link} title={displayTitle()} />
                        </If>

                        {/* Image Gallery with Click-to-Zoom Lightbox (non-visual platforms) */}
                        <If
                          when={
                            sipSettings().showImages &&
                            m.images.length > 0 &&
                            platformBadgeMeta(m.platform).displayHint !== "visual"
                          }
                        >
                          <AdaptiveMediaGrid
                            images={m.images}
                            title={displayTitle()}
                            originUrl={art().link}
                            maxCount={9}
                            maxSingleHeight={480}
                            testID="social-image-item"
                            onOpen={(idx) => openImageLightbox(m.images, idx, { originUrl: art().link })}
                          />
                        </If>

                        {/* External Link Cards with Inline Full-Text Reader */}
                        <Each of={allLinks}>
                          {(lc) => {
                            const isExpanded = () => expandedLinkUrl() === lc().url;
                            const isFetching = () => fetchingLinkUrl() === lc().url;
                            const toggleFulltext = async () => {
                              if (isExpanded()) {
                                expandedLinkUrl.set(null);
                                expandedLinkHtml.set("");
                                return;
                              }
                              if (isFetching() || fetchingLinkUrl()) return;
                              const targetId = art().id;
                              fetchingLinkUrl.set(lc().url);
                              try {
                                const res = await sipApi.fetchArticleFulltext(lc().url);
                                if (activeArticle()?.id !== targetId) return;
                                const html = res?.contentHtml?.trim() || "<p>未能提取外链正文，请点击「原链接」查看。</p>";
                                expandedLinkUrl.set(lc().url);
                                expandedLinkHtml.set(html);
                              } catch (err) {
                                if (activeArticle()?.id === targetId) {
                                  notify(`抓取外链正文失败：${String(err)}`, "error");
                                }
                              } finally {
                                if (fetchingLinkUrl() === lc().url) {
                                  fetchingLinkUrl.set(null);
                                }
                              }
                            };
                            return (
                              <View
                                class="rounded-2xl border border-border bg-secondary p-3.5 gap-3"
                                onContextMenu={(ev) => {
                                  const targetUrl = lc().url;
                                  if (!targetUrl) return;
                                  void Menu.popup(
                                    [
                                      { label: "抓取", onSelect: () => void clipExternalLinkToFolder(targetUrl) },
                                      { label: "打开链接", onSelect: () => void openUrl(targetUrl) },
                                      { label: "复制链接", onSelect: () => { void Clipboard.write({ text: targetUrl }); notify("已复制链接"); } },
                                    ],
                                    ev.pagePosition,
                                  );
                                }}
                              >
                                <View class="flex-row items-center gap-3.5">
                                  <If when={Boolean(lc().thumb)}>
                                    <Image
                                      src={lc().thumb!}
                                      class="rounded-xl object-cover bg-muted"
                                      style={{ width: 64, height: 64, flexShrink: 0 }}
                                    />
                                  </If>
                                  <View class="flex-1 min-w-0 gap-1">
                                    <View class="flex-row items-center gap-1.5">
                                      <Ico icon={Link2} size={11} class="text-muted-foreground" />
                                      <Text class="text-[11px] text-muted-foreground">{lc().domain || "外链"}</Text>
                                    </View>
                                    <Text class="line-clamp-2 text-[14px] font-medium text-foreground">
                                      {lc().title || lc().url}
                                    </Text>
                                    <If when={Boolean(lc().description)}>
                                      <Text class="line-clamp-2 text-[12px] text-muted-foreground">
                                        {lc().description}
                                      </Text>
                                    </If>
                                  </View>
                                  <View class="flex-col items-end gap-1.5" style={{ flexShrink: 0 }}>
                                    <View
                                      testID="social-link-reader-btn"
                                      onPress={() => void toggleFulltext()}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-lg border border-border bg-card hover:bg-accent active:opacity-75 px-2.5 py-1"
                                    >
                                      <If when={isFetching()} else={<Ico icon={Languages} size={11} class={SIP_ACCENT.icon} />}>
                                        <SipSpinner size={11} color={SIP_ACCENT.mark} />
                                      </If>
                                      <Text class="text-[11px] font-medium text-foreground">
                                        {isFetching() ? "抓取中…" : isExpanded() ? "收起全文" : "抓全文阅读"}
                                      </Text>
                                    </View>
                                    <View
                                      onPress={() => void openUrl(lc().url)}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-lg px-2 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:opacity-75"
                                    >
                                      <Text class="text-[11px] text-muted-foreground">原链接</Text>
                                      <Ico icon={ExternalLink} size={10} class="text-muted-foreground" />
                                    </View>
                                  </View>
                                </View>
                                <If when={isExpanded() && expandedLinkHtml() !== ""}>
                                  {(() => {
                                    const linkDoc = computed(() => TextView.parseHtml(expandedLinkHtml()));
                                    const preparedLink = computed(() => prepareDocumentImages(
                                      linkDoc(), { baseUrl: lc().url, colors: activeThemePalette() }
                                    ));
                                    return (
                                      <View
                                        testID="social-link-fulltext"
                                        class="pt-3 border-t border-border"
                                      >
                                        <TextView
                                          document={preparedLink().doc}
                                          selectable
                                          links="open"
                                          contextMenu={articleContextMenu()}
                                          onContextMenuSelect={handleTextContextMenu}
                                          onImagePress={({ image }) =>
                                            openDocumentImageLightbox(
                                              preparedLink().images,
                                              image.src,
                                              lc().url
                                            )
                                          }
                                          styles={editorialTextStyles()}
                                          class="text-foreground"
                                        />
                                      </View>
                                    );
                                  })()}
                                </If>
                              </View>
                            );
                          }}
                        </Each>

                        {/* Collapsible Quoted Post Attachment (Zero left vertical accent bar!) */}
                        <If when={Boolean(q)}>
                          <View
                            testID="social-quote-card"
                            class="rounded-xl border border-border bg-sidebar p-4 gap-2.5"
                          >
                            <View class="flex-row items-center justify-between gap-2">
                              <View class="flex-row items-center gap-1.5 flex-1 min-w-0 overflow-hidden">
                                <View class="rounded bg-muted px-1.5 py-0.5" style={{ flexShrink: 0 }}>
                                  <Text class="text-[10.5px] font-medium text-muted-foreground">
                                    引用原帖
                                  </Text>
                                </View>
                                <Text class="line-clamp-1 text-[12.5px] font-semibold text-foreground">
                                  {q!.author}
                                </Text>
                                <If when={Boolean(q!.handle)}>
                                  <Text class="line-clamp-1 text-[11.5px] text-muted-foreground flex-1 min-w-0">
                                    {q!.handle}
                                  </Text>
                                </If>
                              </View>
                              <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                                <If when={m.platform === "weibo" && Boolean(q!.truncated)}>
                                  <View
                                    testID="weibo-expand-quote-btn"
                                    onPress={() => void handleHydrateWeibo()}
                                    role="button"
                                    style={{
                                      cursor: hydratingWeibo() ? "default" : "pointer",
                                      opacity: hydratingWeibo() ? 0.72 : 1,
                                    }}
                                    class="flex-row items-center gap-1 rounded-md bg-background border border-border px-2 py-0.5 hover:bg-accent active:opacity-75"
                                  >
                                    <If when={hydratingWeibo()}>
                                      <SipSpinner size={10} color={SIP_ACCENT.mark} />
                                    </If>
                                    <Text class="text-[11px] font-medium text-sip-accent">
                                      {hydratingWeibo() ? "加载中…" : "展开完整引用"}
                                    </Text>
                                  </View>
                                </If>
                                <If when={qLong}>
                                  <View
                                    testID="social-quote-toggle"
                                    onPress={() =>
                                      expandedQuoteId.set(qExpanded ? null : art().id)
                                    }
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="rounded-md bg-background border border-border px-2 py-0.5 hover:bg-accent active:opacity-75"
                                  >
                                    <Text class="text-[11px] font-medium text-sip-accent">
                                      {qExpanded ? "收起引用" : `展开（${q!.text.length}字）`}
                                    </Text>
                                  </View>
                                </If>
                                <If when={Boolean(q!.url)}>
                                  <View
                                    onPress={() => void openUrl(q!.url!)}
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="flex-row items-center gap-0.5 rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                                  >
                                    <Text class="text-[11px] text-muted-foreground">原帖</Text>
                                    <Ico icon={ExternalLink} size={10} class="text-muted-foreground" />
                                  </View>
                                </If>
                              </View>
                            </View>

                            <If when={Boolean(q!.text)}>
                              <Text
                                class={
                                  qLong && !qExpanded
                                    ? "line-clamp-3 text-[13.5px] leading-[21px] text-muted-foreground"
                                    : "text-[13.5px] leading-[22px] text-foreground/85"
                                }
                              >
                                {q!.text}
                              </Text>
                            </If>

                            <If when={Boolean(qZh) && bilingualMode() !== "orig"}>
                              <View class="pt-2 border-t border-border/60 gap-0.5">
                                <Text class="text-[10.5px] font-medium text-sip-accent">
                                  引用译文
                                </Text>
                                <Text class="text-[13px] leading-[21px] text-[#3C3934] dark:text-[#D5D0C6]">
                                  {qZh}
                                </Text>
                              </View>
                            </If>

                            <If when={(!qLong || qExpanded) && Boolean(q!.video)}>
                              <SocialVideoPlayer
                                video={q!.video!}
                                compact
                                originUrl={q!.url || art().link}
                                title={q!.author ? `${q!.author} - ${displayTitle()}` : displayTitle()}
                              />
                            </If>

                            <If when={(!qLong || qExpanded) && q!.images.length > 0}>
                              <View class="pt-1">
                                <AdaptiveMediaGrid
                                  images={q!.images}
                                  title={q!.author ? `${q!.author} - ${displayTitle()}` : displayTitle()}
                                  originUrl={q!.url || art().link}
                                  maxCount={4}
                                  maxSingleHeight={240}
                                  compact
                                  onOpen={(idx) =>
                                    openImageLightbox(q!.images, idx, {
                                      originUrl: q!.url || art().link,
                                    })
                                  }
                                />
                              </View>
                            </If>
                          </View>
                        </If>
                      </View>
                    );
                  })()}
                </If>
                    </>
                  }
                >
                  <HnReaderPane
                    article={art}
                    meta={() => socialMeta()!}
                    displayTitle={displayTitle}
                    rawOriginalHtml={rawOriginalHtml}
                    isForeignBody={isForeignBody}
                    bilingualMode={bilingualMode}
                    bilingualMap={bilingualMap}
                    bilingualBusy={bilingualBusy}
                    activeFontFamily={activeFontFamily}
                    articleHighlights={articleHighlights}
                    highlightedDoc={highlightedDoc}
                    editorialTextStyles={editorialTextStyles}
                    articleContextMenu={articleContextMenu}
                    onSelectionChange={handleSelectionChange}
                    onContextMenuSelect={handleTextContextMenu}
                    onOpenInMedia={openInMediaBridge}
                    mediaBridgeBusy={mediaBridgeBusy}
                    onAskFollowUp={(q) => {
                      inspectorVisible.set(true);
                      inspectorTab.set("ai");
                      void submitAiQuestion(q);
                    }}
                    onImagePress={({ image }) =>
                      openDocumentImageLightbox(
                        preparedArticleDoc()?.images ?? [],
                        image.src,
                        art().link
                      )
                    }
                  />
                </If>

                {/* Fallback Media Gallery / Video for unhydrated legacy X Bookmarks */}
                <If
                  when={
                    art().origin === "x_bookmark" &&
                    !socialMeta() &&
                    (Boolean(art().videoUrl) ||
                      (sipSettings().showImages && xBookmarkFallbackImages().length > 0))
                  }
                >
                  <View class="gap-4">
                    <If when={Boolean(art().videoUrl)}>
                      <SocialVideoPlayer
                        video={{
                          url: art().videoUrl!,
                          poster: xBookmarkFallbackImages()[0] || art().image || null,
                        }}
                        originUrl={art().link}
                        title={displayTitle()}
                      />
                    </If>
                    <If when={sipSettings().showImages && xBookmarkFallbackImages().length > 0}>
                      <AdaptiveMediaGrid
                        images={xBookmarkFallbackImages()}
                        title={displayTitle()}
                        originUrl={art().link}
                        maxCount={9}
                        maxSingleHeight={500}
                        testID="x-bookmark-image-item"
                        onOpen={(idx) =>
                          openImageLightbox(xBookmarkFallbackImages(), idx, {
                            originUrl: art().link,
                          })
                        }
                      />
                    </If>
                  </View>
                </If>

                {/* Primary End-of-Article Active Recall ("记忆闪电") */}
                <AmbientRecallEndSection
                  connections={ambientConnections}
                  refining={ambientRefining}
                  engine={ambientEngine}
                  aiReady={ambientAiReady}
                  openingKey={openingAmbientKey}
                  onOpenSource={openAmbientSource}
                  onCompareWithAi={compareAmbientWithAi}
                  onDismiss={dismissAmbientItem}
                  onRefresh={refreshAmbientConnections}
                  onCopied={() => notify("已带出处复制")}
                />

                <ArticleEnd article={art} narrow={() => readerWidth() < 520}
                  top={scrollToTop} returnToWalk={isFromWalk} />
              </View>
            )}
          </If>
        </Scroll>
        <ReadingProgress id="article-progress" enabled={!!activeArticle() && !articleLoading()}
          state={progress} surface={surface()} />
      </View>

        <If when={selectedText().length > 0 && Boolean(activeArticle())}>
          <Overlay anchor={selectionAnchor()} placement="top" align="center" offset={8} margin={12}
            onPressOutside={dismissSelection} onCancel={dismissSelection}>
            <View onMouseEnter={()=>{pillHovered=true;cancelDismissTimer();}} onMouseLeave={()=>{pillHovered=false;}}>
              <SelectionBar prefix="article" passage={passage} matchedHighlight={matchedArticleHighlight} close={dismissSelection} ask={askSelectedText}
                read={()=>{const t=selectedText();dismissSelection();if(t)startArticleReadAloud({selectionText:t});}}
                noteOpen={selectionNoteOpen} hold={v=>{savingSelection.set(v);if(!v)selectionNoteOpen.set(false);}}
                afterNote={() => {
                  if (!notesEnabled()) return;
                  inspectorVisible.set(true);
                  inspectorTab.set("notes");
                }}
                canLookup={/[a-zA-Z]/.test(selectedText())}/>
            </View>
          </Overlay>
        </If>
      </View>

      {/* 文章伴读栏保留 AI 对话，卡片和笔记各自读取文章偏好。 */}
      <If when={inspectorVisible() && Boolean(activeArticle())}>
        <Splitter
          testID="splitter-inspector"
          value={fittedInspector}
          min={INSPECTOR_MIN_WIDTH}
          max={maxInspector}
          defaultValue={INSPECTOR_DEFAULT_WIDTH}
          edge={inspectorLeft() ? "right" : "left"}
          onChange={(w) => inspectorWidth.set(Math.max(INSPECTOR_MIN_WIDTH, w))}
          onCommit={(w) => void updateSipTypography({ inspectorWidth: Math.max(INSPECTOR_MIN_WIDTH, w) })}
        />
        <View
          class="bg-sip-companion flex-col relative overflow-hidden"
          testID="article-inspector"
          style={{ width: fittedInspector(), flexShrink: 0 }}
        >
          <View
            desktop={{ windowDrag: true }}
            class="flex-row items-center justify-between gap-2 pr-2.5 border-b border-border"
            style={{
              height: SIP_LAYOUT.TOP_BAR_H,
              paddingLeft: inspectorHasTrafficLights() ? SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT : 10,
            }}
          >
            <View class="flex-row items-center gap-1 flex-1 min-w-0 overflow-hidden">
              <InspectorTabBtn id="ai" label={t("reader.tabAi")} icon={Feather} busy={isThisArticleChatBusy} />
              <If when={cardsEnabled()}>
                <InspectorTabBtn id="cards" label={t("reader.tabCards")} icon={Layers} />
              </If>
              <If when={notesEnabled() || inspectorPage() === "notes"}>
                <InspectorTabBtn id="notes" label={t("reader.tabNotes")} icon={Highlighter} badge={articleNoteCount} />
              </If>
            </View>
            <View class="flex-row items-center gap-0.5 pl-1.5" style={{ flexShrink: 0 }}>
              <View ref={inspectorAaOpenAnchor.ref}
                onPress={() => inspectorAaOpen.update((v) => !v)}
                role="button"
                accessibilityState={{ selected: inspectorAaOpen() }}
                tooltip={<SipTooltip label="伴读栏排版设置" disabled={inspectorAaOpen} />}
                style={{ width: 28, height: 26, flexShrink: 0, cursor: "pointer" }}
                class={
                  inspectorAaOpen()
                    ? "items-center justify-center rounded-md border border-border bg-card active:opacity-75"
                    : "items-center justify-center rounded-md border border-transparent hover:bg-accent active:opacity-75"
                }
              >
                <Text class={inspectorAaOpen() ? "text-[12px] font-semibold text-foreground" : "text-[12px] font-semibold text-muted-foreground"}>Aa</Text>
              </View>
              <View
                testID="article-inspector-swap"
                accessibilityLabel={t(inspectorLeft() ? "media.moveRight" : "media.moveLeft")}
                onPress={() => {
                  void updateCompanionPrefs({ articlePanelLeft: !inspectorLeft() });
                  playSwapMotion();
                }}
                role="button"
                tooltip={<SipTooltip label={() => t(inspectorLeft() ? "media.moveRight" : "media.moveLeft")} />}
                style={{ width: 26, height: 26, flexShrink: 0, cursor: "pointer" }}
                class="items-center justify-center rounded-md border border-transparent hover:bg-accent active:opacity-75"
              >
                <Ico icon={ArrowLeftRight} size={13} class="text-muted-foreground" />
              </View>
              <View
                testID="article-inspector-close"
                accessibilityLabel="收起 AI 助手"
                onPress={() => {
                  inspectorAaOpen.set(false);
                  inspectorVisible.set(false);
                }}
                role="button"
                tooltip={<SipTooltip label="收起 AI 助手" />}
                style={{ width: 26, height: 26, flexShrink: 0, cursor: "pointer" }}
                class="items-center justify-center rounded-md border border-transparent hover:bg-accent active:opacity-75"
              >
                <Ico icon={inspectorLeft() ? PanelLeftClose : PanelRightClose} size={14} class="text-muted-foreground" />
              </View>
            </View>
          </View>

          {/* Independent Inspector Typography Popover (Native Popover Vibrancy) */}
          <If when={inspectorAaOpen()}>
            <Popup anchor={inspectorAaOpenAnchor} close={()=>inspectorAaOpen.set(false)}>
              <View
                class="rounded-xl border border-border bg-card p-3.5 gap-3 shadow-lg"
                style={{ width: 282 }}
              >
                <View class="flex-row items-center justify-between pb-1 border-b border-border">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      伴读栏排版
                    </Text>
                    <Text class="text-[10px] text-muted-foreground">独立于正文</Text>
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
                  onBeforeOpenModal={() => inspectorAaOpen.set(false)}
                />
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字号</Text>
                  <View class="flex-row items-center gap-2">
                    <View
                      onPress={() =>
                        void updateCompanionPrefs({
                          chatFontSize: Math.max(12, companionPrefs().chatFontSize - 1),
                        })
                      }
                      role="button"
                      style={{ cursor: "pointer" }}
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
                          chatFontSize: Math.min(20, companionPrefs().chatFontSize + 1),
                        })
                      }
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded-md border border-border hover:bg-accent px-2.5 py-0.5"
                    >
                      <Text class="text-[12px] text-foreground">A+</Text>
                    </View>
                  </View>
                </View>
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">行高</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <Each
                      of={[
                        { v: 1.48, label: "紧凑" },
                        { v: 1.68, label: "舒适" },
                        { v: 1.92, label: "舒展" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ chatLineHeight: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().chatLineHeight - opt().v) < 0.08
                              ? "rounded-md bg-background px-2.5 py-0.5"
                              : "rounded-md px-2.5 py-0.5"
                          }
                        >
                          <Text class="text-[11px] text-foreground">
                            {opt().label}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">段距</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <Each
                      of={[
                        { v: 0.5, label: "紧凑" },
                        { v: 0.8, label: "适中" },
                        { v: 1.2, label: "宽裕" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ chatParaSpacing: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().chatParaSpacing - opt().v) < 0.1
                              ? "rounded-md bg-background px-2.5 py-0.5"
                              : "rounded-md px-2.5 py-0.5"
                          }
                        >
                          <Text class="text-[11px] text-foreground">
                            {opt().label}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
                <View class="flex-row items-center justify-between">
                  <Text class="text-[11px] font-medium text-muted-foreground">字距</Text>
                  <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
                    <Each
                      of={[
                        { v: 0, label: "标准" },
                        { v: 0.35, label: "微松" },
                        { v: 0.8, label: "舒展" },
                      ]}
                    >
                      {(opt) => (
                        <View
                          onPress={() => void updateCompanionPrefs({ chatLetterSpacing: opt().v })}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class={
                            Math.abs(companionPrefs().chatLetterSpacing - opt().v) < 0.15
                              ? "rounded-md bg-background px-2.5 py-0.5"
                              : "rounded-md px-2.5 py-0.5"
                          }
                        >
                          <Text class="text-[11px] text-foreground">
                            {opt().label}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              </View>
            </Popup>
          </If>

            {/* Tab 1: AI 对话 (SubCast-style empty intro + real-time streaming replies) */}
            <If when={inspectorPage() === "ai"}>
              <View
                class="flex-1 flex-col overflow-hidden"
                onKeyDown={(e) => {
                  if (
                    articleComposerFocused() ||
                    articleFindOpen() ||
                    articleNoteSelection.active() ||
                    e.defaultPrevented ||
                    e.isComposing ||
                    e.modifiers.platform ||
                    e.modifiers.control ||
                    e.modifiers.alt ||
                    e.key.length !== 1
                  ) {
                    return;
                  }
                  articleComposerInputRef?.focus();
                  articleComposerInputRef?.insertText(e.key);
                }}
              >
                <View class="flex-1 relative overflow-hidden">
                <Scroll
                  ref={articleChatScroll.scrollRef}
                  class="flex-1"
                  smoothWheel
                  scrollEventThrottle={32}
                  contentClass="p-3.5 gap-3"
                  onLayout={articleChatScroll.onViewportLayout}
                  onScroll={articleChatScroll.onScroll}
                  onScrollDragStart={articleChatScroll.onScrollDragStart}
                  onWheel={articleChatScroll.onWheel}
                >
                  <If
                    when={
                      articleChat().length > 0 ||
                      Boolean(
                        articleChatStream() &&
                          articleChatStream()?.articleId === activeArticle()?.id
                      )
                    }
                    else={
                      <If
                        when={hasAiReady()}
                        else={
                          <View class="rounded-2xl border border-border bg-card p-4 gap-3 items-start my-2">
                            <View class="gap-1">
                              <Text class="text-[13.5px] font-semibold text-foreground">
                                连接 AI 模型开始提问
                              </Text>
                              <Text class="text-[12px] text-muted-foreground leading-[19px]">
                                免费双语翻译、Edge 神经朗读与离线查词已开箱可用。连接 DeepSeek / Gemini / OpenAI 或本机 Coding Agent 后，即可就文章内容实时深聊。
                              </Text>
                            </View>
                            <View class="flex-row items-center gap-2 flex-wrap">
                              <SipButton
                                label="去配置 AI 模型"
                                size="sm"
                                variant="primary"
                                onPress={() => openSettingsPage("ai")}
                              />
                              <SipButton
                                label="先看精读示范"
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
                        <AiChatEmptyIntro
                          kind="article"
                          disabled={() => Boolean(isThisArticleChatBusy() || articleVideoGen.busy())}
                          onSelect={(prompt) => void submitAiQuestion(prompt)}
                          onGenerateVideo={() => articleVideoGen.popoverOpen.set(true)}
                        />
                      </If>
                    }
                  >
                    <Each of={articleChat()}>
                      {(turn, idx) => (
                        <View class="gap-2">
                          <If when={articleChatScroll.unreadStartIndex() === idx()}>
                            <AiNewRowsMarker />
                          </If>
                        <AiSelectableMessageRow
                          rowRef={(r) => {
                            if (idx() === latestArticleUserIdx()) articleChatScroll.anchorRef(r);
                          }}
                          onLayout={(e) => {
                            articleChatScroll.onTurnLayout(idx(), e);
                            if (idx() === latestArticleUserIdx()) articleChatScroll.onAnchorLayout(e);
                          }}
                          selecting={() => articleNoteSelection.active()}
                          selected={() => articleNoteSelection.isSelected(idx())}
                          highlighted={() => highlightedArticleTurnIdx() === idx()}
                          onToggle={(shift) =>
                            articleNoteSelection.toggle(
                              idx(),
                              shift,
                              articleChat().map((_, i) => i)
                            )
                          }
                          onContextEdit={
                            turn().role === "user"
                              ? () => {
                                  aiQuestion.set(turn().content);
                                  articleComposerInputRef?.focus();
                                }
                              : undefined
                          }
                          onContextRewind={
                            turn().role === "user"
                              ? () => void handleRewindArticleTurn(idx())
                              : undefined
                          }
                          rewindFollowingCount={() => Math.max(0, articleChat().length - idx() - 1)}
                          onContextSaveSingle={() =>
                            void saveArticleSingleTurn(idx(), "pair")
                          }
                          onContextMultiSelect={() =>
                            articleNoteSelection.enter([idx()])
                          }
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
                              <View class="gap-1.5">
                                <AiArtifactMessage
                                  markdown={() => turn().content}
                                  cardScope={{
                                    surface: "article",
                                    scopeId: activeArticle()?.id ?? "article",
                                    messageId: `art-${idx()}`,
                                    sourceTitle: activeArticle()?.title,
                                    sourceUrl: activeArticle()?.link,
                                  }}
                                  onDiscussItem={(prompt) => void submitAiQuestion(prompt)}
                                  onEditVideo={runArticleVideoGen}
                                  onOpenImageRedraw={openArticleImageRedraw}
                                  onImageToVideo={handleArticleImageToVideo}
                                  onSelectionChange={handleArticleAnswerSelection}
                                  onImagePress={({ image }) =>
                                    openMarkdownImageLightbox(
                                      turn().content,
                                      image.src,
                                      activeArticle()?.link
                                    )
                                  }
                                  styles={{
                                    root: {
                                      fontSize: companionPrefs().chatFontSize,
                                      lineHeight: Math.round(
                                        companionPrefs().chatFontSize *
                                          companionPrefs().chatLineHeight
                                      ),
                                      fontFamily: resolveFontFamily(companionPrefs().chatFont),
                                      letterSpacing: companionPrefs().chatLetterSpacing,
                                    },
                                    paragraph: {
                                      marginBottom: Math.round(
                                        companionPrefs().chatFontSize *
                                          companionPrefs().chatParaSpacing
                                      ),
                                    },
                                  }}
                                  class="text-foreground"
                                />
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
                                  sources={() => extractAnswerSources(turn().content)}
                                />
                                <If when={!articleNoteSelection.active()}>
                                  <AiAnswerActionBar
                                    modelLabel={() => turn().model || "AI"}
                                    content={() => projectMarkdownWithSipUi(turn().content, "markdown")}
                                    speechContent={() => projectMarkdownWithSipUi(turn().content, "speech")}
                                    drawing={() => aiDrawingTurnIdx() === idx()}
                                    imageRatio={() => articleImageGen.ratio()}
                                    imageStyle={() => articleImageGen.style()}
                                    onDrawDiagram={() =>
                                      openArticleImageCustomize(turn().content, idx())
                                    }
                                    videoGenerating={() => articleVideoGen.busy()}
                                    suggestVideo={() => shouldSuggestVideoForAnswer(turn().content)}
                                    onGenerateVideo={() => articleVideoGen.popoverOpen.set(true)}
                                    onRegenerate={
                                      idx() > 0 && articleChat()[idx() - 1]?.role === "user"
                                        ? () => void submitAiQuestion(articleChat()[idx() - 1]!.content)
                                        : undefined
                                    }
                                    saved={() => articleNoteSelection.wasSaved({ ...turn(), index: idx() })}
                                    onSaveNote={() => void saveArticleSingleTurn(idx(), "pair")}
                                    onSaveAnswerOnly={() => void saveArticleSingleTurn(idx(), "answer_only")}
                                    onAppendDocNote={() => {
                                      const turns = buildArticleSelectableTurns();
                                      const cur = turns[idx()];
                                      if (!cur) return;
                                      const prev = idx() > 0 && turns[idx() - 1]?.role === "user" ? turns[idx() - 1]! : null;
                                      void appendArticleTurnsToDocNote(prev ? [prev, cur] : [cur]);
                                    }}
                                    onEnterMultiSelect={() => articleNoteSelection.enter([idx()])}
                                    readAloudOwnerId={() => `art-chat:${activeArticle()?.id ?? ""}:${idx()}`}
                                    onSaveAllChat={() =>
                                      articleNoteSelection.enter(articleChat().map((_, i) => i))
                                    }
                                  />
                                </If>
                              </View>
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
                        </AiSelectableMessageRow>
                        </View>
                      )}
                    </Each>
                  </If>

                  {/* Live Streaming Assistant Reply */}
                  <If when={isThisArticleChatBusy()}>
                    <If
                      when={Boolean(
                        articleChatStream() &&
                          articleChatStream()?.articleId === activeArticle()?.id &&
                          (articleChatStream()?.text ?? "").length > 0
                      )}
                      else={
                        <AiThinkingPill
                          label={() => "AI 正在结合全文思考…"}
                          steps={() => ["读取当前文章上下文", "流式生成精读回答"]}
                        />
                      }
                    >
                      <View class="self-stretch px-1 py-1.5 gap-1.5">
                        <AiArtifactMessage
                          markdown={() => articleChatStream()?.text ?? ""}
                          streaming={() => true}
                          streamingCaret={<AiStreamCaret />}
                          selectable
                          cardScope={{
                            surface: "article",
                            scopeId: activeArticle()?.id ?? "article",
                            messageId: `art-${articleChat().length}`,
                            sourceTitle: activeArticle()?.title,
                            sourceUrl: activeArticle()?.link,
                            preview: true,
                          }}
                          onDiscussItem={(prompt) => void submitAiQuestion(prompt)}
                          onImagePress={({ image }) =>
                            openMarkdownImageLightbox(
                              articleChatStream()?.text ?? "",
                              image.src,
                              activeArticle()?.link
                            )
                          }
                          styles={{
                            root: {
                              fontSize: companionPrefs().chatFontSize,
                              lineHeight: Math.round(
                                companionPrefs().chatFontSize * companionPrefs().chatLineHeight
                              ),
                              fontFamily: resolveFontFamily(companionPrefs().chatFont),
                              letterSpacing: companionPrefs().chatLetterSpacing,
                            },
                            paragraph: {
                              marginBottom: Math.round(
                                companionPrefs().chatFontSize * companionPrefs().chatParaSpacing
                              ),
                            },
                          }}
                          class="text-foreground"
                        />
                      </View>
                    </If>
                  </If>

                  <If when={articleImageGen.busy()}>
                    <ImageGenProgressBar
                      message={() => articleImageGen.stageMessage()}
                      aspectRatio={() => articleImageGen.currentJob()?.aspectRatio ?? articleImageGen.ratio()}
                    />
                  </If>

                  <If when={Boolean(articleImageGen.failedJob())}>
                    <ImageGenErrorCard
                      message={() => articleImageGen.failedJob()?.error ?? "生图失败"}
                      onRetry={() => void articleImageGen.retry()}
                      onDismiss={() => articleImageGen.dismissError()}
                    />
                  </If>

                  <If when={articleVideoGen.busy()}>
                    <VideoGenProgressBar
                      message={() => articleVideoGen.stageMessage()}
                      progress={articleVideoGen.progress}
                      previewPath={articleVideoGen.previewPath}
                      onCancel={() => void articleVideoGen.cancel()}
                    />
                  </If>

                  <If when={Boolean(articleVideoGen.failedJob())}>
                    <VideoGenErrorCard
                      message={() => articleVideoGen.failedJob()?.error ?? "视频生成失败"}
                      onRetry={() => void articleVideoGen.retry()}
                      onDismiss={() => articleVideoGen.dismissError()}
                    />
                  </If>

                  <If when={articleInterruptedBanner()}>
                    {(banner) => (
                      <AiInterruptedContinueBanner
                        message={() => banner().label}
                        onContinue={() => {
                          const aid = activeArticle()?.id ?? "";
                          if (aid) dismissInterruptedRecovery(`article:${aid}`);
                          articleDismissedContinueKey.set(banner().key);
                          void submitAiQuestion(CONTINUE_GENERATION_PROMPT);
                        }}
                        onDismiss={() => {
                          const aid = activeArticle()?.id ?? "";
                          if (aid) dismissInterruptedRecovery(`article:${aid}`);
                          articleDismissedContinueKey.set(banner().key);
                        }}
                      />
                    )}
                  </If>

                  <If when={!articleNoteSelection.active() && !isThisArticleChatBusy() && articleChat().length > 0}>
                    <AiFollowUpChips
                      suggestions={() => ["用通俗例子再讲一遍", "列出 3 个反方观点", "/视频 把本文核心洞见做成讲解短视频"]}
                      onPick={(p) => void submitAiQuestion(p)}
                    />
                  </If>
                  <View
                    ref={articleChatScroll.bottomRef}
                    onLayout={articleChatScroll.onBottomLayout}
                    style={{ height: 1 }}
                  />
                  <View style={{ height: articleChatScroll.spacerHeight() }} />
                </Scroll>
                <AiMessageNavRail
                  items={() => articleNavItems()}
                  activeTurnIndex={articleChatScroll.activeTurnIndex}
                  onJump={(turnIdx) => flashArticleTurn(turnIdx)}
                />
                <AiPrevQuestionChip
                  target={() =>
                    articleFindOpen() ? null : articleChatScroll.prevQuestionAbove(articleChat())
                  }
                  onJump={(turnIdx) => {
                    articleChatScroll.dismissPrevQuestionForTurn(turnIdx);
                    flashArticleTurn(turnIdx);
                  }}
                />
                <AiChatFindBar
                  open={() => articleFindOpen()}
                  query={() => articleFindQuery()}
                  onQueryChange={(q) => articleFindQuery.set(q)}
                  matchCount={() => articleFindMatches().length}
                  activeIndex={() => articleFindIdx()}
                  onPrev={() => stepArticleFind(-1)}
                  onNext={() => stepArticleFind(1)}
                  onClose={() => {
                    articleFindOpen.set(false);
                    articleFindQuery.set("");
                    articleComposerInputRef?.focus();
                  }}
                />
                <AiScrollToBottomPill
                  testID="article-chat-jump-bottom"
                  visible={articleChatScroll.showJumpPill}
                  streaming={() => isThisArticleChatBusy()}
                  unreadCount={() => articleChatScroll.unreadCount(articleChat().length)}
                  onPress={() => articleChatScroll.jumpToBottom(true)}
                />
                <AiAnswerSelectionPill
                  selection={() => articleAnswerSelection()}
                  onQuoteAsk={(text) => {
                    articleAttachedQuote.set(text);
                    articleComposerInputRef?.focus();
                  }}
                  onSaveNote={(text) => saveArticleSnippetAsNote(text)}
                  onDismiss={() => articleAnswerSelection.set(null)}
                />
                </View>

                <ImageGenSetupDialog
                  open={() => Boolean(imageSetupTarget())}
                  onClose={() => imageSetupTarget.set(null)}
                  mode={() => imageSetupTarget()?.mode ?? "create"}
                  contentTitle={() => displayTitle()}
                  contentKindLabel={() => "文章"}
                  initialStyle={() => imageSetupTarget()?.style ?? articleImageGen.style()}
                  initialRatio={() => imageSetupTarget()?.ratio ?? articleImageGen.ratio()}
                  busy={() => articleImageGen.busy()}
                  onGenerate={({ style, ratio, extraInstruction, saveAsDefault }) => {
                    const target = imageSetupTarget();
                    if (!target) return;
                    imageSetupTarget.set(null);
                    if (saveAsDefault) {
                      articleImageGen.setStyle(style);
                      articleImageGen.setRatio(ratio);
                    }
                    const styleLabel = getImageStylePreset(style).label;
                    const finalPrompt = extraInstruction
                      ? `${target.prompt}\n\n补充要求：${extraInstruction}`
                      : target.prompt;
                    const userLabel =
                      target.mode === "redraw"
                        ? `按「${styleLabel} · ${ratio}」重画信息图`
                        : `按「${styleLabel} · ${ratio}」将上面的回答画成信息图`;
                    void runArticleImageGen(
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
                  open={() => articleVideoGen.popoverOpen()}
                  onClose={() => articleVideoGen.popoverOpen.set(false)}
                  contentTitle={() => displayTitle()}
                  contentKindLabel={() => "文章"}
                  sourceLabel={() => activeArticle()?.contentHtml ? "当前正文" : "摘要或改写稿"}
                  suggestedQuery={() => extractPublicTopicHint(displayTitle())}
                  initialTopicPrompt={() => aiQuestion()}
                  options={() => articleVideoGen.options()}
                  onChange={(patch, o) => articleVideoGen.updateOptions(patch, o)}
                  liveJob={() => articleVideoGen.currentJob()}
                  onCancelJob={() => void articleVideoGen.cancel()}
                  busy={() => articleVideoGen.busy()}
                  onGenerate={({ action, topicPrompt }) => {
                    const defaultPrompt = `请直接基于《${displayTitle()}》这篇文章的原文核心内容，制作一条通俗、有洞见的知识讲解短视频（聚焦原文主旨、关键论据与启发，不要只复述简短对话回复）。`;
                    const finalPrompt = topicPrompt
                      ? `请基于《${displayTitle()}》的原文制作讲解短视频。额外要求：${topicPrompt}`
                      : defaultPrompt;
                    const label = topicPrompt ? `/视频 ${topicPrompt}` : "根据原文生成讲解视频";
                    void runArticleVideoGen(finalPrompt, label, action);
                    if (aiQuestion().trim()) aiQuestion.set("");
                    if (aiChatMode() === "video") aiChatMode.set("ask");
                  }}
                />

                {/* Unified Composer or In-Place WeChat-Style Multi-Select Bar */}
                <If
                  when={articleNoteSelection.active()}
                  else={
                    <View class="flex-col">
                      <AiComposerQueueTray
                        items={articleChatQueue.items}
                        paused={articleChatQueue.paused}
                        onResume={() => {
                          articleChatQueue.resume();
                          if (!isThisArticleChatBusy()) {
                            const next = articleChatQueue.dequeueNext();
                            if (next) {
                              void submitAiQuestion(
                                next.quote ? formatQuotedFollowUp(next.quote, next.text) : next.text
                              );
                            }
                          }
                        }}
                        onClear={() => articleChatQueue.clear()}
                        onMoveUp={(id) => articleChatQueue.moveUp(id)}
                        onRemove={(id) => articleChatQueue.remove(id)}
                        onSendNow={(id) => {
                          const entry = articleChatQueue.pullForEdit(id);
                          if (!entry) return;
                          const aid = activeArticle()?.id ?? "";
                          if (aid) {
                            articleChatQueue.pause();
                            stopActiveArticleChat(aid);
                          }
                          void submitAiQuestion(
                            entry.quote ? formatQuotedFollowUp(entry.quote, entry.text) : entry.text
                          );
                        }}
                        onEdit={(id) => {
                          const entry = articleChatQueue.pullForEdit(id);
                          if (entry) {
                            aiQuestion.set(entry.text);
                            articleAttachedQuote.set(entry.quote ?? null);
                            articleComposerInputRef?.focus();
                          }
                        }}
                      />
                      <AiUnifiedComposer
                        voiceTarget={() => inspectorVisible() && !articleFindOpen() ? activeArticle()?.id ?? "" : ""}
                        scope="article"
                        value={() => aiQuestion()}
                        onChange={(v) => aiQuestion.set(v)}
                        onSubmit={() => void submitAiQuestion()}
                        onStop={handleStopArticleChat}
                        onQueueSubmit={queueArticleDraft}
                        onSteerSubmit={steerArticleDraft}
                        pastedBlocks={() => articlePastedBlocks()}
                        onAddPastedBlock={(blk) => articlePastedBlocks.update((prev) => [...prev, blk])}
                        onRemovePastedBlock={(id) =>
                          articlePastedBlocks.update((prev) => prev.filter((b) => b.id !== id))
                        }
                        promptHistory={() => articlePromptHistory()}
                        contextUsage={() => articleContextUsage()}
                        onFocusedChange={(f) => articleComposerFocused.set(f)}
                        onUserTyping={() => articleChatScroll.clearUnread()}
                        placeholder={() => "就这篇文章提问，或让 AI 画图解…"}
                        busy={() => isThisArticleChatBusy()}
                        mode={() => aiChatMode()}
                        onModeChange={(m) => { aiChatMode.set(m); if (m !== "video") articleVideoGen.popoverOpen.set(false); }}
                        ratio={() => articleImageGen.ratio()}
                        onRatioChange={(r) => articleImageGen.setRatio(r)}
                        imageStyle={() => articleImageGen.style()}
                        onImageStyleChange={(s) => articleImageGen.setStyle(s)}
                        onToggleVideoConfig={() => articleVideoGen.popoverOpen.update((v) => !v)}
                        videoConfigOpen={() => articleVideoGen.popoverOpen()}
                        quickPrompts={() => ARTICLE_PROMPTS}
                        onPickPrompt={(p) => void submitAiQuestion(p)}
                        hasTurns={() => articleChat().length > 0}
                        onOpenFind={() => articleFindOpen.set(true)}
                        onEnterMultiSelect={() =>
                          articleNoteSelection.enter(articleChat().map((_, i) => i))
                        }
                        onClear={() => {
                          articleChatQueue.clear();
                          articleAttachedQuote.set(null);
                          articlePastedBlocks.set([]);
                          articleFindOpen.set(false);
                          articleFindQuery.set("");
                          void clearActiveArticleChat();
                          articleChatScroll.resetToBottom();
                        }}
                        attachedQuote={() => articleAttachedQuote()}
                        onClearQuote={() => articleAttachedQuote.set(null)}
                        inputRef={(r) => {
                          articleComposerInputRef = r;
                        }}
                      />
                    </View>
                  }
                >
                  <AiMultiSelectActionBar
                    selectedCount={() => articleNoteSelection.counts(buildArticleSelectableTurns()).total}
                    userCount={() => articleNoteSelection.counts(buildArticleSelectableTurns()).user}
                    assistantCount={() => articleNoteSelection.counts(buildArticleSelectableTurns()).assistant}
                    totalCount={() => articleChat().length}
                    savingMode={() => articleNoteSelection.savingMode()}
                    onSelectAll={() => articleNoteSelection.selectAll(buildArticleSelectableTurns())}
                    onSelectAnswersOnly={() => articleNoteSelection.selectAnswersOnly(buildArticleSelectableTurns())}
                    onMergeSave={() => void saveArticleTurnsMerged()}
                    onAiRefineSave={() => void saveArticleTurnsRefined()}
                    onSaveEach={() => void saveArticleTurnsEach()}
                    onAppendDocNote={() => void appendArticleTurnsToDocNote()}
                    onSharePoster={() => {
                      const pickedIds = new Set(articleNoteSelection.selectedIndices());
                      const picked = buildArticleSelectableTurns().filter((t) =>
                        pickedIds.has(t.index)
                      );
                      if (picked.length === 0) return;
                      openPosterForQuote(
                        buildMultiSelectPosterDraft({
                          turns: picked,
                          sourceTitle: displayTitle(),
                          sourceAuthor:
                            activeArticle()?.sourceName ||
                            "Sip 文章伴读",
                          shareUrl: activeArticle()?.link,
                        })
                      );
                      articleNoteSelection.exit();
                    }}
                    onClose={() => articleNoteSelection.exit()}
                  />
                </If>
              </View>
            </If>

            {/* Tab 2: 文章金句图文卡片 (inline Joka Xiaohongshu PPT with article photos + Lightbox) */}
            <If when={inspectorPage() === "cards"}>
              <MediaCardDeckPanel
                articleId={() => activeArticle()?.id ?? ""}
                article={() => activeArticle()}
                sourceKind="article"
              />
            </If>

            {/* Tab 3: 笔记 (Readwise Reader / Matter-style 3-state Document Note + Lazy Tag Picker + Inline Highlight Marginalia + Ambient Recall) */}
            <If when={inspectorPage() === "notes"}>
              {(() => {
                const panelFs = () => companionPrefs().chatFontSize;
                const panelFont = () => resolveFontFamily(companionPrefs().chatFont);
                const panelLh = () => Math.round(panelFs() * 1.58);
                const metaFs = () => Math.max(11, panelFs() - 2);
                return (
                  <Scroll smoothWheel class="flex-1" contentClass="p-3.5 gap-3">
                    {/* Calm 3-State Document Note + Lazy Tag Picker */}
                    <If when={activeArticle()}>
                      {(art) => {
                        const savedNote = () => (art().docNote ?? "").trim();
                        const isEmptyIdle = () => !docNoteEditing() && !savedNote();
                        const isDoneView = () => !docNoteEditing() && Boolean(savedNote());
                        const suggestedTags = computed(() =>
                          suggestArticleTags(art(), allLabels(), 3)
                        );
                        const filteredTags = computed(() =>
                          filterExistingTags(allLabels(), art().labels ?? [], tagQuery(), 16)
                        );
                        const exactTagExists = computed(() =>
                          hasExactTagMatch(allLabels(), art().labels ?? [], tagQuery())
                        );
                        const savedReceipt = () => {
                          const ts = docNoteSavedAt();
                          if (!ts) return "已记入知识本";
                          return `已记入知识本 · ${Date.now() - ts < 60_000 ? "刚刚" : formatRelativeTime(ts)}`;
                        };

                        const tagsRow = () => (
                          <View class="flex-row flex-wrap items-center gap-1.5">
                            <Each of={art().labels ?? []}>
                              {(lb) => (
                                <View class="flex-row items-center gap-1 rounded-md bg-secondary/80 px-2 py-0.5">
                                  <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                    #{lb()}
                                  </Text>
                                  <View
                                    onPress={() =>
                                      void toggleArticleTag(art().id, art().labels ?? [], lb())
                                    }
                                    role="button"
                                    accessibilityLabel={`移除标签 ${lb()}`}
                                    style={{ cursor: "pointer" }}
                                    class="hover:opacity-70 active:opacity-50"
                                  >
                                    <Ico icon={X} size={10} class="text-muted-foreground" />
                                  </View>
                                </View>
                              )}
                            </Each>
                            <View
                              ref={tagPickerAnchor.ref}
                              testID="doc-note-tag-picker-btn"
                              onPress={() => {
                                tagQuery.set("");
                                tagPickerOpen.update((v) => !v);
                              }}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="flex-row items-center gap-1 rounded-md border border-border/75 bg-background px-2 py-0.5 hover:bg-accent active:opacity-75"
                            >
                              <Ico icon={Tag} size={10.5} class="text-muted-foreground" />
                              <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                + 标签
                              </Text>
                            </View>
                          </View>
                        );

                        return (
                          <View class="gap-2">
                            {/* State 1: Empty & Idle — single quiet prompt row */}
                            <If when={isEmptyIdle()}>
                              <View
                                testID="doc-note-empty-trigger"
                                class="rounded-xl border border-border bg-card px-3.5 py-2.5 gap-2"
                              >
                                <View class="flex-row items-center justify-between gap-2">
                                  <View
                                    onPress={() => {
                                      docNoteDraft.set(articleDocNoteForEdit(art()));
                                      docNoteAutoState.set("idle");
                                      docNoteEditing.set(true);
                                    }}
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="flex-1 flex-row items-center gap-2 py-0.5 hover:opacity-80 active:opacity-65"
                                  >
                                    <Ico icon={PenLine} size={13} class="text-muted-foreground" />
                                    <Text
                                      class="text-muted-foreground"
                                      style={{ fontSize: Math.max(12.5, panelFs() - 1) }}
                                    >
                                      写下本篇笔记或读后感…
                                    </Text>
                                  </View>
                                  <If when={Boolean(art().localPath)}>
                                    <View
                                      onPress={() =>
                                        void openUrl(
                                          `obsidian://open?path=${encodeURIComponent(art().localPath!)}`
                                        )
                                      }
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-md bg-secondary px-2 py-0.5 hover:bg-muted active:opacity-75"
                                    >
                                      <Ico icon={FolderSync} size={10.5} class={SIP_ACCENT.icon} />
                                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                                        Obsidian
                                      </Text>
                                    </View>
                                  </If>
                                </View>
                                {tagsRow()}
                              </View>
                            </If>

                            {/* State 2: Editing — auto-saving draft + explicit 完成 */}
                            <If when={docNoteEditing()}>
                              <View class="rounded-xl border border-sip-dot/28 bg-card p-3 gap-2.5">
                                <View class="rounded-lg bg-background px-2.5 py-2">
                                  <Input
                                    testID="doc-note-editor-input"
                                    value={docNoteDraft()}
                                    multiline
                                    autoFocus
                                    placeholder="写下笔记，支持 Markdown…"
                                    onChange={(e) => {
                                      docNoteDraft.set(e.value);
                                      scheduleDocNoteAutoSave(art().id, e.value);
                                    }}
                                    style={{
                                      minHeight: 88,
                                      fontSize: panelFs(),
                                      lineHeight: panelLh(),
                                      fontFamily: panelFont(),
                                    }}
                                    class="text-foreground"
                                  />
                                </View>
                                {tagsRow()}
                                <View class="flex-row items-center justify-between gap-2 pt-1 border-t border-border/60">
                                  <Text
                                    class="text-muted-foreground"
                                    style={{ fontSize: metaFs() }}
                                  >
                                    {docNoteAutoState() === "saving"
                                      ? "自动保存中…"
                                      : docNoteAutoState() === "saved"
                                        ? "已自动保存草稿"
                                        : "支持 Markdown"}
                                  </Text>
                                  <View class="flex-row items-center gap-1.5">
                                    <View
                                      onPress={() => {
                                        clearDocNoteTimer();
                                        docNoteDirtyArticleId = null;
                                        docNoteDraft.set(articleDocNoteForEdit(art()));
                                        docNoteAutoState.set("idle");
                                        docNoteEditing.set(false);
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="rounded-md px-2.5 py-1 hover:bg-accent active:opacity-75"
                                    >
                                      <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                        取消
                                      </Text>
                                    </View>
                                    <SipButton
                                      testID="doc-note-done-btn"
                                      label="完成"
                                      loadingLabel="保存中…"
                                      loading={() => savingDocNote()}
                                      variant="primary"
                                      size="xs"
                                      onPress={async () => {
                                        clearDocNoteTimer();
                                        docNoteDirtyArticleId = null;
                                        const articleId = art().id;
                                        const epoch = docNoteScopeEpoch;
                                        const draft = docNoteDraft();
                                        const trimmed = draft.trim();
                                        savingDocNote.set(true);
                                        try {
                                          const saved = await saveArticleDocNote(articleId, trimmed);
                                          if (!saved || docNoteScopeEpoch !== epoch || docNoteDraft() !== draft) return;
                                          docNoteDraft.set(trimmed);
                                          docNoteAutoState.set("idle");
                                          docNoteEditing.set(false);
                                          if (trimmed) {
                                            docNoteSavedAt.set(Date.now());
                                            notify("已记入知识本");
                                          }
                                        } finally {
                                          if (docNoteScopeEpoch === epoch) savingDocNote.set(false);
                                        }
                                      }}
                                    />
                                  </View>
                                </View>
                              </View>
                            </If>

                            {/* State 3: Done / View — calm Markdown card + proximity receipt + destination link */}
                            <If when={isDoneView()}>
                              <View
                                testID="doc-note-card"
                                class="rounded-xl border border-border bg-card p-3.5 gap-2.5"
                              >
                                <View class="flex-row items-center justify-between gap-2">
                                  <View class="flex-row items-center gap-1.5">
                                    <Ico icon={Check} size={12.5} class={SIP_ACCENT.text} />
                                    <Text
                                      class={`font-medium ${SIP_ACCENT.text}`}
                                      style={{ fontSize: metaFs() }}
                                    >
                                      {savedReceipt()}
                                    </Text>
                                  </View>
                                  <If when={Boolean(art().localPath)}>
                                    <View
                                      onPress={() =>
                                        void openUrl(
                                          `obsidian://open?path=${encodeURIComponent(art().localPath!)}`
                                        )
                                      }
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-md bg-secondary px-2 py-0.5 hover:bg-muted active:opacity-75"
                                    >
                                      <Ico icon={FolderSync} size={10.5} class={SIP_ACCENT.icon} />
                                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                                        Obsidian
                                      </Text>
                                    </View>
                                  </If>
                                </View>

                                <TextView
                                  markdown={savedNote()}
                                  selectable
                                  styles={{
                                    root: {
                                      fontSize: panelFs(),
                                      lineHeight: panelLh(),
                                      fontFamily: panelFont(),
                                    },
                                    paragraph: {
                                      marginBottom: Math.max(4, Math.round(panelFs() * 0.45)),
                                    },
                                  }}
                                  class="text-foreground"
                                />

                                {tagsRow()}

                                <View class="flex-row items-center justify-between gap-1.5 pt-2 border-t border-border/60">
                                  <View class="flex-row items-center gap-1">
                                    <View
                                      onPress={() => {
                                        docNoteDraft.set(articleDocNoteForEdit(art()));
                                        docNoteAutoState.set("idle");
                                        docNoteEditing.set(true);
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
                                    >
                                      <Ico icon={PenLine} size={11} class="text-muted-foreground" />
                                      <Text class="text-foreground" style={{ fontSize: metaFs() }}>
                                        编辑
                                      </Text>
                                    </View>
                                    <View
                                      testID="doc-note-open-knowledge-btn"
                                      onPress={() =>
                                        void openHighlightFromCommand(`docnote:${art().id}`)
                                      }
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
                                    >
                                      <Ico icon={BookMarked} size={11} class={SIP_ACCENT.text} />
                                      <Text class={SIP_ACCENT.text} style={{ fontSize: metaFs() }}>
                                        在知识本查看
                                      </Text>
                                    </View>
                                  </View>
                                  <View
                                    onPress={() => {
                                      void Clipboard.write({ text: savedNote() });
                                      notify("已复制笔记");
                                    }}
                                    role="button"
                                    accessibilityLabel="复制整篇笔记"
                                    tooltip={<SipTooltip label="复制 Markdown 笔记" />}
                                    style={{ cursor: "pointer" }}
                                    class="p-1.5 rounded-md hover:bg-accent active:opacity-75"
                                  >
                                    <Ico icon={Copy} size={12} class="text-muted-foreground" />
                                  </View>
                                </View>
                              </View>
                            </If>

                            {/* Lazy-User Tag Picker Popup (Picker-First) */}
                            <If when={tagPickerOpen()}>
                              <Popup
                                anchor={tagPickerAnchor}
                                close={() => tagPickerOpen.set(false)}
                              >
                                <View
                                  testID="tag-picker-popup"
                                  class="rounded-xl border border-border bg-card p-3 gap-2.5 shadow-lg"
                                  style={{ width: 264 }}
                                >
                                  <View class="rounded-lg border border-border bg-background px-2.5 py-1.5">
                                    <Input
                                      value={tagQuery()}
                                      autoFocus
                                      placeholder="搜索已有标签或回车新建…"
                                      onChange={(e) => tagQuery.set(e.value)}
                                      onSubmit={async () => {
                                        const clean = tagQuery().trim().replace(/^#/, "");
                                        if (!clean) return;
                                        tagQuery.set("");
                                        await toggleArticleTag(
                                          art().id,
                                          art().labels ?? [],
                                          clean
                                        );
                                      }}
                                      class="text-[12px] text-foreground"
                                    />
                                  </View>

                                  <If when={!tagQuery().trim() && suggestedTags().length > 0}>
                                    <View class="gap-1.5">
                                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                                        推荐标签
                                      </Text>
                                      <View class="flex-row flex-wrap gap-1.5">
                                        <Each of={suggestedTags()}>
                                          {(tg) => (
                                            <View
                                              onPress={() =>
                                                void toggleArticleTag(
                                                  art().id,
                                                  art().labels ?? [],
                                                  tg()
                                                )
                                              }
                                              role="button"
                                              style={{ cursor: "pointer" }}
                                              class="flex-row items-center gap-1 rounded-md bg-sip-dot/12 px-2 py-1 hover:bg-sip-dot/20 active:opacity-75"
                                            >
                                              <Ico icon={Plus} size={10} class={SIP_ACCENT.text} />
                                              <Text class={`text-[11.5px] font-medium ${SIP_ACCENT.text}`}>
                                                {tg()}
                                              </Text>
                                            </View>
                                          )}
                                        </Each>
                                      </View>
                                    </View>
                                  </If>

                                  <If when={filteredTags().length > 0}>
                                    <View class="gap-1.5">
                                      <Text class="text-[10.5px] font-medium text-muted-foreground">
                                        {tagQuery().trim() ? "匹配标签" : "常用已有标签"}
                                      </Text>
                                      <View class="flex-row flex-wrap gap-1.5">
                                        <Each of={filteredTags()}>
                                          {(tg) => {
                                            const active = () =>
                                              (art().labels ?? []).some(
                                                (x) => x.toLowerCase() === tg().toLowerCase()
                                              );
                                            return (
                                              <View
                                                onPress={() =>
                                                  void toggleArticleTag(
                                                    art().id,
                                                    art().labels ?? [],
                                                    tg()
                                                  )
                                                }
                                                role="button"
                                                style={{ cursor: "pointer" }}
                                                class={
                                                  active()
                                                    ? "flex-row items-center gap-1 rounded-md bg-foreground/10 px-2 py-1 active:opacity-75"
                                                    : "flex-row items-center gap-1 rounded-md bg-secondary px-2 py-1 hover:bg-muted active:opacity-75"
                                                }
                                              >
                                                <Text class="text-[11.5px] text-foreground">
                                                  #{tg()}
                                                </Text>
                                                <If when={active()}>
                                                  <Ico
                                                    icon={Check}
                                                    size={10}
                                                    class={SIP_ACCENT.text}
                                                  />
                                                </If>
                                              </View>
                                            );
                                          }}
                                        </Each>
                                      </View>
                                    </View>
                                  </If>

                                  <If when={Boolean(tagQuery().trim()) && !exactTagExists()}>
                                    <View
                                      onPress={async () => {
                                        const clean = tagQuery().trim().replace(/^#/, "");
                                        if (!clean) return;
                                        tagQuery.set("");
                                        await toggleArticleTag(
                                          art().id,
                                          art().labels ?? [],
                                          clean
                                        );
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1.5 rounded-lg bg-secondary px-2.5 py-1.5 hover:bg-muted active:opacity-75"
                                    >
                                      <Ico icon={Plus} size={11.5} class={SIP_ACCENT.text} />
                                      <Text class="text-[12px] text-foreground">
                                        新建标签「{tagQuery().trim().replace(/^#/, "")}」
                                      </Text>
                                    </View>
                                  </If>

                                  <If
                                    when={
                                      !tagQuery().trim() &&
                                      suggestedTags().length === 0 &&
                                      filteredTags().length === 0
                                    }
                                  >
                                    <Text class="text-[11.5px] text-muted-foreground">
                                      输入关键词回车即可创建第一个标签
                                    </Text>
                                  </If>
                                </View>
                              </Popup>
                            </If>
                          </View>
                        );
                      }}
                    </If>

                    <If
                      when={articleHighlights().length > 0}
                      else={
                        <Text
                          class="text-muted-foreground"
                          style={{
                            fontSize: Math.max(12, panelFs() - 1),
                            lineHeight: Math.round(Math.max(12, panelFs() - 1) * 1.55),
                          }}
                        >
                          在左侧正文划选任意句子，点击色点即可原地高亮并自动同步到这里。
                        </Text>
                      }
                    >
                      <Each of={articleHighlights()}>
                        {(h) => {
                          const col = () => parseHighlightColor(h().color, h().note || "");
                          const cleanNote = () => stripHighlightColorTag(h().note || "");
                          const isEditing = () => editingHighlightId() === h().id;
                          return (
                            <View class="rounded-xl border border-border bg-card p-3.5 gap-2.5">
                              <View class={`rounded-lg px-3 py-2 ${col().cardClass}`}>
                                <Text
                                  class="text-foreground"
                                  style={{
                                    fontSize: panelFs(),
                                    lineHeight: panelLh(),
                                    fontFamily: panelFont(),
                                  }}
                                >
                                  {h().quoteOrig}
                                </Text>
                              </View>
                              <If when={isAiCompanionNoteHighlight(h())}>
                                <View class="self-start rounded-full bg-secondary px-2 py-0.5">
                                  <Text class="text-[10.5px] font-medium text-muted-foreground">
                                    {h().timeLabel || AI_NOTE_TAG}
                                  </Text>
                                </View>
                              </If>
                              <If when={!isAiCompanionNoteHighlight(h()) && orphanedHighlightIds().has(h().id)}>
                                <View class="self-start rounded-full bg-muted px-2 py-0.5">
                                  <Text class="text-[10.5px] text-muted-foreground">
                                    原文已变动 · 保留摘录
                                  </Text>
                                </View>
                              </If>

                              {/* Readwise / Matter inline marginalia editor */}
                              <If
                                when={isEditing()}
                                else={
                                  <If when={cleanNote() !== ""}>
                                    <View
                                      onPress={() => {
                                        editingHighlightHeight.set(84);
                                        editingHighlightDraft.set(cleanNote());
                                        editingHighlightId.set(h().id);
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="rounded-lg bg-secondary/75 px-3 py-2 hover:bg-secondary active:opacity-80"
                                    >
                                      <MarkdownNoteView
                                        markdown={cleanNote}
                                        fontSize={() => Math.max(12.5, panelFs() - 1)}
                                        fontFamily={panelFont}
                                      />
                                    </View>
                                  </If>
                                }
                              >
                                <View class="rounded-lg border border-sip-dot/25 bg-background px-2.5 py-2 gap-2">
                                  <Input
                                    value={editingHighlightDraft()}
                                    multiline
                                    autoFocus
                                    placeholder="写下你对这句话的想法，支持多行 Markdown…"
                                    onChange={(e) => editingHighlightDraft.set(e.value)}
                                    onContentSizeChange={(e) =>
                                      editingHighlightHeight.set(
                                        Math.max(84, Math.min(280, Math.ceil(e.size.height) + 18))
                                      )
                                    }
                                    style={{
                                      height: editingHighlightHeight(),
                                      fontSize: Math.max(12, panelFs() - 1),
                                      lineHeight: Math.round(Math.max(12, panelFs() - 1) * 1.52),
                                    }}
                                    class="w-full text-foreground"
                                  />
                                  <View class="flex-row items-center justify-between gap-1.5 pt-1 border-t border-border/60">
                                    <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                      支持 Markdown · 回车换行
                                    </Text>
                                    <View class="flex-row items-center gap-1.5">
                                      <View
                                        onPress={() => editingHighlightId.set(null)}
                                        role="button"
                                        style={{ cursor: "pointer" }}
                                        class="rounded-md px-2 py-0.5 hover:bg-accent active:opacity-75"
                                      >
                                        <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                          取消
                                        </Text>
                                      </View>
                                      <SipButton
                                        label="完成"
                                        loadingLabel="保存中…"
                                        loading={() => savingHighlightNoteId() === h().id}
                                        variant="primary"
                                        size="xs"
                                        onPress={async () => {
                                          savingHighlightNoteId.set(h().id);
                                          try {
                                            const ok = await updateHighlightNoteById(
                                              h().id,
                                              editingHighlightDraft()
                                            );
                                            if (ok) editingHighlightId.set(null);
                                          } finally {
                                            savingHighlightNoteId.set(null);
                                          }
                                        }}
                                      />
                                    </View>
                                  </View>
                                </View>
                              </If>

                              <View class="flex-row items-center justify-between pt-0.5">
                                <HighlightColorDotPicker
                                  highlight={h}
                                  size={8}
                                  showLabel
                                  labelFontSize={metaFs()}
                                  testIDPrefix={`article-hl-color-${h().id}`}
                                />
                                <View class="flex-row items-center gap-1">
                                  <If when={!isEditing()}>
                                    <View
                                      onPress={() => {
                                        editingHighlightHeight.set(84);
                                        editingHighlightDraft.set(cleanNote());
                                        editingHighlightId.set(h().id);
                                      }}
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      class="flex-row items-center gap-1 rounded px-2 py-0.5 hover:bg-accent active:opacity-75"
                                    >
                                      <Ico icon={PenLine} size={11} class="text-muted-foreground" />
                                      <Text class="text-muted-foreground" style={{ fontSize: metaFs() }}>
                                        {cleanNote() ? "改想法" : "写想法"}
                                      </Text>
                                    </View>
                                  </If>
                                  <View
                                    onPress={() =>
                                      openPosterForQuote({
                                        quoteOrig: h().quoteOrig,
                                        quoteZh: h().quoteZh,
                                        showTitle: h().sourceAuthor,
                                        episodeTitle: h().sourceTitle,
                                        timeLabel: h().timeLabel,
                                        shareUrl: h().sourceUrl,
                                      })
                                    }
                                    role="button"
                                    style={{ cursor: "pointer" }}
                                    class="flex-row items-center gap-1 rounded px-2 py-0.5 hover:bg-accent active:opacity-75"
                                  >
                                    <Ico icon={ImageIcon} size={11} class={SIP_ACCENT.text} />
                                    <Text class="text-sip-accent" style={{ fontSize: metaFs() }}>
                                      做海报
                                    </Text>
                                  </View>
                                  <HighlightDeleteAction
                                    highlight={h}
                                    iconSize={11.5}
                                    testIDPrefix={`article-hl-del-${h().id}`}
                                  />
                                </View>
                              </View>
                            </View>
                          );
                        }}
                      </Each>
                    </If>

                    {/* Ambient Connections: Active Recall ("记忆闪电") */}
                    <AmbientRecallSection
                      connections={ambientConnections}
                      refining={ambientRefining}
                      engine={ambientEngine}
                      aiReady={ambientAiReady}
                      openingKey={openingAmbientKey}
                      onOpenSource={openAmbientSource}
                      onCompareWithAi={compareAmbientWithAi}
                      onDismiss={dismissAmbientItem}
                      onRefresh={refreshAmbientConnections}
                      onCopied={() => notify("已带出处复制")}
                      fontSize={panelFs}
                      fontFamily={panelFont}
                    />

                    <If
                      when={noteComposerOpen()}
                      else={
                        <View
                          onPress={() => noteComposerOpen.set(true)}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-row items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#D5D1C7] dark:border-[#33312C] py-2.5 hover:bg-muted/60 active:bg-muted"
                        >
                          <Ico icon={Plus} size={13} class="text-muted-foreground" />
                          <Text class="text-muted-foreground" style={{ fontSize: Math.max(12, panelFs() - 1) }}>
                            记录新摘录
                          </Text>
                        </View>
                      }
                    >
                      <View class="rounded-xl border border-border bg-card p-3 gap-2">
                        <View class="rounded-lg border border-border bg-background px-2.5 py-1.5">
                          <Input
                            value={quoteInput()}
                            multiline
                            autoFocus
                            placeholder="粘贴你划选的关键段落…"
                            onChange={(e) => quoteInput.set(e.value)}
                            style={{ height: 68, fontSize: panelFs() }}
                            class="text-foreground"
                          />
                        </View>
                        <View class="rounded-lg border border-border bg-background px-2.5 py-1.5">
                          <Input
                            value={noteInput()}
                            multiline
                            placeholder="写下思考批注，支持多行 Markdown（可选）…"
                            onChange={(e) => noteInput.set(e.value)}
                            style={{
                              height: 68,
                              fontSize: Math.max(12, panelFs() - 1),
                              lineHeight: Math.round(Math.max(12, panelFs() - 1) * 1.55),
                            }}
                            class="w-full text-foreground"
                          />
                        </View>
                        <View class="flex-row justify-end gap-2">
                          <View
                            onPress={() => noteComposerOpen.set(false)}
                            role="button"
                            style={{ cursor: "pointer" }}
                            class="rounded-md px-2.5 py-1 hover:bg-accent"
                          >
                            <Text class="text-[11px] text-muted-foreground">取消</Text>
                          </View>
                          <View
                            onPress={() => void handleSaveArticleHighlight()}
                            role="button"
                            style={{ cursor: savingManualHighlight() ? "not-allowed" : "pointer" }}
                            class={
                              savingManualHighlight()
                                ? "flex-row items-center gap-1 rounded-md bg-primary/70 px-3 py-1"
                                : "flex-row items-center gap-1 rounded-md bg-primary px-3 py-1 hover:opacity-90 active:opacity-75"
                            }
                          >
                            <If when={savingManualHighlight()}>
                              <SipSpinner size={10} color="#FFFFFF" trackColor="rgba(255,255,255,0.3)" />
                            </If>
                            <Text class="text-[11px] font-medium text-primary-foreground">
                              {savingManualHighlight() ? "保存中…" : "存入知识本"}
                            </Text>
                          </View>
                        </View>
                      </View>
                    </If>
                  </Scroll>
                );
              })()}
            </If>
          </View>
        </If>

    </View>
  );
}
