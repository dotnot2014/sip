/**
 * [INPUT]: shelfSession 定位首行与键盘光标。ShelfJacket 提供缺图版画。NSH List、本地封面服务、微信读书封面和两种书籍记录。
 * [OUTPUT]: ShelfGrid 从已保存的书籍行开始挂载，按可用宽度重排列。ShelfCover 统一封面、新书徽章与缺图版式。
 * [POS]: 两个书架共用的显示层。调用方负责筛选、打开书籍和书摘。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Image, List, signal, Text, View } from "nsh";
import { bookCoverSrc, weReadStitchedLocalIds } from "../store/bookStore";
import type { BookItem, WeReadBook } from "../types";
import { Cloud, Ico } from "./Icons";
import { ShelfJacket } from "./ShelfJacket";
import { t } from "../utils/i18n";
import { shelves, shelfViewport, type ShelfSource } from "./shelfSession";
import { isNewBook, shelfLayout } from "./shelfLayout";

const GRID_TOP_PADDING = 4;

export type ShelfBook = BookItem | WeReadBook;
export const shelfId = (b: ShelfBook) => ("bookId" in b ? `weread:${b.bookId}` : b.id);

export function shelfProgress(b: ShelfBook) {
  const cloud = "bookId" in b;
  const percent = cloud ? b.readingProgress : Math.round(b.progressFraction * 100);
  if ((cloud ? b.finishReading : b.status === "finished") || percent >= 100) return "已读完";
  return percent > 0 ? `${percent}%` : "未读";
}

export function ShelfCover(p: { book: ShelfBook; width: number; showNewBadge?: boolean }) {
  const failed = signal("");
  const source = computed(() => {
    const b = p.book;
    return "bookId" in b ? (/^https?:/.test(b.cover) ? b.cover : null) : bookCoverSrc(b);
  });
  const height = () => Math.round(p.width * 1.4);
  return (
    <View
      class="rounded overflow-hidden items-center justify-center relative bg-muted"
      style={{ width: p.width, height: height(), flexShrink: 0 }}
    >
      <If
        when={source() && failed() !== source()}
        else={
          <ShelfJacket id={shelfId(p.book)} width={p.width} title={p.book.title} author={p.book.author} />
        }
      >
        <Image
          fadeDuration={0}
          onError={() => failed.set(source() || "")}
          src={source()!}
          style={{ width: p.width, height: height() }}
          class="object-cover"
        />
      </If>
      <If when={Boolean(p.showNewBadge) && p.width >= 72 && isNewBook(p.book)}>
        <View
          testID={`shelf-new-badge-${shelfId(p.book)}`}
          class="absolute top-1.5 right-1.5 h-[18px] px-1.5 rounded-full bg-sip-dot border border-black/10 dark:border-white/15 shadow-sm items-center justify-center"
        >
          <Text class="text-[10px] leading-[12px] font-semibold text-background">
            {t("bookshelf.newBadge")}
          </Text>
        </View>
      </If>
      <If when={!("bookId" in p.book) && p.book.syncStatus === "cloud_only" && p.width >= 44}>
        <View
          testID={`shelf-cloud-badge-${shelfId(p.book)}`}
          class="absolute bottom-1.5 right-1.5 rounded-full bg-black/55 items-center justify-center"
          style={{ width: 20, height: 20 }}
        >
          <Ico icon={Cloud} size={11} class="text-white" />
        </View>
      </If>
      <View class="absolute inset-0 border border-border rounded" />
    </View>
  );
}

export function ShelfGrid<T extends ShelfBook>(p: {
  source: ShelfSource;
  onCover?: (book: T) => void;
  books: T[];
  selected?: string;
  onOpen: (book: T) => void;
  onNotes: (book: T) => void;
  onMenu: (book: T, pos: { x: number; y: number }) => void;
}) {
  const width = signal(0);
  const layout = computed(() => shelfLayout(width(), p.books.length));
  const shelf = shelves[p.source];
  const viewport = shelfViewport(shelf, () => p.books, shelfId, layout, GRID_TOP_PADDING);
  return (
    <View
      class="flex-1 min-w-0"
      onLayout={(e) => {
        if (e.bounds.size.width > 0) width.set(Math.floor(e.bounds.size.width));
      }}
    >
      <If when={width() > 0}>
        <List
          class="flex-1"
          smoothWheel
          testID="shelf-grid"
          ref={viewport.attach}
          onLayout={e => viewport.resized(e.bounds.size.height)}
          onScroll={e => viewport.scrolled(e.offset.y)}
          each={p.books}
          initialScrollIndex={viewport.initialIndex()}
          keyExtractor={shelfId}
          numColumns={layout().columns}
          estimatedItemSize={layout().height}
          contentStyle={{ paddingHorizontal: 16, paddingTop: GRID_TOP_PADDING, paddingBottom: 20 }}
        >
          {(book, index) => {
            const count = () => {
              const b = book();
              return "bookId" in b ? b.noteCount + b.reviewCount : b.highlightCount;
            };
            const tag = () => {
              const b = book();
              return "bookId" in b
                ? b.localBookId
                  ? "EPUB"
                  : ""
                : weReadStitchedLocalIds().has(b.id)
                  ? "微信读书"
                  : b.format.toUpperCase();
            };
            const selected = () => shelf.cursor() >= 0 ? shelf.cursor() === index() : p.selected === shelfId(book());
            return (
              <View class="items-center" style={{ height: layout().height }}>
                <View
                  style={{ width: layout().cover + 8 }}
                  onContextMenu={(e) => p.onMenu(book(), e.pagePosition)}
                >
                  <View
                    testID={`shelf-open-${shelfId(book())}`}
                    role="button"
                    accessibilityLabel={book().title}
                    accessibilityState={{ selected: selected() }}
                    onPress={() => (p.onCover ?? p.onOpen)(book())}
                    style={{ cursor: "pointer" }}
                    class="active:opacity-80"
                  >
                    <View
                      class={
                        selected()
                          ? "rounded-lg border-2 border-sip-dot/40 p-0.5"
                          : "rounded-lg border-2 border-transparent p-0.5 hover:border-[#DAD6CF] dark:hover:border-[#4A4845]"
                      }
                    >
                      <View class="rounded shadow-sm">
                        <ShelfCover book={book()} width={layout().cover} showNewBadge />
                      </View>
                    </View>
                  </View>
                  <View
                    testID={`shelf-title-${shelfId(book())}`}
                    onPress={() => p.onOpen(book())}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="px-1 pt-1.5 gap-0.5"
                  >
                    <Text class="line-clamp-2 text-[13.5px] leading-[18px] font-semibold text-foreground">
                      {book().title}
                    </Text>
                    <Text class="line-clamp-1 text-[12px] leading-[16px] text-muted-foreground">
                      {book().author || "未知作者"}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID={`shelf-notes-${shelfId(book())}`}
                    accessibilityLabel={t("bookshelf.openNotes", { title: book().title })}
                    accessibilityState={{ selected: p.selected === shelfId(book()) }}
                    onPress={() => { shelf.cursor.set(-1); p.onNotes(book()); }}
                    class="h-7 flex-row items-center justify-between gap-1 px-1 rounded hover:bg-accent"
                    style={{ cursor: "pointer" }}
                  >
                    <Text class="text-[11.5px] text-muted-foreground line-clamp-1 shrink">
                      {(() => {
                        const b = book();
                        if (!("bookId" in b) && b.format === "legado") {
                          return b.serialMeta?.unreadNewChapters
                            ? `+${b.serialMeta.unreadNewChapters} 章 · 第 ${b.serialMeta.currentChapterIdx + 1} 章`
                            : `第 ${(b.serialMeta?.currentChapterIdx ?? 0) + 1} 章`;
                        }
                        return shelfProgress(b);
                      })()}
                    </Text>
                    <Text
                      class={(() => {
                        const b = book();
                        const hasNew = !("bookId" in b) && (b.serialMeta?.unreadNewChapters ?? 0) > 0;
                        return selected() || hasNew
                          ? "text-[11.5px] font-medium text-sip-accent line-clamp-1"
                          : "text-[11.5px] text-muted-foreground line-clamp-1";
                      })()}
                    >
                      {(() => {
                        const b = book();
                        if (count() > 0) return `${count()} ${"bookId" in b ? "笔记" : "划线"}`;
                        if (!("bookId" in b) && b.format === "legado") {
                          return b.serialMeta?.unreadNewChapters ? "新更" : "追更中";
                        }
                        return tag() || "书摘";
                      })()}
                    </Text>
                  </View>
                </View>
              </View>
            );
          }}
        </List>
      </If>
    </View>
  );
}
