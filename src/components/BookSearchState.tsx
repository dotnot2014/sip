/**
 * [INPUT]: 书源查询函数、当前书名、SipEmptyState 与 SipSpinner。
 * [OUTPUT]: createBookSearch 隔离每个书源的请求。BookSearchState 展示等待、空结果和重试。
 * [POS]: DiscoverBooksPanel 负责选书源和提交。此处只接收当前搜索的响应。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, signal, Text, View } from "nsh";
import { SipSpinner } from "./SipArt";
import { SipEmptyState } from "./SipEmptyState";

type Phase = "idle" | "pending" | "done" | "failed";

export function createBookSearch<T>(
  query: () => string,
  fetchBooks: (q: string) => Promise<{ results: T[] }>,
) {
  const phase = signal<Phase>("idle");
  const results = signal<T[]>([]);
  let version = 0;
  let activeQuery = "";
  function reset() {
    version++;
    activeQuery = "";
    phase.set("idle");
    results.set([]);
  }
  cleanup(() => { version++; });

  async function run() {
    const q = query().trim();
    if (!q || (activeQuery === q && phase() === "pending")) return;
    const ticket = ++version;
    activeQuery = q;
    phase.set("pending");
    results.set([]);
    try {
      const res = await fetchBooks(q);
      if (ticket !== version || query().trim() !== q) return;
      results.set(res.results);
      phase.set("done");
    } catch {
      if (ticket === version && query().trim() === q) phase.set("failed");
    }
  }
  return { phase, results, reset, run, busy: () => phase() === "pending" };
}

export function BookSearchState(props: {
  phase: () => Phase;
  retry: () => unknown;
  reset: () => void;
  title?: string;
  hint?: string;
  action?: string;
  failureHint?: string;
}) {
  return (
    <View>
      <If when={props.phase() === "pending"}>
        <View class="py-10 flex-row items-center justify-center gap-2">
          <SipSpinner size={16} />
          <Text class="text-[12.5px] text-muted-foreground">正在查找图书…</Text>
        </View>
      </If>
      <If when={props.phase() === "failed"}>
        <SipEmptyState compact kind="books" title="书目加载失败"
          hint={props.failureHint ?? "请检查网络后重试"}
          primaryAction={{ label: "重试", testID: "book-search-retry", onPress: props.retry }} />
      </If>
      <If when={props.phase() === "done"}>
        <View testID="book-search-empty">
          <SipEmptyState compact kind="books" title={props.title ?? "未找到匹配图书"}
            hint={props.hint ?? "试试更短的书名或作者名"}
            primaryAction={{ label: props.action ?? "清空搜索", testID: "book-search-reset", onPress: props.reset }} />
        </View>
      </If>
    </View>
  );
}
