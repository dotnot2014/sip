/**
 * [INPUT]: posterDraft、Sip 海报偏好、JokaCanvas、JokaThemes、ArtControls、SipDialog、内存 PNG 与 NSH 图片剪贴板。
 * [OUTPUT]: PosterModal 展示 48 个模板、离线回退霞鹜文楷出图提示、复制图片和保存 PNG。无浏览器宿主用 PosterOptions 注入渲染器。
 * [POS]: 各金句入口共用。仅手动保存或开启自动保存后关闭时写入最后一张。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, effect, Image, Scroll, signal, Text, untracked, View } from "nsh";
import { sipApi } from "../api/client";
import { notify, notifyFileSaved, posterDraft, sipSettings } from "../store/appStore";
import type { PosterResult } from "../types";
import { Copy, Download } from "./Icons";
import { createJokaCanvas } from "./JokaCanvas";
import { jokaThemes } from "./JokaThemes";
import { ArtFonts, ArtRatio, ArtToggle } from "./ArtControls";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

const shelves = [
  {name:"精选",ids:["dappled-washi","forest","duo","silk-gallery","keynote-spotlight","verse","washi","halo","klein","magazine-editorial","midnight-slip","caramel"]},
  {name:"纸张",ids:["gallery","bookpage","letterpress","notebook","broadsheet","tategaki","calendar","placard","calendar-prism","instant","placard-ribbon","polaroid"]},
  {name:"光影",ids:["obsidian","monolith","aurora-mist","aurora-night","aurora-dawn","cinema","vermilion","spotlight-card","museum-gold","chat-grid","sunset-silk","vinyl"]},
  {name:"创意",ids:["swiss","apple-note","ticket","chat","terminal","acid-zine","magazine-cover","swiss-poster","bauhaus-cobalt","acid-neon-zine","stub","receipt-memo"]},
].map(group=>({...group,items:group.ids.map(id=>jokaThemes.find(t=>t.id===id)!)}));
const caption="text-[12px] font-medium text-[#756F66] dark:text-[#B1ADA6]";
export interface PosterOptions {
  renderPoster?: typeof sipApi.renderPoster;
}
export function PosterModal(props: PosterOptions) {
  const canvas=createJokaCanvas();
  const Host=canvas.Host;
  const render=props.renderPoster ?? canvas.render;
  const shelf=signal(0);
  const theme=signal("forest"), font=signal("auto"), ratio=signal("3:4"), logo=signal(true), showContext=signal(true);
  const result=signal<PosterResult|null>(null), path=signal(""), error=signal("");
  const saving=signal(false), copying=signal(false), copied=signal(false);
  const size=signal({width:380,height:510});
  const display=()=>{
    const aspect=(result()?.height||1440)/1080;
    const width=Math.max(10,Math.min(size().width-40,(size().height-40)/aspect));
    return {width,height:width*aspect};
  };
  let seq=0;
  let latest: Promise<PosterResult> | undefined;
  const writes = new WeakMap<PosterResult,Promise<{filePath:string}>>();
  async function save(image:PosterResult) {
    if (writes.has(image)) return;
    const op=sipApi.savePoster(image.dataUri);
    writes.set(image,op);
    if(image===result()) saving.set(true);
    try{
      const saved=await op;
      if(image===result()) path.set(saved.filePath);
      notifyFileSaved("海报已保存至 "+saved.filePath, saved.filePath);
    }catch(e){
      writes.delete(image);
      notify("保存海报失败 "+String(e),"error");
    }finally{ if(image===result())saving.set(false); }
  }
  async function copy(){
    const image=result();
    if(!image || copying())return;
    copying.set(true);
    try{
      await Clipboard.writeImage(image.dataUri);
      if(image===result())copied.set(true);
      setTimeout(()=>copied.set(false),1600);
    }catch{ notify("复制失败，请保存图片后重试","error"); }
    finally{ copying.set(false); }
  }
  function refresh(){
    const draft=posterDraft();
    const current=++seq;
    result.set(null); error.set(""); path.set(""); copied.set(false); saving.set(false);
    if(!draft)return;
    const op=render({...draft,theme:theme(),ratio:ratio(),showLogo:logo(),fontId:font(),showContext:showContext()});
    latest=op;
    void op.then(image=>{if(current===seq)result.set(image);},
      reason=>{if(current===seq)error.set(String(reason));});
  }
  effect(()=>{
    const draft=posterDraft();
    untracked(()=>{
      const previous=latest;
      latest=undefined;
      if(previous && sipSettings().posterAutoSave) {
        void previous.then(save,()=>notify("最后一张海报未生成，无法自动保存","error"));
      }
      if(draft) {
        shelf.set(0);
        theme.set(/^[\x20-\x7e\s]+$/.test(draft.quoteOrig)?"forest":"dappled-washi");font.set("auto");
        ratio.set(sipSettings().posterRatio||"3:4");
        logo.set(sipSettings().posterShowLogo!==false);
        showContext.set(Boolean(draft.contextBefore||draft.contextAfter));
      }
      refresh();
    });
  });
  return <>
    <Host/>
    <SipDialog
      open={!!posterDraft()}
      onClose={()=>posterDraft.set(null)}
      title="金句海报"
      testID="poster-studio"
      closeTestID="poster-close"
      backdropTone="dark"
      width={850}
      height={708}
      maxWidth="96%"
      maxHeight="94%"
      bodyClass="flex-1 min-h-0 flex-row"
      footerLeft={
        <View class="gap-0.5">
          <Text class={caption}>{result()?"PNG  ·  1080 × "+result()!.height:""}</Text>
          <Text class="text-[11px] text-[#807A72]">
            {path()
              ? result()?.fallbackFont
                ? "已保存 · 当前离线已暂用霞鹜文楷出图"
                : "已保存"
              : result()?.fallbackFont
                ? "当前离线或字体未缓存，已暂用霞鹜文楷出图"
                : sipSettings().posterAutoSave
                  ? "关闭时保存最后一张"
                  : "仅预览，未自动保存"}
          </Text>
        </View>
      }
      footerRight={
        <>
          <If when={!!path()}><SipButton variant="ghost" label="打开图片" onPress={()=>void sipApi.openSystemPath(path()).catch(()=>notify("无法打开图片","error"))}/></If>
          <SipButton testID="poster-save" icon={Download} label="保存图片" done={()=>!!path()} doneLabel="已保存"
            loading={saving} disabled={()=>!result()||!!path()} onPress={()=>result()&&save(result()!)}/>
          <SipButton testID="poster-copy" icon={Copy} label="复制图片" variant="primary" done={copied} doneLabel="已复制"
            loading={copying} disabled={()=>!result()} onPress={copy}/>
        </>
      }
    >
        <View class="flex-1 items-center justify-center bg-[#F3F2EF] dark:bg-[#12110F]" onLayout={e=>size.set(e.bounds.size)}>
          <If when={result()} else={
            <View class="items-center p-6 gap-3">
              <Text class="text-[13px] text-[#897E74]">{error()||"正在排版…"}</Text>
              <If when={!!error()}><SipButton label="重试" onPress={refresh}/></If>
            </View>
          }>
            {img=><View class="shadow-lg"><Image testID="poster-image" src={img().dataUri} style={display()} class="object-contain"/></View>}
          </If>
        </View>
        <Scroll style={{width:338}} contentClass="p-4 gap-4">
          <View class="gap-2.5">
            <View class="flex-row rounded-lg p-0.5 bg-muted">
              <Each of={shelves}>{(group,i)=>
                <View testID={"poster-group-"+i()} role="button" style={{height:27,cursor:"pointer"}}
                  class={shelf()===i()?"flex-1 items-center justify-center rounded-md bg-white dark:bg-[#47433D]":"flex-1 items-center justify-center rounded-md hover:bg-black/[0.04]"}
                  onPress={()=>shelf.set(i())}>
                  <Text class={shelf()===i()?"text-[12px] font-medium text-foreground":"text-[12px] text-[#736F68] dark:text-[#ABA69F]"}>{group().name}</Text>
                </View>
              }</Each>
            </View>
            <View class="flex-row flex-wrap gap-2">
              <Each of={shelves[shelf()].items}>{t=>
                <View testID={"poster-"+(t().id==="washi"?"ink":t().id)} role="button"
                  style={{width:70,cursor:"pointer"}} onPress={()=>{theme.set(t().id);refresh();}}
                  class="items-center gap-1">
                  <View class={theme()===t().id?"rounded-lg border-2 border-sip-dot/40 p-0.5":"rounded-lg border-2 border-transparent p-0.5 hover:border-black/10"}>
                    <Image src={t().image} style={{width:62,height:83}} class="rounded object-cover"/>
                  </View>
                  <Text class={theme()===t().id?"text-[11px] font-medium text-sip-accent":"text-[11px] text-[#57524A] dark:text-[#C6C1BA]"}>{t().name}</Text>
                </View>
              }</Each>
            </View>
          </View>
          <View class="gap-2">
            <Text class={caption}>字体</Text>
            <ArtFonts value={font} change={v=>{font.set(v);refresh();}}/>
          </View>
          <View class="flex-row items-center justify-between">
            <Text class={caption}>比例</Text>
            <ArtRatio value={ratio} change={v=>{ratio.set(v);refresh();}}/>
          </View>
          <If when={Boolean(posterDraft()?.contextBefore || posterDraft()?.contextAfter)}>
            <ArtToggle label="显示原文语境" id="poster-context" value={showContext} change={v=>{showContext.set(v);refresh();}}/>
          </If>
          <ArtToggle label="显示 Sip 标志" id="poster-logo" value={logo} change={v=>{logo.set(v);refresh();}}/>
        </Scroll>
    </SipDialog></>;
}
