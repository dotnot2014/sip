/**
 * [INPUT]: voiceFixture 模拟听写。Storage 提供长精读、长导读、上下分栏、换位和自选标签。 SipShell 与合成的节目、字幕、精读文章。
 * [OUTPUT]: 模拟导入字幕并可恢复。Storage 记录实际写入的可选标签。内存设置支持跨工作区回读。校验双语预览请求与首选字幕内容。延迟首次字体预览。用内存任务验证画质、字幕与取消。模拟万句双语轨、校订、转写和版本交换。提供独立播放器窗口，用内存保存设置。
 * [POS]: 供 Player 和 VideoDownload 测试验证手势、朗读与下载。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "./voiceFixture";
import { mount, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SipShell } from "../src/components/SipShell";
import { activeChannel, sipSettings } from "../src/store/appStore";
import type { EpisodeDetail, TaskStatus, UnifiedSettings } from "../src/types";

activeChannel.set({mode:"media",label:"全部音视频"});
let settings={sip:{...sipSettings(),autoFetchSubtitles:false,autoTranslateSubtitles:false,autoTranslateTitles:false},
  subcast:{ttsEngine:"system",asrModel:"qwen3-asr",asrEngine:"local"},providers:[],
  localModels:[{name:"Qwen3-ASR 0.6B",id:"qwen3-asr",installed:true},{name:"Cohere Nano",id:"cohere-transcribe-2.0-nano",installed:true}],
  asrPresets:[{id:"demo",name:"测试服务",needsKey:true,hasKey:true}]} as unknown as UnifiedSettings;
const episode={id:"v1",showId:"test",guid:"v1",title:"山间的清晨",showTitle:"自然笔记",videoId:"test",duration:120,progress:0,hasTranscript:true,deep:true};
sipApi.bootstrap=async()=>{
  if (await Storage.getItem("media.below")) settings.sip.mediaLayout="below";
  const tabs=await Storage.getItem("media.tabs");
  if (tabs) settings.subcast.sipMediaTabs=JSON.parse(tabs);
  if (await Storage.getItem("media.left")) settings.subcast.sipMediaPanelLeft=true;
  return {qiaomuSources:[],personalFeeds:[],shows:[],settings};
};
sipApi.getSettings=async()=>settings;
sipApi.saveSettings=async patch=>{
  const tabs = patch.subcast?.sipMediaTabs;
  if (Array.isArray(tabs)) await Storage.setItem("media.tabs", JSON.stringify(tabs));
  return settings={...settings,...patch};
};
sipApi.setEpisodeProgress=async()=>({ok:true});
let stage="";
let download: TaskStatus | null = null;
sipApi.videoDownloadOptions=async()=>({
  qualityCaps:[480,720,1080,2160], hasSubtitles:true, hasTranslation:true, englishOriginal:true,
  missingTranslations:1, captionSamples:[
    {startSec:2.8, original:"How does this work?", translation:"这是怎么做到的？"},
    {startSec:5.6, original:"Just a moment.", translation:null},
    {startSec:9.4, original:"We follow the light.", translation:"我们追着光走。"},
  ]
});
let cachedSans=false;
let rendered: {originalFirst:boolean; bilingual:boolean; original:string} | null = null;
sipApi.downloadCaptionPreview=async ({subtitleFont:font,text,translation,originalFirst,fetch})=>{
  if(!["How does this work?", "Just a moment.", "We follow the light."].includes(text)) throw new Error("预览应读取原文");
  const expected = text === "How does this work?" ? "这是怎么做到的？" : text === "We follow the light." ? "我们追着光走。" : null;
  if (translation && translation !== expected) throw new Error("预览应带上同一句的译文");
  rendered = { originalFirst, bilingual:Boolean(translation), original:text };
  if(font==="sans" && !cachedSans){
    if(!fetch){
      await new Promise<void>(resolve=>setTimeout(resolve,160));
      return {needsDownload:true};
    }
    await new Promise<void>(resolve=>setTimeout(resolve,320));
    cachedSans=true;
  }
  return {
    family:font,dataUrl:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  };
};
sipApi.exportEpisodeMedia=async(id,choices)=>{
  if (choices?.subtitleMode === "burn") {
    const both = choices.subtitleContent === "bilingual";
    if (!rendered || rendered.bilingual !== both || (both && rendered.originalFirst !== choices.originalFirst)) {
      throw new Error("预览和导出顺序不一致");
    }
  }
  const title=[choices?.videoMaxHeight??"auto",choices?.subtitleMode,choices?.subtitleContent,choices?.subtitleFont,choices?.originalFirst ? rendered?.original : null].filter(Boolean).join(" · ");
  download={id:"media-dl:"+id,kind:"media-download",stage:"soundtrack",done:false,message:title,
    progress:0.42,updatedAt:Date.now(),download:{title,startedAt:Date.now(),receivedBytes:42*1024*1024,totalBytes:100*1024*1024,speedBps:3*1024*1024}};
  return {taskId:download.id,started:true};
};
sipApi.cancelMediaDownload=async(id)=>{
  if (download?.id!==id) return {ok:true,cancelled:false};
  download={...download,stage:"stopped",done:true,message:"已取消下载",updatedAt:Date.now()};
  return {ok:true,cancelled:true};
};
sipApi.tasks=async()=>({tasks:download?[download]:!stage?[]:[{id:"transcribe:v1",kind:"transcribe",stage,progress:0.39,
  message:stage==="paused"?"已暂停":stage,done:false,updatedAt:Date.now()}]});
sipApi.startTranscribe=async o=>{
  if(!o.skipShared || o.language!=="zh")throw Error("重转参数不完整");
  stage=o.engine==="demo"?"测试服务识别中":o.model==="cohere-transcribe-2.0-nano"?"cohere":"unknown";
  return {taskId:"transcribe:v1"};
};
sipApi.controlTranscription=async(_,action)=>{
  stage=action==="stop"?"":action==="resume"?"cohere":"paused";
  return sipApi.tasks();
};
sipApi.detectAgents=async()=>({agents:[]});
sipApi.listHighlights=async()=>({highlights:[]});
sipApi.listEpisodes=async()=>({episodes:[episode],hasMore:false});
let previous=false;
let edited="";
let imported:{text:string;start:number;end:number}[]|null=null;
let offset=0;
sipApi.study=(async(id:string,action:string,params:Record<string,unknown>={})=>{
  if(action==="tracks")return {tracks:[{language:"en",auto:false}]};
  const d=await sipApi.getEpisodeDetail(id);
  if(params.revision!==d.study?.revision)throw Error("版本已变化");
  if(action==="track"){
    const segments=Array.from({length:10000},(_,i)=>({start:i*2,end:i*2+1,text:"Listen to the birds. "+i}));
    return {...d,study:{revision:"en"},episode:{...d.episode,duration:20000},transcript:{...d.transcript,segments,language:"en"},
      zh:segments.map((_,i)=>i===9999?"远山鸟鸣":"听鸟鸣 "+i)};
  }
  if(action==="offset")offset=Number(params.offset);
  if(action==="edit")edited=String(params.text);
  return sipApi.getEpisodeDetail(id);
}) as typeof sipApi.study;
sipApi.importTranscript=async(id,text)=>{
  if(id!=="v1"||!text.includes("-->"))throw Error("没有读到带时间轴的字幕");
  imported=text.split(/\n\n+/).map(b=>b.split("\n")).filter(l=>l.length>=3).map((l,i)=>({text:l.slice(2).join(" "),start:i*3,end:i*3+2}));
  return sipApi.getEpisodeDetail(id);
};
sipApi.restoreTranscript=async(id,token)=>{
  if(imported){imported=null;return sipApi.getEpisodeDetail(id);}
  if(id!=="v1"||token!==(previous?"current":"old"))throw Error("无效版本");
  previous=!previous;
  return sipApi.getEpisodeDetail(id);
};
sipApi.getEpisodeDetail=async()=>({episode,study:{revision:"base",offset,chapters:[{start:14,title:"日出"}]},chat:[],isFavorite:false,previousTranscript:previous?"current":"old",
  transcript:imported?{episodeId:"v1",source:"import",language:"zh",segments:imported}:{episodeId:"v1",source:"native",language:"zh",segments:[{text:edited?edited:previous?"上一版的鸟鸣。":"树梢上的鸟儿醒了。",start:0,end:12},{text:"太阳升起来了。",start:14,end:22}]},
  guide:await Storage.getItem("progress.long") ? "## 林间观察\n\n听清风声以后再听鸟鸣，记录远近的变化。\n\n".repeat(72) : null,
  deepArticle:"# 山间的清晨\n走进山谷，最先传来的声音是溪水轻轻拍打石头。空气里有松针和泥土的味道。\n太阳升起，林子里的光线渐渐明亮起来。"+
    (await Storage.getItem("media.long") ? "\n\n朝阳穿过松树的枝叶，溪水在岩石间缓缓流过。林子里很安静，听得见山谷另一边传来的鸟鸣。".repeat(80) : "")
}) as unknown as EpisodeDetail;
sipApi.synthesizeBookTts=async()=>new Promise(()=>{});
sipApi.resolveVideoStream=async()=>new Promise(()=>{});
mount(()=><Window id="main" title="Sip" defaultSize={{width:1380,height:860}} titleBar={{style:"hidden",height:36}}><SipShell/></Window>);
