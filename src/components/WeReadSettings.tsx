/**
 * [INPUT]: 微信读书状态、单书策略、密钥与同步接口、SipButton。
 * [OUTPUT]: WeReadSettings 同时用于全局设置和书架弹窗。setBookMode 供右键菜单复用。
 * [POS]: 书单保留隐藏项供恢复。只改 Sip 本地策略，不修改云端书架。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, List, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { loadHighlights, notify } from "../store/appStore";
import { importLocalBookFolder, reloadWeReadStatus, reloadWeReadUploadAccount, weReadSendBookId, weReadStatus, weReadUploadAccount } from "../store/bookStore";
import { SipButton } from "./SipButton";

const text="text-[13px] text-[#28251F] dark:text-[#F3F1EB]";
const hint="text-[12px] leading-[19px] text-[#746F67] dark:text-[#B7B2AB]";
const field="h-8 px-3 rounded-lg bg-muted text-[12px] text-[#25231F] dark:text-white";
export const syncingWeRead = signal(false);
const changing = signal(false);

export async function setBookMode(id:string,mode:"active"|"paused"|"hidden"){
  if(changing())return;
  changing.set(true);
  try {
    const {bookModes}=await sipApi.setWeReadMode(id,mode);
    const st=weReadStatus();
    if(st)weReadStatus.set({...st, bookModes, booksCount:st.books.filter(b=>bookModes?.[b.bookId]!=="hidden").length});
    notify(mode==="hidden"?"已在 Sip 隐藏并暂停同步":mode==="paused"?"已暂停同步，保留现有笔记":"已恢复，下次同步时更新");
  }catch(e){notify("未能更改同步设置 "+String(e),"error");}
  finally{changing.set(false);}
}
export async function syncShelf(){
  if(syncingWeRead())return;
  syncingWeRead.set(true);
  try {
    const res=await sipApi.syncWeRead(40);
    weReadStatus.set(res.status);
    void loadHighlights();
    notify(`书架 ${res.status.booksCount} 本 · 本次更新 ${res.syncedBooksDetail} 本的笔记`);
  }catch(e){notify("同步失败 "+String(e),"error");}
  finally{syncingWeRead.set(false);}
}

export function WeReadSettings(){
  if(!weReadStatus())void reloadWeReadStatus();
  if(!weReadUploadAccount())void reloadWeReadUploadAccount();
  const key=signal(""), editing=signal(false), saving=signal(false);
  const filter=signal("all"), query=signal("");
  const st=weReadStatus;
  const mode=(id:string)=>st()?.bookModes?.[id]||"active";
  const list=computed(()=>{
    const q=query().trim().toLowerCase();
    return (st()?.books||[]).filter(b=>(filter()==="all"||mode(b.bookId)===filter()||
      (filter()==="local" && b.localBookId))&&(!q||(b.title+" "+b.author).toLowerCase().includes(q)));
  });
  async function save(){
    if(saving()||!key().trim())return;
    saving.set(true);
    try{
      weReadStatus.set(await sipApi.saveWeReadApiKey(key().trim()));
      key.set("");editing.set(false);
      notify("已保存密钥");
    }catch(e){notify(String(e),"error");}
    finally{saving.set(false);}
  }
  return <View class="gap-3" testID="weread-options">
    <View class="flex-row gap-3 items-center">
      <View class="flex-1 gap-1">
        <Text class="text-[15px] font-semibold text-[#26231D] dark:text-white">微信读书</Text>
        <Text class={hint}>同步书架、进度和笔记。不会下载或上传整本书。</Text>
      </View>
      <If when={st()?.configured}>
        <SipButton label="更换密钥" variant="ghost" onPress={()=>editing.update(v=>!v)}/>
        <SipButton label="立即同步" variant="primary" loading={syncingWeRead} loadingLabel="同步中…" onPress={syncShelf}/>
      </If>
    </View>
    <If when={!st()?.configured||editing()}>
      <View class="flex-row items-center gap-2">
        <View class="flex-1"><Input value={key()} masked placeholder="粘贴微信读书 API Key" onChange={e=>key.set(e.value)} onSubmit={save} class={field}/></View>
        <SipButton label="保存密钥" onPress={save} loading={saving} disabled={()=>!key().trim()}/>
      </View>
    </If>
    <View class="rounded-xl bg-[#F6F5F1] dark:bg-[#25241F] px-3 py-2 gap-1">
      <View class="flex-row items-center justify-between">
        <Text class={text}>书架 {st()?.booksCount||0} 本　笔记 {st()?.highlightsCount||0} 条　可读本地版 {st()?.matchedLocalCount||0} 本</Text>
        <SipButton label="导入本地书" size="xs" onPress={importLocalBookFolder}/>
      </View>
      <Text class={hint}>匹配到同名本地书后，可打开本地版，一起查看两边的笔记。</Text>
    </View>
    <View class="rounded-xl border border-border bg-card px-3 py-2.5 gap-1">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class={text}>网页传书登录态（扫码上传本地书）</Text>
          <Text class={hint}>
            {weReadUploadAccount()?.loggedIn
              ? `已登录：${weReadUploadAccount()?.name || weReadUploadAccount()?.vid}（与划线同步相互独立）`
              : "未登录。在书架右键书籍 →「发送到微信读书…」时可扫码登录。"}
          </Text>
        </View>
        <If
          when={Boolean(weReadUploadAccount()?.loggedIn)}
          else={
            <SipButton label="扫码登录" size="xs" variant="secondary" onPress={() => weReadSendBookId.set("__login__")} />
          }
        >
          <SipButton
            label="退出登录"
            size="xs"
            variant="ghost"
            onPress={async () => {
              await sipApi.wereadUploadLogout();
              weReadUploadAccount.set({ loggedIn: false, vid: "", name: "" });
              notify("已退出微信读书网页传书登录");
            }}
          />
        </If>
      </View>
    </View>
    <If when={!!st()?.books.length}>
      <View class="flex-row items-center flex-wrap gap-1">
        <Each of={[["all","全部"],["paused","已暂停"],["hidden","已隐藏"],["local","有本地版"]]}>{opt=>
          <SipButton testID={"wr-filter-"+opt()[0]} label={opt()[1]} size="xs" variant={()=>filter()===opt()[0]?"accent":"ghost"} onPress={()=>filter.set(opt()[0])}/>
        }</Each>
        <View class="flex-1" style={{minWidth:130}}><Input class={field} placeholder="搜索书名或作者" value={query()} onChange={e=>query.set(e.value)}/></View>
      </View>
      <Text class={hint}>暂停保留已有笔记；隐藏会暂停同步，可在「已隐藏」恢复。</Text>
      <View style={{height:250}}>
        <If when={!!list().length} else={<Text class={hint}>此处暂无书籍</Text>}>
          <List class="flex-1" each={list()} estimatedItemSize={58} keyExtractor={b=>b.bookId}>
            {b=><View class="flex-row items-center gap-2 border-b border-border" style={{height:58}}>
              <View class="flex-1 min-w-0 gap-1">
                <Text class={text+" line-clamp-1"}>{b().title}</Text>
                <Text class={hint+" line-clamp-1"}>{b().author}{b().localBookId?"　·　有本地版":""}</Text>
              </View>
              <If when={mode(b().bookId)!=="hidden"}>
                <SipButton testID={"wr-pause-"+b().bookId} size="xs" variant="ghost" disabled={changing}
                  label={()=>mode(b().bookId)==="paused"?"恢复同步":"暂停同步"} onPress={()=>setBookMode(b().bookId,mode(b().bookId)==="paused"?"active":"paused")}/>
              </If>
              <SipButton testID={"wr-hide-"+b().bookId} size="xs" disabled={changing} label={()=>mode(b().bookId)==="hidden"?"恢复到书架":"隐藏"}
                onPress={()=>setBookMode(b().bookId,mode(b().bookId)==="hidden"?"active":"hidden")}/>
            </View>}
          </List>
        </If>
      </View>
    </If>
  </View>;
}
