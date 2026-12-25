/**
 * [INPUT]: createWalk 提供可复现抽样。Walk.tsx 的合成窗口与 NSH 测试引擎。
 * [OUTPUT]: 验证迟到的文章不会进入回看历史。验证偏好权重、未读筛选和历史去重。验证词卡暂停、原声和关闭后续播。验证字标独立于内容语言、生词点查、点击遮罩关闭、工具位置、字幕翻译选词、换书、译文补全、快速切换、回看与前进历史、左右箭头与 J/K/空格键盘切换、弹层拦截、金句和阅读返回。
 * [POS]: 在隔离的测试资料中执行，无需登录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { open, test, expect } from "nsh/test";
import { createWalk } from "../src/store/walk";
import { unifiedSettings } from "../src/store/appStore";
import { sipApi } from "../src/api/client";
import type { MediaEpisode, RecommendedItem, RssArticle, UnifiedSettings } from "../src/types";

test("四类漫步、切换中迟到的文章、回看和阅读返回", async () => {
  using app = await open("./Walk.tsx", {
    platform: "macos", locale: "en-US", storage: { "walk.delayedArticle": "hold" },
  });
  await app.waitFor("id:walk-view");
  await app.press("id:walk-quote");
  await app.waitFor("id:quote-copy-0");
  await app.press("id:quote-copy-0");
  const quote = app.clipboard();
  const a = "目标是关于你想要达到的结果，而体系是涉及导致这些结果的过程。";
  const b = "夏天的飞鸟，飞到我的窗前。";
  expect(quote === a || quote === b).toBe(true);
  for (let i = 0; i < 4; i++) {
    await app.press("id:walk-next");
    await app.wait(120);
    await app.press("id:quote-copy-0");
    expect(app.clipboard()).toBe(i % 2 ? quote : quote === a ? b : a);
  }
  await app.press("id:quote-poster-0");
  await app.waitFor("id:poster-image",{timeout:10000});
  await app.waitFor("text:PNG  ·  1080 × 1440");
  await app.press("id:poster-ink");
  await app.press("id:poster-logo");
  await app.press("id:art-ratio-1:1");
  await app.waitFor("text:PNG  ·  1080 × 1080",{timeout:10000});
  await app.press("id:poster-copy");
  await app.waitFor("text:已复制");
  await app.press("id:poster-close");
  await app.press("id:walk-article");
  await app.waitUntil(() => app.storage()["walk.delayedArticle"] === "pending");
  await app.press("id:walk-word");
  await app.waitFor("id:walk-reveal");
  await app.waitUntil(() => app.storage()["walk.delayedArticle"] === "returned");
  expect(app.shows("text:机缘巧合")).toBe(false);
  await app.press("id:walk-headword");
  await app.waitFor("id:word-card");
  await app.waitFor("text:已收藏");
  expect(app.shows("text:意外的发现")).toBe(true);
  await app.waitFor("id:word-speak");
  await app.press("id:word-card",{position:{x:12,y:12}});
  expect(app.shows("id:word-card")).toBe(true);
  await app.press("id:word-dismiss",{position:{x:40,y:100}});
  await app.wait(300);
  expect(app.shows("id:word-card")).toBe(false);
  expect(app.shows("id:lookup-sentence")).toBe(true);
  expect(app.shows("text:机缘巧合")).toBe(false);
  await app.press("id:walk-reveal");
  await app.waitFor("text:机缘巧合");
  await app.press("id:walk-prev");
  await app.waitFor("id:quote-copy-0");
  await app.press("id:walk-article");
  await app.waitFor("text:Read Article");
  await app.waitFor("text:一座老房子。");
  await app.press("id:walk-original");
  expect(app.shows("id:brand-en")).toBe(true);
  await app.waitFor("text:Remembering the old house");
  await app.waitFor("text:An old house.");
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-reading");
  await app.press("id:settings-tab-export");
  await app.press("id:tool-lookup-off");
  await app.press("id:tool-poster-off");
  await app.press("id:tool-translate-off");
  await app.press("text:Random Walk");
  await app.waitFor("id:walk-open");
  expect(app.shows("id:walk-lookup")).toBe(false);
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-reading");
  await app.press("id:settings-tab-export");
  await app.press("id:tool-lookup-more");
  await app.press("text:Random Walk");
  await app.waitFor("id:walk-lookup");
  await app.press("id:walk-lookup");
  await app.press("id:term-house");
  await app.waitFor("text:房屋");
  await app.press("id:word-save");
  await app.waitFor("text:已收藏");
  await app.press("id:word-close");
  await app.press("id:walk-both");
  await app.waitFor("text:An old house.");
  await app.waitFor("text:为什么我们总能记得旧家的平面图？");
  await app.press("id:walk-open");
  await app.waitFor("id:walk-return");
  await app.press("id:walk-return");
  await app.waitFor("text:Read Article");
  await app.press("id:walk-podcast");
  await app.waitFor("text:Open Episode");
  await app.waitFor("text:城市里的鸟");
  await app.waitFor("text:Birds in the city");
  await app.waitFor("text:Retry Translation");
  await app.press("id:walk-translate");
  await app.waitFor("text:沿着同一段河道，跟录音师听听天亮前的半小时。");
  await app.press("id:walk-open");
  await app.waitFor("id:walk-return");
  await app.press("text:Transcript");
  await app.waitFor("id:subtitle-line-0");
  await app.waitFor("id:subtitle-words-0");
  await app.press("id:subtitle-line-0");
  await app.press("id:subtitle-0-more");
  await app.waitFor("id:subtitle-0-lookup");
  expect(app.shows("id:subtitle-0-poster")).toBe(false);
  expect(app.shows("id:subtitle-0-translate")).toBe(false);
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-reading");
  await app.press("id:settings-tab-export");
  await app.press("id:tool-poster-more");
  await app.press("id:tool-translate-bar");
  await app.press("text:Random Walk");
  await app.press("id:walk-open");
  await app.press("text:Transcript");
  await app.waitFor("id:subtitle-line-0");
  await app.press("id:subtitle-line-0");
  await app.press("id:subtitle-0-more");
  await app.waitFor("id:subtitle-0-poster");
  await app.press("id:subtitle-0-translate");
  await app.waitFor("id:selection-translation");
  await app.waitFor("text:听听河流。");
  await app.press("id:translation-vocab");
  await app.waitFor("id:word-clip");
  expect(app.audio().filter(c=>c.src.includes("episode.mp3")).pop()?.command).toBe("pause");
  await app.press("id:word-clip");
  await app.waitUntil(()=>app.audio().some(c=>c.command==="resume"&&c.src.endsWith("test-clip.wav")));
  await app.press("id:term-river");
  await app.waitFor("text:河流");
  await app.press("id:word-save");
  await app.waitFor("text:已收藏");
  await app.press("id:word-close");
  await app.waitUntil(()=>app.audio().filter(c=>c.src.includes("episode.mp3")).pop()?.command==="resume");
  await app.keyboard.press("escape");
  await app.waitFor("text:Open Episode");
  await app.press("id:walk-zh");
  expect(app.shows("id:brand-en")).toBe(true);
  expect(app.shows("id:brand-zh")).toBe(false);
});

test("漫步键盘回看、前进和海报弹层拦截", async () => {
  using app = await open("./Walk.tsx", { platform: "macos", locale: "en-US" });
  await app.waitFor("id:walk-view");
  await app.press("id:walk-quote");
  await app.waitFor("id:quote-copy-0");
  const names = ["热门划线", "推荐文章", "播客单集", "收藏生词"];
  const read = () => app.texts().find((t) => names.some((s) => t.startsWith(s)));
  const previous = read();
  await app.press("id:walk-all");
  await app.waitUntil(() => Boolean(read()) && read() !== previous);
  const first = read();
  expect(!!first).toBe(true);
  await app.keyboard.press("space");
  await app.waitUntil(() => Boolean(read()) && read() !== first);
  const second = read();
  expect(!!second && first !== second).toBe(true);
  await app.keyboard.press("left");
  await app.waitFor("text:Next");
  expect(read()).toBe(first);
  await app.keyboard.press("right");
  await app.waitFor("text:Shuffle");
  expect(read()).toBe(second);
  await app.keyboard.press("k");
  await app.waitFor("text:Next");
  expect(read()).toBe(first);
  await app.keyboard.press("j");
  await app.waitFor("text:Shuffle");
  expect(read()).toBe(second);
  await app.keyboard.press("j");
  await app.waitUntil(() => Boolean(read()) && read() !== second);
  const third = read();
  expect(!!third && third !== second).toBe(true);
  await app.press("id:walk-quote");
  await app.waitFor("id:quote-copy-0");
  await app.press("id:quote-copy-0");
  const lockedQuote = app.clipboard();
  await app.press("id:quote-poster-0");
  await app.waitFor("id:poster-image", { timeout: 10000 });
  await app.keyboard.press("left");
  await app.keyboard.press("right");
  await app.keyboard.press("k");
  await app.keyboard.press("j");
  await app.keyboard.press("space");
  await app.wait(200);
  await app.press("id:poster-close");
  await app.waitFor("id:quote-copy-0");
  await app.press("id:quote-copy-0");
  expect(app.clipboard()).toBe(lockedQuote);
});

test("播客暂停稳定生效：按钮、空格、K 键与跳句后立即暂停不回弹", async () => {
  using app = await open("./Walk.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1380, 860);
  await app.waitFor("id:walk-podcast");
  await app.press("id:walk-podcast");
  await app.waitFor("id:walk-open");
  await app.press("id:walk-open");
  await app.waitFor("id:media-play-toggle");

  const lastAudioCmd = () => app.audio().filter((c) => c.src.includes("episode.mp3")).pop()?.command;

  // 1. 按钮播放 → 按钮暂停，暂停后保持稳定不回弹
  await app.press("id:media-play-toggle");
  await app.waitUntil(() => lastAudioCmd() === "resume");
  await app.press("id:media-play-toggle");
  await app.waitUntil(() => lastAudioCmd() === "pause");
  await app.wait(400);
  expect(lastAudioCmd()).toBe("pause");

  // 2. 跳句后立即暂停，不能被异步 play() 回调重新拉起
  await app.press("text:字幕");
  await app.waitFor("id:subtitle-line-0");
  await app.press("id:subtitle-line-0");
  await app.press("id:media-play-toggle");
  await app.waitUntil(() => lastAudioCmd() === "pause");
  await app.wait(400);
  expect(lastAudioCmd()).toBe("pause");

  // 3. 空格与 K 键切换播放与暂停
  await app.keyboard.press("space");
  await app.waitUntil(() => lastAudioCmd() === "resume");
  await app.keyboard.press("k");
  await app.waitUntil(() => lastAudioCmd() === "pause");
  await app.wait(400);
  expect(lastAudioCmd()).toBe("pause");
});

test("文章和播客先过滤已读，再按偏好随机抽取，近期出现的条目不抢占新内容", async () => {
  const original = unifiedSettings();
  const { getRecommendFeed, listArticles, listEpisodes } = sipApi;
  const remember = (aiMemoryMarkdown: string) => unifiedSettings.set({ sip: { aiMemoryMarkdown } } as UnifiedSettings);
  const titles = ["optics", "forest", "casino"];
  const articles = titles.map(title => ({ id: title, title, kind: "article", progress: 0 } as RecommendedItem));
  const episodes = titles.map(title => ({
    id: title, title, audioUrl: "test", notes: "sample", duration: 100, progress: 0,
  } as MediaEpisode));
  try {
    sipApi.getRecommendFeed = async () => ({
      items: [{ ...articles[0], id: "read", progress: 1 }, { ...articles[0], id: "external", isExternal: true }, ...articles],
      coldStart: false, signalCount: 0, topTopics: [], computedMs: 0,
    });
    let onlyUnplayed = false;
    sipApi.listEpisodes = async (...args) => {
      onlyUnplayed = args[6]?.playbackFilter === "unread";
      return {
        episodes: [{ ...episodes[0], id: "done", watchedOverride: "done" },
          { ...episodes[0], id: "played", progress: 99 }, ...episodes],
        hasMore: false,
      };
    };
    // 等距离抽样覆盖整段概率，确保非偏好候选仍有机会。
    for (const kind of ["article", "podcast"] as const) {
      const distribution = async (n: number) => {
        const counts = new Map<string, number>();
        for (let i = 0; i < n; i++) {
          const visit = createWalk(undefined, () => (i + 0.5) / n);
          await visit.next(kind);
          const id = visit.current()!.id;
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        return titles.map(title => counts.get(kind + ":" + title));
      };
      remember("# 翻译\noptics\n# 伴读\ncasino");
      expect(await distribution(12)).toEqual([4, 4, 4]);
      remember("# 多看\noptics\n# 不想看\n## 示例\ncasino");
      expect(await distribution(13)).toEqual([8, 4, 1]);
      const visit = createWalk(undefined, () => 0);
      for (const title of titles) {
        await visit.next(kind);
        expect(visit.current()?.id).toBe(kind + ":" + title);
      }
      visit.previous();
      expect(visit.current()?.id).toBe(kind + ":forest");
      await visit.next();
      expect(visit.current()?.id).toBe(kind + ":casino");
    }
    expect(onlyUnplayed).toBe(true);
    articles.length = 0;
    let onlyUnread = false;
    sipApi.listArticles = async opts => {
      onlyUnread = !!opts.onlyUnread;
      return { articles: [{ id: "old", title: "optics", isRead: true }, { id: "new", title: "casino", isRead: false }] as RssArticle[] };
    };
    const fallback = createWalk(undefined, () => 0);
    await fallback.next("article");
    expect(onlyUnread).toBe(true);
    expect(fallback.current()?.id).toBe("article:new");
  } finally {
    Object.assign(sipApi, { getRecommendFeed, listArticles, listEpisodes });
    unifiedSettings.set(original);
  }
});
