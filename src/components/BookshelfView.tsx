/**
 * [INPUT]: 拖放传入完整事件。入库成功后定位本地书籍。desktopFiles 提供本机文件操作文案。ShelfFields 提供查找与切换。shelfSession 在窗口内保留筛选和位置。Popup 在根层显示菜单。SIP_ACCENT 提供品牌橙。本地书库、微信读书状态与 WeReadSettings、LocalShelfPanel、WeReadShelfPanel、DiscoverBooksPanel 和全局 Esc 事件。
 * [OUTPUT]: 同步窗口的可滚动内容填满标题和底栏之间的空间。BookshelfView 以书源标签标识双书架，保留书架状态，提供发现好书与返回、本地导入和文件菜单。
 * [POS]: Dedicated Studio View rendered inside SipShell when activeChannel().mode === "books"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { sipButtonTransition, sipPressStyle } from "../utils/motion";
import { desktopFiles } from "../utils/desktopFiles";
import { isNetBookSourcesEnabled } from "../utils/labs";
import { Popup, popupAnchor } from "./Popup";
import { SIP_ACCENT } from "../utils/tokens";
import { ShelfSearch, ShelfSearchButton, ShelfTabs, createShelfFinder } from "./ShelfFields";
import { localFormat as formatFilter, localView as viewMode, shelfSource, shelves, showImportedBook, updateQuery, type ShelfFinder } from "./shelfSession";
import { cleanup, Clipboard, computed, effect, Scroll, signal, Text, View } from "nsh";
import { WeReadSettings } from "./WeReadSettings";
import { Input } from "nsh/base";
import { Menu, type MenuItem } from "nsh/desktop";
import { sipApi } from "../api/client";
import {
  activeChannel,
  notify,
  escapeDismissTick,
  sidebarVisible,
} from "../store/appStore";
import {
  books,
  bookSourceSummary,
  downloadWebDavBookNow,
  importBooksViaPicker,
  importLocalBookFolder,
  importDroppedBooks,
  type BookDrop,
  kindleModalBookId,
  metaScraperBookId,
  openBookReader,
  openPluginManager,
  openSourceManager,
  releaseLocalBookCache,
  reloadBooks,
  reloadWebDavStatus,
  reloadWeReadStatus,
  removeBookFromLibrary,
  shelfDiscoverOpen,
  updateBookStatusOrMeta,
  webDavBrowserOpen,
  webDavModalOpen,
  webDavStatus,
  webDavSyncing,
  weReadBooks,
  weReadSendBookId,
  weReadStatus,
} from "../store/bookStore";
import type { BookItem } from "../types";
import {
  ArrowLeft,
  BookMarked,
  Check,
  ChevronDown,
  Cloud,
  Compass,
  FolderOpen,
  Ico,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  Upload,
} from "./Icons";
import { SIP_BACKDROP, SIP_LAYOUT } from "../utils/tokens";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipTooltip } from "./SipTooltip";
import { WebDavSettings } from "./WebDavSettings";
import { WeReadShelfPanel } from "./WeReadShelfPanel";

import { DiscoverBooksPanel } from "./DiscoverBooksPanel";
import { LocalShelfPanel } from "./LocalShelfPanel";

export function BookshelfView(p: { register?: (finder: ShelfFinder | null) => void } = {}) {
  const discovering = shelfDiscoverOpen;
  let finder: ShelfFinder | null = null;
  p.register?.({
    focus: () => { if (!discovering()) finder?.focus(); },
    cancel: () => {
      if (discovering()) { discovering.set(false); return true; }
      return !!finder?.cancel();
    },
  });
  cleanup(() => p.register?.(null));
  let lastEscape = escapeDismissTick();
  effect(() => {
    const tick = escapeDismissTick();
    if (tick === lastEscape) return;
    lastEscape = tick;
    discovering.set(false);
  });

  return (
    <View class="flex-1 min-w-0 relative">
      {/* 保留书架布局和滚动位置。发现页打开时，书架不接收输入。 */}
      <View class="flex-1" style={{ visibility: discovering() ? "hidden" : "visible" }}>
        <ShelfContent register={controller => { finder = controller; }} onDiscover={() => discovering.set(true)} />
      </View>
      <If when={discovering()}>
        <View testID="shelf-discovery" class="absolute inset-0 bg-background">
          <View
            desktop={{ windowDrag: true }}
            class="flex-row items-center gap-4 border-b border-border"
            style={{ height: SIP_LAYOUT.TOP_BAR_H, paddingLeft: sidebarVisible() ? 16 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT }}
          >
            <SipButton testID="shelf-discovery-back" icon={ArrowLeft} label="返回书架"
              size="sm" variant="ghost" onPress={() => discovering.set(false)} />
            <View class="h-4 w-px bg-border" />
            <Text class="text-[14.5px] font-semibold text-foreground">发现好书</Text>
          </View>
          <Scroll smoothWheel testID="shelf-discovery-scroll" class="flex-1" contentClass="px-6 pt-5 pb-16 items-center">
            <View class="w-full" style={{ maxWidth: 1060 }}>
              <DiscoverBooksPanel />
            </View>
          </Scroll>
        </View>
      </If>
    </View>
  );
}

