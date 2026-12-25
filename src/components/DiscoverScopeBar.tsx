/**
 * [INPUT]: format 识别链接。i18n 提供 Pinterest 搜图提示。depends on nsh primitives (Scroll, signal, Text, View), SocialConfigStatus, SHOW_XHS_UI_ENTRY, Popup/SipPopoverCard, DiscoverPrimitives(chunkRows), Icons, and SIP_ACCENT
 * [OUTPUT]: 注册 Pinterest 图片搜索与 pin: 前缀。exports DiscoverSearchScope, SCOPE_PREFIX_MAP, parseScopePrefix, buildOrderedScopes (hides EveryInfra-only scopes when unconfigured), scopePlaceholder, scopeSupportsContent, and DiscoverScopeBar (compact search-input prefix dropdown separating connected, public, and unauthenticated platforms)
 * [POS]: Mounted inline inside the left side of the unified search bar in DiscoverView to scope live account & content search without adding extra pill rows or layout jitter
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Scroll, signal, Text, View } from "nsh";
import { looksLikeLink } from "../utils/format";
import { t } from "../utils/i18n";
import type { SocialConfigStatus } from "../types";
import { SHOW_XHS_UI_ENTRY } from "../utils/socialMeta";
import { SIP_ACCENT } from "../utils/tokens";
import { chunkRows } from "./DiscoverPrimitives";
import { Check, ChevronDown, ChevronRight, Ico, Settings } from "./Icons";
import { Popup, popupAnchor, SipPopoverCard } from "./Popup";

export type DiscoverSearchScope =
  | "all"
  | "x"
  | "weibo"
  | "jike"
  | "zhihu"
  | "wechat"
  | "bilibili"
  | "youtube"
  | "ted"
  | "pinterest"
  | "reddit"
  | "github"
  | "hn"
  | "bluesky"
  | "xiaohongshu"
  | "web"
  | "news"
  | "scholar"
  | "telegram"
  | "threads"
  | "substack"
  | "medium"
  | "blogs";

export interface DiscoverScopeOption {
  id: DiscoverSearchScope;
  label: string;
  shortPrefix: string;
  connected: boolean;
  requiresAuth: boolean;
  supportsContent: boolean;
  isSocialPlatform: boolean;
}

export const SCOPE_PREFIX_MAP: Record<string, DiscoverSearchScope> = {
  "x:": "x",
  "tw:": "x",
  "twitter:": "x",
  "wb:": "weibo",
  "weibo:": "weibo",
  "微博:": "weibo",
  "jk:": "jike",
  "jike:": "jike",
  "即刻:": "jike",
  "zh:": "zhihu",
  "zhihu:": "zhihu",
  "知乎:": "zhihu",
  "wx:": "wechat",
  "wechat:": "wechat",
  "公众号:": "wechat",
  "bili:": "bilibili",
  "b:": "bilibili",
  "b站:": "bilibili",
  "yt:": "youtube",
  "youtube:": "youtube",
  "ted:": "ted",
  "r:": "reddit",
  "pin:": "pinterest",
  "pinterest:": "pinterest",
  "reddit:": "reddit",
  "gh:": "github",
  "github:": "github",
  "hn:": "hn",
  "bsky:": "bluesky",
  "bluesky:": "bluesky",
  "xhs:": "xiaohongshu",
  "xiaohongshu:": "xiaohongshu",
  "小红书:": "xiaohongshu",
  "web:": "web",
  "全网:": "web",
  "news:": "news",
  "新闻:": "news",
  "scholar:": "scholar",
  "学术:": "scholar",
  "论文:": "scholar",
  "tg:": "telegram",
  "telegram:": "telegram",
  "threads:": "threads",
  "substack:": "substack",
  "medium:": "medium",
  "blog:": "blogs",
  "blogs:": "blogs",
  "博客:": "blogs",
};

/** Parse keyboard shortcut prefix such as `x: 宝玉` or `gh: claude` */
export function parseScopePrefix(
  raw: string,
  everyinfraConfigured = false,
): { scope: DiscoverSearchScope; rest: string } | null {
  const trimmed = raw.trimStart();
  const match = trimmed.match(/^([a-zA-Z0-9\u4e00-\u9fff]+[:：])\s*(.*)$/);
  if (!match) return null;
  const key = match[1].replace("：", ":").toLowerCase();
  const scope = SCOPE_PREFIX_MAP[key];
  if (!scope) return null;
  if (scope === "xiaohongshu" && !SHOW_XHS_UI_ENTRY && !everyinfraConfigured) return null;
  return { scope, rest: match[2] ?? "" };
}

