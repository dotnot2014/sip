/**
 * [INPUT]: SipShell、sipApi 与全类型订阅（乔木精选/RSS/动态/音视频/本地文件夹）合成数据。
 * [OUTPUT]: 用检索次数标记合成小红书笔记。区分中文标签、中文译名和英文节目。模拟多页博客检索和第二页失败。按需注入长节目清单与精选清单。模拟单条退订失败与重试、独立节目目录故障。隔离平台登录与推荐接口。模拟推荐断网和导出笔记失败。统计推荐书目读取和探针词触发的站外查询。模拟手动刷新、快播客、慢视频和频道故障。模拟移组失败、首次 RSS 退订失败和断网搜索。覆盖全局搜索慢响应与同词并发。为 SubscriptionManagement.test.tsx 提供离线隔离窗口，含多平台社交订阅与批量移组/标已读/退订/撤销模拟接口。
 * [POS]: 回归测试专用宿主入口，不读写本机数据库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SipShell } from "../src/components/SipShell";
import type { MediaShow, PersonalFeed, QiaomuSource, RssArticle, SocialSearchPerson, UnifiedSettings } from "../src/types";

let folders: string[] = ["AI 前沿"];
let showGroups: Record<string, string> = {};

let qiaomuList: QiaomuSource[] = [
  {
    id: "wechat-qiaomu",
    name: "向阳乔木",
    originalName: "向阳乔木",
    customName: "",
    groupName: "",
    category: "wechat",
    siteUrl: "https://mp.weixin.qq.com/1",
    enabled: true,
    subscribed: true,
    divider: "微信公众号",
  },
  {
    id: "wechat-36kr",
    name: "36氪",
    originalName: "36氪",
    customName: "",
    groupName: "",
    category: "wechat",
    siteUrl: "https://mp.weixin.qq.com/2",
    enabled: true,
    subscribed: false,
    divider: "微信公众号",
  },
  {
    id: "importai",
    name: "Import AI",
    originalName: "Import AI",
    customName: "",
    groupName: "",
    category: "newsletter",
    siteUrl: "https://importai.substack.com",
    enabled: true,
    subscribed: true,
    divider: "Newsletter",
  },
];

const NOW_MS = Date.now();
let personalList: PersonalFeed[] = [
  {
    id: "rss-simon",
    title: "Simon Willison",
    url: "https://simonwillison.net/atom/everything/",
    groupName: "",
    siteUrl: "https://simonwillison.net",
    updatedAt: 1,
    unreadCount: 2,
    feedKind: "rss",
    createdAt: NOW_MS - 10 * 86400 * 1000,
    articleCount: 12,
    latestPublishedTs: NOW_MS - 3600 * 1000,
  },
  {
    id: "soc-x-noisy",
    title: "Dickie Bush",
    url: "https://x.com/dickiebush",
    groupName: "",
    siteUrl: "https://x.com/dickiebush",
    updatedAt: NOW_MS - 2 * 3600 * 1000,
    unreadCount: 21,
    feedKind: "social",
    platform: "x",
    handle: "@dickiebush",
    createdAt: NOW_MS - 2 * 3600 * 1000,
    articleCount: 21,
    latestPublishedTs: NOW_MS - 1800 * 1000,
  },
  {
    id: "soc-x-quiet",
    title: "AndyXu",
    url: "https://x.com/andyxu",
    groupName: "",
    siteUrl: "https://x.com/andyxu",
    updatedAt: NOW_MS - 12 * 86400 * 1000,
    unreadCount: 4,
    feedKind: "social",
    platform: "x",
    handle: "@andyxu",
    createdAt: NOW_MS - 12 * 86400 * 1000,
    articleCount: 8,
    latestPublishedTs: NOW_MS - 86400 * 1000,
  },
  {
    id: "soc-jike-err",
    title: "FridaS",
    url: "https://m.okjike.com/users/fridas",
    groupName: "",
    siteUrl: "https://m.okjike.com/users/fridas",
    updatedAt: NOW_MS - 40 * 86400 * 1000,
    lastError: "请求超时",
    unreadCount: 0,
    feedKind: "social",
    platform: "jike",
    handle: "@fridas",
    createdAt: NOW_MS - 40 * 86400 * 1000,
    articleCount: 0,
    latestPublishedTs: 0,
  },
];

let shows: MediaShow[] = [
  {
    id: "show-1",
    kind: "podcast",
    title: "Next Token",
    feedUrl: "https://nexttoken.tv/rss",
    updatedAt: 1,
    unplayed: 3,
    newCount: 1,
  },
];

const sampleArticles: RssArticle[] = [
  {
    id: "art-1",
    sourceId: "wechat-qiaomu",
    sourceName: "向阳乔木",
    origin: "qiaomu",
    title: "AI 信息源怎么只留高信噪比",
    summary: "目录与订阅分离示例文章。",
    link: "https://example.org/1",
    publishedTs: 1000,
    contentHtml: "<p>目录与订阅分离示例文章。</p>",
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
  },
];

sipApi.bootstrap = async () => {
  if (await Storage.getItem("test.longCatalog") === "1" && shows.length === 1) {
    for (let index = 1; index <= 180; index++) {
      shows.push({
        ...shows[0], id: `test-show-${index}`, title: `城市深读 ${index} 期`, feedUrl: `https://example.org/${index}.xml`,
      });
      const name = `湖畔观察 ${index} 卷`;
      qiaomuList.push({
        ...qiaomuList[0], id: `test-feed-${index}`, name, originalName: name, subscribed: true,
        siteUrl: `https://example.org/news/${index}`, category: "rss", divider: "Newsletter",
      });
    }
  }
  return {
    qiaomuSources: qiaomuList,
    personalFeeds: personalList,
    folders,
    showGroups,
    shows,
    obsidianSources: [],
    settings: {
      providers: [],
      subcast: {},
      sip: savedSipCfg,
    } as unknown as UnifiedSettings,
  };
};
sipApi.detectAgents = async () => ({ agents: [] });
sipApi.exportHighlightsMarkdown = async () => { throw new Error("导出笔记失败"); };
sipApi.tasks = async () => ({ tasks: [] });
sipApi.listArticles = async () => ({ articles: sampleArticles });
sipApi.getArticle = async () => ({ article: { ...sampleArticles[0], isRead: true } });
sipApi.syncQiaomu = async () => ({
  sources: qiaomuList,
  sync: { count: 0, hasMore: false, nextCursor: null },
});
sipApi.refreshPersonal = async () => ({ added: 0, count: 0, personalFeeds: personalList });
sipApi.refreshSocial = async () => ({ added: 0, count: 0, personalFeeds: personalList });
sipApi.listShows = async () => ({ shows });
sipApi.refreshMedia = async () => ({ added: 0 });
let removeAttempts = 0;
sipApi.deletePersonalFeed = async (id) => {
  if (await Storage.getItem("test.remove") === "retry" && ++removeAttempts === 1) {
    throw new Error("模拟写入失败");
  }
  personalList = personalList.filter(f => f.id !== id);
  return { personalFeeds: personalList };
};
sipApi.deleteShow = async (id) => {
  await new Promise<void>(resolve => setTimeout(resolve, 1000));
  shows = shows.filter(show => show.id !== id);
  return { shows };
};
let mediaOffline = true;
let catalogLoads = 0;
sipApi.hackerbooksFetch = async () => {
  catalogLoads++;
  return { data: [] };
};
// 用本地检索结果读回五个独立来源的调用次数。没有结果也须计入。
let onlineCalls = 0;
function countOnline(q?: string | null) {
  if (q?.includes("稀缺货币") || q?.includes("example.org/private")) onlineCalls++;
}
let searchAttempts = 0;
let slowSearchInFlight = false;
let refreshAttempts = 0;
let blogPageRetry = false;
sipApi.queryDiscovery = async (_col, q, limit = 60, offset = 0) => {
  countOnline(q);
  if (_col === "blogs" && await Storage.getItem("test.directory") === "blog-pages") {
    const total = q === "技术" ? 163 : q ? 0 : 245;
    if (q === "技术" && offset === 80 && !blogPageRetry) {
      blogPageRetry = true;
      throw new Error("模拟第二页失败");
    }
    return {
      total,
      items: Array.from({ length: Math.min(limit, Math.max(0, total - offset)) }, (_, i) => ({
        id: `blog-${offset + i}`, name: `${q || "目录"}博客${offset + i + 1}`, subtitle: "独立博客",
        description: "测试订阅", collection: "blogs" as const, kind: "rss" as const,
        url: `https://example.org/${offset + i}.xml`, tags: ["技术"], isVideo: false, hasDeep: false,
      })),
    };
  }
  if (_col === "media" && !q && await Storage.getItem("test.directory") === "topics") {
    const sample = [
      { name: "中文节目", tags: ["中文播客", "科技评论"], isVideo: false },
      { name: "每日科学 · Daily", tags: ["科学科普"], isVideo: false },
      { name: "技术讲堂 · Engineering", tags: ["AI 工程", "硬核视频"], isVideo: true },
    ];
    return { items: sample.map((p,i) => ({
      ...p, id: `topic-show-${i}`, subtitle: "Host", description: "中文简介",
      collection: "media" as const, kind: "media" as const,
      url: `https://example.org/${i}.xml`, hasDeep: false,
    })), total: sample.length };
  }
  if (_col === "media" && !q && await Storage.getItem("test.directory") === "retry") {
    if (mediaOffline) {
      mediaOffline = false;
      throw new Error("模拟节目目录离线");
    }
    return { items: [{
      id: "recovered-podcast", name: "恢复的本地节目", subtitle: "播客", description: "访谈",
      collection: "media", kind: "media", url: "https://example.org/show.xml",
      tags: ["AI"], isVideo: false, hasDeep: false,
    }], total: 1 };
  }
  if (q === "timeout" && ++searchAttempts === 1) throw new Error("模拟断网");
  const duplicate = q === "slow" && slowSearchInFlight;
  const refresh = q === "fresh" && ++refreshAttempts > 1;
  if (refresh) await new Promise<void>(resolve => setTimeout(resolve, 240));
  if (q === "slow") {
    slowSearchInFlight = true;
    await new Promise<void>((resolve) => setTimeout(resolve, 400));
    slowSearchInFlight = false;
  }
  return {
  items: ["latent", "timeout", "slow", "fresh"].includes(q?.toLowerCase() ?? "")
    ? [
        {
          id: "blog-latent",
          name: duplicate ? "重复请求" : refresh ? "更新后的独立博客 " + refreshAttempts : "Latent Space Notes",
          subtitle: "独立博客",
          description: "AI Engineering Notes",
          collection: "blogs",
          kind: "rss",
          url: "https://example.org/latent.xml",
          tags: ["AI"],
          isVideo: false,
          hasDeep: false,
        },
      ]
    : [],
  total: 0,
  };
};
let videoAttempts = 0;
let podcastAttempts = 0;
let remoteAttempts = 0;
sipApi.youtubeSearch = async (q) => {
  countOnline(q);
  if (q === "latent-slow" || q === "latent-retry") {
    if (q === "latent-slow") await new Promise<void>(resolve => setTimeout(resolve, 1500));
    if (q === "latent-retry" && ++remoteAttempts === 1) throw Error("模拟服务器繁忙");
    return {
      signedIn: false,
      results: [{
        kind: "channel", title: "远端访谈频道", author: "合成作者", feedUrl: "https://example.org/channel",
        source: "youtube", isVideo: true, subscribed: false,
      }],
    };
  }
  if (q === "offline" && ++videoAttempts === 1) throw new Error("模拟频道断网");
  return { results: [], signedIn: false };
};
sipApi.bilibiliSearch = async (q) => {
  countOnline(q);
  return { results: [], signedIn: false };
};
// 精选推荐不使用在线服务。断网用例首轮失败，下一轮返回带调用次数的卡片。
sipApi.youtubeAuthStatus = async () => ({ signedIn: false });
sipApi.bilibiliAuthStatus = async () => ({ signedIn: false });
sipApi.tedAuthStatus = async () => ({ signedIn: false });
sipApi.getSocialConfig = async () => ({
  everyinfraConfigured: await Storage.getItem("test.directory") === "xhs",
  showSocial: true, weiboCookieConfigured: false, weiboCookieMask: "",
  twitterApiConfigured: false, twitterApiMask: "", xCookieConfigured: false, xCookieMask: "",
});
let tedRequests = 0;
sipApi.tedBrowse = async (topic = "newest") => {
  if (await Storage.getItem("test.tedUnavailable") !== "1") return { topic, results: [] };
  const attempt = ++tedRequests;
  await new Promise<void>(resolve => setTimeout(resolve, 80));
  if (attempt === 1) throw new Error("模拟推荐断网");
  return { topic, results: [{
    kind: "video", source: "ted", slug: "river-" + attempt, id: "river", videoId: "river",
    title: "河流的记忆", author: "河畔观察", feedUrl: "https://example.org/river",
    subscribed: false, hasSubtitles: true, duration: 342,
  }] };
};
sipApi.tedSearch = async () => ({ results: [] });
let noteSearches = 0;
let finishNote: (() => void) | undefined;
sipApi.clipSocialUrl = async url => {
  if (url.endsWith("/0")) await new Promise<void>(resolve => { finishNote = resolve; });
  return {
    platform: "xiaohongshu", authorName: "笔记作者",
    authorFeedUrl: "https://www.xiaohongshu.com/user/profile/sample",
    article: { ...sampleArticles[0], id: url, origin: "social", link: url, title: "笔记正文" },
  };
};
sipApi.searchSocialContent = async (q, platform) => {
  if (platform === "xiaohongshu") {
    // 新一轮检索开始后才让旧笔记完成，固定回执顺序。
    finishNote?.();
    finishNote = undefined;
    const count = ++noteSearches;
    const items = Array.from({ length: 16 }, (_, index) => ({
      id: String(index), platform, title: `${q} 第${count}批笔记 ${index}`,
      snippet: "合成小红书笔记", author: "笔记作者", mediaKind: "post",
      url: `https://www.xiaohongshu.com/explore/${index}`,
    }));
    return { platform, items, supportsContentSearch: true };
  }
  if (q === "content-error") throw new Error("模拟内容搜索断网");
  return { platform, items: [], supportsContentSearch: true };
};
sipApi.searchMedia = async (q) => {
  countOnline(q);
  return {
    results: q.toLowerCase().includes("latent")
      ? [
          {
            title: q === "latent-retry" && ++podcastAttempts > 1 ? "重复拉取了成功来源" : "Latent Space Podcast",
            origTitle: "Latent Space",
            author: "swyx",
            intro: "AI Engineering Podcast",
            feedUrl: "https://feeds.megaphone.fm/latentspace",
            source: "podcast",
            isVideo: false,
            hasDeep: false,
            curated: false,
            subscribed: false,
          },
        ]
      : [],
    warning: null,
  };
};
sipApi.searchSocialPeople = async (q, platform = "all", limit = 36) => {
  countOnline(q);
  const low = q.toLowerCase();
  if (low.includes("karpathy")) {
    return {
      results: [
        {
          id: "karpathy",
          platform: "x",
          name: "Andrej Karpathy",
          handle: "@karpathy",
          bio: "Building Eureka Labs, previously OpenAI & Tesla AI.",
          avatar: null,
          followers: "1.1M",
          inputUrl: "https://x.com/karpathy",
          category: "AI",
          curated: true,
          subscribed: false,
        },
      ],
      curatedOnly: false,
      xLiveAvailable: true,
    };
  }
  if (q.includes("雷军")) {
    const base: SocialSearchPerson[] = [
      {
        id: "wb-1749127163",
        platform: "weibo",
        name: "雷军",
        handle: "uid:1749127163",
        bio: "小米创办人，董事长兼CEO",
        avatar: null,
        followers: "2500.0万 关注",
        inputUrl: "https://weibo.com/u/1749127163",
        category: "微博认证",
        curated: false,
        subscribed: false,
      },
      {
        id: "x-leijun",
        platform: "x",
        name: "Lei Jun",
        handle: "@leijun",
        bio: "Founder & CEO of Xiaomi",
        avatar: null,
        followers: "120.0万 关注",
        inputUrl: "https://x.com/leijun",
        category: "X 认证",
        curated: false,
        subscribed: false,
      },
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `wb-extra-${i + 1}`,
        platform: "weibo",
        name: `雷军科技观察 ${i + 1}`,
        handle: `uid:9000${i + 1}`,
        bio: "科技与智能汽车动态",
        avatar: null,
        followers: `${80 - i}00 关注`,
        inputUrl: `https://weibo.com/u/9000${i + 1}`,
        category: "微博搜索",
        curated: false,
        subscribed: false,
      })),
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `x-extra-${i + 1}`,
        platform: "x",
        name: `雷军语录精选 ${i + 1}`,
        handle: `@leijun_note_${i + 1}`,
        bio: "每日语录整理",
        avatar: null,
        followers: `${40 + i} 关注`,
        inputUrl: `https://x.com/leijun_note_${i + 1}`,
        category: "搬运/粉丝",
        curated: false,
        subscribed: false,
      })),
    ];
    const extra: SocialSearchPerson[] =
      limit >= 50
        ? [
            {
              id: "jike-leijun-deep",
              platform: "jike",
              name: "雷军深度动态追踪",
              handle: "jike:leijun_deep",
              bio: "深层搜索追加的即刻号",
              avatar: null,
              followers: "3200 关注",
              inputUrl: "https://web.okjike.com/u/leijun_deep",
              category: "即刻用户",
              curated: false,
              subscribed: false,
            },
          ]
        : [];
    const pool = [...base, ...extra];
    const filtered =
      platform && platform !== "all"
        ? pool.filter((p) => p.platform === platform)
        : pool;
    return {
      results: filtered.slice(0, limit),
      total: filtered.length,
      curatedOnly: false,
      xLiveAvailable: true,
      weiboLiveAvailable: true,
    };
  }
  return {
    results: [],
    curatedOnly: false,
    xLiveAvailable: true,
  };
};
sipApi.previewSocial = async (input) => ({
  feedUrl: input,
  title: "Andrej Karpathy",
  platform: "x",
  handle: "@karpathy",
  avatar: null,
  siteUrl: input,
  articles: [],
});
sipApi.subscribeSocial = async (input, title, group) => {
  const feed: PersonalFeed = {
    id: `soc-${personalList.length + 1}`,
    title: title || "Andrej Karpathy",
    url: input,
    groupName: group || "",
    updatedAt: 2,
    unreadCount: 5,
    feedKind: "social",
    platform: "x",
    handle: "@karpathy",
  };
  personalList = [...personalList, feed];
  return { feed, count: 5, personalFeeds: personalList };
};
const mockHighlights = Array.from({ length: 55 }, (_, i) => ({
  id: i === 50 ? "hl-deep-50" : `hl-mock-${i}`,
  sourceKind: "book" as const,
  sourceId: "book-1",
  sourceTitle: i === 50 ? "纳瓦尔宝典" : `读书笔记 ${i}`,
  sourceAuthor: i === 50 ? "Naval" : "作者",
  sourceUrl: "",
  quoteOrig: i === 50 ? "注意力是你唯一真正拥有的稀缺货币。" : `普通划线句子编号 ${i}`,
  quoteZh: "",
  note: "",
  timeLabel: "第 3 章",
  timestampSec: null,
  createdAt: 1_700_000_000_000 - i * 1000,
  color: "amber",
  tags: [],
  anchorJson: "{}",
  positionOrder: i,
  externalId: "",
}));

sipApi.listHighlights = async () => ({ highlights: mockHighlights });

sipApi.hybridSearchKnowledge = async ({ query }) => ({
  hits: query === "推荐调用数"
    ? [{
        kind: "article", id: "ted-probe", title: `演讲推荐 ${tedRequests} 次`,
        subtitle: "仅用于离线测试。", snippet: "", url: "", sourceKind: "personal",
        score: 1, matchedTerms: [query],
      }]
    : query === "检索调用数"
    ? [{
        kind: "article", id: "probe", title: `在线检索 ${onlineCalls} 次`,
        subtitle: `书目读取 ${catalogLoads} 次`, snippet: "仅用于离线测试。", url: "", sourceKind: "personal",
        score: 1, matchedTerms: [query],
      }]
    : query.includes("信息源")
    ? [
        {
          kind: "article",
          id: "art-1",
          title: "AI 信息源怎么只留高信噪比",
          subtitle: "向阳乔木",
          snippet: "目录与订阅分离示例文章。",
          url: "https://example.org/1",
          sourceKind: "qiaomu",
          score: 1,
          matchedTerms: [query],
        },
      ]
    : query.includes("稀缺货币")
      ? [
          {
            kind: "article",
            id: "art-1",
            title: "AI 信息源怎么只留高信噪比",
            subtitle: "向阳乔木",
            snippet: "第一条结果用于验证方向键越过首项选中第二项金句。",
            url: "https://example.org/1",
            sourceKind: "qiaomu",
            score: 1.2,
            matchedTerms: [query],
          },
          {
            kind: "highlight",
            id: "hl-deep-50",
            title: "纳瓦尔宝典",
            subtitle: "book · Naval",
            snippet: "注意力是你唯一真正拥有的稀缺货币。",
            url: "",
            sourceKind: "book",
            score: 1.0,
            matchedTerms: [query],
          },
        ]
      : [],
  total: 0,
});
sipApi.getReadwiseLeaderboard = async () => ({
  items: [
    {
      id: "readwise:threads:sahilbloom",
      platform: "x",
      name: "Sahil Bloom",
      handle: "@sahilbloom",
      bio: "Curiosity Chronicle 主理人，商业洞察与心智模型。",
      avatar: null,
      followers: "2.3万 次 Readwise 收藏",
      inputUrl: "https://x.com/sahilbloom",
      category: "Readwise #1 · 长推榜",
      curated: true,
      subscribed: false,
    },
  ],
  total: 1,
  catalogTotal: 38,
  mode: "threads",
  sourceUrl: "https://readwise.io/twitter_leaderboard?threads",
});
let savedSipCfg = { onboardingCompleted: true, themeId: "frost-amber", colorMode: "light" };
sipApi.getSettings = async () =>
  ({ providers: [], subcast: {}, sip: savedSipCfg } as unknown as UnifiedSettings);
sipApi.saveSettings = async (patch) => {
  savedSipCfg = { ...savedSipCfg, ...(patch.sip ?? {}) };
  return { providers: [], subcast: {}, sip: savedSipCfg } as unknown as UnifiedSettings;
};

sipApi.updateQiaomuSource = async (p) => {
  qiaomuList = qiaomuList.map((s) => {
    if (s.id !== p.id) return s;
    const orig = s.originalName || s.name;
    const nextName =
      p.name !== undefined ? (p.name.trim() ? p.name.trim() : orig) : s.name;
    const nextGroup = p.group !== undefined ? p.group.trim() : (s.groupName || "");
    if (nextGroup && !folders.includes(nextGroup)) folders = [...folders, nextGroup];
    return {
      ...s,
      name: nextName,
      customName: nextName === orig ? "" : nextName,
      groupName: nextGroup,
      subscribed: p.subscribed !== undefined ? p.subscribed : s.subscribed,
    };
  });
  return { qiaomuSources: qiaomuList, folders };
};

sipApi.batchUpdateQiaomuSources = async (p) => {
  const idSet = new Set(p.ids);
  qiaomuList = qiaomuList.map((s) => {
    if (!idSet.has(s.id)) return s;
    const nextGroup = p.group !== undefined ? p.group.trim() : (s.groupName || "");
    if (nextGroup && !folders.includes(nextGroup)) folders = [...folders, nextGroup];
    return {
      ...s,
      groupName: nextGroup,
      subscribed: p.subscribed !== undefined ? p.subscribed : s.subscribed,
    };
  });
  return { qiaomuSources: qiaomuList, folders };
};

sipApi.updatePersonalFeed = async (id, title, group) => {
  const cleanGroup = group.trim();
  if (cleanGroup && !folders.includes(cleanGroup)) folders = [...folders, cleanGroup];
  personalList = personalList.map((f) =>
    f.id === id ? { ...f, title: title.trim() || f.title, groupName: cleanGroup } : f
  );
  return { personalFeeds: personalList, folders };
};

let failFirstRssDelete = true;
sipApi.batchUpdatePersonalFeeds = async (p) => {
  if (p.delete && p.ids.includes("rss-simon") && failFirstRssDelete) {
    failFirstRssDelete = false;
    throw new Error("模拟退订失败");
  }
  if (p.group === "模拟移组失败") throw new Error("写入失败");
  const idSet = new Set(p.ids);
  if (p.delete) {
    personalList = personalList.filter((f) => !idSet.has(f.id));
  } else if (p.group !== undefined) {
    const cleanGroup = p.group.trim();
    if (cleanGroup && !folders.includes(cleanGroup)) folders = [...folders, cleanGroup];
    personalList = personalList.map((f) =>
      idSet.has(f.id) ? { ...f, groupName: cleanGroup } : f
    );
  }
  return { personalFeeds: personalList, folders };
};

sipApi.restorePersonalFeeds = async (feeds) => {
  const existingIds = new Set(personalList.map((f) => f.id));
  const toAdd = feeds.filter((f) => !existingIds.has(f.id));
  for (const f of feeds) {
    const g = (f.groupName || "").trim();
    if (g && !folders.includes(g)) folders = [...folders, g];
  }
  personalList = [...personalList, ...toAdd];
  return { restored: feeds.length, personalFeeds: personalList, folders };
};

sipApi.batchMarkSourcesRead = async (sourceIds) => {
  const idSet = new Set(sourceIds);
  let total = 0;
  personalList = personalList.map((f) => {
    if (!idSet.has(f.id)) return f;
    total += Math.max(0, f.unreadCount || 0);
    return { ...f, unreadCount: 0 };
  });
  return { count: total, personalFeeds: personalList, obsidianSources: [] };
};

sipApi.updateMediaShowMeta = async (p) => {
  if (p.title !== undefined) {
    shows = shows.map((s) => (s.id === p.id ? { ...s, title: p.title!.trim() || s.title } : s));
  }
  if (p.group !== undefined) {
    const clean = p.group.trim();
    if (clean) {
      showGroups = { ...showGroups, [p.id]: clean };
      if (!folders.includes(clean)) folders = [...folders, clean];
    } else {
      const next = { ...showGroups };
      delete next[p.id];
      showGroups = next;
    }
  }
  return { shows, showGroups, folders };
};

mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 1180, height: 820 }} titleBar={{ style: "hidden", height: 36 }}>
    <SipShell />
  </Window>
));
