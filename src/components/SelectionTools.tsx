/**
 * [INPUT]: selection 提供工具位置、划线记忆色和出处。WordCard 查词。appStore 保存金句并提供 unifiedSettings 双语翻译引擎配置。SipDialog 提供统一弹窗壳。
 * [OUTPUT]: 新划线沿用当前线型。已有划线只改色。SelectionBar（含记忆色一键划线 Split Button、行内 5 色板与多行 Markdown 想法输入）、SelectionTranslation 和 SelectionSettings。
 * [POS]: 各阅读器只提供选文与专用动作。工具栏与更多菜单共用一份操作表。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {Clipboard,cleanup,computed,effect,Scroll,signal,Text,View} from "nsh";
import {Input} from "nsh/base";
import {sipApi} from "../api/client";
import {bookAppearance,updateBookAppearance} from "../store/bookStore";
import {deleteHighlightById,hasAiReady,highlights,notify,openPosterForQuote,saveHighlight,unifiedSettings,updateHighlightColorById,updateHighlightNoteById,vocabBook} from "../store/appStore";
import {configuringTools,highlightColor,names,prefs,resetTools,resolveHighlightColor,setHighlightColor,toolLabel,tools,wordSource,type HighlightColorId,type Passage,type Place,type Tool} from "../store/selection";
import type {BookLookupResponse,HighlightItem,SentenceAnalysisResult} from "../types";
import {findOverlappingHighlight,hasHighlightThought} from "../utils/highlightOverlap";
import {t} from "../utils/i18n";
import {englishTerm,openWordCard,PronounceButton} from "./WordCard";
import {isAnalyzableEnglishSentence,openSentenceAnalysis} from "./SentenceAnalysisDialog";
import {HighlightDeleteConfirmStrip} from "./HighlightManageControls";
import {SipButton} from "./SipButton";
import {SipDialog} from "./SipDialog";
import {SipSpinner} from "./SipArt";
import {sipButtonTransition,sipColorTransition,sipEnterMotion,sipIconPressStyle,sipPressStyle} from "../utils/motion";
import {SIP_ACCENT} from "../utils/tokens";
import {encodeHighlightColor,HIGHLIGHT_STYLES,type HighlightStyle,HIGHLIGHT_PALETTE,parseHighlightColor,stripHighlightColorTag} from "../utils/textHighlights";
import {BookOpen,Bookmark,ChevronDown,Copy,Ellipsis,Feather,GitBranch,Highlighter,Ico,ImageIcon,Languages,PenLine,RefreshCw,Settings,Trash2,Volume2} from "./Icons";

const ink="text-[#322F2B] dark:text-[#F1EDE7]";
const accent="text-[#AC4708] dark:text-[#FFAA68]";
const muted="text-[12px] leading-[19px] text-[#756F68] dark:text-[#B6B0A7]";
const surface="bg-card border border-border";
const hover="rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.09]";
const icons={color:Highlighter,translate:Languages,analyze:GitBranch,quote:Bookmark,lookup:BookOpen,note:PenLine,ask:Feather,poster:ImageIcon,read:Volume2,copy:Copy};
const places:Place[]=["bar","more","off"];
const position={bar:"常用",more:"更多",off:"隐藏"};

export function SelectionSettings(props:{embedded?:boolean}={}){
  const wide=signal(false);
  const renderRow=(id:()=>Tool)=>(
    <View class={props.embedded
      ? "flex-row items-center gap-2"
      : "flex-row items-center gap-2 rounded-lg border border-border/60 bg-sidebar/60 px-2.5 py-1.5"}>
      <Ico icon={icons[id()]} size={14} class={ink}/>
      <Text class={"text-[12.5px] flex-1 min-w-0 line-clamp-1 "+ink}>{toolLabel(id())}{id()==="read"?" · EPUB":""}</Text>
      <View class="flex-row items-center rounded-lg p-0.5 bg-[#F4F2EE] dark:bg-[#343330]" style={{flexShrink:0}}>
        <Each of={places}>{loc=>{
          const active=()=>prefs[id()].place()===loc();
          return <View role="button" accessibilityLabel={names[id()]+" · "+position[loc()]}
            testID={"tool-"+id()+"-"+loc()} activeStyle={sipPressStyle(false, 0.96)}
            style={{cursor:"pointer", ...sipColorTransition(120)}}
            class={"rounded-md px-2.5 py-0.5 "+(active()?"bg-white shadow-sm dark:bg-[#514E49]":"hover:opacity-75")}
            onPress={()=>prefs[id()].set(loc())}>
            <Text class={"text-[11.5px] "+(active()?"font-semibold "+ink:"text-[#716C65] dark:text-[#C5BFB8]")}>{position[loc()]}</Text>
          </View>;
        }}</Each>
      </View>
    </View>
  );
  const half=Math.ceil(tools.length/2);
  return <View class="gap-3" onLayout={e=>{if(!props.embedded)wide.set(e.bounds.size.width>=540);}}>
    <If when={!props.embedded}>
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2">
          <Text class={"text-[14px] font-semibold "+ink}>选文工具栏</Text>
          <Text class="text-[11.5px] text-muted-foreground">常用直接显示，其余收进「…」</Text>
        </View>
        <SipButton label="恢复默认" size="xs" variant="ghost" testID="tools-reset" onPress={resetTools}/>
      </View>
    </If>
    <If when={props.embedded}>
      <Text class={muted}>常用直接显示，其余收进「…」。</Text>
    </If>
    <If when={!props.embedded && wide()} else={
      <View class="gap-2">
        <Each of={tools}>{id=>renderRow(id)}</Each>
      </View>
    }>
      <View class="flex-row gap-3">
        <View class="flex-1 min-w-0 gap-2">
          <Each of={tools.slice(0,half)}>{id=>renderRow(id)}</Each>
        </View>
        <View class="flex-1 min-w-0 gap-2">
          <Each of={tools.slice(half)}>{id=>renderRow(id)}</Each>
        </View>
      </View>
    </If>
    <Text class="text-[11.5px] text-muted-foreground">划词查词优先使用离线词典；翻译时发送所选文本至已选引擎。</Text>
  </View>;
}

type Panel="more"|"color"|"note"|"confirmDelete"|null;
type Actions={passage:()=>Passage;close:()=>void;ask?:()=>void;read?:()=>void;afterNote?:()=>void;onTranslate?:()=>void;onLookup?:()=>void};
const current=signal<Passage|null>(null);
const translation=signal(""),pending=signal(false),engine=signal<"auto"|"bilibili"|"microsoft"|"google"|"google2"|"yandex"|"deepl"|"ai">("auto"),target=signal("zh-CN");
const dictPreview=signal<BookLookupResponse|null>(null);
const analysisResult=signal<SentenceAnalysisResult|null>(null);
const analyzing=signal(false);
const analysisError=signal("");
let version=0;
export const translatingSelection=()=>!!current();
export function closeTranslation(){
  if(!current())return false;
  version++;
  current.set(null);
  pending.set(false);
  dictPreview.set(null);
  analysisResult.set(null);
  analyzing.set(false);
  analysisError.set("");
  return true;
}
function loadDictPreview(p:Passage,ticket:number){
  dictPreview.set(null);
  const term=englishTerm(p.quote.quoteOrig);
  if(!term||term.split(/\s+/).length>4)return;
  void sipApi.bookLookup({text:term,offlineOnly:true})
    .then(res=>{if(ticket===version&&(res.meaning||res.phonetic))dictPreview.set(res);})
    .catch(()=>{});
}
async function runInlineAnalysis(p:Passage){
  if(analyzing())return;
  const ticket=version;
  analyzing.set(true);
  analysisError.set("");
  try{
    const res=await sipApi.analyzeSentence({
      sentence:p.quote.quoteOrig.trim(),
      context:p.sentence,
      title:p.quote.sourceTitle,
    });
    if(ticket===version)analysisResult.set(res);
  }catch(e){
    if(ticket===version)analysisError.set(e instanceof Error?e.message:String(e));
  }finally{
    if(ticket===version)analyzing.set(false);
  }
}
async function translate(p:Passage,useExisting=false){
  const ticket=++version;
  if(useExisting){
    analysisResult.set(null);
    analyzing.set(false);
    analysisError.set("");
    loadDictPreview(p,ticket);
  }
  translation.set(useExisting && target()==="zh-CN"?p.quote.quoteZh?.trim()||"":"");
  pending.set(!translation());
  if(!pending())return;
  try{
    const res=await sipApi.bookLookup({
      text:p.quote.quoteOrig,
      sentence:p.sentence,
      passage:p.sentence,
      bookTitle:p.quote.sourceTitle,
      target:target(),
      engine:engine(),
      translateOnly:true,
    });
    if(ticket===version)translation.set((res.translation||res.meaning||"").trim());
  }catch{
    // 保留原文，允许切换引擎或重试。
  }finally{if(ticket===version)pending.set(false);}
}
function passageIdentity(p:Passage):string{
  const q=p.quote;
  return JSON.stringify([q.sourceKind,q.sourceId,q.sourceUrl,q.positionOrder,q.quoteOrig]);
}
const saving=new Set<string>();
async function collect(p:Passage,kind:"quote"|"note"|"color",color:HighlightColorId="amber",note=""){
  const q=p.quote;
  const key=passageIdentity(p);
  if(saving.has(key))return false;
  const duplicate=kind==="quote"&&highlights().some(h=>h.sourceKind===q.sourceKind&&h.sourceId===q.sourceId&&
    h.quoteOrig===q.quoteOrig&&h.sourceUrl===q.sourceUrl&&(h.positionOrder??0)===(q.positionOrder??0)&&
    (!q.quoteZh||h.quoteZh===q.quoteZh));
  if(duplicate){notify("已在笔记中");return true;}
  saving.add(key);
  try{
    const item=await saveHighlight({...q,color:kind==="color"?encodeHighlightColor(color,bookAppearance().highlightStyle??"marker"):color,note,tags:kind==="quote"?["金句"]:[]},
      kind==="quote"?"已收入笔记":kind==="note"?"已保存想法":"已保存划线");
    if(item)p.onSaved?.(item);
    return !!item;
  }finally{saving.delete(key);}
}

function defaultSelectionEngine():"auto"|"bilibili"|"microsoft"|"google"|"google2"|"yandex"|"deepl"|"ai"{
  if(!hasAiReady())return "auto";
  const sub=(unifiedSettings()?.subcast??{}) as Record<string,unknown>;
  const bm=typeof sub.bilingualTranslateMode==="string"?sub.bilingualTranslateMode.trim():"";
  if(bm==="google")return "auto";
  if(bm==="auto"||bm==="llm"||bm==="ai")return "ai";
  const bp=typeof sub.bilingualProvider==="string"?sub.bilingualProvider.trim():"";
  if(bp)return "ai";
  const tm=typeof sub.translateMode==="string"?sub.translateMode.trim():"";
  if(tm==="google")return "auto";
  const tp=typeof sub.translateProvider==="string"?sub.translateProvider.trim():"";
  if(tp)return "ai";
  return "auto";
}

export function selectionAction(id:Tool,a:Actions){
  if(!prefs[id].enabled())return;
  const p=a.passage(),q=p.quote;
  if(id==="color"){void resolveHighlightColor().then(c=>collect(p,"color",c)).then(ok=>{if(ok)a.close();});return;}
  if(id==="quote"){void collect(p,"quote").then(ok=>{if(ok)a.close();});return;}
  if(id==="ask"){a.ask?.();return;}
  if(id==="read"){a.read?.();return;}
  if(id==="lookup"){
    if(a.onLookup){a.onLookup();return;}
    const term=englishTerm(q.quoteOrig);
    const sentence=term.includes(" ")&&/[.!?]$/.test(q.quoteOrig.trim());
    a.close();openWordCard({...wordSource(p),choices:q.quoteOrig},sentence?"":term);return;
  }
  if(id==="translate"){
    if(a.onTranslate){a.onTranslate();return;}
    a.close();engine.set(p.engine??defaultSelectionEngine());target.set(p.target||"zh-CN");
    current.set(p);void translate(p,true);return;
  }
  if(id==="analyze"){
    a.close();openSentenceAnalysis(p);return;
  }
  if(id==="poster"){
    a.close();openPosterForQuote({quoteOrig:q.quoteOrig,quoteZh:q.quoteZh||"",showTitle:q.sourceAuthor,
      episodeTitle:q.sourceKind==="book"?"《"+q.sourceTitle+"》":q.sourceTitle,timeLabel:q.timeLabel||"",shareUrl:q.sourceUrl,
      contextBefore:p.contextBefore,contextAfter:p.contextAfter});return;
  }
  if(id==="copy"){
    const text=q.sourceKind==="media"&&q.quoteZh?q.quoteZh+"\n"+q.quoteOrig:q.quoteOrig;
    void Clipboard.write({text}).then(()=>notify("已复制")).catch(()=>notify("复制失败","error"));a.close();
  }
}

const activeHoldOwner=new Map<string,number>();
let nextHoldOwner=0;

export function SelectionBar(p:Actions&{prefix:string;canLookup:boolean;inline?:boolean;noteOpen?:()=>boolean;hold?:(v:boolean)=>void;matchedHighlight?:()=>HighlightItem|null}){
  const ownerId=++nextHoldOwner;
  let alive=true;
  function setHold(next:boolean){
    if(next){
      activeHoldOwner.set(p.prefix,ownerId);
      p.hold?.(true);
      return;
    }
    if(activeHoldOwner.get(p.prefix)===ownerId){
      activeHoldOwner.delete(p.prefix);
      p.hold?.(false);
    }
  }
  cleanup(()=>{alive=false;setHold(false);});
  const matched=computed<HighlightItem|null>(()=>p.matchedHighlight?p.matchedHighlight():findOverlappingHighlight(p.passage(),highlights()));
  const panel=signal<Panel>(p.noteOpen?.()?"note":null),draft=signal(""),draftHeight=signal(72),busy=signal(false);
  effect(()=>{
    if(p.noteOpen?.()){
      const m=matched();
      draft.set(m?stripHighlightColorTag(m.note||""):"");
      draftHeight.set(72);
      panel.set("note");
    }
  });
  effect(()=>{
    if(!matched()&&panel()==="confirmDelete"){
      panel.set(null);
      setHold(false);
    }
  });
  const visible=(id:Tool)=>id==="ask"?!!p.ask:id==="read"?!!p.read:id==="lookup"?p.canLookup:id==="analyze"?isAnalyzableEnglishSentence(p.passage().quote.quoteOrig):true;
  const group=(place:Place)=>tools.filter(id=>visible(id)&&prefs[id].place()===place);
  const primary=computed(()=>group("bar")),extra=computed(()=>group("more"));
  function show(v:Panel){
    if(v==="note"){
      const m=matched();
      draft.set(m?stripHighlightColorTag(m.note||""):"");
    }else{
      draftHeight.set(72);
    }
    panel.set(v);
    setHold(v!==null);
  }
  async function save(kind:"color"|"quote"|"note",color?:HighlightColorId){
    if(busy())return;
    const a=p.passage(),startedKey=passageIdentity(a),done=p.close,after=p.afterNote,m=matched();
    busy.set(true);setHold(true);
    try{
      if(kind==="note"&&m){
        const ok=await updateHighlightNoteById(m.id,draft().trim());
        if(ok&&alive&&passageIdentity(p.passage())===startedKey){
          done();after?.();
        }
        return;
      }
      const targetColor=color??(kind==="color"?await resolveHighlightColor():"amber");
      if(await collect(a,kind,targetColor,kind==="note"?draft().trim():"")&&alive&&passageIdentity(p.passage())===startedKey){
        done();if(kind==="note")after?.();
      }
    }finally{if(alive){busy.set(false);setHold(panel()!==null);}else{setHold(false);}}
  }
  async function recolorMatched(color:HighlightColorId){
    const m=matched();
    if(busy()||!m)return;
    const currentId=parseHighlightColor(m.color,m.note||"").id;
    if(currentId===color){setHighlightColor(color);show(null);return;}
    busy.set(true);setHold(true);
    try{
      const ok=await updateHighlightColorById(m.id,color);
      if(ok){
        setHighlightColor(color);
        if(alive)show(null);
      }
    }finally{if(alive){busy.set(false);setHold(panel()!==null);}else{setHold(false);}}
  }
  async function removeMatched(withThought:boolean){
    const m=matched();
    if(busy()||!m)return;
    const startedKey=passageIdentity(p.passage()),done=p.close;
    busy.set(true);setHold(true);
    try{
      const ok=await deleteHighlightById(m.id,withThought?t("highlight.removedWithThought"):t("highlight.removed"));
      if(ok&&alive&&passageIdentity(p.passage())===startedKey){
        panel.set(null);
        done();
      }
    }finally{if(alive){busy.set(false);setHold(panel()!==null);}else{setHold(false);}}
  }
  const activeColorId=()=>matched()?parseHighlightColor(matched()!.color,matched()!.note||"").id:highlightColor();
  const activeSwatch=()=>HIGHLIGHT_PALETTE.find(c=>c.id===activeColorId())??HIGHLIGHT_PALETTE[0];
  function run(id:Tool){
    if(busy())return;
    if(id==="color"||id==="note"){show(panel()===id?null:id);return;}
    if(id==="quote"){void save("quote");return;}
    show(null);selectionAction(id,p);
  }
  const barMotion=sipEnterMotion({scale:0.97,y:4,duration:130});
  function colorDot(testID?:string){
    return <View testID={testID} class="rounded-full border border-black/15 dark:border-white/25"
      style={{width:6,height:6,backgroundColor:activeSwatch().dot,flexShrink:0}}/>;
  }
  function item(id:Tool,more=false){
    const active=()=>panel()===id||(id==="color"&&panel()==="confirmDelete");
    const tint=()=>id==="quote"||active()?accent:ink;
    if(id==="color"&&!more){
      const isMatched=()=>Boolean(matched());
      return <View class={"flex-row items-center rounded-lg"+(active()?" bg-sip-dot/12":"")}>
        <View role="button" accessibilityLabel={isMatched()?t("highlight.remove"):toolLabel("color")} accessibilityState={{disabled:busy()}} testID={p.prefix+"-color"}
          activeStyle={busy()?undefined:sipPressStyle(false, 0.96)}
          style={{cursor:busy()?"default":"pointer",minHeight:32,opacity:busy()?0.55:1,...sipButtonTransition()}}
          class={"flex-row items-center gap-1.5 pl-2 pr-1.5 rounded-l-lg"+(busy()?"":" hover:bg-black/[0.05] dark:hover:bg-white/[0.09]")}
          onPress={()=>{
            if(busy())return;
            const m=matched();
            if(m){
              if(hasHighlightThought(m)){
                show(panel()==="confirmDelete"?null:"confirmDelete");
              }else{
                void removeMatched(false);
              }
              return;
            }
            void save("color");
          }}>
          <Ico icon={isMatched()?Trash2:icons.color} size={15} class={tint()}/>
          {colorDot(p.prefix+"-color-dot")}
          <Text class={"font-medium text-[12.5px] "+tint()}>{isMatched()?t("highlight.remove"):toolLabel("color")}</Text>
        </View>
        <View role="button" accessibilityLabel={t("selection.chooseHighlightColor")}
          accessibilityState={{expanded:panel()==="color",disabled:busy()}} testID={p.prefix+"-color-picker"}
          activeStyle={busy()?undefined:sipIconPressStyle(false)}
          style={{cursor:busy()?"default":"pointer",minHeight:32,width:18,opacity:busy()?0.55:1,...sipButtonTransition()}}
          class={"items-center justify-center rounded-r-lg"+(busy()?"":" hover:bg-black/[0.05] dark:hover:bg-white/[0.09]")}
          onPress={()=>{if(!busy())show(panel()==="color"?null:"color");}}>
          <Ico icon={ChevronDown} size={12} class={panel()==="color"?accent:muted}/>
        </View>
      </View>;
    }
    return <View role="button" accessibilityLabel={toolLabel(id)} accessibilityState={{disabled:busy()}} testID={p.prefix+"-"+id}
      activeStyle={busy()?undefined:sipPressStyle(false, 0.96)}
      style={{cursor:busy()?"default":"pointer",minHeight:32,opacity:busy()?0.55:1,...(more?{width:134}:{}),...sipButtonTransition()}}
      class={"flex-row items-center gap-1.5 px-2 "+(busy()?"rounded-lg":hover)+(active()?" bg-sip-dot/12":"")}
      onPress={()=>run(id)}>
      <Ico icon={icons[id]} size={15} class={tint()}/>
      <If when={id==="color"}>{colorDot()}</If>
      <Text class={"font-medium text-[12.5px] "+tint()}>{toolLabel(id)}</Text>
    </View>;
  }
  return <View testID={p.prefix+"-bar"} class={surface+" rounded-xl p-1 "+(p.inline?"":"shadow-lg")} style={[barMotion.style,{maxWidth:p.inline?"100%":620,borderCurve:"continuous"}]}>
    <View class="flex-row flex-wrap items-center">
      <Each of={primary()}>{t=><If when={t()}>{id=>item(id())}</If>}</Each>
      <If when={primary().length>0}><View class="w-px h-4 mx-1 bg-border"/></If>
      <View testID={p.prefix+"-more"} role="button" accessibilityLabel="更多选文工具"
        accessibilityState={{expanded:panel()==="more",disabled:busy()}}
        activeStyle={busy()?undefined:sipIconPressStyle(false)}
        style={{cursor:busy()?"default":"pointer",opacity:busy()?0.55:1,...sipButtonTransition()}}
        class={"h-8 flex-row items-center gap-1 justify-center px-2 "+(busy()?"rounded-lg":hover)}
        onPress={()=>{if(!busy())show(panel()==="more"?null:"more");}}>
        <Ico icon={Ellipsis} size={17} class={ink}/>
        <If when={!primary().length}><Text class={"text-[12px] "+ink}>更多</Text></If>
      </View>
    </View>
    <If when={panel()!==null}>
      <View class="border-t border-border mt-1 pt-1">
        <If when={panel()==="more"}>
          <View class="flex-row flex-wrap" style={{width:276,maxWidth:"100%"}}>
            <Each of={extra()}>{t=><If when={t()}>{id=>item(id(),true)}</If>}</Each>
          </View>
          <View class={"flex-row items-center gap-1.5 px-2 py-2 "+(busy()?"rounded-lg":hover)} role="button" testID={p.prefix+"-settings"}
            accessibilityState={{disabled:busy()}}
            activeStyle={busy()?undefined:sipPressStyle(false, 0.97)}
            style={{cursor:busy()?"default":"pointer",opacity:busy()?0.55:1,...sipButtonTransition()}}
            onPress={()=>{if(busy())return;show(null);p.close();configuringTools.set(true);}}>
            <Ico icon={Settings} size={14} class={muted}/><Text class={muted}>自定义工具栏</Text>
          </View>
        </If>
        <If when={panel()==="color"}>
          <View class="gap-1.5 px-1 py-0.5">
            <If when={!matched()}>
            <View class="flex-row items-center gap-1 rounded-lg bg-secondary/70 p-0.5">
              <Each of={HIGHLIGHT_STYLES}>{s=>
                <View
                  role="button"
                  testID={p.prefix+"-hl-style-"+s().id}
                  style={{cursor:"pointer",...sipColorTransition(120)}}
                  class={"flex-1 items-center justify-center rounded-md py-1 "+((bookAppearance().highlightStyle??"marker")===s().id?"bg-card shadow-sm":"hover:opacity-75")}
                  onPress={()=>void updateBookAppearance({highlightStyle:s().id as HighlightStyle})}
                >
                  <Text class={"text-[11px] "+((bookAppearance().highlightStyle??"marker")===s().id?"font-semibold "+ink:"text-muted-foreground")}>{s().label}</Text>
                </View>}
              </Each>
            </View>
            </If>
          <View class="flex-row items-center justify-around px-1">
            <Each of={HIGHLIGHT_PALETTE}>{c=>{
              const selected=()=>activeColorId()===c().id;
              return <View class={"items-center gap-1 px-2 py-1.5 "+(busy()?"rounded-lg":hover)+(selected()?" bg-sip-dot/12":"")}
                role="button" accessibilityLabel={c().label} accessibilityState={{selected:selected(),disabled:busy()}}
                activeStyle={busy()?undefined:sipPressStyle(false, 0.94)}
                style={{cursor:busy()?"default":"pointer",opacity:busy()?0.55:1,...sipButtonTransition()}} testID={p.prefix+"-"+c().id}
                onPress={()=>{
                  if(busy())return;
                  if(matched()){void recolorMatched(c().id);return;}
                  setHighlightColor(c().id);void save("color",c().id);
                }}>
                <View class={"p-0.5 rounded-full border-2 "+(selected()?"border-sip-dot":"border-transparent")}>
                  <View class="w-4 h-4 rounded-full border border-border" style={{backgroundColor:c().bg}}/>
                </View>
                <Text class={selected()?"text-[12px] leading-[19px] font-medium "+accent:muted}>{c().label}</Text>
              </View>;
            }}
            </Each>
            </View>
          </View>
        </If>
        <If when={panel()==="confirmDelete"&&Boolean(matched())}>
          <View class="p-1">
            <HighlightDeleteConfirmStrip
              busy={busy}
              testIDPrefix={p.prefix}
              onConfirm={()=>void removeMatched(true)}
              onCancel={()=>{if(!busy())show(null);}}
            />
          </View>
        </If>
        <If when={panel()==="note"}>
          <View class="gap-2 p-1.5" style={{width:328,maxWidth:"100%"}}>
            <Input
              testID={p.prefix+"-draft"}
              multiline
              autoFocus
              value={draft()}
              placeholder="写下想法，支持多行 Markdown…"
              onChange={e=>draft.set(e.value)}
              onContentSizeChange={e=>draftHeight.set(Math.max(72,Math.min(180,Math.ceil(e.size.height)+14)))}
              style={{height:draftHeight(),lineHeight:20}}
              class={"w-full rounded-lg border border-border/75 bg-background px-2.5 py-2 text-[12.5px] "+ink}
            />
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[10.5px] text-muted-foreground">支持 Markdown · 回车换行</Text>
              <SipButton label="保存" size="xs" variant="primary" testID={p.prefix+"-save"} loading={busy} disabled={()=>!matched()&&!draft().trim()} onPress={()=>save("note")}/>
            </View>
          </View>
        </If>
      </View>
    </If>
  </View>;
}

function HeaderSegment<T extends string>(p:{
  options:{id:T;label:string}[];
  value:()=>T;
  onSelect:(v:T)=>void;
  prefix:string;
}){
  return <View class="flex-row items-center rounded-lg p-0.5 bg-[#F3F1ED] dark:bg-[#2B2926]">
    <Each of={p.options}>{opt=>{
      const active=()=>p.value()===opt().id;
      return <View role="button" testID={`${p.prefix}-${opt().id}`}
        activeStyle={sipPressStyle(false, 0.96)}
        style={{cursor:"pointer",...sipColorTransition(120)}}
        class={`rounded-md px-2 py-0.5 ${active()?"bg-white dark:bg-[#46433E] shadow-xs":"hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"}`}
        onPress={()=>{if(!active())p.onSelect(opt().id);}}>
        <Text class={`text-[11.5px] leading-[16px] ${active()?"font-medium text-[#211E1A] dark:text-[#F4F1EC]":"text-[#767068] dark:text-[#A9A39A]"}`}>
          {opt().label}
        </Text>
      </View>;
    }}</Each>
  </View>;
}

export function SelectionTranslation(){
  const adding=signal(false),savingQuote=signal(false),savingNote=signal(false),copied=signal(false);
  let copyTimer:ReturnType<typeof setTimeout>|undefined;
  cleanup(()=>{if(copyTimer)clearTimeout(copyTimer);});
  const resetCopied=()=>{if(copyTimer){clearTimeout(copyTimer);copyTimer=undefined;}copied.set(false);};
  const known=(word:string)=>!!vocabBook()?.words.some(w=>w.word.toLowerCase()===word.toLowerCase());
  async function add(p:Passage,word:string){
    if(!word||!translation()||adding()||known(word))return;
    adding.set(true);
    try{
      const {local,...src}=wordSource(p,translation());
      const book=await sipApi.addVocabWord({...src,word,meaning:translation()});
      vocabBook.set(book);notify("已加入生词本");
    }catch{notify("未能加入生词本，请重试","error");}
    finally{adding.set(false);}
  }
  return <>
    <If when={configuringTools()}>
      <SipDialog
        size="sm"
        title="选文工具栏"
        titleIcon={Settings}
        testID="tools-dialog"
        closeTestID="tools-close"
        onClose={()=>configuringTools.set(false)}
        footerLeft={<SipButton label="恢复默认" size="sm" variant="ghost" testID="tools-reset" onPress={resetTools}/>}
        footerRight={<SipButton label="完成" size="sm" testID="tools-done" variant="primary" onPress={()=>configuringTools.set(false)}/>}
      >
        <Scroll style={{height:356}}><SelectionSettings embedded/></Scroll>
      </SipDialog>
    </If>
    <If when={current()}>{snapshot=>{
      const raw=()=>snapshot().quote.quoteOrig;
      const word=()=>englishTerm(raw());
      const wordCount=()=>word()?word().split(/\s+/).filter(Boolean).length:0;
      const isSentenceText=()=>/[.!?。！？]$/.test(raw().trim());
      const canQuickSaveWord=()=>Boolean(word()&&wordCount()>=1&&wordCount()<=3&&!isSentenceText()&&target()==="zh-CN"&&translation());
      const canAnalyze=()=>isAnalyzableEnglishSentence(raw());
      const single=()=>canQuickSaveWord();
      const sourceLine=()=>[snapshot().quote.sourceAuthor,snapshot().quote.sourceTitle,snapshot().quote.timeLabel].filter(Boolean).join(" · ");
      const close=()=>{resetCopied();closeTranslation();};
      return <SipDialog
        size="md"
        title={t("selection.translateDialogTitle")}
        titleIcon={Languages}
        testID="selection-translation"
        closeTestID="translation-close"
        backdropTestID="translation-backdrop"
        backdropTone="light"
        onClose={close}
        headerExtra={
          <>
            <HeaderSegment
              prefix="translation-engine"
              options={[{id:"auto",label:"智能"},{id:"bilibili",label:"B站"},{id:"microsoft",label:"微软"},{id:"google",label:"Google"},{id:"google2",label:"G2"},{id:"ai",label:"AI"}]}
              value={engine}
              onSelect={v=>{resetCopied();engine.set(v);void translate(snapshot());}}
            />
            <HeaderSegment
              prefix="translation-target"
              options={[{id:"zh-CN",label:"中"},{id:"en",label:"英"}]}
              value={target}
              onSelect={v=>{resetCopied();target.set(v);void translate(snapshot());}}
            />
          </>
        }
        footerLeft={
          <>
            <If when={!pending()&&(!translation()||prefs.copy.enabled())}>
              <SipButton
                size="sm"
                variant="ghost"
                testID="translation-copy"
                icon={translation()?Copy:RefreshCw}
                label={()=>translation()?t("selection.copyTranslation"):t("selection.retry")}
                done={copied}
                doneLabel={t("common.copied")}
                onPress={async()=>{
                  if(!translation())return translate(snapshot());
                  try{
                    await Clipboard.write({text:translation()});
                    resetCopied();copied.set(true);
                    copyTimer=setTimeout(()=>copied.set(false),1600);
                    notify("已复制译文");
                  }catch{notify("无法复制译文","error");}
                }}
              />
            </If>
            <If when={Boolean(word())}>
              <PronounceButton word={word()} label="发音" />
            </If>
            <If when={canAnalyze()}>
              <SipButton
                size="sm"
                variant={analysisResult() ? "secondary" : "ghost"}
                testID="translation-analyze"
                icon={GitBranch}
                label={analysisResult() ? "已拆解" : "长难句拆解"}
                loading={analyzing}
                loadingLabel="拆解中…"
                onPress={() => void runInlineAnalysis(snapshot())}
              />
            </If>
            <If when={snapshot().quote.sourceKind==="book"&&prefs.note.enabled()&&!!translation()}>
              <SipButton
                size="sm"
                variant="ghost"
                icon={PenLine}
                label="存笔记"
                loading={savingNote}
                loadingLabel="保存中…"
                onPress={async()=>{
                  const p=snapshot();
                  savingNote.set(true);
                  try{if(await collect(p,"note","amber",translation())&&current()===p)close();}
                  finally{savingNote.set(false);}
                }}
              />
            </If>
          </>
        }
        footerRight={
          <>
            <If when={prefs.lookup.enabled() && /[a-zA-Z]/.test(raw())}>
              <SipButton
                size="sm"
                testID="translation-vocab"
                icon={BookOpen}
                variant={()=>prefs.quote.enabled()?"secondary":"primary"}
                label={()=>single()?"加入生词本":"选词收藏"}
                loading={adding}
                loadingLabel="加入中…"
                done={()=>Boolean(single()&&known(word()))}
                doneLabel="已加入生词本"
                disabled={()=>pending()||Boolean(single()&&known(word()))}
                onPress={()=>{
                  const p=snapshot();
                  if(single())return add(p,word());
                  const src=wordSource(p,target()==="zh-CN"?translation():undefined);
                  const selected=raw();
                  close();openWordCard({...src,choices:selected});
                }}
              />
            </If>
            <If when={prefs.quote.enabled()}>
              <SipButton
                size="sm"
                variant="primary"
                icon={Bookmark}
                label={t("selection.quote")}
                testID="translation-quote"
                loading={savingQuote}
                loadingLabel="收藏中…"
                disabled={pending}
                onPress={async()=>{
                  const p=snapshot();
                  savingQuote.set(true);
                  try{
                    if(await collect({...p,quote:{...p.quote,quoteZh:target()==="zh-CN"?translation():p.quote.quoteZh}},"quote")&&current()===p)close();
                  }finally{savingQuote.set(false);}
                }}
              />
            </If>
          </>
        }
      >
        <Scroll style={{height:Math.min(320,88+Math.ceil((raw().length+translation().length)/28)*24+(dictPreview()?56:0)+(analysisResult()?136:0))}}>
          <View selectable class="gap-3">
            <View class="rounded-xl bg-muted px-3.5 py-2.5 gap-1.5">
              <Text class="text-[13.5px] leading-[21px] text-[#6B665F] dark:text-[#AAA49B]">{raw()}</Text>
              <If when={Boolean(dictPreview()?.phonetic||dictPreview()?.meaning)}>
                <View class="flex-row flex-wrap items-baseline gap-2 pt-1.5 border-t border-border/60">
                  <View class="rounded bg-card px-1.5 py-0.5 border border-border/60">
                    <Text class="text-[10px] font-medium text-sip-accent">离线词典</Text>
                  </View>
                  <If when={Boolean(dictPreview()?.phonetic)}>
                    <Text class="text-[11px] font-mono text-muted-foreground">/{dictPreview()!.phonetic}/</Text>
                  </If>
                  <If when={Boolean(dictPreview()?.meaning)}>
                    <Text class="flex-1 min-w-[140px] text-[12px] leading-[18px] text-foreground/85 line-clamp-2">{dictPreview()!.meaning}</Text>
                  </If>
                </View>
              </If>
            </View>
            <If when={pending()} else={
              <Text class={"text-[16.5px] leading-[27px] px-0.5 "+(translation()?ink:"text-[14px] text-[#847E76] dark:text-[#9E988E]")}>
                {translation()||"暂时无法翻译，可切换引擎或点击重试。"}
              </Text>
            }>
              <View class="flex-row items-center gap-2 px-0.5 py-1">
                <SipSpinner size={14} color={SIP_ACCENT.mark} trackColor="rgba(233,111,26,0.22)"/>
                <Text class="text-[14px] text-[#7D776F] dark:text-muted-foreground">正在翻译…</Text>
              </View>
            </If>
            <If when={Boolean(analysisError())}>
              <Text class="text-[12px] text-destructive px-0.5">{analysisError()}</Text>
            </If>
            <If when={analysisResult()}>
              {ar => (
                <View class="rounded-xl bg-[#FAF8F5] dark:bg-[#24221F] border border-border/75 px-3.5 py-2.5 gap-2">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="text-[11.5px] font-semibold text-foreground/85">长难句语法结构</Text>
                    <If when={Boolean(ar().engineLabel)}>
                      <Text class="text-[10.5px] text-muted-foreground">{ar().engineLabel}</Text>
                    </If>
                  </View>
                  <If when={Boolean(ar().trunk)}>
                    <View class="rounded-lg bg-card border border-border/60 px-2.5 py-1.5 gap-0.5">
                      <Text class="text-[10.5px] font-medium text-sip-accent">主干</Text>
                      <Text class="text-[12.5px] leading-[19px] text-foreground">{ar().trunk}</Text>
                      <If when={Boolean(ar().trunkZh)}>
                        <Text class="text-[11.5px] leading-[17px] text-muted-foreground">{ar().trunkZh}</Text>
                      </If>
                    </View>
                  </If>
                  <If when={(ar().chunks?.length??0)>0}>
                    <View class="flex-row flex-wrap gap-1.5">
                      <Each of={ar().chunks.slice(0,8)}>
                        {ch=>(
                          <View class={ch().isTrunk?"rounded-md bg-amber-500/12 border border-amber-500/30 px-2 py-1":"rounded-md bg-card border border-border/60 px-2 py-1"}>
                            <Text class="text-[11px] font-medium text-foreground">{ch().text}</Text>
                            <Text class="text-[10px] text-muted-foreground">{ch().role}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                  <If when={Boolean(ar().summary)}>
                    <Text class="text-[11.5px] leading-[18px] text-muted-foreground">{ar().summary}</Text>
                  </If>
                </View>
              )}
            </If>
          </View>
        </Scroll>
        <If when={Boolean(sourceLine())}>
          <Text class="text-[11.5px] leading-[17px] text-[#857F77] dark:text-[#9E988E] line-clamp-2">{sourceLine()}</Text>
        </If>
      </SipDialog>;
    }}</If>
  </>;
}
