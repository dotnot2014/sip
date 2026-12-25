/**
 * [INPUT]: depends on types (MediaShow, ObsidianSource, PersonalFeed, QiaomuSource, SidebarSortMode)
 * [OUTPUT]: exports SidebarSubKind, SidebarMember, SidebarDragItem, MeasuredDropTarget, ResolvedDrop (incl. nest-folder with 2-level depth guard), makeSubKey, folderBucketKey, branchBucketKey, sortSidebarItems, sortSidebarFolders, computeReorderedKeys, resolveSidebarDrop, SidebarModality, SIDEBAR_MODALITY_GROUPS, sidebarModalityOf (按形态分组：文章 / 播客 / 视频 / 动态)
 * [POS]: Pure sorting, bucket indexing, and drag-and-drop hit-testing engine for SidebarSubscriptions and tests
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type {
  MediaShow,
  ObsidianSource,
  PersonalFeed,
  QiaomuSource,
  SidebarSortMode,
} from "../types";

export type SidebarSubKind = "qiaomu" | "rss" | "social" | "show" | "obsidian";

export interface SidebarMember {
  subKey: string;
  kind: SidebarSubKind;
  id: string;
  title: string;
  unread: number;
  updatedAt: number;
  rawQiaomu?: QiaomuSource;
  rawFeed?: PersonalFeed;
  rawShow?: MediaShow;
  rawObsidian?: ObsidianSource;
}

export type SidebarDragItem =
  | {
      dragKind: "folder";
      folderName: string;
      parentFolder?: string;
      hasChildren?: boolean;
      label: string;
    }
  | {
      dragKind: "sub";
      subKey: string;
      subKind: SidebarSubKind;
      id: string;
      title: string;
      sourceBucket: string;
      currentGroup: string;
      label: string;
    };

export interface MeasuredDropTarget {
  id: string;
  targetKind: "folder" | "sub" | "branch";
  folderName?: string;
  parentFolder?: string;
  hasChildren?: boolean;
  subKey?: string;
  subKind?: SidebarSubKind;
  bucket: string;
  top: number;
  bottom: number;
}

export type ResolvedDrop =
  | {
      action: "reorder-folder";
      targetFolder: string;
      position: "before" | "after";
    }
  | {
      action: "nest-folder";
      parentFolder: string;
    }
  | {
      action: "move-into-folder";
      folderName: string;
    }
  | {
      action: "insert-sub";
      bucket: string;
      folderName: string;
      targetSubKey: string | null;
      position: "before" | "after";
    }
  | {
      action: "ungroup-sub";
      bucket: string;
    };

export type SidebarModality = "article" | "podcast" | "video" | "social";

/** 按形态分组的展示顺序与标题。 */
export const SIDEBAR_MODALITY_GROUPS: { id: SidebarModality; label: string }[] = [
  { id: "article", label: "文章" },
  { id: "podcast", label: "播客" },
  { id: "video", label: "视频" },
  { id: "social", label: "动态" },
];

const VIDEO_SHOW_KINDS = new Set(["youtube", "bilibili", "ted", "video"]);

/** 订阅成员归属的形态：节目按来源区分播客与视频，其余按订阅类型。 */
export function sidebarModalityOf(m: Pick<SidebarMember, "kind" | "rawShow">): SidebarModality | null {
  if (m.kind === "show") {
    return VIDEO_SHOW_KINDS.has(String(m.rawShow?.kind || "").toLowerCase()) ? "video" : "podcast";
  }
  if (m.kind === "rss" || m.kind === "qiaomu") return "article";
  if (m.kind === "social") return "social";
  return null;
}

export function makeSubKey(kind: SidebarSubKind, id: string): string {
  return `${kind}:${id}`;
}

export function folderBucketKey(folderName: string): string {
  return `folder:${folderName}`;
}

export function branchBucketKey(kind: SidebarSubKind): string {
  return `branch:${kind}`;
}

function compareZh(a: string, b: string): number {
  return a.localeCompare(b, "zh-Hans-CN");
}

