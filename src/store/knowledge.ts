/**
 * [INPUT]: NSH 信号和本机的划线、生词快照。appStore 提供读取函数和失败提示。
 * [OUTPUT]: highlightsForSource 按来源取原序划线。highlightById 供定位与撤销。各库仅接收末次请求。
 * [POS]: 文章、书籍和字幕共用只读索引。写入仍替换原列表，不维护第二份数据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, untracked } from "nsh";
import type { HighlightItem, VocabBookResponse } from "../types";

// 同库刷新按发起顺序生效。跨过用户写入时重读，避免已删除的条目重新出现。
function librarySnapshot<T>(initial: T) {
  const value = signal<T>(initial);
  const loading = signal(false);
  let generation = 0;
  async function refresh(read: () => Promise<T>, failed: (error: unknown) => void) {
    const request = ++generation;
    loading.set(true);
    try {
      while (request === generation) {
        const before = untracked(value);
        const next = await read();
        if (request !== generation) return;
        if (before !== value()) continue;
        value.set(next);
        return;
      }
    } catch (error) {
      if (request === generation) failed(error);
    } finally {
      if (request === generation) loading.set(false);
    }
  }
  return { value, loading, refresh };
}

export const { value: highlights, loading: highlightsLoading, refresh: refreshHighlights } =
  librarySnapshot<HighlightItem[]>([]);
export const { value: vocabBook, loading: vocabLoading, refresh: refreshVocabulary } =
  librarySnapshot<VocabBookResponse | null>(null);

const bySource = computed(() => {
  const groups = new Map<string, HighlightItem[]>();
  for (const item of highlights()) {
    const group = groups.get(item.sourceId);
    if (group) group.push(item);
    else groups.set(item.sourceId, [item]);
  }
  return groups;
});

const byId = computed(() => {
  const items = new Map<string, HighlightItem>();
  for (const item of highlights()) {
    if (!items.has(item.id)) items.set(item.id, item);
  }
  return items;
});

export function highlightsForSource(id: string): readonly HighlightItem[] {
  return bySource().get(id) ?? [];
}

export function highlightById(id: string) {
  return byId().get(id);
}
