/**
 * [INPUT]: indexFolders 按分组关系建立子项索引。单条节目和信息源退订使用 SubscriptionRemoveDialog。List 借用侧栏滚动视口。appStore 提供订阅源、跨模态分组索引、星标置顶列表（sidebarPinnedKeys）、手动排序映射与侧栏排序/展开状态。sidebarOrder 提供纯排序、重排计算与拖拽命中解析。FeedGroups 与 SettingsObsidianPanel 提供弹窗与整理台直达。SipTooltip 提供自定义悬停提示。
 * [OUTPUT]: 订阅列表按 28 pt 估算行高，选中行跟随主题色。订阅与编辑行按稳定订阅键复用。exports SidebarSubscriptions（极简 2 按钮顶栏：`+` 新增菜单含导入 OPML / 订阅列表与轻量新建分组、`···` 极简视图/排序子菜单与导出 OPML + 侧栏直接拖入 .opml/.xml/.txt 导入 + 极简层级右键菜单：`移至分组`/`更多` 二级子菜单与原生 SF Symbols + 「全部订阅」跨形态入口 + 统一纯未读/未听角标语义 + 播客/视频「全部标为已听/已看」+ 任意源/精选栏目星标置顶一级区 + 可选自定义分组 + 「乔木精选」折叠合集 + 所有未分组多模态订阅源统一平铺与跨组拖拽；编辑侧栏时隐藏个人源）
 * [POS]: Sidebar 的「订阅」核心区块，按“主题与人”统一组织所有订阅源（形态筛选交由中间栏 StreamList），严格保持零左竖线与零悬停抖动
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  Clipboard,
  computed,
  effect,
  List,
  openUrl,
  Overlay,
  PanResponder,
  signal,
  Text,
  View,
  type ViewRef,
} from "nsh";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import { sipApi } from "../api/client";
import {
  activeChannel,
  batchMarkSourcesRead,
  clipArrival,
  deleteFeedFolder,
  enterSidebarEditMode,
  escapeDismissTick,
  exportOpmlToFile,
  feedFolders,
  folderParents,
  groupIndex,
  hideSidebarKey,
  hideSidebarModule,
  importLocalMediaViaPicker,
  importOpmlFromDrop,
  importOpmlViaPicker,
  loadCurrentStream,
  loadMoreRemoteHistory,
  markShowAllWatched,
  markSourceAllRead,
  mediaCollections,
  mediaShowGroups,
  moveSubscriptionToFolder,
  notify,
  obsidianSources,
  openDiscoverPage,
  qiaomuSources,
  refreshMediaCollectionsCount,
  refreshSingleSource,
  renameFeedFolder,
  reorderFeedFolders,
  rssPersonalFeeds,
  saveSubscriptionOrderBucket,
  saveSubscriptionOrderMap,
  selectChannel,
  setFeedFolderParent,
  setSidebarExpandedFolders,
  setSidebarHiddenKeysBatch,
  setSidebarSortMode,
  setSidebarSubGrouping,
  sidebarEditMode,
  sipSettings,
  socialFeeds,
  startLoadAllShowHistory,
  subscribedQiaomuSources,
  subscribedShows,
  subscriptionOrder,
  toggleMuteSocialFeed,
  toggleSidebarHiddenKey,
  toggleSidebarPin,
  updateQiaomuSourceMeta,
  updateSipTypography,
} from "../store/appStore";
import { requestSubscriptionRemoval } from "./SubscriptionRemoveDialog";
import {
  isSidebarKeyHidden,
  isSidebarModuleVisible,
  makeFolderHiddenKey,
} from "../utils/sidebarVisibility";
import type { SidebarSortMode } from "../types";
import {
  branchBucketKey,
  computeReorderedKeys,
  folderBucketKey,
  makeSubKey,
  resolveSidebarDrop,
  sortSidebarFolders,
  sortSidebarItems,
  type MeasuredDropTarget,
  type ResolvedDrop,
  type SidebarDragItem,
  type SidebarMember,
} from "../utils/sidebarOrder";
import { resolveSocialMediaUrl } from "../utils/socialMeta";
import {
  flattenFoldersHierarchical,
  indexFolders,
  getFolderParent,
  getFolderScopeNames,
  getTopLevelFolders,
  hasChildFolders,
} from "../utils/folderTree";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import type { KubaiIconName } from "../utils/kubaiIconsData";
import { KubaiIcon } from "./KubaiIcon";
import { SidebarEditCheckRow } from "./SidebarEditRow";
import {
  openSubscriptionManager,
  resolveSiteFaviconUrl,
  subscriptionActionState,
  SubscriptionMark,
  type SubscriptionActionTarget,
} from "./FeedGroups";
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Ico,
  Plus,
  Star,
} from "./Icons";
import { PlatformIcon } from "./PlatformIcon";
import { showFolderDialog } from "./SettingsObsidianPanel";
import { SipTooltip } from "./SipTooltip";

const QIAOMU_DIVIDERS = ["微信公众号", "播客", "Newsletter", "博客与资讯"] as const;
const FLAT_BUCKET = "branch:flat";
const PIN_QIAOMU_DIV_PREFIX = "qiaomu-div:";
const PIN_HN_KEY = "hn:frontpage";

const SORT_LABELS: Record<SidebarSortMode, string> = {
  manual: "手动",
  unread: "未读",
  name: "A–Z",
  recent: "最新",
};

function dividerKubaiIcon(div: string): KubaiIconName {
  switch (div) {
    case "微信公众号":
      return "message-circle";
    case "播客":
      return "headphones";
    case "Newsletter":
      return "mail";
    default:
      return "globe";
  }
}

export interface SidebarSubscriptionsProps {
  personalTreeOpen: {
    (): boolean;
    set: (v: boolean) => void;
    update: (fn: (v: boolean) => boolean) => void;
  };
}

export function SidebarSubscriptions(_props: SidebarSubscriptionsProps) {
  const qiaomuCollectionOpen = signal(false);
  const expandedDivider = signal<string | null>(null);
  const opmlDragOver = signal(false);

  const renamingFolder = signal<string | null>(null);
  const renameFolderInput = signal("");

  // Drag-and-drop state
  const activeDrag = signal<SidebarDragItem | null>(null);
  const dragCursor = signal({ x: 0, y: 0 });
  const activeDrop = signal<ResolvedDrop | null>(null);
  let measuredTargets: MeasuredDropTarget[] = [];
  let suppressPressUntil = 0;

  const dropRefs = new Map<
    string,
    { ref: ViewRef; meta: Omit<MeasuredDropTarget, "id" | "top" | "bottom"> }
  >();

  let lastEscTick = escapeDismissTick();
  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      renamingFolder.set(null);
    }
  });

  const sortMode = computed<SidebarSortMode>(() => sipSettings().sidebarSortMode ?? "manual");
  const subGrouping = computed(() => sipSettings().sidebarSubGrouping ?? "flat");
  const collapsedKinds = signal<Record<string, boolean>>({});
  const expandedSet = computed(() => new Set(sipSettings().sidebarExpandedFolders ?? []));
  const mutedSocialSet = computed(() => new Set(sipSettings().mutedSocialFeedIds ?? []));
  const pinnedKeys = computed(() => sipSettings().sidebarPinnedKeys ?? []);
  const pinnedSet = computed(() => new Set(pinnedKeys()));
  const hiddenKeySet = computed(() => new Set(sipSettings().sidebarHiddenKeys ?? []));

  function isFolderExpanded(name: string): boolean {
    return expandedSet().has(name);
  }

  function setFolderExpanded(name: string, expand: boolean) {
    const cur = sipSettings().sidebarExpandedFolders ?? [];
    const next = expand
      ? Array.from(new Set([...cur, name]))
      : cur.filter((f) => f !== name);
    void setSidebarExpandedFolders(next);
  }

  function toggleFolderExpanded(name: string) {
    setFolderExpanded(name, !isFolderExpanded(name));
  }

  function expandOrCollapseAllFolders(expand: boolean) {
    void setSidebarExpandedFolders(expand ? [...feedFolders()] : []);
  }

  // Build unified cross-modal members per custom folder
  function buildFolderMembers(folderName: string): SidebarMember[] {
    const m = groupIndex().get(folderName);
    if (!m) return [];
    const list: SidebarMember[] = [];
    for (const s of m.qiaomu) {
      list.push({
        subKey: makeSubKey("qiaomu", s.id),
        kind: "qiaomu",
        id: s.id,
        title: s.name,
        unread: Math.max(0, s.unreadCount || 0),
        updatedAt: s.latestPublishedTs ?? 0,
        rawQiaomu: s,
      });
    }
    for (const f of m.feeds) {
      list.push({
        subKey: makeSubKey("rss", f.id),
        kind: "rss",
        id: f.id,
        title: f.title,
        unread: Math.max(0, f.unreadCount || 0),
        updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
        rawFeed: f,
      });
    }
    if (sipSettings().showSocial !== false) {
      for (const f of m.socials) {
        list.push({
          subKey: makeSubKey("social", f.id),
          kind: "social",
          id: f.id,
          title: f.title,
          unread: mutedSocialSet().has(f.id) ? 0 : Math.max(0, f.unreadCount || 0),
          updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
          rawFeed: f,
        });
      }
    }
    for (const sh of m.shows) {
      list.push({
        subKey: makeSubKey("show", sh.id),
        kind: "show",
        id: sh.id,
        title: sh.title,
        unread: Math.max(0, sh.unplayed || 0),
        updatedAt: sh.updatedAt || 0,
        rawShow: sh,
      });
    }
    for (const obs of m.obsidian) {
      list.push({
        subKey: makeSubKey("obsidian", obs.id),
        kind: "obsidian",
        id: obs.id,
        title: obs.name,
        unread: Math.max(0, obs.unreadCount || 0),
        updatedAt: obs.lastScanAt || obs.createdAt || 0,
        rawObsidian: obs,
      });
    }
    const bucket = folderBucketKey(folderName);
    const filtered = sidebarEditMode()
      ? list
      : list.filter((item) => !hiddenKeySet().has(item.subKey));
    return sortSidebarItems(filtered, sortMode(), subscriptionOrder()[bucket]);
  }

  // Lookup map of every subscribed member (for resolving pinned single sources)
  const allMembersByKey = computed(() => {
    const map = new Map<string, { member: SidebarMember; currentGroup: string }>();
    for (const s of subscribedQiaomuSources()) {
      const subKey = makeSubKey("qiaomu", s.id);
      map.set(subKey, {
        currentGroup: (s.groupName || "").trim(),
        member: {
          subKey,
          kind: "qiaomu",
          id: s.id,
          title: s.name,
          unread: Math.max(0, s.unreadCount || 0),
          updatedAt: s.latestPublishedTs ?? 0,
          rawQiaomu: s,
        },
      });
    }
    for (const f of rssPersonalFeeds()) {
      const subKey = makeSubKey("rss", f.id);
      map.set(subKey, {
        currentGroup: (f.groupName || "").trim(),
        member: {
          subKey,
          kind: "rss",
          id: f.id,
          title: f.title,
          unread: Math.max(0, f.unreadCount || 0),
          updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
          rawFeed: f,
        },
      });
    }
    if (sipSettings().showSocial !== false) {
      for (const f of socialFeeds()) {
        const subKey = makeSubKey("social", f.id);
        map.set(subKey, {
          currentGroup: (f.groupName || "").trim(),
          member: {
            subKey,
            kind: "social",
            id: f.id,
            title: f.title,
            unread: mutedSocialSet().has(f.id) ? 0 : Math.max(0, f.unreadCount || 0),
            updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
            rawFeed: f,
          },
        });
      }
    }
    for (const sh of subscribedShows()) {
      const subKey = makeSubKey("show", sh.id);
      const curGroup = (mediaShowGroups()[sh.id] || "").trim();
      map.set(subKey, {
        currentGroup: curGroup,
        member: {
          subKey,
          kind: "show",
          id: sh.id,
          title: sh.title,
          unread: Math.max(0, sh.unplayed || 0),
          updatedAt: sh.updatedAt || 0,
          rawShow: sh,
        },
      });
    }
    for (const obs of obsidianSources()) {
      const subKey = makeSubKey("obsidian", obs.id);
      map.set(subKey, {
        currentGroup: (obs.groupName || "").trim(),
        member: {
          subKey,
          kind: "obsidian",
          id: obs.id,
          title: obs.name,
          unread: Math.max(0, obs.unreadCount || 0),
          updatedAt: obs.lastScanAt || obs.createdAt || 0,
          rawObsidian: obs,
        },
      });
    }
    return map;
  });

  const folderStatsMap = computed(() => {
    const stats = new Map<string, { unread: number; latestTs: number }>();
    const idx = groupIndex();
    const folders = feedFolders();
    const parents = folderParents();
    for (const folder of folders) {
      const g = idx.get(folder);
      let unread = 0;
      let latestTs = 0;
      if (g) {
        for (const s of g.qiaomu) {
          unread += Math.max(0, s.unreadCount || 0);
          const ts = s.latestPublishedTs ?? 0;
          if (ts > latestTs) latestTs = ts;
        }
        for (const f of g.feeds) {
          unread += Math.max(0, f.unreadCount || 0);
          const ts = f.latestPublishedTs ?? f.updatedAt ?? 0;
          if (ts > latestTs) latestTs = ts;
        }
        if (sipSettings().showSocial !== false) {
          const muted = mutedSocialSet();
          for (const s of g.socials) {
            if (!muted.has(s.id)) unread += Math.max(0, s.unreadCount || 0);
            const ts = s.latestPublishedTs ?? s.updatedAt ?? 0;
            if (ts > latestTs) latestTs = ts;
          }
        }
        for (const sh of g.shows) {
          unread += Math.max(0, sh.unplayed || 0);
          if ((sh.updatedAt || 0) > latestTs) latestTs = sh.updatedAt || 0;
        }
        for (const obs of g.obsidian) {
          unread += Math.max(0, obs.unreadCount || 0);
          const ts = obs.lastScanAt || obs.createdAt || 0;
          if (ts > latestTs) latestTs = ts;
        }
      }
      stats.set(folder, { unread, latestTs });
    }
    // Roll up child folder stats into their top-level parent
    for (const folder of folders) {
      const p = getFolderParent(folder, parents);
      if (!p || !stats.has(p)) continue;
      const childStat = stats.get(folder)!;
      const parentStat = stats.get(p)!;
      stats.set(p, {
        unread: parentStat.unread + childStat.unread,
        latestTs: Math.max(parentStat.latestTs, childStat.latestTs),
      });
    }
    return stats;
  });

  const orderedFolders = computed(() => {
    const all = sortSidebarFolders(feedFolders(), folderStatsMap(), sortMode());
    if (sidebarEditMode()) return all;
    return all.filter((name) => !hiddenKeySet().has(makeFolderHiddenKey(name)));
  });

  const folderTree = computed(() => indexFolders(feedFolders(), folderParents()));
  const orderedTopFolders = computed(() => {
    const { tops } = folderTree();
    const sorted = sortSidebarFolders(tops, folderStatsMap(), sortMode());
    if (sidebarEditMode()) return sorted;
    return sorted.filter((name) => !hiddenKeySet().has(makeFolderHiddenKey(name)));
  });

  const editHierarchicalFolders = computed(() =>
    flattenFoldersHierarchical(feedFolders(), folderParents())
  );

  function orderedChildFolders(parent: string): string[] {
    const children = folderTree().children.get(parent.trim()) ?? [];
    if (!children.length) return [];
    const sorted = sortSidebarFolders(children, folderStatsMap(), sortMode());
    if (sidebarEditMode()) return sorted;
    return sorted.filter((name) => !hiddenKeySet().has(makeFolderHiddenKey(name)));
  }

  // Total unread across all active subscriptions
  const totalUnreadCount = computed(() => {
    let total = 0;
    for (const { member } of allMembersByKey().values()) {
      total += member.unread;
    }
    return total;
  });

  // All ungrouped & unpinned individual subscriptions across feed modalities (local folders live in 书房 › 剪藏与导入)
  const allFlatMembers = computed(() => {
    const pinned = pinnedSet();
    const ungrouped = groupIndex().get("");
    const list: SidebarMember[] = [];
    for (const f of ungrouped?.feeds ?? []) {
      const subKey = makeSubKey("rss", f.id);
      if (pinned.has(subKey)) continue;
      list.push({
        subKey,
        kind: "rss",
        id: f.id,
        title: f.title,
        unread: Math.max(0, f.unreadCount || 0),
        updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
        rawFeed: f,
      });
    }
    if (sipSettings().showSocial !== false) {
      for (const f of ungrouped?.socials ?? []) {
        const subKey = makeSubKey("social", f.id);
        if (pinned.has(subKey)) continue;
        list.push({
          subKey,
          kind: "social",
          id: f.id,
          title: f.title,
          unread: mutedSocialSet().has(f.id) ? 0 : Math.max(0, f.unreadCount || 0),
          updatedAt: f.latestPublishedTs ?? f.updatedAt ?? 0,
          rawFeed: f,
        });
      }
    }
    for (const sh of ungrouped?.shows ?? []) {
      const subKey = makeSubKey("show", sh.id);
      if (pinned.has(subKey)) continue;
      list.push({
        subKey,
        kind: "show",
        id: sh.id,
        title: sh.title,
        unread: Math.max(0, sh.unplayed || 0),
        updatedAt: sh.updatedAt || 0,
        rawShow: sh,
      });
    }
    return sortSidebarItems(list, sortMode(), subscriptionOrder()[FLAT_BUCKET]);
  });

  // Visible ungrouped subscriptions (excludes sidebarHiddenKeys in normal mode)
  const orderedFlatMembers = computed(() =>
    allFlatMembers().filter((item) => !hiddenKeySet().has(item.subKey))
  );

  const flatKindGroups = computed(() => {
    const items = orderedFlatMembers();
    const media = items.filter((m) => m.kind === "show");
    const articles = items.filter((m) => m.kind === "rss" || m.kind === "qiaomu");
    const socials = items.filter((m) => m.kind === "social");
    const showHnInSocial =
      isSidebarModuleVisible(sipSettings(), "hn") && !pinnedSet().has(PIN_HN_KEY);
    return [
      { id: "media", label: "音视频", items: media, hasHn: false },
      { id: "article", label: "文章", items: articles, hasHn: false },
      { id: "social", label: "动态", items: socials, hasHn: showHnInSocial },
    ].filter((g) => g.items.length > 0 || g.hasHn);
  });

  const editModalityBuckets = computed(() => {
    const all = allFlatMembers();
    return [
      { id: "media", label: "音视频", keys: all.filter((m) => m.kind === "show").map((m) => m.subKey) },
      { id: "article", label: "文章", keys: all.filter((m) => m.kind === "rss" || m.kind === "qiaomu").map((m) => m.subKey) },
      { id: "social", label: "动态", keys: all.filter((m) => m.kind === "social").map((m) => m.subKey) },
    ].filter((g) => g.keys.length > 0);
  });

  function orderedQiaomuByDivider(div: string): SidebarMember[] {
    const list: SidebarMember[] = subscribedQiaomuSources()
      .filter((s) => s.divider === div)
      .map((s) => ({
        subKey: makeSubKey("qiaomu", s.id),
        kind: "qiaomu",
        id: s.id,
        title: s.name,
        unread: Math.max(0, s.unreadCount || 0),
        updatedAt: s.latestPublishedTs ?? 0,
        rawQiaomu: s,
      }));
    return sortSidebarItems(
      list,
      sortMode(),
      subscriptionOrder()[`${branchBucketKey("qiaomu")}:${div}`]
    );
  }

  const qiaomuDividerUnreadMap = computed<Record<string, number>>(() => {
    const map: Record<string, number> = {};
    for (const s of subscribedQiaomuSources()) {
      map[s.divider] = (map[s.divider] ?? 0) + Math.max(0, s.unreadCount || 0);
    }
    return map;
  });

  function qiaomuDividerUnread(div: string): number {
    return qiaomuDividerUnreadMap()[div] ?? 0;
  }

  const qiaomuTotalUnread = computed(() => {
    let total = 0;
    for (const s of subscribedQiaomuSources()) {
      total += Math.max(0, s.unreadCount || 0);
    }
    return total;
  });

  type ResolvedPinnedItem =
    | { type: "member"; key: string; member: SidebarMember; currentGroup: string }
    | { type: "qiaomu-div"; key: string; divider: string; count: number }
    | { type: "hn"; key: string };

  const resolvedPinnedItems = computed<ResolvedPinnedItem[]>(() => {
    const out: ResolvedPinnedItem[] = [];
    const byKey = allMembersByKey();
    for (const key of pinnedKeys()) {
      if (key === PIN_HN_KEY) {
        if (isSidebarModuleVisible(sipSettings(), "hn")) {
          out.push({ type: "hn", key });
        }
        continue;
      }
      if (key.startsWith(PIN_QIAOMU_DIV_PREFIX)) {
        const divider = key.slice(PIN_QIAOMU_DIV_PREFIX.length);
        if ((QIAOMU_DIVIDERS as readonly string[]).includes(divider)) {
          const count = qiaomuDividerUnread(divider);
          out.push({ type: "qiaomu-div", key, divider, count });
        }
        continue;
      }
      const hit = byKey.get(key);
      if (hit && !hiddenKeySet().has(key)) {
        out.push({
          type: "member",
          key,
          member: hit.member,
          currentGroup: hit.currentGroup,
        });
      }
    }
    return out;
  });

  const isAllSubsActive = () => activeChannel().mode === "all";

  const isHnChannelActive = () => {
    const ch = activeChannel();
    return ch.mode === "social" && ch.platform === "hn" && !ch.feedId;
  };

  function getBucketKeys(bucket: string): string[] {
    if (bucket.startsWith("folder:")) {
      const name = bucket.slice("folder:".length);
      return buildFolderMembers(name).map((m) => m.subKey);
    }
    if (bucket === FLAT_BUCKET) {
      return orderedFlatMembers().map((m) => m.subKey);
    }
    if (bucket.startsWith(`${branchBucketKey("qiaomu")}:`)) {
      const div = bucket.slice(`${branchBucketKey("qiaomu")}:`.length);
      return orderedQiaomuByDivider(div).map((m) => m.subKey);
    }
    return [];
  }

  async function measureDropTargets(): Promise<MeasuredDropTarget[]> {
    const entries = [...dropRefs.entries()];
    const results = await Promise.all(
      entries.map(async ([id, entry]) => {
        try {
          const m = await entry.ref.measure();
          if (!m) return null;
          return {
            ...entry.meta,
            id,
            top: m.pagePosition.y,
            bottom: m.pagePosition.y + m.bounds.size.height,
          } satisfies MeasuredDropTarget;
        } catch {
          return null;
        }
      })
    );
    return results.filter((r): r is MeasuredDropTarget => r !== null);
  }

  async function commitDragDrop(drag: SidebarDragItem, drop: ResolvedDrop) {
    const wasNonManual = sortMode() !== "manual";

    if (drag.dragKind === "folder" && drop.action === "nest-folder") {
      const dragHasChildren = hasChildFolders(drag.folderName, feedFolders(), folderParents());
      if (dragHasChildren) return;
      if (getFolderParent(drop.parentFolder, folderParents())) return;
      await setFeedFolderParent(drag.folderName, drop.parentFolder);
      return;
    }

    if (drag.dragKind === "folder" && drop.action === "reorder-folder") {
      const parents = folderParents();
      const dragParent = getFolderParent(drag.folderName, parents);
      const targetParent = getFolderParent(drop.targetFolder, parents);
      if (dragParent !== targetParent) {
        if (targetParent && hasChildFolders(drag.folderName, feedFolders(), parents)) return;
        const reparentOk = await setFeedFolderParent(drag.folderName, targetParent || null);
        if (!reparentOk) return;
      }
      const nextFolders = computeReorderedKeys(
        feedFolders(),
        drag.folderName,
        drop.targetFolder,
        drop.position
      );
      if (wasNonManual) {
        await setSidebarSortMode("manual");
        notify("已切换为手动排序");
      }
      await reorderFeedFolders(nextFolders);
      return;
    }

    if (drag.dragKind !== "sub") return;

    const targetMeta = { kind: drag.subKind, id: drag.id, title: drag.title };

    if (drop.action === "move-into-folder") {
      if (drag.currentGroup === drop.folderName) return;
      const destBucket = folderBucketKey(drop.folderName);
      const destKeys = getBucketKeys(destBucket);
      const srcKeys = getBucketKeys(drag.sourceBucket).filter((k) => k !== drag.subKey);
      const nextDestKeys = computeReorderedKeys(destKeys, drag.subKey, null, "after");

      if (wasNonManual) {
        await setSidebarSortMode("manual");
        notify("已切换为手动排序");
      }
      const nextOrders: Record<string, string[]> = { ...subscriptionOrder() };
      if (srcKeys.length === 0) delete nextOrders[drag.sourceBucket];
      else nextOrders[drag.sourceBucket] = srcKeys;
      nextOrders[destBucket] = nextDestKeys;

      const ok = await moveSubscriptionToFolder(targetMeta, drop.folderName, true);
      if (ok) {
        setFolderExpanded(drop.folderName, true);
        await saveSubscriptionOrderMap(nextOrders);
        notify(`已移入「${drop.folderName}」`);
      }
      return;
    }

    if (drop.action === "ungroup-sub") {
      if (!drag.currentGroup) return;
      const srcKeys = getBucketKeys(drag.sourceBucket).filter((k) => k !== drag.subKey);
      const nextOrders: Record<string, string[]> = { ...subscriptionOrder() };
      if (srcKeys.length === 0) delete nextOrders[drag.sourceBucket];
      else nextOrders[drag.sourceBucket] = srcKeys;

      const ok = await moveSubscriptionToFolder(targetMeta, "", true);
      if (ok) {
        await saveSubscriptionOrderMap(nextOrders);
        notify("已移出分组");
      }
      return;
    }

    if (drop.action === "insert-sub") {
      const destBucket = drop.bucket;
      const sameBucket = drag.sourceBucket === destBucket;
      if (wasNonManual) {
        await setSidebarSortMode("manual");
        notify("已切换为手动排序");
      }

      if (sameBucket) {
        const currentKeys = getBucketKeys(destBucket);
        const nextKeys = computeReorderedKeys(
          currentKeys,
          drag.subKey,
          drop.targetSubKey,
          drop.position
        );
        await saveSubscriptionOrderBucket(destBucket, nextKeys);
        return;
      }

      const srcKeys = getBucketKeys(drag.sourceBucket).filter((k) => k !== drag.subKey);
      const destKeys = getBucketKeys(destBucket);
      const nextDestKeys = computeReorderedKeys(
        destKeys,
        drag.subKey,
        drop.targetSubKey,
        drop.position
      );
      const nextOrders: Record<string, string[]> = { ...subscriptionOrder() };
      if (srcKeys.length === 0) delete nextOrders[drag.sourceBucket];
      else nextOrders[drag.sourceBucket] = srcKeys;
      nextOrders[destBucket] = nextDestKeys;

      const ok = await moveSubscriptionToFolder(targetMeta, drop.folderName, true);
      if (ok) {
        if (drop.folderName) setFolderExpanded(drop.folderName, true);
        await saveSubscriptionOrderMap(nextOrders);
        notify(drop.folderName ? `已移入「${drop.folderName}」` : "已移出分组");
      }
    }
  }

  function makeDragHandlers(getItem: () => SidebarDragItem) {
    let activeItem: SidebarDragItem | null = null;
    const pan = PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dy) > 5 || Math.abs(g.dx) > 5,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: (_e, g) => {
        activeItem = getItem();
        suppressPressUntil = Date.now() + 250;
        activeDrag.set(activeItem);
        dragCursor.set({ x: g.moveX, y: g.moveY });
        activeDrop.set(null);
        const snapshotDrag = activeItem;
        void measureDropTargets().then((targets) => {
          measuredTargets = targets;
          if (activeDrag() === snapshotDrag) {
            activeDrop.set(resolveSidebarDrop(snapshotDrag, dragCursor().y, targets));
          }
        });
      },
      onPanResponderMove: (_e, g) => {
        if (!activeItem) return;
        dragCursor.set({ x: g.moveX, y: g.moveY });
        if (measuredTargets.length > 0) {
          activeDrop.set(resolveSidebarDrop(activeItem, g.moveY, measuredTargets));
        }
      },
      onPanResponderRelease: () => {
        const drag = activeItem;
        const drop = activeDrop();
        activeItem = null;
        suppressPressUntil = Date.now() + 200;
        activeDrag.set(null);
        activeDrop.set(null);
        measuredTargets = [];
        if (drag && drop) {
          void commitDragDrop(drag, drop);
        }
      },
      onPanResponderTerminate: () => {
        activeItem = null;
        suppressPressUntil = Date.now() + 200;
        activeDrag.set(null);
        activeDrop.set(null);
        measuredTargets = [];
      },
    });
    return pan.panHandlers;
  }

  function useDropTarget(
    getId: () => string,
    getMeta: () => Omit<MeasuredDropTarget, "id" | "top" | "bottom">
  ) {
    let currentEl: ViewRef | null = null;
    let activeId = "";
    effect(() => {
      const id = getId();
      const meta = getMeta();
      activeId = id;
      if (currentEl) {
        dropRefs.set(id, { ref: currentEl, meta });
      }
      return () => {
        // 重排时新行能先于旧行注册。只释放当前行持有的引用。
        if (dropRefs.get(id)?.ref === currentEl) dropRefs.delete(id);
      };
    });
    return (el: ViewRef | null) => {
      if (activeId && dropRefs.get(activeId)?.ref === currentEl) dropRefs.delete(activeId);
      currentEl = el;
      if (el && activeId) dropRefs.set(activeId, { ref: el, meta: getMeta() });
    };
  }

  async function commitRenameFolder() {
    const oldName = renamingFolder();
    const nextName = renameFolderInput().trim();
    renamingFolder.set(null);
    renameFolderInput.set("");
    if (!oldName || !nextName || oldName === nextName) return;
    await renameFeedFolder(oldName, nextName);
  }

  function openAddMenu(pos: { x: number; y: number }) {
    const items: MenuItem[] = [
      {
        label: "添加订阅（RSS / 播客 / 动态）…",
        symbol: "plus.circle",
        onSelect: () => openDiscoverPage(),
      },
      {
        label: "导入 OPML / 订阅列表…",
        symbol: "square.and.arrow.down",
        onSelect: () => void importOpmlViaPicker(),
      },
      {
        label: "添加本地 / Obsidian 文件夹…",
        symbol: "folder.badge.plus",
        onSelect: () => showFolderDialog(),
      },
      {
        label: "导入本地音视频…",
        symbol: "doc.badge.plus",
        onSelect: () => void importLocalMediaViaPicker("managed"),
      },
      { type: "separator" },
      {
        label: "新建分组…",
        symbol: "folder",
        onSelect: () =>
          subscriptionActionState.set({ mode: "create-folder", nonce: Date.now() }),
      },
    ];
    void Menu.popup(items, pos);
  }

  function openMoreMenu(pos: { x: number; y: number }) {
    const cur = sortMode();
    const allExpanded =
      feedFolders().length > 0 && feedFolders().every((f) => isFolderExpanded(f));
    const items: (MenuItem | false)[] = [
      {
        label: "排序方式",
        symbol: "arrow.up.arrow.down",
        submenu: [
          {
            label: "手动排序（支持拖拽）",
            checked: cur === "manual",
            onSelect: () => void setSidebarSortMode("manual"),
          },
          {
            label: "未读数优先",
            checked: cur === "unread",
            onSelect: () => void setSidebarSortMode("unread"),
          },
          {
            label: "名称 A–Z",
            checked: cur === "name",
            onSelect: () => void setSidebarSortMode("name"),
          },
          {
            label: "最近更新",
            checked: cur === "recent",
            onSelect: () => void setSidebarSortMode("recent"),
          },
        ],
      },
      {
        label: "分组方式",
        symbol: "square.grid.2x2",
        submenu: [
          {
            label: "平铺显示",
            checked: subGrouping() === "flat",
            onSelect: () => void setSidebarSubGrouping("flat"),
          },
          {
            label: "按形态分组（音视频 / 文章 / 动态）",
            checked: subGrouping() === "kind",
            onSelect: () => void setSidebarSubGrouping("kind"),
          },
        ],
      },
      feedFolders().length > 0 && {
        label: allExpanded ? "折叠全部分组" : "展开全部分组",
        symbol: allExpanded ? "rectangle.compress.vertical" : "rectangle.expand.vertical",
        onSelect: () => expandOrCollapseAllFolders(!allExpanded),
      },
      { type: "separator" },
      {
        label: "管理订阅与分组…",
        symbol: "slider.horizontal.3",
        onSelect: () => openSubscriptionManager({ tab: "subscriptions", kind: "all" }),
      },
      {
        label: "导出 OPML…",
        symbol: "square.and.arrow.up",
        onSelect: () => void exportOpmlToFile(),
      },
    ];
    void Menu.popup(items, pos);
  }

  function openFolderContextMenu(folderName: string, pos: { x: number; y: number }) {
    const folders = feedFolders();
    const parents = folderParents();
    const parent = getFolderParent(folderName, parents);
    const hasChildren = hasChildFolders(folderName, folders, parents);
    const scopeNames = getFolderScopeNames(folderName, folders, parents);
    const readableIds = scopeNames.flatMap((n) =>
      buildFolderMembers(n)
        .filter((m) => m.kind !== "show")
        .map((m) => m.id)
    );
    const expanded = isFolderExpanded(folderName);
    const otherTopFolders = getTopLevelFolders(folders, parents).filter((f) => f !== folderName);

    const items: (MenuItem | false)[] = [
      readableIds.length > 0 && {
        label: "全部标为已读",
        symbol: "checkmark.circle",
        onSelect: () => void batchMarkSourcesRead(readableIds),
      },
      {
        label: expanded ? "折叠分组" : "展开分组",
        symbol: expanded ? "chevron.up" : "chevron.down",
        onSelect: () => toggleFolderExpanded(folderName),
      },
      !parent && {
        label: "新建子分组…",
        symbol: "folder.badge.plus",
        onSelect: () =>
          subscriptionActionState.set({
            mode: "create-folder",
            parentFolder: folderName,
            nonce: Date.now(),
          }),
      },
      Boolean(parent) && {
        label: "移出父分组",
        symbol: "folder.badge.minus",
        onSelect: () => void setFeedFolderParent(folderName, null),
      },
      !parent && !hasChildren && otherTopFolders.length > 0 && {
        label: "移入父分组",
        symbol: "folder",
        submenu: otherTopFolders.map((targetParent) => ({
          label: targetParent,
          onSelect: () => void setFeedFolderParent(folderName, targetParent),
        })),
      },
      {
        label: "批量整理此分组…",
        symbol: "slider.horizontal.3",
        onSelect: () =>
          openSubscriptionManager({ tab: "subscriptions", kind: "all", group: folderName }),
      },
      {
        label: "重命名…",
        symbol: "pencil",
        onSelect: () => {
          renamingFolder.set(folderName);
          renameFolderInput.set(folderName);
        },
      },
      { type: "separator" },
      {
        label: "从侧栏隐藏",
        symbol: "eye.slash",
        onSelect: () => void hideSidebarKey(makeFolderHiddenKey(folderName), folderName),
      },
      {
        label: hasChildren ? "删除分组（保留子分组与订阅）" : "删除分组（保留订阅）",
        symbol: "trash",
        destructive: true,
        onSelect: () => void deleteFeedFolder(folderName, false),
      },
    ];
    void Menu.popup(items, pos);
  }

  function openSubscriptionContextMenu(member: SidebarMember, pos: { x: number; y: number }) {
    const folders = feedFolders();
    const flatFolders = flattenFoldersHierarchical(folders, folderParents());
    let target: SubscriptionActionTarget;
    let curGroup = "";
    let openLinkUrl = "";

    if (member.kind === "qiaomu" && member.rawQiaomu) {
      const s = member.rawQiaomu;
      target = {
        kind: "qiaomu",
        id: s.id,
        title: s.name,
        originalName: s.originalName || s.name,
        groupName: s.groupName || "",
      };
      curGroup = (s.groupName || "").trim();
      openLinkUrl = (s.siteUrl || "").trim();
    } else if ((member.kind === "rss" || member.kind === "social") && member.rawFeed) {
      const f = member.rawFeed;
      target = {
        kind: member.kind,
        id: f.id,
        title: f.title,
        groupName: f.groupName || "",
      };
      curGroup = (f.groupName || "").trim();
      openLinkUrl = (f.siteUrl || f.url || "").trim();
    } else if (member.kind === "show" && member.rawShow) {
      const sh = member.rawShow;
      curGroup = (mediaShowGroups()[sh.id] || "").trim();
      target = { kind: "show", id: sh.id, title: sh.title, groupName: curGroup };
      openLinkUrl = (sh.link || sh.feedUrl || "").trim();
    } else if (member.kind === "obsidian" && member.rawObsidian) {
      const obs = member.rawObsidian;
      target = {
        kind: "obsidian",
        id: obs.id,
        title: obs.name,
        groupName: obs.groupName || "",
      };
      curGroup = (obs.groupName || "").trim();
    } else {
      return;
    }

    const isPinned = pinnedSet().has(member.subKey);
    const isVideoShow =
      member.rawShow?.kind === "youtube" ||
      member.rawShow?.kind === "bilibili" ||
      member.rawShow?.kind === "ted";

    const folderMenuItem: MenuItem =
      folders.length > 0 || Boolean(curGroup)
        ? {
            label: "移至分组",
            symbol: "folder",
            submenu: [
              ...flatFolders.map((item) => ({
                label: item.depth === 1 ? `  └ ${item.name}` : item.name,
                checked: curGroup === item.name,
                onSelect: () => void moveSubscriptionToFolder(target, item.name),
              })),
              ...(curGroup
                ? [
                    { type: "separator" as const },
                    {
                      label: "移出分组",
                      symbol: "folder.badge.minus",
                      onSelect: () => void moveSubscriptionToFolder(target, ""),
                    },
                  ]
                : []),
              ...(folders.length > 0 || curGroup ? [{ type: "separator" as const }] : []),
              {
                label: "新建分组并移入…",
                symbol: "folder.badge.plus",
                onSelect: () => subscriptionActionState.set({ mode: "new-folder", target }),
              },
            ],
          }
        : {
            label: "新建分组并移入…",
            symbol: "folder.badge.plus",
            onSelect: () => subscriptionActionState.set({ mode: "new-folder", target }),
          };

    const moreItems: (MenuItem | false)[] = [
      {
        label: "批量整理订阅…",
        symbol: "slider.horizontal.3",
        onSelect: () =>
          openSubscriptionManager({ tab: "subscriptions", kind: "all", group: curGroup }),
      },
      { type: "separator" },
      {
        label: "重命名…",
        symbol: "pencil",
        onSelect: () => {
          if (member.kind === "obsidian" && member.rawObsidian) {
            showFolderDialog(member.rawObsidian);
          } else {
            subscriptionActionState.set({ mode: "rename", target });
          }
        },
      },
      ...(member.kind === "social" && member.rawFeed
        ? [
            {
              label: mutedSocialSet().has(member.rawFeed.id)
                ? "恢复未读红点"
                : "静默（不计未读）",
              symbol: mutedSocialSet().has(member.rawFeed.id) ? "bell" : "bell.slash",
              onSelect: () => void toggleMuteSocialFeed(member.rawFeed!.id),
            },
          ]
        : []),
      ...(target.kind === "show" && member.rawShow?.kind === "youtube"
        ? [
            { type: "separator" as const },
            {
              label: "加载更早的历史视频",
              symbol: "clock.arrow.circlepath",
              onSelect: () => void loadMoreRemoteHistory(target.id, 50),
            },
            {
              label: "拉取全部历史视频…",
              symbol: "arrow.down.circle",
              onSelect: () => void startLoadAllShowHistory(target.id, target.title),
            },
          ]
        : []),
      ...(openLinkUrl
        ? [
            { type: "separator" as const },
            {
              label: "在浏览器打开主页",
              symbol: "safari",
              onSelect: () => void openUrl(openLinkUrl),
            },
            {
              label: "复制源链接",
              symbol: "link",
              onSelect: () =>
                void Clipboard.write({ text: openLinkUrl }).then(() => notify("已复制链接")),
            },
          ]
        : []),
    ];

    const items: (MenuItem | false)[] = [
      {
        label: "立即刷新",
        symbol: "arrow.clockwise",
        onSelect: () => void refreshSingleSource(target.kind, target.id, target.title),
      },
      target.kind === "show"
        ? {
            label: isVideoShow ? "全部标为已看" : "全部标为已听",
            symbol: "checkmark.circle",
            onSelect: () => void markShowAllWatched(target.id, target.title, isVideoShow),
          }
        : {
            label: "全部标为已读",
            symbol: "checkmark.circle",
            onSelect: () =>
              void markSourceAllRead(
                target.kind === "rss" ? "personal" : (target.kind as "qiaomu" | "social" | "obsidian"),
                target.id,
                target.title
              ),
          },
      {
        label: isPinned ? "取消置顶" : "星标置顶",
        symbol: isPinned ? "star.slash" : "star",
        onSelect: () => void toggleSidebarPin(member.subKey, member.title),
      },
      { type: "separator" },
      folderMenuItem,
      {
        label: "更多",
        symbol: "ellipsis.circle",
        submenu: moreItems,
      },
      { type: "separator" },
      {
        label: "从侧栏隐藏",
        symbol: "eye.slash",
        onSelect: () => void hideSidebarKey(member.subKey, member.title),
      },
      {
        label: "取消订阅",
        symbol: "trash",
        destructive: true,
        onSelect: () => {
          if (member.kind === "qiaomu") {
            void updateQiaomuSourceMeta(member.id, { subscribed: false });
          } else if (member.kind === "rss" || member.kind === "social") {
            requestSubscriptionRemoval({ kind: "feed", id: member.id, title: member.title });
          } else if (member.kind === "show") {
            requestSubscriptionRemoval({ kind: "show", id: member.id, title: member.title });
          } else if (member.kind === "obsidian" && member.rawObsidian) {
            showFolderDialog(member.rawObsidian, true);
          }
        },
      },
    ];
    void Menu.popup(items, pos);
  }

  function openQiaomuDividerMenu(divName: string, pos: { x: number; y: number }) {
    const pinKey = `${PIN_QIAOMU_DIV_PREFIX}${divName}`;
    const isPinned = pinnedSet().has(pinKey);
    void Menu.popup(
      [
        {
          label: isPinned ? "取消置顶" : "星标置顶",
          symbol: isPinned ? "star.slash" : "star",
          onSelect: () => void toggleSidebarPin(pinKey, divName),
        },
        { type: "separator" },
        {
          label: `立即刷新「${divName}」`,
          symbol: "arrow.clockwise",
          onSelect: () => {
            void sipApi
              .syncQiaomu({ divider: divName, limit: 80 })
              .then((res) => {
                if (res.sources.length > 0) qiaomuSources.set(res.sources);
                if (activeChannel().mode === "qiaomu") void loadCurrentStream(false);
                const added = typeof res.sync.added === "number" ? res.sync.added : res.sync.count;
                notify(
                  added > 0
                    ? `「${divName}」新增 ${added} 篇新内容`
                    : `「${divName}」已是最新，暂无新内容`
                );
              })
              .catch((err) => notify(`同步失败：${String(err)}`, "error"));
          },
        },
        {
          label: `管理「${divName}」精选源…`,
          symbol: "slider.horizontal.3",
          onSelect: () => openDiscoverPage("qiaomu", divName),
        },
      ],
      pos
    );
  }

  function openMemberChannel(m: SidebarMember) {
    if (m.kind === "qiaomu") {
      void selectChannel({ mode: "qiaomu", sourceId: m.id, label: m.title });
    } else if (m.kind === "rss") {
      void selectChannel({ mode: "personal", feedId: m.id, label: m.title });
    } else if (m.kind === "social") {
      void selectChannel({ mode: "social", feedId: m.id, label: m.title });
    } else if (m.kind === "show") {
      void selectChannel({ mode: "media", showId: m.id, label: m.title });
    } else {
      void selectChannel({ mode: "obsidian", sourceId: m.id, label: m.title });
    }
  }

  function isMemberActive(m: SidebarMember): boolean {
    const ch = activeChannel();
    if (m.kind === "qiaomu") return ch.mode === "qiaomu" && ch.sourceId === m.id;
    if (m.kind === "rss") return ch.mode === "personal" && ch.feedId === m.id;
    if (m.kind === "social") return ch.mode === "social" && ch.feedId === m.id;
    if (m.kind === "show") return ch.mode === "media" && ch.showId === m.id;
    return ch.mode === "obsidian" && ch.sourceId === m.id;
  }

  function memberKubaiIcon(m: SidebarMember): KubaiIconName {
    if (m.kind === "qiaomu" && m.rawQiaomu) return dividerKubaiIcon(m.rawQiaomu.divider);
    if (m.kind === "rss") return "rss";
    if (m.kind === "social") return "message-circle";
    if (m.kind === "show") {
      return m.rawShow?.kind === "youtube" ||
        m.rawShow?.kind === "bilibili" ||
        m.rawShow?.kind === "ted"
        ? "tv"
        : "headphones";
    }
    return "folder-check";
  }

  function memberAvatar(m: SidebarMember): string | null {
    if (m.kind === "qiaomu") {
      return resolveSiteFaviconUrl(m.rawQiaomu?.siteUrl);
    }
    let raw: string | null = null;
    if (m.kind === "rss" || m.kind === "social") {
      raw = m.rawFeed?.avatarUrl ?? null;
      if (!raw) {
        return resolveSiteFaviconUrl(
          m.rawFeed?.siteUrl,
          m.kind === "rss" ? m.rawFeed?.url : null
        );
      }
    } else if (m.kind === "show") {
      raw = m.rawShow?.cover ?? null;
    }
    return raw ? resolveSocialMediaUrl(raw, "image") : null;
  }

  function SubMemberRow(p: {
    member: SidebarMember;
    bucket: string;
    currentGroup: string;
    paddingLeft: number;
    draggable?: boolean;
    pinned?: boolean;
    testID?: string;
  }) {
    const m = () => p.member;
    const isDragged = () => {
      const d = activeDrag();
      return d?.dragKind === "sub" && d.subKey === m().subKey;
    };
    const dropPos = () => {
      const drop = activeDrop();
      if (
        drop?.action === "insert-sub" &&
        drop.bucket === p.bucket &&
        drop.targetSubKey === m().subKey
      ) {
        return drop.position;
      }
      return null;
    };
    const rowRef: (el: ViewRef | null) => void =
      p.draggable !== false
        ? useDropTarget(
            () => `sub:${p.bucket}:${m().subKey}`,
            () => ({
              targetKind: "sub",
              bucket: p.bucket,
              folderName: p.currentGroup,
              subKey: m().subKey,
              subKind: m().kind,
            })
          )
        : () => {};
    const dragHandlers =
      p.draggable !== false
        ? makeDragHandlers(() => ({
            dragKind: "sub",
            subKey: m().subKey,
            subKind: m().kind,
            id: m().id,
            title: m().title,
            sourceBucket: p.bucket,
            currentGroup: p.currentGroup,
            label: m().title,
          }))
        : {};

    const isClipArrival = () =>
      m().kind === "obsidian" && clipArrival()?.sourceId === m().id;
    const isClipPulseOn = () => isClipArrival() && Boolean(clipArrival()?.pulse);
    const rowHovered = signal(false);

    return (
      <View class="relative">
        <If when={dropPos() === "before"}>
          <DropLine />
        </If>
        <View
          testID={p.testID ?? `sidebar-member-${m().subKey}`}
          accessibilityLabel={m().title}
          accessibilityState={{ selected: isMemberActive(m()) }}
          ref={rowRef}
          {...dragHandlers}
          onMouseEnter={() => rowHovered.set(true)}
          onMouseLeave={() => rowHovered.set(false)}
          onPress={() => {
            if (Date.now() < suppressPressUntil) return;
            if (isClipArrival()) clipArrival.set(null);
            openMemberChannel(m());
          }}
          onContextMenu={(e) => openSubscriptionContextMenu(m(), e.pagePosition)}
          role="button"
          style={{
            minHeight: 28,
            paddingLeft: p.paddingLeft,
            cursor: "pointer",
            opacity: isDragged() ? 0.32 : 1,
            backgroundColor: isClipArrival()
              ? isClipPulseOn()
                ? "rgba(217, 119, 6, 0.16)"
                : "rgba(217, 119, 6, 0.06)"
              : undefined,
            borderColor: isClipArrival()
              ? isClipPulseOn()
                ? "rgba(217, 119, 6, 0.55)"
                : "rgba(217, 119, 6, 0.22)"
              : undefined,
          }}
          class={
            isMemberActive(m())
              ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-sip-dot/[0.065] dark:bg-sip-dot/[0.13] border border-transparent pr-2 py-[2.5px]"
              : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2 py-[2.5px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
          }
        >
          <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
            <If
              when={m().kind === "qiaomu" || m().kind === "rss" || m().kind === "social" || m().kind === "show"}
              else={
                <View style={{ flexShrink: 0, width: 15, height: 15 }} class="items-center justify-center">
                  <KubaiIcon
                    name={memberKubaiIcon(m())}
                    size={14}
                    active={() => isMemberActive(m()) || isClipArrival()}
                    hovered={rowHovered}
                  />
                </View>
              }
            >
              <SubscriptionMark id={m().id} title={m().title} cover={memberAvatar(m())} size={16} />
            </If>
            <Text
              class={
                isMemberActive(m()) || isClipArrival()
                  ? "line-clamp-1 text-[12.5px] leading-[18px] font-medium text-foreground flex-1 min-w-0"
                  : "line-clamp-1 text-[12.5px] leading-[18px] font-normal text-muted-foreground flex-1 min-w-0"
              }
            >
              {m().title}
            </Text>
          </View>
          <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
            <If when={isClipArrival()}>
              <View
                class="rounded-full px-1.5 py-[0.5px]"
                style={{
                  backgroundColor: SIP_ACCENT.mark,
                  opacity: isClipPulseOn() ? 1 : 0.72,
                }}
              >
                <Text class="text-[9.5px] font-semibold text-white">+1</Text>
              </View>
            </If>
            <If when={!isClipArrival() && m().unread > 0}>
              <Text class="text-[11px] tabular-nums text-muted-foreground px-0.5">
                {String(m().unread)}
              </Text>
            </If>
            <If when={p.pinned}>
              <Ico icon={Star} size={10} class={SIP_ACCENT.text} />
            </If>
          </View>
        </View>
        <If when={dropPos() === "after"}>
          <DropLine bottom />
        </If>
      </View>
    );
  }

  function DropLine(p: { bottom?: boolean }) {
    return (
      <View
        class="flex-row items-center"
        style={{
          pointerEvents: "none",
          position: "absolute",
          left: 8,
          right: 6,
          top: p.bottom ? undefined : -1,
          bottom: p.bottom ? -1 : undefined,
          height: 2,
          zIndex: 30,
        }}
      >
        <View
          style={{
            width: 5,
            height: 5,
            borderRadius: 99,
            backgroundColor: SIP_ACCENT.mark,
          }}
        />
        <View class="flex-1" style={{ height: 1.5, backgroundColor: SIP_ACCENT.mark }} />
      </View>
    );
  }

  const dragGhostText = computed(() => {
    const d = activeDrag();
    if (!d) return "";
    const drop = activeDrop();
    if (drop?.action === "nest-folder") return `${d.label} → 放入「${drop.parentFolder}」下`;
    if (drop?.action === "move-into-folder") return `${d.label} → 移入「${drop.folderName}」`;
    if (drop?.action === "ungroup-sub") return `${d.label} → 移出分组`;
    if (
      drop?.action === "insert-sub" &&
      drop.folderName &&
      d.dragKind === "sub" &&
      d.currentGroup !== drop.folderName
    ) {
      return `${d.label} → 移入「${drop.folderName}」`;
    }
    return d.label;
  });

  function HnQuickRow(p: { pinned?: boolean; testID?: string }) {
    return (
      <View
        testID={p.testID}
        role="button"
        style={{ minHeight: 28, paddingLeft: 10, cursor: "pointer" }}
        onPress={() =>
          void selectChannel({
            mode: "social",
            platform: "hn",
            label: "Hacker News 速读",
          })
        }
        onContextMenu={(e) => {
          const isPinned = pinnedSet().has(PIN_HN_KEY);
          void Menu.popup(
            [
              {
                label: isPinned ? "取消置顶" : "星标置顶",
                symbol: isPinned ? "star.slash" : "star",
                onSelect: () => void toggleSidebarPin(PIN_HN_KEY, "Hacker News 速读"),
              },
              { type: "separator" },
              {
                label: "从侧栏隐藏",
                symbol: "eye.slash",
                onSelect: () => void hideSidebarModule("hn"),
              },
              {
                label: "编辑侧栏…",
                symbol: "sidebar.left",
                onSelect: enterSidebarEditMode,
              },
            ],
            e.pagePosition
          );
        }}
        class={
          isHnChannelActive()
            ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-sip-dot/[0.065] dark:bg-sip-dot/[0.13] border border-transparent pr-2 py-[2.5px]"
            : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2 py-[2.5px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
        }
      >
        <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
          <PlatformIcon platform="hn" size={14} variant="badge" />
          <Text
            class={
              isHnChannelActive()
                ? "line-clamp-1 text-[12.5px] leading-[18px] font-medium text-foreground flex-1 min-w-0"
                : "line-clamp-1 text-[12.5px] leading-[18px] text-muted-foreground flex-1 min-w-0"
            }
          >
            Hacker News 速读
          </Text>
        </View>
        <If when={p.pinned}>
          <Ico icon={Star} size={10} class={SIP_ACCENT.text} />
        </If>
      </View>
    );
  }

  return (
    <View
      testID="sidebar-subscriptions-drop"
      onFileDragEnter={() => opmlDragOver.set(true)}
      onFileDragLeave={() => opmlDragOver.set(false)}
      onFileDrop={(e) => {
        opmlDragOver.set(false);
        void importOpmlFromDrop(e);
      }}
      class={
        opmlDragOver()
          ? "gap-0.5 rounded-lg border border-sip-dot/30 bg-sip-dot/[0.08]"
          : "gap-0.5 rounded-lg border border-transparent"
      }
    >
      {/* Minimal 2-Action Section Header: + (Add) & ··· (More: Sort / Manage / Folders / Local) */}
      <View class="flex-row items-center justify-between px-2 pb-1">
        <View class="flex-row items-center gap-1.5 min-w-0">
          <Text class="text-[11px] font-semibold tracking-wider text-muted-foreground">{t("nav.subscriptions")}</Text>
          <If when={!sidebarEditMode() && sortMode() !== "manual"}>
            <View
              onPress={(e) => openMoreMenu(e.pagePosition)}
              role="button"
              style={{ cursor: "pointer" }}
              class="rounded px-1.5 py-[1px] bg-black/[0.05] dark:bg-white/[0.08] hover:bg-accent active:opacity-75"
            >
              <Text class="text-[9.5px] font-medium text-muted-foreground">
                {SORT_LABELS[sortMode()]}
              </Text>
            </View>
          </If>
        </View>
        <If when={!sidebarEditMode()}>
          <View class="flex-row items-center gap-0.5">
            <View
              testID="sidebar-add-btn"
              accessibilityLabel={t("nav.addSubscription")}
              tooltip={<SipTooltip label={() => t("nav.addSubscription")} />}
              onPress={(e) => openAddMenu(e.pagePosition)}
              onContextMenu={(e) => openAddMenu(e.pagePosition)}
              role="button"
              style={{ cursor: "pointer" }}
              class="w-5 h-5 items-center justify-center rounded hover:bg-accent active:opacity-75"
            >
              <Ico icon={Plus} size={12} class="text-muted-foreground" />
            </View>
            <View
              testID="sidebar-more-btn"
              accessibilityLabel={t("nav.sortAndManage")}
              tooltip={<SipTooltip label={() => t("nav.sortAndManage")} />}
              onPress={(e) => openMoreMenu(e.pagePosition)}
              role="button"
              style={{ cursor: "pointer" }}
              class="w-5 h-5 items-center justify-center rounded hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={Ellipsis}
                size={12.5}
                class={sortMode() !== "manual" ? SIP_ACCENT.text : "text-muted-foreground"}
              />
            </View>
          </View>
        </If>
      </View>

      {/* In-place Edit Checklist for Subscriptions (Built-ins + Quick Modality Toggles + Folders + Individual Feeds) */}
      <If when={sidebarEditMode()}>
        <View class="gap-0.5 pb-1">
          <SidebarEditCheckRow
            testID="sidebar-edit-qiaomu-collection"
            label="乔木精选"
            kubai="globe"
            checked={() => isSidebarModuleVisible(sipSettings(), "qiaomuCollection")}
            onToggle={() =>
              void updateSipTypography({
                showQiaomuCollection: !isSidebarModuleVisible(
                  sipSettings(),
                  "qiaomuCollection"
                ),
              })
            }
          />
          <SidebarEditCheckRow
            testID="sidebar-edit-hn"
            label="Hacker News"
            leading={() => <PlatformIcon platform="hn" size={14} variant="badge" />}
            checked={() => isSidebarModuleVisible(sipSettings(), "hn")}
            onToggle={() =>
              void updateSipTypography({
                showHn: !isSidebarModuleVisible(sipSettings(), "hn"),
              })
            }
          />
          <SidebarEditCheckRow
            testID="sidebar-edit-social"
            label="社交动态"
            kubai="message-circle"
            checked={() => isSidebarModuleVisible(sipSettings(), "social")}
            onToggle={() =>
              void updateSipTypography({
                showSocial: !isSidebarModuleVisible(sipSettings(), "social"),
              })
            }
          />

          <If when={editModalityBuckets().length > 0}>
            <View class="flex-row flex-wrap items-center gap-1 px-2 pt-1.5 pb-1">
              <Each of={editModalityBuckets()}>
                {(bucket) => {
                  const allVisible = () =>
                    bucket().keys.every((k) => !isSidebarKeyHidden(sipSettings(), k));
                  return (
                    <View
                      testID={`sidebar-edit-kind-${bucket().id}`}
                      role="button"
                      onPress={() =>
                        void setSidebarHiddenKeysBatch(bucket().keys, allVisible())
                      }
                      style={{ cursor: "pointer" }}
                      class={
                        allVisible()
                          ? "rounded-md border border-border bg-card px-2 py-0.5 hover:bg-accent active:opacity-75"
                          : "rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 hover:bg-accent active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          allVisible()
                            ? "text-[10.5px] font-medium text-foreground"
                            : "text-[10.5px] text-muted-foreground"
                        }
                      >
                        {`${allVisible() ? "✓ " : ""}${bucket().label}`}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          <If when={editHierarchicalFolders().length > 0}>
            <View class="gap-0.5 pt-1">
              <Each of={editHierarchicalFolders()}>
                {(entry, idx) => (
                  <SidebarEditCheckRow
                    testID={`sidebar-edit-folder-${idx()}`}
                    label={entry().name}
                    kubai="folder"
                    indent={entry().depth}
                    checked={() =>
                      !isSidebarKeyHidden(sipSettings(), makeFolderHiddenKey(entry().name))
                    }
                    onToggle={() =>
                      void toggleSidebarHiddenKey(makeFolderHiddenKey(entry().name))
                    }
                  />
                )}
              </Each>
            </View>
          </If>

          <If when={allFlatMembers().length > 0}>
            <View class="gap-0.5 pt-1">
              <List
                viewport="parent"
                each={allFlatMembers()}
                keyExtractor={(m) => m.subKey}
                estimatedItemSize={30}
                contentClass="gap-0.5"
              >
                {(m) => (
                  <SidebarEditCheckRow
                    testID={`sidebar-edit-sub-${m().id}`}
                    label={m().title}
                    kubai={memberKubaiIcon(m())}
                    checked={() => !isSidebarKeyHidden(sipSettings(), m().subKey)}
                    hint={() => (m().unread > 0 ? String(m().unread) : "")}
                    onToggle={() => void toggleSidebarHiddenKey(m().subKey)}
                  />
                )}
              </List>
            </View>
          </If>
        </View>
      </If>

      {/* Pinned Level-1 Items (Any source, Qiaomu curated column, or HN) */}
      <If when={!sidebarEditMode() && resolvedPinnedItems().length > 0}>
        <View class="gap-[1px] pt-0.5">
          <Each of={resolvedPinnedItems()}>
            {(item) => {
              const cur = item();
              if (cur.type === "hn") {
                return <HnQuickRow pinned testID="sidebar-pinned-hn" />;
              }
              if (cur.type === "qiaomu-div") {
                const pinnedDivHovered = signal(false);
                const isDivActive = () => {
                  const ch = activeChannel();
                  return ch.mode === "qiaomu" && ch.divider === cur.divider && !ch.sourceId;
                };
                return (
                  <View
                    testID={`sidebar-pinned-div-${cur.divider}`}
                    onMouseEnter={() => pinnedDivHovered.set(true)}
                    onMouseLeave={() => pinnedDivHovered.set(false)}
                    onPress={() =>
                      void selectChannel({
                        mode: "qiaomu",
                        divider: cur.divider,
                        label: cur.divider,
                      })
                    }
                    onContextMenu={(e) => openQiaomuDividerMenu(cur.divider, e.pagePosition)}
                    role="button"
                    style={{ minHeight: 28, paddingLeft: 10, cursor: "pointer" }}
                    class={
                      isDivActive()
                        ? "flex-row items-center justify-between gap-1.5 rounded-lg bg-sip-dot/[0.065] dark:bg-sip-dot/[0.13] border border-transparent pr-2 py-[2.5px]"
                        : "flex-row items-center justify-between gap-1.5 rounded-lg border border-transparent pr-2 py-[2.5px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] active:bg-black/[0.08] dark:active:bg-white/[0.12]"
                    }
                  >
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                      <View style={{ flexShrink: 0, width: 15, height: 15 }} class="items-center justify-center">
                        <KubaiIcon
                          name={dividerKubaiIcon(cur.divider)}
                          size={14}
                          active={isDivActive}
                          hovered={pinnedDivHovered}
                        />
                      </View>
                      <Text
                        class={
                          isDivActive()
                            ? "line-clamp-1 text-[12.5px] leading-[18px] font-medium text-foreground flex-1 min-w-0"
                            : "line-clamp-1 text-[12.5px] leading-[18px] text-muted-foreground flex-1 min-w-0"
                        }
                      >
                        {cur.divider}
                      </Text>
                    </View>
                    <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
                      <If when={cur.count > 0}>
                        <Text class="text-[10.5px] text-muted-foreground/75 px-0.5">
                          {String(cur.count)}
                        </Text>
                      </If>
                      <Ico icon={Star} size={10} class={SIP_ACCENT.text} />
                    </View>
                  </View>
                );
              }
              return (
                <SubMemberRow
                  testID={`sidebar-pinned-${cur.member.id}`}
                  member={cur.member}
                  bucket={cur.currentGroup ? folderBucketKey(cur.currentGroup) : FLAT_BUCKET}
                  currentGroup={cur.currentGroup}
                  paddingLeft={10}
                  draggable={false}
                  pinned
                />
              );
            }}
          </Each>
        </View>
      </If>

      {/* Optional Custom Folders (Max 2 levels; collapsed by default) */}
      <If when={!sidebarEditMode() && orderedTopFolders().length > 0}>
        <View class="gap-0.5 pt-1">
          <Each of={orderedTopFolders()}>
            {(topFolder, topIndex) => {
              function FolderNode(p: { name: () => string; depth: 0 | 1; testID: string; toggleTestID: string }) {
                const members = computed(() => buildFolderMembers(p.name()));
                const childFolders = computed(() =>
                  p.depth === 0 ? orderedChildFolders(p.name()) : []
                );
                const folderUnread = computed(() => folderStatsMap().get(p.name())?.unread ?? 0);
                const expanded = () => isFolderExpanded(p.name());
                const folderHovered = signal(false);
                const isFolderActive = () => {
                  const ch = activeChannel();
                  return ch.mode === "personal" && ch.groupName === p.name();
                };
                const isDraggedFolder = () => {
                  const d = activeDrag();
                  return d?.dragKind === "folder" && d.folderName === p.name();
                };
                const folderReorderPos = () => {
                  const drop = activeDrop();
                  if (drop?.action === "reorder-folder" && drop.targetFolder === p.name()) {
                    return drop.position;
                  }
                  return null;
                };
                const isDropReceiver = () => {
                  const drop = activeDrop();
                  return (
                    (drop?.action === "move-into-folder" && drop.folderName === p.name()) ||
                    (drop?.action === "nest-folder" && drop.parentFolder === p.name())
                  );
                };
                const folderDragHandlers = makeDragHandlers(() => ({
                  dragKind: "folder",
                  folderName: p.name(),
                  parentFolder: getFolderParent(p.name(), folderParents()) || undefined,
                  hasChildren:
                    p.depth === 0 &&
                    folderTree().children.has(p.name().trim()),
                  label: p.name(),
                }));
                const folderRef = useDropTarget(
                  () => `folder:${p.name()}`,
                  () => ({
                    targetKind: "folder",
                    folderName: p.name(),
                    parentFolder: getFolderParent(p.name(), folderParents()) || undefined,
                    hasChildren:
                      p.depth === 0 &&
                      folderTree().children.has(p.name().trim()),
                    bucket: folderBucketKey(p.name()),
                  })
                );
                const rowPadLeft = p.depth === 1 ? 20 : 6;
                const memberPadLeft = p.depth === 1 ? 38 : 24;

                return (
                  <View class="gap-0.5 relative">
                    <If when={folderReorderPos() === "before"}>
                      <DropLine />
                    </If>
                    <If
                      when={renamingFolder() === p.name()}
                      else={
                        <View
                          testID={p.testID}
                          ref={folderRef}
                          {...folderDragHandlers}
                          onMouseEnter={() => folderHovered.set(true)}
                          onMouseLeave={() => folderHovered.set(false)}
                          onContextMenu={(e) => openFolderContextMenu(p.name(), e.pagePosition)}
                          style={{
                            minHeight: 27,
                            paddingLeft: rowPadLeft,
                            cursor: "pointer",
                            opacity: isDraggedFolder() ? 0.32 : 1,
                          }}
                          class={
                            isDropReceiver()
                              ? "flex-row items-center justify-between gap-1 rounded-lg bg-sip-dot/[0.06] border border-sip-dot/25 pr-2 py-[3px]"
                              : isFolderActive()
                                ? "flex-row items-center justify-between gap-1 rounded-lg bg-sip-dot/[0.065] dark:bg-sip-dot/[0.13] border border-transparent pr-2 py-[3px]"
                                : "flex-row items-center justify-between gap-1 rounded-lg border border-transparent pr-2 py-[3px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                          }
                        >
                          <View class="flex-row items-center gap-1 flex-1 min-w-0">
                            <View
                              testID={p.toggleTestID}
                              accessibilityLabel={p.name()}
                              accessibilityState={{ expanded: expanded() }}
                              onPress={() => {
                                if (Date.now() < suppressPressUntil) return;
                                toggleFolderExpanded(p.name());
                              }}
                              role="button"
                              style={{ cursor: "pointer", flexShrink: 0 }}
                              class="w-4 h-4 items-center justify-center rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                            >
                              <Ico
                                icon={expanded() ? ChevronDown : ChevronRight}
                                size={10}
                                class="text-muted-foreground/80"
                              />
                            </View>
                            <View
                              onPress={() => {
                                if (Date.now() < suppressPressUntil) return;
                                void selectChannel({
                                  mode: "personal",
                                  groupName: p.name(),
                                  label: p.name(),
                                });
                              }}
                              role="button"
                              class="flex-row items-center gap-1.5 flex-1 min-w-0"
                            >
                              <View style={{ flexShrink: 0, width: 15, height: 15 }} class="items-center justify-center">
                                <KubaiIcon
                                  name={() => (expanded() ? "folder-open" : "folder")}
                                  size={p.depth === 1 ? 13 : 14}
                                  active={isFolderActive}
                                  hovered={folderHovered}
                                />
                              </View>
                              <Text
                                class={
                                  isFolderActive()
                                    ? "line-clamp-1 text-[12.5px] leading-[18px] font-semibold text-foreground flex-1 min-w-0"
                                    : p.depth === 1
                                      ? "line-clamp-1 text-[12px] leading-[18px] font-medium text-foreground/80 flex-1 min-w-0"
                                      : "line-clamp-1 text-[12.5px] leading-[18px] font-medium text-foreground/85 flex-1 min-w-0"
                                }
                              >
                                {p.name()}
                              </Text>
                            </View>
                          </View>
                          <If when={folderUnread() > 0}>
                            <View
                              class="rounded-full bg-black/[0.055] dark:bg-white/[0.09] px-1.5 py-[0.5px]"
                              style={{ flexShrink: 0 }}
                            >
                              <Text class="text-[10px] font-semibold text-foreground/75">
                                {String(folderUnread())}
                              </Text>
                            </View>
                          </If>
                        </View>
                      }
                    >
                      <View
                        class="mx-1.5 my-0.5 flex-row items-center gap-1 rounded-lg border border-sip-dot/30 bg-card px-2 py-1"
                        style={p.depth === 1 ? { marginLeft: 20 } : undefined}
                      >
                        <Input
                          value={renameFolderInput()}
                          autoFocus
                          onChange={(e) => renameFolderInput.set(e.value)}
                          onSubmit={() => void commitRenameFolder()}
                          onBlur={() => void commitRenameFolder()}
                          class="flex-1 text-[12px] text-foreground"
                        />
                      </View>
                    </If>

                    <If when={folderReorderPos() === "after"}>
                      <DropLine bottom />
                    </If>

                    <If when={expanded()}>
                      <View class="gap-[1px] pb-1">
                        <If when={childFolders().length > 0}>
                          <Each of={childFolders()}>
                            {(childName, childIdx) => (
                              <FolderNode
                                name={childName}
                                depth={1}
                                testID={`sidebar-folder-${topIndex()}-child-${childIdx()}`}
                                toggleTestID={`sidebar-folder-toggle-${topIndex()}-child-${childIdx()}`}
                              />
                            )}
                          </Each>
                        </If>
                        <If when={members().length > 0}>
                          <List
                            viewport="parent"
                            each={members()}
                            keyExtractor={(m) => m.subKey}
                            estimatedItemSize={28}
                            contentClass="gap-[1px]"
                          >
                            {(m) => (
                              <SubMemberRow
                                member={m()}
                                bucket={folderBucketKey(p.name())}
                                currentGroup={p.name()}
                                paddingLeft={memberPadLeft}
                              />
                            )}
                          </List>
                        </If>
                        <If when={childFolders().length === 0 && members().length === 0}>
                          <Text
                            class="py-1 text-[11px] text-muted-foreground/65"
                            style={{ paddingLeft: memberPadLeft }}
                          >
                            拖拽或右键任意订阅移入
                          </Text>
                        </If>
                      </View>
                    </If>
                  </View>
                );
              }

              return (
                <FolderNode
                  name={topFolder}
                  depth={0}
                  testID={`sidebar-folder-${topIndex()}`}
                  toggleTestID={`sidebar-folder-toggle-${topIndex()}`}
                />
              );
            }}
          </Each>
        </View>
      </If>

      {/* Built-in Curated Collection: 乔木精选 (Collapsed by default; right-click any column to pin to Level 1) */}
      <If when={!sidebarEditMode() && isSidebarModuleVisible(sipSettings(), "qiaomuCollection")}>
        {(() => {
          const qiaomuHeaderHovered = signal(false);
          return (
        <View class="pt-1 gap-[1px]">
          <View
            testID="sidebar-qiaomu-collection"
            onMouseEnter={() => qiaomuHeaderHovered.set(true)}
            onMouseLeave={() => qiaomuHeaderHovered.set(false)}
            onPress={() => qiaomuCollectionOpen.update((v) => !v)}
            onContextMenu={(e) =>
              void Menu.popup(
                [
                  {
                    label: "浏览「乔木精选」全部内容",
                    symbol: "globe",
                    onSelect: () => void selectChannel({ mode: "qiaomu", label: "乔木精选" }),
                  },
                  {
                    label: "批量管理「乔木精选」订阅…",
                    symbol: "slider.horizontal.3",
                    onSelect: () => openSubscriptionManager({ tab: "subscriptions", kind: "qiaomu" }),
                  },
                  { type: "separator" },
                  {
                    label: "从侧栏隐藏",
                    symbol: "eye.slash",
                    onSelect: () => void hideSidebarModule("qiaomuCollection"),
                  },
                  {
                    label: "编辑侧栏…",
                    symbol: "sidebar.left",
                    onSelect: enterSidebarEditMode,
                  },
                ],
                e.pagePosition
              )
            }
          role="button"
          style={{ minHeight: 27, paddingLeft: 6, cursor: "pointer" }}
          class="flex-row items-center justify-between gap-1 rounded-lg pr-2 py-[3px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
        >
          <View class="flex-row items-center gap-1.5 min-w-0">
            <View class="w-4 h-4 items-center justify-center">
              <Ico
                icon={qiaomuCollectionOpen() ? ChevronDown : ChevronRight}
                size={10}
                class="text-muted-foreground/80"
              />
            </View>
            <View style={{ flexShrink: 0, width: 15, height: 15 }} class="items-center justify-center">
              <KubaiIcon
                name="globe"
                size={14}
                active={() => {
                  const ch = activeChannel();
                  return ch.mode === "qiaomu" && !ch.divider && !ch.sourceId;
                }}
                hovered={qiaomuHeaderHovered}
              />
            </View>
            <Text class="text-[12.5px] leading-[18px] font-medium text-muted-foreground">
              乔木精选
            </Text>
          </View>
          <If when={qiaomuTotalUnread() > 0}>
            <Text class="text-[10.5px] text-muted-foreground/65">
              {String(qiaomuTotalUnread())}
            </Text>
          </If>
        </View>

        <If when={qiaomuCollectionOpen()}>
          <View class="gap-[1px] pb-0.5">
            <Each of={QIAOMU_DIVIDERS}>
              {(div) => {
                const isExpanded = () => expandedDivider() === div();
                const divHovered = signal(false);
                const subMembers = computed(() => orderedQiaomuByDivider(div()));
                const totalCatalogCount = computed(
                  () => qiaomuSources().filter((s) => s.divider === div()).length
                );
                const isDivActive = () => {
                  const ch = activeChannel();
                  return ch.mode === "qiaomu" && ch.divider === div() && !ch.sourceId;
                };
                const isDivPinned = () => pinnedSet().has(`${PIN_QIAOMU_DIV_PREFIX}${div()}`);
                return (
                  <View class="gap-[1px]">
                    <View
                      onMouseEnter={() => divHovered.set(true)}
                      onMouseLeave={() => divHovered.set(false)}
                      onContextMenu={(e) => openQiaomuDividerMenu(div(), e.pagePosition)}
                      style={{ minHeight: 25.5, paddingLeft: 16, cursor: "pointer" }}
                      class={
                        isDivActive()
                          ? "flex-row items-center justify-between gap-1 rounded-lg bg-sip-dot/[0.065] dark:bg-sip-dot/[0.13] border border-transparent pr-2 py-[2.5px]"
                          : "flex-row items-center justify-between gap-1 rounded-lg border border-transparent pr-2 py-[2.5px] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                      }
                    >
                      <View class="flex-row items-center gap-1 flex-1 min-w-0">
                        <If
                          when={subMembers().length > 0}
                          else={<View class="w-4 h-4" style={{ flexShrink: 0 }} />}
                        >
                          <View
                            onPress={() => expandedDivider.set(isExpanded() ? null : div())}
                            role="button"
                            style={{ cursor: "pointer", flexShrink: 0 }}
                            class="w-4 h-4 items-center justify-center rounded hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
                          >
                            <Ico
                              icon={isExpanded() ? ChevronDown : ChevronRight}
                              size={10}
                              class="text-muted-foreground/80"
                            />
                          </View>
                        </If>
                        <View
                          testID={`sidebar-qiaomu-div-${div()}`}
                          onPress={() =>
                            void selectChannel({ mode: "qiaomu", divider: div(), label: div() })
                          }
                          role="button"
                          class="flex-row items-center gap-1.5 flex-1 min-w-0"
                        >
                          <View style={{ flexShrink: 0, width: 14, height: 14 }} class="items-center justify-center">
                            <KubaiIcon
                              name={dividerKubaiIcon(div())}
                              size={13.5}
                              active={isDivActive}
                              hovered={divHovered}
                            />
                          </View>
                          <Text
                            class={
                              isDivActive()
                                ? "line-clamp-1 text-[12.5px] leading-[18px] font-medium text-foreground flex-1 min-w-0"
                                : "line-clamp-1 text-[12.5px] leading-[18px] text-muted-foreground flex-1 min-w-0"
                            }
                          >
                            {div()}
                          </Text>
                        </View>
                      </View>
                      <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
                        <If when={qiaomuDividerUnread(div()) > 0}>
                          <Text class="text-[10.5px] text-muted-foreground/75">
                            {String(qiaomuDividerUnread(div()))}
                          </Text>
                        </If>
                        <If when={isDivPinned()}>
                          <Ico icon={Star} size={9.5} class={SIP_ACCENT.text} />
                        </If>
                      </View>
                    </View>
                    <If when={isExpanded()}>
                      <View class="gap-[1px]">
                        <List
                          viewport="parent"
                          each={subMembers()}
                          keyExtractor={(m) => m.subKey}
                          estimatedItemSize={28}
                          contentClass="gap-[1px]"
                        >
                          {(m) => (
                            <SubMemberRow
                              member={m()}
                              bucket={`${branchBucketKey("qiaomu")}:${div()}`}
                              currentGroup={m().rawQiaomu?.groupName?.trim() || ""}
                              paddingLeft={34}
                            />
                          )}
                        </List>
                        <If when={totalCatalogCount() > subMembers().length}>
                          <View
                            onPress={() => openDiscoverPage("qiaomu", div())}
                            role="button"
                            style={{ cursor: "pointer", paddingLeft: 34 }}
                            class="pr-2 py-1 rounded-lg hover:bg-accent"
                          >
                            <Text class="text-[11px] text-muted-foreground">
                              + 更多（目录共 {totalCatalogCount()} 个）
                            </Text>
                          </View>
                        </If>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
        </View>
          );
        })()}
      </If>

      {/* Unified Level-1 Subscriptions (Flat or Modality-Grouped RSS / Social / Shows + HN) */}
      <If when={!sidebarEditMode()}>
        <View class="gap-[1px] pt-0.5">
          <If
            when={subGrouping() !== "kind"}
            else={
              <View class="gap-1">
                <Each of={flatKindGroups()}>
                  {(grp) => {
                    const isCollapsed = () => Boolean(collapsedKinds()[grp().id]);
                    const count = () => grp().items.length + (grp().hasHn ? 1 : 0);
                    return (
                      <View class="gap-[1px]">
                        <View
                          testID={`sidebar-kind-group-${grp().id}`}
                          accessibilityLabel={grp().label}
                          accessibilityState={{ expanded: !isCollapsed() }}
                          role="button"
                          onPress={() =>
                            collapsedKinds.update((prev) => ({
                              ...prev,
                              [grp().id]: !prev[grp().id],
                            }))
                          }
                          style={{ minHeight: 24, paddingLeft: 6, cursor: "pointer" }}
                          class="flex-row items-center justify-between gap-1 rounded-lg pr-2 py-0.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
                        >
                          <View class="flex-row items-center gap-1 min-w-0">
                            <Ico
                              icon={isCollapsed() ? ChevronRight : ChevronDown}
                              size={10}
                              class="text-muted-foreground/75"
                            />
                            <Text class="text-[11px] font-medium text-muted-foreground">
                              {grp().label}
                            </Text>
                          </View>
                          <Text class="text-[10px] tabular-nums text-muted-foreground/65">
                            {String(count())}
                          </Text>
                        </View>
                        <If when={!isCollapsed()}>
                          <View class="gap-[1px]">
                            <If when={grp().hasHn}>
                              <HnQuickRow testID="sidebar-hn-entry" />
                            </If>
                            <List
                              viewport="parent"
                              each={grp().items}
                              keyExtractor={(m) => m.subKey}
                              estimatedItemSize={28}
                              contentClass="gap-[1px]"
                            >
                              {(m) => (
                                <SubMemberRow
                                  member={m()}
                                  bucket={FLAT_BUCKET}
                                  currentGroup=""
                                  paddingLeft={14}
                                />
                              )}
                            </List>
                          </View>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            }
          >
            <If when={isSidebarModuleVisible(sipSettings(), "hn") && !pinnedSet().has(PIN_HN_KEY)}>
              <HnQuickRow testID="sidebar-hn-entry" />
            </If>

            <List
              viewport="parent"
              each={orderedFlatMembers()}
              keyExtractor={(m) => m.subKey}
              estimatedItemSize={28}
              contentClass="gap-[1px]"
            >
              {(m) => (
                <SubMemberRow
                  member={m()}
                  bucket={FLAT_BUCKET}
                  currentGroup=""
                  paddingLeft={10}
                />
              )}
            </List>
          </If>

          <If
            when={
              orderedFlatMembers().length === 0 &&
              orderedFolders().length === 0 &&
              resolvedPinnedItems().length === 0
            }
          >
            <View
              onPress={() => openDiscoverPage()}
              role="button"
              style={{ cursor: "pointer" }}
              class="mx-2 my-1 rounded-md border border-dashed border-border px-2.5 py-1.5 hover:bg-accent"
            >
              <Text class="text-[11px] text-muted-foreground">
                + 添加 RSS、博主或播客
              </Text>
            </View>
          </If>
        </View>
      </If>

      {/* Floating Drag Ghost */}
      <If when={activeDrag()}>
        <Overlay
          anchor={{ x: dragCursor().x + 14, y: dragCursor().y - 12 }}
          placement="bottom"
          align="start"
        >
          <View
            style={{ pointerEvents: "none" }}
            class="rounded-lg border border-border bg-card px-2.5 py-1 shadow-md"
          >
            <Text class="text-[11.5px] font-medium text-foreground">{dragGhostText()}</Text>
          </View>
        </Overlay>
      </If>
    </View>
  );
}