// -- 在 Pinterest 范围内，@用户名走作者搜索，避免被识别为 X 主页。 --
export function isDiscoverLink(raw: string, scope: DiscoverSearchScope) {
  if (scope === "pinterest" && raw.trimStart().startsWith("@")) return false;
  return looksLikeLink(raw);
}

export function scopeSupportsContent(
  scope: DiscoverSearchScope,
  everyinfraConfigured = false,
): boolean {
  if (
    scope === "hn" ||
    scope === "reddit" ||
    scope === "github" ||
    scope === "bilibili" ||
    scope === "youtube" ||
    scope === "ted" ||
    scope === "bluesky" ||
    scope === "wechat" ||
    scope === "web" ||
    scope === "news" ||
    scope === "scholar" ||
    scope === "telegram" ||
    scope === "threads" ||
    scope === "substack" ||
    scope === "medium"
  ) {
    return true;
  }
  return (
    everyinfraConfigured &&
    (scope === "x" || scope === "weibo" || scope === "zhihu" || scope === "xiaohongshu")
  );
}

export function scopePlaceholder(scope: DiscoverSearchScope, showSocial: boolean): string {
  switch (scope) {
    case "x":
      return "搜 X 博主或粘贴推文链接…";
    case "weibo":
      return "搜微博博主、超话或粘贴链接…";
    case "jike":
      return "搜即友昵称或圈子…";
    case "zhihu":
      return "搜知乎答主或专栏…";
    case "wechat":
      return "搜公众号、文章或粘贴链接…";
    case "bilibili":
      return "搜 B 站 UP 主或视频…";
    case "youtube":
      return "搜 YouTube 频道或视频…";
    case "ted":
      return "搜 TED 演讲或粘贴链接…";
    case "pinterest":
      return t("pinterest.searchHint");
    case "reddit":
      return "搜 Reddit 社区 (r/...) 或帖子…";
    case "github":
      return "搜 GitHub 开源仓库…";
    case "hn":
      return "搜 Hacker News 讨论与文章…";
    case "bluesky":
      return "搜 Bluesky 账号或帖子…";
    case "xiaohongshu":
      return "搜小红书博主…";
    case "web":
      return "全网搜索网页与文章（EveryInfra）…";
    case "news":
      return "搜全球最新新闻（EveryInfra）…";
    case "scholar":
      return "搜学术论文与研究（EveryInfra）…";
    case "telegram":
      return "搜 Telegram 公开频道或消息…";
    case "threads":
      return "搜 Threads 账号或帖子…";
    case "substack":
      return "搜 Substack 专栏或文章…";
    case "medium":
      return "搜 Medium 作者或文章…";
    case "blogs":
      return "搜独立博客…";
    default:
      return showSocial
        ? "搜博主、频道、文章，或粘贴链接…"
        : "搜索节目、博客，或粘贴订阅链接…";
  }
}

