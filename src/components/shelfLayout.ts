/**
 * [INPUT]: 书架可用宽度，用户偏好的书摘栏宽度。
 * [OUTPUT]: 计算列数、封面尺寸、行高、分栏边界、续读卡片数（1-3）与新书徽章判定。
 * [POS]: ShelfGrid、ShelfNotes 与 LocalShelfPanel 的纯布局及状态计算。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const NEW_BOOK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const FUTURE_SKEW_TOLERANCE_MS = 5 * 60 * 1000;

export const notesDefault = 420;
export const notesMin = 320;
export const notesMax = (width: number) => Math.max(notesMin, Math.min(680, Math.floor(width) - 340));
export const notesWidth = (width: number, preferred: number) =>
  Math.min(notesMax(width), Math.max(notesMin, preferred));

export function resumeCardCount(width: number): 1 | 2 | 3 {
  if (width >= 860) return 3;
  if (width >= 580) return 2;
  return 1;
}

export function isNewBook(
  book:
    | {
        isStarter?: boolean;
        status?: string;
        progressFraction?: number;
        readingSeconds?: number;
        addedAt?: number;
      }
    | { bookId: string },
  nowMs = Date.now(),
): boolean {
  if ("bookId" in book) return false;
  if (book.isStarter) return false;
  if (
    book.status !== "unread" ||
    (book.progressFraction ?? 0) > 0 ||
    (book.readingSeconds ?? 0) > 0
  ) {
    return false;
  }
  if (!book.addedAt || book.addedAt <= 0) return false;
  const addedMs = book.addedAt < 1e12 ? book.addedAt * 1000 : book.addedAt;
  const ageMs = nowMs - addedMs;
  return ageMs >= -FUTURE_SKEW_TOLERANCE_MS && ageMs <= NEW_BOOK_WINDOW_MS;
}

export function shelfLayout(width: number, count = Infinity) {
  const inner = Math.max(1, width - 32);
  const ideal = Math.max(1, Math.round(inner / 170));
  const columns = count >= Math.ceil(inner / 196) ? Math.min(count, ideal) : ideal;
  const cover = Math.min(164, Math.max(84, Math.floor(inner / columns) - 32));
  return { columns, cover, height: Math.round(cover * 1.4) + 112 };
}
