/**
 * [INPUT]: PinterestAccount 提供本机会话状态。DiscoverView 提供范围、目录、输入和链接动作。appStore 提供订阅计数和侧栏。
 * [OUTPUT]: 栏目区提供 Pinterest 图库直达入口。DiscoverHeader 固定跨平台搜索、已配置 EveryInfra 时的零前缀快捷入口和统一轻胶囊栏目入口。向 SipShell 注册查找与清空。
 * [POS]: 输入法组字只更新输入框。提交、预览和订阅是三个独立动作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, signal, Text, View, type InputRef } from "nsh";
import { Input } from "nsh/base";
import {
  subscribedShows, obsidianSources, openSettingsPage, openSingleUrlInReader,
  personalFeeds, qiaomuSources, sidebarVisible, sipSettings,
} from "../store/appStore";
import type { SocialConfigStatus } from "../types";
import { classifyClipboardUrl } from "../utils/format";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { bilibiliAuth } from "./BilibiliLoginDialog";
import { pinterestSessionActive } from "./PinterestAccount";
import { DiscoverScopeBar, isDiscoverLink, scopePlaceholder, type DiscoverSearchScope } from "./DiscoverScopeBar";
import { ArrowLeft, FolderOpen, Ico, Link2, PanelLeftOpen, Search, X } from "./Icons";
import { showFolderDialog } from "./SettingsObsidianPanel";
import { SipButton } from "./SipButton";
import { isMacPlatform, SipTooltip } from "./SipTooltip";
import { tedAuth } from "./TedLoginDialog";
import { youtubeSignedIn } from "./YouTubeLoginDialog";

const EVERYINFRA_QUICK_SCOPES: { id: DiscoverSearchScope; label: string }[] = [
  { id: "web", label: "全网" },
  { id: "news", label: "新闻" },
  { id: "scholar", label: "学术" },
  { id: "xiaohongshu", label: "小红书" },
  { id: "telegram", label: "Telegram" },
  { id: "threads", label: "Threads" },
  { id: "substack", label: "Substack" },
  { id: "medium", label: "Medium" },
];

export type DiscoverTab = "overview" | "books" | "media" | "social" | "qiaomu" | "wechat" | "blogs" | "manage";

export interface DiscoverFinder {
  focus: () => void;
  cancel: () => boolean;
}

interface HeaderProps {
  tab: () => DiscoverTab;
  select: (tab: DiscoverTab) => void;
  blogs: () => number;
  query: () => string;
  change: (value:string) => void;
  composing: (value:string) => void;
  submit: () => void;
  searching: () => boolean;
  preview: () => void;
  subscribe: () => void;
  subscribing: () => boolean;
  scope: () => DiscoverSearchScope;
  setScope: (scope:DiscoverSearchScope) => void;
  config: () => SocialConfigStatus | null;
  register: (finder:DiscoverFinder | null) => void;
}

export function DiscoverHeader(props: HeaderProps) {
  const mac = isMacPlatform();
  const focused = signal(false);
  let field: InputRef | null = null;
  let composing = false;
  const link = computed(() => isDiscoverLink(props.query(), props.scope()));
  const filled = () => !!props.query().trim();
  const searching = () => filled() && !link();
  const count = computed(() => obsidianSources().length + personalFeeds().length + subscribedShows().length);
  const focus = () => field?.focus();
  const clear = () => {
    if (!props.query() || composing) return false;
    props.change("");
    return true;
  };
  props.register({focus, cancel:clear});
  cleanup(()=>props.register(null));

  function select(tab: DiscoverTab) {
    if (filled()) clear();
    field?.blur();
    props.select(tab);
  }
  function Tab(propsTab: { id:DiscoverTab | "pinterest"; label:string; count?:number }) {
    const active = () => props.scope() === "pinterest" ? propsTab.id === "pinterest" : props.tab() === propsTab.id;
    function openTab() {
      if (propsTab.id !== "pinterest") return select(propsTab.id);
      clear();
      props.setScope("pinterest");
    }
    return (
      <View testID={`discover-tab-${propsTab.id}`} role="button"
        accessibilityLabel={propsTab.label} accessibilityState={{selected:active()}}
        onPress={openTab} style={{cursor:"pointer",height:28}}
        class={active()
          ? "flex-row items-center gap-1 rounded-md border border-border bg-card px-2.5 active:opacity-75"
          : "flex-row items-center gap-1 rounded-md border border-transparent px-2.5 hover:bg-accent active:opacity-75"}>
        <Text class={active()?"text-[12.5px] font-semibold text-foreground":"text-[12.5px] font-medium text-muted-foreground"}>{propsTab.label}</Text>
        <If when={!!propsTab.count}><Text class="text-[11px] tabular-nums text-muted-foreground">{propsTab.count}</Text></If>
      </View>
    );
  }
  return (
    <View testID="discover-header" class="border-b border-border bg-background px-6 items-center">
      <View desktop={{windowDrag:true}} style={{height:mac ? 28 : 12}} class="w-full"/>
      <View class="w-full gap-2" style={{maxWidth:1040}}>
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-row items-center gap-2 flex-1 min-w-0">
            <If when={!sidebarVisible()}>
              <View testID="discover-navigation" role="button" accessibilityLabel={t("common.expandSidebar")}
                onPress={()=>sidebarVisible.set(true)} tooltip={<SipTooltip label={()=>t("common.expandSidebar")}/>}
                style={{height:30,width:30,cursor:"pointer"}} class="rounded-lg items-center justify-center hover:bg-accent active:opacity-75">
                <Ico icon={PanelLeftOpen} size={16} class="text-muted-foreground"/>
              </View>
            </If>
            <Text class="text-[21px] font-semibold text-foreground line-clamp-1">{t("discover.title")}</Text>
            <If when={searching() || props.tab()!=="overview"}>
              <View testID="discover-back-overview-btn" role="button"
                accessibilityLabel={t(searching()?"discover.backSearch":"discover.backToFeatured")}
                onPress={()=>searching()?clear():select("overview")}
                style={{cursor:"pointer",height:28}} class="flex-row items-center gap-1 rounded-lg px-2 hover:bg-secondary active:opacity-75">
                <Ico icon={ArrowLeft} size={13} class="text-muted-foreground"/>
                <Text class="text-[12px] text-muted-foreground line-clamp-1">{t(searching()?"discover.backSearch":"discover.backToFeatured")}</Text>
              </View>
            </If>
          </View>
          <View class="flex-row items-center gap-2">
            <SipButton testID="discover-tab-manage" label={()=>`${t("discover.tabSubscribed")} ${count()}`}
              variant={props.tab()==="manage"&&!searching()?"primary":"ghost"} size="sm"
              onPress={()=>select(props.tab()==="manage"&&!searching()?"overview":"manage")}/>
            <SipButton testID="discover-folder" label={()=>t("discover.folder")} icon={FolderOpen}
              variant="secondary" size="sm" onPress={()=>showFolderDialog()}/>
          </View>
        </View>
        <View testID="discover-search-bar" class={`flex-row items-center gap-2 rounded-xl border bg-card pl-2 pr-2 ${focused()?"border-sip-accent":"border-border"}`}
          style={{height:40}}>
          <If when={!link()}>
            <DiscoverScopeBar pinterestSignedIn={pinterestSessionActive} scope={props.scope} onSelectScope={props.setScope} socialConfig={props.config}
              youtubeSignedIn={()=>Boolean(youtubeSignedIn())} bilibiliSignedIn={()=>Boolean(bilibiliAuth()?.signedIn)}
              tedSignedIn={()=>Boolean(tedAuth()?.signedIn)} showSocial={()=>sipSettings().showSocial!==false}
              onOpenSettings={()=>openSettingsPage("social")}/>
            <View style={{height:16,width:1}} class="bg-border"/>
          </If>
          <Ico icon={link()?Link2:Search} size={15} class={link()?SIP_ACCENT.text:"text-muted-foreground"}/>
          <View class="flex-1 min-w-0">
            <Input testID="discover-search-input" ref={ref=>{field=ref;}}
              accessibilityLabel={t("discover.allSearch")} value={props.query()}
              placeholder={props.scope()==="all"?t("discover.searchInput"):scopePlaceholder(props.scope(),sipSettings().showSocial!==false)}
              onFocus={()=>focused.set(true)} onBlur={()=>{ focused.set(false); composing=false; }}
              onCompositionChange={e=>{
                const was = composing;
                composing=e.composing;
                if (was && !composing) props.change(props.query());
              }}
              onChange={e=>composing?props.composing(e.value):props.change(e.value)}
              onSubmit={()=>{ if (!composing) link()?props.preview():props.submit(); }}
              class="w-full text-[14px] text-foreground"/>
          </View>
          <If when={!filled() && !focused()}>
            <View class="rounded-md border border-border px-1.5 py-0.5">
              <Text class="text-[11.5px] text-muted-foreground">{mac?"⌘F":"Ctrl F"}</Text>
            </View>
          </If>
          <If when={filled()}>
            <View testID="discover-search-clear" onPress={()=>{clear();focus();}} role="button"
              accessibilityLabel={t("common.clearSearch")} tooltip={<SipTooltip label={()=>t("common.clearSearch")} shortcut="Esc"/>}
              style={{width:28,height:28,cursor:"pointer"}} class="rounded-lg items-center justify-center hover:bg-accent active:opacity-75">
              <Ico icon={X} size={15} class="text-muted-foreground"/>
            </View>
          </If>
          <If when={searching()}>
            <SipButton testID="discover-submit" size="sm" variant="primary" label={()=>t("discover.searchAction")}
              loadingLabel={t("discover.searchWorking")} loading={props.searching} onPress={props.submit}/>
          </If>
          <If when={link()}>
            <View class="flex-row items-center gap-1.5">
              <If when={classifyClipboardUrl(props.query().trim())?.kind==="single_post"}>
                <SipButton testID="discover-link-clip-btn" size="sm" variant="accent" label={()=>t("discover.readPost")}
                  onPress={()=>{const url=props.query().trim();clear();void openSingleUrlInReader(url);}}/>
              </If>
              <SipButton testID="discover-link-preview-btn" size="sm" variant="secondary" label={()=>t("discover.preview")} onPress={props.preview}/>
              <SipButton testID="discover-link-subscribe-btn" size="sm" variant="primary" label={()=>t("discover.subscribe")}
                loadingLabel={t("discover.subscribing")} loading={props.subscribing} onPress={props.subscribe}/>
            </View>
          </If>
        </View>
        <If when={Boolean(props.config()?.everyinfraConfigured) && !link()}>
          <View testID="discover-everyinfra-quickbar" class="flex-row flex-wrap items-center gap-1.5">
            <Each of={EVERYINFRA_QUICK_SCOPES}>
              {(chip) => {
                const active = () => props.scope() === chip().id;
                return (
                  <View
                    testID={`discover-ei-chip-${chip().id}`}
                    role="button"
                    accessibilityLabel={chip().label}
                    accessibilityState={{ selected: active() }}
                    onPress={() => {
                      props.setScope(active() ? "all" : chip().id);
                      focus();
                    }}
                    style={{ cursor: "pointer", height: 24 }}
                    class={
                      active()
                        ? "flex-row items-center rounded-full border border-transparent bg-primary px-2.5 active:opacity-75"
                        : "flex-row items-center rounded-full border border-border bg-card px-2.5 hover:bg-accent active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-primary-foreground"
                          : "text-[11.5px] text-muted-foreground"
                      }
                    >
                      {chip().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
        <If when={!searching()} else={<View style={{height:2}}/>}>
          <View class="flex-row flex-wrap items-center gap-1 pb-2.5">
            <Tab id="overview" label={t("discover.tabFeatured")}/>
            <Tab id="books" label={t("discover.tabBooks")}/>
            <Tab id="media" label={t("discover.tabMedia")}/>
            <If when={sipSettings().showSocial!==false}><Tab id="social" label={t("discover.tabSocial")}/></If>
            <If when={sipSettings().showSocial!==false}><Tab id="pinterest" label={t("pinterest.shortcut")}/></If>
            <Tab id="qiaomu" label={t("nav.featured")} count={qiaomuSources().length}/>
            <Tab id="wechat" label={t("discover.tabWechat")}/>
            <Tab id="blogs" label={t("discover.tabBlogs")} count={props.blogs()}/>
          </View>
        </If>
      </View>
    </View>
  );
}