function ShelfContent(props: { onDiscover: () => void; register: (f: ShelfFinder) => void }) {
  const options = signal(false);
  let lastClose=escapeDismissTick();
  effect(()=>{
    const tick=escapeDismissTick();
    if(tick!==lastClose){
      lastClose=tick;
      options.set(false);
      importMenuOpen.set(false);
      editingBook.set(null);
      confirmDeleteBook.set(null);
    }
  });
  const width=signal(1100);
  const selectedId = shelves.local.notes;
  const importing = signal(false);
  const dragOver = signal(false);
  const importMenuOpenAnchor = popupAnchor();
  const importMenuOpen = signal(false);

  if (!weReadStatus()) {
    void reloadWeReadStatus();
  }
  if (!webDavStatus()) {
    void reloadWebDavStatus();
  }
  const hasWebDav = computed(
    () => Boolean(webDavStatus()?.configured && webDavStatus()?.config.enabled)
  );
  const hasWeReadShelf = computed(
    () => Boolean(weReadStatus()?.configured) || weReadBooks().length > 0
  );

  const shelfTab = () => hasWeReadShelf() ? shelfSource() : "local";
  const compact = () => width() < (sidebarVisible() ? 740 : 810);
  const inline = () => width() >= (sidebarVisible() ? 940 : 1010);
  const finder = createShelfFinder(shelfTab);
  props.register({
    focus: () => { if (!editingBook() && !confirmDeleteBook()) finder.focus(); },
    cancel: () => !editingBook() && !confirmDeleteBook() && finder.cancel(),
  });

  // Inline custom dialogs (strictly no native alert/confirm/prompt)
  const editingBook = signal<BookItem | null>(null);
  const editTitle = signal("");
  const editAuthor = signal("");
  const confirmDeleteBook = signal<BookItem | null>(null);
  const deleteFileToo = signal(false);

  function discover() {
    importMenuOpen.set(false);
    props.onDiscover();
  }

  async function handleImportPicker(folder = false) {
    if (importing()) return;
    importing.set(true);
    try {
      if (folder) await importLocalBookFolder();
      else await importBooksViaPicker();
    } finally {
      importing.set(false);
    }
  }

  let drops = Promise.resolve();
  function handleFileDrop(drop: BookDrop) {
    dragOver.set(false);
    drops = drops.then(async () => {
      importing.set(true);
      try {
        const { firstBook } = await importDroppedBooks(drop);
        if (!firstBook) return;
        const channel = activeChannel();
        if (channel.mode === "books" && channel.filter && channel.filter !== "all") {
          activeChannel.set({ mode: "books", filter: "all", label: "电子书架" });
        }
        showImportedBook(books().findIndex((b) => b.id === firstBook.id));
      } finally {
        importing.set(false);
      }
    }).catch((e) => notify(`导入失败：${String(e)}`, "error"));
  }

  async function handleExportNote(book: BookItem) {
    try {
      const res = await sipApi.exportBookReadingNote(book.id);
      await Clipboard.write({ text: res.markdown });
      notify(`已复制《${book.title}》Markdown 阅读笔记`);
    } catch (e) {
      notify(`导出笔记失败：${String(e)}`, "error");
    }
  }

  function openBookContextMenu(book: BookItem, pos: { x: number; y: number }) {
    const items: MenuItem[] = [
      { label: "打开阅读", onSelect: () => void openBookReader(book.id) },
      { label: "查看本书划线", onSelect: () => selectedId.set(book.id) },
      { label: "复制 Markdown 阅读笔记", onSelect: () => void handleExportNote(book) },
      { type: "separator" },
      {
        label: "标记为「在读」",
        checked: book.status === "reading",
        onSelect: () => void updateBookStatusOrMeta(book.id, { status: "reading" }),
      },
      {
        label: "标记为「已读」",
        checked: book.status === "finished",
        onSelect: () => void updateBookStatusOrMeta(book.id, { status: "finished" }),
      },
      {
        label: "标记为「未读」",
        checked: book.status === "unread",
        onSelect: () => void updateBookStatusOrMeta(book.id, { status: "unread" }),
      },
      { type: "separator" },
      {
        label: "查找封面和作者…",
        onSelect: () => metaScraperBookId.set(book.id),
      },
      {
        label: "编辑书名与作者…",
        onSelect: () => {
          editingBook.set(book);
          editTitle.set(book.title);
          editAuthor.set(book.author);
        },
      },
      {
        label: "Kindle 推送与同步…",
        onSelect: () => kindleModalBookId.set(book.id),
      },
      ...(["epub", "pdf", "mobi", "azw3", "txt"].includes((book.format || "").toLowerCase())
        ? [
            {
              label: "发送到微信读书…",
              onSelect: () => weReadSendBookId.set(book.id),
            },
          ]
        : []),
      ...(book.syncStatus === "cloud_only"
        ? [
            {
              label: "从 WebDAV 下载到本地",
              onSelect: () => void downloadWebDavBookNow(book),
            },
          ]
        : [
            ...(book.remotePath && !book.isStarter
              ? [
                  {
                    label: "释放本地缓存（保留云端）",
                    onSelect: () => void releaseLocalBookCache(book),
                  },
                ]
              : []),
            ...(book.filePath
              ? [
                  {
                    label: `${desktopFiles.reveal}原件`,
                    onSelect: () => void sipApi.openSystemPath(book.filePath),
                  },
                ]
              : []),
          ]),
      { type: "separator" },
      {
        label: "从书架移除…",
        onSelect: () => {
          deleteFileToo.set(false);
          confirmDeleteBook.set(book);
        },
      },
    ];
    void Menu.popup(items, pos);
  }

  return (
    <View
      testID="bookshelf-view"
      onLayout={e=>{if(e.bounds.size.width>0)width.set(e.bounds.size.width)}}
      onFileDragEnter={() => dragOver.set(true)}
      onFileDragLeave={() => dragOver.set(false)}
      onFileDrop={(e) => void handleFileDrop(e)}
      class="flex-1 bg-background flex-col overflow-hidden relative"
    >
      {/* Unified 48px Calm Bookshelf Header (Apple Books / Things 3 density) */}
      <View
        desktop={{ windowDrag: true }}
        class="flex-row items-center justify-between px-6 border-b border-border bg-background"
        style={{
          height: SIP_LAYOUT.TOP_BAR_H,
          paddingLeft: sidebarVisible() ? 24 : SIP_LAYOUT.TRAFFIC_LIGHT_SAFE_LEFT,
        }}
      >
        <View class="flex-row items-center gap-2.5">
          <View
            testID="shelf-sidebar-toggle"
            onPress={() => sidebarVisible.update((v) => !v)}
            role="button"
            accessibilityLabel={sidebarVisible() ? "收起侧栏" : "展开侧栏"}
            tooltip={<SipTooltip label={() => (sidebarVisible() ? "收起侧栏" : "展开侧栏")} />}
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
          >
            <Ico
              icon={sidebarVisible() ? PanelLeftClose : PanelLeftOpen}
              size={15}
              class="text-muted-foreground"
            />
          </View>
          <ShelfTabs cloud={hasWeReadShelf} source={shelfTab} compact={compact} />
        </View>

        <View class="flex-row items-center gap-1.5">
          <If when={inline() && finder.visible()} else={<ShelfSearchButton finder={finder} />}>
            <View style={{ width: 248 }}>
              <ShelfSearch finder={finder} />
            </View>
          </If>

          <View
            testID="shelf-discover" accessibilityLabel="发现好书" tooltip={<SipTooltip label="发现好书" />}
            onPress={discover}
            role="button"
            style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H }}
            class="flex-row items-center gap-1.5 rounded-md px-2.5 hover:bg-accent active:opacity-75"
          >
            <Ico icon={Compass} size={13.5} class="text-muted-foreground" />
            <If when={!compact()}><Text class="text-[12.5px] font-medium text-muted-foreground">发现好书</Text></If>
          </View>

          {/* 本地导入与批量操作 */}
          <View class="flex-row items-center">
            <SipButton
              label="导入书籍"
              loadingLabel="导入中…"
              size="sm"
              loading={() => importing()}
              icon={FolderOpen}
              variant="primary"
              onPress={() => {
                importMenuOpen.set(false);
                void handleImportPicker();
              }}
            />
            <View ref={importMenuOpenAnchor.ref}
              testID="bookshelf-import-more-btn"
              onPress={() => importMenuOpen.update((v) => !v)}
              role="button"
              accessibilityLabel="更多导入选项"
              tooltip={<SipTooltip label="更多导入与同步选项" disabled={importMenuOpen} />}
              style={{ cursor: "pointer", height: SIP_LAYOUT.TOOLBAR_BTN_H, width: SIP_LAYOUT.TOOLBAR_BTN_H }}
              class={
                importMenuOpen()
                  ? "ml-1 items-center justify-center rounded-md border border-border bg-accent"
                  : "ml-1 items-center justify-center rounded-md border border-border hover:bg-accent active:opacity-75"
              }
            >
              <Ico icon={ChevronDown} size={13} class="text-muted-foreground" />
            </View>
          </View>
        </View>
      </View>

      <If when={!inline() && finder.visible()}>
        <View class="px-5 pt-3 pb-0.5">
          <ShelfSearch finder={finder} />
        </View>
      </If>

      {/* Simplified Import & Sync Popover (2 groups, single-line rows) */}
      <If when={importMenuOpen()}>
        <Popup anchor={importMenuOpenAnchor} close={() => importMenuOpen.set(false)}>
          <View
            class="rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-xl"
            style={{ width: 224 }}
          >
            <View
              testID="shelf-import-folder"
              onPress={() => {
                importMenuOpen.set(false);
                void handleImportPicker(true);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={FolderOpen} size={13.5} class="text-muted-foreground" />
              <Text class="text-[12.5px] text-foreground">导入文件夹…</Text>
            </View>
            <View
              testID="shelf-import-external-plugins"
              onPress={() => {
                importMenuOpen.set(false);
                openPluginManager();
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={Layers} size={13.5} class="text-muted-foreground" />
              <Text class="text-[12.5px] text-foreground">外部书库与插件…</Text>
            </View>
            <If when={isNetBookSourcesEnabled()}>
              <View
                testID="shelf-import-book-sources"
                onPress={() => {
                  importMenuOpen.set(false);
                  openSourceManager();
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center justify-between gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
              >
                <View class="flex-row items-center gap-2">
                  <Ico icon={Layers} size={13.5} class="text-sip-accent" />
                  <Text class="text-[12.5px] text-foreground">网络书源…</Text>
                </View>
                <If when={bookSourceSummary().total > 0}>
                  <Text class="text-[11px] text-muted-foreground">
                    {bookSourceSummary().total} 个
                  </Text>
                </If>
              </View>
            </If>
            <If when={hasWebDav()}>
              <View
                testID="shelf-webdav-browse"
                onPress={() => {
                  importMenuOpen.set(false);
                  webDavBrowserOpen.set(true);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
              >
                <Ico icon={FolderOpen} size={13.5} class={SIP_ACCENT.icon} />
                <Text class="text-[12.5px] text-foreground">从云端挑书…</Text>
              </View>
            </If>
            <View class="h-px bg-border my-1 mx-2" />
            <View
              testID="shelf-webdav-menu"
              onPress={() => {
                importMenuOpen.set(false);
                webDavModalOpen.set(true);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={Cloud} size={13.5} class="text-muted-foreground" />
              <Text class="text-[12.5px] text-foreground">
                {hasWebDav() ? "云同步…" : "开启云同步…"}
              </Text>
            </View>
            <View
              onPress={() => {
                importMenuOpen.set(false);
                options.set(true);
              }}
              role="button"
              style={{ cursor: "pointer" }}
              class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-black/[0.045] dark:hover:bg-white/[0.07] active:opacity-75"
            >
              <Ico icon={BookMarked} size={13.5} class={SIP_ACCENT.icon} />
              <Text class="text-[12.5px] text-foreground">微信读书同步…</Text>
            </View>
          </View>
        </Popup>
      </If>

      <If when={webDavModalOpen()}>
        <SipDialog
          testID="webdav-modal"
          size="lg"
          title="书籍云同步"
          bodyClass="p-0"
          onClose={() => webDavModalOpen.set(false)}
          closeDisabled={webDavSyncing}
          footerRight={
            <SipButton
              testID="webdav-modal-close"
              label="完成"
              variant="secondary"
              disabled={webDavSyncing}
              onPress={() => webDavModalOpen.set(false)}
            />
          }
        >
          <Scroll style={{ maxHeight: 540 }} contentClass="p-5">
            <WebDavSettings inDialog />
          </Scroll>
        </SipDialog>
      </If>

      <If when={options()}>
        <SipDialog
          testID="weread-settings-dialog"
          width={660}
          height={592}
          maxWidth="92%"
          title="微信读书同步与书架"
          bodyClass="flex-1 min-h-0 p-0"
          onClose={() => options.set(false)}
          footerRight={
            <SipButton
              testID="wr-close"
              variant="primary"
              label="返回书架"
              onPress={() => options.set(false)}
            />
          }
        >
          <Scroll testID="shelf-sync-body" smoothWheel class="flex-1" contentClass="p-5">
            <WeReadSettings />
          </Scroll>
        </SipDialog>
      </If>
      {/* Dual-Shelf Body: Dedicated WeRead Cloud Shelf Tab OR Local Readable Bookshelf */}
      <If
        when={shelfTab() === "weread" && hasWeReadShelf()}
        else={
          <LocalShelfPanel width={width} selectedId={selectedId} query={shelves.local.query} onClearQuery={() => updateQuery(shelves.local, "")} formatFilter={formatFilter} viewMode={viewMode}
            onDiscover={discover} handleImportPicker={() => handleImportPicker()} openBookContextMenu={openBookContextMenu}/>
        }
      >
        <WeReadShelfPanel query={shelves.weread.query} settings={()=>options.set(true)} />
      </If>

      {/* Active Finder Drag Overlay (Zero Layout Shift) */}
      <If when={dragOver()}>
        <View
          class="absolute inset-4 rounded-2xl border-2 border-sip-dot dark:border-[#FFA45C] bg-[#FAF8F4]/95 dark:bg-[#181715]/95 items-center justify-center gap-3 z-40"
        >
          <View class="w-12 h-12 rounded-2xl bg-sip-dot/10 items-center justify-center">
            <Ico icon={Upload} size={22} class={SIP_ACCENT.icon} />
          </View>
          <Text class="text-[16px] font-semibold text-foreground">
            松开即可导入到 Sip 本地书架
          </Text>
          <Text class="text-[12.5px] text-muted-foreground">
            可同时拖入多本 · EPUB、PDF、Kindle、FB2、CBZ、Markdown、TXT、HTML、DOCX、ODT、RTF
          </Text>
        </View>
      </If>

      {/* Custom Edit Metadata Dialog */}
      <If when={Boolean(editingBook())}>
        <View
          onPress={() => editingBook.set(null)}
          class="absolute inset-0 bg-black/40 items-center justify-center p-6"
        >
          <View
            onPress={() => {}}
            class="w-full max-w-[420px] rounded-2xl border border-border bg-card p-5 gap-3.5 shadow-2xl"
          >
            <Text class="text-[15px] font-semibold text-foreground">
              编辑书目信息
            </Text>
            <View class="gap-1.5">
              <Text class="text-[12px] text-muted-foreground">书名</Text>
              <Input
                value={editTitle()}
                onChange={(e) => { const v = e.value; editTitle.set(v) }}
                class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[13px] text-foreground"
              />
            </View>
            <View class="gap-1.5">
              <Text class="text-[12px] text-muted-foreground">作者</Text>
              <Input
                value={editAuthor()}
                onChange={(e) => { const v = e.value; editAuthor.set(v) }}
                class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[13px] text-foreground"
              />
            </View>
            <View class="flex-row justify-end gap-2 mt-1">
              <SipButton label="取消" variant="secondary" onPress={() => editingBook.set(null)} />
              <SipButton
                label="保存"
                variant="primary"
                onPress={() => {
                  const b = editingBook();
                  if (b) {
                    void updateBookStatusOrMeta(b.id, {
                      title: editTitle().trim(),
                      author: editAuthor().trim(),
                    });
                  }
                  editingBook.set(null);
                }}
              />
            </View>
          </View>
        </View>
      </If>

      {/* Custom Remove Confirmation Dialog */}
      <If when={Boolean(confirmDeleteBook())}>
        <View
          onPress={() => confirmDeleteBook.set(null)}
          class="absolute inset-0 bg-black/40 items-center justify-center p-6"
        >
          <View
            onPress={() => {}}
            class="w-full max-w-[420px] rounded-2xl border border-border bg-card p-5 gap-3.5 shadow-2xl"
          >
            <Text class="text-[15px] font-semibold text-foreground">
              从书架移除《{confirmDeleteBook()?.title}》？
            </Text>
            <Text class="text-[12.5px] leading-[19px] text-muted-foreground">
              阅读进度、书签和本书对话记录会被清除；已摘录到「金句笔记库」的划线仍会保留。
            </Text>
            <If when={!confirmDeleteBook()?.linkedOnly && !confirmDeleteBook()?.isStarter}>
              <View
                onPress={() => deleteFileToo.update((v) => !v)}
                role="button"
                activeStyle={sipPressStyle(false, 0.98)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class="flex-row items-center gap-2 py-1 px-1 -ml-1 rounded-md hover:bg-accent"
              >
                <View
                  class={
                    deleteFileToo()
                      ? "w-4 h-4 rounded bg-sip-dot items-center justify-center"
                      : "w-4 h-4 rounded border border-[#B5B1AA]"
                  }
                >
                  <If when={deleteFileToo()}>
                    <Ico icon={Check} size={11} class="text-white" />
                  </If>
                </View>
                <Text class="text-[12.5px] text-muted-foreground">
                  同时删除 Sip 托管目录中的书籍副本
                </Text>
              </View>
            </If>
            <View class="flex-row justify-end gap-2 mt-1">
              <SipButton label="取消" variant="ghost" onPress={() => confirmDeleteBook.set(null)} />
              <SipButton
                label="确认移除"
                variant="danger"
                onPress={() => {
                  const b = confirmDeleteBook();
                  if (b) void removeBookFromLibrary(b.id, deleteFileToo());
                  confirmDeleteBook.set(null);
                }}
              />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
