/**
 * [INPUT]: SipShell 与剪藏/导入三栏混排列表的合成数据与一次性浏览器打开请求（含带封面与无封面的音视频以及 Markdown 剪藏文章）。
 * [OUTPUT]: 挂载隔离的「剪藏与导入 › 全部」测试窗口，供 ClipsHub.test.tsx 验证混排渲染不触发 cover 异常且左右栏正常切换。
 * [POS]: 剪藏与导入混排列表的回归测试宿主。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SipShell } from "../src/components/SipShell";
import { activeChannel } from "../src/store/appStore";
import type { MediaEpisode, ObsidianSource, RssArticle, UnifiedSettings } from "../src/types";

const srcA: ObsidianSource = {
  id: "obs:rockfish",
  name: "本地剪藏",
  folderPath: "/demo/rockfish/Clippings",
  vaultRoot: "/demo/rockfish",
  recursive: true,
  writebackMode: "readonly",
  enabled: true,
  fileCount: 1,
  unreadCount: 1,
  lastScanAt: 1,
  createdAt: 1,
};

const srcB: ObsidianSource = {
  id: "obs:sip",
  name: "网页剪藏",
  folderPath: "/demo/Sip Clippings",
  vaultRoot: "/demo/Sip Clippings",
  recursive: true,
  writebackMode: "managed_block",
  enabled: true,
  fileCount: 1,
  unreadCount: 1,
  lastScanAt: 1,
  createdAt: 1,
};

const clipImage = "![cover](assets/" + "a".repeat(140) + ".png)";

const artNew: RssArticle = {
  id: "obsdoc:voyager",
  sourceId: srcB.id,
  sourceName: "网页剪藏",
  origin: "obsidian",
  title: "推出 OpenAI Voyager",
  summary: "芯片设计能力是提升 AI 系统速度的重要杠杆。",
  contentHtml: `${clipImage}${clipImage}\n\nThe first clipping is ready to read.`,
  link: "https://openai.com/zh-Hans-CN/index/voyager/",
  publishedTs: 1797863337,
  isRead: false,
  isBookmarked: false,
  hasRewrite: false,
  hasTranslation: false,
  readingMinutes: 19,
  labels: ["clippings"],
};

const artOld: RssArticle = {
  id: "obsdoc:old",
  sourceId: srcA.id,
  sourceName: "本地剪藏",
  origin: "obsidian",
  title: "旧剪藏笔记",
  summary: "来自 rockfish 目录。",
  contentHtml: `${clipImage}[Read more](https://example.org/)\n\nThe requested clipping is ready to read.`,
  link: "",
  publishedTs: 1797860000,
  isRead: false,
  isBookmarked: false,
  hasRewrite: false,
  hasTranslation: false,
};

const epWithCover: MediaEpisode = {
  id: "ep:yt-cover",
  showId: "single",
  guid: "yt:cover",
  title: "导入的 YouTube 视频",
  origin: "link",
  platform: "youtube",
  videoId: "abc123",
  cover: "https://example.com/thumb.jpg",
  published: 1797862000,
  progress: 0,
  hasTranscript: false,
  deep: false,
};

const epLocalNoCover: MediaEpisode = {
  id: "ep:local-audio",
  showId: "single",
  guid: "local:audio",
  title: "本地录音笔记",
  origin: "local",
  published: 1797861000_000,
  progress: 0,
  hasTranscript: false,
  deep: false,
};

activeChannel.set({ mode: "clips", label: "剪藏与导入" });

sipApi.bootstrap = async () => ({
  qiaomuSources: [],
  personalFeeds: [],
  shows: [],
  folders: [],
  obsidianSources: [srcA, srcB],
  collections: { linkCount: 1, localCount: 1 },
  settings: { providers: [], subcast: {} } as unknown as UnifiedSettings,
});
sipApi.detectAgents = async () => ({ agents: [] });
sipApi.tasks = async () => ({ tasks: [] });
sipApi.listObsidianSources = async () => ({ sources: [srcA, srcB], revision: 1 });
let delivered = false;
sipApi.getObsidianRevision = async () => {
  if (delivered || !await Storage.getItem("openClip")) return { revision: 1 };
  delivered = true;
  const { sourceId, sourceName, title, id } = artOld;
  return { revision: 1, pendingClip: { sourceId, sourceName, title, articleId: id, openInSip: true } };
};
sipApi.listArticles = async () => ({ articles: [artNew, artOld], hasMore: false });
sipApi.listEpisodes = async () => ({ episodes: [epWithCover, epLocalNoCover], hasMore: false });
sipApi.getArticle = async (id) => ({
  article: id === artNew.id ? artNew : artOld,
  highlights: [],
});
sipApi.getEpisodeDetail = async (id) => ({
  episode: id === epWithCover.id ? epWithCover : epLocalNoCover,
  chat: [],
  isFavorite: false,
});

mount(() => (
  <Window id="main" title="Sip" defaultSize={{ width: 1180, height: 800 }} titleBar={{ style: "hidden", height: 36 }}>
    <SipShell />
  </Window>
));
