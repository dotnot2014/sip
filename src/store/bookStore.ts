/**
 * [INPUT]: NSH Storage 保存书摘排版。拖入保留原始文件 URL。选择器和无路径附件传入字节。depends on nsh (Picker, signal, computed), sipApi, appStore (selectChannel, notify, loadHighlights, forgetImportedFontSettings), utils/fonts (registerCustomFontNative, registeredCustomFamilies, 中英文字体预设), utils/i18n, types
 * [OUTPUT]: 书架仅接收末次刷新。等待中有书目变更则重读。封面地址包含书籍更新时间。打开在线书前核对引擎、书源和目录。文件选择器接收 DOCX、ODT、RTF。原生端转换为书库 HTML 副本。助理确认书籍可读才导航并保留返回点。书架与阅读器通过统一栏目入口切换。新增 `trackBookProgressSave` 串行等待阅读器退出/切书时的异步进度落盘，确保书架刷新与 WebDAV 同步永远读取最新进度。从金句打开时将目标位置随书籍详情交给画布。详情与书摘通过原生缓存复用全书热门榜和条数。提供书架可见性与双来源笔记。SHELF_NOTES_KEY 供书摘和字体移除共用。导入字体后同步原生注册。addCatalogFont 保存已预览字体的实际字族。deleteCustomFont 移除导入字体后清理注册名。isRetainedFontName 保护同名预设和其他导入项。exports reactive book library signals, BookReader state, Picker & Finder drag-and-drop importers (`importDroppedBooks`), local folder import and WeRead matching, deep-link jumper, Calibre/Kindle modal triggers, and reading themes catalog
 * [POS]: Dedicated ebook domain store working alongside appStore without bloating appStore.ts
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Picker, signal, Storage, type PickedFile } from "nsh";
import { sipApi } from "../api/client";
import type {
  BookAppearance,
  BookDetailPayload,
  BookItem,
  BookQuickPrompt,
  BookServerInfo,
  CustomFontEntry,
  HighlightItem,
  InstalledBookPlugin,
  LegadoSourceImportPreview,
  LegadoSourceItem,
  LegadoSourceSummary,
  OpdsCatalog,
  WebDavStatus,
  WeReadBook,
  WeReadStatus,
  WeReadUploadAccount,
} from "../types";
import {
  ENGLISH_FONT_OPTIONS,
  FOLLOW_ZH_FONT,
  isBuiltInFont,
  registerCustomFontNative,
  registeredCustomFamilies,
} from "../utils/fonts";
import { t } from "../utils/i18n";
import { isNetBookSourcesEnabled } from "../utils/labs";
import type { BrowsePoint } from "./navigation";
import { activeChannel, forgetImportedFontSettings, selectChannel, loadHighlights, notify, reloadAfterCloudSync } from "./appStore";

export const DEFAULT_BOOK_APPEARANCE: BookAppearance = {
  theme: "paper",
  fontFamily: "LXGW WenKai",
  englishFontFamily: "",
  englishFontSizeOffset: 0,
  fontSize: 18,
  lineHeight: 1.85,
  textAlign: "left",
  columns: "1",
  readMode: "paginated",
  compactEpubSpacers: true,
  eink: false,
  showImages: true,
  translateTo: "zh-CN",
  translateEngine: "auto",
  importMode: "copy",
  customLibraryDir: "",
  customFonts: [],
  selectionToolbar: ["highlight", "note", "translate", "ask", "poster", "readAloud", "copy"],
  watchFolder: "",
  watchAutoScrape: true,
  showReadingTimer: false,
  ttsSpotlight: false,
  highlightStyle: "marker",
};

export interface BookThemePreset {
  id: string;
  label: string;
  bg: string;
  text: string;
  border: string;
  dark?: boolean;
}

export const BOOK_THEMES: BookThemePreset[] = [
  { id: "auto", label: "跟随系统", bg: "#FAF9F6", text: "#24231F", border: "#E3DFD7" },
  { id: "bright", label: "明亮", bg: "#FFFFFF", text: "#292929", border: "#DEDEDE" },
  { id: "paper", label: "纸白", bg: "#F8F6F0", text: "#24231F", border: "#DCD5C8" },
  { id: "rice", label: "宣纸", bg: "#F8F5EE", text: "#2E2A24", border: "#E2DACE" },
  { id: "warm", label: "暖纸", bg: "#F3EBDD", text: "#30291F", border: "#D5C5AB" },
  { id: "celadon", label: "青瓷", bg: "#EAF0E8", text: "#243029", border: "#C6D3C4" },
  { id: "bamboo", label: "竹青", bg: "#EDF2EC", text: "#27322C", border: "#D3DDD2" },
  { id: "moon", label: "月白", bg: "#EEF2F3", text: "#263238", border: "#C9D2D5" },
  { id: "mist", label: "雾蓝", bg: "#F3F5F8", text: "#1F2933", border: "#D9DFE7" },
  { id: "night", label: "夜间", bg: "#181A1B", text: "#D9D7D1", border: "#383C3D", dark: true },
  { id: "deepsea", label: "深海", bg: "#171C24", text: "#D5DCE6", border: "#2A313C", dark: true },
  { id: "black", label: "墨黑", bg: "#000000", text: "#C8C8C8", border: "#222222", dark: true },
];

export const books = signal<BookItem[]>([]);
export const booksLoading = signal(false);
export const weReadStatus = signal<WeReadStatus | null>(null);
export const weReadBooks = computed<WeReadBook[]>(() => (weReadStatus()?.books ?? []).filter(b=>weReadStatus()?.bookModes?.[b.bookId]!=="hidden"));
export const weReadStitchedLocalIds = computed<Set<string>>(() => {
  const s = new Set<string>();
  for (const b of weReadBooks()) {
    if (b.localBookId) s.add(b.localBookId);
  }
  return s;
});
export const bookServer = signal<BookServerInfo | null>(null);
export const bookAppearance = signal<BookAppearance>(DEFAULT_BOOK_APPEARANCE);
export const bookQuickPrompts = signal<BookQuickPrompt[]>([]);
export const activeBookDetail = signal<BookDetailPayload | null>(null);
export const activeBookLoading = signal(false);
export const bookReaderNavTick = signal<{
  action: "prev" | "next" | "left" | "right" | "zoomIn" | "zoomOut" | "zoomReset";
  n: number;
}>({ action: "next", n: 0 });
export function triggerBookReaderNav(
  action: "prev" | "next" | "left" | "right" | "zoomIn" | "zoomOut" | "zoomReset"
) {
  bookReaderNavTick.update((s) => ({ action, n: s.n + 1 }));
}
export const calibreModalOpen = signal(false);
export const kindleModalBookId = signal<string | null>(null);
export const weReadSendBookId = signal<string | null>(null);
export const weReadUploadAccount = signal<WeReadUploadAccount | null>(null);
export const metaScraperBookId = signal<string | null>(null);
export const webDavStatus = signal<WebDavStatus | null>(null);
export const webDavSyncing = signal(false);
export const webDavModalOpen = signal(false);
export const webDavBrowserOpen = signal(false);
export const coverCacheBust = signal(1);

// ── Neutral External Book Plugins (sip-book-plugin/v1) & OPDS 1.2 State ─────
export const bookPlugins = signal<InstalledBookPlugin[]>([]);
export const opdsCatalogs = signal<OpdsCatalog[]>([]);
export const bookPluginsLoaded = signal(false);
export const pluginManagerOpen = signal(false);
export const pendingPluginManifestUrl = signal<string | null>(null);

export async function reloadBookPlugins() {
  try {
    const res = await sipApi.listBookPlugins();
    bookPlugins.set(res.plugins ?? []);
    opdsCatalogs.set(res.opdsCatalogs ?? []);
    bookPluginsLoaded.set(true);
  } catch {
    bookPluginsLoaded.set(true);
  }
}

export function openPluginManager(manifestUrl?: string | null) {
  void reloadBookPlugins();
  if (manifestUrl && manifestUrl.trim()) {
    pendingPluginManifestUrl.set(manifestUrl.trim());
  }
  pluginManagerOpen.set(true);
}

export async function reloadWeReadUploadAccount(refreshName = false) {
  try {
    const res = await sipApi.wereadUploadStatus(refreshName);
    weReadUploadAccount.set(res);
  } catch {
    weReadUploadAccount.set({ loggedIn: false, vid: "", name: "" });
  }
}

// ── Legado 3.0 Book Sources State ───────────────────────────────────────────
export const bookSources = signal<LegadoSourceItem[]>([]);
export const bookSourceSummary = signal<LegadoSourceSummary>({ total: 0, fast: 0, stable: 0, verify: 0, muted: 0 });
export const bookSourcesLoaded = signal(false);
export const sourceManagerOpen = signal(false);
export const pendingSourceImport = signal<LegadoSourceImportPreview | null>(null);
export const discoverBookTab = signal<"hackerbooks" | "gutenberg" | "qiaomu" | "net">("hackerbooks");
export const shelfDiscoverOpen = signal(false);
export const pendingNetSourceSearch = signal<string | null>(null);
export const hasSerialBooks = computed(() => books().some((b) => b.format === "legado"));
export const serialUnreadUpdatesCount = computed(() =>
  books().reduce((acc, b) => acc + (b.format === "legado" ? (b.serialMeta?.unreadNewChapters ?? 0) : 0), 0)
);

export function openDiscoverNetSources() {
  if (!isNetBookSourcesEnabled()) return;
  sourceManagerOpen.set(false);
  pendingSourceImport.set(null);
  discoverBookTab.set("net");
  shelfDiscoverOpen.set(true);
}

export function searchInNetSources(query: string) {
  if (!isNetBookSourcesEnabled()) return;
  const q = query.trim();
  sourceManagerOpen.set(false);
  pendingSourceImport.set(null);
  discoverBookTab.set("net");
  if (q) pendingNetSourceSearch.set(q);
  shelfDiscoverOpen.set(true);
}

export async function reloadBookSources() {
  try {
    const res = await sipApi.listBookSources();
    bookSources.set(res.sources);
    bookSourceSummary.set(res.summary);
    bookSourcesLoaded.set(true);
  } catch {
    bookSourcesLoaded.set(true);
  }
}

export function openSourceManager() {
  if (!isNetBookSourcesEnabled()) return;
  void reloadBookSources();
  sourceManagerOpen.set(true);
}

export async function checkAllSerialUpdates() {
  const res = await sipApi.checkSerialBookUpdates();
  await reloadBooks();
  return res;
}

export const readingBooks = computed(() =>
  books()
    .filter((b) => b.status === "reading" || b.lastReadAt > 0)
    .sort((a, b) => b.lastReadAt - a.lastReadAt)
);

export function bookCoverSrc(book: BookItem): string | null {
  const srv = bookServer();
  if (!srv || !book.coverPath) return null;
  return `${srv.baseUrl}/cover/${encodeURIComponent(book.id)}?v=${coverCacheBust()}-${book.metaUpdatedAt ?? 0}`;
}

export function hydrateBooksFromBootstrap(data: {
  books?: BookItem[];
  bookAppearance?: BookAppearance;
  bookPrompts?: BookQuickPrompt[];
  bookServer?: BookServerInfo;
}) {
  if (Array.isArray(data.books)) books.set(data.books);
  if (data.bookAppearance) bookAppearance.set({ ...DEFAULT_BOOK_APPEARANCE, ...data.bookAppearance });
  if (Array.isArray(data.bookPrompts)) bookQuickPrompts.set(data.bookPrompts);
  if (data.bookServer) bookServer.set(data.bookServer);
}

// 详情打开后进入书摘，复用同一本书的请求。分章结果不能覆盖全书总数。
type PopularRequest = ReturnType<typeof sipApi.fetchWeReadPopular>;
export function bookPopular(bookId:string): PopularRequest {
  return sipApi.fetchWeReadPopular(bookId,0);
}
export function popularCount(result:Awaited<PopularRequest>) {
  if(result.totalCount!=null)return String(result.totalCount);
  const n=result.items.length;
  return n===20 ? "前 20 条" : "已取 "+n+" 条";
}

// 关联只影响展示，保留原始笔记的来源和 ID。旧版关联副本按外部 ID 去重。
export async function bookNotes(source: string, localId?: string):Promise<HighlightItem[]> {
  const cloud=source.startsWith("weread:");
  if(!weReadStatus())await reloadWeReadStatus();
  const ids=cloud ? [source,...(localId?[localId]:[])] : [source,...weReadBooks()
    .filter(b=>b.localBookId===source).map(b=>"weread:"+b.bookId)];
  const groups=await Promise.all(ids.map(id=>sipApi.listHighlights(id.startsWith("weread:")?"weread":"book",undefined,id)));
  const notes=groups.flatMap(g=>g.highlights);
  const originals=new Set(notes.map(h=>h.externalId));
  return notes.filter(h=>!h.externalId?.startsWith("wrstitch:") ||
    !originals.has(h.externalId.slice(("wrstitch:"+h.sourceId+":").length)));
}

export async function reloadWeReadStatus() {
  try {
    const st = await sipApi.getWeReadStatus();
    weReadStatus.set(st);
    return st;
  } catch {
    return null;
  }
}

export async function reloadWebDavStatus(detectFolders = false) {
  try {
    const prevFolders = webDavStatus()?.detectedFolders;
    const st = await sipApi.getWebDavStatus(detectFolders);
    const merged =
      !detectFolders && (!st.detectedFolders || st.detectedFolders.length === 0) && prevFolders?.length
        ? { ...st, detectedFolders: prevFolders }
        : st;
    webDavStatus.set(merged);
    return merged;
  } catch {
    return null;
  }
}

let webDavAutoTimer: ReturnType<typeof setTimeout> | null = null;
let pendingBookProgressSave: Promise<unknown> = Promise.resolve();

export function trackBookProgressSave<T>(job: Promise<T>): Promise<T> {
  const next = pendingBookProgressSave.catch(() => {}).then(() => job);
  pendingBookProgressSave = next.catch(() => {});
  return job;
}

export async function waitForPendingBookProgressSave(): Promise<void> {
  await pendingBookProgressSave.catch(() => {});
}

export function scheduleWebDavAutoSync(delayMs = 5000) {
  const st = webDavStatus();
  if (!st?.configured || !st.config.enabled || !st.config.autoSync) return;
  if (webDavAutoTimer) clearTimeout(webDavAutoTimer);
  webDavAutoTimer = setTimeout(() => {
    webDavAutoTimer = null;
    void waitForPendingBookProgressSave().then(() => syncWebDavNow(false));
  }, delayMs);
}

export async function syncWebDavNow(manual = true) {
  if (webDavSyncing()) return null;
  await waitForPendingBookProgressSave();
  const st = webDavStatus() ?? (await reloadWebDavStatus());
  if (!st?.configured) {
    if (manual) {
      webDavModalOpen.set(true);
    }
    return null;
  }
  if (!manual && (!st.config.enabled || !st.config.autoSync)) return null;
  webDavSyncing.set(true);
  try {
    const res = await sipApi.syncWebDav(manual);
    webDavStatus.set(res.status);
    const booksChanged =
      !res.report.upToDate &&
      (res.report.uploadedBooks > 0 ||
        res.report.downloadedBooks > 0 ||
        res.report.cloudAdded > 0 ||
        res.report.updatedStates > 0 ||
        res.report.deletedBooks > 0);
    if (booksChanged) {
      await reloadBooks();
      void loadHighlights();
      coverCacheBust.update((v) => v + 1);
    }
    if (res.report.app) {
      void reloadAfterCloudSync(res.report.app);
    }
    const appHadLocalPull = Boolean(
      res.report.app &&
        (res.report.app.subscriptionsChangedLocal ||
          res.report.app.mediaShowsChangedLocal ||
          res.report.app.readingStateChangedLocal ||
          res.report.app.highlightsChangedLocal ||
          res.report.app.vocabChangedLocal ||
          res.report.app.memoryChangedLocal ||
          res.report.app.settingsChangedLocal)
    );
    if (manual) {
      notify(`云同步完成：${res.report.summary}`);
    }
    return res.report;
  } catch (e) {
    void reloadWebDavStatus();
    if (manual) {
      notify(`云同步失败：${String(e)}`, "error");
    }
    return null;
  } finally {
    webDavSyncing.set(false);
  }
}

export async function downloadWebDavBookNow(book: BookItem) {
  try {
    notify(`正在从 WebDAV 下载《${book.title}》…`);
    const res = await sipApi.downloadWebDavBook(book.id);
    await reloadBooks();
    void reloadWebDavStatus();
    notify(`已下载到本地：《${res.book.title}》`);
    return res.book;
  } catch (e) {
    notify(`下载失败：${String(e)}`, "error");
    return null;
  }
}

export async function releaseLocalBookCache(book: BookItem) {
  try {
    await sipApi.releaseLocalBookFile(book.id);
    await reloadBooks();
    void reloadWebDavStatus();
    notify(`已释放《${book.title}》本地文件，保留云端副本`);
  } catch (e) {
    notify(`释放失败：${String(e)}`, "error");
  }
}

let shelfRequest = 0;
export async function reloadBooks() {
  const request = ++shelfRequest;
  booksLoading.set(true);
  try {
    while (request === shelfRequest) {
      await waitForPendingBookProgressSave();
      if (request !== shelfRequest) return;
      const before = books();
      const res = await sipApi.listBooks();
      if (request !== shelfRequest) return;
      if (before !== books()) continue;
      books.set(res.books);
      if (res.bookServer) bookServer.set(res.bookServer);
      void reloadWeReadStatus();
      void reloadWebDavStatus();
      return;
    }
  } catch (e) {
    if (request === shelfRequest) notify(`加载书架失败：${String(e)}`, "error");
  } finally {
    if (request === shelfRequest) booksLoading.set(false);
  }
}

export function openBookshelf(filter: "all" | "reading" | "serial" | "unread" | "finished" | "highlighted" = "all", restore?: BrowsePoint) {
  const labels: Record<string, string> = {
    all: "电子书架",
    reading: "在读",
    serial: "追更",
    unread: "未读",
    finished: "已读",
    highlighted: "有划线",
  };
  void selectChannel({ mode: "books", filter, label: labels[filter] ?? "电子书架" }, { restore });
  void reloadBooks();
}

let openBookReqSeq = 0;

export function getLegadoBookBlockReason(detail: BookDetailPayload): string | null {
  if (detail.book.format !== "legado") return null;
  let parsed: URL | null = null;
  try {
    parsed = new URL(detail.bookUrl);
  } catch {
    parsed = null;
  }
  if (
    !parsed ||
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    !parsed.pathname.startsWith("/legado-manifest/")
  ) {
    return "当前运行的 Sip 版本未内置网络书源引擎，无法直接阅读该书籍。请使用包含网络书源引擎的版本打开，或先将其固化为本地 EPUB 后再跨版本阅读。";
  }
  if (!detail.book.serialMeta) {
    return "该网络书源书籍缺少书源目录信息，可能因历史数据残留导致。可返回书架重新搜索加入，或直接从书架移除。";
  }
  if ((detail.book.serialMeta.totalChapters ?? 0) <= 0) {
    return "当前书源尚未解析到有效章节目录，请点击顶栏书源胶囊切换书源，或从书架移除后重新搜索加入。";
  }
  return null;
}

async function verifyBookFile(detail: BookDetailPayload) {
  // 详情也会返回本地文件已被移动的书籍。在线书源校验 manifest 200，本地书读一个字节。
  const url = new URL(detail.bookUrl);
  if (detail.book.format === "legado") {
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/legado-manifest/")) {
      throw new Error("无法确认在线书目清单");
    }
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5_000) }).catch(() => null);
    await response?.body?.cancel().catch(() => {});
    if (response?.status !== 200) throw new Error("无法读取在线书目清单，请重试或换源");
    return;
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.pathname.startsWith("/book/")) {
    throw new Error("无法确认书籍文件位置");
  }
  const response = await fetch(url, {
    headers: { Range: "bytes=0-0" }, cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  await response?.body?.cancel().catch(() => {});
  if (response?.status !== 206) throw new Error("无法读取书籍文件，请确认文件仍在书库后重试");
}

export async function openBookReader(
  bookId: string,
  opts?: {
    targetCfi?: string;
    targetPage?: number;
    restore?: BrowsePoint;
    keepReturnStack?: boolean;
    /** 需要确认文件可读后才导航时使用。返回 false 则取消此次打开。 */
    beforeNavigate?: () => boolean;
  }
): Promise<boolean> {
  const reqSeq = ++openBookReqSeq;
  const origin = activeChannel();
  const beforeNavigate = opts?.beforeNavigate;
  const existing = books().find((b) => b.id === bookId);
  const channel = {
    mode: "book-reader" as const,
    bookId,
    targetCfi: opts?.targetCfi,
    targetPage: opts?.targetPage,
    label: existing?.title ?? "阅读",
  };
  function navigate() {
    if (activeBookDetail()?.book.id !== bookId) activeBookDetail.set(null);
    return selectChannel(channel, { restore: opts?.restore, keepReturnStack: opts?.keepReturnStack });
  }
  if (existing?.syncStatus === "cloud_only") {
    notify(`正在从 WebDAV 下载《${existing.title}》…`);
  }
  if (!beforeNavigate) void navigate();
  activeBookLoading.set(true);
  try {
    await waitForPendingBookProgressSave();
    const detail = await sipApi.getBookDetail(bookId);
    if (reqSeq !== openBookReqSeq) return false;
    if (detail.book.id !== bookId) throw new Error("未找到对应的书籍");
    if (beforeNavigate) {
      if (activeChannel() !== origin) return false;
      await verifyBookFile(detail);
      if (reqSeq !== openBookReqSeq || activeChannel() !== origin || !beforeNavigate()) return false;
      await navigate();
    }
    if (reqSeq !== openBookReqSeq || activeChannel() !== channel) return false;
    if (existing?.syncStatus === "cloud_only") void reloadBooks();
    // 让首次加载直接定位。此时画布尚未就绪，发送跳转消息会丢失。
    const target = opts?.targetCfi || opts?.targetPage;
    activeBookDetail.set(target ? {
      ...detail,
      book: { ...detail.book, lastCfi: opts?.targetCfi || "", lastPage: opts?.targetPage || 1, progressFraction: 0, currentChapter: "" },
    } : detail);
    bookAppearance.set({ ...DEFAULT_BOOK_APPEARANCE, ...detail.appearance });
    bookQuickPrompts.set(detail.prompts);
    return true;
  } catch (e) {
    if (reqSeq === openBookReqSeq && activeChannel() === (beforeNavigate ? origin : channel)) {
      notify(`打开书籍失败：${String(e)}`, "error");
    }
    return false;
  } finally {
    if (reqSeq === openBookReqSeq) activeBookLoading.set(false);
  }
}

