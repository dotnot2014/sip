/**
 * [INPUT]: subscriptionManagerModel 提供纯数据建模与筛选排序。SubscriptionManagerParts 提供 FilterChip/SubscriptionRow/SubscriptionBatchDock。appStore 提供全模态订阅读写与批量操作。
 * [OUTPUT]: 批量操作互斥，按操作显示进度。搜索变更撤销确认。仅成功项计入撤销，失败项保留勾选。exports SubscriptionManager 跨模态订阅整理台（搜索、模态/平台/状态筛选、多维排序、整行勾选、全选/反选、就近结果反馈、批量移组/新建分组/标已读/静默/确认退订与一键撤销）。
 * [POS]: 供 FeedGroupDialog（弹出工作台）与 SettingsFeedsSection（设置内嵌）共同复用的核心批量整理组件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, Clipboard, computed, effect, List, openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import {
  batchMarkSourcesRead,
  batchMuteSocialFeeds,
  batchUpdatePersonalFeeds,
  batchUpdateQiaomuSources,
  createFeedFolder,
  deleteMediaShowById,
  deletePersonalFeedById,
  feedFolders,
  folderParents,
  mediaShowGroups,
  moveObsidianSourceToFolder,
  notify,
  obsidianSources,
  personalFeeds,
  refreshSingleSource,
  restorePersonalFeedsBatch,
  sipSettings,
  subscribedQiaomuSources,
  subscribedShows,
  toggleMuteSocialFeed,
  unsubscribedQiaomuSources,
  updateMediaShowMeta,
  updatePersonalFeedMeta,
  updateQiaomuSourceMeta,
} from "../store/appStore";
import type { PersonalFeed } from "../types";
import {
  flattenFoldersHierarchical,
  getFolderParent,
  parseSlashFolderInput,
} from "../utils/folderTree";
import { groupHint, groupTitle, type SubscriptionFilterKind } from "./FeedGroups";
import { Check, ChevronsUpDown, Folder, Ico, Search, X } from "./Icons";
import { showFolderDialog } from "./SettingsObsidianPanel";
import { SipButton } from "./SipButton";
import {
  FilterChip,
  SubscriptionBatchDock,
  SubscriptionRow,
  type BatchAction,
  type DockMode,
} from "./SubscriptionManagerParts";
import {
  buildSubscribedRows,
  buildUnsubscribedRows,
  computeHealthCounts,
  computeScopedBeforeHealth,
  computeSocialPlatformChips,
  createRowSearch,
  SORT_LABELS,
  UNGROUPED_SENTINEL,
  type HealthFilterId,
  type SortMode,
  type UndoSnapshot,
  type UnifiedSubRow,
} from "./subscriptionManagerModel";

export interface SubscriptionManagerProps {
  mode: "dialog" | "embedded";
  initialKind?: SubscriptionFilterKind;
  initialPlatform?: string;
  initialGroup?: string;
  presetNonce?: () => number;
}

export function SubscriptionManager(props: SubscriptionManagerProps) {
  const search = signal("");
  const kindTab = signal<SubscriptionFilterKind>(props.initialKind ?? "all");
  const platformFilter = signal(props.initialPlatform ?? "");
  const groupFilter = signal(props.initialGroup ?? "");
  const healthFilter = signal<HealthFilterId>("all");
  const sortMode = signal<SortMode>("name");

  const selectedKeys = signal<string[]>([]);
  const editing = signal("");
  const editTitle = signal("");
  const removing = signal("");
  const refreshing = signal("");
  const action = signal<BatchAction | null>(null);
  const dockMode = signal<DockMode>("idle");
  const newFolderName = signal("");
  const undoSnapshot = signal<UndoSnapshot | null>(null);
  const undoBusy = signal(false);
  const batchBusy = () => action() !== null || undoBusy();
  const inlineFeedback = signal("");
  const failed = signal(false);
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined;

  cleanup(() => { if (feedbackTimer) clearTimeout(feedbackTimer); });

  function flashFeedback(msg: string, error = false) {
    failed.set(error);
    if (feedbackTimer) clearTimeout(feedbackTimer);
    inlineFeedback.set(msg);
    if (error) return;
    feedbackTimer = setTimeout(() => {
      inlineFeedback.set("");
      feedbackTimer = undefined;
    }, 4000);
  }

  let lastPresetNonce = -1;
  effect(() => {
    const n = props.presetNonce?.() ?? 0;
    if (n !== lastPresetNonce) {
      lastPresetNonce = n;
      kindTab.set(props.initialKind ?? "all");
      platformFilter.set(props.initialPlatform ?? "");
      groupFilter.set(props.initialGroup ?? "");
      healthFilter.set("all");
      search.set("");
      selectedKeys.set([]);
      editing.set("");
      removing.set("");
      dockMode.set("idle");
      newFolderName.set("");
      undoSnapshot.set(null);
      inlineFeedback.set("");
    }
  });

  const subscribedRows = computed(() =>
    buildSubscribedRows({
      qiaomu: subscribedQiaomuSources(),
      personal: personalFeeds(),
      shows: subscribedShows(),
      showGroups: mediaShowGroups(),
      obsidian: obsidianSources(),
      mutedIds: sipSettings().mutedSocialFeedIds ?? [],
    })
  );
  const unsubRows = computed(() => buildUnsubscribedRows(unsubscribedQiaomuSources()));

  const tabCounts = computed(() => {
    const list = subscribedRows();
    return {
      all: list.length,
      social: list.filter((r) => r.kind === "social").length,
      rss: list.filter((r) => r.kind === "rss").length,
      qiaomu: list.filter((r) => r.kind === "qiaomu").length,
      show: list.filter((r) => r.kind === "show").length,
      obsidian: list.filter((r) => r.kind === "obsidian").length,
      unsubscribed: unsubRows().length,
    };
  });

  const socialPlatformChips = computed(() =>
    kindTab() === "social" ? computeSocialPlatformChips(subscribedRows()) : []
  );
  const scopedBeforeHealth = computed(() =>
    computeScopedBeforeHealth(
      subscribedRows(),
      unsubRows(),
      kindTab(),
      platformFilter(),
      groupFilter(),
      folderParents()
    )
  );
  const healthCounts = computed(() => computeHealthCounts(scopedBeforeHealth()));
  const searchRows = computed(() =>
    createRowSearch(scopedBeforeHealth(), {
      kind: kindTab(),
      health: healthFilter(),
      sort: sortMode(),
    })
  );

  const filtered = computed(() => searchRows()(search()));
  const selectedSet = computed(() => new Set(selectedKeys()));
  const selectedRows = computed(() => filtered().filter((r) => selectedSet().has(r.key)));
  const visibleSelectedCount = computed(() => selectedRows().length);
  const allVisibleSelected = computed(
    () => filtered().length > 0 && visibleSelectedCount() === filtered().length
  );
  const selectedSocialIds = computed(() =>
    selectedRows().filter((r) => r.kind === "social").map((r) => r.id)
  );
  const allSelectedSocialsMuted = computed(() => {
    const socials = selectedRows().filter((r) => r.kind === "social");
    return socials.length > 0 && socials.every((r) => r.isMuted);
  });
  const selectedReadableIds = computed(() =>
    selectedRows().filter((r) => r.kind !== "show" && r.subscribed).map((r) => r.id)
  );

  function changeSearch(value: string) {
    if (search() === value) return;
    search.set(value);
    clearSelection();
  }

  function resetFilters() {
    search.set("");
    groupFilter.set("");
    platformFilter.set("");
    healthFilter.set("all");
    clearSelection();
  }

  function toggleSelect(key: string) {
    dockMode.set("idle");
    selectedKeys.update((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  }

  function toggleSelectAllVisible() {
    dockMode.set("idle");
    const visibleKeys = filtered().map((r) => r.key);
    if (visibleKeys.length === 0) return;
    if (allVisibleSelected()) {
      const vis = new Set(visibleKeys);
      selectedKeys.update((prev) => prev.filter((k) => !vis.has(k)));
    } else {
      selectedKeys.update((prev) => Array.from(new Set([...prev, ...visibleKeys])));
    }
  }

  function invertSelectVisible() {
    dockMode.set("idle");
    const cur = selectedSet();
    selectedKeys.set(filtered().filter((r) => !cur.has(r.key)).map((r) => r.key));
  }

  function clearSelection() {
    editing.set("");
    removing.set("");
    if (failed()) inlineFeedback.set("");
    dockMode.set("idle");
    newFolderName.set("");
    selectedKeys.set([]);
  }

  async function moveRowToGroup(r: UnifiedSubRow, name: string) {
    if (r.kind === "qiaomu") await updateQiaomuSourceMeta(r.id, { group: name });
    else if (r.kind === "rss" || r.kind === "social") await updatePersonalFeedMeta(r.id, r.title, name);
    else if (r.kind === "show") await updateMediaShowMeta(r.id, { group: name });
    else if (r.kind === "obsidian") await moveObsidianSourceToFolder(r.id, name);
  }

  // 批量接口按来源返回结果。只撤销已完成的操作，保留失败项供重试。
  function finishBatch(rows: UnifiedSubRow[], errors: UnifiedSubRow[], success: string) {
    const done = new Set(rows.map((r) => r.key));
    for (const row of errors) done.delete(row.key);
    selectedKeys.update((keys) => keys.filter((key) => !done.has(key)));
    dockMode.set("idle");
    newFolderName.set("");
    if (errors.length) {
      flashFeedback(`${done.size} 项完成，${errors.length} 项失败`, true);
    } else {
      flashFeedback(success);
    }
  }

  async function runBatchMove(group: string) {
    const chosen = selectedRows();
    const rawGroup = group.trim();
    if (chosen.length === 0 || batchBusy()) return;
    action.set("move");
    try {
      let cleanGroup = rawGroup;
      if (rawGroup) {
        const parsed = parseSlashFolderInput(rawGroup, feedFolders());
        if (parsed.parent) {
          if (getFolderParent(parsed.parent, folderParents())) {
            flashFeedback("二级分组下不能再创建子分组", true);
            return;
          }
          const created = await createFeedFolder(parsed.name, parsed.parent);
          if (!created) {
            flashFeedback("创建子分组失败，请重试", true);
            return;
          }
          cleanGroup = parsed.name;
        }
      }
      const qm = chosen.filter((r) => r.kind === "qiaomu");
      const feeds = chosen.filter((r) => r.kind === "rss" || r.kind === "social");
      const errors: UnifiedSubRow[] = [];
      const opts = { group: cleanGroup, silent: true };
      if (qm.length && !await batchUpdateQiaomuSources(qm.map((r) => r.id), opts)) errors.push(...qm);
      if (feeds.length && !await batchUpdatePersonalFeeds(feeds.map((r) => r.id), opts)) errors.push(...feeds);
      for (const r of chosen) {
        if (r.kind === "show" && !await updateMediaShowMeta(r.id, opts)) errors.push(r);
        if (r.kind === "obsidian" && !await moveObsidianSourceToFolder(r.id, cleanGroup)) errors.push(r);
      }
      finishBatch(chosen, errors, cleanGroup ? `已移至「${cleanGroup}」` : `已移出分组 (${chosen.length})`);
    } finally {
      action.set(null);
    }
  }

  async function runBatchSubscribeCatalog() {
    const chosen = selectedRows().filter((r) => r.kind === "qiaomu");
    if (chosen.length === 0 || batchBusy()) return;
    action.set("subscribe");
    try {
      const ok = await batchUpdateQiaomuSources(chosen.map((r) => r.id), { subscribed: true });
      finishBatch(chosen, ok ? [] : chosen, `已订阅 ${chosen.length} 项`);
    } finally {
      action.set(null);
    }
  }

  async function executeBatchUnsubscribe() {
    const chosen = selectedRows();
    const unsub = chosen.filter((r) => r.kind !== "obsidian");
    if (unsub.length === 0 || batchBusy()) {
      if (chosen.length > 0 && unsub.length === 0) notify("本地文件夹请点击行末「更多 → 取消订阅…」单独移除");
      return;
    }

    const qm = unsub.filter((r) => r.kind === "qiaomu");
    const feeds = unsub.filter((r) => r.kind === "rss" || r.kind === "social");
    const errors: UnifiedSubRow[] = [];
    action.set("unsubscribe");
    try {
      const qmIds = qm.map((r) => r.id);
      const qmOk = qm.length > 0 && await batchUpdateQiaomuSources(qmIds, { subscribed: false, silent: qm.length !== unsub.length });
      const feedsOk = feeds.length > 0 && await batchUpdatePersonalFeeds(feeds.map((r) => r.id), { delete: true, silent: true });
      if (!qmOk) errors.push(...qm);
      if (!feedsOk) errors.push(...feeds);
      for (const r of unsub) {
        if (r.kind === "show" && !await deleteMediaShowById(r.id)) errors.push(r);
      }
      const count = unsub.length - errors.length;
      const qiaomuIds = qmOk ? qmIds : [];
      const personalFeeds = feedsOk ? feeds.map((r) => r.rawPersonal).filter((f): f is PersonalFeed => Boolean(f)) : [];
      const restorableCount = qiaomuIds.length + personalFeeds.length;
      if (count) undoSnapshot.set(restorableCount ? { count, restorableCount, qiaomuIds, personalFeeds } : null);
      finishBatch(unsub, errors, `已取消 ${count} 个订阅`);
    } finally {
      action.set(null);
    }
  }

  function requestBatchUnsubscribe() {
    const unsub = selectedRows().filter((r) => r.kind !== "obsidian");
    if (unsub.length === 0) {
      notify("本地文件夹请点击行末「更多 → 取消订阅…」单独移除");
      return;
    }
    if (unsub.length === 1 && unsub[0].kind === "qiaomu") void executeBatchUnsubscribe();
    else dockMode.set("confirm-unsub");
  }

  async function runUndoUnsubscribe() {
    const snap = undoSnapshot();
    if (!snap || batchBusy()) return;
    undoBusy.set(true);
    try {
      const qiaomuIds = snap.qiaomuIds.length && !await batchUpdateQiaomuSources(
        snap.qiaomuIds, { subscribed: true, silent: true }
      ) ? snap.qiaomuIds : [];
      const personalFeeds = snap.personalFeeds.length && !await restorePersonalFeedsBatch(snap.personalFeeds, true)
        ? snap.personalFeeds : [];
      const remaining = qiaomuIds.length + personalFeeds.length;
      undoSnapshot.set(remaining ? { count: remaining, restorableCount: remaining, qiaomuIds, personalFeeds } : null);
      if (remaining) flashFeedback(`${remaining} 项恢复失败，可再次撤销`, true);
      else flashFeedback(`已撤销恢复 ${snap.restorableCount} 项`);
    } finally {
      undoBusy.set(false);
    }
  }

  async function runBatchMuteToggle() {
    const ids = selectedSocialIds();
    if (ids.length === 0 || batchBusy()) return;
    const nextMuted = !allSelectedSocialsMuted();
    action.set("mute");
    try {
      const ok = await batchMuteSocialFeeds(ids, nextMuted);
      if (ok) flashFeedback(nextMuted ? `已静默 ${ids.length} 项` : `已恢复 ${ids.length} 项红点`);
      else flashFeedback("未能更新静默状态，请重试", true);
    } finally {
      action.set(null);
    }
  }

  async function runBatchMarkRead() {
    const ids = selectedReadableIds();
    if (ids.length === 0 || batchBusy()) return;
    action.set("read");
    try {
      const ok = await batchMarkSourcesRead(ids);
      if (ok) flashFeedback(`已标已读 ${ids.length} 项`);
      else flashFeedback("未能标为已读，请重试", true);
    } finally {
      action.set(null);
    }
  }

  async function refreshRow(r: UnifiedSubRow) {
    if (refreshing()) return;
    refreshing.set(r.key);
    try {
      await refreshSingleSource(r.kind, r.id, r.title);
    } finally {
      refreshing.set("");
    }
  }

  function saveRowRename(r: UnifiedSubRow) {
    const next = editTitle().trim();
    if (!next) return;
    editing.set("");
    if (r.kind === "qiaomu") void updateQiaomuSourceMeta(r.id, { name: next });
    else if (r.kind === "rss" || r.kind === "social") void updatePersonalFeedMeta(r.id, next, r.group);
    else if (r.kind === "show") void updateMediaShowMeta(r.id, { title: next });
  }

  function confirmRowRemove(r: UnifiedSubRow) {
    removing.set("");
    if (r.kind === "qiaomu") void updateQiaomuSourceMeta(r.id, { subscribed: false });
    else if (r.kind === "rss" || r.kind === "social") void deletePersonalFeedById(r.id);
    else if (r.kind === "show") void deleteMediaShowById(r.id);
  }

  function openRowMore(r: UnifiedSubRow) {
    void Menu.popup([
      {
        label: "改名",
        onSelect: () => {
          if (r.kind === "obsidian" && r.rawObsidian) showFolderDialog(r.rawObsidian);
          else {
            removing.set("");
            editTitle.set(r.title);
            editing.set(r.key);
          }
        },
      },
      ...(r.kind === "qiaomu" && r.originalName && r.originalName !== r.title
        ? [{ label: "恢复原名", onSelect: () => void updateQiaomuSourceMeta(r.id, { name: "" }) }]
        : []),
      { label: "立即刷新", onSelect: () => void refreshRow(r) },
      ...(r.kind === "social"
        ? [{ label: r.isMuted ? "恢复未读红点" : "静默（不计未读）", onSelect: () => void toggleMuteSocialFeed(r.id) }]
        : []),
      ...(r.url.startsWith("http")
        ? [
            { label: "在浏览器打开主页", onSelect: () => void openUrl(r.url) },
            {
              label: "复制源链接",
              onSelect: () => void Clipboard.write({ text: r.url }).then(() => notify("已复制链接")),
            },
          ]
        : []),
      { type: "separator" },
      {
        label: "取消订阅…",
        onSelect: () => {
          if (r.kind === "obsidian" && r.rawObsidian) showFolderDialog(r.rawObsidian, true);
          else {
            editing.set("");
            removing.set(r.key);
          }
        },
      },
    ]);
  }

  function openGroupFilterMenu() {
    const parents = folderParents();
    const counts = new Map<string, number>();
    let ungrouped = 0;
    for (const r of subscribedRows()) {
      if (!r.group) {
        ungrouped += 1;
      } else {
        counts.set(r.group, (counts.get(r.group) ?? 0) + 1);
        const p = getFolderParent(r.group, parents);
        if (p) counts.set(p, (counts.get(p) ?? 0) + 1);
      }
    }
    const flat = flattenFoldersHierarchical(feedFolders(), parents);
    const items: MenuItem[] = [
      { label: "全部分组", checked: groupFilter() === "", onSelect: () => { groupFilter.set(""); clearSelection(); } },
      { label: `未分组 (${ungrouped})`, checked: groupFilter() === UNGROUPED_SENTINEL, onSelect: () => { groupFilter.set(UNGROUPED_SENTINEL); clearSelection(); } },
      ...(flat.length > 0 ? [{ type: "separator" as const }] : []),
      ...flat.map((item) => ({
        label: `${item.depth === 1 ? "  └ " : ""}${item.name} (${counts.get(item.name) ?? 0})`,
        checked: groupFilter() === item.name,
        onSelect: () => { groupFilter.set(item.name); clearSelection(); },
      })),
    ];
    void Menu.popup(items);
  }

  function openSortMenu() {
    void Menu.popup(
      (Object.keys(SORT_LABELS) as SortMode[]).map((mode) => ({
        label: SORT_LABELS[mode],
        checked: sortMode() === mode,
        onSelect: () => sortMode.set(mode),
      }))
    );
  }

  function openBatchMoveMenu() {
    const flat = flattenFoldersHierarchical(feedFolders(), folderParents());
    void Menu.popup([
      { label: "移出分组（未分组）", onSelect: () => void runBatchMove("") },
      ...flat.map((item) => ({
        label: item.depth === 1 ? `  └ 移至「${item.name}」` : `移至「${item.name}」`,
        onSelect: () => void runBatchMove(item.name),
      })),
      { type: "separator" as const },
      { label: "+ 新建分组并移入…", onSelect: () => { newFolderName.set(""); dockMode.set("new-folder"); } },
    ]);
  }

  const groupFilterLabel = () => {
    const gf = groupFilter();
    if (!gf) return "全部分组";
    if (gf === UNGROUPED_SENTINEL) return "未分组";
    return Array.from(gf).length > 8 ? Array.from(gf).slice(0, 7).join("") + "…" : gf;
  };

  const hasFilters = () => Boolean(search().trim() || healthFilter() !== "all" || groupFilter() || platformFilter());
  const hasHealthBadges = () =>
    kindTab() !== "unsubscribed" &&
    (healthFilter() !== "all" || healthCounts().recent > 0 || healthCounts().noisy > 0 || healthCounts().muted > 0 || healthCounts().unhealthy > 0);

  return (
    <View class={props.mode === "dialog" ? "flex-1 min-h-0 gap-2.5" : "gap-2.5"}>
      {/* Top Toolbar */}
      <View class="flex-row items-center gap-2">
        <If when={props.mode === "embedded"}>
          <Text class={groupTitle} style={{ flexShrink: 0 }}>
            我的订阅 · {subscribedRows().length}
          </Text>
        </If>
        <View class="flex-1 min-w-0 flex-row items-center gap-1.5 rounded-lg border border-border bg-secondary px-2.5 py-1.5">
          <Ico icon={Search} size={13} class="text-muted-foreground" />
          <View class="flex-1 min-w-0">
            <Input
              testID="subscription-search"
              value={search()}
              placeholder="搜索名称、@账号、域名或分组…"
              class="text-[12.5px] text-foreground"
              onChange={(e) => changeSearch(e.value)}
            />
          </View>
          <If when={search().length > 0}>
            <View onPress={() => changeSearch("")} role="button" accessibilityLabel="清空搜索" style={{ cursor: "pointer" }} class="rounded p-0.5 hover:bg-accent active:opacity-75">
              <Ico icon={X} size={11} class="text-muted-foreground" />
            </View>
          </If>
        </View>
        <SipButton testID="sub-group-filter" size="xs" variant="secondary" icon={Folder} label={groupFilterLabel} onPress={openGroupFilterMenu} />
        <SipButton testID="sub-sort-btn" size="xs" variant="secondary" icon={ChevronsUpDown} label={() => SORT_LABELS[sortMode()]} onPress={openSortMenu} />
      </View>

      {/* Modality Filter Row */}
      <View class="flex-row flex-wrap items-center gap-1.5">
        <Each
          of={[
            { id: "all" as SubscriptionFilterKind, label: `全部 (${tabCounts().all})` },
            { id: "social" as SubscriptionFilterKind, label: `动态 (${tabCounts().social})` },
            { id: "rss" as SubscriptionFilterKind, label: `RSS (${tabCounts().rss})` },
            { id: "qiaomu" as SubscriptionFilterKind, label: `乔木精选 (${tabCounts().qiaomu})` },
            { id: "show" as SubscriptionFilterKind, label: `音视频 (${tabCounts().show})` },
            { id: "obsidian" as SubscriptionFilterKind, label: `文件夹 (${tabCounts().obsidian})` },
            { id: "unsubscribed" as SubscriptionFilterKind, label: `目录未订阅 (${tabCounts().unsubscribed})` },
          ]}
        >
          {(tab) => (
            <FilterChip
              testID={`sub-filter-${tab().id}`}
              active={() => kindTab() === tab().id}
              label={tab().label}
              onPress={() => {
                kindTab.set(tab().id);
                platformFilter.set("");
                healthFilter.set("all");
                clearSelection();
                editing.set("");
                removing.set("");
              }}
            />
          )}
        </Each>
      </View>

      {/* Contextual Sub-Filters */}
      <If when={socialPlatformChips().length > 0 || hasHealthBadges()}>
        <View class="flex-row flex-wrap items-center gap-1.5">
          <If when={socialPlatformChips().length > 0}>
            <FilterChip testID="sub-platform-all" active={() => platformFilter() === ""} label="全部平台" onPress={() => { platformFilter.set(""); clearSelection(); }} />
            <Each of={socialPlatformChips()}>
              {(chip) => (
                <FilterChip
                  testID={`sub-platform-${chip().pid}`}
                  active={() => platformFilter() === chip().pid}
                  platformIcon={chip().pid}
                  label={`${chip().label} (${chip().count})`}
                  onPress={() => { platformFilter.set(chip().pid); clearSelection(); }}
                />
              )}
            </Each>
          </If>
          <If when={hasHealthBadges()}>
            <If when={socialPlatformChips().length > 0}><View class="w-px h-3.5 bg-border mx-0.5" /></If>
            <FilterChip testID="sub-health-all" active={() => healthFilter() === "all"} label="全部状态" onPress={() => { healthFilter.set("all"); clearSelection(); }} />
            <If when={healthCounts().recent > 0 || healthFilter() === "recent"}>
              <FilterChip testID="sub-health-recent" active={() => healthFilter() === "recent"} label={`24h 新增 (${healthCounts().recent})`} onPress={() => { healthFilter.set("recent"); clearSelection(); }} />
            </If>
            <If when={healthCounts().noisy > 0 || healthFilter() === "noisy"}>
              <FilterChip testID="sub-health-noisy" active={() => healthFilter() === "noisy"} label={`未读 ≥10 (${healthCounts().noisy})`} onPress={() => { healthFilter.set("noisy"); clearSelection(); }} />
            </If>
            <If when={healthCounts().muted > 0 || healthFilter() === "muted"}>
              <FilterChip testID="sub-health-muted" active={() => healthFilter() === "muted"} label={`已静默 (${healthCounts().muted})`} onPress={() => { healthFilter.set("muted"); clearSelection(); }} />
            </If>
            <If when={healthCounts().unhealthy > 0 || healthFilter() === "unhealthy"}>
              <FilterChip testID="sub-health-unhealthy" active={() => healthFilter() === "unhealthy"} label={`异常/沉寂 (${healthCounts().unhealthy})`} onPress={() => { healthFilter.set("unhealthy"); clearSelection(); }} />
            </If>
          </If>
        </View>
      </If>

      {/* Fixed-Height Selection Utility Bar + Proximity Feedback */}
      <View
        style={{ height: 34, flexShrink: 0 }}
        class="flex-row items-center justify-between gap-2 rounded-lg bg-secondary/65 border border-border px-2.5"
      >
        <View class="flex-row items-center gap-2">
          <View
            testID="sub-select-all"
            role="button"
            accessibilityLabel="全选或取消全选当前列表"
            onPress={toggleSelectAllVisible}
            style={{ cursor: filtered().length > 0 ? "pointer" : "default" }}
            class="flex-row items-center gap-2"
          >
            <View
              style={{ width: 15, height: 15, flexShrink: 0 }}
              class={
                visibleSelectedCount() > 0
                  ? "rounded border border-transparent bg-primary items-center justify-center"
                  : "rounded border border-border bg-card items-center justify-center"
              }
            >
              <If
                when={allVisibleSelected()}
                else={
                  <If when={visibleSelectedCount() > 0}>
                    <View class="w-2 h-0.5 rounded-full bg-primary-foreground" />
                  </If>
                }
              >
                <Ico icon={Check} size={10} class="text-primary-foreground" />
              </If>
            </View>
            <Text class="text-[11.5px] font-medium text-foreground">
              {visibleSelectedCount() > 0 ? `已选 ${visibleSelectedCount()} / ${filtered().length} 项` : `全选当前 (${filtered().length})`}
            </Text>
          </View>
          <If when={filtered().length > 0}>
            <SipButton testID="sub-invert-select" size="xs" variant="ghost" label="反选" onPress={invertSelectVisible} />
          </If>
          <If when={visibleSelectedCount() > 0}>
            <SipButton testID="sub-clear-select" size="xs" variant="ghost" label="清空" onPress={clearSelection} />
          </If>
        </View>
        <If
          when={inlineFeedback().length > 0}
          else={<Text class="text-[11px] text-muted-foreground">点击整行快速勾选</Text>}
        >
          <Text testID={failed() ? "sub-inline-error" : "sub-inline-feedback"}
            class={failed() ? "text-[12px] text-rose-700 dark:text-rose-300" : "text-[12px] text-emerald-700 dark:text-emerald-300"}>
            {inlineFeedback()}
          </Text>
        </If>
      </View>

      {/* Virtualized Subscription List */}
      <If
        when={filtered().length > 0}
        else={
          <View class={props.mode === "dialog" ? "flex-1 gap-3 items-center justify-center" : "py-10 gap-3 items-center justify-center"}>
            <Text class={groupHint}>
              {hasFilters()
                ? "当前筛选条件下没有匹配的订阅"
                : kindTab() === "unsubscribed"
                  ? "全部乔木精选源均已订阅"
                  : "到「探索发现」添加订阅"}
            </Text>
            <If when={hasFilters()}>
              <SipButton testID="sub-reset-filters" label="清除筛选" size="sm" variant="secondary" onPress={resetFilters} />
            </If>
          </View>
        }
      >
        <List
          smoothWheel
          class={props.mode === "dialog" ? "flex-1 min-h-0" : undefined}
          each={filtered()}
          estimatedItemSize={56}
          keyExtractor={(row) => row.key}
          style={props.mode === "embedded" ? { height: Math.min(9, Math.max(1, filtered().length)) * 56 } : undefined}
        >
          {(item) => (
            <SubscriptionRow
              row={item}
              isChecked={() => selectedSet().has(item().key)}
              isEditing={() => editing() === item().key}
              isRemoving={() => removing() === item().key}
              isRefreshing={() => refreshing() === item().key}
              editTitle={editTitle}
              onToggleSelect={toggleSelect}
              onMoveGroup={(r, name) => void moveRowToGroup(r, name)}
              onOpenMore={openRowMore}
              onSaveRename={saveRowRename}
              onCancelRename={() => editing.set("")}
              onCancelRemove={() => removing.set("")}
              onConfirmRemove={confirmRowRemove}
              onRestoreQiaomu={(id) => void updateQiaomuSourceMeta(id, { subscribed: true })}
            />
          )}
        </List>
      </If>

      {/* Sticky Bottom Batch Action Dock + Post-Unsubscribe Undo Banner */}
      <SubscriptionBatchDock
        kindTab={kindTab}
        selectedRows={selectedRows}
        selectedReadableCount={() => selectedReadableIds().length}
        selectedSocialCount={() => selectedSocialIds().length}
        allSelectedSocialsMuted={allSelectedSocialsMuted}
        dockMode={dockMode}
        newFolderName={newFolderName}
        action={action}
        batchBusy={batchBusy}
        undoSnapshot={undoSnapshot}
        undoBusy={undoBusy}
        onOpenMoveMenu={openBatchMoveMenu}
        onRunMove={(g) => void runBatchMove(g)}
        onRunMarkRead={() => void runBatchMarkRead()}
        onRunMuteToggle={() => void runBatchMuteToggle()}
        onRequestUnsubscribe={requestBatchUnsubscribe}
        onConfirmUnsubscribe={() => void executeBatchUnsubscribe()}
        onRunSubscribeCatalog={() => void runBatchSubscribeCatalog()}
        onRunUndo={() => void runUndoUnsubscribe()}
      />
    </View>
  );
}
