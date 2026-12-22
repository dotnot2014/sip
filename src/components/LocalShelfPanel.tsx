/**
 * [INPUT]: shelfSession 保存首行和检索。ShelfGrid 响应按键选择。本地书籍、查询词、状态和格式筛选，以及父组件的发现、导入与右键菜单。
 * [OUTPUT]: LocalShelfPanel 渲染续读、虚拟网格或列表和本地书摘。
 * [POS]: BookshelfView 的本地分页。切到云端后由父组件保留筛选和选书状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, List, type Signal, Text, View } from "nsh";
import { Menu } from "nsh/desktop";
import { activeChannel } from "../store/appStore";
import {
  books,
  bookAppearance,
  booksLoading,
  readingBooks,
  restoreStarterLibrary,
  openBookReader,
  kindleModalBookId,
} from "../store/bookStore";
import type { BookItem } from "../types";
import { ChevronDown, Columns2, Compass, Ico, LayoutList, RefreshCw, Upload, Wifi } from "./Icons";
import { sipButtonTransition, sipColorTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { SIP_LAYOUT } from "../utils/tokens";
import { SipButton } from "./SipButton";
import { SipSegmentedControl } from "./SipChrome";
import { SipEmptyState } from "./SipEmptyState";
import { ShelfCover, ShelfGrid, shelfProgress } from "./ShelfGrid";
import { t } from "../utils/i18n";
import { SipTooltip } from "./SipTooltip";
import { clearPosition, createBookFilter, exposeShelfResults, shelves, shelfViewport } from "./shelfSession";
import { ShelfNotes } from "./ShelfNotes";

const formats = [
  ["all", "全部格式"],
  ["epub", "EPUB"],
  ["pdf", "PDF"],
  ["kindle", "MOBI/AZW3/漫画"],
  ["text", "MD/TXT/HTML"],
] as const;

function formatReadingTime(sec: number): string {
  if (!sec || sec < 60) return "刚开始";
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `已读 ${mins} 分钟`;
  const hrs = (mins / 60).toFixed(1);
  return `已读 ${hrs} 小时`;
}

function formatFileSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function LocalShelfPanel(p: {
  width: () => number;
  selectedId: Signal<string>;
  query: () => string;
  onClearQuery?: () => void;
  formatFilter: Signal<(typeof formats)[number][0]>;
  viewMode: Signal<"grid" | "list">;
  onDiscover: () => void;
  handleImportPicker: () => Promise<void>;
  openBookContextMenu: (book: BookItem, pos: { x: number; y: number }) => void;
}) {
  const activeFilter = computed<"all" | "reading" | "unread" | "finished" | "highlighted">(() => {
    const ch = activeChannel();
    if (ch.mode === "books" && ch.filter) return ch.filter;
    return "all";
  });

  function setStatusFilter(f: "all" | "reading" | "unread" | "finished" | "highlighted") {
    const labels: Record<string, string> = {
      all: "电子书架",
      reading: "在读",
      unread: "未读",
      finished: "已读",
      highlighted: "有划线",
    };
    clearPosition(shelves.local);
    activeChannel.set({ mode: "books", filter: f, label: labels[f] ?? "电子书架" });
  }

  const matching = createBookFilter(books, p.query, b => `${b.title} ${b.author} ${b.fileName ?? ""} ${b.format}`);
  const filteredBooks = computed(() => {
    const sf = activeFilter();
    const ff = p.formatFilter();
    if (sf === "all" && ff === "all") return matching();
    return matching().filter((b) => {
      if (sf === "reading" && b.status !== "reading") return false;
      if (sf === "unread" && b.status !== "unread") return false;
      if (sf === "finished" && b.status !== "finished") return false;
      if (sf === "highlighted" && b.highlightCount <= 0) return false;
      if (ff === "epub" && b.format !== "epub") return false;
      if (ff === "pdf" && b.format !== "pdf") return false;
      if (ff === "kindle" && !["mobi", "azw", "azw3", "fb2", "fbz", "cbz"].includes(b.format)) return false;
      if (ff === "text" && !["md", "txt", "html"].includes(b.format)) return false;
      return true;
    });
  });

  exposeShelfResults(filteredBooks, b => void openBookReader(b.id));
  const viewport = shelfViewport(shelves.local, filteredBooks, b => b.id, () => ({ columns: 1, height: 80 }));
  const heroBooks = computed(() => readingBooks().slice(0, p.width() < 680 ? 1 : 2));

  const selected = computed(() => books().find((b) => b.id === p.selectedId()));

  return (
    <View class="flex-1 flex-row">
      <View class="flex-1 min-w-0">
        <If
          when={
            heroBooks().length > 0 &&
            !p.query().trim() &&
            activeFilter() === "all" &&
            p.formatFilter() === "all" &&
            !selected()
          }
        >
          <View class="flex-row items-center gap-4 mx-6 pt-3 pb-3 border-b border-border">
            <Text class="text-[13px] font-semibold text-foreground">{t("bookshelf.resume")}</Text>
            <Each of={heroBooks()}>
              {(b) => (
                <View class="flex-1 min-w-0 flex-row items-center gap-2 rounded-lg px-2 py-1 hover:bg-muted/60" style={{ maxWidth: 385 }}>
                  <View
                    testID={`shelf-resume-${b().id}`} accessibilityLabel={b().title}
                    onPress={() => void openBookReader(b().id)}
                    onContextMenu={(e) => p.openBookContextMenu(b(), e.pagePosition)}
                    role="button"
                    activeStyle={sipPressStyle(false, 0.985)}
                    style={{ cursor: "pointer", ...sipColorTransition(120) }}
                    class="flex-1 min-w-0 flex-row items-center gap-3 rounded-md"
                  >
                    <ShelfCover book={b()} width={44} />
                    <View class="flex-1 min-w-0 gap-1">
                      <Text class="line-clamp-1 text-[14px] font-semibold text-[#211F1D] dark:text-[#F4F2EE]">
                        {b().title}
                      </Text>
                      <Text class="line-clamp-1 text-[12px] text-muted-foreground">
                        {shelfProgress(b())} · {b().currentChapter || formatReadingTime(b().readingSeconds)}
                      </Text>
                      <View class="h-[3px] bg-muted rounded-full mt-0.5" style={{ maxWidth: 225 }}>
                        <View class="h-[3px] bg-sip-dot rounded-full"
                          style={{ width: `${Math.max(0, Math.min(100, b().progressFraction * 100))}%` }} />
                      </View>
                    </View>
                  </View>
                  <SipButton label="书摘" size="xs" variant="ghost" onPress={() => p.selectedId.set(b().id)} />
                </View>
              )}
            </Each>
          </View>
        </If>
        {/* Filter & Format Strip */}
        <View class="flex-row items-center justify-between flex-wrap px-6 py-4 gap-2">
          <SipSegmentedControl<typeof activeFilter extends () => infer U ? U : string>
            size="sm"
            options={() => [
              { id: "all", label: t("stream.all"), testID: "shelf-status-all" },
              { id: "reading", label: t("bookshelf.reading"), testID: "shelf-status-reading" },
              { id: "unread", label: t("bookshelf.unread"), testID: "shelf-status-unread" },
              { id: "finished", label: t("bookshelf.finished"), testID: "shelf-status-finished" },
              { id: "highlighted", label: t("bookshelf.highlighted"), testID: "shelf-status-highlighted" },
            ]}
            value={activeFilter}
            onChange={(key) => setStatusFilter(key)}
          />

          <View class="flex-row items-center gap-1.5">
            <View
              testID="bookshelf-drop-strip"
              role="button"
              activeStyle={sipPressStyle(false, 0.96)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              onPress={() => void p.handleImportPicker()}
              class="py-1 px-2 rounded-md hover:bg-accent"
            >
              <Text class="text-[11.5px] text-[#817B73] dark:text-[#B8B4AC]">
                {bookAppearance().importMode === "link" ? "拖入以引用" : "拖入书籍即可导入"}
              </Text>
            </View>
            <View
              testID="shelf-formats"
              role="button"
              activeStyle={sipPressStyle(false, 0.96)}
              style={{ cursor: "pointer", ...sipButtonTransition() }}
              class="flex-row items-center gap-1 px-2 py-1 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.06]"
              onPress={(e) =>
                void Menu.popup(
                  formats.map(([key, label]) => ({
                    label,
                    checked: p.formatFilter() === key,
                    onSelect: () => { clearPosition(shelves.local); p.formatFilter.set(key); },
                  })),
                  e.pagePosition,
                )
              }
            >
              <Text class="text-[12px] text-muted-foreground">
                {formats.find(([k]) => p.formatFilter() === k)?.[1]}
              </Text>
              <Ico icon={ChevronDown} size={12} class="text-[#817B73]" />
            </View>
            <View
              testID="shelf-list-toggle"
              accessibilityLabel={t(p.viewMode() === "grid" ? "bookshelf.listView" : "bookshelf.gridView")}
              tooltip={<SipTooltip label={() => t(p.viewMode() === "grid" ? "bookshelf.listView" : "bookshelf.gridView")} />}
              onPress={() => p.viewMode.update((m) => (m === "grid" ? "list" : "grid"))}
              role="button"
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class="ml-1 rounded-md border border-border bg-secondary items-center justify-center hover:bg-accent active:opacity-75"
            >
              <Ico
                icon={p.viewMode() === "grid" ? LayoutList : Columns2}
                size={13.5}
                class="text-muted-foreground"
              />
            </View>
          </View>
        </View>

        {/* Empty State */}
        <If when={filteredBooks().length === 0 && !booksLoading()}>
          <If
            when={books().length > 0}
            else={
              <SipEmptyState
                kind="books"
                title="书架为空"
                hint="拖入或导入 EPUB、PDF、MOBI、Markdown"
              >
                <SipButton
                  label="导入书籍"
                  icon={Upload}
                  size="sm"
                  variant="primary"
                  onPress={() => void p.handleImportPicker()}
                />
                <SipButton
                  label="恢复示例"
                  icon={RefreshCw}
                  size="sm"
                  variant="secondary"
                  onPress={() => void restoreStarterLibrary()}
                />
                <SipButton
                  label="发现好书"
                  icon={Compass}
                  size="sm"
                  variant="secondary"
                  onPress={p.onDiscover}
                />
              </SipEmptyState>
            }
          >
            <SipEmptyState
              kind="books"
              title="没有匹配书籍"
              hint="换个关键词或清除筛选"
            >
              <SipButton
                testID="shelf-reset" label={t("bookshelf.reset")}
                size="sm"
                variant="secondary"
                onPress={() => {
                  p.onClearQuery?.();
                  p.formatFilter.set("all");
                  setStatusFilter("all");
                }}
              />
            </SipEmptyState>
          </If>
        </If>

        <If when={p.viewMode() === "grid" && filteredBooks().length > 0}>
          <ShelfGrid source="local"
            books={filteredBooks()}
            selected={p.selectedId()}
            onMenu={p.openBookContextMenu}
            onOpen={(b) => void openBookReader(b.id)}
            onNotes={(b) => p.selectedId.set(b.id)}
          />
        </If>
        <If when={p.viewMode() === "list" && filteredBooks().length > 0}>
          <List
            class="flex-1"
            smoothWheel
            testID="local-list"
            ref={viewport.attach}
            onLayout={e => viewport.resized(e.bounds.size.height)}
            onScroll={e => viewport.scrolled(e.offset.y)}
            each={filteredBooks()}
            keyExtractor={(b) => b.id}
            estimatedItemSize={80}
            contentStyle={{ paddingHorizontal: 24 }}
          >
            {(b, index) => (
              <View testID={`local-row-${b().id}`} style={{ height: 80 }}
                class={`flex-row items-center gap-2 border-b border-border px-1 ${shelves.local.cursor() === index() || (shelves.local.cursor() < 0 && p.selectedId() === b().id) ? "bg-sip-dot/10" : "hover:bg-muted/50"}`}
                onContextMenu={(e) => p.openBookContextMenu(b(), e.pagePosition)}
              >
                <View
                  class="flex-1 min-w-0 flex-row items-center gap-3"
                  role="button" accessibilityLabel={b().title}
                  testID={`local-open-${b().id}`}
                  accessibilityState={{ selected: shelves.local.cursor() === index() }}
                  activeStyle={sipPressStyle(false, 0.99)}
                  style={{ cursor: "pointer", ...sipColorTransition(120) }}
                  onPress={() => void openBookReader(b().id)}
                >
                  <ShelfCover book={b()} width={38} />
                  <View class="flex-1 min-w-0 gap-1">
                    <Text class="line-clamp-1 text-[13px] font-semibold text-[#211F1D] dark:text-[#F4F2EE]">
                      {b().title}
                    </Text>
                    <Text class="line-clamp-1 text-[11.5px] text-[#817C75] dark:text-[#B9B4AC]">
                      {b().author || "未知作者"} · {b().format.toUpperCase()} · {formatFileSize(b().fileSize)}
                      {b().syncStatus === "cloud_only" ? " · 云端" : b().linkedOnly ? " · 链接引用" : ""}
                    </Text>
                  </View>
                  <Text class="text-[12px] text-muted-foreground">{shelfProgress(b())}</Text>
                </View>
                <SipButton
                  size="xs"
                  variant="ghost"
                  label={() => b().highlightCount + " 划线"}
                  onPress={() => { shelves.local.cursor.set(-1); p.selectedId.set(b().id); }}
                />
                <View
                  role="button"
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  onPress={() => kindleModalBookId.set(b().id)}
                  class="p-1.5 rounded-md hover:bg-accent"
                >
                  <Ico icon={Wifi} size={14} class="text-[#817B73]" />
                </View>
              </View>
            )}
          </List>
        </If>
      </View>
      <If when={selected()}>
        {(b) => <ShelfNotes book={b()} width={p.width()} close={() => p.selectedId.set("")} />}
      </If>
    </View>
  );
}