export function sortSidebarItems<
  T extends { subKey: string; title: string; unread: number; updatedAt: number },
>(items: T[], mode: SidebarSortMode, manualKeys?: string[]): T[] {
  if (items.length <= 1) return [...items];

  if (mode === "manual") {
    if (!manualKeys || manualKeys.length === 0) return [...items];
    const orderMap = new Map<string, number>();
    manualKeys.forEach((k, idx) => {
      if (!orderMap.has(k)) orderMap.set(k, idx);
    });
    return items
      .map((item, origIdx) => ({ item, origIdx, rank: orderMap.get(item.subKey) }))
      .sort((a, b) => {
        if (a.rank !== undefined && b.rank !== undefined) return a.rank - b.rank;
        if (a.rank !== undefined) return -1;
        if (b.rank !== undefined) return 1;
        return a.origIdx - b.origIdx;
      })
      .map((entry) => entry.item);
  }

  const copy = [...items];
  if (mode === "unread") {
    return copy.sort((a, b) => b.unread - a.unread || compareZh(a.title, b.title));
  }
  if (mode === "name") {
    return copy.sort((a, b) => compareZh(a.title, b.title));
  }
  // "recent"
  return copy.sort((a, b) => b.updatedAt - a.updatedAt || compareZh(a.title, b.title));
}

export function sortSidebarFolders(
  folders: string[],
  statsMap: Map<string, { unread: number; latestTs: number }>,
  mode: SidebarSortMode
): string[] {
  if (folders.length <= 1 || mode === "manual") return [...folders];
  const copy = [...folders];
  if (mode === "unread") {
    return copy.sort((a, b) => {
      const ua = statsMap.get(a)?.unread ?? 0;
      const ub = statsMap.get(b)?.unread ?? 0;
      return ub - ua || compareZh(a, b);
    });
  }
  if (mode === "name") {
    return copy.sort(compareZh);
  }
  return copy.sort((a, b) => {
    const ta = statsMap.get(a)?.latestTs ?? 0;
    const tb = statsMap.get(b)?.latestTs ?? 0;
    return tb - ta || compareZh(a, b);
  });
}

export function computeReorderedKeys(
  currentKeys: string[],
  dragKey: string,
  targetKey: string | null,
  position: "before" | "after"
): string[] {
  const without = currentKeys.filter((k) => k !== dragKey);
  if (!targetKey) {
    return position === "before" ? [dragKey, ...without] : [...without, dragKey];
  }
  const idx = without.indexOf(targetKey);
  if (idx === -1) {
    return [...without, dragKey];
  }
  const insertAt = position === "before" ? idx : idx + 1;
  return [...without.slice(0, insertAt), dragKey, ...without.slice(insertAt)];
}

