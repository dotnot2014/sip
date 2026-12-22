/**
 * [INPUT]: recommendation 区分提交中和已保存。简报会话提供写入状态和筛选。depends on nsh primitives (View, Text, Image, If, Each), types (BriefingQuickItem), SIP_ACCENT, Icons
 * [OUTPUT]: 卡片与目录提供多看和少看操作。BriefingQuickSection 提供自适应卡片与目录。标记全部已读后仍可返回完整列表。
 * [POS]: Modular quick-briefings section inside DailyBriefingPanel keeping clean card surface separation and <= 800 lines per file
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, Text, View } from "nsh";
import { savingPreference, type Preference } from "../store/recommendation";
import type { BriefingQuickItem } from "../types";
import { t } from "../utils/i18n";
import { SipTooltip } from "./SipTooltip";
import { SIP_ACCENT } from "../utils/tokens";
import { BookOpen, Check, ChevronDown, ChevronRight, EyeOff, Heart, Ico } from "./Icons";

const ROMAN = ["I", "II", "III", "IV", "V"];

export interface GroupedBriefs {
  group: string;
  items: Array<{ item: BriefingQuickItem; index: number }>;
}

interface BriefingQuickSectionProps {
  groups: () => GroupedBriefs[];
  totalCount: () => number;
  doneCount: () => number;
  mode: () => "scan" | "detail";
  onModeChange: (next: "scan" | "detail") => void;
  unreadOnly: () => boolean;
  onToggleUnreadOnly: () => void;
  expandedIds: () => Record<string, boolean>;
  onToggleExpand: (id: string) => void;
  preference: (id: string) => Preference | undefined;
  writing: (id: string) => boolean;
  busy: () => boolean;
  serifFamily: () => string;
  visibleImage: (url?: string | null) => string | null;
  onImageLoad: (url: string, e: { size?: { width?: number; height?: number } }) => void;
  onImageError: (url: string) => void;
  onOpenBrief: (item: BriefingQuickItem) => void;
  onToggleRead: (item: BriefingQuickItem) => void;
  onPrefer: (item: BriefingQuickItem, action: Preference) => void;
  onMarkAllRead: () => void;
}

export function BriefingQuickSection(props: BriefingQuickSectionProps) {
  function renderBriefActions(item: BriefingQuickItem) {
    function preferenceButton(action: Preference) {
      const more = action === "more_like";
      const selected = () => props.preference(item.id) === action;
      const disabled = () => selected() || savingPreference({kind:"article", id:item.id});
      const label = () => t(more ? "stream.moreLikeThis" : "briefing.seeFewer");
      return (
        <View testID={`brief-${more ? "more" : "mute"}-${item.id}`} role="button"
          accessibilityLabel={label()} accessibilityState={{disabled:disabled(), selected:selected()}}
          onPress={() => { if (!disabled()) props.onPrefer(item, action); }}
          style={{height:30,width:30,cursor:disabled()?"default":"pointer"}}
          tooltip={<SipTooltip label={()=>selected()?t("briefing.received"):label()}/>}
          class="items-center justify-center rounded-lg hover:bg-secondary active:opacity-75">
          <Ico icon={selected()?Check:more?Heart:EyeOff} size={14}
            class={selected()?SIP_ACCENT.text:"text-muted-foreground"}/>
        </View>
      );
    }
    const readAction = () => t(item.isRead ? "briefing.unreadAction" : "briefing.readAction");
    return (
      <View class="flex-row flex-wrap items-center gap-1">
        {preferenceButton("more_like")}
        {preferenceButton("not_interested")}
        <View testID={`brief-read-${item.id}`} role="button"
          accessibilityLabel={readAction()} accessibilityState={{selected:item.isRead,disabled:props.writing(item.id)}}
          onPress={() => props.onToggleRead(item)} style={{cursor:"pointer",height:30}}
          tooltip={<SipTooltip label={readAction}/>}
          class="rounded-lg items-center justify-center px-2 hover:bg-secondary active:opacity-75">
          <Text class={`text-[12px] ${item.isRead ? SIP_ACCENT.text : "text-muted-foreground"}`}>
            {t(item.isRead?"briefing.readState":"briefing.readAction")}
          </Text>
        </View>
        <View testID={`brief-cta-${item.id}`} role="button" accessibilityLabel={item.headline}
          onPress={() => props.onOpenBrief(item)} style={{cursor:"pointer",height:30}}
          class="flex-row items-center gap-1 rounded-lg bg-secondary px-2.5 hover:bg-muted active:opacity-75">
          <Ico icon={BookOpen} size={13} class="text-foreground" />
          <Text class="text-[12px] font-medium text-foreground">{t(item.isRead?"briefing.readAgain":"briefing.startReading")}</Text>
        </View>
      </View>
    );
  }

  function renderDispatchCard(entry: { item: BriefingQuickItem; index: number }) {
    const item = entry.item;
    const isMuted = () => props.preference(item.id) === "not_interested";
    const briefImg = () => props.visibleImage(item.image);
    return (
      <View
        style={{ flex: 1, minWidth: 290 }}
        class={
          isMuted()
            ? "min-w-0 rounded-2xl border border-border bg-card overflow-hidden justify-between opacity-75"
            : item.isRead
              ? "min-w-0 rounded-2xl border border-border bg-card overflow-hidden justify-between opacity-90"
              : "min-w-0 rounded-2xl border border-border bg-card overflow-hidden justify-between"
        }
      >
        <View
          testID={`brief-open-${item.id}`}
          onPress={() => props.onOpenBrief(item)}
          role="button"
          accessibilityLabel={`展开精读：${item.headline}`}
          style={{ cursor: "pointer" }}
          class="flex-1 p-5 pb-3.5 gap-2.5 hover:bg-secondary/22 active:opacity-90"
        >
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2 flex-1 min-w-0">
              <Text class={`text-[11px] font-mono font-semibold ${SIP_ACCENT.text}`}>
                {String(entry.index).padStart(2, "0")}
              </Text>
              <Text class="text-[11px] text-muted-foreground line-clamp-1 flex-1">
                {item.sources.slice(0, 2).join(" · ")}
              </Text>
            </View>
            <If when={item.mergedCount > 1}>
              <View class="rounded-full bg-secondary px-2 py-0.5">
                <Text class="text-[10px] font-mono text-muted-foreground">{item.mergedCount} 源交叉</Text>
              </View>
            </If>
          </View>

          <View class="flex-row items-start gap-3.5">
            <View class="flex-1 min-w-0 gap-1.5">
              <View class="gap-0.5">
                <Text
                  style={{ fontFamily: props.serifFamily() }}
                  class="text-[15.5px] leading-[22.5px] font-semibold text-foreground"
                >
                  {item.headline}
                </Text>
                <If when={Boolean(item.headlineOrig && item.headlineOrig !== item.headline)}>
                  <Text class="text-[11px] leading-[16px] text-muted-foreground/75 line-clamp-1">
                    {item.headlineOrig}
                  </Text>
                </If>
              </View>
              <Text class="text-[12.5px] leading-[19.5px] text-muted-foreground line-clamp-3">
                {item.summary}
              </Text>
            </View>

            <If when={Boolean(briefImg())}>
              <View
                style={{ width: 104, height: 74, flexShrink: 0 }}
                class="rounded-xl overflow-hidden border border-border/75 bg-muted/60"
              >
                <Image
                  src={briefImg()!}
                  fadeDuration={140}
                  onLoad={(e) => props.onImageLoad(briefImg()!, e)}
                  onError={() => props.onImageError(briefImg()!)}
                  style={{ width: 104, height: 74, objectFit: "cover" }}
                />
              </View>
            </If>
          </View>
        </View>

        <View class="px-5 pb-3 pt-0.5">
          <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/60">
            <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
              <If when={item.isRead}>
                <Ico icon={Check} size={12} class="text-emerald-600 dark:text-emerald-400" />
              </If>
              <Text class="text-[11px] text-muted-foreground line-clamp-1">
                {item.sources[0] || ""}
              </Text>
            </View>
            {renderBriefActions(item)}
          </View>
        </View>
      </View>
    );
  }

  return (
    <View class="gap-4 pt-1">
      <View class="flex-row items-center justify-between flex-wrap gap-3">
        <View class="flex-row items-baseline gap-2.5">
          <Text class="text-[17px] font-semibold text-foreground">{t("briefing.quickSection")}</Text>
          <Text class="text-[12px] text-muted-foreground">{props.totalCount()} 条</Text>
        </View>

        <View class="flex-row items-center gap-2">
          <View
            testID="brief-unread" accessibilityLabel={t("briefing.unreadOnly")} accessibilityState={{selected:props.unreadOnly()}}
            onPress={props.onToggleUnreadOnly}
            role="button"
            style={{ cursor: "pointer" }}
            class={
              props.unreadOnly()
                ? "rounded-lg bg-sip-dot/12 px-2.5 py-1.5 active:opacity-75"
                : "rounded-lg px-2.5 py-1.5 hover:bg-secondary active:opacity-75"
            }
          >
            <Text
              class={
                props.unreadOnly()
                  ? `text-[12px] font-medium ${SIP_ACCENT.text}`
                  : "text-[12px] text-muted-foreground"
              }
            >
              {t("briefing.unreadOnly")}
            </Text>
          </View>

          <View class="flex-row items-center rounded-lg bg-secondary border border-border p-0.5">
            <View
              testID="brief-detail" accessibilityLabel={t("briefing.cards")} accessibilityState={{selected:props.mode()==="detail"}}
              onPress={() => props.onModeChange("detail")}
              role="button"
              style={{ cursor: "pointer" }}
              class={
                props.mode() === "detail"
                  ? "rounded-md bg-card px-2.5 py-1.5"
                  : "rounded-md px-2.5 py-1.5 hover:bg-muted/60 active:opacity-75"
              }
            >
              <Text
                class={
                  props.mode() === "detail"
                    ? "text-[12px] font-medium text-foreground"
                    : "text-[12px] text-muted-foreground"
                }
              >
                {t("briefing.cards")}
              </Text>
            </View>
            <View
              testID="brief-scan" accessibilityLabel={t("briefing.compactList")} accessibilityState={{selected:props.mode()==="scan"}}
              onPress={() => props.onModeChange("scan")}
              role="button"
              style={{ cursor: "pointer" }}
              class={
                props.mode() === "scan"
                  ? "rounded-md bg-card px-2.5 py-1.5"
                  : "rounded-md px-2.5 py-1.5 hover:bg-muted/60 active:opacity-75"
              }
            >
              <Text
                class={
                  props.mode() === "scan"
                    ? "text-[12px] font-medium text-foreground"
                    : "text-[12px] text-muted-foreground"
                }
              >
                {t("briefing.compactList")}
              </Text>
            </View>
          </View>

          <View
            testID="brief-read-all" accessibilityLabel={t(props.doneCount()===props.totalCount()?"briefing.resetAll":"briefing.markAll")}
            accessibilityState={{disabled:props.busy()}}
            onPress={()=>{ if (!props.busy()) props.onMarkAllRead(); }}
            role="button"
            style={{ cursor: "pointer" }}
            class="rounded-lg px-2.5 py-1.5 hover:bg-secondary active:opacity-75"
          >
            <Text class="text-[12px] font-medium text-muted-foreground">
              {t(props.doneCount()===props.totalCount()?"briefing.resetAll":"briefing.markAll")}
            </Text>
          </View>
        </View>
      </View>

      <If when={props.unreadOnly() && !props.groups().length}>
        <View class="items-center gap-3 py-6">
          <Text class="text-[14px] text-muted-foreground">{t("briefing.noUnread")}</Text>
          <View testID="brief-show-all" role="button" onPress={props.onToggleUnreadOnly}
            accessibilityLabel={t("briefing.showAll")} style={{cursor:"pointer"}}
            class="rounded-lg bg-secondary px-3 py-2 hover:bg-muted active:opacity-75">
            <Text class="text-[13px] text-foreground">{t("briefing.showAll")}</Text>
          </View>
        </View>
      </If>
      <View class="gap-5">
        <Each of={props.groups()}>
          {(grp, gIdx) => (
            <View class="gap-2.5">
              <View class="flex-row items-center gap-2.5 px-0.5">
                <Text class="text-[11px] font-mono text-muted-foreground">
                  {ROMAN[gIdx()] || String(gIdx() + 1)}.
                </Text>
                <Text class="text-[12px] font-semibold tracking-wide text-foreground/85">
                  {grp().group}
                </Text>
                <View style={{ height: 1 }} class="flex-1 bg-border/70" />
                <Text class="text-[10.5px] font-mono text-muted-foreground">
                  {grp().items.length} 条
                </Text>
              </View>

              <If
                when={props.mode() === "detail"}
                else={
                  <View class="rounded-2xl border border-border bg-card overflow-hidden">
                    <Each of={grp().items}>
                      {(entry, rowIdx) => {
                        const item = () => entry().item;
                        const isExpanded = () => Boolean(props.expandedIds()[item().id]);
                        const isMuted = () => props.preference(item().id) === "not_interested";
                        const briefImg = () => props.visibleImage(item().image);
                        return (
                          <View
                            class={
                              rowIdx() > 0
                                ? `border-t border-border/75 ${isMuted() ? "opacity-75" : ""}`
                                : isMuted()
                                  ? "opacity-75"
                                  : ""
                            }
                          >
                            <View
                              testID={`brief-row-${item().id}`} accessibilityLabel={item().headline}
                              accessibilityState={{selected:!!props.expandedIds()[item().id]}}
                              onPress={() => props.onToggleExpand(item().id)}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="flex-row items-center gap-3 px-4 py-3 hover:bg-secondary/45 active:opacity-80"
                            >
                              <Text class="text-[12px] font-mono text-muted-foreground" style={{ width: 22 }}>
                                {String(entry().index).padStart(2, "0")}
                              </Text>

                              <View class="flex-1 min-w-0 gap-0.5">
                                <Text
                                  class={
                                    item().isRead
                                      ? "text-[13.5px] leading-[20px] text-muted-foreground"
                                      : "text-[13.5px] leading-[20px] font-medium text-foreground"
                                  }
                                >
                                  {item().headline}
                                </Text>
                                <If when={Boolean(item().headlineOrig && item().headlineOrig !== item().headline)}>
                                  <Text class="text-[12px] leading-[16px] text-muted-foreground/75 line-clamp-1">
                                    {item().headlineOrig}
                                  </Text>
                                </If>
                              </View>

                              <View class="flex-row items-center gap-2.5">
                                <If when={!isExpanded() && Boolean(briefImg())}>
                                  <View
                                    style={{ width: 48, height: 32, flexShrink: 0 }}
                                    class="rounded-md overflow-hidden border border-border/70 bg-muted/60"
                                  >
                                    <Image
                                      src={briefImg()!}
                                      fadeDuration={120}
                                      onLoad={(e) => props.onImageLoad(briefImg()!, e)}
                                      onError={() => props.onImageError(briefImg()!)}
                                      style={{ width: 48, height: 32, objectFit: "cover" }}
                                    />
                                  </View>
                                </If>
                                <If when={item().mergedCount > 1}>
                                  <View class="rounded bg-secondary px-1.5 py-0.5">
                                    <Text class="text-[10.5px] text-muted-foreground">
                                      {item().mergedCount} 源交叉
                                    </Text>
                                  </View>
                                </If>
                                <Text class="text-[12px] text-muted-foreground">
                                  {item().sources[0] || ""}
                                </Text>
                                <If when={item().isRead}>
                                  <Ico icon={Check} size={13} class="text-emerald-600 dark:text-emerald-400" />
                                </If>
                                <Ico
                                  icon={isExpanded() ? ChevronDown : ChevronRight}
                                  size={14}
                                  class="text-muted-foreground"
                                />
                              </View>
                            </View>

                            <If when={isExpanded()}>
                              <View class="px-4 pb-3.5 pt-0.5 gap-2.5" style={{ paddingLeft: 50 }}>
                                <View
                                  onPress={() => props.onOpenBrief(item())}
                                  role="button"
                                  style={{ cursor: "pointer" }}
                                  class="flex-row items-start gap-4 rounded-xl p-1 -m-1 hover:bg-secondary/35 active:opacity-85"
                                >
                                  <Text class="flex-1 text-[12.5px] leading-[20px] text-muted-foreground">
                                    {item().summary}
                                  </Text>
                                  <If when={Boolean(briefImg())}>
                                    <View
                                      style={{ width: 108, height: 72, flexShrink: 0 }}
                                      class="rounded-lg overflow-hidden border border-border/75 bg-muted/60"
                                    >
                                      <Image
                                        src={briefImg()!}
                                        fadeDuration={140}
                                        onLoad={(e) => props.onImageLoad(briefImg()!, e)}
                                        onError={() => props.onImageError(briefImg()!)}
                                        style={{ width: 108, height: 72, objectFit: "cover" }}
                                      />
                                    </View>
                                  </If>
                                </View>
                                <View class="flex-row items-center justify-between flex-wrap gap-2">
                                  <View class="flex-row items-center flex-wrap gap-1.5">
                                    <Each of={item().sources}>
                                      {(src) => (
                                        <View class="rounded-md bg-secondary px-2 py-0.5">
                                          <Text class="text-[11px] text-secondary-foreground">{src()}</Text>
                                        </View>
                                      )}
                                    </Each>
                                  </View>
                                  {renderBriefActions(item())}
                                </View>
                              </View>
                            </If>
                          </View>
                        );
                      }}
                    </Each>
                  </View>
                }
              >
                <View class="flex-row flex-wrap gap-3.5">
                  <Each of={grp().items}>{(entry) => renderDispatchCard(entry())}</Each>
                </View>
              </If>
            </View>
          )}
        </Each>
      </View>
    </View>
  );
}
