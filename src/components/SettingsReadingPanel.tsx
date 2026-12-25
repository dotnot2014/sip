/**
 * [INPUT]: BookLookupSettings 区分双击查词和选文翻译。ReadingTabSettings 分别提供文章与音视频开关。desktopFiles 提供本机路径或文件操作文案。SettingsJump 接收设置卡片位置。SelectionSettings 配置常用、更多和隐藏。ArtRatio/ArtToggle 配置金句海报与知识卡片。FontChipStrip/EnglishFontChipStrip/EnglishSizeOffsetControl 提供中英阅读字体与英文字号偏移切换。SubtitleStyleEditor 提供字幕配色与实时预览舞台。depends on nsh primitives, Input from "nsh/base", sipApi, appStore, bookStore, Icons, SettingsSegmentedTabs, SettingsSwitchRow, SipSegmentedControl, SipButton
 * [OUTPUT]: 注册 reading-progress、article-tabs、media-tabs、prefetch、bilingual、book-lookup、subtitles、selection、poster 锚点。exports SettingsReadingSection with 4 segmented sub-tabs (正文与布局 / 双语与翻译 / 音视频字幕 / 选文与导出)
 * [POS]: 设置 › 阅读与输出（原「阅读、双语与输出」），全局剪藏快捷键已收归「快捷键」页统一管理。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import {
  notify,
  settingsSubTab,
  sipSettings,
  unifiedSettings,
  updateSipTypography,
} from "../store/appStore";
import { bookAppearance, updateBookAppearance } from "../store/bookStore";
import { desktopFiles } from "../utils/desktopFiles";
import { ENGLISH_LEVEL_OPTIONS } from "../utils/difficultWords";
import {
  resolveEnglishFontFamily,
  resolveEnglishFontSize,
  resolveFontFamily,
} from "../utils/fonts";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import {
  ArtRatio,
  ArtToggle,
  CARD_COUNT_MAX,
  CARD_COUNT_MIN,
  CARD_COUNT_PRESETS,
  isPresetCardCount,
  normalizeCardTargetCount,
} from "./ArtControls";
import {
  EnglishFontChipStrip,
  EnglishSizeOffsetControl,
  FontChipStrip,
} from "./FontPicker";
import {
  FolderOpen,
  Ico,
  ImageIcon,
  Languages,
  Layers,
  SlidersHorizontal,
  Subtitles,
} from "./Icons";
import { BookLookupSettings } from "./BookLookupSettings";
import { ReadingProgressSettings } from "./ReadingProgressSettings";
import { ArticleTabSettings, MediaTabSettings } from "./ReadingTabSettings";
import { SelectionSettings } from "./SelectionTools";
import { settingAnchor } from "./SettingsJump";
import { SettingsSegmentedTabs, SettingsSwitchRow } from "./SettingsPrimitives";
import { SipButton } from "./SipButton";
import { SipSegmentedControl } from "./SipChrome";
import { SubtitleStyleEditor } from "./SubtitleStyleEditor";

type ReadingTabId = "typography" | "bilingual" | "subtitles" | "export";

function resolveReadingTab(raw: string): ReadingTabId {
  if (raw === "bilingual" || raw === "subtitles" || raw === "export") return raw;
  return "typography";
}

const CARD_RATIO_OPTIONS = [
  { id: "3:4" as const, label: "3:4 小红书", testID: "settings-card-ratio-3:4" },
  { id: "4:5" as const, label: "4:5 竖图", testID: "settings-card-ratio-4:5" },
  { id: "1:1" as const, label: "1:1 方图", testID: "settings-card-ratio-1:1" },
  { id: "16:9" as const, label: "16:9 横版", testID: "settings-card-ratio-16:9" },
  { id: "9:16" as const, label: "9:16 长图", testID: "settings-card-ratio-9:16" },
];

export function SettingsReadingSection() {
  const s = sipSettings;
  const activeTab = () => resolveReadingTab(settingsSubTab());
  const tabsWide = signal(false);

  const cfg = unifiedSettings()?.sip;
  const logo = signal(cfg?.posterShowLogo !== false);
  const auto = signal(cfg?.posterAutoSave === true);
  const ratio = signal(cfg?.posterRatio || "3:4");
  const cardAspectRatio = computed<"3:4" | "4:5" | "1:1" | "16:9" | "9:16">(
    () => sipSettings().cardAspectRatio ?? "3:4"
  );
  const cardTargetCount = computed<number | null>(() =>
    normalizeCardTargetCount(sipSettings().cardTargetCount)
  );
  const customCountOpen = signal(false);
  const customCountInput = signal(
    (() => {
      const n = normalizeCardTargetCount(cfg?.cardTargetCount ?? sipSettings().cardTargetCount);
      return n !== null ? String(n) : "";
    })()
  );
  const isCustomCountActive = computed(
    () => customCountOpen() || (cardTargetCount() !== null && !isPresetCardCount(cardTargetCount()))
  );
  const cardBrandMode = computed<"auto" | "custom" | "hidden">(
    () => sipSettings().cardBrandMode ?? "auto"
  );
  const cardBrandText = signal(cfg?.cardBrandText ?? sipSettings().cardBrandText ?? "");
  const folder = signal(cfg?.posterDirectory || "");
  const cardDirInput = signal(
    typeof unifiedSettings()?.subcast?.sipCardExportDir === "string"
      ? String(unifiedSettings()!.subcast.sipCardExportDir)
      : ""
  );
  const blurPreviewRevealed = signal(false);
  let hydratedReading = Boolean(unifiedSettings());
  let lastSavedPosterDir = (cfg?.posterDirectory || "").trim();
  let lastSavedCardDir = (
    typeof unifiedSettings()?.subcast?.sipCardExportDir === "string"
      ? String(unifiedSettings()!.subcast.sipCardExportDir)
      : ""
  ).trim();

  effect(() => {
    const u = unifiedSettings();
    if (!u || hydratedReading) return;
    hydratedReading = true;
    logo.set(u.sip.posterShowLogo !== false);
    auto.set(u.sip.posterAutoSave === true);
    ratio.set(u.sip.posterRatio || "3:4");
    if (!cardBrandText() && u.sip.cardBrandText) cardBrandText.set(u.sip.cardBrandText);
    if (!folder()) {
      const nextPoster = u.sip.posterDirectory || "";
      folder.set(nextPoster);
      lastSavedPosterDir = nextPoster.trim();
    }
    if (!cardDirInput() && typeof u.subcast?.sipCardExportDir === "string") {
      const nextCard = String(u.subcast.sipCardExportDir);
      cardDirInput.set(nextCard);
      lastSavedCardDir = nextCard.trim();
    }
  });

  async function savePosterPatch(patch: {
    posterRatio?: string;
    posterShowLogo?: boolean;
    posterAutoSave?: boolean;
    posterDirectory?: string;
  }) {
    const u = unifiedSettings();
    if (!u) return;
    try {
      const saved = await sipApi.saveSettings({
        sip: { ...u.sip, ...patch },
      });
      unifiedSettings.set(saved);
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    }
  }

  async function commitPosterDir(nextRaw?: string) {
    const next = (nextRaw ?? folder()).trim();
    if (next === lastSavedPosterDir) return;
    const u = unifiedSettings();
    if (!u) return;
    try {
      const saved = await sipApi.saveSettings({
        sip: { ...u.sip, posterDirectory: next },
      });
      unifiedSettings.set(saved);
      lastSavedPosterDir = next;
      notify("海报保存目录已更新");
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    }
  }

  async function commitCardDir(nextRaw?: string) {
    const next = (nextRaw ?? cardDirInput()).trim();
    if (next === lastSavedCardDir) return;
    const u = unifiedSettings();
    if (!u) return;
    try {
      const saved = await sipApi.saveSettings({
        subcast: { ...u.subcast, sipCardExportDir: next },
      });
      unifiedSettings.set(saved);
      lastSavedCardDir = next;
      notify("卡片导出目录已更新");
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    }
  }

  async function applyCustomCardCount() {
    const parsed = parseInt(customCountInput().trim(), 10);
    if (!Number.isFinite(parsed)) {
      notify(`请输入 ${CARD_COUNT_MIN} 到 ${CARD_COUNT_MAX} 之间的整数`, "error");
      return;
    }
    const clamped = normalizeCardTargetCount(parsed);
    if (clamped === null) {
      notify(`请输入 ${CARD_COUNT_MIN} 到 ${CARD_COUNT_MAX} 之间的整数`, "error");
      return;
    }
    customCountInput.set(String(clamped));
    customCountOpen.set(false);
    try {
      await updateSipTypography({ cardTargetCount: clamped });
      notify(`已将卡片默认张数设为 ${clamped} 张`);
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    }
  }

  return (
    <View class="gap-4">
      <SettingsSegmentedTabs
        tabs={[
          { id: "typography", label: t("settings.tabs.readingTypography") },
          { id: "bilingual", label: t("settings.tabs.readingBilingual") },
          { id: "subtitles", label: t("settings.tabs.readingSubtitles") },
          { id: "export", label: t("settings.tabs.readingExport") },
        ]}
        value={activeTab}
        onChange={(id) => settingsSubTab.set(id)}
      />

      {/* Tab 1: 正文与布局 */}
      <If when={activeTab() === "typography"}>
        <View class="gap-5">
          {/* Card 1: 正文字体与排版 */}
          <View class="rounded-2xl border border-border bg-card p-5 gap-4">
            <View class="flex-row items-center gap-2">
              <Ico icon={SlidersHorizontal} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">正文字体与排版</Text>
            </View>

            <FontChipStrip
              title="中文字体"
              value={() => s().fontFamily}
              onChange={(fontFamily) => void updateSipTypography({ fontFamily })}
              modalTitle="正文中文字体"
              showImportButton={true}
              applyImportToBook={false}
            />

            <EnglishFontChipStrip
              title="英文字体"
              scope="global"
              value={() => s().englishFontFamily ?? ""}
              onChange={(englishFontFamily) => void updateSipTypography({ englishFontFamily })}
            />

            <View class="flex-row flex-wrap items-end gap-6 pt-1">
              <View class="gap-1.5">
                <Text class="text-[11px] font-medium text-muted-foreground">正文字号</Text>
                <View class="flex-row items-center gap-2">
                  <View
                    onPress={() => void updateSipTypography({ fontSize: Math.max(14, s().fontSize - 1) })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-lg border border-border hover:bg-accent active:opacity-75 px-3 py-1"
                  >
                    <Text class="text-[12px] text-foreground">A-</Text>
                  </View>
                  <Text class="text-[12px] font-mono text-foreground">{s().fontSize}px</Text>
                  <View
                    onPress={() => void updateSipTypography({ fontSize: Math.min(24, s().fontSize + 1) })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-lg border border-border hover:bg-accent active:opacity-75 px-3 py-1"
                  >
                    <Text class="text-[12px] text-foreground">A+</Text>
                  </View>
                </View>
              </View>

              <View class="gap-1.5">
                <Text class="text-[11px] font-medium text-muted-foreground">英文字号偏移</Text>
                <EnglishSizeOffsetControl
                  testIDPrefix="settings-en-offset"
                  value={() => s().englishFontSizeOffset ?? 0}
                  onChange={(englishFontSizeOffset) =>
                    void updateSipTypography({ englishFontSizeOffset })
                  }
                />
              </View>
            </View>

            {/* Live Typography Preview */}
            <View
              testID="settings-typography-preview"
              class="rounded-xl border border-border bg-sidebar/70 p-4 gap-2"
            >
              <View class="flex-row flex-wrap items-center justify-between gap-2">
                <Text class="text-[11px] font-medium text-muted-foreground">实时排版示样</Text>
                <Text class="text-[11px] font-mono text-muted-foreground">
                  {`中文 ${s().fontSize}px · 英文 ${resolveEnglishFontSize(s().fontSize, s().englishFontSizeOffset)}px`}
                </Text>
              </View>
              <View class="gap-1">
                <Text
                  style={{
                    fontFamily: resolveEnglishFontFamily(s().englishFontFamily, s().fontFamily),
                    fontSize: resolveEnglishFontSize(s().fontSize, s().englishFontSizeOffset),
                    lineHeight: Math.round(
                      resolveEnglishFontSize(s().fontSize, s().englishFontSizeOffset) * 1.6,
                    ),
                  }}
                  class="text-foreground"
                >
                  Read slowly, think deeply — every great idea begins with a quiet sentence.
                </Text>
                <Text
                  style={{
                    fontFamily: resolveFontFamily(s().fontFamily),
                    fontSize: s().fontSize,
                    lineHeight: Math.round(s().fontSize * 1.65),
                  }}
                  class="text-foreground"
                >
                  慢慢读，深度思考——每一个好想法，都始于一句安静的话。
                </Text>
              </View>
            </View>
          </View>

          {/* Card 2: 阅读体验 */}
          <View class="rounded-2xl border border-border bg-card p-5 gap-4">
            <Text class="text-[14px] font-semibold text-foreground">阅读体验</Text>

            <ReadingProgressSettings borderedTop={false} />

            <View class="pt-3 border-t border-border gap-1">
              <ArtToggle
                id="toggle-book-reading-timer"
                label="显示电子书顶栏阅读计时器"
                value={() => bookAppearance().showReadingTimer === true}
                change={(v) => {
                  void updateBookAppearance({ showReadingTimer: v });
                  notify(v ? "已开启顶栏阅读计时器" : "已隐藏顶栏阅读计时器（后台仍累计时长）");
                }}
              />
              <Text class="text-[11px] text-muted-foreground">
                关闭后仍累计阅读时长，也可在读书页「···」切换
              </Text>
            </View>

            <View
              testID="settings-target-prefetch"
              ref={settingAnchor("prefetch")}
              class="pt-3 border-t border-border gap-1"
            >
              <ArtToggle
                id="reading-prefetch-toggle"
                label="后台预加载"
                value={() => s().prefetchEnabled !== false}
                change={(v) => void updateSipTypography({ prefetchEnabled: v })}
              />
              <Text class="text-[11px] text-muted-foreground">
                提前加载下 2 篇正文与译文，翻页更快
              </Text>
            </View>
          </View>

          {/* Card 3: 伴读栏标签（宽屏双栏并排） */}
          <View
            class="rounded-2xl border border-border bg-card p-5 gap-3.5"
            onLayout={(e) => tabsWide.set(e.bounds.size.width >= 520)}
          >
            <Text class="text-[14px] font-semibold text-foreground">伴读栏标签</Text>
            <View class={tabsWide() ? "flex-row gap-4" : "gap-3"}>
              <View
                testID="settings-target-article-tabs"
                ref={settingAnchor("article-tabs")}
                class="flex-1 min-w-0 rounded-xl border border-border/70 bg-sidebar/50 p-3.5"
              >
                <ArticleTabSettings />
              </View>
              <View
                testID="settings-target-media-tabs"
                ref={settingAnchor("media-tabs")}
                class="flex-1 min-w-0 rounded-xl border border-border/70 bg-sidebar/50 p-3.5"
              >
                <MediaTabSettings />
              </View>
            </View>
          </View>
        </View>
      </If>

      {/* Tab 2: 双语与翻译 */}
      <If when={activeTab() === "bilingual"}>
        <View class="gap-5">
          {/* Card 1: 外文阅读与双语对照 */}
          <View
            testID="settings-target-bilingual"
            ref={settingAnchor("bilingual")}
            class="rounded-2xl border border-border bg-card p-5 gap-3.5"
          >
            <View class="flex-row items-center gap-2">
              <Ico icon={Languages} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">外文阅读与双语对照</Text>
            </View>

            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <View class="gap-0.5">
                <Text class="text-[12.5px] font-medium text-foreground">外文默认模式</Text>
                <Text class="text-[11px] text-muted-foreground">
                  阅读非中文内容时默认套用，可按 T 随时切换
                </Text>
              </View>
              <SipSegmentedControl<"bilingual" | "zh" | "orig">
                size="xs"
                options={[
                  { id: "bilingual", label: "双语对照", testID: "toggle-auto-bilingual" },
                  { id: "zh", label: "仅中文", testID: "default-bilingual-zh" },
                  { id: "orig", label: "仅原文", testID: "default-bilingual-orig" },
                ]}
                value={() =>
                  s().bilingualDefaultMode ?? (s().autoBilingual === false ? "orig" : "bilingual")
                }
                onChange={(id) =>
                  void updateSipTypography({
                    bilingualDefaultMode: id,
                    autoBilingual: id !== "orig",
                  })
                }
              />
            </View>

            <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
              <Text class="text-[12.5px] text-muted-foreground">译文样式</Text>
              <SipSegmentedControl<"subtle" | "tint" | "paper" | "blur">
                size="xs"
                options={[
                  { id: "subtle", label: "雅致纯排" },
                  { id: "tint", label: "温润批注" },
                  { id: "paper", label: "柔纸微底" },
                  { id: "blur", label: "学习遮罩" },
                ]}
                value={() => s().bilingualStyle ?? "subtle"}
                onChange={(bilingualStyle) => void updateSipTypography({ bilingualStyle })}
              />
            </View>

            <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
              <Text class="text-[12.5px] text-muted-foreground">双语顺序</Text>
              <SipSegmentedControl<"orig-first" | "zh-first">
                size="xs"
                options={[
                  { id: "orig-first", label: "原文在上", testID: "bilingual-order-orig-first" },
                  { id: "zh-first", label: "中文在上", testID: "bilingual-order-zh-first" },
                ]}
                value={() => s().bilingualOrder ?? "orig-first"}
                onChange={(bilingualOrder) => void updateSipTypography({ bilingualOrder })}
              />
            </View>

            <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
              <View class="gap-0.5">
                <Text class="text-[12.5px] text-muted-foreground">AI 译文风格</Text>
                <Text class="text-[11px] text-muted-foreground/80">
                  精翻更自然、少翻译腔，耗时略长
                </Text>
              </View>
              <SipSegmentedControl<"standard" | "precision">
                size="xs"
                options={[
                  { id: "standard", label: "标准" },
                  { id: "precision", label: "精翻" },
                ]}
                value={() => s().bilingualTranslateStyle ?? "standard"}
                onChange={(bilingualTranslateStyle) =>
                  void updateSipTypography({ bilingualTranslateStyle })
                }
              />
            </View>

            {/* Live Bilingual Style & Order Preview */}
            {(() => {
              const mode = () => s().bilingualDefaultMode ?? (s().autoBilingual ? "bilingual" : "orig");
              const order = () => s().bilingualOrder ?? "orig-first";
              const bStyle = () => s().bilingualStyle ?? "subtle";
              const zhPrimary = () => mode() === "zh" || (mode() === "bilingual" && order() === "zh-first");
              const showOrig = () => mode() !== "zh";
              const showZh = () => mode() !== "orig";
              const renderOrig = () => (
                <Text
                  style={{
                    fontFamily: resolveEnglishFontFamily(s().englishFontFamily, s().fontFamily),
                    fontSize: resolveEnglishFontSize(s().fontSize, s().englishFontSizeOffset, 12, 18),
                    lineHeight: 24,
                    opacity: mode() === "bilingual" && order() === "zh-first" ? 0.72 : 1,
                  }}
                  class="text-foreground"
                >
                  Good tools disappear into the background so your attention stays on the ideas.
                </Text>
              );
              const renderZh = () => {
                if (mode() === "bilingual" && bStyle() === "blur" && !blurPreviewRevealed()) {
                  return (
                    <View
                      onPress={() => blurPreviewRevealed.set(true)}
                      role="button"
                      style={{ cursor: "pointer", alignSelf: "flex-start" }}
                      class="rounded-lg bg-secondary hover:bg-accent px-3 py-1 active:opacity-75"
                    >
                      <Text class="text-[12px] text-muted-foreground">点击显现中文对照（示样可点）</Text>
                    </View>
                  );
                }
                const zhFs = Math.max(13, Math.round(Math.min(18, s().fontSize) * (zhPrimary() ? 1 : 0.92)));
                const zhNode = (
                  <Text
                    onPress={bStyle() === "blur" ? () => blurPreviewRevealed.set(false) : undefined}
                    style={{
                      fontFamily: resolveFontFamily(s().fontFamily),
                      fontSize: zhFs,
                      lineHeight: Math.round(zhFs * 1.55),
                    }}
                    class={
                      zhPrimary()
                        ? "text-foreground"
                        : bStyle() === "tint"
                          ? SIP_ACCENT.text
                          : "text-muted-foreground"
                    }
                  >
                    好的工具会隐入背景之中，让你的注意力始终停留在思想本身。
                  </Text>
                );
                if (mode() === "bilingual" && bStyle() === "paper") {
                  return (
                    <View class="rounded-lg border border-border/70 bg-background/80 px-3 py-2">
                      {zhNode}
                    </View>
                  );
                }
                return zhNode;
              };
              return (
                <View
                  testID="settings-bilingual-preview"
                  class="rounded-xl border border-border bg-sidebar/70 p-4 gap-1.5"
                >
                  <Text class="text-[11px] font-medium text-muted-foreground">双语对照实时示样</Text>
                  <View class="gap-1">
                    <If when={showZh() && order() === "zh-first" && mode() === "bilingual"}>
                      {renderZh()}
                    </If>
                    <If when={showOrig()}>{renderOrig()}</If>
                    <If when={showZh() && (order() !== "zh-first" || mode() !== "bilingual")}>
                      {renderZh()}
                    </If>
                  </View>
                </View>
              );
            })()}
          </View>

          {/* Card 2: 查词与划词翻译 */}
          <View class="rounded-2xl border border-border bg-card p-5 gap-4">
            <Text class="text-[14px] font-semibold text-foreground">查词与划词翻译</Text>

            <View class="gap-2">
              <View class="gap-0.5">
                <Text class="text-[12.5px] font-medium text-foreground">英文难词标注</Text>
                <Text class="text-[11px] text-muted-foreground">
                  {ENGLISH_LEVEL_OPTIONS.find((o) => o.id === (s().englishLevel ?? "off"))?.desc ??
                    "使用离线词典在正文中标注难词并回显生词"}
                </Text>
              </View>
              <View class="flex-row flex-wrap gap-1.5">
                <Each of={ENGLISH_LEVEL_OPTIONS}>
                  {(opt) => {
                    const active = () => (s().englishLevel ?? "off") === opt().id;
                    return (
                      <View
                        onPress={() => void updateSipTypography({ englishLevel: opt().id })}
                        role="button"
                        style={{ cursor: "pointer" }}
                        class={
                          active()
                            ? "rounded-lg border border-sip-dot/28 bg-sip-dot/[0.08] px-2.5 py-1.5 active:opacity-75"
                            : "rounded-lg border border-border bg-sidebar/60 hover:bg-accent px-2.5 py-1.5 active:opacity-75"
                        }
                      >
                        <Text
                          class={
                            active()
                              ? "text-[11.5px] font-medium text-foreground"
                              : "text-[11.5px] text-muted-foreground"
                          }
                        >
                          {opt().label}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            <BookLookupSettings />
          </View>
        </View>
      </If>

      {/* Tab 3: 音视频字幕 */}
      <If when={activeTab() === "subtitles"}>
        <View class="gap-5">
          {/* Card 1: 播放与字幕显示 */}
          <View
            testID="settings-target-subtitles"
            ref={settingAnchor("subtitles")}
            class="rounded-2xl border border-border bg-card p-5 gap-3.5"
          >
            <View class="flex-row items-center gap-2">
              <Ico icon={Subtitles} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">播放与字幕显示</Text>
            </View>

            <View class="rounded-xl border border-border bg-sidebar/60 overflow-hidden">
              <SettingsSwitchRow
                title="画面叠加双语字幕"
                desc="在视频画面底部叠加显示双语字幕"
                checked={() => s().videoSubtitleOverlay !== false}
                onToggle={() =>
                  void updateSipTypography({
                    videoSubtitleOverlay: !(s().videoSubtitleOverlay !== false),
                  })
                }
              />
              <SettingsSwitchRow
                testID="settings-audio-subtitles-next"
                borderedTop
                title="播客随听显示下一句"
                desc="开启时预显下一句，关闭则仅显示当前句"
                checked={() => s().audioSubtitlesShowNext !== false}
                onToggle={() =>
                  void updateSipTypography({
                    audioSubtitlesShowNext: !(s().audioSubtitlesShowNext !== false),
                  })
                }
              />
              <View class="flex-row flex-wrap items-center justify-between gap-4 border-t border-border px-3.5 py-2.5">
                <View class="flex-1 min-w-0 gap-0.5">
                  <Text class="text-[13px] font-medium text-foreground">视频与字幕布局</Text>
                  <Text class="text-[11.5px] text-muted-foreground">选择字幕位于视频下方或右侧</Text>
                </View>
                <SipSegmentedControl<"below" | "side">
                  size="xs"
                  options={[
                    { id: "below", label: t("media.layoutBelow") },
                    { id: "side", label: t("media.layoutSide") },
                  ]}
                  value={() => (s().mediaLayout === "below" ? "below" : "side")}
                  onChange={(mediaLayout) => void updateSipTypography({ mediaLayout })}
                />
              </View>
            </View>
          </View>

          {/* Card 2: 字幕样式与颜色 */}
          <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
            <Text class="text-[14px] font-semibold text-foreground">字幕样式与颜色</Text>
            <SubtitleStyleEditor />
          </View>
        </View>
      </If>

      {/* Tab 4: 选文与导出 */}
      <If when={activeTab() === "export"}>
        <View class="gap-5">
          {/* Card 1: 选文工具栏 */}
          <View
            testID="settings-target-selection"
            ref={settingAnchor("selection")}
            class="rounded-2xl border border-border bg-card p-5 gap-2"
          >
            <SelectionSettings />
          </View>

          {/* Card 2: 金句海报 */}
          <View
            testID="settings-target-poster"
            ref={settingAnchor("poster")}
            class="rounded-2xl border border-border bg-card p-5 gap-3.5"
          >
            <View class="flex-row items-center gap-2">
              <Ico icon={ImageIcon} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">金句海报</Text>
            </View>

            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class="text-[12.5px] text-muted-foreground">默认比例</Text>
              <ArtRatio
                value={ratio}
                change={(v) => {
                  ratio.set(v);
                  void savePosterPatch({ posterRatio: v });
                }}
              />
            </View>

            <View class="pt-2 border-t border-border gap-2">
              <ArtToggle
                id="settings-logo"
                label="显示 Sip 标志"
                value={logo}
                change={(v) => {
                  logo.set(v);
                  void savePosterPatch({ posterShowLogo: v });
                }}
              />
              <ArtToggle
                id="settings-auto"
                label="关闭预览时自动保存"
                value={auto}
                change={(v) => {
                  auto.set(v);
                  void savePosterPatch({ posterAutoSave: v });
                }}
              />
            </View>

            <View class="pt-2 border-t border-border gap-1.5">
              <View class="flex-row items-center justify-between">
                <Text class="text-[12px] font-medium text-muted-foreground">保存目录</Text>
                <View
                  onPress={() =>
                    void sipApi
                      .openSystemPath(folder().trim() || "~/Downloads")
                      .catch((e) => notify(`打开目录失败：${String(e)}`, "error"))
                  }
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11px] font-medium text-sip-accent">{desktopFiles.open}</Text>
                </View>
              </View>
              <View class="flex-row items-center gap-1.5">
                <View class="flex-1 min-w-0 rounded-xl border border-border bg-sidebar px-3 py-1.5">
                  <Input
                    testID="reading-poster-dir-input"
                    value={folder()}
                    placeholder="系统下载文件夹"
                    onChange={(e) => folder.set(e.value)}
                    onBlur={() => void commitPosterDir()}
                    onSubmit={() => void commitPosterDir()}
                    class="text-[12.5px] text-foreground"
                  />
                </View>
                <SipButton
                  testID="reading-poster-dir-browse"
                  label="浏览…"
                  icon={FolderOpen}
                  size="sm"
                  variant="secondary"
                  onPress={async () => {
                    try {
                      const { path } = await sipApi.pickLocalFolder("选择金句海报保存目录");
                      if (path) {
                        folder.set(path);
                        await commitPosterDir(path);
                      }
                    } catch (e) {
                      notify(String(e), "error");
                    }
                  }}
                />
              </View>
            </View>
          </View>

          {/* Card 3: 知识卡片 */}
          <View class="rounded-2xl border border-border bg-card p-5 gap-3.5">
            <View class="flex-row items-center gap-2">
              <Ico icon={Layers} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">知识卡片</Text>
            </View>

            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class="text-[12.5px] text-muted-foreground">默认比例</Text>
              <SipSegmentedControl<"3:4" | "4:5" | "1:1" | "16:9" | "9:16">
                size="xs"
                options={CARD_RATIO_OPTIONS}
                value={cardAspectRatio}
                onChange={(ratioId) => void updateSipTypography({ cardAspectRatio: ratioId })}
              />
            </View>

            <View class="gap-2 pt-2 border-t border-border">
              <View class="flex-row flex-wrap items-center justify-between gap-2">
                <Text class="text-[12.5px] text-muted-foreground">默认张数</Text>
                <SipSegmentedControl<string>
                  size="xs"
                  options={[
                    ...CARD_COUNT_PRESETS.map((opt) => ({
                      id: opt.id,
                      label: opt.label,
                      testID: `settings-card-count-${opt.id}`,
                    })),
                    {
                      id: "custom",
                      label:
                        cardTargetCount() !== null && !isPresetCardCount(cardTargetCount())
                          ? `${cardTargetCount()} 张`
                          : "自定义",
                      testID: "settings-card-count-custom",
                    },
                  ]}
                  value={() => {
                    if (isCustomCountActive()) return "custom";
                    const cur = cardTargetCount();
                    return cur === null ? "auto" : String(cur);
                  }}
                  onChange={(id) => {
                    if (id === "custom") {
                      const cur = cardTargetCount();
                      if (cur !== null) customCountInput.set(String(cur));
                      customCountOpen.set(true);
                      return;
                    }
                    customCountOpen.set(false);
                    const preset = CARD_COUNT_PRESETS.find((p) => p.id === id);
                    void updateSipTypography({ cardTargetCount: preset ? preset.value : null });
                  }}
                />
              </View>
              <If when={isCustomCountActive()}>
                <View class="flex-row items-center gap-2">
                  <View class="flex-1 rounded-xl border border-border bg-sidebar px-3 py-1.5">
                    <Input
                      testID="settings-card-count-input"
                      value={customCountInput()}
                      placeholder={`输入 ${CARD_COUNT_MIN}–${CARD_COUNT_MAX} 张（如 8）`}
                      onChange={(e) => customCountInput.set(e.value)}
                      onSubmit={() => void applyCustomCardCount()}
                      class="text-[12px] text-foreground"
                    />
                  </View>
                  <SipButton
                    label="应用"
                    size="xs"
                    variant="secondary"
                    onPress={() => void applyCustomCardCount()}
                  />
                </View>
              </If>
            </View>

            <View class="gap-2 pt-2 border-t border-border">
              <View class="flex-row flex-wrap items-center justify-between gap-2">
                <Text class="text-[12.5px] text-muted-foreground">底部来源品牌</Text>
                <SipSegmentedControl<"auto" | "custom" | "hidden">
                  size="xs"
                  options={[
                    { id: "auto", label: "自动来源", testID: "settings-card-brand-auto" },
                    { id: "custom", label: "自定义文本", testID: "settings-card-brand-custom" },
                    { id: "hidden", label: "隐藏不显示", testID: "settings-card-brand-hidden" },
                  ]}
                  value={cardBrandMode}
                  onChange={(mode) => void updateSipTypography({ cardBrandMode: mode })}
                />
              </View>
              <If when={cardBrandMode() === "custom"}>
                <View class="flex-row items-center gap-2">
                  <View class="flex-1 rounded-xl border border-border bg-sidebar px-3 py-1.5">
                    <Input
                      testID="settings-card-brand-input"
                      value={cardBrandText()}
                      placeholder="自定义底部品牌名（如 @向阳乔木）"
                      onChange={(e) => cardBrandText.set(e.value)}
                      class="text-[12px] text-foreground"
                    />
                  </View>
                  <SipButton
                    label="应用"
                    size="xs"
                    variant="secondary"
                    onPress={async () => {
                      try {
                        await updateSipTypography({ cardBrandText: cardBrandText().trim() });
                        notify("已更新品牌标识");
                      } catch (e) {
                        notify(`保存失败：${String(e)}`, "error");
                      }
                    }}
                  />
                </View>
              </If>
            </View>

            <View class="pt-2 border-t border-border gap-1.5">
              <View class="flex-row items-center justify-between">
                <Text class="text-[12px] font-medium text-muted-foreground">导出目录</Text>
                <View
                  onPress={() =>
                    void sipApi
                      .openSystemPath(cardDirInput().trim() || "~/Downloads/Sip卡片")
                      .catch((e) => notify(`打开目录失败：${String(e)}`, "error"))
                  }
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="rounded-md px-1.5 py-0.5 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11px] font-medium text-sip-accent">{desktopFiles.open}</Text>
                </View>
              </View>
              <View class="flex-row items-center gap-1.5">
                <View class="flex-1 min-w-0 rounded-xl border border-border bg-sidebar px-3 py-1.5">
                  <Input
                    testID="reading-card-dir-input"
                    value={cardDirInput()}
                    placeholder="下载文件夹中的「Sip卡片」"
                    onChange={(e) => cardDirInput.set(e.value)}
                    onBlur={() => void commitCardDir()}
                    onSubmit={() => void commitCardDir()}
                    class="text-[12.5px] text-foreground"
                  />
                </View>
                <SipButton
                  testID="reading-card-dir-browse"
                  label="浏览…"
                  icon={FolderOpen}
                  size="sm"
                  variant="secondary"
                  onPress={async () => {
                    try {
                      const { path } = await sipApi.pickLocalFolder("选择知识卡片导出目录");
                      if (path) {
                        cardDirInput.set(path);
                        await commitCardDir(path);
                      }
                    } catch (e) {
                      notify(String(e), "error");
                    }
                  }}
                />
              </View>
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
