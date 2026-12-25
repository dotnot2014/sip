/**
 * [INPUT]: types 定义跨模态订阅结构。format 提供相对时间。socialMeta 提供平台排序与标签。FeedGroups 提供预设筛选与操作目标类型。
 * [OUTPUT]: exports UnifiedSubRow/SortMode/HealthFilterId/UndoSnapshot 及纯函数 buildSubscribedRows/buildUnsubscribedRows/computeSocialPlatformChips/computeHealthCounts/createRowSearch。
 * [POS]: SubscriptionManager 的纯数据建模、健康分桶与排序模块，与 UI 渲染层分离。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { MediaShow, ObsidianSource, PersonalFeed, QiaomuSource } from "../types";
import { formatRelativeTime } from "../utils/format";
import { PLATFORM_ORDER, platformBadgeMeta } from "../utils/socialMeta";
import type { SubscriptionActionTarget, SubscriptionFilterKind } from "./FeedGroups";

export type UnifiedSubKind = "qiaomu" | "rss" | "social" | "show" | "obsidian";
export type HealthFilterId = "all" | "recent" | "noisy" | "muted" | "unhealthy";
export type SortMode = "name" | "recent-added" | "unread-desc" | "latest-active" | "stale-first";

export interface UnifiedSubRow {
  key: string;
  kind: UnifiedSubKind;
  id: string;
  title: string;
  originalName?: string;
  group: string;
  subscribed: boolean;
  cover?: string | null;
  url: string;
  platform: string;
  handle: string;
  unreadCount: number;
  articleCount: number;
  createdAt: number;
  latestPublishedTs: number;
  lastError: string;
  isMuted: boolean;
  isRecent: boolean;
  isNoisy: boolean;
  isUnhealthy: boolean;
  subtitleMeta: string;
  rawPersonal?: PersonalFeed;
  rawObsidian?: ObsidianSource;
}

export interface UndoSnapshot {
  count: number;
  restorableCount: number;
  qiaomuIds: string[];
  personalFeeds: PersonalFeed[];
}

export interface HealthCounts {
  recent: number;
  noisy: number;
  muted: number;
  unhealthy: number;
}

export const ONE_HOUR_MS = 3600 * 1000;
export const ONE_DAY_MS = 24 * ONE_HOUR_MS;
export const THIRTY_DAYS_MS = 30 * ONE_DAY_MS;
export const UNGROUPED_SENTINEL = "__ungrouped__";

export const SORT_LABELS: Record<SortMode, string> = {
  name: "默认名称",
  "recent-added": "最近添加",
  "unread-desc": "未读最多",
  "latest-active": "最近更新",
  "stale-first": "异常/沉寂",
};

export const KIND_LABELS: Record<UnifiedSubKind, string> = {
  social: "动态",
  rss: "RSS",
  qiaomu: "精选",
  show: "音视频",
  obsidian: "文件夹",
};

export function normTs(ts?: number | null): number {
  if (!ts || ts <= 0) return 0;
  return ts < 1e12 ? ts * 1000 : ts;
}

export function extractDomain(url: string): string {
  return url.replace(/^https?:\/\//i, "").split("/")[0] || "";
}

export function toActionTarget(r: UnifiedSubRow): SubscriptionActionTarget {
  if (r.kind === "qiaomu") {
    return {
      kind: "qiaomu",
      id: r.id,
      title: r.title,
      originalName: r.originalName,
      groupName: r.group,
    };
  }
  return {
    kind: r.kind,
    id: r.id,
    title: r.title,
    groupName: r.group,
  };
}

export function summarizeModalityCounts(rows: UnifiedSubRow[]): string {
  const counts = new Map<UnifiedSubKind, number>();
  for (const r of rows) {
    counts.set(r.kind, (counts.get(r.kind) ?? 0) + 1);
  }
  const order: UnifiedSubKind[] = ["social", "rss", "qiaomu", "show", "obsidian"];
  return order
    .filter((k) => (counts.get(k) ?? 0) > 0)
    .map((k) => `${counts.get(k)} ${KIND_LABELS[k]}`)
    .join(" · ");
}

export function buildSubscribedRows(input: {
  qiaomu: QiaomuSource[];
  personal: PersonalFeed[];
  shows: MediaShow[];
  showGroups: Record<string, string>;
  obsidian: ObsidianSource[];
  mutedIds: string[];
  now?: number;
}): UnifiedSubRow[] {
  const now = input.now ?? Date.now();
  const mutedSet = new Set(input.mutedIds);

  const qm: UnifiedSubRow[] = input.qiaomu.map((s) => ({
    key: "qiaomu:" + s.id,
    kind: "qiaomu",
    id: s.id,
    title: s.name,
    originalName: s.originalName || s.name,
    group: (s.groupName || "").trim(),
    subscribed: true,
    cover: "",
    url: s.siteUrl || "",
    platform: "",
    handle: "",
    unreadCount: Math.max(0, s.unreadCount || 0),
    articleCount: 0,
    createdAt: 0,
    latestPublishedTs: normTs(s.latestPublishedTs),
    lastError: "",
    isMuted: false,
    isRecent: false,
    isNoisy: (s.unreadCount || 0) >= 10,
    isUnhealthy: false,
    subtitleMeta: `乔木精选 · ${s.divider}`,
  }));

  const rss: UnifiedSubRow[] = input.personal
    .filter((f) => f.feedKind !== "social")
    .map((f) => {
      const created = normTs(f.createdAt) || normTs(f.updatedAt);
      const latest = normTs(f.latestPublishedTs);
      const err = (f.lastError || "").trim();
      const artCount = f.articleCount ?? 0;
      const domain = extractDomain(f.siteUrl || f.url);
      const isSilentOld =
        (artCount === 0 && created > 0 && now - created > ONE_HOUR_MS) ||
        (latest > 0 && now - latest > THIRTY_DAYS_MS);
      const metaParts = [
        err ? `刷新失败: ${err}` : "RSS",
        domain,
        latest > 0 ? `更新 ${formatRelativeTime(latest)}` : "",
      ].filter(Boolean);
      return {
        key: "rss:" + f.id,
        kind: "rss",
        id: f.id,
        title: f.title,
        group: (f.groupName || "").trim(),
        subscribed: true,
        cover: "",
        url: f.url,
        platform: "",
        handle: "",
        unreadCount: Math.max(0, f.unreadCount || 0),
        articleCount: artCount,
        createdAt: created,
        latestPublishedTs: latest,
        lastError: err,
        isMuted: false,
        isRecent: created > 0 && now - created <= ONE_DAY_MS,
        isNoisy: (f.unreadCount || 0) >= 10,
        isUnhealthy: Boolean(err) || isSilentOld,
        subtitleMeta: metaParts.join(" · "),
        rawPersonal: f,
      };
    });

  const soc: UnifiedSubRow[] = input.personal
    .filter((f) => f.feedKind === "social")
    .map((f) => {
      const pid = (f.platform || "web").toLowerCase();
      const badge = platformBadgeMeta(pid);
      const created = normTs(f.createdAt) || normTs(f.updatedAt);
      const latest = normTs(f.latestPublishedTs);
      const err = (f.lastError || "").trim();
      const artCount = f.articleCount ?? 0;
      const isMuted = mutedSet.has(f.id);
      const isSilentOld =
        (artCount === 0 && created > 0 && now - created > ONE_HOUR_MS) ||
        (latest > 0 && now - latest > THIRTY_DAYS_MS);
      const metaParts = [
        badge.label,
        f.handle || extractDomain(f.siteUrl || f.url),
        err
          ? `异常: ${err}`
          : latest > 0
            ? `动态 ${formatRelativeTime(latest)}`
            : artCount === 0
              ? "暂无抓取内容"
              : "",
      ].filter(Boolean);
      return {
        key: "social:" + f.id,
        kind: "social",
        id: f.id,
        title: f.title,
        group: (f.groupName || "").trim(),
        subscribed: true,
        cover: f.avatarUrl || "",
        url: f.siteUrl || f.url,
        platform: pid,
        handle: f.handle || "",
        unreadCount: Math.max(0, f.unreadCount || 0),
        articleCount: artCount,
        createdAt: created,
        latestPublishedTs: latest,
        lastError: err,
        isMuted,
        isRecent: created > 0 && now - created <= ONE_DAY_MS,
        isNoisy: (f.unreadCount || 0) >= 10,
        isUnhealthy: Boolean(err) || isSilentOld,
        subtitleMeta: metaParts.join(" · "),
        rawPersonal: f,
      };
    });

  const shows: UnifiedSubRow[] = input.shows.map((s) => {
    const updated = normTs(s.updatedAt);
    return {
      key: "show:" + s.id,
      kind: "show",
      id: s.id,
      title: s.title,
      group: (input.showGroups[s.id] || "").trim(),
      subscribed: true,
      cover: s.cover || "",
      url: s.link || s.feedUrl || "",
      platform: "",
      handle: "",
      unreadCount: Math.max(0, s.unplayed || 0),
      articleCount: 0,
      createdAt: updated,
      latestPublishedTs: updated,
      lastError: "",
      isMuted: false,
      isRecent: updated > 0 && now - updated <= ONE_DAY_MS,
      isNoisy: (s.unplayed || 0) >= 10,
      isUnhealthy: false,
      subtitleMeta: s.kind === "youtube" ? "音视频 · YouTube" : "音视频 · 播客",
    };
  });

  const obs: UnifiedSubRow[] = input.obsidian.map((o) => ({
    key: "obsidian:" + o.id,
    kind: "obsidian",
    id: o.id,
    title: o.name,
    group: (o.groupName || "").trim(),
    subscribed: true,
    cover: "",
    url: o.folderPath || "",
    platform: "",
    handle: "",
    unreadCount: Math.max(0, o.unreadCount || 0),
    articleCount: o.fileCount ?? 0,
    createdAt: normTs(o.lastScanAt),
    latestPublishedTs: normTs(o.lastScanAt),
    lastError: "",
    isMuted: false,
    isRecent: false,
    isNoisy: (o.unreadCount || 0) >= 10,
    isUnhealthy: false,
    subtitleMeta: `本地文件夹 · ${o.fileCount} 篇`,
    rawObsidian: o,
  }));

  return [...soc, ...rss, ...qm, ...shows, ...obs];
}

export function buildUnsubscribedRows(sources: QiaomuSource[]): UnifiedSubRow[] {
  return sources.map((s) => ({
    key: "qiaomu:" + s.id,
    kind: "qiaomu",
    id: s.id,
    title: s.name,
    originalName: s.originalName || s.name,
    group: (s.groupName || "").trim(),
    subscribed: false,
    cover: "",
    url: s.siteUrl || "",
    platform: "",
    handle: "",
    unreadCount: Math.max(0, s.unreadCount || 0),
    articleCount: 0,
    createdAt: 0,
    latestPublishedTs: normTs(s.latestPublishedTs),
    lastError: "",
    isMuted: false,
    isRecent: false,
    isNoisy: (s.unreadCount || 0) >= 10,
    isUnhealthy: false,
    subtitleMeta: `未订阅精选 · ${s.divider}`,
  }));
}

export function computeSocialPlatformChips(subscribed: UnifiedSubRow[]) {
  const counts = new Map<string, number>();
  for (const r of subscribed) {
    if (r.kind !== "social") continue;
    counts.set(r.platform, (counts.get(r.platform) ?? 0) + 1);
  }
  const order = [...PLATFORM_ORDER] as string[];
  const extra = [...counts.keys()].filter((k) => !order.includes(k)).sort();
  return [...order, ...extra]
    .filter((pid) => (counts.get(pid) ?? 0) > 0)
    .map((pid) => ({
      pid,
      label: platformBadgeMeta(pid).label,
      count: counts.get(pid)!,
    }));
}

export function computeScopedBeforeHealth(
  subscribed: UnifiedSubRow[],
  unsubscribed: UnifiedSubRow[],
  kind: SubscriptionFilterKind,
  platform: string,
  group: string,
  folderParents?: Record<string, string>
): UnifiedSubRow[] {
  let list =
    kind === "unsubscribed"
      ? unsubscribed
      : kind === "all"
        ? subscribed
        : subscribed.filter((r) => r.kind === kind);

  if (kind === "social" && platform) {
    list = list.filter((r) => r.platform === platform);
  }
  if (group === UNGROUPED_SENTINEL) {
    list = list.filter((r) => !r.group);
  } else if (group) {
    list = list.filter((r) => r.group === group || folderParents?.[r.group] === group);
  }
  return list;
}

export function computeHealthCounts(rows: UnifiedSubRow[]): HealthCounts {
  return {
    recent: rows.filter((r) => r.isRecent).length,
    noisy: rows.filter((r) => r.isNoisy).length,
    muted: rows.filter((r) => r.isMuted).length,
    unhealthy: rows.filter((r) => r.isUnhealthy).length,
  };
}

export function createRowSearch(
  scoped: UnifiedSubRow[],
  opts: {
    kind: SubscriptionFilterKind;
    health: HealthFilterId;
    sort: SortMode;
  }
) {
  let list = scoped;
  if (opts.kind !== "unsubscribed" && opts.health !== "all") {
    if (opts.health === "recent") list = list.filter((r) => r.isRecent);
    else if (opts.health === "noisy") list = list.filter((r) => r.isNoisy);
    else if (opts.health === "muted") list = list.filter((r) => r.isMuted);
    else if (opts.health === "unhealthy") list = list.filter((r) => r.isUnhealthy);
  }

  const sorted = [...list];
  if (opts.sort === "recent-added") {
    sorted.sort((a, b) => b.createdAt - a.createdAt || a.title.localeCompare(b.title, "zh-CN"));
  } else if (opts.sort === "unread-desc") {
    sorted.sort((a, b) => b.unreadCount - a.unreadCount || a.title.localeCompare(b.title, "zh-CN"));
  } else if (opts.sort === "latest-active") {
    sorted.sort(
      (a, b) => b.latestPublishedTs - a.latestPublishedTs || a.title.localeCompare(b.title, "zh-CN")
    );
  } else if (opts.sort === "stale-first") {
    const score = (r: UnifiedSubRow) =>
      (r.lastError ? 4 : 0) + (r.isUnhealthy ? 2 : 0) + (r.isMuted ? 1 : 0);
    sorted.sort((a, b) => score(b) - score(a) || a.latestPublishedTs - b.latestPublishedTs);
  } else {
    sorted.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  }
  // 搜索词不改变顺序。仅在实际搜索时构造索引，避免打开整理台时阻塞。
  let fields: string[][] | undefined;
  return (search: string) => {
    const q = search.trim().toLowerCase();
    if (!q) return sorted;
    fields ??= sorted.map((r) =>
      [r.title, r.handle, r.group || "未分组", r.url, r.subtitleMeta].map((s) => s.toLowerCase())
    );
    const index = fields;
    return sorted.filter((_, i) => index[i].some((s) => s.includes(q)));
  };
}
