/**
 * [INPUT]: depends on nsh primitives (Text, View), SocialContentItem, platformBadgeMeta, SipButton, Icons
 * [OUTPUT]: exports DiscoverSearchModeToggle (Accounts/Channels vs Posts/Notes switcher) and DiscoverContentResults (platform live content search results with optional settings CTA on configuration notices)
 * [POS]: DiscoverView 展示单平台搜索。上层渲染重试提示，失败时隐藏空结果。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import type { SocialContentItem } from "../types";
import { platformBadgeMeta } from "../utils/socialMeta";
import { BookOpen, Play, Plus } from "./Icons";
import { SipListSkeleton } from "./SipArt";
import { SipButton } from "./SipButton";

export type DiscoverResultMode = "accounts" | "content";

export function DiscoverSearchModeToggle(props: {
  mode: () => DiscoverResultMode;
  onChangeMode: (m: DiscoverResultMode) => void;
  accountCount: () => number;
  contentCount: () => number;
  platformLabel: () => string;
  contentLabel?: () => string;
}) {
  return (
    <View
      testID="discover-result-mode-toggle"
      class="flex-row items-center justify-between gap-2 pb-1"
    >
      <View class="flex-row items-center gap-1 rounded-lg border border-border bg-muted p-0.5">
        <View
          testID="discover-mode-accounts"
          onPress={() => props.onChangeMode("accounts")}
          role="button"
          style={{ cursor: "pointer" }}
          class={
            props.mode() === "accounts"
              ? "rounded-md bg-card px-3 py-1"
              : "rounded-md px-3 py-1 hover:bg-accent active:opacity-75"
          }
        >
          <Text
            class={
              props.mode() === "accounts"
                ? "text-[12px] font-medium text-foreground"
                : "text-[12px] text-muted-foreground"
            }
          >
            {`账号 / 频道${props.accountCount() > 0 ? ` (${props.accountCount()})` : ""}`}
          </Text>
        </View>
        <View
          testID="discover-mode-content"
          onPress={() => props.onChangeMode("content")}
          role="button"
          style={{ cursor: "pointer" }}
          class={
            props.mode() === "content"
              ? "rounded-md bg-card px-3 py-1"
              : "rounded-md px-3 py-1 hover:bg-accent active:opacity-75"
          }
        >
          <Text
            class={
              props.mode() === "content"
                ? "text-[12px] font-medium text-foreground"
                : "text-[12px] text-muted-foreground"
            }
          >
            {`${props.contentLabel ? props.contentLabel() : "帖子 / 内容"}${props.contentCount() > 0 ? ` (${props.contentCount()})` : ""}`}
          </Text>
        </View>
      </View>

      <Text class="text-[11.5px] text-muted-foreground">
        {`当前仅检索「${props.platformLabel()}」`}
      </Text>
    </View>
  );
}

export function DiscoverContentResults(props: {
  items: () => SocialContentItem[];
  loading: () => boolean;
  notice: () => string | null;
  failed: () => boolean;
  query: () => string;
  onOpenContent: (item: SocialContentItem) => void;
  onSubscribeAuthor: (item: SocialContentItem) => void;
  onOpenSettings?: () => void;
}) {
  const showSettingsCta = () => {
    const n = props.notice() ?? "";
    return Boolean(props.onOpenSettings) && (n.includes("EveryInfra") || n.includes("设置"));
  };
  return (
    <View testID="discover-content-results" class="flex-col gap-2.5">
      <If when={Boolean(props.notice())}>
        <View class="rounded-xl border border-border bg-card px-4 py-3 flex-row items-center justify-between gap-3">
          <Text class="flex-1 min-w-0 text-[12px] text-muted-foreground">{props.notice()}</Text>
          <If when={showSettingsCta()}>
            <SipButton
              size="xs"
              variant="secondary"
              label="去配置"
              onPress={() => props.onOpenSettings?.()}
            />
          </If>
        </View>
      </If>

      <If
        when={props.items().length > 0}
        else={
          <If
            when={props.loading()}
            else={
              <If when={!props.notice() && !props.failed()}>
                <View testID="discover-content-empty" class="rounded-xl border border-border bg-card px-5 py-8 items-center">
                  <Text class="text-[12.5px] text-muted-foreground">
                    {`未找到与「${props.query()}」相关的实时内容，可以换个关键词或切换回「账号 / 频道」`}
                  </Text>
                </View>
              </If>
            }
          >
            <SipListSkeleton rows={4} />
          </If>
        }
      >
        <View class="flex-col gap-2">
          <Each of={props.items()}>
            {(item) => {
              const badge = platformBadgeMeta(item().platform);
              const isVideo = item().mediaKind === "video";
              return (
                <View class="rounded-xl border border-border bg-card px-4 py-3 flex-row items-start justify-between gap-3 hover:bg-accent">
                  <View
                    onPress={() => props.onOpenContent(item())}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="flex-1 min-w-0 flex-col gap-1 active:opacity-75"
                  >
                    <View class="flex-row flex-wrap items-center gap-1.5">
                      <View class="rounded bg-muted px-1.5 py-0.5">
                        <Text class="text-[10px] font-medium text-muted-foreground">
                          {badge.label}
                        </Text>
                      </View>
                      <Text class="text-[11.5px] font-medium text-muted-foreground line-clamp-1">
                        {item().author}
                      </Text>
                      <If when={Boolean(item().metricsText)}>
                        <Text class="text-[11px] text-muted-foreground">
                          {`· ${item().metricsText}`}
                        </Text>
                      </If>
                      <If when={Boolean(item().publishedText)}>
                        <Text class="text-[11px] text-muted-foreground">
                          {`· ${item().publishedText}`}
                        </Text>
                      </If>
                    </View>
                    <Text class="text-[13.5px] font-semibold text-foreground line-clamp-2">
                      {item().title}
                    </Text>
                    <If when={Boolean(item().snippet) && item().snippet !== item().title}>
                      <Text class="text-[12px] text-muted-foreground line-clamp-2">
                        {item().snippet}
                      </Text>
                    </If>
                  </View>

                  <View class="flex-row items-center gap-1.5 shrink-0 pt-0.5">
                    <SipButton
                      size="xs"
                      variant="primary"
                      icon={isVideo ? Play : BookOpen}
                      label={isVideo ? "预览视频" : "精读此条"}
                      onPress={() => props.onOpenContent(item())}
                    />
                    <If when={Boolean(item().authorUrl)}>
                      <SipButton
                        size="xs"
                        variant="secondary"
                        icon={Plus}
                        label="订作者"
                        onPress={() => props.onSubscribeAuthor(item())}
                      />
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
