/**
 * [INPUT]: shelfSession 保留检索和书摘。WeReadSettings、微信读书书架快照、查询词、书架与笔记读取服务。
 * [OUTPUT]: WeReadShelfPanel 提供筛选、书籍详情与可拖动的书摘栏。
 * [POS]: BookshelfView 的云端分页。ShelfGrid 复用书格，ShelfNotes 读取笔记。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View } from "nsh";
import { Menu, type MenuItem } from "nsh/desktop";
import { setBookMode, syncShelf, syncingWeRead as syncing } from "./WeReadSettings";
import { openBookReader, weReadBooks, weReadStatus } from "../store/bookStore";
import type { WeReadBook } from "../types";
import { Ico, RefreshCw, Settings } from "./Icons";
import { cloudFilter as subFilter, cloudPopular as popular, clearPosition, createBookFilter, exposeShelfResults, shelves, updateQuery } from "./shelfSession";
import { t } from "../utils/i18n";
import { SipButton } from "./SipButton";
import { SipEmptyState } from "./SipEmptyState";
import { ShelfGrid, shelfId } from "./ShelfGrid";
import { ShelfNotes } from "./ShelfNotes";
import { WeReadDetails, openWeRead } from "./WeReadDetails";

export function WeReadShelfPanel(props: { query: () => string; settings: () => void }) {
  const width = signal(1100);
  const detail = signal<WeReadBook | null>(null);

  const selectedId = shelves.weread.notes;
  const selectedBook = computed(() => weReadBooks().find((b) => b.bookId === selectedId()));
  function openNotesDrawer(book: WeReadBook, tab?: "mine" | "popular") {
    if (tab) popular.set(tab === "popular");
    selectedId.set(book.bookId);
  }
  const annotatedCount = computed(() => weReadBooks().filter((b) => b.noteCount + b.reviewCount > 0).length);

  // Auto-fallback to "all" if user synced shelf books without notes yet
  const effectiveSubFilter = computed(() => {
    if (subFilter() === "annotated" && annotatedCount() === 0 && weReadBooks().length > 0) {
      return "all";
    }
    return subFilter();
  });

  const matching = createBookFilter(weReadBooks, props.query, b => `${b.title} ${b.author} ${b.category ?? ""}`);
  const filteredBooks = computed(() => {
    const f = effectiveSubFilter();
    if (f === "all") return matching();
    return matching().filter((b) => {
      if (f === "annotated" && b.noteCount + b.reviewCount <= 0) return false;
      if (f === "reading" && (b.finishReading || b.readingProgress >= 100 || b.readingProgress <= 0)) return false;
      if (f === "finished" && !b.finishReading && b.readingProgress < 100) return false;
      return true;
    });
  });

  exposeShelfResults(filteredBooks, book => detail.set(book));

  function openWeReadContextMenu(bk: WeReadBook, pos: { x: number; y: number }) {
    const items: MenuItem[] = [{ label: "书籍详情", onSelect: () => detail.set(bk) }];
    if (bk.localBookId) {
      items.push({
        label: "在 Sip 电子书阅读器中打开",
        onSelect: () => void openBookReader(bk.localBookId!),
      });
    }
    items.push({
      label: `查看本书划线与想法 (${bk.noteCount + bk.reviewCount})`,
      onSelect: () => void openNotesDrawer(bk, "mine"),
    });
    items.push({
      label: "查看热门划线",
      onSelect: () => void openNotesDrawer(bk, "popular"),
    });
    if (bk.readerLink || bk.deepLink) {
      items.push({ type: "separator" });
      items.push({
        label: "在微信读书打开",
        onSelect: () => void openWeRead(bk),
      });
    }
    const paused=weReadStatus()?.bookModes?.[bk.bookId]==="paused";
    items.push({type:"separator"},
      {label:paused?"恢复同步":"暂停同步",onSelect:()=>void setBookMode(bk.bookId,paused?"active":"paused")},
      {label:"从 Sip 书架隐藏并暂停同步",onSelect:()=>void setBookMode(bk.bookId,"hidden")});
    void Menu.popup(items, pos);
  }

  return (
    <View
      class="flex-1 flex-row overflow-hidden relative"
      onLayout={(e) => {
        if (e.bounds.size.width > 0) width.set(e.bounds.size.width);
      }}
    >
      <View class="flex-1 min-w-0">
        {/* Toolbar & Sub-Filters */}
        <View class="flex-row items-center justify-between gap-2 flex-wrap px-6 py-4">
          <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
            <Each
              of={[
                { id: "annotated" as const, label: `有笔记 (${annotatedCount()})` },
                { id: "all" as const, label: `全部 (${weReadBooks().length})` },
                { id: "reading" as const, label: "在读" },
                { id: "finished" as const, label: "已读完" },
              ]}
            >
              {(tab) => (
                <View
                  testID={`shelf-cloud-${tab().id}`} accessibilityState={{ selected: effectiveSubFilter() === tab().id }}
                  onPress={() => { clearPosition(shelves.weread); subFilter.set(tab().id); }}
                  role="button"
                  style={{ cursor: "pointer", height: 28 }}
                  class={
                    effectiveSubFilter() === tab().id
                      ? "justify-center rounded-md bg-background px-2.5 shadow-xs"
                      : "justify-center rounded-md px-2.5 hover:bg-background/50 active:opacity-75"
                  }
                >
                  <Text
                    class={
                      effectiveSubFilter() === tab().id
                        ? "text-[12.5px] font-medium text-foreground"
                        : "text-[12.5px] font-medium text-muted-foreground"
                    }
                  >
                    {tab().label}
                  </Text>
                </View>
              )}
            </Each>
          </View>

          <View class="flex-row items-center gap-2">
            <SipButton
              label="同步书架与笔记"
              loadingLabel="同步中…"
              icon={RefreshCw}
              loading={() => syncing()}
              variant="ghost"
              size="xs"
              onPress={() => void syncShelf()}
            />
            <View
              testID="wr-settings" onPress={props.settings}
              role="button"
              style={{ cursor: "pointer" }}
              class="p-1.5 rounded-md hover:bg-accent"
            >
              <Ico icon={Settings} size={13.5} class="text-muted-foreground" />
            </View>
          </View>
        </View>

        <If
          when={filteredBooks().length > 0}
          else={
            <SipEmptyState
              kind="weread"
              title={weReadBooks().length === 0 ? "还没有同步微信读书" : "没有匹配书籍"}
              hint={
                weReadBooks().length === 0
                  ? "同步书架、阅读进度与划线笔记"
                  : "换个关键词或查看全部"
              }
            >
              <If when={weReadBooks().length === 0}>
                <SipButton
                  label="立即同步"
                  icon={RefreshCw}
                  loading={() => syncing()}
                  variant="primary"
                  size="sm"
                  onPress={() => void syncShelf()}
                />
              </If>
              <If when={weReadBooks().length > 0 && (effectiveSubFilter() !== "all" || !!props.query().trim())}>
                <SipButton
                  testID="shelf-cloud-reset"
                  label={props.query().trim() ? t("bookshelf.reset") : "查看全部"}
                  variant="secondary"
                  size="sm"
                  onPress={() => { updateQuery(shelves.weread, ""); clearPosition(shelves.weread); subFilter.set("all"); }}
                />
              </If>
            </SipEmptyState>
          }
        >
          <ShelfGrid source="weread"
            books={filteredBooks()}
            selected={selectedBook() ? shelfId(selectedBook()!) : ""}
            onMenu={openWeReadContextMenu}
            onCover={(b) => detail.set(b)}
            onOpen={(b) => openNotesDrawer(b)}
            onNotes={(b) => openNotesDrawer(b, "mine")}
          />
        </If>
      </View>
      <If when={selectedBook()}>
        {(bk) => (
          <ShelfNotes
            book={bk()}
            width={width()}
            popular={popular()}
            onTab={(v) => popular.set(v)}
            close={() => selectedId.set("")}
            details={() => detail.set(bk())}
          />
        )}
      </If>
      <If when={detail()}>
        {(bk) => (
          <WeReadDetails
            book={bk()}
            close={() => detail.set(null)}
            notes={(b, hot) => openNotesDrawer(b, hot ? "popular" : "mine")}
          />
        )}
      </If>
    </View>
  );
}