/** 从书籍链接取出可选的定位参数。 */
export function parseBookDeepLink(sourceUrl: string): { bookId: string; targetCfi?: string; targetPage?: number } | null {
  if (!sourceUrl.startsWith("sip://book/")) return null;
  try {
    const [rawId, query] = sourceUrl.slice("sip://book/".length).split("?");
    const bookId = decodeURIComponent(rawId);
    if (!bookId) return null;
    let targetCfi: string | undefined;
    let targetPage: number | undefined;
    for (const pair of query?.split("&") ?? []) {
      const [key, value] = pair.split("=");
      if (key === "cfi" && value) targetCfi = decodeURIComponent(value);
      if (key === "page" && value) {
        const page = Number(value);
        if (Number.isFinite(page) && page > 0) targetPage = page;
      }
    }
    return { bookId, targetCfi, targetPage };
  } catch {
    return null;
  }
}

/** 返回是否接受此链接。打开结果由阅读器自行显示。 */
export function openBookFromDeepLink(sourceUrl: string, opts?: { keepReturnStack?: boolean }): boolean {
  const target = parseBookDeepLink(sourceUrl);
  if (!target) return false;
  void openBookReader(target.bookId, { ...target, ...opts });
  return true;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export const SUPPORTED_BOOK_EXTENSIONS = new Set([
  "epub",
  "pdf",
  "mobi",
  "azw3",
  "azw",
  "fb2",
  "fbz",
  "cbz",
  "md",
  "markdown",
  "txt",
  "html",
  "htm",
  "docx",
  "odt",
  "rtf",
]);

export interface BookDrop {
  uris: string[];
  files?: Pick<PickedFile, "file" | "name" | "status">[];
  links?: string[];
}

// 桌面系统交给 Rust 解码一次。只有无路径的附件才从 JS 传输内容。
export async function importDroppedBooks(drop: BookDrop) {
  const linkOnly = bookAppearance().importMode === "link";
  const ids = new Set<string>();
  let firstBook: BookItem | null = null;
  let skipped = drop.links?.length ?? 0;
  let firstError = skipped ? "请先把链接中的文件保存到本机" : "";
  const items = drop.uris.length ? drop.uris : drop.files ?? [];
  for (const item of items) {
    try {
      let book: BookItem;
      if (typeof item === "string") {
        // Sniff dropped `.json` files as Legado/So-Novel book source manifests only when Labs flag is enabled
        if (isNetBookSourcesEnabled() && /\.json$/i.test(item)) {
          try {
            const preview = await sipApi.previewBookSourceImport({ path: item });
            pendingSourceImport.set({ ...preview, label: item.split(/[\\/]/).pop() || "书源清单" });
            sourceManagerOpen.set(true);
            continue;
          } catch {
            // Fall through to regular error reporting
          }
        }
        book = (await sipApi.importBookPath(item, linkOnly)).book;
      } else {
        if (item.status !== "read" || !item.file) {
          throw new Error(`“${item.name}”过大，请从文件管理器直接拖入原文件`);
        }
        const bytes = new Uint8Array(await item.file.arrayBuffer());
        book = (await sipApi.importBookBase64(item.name, uint8ToBase64(bytes))).book;
      }
      ids.add(book.id);
      firstBook ??= book;
    } catch (e) {
      skipped++;
      firstError ||= String(e instanceof Error ? e.message : e).replace(/^Error:\s*/i, "");
    }
  }
  const added = ids.size;
  if (firstBook) {
    await reloadBooks();
    scheduleWebDavAutoSync();
    const message = added === 1 ? `已加入本地书架：《${firstBook.title}》` : `已加入本地书架 ${added} 本`;
    notify(skipped ? `${message}。跳过 ${skipped} 个，${firstError}` : message);
  } else {
    notify(firstError || "未收到文件，请从文件管理器拖入或选择本地文件", "error");
  }
  return { added, skipped, firstBook };
}

// 文件夹导入在本机按书名匹配已同步的划线。匹配数覆盖整个书架。
export async function importLocalBookFolder() {
  try {
    const { path } = await sipApi.pickLocalFolder("导入 Sip 本地书架并匹配划线（EPUB、PDF、TXT、MD）");
    if (!path) return false;
    const result = await sipApi.importWeReadEpubFolder(path);
    await reloadBooks();
    void loadHighlights();
    const skipped = result.skipped ? `，跳过 ${result.skipped} 本` : "";
    notify(`已导入 Sip 本地书架 ${result.imported} 本${skipped}，共匹配微信读书 ${result.stitched} 本`);
    return true;
  } catch (e) {
    notify(`本地导入失败：${String(e)}`, "error");
    return false;
  }
}

export async function importBooksViaPicker(): Promise<number> {
  try {
    const picked = await Picker.pickFiles({
      multiple: true,
      maxSize: 150 * 1024 * 1024,
      filters: [
        {
          name: "电子书与文稿",
          extensions: [...SUPPORTED_BOOK_EXTENSIONS],
        },
      ],
    });
    if (!picked.length) return 0;
    return (await importDroppedBooks({ uris: [], files: picked })).added;
  } catch (e) {
    notify(`导入书籍失败：${String(e)}`, "error");
    return 0;
  }
}

export async function importCustomFontViaPicker(opts?: {
  applyToBook?: boolean;
  onImported?: (font: CustomFontEntry) => void | Promise<void>;
}): Promise<CustomFontEntry | null> {
  try {
    const picked = await Picker.pickFiles({
      multiple: false,
      maxSize: 32 * 1024 * 1024,
      filters: [{ name: "字体文件", extensions: ["ttf", "otf", "woff", "woff2"] }],
    });
    const item = picked[0];
    if (!item || item.status !== "read" || !item.file) return null;
    const buf = await item.file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const b64 = uint8ToBase64(bytes);
    const applyToBook = opts?.applyToBook ?? true;
    const res = await sipApi.importBookFont(item.name, b64, applyToBook);
    const merged = { ...DEFAULT_BOOK_APPEARANCE, ...res.appearance };
    bookAppearance.set(merged);
    const imported =
      res.font ??
      merged.customFonts[merged.customFonts.length - 1] ??
      null;
    if (imported) {
      await registerCustomFontNative(imported, bytes);
      if (opts?.onImported) {
        await opts.onImported(imported);
      }
    }
    notify(`已导入阅读字体：${imported?.name || item.name}`);
    return imported;
  } catch (e) {
    notify(`导入字体失败：${String(e)}`, "error");
    return null;
  }
}

export async function addCatalogFont(id: string, family: string): Promise<CustomFontEntry> {
  const before = bookAppearance();
  const { font, appearance } = await sipApi.addCatalogFont(id);
  const current = bookAppearance();
  registeredCustomFamilies.update((families) => ({
    ...families,
    [font.id]: family,
    [font.name]: family,
  }));
  bookAppearance.set(current === before
    ? { ...DEFAULT_BOOK_APPEARANCE, ...appearance }
    : { ...current, customFonts: [...current.customFonts.filter((f) => f.id !== font.id), font] });
  return font;
}

export function isRetainedFontName(name: string, remaining = bookAppearance().customFonts): boolean {
  return isBuiltInFont(name) || name === FOLLOW_ZH_FONT ||
    ENGLISH_FONT_OPTIONS.some((f) => f.id === name) || remaining.some((f) => f.name === name);
}

export const SHELF_NOTES_KEY = "shelf.notes.v1";

async function resetShelfNotesFont(aliases: ReadonlySet<string>) {
  const raw = await Storage.getItem(SHELF_NOTES_KEY);
  if (!raw) return;
  const saved = JSON.parse(raw);
  if (!aliases.has(saved?.type?.fontFamily)) return;
  saved.type.fontFamily = DEFAULT_BOOK_APPEARANCE.fontFamily;
  await Storage.setItem(SHELF_NOTES_KEY, JSON.stringify(saved));
}

export async function deleteCustomFont(id: string): Promise<boolean> {
  const before = bookAppearance();
  const entry = before.customFonts.find((font) => font.id === id);
  if (!entry) return false;
  let saved: BookAppearance;
  try {
    saved = (await sipApi.deleteBookFont(id)).appearance;
  } catch (e) {
    notify(t("fonts.removeImportedFailed", { error: String(e) }), "error");
    return false;
  }

  const current = bookAppearance();
  const customFonts = current === before
    ? saved.customFonts
    : current.customFonts.filter((font) => font.id !== id);
  const name = entry.name;
  const other = customFonts.find((font) => font.name === name);
  registeredCustomFamilies.update((families) => {
    const next = { ...families };
    delete next[id];
    delete next[name];
    if (other && next[other.id]) next[name] = next[other.id];
    return next;
  });

  // 文件名能与预设或其他导入字体相同。只清除已失效的名称和编号。
  const aliases = new Set([id]);
  if (!isRetainedFontName(name, customFonts)) aliases.add(name);
  const next = {
    ...current,
    customFonts,
    fontFamily: aliases.has(current.fontFamily) ? DEFAULT_BOOK_APPEARANCE.fontFamily : current.fontFamily,
    englishFontFamily: aliases.has(current.englishFontFamily ?? "") ? "" : current.englishFontFamily,
  };
  bookAppearance.set(next);
  try {
    // 原生端按文件名回退书籍字体。仅当编号或同名项导致差异时补写。
    await Promise.all([
      forgetImportedFontSettings(aliases),
      resetShelfNotesFont(aliases),
      next.fontFamily !== saved.fontFamily || next.englishFontFamily !== saved.englishFontFamily
        ? sipApi.saveBookAppearance(next)
        : undefined,
    ]);
    notify(t("fonts.removedImported"));
  } catch (e) {
    notify(t("fonts.cleanupFailed", { error: String(e) }), "error");
  }
  return true;
}

export async function updateBookAppearance(patch: Partial<BookAppearance>) {
  const previous=bookAppearance();
  const next: BookAppearance = { ...previous, ...patch };
  bookAppearance.set(next);
  try {
    const res = await sipApi.saveBookAppearance(next);
    bookAppearance.set({ ...DEFAULT_BOOK_APPEARANCE, ...res.appearance });
  } catch (e) {
    if(bookAppearance()===next)bookAppearance.set(previous);
    notify(`保存阅读设置失败：${String(e)}`, "error");
  }
}

export async function updateBookStatusOrMeta(
  id: string,
  patch: { title?: string; author?: string; status?: "unread" | "reading" | "finished" }
) {
  try {
    const res = await sipApi.updateBookMeta({ id, ...patch });
    if (res.book) {
      books.update((list) => list.map((b) => (b.id === id ? { ...b, ...res.book } : b)));
      const det = activeBookDetail();
      if (det && det.book.id === id) {
        activeBookDetail.set({ ...det, book: { ...det.book, ...res.book } });
      }
      scheduleWebDavAutoSync();
    }
  } catch (e) {
    notify(`更新书目信息失败：${String(e)}`, "error");
  }
}

export async function removeBookFromLibrary(id: string, deleteFile = false) {
  try {
    await sipApi.deleteBook(id, deleteFile);
    books.update((list) => list.filter((b) => b.id !== id));
    if (activeBookDetail()?.book.id === id) {
      activeBookDetail.set(null);
      openBookshelf("all");
    }
    scheduleWebDavAutoSync();
    notify(deleteFile ? "已从书架移除并清理本地副本" : "已从书架移除");
  } catch (e) {
    notify(`移除失败：${String(e)}`, "error");
  }
}

export async function restoreStarterLibrary() {
  try {
    const res = await sipApi.restoreStarterBooks();
    books.set(res.books);
    notify(res.added > 0 ? `已恢复 ${res.added} 本公版示例书` : "六本公版示例书已在书架中");
  } catch (e) {
    notify(`恢复示例书失败：${String(e)}`, "error");
  }
}

export async function saveQuickPromptsList(prompts: BookQuickPrompt[] | null, restoreDefaults = false) {
  try {
    const res = await sipApi.saveBookPrompts(prompts, restoreDefaults);
    bookQuickPrompts.set(res.prompts);
    notify(restoreDefaults ? "已恢复默认伴读提示词" : "已保存自定义伴读提示词");
  } catch (e) {
    notify(`保存提示词失败：${String(e)}`, "error");
  }
}
