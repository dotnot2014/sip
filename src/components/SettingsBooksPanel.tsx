/**
 * [INPUT]: SIP_ACCENT 提供品牌橙。depends on WatchFolders, WebDavSettings, WeReadSettings, SettingsSegmentedTabs, nsh primitives, Input from "nsh/base", sipApi, appStore, bookStore, Icons, SipButton
 * [OUTPUT]: exports SettingsBooksSection with 2-segment sub-tabs (本地书库与云同步 / 微信读书), storage strategy, custom fonts, Calibre & Kindle/KOReader sync
 * [POS]: Dedicated「书库与同步」category panel inside standalone SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify, settingsSubTab } from "../store/appStore";
import {
  bookAppearance,
  books,
  calibreModalOpen,
  importCustomFontViaPicker,
  kindleModalBookId,
  restoreStarterLibrary,
  updateBookAppearance,
} from "../store/bookStore";
import { SIP_ACCENT } from "../utils/tokens";
import { t } from "../utils/i18n";
import {
  ArrowLeftRight,
  BookMarked,
  BookOpen,
  FolderOpen,
  Ico,
  RefreshCw,
  Upload,
} from "./Icons";
import { SettingsSegmentedTabs } from "./SettingsPrimitives";
import { SipButton } from "./SipButton";
import { WatchFolders } from "./WatchFolders";
import { WebDavSettings } from "./WebDavSettings";
import { WeReadSettings } from "./WeReadSettings";

export function SettingsBooksSection() {
  const customDir = signal(bookAppearance().customLibraryDir || "");
  const restoring = signal(false);
  const activeTab = () => (settingsSubTab() === "weread" ? "weread" : "library");
  let hydratedDir = Boolean(bookAppearance().customLibraryDir);

  effect(() => {
    const dir = bookAppearance().customLibraryDir;
    if (dir && !hydratedDir && !customDir()) {
      hydratedDir = true;
      customDir.set(dir);
    }
  });

  return (
    <View class="gap-4">
      <SettingsSegmentedTabs
        tabs={[
          { id: "library", label: t("settings.tabs.booksLibrary") },
          { id: "weread", label: t("settings.tabs.booksWeRead") },
        ]}
        value={activeTab}
        onChange={(id) => settingsSubTab.set(id)}
      />

      <If
        when={activeTab() === "weread"}
        else={
          <View class="gap-5">
            <WebDavSettings />
            <WatchFolders />
            {/* Storage & Import Strategy */}
            <View class="rounded-2xl border border-border bg-card p-5 gap-4">
              <View class="flex-row items-center gap-2">
                <Ico icon={BookOpen} size={14} class={SIP_ACCENT.icon} />
                <Text class="text-[14px] font-semibold text-foreground">书籍存储</Text>
              </View>

              <View class="flex-row gap-2.5">
                {(
                  [
                    ["copy", "复制到书库", "移动原文件后仍可阅读"],
                    ["link", "保留原位置", "节省空间，请勿移动原文件"],
                  ] as const
                ).map(([mode, title, desc]) => (
                  <View
                    onPress={() => void updateBookAppearance({ importMode: mode })}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class={
                      bookAppearance().importMode === mode
                        ? "flex-1 rounded-xl border border-sip-dot/30 bg-sip-dot/[0.06] p-3.5 gap-1 active:opacity-80"
                        : "flex-1 rounded-xl border-2 border-border bg-secondary/60 p-3.5 gap-1 hover:bg-accent active:opacity-80"
                    }
                  >
                    <Text class="text-[13px] font-semibold text-foreground">{title}</Text>
                    <Text class="text-[11.5px] leading-[17px] text-muted-foreground">{desc}</Text>
                  </View>
                ))}
              </View>

              <View class="gap-1.5">
                <Text class="text-[11.5px] font-medium text-muted-foreground">
                  书库位置（留空使用默认目录）
                </Text>
                <View class="flex-row items-center gap-2">
                  <View class="flex-1">
                    <Input
                      value={customDir()}
                      onChange={(e) => {
                        const v = e.value;
                        customDir.set(v);
                      }}
                      placeholder="选择文件夹或输入完整路径"
                      class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground"
                    />
                  </View>
                  <SipButton
                    label="浏览…"
                    icon={FolderOpen}
                    onPress={async () => {
                      try {
                        const { path } = await sipApi.pickLocalFolder("选择书库位置");
                        if (path) {
                          customDir.set(path);
                          await updateBookAppearance({ customLibraryDir: path.trim() });
                          notify("已更新书库目录");
                        }
                      } catch (e) {
                        notify(String(e), "error");
                      }
                    }}
                  />
                  <SipButton
                    label="保存"
                    size="sm"
                    variant="primary"
                    onPress={async () => {
                      try {
                        await updateBookAppearance({ customLibraryDir: customDir().trim() });
                        notify("已更新书库目录");
                      } catch (e) {
                        notify(`保存失败：${String(e)}`, "error");
                      }
                    }}
                  />
                </View>
              </View>

              <View class="flex-row items-center gap-2 pt-0.5">
                <SipButton
                  label="恢复示例书"
                  loading={() => restoring()}
                  icon={RefreshCw}
                  size="sm"
                  variant="secondary"
                  onPress={async () => {
                    restoring.set(true);
                    try {
                      await restoreStarterLibrary();
                    } finally {
                      restoring.set(false);
                    }
                  }}
                />
                <SipButton
                  label="导入阅读字体"
                  icon={Upload}
                  size="sm"
                  variant="secondary"
                  onPress={() => void importCustomFontViaPicker()}
                />
              </View>
            </View>

            {/* Desktop Power Tools: Calibre & Kindle */}
            <View class="rounded-2xl border border-border bg-card p-5 gap-3">
              <Text class="text-[14px] font-semibold text-foreground">Calibre 与阅读器</Text>
              <View class="flex-row flex-wrap gap-2">
                <SipButton
                  label="从 Calibre 导入"
                  icon={BookMarked}
                  size="sm"
                  variant="secondary"
                  onPress={() => calibreModalOpen.set(true)}
                />
                <SipButton
                  label="Kindle / KOReader 双向同步"
                  icon={ArrowLeftRight}
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    const first = books()[0];
                    kindleModalBookId.set(first ? first.id : "__sync__");
                  }}
                />
              </View>
            </View>
          </View>
        }
      >
        <View class="rounded-2xl border border-border bg-card p-5">
          <WeReadSettings />
        </View>
      </If>
    </View>
  );
}
