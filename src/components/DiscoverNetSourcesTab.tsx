/**
 * [INPUT]: sipApi, bookStore (bookServer, bookSourceSummary, openBookReader, openSourceManager, reloadBooks, reloadBookSources, sourceManagerOpen), Popup, ShelfJacket, SipButton, SipSpinner, Icons
 * [OUTPUT]: exports NetBookCover, NetSearchResultsPanel (reusable federated deduplicated search results + no-piracy empty-source onboarding), and DiscoverNetSourcesTab (calm editorial browse/rankings view with source/category Popup pickers)
 * [POS]: Network book source search results and browse panel consumed by DiscoverBooksPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Image, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import {
  bookServer,
  bookSourceSummary,
  openBookReader,
  openSourceManager,
  reloadBooks,
  reloadBookSources,
  sourceManagerOpen,
} from "../store/bookStore";
import type {
  LegadoExploreSource,
  LegadoSearchCandidate,
  LegadoSearchGroup,
} from "../types";
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronDown,
  Ico,
  Layers,
  RefreshCw,
} from "./Icons";
import { Popup, popupAnchor } from "./Popup";
import { ShelfJacket } from "./ShelfJacket";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";

const MAX_INLINE_CATS = 7;

function friendlyExploreError(err: unknown): string {
  const msg = String(err || "").trim();
  if (/verify|403|cloudflare|验证|challenge/i.test(msg)) {
    return "该书源需要完成一次站点验证后才能查看榜单";
  }
  if (/未配置|规则|rule/i.test(msg)) {
    return "该书源暂未配置可用的发现榜单规则";
  }
  if (/timeout|connect|dns|network|reset|empty reply|502|503|504|无法连接/i.test(msg)) {
    return "该书源暂时无法连接";
  }
  return msg ? `暂时无法加载榜单：${msg}` : "该书源暂时无法连接";
}

function resolveNetCoverSrc(coverUrl?: string, sourceUrl?: string): string {
  const raw = (coverUrl || "").trim();
  if (!/^https?:\/\//i.test(raw)) return "";
  const srv = bookServer();
  if (!srv) return raw;
  return `${srv.baseUrl}/img-proxy?url=${encodeURIComponent(raw)}&ref=${encodeURIComponent(sourceUrl || "")}&token=${encodeURIComponent(srv.token)}`;
}

export function NetBookCover(p: {
  id: string;
  coverUrl?: string;
  sourceUrl?: string;
  title: string;
  author: string;
  width?: number;
}) {
  const width = () => p.width ?? 48;
  const height = () => Math.round(width() * 1.4);
  const failed = signal("");
  const imgSrc = computed(() => resolveNetCoverSrc(p.coverUrl, p.sourceUrl));

  return (
    <View
      class="rounded-md overflow-hidden bg-muted relative border border-border/60"
      style={{ width: width(), height: height(), flexShrink: 0 }}
    >
      <If
        when={Boolean(imgSrc()) && failed() !== imgSrc()}
        else={
          <ShelfJacket
            id={p.id}
            width={width()}
            title={p.title}
            author={p.author}
          />
        }
      >
        <Image
          fadeDuration={0}
          onError={() => failed.set(imgSrc())}
          src={imgSrc()}
          style={{ width: width(), height: height() }}
          class="object-cover"
        />
      </If>
    </View>
  );
}

export function NetSearchResultsPanel(p: {
  query: () => string;
  phase: () => "idle" | "pending" | "done" | "failed";
  searchedCount: () => number;
  error: () => string;
  groups: () => LegadoSearchGroup[];
  addingKey: () => string | null;
  addedMap: () => Record<string, string>;
  onAdd: (key: string, cand: LegadoSearchCandidate) => void;
  openingKey?: () => string | null;
  onOpen?: (key: string, cand: LegadoSearchCandidate, existingId?: string | null) => void;
  onRetry: () => void;
}) {
  const expandedKey = signal<string | null>(null);

  return (
    <View class="gap-2">
      <If when={bookSourceSummary().total === 0}>
        <View
          testID="net-search-no-sources"
          class="rounded-2xl border border-border bg-secondary/40 px-6 py-8 gap-3"
        >
          <View class="flex-row items-start gap-3">
            <View
              class="w-9 h-9 rounded-xl bg-card border border-border items-center justify-center"
              style={{ flexShrink: 0 }}
            >
              <Ico icon={Layers} size={16} class="text-sip-accent" />
            </View>
            <View class="flex-1 min-w-0 gap-1">
              <Text class="text-[13.5px] font-semibold text-foreground">
                添加你的网络书源，搜更多书
              </Text>
              <Text class="text-[12px] leading-[19px] text-muted-foreground">
                Sip 不内置盗版资源；导入你自己的网络书源（兼容 Legado / 阅读规则）后，搜书即可跨源检索、一键加入书架并支持离线缓存或导出 EPUB。
              </Text>
            </View>
          </View>
          <View class="flex-row items-center gap-2 pl-12">
            <SipButton
              label="添加网络书源"
              size="sm"
              variant="primary"
              icon={Layers}
              onPress={openSourceManager}
            />
          </View>
        </View>
      </If>

      <If when={bookSourceSummary().total > 0}>
        <If when={p.phase() === "pending"}>
          <View class="flex-row items-center gap-2 py-8 justify-center rounded-2xl border border-border bg-card">
            <SipSpinner size={15} />
            <Text class="text-[12.5px] text-muted-foreground">
              正在并发搜索书源并按书名去重…
            </Text>
          </View>
        </If>

        <If when={p.phase() === "failed"}>
          <View class="py-8 px-5 items-center justify-center rounded-2xl border border-border bg-card gap-2.5">
            <Ico icon={AlertCircle} size={18} class="text-muted-foreground" />
            <Text class="text-[13px] font-medium text-foreground">
              跨源搜索失败
            </Text>
            <Text class="text-[12px] text-muted-foreground text-center">
              {p.error() || "请检查网络连接或打开「管理书源」测速后重试"}
            </Text>
            <View class="flex-row items-center gap-2 mt-0.5">
              <SipButton
                testID="net-search-retry"
                label="重试"
                size="sm"
                variant="primary"
                icon={RefreshCw}
                onPress={p.onRetry}
              />
              <SipButton
                label="管理书源"
                size="sm"
                variant="secondary"
                onPress={openSourceManager}
              />
            </View>
          </View>
        </If>

        <If when={p.phase() === "done" && p.groups().length === 0}>
          <View class="py-8 px-5 items-center justify-center rounded-2xl border border-border bg-card gap-2">
            <Text class="text-[13px] font-medium text-foreground">
              未命中「{p.query().trim()}」相关书籍
            </Text>
            <Text class="text-[12px] text-muted-foreground text-center">
              已检索 {p.searchedCount()} 个可用书源，可尝试缩短书名或打开「管理书源」测速验证。
            </Text>
            <SipButton
              label="管理并测速书源"
              size="sm"
              variant="secondary"
              onPress={openSourceManager}
            />
          </View>
        </If>

        <If when={p.phase() !== "pending" && p.phase() !== "failed" && p.groups().length > 0}>
          <View class="rounded-2xl border border-border overflow-hidden bg-card">
            <Each of={p.groups()}>
              {(g) => {
                const libId = () => p.addedMap()[g().key] || g().inLibraryBookId || "";
                const isExp = () => expandedKey() === g().key;
                const best = () => g().sources[0];
                return (
                  <View class="border-b border-border">
                    <View class="flex-row items-center gap-3.5 px-4 py-3 hover:bg-accent">
                      <View
                        role="button"
                        onPress={() => {
                          const b = best();
                          if (!b) return;
                          if (p.onOpen) p.onOpen(g().key, b, libId());
                          else if (libId()) void openBookReader(libId());
                          else p.onAdd(g().key, b);
                        }}
                        style={{ cursor: "pointer" }}
                        class="flex-1 min-w-0 flex-row items-center gap-3.5 active:opacity-80"
                      >
                        <NetBookCover
                          id={g().key}
                          coverUrl={g().coverUrl}
                          sourceUrl={best()?.sourceUrl}
                          title={g().title}
                          author={g().author}
                          width={48}
                        />
                        <View class="flex-1 min-w-0 gap-0.5">
                          <View class="flex-row items-center gap-2 min-w-0">
                            <Text class="text-[13.5px] font-semibold text-foreground line-clamp-1" style={{ flexShrink: 1 }}>
                              {g().title}
                            </Text>
                            <If when={Boolean(g().kind)}>
                              <Text
                                class="text-[10.5px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground"
                                style={{ flexShrink: 0 }}
                              >
                                {g().kind}
                              </Text>
                            </If>
                          </View>
                          <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                            {[
                              g().author || "未知作者",
                              g().wordCount,
                              g().lastChapter,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </Text>
                          <If when={Boolean(g().intro)}>
                            <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                              {g().intro}
                            </Text>
                          </If>
                        </View>
                      </View>
                      <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                        <View
                          role="button"
                          onPress={() => expandedKey.set(isExp() ? null : g().key)}
                          style={{ cursor: "pointer", flexShrink: 0 }}
                          class="px-2 py-1 rounded-md bg-secondary hover:bg-muted active:opacity-75"
                        >
                          <Text class="text-[10.5px] text-muted-foreground">
                            {g().sources.length} 源 {isExp() ? "▴" : "▾"}
                          </Text>
                        </View>
                        <If
                          when={Boolean(libId())}
                          else={
                            <>
                              <SipButton
                                label="+ 书架"
                                loadingLabel="入架…"
                                loading={() => p.addingKey() === g().key}
                                size="xs"
                                variant="secondary"
                                onPress={() => {
                                  const b = best();
                                  if (b) p.onAdd(g().key, b);
                                }}
                              />
                              <SipButton
                                label="立即阅读"
                                loadingLabel="打开中…"
                                loading={() => (p.openingKey?.() ?? null) === g().key}
                                size="sm"
                                variant="primary"
                                onPress={() => {
                                  const b = best();
                                  if (!b) return;
                                  if (p.onOpen) p.onOpen(g().key, b);
                                  else p.onAdd(g().key, b);
                                }}
                              />
                            </>
                          }
                        >
                          <SipButton
                            label="打开阅读"
                            size="sm"
                            variant="secondary"
                            icon={BookOpen}
                            onPress={() => void openBookReader(libId())}
                          />
                        </If>
                      </View>
                    </View>

                    <If when={isExp()}>
                      <View class="px-4 pb-3 pt-1 bg-muted/40 gap-1">
                        <Each of={g().sources}>
                          {(s) => (
                            <View class="flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-card">
                              <View class="flex-1 min-w-0 flex-row items-center gap-2">
                                <Text class="text-[12px] font-medium text-foreground" style={{ flexShrink: 0 }}>
                                  {s().sourceName}
                                </Text>
                                <Text
                                  class="text-[11px] text-emerald-700 dark:text-emerald-400"
                                  style={{ flexShrink: 0 }}
                                >
                                  {s().latencyMs}ms
                                </Text>
                                <Text class="text-[11px] text-muted-foreground line-clamp-1 flex-1 min-w-0">
                                  {s().lastChapter}
                                </Text>
                              </View>
                              <View style={{ flexShrink: 0 }}>
                                <SipButton
                                  label="以此源入架"
                                  loadingLabel="入架中…"
                                  loading={() => p.addingKey() === `${g().key}:${s().sourceUrl}`}
                                  size="xs"
                                  variant="secondary"
                                  onPress={() => p.onAdd(`${g().key}:${s().sourceUrl}`, s())}
                                />
                              </View>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </If>
    </View>
  );
}

export function DiscoverNetSourcesTab() {
  const addingKey = signal<string | null>(null);
  const addedMap = signal<Record<string, string>>({});

  const exploreSources = signal<LegadoExploreSource[]>([]);
  const hiddenVerifyCount = signal(0);
  const activeExploreUrl = signal("");
  const activeCatIdx = signal(0);
  const exploreBooks = signal<LegadoSearchCandidate[]>([]);
  const exploreLoading = signal(false);
  const exploreError = signal("");
  const exploreNeedsVerify = signal(false);
  const exploreLoadSeq = signal(0);

  const sourceMenuOpen = signal(false);
  const sourceMenuAnchor = popupAnchor();
  const moreCatsOpen = signal(false);
  const moreCatsAnchor = popupAnchor();

  async function refreshExplore(opts?: { autoSkipOnInitial?: boolean }) {
    await reloadBookSources();
    try {
      const ex = await sipApi.listExploreBookSources();
      exploreSources.set(ex.sources);
      hiddenVerifyCount.set(ex.hiddenVerifyCount ?? 0);
      if (!ex.sources.length) {
        activeExploreUrl.set("");
        exploreBooks.set([]);
        exploreError.set("");
        return;
      }
      const currentStillExists = ex.sources.some(
        (s) => s.sourceUrl === activeExploreUrl()
      );
      if (!currentStillExists || opts?.autoSkipOnInitial) {
        const first = ex.sources[0];
        activeExploreUrl.set(first.sourceUrl);
        activeCatIdx.set(0);
        if (first.categories.length) {
          void loadExploreBooks(first.sourceUrl, first.categories[0].url, {
            autoSkipOnEmpty: Boolean(opts?.autoSkipOnInitial),
          });
        }
      }
    } catch {
      exploreSources.set([]);
      exploreBooks.set([]);
      exploreError.set("读取书源榜单列表失败，请打开管理书源重试");
    }
  }

  void refreshExplore({ autoSkipOnInitial: true });

  // Refresh explore rankings after closing the BookSourceManagerModal
  let wasManagerOpen = sourceManagerOpen();
  effect(() => {
    const isOpen = sourceManagerOpen();
    if (wasManagerOpen && !isOpen) {
      void refreshExplore({ autoSkipOnInitial: exploreBooks().length === 0 });
    }
    wasManagerOpen = isOpen;
  });

  async function loadExploreBooks(
    sourceUrl: string,
    categoryUrl: string,
    opts?: { autoSkipOnEmpty?: boolean }
  ) {
    const seq = exploreLoadSeq() + 1;
    exploreLoadSeq.set(seq);
    exploreLoading.set(true);
    exploreError.set("");
    exploreNeedsVerify.set(false);

    const sources = exploreSources();
    const candidates: { src: LegadoExploreSource; catUrl: string }[] = [
      {
        src:
          sources.find((s) => s.sourceUrl === sourceUrl) ?? {
            sourceUrl,
            name: "",
            needsVerify: false,
            categories: [{ title: "", url: categoryUrl }],
          },
        catUrl: categoryUrl,
      },
    ];

    if (opts?.autoSkipOnEmpty && sources.length > 1) {
      const rest = sources
        .filter((s) => s.sourceUrl !== sourceUrl && s.categories.length > 0)
        .sort((a, b) => Number(a.needsVerify) - Number(b.needsVerify))
        .slice(0, 3);
      for (const s of rest) {
        candidates.push({ src: s, catUrl: s.categories[0].url });
      }
    }

    let lastErr = "";
    let lastVerify = false;
    try {
      for (let i = 0; i < candidates.length; i++) {
        if (exploreLoadSeq() !== seq) return;
        const cand = candidates[i];
        try {
          const res = await sipApi.fetchExploreBooks(
            cand.src.sourceUrl,
            cand.catUrl,
            1
          );
          if (exploreLoadSeq() !== seq) return;
          if (res.books.length > 0) {
            if (i > 0) {
              activeExploreUrl.set(cand.src.sourceUrl);
              activeCatIdx.set(0);
            }
            exploreBooks.set(res.books);
            exploreError.set("");
            exploreNeedsVerify.set(false);
            return;
          }
          lastErr = "该分类暂未解析到书目，可尝试切换其他分类或书源";
          lastVerify = Boolean(cand.src.needsVerify);
        } catch (e) {
          if (exploreLoadSeq() !== seq) return;
          const raw = String(e || "");
          lastVerify =
            Boolean(cand.src.needsVerify) ||
            /verify|403|cloudflare|验证|challenge/i.test(raw);
          lastErr = friendlyExploreError(e);
        }
      }
      if (exploreLoadSeq() !== seq) return;
      exploreBooks.set([]);
      exploreNeedsVerify.set(lastVerify);
      exploreError.set(
        lastErr || "该分类暂未解析到书目，可尝试切换其他分类或书源"
      );
    } finally {
      if (exploreLoadSeq() === seq) {
        exploreLoading.set(false);
      }
    }
  }

  function switchExploreSource(es: LegadoExploreSource) {
    sourceMenuOpen.set(false);
    moreCatsOpen.set(false);
    activeExploreUrl.set(es.sourceUrl);
    activeCatIdx.set(0);
    if (es.categories.length) {
      void loadExploreBooks(es.sourceUrl, es.categories[0].url);
    }
  }

  function switchToNextExploreSource() {
    const list = exploreSources();
    if (list.length <= 1) return;
    const curIdx = list.findIndex((s) => s.sourceUrl === activeExploreUrl());
    switchExploreSource(list[(curIdx + 1) % list.length]);
  }

  const openingKey = signal<string | null>(null);

  async function addCandidate(key: string, cand: LegadoSearchCandidate) {
    if (addingKey() || openingKey()) return;
    addingKey.set(key);
    try {
      const res = await sipApi.addBookFromSource({
        sourceUrl: cand.sourceUrl,
        bookUrl: cand.bookUrl,
        title: cand.name,
        author: cand.author,
        intro: cand.intro,
        coverUrl: cand.coverUrl,
      });
      addedMap.update((m) => ({ ...m, [key]: res.bookId }));
      await reloadBooks();
      if (res.autoSwitchedFrom) {
        notify(`原榜单链接已失效，已自动从「${res.sourceName || "其他书源"}」加入《${res.title}》（${res.chapterCount} 章）`);
      } else {
        notify(`✓ 《${res.title}》已加入书架（${res.chapterCount} 章）`);
      }
    } catch (e) {
      notify(`加入书架失败：${String(e).replace(/^Error:\s*/i, "")}`, "error");
    } finally {
      addingKey.set(null);
    }
  }

  async function addAndOpenCandidate(key: string, cand: LegadoSearchCandidate, existingId?: string | null) {
    const knownId = existingId || addedMap()[key];
    if (knownId) {
      void openBookReader(knownId);
      return;
    }
    if (openingKey() || addingKey()) return;
    openingKey.set(key);
    try {
      const res = await sipApi.addBookFromSource({
        sourceUrl: cand.sourceUrl,
        bookUrl: cand.bookUrl,
        title: cand.name,
        author: cand.author,
        intro: cand.intro,
        coverUrl: cand.coverUrl,
      });
      addedMap.update((m) => ({ ...m, [key]: res.bookId }));
      await reloadBooks();
      if (res.autoSwitchedFrom) {
        notify(`原榜单链接已失效，已自动从「${res.sourceName || "其他书源"}」打开《${res.title}》`);
      }
      await openBookReader(res.bookId);
    } catch (e) {
      notify(`打开书籍失败：${String(e).replace(/^Error:\s*/i, "")}`, "error");
    } finally {
      openingKey.set(null);
    }
  }

  const activeExplore = computed(
    () =>
      exploreSources().find((s) => s.sourceUrl === activeExploreUrl()) ??
      exploreSources()[0]
  );

  const inlineCats = computed(() =>
    (activeExplore()?.categories ?? []).slice(0, MAX_INLINE_CATS)
  );
  const overflowCats = computed(() =>
    (activeExplore()?.categories ?? []).slice(MAX_INLINE_CATS)
  );
  const activeOverflowCat = computed(() =>
    activeCatIdx() >= MAX_INLINE_CATS
      ? activeExplore()?.categories[activeCatIdx()] ?? null
      : null
  );

  const activeCategoryUrl = computed(() => {
    const ex = activeExplore();
    if (!ex?.categories.length) return "";
    return ex.categories[activeCatIdx()]?.url ?? ex.categories[0].url;
  });

  return (
    <View class="gap-4">
      {/* Empty State when 0 sources imported */}
      <If when={bookSourceSummary().total === 0}>
        <View
          testID="net-sources-onboarding"
          class="rounded-2xl border border-border bg-secondary/40 px-6 py-8 gap-5"
        >
          <View class="flex-row items-start gap-3.5">
            <View
              class="w-10 h-10 rounded-xl bg-card border border-border items-center justify-center"
              style={{ flexShrink: 0 }}
            >
              <Ico icon={Layers} size={18} class="text-sip-accent" />
            </View>
            <View class="flex-1 min-w-0 gap-1">
              <Text class="text-[15px] font-semibold text-foreground">
                通过自定义网络书源搜书与浏览
              </Text>
              <Text class="text-[12.5px] leading-[20px] text-muted-foreground">
                Sip 不提供盗版资源，支持导入自定义网络书源（兼容 Legado / 阅读链接或 .json 文件）。导入后即可在顶部直接搜书、逛书源榜单、一键加入书架并支持离线缓存与导出 EPUB。
              </Text>
            </View>
          </View>

          <View class="flex-row flex-wrap gap-2">
            {[
              "1. 粘贴链接或拖入 .json",
              "2. 自动测速筛选可用源",
              "3. 搜书入架 · 支持导出 EPUB",
            ].map((step) => (
              <View class="rounded-lg border border-border bg-card px-3 py-1.5">
                <Text class="text-[11.5px] text-muted-foreground">{step}</Text>
              </View>
            ))}
          </View>

          <View class="flex-row items-center gap-3">
            <SipButton
              label="导入网络书源"
              size="sm"
              variant="primary"
              icon={Layers}
              onPress={openSourceManager}
            />
            <Text class="text-[11.5px] text-muted-foreground">
              也可以直接把 .json 书源文件拖进书架窗口。
            </Text>
          </View>
        </View>
      </If>

      {/* Populated State */}
      <If when={bookSourceSummary().total > 0}>
        {/* Single Calm Control Bar */}
        <View class="flex-row items-center justify-between flex-wrap gap-2">
          <View class="flex-row items-center flex-wrap gap-1.5 flex-1 min-w-0">
            {/* Source Picker Dropdown */}
            <If when={exploreSources().length > 0 && activeExplore()}>
              <View
                ref={sourceMenuAnchor.ref}
                role="button"
                onPress={() => sourceMenuOpen.update((v) => !v)}
                style={{ cursor: "pointer" }}
                class="h-7 px-2.5 rounded-lg border border-border bg-card flex-row items-center gap-1.5 hover:bg-accent active:opacity-75"
              >
                <Ico icon={Layers} size={12.5} class="text-sip-accent" />
                <Text class="text-[12px] font-semibold text-foreground">
                  {activeExplore()!.name}
                </Text>
                <If when={activeExplore()!.avgLatencyMs != null}>
                  <Text class="text-[11px] text-muted-foreground">
                    {activeExplore()!.avgLatencyMs}ms
                  </Text>
                </If>
                <Ico icon={ChevronDown} size={12} class="text-muted-foreground" />
              </View>
            </If>

            {/* Up to 7 Inline Category Pills */}
            <If when={activeExplore()}>
              <Each of={inlineCats()}>
                {(cat, idx) => {
                  const act = () => activeCatIdx() === idx();
                  return (
                    <View
                      role="button"
                      onPress={() => {
                        activeCatIdx.set(idx());
                        void loadExploreBooks(
                          activeExplore()!.sourceUrl,
                          cat().url
                        );
                      }}
                      style={{ cursor: "pointer" }}
                      class={
                        act()
                          ? "h-7 px-2.5 rounded-full bg-primary items-center justify-center"
                          : "h-7 px-2.5 rounded-full bg-secondary items-center justify-center hover:bg-accent"
                      }
                    >
                      <Text
                        class={
                          act()
                            ? "text-[11.5px] font-medium text-primary-foreground"
                            : "text-[11.5px] text-muted-foreground"
                        }
                      >
                        {cat().title}
                      </Text>
                    </View>
                  );
                }}
              </Each>

              {/* Overflow Categories Popup Button */}
              <If when={overflowCats().length > 0}>
                <View
                  ref={moreCatsAnchor.ref}
                  role="button"
                  onPress={() => moreCatsOpen.update((v) => !v)}
                  style={{ cursor: "pointer" }}
                  class={
                    activeOverflowCat()
                      ? "h-7 px-2.5 rounded-full bg-primary flex-row items-center gap-1"
                      : "h-7 px-2.5 rounded-full bg-secondary flex-row items-center gap-1 hover:bg-accent"
                  }
                >
                  <Text
                    class={
                      activeOverflowCat()
                        ? "text-[11.5px] font-medium text-primary-foreground"
                        : "text-[11.5px] text-muted-foreground"
                    }
                  >
                    {activeOverflowCat()?.title ?? "更多"}
                  </Text>
                  <Ico
                    icon={ChevronDown}
                    size={11}
                    class={
                      activeOverflowCat()
                        ? "text-primary-foreground"
                        : "text-muted-foreground"
                    }
                  />
                </View>
              </If>
            </If>
          </View>

          <View style={{ flexShrink: 0 }}>
            <SipButton
              label={`管理书源 (${bookSourceSummary().total})`}
              size="xs"
              variant="secondary"
              onPress={openSourceManager}
            />
          </View>
        </View>

        {/* Source Picker Popup */}
        <If when={sourceMenuOpen()}>
          <Popup anchor={sourceMenuAnchor} close={() => sourceMenuOpen.set(false)}>
            <View
              class="rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-xl"
              style={{ width: 220 }}
            >
              <Each of={exploreSources()}>
                {(es) => {
                  const act = () => es().sourceUrl === activeExploreUrl();
                  return (
                    <View
                      role="button"
                      onPress={() => switchExploreSource(es())}
                      style={{ cursor: "pointer" }}
                      class={
                        act()
                          ? "flex-row items-center justify-between gap-2 rounded-lg px-2.5 py-2 bg-secondary"
                          : "flex-row items-center justify-between gap-2 rounded-lg px-2.5 py-2 hover:bg-accent active:opacity-75"
                      }
                    >
                      <Text class="text-[12.5px] font-medium text-foreground line-clamp-1 flex-1 min-w-0">
                        {es().name}
                      </Text>
                      <Text class="text-[11px] text-muted-foreground" style={{ flexShrink: 0 }}>
                        {es().avgLatencyMs != null ? `${es().avgLatencyMs}ms` : "可用"}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Popup>
        </If>

        {/* More Categories Popup */}
        <If when={moreCatsOpen() && activeExplore()}>
          <Popup anchor={moreCatsAnchor} close={() => moreCatsOpen.set(false)}>
            <View
              class="rounded-xl border border-border bg-card p-1.5 gap-0.5 shadow-xl"
              style={{ width: 180 }}
            >
              <Each of={overflowCats()}>
                {(cat, idx) => {
                  const realIdx = () => MAX_INLINE_CATS + idx();
                  const act = () => activeCatIdx() === realIdx();
                  return (
                    <View
                      role="button"
                      onPress={() => {
                        moreCatsOpen.set(false);
                        activeCatIdx.set(realIdx());
                        void loadExploreBooks(
                          activeExplore()!.sourceUrl,
                          cat().url
                        );
                      }}
                      style={{ cursor: "pointer" }}
                      class={
                        act()
                          ? "rounded-lg px-2.5 py-1.5 bg-secondary"
                          : "rounded-lg px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                      }
                    >
                      <Text class="text-[12px] text-foreground">{cat().title}</Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </Popup>
        </If>

        {/* No Healthy Explore Sources Available */}
        <If when={exploreSources().length === 0}>
          <View class="rounded-2xl border border-border bg-secondary/40 px-6 py-9 items-center justify-center gap-2.5">
            <Ico icon={AlertCircle} size={20} class="text-muted-foreground" />
            <Text class="text-[13.5px] font-semibold text-foreground">
              当前没有可直接浏览榜单的可用书源
            </Text>
            <Text class="text-[12px] text-muted-foreground text-center">
              {hiddenVerifyCount() > 0
                ? `其中 ${hiddenVerifyCount()} 个书源需要先完成验证；你也可以直接在上方搜索书名，或打开管理书源测速。`
                : "请在上方输入书名搜索，或打开管理书源重新测速与导入新书源。"}
            </Text>
            <SipButton
              label="去管理并测速书源"
              size="sm"
              variant="secondary"
              onPress={openSourceManager}
            />
          </View>
        </If>

        {/* Explore Rankings (Clean Single-Column Editorial List) */}
        <If when={exploreSources().length > 0}>
          <View class="gap-2">
            <If when={exploreLoading()}>
              <View class="py-10 items-center justify-center flex-row gap-2 rounded-2xl border border-border bg-card">
                <SipSpinner size={15} />
                <Text class="text-[12.5px] text-muted-foreground">
                  正在加载书源榜单…
                </Text>
              </View>
            </If>

            <If when={!exploreLoading() && exploreBooks().length === 0}>
              <View class="rounded-2xl border border-border bg-secondary/40 px-5 py-8 items-center justify-center gap-2.5">
                <Ico icon={AlertCircle} size={18} class="text-muted-foreground" />
                <Text class="text-[13px] font-medium text-foreground text-center">
                  {exploreError() || "当前分类暂无书目"}
                </Text>
                <Text class="text-[12px] text-muted-foreground text-center">
                  {exploreNeedsVerify()
                    ? "打开「管理书源」完成站点确认后即可正常浏览。"
                    : "可以重试当前分类、切换到下一个书源，或直接在上方输入书名搜索。"}
                </Text>
                <View class="flex-row items-center flex-wrap gap-2 mt-1">
                  <SipButton
                    label="重试"
                    size="xs"
                    variant="secondary"
                    icon={RefreshCw}
                    onPress={() => {
                      const ex = activeExplore();
                      const u = activeCategoryUrl();
                      if (ex && u) void loadExploreBooks(ex.sourceUrl, u);
                    }}
                  />
                  <If when={exploreSources().length > 1}>
                    <SipButton
                      label="切换下一个书源"
                      size="xs"
                      variant="primary"
                      onPress={switchToNextExploreSource}
                    />
                  </If>
                  <SipButton
                    label="管理书源"
                    size="xs"
                    variant="ghost"
                    onPress={openSourceManager}
                  />
                </View>
              </View>
            </If>

            <If when={!exploreLoading() && exploreBooks().length > 0}>
              <View class="rounded-2xl border border-border overflow-hidden bg-card">
                <Each of={exploreBooks().slice(0, 20)}>
                  {(bk) => {
                    const k = () => `${bk().sourceUrl}:${bk().bookUrl}`;
                    const added = () => Boolean(addedMap()[k()]);
                    return (
                      <View class="flex-row items-center gap-3.5 px-4 py-3 border-b border-border hover:bg-accent">
                        <View
                          role="button"
                          onPress={() => void addAndOpenCandidate(k(), bk(), addedMap()[k()])}
                          style={{ cursor: "pointer" }}
                          class="flex-1 min-w-0 flex-row items-center gap-3.5 active:opacity-80"
                        >
                          <NetBookCover
                            id={k()}
                            coverUrl={bk().coverUrl}
                            sourceUrl={bk().sourceUrl}
                            title={bk().name}
                            author={bk().author}
                            width={48}
                          />
                          <View class="flex-1 min-w-0 gap-0.5">
                            <View class="flex-row items-center gap-2 min-w-0">
                              <Text class="text-[13.5px] font-semibold text-foreground line-clamp-1" style={{ flexShrink: 1 }}>
                                {bk().name}
                              </Text>
                              <If when={Boolean(bk().kind)}>
                                <Text
                                  class="text-[10.5px] px-1.5 py-0.5 rounded bg-secondary text-muted-foreground"
                                  style={{ flexShrink: 0 }}
                                >
                                  {bk().kind}
                                </Text>
                              </If>
                            </View>
                            <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                              {[
                                bk().author || "未知作者",
                                bk().wordCount,
                                bk().lastChapter,
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </Text>
                            <If when={Boolean(bk().intro)}>
                              <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                                {bk().intro}
                              </Text>
                            </If>
                          </View>
                        </View>
                        <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
                          <If
                            when={added()}
                            else={
                              <>
                                <SipButton
                                  label="+ 书架"
                                  loadingLabel="入架…"
                                  loading={() => addingKey() === k()}
                                  size="xs"
                                  variant="secondary"
                                  onPress={() => void addCandidate(k(), bk())}
                                />
                                <SipButton
                                  label="立即阅读"
                                  loadingLabel="打开中…"
                                  loading={() => openingKey() === k()}
                                  size="sm"
                                  variant="primary"
                                  onPress={() => void addAndOpenCandidate(k(), bk())}
                                />
                              </>
                            }
                          >
                            <SipButton
                              label="打开阅读"
                              size="sm"
                              variant="ghost"
                              icon={Check}
                              onPress={() => void openBookReader(addedMap()[k()])}
                            />
                          </If>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        </If>
      </If>
    </View>
  );
}
