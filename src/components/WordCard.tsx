/**
 * [INPUT]: desktopFiles 提供本机路径或文件操作文案。文章、书籍、字幕和漫步选词。selection 控制可用性。sipApi 共用 SubCast 的词典、生词本与 word-atlas 富媒体缓存。SipDialog 提供统一弹窗壳。
 * [OUTPUT]: 选词时保留原句和可选词范围。LookupSentence 复用原文排版并反馈拖选。PronounceButton 支持词光英美/例句真人音频、系统语音兜底与节目原声回放。fetchWordAtlasCached 提供会话级词光查询缓存。WordCard、openWordCard、closeWordCard 与选词偏好。
 * [POS]: SipShell 挂载一个词卡。按用户请求查询并异步水合词光插画、英美发音、搭配与辨析，确认收藏时才写入。书籍支持直送 Anki。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { SYSTEM_TTS_ENGINE } from "../utils/ttsCatalog";
import { toFileUrl } from "../utils/desktopFiles";
import { type Bounds, type TextStyle, AudioPlayer, cleanup, colorScheme, computed, Image, Scroll, signal, Text, View } from "nsh";
import { Input, TextView, type TextViewInline } from "nsh/base";
import { sipApi } from "../api/client";
import { notify, vocabBook } from "../store/appStore";
import type { VocabLookupResult, VocabWord, WordAtlasEntry, WordMemoryTipsResult } from "../types";
import { bumpKnownWordsTick } from "../utils/difficultWords";
import { formatDuration } from "../utils/format";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { Volume2, Square } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { lookupTool } from "../store/selection";

export type WordSource = Pick<VocabWord,"sentence"|"episodeId"|"episodeTitle"|"start"|"end"> & {
  choices?:string;
  sentenceZh?:string;
  showTitle?:string;
  local?:boolean;
};
type Source = WordSource;

export const wordCardsEnabled = lookupTool.enabled;
export const wordCardVisible = () => !!source();

export function englishTerm(raw:string) {
  const text=raw.trim().replace(/^[\s.,:;!?"“”‘’()\[\]，。！？]+|[\s.,:;!?"“”‘’()\[\]，。！？]+$/g,"").replace(/\s+/g," ");
  return text.length<=80 && /^[a-z]+(?:['’-][a-z]+)*(?: [a-z]+(?:['’-][a-z]+)*){0,5}$/i.test(text)
    ? text : "";
}

export function sentenceFor(text:string, selection:string, start?:number|null) {
  let i=start ?? -1;
  if(i<0 || !text.startsWith(selection,i)) i=text.indexOf(selection);
  if(i<0)return selection;
  const left=text.slice(Math.max(0,i-180),i).split(/[?!。！？\n]|\.\s+/).pop() || "";
  const right=text.slice(i+selection.length,i+selection.length+180).match(/^[^.!?。！？\n]*[.!?。！？]?/)?.[0] || "";
  return (left+selection+right).replace(/\s+/g," ").trim();
}

export function vocabSource(w: Pick<VocabWord,"episodeId"|"episodeTitle"|"showTitle"|"start"|"end">) {
  const show=w.showTitle?.startsWith("sip://") ? "" : w.showTitle;
  const time=w.episodeId && !w.episodeId.startsWith("article:") && w.end>w.start ? formatDuration(w.start) : "";
  return [show,w.episodeTitle,time].filter(Boolean).join(" · ");
}

const source=signal<Source|null>(null);
const word=signal("");
const meaning=signal("");
const result=signal<VocabLookupResult|null>(null);
const atlas=signal<WordAtlasEntry|null>(null);
const memoryTips=signal<WordMemoryTipsResult|null>(null);
const tipsLoading=signal(false);
const tipsError=signal("");
const markingKnown=signal(false);
const loading=signal(false);
const saving=signal(false);
const failed=signal(false);
let version=0;

const atlasCache = new Map<string, Promise<WordAtlasEntry>>();
export function fetchWordAtlasCached(term: string): Promise<WordAtlasEntry> {
  const key = term.trim().toLowerCase();
  if (!key) return Promise.resolve({ found: false });
  const existing = atlasCache.get(key);
  if (existing) return existing;
  const req = sipApi.lookupWordAtlas(key).catch(() => {
    atlasCache.delete(key);
    return { found: false } as WordAtlasEntry;
  });
  atlasCache.set(key, req);
  return req;
}

export function closeWordCard() {
  if (!source()) return false;
  if (!saving()) {
    version++;
    source.set(null);
    atlas.set(null);
    memoryTips.set(null);
    tipsLoading.set(false);
    tipsError.set("");
    loading.set(false);
  }
  return true;
}

async function lookup(value:string) {
  const src=source();
  if(!src || saving())return;
  const ticket=++version;
  word.set(value);
  meaning.set("");
  result.set(null);
  atlas.set(null);
  memoryTips.set(null);
  tipsLoading.set(false);
  tipsError.set("");
  failed.set(false);
  if(!value){loading.set(false);return;}
  loading.set(true);
  try {
    const entry=await sipApi.lookupVocab(value,src.local ? undefined : src.sentence.slice(0,420));
    if(ticket!==version)return;
    result.set(entry);
    if(entry.source!=="manual")meaning.set(entry.meaning);
    else failed.set(true);
    void fetchWordAtlasCached(entry.word || value).then((meta) => {
      if (ticket === version && meta.found) atlas.set(meta);
    });
  }catch{
    if(ticket===version)failed.set(true);
  }finally{
    if(ticket===version)loading.set(false);
  }
}

export function openWordCard(src:Source, selected="") {
  if(!wordCardsEnabled() || saving())return;
  source.set(src);
  void lookup(englishTerm(selected));
}

// 以原生段落保留标点、换行和选区。点词只在应用内报告字符位置。
export function LookupSentence(p:{
  text:string;
  source:Source;
  focus?:string;
  fontSize?:number;
  lineHeight?:number;
  fontWeight?:TextStyle["fontWeight"];
  family?:string;
  color?:string;
  textAlign?:TextStyle["textAlign"];
  textShadow?:TextStyle["textShadow"];
  selectable?:boolean;
  testID?:string;
  onSelecting?:()=>void;
  onSelected?:(t:string,bounds?:Bounds|null)=>void;
}) {
  const rich=computed(()=>{
  const parts:TextViewInline[]=[];
  const words=new Map<string,string>();
  let end=0;
  for(const match of p.text.matchAll(/[a-z]+(?:['’-][a-z]+)*/gi)){
    const start=match.index!;
    if(start>end)parts.push({type:"text",text:p.text.slice(end,start)});
    const url="#word-"+start;
    words.set(url,match[0]);
    const term:TextViewInline={type:"text",text:match[0]};
    const focused=match[0].toLowerCase()===p.focus?.toLowerCase();
    parts.push({type:"link",url,content:focused?[{type:"strong",content:[term]}]:[term]});
    end=start+match[0].length;
  }
  if(end<p.text.length)parts.push({type:"text",text:p.text.slice(end)});
  return {parts,words};
  });
  const ink=()=>p.color ?? activeThemePalette(colorScheme()).ink;
  const fs=()=>p.fontSize ?? 18;
  const lh=()=>p.lineHeight ?? (p.fontSize ? Math.round(p.fontSize * 1.55) : 32);
  return <TextView testID={p.testID??"lookup-sentence"} document={{blocks:[{type:"paragraph",content:rich().parts}]}}
    selectable={p.selectable ?? true} links="report"
    styles={{
      root:{
        fontSize:fs(),
        lineHeight:lh(),
        fontFamily:p.family,
        fontWeight:p.fontWeight,
        color:ink(),
        textAlign:p.textAlign,
        textShadow:p.textShadow,
      },
      paragraph:{marginBottom:0,textAlign:p.textAlign},
      link:{color:ink(),fontWeight:p.fontWeight,textDecorationLine:"none",textShadow:p.textShadow},
      strong:{color:SIP_ACCENT.link(colorScheme())},
    }}
    onSelectionChange={e=>{if(e.dragging)p.onSelecting?.();else if(e.text.trim())p.onSelected?.(e.text.trim(),e.pageBounds);}}
    onLinkPress={event=>{
      const term=rich().words.get(event.url);
      if(term)openWordCard(p.source,term);
    }}/>
}

