/**
 * [INPUT]: FeedGroups 编辑分组与管理预设状态。SubscriptionManager 提供跨模态订阅整理台。appStore 提供 RSS 与 OPML 读写。SipDialog 提供统一弹窗壳。
 * [OUTPUT]: SettingsFeedsSection 管理全类型订阅（内嵌 SubscriptionManager + 分组管理 + OPML 导入导出）。FeedGroupDialog 提供 860×620 订阅整理台与分组管理双标签工作台。
 * [POS]: 侧栏直达弹窗与设置页共用的订阅及分组管理容器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, computed, effect, Picker, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import { sipApi } from "../api/client";
import {
  feedFolders,
  folderParents,
  notify,
  obsidianSources,
  personalFeeds,
  subscribedQiaomuSources,
  subscribedShows,
  subscribeSmart,
} from "../store/appStore";
import { ChevronDown, FolderOpen, Ico, Plus } from "./Icons";
import {
  FeedGroups,
  groupDialogOpen,
  groupTitle,
  inputClass,
  subscriptionManagerPreset,
} from "./FeedGroups";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SubscriptionManager } from "./SubscriptionManager";
import { SettingsLibraryTransferCard } from "./SettingsLibraryTransferCard";

const panel = "gap-3 rounded-2xl p-5 border border-border bg-card";

function GroupPicker(p: { current: string; select: (name: string) => void }) {
  function choose() {
    const items: MenuItem[] = ["", ...feedFolders()].map((name) => ({
      label: name || "未分组",
      checked: name === p.current,
      onSelect: () => {
        if (name !== p.current) p.select(name);
      },
    }));
    void Menu.popup(items);
  }
  const display = () =>
    Array.from(p.current).length > 10
      ? Array.from(p.current).slice(0, 9).join("") + "…"
      : p.current || "未分组";
  return (
    <View
      onPress={choose}
      role="button"
      style={{ cursor: "pointer", height: 26, flexShrink: 0 }}
      class="flex-row items-center gap-1 rounded-lg border border-border bg-card px-2.5 hover:bg-muted active:opacity-75"
    >
      <Text class="text-[11px] font-medium text-foreground">{display()}</Text>
      <Ico icon={ChevronDown} size={11} class="text-muted-foreground" />
    </View>
  );
}

export function FeedGroupDialog() {
  const totalSubCount = computed(
    () =>
      subscribedQiaomuSources().length +
      personalFeeds().length +
      subscribedShows().length +
      obsidianSources().length
  );

  return (
    <If when={groupDialogOpen()}>
      {() => {
        const preset = subscriptionManagerPreset();
        const activeTab = signal<"groups" | "subscriptions">(preset.tab);
        let lastNonce = preset.nonce;
        effect(() => {
          const cur = subscriptionManagerPreset();
          if (cur.nonce !== lastNonce) {
            lastNonce = cur.nonce;
            activeTab.set(cur.tab);
          }
        });

        return (
          <SipDialog
            width={860}
            height={620}
            maxWidth="94%"
            maxHeight="88%"
            testID="feed-groups-dialog"
            closeTestID="group-done"
            closeLabel="关闭"
            onClose={() => groupDialogOpen.set(false)}
            titleLeading={
              <View class="flex-row items-center gap-1.5">
                <SipButton
                  testID="group-move"
                  label="订阅整理台"
                  size="sm"
                  variant={() => (activeTab() === "subscriptions" ? "primary" : "ghost")}
                  onPress={() => activeTab.set("subscriptions")}
                />
                <SipButton
                  testID="group-tab-folders"
                  label="管理分组"
                  size="sm"
                  variant={() => (activeTab() === "groups" ? "primary" : "ghost")}
                  onPress={() => activeTab.set("groups")}
                />
              </View>
            }
            headerExtra={
              <Text class="text-[11.5px] text-muted-foreground">
                共 {totalSubCount()} 个订阅 · {feedFolders().length} 个分组
              </Text>
            }
          >
            <If when={activeTab() === "subscriptions"} else={<FeedGroups />}>
              <SubscriptionManager
                mode="dialog"
                initialKind={subscriptionManagerPreset().kind}
                initialPlatform={subscriptionManagerPreset().platform}
                initialGroup={subscriptionManagerPreset().group}
                presetNonce={() => subscriptionManagerPreset().nonce}
              />
            </If>
          </SipDialog>
        );
      }}
    </If>
  );
}

export function SettingsFeedsSection() {
  const newFeedUrl = signal("");
  const newFeedGroup = signal("");
  const addingFeed = signal(false);
  const opmlOpen = signal(false);
  const opmlXml = signal("");
  const importingOpml = signal(false);
  const selected = () => (feedFolders().includes(newFeedGroup()) ? newFeedGroup() : "");

  async function handleAddFeed() {
    const url = newFeedUrl().trim();
    if (!url || addingFeed()) return;
    addingFeed.set(true);
    try {
      await subscribeSmart(url, "rss", selected() || undefined, false);
      newFeedUrl.set("");
    } catch (e) {
      notify(`添加失败：${String(e)}`, "error");
    } finally {
      addingFeed.set(false);
    }
  }

  const opmlCopied = signal(false);
  async function handleExportOpml() {
    try {
      const { xml } = await sipApi.exportOpml();
      await Clipboard.write({ text: xml });
      opmlCopied.set(true);
      setTimeout(() => opmlCopied.set(false), 2000);
      notify("已复制 OPML");
    } catch (e) {
      notify(`导出失败：${String(e)}`, "error");
    }
  }

  async function handleImportOpml() {
    const xml = opmlXml().trim();
    if (!xml || importingOpml()) return;
    importingOpml.set(true);
    try {
      const res = await sipApi.importOpml(xml);
      personalFeeds.set(res.personalFeeds);
      if (res.folders) {
        feedFolders.set(res.folders);
        if (res.folderParents) folderParents.set(res.folderParents);
      } else {
        const listed = await sipApi.listFolders();
        feedFolders.set(listed.folders);
        if (listed.folderParents) folderParents.set(listed.folderParents);
      }
      opmlXml.set("");
      opmlOpen.set(false);
      notify(`已导入 ${res.added} 个 RSS 订阅源`);
    } catch (e) {
      notify(`OPML 导入失败：${String(e)}`, "error");
    } finally {
      importingOpml.set(false);
    }
  }

  return (
    <View class="gap-4">
      <View class={panel}>
        <Text class={groupTitle}>订阅分组</Text>
        <FeedGroups />
      </View>
      <View class={panel}>
        <SubscriptionManager mode="embedded" />
      </View>
      <View class={panel}>
        <View class="flex-row items-center justify-between">
          <Text class={groupTitle}>添加 RSS</Text>
          <View class="flex-row items-center gap-2">
            <SipButton size="xs" variant="ghost" label="导入 OPML" onPress={() => opmlOpen.set(true)} />
            <SipButton size="xs" variant="ghost" label="复制 OPML" done={opmlCopied} doneLabel="已复制" onPress={handleExportOpml} />
          </View>
        </View>
        <View class="flex-row items-center gap-2">
          <Input
            class={inputClass}
            value={newFeedUrl()}
            placeholder="粘贴 RSS 地址"
            onChange={(e) => newFeedUrl.set(e.value)}
            onSubmit={handleAddFeed}
          />
          <GroupPicker current={selected()} select={(name) => newFeedGroup.set(name)} />
          <SipButton
            size="sm"
            variant="primary"
            icon={Plus}
            label="添加"
            loadingLabel="添加中…"
            onPress={handleAddFeed}
            loading={addingFeed}
            disabled={() => !newFeedUrl().trim()}
          />
        </View>
        <If when={opmlOpen()}>
          <View class="flex-row items-center justify-between gap-2">
            <SipButton
              size="xs"
              variant="secondary"
              icon={FolderOpen}
              label="选择 OPML 文件…"
              loading={importingOpml}
              onPress={async () => {
                const picked = await Picker.pickFiles({
                  multiple: false,
                  maxSize: 10 * 1024 * 1024,
                  filters: [{ name: "OPML 订阅文件", extensions: ["opml", "xml"] }],
                }).catch(() => []);
                const first = picked[0];
                if (!first || first.status !== "read" || !first.file) return;
                opmlXml.set(await first.file.text());
                await handleImportOpml();
              }}
            />
            <Text class="text-[11px] text-muted-foreground">或直接粘贴 OPML 内容</Text>
          </View>
          <Input
            class={inputClass}
            multiline
            style={{ minHeight: 80 }}
            placeholder="粘贴 OPML 内容"
            value={opmlXml()}
            onChange={(e) => opmlXml.set(e.value)}
          />
          <View class="flex-row gap-2 justify-end">
            <SipButton size="sm" variant="ghost" label="取消" onPress={() => opmlOpen.set(false)} />
            <SipButton
              size="sm"
              label="导入"
              loading={importingOpml}
              disabled={() => !opmlXml().trim()}
              onPress={handleImportOpml}
            />
          </View>
        </If>
      </View>

      <SettingsLibraryTransferCard />
    </View>
  );
}
