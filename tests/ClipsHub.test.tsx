/**
 * [INPUT]: appStore 的 openClipsHub、openClipMixedItem、clipExternalLinkToFolder、visibleClipItems、visibleEpisodes、isEffectiveMediaView、lastClipsTab 与 sipApi mock。
 * [OUTPUT]: 验证浏览器直达带图正文。验证「剪藏与导入」默认打开全部混排视图、点击文章/音视频动态切换右栏、音视频页整合链接与本地筛选、后台剪藏刷新与默认落点重置。
 * [POS]: 剪藏与导入三栏聚合工作台的状态与交互回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { sipApi } from "../src/api/client";
import {
  activeChannel,
  articles,
  clipExternalLinkToFolder,
  episodes,
  isEffectiveMediaView,
  lastClipsTab,
  linkPlatformFilter,
  obsidianSources,
  openClipMixedItem,
  openClipsHub,
  selectChannel,
  visibleClipItems,
  visibleEpisodes,
} from "../src/store/appStore";
import type { MediaEpisode, ObsidianSource, RssArticle } from "../src/types";

function makeArticle(id: string, sourceId: string, publishedTs: number): RssArticle {
  return {
    id,
    sourceId,
    sourceName: "网页剪藏",
    origin: "obsidian",
    title: `Art ${id}`,
    summary: "",
    link: `https://example.com/${id}`,
    publishedTs,
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
  };
}

function makeEp(id: string, origin: "link" | "local", published: number, platform?: string): MediaEpisode {
  return {
    id,
    showId: "single",
    guid: origin === "local" ? `local:${id}` : `link:${id}`,
    title: `Ep ${id}`,
    origin,
    platform,
    published,
    progress: 0,
    hasTranscript: false,
    deep: false,
  };
}

test("openClipsHub 默认进入全部混排并支持文章/音视频右栏切换与导入筛选", async () => {
  const origListArticles = sipApi.listArticles;
  const origListEpisodes = sipApi.listEpisodes;
  const origGetArticle = sipApi.getArticle;
  const origGetEpisodeDetail = sipApi.getEpisodeDetail;
  const origClipUrl = sipApi.clipUrlToFolder;

  const srcA: ObsidianSource = {
    id: "obs:1",
    name: "本地剪藏",
    folderPath: "/tmp/rockfish/Clippings",
    vaultRoot: "/tmp/rockfish",
    recursive: true,
    writebackMode: "managed_block",
    enabled: true,
    fileCount: 1,
    unreadCount: 1,
    lastScanAt: 0,
    createdAt: 0,
  };
  const srcB: ObsidianSource = {
    id: "obs:2",
    name: "网页剪藏",
    folderPath: "/tmp/Sip Clippings",
    vaultRoot: "/tmp/Sip Clippings",
    recursive: true,
    writebackMode: "managed_block",
    enabled: true,
    fileCount: 1,
    unreadCount: 1,
    lastScanAt: 0,
    createdAt: 0,
  };

  let listArtCalls = 0;
  const artOld = makeArticle("a-old", srcA.id, 1000);
  const artNew = makeArticle("a-new", srcB.id, 3000);
  const epYt = makeEp("yt-1", "link", 2000, "youtube");
  const epLocal = makeEp("loc-1", "local", 4000_000);

  sipApi.listArticles = async () => {
    listArtCalls += 1;
    return { articles: [artNew, artOld], hasMore: false };
  };
  sipApi.listEpisodes = async (_show, _lim, _off, collection, platform) => {
    if (collection === "imported") {
      if (platform === "local") return { episodes: [epLocal], hasMore: false };
      if (platform === "youtube") return { episodes: [epYt], hasMore: false };
      return { episodes: [epLocal, epYt], hasMore: false };
    }
    return { episodes: [], hasMore: false };
  };
  sipApi.getArticle = async (id) => ({
    article: id === artNew.id ? artNew : artOld,
    highlights: [],
  });
  sipApi.getEpisodeDetail = async (id) => ({
    episode: id === epLocal.id ? epLocal : epYt,
    chat: [],
    isFavorite: false,
  });
  sipApi.clipUrlToFolder = async (url) => ({
    ok: true,
    title: "New Clip",
    url,
    engine: "readability",
    filePath: "/tmp/Sip Clippings/New Clip.md",
    folderPath: "/tmp/Sip Clippings",
    imageCount: 0,
    source: srcB,
    sources: [srcA, srcB],
    article: artNew,
  });

  try {
    obsidianSources.set([srcA, srcB]);
    lastClipsTab.set(null);

    await openClipsHub();
    expect(activeChannel().mode).toBe("clips");
    expect(visibleClipItems().map((x) => x.key)).toEqual([
      "ep:loc-1",
      "art:a-new",
      "ep:yt-1",
      "art:a-old",
    ]);

    // Switching selected item toggles right pane without leaving mode: "clips"
    const first = visibleClipItems()[0];
    const second = visibleClipItems()[1];
    await openClipMixedItem(first);
    expect(activeChannel().mode).toBe("clips");
    expect(isEffectiveMediaView()).toBe(true);
    await openClipMixedItem(second);
    expect(activeChannel().mode).toBe("clips");
    expect(isEffectiveMediaView()).toBe(false);

    // Clipping while on mode: "clips" triggers immediate refresh
    const callsBeforeClip = listArtCalls;
    await clipExternalLinkToFolder("https://example.com/fresh");
    await new Promise((r) => setTimeout(r, 20));
    expect(listArtCalls).toBeGreaterThan(callsBeforeClip);

    // Switching to 音视频 tab merges link + local and filters cleanly
    await selectChannel({ mode: "media", collection: "imported", label: "音视频" });
    expect(visibleEpisodes().map((e) => e.id)).toEqual(["loc-1", "yt-1"]);
    linkPlatformFilter.set("local");
    expect(visibleEpisodes().map((e) => e.id)).toEqual(["loc-1"]);
    linkPlatformFilter.set("youtube");
    expect(visibleEpisodes().map((e) => e.id)).toEqual(["yt-1"]);

    // Clipping outside Clips Hub resets lastClipsTab back to 全部
    await selectChannel({ mode: "qiaomu", label: "精选栏目" });
    lastClipsTab.set({ kind: "media" });
    await clipExternalLinkToFolder("https://example.com/another");
    expect(lastClipsTab()).toEqual({ kind: "all" });

    articles.set([]);
    episodes.set([]);
    linkPlatformFilter.set("all");
  } finally {
    sipApi.listArticles = origListArticles;
    sipApi.listEpisodes = origListEpisodes;
    sipApi.getArticle = origGetArticle;
    sipApi.getEpisodeDetail = origGetEpisodeDetail;
    sipApi.clipUrlToFolder = origClipUrl;
  }
});

test("剪藏与导入全部混排列表稳定渲染文章与音视频且零 TypeError 报错", async () => {
  using app = await open("./ClipsHub.tsx", { platform: "macos", locale: "zh-CN" });
  await app.waitFor("id:clips-mixed-list");
  await app.waitFor("text:推出 OpenAI Voyager");
  await app.waitFor("text:导入的 YouTube 视频");
  await app.waitFor("text:本地录音笔记");
  await app.waitFor("text:旧剪藏笔记");
  expect(app.texts().some((t) => t.includes("TypeError") || t.includes("cannot read property"))).toBe(false);

  await app.waitFor("text:The first clipping is ready to read.");

  // 点击音视频行切换右栏，再点回文章行
  await app.press("text:本地录音笔记");
  await app.waitFor("id:media-workspace");
  await app.press("text:推出 OpenAI Voyager");
  await app.waitFor("id:article-workspace");
});

test("浏览器请求打开图后紧跟链接的剪藏时，显示指定正文", async () => {
  using app = await open("./ClipsHub.tsx", {
    platform: "macos", locale: "zh-CN", clock: {}, storage: { openClip: "1" },
  });
  await app.waitFor("id:article-document");
  await app.wait(3200);
  await app.waitFor("text:The requested clipping is ready to read.");
});