const hint="text-[12px] leading-[19px] text-muted-foreground";
// 所有词条共享一次播放。关闭词卡或切换词条后，丢弃迟到的音频。
let stopCurrent: (()=>void) | undefined;
export function PronounceButton(p:{
  word:string;
  testID?:string;
  clip?:Pick<Source,"episodeId"|"start"|"end">;
  atlasId?:string;
  audioKind?:"uk"|"us"|"ex"|"ex2";
  label?:string;
  onAfterPress?:()=>void;
}){
  const fetching=signal(false),playing=signal(false),repeat=signal(false);
  const failed=signal(false);
  let player:AudioPlayer|undefined;
  let cancel:(()=>void)|undefined;
  function stop(){
    if(stopCurrent===cancel)stopCurrent=undefined;
    fetching.set(false);playing.set(false);repeat.set(false);
    const audio=player;
    player=undefined;
    if(audio){audio.pause();audio.dispose();}
  }
  cleanup(stop);
  async function speak(){
    if(playing()||fetching())return stop();
    const text=englishTerm(p.word);
    const clip=p.clip;
    const atlasId=p.atlasId?.trim();
    const kind=p.audioKind ?? "us";
    if(!text&&!clip&&!atlasId)return;
    stopCurrent?.();
    const request=()=>stop();
    cancel=request;
    stopCurrent=request;
    fetching.set(true);
    failed.set(false);
    function finish(error=false){
      if(stopCurrent!==request)return;
      failed.set(error);
      stop();
    }
    try{
      const synth=(voice:string)=>sipApi.synthesizeBookTts({engine:SYSTEM_TTS_ENGINE,voice,text,rate:0.9});
      const fallbackTts=()=>SYSTEM_TTS_ENGINE==="system" ? synth("") : synth("Samantha").catch(err=>{
        if(stopCurrent!==request)throw err;
        return synth("");
      });
      let audio:{filePath?:string;path?:string};
      if(clip){
        audio={filePath:"",...await sipApi.study<{path:string}>(clip.episodeId,"clip",{start:clip.start,end:clip.end})};
      }else if(atlasId){
        audio=await sipApi.getWordAtlasAudio(atlasId,kind).catch(err=>{
          if(stopCurrent!==request)throw err;
          if(kind==="uk"||kind==="us")return fallbackTts();
          throw err;
        });
      }else{
        audio=await fallbackTts();
      }
      if(stopCurrent!==request)return;
      if(text!==englishTerm(p.word)||clip?.episodeId!==p.clip?.episodeId||clip?.start!==p.clip?.start)return finish();
      const path=audio.filePath||audio.path;
      if(!path)throw new Error("没有音频");
      fetching.set(false);
      playing.set(true);
      player=new AudioPlayer(toFileUrl(path),{rate:1,loop:repeat()});
      player.on("end",()=>finish());
      player.on("error",()=>finish(true));
      await player.play();
    }catch{finish(true);}
  }
  const baseLabel=()=>p.label ?? (p.clip?"原声":"发音");
  return <If when={p.clip?!!p.clip.episodeId && !p.clip.episodeId.startsWith("article:") && p.clip.end>p.clip.start && p.clip.end-p.clip.start<=40:!!englishTerm(p.word)||!!p.atlasId}>
    <View class="flex-row items-center">
    <SipButton size="xs" variant="ghost" testID={p.testID} icon={playing()?Square:Volume2}
      label={()=>fetching()?"加载中…":playing()?"停止":failed()?`重试${baseLabel()}`:baseLabel()} onPress={()=>{void speak();p.onAfterPress?.();}}/>
    <If when={!!p.clip && playing()}>
      <SipButton size="xs" variant={()=>repeat()?"accent":"ghost"} label={()=>repeat()?"取消循环":"循环"}
        onPress={()=>{repeat.set(!repeat());if(player)player.loop=repeat();}}/>
    </If>
    </View>
  </If>;
}

