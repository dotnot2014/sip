/**
 * [INPUT]: SettingsIconShelf 提供图标选择。SettingsView 请求原位编辑侧栏。SettingsJump 接收设置卡片位置。SIP_ACCENT 与 SIP_THEMES 提供外观与主题预设。depends on nsh primitives (colorScheme, signal, Text, View), appStore (activeChannel, activeColorMode, activeThemeId, navigateSettings, openKnowledgeHub, selectChannel, setAppColorMode, setAppTheme, settingsSubTab, sipSettings, updateSipTypography), SettingsSegmentedTabs, SettingsSwitchRow, SipSegmentedControl, Icons
 * [OUTPUT]: exports SettingsAppearanceSection with 2 segmented sub-tabs (主题与字体 / 侧栏与列表) managing 5 four-character themes, Light/Dark/System mode, collapsible UI fonts, compact interface language, grouped sidebar module toggles, and stream list density segmented control + preview
 * [POS]: Mounted as Settings › 外观与界面 inside SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { settingAnchor } from "./SettingsJump";
import { colorScheme, signal, Text, View } from "nsh";
import {
  activeChannel,
  activeColorMode,
  activeThemeId,
  activeUiLanguage,
  navigateSettings,
  notify,
  openKnowledgeHub,
  selectChannel,
  setAppColorMode,
  setAppTheme,
  setAppUiLanguage,
  settingsSubTab,
  sipSettings,
  updateSipTypography,
} from "../store/appStore";
import type { SipColorMode, SipUiLanguage } from "../types";
import {
  getUiLanguageAutonym,
  resolvedUiLocale,
  SIP_UI_LANGUAGE_OPTIONS,
  t,
} from "../utils/i18n";
import { getSipTheme, SIP_ACCENT, SIP_THEMES, type SipThemeId } from "../utils/tokens";
import { Check, Globe, Ico, LayoutList, Monitor, Moon, Palette, SlidersHorizontal, Sun } from "./Icons";
import { SettingsSegmentedTabs, SettingsSwitchRow } from "./SettingsPrimitives";
import { SettingsIconShelf } from "./SettingsIconShelf";
import { SettingsUiFontCard } from "./SettingsUiFontCard";
import { SipSegmentedControl } from "./SipChrome";

export function SettingsAppearanceSection(props: { editSidebar: () => void }) {
  const s = sipSettings;
  const activeTab = () => (settingsSubTab() === "layout" ? "layout" : "theme");
  const hoveredThemeId = signal<SipThemeId | null>(null);
  const inspectedTheme = () => getSipTheme(hoveredThemeId() ?? activeThemeId());
  const inspectedPalette = () => inspectedTheme()[colorScheme()];
  const isInspectingActive = () => inspectedTheme().id === activeThemeId();

  return (
    <View class="gap-4">
      <SettingsSegmentedTabs
        tabs={[
          { id: "theme", label: t("settings.tabs.appearanceTheme") },
          { id: "layout", label: t("settings.tabs.appearanceLayout") },
        ]}
        value={activeTab}
        onChange={(id) => settingsSubTab.set(id)}
      />

      <If
        when={activeTab() === "theme"}
        else={
          <View class="gap-5">
            {/* Sidebar & Study Hub Modules Card */}
            <View testID="settings-target-sidebar" ref={settingAnchor("sidebar")} class="rounded-2xl border border-border bg-card p-5 gap-4">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2 flex-1 min-w-0">
                  <Ico icon={SlidersHorizontal} size={14} class={SIP_ACCENT.icon} />
                  <Text class="text-[14px] font-semibold text-foreground">
                    {t("appearance.sidebarModulesTitle")}
                  </Text>
                  <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                    {`· ${t("appearance.sidebarModulesHint")}`}
                  </Text>
                </View>
                <View
                  testID="settings-edit-sidebar-btn"
                  role="button"
                  accessibilityLabel={t("settings.editSidebar")}
                  onPress={props.editSidebar}
                  style={{ cursor: "pointer", flexShrink: 0 }}
                  class="rounded-lg border border-border bg-sidebar hover:bg-accent px-3 py-1.5 active:opacity-75"
                >
                  <Text class="text-[12px] font-medium text-foreground">{t("settings.editSidebar")}</Text>
                </View>
              </View>

              <View class="gap-1.5">
                <Text class="px-1 text-[11px] font-medium text-muted-foreground">
                  {t("appearance.sidebarGroupKnowledge")}
                </Text>
                <View class="rounded-xl border border-border bg-sidebar/60 overflow-hidden">
                  <SettingsSwitchRow
                    testID="toggle-show-highlights"
                    title={t("appearance.showHighlightsTitle")}
                    desc={t("appearance.showHighlightsDesc")}
                    checked={() => s().showHighlights}
                    onToggle={() => {
                      const next = !s().showHighlights;
                      void updateSipTypography({ showHighlights: next });
                      if (!next && activeChannel().mode === "highlights") {
                        if (s().showVocab || s().showStats !== false) {
                          void openKnowledgeHub();
                        } else {
                          void selectChannel({ mode: "qiaomu", label: t("nav.featured") });
                        }
                      }
                    }}
                  />
                  <SettingsSwitchRow
                    testID="toggle-show-vocab"
                    borderedTop
                    title={t("appearance.showVocabTitle")}
                    desc={t("appearance.showVocabDesc")}
                    checked={() => s().showVocab}
                    onToggle={() => {
                      const next = !s().showVocab;
                      void updateSipTypography({ showVocab: next });
                      if (!next && activeChannel().mode === "vocab") {
                        if (s().showHighlights || s().showStats !== false) {
                          void openKnowledgeHub();
                        } else {
                          void selectChannel({ mode: "qiaomu", label: t("nav.featured") });
                        }
                      }
                    }}
                  />
                  <SettingsSwitchRow
                    testID="toggle-show-stats"
                    borderedTop
                    title={t("appearance.showStatsTitle")}
                    desc={t("appearance.showStatsDesc")}
                    checked={() => s().showStats !== false}
                    onToggle={() => {
                      const next = !(s().showStats !== false);
                      void updateSipTypography({ showStats: next });
                      if (!next && activeChannel().mode === "stats") {
                        if (s().showHighlights || s().showVocab) {
                          void openKnowledgeHub();
                        } else {
                          void selectChannel({ mode: "qiaomu", label: t("nav.featured") });
                        }
                      }
                    }}
                  />
                </View>
              </View>

              <View class="gap-1.5">
                <Text class="px-1 text-[11px] font-medium text-muted-foreground">
                  {t("appearance.sidebarGroupMore")}
                </Text>
                <View class="rounded-xl border border-border bg-sidebar/60 overflow-hidden">
                  <SettingsSwitchRow
                    testID="toggle-show-x-bookmarks"
                    title={t("appearance.showXBookmarksTitle")}
                    desc={t("appearance.showXBookmarksDesc")}
                    checked={() => s().showXBookmarks !== false}
                    onToggle={() => {
                      const next = !(s().showXBookmarks !== false);
                      void updateSipTypography({ showXBookmarks: next });
                      if (!next && activeChannel().mode === "x_bookmarks") {
                        void selectChannel({ mode: "bookmarks", label: t("nav.saved") });
                      }
                    }}
                  />
                  <SettingsSwitchRow
                    testID="toggle-show-social"
                    borderedTop
                    title={t("appearance.showSocialTitle")}
                    desc={t("appearance.showSocialDesc")}
                    checked={() => s().showSocial !== false}
                    onToggle={() => {
                      const next = !(s().showSocial !== false);
                      void updateSipTypography({ showSocial: next });
                      if (!next && activeChannel().mode === "social") {
                        void selectChannel({ mode: "qiaomu", label: t("nav.featured") });
                      }
                    }}
                  />
                </View>
              </View>
            </View>

            {/* Stream List Appearance Card */}
            <View testID="settings-target-density" ref={settingAnchor("density")} class="rounded-2xl border border-border bg-card p-5 gap-3.5">
              <View class="flex-row items-center gap-2">
                <Ico icon={LayoutList} size={14} class={SIP_ACCENT.icon} />
                <Text class="text-[14px] font-semibold text-foreground">
                  {t("appearance.streamStyleTitle")}
                </Text>
              </View>

              <View class="rounded-xl border border-border bg-sidebar/60 overflow-hidden">
                <View class="flex-row items-center justify-between gap-4 px-3.5 py-2.5">
                  <View class="flex-1 min-w-0 gap-0.5">
                    <Text class="text-[13px] font-medium text-foreground">
                      {t("appearance.listDensityTitle")}
                    </Text>
                    <Text class="text-[11.5px] text-muted-foreground">
                      {t("appearance.listDensityDesc")}
                    </Text>
                  </View>
                  <SipSegmentedControl<"comfortable" | "compact">
                    testID="settings-list-density-seg"
                    size="xs"
                    options={[
                      { id: "comfortable", label: t("appearance.densityComfortable"), testID: "density-comfortable" },
                      { id: "compact", label: t("appearance.densityCompact"), testID: "density-compact" },
                    ]}
                    value={() => (s().listDensity === "compact" ? "compact" : "comfortable")}
                    onChange={(listDensity) => void updateSipTypography({ listDensity })}
                  />
                </View>
                <SettingsSwitchRow
                  borderedTop
                  title={t("appearance.showThumbnailsTitle")}
                  desc={t("appearance.showThumbnailsDesc")}
                  checked={() => s().showThumbnails}
                  onToggle={() => void updateSipTypography({ showThumbnails: !s().showThumbnails })}
                />
                <SettingsSwitchRow
                  borderedTop
                  title={t("appearance.showSummaryTitle")}
                  desc={t("appearance.showSummaryDesc")}
                  checked={() => s().showSummary}
                  onToggle={() => void updateSipTypography({ showSummary: !s().showSummary })}
                />
              </View>

              {/* Live Stream List Preview */}
              <View
                testID="settings-stream-list-preview"
                class="rounded-xl border border-border bg-sidebar/70 overflow-hidden"
              >
                <View class="px-3.5 py-2 border-b border-border/60">
                  <Text class="text-[11px] font-medium text-muted-foreground">
                    {t("appearance.streamPreviewLabel")}
                  </Text>
                </View>
                {[
                  {
                    source: "Simon Willison's Weblog",
                    time: "1 小时前",
                    title: "How sandboxes unlock faster AI agent workflows",
                    summary: "A closer look at lightweight isolation, instant startup, and safe code execution.",
                  },
                  {
                    source: "少数派",
                    time: "3 小时前",
                    title: "把阅读器打磨得顺手：排版、对比度与信息密度",
                    summary: "好的列表应当在扫读效率与呼吸感之间找到恰当的平衡。",
                  },
                ].map((item, idx) => (
                  <View
                    class={
                      (idx > 0 ? "border-t border-border/60 " : "") +
                      (s().listDensity === "compact"
                        ? "flex-row items-start justify-between gap-3 px-3.5 py-2"
                        : "flex-row items-start justify-between gap-3 px-3.5 py-3.5")
                    }
                  >
                    <View class="flex-1 min-w-0 gap-1">
                      <Text class="text-[11px] text-muted-foreground">{`${item.source} · ${item.time}`}</Text>
                      <Text class="text-[13px] font-semibold text-foreground line-clamp-1">
                        {item.title}
                      </Text>
                      <If when={s().showSummary}>
                        <Text class="text-[12px] text-muted-foreground line-clamp-2">{item.summary}</Text>
                      </If>
                    </View>
                    <If when={s().showThumbnails}>
                      <View
                        class="rounded-lg border border-border/70 bg-muted items-center justify-center"
                        style={{ width: 52, height: 52, flexShrink: 0 }}
                      >
                        <Text class="text-[10px] text-muted-foreground">
                          {t("appearance.streamPreviewThumb")}
                        </Text>
                      </View>
                    </If>
                  </View>
                ))}
              </View>
            </View>
          </View>
        }
      >
        <View class="gap-5">
      {/* Appearance & Theme Card */}
      <View
        testID="settings-appearance-card"
        class="rounded-2xl border border-border bg-card p-5 gap-4"
      >
        <View class="flex-row flex-wrap items-center justify-between gap-3">
          <View class="flex-row items-center gap-2">
            <Ico icon={Palette} size={15} class={SIP_ACCENT.icon} />
            <Text class="text-[14px] font-semibold text-foreground">{t("appearance.title")}</Text>
            <Text testID="appearance-status-text" class="text-[11.5px] text-muted-foreground">
              {`· ${getSipTheme(activeThemeId()).name} · ${
                activeColorMode() === "dark"
                  ? t("appearance.dark")
                  : activeColorMode() === "light"
                    ? t("appearance.light")
                    : t("appearance.followSystemWithMode", {
                        mode: colorScheme() === "dark" ? t("appearance.dark") : t("appearance.light"),
                      })
              }`}
            </Text>
          </View>
          <View class="flex-row items-center gap-0.5 rounded-lg border border-border/60 bg-muted p-0.5">
            <Each
              of={[
                { id: "system" as SipColorMode, label: () => t("appearance.followSystem"), icon: Monitor },
                { id: "light" as SipColorMode, label: () => t("appearance.light"), icon: Sun },
                { id: "dark" as SipColorMode, label: () => t("appearance.dark"), icon: Moon },
              ]}
            >
              {(m) => {
                const active = () => activeColorMode() === m().id;
                return (
                  <View
                    testID={`appearance-mode-${m().id}`}
                    onPress={() => void setAppColorMode(m().id)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      active()
                        ? "flex-row items-center gap-1.5 rounded-md bg-background border border-border/80 px-2.5 py-1 active:opacity-75"
                        : "flex-row items-center gap-1.5 rounded-md border border-transparent px-2.5 py-1 hover:bg-accent active:opacity-75"
                    }
                  >
                    <Ico
                      icon={m().icon}
                      size={12}
                      class={active() ? "text-foreground" : "text-muted-foreground"}
                    />
                    <Text
                      class={
                        active()
                          ? "text-[11.5px] font-medium text-foreground"
                          : "text-[11.5px] text-muted-foreground"
                      }
                    >
                      {m().label()}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>

        {/* 5-Column Mini-Window Theme Gallery */}
        <View class="flex-row gap-3">
          <Each of={SIP_THEMES}>
            {(t) => {
              const active = () => activeThemeId() === t().id;
              const hovered = () => hoveredThemeId() === t().id;
              const pal = () => t()[colorScheme()];
              return (
                <View
                  testID={`theme-card-${t().id}`}
                  onPress={() => void setAppTheme(t().id)}
                  onMouseEnter={() => hoveredThemeId.set(t().id)}
                  onMouseLeave={() => {
                    if (hoveredThemeId() === t().id) hoveredThemeId.set(null);
                  }}
                  role="button"
                  accessibilityLabel={t().name}
                  accessibilityState={{ selected: active() }}
                  style={{ cursor: "pointer" }}
                  class="flex-1 min-w-0 items-center gap-2 active:opacity-80"
                >
                  {/* Selection Ring Container (fixed 2px border prevents any hover/select jitter) */}
                  <View
                    class="w-full rounded-[13px] p-[2px]"
                    style={{
                      borderWidth: 2,
                      borderColor: active()
                        ? pal().accentDot
                        : hovered()
                          ? pal().border
                          : "transparent",
                    }}
                  >
                    {/* Mini Sip Window Preview */}
                    <View
                      class="w-full flex-row rounded-[9px] overflow-hidden"
                      style={{
                        height: 86,
                        backgroundColor: pal().paper,
                        borderWidth: 1,
                        borderColor: pal().border,
                      }}
                    >
                      {/* Mini Sidebar */}
                      <View
                        class="p-1.5 justify-between"
                        style={{
                          width: "35%",
                          backgroundColor: pal().list,
                          borderRightWidth: 1,
                          borderRightColor: pal().border,
                        }}
                      >
                        {/* Subtle Window Controls */}
                        <View class="flex-row items-center gap-[3px] px-0.5 pt-0.5">
                          <View
                            class="rounded-full"
                            style={{ width: 4, height: 4, backgroundColor: pal().border }}
                          />
                          <View
                            class="rounded-full"
                            style={{ width: 4, height: 4, backgroundColor: pal().border }}
                          />
                          <View
                            class="rounded-full"
                            style={{ width: 4, height: 4, backgroundColor: pal().border }}
                          />
                        </View>

                        {/* Sidebar Navigation Items */}
                        <View class="gap-1.5 pb-0.5">
                          <View
                            class="flex-row items-center gap-1 rounded-[4px] px-1"
                            style={{ height: 13, backgroundColor: pal().card }}
                          >
                            <View
                              class="rounded-full"
                              style={{ width: 4, height: 4, backgroundColor: pal().accentDot }}
                            />
                            <View
                              class="flex-1 rounded-full"
                              style={{ height: 3, backgroundColor: pal().ink, opacity: 0.7 }}
                            />
                          </View>
                          <View class="px-1">
                            <View
                              class="rounded-full"
                              style={{ width: "78%", height: 3, backgroundColor: pal().muted, opacity: 0.35 }}
                            />
                          </View>
                          <View class="px-1">
                            <View
                              class="rounded-full"
                              style={{ width: "62%", height: 3, backgroundColor: pal().muted, opacity: 0.28 }}
                            />
                          </View>
                        </View>
                      </View>

                      {/* Mini Reader Paper Pane */}
                      <View class="flex-1 p-2 justify-between" style={{ backgroundColor: pal().paper }}>
                        <View class="gap-1.5">
                          {/* Accent Eyebrow */}
                          <View
                            class="rounded-full"
                            style={{ width: "36%", height: 3.5, backgroundColor: pal().accentDot }}
                          />
                          {/* Title & Body Lines */}
                          <View
                            class="rounded-full"
                            style={{ width: "86%", height: 5, backgroundColor: pal().ink, opacity: 0.85 }}
                          />
                          <View class="gap-1 pt-0.5">
                            <View
                              class="rounded-full"
                              style={{ width: "94%", height: 3, backgroundColor: pal().muted, opacity: 0.38 }}
                            />
                            <View
                              class="rounded-full"
                              style={{ width: "72%", height: 3, backgroundColor: pal().muted, opacity: 0.3 }}
                            />
                          </View>
                        </View>

                        {/* Mini Accent Surface Card */}
                        <View
                          class="flex-row items-center gap-1.5 rounded-[5px] px-1.5"
                          style={{
                            height: 16,
                            backgroundColor: pal().card,
                            borderWidth: 0.5,
                            borderColor: pal().border,
                          }}
                        >
                          <View
                            class="rounded-full"
                            style={{ width: 4.5, height: 4.5, backgroundColor: pal().accentDot }}
                          />
                          <View
                            class="rounded-full"
                            style={{ width: "54%", height: 3, backgroundColor: pal().accentText, opacity: 0.78 }}
                          />
                        </View>
                      </View>

                      {/* Active Check Badge */}
                      <If when={active()}>
                        <View
                          class="items-center justify-center rounded-full"
                          style={{
                            position: "absolute",
                            top: 5,
                            right: 5,
                            width: 16,
                            height: 16,
                            backgroundColor: pal().accentDot,
                          }}
                        >
                          <Ico icon={Check} size={10} strokeWidth={2.5} class="text-primary-foreground" />
                        </View>
                      </If>
                    </View>
                  </View>

                  {/* Theme Name */}
                  <Text
                    class={
                      active()
                        ? "text-[12.5px] font-semibold text-foreground"
                        : "text-[12.5px] font-medium text-muted-foreground"
                    }
                  >
                    {t().name}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>

        {/* Active / Hovered Theme Inspector Strip (no text truncation) */}
        <View class="flex-row items-center justify-between gap-4 rounded-xl border border-border/70 bg-secondary/60 px-3.5 py-2.5">
          <View class="flex-1 min-w-0 gap-0.5">
            <View class="flex-row items-center gap-2">
              <Text class="text-[12.5px] font-semibold text-foreground">
                {inspectedTheme().name}
              </Text>
              <Text class="text-[11px] text-muted-foreground">
                {inspectedTheme().subtitle}
              </Text>
              <Text
                class={
                  isInspectingActive()
                    ? `text-[10.5px] font-medium ${SIP_ACCENT.text}`
                    : "text-[10.5px] text-muted-foreground"
                }
              >
                {isInspectingActive()
                  ? "· 当前使用"
                  : inspectedTheme().isDefault
                    ? "· 默认主题 · 点击切换"
                    : "· 点击切换"}
              </Text>
            </View>
            <Text class="text-[11.5px] text-muted-foreground">
              {inspectedTheme().description}
            </Text>
          </View>

          {/* 4-Step Material Swatches */}
          <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
            <View
              class="rounded-full"
              style={{
                width: 14,
                height: 14,
                backgroundColor: inspectedPalette().paper,
                borderWidth: 1,
                borderColor: inspectedPalette().border,
              }}
            />
            <View
              class="rounded-full"
              style={{
                width: 14,
                height: 14,
                backgroundColor: inspectedPalette().list,
                borderWidth: 1,
                borderColor: inspectedPalette().border,
              }}
            />
            <View
              class="rounded-full"
              style={{
                width: 14,
                height: 14,
                backgroundColor: inspectedPalette().card,
                borderWidth: 1,
                borderColor: inspectedPalette().border,
              }}
            />
            <View
              class="rounded-full"
              style={{
                width: 14,
                height: 14,
                backgroundColor: inspectedPalette().accentDot,
              }}
            />
          </View>
        </View>
      </View>

      {/* Interface Typography Card */}
      <SettingsIconShelf />
      <SettingsUiFontCard />

      {/* Interface Language Card (compact) */}
      <View
        testID="settings-language-card" ref={settingAnchor("language")}
        class="rounded-2xl border border-border bg-card px-5 py-4 gap-3"
      >
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <Ico icon={Globe} size={15} class={SIP_ACCENT.icon} />
            <Text class="text-[14px] font-semibold text-foreground">
              {t("appearance.languageTitle")}
            </Text>
            <Text testID="language-status-text" class="text-[11.5px] text-muted-foreground">
              {activeUiLanguage() === "system"
                ? `· ${t("appearance.languageFollowSystem")}（${getUiLanguageAutonym(resolvedUiLocale())}）`
                : `· ${getUiLanguageAutonym(resolvedUiLocale())}`}
            </Text>
          </View>
          <View class="flex-row items-center gap-1.5">
            <Text class="text-[11px] text-muted-foreground">
              {t("appearance.languageNote")}
            </Text>
            <View
              testID="appearance-goto-bilingual"
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => navigateSettings("reading", "bilingual")}
              class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
            >
              <Text class="text-[11px] font-medium text-sip-accent">
                {t("settings.tabs.readingBilingual")}
              </Text>
            </View>
          </View>
        </View>

        <View class="flex-row flex-wrap gap-1.5">
          {/* Follow System Option */}
          <View
            testID="settings-lang-system"
            role="button"
            style={{ cursor: "pointer", minHeight: 34 }}
            onPress={() => {
              void setAppUiLanguage("system").then(() => {
                notify(
                  t("appearance.languageSwitched", {
                    label: `${t("appearance.languageFollowSystem")} (${getUiLanguageAutonym(resolvedUiLocale())})`,
                  })
                );
              });
            }}
            class={
              activeUiLanguage() === "system"
                ? "flex-row items-center gap-1.5 rounded-lg border border-sip-dot/28 bg-sip-dot/[0.08] px-2.5 py-1.5 active:opacity-75"
                : "flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar/60 px-2.5 py-1.5 hover:bg-accent active:opacity-75"
            }
          >
            <Ico
              icon={Monitor}
              size={13}
              class={activeUiLanguage() === "system" ? SIP_ACCENT.text : "text-muted-foreground"}
            />
            <Text
              class={
                activeUiLanguage() === "system"
                  ? "text-[12px] font-medium text-foreground"
                  : "text-[12px] text-foreground"
              }
            >
              {t("appearance.languageFollowSystem")}
            </Text>
            <Text class="text-[10.5px] text-muted-foreground">
              {getUiLanguageAutonym(resolvedUiLocale())}
            </Text>
            <View style={{ width: 13, height: 13 }} class="items-center justify-center">
              <If when={activeUiLanguage() === "system"}>
                <Ico icon={Check} size={12} class={SIP_ACCENT.text} />
              </If>
            </View>
          </View>

          {/* Explicit Language Options (always rendered with native autonyms) */}
          <Each of={[...SIP_UI_LANGUAGE_OPTIONS]}>
            {(opt) => {
              const active = () => activeUiLanguage() === opt().id;
              return (
                <View
                  testID={`settings-lang-${opt().id}`}
                  role="button"
                  style={{ cursor: "pointer", minHeight: 34 }}
                  onPress={() => {
                    const id: SipUiLanguage = opt().id;
                    const label = opt().autonym;
                    void setAppUiLanguage(id).then(() => {
                      notify(t("appearance.languageSwitched", { label }));
                    });
                  }}
                  class={
                    active()
                      ? "flex-row items-center gap-1.5 rounded-lg border border-sip-dot/28 bg-sip-dot/[0.08] px-2.5 py-1.5 active:opacity-75"
                      : "flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar/60 px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                  }
                >
                  <View class="rounded bg-muted px-1 py-0.5">
                    <Text class="text-[9.5px] font-mono font-medium text-muted-foreground">
                      {opt().badge}
                    </Text>
                  </View>
                  <Text
                    class={
                      active()
                        ? "text-[12px] font-medium text-foreground"
                        : "text-[12px] text-foreground"
                    }
                  >
                    {opt().autonym}
                  </Text>
                  <View style={{ width: 13, height: 13 }} class="items-center justify-center">
                    <If when={active()}>
                      <Ico icon={Check} size={12} class={SIP_ACCENT.text} />
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
        </View>
      </If>
    </View>
  );
}
