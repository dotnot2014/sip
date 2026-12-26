/**
 * [INPUT]: 使用合成划线、生词与受控的书架请求。
 * [OUTPUT]: 核对索引顺序、并发写入和过期回执。
 * [POS]: 验证文章、电子书与字幕共用的数据快照。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { sipApi } from "../src/api/client";
import {
  highlights, highlightsForSource, highlightById, highlightsLoading, refreshHighlights,
  vocabBook, refreshVocabulary,
} from "../src/store/knowledge";
import { books, booksLoading, reloadBooks } from "../src/store/bookStore";
import type { HighlightItem, BookItem } from "../src/types";

test("切换两千个来源复用索引，保留同来源顺序和第一条同编号记录", () => {
  const saved = highlights();
  try {
    const items = Array.from({ length: 20000 }, (_, i) => ({
      sourceId: "源" + (i % 2000), id: String(i), sourceKind: i % 2 ? "book" : "article",
    } as HighlightItem));
    highlights.set(items);
    for (let i = 0; i < 2000; i++) {
      const rows = highlightsForSource("源" + i);
      expect(rows.length).toBe(10);
      expect(rows[9]).toBe(items[i + 18000]);
    }
    const first = highlightsForSource("源1");
    expect(highlightsForSource("源1")).toBe(first);
    highlights.set([items[1]!, { ...items[1]!, note: "另一条" }]);
    expect(highlightById("1")).toBe(items[1]);
    expect(highlightById("0")).toBe(undefined);
    expect(highlightsForSource("源0").length).toBe(0);
  } finally {
    highlights.set(saved);
  }
});

test("摘录刷新忽略过期报错和过期加载状态，生词写入期间重读", async () => {
  const saved = highlights(), previous = vocabBook();
  const errors: unknown[] = [];
  const failed = (e: unknown) => { errors.push(e); };
  try {
    let rejectOld!: (reason: Error) => void;
    let finish!: (items: HighlightItem[]) => void;
    const old = refreshHighlights(() => new Promise((_, reject) => { rejectOld = reject; }), failed);
    const fresh = refreshHighlights(() => new Promise(resolve => { finish = resolve; }), failed);
    rejectOld(new Error("旧请求"));
    await old;
    expect(highlightsLoading()).toBe(true);
    const items = [{ id: "新", sourceId: "一" } as HighlightItem];
    finish(items);
    await fresh;
    expect(highlights()).toBe(items);
    expect(highlightsLoading()).toBe(false);

    const current = { words: [], due: [], stats: { total: 0, dueCount: 0, masteredCount: 0, todayReviewed: 1 } };
    let calls = 0;
    const reading = refreshVocabulary(async () => ++calls === 1 ? previous : current, failed);
    vocabBook.set({ ...current });
    await reading;
    expect(calls).toBe(2);
    expect(vocabBook()).toBe(current);
    expect(errors.length).toBe(0);
  } finally {
    highlights.set(saved);
    vocabBook.set(previous);
  }
});

test("先打开的旧书架最后返回，不能清空新书架", async () => {
  const saved = books(), list = sipApi.listBooks;
  const server = { baseUrl: "", engineUrl: "", token: "" };
  let finish!: () => void;
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  try {
    sipApi.listBooks = () => new Promise(resolve => {
      finish = () => resolve({ books: [], bookServer: server });
      started();
    });
    const older = reloadBooks();
    await running;
    const current = [{ id: "刚导入" } as BookItem];
    sipApi.listBooks = async () => ({ books: current, bookServer: server });
    await reloadBooks();
    finish();
    await older;
    expect(books()).toBe(current);
    expect(booksLoading()).toBe(false);
  } finally {
    sipApi.listBooks = list;
    books.set(saved);
  }
});