export function resolveSidebarDrop(
  drag: SidebarDragItem,
  pointerY: number,
  targets: MeasuredDropTarget[]
): ResolvedDrop | null {
  if (targets.length === 0) return null;

  if (drag.dragKind === "folder") {
    const folderTargets = targets
      .filter(
        (t) =>
          t.targetKind === "folder" &&
          t.folderName &&
          (!drag.hasChildren || !t.parentFolder)
      )
      .sort((a, b) => a.top - b.top);
    if (folderTargets.length === 0) return null;

    // Check direct hit on a folder header
    const direct = folderTargets.find((t) => pointerY >= t.top && pointerY <= t.bottom);
    if (direct) {
      if (direct.folderName === drag.folderName) return null;
      const h = Math.max(1, direct.bottom - direct.top);
      const rel = (pointerY - direct.top) / h;
      if (
        !direct.parentFolder &&
        !drag.hasChildren &&
        drag.parentFolder !== direct.folderName &&
        rel >= 0.32 &&
        rel <= 0.68
      ) {
        return {
          action: "nest-folder",
          parentFolder: direct.folderName!,
        };
      }
      return {
        action: "reorder-folder",
        targetFolder: direct.folderName!,
        position: rel < 0.5 ? "before" : "after",
      };
    }

    // If pointer is between folders (e.g., over expanded children of folder i), snap relative to folder boundaries
    if (pointerY < folderTargets[0].top) {
      const first = folderTargets[0].folderName!;
      return first === drag.folderName
        ? null
        : { action: "reorder-folder", targetFolder: first, position: "before" };
    }
    const lastTarget = folderTargets[folderTargets.length - 1];
    if (pointerY > lastTarget.bottom) {
      // Allow dropping right below the last folder (or its expanded children) to move to end
      const branchStart = targets
        .filter((t) => t.targetKind === "branch")
        .sort((a, b) => a.top - b.top)[0];
      if (branchStart && pointerY > branchStart.top) return null;
      const last = lastTarget.folderName!;
      return last === drag.folderName
        ? null
        : { action: "reorder-folder", targetFolder: last, position: "after" };
    }

    // Between folderTargets[i] and folderTargets[i+1]
    for (let i = 0; i < folderTargets.length - 1; i++) {
      const prev = folderTargets[i];
      const next = folderTargets[i + 1];
      if (pointerY > prev.bottom && pointerY < next.top) {
        if (next.folderName !== drag.folderName) {
          return {
            action: "reorder-folder",
            targetFolder: next.folderName!,
            position: "before",
          };
        }
        return null;
      }
    }
    return null;
  }

  // drag.dragKind === "sub"
  const sorted = [...targets].sort((a, b) => a.top - b.top);
  let hit = sorted.find((t) => pointerY >= t.top && pointerY <= t.bottom);
  if (!hit) {
    // Allow tiny 6px gap snapping between adjacent items
    let bestDist = 7;
    for (const t of sorted) {
      const dist = pointerY < t.top ? t.top - pointerY : pointerY - t.bottom;
      if (dist <= bestDist) {
        bestDist = dist;
        hit = t;
      }
    }
  }
  if (!hit) return null;

  if (hit.targetKind === "folder" && hit.folderName) {
    const h = Math.max(1, hit.bottom - hit.top);
    const rel = (pointerY - hit.top) / h;
    if (rel > 0.8) {
      // Check if this folder's first child sits immediately below
      const hitIdx = sorted.indexOf(hit);
      const next = sorted[hitIdx + 1];
      if (next && next.targetKind === "sub" && next.bucket === hit.bucket && next.subKey) {
        if (next.subKey === drag.subKey) return null;
        return {
          action: "insert-sub",
          bucket: hit.bucket,
          folderName: hit.folderName,
          targetSubKey: next.subKey,
          position: "before",
        };
      }
    }
    if (drag.currentGroup === hit.folderName) return null;
    return {
      action: "move-into-folder",
      folderName: hit.folderName,
    };
  }

  if (hit.targetKind === "sub" && hit.subKey) {
    if (hit.subKey === drag.subKey) return null;
    const mid = (hit.top + hit.bottom) / 2;
    const position: "before" | "after" = pointerY < mid ? "before" : "after";

    if (hit.bucket.startsWith("folder:")) {
      return {
        action: "insert-sub",
        bucket: hit.bucket,
        folderName: hit.folderName ?? hit.bucket.slice("folder:".length),
        targetSubKey: hit.subKey,
        position,
      };
    }

    // Built-in modality branch: only allow reordering within the same branch bucket
    if (hit.bucket === drag.sourceBucket || (drag.subKind !== "qiaomu" && hit.bucket === branchBucketKey(drag.subKind))) {
      return {
        action: "insert-sub",
        bucket: hit.bucket,
        folderName: "",
        targetSubKey: hit.subKey,
        position,
      };
    }
    return null;
  }

  if (hit.targetKind === "branch") {
    if (hit.bucket === branchBucketKey(drag.subKind) && drag.currentGroup !== "") {
      return {
        action: "ungroup-sub",
        bucket: hit.bucket,
      };
    }
    return null;
  }

  return null;
}
