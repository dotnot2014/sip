/**
 * [INPUT]: Storage 保存工具位置、书内浮卡偏好与划线记忆色。文章、书籍与节目提供选文和定位信息。
 * [OUTPUT]: 工具偏好、电子书浮卡偏好、划线记忆色读写与就绪解析、选文快照、金句和生词来源。
 * [POS]: 选文控件共享同一份不可变出处与划线记忆色。异步翻译完成后不再读取当前页面。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {signal,Storage} from "nsh";
import type {BookItem,EpisodeDetail,HighlightItem,RssArticle} from "../types";
import type {sipApi} from "../api/client";
import {formatClock} from "../utils/format";
import {t} from "../utils/i18n";
import {playbackTime} from "./study";
import {notify} from "./appStore";
import {createHighlightAnchor,normalizeText} from "../utils/highlightAnchor";
import {HIGHLIGHT_PALETTE,type HighlightColorDef} from "../utils/textHighlights";

export type Place="bar"|"more"|"off";
export const names={color:"划线",translate:"翻译",analyze:"析句",quote:"收金句",lookup:"查词",note:"记笔记",ask:"问 AI",poster:"海报",read:"朗读",copy:"复制"};
export type Tool=keyof typeof names;
export function toolLabel(id:Tool):string{
  return t(`selection.${id}`);
}
export const tools=Object.keys(names) as Tool[];
const legacy:Partial<Record<Tool,string>>={translate:"reading.selectionTranslation",poster:"reading.selectionPoster",lookup:"reading.wordCards"};
export function defaultPlace(id:Tool):Place{
  return ["color","translate","analyze","quote","copy"].includes(id)?"bar":"more";
}
function preference(id:Tool){
  const key=legacy[id]??"reading.selection."+id;
  const place=signal<Place>(defaultPlace(id));
  let changed=false;
  void Storage.getItem(key).then(v=>{
    if(!changed && (v==="bar"||v==="more"||v==="off"))place.set(v);
  }).catch(()=>{});
  let pending=Promise.resolve();
  function set(next:Place){
    changed=true;
    place.set(next);
    pending=pending.then(async()=>{await Storage.setItem(key,next);}).catch(()=>notify("未能保存工具栏设置","error"));
  }
  return {place,set,enabled:()=>place()!=="off"};
}
export const prefs=Object.fromEntries(tools.map(id=>[id,preference(id)])) as Record<Tool,ReturnType<typeof preference>>;
export const lookupTool=prefs.lookup,translateTool=prefs.translate;
export const configuringTools=signal(false);
export function resetTools(){for(const id of tools)prefs[id].set(defaultPlace(id));}

export type BookPopoverMode = "lookup" | "translate";
export type BookPopoverEngine = "auto" | "ai";
type BookPopoverPreference = { mode: BookPopoverMode; engine: BookPopoverEngine };

const bookPopoverKey = "reading.bookSelectionPopover";
const defaultBookPopover: BookPopoverPreference = { mode: "lookup", engine: "auto" };
const savedBookPopover = signal<BookPopoverPreference>(defaultBookPopover);
const bookPopoverLoaded = signal(false);
let bookPopoverWrite = Promise.resolve();

void Storage.getItem(bookPopoverKey).then(raw => {
  const stored = JSON.parse(raw ?? "null");
  savedBookPopover.set({
    mode: stored?.mode === "translate" ? "translate" : "lookup",
    engine: stored?.engine === "ai" ? "ai" : "auto",
  });
}).catch(() => {}).finally(() => bookPopoverLoaded.set(true));

export const bookPopoverPreference = {
  get: () => savedBookPopover(),
  ready: () => bookPopoverLoaded(),
  set(patch: Partial<BookPopoverPreference>) {
    const { mode, engine } = savedBookPopover();
    const next = { mode: patch.mode ?? mode, engine: patch.engine ?? engine };
    if (next.mode === mode && next.engine === engine) return;
    savedBookPopover.set(next);
    bookPopoverWrite = bookPopoverWrite
      .then(async () => { await Storage.setItem(bookPopoverKey, JSON.stringify(next)); })
      .catch(() => notify(t("bookSelection.preferenceError"), "error"));
  },
};

export type HighlightColorId = HighlightColorDef["id"];
export const HIGHLIGHT_COLOR_KEY = "reading.selection.highlightColor";
const defaultHighlightColor: HighlightColorId = "amber";
const validHighlightColors = new Set<string>(HIGHLIGHT_PALETTE.map((c) => c.id));
export function normalizeHighlightColor(raw: unknown): HighlightColorId {
  return typeof raw === "string" && validHighlightColors.has(raw)
    ? (raw as HighlightColorId)
    : defaultHighlightColor;
}

const savedHighlightColor = signal<HighlightColorId>(defaultHighlightColor);
let highlightColorChanged = false;
let persistedHighlightColor: HighlightColorId | undefined;
let highlightColorWrite = Promise.resolve();

const highlightColorInit = Storage.getItem(HIGHLIGHT_COLOR_KEY)
  .then((raw) => {
    const loaded = normalizeHighlightColor(raw);
    if (!highlightColorChanged) {
      savedHighlightColor.set(loaded);
      persistedHighlightColor = raw === loaded ? loaded : undefined;
    }
  })
  .catch(() => {});

export function highlightColor(): HighlightColorId {
  return savedHighlightColor();
}
export async function resolveHighlightColor(): Promise<HighlightColorId> {
  if (!highlightColorChanged) await highlightColorInit;
  return savedHighlightColor();
}
export function setHighlightColor(next: HighlightColorId) {
  const valid = normalizeHighlightColor(next);
  highlightColorChanged = true;
  savedHighlightColor.set(valid);
  highlightColorWrite = highlightColorWrite.then(async () => {
    if (persistedHighlightColor === valid) return;
    try {
      await Storage.setItem(HIGHLIGHT_COLOR_KEY, valid);
      persistedHighlightColor = valid;
    } catch {
      notify("未能保存划线颜色", "error");
    }
  });
}

export type Quote=Parameters<typeof sipApi.addHighlight>[0];
export type Passage={
  quote:Quote;
  sentence:string;
  contextBefore?:string;
  contextAfter?:string;
  end?:number;
  engine?: "auto" | "bilibili" | "microsoft" | "google" | "google2" | "yandex" | "deepl" | "ai";
  target?:string;
  onSaved?:(saved?: HighlightItem)=>void;
};
function stripHtmlTags(raw:string):string{
  return normalizeText(raw.replace(/<script[\s\S]*?<\/script>/gi," ").replace(/<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," "));
}
export function articlePassage(art:RssArticle,title:string,text:string,sentence:string,start?:number,version="original",docPlainText?:string):Passage{
  const normalized=(docPlainText&&docPlainText.trim())?normalizeText(docPlainText):stripHtmlTags(art.contentHtml||art.summary||"");
  const anchored=createHighlightAnchor(normalized,text,start,{version,title,start});
  const pos=anchored.start>=0?anchored.start:Math.max(0,start??(art.contentHtml||art.summary||"").indexOf(text));
  return {sentence,quote:{sourceKind:art.origin==="obsidian"?"obsidian":"article",
    sourceId:art.id,sourceTitle:art.title||title,sourceAuthor:art.sourceName,sourceUrl:art.link,
    anchorJson:anchored.anchorJson,quoteOrig:text,positionOrder:pos}};
}
export function bookPassage(book:BookItem,sel:{text:string;sentence:string;contextBefore?:string;contextAfter?:string;cfi:string;page:number},chapter:string):Passage{
  const epub=sel.cfi.startsWith("epubcfi(");
  const page=sel.page>0&&!(epub&&chapter)?"第 "+sel.page+(epub?" 节":" 页"):"";
  return {
    sentence:sel.sentence||sel.text,
    contextBefore:sel.contextBefore,
    contextAfter:sel.contextAfter,
    quote:{sourceKind:"book",sourceId:book.id,sourceTitle:book.title,
      sourceAuthor:book.author||"电子书",sourceUrl:`sip://book/${encodeURIComponent(book.id)}?cfi=${encodeURIComponent(sel.cfi)}&page=${sel.page}`,
      quoteOrig:sel.text,timeLabel:[chapter,page].filter(Boolean).join(" · "),positionOrder:sel.page},
  };
}
function episodeSource(d:EpisodeDetail){
  const ep=d.episode;
  return {sourceKind:"media" as const,sourceId:ep.id,sourceTitle:ep.title,
    sourceAuthor:d.show?.title||ep.showTitle||"播客",
    sourceUrl:ep.videoId?"https://www.youtube.com/watch?v="+ep.videoId:ep.link||""};
}
export function companionPassage(d:EpisodeDetail,section:string,text:string,sentence:string,start?:number|null):Passage{
  return {sentence,quote:{...episodeSource(d),quoteOrig:text,timeLabel:section,
    anchorJson:JSON.stringify({section,offset:start}),positionOrder:start??0}};
}
export function mediaPassage(d:EpisodeDetail,i:number,text:string):Passage{
  const s=d.transcript!.segments[i],ep=d.episode,at=playbackTime(s.start,d.study);
  const source=episodeSource(d);
  return {sentence:s.text,end:s.end,quote:{...source,
    sourceUrl:ep.videoId?source.sourceUrl+"&t="+Math.floor(at)+"s":source.sourceUrl,
    quoteOrig:text,quoteZh:text===s.text?d.zh?.[i]||"":"",timeLabel:formatClock(at),timestampSec:at,
    anchorJson:JSON.stringify({index:i,start:s.start,end:s.end,original:text===s.text?undefined:s.text}),positionOrder:s.start}};
}
export function wordSource(p:Passage,zh=p.quote.quoteZh){
  const q=p.quote,book=q.sourceKind==="book",media=q.sourceKind==="media";
  return {sentence:p.sentence,sentenceZh:q.quoteOrig===p.sentence?zh||undefined:undefined,
    episodeId:book?"":media?q.sourceId:"article:"+q.sourceId,
    episodeTitle:book?["《"+q.sourceTitle+"》",q.timeLabel].filter(Boolean).join(" · "):
      media&&!p.end?q.sourceTitle+" · "+q.timeLabel:q.sourceTitle,
    showTitle:book?q.sourceUrl:q.sourceAuthor,local:book||q.sourceKind==="obsidian",
    start:media&&p.end?q.positionOrder??q.timestampSec??0:0,end:p.end??0};
}
