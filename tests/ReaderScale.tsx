/**
 * [INPUT]: 分别预置文章和音视频侧栏标签。模拟拖入地址并记录书架接到的原始字符串。读取测试存储中的订阅规模和显示偏好。按主程序选择各平台标题栏。使用真实 SipShell。
 * [OUTPUT]: 可模拟浏览器打开百段长文内的重复引文。可预置首篇已读。可记录文章 PDF 传递的字体。文章和单集分别保存收藏。可预置跨页播客、视频、独立 X 书签和剪藏计数。可挂载空画布与合成图书，验证窗口级往返。全局检索可直达指定文章和节目。按测试开关延迟或拒绝写入已读状态。模拟设置页中的 CLI 更新状态。可生成百段编号长文。分页前模拟外部同步已读标记。第 245 集有字幕，属于指定分组。
 * [POS]: 大库首屏、切文、搜索与窄窗回归的独立入口。将接口收到的文章侧栏偏好写回测试存储。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { platform } from "os";
import { sipApi } from "../src/api/client";
import { SipShell } from "../src/components/SipShell";
import { activeChannel, sipSettings } from "../src/store/appStore";
import { cliUpdateRuns, cliUpdatesMap } from "../src/store/agentUpdates";
import type { BookItem, BookAppearance, WebDavStatus, WeReadStatus, XBookmarksStatus, PersonalFeed, RssArticle, UnifiedSettings } from "../src/types";

const titles = [
  "在城市边缘，寻找一片安静的水面",
  "声音的地图，记录清晨的鸟鸣",
  "为什么我们会记住一座桥",
  "把漫长的冬季交给阅读",
  "在图书馆的角落重新认识纸张",
  "风从河口来，带着城市的另一种节奏",
];
const names = ["自然笔记", "声景观察", "城市与建筑", "独立书店周刊", "纸上博物馆", "散步指南"];
const paragraphs = [
  "清晨六点，沿河的小路还没有人。前一晚下过雨，石板的缝隙里积着细细的水，几只白鹭正站在对岸的浅滩上。",
  "我们把录音机放在一块平整的石头上。回放时，最先听见的是风。仔细再听，还有芦苇的摩擦、桥上传来的车轮声，以及两种时远时近的鸟鸣。",
  "在地图上，这条河只是一条细线。沿着它走半小时，才知道每个转弯都有不同的声音。河水流过矮堰时，会盖住街道上所有的动静。",
  "我把每次停留的地方画在纸上，标好时间。下次再来，打算换一个方向走，看看黄昏里又有什么变化。",
];
const articles: RssArticle[] = Array.from({ length: 120 }, (_, i) => ({
  id: "article-" + i, sourceId: "feed-" + (i % names.length),
  sourceName: names[i % names.length], origin: "personal",
  title: titles[i % titles.length] + (i < titles.length ? "" : " · " + (i + 1)),
  summary: paragraphs[i % paragraphs.length], link: "", publishedTs: Math.floor(Date.now()/1000) - i * 1350 - 180,
  isRead: false, isBookmarked: false, hasRewrite: false, hasTranslation: false, readingMinutes: 3,
}));
const favoriteEpisodes = new Set<string>();
sipApi.getSavedCounts = async () => ({
  articles: articles.filter(a => a.isBookmarked).length, episodes: favoriteEpisodes.size,
});
let longArticle = false;
let paged = false;
let syncBeforeNextPage = false;
let feeds: PersonalFeed[] = [];
let settings = {
  sip: { ...sipSettings(), autoTranslateTitles: false, autoTranslateSubtitles: false,
    globalShortcutsEnabled: false, showThumbnails: false, sidebarWidth: 226, streamWidth: 320 },
  providers: [], subcast: {},
} as unknown as UnifiedSettings;
activeChannel.set({ mode: "all", label: "全部订阅" });
sipApi.bootstrap = async () => {
  const count = Number(await Storage.getItem("audit.size")) || 1000;
  if (await Storage.getItem("audit.firstArticleRead") === "1") articles[0].isRead = true;
  const articleTabs = await Storage.getItem("audit.articleTabs");
  const mediaTabs = await Storage.getItem("audit.mediaTabs");
  if (articleTabs) settings.subcast.sipArticleTabs = JSON.parse(articleTabs);
  if (mediaTabs) settings.subcast.sipMediaTabs = JSON.parse(mediaTabs);
  if (await Storage.getItem("audit.books")) {
    const shelf = Array.from({ length: 240 }, (_, i) => ({
      id: "b" + i, title: "城市札记 " + i, author: i % 2 ? "林波" : "程石", fileName: i + ".epub",
      format: "epub", progressFraction: i % 2 ? 0.23 : 0, status: i % 2 ? "reading" : "unread",
      readingSeconds: 0, fileSize: 125000, highlightCount: 0, syncStatus: "local",
    } as BookItem));
    const dropped: string[] = [];
    sipApi.importBookPath = async path => {
      dropped.push(path);
      await Storage.setItem("audit.drop.paths", JSON.stringify(dropped));
      if (path.endsWith(".mp4")) throw new Error("暂不支持视频文件");
      const id = "drop" + dropped.length;
      const book = {
        ...shelf[0], id, title: `拖入样本 ${dropped.length}`, fileName: path,
        format: path.toLowerCase().endsWith(".pdf") ? "pdf" : "epub",
      };
      shelf.unshift(book);
      return { book };
    };
    sipApi.listBooks = async () => ({ books: [...shelf], bookServer: { baseUrl: "", engineUrl: "about:blank", token: "" } });
    sipApi.getBookDetail = async id => ({
      book: shelf.find(b => b.id === id)!, bookUrl: "", engineUrl: "about:blank", coverUrl: "",
      bookmarks: [], chats: [], draft: "", prompts: [], appearance: {} as BookAppearance,
    });
    sipApi.getWeReadStatus = async () => ({ configured: false, books: [] } as unknown as WeReadStatus);
    sipApi.getWebDavStatus = async () => ({ configured: false, config: {} } as WebDavStatus);
    sipApi.saveBookProgress = async () => ({ ok: true });
  }
  if (await Storage.getItem("audit.pdf")) {
    Object.assign(settings.sip, {fontFamily:"Noto Sans SC",englishFontFamily:"Charter"});
    sipApi.exportPdf = async (_, html, fonts) => {
      if (!html.includes("/*sip-pdf-fonts*/")) throw Error("缺少打印样式");
      await Storage.setItem("audit.pdf.fonts", fonts.fontFamily + "/" + fonts.englishFontFamily);
      return {path:"/tmp/article.pdf"};
    };
  }
  const update = await Storage.getItem("audit.update");
  if (update) {
    cliUpdatesMap.set({
      sample: {
        id: "sample", kind: "sample", name: "Sample", installedVersion: "1", latestVersion: "2",
        runnable: false, command: "", binaryPath: "", realPath: "",
      },
    });
    if (update === "running") {
      cliUpdateRuns.set({ sample: { phase: "running" } });
    }
  }
  longArticle = Boolean(await Storage.getItem("audit.long"));
  if (await Storage.getItem("audit.clip")) {
    const { id, sourceId, sourceName, title } = articles[1];
    const quoteOrig = paragraphs[3];
    const first = { id: "focus-hl", sourceKind: "obsidian" as const, sourceId: id, sourceTitle: title,
      sourceAuthor: "", sourceUrl: "", quoteOrig, quoteZh: "", note: "", timeLabel: "", createdAt: 1,
      anchorJson: JSON.stringify({ quote: { exact: quoteOrig, prefix: "第 76 段 · ", suffix: " 第 77 段" } }),
    };
    sipApi.listHighlights = async () => ({ highlights: [first] });
    let delivered = false;
    sipApi.getObsidianRevision = async () => {
      if (delivered) return { revision: 1 };
      delivered = true;
      return { revision: 1, pendingClip: { articleId: id, sourceId, sourceName, title,
        openInSip: true, focusHighlightId: first.id } };
    };
  }
  const paging = await Storage.getItem("audit.paged");
  paged = Boolean(paging);
  syncBeforeNextPage = paging === "sync";
  const grouped = await Storage.getItem("audit.group");
  const wide = await Storage.getItem("audit.wide");
  if (wide) Object.assign(settings.sip, { sidebarWidth: 320, streamWidth: 460, inspectorWidth: 480 });
  if (grouped === "kind") settings.sip.sidebarSubGrouping = "kind";
  const groupName = grouped === "folder" || grouped === "mixed" ? "我的频道" : "";
  const media = grouped === "mixed" || grouped === "audio";
  const saved = await Storage.getItem("audit.saved");
  if (saved) {
    settings.sip.showXBookmarks = saved !== "paged";
    const xStatus: Partial<XBookmarksStatus> = { total: 9, folders: [], accounts: [], apiConnected: false };
    sipApi.getXStatus = async () => xStatus as XBookmarksStatus;
    sipApi.getObsidianRevision = async () => ({ revision: 1 });
    sipApi.resolveVideoStream = async () => new Promise(() => {});
    if (saved === "paged") {
      for (let i = 120; i <= 204; i++) favoriteEpisodes.add("ep-" + i);
    }
  }
  const shows = media ? ["scope", "elsewhere"].map(id => ({
    id, title: id === "scope" ? "我的电台" : "外部电台", kind: "podcast", feedUrl: "test:" + id,
    newCount: 0, unplayed: 1, updatedAt: 1,
  })) : [];
  if (media) {
    settings.sip.autoFetchSubtitles = false;
    const episodes = Array.from({ length: 245 }, (_, i) => ({
      id: "ep-" + i, guid: "guid-" + i, title: i < 120 ? "组外节目 " + i : "组内节目 " + (i - 119),
      showId: i < 120 ? "elsewhere" : "scope", published: 1790000000 - i,
      videoId: saved && i === 120 ? "test" : null,
      duration: 60, progress: 0, hasTranscript: i === 244, deep: false,
    }));
    sipApi.listEpisodes = async (_, limit = 80, offset = 0, _collection, _platform, scope, filters) => {
      const start = episodes.findIndex(e => e.id === filters?.afterId) + 1;
      if (start) offset = 0;
      const list = episodes.slice(start).filter(e =>
        (!filters?.onlyFavorites || favoriteEpisodes.has(e.id)) &&
        (!scope || scope.includes(e.showId)) &&
        (!filters?.titleQuery || e.title.includes(filters.titleQuery)) &&
        (filters?.playbackFilter !== "transcribed" || e.hasTranscript));
      return {
        episodes: list.slice(offset, offset + limit).map(e => ({ ...e, isFavorite: favoriteEpisodes.has(e.id) })),
        hasMore: offset + limit < list.length,
      };
    };
    sipApi.listShows = async () => ({ shows });
    sipApi.refreshMedia = async () => ({ added: 0 });
    sipApi.setEpisodeProgress = async () => ({ ok: true });
    sipApi.setEpisodeFavorite = async (id, favorite) => {
      if (favorite) favoriteEpisodes.add(id);
      else favoriteEpisodes.delete(id);
      return { ok: true, isFavorite: favorite };
    };
    sipApi.getEpisodeDetail = async id => ({
      episode: episodes.find(e => e.id === id)!, chat: [], isFavorite: favoriteEpisodes.has(id),
    });
  }
  feeds = Array.from({ length: count }, (_, i) => ({
    id: "feed-" + i, title: names[i] ?? "阅读来源 " + i, url: "",
    updatedAt: count - i, unreadCount: 1 + i % 17, feedKind: "rss", groupName,
  }));
  return {
    qiaomuSources: [], personalFeeds: feeds, folders: groupName || media ? ["我的频道"] : [],
    xBookmarkCount: saved ? 9 : 0, vaultRevision: 1,
    mediaCollections: saved ? { linkCount: 4, localCount: 2 } : undefined,
    obsidianSources: saved ? [{
      id: "local-reading", name: "本地文件", folderPath: "", vaultRoot: "", recursive: true,
      writebackMode: "readonly", enabled: true, fileCount: 5, unreadCount: 1, lastScanAt: 0, createdAt: 0,
    }] : [],
    shows, showGroups: media ? { scope: "我的频道" } : undefined, settings,
  };
};
sipApi.getSettings = async () => settings;
sipApi.saveSettings = async patch => {
  const tabs = patch.subcast?.sipArticleTabs;
  if (Array.isArray(tabs)) await Storage.setItem("audit.articleTabs", JSON.stringify(tabs));
  return settings = { ...settings, ...patch };
};
sipApi.hybridSearchKnowledge = async ({ query }) => {
  const article = articles.find(a => a.id === query);
  if (article) return { hits: [{
    kind: "article", id: query, title: article.title, subtitle: article.sourceName,
    snippet: article.summary, url: "", sourceKind: article.origin, score: 1, matchedTerms: [query],
  }], total: 1 };
  return { hits: query.startsWith("ep-") ? [{
    kind: "episode", id: query, title: "节目 " + query, subtitle: "我的电台",
    snippet: "", url: "", sourceKind: "media", score: 1, matchedTerms: [query],
  }] : [], total: query.startsWith("ep-") ? 1 : 0 };
};
sipApi.listArticles = async (opts) => {
  if (syncBeforeNextPage && opts.onlyUnread && (opts.afterId || opts.offset)) {
    syncBeforeNextPage = false;
    for (const row of articles.slice(0, 13)) row.isRead = true;
  }
  const start = articles.findIndex(a => a.id === opts.afterId) + 1;
  const matched = articles.slice(start).filter(a => (!opts.query || a.title.includes(opts.query)) &&
    (!opts.onlyBookmarked || a.isBookmarked) && (!opts.onlyUnread || !a.isRead) &&
    (!opts.sourceId || a.sourceId === opts.sourceId));
  const offset = start ? 0 : opts.offset ?? 0;
  const limit = paged ? 12 : opts.limit ?? 120;
  return {
    articles: matched.slice(offset, offset + limit).map(a => ({ ...a })),
    hasMore: offset + limit < matched.length,
  };
};
sipApi.getArticle = async (id, opts) => {
  const row = articles.find(a => a.id === id)!;
  if (opts?.markRead !== false) row.isRead = true;
  const copy = longArticle
    ? Array.from({ length: 100 }, (_, i) => `第 ${i + 1} 段 · ${paragraphs[i % paragraphs.length]}`)
    : [row.summary, ...paragraphs.filter(p => p !== row.summary)];
  copy.push("河畔观察手记 · " + (Number(id.slice(8)) + 1) + " 篇");
  return { article: { ...row, contentHtml: copy.map(p => "<p>" + p + "</p>").join("") } };
};
sipApi.setArticleRead = async (id, read) => {
  const behavior = read ? await Storage.getItem("audit.read") : null;
  if (behavior === "reject") throw new Error("测试暂时无法写入");
  if (behavior === "slow") await new Promise(resolve => setTimeout(resolve, 600));
  articles.find(a => a.id === id)!.isRead = read;
  return { ok: true };
};
sipApi.setArticleBookmark = async (id, bookmarked) => {
  articles.find(a => a.id === id)!.isBookmarked = bookmarked;
  return { ok: true };
};
sipApi.recordBehaviorEvent = async () => ({ ok: true });
sipApi.recordLearningHeartbeat = async () => ({ ok: true });
sipApi.detectAgents = async () => ({ agents: [] });
sipApi.checkAgentUpdates = async () => ({ updates: [], checkedAt: 0 });
sipApi.tasks = async () => ({ tasks: [] });
sipApi.listHighlights = async () => ({ highlights: [] });
sipApi.getVocabBook = async () => ({
  words: [], due: [], stats: { total: 0, dueCount: 0, masteredCount: 0, todayReviewed: 0 },
});
sipApi.refreshPersonal = async () => ({ added: 0, count: 0, personalFeeds: feeds });
sipApi.syncQiaomu = async () => ({
  sources: [], sync: { count: 0, hasMore: false, nextCursor: null },
});
sipApi.getDailyBriefing = async () => { throw Error("测试不联网"); };
mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 1380, height: 860 }} titleBar={platform() === "windows" ? { style: "default" } : { style: "hidden", height: 36 }}>
    <SipShell />
  </Window>
));
