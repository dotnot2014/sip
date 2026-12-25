/**
 * [INPUT]: depends on expect, test from "nsh/test", TextView from "nsh/base", sipApi from ../src/api/client, appStore, bookStore, and applyHighlightsToDocument
 * [OUTPUT]: 验证视频预取迟到按原篇回填并保留原封面。搜索保留当前文章，筛选内标已读不越界。验证预取不写已读，键盘到边界不重开原文。verifies Batch 1-3 core reliability guarantees: book exit progress flush serialization, universal channel/lifecycle reading heartbeats without background inflation, non-blocking singleflight fulltext enrichment, stream pagination beyond 120/200 items + zero-bootstrap feed refresh, and pure sub-10ms highlight AST injection
 * [POS]: Automated regression guard preventing silent data loss, stale progress overwrites, synchronous click stalls, and deep-archive truncation
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { TextView } from "nsh/base";
import { expect, test } from "nsh/test";
import { sipApi } from "../src/api/client";
import {
  activeArticle,
  activeChannel,
  activeChatModel,
  activeChatProviderId,
  articles,
  handleAppLifecycleChange,
  hydrateArticleFulltext,
  isProviderReadyInSettings,
  loadCurrentStream,
  loadOlderArticles,
  localAgents,
  markCurrentAllRead,
  listedUnreadIds,
  moreArticles,
  navigateStream,
  openArticle,
  personalFeeds,
  refreshSingleSource,
  reloadSettings,
  selectChannel,
  selectedArticleId,
  searchQuery,
  socialPlatformFilter,
  toggleArticleRead,
  unifiedSettings,
} from "../src/store/appStore";
import {
  books,
  reloadBooks,
  trackBookProgressSave,
} from "../src/store/bookStore";
import type { BookItem, HighlightItem, PersonalFeed, RssArticle } from "../src/types";
import { buildUnifiedBilingualDocument } from "../src/components/BilingualArticleBody";
import {
  extractTranslatableBlocks,
  isPredominantlyForeignArticle,
} from "../src/utils/bilingual";
import { clearPrefetchCache, getPrefetchedArticle } from "../src/utils/articlePrefetch";
import { applyHighlightsToDocument } from "../src/utils/textHighlights";

test("B1: 退出阅读器时的异步进度刷盘严格先于书架重读，杜绝旧页码覆盖", async () => {
  const origListBooks = sipApi.listBooks;
  let committedPage = 1;
  const callOrder: string[] = [];

  try {
    books.set([
      {
        id: "b-race-1",
        title: "道德经",
        author: "老子",
        fileName: "daodejing.epub",
        filePath: "/tmp/daodejing.epub",
        fileHash: "h1",
        fileSize: 1024,
        format: "epub",
        coverPath: "",
        publisher: "",
        isbn: "",
        language: "zh",
        description: "",
        tags: "",
        status: "reading",
        lastCfi: "epubcfi(/6/4!/4/2)",
        lastPage: 18,
        totalPages: 81,
        progressFraction: 0.22,
        currentChapter: "第十八章",
        readingSeconds: 120,
        highlightCount: 0,
        addedAt: 1,
        lastReadAt: 2,
        isStarter: false,
        linkedOnly: false,
        sourceTag: "",
      } satisfies BookItem,
    ]);

    sipApi.listBooks = async () => {
      callOrder.push("listBooks");
      return {
        books: [
          {
            ...books()[0],
            lastPage: committedPage,
          },
        ],
        bookServer: { baseUrl: "", engineUrl: "", token: "" },
      };
    };

    const slowSave = new Promise<void>((resolve) => {
      setTimeout(() => {
        committedPage = 18;
        callOrder.push("saveBookProgress");
        resolve();
      }, 35);
    });
    void trackBookProgressSave(slowSave);

    await reloadBooks();
    expect(callOrder).toEqual(["saveBookProgress", "listBooks"]);
    expect(books()[0]?.lastPage).toBe(18);
  } finally {
    sipApi.listBooks = origListBooks;
  }
});

test("B2: 从精选/RSS 切至学习统计或退后台时立即刷盘阅读心跳，且后台挂机不虚增时长", async () => {
  const origGetArticle = sipApi.getArticle;
  const origHeartbeat = sipApi.recordLearningHeartbeat;
  const origBehavior = sipApi.recordBehaviorEvent;
  const origNow = Date.now;

  let fakeNow = 1_700_000_000_000;
  const heartbeats: { itemId?: string; seconds: number; modality: string }[] = [];
  const behaviors: { itemId: string; eventType: string; value?: number }[] = [];

  const sampleArt: RssArticle = {
    id: "qm-heart-1",
    sourceId: "wechat-qiaomu",
    sourceName: "向阳乔木推荐看",
    origin: "qiaomu",
    title: "深度实测长文",
    summary: "摘要",
    link: "https://blog.qiaomu.ai/post-1",
    publishedTs: fakeNow,
    contentHtml: "<p>" + "正文内容".repeat(120) + "</p>",
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    labels: [],
    triageStatus: "",
    readingMinutes: 4,
    highlightCount: 0,
  };

  try {
    Date.now = () => fakeNow;
    sipApi.getArticle = async (id) => ({ article: { ...sampleArt, id, isRead: true }, chat: [] });
    sipApi.recordLearningHeartbeat = async (payload) => {
      heartbeats.push({
        itemId: payload.itemId,
        seconds: payload.seconds,
        modality: payload.modality,
      });
      return { ok: true };
    };
    sipApi.recordBehaviorEvent = async (payload) => {
      behaviors.push({
        itemId: payload.itemId,
        eventType: payload.eventType,
        value: payload.value,
      });
      return { ok: true };
    };

    activeChannel.set({ mode: "qiaomu", label: "今日精选" });
    articles.set([sampleArt]);
    await openArticle("qm-heart-1");

    // 1. Read in foreground for 25s, then put app in background for 1 full hour!
    fakeNow += 25_000;
    handleAppLifecycleChange("inactive");
    expect(heartbeats.length).toBe(1);
    expect(heartbeats[0]).toEqual({ itemId: "qm-heart-1", seconds: 25, modality: "article" });
    expect(behaviors[0]?.eventType).toBe("dwell");

    // 1 hour asleep in background must NOT count
    fakeNow += 3_600_000;
    handleAppLifecycleChange("active");

    // 2. Read 16s more in foreground, then click directly into "学习统计" (stats)
    fakeNow += 16_000;
    await selectChannel({ mode: "stats", label: "学习统计" });
    expect(heartbeats.length).toBe(2);
    expect(heartbeats[1]).toEqual({ itemId: "qm-heart-1", seconds: 16, modality: "article" });
  } finally {
    Date.now = origNow;
    sipApi.getArticle = origGetArticle;
    sipApi.recordLearningHeartbeat = origHeartbeat;
    sipApi.recordBehaviorEvent = origBehavior;
  }
});

test("B3: 短摘要个人 RSS 打开不阻塞且同会话后台全文补抓只执行一次并同步列表缓存", async () => {
  const origGetArticle = sipApi.getArticle;
  const origFulltext = sipApi.fetchArticleFulltext;
  let fulltextCalls = 0;

  const shortPersonal: RssArticle = {
    id: "pers-short-once-1",
    sourceId: "pf-1",
    sourceName: "独立短博",
    origin: "personal",
    title: "Short Post",
    summary: "Brief excerpt",
    link: "https://example.com/short-1",
    publishedTs: 1_700_000_000_000,
    contentHtml: "<p>Brief excerpt</p>",
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    labels: [],
    triageStatus: "",
    readingMinutes: 1,
    highlightCount: 0,
  };

  try {
    sipApi.getArticle = async () => ({
      article: { ...shortPersonal, isRead: true },
      chat: [],
    });
    sipApi.fetchArticleFulltext = async () => {
      fulltextCalls += 1;
      // Simulate a genuinely short microblog post whose webpage is still < 260 chars
      return {
        contentHtml: "<p>Brief excerpt with full sentence.</p>",
        videoUrl: "https://fixture.invalid/new.mp4",
        image: "https://fixture.invalid/new.png",
      };
    };

    activeChannel.set({ mode: "personal", label: "全部个人订阅" });
    articles.set([shortPersonal]);

    await openArticle("pers-short-once-1");
    await new Promise((r) => setTimeout(r, 15));
    expect(fulltextCalls).toBe(1);
    expect(activeArticle()?.contentHtml).toBe("<p>Brief excerpt with full sentence.</p>");
    expect(activeArticle()?.videoUrl).toBe("https://fixture.invalid/new.mp4");
    expect(getPrefetchedArticle(shortPersonal.id)?.article.image).toBe("https://fixture.invalid/new.png");
    expect(articles()[0]?.contentHtml).toBe("<p>Brief excerpt with full sentence.</p>");

    // Re-opening the same genuinely short post must NOT re-trigger network fulltext fetch
    await openArticle("pers-short-once-1");
    await new Promise((r) => setTimeout(r, 15));
    expect(fulltextCalls).toBe(1);
  } finally {
    sipApi.getArticle = origGetArticle;
    sipApi.fetchArticleFulltext = origFulltext;
  }
});

test("仅视频的预取迟到仍回填原篇，返回时保留现有封面", async () => {
  const origGetArticle = sipApi.getArticle;
  const origFulltext = sipApi.fetchArticleFulltext;
  const videoUrl = "https://fixture.invalid/enrichment.mp4";
  const cover = "https://fixture.invalid/feed-cover.png";
  const rows: RssArticle[] = ["a", "b", "c"].map((id) => ({
    id: `prefetch-video-${id}`, sourceId: "video-feed", sourceName: "影片订阅", origin: "personal",
    title: id, summary: "", link: `https://fixture.invalid/${id}`, publishedTs: 1,
    isRead: true, isBookmarked: false, hasRewrite: id !== "b", hasTranslation: false,
    ...(id === "b" ? { contentHtml: "", image: cover } : { rewriteBody: "本地正文" }),
  }));
  let resolveFulltext!: (result: Awaited<ReturnType<typeof sipApi.fetchArticleFulltext>>) => void;
  const fetched = new Promise<Awaited<ReturnType<typeof sipApi.fetchArticleFulltext>>>((resolve) => {
    resolveFulltext = resolve;
  });
  const requests: string[] = [];
  try {
    clearPrefetchCache();
    activeChannel.set({ mode: "personal", label: "全部个人订阅" });
    articles.set(rows);
    sipApi.getArticle = async (id) => ({ article: rows.find((row) => row.id === id)!, chat: [] });
    sipApi.fetchArticleFulltext = async (link) => { requests.push(link); return fetched; };
    await openArticle(rows[0].id);
    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(requests).toEqual([rows[1].link]);

    await openArticle(rows[2].id);
    resolveFulltext({ contentHtml: "", videoUrl, image: "https://fixture.invalid/fetched-cover.png" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(activeArticle()?.id).toBe(rows[2].id);
    expect(activeArticle()?.videoUrl).toBeUndefined();
    expect(articles().find((row) => row.id === rows[1].id)?.videoUrl).toBe(videoUrl);

    await openArticle(rows[1].id);
    expect(activeArticle()).toMatchObject({ id: rows[1].id, videoUrl, image: cover, contentHtml: "" });
    expect(requests).toEqual([rows[1].link]);
    expect(await hydrateArticleFulltext({ ...rows[2], socialMetaJson: '{"platform":"hn"}' })).toBe(false);
    expect(requests).toEqual([rows[1].link]);
  } finally {
    resolveFulltext({ contentHtml: "" });
    clearPrefetchCache();
    sipApi.getArticle = origGetArticle;
    sipApi.fetchArticleFulltext = origFulltext;
  }
});

test("停留只预取后两篇，到首尾继续按键不重开正文", async () => {
  const original = sipApi.getArticle;
  const calls: string[] = [];
  const rows: RssArticle[] = ["a", "b", "c", "d"].map((id) => ({
    id: "prefetch-" + id, sourceId: "local", sourceName: "测试", origin: "personal",
    title: id, summary: "", link: "", publishedTs: 1,
    isRead: false, isBookmarked: false, hasRewrite: true, hasTranslation: false,
    labels: [], triageStatus: "", readingMinutes: 1, highlightCount: 0, rewriteBody: "本地正文",
  }));
  try {
    clearPrefetchCache();
    activeChannel.set({ mode: "personal", label: "全部个人订阅" });
    articles.set(rows);
    moreArticles.set(false);
    sipApi.getArticle = async (id, { markRead = true } = {}) => {
      calls.push((markRead ? "打开" : "预取") + id);
      return { article: { ...rows.find((row) => row.id === id)!, isRead: markRead }, chat: [] };
    };
    await openArticle(rows[0].id);
    navigateStream(-1);
    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(calls).toEqual(["打开prefetch-a", "预取prefetch-b", "预取prefetch-c"]);
    expect(getPrefetchedArticle(rows[1].id)?.article.isRead).toBe(false);
    await openArticle(rows[1].id);
    expect(activeArticle()?.isRead).toBe(true);
    await openArticle(rows[3].id);
    navigateStream(1);
    expect(calls.slice(3)).toEqual(["打开prefetch-b", "打开prefetch-d"]);
  } finally {
    clearPrefetchCache();
    sipApi.getArticle = original;
  }
});

test("B8: 收藏/文章列表支持 offset 分页突破 120/200 上限、J 键近尾预取下一页，且单源刷新零冗余 bootstrap", async () => {
  const origListArticles = sipApi.listArticles;
  const origGetArticle = sipApi.getArticle;
  const origRefreshPersonal = sipApi.refreshPersonal;
  const origBootstrap = sipApi.bootstrap;

  let bootstrapCalls = 0;
  const requestedOffsets: number[] = [];

  const allBookmarked: RssArticle[] = Array.from({ length: 145 }, (_, i) => ({
    id: `bm-page-${i}`,
    sourceId: "pf-blog",
    sourceName: "技术长文",
    origin: "personal",
    title: `Archived Bookmark #${i}`,
    summary: "Summary",
    link: `https://example.com/bm/${i}`,
    publishedTs: 1_700_000_000_000 - i * 1000,
    isRead: false,
    isBookmarked: true,
    hasRewrite: false,
    hasTranslation: false,
    labels: [],
    triageStatus: "",
    readingMinutes: 3,
    highlightCount: 0,
  }));

  try {
    sipApi.bootstrap = async () => {
      bootstrapCalls += 1;
      throw new Error("bootstrap should NOT be called during single-source refresh");
    };
    sipApi.getArticle = async (id) => ({
      article: allBookmarked.find((a) => a.id === id) ?? allBookmarked[0],
      chat: [],
    });
    sipApi.listArticles = async (params) => {
      const off = params.offset ?? 0;
      const lim = params.limit ?? 120;
      requestedOffsets.push(off);
      const slice = allBookmarked.slice(off, off + lim);
      return {
        articles: slice,
        hasMore: off + lim < allBookmarked.length,
      };
    };
    const refreshedFeed: PersonalFeed = {
      id: "pf-blog",
      title: "技术长文",
      url: "https://example.com/feed.xml",
      siteUrl: "https://example.com",
      groupName: "",
      updatedAt: 1,
      unreadCount: 12,
    };
    sipApi.refreshPersonal = async () => ({
      count: 3,
      personalFeeds: [refreshedFeed],
    });

    await selectChannel({ mode: "bookmarks", label: "全部收藏" });
    expect(articles().length).toBe(120);
    expect(moreArticles()).toBe(true);

    // Pressing J near the end of page 1 (index 117 -> 118) prefetches page 2 automatically
    selectedArticleId.set("bm-page-117");
    navigateStream(1);
    await new Promise((r) => setTimeout(r, 20));
    expect(articles().length).toBe(145);
    expect(moreArticles()).toBe(false);
    expect(requestedOffsets).toEqual([0, 120]);

    // Calling loadOlderArticles again when moreArticles is false is a clean no-op
    await loadOlderArticles();
    expect(requestedOffsets).toEqual([0, 120]);

    // Refreshing a single personal RSS feed updates personalFeeds directly with 0 bootstrap calls
    await refreshSingleSource("rss", "pf-blog", "技术长文");
    expect(bootstrapCalls).toBe(0);
    expect(personalFeeds()[0]?.unreadCount).toBe(12);

    activeChannel.set({ mode: "personal", feedId: "pf-blog", label: "技术长文" });
    await loadCurrentStream(true);
    expect(bootstrapCalls).toBe(0);
  } finally {
    sipApi.listArticles = origListArticles;
    sipApi.getArticle = origGetArticle;
    sipApi.refreshPersonal = origRefreshPersonal;
    sipApi.bootstrap = origBootstrap;
  }
});

test("长文划线 AST 注入纯函数校验：500 段长文重染色 < 15ms 且删除划线后原 AST 零残留污染", () => {
  const html = Array.from(
    { length: 500 },
    (_, i) => `<p>第 ${i + 1} 段：真正好用的本地优先阅读器应当在断网与重度数据规模下依然保持丝滑响应。</p>`
  ).join("");
  const baseDoc = TextView.parseHtml(html);

  const hl: HighlightItem = {
    id: "hl-ast-1",
    sourceKind: "article",
    sourceId: "art-500",
    sourceTitle: "500 段长文压测",
    sourceAuthor: "Sip",
    sourceUrl: "https://blog.qiaomu.ai/500",
    quoteOrig: "第 250 段：真正好用的本地优先阅读器应当在断网与重度数据规模下依然保持丝滑响应。",
    quoteZh: "",
    note: "",
    timeLabel: "",
    createdAt: 1_700_000_000_000,
    color: "amber",
    tags: [],
    anchorJson: "{}",
    positionOrder: 250,
    externalId: "",
  };

  const t0 = performance.now();
  const decorated = applyHighlightsToDocument(baseDoc, [hl], "light");
  const elapsedMs = performance.now() - t0;

  expect(elapsedMs < 15).toBe(true);
  expect(JSON.stringify(decorated.blocks[249])).toContain('"type":"highlight"');
  // Base AST must remain 100% unmutated so removing a highlight cleanly restores plain text
  expect(JSON.stringify(baseDoc.blocks[249])).not.toContain('"type":"highlight"');
  const cleared = applyHighlightsToDocument(baseDoc, [], "light");
  expect(cleared).toBe(baseDoc);
});

test("终审打磨：阅读/切未读实时同步个人源与动态源侧栏未读角标，且 J/K 严格跳过已过滤平台条目", async () => {
  const origGetArticle = sipApi.getArticle;
  const origSetRead = sipApi.setArticleRead;

  const originalBatchRead = sipApi.batchMarkArticlesRead;
  const originalList = sipApi.listArticles;
  const posts: RssArticle[] = [
    {
      id: "soc-x-1",
      sourceId: "feed-x",
      sourceName: "@karpathy",
      origin: "social",
      title: "X Post 1",
      summary: "Post 1",
      link: "https://x.com/karpathy/status/1",
      publishedTs: 3,
      socialMetaJson: JSON.stringify({ platform: "x", author: "karpathy" }),
      isRead: false,
      isBookmarked: false,
      hasRewrite: false,
      hasTranslation: false,
      labels: [],
      triageStatus: "",
      readingMinutes: 1,
      highlightCount: 0,
    },
    {
      id: "soc-wb-hidden",
      sourceId: "feed-wb",
      sourceName: "微博博主",
      origin: "social",
      title: "Weibo Hidden Post",
      summary: "Hidden",
      link: "https://weibo.com/1/hidden",
      publishedTs: 2,
      socialMetaJson: JSON.stringify({ platform: "weibo", author: "微博博主" }),
      isRead: false,
      isBookmarked: false,
      hasRewrite: false,
      hasTranslation: false,
      labels: [],
      triageStatus: "",
      readingMinutes: 1,
      highlightCount: 0,
    },
    {
      id: "soc-x-2",
      sourceId: "feed-x",
      sourceName: "@karpathy",
      origin: "social",
      title: "X Post 2",
      summary: "Post 2",
      link: "https://x.com/karpathy/status/2",
      publishedTs: 1,
      socialMetaJson: JSON.stringify({ platform: "x", author: "karpathy" }),
      isRead: false,
      isBookmarked: false,
      hasRewrite: false,
      hasTranslation: false,
      labels: [],
      triageStatus: "",
      readingMinutes: 1,
      highlightCount: 0,
    },
  ];

  try {
    sipApi.getArticle = async (id) => ({
      article: { ...(posts.find((p) => p.id === id) ?? posts[0]), isRead: true },
      chat: [],
    });
    sipApi.setArticleRead = async () => ({ ok: true });

    personalFeeds.set([
      {
        id: "feed-x",
        title: "@karpathy",
        url: "https://x.com/karpathy",
        siteUrl: "https://x.com/karpathy",
        groupName: "",
        updatedAt: 1,
        feedKind: "social",
        platform: "x",
        unreadCount: 5,
      },
      {
        id: "feed-wb",
        title: "微博博主",
        url: "https://weibo.com/u/1",
        siteUrl: "https://weibo.com/u/1",
        groupName: "",
        updatedAt: 1,
        feedKind: "social",
        platform: "weibo",
        unreadCount: 3,
      },
    ]);

    activeChannel.set({ mode: "social", label: "全部动态" });
    socialPlatformFilter.set("x");
    articles.set(posts);

    // 1. Opening soc-x-1 decrements feed-x unreadCount (5 -> 4)
    await openArticle("soc-x-1");
    expect(personalFeeds().find((f) => f.id === "feed-x")?.unreadCount).toBe(4);

    // 2. Pressing J (navigateStream(1)) while filtered to "x" MUST skip soc-wb-hidden and open soc-x-2!
    navigateStream(1);
    await new Promise((r) => setTimeout(r, 15));
    expect(selectedArticleId()).toBe("soc-x-2");
    expect(personalFeeds().find((f) => f.id === "feed-x")?.unreadCount).toBe(3);
    expect(personalFeeds().find((f) => f.id === "feed-wb")?.unreadCount).toBe(3);

    // 3. Toggling soc-x-2 back to unread increments feed-x unreadCount (3 -> 4)
    await toggleArticleRead(activeArticle()!);
    expect(personalFeeds().find((f) => f.id === "feed-x")?.unreadCount).toBe(4);

    // 菜单数量和写入范围一致，未选平台无论已读还是未读均不变。
    let submitted: string[] = [];
    sipApi.batchMarkArticlesRead = async (ids) => {
      submitted = ids;
      return { count: ids.length, personalFeeds: personalFeeds() };
    };
    expect(listedUnreadIds()).toEqual(["soc-x-2"]);
    await markCurrentAllRead("listed");
    expect(submitted).toEqual(["soc-x-2"]);
    expect(articles().find((a) => a.id === "soc-wb-hidden")?.isRead).toBe(false);
    expect(activeArticle()?.isRead).toBe(true);

    // 搜索只更新中栏，不切篇、清空正文或标记结果第一条已读。
    sipApi.listArticles = async () => ({ articles: [posts[0]] });
    searchQuery.set("第一条");
    await loadCurrentStream(false);
    expect(selectedArticleId()).toBe("soc-x-2");
    expect(activeArticle()?.id).toBe("soc-x-2");
    expect(articles()[0].isRead).toBe(false);
    sipApi.listArticles = async () => ({ articles: [] });
    searchQuery.set("没有匹配");
    await loadCurrentStream(false);
    expect(activeArticle()?.id).toBe("soc-x-2");
  } finally {
    sipApi.batchMarkArticlesRead = originalBatchRead;
    sipApi.listArticles = originalList;
    searchQuery.set("");
    socialPlatformFilter.set("all");
    sipApi.getArticle = origGetArticle;
    sipApi.setArticleRead = origSetRead;
  }
});

test("双语分段识别防误报：含跨行 HTML style/属性标签的中文周刊绝不切出 CSS 碎片或误触发外文双语模式", () => {
  const chineseWeeklyHtml = `
    <p>封面图拍摄于周末两天都出门赏秋，第一天去了西溪湿地看水杉，很好看，杭州最后的秋天依然温暖。</p>
    <blockquote><p>记录每周看到的接地气的潮流技术，筛选后发布于此，觉得不错可订阅此周刊。</p></blockquote>
    <p>1. 一个好用的开源终端工具 Warp Terminal，支持现代快捷键与协作能力。</p>
    <p><a href="https://example.com"
      style="
        display:inline-block;
        padding:6px 18px;
        border-radius:999px;
        background:#222;
        color:#fff;
        font-size:13px;
        text-decoration:none;
      "
      target="_blank"
      rel="noreferrer">立即查看周刊原文</a></p>
  `;
  const extracted = extractTranslatableBlocks(chineseWeeklyHtml);
  expect(extracted.translatableTexts).toEqual([]);
  expect(isPredominantlyForeignArticle(chineseWeeklyHtml, "第293期 - 西溪水杉")).toBe(false);

  const genuineEnglishHtml = `
    <p>Meet Skydive: use your computer at the speed of thought.</p>
    <p>Every day we see more software taking huge backward steps in accessibility and keyboard responsiveness.</p>
  `;
  expect(isPredominantlyForeignArticle(genuineEnglishHtml, "Skydive")).toBe(true);
  expect(extractTranslatableBlocks(genuineEnglishHtml).translatableTexts.length).toBe(2);
});

test("CLI Agent 路由自愈：当旧 chatProvider 指向未配置 Key 的云服务时，自动切换到已就绪的本机 Antigravity CLI", async () => {
  const origGetSettings = sipApi.getSettings;
  const prevAgents = localAgents();
  const prevSettings = unifiedSettings();
  const prevChatP = activeChatProviderId();
  const prevChatM = activeChatModel();

  try {
    localAgents.set([
      {
        id: "cli-antigravity",
        kind: "antigravity",
        name: "Antigravity CLI",
        path: "/Users/joe/.local/bin/agy",
        version: "1.5.31",
        login: "ready",
      },
    ]);
    activeChatProviderId.set("deepseek");
    activeChatModel.set("deepseek-flash");

    const mockSettings = {
      sip: (prevSettings?.sip ?? {}) as NonNullable<typeof prevSettings>["sip"],
      useCohere: false,
      crispasrInstalled: false,
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          group: "provider",
          protocol: "openai",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-flash",
          models: ["deepseek-flash"],
          needsKey: true,
          hasKey: false,
        },
      ],
      asrPresets: [],
      ttsPresets: [],
      localModels: [],
      subcast: {
        defaultProvider: "cli-antigravity",
        defaultModel: "gemini-4-neon-medium",
        chatProvider: "deepseek",
        chatModel: "deepseek-flash",
        providers: {
          "cli-antigravity": {
            id: "cli-antigravity",
            protocol: "cli",
            model: "gemini-4-neon-medium",
          },
        },
      },
    };

    expect(isProviderReadyInSettings(mockSettings, "deepseek")).toBe(false);
    expect(isProviderReadyInSettings(mockSettings, "cli-antigravity")).toBe(true);

    sipApi.getSettings = async () => mockSettings;
    await reloadSettings();

    expect(activeChatProviderId()).toBe("cli-antigravity");
    expect(activeChatModel()).toBe("gemini-4-neon-medium");
  } finally {
    sipApi.getSettings = origGetSettings;
    localAgents.set(prevAgents);
    if (prevSettings) unifiedSettings.set(prevSettings);
    activeChatProviderId.set(prevChatP);
    activeChatModel.set(prevChatM);
  }
});

test("双语对照统一文档：原文与中文译文合并到单一 TextViewDocument，支持译文选中、跨段拖选与双语划线", () => {
  const html = `
    <p>Protect your mornings, your sleep, your marriage, and your word.</p>
    <p>You can get almost everything else wrong and still end up with a great life.</p>
  `;
  const extracted = extractTranslatableBlocks(html);
  const items = extracted.blocks.map((blk) => ({
    blk,
    preparedDoc: TextView.parseHtml(blk.rawHtml),
  }));
  const translations: Record<string, string> = {
    "Protect your mornings, your sleep, your marriage, and your word.": "守护好你的清晨、睡眠、婚姻与诺言。",
    "You can get almost everything else wrong and still end up with a great life.": "哪怕其他事情几乎全都做错，你依然能拥有精彩的人生。",
  };

  const doc = buildUnifiedBilingualDocument(items, {
    translations,
    mode: "bilingual",
    order: "orig-first",
    style: "subtle",
    mutedColor: "#666666",
    accentColor: "#B44508",
    inkColor: "#14161A",
  });
  // Both bilingual pairs (original + break + Chinese) live inside ONE TextViewDocument for tight pairing & cross-paragraph selection
  expect(doc.blocks.length).toBe(2);
  const json = JSON.stringify(doc);
  expect(json).toContain("Protect your mornings");
  expect(json).toContain("守护好你的清晨、睡眠、婚姻与诺言。");
  expect(json).toContain("哪怕其他事情几乎全都做错，你依然能拥有精彩的人生。");

  // Highlighting works on both English original and Chinese translation text inside the unified document
  const hlZh: HighlightItem = {
    id: "hl-zh-1",
    sourceKind: "article",
    sourceId: "a1",
    sourceTitle: "T",
    sourceAuthor: "A",
    sourceUrl: "",
    quoteOrig: "守护好你的清晨",
    quoteZh: "",
    note: "",
    color: "amber",
    timeLabel: "",
    createdAt: 1,
    tags: [],
    anchorJson: "{}",
    positionOrder: 1,
  };
  const decorated = applyHighlightsToDocument(doc, [hlZh], "light");
  expect(JSON.stringify(decorated.blocks[0])).toContain('"type":"highlight"');

  // Paper style uses borderless blockquote wrapper for Chinese blocks
  const paperDoc = buildUnifiedBilingualDocument(items, {
    translations,
    mode: "bilingual",
    order: "zh-first",
    style: "paper",
    mutedColor: "#666666",
    accentColor: "#B44508",
    inkColor: "#14161A",
  });
  expect(paperDoc.blocks[0]?.type).toBe("blockquote");
});
