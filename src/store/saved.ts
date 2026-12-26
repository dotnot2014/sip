/**
 * [INPUT]: sipApi 读取文章库和音视频库的有效收藏数。
 * [OUTPUT]: savedFeedback 标识最后一次已确认的收藏操作。savedCounts 分列两库。savedTotal 汇总本地收藏。recordSavedChange 只接收已确认写入。invalidateSavedPages 在原文增删后刷新有效收藏。
 * [POS]: 侧栏和收藏页共用数字。查询期间有写入时，列表重查，旧计数作废。X 书签独立计数。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal } from "nsh";
import { sipApi } from "../api/client";

export type SavedKind = "articles" | "episodes";
export type SavedTab = "bookmarks" | "media" | "x_bookmarks";
export const savedFeedback = signal<{ kind: SavedKind; id: string; added: boolean } | null>(null);
export const lastSavedTab = signal<SavedTab>("bookmarks");
export const savedCounts = signal({ articles: 0, episodes: 0 });
export const savedTotal = computed(() => savedCounts().articles + savedCounts().episodes);
let countsRequest = 0;
const revision = { articles: 0, episodes: 0 };

export async function refreshSavedCounts() {
  const request = ++countsRequest;
  try {
    const counts = await sipApi.getSavedCounts();
    if (request === countsRequest) savedCounts.set(counts);
  } catch {
    // 保留已确认的数值。回到前台或重新打开收藏时再校准。
  }
}

export function invalidateSavedPages(kind: SavedKind) {
  revision[kind]++;
  return refreshSavedCounts();
}

export function recordSavedChange(kind: SavedKind, added: boolean, id: string) {
  savedFeedback.set({ kind, id, added });
  if (added) lastSavedTab.set(kind === "episodes" ? "media" : "bookmarks");
  savedCounts.update(counts => ({
    ...counts, [kind]: Math.max(0, counts[kind] + (added ? 1 : -1)),
  }));
  void invalidateSavedPages(kind);
}

// 只有查询跨过了同类收藏写入时才重读。由调用方判定栏目、页码和搜索词是否仍然有效。
export async function readSavedPage<T>(kind: SavedKind, read: () => Promise<T>) {
  let before: number;
  let result: T;
  do {
    before = revision[kind];
    result = await read();
  } while (before !== revision[kind]);
  return result;
}
