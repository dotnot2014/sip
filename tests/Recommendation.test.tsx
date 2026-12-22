/**
 * [INPUT]: 合成订阅、缓存正文和手动放行的 sipApi 回执。
 * [OUTPUT]: 验证反馈失败、重复操作、乱序、切栏、续页和打开结果。
 * [POS]: appStore 的确定性并发测试。Edition.test.tsx 验证简报和推荐卡片。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test, expect } from "nsh/test";
import { sipApi } from "../src/api/client";
import {
  activeArticle, activeChannel, articles, feedbackStreamArticle, loadCurrentStream,
  loadOlderArticles, moreArticles, muteSourceForRecommendation, openArticle,
  openRecommendationDetail, selectedArticleId, toastMessage, unifiedSettings,
} from "../src/store/appStore";
import { savePreference } from "../src/store/recommendation";
import { clearPrefetchCache, setPrefetchedArticle } from "../src/utils/articlePrefetch";
import type { EpisodeDetail, RssArticle, UnifiedSettings } from "../src/types";

const article = (id: string, sourceId = "source") => ({
  id, sourceId, sourceName:"测试来源", origin:"personal", title:"河岸 " + id, summary:"候鸟",
  isRead:true, titleZh:"河岸", isBookmarked:false, link:"", rewriteBody:"模拟文章",
} as RssArticle);
const a = article("a"), b = article("b"), c = article("c", "else");
function gate() {
  let release!: (res:{ok:boolean}) => void;
  const promise = new Promise<{ok:boolean}>(resolve => { release = resolve; });
  return { release, promise };
}
type Event = Parameters<typeof sipApi.recordBehaviorEvent>[0];
async function fixture(run: (events:Event[]) => Promise<void>) {
  const { getArticle, listArticles, recordBehaviorEvent, getEpisodeDetail, listEpisodes } = sipApi;
  const events: Event[] = [];
  try {
    activeChannel.set({ mode:"personal", label:"订阅" });
    unifiedSettings.set({ sip:{streamSortMode:"recommended"} } as UnifiedSettings);
    selectedArticleId.set(a.id);
    activeArticle.set(a);
    sipApi.listArticles = async () => ({ articles:[a,b,c], sessionId:"first", hasMore:true });
    sipApi.getArticle = async id => ({article:article(id)});
    sipApi.recordBehaviorEvent = async event => { events.push(event); return {ok:true}; };
    await loadCurrentStream(false, a.id);
    await run(events);
  } finally {
    Object.assign(sipApi, { getArticle, listArticles, recordBehaviorEvent, getEpisodeDetail, listEpisodes });
    clearPrefetchCache();
    unifiedSettings.set(null);
  }
}

test("推荐 · 失败保留原文，重复点击只发一次，重试成功后才切走", () => fixture(async events => {
  const first = gate();
  sipApi.recordBehaviorEvent = async event => {
    events.push(event);
    if (events.length === 1) return first.promise;
    if (events.length === 2) throw new Error("离线");
    return {ok:true};
  };
  const pending = feedbackStreamArticle(a, "not_interested");
  await feedbackStreamArticle(a, "not_interested");
  await feedbackStreamArticle(a, "more_like");
  expect(events.length).toBe(1);
  expect(articles().length).toBe(3);
  first.release({ok:false});
  await pending;
  expect(toastMessage()?.tone).toBe("error");
  await feedbackStreamArticle(a, "not_interested");
  expect(activeArticle()?.id).toBe("a");
  expect(articles().length).toBe(3);
  await feedbackStreamArticle(a, "not_interested");
  expect(events[2].metaText).toBe("河岸 a 候鸟");
  expect(events[2].value).toBe(1);
  expect(articles().map(row=>row.id)).toEqual(["b","c"]);
  expect(selectedArticleId()).toBe("b");
}));

test("推荐 · 两篇乱序完成时保留后来打开的阅读和收藏变化", () => fixture(async () => {
  const first = gate(), second = gate();
  sipApi.recordBehaviorEvent = event => event.itemId === "a" ? first.promise : second.promise;
  const one = feedbackStreamArticle(a, "not_interested");
  const two = feedbackStreamArticle(b, "not_interested");
  await openArticle("c");
  articles.update(rows => rows.map(row=>row.id==="c" ? {...row,isBookmarked:true} : row));
  second.release({ok:true});
  await two;
  first.release({ok:true});
  await one;
  expect(articles().map(row=>row.id)).toEqual(["c"]);
  expect(articles()[0].isBookmarked).toBe(true);
  expect(activeArticle()?.id).toBe("c");
}));

test("推荐 · 迟到的降权不改新列表，即使文章编号相同", () => fixture(async () => {
  const gate1 = gate();
  sipApi.recordBehaviorEvent = () => gate1.promise;
  const saving = muteSourceForRecommendation(a);
  await loadCurrentStream(false, a.id);
  gate1.release({ok:true});
  await saving;
  expect(articles().length).toBe(3);
  const gate2 = gate();
  sipApi.recordBehaviorEvent = () => gate2.promise;
  const hiding = feedbackStreamArticle(a, "not_interested");
  activeChannel.set({mode:"all",label:"全部"});
  gate2.release({ok:true});
  await hiding;
  expect(articles().length).toBe(3);
  expect(selectedArticleId()).toBe("a");
}));

test("推荐 · 降权来源防重且不挪动分页起点，跳过整页同源内容", () => fixture(async events => {
  const waiting = gate();
  sipApi.recordBehaviorEvent = event => { events.push(event); return waiting.promise; };
  await muteSourceForRecommendation({...a,sourceId:""});
  const saving = muteSourceForRecommendation(a);
  await muteSourceForRecommendation(b);
  expect(events.length).toBe(1);
  expect(events[0].value).toBe(2);
  expect(events[0].sourceId).toBe("source");
  waiting.release({ok:true});
  await saving;
  expect(articles().map(row=>row.id)).toEqual(["c"]);
  const offsets: number[] = [];
  sipApi.listArticles = async ({offset, sessionId}) => {
    offsets.push(offset!);
    return { sessionId, articles:offset===3 ? [article("d")] : [article("e","other")], hasMore:offset===3 };
  };
  await loadOlderArticles();
  expect(offsets).toEqual([3,4]);
  expect(articles().map(row=>row.id)).toEqual(["c","e"]);
  expect(moreArticles()).toBe(false);
}));

test("推荐 · 预取正文不能掩盖打开失败，重复编号按种类区分", () => fixture(async events => {
  setPrefetchedArticle(a, []);
  sipApi.getArticle = async () => { throw new Error("无法打开"); };
  expect(await openRecommendationDetail(a.id, "briefing")).toBe(false);
  await Promise.all([savePreference({...a,kind:"book",sourceId:""}, "more_like"),
    savePreference({...a,kind:"media"}, "not_interested")]);
  expect(events.map(event=>event.itemKind)).toEqual(["book","media"]);
  expect(events[0].sourceId).toBe("");
  expect(events[1].metaText).toBe("河岸 a 候鸟");
}));

test("推荐 · 打开文章或单集需等详情成功，切走不算打开", () => fixture(async () => {
  activeChannel.set({mode:"recommend",label:"今日细品"});
  expect(await openRecommendationDetail("b","article")).toBe(true);
  expect(activeArticle()?.id).toBe("b");
  activeChannel.set({mode:"recommend",label:"今日细品"});
  sipApi.listEpisodes = async () => ({episodes:[], hasMore:false});
  sipApi.getEpisodeDetail = async () => { throw new Error("单集已移除"); };
  expect(await openRecommendationDetail("failed","media")).toBe(false);
  activeChannel.set({mode:"recommend",label:"今日细品"});
  sipApi.getEpisodeDetail = async id => ({episode:{id, title:"播客"}, chat:[]} as unknown as EpisodeDetail);
  expect(await openRecommendationDetail("radio","media")).toBe(true);
  activeChannel.set({mode:"recommend",label:"今日细品"});
  const waiting = gate();
  sipApi.getArticle = async id => {
    await waiting.promise;
    return {article:article(id)};
  };
  const pending = openRecommendationDetail("a","article");
  activeChannel.set({mode:"recommend", label:"今日细品"});
  waiting.release({ok:true});
  expect(await pending).toBe(false);
}));

test("推荐 · 更多类似按当前列表防重，刷新后可以重新表达偏好", () => fixture(async events => {
  await feedbackStreamArticle(a, "more_like");
  await feedbackStreamArticle(a, "more_like");
  expect(events.length).toBe(1);
  expect(articles().length).toBe(3);
  expect(events[0].metaText).toBe("河岸 a 候鸟");
  await loadCurrentStream(false, a.id);
  await feedbackStreamArticle(a, "more_like");
  expect(events.length).toBe(2);
}));
