/**
 * [INPUT]: SipShell、无浏览器测试用的原生图片渲染器、模拟的原声、词典、字幕和四类本地内容。按测试存储指定的切栏顺序返回推荐。
 * [OUTPUT]: 提供可复现的漫步窗口，隔离用户书架与学习记录。
 * [POS]: 只供 Walk.test.tsx 和原生验收使用。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Storage } from "nsh";
import { walk } from "../src/store/walk";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SipShell } from "../src/components/SipShell";
import { activeChannel, sipSettings } from "../src/store/appStore";
import { weReadStatus } from "../src/store/bookStore";
import type {
  WeReadStatus,
  UnifiedSettings,
  VocabBookResponse,
  MediaEpisode,
  RecommendedItem,
  RssArticle,
  EpisodeDetail,
} from "../src/types";

activeChannel.set({ mode: "walk", label: "随机漫步" });
let settings = { sip: { ...sipSettings(), mediaLayout: "side" }, subcast: {}, providers: [] } as unknown as UnifiedSettings;
sipApi.getSettings = async () => settings;
sipApi.saveSettings = async (patch) => {
  settings = { ...settings, ...patch, sip: { ...settings.sip, ...(patch.sip ?? {}) } } as UnifiedSettings;
  return settings;
};
sipApi.bootstrap = async () => ({
  qiaomuSources: [],
  personalFeeds: [],
  shows: [
    {
      id: "test-show",
      kind: "podcast",
      title: "声场散步",
      feedUrl: "",
      updatedAt: 0,
      unplayed: 1,
      newCount: 1,
    },
  ],
  settings,
});
sipApi.tasks = async () => ({ tasks: [] });
sipApi.detectAgents = async () => ({ agents: [] });
sipApi.listHighlights = async () => ({ highlights: [] });
weReadStatus.set({
  configured: true,
  books: [{ bookId: "test", title: "掌控习惯", author: "詹姆斯·克利尔" }, { bookId: "other", title: "飞鸟集", author: "泰戈尔" }],
} as WeReadStatus);
sipApi.fetchWeReadPopular = async (bookId) => ({
  bookId,
  totalCount: 1,
  items: [
    {
      bookmarkId: "q",
      markText: bookId === "other" ? "夏天的飞鸟，飞到我的窗前。" : "目标是关于你想要达到的结果，而体系是涉及导致这些结果的过程。",
      totalCount: 18324,
      chapterTitle: "第 1 章　微习惯的惊人力量",
      range: "",
    },
  ],
});
const article = {
  id: "a",
  kind: "article",
  sourceName: "空间笔记",
  title: "Remembering the old house", titleZh: "为什么我们总能记得旧家的平面图？",
  summary: "An old house.",
};
let partial = true;
sipApi.translateWalk = async ({title, summary}) => {
  if (summary === "An old house." && !title) return { summary: "一座老房子。" };
  if (partial && title === "Birds in the city") {
    partial = false;
    return { title: "城市里的鸟" };
  }
  return !title && summary === "Listen to the river." ? { summary: "沿着同一段河道，跟录音师听听天亮前的半小时。" } : {};
};
// 先请求文章，再切到生词。由后一个请求释放前一个，不猜测机器耗时。
let releaseArticle: (() => void) | undefined;
sipApi.getRecommendFeed = async () => {
  if (walk.filter() === "article" && await Storage.getItem("walk.delayedArticle") === "hold") {
    const late = new Promise<void>(resume => { releaseArticle = resume; });
    await Storage.setItem("walk.delayedArticle", "pending");
    await late;
    await Storage.setItem("walk.delayedArticle", "returned");
  }
  return {
    items: [article as RecommendedItem],
    coldStart: false,
    signalCount: 0,
    topTopics: [],
    computedMs: 0,
  };
};
sipApi.getArticle = async () => ({
  article: {
    ...article,
    sourceId: "source",
    origin: "personal",
    link: "",
    publishedTs: 1,
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    contentHtml: "<p>一间老屋的记忆</p>",
  } as RssArticle,
});
const episode = {
  id: "p",
  title: "Birds in the city",
  showTitle: "声场散步",
  audioUrl: "https://example.invalid/episode.mp3",
  duration: 2280,
  notes: "<p>Listen to the river.</p>",
} as MediaEpisode;
sipApi.listEpisodes = async (showId) => ({
  hasMore:false,
  episodes: showId === "test-show" ? [{ ...episode, notes: null }] : [],
});
sipApi.getEpisodeDetail = async () => ({ episode, chat: [], isFavorite: false,
  transcript:{episodeId:"p",source:"native",language:"en",segments:[{text:"Listen to the river.",start:18,end:21}]},
  zh:["听听河流。"] }) as unknown as EpisodeDetail;
sipApi.getVocabBook = async () => {
  if (walk.filter() === "word" && releaseArticle) {
    releaseArticle();
    releaseArticle = undefined;
  }
  return {
    words: [
      {
        id: "w",
        word: "serendipity",
        ipa: "",
        tag: "",
        episodeId: "p",
        episodeTitle: "播客",
        start: 0,
        end: 1,
        added: 1,
        card: { due: 0, stability: 1, difficulty: 1, reps: 0, lapses: 0, state: 0 },
        meaning: "机缘巧合",
        sentence: "Finding this little bookshop was pure serendipity.",
      },
    ],
    due: [],
    stats: { total: 1, dueCount: 0, masteredCount: 0, todayReviewed: 0 },
  } as VocabBookResponse;
};
sipApi.study=(async(id:string,action:string,params:Record<string,unknown>={})=>{
  if(id!=="p"||action!=="clip"||params.start!==18||params.end!==21)throw Error("原声时间错误");
  return {path:"/tmp/test-clip.wav"};
}) as typeof sipApi.study;
sipApi.lookupVocab = async word=>({word,ipa:"",meaning:word==="house"?"房屋":word==="serendipity"?"意外的发现":"河流",tag:"",source:"dict"});
sipApi.addVocabWord = async item=>{
  const book = await sipApi.getVocabBook();
  if (item.word==="house" && (!item.episodeId?.startsWith("article:") || item.episodeTitle!=="Remembering the old house" || !item.sentence?.includes("house"))) throw Error("缺少文章出处");
  if (item.word==="river" && (item.start!==18 || item.end!==21 || item.episodeId!=="p" || item.sentenceZh!=="听听河流。")) throw Error("缺少字幕出处");
  return {...book,words:[...book.words,{...book.words[0],...item}]};
};
mount(() => (
  <Window
    id="main"
    title="Sip"
    defaultSize={{ width: 1160, height: 800 }}
    titleBar={{ style: "hidden", height: 36 }}
  >
    <SipShell renderPoster={sipApi.renderPoster} />
  </Window>
));
