/**
 * [INPUT]: matchQiaomuSources 在前 24 个匹配项后停止。SipShell 提供窗口操作。CommandList 推荐常用命令。commandSearch 分开调度本地和在线结果。
 * [OUTPUT]: 只在真正关闭后重置命令状态。CommandModal 固定查找框与面板宽度。dismissCommandStep 先退出预览并恢复输入焦点。
 * [POS]: 全局命令与搜索入口。优先读取本地库。结果按键值跟随选择，失效时取消选择。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, keymap, signal, Text, View, type InputRef } from "nsh";
import { Dialog, Input } from "nsh/base";
import { t } from "../utils/i18n";
import { sipApi } from "../api/client";
import {
  commandOpen,
  mediaShows,
  notify,
  openArticleFromCommand,
  openDiscoverBookFromCommand,
  openDiscoverPage,
  openEpisodeFromCommand,
  openHighlightFromCommand,
  openSingleUrlInReader,
  personalFeeds,
  qiaomuSources,
  selectChannel,
  sipSettings,
  subscribeSmart,
  tryPromptSocialLogin,
  updateQiaomuSourceMeta,
} from "../store/appStore";
import { createCommandSearch } from "../store/commandSearch";
import { openBookReader } from "../store/bookStore";
import type {
  BrainSearchHit,
  DiscoverPreviewTarget,
  HackerBookEntry,
  QiaomuSource,
} from "../types";
import { buildLinkDirectSpec, matchQiaomuSources, normDiscoverUrl } from "../utils/discoverSearch";
import { looksLikeLink } from "../utils/format";
import { SIP_ACCENT } from "../utils/tokens";
import type { CommandAction, WorkspaceCommands } from "./commandCatalog";
import { CommandFooter, CommandList, commandPanelHeight, createCommandList, isCommandQuery } from "./CommandList";
import { SipTooltip } from "./SipTooltip";
import { type CommandNavItem, CommandSearchCanvas } from "./CommandSearchCanvas";
import { loadCatalog, matchesBookName, type Catalog } from "./hackerBooks";
import { Check, CommandIcon, Ico, Link2, Search, X } from "./Icons";
import { PreviewDrawer } from "./PreviewDrawer";
import { SipSpinner } from "./SipArt";

let activeCommandStepDismisser: (() => boolean) | null = null;

export function dismissCommandStep(): boolean {
  if (!commandOpen()) return false;
  if (activeCommandStepDismisser) return activeCommandStepDismisser();
  commandOpen.set(false);
  return true;
}

export function CommandModal(props: { workspace: WorkspaceCommands }) {
  const query = signal("");
  const localCatalogQuery = signal("");
  const previewTarget = signal<DiscoverPreviewTarget | null>(null);
  const linkSubscribing = signal(false);
  const wechatDajialaConfigured = signal(false);
  const wechatMpConfigured = signal(false);
  const hbCatalog = signal<Catalog | null>(null);
  const search = createCommandSearch();
  const {
    knowledgeHits, knowledgeTotal, rssResults, socialResults, mediaResults,
    searchingLocal, searchingSocial, searchingMedia, searchingRss, searchingDiscover,
    loadingMoreScope, deepFetchedKeys,
  } = search;
  const subscribingKey = signal<string | null>(null);
  const selectedCmdIdx = signal(0);
  const cmdNavigated = signal(false);
  const wideNavItems = signal<CommandNavItem[]>([]);
  const wideNavIdx = signal(-1);
  const filterHeight = signal(48);
  const resultHeight = signal(205);
  const searchPending = signal(false);
  let input: InputRef | null = null;
  let composing = false;

  function edit(value: string) {
    query.set(value);
    input?.focus();
    input?.setSelection(value.length);
  }

  function returnFromPreview() {
    previewTarget.set(null);
    input?.focus();
  }

  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let localQueryTimer: ReturnType<typeof setTimeout> | null = null;
  let socialConfigFetched = false;

  function clearTimer() {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    if (localQueryTimer) {
      clearTimeout(localQueryTimer);
      localQueryTimer = null;
    }
  }

  function clearSearchResults() {
    clearTimer();
    search.reset();
    searchPending.set(false);
  }

  function closeModal() {
    composing = false;
    clearSearchResults();
    previewTarget.set(null);
    commandOpen.set(false);
    query.set("");
    localCatalogQuery.set("");
    linkSubscribing.set(false);
    selectedCmdIdx.set(0);
    cmdNavigated.set(false);
    wideNavItems.set([]);
    wideNavIdx.set(-1);
  }

  const dismissStep = () => {
    if (previewTarget()) {
      returnFromPreview();
      return true;
    }
    if (linkSubscribing()) return true;
    closeModal();
    return true;
  };

  activeCommandStepDismisser = dismissStep;
  cleanup(() => {
    clearSearchResults();
    if (activeCommandStepDismisser === dismissStep) activeCommandStepDismisser = null;
  });

  let wasOpen = false;
  effect(() => {
    const open = commandOpen();
    if (open === wasOpen) return;
    wasOpen = open;
    if (!open) {
      composing = false;
      search.holdQuery.set(false);
      clearSearchResults();
      previewTarget.set(null);
      query.set("");
      localCatalogQuery.set("");
      linkSubscribing.set(false);
      subscribingKey.set(null);
      selectedCmdIdx.set(0);
      cmdNavigated.set(false);
      wideNavItems.set([]);
      wideNavIdx.set(-1);
    }
  });

  // 只执行命令或检索本机时，不加载和排序整份推荐书目。
  function prepareDiscovery() {
    if (!socialConfigFetched) {
      socialConfigFetched = true;
      void sipApi
        .getSocialConfig()
        .then((c) => {
          wechatDajialaConfigured.set(Boolean(c.wechatDajialaConfigured));
          wechatMpConfigured.set(Boolean(c.wechatMpConfigured));
        })
        .catch(() => {
          socialConfigFetched = false;
        });
    }
    if (!hbCatalog()) {
      void loadCatalog()
        .then((cat) => hbCatalog.set(cat))
        .catch(() => {});
    }
  }

  const visibleCommands = createCommandList(() => props.workspace, query);
  const isCommandOnlyMode = computed(() => isCommandQuery(query()));
  const isLinkMode = computed(() => {
    const raw = query().trim();
    return !search.libraryOnly() && Boolean(raw) && !isCommandQuery(raw) && looksLikeLink(raw);
  });
  const isWideSearchMode = computed(
    () => Boolean(previewTarget()) || (query().trim() !== "" && !isCommandOnlyMode())
  );

  // 只测量内容。输入框保持在原位，长列表在面板内滚动。
  const panelHeight = computed(() => {
    if (previewTarget()) return 680;
    if (isLinkMode()) return 420;
    if (isWideSearchMode()) {
      const min = search.libraryOnly() ? 214 : 336;
      return Math.min(680, Math.max(min, resultHeight() + filterHeight() + 118));
    }
    return commandPanelHeight(visibleCommands().length);
  });

  const qiaomuMatches = computed<QiaomuSource[]>(() => {
    const q = localCatalogQuery().trim().toLowerCase();
    if (!q || isCommandOnlyMode() || isLinkMode()) return [];
    return matchQiaomuSources(qiaomuSources(), q, "command", 24);
  });

  const bookMatches = computed<HackerBookEntry[]>(() => {
    const q = localCatalogQuery().trim().toLowerCase();
    if (!q || isCommandOnlyMode() || isLinkMode()) return [];
    const matches: HackerBookEntry[] = [];
    for (const book of hbCatalog()?.entries ?? []) {
      if (!matchesBookName(book, q)) continue;
      matches.push(book);
      if (matches.length === 24) break;
    }
    return matches;
  });

  function runUnifiedSearch(rawQ: string, manual = false) {
    const q = rawQ.trim();
    clearTimer();
    if (manual && search.holdQuery()) {
      search.holdQuery.set(false);
      return;
    }
    if (!q || isCommandQuery(q) || isLinkMode()) {
      clearSearchResults();
      return;
    }
    const refresh = manual && !searchPending();
    searchPending.set(false);
    if (!search.libraryOnly()) {
      prepareDiscovery();
      localCatalogQuery.set(q);
    }
    search.searchAll(q, sipSettings().showSocial !== false, refresh);
  }

  effect(() => {
    if (!commandOpen()) return;
    const rawQ = query().trim();
    selectedCmdIdx.set(0);
    cmdNavigated.set(false);
    wideNavIdx.set(-1);
    // 在等待新词输入完成前，让旧词的所有响应和键盘目标失效。
    localCatalogQuery.set("");
    clearSearchResults();
    if (!rawQ) search.holdQuery.set(false);
    if (!rawQ || isCommandQuery(rawQ) || isLinkMode()) return;
    const library = search.libraryOnly();
    searchPending.set(true);
    localQueryTimer = setTimeout(() => {
      if (library) searchPending.set(false);
      else localCatalogQuery.set(rawQ);
      search.searchLocal(rawQ);
    }, 80);
    if (!library) searchTimer = setTimeout(() => runUnifiedSearch(rawQ), 220);
  });

  effect(() => {
    if (!commandOpen() || previewTarget()) return;
    return keymap.bind(
      {
        down: () => {
          if (composing) return;
          if (isWideSearchMode()) {
            const len = wideNavItems().length;
            if (len === 0) return;
            wideNavIdx.update((i) => (i < 0 ? 0 : (i + 1) % len));
            return;
          }
          const len = visibleCommands().length;
          if (len === 0) return;
          const firstMove = !cmdNavigated() && !isCommandOnlyMode();
          cmdNavigated.set(true);
          selectedCmdIdx.update(i => firstMove ? 0 : (i + 1) % len);
        },
        up: () => {
          if (composing) return;
          if (isWideSearchMode()) {
            const len = wideNavItems().length;
            if (len === 0) return;
            wideNavIdx.update((i) => (i <= 0 ? len - 1 : i - 1));
            return;
          }
          const len = visibleCommands().length;
          if (len === 0) return;
          cmdNavigated.set(true);
          selectedCmdIdx.update((i) => (i - 1 + len) % len);
        },
      },
      { when: "always", repeat: true }
    );
  });

  effect(() => {
    if (!commandOpen() || previewTarget()) return;
    return keymap.bind(
      "enter",
      () => {
        handleSubmit();
      },
      { when: "notEditing" }
    );
  });

  function runCommand(cmd: CommandAction) {
    closeModal();
    cmd.run();
  }

  const selected = () => cmdNavigated() || isCommandOnlyMode() ? selectedCmdIdx() : -1;
  function returnAction() {
    if (!isWideSearchMode()) {
      if (!visibleCommands().length) return "";
      return t(selected() < 0 ? "command.browseAll" : "command.executeSelection");
    }
    const key = wideNavItems()[wideNavIdx()]?.key ?? "";
    if (key === "link:subscribe") return t("command.subscribe");
    if (key === "link:single") return t("command.openSelection");
    if (key.startsWith("local:") || key.startsWith("book:")) return t("command.openSelection");
    if (key) return t("command.preview");
    if (isLinkMode()) {
      return t(buildLinkDirectSpec(query().trim(), sipSettings().showSocial !== false).isSinglePost
        ? "command.openSelection" : "command.preview");
    }
    if (search.holdQuery()) return t("command.onlineSearch");
    return t(searchPending() ? "command.search" : "command.retryQuery");
  }

  function handleSubmit() {
    if (composing || linkSubscribing() || previewTarget()) return;
    if (!isWideSearchMode()) {
      if (selected() < 0) return edit(">");
      const list = visibleCommands();
      const target = list[selected()];
      if (target) runCommand(target);
      return;
    }
    if (isLinkMode()) {
      const idx = wideNavIdx();
      const navList = wideNavItems();
      if (idx >= 0 && navList[idx]) {
        navList[idx]!.run();
        return;
      }
      const raw = query().trim();
      const spec = buildLinkDirectSpec(raw, sipSettings().showSocial !== false);
      if (spec.isSinglePost) {
        closeModal();
        void openSingleUrlInReader(raw);
      } else {
        previewTarget.set(spec.previewTarget);
      }
      return;
    }
    const navList = wideNavItems();
    const idx = wideNavIdx();
    if (idx >= 0 && navList[idx]) {
      navList[idx]!.run();
      return;
    }
    runUnifiedSearch(query(), true);
  }

  function handleOpenLocalHit(h: BrainSearchHit) {
    const qSnap = query().trim();
    closeModal();
    if (h.kind === "book") {
      void openBookReader(h.id);
    } else if (h.kind === "highlight") {
      void openHighlightFromCommand(h.id, qSnap);
    } else if (h.kind === "episode") {
      void openEpisodeFromCommand(h.id);
    } else {
      void openArticleFromCommand(h.id, h.sourceKind);
    }
  }

  async function handleSubscribeSource(
    opts: {
      key: string;
      kind: "media" | "rss" | "social" | "qiaomu";
      url: string;
      label: string;
      group?: string;
      qiaomuSourceId?: string;
    },
    retried = false
  ) {
    if (subscribingKey()) return;
    subscribingKey.set(opts.key);
    try {
      if (opts.kind === "qiaomu" && opts.qiaomuSourceId) {
        await updateQiaomuSourceMeta(opts.qiaomuSourceId, { subscribed: true });
      } else if (opts.kind !== "qiaomu" && opts.url) {
        await subscribeSmart(opts.url, opts.kind, opts.group, false);
      }
    } catch (e) {
      const handled = await tryPromptSocialLogin(e, {
        url: opts.url,
        label: opts.label,
        retried,
        onRetry: () => handleSubscribeSource(opts, true),
      });
      if (handled) {
        closeModal();
        return;
      }
      notify(t("command.sourceSubscribeError", { name: opts.label, error: String(e) }), "error");
    } finally {
      subscribingKey.set(null);
    }
  }

  function handleOpenSubscribedChannel(opts: {
    kind: "media" | "rss" | "social" | "qiaomu";
    url: string;
    qiaomuSourceId?: string;
    title: string;
  }) {
    closeModal();
    if (opts.kind === "qiaomu" && opts.qiaomuSourceId) {
      void selectChannel({ mode: "qiaomu", sourceId: opts.qiaomuSourceId, label: opts.title });
      return;
    }
    const k = normDiscoverUrl(opts.url);
    if (opts.kind === "media") {
      const show = mediaShows().find(
        (s) => normDiscoverUrl(s.feedUrl) === k || (s.link ? normDiscoverUrl(s.link) === k : false)
      );
      if (show) void selectChannel({ mode: "media", showId: show.id, label: show.title });
      return;
    }
    const feed = personalFeeds().find((f) => normDiscoverUrl(f.url) === k);
    if (feed) {
      void selectChannel({
        mode: feed.feedKind === "social" ? "social" : "personal",
        feedId: feed.id,
        label: feed.title,
      });
    }
  }

  async function handleLinkSubscribe(
    normalizedUrl: string,
    kind: "media" | "rss" | "social",
    retried = false
  ) {
    if (linkSubscribing() && !retried) return;
    linkSubscribing.set(true);
    try {
      await subscribeSmart(normalizedUrl, kind, undefined, true);
      closeModal();
    } catch (e) {
      const handled = await tryPromptSocialLogin(e, {
        url: normalizedUrl,
        label: normalizedUrl,
        retried,
        onRetry: () => handleLinkSubscribe(normalizedUrl, kind, true),
      });
      if (handled) {
        closeModal();
        return;
      }
      notify(t("command.subscribeError", { error: String(e) }), "error");
    } finally {
      linkSubscribing.set(false);
    }
  }

  return (
    <If when={commandOpen()}>
      <Dialog
        open={true}
        closeOnBackdropPress={false}
        closeOnEscape={false}
        onOpenChange={(e) => {
          if (!e.open) closeModal();
        }}
        animation="none"
        backdropStyle={{ backgroundColor: "rgba(20, 19, 17, 0.36)" }}
        class="flex-1 items-center pt-12 px-4 relative"
      >
        <View
          testID="command-backdrop"
          onPress={() => {
            if (!linkSubscribing()) closeModal();
          }}
          focusable={false}
          class="absolute inset-0"
        />
        <View
          onPress={() => {}}
          focusable={false}
          testID="command-surface"
          class="rounded-2xl bg-card text-foreground border border-border overflow-hidden flex-col shadow-2xl"
          style={{ width: 856, maxWidth: "94%", height: panelHeight(), maxHeight: "86%" }}
        >
        <View
          class="flex-1 flex-col min-h-0"
          style={{ display: previewTarget() ? "none" : "flex" }}
        >
              {/* 输入与提交 */}
              <View class="flex-row shrink-0 items-center gap-2.5 px-4 border-b border-border" style={{ height: 54 }}>
                <Ico
                  icon={isCommandOnlyMode() ? CommandIcon : isLinkMode() ? Link2 : Search}
                  size={18}
                  class={isCommandOnlyMode() || isLinkMode() ? SIP_ACCENT.icon : "text-muted-foreground"}
                />
                <Input
                  testID="command-input"
                  ref={r => { input = r; }}
                  accessibilityLabel={t("command.panel")}
                  onCompositionChange={e => { composing = e.composing; }}
                  onBlur={() => { composing = false; }}
                  value={query()}
                  autoFocus
                  placeholder={t(search.libraryOnly() ? "command.localHint" : "command.hint")}
                  onChange={(e) => query.set(e.value)}
                  onSubmit={handleSubmit}
                  class="flex-1 text-[15px] text-foreground"
                />
                <If when={searchPending() || searchingLocal() || searchingDiscover()}>
                  <SipSpinner size={13} color={SIP_ACCENT.mark} />
                </If>
                <If when={search.ready() && !isCommandOnlyMode()}>
                  <View
                    testID="command-local-only"
                    role="checkbox"
                    accessibilityLabel={t("command.localOnly")}
                    tooltip={<SipTooltip label={() => t("command.privacyInfo")} />}
                    accessibilityState={{ checked: search.localOnly() }}
                    class="flex-row items-center gap-1.5 px-2 py-1.5 rounded-lg hover:bg-muted"
                    style={{ cursor: "pointer" }}
                    onPress={() => {
                      void search.chooseLocal(!search.localOnly(), Boolean(query().trim()))
                        .catch(() => notify(t("command.prefFailure"), "error"));
                    }}
                  >
                    <View
                      class={search.localOnly()
                        ? "items-center justify-center rounded bg-primary"
                        : "rounded border border-muted-foreground"}
                      style={{ width: 13, height: 13 }}
                    >
                      <If when={search.localOnly()}><Ico icon={Check} size={10} class="text-primary-foreground" /></If>
                    </View>
                    <Text class="text-[12px] font-medium text-foreground">{t("command.localOnly")}</Text>
                  </View>
                </If>
                <If when={isWideSearchMode() && !isLinkMode()}>
                  <View
                    testID="command-submit-btn"
                    accessibilityLabel={t(search.holdQuery() ? "command.onlineSearch" : "command.runSearch")}
                    onPress={() => runUnifiedSearch(query(), true)}
                    role="button"
                    style={{ cursor: "pointer" }}
                    class="rounded-lg bg-primary px-3 py-1.5 hover:opacity-90 active:opacity-80"
                  >
                    <Text class="text-[12px] font-medium text-primary-foreground">{t(search.holdQuery() ? "command.onlineSearch" : "command.search")}</Text>
                  </View>
                </If>
                <View
                  testID="command-clear-btn"
                  accessibilityLabel={isCommandOnlyMode() ? t("command.returnToSearch") : query() ? t("common.clearSearch") : t("command.close")}
                  tooltip={<SipTooltip label={() => t(isCommandOnlyMode() ? "command.returnToSearch" : query() ? "common.clearSearch" : "command.close")} />}
                  onPress={() => {
                    if (query()) {
                      edit("");
                    } else {
                      closeModal();
                    }
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="w-8 h-8 rounded-lg items-center justify-center hover:bg-accent active:opacity-75"
                >
                  <Ico icon={X} size={16} class="text-muted-foreground" />
                </View>
              </View>

              {/* Body: Wide Discover-style Canvas OR Compact Command List */}
              <If
                when={isWideSearchMode()}
                else={
                  <CommandList items={visibleCommands} commandMode={isCommandOnlyMode}
                    selected={selected} browse={() => edit(">")} run={runCommand} />
                }
              >
                <CommandSearchCanvas
                  query={() => query()}
                  isLinkMode={() => isLinkMode()}
                  libraryOnly={search.libraryOnly}
                  searchingLocal={() => searchingLocal() || searchPending()}
                  waiting={searchPending}
                  onMeasureFilters={filterHeight.set}
                  onMeasureResults={resultHeight.set}
                  failedIn={search.failedIn}
                  searchingSocial={() => searchingSocial()}
                  searchingMedia={() => searchingMedia()}
                  searchingRss={() => searchingRss()}
                  loadingMoreScope={() => loadingMoreScope()}
                  deepFetchedKeys={() => deepFetchedKeys()}
                  knowledgeHits={() => knowledgeHits()}
                  knowledgeTotal={() => knowledgeTotal()}
                  mediaResults={() => mediaResults()}
                  failedSources={search.failedSources}
                  onRetry={search.retryFailed}
                  socialResults={() => socialResults()}
                  rssResults={() => rssResults()}
                  qiaomuMatches={() => qiaomuMatches()}
                  bookMatches={() => bookMatches()}
                  subscribingKey={() => subscribingKey()}
                  linkSubscribing={() => linkSubscribing()}
                  wechatDajialaConfigured={() => wechatDajialaConfigured()}
                  wechatMpConfigured={() => wechatMpConfigured()}
                  selectedKey={() => {
                    const idx = wideNavIdx();
                    return idx >= 0 ? (wideNavItems()[idx]?.key ?? null) : null;
                  }}
                  onNavItemsChange={(items) => {
                    const prevIdx = wideNavIdx();
                    const prevKey = prevIdx >= 0 ? wideNavItems()[prevIdx]?.key : null;
                    wideNavItems.set(items);
                    if (prevIdx < 0) return;
                    if (prevKey) {
                      const kept = items.findIndex((it) => it.key === prevKey);
                      if (kept >= 0) {
                        if (kept !== prevIdx) wideNavIdx.set(kept);
                        return;
                      }
                    }
                    wideNavIdx.set(-1);
                  }}
                  onOpenLocalHit={handleOpenLocalHit}
                  onPreviewTarget={(target) => previewTarget.set(target)}
                  onSubscribeSource={(opts) => void handleSubscribeSource(opts)}
                  onOpenSubscribedChannel={handleOpenSubscribedChannel}
                  onLoadMore={(scope, pf) => {
                    void search.loadMore(scope, pf).catch(() => notify(t("command.loadError"), "error"));
                  }}
                  onOpenBookDiscover={(bq) => {
                    closeModal();
                    openDiscoverBookFromCommand(bq);
                  }}
                  onOpenFullDiscover={(q) => {
                    closeModal();
                    openDiscoverPage(undefined, undefined, q);
                  }}
                  onLinkSingleRead={(raw) => {
                    closeModal();
                    void openSingleUrlInReader(raw);
                  }}
                  onLinkSubscribe={(url, kind) => void handleLinkSubscribe(url, kind)}
                />
              </If>

              <CommandFooter action={returnAction}
                navigable={() => (isWideSearchMode() ? wideNavItems() : visibleCommands()).length > 0} />
        </View>
        <If when={previewTarget()}>
          {(target) => (
            <PreviewDrawer
              target={target}
              backLabel={t("command.back")}
              embedded
              onBack={returnFromPreview}
              onOpenContent={closeModal}
            />
          )}
        </If>
        </View>
      </Dialog>
    </If>
  );
}