export function WordCard(){
  const options=computed(()=>Array.from(new Set((source()?.choices||source()?.sentence)?.match(/[a-z]+(?:['’-][a-z]+)*/gi)??[])));
  const sentence=()=>{const text=source()?.sentence||"";return word() && text.includes("\n") ? sentenceFor(text,word()) : text;};
  const lemma=()=>result()?.word || word();
  const existingWord=computed(()=>{
    const target=lemma().trim().toLowerCase();
    const raw=word().trim().toLowerCase();
    if(!target&&!raw)return null;
    return (vocabBook()?.words??[]).find(w=>{
      const wl=w.word.trim().toLowerCase();
      if(wl===target||wl===raw)return true;
      return (w.forms??[]).some(f=>{const fl=f.trim().toLowerCase();return fl===target||fl===raw;});
    })??null;
  });
  const saved=computed(()=>Boolean(existingWord()));
  const contextAlreadySaved=computed(()=>{
    const ex=existingWord();
    const cur=sentence().trim().toLowerCase();
    if(!ex||!cur)return true;
    if(ex.sentence.trim().toLowerCase()===cur)return true;
    return (ex.contexts??[]).some(c=>c.sentence.trim().toLowerCase()===cur);
  });
  const encounterCount=computed(()=>{
    const ex=existingWord();
    if(!ex)return 0;
    return Math.max(ex.contexts?.length??0,ex.sentence.trim()?1:0);
  });
  const famBusy=signal(false);
  async function setFamiliarity(level:number){
    const ex=existingWord();
    if(!ex||famBusy())return;
    famBusy.set(true);
    try{
      const res=await sipApi.setVocabFamiliarity(ex.id,level);
      vocabBook.set(res.book);
      bumpKnownWordsTick();
      notify(`掌握度已设为 ${level} / 5`);
    }catch{
      notify("更新掌握度失败，请重试","error");
    }finally{famBusy.set(false);}
  }
  const sending=signal(false);
  async function sendToAnki(){
    const src=source();
    if(!src || sending() || !meaning().trim())return;
    const term=lemma();
    sending.set(true);
    try{
      const out=await sipApi.ankiSync({word:term,meaning:meaning().trim(),context:`${sentence()} — ${src.episodeTitle}`});
      notify(out.added?`已同步「${term}」至 Anki（${out.deck}）`:`Anki 已有「${term}」`);
    }catch(e){notify(String(e),"error");}
    finally{sending.set(false);}
  }
  async function loadMemoryTips(force = false) {
    const term = lemma();
    if (!term || tipsLoading()) return;
    const ticket = version;
    tipsLoading.set(true);
    tipsError.set("");
    try {
      const res = await sipApi.getWordMemoryTips({
        word: term,
        sentence: sentence().slice(0, 400),
        force,
      });
      if (ticket === version) memoryTips.set(res);
    } catch (err) {
      if (ticket === version) tipsError.set(err instanceof Error ? err.message : String(err));
    } finally {
      if (ticket === version) tipsLoading.set(false);
    }
  }
  async function markKnown() {
    const term = lemma();
    if (!term || markingKnown()) return;
    markingKnown.set(true);
    try {
      await sipApi.addKnownWord(term);
      bumpKnownWordsTick();
      notify(`已将「${term}」标记为已认识，不再标为难词`);
      closeWordCard();
    } catch {
      notify("标记失败，请重试", "error");
    } finally {
      markingKnown.set(false);
    }
  }
  async function collect(){
    const src=source();
    if(!src || !word() || saving() || (saved() && contextAlreadySaved()) || loading())return;
    saving.set(true);
    try{
      const {local,choices,...context}=src;
      const entry=result();
      const wasSaved=saved();
      const book=await sipApi.addVocabWord({
        ...context,
        sentence:sentence(),
        word:lemma(),
        surface:word(),
        ipa:entry?.ipa,
        tag:entry?.tag,
        meaning:meaning().trim() || "待补充释义",
        sourceUrl:src.showTitle?.startsWith("http")?src.showTitle:undefined,
      });
      vocabBook.set(book);
      notify(wasSaved?"已追加本次语境到生词本":"已收藏到生词本");
    }catch{
      notify("收藏失败，请重试","error");
    }finally{saving.set(false);}
  }
  return <If when={source()}>
    {src=><SipDialog
      width={496}
      testID="word-card"
      backdropTestID="word-dismiss"
      closeTestID="word-close"
      closeLabel="关闭词卡"
      backdropTone="light"
      closeDisabled={saving}
      onClose={closeWordCard}
      title={()=>lemma()||"选一个词"}
      subtitle={()=>result()?.ipa || atlas()?.us || atlas()?.uk || ""}
      headerExtra={
        <If when={!!word()}>
          <If
            when={atlas()?.found && atlas()?.id && (atlas()?.hasUs || atlas()?.hasUk)}
            else={<PronounceButton testID="word-speak" word={lemma()}/>}
          >
            <View class="flex-row items-center gap-1">
              <If when={!!atlas()?.hasUs}>
                <PronounceButton testID="word-speak" word={lemma()} atlasId={atlas()!.id} audioKind="us" label="美"/>
              </If>
              <If when={!!atlas()?.hasUk}>
                <PronounceButton testID={atlas()?.hasUs ? "word-speak-uk" : "word-speak"} word={lemma()} atlasId={atlas()!.id} audioKind="uk" label="英"/>
              </If>
            </View>
          </If>
        </If>
      }
      footerLeft={
        <View class="flex-row items-center gap-1.5">
          <If when={!!word() && options().length>1}>
            <SipButton variant="ghost" size="sm" label="换个词" onPress={()=>void lookup("")} disabled={saving}/>
          </If>
          <If when={!!word() && !saved()}>
            <SipButton testID="word-known" variant="ghost" size="sm" label="已认识" onPress={markKnown} loading={markingKnown} disabled={saving}/>
          </If>
        </View>
      }
      footerRight={
        <>
          <If when={!!word() && !!src().showTitle?.startsWith("sip://book/")}>
            <SipButton size="sm" label="Anki" variant="secondary" onPress={sendToAnki} loading={sending}
              disabled={()=>loading()||!meaning().trim()}/>
          </If>
          <If when={!!word()}>
            <SipButton
              testID="word-save"
              size="sm"
              label={()=>saved() && !contextAlreadySaved() ? "追加本次语境" : "收藏生词"}
              done={()=>saved() && contextAlreadySaved()}
              doneLabel="已收藏"
              onPress={collect}
              variant="primary"
              loading={saving}
              disabled={()=>loading()||(saved() && contextAlreadySaved())}
            />
          </If>
        </>
      }
    >
      <If when={!word()}>
        <Scroll style={{height:Math.min(200,Math.ceil(options().length/4)*38+16)}}>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={options()}>{token=>
              <SipButton testID={`term-${token()}`} label={token()} variant="secondary" onPress={()=>void lookup(token())}/>
            }</Each>
          </View>
        </Scroll>
      </If>
      <If when={!!word()}>
        <If when={loading()}><Text class={hint}>正在查词…</Text></If>
        <If when={!loading()}>
          <View class="flex-row items-start gap-3.5">
            <If when={!!atlas()?.imagePath}>
              <View class="rounded-xl overflow-hidden border border-border/60 bg-muted/40 shrink-0" style={{ width: 88, height: 88 }}>
                <Image src={atlas()!.imagePath!} style={{ width: 88, height: 88 }} class="object-cover" />
              </View>
            </If>
            <View class="flex-1 min-w-0 gap-1.5">
              <If when={!!atlas()?.cefr || !!atlas()?.topicZh || saved()}>
                <View class="flex-row items-center flex-wrap gap-1.5">
                  <If when={saved()}>
                    <View class="rounded-md bg-amber-500/12 px-1.5 py-0.5">
                      <Text class="text-[10.5px] font-medium text-amber-800 dark:text-amber-300">
                        已在生词本{encounterCount()>1?` · 遇到 ${encounterCount()} 次`:""}
                      </Text>
                    </View>
                  </If>
                  <If when={!!atlas()?.cefr}>
                    <View class="rounded-md bg-muted px-1.5 py-0.5">
                      <Text class="text-[10.5px] font-medium text-sip-accent">{atlas()!.cefr}</Text>
                    </View>
                  </If>
                  <If when={!!atlas()?.topicZh}>
                    <View class="rounded-md bg-muted/70 px-1.5 py-0.5">
                      <Text class="text-[10.5px] text-muted-foreground">{atlas()!.topicZh}</Text>
                    </View>
                  </If>
                </View>
              </If>
              <If when={saved()}>
                <View class="flex-row items-center gap-1 pt-0.5">
                  <Text class="text-[10.5px] text-muted-foreground mr-0.5">熟悉度</Text>
                  {[1,2,3,4,5].map(level=>{
                    const active=()=>((existingWord()?.familiarity??0)===level);
                    return <View role="button" style={{cursor:"pointer"}}
                      onPress={()=>void setFamiliarity(level)}
                      class={active()?"rounded-md bg-sip-accent/15 border border-sip-accent/40 px-2 py-0.5":"rounded-md bg-muted/60 border border-border/50 px-2 py-0.5 hover:bg-muted active:opacity-75"}>
                      <Text class={active()?"text-[10.5px] font-semibold text-sip-accent":"text-[10.5px] text-muted-foreground"}>{level}</Text>
                    </View>;
                  })}
                </View>
              </If>
              <If when={failed()}><Text class={hint}>暂时查不到这个词，可以自己填写释义。</Text></If>
              <If when={!!meaning() && !failed()} else={
                <Input testID="word-meaning" value={meaning()} onChange={e=>meaning.set(e.value)} placeholder="填写释义"
                  class="rounded-lg border border-black/15 dark:border-white/20 px-3 py-2 text-[14px] text-foreground"/>
              }>
                <Text class="text-[15.5px] leading-[23px] text-[#24211E] dark:text-[#F5F4F0] line-clamp-4">{meaning()}</Text>
              </If>
            </View>
          </View>

          <If when={!!atlas()?.tip || (atlas()?.collocations?.length ?? 0) > 0 || (atlas()?.examples?.length ?? 0) > 0}>
            <View class="rounded-xl bg-muted/45 px-3.5 py-2.5 gap-2">
              <If when={(atlas()?.collocations?.length ?? 0) > 0}>
                <View class="flex-row flex-wrap gap-1.5">
                  <Each of={(atlas()?.collocations ?? []).slice(0, 3)}>
                    {(col) => (
                      <View class="rounded-md bg-card/85 border border-border/60 px-2 py-0.5">
                        <Text class="text-[11px] text-foreground/85">{col()}</Text>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
              <If when={!!atlas()?.examples?.[0]}>
                <View class="gap-0.5">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="flex-1 text-[12.5px] leading-[19px] text-foreground/90">{atlas()!.examples![0].en}</Text>
                    <If when={!!atlas()?.hasEx && !!atlas()?.id}>
                      <PronounceButton word={lemma()} atlasId={atlas()!.id} audioKind="ex" label="例句"/>
                    </If>
                  </View>
                  <Text class="text-[11.5px] leading-[17px] text-muted-foreground">{atlas()!.examples![0].zh}</Text>
                </View>
              </If>
              <If when={!!atlas()?.tip}>
                <Text class="text-[11.5px] leading-[18px] text-muted-foreground">提示：{atlas()!.tip}</Text>
              </If>
            </View>
          </If>

          {/* On-demand AI Memory Tips (Etymology, Roots, Confusable Words, CEFR) */}
          <View class="gap-1.5">
            <If when={!memoryTips() && !tipsLoading()}>
              <View class="flex-row items-center justify-between">
                <SipButton
                  testID="word-memory-tips"
                  variant="ghost"
                  size="xs"
                  label="AI 语境记忆技巧（词根/辨析/CEFR）"
                  onPress={() => void loadMemoryTips(false)}
                />
                <If when={!!tipsError()}>
                  <Text class="text-[11px] text-destructive line-clamp-1">{tipsError()}</Text>
                </If>
              </View>
            </If>
            <If when={tipsLoading()}>
              <Text class={hint}>正在生成去幻觉记忆技巧…</Text>
            </If>
            <If when={!!memoryTips()}>
              <View class="rounded-xl bg-[#FAF8F5] dark:bg-[#24221F] border border-border/70 px-3.5 py-2.5 gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground/85">AI 记忆技巧</Text>
                    <If when={!!memoryTips()?.cefr}>
                      <View class="rounded-md bg-muted px-1.5 py-0.5">
                        <Text class="text-[10.5px] font-medium text-sip-accent">{memoryTips()!.cefr}</Text>
                      </View>
                    </If>
                  </View>
                  <SipButton variant="ghost" size="xs" label="换一批" onPress={() => void loadMemoryTips(true)} />
                </View>
                <If when={!!memoryTips()?.contextMeaning}>
                  <Text class="text-[12px] leading-[18px] text-foreground/90">
                    本句语境义：{memoryTips()!.contextMeaning}
                  </Text>
                </If>
                <Each of={memoryTips()?.tips ?? []}>
                  {(t) => (
                    <Text class="text-[12px] leading-[18px] text-muted-foreground">
                      · {t().kind}：{t().content}
                    </Text>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </If>
      </If>
      <View class="border-t border-border pt-3 gap-1.5">
        <Text class="text-[14px] leading-[22px] text-[#423D38] dark:text-[#DBD7D1] line-clamp-4">{sentence()}</Text>
        <If when={!!src().sentenceZh}><Text class={hint+" line-clamp-3"}>{src().sentenceZh}</Text></If>
        <View class="flex-row items-center gap-2">
          <Text class={SIP_ACCENT.text+" flex-1 text-[11.5px] line-clamp-1"}>{vocabSource(src())}</Text>
          <PronounceButton testID="word-clip" word={lemma()} clip={src()}/>
        </View>
      </View>
    </SipDialog>}
  </If>;
}
