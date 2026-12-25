/**
 * [INPUT]: i18n 提供引擎名称。selection 读写书内浮卡偏好。bookStore 保存选文引擎和目标语言。
 * [OUTPUT]: 选择双击单词时的动作。选文工具栏独立选择翻译引擎。
 * [POS]: 阅读设置和电子书浮卡共用偏好。切换查词动作不改全文翻译。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import { sipApi } from "../api/client";
import { invalidateTranslatedTitles } from "../store/appStore";
import { bookAppearance, updateBookAppearance } from "../store/bookStore";
import { bookPopoverPreference, type BookPopoverEngine } from "../store/selection";
import { t } from "../utils/i18n";
import { settingAnchor } from "./SettingsJump";
import { SipSegmentedControl } from "./SipChrome";

const TRANSLATE_ENGINE_OPTIONS = [
  ["auto", () => t("bookSelection.engineAuto")],
  ["bilibili", () => t("bookSelection.engineBilibili")],
  ["microsoft", () => t("bookSelection.engineMicrosoft")],
  ["google", () => t("bookSelection.engineGoogle")],
  ["google2", () => "Google2"],
  ["yandex", () => "Yandex"],
  ["deepl", () => t("bookSelection.engineDeepl")],
  ["ai", () => t("bookSelection.engineAi")],
] as const;

const TRANSLATE_TARGET_OPTIONS = [
  { id: "zh-CN" as const, label: "简体中文" },
  { id: "zh-TW" as const, label: "繁體中文" },
  { id: "en" as const, label: "English" },
  { id: "ja" as const, label: "日本語" },
];

type LookupChoice = "lookup" | BookPopoverEngine;

export function BookLookupSettings() {
  const value = (): LookupChoice => {
    const pref = bookPopoverPreference.get();
    return pref.mode === "lookup" ? "lookup" : pref.engine;
  };
  const select = (choice: LookupChoice) => {
    bookPopoverPreference.set(choice === "lookup"
      ? { mode: "lookup" }
      : { mode: "translate", engine: choice });
  };
  return (
    <View testID="settings-target-book-lookup" ref={settingAnchor("book-lookup")} class="gap-3.5">
      <View class="pt-3 border-t border-border gap-2">
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <Text class="text-[12.5px] font-medium text-foreground">{t("bookSelection.defaultTitle")}</Text>
          <If when={bookPopoverPreference.ready()}>
            <SipSegmentedControl<LookupChoice>
              size="xs"
              options={[
                { id: "lookup", label: t("bookSelection.offlineChoice"), testID: "book-lookup-default-offline" },
                { id: "auto", label: t("bookSelection.fastChoice"), testID: "book-lookup-default-fast" },
                { id: "ai", label: t("bookSelection.context"), testID: "book-lookup-default-ai" },
              ]}
              value={value}
              onChange={select}
            />
          </If>
        </View>
        <Text class="text-[11px] leading-4 text-muted-foreground">{t("bookSelection.defaultHint")}</Text>
      </View>

      <View class="pt-3 border-t border-border gap-2">
        <Text class="text-[12.5px] font-medium text-foreground">{t("bookSelection.toolbarEngine")}</Text>
        <Text class="text-[11px] leading-4 text-muted-foreground">{t("bookSelection.freeEngineHint")}</Text>
        <View class="flex-row flex-wrap gap-1.5">
          {TRANSLATE_ENGINE_OPTIONS.map(([id, lbl]) => {
            const active = () => bookAppearance().translateEngine === id;
            return (
              <View
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => {
                  void updateBookAppearance({ translateEngine: id });
                  if (id !== "ai") {
                    void sipApi
                      .saveSettings({ subcast: { freeTranslateEngine: id } })
                      .then(() => invalidateTranslatedTitles())
                      .catch(() => {});
                  }
                }}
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
                  {lbl()}
                </Text>
              </View>
            );
          })}
        </View>
      </View>

      <View class="flex-row flex-wrap items-center justify-between gap-2 pt-3 border-t border-border">
        <Text class="text-[12.5px] font-medium text-foreground">{t("bookSelection.target")}</Text>
        <SipSegmentedControl<string>
          size="xs"
          options={TRANSLATE_TARGET_OPTIONS}
          value={() => bookAppearance().translateTo}
          onChange={(translateTo) => void updateBookAppearance({ translateTo })}
        />
      </View>
    </View>
  );
}
