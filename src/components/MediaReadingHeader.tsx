/**
 * [INPUT]: ReadingTabSettings 提供标签与独立开关。appStore 提供显示偏好。Popup 锚定菜单。
 * [OUTPUT]: MediaReadingHeader 采用方案 A 纯文字轻胶囊标签、语义清晰的 + 自定义按钮与齐平右侧工具栏；极窄分栏自动退回图标胶囊。
 * [POS]: 只控制布局和标签。播放器和正文始终由原组件持有。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View, type ViewRef } from "nsh";
import { companionPrefs } from "../store/appStore";
import { MediaTabSettings, mediaTabItems as tabs } from "./ReadingTabSettings";
import type { CompanionTab } from "../store/mediaReading";
import { sipButtonTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { t } from "../utils/i18n";
import { SIP_LAYOUT } from "../utils/tokens";
import { ArrowLeftRight, Ico, Maximize2, Minimize2, PanelLeftClose, PanelRightClose, Plus } from "./Icons";
import { Popup, popupAnchor, SipPopoverCard } from "./Popup";
import { SipWorkingDot } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

function HeaderToolButton(p: {
  testID: string;
  icon: string;
  iconSize: number;
  width?: number;
  tooltip: () => string;
  tooltipShortcut?: string;
  active?: () => boolean;
  onPress: () => void;
}) {
  const on = () => Boolean(p.active?.());
  return (
    <View
      testID={p.testID}
      role="button"
      accessibilityLabel={p.tooltip()}
      accessibilityState={{ selected: on() }}
      tooltip={<SipTooltip label={p.tooltip} shortcut={p.tooltipShortcut} />}
      onPress={p.onPress}
      activeStyle={sipIconPressStyle(false)}
      style={{ width: p.width ?? 26, height: 26, flexShrink: 0, cursor: "pointer", ...sipButtonTransition() }}
      class={
        on()
          ? "items-center justify-center rounded-md border border-border/60 bg-card"
          : "items-center justify-center rounded-md border border-transparent hover:bg-accent"
      }
    >
      <Ico icon={p.icon} size={p.iconSize} class={on() ? "text-foreground" : "text-muted-foreground"} />
    </View>
  );
}

export function MediaReadingHeader(p: {
  active: () => CompanionTab;
  busyTabs?: () => Partial<Record<CompanionTab, boolean>>;
  choose: (id: CompanionTab) => void;
  transcript: () => boolean;
  width: () => number;
  focused: () => boolean;
  reserveWindowButtons: () => boolean;
  aaRef: (ref: ViewRef) => void;
  aaOpen: () => boolean;
  toggleAa: () => void;
  swap: () => void;
  toggleFocus: () => void;
  collapse: () => void;
}) {
  const menu = signal(false);
  const anchor = popupAnchor();
  const left = () => companionPrefs().mediaPanelLeft;
  const visible = computed(() => (Object.keys(tabs) as CompanionTab[]).filter(id =>
    id === "transcript" ? p.transcript() : id === "chat" || companionPrefs().mediaTabs.includes(id)));
  const baseInset = () => p.reserveWindowButtons() ? SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT : 10;
  // 五个图标胶囊（24×5 + 2×4）加 + 按钮与右侧工具栏约需 276 点；窗口按钮也在本栏时为工具单独留一行。
  const stacked = () => !p.focused() && p.width() - baseInset() < 146 + 26 * visible().length;
  // 常规宽度始终纯文字轻胶囊（不与图标混排）；空间收紧先缩小内边距，仍放不下再降级为纯图标胶囊 + Tooltip。
  const mode = computed<"text" | "compact" | "icons">(() => {
    const space = stacked() ? p.width() - 40 : p.width() - baseInset() - (p.focused() ? 94 : 150);
    const estWidth = (padX: number, gap: number) =>
      visible().reduce(
        (sum, id) =>
          sum + padX * 2 + 2 +
          Array.from(tabs[id].label()).reduce((w, c) => w + (c.charCodeAt(0) > 255 ? 13 : 7), 0),
        0,
      ) + Math.max(0, visible().length - 1) * gap;
    if (space >= estWidth(10, 4)) return "text";
    if (space >= estWidth(6, 2)) return "compact";
    return "icons";
  });
  const isIcons = () => mode() === "icons";
  const inset = () => p.reserveWindowButtons() ? SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT : (isIcons() ? 8 : 10);
  const tabPadX = () => mode() === "text" ? 10 : 6;
  const toolW = () => isIcons() ? 24 : 26;
  return (
    <View
      desktop={{ windowDrag: true }}
      testID="media-reading-header"
      class={isIcons() ? "flex-row items-center bg-sip-companion pr-2 border-b border-border overflow-hidden" : "flex-row items-center bg-sip-companion pr-2.5 border-b border-border overflow-hidden"}
      style={{
        height: stacked() ? 76 : 44,
        flexShrink: 0,
        paddingTop: stacked() ? 32 : 0,
        paddingLeft: stacked() ? 10 : inset(),
      }}
    >
      <View class={mode() === "text" ? "flex-row items-center gap-1" : "flex-row items-center gap-0.5"} style={{ flexShrink: 0 }}>
        <Each of={visible()} key={id => id}>{id => {
          const active = () => id() === p.active();
          const tabBusy = () => Boolean(p.busyTabs?.()?.[id()]);
          const tab = tabs[id()];
          return (
            <View
              testID={"media-tab-" + id()}
              role="tab"
              accessibilityLabel={tab.label()}
              accessibilityState={{ selected: active() }}
              onPress={() => p.choose(id())}
              tooltip={<SipTooltip label={tab.label} disabled={() => !isIcons()} />}
              activeStyle={sipPressStyle(false, isIcons() ? 0.92 : 0.96)}
              style={
                isIcons()
                  ? { width: 24, height: 26, flexShrink: 0, cursor: "pointer", ...sipButtonTransition() }
                  : { height: 28, paddingLeft: tabPadX(), paddingRight: tabPadX(), flexShrink: 0, cursor: "pointer", ...sipButtonTransition() }
              }
              class={
                active()
                  ? isIcons()
                    ? "items-center justify-center rounded-md border border-border/60 bg-card relative"
                    : "flex-row items-center justify-center gap-1 rounded-md border border-border/60 bg-card"
                  : isIcons()
                    ? "items-center justify-center rounded-md border border-transparent hover:bg-accent relative"
                    : "flex-row items-center justify-center gap-1 rounded-md border border-transparent hover:bg-accent"
              }
            >
              <If
                when={isIcons()}
                else={
                  <>
                    <Text
                      class={
                        active()
                          ? "text-[12px] font-semibold text-foreground"
                          : "text-[12px] font-medium text-muted-foreground"
                      }
                    >
                      {tab.label()}
                    </Text>
                    <If when={tabBusy()}>
                      <SipWorkingDot size={9} />
                    </If>
                  </>
                }
              >
                <Ico icon={tab.icon} size={14} class={active() ? "text-foreground" : "text-muted-foreground"} />
                <If when={tabBusy()}>
                  <View class="absolute top-0.5 right-0.5">
                    <SipWorkingDot size={7} />
                  </View>
                </If>
              </If>
            </View>
          );
        }}</Each>
        <View ref={anchor.ref} style={{ marginLeft: 2, flexShrink: 0 }}>
          <View
            testID="media-tab-menu"
            role="button"
            accessibilityLabel={t("media.readingTabs")}
            accessibilityState={{ selected: menu() }}
            tooltip={<SipTooltip label={() => t("media.readingTabs")} disabled={menu} />}
            onPress={() => menu.update(v => !v)}
            activeStyle={sipIconPressStyle(false)}
            style={{ width: isIcons() ? 22 : 24, height: 24, flexShrink: 0, cursor: "pointer", ...sipButtonTransition() }}
            class={
              menu()
                ? "items-center justify-center rounded-md border border-border/60 bg-card"
                : "items-center justify-center rounded-md border border-transparent hover:bg-accent"
            }
          >
            <Ico icon={Plus} size={14} class={menu() ? "text-foreground" : "text-muted-foreground"} />
          </View>
        </View>
      </View>
      <If when={menu()}>
        <Popup anchor={anchor} close={() => menu.set(false)}>
          <SipPopoverCard class="w-[256px] p-3"><MediaTabSettings /></SipPopoverCard>
        </Popup>
      </If>
      <View class="flex-1" />
      <View
        class={isIcons() ? "flex-row items-center gap-0.5 pl-1" : "flex-row items-center gap-0.5 pl-1.5"}
        style={stacked() ? { position: "absolute", right: 10, top: 8 } : { flexShrink: 0 }}
      >
        <If when={p.active() !== "cards"}>
          <View
            ref={p.aaRef}
            role="button"
            testID="media-typography"
            onPress={p.toggleAa}
            accessibilityLabel={t("media.typography")}
            accessibilityState={{ selected: p.aaOpen() }}
            tooltip={<SipTooltip label={() => t("media.typography")} disabled={p.aaOpen} />}
            activeStyle={sipIconPressStyle(false)}
            style={{ width: isIcons() ? 26 : 28, height: 26, flexShrink: 0, cursor: "pointer", ...sipButtonTransition() }}
            class={
              p.aaOpen()
                ? "items-center justify-center rounded-md border border-border/60 bg-card"
                : "items-center justify-center rounded-md border border-transparent hover:bg-accent"
            }
          >
            <Text class={p.aaOpen() ? "text-[12px] font-semibold text-foreground" : "text-[12px] font-semibold text-muted-foreground"}>Aa</Text>
          </View>
        </If>
        <If when={!p.focused()}>
          <HeaderToolButton
            testID="media-swap"
            icon={ArrowLeftRight}
            iconSize={13}
            width={toolW()}
            onPress={p.swap}
            tooltip={() => t(left() ? "media.moveRight" : "media.moveLeft")}
          />
        </If>
        <HeaderToolButton
          testID="media-focus"
          icon={p.focused() ? Minimize2 : Maximize2}
          iconSize={13}
          width={toolW()}
          active={p.focused}
          onPress={p.toggleFocus}
          tooltip={() => t(p.focused() ? "command.leaveFocus" : "command.focusReading")}
          tooltipShortcut={p.focused() ? "Esc" : undefined}
        />
        <If when={!p.focused()}>
          <HeaderToolButton
            testID="media-collapse"
            icon={left() ? PanelLeftClose : PanelRightClose}
            iconSize={14}
            width={toolW()}
            onPress={p.collapse}
            tooltip={() => t("media.collapseReading")}
          />
        </If>
      </View>
    </View>
  );
}
