/**
 * [INPUT]: 导入成功时按书籍下标定位。两个书架提供完整书目、筛选后的行和打开动作。NSH List 提供偏移。
 * [OUTPUT]: 各书源分别记住搜索、书摘与首行。首帧按书籍下标定位。重排列时保留首行的相对偏移。
 * [POS]: 同一窗口中的书架往返。只记录标识与位置，不持有虚拟列表或书籍详情。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, signal, type ListRef } from "nsh";

export type ShelfSource = "local" | "weread";
export interface ShelfFinder { focus: () => void; cancel: () => boolean }
export const shelfSource = signal<ShelfSource>("local");
export const localFormat = signal<"all" | "epub" | "pdf" | "legado" | "kindle" | "text">("all");
export const localView = signal<"grid" | "list">("grid");
export const cloudFilter = signal<"annotated" | "all" | "reading" | "finished">("annotated");
export const cloudPopular = signal(false);

function createShelf() {
  return {
    query: signal(""),
    notes: signal(""),
    cursor: signal(-1),
    first: "",
    offset: 0,
  };
}

export const shelves = { local: createShelf(), weread: createShelf() };
type Shelf = ReturnType<typeof createShelf>;

export function clearPosition(shelf: Shelf) {
  shelf.first = "";
  shelf.offset = 0;
  shelf.cursor.set(-1);
}

// 新导入的书必须可见。仅清除本地筛选，保留另一个书源的搜索与阅读位置。
export function showImportedBook(index: number) {
  clearPosition(shelves.local);
  shelves.local.query.set("");
  shelves.local.notes.set("");
  localFormat.set("all");
  shelfSource.set("local");
  shelves.local.cursor.set(index);
}

export function updateQuery(shelf: Shelf, text: string) {
  if (text === shelf.query()) return;
  clearPosition(shelf);
  shelf.query.set(text);
}

// 有查询时才构造索引。翻页、切换视图和续读不扫描每一本书的标题。
export function createBookFilter<T extends object>(
  source: () => T[], query: () => string, describe: (book: T) => string,
) {
  const cache = new WeakMap<T, string>();
  return computed(() => {
    const q = query().trim().toLowerCase();
    if (!q) return source();
    const tokens = q.split(/\s+/);
    return source().filter(book => {
      let text = cache.get(book);
      if (text === undefined) {
        text = describe(book).toLowerCase();
        cache.set(book, text);
      }
      for (const token of tokens) if (!text.includes(token)) return false;
      return true;
    });
  });
}

interface Results {
  length: () => number;
  open: (index: number) => void;
}
export const shelfResults = signal<Results | null>(null);

export function exposeShelfResults<T>(items: () => T[], open: (book: T) => void) {
  const control: Results = {
    length: () => items().length,
    open: index => {
      const item = items()[index];
      if (item) open(item);
    },
  };
  shelfResults.set(control);
  cleanup(() => { if (shelfResults() === control) shelfResults.set(null); });
}

// 首行按书籍标识恢复。网格换列、切换列表或重排后不能沿用旧像素值。
export function shelfViewport<T>(
  shelf: Shelf, items: () => readonly T[], key: (item: T) => string,
  layout: () => { columns: number; height: number },
  leadingPadding = 0,
) {
  let host: ListRef | null = null;
  let frame: number | undefined;
  let y = 0;
  let height = 0;
  let moving = false;

  function store(position: number) {
    y = Math.max(0, position);
    if (y <= leadingPadding) {
      shelf.first = "";
      shelf.offset = 0;
      return;
    }
    const { columns, height: row } = layout();
    const contentY = Math.max(0, y - leadingPadding);
    const index = Math.floor(contentY / row) * columns;
    const item = items()[index];
    if (!item) return;
    shelf.first = key(item);
    shelf.offset = (contentY % row) / row;
  }

  function savedIndex(list: readonly T[]) {
    return shelf.first ? list.findIndex((item) => key(item) === shelf.first) : -1;
  }

  function initialIndex() {
    const list = items();
    const cursor = shelf.cursor();
    if (cursor >= 0 && list[cursor]) return cursor;
    const first = savedIndex(list);
    return first >= 0 ? first : undefined;
  }

  function align() {
    if (!host) return;
    const list = items();
    const index = shelf.cursor();
    const { columns, height: row } = layout();
    if (index >= 0 && list[index]) {
      const top = leadingPadding + Math.floor(index / columns) * row;
      const end = top + row + 4;
      if (top < y || end > y + height) y = top < y ? top : Math.max(0, end - height);
      host.scrollTo({ y, animated: false });
    } else {
      const first = savedIndex(list);
      if (first >= 0) {
        y = leadingPadding + (Math.floor(first / columns) + shelf.offset) * row;
        // NSH 将书籍下标映射到当前行，纳入顶部内边距与实测行高。
        host.scrollToIndex({ index: first, viewOffset: -shelf.offset * row, animated: false });
      } else {
        y = 0;
        host.scrollTo({ y, animated: false });
      }
    }
    moving = false;
  }

  function schedule() {
    // 顶部没有待恢复的位置，让刚挂载的列表直接响应用户滚动。
    if (!host || (y === 0 && !shelf.first && shelf.cursor() < 0)) return;
    moving = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = undefined;
      align();
    });
  }

  effect(() => {
    const index = shelf.cursor();
    const size = layout();
    const list = items();
    if (list.length && size.columns && (index < 0 || index < list.length)) schedule();
  });
  cleanup(() => { if (frame !== undefined) cancelAnimationFrame(frame); });

  return {
    initialIndex,
    attach: (ref: ListRef | null) => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      host = ref;
      moving = false;
      y = 0;
      if (ref) schedule();
    },
    resized: (size: number) => { if (height !== size) { height = size; schedule(); } },
    scrolled: (position: number) => { if (!moving && host) store(position); },
  };
}
