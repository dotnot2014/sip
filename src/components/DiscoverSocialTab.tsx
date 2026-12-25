/**
 * [INPUT]: PinterestGallery 回传选中的主题或公开画板。DiscoverDirectory 负责错页重试与空列表入口。depends on nsh primitives (Text, View), appStore (openSettingsPage, selectChannel, socialLoginPrompt), SocialSearchPerson, SHOW_XHS_UI_ENTRY, DiscoverPrimitives, and SipButton
 * [OUTPUT]: 切换平台只展示对应账号，并按 EveryInfra 配置动态显隐小红书入口。exports DiscoverSocialTab rendering the clean, compact social creator discovery workspace (platform pills, contextual login/import strips, Readwise X leaderboard, and 2-column creator grid, sharing the unified top search bar)
 * [POS]: Mounted inside DiscoverView when activeTab === "social"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { linkedSignal, Text, View } from "nsh";
import { DirectoryState } from "./DiscoverDirectory";
import { t } from "../utils/i18n";
import { openSettingsPage, selectChannel, socialLoginPrompt } from "../store/appStore";
import type { SocialSearchPerson } from "../types";
import { SHOW_XHS_UI_ENTRY } from "../utils/socialMeta";
import { chunkRows, DiscoverNoticeBar } from "./DiscoverPrimitives";
import { SipButton } from "./SipButton";

import { PinterestGallery } from "./PinterestGallery";

const PRIMARY_PLATFORMS = [
  { id: "all", label: "全部平台" },
  { id: "x", label: "X (Twitter)" },
  { id: "pinterest", label: "Pinterest" },
  { id: "readwise_x", label: "Readwise 热藏榜" },
  { id: "zhihu", label: "知乎" },
  { id: "jike", label: "即刻" },
  { id: "weibo", label: "微博" },
  { id: "bilibili", label: "B 站" },
  { id: "reddit", label: "Reddit" },
  { id: "github", label: "GitHub" },
  { id: "hn", label: "Hacker News" },
  { id: "bluesky", label: "Bluesky" },
] as const;

export interface DiscoverSocialTabProps {
  pinterestSource: () => string;
  setPinterestSource: (url: string) => void;
  socialBrowseQuery: () => string;
  setSocialBrowseQuery: (q: string) => void;
  socialPlatform: () => string;
  setSocialPlatform: (p: string) => void;
  morePlatformsOpen: () => boolean;
  toggleMorePlatforms: () => void;
  socialBrowseItems: () => SocialSearchPerson[];
  socialBrowseLoading: () => boolean;
  failed: () => boolean;
  rankFailed: () => boolean;
  focusSearch: () => void;
  everyinfraConfigured: () => boolean;
  xLiveAvailable: () => boolean;
  jikeLiveAvailable: () => boolean;
  setJikeLiveAvailable: (v: boolean) => void;
  jikeAuthExpired: () => boolean;
  setJikeAuthExpired: (v: boolean) => void;
  onOpenJikeFollows: () => void;
  weiboLiveAvailable: () => boolean;
  setWeiboLiveAvailable: (v: boolean) => void;
  weiboAuthExpired: () => boolean;
  setWeiboAuthExpired: (v: boolean) => void;
  onOpenWeiboFollows: () => void;
  zhihuLiveAvailable: () => boolean;
  setZhihuLiveAvailable: (v: boolean) => void;
  zhihuAuthExpired: () => boolean;
  setZhihuAuthExpired: (v: boolean) => void;
  onOpenZhihuFollows: () => void;
  readwiseMode: () => "threads" | "tweets";
  setReadwiseMode: (m: "threads" | "tweets") => void;
  readwiseItems: () => SocialSearchPerson[];
  readwiseTotal: () => number;
  readwiseLimit: () => number;
  setReadwiseLimit: (n: number) => void;
  readwiseLoading: () => boolean;
  onSearchDirectory: (q: string, platform: string) => void;
  onLoadReadwise: (mode: "threads" | "tweets", q: string, limit: number) => void;
  renderPersonCard: (p: SocialSearchPerson) => any;
}

const SOCIAL_PAGE_SIZE = 60;

export function DiscoverSocialTab(props: DiscoverSocialTabProps) {
  const socialVisibleLimit = linkedSignal(() => {
    void props.socialPlatform();
    void props.socialBrowseQuery().trim();
    return SOCIAL_PAGE_SIZE;
  });

  const showXhs = () => SHOW_XHS_UI_ENTRY || props.everyinfraConfigured();

  function PlatformPill(p: { id: string; label: string }) {
    const on = () => props.socialPlatform() === p.id;
    return (
      <View
        testID={`discover-platform-${p.id}`} accessibilityLabel={p.label} accessibilityState={{selected:on()}}
        onPress={() => {
          if (on()) return;
          props.setSocialPlatform(p.id);
          props.onSearchDirectory(props.socialBrowseQuery(), p.id);
        }}
        role="button"
        style={{ cursor: "pointer" }}
        class={
          on()
            ? "rounded-full border border-transparent bg-primary px-3 py-1 items-center justify-center"
            : "rounded-full border border-border bg-card hover:bg-accent px-3 py-1 items-center justify-center active:opacity-75"
        }
      >
        <Text
          class={
            on()
              ? "text-[11.5px] font-medium text-primary-foreground"
              : "text-[11.5px] text-muted-foreground"
          }
        >
          {p.label}
        </Text>
      </View>
    );
  }

  return (
    <View testID="discover-social-tab" class="flex-col gap-4">
      {/* Platform Filter Pills + Quick Settings (Unified search lives in the top bar) */}
      <View class="flex-col gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[12.5px] text-muted-foreground">
            {props.socialPlatform() === "pinterest" ? t("pinterest.hint") : props.socialPlatform() === "readwise_x"
              ? "Readwise 全球读者高频收藏与引用的 X 创作者榜单"
              : "各平台热门精选账号，点击即可预览最新动态；在上方搜索框输入关键词可实时全站检索"}
          </Text>
          <SipButton
            testID="discover-social-settings"
            label={() => props.socialPlatform() === "pinterest" ? t("pinterest.settings") : "凭证配置"}
            size="xs"
            variant="ghost"
            onPress={() => openSettingsPage("social", props.socialPlatform() === "pinterest" ? "pinterest" : "x")}
          />
        </View>

        <View class="flex-row flex-wrap items-center gap-1.5">
          <Each of={[...PRIMARY_PLATFORMS]}>
            {(opt) => <PlatformPill id={opt().id} label={opt().label} />}
          </Each>
          <If when={showXhs()}>
            <PlatformPill id="xiaohongshu" label="小红书" />
          </If>
        </View>
      </View>

      {/* Contextual Platform Notice / Import Strips */}
      <If
        when={
          props.socialPlatform() !== "readwise_x" &&
          props.socialBrowseQuery().trim() !== "" &&
          (props.socialPlatform() === "all" || props.socialPlatform() === "x") &&
          !props.xLiveAvailable()
        }
      >
        <DiscoverNoticeBar
          message="未登录 X，仅匹配本地精选库；登录后可按中文昵称搜全网 X 账号。"
          actionLabel="一键登录 X"
          actionVariant="primary"
          onAction={() =>
            socialLoginPrompt.set({
              platform: "x",
              reason: "登录后即可按中文昵称实时搜索任意 X 账号并直连同步",
              onSuccess: () =>
                props.onSearchDirectory(props.socialBrowseQuery(), props.socialPlatform()),
            })
          }
        />
      </If>

      <If
        when={
          props.socialPlatform() !== "readwise_x" &&
          !props.jikeLiveAvailable() &&
          (props.socialPlatform() === "jike" ||
            (props.socialPlatform() === "all" && props.socialBrowseQuery().trim() !== ""))
        }
      >
        <DiscoverNoticeBar
          testID="discover-jike-login-banner"
          message={() =>
            props.jikeAuthExpired()
              ? "即刻登录态已失效。重新扫码登录即刻后，即可按中文昵称全站搜即友/圈子并一键导入关注列表。"
              : "尚未登录即刻，当前仅匹配精选博主。扫码登录即刻后即可全站搜索任意即友与圈子，并一键导入你的关注列表。"
          }
          actionTestID="discover-jike-login-btn"
          actionLabel={() => (props.jikeAuthExpired() ? "重新扫码登录" : "扫码登录即刻")}
          actionVariant="primary"
          onAction={() =>
            socialLoginPrompt.set({
              platform: "jike",
              reason: "扫码登录即刻后，即可全站实时搜索任意即友/圈子并一键导入关注列表",
              onSuccess: () => {
                props.setJikeLiveAvailable(true);
                props.setJikeAuthExpired(false);
                props.onSearchDirectory(props.socialBrowseQuery(), props.socialPlatform());
              },
            })
          }
        />
      </If>

      <If when={props.socialPlatform() === "hn"}>
        <DiscoverNoticeBar
          message="免订阅免登录 · 支持首页精选 / 升温榜 / 产品雷达 / AI 专题，默认自动抓原文正文并配对讨论速读与精选评论。"
          actionLabel="直接进入 HN 速读"
          actionVariant="primary"
          onAction={() =>
            void selectChannel({
              mode: "social",
              platform: "hn",
              label: "Hacker News 速读",
            })
          }
        />
      </If>

      <If when={props.socialPlatform() === "jike" && props.jikeLiveAvailable()}>
        <DiscoverNoticeBar
          testID="discover-jike-connected-bar"
          message="即刻已登录 · 支持按中文昵称全站搜索即友与圈子，也可批量导入关注列表。"
          actionTestID="discover-jike-import-btn"
          actionLabel="导入我关注的即友与圈子"
          actionVariant="secondary"
          onAction={props.onOpenJikeFollows}
        />
      </If>

      <If
        when={
          props.socialPlatform() !== "readwise_x" &&
          !props.weiboLiveAvailable() &&
          (props.socialPlatform() === "weibo" ||
            (props.weiboAuthExpired() &&
              props.socialPlatform() === "all" &&
              props.socialBrowseQuery().trim() !== ""))
        }
      >
        <DiscoverNoticeBar
          testID="discover-weibo-login-banner"
          message={() =>
            props.weiboAuthExpired()
              ? "微博登录态已失效。重新登录微博后，可稳定直连博主长文、超话，并一键导入关注列表。"
              : "微博基础主页免登录即可预览，登录微博后支持全文展开、超话订阅、全站搜索超话及一键导入关注列表。"
          }
          actionTestID="discover-weibo-login-btn"
          actionLabel={() => (props.weiboAuthExpired() ? "重新登录微博" : "登录微博")}
          actionVariant="primary"
          onAction={() =>
            socialLoginPrompt.set({
              platform: "weibo",
              reason: "登录微博后，即可直连博主长文/超话并一键导入你的关注列表",
              onSuccess: () => {
                props.setWeiboLiveAvailable(true);
                props.setWeiboAuthExpired(false);
                props.onSearchDirectory(props.socialBrowseQuery(), props.socialPlatform());
              },
            })
          }
        />
      </If>

      <If when={props.socialPlatform() === "weibo" && props.weiboLiveAvailable()}>
        <DiscoverNoticeBar
          testID="discover-weibo-connected-bar"
          message="微博已登录 · 支持博主长文自动展开、超话订阅与全站搜索，也可批量导入关注列表。"
          actionTestID="discover-weibo-import-btn"
          actionLabel="导入我关注的微博博主与超话"
          actionVariant="secondary"
          onAction={props.onOpenWeiboFollows}
        />
      </If>

      <If
        when={
          props.socialPlatform() !== "readwise_x" &&
          (!props.zhihuLiveAvailable() || props.zhihuAuthExpired()) &&
          (props.socialPlatform() === "zhihu" ||
            (props.zhihuAuthExpired() &&
              props.socialPlatform() === "all" &&
              props.socialBrowseQuery().trim() !== ""))
        }
      >
        <DiscoverNoticeBar
          testID="discover-zhihu-login-banner"
          message={() =>
            props.zhihuAuthExpired()
              ? "知乎登录态已失效。重新扫码登录知乎后，可全站搜索答主/专栏并一键导入关注列表。"
              : "登录知乎后可开启全站搜索答主与专栏、稳定直读回答/专栏/想法，并一键导入关注列表。"
          }
          actionTestID="discover-zhihu-login-btn"
          actionLabel={() => (props.zhihuAuthExpired() ? "重新登录知乎" : "登录知乎")}
          actionVariant="primary"
          onAction={() =>
            socialLoginPrompt.set({
              platform: "zhihu",
              reason: "登录知乎后，即可全站搜索答主/专栏并一键导入你的关注列表",
              onSuccess: () => {
                props.setZhihuLiveAvailable(true);
                props.setZhihuAuthExpired(false);
                props.onSearchDirectory(props.socialBrowseQuery(), props.socialPlatform());
              },
            })
          }
        />
      </If>

      <If when={props.socialPlatform() === "zhihu" && props.zhihuLiveAvailable() && !props.zhihuAuthExpired()}>
        <DiscoverNoticeBar
          testID="discover-zhihu-connected-bar"
          message="知乎已登录 · 支持订阅答主回答/文章/想法与专栏、全站搜索，也可批量导入关注列表。"
          actionTestID="discover-zhihu-import-btn"
          actionLabel="导入我关注的知乎答主与专栏"
          actionVariant="secondary"
          onAction={props.onOpenZhihuFollows}
        />
      </If>

      <If when={props.socialPlatform() === "xiaohongshu"}>
        <DiscoverNoticeBar
          testID="discover-xhs-everyinfra-bar"
          message="已通过 EveryInfra 启用小红书 · 在上方搜索框输入博主昵称即可检索并订阅，或切换「帖子 / 内容」搜笔记；也可直接粘贴博主主页或笔记链接。"
          actionTestID="discover-xhs-focus-search-btn"
          actionLabel="搜小红书博主"
          actionVariant="primary"
          onAction={props.focusSearch}
        />
      </If>

      <If when={props.socialPlatform() === "pinterest"}>
        <PinterestGallery source={props.pinterestSource} select={props.setPinterestSource} />
      </If>
      <If when={props.socialPlatform() !== "pinterest"}>
      {/* Creator Grid or Readwise X Leaderboard */}
      <If
        when={props.socialPlatform() === "readwise_x"}
        else={
          <View class="flex-col gap-2.5">
            <If
              when={
                !(
                  props.socialPlatform() === "xiaohongshu" &&
                  !props.socialBrowseQuery().trim() &&
                  !props.socialBrowseLoading() &&
                  !props.failed() &&
                  props.socialBrowseItems().length === 0
                )
              }
            >
              <DirectoryState id="discover-people" name={t("discover.tabSocial")} failed={props.failed()}
                loading={props.socialBrowseLoading()} empty={!props.socialBrowseItems().length}
                emptyTitle={t("discover.actorEmpty")} hint={t("discover.actorHint")} search={props.focusSearch}
                retry={()=>props.onSearchDirectory(props.socialBrowseQuery(),props.socialPlatform())}/>
            </If>
            <Each of={chunkRows(props.socialBrowseItems().slice(0, socialVisibleLimit()), 2)}>
              {(row) => (
                <View class="flex-row gap-3">
                  <Each of={row()}>
                    {(p) => props.renderPersonCard(p())}
                  </Each>
                  <If when={row().length < 2}>
                    <View class="flex-1" />
                  </If>
                </View>
              )}
            </Each>
            <If when={props.socialBrowseItems().length > socialVisibleLimit()}>
              <View class="items-center pt-1">
                <SipButton
                  testID="discover-social-load-more"
                  size="sm"
                  variant="secondary"
                  label={`展开更多（已显 ${Math.min(socialVisibleLimit(), props.socialBrowseItems().length)} / ${props.socialBrowseItems().length}）`}
                  onPress={() => socialVisibleLimit.set(socialVisibleLimit() + SOCIAL_PAGE_SIZE)}
                />
              </View>
            </If>
          </View>
        }
      >
        <View class="flex-col gap-3">
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <View class="flex-row items-center gap-1.5 rounded-xl bg-muted p-0.5">
              <SipButton
                testID="readwise-mode-threads"
                size="xs"
                variant={() => (props.readwiseMode() === "threads" ? "primary" : "ghost")}
                label="长推榜 (Threads)"
                onPress={() => {
                  props.setReadwiseMode("threads");
                  props.onLoadReadwise("threads", props.socialBrowseQuery(), props.readwiseLimit());
                }}
              />
              <SipButton
                testID="readwise-mode-tweets"
                size="xs"
                variant={() => (props.readwiseMode() === "tweets" ? "primary" : "ghost")}
                label="单推榜 (Tweets)"
                onPress={() => {
                  props.setReadwiseMode("tweets");
                  props.onLoadReadwise("tweets", props.socialBrowseQuery(), props.readwiseLimit());
                }}
              />
            </View>
            <Text class="text-[11.5px] text-muted-foreground">
              {`共 ${props.readwiseTotal()} 位高被引 X 创作者 · 点击卡片可预览`}
            </Text>
          </View>

          <View class="flex-col gap-2.5">
            <DirectoryState id="discover-rank" name="Readwise" failed={props.rankFailed()}
              loading={props.readwiseLoading()} empty={!props.readwiseItems().length}
              emptyTitle={t("discover.rankEmpty")} retry={()=>props.onLoadReadwise(props.readwiseMode(),props.socialBrowseQuery(),props.readwiseLimit())}/>
            <Each of={chunkRows(props.readwiseItems(), 2)}>
              {(row) => (
                <View class="flex-row gap-3">
                  <Each of={row()}>
                    {(p) => props.renderPersonCard(p())}
                  </Each>
                  <If when={row().length < 2}>
                    <View class="flex-1" />
                  </If>
                </View>
              )}
            </Each>
          </View>

          <If when={props.readwiseItems().length < props.readwiseTotal()}>
            <View class="items-center pt-1">
              <SipButton
                size="sm"
                variant="secondary"
                loading={props.readwiseLoading}
                label={`展开更多（已显 ${props.readwiseItems().length} / ${props.readwiseTotal()}）`}
                onPress={() => {
                  const next = props.readwiseLimit() + 60;
                  props.setReadwiseLimit(next);
                  props.onLoadReadwise(props.readwiseMode(), props.socialBrowseQuery(), next);
                }}
              />
            </View>
          </If>
        </View>
      </If>
      </If>
    </View>
  );
}
