/**
 * [INPUT]: knowledge 按书查询划线，按编号判定撤销目标。选文存储提供书内浮卡偏好与划线记忆色（resolveHighlightColor）。测试可替换书页画布并发送相同的消息。ReadingProgress 根据阅读偏好控制页脚文字。画布上报位置与翻页原因。backTarget 为书架时，返回原筛选与位置。首次打开从书籍详情读取金句位置。Popup 承载阅读和朗读菜单。FontPicker 提供内置、已导入与本机字体选择并通过 resolveBookWebFont 注入 WKWebView。SelectionBar 复用金句、查词与翻译。传入书页位置和朗读动作。SIP_ACCENT 提供品牌橙。depends on nsh primitives (AudioPlayer, Clipboard, WebView, WebViewRef, cleanup, computed, effect, lifecycle, signal, Text, View), Input from "nsh/base", sipApi, appStore, bookStore, BookReaderInspector, Splitter, SipButton, SipArt, textHighlights, Icons
 * [OUTPUT]: 切换 PDF 圈选、手写、文字与擦除工具。按书保存批注。确认保存封面后刷新缓存。区分本地有声书、同步播放和朗读。页脚目录与顶栏搜索共用伴读栏。切书清空目录并丢弃旧书加载消息。窄窗工具栏换行。阅读区变宽或变窄时重排分页 PDF。双击和生词点击沿用已保存标签。选区快捷键指定本次动作。bookPositionLabel 为流式书保留百分比和能放下的章名。固定版式只显示页码。隐藏页脚文字时保留翻页、跳回和续读。视频单独按书籍 ID、请求 ID 读取 EPUB 当前章，不覆盖问答与选文。仅在前台激活态累计阅读秒数，顶栏阅读计时器默认隐藏（可通过 `bookAppearance.showReadingTimer` 在更多菜单或阅读设置中开关，关闭后后台仍静默累计），并在切书、窗口失活与退出阅读器时强制刷盘未落库的翻页位置与末尾阅读时长后再触发 WebDAV 同步。exports BookReaderWorkspace immersive native-shell ebook reader with embedded WKWebView book canvas (Foliate/PDF.js/TextBook), Quiet HUD, 12 themes + typography popover, anchored SelectionBar, viewport-decoupled Read-Aloud TTS pill with sentence-level CFI/PDF highlight sync, and 4-tab AI/TOC/Notes/Cards Inspector
 * [POS]: Dedicated reading workspace mounted inside SipShell when activeChannel().mode === "book-reader"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { highlightsForSource, highlightById } from "../store/knowledge";
import { sipButtonTransition, sipColorTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { backTarget } from "../store/navigation";
import { Popup, popupAnchor } from "./Popup";
import { SelectionBar, selectionAction } from "./SelectionTools";
import { BookHighlightPopover } from "./HighlightManageControls";
import { findOverlappingHighlight } from "../utils/highlightOverlap";
import { BookSelectionPopover } from "./BookSelectionPopover";
import { TtsTransportBar } from "./TtsTransportBar";
import { createReadingPulse, ReadingProgressText } from "./ReadingProgress";
import { bookPassage, bookPopoverPreference, resolveHighlightColor, wordSource, type BookPopoverMode } from "../store/selection";
import { englishTerm } from "./WordCard";
import { sipTts } from "../utils/ttsController";
import { t } from "../utils/i18n";
import {
  Clipboard,
  cleanup,
  colorScheme,
  computed,
  effect,
  lifecycle,
  openUrl,
  Scroll,
  signal,
  Text,
  View,
  WebView,
  untracked,
  type WebViewProps,type WebViewRef,type ViewRef,type Bounds,Overlay,
} from "nsh";
import { SIP_ACCENT, SIP_LAYOUT } from "../utils/tokens";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  activeChatModel,
  activeChatProviderId,
  deleteHighlightById,
  escapeDismissTick,
  highlights,
  inspectorVisible,
  INSPECTOR_MIN_WIDTH,
  inspectorWidth,
  notify,
  notifyFileSaved,
  takeBrowseStep,
  pendingChatFocus,
  readerReturnStack,
  returnToPreviousArticle,
  saveHighlight,
  sidebarVisible,
  sipSettings,
  unifiedSettings,
  updateSipTypography,
  vocabBook,
} from "../store/appStore";
import {
  activeBookDetail,
  activeBookLoading,
  BOOK_THEMES,
  bookAppearance,
  bookReaderNavTick,
  bookServer,
  books,
  coverCacheBust,
  getLegadoBookBlockReason,
  kindleModalBookId,
  metaScraperBookId,
  openBookReader,
  openBookshelf,
  removeBookFromLibrary,
  scheduleWebDavAutoSync,
  trackBookProgressSave,
  updateBookAppearance,
  updateBookStatusOrMeta,
} from "../store/bookStore";
import type {
  BookAudioState,
  BookBookmark,
  BookChatSession,
  BookGlossaryEntry,
  BookTocItem,
  MacOsVoiceItem,
  PdfMarkupState,
  PdfToolMode,
  SmartAnnotationCandidate,
} from "../types";
import { isNonChineseText } from "../utils/bilingual";
import {
  clampEnglishSizeOffset,
  resolveBookEnglishWebFont,
  resolveBookWebFont,
  resolveEffectiveBookEnglishFont,
  systemFonts,
} from "../utils/fonts";
import { encodeHighlightColor, parseHighlightColor, parseHighlightStyle, stripHighlightColorTag } from "../utils/textHighlights";
import { isNetBookSourcesEnabled } from "../utils/labs";
import { ReaderReturnButton } from "./AmbientRecallCards";
import { BookReadAlongBar } from "./BookReadAlongBar";
import { BookSourceReaderControls } from "./BookSourceReaderControls";
import {
  BookReaderInspector,
  type BookAiContextState,
  type BookSearchHit,
} from "./BookReaderInspector";
import {
  EnglishFontChipStrip,
  EnglishSizeOffsetControl,
  FontChipStrip,
} from "./FontPicker";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Ellipsis,
  Eye,
  EyeOff,
  Feather,
  Headphones,
  Highlighter,
  Ico,
  ImageIcon,
  Languages,
  LayoutList,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  PenLine,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Square,
  Volume2,
  Wifi,
  X,
} from "./Icons";
import { SipLiveEq, SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";
import { Splitter } from "./Splitter";

interface SelectionPayload {
  text: string;
  sentence: string;
  contextBefore?: string;
  contextAfter?: string;
  cfi: string;
  page: number;
  rect: { x: number; y: number; width: number; height: number };
  regionRect?: { x: number; y: number; width: number; height: number };
  imageDataUrl?: string;
  imageBase64?: string;
}

interface TtsSentenceItem {
  id: string;
  text: string;
  cfi: string;
  page: number;
}

function truncateTitle(title: string, max = 20): string {
  const chars = Array.from(title || "");
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : title;
}

// 先保留页码或百分比。剩余宽度按全角字估算，给分隔符和省略号留空。
export function bookPositionLabel(
  position: { page?: number; total: number; chapter: string; fraction: number },
  width: number
): string {
  const { page, total, chapter, fraction } = position;
  if (page !== undefined) return total > 0 ? `${page} / ${total}` : "";
  const percent = `${(Math.min(1, Math.max(0, fraction)) * 100).toFixed(1)}%`;
  const chars = Math.min(24, Math.floor((width - 80) / 12));
  return chapter && chars >= 4 ? `${truncateTitle(chapter, chars)} · ${percent}` : percent;
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function BookReaderWorkspace(props: { canvasComponent?: (props: WebViewProps) => ReturnType<typeof WebView> }) {
  const BookCanvas = props.canvasComponent ?? WebView;
  let webViewRef: WebViewRef | null = null;
  let webViewReady = false;
  let openedBookId = "";
  let progressTimer: ReturnType<typeof setTimeout> | null = null;
  let sessionTickTimer: ReturnType<typeof setInterval> | null = null;
  let activeSessionMeta: {
    id: string;
    title: string;
    foreign: boolean;
    cfi: string;
    fraction: number;
    page: number;
    totalPages: number;
    chapter: string;
  } | null = null;
  let dirtyProgress = false;
  let unflushedSeconds = 0;
  let videoChapterId = 0;
  const pendingVideoChapters = new Map<number, { bookId: string; resolve: (text: string) => void }>();
  let pendingChapterResolver: ((text: string) => void) | null = null;
  const pdfViewMode = signal<"original" | "split" | "reflow" | "translation">("original");
  const layoutModelBusy = signal(false);
  const exportingAnnotatedPdf = signal(false);
  const bookGlossary = signal<BookGlossaryEntry[]>([]);
  const smartCandidates = signal<SmartAnnotationCandidate[]>([]);
  const smartAnnotBusy = signal(false);
  const smartAnnotIntensity = signal<"concise" | "standard" | "detailed">("standard");
  const pdfAnnotBarOpen = signal(false);
  const pdfToolMode = signal<PdfToolMode>("select");
  const pdfInkColor = signal("#D94B4B");
  const pdfInkWidth = signal(3);
  const pdfTextFontSize = signal(14);
  const pdfMarkupHidden = signal(false);
  const pdfMarkupCanUndo = signal(false);
  const pdfMarkupCanRedo = signal(false);
  const highlightUndoStack = signal<Array<{ id: string; bookId: string }>>([]);

  function pushPdfMarkupConfig(patch?: {
    toolMode?: PdfToolMode;
    color?: string;
    strokeWidth?: number;
    fontSize?: number;
    hidden?: boolean;
  }) {
    if (patch?.toolMode) pdfToolMode.set(patch.toolMode);
    if (patch?.color) pdfInkColor.set(patch.color);
    if (patch?.strokeWidth != null) pdfInkWidth.set(patch.strokeWidth);
    if (patch?.fontSize != null) pdfTextFontSize.set(patch.fontSize);
    if (patch?.hidden != null) pdfMarkupHidden.set(patch.hidden);
    postToCanvas({
      type: "setPdfMarkupConfig",
      toolMode: patch?.toolMode ?? pdfToolMode(),
      color: patch?.color ?? pdfInkColor(),
      strokeWidth: patch?.strokeWidth ?? pdfInkWidth(),
      fontSize: patch?.fontSize ?? pdfTextFontSize(),
      hidden: patch?.hidden ?? pdfMarkupHidden(),
    });
  }

  function togglePdfAnnotBar() {
    const next = !pdfAnnotBarOpen();
    pdfAnnotBarOpen.set(next);
    if (!next) {
      pushPdfMarkupConfig({ toolMode: "select" });
    } else if (pdfToolMode() === "select") {
      // Open straight into direct marquee box-select so user never needs Alt!
      pushPdfMarkupConfig({ toolMode: "region" });
    }
  }
  let undoingHighlight = false;
  const currentBookUndoStack = computed(() => {
    const bid = activeBookDetail()?.book?.id;
    if (!bid) return [];
    return highlightUndoStack().filter((entry) => entry.bookId === bid && highlightById(entry.id) !== undefined);
  });
  effect(() => {
    // 空栈时也要订阅列表，首次划线后仍会清理已删除项。
    highlights();
    highlightUndoStack.update((stack) => {
      const pruned = stack.filter((entry) => highlightById(entry.id) !== undefined);
      return pruned.length === stack.length ? stack : pruned;
    });
  });

  function switchPdfViewMode(mode: "original" | "split" | "reflow" | "translation") {
    pdfViewMode.set(mode);
    postToCanvas({ type: "setPdfViewMode", mode });
  }

  // 目录收放改变画布宽度。分页 PDF 重新计算单页或双页，保留当前页与缩放。
  let canvasWidth = 0;
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  function resizeCanvas(width: number) {
    if (canvasWidth === width) return;
    canvasWidth = width;
    clearTimeout(resizeTimer);
    if (!isPdf() || bookAppearance().readMode === "scroll") return;
    const id = loadedBookId();
    resizeTimer = setTimeout(() => {
      if (!id || loadedBookId() !== id || bookAppearance().readMode === "scroll") return;
      const mode = pdfViewMode();
      if (mode === "original" || mode === "split") postToCanvas({ type: "setPdfViewMode", mode });
    }, 120);
  }

  async function ensurePdfLayoutModel() {
    if (layoutModelBusy()) return;
    layoutModelBusy.set(true);
    notify("正在检查/下载本地深度版面模型（PP-DocLayoutV3 · 67MB）…");
    try {
      const res = await sipApi.pdfLayoutModelEnsure();
      notify(`本地深度版面模型已就绪（${res.name}）`);
    } catch (e) {
      notify(`下载版面模型失败：${String(e)}`, "error");
    } finally {
      layoutModelBusy.set(false);
    }
  }

  async function undoLastHighlight() {
    if (undoingHighlight) return;
    const bid = book()?.id;
    const liveStack = currentBookUndoStack();
    if (!bid || !liveStack.length) {
      notify("暂无可撤销的批注操作");
      return;
    }
    const target = liveStack[liveStack.length - 1]!;
    undoingHighlight = true;
    try {
      const ok = await deleteHighlightById(target.id, "已撤销最近一次批注");
      if (ok) {
        highlightUndoStack.update((stack) => stack.filter((entry) => entry.id !== target.id));
      }
    } finally {
      undoingHighlight = false;
    }
  }

  function triggerExportAnnotatedPdf() {
    if (!isPdf() || exportingAnnotatedPdf()) return;
    exportingAnnotatedPdf.set(true);
    notify("正在将批注无损写入 PDF 副本…");
    postToCanvas({ type: "exportAnnotatedPdf", requestId: `pdf-exp-${Date.now()}` });
  }
  const BOOK_TTS_OWNER = "book-reader";

  // ── Core Reader State ──────────────────────────────────────────────────────
  const hudVisible = signal(true);
  const readingPulse = createReadingPulse();
  const loadedBookId = signal("");
  const positionWidth = signal(0);
  const compactFooter = signal(false);
  const focusMode = signal(false);
  const inspectorTab = signal<"ai" | "toc" | "notes" | "cards">("ai");

  effect(() => {
    const bookId = book()?.id;
    const focus = pendingChatFocus();
    if (!bookId || !focus) return;
    if (focus === `book:${bookId}`) {
      inspectorVisible.set(true);
      inspectorTab.set("ai");
      pendingChatFocus.set(null);
    }
  });
  const isPdf = signal(false);
  const fixedPages = signal(false);
  const pdfZoom = signal(1.0);
  const toc = signal<BookTocItem[]>([]);
  const bookmarks = signal<BookBookmark[]>([]);
  const chats = signal<BookChatSession[]>([]);
  const currentCfi = signal("");
  const currentPage = signal(1);
  const totalPages = signal(0);
  const currentFraction = signal(0);
  const currentChapter = signal("");
  const returnPoint = signal<{ cfi?: string; page?: number; label: string } | null>(null);
  const returnLabel = () => t("bookNav.returnTo", { label: returnPoint()?.label ?? "" });
  const sessionSeconds = signal(0);
  const timerPopoverOpenAnchor = popupAnchor();
  const timerPopoverOpen = signal(false);
  const aaPopoverOpenAnchor = popupAnchor();
  const aaPopoverOpen = signal(false);
  const overflowOpenAnchor = popupAnchor();
  const overflowOpen = signal(false);

  // ── Search & AI Context ────────────────────────────────────────────────────
  const searchHits = signal<BookSearchHit[]>([]);
  const searchBusy = signal(false);
  const aiContext = signal<BookAiContextState | null>(null);
  let activeSearchId = 0;

  // ── EPUB3 SMIL Media Overlays & Local Audiobook Read-Along ─────────────────
  const readAlongOpen = signal(false);
  const requestedNavSubTab = signal<{ tab: "toc" | "bookmarks" | "search"; n: number } | null>(null);
  const smilAvailable = signal(false);
  const smilPlaying = signal(false);
  const smilRate = signal(1.0);
  const smilError = signal<string | null>(null);
  const bookAudioState = signal<BookAudioState | null>(null);

  // ── Anchored Selection Toolbar & Lookup/Translate Card ─────────────────────
  const selection = signal<SelectionPayload | null>(null);
  const held=signal(false);
  const selectionBounds=signal<Bounds|null>(null);
  const inlinePopoverMode = signal<BookPopoverMode | "preferred" | null>(null);
  const resolvedPopoverMode = computed(() => {
    if (!bookPopoverPreference.ready()) return null;
    const mode = inlinePopoverMode();
    return mode === "preferred" ? bookPopoverPreference.get().mode : mode;
  });
  const selectionNoteOpen = signal(false);
  let savingSelectionWord: SelectionPayload | null = null;
  function openSelectionPopover(mode: BookPopoverMode | "preferred") {
    selectionNoteOpen.set(false);
    inlinePopoverMode.set(mode);
    held.set(true);
  }
  const bilingualOn = signal(false);
  const bilingualBusy = signal(false);
  const bilingualCache = new Map<string, Array<{ idx: number; zh: string }>>();
  let canvas:ViewRef|undefined;
  const activeHighlight = signal<{ id: string; rect: SelectionPayload["rect"] } | null>(null);
  const activeHighlightBounds = signal<Bounds | null>(null);
  let suppressTapZone = false;
  let suppressTapZoneTimer: ReturnType<typeof setTimeout> | null = null;
  function armTapZoneSuppression() {
    suppressTapZone = true;
    if (suppressTapZoneTimer) clearTimeout(suppressTapZoneTimer);
    suppressTapZoneTimer = setTimeout(() => {
      suppressTapZone = false;
      suppressTapZoneTimer = null;
    }, 120);
  }
  cleanup(() => {
    if (suppressTapZoneTimer) {
      clearTimeout(suppressTapZoneTimer);
      suppressTapZoneTimer = null;
    }
  });
  const activeHighlightItem = computed(() => {
    const ah = activeHighlight();
    if (!ah) return null;
    return highlightById(ah.id) ?? null;
  });
  function clearActiveHighlight() {
    activeHighlight.set(null);
    activeHighlightBounds.set(null);
  }
  function clearSelection(){
    held.set(false);selection.set(null);selectionBounds.set(null);
    inlinePopoverMode.set(null);selectionNoteOpen.set(false);
    postToCanvas({type:"clearSelection"});
  }

  // ── Read-Aloud TTS Transport State (powered by shared sipTts) ─────────────
  const ttsOpen = signal(false);
  const ttsHasNextSection = signal(false);
  // 其他朗读源（如 AI 回答）接管共享 sipTts 时收起本页朗读条，避免误控别人的会话。
  let lastTtsOwner: string | null = null;
  effect(() => {
    const owner = sipTts.ownerId();
    if (owner && owner !== BOOK_TTS_OWNER && owner !== "__tts_preview__" && owner !== lastTtsOwner && untracked(ttsOpen)) ttsOpen.set(false);
    lastTtsOwner = owner;
  });
  const ttsSelectionScope = signal(false);

  let lastEscTick = escapeDismissTick();
  let lastBookNavTick = bookReaderNavTick().n;

  const detail = computed(() => activeBookDetail());
  const book = computed(() => detail()?.book ?? null);
  const legadoBlockReason = computed(() => {
    const d = detail();
    return d ? getLegadoBookBlockReason(d) : null;
  });
  const removingBlockedBook = signal(false);

  // 画布加载前沿用书架记录，避免闪现 0% 或前一本书的位置。
  const positionLabel = computed(() => {
    const b = book();
    if (!b) return "";
    const live = loadedBookId() === b.id;
    const fixed = live ? fixedPages() : b.format === "pdf";
    return bookPositionLabel({
      page: fixed ? (live ? currentPage() : b.lastPage || 1) : undefined,
      total: live ? totalPages() : b.totalPages || 0,
      chapter: live ? currentChapter() : b.currentChapter || "",
      fraction: live ? currentFraction() : b.progressFraction || 0,
    }, positionWidth());
  });

  function postToCanvas(payload: Record<string, unknown>) {
    if (!webViewRef || !webViewReady) return;
    try {
      webViewRef.postMessage(JSON.stringify(payload));
    } catch {
      // ignore disposed WebView
    }
  }

  function bookHighlightPayloads(bookId: string) {
    return highlightsForSource(bookId)
      .filter((h) => h.sourceKind === "book")
      .map((h) => {
        let locationCfi = "";
        let locationPage = 0;
        if (h.sourceUrl.startsWith("sip://book/")) {
          const qs = h.sourceUrl.split("?")[1] || "";
          const params = new URLSearchParams(qs);
          locationCfi = params.get("cfi") || "";
          locationPage = Number(params.get("page")) || 0;
        }
        return {
          id: h.id,
          quoteOrig: h.quoteOrig,
          colorId: parseHighlightColor(h.color, h.note).id,
          style: parseHighlightStyle(h.color),
          note: stripHighlightColorTag(h.note || ""),
          locationCfi,
          locationPage,
        };
      });
  }

  function buildBookAppearancePayload(
    app: ReturnType<typeof bookAppearance>,
    b: ReturnType<typeof book>,
    srv: ReturnType<typeof bookServer>
  ) {
    const webFont = resolveBookWebFont(app.fontFamily, app, srv?.baseUrl);
    const effectiveEn = resolveEffectiveBookEnglishFont(app, sipSettings().englishFontFamily);
    const enWebFont = resolveBookEnglishWebFont(effectiveEn, app, srv?.baseUrl);
    const lang = (b?.language || "").trim().toLowerCase();
    const isLatinBook = lang
      ? !lang.startsWith("zh") && !lang.startsWith("ja") && !lang.startsWith("ko")
      : Boolean(b?.title && isNonChineseText(b.title));
    return {
      ...app,
      ...webFont,
      englishFontFamily: enWebFont.englishFontFamily || "",
      englishFontUrl: enWebFont.englishFontUrl,
      englishFontSizeOffset: clampEnglishSizeOffset(app.englishFontSizeOffset),
      isLatinBook,
    };
  }

  function flushBookReadingSession(includeSeconds = true): Promise<unknown> | null {
    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = null;
    }
    const meta = activeSessionMeta;
    if (!meta) {
      dirtyProgress = false;
      if (includeSeconds) unflushedSeconds = 0;
      return null;
    }
    const sec = includeSeconds ? unflushedSeconds : 0;
    const shouldSave = dirtyProgress || sec > 0;
    dirtyProgress = false;
    if (includeSeconds) unflushedSeconds = 0;
    if (!shouldSave) return null;

    if (sec > 0) {
      books.update((list) =>
        list.map((x) =>
          x.id === meta.id
            ? { ...x, readingSeconds: (x.readingSeconds || 0) + sec }
            : x
        )
      );
    }

    const saveJob = trackBookProgressSave(
      sipApi.saveBookProgress({
        id: meta.id,
        cfi: meta.cfi,
        fraction: meta.fraction,
        page: meta.page,
        totalPages: meta.totalPages,
        chapter: meta.chapter,
        addSeconds: sec,
      })
    );
    void saveJob.catch(() => {});

    if (sec >= 5) {
      void sipApi
        .recordLearningHeartbeat({
          modality: "book",
          itemId: meta.id,
          sourceId: meta.id,
          sourceTitle: meta.title,
          itemTitle: meta.title,
          seconds: sec,
          foreign: meta.foreign,
        })
        .catch(() => {});
    }
    return saveJob;
  }

  function openCurrentBookInCanvas() {
    const d = detail();
    if (!d || !webViewReady || !webViewRef) return;
    if (getLegadoBookBlockReason(d)) {
      openedBookId = d.book.id;
      return;
    }
    if (openedBookId && openedBookId !== d.book.id) {
      flushBookReadingSession(true);
    }
    stopTtsPlayback();
    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = null;
    }
    readingPulse.reset();
    loadedBookId.set("");
    toc.set([]);
    isPdf.set(false);
    pdfViewMode.set("original");
    bookGlossary.set([]);
    smartCandidates.set([]);
    pdfAnnotBarOpen.set(false);
    pdfToolMode.set("select");
    pdfMarkupHidden.set(false);
    pdfMarkupCanUndo.set(false);
    pdfMarkupCanRedo.set(false);
    openedBookId = d.book.id;
    activeSessionMeta = {
      id: d.book.id,
      title: d.book.title,
      foreign: Boolean(d.book.language?.toLowerCase().startsWith("en")),
      cfi: d.book.lastCfi || "",
      fraction: d.book.progressFraction || 0,
      page: d.book.lastPage || 1,
      totalPages: d.book.totalPages || 0,
      chapter: d.book.currentChapter || "",
    };
    dirtyProgress = false;
    unflushedSeconds = 0;
    bookmarks.set(d.bookmarks);
    chats.set(d.chats);
    currentCfi.set(d.book.lastCfi || "");
    currentPage.set(d.book.lastPage || 1);
    fixedPages.set(d.book.format === "pdf");
    totalPages.set(d.book.totalPages || 0);
    currentFraction.set(d.book.progressFraction || 0);
    currentChapter.set(d.book.currentChapter || "");
    sessionSeconds.set(0);
    clearActiveHighlight();
    highlightUndoStack.update((stack) => stack.filter((entry) => entry.bookId === d.book.id));
    selection.set(null);
    held.set(false);
    returnPoint.set(null);
    aiContext.set(null);

    const srv = bookServer();
    const app = bookAppearance();
    postToCanvas({
      type: "openBook",
      bookId: d.book.id,
      url: d.bookUrl,
      format: d.book.format,
      fileName: d.book.fileName,
      initialCfi: d.book.lastCfi || undefined,
      initialPage: d.book.lastPage || 1,
      initialFraction: d.book.progressFraction || 0,
      pdfZoom: pdfZoom(),
      appearance: buildBookAppearancePayload(app, d.book, srv),
      highlights: bookHighlightPayloads(d.book.id),
    });
  }

  // Sync book change into WebView
  effect(() => {
    const d = detail();
    if (d && webViewReady && d.book.id !== openedBookId) {
      openCurrentBookInCanvas();
    }
  });

  // Sync appearance changes live into WebView (also reacts when systemFonts or global English font change)
  effect(() => {
    const app = bookAppearance();
    const srv = bookServer();
    const b = book();
    void sipSettings().englishFontFamily;
    void systemFonts();
    if (webViewReady && openedBookId) {
      postToCanvas({
        type: "setAppearance",
        appearance: buildBookAppearancePayload(app, b, srv),
      });
    }
  });

  // Sync highlights changes live into WebView
  effect(() => {
    const b = book();
    const _all = highlights();
    void _all;
    if (b && webViewReady && openedBookId === b.id) {
      postToCanvas({
        type: "syncHighlights",
        items: bookHighlightPayloads(b.id),
      });
    }
  });

  // Sync per-book saved vocabulary words into WebView for subtle dotted underlines
  effect(() => {
    const b = book();
    const allVocab = vocabBook()?.words ?? [];
    if (b && webViewReady && openedBookId === b.id && !isPdf()) {
      const bookKey = `book:${b.id}`;
      const words = allVocab
        .filter((w) => w.episodeId === bookKey || w.episodeTitle === b.title)
        .map((w) => w.word);
      postToCanvas({ type: "syncVocabWords", words });
    }
  });

  function toggleBookBilingual() {
    if (isPdf()) {
      notify("PDF 版式暂不支持段落内联双语，请直接划选句子翻译");
      return;
    }
    const next = !bilingualOn();
    bilingualOn.set(next);
    if (!next) bilingualBusy.set(false);
    postToCanvas({ type: "setBilingualMode", enabled: next });
  }

  // Lazily upgrade PDF AI context to full-book when the AI Inspector tab opens
  effect(() => {
    const pdf = isPdf();
    const open = inspectorVisible() && inspectorTab() === "ai";
    const curKind = aiContext()?.kind;
    if (
      pdf &&
      open &&
      webViewReady &&
      openedBookId &&
      curKind !== "pdfFull" &&
      curKind !== "pdfFullTrimmed" &&
      curKind !== "selection"
    ) {
      postToCanvas({ type: "extractAiContext", mode: "pdfFull" });
    }
  });

  // Dismiss popovers on Escape
  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      if (focusMode()) {
        focusMode.set(false);
        hudVisible.set(true);
      }
      aaPopoverOpen.set(false);
      timerPopoverOpen.set(false);
      overflowOpen.set(false);
      clearActiveHighlight();
      selection.set(null);
      held.set(false);
      postToCanvas({ type: "clearSelection" });
    }
  });

  // Forward native-shell keyboard navigation (←/→/↑/↓/PageUp/PageDown/J/K/Space/Shift+Space & PDF zoom)
  effect(() => {
    const tick = bookReaderNavTick();
    if (tick.n === lastBookNavTick) return;
    lastBookNavTick = tick.n;
    if (
      tick.action === "prev" ||
      tick.action === "next" ||
      tick.action === "left" ||
      tick.action === "right"
    ) {
      postToCanvas({ type: "navigate", action: tick.action });
    } else if (isPdf()) {
      const nextZoom =
        tick.action === "zoomReset"
          ? 1.0
          : Math.max(0.5, Math.min(3.0, pdfZoom() + (tick.action === "zoomIn" ? 0.25 : -0.25)));
      pdfZoom.set(nextZoom);
      postToCanvas({ type: "setPdfZoom", zoom: nextZoom });
    }
  });

  // Flush pending progress & reading seconds immediately when app leaves foreground
  let prevBookLifecycle = lifecycle();
  effect(() => {
    const state = lifecycle();
    const wasActive = prevBookLifecycle === "active";
    prevBookLifecycle = state;
    if (wasActive && state !== "active") {
      flushBookReadingSession(true);
    }
  });

  // Reading timer ticker (counts foreground active seconds only; persists every 30s and on exit)
  sessionTickTimer = setInterval(() => {
    if (!book() || !activeSessionMeta || lifecycle() !== "active") return;
    sessionSeconds.update((s) => s + 1);
    unflushedSeconds += 1;
    if (unflushedSeconds >= 30) {
      flushBookReadingSession(true);
    }
  }, 1000);

  cleanup(() => {
    if (sessionTickTimer) clearInterval(sessionTickTimer);
    clearTimeout(resizeTimer);
    const flushJob = flushBookReadingSession(true);
    stopTtsPlayback();
    if (flushJob) {
      void flushJob.finally(() => scheduleWebDavAutoSync(3500));
    } else {
      scheduleWebDavAutoSync(4000);
    }
  });

  // ── Handle WebView Canvas Messages ─────────────────────────────────────────
  function handleWebViewMessage(e: { data: string }) {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(e.data) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(msg.type || "");
    if (type === "ready") {
      webViewReady = true;
      openCurrentBookInCanvas();
      return;
    }
    if (type === "mediaOverlayReady") {
      const avail = Boolean(msg.available);
      smilAvailable.set(avail);
      smilPlaying.set(false);
      smilError.set(null);
      if (avail) readAlongOpen.set(true);
      return;
    }
    if (type === "mediaOverlayState") {
      smilAvailable.set(Boolean(msg.available));
      smilPlaying.set(Boolean(msg.playing));
      if (typeof msg.rate === "number" && msg.rate > 0) smilRate.set(msg.rate);
      smilError.set(typeof msg.error === "string" && msg.error ? msg.error : null);
      return;
    }
    if (type === "bookLoaded") {
      if (msg.bookId && msg.bookId !== book()?.id) return;
      bookAudioState.set(activeBookDetail()?.audioState ?? null);
      isPdf.set(Boolean(msg.isPdf));
      toc.set(Array.isArray(msg.toc) ? (msg.toc as BookTocItem[]) : []);
      // Foliate 在加载事件中提供章节数，只有固定版式才可把它用作总页数。
      fixedPages.set(Boolean(msg.isPdf || msg.isFixedLayout));
      const pc = Number(msg.pageCount || 0);
      if (fixedPages() && pc > 0) totalPages.set(pc);
      loadedBookId.set(openedBookId);
      const b = book();
      const meta = (msg.metadata || {}) as { title?: string; author?: string; language?: string };
      if (b) {
        if ((!b.author && meta.author) || (b.title === b.fileName && meta.title)) {
          void updateBookStatusOrMeta(b.id, {
            title: b.title === b.fileName && meta.title ? meta.title : undefined,
            author: !b.author && meta.author ? meta.author : undefined,
          });
        }
        const coverUrl = typeof msg.coverDataUrl === "string" ? msg.coverDataUrl : "";
        if (!b.coverPath && coverUrl.startsWith("data:image/")) {
          void sipApi.saveBookCover(b.id, coverUrl).then((res) => {
            if (res?.ok) coverCacheBust.update((n) => n + 1);
          });
        }
      }
      // Prepare default AI context: defer expensive full-PDF extraction until AI tab is open
      smartCandidates.set([]);
      if (msg.isPdf && b) {
        void sipApi
          .getBookGlossary(b.id)
          .then((res) => {
            if (book()?.id !== b.id) return;
            const entries = Array.isArray(res.entries) ? res.entries : [];
            bookGlossary.set(entries);
            postToCanvas({ type: "setPdfGlossary", entries });
          })
          .catch(() => {});
        void sipApi
          .getBookPdfMarkup(b.id)
          .then((res) => {
            if (book()?.id !== b.id) return;
            postToCanvas({
              type: "loadPdfMarkup",
              strokes: res.strokes ?? [],
              textBoxes: res.textBoxes ?? [],
            });
          })
          .catch(() => {});
      }
      const mode = msg.isPdf && inspectorVisible() && inspectorTab() === "ai" ? "pdfFull" : "page";
      postToCanvas({ type: "extractAiContext", mode });
      return;
    }
    if (type === "relocate") {
      const cfi = String(msg.cfi || "");
      const frac = Number(msg.fraction || 0);
      const pg = Number(msg.page || 1);
      const tp = Number(msg.totalPages || 0);
      const ch = String(msg.chapterTitle || "");
      const reason = String(msg.reason || "");
      // 首次定位、重排和朗读跟随仍保存位置，不唤出滚动提示。
      const moved = pg !== currentPage() || frac !== currentFraction() || cfi !== currentCfi();
      if (pg !== currentPage() || cfi !== currentCfi()) {
        clearActiveHighlight();
      }
      if (moved && loadedBookId() === book()?.id && hudVisible() &&
          reason !== "init" && reason !== "resize" && reason !== "tts-follow") {
        readingPulse.show();
      }
      currentCfi.set(cfi);
      currentFraction.set(frac);
      currentPage.set(pg);
      if (tp > 0) totalPages.set(tp);
      if (ch) currentChapter.set(ch);

      // If TTS is playing and user manually browsed elsewhere, decouple viewport follow
      if (ttsOpen() && sipTts.isOwner(BOOK_TTS_OWNER) && sipTts.state() === "playing" && reason !== "tts-follow") {
        const activeItem = sipTts.items()[sipTts.index()];
        if (activeItem && activeItem.page !== pg) {
          sipTts.markManualScroll();
        }
      }

      // Refresh page AI context if no active selection override
      if (!isPdf() && aiContext()?.kind !== "selection") {
        postToCanvas({ type: "extractAiContext", mode: "page" });
      }

      const b = book();
      if (b) {
        activeSessionMeta = {
          id: b.id,
          title: b.title,
          foreign: Boolean(b.language?.toLowerCase().startsWith("en")),
          cfi,
          fraction: frac,
          page: pg,
          totalPages: tp > 0 ? tp : activeSessionMeta?.totalPages ?? b.totalPages,
          chapter: ch || activeSessionMeta?.chapter || b.currentChapter,
        };
        dirtyProgress = true;
        books.update((list) =>
          list.map((x) =>
            x.id === b.id
              ? {
                  ...x,
                  lastCfi: cfi,
                  progressFraction: frac,
                  lastPage: pg,
                  totalPages: tp > 0 ? tp : x.totalPages,
                  currentChapter: ch || x.currentChapter,
                  status: frac >= 0.985 ? "finished" : "reading",
                  lastReadAt: Date.now(),
                }
              : x
          )
        );
        if (progressTimer) clearTimeout(progressTimer);
        progressTimer = setTimeout(() => {
          progressTimer = null;
          flushBookReadingSession(false);
        }, 700);
      }
      return;
    }
    if (type === "undoHighlight") {
      void undoLastHighlight();
      return;
    }
    if (type === "pdfTranslateBlocks") {
      const blocks = Array.isArray(msg.blocks)
        ? (msg.blocks as Array<{ id: string; text: string; kind?: string }>)
        : [];
      if (!blocks.length) return;
      const b = book();
      const force = Boolean(msg.force);
      const glossary = Array.isArray(msg.glossary)
        ? (msg.glossary as Array<{ en: string; zh: string }>)
        : bookGlossary().map(({ en, zh }) => ({ en, zh }));
      void sipApi
        .translateBilingualParagraphs(
          blocks.map((x) => x.text),
          { force, title: b?.title, author: b?.author, glossary }
        )
        .then((res) => {
          const items = blocks.map((blk, idx) => ({
            id: blk.id,
            translation: res.translations?.[idx] ?? "",
          }));
          postToCanvas({ type: "applyPdfBlockTranslations", items });
        })
        .catch((e) => {
          postToCanvas({
            type: "applyPdfBlockTranslations",
            items: blocks.map((blk) => ({ id: blk.id, translation: "" })),
          });
          notify(`PDF 段落翻译失败：${String(e)}`, "error");
        });
      return;
    }
    if (type === "pdfGlossarySave") {
      const b = book();
      if (!b) return;
      const entries = Array.isArray(msg.entries) ? (msg.entries as BookGlossaryEntry[]) : [];
      void sipApi
        .saveBookGlossary(b.id, entries)
        .then((res) => {
          if (book()?.id === b.id) bookGlossary.set(res.entries || []);
        })
        .catch((e) => notify(`保存术语表失败：${String(e)}`, "error"));
      return;
    }
    if (type === "savePdfTableCsv") {
      const filename = String(msg.filename || "sip-table.csv");
      const csv = String(msg.csv || "");
      void sipApi
        .savePdfTableCsv(filename, csv)
        .then((res) => notifyFileSaved(`已导出表格 CSV：${res.path}`, res.path))
        .catch((e) => notify(`导出表格 CSV 失败：${String(e)}`, "error"));
      return;
    }
    if (type === "pdfFormulaAsk") {
      const page = Number(msg.page || currentPage());
      const tex = String(msg.text || "").trim();
      if (!tex) return;
      aiContext.set({
        kind: "selection",
        label: `公式推导 · 第 ${page} 页`,
        text: `请结合本页上下文，逐项解释以下数学公式的物理/直觉含义、每个符号的作用以及关键假设：\n\n$$${tex}$$`,
        sourceChars: tex.length,
        cfi: `pdf-page:${page}`,
        page,
      });
      inspectorTab.set("ai");
      inspectorVisible.set(true);
      notify("已将公式附加到 AI 伴读，可直接提问或点击「精读 / 剖析」");
      return;
    }
    if (type === "pdfSmartCandidateClick") {
      inspectorTab.set("notes");
      inspectorVisible.set(true);
      return;
    }
    if (type === "pdfMarkupSave") {
      const b = book();
      if (!b) return;
      const state: PdfMarkupState = {
        strokes: Array.isArray(msg.strokes) ? (msg.strokes as PdfMarkupState["strokes"]) : [],
        textBoxes: Array.isArray(msg.textBoxes) ? (msg.textBoxes as PdfMarkupState["textBoxes"]) : [],
      };
      void sipApi.saveBookPdfMarkup(b.id, state).catch((e) => {
        notify(`保存 PDF 涂画/文字批注失败：${String(e)}`, "error");
      });
      return;
    }
    if (type === "pdfMarkupMeta") {
      pdfMarkupCanUndo.set(Boolean(msg.canUndo));
      pdfMarkupCanRedo.set(Boolean(msg.canRedo));
      return;
    }
    if (type === "pdfToolModeChanged") {
      const next = (msg.mode as PdfToolMode) || "select";
      pdfToolMode.set(next);
      return;
    }
    if (type === "openExternalUrl") {
      const url = String(msg.url || "").trim();
      if (/^https?:\/\//i.test(url)) void openUrl(url).catch(() => {});
      return;
    }
    if (type === "annotatedPdfReady") {
      exportingAnnotatedPdf.set(false);
      if (msg.error) {
        notify(`导出带批注 PDF 失败：${String(msg.error)}`, "error");
        return;
      }
      const b = book();
      const title = `${b?.title || "Sip"}-带批注`;
      const exportedCount = Number(msg.exported || 0);
      const skippedCount = Number(msg.skipped || 0);
      void sipApi
        .saveAnnotatedPdf(title, String(msg.base64 || ""))
        .then((res) => {
          const skipNote = skippedCount > 0 ? `（跳过 ${skippedCount} 条无法定位）` : "";
          notify(`已保存带批注 PDF（写入 ${exportedCount} 条批注${skipNote}）：${res.path}`);
        })
        .catch((e) => {
          notify(`保存带批注 PDF 失败：${String(e)}`, "error");
        });
      return;
    }
    if (type === "pdfRegionSelected") {
      const page = Number(msg.page || currentPage());
      const cfi = String(msg.cfi || `pdf-page:${page}`);
      const label = String(msg.label || `[图表区域 · 第 ${page} 页]`);
      const surrounding = String(msg.surrounding || "");
      const imageDataUrl = typeof msg.imageDataUrl === "string" ? msg.imageDataUrl : "";
      const imageBase64 = typeof msg.imageBase64 === "string" ? msg.imageBase64 : "";
      const regionRect = msg.regionRect as SelectionPayload["regionRect"] | undefined;
      const sel: SelectionPayload = {
        text: label,
        sentence: surrounding || label,
        cfi,
        page,
        regionRect,
        imageDataUrl: imageDataUrl || undefined,
        imageBase64: imageBase64 || undefined,
        rect: (msg.rect as SelectionPayload["rect"]) || { x: 240, y: 180, width: 120, height: 60 },
      };
      selection.set(sel);
      selectionNoteOpen.set(false);
      inlinePopoverMode.set(null);
      held.set(false);
      selectionBounds.set(null);
      void canvas?.measure().then((bounds) => {
        if (selection() !== sel || !bounds) return;
        const { x, y, width, height } = sel.rect;
        selectionBounds.set({
          origin: { x: bounds.pagePosition.x + x, y: bounds.pagePosition.y + y },
          size: { width, height },
        });
      });
      if (inspectorVisible() && inspectorTab() === "ai") {
        aiContext.set({
          kind: "selection",
          label: `图表区域 · 第 ${page} 页`,
          text: `${label}\n\n【上下文】\n${surrounding}`,
          sourceChars: surrounding.length,
          cfi,
          page,
          imageDataUrl: imageDataUrl || undefined,
          imageBase64: imageBase64 || undefined,
        });
      }
      return;
    }
    if (type === "selection") {
      const sel: SelectionPayload = {
        text: String(msg.text || ""),
        sentence: String(msg.sentence || msg.text || ""),
        contextBefore: typeof msg.contextBefore === "string" ? msg.contextBefore : "",
        contextAfter: typeof msg.contextAfter === "string" ? msg.contextAfter : "",
        cfi: String(msg.cfi || currentCfi()),
        page: Number(msg.page || currentPage()),
        rect: (msg.rect as SelectionPayload["rect"]) || { x: 240, y: 180, width: 120, height: 24 },
      };
      if (!sel.text) return;
      clearActiveHighlight();
      const isDblClick = msg.trigger === "dblclick";
      selection.set(sel);
      selectionNoteOpen.set(false);
      inlinePopoverMode.set(isDblClick ? "preferred" : null);
      held.set(isDblClick);
      selectionBounds.set(null);
      void canvas?.measure().then(bounds=>{
        if(selection()!==sel||!bounds)return;
        const {x,y,width,height}=sel.rect;
        selectionBounds.set({origin:{x:bounds.pagePosition.x+x,y:bounds.pagePosition.y+y},size:{width,height}});
      });

      // If AI sidebar is already open, silently replace pending context (never auto-send!)
      if (inspectorVisible() && inspectorTab() === "ai") {
        aiContext.set({
          kind: "selection",
          label: `选文 · 第 ${sel.page} 页`,
          text: sel.text,
          sourceChars: sel.text.length,
          cfi: sel.cfi,
          page: sel.page,
        });
      }
      return;
    }
    if (type === "vocabClick") {
      const word = String(msg.word || "").trim();
      if (!word) return;
      clearActiveHighlight();
      const sel: SelectionPayload = {
        text: word,
        sentence: String(msg.sentence || word),
        cfi: String(msg.cfi || currentCfi()),
        page: Number(msg.page || currentPage()),
        rect: (msg.rect as SelectionPayload["rect"]) || { x: 240, y: 180, width: 80, height: 22 },
      };
      selection.set(sel);
      openSelectionPopover("preferred");
      selectionBounds.set(null);
      void canvas?.measure().then((bounds) => {
        if (selection() !== sel || !bounds) return;
        const { x, y, width, height } = sel.rect;
        selectionBounds.set({
          origin: { x: bounds.pagePosition.x + x, y: bounds.pagePosition.y + y },
          size: { width, height },
        });
      });
      return;
    }
    if (type === "selectionShortcut") {
      const key = String(msg.key || "").toLowerCase();
      const sel = selection();
      if (!sel || !book()) return;
      if (key === "t") {
        openSelectionPopover("translate");
      } else if (key === "d") {
        openSelectionPopover("lookup");
      } else if (key === "s") {
        const p = selectedPassage();
        const w = englishTerm(p.quote.quoteOrig) || p.quote.quoteOrig.trim().slice(0, 32);
        if (w && savingSelectionWord !== sel) {
          savingSelectionWord = sel;
          const src = wordSource(p);
          void sipApi
            .bookLookup({ text: w, offlineOnly: true })
            .then((res) =>
              sipApi.addVocabWord({
                word: (res.term || res.lemma || w).trim(),
                ipa: res.phonetic || undefined,
                meaning: res.meaning?.trim() || t("bookSelection.missingDefinition"),
                tag: res.senses?.[0]?.pos || undefined,
                sentence: p.sentence,
                episodeId: src.episodeId,
                episodeTitle: src.episodeTitle,
                showTitle: src.showTitle,
              }),
            )
            .then((nb) => {
              vocabBook.set(nb);
              notify(`已快速收藏单词「${w}」`);
              if (selection() === sel) clearSelection();
            })
            .catch(() => {})
            .finally(() => {
              if (savingSelectionWord === sel) savingSelectionWord = null;
            });
        }
      } else if (key === "h") {
        const p = selectedPassage();
        void resolveHighlightColor()
          .then((color) => saveHighlight({ ...p.quote, color: encodeHighlightColor(color, bookAppearance().highlightStyle ?? "marker") }, "已保存高亮"))
          .then((item) => {
            if (item) p.onSaved?.();
            clearSelection();
          });
      } else if (key === "a") {
        selectionAction("analyze", { passage: selectedPassage, close: clearSelection });
      } else if (key === "n") {
        inlinePopoverMode.set(null);
        selectionNoteOpen.set(true);
        held.set(true);
      }
      return;
    }
    if (type === "bilingualRequest") {
      const sectionKey = String(msg.sectionKey || "");
      const paras = Array.isArray(msg.paragraphs) ? (msg.paragraphs as Array<{ idx: number; text: string }>) : [];
      const b = book();
      if (!b || !bilingualOn() || paras.length === 0) {
        bilingualBusy.set(false);
        return;
      }
      const cacheKey = `${b.id}:${sectionKey}`;
      const cached = bilingualCache.get(cacheKey);
      if (cached) {
        postToCanvas({ type: "applyBilingualTranslations", sectionKey, translations: cached });
        bilingualBusy.set(false);
        return;
      }
      bilingualBusy.set(true);
      void sipApi
        .translateBilingualParagraphs(
          paras.map((p) => p.text),
          { title: b.title, author: b.author || undefined },
        )
        .then((res) => {
          const mapped: Array<{ idx: number; zh: string }> = [];
          const trs = res.translations || [];
          for (let i = 0; i < paras.length; i++) {
            const zh = (trs[i] || "").trim();
            if (zh) mapped.push({ idx: paras[i].idx, zh });
          }
          bilingualCache.set(cacheKey, mapped);
          if (bilingualOn()) {
            postToCanvas({ type: "applyBilingualTranslations", sectionKey, translations: mapped });
          }
        })
        .catch(() => {
          notify("本章双语翻译暂不可用，请稍后重试", "error");
        })
        .finally(() => {
          bilingualBusy.set(false);
        });
      return;
    }
    if (type === "bilingualReady") {
      bilingualBusy.set(false);
      return;
    }
    if (type === "keyCommand" && msg.key === "t") {
      toggleBookBilingual();
      return;
    }
    if (type === "selectionCleared") {
      if (!held() && !inlinePopoverMode()) {
        selection.set(null);
      }
      return;
    }
    if (type === "highlightClick") {
      armTapZoneSuppression();
      const id = String(msg.id || "").trim();
      const hit = id ? highlightById(id) : undefined;
      if (!hit) {
        inspectorTab.set("notes");
        inspectorVisible.set(true);
        return;
      }
      clearSelection();
      const rect = (msg.rect as SelectionPayload["rect"]) || { x: 240, y: 180, width: 120, height: 24 };
      const target = { id: hit.id, rect };
      activeHighlight.set(target);
      activeHighlightBounds.set(null);
      void canvas?.measure().then((bounds) => {
        if (activeHighlight() !== target || !bounds) return;
        activeHighlightBounds.set({
          origin: { x: bounds.pagePosition.x + rect.x, y: bounds.pagePosition.y + rect.y },
          size: { width: rect.width, height: rect.height },
        });
      });
      return;
    }
    if (type === "searchResults") {
      if (Number(msg.requestId) === activeSearchId) {
        searchHits.set(Array.isArray(msg.hits) ? (msg.hits as BookSearchHit[]) : []);
        searchBusy.set(false);
      }
      return;
    }
    if (type === "videoChapterReady") {
      const id = Number(msg.requestId);
      const request = pendingVideoChapters.get(id);
      if (request && request.bookId === msg.bookId) {
        pendingVideoChapters.delete(id);
        request.resolve(String(msg.text || ""));
      }
      return;
    }
    if (type === "aiContextReady") {
      const text = String(msg.text || "");
      if (pendingChapterResolver) {
        const res = pendingChapterResolver;
        pendingChapterResolver = null;
        res(text);
      }
      if (aiContext()?.kind !== "selection" && text.trim()) {
        aiContext.set({
          kind: (msg.kind as BookAiContextState["kind"]) || "page",
          label: String(msg.label || "当前页"),
          text,
          sourceChars: Number(msg.sourceChars || text.length),
          cfi: String(msg.cfi || currentCfi()),
          page: Number(msg.page || currentPage()),
        });
      }
      return;
    }
    if (type === "ttsItemsReady") {
      const items = (Array.isArray(msg.items) ? msg.items : []) as TtsSentenceItem[];
      ttsHasNextSection.set(Boolean(msg.hasNext));
      if (!items.length) {
        sipTts.stop(BOOK_TTS_OWNER);
        notify("当前页没有可朗读的文字内容");
        return;
      }
      sipTts.start({
        ownerId: BOOK_TTS_OWNER,
        items,
        index: 0,
        selectionOnly: ttsSelectionScope(),
        nowPlaying: {
          title: book()?.title || "Sip · 细品",
          subtitle: currentChapter() || "",
        },
        callbacks: {
          onSegment: (item) => {
            postToCanvas({
              type: "ttsHighlight",
              cfi: item.cfi,
              page: item.page,
              text: item.text,
              follow: sipTts.follow(),
              spotlight: Boolean(bookAppearance().ttsSpotlight),
            });
          },
          onProgress: (progress) => {
            postToCanvas({ type: "ttsProgress", progress });
          },
          onClearHighlight: () => postToCanvas({ type: "ttsClear" }),
          hasNextSection: () => !ttsSelectionScope() && ttsHasNextSection(),
          onNeedNextSection: () => postToCanvas({ type: "ttsExtract", scope: "nextSection" }),
        },
      });
      return;
    }
    if (type === "saveBookImage") {
      const dataUrl = String(msg.dataUrl || "");
      if (dataUrl.startsWith("data:image/")) {
        void sipApi
          .savePoster(dataUrl)
          .then((saved) => notifyFileSaved("图片已保存至 " + saved.filePath, saved.filePath))
          .catch((e) => notify("保存图片失败：" + String(e), "error"));
      } else {
        notify("该图片无法直接导出保存", "error");
      }
      return;
    }
    if (type === "tapZone") {
      if (suppressTapZone) return;
      if (focusMode()) hudVisible.update((v) => !v);
      return;
    }
    if (type === "pdfZoomChanged") {
      pdfZoom.set(Number(msg.zoom || 1.0));
      return;
    }
    if (type === "error") {
      notify(String(msg.message || "书籍渲染出错"), "error");
    }
  }

  // ── Navigation Helpers ─────────────────────────────────────────────────────
  function openNavigation(tab: "toc" | "search") {
    inspectorTab.set("toc");
    requestedNavSubTab.update(prev => ({ tab, n: (prev?.n ?? 0) + 1 }));
    inspectorVisible.set(true);
  }

  function jumpTo(opts: { cfi?: string; href?: string; page?: number; quote?: string; saveReturnPoint?: boolean }) {
    if (opts.saveReturnPoint && !returnPoint()) {
      returnPoint.set({
        cfi: currentCfi() || undefined,
        page: currentPage(),
        label: !isPdf() && currentChapter() ? currentChapter() : t("bookNav.page", { page: currentPage() }),
      });
    }
    if (isPdf() && opts.page && opts.quote) {
      postToCanvas({ type: "flashPdfQuote", page: opts.page, quote: opts.quote });
      return;
    }
    if (opts.href) postToCanvas({ type: "navigate", action: "gotoHref", target: opts.href });
    else if (opts.cfi) postToCanvas({ type: "navigate", action: "gotoCfi", target: opts.cfi });
    else if (opts.page) postToCanvas({ type: "navigate", action: "gotoPage", target: opts.page });
  }

  function returnToOrigin() {
    const rp = returnPoint();
    returnPoint.set(null);
    if (!rp) return;
    if (rp.cfi) postToCanvas({ type: "navigate", action: "gotoCfi", target: rp.cfi });
    else if (rp.page) postToCanvas({ type: "navigate", action: "gotoPage", target: rp.page });
  }

  const matchedBookHighlight = computed(() => {
    if (!selection() || !book()) return null;
    const passage = selectedPassage();
    const id = passage.quote.sourceId;
    return findOverlappingHighlight(passage, id ? highlightsForSource(id) : highlights());
  });

  function selectedPassage(){
    const b=book()!,sel=selection()!,prefs=bookAppearance();
    return {...bookPassage(b,sel,currentChapter()),engine:prefs.translateEngine,target:prefs.translateTo,
      onSaved:(saved?: { id?: string })=>{
        if (saved?.id) {
          highlightUndoStack.update((s) => [
            ...s.filter((entry) => entry.id !== saved.id!).slice(-99),
            { id: saved.id!, bookId: b.id },
          ]);
        }
        books.update(list=>list.map(x=>x.id===b.id?{...x,highlightCount:x.highlightCount+1}:x));
      }};
  }
  function askAboutSelection(){
    const sel=selection();
    if(!sel)return;
    aiContext.set({
      kind:"selection",
      label: sel.imageDataUrl ? `图表区域 · 第 ${sel.page} 页` : "选文 · 第 "+sel.page+" 页",
      text:sel.text,
      sourceChars:sel.text.length,
      cfi:sel.cfi,
      page:sel.page,
      imageDataUrl: sel.imageDataUrl,
      imageBase64: sel.imageBase64,
    });
    inspectorTab.set("ai");inspectorVisible.set(true);clearSelection();
  }

  function syncSmartCandidatesToCanvas(next: SmartAnnotationCandidate[]) {
    smartCandidates.set(next);
    if (isPdf()) {
      postToCanvas({ type: "setPdfSmartCandidates", candidates: next });
    }
  }

  async function runSmartAnnotations() {
    const b = book();
    if (!b || smartAnnotBusy()) return;
    smartAnnotBusy.set(true);
    try {
      let contextText = aiContext()?.text?.trim() ?? "";
      if (contextText.length < 40) {
        contextText = await new Promise<string>((resolve) => {
          pendingChapterResolver = resolve;
          postToCanvas({ type: "extractAiContext", mode: "page" });
          setTimeout(() => {
            if (pendingChapterResolver === resolve) {
              pendingChapterResolver = null;
              resolve(aiContext()?.text || "");
            }
          }, 2500);
        });
      }
      const res = await sipApi.generateBookSmartAnnotations({
        bookId: b.id,
        page: currentPage(),
        contextText,
        intensity: smartAnnotIntensity(),
        providerId: activeChatProviderId() || undefined,
        model: activeChatModel() || undefined,
      });
      if (book()?.id !== b.id) return;
      const list = Array.isArray(res.candidates) ? res.candidates : [];
      syncSmartCandidatesToCanvas(list);
      notify(list.length > 0 ? `已生成 ${list.length} 条待审核标重点候选` : "当前页未发现新的可标注重点");
    } catch (e) {
      notify(`AI 预读标重点失败：${String(e)}`, "error");
    } finally {
      smartAnnotBusy.set(false);
    }
  }

  async function acceptSmartCandidate(cand: SmartAnnotationCandidate) {
    const b = book();
    if (!b) return;
    const colorMap: Record<SmartAnnotationCandidate["color"], "amber" | "emerald" | "sky" | "rose"> = {
      yellow: "amber",
      green: "emerald",
      blue: "sky",
      red: "rose",
    };
    const colorId = colorMap[cand.color] || "amber";
    const style = cand.type === "underline" ? "underline" : "marker";
    const pg = cand.page || currentPage();
    const cfi = cand.cfi || `pdf-page:${pg}`;
    const noteText = `[AI 标重点 · ${cand.category}] ${cand.reason}`.trim();
    const saved = await saveHighlight({
      sourceKind: "book",
      sourceId: b.id,
      sourceTitle: b.title,
      sourceAuthor: b.author || "",
      sourceUrl: `sip://book/${encodeURIComponent(b.id)}?cfi=${encodeURIComponent(cfi)}&page=${pg}`,
      quoteOrig: cand.quote,
      timeLabel: `第 ${pg} 页 · ${cand.category}`,
      note: noteText,
      color: encodeHighlightColor(colorId, style),
    });
    if (saved?.id) {
      highlightUndoStack.update((s) => [
        ...s.filter((entry) => entry.id !== saved.id!).slice(-99),
        { id: saved.id!, bookId: b.id },
      ]);
      books.update((list) =>
        list.map((x) => (x.id === b.id ? { ...x, highlightCount: x.highlightCount + 1 } : x))
      );
    }
    syncSmartCandidatesToCanvas(smartCandidates().filter((item) => item.id !== cand.id));
  }

  async function acceptAllSmartCandidates() {
    const list = [...smartCandidates()];
    for (const c of list) {
      await acceptSmartCandidate(c);
    }
    notify(`已全部采纳 ${list.length} 条标重点候选`);
  }

  async function exportBookNoteToFolder() {
    const b = book();
    if (!b) return;
    try {
      const picked = await sipApi.pickLocalFolder("选择导出或增量更新笔记的文件夹（如 Obsidian Vault）");
      if (!picked?.path) return;
      const safeName = (b.title || "Sip-Book").replace(/[\/\\:*?"<>|]/g, " ").trim().slice(0, 80) || "Sip-Book";
      const sep = picked.path.includes("\\") ? "\\" : "/";
      const targetPath = `${picked.path.replace(/[\/\\]+$/, "")}${sep}${safeName}.md`;
      const res = await sipApi.exportBookNoteToFile(b.id, targetPath);
      notifyFileSaved(
        res.merged ? `已增量更新受管区块（外部笔记已保留）：${res.path}` : `已导出 Markdown 笔记：${res.path}`,
        res.path
      );
    } catch (e) {
      notify(`导出笔记到文件失败：${String(e)}`, "error");
    }
  }

  // ── Read-Aloud TTS Transport Controller (delegated to shared sipTts) ───────
  function stopTtsPlayback() {
    sipTts.stop(BOOK_TTS_OWNER);
    postToCanvas({ type: "ttsClear" });
  }

  function startReadAloud(scope: "currentPage" | "selection" = "currentPage") {
    if (readAlongOpen()) readAlongOpen.set(false);
    if (smilPlaying()) smilPlaying.set(false);
    ttsOpen.set(true);
    ttsSelectionScope.set(scope === "selection");
    postToCanvas({ type: "ttsExtract", scope });
  }

  function locateActiveTtsSentence() {
    const it = sipTts.items()[sipTts.index()];
    if (!it) return;
    if (it.cfi) postToCanvas({ type: "navigate", action: "gotoCfi", target: it.cfi });
    else if (it.page) postToCanvas({ type: "navigate", action: "gotoPage", target: it.page });
  }

  const activeTheme = computed(() => {
    const found = BOOK_THEMES.find((t) => t.id === bookAppearance().theme) ?? BOOK_THEMES[2];
    if (found.id === "auto" && colorScheme() === "dark") {
      return { ...found, bg: "#181A1B", text: "#E4E2DC", border: "#2E3236", dark: true };
    }
    return found;
  });
  const isDarkCanvas = () => Boolean(activeTheme().dark);
  const hudFg = () => (isDarkCanvas() ? "#E4E2DC" : "#24231F");
  const hudMuted = () => (isDarkCanvas() ? "#9CA3AF" : "#5F5B53");
  const hudMutedClass = () => (isDarkCanvas() ? "text-[#9CA3AF]" : "text-[#5F5B53]");
  const hudHoverClass = () =>
    isDarkCanvas() ? "hover:bg-white/10 active:opacity-75" : "hover:bg-black/5 active:opacity-75";
  const hudPillBg = () => (isDarkCanvas() ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.045)");
  const hudPillActiveBg = () => (isDarkCanvas() ? "#2E3236" : "#FFFFFF");

  return (
    <View class="flex-1 flex-row overflow-hidden" style={{ backgroundColor: activeTheme().bg }}>
      {/* Main Book Reading Column */}
      <View class="flex-1 min-w-0 flex-col overflow-hidden relative">
        {/* Top Quiet HUD */}
        <If when={hudVisible()}>
          <View
            desktop={{ windowDrag: true }}
            class="flex-row flex-wrap items-center justify-between gap-1 px-4 py-2 border-b"
            style={{
              minHeight: 48,
              paddingLeft: 14,
              backgroundColor: activeTheme().dark ? "rgba(24,26,27,0.96)" : "rgba(255,255,255,0.94)",
              borderColor: activeTheme().border,
            }}
          >
            {/* Left: Back + Sidebar + Short Title */}
            <View class="flex-row items-center gap-2 min-w-0"
              style={{ maxWidth: "100%", paddingLeft: sidebarVisible() ? 0 : Math.max(0, SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT - 14) }}>
              <View
                testID="book-return-shelf"
                onPress={() => {
                  stopTtsPlayback();
                  const origin = backTarget()?.mode === "books" ? takeBrowseStep("back") : undefined;
                  if (origin?.channel.mode === "books") openBookshelf(origin.channel.filter, origin);
                  else openBookshelf("all");
                }}
                role="button"
                activeStyle={sipPressStyle(false, 0.96)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class={`flex-row items-center gap-1 rounded-lg px-2 py-1.5 ${hudHoverClass()}`}
              >
                <Ico icon={ArrowLeft} size={14} class={hudMutedClass()} />
                <Text class="text-[12.5px] font-medium" style={{ color: hudMuted() }}>电子书架</Text>
              </View>
              <If when={readerReturnStack().length > 0}>
                <ReaderReturnButton
                  darkHud={activeTheme().dark}
                  title={() => {
                    const s = readerReturnStack();
                    return s.length > 0 ? s[s.length - 1].title : "";
                  }}
                  depth={() => readerReturnStack().length}
                  onPress={() => {
                    stopTtsPlayback();
                    void returnToPreviousArticle();
                  }}
                />
              </If>
              <View
                onPress={() => sidebarVisible.update((v) => !v)}
                role="button"
                accessibilityLabel={sidebarVisible() ? "收起侧栏" : "展开侧栏"}
                tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起侧栏" : "展开侧栏")} />}
                activeStyle={sipIconPressStyle(false)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class={`p-1.5 rounded-lg ${hudHoverClass()}`}
              >
                <Ico
                  icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
                  size={14}
                  class={hudMutedClass()}
                />
              </View>
              <Text
                class="text-[13.5px] font-semibold line-clamp-1 min-w-0"
                style={{ color: activeTheme().text, flexShrink: 1 }}
              >
                {truncateTitle(book()?.title ?? "正在加载…", 18)}
              </Text>
              <If when={Boolean(book()?.format)}>
                <View class="rounded px-1.5 py-0.5" style={{ backgroundColor: hudPillBg() }}>
                  <Text class="text-[10px] font-semibold uppercase" style={{ color: hudMuted() }}>
                    {book()?.format}
                  </Text>
                </View>
              </If>
            </View>

            {/* Right: PDF Zoom, Timer, Search, TTS, Aa, Inspector, Overflow */}
            <View class="flex-row flex-wrap items-center gap-1.5" style={{ maxWidth: "100%" }}>
              {/* PDF 4-View Mode Switcher (Original / Split / Reflow / Translation) */}
              <If when={isPdf()}>
                <View class="flex-row items-center rounded-lg border p-0.5 h-7" style={{ borderColor: activeTheme().border, backgroundColor: hudPillBg() }}>
                  {(
                    [
                      { id: "original", label: "原文" },
                      { id: "split", label: "对照" },
                      { id: "reflow", label: "重排" },
                      { id: "translation", label: "译文" },
                    ] as const
                  ).map((item) => (
                    <View
                      onPress={() => switchPdfViewMode(item.id)}
                      role="button"
                      activeStyle={sipPressStyle(false, 0.96)}
                      style={{
                        cursor: "pointer",
                        backgroundColor: pdfViewMode() === item.id ? hudPillActiveBg() : "transparent",
                        ...sipColorTransition(120),
                      }}
                      class={
                        pdfViewMode() === item.id
                          ? "px-2 py-0.5 rounded-md"
                          : `px-2 py-0.5 rounded-md ${hudHoverClass()}`
                      }
                    >
                      <Text
                        class={
                          pdfViewMode() === item.id
                            ? "text-[11px] font-semibold"
                            : "text-[11px]"
                        }
                        style={{ color: pdfViewMode() === item.id ? hudFg() : hudMuted() }}
                      >
                        {item.label}
                      </Text>
                    </View>
                  ))}
                </View>
                <View
                  testID="pdf-annot-toggle"
                  onPress={togglePdfAnnotBar}
                  role="button"
                  activeStyle={sipPressStyle(false, 0.96)}
                  style={{
                    cursor: "pointer",
                    backgroundColor: pdfAnnotBarOpen() ? "rgba(233,111,26,0.14)" : hudPillBg(),
                    borderColor: pdfAnnotBarOpen() ? "rgba(233,111,26,0.45)" : activeTheme().border,
                    ...sipColorTransition(120),
                  }}
                  class="flex-row items-center gap-1 rounded-lg border px-2.5 h-7"
                >
                  <Ico icon={PenLine} size={12.5} class={pdfAnnotBarOpen() ? SIP_ACCENT.text : hudMutedClass()} />
                  <Text
                    class="text-[11px] font-semibold"
                    style={{ color: pdfAnnotBarOpen() ? SIP_ACCENT.mark : hudMuted() }}
                  >
                    批注
                  </Text>
                </View>
              </If>
              {/* PDF Independent Zoom Controls (50% - 300%) */}
              <If when={isPdf()}>
                <View class="flex-row items-center rounded-lg border px-1 h-7" style={{ borderColor: activeTheme().border, backgroundColor: hudPillBg() }}>
                  <View
                    onPress={() => {
                      const next = Math.max(0.5, Number((pdfZoom() - 0.25).toFixed(2)));
                      pdfZoom.set(next);
                      postToCanvas({ type: "setPdfZoom", zoom: next });
                    }}
                    role="button"
                    accessibilityLabel="缩小"
                    tooltip={<SipTooltip label="缩小" shortcut="Mod+-" />}
                    activeStyle={sipIconPressStyle(false)}
                    style={{ cursor: "pointer", ...sipButtonTransition() }}
                    class={`px-1.5 py-0.5 rounded ${hudHoverClass()}`}
                  >
                    <Text class="text-[13px] font-semibold" style={{ color: hudMuted() }}>−</Text>
                  </View>
                  <View
                    onPress={() => {
                      pdfZoom.set(1.0);
                      postToCanvas({ type: "setPdfZoom", zoom: 1.0 });
                    }}
                    role="button"
                    accessibilityLabel="重置缩放"
                    tooltip={<SipTooltip label="重置缩放" shortcut="Mod+0" />}
                    activeStyle={sipPressStyle(false, 0.94)}
                    style={{ cursor: "pointer", ...sipButtonTransition() }}
                    class={`px-1.5 py-0.5 rounded ${hudHoverClass()}`}
                  >
                    <Text class="text-[11px] font-medium" style={{ color: hudMuted() }}>
                      {Math.round(pdfZoom() * 100)}%
                    </Text>
                  </View>
                  <View
                    onPress={() => {
                      const next = Math.min(3.0, Number((pdfZoom() + 0.25).toFixed(2)));
                      pdfZoom.set(next);
                      postToCanvas({ type: "setPdfZoom", zoom: next });
                    }}
                    role="button"
                    accessibilityLabel="放大"
                    tooltip={<SipTooltip label="放大" shortcut="Mod+=" />}
                    activeStyle={sipIconPressStyle(false)}
                    style={{ cursor: "pointer", ...sipButtonTransition() }}
                    class={`px-1.5 py-0.5 rounded ${hudHoverClass()}`}
                  >
                    <Text class="text-[13px] font-semibold" style={{ color: hudMuted() }}>+</Text>
                  </View>
                </View>
              </If>

              {/* Reading Timer Pill (hidden by default to reduce visual distraction; background tracking stays active) */}
              <If when={bookAppearance().showReadingTimer === true}>
                <View
                  ref={timerPopoverOpenAnchor.ref}
                  testID="book-reading-timer-pill"
                  onPress={() => {
                    timerPopoverOpen.update((v) => !v);
                    aaPopoverOpen.set(false);
                    overflowOpen.set(false);
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1 rounded-lg px-2 h-7 hover:bg-black/5 dark:hover:bg-white/10 active:opacity-75"
                >
                  <Ico icon={Clock} size={12.5} class="text-muted-foreground" />
                  <Text class="text-[11.5px] font-medium text-muted-foreground">
                    {formatTimer(sessionSeconds())}
                  </Text>
                </View>
              </If>

              {/* Book Search */}
              <View
                testID="book-open-search"
                onPress={() => openNavigation("search")}
                role="button"
                accessibilityLabel={t("bookNav.search")}
                tooltip={<SipTooltip label={() => t("bookNav.search")} />}
                activeStyle={sipIconPressStyle(false)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class={`h-7 w-7 rounded-lg items-center justify-center ${hudHoverClass()}`}
              >
                <Ico icon={Search} size={14} class={hudMutedClass()} />
              </View>

              {/* EPUB3 SMIL / Local Audiobook Read-Along (shown only when active/available; otherwise accessible from overflow menu) */}
              <If when={readAlongOpen() || smilAvailable() || Boolean(bookAudioState()?.attached)}>
              <View
                onPress={() => {
                  const next = !readAlongOpen();
                  readAlongOpen.set(next);
                  if (next) {
                    ttsOpen.set(false);
                    stopTtsPlayback();
                    if (!bookAudioState() && activeBookDetail()?.audioState) {
                      bookAudioState.set(activeBookDetail()!.audioState!);
                    }
                  } else if (smilPlaying()) {
                    postToCanvas({ type: "mediaOverlayPause" });
                  }
                }}
                role="button"
                tooltip={<SipTooltip label={smilAvailable() ? "EPUB3 视听同步" : "本地有声书"} />}
                style={{ cursor: "pointer" }}
                class={
                  readAlongOpen() || smilAvailable() || bookAudioState()?.attached
                    ? "h-7 px-2 rounded-lg bg-sip-dot/12 flex-row items-center gap-1 hover:bg-sip-dot/20 active:opacity-75"
                    : "h-7 w-7 rounded-lg items-center justify-center hover:bg-accent active:opacity-75"
                }
              >
                <Ico
                  icon={Headphones}
                  size={13.5}
                  class={
                    readAlongOpen() || smilPlaying() || bookAudioState()?.attached
                      ? SIP_ACCENT.text
                      : "text-muted-foreground"
                  }
                />
                <If when={smilAvailable() || bookAudioState()?.attached}>
                  <Text class="text-[11px] font-semibold text-sip-accent">
                    {smilAvailable() ? "SMIL" : "有声"}
                  </Text>
                </If>
              </View>
              </If>

              {/* Chapter Inline Bilingual Toggle (EPUB/TXT; shortcut T) */}
              <If when={!isPdf()}>
                <View
                  onPress={toggleBookBilingual}
                  role="button"
                  accessibilityLabel="整章双语对照"
                  tooltip={<SipTooltip label={bilingualOn() ? "关闭整章双语对照 (T)" : "开启整章内联双语对照 (T)"} />}
                  style={{ cursor: "pointer" }}
                  class={
                    bilingualOn()
                      ? "h-7 px-2 rounded-lg bg-sip-dot/12 flex-row items-center gap-1 hover:bg-sip-dot/20 active:opacity-75"
                      : "h-7 px-2 rounded-lg flex-row items-center gap-1 hover:bg-accent active:opacity-75"
                  }
                >
                  <If
                    when={bilingualBusy()}
                    else={<Ico icon={Languages} size={13.5} class={bilingualOn() ? SIP_ACCENT.text : "text-muted-foreground"} />}
                  >
                    <SipSpinner size={11} />
                  </If>
                  <Text class={bilingualOn() ? "text-[11px] font-semibold text-sip-accent" : "text-[11px] text-muted-foreground"}>
                    {bilingualBusy() ? "译中…" : "双语"}
                  </Text>
                </View>
              </If>

              {/* Read-Aloud TTS */}
              <View
                onPress={() => {
                  if (ttsOpen()) {
                    stopTtsPlayback();
                    ttsOpen.set(false);
                  } else {
                    startReadAloud("currentPage");
                  }
                }}
                role="button"
                accessibilityLabel={ttsOpen() ? "停止朗读" : "朗读听书"}
                tooltip={<SipTooltip label={ttsOpen() ? "停止朗读" : "朗读听书"} />}
                style={{ cursor: "pointer" }}
                class={
                  ttsOpen()
                    ? "h-7 px-2 rounded-lg bg-sip-dot/12 flex-row items-center gap-1"
                    : "h-7 w-7 rounded-lg items-center justify-center hover:bg-accent active:opacity-75"
                }
              >
                <If
                  when={ttsOpen() && sipTts.isOwner(BOOK_TTS_OWNER) && sipTts.state() === "loading"}
                  else={
                    <If
                      when={ttsOpen() && sipTts.isOwner(BOOK_TTS_OWNER) && sipTts.state() === "playing"}
                      else={
                        <Ico
                          icon={Volume2}
                          size={14}
                          class={ttsOpen() ? SIP_ACCENT.text : "text-muted-foreground"}
                        />
                      }
                    >
                      <SipLiveEq playing={() => true} />
                    </If>
                  }
                >
                  <SipSpinner size={12} color={SIP_ACCENT.mark} />
                </If>
                <If when={ttsOpen()}>
                  <Text class="text-[11px] font-semibold text-sip-accent">
                    {sipTts.isOwner(BOOK_TTS_OWNER) && sipTts.state() === "loading"
                      ? "合成中…"
                      : sipTts.isOwner(BOOK_TTS_OWNER) && sipTts.state() === "playing"
                        ? "朗读中"
                        : "已暂停"}
                  </Text>
                </If>
              </View>

              {/* Legado 3.0 Source Switcher / Cache / Solidify EPUB */}
              <If when={isNetBookSourcesEnabled()}>
                <BookSourceReaderControls
                  book={book}
                  chapterIdx={() => {
                    const m = currentCfi().match(/\/6\/(\d+)!/);
                    if (m) {
                      const n = Number(m[1]);
                      if (Number.isFinite(n) && n >= 2 && n % 2 === 0) return n / 2 - 1;
                    }
                    const chTitle = currentChapter().trim();
                    if (chTitle) {
                      const idx = toc().findIndex((t) => t.label.trim() === chTitle);
                      if (idx >= 0) return idx;
                    }
                    return book()?.serialMeta?.currentChapterIdx ?? 0;
                  }}
                  onSourceSwitched={(matchedIdx) => {
                    const b = book();
                    if (!b) return;
                    void openBookReader(b.id, { targetCfi: `epubcfi(/6/${2 * (matchedIdx + 1)}!/4/2)` });
                  }}
                />
              </If>

              {/* Aa Appearance & Typography */}
              <View ref={aaPopoverOpenAnchor.ref}
                onPress={() => {
                  aaPopoverOpen.update((v) => !v);
                  timerPopoverOpen.set(false);
                  overflowOpen.set(false);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  aaPopoverOpen()
                    ? "h-7 px-2 rounded-lg bg-primary items-center justify-center"
                    : "h-7 px-2 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 items-center justify-center active:opacity-75"
                }
              >
                <Text
                  class={
                    aaPopoverOpen()
                      ? "text-[12.5px] font-semibold text-primary-foreground"
                      : "text-[12.5px] font-semibold text-muted-foreground"
                  }
                >
                  Aa
                </Text>
              </View>

              {/* Toggle Right 4-Tab Inspector */}
              <View
                testID="book-toggle-inspector"
                onPress={() => inspectorVisible.update((v) => !v)}
                role="button"
                style={{ cursor: "pointer" }}
                class="h-7 w-7 rounded-lg items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 active:opacity-75"
              >
                <Ico
                  icon={inspectorVisible() ? PanelRightClose : PanelRightOpen}
                  size={14}
                  class="text-muted-foreground"
                />
              </View>

              {/* Reader Overflow */}
              <View ref={overflowOpenAnchor.ref}
                testID="book-more-options"
                onPress={() => {
                  overflowOpen.update((v) => !v);
                  aaPopoverOpen.set(false);
                  timerPopoverOpen.set(false);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="h-7 w-7 rounded-lg items-center justify-center hover:bg-black/5 dark:hover:bg-white/10 active:opacity-75"
              >
                <Ico icon={Ellipsis} size={14} class="text-muted-foreground" />
              </View>
            </View>
          </View>
        </If>

        {/* EPUB3 SMIL & Local Audiobook Read-Along Bar */}
        <BookReadAlongBar
          bookId={() => book()?.id ?? ""}
          bookTitle={() => book()?.title ?? ""}
          open={readAlongOpen}
          onClose={() => readAlongOpen.set(false)}
          smilAvailable={smilAvailable}
          smilPlaying={smilPlaying}
          smilRate={smilRate}
          smilError={smilError}
          onSmilCommand={(cmd) => postToCanvas(cmd)}
          audioState={bookAudioState}
          onAudioStateChange={(next) => bookAudioState.set(next)}
          currentFraction={currentFraction}
          onSyncBookToFraction={(frac) =>
            postToCanvas({ type: "navigate", action: "gotoFraction", target: frac })
          }
        />

        {/* Unified Zero-Jitter Read-Aloud Transport Bar */}
        <If when={ttsOpen()}>
          <TtsTransportBar
            hudBackdrop
            spotlight={() => Boolean(bookAppearance().ttsSpotlight)}
            onToggleSpotlight={() => {
              const next = !bookAppearance().ttsSpotlight;
              void updateBookAppearance({ ttsSpotlight: next });
              postToCanvas({ type: "setTtsSpotlight", enabled: next });
            }}
            onClose={() => {
              stopTtsPlayback();
              ttsOpen.set(false);
            }}
            onLocate={locateActiveTtsSentence}
            onReadFromHere={() => startReadAloud("currentPage")}
          />
        </If>

        {/* Dedicated Zero-Modifier PDF Annotation Bar (Select / Region / Ink / Text / Erase) */}
        <If when={hudVisible() && isPdf() && pdfAnnotBarOpen()}>
          <View
            class="flex-row flex-wrap items-center justify-between gap-2 px-4 py-1.5 border-b"
            style={{
              backgroundColor: activeTheme().dark ? "rgba(28,30,31,0.96)" : "rgba(250,248,244,0.96)",
              borderColor: activeTheme().border,
            }}
          >
            <View class="flex-row flex-wrap items-center gap-2">
              <View class="flex-row items-center rounded-lg border p-0.5" style={{ borderColor: activeTheme().border, backgroundColor: hudPillBg() }}>
                {(
                  [
                    { id: "select", label: "选字" },
                    { id: "region", label: "框选" },
                    { id: "ink", label: "涂画" },
                    { id: "text", label: "打字" },
                    { id: "erase", label: "橡皮擦" },
                  ] as const
                ).map((tool) => (
                  <View
                    onPress={() => pushPdfMarkupConfig({ toolMode: tool.id })}
                    role="button"
                    activeStyle={sipPressStyle(false, 0.96)}
                    style={{
                      cursor: "pointer",
                      backgroundColor: pdfToolMode() === tool.id ? hudPillActiveBg() : "transparent",
                      ...sipColorTransition(120),
                    }}
                    class={
                      pdfToolMode() === tool.id
                        ? "px-2.5 py-0.5 rounded-md"
                        : `px-2.5 py-0.5 rounded-md ${hudHoverClass()}`
                    }
                  >
                    <Text
                      class={pdfToolMode() === tool.id ? "text-[11.5px] font-semibold" : "text-[11.5px]"}
                      style={{ color: pdfToolMode() === tool.id ? hudFg() : hudMuted() }}
                    >
                      {tool.label}
                    </Text>
                  </View>
                ))}
              </View>

              <If when={pdfToolMode() === "region"}>
                <View
                  onPress={() => postToCanvas({ type: "capturePdfFullPage", page: currentPage() })}
                  role="button"
                  activeStyle={sipPressStyle(false, 0.96)}
                  style={{ cursor: "pointer", borderColor: activeTheme().border, backgroundColor: hudPillBg() }}
                  class={`rounded-lg border px-2.5 py-1 ${hudHoverClass()}`}
                >
                  <Text class="text-[11px] font-medium" style={{ color: hudFg() }}>
                    整页截图
                  </Text>
                </View>
                <Text class="text-[11px]" style={{ color: hudMuted() }}>
                  直接拖拽框选，无需按 Alt
                </Text>
              </If>

              <If when={pdfToolMode() === "ink" || pdfToolMode() === "text"}>
                <View class="flex-row items-center gap-1.5">
                  {["#1D1D1D", "#D94B4B", "#2878C8", "#27845B"].map((hex) => (
                    <View
                      onPress={() => pushPdfMarkupConfig({ color: hex })}
                      role="button"
                      activeStyle={sipPressStyle(false, 0.9)}
                      style={{
                        cursor: "pointer",
                        width: 16,
                        height: 16,
                        borderRadius: 99,
                        backgroundColor: hex,
                        borderWidth: 2,
                        borderColor: pdfInkColor() === hex ? SIP_ACCENT.mark : "transparent",
                      }}
                    />
                  ))}
                </View>
                <If
                  when={pdfToolMode() === "ink"}
                  else={
                    <View class="flex-row items-center gap-1">
                      {(
                        [
                          { val: 12, label: "小" },
                          { val: 14, label: "中" },
                          { val: 18, label: "大" },
                        ] as const
                      ).map((sz) => (
                        <View
                          onPress={() => pushPdfMarkupConfig({ fontSize: sz.val })}
                          role="button"
                          style={{
                            cursor: "pointer",
                            backgroundColor: pdfTextFontSize() === sz.val ? hudPillActiveBg() : "transparent",
                          }}
                          class={`rounded px-1.5 py-0.5 ${hudHoverClass()}`}
                        >
                          <Text class="text-[11px]" style={{ color: pdfTextFontSize() === sz.val ? hudFg() : hudMuted() }}>
                            {sz.label}
                          </Text>
                        </View>
                      ))}
                      <Text class="text-[11px]" style={{ color: hudMuted() }}>点击页内空白打字</Text>
                    </View>
                  }
                >
                  <View class="flex-row items-center gap-1">
                    {(
                      [
                        { val: 2, label: "细" },
                        { val: 3, label: "中" },
                        { val: 6, label: "粗" },
                      ] as const
                    ).map((sw) => (
                      <View
                        onPress={() => pushPdfMarkupConfig({ strokeWidth: sw.val })}
                        role="button"
                        style={{
                          cursor: "pointer",
                          backgroundColor: pdfInkWidth() === sw.val ? hudPillActiveBg() : "transparent",
                        }}
                        class={`rounded px-1.5 py-0.5 ${hudHoverClass()}`}
                      >
                        <Text class="text-[11px]" style={{ color: pdfInkWidth() === sw.val ? hudFg() : hudMuted() }}>
                          {sw.label}
                        </Text>
                      </View>
                    ))}
                  </View>
                </If>
              </If>
            </View>

            <View class="flex-row items-center gap-1">
              <View
                onPress={() => postToCanvas({ type: "pdfMarkupUndo" })}
                role="button"
                style={{ cursor: pdfMarkupCanUndo() ? "pointer" : "default", opacity: pdfMarkupCanUndo() ? 1 : 0.4 }}
                class={`rounded-md px-2 py-1 ${hudHoverClass()}`}
              >
                <Text class="text-[11px]" style={{ color: hudFg() }}>撤销</Text>
              </View>
              <View
                onPress={() => postToCanvas({ type: "pdfMarkupRedo" })}
                role="button"
                style={{ cursor: pdfMarkupCanRedo() ? "pointer" : "default", opacity: pdfMarkupCanRedo() ? 1 : 0.4 }}
                class={`rounded-md px-2 py-1 ${hudHoverClass()}`}
              >
                <Text class="text-[11px]" style={{ color: hudFg() }}>重做</Text>
              </View>
              <View
                onPress={() => pushPdfMarkupConfig({ hidden: !pdfMarkupHidden() })}
                role="button"
                style={{ cursor: "pointer" }}
                class={`flex-row items-center gap-1 rounded-md px-2 py-1 ${hudHoverClass()}`}
              >
                <Ico icon={pdfMarkupHidden() ? Eye : EyeOff} size={12.5} class={hudMutedClass()} />
                <Text class="text-[11px]" style={{ color: hudMuted() }}>
                  {pdfMarkupHidden() ? "显示" : "隐藏"}
                </Text>
              </View>
              <View
                onPress={() => {
                  pdfAnnotBarOpen.set(false);
                  pushPdfMarkupConfig({ toolMode: "select" });
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class={`rounded-md p-1 ${hudHoverClass()}`}
              >
                <Ico icon={X} size={13} class={hudMutedClass()} />
              </View>
            </View>
          </View>
        </If>

        {/* Native WKWebView Book Rendering Canvas */}
        <View class="flex-1 relative overflow-hidden" ref={r=>{canvas=r;}}
          onLayout={e => resizeCanvas(Math.round(e.bounds.size.width))}>
          <If
            when={Boolean(detail()?.engineUrl) && !activeBookLoading()}
            else={
              <View class="flex-1 items-center justify-center gap-3">
                <SipSpinner size={24} />
                <Text class="text-[13px] text-muted-foreground">正在准备书页引擎…</Text>
              </View>
            }
          >
            <If
              when={!legadoBlockReason()}
              else={
                <View class="flex-1 items-center justify-center px-6">
                  <View class="max-w-[440px] w-full rounded-xl border border-border bg-card p-6 gap-3">
                    <Text class="text-[15px] font-semibold text-foreground">
                      当前版本无法打开此网络书源书籍
                    </Text>
                    <Text class="text-[13px] leading-[20px] text-muted-foreground">
                      {legadoBlockReason()}
                    </Text>
                    <View class="flex-row items-center gap-2.5 pt-2">
                      <View
                        testID="legado-fallback-back"
                        role="button"
                        style={{ cursor: "pointer" }}
                        onPress={() => openBookshelf("all")}
                        class="h-8 px-3.5 rounded-lg border border-border bg-background items-center justify-center hover:bg-muted active:opacity-75"
                      >
                        <Text class="text-[12.5px] font-medium text-foreground">返回书架</Text>
                      </View>
                      <View
                        testID="legado-fallback-remove"
                        role="button"
                        aria-disabled={removingBlockedBook()}
                        style={{ cursor: removingBlockedBook() ? "default" : "pointer" }}
                        onPress={() => {
                          const b = book();
                          if (!b || removingBlockedBook()) return;
                          removingBlockedBook.set(true);
                          void removeBookFromLibrary(b.id, false)
                            .then(() => {
                              notify(`已从书架移除《${b.title}》`);
                              openBookshelf("all");
                            })
                            .catch((e) => {
                              notify(`移除失败：${String(e).replace(/^Error:\s*/i, "")}`, "error");
                            })
                            .finally(() => removingBlockedBook.set(false));
                        }}
                        class="h-8 px-3.5 rounded-lg border border-destructive/30 bg-destructive/10 items-center justify-center hover:bg-destructive/15 active:opacity-75"
                      >
                        <Text class="text-[12.5px] font-medium text-destructive">
                          {() => (removingBlockedBook() ? "移除中…" : "从书架移除")}
                        </Text>
                      </View>
                    </View>
                  </View>
                </View>
              }
            >
              <BookCanvas
                ref={(r) => {
                  webViewRef = r;
                }}
                src={detail()!.engineUrl}
                onMessage={handleWebViewMessage}
                class="flex-1 w-full h-full"
              />
            </If>
          </If>

          <If when={selection() && selectionBounds() && book()}>
            <Overlay anchor={selectionBounds()} placement="top" align="center" offset={8} margin={12}
              onPressOutside={clearSelection} onCancel={clearSelection}>
              <If
                when={Boolean(inlinePopoverMode())}
                else={
                  <If
                    when={Boolean(selection()?.imageDataUrl)}
                    else={
                      <SelectionBar
                        prefix="book"
                        passage={selectedPassage}
                        matchedHighlight={matchedBookHighlight}
                        close={clearSelection}
                        hold={(v) => held.set(v)}
                        noteOpen={selectionNoteOpen}
                        ask={askAboutSelection}
                        read={() => {
                          startReadAloud("selection");
                          selection.set(null);
                          held.set(false);
                        }}
                        onLookup={() => openSelectionPopover("lookup")}
                        onTranslate={() => openSelectionPopover("translate")}
                        canLookup={/[a-zA-Z]/.test(selection()?.text ?? "")}
                      />
                    }
                  >
                    <View class="flex-row items-center gap-1 rounded-xl border border-border bg-card px-2 py-1.5 shadow-lg">
                      <View
                        onPress={askAboutSelection}
                        role="button"
                        activeStyle={sipPressStyle(false, 0.96)}
                        style={{ cursor: "pointer", ...sipButtonTransition() }}
                        class="flex-row items-center gap-1 rounded-lg bg-[#E96F1A]/12 px-2.5 py-1 hover:bg-[#E96F1A]/20"
                      >
                        <Ico icon={Feather} size={13} class={SIP_ACCENT.text} />
                        <Text class="text-[12px] font-medium text-sip-accent">看图问 AI</Text>
                      </View>
                      <View
                        onPress={() => {
                          const url = selection()?.imageDataUrl || "";
                          if (!url) return;
                          void sipApi
                            .savePoster(url)
                            .then((saved) => notifyFileSaved(`已保存截图至 ${saved.filePath}`, saved.filePath))
                            .catch((e) => notify(`保存截图失败：${String(e)}`, "error"));
                          clearSelection();
                        }}
                        role="button"
                        activeStyle={sipPressStyle(false, 0.96)}
                        style={{ cursor: "pointer", ...sipButtonTransition() }}
                        class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-accent"
                      >
                        <Ico icon={ImageIcon} size={13} class="text-foreground" />
                        <Text class="text-[12px] text-foreground">保存 PNG</Text>
                      </View>
                      <View
                        onPress={() => {
                          const sel = selection();
                          if (sel) postToCanvas({ type: "openPdfPageLightbox", page: sel.page, rect: sel.regionRect });
                          clearSelection();
                        }}
                        role="button"
                        activeStyle={sipPressStyle(false, 0.96)}
                        style={{ cursor: "pointer", ...sipButtonTransition() }}
                        class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-accent"
                      >
                        <Text class="text-[12px] text-foreground">灯箱放大</Text>
                      </View>
                      <View
                        onPress={() => {
                          const b = book();
                          const sel = selection();
                          if (b && sel) {
                            void saveHighlight({
                              sourceKind: "book",
                              sourceId: b.id,
                              sourceTitle: b.title,
                              sourceAuthor: b.author || "",
                              sourceUrl: `sip://book/${encodeURIComponent(b.id)}?cfi=${encodeURIComponent(sel.cfi)}&page=${sel.page}`,
                              quoteOrig: sel.text,
                              timeLabel: `第 ${sel.page} 页 · 图表区域`,
                              note: "",
                              color: encodeHighlightColor("amber", "marker"),
                            }).then(() => notify("已保存图表区域批注"));
                          }
                          clearSelection();
                        }}
                        role="button"
                        activeStyle={sipPressStyle(false, 0.96)}
                        style={{ cursor: "pointer", ...sipButtonTransition() }}
                        class="flex-row items-center gap-1 rounded-lg px-2 py-1 hover:bg-accent"
                      >
                        <Ico icon={Highlighter} size={13} class="text-foreground" />
                        <Text class="text-[12px] text-foreground">区域批注</Text>
                      </View>
                    </View>
                  </If>
                }
              >
                <If when={resolvedPopoverMode()}>
                  <BookSelectionPopover
                    mode={() => resolvedPopoverMode() || "lookup"}
                    passage={selectedPassage}
                    onModeChange={openSelectionPopover}
                    onClose={clearSelection}
                  />
                </If>
              </If>
            </Overlay>
          </If>

          <If when={activeHighlightItem() && activeHighlightBounds()}>
            <Overlay
              anchor={activeHighlightBounds()}
              placement="top"
              align="center"
              offset={8}
              margin={12}
              onPressOutside={clearActiveHighlight}
              onCancel={clearActiveHighlight}
            >
              <BookHighlightPopover
                highlight={() => activeHighlightItem()!}
                onClose={clearActiveHighlight}
                onViewInInspector={() => {
                  inspectorTab.set("notes");
                  inspectorVisible.set(true);
                  clearActiveHighlight();
                }}
              />
            </Overlay>
          </If>

          {/* Popover: Aa Appearance & 12 Reading Themes (Native Popover Vibrancy) */}
          <If when={aaPopoverOpen()}>
            <Popup anchor={aaPopoverOpenAnchor} close={()=>aaPopoverOpen.set(false)}>
            <View
              class="w-[320px] max-h-[82%] rounded-2xl border border-border bg-card shadow-2xl overflow-hidden"
            >
              <Scroll contentStyle={{ padding: 16, gap: 14 }}>
                <View class="flex-row items-center justify-between">
                  <Text class="text-[13.5px] font-semibold text-foreground">
                    阅读排版与主题
                  </Text>
                  <View onPress={() => aaPopoverOpen.set(false)} role="button" style={{ cursor: "pointer" }}>
                    <Ico icon={X} size={14} class="text-muted-foreground" />
                  </View>
                </View>

                {/* 12 Themes Swatch Grid */}
                <View class="gap-1.5">
                  <Text class="text-[11.5px] font-medium text-muted-foreground">12 套阅读纸张主题</Text>
                  <View class="flex-row flex-wrap gap-1.5">
                    {BOOK_THEMES.map((t) => (
                      <View
                        onPress={() => void updateBookAppearance({ theme: t.id, eink: false })}
                        role="button"
                        style={{
                          cursor: "pointer",
                          backgroundColor: t.bg,
                          borderColor: bookAppearance().theme === t.id ? SIP_ACCENT.mark : t.border,
                          borderWidth: 2,
                        }}
                        class="rounded-lg px-2.5 py-1.5"
                      >
                        <Text class="text-[11px] font-medium" style={{ color: t.text }}>
                          {t.label}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>

                {/* Bundled + Imported + System Fonts (Chinese & English) */}
                <FontChipStrip
                  title="中文字体"
                  modalTitle="电子书阅读字体"
                  compact={true}
                  showImportButton={true}
                  applyImportToBook={true}
                  value={() => bookAppearance().fontFamily}
                  onChange={(fontFamily) => void updateBookAppearance({ fontFamily })}
                  onBeforeOpenModal={() => aaPopoverOpen.set(false)}
                />

                <EnglishFontChipStrip
                  title="英文字体"
                  scope="book"
                  compact={true}
                  collapsible={true}
                  globalEnglishFont={() => sipSettings().englishFontFamily ?? ""}
                  value={() => bookAppearance().englishFontFamily ?? ""}
                  onChange={(englishFontFamily) =>
                    void updateBookAppearance({ englishFontFamily })
                  }
                  onBeforeOpenModal={() => aaPopoverOpen.set(false)}
                />

                {/* Font Size, English Size Offset & Line Height */}
                <View class="flex-row items-center justify-between">
                  <Text class="text-[12px] text-muted-foreground">字号 ({bookAppearance().fontSize}px)</Text>
                  <View class="flex-row items-center gap-1.5">
                    <SipButton
                      label="A−"
                      variant="secondary"
                      onPress={() =>
                        void updateBookAppearance({ fontSize: Math.max(12, bookAppearance().fontSize - 1) })
                      }
                    />
                    <SipButton
                      label="A+"
                      variant="secondary"
                      onPress={() =>
                        void updateBookAppearance({ fontSize: Math.min(36, bookAppearance().fontSize + 1) })
                      }
                    />
                  </View>
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[12px] text-muted-foreground">英文字号偏移</Text>
                  <EnglishSizeOffsetControl
                    compact={true}
                    testIDPrefix="book-en-offset"
                    value={() => bookAppearance().englishFontSizeOffset ?? 0}
                    onChange={(englishFontSizeOffset) =>
                      void updateBookAppearance({ englishFontSizeOffset })
                    }
                  />
                </View>

                <View class="flex-row items-center justify-between">
                  <Text class="text-[12px] text-muted-foreground">行距 ({bookAppearance().lineHeight.toFixed(2)})</Text>
                  <View class="flex-row items-center gap-1.5">
                    <SipButton
                      label="紧"
                      variant="secondary"
                      onPress={() =>
                        void updateBookAppearance({
                          lineHeight: Math.max(1.3, Number((bookAppearance().lineHeight - 0.1).toFixed(2))),
                        })
                      }
                    />
                    <SipButton
                      label="松"
                      variant="secondary"
                      onPress={() =>
                        void updateBookAppearance({
                          lineHeight: Math.min(2.4, Number((bookAppearance().lineHeight + 0.1).toFixed(2))),
                        })
                      }
                    />
                  </View>
                </View>

                {/* Read Mode & Columns */}
                <View class="flex-row items-center justify-between">
                  <Text class="text-[12px] text-muted-foreground">翻页与分栏</Text>
                  <View class="flex-row gap-1.5">
                    <SipButton
                      label={bookAppearance().readMode === "paginated" ? "翻页 ✓" : "翻页"}
                      variant={bookAppearance().readMode === "paginated" ? "primary" : "secondary"}
                      onPress={() => void updateBookAppearance({ readMode: "paginated" })}
                    />
                    <SipButton
                      label={bookAppearance().readMode === "scroll" ? "滚动 ✓" : "滚动"}
                      variant={bookAppearance().readMode === "scroll" ? "primary" : "secondary"}
                      onPress={() => void updateBookAppearance({ readMode: "scroll" })}
                    />
                    <SipButton
                      label={bookAppearance().columns === "2" ? "双页 ✓" : "双页"}
                      variant={bookAppearance().columns === "2" ? "primary" : "secondary"}
                      onPress={() =>
                        void updateBookAppearance({
                          columns: bookAppearance().columns === "2" ? "1" : "2",
                        })
                      }
                    />
                  </View>
                </View>

                {/* Extra toggles: Calibre blank paragraph compression & E-ink */}
                <View class="flex-row flex-wrap gap-2 pt-2 border-t border-border">
                  <SipButton
                    label={bookAppearance().compactEpubSpacers ? "压缩 Calibre 空行 ✓" : "压缩 Calibre 空行"}
                    variant="secondary"
                    onPress={() =>
                      void updateBookAppearance({
                        compactEpubSpacers: !bookAppearance().compactEpubSpacers,
                      })
                    }
                  />
                  <SipButton
                    label={bookAppearance().eink ? "电子墨水屏 ✓" : "电子墨水屏"}
                    variant="secondary"
                    onPress={() => void updateBookAppearance({ eink: !bookAppearance().eink })}
                  />
                </View>
              </Scroll>
            </View>
            </Popup>
          </If>

          {/* Popover: Reading Timer */}
          <If when={bookAppearance().showReadingTimer === true && timerPopoverOpen()}>
            <Popup anchor={timerPopoverOpenAnchor} close={()=>timerPopoverOpen.set(false)}>
            <View
              class="w-[220px] rounded-xl border border-border bg-card p-3.5 gap-2 shadow-xl"
            >
              <Text class="text-[12px] font-semibold text-foreground">阅读计时器</Text>
              <Text class="text-[12px] text-muted-foreground">本次已读：{formatTimer(sessionSeconds())}</Text>
              <Text class="text-[12px] text-muted-foreground">
                本书累计：{Math.round(((book()?.readingSeconds ?? 0) + sessionSeconds()) / 60)} 分钟
              </Text>
              <SipButton
                label="重置本书计时"
                icon={RotateCcw}
                variant="secondary"
                onPress={async () => {
                  const b = book();
                  if (b) {
                    await sipApi.resetBookTimer(b.id);
                    activeBookDetail.update((cur) =>
                      cur && cur.book.id === b.id
                        ? { ...cur, book: { ...cur.book, readingSeconds: 0 } }
                        : cur
                    );
                    books.update((list) =>
                      list.map((x) => (x.id === b.id ? { ...x, readingSeconds: 0 } : x))
                    );
                  }
                  sessionSeconds.set(0);
                  timerPopoverOpen.set(false);
                  notify("已重置本书阅读计时");
                }}
              />
            </View>
            </Popup>
          </If>

          {/* Popover: Overflow Menu */}
          <If when={overflowOpen()}>
            <Popup anchor={overflowOpenAnchor} close={()=>overflowOpen.set(false)}>
            <View
              class="w-[210px] rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-xl"
            >
              <View
                onPress={() => {
                  overflowOpen.set(false);
                  focusMode.update((v) => !v);
                  if (focusMode()) hudVisible.set(false);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg px-3 py-2 hover:bg-accent"
              >
                <Text class="text-[12.5px] text-foreground">
                  {focusMode() ? "退出专注隐匿 HUD" : "专注阅读模式（点中央唤出 HUD）"}
                </Text>
              </View>
              <View
                testID="book-overflow-toggle-timer"
                onPress={() => {
                  const next = bookAppearance().showReadingTimer !== true;
                  overflowOpen.set(false);
                  if (!next) timerPopoverOpen.set(false);
                  void updateBookAppearance({ showReadingTimer: next });
                  notify(next ? "已开启顶栏阅读计时器" : "已隐藏顶栏阅读计时器（后台仍累计时长）");
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg px-3 py-2 hover:bg-accent active:opacity-75"
              >
                <Text class="text-[12.5px] text-foreground">
                  {bookAppearance().showReadingTimer === true
                    ? "隐藏顶栏阅读计时器"
                    : "显示顶栏阅读计时器"}
                </Text>
              </View>
              <View
                onPress={async () => {
                  overflowOpen.set(false);
                  const b = book();
                  if (!b) return;
                  const res = await sipApi.exportBookReadingNote(b.id);
                  await Clipboard.write({ text: res.markdown });
                  notify(`已复制《${b.title}》Markdown 笔记`);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg px-3 py-2 hover:bg-accent"
              >
                <Text class="text-[12.5px] text-foreground">导出本书 Markdown 笔记</Text>
              </View>
              <View
                onPress={() => {
                  overflowOpen.set(false);
                  void exportBookNoteToFolder();
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded-lg px-3 py-2 hover:bg-accent active:opacity-75"
              >
                <Text class="text-[12.5px] text-foreground">同步/导出 Markdown 到文件夹…</Text>
              </View>
              <If when={isPdf()}>
                <View
                  onPress={() => {
                    overflowOpen.set(false);
                    inspectorTab.set("notes");
                    inspectorVisible.set(true);
                    void runSmartAnnotations();
                  }}
                  role="button"
                  style={{ cursor: smartAnnotBusy() ? "default" : "pointer" }}
                  class="rounded-lg px-3 py-2 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[12.5px] text-foreground">
                    {smartAnnotBusy() ? "正在生成 AI 标重点候选…" : "AI 预读标重点（本页）"}
                  </Text>
                </View>
                <View
                  onPress={() => {
                    overflowOpen.set(false);
                    postToCanvas({ type: "openPdfPageLightbox", page: currentPage() });
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-lg px-3 py-2 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[12.5px] text-foreground">打开原页高清灯箱</Text>
                </View>
                <View
                  onPress={() => {
                    overflowOpen.set(false);
                    triggerExportAnnotatedPdf();
                  }}
                  role="button"
                  style={{ cursor: exportingAnnotatedPdf() ? "default" : "pointer" }}
                  class="rounded-lg px-3 py-2 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[12.5px] text-foreground">
                    {exportingAnnotatedPdf()
                      ? "正在导出带批注 PDF…"
                      : "导出带批注原版 PDF（兼容预览）"}
                  </Text>
                </View>
                <View
                  onPress={() => {
                    overflowOpen.set(false);
                    void ensurePdfLayoutModel();
                  }}
                  role="button"
                  style={{ cursor: layoutModelBusy() ? "default" : "pointer" }}
                  class="rounded-lg px-3 py-2 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[12.5px] text-foreground">
                    {layoutModelBusy()
                      ? "正在下载本地版面模型…"
                      : "下载本地深度版面模型（67MB）"}
                  </Text>
                </View>
              </If>
              <If when={currentBookUndoStack().length > 0}>
                <View
                  onPress={() => {
                    overflowOpen.set(false);
                    void undoLastHighlight();
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-lg px-3 py-2 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[12.5px] text-foreground">
                    撤销最近批注（{currentBookUndoStack().length}）
                  </Text>
                </View>
              </If>
              <View
                onPress={() => {
                  overflowOpen.set(false);
                  const b = book();
                  if (b) metaScraperBookId.set(b.id);
                }}
                role="button"
                activeStyle={sipPressStyle(false, 0.985)}
                style={{ cursor: "pointer", ...sipColorTransition(120) }}
                class="rounded-lg px-3 py-2 hover:bg-accent"
              >
                <Text class="text-[12.5px] text-foreground">
                  查找封面和作者…
                </Text>
              </View>
              <View
                onPress={() => {
                  overflowOpen.set(false);
                  readAlongOpen.set(true);
                }}
                role="button"
                activeStyle={sipPressStyle(false, 0.985)}
                style={{ cursor: "pointer", ...sipColorTransition(120) }}
                class="rounded-lg px-3 py-2 hover:bg-accent"
              >
                <Text class="text-[12.5px] text-foreground">
                  视听同步 / 关联本地有声书…
                </Text>
              </View>
              <View
                onPress={() => {
                  overflowOpen.set(false);
                  const b = book();
                  if (b) kindleModalBookId.set(b.id);
                }}
                role="button"
                activeStyle={sipPressStyle(false, 0.985)}
                style={{ cursor: "pointer", ...sipColorTransition(120) }}
                class="rounded-lg px-3 py-2 hover:bg-accent"
              >
                <Text class="text-[12.5px] text-foreground">
                  Kindle / KOReader 传书与同步…
                </Text>
              </View>
              <View
                onPress={() => {
                  overflowOpen.set(false);
                  const b = book();
                  if (b) void updateBookStatusOrMeta(b.id, { status: "finished" });
                  notify("已标记本书为「已读」");
                }}
                role="button"
                activeStyle={sipPressStyle(false, 0.985)}
                style={{ cursor: "pointer", ...sipColorTransition(120) }}
                class="rounded-lg px-3 py-2 hover:bg-accent"
              >
                <Text class="text-[12.5px] text-foreground">标记为已读</Text>
              </View>
            </View>
            </Popup>
          </If>
        </View>

        {/* Bottom Quiet Navigation Bar */}
        <If when={hudVisible()}>
          <View
            onLayout={e => compactFooter.set(e.bounds.size.width < 500)}
            class={`flex-row items-center justify-between border-t ${compactFooter() ? "px-2" : "px-5"}`}
            style={{
              height: 44,
              backgroundColor: activeTheme().dark ? "rgba(24,26,27,0.96)" : "rgba(255,255,255,0.94)",
              borderColor: activeTheme().border,
            }}
          >
            <View
              testID="book-previous-page"
              onPress={() => postToCanvas({ type: "navigate", action: "prev" })}
              role="button"
              accessibilityLabel={t("bookNav.previous")}
              tooltip={<SipTooltip label={() => t("bookNav.previous")} shortcut="← / ↑ / K / ⇧Space" placement="top" />}
              activeStyle={sipPressStyle(false, 0.95)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class={`flex-row items-center gap-1 rounded-lg px-2.5 py-1 ${hudHoverClass()}`}
            >
              <Ico icon={ChevronLeft} size={14} class={hudMutedClass()} />
              <If when={!compactFooter()}><Text class="text-[12px]" style={{ color: hudMuted() }}>{t("bookNav.previous")}</Text></If>
            </View>

            <View class="flex-1 min-w-0 flex-row items-center justify-center gap-3 overflow-hidden">
              <If when={toc().length > 0}>
                <View
                  testID="book-open-toc"
                  onPress={() => openNavigation("toc")}
                  role="button"
                  accessibilityLabel={t("bookNav.openContents")}
                  tooltip={<SipTooltip label={() => t("bookNav.openContents")} placement="top" />}
                  activeStyle={sipPressStyle(false, 0.95)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class={`flex-row items-center gap-1 rounded-lg px-2 py-1 ${hudHoverClass()}`}
                >
                  <Ico icon={LayoutList} size={14} class={hudMutedClass()} />
                  <If when={!compactFooter()}><Text class="text-[12px]" style={{ color: hudMuted() }}>{t("bookNav.contents")}</Text></If>
                </View>
              </If>
              <If when={Boolean(returnPoint())}>
                <View
                  testID="book-return-to-origin"
                  onPress={returnToOrigin}
                  role="button"
                  accessibilityLabel={returnLabel()}
                  tooltip={<SipTooltip label={returnLabel} placement="top" />}
                  style={{ cursor: "pointer", maxWidth: "50%" }}
                  class="rounded-md bg-[#E96F1A]/10 px-2 py-0.5 hover:bg-[#E96F1A]/20 active:opacity-75"
                >
                  <Text class="text-[11.5px] font-medium text-sip-accent line-clamp-1">
                    {compactFooter() ? "↩" : `↩ ${returnLabel()}`}
                  </Text>
                </View>
              </If>
              <View class="flex-1 min-w-0 h-6 items-center justify-center overflow-hidden"
                onLayout={e => positionWidth.set(Math.floor(e.bounds.size.width))}>
                <ReadingProgressText visible={readingPulse.visible() && !!positionLabel()}
                  label={positionLabel()} color={hudMuted()} testID="book-reading-progress" />
              </View>
            </View>

            <View
              testID="book-next-page"
              onPress={() => postToCanvas({ type: "navigate", action: "next" })}
              role="button"
              accessibilityLabel={t("bookNav.next")}
              tooltip={<SipTooltip label={() => t("bookNav.next")} shortcut="→ / ↓ / J / Space" placement="top" />}
              activeStyle={sipPressStyle(false, 0.95)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class={`flex-row items-center gap-1 rounded-lg px-2.5 py-1 ${hudHoverClass()}`}
            >
              <If when={!compactFooter()}><Text class="text-[12px]" style={{ color: hudMuted() }}>{t("bookNav.next")}</Text></If>
              <Ico icon={ChevronRight} size={14} class={hudMutedClass()} />
            </View>
          </View>
        </If>
      </View>

      {/* Right Resizable 4-Tab Reading Companion Inspector */}
      <If when={inspectorVisible() && Boolean(book())}>
        <Splitter
          testID="splitter-book-inspector"
          value={() => Math.max(INSPECTOR_MIN_WIDTH, inspectorWidth())}
          min={INSPECTOR_MIN_WIDTH}
          max={540}
          defaultValue={360}
          edge="left"
          onChange={(w) => inspectorWidth.set(Math.max(INSPECTOR_MIN_WIDTH, w))}
          onCommit={(w) => void updateSipTypography({ inspectorWidth: Math.max(INSPECTOR_MIN_WIDTH, w) })}
        />
        <BookReaderInspector
          book={() => book()!}
          tab={inspectorTab}
          requestedNavSubTab={requestedNavSubTab}
          onTabChange={(t) => inspectorTab.set(t)}
          width={() => Math.max(INSPECTOR_MIN_WIDTH, inspectorWidth())}
          toc={toc}
          bookmarks={bookmarks}
          chats={chats}
          initialDraft={() => detail()?.draft ?? ""}
          currentCfi={currentCfi}
          currentPage={currentPage}
          currentFraction={currentFraction}
          currentChapter={currentChapter}
          aiContext={aiContext}
          onDetachAiContext={() => aiContext.set(null)}
          searchHits={searchHits}
          searchBusy={searchBusy}
          onRunSearch={(q) => {
            if (!q.trim()) {
              searchHits.set([]);
              postToCanvas({ type: "searchClear" });
              return;
            }
            const curBook = book();
            if (curBook?.format === "legado") {
              const reqSeq = ++activeSearchId;
              searchBusy.set(true);
              void sipApi
                .searchLegadoCachedChapters(curBook.id, q.trim())
                .then((res) => {
                  if (reqSeq !== activeSearchId) return;
                  searchHits.set(res.hits);
                  if (res.hits.length === 0) {
                    notify(`已检索 ${res.cachedChapters}/${res.totalChapters} 个已缓存章节，暂未命中`);
                  }
                })
                .catch((e) => notify(`搜索失败：${String(e)}`, "error"))
                .finally(() => {
                  if (reqSeq === activeSearchId) searchBusy.set(false);
                });
              return;
            }
            activeSearchId++;
            searchBusy.set(true);
            postToCanvas({ type: "search", query: q, requestId: activeSearchId });
          }}
          onJumpTo={jumpTo}
          onBookmarksChanged={(list) => bookmarks.set(list)}
          onChatsChanged={(list) => chats.set(list)}
          smartCandidates={smartCandidates}
          smartAnnotBusy={smartAnnotBusy}
          smartAnnotIntensity={smartAnnotIntensity}
          onSmartIntensityChange={(next) => smartAnnotIntensity.set(next)}
          onRunSmartAnnotations={() => void runSmartAnnotations()}
          onAcceptSmartCandidate={(c) => void acceptSmartCandidate(c)}
          onDismissSmartCandidate={(id) =>
            syncSmartCandidatesToCanvas(smartCandidates().filter((item) => item.id !== id))
          }
          onAcceptAllSmartCandidates={() => void acceptAllSmartCandidates()}
          onClearSmartCandidates={() => syncSmartCandidatesToCanvas([])}
          onExportBookNoteToFolder={() => void exportBookNoteToFolder()}
          onRequestVideoChapter={() =>
            new Promise<string>((resolve) => {
              const requestId = ++videoChapterId;
              const bookId = book()?.id;
              if (!bookId || isPdf()) return resolve("");
              pendingVideoChapters.set(requestId, { bookId, resolve });
              postToCanvas({ type: "extractAiContext", mode: "videoChapter", requestId });
              setTimeout(() => {
                if (pendingVideoChapters.delete(requestId)) resolve("");
              }, 2500);
            })
          }
          onRequestChapterText={() =>
            new Promise<string>((resolve) => {
              pendingChapterResolver = resolve;
              postToCanvas({ type: "extractAiContext", mode: "page" });
              setTimeout(() => {
                if (pendingChapterResolver === resolve) {
                  pendingChapterResolver = null;
                  resolve(aiContext()?.text || "");
                }
              }, 2500);
            })
          }
        />
      </If>
    </View>
  );
}