export function buildOrderedScopes(opts: {
  socialConfig: SocialConfigStatus | null;
  youtubeSignedIn: boolean;
  bilibiliSignedIn: boolean;
  tedSignedIn?: boolean;
  pinterestSignedIn?: boolean;
  showSocial: boolean;
}): { primary: DiscoverScopeOption[]; secondary: DiscoverScopeOption[] } {
  const c = opts.socialConfig;
  const allOptions: DiscoverScopeOption[] = [
    {
      id: "pinterest",
      label: "Pinterest",
      shortPrefix: "pin:",
      connected: Boolean(opts.pinterestSignedIn),
      requiresAuth: false,
      supportsContent: true,
      isSocialPlatform: true,
    },
    {
      id: "x",
      label: "X",
      shortPrefix: "x:",
      connected: Boolean(c?.xCookieConfigured || c?.xOfficialApiConnected || c?.twitterApiConfigured),
      requiresAuth: true,
      supportsContent: false,
      isSocialPlatform: true,
    },
    {
      id: "zhihu",
      label: "知乎",
      shortPrefix: "zhihu:",
      connected: Boolean(c?.zhihuCookieConfigured),
      requiresAuth: true,
      supportsContent: false,
      isSocialPlatform: true,
    },
    {
      id: "jike",
      label: "即刻",
      shortPrefix: "jike:",
      connected: Boolean(c?.jikeCookieConfigured),
      requiresAuth: true,
      supportsContent: false,
      isSocialPlatform: true,
    },
    {
      id: "weibo",
      label: "微博",
      shortPrefix: "weibo:",
      connected: Boolean(c?.weiboCookieConfigured),
      requiresAuth: true,
      supportsContent: false,
      isSocialPlatform: true,
    },
    {
      id: "wechat",
      label: "公众号",
      shortPrefix: "wx:",
      connected: Boolean(c?.wechatMpConfigured || c?.wechatDajialaConfigured || c?.wechatBridgeBaseUrl),
      requiresAuth: false,
      supportsContent: true,
      isSocialPlatform: false,
    },
    {
      id: "bilibili",
      label: "B 站",
      shortPrefix: "bili:",
      connected: opts.bilibiliSignedIn,
      requiresAuth: false,
      supportsContent: true,
      isSocialPlatform: true,
    },
    {
      id: "youtube",
      label: "YouTube",
      shortPrefix: "yt:",
      connected: opts.youtubeSignedIn,
      requiresAuth: false,
      supportsContent: true,
      isSocialPlatform: false,
    },
    {
      id: "ted",
      label: "TED",
      shortPrefix: "ted:",
      connected: Boolean(opts.tedSignedIn),
      requiresAuth: false,
      supportsContent: true,
      isSocialPlatform: false,
    },
    {
      id: "reddit",
      label: "Reddit",
      shortPrefix: "r:",
      connected: Boolean(c?.redditCookieConfigured),
      requiresAuth: false,
      supportsContent: true,
      isSocialPlatform: true,
    },
    {
      id: "github",
      label: "GitHub",
      shortPrefix: "gh:",
      connected: false,
      requiresAuth: false,
      supportsContent: true,
      isSocialPlatform: true,
    },
    {
      id: "hn",
      label: "HN",
      shortPrefix: "hn:",
      connected: false,
      requiresAuth: false,
      supportsContent: true,
      isSocialPlatform: true,
    },
    {
      id: "blogs",
      label: "独立博客",
      shortPrefix: "blog:",
      connected: false,
      requiresAuth: false,
      supportsContent: false,
      isSocialPlatform: false,
    },
    {
      id: "bluesky",
      label: "Bluesky",
      shortPrefix: "bsky:",
      connected: false,
      requiresAuth: false,
      supportsContent: true,
      isSocialPlatform: true,
    },
    ...(Boolean(c?.everyinfraConfigured)
      ? [
          {
            id: "web" as const,
            label: "全网",
            shortPrefix: "web:",
            connected: true,
            requiresAuth: true,
            supportsContent: true,
            isSocialPlatform: false,
          },
          {
            id: "news" as const,
            label: "新闻",
            shortPrefix: "news:",
            connected: true,
            requiresAuth: true,
            supportsContent: true,
            isSocialPlatform: false,
          },
          {
            id: "scholar" as const,
            label: "学术",
            shortPrefix: "scholar:",
            connected: true,
            requiresAuth: true,
            supportsContent: true,
            isSocialPlatform: false,
          },
          {
            id: "telegram" as const,
            label: "Telegram",
            shortPrefix: "tg:",
            connected: true,
            requiresAuth: true,
            supportsContent: true,
            isSocialPlatform: true,
          },
          {
            id: "threads" as const,
            label: "Threads",
            shortPrefix: "threads:",
            connected: true,
            requiresAuth: true,
            supportsContent: true,
            isSocialPlatform: true,
          },
          {
            id: "substack" as const,
            label: "Substack",
            shortPrefix: "substack:",
            connected: true,
            requiresAuth: true,
            supportsContent: true,
            isSocialPlatform: true,
          },
          {
            id: "medium" as const,
            label: "Medium",
            shortPrefix: "medium:",
            connected: true,
            requiresAuth: true,
            supportsContent: true,
            isSocialPlatform: false,
          },
        ]
      : []),
    ...(SHOW_XHS_UI_ENTRY || Boolean(c?.everyinfraConfigured)
      ? [
          {
            id: "xiaohongshu" as const,
            label: "小红书",
            shortPrefix: "xhs:",
            connected: Boolean(c?.xhsCookieConfigured || c?.everyinfraConfigured),
            requiresAuth: true,
            supportsContent: Boolean(c?.everyinfraConfigured),
            isSocialPlatform: true,
          },
        ]
      : []),
  ];

  const visible = opts.showSocial
    ? allOptions
    : allOptions.filter((o) => !o.isSocialPlatform || o.id === "bilibili");

  // Put connected platforms first, then core platforms, then extra platforms
  const connected = visible.filter((o) => o.connected);
  const notConnected = visible.filter((o) => !o.connected);
  const merged = [...connected, ...notConnected];

  const primaryLimit = Math.max(9, connected.length + 4);
  return {
    primary: merged.slice(0, primaryLimit),
    secondary: merged.slice(primaryLimit),
  };
}

