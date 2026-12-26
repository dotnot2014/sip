/**
 * [INPUT]: NavAccent 只在新选中栏目时滑入底色。updaterPhase 切换更新操作，进度条独立刷新。书架拖入与主面板共用入库逻辑。savedTotal 汇总本地收藏数。SidebarHeader 承载字标、搜索与栏目历史。appStore 提供栏目开关与明暗/主题切换函数。SidebarSubscriptions 承担「订阅」区（跨模态分组、四维排序、拖拽重排、来源分支与多本地 Obsidian 文件夹）。SIP_THEMES 提供五套主题快捷菜单。SipTooltip 提供折叠导航栏与顶部/底部图标的自定义提示。
 * [OUTPUT]: 抽屉编辑完成后返回原面板。导航行公开选中状态与名称。覆盖列表时只关闭侧栏，不改变常规折叠偏好。提供订阅列表共用的滚动视口。探索发现和电子书架分列两组。电子书架隐藏角标。剪藏与导入通过 `isClipsHubChannel` 高亮并右键直达全部/文章/音视频。Sidebar 提供每日阅读、3 项聚合书房（电子书架/收藏/知识本）、订阅区委托及左下角设置/明暗切换。语言决定字标。
 * [POS]: SipShell 左栏。书架接收文件拖入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { NavAccent } from "./ActionMotion";
import { SIP_ACCENT, SIP_BACKDROP, SIP_LAYOUT, SIP_THEMES } from "../utils/tokens";
import { colorScheme, computed, effect, Image, locale, Scroll, signal, Text, View } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import {
  activeAssistantPersona,
  assistantPersonaModalOpen,
  assistantSidebarLabel,
  assistantUnreadCount,
  openLearningAssistant,
} from "../store/assistant";
import { resolveAssistantAvatarSource } from "../utils/assistantPersonas";
import {
  activeChannel,
  activeColorMode,
  activeTasks,
  activeThemeId,
  availableUpdate,
  commandOpen,
  enterSidebarEditMode,
  escapeDismissTick,
  exitSidebarEditMode,
  hideSidebarModule,
  highlights,
  importLocalMediaViaPicker,
  mediaCollections,
  obsidianSources,
  openClipsHub,
  openDiscoverPage,
  openKnowledgeHub,
  openSavedHub,
  savedTotal,
  openSettingsPage,
  resetSidebarModules,
  rssPersonalFeeds,
  selectChannel,
  setAppColorMode,
  setAppTheme,
  sidebarCollapsed,
  sidebarEditMode,
  sidebarWidth,
  sipSettings,
  settingsSection,
  socialFeeds,
  subscribedQiaomuSources,
  subscribedShows,
  toggleAppColorMode,
  updateSipTypography,
  vocabBook,
} from "../store/appStore";
import {
  countVisibleSidebarModules,
  hasVisibleStudySection,
  hasVisibleTopNav,
  isSidebarModuleVisible,
} from "../utils/sidebarVisibility";
import { isClipsHubChannel } from "../utils/clipsHub";
import {
  calibreModalOpen,
  importBooksViaPicker,
  importDroppedBooks,
  books,
  openBookReader,
  openBookshelf,
  readingBooks,
  restoreStarterLibrary,
} from "../store/bookStore";
import { showImportedBook } from "./shelfSession";
import { restartToApplyUpdate, updaterPhase, updaterState } from "../store/updater";
import {
  failedActivityCount,
  openActivityCenter,
  runningActivityCount,
} from "../store/activity";
import { SipSpinner } from "./SipArt";
import { Ico } from "./Icons";
import type { BrowseDirection } from "../store/navigation";
import { SidebarHeader } from "./SidebarHeader";
import { t } from "../utils/i18n";
import type { KubaiIconName } from "../utils/kubaiIconsData";
import { KubaiIcon } from "./KubaiIcon";
import { openSubscriptionManager } from "./FeedGroups";
import { showFolderDialog } from "./SettingsObsidianPanel";
import { PlatformIcon } from "./PlatformIcon";
import { SidebarEditCheckRow } from "./SidebarEditRow";
import { SidebarSubscriptions } from "./SidebarSubscriptions";
import { SipBrewLogo } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

export function Sidebar(props: { width?: number; onDismiss?: () => void; navigate: (direction: BrowseDirection) => void }) {
  const personalTreeOpen = signal(false);
  const booksTreeOpen = signal(false);
  const bookFileDragOver = signal(false);
  const themeBtnHovered = signal(false);
  const editBtnHovered = signal(false);
  const activityBtnHovered = signal(false);

  let lastEscTick = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick !== lastEscTick) {
      lastEscTick = tick;
      if (sidebarEditMode()) {
        exitSidebarEditMode();
      }
    }
  });

  const runningGlobalTask = computed(
    () =>
      activeChannel().mode !== "settings"
        ? activeTasks().find((t) => !t.done && t.kind === "model") ?? null
        : null
  );
  const dueVocabCount = computed(() => vocabBook()?.stats.dueCount ?? 0);
  const totalSubsUnread = computed(() => {
    const muted = new Set(sipSettings().mutedSocialFeedIds ?? []);
    let total = 0;
    for (const s of subscribedQiaomuSources()) total += Math.max(0, s.unreadCount || 0);
    for (const f of rssPersonalFeeds()) total += Math.max(0, f.unreadCount || 0);
    if (sipSettings().showSocial !== false) {
      for (const f of socialFeeds()) {
        if (!muted.has(f.id)) total += Math.max(0, f.unreadCount || 0);
      }
    }
    for (const sh of subscribedShows()) total += Math.max(0, sh.unplayed || 0);
    for (const obs of obsidianSources()) total += Math.max(0, obs.unreadCount || 0);
    return total;
  });
  const totalClipsCount = computed(() => {
    let total = mediaCollections().linkCount + mediaCollections().localCount;
    for (const obs of obsidianSources()) total += Math.max(0, obs.fileCount || 0);
    return total;
  });
  const isClipsActive = () => isClipsHubChannel(activeChannel());

  function NavRow(props: {
    testID?: string;
    label: string | (() => string);
    icon?: string;
    kubai?: KubaiIconName | (() => KubaiIconName);
    active: () => boolean;
    badge?: () => string;
    accentBadge?: boolean;
    indent?: number;
    onContextMenu?: (e: { pagePosition: { x: number; y: number } }) => void;
    onPress: () => void;
  }) {
    const hovered = signal(false);
    return (
      <View
        testID={props.testID}
        onPress={props.onPress}
        onContextMenu={props.onContextMenu}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        role="button"
        accessibilityLabel={typeof props.label === "function" ? props.label() : props.label}
        accessibilityState={{ selected: props.active() }}
        style={{
          minHeight: 33,
          paddingLeft: 10 + (props.indent ?? 0) * 12,
          cursor: "pointer",
        }}
        class={
          props.active()
            ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-sip-dot/[0.065] dark:bg-sip-dot/[0.13] border border-transparent pr-2.5 py-1 active:opacity-80"
            : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2.5 py-1 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
        }
      >
        <NavAccent active={props.active}/>
        <View class="flex-row items-center gap-2 flex-1 min-w-0">
          <View style={{ flexShrink: 0, width: 17, height: 17 }} class="items-center justify-center">
            <If
              when={Boolean(props.kubai)}
              else={
                <If when={props.icon}>
                  {(ic) => (
                    <Ico
                      icon={ic()}
                      size={14}
                      class={props.active() ? SIP_ACCENT.text : "text-muted-foreground"}
                    />
                  )}
                </If>
              }
            >
              <KubaiIcon
                name={props.kubai!}
                size={17}
                active={props.active}
                hovered={hovered}
              />
            </If>
          </View>
          <Text
            class={
              props.active()
                ? "line-clamp-1 text-[13.5px] leading-[20px] font-semibold text-foreground flex-1 min-w-0"
                : "line-clamp-1 text-[13.5px] leading-[20px] font-medium text-foreground/80 flex-1 min-w-0"
            }
          >
            {typeof props.label === "function" ? props.label() : props.label}
          </Text>
        </View>
        <If when={props.badge && props.badge() !== ""}>
          <View
            style={{ flexShrink: 0 }}
            class={
              props.accentBadge
                ? "rounded-full bg-sip-dot/12 px-1.5 py-0.5"
                : "px-0.5"
            }
          >
            <Text
              testID={props.testID ? props.testID + "-count" : undefined}
              class={
                props.accentBadge
                  ? "text-[10px] font-semibold text-sip-accent"
                  : props.active() ? "text-[11.5px] tabular-nums font-medium text-sip-accent" : "text-[11.5px] tabular-nums text-muted-foreground"
              }
            >
              {props.badge?.()}
            </Text>
          </View>
        </If>
      </View>
    );
  }

  function RailIconBtn(props: {
    icon?: string;
    kubai?: KubaiIconName | (() => KubaiIconName);
    label: string;
    shortcut?: string;
    active: () => boolean;
    onPress: () => void;
    onContextMenu?: (e: { pagePosition: { x: number; y: number } }) => void;
    testID?: string;
  }) {
    const hovered = signal(false);
    return (
      <View
        testID={props.testID}
        onPress={props.onPress}
        onContextMenu={props.onContextMenu}
        onMouseEnter={() => hovered.set(true)}
        onMouseLeave={() => hovered.set(false)}
        role="button"
        accessibilityLabel={props.label}
        accessibilityState={{ selected: props.active() }}
        tooltip={<SipTooltip label={props.label} shortcut={props.shortcut} placement="right" />}
        style={{ width: 36, height: 36, cursor: "pointer" }}
        class={
          props.active()
            ? "rounded-xl bg-card border border-border items-center justify-center shadow-sm"
            : "rounded-xl border border-transparent hover:bg-accent active:opacity-75 items-center justify-center"
        }
      >
        <NavAccent active={props.active} compact/>
        <If
          when={Boolean(props.kubai)}
          else={
            <If when={props.icon}>
              {(ic) => (
                <Ico
                  icon={ic()}
                  size={16}
                  class={props.active() ? SIP_ACCENT.text : "text-muted-foreground"}
                />
              )}
            </If>
          }
        >
          <KubaiIcon
            name={props.kubai!}
            size={17}
            active={props.active}
            hovered={hovered}
          />
        </If>
      </View>
    );
  }

  return (
    <If
      when={Boolean(props.onDismiss) || !sidebarCollapsed()}
      else={
        /* 80px Compact Icon-Only Navigation Rail framing macOS traffic lights cleanly with Native Sidebar Vibrancy */
        <View
          macos={SIP_BACKDROP.sidebar}
          class="bg-sidebar/[0.48] dark:bg-sidebar/[0.62] border-r border-border flex-col items-center justify-between"
          style={{ width: SIP_LAYOUT.COLLAPSED_RAIL_W, flexShrink: 0 }}
        >
          <View class="w-full items-center">
            <View desktop={{ windowDrag: true }} class="w-full" style={{ height: SIP_LAYOUT.TITLEBAR_SAFE_H }} />
            <View class="items-center gap-2 pb-3 border-b border-border w-full">
              <View
                onPress={() => sidebarCollapsed.set(false)}
                role="button"
                tooltip={<SipTooltip label={() => t("common.expandSidebar")} placement="right" />}
                style={{ cursor: "pointer" }}
                class="active:opacity-75"
              >
                <SipBrewLogo size={24} />
              </View>
              <RailIconBtn
                testID="sidebar-expand-btn"
                kubai="sidebar"
                label={t("common.expandSidebar")}
                active={() => false}
                onPress={() => sidebarCollapsed.set(false)}
              />
              <RailIconBtn
                kubai="command"
                label={t("nav.globalSearch")}
                shortcut="Mod+K"
                active={() => commandOpen()}
                onPress={() => commandOpen.set(true)}
              />
            </View>
          </View>

          <Scroll smoothWheel class="flex-1 w-full" contentClass="items-center gap-1 py-3">
            <If when={isSidebarModuleVisible(sipSettings(), "assistant")}>
              <View
                testID="sidebar-assistant-rail-btn"
                onPress={() => void openLearningAssistant()}
                role="button"
                accessibilityLabel={assistantSidebarLabel()}
                tooltip={<SipTooltip label={() => assistantSidebarLabel()} placement="right" />}
                style={{ width: 36, height: 36, cursor: "pointer" }}
                class={
                  activeChannel().mode === "assistant"
                    ? "rounded-xl bg-card border border-border items-center justify-center shadow-sm"
                    : "rounded-xl border border-transparent hover:bg-accent active:opacity-75 items-center justify-center"
                }
              >
                <View style={{ width: 22, height: 22 }} class="rounded-full overflow-hidden border border-border/70">
                  <Image
                    src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                    style={{ width: 22, height: 22 }}
                    class="object-cover"
                  />
                </View>
                <If when={assistantUnreadCount() > 0}>
                  <View
                    class="absolute rounded-full bg-sip-dot"
                    style={{ width: 7, height: 7, top: 4, right: 4 }}
                  />
                </If>
              </View>
            </If>
            <If when={isSidebarModuleVisible(sipSettings(), "forYou")}>
              <RailIconBtn
                kubai="sun"
                label={t("nav.forYou")}
                active={() => activeChannel().mode === "recommend"}
                onPress={() => void selectChannel({ mode: "recommend", label: t("nav.forYou") })}
              />
            </If>
            <If when={isSidebarModuleVisible(sipSettings(), "allSubs")}>
              <RailIconBtn
                kubai="folder"
                label={t("nav.allSubscriptions")}
                active={() => activeChannel().mode === "all" || activeChannel().mode === "personal"}
                onPress={() => {
                  sidebarCollapsed.set(false);
                  void selectChannel({ mode: "all", label: t("nav.allSubscriptions") });
                }}
              />
            </If>
            <If when={isSidebarModuleVisible(sipSettings(), "discover")}>
              <RailIconBtn
                kubai="compass"
                label={t("nav.discover")}
                active={() => activeChannel().mode === "discover"}
                onPress={() => openDiscoverPage()}
              />
            </If>
            <If when={hasVisibleTopNav(sipSettings()) && hasVisibleStudySection(sipSettings())}>
              <View class="w-6 my-1 border-t border-border" />
            </If>
            <If when={isSidebarModuleVisible(sipSettings(), "bookshelf")}>
              <RailIconBtn
                kubai="book-open"
                label={t("nav.myBookshelf")}
                active={() =>
                  activeChannel().mode === "books" || activeChannel().mode === "book-reader"
                }
                onPress={() => openBookshelf("all")}
              />
            </If>
            <If when={isSidebarModuleVisible(sipSettings(), "clips")}>
              <RailIconBtn
                kubai="inbox-arrow-down"
                label={t("nav.clipsAndImports")}
                active={isClipsActive}
                onPress={() => void openClipsHub()}
              />
            </If>
            <If when={isSidebarModuleVisible(sipSettings(), "saved")}>
              <RailIconBtn
                kubai="bookmark"
                label={t("nav.saved")}
                active={() =>
                  activeChannel().mode === "bookmarks" || activeChannel().mode === "x_bookmarks"
                }
                onPress={() => void openSavedHub()}
              />
            </If>
            <If when={isSidebarModuleVisible(sipSettings(), "knowledge")}>
              <RailIconBtn
                kubai="book-text"
                label={t("nav.knowledgeHub")}
                active={() => {
                  const m = activeChannel().mode;
                  return m === "highlights" || m === "vocab" || m === "stats";
                }}
                onPress={() => void openKnowledgeHub()}
              />
            </If>
            <If when={isSidebarModuleVisible(sipSettings(), "walk")}>
              <RailIconBtn
                kubai="shuffle"
                label={t("nav.walk")}
                active={() => activeChannel().mode === "walk"}
                onPress={() => void selectChannel({ mode: "walk", label: t("nav.walk") })}
              />
            </If>
            <If when={hasVisibleTopNav(sipSettings()) || hasVisibleStudySection(sipSettings())}>
              <View class="w-6 my-1 border-t border-border" />
            </If>
            <If when={isSidebarModuleVisible(sipSettings(), "social")}>
              <RailIconBtn
                kubai="message-circle"
                label={t("nav.allSocial")}
                active={() => activeChannel().mode === "social"}
                onPress={() => void selectChannel({ mode: "social", label: t("nav.allSocial") })}
              />
            </If>
            <RailIconBtn
              kubai="tv"
              label={t("nav.allMedia")}
              active={() => {
                const ch = activeChannel();
                return ch.mode === "media" && !ch.collection;
              }}
              onPress={() => void selectChannel({ mode: "media", label: t("nav.allMedia") })}
            />
          </Scroll>

          <View class="w-full items-center gap-1 py-2.5 border-t border-border">
            <RailIconBtn
              testID="sidebar-collapsed-color-mode-btn"
              kubai={() => (colorScheme() === "dark" ? "sun" : "moon")}
              label={t("nav.toggleColorMode")}
              active={() => false}
              onPress={() => void toggleAppColorMode()}
              onContextMenu={(e) => {
                const items: MenuItem[] = [
                  {
                    label: t("appearance.lightMode"),
                    checked: activeColorMode() === "light",
                    onSelect: () => void setAppColorMode("light"),
                  },
                  {
                    label: t("appearance.darkMode"),
                    checked: activeColorMode() === "dark",
                    onSelect: () => void setAppColorMode("dark"),
                  },
                  {
                    label: t("appearance.followSystem"),
                    checked: activeColorMode() === "system",
                    onSelect: () => void setAppColorMode("system"),
                  },
                  { type: "separator" },
                  ...SIP_THEMES.map((theme) => ({
                    label: `${theme.name}${theme.isDefault ? t("common.defaultParen") : ""}`,
                    checked: activeThemeId() === theme.id,
                    onSelect: () => void setAppTheme(theme.id),
                  })),
                ];
                void Menu.popup(items, e.pagePosition);
              }}
            />
            <RailIconBtn
              kubai="settings"
              label={t("nav.settings")}
              shortcut="⌘,"
              active={() => activeChannel().mode === "settings"}
              onPress={() => openSettingsPage(availableUpdate() ? "about" : settingsSection())}
            />
          </View>
        </View>
      }
    >
      <View
        macos={SIP_BACKDROP.sidebar}
        class="bg-sidebar/[0.48] dark:bg-sidebar/[0.62] flex-col relative"
        testID="sidebar-expanded"
        style={{ width: props.width ?? sidebarWidth(), flexShrink: 0 }}
      >
        {/* Traffic-Light Safe Drag Strip aligned to titleBar.height (36px) */}
        <View desktop={{ windowDrag: true }} style={{ height: SIP_LAYOUT.TITLEBAR_SAFE_H }} />

        {/* Serene Brand Header (or quiet In-Place Edit Header when editing) */}
        <View class="px-3.5 pb-2.5">
          <If
            when={!sidebarEditMode()}
            else={
              <View class="flex-row items-center justify-between" style={{ height: 30 }}>
                <Text class="text-[13px] font-semibold text-foreground">
                  编辑侧栏
                </Text>
                <View
                  testID="sidebar-edit-done-btn"
                  role="button"
                  tooltip={<SipTooltip label="退出编辑" shortcut="Esc" placement="bottom" align="end" />}
                  onPress={() => { exitSidebarEditMode(); props.onDismiss?.(); }}
                  style={{ cursor: "pointer" }}
                  class="rounded-md px-2 py-1 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
                >
                  <Text class={`text-[12.5px] font-semibold ${SIP_ACCENT.text}`}>完成</Text>
                </View>
              </View>
            }
          >
            <SidebarHeader
              navigate={props.navigate}
              collapse={() => props.onDismiss ? props.onDismiss() : sidebarCollapsed.set(true)}
            />
          </If>
        </View>

        {/* Scrollable Calmly Grouped Rail (Things 3 / Apple Books rhythm) */}
        <Scroll
          testID="sidebar-scroll"
          smoothWheel
          class="flex-1"
          contentClass="px-2.5 pt-1 pb-3 gap-4"
          onContextMenu={(e) => {
            if (sidebarEditMode()) return;
            void Menu.popup(
              [
                { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                { label: "恢复默认侧栏", onSelect: () => void resetSidebarModules() },
              ],
              e.pagePosition
            );
          }}
        >
          <If
            when={!sidebarEditMode()}
            else={
              /* In-Place Sidebar Edit Checklist (Apple Music / Mail style) */
              <>
                <View class="gap-0.5">
                  <SidebarEditCheckRow
                    testID="sidebar-edit-assistant"
                    label={t("nav.assistant")}
                    checked={() => isSidebarModuleVisible(sipSettings(), "assistant")}
                    leading={() => (
                      <View style={{ width: 15, height: 15 }} class="rounded-full overflow-hidden border border-border/60">
                        <Image
                          src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                          style={{ width: 15, height: 15 }}
                          class="object-cover"
                        />
                      </View>
                    )}
                    onToggle={() =>
                      void updateSipTypography({
                        showAssistant: !isSidebarModuleVisible(sipSettings(), "assistant"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-for-you"
                    label={t("nav.forYou")}
                    kubai="sun"
                    checked={() => isSidebarModuleVisible(sipSettings(), "forYou")}
                    onToggle={() =>
                      void updateSipTypography({
                        showForYou: !isSidebarModuleVisible(sipSettings(), "forYou"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-all-subs"
                    label={t("nav.allSubscriptions")}
                    kubai="folder"
                    checked={() => isSidebarModuleVisible(sipSettings(), "allSubs")}
                    onToggle={() =>
                      void updateSipTypography({
                        showAllSubs: !isSidebarModuleVisible(sipSettings(), "allSubs"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-discover"
                    label={t("nav.discover")}
                    kubai="compass"
                    checked={() => isSidebarModuleVisible(sipSettings(), "discover")}
                    onToggle={() =>
                      void updateSipTypography({
                        showDiscover: !isSidebarModuleVisible(sipSettings(), "discover"),
                      })
                    }
                  />
                </View>

                <View class="gap-0.5">
                  <Text class="px-2.5 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground">
                    {t("nav.study")}
                  </Text>
                  <SidebarEditCheckRow
                    testID="sidebar-edit-bookshelf"
                    label={t("nav.bookshelf")}
                    kubai="book-open"
                    checked={() => isSidebarModuleVisible(sipSettings(), "bookshelf")}
                    onToggle={() =>
                      void updateSipTypography({
                        showBookshelf: !isSidebarModuleVisible(sipSettings(), "bookshelf"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-clips"
                    label={t("nav.clipsAndImports")}
                    kubai="inbox-arrow-down"
                    checked={() => isSidebarModuleVisible(sipSettings(), "clips")}
                    onToggle={() =>
                      void updateSipTypography({
                        showClips: !isSidebarModuleVisible(sipSettings(), "clips"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-saved"
                    label={t("nav.saved")}
                    kubai="bookmark"
                    checked={() => isSidebarModuleVisible(sipSettings(), "saved")}
                    onToggle={() =>
                      void updateSipTypography({
                        showSaved: !isSidebarModuleVisible(sipSettings(), "saved"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-x-bookmarks"
                    label={t("nav.xBookmarks")}
                    indent={1}
                    leading={() => <PlatformIcon platform="x" size={13} variant="badge" />}
                    checked={() => isSidebarModuleVisible(sipSettings(), "xBookmarks")}
                    dimmed={() => !isSidebarModuleVisible(sipSettings(), "saved")}
                    onToggle={() =>
                      void updateSipTypography({
                        showXBookmarks: !isSidebarModuleVisible(sipSettings(), "xBookmarks"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-knowledge"
                    label={t("nav.knowledgeHub")}
                    kubai="book-text"
                    checked={() => isSidebarModuleVisible(sipSettings(), "knowledge")}
                    onToggle={() => {
                      const next = !isSidebarModuleVisible(sipSettings(), "knowledge");
                      void updateSipTypography({
                        showHighlights: next,
                        showVocab: next,
                        showStats: next,
                      });
                    }}
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-highlights"
                    label={t("nav.highlights")}
                    indent={1}
                    kubai="highlighter"
                    checked={() => isSidebarModuleVisible(sipSettings(), "highlights")}
                    onToggle={() =>
                      void updateSipTypography({
                        showHighlights: !isSidebarModuleVisible(sipSettings(), "highlights"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-vocab"
                    label={t("nav.vocab")}
                    indent={1}
                    kubai="spell-check"
                    checked={() => isSidebarModuleVisible(sipSettings(), "vocab")}
                    onToggle={() =>
                      void updateSipTypography({
                        showVocab: !isSidebarModuleVisible(sipSettings(), "vocab"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-stats"
                    label={t("nav.stats")}
                    indent={1}
                    kubai="chart-bar"
                    checked={() => isSidebarModuleVisible(sipSettings(), "stats")}
                    onToggle={() =>
                      void updateSipTypography({
                        showStats: !isSidebarModuleVisible(sipSettings(), "stats"),
                      })
                    }
                  />
                  <SidebarEditCheckRow
                    testID="sidebar-edit-walk"
                    label={t("nav.walk")}
                    kubai="shuffle"
                    checked={() => isSidebarModuleVisible(sipSettings(), "walk")}
                    onToggle={() =>
                      void updateSipTypography({
                        showWalk: !isSidebarModuleVisible(sipSettings(), "walk"),
                      })
                    }
                  />
                </View>

                <SidebarSubscriptions personalTreeOpen={personalTreeOpen} />
              </>
            }
          >
            {/* Group 1: 今天看什么（高频消费） */}
            <If when={hasVisibleTopNav(sipSettings())}>
              <View class="gap-0.5">
                <If when={isSidebarModuleVisible(sipSettings(), "assistant")}>
                  <View
                    testID="sidebar-assistant-btn"
                    onPress={() => void openLearningAssistant()}
                    onContextMenu={(e) =>
                      void Menu.popup(
                        [
                          {
                            label: t("assistant.switchPersona"),
                            onSelect: () => {
                              void openLearningAssistant();
                              assistantPersonaModalOpen.set(true);
                            },
                          },
                          { type: "separator" },
                          { label: "从侧栏隐藏", onSelect: () => void hideSidebarModule("assistant") },
                          { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                        ],
                        e.pagePosition
                      )
                    }
                    role="button"
                    accessibilityLabel={assistantSidebarLabel()}
                    accessibilityState={{ selected: activeChannel().mode === "assistant" }}
                    style={{ paddingLeft: 10, cursor: "pointer" }}
                    class={
                      activeChannel().mode === "assistant"
                        ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-sip-dot/[0.065] dark:bg-sip-dot/[0.13] border border-transparent pr-2.5 py-1 active:opacity-80"
                        : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2.5 py-1 hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
                    }
                  >
                    <View class="flex-row items-center gap-2 flex-1 min-w-0">
                      <View
                        style={{ flexShrink: 0, width: 18, height: 18 }}
                        class="rounded-full overflow-hidden border border-border/70"
                      >
                        <Image
                          src={resolveAssistantAvatarSource(activeAssistantPersona().avatar)}
                          style={{ width: 18, height: 18 }}
                          class="object-cover"
                        />
                      </View>
                      <Text
                        class={
                          activeChannel().mode === "assistant"
                            ? "line-clamp-1 text-[13.5px] leading-[20px] font-semibold text-foreground flex-1 min-w-0"
                            : "line-clamp-1 text-[13.5px] leading-[20px] font-medium text-foreground/80 flex-1 min-w-0"
                        }
                      >
                        {assistantSidebarLabel()}
                      </Text>
                    </View>
                    <If when={assistantUnreadCount() > 0}>
                      <View class="w-2 h-2 rounded-full bg-sip-dot" style={{ flexShrink: 0 }} />
                    </If>
                  </View>
                </If>
                <If when={isSidebarModuleVisible(sipSettings(), "forYou")}>
                  <NavRow
                    testID="sidebar-for-you-btn"
                    label={() => t("nav.forYou")}
                    kubai="sun"
                    active={() => activeChannel().mode === "recommend"}
                    onContextMenu={(e) =>
                      void Menu.popup(
                        [
                          { label: "从侧栏隐藏", onSelect: () => void hideSidebarModule("forYou") },
                          { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                        ],
                        e.pagePosition
                      )
                    }
                    onPress={() => void selectChannel({ mode: "recommend", label: t("nav.forYou") })}
                  />
                </If>
                <If when={isSidebarModuleVisible(sipSettings(), "allSubs")}>
                  <NavRow
                    testID="sidebar-all-subs"
                    label={() => t("nav.allSubscriptions")}
                    kubai="folder"
                    active={() => activeChannel().mode === "all"}
                    badge={() => (totalSubsUnread() > 0 ? String(totalSubsUnread()) : "")}
                    onContextMenu={(e) =>
                      void Menu.popup(
                        [
                          {
                            label: "管理订阅与分组…",
                            onSelect: () => openSubscriptionManager({ tab: "subscriptions", kind: "all" }),
                          },
                          { type: "separator" },
                          { label: "从侧栏隐藏", onSelect: () => void hideSidebarModule("allSubs") },
                          { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                        ],
                        e.pagePosition
                      )
                    }
                    onPress={() => void selectChannel({ mode: "all", label: t("nav.allSubscriptions") })}
                  />
                </If>
                <If when={isSidebarModuleVisible(sipSettings(), "discover")}>
                  <NavRow
                    testID="sidebar-discover-btn"
                    label={() => t("nav.discover")}
                    kubai="compass"
                    active={() => activeChannel().mode === "discover"}
                    onContextMenu={(e) =>
                      void Menu.popup(
                        [
                          { label: "从侧栏隐藏", onSelect: () => void hideSidebarModule("discover") },
                          { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                        ],
                        e.pagePosition
                      )
                    }
                    onPress={() => openDiscoverPage()}
                  />
                </If>
              </View>
            </If>

            {/* 书房 */}
            <If when={hasVisibleStudySection(sipSettings())}>
              <View class="gap-0.5">
                <Text class="px-2.5 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground">
                  {t("nav.study")}
                </Text>
                <If when={isSidebarModuleVisible(sipSettings(), "bookshelf")}>
                  <View
                    testID="sidebar-bookshelf-drop"
                    onFileDragEnter={() => bookFileDragOver.set(true)}
                    onFileDragLeave={() => bookFileDragOver.set(false)}
                    onFileDrop={(e) => {
                      bookFileDragOver.set(false);
                      void (async () => {
                        const imported = await importDroppedBooks(e);
                        if (imported.firstBook) {
                          showImportedBook(books().findIndex((b) => b.id === imported.firstBook!.id));
                        }
                        if (imported.added === 1 && imported.firstBook) {
                          await openBookReader(imported.firstBook.id);
                        } else if (imported.added > 1) {
                          openBookshelf("all");
                        }
                      })();
                    }}
                    class={
                      bookFileDragOver()
                        ? "rounded-lg border border-sip-dot/30 bg-sip-dot/[0.08]"
                        : "rounded-lg border border-transparent"
                    }
                  >
                    <NavRow
                      testID="sidebar-bookshelf-btn"
                      label={() => (bookFileDragOver() ? t("nav.dropToImportBooks") : t("nav.bookshelf"))}
                      kubai="book-open"
                      active={() => {
                        const ch = activeChannel();
                        return (
                          (ch.mode === "books" && (!ch.filter || ch.filter === "all")) ||
                          ch.mode === "book-reader"
                        );
                      }}
                      onContextMenu={(e) => {
                        const items: MenuItem[] = [
                          { label: t("nav.importLocalBooks"), onSelect: () => void importBooksViaPicker() },
                          { label: t("nav.addFromCalibre"), onSelect: () => calibreModalOpen.set(true) },
                          { label: t("nav.discoverBooks"), onSelect: () => openDiscoverPage("books") },
                          { type: "separator" },
                          {
                            label: booksTreeOpen() ? t("nav.collapseReadingList") : t("nav.expandReadingList"),
                            onSelect: () => booksTreeOpen.update((v) => !v),
                          },
                          { label: t("nav.restoreStarterBooks"), onSelect: () => void restoreStarterLibrary() },
                          { type: "separator" },
                          { label: "从侧栏隐藏", onSelect: () => void hideSidebarModule("bookshelf") },
                          { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                        ];
                        void Menu.popup(items, e.pagePosition);
                      }}
                      onPress={() => openBookshelf("all")}
                    />
                  </View>
                  {/* Opt-in collapsible Currently Reading list (hidden by default to keep Sidebar calm) */}
                  <If when={booksTreeOpen() && readingBooks().length > 0}>
                    <View class="gap-0.5 pl-1">
                      <Each of={readingBooks().slice(0, 3)}>
                        {(bk) => (
                          <NavRow
                            label={bk().title}
                            kubai="book"
                            indent={1}
                            badge={() => `${Math.round((bk().progressFraction || 0) * 100)}%`}
                            active={() => {
                              const ch = activeChannel();
                              return ch.mode === "book-reader" && ch.bookId === bk().id;
                            }}
                            onPress={() => void openBookReader(bk().id)}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                </If>
                <If when={isSidebarModuleVisible(sipSettings(), "clips")}>
                  <NavRow
                    testID="sidebar-clips-btn"
                    label={t("nav.clipsAndImports")}
                    kubai="inbox-arrow-down"
                    active={isClipsActive}
                    badge={() => (totalClipsCount() > 0 ? String(totalClipsCount()) : "")}
                    onContextMenu={(e) => {
                      const items: MenuItem[] = [
                        {
                          label: "全部",
                          onSelect: () => void openClipsHub({ kind: "all" }),
                        },
                        {
                          label: "文章",
                          onSelect: () => void openClipsHub({ kind: "articles" }),
                        },
                        {
                          label: "音视频",
                          onSelect: () => void openClipsHub({ kind: "media" }),
                        },
                        { type: "separator" },
                        {
                          label: "添加本地 / Obsidian 文件夹…",
                          onSelect: () => showFolderDialog(),
                        },
                        {
                          label: "粘贴视频 / 播客链接导入…",
                          onSelect: () => openDiscoverPage("media"),
                        },
                        {
                          label: "导入本地音视频…",
                          onSelect: () => void importLocalMediaViaPicker("managed"),
                        },
                        { type: "separator" },
                        { label: "从侧栏隐藏", onSelect: () => void hideSidebarModule("clips") },
                        { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                      ];
                      void Menu.popup(items, e.pagePosition);
                    }}
                    onPress={() => void openClipsHub()}
                  />
                </If>
                <If when={isSidebarModuleVisible(sipSettings(), "saved")}>
                  <NavRow
                    testID="sidebar-saved-btn"
                    label={() => t("nav.saved")}
                    kubai="bookmark"
                    badge={() => savedTotal() ? String(savedTotal()) : ""}
                    active={() =>
                      activeChannel().mode === "bookmarks" || activeChannel().mode === "x_bookmarks"
                    }
                    onContextMenu={(e) => {
                      const items: (MenuItem | false)[] = [
                        {
                          label: t("nav.savedArticles"),
                          onSelect: () => void openSavedHub("bookmarks"),
                        },
                        {
                          label: t("nav.savedMedia"),
                          onSelect: () => void openSavedHub("media"),
                        },
                        sipSettings().showXBookmarks !== false && {
                          label: t("nav.xBookmarks"),
                          onSelect: () => void selectChannel({ mode: "x_bookmarks", label: t("nav.xBookmarks") }),
                        },
                        { type: "separator" },
                        {
                          label: t("nav.xBookmarksSyncSettings"),
                          onSelect: () => openSettingsPage("x_bookmarks"),
                        },
                        { type: "separator" },
                        { label: "从侧栏隐藏", onSelect: () => void hideSidebarModule("saved") },
                        { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                      ];
                      void Menu.popup(items, e.pagePosition);
                    }}
                    onPress={() => void openSavedHub()}
                  />
                </If>
                <If when={isSidebarModuleVisible(sipSettings(), "knowledge")}>
                  <NavRow
                    testID="sidebar-knowledge-btn"
                    label={() => t("nav.knowledgeHub")}
                    kubai="book-text"
                    badge={() => {
                      if (sipSettings().showVocab && dueVocabCount() > 0) {
                        return String(dueVocabCount());
                      }
                      if (sipSettings().showHighlights && highlights().length > 0) {
                        return String(highlights().length);
                      }
                      return "";
                    }}
                    active={() => {
                      const m = activeChannel().mode;
                      return m === "highlights" || m === "vocab" || m === "stats";
                    }}
                    onContextMenu={(e) => {
                      const items: (MenuItem | false)[] = [
                        sipSettings().showHighlights && {
                          label: t("nav.highlights"),
                          onSelect: () => void openKnowledgeHub("highlights"),
                        },
                        sipSettings().showVocab && {
                          label: t("nav.vocab"),
                          onSelect: () => void openKnowledgeHub("vocab"),
                        },
                        sipSettings().showStats !== false && {
                          label: t("nav.stats"),
                          onSelect: () => void openKnowledgeHub("stats"),
                        },
                        { type: "separator" },
                        { label: "从侧栏隐藏", onSelect: () => void hideSidebarModule("knowledge") },
                        { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                      ];
                      void Menu.popup(items, e.pagePosition);
                    }}
                    onPress={() => void openKnowledgeHub()}
                  />
                </If>
                <If when={isSidebarModuleVisible(sipSettings(), "walk")}>
                  <NavRow
                    testID="sidebar-walk-btn"
                    label={() => t("nav.walk")}
                    kubai="shuffle"
                    active={() => activeChannel().mode === "walk"}
                    onContextMenu={(e) =>
                      void Menu.popup(
                        [
                          { label: "从侧栏隐藏", onSelect: () => void hideSidebarModule("walk") },
                          { label: "编辑侧栏…", onSelect: enterSidebarEditMode },
                        ],
                        e.pagePosition
                      )
                    }
                    onPress={() => void selectChannel({ mode: "walk", label: t("nav.walk") })}
                  />
                </If>
              </View>
            </If>

            {/* 订阅 */}
            <SidebarSubscriptions personalTreeOpen={personalTreeOpen} />
          </If>
        </Scroll>

        {/* Global Model Download Indicator */}
        <If when={runningGlobalTask()}>
          {(task) => (
            <View
              role="button"
              onPress={() => openActivityCenter()}
              style={{ cursor: "pointer" }}
              class="mx-2.5 mb-1.5 px-2.5 py-1.5 rounded-lg bg-muted hover:bg-accent active:opacity-75 gap-1"
            >
              <View class="flex-row items-center justify-between gap-2">
                <Text class="line-clamp-1 text-[11px] text-muted-foreground flex-1">
                  {task().message}
                </Text>
                <Text class="text-[10px] font-mono text-sip-accent">
                  {Math.round(task().progress * 100)}%
                </Text>
              </View>
              <View class="h-1 rounded-full bg-border overflow-hidden">
                <View
                  class="h-full rounded-full bg-sip-dot"
                  style={{ width: `${Math.max(4, Math.round(task().progress * 100))}%` }}
                />
              </View>
            </View>
          )}
        </If>

        {/* Live Background Auto-Update Progress Strip or One-Click Ready Pill */}
        <If when={(updaterPhase() === "downloading" || updaterPhase() === "preparing") && Boolean(availableUpdate())}>
          <View
            testID="sidebar-update-progress"
            role="button"
            onPress={() => openSettingsPage("about")}
            style={{ cursor: "pointer" }}
            class="mx-2.5 mb-1.5 px-2.5 py-1.5 rounded-lg bg-muted hover:bg-accent active:opacity-75 gap-1"
          >
            <View class="flex-row items-center justify-between gap-2">
              <Text class="line-clamp-1 text-[11px] text-muted-foreground flex-1">
                {() => `更新 v${availableUpdate()?.version ?? ""}`}
              </Text>
              <Text class="text-[11px] tabular-nums text-sip-accent">
                {() => updaterPhase() === "preparing" ? "准备安装" : (updaterState().pct > 0 ? `${updaterState().pct}%` : "连接中")}
              </Text>
            </View>
            <View class="h-1 rounded-full bg-border overflow-hidden">
              <View
                class="h-full rounded-full bg-sip-dot"
                style={{ width: `${Math.max(4, updaterState().pct)}%` }}
              />
            </View>
          </View>
        </If>

        <If
          when={
            (updaterPhase() === "ready" || updaterPhase() === "scheduled") &&
            Boolean(availableUpdate())
          }
        >
          <View
            testID="sidebar-update-ready"
            class="mx-2.5 mb-1.5 px-2.5 py-2 rounded-xl border border-[#E5D6C0] dark:border-[#3D3124] bg-sip-dot/[0.05] dark:bg-sip-dot/[0.10] flex-row items-center justify-between gap-2"
          >
            <View
              role="button"
              onPress={() => openSettingsPage("about")}
              style={{ cursor: "pointer" }}
              class="flex-1 min-w-0 hover:opacity-85 active:opacity-75"
            >
              <Text class="text-[11.5px] font-semibold text-foreground line-clamp-1">
                {() => `v${availableUpdate()?.version ?? ""} 已就绪`}
              </Text>
              <Text class="text-[10px] text-muted-foreground line-clamp-1">
                {() => (updaterPhase() === "scheduled" ? "退出时自动安装" : "点击查看更新说明")}
              </Text>
            </View>
            <View
              testID="sidebar-update-restart-btn"
              role="button"
              onPress={() => void restartToApplyUpdate()}
              style={{ cursor: "pointer", flexShrink: 0 }}
              class="rounded-lg bg-sip-accent px-2 py-1 hover:opacity-90 active:opacity-75"
            >
              <Text class="text-[10.5px] font-medium text-white">重启更新</Text>
            </View>
          </View>
        </If>

        <If
          when={!sidebarEditMode()}
          else={
            <View class="border-t border-border px-2.5 py-2 flex-row items-center justify-between gap-2">
              <View
                testID="sidebar-edit-reset-btn"
                role="button"
                onPress={() => void resetSidebarModules()}
                style={{ cursor: "pointer" }}
                class="rounded-md px-2 py-1 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:opacity-75"
              >
                <Text class="text-[11.5px] font-medium text-muted-foreground">恢复默认</Text>
              </View>
              <Text
                testID="sidebar-edit-summary"
                class="text-[11px] tabular-nums text-muted-foreground/75 px-1"
              >
                {() => {
                  const c = countVisibleSidebarModules(sipSettings(), mediaCollections());
                  return `已显示 ${c.visible} / ${c.total}`;
                }}
              </Text>
            </View>
          }
        >
          <View class="border-t border-border px-2.5 py-2 flex-row items-center gap-1">
            <View class="flex-1 min-w-0">
              <NavRow
                label={() => t("nav.settings")}
                kubai="settings"
                active={() => activeChannel().mode === "settings"}
                badge={() =>
                  updaterPhase() === "available" ? t("common.updateAvailable") : ""
                }
                accentBadge
                onPress={() => openSettingsPage(availableUpdate() ? "about" : settingsSection())}
              />
            </View>
            <View
              testID="sidebar-edit-btn"
              onPress={enterSidebarEditMode}
              onMouseEnter={() => editBtnHovered.set(true)}
              onMouseLeave={() => editBtnHovered.set(false)}
              tooltip={<SipTooltip label="编辑侧栏" placement="top" align="end" />}
              role="button"
              accessibilityLabel="编辑侧栏"
              style={{ width: 28, height: 28, cursor: "pointer", flexShrink: 0 }}
              class="rounded-lg border border-transparent hover:bg-accent active:opacity-75 items-center justify-center"
            >
              <KubaiIcon name="sliders" size={14.5} hovered={editBtnHovered} />
            </View>
            <View
              testID="sidebar-activity-btn"
              onPress={() => openActivityCenter()}
              onMouseEnter={() => activityBtnHovered.set(true)}
              onMouseLeave={() => activityBtnHovered.set(false)}
              tooltip={
                <SipTooltip
                  label={() => {
                    const r = runningActivityCount();
                    const f = failedActivityCount();
                    if (r > 0) return t("nav.activityRunning", { count: r });
                    if (f > 0) return t("nav.activityFailed", { count: f });
                    return t("nav.activity");
                  }}
                  shortcut="Mod+Shift+A"
                  placement="top"
                  align="end"
                />
              }
              role="button"
              accessibilityLabel={t("nav.activity")}
              style={{ width: 28, height: 28, cursor: "pointer", flexShrink: 0 }}
              class="rounded-lg border border-transparent hover:bg-accent active:opacity-75 items-center justify-center relative"
            >
              <If
                when={runningActivityCount() > 0}
                else={
                  <KubaiIcon
                    name="inbox"
                    size={14.5}
                    hovered={activityBtnHovered}
                    color={() => (failedActivityCount() > 0 ? "#EF4444" : undefined)}
                  />
                }
              >
                <SipSpinner size={13} color={SIP_ACCENT.mark} trackColor="rgba(128, 128, 128, 0.22)" />
              </If>
              <If when={failedActivityCount() > 0 && runningActivityCount() === 0}>
                <View class="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-red-500" />
              </If>
            </View>
            <View
              testID="sidebar-color-mode-btn"
              onPress={() => void toggleAppColorMode()}
              onMouseEnter={() => themeBtnHovered.set(true)}
              onMouseLeave={() => themeBtnHovered.set(false)}
              tooltip={<SipTooltip label={() => t("nav.toggleColorModeHint")} placement="top" align="end" />}
              onContextMenu={(e) => {
                const items: MenuItem[] = [
                  {
                    label: t("appearance.lightMode"),
                    checked: activeColorMode() === "light",
                    onSelect: () => void setAppColorMode("light"),
                  },
                  {
                    label: t("appearance.darkMode"),
                    checked: activeColorMode() === "dark",
                    onSelect: () => void setAppColorMode("dark"),
                  },
                  {
                    label: t("appearance.followSystem"),
                    checked: activeColorMode() === "system",
                    onSelect: () => void setAppColorMode("system"),
                  },
                  { type: "separator" },
                  ...SIP_THEMES.map((theme) => ({
                    label: `${theme.name}${theme.isDefault ? t("common.defaultParen") : ""}`,
                    checked: activeThemeId() === theme.id,
                    onSelect: () => void setAppTheme(theme.id),
                  })),
                ];
                void Menu.popup(items, e.pagePosition);
              }}
              role="button"
              style={{ width: 28, height: 28, cursor: "pointer", flexShrink: 0 }}
              class="rounded-lg border border-transparent hover:bg-accent active:opacity-75 items-center justify-center"
            >
              <KubaiIcon
                name={() => (colorScheme() === "dark" ? "sun" : "moon")}
                size={15}
                hovered={themeBtnHovered}
              />
            </View>
          </View>
        </If>
      </View>
    </If>
  );
}
