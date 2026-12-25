/**
 * [INPUT]: BookshelfView、应用存储和本地合成书籍。用 setLocale 固定中文断言。
 * [OUTPUT]: 提供三档窗口的续读和新书样本。模拟书源延迟、空结果与失败。为书架测试挂载窗口，记录首屏实际读取过书名的书籍数。
 * [POS]: 只在测试入口替换发现、微信读书、单书策略和存储请求，生产入口不导入它。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
// 原生测试入口固定加载首次体验模块，避免动态分包回引入口。
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { setLocale } from "nsh/i18n";
import { BookshelfView } from "../src/components/BookshelfView";
import { BookSourceManagerModal } from "../src/components/BookSourceManagerModal";
import { WebDavBrowserModal } from "../src/components/WebDavBrowserModal";
import { books, weReadStatus } from "../src/store/bookStore";
import { posterDraft } from "../src/store/appStore";
import { sipApi } from "../src/api/client";
import type { BookItem, WeReadStatus, HighlightItem, WebDavStatus } from "../src/types";

// 原生宿主按本机语言启动。让中文断言与无头测试一致。
setLocale("zh-CN");

const seen = new Set<string>();
const stats = signal("");
const shelf = Array.from({ length: 923 }, (_, i) => ({
  bookId: "wr" + i,
  get title() {
    seen.add("wr" + i);
    return "云端书 " + i;
  },
  author: "作者",
  category: "文学",
  cover: "",
  readingProgress: 57,
  noteCount: 9,
  reviewCount: 1,
  bookmarkCount: 2,
  finishReading: false,
  readUpdateTime: 0,
  readerLink: "https://weread.qq.com/web/reader/example",
  deepLink: "",
  syncedAt: 0,
}));
weReadStatus.set({
  books: shelf,
  cliTools: {},
  configured: true,
  booksCount: 923,
  maskedKey: "",
  highlightsCount: 0,
  matchedLocalCount: 0,
  keySource: "saved",
  lastSyncAt: 0,
} satisfies WeReadStatus);
books.set(
  Array.from(
    { length: 2000 },
    (_, i) =>
      ({
        id: "local" + i,
        get title() {
          seen.add("local" + i);
          return "本地藏书 " + i;
        },
        author: "作者",
        readingSeconds: 0,
        status: "unread",
        progressFraction: 0,
        highlightCount: 2,
        format: "epub",
        fileSize: 100000,
        syncStatus: i === 1 ? "cloud_only" : "local",
        remotePath: i === 1 ? "cloud1.epub" : "",
      }) as BookItem,
  ),
);
let loads = 0;
let visits = 0;
sipApi.hackerbooksFetch = async (kind) => ({
  data: kind === "books" ? [
    { id: "OL1W", t: "静态书目 " + ++loads, q: 1, a: [] },
    { id: "OL2W", t: "未评分新书", a: ["New Author"] },
  ] : [],
});
sipApi.hackerbooksLists = async () => ({ want: ++visits > 1 ? ["OL1W"] : [], read: [] });
// 让旧词比新词晚到，复现连续换词和跨书源返回。
async function searchBooks(query: string) {
  if (query === "slow") await new Promise<void>((resolve) => setTimeout(resolve, 1800));
  if (query === "offline") throw new Error("离线");
  return { results: query === "none" ? [] : [
    { id: query, title: "书目 " + query, author: "作者", format: "epub", coverUrl: "", pageUrl: "" },
  ] };
}
sipApi.gutenbergSearch = searchBooks;
sipApi.qiaomuEbookStatus = async () => ({ activated: true });
sipApi.qiaomuEbookSearch = searchBooks;
sipApi.listBookSources = async () => ({
  sources: [],
  summary: { total: 0, fast: 0, stable: 0, verify: 0, muted: 0 },
});
sipApi.listExploreBookSources = async () => ({
  sources: [],
  hiddenVerifyCount: 0,
});
sipApi.searchBookSources = async (query: string) => {
  if (query === "slow") await new Promise<void>((resolve) => setTimeout(resolve, 1800));
  if (query === "offline") throw new Error("离线");
  return { groups: [], searchedSources: 0, errors: [] };
};
sipApi.setWeReadMode=async(id,mode)=>{
  const bookModes={...weReadStatus()?.bookModes};
  if(mode==="active")delete bookModes[id];
  else bookModes[id]=mode;
  return { bookModes };
};
sipApi.listHighlights = async (kind, q, id) => ({
  highlights: [
    {
      id: "h0",
      sourceId: id,
      quoteOrig: "原句 " + id,
      timeLabel: "第一章",
      note: "读书笔记",
      quoteZh: "",
    } as HighlightItem,
  ],
});
sipApi.fetchWeReadInfo = async () => ({
  intro: "测试简介",
  rating: 93,
  ratingCount: 12,
  publisher: "出版社",
  cover: null,
  category: null,
  readerLink: null,
  deepLink: null,
  translator: null,
  wordCount: 123456,
});
sipApi.fetchWeReadPopular = async (bookId, uid) => ({
  bookId,
  totalCount: uid ? 25 : 976,
  items: Array.from({ length: 20 }, (_, n) => ({
    markText: "金句 " + bookId + " " + uid + " " + n,
    bookmarkId: "p" + n,
    chapterTitle: "第 1 章",
    range: "",
    totalCount: 18324,
  })),
});
sipApi.fetchWeReadChapters = async () => ({ chapters: [{ chapterUid: 139, title: "第 1 章" }] });
let mockWebDav: WebDavStatus = {
  configured: false,
  hasPassword: false,
  syncing: false,
  cloudOnlyCount: 1,
  syncedCount: 1,
  detectedFolders: [
    {
      id: "icloud",
      label: "iCloud 云盘",
      path: "/Users/test/Library/Mobile Documents/com~apple~CloudDocs/SipBooks",
      exists: true,
      bookCount: 2,
    },
  ],
  config: {
    enabled: false,
    mode: "folder",
    localFolder: "",
    localFolderLabel: "",
    preset: "nutstore",
    url: "",
    remoteDir: "/SipBooks",
    username: "",
    autoSync: true,
    onDemandDownload: true,
    lastSyncAt: 0,
    lastRemoteScanAt: 0,
    lastSyncSummary: "",
    lastSyncError: "",
    lastIndexEtag: "",
  },
};
sipApi.getWebDavStatus = async () => mockWebDav;
sipApi.testWebDav = async () => ({
  ok: true,
  latencyMs: 42,
  rootCreated: false,
  remoteBookCount: 3,
  message: "✓ 连接正常 · 42ms · 发现 3 本已有电子书",
});
sipApi.disconnectWebDav = async () => {
  mockWebDav = {
    ...mockWebDav,
    configured: false,
    hasPassword: false,
    config: { ...mockWebDav.config, enabled: false, url: "", username: "", localFolder: "" },
  };
  return mockWebDav;
};
sipApi.saveWebDavConfig = async (payload) => {
  const nextMode = payload.mode ?? mockWebDav.config.mode;
  const nextLocal = payload.localFolder ?? mockWebDav.config.localFolder;
  const nextUrl = payload.url ?? mockWebDav.config.url;
  const nextUser = payload.username ?? mockWebDav.config.username;
  mockWebDav = {
    ...mockWebDav,
    configured:
      nextMode === "folder" ? Boolean(nextLocal) : Boolean(nextUrl) && Boolean(nextUser),
    hasPassword: mockWebDav.hasPassword || Boolean(payload.password),
    config: {
      ...mockWebDav.config,
      enabled: payload.enabled ?? mockWebDav.config.enabled,
      mode: nextMode,
      localFolder: nextLocal,
      localFolderLabel: payload.localFolderLabel ?? mockWebDav.config.localFolderLabel,
      preset: payload.preset ?? mockWebDav.config.preset,
      url: nextUrl,
      remoteDir: payload.remoteDir ?? mockWebDav.config.remoteDir,
      username: nextUser,
      autoSync: payload.autoSync ?? mockWebDav.config.autoSync,
      onDemandDownload: payload.onDemandDownload ?? mockWebDav.config.onDemandDownload,
    },
  };
  return mockWebDav;
};
sipApi.syncWebDav = async () => {
  mockWebDav = {
    ...mockWebDav,
    config: { ...mockWebDav.config, lastSyncAt: Date.now(), lastSyncSummary: "已是最新", lastSyncError: "" },
  };
  return {
    report: {
      upToDate: true,
      uploadedBooks: 0,
      downloadedBooks: 0,
      cloudAdded: 0,
      discoveredRemote: 0,
      updatedStates: 0,
      deletedBooks: 0,
      syncedAt: Date.now(),
      summary: "已是最新",
    },
    status: mockWebDav,
  };
};
let pickedRemote = new Set<string>();
sipApi.browseWebDavDir = async (relPath = "") => {
  if (!relPath) {
    return {
      path: "",
      parentPath: null,
      rootLabel: "/SipBooks",
      items: [
        { name: "历史", relPath: "历史", isDir: true, format: "", size: 0, inLibrary: false, localBookId: null },
      ],
    };
  }
  return {
    path: "历史",
    parentPath: "",
    rootLabel: "/SipBooks",
    items: [
      {
        name: "资治通鉴.epub",
        relPath: "历史/资治通鉴.epub",
        isDir: false,
        format: "epub",
        size: 2048000,
        inLibrary: pickedRemote.has("历史/资治通鉴.epub"),
        localBookId: pickedRemote.has("历史/资治通鉴.epub") ? "local0" : null,
      },
    ],
  };
};
sipApi.importWebDavRemoteItems = async (items) => {
  for (const it of items) pickedRemote.add(it.relPath);
  return { importedCount: items.length, books: [], firstBook: null };
};
void (async () => {
  if ((await Storage.getItem("shelf.test.showcase")) !== "1") return;
  const now = Date.now();
  books.update((list) =>
    list.map((b, i) => {
      if (i > 6) return b;
      const patch =
        i <= 3
          ? {
              status: "reading" as const,
              progressFraction: 0.25,
              currentChapter: "第 3 章",
              readingSeconds: 900,
              lastReadAt: now - i * 3_600_000,
              addedAt: now - (i + 1) * 86_400_000,
              highlightCount: i === 0 ? 3 : 0,
              isStarter: false,
            }
          : i === 4
            ? {
                status: "unread" as const,
                progressFraction: 0,
                readingSeconds: 0,
                isStarter: false,
                addedAt: now - 3_600_000,
                lastReadAt: 0,
              }
            : i === 5
              ? {
                  status: "unread" as const,
                  progressFraction: 0,
                  readingSeconds: 0,
                  isStarter: false,
                  addedAt: now - 10 * 86_400_000,
                  lastReadAt: 0,
                }
              : {
                  status: "unread" as const,
                  progressFraction: 0,
                  readingSeconds: 0,
                  isStarter: true,
                  addedAt: now - 1000,
                  lastReadAt: 0,
                };
      return Object.defineProperties(
        { ...b, ...patch },
        { title: Object.getOwnPropertyDescriptor(b, "title")! },
      );
    }),
  );
})();

mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 1150, height: 800 }}>
    <BookshelfView />
    <BookSourceManagerModal />
    <WebDavBrowserModal />
    <View
      onPress={() => {
        stats.set(String(seen.size));
        seen.clear();
      }}
      testID="reads"
    >
      <Text>读取 {stats()}</Text>
    </View>
    <Text>
      {posterDraft()?.quoteOrig} / {posterDraft()?.episodeTitle}
    </Text>
  </Window>
));
