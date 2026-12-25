/**
 * [INPUT]: subscriptionManagerModel 提供 UnifiedSubRow/UndoSnapshot 与辅助函数。appStore/FeedGroups/SocialAvatar/PlatformIcon/SipButton 提供操作原语。
 * [OUTPUT]: BatchAction 指定唯一忙碌按钮。撤销入口只显示可恢复项。exports FilterChip, RowGroupPicker, SubscriptionRow, SubscriptionBatchDock 与 DockMode。
 * [POS]: SubscriptionManager 的视图子组件集合，分离单行渲染与底部批量操作坞以保持单文件精简。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { type Signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import { feedFolders, folderParents } from "../store/appStore";
import { flattenFoldersHierarchical, formatFolderPathLabel } from "../utils/folderTree";
import {
  groupHint,
  inputClass,
  subscriptionActionState,
  SubscriptionMark,
  type SubscriptionFilterKind,
} from "./FeedGroups";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Ellipsis,
  Folder,
  Ico,
  RotateCcw,
  Trash2,
  Volume2,
  VolumeX,
} from "./Icons";
import { PlatformIcon } from "./PlatformIcon";
import { SipButton } from "./SipButton";
import { SocialAvatar } from "./SocialAvatar";
import {
  summarizeModalityCounts,
  toActionTarget,
  type UndoSnapshot,
  type UnifiedSubRow,
} from "./subscriptionManagerModel";

export type BatchAction = "move" | "read" | "mute" | "unsubscribe" | "subscribe";
export type DockMode = "idle" | "new-folder" | "confirm-unsub";

export function FilterChip(p: {
  testID?: string;
  active: () => boolean;
  label: string;
  platformIcon?: string;
  onPress: () => void;
}) {
  return (
    <View
      testID={p.testID}
      onPress={p.onPress}
      role="button"
      style={{ cursor: "pointer" }}
      class={
        p.active()
          ? "flex-row items-center gap-1 rounded-full border border-transparent bg-primary px-2.5 py-1"
          : "flex-row items-center gap-1 rounded-full border border-border bg-secondary hover:bg-accent px-2.5 py-1"
      }
    >
      <If when={Boolean(p.platformIcon)}>
        <PlatformIcon platform={p.platformIcon!} size={11} variant="badge" />
      </If>
      <Text
        class={
          p.active()
            ? "text-[11px] font-medium text-primary-foreground"
            : "text-[11px] text-muted-foreground"
        }
      >
        {p.label}
      </Text>
    </View>
  );
}

export function RowGroupPicker(p: {
  current: string;
  select: (name: string) => void;
  onNewFolder: () => void;
}) {
  function choose() {
    const flat = flattenFoldersHierarchical(feedFolders(), folderParents());
    const items: MenuItem[] = [
      {
        label: "未分组",
        checked: p.current === "",
        onSelect: () => {
          if (p.current !== "") p.select("");
        },
      },
      ...flat.map((item) => ({
        label: item.depth === 1 ? `  └ ${item.name}` : item.name,
        checked: item.name === p.current,
        onSelect: () => {
          if (item.name !== p.current) p.select(item.name);
        },
      })),
      { type: "separator" as const },
      { label: "+ 新建分组并移入…", onSelect: p.onNewFolder },
    ];
    void Menu.popup(items);
  }
  return (
    <SipButton
      size="xs"
      variant="secondary"
      icon={ChevronDown}
      label={() => {
        const display = formatFolderPathLabel(p.current, folderParents());
        if (!display) return "未分组";
        return Array.from(display).length > 10
          ? Array.from(display).slice(0, 9).join("") + "…"
          : display;
      }}
      onPress={choose}
    />
  );
}

export interface SubscriptionRowProps {
  row: () => UnifiedSubRow;
  isChecked: () => boolean;
  isEditing: () => boolean;
  isRemoving: () => boolean;
  isRefreshing: () => boolean;
  editTitle: Signal<string>;
  onToggleSelect: (key: string) => void;
  onMoveGroup: (row: UnifiedSubRow, group: string) => void;
  onOpenMore: (row: UnifiedSubRow) => void;
  onSaveRename: (row: UnifiedSubRow) => void;
  onCancelRename: () => void;
  onCancelRemove: () => void;
  onConfirmRemove: (row: UnifiedSubRow) => void;
  onRestoreQiaomu: (id: string) => void;
}

export function SubscriptionRow(p: SubscriptionRowProps) {
  return (
    <View
      style={{ height: 56 }}
      class={
        p.isChecked()
          ? "flex-row items-center gap-2.5 px-2.5 rounded-lg bg-primary/[0.06] border-b border-border/60"
          : "flex-row items-center gap-2.5 px-2.5 rounded-lg hover:bg-accent/55 border-b border-border/60"
      }
    >
      <If
        when={p.isEditing()}
        else={
          <>
            <View
              onPress={() => p.onToggleSelect(p.row().key)}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-1 min-w-0 flex-row items-center gap-2.5 py-1"
            >
              <View
                testID={`sub-check-${p.row().key}`}
                onPress={() => p.onToggleSelect(p.row().key)}
                role="button"
                style={{ width: 16, height: 16, cursor: "pointer", flexShrink: 0 }}
                class={
                  p.isChecked()
                    ? "rounded border border-transparent bg-primary items-center justify-center"
                    : "rounded border border-border bg-card items-center justify-center"
                }
              >
                <If when={p.isChecked()}>
                  <Ico icon={Check} size={11} class="text-primary-foreground" />
                </If>
              </View>

              <If
                when={p.row().kind === "social"}
                else={
                  <SubscriptionMark
                    id={p.row().id}
                    title={p.row().title}
                    cover={p.row().cover}
                    size={30}
                  />
                }
              >
                <SocialAvatar
                  avatar={p.row().cover}
                  author={p.row().title}
                  platform={p.row().platform}
                  size={30}
                />
              </If>

              <View class="flex-1 min-w-0 gap-0.5">
                <View class="flex-row items-center gap-1.5 min-w-0">
                  <Text class="text-[13px] font-medium text-foreground line-clamp-1">
                    {p.row().title}
                  </Text>
                  <If when={p.row().isRecent}>
                    <View style={{ flexShrink: 0 }} class="rounded px-1.5 py-0.5 bg-amber-500/12">
                      <Text class="text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        新导入
                      </Text>
                    </View>
                  </If>
                  <If when={p.row().isMuted}>
                    <View style={{ flexShrink: 0 }} class="rounded px-1.5 py-0.5 bg-muted">
                      <Text class="text-[10px] text-muted-foreground">已静默</Text>
                    </View>
                  </If>
                  <If when={Boolean(p.row().lastError)}>
                    <View style={{ flexShrink: 0 }} class="rounded px-1.5 py-0.5 bg-red-500/12">
                      <Text class="text-[10px] font-medium text-red-700 dark:text-red-300">
                        异常
                      </Text>
                    </View>
                  </If>
                </View>
                <Text class={groupHint + " line-clamp-1"}>
                  {p.isRemoving() && p.row().kind === "show"
                    ? "将移除未转写单集，无法撤销"
                    : p.isRefreshing() ? "刷新中…" : p.row().subtitleMeta}
                </Text>
              </View>
            </View>

            <If
              when={p.isRemoving()}
              else={
                <If
                  when={p.row().subscribed}
                  else={
                    <SipButton
                      testID={`sub-restore-${p.row().id}`}
                      size="xs"
                      variant="primary"
                      label="订阅"
                      onPress={() => p.onRestoreQiaomu(p.row().id)}
                    />
                  }
                >
                  <If when={p.row().unreadCount > 0}>
                    <View
                      style={{ flexShrink: 0 }}
                      class={
                        p.row().isMuted
                          ? "rounded-full px-2 py-0.5 bg-muted/60"
                          : "rounded-full px-2 py-0.5 bg-secondary"
                      }
                    >
                      <Text
                        class={
                          p.row().isMuted
                            ? "text-[11px] text-muted-foreground/70"
                            : "text-[11px] font-medium text-muted-foreground"
                        }
                      >
                        {p.row().unreadCount}
                      </Text>
                    </View>
                  </If>
                  <RowGroupPicker
                    current={p.row().group}
                    select={(name) => p.onMoveGroup(p.row(), name)}
                    onNewFolder={() =>
                      subscriptionActionState.set({
                        mode: "new-folder",
                        target: toActionTarget(p.row()),
                      })
                    }
                  />
                  <SipButton
                    testID={`sub-more-${p.row().key}`}
                    size="xs"
                    variant="ghost"
                    icon={Ellipsis}
                    label="更多"
                    onPress={() => p.onOpenMore(p.row())}
                  />
                </If>
              }
            >
              <SipButton size="xs" variant="ghost" label="保留" onPress={p.onCancelRemove} />
              <SipButton
                testID={`sub-confirm-remove-${p.row().key}`}
                size="xs"
                variant="danger"
                label="确认取消订阅"
                onPress={() => p.onConfirmRemove(p.row())}
              />
            </If>
          </>
        }
      >
        <Input
          testID="sub-rename-input"
          class={inputClass}
          value={p.editTitle()}
          autoFocus
          onChange={(e) => p.editTitle.set(e.value)}
          onSubmit={() => p.onSaveRename(p.row())}
        />
        <SipButton size="xs" label="取消" variant="ghost" onPress={p.onCancelRename} />
        <SipButton
          testID="sub-rename-save"
          size="xs"
          variant="primary"
          label="保存"
          disabled={() => !p.editTitle().trim()}
          onPress={() => p.onSaveRename(p.row())}
        />
      </If>
    </View>
  );
}

export interface SubscriptionBatchDockProps {
  kindTab: () => SubscriptionFilterKind;
  selectedRows: () => UnifiedSubRow[];
  selectedReadableCount: () => number;
  selectedSocialCount: () => number;
  allSelectedSocialsMuted: () => boolean;
  dockMode: Signal<DockMode>;
  newFolderName: Signal<string>;
  batchBusy: () => boolean;
  action: () => BatchAction | null;
  undoSnapshot: Signal<UndoSnapshot | null>;
  undoBusy: () => boolean;
  onOpenMoveMenu: () => void;
  onRunMove: (group: string) => void;
  onRunMarkRead: () => void;
  onRunMuteToggle: () => void;
  onRequestUnsubscribe: () => void;
  onConfirmUnsubscribe: () => void;
  onRunSubscribeCatalog: () => void;
  onRunUndo: () => void;
}

export function SubscriptionBatchDock(p: SubscriptionBatchDockProps) {
  return (
    <>
      <If when={p.selectedRows().length > 0}>
        <View style={{ flexShrink: 0 }} class="rounded-xl border border-border bg-secondary px-3.5 py-2.5">
          <If when={p.dockMode() === "new-folder"}>
            <View class="flex-row items-center gap-2">
              <Ico icon={Folder} size={14} class="text-muted-foreground" />
              <Input
                testID="sub-batch-new-folder-input"
                class={inputClass}
                value={p.newFolderName()}
                autoFocus
                placeholder={`输入新分组名称，将移入 ${p.selectedRows().length} 项`}
                onChange={(e) => p.newFolderName.set(e.value)}
                onSubmit={() => {
                  const name = p.newFolderName().trim();
                  if (name) p.onRunMove(name);
                }}
              />
              <SipButton
                size="xs"
                variant="ghost"
                label="取消"
                disabled={p.batchBusy}
                onPress={() => {
                  p.dockMode.set("idle");
                  p.newFolderName.set("");
                }}
              />
              <SipButton
                testID="sub-batch-new-folder-confirm"
                size="xs"
                variant="primary"
                label={`创建并移入 (${p.selectedRows().length})`}
                loading={() => p.action() === "move"}
                disabled={() => p.batchBusy() || !p.newFolderName().trim()}
                onPress={() => p.onRunMove(p.newFolderName())}
              />
            </View>
          </If>

          <If when={p.dockMode() === "confirm-unsub"}>
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <View class="flex-1 min-w-0 gap-0.5">
                <Text class="text-[12.5px] font-semibold text-foreground">
                  确认取消选中的 {p.selectedRows().filter((r) => r.kind !== "obsidian").length} 个订阅？
                </Text>
                <Text class="text-[11px] text-muted-foreground">
                  {p.selectedRows().some((r) => r.kind === "show")
                    ? "音视频退订会移除未转写的单集，无法撤销。"
                    : "保留收藏、划线和笔记原文。撤销后需重新同步普通文章。"}
                  {p.selectedRows().some((r) => r.kind === "obsidian")
                    ? `（已跳过 ${p.selectedRows().filter((r) => r.kind === "obsidian").length} 个本地文件夹）`
                    : ""}
                </Text>
              </View>
              <View class="flex-row items-center gap-1.5">
                <SipButton
                  testID="sub-batch-cancel-unsubscribe"
                  size="xs"
                  variant="ghost"
                  label="返回"
                  disabled={p.batchBusy}
                  onPress={() => p.dockMode.set("idle")}
                />
                <SipButton
                  testID="sub-batch-confirm-unsubscribe"
                  size="xs"
                  variant="danger"
                  icon={Trash2}
                  label="确认取消订阅"
                  loading={() => p.action() === "unsubscribe"}
                  disabled={p.batchBusy}
                  loadingLabel="取消中…"
                  onPress={p.onConfirmUnsubscribe}
                />
              </View>
            </View>
          </If>

          <If when={p.dockMode() === "idle"}>
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <View class="flex-row items-center gap-2 min-w-0">
                <Text class="text-[12.5px] font-semibold text-foreground">
                  已选 {p.selectedRows().length} 项
                </Text>
                <If when={summarizeModalityCounts(p.selectedRows()).length > 0}>
                  <Text class="text-[11px] text-muted-foreground">
                    {summarizeModalityCounts(p.selectedRows())}
                  </Text>
                </If>
              </View>
              <View class="flex-row flex-wrap items-center gap-1.5">
                <If
                  when={p.kindTab() === "unsubscribed"}
                  else={
                    <>
                      <SipButton
                        testID="sub-batch-move"
                        size="xs"
                        variant="secondary"
                        icon={Folder}
                        label="移至分组"
                        loading={() => p.action() === "move"}
                        disabled={p.batchBusy}
                        onPress={p.onOpenMoveMenu}
                      />
                      <If when={p.selectedReadableCount() > 0}>
                        <SipButton
                          testID="sub-batch-mark-read"
                          size="xs"
                          variant="secondary"
                          icon={CheckCircle2}
                          label="标为已读"
                          loading={() => p.action() === "read"}
                          disabled={p.batchBusy}
                          onPress={p.onRunMarkRead}
                        />
                      </If>
                      <If when={p.selectedSocialCount() > 0}>
                        <SipButton
                          testID="sub-batch-mute"
                          size="xs"
                          variant="secondary"
                          icon={p.allSelectedSocialsMuted() ? Volume2 : VolumeX}
                          label={p.allSelectedSocialsMuted() ? "恢复红点" : "静默"}
                          loading={() => p.action() === "mute"}
                          disabled={p.batchBusy}
                          onPress={p.onRunMuteToggle}
                        />
                      </If>
                      <If when={p.selectedRows().some((r) => r.kind !== "obsidian")}>
                        <SipButton
                          testID="sub-batch-unsubscribe"
                          size="xs"
                          variant="danger"
                          icon={Trash2}
                          label="批量取消订阅"
                          loading={() => p.action() === "unsubscribe"}
                          disabled={p.batchBusy}
                          onPress={p.onRequestUnsubscribe}
                        />
                      </If>
                    </>
                  }
                >
                  <SipButton
                    testID="sub-batch-subscribe"
                    size="xs"
                    variant="primary"
                    label="批量订阅"
                    loading={() => p.action() === "subscribe"}
                    disabled={p.batchBusy}
                    onPress={p.onRunSubscribeCatalog}
                  />
                </If>
              </View>
            </View>
          </If>
        </View>
      </If>

      <If when={p.dockMode() === "idle" ? p.undoSnapshot() : null}>
        {(snap) => (
          <View
            testID="sub-undo-banner"
            style={{ flexShrink: 0 }}
            class="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-secondary px-3.5 py-2"
          >
            <Text class="text-[12px] text-foreground">
              已取消 {snap().count} 个订阅
              {snap().restorableCount < snap().count
                ? `（其中 ${snap().restorableCount} 个支持撤销）`
                : "，可在此恢复订阅"}
            </Text>
            <View class="flex-row items-center gap-1.5">
              <SipButton
                testID="sub-undo-btn"
                size="xs"
                variant="primary"
                icon={RotateCcw}
                label="撤销恢复"
                loading={p.undoBusy}
                disabled={p.batchBusy}
                onPress={p.onRunUndo}
              />
              <SipButton
                size="xs"
                variant="ghost"
                label="关闭"
                disabled={p.batchBusy}
                onPress={() => p.undoSnapshot.set(null)}
              />
            </View>
          </View>
        )}
      </If>
    </>
  );
}
