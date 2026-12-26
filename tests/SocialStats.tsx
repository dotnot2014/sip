/**
 * [INPUT]: Pinterest 使用合成画板、模拟登录窗和单项重试。SipShell、sipApi 与合成的动态、预览和跨模态学习统计数据。
 * [OUTPUT]: 为 SocialStats.test.tsx 提供离线、零抖动的隔离窗口环境。
 * [POS]: 回归测试专用宿主入口，不读写用户本机订阅与统计。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SipShell } from "../src/components/SipShell";
import type { PersonalFeed, RssArticle, SipSettings, StatsOverviewPayload } from "../src/types";

let sipCfg: SipSettings = {
  rssOrigin: "https://rss.qiaomu.ai",
  fontFamily: "LXGW WenKai",
  fontSize: 17,
  lineHeight: 1.85,
  maxWidth: 740,
  showImages: true,
  showHighlights: true,
  showVocab: true,
  showSocial: true,
  showStats: true,
  listDensity: "comfortable",
  showThumbnails: true,
  showSummary: true,
  subtitleMode: "bilingual",
  subtitleOrder: "zh-first",
  mediaLayout: "side",
  subtitleFontSize: 15,
  videoSubtitleOverlay: true,
  sidebarWidth: 226,
  streamWidth: 320,
  mediaPanelWidth: 420,
  inspectorWidth: 330,
  onboardingCompleted: true,
  socialSidebarView: "people",
  showXBookmarks: true,
};

const socialFeed: PersonalFeed = {
  id: "social:vista8",
  title: "向阳乔木",
  url: "https://x.com/vista8",
  groupName: "",
  siteUrl: "https://x.com/vista8",
  updatedAt: Date.now(),
  unreadCount: 1,
  feedKind: "social",
  platform: "x",
  handle: "@vista8",
  avatarUrl: "https://pbs.twimg.com/profile_images/1/avatar_400x400.jpg",
};

const socialPost: RssArticle = {
  id: "social:x:1001",
  sourceId: socialFeed.id,
  sourceName: "向阳乔木",
  origin: "social",
  title: "熟悉加意外等于惊喜，把短想法沉淀进自己的知识库。",
  summary: "熟悉加意外等于惊喜，把短想法沉淀进自己的知识库。",
  link: "https://x.com/vista8/status/1001",
  publishedTs: Date.now() - 3600_000,
  contentHtml: "<p>熟悉加意外等于惊喜，把短想法沉淀进自己的知识库。</p>",
  image: "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:demo/bafkreidemo@jpeg",
  isRead: false,
  isBookmarked: false,
  hasRewrite: false,
  hasTranslation: false,
  socialMetaJson: JSON.stringify({
    platform: "x",
    author: "向阳乔木",
    handle: "@vista8",
    avatar: "https://pbs.twimg.com/profile_images/1/avatar_400x400.jpg",
    images: [
      "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:demo/bafkreidemo@jpeg",
      "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:demo/bafkreidemo2@jpeg",
    ],
    quoted: {
      author: "Dario Amodei",
      handle: "@AnthropicAI",
      text: "This is a deliberately long English quoted post discussing the future of alignment, safety benchmarks, compute scaling, and thoughtful product craftsmanship across multi-modal learning systems so it triggers auto-collapse.",
      url: "https://x.com/AnthropicAI/status/999",
      images: [],
    },
    linkCard: null,
    links: [],
    repostBy: null,
    likes: 128,
    reposts: 24,
    replies: 12,
    isRepost: false,
  }),
};

const englishSocialPost: RssArticle = {
  id: "social:x:1002",
  sourceId: socialFeed.id,
  sourceName: "向阳乔木",
  origin: "social",
  title: "OpenAI just released a new reasoning model with native tool execution.",
  summary: "OpenAI just released a new reasoning model with native tool execution.",
  link: "https://x.com/vista8/status/1002",
  publishedTs: Date.now() - 1800_000,
  contentHtml:
    "<p>OpenAI just released a new reasoning model with native tool execution.</p><p>Developers can stream video and links directly inside local readers.</p>",
  image: "https://pbs.twimg.com/media/poster.jpg",
  videoUrl: "https://video.twimg.com/ext_tw_video/1/pu/vid/720x720/demo.mp4",
  isRead: false,
  isBookmarked: false,
  hasRewrite: false,
  hasTranslation: false,
  socialMetaJson: JSON.stringify({
    platform: "x",
    author: "向阳乔木",
    handle: "@vista8",
    avatar: "https://pbs.twimg.com/profile_images/1/avatar_400x400.jpg",
    images: [],
    video: {
      url: "https://video.twimg.com/ext_tw_video/1/pu/vid/720x720/demo.mp4",
      poster: "https://pbs.twimg.com/media/poster.jpg",
      durationSec: 42,
      width: 720,
      height: 720,
      isGif: false,
    },
    quoted: {
      author: "Sam Altman",
      handle: "@sama",
      text: "Shipping local-first bilingual readers makes technical threads far easier to digest.",
      url: "https://x.com/sama/status/888",
      images: ["https://pbs.twimg.com/media/quoted-demo.jpg"],
    },
    linkCard: {
      url: "https://openai.com/blog/demo",
      title: "Introducing New Reasoning Model",
      description: "Fast local workflows.",
      thumb: null,
      domain: "openai.com",
    },
    links: [
      {
        url: "https://openai.com/blog/demo",
        title: "Introducing New Reasoning Model",
        description: "Fast local workflows.",
        thumb: null,
        domain: "openai.com",
      },
    ],
    repostBy: null,
    likes: 256,
    reposts: 44,
    replies: 19,
    isRepost: false,
  }),
};

const previewArticles: RssArticle[] = [
  {
    id: "prev-1",
    sourceId: "preview:wechat-qiaomu",
    sourceName: "向阳乔木推荐看",
    origin: "personal",
    title: "实测跨模态阅读工作流：从播客到书房沉淀",
    summary: "把公众号、小宇宙播客与 X 动态统一收进本地知识库。",
    link: "https://mp.weixin.qq.com/s/demo-preview-1",
    publishedTs: Date.now() - 7200_000,
    contentHtml:
      '<p>这是单篇预览正文内容，无需先订阅也能在 Sip 中直接沉浸阅读、划线和收藏金句。</p><p><a href="https://example.com/full.png"><img src="https://example.com/a.png" alt="正文架构图" width="240" height="140" /></a></p><p><img src="https://example.com/b.png" alt="数据对比图" width="240" height="140" /></p>',
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
  },
];

const statsData: StatsOverviewPayload = {
  range: "month",
  hasAnyData: true,
  totals: {
    totalSeconds: 36_000,
    mediaSeconds: 18_000,
    bookSeconds: 9_000,
    articleSeconds: 5_400,
    socialSeconds: 1_800,
    vocabSeconds: 1_800,
    foreignSeconds: 14_400,
    translatedSeconds: 9_000,
    episodesHeard: 14,
    episodesFinished: 9,
    booksActive: 4,
    booksFinished: 2,
    wereadBooks: 6,
    articlesRead: 38,
    socialRead: 42,
    bookmarks: 19,
    highlights: 27,
    estimatedForeignWords: 36_000,
    outputPerHour: 2.9,
  },
  streak: { current: 12, best: 18, vocab: 9, activeDays: 21 },
  modalities: [
    { id: "media", label: "播客与视频", seconds: 18_000, count: 14, pct: 50 },
    { id: "book", label: "电子书阅读", seconds: 9_000, count: 4, pct: 25 },
    { id: "article", label: "文章与博客", seconds: 5_400, count: 38, pct: 15 },
    { id: "social", label: "X 与微博动态", seconds: 1_800, count: 42, pct: 5 },
    { id: "vocab", label: "生词与复习", seconds: 1_800, count: 64, pct: 5 },
  ],
  topSources: [
    {
      id: "show-1",
      kind: "media",
      title: "Lex Fridman Podcast",
      subtitle: "播客节目",
      seconds: 12_000,
      count: 6,
      done: 4,
      badge: "老朋友",
    },
    {
      id: "book-1",
      kind: "book",
      title: "思考，快与慢",
      subtitle: "丹尼尔·卡尼曼",
      seconds: 9_000,
      count: 1,
      done: 1,
      badge: "新欢",
    },
  ],
  clock: {
    hours: [0, 0, 0, 0, 0, 0, 0, 600, 1200, 2400, 1800, 600, 300, 900, 1200, 600, 600, 1200, 1800, 2400, 5400, 7200, 5400, 2400],
    mediaHours: Array(24).fill(0),
    readHours: Array(24).fill(0),
    peakHour: 20,
    weekdayAvg: 1800,
    weekendAvg: 2400,
  },
  facts: [
    { big: "2 小时 10 分", tag: "专注峰值", line: "12 月 12 日 是这段时间你最沉浸的一天。" },
    { big: "27 条", tag: "金句沉淀", line: "累计收下 27 条金句与划线，其中来自「电子书」的灵感最多。" },
  ],
  topics: [
    { name: "AI", seconds: 18_000, pct: 50 },
    { name: "深度图书", seconds: 9_000, pct: 25 },
    { name: "文章与博客", seconds: 9_000, pct: 25 },
  ],
  earsWeeks: [
    { label: "10/1", total: 1800, plain: 600 },
    { label: "10/8", total: 2400, plain: 1500 },
  ],
  vocab: { total: 120, mastered: 48, due: 6, streak: 9, weekReviews: 64, retention: 91 },
  heatmap: [
    {
      day: "2026-12-12",
      future: false,
      totalSec: 7800,
      mediaSec: 4200,
      bookSec: 2400,
      articleSec: 1200,
      socialSec: 0,
      vocabReviews: 12,
      vocabAdded: 3,
      vocabWords: ["serendipity", "ephemeral"],
      highlights: 4,
      articlesRead: 3,
      socialRead: 5,
      score: 8600,
      items: [{ kind: "book", title: "思考，快与慢" }],
    },
  ],
  portrait: null,
};

let personalFeedsState = [socialFeed];
const origBootstrap = sipApi.bootstrap;
const origGetSettings = sipApi.getSettings;
sipApi.bootstrap = async () => {
  const b = await origBootstrap();
  return {
    ...b,
    personalFeeds: [...personalFeedsState],
    settings: { ...b.settings, sip: { ...b.settings.sip, ...sipCfg } },
  };
};
sipApi.getSettings = async () => {
  const s = await origGetSettings();
  return { ...s, sip: { ...s.sip, ...sipCfg } };
};
sipApi.saveSettings = async (patch) => {
  if (patch.sip) sipCfg = { ...sipCfg, ...patch.sip };
  return sipApi.getSettings();
};
sipApi.listArticles = async (params) => {
  if (params.origin === "social") return { articles: [socialPost, englishSocialPost] };
  return { articles: [] };
};
sipApi.getArticle = async (id) => ({
  article:
    [socialPost, englishSocialPost, ...previewArticles].find((a) => a.id === id) ?? socialPost,
  chat: [],
});
sipApi.translateBilingualParagraphs = async (paragraphs) => ({
  engine: "mock",
  translations: paragraphs.map((p) =>
    p.includes("OpenAI just released")
      ? "OpenAI 刚刚发布了支持原生工具调用的新推理模型。"
      : p.includes("Developers can stream")
        ? "开发者可以直接在本地阅读器中观看视频和外链全文。"
        : p.includes("Shipping local-first")
          ? "本地优先的双语阅读器让技术长串更容易消化。"
          : p.includes("deliberately long English quoted")
            ? "这是一条关于对齐、安全基准、算力扩展与多模态产品工艺的长英文引用帖。"
            : `译：${p}`
  ),
});
sipApi.fetchArticleFulltext = async (url) => ({
  contentHtml: url?.includes("demo-preview-1")
    ? previewArticles[0].contentHtml!
    : "<p>这是在线抓取的外链正文全文字段。</p>",
});
sipApi.previewRss = async (url, title) => ({
  feedUrl: url,
  title: title || "向阳乔木推荐看",
  siteUrl: "https://mp.weixin.qq.com",
  articles: previewArticles,
});
sipApi.searchSocialPeople = async (q, platform = "all") => ({
  curatedOnly: !q,
  xLiveAvailable: Boolean(socialCfgState.xCookieConfigured),
  jikeLiveAvailable: Boolean(socialCfgState.jikeCookieConfigured),
  jikeAuthExpired: false,
  results: [
    {
      id: "pick:x:@vista8",
      platform: "x",
      name: "向阳乔木",
      handle: "@vista8",
      bio: "AI 产品实测与独立开发",
      avatar: null,
      followers: null,
      inputUrl: "https://x.com/vista8",
      category: "AI 与产品",
      curated: true,
      subscribed: true,
    },
    {
      id: "pick:weibo:1749127163",
      platform: "weibo",
      name: "雷军",
      handle: "uid:1749127163",
      bio: "小米创办人",
      avatar: null,
      followers: null,
      inputUrl: "https://weibo.com/u/1749127163",
      category: "科技与商业",
      curated: true,
      subscribed: false,
    },
    {
      id: "pick:jike:82D23B32",
      platform: "jike",
      name: "瓦恁",
      handle: "jike:82D23B32",
      bio: "即刻 CEO，产品设计与创业思考",
      avatar: null,
      followers: null,
      inputUrl: "https://web.okjike.com/u/82D23B32-CF36-4C59-AD6F-D05E3552CBF3",
      category: "产品与思考",
      curated: true,
      subscribed: false,
    },
  ].filter(
    (p) =>
      (!platform || platform === "all" || p.platform === platform) &&
      (!q || `${p.name} ${p.handle} ${p.bio}`.toLowerCase().includes(q.toLowerCase()))
  ),
});
sipApi.getJikeFollowing = async () => ({
  loggedIn: Boolean(socialCfgState.jikeCookieConfigured),
  authExpired: false,
  accountName: socialCfgState.jikeCookieConfigured ? "测试即友" : null,
  accountAvatar: null,
  users: socialCfgState.jikeCookieConfigured
    ? [
        {
          id: "jike:user:guizang-uuid",
          platform: "jike",
          name: "歸藏",
          handle: "jike:guizang",
          bio: "AI 与设计观察",
          avatar: null,
          followers: "4.2万 关注",
          inputUrl: "https://web.okjike.com/u/0ae2afa7-9b10-4b3a-ab7e-15fbf847038d",
          category: "已关注即友",
          curated: false,
          subscribed: false,
        },
        {
          id: "jike:user:lijigang-uuid",
          platform: "jike",
          name: "李继刚",
          handle: "jike:lijigang",
          bio: "提示词架构师",
          avatar: null,
          followers: "3.1万 关注",
          inputUrl: "https://web.okjike.com/u/752D3103-1107-43A0-BA49-20EC29D09E36",
          category: "已关注即友",
          curated: false,
          subscribed: false,
        },
      ]
    : [],
  topics: socialCfgState.jikeCookieConfigured
    ? [
        {
          id: "jike:topic:topic-ai-1",
          platform: "jike",
          name: "AI 探索者",
          handle: "即刻圈子",
          bio: "大模型与 AI 产品讨论",
          avatar: null,
          followers: "3.2万 位即友",
          inputUrl: "https://web.okjike.com/topic/5be41ae2a666f100171b2429",
          category: "已加入圈子",
          curated: false,
          subscribed: false,
        },
        {
          id: "jike:topic:topic-indie-2",
          platform: "jike",
          name: "独立开发者",
          handle: "即刻圈子",
          bio: "打造自己的小产品",
          avatar: null,
          followers: "2.1万 位即友",
          inputUrl: "https://web.okjike.com/topic/5c1234567890abcdef123456",
          category: "已加入圈子",
          curated: false,
          subscribed: false,
        },
      ]
    : [],
  totalUsers: socialCfgState.jikeCookieConfigured ? 2 : 0,
  totalTopics: socialCfgState.jikeCookieConfigured ? 2 : 0,
  hasMoreUsers: false,
  hasMoreTopics: false,
});
let failedBoardOnce = false;
sipApi.subscribeSocial = async (input, title, group) => {
  if (input.endsWith("/forest.rss") && !failedBoardOnce) {
    failedBoardOnce = true;
    throw new Error("HTTP 429");
  }
  const created = {
    id: `social:mock:${personalFeedsState.length + 1}`,
    platform: input.startsWith("https://www.pinterest.com/") ? "pinterest" : undefined,
    title: title || mockBoards.find(b => b.url === input)?.title || (input.includes("/topic/") ? "AI 探索者" : "歸藏"),
    url: input,
    siteUrl: input,
    groupName: group || "",
    feedKind: "social",
  };
  if (!personalFeedsState.some((f) => f.url === input)) {
    personalFeedsState.push(created as typeof socialFeed);
  }
  return {
    feed: created as typeof socialFeed,
    count: 10,
    personalFeeds: [...personalFeedsState],
  };
};
let socialCfgState = {
  showSocial: true,
  weiboCookieConfigured: false,
  weiboCookieMask: "",
  twitterApiConfigured: false,
  twitterApiMask: "",
  xCookieConfigured: true,
  xCookieMask: "abcd••••9876",
  jikeCookieConfigured: false,
  jikeCookieMask: "",
  xCircuitOpen: true,
  xCircuitRemainingSecs: 2400,
  xCircuitReason: "X 触发限流（HTTP 429），已自动熔断暂停 60 分钟保护小号",
};
sipApi.getSocialConfig = async () => ({ ...socialCfgState });
sipApi.saveSocialConfig = async (patch) => {
  if (patch.xCookie !== undefined) {
    socialCfgState = {
      ...socialCfgState,
      xCookieConfigured: Boolean(patch.xCookie.trim()),
      xCookieMask: patch.xCookie.trim() ? "new1••••9999" : "",
      xCircuitOpen: false,
      xCircuitRemainingSecs: 0,
      xCircuitReason: "",
    };
  }
  if (patch.jikeCookie !== undefined) {
    socialCfgState = {
      ...socialCfgState,
      jikeCookieConfigured: Boolean(patch.jikeCookie.trim()),
      jikeCookieMask: patch.jikeCookie.trim() ? "jk12••••8899" : "",
    };
  }
  return { ...socialCfgState };
};
sipApi.resetSocialCircuit = async () => {
  socialCfgState = {
    ...socialCfgState,
    xCircuitOpen: false,
    xCircuitRemainingSecs: 0,
    xCircuitReason: "",
  };
  return { ...socialCfgState };
};
sipApi.captureSocialCookie = async (platform) => {
  if (platform === "x") {
    socialCfgState = {
      ...socialCfgState,
      xCookieConfigured: true,
      xCookieMask: "wk12••••8899",
      xCircuitOpen: false,
      xCircuitRemainingSecs: 0,
      xCircuitReason: "",
    };
  } else if (platform === "jike") {
    socialCfgState = {
      ...socialCfgState,
      jikeCookieConfigured: true,
      jikeCookieMask: "jk12••••8899",
    };
  } else {
    socialCfgState = {
      ...socialCfgState,
      weiboCookieConfigured: true,
      weiboCookieMask: "wb12••••8899",
    };
  }
  return { captured: true, config: { ...socialCfgState } };
};
sipApi.logoutSocialCookie = async (platform) => {
  if (platform === "x") {
    socialCfgState = {
      ...socialCfgState,
      xCookieConfigured: false,
      xCookieMask: "",
      xCircuitOpen: false,
      xCircuitRemainingSecs: 0,
      xCircuitReason: "",
    };
  } else if (platform === "jike") {
    socialCfgState = {
      ...socialCfgState,
      jikeCookieConfigured: false,
      jikeCookieMask: "",
    };
  } else {
    socialCfgState = {
      ...socialCfgState,
      weiboCookieConfigured: false,
      weiboCookieMask: "",
    };
  }
  return { ok: true, clearedCookies: 2, config: { ...socialCfgState } };
};
const mockFollowing = [
  {
    title: "设计工作室 Studio",
    handle: "@studio_demo",
    url: "https://www.pinterest.com/studio_demo/feed.rss",
    avatar: "https://i.pinimg.com/140x140_RS/demo.jpg",
    followers: "12.5K",
    pinCount: 320,
    kind: "user" as const,
  },
];
const mockBoards = [
  { title: "山间木屋", url: "https://www.pinterest.com/sipdemo/cabin.rss", kind: "board" as const },
  { title: "山间森林", url: "https://www.pinterest.com/sipdemo/forest.rss", kind: "board" as const },
  { title: "现代设计", url: "https://www.pinterest.com/sipdemo/design.rss", kind: "board" as const },
];
let pinterestSignedIn = false;
let listRequests = 0;
sipApi.pinterestBoards = async () => {
  if (!pinterestSignedIn || ++listRequests === 2) throw new Error("unavailable");
  return { account: "sipdemo", following: mockFollowing, boards: mockBoards, hidden: true, partial: false };
};
sipApi.pinterestSearch = async (query, kind, bookmark) => {
  const q = query.trim().replace(/^@/, "");
  if (kind === "users") {
    return {
      kind: "users",
      query: q,
      bookmark: bookmark ? null : "users_p2",
      pins: [],
      boards: [],
      users: bookmark
        ? [
            {
              username: "more_creator",
              fullName: "More Creator",
              handle: "@more_creator",
              feedUrl: "https://www.pinterest.com/more_creator/feed.rss",
              followers: "3.2K",
              pinCount: 88,
              boardCount: 5,
            },
          ]
        : [
            {
              username: "500px",
              fullName: "500px 精选摄影",
              handle: "@500px",
              feedUrl: "https://www.pinterest.com/500px/feed.rss",
              followers: "120K",
              pinCount: 4500,
              boardCount: 24,
              previews: ["https://i.pinimg.com/192x/u1.jpg", "https://i.pinimg.com/192x/u2.jpg"],
            },
          ],
    };
  }
  if (kind === "boards") {
    return {
      kind: "boards",
      query: q,
      bookmark: null,
      pins: [],
      users: [],
      boards: [
        {
          title: `${q} 建筑灵感`,
          description: "精选建筑与空间摄影画板",
          feedUrl: "https://www.pinterest.com/arch_demo/inspo.rss",
          pinCount: 240,
          ownerName: "Arch Demo",
          ownerHandle: "@arch_demo",
        },
      ],
    };
  }
  return {
    kind: "pins",
    query: q,
    bookmark: bookmark ? null : "pins_p2",
    users: [],
    boards: [],
    pins: bookmark
      ? [
          {
            id: "pin_more_1",
            title: `${q} 续页图片`,
            image: "https://i.pinimg.com/736x/more1.jpg",
            link: "https://www.pinterest.com/pin/pin_more_1/",
            authorName: "Studio",
            authorHandle: "@studio_demo",
            authorUrl: "https://www.pinterest.com/studio_demo/feed.rss",
          },
        ]
      : [
          {
            id: "pin_1",
            title: `${q} 极简构图`,
            image: "https://i.pinimg.com/736x/p1.jpg",
            link: "https://www.pinterest.com/pin/pin_1/",
            authorName: "500px",
            authorHandle: "@500px",
            authorUrl: "https://www.pinterest.com/500px/feed.rss",
          },
          {
            id: "pin_2",
            title: `${q} 光影空间`,
            image: "https://i.pinimg.com/736x/p2.jpg",
            link: "https://www.pinterest.com/pin/pin_2/",
            boardTitle: "Architecture",
            boardUrl: "https://www.pinterest.com/contemporist/architecture.rss",
          },
        ],
  };
};
sipApi.pinterestSession = async () => ({
  supported: true, hasSession: pinterestSignedIn, windowOpen: false, loadFailed: false,
});
sipApi.clearSocialWebview = async platform => {
  if (platform === "pinterest") pinterestSignedIn = false;
  return { ok: true, clearedCookies: 0 };
};
sipApi.openNativeSocialLogin = async url => {
  if (url === "https://www.pinterest.com/login/") pinterestSignedIn = true;
  return { ok: true, nativeSession: 22 };
};
sipApi.closeNativeSocialLogin = async () => ({ ok: true });
sipApi.previewSocial = async (input, title) => {
  if (input.includes("pinterest.com/")) {
    if (input.includes("food52")) throw new Error("HTTP 429");
    const name = input.includes("500px") ? "500px" : "Studio";
    return {
      feedUrl: input, title: name, platform: "pinterest", handle: name,
      articles: input.includes("etsy") ? [] : [1, 2, 2].map(i => ({
        ...socialPost, title: name + " " + i, link: "https://www.pinterest.com/pin/" + i + "/",
        socialMetaJson: JSON.stringify({ platform: "pinterest", images: ["https://i.pinimg.com/736x/" + i + ".jpg"] }),
      })),
    };
  }
  return {
    feedUrl: input,
    title: title || "向阳乔木",
    platform: "x",
    handle: "@vista8",
    avatar: null,
    siteUrl: "https://x.com/vista8",
    fetchMode: "syndication_popular",
    notice:
      "当前为免登录公开热门快照（X 匿名接口仅返回历史热门，不含最近新推文）。配置 TwitterAPI.io Key（零封号风险）或只读小号 X Cookie 即可拉取实时最新时间线。",
    articles: [socialPost],
  };
};
sipApi.getStatsOverview = async (r = "month") => ({ ...statsData, range: r });
sipApi.listHighlights = async () => ({ highlights: [] });
sipApi.recordLearningHeartbeat = async () => ({ ok: true });
sipApi.translateTitles = async () => ({ titles: {} });
sipApi.getReadwiseLeaderboard = async () => ({
  items: [],
  total: 0,
  catalogTotal: 0,
  mode: "threads",
  sourceUrl: "https://readwise.io/twitter_leaderboard?threads",
});

mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 1380, height: 860 }} titleBar={{ style: "hidden", height: 36 }}>
    <SipShell />
  </Window>
));
