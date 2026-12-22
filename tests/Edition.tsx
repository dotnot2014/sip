/**
 * [INPUT]: 测试宿主控制写入失败与精编回包的顺序。Walk 挂载隔离的 SipShell。测试存储指定原生请求的延迟与失败。
 * [OUTPUT]: 测试存储记录反馈次数与载荷。可延迟写入并拒绝首次反馈。模拟登录过期、精编断线、换篇期间补译与首批缺句。固定两期简报、聚合消息与三篇中文长文。模拟旧版重复标题和往期翻页。
 * [POS]: Edition.test 从随机漫步进入今日细品。所有简报读写都止于此文件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "./Walk";
import { host, Storage } from "nsh";
import { sipApi } from "../src/api/client";
import type { DailyBriefingPayload, RssArticle } from "../src/types";

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
// 由用例逐次放行响应，避免高负载下错过乐观更新的短暂状态。
function releaseOn(event: string) {
  return new Promise<void>(resolve => {
    const unsubscribe = host.on(event, () => { unsubscribe(); resolve(); });
  });
}
const today = "2026-12-20", yesterday = "2026-12-19";
const topics = [
  ["城市里的河流，为什么需要留下一点野性", "自然笔记", "从一段拆掉护栏的岸线出发，看看水草、候鸟和居民怎样重新分享同一片湿地。", "护岸工程、洪水和生物多样性，常常在同一条河流上相遇。"],
  ["用一年的时间，记录一棵树的声音", "耳朵旅行", "一台录音机，四季风雨，耳边的世界远比想象中热闹。", "从植物的声音了解季节交替。"],
  ["候车室里的五分钟，能读完什么？", "页边书房", "小开本的兴起，改变了通勤者的阅读习惯。", "把通勤时间还给短篇小说。"],
];
function edition(date: string): DailyBriefingPayload {
  const past = date !== today;
  return {
    date, weekday: past ? "周六" : "周日", issueNumber: past ? 27 : 28,
    headline: past ? "走进冬日的山林" : "多源通讯交叉聚焦：深度精读、深度精读、深度精读",
    subhead: past ? "跟随林场的巡护员，听一听雪落在树枝上的声音。" : "交叉汇总 21 份精选通讯与高信源，筛出 3 篇深度长文与 10 条核心动态。",
    scannedCount: 105, newsletterCount: 21, generatedByAi: past, profileSummary: "",
    availableDates: [yesterday,today],
    deepReads: topics.map(([title,sourceName,hook,why], i) => ({
      id: (past ? "old" : "today") + i, title, sourceId:"f"+i, sourceName, tag:"深度精读",
      slotNote: ["今日头条","核心深度","跨界惊喜"][i], minutes:[7,5,4][i],hook,why,
      isRead:i===1,publishedTs:1,
    })),
    briefs: ["城市湿地观鸟地图上线","社区图书馆推出夜间开放计划","山间巡护日记","海滨老站改成公共书房","冬至的声音",
      "河岸边的新步道","街角的音乐会","骑车到海边","杂志的第二次生命","自然教育展本周开放"].map((headline,i) => ({
      id:date+"-b"+i, articleIds:[date+"-b"+i,date+"-c"+i], group:i%2?"阅读":"自然",headline,
      summary:topics[i%3][2],sources:["街巷","自然笔记"],mergedCount:2,isRead:false,publishedTs:1,
    })),
  };
}
let filled = false;
let swapped = false;
sipApi.getDailyBriefing=async (params) => {
  if (await Storage.getItem("issue.error")) throw new Error("离线");
  const issue = edition(params?.date || today);
  const mode = await Storage.getItem("issue.translation");
  if (mode && issue.date === today) {
    issue.generatedByAi = mode !== "auth" && mode !== "offline";
    if (params?.useAi && mode === "offline") throw new Error("精编连接中断");
    issue.briefs[0].headline = "Top papers of the week";
    issue.briefs[0].summary = "A smarter way to work.";
    issue.missingTranslations = 2;
    if (params?.useAi && mode === "auth") {
      await pause(420);
      issue.aiError = "AI 精编暂不可用：ChatGPT 登录已过期（invalid_grant），请前往设置重新登录";
    }
    if (!params?.deferTranslation) {
      const beforeSwap = mode === "swap" && !swapped;
      if (mode === "swap" && swapped) {
        issue.deepReads[0] = { ...issue.deepReads[0], id:"replacement", title:"一座桥的诞生" };
      }
      await pause(beforeSwap ? 1300 : 200);
      if (mode === "retry" && !filled) {filled = true; return issue;}
      issue.briefs[0].headlineOrig = issue.briefs[0].headline;
      issue.briefs[0].headline = "本周论文精选";
      issue.briefs[0].summary = "高效工作的新方法。";
      issue.missingTranslations = 0;
    }
    return issue;
  }
  const cold=await Storage.getItem("issue.cold");
  if (cold && !params?.useAi) return {...issue,deepReads:[],briefs:[]};
  if (cold && params?.useAi) {
    await pause(290);
    if(cold==="empty")return {...issue,deepReads:[],briefs:[]};
  }
  if (params?.useAi && await Storage.getItem("issue.late")) {
    await releaseOn("edition.late");
    await Storage.setItem("issue.lateDone", "yes");
    issue.generatedByAi=true;
    issue.headline="过期精编";
  }
  return issue;
};
sipApi.replaceBriefingDeepItem=async (id, _exclude, date) => {
  if (!id.startsWith("today") || date !== today) throw new Error("期次错误");
  await pause(420);
  const issue=edition(today);
  issue.deepReads[0]={ ...issue.deepReads[0],id:"replacement",title:"一座桥的诞生" };
  if (await Storage.getItem("issue.translation") === "swap") {
    swapped = true;
    issue.deepReads[0].title = "Building a Bridge";
    issue.missingTranslations = 1;
  }
  return issue;
};
sipApi.markBriefingItemsRead=async (ids,read=true)=>{
  if (await Storage.getItem("issue.reject")) {
    await releaseOn(ids.length > 1 ? "edition.rejectAll" : "edition.rejectOne");
    throw new Error("写入不可用");
  }
  await pause(120);
  return {ok:true,count:ids.length,read};
};
sipApi.getArticle=async (id)=>{
  if (await Storage.getItem("issue.article-error")) throw new Error("正文暂时不可用");
  const item=edition(today).deepReads.find(entry=>entry.id===id);
  return {article:{id,origin:"personal",sourceName:"自然笔记",sourceId:"source",isRead:true,
    link:"",publishedTs:1,title:item?.title || "河岸边的故事",summary:item?.hook || "",
    contentHtml:"<p>落日穿过一丛芦苇，在水面上留下一条细长的光带。</p>",
    isBookmarked:false,hasRewrite:false,hasTranslation:false} as RssArticle};
};
let events = 0;
sipApi.recordBehaviorEvent = async payload => {
  const count = ++events;
  await Storage.setItem("issue.event." + count, JSON.stringify(payload));
  const mode = await Storage.getItem("issue.feedback");
  if (mode === "slow" || mode === "retry") await pause(650);
  return { ok: mode !== "reject" && !(mode === "retry" && count === 1) };
};