export function DiscoverScopeBar(props: {
  scope: () => DiscoverSearchScope;
  onSelectScope: (scope: DiscoverSearchScope) => void;
  socialConfig: () => SocialConfigStatus | null;
  youtubeSignedIn: () => boolean;
  bilibiliSignedIn: () => boolean;
  tedSignedIn?: () => boolean;
  pinterestSignedIn: () => boolean;
  showSocial: () => boolean;
  onOpenSettings?: () => void;
}) {
  const open = signal(false);
  const anchor = popupAnchor();

  const grouped = () => {
    const { primary, secondary } = buildOrderedScopes({
      socialConfig: props.socialConfig(),
      youtubeSignedIn: props.youtubeSignedIn(),
      bilibiliSignedIn: props.bilibiliSignedIn(),
      tedSignedIn: props.tedSignedIn ? props.tedSignedIn() : false,
      pinterestSignedIn: props.pinterestSignedIn(),
      showSocial: props.showSocial(),
    });
    const all = [...primary, ...secondary];
    return {
      all,
      connected: all.filter((o) => o.connected),
      publicList: all.filter((o) => !o.connected && !o.requiresAuth),
      unauthList: all.filter((o) => !o.connected && o.requiresAuth),
    };
  };

  const activeOption = () => grouped().all.find((o) => o.id === props.scope()) ?? null;

  function choose(next: DiscoverSearchScope) {
    open.set(false);
    props.onSelectScope(next);
  }

  function ScopeMenuItem(p: { opt: DiscoverScopeOption }) {
    const isActive = () => props.scope() === p.opt.id;
    return (
      <View
        testID={`discover-scope-${p.opt.id}`}
        onPress={() => choose(p.opt.id)}
        role="button"
        style={{ cursor: "pointer" }}
        class={
          isActive()
            ? "flex-1 min-w-0 flex-row items-center justify-between gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1.5 active:opacity-75"
            : "flex-1 min-w-0 flex-row items-center justify-between gap-1.5 rounded-lg hover:bg-accent px-2.5 py-1.5 active:opacity-75"
        }
      >
        <View class="flex-row items-center gap-1.5 min-w-0">
          <If when={p.opt.connected}>
            <View class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
          </If>
          <Text
            class={
              isActive()
                ? `text-[12px] font-medium line-clamp-1 ${SIP_ACCENT.text}`
                : "text-[12px] text-foreground line-clamp-1"
            }
          >
            {p.opt.label}
          </Text>
        </View>
        <If
          when={isActive()}
          else={
            <Text class="text-[10px] text-muted-foreground/70 shrink-0">
              {p.opt.shortPrefix}
            </Text>
          }
        >
          <Ico icon={Check} size={12} class={`${SIP_ACCENT.text} shrink-0`} />
        </If>
      </View>
    );
  }

  return (
    <View class="shrink-0">
      <View
        ref={anchor.ref}
        testID="discover-scope-bar"
        onPress={() => open.update((v) => !v)}
        role="button"
        accessibilityLabel="选择搜索范围"
        style={{ cursor: "pointer" }}
        class={
          props.scope() === "all"
            ? "flex-row items-center gap-1 rounded-lg bg-muted/70 hover:bg-accent px-2.5 py-1 active:opacity-75"
            : "flex-row items-center gap-1.5 rounded-lg bg-primary/10 hover:bg-primary/15 px-2.5 py-1 active:opacity-75"
        }
      >
        <If when={Boolean(activeOption()?.connected)}>
          <View class="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
        </If>
        <Text
          class={
            props.scope() === "all"
              ? "text-[12px] font-medium text-foreground"
              : `text-[12px] font-medium ${SIP_ACCENT.text}`
          }
        >
          {activeOption()?.label ?? "全部"}
        </Text>
        <Ico
          icon={ChevronDown}
          size={12}
          class={props.scope() === "all" ? "text-muted-foreground" : SIP_ACCENT.text}
        />
      </View>

      <If when={open()}>
        <Popup anchor={anchor} align="start" close={() => open.set(false)}>
          <SipPopoverCard
            testID="discover-scope-popover"
            class="p-2"
            style={{ width: 296 }}
          >
            <Scroll style={{ maxHeight: 360 }}>
              <View class="flex-col gap-1.5">
                <View
                  testID="discover-scope-all"
                  onPress={() => choose("all")}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class={
                    props.scope() === "all"
                      ? "flex-row items-center justify-between rounded-lg bg-primary/10 px-2.5 py-1.5 active:opacity-75"
                      : "flex-row items-center justify-between rounded-lg hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                  }
                >
                  <Text
                    class={
                      props.scope() === "all"
                        ? `text-[12.5px] font-medium ${SIP_ACCENT.text}`
                        : "text-[12.5px] font-medium text-foreground"
                    }
                  >
                    全部平台
                  </Text>
                  <If when={props.scope() === "all"}>
                    <Ico icon={Check} size={13} class={SIP_ACCENT.text} />
                  </If>
                </View>

                <If when={grouped().connected.length > 0}>
                  <View class="flex-col gap-1 pt-1">
                    <Text class="px-2 text-[10.5px] font-medium text-muted-foreground">
                      {`已连接（${grouped().connected.length}）`}
                    </Text>
                    <View class="flex-col gap-0.5">
                      <Each of={chunkRows(grouped().connected, 2)}>
                        {(row) => (
                          <View class="flex-row gap-1">
                            <Each of={row()}>
                              {(opt) => <ScopeMenuItem opt={opt()} />}
                            </Each>
                            <If when={row().length < 2}>
                              <View class="flex-1" />
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>

                <If when={grouped().publicList.length > 0}>
                  <View class="flex-col gap-1 pt-1">
                    <Text class="px-2 text-[10.5px] font-medium text-muted-foreground">
                      免登录公开
                    </Text>
                    <View class="flex-col gap-0.5">
                      <Each of={chunkRows(grouped().publicList, 2)}>
                        {(row) => (
                          <View class="flex-row gap-1">
                            <Each of={row()}>
                              {(opt) => <ScopeMenuItem opt={opt()} />}
                            </Each>
                            <If when={row().length < 2}>
                              <View class="flex-1" />
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>

                <If when={grouped().unauthList.length > 0}>
                  <View class="flex-col gap-1 pt-1">
                    <Text class="px-2 text-[10.5px] font-medium text-muted-foreground">
                      未登录（含精选库）
                    </Text>
                    <View class="flex-col gap-0.5">
                      <Each of={chunkRows(grouped().unauthList, 2)}>
                        {(row) => (
                          <View class="flex-row gap-1">
                            <Each of={row()}>
                              {(opt) => <ScopeMenuItem opt={opt()} />}
                            </Each>
                            <If when={row().length < 2}>
                              <View class="flex-1" />
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                </If>

                <View class="border-t border-border mt-1 pt-1.5 flex-col gap-1">
                  <Text class="px-2 text-[10.5px] text-muted-foreground">
                    {props.socialConfig()?.everyinfraConfigured
                      ? "点选上方范围，或输入 web: / xhs: / x: 快捷切换"
                      : "点选上方范围，或输入 x: / bili: / gh: 快捷切换"}
                  </Text>
                  <If when={Boolean(props.onOpenSettings)}>
                    <View
                      testID="discover-scope-manage-btn"
                      onPress={() => {
                        open.set(false);
                        props.onOpenSettings?.();
                      }}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="flex-row items-center justify-between rounded-lg hover:bg-accent px-2 py-1.5 active:opacity-75"
                    >
                      <View class="flex-row items-center gap-1.5">
                        <Ico icon={Settings} size={12} class="text-muted-foreground" />
                        <Text class="text-[11.5px] font-medium text-foreground">
                          管理平台连接与登录
                        </Text>
                      </View>
                      <Ico icon={ChevronRight} size={12} class="text-muted-foreground" />
                    </View>
                  </If>
                </View>
              </View>
            </Scroll>
          </SipPopoverCard>
        </Popup>
      </If>
    </View>
  );
}
